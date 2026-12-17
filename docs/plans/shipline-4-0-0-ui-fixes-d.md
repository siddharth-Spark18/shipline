# Shipline 4.0.0, plan D: Preview starts itself when Claude starts the dev server

**Status:** Approved (2026-12-15)
**Release:** inside 4.0.0 (unreleased; branch `release/4-0-0`, uncommitted). Builds **after** plans A, B and C (it
touches the chat page and the side panel they change).
**Source:** backlog `docs/plans/shipline-4-0-0-desktop-ui-feedback.md`, item 11.

## Problem & Goal

The Preview tab (`packages/cli/src/ui/dev-server.mjs`, `packages/ui/src/components/preview-pane.tsx`) runs the repo's
`commands.dev` for a chat, but only when the user presses Start ("nothing starts by itself"). When Claude starts a dev
server itself through Bash (`npm run dev` and so on), Preview knows nothing about it: you get two servers or a port
clash, and no preview. The only link today is the Verify step's line, "Dev app running at <url>", from `devServerFor()`
in `templates/shipline/bin/lib.mjs`.

Goal: when Claude tries to start the dev server, Shipline starts it in Preview instead (or adopts one that is already
running), tells Claude the URL, and opens the Preview panel. There is one server per chat, and none are started behind
Claude's back.

## Scope

### In

1. **Catch Claude's dev-server start** in chats started from the UI or app (`SHIPLINE_UI_CHAT=1`). Shipline's
   PreToolUse guard denies Claude's own copy and tells Claude the Preview URL. The server starts Preview on the same
   tool call.
2. **Adopt an already-running server** for the repo, for example one started in a terminal. Preview shows it and Claude
   gets its URL. Shipline never stops a server it didn't start.
3. **Open the panel:** the side panel switches to the Preview tab when Preview starts or adopts by itself.
4. **No dev command, or a failing one:** ask once, in-app. A card guesses the command (from `detect-commands.mjs`) to
   confirm or edit.
   - **Saved for app-opened (machine) repos:** in `machine.json`, through `setMachineCommands`.
   - **Saved for committed repos in the app:** in an app-local override, so the committed `config.yml` is never edited.
   - **Saved for committed repos in the browser UI** (`shipline ui`): through the normal Setup config save into
     `config.yml`, which belongs to the CLI there.
5. **Repos whose committed hooks are older** (no catch): the server watches the chat. When Claude's Bash starts a dev
   server, Preview adopts it afterwards (URL from the tool output or the listening port) and opens. There is no
   duplicate prevention there.

### Out

- Starting Preview on the chat's first turn, or automatically at Verify (not chosen).
- Terminal Claude sessions: the guard only acts when `SHIPLINE_UI_CHAT=1`, so terminal behaviour is unchanged.
- Proxying, port remapping or HTTPS for dev servers.
- More than one dev server per chat (multi-service stacks). Only `commands.dev`, or the matched command, is handled.
  Backends Claude starts in other folders are left alone.

## Surface Area

### What counts as "starting the dev server"

A Bash tool call whose command, after trimming leading `cd <dir> &&` segments that stay inside the chat's checkout,
matches either of these:

- **The repo's `commands.dev`:** an exact match, or a match ignoring `--port N` / `PORT=N` additions. This takes
  priority.
- **A known dev command:**
  - `npm run dev`, `npm start`, `pnpm dev`, `pnpm run dev`, `pnpm start`, `yarn dev`, `yarn start`, `bun dev`,
    `bun run dev`;
  - `npx vite` / `vite`, `next dev`, `nuxt dev`, `astro dev`, `remix dev`, `ng serve`;
  - `python manage.py runserver`, `flask run`, `uvicorn … --reload`, `rails s` / `rails server`, `bin/dev`.

The match is case-sensitive on the program name. A `cd` into a folder **outside** the checkout means no match, since
that's another service. (Changed after the 4.0.0 code review: a known dev command run in a **subfolder** of the checkout
doesn't match either, since in a monorepo it's another app; `commands.dev` still matches when it runs in that same
folder.) The list lives in one shared module, so the guard and the server use the same rules:
`templates/shipline/bin/lib.mjs` `isDevCommand(command, devCommand)`, imported by the server from the template copy
the CLI ships.

### Guard (hooks; `templates/shipline/bin/guard.mjs`, machine mode included)

**On PreToolUse Bash, when `SHIPLINE_UI_CHAT=1` and `isDevCommand(...)`:**

1. Poll `<store>/ui/dev-servers.json`, the existing state file (through `devServerFor(root)`), for an entry for this
   checkout. Check every 500 ms, for up to 30 s, with an async `setTimeout` wait. That stays under Claude Code's 60 s
   default hook timeout.
   - **Found:** deny with "Shipline started the dev server in its Preview: <url>. It's already running; use that URL
     and don't start another copy. Its output is in the Preview tab."
   - **Not found after 30 s:** deny with "Shipline is starting the dev server in its Preview; it isn't up yet. Wait,
     then check <store>/ui/dev-servers.json or ask the user for the URL." That text is chosen so Claude doesn't retry
     in a loop.
2. **Without `SHIPLINE_UI_CHAT`** (terminal): no change.

The deny goes through the guard's existing deny output; the file shape is unchanged.

**Template version:** `guard.mjs` and `lib.mjs` change, so `src/known-hashes.json` is regenerated, recording both
as 4.0.0. The `publish.test.mjs` 4.0.0 template list adds `guard.mjs`.

### Server (`packages/cli/src/ui/dev-server.mjs` + the chat stream)

**New `autoDev(ctx, chat, toolUse)`:** called from the chat stream handler (`chat.mjs`, where tool_use events are
already annotated) for every Bash tool_use while the chat is a UI chat.

1. If `isDevCommand` doesn't match, do nothing.
2. **If this chat already has a Preview server** (running or starting): send `dev-auto { chatId, url, reason:
   'already' }` and stop.
3. **Adopt check** (macOS/Linux):
   - Candidate ports: the port in the command or `commands.dev` (`--port N`, `-p N`, `PORT=N`), else the framework's
     default (vite 5173, next/nuxt/remix/astro 3000/4321, ng 4200, django/uvicorn 8000, flask 5000, rails 3000).
   - `lsof -nP -iTCP:<port> -sTCP:LISTEN -Fp` gives the pid; `lsof -a -p <pid> -d cwd -Fn` gives its folder. Adopt when
     that folder is inside the chat's checkout.
   - Adoption writes the `dev-servers.json` entry with `adopted: true` (so the guard's poll sees it), sets the chat's
     Preview status `{ state: 'running', url, adopted: true, log: [] }` (no log: Shipline didn't start it), and never
     stops it.
4. **Else start Preview** with the repo's dev command, through the existing `start()`.
   - If there is **no dev command**, send `dev-command-needed { chatId, guess, toolUseId }` and wait. The guard denies
     after its 45 s timeout with the "isn't up yet" text. Once the user confirms, Preview starts and writes the file,
     and the next time Claude asks, the guard finds it.
5. **Hooks older than 4.0.0** (a committed repo whose `.shipline/bin/VERSION` package is below 4.0.0; machine repos are
   always current): don't start anything at tool_use time. When the **tool_result** for that Bash call arrives, take the
   URL with `findUrl()` from its output, or run the adopt check on the candidate ports, and adopt it.
6. **Each auto start or adoption** sends SSE `dev-auto { chatId, url, adopted }`.

**Stop rules:**

- A Shipline-started auto Preview stops when the chat ends or is deleted, the same as a manual Start does today.
- An adopted one is only forgotten, never signalled: its `dev-servers.json` entry is removed when the chat ends.

**The dev command:**

- **App-local override:** a new `<store>/ui/dev-command.json` `{ command }` for committed repos opened in the app.
  `commands.dev` resolution order:
  1. the override (desktop only);
  2. `machine.json` (machine repos);
  3. the repo's `config.yml`.
- **New route** `POST /api/chats/:id/dev/command { command, save: boolean }`:
  - starts Preview with that command;
  - when `save` is true, stores it in the right place (see Scope 4);
  - answers with the dev status.

### UI

- **`dev-auto` event:** the side panel opens on the Preview tab (`lib/review-panel` `open('preview')`, or the existing
  equivalent). Preview shows a small "Started by Claude" or "Adopted: started outside Shipline" note. An adopted server
  shows "Shipline didn't start this server, so its output isn't shown here" instead of the log, and Stop is hidden.
- **`dev-command-needed`:** a card in the chat's decision dock:
  - "Claude wants to start the dev server. Command:" followed by an editable field prefilled with the guess;
  - a "Remember for this repo" checkbox, on by default;
  - **Start** and **Not now**. Not now dismisses the card; Claude was already told it isn't up.
- **Setup → Commands, for committed repos in the app:** when an override exists, show "Dev command overridden in this
  app: `<cmd>`", with Remove.

## Files to Touch

**CLI (`packages/cli`)**

- `templates/shipline/bin/lib.mjs` — modify: `isDevCommand(command, devCommand)` and the candidate-port helper
  `devPortCandidates(command, devCommand)`.
- `templates/shipline/bin/guard.mjs` — modify: the PreToolUse Bash branch above.
- `src/known-hashes.json` — regenerate (`guard.mjs`, `lib.mjs` as 4.0.0).
- `src/ui/dev-server.mjs` — modify:
  - `autoDev`, the adopt check (`lsof`), adopted status and stop rules;
  - the post-result adoption for old hooks;
  - the override file and the command resolution order.
- `src/ui/chat.mjs` — modify: call `autoDev` on Bash tool_use and tool_result; stop or forget on chat end.
- `src/ui/chat-routes.mjs` — modify: `POST /api/chats/:id/dev/command`.
- `src/machine.mjs` — no change: `setMachineCommands` already exists and is reused.
- `test/guard-actions.test.mjs` (or the existing guard test that covers Bash) — modify:
  - with `SHIPLINE_UI_CHAT=1`, a dev command and an entry in `dev-servers.json`, the guard denies with the URL;
  - with no entry, it denies after the timeout (shortened through an env var for the test);
  - without `SHIPLINE_UI_CHAT`, nothing changes;
  - `cd` outside the checkout means no match.
- `test/ui/dev-server.test.mjs` — modify:
  - `isDevCommand` cases;
  - auto start;
  - adopt (fake `lsof` through a `SHIPLINE_LSOF_BIN` override);
  - an adopted server is never killed;
  - the old-hooks post-result path;
  - `dev-command-needed`, then the command route, then save to `machine.json` / the override / `config.yml`.
- `test/publish.test.mjs` — modify: the 4.0.0 template list adds `guard.mjs`.

**UI (`packages/ui`)**

- `src/lib/events.ts`, `src/lib/types.ts`, `src/lib/api.ts`, `src/lib/queries.ts` — modify: `dev-auto`,
  `dev-command-needed`, `adopted` in the dev status, and the command route.
- `src/components/preview-pane.tsx` — modify: the "Started by Claude" and "Adopted" notes, and no Stop or log for
  adopted servers.
- `src/pages/chat/chat-page.tsx` — modify: open the panel on Preview at `dev-auto`.
- `src/pages/chat/dev-command-card.tsx` — create: the confirm/edit card.
- `src/pages/chat/decision-dock.tsx` — modify: render the card.
- `src/pages/setup/config-form.tsx` (the commands section) — modify: the override note with Remove (app, committed repos).

**Checks and docs**

- `scripts/a11y.mjs` — modify, adding states for the dev-command card, Preview "Adopted", and Preview "Started by
  Claude". Don't reformat unrelated lines.
- `packages/desktop/scripts/smoke.mjs` — modify, adding a fake-claude stream (`test/fixtures/streams/dev-auto.jsonl`,
  new) whose Bash tool_use is `npm run dev`. The fixture repo's `package.json` gets a `dev` script that prints
  `Local: http://localhost:<free port>/` and stays up. Expect the Preview panel to open with that URL.
- `packages/cli/test/fixtures/streams/dev-auto.jsonl` — create.
- `docs/plans/shipline-4-0-0-desktop-ui-feedback.md` — modify: mark item 11 as planned here.

## Behavior & Edge Cases

- **Claude retries after the deny:** the guard finds the entry and denies again with the URL, so there's no loop.
- **Two chats in the same checkout both want the dev server:** the second adopts the first's server (found by the port
  or `dev-servers.json`). Only the starter's chat end stops it. Then the second chat's entry is removed and its Preview
  shows "stopped".
- **Worktree chats:** each worktree is its own checkout and gets its own server and port. The existing worktree removal
  stops servers there, as today.
- **The dev command exits at once** (crash): Preview shows the crash, as today. The guard's poll sees no entry and
  denies with the "isn't up yet" text. The user can fix the command in the card or in Setup.
- **`lsof` missing or failing:** skip adoption and start our own.
- **Windows:** auto adoption is off. The guard and auto start still work (the CLI supports Windows; the app is
  macOS-only).
- **The port is taken by an unrelated process** (its folder is outside the checkout): don't adopt. Start our own; the
  dev server picks or fails on its port as it would anyway.
- **A user-pressed Start** behaves as today.

## Constraints

- No new dependencies. `lsof` is a system tool, called through `execFile` with a timeout and an overridable path for
  tests.
- Never kill or signal a process Shipline didn't start.
- The guard's poll is bounded (45 s) and only runs for matched commands in UI chats.
- The template change follows the versioning rules: known hashes regenerated, upgrade path unchanged.

## Verification

- **CLI:** the guard and dev-server tests above, plus the full `pnpm test:cli` (`publish.test` included).
- **UI:** typecheck, build, `format:check`, `pnpm a11y` (0 violations).
- **Packaged app:** `pnpm desktop:dist`, then `pnpm desktop:smoke` with the new dev-auto step.
- **Manual, in the installed app:**
  1. In an app-opened web repo, ask Claude to start the app. Preview opens with the URL, Claude says it's using
     Shipline's server, and only one server process runs.
  2. Start `npm run dev` yourself in a terminal first, then ask Claude. Preview shows "Adopted", Claude gets the URL,
     and ending the chat leaves your server running.
  3. A repo with no dev command: the card asks, you confirm, and Preview starts. The next chat in that repo doesn't ask.
  4. A repo with Shipline 3.x committed: Claude starts its own server, then Preview adopts it and opens.
  5. In a terminal `claude` session in a Shipline repo, `npm run dev` runs normally.

## Open Questions

- **Hook and stream timing:** the plan assumes the server sees the Bash tool_use, from the stream's assistant message,
  before or while the guard runs, so the guard's 45 s poll covers the dev server's start-up. If the stream delivers the
  tool_use only after the hook decides, the first attempt always gets "isn't up yet" and the retry gets the URL. The
  builder checks the order with a real chat and reports it. A safe fallback is already in the design.

## Amendments after the plan review (2026-12-15)

These were agreed with the user from `shipline-4-0-0-ui-fixes-d.review.md`. They override the text above where the
two differ.

1. **The pid of an adopted entry.** An adopted `dev-servers.json` entry stores the pid of the process **listening on
   the port**, as found by `lsof -nP -iTCP:<port> -sTCP:LISTEN -Fp`. `devServerFor()` drops entries whose pid is dead,
   so an adopted server that exits disappears from the guard's view by itself.
2. **The guard's wait.** At most **30 s** (every 500 ms, with an async `setTimeout` wait), under Claude Code's 60 s
   default hook timeout. Every "45 s" above means 30 s. The test shortens it with an env var
   (`SHIPLINE_DEV_WAIT_MS`).
3. **Two detections:**
   - **Inside the app or not:** the server's existing `desktop` start option (`startServer({ desktop: true })`, kept on
     the app object). Only when it is true does the dev-command resolution read the app-local override
     (`<store>/ui/dev-command.json`), and only then is the dev command saved there.
   - **Hook version of a committed repo:** the `package` field of `.shipline/bin/VERSION` (JSON), compared as semver.
     Below 4.0.0, or a missing or unreadable file, counts as old hooks: use the adopt-after path. Machine repos always
     count as current.
