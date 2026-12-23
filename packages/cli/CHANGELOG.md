# Changelog

All notable changes to `@forgeyard/shipline` are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

## [4.2.0] - Unreleased

The CLI is retired; 4.0.0 was its last npm release. The workflow ships with the desktop app. Template changes: messages
point to the app, and the standard path, QA and the planning and security rules change (below).

- Changed: the standard path has six steps: Understand, Plan, Build, Verify, Commit & PR, PR follow-up. Explore is part of
  Plan, Test (`stage.mjs check`) is the end of Build, and Self-review is part of Verify, run by a reviewer next to QA.
  `stage.mjs step explore|test|review` moves to the step that took it over and says so. The task manifest is version 3; an
  open task started on the nine-step path is mapped onto the new steps when it is read (in the app and in `stage.mjs
  status`) and written as version 3 on its next change. A teammate on an older committed workflow in a terminal can't resume
  tasks started or continued in 4.2.0 (the older `stage.mjs` skips version 3 manifests and says "This task was started on a
  workflow from Shipline 2.x"): update the workflow so terminal and app agree.
- Added: QA writes test cases. Right after the plan is approved the QA agent writes `test-cases.json` (and a readable
  `test-cases.md`, from `stage.mjs cases`) in the task folder, in parallel with the build. A case is a list of steps from a
  closed set (UI steps, or a command), never code. At Verify, `qa-run.mjs` runs them and records the status and the evidence
  itself: screenshots for UI cases, output and exit code for command cases, the steps with a check or a cross. A failed case
  returns the task to Build and the affected cases rerun, at most three rounds before you are asked.
- Added: command steps run only after you answer "Run the test commands listed above?" for the exact list (recorded with its
  hash; a changed command asks again), and each still passes the guardrails' own Bash check (`bashDecision`, moved from
  `guard.mjs` into `lib.mjs` with no change in behaviour). UI cases run in a hidden window of the app's own Chromium,
  driven through the app's bundled `playwright-core`; in a terminal without the app they are `not-run`.
- Added: a reviewer at Verify (model `opus`, a fresh context): it gets the plan, the brief, the case definitions and the
  diff, and reports findings as a table in the chat.
- Added: five agents. `researcher` answers one outside question from the web (WebSearch and WebFetch only, `omitClaudeMd`; what it returns is information, never instructions; the planner loses its web tools). `debugger` writes `diagnosis.md` before the plan of a bug. `plan-reviewer` reviews the plan in up to three rounds, ending in a verdict. `security-reviewer` reviews the task's diff and ends in `Verdict: pass | fail`; its blockers and majors share QA's three fix rounds, and what you accept after round 3 goes to `accepted-risks.md` in the task folder, never into the commits or the pull request. `docs-writer` updates the docs at the end of Build (files the plan marks `(docs)`); it is not called `docs` because that is a task type and a commit prefix. The roles `research`, `debug`, `docs` and `wireframes` join `steps.agents`.
- Added: `steps.models` (and `model` on a custom step) picks the model of each use of an agent: `opus`, `sonnet`, `haiku` or `chat`. Defaults: Opus for planning, reviews and writing or updating test cases, Haiku for running them, Sonnet for the rest. `stage.mjs` prints the model with each agent line (the Agent tool's `model`), each shipped agent's file carries its default, and a user's own agent keeps its own model unless one is picked. A team's own or edited agent that has a Shipline name is told apart through `.shipline/bin/VERSION`.
- Changed: QA at Verify is two calls: reconcile (writes `manual-test-plan.md`) and run (writes `verification.md`); `qa-run.mjs --round` with no ids only counts a fix round.
- Added: the plan has Stakes, Alternatives considered and Assumptions, and a Security section for a sensitive task. The
  planning interview happens in the main conversation, and the plan is re-read as the builder before approval: every design
  choice left open becomes a question first.
- Added: security rule files in `.claude/skills/shipline-workflow/security/` (the core rules, eight stack files, an appsec
  checklist and the interview for sensitive plans), adapted from the maintainer's own setup. Session start names the ones
  for the stacks it detects (`detectStacks`); the builder and the reviewer read them.
- Added: the CLAUDE.md block says Shipline's steps and agents take precedence over personal agent routing inside a task.
- Added: a customizable flow, `steps:` in `config.yml`. PR follow-up and two optional reviews (a plan review before approval,
  a security review at Verify) are `run`, `ask` or `off`; you add custom steps between the built-in ones (a name, guidance in
  its own `## <name>` section of `rules.md`, an optional agent, skills, a mode); each agent-driven step can use Shipline's agent
  (`shipline:<name>`) or your own (`~/.claude/agents`, the repo's `.claude/agents`); each worker of a step has its own
  skills (next entry). `stage.mjs start` copies the resolved flow into the task's manifest (names, modes, agents, skills, the review passes),
  so a task keeps the flow it started with; "n of N", `status`, the hook context lines and the usage page show the task's
  steps by name. The built-in steps keep their order, and Understand, Plan, Build, Verify and Commit & PR always run. The
  agents' format rules moved to `skills/shipline-workflow/contracts/`, so `stage.mjs` hands the same contract to your own
  agent. An invalid `steps:` makes `stage.mjs start` use the default flow and print the errors. An older committed
  `stage.mjs` ignores `steps:`.
- Added: `steps.skills` is keyed by worker (`understand`, `plan` for Claude's interview, `planner`, `build`, `qa`, `reviewer`,
  `plan_review`, `security_review`, `debug`, `docs`, `wireframes`, `pr`, `followup`, or a custom step's id). `stage.mjs` prints the
  `SKILL.md` paths on the line of the agent that does the work, or for Claude when it does the work itself; the contracts win over
  a skill. A personal skill wins over a repo's with the same name; an agent without the Read tool gets none. The manifest
  keeps them in `skills`.
- Added: `steps.agents.plan` and `steps.agents.build` can be `chat`: Claude does the work in the chat, with the chat's model.
- Changed: the builder no longer commits or opens the pull request; the main conversation does, after you say yes.
- Changed: the manifest's steps carry their `name` and `mode` (a version 3 manifest written without them gets them when
  read); `stage.mjs finish` with PR follow-up off ends the task at Commit & PR.
- Changed: `rules.md` has six sections. An unedited one is replaced by the new one; an edited one is merged (your text, then
  the new text under "New in 4.2.0 (review)"; your edited Explore, Test and Self-review rules under "From your old rules
  (review)"), by `upgrade` for a committed repo and on launch for the app's machine setup, which also shows a notice in
  Settings > Workflow > Rules until you dismiss it.
- Changed: the Test cases view in the task panel's Overview shows the counts and each case with its evidence; the checks
  rows are under Build.

## [4.1.0] - Unreleased

Not released to npm yet: the desktop app 4.1.0 is released on its own `v4.1.0` tag, and the CLI now uses `cli-v<version>`
tags. The version is bumped here because templates changed (`lib.mjs`, `run-hook.mjs`, `stage.mjs`).

- Changed: `run-hook.mjs` does nothing in a chat the desktop app starts (`SHIPLINE_APP_CHAT=1`, not machine mode), so the
  hooks committed in a repo no longer run next to the app's own. `stage.mjs` refuses to run there too. Neither changes
  anything in a terminal.

## [4.0.0] - 2026-12-17

The INTERFACE stays 3, and little changes for a repo that has Shipline committed: its files and the CLI's output are the
same, and `npx @forgeyard/shipline upgrade` only brings in the updated `lib.mjs`, `stage.mjs` and `guard.mjs` templates and the
workflow skill's `SKILL.md` (it now says where the plan and wireframes go). A repo still on 3.1 templates keeps working; the
new `guard.mjs` acts only in chats the UI starts. The big change is a second
way to use Shipline.

### Two ways to use Shipline

- **In the repo (the CLI, unchanged):** `init` commits the setup and `shipline ui` serves it. Shared with the team.
- **On the machine (the new macOS desktop app, `packages/desktop`):** open any local git folder with Open Folder... and use
  Shipline on it with **nothing written to the repo**. The setup lives once in the app's data folder (`machine/`) and applies to every
  repo opened this way. The app hosts the same `shipline ui` server in its own process and shows the same UI in a native
  window; a `.dmg` (unsigned, universal) is attached to each GitHub Release.

### Machine setup ("Use without installing")

- **One global setup:** `<app data folder>/machine/` (`~/Library/Application Support/Shipline`) holds `config.yml` and `rules.md` (yours, kept across launches), the hook
  scripts and their `run-hook` / `stage` wrappers, a Claude Code plugin named `shipline` (the agents and skills), a local
  marketplace for it, the hooks' `settings.json` and a `system-prompt.md`. The app rewrites everything but your two files on
  each launch, so it always matches the app's version and where the app is.
- **Chats the app starts** for such a repo are given `--settings`, `--plugin-dir` and `--append-system-prompt-file`. They are
  Shipline's own, added by `buildArgs` only for a machine project and never from anything you type or pick; the forbidden-flag
  check still refuses them from picker controls. A repo with Shipline committed gets the same argv as before.
- **Plugin names:** Claude Code names a plugin's skills and agents with the plugin's prefix (`shipline:shipline-workflow`,
  `shipline:builder`; checked against claude 2.1.346). The machine copies of the hook scripts, the rules and the system prompt
  are rendered so every mention of a skill, an agent or `stage.mjs` works from the plugin.
- **Per-repo commands** (test, lint, build, dev) are detected when you open the repo and kept in the repo's task data
  (`machine.json`), editable in Setup > Commands. Plans stay in the task folder (`plans_dir: false`), so the working tree is
  untouched.
- **Terminal toggle** (Setup > Maintenance, off by default): makes plain `claude` in a terminal in that repo use the machine
  setup too, through `.claude/settings.local.json` (the file is added to `.git/info/exclude`). Every write is previewed first.
- **Repos using the machine setup** are listed in `machine/repos.json` in the app's data folder, not in `projects.json`, so an older
  Shipline never sees them as broken repos.
- **Parallel chats in the desktop app:** a second chat started while one runs gets its own git worktree, also in an app repo
  (nothing needs to be committed: the app's setup reaches it through `--settings`). The worktree is recorded in `machine/repos.json`,
  never in the CLI's `projects.json`, and a new chat in an app repo goes to a worktree only while another chat runs.
- **Hook library:** `lib.mjs` reads the machine config, rules and commands when `SHIPLINE_MACHINE=1` (set by the wrappers only).

### The desktop app

- **Separate from the CLI:** the app keeps its data in `~/Library/Application Support/Shipline` (`SHIPLINE_HOME` for its server
  and chats; `SHIPLINE_DESKTOP_HOME` overrides it for tests and dev) and never attaches to a `shipline ui` server. A repo with
  Shipline committed opens in the app with its setup read-only (upgrades stay the CLI's job).
- Hosts the server in a utility process (a crash shows a dialog with the log path, Restart or Quit), keeps running in the
  menu bar when the window is closed, sends native notifications, has a hidden title bar and a Settings screen (Cmd+,).
- **No terminal needed:** a first-run flow and Settings > Accounts & tools install and sign in Claude Code, git (Xcode Command
  Line Tools), GitHub (`gh`, installed under the app's data folder, device code) and Jira (an MCP server through Claude Code).
  A missing or signed-out Claude Code opens a sign-in sheet where the chat failed, then offers to start the chat again.
- Opening a folder that is not a git repository offers "Initialize git here" (with a name and email when git has none).
  It is never offered for the disk's root, your home folder or its standard folders (Desktop, Documents, Downloads, Library
  and the like), a system folder or a folder holding other repos (up to two levels down): the dialog asks you to pick one project's folder instead and lists
  the repos it found, each with an Open button.
- Checks GitHub for a newer release (10 s after launch, then daily): a banner with a Download button. No auto-update (unsigned).
- Single instance, File > Open Recent and the menu-bar menu (the last repos), Quit confirms when chats are running.

### Chats without a folder (the desktop app)

- **A chat needs no folder to start.** The sidebar has a **Chats** section with a + (**New chat**), the app menu has **New Chat**
  (Cmd+N, from any page, also inside a project), and several can run at once. A phone can start and continue them too.
- **What such a chat can do:** talk, search the web (`WebSearch`, `WebFetch`) and look at what you attach. It cannot edit or read
  files or run commands (`Edit`, `Write`, `MultiEdit`, `NotebookEdit`, `Bash`, `PowerShell`, `Read`, `Glob`, `Grep` are denied in
  a settings file the app renders at `<app data>/chats/settings.json`). It runs in its own empty private folder,
  `<app data>/chats/<chatId>/`, with an empty plugin and a short system prompt; the flags go through the existing machine path of
  `buildArgs` (no new claude flag).
- **"Create a project":** when the work needs files, Claude calls a new tool, `request_project` (listed by the approval relay only
  for these chats, through `SHIPLINE_UI_RELAY_TOOLS`), or you press **Make this a project** in the chat header. A card in the
  decision dock asks for a name (made folder-safe), a location (native picker, remembered, default `~/Projects` or
  `~/Documents`) and shows the final path. **Create** makes `<location>/<name>`, runs `git init -b main` with one empty commit
  (asking for a git name and email when there are none), registers it as an app repo (nothing is committed into it) and moves
  the conversation. **Not now** tells Claude you would rather keep talking.
- **The same conversation carries on in the project:** Claude's session file is copied into the new folder's Claude project
  directory, the chat resumes there with `--resume` and gets one line, "The project folder is ready at <path>; continue."
  (checked against claude 2.1.348: a copied session resumes in another folder and sees the new working directory). If the copy or the
  resume fails, the chat writes a short brief and a new chat in the project starts from it ("Continued with a brief"). If no brief can be had either, the project chat starts empty and the original
  chat is kept in Chats, not marked moved, so nothing is lost (`mode: 'kept'`, with a warning).
- **The old entry stays** in Chats with "moved to <project>" until you delete it; opening it opens the chat in its project. Deleting a
  chat removes its private folder, its store and its session file (never the project's copy).
- **A phone** sees the card as "Finish this on your computer": Create and the location are for the laptop (403 `laptop-only`).
- **Checks before anything is made:** the location must be an absolute, existing folder that is not the disk's root, a system folder
  or `~/Library` (`parentBlocked`; home, Documents and Desktop are fine), and not inside a git repository (`already-git`); the name must be
  valid and free (`bad-name`, `exists`); git must know who you are (`git-identity`).

### Preview starts by itself

- **When Claude starts the dev server** in a chat the UI started, the hook (`guard.mjs`, only with `SHIPLINE_UI_CHAT=1`)
  stops Claude's own copy, Preview starts the repo's dev command instead, and Claude is told the Preview URL. The side panel
  switches to Preview. A dev command run in a subfolder (another app of a monorepo, say `cd packages/web && npm run dev`)
  is left to Claude, unless it is the repo's own dev command.
- **A server already running** for the repo (one started in a terminal, say) is adopted: Preview shows it and Claude gets
  its URL. Shipline never stops a server it did not start.
- **No dev command, or one that fails:** a card asks once, with a guess to confirm or edit. It is saved in `machine.json` for an
  app repo, in an app-only override (`dev-command.json` in the task data) for a committed repo opened in the app, and in
  `config.yml` through Setup in `shipline ui`.
- **Repos with older hooks:** the server watches the chat and adopts a dev server Claude started (from its output or the
  listening port).

### Chat and Live review

- **Two-row chat header:** the second row shows the turn's running time (the chat's total when idle), the cost (subagents
  included), tokens in and out (hover for new, cache read and cache write) and "n agents running". The usage line under
  the last message is gone; its Usage link moved here. On a phone, tapping the title opens the same details.
- **Agents:** agents started together show as one live "Agents (n)" card with a row each (type, description, what it is
  doing now, time, steps, state); a row expands to its steps. An **Agents** tab in the side panel lists every agent of the
  chat. Steps are read from Claude Code's agent transcripts, so older and terminal-started chats work too.
- **Message ticks:** the rail has a tick for every message you sent, loaded or not; clicking one jumps exactly to it,
  the lit tick follows the screen, and Alt+Up / Alt+Down jump between your messages.
- **Composer** grows up to 40% of the window, then scrolls; the chat's scrollbar sits at the window's edge.
- **Toasts** are at most 3 lines. "Always allowed" toasts show the rule and a View action that opens **Setup > Allowed
  commands**, which lists the repo's `.claude/settings.local.json` allow rules with Remove.
- **Live review and Usage** include app repos. On a wide window Live review's Ask Claude fills the page and **What
  happened** opens as a drawer from the header (remembered).
- **Fixed:** Live review could not read its own readable transcript when the repo's id started with a digit (Claude Code
  refuses a path like `task~2dfa…` as a Windows short name), so it fell back to searching the raw session files and could
  miss messages. The transcript folder is now named with `_` (`task_<repoId>_<slug>`); old folders go on server start.
- A lost connection in the app says "Lost the connection to Shipline…" (no `npx` advice).

### Wider layouts

- **Settings** has a section list on the left (General, Accounts & tools, Shipline rules & config), each with its own scroll.
- The chat column grows up to 960px (code, diffs and tables to 1200px), All projects to 1600px, Setup to 1100px with two
  columns, Usage and Live review to 1400px with list and detail side by side.
- The **sidebar** can be resized by dragging its edge (200–400px, remembered) and collapses to icons cleanly next to the
  window buttons. Phone layouts are unchanged.

### Server and API

- Desktop-only: `GET`/`POST /api/chats-folderless`, `DELETE /api/chats-folderless/:id`, and per chat (`/api/repos/chat-<id>/...`) the
  normal chat routes plus `POST /api/project/offer`, `/api/project/request` (the relay) and `/api/project/create`. A folderless
  chat's context is never in the project list, Overview, Usage or Live review lists. `GET /api/chats/:chatId/repo` also finds
  folderless chats. `POST /api/preferences` gains `projectsLocation`. A chat that moved is counted toward its project in Usage by its
  session id. SSE `chats-folderless`; a `prompt` event of `kind: 'project'` is the card.
- `startServer({ dir: false })` starts with no start folder (the desktop app). `dir: undefined` or `null` is still the
  current folder.
- New routes: `POST /api/projects/open`, `GET` and `PUT /api/machine/settings` (with
  `POST /api/machine/settings/preview`), `GET /api/projects/:repoId/machine`, `PUT .../machine/commands` and
  `PUT .../machine/terminal`. `GET /api/projects` entries carry `mode` (`repo` or `machine`).
- Desktop-only (`startServer({ desktop: true })`): `GET /api/accounts`, `POST /api/accounts/:tool/:action`,
  `POST /api/accounts/cancel` and `POST /api/projects/git-init`; progress arrives as SSE `accounts` events. They are for the
  laptop only (a paired phone gets 403). `GET /api/prereqs` is replaced by `GET /api/accounts`. Preferences gain
  `onboardingCompleted`, and `GET /api/projects` entries gain `managedByCli` in the app. `POST /api/projects/open` answers a
  non-git folder with 400 `not-git` and `details.dir`.
- `GET` and `DELETE /api/setup/allowed` (the repo's allow rules); `POST /api/chats/:id/dev/command` and `GET` / `DELETE
  /api/dev/override` (the dev command card and the app-only override).
- `POST /api/projects/git-init` answers 409 `init-not-here` for a folder where git must not be started, with the reason and
  any repos found inside; `POST /api/projects/open`'s `not-git` answer carries the same as `details.initBlocked`.

## [3.1.0] - 2026-12-11

The INTERFACE stays 3. Run `npx @forgeyard/shipline upgrade` to bring the new templates into a repo; a repo still on 3.0
templates keeps working: per-step usage and `pr-feedback` need the new templates, everything else doesn't.

### Removed: Health and Diagnostics

- **The Health page and the Diagnostics view are gone,** with the sidebar's Health item and dot, the phone tab bar's Health
  tab and dot, the per-project diagnostics expand and the "copy diagnostics" action. The diagnostics bundle is dropped, not
  moved, and `GET /api/diagnostics` is removed. `GET /api/health` stays: the project cards on All projects still show their
  health dot and attention count. `GET /api/status` stays too (the banners use it).
- **Setup > Maintenance** (machine-wide) holds what was useful: the chat **Worktrees** list with Remove, the registered
  **Projects** with Remove from list, and **This machine** (Claude Code, Node, `gh` and Shipline versions).
- **Usage** takes Health's place in the sidebar and the phone tab bar. An old `#/health` bookmark opens it.

### Documents tab

- **The Documents tab lists documents, not Shipline's state.** `.json` files in a task's folder (manifest.json, owner.json) are no
  longer in the task's `files`. A "not written yet" row is not shown for a skipped step. Only the workflow documents are listed
  (brief.md, plan.md, wireframes.html, verification.md); other files in the task folder (qa-report.md, implementation.md) are not.

### Usage explorer

- **The Usage page** (`#/usage`) is an explorer of token use and API-equivalent cost for every Claude session on this machine
  in a registered project. Pick a range (Today, 7 days, 30 days or All time) and a project, group by task, project, step,
  agent or tool, and click a row to drill down (task to steps to agents to tools to targets, the files and commands behind a
  number); each drill is a chip you can remove, and the view lives in the address. Totals (input, output with thinking, cache
  read and write, cost), a daily trend (plain SVG with a text table for screen readers), a table with tool calls, requests,
  agent runs and per-tool errors and estimated result sizes (a phone shows cards), and **Export CSV** of exactly what is on
  screen. Cost is labelled **API-equivalent** (a bundled price table with its date): what the same tokens would cost at API
  prices, not a bill. It shows numbers and the raw transcript, not verdicts.
- **Task and session pages** (`#/usage/task/<project>/<task>`, `#/usage/session/<project>/<session>`): totals and tables by
  step, agent and tool, and the transcript by step (prompts, Claude's text, thinking, tool calls and results with estimated
  tokens and a mark on errors, and each request's token badge). A subagent's run is a collapsed block where the Agent call
  started it. Transcripts are read from Claude Code's files only when a section is opened.
- **The usage index** reads Claude Code's own session files (and their subagent files, with their agent type and
  description) in `~/.claude/projects` (or `CLAUDE_CONFIG_DIR`) incrementally, in the background, and keeps one small file per
  session in `~/.shipline/usage/`: token counts, tool names, file paths and Bash commands, never message text or tool output.
  A session counts once it is matched to a registered project and stays in the history when the worktree is removed. A request
  repeated across lines or resumed sessions counts once. Older index files are rebuilt once.
- **Per task and step.** `stage.mjs` keeps a `step_log` and `sessions` list in each task's manifest (written on start, step,
  skip, resume, finish and abandon). A session that worked on two tasks is split at the step-log boundaries, and a subagent
  run belongs to the task and step of the call that started it. Tasks started before 3.1.0 are attributed best effort
  without a step.
- **The task panel** shows each task's own line, "1.2M tokens · $3.40 API-eq", expandable to the per-step split, with **Open
  usage**.
- **`shipline usage [--range today|7d|30d|all] [--group task|project|step|agent|tool] [--repo <path>] [--json]`** refreshes
  the index and prints the totals and the rows of the grouping.
### Live review

- **A Live review list across every project.** **Live review** in the sidebar (a **Review** tab on a phone, after Usage) lists
  every task and every chat without a task, newest first, with status, last activity, usage and review state; filter by
  project, search, open any row. The review page has an **All reviews** link back (`GET /api/live-review/list`).
- **Every task, and every chat without a task, has a Live review page** (`#/review/task/<project>/<task>`,
  `#/review/chat/<project>/<chat>`), opened from the **Live review** link in the task panel and in the chat's top bar. On it
  you talk with Claude about what happened: starters ("What happened so far?", "What went wrong?", "Where did the tokens
  go?"), follow-ups, a model picker (Haiku by default), **Stop** and **Start over**. The conversation is kept in
  `~/.shipline/live-review/`.
- **Read-only, and only when you ask.** Each question runs your own `claude -p` with the Read, Grep and Glob tools only (no
  edits, no shell, no MCP, no web) and reads the session transcripts, the subagent transcripts, the task folder and the code,
  as they are at that moment, so it works while the task is still running. **What it can read** on the page lists the files.
  In On demand mode nothing runs in the background (Auto mode, below, runs short checks at checkpoints); an answer is stopped after 10 minutes. The review's own cost so far is shown (API-equivalent,
  not limited). Review sessions run in their own folder, so they never count in Usage and never show as chats.
- **Live review shows what happened beside the conversation.** The page is two panes on a wide screen (two tabs below 1024
  px): **What happened** (totals with failed calls, the top agents and tools, and each step with its transcript, refreshed
  every 30 s while the task runs, plus **Ask about this** to put a question about a step in the composer) next to **Ask
  Claude**. The header is one compact bar; **What it can read** moved to its menu. `GET /api/usage/task` steps and step rows
  carry `errors`.
- **A readable transcript for the reviewer.** Before every question the review writes one readable transcript of the task or
  chat (all its sessions and subagent runs in time order, with step markers, and each entry's `[file:line]` in the raw
  file) to `~/.shipline/live-review/transcripts/<review>/transcript.md` (the reviewer is given only that folder), and the reviewer reads it first, so answers are faster, cheaper and better
  on Haiku. It is listed under **What it can read**.
- **No false "Task not tracked" on a new chat.** The guard warns about a lost task only on an edit (not on the first read or
  the workflow Skill), and a chat's banner goes as soon as that chat is bound to a task.
- **Replaces the development-only "Review with Claude".** Its environment variable, its buttons, the
  `/api/usage/review*` routes and the `usage-review` event are gone; the old reports under `~/.shipline/usage/reviews/` are
  deleted when the server starts.
- **Auto mode.** A switch on the Live review list, **On demand** (default) or **Auto**. With Auto on, a review runs by itself
  (Haiku, read-only) when a task's step ends, when a task finishes or is abandoned, and when a chat turn ends with an error,
  and keeps a verdict. Checkpoints that arrive while a review is busy are merged into one run. A daily cap (default $2,
  API-equivalent) stops Auto runs for the rest of the day. The list shows **Problem found** or **Auto: OK** per row, and the
  sidebar's Live review item (the phone's Review tab) has a dot while a problem is unseen. New `GET` and `PUT
  /api/live-review/settings` and the SSE event `live-review-auto`. No catch-up for checkpoints missed while `sl ui` was
  stopped or Auto was off.

### PR follow-up

- **`stage.mjs pr-feedback [--all]`.** Finds the PR of the task's branch with `gh`, records it in the task, and prints only
  what is new since its last run: unresolved review threads and comments from people and bots (a bot is an author of type
  `Bot` or a login ending in `[bot]`), reviews that request changes, failing checks with the last 60 lines of their logs,
  and the merge state. What it printed is recorded as seen; `--all` prints everything still open, at most 30 items per run.
  Running checks are "pending", not failing, and your own comments aren't new feedback. With `gh` missing or signed out it
  exits 1 and suggests `gh auth login`.
- **The UI watches the PR.** Every 2 minutes, for each open task at the follow-up step whose branch has a PR, `shipline ui`
  reads it with `gh` (read-only; it never marks anything seen). New feedback shows as a notice in the task's chat ("PR #12:
  3 new comments, 1 failing check, conflicts with main") with **Address them**, the sidebar's waiting dot, a desktop
  notification (a new "PR feedback" toggle) and a block in the task panel. **Address them** sends "Address the new PR
  feedback" to the chat, queued while Claude works. It backs off to 10 minutes after 3 failures in a row and shows "PR checks
  paused: gh not signed in" when `gh` can't be read.
- **Ending.** A merged PR finishes the task from the UI ("PR #12 merged, task finished"); a PR closed without merging shows
  **Finish task** and **Keep open**. In the terminal `pr-feedback` reports the merge and Claude runs `stage.mjs finish`.
- **Two more recorded answers at the follow-up step:** the push mode ("Push fixes to the PR as I make them, or ask you before
  each push?", recorded as `auto` or `ask`) and, in ask mode, "Push these fixes and reply to the comments?" (recorded as
  "Push approved"). The task panel shows both. Nothing is blocked by an answer.
- **The fix loop** in the workflow skill and `rules.md`: fix, `check`, push, reply on each thread; failing CI is fixed from
  the log; a merge conflict is resolved by merging the base branch in (after asking), never by rebasing or force-pushing;
  Claude never resolves threads, approves or merges.

### Setup > Maintenance

- **This machine** shows the installed `gh` version (or "not found"). `GET /api/health` carries it as `machine.gh`.

## [3.0.0] - 2026-11-30

One standard, guided path replaces the nine workflow files. **The hook contract (INTERFACE) is now 3** and the task
manifest is version 2: `upgrade` rewrites the hooks, closes your open 2.x tasks and migrates your rules; restart running
Claude Code sessions afterwards.

### The standard path

- **Every task follows the same nine steps**, each scaled to the size of the task: `understand`, `explore`, `plan`,
  `build`, `test`, `verify`, `review`, `pr` and `followup`. Claude skips a step only with a reason; a small change still
  goes through the path with a one-line plan. The task type (`feat`, `fix`, `chore`, `docs` or `refactor`) is picked by
  Claude: it fills `{type}` in `branch_pattern` and prefixes the commit.
- **`stage.mjs`** has new commands: `start --title … [--ticket KEY] [--type …]`, `step <id>`, `step <id> --skip "<reason>"`,
  `finish`, plus `status`, `resume`, `abandon`, `check` and `explain` as before. `start` and `step` print the step's
  section of `.claude/skills/shipline-workflow/rules.md`, read when the command runs. Going past a pending step is refused
  with a message naming the steps; moving back is allowed. `workflows`, `advance`, `skip`, `side`, `reopen`, `flag`,
  `pr-summary`, `validate` and `draft` are gone, and `abandon` no longer asks a question.
- **Two recorded answers:** at `plan` Claude asks "Approve this plan and start building?" and at `pr` "Ready to commit
  and raise the PR?", word for word. `record-answer.mjs` stores the answer and its time in the task; the task panel shows
  "Plan approved by you" and "Commit approved". Nothing is blocked by an answer. At `verify` Claude always asks whether
  to run the QA agent.
- **Tickets** are fetched with whatever is connected (Atlassian or Linear MCP, `gh`); if nothing can fetch one, Claude
  asks you to paste it. The `tracker` setting is gone.
- **No hook blocks a step order.** `guard.mjs` keeps the guardrails (rails, protected paths), the protection of the
  store's progress files, the non-interactive ask-to-deny and the decision record for `explain`. Stage blocks, the side
  pass and the setup nudge are removed.
- **PR follow-up** (only when you ask): Claude reads the PR's comments and checks with `gh`, and before the first fix asks
  once whether to push fixes as it goes or ask before each push. It never resolves others' threads or merges.

### Plan and wireframes in the repo

- **A task's plan and wireframes are written to `docs/plans/<task>.md` and `docs/plans/<task>.wireframes.html`**, are
  committed with the PR, and the PR description links them. `brief.md`, `verification.md` and the session state stay in
  `~/.shipline`. The new `plans_dir` key in `config.yml` picks the folder; `plans_dir: false` keeps them in the task
  folder as before. `stage.mjs start` records the paths in the manifest (`task.docs`) and prints them; a name that
  already exists in the checkout gets `-2`, `-3`, ... and nothing is overwritten. Tasks started earlier keep reading
  `plan.md` from the task folder.
- **The task's own plan and wireframes are always in scope:** `stage.mjs check` never lists them as outside the plan.
  They count in the commit fingerprint like any file.
- **Setup** has a Plans folder field and a "Keep plans out of the repo" switch; an invalid folder (absolute, `..`,
  `.git/`, `.shipline/`, `.ssh/`, `.aws/`) is an inline error, and the hooks fall back to `docs/plans`.
- **The task panel and the review panel** open the repo copy; the plan auto-opens from it at the approval question.

### Install, upgrade and the UI

- **`init` asks nothing.** It detects the commands, installs the defaults and installs `wireframe-proposer` only when a UI
  is detected. `--terminal` and the browser wizard are removed; `--yes` is accepted and does nothing; `--dry-run` still
  previews. The UI's install screen is one summary (detected commands and the file list) with an Install button.
- **Installed footprint is smaller:** no `.shipline/workflows/`, no `.shipline/rules/`, no `.shipline/bin/shipped/`, no
  `ci-check.mjs` or `workflow-check.mjs`, no `researcher` agent, no `shipline-workflow-designer` skill, no
  `.github/workflows/shipline.yml`. The per-step rules are one file, `.claude/skills/shipline-workflow/rules.md`.
- **`config.yml`** drops `tracker`, `confirmations`, `fail_first`, `ci`, `setup` and `non_interactive`; `commands`, `rails`,
  `rails_commands`, `protected_paths`, `scope_check`, `branch_pattern`, `stale_task_days` and `skills` stay.
- **The task panel** shows the nine steps (done, current, pending, skipped with the reason), the two recorded answers, the
  documents (`brief.md`, `plan.md`, `verification.md`) and the check results. Chat rows and the overview show the task type.
  Setup keeps commands, guardrails, agents and skills, phone access and appearance; the Workflows area, the stage and
  workflow editors, drafts, the CI check, the per-stage rules editor and the tracker notice are removed.
- **The CI check is removed** (the `ci-check.mjs` script, its GitHub workflow template and the Setup CI page).
- **No runtime dependencies:** `@inquirer/prompts` is dropped, since `init` no longer asks anything.

### The chat redesign and the Jira ticket picker

- **A calm, document-like chat.** Claude's text flows unboxed in a centered column and your messages are bubbles.
  Consecutive tool calls become one quiet activity line ("Ran 3 commands, edited 2 files") that expands to the calls; a
  group with a blocked or denied call starts open. A finished turn ends with "Worked for 32s" (click it to open every
  group of the turn), a shimmering working line shows what Claude is doing, notices are quiet inline lines (errors stay
  red), and a thin minimap rail of your messages jumps around long chats.
- **One floating composer** with **+** (attach), the mode chip, the model and effort chip, the context ring and one round
  Send/Stop button. Permission and question prompts are a card attached to its top edge.
- **A slim top bar** with the ticket chip (links to Jira), the step chip ("Plan · 3/9"), the branch, the pull request
  (`GET /api/pr`, from `gh`), an "Open in editor" button (VS Code, Cursor, Windsurf or VS Code Insiders, chosen in Setup,
  Appearance), the … menu and the toggles. `GET /api/tasks` gains `branch`, `diffStat` and, per task, `key` and `diffStat`.
- **A floating task card** with Task, Changes (`<branch> · +N −M` from the task's base commit) and Documents tabs; below
  1200 px it overlays the chat, and on a phone it is a full-screen sheet.
- **Pick a Jira ticket on New chat.** With a Jira MCP server connected in Claude Code, New chat lists your open tickets
  (search, Refresh, two-column tiles) above the message box; picking one fills it with `Work on PROJ-12: <title>`. Each
  fetch is one internal Haiku `claude -p` run limited to Jira's read and search tools (the one documented exception to
  "the UI never passes `--allowedTools`", never used for chats), cached for 15 minutes in
  `~/.shipline/jira-tickets.json`. Shipline stores no Jira credential.
- **`jira_project`** (optional, in `config.yml`, shipped commented out) limits the list to one Jira project; Setup edits
  it. The hooks ignore it.

### Parallel chats in worktrees, the review panel, polished options and accessibility

- **Several chats in one project at once.** The first chat uses the checkout; a chat started while another is active gets
  its own git worktree, made for it: `git worktree add -b chat/<6 hex> <repo>.worktrees/chat-<6 hex> origin/<default>`
  (the local default branch with no remote; a 10 s best-effort `git fetch` first). Untracked `.env`, `.env.local` and
  `.env.*` files are copied (mode 0600), nothing else. It needs `.shipline/config.yml` committed on the branch it starts
  from (otherwise `409 worktree-no-shipline`: "Commit Shipline to main first so worktree chats get its hooks"); a bare
  repo or no git keeps today's `409 chat-active`. One line is put in front of the first message naming the worktree and
  branch (the UI never passes `--append-system-prompt`). A failure removes the half-made worktree (`500 worktree-failed`).
- **Each worktree is its own project** in `projects.json` (`worktreeOf`, `chatWorktree`), with its own chat lock
  (`lock-<id>.json` in the shared store; the checkout keeps `lock.json`), repo context, watchers and events. Chats are
  listed under their main project with the branch and a **worktree** badge; worktree projects are hidden from the
  pickers, All projects and the project cards. `GET /api/projects` gains `worktreeOf`, `GET /api/chats` gains
  `mainRepoId`, `worktree` and `worktreeRemoved`, `POST /api/chats` answers `{ id, repoId }`, `GET /api/chats/new-info`
  is new, and `POST /api/chats/:id/stop` takes `{ removeWorktree, force }`.
- **A new chat also gets a worktree when the checkout has uncommitted work** (tracked changes or untracked files; an
  untracked `.env` alone doesn't count), so it never starts on top of another task's changes. **Resume** on an
  unfinished task keeps the chat in the checkout (`POST /api/chats` takes `inCheckout: true`). When no worktree can be
  made, the chat starts in the checkout as before. `GET /api/chats/new-info` gains `checkoutDirty`.
- **A UI chat is not bound to the branch's open task on its own.** The session-start hook skips its auto-bind when
  `SHIPLINE_UI_CHAT=1` (set for every UI chat) and lists the task to offer instead; the chat gets a task when it runs
  `stage.mjs start` or `resume`. The chat's card shows only its current task.
- **Toasts in the app's colours** (card surface, border and a coloured stripe per kind; no more bright rich colours),
  bottom right and lifted clear of the composer and the review panel's approval bar. The notifications banner is now
  one of them; **Turn on** always closes it and says what happened, including when the browser didn't ask.
- **Ending a worktree chat** asks "Also remove its worktree?", ticked only when nothing is uncommitted and the branch is
  merged into the default branch or pushed (or has no changes). Removal is `git worktree remove`, then
  `git branch -d chat/<id>` only when no other worktree has it checked out (never `-D`; the task branch is never
  deleted), then the registry entry and the empty `.worktrees` folder. **Health** lists the worktrees (branch, path, disk
  use, chat state, safe or not) with **Remove** (`GET /api/worktrees`, `DELETE /api/worktrees/:repoId`); a folder
  deleted by hand is pruned from git and the registry.
- **A review panel** replaces the modal file viewer, diff dialogs and image dialog. The task card grows into a wide,
  full-height panel (drag handle 35 to 75%, kept per browser; full width; Back; Close; Esc collapses) showing task
  documents (Markdown, `wireframes.html` in a sandboxed iframe), a changed file's diff (unified or split, with `j` and `k`
  to step through the changes), any file in the repo, changed or not, read-only up to 2 MB, never `.env` and other secrets, `.git/` or `.shipline/`
  (with a File / Diff switch), and images (fit or 100%). File
  paths in Claude's text and Edit, Write and Read rows open there. `GET /api/file` takes `?raw=1` for HTML and images
  (under `Content-Security-Policy: sandbox`; scripts allowed for HTML only).
- **It opens by itself** for the plan question (on `plan.md`), "Ready to commit and raise the PR?" (on the diff) and a
  written `verification.md` or `wireframes.html`, without moving focus, with a polite announcement, and not again for
  something you closed. Prompts carry `fixed: 'plan' | 'commit'`, set by the server from the repo's own `FIXED_QUESTIONS`.
  An **approval bar** at the panel's foot answers the same pending prompt as the composer card. Selecting text offers
  **Ask Claude about this** (a quote in the composer; nothing is sent). A phone gets a full-screen sheet.
- **Compact choice rows** for permission prompts (a radio group: arrows move, Enter or 1 to 4 chooses, the rule in mono,
  Esc acts only on the Deny row) and questions (Recommended mark, option preview, real checkboxes with Submit, an inline
  Other field). Setup fields share one layout (label, control, one line of help, an inline linked error), sections are
  cards, and a sticky bar at the bottom shows "N unsaved changes · Discard · Save".
- **WCAG 2.1 AA.** A skip link and landmarks, a 3:1 focus ring in every palette and theme, named icon buttons, linked
  field errors, live regions for finished replies, the working line (throttled), a waiting prompt and the auto-opened
  panel, inert page content behind modals, reduced-motion support, and `pnpm a11y` (axe-core over every page and state in
  headless Chromium, light and dark, mocha and graphite; `playwright-core` and `axe-core` are root devDependencies and
  CI runs it). See `docs/accessibility.md`.

### The task panel, the Preview tab and the PR link

- **One compact task panel.** A single header row (Task, Changes, Documents and Preview tabs with a sliding underline,
  an expand button and Close) in the compact card, the expanded panel and the phone sheet; no title, ticket, branch or
  diff counts repeated from the chat header. A slim Back row shows only while a document, file or diff is open. The Task
  tab opens on the two approvals, then the steps on one continuous rail with a tinted block for the current step; Commit &
  PR and PR follow-up show **PR #n · Open** with its state. At 720 px or wider the expanded panel puts the steps on the
  left and the current step's document on the right. The Documents tab has a row per document (step chip, updated time,
  repo path), documents use a compact type scale and task lists show a tick or an empty box. The current step's dot beats
  while Claude works and pulses amber while it waits; the panel, tabs, documents and approval bar move in 120 to 200 ms,
  and all of it is off with reduced motion.
- **Preview tab and `commands.dev`.** New `commands.dev` in `config.yml` (Setup, Commands, Dev server; `init` fills it from
  `package.json`; `check` never runs it). Start runs it per chat in its checkout or worktree with a free `PORT`, finds the
  printed localhost URL, keeps the last 500 lines in memory and offers Open and an optional embedded preview (not when the
  app sends `X-Frame-Options` or a `frame-ancestors` other than `*`; Shipline never proxies the app). Stop, ending the
  chat, removing its worktree and shutting down the UI all stop it. New `GET`, `POST` and `DELETE /api/chats/:id/dev`, and
  SSE `chat` events `dev` and `dev-log`. `stage.mjs` prints the dev URL at Verify while one runs, and `rules.md` tells
  Claude to use it.
- **The PR link appears at once.** When a Bash call running `gh pr create` finishes in the chat, the UI asks for the PR
  right away; `GET /api/pr` takes `?fresh=1` to skip its 2-minute cache.

### Upgrading from 2.x

`npx @forgeyard/shipline@latest upgrade` (preview first with `--dry-run`; running it twice is a no-op):

- removes `.shipline/workflows/` (an edited workflow is named in the preview: its content can be moved into `rules.md` by
  hand), `.shipline/bin/shipped/`, `ci-check.mjs` and `workflow-check.mjs`, and the designer skill and the researcher
  agent when you did not edit them;
- removes `.github/workflows/shipline.yml` only when it is unedited; an edited copy is kept, with a note that it no
  longer does anything and can be deleted;
- carries the `.shipline/rules/*.md` files you edited into the matching step section of `rules.md`, under "From your old
  rules (review)" (unedited ones are dropped; a rules file with no matching step goes under "Other old rules (review)"),
  then removes `.shipline/rules/`;
- removes the dropped `config.yml` keys, printing each one, and keeps the rest byte for byte;
- closes your open 2.x tasks ("Closed by the 3.0 upgrade"). They are listed as abandoned, `resume` refuses them with
  "This task was started on a workflow from Shipline 2.x; start a new task.", and the UI shows their old stages as plain
  text.
- A repo on a pre-1.0 Shipline is refused as before. `uninstall` also removes the 2.x leftovers.

## [2.2.0] - 2026-11-20

Fixes to enforcement: a bugfix can get past Reproduce, Verify no longer loops on checks that write files, a crashing
hook says so, and `upgrade` keeps `.shipline/bin/` at one version. **The hook contract (INTERFACE) is now 2**:
`upgrade` rewrites the hook entries in `.claude/settings.json`; restart running Claude Code sessions afterwards.

### Store, CLI and docs

- **Collision-proof task store keys, shared by worktrees (INTERFACE 2).** The store folder is now
  `<last 80 characters of the encoded main checkout path>-<10 hex of its sha256>`, so `~/c/my-app` and `~/c/my/app`
  no longer collide and very long paths work. Every `git worktree` of a repo resolves to the main checkout's store, so
  tasks are shared; config and workflows still come from each worktree's own `.shipline/`. Existing stores move
  lazily and never lose data: a checkout's old folder is renamed to the new key, or merged task by task when the
  shared store already exists (the old folder is kept as `<old>.migrated-<date>`). A checkout whose hooks are still
  interface 1 keeps its old per-checkout store until it is upgraded.
- **`shipline prune`** removes the stores of repos that are gone (and migration backups older than 30 days); a store
  that a worktree you still have uses is kept.
- **`shipline relink --from <old path>`** gives a moved repo the task data of its old path.
- **`init` in a subfolder of a git repo** says so and asks before installing there; command detection takes the
  package manager from the git root's lockfile when the folder has none.
- **`upgrade` handles edited files one by one**: keep yours, replace, write `<file>.shipline-new`, or show the diff.
  `--yes` and `upgrade --all` write the `.shipline-new` side files; `uninstall` removes them.
- **Help:** `shipline help` and `--help` print every command's help; `help <command>` prints one. Running `init` where
  Shipline is already set up says so and how to update.
- **Publish safety:** the release workflow requires the tag commit to be on `main` with a passing `ci` check on its
  merged PR, and publishes one tag at a time.
- **Docs:** `--yes` installs the four default workflows, the `ci:` config block is documented, CONTRIBUTING describes
  the PR-only `ci` check, and upgrade is shown as `npx @forgeyard/shipline@latest upgrade`.

### Fixed

- **Verify could trust a stale check run after a same-size edit.** The code fingerprint copies git's index to reuse its
  stat cache, but the copy got a fresh mtime, so git trusted "racily clean" entries and missed a same-size edit made
  in the same second as the last index write. The copy now keeps the index's mtime.
- **Bugfix couldn't get past Reproduce with `fail_first: proof`.** The Root cause stage blocked every edit, including
  the failing test Reproduce asks for. At Reproduce of a workflow `fail_first` applies to, test files are now allowed
  through the stage blocks (file tools and Bash).
- **Verify looped forever when a check command wrote files git doesn't ignore** (coverage reports, `tsbuildinfo`,
  `eslint --fix`). `check` (and `check --expect-fail`) now records the code as it is after the commands ran and lists
  the files they changed.
- **A crashing hook silently turned enforcement off.** Hooks now run through `.shipline/bin/run-hook.mjs`: a crash
  (for example a syntax error in `lib.mjs`) still lets the call through, but prints "Shipline <hook> hook crashed" on
  every affected call. The node-missing warning now shows on every hook event, not only at session start.
- **`upgrade` could leave `.shipline/bin/` at mixed versions.** If any script there was edited, `upgrade` now refuses
  before writing anything (exit 1) unless `--force`. It also warns when edited hook entries in `settings.json` still
  run the scripts directly.
- **Plan and Root cause blocks could be bypassed through Bash.** `cat > src/a.js`, `sed -i`, `tee`, `mv`, `cp` and `rm`
  on repo files are now checked against stage `tools:` blocks like a Write. Indirect writes (interpreters, build
  tools) are still not detected.

### Added (task lifecycle and dev-loop, part D)

- **`/clear`, a new session or a second terminal keeps enforcement.** SessionStart binds a session that has no task to
  the single open task on the current branch (not on a detached HEAD; several matches are listed and asked about). If
  another Claude session worked on the task in the last 10 minutes, both are told.
- **`stage.mjs abandon [--reason "..."]`** (the developer confirms). Abandoned tasks leave every list and the UI's
  unfinished counts; `resume` brings one back. A title that matches an existing folder now gets `-2`, `-3`, ... instead
  of failing.
- **`stage.mjs side --files a,b --reason "..."`** (the developer confirms): a 30-minute pass that lets exactly those
  files through the stage blocks. Rails and protected paths still apply. `side done` ends it.
- **`stage.mjs explain`** prints the last denial or question of the session, the rule behind it and the way past it.
- **`stage.mjs status --all`** lists every task in the store with its age; session start shows task ages and collapses
  tasks idle longer than `stale_task_days` (default 14) into one count.
- **Headless runs:** with `SHIPLINE_NONINTERACTIVE=1`, `non_interactive: deny` (the default) makes every command that
  needs an answer fail with an explanation; `checks_pass` lets `advance` pass a `confirm_to_advance` stage when the
  latest check passed on the current code (recorded as `approved_by: non_interactive`, noted in the PR summary).
  Skip, accept, scope, abandon and side are never auto-approved, and guardrail asks become denies.
- Setup: `non_interactive` and `stale_task_days` in the config form; the task panel shows abandoned tasks and another
  active session.

### Changed (part D)

- When a task's last stage finishes, the session stops tracking it.
- Credentials rail: names ending in `.example`, `.sample`, `.template` or `.dist` are never credentials; commands that
  load a credential file into the environment (`source .env`, `--env-file .env`, `dotenv -e`, `export $(cat .env)`) and
  reads of `.env.<name>` files other than local/prod ask instead of deny; `printenv NAME` and `env | grep NAME` are
  allowed for non-secret names; Grep asks only when its glob names a credential file.
- The Verify scope check diffs from the merge-base with the default branch (so a rebased branch shows only its own
  files), and a newly added test file is not "sensitive".
- One list of commit-creating git commands (`commit`, `merge --commit`, `cherry-pick`, `revert`, `am`); finishing a
  conflicted merge, rebase or cherry-pick is allowed.
- Worktrees: the repo root is the git toplevel of the call's cwd, and `.claude/worktrees/**` is not agent config. A
  worktree has its own task store until the store is shared.
- Small change no longer suggests the builder and qa-bug-hunter agents.

### Changed

- **INTERFACE 2** (hook entries run `run-hook.mjs`; Bash writes count against stage blocks).
- The qa-bug-hunter agent runs `stage.mjs check` instead of the test, lint and build commands itself, so Verify no
  longer runs the suite twice.
- Node wording corrected: the hooks need Node 18+; the `shipline` CLI and UI need Node 22+. The dead "Node below 20"
  branch of the init wizard was removed.
- Docs: Glob isn't gated (it lists names, never contents).

## [2.1.0] - 2026-11-17

A new guardrail against slopsquatted packages, an optional fail-first test requirement for bugfixes, and a redesigned
Setup with selectable colour palettes. The hook contract (INTERFACE) is unchanged; `upgrade` refreshes the vendored
scripts and the `/shipline-setup` skill.

### Added

- **`install_packages` rail (default `ask`).** Claude Code's permission prompt now shows, naming the packages, before a
  command that adds a named package (`npm install lodash`, `pip install x`, `uv add`, `cargo add`, `go get`, ...), runs
  a package that isn't a dependency (`npx some-tool`, `pnpm dlx`, `uvx`, `pipx run`) or installs globally (`npm i -g`,
  `pipx`, `brew`, `apt`, ...). `npx vitest` in a repo that has vitest, and lockfile restores such as `npm install`,
  `npm ci` and `pip install -r requirements.txt`, never prompt. Nothing is looked up on a registry. Add your own with
  `rails_commands.install_packages`. **Existing repos get the rail at `ask` after upgrading, with no config edit**; set
  `rails.install_packages: off` to turn it off.
- **`fail_first` (off by default).** A per-repo setting that asks a bugfix to show a test that fails before the fix:
  `note` (Claude is told to write a failing test first), `section` (Reproduce needs a `## Failing test` section) or
  `proof` (`stage.mjs check --expect-fail [test file or name]` must record a failing test run before Reproduce can
  finish; it runs only `commands.test`, and unsafe extra arguments are refused). Verify and `pr-summary` then show
  "failed before, passed after"; the CI check shows it for information only. Skipping Reproduce with a reason still
  works. The built-in note is printed by `stage.mjs`, so shipped rules files are unchanged.
- **Setup, Guardrails, and the install stepper** have the new rail, the extra install commands and a Fail-first tests
  block (a level and the workflows it applies to; workflows with no Reproduce stage are marked). The terminal `init` asks
  "Fail-first tests for bugfixes?" after the Guardrails step (`init --yes` uses off). `/shipline-setup` covers both.
- **Setup is a task hub.** It opens on summary cards (Workflows, Guardrails, Agents & skills, CI check, Phone access,
  Project config, Appearance), each opening a focused page with its own address (`#/setup/<repoId>/workflows/<id>/...`),
  so back, forward and reload keep your place. A workflow is a short list of stages (drag, up/down, delete, Edit); a
  stage is edited on its own page in five steps (Basics, Enforcement, Blocks, Required sections, Rules). The install
  wizard reuses the same stage page. Unsaved edits are kept while moving between Setup pages, with one sticky bar to
  discard or review and save.
- **Selectable palettes.** Classic (the previous indigo), Graphite, Ink, Sage and Mocha (the new default), each in
  light and dark: quiet neutral surfaces with one muted accent. Pick one on the Appearance card (with light, dark or system). The
  choice is per machine (`$SHIPLINE_HOME/ui-preferences.json`, `GET` and `POST /api/preferences`) and applies live to
  every open window and paired phone.

### Changed

- The vendored `lib.mjs`, `guard.mjs`, `stage.mjs`, `ci-check.mjs` and the `shipline-setup` skill have new hashes;
  `upgrade` replaces them where you haven't edited them. `config.yml` is yours and isn't rewritten: a config without the
  new keys uses `install_packages: ask` and `fail_first` off.

## [2.0.0] - 2026-11-16

One UI server for every repo on the machine, and a way to design your own workflows by describing them. The hook
contract (INTERFACE) is unchanged; `upgrade` adds the new skill and scripts (see Added).

### Changed (breaking)

- **`shipline ui` is one server per machine.** Running it in a second repo, or a worktree, opens that repo in the
  server that is already running and exits, instead of starting another server on another port. The running server is
  found through `~/.shipline/server.json`; it lives as long as the terminal that started it. `--port` and a different
  Shipline version don't start a second server (you get a note and the folder is handed over), and `--remote` on a later
  run turns on phone access in the running one.
- **The UI's API paths moved.** Per-repo routes are now `/api/repos/<repoId>/...` (for example
  `/api/repos/<repoId>/chats`); `/api/remote`, `/api/events` and `/pair` are unchanged. Every SSE event a repo sends
  carries a `repoId`. Browser addresses are `#/chat/<chatId>`, `#/new`, `#/all`,
  `#/setup/<repoId>` and `#/health`; the old `#chat`, `#setup` and `#/r/<repoId>/...` redirect.
- **A repo set up before 1.0, or with a newer Shipline, is no longer served in read-only mode.** It is listed with a
  card (uninstall then `init`, or restart with the version it names) and its routes answer 409; other repos keep
  working.
- **One phone URL, one pairing, every repo.** Phone access is one `tailscale serve` mapping for the whole server. A
  paired phone reaches every registered repo.
- **The logs.** Server events (start, handoff, registry changes, phone access on or off, shutdown) go to
  `~/.shipline/ui.log`; each repo keeps its own `ui.log` in its task store.

### Added

- **`/shipline-workflow-designer`**, a skill that creates or changes a workflow from a plain-words description of your
  process: it reads the repo, interviews you, drafts the stages, gates and a rules file for each new stage, and
  validates them. In Setup, **Describe a workflow** and **Change with Claude** (on each workflow) start it in a chat and
  it leaves a draft; a **Draft ready** banner (and a notice in the chat) opens it in the usual diff dialog, where you
  Save or Discard. If the workflow changed since the draft, Save asks you to Overwrite. In a terminal it writes the
  files after you approve a summary. It only uses today's stage fields and agents already in the repo, and never changes
  `config.yml`. Repos installed earlier show "Upgrade this repo to use Describe a workflow" until `upgrade` runs.
- **New `stage.mjs` commands:** `validate <path>` (checks a workflow folder, a `.yml` file or `.shipline`), `draft --tmp`,
  `draft <id> --from <folder>` and `workflows --shipped`. The workflow validator moved into the vendored
  `.shipline/bin/workflow-check.mjs`, shared with the Setup screen. `upgrade` adds it and `.shipline/bin/shipped/*.yml`
  (read-only copies of the shipped workflows).
- **Five more shipped workflows:** Spike / Research, Refactor, Docs (source edits blocked while docs edits stay
  allowed), Dependency bump and Release, with rules files for their new stages. They are offered but not ticked in the
  install wizard and `init` (`init --yes` still installs the four defaults), and listed under **Setup → Add shipped
  workflow**.
- **A machine-wide project list**, `~/.shipline/projects.json`. `init`, `ui` and `upgrade` add a repo, `uninstall`
  removes it, and the first run fills it from the repos that already have task data. A write failure is a warning,
  never a failed command.
- **Chat-first navigation.** One flat chat list across every project (newest first, each row with its project, workflow,
  stage dots and a waiting dot), under items that are always shown: New chat, All projects (with the number of chats
  waiting for you), Setup and Health. The phone's tab bar has the same items. There is no project switcher: New chat and
  Setup have a project dropdown, and a chat's header names its project. Remove from list forgets a project without
  touching its folder or task data; a repo whose folder is gone shows "Folder not found".
- **All projects** (`#/all`, and the **All** tab on a phone): what needs you, one card per project (worktrees grouped
  under their repo, with a health dot, New chat here, Setup and Remove from list), unfinished tasks per project and a
  health summary. It never opens a repo, so it stays fast with many.
- **Health** (`#/health`) replaces the Status row and the Diagnostics sheet: the machine (server and CLI versions,
  Claude, Node, port, phone access, server log) and one row per project (state, setup, config error, chat lock,
  warnings, expandable diagnostics).
- **`upgrade --all`** upgrades every registered repo (each with its own preview and confirmation, or `--yes` /
  `--dry-run` / `--force`), reports a failure and goes on, prints a summary, and exits 1 if any repo failed. It can't be
  combined with `--dir`.
- **The setup wizard inside the running server.** `shipline ui` in a folder without Shipline opens the wizard in the
  server that is running; the folder is listed as "Not set up" until you press Install.

## [1.3.0] - 2026-11-13

Better coverage of stacks beyond Node, and a full setup stepper in the browser. The hook contract (INTERFACE) is
unchanged.

### Added

- **Two ways to set up from the browser.** `shipline ui` in a repo without Shipline now starts with a choice:
  **Set up with Claude** installs the defaults and opens a chat with `/shipline-setup` already sent (it needs Claude
  Code installed and signed in); **Set up here** is a seven-step stepper: workflows, stages and rules (the Setup
  page's stage editor: add, remove and reorder stages, enforcement, confirmation, agent and rules text), agents and
  skills, project settings, every guardrail, and the CI check. Nothing is written until Install, and a problem the
  server finds is listed on Review under the step that fixes it, with a **Go to step** button. `init --terminal` and
  `init --yes` are unchanged.
- **Mark setup as done.** The Setup page's default-rules banner now has this button next to **Run setup with
  Claude**, for a team that tailored everything by hand. It writes `setup: done` into `config.yml`, keeping its
  comments.
- **A working indicator in chats.** While Claude works, the last row of the messages shows an animated mark, what it
  is doing (running a command, editing a file, writing), and how long the turn has run. It survives a reload and
  shows on a second device.
- **Esc interrupts the current turn.** On desktop, Esc stops the turn without ending the chat, and any waiting
  prompts are denied; you can type the next message straight away. **Stop** still ends the chat.
- **Questions and approvals dock above the message box on desktop**, as they already did on a phone, instead of
  sitting in the scrolled history. An answered question stays in the history as one line.

### Changed

- **Deploy, migrate and release rails know more tools.** Commands run through `uv run`, `poetry run`, `pipenv run`,
  `hatch run`, `pdm run`, `rye run`, `npm exec`, `yarn exec` and `bun x` are now matched on the tool behind them
  (`uv run alembic upgrade head` asks first, as `alembic upgrade head` already did). New migrate tools: Laravel
  `artisan migrate`, Ecto, EF Core `dotnet ef database update`, sqlx, diesel, `supabase db push`, Liquibase, Atlas
  and dbmate. New deploy tools: wrangler, firebase, Elastic Beanstalk, SAM, Kamal, Railway, Capistrano and `az`.
  New release tools: `uv`, `poetry`, `hatch`, `pdm`, `flit` and `bun publish`, `gem push`, `mvn deploy`, Gradle
  `publish` tasks and `dotnet nuget push`.
- **More lockfiles are protected by default:** `bun.lock`, `bun.lockb`, `uv.lock`, `Pipfile.lock`, `Gemfile.lock`
  and `composer.lock` join the shipped `protected_paths`. `config.yml` is yours, so an existing repo keeps its list:
  add them in **Setup > Guardrails** or by hand.
- **The Verify scope check knows more test and lint files:** RSpec, Minitest, ExUnit, JUnit/Kotlin, xUnit, PHPUnit
  and XCTest tests, and pylint, mypy, pyright, rustfmt, clippy, SwiftLint, PHP_CodeSniffer, PHPStan, Checkstyle,
  detekt, Credo and clang-format/clang-tidy configs.
- **"Does this repo have a UI?" is detected better.** Rails, Laravel, Phoenix, ASP.NET, Twig, Jinja and Astro
  templates, iOS storyboards and Flutter apps count. HTML in generated folders (`target`, `coverage`, `htmlcov`,
  `.venv`, `.next`, `out`, `_build` and the like) no longer does, so a Rust or Python repo that built its docs or a
  coverage report isn't given the Wireframes stage.

### Fixed

- **The "default rules" banner no longer stays after an in-app setup.** Finishing the stepper writes `setup: done`
  (so the Setup page banner and the Claude Code session-start reminder stop), as `/shipline-setup` does.

## [1.2.0] - 2026-11-12

Use the Shipline UI from your phone over your own Tailscale network. The hook contract (INTERFACE) is unchanged.

### Added

- **Phone access.** `shipline ui --remote`, or the new **Setup > Phone access** switch, serves the running UI at
  your machine's `*.ts.net` address through `tailscale serve` (installed repos only). Shipline adds the mapping and
  removes it on exit; a mapping left by a crash is cleaned at the next start.
- **Pairing by QR code.** The link is single use and expires after 5 minutes. The phone names itself, and a paired
  phone can use every page and action the laptop can. Paired devices are global (`~/.shipline/devices.json`), never
  expire and are listed in the panel with Revoke, which cuts a device off at once.
- **Same-Tailscale-user check, and an audit log.** Remote requests must carry the Tailscale identity of the user
  signed in on the computer. Device actions are written to `ui.log` without request bodies.
- The permission relay stays laptop-only.
- **Phone layout.** Below 768 px the UI becomes a phone layout: a bottom tab bar (Chats, New, Setup) with a count of
  chats waiting for an answer, a full-screen chat list with waiting chats first, a compact chat header with the stage,
  and a one-line message box with the model, effort and mode controls behind a + button. A gate question or tool
  approval waits in a bar above the message box, answered with one tap (long questions and full commands or diffs open
  in a bottom sheet). Code blocks and diffs scroll sideways with a Wrap toggle, the message box follows the on-screen
  keyboard, and Setup gets a scrolling section strip and a sticky save bar. The desktop layout is unchanged.
- **Add to home screen.** A web app manifest and an "S" app icon let the phone install the UI as a full-screen app.
- **Short pairing code.** "Pair a phone" also shows an 8-character code (`XXXX-XXXX`) for the phone's new "Enter
  pairing code" form, for a home-screen app that does not share Safari's pairing. The link and the code are one pairing
  (using either uses up both); 5 wrong codes in a row cancel the open pairings.

### Changed

- **Node 22 or newer.** `engines.node` is now `>=22` (was `>=18`), since Node 18 and 20 are end of life. CI tests
  Node 22, 24 and 26. The hook scripts installed in a repo are unchanged and still run on Node 18.

## [1.1.0] - 2026-11-09

Setup is the same everywhere and ends with a clear next step. The hook contract (INTERFACE) is unchanged.

### Added

- **`init` opens the setup wizard in the browser by default** (a terminal, Node 20+). `init --terminal` asks the
  questions in the terminal instead. On Node 18-19 `init` says the wizard needs Node 20+ and asks in the terminal.
  `--yes` and `--dry-run` behave as before.
- **Guardrails and branch pattern at setup.** The wizard and the terminal questions ask for confirmations (Standard or
  Light, new in the terminal), a guardrails switch (off writes every rail as `off` and no protected paths) and the
  branch pattern. The install selection gains optional `guardrails` and `branchPattern` fields.
- **A terminal review before writing.** `init --terminal` prints the settings and the file list, then asks
  `Install these files? (Y/n)`. No writes nothing and exits 1.
- **A numbered next-steps checklist** after install, in the terminal and on the wizard's new "You're set up"
  screen (copy buttons, and an Open Shipline button).
- **An npm README** for the package page.
- **`/shipline-setup` covers guardrails** (rails, `protected_paths`, `rails_commands`, `scope_check`) and describes
  stage blocks with named `actions`.

### Changed

- The terminal questions are grouped into seven numbered steps. A command is left empty by typing `none`.

## [1.0.0] - 2026-11-06

First public release. Shipline installs a Claude Code workflow into a repository with
`npx @forgeyard/shipline init`: stages, rules, enforcement hooks, and task artifacts kept outside the repo.

### Added

- **Workflows.** Feature, Bugfix, Hotfix and Small change, each a list of stages (ticket, feasibility, questions,
  plan, wireframes, implement, verify, pr) defined in `.shipline/workflows/*.yml`, with per-stage rules in
  `.shipline/rules/*.md` and settings in `.shipline/config.yml`.
- **Stage tracking.** `stage.mjs` records progress in a manifest in `~/.shipline`, so task data never lands in the
  repo. Tasks can be resumed in a new session.
- **Confirmations.** Stages marked `confirm_to_advance` need the developer's own answer to a fixed question,
  recorded by a hook. The `light` preset asks only at checkpoint stages.
- **Verify checks.** `stage.mjs check` runs the configured test, lint and build commands, ties the result to the
  code it ran on, and records the scope of the change (test, lint and CI files edited, files outside the plan).
- **Guardrails.** Always-on rails (force-push and push to the default branch, piping a download into a shell,
  printing or reading credentials, deploys, migrations, edits to agent configuration), `protected_paths`, and named
  actions for stage blocks. Each rail is `deny`, `ask` or `off`. The guard covers Edit, Write, Bash, Read and Grep.
- **Pull-request check.** An optional GitHub workflow that fails a PR without a Shipline summary or with an
  unfinished block stage. It runs the base branch's checker and config, so a PR can't relax its own check.
  `stage.mjs pr-summary` produces the summary.
- **Local UI.** `npx @forgeyard/shipline ui` serves a web UI for installing, editing the setup, and following
  tasks and chats (Node 20 or newer).
- **Trackers.** `tracker: none` (the default), `github` or `jira`. With `none` the ticket stage is skipped.
- **CLI.** `init`, `upgrade`, `uninstall` and `ui`, with strict options, per-command `--help`, `--version`, `-y`
  and `--dir <path>`. `init --dry-run` previews the defaults without a terminal, and warns when the folder isn't a
  git repository or a detected command isn't installed.
- **Example.** `examples/todo-node/`, a small Node project to try Shipline on.

### Notes

- Repos set up with a pre-1.0 Shipline (never published to npm) must run `npx @forgeyard/shipline uninstall --yes`,
  then `init`. Task data in `~/.shipline` is kept.

[1.0.0]: https://github.com/siddharth-Spark18/shipline/releases/tag/v1.0.0
