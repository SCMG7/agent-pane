// The REPORTING section's tally: what a project has come to over every session
// since the pane first opened in it. Pure functions; the hooks module gathers a
// session's deltas in state and merges them into the store, one key a project.

import type { Delta, DayTotals, ProjectReport, Usage } from '../types'
import { add, dayName, total, ZERO } from './spend'

export const NO_DELTA: Delta = { sessions: 0, turns: 0, timeMs: 0, costUsd: 0, estUsd: 0, usage: ZERO, agentTokens: 0, toolCalls: 0, agents: 0 }

const NO_DAY: DayTotals = { day: '', turns: 0, timeMs: 0, costUsd: 0 }

/** The store's key for a project: its directory, as the session was started in it. */
export const reportKey = (cwd: string): string => `report:${cwd}`

export const newReport = (now: number): ProjectReport => ({
  since: now,
  sessions: 0,
  days: 0,
  turns: 0,
  timeMs: 0,
  costUsd: 0,
  usage: ZERO,
  agentTokens: 0,
  toolCalls: 0,
  agents: 0,
  today: NO_DAY,
})

/**
 * What a delta costs: what was settled earlier, plus the session's own cost
 * reading since `base` where the engine gives one, else the estimate at list prices.
 */
export const costNow = (d: Delta, usd: number | null, base: number | null): number =>
  d.costUsd + (usd !== null && base !== null ? Math.max(0, usd - base) : d.estUsd)

export const isEmpty = (d: Delta, costUsd: number): boolean =>
  costUsd <= 0 && d.sessions === 0 && d.turns === 0 && d.timeMs === 0 && total(d.usage) === 0 && d.agentTokens === 0 && d.toolCalls === 0 && d.agents === 0

/** The project's tally with a delta added; a day that saw anything counts once, and `today` starts over with it. */
export function merge(report: ProjectReport | null, d: Delta, costUsd: number, now: number): ProjectReport {
  const r = report ?? newReport(now)
  if (isEmpty(d, costUsd)) return r
  const day = dayName(now)
  const isNewDay = r.today.day !== day
  const today = isNewDay ? { ...NO_DAY, day } : r.today
  return {
    since: r.since,
    sessions: r.sessions + d.sessions,
    days: r.days + (isNewDay ? 1 : 0),
    turns: r.turns + d.turns,
    timeMs: r.timeMs + d.timeMs,
    costUsd: r.costUsd + costUsd,
    usage: add(r.usage, d.usage),
    agentTokens: r.agentTokens + d.agentTokens,
    toolCalls: r.toolCalls + d.toolCalls,
    agents: r.agents + d.agents,
    today: { day, turns: today.turns + d.turns, timeMs: today.timeMs + d.timeMs, costUsd: today.costUsd + costUsd },
  }
}

/** A delta put back after a write that did not land, its cost settled so no reading is counted twice. */
export const restored = (pending: Delta, d: Delta, costUsd: number): Delta => ({
  sessions: pending.sessions + d.sessions,
  turns: pending.turns + d.turns,
  timeMs: pending.timeMs + d.timeMs,
  costUsd: pending.costUsd + costUsd,
  estUsd: pending.estUsd,
  usage: add(pending.usage, d.usage),
  agentTokens: pending.agentTokens + d.agentTokens,
  toolCalls: pending.toolCalls + d.toolCalls,
  agents: pending.agents + d.agents,
})

/** Today's figures, or zeros where the last activity was on another day. */
export const todayOf = (r: ProjectReport, now: number): DayTotals => (r.today.day === dayName(now) ? r.today : { ...NO_DAY, day: dayName(now) })

/** Every token the project used: the main loop's and its subagents'. */
export const reportTokens = (r: ProjectReport): number => total(r.usage) + r.agentTokens

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0)

const usageOf = (v: unknown): Usage => {
  const u = (typeof v === 'object' && v !== null ? v : {}) as Record<string, unknown>
  return { input: num(u.input), output: num(u.output), cacheRead: num(u.cacheRead), cacheWrite: num(u.cacheWrite) }
}

/** What the store holds, read with care: null where it is no tally at all, a missing figure as zero. */
export function parseReport(v: unknown): ProjectReport | null {
  if (v === null || typeof v !== 'object') return null
  const r = v as Record<string, unknown>
  if (typeof r.since !== 'number' || !Number.isFinite(r.since)) return null
  const t = (typeof r.today === 'object' && r.today !== null ? r.today : {}) as Record<string, unknown>
  return {
    since: r.since,
    sessions: num(r.sessions),
    days: num(r.days),
    turns: num(r.turns),
    timeMs: num(r.timeMs),
    costUsd: num(r.costUsd),
    usage: usageOf(r.usage),
    agentTokens: num(r.agentTokens),
    toolCalls: num(r.toolCalls),
    agents: num(r.agents),
    today: { day: typeof t.day === 'string' ? t.day : '', turns: num(t.turns), timeMs: num(t.timeMs), costUsd: num(t.costUsd) },
  }
}
