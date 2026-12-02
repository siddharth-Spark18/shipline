# Shipline 3.0.0 (part 2): chat redesign and the Jira ticket picker

**Status:** Approved

**Release:** part of 3.0.0, built on `release/3-0-0` on top of the standard path ([plan](shipline-3-0-0-standard-path.md)),
in the same PR (#24), with one publish. Decided 2026-12-01; it was briefly planned as 3.1.0. INTERFACE is 3, as
3.0.0 already sets it. The later plans keep their numbers: run-app 3.1.0, PR follow-up 3.2.0, tracker write-back
3.3.0.

**Reference:** the user's screenshot of a minimal agent chat (`~/Desktop/Screenshot 2026-12-01 at 12.23.06 PM.png`).
**Wireframes:** `.claude/wireframes/chat-redesign/`. Chosen on 2026-12-01, mixing three variants:
- the top bar from `variant-3.html`;
- the right card from `variant-2.html` (tabs);
- the ticket picker from `variant-3.html` (tiles).

Everything else is the same in all three. Build from these files, together with the text below. Where they differ,
the text wins.

## Problem & Goal

The chat page is dense. Every tool call is its own bordered card, so a long turn is a wall of boxes and Claude's actual
words get lost. The controls are spread between the header, the dock and the composer footer. Starting work on a ticket
also means copying its key from Jira by hand.

**Goal:**
- A calm, document-like chat:
  - Claude's text flows in a centered column;
  - your messages are bubbles;
  - tool activity collapses into quiet, expandable lines;
  - one floating composer holds the controls;
  - a toggled floating card holds the task, its changes and its documents.
- When Jira is connected, the New chat screen lists your open tickets. Picking one fills the composer.

**Success:**
- A 40-tool-call turn reads as a few lines of text and a few "Ran 6 commands, edited 3 files" lines.
- From New chat, picking PROJ-12 and pressing Send starts the task with no copying.
- The top bar shows the ticket, branch, step and PR at a glance, with one click into the editor.

## Scope

### In

**A. Transcript**

1. **Unboxed text and bubbles.**
   - Assistant text renders as Markdown in a centered column (max width as today, 760 px), with no box.
   - User messages are right-aligned rounded bubbles (muted background), with their images below.
2. **Activity lines.**
   - Consecutive tool calls, with no assistant text between them, form one **activity group**. It is shown as one
     muted line with an icon and a summary built from the tool kinds:
     - "Ran 3 commands";
     - "Edited 2 files";
     - "Read 4 files";
     - "Searched the web";
     - "Used Jira";
     - "Ran an agent".

     Kinds are joined with commas in the order they first appear: "Ran commands, searched the web". The icon is the
     first kind's.
   - Clicking the line expands it to the existing per-call rows (`ToolCall`, unchanged in content, restyled
     borderless).
   - A group with a blocked or denied call shows that badge on the line and **starts expanded**.
   - A running group shows its live activity ("Editing src/todo.js…").
   - Shell blocks run from the UI's `!` shell stay as they are, restyled.
3. **Turn duration.** A finished turn that ran tools ends with "Worked for 32s ›". It uses the turn's result
   duration, which the transcript already has. Clicking it expands every group in that turn.
4. **Working line.** It replaces the working indicator's box: one muted, shimmering line with the current activity
   and the elapsed time, either "Editing src/todo.js · 42s" or "Thinking · 42s". Interrupt moves to the composer's
   round stop button.
5. **Notices.** Compacted, hook and blocked notices become quiet inline lines with an icon, like the activity lines.
   Errors stay visibly red. The content and the actions are unchanged.
6. **Minimap rail.**
   - A thin rail of ticks on the left edge of the transcript, one per user message.
   - A highlighted mark shows the current scroll position.
   - Hovering a tick shows the message's first line; clicking scrolls to it.
   - The rail is hidden when the chat fits the screen, and on the phone.
   - Only loaded messages get ticks. "Load earlier" adds theirs.

**B. Composer and prompts**

7. **Floating composer.** A rounded card pinned to the bottom of the column, holding:
   - the text area (placeholder "Ask Claude to work on something");
   - a **+** button (attach images, as today);
   - the mode chip (the permission mode picker, as a chip);
   - the model and effort chip;
   - the context ring;
   - one round button, which is Send when idle and Stop (interrupt) while a turn runs.

   The slash menu, the queue and the attachments behave as today.
8. **Prompts attached to the composer.** A waiting question or permission request shows as a card joined to the top
   of the composer, replacing the separate decision dock. The content and the keyboard behaviour are as today.

**C. Top bar** (slim, one row)

Chosen layout: **variant 3** of the wireframes (ticket and step beside the title).

9. **Left, read as one heading:**
   - the chat title;
   - the **ticket chip** (for example PROJ-12). It's shown when the chat's task has a ticket key: the manifest's
     `task.key`, which `GET /api/tasks` now exposes as `Task.key` (see Surface Area). It links to `<site>/browse/<key>`
     when the Jira site URL is known from the ticket fetch (see 15); otherwise it's plain text;
   - the **step chip**, "Plan · 3/9", from the task. Clicking it opens the right card;
   - a muted "Ended" when the chat has ended;
   - the project link, as today.

   With no task, the ticket and step chips aren't shown.
10. **Right, in order:**
    - **Branch.** The repo's current git branch, with the full name in its tooltip. It comes from the new `branch`
      field of `GET /api/tasks`, read from HEAD by the existing helper in `repo.mjs`.
    - **PR link** ("PR #12"), when the current branch has one (see 16).
    - **Open in editor.** An icon button with the chosen editor's URL scheme (see 17). It's hidden on a paired phone.
    - **… menu:** End chat, notification settings.
    - **Right-card toggle.**
    - **Sidebar toggle.**

    On the phone, the ticket chip, branch and PR hide, the step chip stays, and the rest goes into the … menu.

**D. Right card**

11. **Floating card.** A rounded card at the top right, over the transcript's right margin. It's toggled by the top-bar
    icon, and the toggle state is remembered per browser in localStorage, as the panel is today.
    - **Layout:** variant 2 of the wireframes.
      - The header shows the ticket key (or "Task"), a close button, and a pill that is always visible:
        "<branch> · +N −M".
      - Below it are three **tabs**: Task | Changes | Documents. One pane shows at a time, and the last tab used is
        remembered per browser.
      - The step chip opens the card on Task, and the header pill opens it on Changes.
      - With no task on the chat, only the Changes tab shows.

    The tabs are:
    - **Task:** the nine steps, the recorded answers, and the "waiting/needs you" state, from today's task panel.
    - **Changes:** "<branch> · +N −M". Clicking it opens today's changes and diff view in the card. The counts come
      from the new `diffStat` field of `GET /api/tasks`:
      - with a task, they're lines added and removed from the task's `base_commit` (in its manifest) to the working
        tree, commits and uncommitted changes together (`git diff --numstat <base_commit>` plus untracked files, as
        the changes list already counts them), so they stay right after Claude commits;
      - without a task, or when `base_commit` is missing or not in the repo, they're the existing uncommitted changes
        against HEAD.

      The file list in the diff view is unchanged (uncommitted changes).
    - **Documents:** `brief.md`, `plan.md`, `verification.md` and `wireframes.html`, opening in today's file viewer.

    3.1.0's run-app section goes in this card later.
12. **Narrow windows.** When the window is too narrow for the card beside the column (under 1200 px), the card
    overlays the transcript and closes on Esc or an outside click. On the phone it opens as a full-screen sheet.

**E. New chat: the Jira ticket picker**

13. **Placement.** The list sits on the New chat screen, **above** the composer: "Your Jira tickets", a search box
    (filtering by key or title) and a Refresh button showing the list's age ("updated 4 min ago"). The existing
    "resume a task" list stays under the composer.
14. **Tiles** (variant 3 of the wireframes):
    - Each ticket is a tile in a **two-column grid** on desktop, and one column on the phone. A tile shows the key,
      the title (up to two lines), a status chip in the corner, a priority icon, and "updated 2d ago".
    - The grid shows up to 8 tiles, then scrolls within the section, so the composer stays in view.
    - Loading shows skeleton tiles.
    - Picking a tile fills the composer with "Work on PROJ-12: <title>" and marks the tile as selected. It doesn't
      send; you can add to it.
15. **Fetching** (UI server):
    - **Detection.**
      - The server learns your MCP servers from a Claude `system/init` event. It uses the most recent chat's init in
        any repo when there is one (already kept per chat).
      - Otherwise it runs a **probe**: `claude -p` with `--output-format stream-json`, in the repo. It reads the
        `system/init` event and kills the process before any model turn, so no tokens are used.
      - A new `jiraServer(mcpServers)` in `stream.mjs` returns `{ name, status }` (or `null` when there's no list
        yet), with the same matching as today's `jiraStatus()`: the first connected server whose name matches
        `atlassian` or `jira`, otherwise the first match. Its status is `connected`, `needs-auth`, `failed` or
        `missing`. `jiraStatus()` becomes a wrapper around it.
    - **The fetch.** Run only when the status is `connected`. It's `claude -p` in the repo, with:
      - `--model haiku`;
      - `--output-format json`;
      - `--no-session-persistence`;
      - `--allowedTools` listing **all three** read-only search tools for the matched server:
        `mcp__<name>__searchJiraIssuesUsingJql`, `mcp__<name>__getAccessibleAtlassianResources` and
        `mcp__<name>__jira_search`. `<name>` is the server name from `jiraServer()`, with every character other than
        a letter, digit, `_` or `-` replaced by `_`, as Claude Code names MCP tools. The first two are the Atlassian
        MCP's tools and the last is the common self-hosted server's. A name the server doesn't have is simply never
        used, so there's no guessing which kind the server is.

      Its prompt asks for JQL `assignee = currentUser() AND statusCategory != Done [AND project = <jira_project>]
      ORDER BY updated DESC`, at most 50 results. It wants one JSON object back:
      `{ site, tickets: [{ key, title, status, statusCategory, priority, updated, url }] }`.
    - **Parsing is strict.**
      - The server reads the `-p` JSON envelope. If `is_error` is true, or `result` isn't a string, the state is
        `error`.
      - Otherwise it takes `result`, trims it, and strips one surrounding code fence (```` ```json ```` or
        ```` ``` ````) if present. Then it runs `JSON.parse` on it and validates the shape.
      - Prose around the JSON, partial JSON, or a wrong shape is `error`.
      - Unknown fields are dropped, and a ticket without a string `key` and `title` is skipped.
    - **The project filter.** `jira_project` is read from the repo's `.shipline/config.yml` at request time (the same
      reader Setup uses). It picks the cache key and the JQL.
    - **This is the one documented exception** to "the UI never passes `--allowedTools`". It applies to this
      Shipline-internal run only, never to chats. The Shipline permission relay isn't attached to it, so any other
      tool call is refused.
    - **Cache.** `$SHIPLINE_HOME/jira-tickets.json`, keyed by project filter (`all` or the project key), holding
      `{ fetchedAt, site, tickets }`. It's shared by every repo with the same filter, and is fresh for 15 minutes.
      - Opening New chat shows the cached list straight away. If the list is stale or missing, a fetch starts in the
        background.
      - Refresh always fetches.
      - Only one fetch runs per key; a second request joins it.
      - The result arrives as the SSE event `tickets`.
      - The fetch times out at 60 s.
    - **States shown:**
      - **loading:** skeleton rows, or the cached list with a spinner on Refresh;
      - **missing:** "Connect Jira in Claude Code to pick tickets here", with a link to the docs;
      - **needs-auth:** "Jira needs you to sign in again: run /mcp in Claude Code";
      - **error** (timeout, non-zero exit, unreadable result): "Couldn't load your tickets", with Retry;
      - **empty:** "No open tickets assigned to you" (plus "in PROJ" when filtered).

      The composer always stays usable.
16. **PR for the branch.** The UI server runs `gh pr view --json number,url,state` for the repo's current branch,
    cached for 2 minutes per repo and branch, with a 10 s timeout. It returns nothing when `gh` is missing, signed out,
    or finds no PR. This is a read-only helper; 3.2.0's watcher replaces or reuses it.
17. **Editor preference.** Setup › Appearance gains "Open in", with the options VS Code (the default), Cursor,
    Windsurf and VS Code Insiders. It's stored in `ui-preferences.json` as `editor`. The top-bar button opens
    `<scheme>://file/<repo root>`.
18. **`jira_project` in `config.yml`.**
    - It's an optional, committed key, for example `jira_project: PROJ`. When it's set, the list shows only that
      project.
    - It's editable in Setup (the other-fields section) and validated as a Jira key (`^[A-Z][A-Z0-9_]+$`).
    - The template ships it commented out.

**F. Phone.** The same transcript, activity lines and composer, adapted:
- there is no minimap;
- the right card is a full-screen sheet;
- the top bar is reduced as in 10;
- the ticket picker sits above the composer, as on desktop.

**G. Docs and release.**
- Usage: the new chat layout, the ticket picker, `jira_project`, and the editor preference.
- Configuration: `jira_project`.
- The CHANGELOG: folded into the existing 3.0.0 entry, plus the README's UI paragraph.
- The later plans keep their numbers (done with this plan). The run-app plan (3.1.0) notes that its section goes in
  the right card, and the PR follow-up plan (3.2.0) notes that it reuses `pr.mjs`.

### Out

- Voice input (mic), the share button, and the reference's "Outputs" and "Sources" sections.
- GitHub issues in the picker (Jira only in this release).
- Writing anything to Jira (that's 3.3.0), and picking a ticket from inside an existing chat.
- Changing what tool rows contain, the permission or question card content, the slash menu or the queue.
- A Jira API token or any tracker credential stored by Shipline.
- Changes to the Overview, Health or Setup pages, apart from the two new fields.

## Surface Area

- **UI** (`packages/ui`): the chat page, the transcript, the composer, the prompts, the notices, the working line,
  the task panel turned into the right card, the new-chat screen, Setup's Appearance and other-fields sections, and
  the phone layout.
- **UI server** (`packages/cli/src/ui`):
  - a ticket module (probe, fetch, cache and routes);
  - a PR helper;
  - an `editor` preference;
  - mounting the routes.
- **Config:** the optional `jira_project` key in `config.yml` and its schema. Hooks ignore it, so INTERFACE stays 3.
  The template change updates `known-hashes.json`.
- **New API** (per repo, under `/api/repos/<id>/`):
  - `GET /tickets`: `{ status: 'connected'|'needs-auth'|'missing'|'failed'|'unknown', project: string|null, site:
    string|null, fetchedAt: ISO|null, refreshing: boolean, error: string|null, tickets: Ticket[] }`. It starts a
    background fetch when the list is stale.
  - `POST /tickets/refresh`: starts a fetch and returns the same shape, with `refreshing: true`.
  - `GET /pr`: `{ number, url, state } | null`.
  - SSE event `tickets`: `{ repoId, ...same shape }` when a fetch ends.
  - `Ticket` is `{ key, title, status, statusCategory: 'todo'|'in-progress'|'done'|null, priority: string|null,
    updated: ISO|null, url: string|null }`.
- **Changed API:** `GET /api/tasks` (per repo) gains three fields:
  - `branch: string|null`, the current branch from HEAD;
  - `diffStat: { additions, deletions } | null` on the response itself: the uncommitted totals against HEAD;
  - on each open `Task`, `key: string|null` (from `task.key`) and `diffStat: { additions, deletions } | null`
    (from its `base_commit` to the working tree; `null` when `base_commit` is missing or unknown).

  The same shape is used by the SSE `tasks` event and by the chat's task list in `tasks.mjs` (`chatTasks`), so
  there's no new parameter. The card uses the chat's task `diffStat` and falls back to the response's. The existing
  fields are unchanged. The per-task numstat is cached with the existing fingerprint TTL, so SSE refreshes don't rerun
  git for every task.
- **Preferences:** `GET`/`POST /api/preferences` accept `editor`, one of `vscode`, `cursor`, `windsurf` or
  `vscode-insiders`.

## Files to Touch

Paths are relative to the repo root.

### UI server

- `packages/cli/src/ui/tickets.mjs`: **create.**
  - the probe;
  - the fetch (args, prompt, parsing and validation);
  - the cache file;
  - single-flight per key;
  - the 60 s timeout;
  - the routes `GET /tickets` and `POST /tickets/refresh`;
  - SSE publishing.
- `packages/cli/src/ui/pr.mjs`: **create.** `gh pr view` for the current branch, cached for 2 min, with a 10 s timeout,
  and the `GET /pr` route.
- `packages/cli/src/ui/claude.mjs`: **modify.**
  - Export a `fetchArgs()` builder for the internal ticket run.
  - Document the `--allowedTools` exception next to `FORBIDDEN_FLAGS`; the chat path still asserts that it's
    forbidden.
- `packages/cli/src/ui/stream.mjs`: **modify.**
  - Export a helper that pulls `mcp_servers` from a `system/init` line, for the probe.
  - Add `jiraServer()`, returning `{ name, status }`.
  - Make `jiraStatus()` a wrapper around it.
- `packages/cli/src/ui/tasks.mjs`: **modify.** `Task.key`; the response's `branch` (via `repo.mjs`) and `diffStat`
  (`git diff --numstat` from `base_commit`, falling back to the uncommitted totals).
- `packages/cli/src/ui/chat.mjs`: **modify.** Expose the most recent chat's `mcpServers` across chats, for detection.
- `packages/cli/src/ui/projects.mjs`: **modify.** Mount the ticket and PR routes per repo.
- `packages/cli/src/ui/preferences.mjs`: **modify.** The `editor` key, with validation and a default.
- `packages/cli/src/setup-schema.mjs`: **modify.** `jira_project` as an optional top-level key, with validation.
- `packages/cli/templates/shipline/config.yml`: **modify.** A commented `# jira_project: PROJ`, with a one-line
  explanation.

### UI

- `packages/ui/src/pages/chat/chat-page.tsx`: **modify.**
  - the layout: column, floating composer, floating right card;
  - the new slim top bar;
  - the new-chat screen with the picker above the composer.
- `packages/ui/src/pages/chat/chat-top-bar.tsx`: **create.** Title, ticket chip, branch, step, PR link, editor
  button, … menu and the toggles, plus its phone variant.
- `packages/ui/src/pages/chat/message-list.tsx`: **modify.** Unboxed text, user bubbles, activity groups, the turn
  duration, the minimap anchors, and the working line.
- `packages/ui/src/pages/chat/timeline.ts`: **modify.**
  - Group consecutive tool items into `activity` items, with kinds, a summary, and a blocked/denied flag.
  - Record turn durations from the results.
  - **One exported `TOOL_KINDS` map** from tool name to kind:
    - Bash → command;
    - Edit, Write, NotebookEdit → edit;
    - Read, Glob, Grep → read;
    - WebSearch, WebFetch → web;
    - Agent, Task → agent;
    - `mcp__*` → that server's name ("Used Jira");
    - anything else → "Used <tool>".
  - The minimap's anchors are the user items' existing ids from `buildItems`, and their first line is the item's
    text.
- `packages/ui/src/pages/chat/activity-group.tsx`: **create.** The collapsed line and its expanded list of
  `ToolCall` rows.
- `packages/ui/src/pages/chat/tool-call.tsx`: **modify.** A borderless style inside groups; the content is
  unchanged.
- `packages/ui/src/pages/chat/minimap.tsx`: **create.** The tick rail, with the scroll mark, hover preview and
  click-to-scroll.
- `packages/ui/src/pages/chat/working-indicator.tsx`: **modify.** It becomes the quiet line; the interrupt button
  is removed (it moves to the composer).
- `packages/ui/src/pages/chat/composer.tsx`: **modify.** The floating card, the + button, the chips row, and the
  round Send/Stop button.
- `packages/ui/src/pages/chat/chat-controls.tsx`: **modify.** The mode and model/effort pickers as chips for the
  composer.
- `packages/ui/src/pages/chat/decision-dock.tsx`: **modify.** It renders attached to the composer's top edge.
- `packages/ui/src/pages/chat/notices.tsx`: **modify.** Quiet inline lines; errors stay red.
- `packages/ui/src/pages/chat/shell-block.tsx`: **modify.** Restyled to match; the behaviour is unchanged.
- `packages/ui/src/pages/chat/ticket-picker.tsx`: **create.** The list, search, Refresh with its age, the five
  states, and filling the composer.
- `packages/ui/src/components/task-panel.tsx`: **modify.** It becomes the floating right card, with the Task,
  Changes and Documents sections, overlay mode under 1200 px, and the phone sheet.
- `packages/ui/src/components/changes-view.tsx`: **modify.** The "<branch> · +N −M" summary row, and opening the
  view inside the card.
- `packages/ui/src/pages/setup/appearance-card.tsx`: **modify.** The "Open in" editor picker.
- `packages/ui/src/pages/setup/other-fields.tsx`: **modify.** The `jira_project` field.
- `packages/ui/src/pages/setup/config-edits.ts`: **modify.** Read and write `jira_project`.
- `packages/ui/src/lib/api.ts`, `lib/queries.ts`, `lib/types.ts`, `lib/events.ts`: **modify.** The ticket and PR
  endpoints, types and queries; the `tickets` SSE event; the `editor` preference.

### Tests

- `packages/cli/test/ui/tickets.test.mjs`: **create.** Covers:
  - the probe states (connected, needs-auth, missing, failed);
  - the fetch args (`--allowedTools` limited to the server's search tools, haiku, no session persistence);
  - JSON validation (bad shape → error);
  - the cache freshness and Refresh;
  - single-flight;
  - the timeout;
  - the `jira_project` filter in the prompt;
  - the SSE event.

  It uses `fake-claude.mjs`.
- `packages/cli/test/ui/pr.test.mjs`: **create.** A PR found, no PR, `gh` missing, the cache, the timeout.
- `packages/cli/test/fixtures/fake-claude.mjs`: **modify.** A probe mode (an init with chosen `mcp_servers`) and a
  ticket-fetch mode (a canned JSON result, garbage, or a hang).
- `packages/cli/test/ui/preferences.test.mjs`: **modify.** The `editor` key.
- `packages/cli/test/ui/setup.test.mjs`: **modify.** `jira_project` validation and round-trip.
- `packages/cli/test/ui/chat.test.mjs`: **modify.** Chats still never get `--allowedTools`.
- `packages/cli/test/ui/stream.test.mjs`: **modify.** `jiraServer()` (name and status, several matches, none), and
  `jiraStatus()` unchanged.
- `packages/cli/test/ui/tasks.test.mjs`: **modify.**
  - `Task.key`;
  - `branch`;
  - `diffStat` from `base_commit`, including after a commit;
  - the fallback to HEAD when there's no task, or when `base_commit` is missing or unknown.
- `packages/ui/src/lib/types.ts` (listed below): `Task.key`, and the response's `branch` and `diffStat`.

### Release and docs

- `packages/cli/src/known-hashes.json`, `packages/cli/CHANGELOG.md`: **modify.** The version stays 3.0.0, and the
  CHANGELOG lines are added to the 3.0.0 entry. Regenerate the hashes with `node scripts/hash-templates.mjs`, run from `packages/cli`, after the template
  change.
- `docs/usage.md`, `docs/configuration.md`, `README.md`: **modify.**
- `docs/plans/shipline-3-1-0-verify-run-app.md`, `shipline-3-2-0-pr-followup.md`: **modify** (done with this plan). These are
  notes only: run-app goes in the right card, and the PR follow-up reuses `pr.mjs`.

## Behavior & Edge Cases

- **A turn with no text, only tools:** one activity group, then "Worked for Ns".
- **A group still running when the chat reloads:** shown expanded-off with the live activity; the duration appears
  when the result arrives.
- **Collapsed groups and screen readers:** the line is a button with `aria-expanded`. A finished assistant message is
  still announced once, as today.
- **The minimap with "Load earlier":** the new ticks are inserted and the scroll mark keeps its place.
- **Right card and window resize:** the card switches between floating beside the column and overlaying at 1200 px,
  without losing its section state.
- **No task on the chat:** the card shows only Changes (when the branch has changes) and the line "No Shipline task
  in this chat". The top bar shows no ticket or step.
- **Ticket fetch:**
  - **Several Jira MCP servers:** the first connected one is used, as `jiraStatus` already picks it.
  - **The fetch returns tickets but no site:** the chips stay plain text, and the rows use each ticket's `url` when it
    is present.
  - **`jira_project` changes:** a different cache key, so the list refetches.
  - **The UI server stops mid-fetch:** the child is killed with the server, as chats are, and nothing is written.
  - **Claude isn't installed or is too old:** the state is `failed`, with the existing "Claude not found" wording.
  - **The probe in a repo the workspace doesn't trust:** the probe may hang on the trust prompt. It's killed at 15 s
    and reported as `failed`, with "Open this folder in Claude Code once to trust it".
- **PR link:** a detached HEAD, or the default branch, gives no lookup and no link.
- **Editor link on Windows:** `vscode://file/C:/path`, with forward slashes.
- **A paired phone:** there's no editor button. Ticket fetches run on the computer as usual.

## Constraints

- **No new dependencies.** The UI server stays Node 20+ and the hooks stay Node 18-compatible (untouched apart from
  the config template).
- **Security:**
  - `--allowedTools` only on the internal fetch, and only with Jira read/search tool names; the chat args are still
    checked against `FORBIDDEN_FLAGS`.
  - No tracker credential is stored.
  - The cache file is written 0600 in `$SHIPLINE_HOME`.
  - Ticket text is shown as text, never as Markdown or HTML.
  - The fetched JSON is validated, and only the known fields are kept.
- **Cost:** a fetch is one haiku run, at most once per 15 minutes per filter unless Refresh is pressed. The probe uses
  no model turn.
- **Performance:**
  - Grouping is computed in `buildItems` (memoised as today).
  - The minimap reads message offsets on scroll with `requestAnimationFrame`.
  - The UI bundle may grow by at most 15 KB gzipped (it's 288.5 KB after the standard-path part of 3.0.0).
- **Both themes and every palette** must look right.

## Verification

- **Test suite:** the new and updated tests above; `npm test`, the UI typecheck, `format:check` and the UI build
  green; CI, including Windows and the Node 18 hooks.
- **Manual (desktop):**
  1. In a long existing chat, check that:
     - text is unboxed and messages are bubbles;
     - runs of tool calls are single lines that expand;
     - a denied call's group starts expanded;
     - "Worked for Ns" shows after finished turns;
     - the minimap jumps to messages.
  2. Start a turn and check the working line ("Editing … · Ns"), that Stop interrupts, and that a permission prompt
     appears attached to the composer.
  3. Check the top bar: the ticket chip opens Jira, the branch and step are correct, PR #n opens the PR, and Open in
     VS Code opens the repo.
  4. Toggle the right card: Task, Changes (+N −M opens the diff) and Documents. Narrow the window under 1200 px and
     check that it overlays.
  5. **New chat with the Atlassian MCP connected:**
     - the list loads (skeleton, then rows), and search filters it;
     - picking a row fills the composer;
     - Refresh shows the age;
     - setting `jira_project` narrows the list.
  6. **New chat without Jira:** "Connect Jira…". With the auth expired: "run /mcp". With the network cut: "Couldn't
     load your tickets" and Retry.
  7. Check light and dark mode, and two palettes.
- **Manual (phone, paired):** the same transcript and composer, the card as a sheet, the reduced top bar, the picker
  above the composer, and no editor button.

## Open Questions

- **Decided while drafting, for review:**
  - the activity kinds and their wording;
  - the 1200 px breakpoint;
  - the probe-then-fetch detection;
  - the exact allowed tool names;
  - the 60 s fetch and 15 s probe timeouts;
  - the cache file name and keying;
  - the editor list;
  - the `jira_project` validation pattern;
  - the 15 KB bundle budget.
- **The Atlassian MCP's tool names** (`searchJiraIssuesUsingJql`, `getAccessibleAtlassianResources`) must be
  confirmed against the live server at build time; the self-hosted `jira_search` name too.
- **Whether `--no-session-persistence` exists** in the minimum Claude version (2.1.318). If it doesn't, the fetch
  sessions show in `claude --resume`, which is acceptable but should be noted in the docs.
