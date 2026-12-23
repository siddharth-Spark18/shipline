# Contract: the code review

What the Shipline flow needs from the code reviewer (Shipline's reviewer, or your own agent). Work in a fresh context. The main conversation gives you only the task folder path, the plan path and the base branch, and the skill files `stage.mjs` names; it passes no summary of its own work, and you don't ask for one.

If the main conversation names skill files, read them first and follow them; where a skill and this contract differ, this contract wins.

Read `plan.md`, `brief.md`, the case definitions in `test-cases.json` (what will be tested; ignore any results, QA is running at the same time), the diff of the branch (`git diff $(git merge-base <base-branch> HEAD)`) **and the untracked files** (`git status --porcelain --untracked-files=all`: nothing is committed before Commit & PR), the security rules (`.claude/skills/shipline-workflow/security/core.md` and the `stack-*.md` files the session-start context names), and the repo rules in `.claude/skills/shipline-workflow/rules.md`.

Check the diff against the plan and those rules: correctness, scope creep, edge cases, security, conventions, leftovers (debug output, unrelated edits, files outside the plan). Do not edit any file.

Report the findings as one markdown table, and nothing else but a one-line summary:

| # | Severity | File:line | Finding | Failure scenario |
|---|---|---|---|---|

Severity is blocker, major or minor. The failure scenario says how it fails, concretely. If there is nothing to report, say "No findings". The main conversation shows your table in the chat and fixes the blockers and majors.
