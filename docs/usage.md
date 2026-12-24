# Daily use

How a session runs, the standard path, `stage.mjs`, and the app.

[Back to the README](../README.md)

## How a session runs

Open Claude Code in the repo and describe the work. Claude follows the `shipline-workflow` skill. There is one path for
every task, nothing to pick up front, and quick questions don't start a task. By default the path has six steps (a team can
add its own and turn some off, see [Your own flow](#your-own-flow)):

| Step | What happens | Document |
| --- | --- | --- |
| **Understand** | Reads the request. If it names a ticket (a key or a URL) it fetches it with whatever is connected (Atlassian or Linear MCP, `gh`); if nothing can, it asks you to paste it. Checks the acceptance criteria and asks open questions in chat. For a bug, reproduces it. | `brief.md` |
| **Plan** | Reads the relevant code, asks you about every open design choice, then writes the plan: stakes, scope, files to touch, edge cases, alternatives, assumptions, and a Security section for a sensitive task. For a bug that isn't a small change, a debugger writes `diagnosis.md` first and the plan names the root cause; when the plan needs an outside fact, a researcher looks it up on the web (`research.md`); for UI work it adds wireframes. With Plan review on, a fresh reviewer checks the plan in up to three rounds. Asks you to approve it, except for a small change. After you approve, QA starts writing the test cases. | `docs/plans/<task>.md` (and `<task>.wireframes.html`) in the repo |
| **Build** | Implements, with the builder agent (or the agent you picked for it). For a bug in a repo with tests it writes a failing test first. Adds or updates tests, and, when the change affects documented behaviour, a docs agent updates the docs; it ends with `stage.mjs check` (your configured test, lint and build commands), fixing failures. | results kept with the task |
| **Verify** | QA matches the test cases to the finished code (Sonnet), then runs them (Haiku), while a reviewer reads the diff, and a security reviewer when it is on, at the same time. A failed case or a review finding goes back to Build and the affected cases rerun (three rounds at most, then it asks you). | `verification.md`, `manual-test-plan.md`, `test-cases.md`; `accepted-risks.md` only if you accept an open security finding |
| **Commit & PR** | Always asks "Ready to commit and raise the PR?", then commits with a clear message and opens the PR. | none |
| **PR follow-up** | On request: `stage.mjs pr-feedback` shows what is new on the PR (review comments, failing checks, merge conflicts); Claude fixes it, asks before pushing as you chose, and replies on the threads. A merged PR finishes the task. | none |

Each step scales to the size of the task. **A small change** (a typo, a rename, a config or copy tweak, a one-file fix with
an obvious cause) still goes through the path: Claude states a one-line plan instead of asking for approval and may skip
steps that don't apply (Verify, which also skips QA and the review), each with a reason. Claude picks the **task type** (`feat`, `fix`, `chore`,
`docs` or `refactor`): it fills `{type}` in `branch_pattern` and prefixes the commit message. It is not a gate.

**Your own flow.** In the app, **Settings > Workflow > Steps** shows the path step by step, each with who does it. Select one
to see its workers, their skills and their models. Understand, Plan, Build, Verify and Commit & PR always run and keep their
order; between them you can add a **custom step** (it needs an agent, a skill or instructions; reorder within a gap with
Move up and Move down), set **PR follow-up** to run, ask or off, pick the **model** of each agent (Opus, Sonnet, Haiku or the family your chat runs on; Shipline's default for each is
shown first, and for your own agent the first choice leaves it to the agent's file), and turn on **Plan review** (an independent reviewer reads the plan before you approve it) and **Security
review** (a security pass over the diff at Verify, next to QA and the code review), each run, ask or off. **Change** picks
who does the work: Shipline's agent, one of your own (`~/.claude/agents`, or a project's `.claude/agents`) or, at Plan and
Build, Claude itself in the chat. **Add skill** gives a skill (your `~/.claude/skills`, or a project's) to that worker, who
reads it before starting. Plan has two workers, Claude for the interview and the Planner for the plan, each with its own
skills. An agent that can't read files can't use skills. A custom step's instructions are its own section of the rules.

**Your agents and skills.** **Settings > Agents & skills** lists them with where each is used. **New skill** and **New
agent** take a short description and let Claude (Sonnet) write a draft you edit before saving, or you write it yourself. The
draft uses your description only: no project files are read. You can edit and delete your own, and duplicate Shipline's agents
as your own. Delete moves the file to the Trash and takes it out of the steps that used it. Both pages are in the app on
your Mac; a paired phone doesn't show them.

Changes in Steps go through the same review of changes as the other Workflow tabs and apply to **new** tasks; a task keeps
the steps it started with, and its panel shows them by name (a custom step is marked "Custom"). With a step set to ask, Claude
asks "Do the <name> step now?" and "Skip it" skips it. The setting is in the app's `config.yml` (see
[Configuration](configuration.md#the-flow-of-a-task)): every app chat follows it, and **Commit workflow to repo...** copies
it so teammates in a terminal get the same flow.

**QA and the test cases.** Right after you approve the plan, the QA agent writes `test-cases.json` (and a readable
`test-cases.md`) in the task folder from the plan and the acceptance criteria, while the build goes on. A case is a list of
steps from a closed set (go to a page, click, fill, expect text, take a screenshot; or run one command): never code. At
Verify the runner (`qa-run.mjs`) runs every case and records the status and the evidence itself: a screenshot for each UI
case, the output and exit code of each command, the steps with a check or a cross. UI cases run in a hidden window of the
app's own browser against the dev app the Preview started, or against a separate copy of the app that `commands.qa` starts (they
are "not run" in a terminal without the app, or with no dev app). After QA has matched the cases to the finished code (with Sonnet by default; Settings > Workflow > Steps has a model for writing the cases, one for matching them and one for running them) and before the run, the whole list of commands the cases run is approved on one card in the app: **Run these test commands?**, with the count, every command in a scroll area (one row each, wrapped, with hidden and direction-changing characters shown as codes such as `\u202e`) and the buttons **Run them** and **Not yet**. On a repeat approval the commands that are new since your last approval come first, marked **New**. The card works on your Mac and on a paired phone. In **Auto** mode there is no card: the chat is already allowed to run commands, so the approval is recorded for you; it holds only for that chat while it runs in Auto, and any other mode, another chat or a terminal needs its own approval. **Not yet** (or no answer) leaves the command cases "not run" and still runs the UI cases. In a terminal Claude asks the question "Run the test commands listed above?" instead; a long list is written to `qa-commands.txt` in the task folder and the question names that file. Each command still goes through the guardrails. In the task panel the Verify step shows how many cases there are, and
**test-cases.md** under Documents opens them in their own tab: the counts and each case with its evidence, on a laptop and a
phone. While a run goes the step says "12 of 54 test cases" and has, in the app on your Mac, a **Watch** button: it opens a live view in the side panel (nothing opens by itself, and nothing is captured
while it is closed). The view shows the page as QA uses it, with the steps ticking off, or, for a command case, the command and
its output as it is printed; QA always runs at full speed. When the run ends the view shows the result, failed cases first, then
the cases that were not run, then the passed ones; a run that was cut short says so. A paired phone shows the progress and the
results, not the live picture.

**A separate copy of the app for QA.** `commands.qa` (Settings > Project > Commands, "QA") is optional. When it is set, QA
starts that command once for the run, in the project folder with a free port in `PORT`, and uses the address its own process
group listens on; at the end the copy is stopped. Preview is neither started nor used for QA then, so your Preview and its data are
never touched. If the copy can't start, the cases that need it are marked "not run" with the reason, and QA never falls back to
Preview. The command goes through the guardrails first: one they would stop is refused when you save it, with the reason. It
isolates the app QA opens, not the other command cases, which run in your normal environment after you approve the list.

**Commands Claude suggests.** When a project's test, lint, build, dev or QA command is missing or can't work, Claude shows a
**Commands for this project** card with the commands it suggests, each in a field you can edit (the saved value is shown under
a field that would replace one). **Save** stores them and Claude carries on; **Not now** lets Claude go on without them,
saying which checks didn't run. Only the card and Settings change the saved commands: Claude can't edit them itself. A paired
phone shows the card with Not now only. Projects with the workflow committed in the repo keep using Setup and `config.yml`.

**What Claude asks you.** Three questions have fixed wording and their answers are recorded in the task and shown in its
panel ("Plan approved by you", "Commit approved"): *Approve this plan and start building?* (Approve / Not yet), *Run the test
commands listed above?* (Yes, run them / Not yet; only when a case runs commands) and *Ready
to commit and raise the PR?* (Yes, commit and raise the PR / Not yet). The PR follow-up has two more (below). Nothing is blocked by an answer; they are how you
stay in charge. Open questions about the task are asked in chat, in Understand. To change any of this behaviour (no
wireframes, no plan approval beyond small changes, another PR template), edit `.claude/skills/shipline-workflow/rules.md`,
which has one `## <Step>` section per step; `stage.mjs` prints a step's section when a task reaches it, so edits take
effect at once, and `/shipline-setup` can tailor the file with you.

**PR follow-up.** After the PR is raised, Shipline helps with what comes back: review comments (from people and bots),
failing CI checks and merge conflicts.
- **`node .shipline/bin/stage.mjs pr-feedback`** (Claude runs it; you can too) finds the PR of the task's branch with
  `gh` and prints only what is new since its last run: unresolved review threads and comments (id, file and line,
  author, a human or bot marker, text), reviews that request changes, each failing check with the last 60 lines of its
  log, and the merge state. What it printed counts as seen. `--all` prints everything still open. At most 30 items per
  run, then "+N more (run with --all)". Checks that are still running are "pending", not failing. Comments you write
  yourself on your own PR count as feedback; Claude's replies don't: it ends each reply with a hidden marker
  (`<!-- shipline:reply -->`, which GitHub doesn't show) and a comment counts as Claude's only when it is by the signed-in
  user and ends with the marker. A new reply in a thread that was already shown is new too, unless it is Claude's. Replies
  Claude posted before 4.2.0 have no marker, so on an open follow-up they show as new once. With `gh` missing or signed out it says so and suggests `gh auth login`.
- **The UI watches** every 2 minutes while it runs, for each open task at the follow-up step whose branch has a PR. New
  feedback shows as a notice in the task's chat ("PR #12: 3 new comments, 1 failing check, conflicts with main") with
  **Address them**, the chat's waiting dot in the sidebar, a desktop notification (a toggle, "PR feedback", in the
  notification settings) and a block in the task panel's follow-up step (the PR, when it was last checked, unresolved
  threads, failing checks, merge state). **Address them** sends "Address the new PR feedback" to the chat (queued while
  Claude is working; on a chat that has ended the button reads **Resume and address** and resumes the chat first). Nothing starts on its own, and the watcher only reads: it never marks anything seen.
- **The fix loop.** Claude runs `pr-feedback`, plans the fixes (and asks first about a change of direction), fixes them
  and runs `stage.mjs check`. Before the first fix it asks once *Push fixes to the PR as I make them, or ask you before
  each push?* (Push as you go / Ask before each push), recorded as the task's push mode. With "Ask before each push" it
  asks *Push these fixes and reply to the comments?* (Yes, push and reply / Not yet) after each round, recorded as "Push
  approved". It then commits, pushes and replies on each addressed thread. A merge conflict is resolved by merging the
  base branch into the task branch (after asking), never by rebasing or force-pushing. Claude never resolves threads,
  approves or merges the PR.
- **Ending.** When the PR merges, the UI finishes the task ("PR #12 merged, task finished"); in the terminal
  `pr-feedback` reports the merge and Claude runs `stage.mjs finish`. A PR closed without merging shows "PR #12 was closed"
  with **Finish task** and **Keep open**. Only GitHub, through `gh`.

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
runs and can't be skipped, and neither can `pr` once you have said yes to the commit question. The ids are the task's own:
a custom step has the id made from its name, and `status` shows each step by name with its id.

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

## The app

The Shipline app is a native window on one local server that runs inside it, on `127.0.0.1` (a random port). Requests
with a foreign `Host` or `Origin` are refused, and the page is reached with a token that is swapped for a cookie on first
load. The hooks run with or without the app. It runs your own installed `claude` and never sees your Claude credentials.

**One window for every repo.** There is one app (and one server) per machine. **Open Folder...** (or the menu bar icon)
opens any local git folder in it, and a repo you open a second time (or a worktree) opens in the same window. Quitting the
app (Cmd+Q, which asks first when chats are running) stops every chat it runs.

- A folder without Shipline opens the install screen (what was detected and the files it would write, with
  **Use without installing**), listed as "Not set up" until you choose.
- Repos are listed in `projects.json` in the app's data folder (`~/Library/Application Support/Shipline`). Opening a repo
  adds it. A repo whose folder is gone is greyed out as "Folder not found" and can be removed from the list.
- **Chat-first navigation.** The sidebar (the tab bar on a phone) has the same items in every view: **New chat**,
  **All projects** (with the number of chats waiting for you across projects), **Settings** and **Usage**, then one flat list of every chat in every project, newest first. Each row shows the title, the
  project (plus the worktree folder when it isn't the main worktree), the task type, step dots and a dot when the chat
  waits for you. There is no project switcher: projects are reached through All projects, the project dropdown on New
  chat and the one on Settings, and the chat header names the chat's project (click it to open that project's Settings).
  **Remove from list** (on a project card) only forgets the project; the folder and its task data stay.
- **All projects** (`#/all`) has three tabs. **Board** shows every unfinished task as a card under the step it has
  reached; your own steps are named on the card. A task that waits for you is marked and comes first. A card opens the
  chat that waits, else the task's latest chat, else a new chat. With more than one project the board can be filtered to one.
  **Projects** has one card per project (worktrees grouped under their repo), with **New chat**, **Settings**, **Update
  workflow...** for a repo with Shipline committed, and **Remove from list**. **Needs you** lists every chat that waits on a
  question, an approval or a permission, or that stopped with an error you haven't opened. The page never opens a repo, so it
  stays fast with many.
- **Settings > About & diagnostics** (machine-wide) holds what the old Health page had. *Worktrees*: each chat worktree with its
  branch, path, disk use, the chat's state and whether it is safe to remove, with **Remove** (refused while its chat
  runs). *Projects*: every registered repo with **Remove from list**. *This machine*: the app and server versions,
  Claude (path, signed in, version), Node, the GitHub CLI (`gh`) version, port, phone access and the last 50 lines of the server log. The old
  `#/health` address opens Usage.
- **Usage** (`#/usage`, also the phone's Usage tab) shows where your Claude tokens go. It covers every Claude session in a
  registered project on this machine, started from the UI or the terminal. It is an explorer: you slice the numbers and
  open what's behind them. It shows numbers and the raw transcript, not verdicts.
  - **Range:** Today, 7 days (the default), 30 days or All time. Days are your local days.
  - **Project and Group by:** all projects or one, grouped by task, project, step, agent or tool. Clicking a row drills
    down (a task into its steps, a step into its agents, an agent into its tools, a tool into its targets such as the files
    it touched or the commands it ran); each drill adds a **chip** you can remove, or **Clear all**. The view is in the
    address (`#/usage?range=30d&group=tool&repo=...`), so it can be bookmarked and Back steps through the drill-downs.
  - **Totals:** input, output, cache read and cache write tokens, and the cost. Thinking tokens are part of output (shown
    as "of it thinking" when Claude Code recorded them) and are never added on top. Cost is **API-equivalent**: what the
    same tokens would cost at Anthropic's API prices, from a bundled table dated on the page, not a bill. A model with no
    price shows tokens only, and the page says how many requests the cost leaves out.
  - **Daily trend:** one bar per day (cost, with the day's tokens in its tooltip). It is drawn as SVG; screen readers get
    the same numbers as a table. All time starts at the first day with usage.
  - **The table** has input, output, cache read, cache write, cost, tool calls and requests per row; agents add their
    runs, tools and targets add errors and the estimated size of their results (characters divided by 4). A tool call that was
    stopped on purpose is not an error: guardrail stops, cards nobody answered, your declines and calls cut off by a shutdown
    are counted apart ("3 guardrail stops · 1 unanswered") in muted text after the errors. Agents are shown by their
    Shipline names ("QA tester"), your own agents by theirs. A tool's
    tokens and cost are the share of the requests that made its calls (a request with 3 calls gives each a third). On a
    phone each row is a card; tap it for the rest. **Export CSV** downloads exactly the rows and columns on screen.
  - **Task page** (`#/usage/task/<project>/<task>`, **Open** on a task row, or **Open usage** in the task panel): the
    task's title, type and status, a link to its chat, totals, tables by step, agent and tool, and the **transcript by
    step**: each step's user prompts, Claude's text, thinking, tool calls and results (collapsed, with their estimated
    tokens and a clear mark on errors) with the token badge of every request. A subagent's run is a collapsed block at the
    Agent call that started it; open it to read the run (nested runs work the same way). Transcripts are read from the
    session files only when you open a section, and cut at 2000 entries per section. A session file Claude Code has since
    deleted shows a note instead. A **No task** row opens the **session page** (`#/usage/session/<project>/<session>`),
    the same page for one session.
  - **First open.** A long history is indexed in the background ("Indexing 12 of 40 sessions..."); the totals fill in as it
    goes and the page refreshes by itself. With nothing in the range it says "No Claude usage in this range."
  - **How a request finds its task.** From the task's `step_log` and `sessions` in its manifest (written by `stage.mjs`
    on start, step, skip, resume, finish and abandon): the request belongs to the task whose sessions hold its session,
    and its step is the last step-log entry before it. A subagent run belongs to the task and step of the Agent call that
    started it. Tasks started before 3.1.0 have no log, so they are matched through their session binding and git branch,
    best effort and without a step; the rest lands in "No task". For a repo with Shipline committed, **Update workflow...** brings the new
    `stage.mjs`.
  - **What is kept.** `~/.shipline/usage/` holds one small index file per session (token counts, tool names, file paths
    and Bash commands, never message text or tool output) and a state file; transcripts are read from Claude Code's own
    files on demand and never copied. Removing a project from the list hides its sessions from the page and keeps their
    index files.
- **Task panel usage line.** Every task shows "1.2M tokens · $3.40 API-eq", expandable to the per-step split, with **Open
  usage** to the task's page.
- **Live review list.** **Live review** in the sidebar (the **Review** tab on a phone, after Usage) lists every task (open,
  finished and abandoned) and every chat that has no task, across all your projects, newest activity first. Each row shows
  its title, project, status, last activity, token use and cost, and whether it has a review ("No review yet", or "Reviewed
  <time> · $X"). Filter by project, search by title, task or chat id, and open any row to its Live review; **All reviews** on
  the review page brings you back. A chat that ran a task is covered by that task's row.
- **Live review.** Every task, and every chat that has no task, has a **Live review** page: a **Live review** link in the
  task panel and in the chat's top bar (a chat that runs a task links to the task's review). On it you talk with Claude about
  what happened: start from "What happened so far?", "What went wrong?" or "Where did the tokens go?", or ask anything, and
  follow up. The conversation is on the left, under the verdict of the last Auto review when there is one. **What happened** is on
  the right: the totals and a timeline of the task's steps, refreshed every 30 s while the task runs. Open a step for its
  transcript; **Ask about this** puts a question about it in the composer without sending it. The top agents and tools are under
  **Token details**. In a narrow window or on a phone the two sides are tabs, and the page opens on **Ask Claude** when there is already a conversation. Each question runs your own `claude -p` (Haiku by default, or Sonnet or Opus) that can only **read**: the
  Read, Grep and Glob tools, no edits, no shell, no MCP servers, no web. It reads the task's and chat's session transcripts and
  their subagent transcripts (the session's project folder under `~/.claude/projects/`, which also holds other sessions of the
  same repo), the task folder (manifest and step log) and the code, so an answer can point at the step, the time and the
  tool call. **What it can read**, in the page's menu, lists exactly those files. It works while the task is still running: it reads
  the files as they are when you ask. Nothing runs unless you send a question, and an answer is stopped after 10 minutes.
  The composer row shows the review's own cost so far (API-equivalent, shown but not limited). The conversation is kept in
  `~/.shipline/live-review/` (one per task or chat), so you can come back to it; **Stop** ends an answer, and **Start over** in
  the page's menu removes the conversation. The review runs in its own folder, so it never counts in Usage and never shows
  as a chat. It is always on and needs Claude Code like the chats do.
- **Live review: Auto mode.** On the Live review list, **Live review mode** is **On demand** (the default: nothing runs until
  you ask) or **Auto**. With Auto on, Shipline asks the task's review for a short verdict by itself at three moments: when
  a task's step ends, when a task finishes or is abandoned, and when a chat turn ends with an error (a usage limit does not
  count). A chat's verdict goes to the review of its latest task, or to its own review when it has no task. Every Auto run
  uses Haiku, is read-only like any question, and appears in the conversation as an "[Auto review]" question. Moments that
  arrive while that review is busy are merged into one run. The **Daily cap** (default $2, API-equivalent, from $0.10 to
  $100) stops Auto runs for the rest of the day once reached; they start again after local midnight, and your own questions
  are never blocked. The list marks each row **Problem found** (with its summary, and the title in bold until you open it)
  or **Auto: OK**, and the sidebar's Live review item (the Review tab on a phone) shows a dot while a problem is unseen;
  opening the review clears it. Not covered: continuous watching of running tasks, moments that happened while the app
  wasn't running or Auto was off (switching Auto on does not review the past), projects the app hasn't loaded, and queued
  moments across a server restart.
- A repo set up with a newer Shipline (or before 1.0) shows a card instead of its pages, and only that repo is
  affected: the others keep working. For a newer one, update the Shipline app; for an older one, choose **Update workflow...**.
- Chats can run in two repos at once. Inside one repo the first chat uses the checkout and every chat started while
  another is active gets its own git worktree (see **Parallel chats in worktrees** below).

**Worktrees share tasks.** Every `git worktree` of a repo uses the main checkout's task store, so a task started in one is listed in the others (`stage.mjs status --all` shows each task's branch). Config and rules still come from the worktree you are in, and ownership stays per task, so two worktrees can work on different tasks at once. A worktree whose branch still has older Shipline hooks keeps its own store until it is updated (the UI notes this). A moved repo starts with a fresh task history (see [Troubleshooting](troubleshooting.md)).

To update a committed workflow, use **Update workflow...** on All projects (see [Update a committed workflow](install.md#update-a-committed-workflow)).

- **Chat:** talk to Claude in the repo. A large chat costs more with every message, so when a chat is over 100k tokens Shipline offers to continue in a fresh chat, never by itself: after a break of more than an hour a line above the message box says "This chat is large (352k tokens)" with **Continue in a fresh chat** and **Not now** (shown only when the task is unfinished and nothing is running, queued or waiting for you; after Not now it returns only after a later turn and another long break), and at the start of Verify a card asks the same. Accepting at Verify has Claude write a short handover note (`handover.md` in the task folder, never committed) first. The new chat starts in the same folder with the same model, effort and mode, is titled "<old title> (continued)", picks the task up at the right step and can still read the old chat's attachments; the old chat ends and stays in the sidebar. "Allow for this chat" answers don't carry over. The chat reads like a document: Claude's text flows in a centered column, your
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
  - **Settings > About & diagnostics** has a **Worktrees** section: each chat worktree with its branch, path, disk use, the
    chat's state and whether it is safe to remove, with **Remove** (refused while its chat runs). A worktree folder you
    deleted by hand is pruned the next time Maintenance or the project list loads.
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
  - **Task** opens on "Plan approved by you" and "Commit approved" (or "Not yet"), then the six steps on one
    continuous rail (done, pending, or skipped with the reason). The current step carries a tinted block with its
    document ("written 2 min ago"), the check results at Build, and "Needs you" while Claude waits for an answer. Its dot
    beats while Claude works and pulses amber while it waits (both off with reduced motion). Once the pull request exists,
    Commit & PR and PR follow-up show **PR #12 · Open** with its state; PR follow-up also shows the push mode, when the
    PR was last checked, the unresolved threads, failing checks and merge state, and **Address them** when there is
    something new. In the expanded panel at 720 px or wider the steps
    sit on the left and the current step's document (the brief, the plan or the verification; else the plan, else the
    brief) on the right, read-only, with Ask Claude about this.
  - **Changes** shows `<branch> · +N −M`, the lines added and removed from where the task started (its base commit) to
    the working tree, commits included, and under it the uncommitted files (a file opens its diff in the review panel).
  - **Subagents**, **Background tasks** and **Documents** are folded to one line each, with their count, how many are
    running and a dot when something needs a look. A click opens one and folds the others. A click on the task's title folds
    the task to its title and step. The app remembers what you left open.
  - **Documents** has one row per document: its name, the step that owns it (Understand, Plan or Verify), when it was
    updated and, for the plan and wireframes, their repo path. A row opens in the review panel, where a slim Back row
    (Back, the file name, the "Plan ready: view" pill) shows only while something is open. Checklist items show a tick or
    an empty box.
  - **Preview** runs your app from the chat: see **Preview tab** below. With no task in the chat only Changes and Preview
    show. Below 1200 px the card overlays the conversation and closes on Esc or a click outside it; on a phone it is a
    full-screen sheet.
- **Preview tab:** set `commands.dev` in Settings > Commands (Shipline fills it from `package.json` when it sets a repo up: the `dev`
  script, else `start`). **Start** runs it in the chat's own checkout or worktree with a free port in `PORT`, and the
  first `http://localhost:<port>` (or 127.0.0.1, 0.0.0.0, [::1]) URL in its output becomes the dev URL. Nothing starts by
  itself, there is one server per chat, and Stop, ending the chat, removing its worktree or quitting the app ends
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
  `jira_project: PROJ` in `config.yml` (or Settings > Commands) to list only that project. Each fetch is one
  short Haiku run of your own `claude` that may only call Jira's read and search tools; Shipline stores no Jira
  credential. If Jira is not connected the list says so, and if it needs you to sign in again it says to run `/mcp` in
  Claude Code. The first load in a repo you have not opened in Claude Code since the server started starts `claude`
  for a moment to read its connections (no model turn); if that repo is not trusted yet, open it in Claude Code once.
  Fetch sessions are not saved when your Claude Code supports `--no-session-persistence`; on an older one they show up
  in `claude --resume`.
- **Settings:** the commands `stage.mjs check` runs, the workflow and guardrails, agents and skills, phone access and appearance. Saving shows
  a diff first and keeps the fields it doesn't know. In a repo with Shipline committed, commit the files after saving. **Tailor with Claude** starts
  `/shipline-setup`, which fits `rules.md` to your repo.

  ![Setup](images/setup.png)

  The **Agents & skills** tab chooses which Shipline agents and repo skills are installed.

  ![Setup: Agents & skills](images/agents-skills.png)

A repo set up by a newer Shipline shows a card that says to update the Shipline app.
