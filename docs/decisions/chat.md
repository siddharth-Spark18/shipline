# The chat: running Claude from the UI, on desktop and phone

The browser chat runs a headless `claude -p --input-format stream-json --output-format stream-json` process per chat,
started by the `shipline ui` server, and renders its stream as a calm, document-like transcript with a floating composer,
prompts docked to that composer, and a task card that grows into a review panel. The server keeps one ordered log per
chat, so reloads, reconnects and several tabs or devices see the same thing. Several chats can run in one project at
once, each one after the first in its own git worktree. The same UI works on a phone over the developer's own Tailscale
network, with a phone layout below 768 px. As of 3.1.0 this is all in `packages/cli/src/ui` and `packages/ui`.

4.0.0 (the desktop app and machine projects) changes parts of this area. Those plans stay in `docs/plans/` until 4.0.0
ships.

## Timeline

- pre-1.0 (2026-11-04): chat input: slash command menu, image attachments, `!` shell commands. Shipped in 1.0.0 as part
  of "Local UI". Source: shipline-chat-input.md
- pre-1.0, planned as 0.9.0 (2026-11-05): verified `-p` behaviour, hook reminders in the chat, Jira notice, workspace
  trust banner, missing-Node hook wrapper, model / effort / mode pickers and the context ring. Shipped in 1.0.0
  (2026-11-06). Source: shipline-chat-reliability.md
- 1.2.0 (2026-11-12): phone access over Tailscale (`--remote`, QR pairing, device list, same-user check), phone layout
  (bottom tabs, decision dock, compact composer), PWA manifest and icon, short pairing code. Source:
  shipline-ui-phone-access.md, shipline-ui-mobile-layout.md
- 1.3.0 (2026-11-13): working indicator, Esc interrupts the turn, `busy`/`busySince` from the server, prompts docked
  above the composer on desktop too, one-line record of an answered question. Source: chat-working-indicator-and-dock.md
- 2.0.0 (2026-11-16): one UI server for every repo, so one phone URL and one pairing cover every repo (not from these
  plans, but it changed phone access).
- 3.0.0 (2026-11-30): plan C1 (server-ordered chat log, reconnect catch-up, paging, cancelled tools, Interrupt vs End
  chat, browser notifications, four-option permission card, 25-min prompt timeout, type-ahead queue, Shift+Tab). Built
  2026-11-24 as "2.3.0"; there was never a 2.3.0 release. Source: shipline-2-3-0-chat-reliability.md
- 3.0.0 (2026-11-30): chat redesign (unboxed text, activity lines, working line, minimap, floating composer, slim top
  bar, floating task card) and the Jira ticket picker on New chat. Source: shipline-3-0-0-chat-redesign-ticket-picker.md
- 3.0.0 (2026-11-30): parallel chats in worktrees, the review panel with auto-open and approval bar, compact choice rows,
  WCAG 2.1 AA with `pnpm a11y`. Source: shipline-3-0-0-worktree-chats-canvas-a11y.md
- 3.1.0 (2026-12-11): chat usage line (tokens and API-equivalent cost from the usage index), Health removed (chat
  worktrees listed in Setup > Maintenance), Usage and Review tabs on the phone. Not from these plans.
- Plan C2 ("2.4.0": full tool output, diffs, highlighting, subagents, search, PDFs, shortcuts) was never built.
  Source: shipline-2-4-0-chat-output-power.md

## How it works now

- **Process.** `chat.mjs` spawns `claude` with args from `claude.mjs` `buildArgs` (stream-json in and out, `--verbose`,
  `--include-partial-messages`, `--session-id` / `--resume`, `--permission-prompt-tool` for the relay). The env carries
  `SHIPLINE_SESSION`, `SHIPLINE_UI_CHAT=1` and `MCP_TOOL_TIMEOUT`. `FORBIDDEN_FLAGS` in `claude.mjs` (`--allowedTools`,
  `--append-system-prompt`, `--settings`, `--plugin-dir`, `--bare`, ...) are refused for chats. `MIN_CLAUDE_VERSION` is
  `'2.1.318'`.
- **Stream parsing.** `stream.mjs`: hook messages (`hookSystemMessage`, from `system`/`informational` events with the
  `"<Event>:<Tool> says: "` prefix stripped), guard denials, `initMcpServers`, `jiraServer()` / `jiraStatus()`.
- **Chat log.** `chat-log.mjs` holds one ordered log per chat: entries with `pos` (stable within an `epoch`) and `ver`
  (bumped on append or in-place update), `MEMORY_ENTRIES = 2000` in memory, `DEFAULT_PAGE = 200`. `transcript.mjs`
  converts Claude's session JSONL into the same entry shapes. Dedupe between transcript and live is by message `uuid`
  only. The server echoes every user message it writes to stdin (`user` event, `from: 'composer' | 'queue'`).
- **Catch-up.** On every SSE (re)connect the UI (`lib/events.ts`, `lib/chat-sync.ts`, `chat-store.ts`) asks
  `events?since=<version>&epoch=<epoch>`; a `410 { error: 'gap' }` means refetch the page. `busy`, `ended` and pending
  prompts always come from the server. "Load earlier" pages with `before=<pos>`. Images are served by ref
  (`t:<uuid>:<i>` from the transcript, `l:<pos>:<i>` for live uploads, in memory only).
- **Controls.** `controls.mjs`: model, effort and permission mode, sent as stdin `control_request`s (`set_model`,
  `apply_flag_settings {settings:{effortLevel}}`, `set_permission_mode`, `interrupt`, `initialize`, `get_settings`,
  `get_context_usage`). Repo defaults in `<store>/ui/controls.json`; per-chat values and `pending` on the chat's
  `sessions.json` entry. Routes `GET`/`POST /api/chat/controls`.
- **Prompts.** `prompts.mjs` + `relay.mjs`: permission and AskUserQuestion prompts from the permission-prompt MCP tool.
  Decisions `allow`, `allow_chat`, `allow_repo`, `deny` (with a message). `PROMPT_TIMEOUT_MS = 1_500_000` (25 min).
  Rules for "Always allow in this repo" go to `.claude/settings.local.json` via `local-settings.mjs` (`ruleFor`,
  `appendAllowRule`). Prompts carry `fixed: 'plan' | 'commit'` from the repo's `FIXED_QUESTIONS`.
- **Input.** `commands.mjs` (`BUILTIN_COMMANDS`, `INTERACTIVE_ONLY`, repo/user commands and skills, `GET
  /api/chat/commands?chat=`), `shell.mjs` (`!` commands), images validated in `chat-routes.mjs` (`bad-image`), body
  limit `MAX_IMAGE_BODY` (40 MB) on the message and start routes, `MAX_BODY` (1 MB) elsewhere (`http.mjs`).
- **Queue.** One queued message per chat, server-side (`PUT`/`DELETE .../chats/:id/queue`), sent after the turn's
  `result`, including the one after an interrupt. In memory only.
- **Worktrees.** `worktrees.mjs` (create, safety check, remove, list, prune) and `projects.mjs`
  (`startWorktreeChat`, a context per worktree root). Registry entries in `projects.json` gain `worktreeOf` and
  `chatWorktree`.
- **Tickets and PR.** `tickets.mjs` (probe, one internal Haiku fetch, cache `~/.shipline/jira-tickets.json`), `pr.mjs`
  (`gh pr view`, 2-min cache, `?fresh=1`).
- **Trust.** `trust.mjs` and `POST /api/trust` set `projects[path].hasTrustDialogAccepted` in `~/.claude.json`.
- **UI.** `packages/ui/src/pages/chat/`: `chat-page.tsx`, `chat-top-bar.tsx`, `message-list.tsx`, `timeline.ts`
  (`buildItems`, `TOOL_KINDS`), `activity-group.tsx`, `tool-call.tsx`, `working-indicator.tsx`, `minimap.tsx`,
  `composer.tsx`, `chat-controls.tsx`, `decision-dock.tsx`, `permission-card.tsx`, `question-card.tsx`, `notices.tsx`,
  `shell-block.tsx`, `slash-menu.tsx`, `attachments.tsx`, `ticket-picker.tsx`, `notification-settings.tsx`. Shared:
  `components/task-panel.tsx`, `review-panel.tsx`, `approval-bar.tsx`, `choice-rows.tsx`, `lib/notifications.ts`,
  `lib/review-panel.ts`.
- **Phone.** `remote.mjs` (Tailscale), `devices.mjs` (pairings, device store), `remote-routes.mjs`, `auth.mjs` (Host
  classification, laptop vs device), `sse.mjs` (device-tagged streams, `access-ended`). UI: `mobile-tab-bar.tsx` (All,
  Chats, New, Setup, Usage, Review), `mobile-chat-list.tsx`, `chat-row.tsx`, `hooks/use-visual-viewport.ts`,
  `pages/pair/`, `pages/setup/phone-access.tsx`, `public/manifest.webmanifest`. User docs: [phone-access.md](../phone-access.md).
- **Accessibility.** `scripts/a11y.mjs` (`pnpm a11y`, axe-core in headless Chromium, run in CI). User docs and the manual
  checklist: [accessibility.md](../accessibility.md).

## Key decisions

### The chat is `claude -p` with stream-json, not a terminal or the Agent SDK (pre-1.0)
Everything is driven over stdin/stdout of a headless `claude`. Each assumption about `-p` was checked with real runs
(2026-11-04/05, claude 2.1.317/2.1.318) and recorded as `Verified ...` comments beside the code. Built-in slash commands
are listed only once verified to work in `-p`.

### Stdin control messages for session controls (pre-1.0)
`set_model`, `set_permission_mode` and `apply_flag_settings {effortLevel}` (`set_effort` is unsupported) change a
running chat. They are never sent mid-turn: a change picked during a turn is kept as `pending` and sent after `result`,
because sending during a turn was never tested. A failure or 10 s timeout reverts the value with a toast. The protocol
is undocumented for the CLI (it is what the Agent SDK uses), which is why failures degrade to a toast.

### Never forward or store Claude's account data (pre-1.0)
From `initialize` only `models[]` and `current_permission_mode` are kept; `account` is never stored, logged or
forwarded. From `get_settings` only `applied.effort` / `applied.model` are read.

### Controls never touch Claude's own settings (pre-1.0)
Choices live in Shipline's `controls.json` and `sessions.json`, passed as `--model`, `--effort`, `--permission-mode`
argv entries (never a shell string). `bypassPermissions` and `dontAsk` are never offered.

### `!` commands run as the developer, outside the guard (pre-1.0)
`claude -p` has no bash mode, so the UI server runs them (`$SHELL -c`, or `cmd.exe /d /s /c` on Windows) in the repo
root, in their own process group. Output is capped at 1 MB and sent to Claude only when the developer clicks **Send to
Claude** (last 200 lines). The server never logs image data or `!` output.

### Workspace trust is fixed with one key, after confirmation (pre-1.0)
An untrusted repo makes `-p` ignore `permissions.allow`. The UI detects Claude's stderr message and offers **Trust this
repo**, which re-reads `~/.claude.json` just before writing, sets only `hasTrustDialogAccepted`, and writes atomically
keeping the file's mode. No other edit to `~/.claude.json`, and no "untrust".

### The server owns chat order and state (3.0.0, plan C1)
Text-based dedupe (`mergeHistory`) dropped repeated messages and misordered multi-tab sends, and a lost SSE `result`
left chats stuck "working". So the server keeps one ordered log with `pos`/`ver`/`epoch`, dedupes by `uuid` only, echoes
user messages (no optimistic UI items), and the client resyncs by version on every reconnect. `busy`/`ended`/prompts
always come from the server.

### Interrupt and End chat are separate (1.3.0, refined 3.0.0)
Esc (desktop) and the composer's round Stop button interrupt the turn (`POST /api/chats/:id/interrupt`, a `interrupt`
control request, waiting prompts denied); the chat stays active. **End chat** (in the top bar's … menu, with a confirm)
kills the process. Interrupt was verified on claude 2.1.323: `control_response`, a `[Request interrupted by user]` user
event (shown as an "Interrupted" notice), then a `result` with `error_during_execution`. If no `result` comes within 10 s,
the server clears `busy` itself.

### Prompts live with the composer, not in the history (1.2.0 phone, 1.3.0 desktop, 3.0.0 attached card)
Answering away from the desk is the main reason to use the phone, so a waiting prompt is always visible: oldest first,
"1 of N", countdown. Since 3.0.0 it is a card joined to the composer's top edge on every size. An answered question
leaves a one-line record.

### Permission card: four options, rule shown before choosing (3.0.0, plan C1)
Allow once / Allow for this chat / Always allow in this repo / Deny with a message, same order everywhere, keys 1-4.
One server function derives the rule: Bash simple command → `Bash(<prefix>:*)` (two words for `git npm pnpm yarn npx
bunx docker kubectl gh cargo go uv pip pip3 poetry make`, `python -m <mod>`), compound Bash → the exact command,
WebFetch → `WebFetch(domain:<host>)`, other tools → the tool name. "Allow for this chat" uses `updatedPermissions` with
destination `session` and is hidden if `ALLOW_FOR_CHAT_SUPPORTED` is false. "Always allow" only appends to
`.claude/settings.local.json` `permissions.allow` in the chat's own repo; never offered for Shipline's own guard decisions.

### Prompt timeout 25 minutes (3.0.0)
The plan asked for 30 min if verified. The code sets 25 min because Claude Code cuts a stdio MCP call after a 30-min idle
timeout; `MCP_TOOL_TIMEOUT` is set to the prompt timeout plus 60 s so Shipline answers first. Checked in the 2.1.331
binary, not with a live 30-minute call. A countdown shows on the card.

### Type-ahead queue: one message, server-side (3.0.0, plan C1)
While busy, Send becomes Queue. One message per chat, shared across tabs, sent after the turn's `result` (including the
result after an interrupt, since the queued message is usually the redirect). A change after sending started gets
`409 queue-sent`. If the chat ends, the queued message is kept as "Not sent". Lost on server restart (accepted: the
restart ends the chat anyway).

### Browser notifications, opt-in per device, no push (3.0.0, plan C1)
Notifications for a prompt or question, a stage gate, a turn finished while hidden, a crashed chat, and (3.1.0) PR
feedback, each toggleable per device in `localStorage`; plus a `(n) Shipline` title badge. No service-worker push. On
iOS Safari outside a home-screen app only the badge works.

### A document-like transcript (3.0.0)
Consecutive tool calls with no text between them collapse into one activity line, worded from `TOOL_KINDS` ("Ran 3
commands, edited 2 files"); a group with a blocked or denied call starts expanded. Text is unboxed in a 760 px column,
user messages are bubbles, a finished turn ends with "Worked for Ns". One floating composer holds every control.

### One parallel chat = one git worktree (3.0.0)
Two Claudes in one checkout overwrite each other, so the per-root one-chat lock stays and a second chat gets its own
worktree: `git worktree add -b chat/<6 hex> <parent>/<repo>.worktrees/chat-<6 hex> origin/<default>` (local default
without a remote). It needs `.shipline/config.yml` committed on that ref (`409 worktree-no-shipline`), so the worktree
gets Shipline's hooks. Only untracked `.env`, `.env.local`, `.env.*` are copied (mode 0600). Each worktree is its own
registered project with its own context, lock and events, hidden from pickers. The worktree is announced by a line
prepended to the first message, because `--append-system-prompt` is forbidden for UI chats. Also from 3.0.0: a new chat
gets a worktree when the checkout has uncommitted work, and Resume keeps the chat in the checkout (`inCheckout: true`).
The code goes further than the plan here: the plan only triggered on another active chat.

### Worktree removal is conservative (3.0.0)
Removal is offered on End chat, pre-ticked only when clean and (merged into the default branch or pushed). `chat/<id>`
is deleted only with `git branch -d`, never `-D`, and only when no other worktree has it; the task branch is never
deleted. Paths come from the main root plus a generated id, never user input; git runs through `execFile`.

### A UI chat is not auto-bound to the branch's task (3.0.0)
`SHIPLINE_UI_CHAT=1` makes the session-start hook skip auto-binding; the chat gets a task only via `stage.mjs start` or
`resume`.

### The review panel opens itself but never steals focus (3.0.0)
The task card expands into a full-height panel (35-75 %, 55 % default, full-width toggle) for documents, diffs, any file
and images, replacing the modal viewers. It auto-opens for the plan and commit questions (`fixed` from the server, the UI
never compares question text) and for a written `verification.md` / `wireframes.html`, with a polite announcement only,
and not again for an item you closed. `wireframes.html` is in a sandboxed iframe with no same-origin. The panel is
read-only.

### Jira tickets via one internal, restricted `claude -p` (3.0.0)
No tracker credential is stored. Detection reads `system/init` `mcp_servers` (from a recent chat, or a probe killed
before any model turn). The fetch is `--model haiku --output-format json --no-session-persistence --allowedTools` with
only the matched server's read/search tools, parsed strictly (one JSON object, unknown fields dropped). This is the one
documented exception to "the UI never passes `--allowedTools`", never for chats. Cached 15 min per `jira_project`
filter; ticket text is shown as text, never Markdown.

### Phone access through the user's own Tailscale, no relay (1.2.0)
Shipline runs and removes `tailscale serve` itself (HTTPS ports 443, 8443, 10000; never touches a mapping it didn't
create). Every remote request must be on the registered host, carry the same `Tailscale-User-Login` as the laptop, and
have a paired device cookie (`shipline_device`, only `sha256(secret)` stored). Host classification runs before the
laptop token exchange, so `/?t=` is refused on a remote host. `/api/relay` is laptop-only. Fail closed everywhere; the
audit log never has bodies or chat text.

### Pairing: QR plus a short code, one pairing (1.2.0)
A home-screen app on iOS may not share Safari's cookies and a QR always opens Safari, so pairing also shows
`XXXX-XXXX` (no look-alike characters, about 40 bits). Using either consumes both; 5 wrong codes in a row cancel all
open pairings. Pairings never expire; they end on Revoke, which closes SSE streams at once in-process and within one
15 s heartbeat elsewhere (an `access-ended` event tells the client not to reconnect).

### Phone layout is a separate branch below 768 px (1.2.0)
Desktop rendering must not change. Bottom tab bar instead of the drawer, decision dock with 56 px buttons, composer
following `window.visualViewport`, basic PWA with no service worker and no offline support. No new runtime dependencies;
sheets use the existing shadcn `Sheet`.

### WCAG 2.1 AA, checked automatically (3.0.0)
`pnpm a11y` runs axe-core (`wcag2a`, `wcag2aa`, `wcag21a`, `wcag21aa`) over every page and state with the fake `claude`,
light and dark, two palettes; any violation fails CI. `playwright-core` and `axe-core` are root devDependencies only.
Details in [accessibility.md](../accessibility.md).

### Multi-question prompts are tabs with a Submit tab (pre-1.0, from the pre-publish plan)
An `AskUserQuestion` with several questions shows one tab per question, labelled by its `header` (else "Q1", "Q2"),
and a final Submit tab that lists every answer next to the Send button. Answering moves on to the next tab. ←/→ switch
tabs, 1–9 pick an option, and Enter goes to the next tab or submits. Single-select, multi-select and "Other" work as
before. A single question has no Submit tab. Code: `pages/chat/question-card.tsx`, with options in
`components/choice-rows.tsx`.

### One changes view everywhere: a folder tree with inline unified diffs (pre-1.0, from the pre-publish plan)
Changed files are shown the same way in the task panel's Changes tab, the Tasks page and the Setup save preview. They
are grouped by folder in a collapsible tree, each with a status icon, colour and word (Added, also for untracked;
Modified; Deleted; Renamed) and `+N −M` counts. A click expands the file's unified diff inline, where long lines scroll
inside the diff. Changed files no longer open in a diff dialog, but artifacts still open in the file viewer. Code:
`components/changes-view.tsx`, `components/diff-view.tsx`.

### A centred chat column with the task beside it (pre-1.0; panel form changed in 3.0.0)
The chat is a centred column, as in the Claude desktop app. The pre-publish plan put the task in a resizable panel that
slid in from the right when a task started, with an overlay sheet below about 1200 px instead of the old dot ribbon.
3.0.0 replaced that panel with the floating task card. On wide screens the conversation reserves the card's width
(`reserveRight`) so text never sits under it.

## Superseded or removed

- **Static "Claude is working" hint and the boxed working indicator with an Interrupt button:** the 1.3.0 indicator
  row became the 3.0.0 shimmering working line; Interrupt moved to the composer's round Stop button.
- **Header "Stop" that ended the chat:** renamed End chat with a confirm (plan C1), then moved into the … menu (3.0.0).
- **Separate decision dock (phone 1.2.0, desktop 1.3.0):** replaced in 3.0.0 by the card attached to the composer.
- **Two-button Allow/Deny card with a fixed deny message:** replaced by the four options (3.0.0), then restyled as
  compact radio-group choice rows.
- **5-minute prompt timeout** (pre-1.0, because a long wait was never verified): replaced by 25 minutes in 3.0.0.
- **The Jira stage notice and `jira` on `GET /api/chats/<id>`** (pre-1.0): removed in 3.0.0 with the `jira` stage
  itself; tickets are fetched by whatever is connected. `jiraStatus()` survives as a wrapper of `jiraServer()`.
- **`mergeHistory` text dedupe, optimistic user items and the 500-item history cap:** replaced by the C1 chat log (3.0.0).
- **Modal file viewer, diff dialog and image dialog:** replaced by the review panel (3.0.0).
- **The mobile tab bar's Chats / New / Setup:** grew All (2.0.0) and Health (2.0.0, removed 3.1.0), then Usage and Review
  (3.1.0).
- **Health > Worktrees:** moved to Setup > Maintenance in 3.1.0.
- **Hook wrapper wording:** the chat-reliability plan wanted SessionStart alone to print the "needs Node.js 18" warning
  and the other hooks to exit silently. The code differs: every hook in `templates/settings-hooks.json` goes through
  `run-hook.mjs` and prints the same `systemMessage` when `node` is missing.

## Known limits and open questions

- The control-message protocol, the `system/informational` hook shape, the subagent transcript layout and the
  AskUserQuestion result text are undocumented Claude Code behaviour; a new `claude` can break them. Failures degrade
  (toast, raw text, no subagent detail).
- Controls are never sent mid-turn; whether that is safe was never tested. If it is, mode changes could apply at once as
  Shift+Tab does in the terminal.
- "Allow for this chat" (`updatedPermissions`), the 25-minute wait and a repo rule taking effect without restarting the
  chat were checked in the binary, not with live calls (commit message of 7bcae0a).
- A `uuid`-less live event is never deduped, so opening a chat mid-turn can briefly overlap.
- Live image refs (`l:`), the queue and `!` command blocks are in memory and lost on server restart.
- Hook wrappers on Windows rely on Claude Code running them through Git Bash; unverified.
- Interactive-only commands (`login`, `logout`, `config`, `permissions`, `terminal-setup`) were not run in `-p`; they are
  refused by assumption. `/help` and `/status` reply "isn't available".
- Writing `~/.claude.json` while a `claude` writes it can race; re-read plus atomic rename narrows it, accepted.
- The worktree first-message note is visible in the transcript as part of the user's message. The alternative (a
  SessionStart hook message for worktree chats) would touch the hooks.
- Worktrees get no dependency install and no files beyond `.env*`; the `.env` 0600 mode is best effort on Windows.
- The `pnpm a11y` CI job downloads Chromium each run (about 150 MB); a cached install may be needed.
- Phone: works only while the laptop is awake and `shipline ui` runs; nothing is queued for a sleeping laptop. Landscape
  and tablet get the desktop layout. iOS home-screen cookie sharing was never verified (the short code covers both cases).
  Tailscale excludes users without it; a hosted end-to-end relay, LAN mode and bring-your-own-tunnel were discussed and
  deferred (outside these plans).
- `tailscale serve` forwards from 127.0.0.1, so a local process could forge Host and the identity header; the device
  cookie is the real check and the header is defence in depth.
- 4.0.0 (unreleased): machine projects answer `409 chat-active` to a second chat (worktrees need Shipline committed), a
  paired phone gets 403 on the accounts routes, and chats for machine projects get `--settings`, `--plugin-dir` and
  `--append-system-prompt-file` from `buildArgs`. See the 4.0.0 plans.

## Ideas, not built

### Chat output and power-user features (from shipline-2-4-0-chat-output-power.md, planned as 2.4.0, "C2")
Problem: tool output is clipped at 4000 chars, Edit/Write show raw JSON, no copy or highlighting, ANSI codes in Bash
output, subagents hidden, thinking and TodoWrite not rendered, every streamed token re-renders long chats, no search.
None of it shipped; `tool-call.tsx` still clips at 4000. Decisions the plan had made (after review):
- **Full output:** expand inline to 50k chars; above that `GET .../chats/:id/entries/:pos/full` reads the transcript
  (live entries kept in memory only until flushed). Log entries carry `clipped: true, full_length`.
- **Diffs:** Edit/MultiEdit/Write through `diff-view.tsx`, collapsed over 40 lines; the permission card interleaves
  instead of its silent 60-line cap.
- **Copy, ANSI, highlighting:** copy buttons on code, messages and tool output; ANSI stripper moved to `lib/ansi.ts`;
  `highlight.js` core with a fixed language set, dynamically imported; desktop Wrap toggle.
- **Subagents:** children of their Task entry with no `pos` (don't count toward pages or the 2000 window), last 200 per
  Task, loaded lazily from `<session>/subagents/agent-<id>.jsonl` + `.meta.json` (`toolUseId`). Collapsed "Agent: <desc>"
  with a live "now:" line. 4.0.0 has subagent work in progress (`agents.mjs`, `agents-card.tsx`).
- **Thinking** as "Thought for Ns"; **TodoWrite** pinned above the composer plus one-line summaries.
- **Performance:** `React.memo` items, markdown memoized by `(pos, ver)`, `@tanstack/react-virtual`.
- **Search:** Ctrl/Cmd+F, `GET .../search?q=` over the log builder's own output (so `pos` matches), 50 hits, `around=`
  paging; subagent hits return the parent's pos.
- **Attachments:** downscale to 2000 px JPEG 0.85 in the browser; PDFs up to 10 MB as `document` blocks (only if
  stream-json accepts them), served from a generalised `GET .../attachments/:ref`.
- **Keys:** Up-arrow recall, Alt+P to the waiting prompt, Ctrl+O expand all, `?` shortcut dialog.
- The plan's per-chat cost chip (`chat-meta/<chatId>.json`, summed over sessions) was overtaken by 3.1.0's chat usage
  line, which reads the usage index instead.

### Ticket picker extras (from shipline-3-0-0-chat-redesign-ticket-picker.md, planned as 3.0.0)
Left out on purpose: GitHub issues in the picker, picking a ticket from inside an existing chat, and writing to Jira
(planned separately as tracker write-back, "3.3.0"). Voice input and the reference design's share button, Outputs and
Sources sections were also dropped.

### Review panel editing and worktree merging (from shipline-3-0-0-worktree-chats-canvas-a11y.md, planned as 3.0.0)
Out of scope: editing documents in the panel, moving changes between worktrees, worktrees for the first chat or for
terminal chats, automatic dependency installs in new worktrees.

## Sources

- shipline-chat-input.md: shipped in 1.0.0 (built pre-1.0 on 2026-11-04; the file still says Draft).
- shipline-chat-reliability.md: shipped in 1.0.0 (planned as 0.9.0).
- shipline-ui-phone-access.md: shipped in 1.2.0.
- shipline-ui-mobile-layout.md: shipped in 1.2.0; its dock and tab bar later changed (3.0.0, 3.1.0).
- chat-working-indicator-and-dock.md: shipped in 1.3.0; indicator and dock superseded in 3.0.0.
- shipline-2-3-0-chat-reliability.md: folded into 3.0.0 (no 2.3.0 release; not mentioned in the CHANGELOG).
- shipline-3-0-0-chat-redesign-ticket-picker.md: shipped in 3.0.0.
- shipline-3-0-0-worktree-chats-canvas-a11y.md: shipped in 3.0.0.
- shipline-2-4-0-chat-output-power.md: not built (cost chip overtaken by the 3.1.0 usage line).
