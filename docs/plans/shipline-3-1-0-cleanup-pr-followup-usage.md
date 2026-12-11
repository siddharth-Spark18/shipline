# Shipline 3.1.0: cleanup, PR follow-up and usage analysis

**Status:** Approved

**Release:** 3.1.0 on `release/3-1-0`, branched from `main` after 3.0.0 (PR #24, merged). One publish, built in
**three parts**, each its own commit set on the release branch:
1. Cleanup (remove Health and Diagnostics; Setup → Maintenance).
2. PR follow-up (the approved 3.2.0 plan, moved here).
3. Usage analysis (index, rules, AI review, Usage page, task line, `shipline usage`, CSV).

INTERFACE stays 3. Templates change (`stage.mjs`, `lib.mjs`, `record-answer.mjs`, the workflow skill), so `upgrade`
brings them in. A repo whose templates are still 3.0 keeps working: per-step usage and `pr-feedback` need the new
templates, everything else doesn't.

**Renumbering:** the old 3.1.0 run-app plan (`shipline-3-1-0-verify-run-app.md`) and the 3.3.0 tracker plan
(`shipline-3-3-0-tracker-writeback.md`) become **unnumbered, "later"**. They get a version when picked up.

**Background:**
- [Ideation note](../../.claude/research/demo-feedback-3-1-0-2026-12-07.md): demo feedback, 2026-12-07.
- [PR follow-up plan](shipline-3-2-0-pr-followup.md) and its [review](shipline-3-2-0-pr-followup.review.md): part 2
  reuses it in full; this plan lists only what changes.
- [3.0.0 standard path](shipline-3-0-0-standard-path.md).

## Problem & Goal

The 3.0.0 demo raised three needs:
- **Token visibility.** Nobody can see where tokens go across chats, tasks and days, or which usage is wasteful.
  Today there's only a per-turn cost line in each chat (`notices.tsx`) and the context meter. Nothing is aggregated
  or kept.
- **PR follow-up.** After a PR is raised, comments, reviews and failing checks are handled by hand.
- **A leaner app.** Health and Diagnostics felt unnecessary.

**Goal:**
- One place (Usage page) shows token use and API-equivalent cost for every Claude session on this machine in a
  registered repo, UI and terminal alike, by repo, task, step, model and day, with flags for wasteful usage.
- Each task shows its own spend in the task panel.
- Waste detection is configurable: Off, Rules, AI review on demand, AI review automatic.
- PR follow-up works as the 3.2.0 plan describes.
- Health and Diagnostics are gone; what was useful lives in Setup → Maintenance.

**Success:**
- Opening Usage shows 7-day totals within ~2 s on a warm index; a cold first index of ~300 MB of transcripts
  finishes in the background with progress, without blocking the UI.
- Totals for a single session match the sum of that session's per-request `usage` (deduplicated), and each rule
  fires on its fixture.
- A finished task's panel shows its total, per-step split and flag count.
- PR follow-up meets the 3.2.0 plan's success criteria.
- No route, nav item or doc still points at Health or Diagnostics (other than the `#/health` redirect).

## Scope

### In

**Part 1: Cleanup**
1. Remove the **Health page** (`#/health`) and the **Diagnostics** view, including the per-project diagnostics
   expand and the "copy diagnostics" action. The diagnostics bundle is dropped, not moved.
2. Remove the **sidebar Health item and health dot**, and the **mobile tab bar's Health tab** and dot.
3. **Keep** the per-project health dot and the "attention" count on the **Overview** (All projects) cards.
   `GET /api/health` stays as their data source.
4. **Keep** `GET /api/status` in `diagnostics.mjs` (repo mode; the banners use it). Remove `GET /api/diagnostics`.
   The `/api/status` in `install-routes.mjs` is the install-mode server's own route, not a duplicate; leave it.
5. **Setup → Maintenance**: a new Setup sub-page (machine-wide, like the Appearance card) with:
   - **Worktrees**: the list and remove action exactly as Health has them today (same confirm dialog, same safe /
     unsafe handling, `api.removeWorktree`).
   - **Projects**: the registered repos with **Remove from list** (`api.removeProject`), as on Health.
   - **This machine**: Claude Code, Node, `gh` and Shipline versions, as Health's "This machine" shows.
6. `#/health` redirects to `#/usage`.

**Part 2: PR follow-up**
7. Everything in `shipline-3-2-0-pr-followup.md` § Scope → In (items 1–9), Surface Area, Behavior & Edge Cases and
   Constraints. **That file is updated in this release (part 2's first commit)** so it no longer contradicts this
   plan: fix its broken header line, set the release to 3.1.0 on `release/3-1-0`, drop the run-app (3.1.0 verify)
   background link and dependency, rewrite "Depends on 3.0.0" as "Checked against 3.0.0 (2026-12-07)" listing the
   shapes below, and make its Constraints depend on 3.0.0 only. Differences from that plan as written:
   - It ships as **3.1.0**, not 3.2.0. There is no dependency on the run-app release.
   - **3.0.0 shapes checked (2026-12-07):** `templates/claude/skills/shipline-workflow/rules.md` exists and already has
     the "PR follow-up" section with the push-mode question; manifest v2, the `followup` step and `stage.mjs finish`
     exist. Review must-fix 4 is resolved.
   - `packages/cli/src/ui/pr.mjs` (read-only `gh pr view` for the top bar) stays for the top bar. `pr-watch.mjs`
     reuses its `ghBin` / `startSpec` pattern and `SHIPLINE_GH_BIN` for tests. They don't share a cache.
   - The 3.2.0 open item "should Address them also offer the push mode" stays open (see Open Questions).

**Part 3: Usage analysis**

> Superseded by [shipline-3-1-0-usage-explorer.md](shipline-3-1-0-usage-explorer.md): rules, modes, Setup > Usage, the scheduler and findings were replaced by an explorer.
8. **Usage index** (UI server and CLI share one module):
   - **Source:** Claude Code session files `<CLAUDE_CONFIG_DIR or ~/.claude>/projects/<encoded>/<sessionId>.jsonl`
     and their subagent files `<sessionId>/subagents/*.jsonl` (attributed to the parent session, marked subagent).
   - **Which sessions:** a session file is matched to a registered repo when its `cwd` is the repo's root, one of
     its current worktrees (`packages/cli/src/registry.mjs` / `worktrees.mjs`), or a `cwd` recorded in any of the
     repo's task manifests' `step_log`. **Once matched, the index records the `repoId` in that session's index file
     permanently**, so removing a worktree (or the worktree being pruned) never drops its sessions from history.
     Unregistered repos are ignored; removing a project from the list hides its sessions from the Usage page but
     keeps the index files.
   - **Per request** it keeps one compact row: `requestId`, timestamp, model, `input_tokens`, `output_tokens`,
     `cache_read_input_tokens`, `cache_creation` split into 5-minute and 1-hour writes, thinking tokens, subagent flag.
     **Thinking tokens** come from `usage.output_tokens_details.thinking_tokens` and are already part of
     `output_tokens`: shown as a part of output, never added to totals or cost, and `null` when the field is missing
     (older files).
   - **Compaction points:** the index records each `compact_boundary` system line (and `isCompactSummary` lines) as
     `{ at, uuid }` per session, for the Context bloat rule.
     **Deduplicated by `requestId`** (falling back to `message.id`): Claude Code writes one line per content block with
     the same usage, and resumed sessions can repeat earlier lines.
   - **Per tool call** (for the rules): tool name, a target (file path for Read/Edit/Write, the command for Bash),
     the result's size as estimated tokens (characters ÷ 4), whether it errored, timestamp.
   - **Incremental:** per session file it stores `{ size, mtime, offset }` and reads only bytes after `offset`
     (complete lines only). A file that shrank or changed `mtime` with a smaller size is re-read from 0.
   - **Storage:** `$SHIPLINE_HOME/usage/index/<sessionId>.json` (rows, tool calls, offsets, cwd, gitBranch, first and
     last timestamps). Written atomically (tmp + rename).
   - **Refresh:** when the Usage page or a task panel asks (`GET` routes refresh first, with a single in-flight
     refresh shared between callers), and every **5 minutes** while the UI server runs. The CLI command refreshes on
     each run.
9. **Attribution to tasks and steps:**
   - `stage.mjs` (templates) gains a **step log** and **session list** in the manifest (see Surface Area). On `start`,
     `step <id>`, `step <id> --skip`, `resume`, `finish` and `abandon`, it appends `{ step, at, session, event, cwd }`
     and adds the session id to `sessions` if missing.
   - **Session id source:** the one `stage.mjs` already uses: `--session <id>`, else `$SHIPLINE_SESSION` (exported by
     the SessionStart hook through `CLAUDE_ENV_FILE`). `cwd` is the checkout root `stage.mjs` resolved (the worktree
     root in a worktree). When the UI server finishes a task (PR merged, or Finish task), it appends
     `{ step: "followup", at, session: null, event: "finish", via: "ui", cwd: <task checkout> }` through the same
     `lib.mjs` helper. Commands that run with no session id are already refused by `stage.mjs`, so a `null` session
     only ever comes from the UI path.
   - A request belongs to the task whose `sessions` contains its session id. If several tasks list that session
     (one session, several tasks in a row), it goes to the task whose step log spans the request's timestamp
     (from its first entry to its `finish`/`abandon` entry, or open-ended).
   - Its **step** is the last step-log entry for that task at or before the request's timestamp.
   - **Tasks without a step log** (started before 3.1.0): attributed per task by the existing session binding
     (`owner`/state files) plus `gitBranch` = task branch and `cwd`; step shown as "—". This is best effort: the owner
     file keeps only the latest session, so older tasks can be partly unattributed (the rest lands in "No task").
   - **Task ↔ chat link:** a chat's record already lists its `task_dirs` (`chatTasks` in `tasks.mjs`); the usage
     routes invert that map to give a task its `chatId` (the most recent chat if several).
   - Everything else in a registered repo goes into that repo's **"No task"** bucket.
   - Attribution runs at query time (manifests change); the index stores only raw rows.
10. **Pricing:** a bundled price table, `packages/cli/src/ui/usage/prices.json`: per model id prefix, USD per
    million tokens for input, output, cache read, cache write 5 m, cache write 1 h, plus an `asOf` date. Values are
    taken from Anthropic's public pricing page at build time. Entries cover the current families (`claude-fable-5`,
    `claude-opus-5`, `claude-sonnet-5`, `claude-haiku-5`) and the previous generation still selectable in Claude Code;
    lookup is a **prefix match on the model id, longest prefix wins**. Cost is always labeled **"API-equivalent"**,
    with the `asOf` date in a tooltip. A model with no entry shows tokens only and "price unknown".
11. **Rules** (the "Rules" mode; also run in both AI modes, whose digest includes them). Each rule is on/off with an
    editable threshold in Setup; defaults:

    | Rule | Fires when | Default |
    | --- | --- | --- |
    | Big tool output | one tool result over N estimated tokens | N = 20,000 |
    | Repeat reads | the same file read N+ times in a session with no Edit/Write to it in between | N = 3 |
    | Cache churn | in a session with at least F cache-write tokens, cache writes exceed cache reads × R | R = 1.0, F = 100,000 |
    | Context bloat | a request whose input + cache read + cache write exceeds N, with no compaction point in that session since the first request over N | N = 150,000 |
    | Retry loop | the same Bash command (exact string, leading/trailing whitespace trimmed) errors N+ times in a session | N = 3 |
    | Premium model on light steps | a model whose id contains a "premium" family name (substring match) used in the listed steps | premium: `opus`, `fable`; steps: `understand`, `pr`, `followup` |
    | Subagent share | in a task of at least F tokens, subagent tokens over S of its total | S = 50%, F = 200,000 |

    Floors (F) are editable thresholds in Setup like the others.

    **Grouping:** Big tool output fires per tool result; Repeat reads per (session, file); Cache churn per session;
    Context bloat per (session, run of requests over N until the next compaction); Retry loop per (session, command);
    Premium model per (task, step, model); Subagent share per task.

    Each flag records: a **stable id** (`<rule>:<sessionId or taskKey>:<first requestId or tool_use id in the group>`),
    rule, session, task/step (if attributed), time, a one-line description, and **tokens at stake** (the tokens of
    the requests or tool results involved, with their request ids). Flags are recomputed on refresh and replaced by
    id, never appended twice. When flags are summed (task line, Usage totals), **each request counts once** even if
    several flags include it.
12. **AI review**, run with `claude -p` (the user's own Claude Code login, as the chat does):
    - **Model:** selectable in Setup, `haiku` (default) or `sonnet`.
    - **Input:** a compact **digest** built from the index, capped at ~30k tokens: per-request tokens, model and step;
      tool calls with sizes and targets; the rule flags; user prompts trimmed to 300 characters each. Never raw
      transcripts, never tool result bodies.
    - **Output:** JSON (via `--output-format json` and a schema in the prompt): ranked `findings[]`
      `{ title, detail, tokensAtStake, session?, step? }` and `suggestions[]` `{ target: "CLAUDE.md" | "rules" |
      "settings" | "workflow", text }`, plus the review's own cost from the `result` event.
    - **Never applies** a suggestion; they are shown only.
    - **Runs in** `$SHIPLINE_HOME/usage/review-cwd/` so its own session is never in a registered repo and never
      indexed. Command: `claude -p --model <haiku|sonnet> --output-format json --tools "" --no-session-persistence`,
      the prompt and digest on stdin, a **3-minute timeout** (killed and recorded as failed). No tools: the digest is
      the only input.
    - **On demand:** "Review usage" on a task (task panel and Usage page) and "Review this period" on the Usage page.
    - **Automatic:** (a) once per task when it finishes, and (b) a **daily digest** over everything new since the last
      one, at most once per 24 h, while the UI runs.
    - **How a finish is detected:** most tasks finish through `stage.mjs finish` in a Claude session, which the UI
      server doesn't see directly. On **each index refresh** (every 5 minutes, and on demand), the scheduler scans the
      registered repos' task manifests and queues every task that is `complete` and not yet in `state.json`'s
      reviewed keys (within the catch-up limits below). Finishes done by the UI server itself (PR merged, Finish
      task) queue the review immediately.
    - **Catch-up on UI start:** reviews finished tasks not yet reviewed (finished in the last 7 days, at most 10) and
      runs the daily digest if more than 24 h have passed.
    - **Concurrency:** one review at a time, queued.
    - **Stored** in `$SHIPLINE_HOME/usage/reviews/tasks/<repoKey>/<taskSlug>.json` and
      `$SHIPLINE_HOME/usage/reviews/daily/<YYYY-MM-DD>.json`.
13. **Modes** (Setup → Usage, per machine, in `ui-preferences.json`):
    - **Off:** numbers only, no flags.
    - **Rules:** numbers + rule flags.
    - **AI review on demand:** Rules + the review buttons.
    - **AI review automatic:** Rules + the buttons + automatic reviews. Selecting it shows a one-line cost note
      ("Runs a Haiku review after each task and once a day; each review's cost is shown").
14. **Usage page** (`#/usage`, sidebar item in Health's old slot; a tab in the mobile tab bar in Health's old slot):
    - **Range:** Today / 7 days (default) / 30 days.
    - **Totals:** input, output, cache read, cache write tokens and API-equivalent $.
    - **Daily trend:** stacked bars per day, stacked by repo (toggle: by model). Hand-rolled SVG, with a visually
      hidden data table for screen readers.
    - **Breakdown:** a table repo → task → step (expandable), plus a by-model table. Sortable by tokens or cost.
      "No task" row per repo. Tasks link to their chat when one exists.
    - **Findings:** rule flags and AI findings in the range, ranked by tokens at stake, each linking to its task;
      suggestions from AI reviews in their own list. Hidden when the mode is Off.
    - **Buttons:** "Review this period" (AI modes), **Export CSV** (the current breakdown in the current range).
    - **Mobile:** stacked layout: totals, trend, findings, then the tables in horizontal scroll.
15. **Task panel line** (every task, every step): "1.2M tokens · $3.40 API-eq · 2 flags", expandable to a per-step
    breakdown and the task's flags; **Review usage** button in AI modes, and the latest review's findings if any.
16. **`shipline usage`** CLI command: refreshes the index and prints totals, by repo and task, and the top 5 findings,
    for `--range today|7d|30d` (default 7d), `--repo <path>` to limit, `--json` for machine output. Rules follow the
    saved mode and thresholds; it never runs an AI review.
17. **Docs:** `docs/usage.md` (Usage page, Maintenance, PR follow-up), README feature list, CHANGELOG 3.1.0.

### Out

- Team or cross-machine usage; any server or sharing.
- Budgets, spend limits, or any rail that blocks a session on usage.
- Applying AI suggestions automatically.
- Sessions in unregistered repos.
- An AI review from `shipline usage`.
- Everything in the 3.2.0 plan's Out list (GitLab/Bitbucket, terminal watching, auto-start, rebase/force-push/resolve/
  approve/merge, tracker posting).
- The run-app / sandbox work and tracker write-back (now unnumbered, later).
- Moving the diagnostics bundle anywhere.

## Surface Area

**Layers:** templates (hook scripts), CLI, UI server, UI.

**Manifest (v2, new optional fields; written only by `stage.mjs` and the UI server's finish path):**

```
step_log: [ { step, at, session /* null only for UI finishes */, cwd,
              event: "start" | "step" | "skip" | "resume" | "finish" | "abandon", via?: "ui" } ],
sessions: [ sessionId ],
followup: { ... }   // as in the 3.2.0 plan
```

Missing fields mean "older task": no migration, no rewrite of existing manifests.

**Shipline home (new):**

```
$SHIPLINE_HOME/usage/
  index/<sessionId>.json
  reviews/tasks/<repoKey>/<taskSlug>.json
  reviews/daily/<YYYY-MM-DD>.json
  state.json            // lastDaily, reviewed task keys, last refresh
  review-cwd/
```

**Preferences** (`$SHIPLINE_HOME/ui-preferences.json`, existing file, new `usage` key):

```
usage: {
  mode: "off" | "rules" | "ai-on-demand" | "ai-auto",      // default "rules"
  aiModel: "haiku" | "sonnet",                               // default "haiku"
  rules: {
    bigOutput:     { on: true, tokens: 20000 },
    repeatReads:   { on: true, count: 3 },
    cacheChurn:    { on: true, ratio: 1.0, minWrite: 100000 },
    contextBloat:  { on: true, tokens: 150000 },
    retryLoop:     { on: true, count: 3 },
    premiumModel:  { on: true, models: ["opus", "fable"], steps: ["understand", "pr", "followup"] },
    subagentShare: { on: true, share: 0.5, minTask: 200000 }
  }
}
```

Validated on POST; invalid values are rejected with 400 and the field name. Broadcast as the existing SSE
`preferences` event.

**API (server-wide, registered next to `/api/health` in `projects.mjs`):**
- `GET /api/usage?range=today|7d|30d` → `{ range, refreshedAt, indexing: { done, total } | null, totals, daily[],
  byRepo[{ repoId, name, totals, tasks[{ slug, title, chatId?, totals, steps{ <step>: totals }, flags }], noTask }],
  byModel[], findings[], suggestions[], pricesAsOf }`. Shared shapes (used by the UI, the CLI's `--json` and CSV):
  - `Totals = { input, output, thinking | null, cacheRead, cacheWrite5m, cacheWrite1h, requests, costUsd | null,
    unknownPriceRequests }` (`costUsd` null when every request is unpriced).
  - `daily[] = { date: "YYYY-MM-DD", byRepo: { <repoId>: Totals }, byModel: { <model>: Totals } }`.
  - `byModel[] = { model, totals: Totals }`.
  - `findings[] = { id, source: "rule" | "ai", rule?, title, detail, tokensAtStake, repoId, taskSlug?, step?,
    sessionId?, at }`.
  - `suggestions[] = { target, text, reviewKey, at }`.
- `GET /api/usage/task?repoId=&slug=` → `{ totals, steps, flags, review | null }`
- `POST /api/usage/review` with `{ repoId, slug }` or `{ period: "today" | "7d" | "30d" }` → `202 { queued: true }`;
  the result arrives as SSE `usage-review`.
- `GET /api/usage/export.csv?range=` → CSV, one row per date × repo × task × step × model:
  `date,repo,task,step,model,input,output,cache_read,cache_write,cost_usd`.
- `GET/POST /api/preferences`: gains `usage`.
- SSE: `usage` (index refreshed; clients refetch) and `usage-review` (`{ key, status: "done" | "failed", error? }`).
- **Removed:** `GET /api/diagnostics`.

**`stage.mjs`:** step-log writes on the listed commands; `pr-feedback` (part 2). Hook scripts stay Node 18.

## Files to Touch

Paths are repo-relative. Part numbers in brackets.

**Templates**
- `packages/cli/templates/shipline/bin/stage.mjs`: **modify.** [3] Append to `step_log` and `sessions` on start, step,
  skip, resume, finish, abandon. [2] `pr-feedback` and the `push` question (3.2.0 plan).
- `packages/cli/templates/shipline/bin/lib.mjs`: **modify.** [3] Step-log and session-list helpers, used by
  `stage.mjs` and `finishTask`. [2] PR helpers, `followup` field, third fixed question (3.2.0 plan).
- `packages/cli/templates/shipline/bin/record-answer.mjs`: **modify.** [2] `answers.push`.
- `packages/cli/templates/claude/skills/shipline-workflow/SKILL.md`, `rules.md`: **modify.** [2] As the 3.2.0 plan.
- `packages/cli/src/known-hashes.json`, `packages/cli/package.json`, `packages/cli/CHANGELOG.md`: **modify.** 3.1.0.

**CLI**
- `packages/cli/bin/shipline.mjs`: **modify.** [3] The `usage` command and its help text.
- `packages/cli/src/usage-cli.mjs`: **create.** [3] `shipline usage`: options, text and `--json` output, using
  `src/ui/usage/`.

**UI server: cleanup [1]**
- `packages/cli/src/ui/diagnostics.mjs`: **modify.** Remove `GET /api/diagnostics`; keep `GET /api/status`.
- `packages/cli/src/ui/log.mjs`: **modify** only to remove the "last n lines" helper if nothing else uses it.
- `packages/cli/src/ui/projects.mjs`: **modify.** Drop the diagnostics route registration; `/api/health` stays.
  [2] start/stop the PR watcher. [3] register usage routes, start/stop the usage scheduler.

**UI server: PR follow-up [2]** — as the 3.2.0 plan's UI-server list: `pr-watch.mjs` (create), `tasks.mjs`,
`chat-routes.mjs`, `chat.mjs`, `sse.mjs` (if needed), `server.mjs`.

**UI server: usage [3]** (new folder `packages/cli/src/ui/usage/`)
- `index.mjs`: **create.** Find session and subagent files for registered repos, incremental parse, dedupe, write
  `index/<id>.json`, single in-flight refresh, progress.
- `attribute.mjs`: **create.** Map rows to repo / task / step / "No task" from manifests' `step_log`, `sessions`,
  and the older-task fallback.
- `prices.mjs` + `prices.json`: **create.** Price table and cost calculation.
- `rules.mjs`: **create.** The seven rules, thresholds from preferences, flags with tokens at stake.
- `review.mjs`: **create.** Digest builder (≤ ~30k tokens), the prompt, `claude -p` run in `review-cwd`, JSON parse,
  queue, storage, automatic triggers (task finish, daily, catch-up).
- `routes.mjs`: **create.** The `/api/usage*` routes, CSV, SSE `usage` / `usage-review`.
- `packages/cli/src/ui/preferences.mjs`: **modify.** The `usage` key: defaults, validation.
- `packages/cli/src/ui/tasks.mjs`: **modify.** [3] Emit a "task finished" signal the review scheduler listens to.
- `packages/cli/src/ui/transcript.mjs`: **modify** only to export `projectsDir` for reuse.

**UI: cleanup [1]**
- `packages/ui/src/pages/health/health-page.tsx`: **delete.** Its worktree, project and machine sections move to
  `maintenance-page.tsx`.
- `packages/ui/src/pages/diagnostics.tsx`: **delete.**
- `packages/ui/src/pages/setup/maintenance-page.tsx`: **create.** Worktrees, Projects, This machine.
- `packages/ui/src/pages/setup/setup-hub.tsx`: **modify.** Hub cards for Maintenance and Usage.
- `packages/ui/src/pages/setup/setup-page.tsx`: **modify.** Render the `maintenance` and `usage` sub-pages.
- `packages/ui/src/lib/routes.ts`: **modify.** Drop `health`; add `usage`; `SetupSub` gains `maintenance` and
  `usage`; `#/health` → `#/usage`.
- `packages/ui/src/components/app-sidebar.tsx`: **modify.** Replace Health and its dot with Usage.
- `packages/ui/src/components/mobile-tab-bar.tsx`: **modify.** Replace the Health tab and dot with Usage.
- `packages/ui/src/app.tsx`: **modify.** Routing; stop computing the sidebar health dot.
- `packages/ui/src/components/banners.tsx`: **modify.** Remove the "drives the Health dot" use of `all`.
- `packages/ui/src/pages/overview/overview-page.tsx`: **modify** only if it imports from the Health page; the
  per-project dot stays.
- `packages/ui/src/lib/api.ts`, `types.ts`, `queries.ts`, `events.ts`: **modify.** Remove diagnostics; [2] PR;
  [3] usage calls, types, SSE events.

**UI: PR follow-up [2]** — as the 3.2.0 plan's UI list: `task-panel.tsx`, `notices.tsx`, `notifications.ts`.

**UI: usage [3]**
- `packages/ui/src/pages/usage/usage-page.tsx`: **create.** Range, totals, trend, breakdown, findings, buttons,
  indexing progress, mobile stacked layout.
- `packages/ui/src/pages/usage/trend-chart.tsx`: **create.** SVG stacked bars + hidden data table.
- `packages/ui/src/pages/usage/breakdown-table.tsx`: **create.** Repo → task → step and by-model tables.
- `packages/ui/src/pages/setup/usage-settings.tsx`: **create.** Mode, AI model, rules with on/off and threshold.
- `packages/ui/src/components/task-panel.tsx`: **modify.** [3] The usage line, step breakdown, flags, Review usage.

**Tests** (`packages/cli/test`)
- [1] `ui/` tests that hit `/api/diagnostics` or the Health routes: **modify** to the new surface.
- [2] As the 3.2.0 plan: `pr-feedback.test.mjs`, `ui/pr-watch.test.mjs`, `fixtures/fake-gh.mjs`,
  `fixtures/gh/*.json` (create); `ui/tasks.test.mjs`, `ui/chat.test.mjs`, `trust.test.mjs` (modify).
- [3] `ui/usage-index.test.mjs`: **create.** Parse, dedupe by `requestId`, subagent files, incremental offsets, file
  shrink, partial last line, unregistered cwd ignored.
- [3] `ui/usage-attribute.test.mjs`: **create.** Step log mapping, one session across two tasks, older-task fallback,
  "No task".
- [3] `ui/usage-rules.test.mjs`: **create.** Each rule fires on its fixture and not on a clean one; thresholds.
- [3] `ui/usage-review.test.mjs`: **create.** Digest cap, prompt runs through `fake-claude.mjs`, JSON parse failure,
  queue, auto triggers, catch-up limits, review session excluded from the index.
- [3] `ui/usage-routes.test.mjs`: **create.** Response shapes, CSV, preferences validation.
- [3] `steps.test.mjs`, `stage-lifecycle.test.mjs`: **modify.** `step_log` and `sessions` writes.
- [3] `cli.test.mjs`: **modify.** `shipline usage` text and `--json`.
- [3] `fixtures/usage/*.jsonl`: **create.** Small session and subagent transcripts covering every rule.
- `ui/preferences.test.mjs`: **modify.** The `usage` key.

**Scripts:** `scripts/a11y.mjs`: **modify.** Cover `#/usage` and Setup → Maintenance / Usage; drop Health.

**Docs**
- `docs/usage.md`: **modify.** Remove Health/Diagnostics; add Usage, Maintenance, PR follow-up.
- `docs/troubleshooting.md`, `docs/accessibility.md`, `README.md`: **modify.** Health references.
- `docs/plans/shipline-3-1-0-verify-run-app.md`, `docs/plans/shipline-3-3-0-tracker-writeback.md`: **modify.**
  Status note "unnumbered, later (2026-12-07)".
- `docs/plans/shipline-3-2-0-pr-followup.md`: **modify.** [2, first commit] Fix the broken header line; release
  3.1.0 on `release/3-1-0`; drop the 3.1.0-verify background link and dependency; "Depends on 3.0.0" becomes
  "Checked against 3.0.0 (2026-12-07)"; Constraints depend on 3.0.0 only; a note "ships in 3.1.0, see
  shipline-3-1-0-cleanup-pr-followup-usage.md".

## Behavior & Edge Cases

**Cleanup**
- An old bookmark to `#/health` lands on Usage. A link to the old diagnostics route returns 404.
- Removing a worktree whose chat is active stays blocked, as on Health today ("End the chat first").

**Usage index**
- **First run with lots of history:** the page shows the totals indexed so far with "Indexing 12 of 40 sessions…"
  and updates over SSE `usage`. Nothing blocks.
- **No Claude projects dir / no sessions:** empty state: "No Claude sessions in your registered projects yet."
- **A malformed line:** skipped, counted, and logged once per file. The last line without a newline is left for the
  next read.
- **A session file deleted by Claude Code's cleanup:** its index entry stays (history is kept); a `missing: true`
  marker is set.
- **Duplicate usage lines** (one per content block, or resumed sessions): counted once per `requestId`, across files.
- **Requests with no `usage`** (synthetic, errors): skipped.
- **Time zone:** days are the machine's local days.

**Attribution**
- A session that worked on two tasks one after another is split at the step-log boundaries.
- A request before the task's first step-log entry in the same session (the request that started it) goes to the
  task's first step.
- A task in a worktree is matched by its worktree path as `cwd`.

**Rules and reviews**
- **Mode Off:** no flags computed or shown; stored reviews stay on disk but aren't shown.
- **Mode changed to AI automatic:** no retroactive run beyond the catch-up limits.
- **`claude` missing or signed out:** the review fails with "Claude Code isn't available"; the button shows the error;
  automatic runs log it and retry at the next trigger. No notice spam.
- **Review JSON invalid:** saved as failed with the raw text trimmed to 2 KB in the log; the button can retry.
- **Usage limit hit during a review:** fails like above; automatic reviews pause until the next daily trigger.
- **Price unknown:** tokens shown, cost "—", totals say "excludes N requests with unknown prices".

**PR follow-up:** as the 3.2.0 plan.

## Constraints

- **Hook scripts stay Node 18.** The usage code lives in the CLI / UI server (Node 20+), no new dependencies.
- **No new UI dependencies** (the chart is hand-rolled SVG).
- **Performance:** incremental reads only; a full index of ~300 MB runs in the background and processes files in a
  stream (no whole-file reads). `GET /api/usage` on a warm index responds within ~2 s.
- **Privacy:** the index stores token counts, tool names, file paths and Bash commands, never message text or tool
  output bodies. The AI review digest includes user prompts trimmed to 300 characters and runs on the user's own
  Claude login. Everything stays in `$SHIPLINE_HOME`.
- **Accessibility:** WCAG 2.1 AA as in 3.0.0; the chart has a text alternative; `pnpm a11y` covers the new pages.
- **Cost:** AI review is opt-in through the mode; each review shows its cost.

## Verification

- **Tests:** the new and updated tests above, using fixture JSONL, `fake-claude.mjs` and a fake `gh`. `pnpm test`,
  the UI typecheck and `format:check` green; CI including Node 18 for the hook scripts.
- **Accessibility:** `pnpm a11y` passes on `#/usage`, Setup → Maintenance and Setup → Usage.
- **Manual (by the user, not required by the plan):** the 3.2.0 manual PR flow on a real GitHub PR.

## Open Questions

- **Plan review** (`shipline-3-1-0-cleanup-pr-followup-usage.review.md`, 2026-12-08): all 6 must-fixes applied (the
  3.2.0 plan cleanup, the session id source, sessions from removed worktrees, how finishes are detected, rule data
  and flag identity, thinking tokens). All optional items folded in (API shapes, price prefixes, `claude -p` flags,
  task ↔ chat link, `/api/status`, the CSV date column, older-task attribution being partial), except splitting
  part 3 into its own release: kept as one release, to revisit only if time slips.
- **Carried from 3.2.0:** should Address them also offer the push mode (for example a "push automatically" toggle)?
  To settle when building part 2.
- **Decided while drafting, for review:**
  - Default mode is **Rules**.
  - `#/health` redirects to `#/usage`.
  - Catch-up limits: tasks finished in the last 7 days, at most 10.
  - Index refresh every 5 minutes while the UI runs; one review at a time.
  - Prompt text trimmed to 300 characters in the digest; digest cap ~30k tokens.
  - Tool result sizes are estimates (characters ÷ 4), labeled as such.
  - Rule defaults in the table above.
  - CSV columns as listed.
  - Usage code in a new folder `packages/cli/src/ui/usage/`; the CLI command in `src/usage-cli.mjs`.
