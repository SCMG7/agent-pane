import { expect, test } from 'claude-code/testing'

import type { AgentSpend } from '../types'
import {
  addAgent,
  addStep,
  addTool,
  atHand,
  dayName,
  dayStamp,
  newTurn,
  parseBlocks,
  parseDaily,
  planned,
  synced,
  taskCost,
  taskTokens,
  turnCost,
  turnTokens,
  updateAgent,
} from '../hooks/spend'

const U = { input: 100, output: 50, cacheRead: 1000, cacheWrite: 200 }

/** Within a millionth: the runner's `expect` has no closeness matcher of its own. */
const near = (a: unknown, b: number): boolean => typeof a === 'number' && Math.abs(a - b) < 1e-6

test('spending lands on the task at hand and moves on once the judge ticks it', () => {
  // Before the small model has read the prompt, the prompt stands as the one task.
  let turn = newTurn('t1', 'add a banner and fix the icons', 1000)
  expect(turn.tasks.length).toBe(1)
  expect(turn.isPlanned).toBe(false)
  turn = addStep(turn, U, 0.01)
  turn = addTool(turn, 'Read')
  // The list arrives: the first task inherits what was spent so far.
  turn = planned(turn, 'Banner and icons', [
    { text: 'Add the banner', done: false },
    { text: 'Fix the icons', done: false },
  ])
  expect(turn.isPlanned).toBe(true)
  expect(turn.summary).toBe('Banner and icons')
  expect(turn.tasks.map(t => t.text).join('|')).toBe('Add the banner|Fix the icons')
  expect(turn.tasks[0]?.steps).toBe(1)
  expect(turn.tasks[0]?.tools.Read).toBe(1)
  expect(turn.tasks[1]?.steps).toBe(0)
  expect(atHand(turn.tasks)).toBe(0)
  turn = addStep(turn, U, 0.02)
  expect(turn.tasks[0]?.steps).toBe(2)
  // The judge ticks the first: the next step goes to the second.
  turn = synced(turn, [
    { text: 'Add the banner', done: true },
    { text: 'Fix the icons', done: false },
  ])
  expect(atHand(turn.tasks)).toBe(1)
  turn = addStep(turn, U, 0.03)
  turn = addTool(turn, 'Edit')
  turn = addTool(turn, 'Edit')
  expect(turn.tasks[1]?.steps).toBe(1)
  expect(turn.tasks[1]?.tools.Edit).toBe(2)
  expect(turn.tasks[0]?.toolCalls).toBe(1)
  // Everything ticked: the last task keeps taking what comes.
  turn = synced(turn, [
    { text: 'Add the banner', done: true },
    { text: 'Fix the icons', done: true },
  ])
  expect(atHand(turn.tasks)).toBe(1)
  // The list read twice only syncs the marks.
  const again = planned(turn, 'x', [{ text: 'other', done: false }])
  expect(again.tasks[0]?.text).toBe('Add the banner')
  expect(again.tasks[0]?.done).toBe(false)
  expect(turnTokens(turn)).toBe(3 * 1350)
  expect(near(turnCost(turn), 0.06)).toBe(true)
})

test('an agent is filed under the task at hand and found again from any turn', () => {
  let turn = newTurn('t1', 'do things', 0)
  turn = planned(turn, 'things', [
    { text: 'one', done: false },
    { text: 'two', done: false },
  ])
  const agent: AgentSpend = { id: 'a1', type: 'Explore', description: 'Search for mods', tokens: 0, costUsd: 0, state: 'running' }
  turn = addAgent(turn, agent)
  expect(turn.tasks[0]?.agents.length).toBe(1)
  expect(turn.tasks[1]?.agents.length).toBe(0)
  const later = newTurn('t2', 'next', 10)
  // A background agent answers after its turn ended: its row is still found.
  const turns = updateAgent([turn, later], 'a1', a => ({ ...a, tokens: 5000, costUsd: 0.1, state: 'done' }))
  expect(turns[0]?.tasks[0]?.agents[0]?.tokens).toBe(5000)
  expect(turns[0]?.tasks[0]?.agents[0]?.state).toBe('done')
  expect(turns[1]).toBe(later)
  const first = turns[0]?.tasks[0]
  expect(first !== undefined && taskTokens(first)).toBe(5000)
  expect(near(first !== undefined && taskCost(first), 0.1)).toBe(true)
  // An unknown agent changes nothing.
  expect(updateAgent(turns, 'zz', a => ({ ...a, tokens: 1 }))[0]).toBe(turns[0])
})

const BLOCKS = JSON.stringify({
  blocks: [
    {
      id: '2026-10-19T19:00:00.000Z',
      startTime: '2026-10-19T19:00:00.000Z',
      endTime: '2026-10-20T00:00:00.000Z',
      isActive: true,
      entries: 59,
      tokenCounts: { inputTokens: 1612, outputTokens: 77941, cacheCreationInputTokens: 458567, cacheReadInputTokens: 10275849 },
      totalTokens: 79553,
      costUSD: 11.672901,
      models: ['claude-fable-5-1', 'claude-sonnet-4-5-20250929'],
      burnRate: { tokensPerMinute: 166631.7, tokensPerMinuteForIndicator: 1225.8, costPerHour: 10.79 },
      projection: { totalTokens: 48605516, totalCost: 52.47, remainingMinutes: 227 },
    },
  ],
})

const DAILY = JSON.stringify({
  daily: [
    {
      date: '2026-10-19',
      inputTokens: 7410,
      outputTokens: 508401,
      cacheCreationTokens: 1789981,
      cacheReadTokens: 38689565,
      totalTokens: 40995357,
      totalCost: 54.64,
      modelsUsed: ['claude-fable-5-1', 'claude-sonnet-4-5-20250929'],
      modelBreakdowns: [
        { modelName: 'claude-sonnet-4-5-20250929', inputTokens: 160, outputTokens: 15208, cacheCreationTokens: 270407, cacheReadTokens: 0, cost: 1.24 },
        { modelName: 'claude-fable-5-1', inputTokens: 7250, outputTokens: 493193, cacheCreationTokens: 1519574, cacheReadTokens: 38689565, cost: 53.4 },
      ],
    },
  ],
  totals: {},
})

test("ccusage's block report is read into the active block, every token kind summed", () => {
  const b = parseBlocks(`WARN some log line\n${BLOCKS}\n`)
  expect(b?.startedAt).toBe(Date.parse('2026-10-19T19:00:00.000Z'))
  expect(b?.endsAt).toBe(Date.parse('2026-10-20T00:00:00.000Z'))
  expect(b?.tokens).toBe(1612 + 77941 + 458567 + 10275849)
  expect(near(b?.costUsd, 11.672901)).toBe(true)
  expect(near(b?.tokensPerMinute, 1225.8)).toBe(true)
  expect(near(b?.costPerHour, 10.79)).toBe(true)
  expect(near(b?.projectedCostUsd, 52.47)).toBe(true)
  expect(b?.remainingMinutes).toBe(227)
  expect(b?.models.join(',')).toBe('claude-fable-5-1,claude-sonnet-4-5-20250929')
  expect(parseBlocks('{"blocks": [], "message": "No active block"}')).toBe(null)
  expect(parseBlocks('not json')).toBe(null)
})

test("ccusage's daily report yields the day asked for, its models dearest first", () => {
  const d = parseDaily(DAILY, '2026-10-19')
  expect(d?.tokens).toBe(40995357)
  expect(near(d?.costUsd, 54.64)).toBe(true)
  expect(d?.models.map(m => m.model).join(',')).toBe('claude-fable-5-1,claude-sonnet-4-5-20250929')
  expect(d?.models[0]?.tokens).toBe(7250 + 493193 + 1519574 + 38689565)
  expect(parseDaily(DAILY, '2026-10-18')).toBe(null)
  expect(parseDaily('[]', '2026-10-19')).toBe(null)
})

test('the day stamps are local dates in the two spellings ccusage uses', () => {
  const noon = new Date(2026, 9, 19, 12, 0, 0).getTime()
  expect(dayStamp(noon)).toBe('20261019')
  expect(dayName(noon)).toBe('2026-10-19')
})
