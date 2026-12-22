# Shipline 4.1.0 polish, plan C: sidebar, New chat, chat panel and Usage

**Status:** Approved (2026-12-18)
**Release:** the desktop app 4.1.0.
**Plan set:** C of four (A fixes → B foundation → **C screens** → D Settings and lists). It uses plan B's tokens and
components.
**Source:**
- the approved mockups in `.claude/wireframes/native-polish/`: `sidebar-v1.html`, `new-chat-v2.html`, `usage-v1.html`;
- the design review, `.claude/design-reviews/2026-12-18/design-review.md`.

**The user's picks (verbatim, 2026-12-18):**
> new chat v2, settings v1, sidebar v1, usage v1 with two charts in one row (cost and tokens). for the chat panel, i would
> like our current UI, but in the current there are two points that is it is like an overlay over the chat content and
> also the task steps should be by default visible in the overview tab

**Stakes:** normal: UI screens, plus additive API fields (`previous` on usage; `busy`, `ended` and `lastActive` on chat lists).

## The user's requests (verbatim, 2026-12-18)

> now go ahead and do the review of all the screens we have take screenshots, and everything so that you don't need to go
> again and again and run the app to see see how it looks, we need to do the design review of our app in terms of ui and
> ux, where we can improve , find inconsistencies in the ui, remove stale things not needed, add missing things,

> any other change you think we should do visisually to make our app look better

> yes, please and also on the usage page also i don't like that page, like the chart is too big, like everything feels to
> raw and not polished

> here are my picks
> new chat v2
> settings v1
> sidebar v1
> usage v1 with two charts in one row (cost and tokens)
>
> for the chat panel, i would like our current UI, but in the current there are two points that is it is like an overlay
> over the chat content and also the task steps should be by default visible in the overview tab

**Interview answers this plan set rests on:**
- Everything goes into 4.1.0, in four plans (A fixes, B foundation, C screens, D Settings and lists), built in order.
- All five review groups are in.
- The chat panel stays floating but never overlaps the chat.
- The task steps go at the top of the Overview, and the Task row and tab are removed.
- The Usage charts show cost and tokens per day, with tokens stacked.
- Delete removes the chat and its transcript.
- "Update it" updates legacy installs.
- Sidebar groups are ordered by latest activity.

## Alternatives considered
- **A docked panel column:** offered; the user chose to keep it floating with no overlap.
- **The chat-panel mockups (v1 and v2):** not chosen. Today's UI is kept with two changes.
- **Usage v2 and v3:** not chosen. v1 is used, with two charts.

## Assumptions (to check)
- `explore()` in `cli/src/ui/usage/report.mjs` can compute totals for the period just before the range from the same
  index.
- The trend data has per-day input, output, cache read and cache write tokens (`UsageTrendDay extends UsageTotals`).
- Search over chat titles can run client-side on the chats already loaded for the sidebar.

## Rollback
Revert the commit. The `previous` field is additive and older UIs ignore it.

## Problem & Goal
**Goal:** these four screens match the chosen mockups:
- the sidebar, as in `sidebar-v1`;
- New chat, as in `new-chat-v2`;
- the chat panel: today's UI, with no overlap and with the task steps in the Overview;
- Usage, as in `usage-v1`, with two charts.

Each must work in light and dark, on narrow windows and on the phone layout.

## Scope
**In:** the four screens below, plus the review's panel and New chat fixes:
- the panel open by default;
- Jira compact;
- tab overflow;
- durations;
- two-line rows;
- no panel button in folderless chats until there's a subagent;
- the one-row chat header.

**Out:**
- Settings and lists (plan D).
- The chat-panel mockups (`chat-panel-v1` and `v2` were not chosen).
- Live review layout (plan D).

## Behavior

### 1. Sidebar (`sidebar-v1`) `[06] [13] [45]`
- **Top strip:** in the Electron window (`isDesktop()`, not `isApp()`, R2-2), a search field sits in the title strip,
  to the right of the window buttons (traffic lights). On paired phones and in the browser, search sits at the top of the
  sidebar.
  - Placeholder "Search", with Cmd+K to focus it.
  - It filters chat titles across all groups as you type. Esc clears it.
  - While searching, the groups show only the matching chats, open.
  - In the browser UI, search sits at the top of the sidebar instead.
- **Under the search:**
  - **New chat** (plan B's `soft` variant, with the ⌘N hint on the right).
  - Then the text navigation rows: Open folder…, All projects, Usage, Live review and Settings. The nav keeps the
    All projects "needs you" badge.
- **Chats, grouped:**
  - Each project is a collapsible group: a quiet uppercase label, a chat count on the right, and a chevron.
  - Folderless chats form the group "No folder".
  - **Order:** groups by their most recent chat activity, and chats inside a group by recent activity.
  - **Collapse state:** remembered per group in localStorage (`shipline.sidebar.collapsed`).
  - **The "Chat without a folder…" help text is removed:** the "No folder" group name explains itself.
- **Rows:** about 34px, single line.
  - **Status dot on the left:**
    - accent: working;
    - amber: waiting for you;
    - green: finished with changes;
    - hollow: ended or idle.
  - **The title:** truncated.
  - **Selected:** a tinted background.
  - **Hover:** shows a ⋯ menu with Rename and Delete (plan A's actions).
  - There's no project line under the title any more, since the group says it.
- **Foot:** the theme toggle (moon or sun with "Dark mode" or "Light mode"), as now.
- **Collapsed icon sidebar** `[13]`: unchanged apart from the tooltips from plan B.
- **Vibrancy:** from plan B.

### 2. New chat (`new-chat-v2`) `[06] [15] [17] [19] [45]`
- **Layout:** a narrow page (760px), with the composer top-anchored about 15% from the top. There's no heading, no
  description and no terminal hint.
- **One chip row under the composer:**
  - **The folder chip.**
  - **An uncommitted-changes chip,** when the project has changes: "3 uncommitted changes · View", in amber. View opens
    the Changes view in the panel for the next chat, or the project's Changes in Settings > Project when there's no chat.
    Use whichever the builder can reach without new routes: the panel's Changes view is preferred.
  - **A Jira chip:**
    - not connected or needing sign-in: "Connect Jira", which opens Settings > Accounts & tools;
    - connected: "Pick a Jira ticket", which opens today's ticket picker as a popover above the composer, with the
      same tiles.
- **"Recent in <project>":** a list under the chips of the project's 3 most recent chats. Each row shows a status dot,
  the title and a relative time, and opens the chat. It's hidden when the project has none.
- **The older-install notice** (plan 2 of 4.1.0), when it applies: a single amber line above the composer, with
  Update it and Dismiss, instead of the large card.
- **No folder:**
  - The same layout: the folder chip shows "No folder", and the hint under it reads "Open a folder to work on code".
  - The **Model** chip is shown and works. The folderless start passes the chosen model; mode stays hidden, per the
    review fixes.
  - The recent list is the 3 latest folderless chats.
- **The usage-limit line** (plan A) sits above the composer when active.

### 3. Chat page and panel (today's UI, two changes plus fixes) `[20] [31] [36] [37] [62]`
- **No overlap:**
  - **On wide windows (≥1200px),** the compact Overview card keeps floating at the top right, but the transcript, the
    notices and the composer **always leave room for it**. Their right edge stops 16px left of the card, at every height.
    - The composer is narrower while the card shows; it's no longer full width underneath it.
    - The empty space below the card stays empty (no content under it).
  - **On narrower windows (<1200px),** the card isn't shown by default. The panel button opens it as today's overlay with
    a backdrop, which closes on Esc or a click outside.
- **Open by default:** on wide windows, the compact Overview shows by default in every repo chat. The user's hide choice
  (Cmd+B or the header button) is remembered globally, as `shipline.chat.card`.
- **Task steps at the top of the Overview:** when the chat has a task, the Overview starts with the task block:
  - the task title, with its current step as a chip;
  - the step timeline (today's `StepTimeline`, compact: one line per step with its state; the current step expanded with
    its approvals and PR status);
  - a footer line with the task's usage and a "Live review" link.

  Under it come Changes, Files, Preview, Subagents, Background tasks and Documents. The separate **Task** row and Task tab
  are removed; the expanded panel's wide layout shows the task block with the document beside it, as the Task tab did.
- **Folderless chats:** the panel button is hidden until the chat has a subagent `[43]`.
- **Overview rows:**
  - Subagent and background descriptions may wrap to 2 lines.
  - Durations use `formatDuration`, for example "45s", "12m", "3h 20m", "2d 4h".
  - An agent with no activity for more than 24h, and no running process, shows as "stopped".
- **Tab strip:**
  - When the tabs overflow, the strip scrolls with fade edges, and a ⋯ menu at the right end lists every open tab
    (select or close).
  - The Overview tab is pinned at the left and never scrolls out.
- **One-row chat header:**
  - **Left:** the title (rename via plan A), with the project as a chip.
  - **Right:**
    - a "Running 1m" chip, shown only while busy;
    - "Context 2%", as a small ring with a tooltip;
    - the branch chip;
    - Open in editor (with a tooltip);
    - Live review;
    - ⋯;
    - the panel toggle;
    - the sidebar toggle.

    The panel and sidebar toggles get distinct icons (`PanelRight` and `PanelLeft`).
  - The second header row is removed. "2 agents running" moves into the Overview's Subagents heading, which it already
    shows.
- **Tool rows** (`tool-call.tsx`, `timeline.ts`):
  - **Icon by type:** terminal for Bash, file for Read/Edit/Write, search for Grep/Glob, globe for WebFetch/WebSearch,
    plug for MCP.
  - **Label:** a finished Bash row names its command ("Ran npm test", cut at 60 characters) instead of "Ran a command".

### 4. Usage (`usage-v1`, with two charts) `[09] [57]`
- **Layout:** a wide page (1100px) with a `PageHeader` titled "Usage" and no duplicate heading.
- **Filter bar, one row:**
  - **Range:** segmented Today · 7d · 30d · All.
  - **Project:** a dropdown.
  - **Group by:** a dropdown (Task, Project, Step, Agent, Tool).
  - **Export:** a download icon at the right end, with the tooltip "Export CSV".
- **Headline row:**
  - **API-equivalent cost,** large (text 32/40, 600). An info icon's tooltip says "What these tokens would cost at API
    prices, not a bill. Prices as of <date>."
  - **Beside it:** Tokens and Requests as smaller stats.
  - **Change vs the previous period:** under the cost, a chip such as "↑ 12% vs previous 30 days" (green down, amber up,
    for cost).
    - It's hidden for All, and when the previous period has no usage.
    - For Today, it compares with yesterday.
- **Details:** a line under the headline, "94k in · 47k out · 780k cache read · 117k cache write", in secondary text.
- **Two charts in one row,** in two equal cards:
  - **Cost per day:** bars.
  - **Tokens per day:** stacked bars (input, output, cache read, cache write), with a small legend.

  The chart rules:
  - **Size:** about 170px tall.
  - **Bars:** at most 24px wide with rounded tops, in the accent colour (the token chart stacks four tints of it).
  - **Axes:** small muted labels; dates as "Dec 18"; at most 4 y-axis labels.
  - **Hover:** highlights the same day in both charts, with a tooltip of date, cost and tokens.
  - **Fewer than 3 days with data:** both cards show their totals and "Not enough days for a trend yet" instead of the
    bars.
- **Breakdown list,** titled "By <group>":
  - One row per item, sorted by cost: name (with project in secondary text), a thin share bar (the percentage of total
    cost), cost and tokens.
  - Rows open the task or session page, as today.
  - **"Show all columns"** switches to today's full table (`breakdown-table.tsx`).
- **Empty state:** plan B's `EmptyState`, with a small line illustration, the title "No usage yet", and "Usage appears
  after your first chat."
- **Server:** `explore()` in `cli/src/ui/usage/report.mjs` returns a new `previous` field: the totals for the period of
  the same length just before the range (yesterday for Today, the previous 7 or 30 days), or `null` for All. The UI type
  `UsageReport` gains `previous: UsageTotals | null`.

### Review amendments (round 1, binding where they differ from the text above)
- **Chat list data (R1-1):**
  - **`/api/chats` items gain two fields:**
    - `busy: boolean`, from `chats.busyInfo`;
    - `ended: boolean`, derived the way `chat-routes.mjs` `withStatus` does: `ended` in `sessions.json`, **or** `active`
      with nothing running it (R2-3).
  - **Folderless items gain `lastActive`,** an ISO time from the session's `last_active`. Their list is sorted by it.
  - **Status dot states:** **working** (`busy`, accent), **waiting** (`waiting`, amber), **idle** (hollow), and **ended**
    (hollow, muted).
  - **No "finished with changes" state:** there's no per-chat change data. That's a deliberate trim of the mockup's green
    dot.
  - **Group order:** by the newest `updatedAt` (project chats) or `lastActive` (folderless chats) in each group.
- **New chat v2 keeps today's content (R1-2):**
  - **Under the chip row,** a compact line carries today's `WorktreeNote` states:
    - "This chat gets its own worktree";
    - the blocked message;
    - "Creating a worktree…".
  - **The changes chip** reads "Uncommitted changes · View", with no count, since `NewChatInfo` has only `checkoutDirty`.
  - **Under "Recent in <project>":** today's `UnfinishedTasks` list, with its Resume buttons, titled "Unfinished tasks".
    It's hidden when there are none.
- **The task block keeps every part of today's Task tab (R1-3).** In order:
  1. `TaskNotes` (the abandoned banner and "another session is working on this task");
  2. the title and step chip;
  3. `Answers` (plan, commit and push);
  4. `StepTimeline`, or `LegacyStages` for 2.x tasks;
  5. a footer with `TaskUsage` (its per-step breakdown in a collapsible "Usage" row) and the Live review link.

  **In the header:**
  - The step chip's `onOpenTask` now opens the compact Overview, if it's hidden, and scrolls to the task block.
  - The ticket chip and the "Ended" label stay in the one-row header, after the project chip.
- **The "vs previous" window (R1-4):** the previous window is the range's start minus its length, up to now minus its
  length. That's the same elapsed span: Today at 10am compares with yesterday 00:00–10:00, and 7d compares with the 7
  days before, up to the same clock time.
  - **The same filters and the same tool-mode counting** as `totals` apply.
  - **`selectFacts`** gets an `until` bound.
  - **Tests:** Today, 7d, with a project filter, and All (`previous: null`).
- **The breakdown list keeps drill-down (R1-5):**
  - A row click drills down (regroups with a filter added), as today. A small "Open" icon on the row opens the task or
    session page.
  - **Placed under the filter bar:** the active filter chips with Clear, "Indexing N of M…", and the unpriced-model cost
    note (under the headline).
- **Rows (R1-6):**
  - **Sidebar rows** use a new `SidebarChatRow` (`components/sidebar-chat-row.tsx`). `ChatRow` stays as it is for the
    phone list.
  - **Worktree chats** group under their main project (`mainRepoId`). They show a small branch icon with a tooltip giving
    the branch, and "worktree removed" shows as a crossed branch icon with a tooltip. The step-trail dots don't appear in
    the sidebar.
- **No overlap (R1-7):** this extends the existing reserve (`CARD_RESERVE`, `reserveRight`) instead of adding a new
  mechanism.
  - The reserve becomes 12 + 360 + 16 = **388px**.
  - It applies to every full-width element in the chat column: the notices (including the terminal note while it still
    exists), the message list and the composer wrapper.
- **Panel details (R1-8):**
  - **The expanded wide layout:** the left column holds the task block followed by the Overview rows; the right column
    holds the document.
  - **When a subagent counts as running:** the server's `state` is kept as it is (running while the chat's claude
    process lives), so background subagents keep running after the turn ends (R2-1). The only added rule: an agent
    that isn't finished, with no activity for more than 24h (`lastActivityAt`), shows as "stopped". The "N running"
    counts use the same result.
  - **The context ring** moves to the header, and the composer's indicator is removed.
- **No-folder New chat (R1-9):** it follows the mockup: the heading "What do you want to build?" and "Chat now, open a
  folder when you want files.", above the chip row.
- **Usage edges and paths (R1-10):**
  - **Today:** the two cards show "Today so far" with the day's totals, never "not enough days". For 7d, 30d and All, the
    note shows when fewer than 3 days have data.
  - **Duration formatting:** `packages/ui/src/lib/format.ts` is created with `formatDuration`. It's used by the Overview
    rows and agent tabs; the existing local helpers stay where they are.
  - **Usage tests** go in `packages/cli/test/ui/usage-routes.test.mjs`.
  - **`RowsTable`** keeps its API, because `usage-detail-page.tsx` uses it.

## Files to Touch
- `packages/ui/src/components/app-sidebar.tsx`: modify. Search in the title strip, the nav, groups and the foot.
- `packages/ui/src/components/chat-row.tsx`: unchanged (the phone list keeps it).
- `packages/ui/src/components/folderless-chats.tsx`: modify. Shown as the "No folder" group in the app.
- `packages/ui/src/components/sidebar-search.tsx`: create. The search field, Cmd+K and filtering.
- `packages/ui/src/pages/chat/chat-page.tsx`: modify.
  - The New chat layout (v2).
  - No-overlap reserve.
  - The panel open by default.
  - The usage line.
  - The older-install line.
- `packages/ui/src/pages/chat/no-folder-new-chat.tsx`: modify. The v2 layout, the Model chip and the recent list.
- `packages/ui/src/pages/chat/new-chat-chips.tsx`: create. The changes chip, the Jira chip and the ticket popover.
- `packages/ui/src/pages/chat/recent-chats.tsx`: create. The "Recent in <project>" list.
- `packages/ui/src/pages/chat/ticket-picker.tsx`: modify. Usable inside a popover.
- `packages/ui/src/pages/chat/composer.tsx`: modify. Width that follows the reserve, and the chip row slot below.
- `packages/ui/src/pages/chat/chat-top-bar.tsx`: modify. The one-row header and distinct panel icons.
- `packages/ui/src/pages/chat/tool-call.tsx`, `packages/ui/src/pages/chat/timeline.ts`: modify. Per-type icons and
  command labels.
- `packages/ui/src/components/task-panel.tsx`: modify. The task block at the top of the Overview; remove the Task row and
  tab.
- `packages/ui/src/components/side-panel/overview-list.tsx`: modify. The task block, two-line rows and durations.
- `packages/ui/src/components/side-panel/tab-strip.tsx`: modify. Pinned Overview, fade edges and the ⋯ overflow menu.
- `packages/ui/src/lib/review-panel.ts`: modify. Drop the `task` tab kind, mapping saved `task` tabs to the Overview, and
  the default-open rule.
- `packages/ui/src/lib/format.ts`: create. `formatDuration`.
- `packages/ui/src/pages/usage/usage-page.tsx`: modify. The filter bar, headline, details line, two charts, the
  breakdown list and the empty state.
- `packages/ui/src/pages/usage/trend-chart.tsx`: modify. Compact bars, stacked tokens and shared hover.
- `packages/ui/src/pages/usage/breakdown-list.tsx`: create. Share-bar rows.
- `packages/ui/src/pages/usage/breakdown-table.tsx`: modify. Shown under "Show all columns".
- `packages/ui/src/lib/types.ts`: modify. `previous` on the usage report.
- `packages/cli/src/ui/usage/report.mjs`: modify. `previous` totals.
- `packages/cli/test/ui/usage-routes.test.mjs`: modify. `previous` for each range, with a filter, and null for All.
- `packages/cli/src/ui/projects.mjs`: modify. `busy` and `ended` on `/api/chats` items; `lastActive` on folderless items.
- `packages/cli/test/ui/chat.test.mjs` (or the test that covers `/api/chats`): modify. The new fields.
- `packages/ui/src/components/sidebar-chat-row.tsx`: create. The sidebar's single-line row.
- `packages/desktop/scripts/smoke.mjs`: modify. The Chats "+" is already gone. Its selectors for the sidebar, the New
  chat heading and the Task row change; keep every existing check working.
- `packages/desktop/scripts/screens.mjs`: modify. Capture the new states (task chat Overview with steps, Usage with two
  charts, sidebar search). Isolate `gh` with `GH_CONFIG_DIR` set to a scratch folder (review finding B9).
- `packages/desktop/CHANGELOG.md`: modify.

## Edge cases
- **Search with no matches:** "No chats match", and a Clear button.
- **A group's last chat deleted:** the group disappears.
- **A task chat on a narrow window:** the task block shows when the overlay is opened.
- **A saved `task` tab from before:** it becomes the Overview, with no "item gone" tab.
- **Usage with only cache tokens on a day:** the stacked bar still renders. The cost chart may show $0.
- **The previous period partly before the first recorded usage:** compare only if it has any usage; otherwise hide the
  chip.

## Constraints
- No new dependencies. The charts stay as today's hand-rolled SVG or the library `trend-chart.tsx` already uses.
- The CLI's browser UI gets the same screens, except search placement and vibrancy.

## Verification
- **Automated:** the UI `tsc`, `pnpm format:check`, `pnpm test:cli`, and the desktop smoke and screens scripts.
- **Manual:** compare against the mockups in light and dark. Then:
  - search and collapse groups;
  - New chat with and without Jira and with changes;
  - a task chat's Overview;
  - the window narrower than 1200px;
  - Usage for every range, including All with only one day of data.

## Open Questions
None.

## Review log

### Round 1 (reviewer verdict: changes needed)

| ID | Severity | Finding | Response |
|---|---|---|---|
| R1-1 | major | Status dots and activity ordering lack data | **Fixed:** `busy`, `ended` and `lastActive` added; the dot cut to states the data supports. |
| R1-2 | major | New chat v2 drops `WorktreeNote` and `UnfinishedTasks` | **Fixed:** both kept; the chip has no count. |
| R1-3 | major | The task block drops Task-tab parts; the step chip loses its target | **Fixed:** every part kept; the chip scrolls to the block; ticket chip and Ended stay. |
| R1-4 | major | Previous period compares a partial period with a full one | **Fixed:** the same elapsed span, the same filters, `selectFacts` `until`, tests. |
| R1-5 | major | The breakdown list loses drill-down and notices | **Fixed:** click drills down, with an Open icon; chips, indexing and unpriced notes placed. |
| R1-6 | minor | `ChatRow` is shared; worktree details lost | **Fixed:** a new `SidebarChatRow`; grouping by `mainRepoId`; branch and removed icons. |
| R1-7 | minor | The reserve already exists | **Fixed:** extend to 388px across every full-width element. |
| R1-8 | minor | Panel decisions left to the builder | **Fixed:** wide layout, the stopped rule, the context ring's place. |
| R1-9 | minor | No-folder heading contradicts the mockup | **Fixed:** follows the mockup. |
| R1-10 | minor | Today's chart rule, paths | **Fixed:** "Today so far"; `format.ts`, the test file and `RowsTable` noted. |

### Round 2 (reviewer verdict: changes needed, for R2-1)

The reviewer confirmed every round 1 fix in the plan.

| ID | Severity | Finding | Response |
|---|---|---|---|
| R2-1 | major | The busy-based "running" rule marks working background subagents as stopped | **Fixed:** keep the server's `state`; add only the 24h-inactivity rule. |
| R2-2 | minor | Search placement shouldn't follow `isApp()` | **Fixed:** uses `isDesktop()`. |
| R2-3 | minor | `ended` from `sessions.json` goes stale | **Fixed:** derived the way `withStatus` does (see amendment R1-1, below). |

### Round 3 (reviewer verdict: agree)

The reviewer confirmed all three round 2 fixes in the plan. Stopped. The stakes are normal and the approach is unchanged,
so there was no fresh review.
