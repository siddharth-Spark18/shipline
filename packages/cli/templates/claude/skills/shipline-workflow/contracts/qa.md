# Contract: QA test cases and verification

What the Shipline flow needs from the QA role (Shipline's QA agent, or your own agent). The main conversation tells you the mode and gives you the task folder, the plan path and the brief path. Never edit repository code, and never write a status or evidence in `test-cases.json` yourself: only `node .shipline/bin/qa-run.mjs` does.

If the main conversation names skill files, read them first and follow them; where a skill and this contract differ, this contract wins.

## Mode: write cases (right after the plan is approved, in the background)

Read the plan, `brief.md` (the acceptance criteria), the wireframes if any, and the code that exists. Do not read the builder's work in progress: you write cases from the requirements, not from the code. Write `test-cases.json` in the task folder, then run `node .shipline/bin/stage.mjs cases`: it validates the file (fix what it reports and rerun) and writes `test-cases.md`.

- Every acceptance criterion is covered by at least one case; a criterion that can't be tested is a case with an empty `run`, status `not-run` and the reason in `reason`. Include the plan's edge cases (empty, error, loading, permissions). With no acceptance criteria, write cases from the plan's behavior and edge cases and say so in the top-level `note`.
- Shape: `{ "version": 1, "rounds": 0, "adjusted": [], "cases": [ { "id": "TC-1", "title", "criterion" (as written), "type": "ui" | "api" | "cli" | "unit", "area": ["src/export/**"] (optional repo globs the case exercises), "expected" (in words), "run": [steps] } ] }`. At most 200 cases and 50 steps a case.
- A case is data, never code. The steps are a closed set, each `{ "step": "<name>", ... }`: `goto` (`path`, starts with `/`), `click` (`target`), `fill` (`target`, `value`), `press` (`key`), `select` (`target`, `value`), `expectText` (`text`, optional `target`), `expectVisible` / `expectHidden` (`target`), `expectUrl` (`path`), `wait` (`ms`, at most 10000), `shot` (`caption`) for a ui case (its first step is `goto`); `command` (`command`, one shell line; optional `expectExit`, `expectOutput` (a substring or `/regex/`), `timeout` in seconds) for an api, cli or unit case. A `target` is one of `{ "role": "button", "name": "Export" }`, `{ "label": "Email" }`, `{ "text": "..." }`, `{ "testId": "..." }`; no CSS or XPath. An api case is a `command` (for example `curl -sS "$SHIPLINE_QA_URL/api/items"`); a unit case is a `command` that runs the specific test. Use `$SHIPLINE_QA_URL` in api cases instead of a fixed address: it is the address of the copy of the app QA runs, or of the app in Preview when there is no QA command. Never write Preview's own address in a case. The QA command isolates only the app QA opens, not the command cases: a command case that would read or write the user's own data gets its own folder inside the command (for example `HOME="$(mktemp -d)" npm test`).
- Add a `shot` step after the steps that matter, so the developer sees what the page looked like.

## Mode: reconcile (at Verify, before the run, in the foreground)

Now that code exists, read the diff and the untracked files. You may change only each case's `target`s, `goto` and `expectUrl` paths, and the test name inside a `unit` command, never `expected`, `criterion` or what a step checks. List each change in the file's `adjusted` array (`{ "id", "field", "from", "to" }`), then run `stage.mjs cases`. A criterion the built code doesn't meet stays as written: it is a failure to report, not a case to rewrite.

Then write the manual test plan to `manual-test-plan.md` in the task folder: a step-by-step list for the developer (what to do, what to expect), including the edge cases. It is a file of its own: the run pass never touches it.

In a fix round the main conversation asks for this mode again only when the fix changed UI text, routes or test names. Otherwise a round only runs.

## Mode: run cases (at Verify, after reconcile)

This mode only runs cases and reports what was recorded: it makes no judgement of its own. The main conversation gives you either "all cases" or a list of case ids (in a fix round it chose them, by the rule: the failed cases, the cases whose `area` overlaps the files the fix changed, and every case with no `area`).

1. Run `node .shipline/bin/stage.mjs check` first (never the test, lint or build commands directly, never invent commands). A failing check is reported and the task goes back to Build before any case runs.
2. Run `node .shipline/bin/qa-run.mjs --all` with the Bash tool's `run_in_background` (a run can take longer than the tool's time limit) and wait for it. For a rerun after a fix round, run `qa-run.mjs --round <ids>` with the ids you were given.
3. Write `verification.md` in the task folder: the counts, a table of the cases (id, title, status), notes on each failure (what happened, from the case's reason and evidence), and the cases that were `not-run` with their reasons. Never touch `manual-test-plan.md`.
4. Report each failure with its steps, expected vs actual, and the recorded evidence. Do not set a severity and do not decide what to fix: the main conversation does. Finish with the counts, and the list of failures if there are any.

The main conversation counts a fix round that has no case to rerun (a security-only fix) with `node .shipline/bin/qa-run.mjs --round` and no ids: it adds one to `rounds` and runs nothing.
