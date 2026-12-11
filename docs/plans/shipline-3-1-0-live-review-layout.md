# Live review page: two-pane layout (3.1.0)

**Status:** Approved

Follows `docs/plans/shipline-3-1-0-live-review.md` (approved and built). That plan's behaviour stays as it is: the conversation, the composer, the model picker, Stop, Start over, the routes and the server's review runs. Only the page layout changes, plus one small field on the task usage response.

## Problem & Goal

The Live review page (`#/review/task/<repoId>/<slug>`, `#/review/chat/<repoId>/<chatId>`) has three problems:

- It is one narrow column (`max-w-5xl`), so most of a wide screen goes unused.
- A tall header pushes the conversation down.
- Nothing on the page shows what happened in the task or chat. You have to go to the Usage task page to see it, then come back to ask.

**Goal:** one page that shows what happened next to the conversation, so you can see it and ask about it without leaving.

**Success:**
- On a laptop screen, the steps (with their problems) and the conversation are visible side by side.
- A step can be opened to read its transcript.
- One click on a step or a problem puts a question about it in the composer.

## Scope

**In**
- The two-pane layout on wide screens, and two tabs on narrower ones.
- A "What happened" pane containing:
  - totals and a short breakdown;
  - the step timeline with each step's status, usage and failed calls;
  - each step's transcript, expandable;
  - "Ask about this" buttons.
- A slimmer header.
- A 30-second refresh while the task or chat is running.
- A failed-call count per step from the server (`errors` on step rows).

**Out**
- Any change to how the reviewer answers (prompt, tools, models, runs, storage).
- The Live review list page.
- The Usage pages. They keep their layout; we only reuse their parts.
- Sending a question automatically. "Ask about this" only fills the composer.
- New charts.
- Live per-entry streaming of the session transcript. We refetch every 30 s, nothing faster.

## Surface Area

- **UI:** `packages/ui`, the Live review page, plus reuse of the Usage task/session pieces.
- **Server:** `packages/cli/src/ui/usage/report.mjs`.
  - Step-group rows carry `errors` (failed tool calls), as tool and target rows already do.
  - `taskSummary().steps[]` gains `errors`.
  - The CSV columns don't change. The step CSV stays as it is.
- **API:** `GET /api/usage/task` responses gain `steps[].errors: number`, and `byStep[].errors: number`. The change is additive. No new endpoints.
- **Data model:** no change.

## Layout

### Wide screens (`lg`, 1024 px and up)

- The page uses the full width of the content area; `max-w-5xl` is dropped.
- **Header:** one compact bar across the top, a single row that wraps only if it must. It contains:
  - "← All reviews";
  - the title;
  - the badges (Task/Chat, current step, Running);
  - the project name in muted text;
  - "Open chat" (or "Usage" when there is no chat);
  - the More menu.
- **More menu:** "Start over", and "What it can read". "What it can read" opens a dialog listing the readable paths. It replaces today's inline collapsible.
- **Below the header:** two panes, side by side, each scrolling on its own:
  - **Left, "What happened"** (`flex-1`, min-width 0).
  - **Right, "Ask Claude"** (`w-[clamp(380px,42%,640px)]`, border-left). It holds the conversation (or the starters when empty) and the composer pinned at the bottom.
  - The line "Review cost so far: $X API-equivalent" moves to the composer row, next to the model picker.
- Each pane has a visible heading ("What happened", "Ask Claude"), as `h2`.

### Narrower screens (below `lg`, phone included)

- The same compact header.
- Below it, a two-tab switcher: "What happened" | "Ask Claude". Use the existing shadcn `Tabs` if `components/ui/tabs.tsx` exists. Otherwise use two `role="tab"` buttons with `aria-selected`, plus `role="tabpanel"`.
- One pane shows at a time, full height.
- **Starting tab:**
  - "Ask Claude" when the review already has a conversation (entries exist on load);
  - otherwise "What happened".
- "Ask about this" switches to the "Ask Claude" tab and focuses the composer.
- Touch targets stay `max-md:h-11` / `min-h-11`, as elsewhere.

## "What happened" pane

### Task review

Data: `useTaskUsage(repoId, slug)`.

1. **Totals line.** Tokens · cost · requests · tool calls · **N failed calls**. The count is the sum of `steps[].errors`, shown in the destructive color when it is above 0. Then a link, "Open usage", to `usageTaskHash`.
2. **Short breakdown.** The top 3 agents and top 3 tools by cost, in two compact lists of `label · tokens · cost`. A tool with errors above 0 shows "N failed". Each list ends with "All in Usage →", which links to the Usage task page. Do not reuse the full `RowsTable` here.
3. **Steps timeline.** One item per entry of `steps` (step order, as the server sends them). Each item is a reused collapsible section (see "Reuse" below):
   - title: the step name;
   - detail: `tokens · cost · N requests and tool calls`;
   - plus "· N failed" in the destructive color when `errors > 0`;
   - plus a status marker:
     - **Current**: the step equals `header.step`. It shows a "Running" dot when `header.running` is true.
     - **Done**: any other step.

   Opening an item loads that step's transcript with `useTaskTranscript`, as on the Usage page. Failed tool results are already shown in red by `Transcript`.
4. **"Ask about this"** on each step item. It is a small ghost button in the item's header row, kept apart from the toggle button: not nested inside it, and not toggling the section.
   - It fills the composer with `What happened in the <Step> step?`.
   - On a step with `errors > 0` it fills `Why did <N> tool calls fail in the <Step> step?` instead.
   - It replaces the composer's text only when the composer is empty. Otherwise it puts the question on a new line after the existing text.
   - It never sends.

### Chat review (a chat with no task)

Data: `useSessionUsage(repoId, chatId)`.

- The totals line, with failed calls = the sum of `byTool[].errors`, and the same breakdown.
- Then one collapsible section, "The whole session". It loads with `useSessionTranscript`.
- Its "Ask about this" fills `What happened in this chat?`, or `Why did <N> tool calls fail in this chat?` when there are failed calls.

### States

- **Loading:** skeletons, as on the Usage pages.
- **Error:** an inline destructive Alert with Retry, inside the pane only. The Ask Claude pane keeps working.
- **No usage recorded** (`totals.requests === 0`): the muted text "Nothing recorded for this task yet." No timeline.
- **Indexing in progress** (`indexing` non-null): the same "Indexing N of M sessions…" status line as the Usage pages.

### Live refresh

- While `header.running` is true:
  - the usage query refetches every 30 s;
  - any transcript section that is open refetches every 30 s too.
- When `header.running` is false, there is no polling.
- `header.running` comes from the page data, which already updates (SSE and the end of a run).
- Implementation: add an optional `refetchInterval` argument, the "busy" pattern of `useChatUsage`, to:
  - `useTaskUsage` and `useSessionUsage`, as a trailing `live = false` parameter;
  - `useTaskTranscript` and `useSessionTranscript`, also as a trailing `live = false` parameter.

  The existing callers don't change.

## Reuse

- In `pages/usage/usage-detail-page.tsx`, export `StepSection` and `SessionSection`. Give each two optional props:
  - `live?: boolean`, passed to the transcript hook;
  - `action?: ReactNode`, rendered in the section's header row next to the toggle, outside the toggle button.

  `SectionShell` takes `action` and renders it. Its `h3` keeps only the toggle; the action sits beside it in a flex row. The Usage pages pass neither prop, so they look as they do today.
- `StepSection`'s `detail` stays a string. The new pane builds the status marker and the failed count as separate small elements, passed in through a new optional `badges?: ReactNode` prop, which is rendered after the detail.
- Reuse `fmtCost`, `fmtTokens`, `totalTokens` and `usageLine` from `lib/usage`.

## Files to Touch

- `packages/ui/src/pages/review/live-review-page.tsx`: **modify**.
  - The compact header.
  - The two-pane / tabs layout.
  - "What it can read" moves to a dialog opened from More.
  - The review cost moves to the composer row.
  - The composer gets a `fill(question)` handler, called by the pane.
- `packages/ui/src/pages/review/what-happened.tsx`: **create**. The "What happened" pane: `WhatHappened({ target, header, onAsk })`, with the task and chat variants, the totals line, the breakdown, the timeline and the states.
- `packages/ui/src/pages/usage/usage-detail-page.tsx`: **modify**. Export `StepSection` and `SessionSection`, with the optional `live`, `action` and `badges` props. No visual change on the Usage pages.
- `packages/ui/src/lib/queries.ts`: **modify**. Add an optional `live` parameter (30 s `refetchInterval`) to `useTaskUsage`, `useSessionUsage`, `useTaskTranscript` and `useSessionTranscript`.
- `packages/ui/src/lib/types.ts`: **modify**. Add `steps[].errors: number` to `UsageTaskDetail`. The `UsageRow.errors` comment mentions step rows.
- `packages/cli/src/ui/usage/report.mjs`: **modify**.
  - Step-group rows include `errors`.
  - `taskSummary().steps[]` includes `errors`.
  - CSV columns unchanged.
- `packages/cli/test/ui/usage-routes.test.mjs`: **modify**. Assert `steps[].errors` (and the step row's `errors`) on the task route, using the fixture's failed Bash call.
- `scripts/a11y.mjs`: **modify**.
  - The existing Live review scenarios cover the new layout at desktop and phone sizes.
  - Add a phone scenario that switches to the "Ask Claude" tab.
  - Add one that opens a step section in the "What happened" pane.
- `packages/cli/CHANGELOG.md`: **modify**. One line under 3.1.0 (Live review shows what happened beside the conversation).
- `docs/usage.md`: **modify**. Update the Live review section's description of the page.

## Behavior & Edge Cases

- **Review conversation state.** Typing in the composer, then switching tabs on a phone, keeps the text: the state lives in the page component, not the tab panel.
- **Asking while busy.** "Ask about this" while an answer is streaming still fills the composer; Send stays disabled until the answer ends, as today.
- **Unknown task.** A task with no `steps` (no usage yet) shows the empty text and no timeline, but the starters still work on the Ask side.
- **Task status.** A task whose status is done or abandoned shows no Current marker if `header.step` is null.
- **Errors in two places.** A usage query error doesn't block the conversation. A conversation error doesn't block the pane.
- **Resize.** Crossing the `lg` breakpoint swaps the layouts without losing the composer text or the open sections. The open state of the sections may reset on that swap; that's acceptable.

## Constraints

- No new dependencies.
- Accessibility:
  - the pane headings are `h2`;
  - tabs follow the ARIA tabs pattern;
  - "Ask about this" buttons have accessible names that include the step, e.g. `aria-label="Ask about the build step"`;
  - `pnpm a11y` must pass with zero violations.
- The Usage task and session pages must look and behave exactly as before.

## Verification

- `pnpm test`: the new `usage-routes` assertion, with everything else still passing.
- `pnpm build:ui`, `pnpm typecheck` (or the UI's tsc), `pnpm format:check`.
- `pnpm a11y`, including the new scenarios.
- Manual check, after restarting `sl ui`:
  1. At laptop width, open the calculator task's review. "What happened" is on the left, with its steps and failed-call counts; the conversation is on the right.
  2. Open the build step and read its transcript.
  3. Click "Ask about this" on a step with failures. The composer is filled and not sent. Send it, and the answer streams on the right.
  4. Shrink the window below 1024 px, or use a phone. The tabs appear. A review with a conversation opens on "Ask Claude"; "Ask about this" switches tabs.
  5. On a running task, the totals change within about 30 s without a reload.
  6. A chat review (no task) shows "The whole session".
  7. The Usage task page looks unchanged.

## Open Questions

- None known. The layout details (pane width clamp, the breakdown's top 3, the exact question wording) were picked in drafting. Change them here if you'd like something else.
