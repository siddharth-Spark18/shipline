# Shipline

Shipline is a macOS app that gives Claude Code one standard, guided path, so that everyone working in a git repo goes
about it the same way: understand, plan, build, verify, commit and PR, and PR follow-up. Every step scales to
the size of the task, Claude skips a step only when it says why, and the only hard enforcement is the guardrails
(pushing to `main`, printing credentials and the like).

[MIT license](LICENSE) · [Changelog](packages/desktop/CHANGELOG.md)

## Quickstart

You need a Mac (the app is macOS only), git and a Claude account. The app installs and signs in Claude Code, git, GitHub
and Jira for you ([Install](docs/install.md)).

**1. Install the app.** Download the `.dmg` from the
[GitHub Releases](https://github.com/siddharth-Spark18/shipline/releases), drag Shipline to Applications, and open it. The
build is unsigned, so macOS asks you to allow it once: right-click Shipline, choose **Open**.

**2. Open a folder.** Choose **Open Folder...** and pick any local git repo, then **Use without installing**. Shipline's
setup lives once in the app's own data folder and nothing is written to the repo (`git status` stays clean). Want to try it
first? [`examples/todo-node`](examples/todo-node) is a tiny project made for this.

**3. Ask for a change** in the chat:

```
> Add a way to delete a todo
```

Claude starts a task, picks its type (`feat`, `fix`, `chore`, `docs` or `refactor`) and works through the steps,
recording where it is:

```
[x] understand
[>] plan
[ ] build
[ ] verify
[ ] pr
[ ] followup
```

It reads the ticket if you name one, asks its open questions in chat, asks you to approve the plan, has QA write test cases while it builds, runs your test,
lint and build commands, runs the cases at Verify with screenshots and command output (shown in the task panel) next to a
review of the diff, gives you a step-by-step test plan, and always asks "Ready to commit and raise the PR?"
before it commits. A small change still goes through the path, with a one-line plan instead of an approval.

After the PR is raised, **PR follow-up** keeps going: the app checks every 2 minutes and shows new review comments,
failing checks and merge conflicts, one click on **Address them** has Claude fix them, and after asking it pushes and
replies on the threads. A merged PR finishes the task.

**Usage.** The **Usage** page shows where your Claude tokens and their API-equivalent cost go. Slice them by task,
project, step, agent or tool, drill down to the files and commands behind a number, and open a task to read its
transcript step by step, subagents included. See [Daily use](docs/usage.md#the-app).

**4. Tailor it.** Open **Settings > Workflow** to fit the commands, the per-step rules and the guardrails to your repo.

## Sharing the workflow with a team

By default nothing is written to your repo. To give the whole team the same workflow, use **Commit workflow to repo...**
in a repo chat's `...` menu: it writes the setup into the repo (`.shipline/`, `.claude/`, a `CLAUDE.md` block) on a branch
and can raise the PR. Teammates then get the same rules and hooks, in the app or in plain `claude` in a terminal (on
macOS, Linux or Windows; the hooks need Node 18+). Later, **Update workflow...** (All projects, the repo's `...` menu)
brings a committed repo up to the app's version, and keeps what your team edited.

A repo that has Shipline committed always uses its own setup. The app can also make plain `claude` in a terminal in a repo
use the app's setup (Settings > Terminal access), through a git-ignored local file. To take a committed workflow out of a repo,
see [Removing Shipline from a repo](docs/troubleshooting.md#removing-shipline-from-a-repo).

## What it stops

Hooks run on every Claude Code session in the repo, with or without a task, and enforce only the guardrails:
force-pushing or pushing to `main`, `curl ... | sh`, printing or reading `.env` and other credentials, deploys and
migrations, package installs, and edits to Claude's own config (some are refused, some ask you first). No hook ever
blocks a step order: the six steps are a guide, and the progress shows in the UI.

Each rail is configurable (`deny`, `ask` or `off`). Hooks stop mistakes, not a determined user: see
[Guardrails](docs/guardrails.md) for the details and limits.

## The app

A native window to chat with Claude in the repo (a calm, document-like chat with tool activity folded into quiet lines,
and your open Jira tickets to pick from when Jira is connected), answer its questions and permission prompts, watch each
task's steps, answers, documents and changed files in a floating task card that grows into a wide review panel (plans and
diffs open there by themselves when they wait for you), ask Claude what happened in a task or chat on its **Live review**
page (it reads the transcripts and the code, read-only, only when you ask), run several chats in one repo at once (each
extra chat gets its own git worktree), and edit the setup (commands, guardrails, agents and skills). The UI is built to
WCAG 2.1 AA ([accessibility](docs/accessibility.md)). It runs your own `claude` and never sees your credentials.

The sidebar lists every chat across your repos and shows when one is waiting for you. **All projects** gives a combined
view and each project card shows what needs attention. See [Daily use](docs/usage.md#the-app).

![Setup](docs/images/setup.png)

## Use it from your phone

Away from your desk while a chat waits for your answer? Open the same screens on your phone and answer it there. It goes over
your own [Tailscale](https://tailscale.com) network: nothing is public and there is no relay.

1. Install Tailscale on the computer and the phone, signed in to the same account. In the Tailscale admin console,
   turn on **HTTPS certificates** (DNS page).
2. In the app, switch on **Settings > Phone access**.
3. In **Settings > Phone access**, press **Pair a phone** and scan the QR code with the phone. Name the device.
4. Optional: in Safari, **Share > Add to Home Screen** to open it like an app. If it shows "not paired", press
   **Enter pairing code** and type the `XXXX-XXXX` code shown under the QR code.

It works while your computer is awake and the app is running. The phone stays paired until you **Revoke** it.
Only your own Tailscale user on a paired device can get in, and one paired phone reaches every repo registered on the
computer. Setup, security notes and fixes for "site can't be
reached" are in [Phone access](docs/phone-access.md).

## FAQ

**What does it add to my repo?** Nothing, unless you choose **Commit workflow to repo...**. Then, with the defaults: 18
files, about 200 KB.
- `.shipline/` holds `config.yml` and the hook scripts. The scripts are plain Node with no dependencies.
- `.claude/` holds the agents, the two skills (the standard path with its `rules.md`, and `/shipline-setup`) and the hook
  entries in `settings.json`.
- `CLAUDE.md` gets one marked block.

They're committed so everyone who clones the repo gets the same rules and hooks, with no install step and no
network call when a hook runs. Your tasks and their brief and verification documents live in the app's data folder (or in `~/.shipline`
for a repo with Shipline committed); the plan and wireframes live in the repo (`docs/plans/`, or the data folder with `plans_dir: false`).
To remove a committed workflow, see [Removing Shipline from a repo](docs/troubleshooting.md#removing-shipline-from-a-repo).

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

**Do I need the app?** To use Shipline on your machine, yes. A team that committed the workflow to its repo also gets it in plain `claude` in a terminal.

**Which platforms?** The app is macOS only. The committed hook scripts run on macOS, Linux and Windows with Node 18+; the
suite that covers them is tested on Linux in every pull request, and on Windows when a pull request changes the hook scripts.

## Documentation

- [Install](docs/install.md): the app, first run, updating, and what Commit workflow to repo writes
- [Daily use](docs/usage.md): the standard path, `stage.mjs`, the app
- [Configuration reference](docs/configuration.md): `config.yml` and `rules.md`
- [Guardrails](docs/guardrails.md): every rail and protected paths
- [Use it from your phone](docs/phone-access.md)
- [Troubleshooting](docs/troubleshooting.md)
- [Contributing](CONTRIBUTING.md)

## License

[MIT](LICENSE). See the [changelog](packages/desktop/CHANGELOG.md) for what changed in each release.
