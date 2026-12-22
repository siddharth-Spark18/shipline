# Install

How to install the Shipline app, what it sets up, and how a team shares the workflow through the repo.

[Back to the README](../README.md)

## Requirements

- A Mac. The app is macOS only (a universal build, Apple silicon and Intel).
- Nothing else up front. The app installs and signs in what it needs: [Claude Code](https://docs.claude.com/en/docs/claude-code/setup),
  git (Xcode Command Line Tools), GitHub (the `gh` CLI) and Jira. Find it again in **Settings > Accounts & tools**.
  The app ships its own Node, so you don't install one.

Teammates who only use a committed workflow in a terminal need Claude Code, git and Node 18 or newer (the hook scripts have
no dependencies). That works on macOS, Linux and Windows.

## Install the app

1. Download the latest `.dmg` from the [GitHub Releases](https://github.com/siddharth-Spark18/shipline/releases).
2. Drag Shipline to Applications.
3. The build is unsigned, so macOS blocks the first launch. Right-click Shipline in Applications and choose **Open**
   (or run `xattr -dr com.apple.quarantine /Applications/Shipline.app` in a terminal).
4. Follow the first-run steps, which install and sign in what Shipline needs.

The app checks GitHub for a newer release 10 seconds after launch and once a day. When there is one, a banner offers
the download. There is no auto-update: drag the new version over the old one.

## Open a repo

Choose **Open Folder...** and pick a local git repo. For a repo that has no Shipline in it
you get one screen with **Use without installing**:

- Shipline's setup (the commands it detected, the rules, the agents and skills, the hooks) lives once in the app's own data
  folder, `~/Library/Application Support/Shipline/machine/`, and applies to every repo you open this way.
- **Nothing is written to the repo.** `git status` stays clean.
- Task data (each task's `manifest.json` and documents, session state and UI data) lives in the app's data folder, the way
  Claude Code keeps its chats. It is personal, not shared through git. The plan and wireframes go to `docs/plans/` in the
  repo unless `plans_dir: false` is set in `config.yml`.

The app detects the test, lint and build commands from the repo root: Node with npm, pnpm, yarn or bun (taken from the git
root's lockfile when you open a subfolder that has none), Python with pytest and ruff or flake8, Go, Rust and Make targets.
Edit them in **Settings > Commands**. With none found the commands stay empty.

To tailor the setup, open **Settings > Workflow** (the commands, the per-step rules and the guardrails) and
**Settings > Agents & skills**. In a chat, `/shipline:shipline-setup` has Claude interview you and fit the rules and
commands to the repo.

## Sharing the workflow with a team

By default the workflow stays on your machine. To give teammates the same rules and hooks, use **Commit workflow to repo...**
in the `...` menu of a repo chat. It shows a preview and writes the workflow into the repo on a `shipline/workflow` branch,
in a temporary worktree: your checkout, branch and working tree are not touched. It then pushes and opens a pull request
(when GitHub is signed in; otherwise it tells you what is missing). Nothing is merged for you.

**What gets added to the repo:**

- `.shipline/`: `config.yml`, `bin/*.mjs` (the hook and stage scripts, dependency-free) and `bin/VERSION`.
- `.claude/agents/` (planner, researcher, debugger, plan-reviewer, qa-bug-hunter, builder, docs-writer, reviewer,
  security-reviewer, and wireframe-proposer with a UI) and the skills
  `.claude/skills/shipline-workflow` (with `rules.md`) and `.claude/skills/shipline-setup`.
- Hook entries and allow rules merged into `.claude/settings.json`.
- A `<!-- shipline:start -->` block in `CLAUDE.md`.

A teammate who opens the repo in the app uses the repo's setup, and the committed hooks step aside in the app's chats so
each hook runs once. A teammate in a terminal (`claude` in the repo) gets the hooks, the guardrails and the standard path
from the committed files, on macOS, Linux or Windows. When a committed hook script crashes it says so and points to the
app, or to whoever added Shipline to the repo.

If the repo already has part of a Shipline setup (some of these files, but not all), the app refuses and lists the files it
found. Remove them (see [Removing Shipline from a repo](troubleshooting.md#removing-shipline-from-a-repo)) and try again.
If a file name collides with one of your own agents, your agent is kept and recorded as excluded.

## Update a committed workflow

A repo with Shipline committed keeps the version it was set up with. When the app is newer, the repo's card on **All projects**
and the chat notice offer **Update it**; or open the repo's `...` menu on All projects and choose **Update workflow...**. It
shows a preview, then writes the changes on the same `shipline/workflow` branch and opens a pull request, so the team reviews
them like any change. Your `config.yml` is yours: it is never replaced unless you choose that in the dialog.

- **Edited files** (agents, skills, `rules.md`) that your team changed are kept as they are, and the preview names them.
- **Edited hook scripts** in `.shipline/bin/` stop the update, because the scripts must all be the same version (a new one
  can need new code from `lib.mjs`). Save your edits, then update again and replace the scripts, and re-apply your edits.
- **The `CLAUDE.md` block and the `settings.json` hook entries**, when edited, are left as they are.
- A repo set up by a **pre-1.0 Shipline** is updated the same way, from All projects; task data in `~/.shipline` is kept.
- A repo set up by a **newer** Shipline than the app says so: update the Shipline app.

Restart any running Claude Code sessions in the repo after the update.

## Removing it

To remove the app, delete it from Applications; its data is in `~/Library/Application Support/Shipline`. To take a committed
workflow out of a repo, see [Removing Shipline from a repo](troubleshooting.md#removing-shipline-from-a-repo).

## The npm package

Shipline used to be installed from npm, as the `@forgeyard/shipline` package. That command line is retired: 4.0.0 was the last npm release, and
the package is deprecated on npm. The workflow now ships with the app. Repos that the old command set up keep working; the
app opens them and can update them.
