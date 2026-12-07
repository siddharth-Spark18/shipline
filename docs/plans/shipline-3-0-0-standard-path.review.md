# Review: shipline-3-0-0-standard-path

## 1. Verdict

Ready after must-fixes (4 must-fix items, all small).

## 2. Paraphrase

**What the plan proposes.** Replace the nine workflows, stage blocks, setup wizard and CI check with one nine-step standard path (understand, explore, plan, build, test, verify, review, pr, followup) used for every task. Claude records progress through a few `stage.mjs` commands (`start`, `step`, `step --skip`, `finish`). Progress is only shown in the UI task panel and never gates anything. Hooks keep only the guardrails (rails, protected paths, store protection, non-interactive deny). Two fixed AskUserQuestion texts (plan approval, commit) are recorded in the manifest. Rules collapse into one `rules.md` inside the skill. `init` asks nothing. The 2.x to 3.0.0 upgrade removes the old files, carries edited rules into `rules.md`, strips dropped config keys and closes open v1 tasks. The UI drops Workflows, drafts, the CI page and the tracker notice.

**How the existing system works, according to the plan.** Tasks run on one of nine YAML workflows, each made of stages. Hooks (`guard.mjs`, `lib.mjs`, `stage.mjs`) enforce stage blocks and a side pass. Per-stage rules live in `.shipline/rules/*.md`. `config.yml` carries tracker, confirmations, fail_first and ci keys. `init` runs a wizard. A GitHub CI check and a workflow-designer skill exist. Manifests are version 1 with `workflow` and `stages`. Hashes of templates are registered so upgrade can tell edited files from unedited ones.

## 3. Must-fix

1. **UI files that reference stages/confirmations are missing from Files to Touch.** `packages/ui/src/components/stage-dots.tsx`, `packages/ui/src/lib/stages.ts` and `packages/ui/src/lib/confirmations.ts` exist. Grep shows `stage-dots`, `lib/stages` or `lib/confirmations` imported by `chat-page.tsx`, `config-form.tsx`, `overview-page.tsx`, `task-panel.tsx`, `workflow-editor.tsx`, `stage-list.tsx`, `install-wizard.tsx` and `chat-row.tsx`. The builder has to decide whether to delete, rewrite or keep them. Fix: list each as delete or modify (stage-dots likely becomes the step indicator; confirmations.ts likely deleted).
2. **Server files that reference workflow/stage are not listed.** `packages/cli/src/ui/chat.mjs` (1 hit) and `packages/cli/src/relink.mjs` (1 hit) match `workflow|tracker|stage`. Only `chat-routes.mjs` is named. Fix: add both, or state that the hits are unrelated.
3. **Which new-step guidance text `stage.mjs` prints is unspecified.** Files to Touch says "Print the step guidance". Nothing says what guidance is printed per step, or whether it is read from `rules.md` or hard-coded in `lib.mjs`'s `STEPS`. The plan also says `rules.md` is read on demand and `/shipline-setup` tailors it, so hard-coding would ignore tailoring. Fix: say that `step <id>` prints only the step name, the document to write and a pointer to the `## <Step>` section of `rules.md` (or that it prints that section's text), and name the heading-to-id mapping.
4. **v1 task display and `resume`/`status` semantics need a rule for how a v1 manifest is detected in hooks (`stage.mjs`, `session-start.mjs`, auto-bind) vs in `tasks.mjs`.** "A version 1 manifest is read only to list it as abandoned" is stated for the data model. It is not stated what happens when a v1 task is still bound to the current branch and `session-start` auto-binds it, or when `start` is run on a branch that already has a v1 task. Fix: one line, for example "auto-bind skips closed/abandoned tasks; `start` on that branch creates a fresh v2 task".

## 4. Optional (non-blocking)

- `finish` from any step marks pending steps "skipped: Task finished", which can mark `pr` skipped for a task that never committed. Consider restricting or accepting it deliberately.
- `followup` is listed as the ninth step but `finish` marks "the current step done and the task complete". Say whether `followup` is auto-skipped or left pending when finishing at `pr`.
- The "small change" skip rule says explore and verify may be skipped. It does not say whether `test` may be skipped when no commands are configured. `stage.mjs check` behaviour with empty commands is not stated.
- `--yes` kept as a no-op and `--terminal` removed: say whether passing `--terminal` errors or is ignored.
- `rules.md` default text and `SKILL.md` are left to the builder (the plan flags this). Fine, but they are the behaviour; consider a draft outline per section.
- `interface.mjs` `MISSING_BEFORE`: the plan says "gets the files removed in 3". The shape of that list is not described. The builder can read the file, so this is low risk.
- Plans B and C2 are said to need rechecking. `docs/plans/shipline-2-3-0-setup-safety.md` is untracked in git and edits areas this plan removes. Consider marking it superseded.

## 5. Files-to-touch check

- Paths checked and present: all `packages/cli/templates/**` items named (workflows 9, rules 21, `bin/*`, agents, skills, `settings-hooks.json`, `claude-md-section.md`, `github/shipline.yml`); `packages/cli/src/*` items including `init-prompts.mjs`, `known-stub-rules.mjs`, `hashes.mjs`, `known-hashes.json`, `setup-schema.mjs`, `yaml-emit.mjs`; `src/ui/{setup,install-routes,tasks,watch,tracker,prompts,relay,chat-routes,projects}.mjs`; the UI components, pages and lib files named; the named tests (`ci-check`, `confirmations`, `stage-gate`, `stage-ticket`, `sections`, `session-start-nudge`, `init-interactive`, `ui/confirmations`, `ui/tracker`, and the modify list sampled).
- Missing from the list: `packages/ui/src/components/stage-dots.tsx`, `packages/ui/src/lib/stages.ts`, `packages/ui/src/lib/confirmations.ts`, `packages/cli/src/ui/chat.mjs`, `packages/cli/src/relink.mjs`.
- `packages/cli/src/known-hashes.json` regeneration and `scripts/hash-templates.mjs` were not checked for existence (the plan names the script outside the list).
