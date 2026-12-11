# Shipline 3.1.0, part 3 revised: Usage explorer

**Status:** Approved

Supersedes **Part 3 (Usage analysis)** of `docs/plans/shipline-3-1-0-cleanup-pr-followup-usage.md`. Parts 1 and 2 of that plan stay as built. Part 3 is already built on `release/3-1-0` and not yet committed. This plan reworks that code rather than starting over.

Direction and background: `.claude/research/usage-rethink-2026-12-09.md`.

## Problem & Goal

The usage analysis exists for one reason: so the developer (the Shipline author, and any developer using it) can see **where tokens go** and spot gaps to cut. The 3.1.0 build guesses at waste instead: rules, findings, four modes, and an automatic AI review. It doesn't show the data a developer needs to judge for themselves.

Success means that for any task, the developer can see:
- the complete transcript, including subagent runs;
- input, output and cache tokens, and cost;
- total tool calls, and calls by tool type with counts;
- which agent (main or a named subagent type) and which step made them.

They can also slice the same numbers by project, task, step, agent, tool and tool target. When they want a second opinion, they can ask Claude for a review. That review is dev-only and never runs on its own.

## Scope

### In

**A. Remove the waste-finding layer**
- Delete:
  - `rules.mjs` (the rules, flags and "at stake" sums);
  - the four modes and `ui-preferences.json`'s `usage` key;
  - Setup → Usage (the page, its route, and its hub card);
  - the findings section of the Usage page;
  - the review scheduler (task-finish trigger, daily digest, catch-up on start, and `taskSignals`);
  - the findings in `shipline usage`.
- The 3.1.0 build has no usage dot on the Overview. The per-project health dot stays, as part 1 decided. Nothing to remove there.

**B. Index: which subagent**
- While indexing, read `<session>/subagents/agent-<id>.meta.json` for every subagent file. Keep `agentType`, `description` and `toolUseId` (the Agent call in the parent session that started the run).
- Each request row and tool row carries its agent: `main`, or the agent id. That links to the file's meta.
- A subagent file with no or unreadable meta becomes the agent type `subagent`.
- Bump the index format version to 2, so the existing index is rebuilt once.
- **What the index already has (no change):**
  - each tool row's `q`, the id of the request that made the call;
  - each tool row's `id`, the tool_use id.
  - A subagent meta file's `toolUseId` equals the `id` of the parent session's Agent tool row, and that is how a run is linked to its Agent call.
- **Version 2 adds only:**
  - per source file, `agent: { id, type, description, toolUseId } | null`;
  - on every request row and tool row, `a: 'main' | <agent id>`.

**C. Explorer (Usage page, `#/usage`)**
- Filters:
  - **range**: `today`, `7d`, `30d`, `all` (default `7d`);
  - **project** (all, or one).
- **Group by**: `task` (default), `project`, `step`, `agent`, `tool`. Two more levels appear only when you drill down: `target` (under a tool) and `session` (under a "No task" row).
- **Rows**, sorted by cost, most expensive first:
  - name and context (project, step, or agent description where useful);
  - **input**, **output** (thinking shown as a sub-figure when known), **cache read**, **cache write** (5 m + 1 h);
  - **cost** (API-equivalent, as now);
  - **tool calls** and **requests**.
- **Drill-down, by filtering and regrouping.** Clicking a row adds a filter chip and moves Group by one level down:
  - project → task;
  - task → step;
  - step → tool;
  - agent → tool;
  - tool → target.
  - Chips can be removed one at a time, or all at once.
  - A task row also has an **Open** action that goes to the task page.
  - A "No task" row drills to its sessions. A session row opens the session page.
- **Agent rows** are by agent type: `main`, `plan-reviewer`, `Explore`, and so on, summed across runs, with a **runs** column.
- **Tool rows** are by tool name, each MCP tool by its own name. Columns:
  - **calls** and **errors**;
  - **est. result tokens**: the sum of result sizes at characters / 4, labeled "est.";
  - **tokens and cost of the requests that made the calls**: a tool call is linked to its request by `q`. A request that made k tool calls gives each call 1/k of its tokens and cost. Filters (task, step, agent) apply to each tool call's own attribution, which is its request's attribution.
  - **Target rows** (file path or command) show the same columns, so the same file read 9 times stands out.
- **"No task"**: sessions in a registered repo that aren't attributed to any Shipline task. There is one "No task" row per project, ranked by cost like any other row.
- **Trend chart** (kept): daily tokens and cost for the current range, filters and chips.
- **CSV export**: exactly the rows and columns of the current view (grouping, filters, chips).
- **Phone**: each row becomes a small card showing name, cost and total tokens. Tapping it shows the other columns and the drill and Open actions.

**D. Task page (`#/usage/task/<repoId>/<slug>`)**
- Header:
  - task title, type and status (open, done, abandoned);
  - totals with the same columns as the explorer;
  - a link to the task's chat when there is one.
- Three tables: **by step**, **by agent** (type, with runs) and **by tool** (with calls, errors, est. result tokens and request tokens, as in C). Clicking a row in these tables goes to the explorer with that task already filtered.
- **Step rule (numbers and transcript alike):**
  - every request, tool call and transcript entry gets its task and step from `attribute(session, timestamp)` in `attribute.mjs`, as now: the last step-log entry at or before it, and a request just before a task's first step goes to that first step;
  - a transcript entry with no timestamp takes the step of the entry before it;
  - a whole subagent run (its block, its entries, its request rows and its tool rows) takes the task and step of the parent Agent tool call that started it, so a run is never split across steps or tasks. The index rows of a subagent are attributed through that Agent call's timestamp, not their own.
- **Transcript, by step:**
  - one collapsible section per step, in step order, each with its totals;
  - requests attributed to the task but to no step go in a section named "—";
  - a step's entries load only when its section is opened;
  - it covers **only the parts of the task's sessions attributed to this task**, using the same time windows as the token numbers, so the numbers and the transcript always agree;
  - when a session also has turns outside this task, its first entry in a section notes "this session also worked on other things".
- **A transcript entry** is one of:
  - a **user message**;
  - **assistant text**;
  - **thinking**: collapsed, showing its text when the file has it, otherwise only its size;
  - a **tool call**: name and summary, as the chat log shows it;
  - a **tool result**: collapsed, text capped like the chat log (`capText`), with its estimated tokens and an error mark always visible;
  - a **request badge** on each assistant request: model, input, output, cache read, cache write and cost;
  - a **subagent block** placed at the Agent tool call that started it (matched by `toolUseId`). It shows type, description, totals and tool-call count. It starts collapsed, and its own entries load when it's expanded. Nested subagents work the same way.
- Entries are read from the session JSONL files when requested. Nothing is added to the index.
- The task panel's spend line (`task-panel.tsx`) loses its "Review usage" button and gains **Open usage**, which goes to this page.

**E. Session page (`#/usage/session/<repoId>/<sessionId>`)**
- Same layout as the task page, without steps: totals, by agent, by tool, and the transcript as one section.
- Used for "No task" sessions.

**F. Dev review (dev-only, on demand)** — *Superseded by [shipline-3-1-0-live-review.md](shipline-3-1-0-live-review.md): the dev review is removed and replaced by the Live review page. The text below is kept as the record of what was first planned.*
- **Gate:** the server reads `SHIPLINE_DEV_REVIEW=1` at start. When it's off:
  - the review routes answer 404;
  - API responses carry `devReview: false`;
  - the UI shows no review controls at all.
- **Where:**
  - a **Review with Claude** button on the task page and on the session page;
  - on the explorer, a button that reviews the **current view**: range, project and chips.
- **Model picker** next to the button: Haiku (default), Sonnet, Opus. The choice is remembered in the browser's localStorage. It is passed to `claude -p --model <alias>`.
- **Run:** the same as today's `runClaude`: `claude -p --model <m> --output-format json --tools "" --no-session-persistence`, run in `review-cwd`, with a 3-minute timeout. One review runs at a time. Up to 5 can wait in a queue; a sixth gets 409 `review-queue-full`.
- **Digest**, capped at about 30k tokens (`DIGEST_CHAR_CAP`):
  - totals by step, agent and tool;
  - targets read or run 3 or more times;
  - tool errors;
  - the 10 most expensive requests with their turn text (capped);
  - every user prompt (300 characters each).
- **Prompt:** asks for **markdown**, organised under three headings:
  1. Shipline itself: skill text, `rules.md`, step prompts, hooks, which agent does what.
  2. How the session was driven: prompts, model and effort choice, compaction, avoidable back-and-forth.
  3. Claude Code setup: CLAUDE.md, agents, MCP servers loaded, permission prompts.

  Each finding gives evidence (numbers from the digest), a concrete fix, and where to make it.
- **Storage:**
  - each review is `$SHIPLINE_HOME/usage/reviews/<id>.md`, Claude's markdown as-is;
  - beside it, `<id>.json` holds `{ version: 2, id, scope, scopeLabel, model, createdAt, status, error?, digestTokens }`, where the stored `status` is `queued`, `running`, `done` or `error`;
  - only `.json` files with `version: 2` are listed. The old 3.1.0 review files lack it and are ignored;
  - **interrupted** is worked out when the list is read: a stored `queued` or `running` with no live job in this server is shown as interrupted;
  - a `done` review has a sibling `.md`. Any other status may not have one;
  - the `<id>` is `<ISO time>-<short random>`, file-safe.
- **Reading reviews:**
  - the task page and session page list their past reviews;
  - the explorer lists the reviews of the current project filter, matching task and session scopes by `repoId` and view scopes by `repo`. A view scope with no `repo` shows only when no project filter is set. With no filter, every review is listed;
  - a review opens in a dialog, rendered with the existing `components/markdown.tsx`, with the file path and a **Copy** button;
  - live status arrives over the SSE `usage-review` event (`{ id, status, error? }`).

**G. `shipline usage` CLI**
- Options: `--range today|7d|30d|all`, `--repo <path>`, `--group project|task|step|agent|tool` (default `task`), `--json`.
- It prints the same rows and numbers as the explorer for that grouping. There are no findings, and it never runs a review.

**H. Docs and changelog**
- Update `docs/usage.md`, `README.md`, `docs/accessibility.md` and the 3.1.0 CHANGELOG entry to describe the explorer, the pages and `SHIPLINE_DEV_REVIEW`. Remove every mention of rules, modes and Setup → Usage.
- Add a "superseded" note to part 3 of the old plan.

### Out
- Live review while a task runs.
- Automatic reviews of any kind.
- Applying a review's suggestions.
- A custom date range (only today, 7d, 30d and all).
- Budgets, alerts, team or multi-machine usage.
- Estimating the carried-over cost of a tool result in later requests. Only the direct numbers and est. result tokens are shown.
- Showing sessions Claude Code has already deleted (they can't be read).
- Searching inside transcripts.
- Any change to parts 1 and 2.

## Surface Area

- **Server (packages/cli):** the usage index format (v2), query-time grouping, transcript slicing from the JSONL files, the dev review, routes, and the CLI. The preferences file loses `usage`.
- **UI (packages/ui):**
  - the explorer page rewritten;
  - new task and session pages and their routes;
  - Setup → Usage removed;
  - the task panel link;
  - types, API, queries and events.
- **Data:**
  - `$SHIPLINE_HOME/usage/index/*` is rebuilt once (version 2; per file it adds `agent: { id, type, description, toolUseId }`, and each row and tool gets `a: agent id | 'main'`);
  - `usage/reviews/` gets the new `.md` plus `.json` pair;
  - old review JSON files from the 3.1.0 build are ignored;
  - `state.json`'s `reviewed` and `lastDaily` are no longer used. They are left in place and not read.
- **Old preferences:** `ui-preferences.json`'s `usage` key is ignored when read and dropped on the next preferences write. A POST with `usage` gets 400 `bad-request` ("usage is not a preference anymore").

### API

All routes are server-wide (not per repo), as now. `repoId` is the main checkout's id (`mainIdOf`).

- `GET /api/usage?range=&group=&repo=&task=&step=&agent=&tool=&target=&session=`

  | Parameter | Value | Rule |
  |---|---|---|
  | `range` | `today`, `7d`, `30d`, `all` | default `7d` |
  | `group` | `task`, `project`, `step`, `agent`, `tool`, `target`, `session` | default `task`. The UI's Group by switch and the CLI offer the first five; `target` and `session` are only reached by drilling |
  | `repo` | a project's main id | |
  | `task` | a task slug, or `none` (No task) | needs `repo`: slugs are unique only within a project. 400 without it |
  | `step` | a step name | needs `task`. 400 without it |
  | `agent` | an agent **type** (`main`, `plan-reviewer`…) | |
  | `tool` | a tool name | |
  | `target` | an exact target string (file path or command) | |
  | `session` | a session id | needs `task=none` |

  - A row's `drill` is `{ group, filter: { <parameter>: <value>, … } }`. The UI merges `filter` into the current query and sets `group`. The parameter names are those in the table.
  - Drill paths: project → task, task → step, step → tool, agent → tool, tool → target, a No task row → session. A target or session row has `drill: null`.
  - Returns `{ range, group, filters, totals, trend: [{ date, ...totals }], rows: [...], pricesAsOf, indexing, refreshedAt, devReview }`.
  - A row is `{ key, label, context?, repoId?, slug?, sessionId?, totals, toolCalls, requests, runs?, errors?, estResultTokens?, drill: { group, filter } | null, open: { kind: 'task' | 'session', repoId, slug? | sessionId? } | null }`.
  - Bad parameters get 400. An unknown repo gets 404 `unknown-repo`.
- `GET /api/usage/task?repoId=&slug=` returns `{ task: { slug, title, type, status, chatId }, totals, byStep, byAgent, byTool, steps: [{ step, totals, entryCount }], devReview, indexing }`. Unknown repo or task gets 404.
- `GET /api/usage/task/transcript?repoId=&slug=&step=` returns `{ entries, truncated }` for one step section. The other transcript routes return the same shape.
- `GET /api/usage/session?repoId=&sessionId=` returns the same shape as the task route, without steps.
- `GET /api/usage/session/transcript?repoId=&sessionId=` returns `{ entries }`.
- `GET /api/usage/subagent?repoId=&sessionId=&agentId=` returns `{ entries }` for one subagent run.
  - The parent session must belong to that repo, otherwise 404.
  - `agentId` must match `^[A-Za-z0-9_-]+$`.
- **Entry shapes:**
  - `{ type: 'user', text }`
  - `{ type: 'text', text }`
  - `{ type: 'thinking', text | null, tokens }`
  - `{ type: 'tool_use', id, name, input }`
  - `{ type: 'tool_result', toolUseId, text, isError, estTokens }`
  - `{ type: 'request', requestId, model, input, output, cacheRead, cacheWrite, costUsd }`
  - `{ type: 'subagent', agentId, agentType, description, totals, toolCalls }`
  - `{ type: 'note', text }`
- `GET /api/usage/export.csv?<same query as /api/usage>` returns the current view as CSV. Cells are guarded against formula injection, as now.
- **Dev review routes**, only when `SHIPLINE_DEV_REVIEW=1` (otherwise 404 `not-found`):
  - A `view` scope's digest has the same sections as a task's (totals by step, agent and tool; repeated targets; errors; the heaviest requests; the user prompts), worked out only over the requests and tool calls that match the view's filters.
  - `POST /api/usage/review`, with a body of `{ model: 'haiku' | 'sonnet' | 'opus', scope: { kind: 'task', repoId, slug } | { kind: 'session', repoId, sessionId } | { kind: 'view', range, repo?, task?, step?, agent?, tool?, target? } }`.
    - Answers 202 `{ id }`.
    - 409 `review-queue-full`.
    - 412 `claude-missing` when there is no `claude`.
  - `GET /api/usage/reviews?repoId=&slug=&sessionId=` returns `{ reviews: [meta] }`, newest first.
  - `GET /api/usage/reviews/:id` returns `{ meta, markdown, file }`. The id must be file-safe, otherwise 404.
- **SSE events:**
  - `usage` (the index refreshed) is unchanged;
  - `usage-review` is `{ id, status: 'queued' | 'running' | 'done' | 'error', error? }`.
- **Removed:** `POST /api/preferences`'s `usage` field, and the old `{ period }` / `{ repoId, slug }` review body.

## Files to Touch

**Server and CLI**
- `packages/cli/src/ui/usage/rules.mjs`: **delete.**
- `packages/cli/src/ui/usage/index.mjs`: **modify.**
  - Format version 2.
  - Read subagent `.meta.json` into the per-file `agent` field.
  - Add `a` (agent) to rows and tools.
  - Export a lookup from session to subagent files, for the transcript.
- `packages/cli/src/ui/usage/attribute.mjs`: **modify.**
  - Export the per-task attribution windows: session, from, to, step.
  - The transcript slices with these, and the token numbers use the same ones.
- `packages/cli/src/ui/usage/report.mjs`: **modify.**
  - Remove flags and findings, and the import of `rules.mjs` (`report.mjs` is its only importer).
  - Add `explore(prep, { range, group, filters })`, which returns rows, totals and trend for any grouping. It also handles the per-tool request split and the `drill`/`open` fields.
  - Rework `taskDetail` into the task and session summaries.
  - `exportCsv` exports the current view.
  - Add the `all` range.
- `packages/cli/src/ui/usage/transcript.mjs`: **create.**
  - Reads entries for a task step, a session, or a subagent run from the JSONL files, in the entry shapes above.
  - Attaches request badges (deduped by `requestId`), estimated tokens and subagent blocks.
  - Reuses `projectsDir`, `capText` and the tool summary helper from `ui/transcript.mjs` and `ui/chat-log.mjs`.
- `packages/cli/src/ui/usage/review.mjs`: **modify.**
  - Remove the scheduler, the triggers, catch-up and daily digest, and the JSON review parsing.
  - Keep `runClaude` and the queue, with one run at a time and at most 5 waiting.
  - New digest (task, session or view scope) and the new markdown prompt.
  - Stores `.md` and `.json` and lists or reads them.
- `packages/cli/src/ui/usage/routes.mjs`: **modify.**
  - The routes in the API section.
  - The `SHIPLINE_DEV_REVIEW` gate.
  - Remove the `taskSignals` subscription and the preference reads.
- `packages/cli/src/ui/transcript.mjs`: **modify.** Export the tool-summary helper (`summarize`) so `usage/transcript.mjs` can reuse it. No change in behavior.
- `packages/cli/src/ui/tasks.mjs`: **modify.** Remove `taskSignals` and its emit. The scheduler was its only listener.
- `packages/cli/src/ui/preferences.mjs`: **modify.**
  - Remove the `usage` settings: defaults, normalising, merge, and `readUsagePrefs`.
  - Ignore a stored `usage` key, and drop it on the next write.
  - A POST with `usage` gets 400.
- `packages/cli/src/usage-cli.mjs`: **modify.** Add `--group` and `--range all`, print the explorer rows, remove findings. It calls `explore()` from `report.mjs`, the same function the route uses, and never computes rows itself.
- `packages/cli/bin/shipline.mjs`: **modify.** Update the `usage` help text.

**UI**
- `packages/ui/src/pages/setup/usage-settings.tsx`: **delete.**
- `packages/ui/src/pages/setup/setup-page.tsx`: **modify.** Remove the Usage sub-page.
- `packages/ui/src/pages/setup/setup-hub.tsx`: **modify.** Remove the Usage card.
- `packages/ui/src/pages/usage/usage-page.tsx`: **modify (rewrite).** The explorer:
  - filters, Group by, chips;
  - the table and the phone cards;
  - the trend chart and CSV;
  - the dev review button and review list, shown only when `devReview`.
- `packages/ui/src/pages/usage/breakdown-table.tsx`: **modify.** The explorer table and the phone card rows.
- `packages/ui/src/pages/usage/trend-chart.tsx`: **modify.** It takes the explorer's `trend` array (`[{ date, ...totals }]` for the current range, filters and chips) and draws daily cost, with total tokens in the tooltip. The `all` range draws one bar per day from the first day with usage. Remove anything tied to findings.
- `packages/ui/src/pages/usage/usage-detail-page.tsx`: **create.**
  - The task and session pages: header, totals, the three tables, and the step sections.
  - Both pages are one component, with steps when it's a task.
- `packages/ui/src/pages/usage/usage-transcript.tsx`: **create.** Renders transcript entries: request badges, collapsible results and thinking, subagent blocks that load lazily.
- `packages/ui/src/pages/usage/dev-review.tsx`: **create.** The model picker with localStorage, the review button, the review list, and the report dialog (rendered with `components/markdown.tsx`, plus path and Copy).
- `packages/ui/src/lib/usage.ts`: **modify.** Formatting helpers for the new columns. Remove the flag and mode helpers.
- `packages/ui/src/lib/types.ts`: **modify.** New report, row, detail, entry and review types. Remove the flag, mode and settings types.
- `packages/ui/src/lib/api.ts`: **modify.** The new endpoints. Remove the preference `usage` field.
- `packages/ui/src/lib/queries.ts`: **modify.**
  - Explorer, detail, transcript-section and review queries.
  - Remove `useUsageSettings`, `DEFAULT_USAGE` and the save mutation.
- `packages/ui/src/lib/events.ts`: **modify.** Query keys for the new queries. `usage-review` updates the review list. Remove the mode-change invalidation.
- `packages/ui/src/lib/palette.ts`: **modify.** Drop `DEFAULT_USAGE` from the preferences it writes.
- `packages/ui/src/lib/routes.ts`: **modify.**
  - Add `#/usage/task/<repoId>/<slug>` and `#/usage/session/<repoId>/<sessionId>`.
  - Remove `setup/<id>/usage`.
  - An old `#/setup/<id>/usage` address goes to `#/usage`.
- `packages/ui/src/app.tsx`: **modify.** Route the two new pages, with titles. Remove `SETUP_TITLES.usage`.
- `packages/ui/src/components/task-panel.tsx`: **modify.** The spend line's "Review usage" becomes **Open usage**, a link to the task page.

**Tests, a11y, docs**
- `packages/cli/test/ui/usage-rules.test.mjs`: **delete.**
- `packages/cli/test/ui/usage-index.test.mjs`: **modify.** Agent meta, version-2 rebuild, and the `a` field.
- `packages/cli/test/ui/usage-attribute.test.mjs`: **modify.** The exported windows.
- `packages/cli/test/ui/usage-routes.test.mjs`: **modify.** Explorer grouping, drill, filters, `all`, CSV of the view, task, session and subagent transcripts, 404s.
- `packages/cli/test/ui/usage-review.test.mjs`: **modify.** The env gate off and on, the queue limit, the digest cap, `.md`/`.json` storage, fake `claude` output.
- `packages/cli/test/ui/usage-helpers.mjs`: **modify** as the fixtures need.
- `packages/cli/test/ui/preferences.test.mjs`: **modify.** `usage` is ignored on read, dropped on write, and gets 400 on POST.
- `packages/cli/test/fixtures/usage/*`: **modify / create.**
  - Add `agent-<id>.meta.json` fixtures.
  - Add a session that spans two tasks.
  - Add a nested subagent.
  - Add a repeated-read target.
- `packages/cli/test/cli.test.mjs`: **modify.** The `shipline usage` tests cover `--group`, `--range all`, and no findings.
- `scripts/a11y.mjs`: **modify.** Scenarios for:
  - the explorer, grouped by task and by tool with chips;
  - the task page with a step and a subagent block open;
  - the session page;
  - the review dialog (with `SHIPLINE_DEV_REVIEW=1`);
  - desktop and phone.
  - Remove the Setup usage scenario.
- `docs/usage.md`, `README.md`, `docs/accessibility.md`, `packages/cli/CHANGELOG.md`: **modify** (section H).
- `docs/plans/shipline-3-1-0-cleanup-pr-followup-usage.md`: **modify.** A one-line "superseded by shipline-3-1-0-usage-explorer.md" note at part 3.

## Behavior & Edge Cases

- **Indexing in progress:** the explorer and detail pages show the progress line, as now. The 1.5 s wait applies before showing partial data. After the version-2 upgrade, the first load re-indexes everything.
- **Empty:**
  - no usage in the range shows "No Claude usage in this range";
  - a task with no attributed requests shows its header and "No usage recorded for this task";
  - an empty step section shows nothing.
- **Session file gone** (deleted by Claude Code): the numbers stay, because they come from the index. Its transcript section shows a note entry: "This session's file is no longer on disk."
- **Subagent meta missing or broken:** the agent type is `subagent` and the description is empty. The block is still placed by `toolUseId` if any row links to it. Otherwise it sits at the end of its session's section.
- **Unknown model price:** cost shows "—" and totals note the unpriced requests, as now.
- **A request with several tool calls:** its tokens and cost are split evenly between them in the tool and target groupings. Totals are never double-counted.
- **Large transcripts:** a step section larger than 2,000 entries returns the first 2,000 plus a note entry "N more entries not shown." The response also carries `truncated: N` (0 when complete). No paging inside a section in this pass.
- **Dev review:**
  - **Env var off:** no controls in the UI, and the routes give 404.
  - **No `claude`:** 412, shown as a toast.
  - **Timeout or a non-zero exit:** the review status is `error` with the reason, and its `.json` is kept so the list shows the failure.
  - **Queue full:** 409, shown as a toast.
  - **Server restarted during a run:** queued and running reviews are lost. Their `.json` stays `running` and is shown as "interrupted".
- **Security:**
  - every id from a URL (repoId, slug, sessionId, agentId, review id) is checked against a strict pattern and resolved inside its expected folder;
  - routes are behind the existing server auth;
  - transcripts are served only for sessions the index tied to that registered repo.

## Constraints

- Node 22+ for the CLI and UI server. The hook templates are not touched (Node 18 rule).
- No new dependencies. Markdown uses the existing `react-markdown` component.
- The index still stores no message text. Transcript text is read from the JSONL files on request.
- The dev review is the only part that spends tokens, and it runs only when the developer clicks it.
- Same release (3.1.0), same branch. Parts 1 and 2 are unchanged.

## Verification

- **Unit tests** on fixtures:
  - every grouping and drill path;
  - the `all` range;
  - agent attribution from meta;
  - the per-tool request split;
  - transcript slicing for a session shared by two tasks;
  - nested subagent blocks;
  - CSV equals the view;
  - CLI `--group` output;
  - preferences dropping `usage`;
  - the dev review gate off and on, the queue limit, storage, and the fake `claude`.
- **`pnpm test`, `pnpm build:ui`, `pnpm format:check`.**
- **`pnpm a11y`**: 0 violations on the new scenarios, desktop and phone.
- **Manual:** the user opens the Shipline repo's own 3.1.0 task on real sessions and checks that:
  - the totals look right against the transcript;
  - subagent blocks show the right agent types (plan-reviewer, feature-builder, test-runner);
  - drilling from tool to target finds repeated reads;
  - a dev review (Haiku) runs and renders.

## Open Questions

- No drill from a tool or target to an agent. Reverse slicing is left out on purpose for this pass (from the review's optional items).
- None blocking. The 2,000-entry cap per step section and the queue limit of 5 are first guesses, easy to change after the manual run on real sessions.
