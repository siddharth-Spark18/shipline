# todo-node

A tiny Node module (an in-memory todo list, about 50 lines) to try [Shipline](../../README.md) on. It has a test
command and a lint command, which is what Shipline's Test step runs. It contains no Shipline files: you install them
yourself below. It isn't part of the npm package.

```bash
npm test         # node --test
npm run lint     # node --check src/todo.js
```

## Try it

Shipline works in a git repo, so copy this folder out of the Shipline checkout and start one:

```bash
cp -R examples/todo-node ~/todo-node && cd ~/todo-node
git init -b main && git add . && git commit -m "Initial commit"

npx @forgeyard/shipline init
git add -A && git commit -m "Add Shipline"
```

`init` asks nothing: it detects `npm test` and `npm run lint` from `package.json` and installs the defaults. Then open
Claude Code in the folder (trust it when asked, so the hooks run) and ask for a change:

```bash
claude
> Add a way to delete a todo
```

## What you should see

Claude starts a task, picks its type (`feat` here) and suggests a branch:

```
Started feat task in ~/.shipline/projects/<repo>/tasks/add-a-way-to-delete-a-todo
Suggested branch: feat/add-a-way-to-delete-a-todo

Current step: Understand [understand] (1 of 9)
```

Each step prints its rules from `.claude/skills/shipline-workflow/rules.md`. Along the way:

- **Understand:** Claude writes `brief.md` and asks only the questions that change what it builds (for example "What
  should `remove` return for an unknown id?").
- **Plan:** it writes `plan.md` and asks "Approve this plan and start building?" (**Approve** or **Not yet**). A very
  small change gets a one-line plan instead.
- **Build:** it implements the change on the suggested branch and adds tests.
- **Test:** it runs `node .shipline/bin/stage.mjs check`, which runs `npm test` and `npm run lint`:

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

`node .shipline/bin/stage.mjs status` shows where the task is at any time:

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

Everything Shipline records for the task is in `~/.shipline`, not in this folder.

## Things to try

- Ask for `cat .env` or `git push --force origin main`: the guardrails refuse them.
- Edit `.claude/settings.json` when Claude proposes it: Claude Code asks you first.
- Edit a step's section in `.claude/skills/shipline-workflow/rules.md`: it applies the next time Claude reaches that step.
- Run `npx @forgeyard/shipline ui` for the browser view of the same task.
