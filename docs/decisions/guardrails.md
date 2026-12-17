# Guardrails, rails and trust

As of 3.1.0 the guardrails are the only hard enforcement Shipline has. A PreToolUse hook (`guard.mjs`) applies nine
always-on rails (`deny`, `ask` or `off`) and `protected_paths` to every Claude Code tool call, with or without a task,
and it stops Claude from editing the task store's progress files. Nothing blocks the order of steps any more. Task
progress and the developer's recorded answers are shown, not enforced. The user-facing reference is
[docs/guardrails.md](../guardrails.md); this file records how the area got here and why.
4.0.0 (the desktop app's machine setup, where `loadConfig` reads `machine/config.yml`, and the dev-server deny in UI
chats) is still described in docs/plans/ until 4.0.0 ships.

## Timeline

- pre-1.0 (2026-11-04, initial commit `1dba7ec`): the v1 hub got org, project, role and stage guardrail rules, versioned
  workflow templates and custom agents, all decided server-side. The hub was removed the same day (`5afbc26`, the
  cleanup-rollout plan). Source: shipline-guardrails-templates.md
- 1.0.0 (2026-11-06): the first public release carried three pre-release builds. Trust (built as 0.8.0, `fbab938`):
  answer-based confirmations, the guard on progress files, the CI gate and the leftover-process button. Teams phase 3
  (0.13.0, `cf30420`): `parseCommand`, eight rails, `protected_paths`, named `actions` for stage blocks and the Verify
  scope check. Teams phase 4 (0.14.0, `3da6379`): `confirmations: light` with `checkpoint` stages. The 1.0.0 commit also
  hardened the rails and reset upgrade history. Source: shipline-trust.md, shipline-teams-phase3.md,
  shipline-teams-phase4.md
- 1.1.0 (2026-11-09): a guardrails switch and the confirmations preset at setup. Source: CHANGELOG only (no plan in
  this area)
- 1.3.0 (2026-11-13): the deploy, migrate and release matchers learned more tools and runners (`uv run`, `poetry run`
  and others), and more lockfiles joined the default `protected_paths`. Source: CHANGELOG only
- 2.1.0 (2026-11-17): the `install_packages` rail (default `ask`, including on existing repos) and `fail_first` for
  bugfixes. Source: shipline-guardrails-2-1.md
- 2.2.0 (2026-11-20): the enforcement hotfix. `run-hook.mjs` makes hook crashes visible, `.shipline/bin/` is upgraded
  all or nothing, `check` records the fingerprint after the commands run, Bash writes count against stage blocks and
  test files pass at Reproduce. The same release added the credential-rail refinements and `SHIPLINE_NONINTERACTIVE`
  (from the dev-loop plan, another area). Source: shipline-2-2-0-hotfix.md
- 3.0.0 (2026-11-30): one standard path. Stage blocks, named actions in blocks, the scope question, light
  confirmations, answer-gated steps, `fail_first` and the CI check were removed. The guardrails and the store
  protection stayed unchanged. Source: shipline-3-0-0-standard-path.md (another area; it is what removed most of the
  above)
- 3.1.0 (2026-12-11): no rail changes. The guard's lost-task warning now fires only on an edit, not on a read.
  Source: CHANGELOG only

## How it works now

- **Wiring.** `packages/cli/templates/settings-hooks.json` is merged into the repo's `.claude/settings.json`. Every hook
  event runs `node "$CLAUDE_PROJECT_DIR/.shipline/bin/run-hook.mjs" <guard|session-start|prompt-submit|record-answer>`
  behind an `if command -v node` check that prints a Node-missing `systemMessage`, with no `|| true`. The PreToolUse
  matcher is `Edit|Write|MultiEdit|NotebookEdit|Bash|Read|Grep`. Glob is deliberately left out.
- **`run-hook.mjs`** imports only `node:` builtins. It wraps `process.stdout.write`, installs crash handlers and then
  `await import`s the named script. On a crash it prints `Shipline <name> hook crashed: ...` as a `systemMessage`, or
  to stderr if the hook had already written output, and exits 0.
- **`guard.mjs` order:**
  1. Store protection, for every session: it denies file-tool writes to `state/`, `approvals/` and
     `tasks/<slug>/manifest.json` in the store, and any Bash command that names the store with one of those, or that
     runs `record-answer.mjs` (`isProtectedStorePath`, `bashReachesProgress`, message `STORE_DENY`). An error here
     skips only this step.
  2. `railDecisions`: the rails, then `protected_paths`. A deny ends the call. An ask is held until the end.
  3. The lost-task warning (no task, but the branch belongs to an unfinished task).
  4. The held ask is emitted. With `SHIPLINE_NONINTERACTIVE=1` it becomes a deny.

  Every deny and ask is written to `state/<session>.decision.json`, which `stage.mjs explain` reads. If `config.yml`
  can't be read, the rails use `defaultConfig()` and every call says so.
- **`lib.mjs` (vendored, Node 18+, no dependencies):**
  - `RAIL_IDS`, `RAIL_LEVELS` and `RAIL_DEFAULTS`.
  - `DEFAULT_PROTECTED_PATHS`. A test keeps it identical to the shipped `config.yml`, and it is used only when the
    config can't be read.
  - `parseCommand` (splitting, quoting, unwrapping wrappers and runners, git global options) and `makeMatchCtx`
    (cached `package.json` reads).
  - `matchRail` and `matchRailTier`. A "soft" tier always asks, even for a rail at `deny`: env loaders and
    `.env.<name>` reads.
  - `matchAction`, now used only inside the deploy and migrate rails, and `matchInstallPackages`.
  - `bashWriteTargets`, shared by `protected_paths` and `agent_config`.
  - `isCredentialPath` and `credentialTier`.
  - `defaultBranches`, cached in `<store>/state/default-branch.json` for 10 minutes.
  - `railReason`, which gives the text "Shipline rail <id>: <what>. <how>. To change this rail: ...".
  - `scopeOf`, `TEST_GLOBS` / `isTestPath` and `fingerprint`.
- **Config keys** (`.shipline/config.yml`): `rails.<id>`, `rails_commands.{deploy,migrate,install_packages}`,
  `protected_paths` and `scope_check.{enabled,sensitive_extra}`. A rail left out uses its default. An unknown rail or
  value is a warning (`validateGuardrails` in `packages/cli/src/setup-schema.mjs`), and the default is used.
  `setup-schema.mjs` keeps its own copy of the rail ids in `KNOWN_FIELDS.config.rails`.
- **Recorded answers.** `record-answer.mjs` is a PostToolUse hook on `AskUserQuestion`. It matches the exact texts in
  `FIXED_QUESTIONS` (`plan`, `commit`, `push_mode`, `push`) and writes `answers.<kind> = { answer, at }` into the bound
  task's manifest. It blocks nothing. The guard stops Claude from writing those answers itself.
- **`stage.mjs check`** runs `commands`. It records the post-run fingerprint, with a note listing any files the checks
  changed, and stores the scope (`changed`, `sensitive`, `outside_plan`) in `manifest.checks.scope`. The diff is taken
  from the merge-base with the default branch, or from `task.base_commit`. The scope is printed and shown in the task
  panel. Nothing is asked.
- **Upgrade.** `packages/cli/src/upgrade.mjs` refuses with exit 1, before writing anything, when any Shipline-owned
  file in `.shipline/bin/` has local edits. `--force` overrides this. It also warns when edited hook entries in
  `settings.json` still run the scripts directly, without `run-hook.mjs`.
- **UI.** The Setup Guardrails page is `packages/ui/src/pages/setup/guardrails-section.tsx`. It has the rail selects,
  the `protected_paths` and `rails_commands` lists, the scope-check switch and the "defence in depth" notice, and it
  saves through the normal config save. Its summary card is in `setup-hub.tsx`.
- **Leftover processes** (POSIX). After Stop, `packages/cli/src/ui/chat.mjs` (`watchOrphans`, `killOrphans`) checks the
  chat's process group. It emits SSE `chat` events `orphans` and `orphans-cleared`. `POST /api/chats/:id/kill`
  (`chat-routes.mjs`) sends SIGKILL to the group.

## Key decisions

### Guardrails are the only hard enforcement; nothing blocks a step order (3.0.0)
Stage blocks, confirmation gates and the CI check were removed. "Restricting them" drove users away, the maintainer
included. The rails, `protected_paths`, the store protection, `SHIPLINE_NONINTERACTIVE` and the decision record stayed.
A constraint of that release: rail and protected-path behaviour must not change.

### Hooks are defence in depth, not a security boundary (1.0.0)
The rails stop mistakes, not a determined user or agent. The docs and the Setup notice point to Claude Code's `sandbox`
and managed settings (`permissions.deny`) for limits that hold. Sandbox, network egress, managed-settings generation,
MCP blocking and secret scanning were kept out of scope on purpose. Shipline defers to Claude Code for those.

### Deny only the clearly destructive; ask for the rest through Claude Code's own prompt (1.0.0)
This is the "friction budget". The deny defaults are `force_push_default`, `pipe_to_shell` and `print_credentials`.
Everything else defaults to `ask`, which returns `permissionDecision: 'ask'`, so the developer sees the prompt they
already know. The choice rests on the 2026-11-05 research synthesis (`.claude/research/ai-dev-guardrails-synthesis-2026-11-05.md`).

### Rails run for every session, before any task logic (1.0.0)
Rails and protected paths apply with or without a task, in any stage mode. They run before the guard's "no task" and
"path outside the repo" exits (a review must-fix). That way the credential rails can match `~/.ssh/**` and
`~/.aws/**`. Protected paths and `agent_config` match only paths inside the repo.

### Strictest wins: deny over ask (1.0.0)
All matching rules are collected. Any deny wins, then any ask. The rule first appeared in the v1 hub ("lower levels can
only tighten") and was kept for the CLI rails.

### Parse the command; don't regex the text (1.0.0)
Team-written regexes were easy to get past (`git -c x commit`, `cd sub && git commit`, `npm run release`).
`parseCommand` splits outside quotes, sees through `env`, `sudo`, `VAR=`, `nohup` and the like, and goes one level into
`sh -c` and package-script bodies. Variables aren't expanded. Text it can't parse falls back to simple matching. It
never throws, and any guard error fails open.

### Protected paths ask, never deny, and share one Bash write helper with `agent_config` (1.0.0)
`protected_paths` covers the file tools, plus Bash writes found by `bashWriteTargets` (`>`, `>>`, `tee`, `sed -i`, `mv`,
`cp`, `rm`). Both checks use the same helper so they always see the same targets (a review must-fix). Paths under
`.claude/` and `.shipline/` are left to `agent_config`, so the two never overlap.

### The default branch is cached per repo in its own file (1.0.0)
The branch comes from `origin/HEAD`, else `main`, else `master`, cached for 10 minutes in
`<store>/state/default-branch.json`. It isn't kept in the session file, because sessions without a task have no session
file and `stage.mjs start` overwrites it (a review must-fix). If nothing resolves, the push rails match both `main` and
`master`.

### Credential rails name the file, not the command (1.0.0, refined 2.2.0)
The phase 3 plan listed reader commands (`cat`, `head`, ...) and denied bare `printenv` and `env`. The code instead
denies any command that names a credential file, unless the command never prints contents (`ls`, `cp`, `rm`, ...). In
2.2.0, `printenv NAME` became allowed for names that don't look secret. The plan and the code disagree here; the code
wins, and docs/guardrails.md describes the code.

### Progress changes only through `stage.mjs` and the developer's answers (1.0.0)
Trust found that "ask the developer first" was only an instruction: Claude could pass `--confirmed`, edit
`manifest.json`, or run the recorder. The guard now denies those for every session, before the "no task" exits.
Answers are captured by a PostToolUse hook that reads `tool_response.answers`, falling back to `tool_input.answers`.
That field was confirmed in a real `claude -p` run with claude 2.1.317 on 2026-11-04. Only exact fixed question texts
count. The `Edit(~/.shipline/**)` allow rule stays because task artifacts need it. The guard's deny runs first and wins
over it.

### Recorded answers are evidence, not gates (3.0.0)
The two fixed questions, "Approve this plan and start building?" and "Ready to commit and raise the PR?", are recorded
with their time and shown in the task panel. Nothing waits on them. This replaced the 1.0.0 design, in which `advance`
or `skip` was refused until an unused, fresh approval existed.

### New rails reach existing repos at their default without a config edit (2.1.0)
`config.yml` belongs to the team and is never rewritten. A rail missing from the file uses `RAIL_DEFAULTS`, so
`install_packages` arrived at `ask` on upgrade, and the changelog said so. (In phase 3, `upgrade` instead wrote every
new rail as `off` for older repos. The 1.0.0 upgrade-history reset made that moot.)

### `install_packages`: no network, and lockfile restores never ask (2.1.0)
The rail is there because of slopsquatting: about 20% of AI-suggested packages don't exist, and attackers register those
names. Hooks make no network calls, so nothing is checked on a registry, and the prompt asks the developer to check each
name. Bare restores (`npm install`, `npm ci`, `pip install -r ...`, `bundle install`) and local paths, workspace refs
and tarballs never match. A name that is already a dependency still asks, because a version change fetches it. An `npx`
of a package is "listed" (no prompt) if a `package.json` from the folder up to the repo root has it, or if
`node_modules/.bin/<tool>` exists. `pnpm dlx`, `yarn dlx`, `uvx` and `pipx run` always ask.

### Fail open, but always visibly (2.2.0)
A crash in Shipline's own code must never block the developer. Before 2.2.0, `|| true` turned enforcement off silently.
`run-hook.mjs` imports the hook in the same process; a child process was rejected to keep hook latency flat. It writes
the crash message to stderr once the hook has printed anything, because Claude Code reads stdout as JSON only when it is
exactly one object. The warning shows on every affected call; the user chose that.

### `.shipline/bin/` upgrades as one unit (2.2.0)
Replacing `guard.mjs` while keeping an edited `lib.mjs` could crash the hooks when the new scripts need new exports. So
`upgrade` refuses before writing anything (exit 1) unless `--force`. Files that a team added there are ignored.
`--dry-run` reports the refusal. `--all` marks that repo as failed and carries on.

### `check` records the code as it is after the commands ran (2.2.0)
Checks that write files git doesn't ignore (coverage, `tsbuildinfo`, `eslint --fix`) made Verify loop forever. The
post-run fingerprint is recorded, with a note listing the changed files. The user accepted the trade-off: a check that
rewrites tracked source counts as checked on the rewritten code.

### Glob isn't gated; hooks need Node 18+, the CLI and UI need 22+ (2.2.0)
Glob returns names only, never contents. The vendored hooks stay on Node 18 so that they run on more machines than the
CLI does.

### The scope check reports, it doesn't ask (3.0.0)
Phase 3 added a `scope` confirmation at Verify against "gaming": edits to tests, lint or CI config, and files outside
the plan. Since 3.0.0, `check` prints the scope and the task panel shows it, and Claude is told to explain it. Since
2.2.0 the diff is taken from the merge-base, and a newly added test file isn't "sensitive". `outside_plan` is `null`
(unknown), never empty, when there is no plan or no "Files to touch" section.

### Leftover processes: the developer decides (1.0.0)
After Stop, processes still running in the chat's group are shown, with a **Kill them** button. They are never killed
automatically. On Windows nothing extra is needed, because `taskkill /T` already kills the whole tree.

## Superseded or removed

- **v1 hub guardrails and workflow templates** (pre-1.0). Path, Bash and tool rules at org, project, role and stage
  level, versioned templates with stage types, custom agents passed with `--agents`, and a template switch.
  `packages/shared/src/guardrails.ts` and `apps/api` held them. They were removed 2026-11-04 with the whole hub
  (`5afbc26`), when the product became the CLI. The hub's Prisma, Electron and node-pty install weight and a misleading
  README were the stated reasons.
- **Answer-gated confirmations** (1.0.0 → 3.0.0). These were `approvals/<session>.jsonl`, `pending_confirm` in the
  session state, `confirmQuestion`, the removal of `--confirmed` / `--force`, and `confirmed`/`skipped` provenance on
  stages. 3.0.0 replaced them with non-blocking answers in the manifest. The guard still protects `approvals/` and
  `MERGE_DIRS` still lists it, but nothing writes there now.
- **The CI gate** (1.0.0 → 3.0.0). It was made of `ci-check.mjs`, `.github/workflows/shipline.yml`, `ci.missing_block`
  and `ci.skip_label`, the `stage.mjs pr-summary` block, the Setup CI page and the "failed before, passed after" line.
  It was removed in 3.0.0, and `upgrade` deletes `ci-check.mjs` (`MIGRATED_FILES`). The trust plan had accepted that a PR
  could relax its own gate. The code shipped in 1.0.0 instead read the checker and config from the base branch. The plan
  and the code disagreed, and the code wins.
- **Named `actions` in stage blocks** (`{ actions: [commit, push, pr, merge, release, deploy, migrate] }`) and the
  upgrade rewrite of the shipped verify regex (1.0.0 → 3.0.0). They went with stage blocks. `matchAction` survives
  inside the deploy and migrate rails.
- **The Verify `scope` question** and `scope_accepted` (1.0.0 → 3.0.0). The scope is now report-only.
- **Light confirmations** (1.0.0 → 3.0.0). This was `confirmations: standard | light`, the `checkpoint: true` stage
  field, `needsAnswer` in `lib.mjs` and its copy in `packages/ui/src/lib/confirmations.ts`. They went with
  `confirm_to_advance`. `confirmations` is in `DROPPED_CONFIG_KEYS`.
- **`fail_first`** (2.1.0 → 3.0.0). This was `note`, `section` or `proof`, plus `stage.mjs check --expect-fail` and the
  Reproduce note. It was removed when workflows and their Reproduce stage went. `fail_first` is in `DROPPED_CONFIG_KEYS`.
- **2.2.0 A1 and A5** (2.2.0 → 3.0.0). A1 let test files through stage blocks at Reproduce, and A5 checked Bash write
  targets against stage `tools:` blocks. Both were dropped with stage blocks. `bashWriteTargets` still feeds
  `protected_paths` and `agent_config`.
- **The guardrails switch at setup** (1.1.0 → 3.0.0). It wrote every rail as `off` and an empty `protected_paths`, and
  it went when `init` stopped asking questions. The phase 3 rule that `upgrade` writes rails as `off` for pre-0.13 repos
  went with the 1.0.0 upgrade-history reset.
- **Phase 3's credential rail as a list of reader commands**, and the deny on `printenv NAME`. Both were replaced by
  file-based matching (1.0.0) and by the 2.2.0 refinements.

## Known limits and open questions

- **Parsing is best effort.** It misses aliases, shell functions, `eval`, a script written and then run, other tools
  that push (IDEs, git GUIs), indirect writes (`python -c`, `node -e`, `npm run <script>`, build tools), and anything
  deeper than one level of `sh -c` or package-script indirection. The deploy, migrate and install patterns will never be
  complete. `rails_commands` is the escape hatch.
- **`ask` in `auto` and `bypassPermissions`.** In a check with claude 2.1.318 in headless (`claude -p`) mode, the hook's
  ask kept the command from running in `manual`, `auto` and `bypassPermissions` alike. Nobody has checked what a person
  sees in an interactive `auto` or `bypassPermissions` session. The docs advise `deny` where a prompt can't be relied
  on.
- **Default branch detection relies on `origin/HEAD`**, which some clones don't set. The fallback is `main`/`master`.
- **Store protection matches command text.** A path built from pieces gets past it. This gap was accepted in the trust
  plan.
- **Grep:** it asks only when its `path` or `glob` names a credential file. An un-ignored `.env` matched by `**/*` is an
  accepted risk.
- **`npx` of a listed tool asks until `node_modules` exists.** Accepted.
- **A readable `config.yml` without `protected_paths` protects nothing.** The defaults apply only when the file can't
  be read.
- **The rail ids are listed twice:** `RAIL_IDS` in `lib.mjs` and `KNOWN_FIELDS.config.rails` in `setup-schema.mjs`.
  Adding a rail means touching both, plus the `config.yml` template, `guardrails-section.tsx`, docs/guardrails.md,
  `known-hashes.json` and the tests.
- **Scope check:** `changed` is `null` outside git or without a base commit, and `outside_plan` depends on the plan's
  "Files to touch" section being parseable (backticked paths or paths at the start of a bullet).
- **Leftover processes:** POSIX only. The notice is lost if the UI server restarts. PID reuse was never addressed.
- **Legacy `approvals/`:** it is still protected and merged during store migration, though nothing writes to it since
  3.0.0. It could be dropped.
- **The trust plan's open check:** the `answers` field in an interactive terminal session (not `-p`) was never recorded
  as verified in the plan.

## Ideas, not built

### Configurable path, command and tool rules (from shipline-guardrails-templates.md, planned for the v1 hub)
The CLI has fixed rails plus `protected_paths`, which can only ask. The hub design let a team write its own rules, each
with a short reason shown on deny or ask. There were three kinds:
- **Path rules:** a glob, an action (`read` and/or `edit`) and an effect (`allow | ask | deny`).
- **Bash rules:** Claude Code permission syntax, `Bash(prefix:*)`, applied to each sub-command.
- **Tool rules:** `WebFetch`, `WebSearch`, `NotebookEdit`, `mcp__<server>__*` or a single MCP tool.
Rules from all levels were combined, with the strictest winning, and the reason named the winning rule. Patterns were
validated on save. This was built in the hub and removed with it. Tool and MCP rules would reopen the "MCP governance is
out of scope" decision.

### PR size signal (from shipline-guardrails-2-1.md, planned for after 2.1.0)
This was guardrails backlog item 2, deferred in 2.1.0. The scope check would report the diff's line and file counts,
and a warning would fire above a limit. The original idea was a warning in the CI check, which no longer exists. Today
it would be a line in `stage.mjs check`'s scope output and the task panel.

### Prompt-injection note for tickets (from shipline-guardrails-2-1.md, planned for after 2.1.0)
This was backlog item 3, deferred in 2.1.0. It would tell Claude to treat ticket text fetched from GitHub, Jira or
Linear as data, not instructions. In 2.x this was to go in the ticket stage's rules file. Since 3.0.0, the place would
be the `understand` section of `.claude/skills/shipline-workflow/rules.md`.

## Sources

- shipline-guardrails-templates.md: (c) superseded. It was built in the v1 hub before 1.0 and removed 2026-11-04 with
  the hub.
- shipline-teams-phase3.md: (a) shipped in 1.0.0 (built as 0.13.0). The rails, `protected_paths`, `parseCommand` and
  the scope check are still current. Named actions and the scope question were removed in 3.0.0.
- shipline-teams-phase4.md: (a) shipped in 1.0.0 (built as 0.14.0), then (c) removed in 3.0.0.
- shipline-trust.md: (a) shipped in 1.0.0 (built as 0.8.0). The store protection and the leftover-process button are
  still current. Answer gates and the CI gate were superseded in 3.0.0.
- shipline-guardrails-2-1.md: (a) shipped in 2.1.0. `install_packages` is still current. `fail_first` was removed in
  3.0.0.
- shipline-2-2-0-hotfix.md: (a) shipped in 2.2.0. A2, A3, A4 and A6 are still current. A1 and A5 were removed in 3.0.0.
