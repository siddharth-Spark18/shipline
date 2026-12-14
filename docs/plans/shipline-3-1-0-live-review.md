# Shipline 3.1.0: Live review (replaces the dev review)

**Status:** Approved
**Release:** 3.1.0, branch `release/3-1-0` (uncommitted)
**Supersedes:** § F (dev review) of [shipline-3-1-0-usage-explorer.md](shipline-3-1-0-usage-explorer.md). The rest of
that plan (index v2, explorer, task and session usage pages, transcript, `--group`) stays as built.

## Problem & Goal

When a task or chat goes wrong, the developer has no quick way to find out what happened. Today that means reading
a transcript that can run to millions of tokens. The dev review built for 3.1.0 doesn't help much: it's a one-shot
report about token use, behind an env flag, and you can't ask it anything.

**Goal:** every task, and every chat without a task, gets a **Live review** page. On it you talk with Claude about
what happened in that task or chat. Claude reads the transcripts, the subagent transcripts, the task folder and the
code, read-only and only when you ask. It works while the task is still running ("live" means it reads the files as
they are at the moment you ask), and it keeps the conversation so you can come back to it.

**Success:** on a real task, "What went wrong?" gives an answer that points at the actual step, tool call or message,
and a follow-up question keeps the context.

## Scope

### In

1. **Remove the dev review** completely:
   - the `SHIPLINE_DEV_REVIEW` gate and the `devReview` and `indexing` fields that exist only for it;
   - `usage/review.mjs`, the `/api/usage/review*` routes, the `usage-review` SSE event;
   - `dev-review.tsx` and its use on the Usage page and the task and session usage pages;
   - its types, API calls, queries and query keys, its tests, a11y scenarios and docs.
   On server start, delete `$SHIPLINE_HOME/usage/reviews/` and `$SHIPLINE_HOME/usage/review-cwd/` if they exist
   (once each start, ignoring errors).
2. **Live review, server:** one review conversation per **target**, kept on disk; each question spawns a read-only
   `claude -p` run that resumes the conversation's Claude session and streams its answer over SSE.
3. **Live review, UI:** a page per target with a header (status, what it can read, usage totals, review cost) and the
   conversation (the chat's message rendering), starters, a model picker, Stop and Start over.
4. **Entry points:** a **Live review** link in the chat top bar and in the task panel.
5. **Always on**, for every Shipline user (no gate). Docs, README, CHANGELOG and accessibility updated.

### Out

- Any automatic or background watching. Nothing runs unless you send a question. No alerts or notifications.
- Live review links on the Usage pages, the Unfinished tasks card or the sidebar chat rows.
- Any write access for the reviewer (no Edit, Write, Bash, MCP, web).
- Spending caps. The cost is shown, not limited.
- Several review conversations per target. There is one; Start over replaces it.
- Reviews of sessions outside Shipline (a terminal session that's not part of a task or chat).

## Surface Area

### Targets and keys

- **Task target:** `{ kind: 'task', repoId, slug }`, `repoId` being the main project's id (worktree ids map through
  the existing `mainIdOf`). Covers every session of the task.
- **Chat target:** `{ kind: 'chat', repoId, chatId }`, only for a chat with **no task**. A chat that runs a task
  links to the task's review (the UI decides from the chat's `task_dir` / `task_dirs`; the server accepts a chat
  target for any chat and doesn't redirect).
- **Key:** `task~<repoId>~<slug>` or `chat~<repoId>~<chatId>`. Used for the record file name, the SSE event and the
  in-memory state.

### What the reviewer may read

Computed by the server on every question (so a task that moved on is current):

- **Sessions of the target:**
  - task: the sessions the usage index attributes to the task (the same set `taskSummary` uses), plus the manifest's
    `sessions` list and the ids of chats whose `task_dirs` include the task;
  - chat: the chat's session id (a chat's id is its Claude session id).
- For each session, its `.jsonl` file and its `<sessionId>/` folder (subagents). Claude Code's `--add-dir` takes
  directories, so the **session's project folder** under `~/.claude/projects/` is added. That folder also holds other
  sessions of the same repo: accepted, it's the user's own data. The system prompt names the exact files.
- **Task folder** (task only): the manifest and step log.
- **Code:** the target's checkout. For a task, the checkout its manifest records (worktree root, or the repo root);
  for a chat, the chat's worktree when it has one, else the repo root.

The page's "What it can read" list shows these with a label each ("Session 70087bd5 (main chat)",
"3 subagent runs", "Task folder", "Code: <path>").

### Process

- New argv builder `reviewArgs({ sessionId, resume, model, addDirs, systemPrompt })` in `claude.mjs`, next to
  `fetchArgs`:
  `-p --input-format stream-json --output-format stream-json --verbose --include-partial-messages`
  `--session-id <id>` (first question) or `--resume <id>` (later ones, never `--fork-session`), `--model <haiku|sonnet|opus>`,
  `--tools Read,Grep,Glob`, `--permission-mode default`, one `--add-dir <dir>` per readable directory,
  `--append-system-prompt <prompt>`. No `--mcp-config`, no permission prompt tool: a read outside the added
  directories is refused by Claude Code, and Claude says it couldn't read it.
- **cwd:** `$SHIPLINE_HOME/live-review/cwd/` (created on demand). It's not a registered repo, so the usage index never
  counts review sessions and they never show as chats.
- The question is written to stdin as one stream-json user message; stdin is closed after the `result` event, and
  the process exits. Spawned with the existing `findClaude` / `startSpec`, killed with `killProcessTree`.
- **Timeout:** 10 minutes per answer; then the process is killed and a notice "The answer took too long and was
  stopped." is added. (See Open Questions.)
- **Concurrency:** one answering run per target. A second question on the same target while it answers is refused
  (409). Different targets run at the same time, with no global limit, and independently of the target's own chat.
- **System prompt** (appended): you are reviewing a Shipline task/chat for its developer; what Shipline's steps are
  (one line each); the exact readable files and what each is; the JSONL shape in brief (user / assistant lines,
  `tool_use` / `tool_result`, `requestId`, `usage`, subagent files and their `.meta.json`, the task manifest's
  `step_log`); you are read-only, never suggest you changed anything; cite the step, time and tool call for each
  claim; read only what the question needs (grep before read; files are large).

### Storage

- `$SHIPLINE_HOME/live-review/<key>.json`, written atomically (tmp + rename):
  `{ version: 1, key, target, sessionId, model, created, updated }`. `sessionId` is the review's own Claude session.
- The record is written **before** the first run is spawned (with the new `sessionId`), so a spawn that fails still
  leaves a record; the next question then tries `--resume` and falls back as in Behavior & Edge Cases.
- The conversation itself is the review session's JSONL, which Claude Code writes under the cwd's project folder.
  Its entries come from `readEntries(reviewCwd(), sessionId)` in `packages/cli/src/ui/transcript.mjs`, which already
  finds `<sessionId>.jsonl` by scanning `~/.claude/projects/*/`, so no path-encoding helper is needed.
- **In-memory log (same model as chats):** per key, the server keeps one `createChatLog({ history })` from
  `chat-log.mjs`, seeded with those entries. A run folds its stream-json events into that log with `createFolder`.
  When nothing is running and the review JSONL's signature (`transcriptSignature`) changed since the log was built,
  the log is rebuilt from the file with a new epoch.
- **Start over:** removes the record. The old review session's JSONL is left where Claude Code wrote it.
- **Review cost so far:** a small reader in `live-review.mjs` walks the review JSONL with `fileLines` (from
  `transcript.mjs`), takes each assistant line's `message.usage` once per `requestId` (falling back to `message.id`),
  and sums `costOf` (from `usage/prices.mjs`) over them, the same way as all other costs. Shown as "API-equivalent".

### API (all under the existing auth)

| Method & path | Body / query | Response |
| --- | --- | --- |
| `GET /api/live-review` | `repoId` and `slug` (task) or `chatId` (chat) | `{ key, target, header, readable, usage, review }` (below) |
| `POST /api/live-review/message` | `{ repoId, slug?, chatId?, text, model }` | `202 { key }`; `409 review-busy`; `400` empty text or bad model; `404` unknown target; `503 claude-unavailable` |
| `POST /api/live-review/stop` | `{ repoId, slug?, chatId? }` | `200 {}` (no-op when not running) |
| `DELETE /api/live-review` | query as GET | `200 {}`; `409 review-busy` while answering |

- `header`: `{ kind, title, project, step | null, running: boolean, chatId | null }`. Task: title, current step
  from the manifest, `running` when any of its chats is active; `chatId` the chat with the latest `last_active` among the chats whose
  `task_dirs` include the task (null when none). Chat: the chat
  title, `step: null`, `running` when the chat is active.
- `readable`: `[{ label, path }]`.
- `usage`: the target's usage totals from the index (task: `taskSummary` totals; chat: `sessionSummary` totals), or
  `null` when the index has nothing yet.
- `review`: `{ sessionId | null, model, costUsd | null, busy: boolean, epoch, version, entries: ChatEntry[] }`, the
  last three from the in-memory log. `model` defaults to
  `haiku` when there's no record.
- **SSE** `live-review`: `{ key, epoch, entries, busy, costUsd? }`, `entries` in the same wire form as chat entries
  (pos, ver, text deltas) from the in-memory log. `busy: false` arrives once
  when a run ends (with the new `costUsd`).

### UI

- Routes `#/review/task/<repoId>/<slug>` and `#/review/chat/<repoId>/<chatId>`, with hash helpers in `routes.ts`.
- **Page** (`pages/review/live-review-page.tsx`):
  - **Header:** the title, the project, the step badge and a "Running" badge, a link back to the chat
    ("Open chat"), the usage totals line with **Open usage** (to the task or session usage page), and the review's
    cost so far.
  - **What it can read:** a collapsible list (closed by default).
  - **Conversation:** `MessageList` with `buildItems(entries)`, `prompts=[]`, no earlier pages, `chatId` = the
    review key. Tool calls render as in the chat, so you can see which files it read.
  - **Empty state:** three starter buttons that send their text: "What happened so far?", "What went wrong?",
    "Where did the tokens go?".
  - **Composer:** a plain textarea (Enter sends, Shift+Enter is a new line), a model select (Haiku default, the
    record's last model when there is one), **Send**, and **Stop** while it answers. **Start over** in the header
    menu, with a confirm dialog.
  - Loading: skeletons. Errors: an alert with the server's message (404 shows "This task or chat no longer exists").
- **Live state:** a small store (`pages/review/live-review-store.ts`) keyed by review key. It loads `{ epoch, version,
  entries }` from the GET and folds each SSE message with the chat store's `foldLive` (exported from `chat-store.ts`
  unchanged, together with `put`). Its state carries the fields `foldLive` reads (`loaded`, `epoch`, `version`,
  `entries`) so the function works as is. On `sync: 'epoch'` or `'gap'` it refetches the GET.
- **Links:** **Live review** in the chat top bar and in the task panel. A chat's task is its current `task_dir` (what
  the task panel already uses); the slug is that folder's basename. With a `task_dir` the link goes to the task's
  review, without one to the chat's.

## Files to Touch

**Server**

- `packages/cli/src/ui/usage/review.mjs`: **delete**.
- `packages/cli/src/ui/usage/routes.mjs`: **modify**. Remove the review routes, the reviewer, the `devReview` gate and
  the fields it adds to responses; on `start()`, delete the old `usage/reviews/` and `usage/review-cwd/` folders.
- `packages/cli/src/ui/usage/report.mjs`: **modify**. Comments only (drop "without devReview" wording).
- `packages/cli/src/ui/usage/transcript.mjs`: **modify**. Remove `requestTexts` if nothing else uses it.
- `packages/cli/src/ui/claude.mjs`: **modify**. Add `reviewArgs()`; update the comment that says `fetchArgs` is the only
  place `--allowedTools`-style restrictions are used (the review uses `--tools`).
- `packages/cli/src/ui/live-review.mjs`: **create**. Targets and keys, readable paths, the system prompt, records,
  spawning and folding one run per target, stop, start over, cost from the review JSONL, timeout.
- `packages/cli/src/ui/live-review-routes.mjs`: **create**. The four routes and the SSE event.
- `packages/cli/src/ui/projects.mjs`: **modify**. Create the live review module at hub level next to `createUsage`,
  register its routes, and kill running review processes on server stop.

**UI**

- `packages/ui/src/pages/usage/dev-review.tsx`: **delete**.
- `packages/ui/src/pages/usage/usage-page.tsx`, `packages/ui/src/pages/usage/usage-detail-page.tsx`: **modify**.
  Remove the dev review.
- `packages/ui/src/lib/types.ts`: **modify**. Remove the review types and `devReview` / `indexing` fields that only
  served it (keep `indexing` if the explorer still shows indexing progress); add the Live review types.
- `packages/ui/src/lib/api.ts`, `packages/ui/src/lib/queries.ts`: **modify**. Remove the review calls and hooks; add
  `liveReview`, `sendLiveReview`, `stopLiveReview`, `startOverLiveReview` and their hooks.
- `packages/ui/src/lib/events.ts`: **modify**. Drop `usage-review` and the review query keys; add `live-review`.
- `packages/ui/src/lib/routes.ts`, `packages/ui/src/app.tsx`: **modify**. The two routes and hash helpers.
- `packages/ui/src/pages/review/live-review-page.tsx`: **create**. The page.
- `packages/ui/src/pages/review/live-review-store.ts`: **create**. Live entries per review key.
- `packages/ui/src/pages/chat/chat-store.ts`: **modify**. Export `put` and `foldLive`.
- `packages/ui/src/pages/chat/chat-top-bar.tsx`: **modify**. The Live review link.
- `packages/ui/src/components/task-panel.tsx`: **modify**. The Live review link.

**Tests, a11y, docs**

- `packages/cli/test/ui/usage-review.test.mjs`: **delete**.
- `packages/cli/test/ui/usage-routes.test.mjs`: **modify**. Remove the review cases; add one for the old folders being
  deleted on start.
- `packages/cli/test/ui/live-review.test.mjs`: **create**. See Verification.
- `packages/cli/test/fixtures/fake-claude.mjs`: **modify** only if its chat mode can't already script a one-question
  run (a user message in, assistant text and a Read tool call out, a `result`, exit when stdin closes).
- `scripts/a11y.mjs`: **modify**. Remove the dev review scenarios; add the Live review page empty and with a stored
  conversation (a chat target, from a fixture review JSONL).
- `docs/usage.md`, `README.md`, `docs/accessibility.md`, `packages/cli/CHANGELOG.md`: **modify**. Remove the dev review
  and `SHIPLINE_DEV_REVIEW`; describe the Live review.
- `docs/plans/shipline-3-1-0-usage-explorer.md`: **modify**. Mark § F superseded by this plan.

## Behavior & Edge Cases

- **Claude Code missing or too old:** the GET works (the page shows the history); sending gives 503 and the page shows
  "Claude Code isn't available" in the composer area.
- **Busy:** Send is disabled while the target answers (`busy` from GET and SSE); a racing POST gets 409 and a toast.
- **Two tabs on the same review:** both receive the SSE entries; the second can't send while busy.
- **Stop:** kills the run; what streamed stays; a notice "Stopped" is added; `busy` becomes false.
- **Server restart mid-answer:** the run is killed with the server. Whatever Claude Code wrote to the review JSONL
  shows on reopen; the record survives.
- **Process fails** (non-zero exit without `result`, bad JSON): an error notice with the last stderr line; the record
  stays, and the next question resumes it.
- **Resume fails** because the review JSONL is gone: start a new session for that question, update the record, and add
  the notice "The earlier review conversation was not found; this is a new one."
- **Target has no sessions yet** (a task just started): the run still starts; the readable list has the task folder and
  code only, and the system prompt says no transcript exists yet.
- **Unknown target** (task folder deleted, chat removed): 404 on every route; the page shows the error alert.
  An existing record for it is left alone.
- **Model change** between questions: passed as `--model` on the resumed run and saved in the record.
- **Start over while busy:** 409; the menu item is disabled while busy.
- **Very long review conversations:** the page reads the whole review JSONL (no paging); acceptable for a developer
  tool.

## Constraints

- Node 22+ server code, no new dependencies. Hook templates (Node 18) untouched.
- The reviewer never gets write tools, MCP servers or the permission prompt tool. `buildArgs` and `FORBIDDEN_FLAGS`
  for chats don't change.
- Review runs never touch the target's chat process, its lock or its queue.
- The user's private data stays local: nothing leaves the machine except what Claude Code itself sends.

## Verification

- **Unit tests** (`live-review.test.mjs`, with `fake-claude.mjs` and fixture JSONL under a temp `CLAUDE_CONFIG_DIR`):
  - `reviewArgs`: `--session-id` first, `--resume` after, `--tools Read,Grep,Glob`, one `--add-dir` per readable
    directory, the model, no `--mcp-config` / permission prompt tool.
  - Readable paths for a task (index sessions, manifest sessions, chats with the task, subagent folders, task folder,
    checkout) and for a chat.
  - POST message: 202, SSE entries arrive, the record is written, a second POST while busy is 409, the next POST resumes.
  - Stop, the timeout (short in tests), a failing process, resume of a missing session.
  - DELETE: removes the record; 409 while busy.
  - GET: header, usage totals, entries rebuilt from the review JSONL, cost from the price table; 404 for unknown targets.
  - Review sessions never appear in the usage index.
- **Removal:** no reference to `SHIPLINE_DEV_REVIEW`, `usage/review`, `dev-review` left; the old folders are deleted on
  start.
- **a11y:** `pnpm a11y` passes with the Live review scenarios.
- **Checks:** `pnpm test`, `pnpm build:ui`, `pnpm format:check`.
- **Manual (by the user):** on a real task, open Live review from the task panel; run the three starters; ask a
  follow-up; Stop mid-answer; reload and see the conversation; Start over; open a chat without a task and review it.

## Open Questions

None. Accepted at approval (2026-12-10): the 10-minute answer timeout, and the reviewer seeing the repo's whole
project folder under `~/.claude/projects/` (other sessions of the same repo too).

## Amendment (2026-12-10): the Live review list, across every project

Requested after the first build: a **Live review** module in its own right, reached from the sidebar under Usage, that
lists every task and chat of every registered project, each opening its Live review page.

### Scope

- **In:** a sidebar item **Live review** right after **Usage**; a **Review** tab in the phone tab bar, after Usage; a
  list page at `#/review`; one list route; a back link from the review page to the list.
- **Items:** every task (open, finished and abandoned) of every registered project, plus every chat that has **no**
  task (`task_dir` and `task_dirs` empty). Chats that ran a task are not separate rows: their task's row covers them.
- **Out:** any action on the list besides opening a review (no bulk Start over, no delete).

### API

`GET /api/live-review/list` (server-wide, no repoId) → `{ items: LiveReviewListItem[] }`:

| Field | Task row | Chat row |
| --- | --- | --- |
| `kind` | `'task'` | `'chat'` |
| `repoId`, `project` | from `listRepos()` (main project id and name) | same, for the chat's project (worktree chats map to the main project) |
| `slug` / `chatId` | task slug | chat id |
| `title` | manifest task title, else the slug | chat title |
| `status` | `'running' \| 'open' \| 'finished' \| 'abandoned'`; `running` by the same rule as the review header | `'running' \| 'ended'` |
| `step` | current step id, or null | null |
| `lastActivity` | latest `at` in the task's `step_log`, else the manifest file's mtime (ISO) | the chat's `last_active` |
| `usage` | `{ tokens, costUsd }` from the usage index, or null | same, from the chat's session |
| `review` | `null` when no record exists, else `{ updated, costUsd }` (cost as on the review page) | same |

- **Sources:** tasks from `listRepos()` (`usage/index.mjs`, it already reads every task of every registered repo);
  chats from `listChats(root)` (`sessions.mjs`) for each registered project root **and** each of its worktree roots
  in the registry; usage from **one** `prepare()` per request (the same prep the usage routes use, through
  `refreshed()` with its 1.5 s cap), never one usage call per item; review records from
  `$SHIPLINE_HOME/live-review/*.json`.
- The review cost per record is computed from its review JSONL. Cache it by the file's `transcriptSignature` in
  memory so the list doesn't re-read every review file on each refetch.
- Sorted newest `lastActivity` first. No paging.

### UI

- `packages/ui/src/pages/review/live-review-list-page.tsx` (create): a project dropdown ("All projects" + each project)
  and a search box (matches title, slug or chat id, case-insensitive), both client-side and kept in the hash
  (`#/review?repo=<id>&q=<text>`). Each row: title, project, a status badge (Running / step name / Finished /
  Abandoned / Ended), the last activity time, the usage tokens and cost, and the review state ("No review yet" or
  "Reviewed <time> · $X"). The whole row links to the review page. On a phone the rows stack (same pattern as the usage
  explorer's cards, but not collapsed: every field is visible).
- Empty states: "No tasks or chats yet." when there are no items; "Nothing matches." when the filters hide all.
  Loading: skeleton rows. Error: an alert with the server message.
- **Live:** the list refetches (debounced to once per second) on the SSE events `tasks`, `chat` (start, end or result
  only, as the chat list does), `chats` if it exists, and `live-review`.
- The review page gets an **All reviews** back link to `#/review` in its header.
- `app-sidebar.tsx` and `mobile-tab-bar.tsx`: the new item, highlighted on `#/review` and on `#/review/...`
  (the review pages no longer highlight Chat / Chats).

### Files to Touch (amendment)

- `packages/cli/src/ui/live-review.mjs`: modify. The list builder and the review-cost cache.
- `packages/cli/src/ui/live-review-routes.mjs`: modify. `GET /api/live-review/list`.
- `packages/ui/src/pages/review/live-review-list-page.tsx`: create.
- `packages/ui/src/pages/review/live-review-page.tsx`: modify. The All reviews link.
- `packages/ui/src/lib/types.ts`, `api.ts`, `queries.ts`, `events.ts`, `routes.ts`: modify. List type, call, hook,
  query key, refetch wiring, `REVIEW_HASH` and the list hash helper.
- `packages/ui/src/app.tsx`: modify. The `#/review` route; nav highlighting.
- `packages/ui/src/components/app-sidebar.tsx`, `packages/ui/src/components/mobile-tab-bar.tsx`: modify. The new item.
- `packages/cli/test/ui/live-review.test.mjs`: modify. The list route: a finished task, an abandoned task, an open task,
  a chat with a task (no row), a chat without one, a worktree chat, a review record with its cost, sort order, usage
  null when not indexed.
- `scripts/a11y.mjs`: modify. The list page with items, desktop and phone.
- `docs/usage.md`, `docs/accessibility.md`, `packages/cli/CHANGELOG.md`: modify. The list.

### Verification (amendment)

Unit tests above; `pnpm a11y` with the list scenario; manual: open **Live review** in the sidebar, see tasks from
several projects, filter by project, search, open one, come back with **All reviews**, and see the review state change
after asking a question.

## Amendment 2 (2026-12-10): readable transcript for the reviewer, and the lost-task false alarm

Found in manual testing. Both approved by the user.

### A. Readable transcript

**Why:** reading raw session JSONL is slow and costly. Each line is a whole API message, so the reviewer keeps
working around long lines, and Haiku struggles.

**What:** before every question, `live-review.mjs` writes one readable transcript of the target to
`$SHIPLINE_HOME/live-review/transcripts/<key>.md`, atomically, overwriting the previous one. Its folder is added with
`--add-dir`, and the system prompt tells the reviewer to read it first and open raw files only for detail it lacks.

- **Order:** all the target's sessions merged in time order, main sessions and subagent runs alike. Subagent lines go
  inline where they happen, under a heading `### Subagent <type> (<agentId>): <description>`. Each subagent block ends
  with `### End of subagent <type>`.
- **Step markers:** a task's `step_log` entries go in as `## <time> step <id> <event>` lines. Each session's start goes
  in as `## <time> session <id> started (<cwd>)`.
- **Each entry starts** with its ISO time (seconds) and its source line in the JSONL, as `[file:line]`, so the reviewer
  can open the raw line. `file` is the session file's basename; subagent files keep their `subagents/` prefix.
- **What each entry shows:**
  - the user's text, capped at 2,000 characters;
  - Claude's text, capped at 2,000 characters;
  - thinking as `(thinking, N chars)` only;
  - each tool call as `→ <Tool> <summary>`, using `summarize()` from `transcript.mjs`, followed by its input as compact
    JSON capped at 500 characters;
  - each tool result as `← ok|ERROR <first 600 characters>`, plus `(N chars)` when trimmed;
  - task notifications as one line;
  - compaction points as `## compacted`.
- **Each request** gets a one-line `(tokens: in X, out Y, cache read Z, cache write W)` after its assistant text.
- **Cap:** the whole file is capped at 400,000 characters. Past that, the oldest entries are dropped and the file
  begins with "Earlier entries were trimmed; the raw files have everything."
- The page's "What it can read" list gains "Readable transcript".

**Files:**
- `packages/cli/src/ui/live-review.mjs`: modify (writer, `--add-dir`, system prompt, readable list).
- `packages/cli/test/ui/live-review.test.mjs`: modify. Cover:
  - order across a session and a subagent;
  - step markers;
  - caps and the trim note;
  - errors marked;
  - the add-dir;
  - the system prompt mention.

### B. Lost-task warning only on edits

**Why:** a new chat in a checkout whose branch belongs to another unfinished task gets "Task not tracked" on its very
first tool call. That call loads the workflow skill, before Claude has run `stage.mjs start`. The banner then stays
until the server restarts.

**What:**
- **The hook:** in `packages/cli/templates/shipline/bin/guard.mjs`, `warnIfLostTask` runs only when the tool is `Edit`,
  `Write` or `NotebookEdit`. It never runs for reads, Skill, Bash (including `stage.mjs`) or questions. Everything else
  stays as is: once per session (marker), the text, and Node 18 compatibility.
- **The UI:** a chat's `lost-task` banner is removed as soon as that chat's session is bound to a task, after its
  `stage.mjs start` or `resume`.
  - Remove it where the server already learns of the binding: the `tasks` change or the chat's `task_dir` update.
  - The banner's id becomes per chat, `lost-task:<chatId>`, so removing one chat's banner leaves the others.
  - Keep the banner kind `lost-task`.
- **Files:**
  - `packages/cli/templates/shipline/bin/guard.mjs`: modify.
  - `packages/cli/src/known-hashes.json`: modify. Add the new template hash, following how the file is maintained.
    Read its header comment or the script that writes it.
  - `packages/cli/src/ui/chat.mjs`: modify. Banner id per chat; remove it on binding.
  - The project banner helpers (`packages/cli/src/ui/projects.mjs`): modify only if removal by id doesn't exist yet.
  - Tests: modify the guard tests to assert that a Read or Skill call warns nothing, and that an Edit warns once. Add a
    UI test that the banner goes once the chat binds a task.
  - `packages/cli/CHANGELOG.md`: modify, one line each for A and B.

## Amendment 3 (2026-12-11): changes asked for during review sessions

Recorded as already built and requested by the user while reviewing 3.1.0. None of it changes the Live review's scope above.

- **Whole-chat usage line.** `ChatUsageLine` replaces `ResultLine` in `packages/ui/src/pages/chat/notices.tsx`. It uses the
  new `useChatUsage` query and refetches every 30 s while the chat is busy.
- **Overview project grid.** The Overview page's project cards are redesigned (`overview-page.tsx`).
- **Task notifications in the chat log.** A task-notification message shows as one line in the chat log (`chat-log.mjs`,
  `transcript.mjs`).
- **Server timeouts.** `server.keepAliveTimeout` is 65 s and `headersTimeout` 66 s in `packages/cli/src/ui/server.mjs`, for
  the intermittent "Could not reach the Shipline UI server" toast. Whether this is the cause is unconfirmed.
- **Documents tab.** All `.json` files in task folders are hidden from the files list. Only the workflow documents are
  listed: `brief.md`, `plan.md`, `wireframes.html` and `verification.md`. Other files are not listed. The not-written-yet row
  of a skipped step is hidden.
- **"Address them" on an ended chat.** `POST /api/chats/:id/pr/address` queues the message and, when the chat is not
  running, resumes it like `POST /api/chats/:id/continue` with `sendQueued: true` (same worktree 409s, same preflight; the
  shared part is `resumeChat` in `chat-routes.mjs`). A failed resume clears the queued message again. The button is enabled
  for an ended chat and reads "Resume and address" (a running chat keeps "Address them").
- **Review fixes (code review 2026-12-11).**
  1. Auto checkpoints keep the last-seen task state per main project id, not per context root, so a worktree and its main
     project reporting the same tasks give one run per step-done transition.
  2. The reviewer's `claude -p` gets `--strict-mcp-config` (and no `--mcp-config`): no MCP server loads.
  3. Each review's readable transcript is `transcripts/<key>/transcript.md`, and only that folder is passed with
     `--add-dir`. Start over removes the folder. Old flat `transcripts/<key>.md` files are deleted when the server starts.
  4. Stop and Start over act by the review's key first, so they work after the task or chat was deleted while a run or
     record exists. A key with nothing left is still a 404 for an unknown target.
  5. User messages in the usage transcript are capped with `capText`, like assistant text.
