# Usage analysis rethink (3.1.0 part 3), 2026-12-09

The usage analysis is already built on `release/3-1-0` and not yet committed. Part 3 of `docs/plans/shipline-3-1-0-cleanup-pr-followup-usage.md` describes it.

## What was discussed

The user restated the purpose. Usage exists only so the developer can see where tokens go and find gaps to cut. Rules, findings and modes are not wanted. Per task, they want:

- the complete transcript;
- the total number of tool calls;
- input, output and cached tokens, and cost;
- tool calls by type, with counts;
- who made each tool call: the main agent or a named subagent, or at least which step.

They also want groupings by project, task, step, agent and tool type.

## What the codebase already has

- `packages/cli/src/ui/usage/index.mjs` stores:
  - one row per request (input, output, cache read, cache writes for 5 m and 1 h, thinking tokens, model, a subagent flag, and the source file);
  - one entry per tool call (name, target, estimated result size, error flag, subagent flag, source file).
- The tool data only fed `rules.mjs`. The UI never showed it.
- `attribute.mjs` already maps requests to a task and step, using `step_log` timestamps. Tool calls have timestamps, so the same mapping works for them.
- **Which subagent:** Claude Code writes `<session>/subagents/agent-<id>.meta.json` holding `agentType`, `description`, `toolUseId` and `model`. The index doesn't read it yet; that is a small addition. `toolUseId` links each subagent run to the Agent call that started it in the parent session.
- **Transcript:** the index deliberately stores no message text. `transcript.mjs` `readEntries` renders app chats only, and skips subagent (sidechain) lines.
- A task can span several sessions, both terminal and app. `attribute.mjs` already gathers a task's sessions.

## Direction chosen

- **Usage page as an explorer:**
  - filters for time range and project;
  - a Group by switch: project, task, step, agent, or tool type;
  - columns for input, output, cache read, cache write, cost and tool-call count;
  - drill-down by clicking a row.
- **Per-task view**, opened from the explorer and from the task panel:
  - totals;
  - by step, agent and tool;
  - the full transcript across all of the task's sessions, with tokens on each turn and each subagent run inline as a collapsible block.
- Sessions with no Shipline task are included, as "No task" under their project.
- **Dev-only review:**
  - gated by an env var (suggested: `SHIPLINE_DEV_REVIEW=1`);
  - started by the user only, never automatic;
  - available per task, and on the Usage page for a project or time range;
  - sends Claude (Haiku by default) a compact digest and asks for concrete fixes to Shipline itself: skill text, rules, step prompts, how work is split between agents;
  - the output is saved as markdown.
- **Remove:**
  - `rules.mjs` and the review scheduler;
  - the four modes (off, rules, ai-on-demand, ai-auto), Setup → Usage, the findings section, the overview dot, the `usage-review` SSE event, and the findings in `shipline usage`;
  - the current `review.mjs`, which is replaced by the dev-only review.
- **Keep:** the index (with the meta.json reading added), attribution, prices, the CSV, the trend chart, and the `shipline usage` totals.

## Limitations raised

- Tokens are billed per request, not per tool call. A large tool result is paid again as input or cache on every later request until it is compacted. Per-tool cost can only be direct: the request that made the call, plus the estimated result size. The carried-over cost is an estimate and must be labeled that way.
- The transcript is read from the JSONL files on demand. Old sessions that Claude Code has cleaned up can't be shown.
- Live watching was considered and rejected. It costs tokens while it runs, and most waste is only visible after the fact.

## Still open (for the planner)

- The exact columns and default grouping.
- Where the task panel's entry point goes (a new tab or a link).
- How turns are paginated in long transcripts.
- The digest format and the prompt for the dev review.
- The model choice for the review, and where reports are stored.
- Whether the CSV follows the current grouping.
- Whether the trend chart stays on the explorer.
