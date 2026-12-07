# Review: Plan and wireframes in the repo (3.0.0)

## 1. Verdict

Ready after must-fixes (3 must-fix items, all small).

## 2. Paraphrase

**What the plan proposes.** Today a task's plan and wireframes are written to `~/.shipline/projects/<key>/tasks/<task>/`. The plan moves them into the repo at `docs/plans/<task>.md` and `docs/plans/<task>.wireframes.html`, so they get committed and linked from the PR. A new config key `plans_dir` sets the folder. Missing means `docs/plans`. `false` keeps today's behaviour. At `stage.mjs start` the manifest records `task.docs` (repo-relative paths, with a `-2`/`-3` suffix on a name clash). Every reader (stage.mjs, scope check, rules, UI Documents tab, review panel, plan auto-open) uses those recorded paths. Old tasks without `task.docs` keep reading from the task folder. The scope check always treats the task's own two files as in scope. The Setup page gets a folder field and a "keep out of the repo" switch.

**How the system works today, according to the plan.** The plan and wireframes are fixed filenames (`plan.md`, `wireframes.html`) in the task folder in the store. `lib.mjs` and `stage.mjs` read them from there. The manifest is v2 with a `task` object. The UI lists store files and opens them by store path. A generic repo-file endpoint (`GET /api/file?path=`) already serves repo files. `brief.md`, `verification.md`, `manifest.json` and `owner.json` are store-only and stay that way.

## 3. Must-fix

1. **Wireframes display path (Files to touch, `task-panel.tsx`, and API section).** The plan says a doc with `repoPath` opens "as a repo file in the review panel". It doesn't say how an HTML wireframe is shown. `/api/file` returns `{path, content}` text by default, and a rendered HTML view needs `raw=1`, which is sandboxed. The builder doesn't know whether the existing wireframe viewer (whatever renders the store `wireframes.html` today) must be reused with a repo source, or whether the review panel shows raw HTML text. Fix: state which viewer renders repo wireframes, and whether it uses `raw=1`.

2. **`<task>` naming is undefined (Scope, Data model).** `docs/plans/<task>.md` appears throughout, but the plan never says what `<task>` is (task id, ticket key such as `SCRUM-8`, or a slug of the title), or how it is sanitised for a filename. The id is also the input to the `-2` clash rule. Fix: name the exact manifest field and its sanitising rule.

3. **Scope check and the non-`docs/` folder (API section, Scope check).** The plan says `/api/file` is "already allowed for files under `docs/`". In `packages/cli/src/ui/tasks.mjs` `resolveRequested`, any non-secret, existing, under-2MB repo file is allowed, with no `docs/` rule. The claim is wrong, but it hides a real question: a `plans_dir` such as `.github/plans` or one matching `isSecretFile` would be refused or rendered differently. Fix: correct the sentence, and say what happens if the plans folder or file name trips `isSecretFile`. Setup validation could reject such folders.

## 4. Optional (non-blocking)

- The `scopeOf` fix: say it reads `manifest.task.docs` directly. Its signature `(root, manifest, planText, cfg)` has no `taskDir`, so the builder shouldn't add a parameter. `taskDocPaths(root, manifest, taskDir)` is only needed by the plan reader and `describeCurrent`.
- `plans_dir` normalisation for non-string/non-false values (`true`, `""`, `null`): the plan says "anything else is the default". `true` and `""` are worth listing in the tests.
- Setup form: say what the folder field does while the switch is on (kept, disabled, or cleared in the YAML).
- The plan says the "Files to touch" list includes the `stage-check.test.mjs` "or the file holding the `scopeOf` tests". The file exists; drop the hedge.
- Windows path separators: `task.docs` is POSIX but is resolved with `path.join`. One line would settle this.
- The README step is "if present". Grep it before building.

## 5. Files-to-touch check

All "modify" paths exist: `lib.mjs`, `stage.mjs`, `config.yml`, `rules.md`, `setup-schema.mjs`, `ui/tasks.mjs`, `task-panel.tsx`, `config-form.tsx`, `config-edits.ts`, and the four test files (`stage-lifecycle`, `stage-check`, `setup-schema`, `ui/tasks`). The plan references `chat-page.tsx`, `types.ts`, `known-hashes.json`, `docs/configuration.md`, `docs/usage.md`, `CHANGELOG.md` and `README.md`. I did not check these, but `chat-page.tsx`, `known-hashes.json` and `CHANGELOG.md` appear in git status as modified, so they exist. Lines cited in `lib.mjs` (~684) and `stage.mjs` (~284) match. Also in `lib.mjs`, the plan step's `document: 'plan.md'` (line 550) is a literal that the plan's "the step's `document`" bullet covers in scope, but it is not named in Files to touch. Add that line.

Not listed but described: the `lib.mjs` step definition at line ~550 (`document: 'plan.md'`). Nothing else is missing.
