import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, RenderElement } from 'claude-code'

import type { AgentRow, AgentSpend, Ccusage, Delta, History, Limit, Meter, Panel, Phase, Place, Plan, ProjectReport, Pulse, Report, SectionId, Spend, TaskItem, TaskSpend, ToolRow, Turn, TurnSpend, Usage, UsageView } from '../types'
import type { FeedProps, FeedRow, FeedSeg } from './feed'
import { fmtAge, fmtClock, fmtDay, fmtDur, fmtK, fmtSecs, fmtSpan, fmtUsd, median, modelName, oneLine, pace, pad2, plural, spark } from './format'
import { banner, clawd, crab } from './pixel'
import type { Eyes } from './pixel'
import { clip, JUDGE_RULES, judgePrompt, parseDone, parsePlan, SUMMARY_RULES, summaryPrompt } from './plan'
import { costNow, isEmpty, merge, NO_DELTA, parseReport, reportKey, reportTokens, restored, todayOf } from './report'
import {
  add,
  addAgent,
  addStep,
  addTool,
  atHand,
  dayName,
  dayStamp,
  fromModel,
  KEEP_TURNS,
  mapTurn,
  newTurn,
  parseBlocks,
  parseDaily,
  planned,
  synced,
  taskCost,
  taskTokens,
  total,
  turnCost as spentCost,
  turnTokens as spentTokens,
  updateAgent,
  ZERO,
} from './spend'
import type { ModelUsageLike } from './spend'
import { DARK, LIGHT, mix, NERD, PLAIN, shades, typeColor, typeWord } from './theme'
import type { Glyphs, Palette } from './theme'
import { activity, describeTool, feedText, KINDS, kindOf, label, tag, TAG_WIDTH } from './tools'

// ---------------------------------------------------------------------------
// Names and state
// ---------------------------------------------------------------------------

const PANE = 'agent-pane'
const COMMAND = 'agent-pane'
const TITLE = 'Agent'
const STORE_PANEL = 'panel'
const KEEP_TOOLS = 40
const SHOW_TOOLS = 12
const KEEP_DURATIONS = 20
const KEEP_TRAIL = 12
const KEEP_AGENTS = 30
const SHOW_AGENTS = 4
/** Idle, the pane redraws every this many seconds (countdowns, session age). */
const IDLE_BEAT = 5
/** The prompt cache a response writes stays warm this long. */
const CACHE_TTL_MS = 60 * 60_000
const CACHE_WARN_MS = 20 * 60_000
const CACHE_ALERT_MS = 10 * 60_000
/** The small model that reads prompts into tasks and checks them off. */
const PLAN_MODEL = 'haiku'
/** The least time between two completion checks while a turn runs. */
const JUDGE_EVERY_MS = 15_000
/** Where the ccusage clone is looked for, under HOME, unless the `ccusage` option names a place. */
const CCUSAGE_DEFAULT = '.claude/tools/ccusage'
/** The least time between two ccusage runs nobody asked for. */
const CCUSAGE_EVERY_MS = 20_000
/** ccusage reads every transcript on disk: a few seconds, more on a long history. */
const CCUSAGE_TIMEOUT_MS = 60_000
/** Past turns listed under USAGE before the rest fold into one line. */
const SHOW_PAST_TURNS = 3
/** ccusage's burn-rate thresholds, tokens a minute with cache traffic left out. */
const BURN_HIGH = 1000
const BURN_MODERATE = 500

/** Tries at a versioned write of the project's tally before the delta waits for the next one. */
const REPORT_TRIES = 5
/** Lines under REPORTING. */
const REPORT_ROWS = 6

const SECTIONS: readonly SectionId[] = ['task', 'turn', 'context', 'usage', 'limits', 'reporting', 'agents', 'activity']
const isSection = (v: unknown): v is SectionId => typeof v === 'string' && (SECTIONS as readonly string[]).includes(v)

const IDLE: Turn = {
  turnId: null,
  task: '',
  startedAt: null,
  endedAt: null,
  phase: 'idle',
  detail: 'waiting for your prompt',
  steps: 0,
  toolCalls: 0,
  usage: ZERO,
  model: null,
  speed: null,
  costAtStart: null,
}

const NO_HISTORY: History = { turns: 0, usage: ZERO, durations: [], contextTrail: [] }
const NO_METER: Meter = {
  tokens: null,
  window: null,
  percent: null,
  threshold: null,
  isAutoCompact: null,
  usd: null,
  startedAt: null,
  limits: [],
  compactions: 0,
  lastCompactAt: null,
  cacheExpiresAt: null,
}
const DEFAULT_PANEL: Panel = { isCompact: false, collapsed: [], doneFolded: false, isLight: false }
const NO_PLAN: Plan = { turnId: null, summary: '', items: [], status: 'none', checkedAt: null }
const NO_CCUSAGE: Ccusage = { at: null, status: 'off', version: null, path: '', block: null, today: null, error: null }
const NO_SPEND: Spend = { turns: [], ccusage: NO_CCUSAGE }
const NO_VIEW: UsageView = { openTurns: [], openTasks: [] }
const NO_REPORT: Report = { cwd: '', project: null, pending: NO_DELTA, baseUsd: null, isCounted: false }

const turn = atom({ plugin: 'agent-pane', key: 'turn' } as const, IDLE)
const history = atom({ plugin: 'agent-pane', key: 'history' } as const, NO_HISTORY)
const tools = atom({ plugin: 'agent-pane', key: 'tools' } as const, [] as ToolRow[])
const agents = atom({ plugin: 'agent-pane', key: 'agents' } as const, [] as AgentRow[])
const pulse = atom({ plugin: 'agent-pane', key: 'pulse' } as const, { now: 0, tick: 0 } as Pulse)
const meter = atom({ plugin: 'agent-pane', key: 'meter' } as const, NO_METER)
const panel = atom({ plugin: 'agent-pane', key: 'panel' } as const, DEFAULT_PANEL)
const place = atom({ plugin: 'agent-pane', key: 'place' } as const, { cwd: '' } as Place)
const plan = atom({ plugin: 'agent-pane', key: 'plan' } as const, NO_PLAN)
const spend = atom({ plugin: 'agent-pane', key: 'spend' } as const, NO_SPEND)
const usageView = atom({ plugin: 'agent-pane', key: 'usageView' } as const, NO_VIEW)
const report = atom({ plugin: 'agent-pane', key: 'report' } as const, NO_REPORT)

// Module scope: set again by register() and session.start on every (re)load.
let glyphs: Glyphs = PLAIN
let glyphSetting = 'auto'
let avatarOn = true
let openAtStart = true
/** The feed's surface module failed on this surface: draw plain rows instead. */
let feedBroken = false
let beat = 0
let tasksOn = true
/** What happened this turn, one line each, for the completion checks. */
let progress: string[] = []
let lastJudgeAt = 0
/** How much of `progress` the last check had seen. */
let judgedUpTo = 0
let judging = false
/** The `ccusage` option: a path, '' for the default place, `off` for none. */
let ccusageRoot = ''
let ccusageBusy = false
let ccusageAt = 0

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

const sumModel = (u: ModelUsageLike): number => total(fromModel(u))

/** A state write that never fails the hook it runs in. */
const quiet = <T,>(p: Promise<T>): Promise<T | undefined> => p.catch(() => undefined)

/** The last segment of a path: the project's name as its folder spells it. */
const baseName = (path: string): string => {
  const parts = path.replace(/[\\/]+$/, '').split(/[\\/]/)
  return parts[parts.length - 1] || path || 'project'
}

const LIMIT_NAMES: Record<string, string> = { five_hour: '5h', seven_day: '7d', spend_limit: 'spend' }

// USD per million tokens: input, output, cache read, cache write; the first row
// matching a model id wins. The engine reports tokens, not money, so an agent's
// cost is an estimate at list prices (as of 2026-10-10), cache writes at the
// 1-hour rate Claude Code writes on a subscription.
type Price = [input: number, output: number, cacheRead: number, cacheWrite: number]

const PRICES: [RegExp, Price][] = [
  [/(fable|mythos)-5-1/, [10, 50, 0.25, 20]],
  [/fable|mythos/, [10, 50, 1, 20]],
  [/opus-5-5/, [4, 20, 0.2, 8]],
  [/opus/, [5, 25, 0.5, 10]],
  [/sonnet-5-5/, [2, 10, 0.1, 4]],
  [/sonnet-5/, [2, 10, 0.2, 4]],
  [/sonnet/, [3, 15, 0.3, 6]],
  [/haiku-5-5/, [0.1, 0.5, 0.01, 0.2]],
  [/haiku/, [1, 5, 0.1, 2]],
]
/** Haiku 5.5 charges more for a request whose prompt is over this many tokens. */
const HAIKU_LONG_PROMPT = 100_000
const HAIKU_LONG: Price = [0.5, 2.5, 0.05, 1]

const priceOf = (model: string, prompt: number): Price => {
  const id = model.toLowerCase()
  if (prompt > HAIKU_LONG_PROMPT && /haiku-5-5/.test(id)) return HAIKU_LONG
  return PRICES.find(([re]) => re.test(id))?.[1] ?? [4, 20, 0.2, 8]
}

/** `isRequest`: the usage is one model request, so a prompt-length price applies. */
const costOf = (model: string, u: ModelUsageLike, isRequest: boolean): number => {
  const prompt = isRequest ? u.input_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens : 0
  const [i, o, r, w] = priceOf(model, prompt)
  return (u.input_tokens * i + u.output_tokens * o + u.cache_read_input_tokens * r + u.cache_creation_input_tokens * w) / 1e6
}

/** Haiku 4.5 and the Claude 3 models have a 200K window; the rest 1M. */
const windowOf = (model: string): number => (/haiku-4|claude-3/i.test(model) ? 200_000 : 1_000_000)

/** Reads the status line's figures, with the compaction threshold, into the meter. */
async function refreshMeter($: EngineInterface): Promise<void> {
  try {
    const u = await $.session.usage({ breakdown: 'summary' }).catch(() => $.session.usage())
    const b = u.context.breakdown
    const limits: Limit[] = u.rateLimits.map(r => {
      const at = r.resetsAt === undefined ? NaN : Date.parse(r.resetsAt)
      return { kind: r.kind, percentUsed: r.percentUsed, resetsAt: Number.isFinite(at) ? at : null }
    })
    await update($, meter, m => ({
      ...m,
      tokens: u.context.tokens ?? null,
      window: u.context.window,
      percent: u.context.percent ?? null,
      threshold: b?.isAutoCompactEnabled === false ? null : (b?.autoCompactThreshold ?? null),
      isAutoCompact: b?.isAutoCompactEnabled ?? null,
      usd: u.cost?.usd ?? null,
      startedAt: u.startedAt,
      limits,
    }))
  } catch {
    // keep the last reading
  }
}

/** Advances the pulse: each second while something runs or a countdown is close, every IDLE_BEAT seconds otherwise. */
async function tick($: EngineInterface): Promise<void> {
  beat += 1
  const [t, m, list] = await Promise.all([read($, turn), read($, meter), read($, agents)])
  const now = await $.clock.now()
  const isRunning = (t.startedAt !== null && t.endedAt === null) || list.some(a => a.state === 'running')
  const cacheLeft = m.cacheExpiresAt === null ? Infinity : m.cacheExpiresAt - now
  const isClose = cacheLeft > 0 && cacheLeft <= CACHE_ALERT_MS
  if (!isRunning && !isClose && beat % IDLE_BEAT !== 0) return
  await update($, pulse, p => ({ now, tick: p.tick + 1 }))
}

/** Opens the pane, or seats it if it waits undrawn; never throws. */
async function showPane($: EngineInterface): Promise<boolean> {
  try {
    const opened = await $.ui.open({ id: PANE, title: TITLE })
    return opened.isPlaced
  } catch {
    return false
  }
}

async function readTheme($: EngineInterface): Promise<void> {
  try {
    const row = (await $.config.list()).find(r => r.key === 'theme')
    const isLight = typeof row?.value === 'string' && row.value.startsWith('light')
    await update($, panel, p => (p.isLight === isLight ? p : { ...p, isLight }))
  } catch {
    // no config to read (a headless host, a test): stay dark
  }
}

async function loadPanel($: EngineInterface): Promise<void> {
  try {
    const saved = await $.store.get(STORE_PANEL)
    if (saved === null || typeof saved !== 'object') return
    const s = saved as { isCompact?: unknown; collapsed?: unknown; doneFolded?: unknown }
    await update($, panel, p => ({
      ...p,
      isCompact: s.isCompact === true,
      doneFolded: s.doneFolded === true,
      collapsed: Array.isArray(s.collapsed) ? s.collapsed.filter(isSection) : p.collapsed,
    }))
  } catch {
    // the defaults then
  }
}

async function savePanel($: EngineInterface, p: Panel): Promise<void> {
  try {
    await $.store.set(STORE_PANEL, { isCompact: p.isCompact, collapsed: p.collapsed, doneFolded: p.doneFolded })
  } catch {
    // kept for the session alone
  }
}

async function toggleSection($: EngineInterface, id: SectionId): Promise<void> {
  const next = await update($, panel, p => ({
    ...p,
    // Opening a section from a compact pane expands the pane around it.
    isCompact: false,
    collapsed: p.isCompact ? SECTIONS.filter(s => s !== id) : p.collapsed.includes(id) ? p.collapsed.filter(s => s !== id) : [...p.collapsed, id],
  }))
  await savePanel($, next)
}

async function setCompact($: EngineInterface, isCompact: boolean): Promise<void> {
  const next = await update($, panel, p => ({ ...p, isCompact, collapsed: isCompact ? p.collapsed : [] }))
  await savePanel($, next)
}

async function toggleDone($: EngineInterface): Promise<void> {
  const next = await update($, panel, p => ({ ...p, doneFolded: !p.doneFolded }))
  await savePanel($, next)
}

/** Whether a Nerd Font is installed here: the usual font folders on macOS and Linux. */
async function hasNerdFont($: EngineInterface): Promise<boolean> {
  let home = ''
  try {
    home = (await $.env.get('HOME')) ?? ''
  } catch {
    return false
  }
  if (!home) return false
  for (const dir of [`${home}/Library/Fonts`, '/Library/Fonts', `${home}/.local/share/fonts`, `${home}/.fonts`]) {
    try {
      if ((await $.fs.list(dir)).some(f => /nerd/i.test(f.name))) return true
    } catch {
      // not there
    }
  }
  return false
}

/** `hh:mm` on the local clock. */
const hhmm = (ms: number): string => {
  const d = new Date(ms)
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`
}

// ---------------------------------------------------------------------------
// The ledger: what each turn spends, task by task, and what ccusage reads
// ---------------------------------------------------------------------------

/** The running turn changed, when there is one: steps, tool calls and agents land on it. */
const onLiveTurn = ($: EngineInterface, fn: (t: TurnSpend) => TurnSpend): Promise<Spend | undefined> =>
  quiet(
    update($, spend, s => {
      const last = s.turns[s.turns.length - 1]
      return last === undefined || last.endedAt !== null ? s : { ...s, turns: [...s.turns.slice(0, -1), fn(last)] }
    }),
  )

const setCcusage = ($: EngineInterface, fn: (c: Ccusage) => Ccusage): Promise<Spend | undefined> =>
  quiet(update($, spend, s => ({ ...s, ccusage: fn(s.ccusage) })))

/** The clone's root as configured, `~` and the default spelled out under HOME; '' where ccusage is off. */
async function ccusagePath($: EngineInterface): Promise<string> {
  if (ccusageRoot === 'off') return ''
  let home = ''
  try {
    home = (await $.env.get('HOME')) ?? ''
  } catch {
    home = ''
  }
  if (ccusageRoot === '') return home ? `${home}/${CCUSAGE_DEFAULT}` : ''
  if (ccusageRoot.startsWith('~/')) return home ? `${home}/${ccusageRoot.slice(2)}` : ''
  return ccusageRoot
}

/** Runs ccusage's block and daily reports off the transcripts and keeps what they say; never throws. */
async function refreshCcusage($: EngineInterface, isAsked = false): Promise<void> {
  if (ccusageBusy) return
  const now = await $.clock.now()
  if (!isAsked && now - ccusageAt < CCUSAGE_EVERY_MS) return
  ccusageBusy = true
  ccusageAt = now
  try {
    const root = await ccusagePath($)
    if (root === '') {
      await setCcusage($, c => ({ ...c, status: 'off' }))
      return
    }
    const entry = `${root}/dist/index.js`
    let isBuilt = false
    try {
      isBuilt = await $.fs.exists(entry)
    } catch {
      isBuilt = false
    }
    if (!isBuilt) {
      await setCcusage($, c => ({ ...c, status: 'missing', path: root }))
      return
    }
    await setCcusage($, c => ({ ...c, status: 'reading', path: root }))
    let version: string | null = null
    try {
      const pkg = JSON.parse(await $.fs.read(`${root}/package.json`)) as { version?: unknown }
      if (typeof pkg.version === 'string') version = pkg.version
    } catch {
      version = null
    }
    const day = dayStamp(now)
    const init = { timeoutMs: CCUSAGE_TIMEOUT_MS }
    const [blocks, daily] = await Promise.all([
      $.process.run(['node', entry, 'blocks', '--active', '--json', '--offline'], init),
      $.process.run(['node', entry, 'daily', '--json', '--offline', '--since', day, '--until', day], init),
    ])
    const failed = [blocks, daily].find(r => r.exitCode !== 0)
    if (failed !== undefined) {
      const why = oneLine(failed.stderr || failed.stdout, 120) || `exit ${failed.exitCode}`
      await setCcusage($, c => ({ ...c, at: now, status: 'failed', version, error: why }))
      return
    }
    await setCcusage($, () => ({
      at: now,
      status: 'ready',
      version,
      path: root,
      block: parseBlocks(blocks.stdout),
      today: parseDaily(daily.stdout, dayName(now)),
      error: null,
    }))
  } catch (err) {
    const why = oneLine(err instanceof Error ? err.message : String(err), 120) || 'failed'
    await setCcusage($, c => ({ ...c, at: now, status: 'failed', error: why }))
  } finally {
    ccusageBusy = false
  }
}

const toggleIn = (list: readonly string[], key: string): string[] => (list.includes(key) ? list.filter(k => k !== key) : [...list, key])

async function toggleTurn($: EngineInterface, turnId: string): Promise<void> {
  await quiet(update($, usageView, v => ({ ...v, openTurns: toggleIn(v.openTurns, turnId) })))
}

async function toggleTask($: EngineInterface, key: string): Promise<void> {
  await quiet(update($, usageView, v => ({ ...v, openTasks: toggleIn(v.openTasks, key) })))
}

// ---------------------------------------------------------------------------
// The report: the project's tally over every session, kept in the store
// ---------------------------------------------------------------------------

/** Something this session adds to the project's tally; it waits in state for the next write. */
const tally = ($: EngineInterface, fn: (d: Delta) => Delta): Promise<Report | undefined> =>
  quiet(update($, report, r => ({ ...r, pending: fn(r.pending) })))

/**
 * Writes what the session gathered into the project's tally and reads the tally
 * back, so sessions open in the same project add up; never throws. A write that
 * does not land leaves the delta waiting for the next one.
 */
async function syncReport($: EngineInterface): Promise<void> {
  const box: { taken: Report | null } = { taken: null }
  try {
    const m = await read($, meter)
    await update($, report, r => {
      box.taken = r
      return { ...r, pending: NO_DELTA, baseUsd: m.usd ?? r.baseUsd }
    })
    const taken = box.taken
    if (taken === null || taken.cwd === '') {
      if (taken !== null) await update($, report, r => ({ ...r, pending: restored(r.pending, taken.pending, costNow(taken.pending, m.usd, taken.baseUsd)) }))
      return
    }
    const delta = taken.pending
    const cost = costNow(delta, m.usd, taken.baseUsd)
    const key = reportKey(taken.cwd)
    const now = await $.clock.now()
    let landed: ProjectReport | null = null
    let isWritten = false
    try {
      for (let i = 0; i < REPORT_TRIES && !isWritten; i++) {
        const held = await $.store.get(key, { isVersioned: true })
        const stored = parseReport(held.value)
        if (isEmpty(delta, cost)) {
          landed = stored
          isWritten = true
          break
        }
        const next = merge(stored, delta, cost, now)
        const { isSet } = await $.store.set(key, next, { ifVersion: held.version })
        if (isSet) {
          landed = next
          isWritten = true
        }
      }
    } catch {
      isWritten = false
    }
    await update($, report, r =>
      r.cwd !== taken.cwd
        ? r
        : isWritten
          ? { ...r, project: landed }
          : { ...r, pending: restored(r.pending, delta, cost) },
    )
  } catch {
    // the tally stays as it was
  }
}

// ---------------------------------------------------------------------------
// The task list: a small model reads the prompt, then checks tasks off
// ---------------------------------------------------------------------------

/** One line of what just happened, for the next completion check. */
const note = (line: string): void => {
  progress = [...progress, clip(line.replace(/\s+/g, ' ').trim(), 300)].slice(-60)
}

/** Reads the prompt into a summary and tasks; the raw prompt stands in where the model does not answer. */
async function summarise($: EngineInterface, turnId: string, text: string): Promise<void> {
  let parsed: ReturnType<typeof parsePlan> = null
  try {
    const r = await $.model.complete({
      model: PLAN_MODEL,
      system: SUMMARY_RULES,
      prompt: summaryPrompt(text),
      maxTokens: 400,
      effort: 'low',
      timeoutMs: 20_000,
    })
    if (r.isAnswered) parsed = parsePlan(r.text)
  } catch {
    // a refused request: the raw prompt stands in
  }
  const got = parsed
  await quiet(
    update($, plan, (p): Plan =>
      p.turnId !== turnId ? p : got !== null ? { ...p, status: 'ready', summary: got.summary, items: got.items } : { ...p, status: 'failed' },
    ),
  )
  if (got !== null) await quiet(update($, spend, s => ({ ...s, turns: mapTurn(s.turns, turnId, t => planned(t, got.summary, got.items)) })))
}

/** Asks which open tasks the progress so far (and the answer, at the end) shows as done; a mark never comes off. */
async function judge($: EngineInterface, turnId: string, answer: string | null): Promise<void> {
  if (judging) return
  judging = true
  try {
    const p = await read($, plan)
    if (p.turnId !== turnId || p.status !== 'ready' || p.items.every(i => i.done)) return
    const now = await $.clock.now()
    lastJudgeAt = now
    judgedUpTo = progress.length
    const r = await $.model.complete({
      model: PLAN_MODEL,
      system: JUDGE_RULES,
      prompt: judgePrompt(p.items, progress, answer),
      maxTokens: 100,
      effort: 'low',
      timeoutMs: 15_000,
    })
    const done = r.isAnswered ? parseDone(r.text, p.items.length) : null
    if (done === null || done.length === 0) return
    const marked = await quiet(
      update($, plan, (cur): Plan =>
        cur.turnId !== turnId
          ? cur
          : { ...cur, checkedAt: now, items: cur.items.map((it, i): TaskItem => (done.includes(i + 1) ? { ...it, done: true } : it)) },
      ),
    )
    if (marked !== undefined && marked.turnId === turnId) {
      const items = marked.items
      await quiet(update($, spend, s => ({ ...s, turns: mapTurn(s.turns, turnId, t => synced(t, items)) })))
    }
  } catch {
    // the marks stay as they are
  } finally {
    judging = false
  }
}

/** A check when something new happened and enough time has passed; always one at the end of the turn. */
async function maybeJudge($: EngineInterface, turnId: string, answer: string | null): Promise<void> {
  if (!tasksOn || judging) return
  if (answer === null) {
    const now = await $.clock.now()
    if (progress.length <= judgedUpTo || now - lastJudgeAt < JUDGE_EVERY_MS) return
  }
  await judge($, turnId, answer)
}

// ---------------------------------------------------------------------------
// The avatar
// ---------------------------------------------------------------------------

type Face = { eyes: string; mouth: string; word: string; look: Eyes }

const FACES: Record<Phase, Face> = {
  idle: { eyes: 'o   o', mouth: '  _  ', word: 'idle', look: 'open' },
  thinking: { eyes: 'o   o', mouth: '  ~  ', word: 'thinking', look: 'open' },
  writing: { eyes: '-   -', mouth: '  =  ', word: 'writing', look: 'low' },
  tool: { eyes: '@   @', mouth: '  o  ', word: 'working', look: 'open' },
  done: { eyes: '^   ^', mouth: ' \\_/ ', word: 'done', look: 'high' },
  error: { eyes: 'x   x', mouth: '  ^  ', word: 'error', look: 'open' },
  aborted: { eyes: '-   -', mouth: '  .  ', word: 'stopped', look: 'low' },
}

const ANTENNA = ['|', '/', '-', '\\']

/** The text face, drawn where the surface has no Raster. */
function avatar(phase: Phase, tick: number, isRunning: boolean): string[] {
  const face = FACES[phase]
  // Idle, a slow blink every few beats keeps the face alive without noise.
  const blink = isRunning ? tick % 6 === 0 : tick % 7 === 0
  const eyes = blink ? '-   -' : face.eyes
  const antenna = isRunning ? (ANTENNA[tick % ANTENNA.length] ?? '|') : phase === 'done' ? '*' : 'o'
  return [`     (${antenna})`, ' ╭───────╮', ` │ ${eyes} │`, ` │ ${face.mouth} │`, ' ╰───────╯']
}

const faceColor = (p: Palette, phase: Phase): string =>
  ({ idle: p.muted, thinking: p.accent, writing: p.accent, tool: p.kinds.shell, done: p.ok, error: p.bad, aborted: p.warn })[phase]

// ---------------------------------------------------------------------------
// Hooks
// ---------------------------------------------------------------------------

export const register: Register = (on, options) => {
  glyphSetting = typeof options?.glyphs === 'string' ? options.glyphs : 'auto'
  avatarOn = options?.avatar !== 'off'
  openAtStart = options?.start !== 'off'
  tasksOn = options?.tasks !== 'off'
  ccusageRoot = typeof options?.ccusage === 'string' ? options.ccusage.trim() : ''
  glyphs = glyphSetting === 'nerd' ? NERD : PLAIN

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: COMMAND,
      description: 'Show the agent pane; args: compact | expand | close | reset | reset-report',
    })

    // A turn, tool or agent left running by a reload mid-way is over by now.
    const now = await $.clock.now()
    await update($, turn, (t): Turn =>
      t.startedAt !== null && t.endedAt === null ? { ...t, endedAt: now, phase: 'idle', detail: IDLE.detail } : t,
    )
    await update($, tools, list => list.map((r): ToolRow => (r.state === 'running' ? { ...r, state: 'failed', endedAt: now } : r)))
    await update($, agents, list => list.map((a): AgentRow => (a.state === 'running' ? { ...a, state: 'failed', endedAt: now } : a)))
    await update($, spend, s => ({
      ...s,
      turns: s.turns.map((t): TurnSpend =>
        t.endedAt === null
          ? {
              ...t,
              endedAt: now,
              outcome: 'error',
              tasks: t.tasks.map((task): TaskSpend => ({
                ...task,
                agents: task.agents.map((a): AgentSpend => (a.state === 'running' ? { ...a, state: 'failed' } : a)),
              })),
            }
          : t,
      ),
    }))
    await update($, pulse, p => ({ now, tick: p.tick + 1 }))
    await update($, place, (): Place => ({ cwd: e.cwd }))
    await loadPanel($)
    await readTheme($)
    await refreshMeter($)
    feedBroken = false

    // The project's tally: this session counts once, and its cost from here on.
    const usdNow = (await read($, meter)).usd
    await update($, report, (r): Report => {
      const here = r.cwd === e.cwd ? r : { ...r, cwd: e.cwd, project: null }
      return {
        ...here,
        baseUsd: here.baseUsd ?? usdNow,
        isCounted: true,
        pending: here.isCounted ? here.pending : { ...here.pending, sessions: here.pending.sessions + 1 },
      }
    })
    await syncReport($)

    if (glyphSetting === 'auto') glyphs = (await hasNerdFont($)) ? NERD : PLAIN

    if (openAtStart) {
      const isPlaced = await showPane($)
      if (!isPlaced) {
        $.ui.toast(`Agent pane is waiting for room. It seats itself at your first prompt, or type /${COMMAND}.`, {
          timeoutMs: 8000,
        })
      }
    }

    $.clock.every(1000, () => {
      void tick($)
    })
    void refreshCcusage($, true)

    return next(e)
  })

  on('config.set', { key: 'theme' }, async ($, e, next) => {
    const result = await next(e)
    await readTheme($)
    return result
  })

  // /cd, a worktree move or the host's directory change: the banner follows.
  on('classic.CwdChanged', async ($, e, next) => {
    await quiet(update($, place, (): Place => ({ cwd: e.new_cwd })))
    // What was gathered so far belongs to the project just left; the tally shown is the new one's.
    await syncReport($)
    await quiet(update($, report, (r): Report => (r.cwd === e.new_cwd ? r : { ...r, cwd: e.new_cwd, project: null })))
    await syncReport($)
    return next(e)
  })

  // The last word of a session: what a background agent or a late reading added since the last turn.
  on('session.end', async ($, e, next) => {
    await refreshMeter($)
    await syncReport($)
    return next(e)
  })

  on('command.run', { command: COMMAND }, async ($, e) => {
    const arg = e.args.trim()
    if (arg === 'compact' || arg === 'expand') {
      await setCompact($, arg === 'compact')
      await showPane($)
      return { text: arg === 'compact' ? 'Agent pane is compact.' : 'Agent pane is expanded.' }
    }
    if (arg === 'close') {
      await $.ui.close({ id: PANE }).catch(() => undefined)
      return { text: 'Agent pane closed.' }
    }
    if (arg === 'reset') {
      await update($, history, () => NO_HISTORY)
      await update($, tools, () => [])
      await update($, agents, () => [])
      await update($, meter, m => ({ ...m, compactions: 0, lastCompactAt: null }))
      await update($, spend, s => ({ ...NO_SPEND, ccusage: s.ccusage }))
      return { text: 'Agent pane history cleared.' }
    }
    if (arg === 'reset-report') {
      // The project's tally starts over from now, this session its first.
      await refreshMeter($)
      const usd = (await read($, meter)).usd
      const r = await read($, report)
      if (r.cwd !== '') await $.store.delete(reportKey(r.cwd)).catch(() => undefined)
      await update($, report, (cur): Report => ({ ...cur, project: null, baseUsd: usd, pending: { ...NO_DELTA, sessions: 1 } }))
      await syncReport($)
      return { text: `Report for ${baseName(r.cwd)} starts over from now.` }
    }
    const isPlaced = await showPane($)
    await refreshMeter($)
    void refreshCcusage($, true)
    return { text: isPlaced ? 'Agent pane is open.' : 'Agent pane is open but waits for a wider terminal.' }
  })

  // The person's prompt is behind this open, so a pane that waited undrawn on
  // a narrow terminal is seated here, at any width.
  on('prompt.submit', async ($, e, next) => {
    if (openAtStart) {
      try {
        const mine = (await $.ui.panes()).find(pane => pane.id === PANE)
        if (mine === undefined || !mine.isPlaced) await showPane($)
      } catch {
        // the pane is a courtesy, never a gate on the prompt
      }
    }
    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    const now = await $.clock.now()
    const task = oneLine(e.text, 200)
    const [m, before] = await Promise.all([read($, meter), read($, turn)])
    await update($, turn, (t): Turn => ({
      ...IDLE,
      turnId: e.turnId,
      task: task || t.task,
      model: t.model,
      speed: before.speed,
      costAtStart: m.usd,
      startedAt: now,
      phase: 'thinking',
      detail: 'reading your prompt',
    }))
    await update($, pulse, p => ({ now, tick: p.tick + 1 }))

    // The task list starts over: the small model reads this prompt while the turn goes on.
    progress = []
    lastJudgeAt = 0
    judgedUpTo = 0
    const wantsPlan = tasksOn && e.text.trim().length >= 3
    await update($, plan, (): Plan => ({ ...NO_PLAN, turnId: e.turnId, status: wantsPlan ? 'reading' : 'none' }))
    await update($, spend, s => ({ ...s, turns: [...s.turns, newTurn(e.turnId, oneLine(e.text, 100), now)].slice(-KEEP_TURNS) }))
    await update($, usageView, (): UsageView => ({ openTurns: [e.turnId], openTasks: [] }))
    if (wantsPlan) void summarise($, e.turnId, e.text)
    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    if (e.agentId !== undefined) {
      // A subagent's request: its tokens, context, cost and effort on its row.
      const result = yield* next(e)
      const u = result.usage
      if (u) {
        const agentId = e.agentId
        const model = u.model || e.model
        const effort = typeof e.effort === 'string' ? e.effort : typeof e.effort === 'number' ? String(e.effort) : undefined
        await quiet(
          update($, agents, list =>
            list.map((a): AgentRow =>
              a.id === agentId
                ? {
                    ...a,
                    model,
                    steps: a.steps + 1,
                    tokens: a.tokens + sumModel(u),
                    contextTokens: sumModel(u),
                    costUsd: a.costUsd + costOf(model, u, true),
                    ...(effort !== undefined ? { effort } : {}),
                  }
                : a,
            ),
          ),
        )
        await quiet(
          update($, spend, s => ({
            ...s,
            turns: updateAgent(s.turns, agentId, a => ({ ...a, tokens: a.tokens + sumModel(u), costUsd: a.costUsd + costOf(model, u, true) })),
          })),
        )
        await tally($, d => ({ ...d, agentTokens: d.agentTokens + sumModel(u), estUsd: d.estUsd + costOf(model, u, true) }))
      }
      return result
    }

    await update($, turn, (t): Turn => ({
      ...t,
      steps: e.index + 1,
      model: e.model,
      phase: 'thinking',
      detail: 'waiting for the model',
    }))

    const stream = next(e)
    let seen: string | null = null
    /** What the model said this request, for the completion check. */
    let said = ''
    // Timed from the first item of the response, so time-to-first-token is left out.
    let startedAt: number | null = null
    for await (const chunk of stream) {
      if (startedAt === null) startedAt = await $.clock.now()
      if (chunk.kind === 'text' && said.length < 2000) said += chunk.text
      if (chunk.kind === 'thinking' || chunk.kind === 'text' || chunk.kind === 'tool') {
        const mark = chunk.kind === 'tool' ? `tool:${chunk.id}` : chunk.kind
        if (mark !== seen) {
          seen = mark
          const phase: Phase = chunk.kind === 'text' ? 'writing' : chunk.kind === 'tool' ? 'tool' : 'thinking'
          const detail =
            chunk.kind === 'text' ? 'writing the answer' : chunk.kind === 'tool' ? `preparing ${label(chunk.name)}` : 'thinking'
          await update($, turn, (t): Turn => ({ ...t, phase, detail }))
        }
      } else if (chunk.kind === 'stop' && chunk.usage !== null) {
        const u = chunk.usage
        const got = fromModel(u)
        const seconds = ((await $.clock.now()) - startedAt) / 1000
        // Short responses are mostly tool-call stubs and one-burst replies cannot be timed.
        const rate = got.output / seconds
        const speed = got.output >= 20 && seconds >= 0.5 && rate <= 1000 ? Math.round(rate) : null
        await update($, turn, (t): Turn => ({
          ...t,
          usage: add(t.usage, got),
          model: u.model ?? t.model,
          speed: speed ?? t.speed,
        }))
        const stepModel = u.model ?? e.model
        await onLiveTurn($, t => addStep(t, got, costOf(stepModel, u, true)))
        await tally($, d => ({ ...d, estUsd: d.estUsd + costOf(stepModel, u, true) }))
      }
      yield chunk
    }
    await refreshMeter($)
    if (said.trim().length > 0) note(`the agent said: ${said.trim()}`)
    const cur = await read($, turn)
    if (cur.turnId !== null) void maybeJudge($, cur.turnId, null)
    return await stream.result
  })

  on('tool.call', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)

    const tool = String(e.tool)
    const detail = describeTool(tool, e as unknown as Record<string, unknown>)
    const startedAt = await $.clock.now()
    const row: ToolRow = { id: e.tool_use_id, tool, detail, state: 'running', startedAt, endedAt: null }
    await quiet(update($, tools, list => [...list, row].slice(-KEEP_TOOLS)))
    await quiet(update($, turn, (t): Turn => ({ ...t, toolCalls: t.toolCalls + 1, phase: 'tool', detail: activity(tool, detail) })))
    await onLiveTurn($, t => addTool(t, tag(tool)))
    await tally($, d => ({ ...d, toolCalls: d.toolCalls + 1 }))

    let isError = true
    try {
      const ran = await next(e)
      isError = ran.deny !== undefined || ran.isError === true
      return ran
    } finally {
      const endedAt = await $.clock.now()
      note(`${label(tool)}: ${detail || tool}${isError ? ' (failed)' : ''}`)
      const list = await quiet(
        update($, tools, list => list.map((one): ToolRow => (one.id === row.id ? { ...one, state: isError ? 'failed' : 'done', endedAt } : one))),
      )
      const stillRunning = list?.some(one => one.state === 'running') ?? false
      if (!stillRunning) {
        await quiet(
          update($, turn, (t): Turn =>
            t.phase === 'tool' ? { ...t, phase: 'thinking', detail: `reading the ${label(tool)} result` } : t,
          ),
        )
      }
    }
  })

  on('agent.spawn', async ($, e, next) => {
    const started = await next(e)
    if (started.deny !== undefined) return started
    const now = await $.clock.now()
    const row: AgentRow = {
      id: started.agentId ?? e.tool_use_id,
      description: oneLine(e.description, 80),
      type: e.subagentType,
      model: started.model,
      state: 'running',
      startedAt: now,
      endedAt: null,
      tokens: 0,
      steps: 0,
      contextTokens: 0,
      costUsd: 0,
    }
    await quiet(update($, agents, list => [...list.filter(a => a.id !== row.id), row].slice(-KEEP_AGENTS)))
    await onLiveTurn($, t => addAgent(t, { id: row.id, type: row.type, description: row.description, tokens: 0, costUsd: 0, state: 'running' }))
    await tally($, d => ({ ...d, agents: d.agents + 1 }))
    await quiet(update($, pulse, p => ({ now, tick: p.tick + 1 })))
    return started
  })

  on('turn.complete', async ($, e, next) => {
    const now = await $.clock.now()
    if (e.agentId !== undefined) {
      const agentId = e.agentId
      // A run whose steps went unseen reaches the project's tally by the turn's own sum.
      const seen = (await read($, agents)).find(a => a.id === agentId)
      if (seen !== undefined && seen.steps === 0 && e.usage) {
        const unseen = e.usage
        await tally($, d => ({ ...d, agentTokens: d.agentTokens + sumModel(unseen), estUsd: d.estUsd + costOf(unseen.model || seen.model, unseen, false) }))
      }
      await quiet(
        update($, agents, list =>
          list.map((a): AgentRow => {
            if (a.id !== agentId) return a
            // A run whose steps went unseen still gets the turn's own sum.
            const unseen = a.steps === 0 && e.usage ? e.usage : null
            const model = e.usage?.model || a.model
            return {
              ...a,
              state: e.reason === 'answer' ? 'done' : 'failed',
              endedAt: now,
              model,
              tokens: unseen ? sumModel(unseen) : a.tokens,
              costUsd: unseen ? costOf(model, unseen, false) : a.costUsd,
            }
          }),
        ),
      )
      await quiet(
        update($, spend, s => ({
          ...s,
          turns: updateAgent(s.turns, agentId, (a): AgentSpend => {
            const unseen = a.tokens === 0 && e.usage ? e.usage : null
            return {
              ...a,
              state: e.reason === 'answer' ? 'done' : 'failed',
              tokens: unseen ? sumModel(unseen) : a.tokens,
              costUsd: unseen ? costOf(unseen.model ?? '', unseen, false) : a.costUsd,
            }
          }),
        })),
      )
      return next(e)
    }

    const phase: Phase = e.reason === 'answer' ? 'done' : e.reason === 'aborted' ? 'aborted' : 'error'
    const detail =
      e.reason === 'answer'
        ? `answered in ${fmtDur(e.durationMs)}`
        : e.reason === 'aborted'
          ? 'interrupted'
          : e.reason === 'refusal'
            ? 'the model refused'
            : 'ended on an API error'
    const reported = e.usage ? fromModel(e.usage) : null

    const before = await read($, turn)
    const spent = reported ?? before.usage
    await update($, turn, (t): Turn => ({
      ...t,
      // The engine's own duration wins over our clock, so the pane and the
      // transcript's "Baked for 42s" line agree.
      startedAt: now - e.durationMs,
      endedAt: now,
      phase,
      detail,
      usage: spent,
      model: e.usage?.model ?? t.model,
    }))
    await refreshMeter($)
    const m = await read($, meter)
    await update($, history, hist => ({
      turns: hist.turns + 1,
      usage: add(hist.usage, spent),
      durations: e.reason === 'answer' ? [...hist.durations, e.durationMs].slice(-KEEP_DURATIONS) : hist.durations,
      contextTrail: m.tokens === null ? hist.contextTrail : [...hist.contextTrail, m.tokens].slice(-KEEP_TRAIL),
    }))
    // The last response wrote the prompt cache: it stays warm for the TTL.
    await update($, meter, cur => ({ ...cur, cacheExpiresAt: now + CACHE_TTL_MS }))
    const ended = e.usage
    await update($, spend, s => ({
      ...s,
      turns: mapTurn(s.turns, e.turnId, (t): TurnSpend => {
        // A turn whose steps went unseen (a reload mid-way) still gets the turn's own sum.
        const unseen = ended && t.tasks.every(task => task.steps === 0) ? ended : null
        const counted = unseen ? addStep(t, fromModel(unseen), costOf(unseen.model ?? '', unseen, false)) : t
        return { ...counted, endedAt: now, outcome: e.reason === 'answer' ? 'answer' : e.reason === 'aborted' ? 'aborted' : 'error' }
      }),
    }))
    // The turn joins the project's tally: its length, its tokens, and the cost reading since the last write.
    const unseenCost = ended && before.steps === 0 ? costOf(ended.model ?? '', ended, false) : 0
    await tally($, d => ({ ...d, turns: d.turns + 1, timeMs: d.timeMs + e.durationMs, usage: add(d.usage, spent), estUsd: d.estUsd + unseenCost }))
    await syncReport($)
    await update($, pulse, p => ({ now, tick: p.tick + 1 }))
    // The answer is the last word on which tasks got done.
    if (e.reason === 'answer') void maybeJudge($, e.turnId, String(e.answer ?? '').trim() || '(no text)')
    void refreshCcusage($)
    return next(e)
  })

  // Count the compactions of the main conversation; the pace toward the next
  // one starts over after each.
  on('session.compact', async ($, e, next) => {
    const compacted = await next(e)
    if (e.agentId === undefined && e.trigger !== 'precompute' && !('skip' in compacted)) {
      const now = await $.clock.now()
      await quiet(update($, meter, m => ({ ...m, compactions: m.compactions + 1, lastCompactAt: now })))
      await quiet(update($, history, hist => ({ ...hist, contextTrail: [] })))
    }
    return compacted
  })

  // The feed's surface module failed: the pane draws its rows itself from now on.
  on('ui.fault', async ($, e, next) => {
    feedBroken = true
    $.ui.invalidate('ui.render')
    return next(e)
  })

  // -------------------------------------------------------------------------
  // The drawing
  // -------------------------------------------------------------------------

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const ui = $.ui.resolve(e)
    const { Box, Text, Button } = ui
    const Client = 'Client' in ui && !feedBroken ? ui.Client : null
    const Raster = 'Raster' in ui ? ui.Raster : null
    const [t, hist, list, agentList, p, m, pn, pl, tk, sp, view, rp] = await Promise.all([
      read($, turn),
      read($, history),
      read($, tools),
      read($, agents),
      read($, pulse),
      read($, meter),
      read($, panel),
      read($, place),
      read($, plan),
      read($, spend),
      read($, usageView),
      read($, report),
    ])

    const pal = pn.isLight ? LIGHT : DARK
    const g = glyphs
    const now = p.now
    const width = Math.max(24, e.props.bodyColumns)
    const bodyRows = Math.max(8, e.props.scroll.bodyRows)
    const inline = e.props.placement === 'inline'
    const isRunning = t.startedAt !== null && t.endedAt === null
    const elapsed = t.startedAt === null ? 0 : Math.max(0, (t.endedAt ?? now) - t.startedAt)
    const face = FACES[t.phase]
    const tone = faceColor(pal, t.phase)
    const isOpen = (id: SectionId) => !pn.isCompact && !pn.collapsed.includes(id)
    const runningTools = list.filter(r => r.state === 'running').length
    const runningAgents = agentList.filter(a => a.state === 'running').length
    const typical = median(hist.durations)
    const sessionAge = m.startedAt !== null ? fmtAge(Math.max(0, now - m.startedAt)) : null
    const barW = Math.max(8, Math.min(26, width - 20))
    const spin = g.spinner[p.tick % g.spinner.length] ?? g.running
    const heat = (ratio: number) => (ratio >= 0.9 ? pal.bad : ratio >= 0.75 ? pal.warn : pal.ok)

    // The agents: running first, then the latest finished, folded or not.
    const running = agentList.filter(a => a.state === 'running').reverse()
    const finished = agentList.filter(a => a.state !== 'running').reverse()
    const shownRunning = running.slice(0, SHOW_AGENTS)
    const shownFinished = pn.doneFolded ? [] : finished.slice(0, Math.max(1, SHOW_AGENTS - shownRunning.length))
    const hasCards = width >= 38
    const agentRows =
      (hasCards ? 4 : 1) + (running.length > 0 ? 1 + shownRunning.length * 5 : 0) + (finished.length > 0 ? 1 + shownFinished.length * 5 : 0)

    // The task list, when the small model has read this turn's prompt.
    const items: TaskItem[] = tk.turnId === t.turnId ? tk.items : []
    const planReady = tk.status === 'ready' && items.length > 0
    const doneCount = items.filter(i => i.done).length
    const taskRows = planReady && items.length > 1 ? 1 + items.length : 2

    // The project's name heads the pane: big pixel letters where a Raster draws and there is room, bold text otherwise.
    const project = baseName(pl.cwd)
    const bigName = Raster !== null && !pn.isCompact && !inline && bodyRows >= 20

    // The avatar goes first when the pane is short.
    const showAvatar = avatarOn && !pn.isCompact && !inline && bodyRows >= 30
    const shown = SECTIONS.filter(id => id !== 'agents' || agentList.length > 0)

    // -- pieces ------------------------------------------------------------

    const bar = (ratio: number, color: string, w = barW) => {
      const n = Math.round(Math.min(1, Math.max(0, ratio)) * w)
      return (
        <Text>
          {n > 0 && <Text color={color}>{g.fill.repeat(n)}</Text>}
          {w - n > 0 && <Text color={pal.faint}>{g.track.repeat(w - n)}</Text>}
        </Text>
      )
    }

    const dim = (text: string) => (
      <Text color={pal.muted} wrap="truncate-end">
        {text}
      </Text>
    )

    const rule = (w: number) => <Text color={pal.faint}>{g.rule.repeat(Math.max(1, w))}</Text>

    const section = (id: SectionId, title: string, right: RenderElement | string | null, body: () => RenderElement[]): RenderElement[] => {
      const open = isOpen(id)
      const head = (
        <Box key={`row-${id}`} flexDirection="row" height={1} overflow="hidden" hover={{ backgroundColor: pal.hoverBg }}>
          <Button key={`sec-${id}`} plain onPress={() => void toggleSection($, id)}>
            {`${open ? g.open : g.closed} `}
            <Text bold color={pal.accent}>
              {title}
            </Text>
          </Button>
          <Box flexGrow={1} />
          {typeof right === 'string' ? dim(right) : right}
          <Text> </Text>
        </Box>
      )
      if (!open) return [head]
      return [
        head,
        <Box flexDirection="column" paddingLeft={2} paddingRight={1}>
          {body()}
        </Box>,
      ]
    }

    // -- the head: Clawd, name, state, the NOW line ------------------------

    const model = t.model !== null ? modelName(t.model) : null
    const dots = isRunning ? '.'.repeat((p.tick % 3) + 1) : ''
    const stats = isRunning
      ? `step ${t.steps} · ${plural(t.toolCalls, 'tool call')}${runningAgents > 0 ? ` · ${plural(runningAgents, 'agent')}` : ''}`
      : hist.turns > 0
        ? `${plural(hist.turns, 'turn')} this session`
        : 'no turn yet'
    const turnCost = t.costAtStart !== null && m.usd !== null ? Math.max(0, m.usd - t.costAtStart) : null
    const costLine =
      m.usd === null ? 'no cost reading yet' : `${turnCost !== null ? `${fmtUsd(turnCost)} this turn · ` : ''}${fmtUsd(m.usd)} total`
    const nowLine = (
      <Text wrap="truncate-end">
        <Text color={tone}>{`${isRunning ? spin : g.running} `}</Text>
        {t.detail}
      </Text>
    )
    // Clawd's hat takes the phase's colour; a clay hat on a clay body is lifted a shade.
    const hat = tone === pal.accent ? mix(pal.accent, '#ffffff', 0.4) : tone
    const blink = isRunning ? p.tick % 6 === 0 : p.tick % 7 === 0
    const eyes: Eyes = blink && face.look === 'open' ? 'low' : face.look
    const clawdSprite = clawd({ hat, eyes, frame: isRunning ? p.tick : 1, ...(t.phase === 'error' ? { eyeColor: pal.bad } : {}) })
    const portrait =
      Raster !== null ? (
        <Box width={16} flexShrink={0}>
          <Raster key="clawd" columns={clawdSprite.columns} rows={clawdSprite.rows} cells={clawdSprite.cells} />
        </Box>
      ) : (
        <Box flexDirection="column" width={11} flexShrink={0}>
          {avatar(t.phase, p.tick, isRunning).map(line => (
            <Text color={tone}>{line}</Text>
          ))}
        </Box>
      )
    const head = showAvatar ? (
      <Box flexDirection="row" gap={1}>
        {portrait}
        <Box flexDirection="column" flexGrow={1}>
          <Text wrap="truncate-end">
            <Text bold>Claude</Text>
            {model !== null && <Text color={pal.muted}>{`  ${model}`}</Text>}
          </Text>
          <Text color={tone}>
            {face.word}
            {dots}
          </Text>
          {dim(stats)}
          {nowLine}
          {dim(costLine)}
        </Box>
      </Box>
    ) : (
      <Box flexDirection="column">
        <Text wrap="truncate-end">
          <Text bold>Claude</Text>
          <Text color={tone}>{`  ${face.word}${dots}`}</Text>
          <Text color={pal.muted}>{`  ${model !== null ? model + ' · ' : ''}${stats}`}</Text>
        </Text>
        {nowLine}
      </Box>
    )

    // -- TASK: the prompt read into tasks, each ticked off as it gets done ----

    const taskLine = t.task || 'nothing yet'
    const taskRight =
      planReady && items.length > 1
        ? `${doneCount}/${items.length} done`
        : isOpen('task')
          ? tk.status === 'reading'
            ? `${spin} reading`
            : null
          : planReady
            ? tk.summary
            : taskLine
    const taskRow = (it: TaskItem) => (
      <Text wrap="truncate-end">
        <Text color={it.done ? pal.ok : pal.muted}>{`${it.done ? g.done : g.todo} `}</Text>
        <Text dimColor={it.done}>{it.text}</Text>
      </Text>
    )
    const taskBody = (): RenderElement[] => {
      if (!planReady) {
        // The raw prompt, until the model has read it or where it could not.
        if (tk.status === 'reading') {
          return [
            <Text wrap="truncate-end">{t.task || 'nothing yet: type a prompt'}</Text>,
            dim(`${spin} reading the prompt into tasks`),
          ]
        }
        return [
          <Box height={2} overflow="hidden">
            <Text wrap="wrap">{t.task || 'nothing yet: type a prompt'}</Text>
          </Box>,
        ]
      }
      const first = items[0]
      if (items.length === 1 && first !== undefined) {
        return [taskRow(first), dim(tk.summary !== first.text ? tk.summary : taskLine)]
      }
      return [
        <Text bold wrap="truncate-end">
          {tk.summary}
        </Text>,
        ...items.map(taskRow),
      ]
    }

    // -- TURN: elapsed against the median of this session's answered turns -

    const turnRight =
      t.startedAt === null ? 'no turn yet' : isRunning ? `${fmtDur(elapsed)}${typical !== null ? ` / ~${fmtDur(typical)}` : ''}` : `last ${fmtDur(elapsed)}`
    const turnBody = (): RenderElement[] => {
      const line1 =
        t.startedAt === null ? (
          dim('a turn starts with your prompt')
        ) : !isRunning ? (
          dim(`answered in ${fmtDur(elapsed)}${typical !== null ? ` · typical ${fmtDur(typical)}` : ''}`)
        ) : typical === null ? (
          dim('first turn · no estimate yet')
        ) : (
          <Text wrap="truncate-end">
            {bar(elapsed / typical, elapsed > typical ? pal.warn : pal.accent)}
            <Text color={pal.muted}>{elapsed <= typical ? ` ~${fmtDur(typical - elapsed)} left` : ` +${fmtDur(elapsed - typical)} over`}</Text>
          </Text>
        )
      const bits: string[] = []
      if (t.speed !== null) bits.push(`${t.speed} tok/s`)
      if (turnCost !== null && isRunning) bits.push(`${fmtUsd(turnCost)} so far`)
      if (hist.durations.length > 0) bits.push(`estimate from ${plural(hist.durations.length, 'past turn')}`)
      return [line1, dim(bits.length > 0 ? bits.join(' · ') : 'speed and cost show after the first reply')]
    }

    // -- CONTEXT: how full the window is and how far the next compaction is -

    const cap = m.threshold ?? m.window
    const hasContext = m.tokens !== null && m.window !== null
    const pct = hasContext ? (m.percent ?? Math.round(((m.tokens ?? 0) / (m.window ?? 1)) * 100)) : null
    const ratio = hasContext && cap !== null ? (m.tokens ?? 0) / cap : 0
    const contextRight =
      hasContext && pct !== null ? (
        <Text wrap="truncate-end">
          <Text color={pal.muted}>{`${fmtK(m.tokens ?? 0)} / ${fmtK(m.window ?? 0)} · `}</Text>
          <Text color={heat(ratio)}>{`${pct}%`}</Text>
        </Text>
      ) : (
        'no reading yet'
      )
    const contextBody = (): RenderElement[] => {
      if (!hasContext) return [dim('the window is read after the first reply'), dim('')]
      const left = cap === null ? null : Math.max(0, cap - (m.tokens ?? 0))
      const what =
        left === null ? '' : m.isAutoCompact === false ? ` ${fmtK(left)} free · auto-compact off` : ` compact in ~${fmtK(left)}`
      const perTurn = pace(hist.contextTrail)
      const bits: string[] = []
      const trail = spark(hist.contextTrail, 8)
      if (trail) bits.push(trail)
      if (perTurn !== null) bits.push(`+${fmtK(Math.round(perTurn))}/turn`)
      if (perTurn !== null && left !== null && left > 0 && m.isAutoCompact !== false) {
        bits.push(`~${plural(Math.max(1, Math.round(left / perTurn)), 'turn')} left`)
      }
      if (m.compactions > 0) {
        const ago = m.lastCompactAt !== null ? ` (${fmtAge(Math.max(0, now - m.lastCompactAt))} ago)` : ''
        bits.push(`compacted ${m.compactions}×${ago}`)
      }
      return [
        <Text wrap="truncate-end">
          {bar(ratio, heat(ratio))}
          <Text color={pal.muted}>{what}</Text>
        </Text>,
        dim(bits.length > 0 ? bits.join(' · ') : 'the pace shows after a few turns'),
      ]
    }

    // -- USAGE: the session's token mix, then each turn's tasks with what they cost --

    const innerW = width - 4
    const liveUsage = isRunning ? add(hist.usage, t.usage) : hist.usage
    const sessionCost = m.usd ?? sp.turns.reduce((sum, tn) => sum + spentCost(tn), 0)
    const usageRight = `${fmtUsd(sessionCost)} · ${fmtK(total(liveUsage))}`

    /** Tokens and cost, right-aligned in two columns; a dot where there is nothing yet. */
    const amount = (tokens: number, cost: number, isLive: boolean) => (
      <Text>
        <Text color={pal.muted}>{(tokens > 0 ? fmtK(tokens) : '·').padStart(7)}</Text>
        <Text bold={isLive} color={cost > 0 ? undefined : pal.muted}>
          {(cost > 0 ? fmtUsd(cost) : '·').padStart(7)}
        </Text>
      </Text>
    )

    /** A row of the ledger: a lead (caret, mark), the text, the amount at the right; pressable where `onPress` is given. */
    const ledgerRow = (key: string, indent: number, lead: RenderElement, text: RenderElement, right: RenderElement, onPress: (() => void) | null) => {
      const body = (
        <Text wrap="truncate-end">
          {' '.repeat(indent)}
          {lead}
          {text}
        </Text>
      )
      return (
        <Box key={`row-${key}`} flexDirection="row" height={1} overflow="hidden" {...(onPress !== null ? { hover: { backgroundColor: pal.hoverBg } } : {})}>
          <Box flexShrink={1} overflow="hidden">
            {onPress !== null ? (
              <Button key={key} plain onPress={onPress}>
                {body}
              </Button>
            ) : (
              body
            )}
          </Box>
          <Box flexGrow={1} />
          {right}
        </Box>
      )
    }

    /** The token mix as one stacked bar: output, input, cache written, cache read. */
    const mixBar = (u: Usage, w: number) => {
      const parts: [number, string][] = [
        [u.output, pal.accent],
        [u.input, pal.kinds.shell],
        [u.cacheWrite, pal.kinds.write],
        [u.cacheRead, pal.muted],
      ]
      const sum = total(u)
      if (sum === 0 || w < parts.length) return <Text color={pal.faint}>{g.track.repeat(Math.max(1, w))}</Text>
      // Every kind present gets a cell; the rest go by share, the largest remainders first.
      const present: number[] = parts.map(([n]) => (n > 0 ? 1 : 0))
      const spare = w - present.reduce((a, b) => a + b, 0)
      const shares = parts.map(([n]) => (n / sum) * spare)
      const cells = present.map((c, i) => c + Math.floor(shares[i] ?? 0))
      let left = w - cells.reduce((a, b) => a + b, 0)
      const order = shares.map((share, i) => ({ r: share - Math.floor(share), i })).sort((a, b) => b.r - a.r)
      for (const { i } of order) {
        if (left <= 0) break
        if ((parts[i]?.[0] ?? 0) > 0) {
          cells[i] = (cells[i] ?? 0) + 1
          left -= 1
        }
      }
      return (
        <Text>
          {parts.map(([, color], i) => (cells[i] ?? 0) > 0 && <Text color={color}>{g.fill.repeat(cells[i] ?? 0)}</Text>)}
        </Text>
      )
    }
    const legend = (u: Usage) => (
      <Text wrap="truncate-end">
        <Text color={pal.accent}>{`out ${fmtK(u.output)}`}</Text>
        <Text color={pal.muted}>{' · '}</Text>
        <Text color={pal.kinds.shell}>{`in ${fmtK(u.input)}`}</Text>
        <Text color={pal.muted}>{' · '}</Text>
        <Text color={pal.kinds.write}>{`written ${fmtK(u.cacheWrite)}`}</Text>
        <Text color={pal.muted}>{` · read ${fmtK(u.cacheRead)}`}</Text>
      </Text>
    )

    const markOf = (color: string, glyph: string) => <Text color={color}>{`${glyph} `}</Text>
    const caretOf = (open: boolean) => <Text color={pal.muted}>{`${open ? g.open : g.closed} `}</Text>
    const agentLine = (a: AgentSpend, indent: number, key: string): RenderElement => {
      const color = typeColor(a.type)
      const isLive = a.state === 'running'
      const mark = isLive ? markOf(color, spin) : a.state === 'done' ? markOf(pal.ok, g.done) : markOf(pal.bad, g.failed)
      const lead = (
        <Text>
          {mark}
          <Text color={color}>{`${typeWord(a.type)} `}</Text>
        </Text>
      )
      return ledgerRow(key, indent, lead, <Text bold={isLive}>{a.description || a.type}</Text>, amount(a.tokens, a.costUsd, isLive), null)
    }
    /** What a task spent in detail: the main loop's own steps and tool calls, then each agent started for it. */
    const detailLines = (task: TaskSpend, indent: number, key: string, isLive: boolean): RenderElement[] => {
      const words = Object.entries(task.tools)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 3)
        .map(([w, n]) => `${n}× ${w}`)
        .join(' ')
      const own = `${plural(task.steps, 'step')} · ${plural(task.toolCalls, 'call')}${words ? ` · ${words}` : ''}`
      const out: RenderElement[] = [
        ledgerRow(`own-${key}`, indent, <Text color={pal.muted}>{`${g.rule} `}</Text>, <Text color={pal.muted}>{own}</Text>, amount(total(task.usage), task.costUsd, isLive), null),
      ]
      task.agents.forEach((a, i) => out.push(agentLine(a, indent, `agent-${key}-${i}`)))
      return out
    }

    const usageLines: RenderElement[] = [mixBar(liveUsage, innerW), legend(liveUsage)]
    const newestFirst = [...sp.turns].reverse()
    const shownTurns = newestFirst.slice(0, 1 + SHOW_PAST_TURNS)
    if (newestFirst.length === 0) usageLines.push(dim('each turn lists its tasks here with what they cost'))
    for (const tn of shownTurns) {
      const isLive = tn.endedAt === null
      const open = view.openTurns.includes(tn.turnId)
      const mark = isLive
        ? markOf(pal.accent, spin)
        : tn.outcome === 'answer'
          ? markOf(pal.ok, g.done)
          : markOf(tn.outcome === 'aborted' ? pal.warn : pal.bad, g.failed)
      const when = isLive ? '' : `${hhmm(tn.endedAt ?? tn.startedAt)}  `
      usageLines.push(
        ledgerRow(
          `turn-${tn.turnId}`,
          0,
          <Text>
            {caretOf(open)}
            {mark}
          </Text>,
          <Text bold={isLive}>
            <Text color={pal.muted}>{when}</Text>
            {tn.summary}
          </Text>,
          amount(spentTokens(tn), spentCost(tn), isLive),
          () => void toggleTurn($, tn.turnId),
        ),
      )
      if (!open) continue
      if (!tn.isPlanned) {
        // The prompt stands as the one task: its detail goes straight under the turn.
        const only = tn.tasks[0]
        if (only !== undefined) usageLines.push(...detailLines(only, 2, `${tn.turnId}-0`, isLive))
        continue
      }
      const hand = atHand(tn.tasks)
      tn.tasks.forEach((task, i) => {
        const key = `${tn.turnId}:${i}`
        const isAtHand = isLive && i === hand
        const taskOpen = view.openTasks.includes(key)
        const taskMark = task.done ? markOf(pal.ok, g.done) : isAtHand ? markOf(pal.accent, spin) : markOf(pal.muted, g.todo)
        usageLines.push(
          ledgerRow(
            `task-${tn.turnId}-${i}`,
            2,
            <Text>
              {caretOf(taskOpen)}
              {taskMark}
            </Text>,
            <Text bold={isAtHand} dimColor={task.done}>
              {task.text}
            </Text>,
            amount(taskTokens(task), taskCost(task), isAtHand),
            () => void toggleTask($, key),
          ),
        )
        if (taskOpen) usageLines.push(...detailLines(task, 4, `${tn.turnId}-${i}`, isAtHand))
      })
    }
    if (newestFirst.length > shownTurns.length) usageLines.push(dim(`+ ${plural(newestFirst.length - shownTurns.length, 'earlier turn')}`))

    // What ccusage reads off the transcripts: the five-hour block's pace and today's total.
    const cu = sp.ccusage
    const burnColor = (perMin: number) => (perMin >= BURN_HIGH ? pal.bad : perMin >= BURN_MODERATE ? pal.warn : pal.ok)
    if (cu.status === 'missing') {
      usageLines.push(
        <Text color={pal.muted} wrap="truncate-start">
          {`ccusage: no build at ${cu.path}`}
        </Text>,
      )
    } else if (cu.status === 'failed') {
      usageLines.push(
        <Text color={pal.bad} wrap="truncate-end">
          {`ccusage: ${cu.error ?? 'failed'}`}
        </Text>,
      )
    } else if (cu.status === 'reading' && cu.block === null && cu.today === null) {
      usageLines.push(dim(`${spin} ccusage reading the transcripts`))
    }
    if (cu.status === 'ready' || cu.status === 'reading') {
      if (cu.block !== null) {
        const b = cu.block
        usageLines.push(
          <Text wrap="truncate-end">
            <Text color={pal.muted}>{'5h block  '}</Text>
            <Text color={burnColor(b.tokensPerMinute)}>{`${fmtK(Math.round(b.tokensPerMinute))} tok/min`}</Text>
            <Text color={pal.muted}>{` · ${fmtUsd(b.costPerHour)}/h · ${fmtK(b.tokens)}`}</Text>
          </Text>,
          dim(`  ${fmtUsd(b.costUsd)} so far · ~${fmtUsd(b.projectedCostUsd)} by ${hhmm(b.endsAt)} · ${fmtAge(b.remainingMinutes * 60_000)} left`),
        )
      }
      if (cu.today !== null) {
        const top = cu.today.models[0]
        const share = top !== undefined && cu.today.costUsd > 0 ? ` · ${modelName(top.model)} ${Math.round((top.costUsd / cu.today.costUsd) * 100)}%` : ''
        const tag = `ccusage${cu.version ? ' ' + cu.version : ''}${cu.status === 'reading' ? ` ${spin}` : ''}`
        usageLines.push(dim(`today  ${fmtUsd(cu.today.costUsd)} · ${fmtK(cu.today.tokens)}${share} · ${tag}`))
      }
    }
    const usageBody = (): RenderElement[] => usageLines

    // Room: the activity feed takes what the fixed parts leave.
    const bodyOf: Record<SectionId, number> = {
      task: taskRows,
      turn: 2,
      context: 2,
      usage: usageLines.length,
      limits: Math.max(1, m.limits.length),
      reporting: REPORT_ROWS,
      agents: agentRows,
      activity: 0,
    }
    const fixed =
      (bigName ? 3 : 1) +
      2 +
      (showAvatar ? 5 : 2) +
      shown.reduce((n, id) => n + 1 + (isOpen(id) ? bodyOf[id] : 0), 0) +
      (e.props.isFocused ? 2 : 0)
    const room = Math.max(2, Math.min(SHOW_TOOLS, bodyRows - fixed))

    // -- LIMITS: each window's fill, and the prompt cache's countdown --------

    const cacheLeft = m.cacheExpiresAt === null ? null : m.cacheExpiresAt - now
    const cacheText = isRunning
      ? 'cache warm'
      : cacheLeft === null
        ? 'cache —'
        : cacheLeft <= 0
          ? 'cache cold'
          : cacheLeft <= CACHE_ALERT_MS
            ? `cache ${fmtClock(cacheLeft)}`
            : `cache ${fmtAge(cacheLeft)}`
    const cacheColor =
      cacheLeft === null || isRunning
        ? pal.muted
        : cacheLeft <= CACHE_ALERT_MS
          ? pal.bad
          : cacheLeft <= CACHE_WARN_MS
            ? pal.warn
            : pal.kinds.agent
    const limitsRight = (
      <Text color={cacheColor} wrap="truncate-end">
        {`${g.clock} ${cacheText}`}
      </Text>
    )
    const limitsBody = (): RenderElement[] => {
      if (m.limits.length === 0) return [dim('no reading yet')]
      const w = Math.max(6, Math.min(16, width - 30))
      return m.limits.map(l => {
        const r = l.percentUsed / 100
        const reset = l.resetsAt !== null ? ` · resets ${fmtAge(Math.max(0, l.resetsAt - now))}` : ''
        return (
          <Text wrap="truncate-end">
            <Text color={pal.muted}>{(LIMIT_NAMES[l.kind] ?? l.kind).padEnd(6)}</Text>
            {bar(r, heat(r), w)}
            <Text color={heat(r)}>{`${Math.round(l.percentUsed)}%`.padStart(5)}</Text>
            <Text color={pal.muted}>{reset}</Text>
          </Text>
        )
      })
    }

    // -- REPORTING: the project's tally over every session, this one's part live --

    const livePart: Delta = isRunning ? { ...rp.pending, turns: rp.pending.turns + 1, timeMs: rp.pending.timeMs + elapsed } : rp.pending
    const tallied = merge(rp.project, livePart, costNow(rp.pending, m.usd, rp.baseUsd), now)
    const day = todayOf(tallied, now)
    const reportingRight = `${fmtUsd(tallied.costUsd)} · ${fmtSpan(tallied.timeMs)}`
    const reportRow = (name: string, value: string, rest: string) => (
      <Text wrap="truncate-end">
        <Text color={pal.muted}>{name.padEnd(12)}</Text>
        <Text bold>{value}</Text>
        {rest !== '' && <Text color={pal.muted}>{` · ${rest}`}</Text>}
      </Text>
    )
    const reportingBody = (): RenderElement[] => [
      reportRow('total time', fmtSpan(tallied.timeMs), `${plural(tallied.turns, 'turn')}${tallied.turns > 0 ? ` · avg ${fmtDur(tallied.timeMs / tallied.turns)}` : ''}`),
      reportRow('total cost', fmtUsd(tallied.costUsd), tallied.turns > 0 ? `${fmtUsd(tallied.costUsd / tallied.turns)}/turn` : ''),
      reportRow('tokens', fmtK(reportTokens(tallied)), `${fmtK(tallied.usage.output)} out${tallied.agentTokens > 0 ? ` · ${fmtK(tallied.agentTokens)} by agents` : ''}`),
      reportRow('tool calls', String(tallied.toolCalls), plural(tallied.agents, 'agent')),
      reportRow('today', fmtUsd(day.costUsd), `${fmtSpan(day.timeMs)} · ${plural(day.turns, 'turn')}`),
      reportRow('since', fmtDay(tallied.since, now), `${plural(Math.max(1, tallied.sessions), 'session')} · ${plural(Math.max(1, tallied.days), 'day')}`),
    ]

    // -- AGENTS: the cards, then a crab card per run -------------------------

    const agentsRight = runningAgents > 0 ? `${runningAgents} running` : `${plural(agentList.length, 'run')}`
    const agentsBody = (): RenderElement[] => {
      const innerW = width - 4
      const textW = Math.max(10, innerW - 10)
      const cost = agentList.reduce((s, a) => s + a.costUsd, 0)
      const tokens = agentList.reduce((s, a) => s + a.tokens, 0)
      const first = Math.min(...agentList.map(a => a.startedAt))
      const last = Math.max(...agentList.map(a => a.endedAt ?? Math.max(now, a.startedAt)))
      const span = agentList.length > 0 ? Math.max(0, last - first) : 0

      const card = (name: string, value: string) => (
        <Box flexDirection="column" flexGrow={1} borderStyle="round" borderColor={pal.faint} paddingX={1}>
          <Text color={pal.muted}>{name}</Text>
          <Text bold wrap="truncate-end">
            {value}
          </Text>
        </Box>
      )
      const cards = hasCards ? (
        <Box flexDirection="row" gap={1}>
          {card('Cost', `≈${fmtUsd(cost)}`)}
          {card('Tokens', fmtK(tokens))}
          {card('Time', fmtDur(span))}
        </Box>
      ) : (
        dim(`≈${fmtUsd(cost)} · ${fmtK(tokens)} tokens · ${fmtDur(span)}`)
      )

      const row = (a: AgentRow): RenderElement[] => {
        const color = typeColor(a.type)
        const isLive = a.state === 'running'
        const ctx = Math.min(1, a.contextTokens / windowOf(a.model))
        const mark = isLive ? g.running : a.state === 'done' ? g.done : g.failed
        const markColor = isLive ? color : a.state === 'done' ? pal.ok : pal.bad
        const meta = `${modelName(a.model)}${a.effort ? ` · ${a.effort}` : ''}${a.state === 'failed' ? ' · failed' : ''}`
        const stats = `ctx ${Math.round(ctx * 100)}% · ${fmtK(a.contextTokens)}  ≈${fmtUsd(a.costUsd)}  ${fmtDur((a.endedAt ?? now) - a.startedAt)}`
        const look = crab({ hat: color, frame: isLive ? p.tick : 1, dim: !isLive, isLight: pn.isLight })
        const icon =
          Raster !== null ? (
            <Box width={9} flexShrink={0}>
              <Raster key={`crab-${a.id}`} columns={look.columns} rows={look.rows} cells={look.cells} />
            </Box>
          ) : (
            <Box width={9} flexShrink={0}>
              <Text color={color}>{` ${g.kinds.agent}`}</Text>
            </Box>
          )
        return [
          <Box flexDirection="row" gap={1}>
            {icon}
            <Box flexDirection="column" flexGrow={1}>
              <Box flexDirection="row" height={1} overflow="hidden">
                <Box flexShrink={1} overflow="hidden">
                  <Text bold={isLive} wrap="truncate-end">
                    {a.description || a.type}
                  </Text>
                </Box>
                <Box flexGrow={1} />
                <Text color={markColor}>{` ${mark}`}</Text>
              </Box>
              <Text wrap="truncate-end">
                <Text color={color}>{typeWord(a.type)}</Text>
                <Text color={pal.muted}>{`  ${meta}`}</Text>
              </Text>
              <Box flexDirection="row" height={1} overflow="hidden">
                <Box flexGrow={1} />
                <Text color={pal.muted} wrap="truncate-start">
                  {stats}
                </Text>
              </Box>
              {isLive ? bar(ctx, pal.muted, textW) : bar(1, a.state === 'done' ? color : pal.bad, textW)}
            </Box>
          </Box>,
          rule(innerW),
        ]
      }

      const out: RenderElement[] = [cards]
      if (running.length > 0) {
        out.push(dim(`Running · ${running.length}`))
        for (const a of shownRunning) out.push(...row(a))
      }
      if (finished.length > 0) {
        out.push(
          <Button key="agents-done" plain onPress={() => void toggleDone($)}>
            {`${pn.doneFolded ? g.closed : g.open} `}
            <Text color={pal.muted}>{`Finished · ${finished.length}`}</Text>
          </Button>,
        )
        for (const a of shownFinished) out.push(...row(a))
      }
      return out
    }

    // -- ACTIVITY: the recent tool calls, the running ones alive ------------

    const recent = list.slice(-room)
    const tones = Object.fromEntries(KINDS.map(k => [k, shades(pal.kinds[k], pn.isLight)]))
    const feedRows: FeedRow[] = recent.map(row => {
      const kind = kindOf(row.tool)
      const color = pal.kinds[kind]
      const isLive = row.state === 'running'
      // Status first, then the tool's word in its kind's colour (and its pictogram where the font has real ones), then the detail.
      const mark: FeedSeg = isLive ? { t: '', c: color, spin: true } : row.state === 'done' ? { t: g.done, c: pal.ok } : { t: g.failed, c: pal.bad }
      const word = tag(row.tool).padEnd(TAG_WIDTH)
      const what = feedText(row.tool, row.detail)
      const left: FeedSeg[] = [
        mark,
        { t: ' ' },
        ...(g.icons ? [{ t: `${g.kinds[kind]} `, c: color }] : []),
        { t: word, c: color, b: isLive },
        { t: ' ' },
        isLive ? { t: what, sh: kind, b: true } : { t: what, dim: true, ...(row.state === 'failed' ? { c: pal.bad } : {}) },
      ]
      const right: FeedSeg[] = [{ t: ` ${fmtSecs((row.endedAt ?? now) - row.startedAt)}`, c: pal.muted }]
      return { id: row.id, running: isLive, left, right }
    })
    const activityRight = runningTools > 0 ? `${runningTools} running` : `${plural(t.toolCalls, 'call')} this turn`
    const feedProps: FeedProps = {
      rows: feedRows,
      tones,
      spinner: g.spinner,
      spinnerColor: pal.accent,
      hoverBg: pal.hoverBg,
      empty: 'no tool calls yet',
    }
    const activityBody = (): RenderElement[] => {
      if (Client !== null) return [<Client key="feed" module="./feed.tsx" props={JSON.parse(JSON.stringify(feedProps)) as unknown} />]
      if (feedRows.length === 0) return [dim('no tool calls yet')]
      // Plain rows, where the surface module is not drawn.
      return feedRows.map(r => (
        <Box flexDirection="row" height={1} overflow="hidden">
          <Box flexShrink={1} overflow="hidden">
            <Text wrap="truncate-end">
              {r.left.map(s => (
                <Text color={s.spin ? (s.c ?? pal.accent) : s.c} dimColor={s.dim} bold={s.b}>
                  {s.spin ? spin : s.t}
                </Text>
              ))}
            </Text>
          </Box>
          <Box flexGrow={1} />
          {r.right.map(s => (
            <Text color={s.c}>{s.t}</Text>
          ))}
        </Box>
      ))
    }

    // -- the pane ----------------------------------------------------------

    const titleRight = `${sessionAge !== null ? `${sessionAge} · ` : ''}${plural(hist.turns + (isRunning ? 1 : 0), 'turn')}`
    const nameSprite = banner({ text: project, color: pal.accent, maxColumns: width - 2 })

    return (
      <Box flexDirection="column" paddingX={1} minHeight={Math.max(1, e.props.scroll.bodyRows)}>
        {bigName && Raster !== null ? (
          <Box height={3} overflow="hidden">
            <Raster key="project" columns={nameSprite.columns} rows={nameSprite.rows} cells={nameSprite.cells} />
          </Box>
        ) : (
          <Text bold color={pal.accent} wrap="truncate-end">
            {project.toUpperCase()}
          </Text>
        )}
        <Box flexDirection="row" height={1} overflow="hidden">
          <Text bold color={pal.accent}>{`${g.pane} ${TITLE}`}</Text>
          <Box flexGrow={1} />
          {dim(titleRight)}
          <Text> </Text>
          <Button key="compact" plain dimColor label={pn.isCompact ? g.expand : g.compact} onPress={() => void setCompact($, !pn.isCompact)} />
          <Text> </Text>
          <Button key="refresh" plain dimColor label={g.refresh} onPress={() => void Promise.all([refreshMeter($), refreshCcusage($, true)])} />
        </Box>
        {rule(width - 2)}

        {head}

        {section('task', 'TASK', taskRight, taskBody)}
        {section('turn', 'TURN', turnRight, turnBody)}
        {section('context', 'CONTEXT', contextRight, contextBody)}
        {section('usage', 'USAGE', usageRight, usageBody)}
        {section('limits', 'LIMITS', limitsRight, limitsBody)}
        {section('reporting', 'REPORTING', reportingRight, reportingBody)}
        {agentList.length > 0 && section('agents', 'AGENTS', agentsRight, agentsBody)}
        {section('activity', 'ACTIVITY', activityRight, activityBody)}

        {e.props.isFocused && (
          <Box flexDirection="row" gap={2} marginTop={1}>
            <Button key="k-compact" plain dimColor hotkey="c" label={pn.isCompact ? 'expand' : 'compact'} onPress={() => void setCompact($, !pn.isCompact)} />
            <Button key="k-refresh" plain dimColor hotkey="r" label="refresh" onPress={() => void Promise.all([refreshMeter($), refreshCcusage($, true)])} />
            <Button key="k-clear" plain dimColor hotkey="x" label="clear feed" onPress={() => void update($, tools, () => [])} />
          </Box>
        )}
      </Box>
    )
  })
}
