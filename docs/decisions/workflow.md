# The workflow: tasks, stages, the standard path and plans

As of 3.1.0 every task follows one fixed, nine-step **standard path** (`understand`, `explore`, `plan`, `build`, `test`,
`verify`, `review`, `pr`, `followup`). Claude records progress with `node .shipline/bin/stage.mjs`, and the progress is an
indicator only: no hook blocks a step order, and the only hard enforcement left is the guardrails. Two fixed questions
(plan approval, commit) and two follow-up questions (push mode, push) are recorded as answers but block nothing. A task's
plan and wireframes are written into the repo (`docs/plans/` by default) and committed with the PR; the rest of the task
data lives in the per-repo store under `~/.shipline`.
4.0.0 (machine mode, the desktop app, the dev-server guard) touches this area; those changes stay in `docs/plans/` until
4.0.0 ships.

## Timeline

- pre-1.0 (built before the first commit, removed 2026-11-04, git `5afbc26`): the v1 hosted hub: Jira-assignee tickets,
  per-stage approvals, then a continuous chat-first flow with `propose_stage_transition` and the `shipline/gates` GitHub
  check. Removed for the repo-installed CLI. Source: shipline-v1.md
- pre-1.0 (initial commit 2026-11-04): v2, the repo-installed workflow: `npx @forgeyard/shipline init`, `.shipline/`
  workflows (Feature, Bugfix, Hotfix) with stages, per-stage `guide`/`warn`/`block` enforcement through hooks,
  `confirm_to_advance`, manifests and resume. Task data moved out of the repo into `~/.shipline` the same day
  (`8ada5b4`). Source: shipline-v2-repo-init.md
- 0.10.0 (2026-11-05, git): teams Phase 1: detected test/lint/build commands, real default rules, the `/shipline-setup`
  nudge, `tracker: jira | github`, the `jira` stage renamed `ticket`, chat-first tasks (`task_dirs`). Source:
  shipline-teams-phase1.md, shipline-teams-roadmap.md
- 0.11.0 (2026-11-05, git): teams Phase 2: `stage.mjs check` with a code fingerprint, the `checks: true` gate, required
  `sections`, the richer `pr-summary`, the CI fingerprint match (`ci.stale_checks`). Source: shipline-teams-phase2.md
- 0.13.0 and 0.14.0 (2026-11-06, git): teams Phases 3 (guardrails) and 4 (the `light` confirmations preset). Source:
  shipline-teams-roadmap.md (detailed plans are in other areas)
- 1.0.0 (2026-11-06): first public release: Feature, Bugfix, Hotfix, Small change; stage tracking in `~/.shipline`;
  confirmations; `check`; the optional PR check. INTERFACE numbering restarted at 1. Source: (summarises the above)
- 2.0.0 (2026-11-16): `/shipline-workflow-designer`, drafts reviewed in Setup, five more shipped workflows (Spike,
  Refactor, Docs, Dependency bump, Release), `stage.mjs validate`, `draft`, `workflows --shipped`. Source:
  shipline-workflow-designer.md
- 2.2.0 (2026-11-20): part D, task lifecycle: SessionStart auto-bind, `abandon`, `owner.json`, `stale_task_days`,
  `side` pass, unbind on completion, `explain`, `status --all`, headless policy, credential-rail and scope-check fixes,
  worktree root detection. INTERFACE 2. Source: shipline-2-2-0-dev-loop.md
- 3.0.0 (2026-11-30): one standard path replaces the nine workflows; stage blocks, the side pass, the CI check, the
  designer, the tracker setting and the setup wizard are removed; `init` asks nothing; manifest v2; INTERFACE 3. Plan and
  wireframes move into the repo (`plans_dir`). Source: shipline-3-0-0-standard-path.md, shipline-3-0-0-plans-in-repo.md
- 3.1.0 (2026-12-11): the `followup` step gets `stage.mjs pr-feedback`, the UI's PR watcher and the push-mode questions;
  `step_log`/`sessions` in the manifest. The planned run-app release was not built. Source:
  shipline-3-1-0-verify-run-app.md (not built; PR follow-up came from another plan)

## How it works now

- **Templates installed into a repo** (`packages/cli/templates/`):
  - `shipline/bin/stage.mjs`: the task CLI. Commands: `start --title … [--ticket KEY] [--type …]`, `step <id>`,
    `step <id> --skip "<reason>"`, `finish`, `resume <task>`, `status [--all] [--json] [--verbose]`,
    `abandon [--reason …]`, `check`, `pr-feedback [--all]`, `explain`.
  - `shipline/bin/lib.mjs`: shared by every hook and by the UI server (`store.mjs` imports it). Holds `STEPS` (id, name,
    document), `FIXED_QUESTIONS`, `moveToStep`, `skipStep`, `finishTask`, `logStepEvent`, `taskDocPaths`,
    `stepRules`, `DEFAULT_STEP_GUIDANCE`, `fingerprint`, `scopeOf`, `listOpenTasks`, owner/decision helpers, and the
    rails.
  - `shipline/bin/guard.mjs` (PreToolUse on Edit, Write, MultiEdit, NotebookEdit, Bash, Read, Grep): rails,
    `protected_paths`, protection of the store's progress files, ask-becomes-deny under `SHIPLINE_NONINTERACTIVE=1`,
    and the decision record for `explain`. It reads no progress.
  - `shipline/bin/session-start.mjs`: lists open tasks with ages, collapses tasks idle longer than `stale_task_days`,
    auto-binds the single open task on the current branch (not on a detached HEAD, not in a UI chat).
  - `shipline/bin/prompt-submit.mjs`: adds "If this is a task, follow the Shipline standard path…" plus the active
    task's current step. Slash commands are skipped.
  - `shipline/bin/record-answer.mjs` (PostToolUse on AskUserQuestion): records an answer only when the question text
    matches a `FIXED_QUESTIONS` entry exactly.
  - `shipline/bin/run-hook.mjs`: the launcher every hook entry runs through; a crash lets the call through with a
    visible "hook crashed" message.
  - `claude/skills/shipline-workflow/SKILL.md` (how to run the path) and `rules.md` (one `## <Step>` section per step).
  - `claude/skills/shipline-setup/SKILL.md`: tailors `rules.md` and `commands`.
- **Steps:** `understand` (`brief.md`), `explore`, `plan` (the plan, plus wireframes for UI work), `build`, `test`
  (`stage.mjs check`), `verify` (`verification.md`, then always ask about the QA agent), `review`, `pr`, `followup`.
- **Step guidance:** `start` and `step` print the matching `## <Step>` section of `rules.md`, read at run time, so
  `/shipline-setup` edits take effect at once. A missing file or section falls back to `DEFAULT_STEP_GUIDANCE`.
- **Fixed questions** (`FIXED_QUESTIONS` in `lib.mjs`), recorded under `answers.<kind>` as `{ answer, at }`:
  - `plan`: "Approve this plan and start building?" (`Approve` / `Not yet`);
  - `commit`: "Ready to commit and raise the PR?" (`Yes, commit and raise the PR` / `Not yet`);
  - `push_mode`: "Push fixes to the PR as I make them, or ask you before each push?" (recorded as `auto` or `ask`);
  - `push`: "Push these fixes and reply to the comments?" (`Yes, push and reply` / `Not yet`).
- **Task store:** `~/.shipline/projects/<key>/` (key = last 80 characters of the encoded main checkout path plus 10 hex
  of its sha256; shared by every git worktree of the repo):
  - `tasks/<task>/manifest.json` (version 2): `task { slug, title, key, type, branch, created, updated, base_commit,
    docs }`, `complete`, `abandoned?`, `steps[{ id, status, reason?, updated }]`, `answers`, `checks`, `step_log`,
    `sessions`, plus the PR follow-up record;
  - `tasks/<task>/owner.json` (`{ session, last_seen }`), `brief.md`, `verification.md`;
  - `state/<session>.json` (the binding: `task_dir`, or `last_task` after a finish), `state/<session>.decision.json`.
- **Task docs in the repo:** `task.docs = { plan: "<plans_dir>/<task>.md", wireframes:
  "<plans_dir>/<task>.wireframes.html" }`, set once at `start`; `null` when `plans_dir: false`; absent on tasks started
  before 3.0.0 (they read `plan.md` from the task folder).
- **`stage.mjs check`:** runs `commands.test`, `lint` and `build` through the shell, keeps exit codes and a 40-line /
  4 KB tail, records the fingerprint (a git tree id from a temporary index, taken after the commands ran) and the
  `Scope:` line (test/lint/CI files edited, files outside the plan's `## Files to touch`).
- **`config.yml` keys in this area:** `branch_pattern` (default `"{type}/{key}-{slug}"`), `commands` (`test`, `lint`,
  `build`, `dev`), `plans_dir`, `skills`, `scope_check`, `stale_task_days`, `jira_project`.
- **UI server** (`packages/cli/src/ui/`): `tasks.mjs` (task view, documents, `readTask`, `finishTaskFromUi`),
  `sessions.mjs` (a chat's `task_dirs`), `pr-watch.mjs` (PR polling for tasks at `followup`), `dev-server.mjs` (the
  Preview tab's `commands.dev`). UI chats run with `SHIPLINE_UI_CHAT=1`.
- **UI:** `packages/ui/src/components/task-panel.tsx` (steps, answers, documents, checks, PR state), `lib/stages.ts`,
  `components/stage-dots.tsx`.

## Key decisions

### Shipline installs into the repo instead of being a hosted hub (pre-1.0, v2)
The v1 hub (API, DB, web UI, local service, Electron tray) was heavy to adopt and didn't guarantee that everyone using
Claude in a repo followed the same process. v2 commits `.claude/` and `.shipline/` so anyone who clones the repo gets
the flow with nothing to install. Shipline never handles Claude credentials and runs the user's own unmodified Claude
Code (no `--bare`, Agent SDK or setup-token), a constraint carried over from v1.

### Hooks are dependency-free Node 18 scripts that fail open (pre-1.0, v2)
Hooks run on every tool call, so they must be fast (budget about 100 ms), have no dependencies, and never brick Claude:
a malformed config or a crash lets the call through with a visible warning (`run-hook.mjs` since 2.2.0). The CLI and UI
need Node 22; the vendored hooks still run on Node 18 (CI job `hooks (Node 18)`).

### One standard path for every task; no workflow choice (3.0.0)
Nine workflow files, a "pick a workflow" step, stage blocks, a setup wizard and a CI check made engineers (the
maintainer included) walk away. Every task now follows the same nine steps, each scaled to the task. Teams change
behaviour by editing `rules.md`, not by configuring flows. No setting re-enables stage blocks (explicitly out of scope).

### Progress is an indicator; no hook blocks a step order (3.0.0)
`guard.mjs` keeps only guardrails, store protection, the non-interactive deny and the decision record. Stage blocks,
the side pass and anything that reads workflows were removed. The step model still enforces its own order inside
`stage.mjs`: moving forward past a `pending` step is refused (the message names it and shows the `--skip` form), and a
skip needs a reason.

### Skip rules (3.0.0)
`understand` can never be skipped. `pr` can't be skipped once the commit answer is "Yes". `finish` is allowed from any
step and marks the leftover pending steps skipped with "Task finished" (accepted deliberately, even though it can mark
`pr` skipped on a task that never committed). Moving back to an earlier step is allowed. The plan said moving back
changes nothing else; the code (`moveToStep`) also puts the step that was current back to `pending`. The code wins.

### Small changes still go through the path (3.0.0)
A typo, rename, config tweak or one-file fix states a one-line plan instead of asking for approval and may skip steps
that don't apply (explore, verify) with a reason. If it turns out bigger, Claude says so and treats it as a normal task.

### The task type is picked by Claude and is not a gate (3.0.0)
`feat`, `fix`, `chore`, `docs` or `refactor` (`TASK_TYPES`, default `feat`). It fills `{type}` in `branch_pattern` and
prefixes the commit. It replaced the workflow name in chat rows and the overview.

### Recorded answers, matched by exact text, block nothing (0.x, reshaped in 3.0.0 and 3.1.0)
`stage.mjs` prints the question word for word; Claude asks it with AskUserQuestion; `record-answer.mjs` stores the
answer only when the text matches. Claude can't write `manifest.json`, session state or answers, or run
`record-answer.mjs` (store protection in `guard.mjs`). A "Not yet" is recorded too; asking again keeps the newest.
v2 had already accepted that a hook can't prove a human confirmed; 3.0.0 dropped gating on answers altogether and kept
them as a record shown in the task panel.

### Rules are one file inside the skill, read on demand (3.0.0)
`.claude/skills/shipline-workflow/rules.md`, one `## <Step>` section per step, printed by `start`/`step`. It costs no
tokens per request, and `/shipline-setup` edits apply at once. The headings are the lookup keys and must not be renamed.
Replaced `.shipline/rules/<stage>.md` (21 files).

### Zero-question install (3.0.0)
`init` detects commands (`detect-commands.mjs`), installs the defaults, installs `wireframe-proposer` only when a UI is
detected (`detect-ui.mjs`), and prints one next step. `--yes` is accepted and does nothing (kept for scripts);
`--terminal` and the browser wizard are gone; `--dry-run` still previews.

### Commands are detected from files, never by running anything (0.10.0)
`detectCommands(root)` reads root files only: Node (package manager from the lockfile; npm's "no test specified"
placeholder ignored; `typecheck` as the build fallback), Python (uv/poetry prefix; pytest, ruff before flake8), Go,
Rust, Make (only targets that exist). The first detector with an answer wins per command. `upgrade` fills only empty
commands, never overwrites a set one. Python detection by word match can give false positives (accepted).

### Tickets are fetched with whatever is connected (3.0.0)
The `tracker` setting is gone. At `understand` Claude uses the Atlassian or Linear MCP, `gh issue view`, or anything
else the session has, read-only; if nothing works it asks the developer to paste the ticket and notes "pasted by the
developer". `--ticket` accepts a key, an issue number (`123`, `#123`, `issue-123` become `issue-123`) or a URL (last
path segment). Writing back to trackers was out of every phase so far.

### `stage.mjs check` runs the commands itself and ties the result to the code (0.11.0)
Before 0.11.0 Verify was Claude's own account. `check` runs the configured commands, keeps only the latest run, and
records a fingerprint: a git tree id built with a temporary index (`GIT_INDEX_FILE=<tmp> git add -A; git write-tree`),
so the real index is never touched and the id equals `HEAD^{tree}` after committing exactly that code. Not a git repo
means a `null` fingerprint. All commands run even when one fails. `check` has no timeout; the rules tell Claude to use
the Bash tool's 600000 ms maximum or run it in the background. Since 2.2.0 the fingerprint is taken after the commands
run, so commands that write files (coverage, `tsbuildinfo`, `eslint --fix`) don't loop.

### The scope check compares the change with the plan's "Files to touch" (0.13.0, adjusted 2.2.0 and 3.0.0)
`check` prints a `Scope:` line naming edited test, lint and CI files and files outside `## Files to touch`. Since 2.2.0
it diffs from the merge-base with the default branch (so a rebased branch shows only its own files) and a newly added
test file is not "sensitive". Since 3.0.0 the task's own plan and wireframes are never listed as outside the plan.

### A session is bound to a task, and the binding survives `/clear` (2.2.0)
A task is bound through `state/<session>.json`. SessionStart auto-binds a session with no task to the single open,
non-abandoned task whose `task.branch` equals the current branch (`git rev-parse --abbrev-ref HEAD`); detached HEAD
or several matches means no bind (several are listed). Tasks without a branch never auto-bind.

### UI chats are not auto-bound (3.0.0)
A UI chat may be about another ticket, so `session-start.mjs` skips auto-bind when `SHIPLINE_UI_CHAT=1` and lists the
task to offer instead. The chat gets a task only when it runs `stage.mjs start` or `resume`.

### Two sessions on one task: warn, never block (2.2.0)
`owner.json` holds `{ session, last_seen }`, written on bind and by the guard (throttled to once a minute). An owner
active within 10 minutes in another session triggers a warning on bind or resume; ownership moves to the new session.
Manifest writes stay last-write-wins (accepted since v2).

### A finished task unbinds the session (2.2.0)
When the last step finishes (`finish`, or skipping the last step), the binding is removed and `last_task` is kept, so
`status` still names the task "finished in this session". The next request is a new task.

### Abandon and title collisions (2.2.0, simplified 3.0.0)
`abandon [--reason]` marks the task abandoned and unbinds it; abandoned tasks leave every open list; `resume` brings
one back. In 2.2.0 abandon needed the developer's recorded answer; since 3.0.0 it asks nothing. A title whose folder
already exists gets `-2`, `-3`, … for the folder and the suggested branch; a folder is never reused.

### Quieter session start (2.2.0)
Each listed task shows its age; tasks idle longer than `stale_task_days` (default 14) collapse into one count with a
pointer to `status --all`. Tasks on the current branch are always listed.

### `explain` names the rule behind the last denial (2.2.0)
The guard writes `state/<session>.decision.json` on every deny or ask. `stage.mjs explain` prints the tool, target,
rule, and the way past it (for a rail: its id and the `rails.<id>` config key, never a workaround).

### Headless runs: asks become denies (2.2.0, kept in 3.0.0)
With `SHIPLINE_NONINTERACTIVE=1` (set by the launcher; Claude Code gives hooks no headless signal) every guard ask is
returned as a deny. The fixed questions can't be asked, so the rules tell Claude to report that and stop before
committing; no hook enforces this.

### Plan and wireframes live in the repo by default (3.0.0)
Docs in `~/.shipline` were invisible to teammates and reviewers and never reached the PR. `plans_dir` (default
`docs/plans`; `false` keeps them in the task folder) puts `<task>.md` and `<task>.wireframes.html` in the repo, committed
with the PR and linked from its description. `<task>` is `manifest.task.slug`. On a clash with a file in the checkout
or another open task's `task.docs`, both files get `-2`, `-3`, …; nothing is overwritten. `start` creates no files.
`brief.md` and `verification.md` stay in the store with no option to move them. Validation (in `setup-schema.mjs` and
a copy in `lib.mjs`, since hooks can't import UI code): relative, no `..`, and not a folder the UI's file reader refuses
(`.git/`, `.shipline/`, `.ssh/`, `.aws/`); invalid falls back to `docs/plans`.

### Repo docs follow the checkout (3.0.0)
Paths are repo-relative and resolved against the checkout the session runs in, so each worktree or branch has its own
copy; the shared store keeps only bookkeeping. A plan missing after a branch switch is reported as "plan not found at
<path>". The plan is part of the fingerprint, so editing it after the commit answer is like any code edit. Plan approval
records the answer, not a hash of the plan.

### PR follow-up stays on request; Claude never resolves, approves or merges (3.0.0, extended 3.1.0)
`followup` addresses review comments and checks when the developer asks (or the UI's "Address them" sends the
message). Claude asks once per follow-up whether to push as it goes or ask before each push. Conflicts are resolved by
merging the base in after asking, never by rebasing or force-pushing. A merged PR finishes the task (`pr-feedback` in
the terminal, `pr-watch.mjs` in the UI); a PR closed without merging asks.

### Upgrading from 2.x closes open 2.x tasks (3.0.0)
`upgrade` closes version 1 manifests as abandoned with "Closed by the 3.0 upgrade"; `resume` refuses them. Edited
`.shipline/rules/*.md` files are carried into the mapped `rules.md` section under "From your old rules (review)"
(unedited ones dropped, detected with `known-stub-rules.mjs`). An edited workflow file is still removed (the preview
names it). Dropped `config.yml` keys (`DROPPED_CONFIG_KEYS`: `tracker`, `confirmations`, `fail_first`, `ci`, `setup`,
`non_interactive`) are removed and the rest kept byte for byte. Keeping 2.x tasks running was rejected.

### `upgrade` never overwrites edited team files (0.10.0 onward)
Every template is hash-tracked (`known-hashes.json`, one hash per path per release); edited files are kept and every
change shows in the preview and `--dry-run`. `config.yml` is always the team's own.

## Superseded or removed

- **The v1 hub** (Jira-assignee tickets, approvals and approver roles, `propose_stage_transition` with Confirm / Not yet
  cards, the `shipline/gates` required GitHub check, role-based action limits, pairing a browser to a local service,
  webhook-driven PR comments): removed 2026-11-04 before 1.0 in favour of the repo-installed CLI.
- **v2 artifacts in the repo** (`docs/shipline/<KEY>-<slug>/` with `manifest.json`): moved to `~/.shipline` before 1.0
  (`8ada5b4`); plan and wireframes came back into the repo in 3.0.0, the rest stayed out.
- **Workflow auto-detection with a confirm** ("This looks like a feature… OK?"): removed in 3.0.0; the task type is
  picked by Claude and isn't a gate.
- **Workflows and stages** (`.shipline/workflows/*.yml`: Feature, Bugfix, Hotfix, Small change, plus the 2.0.0
  Spike, Refactor, Docs, Dependency bump, Release), `enforcement: guide | warn | block`, stage `blocks` (tools, named
  actions, `allow_paths`), `confirm_to_advance`, `checkpoint`, the `light` preset, `sections`, `checks: true`, the
  accept-failures question, `fail_first`: removed in 3.0.0 as friction that made people walk away.
- **The `jira` → `ticket` stage alias** (`sameStage`) and **`tracker: jira | github`** with the `ghStatus` chat
  notice and `Closes #n` in `pr-summary`: removed in 3.0.0. The rules still ask for `Closes #<n>` on a GitHub issue.
- **The setup nudge** (`setup: done`, the SessionStart message, the Setup banner): removed in 3.0.0 along with the
  wizard.
- **`pr-summary`, the CI check** (`ci-check.mjs`, `.github/workflows/shipline.yml`, `ci.stale_checks`,
  `ci.allow_non_interactive`): removed in 3.0.0. `upgrade` deletes the workflow file only when unedited.
- **The side pass** (`stage.mjs side`, 30-minute exemption for named files): removed in 3.0.0 with stage blocks.
- **`non_interactive: checks_pass`** (auto-approving `confirm_to_advance` when checks passed headless): removed in 3.0.0
  with confirmations; the ask-becomes-deny half stays.
- **`/shipline-workflow-designer`**, drafts (`<store>/drafts/`, the drafts API and `drafts` SSE event, the Draft ready
  banner), `stage.mjs validate`, `draft`, `workflows --shipped`, `workflow-check.mjs`, `.shipline/bin/shipped/`:
  shipped in 2.0.0, removed in 3.0.0 because workflows no longer exist.
- **The `researcher` agent**: removed from installs in 3.0.0.
- **The Tasks page and the sidebar's task grouping**: removed in 0.10.0 (chat-first tasks). A chat still records every
  task it bound to in `task_dirs`; `task_dir` is the current one.
- **The 2.x `stage.mjs` commands** `workflows`, `advance`, `skip`, `side`, `reopen`, `flag`, `pr-summary`, `validate`,
  `draft`: removed in 3.0.0.

## Known limits and open questions

- Nothing proves a human answered. Recorded answers depend on Claude asking the exact text; since 3.0.0 they block
  nothing, so this is a record, not a gate.
- Two sessions working one task: manifest writes are last-write-wins; ownership only warns.
- `check` keeps only the latest run; concurrent `check` runs on one task: the last to finish wins.
- `check` commands run through the system shell; raw POSIX commands in `config.yml` may fail under `cmd.exe` on
  Windows. Commands that need services or secrets fail locally; the rules tell Claude to report it plainly. Per-command
  opt-outs were suggested in 0.11.0 and never built.
- Indirect writes through Bash (interpreters, build tools) are not detected by the guard.
- Plans accumulate in `docs/plans/` and nothing prunes them (accepted trade-off in 3.0.0).
- A task's repo docs exist only in the checkout or worktree that wrote them; the main checkout may show none.
- Command detection reads the repo root only (plus the git root's lockfile since 2.2.0); monorepo packages are not
  detected.
- `gh` on GitHub Enterprise hosts uses `gh`'s own default host; not handled.
- Bash commands that write files (for example `npm install` changing the lockfile) were an open question in v1 for the
  "first edit"; still relevant to the branch-before-edit rule, which is now only a skill instruction.
- In the terminal, PR follow-up is not watched; only `shipline ui` polls (every 2 minutes, read-only).

## Ideas, not built

### Run the app at Verify and a test-plan checklist (from shipline-3-1-0-verify-run-app.md, planned as 3.1.0)
Engineers start servers by hand and ask Claude for a test plan in chat. The plan proposed: a `run:` list in
`config.yml` (`{ name, command, dir?, url? }`, all entries start together), detected at `init`/`upgrade` (root
`dev`/`start`/`serve` script, one folder level down for monorepos, `docker compose up`, `manage.py runserver`, Rails
`bin/dev`, `Procfile.dev`); an App section in the task panel per chat (status, Open link from the first localhost URL
printed, 500-line tail, Run/Stop/Restart); auto-approved `shipline_ui` relay tools `run_app`, `stop_app`, `app_status`
that only run `run:` entries; a `.env*` watcher offering "Env changed — Restart?" (never auto-restart); a
`## Test plan` checklist in `verification.md` with Pass/Fail and notes written back (`- [x] …`, `- [ ] … — FAIL: …`,
409 if the section changed) and Send results posting one message; QA agent given the URLs. Runs belong to the chat and
stop on Stop, End chat or server shutdown. 3.0.0 shipped a single-command subset instead (`commands.dev`, the Preview
tab, `dev-server.mjs`). The user parked a different meaning of "a live URL for review": an environment separate from the
developer's (own database and services, e.g. worktree plus Docker Compose, devcontainers or a cloud preview), to be
explored with /ideate before re-planning.

### Reach: plugin distribution and block feedback (from shipline-teams-roadmap.md, planned as Phase 5)
Ship Shipline as a Claude Code plugin or marketplace entry that org-managed settings can pre-install; add a "this block
was wrong" feedback path and a warn-then-block pilot; label which controls are advisory (rules, skills) and which are
enforced (hooks). The warn/block part lost its subject when stage blocks were removed in 3.0.0. A `shipline` plugin is
part of 4.0.0's machine setup (see the 4.0.0 plans).

### Monorepos (from shipline-teams-roadmap.md, planned as Phase 6)
Per-directory commands, rules and ownership, layered the way Claude Code layers `CLAUDE.md`. Not started; detection
and `config.yml` are still per repo root.

### A dry-run guardrail tester (from shipline-2-2-0-dev-loop.md, planned as Plan F via /ideate)
`stage.mjs explain --bash "<command>"` to see what the guard would decide without running the call. Left for /ideate;
never planned.

### Posting questions back to the tracker (from shipline-3-0-0-standard-path.md, planned as release 4)
The standard path only reads tickets. Release 4 was to post open questions or comments to Jira or GitHub; it has its
own plan (`shipline-3-3-0-tracker-writeback.md`, another area).

## Sources

- shipline-v1.md: superseded (the hub was built, then removed 2026-11-04 before 1.0)
- shipline-v2-repo-init.md: shipped pre-1.0 (became 1.0.0); its in-repo artifacts, workflow detection and enforcement
  modes were superseded later (artifacts moved out before 1.0; the rest in 3.0.0)
- shipline-workflow-designer.md: shipped in 2.0.0; removed in 3.0.0
- shipline-teams-roadmap.md: Phases 1 to 4 shipped (0.10.0 to 0.14.0); Phases 5 and 6 not built
- shipline-teams-phase1.md: shipped in 0.10.0; tracker, `ticket` stage, alias and setup nudge removed in 3.0.0;
  command detection and chat-first tasks remain
- shipline-teams-phase2.md: shipped in 0.11.0; `check` and the fingerprint remain; the gate, sections, accept question,
  `pr-summary` and CI match removed in 3.0.0
- shipline-2-2-0-dev-loop.md: shipped in 2.2.0; side pass, abandon confirmation and `checks_pass` removed in 3.0.0;
  the rest remains
- shipline-3-0-0-standard-path.md: shipped in 3.0.0
- shipline-3-0-0-plans-in-repo.md: shipped in 3.0.0
- shipline-3-1-0-verify-run-app.md: not built (a `commands.dev` Preview subset shipped in 3.0.0 from another plan)
