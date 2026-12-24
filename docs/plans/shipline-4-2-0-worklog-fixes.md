# Shipline 4.2.0, plan 8: five fixes from the Worklog run

**Status:** Approved
**Stakes:** high for one part, the approval that lets QA run commands on this Mac (see Security); normal for the rest
**Release:** 4.2.0, on `release/4-2-0`, after plan 7 and `1882ba7`.

## The request

The user asked for a check of the day's screenshots, then "assess and find out why the cost was so high for that task", and said yes to a plan for these five changes:

1. Approve QA's commands on a card that holds the whole list, and not at all in Auto mode.
2. PR follow-up picks up the user's own comments.
3. Friendly agent names, and stops counted apart from errors.
4. An offer to continue in a fresh chat.
5. Sonnet for matching the test cases to the code.

The user's words on the cost: "assess and find out why the cost was so high for that task". On the approval: "is it really necessary to have a list
of commands get approved before running qa ? like the chat is already on auto mode".

Decisions by the user:

- **In Auto mode QA's commands need no approval.** In the modes where Claude asks before it runs commands, one card covers the whole list.
- The approval card can be answered on the Mac **and** on a paired phone; both show the full list.
- Claude marks its own PR replies. Every other comment by the user is feedback.
- The fresh chat is offered when the chat is over 100k tokens **and** either more than an hour has passed or the task reaches Verify.
- Accepting **opens the new chat and carries on**, with the same model and permission mode. The old chat ends and stays in the sidebar.
- At Verify Claude writes a **handover note** first. After a break it doesn't.
- After a no, the offer returns only at the next long break or when Verify begins.
- QA matching gets **its own model choice** in Settings: writing Opus, matching Sonnet, running Haiku.
- In a terminal, a long command list goes to a **file** and the question names it.

Not changed, by the user's choice: the first-push guardrail, the number of test cases and the note above them.

## Problem and goal

| Finding on Worklog | Cause in the code |
|---|---|
| QA's runner never ran, so Watch was never available | The approval needs all commands in a question's option text. The list was 101 commands (17.7 KB); a question takes about 2,000 characters. |
| "Nothing new" while GitHub showed the user's comment | `normalizePrFeedback` drops every general comment by the signed-in user, because Claude replies from the same account. |
| `shipline:qa-bug-hunter` and inflated error counts | Raw agent types are shown. Every `is_error` result counts as an error, guardrail stops included. |
| $22.77 for one task | The main chat grew from 46k to 352k tokens. Two breaks rewrote its cache ($3.09), and QA matching ran on Opus ($2.13). |

**It worked when:**

1. In Auto mode QA runs a task's 100 or more commands without asking. In another mode one press approves them.
2. A comment the user writes on their own PR shows as new feedback within one poll (2 minutes); Claude's replies don't.
3. No `shipline:` name is visible in Live review, Usage or the chat's agents card, and a guardrail stop isn't red.
4. After an overnight break on a large chat, one press continues the task in a new chat at the same step.
5. The Verify step passes `model: "sonnet"` for matching.

## Scope

**In:** the five changes, their tests, docs and changelog.

**Out:**

- Any automatic switch to a new chat, and any change to `/compact`.
- Editing commands on the approval card. A wrong command is fixed in the test cases.
- Settings for the 100k and one-hour limits (constants in one file).
- A question for projects with no GitHub repo (still an open offer).
- Any change to `~/.claude` or the user's Claude setup.

## 1. Approve QA's commands on a card

**The tool.** A new relay tool `request_test_run`, with **no arguments**, listed in every chat that has a project (not folderless chats). Its card is the approval, so the relay handler allows the call itself, as for `propose_commands`.

**Tested in Auto** (Claude Code 2.1.358, a stand-in tool server): Claude Code ran the call without a denial and without asking the permission tool. The neutral name avoids
looking like Claude approving itself. If a call is ever refused, the text below sends Claude to the question.

**When Claude calls it.** After the matching pass, because that pass may rename a test inside a command and so change the list. The order at Verify, written into
`rules.md` and `SKILL.md`: prepare the app, **match** the cases to the code, `stage.mjs cases`, `request_test_run`, then run. Today's rule asks before matching. In a
fix round it is called again before the run; if the list is unchanged, nothing is shown. The terminal question moves to the same place.

**Request:** `POST /api/repos/<id>/qa-commands/request` (relay secret).

1. The server finds the chat's current task from its session state, reads `test-cases.json` itself, validates it with `validateTestCases` and computes `commandLinesOf`. Claude never supplies the list.
2. No task, invalid cases or no commands: `{ result: 'error', message }` with the reason. A repo whose committed `lib.mjs` has no `commandsApproval`: `{ result: 'unavailable' }`.
3. Already approved by the user for exactly this list: `{ result: 'approved', count }`, no card. A record made by Auto mode doesn't count here, so after a switch to
   another mode the card opens.
4. The chat runs in **Auto**: the server records the approval for this list itself (`via: 'auto-mode'`) and returns `{ result: 'approved', count }`, no card. The mode comes
   from a new `chat.observedMode`, set only by what Claude Code reports (init, status) or by a mode change it accepted. `chat.controls.permissionMode` isn't used: it starts
   as the user's pick. The mode is never taken from the request. An unknown mode counts as not Auto.
5. Otherwise any earlier approval in the manifest is first replaced by "Not yet", so the runner refuses the commands while the card is open. Then a prompt of kind `qa-commands` with `input: { taskTitle, commands: [{ command, isNew }], hasPrevious }`. The timeout and "replaced" behaviour match the commands card.

**The card,** "Run these test commands?":

- One line with the count: "101 commands, run on this Mac by QA. Each is still checked against the guardrails."
- The full list in a scroll area (max height 40svh, keyboard-focusable), monospace, one row per command, wrapped and never cut.
- On a repeat approval, the new commands come first, marked "New", under "12 new since your last approval".
- Control and direction-changing characters are shown as visible codes (`\u202e`), so a command can't look different from what runs.
- Buttons: **Run them** and **Not yet**. The same on a phone.

**Answer:** `POST /api/repos/<id>/qa-commands/answer` with `{ promptId, action: 'approve' | 'decline' }`, from the Mac or a paired phone.

- Approve re-reads `test-cases.json` and compares hashes. If the list changed while the card was open, nothing is recorded, the tool returns `{ result: 'changed' }` (Claude calls again), and the user sees "The commands changed. Claude will ask again."
- If it matches, the server records the approval.
- Decline or timeout returns `{ result: 'declined' }`. The record already says "Not yet", so `qa-run.mjs` refuses the command cases ("not run") and still runs the UI cases.
- If the write fails, the card stays open with the error.

**The record,** for the card and for Auto mode: the server writes `answers.qa_commands = { answer: 'Yes, run them', at, commandsHash, via: 'app' | 'auto-mode', session }` with the read, change and atomic write done together, then returns `{ result: 'approved', count }`. The list
the user last approved is also kept as `manifest.qa_commands_last` (only to mark what is new; it is never an approval). A list recorded by Auto mode isn't stored there,
because the user didn't see it. `stage.mjs status` says "not asked (Auto mode)" for an Auto record. In Auto the commands stay readable in the test cases tab.

**An Auto record is only good in Auto.** The runner starts without a permission prompt in every mode, so this can't rest on Claude calling the tool again:

- The record also holds `session` (the chat's id). `commandsApproval(manifest, cases, { session, uiChat })` accepts an `auto-mode` record only in an app chat with that same
  session. `qa-run.mjs` passes both. A terminal, another chat or a fresh chat needs its own approval.
- When a chat's `observedMode` becomes anything but Auto, also when it is continued in another mode, the server at once replaces an `auto-mode` record of that session with
  "Not yet". A run that has already started finishes.
- A record made by the user (card or question) works as today, in every mode, for exactly that list.

**Not lost to a running check.** `stage.mjs check` loads the manifest, runs for minutes and saves the old copy, which would undo an answer given meanwhile. It now reloads the
manifest before saving and changes only `checks`.

**What `stage.mjs` tells Claude.** In an app chat (`SHIPLINE_UI_CHAT=1`), `step verify`, `resume` and `status` (short and `--verbose`) must not print "ask this question" for the
test commands. `describeCurrent`, `shortStatus` and `QUESTION_LABEL` print instead: "Test commands: after matching, call `mcp__shipline_ui__request_test_run`. Only if that
tool isn't available or is refused, run `stage.mjs cases --commands` and ask its question." In a terminal they print the question as today.

**The question, when there is no card.** `stage.mjs cases --commands`:

- A terminal session always asks, in Auto too: `stage.mjs` doesn't know the session's mode.
- In an app chat (`SHIPLINE_UI_CHAT=1`) it prints first: "Call `mcp__shipline_ui__request_test_run`. Only if it isn't available or is refused, ask the question below."
- Up to 1,500 characters: the list as the option's description, as today.
- Longer: it writes the list to `qa-commands.txt` in the task folder, one command per line, and prints the description to use: `101 commands, listed in <absolute path>`. `manifest.qa_commands_shown` also gets `file: 'qa-commands.txt'` and `text` (that description).
- `record-answer.mjs`: when `qa_commands_shown.file` is set, it records the answer only if the description equals `text` **and** the file's lines still hash to `commandsHash`.
- The guard protects `tasks/<slug>/qa-commands.txt` the way it protects `manifest.json`, for file tools and Bash.

## 2. PR follow-up reads the user's own comments

**The marker.** Claude ends each reply with `<!-- shipline:reply -->`, which GitHub doesn't display. `stage.mjs pr-feedback` prints both reply commands with it included, and `rules.md` says to keep it. Replies still go through `gh`, so permission prompts don't change. Matching looks at the end of the full comment, before the text is cut to 600 characters, and also accepts `<\!--`, which some shells produce.

**What counts as Claude's:** the author is the signed-in user **and** the marker is there. Someone else can't hide a comment by adding the marker.

| On the PR | Today | After |
|---|---|---|
| The user's general comment | dropped | shown |
| The user's review with text (GitHub lets you only "comment" on your own PR) | dropped | shown |
| A new reply in a thread already shown, by anyone | missed: threads are remembered by id only | shown, unless it is Claude's |
| Other people's and bots' comment-only reviews | not shown | not shown (bot summaries would be noise) |

**Thread replies.** The query also asks for each thread's last 20 comments. `followup.seen` gets `threadReplies: { <thread id>: <id of the newest comment when it was printed> }`.
A thread is new when it was never shown, or when **any** comment after the recorded one isn't Claude's, so a remark made just before Claude's reply is still found.
`pr-feedback` prints those comments with their authors. A seen thread with no recorded reply (older tasks) counts as seen and is recorded at the next run.
If the recorded comment isn't among the 20 (deleted, or many replies since), every one of the 20 that isn't Claude's counts as new. A thread shown for the first time is
printed with its replies too, not only its first comment, so nothing is marked seen without being read.

**A failed read.** When the threads can't be read, `recordSeen` keeps every old `threadReplies` entry. The signed-in user is then unknown, so a comment with the marker isn't
reported and isn't recorded either; it is judged at the next successful read.

**Old replies.** Claude's replies from before this change have no marker, so on an open follow-up they show as new **once**.

**Known limit.** A repo with an older committed workflow, worked on in a terminal, still uses its own older `stage.mjs`. There the app's notice can stay on for the user's own
comments until the repo's workflow is updated. App chats always use the app's version.

The PR notice, the sidebar dot and the notification use the same functions, so they follow without their own change.

## 3. Names and stops

**Names.** The existing `agentName()` in `flow.ts` also learns `main` ("Main chat") and is used in Usage (rows, cards, details, transcript), Live review, the side panel and the
chat's agents card. `shipline:<name>` gets Shipline's label. A bare name is the user's own agent and stays as it is, so their own `qa-bug-hunter` isn't mistaken for
Shipline's. Filters, links and the CSV export keep the raw key.

**Stops.** Each failed tool call in the usage index gets a kind from its result text. The first three are matched at the start, the shutdown text anywhere:

| Kind | Recognised by | Shown as |
|---|---|---|
| `guardrail` | `PreToolUse:<tool> hook error` (Shipline's guardrails and the user's own blocking hooks) | "3 guardrail stops" |
| `unanswered` | `No answer within` | "1 unanswered" |
| `declined` | the app's fixed deny text | "1 declined" |
| `interrupted` | text containing `killed while Claude Code was shutting down` | "1 interrupted" |
| none of these | | an error, as today |

- `errors` counts only the last row. A new `stops: { guardrail, unanswered, declined, interrupted }` sits next to it wherever `errors` is returned.
- Errors stay red. Stops are muted text after them, and a zero isn't shown. "Why did … fail" questions count errors only.
- A denial with the user's own typed reason has no fixed text, so it still counts as an error.
- Live review's written answer uses the same names and words: the transcript it reads says `STOPPED (guardrail)` and so on instead of `ERROR`, and the friendly agent name.
  One function classifies the text for both.
- The CSV gets one new last column, `stops` (the total).
- `INDEX_VERSION` goes to 3, so the index rebuilds once from the session files. Only the kind is stored, never the text.

## 4. Continue in a fresh chat

### How large a chat is

- **After a turn** (the break line): the server already reads `totalTokens` from Claude Code after every turn (`refreshContext`). It saves `context: { tokens, at }` on the chat's
  entry in `sessions.json`, so the number survives an app restart and is right after `/compact`. `at` is when the turn ended, not when the reading came. If the reading fails,
  the number below is used.
- **During a turn** (the offer at Verify): the usage of the newest main-chat assistant message (input, cache read and cache write; subagent messages left out).

`FRESH_TOKENS = 100_000` and `FRESH_BREAK_MS = 3_600_000` live in `src/ui/fresh-chat.mjs` and reach the UI with the chat.

### After a break

A line above the composer, in the place and style of the PR notice:

> **This chat is large (352k tokens).** Continuing in a fresh chat costs less. The task's plan and progress carry over.
> [Continue in a fresh chat] [Not now]

Shown when all are true: over the limit, more than an hour since `at`, the chat's current task is unfinished, no turn running, nothing queued, no card waiting, no background agent or command running, no other chat active in this checkout, and not dismissed since `at`. The UI checks when the chat opens, when the window gets focus and once a minute.

"Not now" saves `fresh_dismissed_at`. The next finished turn moves `at` on, so the next long break can offer again.

### At Verify

1. `stage.mjs step verify`, in an app chat, prints: "Before anything else at this step, call `offer_fresh_chat` once, if it is available."
2. The tool (`POST /api/repos/<id>/fresh-chat/request`, relay secret, no arguments) answers `{ result: 'continue' }` at once when the chat is under the limit, was already asked for this visit to Verify, or has background work running. A return to Verify after a fix round is not a new visit.
   Like the approval tool, it is listed in every chat with a project, and the relay handler allows the call itself, so no permission card comes first.
3. Otherwise a card of kind `fresh-chat`: "Verify starts now. Continue in a fresh chat?", with the size and the same two buttons. Not now or the timeout returns `continue`.
4. On yes the tool returns `{ result: 'handover', file }`. Claude writes `handover.md` in the task folder (at most 40 lines: decisions made in the chat that the plan doesn't hold, anything odd about the environment, what to watch at Verify; no secrets) and ends its turn.
5. When that turn ends, the server makes the switch. A message queued meanwhile runs in the old chat first. If the user interrupts the turn, the switch is cancelled.
6. A missing note doesn't stop the switch.

### The switch

`POST /api/repos/<id>/chats/:id/fresh` (the break line) and the end of the handover turn use one function:

1. Check that Claude Code is available, the task is unfinished and the chat is idle. If not, nothing is stopped and the user gets the reason.
2. End the old chat the normal way. Its Preview server stops with it.
   Remove the old chat's entry in the task's `owner.json`, if it is still the owner, so `resume` doesn't warn the new chat about "another session".
3. Start a new chat in the **same folder** (the same worktree, if it has one), with the old chat's model, effort and permission mode, titled `<old title> (continued)`. The old title is shortened first, so the suffix fits the 60-character limit. The suffix isn't repeated. The entry gets `continued_from: <old id>`.
4. First message: `Resume the Shipline task <slug>. This is a fresh chat: read the brief, the plan and the task's progress before you go on.` plus `Read handover.md in the task folder first.` when that file exists.
5. The browser opens the new chat.

- Attachments of the earlier chats stay readable: their folders are passed too, following `continued_from`, when they still exist.
- "Allow for this chat" answers don't carry over. The new chat asks again.
- If the start fails, the old chat is ended but whole. The user sees the error, and Continue on the old chat works as today.
- Two presses: the second gets 409 and does nothing.

## 5. Sonnet for matching

- New model key `qa_match` (role `qa`, default `sonnet`) between `qa_write` and `qa_run`, in `MODEL_ROLES`, `MODEL_DEFAULTS` and the UI's `MODEL_KEYS`.
- The reconcile line at Verify uses it.
- Settings, Workflow, Steps, Verify, QA shows three models: "Model for writing test cases", "Model for matching them to the code", "Model for running test cases".
- An open task or a config without the key uses the default, Sonnet, even if it sets `qa_write`. Model keys are new in 4.2.0, so no released project is affected.
- With the user's own agent in the QA role, a missing key means the agent's own model, as for the other keys.

## Files to touch

**Templates** (`packages/cli/templates/`)

- `shipline/bin/lib.mjs` (modify): `qa_match`; `commandsApproval` with the session; the marker, own comments, own reviews and thread replies; `qa-commands.txt` in `bashReachesProgress`.
- `shipline/bin/stage.mjs` (modify): `cases --commands`, the Verify line for the fresh chat, the reconcile line's key, reply commands with the marker, `check` reloading the manifest, the Auto wording in `answerLines`, the tool instead of the question in `describeCurrent`, `shortStatus` and `QUESTION_LABEL`.
- `shipline/bin/record-answer.mjs` (modify): the file form of the command list.
- `shipline/bin/qa-run.mjs` (modify): pass the session to `commandsApproval`.
- `shipline/bin/guard.mjs` (modify): protect `qa-commands.txt`.
- `shipline/config.yml` (modify): the comment on model keys.
- `claude/skills/shipline-workflow/SKILL.md`, `rules.md` (modify): the card first and the question as fallback, the new order at Verify, the marker, the fresh-chat call and the note.
- `../src/known-hashes.json` (modify, generated): only the unreleased 4.2.0 hashes.

**Server** (`packages/cli/src/`)

- `ui/fresh-chat.mjs` (create): the limits, the offer's conditions, the switch.
- `ui/prompts.mjs` (modify): prompt kinds `qa-commands` and `fresh-chat`, their request and answer routes, the relay's tool list per project mode.
- `ui/relay.mjs` (modify): the two tools.
- `ui/auth.mjs` (modify): the two request paths in `isRelayPath`.
- `ui/chat.mjs` (modify): `observedMode`, token count, the saved context, the switch at turn end, attachment folders of earlier chats.
- `ui/chat-routes.mjs` (modify): `POST /api/chats/:id/fresh` and `/fresh/dismiss`; the new fields on the chat.
- `ui/tasks.mjs` (modify): read a task's test commands; write the approval.
- `ui/projects.mjs` (modify): wire the new module into a repo's context.
- `ui/usage/index.mjs`, `report.mjs`, `transcript.mjs` (modify): the kind, `stops`, the CSV column.
- `ui/live-review.mjs` (modify): names and stops in the transcript the review reads.
- `ui/tool-stops.mjs` (create): the one function that classifies a failed call.
- `ui/agent-names.mjs` (create): Shipline's agent labels for the server; a test keeps them equal to `flow.ts`.
- `machine.mjs` (modify): one line in the system prompt on the two tools.

**UI** (`packages/ui/src/`)

- `pages/chat/qa-commands-card.tsx`, `pages/chat/fresh-chat.tsx` (create): the approval card; the fresh-chat line and card.
- `pages/chat/decision-dock.tsx`, `chat-page.tsx`, `timeline.ts` (modify): show them, and name the two tools.
- `lib/flow.ts`, `lib/types.ts`, `lib/api.ts` (modify): `qa_match`, `agentName`, the new types and calls.
- `pages/chat/agents-card.tsx` (modify): the friendly name.
- `pages/settings/checkpoint-detail.tsx` (modify): the third model label.
- `pages/usage/breakdown-table.tsx`, `breakdown-list.tsx`, `usage-detail-page.tsx`, `usage-transcript.tsx` (modify): names and stops.
- `pages/review/review-timeline.tsx`, `what-happened.tsx`, `components/side-panel/overview-list.tsx` (modify): names and stops.

**Tests** (`packages/cli/test/`, modify unless marked)

- `test-cases.test.mjs`, `steps.test.mjs`, `flow.test.mjs`, `agents.test.mjs`, `pr-feedback.test.mjs`, `protected-paths.test.mjs`, `known-hashes.test.mjs` if needed.
- `qa-run.test.mjs`, `ui/live-review.test.mjs`, `ui/commands.test.mjs`, `relay.test.mjs`, `auth.test.mjs`, `chat.test.mjs`, `pr-watch.test.mjs`, `usage-index.test.mjs`, `usage-routes.test.mjs`, `machine-routes.test.mjs`, `tasks.test.mjs`, `workflow-export.test.mjs`.
- `ui/qa-approval.test.mjs`, `ui/fresh-chat.test.mjs` (create).
- `scripts/a11y.mjs` (modify): states for both cards, the line, and Usage with stops.

**Docs:** `docs/usage.md`, `docs/configuration.md`, `packages/desktop/CHANGELOG.md` (modify).

Existing files under `packages/cli/test/fixtures/**` stay unchanged.

## Constraints

- Released template hashes never change. The UI bundle stays under 450 KB (414.4 KB now).
- The word "checkpoint" doesn't appear in the app. Nothing new is added to the side panel.
- No new dependency.

## Rollout and rollback

All five ship together in 4.2.0, which isn't released yet. Each change is separate in the code and can be reverted alone. New fields in `manifest.json` and `sessions.json` are
optional: files without them work, and the older app ignores them. The usage index is a cache and rebuilds itself.

## Alternatives considered

- **No approval in any mode.** In Manual, Claude asks before each command, so QA would be a way around the mode the user picked.

- **Split the command list over several questions.** Needs many approvals for one list, and the limit still applies to one long command.
- **Approve by kind of command** (all `npm test …`). One press would cover commands nobody saw.
- **Tell Claude's replies apart by time or wording** instead of a marker. It guesses, and a wrong guess hides the user's comment again.
- **A `stage.mjs pr-reply` command.** `stage.mjs` runs without a permission prompt, so posting to GitHub would lose its prompt.
- **Compact the old chat instead of starting a new one.** Compacting reads the whole chat again, which is the cost to avoid after a break.

## Security

- **Assets:** the approval that lets QA run commands on this Mac, and the task's `manifest.json`. PR comments are untrusted text from GitHub.
- **Roles:** the user on the Mac or a paired phone may approve, decline and switch chats. Claude may only open a card. Nobody else has access.
- **Entry points:**
  - `qa-commands/request`, `fresh-chat/request`: the per-chat relay secret, this computer only, any `Origin` header refused. The chat, and so the task, comes from the secret, never from the body.
  - `qa-commands/answer`, `chats/:id/fresh`, `chats/:id/fresh/dismiss`: the signed-in browser session or a paired phone, with the `Origin` check. The relay secret isn't accepted.
- **Approval:** the server reads the commands itself. Outside Auto it shows all of them, re-checks the hash when the user presses, and writes the record. In Auto it
  writes the record without asking, because Claude may already run the same commands there without asking. `qa-run.mjs` checks the hash again, and every command still passes the guardrails.
- **Paths:** the task folder is resolved inside the project's store, as `finishTaskFromUi` does. No path comes from a request.
- **Limits:** one open card of each kind per chat; a new call replaces the old card. Fixed action values only.
- **Untrusted text:** commands and comments render as text, never HTML. A PR comment by the user is feedback to plan from, with the same push approval as any other.
- **Handover note:** a local task file, never committed or linked in a PR.
- **Residual risks:** in Auto mode, Claude Code's own check sees one call to the runner, not each command in it; Shipline's guardrails are what checks each one. Someone with the user's GitHub account can post comments Claude reads, as before. A person can approve a long list without reading it; marking new commands lowers that risk but doesn't remove it. The `qa_commands` record protects against mistakes, not against other software running as the user.

## Verification

**Automated**

1. 101 commands (over 17 KB): the card's data holds all of them, one approve records the right hash, and `qa-run.mjs` accepts it.
2. The cases change while the card is open: nothing is recorded and the tool says `changed`. After approval, one changed command makes `qa-run.mjs` refuse again.
3. `step verify`, `resume` and `status` in an app chat name the tool and don't print the question; in a terminal they print it. Calling the **runner directly** after a mode
   switch, from a terminal or from another chat refuses an Auto record. Auto mode: approved with no card, and the runner accepts it; after a switch to another mode the card opens, for a changed **and** an unchanged list, and **Not yet** or a
   timeout makes the runner refuse; a picked but unreported mode opens the card. Matching renames a test first: one approval is still enough. An answer given during a running `check` survives.
   The approve route refuses the relay secret, a wrong `Origin` and an unpaired device. A chat can't open a card for another chat's task.
4. The terminal path: short list as today; long list through the file; a changed file or description isn't recorded; the guard refuses edits of `qa-commands.txt`.
5. PR: the user's comment, own review and new thread reply are new; a reply followed by Claude's own is still new; a recorded comment that is gone; a first showing with replies; Claude's marked reply isn't, also when longer than 600 characters; another person's comment with the marker is; an older `seen` record causes no thread noise.
   A failed thread read loses no record; a marked comment isn't reported during it and is judged at the next good read.
6. Each stop kind is classified and left out of `errors`; an index of version 2 rebuilds.
7. Fresh chat: no permission card before the offer, no "another session" warning, every condition of the offer, both limits, the size after `/compact`, a long title, dismiss and re-offer, the handover path, an interrupt, a queued message, a failed start, a double press, a worktree chat, and attachments of the earlier chat.
8. `qa_match`: default, own choice, own agent, and an open task without the key.
9. `pnpm test`, type check, build, format check, a11y on the new states with 0 violations, and the desktop smoke, last and alone.

**By the user, on the next Worklog task**

1. In Auto, QA starts without a question and Watch shows the run. In Manual, the whole list is on one card first.
2. Comment on the PR yourself: Shipline shows new feedback within about 2 minutes.
3. At Verify, or after a long break, accept the fresh chat: it goes on at the right step.
4. Compare the task's cost in Usage with $22.77. My estimate for a similar task is $15 to $17.

## Assumptions

- A question refuses more than about 2,000 characters (seen on Worklog), so 1,500 is a safe limit for the terminal.
- The texts that mark a guardrail stop and a shutdown come from Claude Code and may change. An unknown text falls back to "error".
- The savings are estimates from one task.

## Open questions

None.

## Review log

### Round 1 (reviewer 1): changes needed

| ID | Severity | Finding | Response |
|---|---|---|---|
| R1-1 | major | Approval came before the matching pass, which can change the list and void it | Fixed: match first, then approve, then run |
| R1-2 | major | "Not yet" left an Auto-mode approval in place, so the commands still ran | Fixed: opening the card revokes any earlier approval |
| R1-3 | major | A comment made just before Claude's reply in a thread was missed | Fixed: every comment after the recorded one is checked |
| R1-4 | minor | The mode field starts as the user's pick, not what Claude Code reported | Fixed: separate `observedMode` |
| R1-5 | minor | `offer_fresh_chat` would raise a permission card first | Fixed: allowed by the relay handler |
| R1-6 | minor | The new chat is warned about "another session" | Fixed: the switch clears the old owner |
| R1-7 | minor | The marker must be matched before the text is cut | Fixed |
| R1-8 | minor | A running `check` can overwrite the approval | Fixed: `check` reloads before saving |
| R1-9 | minor | `explain` was the wrong command | Fixed: `status` |
| R1-10 | minor | An older committed workflow in a terminal disagrees with the notice | Listed as a known limit |
| (dropped) | minor | Wrong folder for `known-hashes.json` | Fixed |

### Round 2 (reviewer 1): minor only

All round 1 findings resolved; R1-10 accepted as a known limit.

| ID | Severity | Finding | Response |
|---|---|---|---|
| R2-1 | minor | Thread replies: a recorded comment that is gone, and a first showing that already has replies | Fixed |

### Round 1 (reviewer 2, fresh; it saw part of this log while comparing files): changes needed

| ID | Severity | Finding | Response |
|---|---|---|---|
| F1-1 | major | `step verify`, `resume` and `status` still told Claude to ask the old question, in Auto too | Fixed: in the app they name the tool |
| F1-2 | major | An Auto approval stayed valid in other modes when Claude runs the runner directly | Fixed: tied to the chat and checked by the runner; the server voids it when the chat leaves Auto |
| F1-3 | question | Does Auto mode let the tool through? | Tested: yes. Renamed to `request_test_run`; a refusal falls back to the question |
| F1-4 | minor | Raw names in the chat's agents card; a helper already exists | Fixed: `agentName()` extended and used there |
| F1-5 | minor | Live review's written answer still used raw names and "error" | Fixed |
| F1-6 | minor | "(continued)" cut off for long titles | Fixed |
| F1-7 | minor | Wrong size after `/compact` | Fixed: uses the reading after each turn |
| F1-8 | minor | The rule for recognising stops contradicted itself; the user's own hooks match too | Fixed; own blocking hooks count as guardrail stops |
| F1-9 | minor | A failed thread read could wipe the record | Fixed |

### Round 2 (reviewer 2): agree

All nine findings resolved. Two optional notes (the file list, the failed-read test) added.
