/** Token counts in one shape, for a turn or summed over the session. */
export type Usage = { input: number; output: number; cacheRead: number; cacheWrite: number }

/** What the agent is doing right now; the avatar's face and colour follow it. */
export type Phase = 'idle' | 'thinking' | 'writing' | 'tool' | 'done' | 'error' | 'aborted'

/** The main loop's current (or last) turn. */
export type Turn = {
  turnId: string | null
  /** The prompt's first line, as the task being worked on. */
  task: string
  startedAt: number | null
  endedAt: number | null
  phase: Phase
  /** One line saying what exactly is happening (`running ls -la`, `reading DOCUMENTS.md`). */
  detail: string
  /** Model requests made in this turn so far. */
  steps: number
  /** Tool calls made in this turn so far. */
  toolCalls: number
  usage: Usage
  /** The model the last request named, as the API spells it. */
  model: string | null
  /** Output tokens per second of the last timed response; null before one. */
  speed: number | null
  /** The session's cost in USD when the turn began, for this turn's own cost; null when unknown. */
  costAtStart: number | null
}

/** Everything finished so far this session. */
export type History = {
  turns: number
  usage: Usage
  /** Lengths of the last answered turns, in milliseconds, for the time estimate. */
  durations: number[]
  /** Context tokens after each of the last turns, for the pace toward compaction. */
  contextTrail: number[]
}

export type RunState = 'running' | 'done' | 'failed'

/** One recent tool call, for the activity feed. */
export type ToolRow = {
  id: string
  tool: string
  detail: string
  state: RunState
  startedAt: number
  endedAt: number | null
}

/** One subagent this session started, for the agents list. */
export type AgentRow = {
  id: string
  description: string
  type: string
  model: string
  state: RunState
  startedAt: number
  endedAt: number | null
  /** Tokens its requests used so far, every kind summed. */
  tokens: number
  /** Model requests it has made. */
  steps: number
  /** What its last request carried: prompt and reply, for its context fill. */
  contextTokens: number
  /** Its cost so far, estimated from its tokens at list prices. */
  costUsd: number
  /** The reasoning effort its requests ran at, once one was seen. */
  effort?: string
}

/** The clock the pane redraws on: each second while something runs, every few seconds idle. */
export type Pulse = { now: number; tick: number }

/** One rate-limit window as the last API response reported it. */
export type Limit = { kind: string; percentUsed: number; resetsAt: number | null }

/** The context window, the compaction threshold, cost, limits and the prompt cache, as the status line has them. */
export type Meter = {
  /** Input tokens the last response was answered over. */
  tokens: number | null
  /** The model's context window, in tokens. */
  window: number | null
  percent: number | null
  /** The token count at which auto-compaction runs; null when unknown or off. */
  threshold: number | null
  isAutoCompact: boolean | null
  usd: number | null
  /** When the session began, in clock milliseconds. */
  startedAt: number | null
  limits: Limit[]
  /** Compactions seen this session, and when the last one ran. */
  compactions: number
  lastCompactAt: number | null
  /** When the prompt cache the last response wrote goes cold; null before a response. */
  cacheExpiresAt: number | null
}

export type SectionId = 'task' | 'turn' | 'context' | 'usage' | 'limits' | 'reporting' | 'agents' | 'activity'

/** One day's share of a project's tally. */
export type DayTotals = {
  /** `YYYY-MM-DD` in local time; empty before any activity. */
  day: string
  turns: number
  timeMs: number
  costUsd: number
}

/** What a project has come to over every session since the pane first opened in it; kept in the store, one key a project. */
export type ProjectReport = {
  /** When the pane first opened in the project, in clock milliseconds. */
  since: number
  sessions: number
  /** Days that saw any activity. */
  days: number
  turns: number
  /** Time the agent spent working: the turns' lengths summed. */
  timeMs: number
  costUsd: number
  /** The main loop's tokens. */
  usage: Usage
  /** The subagents' tokens, every kind summed. */
  agentTokens: number
  /** The main loop's tool calls. */
  toolCalls: number
  /** Subagents started. */
  agents: number
  today: DayTotals
}

/** What this session has added to the project's tally since the last write to the store. */
export type Delta = {
  sessions: number
  turns: number
  timeMs: number
  /** Cost already settled against a reading (a write that did not land puts it back here). */
  costUsd: number
  /** Cost estimated from tokens at list prices, used where the engine gives no cost reading. */
  estUsd: number
  usage: Usage
  agentTokens: number
  toolCalls: number
  agents: number
}

/** The REPORTING section's state: the project's tally as last read, and this session's part not yet written. */
export type Report = {
  /** The project the tally is for; empty before session.start. */
  cwd: string
  project: ProjectReport | null
  pending: Delta
  /** The session's cost reading up to which the tally has it; null before a reading. */
  baseUsd: number | null
  /** This session is in the project's session count. */
  isCounted: boolean
}

/** How the person has arranged the pane; kept across sessions in the store. */
export type Panel = {
  /** Compact: no avatar, every section folded to its header line. */
  isCompact: boolean
  collapsed: SectionId[]
  /** The finished agents are folded under their header. */
  doneFolded: boolean
  /** The person's /config theme is a light one: the pane draws its light palette. */
  isLight: boolean
}

/** Where the session works: the directory whose name heads the pane. */
export type Place = {
  /** The session's directory, absolute; empty before session.start. */
  cwd: string
}

/** One thing the prompt asked for, as the task list has it. */
export type TaskItem = { text: string; done: boolean }

/** The prompt read into tasks by a small model, and which of them are done. */
export type Plan = {
  /** The turn the list is for; null before a turn. */
  turnId: string | null
  /** What the prompt asks for, in one line. */
  summary: string
  items: TaskItem[]
  /** none: no list this turn; reading: the model reads the prompt; ready; failed: the raw prompt stands in. */
  status: 'none' | 'reading' | 'ready' | 'failed'
  /** When tasks were last checked off, in clock milliseconds; null before. */
  checkedAt: number | null
}

/** One subagent's spending, under the task it was started for. */
export type AgentSpend = {
  id: string
  type: string
  description: string
  /** Tokens its requests used, every kind summed. */
  tokens: number
  costUsd: number
  state: RunState
}

/** One task of a turn and what was spent while it was the task at hand. */
export type TaskSpend = {
  text: string
  done: boolean
  /** The main loop's own tokens while this task was at hand; the agents' are on their rows. */
  usage: Usage
  costUsd: number
  /** Model requests of the main loop. */
  steps: number
  toolCalls: number
  /** Tool calls by the feed's word for the tool: `Edit: 3`. */
  tools: Record<string, number>
  agents: AgentSpend[]
}

/** One turn's spending, its tasks beneath; the ledger keeps the last few turns. */
export type TurnSpend = {
  turnId: string
  /** The prompt's first line, or the small model's summary once it has read the prompt. */
  summary: string
  startedAt: number
  endedAt: number | null
  /** How the turn ended; null while it runs. */
  outcome: 'answer' | 'aborted' | 'error' | null
  /** The tasks are the small model's list; else the prompt stands as the one task. */
  isPlanned: boolean
  tasks: TaskSpend[]
}

/** The active five-hour block as ccusage reads it off the transcripts on disk. */
export type Block = {
  startedAt: number
  endsAt: number
  /** Every token kind summed. */
  tokens: number
  costUsd: number
  /** Tokens a minute, cache reads and writes left out: ccusage's burn-rate indicator. */
  tokensPerMinute: number
  costPerHour: number
  /** What the block comes to at this pace. */
  projectedCostUsd: number
  remainingMinutes: number
  models: string[]
}

/** One day's figures as ccusage reads them, per model. */
export type Day = { tokens: number; costUsd: number; models: { model: string; tokens: number; costUsd: number }[] }

/** The last ccusage reading. */
export type Ccusage = {
  /** When it was read, in clock milliseconds; null before a reading. */
  at: number | null
  /** off: not configured; missing: no build at the path; reading: a run is in flight; ready; failed: it ran and errored. */
  status: 'off' | 'missing' | 'reading' | 'ready' | 'failed'
  /** The clone's version, from its package.json. */
  version: string | null
  /** Where the build was looked for. */
  path: string
  block: Block | null
  today: Day | null
  error: string | null
}

/** The USAGE section's ledger: the last turns' spending and the ccusage reading. */
export type Spend = { turns: TurnSpend[]; ccusage: Ccusage }

/** What the person has unfolded under USAGE; the session's. */
export type UsageView = {
  /** The turns whose tasks show. */
  openTurns: string[]
  /** `turnId:index` of the tasks whose detail shows. */
  openTasks: string[]
}

declare module 'claude-code' {
  interface PluginState {
    'agent-pane': {
      turn: Turn
      history: History
      tools: ToolRow[]
      agents: AgentRow[]
      pulse: Pulse
      meter: Meter
      panel: Panel
      place: Place
      plan: Plan
      spend: Spend
      usageView: UsageView
      report: Report
    }
  }
}
