# Shipline

Shipline installs one standard, guided path into a git repo so that everyone using Claude Code there works the same
way: understand, explore, plan, build, test, verify, self-review, commit and PR, and PR follow-up. Every step scales to
the size of the task, Claude skips a step only when it says why, and the only hard enforcement is the guardrails
(pushing to `main`, printing credentials and the like).

[MIT license](LICENSE) · [Changelog](packages/cli/CHANGELOG.md)

## Quickstart

You need Node 22+, git and [Claude Code](https://docs.claude.com/en/docs/claude-code/setup) signed in.
([Full requirements](docs/install.md#requirements).)

**1. Install it in a repo.** From the repo's root:

```bash
npx @forgeyard/shipline init
```

`init` asks nothing. It detects your test, lint and build commands, installs the defaults, prints what it wrote and
what to do next (`--dry-run` previews it first). Commit what it added so teammates get the same flow. Want to try it
first? [`examples/todo-node`](examples/todo-node) is a tiny project made for this.

**2. Open Claude Code in the repo and ask for a change:**

```bash
claude
> Add a way to delete a todo
```

Claude starts a task, picks its type (`feat`, `fix`, `chore`, `docs` or `refactor`) and works through the steps,
recording where it is:

```
[x] understand
[x] explore
[>] plan
[ ] build
[ ] test
[ ] verify
[ ] review
[ ] pr
[ ] followup
```

It reads the ticket if you name one, asks its open questions in chat, asks you to approve the plan, runs your test,
lint and build commands, gives you a step-by-step test plan, and always asks "Ready to commit and raise the PR?"
before it commits. A small change still goes through the path, with a one-line plan instead of an approval.

After the PR is raised, **PR follow-up** keeps going: `stage.mjs pr-feedback` (and the UI, which checks every 2
minutes) shows new review comments, failing checks and merge conflicts, one click on **Address them** has Claude fix
them, and after asking it pushes and replies on the threads. A merged PR finishes the task.

**Usage.** The **Usage** page (and `shipline usage` in the terminal) shows where your Claude tokens and their
API-equivalent cost go. Slice them by task, project, step, agent or tool, drill down to the files and commands behind a
number, and open a task to read its transcript step by step, subagents included. See
[Daily use](docs/usage.md#the-browser-ui).

**3. Tailor it.** Run `/shipline-setup` in Claude Code to fit the per-step rules (`.claude/skills/shipline-workflow/rules.md`)
and the commands to your repo, or edit that file by hand.

## Two ways to use Shipline

- **In the repo (the CLI).** `npx @forgeyard/shipline init` commits the setup (`.shipline/`, `.claude/`, a `CLAUDE.md` block),
  and `shipline ui` serves it. The whole team gets the same workflow.
- **On your machine (the desktop app).** For personal use, a team that has not adopted Shipline, or many repos: download the
  macOS app (`.dmg`, from the [GitHub Releases](https://github.com/siddharth-Spark18/shipline/releases)), open any local git
  folder with **Open Folder...** and choose **Use without installing**. The setup lives once in `~/.shipline/machine/` and
  nothing is written to the repo (`git status` stays clean). You only need the app, Claude Code and git: no Node, no npx. The
  build is unsigned, so macOS asks you to allow it once (see `packages/desktop/README.md`).

A repo that has Shipline committed always uses its own setup, in either way. The app can also make plain `claude` in a
terminal in that repo use the machine setup (Setup > Maintenance > Terminal), through a git-ignored local file.

## What it stops

Hooks run on every Claude Code session in the repo, with or without a task, and enforce only the guardrails:
force-pushing or pushing to `main`, `curl ... | sh`, printing or reading `.env` and other credentials, deploys and
migrations, package installs, and edits to Claude's own config (some are refused, some ask you first). No hook ever
blocks a step order: the nine steps are a guide, and the progress shows in the UI.

Each rail is configurable (`deny`, `ask` or `off`). Hooks stop mistakes, not a determined user: see
[Guardrails](docs/guardrails.md) for the details and limits.

## The browser UI

```bash
npx @forgeyard/shipline ui
```

A local page (only on `127.0.0.1`) to chat with Claude in the repo (a calm, document-like chat with tool activity folded
into quiet lines, and your open Jira tickets to pick from when Jira is connected), answer its questions and permission
prompts, watch each task's steps, answers, documents and changed files in a floating task card that grows into a wide
review panel (plans and diffs open there by themselves when they wait for you), ask Claude what happened in a task or chat on
its **Live review** page (it reads the transcripts and the code, read-only, only when you ask), run several chats in one repo at once
(each extra chat gets its own git worktree), and edit the setup (commands, guardrails, agents and skills). The UI is
built to WCAG 2.1 AA ([accessibility](docs/accessibility.md)). In a
repo without Shipline it opens an install screen with one Install button instead. It runs your own `claude` and never sees your credentials.

There is one UI server for every repo on the machine: run `ui` in a second repo and it opens there instead of starting
another. The sidebar lists every chat across your repos, shows when one is waiting for you, **All projects**
gives a combined view and each project card shows what needs attention. See [Daily use](docs/usage.md#the-browser-ui).

![Setup](docs/images/setup.png)

## Use it from your phone

Away from your desk while a chat waits for your answer? Open the same UI on your phone and answer it there. It goes over
your own [Tailscale](https://tailscale.com) network: nothing is public and there is no relay.

1. Install Tailscale on the computer and the phone, signed in to the same account. In the Tailscale admin console,
   turn on **HTTPS certificates** (DNS page).
2. Start the UI with phone access:

   ```bash
   npx @forgeyard/shipline ui --remote
   ```

   (Or switch it on later in **Setup > Phone access**.)
3. In **Setup > Phone access**, press **Pair a phone** and scan the QR code with the phone. Name the device.
4. Optional: in Safari, **Share > Add to Home Screen** to open it like an app. If it shows "not paired", press
   **Enter pairing code** and type the `XXXX-XXXX` code shown under the QR code.

It works while your computer is awake and `shipline ui` is running. The phone stays paired until you **Revoke** it.
Only your own Tailscale user on a paired device can get in, and one paired phone reaches every repo registered on the
computer. Setup, security notes and fixes for "site can't be
reached" are in [Phone access](docs/phone-access.md).

## Commands

| Command | What it does |
| --- | --- |
| `init` | Sets Shipline up in a repo, asking nothing. `--dry-run`, `--yes` (accepted, does nothing), `--dir <path>` |
| `ui` | Opens the local web UI, one server for every repo (a second run hands over to it). `--remote` (phone access), `--port <n>`, `--no-open`, `--dir <path>` |
| `upgrade` | Updates the installed files to this version (from 2.x it also migrates to the standard path). `--yes`, `--dry-run`, `--force`; `--all` for every registered repo |
| `uninstall` | Removes what `init` installed. `--yes`, `--dry-run`, `--purge` |
| `usage` | Token use and API-equivalent cost of your Claude sessions, grouped by task, project, step, agent or tool. `--range today\|7d\|30d\|all`, `--group <by>`, `--repo <path>`, `--json` |
| `prune` | Removes the task data of repos that no longer exist. `--dry-run`, `--yes` |
| `relink` | Gives a moved repo the task data of its old path. `--from <old path>`, `--dry-run`, `--dir <path>` |

Run `npx @forgeyard/shipline <command> --help` for details, and `npx @forgeyard/shipline@latest upgrade` to update (`@latest` avoids npx's cached older copy). Task data lives in `~/.shipline`, not in your repo, except the plan and wireframes, which go to `docs/plans/` (see `plans_dir`).

## FAQ

**What does it add to my repo?** With the defaults (`init`): 18 files, about 200 KB.
- `.shipline/` holds `config.yml` and the hook scripts. The scripts are plain Node with no dependencies.
- `.claude/` holds the agents, the two skills (the standard path with its `rules.md`, and `/shipline-setup`) and the hook
  entries in `settings.json`.
- `CLAUDE.md` gets one marked block.

They're committed so everyone who clones the repo gets the same rules and hooks, with no install step and no
network call when a hook runs. Your tasks and their brief and verification documents live in `~/.shipline`; the plan and wireframes live in the repo (`docs/plans/`, or `~/.shipline` with `plans_dir: false`).
`npx @forgeyard/shipline uninstall` removes everything `init` added.

**How many tokens does it cost?** A little. These are estimates for the default install, at about 4 characters per token:

| What | When | Tokens |
| --- | --- | --- |
| The `CLAUDE.md` block, plus the skill and agent descriptions | Every request | ~750 |
| The standard-path reminder from the prompt hook | Each message you send | ~50 |
| The standard-path skill | Once per task | ~2,000 |
| One step's rules (a section of `rules.md`) | Once per step | ~150–300 |

Guardrails run as hooks, outside the model, so they cost no tokens.

**Does it slow Claude down?** Barely. The tool-call hook is a short Node process: about 55 ms per call on a recent
Mac, small next to a model response.

**Can Claude get around it?** Not the guardrails, by itself:
- The hooks refuse or ask about the guarded tool calls, with or without a task.
- Claude can't edit a task's progress or recorded answers; they change only through `stage.mjs` and your own answers.

Two things it doesn't do:
- **It doesn't force a task to start, or enforce a step order.** Following the standard path is something Claude is asked
  to do, not something it's made to. If you tell Claude to skip it, no task starts and only the guardrails apply.
- **It isn't a sandbox.** Hooks stop mistakes, not a determined user, and anything done outside Claude Code isn't
  checked. For hard limits, add Claude Code's sandbox and managed settings.

See [Guardrails](docs/guardrails.md).

**Do I need the browser UI?** No. Everything works in plain `claude` in the terminal; the UI is optional.

**Which platforms?** macOS, Linux and Windows. Every pull request is tested on Linux and Windows in CI, and the
suite is run on macOS locally. The CLI and UI need Node 22+. The hooks
also run on Node 18.

## Documentation

- [Install, upgrade and uninstall](docs/install.md): requirements, every `init` option, what gets written
- [Daily use](docs/usage.md): the standard path, `stage.mjs`, the browser UI
- [Configuration reference](docs/configuration.md): `config.yml` and `rules.md`
- [Guardrails](docs/guardrails.md): every rail and protected paths
- [Use it from your phone](docs/phone-access.md)
- [Troubleshooting](docs/troubleshooting.md)
- [Contributing](CONTRIBUTING.md)

## License

[MIT](LICENSE). See the [changelog](packages/cli/CHANGELOG.md) for what changed in each release.
