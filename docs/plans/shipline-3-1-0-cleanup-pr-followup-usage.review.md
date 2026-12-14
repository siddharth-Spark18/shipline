# Review: shipline-3-1-0-cleanup-pr-followup-usage

(plan-reviewer, 2026-12-08. Saved by the main session from the reviewer's returned report.)

## 1. Verdict
Ready after must-fixes (6 must-fix).

## 2. Paraphrase
One 3.1.0 release in three parts. Part 1 removes Health and Diagnostics; Overview's per-project dot, `/api/health` and
`/api/status` stay; Worktrees, Projects and This machine move to Setup → Maintenance; `#/health` redirects to Usage.
Part 2 is the approved 3.2.0 PR follow-up plan, moved and otherwise unchanged. Part 3 adds a shared usage index over
Claude Code session JSONL for registered repos (deduplicated request rows, tool-call rows), a bundled price table,
attribution to repo/task/step via a new manifest `step_log` and `sessions` written by `stage.mjs`, seven threshold
rules, optional AI review via `claude -p` in four modes, a Usage page, a task-panel line, `shipline usage` and CSV.

## 3. Must-fix
1. **Part 2 "unchanged" points at a plan that contradicts this one.** The 3.2.0 plan's header is broken mid-sentence,
   it says it ships after and depends on 3.1.0 verify, and its Depends/Constraints say 3.0.0 and 3.1.0 have merged.
   This plan only adds a one-line note to it. Fix: clean up the 3.2.0 plan (header, version, dependencies), or list the
   overrides here.
2. **Where `stage.mjs` gets the session id** for `step_log`/`sessions`, and what the UI server's `finishTask` path
   records. `owner.json` holds only the latest session. Fix: name the source per command and what's logged when none.
3. **Sessions in removed worktrees.** Matching by `cwd` = registered root or worktree drops sessions once a worktree
   is removed, contradicting "history is kept". Fix: say how they stay matched.
4. **Auto-review on task finish.** Most finishes happen via `stage.mjs finish` in a Claude session, not the UI server;
   a signal from `tasks.mjs` misses them. Fix: say how the scheduler detects `complete` manifests.
5. **Rules need data the index doesn't store.** Context bloat needs a compaction marker; retry loop needs a "same
   command" comparison; cache churn needs a floor for short sessions; subagent share needs a minimum task size; flags
   need a stable identity to avoid duplicates and double-counting tokens at stake.
6. **"Thinking tokens" per request.** Thinking is normally inside `output_tokens`; name the source or drop the field.

## 4. Optional (non-blocking)
- Define `totals`, `daily[]`, `byModel[]`, `findings[]` shapes in `GET /api/usage`.
- Name the model ids/prefixes `prices.json` covers; say the premium list is a prefix match.
- Name the `claude -p` flags for the review (no tools, no session persistence, cwd, timeout).
- Say how a task is matched to a chat id for links.
- Say older tasks (no step log) may be partly unattributed.
- `/api/status` is registered in both `diagnostics.mjs` and `install-routes.mjs`; check which is live.
- Three parts / ~60 files is a lot; part 3 could become its own release if time slips.
- The CSV has no date column.

## 5. Files-to-touch check
- All "modify" paths checked exist (UI server modules, templates, UI pages/components/lib, `scripts/a11y.mjs`, docs,
  both later plan files). `known-hashes.json`, `package.json`, CHANGELOG and existing tests not checked individually.
- `registry.mjs` is at `packages/cli/src/registry.mjs`.
- Possibly missing: `packages/cli/src/ui/install-routes.mjs` (`/api/status` duplicate); `session-start.mjs` /
  `prompt-submit.mjs` if the session id comes from there; `docs/configuration.md` for the `usage` preferences.
