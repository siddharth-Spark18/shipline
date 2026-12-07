# Task panel redesign, dev preview and PR link (3.0.0)

**Status:** Approved
**Release:** 3.0.0, branch `release/3-0-0` (PR #24)
**Design:** Variant 1 in `.claude/wireframes/task-panel-redesign/` (`variant-1.html`; `compare.html` shows it in the app screen)

## Problem & Goal

The chat's right-side task panel repeats what the chat header already shows (title, ticket, branch, three times over),
uses two different header layouts (compact card vs expanded panel), breaks its own timeline at the current step, and
renders documents with an article-sized title and checklists that show a bullet plus a faded checkbox. It uses space
poorly when wide and has almost no motion. Developers also can't see the app they're building from Shipline, and the
pull request is easy to miss: only a chip in the desktop chat header, which appears up to 2 minutes late.

Goal:
- **Panel:** one consistent, compact panel (Variant 1) with no repeated task identity, a continuous step rail, a
  two-column wide mode and quick, subtle animations.
- **Preview tab:** Shipline runs the repo's dev command per chat and shows its URL, with an optional embedded live
  preview.
- **PR link:** it shows in the step list and appears right after Claude opens the PR.

Success:
- The panel never shows the task title, ticket or branch.
- Compact, expanded and phone use the same header.
- The rail is unbroken.
- A developer can press Start, open the dev app and see it embedded.
- Claude is told the dev URL at Verify.
- The PR link appears in the step list within seconds of `gh pr create`.
- `pnpm a11y` stays at 0 violations, with reflow at 320px.

## Scope

**In**

1. **Panel header (all sizes, phone sheet too):**
   - one row: tabs on the left (Task, Changes, Documents, Preview) with a sliding underline; an expand button and close
     on the right. On the compact card the expand button opens the expanded panel; on the expanded panel it toggles
     full width (as today); on the phone sheet it is hidden;
   - no title, ticket key, branch chip or diff counts;
   - Changes and Preview are always shown; Task and Documents only when the chat has a task, as today.
2. **Back row:** shown only when an item (document, file or diff) is open. It's a slim second row under the tabs with Back,
   the item's name or repo path (as `itemTitle` gives today), the existing pill ("Plan: view") and the item's actions.
   Lists never show Back.
3. **Task tab:**
   - It drops `ChatTaskRow` (the collapsible row) and `TaskHeading`.
   - It opens on the approvals summary ("Plan approved by you", "Commit approved", as `Answers` today), then the
     timeline.
   - Owner and abandoned notes (`TaskNotes`) and the 2.x legacy view stay, above the approvals.
4. **Timeline:**
   - A continuous 2px rail at a fixed x.
   - Done, skipped and pending steps are one tight line each: the name plus a short status or skip reason, with the
     checks row under Test as today.
   - The current step's dot sits on the rail. Its details (document link with "written n min ago", checks, "Needs you")
     sit in a tinted block with a 2px left bar, indented beside the rail, with no border box and no negative margin.
   - The Commit & PR step (done) and PR follow-up show "PR #n · Open ↗" with its state (open, merged, closed) when a PR
     is known.
5. **Wide mode:** when the expanded panel is at least 720px wide, the Task tab shows the timeline (300px) on the left and a
   document on the right, split by a divider.
   - The document is the current step's own: brief at Understand, plan at Plan, verification at Verify.
   - Otherwise it's the plan; before a plan exists, the brief; with no document at all, one column.
   - The right column is the same viewer as the review panel's document view (read-only, quote to composer works).
   - Under 720px: one column.
6. **Documents tab:** one row per document with an icon, the name, a step chip and "updated n min ago".
   - Step chips: Understand for `brief.md`, Plan for the plan and wireframes, Verify for `verification.md`.
   - Plan and wireframes show their repo path (`docs/plans/<task>.md`) as a second line.
   - The step and time come from data the UI already has (file name, `mtime`, `repoPath`).
7. **Document view:**
   - Compact type scale: title ~20px, h2 ~16px, h3 14px semibold, body 14px.
   - Task-list items render a tick or an empty box at full contrast, with no list bullet.
   - Applies wherever `markdown.tsx` renders in the panel.
8. **Approval bar:** same buttons, keys, placement and behaviour. It's restyled to match the panel (spacing, colours) and
   eases in.
9. **Animations:** all off under `prefers-reduced-motion`. Durations are 150–200ms with ease-out and no bounce.
   - Step progress: the dot fills and the rail segment grows to the next step (180ms); the new current block eases in
     (opacity + 4px, 180ms).
   - Tabs: the underline slides (160ms), with a 120ms cross-fade of the content.
   - Opening an item slides it in from the right over the list (200ms); Back slides it out (160ms).
   - Current-step dot: a primary-colour heartbeat while Claude is working (the chat is busy).
   - It becomes an amber pulse while Claude waits for an answer (`waiting`), replacing the heartbeat.
   - The dot is still when idle.
10. **Preview tab (dev server):**
    - **Config:** a new `commands.dev` in `.shipline/config.yml`, shown as a "Dev server" field in Setup's Commands card.
      `shipline init` fills it from `package.json` (`npm run dev`, else `npm run start`, using the detected package
      manager). `stage.mjs check` never runs it.
    - **Start:** nothing starts on its own.
      - Start runs the command in the chat's own checkout or worktree.
      - It gets a free port in `PORT`, and the first `http(s)://localhost|127.0.0.1|0.0.0.0|[::1]:<port>` URL in the
        output becomes the dev URL, with ANSI codes stripped and `0.0.0.0` shown as `localhost`.
      - If no URL appears within 60s it keeps running in a "no URL found" state with the logs.
    - **One server per chat.** Start while running is refused, so the button is hidden.
    - **Stop when:** the developer presses Stop; the chat is stopped, ended or deleted; its worktree is removed; or
      `shipline ui` shuts down. Claude finishing a turn does not stop it.
    - **States:** no dev command (empty state with "Open Setup"), stopped (Start), starting (spinner + log tail), running
      (URL, Open ↗, Stop, "Show preview" switch, collapsible logs), no URL found (logs, Stop), and crashed ("Exited with
      code n", last lines, Restart).
    - **Embed:** off by default. "Show preview" embeds the URL in an iframe with a reload button.
      - Once the URL is found, the server makes one `GET` request to it (5s timeout) and reads the headers.
      - `embeddable` is false when the response has any `X-Frame-Options` header, or a `Content-Security-Policy` whose
        `frame-ancestors` directive is anything other than exactly `*`. There's no origin matching.
      - If the request fails (error or timeout), `embeddable` is true, and the iframe shows the browser's own error.
      - When `embeddable` is false, the embed area says "This app doesn't allow being shown inside Shipline" with
        Open ↗.
      - Shipline never proxies the app or strips its headers.
    - **Logs:** kept in memory only, the last 500 lines or 256 KB per chat, and shown in the tab.
    - **Phone:** status, URL, logs, Start and Stop; no embed. A note says localhost opens only on the computer running
      Shipline.
    - **Claude:** while a dev server is running for the session's checkout, `stage.mjs` prints "Dev app running at <url>
      (started from Shipline); check the UI there" in the Verify step's description. Nothing is printed when none runs.
11. **PR link refresh:** when a Bash tool call that runs `gh pr create` finishes in the chat, the UI refetches the PR at
    once, instead of waiting for the 2-minute refresh.

**Out**

- The Changes tab content and the diff view, apart from the shared header and Back row.
- The chat header, which keeps its PR chip as is. The phone header stays without a PR chip.
- Opening the dev app from the phone (proxying through Tailscale): a later feature.
- Auto-starting the dev server, proxying it, or changing its headers.
- Posting chat messages about the dev server or the PR.
- Other server/API work beyond the dev server routes and events below.

## Surface area

- **UI client** (`packages/ui`): the panel, timeline, Documents tab, document view, approval bar, the Preview tab, the
  Setup field, the PR refetch.
- **UI server** (`packages/cli/src/ui`): a new dev-server module, its routes and SSE events, and stop hooks in the chat,
  worktree and shutdown paths.
- **Hooks** (vendored, Node 18): `stage.mjs` prints the dev URL at Verify. Known hashes are regenerated, with exactly
  one 3.0.0 hash per path.
- **Config:** `commands.dev` (string, optional), with validation in `setup-schema.mjs`, a template comment and init
  detection.
- **Dev server state file** (for `stage.mjs`): `path.join(storeDir(root), 'ui', 'dev-servers.json')`.
  - `storeDir` is the existing helper in `lib.mjs`, which the UI server already uses (e.g. `stateDir`). It resolves to
    the repo's shared store from the main checkout and from its worktrees alike.
  - The file is a map from checkout root to `{ url, pid, chat, started }`.
  - The key is `realpathSync.native` of the chat's checkout or worktree root. Both the writer and `stage.mjs` apply
    realpath, so macOS `/var` vs `/private/var` can't miss.
  - `pid` is the process-group leader that `shell.mjs` spawned. `started` is an ISO 8601 time.
  - The UI server adds the entry when the URL is found and removes it on stop or exit.
  - Every update reads the file, changes one entry and writes it atomically (a temp file in the same folder, then
    rename). A missing or unreadable file counts as `{}`.
  - `stage.mjs` reads the entry for its own root and prints it only when `pid` is still alive (`process.kill(pid, 0)`),
    so an entry left by a crashed UI is ignored.
- **API (new):**
  - `GET /api/chats/:id/dev` returns
    `{ command, state: 'none'|'stopped'|'starting'|'running'|'no-url'|'crashed', url, embeddable, exitCode, startedAt, log: string[] }`.
  - `POST /api/chats/:id/dev` starts the server; it's refused with 409 when one is running, and with 400 `no-dev-command`
    when none is configured.
  - `DELETE /api/chats/:id/dev` stops it.
  - SSE on the chat's event stream: `{ kind: 'dev', state, url, embeddable, exitCode }` on every state change, and
    `{ kind: 'dev-log', lines }`, batched every ~250ms.
- **API (existing):** `GET /api/pr` is unchanged. The client invalidates its query.

## Files to touch

**UI client**

- `packages/ui/src/components/task-panel.tsx` (modify):
  - `ChatRightCard` gets the single header row (tabs + full-width + close) in every size and the Back row only when an
    item is open;
  - remove `ChatTaskRow` and `TaskHeading`;
  - the Task tab shows `TaskNotes`, `Answers` and the new timeline;
  - `StepTimeline` gets the rail, the tinted current block, the PR row on Commit & PR / PR follow-up, and the dot
    states;
  - the wide two-column layout (≥720px, measured with a ResizeObserver);
  - the `DocumentsPane` rows with step chip, time and repo path;
  - a `Preview` tab;
  - `CardTab` gains `'preview'`.
- `packages/ui/src/components/preview-pane.tsx` (create): the Preview tab. It covers every state above, the iframe embed
  with reload and the blocked message, logs (collapsible, `aria-live` off, monospace, auto-scroll unless scrolled up)
  and the phone variant without embed.
- `packages/ui/src/components/stage-dots.tsx` (modify): `StepDot` gets the `working` heartbeat and `waiting` pulse
  states (CSS keyframes, reduced-motion off) and the fill transition.
- `packages/ui/src/components/review-panel.tsx` (modify): `ReviewViewer` / `DocBody` are usable as the wide mode's right
  column, and the item slide-in and out animation.
- `packages/ui/src/components/markdown.tsx` (modify): the compact type scale for the panel; task-list items with no
  bullet and a full-contrast tick or empty box.
- `packages/ui/src/components/approval-bar.tsx` (modify): restyle and an ease-in entrance; no behaviour change.
- `packages/ui/src/index.css` (modify): the heartbeat and pulse keyframes and the rail token, if one is needed.
- `packages/ui/src/pages/chat/chat-page.tsx` (modify):
  - pass `busy` (working) to the card;
  - the Preview tab state and SSE `dev` / `dev-log` events into the chat store;
  - invalidate the PR query when a finished Bash tool call's command contains `gh pr create`.
- `packages/ui/src/pages/chat/chat-store.ts` (modify): keep the chat's dev state and log lines from SSE.
- `packages/ui/src/lib/api.ts` (modify): `devStatus`, `devStart` and `devStop`.
- `packages/ui/src/lib/types.ts` (modify): `DevServer` types and `commands.dev` in the config model.
- `packages/ui/src/pages/setup/config-form.tsx` (modify): the "Dev server" field in the Commands card.
- `packages/ui/src/pages/setup/config-edits.ts` (modify): emit `commands.dev`.

**UI server**

- `packages/cli/src/ui/shell.mjs` (modify): `startShell` takes an optional `env`, merged over `process.env`. The
  dev server reuses it for spawning, process groups, Stop with SIGTERM then SIGKILL, and the exit grace. No other change
  to the `!` runner.
- `packages/cli/src/ui/dev-server.mjs` (create): the dev server logic, with no HTTP handlers and no import of
  `chat.mjs`.
  - Its shape is like `startShell`: `start({ chatId, root, command, onEvent })`, `stop(chatId)`, `status(chatId)`,
    `stopForRoot(root)` and `stopEverything()`, with a `chatId`-keyed map of one server per chat.
  - It runs the command through `startShell` with `env: { PORT }`.
  - It picks a free port, detects the URL, applies the 60s no-URL timeout, keeps the log ring buffer and runs the frame
    probe.
  - It writes and removes the entries of the state file.
  - It emits `dev` and `dev-log` events through `onEvent`.
- `packages/cli/src/ui/chat-routes.mjs` (modify):
  - The three `/api/chats/:id/dev` routes, which resolve the chat's checkout or worktree root the way the chat itself
    runs (the same root `startShell` gets for the `!` runner) and read `commands.dev` from that root's config.
  - They pass an `onEvent` that emits on the chat's SSE stream, as the `!` runner's events do.
  - Deleting a chat calls `devServer.stop(chatId)`.
- `packages/cli/src/ui/chat.mjs` (modify): `stopChat` calls `devServer.stop(chat.id)`. `chat.mjs` imports
  `dev-server.mjs`, and the reverse import never happens.
- `packages/cli/src/ui/projects.mjs` (modify): `removeWorktree` stops a dev server running in that worktree.
- `packages/cli/src/ui/server.mjs` (modify): `shutdown` calls the dev module's `stopEverything`.

**Config, init and hooks**

- `packages/cli/src/setup-schema.mjs` (modify): `dev` in `KNOWN_FIELDS.config.commands`, validated as a string.
- `packages/cli/src/detect-commands.mjs` (modify): detect `dev` (package.json `dev`, else `start`).
- `packages/cli/templates/shipline/config.yml` (modify): `dev: ""` under `commands`, with a one-line comment (run from
  the Preview tab; never by `check`).
- `packages/cli/templates/shipline/bin/stage.mjs` (modify): `describeCurrent` prints the dev URL line at the Verify
  step.
- `packages/cli/templates/shipline/bin/lib.mjs` (modify): a helper `devServerFor(root)` that reads the state file and
  checks the pid.
- `packages/cli/templates/claude/skills/shipline-workflow/rules.md` (modify): Verify says to use the printed dev URL
  when there is one.
- `packages/cli/src/known-hashes.json` (modify): regenerated with `node scripts/hash-templates.mjs`.

**Tests**

- `packages/cli/test/ui/dev-server.test.mjs` (create):
  - start with a fake command that prints a URL;
  - `PORT` is passed;
  - the no-URL timeout (shortened via an env var for tests);
  - crash and exit code;
  - stop kills the tree;
  - the log cap;
  - 409 when running and 400 without a command;
  - stop on chat delete, worktree removal and shutdown;
  - the state file is written and removed;
  - the frame probe sets `embeddable` false for `X-Frame-Options: DENY` and `frame-ancestors 'none'`.
- `packages/cli/test/detect-commands.test.mjs` (modify): `dev` detection.
- `packages/cli/test/setup-schema.test.mjs` (modify): `commands.dev`.
- `packages/cli/test/steps.test.mjs` (modify): Verify prints the dev URL when an entry with a live pid exists, and
  nothing for a dead pid or another root.
- `packages/cli/test/fixtures/yaml/expected/*.yml`, `packages/cli/test/ui/setup.test.mjs` and
  `packages/cli/test/yaml-emit.test.mjs` (modify, only if the template change alters emitter output).
- `scripts/a11y.mjs` (modify): new states for:
  - the compact Task tab (working);
  - expanded wide with Needs you;
  - the Documents tab;
  - an open document with checklists;
  - Preview stopped, running, embedded and crashed (fake dev command);
  - the phone sheet;
  - the Setup "Dev server" field.

**Docs**

- `docs/usage.md` (modify): the panel, the Preview tab and the PR link.
- `docs/configuration.md` (modify): `commands.dev`.
- `packages/cli/CHANGELOG.md` (modify): 3.0.0 entries.

## Behavior & edge cases

- **No task in the chat:** the tabs are Changes and Preview; Preview works without a task.
- **Panel sizes:**
  - Compact card: the same header; its expand button opens the expanded panel.
  - Expanded under 720px: one column.
  - Full width: two columns.
  - Phone sheet: the same header, with 44px targets; the tabs fit at 320px.
- **No document for wide mode:** one column.
- **The side document is rewritten by Claude:** it refreshes through the existing `mtime` version.
- **Working vs waiting:** waiting wins; the amber pulse replaces the heartbeat. With no current step (all done), there's
  no animation.
- **Dev command missing:** the Preview tab shows the empty state with "Open Setup". POST returns 400.
- **Port taken or ignored:** many tools ignore `PORT`; whatever URL they print is used. If two worktrees clash, the second
  command fails, and the tab shows crashed with its logs.
- **The process exits on its own after printing a URL:** crashed with its exit code (0 counts too: "Exited"), and the
  state file entry is removed.
- **UI restarts while a dev server runs:** the server was a child of the UI and is stopped by shutdown. On an unclean
  exit, an orphan entry may stay in the state file; `stage.mjs` ignores it because the pid check fails, and the next
  start overwrites it.
- **Secrets:** the dev command's environment is the UI server's plus `PORT`; nothing is added. The logs are shown as
  printed, as with the `!` runner.
- **The PR is merged or closed:** the step row shows the state; the header chip keeps its current behaviour.
- **Reduced motion:** no heartbeat or pulse (the dot keeps its static colour and shape), no slides or fades, and state
  changes are instant.

## Constraints

- WCAG 2.1 AA:
  - `pnpm a11y` stays at 0 violations, with reflow at 320px;
  - focus visible;
  - state never shown by colour alone ("Needs you" text, the dot shape);
  - logs are not announced line by line.
- Hooks stay Node 18 compatible; no new dependencies anywhere (iframe, ResizeObserver and CSS animations only).
- Template hashes: exactly one 3.0.0 hash per path.
- Existing behaviour must keep working: plan auto-open, the approval bar, quote to composer, the pill, the resize
  handle, the full-width toggle, and the `.env` / secret rules of the file reader.
- Never pass `--allowedTools` or `--append-system-prompt` to chats (unchanged).

## Verification

- `pnpm -r test`, typecheck, `pnpm format:check`, build, the hash script (0 new) and `pnpm a11y --reflow` all pass.
- **Manual, todo app (a demo repo with a `dev` script):**
  1. Open a chat with a task, and check that the panel shows no title, ticket or branch, and that compact and expanded
     have the same header.
  2. Watch the current-step heartbeat while Claude works and the amber pulse when it asks.
  3. Widen the panel past 720px, and see the plan or the current document on the right.
  4. Open the Documents tab and a checklist document.
  5. In Preview, press Start, see the URL, Open ↗ and the embedded app; Stop; end the chat while it runs and see it stop.
  6. At Verify, check that `stage.mjs status` prints the dev URL.
  7. Try a dev app that sends `X-Frame-Options: DENY` and see the blocked message.
  8. On the phone sheet, Start and Stop work and there's no embed.
- **PR:** in a repo with a remote, let Claude run `gh pr create` and see "PR #n" in the Commit & PR step within seconds.

## Open questions

- None blocking. The plan review (`shipline-3-0-0-task-panel-and-preview.review.md`) had 3 must-fixes, all applied:
  the frame-probe rule, reusing `shell.mjs` with `onEvent` wiring, and the state-file details. The compact-card expand
  button now follows the wireframe.
- **Optional review notes, not decided (the builder keeps them minimal and reports what it did):**
  - The PR refetch triggers on a finished, successful Bash tool call whose `command` runs `gh pr create`.
  - A URL that appears after the 60s timeout moves `no-url` to `running`.
- **Accepted trade-offs:**
  - A dev tool that ignores `PORT` can clash between parallel worktrees (it shows as crashed).
  - Dev servers stop when `shipline ui` restarts.
