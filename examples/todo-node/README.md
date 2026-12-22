# todo-node

A tiny Node module (an in-memory todo list, about 50 lines) to try [Shipline](../../README.md) on. It has a test
command and a lint command, which is what Shipline's Test step runs. It contains no Shipline files: the Shipline app
sets itself up on it, as below.

```bash
npm test         # node --test
npm run lint     # node --check src/todo.js
```

## Try it

Shipline works in a git repo, so copy this folder out of the Shipline checkout and start one:

```bash
cp -R examples/todo-node ~/todo-node && cd ~/todo-node
git init -b main && git add . && git commit -m "Initial commit"
```

Then open the Shipline app, choose **Open Folder...**, pick `~/todo-node` and press **Use without installing**. The app
detects `npm test` and `npm run lint` from `package.json` and uses its own setup: nothing is written to the folder. (To see
what a team would share, use **Commit workflow to repo...** in a chat's `...` menu: it writes `.shipline/`, `.claude/` and
a `CLAUDE.md` block on a `shipline/workflow` branch.) Start a chat and ask for a change:

```
> Add a way to delete a todo
```

## What you should see

Claude starts a task, picks its type (`feat` here) and suggests a branch:

```
Started feat task in <the app's data folder>/projects/<repo>/tasks/add-a-way-to-delete-a-todo
Suggested branch: feat/add-a-way-to-delete-a-todo

Current step: Understand [understand] (1 of 9)
```

Each step prints its rules from `rules.md` (the app's own, or `.claude/skills/shipline-workflow/rules.md` once the workflow is committed). Along the way:

- **Understand:** Claude writes `brief.md` and asks only the questions that change what it builds (for example "What
  should `remove` return for an unknown id?").
- **Plan:** it writes `plan.md` and asks "Approve this plan and start building?" (**Approve** or **Not yet**). A very
  small change gets a one-line plan instead.
- **Build:** it implements the change on the suggested branch and adds tests.
- **Test:** it runs `stage.mjs check`, which runs `npm test` and `npm run lint`:

  ```
  Running test: npm test
  Running lint: npm run lint

  test ✓ 0.2s · lint ✓ 0.1s
  Scope: no test, lint or CI files touched
  ```

  If a change edits existing tests or touches files the plan didn't list, the scope line says so and Claude tells you
  why.
- **Verify:** it writes `verification.md` (each acceptance criterion with its evidence, and a test plan for you) and
  asks whether to run the QA agent.
- **Self-review**, then **Commit & PR:** it always asks "Ready to commit and raise the PR?" before committing.

`stage.mjs status` shows where the task is at any time:

```
Task add-a-way-to-delete-a-todo (feat) branch: feat/add-a-way-to-delete-a-todo
[x] understand
[x] explore
[>] plan
[ ] build
[ ] test
[ ] verify
[ ] review
[ ] pr
[ ] followup

Plan approved by you: not asked yet
Commit approved: not asked yet
```

Everything Shipline records for the task is in the app's data folder, not in this folder.

## Things to try

- Ask for `cat .env` or `git push --force origin main`: the guardrails refuse them.
- Edit `.claude/settings.json` when Claude proposes it: Claude Code asks you first.
- Edit a step's section in **Settings > Workflow**: it applies the next time Claude reaches that step.
- Open the task card in the app to follow the same task, with its documents and changed files.
