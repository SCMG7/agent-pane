import { expect, test } from 'claude-code/testing'

import type { Delta } from '../types'
import { fmtDay, fmtSpan } from '../hooks/format'
import { costNow, isEmpty, merge, NO_DELTA, parseReport, reportTokens, restored, todayOf } from '../hooks/report'

const U = { input: 100, output: 50, cacheRead: 1000, cacheWrite: 200 }
const DAY = 24 * 3_600_000
/** Noon, local time, so a day added stays a day later whatever the zone. */
const NOON = new Date(2026, 11, 10, 12, 0, 0).getTime()

const turn: Delta = { ...NO_DELTA, turns: 1, timeMs: 60_000, usage: U, toolCalls: 3, agents: 1, agentTokens: 500, estUsd: 0.4 }

test('a delta adds to the tally, a new day counts once and starts today over', () => {
  const first = merge(null, { ...turn, sessions: 1 }, 0.5, NOON)
  expect(first.since).toBe(NOON)
  expect(first.sessions).toBe(1)
  expect(first.days).toBe(1)
  expect(first.turns).toBe(1)
  expect(first.today.turns).toBe(1)
  expect(reportTokens(first)).toBe(1850)

  const same = merge(first, turn, 0.25, NOON + 3_600_000)
  expect(same.days).toBe(1)
  expect(same.turns).toBe(2)
  expect(same.timeMs).toBe(120_000)
  expect(same.costUsd).toBe(0.75)
  expect(same.today.costUsd).toBe(0.75)
  expect(same.since).toBe(NOON)

  const next = merge(same, turn, 1, NOON + DAY)
  expect(next.days).toBe(2)
  expect(next.turns).toBe(3)
  expect(next.costUsd).toBe(1.75)
  expect(next.today.turns).toBe(1)
  expect(next.today.costUsd).toBe(1)
  // Read on a later day with nothing added, today is empty and the tally stands.
  expect(todayOf(next, NOON + 3 * DAY).turns).toBe(0)
  expect(merge(next, NO_DELTA, 0, NOON + 3 * DAY)).toBe(next)
})

test('cost is the session reading since the last write, the estimate where there is none', () => {
  expect(costNow(turn, 2.5, 2)).toBe(0.5)
  expect(costNow(turn, 1, 2)).toBe(0)
  expect(costNow(turn, null, null)).toBe(0.4)
  expect(costNow({ ...turn, costUsd: 1 }, 2.5, 2)).toBe(1.5)
  expect(isEmpty(NO_DELTA, 0)).toBe(true)
  expect(isEmpty(NO_DELTA, 0.01)).toBe(false)
  // A write that did not land puts the delta back with its cost settled.
  const back = restored(NO_DELTA, turn, 0.5)
  expect(back.turns).toBe(1)
  expect(back.costUsd).toBe(0.5)
  expect(back.estUsd).toBe(0)
})

test('the stored tally is read with care', () => {
  expect(parseReport(null)).toBe(null)
  expect(parseReport({ turns: 3 })).toBe(null)
  const r = parseReport({ since: 5, turns: 3, costUsd: 'x', usage: { output: 7 } })
  expect(r?.turns).toBe(3)
  expect(r?.costUsd).toBe(0)
  expect(r?.usage.output).toBe(7)
  expect(r?.today.day).toBe('')
})

test('working time is spelled in hours however long, a day by its month', () => {
  expect(fmtSpan(45_000)).toBe('45s')
  expect(fmtSpan(12 * 60_000)).toBe('12m')
  expect(fmtSpan(76 * 3_600_000 + 5 * 60_000)).toBe('76h 05m')
  expect(fmtDay(NOON, NOON)).toBe('Dec 10')
  expect(fmtDay(NOON, NOON + 40 * DAY)).toBe('Dec 10, 2026')
})
