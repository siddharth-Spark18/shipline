# Shipline

Shipline installs one standard path for [Claude Code](https://docs.claude.com/en/docs/claude-code/setup) into your
repository. Every task goes through the same nine steps: understand, explore, plan, build, test, verify, self-review,
commit and PR, and PR follow-up. Each step scales to the size of the task, Claude skips a step only when it says why, and
the task panel in the UI shows where the work is. The one hard enforcement is the guardrails, which stop pushing to main,
printing credentials and the like. Task data stays out of the repo, in `~/.shipline`.

## Quickstart

From the root of your repo:

```bash
npx @forgeyard/shipline init
```

`init` asks nothing. It detects your test, lint and build commands, installs the defaults, prints what it wrote and
what to do next (`--dry-run` previews, and `--yes` is accepted and does nothing). Then open Claude Code in the folder
(`claude`), trust it when asked, and ask for a change.

## What gets installed

- `.shipline/`: `config.yml` and the dependency-free hook scripts.
- `.claude/`: the planner, builder, reviewer and QA agents (and a wireframe agent when a UI is detected), the
  `shipline-workflow` skill with its `rules.md` (one section per step), the `/shipline-setup` skill, and hook entries in
  `settings.json`.
- A marked block in `CLAUDE.md`.

Commit all of it so teammates get the same flow.

## Commands

| Command | What it does |
| --- | --- |
| `init` | Sets Shipline up in a repo, asking nothing. Flags: `--dry-run`, `--yes` (accepted, does nothing), `--dir <path>` |
| `ui` | Opens the local web UI (an install screen if Shipline isn't installed). One server serves every repo on the machine; a second run hands over to it. Flags: `--remote`, `--port`, `--no-open`, `--dir <path>` |
| `upgrade` | Updates the installed files to this version; from 2.x it also migrates to the standard path. Flags: `--yes`, `--dry-run`, `--force`, `--dir <path>`, or `--all` for every registered repo |
| `uninstall` | Removes what `init` installed. Flags: `--yes`, `--dry-run`, `--purge`, `--dir <path>` |
| `prune` | Removes the task data of repos that no longer exist. Flags: `--dry-run`, `--yes` |
| `relink` | Gives a moved repo the task data of its old path. Flags: `--from <old path>`, `--dry-run`, `--dir <path>` |

Run `npx @forgeyard/shipline <command> --help` for details, and `npx @forgeyard/shipline@latest upgrade` to update (`@latest` avoids npx's cached older copy).

## Use it from your phone

`npx @forgeyard/shipline ui --remote` serves the UI to your own phone over [Tailscale](https://tailscale.com), so you
can answer a waiting question or permission prompt away from your desk. Pair the phone with the QR code in **Setup >
Phone access**. One paired phone reaches every repo registered on the computer. Nothing is public and there is no relay.
[How to set it up](https://github.com/siddharth-Spark18/shipline/blob/main/docs/phone-access.md).

## Requirements

- Node 22 or newer (22, 24 and 26 are tested).
- [Claude Code](https://docs.claude.com/en/docs/claude-code/setup) signed in, and git.

## Learn more

- [Full README](https://github.com/siddharth-Spark18/shipline#readme)
- [Changelog](https://github.com/siddharth-Spark18/shipline/blob/main/packages/cli/CHANGELOG.md)
- [License (MIT)](https://github.com/siddharth-Spark18/shipline/blob/main/LICENSE)
- [Report an issue](https://github.com/siddharth-Spark18/shipline/issues)
