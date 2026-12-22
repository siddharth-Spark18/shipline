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
stale_task_days: 14                     # session start lists tasks idle longer than this as a count only
# plans_dir: docs/plans                 # where a task's plan and wireframes are written (in the repo); false keeps them in the task folder
skills: []                              # your own .claude/skills/<name> that Claude may use at any step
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

There are no settings for the flow itself: every task follows the same six steps, wireframes are made only for UI work,
"Ready to commit and raise the PR?" is always asked, QA runs at Verify, and plan approval is asked beyond small changes.
A team changes any of that by editing `rules.md` (below), in **Settings > Workflow**.

**Keys Shipline 2.x had and 3.0 removed:** `tracker`, `confirmations`, `fail_first`, `ci` (and its `missing_block`,
`skip_label`, `stale_checks`), `setup` and `non_interactive`. Updating an older committed repo (**Update workflow...**) removes
them from its `config.yml`, and keeps everything else byte for byte. An unknown key is kept and ignored.

**The standard path.** The steps are `understand`, `plan`, `build`, `verify`, `pr` and `followup`. A task's progress is a
version 3 manifest in the task store: `steps` (each `pending`, `current`, `done` or `skipped`, with a reason when skipped),
the task `type`, and `answers` (the recorded plan approval, test commands and commit answers). The ids of the older nine-step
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

**The dev server.** `commands.dev` is the command the chat's Preview tab starts (in the chat's checkout or worktree, with
a free port in `PORT`); `stage.mjs check` never runs it. The app fills it with `<package manager> run dev`, else `run start`,
from `package.json`. While the UI runs a dev server for a checkout, `stage.mjs` prints `Dev app running at <url> (started
from Shipline); check the UI there` in the Verify step (the entry lives in `<store>/ui/dev-servers.json`, keyed by the
checkout's real path, and is ignored once its process is gone).

**`.shipline/bin/VERSION`**: JSON recording the package version, the interface version (3), a hash of each
Shipline-owned file (so **Update workflow...** knows what you edited) and `excluded` (agents you kept as your own, or that were not
installed, such as `wireframe-proposer` without a UI).

**`SHIPLINE_HOME`**: where task data lives. Default `~/.shipline` for hooks in a committed repo; the app uses its own data folder.
With a custom value Claude asks permission for document writes, because the allow rules cover `~/.shipline/**`.

The config file is YAML read by a small built-in parser (a constrained subset) so hooks have no dependencies.
Line endings are kept: a CRLF file stays CRLF when Shipline saves it.
