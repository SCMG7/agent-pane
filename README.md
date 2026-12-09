# agent-pane

An IDE-style side pane for Claude Code. It shows the project you are in, what
the agent is doing right now, your prompt read into a task list that gets
ticked off as the turn goes, how long the turn has taken against a running
estimate, the context window and its distance to compaction, a usage ledger
of each turn's tasks and the subagents started for them with their tokens and
cost (and the five-hour block as [ccusage](https://github.com/ryoppippi/ccusage)
reads it off the transcripts), rate limits with the prompt-cache countdown, the
subagents at work, and a live feed of tool calls, in sections you can fold.

```
 █   ██ ███ █  █ ███     ██   █  █  █ ███
█ █ █   █   ██ █  █      █ █ █ █ ██ █ █
███ █ █ ██  █ ██  █  ███ ██  ███ █ ██ ██
█ █ █ █ █   █  █  █      █   █ █ █  █ █
█ █  ██ ███ █  █  █      █   █ █ █  █ ███
◉ Agent                       1h 12m · 5 turns  ⊟ ↻
──────────────────────────────────────────────────
  ▄▀▀▀▀▀▀▄     Claude  Fable 5.1
 ▐ ●    ● ▌    writing..
  ▀▄▄▄▄▄▄▀     step 3 · 4 tool calls
   ▀ ▀ ▀ ▀     ⠋ editing hooks/register.tsx
               $0.12 this turn · $1.23 total
▾ TASK                                  1/2 done
  Banner and icons for the pane
  ✓ Add the project banner
  ○ Fix the activity icons
▾ TURN                             0:42 / ~1:05
  ━━━━━━━━━━━━━━━━━━━━━━━━━━──────   38 tok/s
▾ CONTEXT                                   38%
  ━━━━━━━━━━━━━━━━━━━━━━━━━━──────  76k / 200k
▾ USAGE                              $1.23 · 312k
  ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
  out 12k · in 5k · written 20k · read 275k
  ▾ ⠋ Banner and icons for the pane    54k  $0.63
    ▸ ✓ Add the project banner         41k  $0.52
    ▸ ⠋ Fix the activity icons         13k  $0.11
  ▸ ✓ 22:58  Add a banner              48k  $0.55
  5h block  1.2k tok/min · $10.8/h · 10.8M
    $11.7 so far · ~$52.5 by 00:00 · 3h 47m left
  today  $54.6 · 41.00M · Fable 5.1 98% · ccusage 15.3.1
▾ LIMITS                            cache 47m
▾ REPORTING                        $48.2 · 6h 14m
  total time  6h 14m · 97 turns · avg 3:51
  total cost  $48.2 · $0.50/turn
  tokens      61.40M · 410k out · 2.10M by agents
  tool calls  1204 · 31 agents
  today       $6.10 · 52m · 14 turns
  since       Dec 10 · 9 sessions · 4 days
▾ AGENTS                               1 running
▾ ACTIVITY                              1 running
  ⠋  Edit  hooks/register.tsx               0.3s
  ✓  Read  hooks/theme.ts                   0.1s
  ✓  Bash  Run the test suite                12s
```

## Install

At the prompt of a terminal session:

```
/plugin install agent-pane --marketplace SCMG7/agent-pane
```

Answer `y` to add the marketplace, then pick a scope. From a shell:

```
claude plugin install agent-pane --marketplace SCMG7/agent-pane
```

The pane opens when a session starts. If the terminal is too narrow it waits
and seats itself at your first prompt; `/agent-pane` opens it at any width.

## Commands

| Command                | What it does                                   |
| ---------------------- | ---------------------------------------------- |
| `/agent-pane`          | Open the pane                                  |
| `/agent-pane compact`  | Fold every section to its header line          |
| `/agent-pane expand`   | Unfold them                                    |
| `/agent-pane close`    | Close the pane                                 |
| `/agent-pane reset`    | Forget the saved layout                        |
| `/agent-pane reset-report` | Start the project's report over from now   |

REPORTING is the project's running total over every session: the time the
agent spent working (the turns' lengths summed), cost, tokens, tool calls,
subagents, today's share, and since when. It is kept in the mod's store, one
tally per directory a session is started in, so it is there each time you open
the project. Counting starts the first time a version with REPORTING opens in
the project; earlier sessions are not read back.

Click a section header to fold it; the layout is remembered across sessions.
With the pane focused, `c` toggles compact, `r` re-reads the usage figures
(and runs ccusage again) and `x` clears the activity feed. Under USAGE, click
a turn to fold or unfold its tasks and a task to see what it spent in detail.

## Options

Set in `/config` under the plugin's name.

| Option   | Values                   | Meaning                                                         |
| -------- | ------------------------ | --------------------------------------------------------------- |
| `glyphs` | `auto`, `nerd`, `plain`  | Nerd Font pictograms when such a font is installed, or Unicode only |
| `avatar` | `on`, `off`              | Draw the pixel Clawd at the top when there is room               |
| `start`  | `on`, `off`              | Open the pane when a session starts                              |
| `tasks`  | `on`, `off`              | Read each prompt into a task list and tick tasks off (see below) |
| `ccusage` | a path, empty, `off`    | Where a built ccusage clone stands; empty for `~/.claude/tools/ccusage` (see below) |

### The task list

With `tasks` on, each prompt goes to a small, fast model (Haiku, low effort)
that answers with a one-line summary and the tasks it asks for. They appear
under TASK as bullets; a single request is one line. While the turn runs, at
most every 15 seconds and only when something new happened, the same model
gets the list and a log of tool calls and what the agent said, and names the
tasks that are finished; those get a green check. A last check runs on the
answer, so a task the agent said it could not do stays open. The calls cost a
fraction of a cent each; `tasks: off` keeps TASK as the prompt's first line.

### The usage ledger

USAGE opens with the session's token mix as one stacked bar (output, input,
cache written, cache read) and its legend, then a ledger of the last eight
turns, newest first. Each turn's row carries its summary, its tokens and its
cost; the running turn is unfolded, past turns fold to one line, and a click
toggles either. Under a turn stand its tasks, the same list TASK shows, each
with what was spent while it was the task at hand: the main loop's model
requests go to the first task not yet ticked, and so do the tool calls and
the subagents started meanwhile. Once the judge ticks a task, the spending
moves on to the next. A click on a task shows the detail: its steps and tool
calls by name, then each subagent started for it with its own tokens and cost.
With `tasks: off`, or before the small model has answered, the prompt stands
as the turn's one task and its detail sits straight under the turn's row.

Tokens come from the engine's own usage reports per request; cost is estimated
at list prices, as it is for the agents. The attribution to tasks is the
pane's reading of the turn, as good as the judge's timing: a step that lands
between a task's completion and its tick goes to that task.

### ccusage

The last lines of USAGE come from [ccusage](https://github.com/ryoppippi/ccusage),
which reads every transcript under `~/.claude/projects` and prices it with
LiteLLM's model list: the active five-hour block with its burn rate (tokens a
minute, cache traffic left out, in ccusage's own green, amber and red bands),
cost an hour, what the block comes to at this pace and when it ends, and
today's total with the dearest model's share. The pane runs ccusage when the
session starts, when a turn ends (at most every 20 seconds) and on refresh,
offline, so no network is touched; a run takes a few seconds on a long history
and never holds the pane.

The pane looks for a built clone at `~/.claude/tools/ccusage` unless the
`ccusage` option names another path; `off` leaves the transcripts unread. To
set one up:

```
git clone https://github.com/robKitson/ccusage ~/.claude/tools/ccusage
cd ~/.claude/tools/ccusage && bun install --frozen-lockfile && bun run build
```

That fork is upstream ccusage 15.3.1 to the byte, a single package whose build
lands at `dist/index.js`. The build bakes the model prices in; rebuild to
refresh them. Newer upstream releases are a monorepo: build them and point
the `ccusage` option at the folder holding `dist/index.js`, `apps/ccusage`.

The pixel art (the project name, Clawd, the agent crabs) is drawn with
half-block characters, which every terminal font has. The small pictograms in
the activity feed use the Font Awesome range of Nerd Fonts, which every Nerd
Font build carries.

## Developing

Run the folder directly instead of installing it:

```
claude --plugin-dir /path/to/agent-pane
```

or name it in `CLAUDE_CODE_PLUGIN_DIRS` in the `env` block of
`~/.claude/settings.json`. An interactive session then reloads the mod when a
file is saved.

```
claude plugin validate .
npx -y -p typescript@5.6.3 tsc -p .
claude plugin test .
```

Type-checking needs the engine's generated types, which appear in
`.claude-plugin/types/` the first time a session loads the mod.
