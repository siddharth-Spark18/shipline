# Live review: Auto mode (3.1.0)

**Status:** Approved

Builds on `docs/plans/shipline-3-1-0-live-review.md` (on demand Live review, built) and `docs/plans/shipline-3-1-0-live-review-layout.md` (two-pane page, built). That first plan settled "on demand only, no background watching". This plan adds a second mode the user chooses: **Auto**, which runs short reviews at checkpoints. **On demand stays the default.**

## Problem & Goal

Today a review only happens when you open a task and ask. A step can go wrong (errors, loops, wasted tokens) without you noticing until much later.

The goal is that with Auto on, Shipline reviews each task by itself at natural checkpoints, saves the result in that task's review, and flags the ones that found a problem.

Success:

- Turn Auto on. A task finishes its Build step.
- Within a minute or two the task's review has a new "[Auto review]" exchange.
- The list shows "Problem found" or "Auto: OK" on that row.
- If a problem was found, the sidebar's Live review item shows a dot until you open that review.

## Scope

**In**

- A global **On demand / Auto** switch on the Live review list page, with an editable daily cap (default $2 API-equivalent).
- Checkpoints, only while Auto is on:
  1. a task's step ends (its status becomes `done`);
  2. a task finishes or is abandoned;
  3. a chat turn ends with an error.

  A task's chat goes to the task's review; a chat with no task goes to its own chat review.
- Every auto run uses Haiku and has a fixed question that asks for a verdict line.
- Checkpoints that fire while that review is busy are queued, and queued ones are merged into one run.
- The cap: auto runs stop for the day once the cap is reached, and start again after local midnight. On demand questions are never blocked.
- Alerts:
  - a "Problem found" or "Auto: OK" badge on list rows;
  - a dot on the sidebar's Live review item and on the phone tab bar's Review tab while any problem is unseen;
  - opening the review marks it seen.

**Out**

- Continuous watching or polling of running tasks.
- "Something looks wrong" heuristics (error bursts, loops, token spikes).
- Browser notifications.
- A per-task Auto override.
- Auto reviews for projects that `sl ui` doesn't have loaded.
- Checkpoints that happened while `sl ui` wasn't running, or while Auto was off. There is no catch-up: switching Auto on does not review the past.
- Keeping the queue across a server restart.
- Any change to on demand behaviour, models, tools or the review page layout (beyond "opening marks it seen").

## Surface Area

- **Server** (`packages/cli/src/ui`):
  - a new auto module;
  - hooks in `projects.mjs` (task events) and `chat.mjs` (turn and chat errors);
  - `live-review.mjs`: an internal ask path for auto runs, verdict parsing, and record fields;
  - routes for the settings.
- **UI** (`packages/ui`):
  - list page controls and row badges;
  - sidebar and tab bar dots;
  - types, api, queries, events.
- **Storage** (`$SHIPLINE_HOME/live-review/`):
  - `settings.json` (new);
  - `auto-spend.json` (new);
  - the per-review record gains an `auto` field.
- **API:**
  - new `GET /api/live-review/settings` and `PUT /api/live-review/settings`;
  - `GET /api/live-review/list` items gain `auto`;
  - new SSE event `live-review-auto`.

## Design

### Settings

- File: `$SHIPLINE_HOME/live-review/settings.json` = `{ "mode": "on-demand" | "auto", "dailyCapUsd": number }`.
  - A missing or invalid file reads as `{ mode: 'on-demand', dailyCapUsd: 2 }`.
  - `dailyCapUsd` must be a finite number from 0.1 to 100. Anything else on PUT is a 400 `bad-request`.
- `GET /api/live-review/settings` returns `{ mode, dailyCapUsd, spentTodayUsd, paused, unseenProblems }`.
  - `paused` is true when `mode === 'auto'` and `spentTodayUsd >= dailyCapUsd`.
  - `unseenProblems` is the number of review records with `auto.verdict === 'problem' && auto.unseen`.
- `PUT /api/live-review/settings` takes `{ mode?, dailyCapUsd? }`. It writes the file atomically (the existing `writeAtomic`) and returns the same body as GET.
  - Switching to `on-demand` clears every queued checkpoint. A run already going finishes.
- After every PUT, and every change to `spentTodayUsd` or `unseenProblems`, the server sends the SSE event `live-review-auto` with the GET body.

### Spend

- File: `$SHIPLINE_HOME/live-review/auto-spend.json` = `{ "date": "YYYY-MM-DD" (local), "usd": number }`. Reading it with another date gives 0, so the count resets at local midnight.
- An auto run's cost is `reviewCost(sessionId)` after the run minus before it (the existing function returns the review session's running total). It is added when the run ends, including when it is stopped, times out or fails. An unknown cost (`null`) adds 0.
- The cap is checked **before** starting an auto run. A run that crosses the cap finishes; later checkpoints that day are dropped, not queued.
- On demand questions never count and are never blocked.

### Checkpoints

Detection lives in a new `packages/cli/src/ui/live-review-auto.mjs`: `createAutoReview({ liveReview })`, returning `{ onTasks(repoId, root, tasks), onChatError(repoId, root, chat), onRunEnd(key), settings, routes }`.

1. **Step ended.**
   - `projects.mjs` already intercepts `ctx.hub.send('tasks', data)`. It also calls `auto.onTasks(id, ctx.root, data.tasks)`.
   - The module keeps, per repo, the last seen `slug → { stepId → status }` map.
   - The first call for a repo after the server starts is only the baseline: no checkpoints.
   - After that, each step whose status turns into `done` (it was anything else, or absent) is a checkpoint: `{ kind: 'step', step: <step name> }`.
2. **Task finished or abandoned.**
   - A slug that was in the previous map and is missing from the new `tasks` list is read from disk with `readTask(root, path.join(tasksDir(root), slug))`. Use the existing helpers that `live-review.mjs` already imports.
   - If its manifest is complete, that is `{ kind: 'finished' }`. If it was abandoned, `{ kind: 'abandoned' }`. If the task can't be read, nothing.
   - A task whose `abandoned` field turns true while it is still listed is also `{ kind: 'abandoned' }`. Report it once.
3. **Chat turn ended with an error.** In `chat.mjs`:
   - (a) where `errorUnseen.add(chat.id)` is called (the chat stopped with an error);
   - (b) where a turn's `result` event is handled, when `event.is_error === true`;

   the chat calls `app.onChatError?.(chat)`. `projects.mjs` sets `ctx.onChatError = (chat) => auto.onChatError(id, ctx.root, chat)`.
   - The target is the task review of the chat's most recent bound task (the basename of its last `task_dirs` entry). If there isn't one, it is the chat's own review.
   - The checkpoint is `{ kind: 'chat-error', chatId }`. If both (a) and (b) fire for the same turn, they become one checkpoint (de-duplicated by chatId within 5 s).

All three do nothing when the mode is `on-demand`.

### Running, queueing and merging

- A checkpoint goes onto a per-review-key queue.
- If that review has no run going (`liveReview.busy(key)`, a new small export), the queue is flushed straight away:
  - every queued checkpoint becomes **one** question (below);
  - the queue is cleared;
  - the run starts with `liveReview.askAuto(target, text)`.
- `liveReview` calls `auto.onRunEnd(key)` after **any** run of that key ends (on demand or auto). If that key's queue is non-empty, mode is auto and the cap isn't reached, the queue is flushed again.
- Before flushing, check the cap. If it has been reached, drop the queue and send `live-review-auto` (so `paused` shows).
- `askAuto(target, text)` in `live-review.mjs` is the same path as `ask` but:
  - the model is `haiku`;
  - it skips the HTTP validation;
  - on a 404 from `resolve` (task or chat gone), it drops silently;
  - if `findClaude()` finds no Claude, it drops silently and writes one log line.

  When it ends, it takes the final assistant text of that run and passes it to the verdict parser.

### The auto question

The question is stored and shown in the conversation as a normal user message. It is this text, with one line per merged checkpoint:

```
[Auto review]
- The <Step name> step just ended.
- The task just finished. / The task was abandoned.
- A chat turn ended with an error (chat <first 8 of chatId>).
Check what happened since the last review: errors, retries, loops, wasted tokens, anything that went wrong or looks risky.
Start your reply with exactly one line: "Verdict: OK" or "Verdict: Problem: <one short line>". Then at most 8 short bullet points.
```

### Verdict

- The first non-empty line of the run's final assistant text is matched with `/^\s*\**verdict:\s*ok\b/i` → `ok`.
- Anything else, including no text at all, a stopped run or a timed-out run, is `problem`. Its summary is:
  - the text after `Verdict: Problem:`, cut to 200 chars;
  - or `No clear verdict` if that line isn't there.
- The verdict is stored in the record as `auto: { at: ISO, verdict: 'ok' | 'problem', summary: string | null, unseen: boolean }`. The summary is null for OK.
  - `unseen` is true for `problem` and false for `ok`.
  - It overwrites the previous `auto`.
- Then `live-review-auto` is sent.

### Seen

- `GET /api/live-review` (the review page's load) sets `auto.unseen = false` when it is true, and sends `live-review-auto`.
- Nothing else clears it.

### UI

**List page (`live-review-list-page.tsx`)**, in the header row:

- A two-option segmented control, "On demand" | "Auto": `role="radiogroup"`, or the existing `ToggleGroup` if `components/ui/toggle-group.tsx` exists.
- When Auto is selected:
  - a "Daily cap $" number input (step 0.5, min 0.1, max 100). It saves on blur or Enter via PUT, and an invalid value shows the field's error and isn't saved.
  - The muted text "Spent today $X of $Y".
  - When `paused`, a muted warning line: "Auto paused: daily cap reached. Starts again at midnight."
- A one-line hint under the control, while Auto is selected: "Reviews each task when a step ends, when it finishes, and when a chat hits an error. Uses Haiku."

**List rows** gain, from `item.auto`:

- `problem`: a destructive Badge "Problem found", with the summary as `title` and as visually hidden text. The row's title is bold while `unseen`.
- `ok`: an outline Badge "Auto: OK".
- `null`: nothing.

**Sidebar (`app-sidebar.tsx`)**: the Live review item shows a small dot when `unseenProblems > 0`, plus visually hidden text "(N problems found)". The phone **tab bar** Review tab does the same.

**Data:**

- A `useLiveReviewSettings()` query (key `queryKeys.liveReviewSettings`) and a `useSaveLiveReviewSettings()` mutation.
- `events.ts` handles `live-review-auto`: it sets that query's data, and refetches the list query if it is loaded.

## Files to Touch

- `packages/cli/src/ui/live-review-auto.mjs`: **create**. Settings and spend files, checkpoint detection, the per-key queue, the auto question text, verdict parsing, the settings routes.
- `packages/cli/src/ui/live-review.mjs`: **modify**.
  - Add `busy(key)` and `askAuto(target, text)`.
  - Call an `onRunEnd(key)` hook (set by the auto module), passing the run's final text and cost delta to the auto module.
  - The record keeps and writes `auto`.
  - `overview` (GET) clears `unseen`.
  - `list()` items carry `auto` (null when absent).
- `packages/cli/src/ui/live-review-routes.mjs`: **modify**. Add `GET` and `PUT /api/live-review/settings`, delegating to the auto module.
- `packages/cli/src/ui/projects.mjs`: **modify**.
  - Create the auto module next to `createLiveReview`.
  - Call `auto.onTasks` in the `tasks` interception.
  - Set `ctx.onChatError`.
  - Clear the queue on shutdown (with `liveReview.stopAll()`).
- `packages/cli/src/ui/chat.mjs`: **modify**. Call `app.onChatError?.(chat)` at the two error points.
- `packages/cli/test/fixtures/fake-claude.mjs`: **modify**. Reply with given text when a test asks (for the verdict tests).
- `packages/cli/test/ui/live-review-auto.test.mjs`: **create**.
  - Settings defaults, validation and PUT.
  - The baseline then a step-`done` transition gives one run, with the expected question.
  - A finished task gives a "finished" line.
  - Merging while busy.
  - The cap drops checkpoints and sets `paused`.
  - The spend date resets.
  - Verdict parsing: OK, Problem, and none.
  - `unseen` is cleared by GET.
  - On demand mode does nothing.
  - A chat error goes to the task review when the chat has a task.

  Use the existing fake claude (`test/fixtures/fake-claude.mjs`) and the helpers in `test/ui/live-review.test.mjs`.
- `packages/ui/src/lib/types.ts`: **modify**. `LiveReviewSettings`; `LiveReviewListItem.auto`; the `live-review-auto` event.
- `packages/ui/src/lib/api.ts`: **modify**. `liveReviewSettings()` and `saveLiveReviewSettings(patch)`.
- `packages/ui/src/lib/queries.ts`: **modify**. `useLiveReviewSettings` and `useSaveLiveReviewSettings`.
- `packages/ui/src/lib/events.ts`: **modify**. The `live-review-auto` handler and the `queryKeys.liveReviewSettings` key.
- `packages/ui/src/pages/review/live-review-list-page.tsx`: **modify**. The mode control, cap, spent and paused text, hint, row badges and bold unseen.
- `packages/ui/src/components/app-sidebar.tsx`: **modify**. The dot on Live review.
- `packages/ui/src/components/mobile-tab-bar.tsx`: **modify**. The dot on Review.
- `scripts/a11y.mjs`: **modify**.
  - Scenario: the list with Auto on, showing the cap, and one row with "Problem found" (write the settings file and a record with `auto` in the fixture).
  - The sidebar dot is visible in it.
- `docs/usage.md`: **modify**. A Live review "Auto mode" subsection: what triggers a run, Haiku, the cap, the badges, and what isn't covered.
- `packages/cli/CHANGELOG.md`: **modify**. A 3.1.0 entry.

## Behavior & Edge Cases

- **Server start:** no checkpoints from the first `tasks` event of each repo; that event is the baseline.
- **Several steps in one event:** each becomes its own line in the one merged question.
- **A step reopened and done again:** that counts as a new checkpoint.
- **Task gone and unreadable:** no checkpoint, no error.
- **Claude not installed:** auto checkpoints are dropped and a log line is written. The settings still save.
- **On demand question while an auto run is going:** the existing 409 `review-busy` applies, as it does today.
- **Auto run while you're on that review page:** it streams in like any answer (same SSE path).
- **Start over** (DELETE) on a review: removes the record, including `auto`, and clears that key's queue.
- **Switching Auto → On demand:** clears the queues; a running auto run finishes and still records its verdict.
- **Cap edits:** raising the cap above today's spend un-pauses straight away; lowering it below pauses.

## Constraints

- No new dependencies.
- Server code: Node 22+ (as the rest of `src/ui`).
- Each auto run uses the existing 10-minute timeout and read-only tools.
- One run per review key stays the rule.
- Accessibility:
  - the mode control is keyboard-operable with a visible label ("Live review mode");
  - the cap input has a label;
  - the dots carry visually hidden text;
  - `pnpm a11y` must pass with zero violations.

## Verification

- `pnpm test`, including the new `live-review-auto.test.mjs`.
- `pnpm build:ui`, the UI typecheck, `pnpm format:check` and `pnpm a11y`.
- Manual check, after restarting `sl ui`:
  1. The list page shows "On demand" selected. Switch to Auto and set the cap to $1.
  2. In a test project, run a task until a step ends. Within about a minute the task's row shows "Auto: OK" or "Problem found", and the review shows the "[Auto review]" exchange.
  3. With a problem found, the sidebar dot shows. Opening the review clears it.
  4. Lower the cap below "Spent today". The paused line appears and the next step end doesn't run.
  5. Switch back to On demand. Step ends no longer start runs.

## Open Questions

- None open. These were picked in drafting and can be changed here:
  - the settings and spend files live in `$SHIPLINE_HOME/live-review/`;
  - the question text;
  - the 200-character summary;
  - the 5-second de-duplication;
  - the cap range is $0.10–$100.
- **Accepted limitation:** checkpoints only cover projects that `sl ui` has loaded, and only while it runs.

## Plan review fixes (2026-12-11)

These override the sections above where they differ.

1. **Chat-error hook, exact places (`chat.mjs`).**
   - **(a) The process stopped with an error:** right after `errorUnseen.add(chat.id)` (about line 576), call `app.onChatError?.(chat)`.
   - **(b) A turn ended with an error result:** in `onLine` (about line 308), in the `if (isResult(event))` branch, after `setBusy(chat, false)`, call `app.onChatError?.(chat)` when `event.is_error === true && !isUsageLimit(event)`.
   - Usage-limit results never count: the review would hit the same limit.
   - The auto module de-duplicates one chat's errors within 5 s, as planned.
2. **Shared helpers.**
   - `live-review.mjs` exports `writeAtomic` (the existing private function, unchanged), `writeRecord` and `recordFile`.
   - The auto module uses `writeAtomic` for `settings.json` and `auto-spend.json`.
   - `resolve` stays private: `askAuto` calls it inside `live-review.mjs`.
3. **Records, model, final text, `onRunEnd`.**
   - **Records:**
     - Every record rewrite in `live-review.mjs` (in `ask` / `askAuto` before the run, and in `finish`) carries over the existing `auto` field.
     - `askAuto` also keeps the record's existing `model`; the run itself uses `--model haiku`.
     - A record that `askAuto` creates for the first time stores `model: 'haiku'`.
   - **Final text:** the run keeps `run.resultText`. When `onLine` sees the `result` event, it stores `ev.result` when that is a string.
   - **Cost:** `run.costBefore = reviewCost(sessionId)` is read **before** the process is spawned. In `finish`, `costDelta = max(0, (reviewCost(sessionId) ?? 0) - (costBefore ?? 0))`.
   - **`onRunEnd`:** `finish` calls `hooks.onRunEnd?.(key, { auto: Boolean(run.auto), text: run.resultText ?? null, costDelta, stopped: Boolean(run.stopped), timedOut: Boolean(run.timedOut) })` for **every** run.
     - The auto module adds `costDelta` to today's spend only when `auto` is true.
     - The verdict is recorded only for `auto` runs.
     - Then the module flushes that key's queue.
   - **Wiring:** `createLiveReview` returns a `hooks` object `{ onRunEnd: null, onReset: null }` that the auto module fills in.
4. **Stop, timeout, reset, async.**
   - **Verdicts:**
     - An auto run the user **stopped** records **no verdict**: the previous `auto` stays as it was.
     - A **timed-out** auto run records `problem` with the summary `The review timed out`.
     - Any other run without a readable `Verdict: OK` line is `problem`, with the summary `No clear verdict`. This covers no result and a Claude error.
   - **Start over:** `reset` calls `hooks.onReset?.(key)` after removing the record, and the auto module clears that key's queue.
   - **`askAuto(target, text)` is async**, like `ask`:
     1. `await refreshIndex()`, then `resolve`.
     2. Any `HttpError` (404 unknown task or chat, 409 busy) or a missing Claude drops the checkpoint. It writes one log line and doesn't throw to the caller.
     3. If the key is busy at that moment, the checkpoint goes back on the queue instead.
   - **Tests:** the test fake (`test/fixtures/fake-claude.mjs`) may need a way to reply with given text (an env var or a script line, whichever it already supports) to test the OK and Problem verdicts. Changing that fixture is in scope. Add it as **modify** to Files to Touch.
