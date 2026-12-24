# Shipline 4.2.0, plan 7: watch QA work, and a card for the project's commands

**Status:** Approved
**Stakes:** normal, with one sensitive part: a command saved on the card runs on this Mac (see Security)
**Release:** 4.2.0, on `release/4-2-0`, after plan 6.

## The request

From the first real project built with Shipline (Worklog):

> "when the qa runs the test cases, i would like the user to be able to see it perform them"

And "fix all" for the finding: Claude asked the user to copy the test and start commands into Settings, and to change one back after QA.

Decisions by the user:

- Watch QA in Shipline's **side panel**, not in a real browser window.
- QA always runs at **full speed**.
- The view doesn't open by itself: the task panel has a **Watch** button.
- When QA is done, the view shows the **result, failed cases first**. No replay and no recording.
- For a command case, the view shows the **output as it's printed**.
- The live picture is **Mac only** in 4.2.0. A paired phone shows the progress and the results.
- The QA command starts **its own copy of the app** for the run. Preview stays on the normal command.
- **Save** on the command card saves and lets Claude carry on.

Not changed, by the user's choice: the push guardrail, the number of test cases and the note above them.

## Problem and goal

QA drives a hidden window, so the user sees nothing until screenshots appear. And a project that needs special commands sends the user to
Settings twice.

**It worked when:**

1. During a run the task panel says "QA is running: 12 of 54", and Watch shows the page as QA uses it, with the steps ticking off.
2. The run isn't measurably slower with the view open, and nothing is captured with it closed.
3. In a project like Worklog the user never opens Settings for commands: one card, one click.
4. After a run with a QA command, that copy of the app is gone and Preview was never touched.

## Scope

**In:** run progress in the task panel; the live view; the QA command (`commands.qa`); the command card; the QA command in Settings.

**Out:** replay or video; slowing QA down; highlighting clicks; the live picture on a phone; stopping or pausing a run from the view; the card in
repos with a committed Shipline workflow (they keep Setup and `config.yml`, but a `qa` command there works); the card for a chat without a folder.

## Decisions

### 1. Run progress

- `test-cases.json` gets a top-level `lastRun`, written only by the runner: `{ total, done, current, passed, failed, notRun, ended }`. `ended` is null
  while the run goes and `"finished"` at its normal end; the counts are this run's own, not the file's totals. A fresh one
  (`done` 0, `current` null, `ended` null) is written right after the lock is taken, before the QA copy starts, then updated together with each
  case's status. `--round` with no ids doesn't touch it. The task folder is already watched, so the panel follows without a new channel.
- `tasks.mjs` adds `testCases.run`: `lastRun` with `state: "running" | "finished" | "interrupted"`, or null when there is none. Running: `ended` is null and
  the lock's process is alive. Interrupted: `ended` is null and it isn't, so a killed run is recognized too.
- `qa-run.lock` keeps `{ pid, at }` and adds the QA copy's `{ pid, started }` (decision 4).
- A case recorded as `running` is sent as `running` while a run is alive, and as `not-run` otherwise, as today.
- **Task panel:** while a run goes the Test cases section starts with "QA is running: 12 of 54" and a **Watch** button (Mac app only). The
  current case has a "Running" badge. On the phone: the same line and badge, no button.

### 2. Capturing the picture

- Tested on 23 December with the real hidden window: Chromium's screencast (`Page.startScreencast` over the CDP session the runner already
  uses) gave 86 frames for 80 actions, about 8 KB each, with no measurable slowdown, and the window stayed hidden.
- The runner and the server share a folder outside the task folder, so frames don't trigger the task watcher:
  `<store>/ui/qa-live/<task folder name>/`, mode 0700, files 0600.
  - `watching`: the server touches it each time the view asks for state. The runner captures only while it is less than 3 s old, checked
    every 500 ms.
  - `state.json`: `{ runPid, caseId, type, stepIndex, steps: [{ text, ok }], command, output, frame }`. `output` is the last 4,000 characters.
    Written when a step starts or ends, and at most every 200 ms for command output.
  - `frame.jpg`: the latest frame only, JPEG quality 60, at most 1280 x 800, at most 10 a second.
- All writes are atomic (temp file, then rename). The runner empties the folder at the start and removes it at the end and on a signal. A
  failure to capture or write never fails a case. The server touches `watching` only when the folder exists, so it never recreates it.
- When the view opens in the middle of a case, the screencast starts at once, so the current page shows without waiting for a change.

### 3. The live view

- A new side panel item `{ kind: 'qa', taskId }`, titled "QA", opened by Watch. It works in the compact, expanded and full panel.
- **Top:** "12 of 54", this run's passed and failed counts (from `run`, so a rerun starts at zero), and the current case's id and title.
- **Middle:** for a page case the picture, fitted to the width with its aspect ratio kept. For a command case, a terminal block with the command
  and its output, scrolled to the end.
- **Below:** the case's steps: done, failed or current.
- **States:** "Starting the app for QA..." while the QA copy starts; "Waiting for the page..." before the first frame; when the run ends, the
  result: counts and the case list from the Test cases section, failed cases first, then not run, then passed. If the run was interrupted, the
  same list with "The run stopped before it finished."
- The view is watch only: a click on the picture does nothing.
- The view asks for state every 250 ms while it is visible and the run is alive, and loads the picture when `frame` changes. Closing the tab,
  switching away or hiding the window stops the requests, and so the capture.
- **Accessibility:** the picture's text alternative is the current step. A polite live region announces a new case, not each step.

### 4. The QA command

- `commands.qa`: optional. "Starts a separate copy of the app for QA, for example with test data. Empty: QA uses the app in Preview."
- When it is set and the run has a page case, or a command that uses `$SHIPLINE_QA_URL`, the runner starts it once before the first case:
  through `$SHELL -c` (`cmd` on Windows) in the repo root, in its own process group, with `PORT` set to a free port. A command that sets its own
  `PORT` wins.
- **The address must belong to the copy.** The runner lists the ports the copy's own process group listens on (`lsof -a -g <group> -iTCP -sTCP:LISTEN`, as
  `listener()` in `dev-server.mjs` does by port). It takes the one the command printed, else `PORT`, else the only one, and uses it as
  `http://localhost:<port>` once it answers. Several ports with none printed: the cases are `not-run` and the reason names the ports. A printed
  address that isn't the group's own (for example "already running at http://localhost:3000") is never used, and Preview's address is refused.
  Without `lsof` the copy isn't used. The limit is 90 s.
- Before it starts, the command goes through the guardrails' Bash check (`bashDecision`), like the commands of a case. Anything but "allow" makes the
  cases that need it `not-run` with that reason. The same check runs when Claude proposes a QA command (Claude gets the reason, no card is shown) and
  when the card or Settings saves one (the reason shows at the field, nothing is saved), so a saved command isn't a surprise at run time.
- The copy gets the user's environment without `SHIPLINE_*` and `ELECTRON_RUN_AS_NODE`, plus `PORT`.
- **Ending it:** at the normal end and on a signal, the runner ends the process group (SIGTERM, then SIGKILL after 5 s). Every other exit, also a direct
  `process.exit`, goes through the `exit` handler, which kills the group and removes the live folder synchronously before it deletes the lock.
  After a SIGKILL of the runner, the next run ends the copy named in the lock, only when its pid and start time both match.
- If it exits or doesn't answer in time, the cases that need it are `not-run` with the reason "The QA command didn't start the app" and the last
  lines of its output. The runner never falls back to Preview: the point may be to protect real data. Some frameworks (Next.js) refuse a second copy
  from the same folder; the reason then shows their message, and Claude tells the user to stop Preview or to change the QA command.
- **Preview isn't started for QA.** Today's rule tells Claude to run `commands.dev` before QA when a page case needs it. With `commands.qa` set, Claude must
  not; the rule, `SKILL.md`, the contract and what `stage.mjs` prints at Verify all say so.
- Command cases get `SHIPLINE_QA_URL`: the QA copy's address, or Preview's when there is no QA command. `contracts/qa.md` tells QA to use it in API
  cases instead of a fixed address. With no address to give (nothing runs after the usual wait), such a case is `not-run` with the reason page cases
  get, never `failed`. With a QA command set, a command case that names Preview's address is `not-run`: "It uses the app in Preview, not the QA copy."
- **A limit, stated in the contract and in the field's help text:** the QA command isolates the app QA opens, not the other command cases. Those run
  in the user's normal environment, as today, after the user approved the list. The contract tells QA to give a case that would read or write the
  user's own data its own folder inside the command (for example `HOME="$(mktemp -d)" ...`).
- Detection never finds `commands.qa` and never touches it: "Detect again" and the refresh when a project is opened both carry it over
  (`refreshMachineData`), and saving only `qa` doesn't switch off the detection of the other commands.

### 5. The command card

- A new tool for app projects, `propose_commands`, next to `commit_workflow` in the relay: optional `test`, `lint`, `build`, `dev`, `qa` and
  a `reason` (one sentence).
- The card: "Commands for this project", the reason, one editable field per proposed command with its label, the saved value under a field that
  would replace one ("Now: npm start"), then **Save** and **Not now**.
- **Save** stores the fields through `setMachineCommands`; an emptied field keeps what is saved. Claude gets
  `{ result: "saved", commands }` with the values as saved, and carries on. **Not now** gives `{ result: "declined" }`: Claude goes on without
  them, says which checks didn't run, and doesn't ask again in that task.
- At least one non-empty command is needed, each is one line of at most 500 characters; otherwise Claude gets an error and no card is shown.
- It behaves like the other cards that wait for the user: it counts under Needs you, keeps the same time limit, and goes away if Claude stops.
- On a phone the card shows the commands and "Save these on your Mac", with Not now only.
- **When Claude uses it** (workflow rules): before the first `stage.mjs check` when no command is set or a set one can't work; and before QA when
  starting the app normally would read or change the user's real data. Claude must not ask the user to type commands into Settings.
- In `prompts.mjs` it is a kind of its own (`commands`): the relay lets the tool call through without a permission card, as it does for
  `commit_workflow`; the generic answer route (`POST /api/prompts/:id`) accepts only a refusal for it; a timeout, a stop, "deny all" and a
  replaced card answer `declined`, not a permission denial.
- **Only the card and Settings change the commands:** the guard also protects the project's `machine.json` from Claude's file tools and Bash. Today Claude
  may edit it without a question, for the test, lint and build commands too.
- `stage.mjs check` with no commands also prints that line in the app.
- The "Claude wants to start the dev server" card stays as it is.

### 6. Settings

Settings > Project > Commands gets a fifth field, "QA", with the help text from decision 4.

## Files to touch

Server and workflow (`packages/cli`):

- `templates/shipline/bin/qa-run.mjs` - modify: `lastRun`, live state and frames, the QA copy and its end on every exit, `SHIPLINE_QA_URL`
- `templates/shipline/bin/lib.mjs` - modify: `lastRun` in the cases' schema, the live folder's path, finding a local URL in output (moved from `dev-server.mjs`), `machine.json` among the protected store paths for Bash, the Verify text
- `templates/shipline/bin/guard.mjs` - modify: `machine.json` protected from the file tools
- `templates/shipline/bin/stage.mjs` - modify: the line `check` prints with no commands; no "start the dev app" hint when a QA command is set
- `templates/shipline/config.yml` - modify: `commands.qa`
- `templates/claude/skills/shipline-workflow/rules.md`, `SKILL.md`, `contracts/qa.md` - modify: when to propose commands, the QA command, `SHIPLINE_QA_URL`
- `src/ui/qa-live.mjs` - create: the two routes of the live view
- `src/ui/chat-routes.mjs` - modify: mounts them
- `src/ui/tasks.mjs` - modify: `testCases.run`, the `running` status
- `src/ui/dev-server.mjs` - modify: imports the moved URL helper
- `src/ui/relay.mjs`, `src/ui/prompts.mjs`, `src/ui/auth.mjs` - modify: `propose_commands`, its request route and its answer route
- `src/machine.mjs` - modify: the `qa` key, kept by "Detect again" and on reopening; the system prompt names the tool
- `src/ui/machine-routes.mjs` - modify: the check when Settings saves `qa`
- `src/setup-schema.mjs`, `src/install.mjs`, `src/ui/workflow-export.mjs` - modify: the `qa` key
- `src/known-hashes.json` - regenerate the 4.2.0 hashes; released ones don't change
- `test/qa-run.test.mjs`, `test/protected-paths.test.mjs`, `test/test-cases.test.mjs`, `test/machine.test.mjs`, `test/setup-schema.test.mjs`, `test/ui/relay.test.mjs`, `test/ui/tasks.test.mjs`, `test/ui/machine-routes.test.mjs` - modify
- `test/ui/qa-live.test.mjs` - create

Screens (`packages/ui/src`):

- `components/qa-live.tsx` - create: the live view
- `components/test-cases.tsx` - modify: the progress line, Watch, the Running badge, failed first (an option the live view uses)
- `components/task-panel.tsx`, `lib/review-panel.ts` - modify: the `qa` panel item
- `pages/chat/commands-card.tsx` - create; `pages/chat/decision-dock.tsx`, `pages/chat/timeline.ts` - modify: show it, name the tool call
- `pages/setup/machine-setup.tsx`, `pages/setup/config-form.tsx` - modify: the QA field
- `lib/api.ts`, `lib/types.ts` - modify

Other: `scripts/a11y.mjs`, `packages/desktop/scripts/smoke.mjs`, `packages/desktop/CHANGELOG.md`, `docs/usage.md`, `docs/configuration.md` - modify.

## Behavior and edge cases

- **Two chats, two runs:** the live folder and the lock are per task, so each view shows its own run.
- **A killed run:** `ended` stays null and the lock's process is gone, so the panel and the view say it was interrupted.
- **The case file changes during a run:** the runner stops with exit code 3, as today, and the copy and the live folder are gone.
- **A page case outside the app** stays `not-run`, as today; the QA copy isn't started for it.
- **The browser crashes in a case:** the case fails as today; the capture starts again with the next browser.
- **A fixed port already in use:** the QA copy exits, and the reason shows its own error.
- **A committed repo with older workflow files:** no `lastRun`, no Watch button; everything else as before.
- **Claude calls `propose_commands` while a card is open:** the new card replaces the old one, which answers `declined`.

## Constraints

- No new dependency. The UI stays under 450 KB (410.8 KB now).
- Node 18+ for the runner, no import from the server.
- Tests and checks never touch the user's `~/.claude`, Shipline settings or projects.

## Security

- **Assets and data:** frames and command output can show whatever the app under test shows. They stay on this Mac in the user's own store, readable
  only by them; only the last frame is kept, and it is removed when the run ends. A saved command runs with the user's rights.
- **Roles:** the user on this Mac may watch and save commands. A paired phone may see progress, results and the card, and may answer Not now. Claude may
  propose, never save: the guard refuses its writes to `machine.json`, with the file tools and with Bash.
- **Entry points:**
  - `GET /api/chats/:id/qa-live/:task` and `GET /api/chats/:id/qa-live/:task/frame` - session cookie, this Mac only (a phone gets 403). The task must be
    one of the project's task folders; no path comes from the request. The frame is sent as `image/jpeg` with `nosniff` and `no-store`.
  - `POST /api/commands/request` - the relay only: no `Origin`, the per-spawn secret, app projects only. It opens a card and saves nothing.
  - `POST /api/commands/answer` - session cookie and matching `Origin`. `save` is this Mac only; `decline` also from a paired phone.
- **What runs:** only the text the user saw and saved. The server saves what the card's fields contain, never the original proposal, and refuses control
  characters and line breaks. The card shows each command in full. The QA command also passes the guardrails' Bash check before each run.
- **Abuse limits:** 500 characters a command, five commands, one open card per chat; output 4,000 characters; 10 frames a second.
- **Secrets:** none added. The QA copy gets the user's environment without Shipline's own variables.
- **Left as a risk:** command cases other than the app QA opens run in the normal environment, after the user's approval, as today.
- **Acceptance checks:** a request without the cookie gets 401; from a phone the live routes and `save` get 403; a task name with `..` gets 404; a wrong relay
  secret gets 403; a declined card changes no file; a command with a line break is refused; an edit of `machine.json` by Claude is denied, by Edit, Write and Bash; the generic answer route can't save.

## Verification

- **Tests:** `lastRun` and `testCases.run` for a starting, running, finished, interrupted and second run; a QA command the guardrails would ask about is refused when proposed and when saved; nothing captured without a viewer; the live folder gone after a normal end and after a signal; the QA
  copy started once, given `PORT`, ended with its children on a normal end, a signal and exit code 3, `not-run` when it fails, and never replaced by Preview, also when the command prints Preview's address and exits; `ELECTRON_RUN_AS_NODE` not passed on; `SHIPLINE_QA_URL`; the card's save,
  decline, replace and phone rules; `qa` kept by "Detect again" followed by reopening the project; every acceptance check above.
- **Accessibility script:** the panel with a run, the live view in each state, the command card, in light and dark.
- **Desktop smoke:** a real run in the packaged app: frames arrive, the window stays hidden, no process is left.
- **Speed:** the same run with the view open and closed; under 10% difference.
- **By hand:** the next Worklog task. Claude shows the card, QA runs with Watch open, and the user's own Worklog settings are untouched.

## Alternatives considered

- **Show the real window:** the user chose the side panel; it can cover other work and a stray click breaks a case.
- **Screenshots on a timer:** they compete with the steps for the page. The screencast doesn't.
- **Send frames over the app's event stream:** they would reach every open page and phone. A request from the one open view doesn't.
- **Swap Preview's command during QA:** the user chose a separate copy.

## Shapes

Server and screens are built side by side against these. All paths are under `/api/repos/:repoId` like the chat's other routes.

- **Task view:** `testCases.run: null | { state: 'running' | 'finished' | 'interrupted', total, done, current: string | null, passed, failed, notRun }`. A case's
  `status` gains `'running'` (only while `run.state` is `running`; `counts.notRun` includes it).
- **`GET /chats/:id/qa-live/:task`** (`:task` is the task folder's name) answers `{ run, live }`, `run` as above. `live` is null when the runner has written
  nothing, else `{ phase: 'starting' | 'case', caseId, title, type, stepIndex, steps: [{ text, ok: boolean | null }], command, output, frame }`; `caseId`,
  `title`, `type` and `command` can be null, `frame` is a number that grows with each picture (0: none yet).
- **`GET /chats/:id/qa-live/:task/frame?n=<frame>`** answers the latest JPEG, 404 when there is none. `n` only avoids the browser's cache.
- **The card's prompt:** `kind: 'commands'`, `input: { reason, commands: { test?, lint?, build?, dev?, qa? }, current: { test, lint, build, dev, qa } }`.
- **`POST /commands/answer`** takes `{ promptId, action: 'save', commands }` or `{ promptId, action: 'decline' }` and answers `{ ok: true }`. A refused
  value answers 400 `bad-command` with `{ field, message }` in the error's details, and the card stays open.
- **Settings:** `MachineCommands` gains `qa`; saving a refused `qa` answers the same 400.

## Open questions

None. Decided by the user on 2026-12-23: command cases keep the normal home folder; QA isolates only the cases that need it.

## Review log

Round 1 (independent reviewer): changes needed (1 blocker, 6 majors, 3 minors, 2 dropped).

| ID | Severity | Finding | Response |
|---|---|---|---|
| R1-1 | blocker | The first printed URL can be Preview's own | Fixed: only a port the copy's process group listens on (Decision 4) |
| R1-2 | major | The QA command is erased when the project is reopened after "Detect again" | Fixed: carried over in both places (Decision 4) |
| R1-3 | major | The rules still start Preview before QA | Fixed: not with a QA command, in all four texts (Decision 4) |
| R1-4 | major | Claude can edit `machine.json` without the card | Fixed: protected by the guard, and the QA command passes the Bash check (Decisions 4 and 5) |
| R1-5 | major | Direct exits leave the copy and the last frame behind | Fixed: synchronous clean-up in the `exit` handler (Decision 4) |
| R1-6 | major | Command cases aren't isolated by the QA command | Fixed in part: the limit is stated, QA isolates such cases in the command, and Preview's address is refused. A separate home folder for every command case was the user's decision: no |
| R1-7 | major | Interrupted and finished runs look alike; counts mix rounds | Fixed: `lastRun` with its own counts and `ended` (Decision 1) |
| R1-8 | minor | Prompt code that needs a new kind isn't named | Fixed: Decision 5 |
| R1-9 | minor | `ELECTRON_RUN_AS_NODE` is passed on | Fixed: Decision 4 |
| R1-10 | minor | `$SHIPLINE_QA_URL` with no app is undefined | Fixed: `not-run` (Decision 4) |
| dropped | minor | Saving only `qa` stops detection | Fixed: Decision 4 |
| dropped | minor | `watching` could recreate the folder | Fixed: Decision 2 |

Round 2, same reviewer: all ten resolved; verdict `minor only`.

| ID | Severity | Finding | Response |
|---|---|---|---|
| R2-1 | minor | `lastRun` isn't written while the QA copy starts | Fixed: written right after the lock (Decision 1) |
| R2-2 | minor | A saved QA command can be refused only at run time | Fixed: the same check when proposed and when saved (Decision 4) |
