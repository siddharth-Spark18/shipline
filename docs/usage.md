# Daily use

How a session runs, the standard path, `stage.mjs`, and the browser UI.

[Back to the README](../README.md)

## How a session runs

Open Claude Code in the repo and describe the work. Claude follows the `shipline-workflow` skill. There is one path for
every task, nothing to pick up front, and quick questions don't start a task. The nine steps:

| Step | What happens | Document |
| --- | --- | --- |
| **Understand** | Reads the request. If it names a ticket (a key or a URL) it fetches it with whatever is connected (Atlassian or Linear MCP, `gh`); if nothing can, it asks you to paste it. Checks the acceptance criteria and asks open questions in chat. For a bug, reproduces it. | `brief.md` |
| **Explore** | Reads the relevant code. | none |
| **Plan** | Writes the plan; for a bug it names the root cause; for UI work it adds wireframes. Asks you to approve it, except for a small change. | `docs/plans/<task>.md` (and `<task>.wireframes.html`) in the repo |
| **Build** | Implements, with the builder agent. For a bug in a repo with tests it writes a failing test first. Adds or updates tests. | none |
| **Test** | Runs `stage.mjs check` (your configured test, lint and build commands) and fixes failures. | results kept with the task |
| **Verify** | Checks the result against the acceptance criteria and gives you a step-by-step test plan, then always asks whether to run the QA agent. | `verification.md` |
| **Self-review** | Reviews the diff (the reviewer agent when installed). | none |
| **Commit & PR** | Always asks "Ready to commit and raise the PR?", then commits with a clear message and opens the PR. | none |
| **PR follow-up** | On request: fetches the PR's review comments and CI status with `gh` and addresses them. The task stays open until you say it is merged or done. | none |

Each step scales to the size of the task. **A small change** (a typo, a rename, a config or copy tweak, a one-file fix with
an obvious cause) still goes through the path: Claude states a one-line plan instead of asking for approval and may skip
steps that don't apply (explore, verify), each with a reason. Claude picks the **task type** (`feat`, `fix`, `chore`,
`docs` or `refactor`): it fills `{type}` in `branch_pattern` and prefixes the commit message. It is not a gate.

**What Claude asks you.** Two questions have fixed wording and their answers are recorded in the task and shown in its
panel ("Plan approved by you", "Commit approved"): *Approve this plan and start building?* (Approve / Not yet) and *Ready
to commit and raise the PR?* (Yes, commit and raise the PR / Not yet). Nothing is blocked by an answer; they are how you
stay in charge. Open questions about the task are asked in chat, in Understand. To change any of this behaviour (no
wireframes, no plan approval beyond small changes, another PR template), edit `.claude/skills/shipline-workflow/rules.md`,
which has one `## <Step>` section per step; `stage.mjs` prints a step's section when a task reaches it, so edits take
effect at once, and `/shipline-setup` can tailor the file with you.

**Enforcement.** None for the order of the steps: no hook blocks an edit or a commit because a step isn't done. The
guardrails still apply in every step, with or without a task (see [Guardrails](guardrails.md)). A config.yml that can't be
read doesn't lock you out or turn the guardrails off: the rails use their built-in defaults and every call carries a
warning that says so. Other unexpected hook errors fail open with a visible warning. Hooks run inside Claude; they are not
a server-side gate.

**`stage.mjs`.** Claude records progress with it; you can run it too from the repo root:

```bash
node .shipline/bin/stage.mjs start --title "Add export" [--ticket PROJ-12 | --ticket 123] [--type feat|fix|chore|docs|refactor]
node .shipline/bin/stage.mjs step plan                 # move to a step; the current one becomes done
node .shipline/bin/stage.mjs step verify --skip "covered by the test run"   # skip a step, with a reason
node .shipline/bin/stage.mjs finish                    # the task is complete (steps left over are skipped, "Task finished")
node .shipline/bin/stage.mjs status                    # where am I (--verbose adds the step guidance and full paths)
node .shipline/bin/stage.mjs check                     # run the test, lint and build commands and record the results
node .shipline/bin/stage.mjs resume <task folder>      # pick up an unfinished task
```

`step <id>` refuses to jump past a pending step: the message names the steps in between and shows the `--skip` form.
Moving back to an earlier step is allowed (it becomes current again; later done steps stay done). `understand` always
runs and can't be skipped, and neither can `pr` once you have said yes to the commit question.

**Test and checks that write files.** `check` records the result for the code as it is after the commands ran. If a
command writes files (coverage reports, `tsbuildinfo`, `eslint --fix`), `check` lists them ("the checks changed these
files") so the result isn't reported as stale afterwards; add generated files to `.gitignore` to keep them out of the diff.
A check that rewrites tracked source counts as checked on the rewritten code. `check` also prints a `Scope:` line: the
test, lint and CI files the change edits and the files outside the plan's "Files to touch", so Claude can tell you plainly
what was edited and why.

Outside a Claude Code session (no session id), `status` lists the unfinished tasks on the current branch.

**Staying on a task.** A session with no task that starts on the branch of exactly one open task is bound to it
automatically, so `/clear`, a new session or a second terminal keep the progress without `resume`. (Not on a detached
HEAD; with several matching tasks Claude lists them and asks.) If another Claude session touched the task in the last
10 minutes, you are both told; both keep working, so avoid editing the same files. Session start shows each task's age
and collapses tasks idle longer than `stale_task_days` (default 14) into one line; `stage.mjs status --all` lists
everything, finished and abandoned included. When `finish` runs, the session stops tracking the task (it remembers it as
the last task, so `status` still works for it and says `(task <dir>, finished in this session)`).

**Dropping a task and denials.**

```
node .shipline/bin/stage.mjs abandon [--reason "..."]  # hides the task; `resume` brings it back
node .shipline/bin/stage.mjs explain                   # why was my last call denied, and what do I do
```

A title that matches an existing task folder gets `-2`, `-3`, ... Tasks started on a 2.x workflow were closed by the 3.0
upgrade: they are listed as abandoned and can't be resumed ("start a new task"); the UI shows their old stages as text.

**Headless runs (`claude -p`, CI).** Claude Code gives hooks no headless signal, so set `SHIPLINE_NONINTERACTIVE=1` in
the launcher. Guardrail asks then become denies. The two fixed questions can't be asked in such a run: Claude reports
that and stops before committing (a skill instruction, not a hook).

**Worktrees.** The repo root is the git toplevel of the call's folder, so a Claude Code worktree is its own root.

## The browser UI

```bash
npx @forgeyard/shipline ui [--dir <path>] [--port <n>] [--no-open] [--remote]
```

It starts a server on `127.0.0.1` (a random port unless `--port`) and opens
`http://127.0.0.1:<port>/?t=<token>#/new/<repo id>` (the new-chat screen, preset to the repo you run it in; the install screen for a folder without Shipline). Ctrl+C stops it. The token is
swapped for a cookie on first load, and requests with a foreign `Host` or `Origin` are refused. The UI is optional: the
hooks run with or without it. It runs your own installed `claude` and never sees your Claude
credentials.

**One server for every repo.** There is one UI server per machine. Run `shipline ui` in a second repo (or a
worktree) and it opens that repo in the server that is already running, prints the link, and exits: no second
terminal, port or browser tab per repo.

- The running server is found through `~/.shipline/server.json` (or `$SHIPLINE_HOME`). It lives as long as the terminal
  that started it; stopping it stops every chat it runs.
- `--port <n>` and a different Shipline version don't start a second server: you get a note ("already running on port
  X; stop it to change the port", "<v> is already running; stop it to use <v>") and the folder is handed over anyway.
- `--remote` on a later run turns on phone access in the running server.
- A folder without Shipline opens the install screen in the running server (what was detected and the files it will
  write, with one Install button), listed as "Not set up" until you press Install.
- Repos are listed in `~/.shipline/projects.json`. `init`, `ui` and `upgrade` add a repo, `uninstall` removes it, and
  the first run fills the list from the repos that already have task data. A repo whose folder is gone is greyed out
  as "Folder not found" and can be removed from the list.
- **Chat-first navigation.** The sidebar (the tab bar on a phone) has the same items in every view: **New chat**,
  **All projects** (with the number of chats waiting for you across projects), **Setup** and **Health** (a dot for the
  worst health state), then one flat list of every chat in every project, newest first. Each row shows the title, the
  project (plus the worktree folder when it isn't the main worktree), the task type, step dots and a dot when the chat
  waits for you. There is no project switcher: projects are reached through All projects, the project dropdown on New
  chat and the one on Setup, and the chat header names the chat's project (click it to open that project's Setup).
  **Remove from list** (on a project card) only forgets the project; the folder and its task data stay.
- **All projects** (`#/all`): *Needs you* (chats waiting on a permission prompt or a question, or that
  stopped with an error you haven't opened), one card per project (worktrees grouped under their repo, with branch,
  state, waiting count, unfinished tasks and a health dot, and **New chat here**, **Setup** and **Remove from list**),
  the unfinished tasks per project, and a one-line health summary. It never opens a repo, so it stays fast with many.
- **Health** (`#/health`) replaces the old Status row and Diagnostics sheet. *This machine*: the server and CLI
  versions, Claude (path, signed in, version), Node, port, phone access and the last 50 lines of the server log. *Projects*:
  one row each with its state, a `config.yml` error, who holds the chat lock and the warning
  count; expand a row for that project's diagnostics (redacted, safe to paste into a bug report). The dot is red when
  Claude is missing or signed out, the project needs a reinstall or a newer Shipline, or `config.yml` can't be read;
  amber when the folder is missing or there are warnings; green otherwise.
- A repo set up with a newer Shipline (or before 1.0) shows a card instead of its pages, and only that repo is
  affected: the others keep working. For a newer one, stop the server and run
  `npx @forgeyard/shipline@<version> ui`.
- Chats can run in two repos at once. Inside one repo the first chat uses the checkout and every chat started while
  another is active gets its own git worktree (see **Parallel chats in worktrees** below).

**Worktrees share tasks.** Every `git worktree` of a repo uses the main checkout's task store, so a task started in one is listed in the others (`stage.mjs status --all` shows each task's branch). Config and rules still come from the worktree you are in, and ownership stays per task, so two worktrees can work on different tasks at once. A worktree whose branch still has older Shipline hooks keeps its own store until it is upgraded (the UI notes this). To clean up after deleted repos, run `npx @forgeyard/shipline prune`; after moving a repo, `npx @forgeyard/shipline relink --from <old path>`.

To update every repo at once: `npx @forgeyard/shipline upgrade --all` (see [Upgrade and uninstall](install.md#upgrade-and-uninstall)).

- **Chat:** talk to Claude in the repo. The chat reads like a document: Claude's text flows in a centered column, your
  messages are right-aligned bubbles, and tool activity collapses into quiet lines. Consecutive tool calls with no text
  between them are one **activity line** ("Ran 3 commands, edited 2 files"); click it to see each call. A group with a
  blocked or denied call shows that badge and starts open. A finished turn that ran tools ends with **Worked for 32s**;
  click it to open every group of that turn. While Claude works, one shimmering line at the end shows what it is doing
  and for how long ("Editing src/todo.js · 42s"). A thin **rail of ticks** on the left edge marks your messages: hover
  one to read its first line, click it to jump there (hidden when the chat fits the screen, and on a phone). The round
  button in the message box is **Send**, and while Claude works and nothing is typed it is **Stop** (on desktop **Esc**
  does the same): it ends the current turn and the chat stays active. The message box is one floating card: **+**
  attaches images, the mode chip and the model and effort chip change those for the chat, and the ring shows the
  context. **End chat** is in the top bar's **…** menu (with a confirmation) and stops Claude's process; you can resume
  the chat later. Tool calls that never got a result (a turn that was interrupted, an ended or crashed chat) are
  marked *Cancelled*. Permission and question prompts are a card joined to the top of the message box, on desktop and
  phone, and an answered question stays in the history as one line. A chat can always be continued in a terminal with
  `claude --resume <id>`. Unfinished tasks no chat is working on appear on the new-chat screen, under the message box,
  with **Resume**.
  - **Top bar.** One slim row: the chat title, the **ticket chip** (for a task started from a ticket, like PROJ-12; it
    links to the ticket in Jira once the ticket list has been loaded), the **step chip** ("Plan · 3/9", which opens the
    task card), "Ended" when the chat has ended, and the project. On the right: the repo's **branch**, **PR #12** when
    the branch has a pull request (looked up with `gh`, which must be installed and signed in), an **Open in editor**
    button (not on a paired phone), the **…** menu (End chat, notification settings), the task card toggle and the
    sidebar toggle. On a phone only the step chip stays; the rest is in the **…** menu.
  - **Open in.** Setup, Appearance chooses the editor the top bar's code button opens the repo in: VS Code (the
    default), Cursor, Windsurf or VS Code Insiders. It is kept on this machine and shared by every project.
  - **Type ahead.** The message box stays usable while Claude works: **Send** becomes **Queue**, and the message
    (one per chat, text and images) is shown above the box in every tab with **Edit** and **Cancel**. It is sent
    when the turn ends, including after an Interrupt, so the usual use is "stop, and do this instead". If the chat
    ends first, the message stays as "Not sent: the chat ended" with **Resume and send** and **Discard**. The queue
    lives in the server's memory: restarting the server (which ends running chats anyway) loses it.
  - **Permission prompts** are compact rows (a radio group: arrow keys move, Enter or the number chooses; the rule in mono on the right). They offer four answers, in this order and with keys 1 to 4: **Allow once**, **Allow for this
    chat** (Claude Code remembers the rule until the chat ends), **Always allow in this repo** (the rule is added to
    `permissions.allow` in `.claude/settings.local.json`; if that file isn't valid JSON nothing is changed and the
    prompt stays open) and **Deny**, which takes an optional message ("use pnpm instead") that Claude sees. Options 2
    and 3 show the exact rule first: for Bash the command's first word (two words for `git`, `npm`, `pnpm`,
    `docker` and similar tools, `python -m <module>`) followed by `:*`, the exact command when it chains or pipes
    commands, the domain for `WebFetch`, the tool name for anything else. Esc opens the deny message only while the
    **Deny** row is focused, so a stray Esc never denies. A prompt waits 25 minutes (a countdown shows how long is left), then is denied.
  - **Notifications.** The first time a prompt waits and the browser hasn't been asked, a banner offers to turn
    notifications on. The notification settings in the top bar's … menu choose, per device, what notifies: permission prompts and
    questions, a finished turn (only while the tab is hidden) and a chat that stopped unexpectedly.
    Clicking one opens that chat; a prompt notifies once more in its last minute. The tab title shows `(n)` while
    n chats wait for you. Notifications need an open Shipline tab and a secure origin (`127.0.0.1` or the Tailscale
    HTTPS address); on an iPhone add Shipline to the Home Screen, otherwise only the title badge works.
  - **Long chats and reconnecting.** The chat opens on its last 200 messages with **Load earlier** at the top. If a
    phone sleeps or the connection drops, the chat catches up from the server when it wakes, so "working" never sticks
    and no message is lost or reordered. **Shift+Tab** in the message box cycles the permission mode.
- **Parallel chats in worktrees.** Starting a chat while another chat is active in the same folder doesn't send you
  back to the active one: the new chat gets its own git worktree, made for you. New chat shows a note first ("Another
  chat is working in this folder. This one gets its own worktree (a new branch from main)", and how many chats are
  active in the project), and the composer says "Creating a worktree…" while it is made (a few seconds).
  - **Where.** `git fetch origin <default>` runs first (10 s, best effort), then `git worktree add -b chat/<6 hex>
    <repo>.worktrees/chat-<6 hex> origin/<default>` (the local default branch when there is no remote). The worktree
    sits beside your checkout. Untracked `.env`, `.env.local` and `.env.*` files are copied into it (mode 0600) and
    nothing else is; their names, never their contents, go in the note put in front of your first message. Nothing is
    installed for you: the note tells Claude to install dependencies before running commands.
  - **Needs Shipline committed on main.** The worktree has the Shipline files that are committed on the branch it starts
    from, so `.shipline/config.yml` must be there. If it isn't, the chat doesn't start: "Commit Shipline to main first so
    worktree chats get its hooks", with a link to the active chat. A bare repo or no git means today's behaviour (the
    chat that is active is opened). The checkout's uncommitted Shipline changes (edited rules) are not in the worktree.
  - **In the sidebar.** A worktree chat is listed under its main project with its branch and a **worktree** badge; the
    worktree itself isn't a project of its own in the pickers, All projects or the project cards, and its chats and tasks
    count toward the main project. Claude creates the task branch from `chat/<id>` as usual, so the worktree ends on the
    task branch.
  - **Ending it.** **End chat** asks "Also remove its worktree?". The box is ticked only when that is safe: nothing
    uncommitted and the branch merged into the default branch or pushed with nothing left to push (or no changes at all).
    Otherwise it is unticked with the reason ("3 uncommitted files", "2 commits not pushed"), and ticking it warns again.
    Removal runs `git worktree remove`, deletes `chat/<id>` with `git branch -d` only (an unmerged one is kept and said
    so; the task branch is never deleted), forgets the project and removes the empty `.worktrees` folder.
  - **Health** has a **Worktrees** section: each chat worktree with its branch, path, disk use, the chat's state and
    whether it is safe to remove, with **Remove** (refused while its chat runs). A worktree folder you deleted by hand is
    pruned the next time Health or the project list loads.
- **Review panel.** The task card grows into a wide, full-height panel on the right when you open something in it:
  - **What opens.** A task document (`brief.md`, the plan, `verification.md` as Markdown; `wireframes.html` in a
    sandboxed frame that can run scripts but has no access to Shipline), a changed file's diff (with **Unified** and
    **Split**), a file path in Claude's text (an inline code span inside the repo) or an Edit, Write or Read row of an
    activity group (on its diff when the file changed, with a **File** / **Diff** switch), and an attachment at full size
    (zoom to fit or 100%). Unchanged files inside the repo can be read too (read-only, up to 2 MB), except `.env` and
    other secrets, keys and certificates, `.git/` and `.shipline/`.
  - **Changes view.** The changed files in a list beside the diff, **Next** and **Previous** (or `j` and `k` while focus is
    in the panel) step through them.
  - **Size.** It opens at about 55% of the chat area; drag the handle (or use the left and right arrow keys on it) between
    35% and 75%, remembered in this browser. **Full width** hides the chat; **Back** returns to the compact card; **Close**
    puts it away; **Esc** collapses one level (full width to expanded, expanded to compact). On a phone it is a full-screen
    sheet with a back button.
  - **It opens by itself** when Claude asks "Approve this plan and start building?" (on `plan.md`), "Ready to commit and
    raise the PR?" (on the Changes diff), writes `verification.md` or writes `wireframes.html`. It never moves keyboard
    focus, says "Plan ready to review" (and the like) through a polite live region, and doesn't reopen for something you
    closed. If you used the panel in the last 30 seconds, a "Plan ready: view" pill appears in its header instead.
  - **Approval bar.** While the plan or commit question is pending and the panel shows `plan.md` or the diff, a bar at its
    foot repeats the question with **Approve** and **Not yet**. It answers the same pending prompt as the card above the
    message box (answer either; the other goes away). **Not yet** focuses the message box ("What should change in the
    plan?").
  - **Ask Claude about this.** Select text in a document, diff or file and press the button: the selection goes into the
    message box as a quote with the file name and line range, and isn't sent. The panel is read-only.
- **Task card:** the toggle in the top bar opens a floating card with one header row: the tabs **Task**, **Changes**,
  **Documents** and **Preview** on the left (an underline slides to the active one), then an expand button and Close
  (the last tab used is remembered in this browser, and so is whether the card is open). The header never repeats the
  task's title, ticket or branch: the chat header has them. The expand button opens the expanded panel; there it toggles
  full width. On a phone the sheet has the same tabs and no expand button.
  - **Task** opens on "Plan approved by you" and "Commit approved" (or "Not yet"), then the nine steps on one
    continuous rail (done, pending, or skipped with the reason). The current step carries a tinted block with its
    document ("written 2 min ago"), the check results at Test, and "Needs you" while Claude waits for an answer. Its dot
    beats while Claude works and pulses amber while it waits (both off with reduced motion). Once the pull request exists,
    Commit & PR and PR follow-up show **PR #12 · Open** with its state. In the expanded panel at 720 px or wider the steps
    sit on the left and the current step's document (the brief, the plan or the verification; else the plan, else the
    brief) on the right, read-only, with Ask Claude about this.
  - **Changes** shows `<branch> · +N −M`, the lines added and removed from where the task started (its base commit) to
    the working tree, commits included, and under it the uncommitted files (a file opens its diff in the review panel).
  - **Documents** has one row per document: its name, the step that owns it (Understand, Plan or Verify), when it was
    updated and, for the plan and wireframes, their repo path. A row opens in the review panel, where a slim Back row
    (Back, the file name, the "Plan ready: view" pill) shows only while something is open. Checklist items show a tick or
    an empty box.
  - **Preview** runs your app from the chat: see **Preview tab** below. With no task in the chat only Changes and Preview
    show. Below 1200 px the card overlays the conversation and closes on Esc or a click outside it; on a phone it is a
    full-screen sheet.
- **Preview tab:** set `commands.dev` in Setup, Commands (Shipline fills it from `package.json` at install: the `dev`
  script, else `start`). **Start** runs it in the chat's own checkout or worktree with a free port in `PORT`, and the
  first `http://localhost:<port>` (or 127.0.0.1, 0.0.0.0, [::1]) URL in its output becomes the dev URL. Nothing starts by
  itself, there is one server per chat, and Stop, ending the chat, removing its worktree or stopping `shipline ui` ends
  it. **Open** opens the URL; **Show preview** frames it in the panel (off by default), unless the app sends
  `X-Frame-Options` or a `Content-Security-Policy` whose `frame-ancestors` is not `*`, in which case Shipline says so and
  you use Open. Shipline never proxies the app or changes its headers. The last 500 lines of output are kept in memory.
  If no URL appears within 60 s it keeps running and shows its logs; if it exits you see the exit code and **Restart**.
  While it runs, Claude is told its URL at the Verify step. On a phone you get the status, URL, logs, Start and Stop but
  no embed: localhost opens only on the computer running Shipline.
- **Pull request link:** the PR shows in the step list, and appears within seconds of Claude running `gh pr create` in
  the chat (the chat header chip still follows its 2-minute refresh).
- **Questions** (Claude's multiple-choice questions) use the same compact rows: the recommended option is marked
  **Recommended**, an option's preview shows beside the rows while it is hovered or focused, a multi-select question has
  real checkboxes and a **Submit** button, and **Other** is a text field in the last row (typing selects it, Enter
  submits).
- **Accessibility.** The whole UI is built to WCAG 2.1 AA and checked by `pnpm a11y`; see [accessibility.md](accessibility.md).
- **Jira tickets on New chat.** When a Jira MCP server (the Atlassian connector, or a self-hosted one whose name
  contains "atlassian" or "jira") is connected in Claude Code, the New chat screen lists **your open tickets** above the
  message box: those assigned to you that are not done, newest update first, as a two-column grid of tiles (one column
  on a phone) with the key, title, status, priority and age. Search filters by key or title; **Refresh** shows how old
  the list is ("updated 4 min ago"). Picking a tile fills the message box with `Work on PROJ-12: <title>`; it does not
  send, so you can add to it. The list is cached in `~/.shipline/jira-tickets.json` for 15 minutes (shared by repos
  with the same project filter); opening New chat shows it at once and refreshes a stale one in the background. Set
  `jira_project: PROJ` in `.shipline/config.yml` (or Setup, Commands) to list only that project. Each fetch is one
  short Haiku run of your own `claude` that may only call Jira's read and search tools; Shipline stores no Jira
  credential. If Jira is not connected the list says so, and if it needs you to sign in again it says to run `/mcp` in
  Claude Code. The first load in a repo you have not opened in Claude Code since the server started starts `claude`
  for a moment to read its connections (no model turn); if that repo is not trusted yet, open it in Claude Code once.
  Fetch sessions are not saved when your Claude Code supports `--no-session-persistence`; on an older one they show up
  in `claude --resume`.
- **Setup:** the commands `stage.mjs check` runs, guardrails, agents and skills, phone access and appearance. Saving shows
  a diff first and keeps the fields it doesn't know. Commit the files after saving. **Tailor with Claude** starts
  `/shipline-setup`, which fits `rules.md` to your repo.

  ![Setup](images/setup.png)

  The **Agents & skills** tab chooses which Shipline agents and repo skills are installed.

  ![Setup: Agents & skills](images/agents-skills.png)

A repo set up by a newer Shipline shows a card with the `npx @forgeyard/shipline@<version> ui` command to run (stop this server first).
