# Shipline 3.3.0, release 4 of 4: posting to the tracker, and waiting for answers

**Unnumbered, later (2026-12-07).** Not part of a numbered release yet; it is scheduled after the releases already planned.

**Status:** Approved

**Release:** 3.3.0 on `release/3-3-0`, after 3.2.0 has merged. INTERFACE stays 3. `stage.mjs` gains a `wait`
command, which `upgrade` brings in.

**Background:**
- [3.0.0 standard path](shipline-3-0-0-standard-path.md): the Understand step fetches tickets with connected tools.
  There's no tracker setting.
- [3.2.0 PR follow-up](shipline-3-2-0-pr-followup.md).
- [simplify-standard-path note](../../.claude/research/simplify-standard-path-2026-11-27.md).

## Depends on 3.0.0 and 3.2.0

- Manifest v2 (`steps`, `answers`); the `understand`, `pr` and `followup` steps.
- `rules.md` in the workflow skill.
- `stage.mjs finish`.
- Finishing on merge (3.2.0).

Check these shapes before building.

## Problem & Goal

Requirements often have gaps. The answers live with the people on the ticket, and they come back days later. Today
Shipline only *reads* tickets. Engineers copy the questions out of chat into Jira by hand, and the ticket status
drifts from the real state of the work. A task waiting on answers looks the same as one that was dropped.

**Goal:** with the developer's OK every time, Claude posts to the ticket through whatever tracker tool is connected:
- the open questions;
- the PR link;
- status moves (In Progress, In Review, Done);
- a short summary when the task finishes.

A task waiting on answers is a visible state. On resume, Claude re-reads the ticket for replies.

**Success:**
- Questions from Understand end up as one comment on PROJ-12 after a single "Post it".
- The task shows "Waiting for answers on PROJ-12 (2d)" in the panel, the sidebar and the resume list.
- On resume, Claude picks up the replies into `brief.md` and moves on.
- The PR link and status moves happen at the right moments, each after one question.

## Scope

### In

1. **When Claude offers to post.** It always shows the exact text, then asks with AskUserQuestion. Each moment is
   one combined question:
   - **Understand, when there are open questions and the task has a ticket:**
     - Question: "Post these questions to PROJ-12, or answer them here?"
     - Options: "Post to PROJ-12", "I'll answer here", "Both".
     - The comment is a numbered list with a one-line intro.
   - **Task start, with a ticket:**
     - Question: "Move PROJ-12 to In Progress?"
     - Options: "Move it", "Leave it".
   - **PR raised (the `pr` step):**
     - Question: "Post the PR link to PROJ-12 and move it to In Review?"
     - Options: "Post and move", "Post only", "Neither".
   - **Finish, on merge (3.2.0) or by hand:**
     - Question: "Post a summary to PROJ-12 and move it to Done?"
     - Options: "Post and move", "Post only", "Neither".
     - The summary is 3–6 bullets of what changed, plus the PR link.
2. **Which tool posts.** Claude uses what's connected:
   - Jira: the Atlassian MCP, to comment and to transition;
   - GitHub Issues: `gh issue comment`;
   - other trackers' MCP servers (such as Linear), when they offer comment or transition tools.

   If nothing connected can post, Claude says so, gives the text to paste by hand, and goes on.
3. **Status moves.**
   - Claude lists the ticket's available transitions with the tool, and picks the one whose name is closest to In
     Progress, In Review or Done.
   - It names that exact transition in the question ("Move PROJ-12 to 'Code Review'?").
   - If no transition fits, or the tracker has none, it skips the move and says so.
   - **GitHub Issues have no status moves** beyond open and closed. Closing happens through the PR's `Closes #n`
     line, so for GitHub only comments are offered.
4. **Waiting for answers.**
   - **Set:** `stage.mjs wait --on answers [--ticket KEY]` sets `waiting: { on: "answers", ticket, since }` on the
     `understand` step.
   - **Cleared by:** `step <id>`, `finish`, or `wait --clear`.
   - **Shown in:**
     - the task panel ("Waiting for answers on PROJ-12 · 2d");
     - the chat row and sidebar (a "waiting" badge, separate from the needs-you dot);
     - the overview;
     - the SessionStart resume list, where waiting tasks are listed under their own heading with their age.
5. **Picking up answers.**
   - On resume, or when the developer says "check the ticket", Claude re-fetches the ticket.
   - It appends **new** comments that answer the questions to `brief.md` under "Answers (from PROJ-12, <date>)".
   - It asks about anything still unanswered, clears the waiting state, and continues.
   - There's no background polling of trackers.
6. **Skill and rules:** the posting moments, the question wording, the transition choice, the waiting state, and
   picking up answers. These go in the Understand, Commit & PR and PR follow-up sections and in the finish
   guidance.
7. **Docs:** usage (posting to the tracker, waiting for answers), the CHANGELOG for 3.3.0, and the README.

### Out

- The UI polling trackers for replies (Jira's MCP lives in Claude, and GitHub-only polling was turned down).
- Creating tickets, editing ticket fields other than status, assigning, or setting estimates.
- GitHub Projects status fields.
- Posting anything without the developer's OK, including in non-interactive runs, where nothing is posted.
- Recording these answers in the manifest. Unlike plan, commit and push, they aren't fixed questions, because their
  text varies.

## Surface Area

- **Manifest** (v2): an optional `waiting` object on a step entry: `{ on: "answers", ticket: string|null, since: ISO }`.
  Only `understand` uses it in this release.
- **`stage.mjs`:** the `wait --on answers [--ticket KEY]` and `wait --clear` commands; `step` and `finish` clear
  `waiting`.
- **Hooks:** `session-start.mjs` lists waiting tasks separately.
- **UI server:** `tasks.mjs` exposes `waiting`, and the task list API gains a `waiting` field.
- **UI:** the panel, the chat row, the sidebar badge and the overview.
- **No new API routes.**

## Files to Touch

Paths are relative to the repo root.

- `packages/cli/templates/shipline/bin/stage.mjs`: **modify.** The `wait` command; clearing on `step` and `finish`.
- `packages/cli/templates/shipline/bin/lib.mjs`: **modify.** Helpers to set and clear `waiting`; `listOpenTasks`
  includes `waiting`.
- `packages/cli/templates/shipline/bin/session-start.mjs`: **modify.** A "Waiting for answers" section with ticket
  and age.
- `packages/cli/templates/claude/skills/shipline-workflow/SKILL.md`, `rules.md`: **modify.** The posting moments,
  the exact question texts, the transition choice, the fallback text for pasting by hand, `wait`, and picking up
  answers on resume.
- `packages/cli/src/ui/tasks.mjs`: **modify.** Expose `waiting`.
- `packages/ui/src/components/task-panel.tsx`: **modify.** The waiting banner on Understand.
- `packages/ui/src/components/chat-row.tsx`, `packages/ui/src/pages/overview/overview-page.tsx`: **modify.** The
  waiting badge.
- `packages/ui/src/lib/types.ts`: **modify.** The `waiting` type.
- `packages/cli/src/known-hashes.json`, `packages/cli/package.json`, `packages/cli/CHANGELOG.md`: **modify.** 3.3.0.
- **Tests:**
  - `packages/cli/test/steps.test.mjs`: **modify.** `wait` set and clear; cleared by `step` and `finish`.
  - `packages/cli/test/session-start.test.mjs`: **modify.** The waiting section.
  - `packages/cli/test/ui/tasks.test.mjs`: **modify.** `waiting` in the API.
- **Docs:** `docs/usage.md`, `README.md`: **modify.**

## Behavior & Edge Cases

- **No ticket on the task:** no posting questions are offered; open questions are asked in chat. `wait` still works,
  without `--ticket`, for answers the developer will bring back.
- **The tracker tool fails mid-post:** Claude reports it, gives the text to paste by hand, and doesn't retry in
  another form.
- **The developer says "I'll answer here":** no post, and no waiting state unless the developer says they need to
  ask someone.
- **Replies that don't answer:** Claude doesn't treat a comment as an answer unless it clearly addresses a question.
  It lists what's still open and asks.
- **Non-interactive runs:** nothing is posted; Claude reports which posts it would have offered.
- **A waiting task resumed after days:** the resume list shows its age; Claude re-fetches first.

## Constraints

- **Hook scripts stay Node 18-compatible.** No new dependencies.
- **Security:** nothing is written to a tracker without an explicit answer; there are no tracker credentials in
  Shipline (it uses the developer's connected tools).
- **Token cost:** the posting questions are combined per moment, so there's one question at each point.

## Verification

- **Test suite:** the updated tests above; `npm test` and the UI typecheck green; CI including Node 18;
  `format:check` clean.
- **Manual (skill behaviour):** on a Jira ticket with the Atlassian MCP connected:
  - post questions and see the waiting state;
  - reply on the ticket, resume, and check the answers are picked up;
  - raise the PR and check the link is posted and the status moves;
  - merge and check the summary is posted and the status moves to Done.

## Open Questions

- None from the interview. **Decided while drafting, for review:**
  - the four question texts and their options;
  - the 3–6 bullet summary;
  - "closest name" transition matching;
  - the waiting badge being separate from the needs-you dot.
