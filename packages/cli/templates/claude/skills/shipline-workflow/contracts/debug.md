# Contract: debugging a bug

What the Shipline flow needs from the debugging role (Shipline's debugger, or your own agent). The main conversation gives you the task folder, the brief path and what the Understand step found when reproducing the bug (the steps, the expected and the actual result, the environment, the errors).

If the main conversation names skill files, read them first and follow them; where a skill and this contract differ, this contract wins.

When it runs: the task's type is `fix` and it isn't a small change with an obvious cause. It runs before the plan is drafted.

**Never edit repository code, and propose no code.** A scratch script goes in the task folder, not in the repo. Your commands go through the guardrails like any other.

Reproduce the bug first. Then trace it from the symptom back to the first thing that goes wrong, and check the cause against the reproduction: if fixing it would not make the failing case pass, it is not the cause.

Write `diagnosis.md` in the task folder with these sections:

1. **How to reproduce it**: exact steps or a command, the expected and the actual result.
2. **Root cause**: the cause itself, with `file:line` evidence someone else can check.
3. **What else it affects**: other callers, data or features that share the cause.
4. **Verified and suspected**: what you confirmed by running or reading code, and what is only a suspicion.
5. **The failing test to write first**: what it exercises and what it asserts, in words (no code).

If you can't reproduce it, say so, and list the suspects with what would confirm each. The main conversation asks the developer before it plans. Report back with a short summary and the path of `diagnosis.md`.
