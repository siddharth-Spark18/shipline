# Shipline 3.1.0, release 2 of 4: Verify, running the app and the test plan

**Unnumbered, later (2026-12-07).** Not part of a numbered release yet; it is scheduled after the releases already planned.

**Status:** Approved

**Release:** 3.1.0 on `release/3-1-0`, after 3.0.0 ([standard path](shipline-3-0-0-standard-path.md) and [chat redesign](shipline-3-0-0-chat-redesign-ticket-picker.md)) has merged. **Note 2026-12-01:** the run-app section goes in the floating right card from 3.0.0's chat redesign (its Task, Changes and Documents sections), not a separate panel.
INTERFACE stays 3: the hooks' contract doesn't change. Templates do change, so `upgrade` brings them in.

**Parked direction (2026-12-02, not yet planned):** the user wants "a live URL for review" to mean Claude creating an
environment **separate from the developer's local one**, like a sandbox with its own database and services, not the
local dev server this plan runs. Deferred by the user ("leave that for now"). Before building 3.1.0, explore the
options with /ideate (for example git worktree plus a Docker Compose stack with a fresh database, devcontainers, or a
cloud preview), then re-plan this release.

**Background:**
- [simplify-standard-path note](../../.claude/research/simplify-standard-path-2026-11-27.md).
- [Usage evidence](../../.claude/research/2026-11-27-how-the-maintainer-uses-claude.md). "Run the server" and "restart
  the frontend" come up constantly; testing is done by hand, from a step-by-step test plan.

## Problem & Goal

The Verify step of the standard path asks the developer to check the work, but Shipline gives no help running the app.
Engineers start servers by hand, restart them after env changes, and ask Claude for a test plan in chat.

**Goal:**
- **Starting the app is one action:** a button in the UI, or Claude doing it in the terminal or the UI.
- **Several processes** (backend plus frontend) are handled.
- **The URL** is shown as a link.
- **Env changes** offer a restart.
- **Verify produces a test plan** the developer works through as a checklist. The results reach Claude automatically.

**Success:**
- On a repo with a `dev` script, Run app starts it and shows an Open link without any setup.
- On a two-process repo, both start and are each shown with their own status and output.
- Ticking a test step Fail and sending the results makes Claude start fixing it.

## Scope

### In

1. **Run configuration.** `config.yml` gets a `run:` list. Each entry is `{ name, command, dir?, url? }`, where
   `dir` is relative to the repo root and defaults to `.`, and `url` overrides the URL read from output. Example:

   ```yaml
   run:
     - name: api
       command: npm run dev
       dir: backend
     - name: web
       command: npm run dev
       dir: frontend
   ```

   Every entry starts together.
2. **Detection at `init`, and at `upgrade` when `run:` is missing.** `detect-commands.mjs` adds run detection:
   - **The root `package.json`:** the first script found among `dev`, `start` and `serve`, run with the lockfile's
     manager (`pnpm dev`, `npm run dev`, `yarn dev`, `bun run dev`).
   - **One folder level down,** for monorepos like `frontend/` and `backend/`: each folder with a `package.json` that
     has one of those scripts becomes an entry named after the folder.
   - **Other stacks:**
     - `docker-compose.yml` or `compose.yaml` → `docker compose up`;
     - `manage.py` → `python manage.py runserver`;
     - Rails: `bin/dev` if present, else `bin/rails server`;
     - `Procfile.dev` → each `name: command` line becomes an entry with that name. Blank lines and `#` comments
       are ignored.
   - **Nothing found:** `run: []`. Claude proposes a command at Verify and, after the developer confirms, adds it to
     `config.yml`. The edit goes through the normal agent-config ask rail, since `.shipline/**` is protected.
3. **Running the app in the UI.** The right-hand panel (the task panel area, available at any time in a chat, not
   only at Verify) gets an **App** section. It shows:
   - each run entry, with status: idle, starting, running, or exited with a code;
   - an **Open** link from the URL;
   - the last output lines, expandable;
   - **Run app** (all entries), **Stop** and **Restart**, both per entry and for all.
4. **Claude starting the app in a UI chat.** The permission relay's MCP server (`shipline_ui`) adds three tools:
   - `run_app`: starts all entries, or one by name;
   - `stop_app`;
   - `app_status`: entries with status, URL and recent output.

   They act on the same runs the App panel shows. They only run the commands in `config.yml` `run:`, never a
   free-form command. They're **auto-approved** by the UI server, so no permission card appears.
5. **Claude starting the app in the terminal.** The skill tells Claude to read `run:` and start each entry as a
   background command, then tell the developer the URLs.
6. **The URL.** The first `http(s)://` URL to `localhost`, `127.0.0.1`, `0.0.0.0` or `[::1]` that a process prints
   becomes its Open link. `0.0.0.0` is shown as `localhost`. An optional `url:` on a run entry overrides it.
7. **Lifecycle.**
   - Runs belong to the chat that started them, whether from the panel or by Claude.
   - They stop on Stop, on **End chat**, or when the UI server shuts down.
   - They keep running across steps.
   - Starting runs in a second chat of the same repo is allowed. A port clash shows up as that process exiting, with
     its output.
8. **Env changes.**
   - While any entry runs, the UI server watches `.env*` files (not recursively) in the repo root and in each entry's
     `dir`.
   - A change shows **"Env changed — Restart?"** in the App section, with a Restart button.
   - Nothing restarts on its own. Restart clears the notice.
   - This is a separate watcher, started when the first entry runs and stopped when none are running. It's
     independent of the task watcher in `watch.mjs`.
9. **The test plan in `verification.md`.**
   - At Verify, Claude writes a `## Test plan` section of checkbox items:

     ```
     - [ ] <step to perform>. Expected: <result>
     ```

   - The task panel shows them as a checklist, with **Pass/Fail** per item and an optional note on Fail. Results are
     written back into `verification.md`:
     - pass: `- [x] <text>`;
     - fail: `- [ ] <text> — FAIL: <note>`;
     - untested items stay as they were.
   - **Send results** posts one chat message: "Test plan results: N passed, M failed, K not tested. Failed: (2) <text>
     — <note>; …". Claude then fixes the failures and asks for a retest.
   - In the terminal, Claude lists the steps and the developer replies.
10. **The QA agent with the app.**
    - When the developer says yes to QA, Claude starts the app first if it isn't running: `run_app` in the UI, a
      background command in the terminal.
    - It then gives the QA agent the URLs and the test plan.
    - `qa-bug-hunter.md` is updated to use the URLs, and a browser when tooling exists; otherwise it says what it
      couldn't check.
11. **Setup.** The Detected commands section gets a run-list editor: add, edit or remove entries (name, command,
    folder, optional url). It's saved to `config.yml` the same way test, lint and build are.
12. **Docs and release.** `docs/usage.md` (the App panel, the test plan), `docs/configuration.md` (`run:`), the README
    feature list, and the CHANGELOG for 3.1.0.

### Out

- Opening the running app from the phone (the Open link is `localhost` on the computer).
- Seeding or sample data, and creating test users.
- Docker or service orchestration beyond running the configured commands.
- Tunnels and public URLs.
- PR follow-up (release 3), and posting to trackers (release 4).
- Restarting automatically on any file change.

## Surface Area

- **Config:** a new `run:` key. It's read by the UI server, the skill and Setup. It isn't read by any hook script.
- **CLI:** detection (`detect-commands.mjs`); `install`/`init` write `run:`; `upgrade` adds `run:` when it's missing;
  `setup-schema` and `yaml-emit` handle the list.
- **UI server:**
  - a new app runner (one per chat, using `shell.mjs` for spawning and killing);
  - new API routes and SSE events;
  - relay tools;
  - the `.env` watch;
  - parsing and writing the test-plan checklist;
  - posting the results message.
- **API** (served from the UI server; the UI and server ship together):
  - `GET /api/chats/:id/app` → `{ entries: [{ name, command, dir, status, exitCode?, url?, envChanged, tail: string[] }] }`
  - `POST /api/chats/:id/app/start` with `{ name? }`, plus `.../stop` `{ name? }` and `.../restart` `{ name? }`
  - SSE `app` events: `{ chatId, name, status?, url?, lines? }`
  - `GET /api/chats/:id/test-plan` → `{ items: [{ index, text, result: 'pass'|'fail'|null, note? }] }`
  - `PUT /api/chats/:id/test-plan` with `{ results: [{ index, result, note? }] }` writes `verification.md`;
    `POST /api/chats/:id/test-plan/send` posts the results message to the chat
- **MCP:** the `shipline_ui` server adds the tools `run_app` (`{ name? }`), `stop_app` (`{ name? }`) and `app_status`.
- **Output buffer:** the last 500 lines per entry, in memory. Each line is capped at 2,000 characters.

## Files to Touch

Paths are relative to the repo root.

**CLI and templates**
- `packages/cli/src/detect-commands.mjs`: **modify.** Add run detection as described in Scope item 2.
- `packages/cli/src/install.mjs`, `packages/cli/src/init.mjs`: **modify.** Write the detected `run:`; show it in the
  install summary.
- `packages/cli/src/upgrade.mjs`: **modify.** Add a detected `run:` block **at the end of `config.yml`** when the key
  is missing; print it; leave the rest of the file byte-for-byte unchanged.
- `packages/cli/src/setup-schema.mjs`: **modify.** Validate `run:`: non-empty unique `name`, non-empty `command`, a
  relative `dir` inside the repo, an optional `url` that starts with `http`.
- `packages/cli/src/yaml-emit.mjs`: **modify.** Emit the `run:` list.
- `packages/cli/templates/shipline/config.yml`: **modify.** Add a commented `run: []`.
- `packages/cli/templates/claude/skills/shipline-workflow/SKILL.md` and `rules.md` (Verify section): **modify.**
  - In the UI: use `run_app`/`app_status`. In the terminal: background commands.
  - The test plan format; Send results; starting the app before QA.
  - Proposing a run command when `run:` is empty.
- `packages/cli/templates/claude/agents/qa-bug-hunter.md`: **modify.** Use the given URLs and test plan.
- `packages/cli/src/known-hashes.json`: **modify.** Regenerate for 3.1.0.
- `packages/cli/package.json`, `packages/cli/CHANGELOG.md`: **modify.** Version 3.1.0.

**UI server**
- `packages/cli/src/ui/app-runner.mjs`: **create.** It owns its own registry of app runs and does the line
  splitting, the 500-line buffer, the 2,000-character line cap and the 100 ms SSE batching.
  - Per-chat app runs: start, stop and restart, all or by name.
  - Status, URL parsing, the 500-line buffer.
  - `stopChat(chatId)` and `stopEverything()`.
  - Spawning and killing through `shell.mjs`.
- `packages/cli/src/ui/shell.mjs`: **modify.** `startShell` gets two options: `{ capBytes: null }` (no output cap)
  and `{ track: false }` (not in the `!` runner's per-chat registry, so its Stop and `stopAll` never touch app runs).
  Defaults keep `!`-runner behaviour unchanged. Windows command quoting stays as `shell.mjs` does it today.
- `packages/cli/src/ui/chat-routes.mjs`: **modify.** The app routes and the test-plan routes.
- `packages/cli/src/ui/chat.mjs`: **modify.** End chat stops the chat's app runs; the test-plan results message is
  posted as a user message.
- `packages/cli/src/ui/relay.mjs`: **modify.** Add `run_app`, `stop_app` and `app_status`, which call
  `POST <relay url>/app` (see Relay tools) with a 30 s timeout.
- `packages/cli/src/ui/prompts.mjs`: **modify.**
  - The new `POST /api/repos/:id/relay/app` route.
  - In the `approve` handler, auto-allow `mcp__shipline_ui__run_app`, `stop_app` and `app_status` with no card.
- `packages/cli/src/ui/watch.mjs`: **modify.** The `.env*` watch while runs are active; emit `envChanged`.
- `packages/cli/src/ui/tasks.mjs`: **modify.** Parse `## Test plan` in `verification.md`, and write the results back.
- `packages/cli/src/ui/setup.mjs`: **modify.** Read and save the run list in the commands section.
- `packages/cli/src/ui/server.mjs`: **modify.** Stop all app runs on shutdown (add a closer).

**UI**
- `packages/ui/src/components/app-panel.tsx`: **create.** The App section: entries, status, Open link, output tail,
  Run/Stop/Restart, the env-changed notice.
- `packages/ui/src/components/test-plan.tsx`: **create.** The checklist with Pass/Fail, a note on fail, and Send
  results.
- `packages/ui/src/components/task-panel.tsx`: **modify.** Host the App section (always) and the test plan (when
  `verification.md` has one).
- `packages/ui/src/pages/setup/config-form.tsx`: **modify.** The run-list editor in Detected commands.
- `packages/ui/src/lib/api.ts`, `types.ts`, `queries.ts`, `events.ts`: **modify.** The app and test-plan calls,
  types and SSE `app` events.

**Tests** (in `packages/cli/test`)
- `ui/app-runner.test.mjs`: **create.**
  - Start, stop and restart, all and by name.
  - URL parsing, including the `0.0.0.0` → localhost display and the `url:` override.
  - Exit codes; the buffer cap; End chat and shutdown stopping runs.
  - Two entries at once.
- `fixtures/fake-dev-server.mjs`: **create.** Prints a URL, then keeps running; `--fail` exits 1.
- `detect-commands.test.mjs`: **modify.** Every detection rule, monorepo folders, and nothing found.
- `ui/relay.test.mjs`: **modify.** The three tools: they act on the panel's runs, are auto-approved, and refuse a name
  not in `run:`.
- `ui/tasks.test.mjs`: **modify.** Test-plan parsing and writing in the exact formats; the results message text.
- `ui/setup.test.mjs`, `setup-schema.test.mjs`, `yaml-emit.test.mjs`, `upgrade.test.mjs`, `install.test.mjs`:
  **modify.** `run:` validation, emission, detection at install and upgrade.

**Docs:** `docs/usage.md`, `docs/configuration.md`, `README.md`: **modify.**

## Relay tools

- **Route:** `POST /api/repos/<id>/relay/app`.
  - Authenticated like `/relay`, with the `X-Shipline-Relay` per-chat secret. The secret identifies the chat.
  - Requests with an Origin header are refused.
  - It doesn't use the browser-facing `/api/chats/:id/app/*` routes.
- **Request body:** `{ "action": "run" | "stop" | "status", "name"?: string }`.
- **Response:** either `{ "entries": [{ "name", "status", "exitCode"?, "url"?, "tail": [last 20 lines] }] }` or
  `{ "error": "message" }`. An unknown name, or an empty `run:`, returns an error that lists the valid names or says
  there's no run command.
- **The relay tools** return that JSON as the tool result text. The relay's request for these calls times out after
  30 s; `approve` keeps having no timeout.
- **Auto-approval.** Under `claude -p`, Claude Code asks for permission through `--permission-prompt-tool`. The
  existing `approve` handler resolves immediately with `allow` (`updatedInput` = the input), and shows no card, when
  `tool_name` is `mcp__shipline_ui__run_app`, `mcp__shipline_ui__stop_app` or `mcp__shipline_ui__app_status`.

## Test-plan write-back rules

- **`PUT /api/chats/:id/test-plan`** takes `{ results: [{ text, result: 'pass'|'fail'|null, note? }] }`.
  - The server matches each `text` against the current `## Test plan` items, after stripping any existing result
    suffix. For duplicate texts, the nth result matches the nth item with that text.
  - If any result's text no longer matches, the server writes nothing and returns `409 { error: 'test plan changed,
    reload' }`.
- **Notes** are collapsed to one line (newlines become spaces). They may contain `—`.
- **On read,** an item's note is the text after the **last** ` — FAIL: `. A checked `[x]` means pass.
- **Send results.** If Claude is mid-turn, the message is queued with the existing chat queue (C1). If the chat has
  ended, it's refused with "Continue the chat first".

## Behavior & Edge Cases

- **Empty `run:`.**
  - The App section says "No run command yet" and links to Setup.
  - `run_app` returns an error that tells Claude to propose a command.
  - In the terminal, Claude proposes one.
- **A process exits on its own**, for example a crash or a port in use: the status shows exited with its code; the
  output stays visible; Restart is offered.
- **No URL printed:** no Open link, unless `url:` is set.
- **Restart while starting:** stop it, then start it.
- **Stop:** the same tree kill as the `!` runner (`killProcessTree`, with a 5 s grace period).
- **`run_app` with a name not in `run:`:** refused with the list of valid names.
- **The test plan.**
  - Items outside `## Test plan` are ignored.
  - If Claude rewrites the section while results are partly entered, the UI reloads it. Results written before stay
    on unchanged lines (matched by text).
  - Send results with nothing ticked is disabled.
- **The `.env` watch:** only `.env`, `.env.*` and `*.env` in the watched folders. A change while nothing runs is
  ignored.
- **Non-UI (terminal) sessions:** no API involved; the skill handles it with background commands.

## Constraints

- The app runner and the relay tools are UI-server code (Node 22). No hook script changes, and Node 18 is
  unaffected.
- **Security:**
  - the tools run only the commands in `config.yml`, which is protected by the agent-config rail;
  - `dir` must resolve inside the repo;
  - nothing is exposed beyond `127.0.0.1`, and phone access doesn't proxy the app.
- **Performance:** output is buffered at 500 lines per entry; SSE sends batched lines (at most every 100 ms per
  entry).
- **Dependency:** 3.0.0 must have merged. It provides the steps, `verification.md` and the skill's `rules.md`.
- **Non-goals:** a process manager or container tooling; auto-restart on code changes (the dev servers' own watch
  mode handles that).

## Verification

- **Test suite:** the new and updated tests above; `npm test` and the UI typecheck green; CI including Node 18;
  `format:check` clean.
- **Manual:**
  - In the demo repo (`examples/todo-node`, which has no server): an empty `run:` shows the "No run command" state.
  - In a repo with a `dev` script: Run app → Open link → change `.env` → Restart offered → End chat stops it.

## Open Questions

- **Plan review** (`shipline-3-1-0-verify-run-app.review.md`): 3 must-fixes and the optional clarifications applied
  on 2026-11-30. The Success item "Claude starts fixing" is skill behaviour, so it's verified manually only.
- None from the interview. **Build-time decision to review in the diff:** the exact wording the skill uses for the
  test plan and for proposing a run command.
