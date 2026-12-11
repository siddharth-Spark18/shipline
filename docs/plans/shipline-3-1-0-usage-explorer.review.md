# Plan review: shipline-3-1-0-usage-explorer.md

**Verdict:** Ready after must-fixes (3 must-fix items, plus optional ones).

The reviewer returned this report in chat, and it was saved here as given.

## Must-fix

1. **How entries get a step (section D, transcript by step).** The plan slices the transcript by "the same time windows as the token numbers", but never says how one entry gets its step. It doesn't say what happens at window edges, or how user messages, tool results and subagent blocks are assigned.
   - Fix: each entry takes the step of the window that holds its timestamp. Define what happens at the edges. A subagent block takes the step of its parent Agent call.

2. **How a tool call links to its request (section C, tool rows).** The plan never says how a tool row is linked to the request that made it. It also doesn't say how the request's tokens are split when a task, step or agent filter applies.
   - Fix: list the exact v2 fields for rows and tool calls, and confirm which are already in the index. That includes the request id on each tool row, and the `toolUseId` that links a subagent run to its Agent call.

3. **Gaps in the `GET /api/usage` and CLI contract.**
   - The shape of `drill.filter` is undefined.
   - It's unclear how `session` and `target` are requested when they aren't in the `group` list.
   - It's unclear whether `step` means anything without a `task` filter.
   - It's unclear whether `agent=` takes an agent type or an agent id.
   - The digest for a `view` review scope is only described in task terms.
   - Fix: add a table of the filter values and the `drill.filter` JSON.

## Optional

- **Review status:** state the stored `.json` status values, and that "interrupted" is worked out when the list is read: a stored `running` with no job running.
- **Explorer review list:** say how it matches `view`-scope reviews to the project filter.
- **`trend-chart.tsx`:** the change described is vague.
- **`rules.mjs`:** confirm nothing else imports it. `report.mjs` does, and the plan already reworks that file.
- **2,000-entry cap:** `{ entries }` has no truncation flag. The note entry covers it for now.
- **No reverse slicing:** there is no drill from a tool or target to an agent.
- **Old review files:** say how the list tells old 3.1.0 review JSON files from new ones, for example only `.json` files that have a sibling `.md`.
- **CLI reuse:** confirm `usage-cli.mjs` reuses `explore()` and doesn't duplicate it.
- **Tool-summary helper:** in `ui/transcript.mjs` it isn't exported. If it is reused, that file needs a small change that the plan doesn't list.

## Files-to-touch check

All the modify and delete paths that were checked exist. The new files don't exist yet. Possibly missing: `packages/cli/src/ui/transcript.mjs`, to export the tool-summary helper.
