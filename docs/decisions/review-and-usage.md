# After the code: PR follow-up, Live review, usage and the tracker

This area covers what happens once code exists. **PR follow-up** watches a task's GitHub PR and helps Claude address
comments, failing checks and conflicts. The **Usage explorer** shows token use and API-equivalent cost for every Claude
session in a registered project. **Live review** lets you ask a read-only Claude about any task or chat, on demand or at
checkpoints (Auto mode). All three shipped in 3.1.0 (2026-12-11). Posting to a tracker (Jira, GitHub Issues) was planned and
never built. User-facing behaviour is described in [docs/usage.md](../usage.md); this file records why things are the way
they are.

4.0.0 touches this area: Live review and Usage must also see projects opened in the desktop app (`knownProjects()` in
`usage/index.mjs`, which includes `readMachineRepos()`). Those plans stay in docs/plans/ until 4.0.0 ships.

## Timeline

- 3.1.0 (2026-12-11), part 1: Health page and Diagnostics removed; Setup > Maintenance added; Usage takes Health's sidebar
  and tab-bar slot. Source: shipline-3-1-0-cleanup-pr-followup-usage.md
- 3.1.0 (2026-12-11), part 2: PR follow-up (`stage.mjs pr-feedback`, the UI's PR watcher, Address them, finish on merge,
  push-mode and push answers). Written as 3.2.0 and moved into 3.1.0 on 2026-12-07. Source: shipline-3-2-0-pr-followup.md
- 3.1.0 (2026-12-11), part 3: usage index, `step_log` / `sessions` in the manifest, Usage explorer, task and session
  usage pages, `shipline usage`. The first build (rules, findings, modes, scheduled AI review) was replaced before release
  by the explorer. Source: shipline-3-1-0-cleanup-pr-followup-usage.md (part 3), shipline-3-1-0-usage-explorer.md
- 3.1.0 (2026-12-11), part 4: Live review (per-target conversation, list page, readable transcript, quieter lost-task
  warning), its two-pane layout, and Auto mode. The dev-only "Review with Claude" was removed before release. Source:
  shipline-3-1-0-live-review.md, shipline-3-1-0-live-review-layout.md, shipline-3-1-0-live-review-auto.md
- Not built: tracker write-back and the "waiting for answers" state. Source: shipline-3-3-0-tracker-writeback.md

## How it works now

**PR follow-up**
- `packages/cli/templates/shipline/bin/stage.mjs` command `pr-feedback [--all]`: finds the PR for the task branch with
  `gh`, records `followup.pr` in the manifest, prints only what is new (unresolved threads, review comments, reviews
  requesting changes, failing checks with the last 60 log lines per job, merge state, PR state), then marks it seen.
  At most 30 items per run, "+N more (run with --all)". Your own comments (the GraphQL `viewer` login) are not new feedback.
- Manifest field `followup: { pr: { number, url }, seen: { comments, threads, reviews, checks: { <name>: { sha, conclusion } }, conflict: { sha } }, lastChecked }`.
  Written only by `stage.mjs` and by the UI server when it finishes or closes a task.
- `packages/cli/src/ui/pr-watch.mjs`: polls every 2 min (`PR_WATCH_MS`) each open task at step `followup` whose branch
  has a PR; read-only, never marks seen; backs off to 10 min (`PR_BACKOFF_MS`) after 3 failures. `pr.mjs` stays as the
  separate read-only lookup for the chat top bar; they share the `ghBin` / `startSpec` pattern and `SHIPLINE_GH_BIN`
  (tests), not a cache.
- Routes in `chat-routes.mjs`: `GET /api/chats/:id/pr`, `POST /api/chats/:id/pr/address`, `POST /api/chats/:id/pr/close`
  (`{ finish }`); SSE `pr`. Address on an ended chat resumes it through `resumeChat` (button reads "Resume and address").
- Merged PR: the UI calls the repo's own vendored `lib.mjs` `finishTask` (same code as `stage.mjs finish`). If the repo's
  templates don't export it, the UI only says to finish in the chat.
- Fixed questions recorded by `record-answer.mjs`: `answers.push_mode` (`auto` | `ask`) and `answers.push`. Shown in the
  task panel. Never enforced by `guard.mjs`.

**Usage**
- `packages/cli/src/ui/usage/`: `index.mjs` (incremental index, `INDEX_VERSION = 2`, `knownProjects()`), `attribute.mjs`
  (repo / task / step windows), `report.mjs` (`explore()`, task and session summaries, CSV), `transcript.mjs` (transcript
  entries read from JSONL on request), `prices.mjs` + `prices.json`, `routes.mjs`. CLI: `packages/cli/src/usage-cli.mjs`.
- Source: Claude Code's `<CLAUDE_CONFIG_DIR or ~/.claude>/projects/<encoded>/<sessionId>.jsonl` plus
  `<sessionId>/subagents/agent-<id>.jsonl` and `agent-<id>.meta.json`. Index files in `$SHIPLINE_HOME/usage/index/<sessionId>.json`.
- Attribution: `stage.mjs` appends `{ step, at, session, cwd, event, via? }` to `step_log` and the session id to
  `sessions` on start, step, skip, resume, finish and abandon (helper in `templates/shipline/bin/lib.mjs`). A request
  belongs to the task whose `sessions` lists its session and whose step-log window spans it; its step is the last
  step-log entry at or before it. A subagent run takes the task and step of the parent Agent call (linked by
  `toolUseId`). Everything else in a registered repo is "No task".
- Routes: `GET /api/usage` (`range`, `group`, `repo`, `task`, `step`, `agent`, `tool`, `target`, `session`),
  `/api/usage/task`, `/api/usage/task/transcript`, `/api/usage/session`, `/api/usage/session/transcript`,
  `/api/usage/subagent`, `/api/usage/export.csv`. SSE `usage`.
- Drill paths (in `report.mjs` `drillOf`): project → task, task → step (or a No task row → session), step → tool,
  agent → tool, tool → target. The CHANGELOG's "task to steps to agents to tools" is loose wording; the code is as listed.
- UI: `packages/ui/src/pages/usage/` (`usage-page.tsx`, `breakdown-table.tsx`, `trend-chart.tsx`,
  `usage-detail-page.tsx`, `usage-transcript.tsx`); task panel spend line with **Open usage**.

**Live review**
- `packages/cli/src/ui/live-review.mjs` (targets, readable paths, records, runs, readable transcript, list, cost),
  `live-review-routes.mjs`, `live-review-auto.mjs`. Created in `projects.mjs` next to `createUsage`.
- Target: `{ kind: 'task', repoId, slug }` or `{ kind: 'chat', repoId, chatId }` (chat only when it has no task). Key
  `task~<repoId>~<slug>` / `chat~<repoId>~<chatId>`.
- Each question spawns `claude -p` built by `reviewArgs()` in `claude.mjs`: stream-json in and out, `--session-id` first
  then `--resume`, `--model haiku|sonnet|opus`, `--tools Read,Grep,Glob`, `--permission-mode default`,
  `--strict-mcp-config` (no `--mcp-config`), one `--add-dir` per readable folder, `--append-system-prompt-file`. cwd is
  `$SHIPLINE_HOME/live-review/cwd/`, so review sessions never enter the usage index or the chat list. 10-minute timeout
  (`LIVE_REVIEW_TIMEOUT_MS`). One run per target; different targets run in parallel.
- Storage: `$SHIPLINE_HOME/live-review/<key>.json` (`{ version: 1, key, target, sessionId, model, created, updated, auto? }`);
  the conversation is the review session's own JSONL. Readable transcript written before every question to
  `live-review/transcripts/<key>/transcript.md` (capped at 400,000 characters, oldest trimmed).
- Routes: `GET /api/live-review`, `POST /api/live-review/message`, `POST /api/live-review/stop`, `DELETE /api/live-review`,
  `GET /api/live-review/list`, `GET` / `PUT /api/live-review/settings`. SSE `live-review`, `live-review-auto`.
- Auto mode settings in `live-review/settings.json` (`{ mode: 'on-demand' | 'auto', dailyCapUsd }`, default on-demand, $2),
  spend in `live-review/auto-spend.json` (`{ date, usd }`, local day). Checkpoints: a step turns `done`, a task finishes or
  is abandoned, a chat turn ends with an error (not a usage-limit error), from `chat.mjs` `app.onChatError`.
- UI: `packages/ui/src/pages/review/` (`live-review-list-page.tsx`, `live-review-page.tsx`, `live-review-store.ts`,
  `what-happened.tsx`). Routes `#/review`, `#/review/task/<repoId>/<slug>`, `#/review/chat/<repoId>/<chatId>`.

## Key decisions

### PR follow-up is GitHub only, through the developer's `gh` (3.1.0)
No GitLab or Bitbucket. The UI server only runs `gh` read commands; every write (push, replies) is done by Claude in the
session with the developer's own `gh` and `git` credentials.

### The watcher notifies, it never starts work (3.1.0)
New feedback produces a chat notice, the sidebar waiting dot, a desktop notification and a task-panel block. Nothing
starts on its own; **Address them** queues "Address the new PR feedback" in the chat. The terminal is on demand only
(no terminal watching).

### Only `pr-feedback` marks feedback seen; the watcher is read-only (3.1.0)
Avoids two writers on `followup.seen`. The watcher's counts drop to 0 after Claude runs `pr-feedback`. "New" is precise:
a check is new when its name is unseen or its `sha` or `conclusion` changed (so a new push that still fails shows again);
a conflict is new at an unseen head SHA; comments, threads and reviews by id. Running checks are pending, not failing.

### Bots and people are treated the same (3.1.0)
A bot is author type `Bot` or a login ending in `[bot]`; it is marked but not filtered. The review accepted that coverage
bots will cause notices.

### The UI finishes a task with the repo's own `finishTask` (3.1.0)
One implementation of "finish" (the vendored `lib.mjs` the UI already loads), so UI finishes match `stage.mjs finish`.
Older templates get a "finish the task in the chat" message instead.

### Push is asked, not enforced (3.1.0)
At the start of a follow-up Claude asks once "Push fixes to the PR as I make them, or ask you before each push?"; in ask
mode it then asks "Push these fixes and reply to the comments?" each round, overwriting the last answer. Both are recorded
fixed questions; `guard.mjs` doesn't enforce them, but the existing rails (default branch push, force push) still apply.
Address them has no push-mode toggle (the open question was settled at build time: the mode is asked in the chat).

### Conflicts are resolved by merging the base in, never rebasing (3.1.0)
After asking, Claude merges `origin/<base>` into the branch. No force-push is ever needed, so the force-push rail is
unchanged. Claude never resolves threads, approves or merges.

### Keep the follow-up summary compact (3.1.0)
New items only, 60 log lines per failing job, 30 items per run: to keep follow-up cheap in tokens.

### Usage shows data, not verdicts (3.1.0)
The first part-3 build guessed at waste (seven threshold rules, findings, four modes, automatic Haiku reviews). It was
reworked before release into an explorer, because the goal is that the developer sees where tokens go and judges for
themselves. Rules, modes, Setup > Usage and the review scheduler were deleted (shipline-3-1-0-usage-explorer.md).

### Read Claude Code's own session files; store numbers, never text (3.1.0)
The index keeps token counts, tool names, file paths and Bash commands per request, never message text or tool output.
Transcript text is read from the JSONL only when a section is opened. Everything stays in `$SHIPLINE_HOME`.

### Index incrementally, dedupe by `requestId` (3.1.0)
Per file `{ size, mtime, offset }`, complete lines only, re-read from 0 if the file shrank. Claude Code writes one line
per content block with the same usage and resumed sessions repeat lines, so requests count once by `requestId` (falling
back to `message.id`). Thinking tokens are part of `output_tokens`: shown as a sub-figure, never added.

### A matched session stays matched (3.1.0)
Once a session is tied to a registered repo (root, a current worktree, or a `cwd` in a task's `step_log`), the `repoId`
is stored in its index file, so removing a worktree never drops history. Unregistered repos are ignored.

### Attribute by step log at query time (3.1.0)
`step_log` and `sessions` in the manifest make one session that worked on two tasks splittable at the boundaries; a
request just before a task's first entry goes to the first step. Attribution runs at query time because manifests
change; the index stores raw rows. Missing fields mean an older task: no migration. The transcript and the numbers use
the same windows, so they always agree.

### A subagent run is never split (3.1.0)
A subagent's rows take the task and step of the parent Agent tool call (via `toolUseId` in the `.meta.json`), not their
own timestamps. Agent rows group by agent type (`main`, `plan-reviewer`, `Explore`…), with a runs count.

### Tool rows split their request's cost evenly (3.1.0)
A tool call is linked to its request by `q`; a request with k tool calls gives each 1/k of its tokens and cost, so totals
are never double-counted. Result size is an estimate (characters / 4), labeled "est.".

### Cost is "API-equivalent" from a bundled price table (3.1.0)
`prices.json` with an `asOf` date, longest model-id prefix wins. It is what the tokens would cost at API prices, not a
bill. Unknown models show tokens and "—", and totals note the unpriced requests.

### One query function for UI, CLI and CSV (3.1.0)
`usage-cli.mjs` and the routes both call `explore()` in `report.mjs`; CSV exports exactly the current view, with cells
guarded against formula injection.

### Live review replaces the one-shot dev review (3.1.0)
The dev review (`SHIPLINE_DEV_REVIEW=1`, a markdown report about token use) couldn't be asked anything. Live review is a
kept conversation per task or chat, always on, for every user. A chat that ran a task uses the task's review.

### The reviewer is strictly read-only (3.1.0)
`Read`, `Grep`, `Glob` only; no Edit, Write, Bash, MCP or web; `--strict-mcp-config` so no MCP server loads; no
permission prompt tool, so a read outside the added folders is refused by Claude Code. Review runs never touch the
target's chat process, lock or queue. `buildArgs` and `FORBIDDEN_FLAGS` for chats are unchanged.

### Readable paths are recomputed on every question (3.1.0)
So a running task is current ("live" means reading files as they are when you ask). The session's whole project folder
under `~/.claude/projects/` is added (Claude Code's `--add-dir` takes folders); seeing other sessions of the same repo was
accepted at approval as the user's own data.

### Give the reviewer a readable transcript first (3.1.0)
Raw JSONL lines are whole API messages, which is slow and costly, and Haiku struggled. Before every question a merged,
time-ordered markdown transcript with step markers, `[file:line]` pointers, capped texts and per-request token lines is
written; the reviewer reads it first and opens raw files only for detail. Only that review's own transcripts folder is
added.

### The conversation is the review's own Claude session (3.1.0)
No separate store: the record holds the review `sessionId`, and entries come from its JSONL (`readEntries`), folded live
with the chat log code (`createChatLog`, `createFolder`; UI reuses `foldLive` from `chat-store.ts`). The record is
written before the first spawn so a failed spawn still resumes. One conversation per target; Start over replaces it.

### The review's cost is shown, not capped (3.1.0, on demand)
Computed from the review JSONL with the same `costOf` as Usage. No spending caps for on-demand questions.

### Auto mode is opt-in, checkpoint-based, and capped (3.1.0)
The first Live review plan said "on demand only". Auto was added as a second, user-chosen mode so problems are noticed
without asking. It runs only at three checkpoints (step done, task finished or abandoned, chat turn error), always on
Haiku, with a fixed question asking for a `Verdict: OK` or `Verdict: Problem: …` first line. A daily cap (default $2,
range $0.10–$100) stops auto runs until local midnight; on-demand questions never count or get blocked. Rejected or left
out: continuous watching, heuristics (error bursts, loops, spikes), browser notifications, per-task override, catch-up of
missed checkpoints.

### Auto details (3.1.0)
The first `tasks` event per repo after start is only a baseline. Checkpoints for a busy review are queued and merged into
one run. Usage-limit errors never count (the review would hit the same limit); both chat-error hooks for one turn
dedupe within 5 s. A stopped auto run records no verdict; a timed-out one is `problem` ("The review timed out"); anything
without a readable OK line is `problem` ("No clear verdict"). Opening the review clears `unseen`.

### Live review page shows what happened beside the conversation (3.1.0)
Two panes from `lg` (1024 px) up, two tabs below. The left pane reuses the Usage detail page's `StepSection` /
`SessionSection` (with optional `live`, `action`, `badges` props, no visual change on Usage). "Ask about this" only fills
the composer, never sends. 30 s refetch only while the target is running. Step rows gained `errors` in
`GET /api/usage/task`.

### Health and Diagnostics removed (3.1.0)
The demo found them unnecessary. Kept: the per-project health dot and attention count on All projects (`GET /api/health`)
and `GET /api/status` (banners). Worktrees, Projects and This machine moved to Setup > Maintenance. `#/health` redirects
to `#/usage`. The diagnostics bundle was dropped, not moved.

### Tracker posting would always ask first (planned, not built)
See Ideas. Recorded here because 3.1.0's Out lists and the PR follow-up scope depend on it: Shipline itself never posts
to Jira or GitHub Issues.

## Superseded or removed

- **Usage waste-finding layer** (built on `release/3-1-0`, removed before 3.1.0 shipped): `usage/rules.mjs` with seven
  rules (big tool output, repeat reads, cache churn, context bloat, retry loop, premium model on light steps, subagent
  share), flags with "tokens at stake", the four modes (Off / Rules / AI on demand / AI automatic) in
  `ui-preferences.json`'s `usage` key, Setup > Usage, findings on the Usage page and in `shipline usage`, and the review
  scheduler (task-finish trigger via `taskSignals`, daily digest, catch-up). Replaced by the explorer because it guessed
  instead of showing data. A stored `usage` preference is ignored and dropped on next write; a POST with `usage` gets 400.
- **Dev review** (`SHIPLINE_DEV_REVIEW=1`, "Review with Claude", `usage/review.mjs`, `/api/usage/review*`, SSE
  `usage-review`, `dev-review.tsx`; removed before 3.1.0 shipped): replaced by Live review. On server start
  `$SHIPLINE_HOME/usage/reviews/` and `usage/review-cwd/` are deleted.
- **Flat readable transcripts** `live-review/transcripts/<key>.md` (pre-release): moved to `transcripts/<key>/transcript.md`
  so only one review's folder is added; old flat files are deleted on start.
- **System prompt as an argument** (`--append-system-prompt`): replaced by `--append-system-prompt-file` because cmd.exe
  cuts arguments at a newline on Windows (commit cd1596a). The plan names the flag form; the code wins.
- **Health page, Diagnostics view, `GET /api/diagnostics`** (3.1.0): see Key decisions.
- **Lost-task warning on any tool** (3.1.0): `guard.mjs` `warnIfLostTask` now runs only for `Edit`, `Write` and
  `NotebookEdit`, because the first tool call of a new chat (loading the workflow Skill) triggered a false "Task not
  tracked". The chat's banner id is `lost-task:<chatId>` and goes when the chat binds a task.

## Known limits and open questions

- PR follow-up: `reviewThreads` pagination past 100 and non-Actions status checks (no run to log) were not specified.
- One timer per registered repo polls serially; `gh` calls have a 10 s timeout each and no cap on tasks.
- A merged PR auto-finishing a task while Claude is mid-turn in that chat was not covered.
- The watcher only runs while `shipline ui` runs; there is no terminal watching.
- Tasks started before 3.1.0 have no `step_log`: attributed per task by owner/branch/cwd, best effort, step "—", and
  partly unattributed because the owner file keeps only the latest session.
- Tool result sizes are estimates (characters / 4). Carried-over cost of a tool result in later requests is not estimated.
- Transcript sections cap at 2,000 entries (`truncated: N`), no paging; no search inside transcripts. A guess, to revisit.
- Sessions Claude Code has deleted keep their numbers but have no transcript.
- No drill from tool or target to agent (reverse slicing left out on purpose). No custom date range; days are local.
- No budgets, alerts, or team / multi-machine usage.
- Live review sees the whole `~/.claude/projects/<repo>` folder, including other sessions of that repo (accepted).
- Long review conversations are read whole, no paging. A server restart kills a running review; what was written stays.
- Auto mode covers only projects `sl ui` has loaded, only while it runs, with no catch-up and no queue persistence.
- Auto spend counts only what the review JSONL shows (unknown cost adds 0); a run that crosses the cap still finishes.
- `server.keepAliveTimeout` 65 s / `headersTimeout` 66 s were set for intermittent "Could not reach the Shipline UI
  server" toasts; whether that was the cause is unconfirmed.

## Ideas, not built

### Posting to the tracker and waiting for answers (from shipline-3-3-0-tracker-writeback.md, planned as 3.3.0, then "unnumbered, later" on 2026-12-07)
Problem: answers to requirement gaps live on the ticket and come back days later; engineers copy questions into Jira by
hand, ticket status drifts, and a task waiting on answers looks like a dropped one. Approach: with the developer's OK every
time, Claude posts through whatever tracker tool is connected (Atlassian MCP for Jira comments and transitions,
`gh issue comment` for GitHub Issues, other MCP servers such as Linear when they offer comment or transition tools). One
combined AskUserQuestion per moment, after showing the exact text:
- Understand with open questions and a ticket: "Post these questions to PROJ-12, or answer them here?" (Post / I'll answer
  here / Both); the comment is a numbered list with a one-line intro.
- Task start: "Move PROJ-12 to In Progress?" (Move it / Leave it).
- PR raised: "Post the PR link to PROJ-12 and move it to In Review?" (Post and move / Post only / Neither).
- Finish: "Post a summary to PROJ-12 and move it to Done?", summary 3–6 bullets plus the PR link.
Decisions already made: status moves list the ticket's transitions and pick the closest name, naming it in the question,
skipping if none fits; GitHub Issues get comments only (closing goes through `Closes #n`); if nothing can post, give the
text to paste and go on; nothing is posted in non-interactive runs; these answers are not fixed questions (their text
varies). Waiting state: `stage.mjs wait --on answers [--ticket KEY]` sets `waiting: { on: "answers", ticket, since }` on
the `understand` step, cleared by `step`, `finish` or `wait --clear`; shown in the task panel ("Waiting for answers on
PROJ-12 · 2d"), a chat-row / sidebar badge separate from the needs-you dot, the overview, and a separate SessionStart
resume-list section. On resume or "check the ticket", Claude re-fetches and appends new answering comments to `brief.md`
under "Answers (from PROJ-12, <date>)". Out: UI polling of trackers, creating tickets or editing other fields, GitHub
Projects status. Its dependencies (manifest v2, `followup`, finish on merge) all exist since 3.1.0; none of `wait` or
`waiting` is in the code.

## Sources

- shipline-3-1-0-cleanup-pr-followup-usage.md (+ .review.md): parts 1 and 2 shipped in 3.1.0; part 3 shipped in 3.1.0 in
  reworked form (rules, modes, findings and AI review superseded by the explorer before release).
- shipline-3-2-0-pr-followup.md (+ .review.md): folded into 3.1.0 (shipped in 3.1.0).
- shipline-3-1-0-usage-explorer.md (+ .review.md): shipped in 3.1.0, except § F (dev review), superseded by Live review
  before release.
- shipline-3-1-0-live-review.md: shipped in 3.1.0, with its three amendments.
- shipline-3-1-0-live-review-layout.md: shipped in 3.1.0.
- shipline-3-1-0-live-review-auto.md: shipped in 3.1.0.
- shipline-3-3-0-tracker-writeback.md: not built.
