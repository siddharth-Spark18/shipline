# Shipline 4.2.0, plan 6: the layout round

**Status:** Approved
**Stakes:** normal (screens, plus a few read-only fields on three existing GET answers; nothing new is written or stored)
**Release:** 4.2.0. Built on `release/4-2-0` after plan 5 (`docs/plans/shipline-4-2-0-checkpoints.md`), which owns the Steps tab and
the Agents & skills page.
**Design:** `.claude/wireframes/app-screens/index.html` and `.claude/wireframes/settings-layout/index.html` (screens 1, 2, 3, 5, 6,
8a, 8b, 8c, 9). The wireframes are the reference for layout, wording and states. Where this plan differs, this plan wins.

## The request

> "i think we can have better usage of space in the settings page... i like the settings sub-sidebar, i am talking about the content"

> "have you seen other screens, where we could improve the layout from taking inspiration or ideas from this ui library ?"

> "i would like a change on the live review task details page also"

> "can we have a tabbed view or some kind of sub-side" (on All projects)

Decisions by the user:

- All of it ships in 4.2.0. The app screens and the settings pages are approved as drawn.
- All projects gets **tabs at the top**: Board, Projects, Needs you. A waiting task is marked on its card.
- Live review details keeps both sides at 1024px and falls back to tabs below that.
- Ideas only from BoardUI: our own shadcn components and palettes, no blue, no tab bar, no glow effects.

## Problem and goal

Settings pages are one narrow column with long scrolling. All projects stacks three lists, so the tasks are far down. The Live review
details page hides what happened behind a button.

**It worked when:**

1. On a 1440px window every settings page listed here is shorter than today, and no text field stretches over the full width.
2. All projects opens on the board, and a waiting task can be seen and opened from there with one click.
3. The Live review details page shows the verdict, the conversation and the checkpoints without a click.
4. Everything works by keyboard and on a phone, in light and dark, with 0 accessibility violations.

## Scope

**In:** All projects; the question card, plan and commit approvals and the permission prompt; the Live review list and details page;
chat age in the sidebar; no zero counts in the side panel; settings: General, Accounts & tools, Tasks & plans, Guardrails, Rules, About &
diagnostics, Phone access; width only for Live review settings, Commands, Allowed commands and Terminal access; the Usage page.

**Out:** Steps and Agents & skills (plan 5); the settings sub-sidebar; dragging cards; a Done column or finished tasks on the board;
new settings; changes to what any control does or saves; new charts; new dependencies.

## Decisions

### 1. All projects

- **Tabs:** Board (default), Projects, Needs you, each with a count (no number at zero). Needs you also has an icon when something waits.
  The tab is in the hash (`tab=projects`, `tab=needs`), so Back and a reload keep it. An unknown value shows Board.
- **Counts:** Board counts the unfinished tasks of all projects, also while filtered. Projects counts projects. Needs you counts waiting
  chats. The project filter sits on the tab row and applies to the Board only.
- **No projects:** no tabs, today's empty state.
- **Board:** one column per built-in checkpoint, always all six, in order. A task sits in the column of its current step. A task at a custom
  step sits in the column of the built-in step before it and names the custom one ("At Release note, after Build"). A task with no
  steps (from Shipline 2.x) sits in Understand.
  - Order in a column: waiting first, then the order the server gives.
  - Card: title, project, type, ticket key when there is one, and "Needs you" with the reason when its chat waits.
  - **Click:** the waiting chat if there is one, else the task's latest chat, else New chat in that project (as today). The card is one
    button with the title as its name.
  - Project filter: a select, shown with two or more projects, kept in the hash (`project=<id>`). An unknown id shows all.
  - Below the width for six columns the board scrolls sideways inside itself. On a phone it is a list grouped by checkpoint, empty
    groups left out.
- **Projects:** today's cards with all their actions. A health problem is written on its card (an older workflow
  too, today only a tooltip), which replaces the Health section.
- **Needs you:** every waiting chat, also those without a task: title, project, checkpoint, reason, Open chat. Empty: "Nothing is waiting
  for you."
- **Data:** `GET /api/overview` gets
  - `needsYou[].task`: `{ repoId, slug, stepName } | null`, from the chat's current `task_dir`. `repoId` is the main project's for a
    worktree chat. A finished or missing task gives null.
  - `tasks[].ticket`: `string | null`, from `manifest.task.key`.
  - `tasks[].chatId`: `string | null`, the most recently active chat bound to the task, worktree chats included and removed worktrees
    left out.
  - `tasks[].steps[].custom`: `true` on a custom step.

### 2. Question card and approvals

- Every option is a full-width row, clickable anywhere, with a radio or a checkbox. Other is a row with its field. With several questions
  there is a Previous button.
- Number keys 1 and 2 also work on the plan and commit approvals. They do nothing while the focus is in a text field.
- The permission prompt gets the same bordered rows without a radio, because choosing one acts at once.
- What is sent, the countdown, Skip and every existing key stay as they are.

### 3. Live review list

Two lines per row, the filters and the mode on one line, "Problem found" as icon and words with its summary. The cost stays the task's or
the chat's own. Only existing data.

### 4. Live review details

- One header row. The ⋯ menu keeps Start over and What it can read.
- **Left:** the verdict card when an Auto review has run, then the conversation; the message box is as wide as the messages. "Ask what
  went wrong" fills the message box and never sends.
- **Right:** What happened, always visible, with its own scroll. The drawer,
  its button and its saved open state go away.
- **Widths,** measured on the page's own container: from 1000px 400px; from 740px to 999px 320px; below 740px the two tabs of today. A
  1024px window with the sidebar open gives 768px.
- **Timeline:** the task's steps in order, custom ones included. Open at first: the current step; without one, the first with errors;
  else none. An open step loads its details with the existing usage request (`StepSection`'s query); closed steps load nothing.
- Usage recorded under a step the task no longer lists is shown at the end under its own name, so the totals always add up.
- Token details is closed at first and holds model requests, tokens and cache numbers.
- A chat without a task has one block, "The whole session".
- If What happened fails to load, only the right side says so, with Retry.
- **Data:** `GET /api/live-review` gets
  - `auto`: the same `LiveReviewAuto | null` as in the list. Opening the page still marks a problem as seen.
  - `header.status`: the same values as the list, from one shared helper so the two can't differ.
  - `header.steps`: `{ id, name, status, custom? }[]` for a task, `[]` for a chat.

### 5. Small touches

- **Sidebar chats** show their age at the right, from `updatedAt`, with the existing `relativeTime` text, with the full date as the
  tooltip. The title still truncates first. The age gives way to the row's menu on hover and focus. It is refreshed once a minute by one
  timer for the whole sidebar.
- **Side panel overview:** Subagents and Background tasks are left out at zero.

### 6. Settings pages

- The content is up to 1040px wide, with one page width for all settings. Two columns appear from 760px of content width by container
  query, else one.
- Laid out as drawn: General (palettes in a row, pairs below), Accounts & tools (cards), Tasks & plans (two cards), Guardrails (a table
  with one radio per column, the other cards beside it), Rules (full-width editor with an outline that jumps to a `##` heading), About
  (two by two, diagnostics and log open), Phone access (switch and address beside the pairing code).
- Every control keeps its label, its value, how it saves and its laptop-only rule. On a phone the Guardrails table becomes one block
  per rail.
- The Rules outline reads the text in the editor and ignores headings inside code fences.

- **Leaving with unsaved changes:** Settings asks first also when you leave through the app's sidebar, search or a shortcut, with the same
  dialog as its own menu (`app.tsx`). Found while checking plan 5.

### 7. Usage

Cost, Tokens and Requests are three tiles. The change chip and its comparison stay as they are (the data exists already). By task rows get a
bar behind them for their share of the cost, with the numbers still written out.

## Files to touch

Server:

- `packages/cli/src/ui/projects.mjs` (modify) - the new `/api/overview` fields
- `packages/cli/src/ui/live-review.mjs` (modify) - `auto`, `header.status`, `header.steps`; the shared status helper

App:

- `packages/ui/src/lib/types.ts` (modify) - the new fields
- `packages/ui/src/lib/routes.ts`, `packages/ui/src/app.tsx` (modify) - `tab` and `project` in the All projects hash
- `packages/ui/src/lib/time.ts` (create), `packages/ui/src/pages/chat/recent-chats.tsx` (modify) - `relativeTime` moves here, so the
  sidebar and recent chats use the same one
- `packages/ui/src/components/page.tsx` (modify) - a `settings` width (1040px)
- `packages/ui/src/pages/overview/overview-page.tsx` (modify) - tabs, Projects tab, health on the card
- `packages/ui/src/pages/overview/task-board.tsx`, `needs-you.tsx` (create)
- `packages/ui/src/pages/chat/question-card.tsx`, `permission-card.tsx`, `decision-dock.tsx` (modify)
- `packages/ui/src/components/choice-rows.tsx` (modify) - the bordered row, with an optional radio or checkbox
- `packages/ui/src/pages/review/live-review-list-page.tsx`, `live-review-page.tsx`, `what-happened.tsx` (modify)
- `packages/ui/src/pages/review/review-timeline.tsx` (create)
- `packages/ui/src/pages/usage/usage-page.tsx`, `usage-detail-page.tsx`, `breakdown-list.tsx`, `breakdown-table.tsx` (modify) - tiles, bars;
  the step body shared with the timeline
- `packages/ui/src/components/sidebar-chat-row.tsx`, `app-sidebar.tsx`, `side-panel/overview-list.tsx` (modify)
- `packages/ui/src/pages/settings/settings-page.tsx`, `settings-row.tsx`, `project-settings.tsx` (modify)
- `packages/ui/src/pages/setup/appearance-card.tsx`, `config-form.tsx`, `guardrails-section.tsx`, `other-fields.tsx`, `machine-setup.tsx`,
  `allowed-commands.tsx`, `maintenance-page.tsx`, `phone-access.tsx` (modify)
- `packages/ui/src/pages/settings/rules-outline.tsx` (create)
- `packages/ui/src/components/accounts-list.tsx`, `git-identity-fields.tsx`, `packages/ui/src/pages/chat/notification-settings.tsx`,
  `packages/ui/src/pages/review/live-review-settings.tsx` (modify) - only the layout

Checks and docs:

- `packages/cli/test/ui/live-review.test.mjs` (modify), `packages/cli/test/ui/overview.test.mjs` (create)
- `scripts/a11y.mjs`, `scripts/a11y-fixture/**`, `packages/desktop/scripts/screens.mjs`, `packages/desktop/scripts/smoke.mjs` (modify) - new
  selectors and states
- the changelog, and the user docs that describe these screens (modify)

## Edge cases

- **A waiting chat whose task is finished or gone** is only in Needs you, without a checkpoint.
- **Two chats of one task waiting:** the card shows the reason of the most recent one and "2 chats waiting". Both are in Needs you.
- **Two tasks with one title** differ by project and ticket.
- **A project that can't be read** still shows on Projects with its message; its tasks are left out, as today.
- **An older server answer** without the new fields (a phone page open during an update): the fields are treated as null.
- **Long titles, project names and ticket keys** wrap or truncate inside the card, never widen a column.
- **A task moving column while the page is open** follows the existing refresh. Keyboard focus stays on the card.
- **Reduced motion:** no new animation without its off switch.

## Security

- **Entry points:** none new. Two existing GET routes return more fields, to those who can already call them.
- **New data:** a ticket key, chat ids, step names and a verdict of projects and chats the caller already sees in the same or a sibling
  answer. Nothing from files or transcripts beyond the verdict line the list already shows.
- **Rendering:** titles, ticket keys, headings and summaries are text, never HTML. The hash values `tab` and `project` are matched
  against known values.
- **Unchanged:** laptop-only controls stay laptop only, checked on the server.

## Verification

1. **Automated:** the overview fields (chat with a task, without one, in a worktree, finished task, ticket, custom step, latest chat);
   the review fields (verdict, each status the same as in the list, steps, a chat without a task). All existing tests, type check, format.
2. **Screens:** every screen in its wireframe states, light and dark, at 1440, 1024 and 390px, compared with the wireframe by looking.
3. **Accessibility:** `scripts/a11y.mjs` with 0 violations on every changed page; keyboard only through the board, question card, guardrails
   table and timeline.
4. **Smoke test** in the built app.
5. **By hand:** answer a real question, a plan approval and a permission prompt with the mouse and with the keys.

## Order of work

1. Server fields and their tests.
2. All projects.
3. Live review list and details.
4. Question card and approvals, small touches.
5. Settings pages, then Usage.
6. Checks, screenshots, changelog, local commit.

## Alternatives

- **A projects sub-sidebar on All projects:** takes about 200px from the board. The user chose tabs.
- **Needs you as a line above the board:** replaced by the tab and the mark on the card.
- **Tabs on the review page at 1024px:** the user prefers both sides.

## Rollback

Each step is its own set of files. Reverting the commit brings back today's screens; no stored data changes.

## Open questions

None.
