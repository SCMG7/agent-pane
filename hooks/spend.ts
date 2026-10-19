// The USAGE section's ledger: what each turn spent, task by task, with the
// subagents started for each; and the reading of ccusage's JSON reports.
// Pure functions; the hooks module keeps the ledger in state and calls them.

import type { AgentSpend, Block, Day, TaskItem, TaskSpend, TurnSpend, Usage } from '../types'

/** Turns the ledger keeps, newest last. */
export const KEEP_TURNS = 8

export const ZERO: Usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }

/** The API's usage object, as a model request or a turn reports it. */
export type ModelUsageLike = {
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens: number
  cache_creation_input_tokens: number
}

export const fromModel = (u: ModelUsageLike): Usage => ({
  input: u.input_tokens,
  output: u.output_tokens,
  cacheRead: u.cache_read_input_tokens,
  cacheWrite: u.cache_creation_input_tokens,
})

export const add = (a: Usage, b: Usage): Usage => ({
  input: a.input + b.input,
  output: a.output + b.output,
  cacheRead: a.cacheRead + b.cacheRead,
  cacheWrite: a.cacheWrite + b.cacheWrite,
})

export const total = (u: Usage): number => u.input + u.output + u.cacheRead + u.cacheWrite

export const newTask = (text: string): TaskSpend => ({ text, done: false, usage: ZERO, costUsd: 0, steps: 0, toolCalls: 0, tools: {}, agents: [] })

/** A turn as it starts: the prompt's first line stands as its one task until the small model lists them. */
export const newTurn = (turnId: string, summary: string, startedAt: number): TurnSpend => ({
  turnId,
  summary,
  startedAt,
  endedAt: null,
  outcome: null,
  isPlanned: false,
  tasks: [newTask(summary || 'the prompt')],
})

/** The task at hand, where the spending goes: the first open one, else the last. */
export const atHand = (tasks: readonly TaskSpend[]): number => {
  const i = tasks.findIndex(t => !t.done)
  return i >= 0 ? i : Math.max(0, tasks.length - 1)
}

const mapAtHand = (turn: TurnSpend, fn: (t: TaskSpend) => TaskSpend): TurnSpend => {
  const i = atHand(turn.tasks)
  return { ...turn, tasks: turn.tasks.map((t, k) => (k === i ? fn(t) : t)) }
}

/** The done marks as the judge has them, by position. */
export const synced = (turn: TurnSpend, items: readonly TaskItem[]): TurnSpend => ({
  ...turn,
  tasks: turn.tasks.map((t, i) => {
    const it = items[i]
    return it === undefined || it.done === t.done ? t : { ...t, done: it.done }
  }),
})

/**
 * The list the small model read: its tasks take the place of the prompt's
 * one, the first of them inheriting what was spent before the list came.
 */
export function planned(turn: TurnSpend, summary: string, items: readonly TaskItem[]): TurnSpend {
  if (items.length === 0) return turn
  if (turn.isPlanned) return synced(turn, items)
  const sofar = turn.tasks[0] ?? newTask('')
  const tasks = items.map((it, i): TaskSpend => (i === 0 ? { ...sofar, text: it.text, done: it.done } : { ...newTask(it.text), done: it.done }))
  return { ...turn, summary: summary || turn.summary, isPlanned: true, tasks }
}

/** One model request of the main loop, on the task at hand. */
export const addStep = (turn: TurnSpend, usage: Usage, costUsd: number): TurnSpend =>
  mapAtHand(turn, t => ({ ...t, steps: t.steps + 1, usage: add(t.usage, usage), costUsd: t.costUsd + costUsd }))

/** One tool call, counted under its word (`Edit`, `Bash`), on the task at hand. */
export const addTool = (turn: TurnSpend, word: string): TurnSpend =>
  mapAtHand(turn, t => ({ ...t, toolCalls: t.toolCalls + 1, tools: { ...t.tools, [word]: (t.tools[word] ?? 0) + 1 } }))

/** A subagent started for the task at hand. */
export const addAgent = (turn: TurnSpend, agent: AgentSpend): TurnSpend =>
  mapAtHand(turn, t => ({ ...t, agents: [...t.agents.filter(a => a.id !== agent.id), agent] }))

/** The agent's row wherever it stands in the ledger (a background agent outlives its turn); the ledger as it was when it stands nowhere. */
export function updateAgent(turns: readonly TurnSpend[], id: string, fn: (a: AgentSpend) => AgentSpend): TurnSpend[] {
  return turns.map(turn =>
    turn.tasks.some(t => t.agents.some(a => a.id === id))
      ? { ...turn, tasks: turn.tasks.map(t => ({ ...t, agents: t.agents.map(a => (a.id === id ? fn(a) : a)) })) }
      : turn,
  )
}

/** The ledger's last turn changed, when it is the one named. */
export const mapTurn = (turns: readonly TurnSpend[], turnId: string, fn: (t: TurnSpend) => TurnSpend): TurnSpend[] =>
  turns.map(t => (t.turnId === turnId ? fn(t) : t))

export const agentsTokens = (t: TaskSpend): number => t.agents.reduce((s, a) => s + a.tokens, 0)
export const agentsCost = (t: TaskSpend): number => t.agents.reduce((s, a) => s + a.costUsd, 0)
/** The task's own tokens and its agents' together. */
export const taskTokens = (t: TaskSpend): number => total(t.usage) + agentsTokens(t)
export const taskCost = (t: TaskSpend): number => t.costUsd + agentsCost(t)
/** The main loop's usage over the turn: the tasks' own, the agents' left out. */
export const turnUsage = (turn: TurnSpend): Usage => turn.tasks.reduce((u, t) => add(u, t.usage), ZERO)
export const turnTokens = (turn: TurnSpend): number => turn.tasks.reduce((s, t) => s + taskTokens(t), 0)
export const turnCost = (turn: TurnSpend): number => turn.tasks.reduce((s, t) => s + taskCost(t), 0)

// ---------------------------------------------------------------------------
// ccusage's reports
// ---------------------------------------------------------------------------

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0)
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])

/** The JSON object at the head of a command's output, the log lines after it ignored. */
const jsonOut = (text: string): unknown => {
  const a = text.indexOf('{')
  const b = text.lastIndexOf('}')
  if (a < 0 || b <= a) return null
  try {
    return JSON.parse(text.slice(a, b + 1)) as unknown
  } catch {
    return null
  }
}

/** `ccusage blocks --active --json`: the active five-hour block; null where there is none or the text is not the report. */
export function parseBlocks(text: string): Block | null {
  const v = jsonOut(text)
  if (v === null || typeof v !== 'object') return null
  const blocks = (v as { blocks?: unknown }).blocks
  if (!Array.isArray(blocks)) return null
  const b = blocks.find((x): x is Record<string, unknown> => typeof x === 'object' && x !== null && (x as { isActive?: unknown }).isActive === true)
  if (b === undefined) return null
  const counts = (typeof b.tokenCounts === 'object' && b.tokenCounts !== null ? b.tokenCounts : {}) as Record<string, unknown>
  const burn = (typeof b.burnRate === 'object' && b.burnRate !== null ? b.burnRate : {}) as Record<string, unknown>
  const proj = (typeof b.projection === 'object' && b.projection !== null ? b.projection : {}) as Record<string, unknown>
  const startedAt = Date.parse(String(b.startTime ?? ''))
  const endsAt = Date.parse(String(b.endTime ?? ''))
  if (!Number.isFinite(startedAt) || !Number.isFinite(endsAt)) return null
  return {
    startedAt,
    endsAt,
    tokens: num(counts.inputTokens) + num(counts.outputTokens) + num(counts.cacheCreationInputTokens) + num(counts.cacheReadInputTokens),
    costUsd: num(b.costUSD),
    tokensPerMinute: num(burn.tokensPerMinuteForIndicator),
    costPerHour: num(burn.costPerHour),
    projectedCostUsd: num(proj.totalCost),
    remainingMinutes: num(proj.remainingMinutes),
    models: strs(b.models),
  }
}

/** `ccusage daily --json` for one day: its figures, per model; null where the day is not in the report. */
export function parseDaily(text: string, date: string): Day | null {
  const v = jsonOut(text)
  if (v === null || typeof v !== 'object') return null
  const days = (v as { daily?: unknown }).daily
  if (!Array.isArray(days)) return null
  const d = days.find((x): x is Record<string, unknown> => typeof x === 'object' && x !== null && (x as { date?: unknown }).date === date)
  if (d === undefined) return null
  const rows = Array.isArray(d.modelBreakdowns) ? d.modelBreakdowns : []
  const models = rows
    .filter((r): r is Record<string, unknown> => typeof r === 'object' && r !== null)
    .map(r => ({
      model: String(r.modelName ?? ''),
      tokens: num(r.inputTokens) + num(r.outputTokens) + num(r.cacheCreationTokens) + num(r.cacheReadTokens),
      costUsd: num(r.cost),
    }))
    .filter(r => r.model.length > 0)
    .sort((a, b) => b.costUsd - a.costUsd)
  return { tokens: num(d.totalTokens), costUsd: num(d.totalCost), models }
}

/** `YYYYMMDD` in local time, as ccusage's `--since` and `--until` want it. */
export const dayStamp = (ms: number): string => {
  const d = new Date(ms)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`
}

/** `YYYY-MM-DD` in local time, as ccusage's daily report names a day. */
export const dayName = (ms: number): string => {
  const s = dayStamp(ms)
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`
}
