# Shipline 4.1.0: the side panel (Overview and tabs)

**Status:** Approved (2026-12-17)
**Release:** the desktop app 4.1.0 (tag `v4.1.0`).
**Build order:** last of the five 4.1.0 plans. It is the largest, so it is built on top of the other four.
**Inspiration:** Antigravity's agent panel (screenshots of 2026-12-16 in `~/Desktop/shipline/`, 10.58–10.59). It has an
Overview card listing Review, Files, Subagents (n), Background Tasks (n) and Artifacts (n). Each item opens as its own
tab with a +, and there are Full view and panel buttons.

## Problem & Goal

Today a chat's side card (`packages/ui/src/components/task-panel.tsx`) has five fixed tabs: Task, Changes, Documents,
Preview and Agents. It shows one thing at a time. The user's complaints:

- **Hard to see what a chat did:** there's no overview with counts.
- **Background tasks are missing:** commands Claude runs in the background have no place at all.
- **You can't keep several things open:** for example, a subagent's work and a background command's output side by
  side.
- **It looks dated.**

**Goal:** one panel that opens on an **Overview** list. Every item a chat made or touched opens as a closable **tab**,
in Shipline's own style and in both themes.

**Success:**
- In a chat with subagents, a background command and documents, the Overview shows each with its count.
- Clicking items opens them as tabs.
- A running background command's output updates live.
- A subagent's tab shows its work while it runs.
- Leaving the chat and coming back restores the open tabs.
- The panel can be hidden and shown again.

## Scope

**In:**
- The Overview list.
- The tab strip.
- Per-chat remembered tabs.
- The hide toggle.
- Five new tab types: Subagent, Background task, Files tree, File, plus today's views as tabs.
- The phone sheet with drill-in.
- Auto-open as tabs.
- Server routes for background tasks and the file tree.

**Out:**
- A terminal.
- Messaging a subagent; subagent tabs are read-only.
- Stopping background tasks; they are watch only.
- Editing files.
- Searching files by name.
- Changes per chat; Changes stays repo-wide as today.
- Jumping to a line (`PanelItem.line`, ignored today, stays ignored).

## The panel

### Sizes and placement (chat page, desktop)

The panel keeps today's three sizes and placements (`packages/ui/src/lib/review-panel.ts`, `chat-page.tsx`):

- **Compact (the card):** 360px. On windows at least 1200px wide it is inline; on narrower ones it is an overlay. It
  always shows the **Overview list**.
- **Expanded:** a resizable panel, 35–75% of the width, remembered as today. It shows the **tab strip** and the selected
  tab. Opening any item from the Overview expands the panel.
- **Full:** the chat is hidden. The Full view button sits at the right of the tab strip, as today's expand/full toggle;
  Esc steps back from full to expanded to compact, as today.

**Hide toggle:**
- The existing card toggle in the chat header (`CardToggle`, `chat-top-bar.tsx`) becomes the panel button, labelled
  "Show panel" / "Hide panel".
- The shortcut is Cmd+B (Ctrl+B elsewhere) while the chat page has focus and the composer isn't focused.
- Hidden is remembered, the existing `shipline.chat.card` preference.
- While hidden, auto-open shows the existing pill ("Plan ready: view") in the chat header instead of opening the panel.

### The Overview list

The Overview list is shown in the compact card, and as the first entry ("Overview", not closable) in the expanded tab
strip, which the + button also selects. Rows, top to bottom:

| Row | Shown when | Right side | Opens |
|---|---|---|---|
| Task | The chat has a task | Current step | Task tab (today's Task view: notes, usage, Live review link, answers, step timeline) |
| Changes | Repo chat | `+12 −3` (today's diffStat) | Changes tab (today's diff view) |
| Files | Repo chat | none | Files tab (the tree, below) |
| Preview | Repo chat | Running / Stopped dot | Preview tab (today's Preview pane) |
| **Subagents** *n* (heading) | Any chat | `2 running` when any | Each subagent row opens its Subagent tab |
| **Background tasks** *n* (heading) | Repo chat | `1 running` when any | Each row opens its Background task tab |
| **Documents** *n* (heading) | The chat has a task | none | Each document row opens it (today's document view) |

- **The three headed sections** list their rows under the heading, newest first. Subagents and Background tasks show up to
  5 rows and then "Show all *n*", which expands in place. Documents shows all its rows; the plan and wireframes rows keep
  their step chip and repo path, as today's Documents list does.
- **A Subagent row** shows the type, the description, and its state (running, finished, failed, stopped) with elapsed
  time, from today's `listAgents` data.
- **A Background task row** shows the description, or else the command cut to one line, and the state (running,
  completed, failed with exit code, or "unknown" when the chat ended without a result), with elapsed time.
- **Empty sections** show the heading with 0 and no rows.
- **A plain chat** (no task) has no Task or Documents.
- **A chat without a folder** shows only Subagents.
- **Items needing attention** (an auto-opened item the user hasn't viewed yet) get a dot on their row.

### Tabs

- Clicking a row opens its tab and selects it. If that item is already open, its tab is selected instead.
- Tabs have an icon, a title cut with an ellipsis and its full text as tooltip, and a × button. Middle-click closes too.
- The strip scrolls sideways when it overflows; there's no tab limit.
- Closing the selected tab selects the one to its left, or Overview.
- **Remembered per chat:** the open tabs, their order and the selected tab are saved in localStorage under
  `shipline.panel.tabs.<repoId>.<chatId>`. Only the 30 most recently used chats are kept (an index key
  `shipline.panel.tabs.index`). Coming back to a chat restores its tabs at the panel size it had.
  - A tab whose item no longer exists stays and shows "This item is gone" with a Close button. That covers a deleted
    document, a background task from a transcript that's gone, and a file that was removed.
- **Tab types** (the panel's item union in `review-panel.ts` becomes the tab union):
  - `task`
  - `changes {path?}`
  - `files`
  - `file {path}`
  - `preview`
  - `doc {path,name}`
  - `image {src,name}` (from attachments, as today)
  - `agent {agentId}`
  - `background {taskId}`

  The tab key is the kind plus its id or path.

### Tab views

- **Task, Changes, Preview, Documents, File, Image:** today's views, moved into tabs unchanged. That includes the wide
  Task layout with the document beside it, "Ask Claude about this", the pinned approval bar and Open in editor.
- **Subagent (new):** a header with the type, description, model, state and elapsed time, then the agent's steps from
  today's `AgentSteps` (`agent-steps.tsx`) at full height instead of inside an accordion. It updates live while the agent
  runs, through the existing `agents` SSE. Read-only; there is no message box.
- **Background task (new):**
  - A header with the description and command in monospace, a copy button, the state with exit code, and start time
    and duration.
  - Below it, the output: monospace, last 256 KB, with "Earlier output not shown" above when the file is longer. It
    follows the end while you're at the bottom, and a Copy output button copies what is shown.
  - While running, the view asks for new output every second, but only while its tab is visible.
  - When the output file no longer exists: "Output no longer available (Claude keeps it in a temporary folder)".
- **Files (new):**
  - A tree of the chat's checkout, the worktree for worktree chats. It lists what git tracks plus untracked files that
    aren't ignored, with folders first and then alphabetical.
  - Folders expand lazily. Changed files get the same M/A/D marker as in Changes.
  - Clicking a file opens a **File** tab with today's file view (read-only, line numbers, and the File/Diff switch when
    it changed).

### Opening things by themselves (auto-open)

Today's rules stay and now open as tabs:

- The plan prompt opens plan.md.
- The commit prompt opens Changes.
- verification.md or wireframes.html being written or changed opens it.
- **`dev-auto` opens Preview.** The desktop smoke test relies on this.

Each auto-open adds the tab if it isn't open and selects it, and expands a compact panel. As today, if the user touched
the panel in the last 30 s, or the item was closed by the user in this chat, only the pill shows. When the panel is
hidden, only the pill shows. The live-region announcement stays.

### Phone (the paired-phone view, < 768px)

- The header's panel button opens today's right Sheet, full width, with the Overview list.
- Tapping a row opens that item full-screen in the sheet with a Back button. There is no tab strip and nothing is
  remembered.
- Auto-open on a phone only shows the pill, as before.

## Server

### Background tasks: `packages/cli/src/ui/background-tasks.mjs` (create)

Shipline doesn't track background commands today, and its stored history drops the `run_in_background` flag
(`transcript.mjs` keeps only a summary). So this module reads the chat's own Claude session file
(`<projects>/<encoded root>/<sessionId>.jsonl`, located as `transcript.mjs` does) and caches the result by file size and
mtime, like `agents.mjs`.

- **A task** is a `Bash` tool_use with `input.run_in_background: true`, or a Bash tool_result saying it was moved to the
  background. Its fields:
  - `taskId`: the background id from the tool_result text.
  - `toolUseId`, `command`, `description`.
  - `startedAt`: the tool_use timestamp.
  - `outputFile`: the path in the tool_result text.
  - `state`: running, completed, failed, killed or unknown.
  - `exitCode`, `endedAt`, `summary`.
- **The end** comes from a user line holding `<task-notification>` with the same `<task-id>`: its `<status>`, exit code
  when present, `<summary>` and timestamp. With no notification and the chat's process ended, the state is `unknown`.
- **Verify first** (the build's first step, before writing the parser):
  1. Run a real Claude Code chat that starts a background Bash command, and one that runs long enough to be moved to the
     background.
  2. Record the exact tool_result texts and `<task-notification>` fields.
  3. Save a trimmed copy as the test fixture `packages/cli/test/fixtures/sessions/background-bash.jsonl`.

  The parser follows that capture, not the examples in this plan.
- **Live:** `chat.mjs annotate()` already sees every tool_use and tool_result. When it sees a background Bash call, its
  result or a task notification, it re-reads the list for that chat and sends the SSE event `background`
  `{ chatId, tasks }` when the list changed. That follows the `agents` pattern, and it is added to the UI's reconnect
  invalidation list.
- **Output safety:** output is read only for a task that came from this chat's own session file, and only when its
  `outputFile`, symlinks resolved:
  - ends in `.output`;
  - sits in a folder named `tasks`;
  - is inside the system temp folder (`os.tmpdir()` and `/tmp`, both resolved; on macOS `/private/tmp`).

  Anything else is refused with 403 `not-a-task-output`. The path is never taken from the request.

### Routes (repo-scoped, desktop and CLI alike)

- `GET /api/chats/:id/background` returns `{ tasks: [...] }`, newest first.
- `GET /api/chats/:id/background/:taskId/output?since=<byte offset>` returns
  `{ text, size, from, truncated, missing }`:
  - The text from `max(since, size − 256 KB)` to the end.
  - `truncated` is true when earlier bytes were skipped.
  - `missing` is true when the file is gone.
  - A `since` past the end returns empty text.
- `GET /api/files/tree?dir=<repo-relative folder, empty for the root>` returns `{ entries: [{ name, kind: 'dir'|'file',
  change?: 'M'|'A'|'D'|'R'|'?' }] }`:
  - The listing is the direct children of `dir` from `git ls-files -co --exclude-standard -z` (cached per repo for 5 s).
  - Entries that `isSecretFile` (`tasks.mjs`) refuses are left out.
  - `dir` is checked like `/api/file`: relative, no `..`, and inside the checkout.
  - A repo that isn't a git checkout gives 409 `not-git`.

## Files to Touch

**UI**
- `packages/ui/src/lib/review-panel.ts`: modify. The item union becomes the tab union. Open tabs and the selected
  tab, per-chat save and restore with the 30-chat index, the hidden state, and auto-open adding tabs.
- `packages/ui/src/components/task-panel.tsx`: modify. `ChatRightCard` becomes the panel host: the compact card shows
  the Overview, and the expanded panel shows the tab strip and tab views. The old `CardTab` tabs are removed.
- `packages/ui/src/components/side-panel/overview-list.tsx`: create. The Overview rows and sections.
- `packages/ui/src/components/side-panel/tab-strip.tsx`: create. Tabs, +, close, overflow scroll, and Full view.
- `packages/ui/src/components/side-panel/agent-view.tsx`: create. The Subagent tab.
- `packages/ui/src/components/side-panel/background-view.tsx`: create. The Background task tab.
- `packages/ui/src/components/side-panel/files-tree.tsx`: create. The Files tab.
- `packages/ui/src/components/review-panel.tsx`: modify. `ReviewViewer` renders the new tab kinds and keeps today's
  viewers.
- `packages/ui/src/pages/chat/chat-page.tsx`: modify. Placement with tabs, the hide toggle and Cmd+B, auto-open as tabs,
  and the phone drill-in.
- `packages/ui/src/pages/chat/chat-top-bar.tsx`: modify. The panel button label and the pill while hidden.
- `packages/ui/src/pages/chat/agents-card.tsx`: modify. "Open in the panel" opens the agent's tab. `AgentsPane` is no
  longer used in the panel.
- `packages/ui/src/pages/chat/agent-steps.tsx`: modify. A full-height mode.
- `packages/ui/src/lib/api.ts`, `packages/ui/src/lib/queries.ts`, `packages/ui/src/lib/types.ts`: modify. Background tasks,
  output and tree calls and types.
- `packages/ui/src/lib/events.ts`: modify. The `background` SSE event and reconnect invalidation.

**Server**
- `packages/cli/src/ui/background-tasks.mjs`: create. Parse, cache and the output reader with the path rule.
- `packages/cli/src/ui/chat.mjs`: modify. Detect background calls, results and notifications in `annotate()`, and send
  `background`.
- `packages/cli/src/ui/chat-routes.mjs`: modify. The two background routes.
- `packages/cli/src/ui/tasks.mjs`: modify. The `/api/files/tree` route, reusing `isSecretFile` and the change markers.

**Tests and fixtures**
- `packages/cli/test/fixtures/sessions/background-bash.jsonl`: create, from the real capture.
- `packages/cli/test/ui/background-tasks.test.mjs`: create. Parsing (started, completed, failed with exit code,
  unknown), the output tail and `since`, missing file, and the path rule refusing an outside path or another chat's task.
- `packages/cli/test/ui/files-tree.test.mjs`: create. Root and subfolder listing, ignored and secret files left out,
  change markers, `..` refused, and not-git.
- `packages/cli/test/fixtures/fake-claude.mjs`: modify. A script that starts a background Bash and later sends its
  notification, writing the session file.
- `packages/desktop/scripts/smoke.mjs`: modify.
  - Open a chat.
  - Check the Overview shows the background task from the fake script.
  - Open it as a tab and see its output.
  - Open Files, then a file, as tabs.
  - Leave and return, and check the tabs are restored.
  - Keep the Preview auto-open check.

## Edge cases

- **Two Shipline windows on one chat:** a browser and the app on the same chat each keep their own tabs.
- **Worktree chats:** Files, Changes and Preview use the worktree's repo id, as today's views do.
- **Huge repos:** the tree lists one folder at a time, and `ls-files` is cached for 5 s. A folder with more than 2000
  entries shows the first 2000 and "*n* more not shown".
- **Large output:** at most 256 KB is sent per request. Every 1 s while visible and running, then one last read after it
  ends.
- **Old sessions** (before the chat resumed): the background list comes from that session's file too, since a resumed
  chat keeps the same session file chain.
- **A subagent started a background command:** its Bash runs inside the agent's own file, which this plan doesn't read,
  so it isn't in Background tasks. Its steps are visible in the Subagent tab. Noted under Open Questions.

## Constraints

- **No new dependencies.** There's no syntax highlighting; see Open Questions.
- **The CLI's browser UI gets the same panel**, since it shares the UI. The routes work in both.
- **Security:** the output path rule above. Files never lists or opens `isSecretFile` paths.
- **Performance:** re-parsing happens only when the session file's size or mtime changed.

## Verification

- **Automated:**
  - The new server tests.
  - `pnpm test:cli`, the UI `tsc` and `pnpm format:check`.
  - The extended desktop smoke test.
- **Manual (the user):** in the app, a real chat that:
  - uses two subagents (one in the background);
  - runs a background command (e.g. `sleep 20; echo done`);
  - writes plan.md.

  Then check the Overview counts, open each as a tab, watch the output update and finish, and check the subagent tab
  updates while it runs. Hide the panel and show it again, leave the chat and come back, and try the phone sheet.

## Open Questions

- **Syntax colors in the File view:** decided 2026-12-17, not in 4.1.0. There's no highlighter dependency.
- **Background commands started inside a subagent:** should they also be listed? That needs reading subagent files too.
  This plan leaves them out.
- **The shortcut Cmd+B:** approved with the plan.
