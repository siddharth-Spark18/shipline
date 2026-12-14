# Demo feedback → 3.1.0 direction (2026-12-07)

Ideation record, not a spec. Source: the user's notes from a demo of Shipline 3.0.0.

## Demo points

1. A review/monitor agent that tracks every AI conversation: where tokens go, what's unnecessary, how to reduce it.
2. PR follow-up: keep watching a raised PR for comments, reviews and failing checks, and act on them.
3. Remove unnecessary things from the app; work out the further direction.
4. A better analysis / usage-analysis section.

Points 1 and 4 were treated as one feature.

## What exists today (findings)

- **Usage:** per-chat cost line from the last `result` event only (`packages/cli/src/ui/chat-log.mjs:159`,
  `packages/ui/src/pages/chat/notices.tsx:185`); context meter via `get_context_usage`; `/cost` and `/usage`
  passthrough. Nothing aggregated or persisted across chats, tasks or days. Usage metrics were dropped once before
  (adoption roadmap, Phase 5).
- **Data source available:** Claude's session JSONL (`~/.claude/projects/<encoded>/<id>.jsonl`) carries per-request
  `message.usage` (input, output, cache_creation, cache_read, thinking tokens), `model`, `isSidechain` (subagents),
  `gitBranch`, `cwd`, `timestamp`. Covers terminal and UI sessions. `packages/cli/src/ui/transcript.mjs` already
  locates and reads these files. This repo alone: 9 sessions, ~300 MB.
- **PR follow-up:** `docs/plans/shipline-3-2-0-pr-followup.md` is approved and reviewed (must-fixes applied). It was
  sequenced after 3.1.0 run-app, which is parked (sandbox direction, 2026-12-02). No real dependency on run-app.
  `packages/cli/src/ui/pr.mjs` (3.0.0, read-only PR lookup) is to be reused or replaced.
- **Health page** (`packages/ui/src/pages/health/health-page.tsx`): machine info, worktree removal, project removal,
  and the sidebar health dot. **Diagnostics** (`packages/ui/src/pages/diagnostics.tsx`): redacted bundle with copy.

## Decisions

- **One release, 3.1.0**, containing all three below. The old 3.1.0 (run the app / sandbox) moves to a later version;
  3.3.0 tracker write-back stays after it.
- **Cleanup:** remove the Health and Diagnostics pages. Fold their unique actions (remove worktree, remove project,
  copy diagnostics bundle) into a "Maintenance" section in Setup. Drop the sidebar health dot.
- **PR follow-up:** the 3.2.0 plan moves into 3.1.0. Recheck it against what 3.0.0 actually shipped (manifest v2,
  `followup` step, `rules.md` path, `pr.mjs`).
- **Usage analysis:**
  - Scope: all Claude sessions on this machine (UI + terminal), from the session JSONL. No team/server view.
  - Placement: both a **Usage page** in the sidebar (taking Health's slot): totals and trends by repo, task, step,
    model and day. Plus a per-task spend line in the task panel.
  - Waste detection is **configurable**, with four modes: Off, Rules (free heuristics), AI review on demand,
    AI review automatic (after each task).

## Limitations raised

- Volume: transcripts are large (300 MB for one repo); needs an incremental index, not a re-parse per view.
- Dollar cost depends on plan; subscription users see quota, so show "API-equivalent" cost with a clear label.
- Mapping requests to Shipline tasks/steps relies on `gitBranch`/`cwd` plus task timestamps; terminal sessions
  outside a task show as unattributed.
- Automatic AI review spends tokens to save tokens; needs a cheap default model and a clear cost note.
- Only this machine's sessions; no cross-machine or team totals.
- Candidate rule heuristics (to settle in planning): oversized tool outputs, repeated reads of the same file, premium
  model on simple steps, cache-write churn, long sessions without compaction, subagent fan-out.
