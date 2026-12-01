# Review: shipline-3-2-0-pr-followup

## 1. Verdict
Ready after must-fixes (4 must-fix).

## 2. Paraphrase
**What the plan proposes.** Add a `stage.mjs pr-feedback` command that finds the PR for the task's branch, prints only feedback not yet seen (unresolved threads, review comments, failing checks with trimmed logs, merge state, PR state), then records what it printed as "seen" in the manifest. Separately, the UI server polls every 2 minutes per registered repo for tasks at the `followup` step with a PR, compares against `followup.seen` read-only, and shows a chat notice with an "Address them" button, a sidebar dot and a desktop notification. Clicking the button sends "Address the new PR feedback" through the chat queue, and Claude runs `pr-feedback`, fixes, runs `check`, asks a third fixed question ("Push these fixes and reply?") recorded as `answers.push`, then commits, pushes and replies. Merge conflicts are resolved by merging base (no rebase). A merged PR finishes the task (UI watcher or terminal `finish`); a closed PR gives a Finish/Keep notice.

**How the system works, per the plan.** Tasks have a v2 manifest written only by `stage.mjs` (and some UI server paths), with steps including `followup` (introduced in 3.0.0), two existing fixed questions recorded by `record-answer.mjs`, and a force-push rail. The UI server has a chat queue, SSE events, C1 desktop notifications and a per-repo registry (`projects.mjs`). `stage.mjs` and hooks are vendored templates that `upgrade` copies and that must run on Node 18.

## 3. Must-fix
1. **Two writers and a race on `followup.seen` (Surface Area, UI watcher).** The watcher is "read-only", but the UI server also writes the manifest on finish/close, and `stage.mjs` writes seen. The plan doesn't say how the UI server's manifest write is done (via `stage.mjs finish` spawned, or direct write in `tasks.mjs`) given the manifest is "protected" and written "only by stage.mjs". Builder must guess. Fix: state which mechanism the UI uses to finish a task, and that it must match `finish` semantics.
2. **Seen-state shape is ambiguous.** `seen.checks: { sha, conclusion }` is one value, but checks are many and per-check. Also unclear: how a changed review comment/edited text counts, how "new failing check" is determined (same sha, same conclusion = seen?), and how the watcher counts "new" for merge conflicts (no id). Fix: define the seen schema and the "new" rule for checks and conflicts precisely, including what a new push (new head SHA) resets.
3. **The `push` question is not specified enough.** "A third fixed question" needs: where the pending-question state is kept, what `stage.mjs` command registers it, how `record-answer.mjs` maps the label to `answers.push` ("Not yet" recorded or not?), and what enforces it (is a push blocked by a rail until answered, or is it only a rule?). Does the answer reset per follow-up round, since it is asked every time? "Push approved" with a single time would go stale. Fix: describe the lifecycle and whether guard.mjs enforces it.
4. **Dependency on unmerged files.** The plan edits `rules.md` in `packages/cli/templates/claude/skills/shipline-workflow/`, which does not exist in the repo today (only `SKILL.md`), and the `followup` step / fixed questions / manifest v2 exist only in the 3.0.0 plan (grep shows `followup` appears once in `stage.mjs`). The plan says 3.0.0 and 3.1.0 have merged, so this is probably just ordering, but the builder can't verify. Fix: state the exact 3.0.0 file/path names this relies on (confirm `rules.md` path), or mark them as assumed.

## 4. Optional (non-blocking)
- The watcher needs the branch and PR per task; says `gh pr view <branch>` but the UI's working directory (repo/worktree) and which `gh` host/repo aren't named. Probably `cwd` = task repo.
- Pagination for graphql `reviewThreads` (more than 100) and `--log-failed` for non-Actions checks (third-party status checks have no run) are not covered; say what's printed for those (name + link).
- "Within about 2 minutes" in Success vs 10-minute back-off: fine, but a task opened mid-poll cycle and multiple UI windows share one timer; fine.
- Per-repo timer vs per-task: one timer per registered repo polling serially could be slow with many tasks; the 10 s timeout × tasks isn't bounded. Consider a cap.
- Merged-PR auto-finish in the UI while Claude is mid-turn: not covered.
- A bot-authored comment that needs no action (e.g. coverage bots) would trigger notices; the plan decides "treated the same", so this is deliberate.
- `GET /api/chats/:id/pr` and SSE `pr` payload lack the "paused: gh not signed in" status field and the merged/closed distinction beyond `state`.

## 5. Files-to-touch check
- All "modify" paths exist except `packages/cli/templates/claude/skills/shipline-workflow/rules.md` (not found; see must-fix 4).
- `packages/cli/src/known-hashes.json`, `packages/cli/package.json`, `packages/cli/CHANGELOG.md`, `docs/usage.md`, `README.md` were not checked individually (outside the globs I ran); likely exist.
- To create: `pr-watch.mjs`, tests and fixtures, fine. `fixtures/fake-gh.mjs` plus `fixtures/gh/*.json` fine (existing `fake-claude.mjs` is a precedent).
- Possibly missing from the list: `guard.mjs` (if the push question is enforced, see must-fix 3), and `packages/cli/src/ui/sse.mjs` (SSE `pr` events are sent there; the plan lists only server.mjs/projects.mjs).
