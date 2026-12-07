# Review: shipline-3-0-0-task-panel-and-preview

## 1. Verdict

Ready after must-fixes (3 must-fix items, all small).

## 2. Paraphrase

**What the plan proposes.** It redesigns the chat's right-hand task panel to match Variant 1 of the wireframe. The panel gets one header row of tabs (Task, Changes, Documents, Preview) plus full-width and close buttons. The task title, ticket and branch are removed. A Back row appears only when an item is open. The Task tab shows the approvals summary followed by a continuous-rail timeline. The current step sits in a tinted block, and its dot animates (heartbeat while Claude works, amber pulse while Claude waits). At 720px or wider the Task tab shows the timeline on the left and the step's document on the right. The Documents tab gets step chips, times and repo paths. Markdown gets a compact type scale and checklist items without bullets.

It adds a Preview tab. Shipline runs a new `commands.dev` per chat, picks a free port, and finds the URL in the output. It offers Start, Stop and Restart, a log tail, and an optional iframe embed with a frame-blocking probe. `stage.mjs` prints the dev URL at Verify by reading a state file the UI server writes. The PR query is refetched as soon as a Bash call containing `gh pr create` finishes.

**How the existing system works, according to the plan.** The panel is `ChatRightCard` in `task-panel.tsx`. It has a compact card and an expanded panel, each with its own header, plus `ChatTaskRow`, `TaskHeading`, `TaskNotes`, `Answers`, `StepTimeline` and `DocumentsPane`. `review-panel.tsx` has `ReviewViewer` and `DocBody`. `markdown.tsx` renders documents. The chat store receives SSE events. `chat.mjs` owns `stopChat` and `killProcessTree`. `projects.mjs` owns `removeWorktree`. `server.mjs` has a `shutdown`. The PR is fetched through `GET /api/pr` and refreshed every 2 minutes. Hooks are vendored templates checked by known hashes. Setup has a Commands card, and `shipline init` detects commands from `package.json`.

## 3. Must-fix

1. **Frame probe: which origin counts as "the UI's origin"?** (Scope 10, Embed.) The plan says CSP `frame-ancestors` that "excludes the UI's origin" makes the embed blocked. The UI can be reached at `localhost:<port>`, `127.0.0.1`, or a Tailscale host name. The plan doesn't say which origin the server checks. It also doesn't say how a `frame-ancestors` value is matched (`'self'`, `*`, host lists, scheme wildcards). The builder has to invent the matching rules. Fix: state that the probe parses `frame-ancestors` and treats it as blocking only for `'none'` or a list that doesn't include `*` or the origin from the incoming request's Host. Or simplify: treat any `frame-ancestors` other than `*` as blocked, and any `X-Frame-Options` as blocked. Also say what happens when the probe request itself fails (default to `embeddable: true`, or false).

2. **Where the routes and events are wired is split across two files.** (Files to touch, `dev-server.mjs` "routes" and `chat-routes.mjs` "mount the dev routes"; `chat.mjs` "forward dev events".) The plan doesn't say how a chat id maps to its checkout root or worktree path, how `dev-server.mjs` publishes SSE events to the chat stream (a callback passed in, or an import from `chat.mjs`), or whether `dev-server.mjs` imports `chat.mjs` (circular risk, since `chat.mjs` also calls it from `stopChat`). `shell.mjs` already solves this with an `onEvent` callback and a `chatId`-keyed map, so the pattern exists. Fix: say `dev-server.mjs` takes `{ chatId, root, command, onEvent }` like `startShell`, that `chat-routes.mjs` resolves the root and supplies `onEvent`, and that `dev-server.mjs` exports no HTTP handlers.

3. **State file details are undefined.** (Surface area, Dev server state file.) `<store>` is not defined. It isn't clear whether it is the same store `stage.mjs` and the UI already use, or whether `lib.mjs` can locate it from a worktree. The key is the "absolute checkout root", but the plan doesn't say whether to resolve symlinks (realpath). On macOS `/var` and `/private/var` differ, so the `stage.mjs` lookup can silently miss. It also doesn't say how concurrent entries are written (several chats writing the same JSON file; atomic write or read-modify-write). The `started` format is not given. Fix: name the store function or path that both sides already use, require realpath on both sides, and require atomic write (temp file plus rename) with a read-modify-write per update.

## 4. Optional (non-blocking)

- **Reuse:** `packages/cli/src/ui/shell.mjs` (the `!` runner) already has spawn with a detached process group, `killProcessTree` with a SIGTERM-then-SIGKILL timer, a per-chat run map, `stopAll(chatId)`, `stopEverything()`, and an exit-grace timer. The plan builds `dev-server.mjs` with the same function names but doesn't mention it. Say whether to reuse `startShell` (add an `env` option) or deliberately not. Duplicating the kill and exit-grace logic is the main risk.
- **Hook for `gh pr create`:** the plan doesn't say which tool-call field to match. `command` of a Bash tool-use on a finished result is probably it. Say which, so it doesn't fire on `gh pr create --help` or on text in comments. Failures should arguably not refetch. This is low-stakes because a refetch is harmless.
- **No-URL timeout state change:** state `no-url` is entered after 60s. If a URL appears later, say whether the state moves to `running`. It likely should.
- **Windows:** `process.kill(pid, 0)` and `PORT` work, but a shell-spawned process tree's pid is the shell's. The pid in the state file should be the process group leader (as in `shell.mjs`). One line is enough.
- **Sizing:** `ChatTaskRow` and `TaskHeading` removal, the ResizeObserver wide mode, the animations and the Preview tab are one large change in `task-panel.tsx`. Consider noting an implementation order. Not required.
- **Compact vs expanded header:** "the full-width toggle is hidden" on the compact card, but the wireframe shows it on the compact card and hides it on the phone. The plan text ("expanded only", "hidden" in compact) contradicts the wireframe. Make sure this is intended. If the wireframe is right, compact is where the toggle is needed to get to expanded.

## 5. Files-to-touch check

- Paths checked and found: `packages/cli/src/detect-commands.mjs`, `packages/cli/src/ui/{server,chat,chat-routes,projects}.mjs`, `packages/cli/test/detect-commands.test.mjs`, the UI client components listed (`task-panel`, `stage-dots`, `review-panel`, `markdown`, `approval-bar`), `chat-store.ts`, and `chat-page.tsx`.
- `packages/cli/src/ui/dev-server.mjs` and `packages/ui/src/components/preview-pane.tsx` do not exist, which is correct since they are marked "create".
- Not individually verified: `packages/ui/src/index.css`, `scripts/hash-templates.mjs` (the glob for these was not completed). The first is a standard path. Confirm that the second exists.
- Missing from the list: `packages/cli/src/ui/shell.mjs`, if the reuse above is taken. Nothing else the plan describes is missing from the list. The "Setup > Open Setup" navigation from the empty state uses an existing route, which is not named. A builder can find it.
