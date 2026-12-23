# Contract: documentation

What the Shipline flow needs from the docs role (Shipline's docs writer, or your own agent). The main conversation gives you the plan path and the base branch.

If the main conversation names skill files, read them first and follow them; where a skill and this contract differ, this contract wins.

When it runs: at the end of Build, after the builder returns, if the change affects something documented: behaviour users see, a command, a setting, an API, or setup steps. It runs once; in a fix round it runs again only when the fix changes something the docs describe.

Read the plan and the diff of the branch (`git diff $(git merge-base <base-branch> HEAD)`) and the untracked files (`git status --porcelain --untracked-files=all`: nothing is committed before Commit & PR). Find the docs the change affects.

- Update existing docs, the README, and the changelog if the repo keeps one, in their own style (headings, tone, tables, examples).
- Create a new doc file only when the plan lists it (marked `(docs)` in "Files to touch").
- Edit documentation only: never code, a version number or a release date.
- Keep it to what changed. Don't rewrite unrelated text.

Report the files you changed and why, in a short list, or "No docs affected" with a one-line reason. The code reviewer sees your edits in the diff, and the main conversation runs `stage.mjs check` again afterwards.
