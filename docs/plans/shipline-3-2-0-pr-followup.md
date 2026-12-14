# Shipline PR follow-up (ships in 3.1.0)

**Status:** Approved

**Release:** 3.1.0 on `release/3-1-0`, as part 2 of the 3.1.0 release. INTERFACE stays 3. `stage.mjs` gains a command, which
`upgrade` brings in. A repo whose templates are still 3.0 keeps working: the UI watcher doesn't depend on the new command.

**Ships in 3.1.0:** this plan was written as the 3.2.0 release and moved into 3.1.0 on 2026-12-07; see
[shipline-3-1-0-cleanup-pr-followup-usage.md](shipline-3-1-0-cleanup-pr-followup-usage.md), which lists what differs.
The file keeps its name so existing links work.

**Note 2026-12-01:** the read-only PR lookup `packages/cli/src/ui/pr.mjs` from 3.0.0 (chat redesign) stays for the top bar.
The watcher is a separate module, `pr-watch.mjs`, that reuses its `ghBin` / `startSpec` pattern and `SHIPLINE_GH_BIN` for
tests. They don't share a cache.

**Background:**
- [3.0.0 standard path](shipline-3-0-0-standard-path.md): the `followup` step, on demand.
- [3.1.0 cleanup, PR follow-up and usage](shipline-3-1-0-cleanup-pr-followup-usage.md): the release this ships in.
- [simplify-standard-path note](../../.claude/research/simplify-standard-path-2026-11-27.md).

## Problem & Goal

After a PR is raised, the work isn't done. Review comments (from people and from bots), failing CI checks and merge
conflicts come in, and engineers either miss them or handle them by hand. In 3.0.0 the `followup` step is only
"fetch the comments with `gh` when asked".

**Goal:**
- Shipline notices new PR feedback while the UI runs, and offers one click to address it.
- On demand (UI or terminal), Claude reads a compact summary of what's new, fixes it, and, after asking, pushes and
  replies on the threads.
- When the PR merges, the task finishes.

**Success:**
- A new review comment on a task's PR appears as a notice within about 2 minutes.
- "Address them" makes Claude fix it, ask, push and reply.
- A merged PR finishes the task.
- In the terminal, "check PR feedback" gives the same summary.

## Scope

### In

1. **The `stage.mjs pr-feedback` command.** It works for the bound task, in the terminal and the UI.
   - It finds the PR for the task's branch (`gh pr view <branch> --json …`) and records `{ number, url }` in the
     manifest's `followup` field the first time.
   - It prints **only what's new since its last run:**
     - **Unresolved review threads and review comments:** id, file:line, author, a bot or human marker, text, and
       reviews with "changes requested". It uses `gh api graphql` for `reviewThreads` with `isResolved`, plus
       `gh pr view --json reviews,comments`.
     - **Failing checks:** each failing check's name, plus the failing lines of its log. The log comes from
       `gh run view <run> --log-failed`, trimmed to the last 60 lines per job.
     - **Merge state:** `mergeable` / `CONFLICTING`.
     - **PR state:** open, merged or closed.
   - After printing, it records what it printed as **seen** in the manifest: comment, thread and review ids, plus the
     head SHA and conclusion for checks.
   - `--all` prints everything that's still unresolved or failing, ignoring what's been seen.
   - **Bots and people are treated the same.** A bot is an author whose type is `Bot` or whose login ends in `[bot]`.
2. **The UI watcher.**
   - The UI server polls, every **2 minutes** while it runs, every open task in a registered repo whose current step
     is `followup` and whose branch has a PR.
   - It uses `gh` and compares against the task's `followup.seen`, read-only: it never marks anything seen.
   - **New feedback shows:**
     - a **notice in that task's chat**: "PR #12: 3 new comments, 1 failing check, conflicts with main", with an
       **Address them** button;
     - the sidebar's waiting dot;
     - a desktop notification, via the C1 notifications.
   - **Address them** sends the chat a message, "Address the new PR feedback", which goes through the chat queue if
     Claude is mid-turn. Claude then runs `pr-feedback`.
   - **Nothing starts on its own.**
3. **The fix loop** (skill and rules):
   - Claude runs `pr-feedback` and plans the fixes. For a non-trivial change in direction, it says so and asks.
   - It makes the fixes and runs `stage.mjs check`.
   - **Push mode (decided 2026-12-01, already in 3.0.0's `rules.md`):** at the start of a follow-up, before the
     first fix, Claude asks once "Push fixes to the PR as I make them, or ask you before each push?" ("Push as you
     go" / "Ask before each push"). It holds for that follow-up.
   - With "Ask before each push", it then asks **"Push these fixes and reply to the comments?"**, with the options
     "Yes, push and reply" and "Not yet". With "Push as you go", it pushes once `check` passes.
   - On yes, it commits (with the task type's prefix), pushes, and replies on each addressed thread with what changed.
     Replies use `gh api` (`pulls/<n>/comments/<id>/replies`, or an issue comment for a general comment).
   - Claude **never resolves threads, approves, or merges** the PR.
4. **Failing CI.** Claude reads the trimmed failing log, fixes it, and runs `check`. Then the same push question.
5. **Merge conflicts.**
   - Claude asks "PR conflicts with <base>. Merge <base> into this branch and resolve?"
   - On yes, it runs `git fetch`, merges `origin/<base>` into the branch (no rebase), resolves the conflicts, and runs
     `check`.
   - Then the push question.
   - No force-push is ever needed; the force-push rail stays as it is.
6. **Ending.**
   - **PR merged:**
     - The UI watcher finishes the task (step `followup` done, task complete), shows "PR #12 merged, task finished"
       in the chat, and stops watching it.
     - In the terminal, `pr-feedback` reports the merge, and the skill tells Claude to run `stage.mjs finish`.
   - **PR closed without merging:** the notice is "PR #12 was closed", with **Finish task** and **Keep open**. In the
     terminal, Claude asks.
7. **Recorded answer.**
   - The push question is a third fixed question that `record-answer.mjs` records, as `answers.push`. The push-mode
     question is recorded too, as `answers.push_mode` ("auto" or "ask"). **Settled when building (3.1.0):** the
     Address them button stays a plain button; it has no push-mode toggle. The mode is asked in the chat by Claude.
   - The task panel shows the push mode and, in ask mode, "Push approved" with its time.
8. **The task panel** (`followup` step): the PR link, the last check time, counts of unresolved threads and failing
   checks, merge state, and an **Address them** button when there's something new.
9. **Docs:** usage (PR follow-up), the CHANGELOG for 3.1.0, and the README feature list.

### Out

- GitLab and Bitbucket. GitHub only, through `gh`.
- Watching from the terminal. The terminal is on demand only.
- Starting automatically on new feedback.
- Rebasing, force-pushing, resolving threads, approving or merging.
- Posting to Jira or GitHub issues (release 4).

## Surface Area

- **Manifest** (v2, new optional field):

  ```
  followup: {
    pr: { number, url },
    seen: {
      comments: [ids], threads: [ids], reviews: [ids],
      checks: { "<check name>": { sha, conclusion } },
      conflict: { sha }
    },
    lastChecked
  }
  ```

  It's written only by `stage.mjs`, and by the UI server when it finishes or closes a task. It stays protected from
  Claude's direct edits.
- **What counts as new:**
  - **Checks:** a failing check is new when its name has no entry in `seen.checks`, or its recorded `sha` or
    `conclusion` differs. So a new push that still fails shows again.
  - **Conflicts:** new when the PR is `CONFLICTING` at a head SHA that isn't `seen.conflict.sha`.
  - **Comments, threads and reviews:** new when their id isn't in the seen lists.
- **How the UI server finishes a task:** `tasks.mjs` calls the repo's own vendored `lib.mjs` function `finishTask`,
  which is the same code `stage.mjs finish` uses. The UI server already loads the repo's `lib.mjs`, so there's one
  implementation. If the repo's templates are too old to export it, the UI only shows "PR merged: finish the task in
  the chat".
- **The push question's lifecycle** follows 3.0.0's fixed questions:
  - `stage.mjs` prints the exact text;
  - `record-answer` stores the latest answer and its time, including "Not yet";
  - it's asked again each fix round, overwriting the previous answer;
  - it's never enforced by `guard.mjs`, though the rails (push to the default branch, for example) still apply.
- **`stage.mjs`:** the new `pr-feedback [--all]` command, and the `push` fixed question.
- **UI server:**
  - a new PR watcher module, with a 2-minute timer per registered repo and `gh` calls through `execFile` (10 s
    timeout each);
  - SSE `pr` events;
  - an action that finishes or keeps the task.
- **API:**
  - `GET /api/chats/:id/pr` → `{ number, url, state, unresolved, failing, conflicting, newCount, lastChecked }`
  - `POST /api/chats/:id/pr/address` sends the queued message.
  - `POST /api/chats/:id/pr/close` with `{ finish: boolean }`.
  - SSE `pr` events with the same shape as the `GET`.

## Checked against 3.0.0 (2026-12-07)

3.0.0 has merged. The shapes this plan builds on exist:
- `templates/claude/skills/shipline-workflow/rules.md`, with the "PR follow-up" section and the push-mode question;
- manifest v2, with `steps` and `answers`;
- the `followup` step;
- the fixed-question mechanism in `lib.mjs`, `stage.mjs` and `record-answer.mjs`;
- `stage.mjs finish` and `lib.mjs` `finishTask`.

Review must-fix 4 (the 3.0.0 dependencies) is resolved.

## Files to Touch

Paths are relative to the repo root.

**Templates**
- `packages/cli/templates/shipline/bin/stage.mjs`: **modify.** The `pr-feedback` command; the `push` question text.
- `packages/cli/templates/shipline/bin/lib.mjs`: **modify.**
  - PR helpers: `gh` calls, parsing, trimming logs, the bot check.
  - The `followup` manifest field.
  - The third fixed question.
- `packages/cli/templates/shipline/bin/record-answer.mjs`: **modify.** Record `answers.push`.
- `packages/cli/templates/claude/skills/shipline-workflow/SKILL.md`, `rules.md` (Commit & PR and PR follow-up
  sections): **modify.** The fix loop; the conflict and CI handling; never resolve, approve or merge; finishing on
  merge.
- `packages/cli/src/known-hashes.json`, `packages/cli/package.json`, `packages/cli/CHANGELOG.md`: **modify.** 3.1.0.

**UI server**
- `packages/cli/src/ui/pr-watch.mjs`: **create.**
  - The poller: which tasks qualify, the comparison against `seen`, new counts.
  - Finishing on merge; a closed-PR notice.
  - Stops when the UI shuts down.
- `packages/cli/src/ui/tasks.mjs`: **modify.** Expose `followup` and `answers.push`; finish a task (manifest write) on
  merge or when Finish task is chosen.
- `packages/cli/src/ui/chat-routes.mjs`: **modify.** The `pr` routes.
- `packages/cli/src/ui/chat.mjs`: **modify.** Post "Address the new PR feedback" through the existing queue.
- `packages/cli/src/ui/sse.mjs`: **modify** only if the hub needs a change for the new `pr` event type.
- `packages/cli/src/ui/server.mjs`, `packages/cli/src/ui/projects.mjs`: **modify.** Start and stop the watcher per
  registered repo; send SSE `pr`.

**UI**
- `packages/ui/src/components/task-panel.tsx`: **modify.** The `followup` step's PR block.
- `packages/ui/src/pages/chat/notices.tsx`: **modify.** The PR notice (new feedback; closed PR with Finish or Keep;
  merged).
- `packages/ui/src/lib/notifications.ts`: **modify.** A notification type for PR feedback.
- `packages/ui/src/lib/api.ts`, `types.ts`, `queries.ts`, `events.ts`: **modify.** The PR calls and the `pr` events.

**Tests** (in `packages/cli/test`)
- `pr-feedback.test.mjs`: **create.** Uses a fake `gh` on `PATH` with fixture JSON and logs.
  - The new-since-seen logic; `--all`.
  - Bot detection; log trimming; conflict and merge states.
  - Seen ids written; no PR for the branch.
- `ui/pr-watch.test.mjs`: **create.** With a fake `gh`.
  - Polling picks only tasks at `followup` that have a PR.
  - New counts; nothing marked seen; SSE `pr`.
  - Merged finishes the task; closed shows the notice.
  - `gh` missing or not signed in shows a quiet status.
- `fixtures/fake-gh.mjs` and `fixtures/gh/*.json`: **create.**
- `ui/tasks.test.mjs`, `ui/chat.test.mjs`, `trust.test.mjs` (record-answer `push`): **modify.**

**Docs:** `docs/usage.md`, `README.md`: **modify.**

## Behavior & Edge Cases

- **`gh` missing or not signed in.**
  - `pr-feedback` says so and suggests `gh auth login`, exiting 1.
  - The watcher shows "PR checks paused: gh not signed in" once, in the task panel, and keeps polling quietly.
- **No PR for the branch yet:** `pr-feedback` prints "No PR for <branch> yet". The watcher skips the task.
- **Rate limits and network errors:** the watcher backs off to 10 minutes after 3 failures in a row and logs it.
  There are no notices for transient errors.
- **A huge PR** (many threads): `pr-feedback` prints at most 30 new items, plus "+N more (run with --all)".
- **Checks still running:** reported as "pending", not failing. No notice until they finish failing.
- **A reply fails** (permissions): Claude reports which threads it couldn't reply to; the push still counts.
- **The push is refused** (protected branch rules, or a rail ask declined): Claude reports it. Nothing is retried in
  another form.
- **The same feedback seen twice:** once `pr-feedback` has printed it, it's seen. The watcher's counts drop to 0
  after Claude runs it.
- **A task moves away from `followup`** (back to Build): watching stops until it's at `followup` again.

## Constraints

- **Hook scripts stay Node 18-compatible.** `pr-feedback` calls `gh` through `spawnSync`, with no new dependencies.
- **Token cost:** the summary is compact by design (new items only, trimmed logs) to keep follow-up cheap.
- **Security:**
  - The UI server only runs `gh` read commands (`pr view`, `api graphql` queries, `run view`).
  - Every write to GitHub (push, replies) is done by Claude in the session after the recorded question, with the
    developer's own `gh` and `git` credentials.
- **Dependencies:** 3.0.0 (steps, fixed questions) has merged; C1 notifications and the chat queue exist.

## Verification

- **Test suite:** the new and updated tests above, using a fake `gh`; `npm test` and the UI typecheck green; CI
  including Node 18; `format:check` clean.
- **Manual:** on a real GitHub PR, leave a comment, see the notice, Address them, push and reply, merge, and check
  the task finishes.

## Open Questions

- **Plan review** (`shipline-3-2-0-pr-followup.review.md`): 4 must-fixes applied on 2026-11-30 (the finish
  mechanism, the seen rules, the push question's lifecycle, the 3.0.0 dependencies). The optional items stay in the
  report as accepted trade-offs.

- None from the interview. **Decided while drafting, for review:**
  - 30 new items at most per run;
  - 60 log lines per failing job;
  - a 10-minute back-off after 3 failures;
  - the push question's wording;
  - Claude never resolves threads, approves or merges.
