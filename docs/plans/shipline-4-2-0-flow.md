# Shipline 4.2.0, plan 2: a shorter path, real QA, stricter plans and security rules

**Status:** Approved
**Stakes:** high (changes every committed repo's workflow files and the task manifest format; open tasks are migrated)
**Release:** 4.2.0 (plan 2 of 4: CLI retirement → **this plan** → customizable flow → more agents/skills). Built on branch
`release/4-2-0` on top of plan 1 (`docs/plans/shipline-4-2-0-cli-cleanup.md`, built, uncommitted).

## The request

> "customizable flow, skills addition, adding more agents, updating the workflow files, cleaning up the cli for now we don't need that anymore, updating or improving our current flow"

This plan covers "updating the workflow files" and "updating or improving our current flow". The user also accepted
folding in ideas from their personal Claude setup (`~/Projects/claude-setup/claude`): stricter planner rules, security
rules, and settling the clash between personal `~/.claude` routing and Shipline's agents in app chats.

Interview answers (the user's words where they added any):

- What bothers them today: plans too shallow, steps feel ceremonial, review is weak, and: *"i would like the qa agent to
  be more like a actual qa, which rights the test cases in parallel based on the plan and the feature requirement, and
  once the development is done and handed to the qa, it runs those scenarios and shows the evidences as passed and
  failed test cases."*
- `~/.claude` clash: Shipline's rules win inside a Shipline task; personal setup works as usual outside one.
- QA: test cases written right after plan approval, in parallel with the build; written scenarios run by the agent (no
  test code added to the repo); a failure goes back to build and the failed cases rerun; at most 3 fix rounds, then ask.
- Verify = QA runs the cases (no "run QA?" question). Evidence: screenshots for UI cases, command/API output, test name
  and result. Results shown in a Test cases view in the task panel.
- Cases stored as `test-cases.json` (for the app) plus a readable `test-cases.md`.
- Browser: Playwright driving a hidden window of the app's own Chromium (Electron) through `playwright-core`. After the
  peer review found that agent-written scripts would bypass the guardrails, the user chose: **cases are steps the runner
  runs** (no agent-written code); UI steps run in the app's Chromium, command/API/unit cases are commands the runner
  runs and captures, refusing anything the guardrails would deny or ask about. Evidence always comes from the runner.
  After the second review round (the runner would skip Claude Code's own permission prompt for commands), the user
  chose: **approve the list of commands once** before the first run; asked again if it changes.
- Committed repos: same rules and test-case files; UI cases run only when the app's browser is present.
- Steps: merge Explore into Plan, Test into Build, Self-review into Verify (QA and a reviewer in parallel). New path:
  **Understand → Plan → Build → Verify → Commit & PR → PR follow-up** (6 steps).
- Reviewer: fresh context, strongest model; *"finding can be shown in the chat content only in a tabular format"* (no
  app UI for findings).
- Planner: stakes, alternatives + assumptions, "decisions left to the builder" self-check, real interview rounds.
- Security: always-on core rules, stack rules by detected stack, a Security section in sensitive plans, an appsec
  checklist for the builder. Text adapted from the user's claude-setup files. Editable per repo like `rules.md`.
- Old 9-step tasks: mapped onto the new steps. Existing `rules.md`: replaced if unedited; if edited, merged with
  `(review)` markers and a one-time notice.
- Verification: a real UI task end to end, and a sensitive task that gets a Security section.

## Problem & goal

Today's path has 9 steps; three (Explore, Test, Self-review) rarely produce anything of their own. Plans leave design
choices to the builder. The self-review rubber-stamps. QA is optional, asked at the end, and checks criteria loosely with
no repeatable cases or visual evidence. App chats also load the user's personal `~/.claude`, whose routing can compete
with Shipline's agents.

**Goal:** a 6-step path where the plan is interviewed and self-checked, QA writes test cases while the code is built and
then runs them with evidence, a fresh-context reviewer runs alongside QA, security rules apply in every task, and the
developer sees passed/failed cases with screenshots in the task panel.

**Success criteria**

1. A new task shows 6 steps; `stage.mjs step explore|test|review` answers with the old-to-new mapping, not "unknown".
2. An open task made with the 9-step path opens in the app and in `stage.mjs status` on its mapped step and can finish.
3. After plan approval QA writes `test-cases.json`/`.md` in the task folder while the builder works; at Verify the
   runner sets every case to `passed`, `failed` or `not-run` (with a reason), with evidence it captured itself; UI cases
   have screenshots.
4. The task panel's Test cases view shows the counts and each case with its evidence; screenshots show inline (laptop
   and phone).
5. A failed case returns the task to Build; after the fix the failed cases rerun; after 3 rounds with failures left the
   developer is asked.
6. At Verify the reviewer (model `opus`) runs alongside QA with only the plan, brief, diff and case definitions, and its
   findings appear in the chat as a table; a fix it causes reruns the affected cases.
7. A plan has Stakes, Alternatives, Assumptions and (for a sensitive task) a Security section; the plan step asks the
   developer about every open design choice before asking for approval.
8. Session start names the security rule files for the repo's detected stacks; builder and reviewer read them.
9. In an app chat inside a task, the system prompt says Shipline's steps and agents take precedence over personal
   routing.
10. An unedited `rules.md` (committed or machine) becomes the new one; an edited one is merged with `(review)` markers
    and a notice.

## Scope

**In**

1. The 6-step path (steps, guidance, rules, skill, CLAUDE.md block, UI step list) and the migration of 9-step tasks.
2. QA: test cases written after approval, run at Verify by the agent, the `qa-run.mjs` runner with the app's Chromium,
   the fix-and-rerun loop, the Test cases view.
3. The desktop app's QA browser mode and bundling `playwright-core`.
4. The reviewer at Verify: fresh context, `model: opus`, findings as a chat table.
5. Planner rules: interview in the main conversation, stakes, alternatives, assumptions, the self-check.
6. Security: rule files (core, 8 stacks, appsec checklist, requirements interview), stack detection at session start,
   the Security section for sensitive plans.
7. The `~/.claude` precedence line.
8. `rules.md` and security-file migration for committed repos and the machine setup, with the notice.
9. New 4.2.0 template hashes.

**Out**

- Turning steps on/off, adding, reordering, run/ask/off per step, Plan review and Security review as optional steps,
  user agents as step agents, and editors in Settings for the security files: **plan 3**.
- New agents (security-reviewer, plan-reviewer, researcher) and a model choice per agent: **plan 4**. (The reviewer's
  `opus` here is fixed in its file.)
- Review findings in the app UI (the user wants them in chat only).
- Committing QA test code to the repo; Firefox/WebKit; QA in a terminal without the app (UI cases are `not-run`).
- The feedback-and-tune loop (later than 4.2.0).

## Surface area

- **Templates** (`packages/cli/templates`): the hook scripts' library and `stage.mjs`, a new `qa-run.mjs`, the
  workflow skill, `rules.md`, five agent files, new security files, the CLAUDE.md block. Everything here ships to
  committed repos and to the app's machine setup.
- **Server** (`packages/cli/src`): task view (step mapping, test cases), machine setup (security files, rules merge,
  notice), upgrade (rules merge for committed repos), hashes.
- **Desktop** (`packages/desktop`): QA browser mode in `main.mjs`; env for chats; `playwright-core` dependency.
- **UI** (`packages/ui`): step ids, Test cases section, rules notice.
- **Data:** task manifest version 2 → 3 (step ids); new task files `test-cases.json`, `test-cases.md`,
  `evidence/*`. No database.
- **API:** `GET /api/tasks` task objects gain `testCases`; the machine rules API gains `notice`. No new routes.

## Decisions

### 1. The steps

`STEPS` in `lib.mjs` becomes:

| id | name | document |
|---|---|---|
| `understand` | Understand | `brief.md` |
| `plan` | Plan | `plan.md` |
| `build` | Build | none |
| `verify` | Verify | `verification.md` |
| `pr` | Commit & PR | none |
| `followup` | PR follow-up | none |

- `MANIFEST_VERSION` becomes 3. New tasks are written as version 3.
- **Retired ids:** `explore → plan`, `test → build`, `review → verify` (`RETIRED_STEPS` in `lib.mjs`).
  `stage.mjs step <retired id>` moves to the mapped step and prints "`explore` is part of `plan` now".
- `understand` still can't be skipped. A small change still skips with a reason (Plan becomes a one-line plan; Verify
  is skipped with a reason, which also skips QA and the review).
- `stage.mjs check` stays a command; it is run at the end of Build (the Build section says so) and again at Verify by
  QA. The `Scope:` line is unchanged.
- The checks rows the task panel shows at the `test` step move to `build` (and stay under Verify's results when it ran
  there).
- The removed "always ask whether to run the QA agent" question goes; the four fixed questions are unchanged, and a
  fifth is added: `qa_commands` (Decision 4) in `FIXED_QUESTIONS`.

### 2. Migrating 9-step manifests

`migrateManifest(m)` in `lib.mjs` turns a version-2 manifest into version 3, in memory:

- `plan` = the old `plan` status, except: old `explore` current → `current` (the developer went back to explore), and
  old `plan` pending with old `explore` done → `current`.
- `build` = the old `build` status if old `test` is done or skipped; otherwise `pending` if old `build` is pending,
  else `current`.
- `verify` = the old `verify` status if old `review` is done or skipped; otherwise `pending` if old `verify` is pending,
  else `current`.
- `understand`, `pr`, `followup`: unchanged. A skip reason is kept on the step it belonged to; a retired step's reason
  is dropped.
- If this leaves more than one `current`, the first stays current and later ones become `pending`. If it leaves none
  and the task isn't complete or abandoned, the first non-done, non-skipped step becomes current.
- `answers`, `followup`, `checks`, `task`, `abandoned`, `complete` are carried over as they are.

Who calls it:
- `readManifest` (lib) returns the migrated manifest for a version-2 file. `stage.mjs` writes it back as version 3 on
  its next write. `listAllTasks` and the server's task view (`src/ui/tasks.mjs`) use it, so the app shows 6 steps for
  tasks of committed repos still on an older workflow.
- An older `stage.mjs` (a teammate's committed 4.1.0 workflow in a terminal) skips version-3 manifests: its
  `listAllTasks` ignores manifests that are neither version 2 nor have `stages` (checked: `lib.mjs:1205-1206`). That
  is accepted. The older `stage.mjs` tells a developer who resumes such a task "This task was started on a
  workflow from Shipline 2.x" (`stage.mjs:86,116`), which is misleading; the CHANGELOG says: "A teammate on an older
  committed workflow in a terminal can't resume tasks started or continued in 4.2.0; update the workflow so terminal
  and app agree."

### 3. QA: writing the cases

- **When:** right after the developer answers "Approve" to the plan question. The main conversation starts the
  `qa-bug-hunter` agent **in the background** (the Agent tool's `run_in_background`) in "write cases" mode, then starts
  the builder. For a small change (one-line plan), no cases are written.
- **Input:** the plan, `brief.md` (acceptance criteria), the wireframes if any, and the code it can read. It must not
  read the builder's work in progress (it writes cases from the requirements, not the code).
- **Output:** `test-cases.json` in the task folder, then `node .shipline/bin/stage.mjs cases` (Decision 5), which
  validates it and writes `test-cases.md` from it. Each case carries its runnable steps (Decision 5); QA writes no code.
- Every acceptance criterion is covered by at least one case; a criterion that can't be tested is listed as a case with
  status `not-run` and the reason. Cases include the plan's edge cases (empty, error, loading, permissions).

### 4. QA and review at Verify

- At Verify, the main conversation starts, **in parallel**: `qa-bug-hunter` in "run cases" mode and the `reviewer`
  (Decision 8). The reviewer gets the cases' **definitions** (what will be tested), not their results.
- QA runs `stage.mjs check` first (a failing check is reported and the task goes back to Build before any case runs).
  **Before QA starts**, the main conversation (not a subagent: autoDev reacts to the main chat's tool calls,
  `chat.mjs:351-360`):
  1. if a case has UI steps and no dev app is running, runs `commands.dev` through Bash once in an app chat: the guard
     denies its own copy and Shipline's Preview starts it (`guard.mjs:292-310`, the existing autoDev path);
  2. starts QA's **reconcile** pass (in the foreground): now that code exists, QA reads the diff and may change only
     each case's `target`s, `goto`/`expectUrl` paths and the test name inside a `unit` command, never `expected`,
     `criterion` or what a step checks. Each change is listed in `test-cases.json`'s `adjusted` array (`{ id, field,
     from, to }`) and shown in `test-cases.md`. A criterion the built code doesn't meet stays as written (it's a
     failure to report, not a case to rewrite);
  3. if any case has `command` steps, runs `stage.mjs cases --commands`, which prints the distinct command lines and
     records their hash, and asks the fixed question **"Run the test commands listed above?"** with AskUserQuestion,
     word for word, with the options "Yes, run them" (its `description` is the command list exactly as `--commands`
     printed it, one per line) and "Not yet". The app's question card shows that list, so what is approved is what was
     on the card (Decision 6). On "Not yet" the command cases stay `not-run` ("You didn't approve its commands") and the
     UI cases still run.
  Then QA runs `qa-run.mjs --all` **in the background** (the Bash tool's `run_in_background`; a run can take longer than
  the tool's 10-minute limit) and waits for it; QA never edits statuses or evidence itself. If a fix round changes a
  command, the runner refuses the changed set and the main conversation asks again.
- A `unit` command whose test runner reports **zero tests run** fails the case ("No test matched"); `qa-run.mjs`
  detects it from the exit code or, for the runners `detect-commands.mjs` knows (node --test, vitest, jest, pytest), the
  summary line.
- QA then writes `verification.md`: the counts, a table of cases (id, title, status), notes on each failure, and the
  developer's manual test plan.
- **Fix rounds:** any fix made at Verify, from a failed case **or** from a reviewer finding, goes back to Build
  (`stage.mjs step build`), is fixed with the builder, passes `check`, then returns to Verify and reruns
  `qa-run.mjs` on the failed cases, every case whose `area` (Decision 5) overlaps the files the fix changed (changed =
  `git status --porcelain --untracked-files=all` before and after the fix), and every case with no `area`; QA lists
  which it reran and why. Each return to Build is one round (`rounds` in `test-cases.json`, incremented by `qa-run.mjs
  --round`). The reviewer doesn't run again in later rounds. After round 3 with failures left, the main conversation
  asks the developer (AskUserQuestion: "Fix more", "Accept and continue", "Stop here").
- `not-run` cases don't trigger a round; they're listed for the developer with the reason.

### 5. `test-cases.json`

```
{
  "version": 1,
  "rounds": 0,
  "cases": [
    {
      "id": "TC-1",                          // TC-<n>, unique
      "title": "…",
      "criterion": "…",                      // the acceptance criterion or edge case it covers, as written
      "type": "ui" | "api" | "cli" | "unit",
      "area": ["src/export/**"],             // optional: repo globs this case exercises (for reruns)
      "expected": "…",                       // in words, for the developer
      "run": [ …steps, see below… ],
      "status": "not-run" | "running" | "passed" | "failed",   // written by qa-run.mjs only
      "reason": "…",                         // qa-run.mjs: why it failed or didn't run
      "round": 0,
      "evidence": [                          // written by qa-run.mjs only
        { "kind": "screenshot", "path": "evidence/TC-1-1.png", "caption": "…" },
        { "kind": "output", "command": "…", "exit": 0, "output": "…" },   // output: the last 4,000 characters
        { "kind": "step", "text": "click \"Export\"", "ok": true, "error": "…" }
      ]
    }
  ]
}
```

**Steps** (`run`), a closed set; anything else is rejected by the validator:

| step | fields | for |
|---|---|---|
| `goto` | `path` (relative to the dev app's URL, starts with `/`) | ui |
| `click` | `target` | ui |
| `fill` | `target`, `value` | ui |
| `press` | `key` (Playwright key name) | ui |
| `select` | `target`, `value` | ui |
| `expectText` | `text`, optional `target` | ui |
| `expectVisible` / `expectHidden` | `target` | ui |
| `expectUrl` | `path` | ui |
| `wait` | `ms` (at most 10,000) | ui |
| `shot` | `caption` | ui |
| `command` | `command` (one shell command line), optional `expectExit` (default 0), optional `expectOutput` (a substring, or `/regex/`), optional `timeout` (s, default 120, at most 600) | api, cli, unit |

- `target` is one of `{ "role": "button", "name": "Export" }`, `{ "label": "Email" }`, `{ "text": "…" }`,
  `{ "testId": "…" }` (Playwright's `getByRole`/`getByLabel`/`getByText`/`getByTestId`); no CSS or XPath, no script.
- A ui case's first step is `goto`. An `api` case is a `command` (for example `curl -sS …`); a `unit` case is a
  `command` that runs the specific test (for example `pnpm test -- -t "export"`).
- The file also has `"adjusted": [{ "id", "field", "from", "to" }]` (the reconcile pass's changes; empty at first).
- `stage.mjs cases` validates (schema, closed step set, ids unique, `evidence` paths relative and inside the task
  folder, at most 200 cases, at most 50 steps a case), prints the counts and writes `test-cases.md` (a summary line, then
  one `###` section per case: steps in words, expected result, status, evidence, screenshots as relative image links).
  An invalid file is reported with the first error and `test-cases.md` isn't rewritten.
- Agents write the definitions; only `qa-run.mjs` writes `status`, `reason`, `round`, `evidence` and `rounds` (QA's
  rules say so). An evidence file missing on disk is flagged on that case ("evidence missing") in the md and the
  view, without making the whole file invalid.
- No guard change is needed: the guard protects only `state/`, `approvals/` and `tasks/<slug>/manifest.json`
  (`guard.mjs:100-112`), so these files are already writable.
- The server's task view adds `testCases`: `{ rounds, counts: { passed, failed, notRun }, cases: [...] }` read and
  validated with the same validator (exported from `lib.mjs`), or `null` when there's no file, or `{ error }` when it's
  invalid. Screenshot paths are returned as absolute paths inside the task folder.

### 6. `qa-run.mjs` and the app's Chromium

- **Runner:** `node .shipline/bin/qa-run.mjs <id>…|--all [--round] [--task <dir>]` (the current task by default). It
  reads `test-cases.json` **once** into a snapshot, checks the command hash against that snapshot, and runs from it.
  After each case it re-reads the file and merges only that case's result fields (`status`, `reason`, `round`,
  `evidence`) by id, written atomically (`writeJson`); if a case's definition in the file differs from the snapshot it
  stops: "test-cases.json changed during the run". At the start of a run, a case left `running` by an interrupted run
  becomes `not-run`, reason "interrupted"; each case is marked `running` while it runs (shown as "not run" in the view).
  **One run at a time:** a run holds `qa-run.lock` in the task folder (`{ pid, at }`, created exclusively). A run that
  finds a lock whose pid is alive refuses ("A QA run is already going"); one whose pid is gone removes it and treats the
  `running` cases as interrupted. The lock is removed when the run ends.
- **In the app (machine setup):** `qa-run.mjs` runs through a wrapper like `stage.mjs`: `machinePaths()` gains
  `qaRun` (`<machine>/qa-run`), written by `materializeMachineSetup` with the same `wrapper()` env as `p.stage`
  (`ELECTRON_RUN_AS_NODE=1`, `SHIPLINE_MACHINE=1`, `SHIPLINE_HOME`; `machine.mjs:226-235`); `renderMachineText` rewrites
  `node .shipline/bin/qa-run.mjs` to it (next to the stage rewrite at `:116`, before the `.shipline/bin/` rule); and
  `renderSettings` maps the `qa-run.mjs` allow rule to the wrapper (as it does for stage at `:171-175`).
- **Command steps:** run only when **the developer approved this exact set**: `commandsHash` = sha256 of the sorted,
  distinct command lines of all cases. `stage.mjs cases --commands` prints the list and writes the hash of exactly that list
  to the manifest (`qa_commands_shown = { commandsHash, at }`; `stage.mjs` is the manifest's writer).
  `record-answer.mjs`, when it records the "Run the test commands listed above?" answer (a new fixed question,
  `qa_commands`, step `verify`), takes the "Yes, run them" option's `description` from the call's `tool_input` (what
  the card showed), splits it into lines, hashes them the same way, and records the answer only if that hash equals
  `qa_commands_shown.commandsHash` (otherwise it records nothing and prints "The command list on the question doesn't
  match the cases: run `stage.mjs cases --commands` again"). It stores the hash: `answers.qa_commands = { answer, at, commandsHash }` in the manifest (which the guard
  protects). The runner runs command steps only if that answer is "Yes, run them" and its hash equals the current one;
  otherwise those cases are `not-run`, reason "The test commands changed or weren't approved: ask again". Then each
  command is also checked with the guard's own Bash decision (`bashDecision(command, ctx)` in `lib.mjs`: the rails,
  the store protection `bashReachesProgress` and the credential checks, moved from `guard.mjs` unchanged; the
  UI-chat dev-server deny stays in the guard). `deny` or `ask` → `not-run`, reason "Needs your OK: <rail reason>. Run
  it yourself or change the case." `allow` → run with `/bin/sh -c` (Windows: `cmd /c`) in the repo root, its own
  process group, the step's timeout; exit code and the last 4,000 characters of stdout+stderr become evidence; pass =
  exit matches and `expectOutput` (if any) is found. A timeout kills the group and fails the case.
- **UI steps:**
  1. **Base URL:** `devServerFor(root)`; if none, wait up to 90 s for one to appear (Preview may be starting). Still
     none → every UI case `not-run`, reason "No dev app: start it from Shipline's Preview (or set commands.dev)".
     `qa-run.mjs` never starts a dev server itself.
  2. **Browser:** needs `SHIPLINE_DESKTOP_RUNTIME` (the app's executable, set by `main.mjs:79`) and
     `SHIPLINE_QA_PLAYWRIGHT` (new: the absolute path of the app's bundled `playwright-core`). Missing (a terminal
     without the app) → `not-run`, reason "UI cases run in the Shipline app". Otherwise it imports `playwright-core` from
     that path and calls `_electron.launch({ executablePath: runtime, env })` where `env` is `process.env` **without
     `ELECTRON_RUN_AS_NODE`** (the app's `node` shim sets it: `accounts.mjs:171`, `machine.mjs:234`) and without
     `SHIPLINE_HOME`, `SHIPLINE_DESKTOP_HOME` and other `SHIPLINE_*` variables; then it adds `SHIPLINE_QA_BROWSER=1`,
     `SHIPLINE_QA_PARENT=<its own pid>`, and in dev `SHIPLINE_QA_APP` (the test's stubbed launcher asserts all three). It takes
     `firstWindow()`, sets 1280×800, and runs the steps; each step has a 15 s timeout, a case at most 120 s.
  3. Each step is recorded as `step` evidence (ok or the error); `shot` saves `evidence/<id>-<n>.png`. The first failed
     step fails the case and stops it (a final screenshot is taken on failure).
  4. One browser per run, a fresh page per case; closed at the end.
- `qa-run.mjs` has no dependencies of its own; `playwright-core` is only imported from the app's path.
- **Permission:** pre-allowed like `stage.mjs` (`settings-hooks.json` and the machine settings). Without a prompt it
  runs only the closed UI step set; commands run only as the set the developer approved, and still pass the guard's
  check.

**Desktop QA mode:** the app's entry becomes a small module, `packages/desktop/src/entry.mjs` (`package.json` `main`),
that imports `./qa-browser.mjs` when `SHIPLINE_QA_BROWSER=1` and `./main.mjs` otherwise (dynamic imports, so none of
`main.mjs`'s static imports run in QA mode). `qa-browser.mjs`:
- `app.setPath('userData', <a new temp folder>)` (removed on quit), no server, no tray, no menu, no update check, no
  dock icon (`app.dock.hide()`), no machine setup;
- one `BrowserWindow` with `show: false`, `paintWhenInitiallyHidden: true`, `webPreferences: { partition: 'qa-<random>'
  (not persisted), sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false }`, no
  preload, loading `about:blank`;
- `window-all-closed` quits; it also quits when its parent process is gone (it checks `SHIPLINE_QA_PARENT`, the
  runner's pid, every 2 s), so a killed run leaves no hidden instance;
- at start it deletes leftover `shipline-qa-*` temp folders older than an hour.
The QA instance never sees the app's own windows, data or tokens.
- **Dev builds:** when the runtime is a bare Electron binary (`electron .` in development), `main.mjs` also sets
  `SHIPLINE_QA_APP` to the app folder and the runner passes it as `args` to `_electron.launch`; in the packaged app it
  isn't set and nothing is passed.

- `playwright-core` moves from the root devDependencies to `packages/desktop` dependencies (same version), so
  `dist.mjs` bundles it; `main.mjs` sets `SHIPLINE_QA_PLAYWRIGHT` to its resolved folder.
- **Spike first:** before anything else in this plan, the builder checks, with the **packaged** app (`pnpm
  desktop:dist`), from a script run through the app's own `node` shim (so `ELECTRON_RUN_AS_NODE=1` is set, as in a chat)
  and with the env stripping above: `_electron.launch` opens QA mode, loads a real localhost page, sets 1280×800, and
  the screenshot is not blank (more than one distinct colour). If any part fails, stop and report; don't switch approach.

### 7. Test cases view

- A **Test cases** section in the task panel's Overview, under the step list, shown once `testCases` isn't null:
  - a header "Test cases" with counts as badges: `N passed`, `N failed`, `N not run`, and "round N" when rounds > 0;
  - one row per case: id, title, a status badge, type; a row expands (button, `aria-expanded`) to the criterion, steps,
    expected, reason, and its evidence: screenshots as images (`api.rawFileUrl(path)`, max width of the panel, click
    opens it in the review panel like other files), command output in a `<pre>` (mono, scrolls) with its exit code, and
    the steps as a list with a check or a cross;
  - `{ error }` shows "test-cases.json couldn't be read: <error>" in the muted style.
- Also on the phone (same component). It follows the existing task panel components and BoardUI's look (the design
  language memory): quiet borders, small badges, no new colors beyond the existing success/destructive/muted tokens.
- `test-cases.md` appears in Documents like other task files (it's a task-folder file).

### 8. The reviewer at Verify

- `reviewer.md` gets `model: opus` in its frontmatter.
- It's given only: the task folder path, the plan path, the base branch. It reads `plan.md`, `brief.md`, the case
  definitions in `test-cases.json` (not their results: QA runs at the same time), the diff (`git diff $(git merge-base <base> HEAD)`) **and the
  untracked files** (`git status --porcelain --untracked-files=all`; nothing is committed before Commit & PR), the security core and the stack files named
  at session start. The main conversation passes no summary of its own work.
- It reports findings as a markdown table: `# | Severity (blocker/major/minor) | File:line | Finding | Failure
  scenario`. It reports "No findings" when there are none. It never edits.
- The main conversation shows the table in chat as it came, fixes blockers and majors through a fix round (Decision 4:
  back to Build, `check`, then the affected cases rerun), and says which minors it fixed or left and why. The reviewer
  runs once per task, at the first Verify.

### 9. Planning

- The interview moves to the main conversation (a subagent can't ask the developer): the Plan section of `rules.md`
  says to ask a few related questions at a time with AskUserQuestion, read the answers, follow up, and never fill a gap
  with a guess; check the brief and the code before asking.
- The plan document gains, in this order after the scope: `Stakes: high | normal` with the one-line reason (high: data
  migrations, deletion, auth, permissions, payments, public APIs, hard to roll back), `## Alternatives considered`
  (and why they lost), `## Assumptions`, and for a sensitive task `## Security` (Decision 10).
- **Self-check before approval:** re-read the plan as the builder with no chat memory; every design choice left open
  (which file or layer, a data shape, an API path or response, a new dependency, behaviour on an edge case or error)
  becomes a question to the developer before the approval question. Strict when the task touches data, an API, auth
  or more than one layer; light for small single-layer UI work.
- The `planner` agent drafts the plan from the interview's answers (the main conversation passes the brief path and
  the answers); its file says it never decides an open question itself and returns open questions instead.

### 10. Security

Files (all editable, under `.claude/skills/shipline-workflow/security/` in a committed repo):

| file | from (user's claude-setup) | used by |
|---|---|---|
| `core.md` | `rules/security-core.md` | builder and reviewer, every task |
| `stack-aws-s3.md`, `stack-express.md`, `stack-fastapi.md`, `stack-firebase.md`, `stack-llm.md`, `stack-nextjs.md`, `stack-spa.md`, `stack-supabase.md` | `rules/stack-*.md` | builder and reviewer, when detected |
| `appsec-checklist.md` | `skills/appsec-core/SKILL.md` (body) | builder, when the plan has a Security section |
| `requirements.md` | `skills/security-requirements/SKILL.md` (body) | the plan step's interview for sensitive tasks |

- Adapted: references to the user's personal agents, skills, `~/.claude` paths, `AskUserQuestion` routing and frontmatter
  are removed or reworded for Shipline (for example "feature-builder" → "the builder"). Content otherwise kept.
- **Detection** (`detectStacks(root)` in `lib.mjs`, used by `session-start.mjs`): from the `package.json`
  dependencies and devDependencies of the repo root and of the folders one level under `packages/`, `apps/` and
  `services/` (monorepos), `pyproject.toml`/`requirements.txt`, and config files:
  - `next` → nextjs; `express` → express; `@supabase/*` or a `supabase/` folder → supabase; `firebase`,
    `firebase-admin` or `firebase.json` → firebase; `@aws-sdk/client-s3` or `aws-sdk` → aws-s3;
    `fastapi` in the Python files → fastapi; `openai`, `@anthropic-ai/sdk`, `anthropic`, `ai`, `langchain`, `@langchain/*`
    → llm; `react`, `vue`, `svelte` or `vite` without `next` → spa.
  - Session start prints: "Security rules: `<core path>`, plus `<stack paths>` (detected: Next.js, Supabase)". No
    stack → only core.
- **Sensitive task:** the Plan section says a task touching auth, user data, uploads, payments, webhooks, admin,
  external API calls or LLM features gets the `requirements.md` interview and a `## Security` section; otherwise one
  line "Security: no sensitive surface — <reason>".
- `builder.md` reads core and the stack files; with a Security section, also `appsec-checklist.md`, and lists residual
  risks in its report. `reviewer.md` checks the diff against core and the stack files.
- **Machine setup:** the files live in `<machine>/security/`, and every `skills/shipline-workflow/security/*` entry of
  the plugin is overridden with the `<machine>/security/` text, like `rules.md` (`machine.mjs:309`; the plugin is
  otherwise built from the shipped templates at `:306-308`). `renderMachineText` rewrites `.claude/skills/shipline-workflow/security/` to that
  folder. Written when missing; on later launches replaced when unedited (equal to the rendering of a known shipped
  text), kept when edited.

### 11. `~/.claude` precedence

The CLAUDE.md block (and so the machine system prompt) gains one line:
"Inside a Shipline task, its steps, agents and questions take precedence over any personal agent routing or workflow
(for example from `~/.claude`). Personal rules that don't conflict, such as security or style rules, still apply.
Outside a task, use your personal setup as usual."

### 12. `rules.md` migration

The shipped `rules.md` gets six sections (Understand, Plan, Build, Verify, Commit & PR, PR follow-up) with the new text
(Plan includes exploring the code; Build ends with `check`; Verify is QA + review). Two released texts exist: 3.0.0
(`4c257ae5…`) and 3.1.0 (`24ec0fc1…`, unchanged since).

- `src/rules-migration.mjs` (new): `mergeRules(userText, oldDefault, newDefault)` → `{ text, merged: bool }`:
  - user text equal to `oldDefault` → `newDefault`, `merged: false`;
  - otherwise: start from `newDefault`. For each new step's section, if the user's same-named section differs from the
    old default's, the new section becomes the user's text followed by `### New in 4.2.0 (review)` and the new default
    text. For each retired section (Explore → Plan, Test → Build, Self-review → Verify) the user edited, its text is
    appended to the target section under `### From your old rules (review)`. Sections the user added (other headings)
    are appended at the end as they were. Retired sections left at default are dropped. `merged: true`.
  - Section text is compared after trimming trailing whitespace and normalizing line endings.
- `src/released/rules-3.0.0.md` and `rules-3.1.0.md` (new): the released texts verbatim, from git (`git show
  <commit>:packages/cli/templates/claude/skills/shipline-workflow/rules.md`); a test checks each hash against
  `known-hashes.json`. `oldDefault` is the one matching the hash recorded for `rules.md` in the repo's `VERSION`
  (committed repos); the machine setup (4.0.0+) uses 3.1.0.
- **Committed repos:** `upgrade.mjs` handles `rules.md` with `mergeRules` instead of keeping an edited file as is; the
  merged file is recorded by the shipped file's hash (so a later upgrade still sees it as edited). The upgrade result
  lists "rules.md: merged with your edits; look for (review)".
- **Machine setup:** `materializeMachineSetup` compares `<machine>/rules.md` with `renderMachineText(rules-3.1.0)`.
  Equal → replaced. Different → `mergeRules` on the rendered texts, and writes `<machine>/rules-notice.json`
  (`{ version: "4.2.0", at }`). The plugin copy is refreshed.
- **Notice:** the machine rules API (the one Settings reads to edit rules) returns `notice: { version }` while that file
  exists; Settings shows a banner above the rules editor: "Shipline 4.2.0 merged its new step rules into your edited
  rules. Sections marked (review) need a look." with a Dismiss button, which deletes the file (`POST` the existing rules
  route, `PUT /api/machine/settings` with `dismissNotice: true`).

## Files to touch

**Templates** (all get new 4.2.0 hashes; remove the unshipped 4.2.0 entries plan 1 added before rerunning
`hash-templates.mjs`, per plan 1 Decision 6)

- `packages/cli/templates/shipline/bin/lib.mjs`: **modify**. `STEPS`, `RETIRED_STEPS`, `MANIFEST_VERSION` 3,
  `migrateManifest`, `readManifest` migrating, `DEFAULT_STEP_GUIDANCE`, `validateTestCases`, `renderTestCasesMd`,
  `detectStacks`, `bashDecision` (the guard's Bash checks, moved here unchanged in behaviour).
- `packages/cli/templates/shipline/bin/stage.mjs`: **modify**. `qa_commands` in `QUESTION_LABEL` (`:185`). Retired-id handling in `step`; the `cases` command;
  writes version 3; the step guidance lines. The `Dev app running at` line stays at `verify` only.
- `packages/cli/templates/shipline/bin/qa-run.mjs`: **create**. Decision 6.
- `packages/cli/templates/shipline/bin/guard.mjs`: **modify**. Calls `lib.mjs`'s `bashDecision` instead of its inline
  Bash checks (no change in behaviour; the existing guard tests must pass unchanged).
- `packages/cli/templates/shipline/bin/record-answer.mjs`: **modify**. The `qa_commands` answer with `commandsHash`.
- `packages/cli/templates/shipline/bin/session-start.mjs`: **modify**. The security rules line (Decision 10).
- `packages/cli/templates/settings-hooks.json`: **modify**. Allow `qa-run.mjs` like `stage.mjs`.
- `packages/cli/templates/claude/skills/shipline-workflow/SKILL.md`: **modify**. The 6-step table and text, QA and
  review at Verify, the planning interview, security files, `qa-run.mjs`, `stage.mjs cases`.
- `packages/cli/templates/claude/skills/shipline-workflow/rules.md`: **modify**. Six sections (Decision 12).
- `packages/cli/templates/claude/skills/shipline-workflow/security/*.md`: **create**. The 11 files of Decision 10.
- `packages/cli/templates/claude/agents/planner.md`, `builder.md`, `reviewer.md`, `qa-bug-hunter.md`: **modify**.
  Decisions 3, 4, 8, 9, 10. (`wireframe-proposer.md` unchanged.)
- `packages/cli/templates/claude-md-section.md`: **modify**. The step list and the precedence line (Decision 11).

**Server and package**

- `packages/cli/src/ui/tasks.mjs`: **modify**. Migrated steps in the view; `testCases`.
- `packages/cli/src/ui/usage/attribute.mjs`: **modify**. Accept version 2 and 3 manifests (through `migrateManifest`;
  `:49` checks `version !== 2` today); map retired step ids in `step_log` entries with `RETIRED_STEPS`.
- `packages/cli/src/ui/usage/report.mjs`: **modify**. Rank steps by the new `STEP_IDS` after mapping retired ids
  (`:468`).
- `packages/cli/src/machine.mjs`: **modify**. The `qa-run` wrapper, its rewrite and settings mapping (Decision 6);
  security files, the `security/` rewrite, the rules merge and notice, the
  `AGENTS`/rewrite list if agent text changes, the machine settings allow rule for `qa-run.mjs`.
- `packages/cli/src/rules-migration.mjs`: **create**. `mergeRules`.
- `packages/cli/src/released/rules-3.0.0.md`, `rules-3.1.0.md`: **create**. Verbatim.
- `packages/cli/src/upgrade.mjs`: **modify**. `rules.md` via `mergeRules`; the result line.
- `packages/cli/src/ui/machine-routes.mjs`: **modify**. `GET /api/machine/settings`'s `rules` entry gains
  `notice: { version } | null` (`rulesOf`, `:63`); `PUT /api/machine/settings` accepts `dismissNotice: true` at the top
  level of its body (deletes `rules-notice.json`; other fields optional).
- `packages/cli/src/known-hashes.json`: **modify**. Regenerated.
- `packages/cli/package.json`: **modify** only if `files` needs `src/released` (it lists `src`, so likely no change).

**Desktop**

- `packages/desktop/src/entry.mjs`: **create**. The entry that picks QA mode or the app.
- `packages/desktop/src/qa-browser.mjs`: **create**. QA mode.
- `packages/desktop/src/main.mjs`: **modify**. `SHIPLINE_QA_PLAYWRIGHT`; `SHIPLINE_QA_APP` in dev.
- `packages/desktop/package.json`: **modify**. `playwright-core` dependency; `main` → `src/entry.mjs`.
- `package.json` (root): **modify**. `playwright-core` stays for the a11y script (it already is a root devDependency);
  no change unless the versions must match.
- `pnpm-lock.yaml`: **modify**.

**UI**

- `packages/ui/src/lib/stages.ts`: **modify**. Six ids.
- `packages/ui/src/lib/types.ts`: **modify**. `TestCases` types; rules `notice`.
- `packages/ui/src/components/task-panel.tsx`: **modify**. Checks rows at `build`; the Test cases section.
- `packages/ui/src/components/test-cases.tsx`: **create**. The section (Decision 7).
- `packages/ui/src/pages/settings/settings-page.tsx`: **modify**. The rules notice banner.
- `packages/ui/src/lib/api.ts`: **modify**. Dismiss notice.

**Tests and checks**

- `packages/cli/test/steps.test.mjs`, `stage-lifecycle.test.mjs`, `status.test.mjs`: **modify**. 6 steps, retired ids, `migrateManifest` table (every case of Decision 2).
- `packages/cli/test/test-cases.test.mjs`: **create**. Validator, `stage.mjs cases`, the md rendering, the server's
  `testCases`.
- `packages/cli/test/qa-run.test.mjs`: **create**. Command cases: pass, wrong exit, `expectOutput` (substring and
  regex), timeout kills the group, a denied and an asked command → `not-run`; output capped; UI cases without the app
  env → `not-run`; no dev app → `not-run` after the wait (the wait as a parameter); `--round` increments; the env passed
  to the launch has no `ELECTRON_RUN_AS_NODE` (a stubbed launcher). The real browser is covered by the spike and the
  end-to-end check.
- `packages/cli/test/steps.test.mjs` (where the record-answer tests live) and `qa-run.test.mjs`: **modify**/**create**. `qa_commands` with the
  hash; a changed command set after approval → runner refuses.
- `packages/cli/test/guard-actions.test.mjs`, `rails.test.mjs`: **unchanged**, must pass (they cover `bashDecision`
  through the guard).
- `packages/cli/test/rules-migration.test.mjs`: **create**. Unedited, edited section, edited retired section, added
  section; the 3.1.0 hash.
- `packages/cli/test/ui/usage-attribute.test.mjs`: **modify**. A v3 task is attributed; old `explore`/`test`/`review`
  log entries fold into plan/build/verify.
- `packages/cli/test/machine.test.mjs` (also: the `qa-run` wrapper runs in machine mode and finds the task),
  `upgrade.test.mjs`, `known-hashes.test.mjs`, 
  `test/ui/machine-routes.test.mjs`: **modify**. Security files,
  rules merge and notice, the new hashes.
- `packages/cli/test/session-start.test.mjs`: **modify**. `detectStacks` and the line.
- `scripts/a11y.mjs`: **modify**. A task with `test-cases.json` (passed, failed with a screenshot, not-run), expanded;
  the rules notice banner; desktop and phone.
- `packages/cli/CHANGELOG.md`, `packages/desktop/CHANGELOG.md`: **modify**. 4.2.0 entries.
- `docs/usage.md`, `docs/configuration.md`, `README.md`: **modify**. The 6 steps, QA, security files.

## Alternatives considered

- **Keep 9 steps and make each produce output:** rejected by the user (they chose to merge).
- **Drop code review entirely / keep it as its own step:** the user chose to fold it into Verify, in parallel with QA.
- **Playwright's own Chromium bundled** (+~300 MB universal dmg) or **downloaded on first use:** rejected for the app's
  own Chromium (a few MB).
- **Step-by-step browser commands** driven live by the agent: rejected; saved cases rerun identically after a fix.
- **Agent-written Playwright scripts** (the first draft): rejected after peer review, because a pre-allowed runner would
  run arbitrary Node outside the guardrails, and evidence for command cases would be agent-written.
- **One strict markdown file for cases:** rejected for JSON + rendered markdown (reliable for the app).
- **Not loading `~/.claude` in app chats:** rejected; it loses the user's own rules.
- **Close old tasks** like the 3.0 upgrade did: rejected; they're mapped.

## Assumptions (checked where noted)

- `_electron.launch` can drive the packaged, unsigned app (no fuses are set: checked, no fuse config in
  `packages/desktop`). Verified by the spike before building the rest.
- Everything the app starts inherits `SHIPLINE_DESKTOP_RUNTIME` (`main.mjs:79` sets it on `process.env` before the
  server's `utilityProcess.fork`; checked).
- The server serves task-folder files including subfolders by absolute path (`resolveRequested` → `resolveInsideStore`,
  `tasks.mjs:638-648`; checked) so screenshots work on the laptop and phone with the existing auth.
- Claude Code agents accept `model: opus` in frontmatter.
- An older `stage.mjs` ignores version-3 manifests (`lib.mjs:1205-1206`; checked).

## Behavior & edge cases

- **No acceptance criteria** in the brief: QA writes cases from the plan's behaviour and edge cases, and says so in
  `test-cases.md`'s summary.
- **QA still writing when Build ends:** the main conversation waits for the background QA agent before Verify.
- **Plan changed after cases were written** (the developer asked for a change at Build): the main conversation reruns
  "write cases" for the changed parts; QA updates or adds cases, keeping ids of unchanged ones.
- **No dev app after 90 s:** UI cases `not-run` with that reason.
- **The QA browser crashes or a step times out:** that case `failed` with the error; the runner relaunches the browser
  for the next case.
- **A command case would need a prompt** (for example a deploy or a package install): `not-run` with the rail's reason;
  the developer sees it in the list.
- **Invalid `test-cases.json`:** `stage.mjs cases` prints the error; the agent fixes it; the panel shows the error line.
- **Committed repo in a terminal:** cases are written and non-UI cases run; UI cases `not-run`.
- **Small change:** Verify skipped with a reason; no cases, no review.
- **Retired id from an old habit** (`step test`): mapped, with the note; never an error.
- **A 9-step task with `test` current:** becomes Build current (Decision 2).

## Constraints

- Hook scripts and `qa-run.mjs` stay dependency-free, Node 18+ (the Windows/Node 18 hooks job covers them).
- Released hashes never change; fixtures never change.
- No new HTTP routes.
- QA evidence stays in the task folder (outside the repo); nothing QA writes is committed.

## Security

- **Assets:** screenshots and command output may show app data from the developer's dev environment. They stay in the
  task folder under the app's data folder, served only through the existing authenticated file route (laptop and paired
  phones), like other task documents.
- **QA browser isolation:** a separate Electron instance, temp `userData`, non-persisted partition, sandboxed window
  with no preload and no Node, so a page under test can't reach the app's tokens, windows or data.
- **No unapproved code runs:** cases are data from a closed step set. UI steps act only inside the QA browser.
  Command steps run only when the developer approved the exact list of command lines (hash recorded by the
  `record-answer.mjs` hook in the guard-protected manifest), and each still passes `bashDecision`. A command the
  developer approved can do anything that command line does: the same as approving it in a Claude Code prompt.
- **Dev server:** `qa-run.mjs` never starts one; the Preview does, as today.
- **Evidence integrity:** statuses and evidence are written only by the runner; QA's rules forbid editing them.
  (Residual: an agent could still overwrite `test-cases.json` by hand; the store isn't protected for task documents, as
  today for `verification.md`.)
- **Output size:** command output is kept as its last 4,000 characters; screenshots are PNGs written by the runner
  only.
- **Validation:** `test-cases.json` is schema-checked (unknown keys rejected, paths must stay inside the task folder)
  before the server returns it.
- Residual risk: a malicious page under test could try to exploit Chromium; the sandbox and the separate instance limit
  that to the QA process.

## Verification

1. **Spike** (first): as Decision 6 says (packaged app, through the `node` shim, a real page, a non-blank screenshot).
2. **Checks:** `pnpm test:cli`, UI typecheck, format, `pnpm a11y --no-build` (with the new states), `pnpm desktop:dist`,
   `pnpm desktop:smoke`, the Windows hooks job on the PR (hook scripts change).
3. **End to end, by hand in the built app:** in a sample repo (`examples/todo-node` or a small UI app), run a small UI
   feature task: see 6 steps; test cases appear in the task folder during Build; at Verify QA runs them with
   screenshots, the reviewer's table shows in chat; the Test cases view shows the results on the laptop and the phone.
   Break something on purpose to see a failed case go back to Build and rerun.
4. **Sensitive task:** a task that adds a login check gets the security interview and a `## Security` section; session
   start names `core.md` plus the detected stack files; the builder reports residual risks.
5. **Old task:** an open 9-step task (made with 4.1.0) shows mapped steps and finishes.
6. **rules.md:** an unedited machine `rules.md` is replaced; an edited one is merged with `(review)` markers and the
   Settings banner shows until dismissed.

## Open questions

None.

## Review log

### Peer review, round 1 (changes needed: 1 blocker, 4 majors, 5 minors)

- **R1-1 (blocker): the QA browser would start as Node:** chats run `node` through a shim with
  `ELECTRON_RUN_AS_NODE=1` (`accounts.mjs:171`, `machine.mjs:234`), and the env spread passes it on. Fixed: Decision 6
  strips it and the `SHIPLINE_*` variables; QA mode runs at the very top of `main.mjs`; the spike runs through the shim.
- **R1-2 (major): `qa-run` starting `commands.dev` bypasses the Preview's ownership of the dev server.** Fixed:
  `qa-run.mjs` never starts one; QA triggers the Preview through the existing autoDev path and the runner waits for it.
- **R1-3 (major): the reviewer ran in parallel yet read QA's results; reviewer-driven fixes weren't retested.** Fixed:
  the reviewer gets case definitions only; any fix at Verify is a round that reruns the affected cases (`area`).
- **R1-4 (major): agent-written case scripts run by a pre-allowed runner bypass the guardrails.** Asked the user (it
  changed their choice of "a small script per case"). The user chose: cases are steps the runner runs. Decisions 5 and 6
  rewritten: a closed step set, commands checked with `bashDecision` (moved from the guard), no agent code.
- **R1-5 (major): command/API/unit evidence was agent-written.** Fixed by the same choice: the runner runs and captures
  every case; only the runner writes statuses and evidence.
- **R1-6 (minor): the plugin's `security/` copy would be the shipped text.** Fixed: overridden from `<machine>/security/`.
- **R1-7 (minor): `mergeRules` only knew 3.1.0.** Fixed: both released texts; the base is chosen by the recorded hash.
- **R1-8 (minor): no guard change needed for task files.** Fixed: removed from `lib.mjs`'s list; stated in Decision 5.
- **R1-9 (minor): hidden-window screenshots unproven.** Fixed: `paintWhenInitiallyHidden`, `backgroundThrottling:
  false`; the spike loads a real page and checks the PNG isn't blank.
- **R1-10 (minor): monorepo stacks missed.** Fixed: `packages/*`, `apps/*`, `services/*` manifests are read too.

### Peer review, round 2 (changes needed: 1 major, 1 minor)

Round-1 findings: 9 fixed; R1-4 partly.

- **R2-1 (major, continues R1-4): the pre-allowed runner would run commands that Claude Code would have prompted for**
  (the guard only covers its rails; everything else is decided by Claude Code's permissions). Asked the user; they chose
  to approve the command list once. Decisions 4 and 6: a fifth fixed question, its answer recorded with a hash of the
  command set in the protected manifest; the runner runs only that exact set. `bashDecision` is defined (rails, store
  protection, credentials; the dev-server deny stays in the guard). The Security sentence is corrected.
- **R2-2 (minor): autoDev may not react to a subagent's Bash call.** Fixed: the main conversation starts the dev app
  before QA.

### Peer review, round 3: minor only

R2-1 and R2-2 checked in the plan and fixed.

- **R3-1 (minor): the hash was computed at answer time, not for the list shown.** Fixed: `cases --commands` records the
  hash of the printed list; `record-answer.mjs` stores that one.

### Fresh review, round 1 (changes needed: 1 blocker, 5 majors, 3 minors)

- **F1-1 (blocker): `qa-run.mjs` had no machine-mode wrapper**, so in the app it couldn't find the repo or task, and its
  allow rule wouldn't match. Fixed: a `qa-run` wrapper like `stage`, the rewrite and the settings mapping (Decision 6).
- **F1-2 (major): cases written before the code can't know labels or test names.** Fixed: a reconcile pass at Verify
  may change targets, paths and test names only, logged in `adjusted`; zero-test unit commands fail.
- **F1-3 (major): the Bash tool's time limit.** Fixed: `qa-run` runs in the background; an interrupted case becomes
  `not-run` "interrupted"; the QA instance quits when its parent dies; stale temp folders are cleaned.
- **F1-4 (major): the reviewer's diff missed untracked files.** Fixed: it also reads them; reruns use the same list.
- **F1-5 (major): usage attribution drops v3 tasks and shows retired steps.** Fixed: `usage/attribute.mjs` and
  `report.mjs` in Files to touch, with a test.
- **F1-6 (major): the approval was tied to what `stage.mjs` printed, not to what the card showed.** Fixed: the list is
  the option's description on the question card; `record-answer.mjs` hashes it from `tool_input` and records only when
  it matches the printed hash. `qa_commands` added to `QUESTION_LABEL`.
- **F1-7 (minor): runner re-read definitions mid-run.** Fixed: one snapshot; results merged by id; definition changes
  stop the run.
- **F1-8 (minor): ESM static imports run before "the top of main.mjs"; dev Electron needs the app path.** Fixed: an
  `entry.mjs` that dynamically imports QA mode or the app; `SHIPLINE_QA_APP` in dev.
- **F1-9 (minor): no-`area` cases never reran; `explore` current with `plan` done; the old 2.x message; one missing
  screenshot invalidated the file.** Fixed: cases with no `area` rerun; that migration case lands on Plan; CHANGELOG
  note; a missing evidence file is flagged on its case.

### Fresh review, round 2: minor only

All nine findings checked in the plan and fixed.

- **F2-1 (minor): `SHIPLINE_QA_PARENT` and `SHIPLINE_QA_APP` would be stripped with the other `SHIPLINE_*` variables.**
  Fixed: the runner adds them after stripping; the test asserts it.
- **F2-2 (minor): overlapping background runs.** Fixed: a `qa-run.lock` with the pid; a live lock refuses, a dead one is
  cleared and its running cases become interrupted.

Review finished: first reviewer 3 rounds (changes needed, changes needed, minor only), fresh reviewer 2 rounds
(changes needed, minor only).
