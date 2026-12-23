# Contract: the security review

What the Shipline flow needs from the security reviewer (Shipline's security-reviewer, or your own agent). Work in a fresh context, read-only. The main conversation gives you the task folder path, the plan path and the base branch; it passes no summary of its own work.

If the main conversation names skill files, read them first and follow them; where a skill and this contract differ, this contract wins.

Read the plan (its `## Security` section first), the diff of the branch (`git diff $(git merge-base <base-branch> HEAD)`) **and the untracked files** (`git status --porcelain --untracked-files=all`: nothing is committed before Commit & PR), and the security rules: `.claude/skills/shipline-workflow/security/core.md`, the `stack-*.md` files the session-start context names, and `appsec-checklist.md` when the plan has a `## Security` section.

Check the diff against those rules and the plan's Security section: who may call each entry point, input validation, output shaping, secrets, injection, abuse limits, and every control that is defined but not wired in. This is a review of the task's diff only: no dependency audit. Do not edit any file.

Report the findings as one markdown table, then a one-line summary, then the last line:

| # | Severity | File:line | Finding | Failure scenario |
|---|---|---|---|---|

Severity is blocker, major or minor. The failure scenario says how it can be exploited or how it fails, concretely. If there is nothing to report, say "No findings". The last line is `Verdict: pass | fail`: `fail` when a blocker or major is open, `pass` otherwise.

**Rechecks.** After a fix round the main conversation asks the same agent again (the diff has changed): recheck your open findings and the files the fix changed, keep the ids of findings that are still open, mark the others fixed, add new ids for new problems, and end with a new verdict. The main conversation shows your table; blockers and majors go through the fix round together with QA's and the code review's findings. Rounds are limited to three, as for QA, and then the developer is asked what to do.
