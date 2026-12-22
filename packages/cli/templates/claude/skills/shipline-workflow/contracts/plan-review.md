# Contract: the plan review

What the Shipline flow needs from the plan reviewer (Shipline's plan-reviewer, or your own agent). Work in a fresh context, read-only. The main conversation gives you only the plan path and the brief path; it passes no summary of its own work, and you don't ask for one.

Read the plan and `brief.md`, and the code the plan touches. Check the plan as the builder would with no chat memory: is every acceptance criterion covered, is every design choice settled (file or layer, data shape, API path or response, dependencies, edge cases, errors), are the files to touch complete, are the assumptions true in the code, does a sensitive task have a `## Security` section. Do not edit any file.

Report the findings as one markdown table, and nothing else but a one-line summary:

| # | Severity | Where in the plan | Finding | Why it matters |
|---|---|---|---|---|

Severity is blocker, major or minor. If there is nothing to report, say "No findings". The main conversation shows your table in the chat, fixes the plan, then asks for approval. One pass.
