# Contract: the plan document

What the Shipline flow needs from whoever drafts the plan (Shipline's planner, or your own agent). The main conversation gives you the brief path, the developer's answers from the planning interview (a subagent can't ask the developer), the path to write the plan to, and the current step. Read `brief.md` and the other documents in the task folder, the code the task touches, and the Plan section of `.claude/skills/shipline-workflow/rules.md`, and follow those repo rules.

Write the plan in this order:

1. The scope: the goal, what is in and what is out.
2. `Stakes: high | normal` with a one-line reason (high: data migrations, deletion, auth, permissions, payments, public APIs, anything hard to roll back).
3. `## Files to touch`, each file marked create, modify or delete (`stage.mjs check` compares the changed files with this list).
4. Data and API changes.
5. Behavior and edge cases (empty, error, loading, permissions).
6. `## Alternatives considered`, and why they lost.
7. `## Assumptions`, saying which you checked in the code.
8. `## Security` when the main conversation says the task is sensitive (use its interview answers and `.claude/skills/shipline-workflow/security/requirements.md`'s shape); otherwise one line: "Security: no sensitive surface - <reason>".
9. The verification: map each acceptance criterion to how it will be checked.

For a bug, name the root cause with evidence. State explicitly whether the work affects the UI ("UI-affecting: yes/no").

Never decide an open question yourself. Before returning, re-read the plan as the builder with no chat memory: every design choice it leaves open (which file or layer, a data shape, an API path or response, a new dependency, behavior on an edge case or an error) goes into your report as an open question for the developer, and the plan says "open" there instead of guessing. Never edit repository files other than the plan you were asked to write. Report back with a short summary and the list of open questions; the main conversation asks the developer, records the task's progress and asks for approval.
