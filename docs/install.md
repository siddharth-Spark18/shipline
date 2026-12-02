# Install, upgrade and uninstall

Everything `init`, `upgrade` and `uninstall` do, and what they write.

[Back to the README](../README.md)

## Requirements

- Node 22 or newer (22, 24 and 26 are tested).
- [Claude Code](https://docs.claude.com/en/docs/claude-code/setup) signed in, and git.

The hook scripts that `init` copies into a repo have no dependencies and still run on Node 18, so a teammate on an
older Node isn't locked out of the guardrails. Only the `npx @forgeyard/shipline` commands need Node 22.

## Install

Run it from the root of the repo you want to set up, or point at a folder with `--dir <path>`:

```bash
npx @forgeyard/shipline init            # asks nothing, installs the defaults
npx @forgeyard/shipline init --dry-run  # preview the files and the detected commands, write nothing
npx @forgeyard/shipline init --dir ../other-repo
npx @forgeyard/shipline ui              # in a repo without Shipline: one install screen with an Install button
```

The command line is strict: `--help` (or `-h`) works globally and per command, `--version` (or `-v`) prints the
version, the folder is only given with `--dir`, and an unknown option, command or bare argument exits with code 2.
`--terminal` and the setup wizard of 2.x are gone; `--yes` (`-y`) is still accepted and does nothing, so scripts that
pass it keep working.

**`init` asks nothing.** It detects the test, lint and build commands from the repo root (Node with npm, pnpm, yarn or bun,
taken from the git root's lockfile when you install in a subfolder that has none; Python with pytest and ruff or flake8;
Go; Rust; Make targets) and writes them into `config.yml`, installs the defaults, prints what it wrote and one next step.
With no commands found, `config.yml` gets empty commands and `init` says "No test/lint/build commands found; add them in
Setup or config.yml". It installs the `wireframe-proposer` agent only when a UI is detected, and keeps your own agent file
when one of Shipline's names already exists in `.claude/agents/` (recorded as excluded, so `upgrade` never touches it). If
any other file name collides it aborts with nothing written. Running it again says Shipline is already set up (exit 0) and
how to update it. In a subfolder of a git repo (a monorepo package) it prints a note that the hooks only load when Claude
Code starts in that folder, and installs.

**Installing from the browser.** `shipline ui` in a folder without Shipline opens one screen: what was detected (the
commands), the agents it will write and the list of files, with an **Install** button. Nothing is written to the repo or to
`~/.shipline` until you press it; closing the page writes nothing, and a file that changed since the summary was read makes
Install refuse and read the summary again. After Install the page shows what to do next and an **Open Shipline** button,
without restarting the command.

To tailor the install afterwards, run `/shipline-setup` in Claude Code (or **Setup → Tailor with Claude** in the UI): it
fits `rules.md`, the commands, the repo skills and the guardrails to the repo.

**What gets added to the repo (commit all of it):**

- `.shipline/`: `config.yml`, `bin/*.mjs` (the hook and stage scripts, dependency-free) and `bin/VERSION`.
- `.claude/agents/` (planner, builder, reviewer, qa-bug-hunter, and wireframe-proposer with a UI) and the skills
  `.claude/skills/shipline-workflow` (with `rules.md`) and `.claude/skills/shipline-setup`.
- Hook entries and allow rules merged into `.claude/settings.json`.
- A `<!-- shipline:start -->` block in `CLAUDE.md`.

There are no workflows, no per-stage rules folder, no designer skill and no GitHub Actions file any more.

**What stays out of the repo.** Task data (each task's `manifest.json` and documents, session state and UI
data) lives in `~/.shipline/projects/<repo path>/`, the way Claude Code keeps its chats. It is personal, not
shared through git. A new session resumes your unfinished tasks from there.

## Upgrade and uninstall

```bash
npx @forgeyard/shipline upgrade [--dir <path> | --all] [--yes] [--dry-run] [--force]
npx @forgeyard/shipline uninstall [--dir <path>] [--yes] [--dry-run] [--purge]
```

**The project list.** `init` (including the wizard's Install), `ui` and `upgrade` record the repo in
`~/.shipline/projects.json` (or `$SHIPLINE_HOME`), and `uninstall` removes it after it succeeds. The list is what the
browser UI's All projects view and `upgrade --all` use. It holds a path and an id, nothing else, and a repo that can't be
recorded is a warning, not a failed command. The first time it is needed it is filled from the repos that already have
task data and still have `.shipline/config.yml`.

**upgrade** shows a preview and asks before changing anything. `--dry-run` only previews, `--yes` skips the
question, `--force` also replaces Shipline files your team edited. Run it as `npx @forgeyard/shipline@latest upgrade`: npx reuses a cached older copy of the package otherwise. Your `config.yml` is yours. It never commits: review and commit
the result.

**Upgrading from 2.x to 3.0** migrates the repo to the standard path. The preview lists each step (`--dry-run` writes
nothing, and a second run is a no-op):

- `.shipline/workflows/`, `.shipline/bin/shipped/`, `ci-check.mjs` and `workflow-check.mjs` are removed. A workflow you
  edited is named in the preview: workflows no longer exist, so move anything you still need into `rules.md` by hand.
- The designer skill and the researcher agent are removed when you did not edit them.
- `.github/workflows/shipline.yml` is removed only when it is still what Shipline wrote; an edited copy is kept, with a
  note that it no longer does anything and can be deleted.
- The `.shipline/rules/*.md` files you edited are appended to the matching step section of
  `.claude/skills/shipline-workflow/rules.md` under "From your old rules (review)" (see the table below); unedited ones are
  dropped, and `.shipline/rules/` is removed. `/shipline-setup` helps fold the carried text in.
- `config.yml` loses the dropped keys (`tracker`, `confirmations`, `fail_first`, `ci`, `setup`, `non_interactive`); the
  rest stays byte for byte.
- Open 2.x tasks are closed ("Closed by the 3.0 upgrade"): listed as abandoned, not resumable ("start a new task"). Restart
  running Claude Code sessions afterwards.

| Old rules files | New section of `rules.md` |
| --- | --- |
| `ticket`, `questions`, `question`, `reproduce` | Understand |
| `feasibility`, `research` | Explore |
| `plan`, `refactor_plan`, `root_cause`, `wireframes`, `outline`, `assess` | Plan |
| `implement`, `fix`, `write`, `upgrade`, `prepare` | Build |
| `verify` | Test and Verify |
| `review` | Self-review |
| `pr`, `publish` | Commit & PR |

A rules file with another name (a stage you added) goes under "Other old rules (review)".

**Edited scripts in `.shipline/bin/`.** The scripts there (`guard.mjs`, `stage.mjs`, `lib.mjs`, `run-hook.mjs` and
the others) must all be the same version, because new ones can need new code from `lib.mjs`. If your team edited any of
them, `upgrade` (and `--dry-run`) refuses before writing anything and exits 1, naming the files and what they would
get. Save your edits, run `upgrade --force`, then re-apply them. With `--all`, that repo is reported as failed and the others continue.

**Edited files elsewhere** (agents, skills, `rules.md`) are resolved one by one in a terminal: keep yours, replace it with the new version, write the new version as `<file>.shipline-new` next to it, or show the full diff. With `--yes` (and in `upgrade --all`) every edited file gets a `.shipline-new` side file and `upgrade` lists them; merge by hand, then delete them (`uninstall` removes any left). A kept file stays "edited" for the next upgrade. The `CLAUDE.md` block and the `settings.json` hook entries are left as they are when edited (no side files); `--force` replaces them. Files this version no longer ships that you edited are kept (or deleted, if you choose).

**`upgrade --all`** runs `upgrade` once for every repo in the project list (sorted by path, skipping any whose folder is
gone), each with its own preview and confirmation (never per-file questions: edited files get `.shipline-new` side files), or with `--yes` / `--dry-run` / `--force` passed through. It can't be
combined with `--dir`. A failure in one repo (for example a pre-1.0 one) is reported and the run goes on; the summary
counts upgraded, already current, declined, skipped (folder not found) and failed repos, and the exit code is 1 if any
failed. As with a single `upgrade`, restart running Claude Code sessions afterwards.

**Coming from a pre-1.0 Shipline.** Versions before 1.0 were never published to npm, so `upgrade` doesn't migrate
them: it exits with an error and changes nothing. Run `npx @forgeyard/shipline uninstall --yes`, then `init` again.
Task data in `~/.shipline` is kept. (`init` on such a repo says "already initialized", so uninstall first.)

**uninstall** previews what it will remove, then asks. It removes `.shipline/`, the agents and skills Shipline
installed (agents you kept as your own are left alone), the `CLAUDE.md` block, and Shipline's hook entries and
allow rules in `.claude/settings.json`. It asks separately whether to delete this repo's task data in
`~/.shipline/projects/<repo>/`; with `--yes` that data is kept unless you also pass `--purge`. It deletes
files only and never runs git: commit the removal yourself. It refuses while a Shipline UI chat holds the
repo (stop the UI first).
