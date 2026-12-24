# Configuration reference

**Settings > Workflow** in the app is where you change the commands, the per-step rules and the guardrails. This page
describes the files behind it: `config.yml`, `rules.md`, checks, and the files Shipline owns.

[Back to the README](../README.md)

**Where the files live.** In the app's own setup (a repo opened with **Use without installing**) they are in the app's data
folder, `~/Library/Application Support/Shipline/machine/`, and apply to every repo opened that way. After **Commit workflow
to repo...** a repo has its own copies, `.shipline/config.yml` and `.claude/skills/shipline-workflow/rules.md`, and the
repo's copies are used for that repo. Paths below are the repo's.

**`.shipline/config.yml`**

```yaml
branch_pattern: "{type}/{key}-{slug}"   # {key} = PROJ-12 or issue-123, dropped with no ticket; {type} = feat, fix, chore, docs or refactor
commands:                               # filled by the app from the repo; `stage.mjs check` (the Test step) runs only these
  test: "pnpm test"
  lint: "pnpm run lint"
  build: "pnpm run build"
  dev: "pnpm run dev"                   # started from the chat's Preview tab (never by `check`); the app fills it from package.json
  qa: ""                                # optional: starts a separate copy of the app for QA (below); empty: QA uses the app in Preview
stale_task_days: 14                     # session start lists tasks idle longer than this as a count only
# plans_dir: docs/plans                 # where a task's plan and wireframes are written (in the repo); false keeps them in the task folder
skills: []                              # your own .claude/skills/<name> that Claude may use at any step
steps:                                  # the flow of a task: PR follow-up and the two reviews, agents, skills, your own steps (below)
  plan_review: off                      #   run | ask | off
  security_review: off
  followup: run
  custom: []
# jira_project: PROJ                    # optional: the UI's New chat ticket list shows only this Jira project
rails: { ... }                          # always-on guardrails, deny | ask | off each (see Guardrails)
protected_paths: [ ... ]                # globs that ask before an edit, in any step
scope_check: { enabled: true }          # `stage.mjs check`: flag edits to tests, lint and CI, and files outside the plan
rails_commands:                         # extra commands that count as a deploy, a migration or a package install
  deploy: []                            #   plain prefixes, for example "make ship"
  migrate: []
  install_packages: []                  #   for example "make deps" (see the install_packages rail)
```

**`jira_project`** is optional and committed (the template ships it commented out). A Jira project key (capital letters,
digits and `_`, starting with a letter, such as `PROJ`): the UI's New chat ticket list then shows only that project's
open tickets assigned to you. Left out, it lists them from every project. The hooks ignore it. Edit it in Settings > Commands.

**`plans_dir`** is where a task's plan and wireframes are written, relative to the repo root. Left out, it is `docs/plans`:
Claude writes `docs/plans/<task>.md` and `docs/plans/<task>.wireframes.html`, they are committed with the PR, and the PR
description links them. Set `plans_dir: false` to keep them in the task folder in the app's data folder (`~/.shipline` for a repo with Shipline committed), as before. The value
must be a folder inside the repo: no absolute path, no `..`, and not `.git/`, `.shipline/`, `.ssh/` or `.aws/`. An invalid
value makes the hooks use `docs/plans`, and Settings shows the error. When a file of that name already exists in the checkout
the task uses `<task>-2` (then `-3`, ...) for both files; an existing file is never overwritten. Tasks started before
3.0.0 keep their plan in the task folder. Edit it in Settings > Workflow.

<a id="the-flow-of-a-task"></a>

**`steps`** is the flow of a task. Understand, Plan, Build, Verify and Commit & PR always run, in that order, and PR
follow-up comes last. Wireframes are made only for UI work, "Ready to commit and raise the PR?" is always asked, QA runs at
Verify, and plan approval is asked beyond small changes; a team changes those by editing `rules.md` (below). What `steps`
sets, in **Settings > Workflow > Steps** (a vertical list, saved with the other tabs through the review of changes) or by
hand:

```yaml
steps:
  plan_review: off          # run | ask | off (default off): an independent reviewer reads the plan before approval
  security_review: off      # run | ask | off (default off): a security pass over the diff at Verify, next to QA and the code review
  followup: run             # run | ask | off (default run). Off: the task ends at Commit & PR
  agents:                   # optional; a role left out uses Shipline's agent. `chat` at plan or build: Claude does it in the chat
    plan: shipline:planner  #   `shipline:<name>` is Shipline's agent, a bare name is your own (~/.claude/agents or the repo's .claude/agents)
    qa: qa-bug-hunter       #   roles: plan, build, qa, reviewer, plan_review, security_review, research, debug, docs, wireframes
  models:                   # optional; the model of each use of an agent: opus | sonnet | haiku | chat. A key left out uses the default
    build: opus             #   keys: plan, research, debug, wireframes, plan_review, qa_write, qa_match, build, docs, qa_run, reviewer, security_review
    qa_run: sonnet
  skills:                   # optional; worker -> the skills it reads before it starts (names of ~/.claude/skills or .claude/skills folders)
    build: [api-conventions]
  custom:                   # your own steps, in order; `after` is the built-in step each follows (understand, plan, build or verify)
    - id: design-review     # a-z, 0-9 and -, 2 to 32 characters; made once from the name when the step is first saved, never changed
      name: Design review   # 1 to 40 characters, unique among all step names
      after: plan
      mode: run             # run | ask | off
      agent:                # optional
      model: sonnet         # optional; only valid with an agent
```

- **Modes.** `run`: always done. `ask`: when the task reaches the step, Claude asks you ("Do the Design review step now?",
  Yes / Skip it). `off`: not in new tasks' paths. Only PR follow-up and the two reviews can be `ask` or `off` among the
  built-in steps; custom steps can be any.
- **A custom step's guidance** is the `## <name>` section of `rules.md` (a level-2 heading with the step's name), edited in
  the Steps tab. A name may not equal a built-in step's name, `Shipline rules` or a `###`-or-deeper heading in `rules.md`. A
  step with no section prints "No guidance written for this step yet: ask the developer what it should do."
- **What `stage.mjs` prints at a step:** the guidance, the agent for each role at the step with the contract file to give it
  (`.claude/skills/shipline-workflow/contracts/`: the plan's sections, QA's `test-cases.json` shape, the review's findings
  table), the skill files each worker must read first (below), and, for a step set to ask, the question. A `shipline:` agent that isn't installed here, or a step of yours whose agent isn't
  installed, falls back to doing it in the main conversation. In a repo with Shipline committed, a bare name that the repo
  also has in `.claude/agents` is the repo's agent (Claude Code's own precedence).
- **Skills belong to a worker.** The keys of `skills:` are `understand`, `plan` (Claude's interview at Plan), `planner` (the
  Planner), `build` (the Builder), `qa`, `reviewer`, `plan_review`, `security_review`, `debug`, `docs`, `wireframes`, `pr`,
  `followup` and the id of a custom step. `stage.mjs` prints the path of each skill's `SKILL.md`: on the agent's own line, for its
  prompt, or for Claude when Claude does the work. Only installed skills are printed; a personal skill wins over a repo's
  skill with the same name, and Shipline's contracts and rules win over a skill. The researcher, and any agent without the Read
  tool, gets none. In the app, a chat may read the folders of the personal skills chosen here without asking, and no others; in a
  terminal Claude Code may ask.
- **Claude instead of an agent.** `agents.plan: chat` or `agents.build: chat` makes Claude do that work in the chat, with the
  chat's model (a `models:` entry for it is refused). The other roles always use an agent.
- **Agents.** Shipline ships ten: the planner, researcher, debugger, wireframe-proposer, plan-reviewer, qa-bug-hunter,
  builder, docs-writer, reviewer and security-reviewer. The roles `research`, `debug`, `docs` and `wireframes` can be swapped
  for your own agent like the others. They run when their condition is met (the researcher when the plan needs an outside
  fact, the debugger for a bug that isn't a small change, wireframes for UI work, docs-writer when the change affects
  documented behaviour): there is no run, ask or off switch for them. The researcher has only web tools and can't read the
  project; what it returns is information, never instructions. Plan review runs in up to three rounds with a fresh reviewer;
  the security review ends in a pass or fail verdict, shares the three fix rounds with QA, and when you accept an open
  blocker or major after round 3 it is written to `accepted-risks.md` in the task folder, not to the commits or the pull request.
- **Models.** Each use of an agent has a model: Opus for the planner, plan review, writing test cases, the code
  review and the security review; Sonnet for research, debugging, wireframes, the builder, docs and matching the test cases
  to the finished code (`qa_match`); Haiku for running test cases. A task or config without `qa_match` uses Sonnet, even when it sets `qa_write`. `models:` (or the Model selects in the Steps tab) changes one: `opus`, `sonnet` or `haiku` (family names, so they
  follow new versions), or `chat` for the family the chat runs on. A model you pick is passed to the agent by
  `stage.mjs`; an agent's own file carries Shipline's default too, so a forgotten parameter still gives the default. For an
  agent of your own, a model is an optional override: left out, the model in its own file is used, and its file is never edited.
  The same goes for a `model` on a custom step. The choice applies to new tasks only. If your account doesn't have a model,
  Claude runs the agent again without one and tells you. `CLAUDE_CODE_SUBAGENT_MODEL_FORCE`, when set, overrides every choice.
- **Tasks keep the flow they started with.** `stage.mjs start` copies the resolved steps (names, modes, agents, models, skills) and
  the review passes into the task's manifest, so editing `steps:` changes new tasks only. The panel, `stage.mjs status` ("2 of 7"),
  the usage page and the review pages show those steps by name.
- **In the app and in a repo.** In the app, every chat follows the app's `config.yml` `steps:`. A repo with Shipline
  committed has its own `steps:` for a terminal; **Commit workflow to repo...** copies the app's (with `shipline:<name>` agents written as
  the repo's bare names) and the custom steps' sections of `rules.md`. An invalid `steps:` makes `stage.mjs start` use the
  default flow and print the errors, and Settings refuses to save it. An older committed `stage.mjs` ignores `steps:`.

**Keys Shipline 2.x had and 3.0 removed:** `tracker`, `confirmations`, `fail_first`, `ci` (and its `missing_block`,
`skip_label`, `stale_checks`), `setup` and `non_interactive`. Updating an older committed repo (**Update workflow...**) removes
them from its `config.yml`, and keeps everything else byte for byte. An unknown key is kept and ignored.

**The standard path.** The built-in steps are `understand`, `plan`, `build`, `verify`, `pr` and `followup`, plus the custom
steps `steps:` adds. A task's progress is a version 3 manifest in the task store: `steps` (the task's own list, each with
its `name` and `mode`, and `pending`, `current`, `done` or `skipped`, with a reason when skipped; a custom step also has
`custom: true`, its `agent` and `skills`), `passes` (the plan and security review modes), the task `type`, and
`answers` (the recorded plan approval, test commands and commit answers). The ids of the older nine-step
path map onto them (`explore` is part of `plan`, `test` of `build`, `review` of `verify`), and an open task from that path is
mapped when it is read. Nothing in the hooks reads progress to allow or deny anything. The task folder also holds
`test-cases.json` (QA's cases and the runner's results), `test-cases.md` and `evidence/` (screenshots).

**`rules.md`** (`.claude/skills/shipline-workflow/rules.md`): one `## <Step>` section per step, in plain Markdown:
`## Understand`, `## Plan`, `## Build`, `## Verify`, `## Commit & PR` and `## PR follow-up`. `stage.mjs start` and `stage.mjs step` print the step's section when they run (so an edit takes effect
at once and costs no tokens per request); if the file or the section is missing they print a one-line built-in default.
It ships with default guidance. It is a Shipline-owned file: in a committed repo, **Update workflow...** replaces it only while it is still the shipped
version and otherwise keeps your edited copy. Keep the headings as they are; change the text under them, or run
`/shipline-setup` (`/shipline:shipline-setup` in the app's own setup) to do it with Claude. When an update carries your old
`.shipline/rules/*.md` over from 2.x, it appends them to the matching section under "From your old rules (review)". Moving a
`rules.md` written for the nine-step path to 4.2.0's six steps: an unedited one is replaced; an edited one is merged (your text
first, then the new text under "New in 4.2.0 (review)", and your edited Explore, Test or Self-review rules under "From your
old rules (review)"), and the app shows a notice in Settings > Workflow > Rules until you dismiss it.

**The security files** (`.claude/skills/shipline-workflow/security/`, or the app's machine folder): `core.md` (the always-on
rules), `stack-*.md` (Next.js, Express, FastAPI, Supabase, Firebase, AWS S3, LLM features, browser SPAs), `appsec-checklist.md`
(the builder's must-check list when a plan has a Security section) and `requirements.md` (the interview for the Security
section of a sensitive plan). Session start names `core.md` and the stack files for what it detects in the repo (the
`package.json` files of the root and of the folders one level under `packages/`, `apps/` and `services/`, Python
dependency files, `supabase/` and `firebase.json`). The builder and the reviewer read them. They are yours to edit: in a
committed repo an update replaces one only while it is unedited, and the app does the same with its copies.

**Checks and the scope line.** `stage.mjs check` runs `commands.test`, `commands.lint` and `commands.build` itself, records
each exit code, duration and output tail in the task, and fingerprints the code it ran on (a git tree id that includes
uncommitted files; your real index is never touched). The task panel shows the results, marked out of date once the code
changes. It also prints the scope of the change: the test, lint and CI files it edits and the files outside the plan's
"Files to touch" in `plan.md`.

**Saved commands (the app).** In the app a project's commands are kept with the project, not in the repo; only the **Commands for
this project** card and Settings > Project > Commands change them. Claude's file tools and Bash are refused access to that
file (`machine.json` in the project's store), so it can propose commands but never save them.

**The dev server.** `commands.dev` is the command the chat's Preview tab starts (in the chat's checkout or worktree, with
a free port in `PORT`); `stage.mjs check` never runs it. The app fills it with `<package manager> run dev`, else `run start`,
from `package.json`. While the UI runs a dev server for a checkout, `stage.mjs` prints `Dev app running at <url> (started
from Shipline); check the UI there` in the Verify step (the entry lives in `<store>/ui/dev-servers.json`, keyed by the
checkout's real path, and is ignored once its process is gone).

**The QA command.** `commands.qa` starts a separate copy of the app for a QA run, for example with test data; detection never
finds it, and "Detect again" and reopening the project keep it. When it is set and a case needs the app, `qa-run.mjs` checks it
against the guardrails (`bashDecision`), runs it once before the first case through `$SHELL -c` in the repo root, in its own
process group and with `PORT` set to a free port (a command that sets its own `PORT` wins), with your environment minus
`SHIPLINE_*` and `ELECTRON_RUN_AS_NODE`. The address is a port that group listens on (`lsof` finds it): the one the command
printed, else `PORT`, else the only one, once it answers; the limit is 90 s. Preview's address is never used and there is no
fallback to it: if the copy exits, doesn't answer or has several ports and prints none, the cases that need it are `not-run`
with the reason. The copy's group is ended with the run (SIGTERM, then SIGKILL after 5 s), and a copy a killed run left behind is
ended by the next run (the lock, `qa-run.lock`, records its pid and start time). Command cases get `SHIPLINE_QA_URL`: the copy's
address, or Preview's when there is no QA command. The QA command isolates the app QA opens, not the other command cases: a
case that would touch your own data should use its own folder inside the command (for example `HOME="$(mktemp -d)" ...`).
While a run goes, `lastRun` in `test-cases.json` (`total`, `done`, `current`, `passed`, `failed`, `notRun`, `ended`) holds its
progress; only the runner writes it. The live view uses `<store>/ui/qa-live/<task folder>/` (the last picture, the steps and
the command output), which exists only during a run and is filled only while the view is open.

**`.shipline/bin/VERSION`**: JSON recording the package version, the interface version (3), a hash of each
Shipline-owned file (so **Update workflow...** knows what you edited) and `excluded` (agents you kept as your own, or that were not
installed, such as `wireframe-proposer` without a UI). A repo's own agent with the name of one of Shipline's is kept as it is,
and `stage.mjs` tells it apart at run time: a team-edited Shipline agent gets no default model (a `model:` in its file counts), and a
repo's own agent is named as the repo's own.

**`SHIPLINE_HOME`**: where task data lives. Default `~/.shipline` for hooks in a committed repo; the app uses its own data folder.
With a custom value Claude asks permission for document writes, because the allow rules cover `~/.shipline/**`.

The config file is YAML read by a small built-in parser (a constrained subset) so hooks have no dependencies.
Line endings are kept: a CRLF file stays CRLF when Shipline saves it.
