import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const PANE_PROPS = {
  title: 'Agent',
  isFocused: false,
  bodyColumns: 48,
  placement: 'dock' as const,
  scroll: { offset: 0, bodyRows: 60 },
  view: {},
}

const MOUNT = {
  plugin: 'agent-pane',
  surface: 'terminal' as const,
  component: 'Pane' as const,
  requestId: 'agent-pane',
  props: PANE_PROPS,
}

const USAGE = {
  input_tokens: 1200,
  output_tokens: 800,
  cache_read_input_tokens: 50_000,
  cache_creation_input_tokens: 2000,
  model: 'claude-fable-5-1',
}

const START = 1_000_000
/** The one message a compaction leaves behind. */
const SUMMARY = [{ role: 'user' as const, text: 'summary of the conversation so far', toolUses: [] }]
/** The five-hour window resets 2h 10m after the clock has moved 5 s past START. */
const RESETS_AT = new Date(START + 5_000 + 2 * 3_600_000 + 10 * 60_000).toISOString()

/** The world beneath the plugin: what the engine would answer. */
function world(on: On, context = { tokens: 76_000, threshold: 180_000 }, entries: Record<string, unknown> = {}, cost = { usd: 1.23 }) {
  mock.store(on, entries)
  on('session.start', (_$, e) => ({ cwd: e.cwd }))
  on('turn.start', (_$, e) => ({ turnId: e.turnId }))
  on('turn.complete', (_$, e) => ({ text: e.answer }))
  on('session.compact', () => ({ messages: SUMMARY }))
  on('command.register', () => ({ value: { command: 'agent-pane' } }))
  on('ui.open', () => ({ value: { isPlaced: true as const } }))
  on('ui.panes', () => ({ value: [] }))
  on('agent.spawn', () => ({ model: 'claude-opus-5-5', agentId: 'a1' }))
  on('session.usage', (_$, e) => ({
    value: {
      startedAt: START - 72 * 60_000,
      context: {
        tokens: context.tokens,
        window: 200_000,
        percent: Math.round((context.tokens / 200_000) * 100),
        breakdown:
          e.breakdown === undefined
            ? undefined
            : {
                categories: [],
                totalTokens: context.tokens,
                maxTokens: 200_000,
                rawMaxTokens: 200_000,
                autocompactSource: 'model-default' as const,
                percentage: Math.round((context.tokens / 200_000) * 100),
                gridRows: [],
                model: 'claude-fable-5-1',
                memoryFiles: [],
                mcpTools: [],
                agents: [],
                autoCompactThreshold: context.threshold,
                isAutoCompactEnabled: true,
                apiUsage: null,
              },
      },
      rateLimits: [
        { kind: 'five_hour', percentUsed: 34, resetsAt: RESETS_AT },
        { kind: 'seven_day', percentUsed: 12 },
      ],
      cost: { usd: cost.usd },
    },
  }))
}

/** Every text of the tree and of the feed's own drawing, for a regex. */
async function texts(ui: { drawn: (scope?: { in?: string }) => Promise<unknown> }): Promise<string> {
  const tree = JSON.stringify(await ui.drawn())
  const feed = JSON.stringify(await ui.drawn({ in: 'feed' }).catch(() => null))
  return tree + feed
}

test('idle from the start: session age, context, limits and the cache with no turn yet', async ($, on) => {
  mock.clock(on, { now: START })
  world(on)
  await $.session.start({ cwd: '/work', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount(MOUNT)
  expect(await ui.find({ type: 'Text', text: /^idle$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /waiting for your prompt/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /1h 12m · 0 turns/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /76k \/ 200k · / })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^38%$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /compact in ~104k/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /resets 2h 10m/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^\s+34%$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /cache —/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^\$1\.23 · 0$/ })).toBeDefined()
  expect(await ui.find({ key: 'sec-agents' })).toBeUndefined()
  expect(await texts(ui)).toContain('no tool calls yet')
  await ui.unmount()
})

test('a turn shows its task, then its time, speed estimate and tokens when it ends', async ($, on) => {
  const clock = mock.clock(on, { now: START })
  world(on)
  await $.session.start({ cwd: '/work', surface: 'terminal', isInteractive: true })

  await $.turn.start({ text: 'create a mod for the CLI\nwith an avatar', turnId: 't1' })
  const ui = await $.ui.mount(MOUNT)
  expect(await ui.find({ type: 'Text', text: /create a mod for the CLI/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^thinking/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /first turn · no estimate yet/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /cache warm/ })).toBeDefined()

  // The ticker from session.start moves the clock the pane draws.
  await clock.advance(5_000)
  await ui.redraw()
  expect(await ui.find({ type: 'Text', text: /^0:05$/ })).toBeDefined()

  await $.turn.complete({
    turnId: 't1',
    answer: 'all done',
    durationMs: 42_000,
    isAborted: false,
    reason: 'answer',
    usage: USAGE,
  })
  await ui.redraw()
  expect(await ui.find({ type: 'Text', text: /^done$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^last 0:42$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /answered in 0:42/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^out 800$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^written 2\.0k$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /read 50k/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^\$1\.23 · 54k$/ })).toBeDefined()
  // The turn's row in the ledger: no step was seen, so the turn's own sum stands on its one task.
  expect(await ui.find({ key: 'turn-t1' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^\s+54k$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Fable 5\.1/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /cache 1h 00m/ })).toBeDefined()

  // A second turn is estimated from the first.
  await $.turn.start({ text: 'next task', turnId: 't2' })
  await clock.advance(10_000)
  await ui.redraw()
  expect(await ui.find({ type: 'Text', text: /^0:10 \/ ~0:42$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /~0:32 left/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /estimate from 1 past turn/ })).toBeDefined()
  await ui.unmount()
})

test('idle, the pane keeps ticking so the session age and the countdowns move', async ($, on) => {
  const clock = mock.clock(on, { now: START })
  world(on)
  await $.session.start({ cwd: '/work', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount(MOUNT)
  expect(await ui.find({ type: 'Text', text: /1h 12m · 0 turns/ })).toBeDefined()
  await clock.advance(3 * 60_000)
  await ui.redraw()
  expect(await ui.find({ type: 'Text', text: /1h 15m · 0 turns/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /resets 2h 07m/ })).toBeDefined()
  await ui.unmount()
})

test('the cache countdown turns to minutes and seconds near its end', async ($, on) => {
  const clock = mock.clock(on, { now: START })
  world(on)
  await $.session.start({ cwd: '/work', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'hi', turnId: 't1' })
  await $.turn.complete({ turnId: 't1', answer: 'hello', durationMs: 1_000, isAborted: false, reason: 'answer', usage: USAGE })
  // Mounted after the long wait: a mounted pane redraws on every beat of it.
  await clock.advance(51 * 60_000)
  const ui = await $.ui.mount(MOUNT)
  expect(await ui.find({ type: 'Text', text: /cache 09:00/ })).toBeDefined()
  await clock.advance(10 * 60_000)
  await ui.redraw()
  expect(await ui.find({ type: 'Text', text: /cache cold/ })).toBeDefined()
  await ui.unmount()
})

test('a compaction is counted and the pace starts over', async ($, on) => {
  mock.clock(on, { now: START })
  world(on)
  await $.session.start({ cwd: '/work', surface: 'terminal', isInteractive: true })
  await $.session.compact({ trigger: 'auto', messages: SUMMARY })
  const ui = await $.ui.mount(MOUNT)
  expect(await ui.find({ type: 'Text', text: /compacted 1× \(0s ago\)/ })).toBeDefined()
  await ui.unmount()
})

test('a tool call is named while it runs and ticked off after', async ($, on) => {
  mock.clock(on, { now: START })
  world(on)
  let release: () => void = () => {}
  const held = new Promise<void>(resolve => {
    release = resolve
  })
  on('tool.call', { tool: 'Bash' }, async () => {
    await held
    return { result: { stdout: 'ok', stderr: '', interrupted: false, isImage: false }, isError: undefined }
  })

  await $.turn.start({ text: 'list files', turnId: 't1' })
  const ui = await $.ui.mount(MOUNT)
  const call = $.tool.call({ tool: 'Bash', tool_use_id: 'u1', command: 'ls -la /work', description: 'List files' })
  await ui.redraw()
  expect(await ui.find({ type: 'Text', text: /running List files/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /1 running/ })).toBeDefined()
  const live = JSON.stringify((await ui.drawn()) as unknown)
  expect(live).toContain('"running":true')
  expect(live).toContain('List files')
  // The row leads with the tool's word, padded to the tag column, in the shell colour.
  expect(live).toContain('"t":"Bash ","c":"#61afef"')

  release()
  await call
  await ui.redraw()
  expect(await ui.find({ type: 'Text', text: /reading the Bash result/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /1 call this turn/ })).toBeDefined()
  const done = JSON.stringify((await ui.drawn()) as unknown)
  expect(done).toContain('"running":false')
  await ui.unmount()
})

test('a subagent gets a row while it runs and a tick when it answers', async ($, on) => {
  mock.clock(on, { now: START })
  world(on)
  await $.session.start({ cwd: '/work', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'find the mods', turnId: 't1' })
  await $.agent.spawn({
    tool_use_id: 'u9',
    prompt: 'search the mods folder',
    description: 'Search for mods',
    subagentType: 'Explore',
    provider: { plugin: 'engine', tier: 'core' },
    parentModel: 'claude-fable-5-1',
    background: false,
    fork: false,
  })
  const ui = await $.ui.mount(MOUNT)
  expect(await ui.find({ key: 'sec-agents' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^Explore$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Search for mods/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^1 running$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^Running · 1$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /Opus 5\.5/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^Cost$/ })).toBeDefined()
  expect(await ui.find({ type: 'Raster', key: 'crab-a1' })).toBeDefined()
  expect(await ui.find({ type: 'Raster', key: 'clawd' })).toBeDefined()

  await $.turn.complete({ turnId: 'a1-t1', agentId: 'a1', answer: 'found', durationMs: 3_000, isAborted: false, reason: 'answer', usage: USAGE })
  await ui.redraw()
  expect(await ui.find({ type: 'Text', text: /^1 run$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^54k$/ })).toBeDefined()
  // The answer's usage names Fable 5.1, so the run is priced at Fable's list prices:
  // 1.2k in, 800 out, 50k cache reads, 2k cache writes come to ten cents.
  expect(await ui.find({ type: 'Text', text: /Fable 5\.1/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /≈\$0\.10/ })).toBeDefined()
  expect(await ui.find({ key: 'agents-done' })).toBeDefined()
  await ui.press({ key: 'agents-done' })
  await ui.redraw()
  expect(await ui.find({ type: 'Text', text: /Fable 5\.1/ })).toBeUndefined()
  expect(await ui.find({ type: 'Raster', key: 'crab-a1' })).toBeUndefined()
  await ui.unmount()
})

test('sections fold from their header and the compact button folds them all', async ($, on) => {
  mock.clock(on, { now: START })
  world(on)
  await $.session.start({ cwd: '/work', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'create a mod for the CLI', turnId: 't1' })
  const ui = await $.ui.mount(MOUNT)
  expect(await ui.find({ type: 'Text', text: /create a mod for the CLI/ })).toBeDefined()

  await ui.press({ key: 'sec-task' })
  await ui.redraw()
  // Folded, the header's right side carries the task instead of the body.
  expect(await ui.find({ type: 'Text', text: /^create a mod for the CLI$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^out 0$/ })).toBeDefined()

  await ui.press({ key: 'compact' })
  await ui.redraw()
  expect(await ui.find({ type: 'Text', text: /^out 0$/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^38%$/ })).toBeDefined()
  expect(await ui.find({ key: 'sec-activity' })).toBeDefined()

  await ui.press({ key: 'compact' })
  await ui.redraw()
  expect(await ui.find({ type: 'Text', text: /^out 0$/ })).toBeDefined()
  await ui.unmount()
})

test('the project name heads the pane in big letters, as text where short, and follows a directory change', async ($, on) => {
  mock.clock(on, { now: START })
  world(on)
  on('classic.CwdChanged', () => ({}))
  await $.session.start({ cwd: '/Users/me/code/my-app', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount(MOUNT)
  // Tall enough: the name is a pixel banner, three rows high, no text copy of it.
  const big = await ui.find({ type: 'Raster', key: 'project' })
  expect(big).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^MY-APP$/ })).toBeUndefined()

  // Compact: a bold line of text takes the banner's place.
  await ui.press({ key: 'compact' })
  await ui.redraw()
  expect(await ui.find({ type: 'Raster', key: 'project' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^MY-APP$/ })).toBeDefined()
  await ui.press({ key: 'compact' })
  await ui.redraw()

  // The session moves: the banner is redrawn for the new directory.
  await $.classic.CwdChanged({ old_cwd: '/Users/me/code/my-app', new_cwd: '/Users/me/code/other' })
  await ui.redraw()
  const moved = await ui.find({ type: 'Raster', key: 'project' })
  expect(moved).toBeDefined()
  expect(JSON.stringify(moved)).not.toBe(JSON.stringify(big))
  await ui.unmount()
})

test('the prompt is read into tasks, listed as bullets and ticked off as the agent gets them done', async ($, on) => {
  const clock = mock.clock(on, { now: START })
  world(on)
  on('tool.call', { tool: 'Bash' }, async () => ({ result: { stdout: 'ok', stderr: '', interrupted: false, isImage: false }, isError: undefined }))
  const asked: string[] = []
  on('model.complete', (_$, e) => {
    asked.push(e.prompt)
    const text = e.prompt.startsWith('Tasks:')
      ? JSON.stringify({ done: e.prompt.includes('banner is in') ? [1] : [] })
      : JSON.stringify({ summary: 'Banner and icons for the pane', tasks: ['Add the project banner', 'Fix the activity icons'] })
    return {
      value: { isAnswered: true as const, text, usage: { input_tokens: 300, output_tokens: 40, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } },
    }
  })
  await $.session.start({ cwd: '/work', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'add a banner with the project name on top, and fix the icons in the activity section', turnId: 't1' })
  await clock.settle()
  const ui = await $.ui.mount(MOUNT)
  expect(asked.length).toBe(1)
  expect(asked[0]).toContain('add a banner with the project name')
  expect(await ui.find({ type: 'Text', text: /^Banner and icons for the pane$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^Add the project banner$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^Fix the activity icons$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^0\/2 done$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^✓ $/ })).toBeUndefined()

  await $.tool.call({ tool: 'Bash', tool_use_id: 'u1', command: 'ls', description: 'List files' })
  await $.turn.complete({
    turnId: 't1',
    answer: 'The banner is in. The icons need a font I could not find.',
    durationMs: 42_000,
    isAborted: false,
    reason: 'answer',
    usage: USAGE,
  })
  await clock.settle()
  await ui.redraw()
  expect(await ui.find({ type: 'Text', text: /^1\/2 done$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^✓ $/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^○ $/ })).toBeDefined()
  // The judge saw the tool call and the answer.
  const last = asked[asked.length - 1] ?? ''
  expect(last).toContain('Bash: List files')
  expect(last).toContain('banner is in')
  await ui.unmount()
})

test('a short pane spells the project name as bold text instead of the banner', async ($, on) => {
  mock.clock(on, { now: START })
  world(on)
  await $.session.start({ cwd: '/work', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount({ ...MOUNT, props: { ...PANE_PROPS, scroll: { offset: 0, bodyRows: 14 } } })
  expect(await ui.find({ type: 'Raster', key: 'project' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^WORK$/ })).toBeDefined()
  await ui.unmount()
})

const BLOCKS_JSON = JSON.stringify({
  blocks: [
    {
      id: '2026-10-19T19:00:00.000Z',
      startTime: '2026-10-19T19:00:00.000Z',
      endTime: '2026-10-20T00:00:00.000Z',
      isActive: true,
      tokenCounts: { inputTokens: 1612, outputTokens: 77941, cacheCreationInputTokens: 458567, cacheReadInputTokens: 10275849 },
      costUSD: 11.672901,
      models: ['claude-fable-5-1'],
      burnRate: { tokensPerMinute: 166631.7, tokensPerMinuteForIndicator: 1225.8, costPerHour: 10.79 },
      projection: { totalTokens: 48605516, totalCost: 52.47, remainingMinutes: 227 },
    },
  ],
})
const DAILY_JSON = (date: string) =>
  JSON.stringify({
    daily: [{ date, totalTokens: 40995357, totalCost: 54.64, modelBreakdowns: [{ modelName: 'claude-fable-5-1', inputTokens: 1, outputTokens: 1, cacheCreationTokens: 1, cacheReadTokens: 1, cost: 53.4 }] }],
  })

test("USAGE lists the turn's tasks with what they spent, unfolds a task to its agent, and carries ccusage's block", async ($, on) => {
  const clock = mock.clock(on, { now: START })
  world(on)
  mock.env(on, { HOME: '/home/me' })
  const ran: string[][] = []
  on('fs.exists', (_$, e) => ({ value: e.path.endsWith('/dist/index.js') }))
  on('fs.read', () => ({ value: '{"version":"15.3.1"}' }))
  on('process.run', (_$, e) => {
    ran.push([...e.argv])
    const isBlocks = e.argv.includes('blocks')
    const day = e.argv[e.argv.indexOf('--since') + 1] ?? ''
    const date = `${day.slice(0, 4)}-${day.slice(4, 6)}-${day.slice(6, 8)}`
    return { value: { exitCode: 0, stdout: isBlocks ? BLOCKS_JSON : DAILY_JSON(date), stderr: '', isStdoutTruncated: false, isStderrTruncated: false } }
  })
  on('tool.call', { tool: 'Bash' }, async () => ({ result: { stdout: 'ok', stderr: '', interrupted: false, isImage: false }, isError: undefined }))
  on('model.complete', (_$, e) => {
    const text = e.prompt.startsWith('Tasks:')
      ? JSON.stringify({ done: e.prompt.includes('banner is in') ? [1] : [] })
      : JSON.stringify({ summary: 'Banner and icons for the pane', tasks: ['Add the project banner', 'Fix the activity icons'] })
    return {
      value: { isAnswered: true as const, text, usage: { input_tokens: 300, output_tokens: 40, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } },
    }
  })
  await $.session.start({ cwd: '/work', surface: 'terminal', isInteractive: true })
  await clock.settle()
  // The first reading came at the session's start: both reports, offline, from the default clone.
  expect(ran.length).toBe(2)
  expect(ran[0]?.[1]).toBe('/home/me/.claude/tools/ccusage/dist/index.js')
  expect(ran.every(argv => argv.includes('--offline'))).toBe(true)

  await $.turn.start({ text: 'add a banner with the project name on top, and fix the icons in the activity section', turnId: 't1' })
  await clock.settle()
  const ui = await $.ui.mount(MOUNT)
  // The running turn is open under USAGE: its summary heads the list, its tasks beneath it.
  expect(await ui.find({ key: 'turn-t1' })).toBeDefined()
  expect(await ui.find({ key: 'task-t1-0' })).toBeDefined()
  expect(await ui.find({ key: 'task-t1-1' })).toBeDefined()
  expect(await ui.find({ key: 'row-agent-t1-0-0' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /5h block/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^1\.2k tok\/min$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /\$11\.7 so far · ~\$52\.5 by \d\d:\d\d · 3h 47m left/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^today {2}\$54\.6 · 41\.00M · Fable 5\.1 98% · ccusage 15\.3\.1$/ })).toBeDefined()

  // An agent started now is filed under the task at hand, the first.
  await $.agent.spawn({
    tool_use_id: 'u9',
    prompt: 'search the mods folder',
    description: 'Search for mods',
    subagentType: 'Explore',
    provider: { plugin: 'engine', tier: 'core' },
    parentModel: 'claude-fable-5-1',
    background: false,
    fork: false,
  })
  await $.turn.complete({ turnId: 'a1-t1', agentId: 'a1', answer: 'found', durationMs: 3_000, isAborted: false, reason: 'answer', usage: USAGE })
  await $.tool.call({ tool: 'Bash', tool_use_id: 'u1', command: 'ls', description: 'List files' })
  await $.turn.complete({
    turnId: 't1',
    answer: 'The banner is in. The icons need a font I could not find.',
    durationMs: 42_000,
    isAborted: false,
    reason: 'answer',
    usage: USAGE,
  })
  await clock.settle()
  await ui.redraw()
  // The first task holds the turn's own 54k and the agent's 54k; the second got nothing.
  expect(await ui.find({ type: 'Text', text: /^\s+108k$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^Add the project banner$/ })).toBeDefined()

  await ui.press({ key: 'task-t1-0' })
  await ui.redraw()
  expect(await ui.find({ key: 'row-agent-t1-0-0' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^1 step · 1 call · 1× Bash$/ })).toBeDefined()
  await ui.press({ key: 'task-t1-0' })
  await ui.redraw()
  expect(await ui.find({ key: 'row-agent-t1-0-0' })).toBeUndefined()

  // Folding the turn hides its tasks.
  await ui.press({ key: 'turn-t1' })
  await ui.redraw()
  expect(await ui.find({ key: 'task-t1-0' })).toBeUndefined()
  await ui.unmount()
})

test("REPORTING carries the project's tally from earlier sessions and adds this one's turns, time and cost", async ($, on) => {
  mock.clock(on, { now: START })
  const cost = { usd: 1.23 }
  const earlier = {
    since: START - 3 * 24 * 3_600_000,
    sessions: 3,
    days: 2,
    turns: 10,
    timeMs: 3_600_000,
    costUsd: 5,
    usage: { input: 0, output: 1000, cacheRead: 0, cacheWrite: 0 },
    agentTokens: 0,
    toolCalls: 20,
    agents: 2,
    today: { day: '2000-01-01', turns: 4, timeMs: 1000, costUsd: 2 },
  }
  world(on, undefined, { 'report:/work': earlier }, cost)
  await $.session.start({ cwd: '/work', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount(MOUNT)
  // What the store held shows at once; this session is the fourth, on a third day.
  expect(await ui.find({ key: 'sec-reporting' })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^\$5\.00 · 1h 00m$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^ · 10 turns · avg 6:00$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^ · 4 sessions · 3 days$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^ · 0s · 0 turns$/ })).toBeDefined()

  await $.turn.start({ text: 'hi', turnId: 't1' })
  cost.usd = 2.23
  await $.turn.complete({ turnId: 't1', answer: 'hello', durationMs: 120_000, isAborted: false, reason: 'answer', usage: USAGE })
  await ui.redraw()
  // The turn's two minutes, its 54k tokens and the dollar the session's cost reading rose by.
  expect(await ui.find({ type: 'Text', text: /^\$6\.00 · 1h 02m$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^ · 11 turns · avg 5:38$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^ · \$0\.55\/turn$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^55k$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^ · 2m · 1 turn$/ })).toBeDefined()

  // Folded, the header still says what the project has come to.
  await ui.press({ key: 'sec-reporting' })
  await ui.redraw()
  expect(await ui.find({ type: 'Text', text: /^total time/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^\$6\.00 · 1h 02m$/ })).toBeDefined()
  await ui.unmount()
})

test('a project the pane opens in for the first time starts its report from now', async ($, on) => {
  mock.clock(on, { now: START })
  world(on)
  await $.session.start({ cwd: '/fresh', surface: 'terminal', isInteractive: true })
  const ui = await $.ui.mount(MOUNT)
  expect(await ui.find({ type: 'Text', text: /^\$0\.00 · 0s$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^ · 1 session · 1 day$/ })).toBeDefined()
  await ui.unmount()
})
