# Plan and wireframes in the repo (3.0.0)

**Status:** Approved
**Release:** 3.0.0, branch `release/3-0-0` (PR #24)

## Problem & Goal

Every task document lives in `~/.shipline/projects/<key>/tasks/<task>/`, outside the repo. Teammates and reviewers can't
see the plan or wireframes a change was built from, they're lost on another machine, and they never reach the PR.

Goal: by default, a task's **plan** and **wireframes** live in the repo at `docs/plans/<task>.md` and
`docs/plans/<task>.wireframes.html`. Claude writes them there from the start, and they're committed and pushed with the
PR. `brief.md`, `verification.md`, `manifest.json`, `owner.json` and session state stay in `~/.shipline`.

Success: a new task's plan and wireframes appear under `docs/plans/`. Approval, the scope check, the Documents tab and
the review panel work as today. The PR contains both files and its description links them. `plans_dir: false` gives
today's behaviour.

## Scope

**In**

- A new config key `plans_dir`. Missing means `docs/plans`; a folder path relative to the repo root; `false` keeps plan
  and wireframes in the task folder in `~/.shipline`, as today.
- At `stage.mjs start`, the task records its repo paths for the plan and wireframes (see the data model below).
- Every place that reads or names the plan uses the recorded path: `stage.mjs` (plan text, `describeCurrent`, the scope
  check), the step's `document`, the rules, and the UI (Documents tab, review panel, plan auto-open).
- Name clash: when `docs/plans/<task>.md` or `<task>.wireframes.html` already exists in the checkout at start, use
  `<task>-2` (then `-3`, …) for both files. An existing file is never overwritten.
- Guardrails: the task's own plan and wireframes are always in scope. `stage.mjs check` never lists them as outside the
  plan's "Files to touch". They count in the fingerprint and the commit like any file, so a commit approval covers them.
- Rules (`rules.md`): write the plan and wireframes at the printed repo paths. At Commit & PR, include them in the
  commit. The PR description links them ("Plan: `docs/plans/<task>.md` · Wireframes: `…`", relative links). Remove
  "Don't link task files; they're local" for these two; brief and verification stay unlinked.
- Setup page: a "Plans folder" text field and a "Keep plans out of the repo" switch, saved to `.shipline/config.yml`
  (`plans_dir: <folder>` or `plans_dir: false`). Validation (in `setup-schema.mjs`, and a copy of the same rule in `lib.mjs`'s
  `normalizeConfig`, since the vendored hooks can't import the UI code): a relative path inside the repo, no `..`, and no folder the UI's file reader refuses, i.e.
  `isSecretFile(<plans_dir>/x.md)` from `packages/cli/src/ui/tasks.mjs` must be false (this rules out `.git/`,
  `.shipline/`, `.ssh/`, `.aws/` and the like). Setup shows an inline error; the hooks fall back to `docs/plans`.
- Worktree chats: paths are repo-relative and resolved against the checkout the session runs in, so each worktree or
  branch has its own copy, and the shared store holds only the bookkeeping.

**Out**

- Moving existing tasks. Tasks started before this change (no recorded paths) keep reading `plan.md` and
  `wireframes.html` from their task folder, even when resumed.
- `brief.md` and `verification.md` stay in `~/.shipline`, with no option to move them.
- Deleting plans from `docs/plans` after merge. They're kept as history.
- Any change to how approval is asked or recorded.

## Surface area

- **Hooks and CLI (vendored templates, Node 18):** `lib.mjs`, `stage.mjs`, `rules.md`, `config.yml` template. Known
  hashes are regenerated, with exactly one 3.0.0 hash per path.
- **UI server:** `tasks.mjs` (task view and document list), and the setup schema (new key).
- **UI client:** Setup config form, config edits and types; the task panel and review panel open repo docs by their repo
  path.
- **Data model (manifest, `task` object):**
  `task.docs = { plan: "docs/plans/<task>.md", wireframes: "docs/plans/<task>.wireframes.html" }`, where `<task>` is
  `manifest.task.slug`, the task folder's name (e.g. `SCRUM-8-show-relative-time-ago-label-next-to-ticket-stat`). It is
  already built by `slugify` (plus the ticket key) at `start` and is unique in the store, so it is safe as a file name;
  the clash rule below adds `-2` when a file of that name already exists in the checkout. Repo-relative, POSIX
  separators, set once at start. `task.docs` is `null` when `plans_dir` is `false`. A manifest without `docs` (older
  task) means the task-folder files.
- **API:** the task view's `files` entries for the plan and wireframes gain `repoPath` (repo-relative). The client opens
  those through the existing repo-file view (`GET /api/file?path=<repoPath>`; `resolveRequested` in `tasks.mjs`
  already serves any repo file that `isSecretFile` doesn't refuse, which the `plans_dir` validation guarantees), not the
  task-folder path. The repo `wireframes.html` renders as it does today from the store: in the review panel's sandboxed
  iframe, loaded with `GET /api/file?path=<repoPath>&raw=1` (served under `Content-Security-Policy: sandbox`); the plan
  renders as Markdown from the default text response. No new endpoints.

## Files to touch

- `packages/cli/templates/shipline/bin/lib.mjs` (modify):
  - `plans_dir` in `DEFAULT_CONFIG` and `normalizeConfig` (string or `false`; anything else is the default);
  - a helper `taskDocPaths(root, manifest, taskDir)` that returns the absolute plan and wireframes paths (recorded repo
    paths or the task folder);
  - `scopeOf` treats the task's own doc paths as in scope;
  - the plan step text (line ~684) names the plan file generically;
  - the step list's `document: 'plan.md'` (line ~550): for a task with `task.docs`, the Plan step's document resolves to
    the repo plan path through `taskDocPaths` (callers that show a step's document use the helper, not the literal).
- `packages/cli/templates/shipline/bin/stage.mjs` (modify):
  - `start` computes `task.docs` with the `-2` clash rule (checks the checkout and the paths of other open tasks);
  - the plan reader (line ~284) and `describeCurrent` use `taskDocPaths`, and `describeCurrent` prints the exact paths
    to write;
  - `status` shows them.
- `packages/cli/templates/shipline/config.yml` (modify): documents `plans_dir` (commented default `docs/plans`, and
  `false`).
- `packages/cli/templates/claude/skills/shipline-workflow/rules.md` (modify): plan and wireframes go to the paths
  `stage.mjs` prints; they're committed at Commit & PR; the PR description links them; brief and verification stay in
  the task folder.
- `packages/cli/src/known-hashes.json` (modify): regenerated with `node scripts/hash-templates.mjs` from
  `packages/cli`.
- `packages/cli/src/setup-schema.mjs` (modify): `plans_dir` in `top` keys plus validation.
- `packages/cli/src/ui/tasks.mjs` (modify):
  - `readTask` and `taskFiles` list the repo plan and wireframes (from `task.docs`, resolved against the context's repo
    root) with `repoPath`, alongside the store files;
  - the auto-open mtime detection follows the repo wireframes.
- `packages/ui/src/lib/types.ts` (modify): `repoPath?: string` on task files; `plans_dir` in the config model.
- `packages/ui/src/pages/setup/config-form.tsx` (modify): the Plans folder field and the "Keep plans out of the repo"
  switch.
- `packages/ui/src/pages/setup/config-edits.ts` (modify): emit `plans_dir`.
- `packages/ui/src/components/task-panel.tsx` (modify): a doc with `repoPath` opens as a repo file in the review panel;
  a repo `wireframes.html` opens in the same sandboxed iframe view as today (raw URL with `repoPath`).
- `packages/ui/src/pages/chat/chat-page.tsx` (modify): the plan auto-open (on the plan question) targets the repo plan
  when the task has one.
- `packages/cli/test/stage-lifecycle.test.mjs` (modify):
  - `start` records `task.docs`;
  - the clash gives `-2`;
  - `plans_dir: false` gives `docs: null`;
  - an old manifest still reads the task-folder `plan.md`.
- `packages/cli/test/stage-check.test.mjs` (or the file holding the `scopeOf` tests; modify): the task's own plan and
  wireframes are never "outside the plan".
- `packages/cli/test/setup-schema.test.mjs` (modify): `plans_dir` validation.
- `packages/cli/test/ui/tasks.test.mjs` (modify): `files` carries `repoPath` for repo docs; the store-only layout is
  unchanged for old tasks.
- `packages/cli/test/fixtures/yaml/expected/*.yml` (modify, only if the emitter output changes for the new key).
- `docs/configuration.md` (modify): `plans_dir`.
- `docs/usage.md` (modify): where documents live.
- `packages/cli/CHANGELOG.md` (modify): a 3.0.0 entry.
- `README.md` (modify): replace "task artifacts kept outside the repo" wording, if present.

## Behavior & edge cases

- **`plans_dir` missing:** `docs/plans`. **`false`:** today's layout, task folder only. **Invalid** (absolute, `..`,
  `.git/`, `.shipline/`): the hooks fall back to the default and Setup shows an inline error.
- **The folder doesn't exist:** Claude creates it when writing; `start` doesn't create files or folders in the repo.
- **Clash:** checked at `start` against files in the checkout and against `task.docs` of open tasks in the store. Suffix
  `-2`, `-3`, … is applied to both files together.
- **A task without wireframes:** the path is recorded; there's just no file. The UI lists only files that exist.
- **Worktree chats:** a path resolves against the session's own checkout. Opening a task from the main project whose
  docs live only in a worktree shows them from the chat's worktree (the UI context of that chat); the main checkout
  simply has no file yet.
- **Branch switch:** if the plan file is missing in the current checkout (e.g. the developer switched branches),
  `stage.mjs status` says "plan not found at <path>", and the approval flow behaves as when no plan is written.
- **Commit approval:** the plan is part of the fingerprint, so editing it after "Ready to commit" invalidates the approval
  like any code edit.
- **Plan approval** is unchanged: it records the answer, not a hash of the plan.
- **Security:** the repo docs are ordinary repo files; the any-file reader's secret rules are unchanged. `.shipline/` is
  still refused.

## Constraints

- Hooks stay Node 18 compatible; no new dependencies.
- Manifest stays v2: `task.docs` is an optional addition, and older manifests must keep working.
- Template hashes: exactly one 3.0.0 hash per path.
- Old tasks and `plans_dir: false` must behave exactly as today.

## Verification

- `pnpm -r test`, typecheck, `pnpm format:check`, build and `pnpm a11y` (the Setup form state) all pass.
- **Manual, in a scratch repo:**
  1. Start a task, and see `stage.mjs status` print `docs/plans/<task>.md`.
  2. Have Claude write the plan, and see the panel open on it at approval.
  3. Run `stage.mjs check`, and confirm it doesn't list the plan as outside the plan.
  4. Commit & PR, and confirm the PR contains `docs/plans/<task>.md` and its description links it.
- **Setup:** switch on "Keep plans out of the repo", start a task, and see the plan go to the task folder.
- **Old tasks:** resume SCRUM-8 (an existing task), and its plan is still read from `~/.shipline`.

## Open questions

- None blocking. **Accepted trade-off:** plans accumulate in `docs/plans/` over time, and nothing prunes them.
