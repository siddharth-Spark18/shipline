# Shipline 3.0.0, release 1 of 4: one standard, guided path replaces workflows

**Status:** Approved

**Release and branch:** 3.0.0 on `release/3-0-0`, cut from `main` after PR #23 merges. INTERFACE goes from 2 to 3.

**Background:**
- Direction: [simplify-standard-path-2026-11-27](../../.claude/research/simplify-standard-path-2026-11-27.md).
- Evidence: [how the maintainer uses Claude](../../.claude/research/2026-11-27-how-the-maintainer-uses-claude.md).

**Later releases** (separate plans; this one only leaves room for them):
- release 2: Verify, running the app;
- release 3: PR follow-up, watched from the UI;
- release 4: posting questions back to the tracker.

## Problem & Goal

Shipline was built to help engineers who don't follow a disciplined process use Claude well. Today it does that by
restricting them, and they walk away from it, the maintainer included:
- nine workflow files;
- a "pick a workflow" step up front;
- stage blocks the hooks enforce;
- a setup wizard;
- a CI check.

**Goal:** every task follows **one industry-standard path**. Each step scales to the size of the task, Claude skips a
step only when it says why, and the only hard enforcement left is the guardrails. Installing asks nothing. Setup shrinks
to what a repo actually needs.

**Success:**
- `init` asks zero questions.
- A task needs no workflow choice.
- The task panel shows where the work is.
- No hook ever blocks a step order; the guardrails still deny or ask.
- An existing 2.x repo upgrades cleanly.
- The installed footprint shrinks: no `workflows/`, no `rules/`, no designer skill, no CI file.

## Scope

### In

1. **The standard path, the same for every task.** Nine steps, with these ids:

   | id | Step | What happens | Document |
   |---|---|---|---|
   | `understand` | Understand | Read the request. If it names a ticket (a key or URL), fetch it with whatever is connected (Atlassian/Jira MCP, `gh`, Linear MCP…); if nothing can fetch it, ask the developer to paste it. Check the acceptance criteria; ask open questions in chat. For a bug: reproduce it. | `brief.md` (ticket facts, acceptance criteria, questions and answers) |
   | `explore` | Explore | Read the relevant code. | none |
   | `plan` | Plan | Write the plan. For a bug, name the root cause. For UI work, also wireframes (the wireframe-proposer agent when installed). Ask for plan approval, except for a small change. | `plan.md` (plus wireframes for UI work) |
   | `build` | Build | Implement, with the builder agent. For a bug in a repo with tests, write a failing test first. Add or update tests. | none |
   | `test` | Test | Run `stage.mjs check` (the configured test, lint and build commands). Fix failures. | none (results kept with the task) |
   | `verify` | Verify | Check the result against the acceptance criteria and give the developer a step-by-step test plan. Then **always ask** whether to run the QA agent. Release 2 adds starting the app. | `verification.md` (test plan and results) |
   | `review` | Self-review | Review the diff (the reviewer agent when installed). | none |
   | `pr` | Commit & PR | **Always ask "Ready to commit and raise the PR?"**, then commit with a clear message and open the PR with a description. The commit type comes from the task type (below). | none |
   | `followup` | PR follow-up | On demand: fetch the PR's review comments and CI status with `gh` and address them. The task stays open until the developer says it's merged or done. Release 3 adds watching. | none |

   - **A small change** (a typo, a rename, a config or copy tweak, a one-file fix with an obvious cause) still goes
     through the path. Claude states a one-line plan instead of asking for approval, and may skip steps that don't
     apply (explore, verify), each with a reason.
   - **The task type** is a conventional type picked by Claude: `feat`, `fix`, `chore`, `docs` or `refactor`. It's used
     for `{type}` in `branch_pattern` and as the commit prefix. It isn't a gate.
   - **Fixed behaviour, with no flow settings:**
     - wireframes only for UI work;
     - the QA question always asked;
     - plan approval asked beyond small changes;
     - "ready to commit?" always asked;
     - open questions asked in chat.

     A team changes any of this by editing `rules.md`.
2. **Progress is a UI-only indicator, recorded by Claude with a few commands.** `stage.mjs` commands:
   - `start --title "…" [--ticket KEY] [--type feat|fix|chore|docs|refactor]`: creates the task and binds the session.
     `understand` becomes the current step.
   - **What `start` and `step` print:** that step's `## <Step>` section of
     `.claude/skills/shipline-workflow/rules.md`, read when the command runs, so `/shipline-setup` tailoring takes
     effect. If the section or the file is missing, they print a one-line built-in default for the step instead.
   - `step <id>`: moves to step `<id>`. The current step becomes `done`. A `pending` step between the current step and
     `<id>` must be skipped first; the refusal message names those steps. Moving back to an earlier step is allowed:
     that step becomes current and nothing else changes.
   - `step <id> --skip "<reason>"`: marks a pending or current step `skipped` with the reason. If it was the current
     step, the next pending step becomes current.
   - `finish`: marks the current step done and the task complete.
   - `status`, `resume <task>`, `abandon`: as today.
   - `check`: as today. It runs the commands, records the results with the fingerprint, and prints the scope line.

   Nothing in the hooks reads progress to allow or deny anything.
3. **Recorded answers.**
   - `stage.mjs` prints two fixed questions for Claude to ask with AskUserQuestion, word for word:
     - **Plan approval** (at `plan`): "Approve this plan and start building?", with the options "Approve" and
       "Not yet".
     - **Commit** (at `pr`): "Ready to commit and raise the PR?", with the options "Yes, commit and raise the PR" and
       "Not yet".
   - `record-answer.mjs` matches those exact texts and records the answer and its time in the bound task's manifest.
   - The task panel shows "Plan approved by you" and "Commit approved" (or "Not yet").
   - Nothing is blocked by these answers.
4. **Hooks enforce guardrails only.** `guard.mjs` keeps:
   - the rails (`rails`, `rails_commands`) and `protected_paths`;
   - the protection of the store's progress files: Claude can't edit `manifest.json`, session state or answers
     directly, or run `record-answer.mjs`;
   - `SHIPLINE_NONINTERACTIVE`, where an ask becomes a deny;
   - the decision record for `stage.mjs explain`.

   It **removes** stage blocks, the side pass, and anything that reads workflows.
   - `session-start.mjs` keeps the resume list, auto-binding to the task on the current branch, and the stale count.
     It **removes the setup nudge**.
   - `prompt-submit.mjs` says: "If this is a task, follow the Shipline standard path (the shipline-workflow skill).
     Quick questions and chatter are not tasks."
5. **Rules move to one file inside the skill.**
   - Location: `.claude/skills/shipline-workflow/rules.md`, with one `## <Step>` section per step. It's read on
     demand, so it costs no tokens per request.
   - The skill's `SKILL.md` is rewritten around the path.
   - `/shipline-setup` (kept) tailors `rules.md` instead of `.shipline/rules/*.md`.
6. **Zero-question install.**
   - `init` asks nothing. It:
     - detects the commands (`detect-commands.mjs`);
     - installs the defaults;
     - installs `wireframe-proposer` only when a UI is detected (`detect-ui.mjs`);
     - prints what it wrote and one next step.
   - `--dry-run` still previews. `--terminal` and the wizard are removed. `--yes` is accepted and does nothing (kept
     for scripts).
   - The UI's install screen becomes one summary (detected commands and the file list) with an Install button.
7. **What gets installed:**
   - `.shipline/config.yml`;
   - `.shipline/bin/*`, minus `ci-check.mjs` and `workflow-check.mjs`;
   - `.claude/settings.json` hooks;
   - the agents `planner`, `builder`, `qa-bug-hunter` and `reviewer`, plus `wireframe-proposer` only with a UI;
   - the skills `shipline-workflow` (with `rules.md`) and `shipline-setup`;
   - the `CLAUDE.md` block.

   **Not installed any more:**
   - `.shipline/workflows/`;
   - `.shipline/rules/`;
   - `.shipline/bin/shipped/`;
   - the `researcher` agent;
   - the `shipline-workflow-designer` skill;
   - `.github/workflows/shipline.yml`.
8. **`config.yml` keys:**
   - **Kept:** `commands`, `rails`, `rails_commands`, `protected_paths`, `branch_pattern`, `stale_task_days`, `skills`.
   - **Removed:** `tracker`, `confirmations`, `fail_first`, `ci.*`, `setup`.
   - **Default `branch_pattern`:** `"{type}/{key}-{slug}"`, unchanged; `{type}` is now the task type.
9. **Upgrade from 2.x to 3.0.0**, with `--dry-run` support:
   - **Removes** `.shipline/workflows/`, `.shipline/bin/shipped/`, `ci-check.mjs`, `workflow-check.mjs`, the designer
     skill and the researcher agent.
   - **Removes `.github/workflows/shipline.yml` only when unedited** (the hash matches). If it was edited, keeps it and
     prints that it no longer does anything and can be deleted.
   - **Rules carry-over.**
     - `.shipline/rules/*.md` files that the team edited (detected with `known-stub-rules.mjs`, as today) are appended
       to the matching step section of `rules.md`, under "From your old rules (review)".
     - The mapping:

       | Old rules files | New section |
       |---|---|
       | `ticket`, `questions`, `question`, `reproduce` | Understand |
       | `feasibility`, `research` | Explore |
       | `plan`, `refactor_plan`, `root_cause`, `wireframes`, `outline`, `assess` | Plan |
       | `implement`, `fix`, `write`, `upgrade`, `prepare` | Build |
       | `verify` | Test and Verify |
       | `review` | Self-review |
       | `pr`, `publish` | Commit & PR |

     - Unedited files are dropped. Then `.shipline/rules/` is removed.
   - **`config.yml`:** removes the dropped keys, printing each one, and keeps the rest byte-for-byte.
   - **Open tasks from 2.x** (manifest version 1) are **closed**: marked abandoned with the reason "Closed by the 3.0
     upgrade". `status --all` and `resume` still list them as abandoned. `resume` refuses one with "This task was
     started on a workflow from Shipline 2.x; start a new task."
10. **UI.**
    - **Task panel:** the nine steps, each shown as done, current, pending or skipped (with the reason); the two
      recorded answers; the documents (`brief.md`, `plan.md`, `verification.md`); and check results.
    - **Chat rows and the overview:** the task type instead of the workflow name.
    - **Setup keeps:**
      - detected commands (test, lint, build);
      - guardrails (rails and protected paths);
      - agents & skills;
      - phone access;
      - appearance.
    - **Setup removes:**
      - the Workflows area;
      - the stage and workflow editors;
      - drafts;
      - the CI check;
      - the per-stage rules editor;
      - the tracker, confirmations and branch-pattern form fields (`branch_pattern` stays in `config.yml` only).
    - **Chat notices:** the tracker notice and the workflow-draft notice are removed.
11. **The CI check is removed:** `ci-check.mjs`, `templates/github/shipline.yml`, and the Setup CI page.
12. **Docs:** `README.md`, `packages/cli/README.md`, `docs/usage.md`, `docs/configuration.md`, `docs/install.md`,
    `docs/guardrails.md`, and a CHANGELOG entry for 3.0.0.

### Out (later releases or explicitly not done)

- **Verify, starting the app:**
  - detecting a `dev` command;
  - start/stop from the UI or the terminal;
  - restarting after env changes.

  Release 2. This release leaves `commands.dev` unused and the `verify` step without app-running.
- **PR follow-up watching from the UI.** Release 3. This release has on-demand follow-up only.
- **Posting open questions or comments to Jira or GitHub.** Release 4. This release only reads tickets.
- Re-recording the demo GIF and rewriting the launch post: after release 1.
- Any new enforcement, or a setting to re-enable stage blocks.
- Keeping 2.x workflow tasks running after upgrade: they are closed.
- Plan B (Setup safety) and plan C2 (chat output power). Both need rechecking against this redesign before they're
  built; B in particular edits Setup areas this plan removes.

## Surface Area

- **Hook scripts** (vendored, Node 18-compatible, hash-registered):
  - `lib.mjs`: workflow loading out, step model in;
  - `stage.mjs`: the new commands;
  - `guard.mjs`: guardrails only;
  - `session-start.mjs`, `prompt-submit.mjs`, `record-answer.mjs`;
  - `ci-check.mjs` and `workflow-check.mjs` deleted.
- **Data model:** the task manifest goes to `version: 2`:

  ```
  task {
    slug, title, key, type, branch, created, updated, base_commit,
    complete, abandoned?
  }
  steps [{ id, status: pending|current|done|skipped, reason?, updated }]  (always the 9 ids, in order)
  answers { plan?: { answer, at }, commit?: { answer, at } }
  checks (as today)
  ```

  A version 1 manifest is read only to list it as abandoned.
- **CLI:** `init` (no questions), `install`, `upgrade` (2→3 migration), `uninstall` (the new file set, plus removing
  2.x leftovers), `interface` (3), the hash registry, `setup-schema` and `yaml-emit` (config only).
- **UI server:**
  - `setup.mjs`: the workflow, draft, stage and CI routes removed;
  - `install-routes.mjs`: the summary plus install, with no selection;
  - `tasks.mjs`: manifest v2;
  - `watch.mjs`: no drafts;
  - `tracker.mjs` deleted;
  - `prompts.mjs`, `relay.mjs`, `chat-routes.mjs`, `projects.mjs`: workflow and draft references removed.
- **UI:** the task panel, chat rows, overview, Setup (reduced), install (one screen), routes, types, api and queries.
- **API:**
  - **Removed:** the `/api/.../setup` workflow, draft, stage and CI endpoints, and the install selection fields.
  - **Changed:** `GET` tasks returns `type`, `steps` and `answers` instead of `workflow` and `stages`.
  - **Note:** the UI and the server ship together, so there's no versioning concern.

## Files to Touch

Paths are relative to the repo root.

**Templates (vendored hooks and installed files)**
- `packages/cli/templates/shipline/bin/lib.mjs`: **modify.**
  - Remove `loadWorkflow`, `listWorkflows`, `findStage`, `sameStage`, `stageEnforcement`, `needsAnswer`,
    `confirmQuestion` and the stage block/side-pass logic.
  - Add the `STEPS` list (ids, names, documents), manifest v2 read/write, step transitions and the fixed question
    texts.
  - Keep the store, rails, parseCommand and checks.
- `packages/cli/templates/shipline/bin/stage.mjs`: **modify.**
  - Commands become `start`, `step`, `finish`, `status`, `resume`, `abandon`, `check` and `explain`.
  - Remove `workflows`, `advance`, `skip`, `side`, `reopen`, `flag`, `pr-summary`, `validate` and `draft`.
  - Print the step guidance and the fixed questions.
- `packages/cli/templates/shipline/bin/guard.mjs`: **modify.** Guardrails and store protection only; remove stage
  blocks and the side pass.
- `packages/cli/templates/shipline/bin/session-start.mjs`: **modify.** Remove the setup nudge; show tasks by step.
- `packages/cli/templates/shipline/bin/prompt-submit.mjs`: **modify.** The new standard-path context text.
- `packages/cli/templates/shipline/bin/record-answer.mjs`: **modify.** Match the two fixed questions and write
  `answers` into the manifest.
- `packages/cli/templates/shipline/bin/run-hook.mjs`: **modify** only if its hook list names a removed script.
- `packages/cli/templates/shipline/bin/ci-check.mjs`: **delete.**
- `packages/cli/templates/shipline/bin/workflow-check.mjs`: **delete.**
- `packages/cli/templates/shipline/workflows/*.yml` (9 files): **delete.**
- `packages/cli/templates/shipline/rules/*.md` (21 files): **delete.**
- `packages/cli/templates/shipline/config.yml`: **modify.** Remove `tracker`, `confirmations`, `fail_first`, `ci` and
  `setup`; update the comments.
- `packages/cli/templates/github/shipline.yml`: **delete.**
- `packages/cli/templates/claude/skills/shipline-workflow/SKILL.md`: **modify.** Rewritten around the 9-step path,
  the commands, the two questions, skip-with-reason, small changes, bugs, and ticket fetching with connected tools.
- `packages/cli/templates/claude/skills/shipline-workflow/rules.md`: **create.** One `##` section per step, with the
  default guidance.
- `packages/cli/templates/claude/skills/shipline-workflow-designer/SKILL.md`: **delete.**
- `packages/cli/templates/claude/skills/shipline-setup/SKILL.md`: **modify.** Tailors `rules.md` sections and
  `commands`; no workflows, no tracker.
- `packages/cli/templates/claude/agents/researcher.md`: **delete.**
- `packages/cli/templates/claude/agents/planner.md`, `builder.md`, `qa-bug-hunter.md`, `reviewer.md`,
  `wireframe-proposer.md`: **modify.** Replace mentions of stages or workflows with steps.
- `packages/cli/templates/claude-md-section.md`: **modify.** Describe the standard path.
- `packages/cli/templates/settings-hooks.json`: **modify** only if a removed script is referenced.

**CLI**
- `packages/cli/src/interface.mjs`: **modify.** `INTERFACE = 3`; `MISSING_BEFORE` gets the files removed in 3.
- `packages/cli/src/init.mjs`: **modify.** No questions, no wizard and no `--terminal`; `--yes` is a no-op; print the
  summary and the next step.
- `packages/cli/src/init-prompts.mjs`: **delete.**
- `packages/cli/src/install.mjs`: **modify.** The new file set; no workflow or agent selection; wireframe-proposer
  only with a detected UI.
- `packages/cli/src/upgrade.mjs`: **modify.** The 2→3 migration (removals, CI file only when unedited, rules
  carry-over, config keys, closing v1 tasks), with `--dry-run`.
- `packages/cli/src/uninstall.mjs`: **modify.** Remove the 3.0 file set and any 2.x leftovers.
- `packages/cli/src/known-stub-rules.mjs`: **modify.** Used only by the upgrade carry-over (keeps the old hashes).
- `packages/cli/src/hashes.mjs`: **modify.** The new template list.
- `packages/cli/src/known-hashes.json`: **modify.** Regenerated for 3.0.0 with `scripts/hash-templates.mjs`; entries
  for removed templates kept only where upgrade needs them.
- `packages/cli/src/setup-schema.mjs`: **modify.** Config only; workflow schema removed.
- `packages/cli/src/yaml-emit.mjs`: **modify.** Drop emission of the removed keys and of workflows.
- `packages/cli/package.json`: **modify.** Version 3.0.0.
- `packages/cli/CHANGELOG.md`: **modify.** The 3.0.0 entry, including the migration notes.

**UI server**
- `packages/cli/src/ui/setup.mjs`: **modify.** Remove the workflow, stage, draft, rules-per-stage and CI routes and
  helpers; keep commands, guardrails, agents/skills, phone and appearance.
- `packages/cli/src/ui/install-routes.mjs`: **modify.** `GET` summary (detected commands, file list) and `POST`
  install, with no selection.
- `packages/cli/src/ui/tasks.mjs`: **modify.** Read manifest v2 (steps, answers, type); list v1 manifests as
  abandoned.
- `packages/cli/src/ui/watch.mjs`: **modify.** Remove the drafts watch.
- `packages/cli/src/ui/tracker.mjs`: **delete.**
- `packages/cli/src/ui/prompts.mjs`, `relay.mjs`, `chat-routes.mjs`, `projects.mjs`: **modify.** Remove the workflow,
  draft and tracker references.
- `packages/cli/src/ui/chat.mjs`: **modify.** Read the bound task's manifest v2 info (type, current step) instead of
  workflow and stage.
- `packages/cli/src/relink.mjs`: **modify.** Only its printed hint text (the `stage.mjs status --all` wording).

**UI**
- `packages/ui/src/components/task-panel.tsx`: **modify.** The 9 steps with status and skip reasons, the answers,
  the documents and the checks.
- `packages/ui/src/components/chat-row.tsx`: **modify.** The type instead of the workflow.
- `packages/ui/src/components/stage-dots.tsx`: **modify.** Dots for the 9 steps (done, current, pending, skipped).
- `packages/ui/src/lib/stages.ts`: **modify.** Step ids, names and status helpers for the 9-step path; workflow stage
  helpers removed.
- `packages/ui/src/lib/confirmations.ts`: **delete.** The confirmations setting is gone; its importers drop it.
- `packages/ui/src/pages/overview/overview-page.tsx`: **modify.** The type instead of the workflow; step progress.
- `packages/ui/src/pages/chat/chat-page.tsx`: **modify.** Remove the workflow references.
- `packages/ui/src/pages/chat/notices.tsx`: **modify.** Remove the tracker notice and the workflow-draft notice.
- `packages/ui/src/pages/install/install-wizard.tsx`: **modify.** One summary screen with Install.
- `packages/ui/src/pages/install/path-choice.tsx`, `review-step.tsx`, `stages-step.tsx`: **delete.**
- `packages/ui/src/pages/setup/setup-page.tsx`, `setup-hub.tsx`: **modify.** Only commands, guardrails, agents &
  skills, phone access and appearance.
- `packages/ui/src/pages/setup/config-form.tsx`, `other-fields.tsx`: **modify.** Commands only; tracker,
  confirmations and branch pattern removed.
- `packages/ui/src/pages/setup/agents-skills.tsx`, `guardrails-section.tsx`, `save-dialog.tsx`: **modify.** Remove
  the workflow references.
- `packages/ui/src/pages/setup/` **deletions:** `workflows-page.tsx`, `workflow-editor.tsx`, `stage-editor.tsx`,
  `stage-list.tsx`, `stage-page.tsx`, `add-workflow-dialog.tsx`, `new-workflow-dialog.tsx`, `draft-review.tsx`,
  `draft.ts`, `blocks-editor.tsx`, `rules-editor.tsx`, `ci-check.tsx`.
- `packages/ui/src/lib/types.ts`, `api.ts`, `queries.ts`, `events.ts`, `routes.ts`, `packages/ui/src/app.tsx`:
  **modify.** The new task shape; removed routes and queries.

**Tests** (in `packages/cli/test`)
- **Delete** (workflow, stage-gate or CI-check specific):
  - `ci-check.test.mjs`, `confirmations.test.mjs`, `stage-gate.test.mjs`, `stage-ticket.test.mjs`,
    `sections.test.mjs`, `session-start-nudge.test.mjs`, `init-interactive.test.mjs`;
  - `ui/confirmations.test.mjs`, `ui/tracker.test.mjs`.
- **Modify:**
  - **Hooks and stage engine:** `helpers.mjs`, `fixtures/*`, `stage-lifecycle.test.mjs`, `stage-check.test.mjs`,
    `stage-scope.test.mjs`, `status.test.mjs`, `session-start.test.mjs`, `guard-actions.test.mjs`,
    `guard-lost-task.test.mjs`, `hardening.test.mjs`, `trust.test.mjs`, `rails.test.mjs`,
    `protected-paths.test.mjs`;
  - **CLI and install:** `init-version.test.mjs`, `install.test.mjs`, `upgrade.test.mjs`, `uninstall.test.mjs`,
    `publish.test.mjs`, `cli.test.mjs`, `setup-schema.test.mjs`, `yaml-emit.test.mjs`;
  - **Store and paths:** `store*.test.mjs`, `relink.test.mjs`, `prune.test.mjs`, `windows.test.mjs`,
    `paths-eol.test.mjs`, `node-preflight.test.mjs`, `run-hook.test.mjs`;
  - **UI server:** `ui/setup.test.mjs`, `ui/install.test.mjs`, `ui/tasks.test.mjs`, `ui/chat.test.mjs`,
    `ui/relay.test.mjs`.
- **Create:**
  - `steps.test.mjs`: the step transitions, skip with a reason, the refusal over pending steps, moving back, `finish`,
    and the recorded answers;
  - `upgrade-3.test.mjs`: the 2→3 migration.

**Docs:** `README.md`, `packages/cli/README.md`, `docs/usage.md`, `docs/configuration.md`, `docs/install.md`,
`docs/guardrails.md`: **modify.**

## Behavior & Edge Cases

- **Step order.**
  - `step <id>` past pending steps is refused. The message names them and shows the `--skip` form.
  - `step <id>` on a done step makes it current again; later done steps stay done.
  - Skipping is refused for `understand`, which always runs, and for `pr` once its commit answer is "Yes" (it is
    done, not skippable).
  - `finish` is allowed from any step; steps left pending are recorded as skipped, with the reason "Task finished".
- **No session or no task.**
  - Commands that need a task, with none bound: "No task in this session. Start one with `stage.mjs start --title …`
    or resume one (`stage.mjs status --all`)."
  - Guardrails apply with or without a task.
- **Ticket fetch fails or no tool is available.** Claude asks the developer to paste the ticket. The brief records
  "pasted by the developer".
- **Recorded answers.**
  - A "Not yet" is recorded too, so the panel shows "Not yet".
  - Asking again overwrites the earlier answer and keeps the newest.
  - A question whose text doesn't match the fixed texts is not recorded.
- **Non-interactive** (`SHIPLINE_NONINTERACTIVE=1`): the two questions can't be asked. Claude reports that and stops
  before committing. No hook enforces this; it's a skill instruction.
- **Upgrade.**
  - Running it twice is a no-op the second time.
  - `--dry-run` writes nothing and lists the removals, the carry-overs, the removed config keys and the tasks to
    close.
  - An edited `workflows/*.yml` is still removed. Upgrade prints that workflows no longer exist and that the file's
    content can be moved into `rules.md` by hand.
  - A repo on 1.x is refused, as today.
- **A closed 2.x task on the current branch.**
  - Closed (abandoned) tasks are never auto-bound at session start, which the open-task list already guarantees.
  - `start` on that branch creates a new task normally, with a new folder; the same suggested branch name is fine.
- **Old tasks in the UI.** A v1 manifest is shown as abandoned, with the reason "Closed by the 3.0 upgrade". Opening
  it shows its old stage list read-only, as plain text.
- **Install.**
  - With no commands detected, `config.yml` gets empty commands and the summary says "No test/lint/build commands
    found; add them in Setup or config.yml".
  - An already-installed repo: as today ("already set up… run upgrade").
- **Empty and loading states.** The task panel with no task shows "No task in this chat yet". Removed Setup routes
  open the Setup hub instead of a 404.

## Constraints

- The hook scripts stay **Node 18-compatible**; the CI `hooks-node18` job enforces it. The CLI and UI need Node 22.
- **Hash registry:** follow the existing release rules. One 3.0.0 hash per path, and removed templates' hashes kept
  where `upgrade` needs to recognise unedited files.
- Guardrail behaviour must not change. The rails and protected-path tests keep passing unchanged, apart from fixtures.
- Prettier on `packages/ui/src` and `packages/cli/src/ui` (the pre-commit hook and CI).
- **Dependencies:** this builds on PR #23, which must merge first. It supersedes the sequencing of plans B and C2
  (recheck them afterwards).
- **Non-goals:** no new enforcement, no telemetry, no new runtime dependencies.

## Verification

- **The test suite**, the user's chosen method:
  - workflow-specific tests deleted, and the rest updated;
  - `steps.test.mjs` and `upgrade-3.test.mjs` added;
  - `npm test` in `packages/cli` and `pnpm --filter @shipline/ui typecheck` green;
  - the CI matrix green, including `hooks (Node 18)`;
  - `pnpm format:check` clean.
- Coverage the tests must include:
  - **`init` asks no questions**: a non-TTY run with no flags installs, and writes no `workflows/`, `rules/`, CI file
    or designer skill;
  - **the guard never denies on step order**, while the rails still deny and ask;
  - **upgrade from a 2.2.0 fixture repo:**
    - files removed;
    - an edited CI file kept;
    - edited rules carried into `rules.md` under the mapped sections;
    - config keys removed, the rest byte-for-byte;
    - v1 tasks closed;
    - idempotent on a second run;
  - **`record-answer`** records the two fixed questions and ignores others;
  - **the tasks API** returns steps, answers and type.

## Open Questions

- **Plan review** (`shipline-3-0-0-standard-path.review.md`): 4 must-fixes applied on 2026-11-30 (missing UI and
  server files, the source of step guidance, closed tasks on the current branch). The optional items remain in the
  report as accepted trade-offs unless picked up at build time.

- None open from the interview. The **build-time decision** to watch: the exact default text of `rules.md` and the
  rewritten `SKILL.md`. The builder drafts them from the old rules and skill. They should be reviewed in the diff,
  since they are the product's behaviour now.
