# Shipline 4.0.0, plan C: Settings layout and use of space on large windows

**Status:** Approved (2026-12-15)
**Release:** inside 4.0.0 (unreleased; branch `release/4-0-0`, uncommitted). Builds **after** plans A and B, which change
the chat page, message list and side panel this plan widens.
**Source:** backlog `docs/plans/shipline-4-0-0-desktop-ui-feedback.md`, items 3 and 4.

## Problem & Goal

The UI was sized for a browser tab and a phone. In a desktop window it wastes most of the screen:

- **Chat:** the text column is a fixed 760px.
- **Settings:** one 768px column (`max-w-3xl`) with every section stacked.
- **Other pages:**
  - Usage and Live review are 1024px (`max-w-5xl`);
  - the overview is 1152px (`max-w-6xl`) with at most 3 cards per row.
- **Sidebar:** a fixed 16rem; it can't be resized.

The user's complaints about Settings:

- everything is in one long scroll;
- the rules & config editor is cramped;
- rows and controls are misaligned;
- the Accounts & tools list looks unpolished.

Goal: Settings reads like a native settings window, and every main page makes good use of a large window. Phone
layouts stay as they are, and the same width rules apply to a large browser window (`shipline ui`).

## Scope

### In

1. **Settings, with a section list on the left** (like macOS System Settings or Claude desktop):
   - Sections: General, Accounts & tools, Shipline rules & config.
   - Each section has its own scroll, with aligned rows (label and description left, control right).
   - The rules & config editor gets the full section width and height.
   - The Accounts & tools rows are polished.
2. **Chat:** the text column grows with the window up to **960px**. Code blocks, diffs, tables and tool output may extend
   to **1200px**.
3. **All projects / overview:** full width up to 1600px, with more and denser cards per row.
4. **Setup pages:** wider forms (up to 1100px), with two columns where a page has independent groups.
5. **Usage and Live review:** up to 1400px. On windows ≥ 1400px, list and detail sit side by side where a page has both.
6. **Sidebar:**
   - **Resizable** by dragging its edge, between 200px and 400px. The width is remembered.
   - **Collapse to icons** (already supported via `collapsible="icon"`) works cleanly in the desktop window, including
     with the macOS traffic lights.
7. **The same rules for the desktop app and a large browser window,** based on window width. Phone layouts are
   unchanged.

### Out

- New Settings content (only the layout changes).
- A user setting for the chat width (fixed rules chosen instead).
- Changing the mobile/phone layouts.
- Redesigning the page content itself (only widths, columns, density and alignment).

## Surface Area

### Settings (`packages/ui/src/pages/settings/settings-page.tsx`)

- **Layout ≥ 768px:**
  - a two-pane layout;
  - a left list, 220px wide, of the three sections, each with an icon and a label, the selected one highlighted;
  - a right pane, scrolling on its own, with up to 880px of content.
- **Below 768px:** the list becomes a top segmented control.
- **The section is in the URL:** `#/settings/general`, `#/settings/accounts`, `#/settings/shipline`. `#/settings` opens
  General. Cmd+, opens the last-used section, remembered in `localStorage`.
- **Rows:** a shared `SettingsRow` component.
  - Label (medium) and description (muted, wrapping) on the left; the control right-aligned on the right.
  - Rows are separated by dividers inside a card.
  - Every row uses the same paddings: 16px vertical, 20px horizontal.
- **Accounts & tools:** each tool is a `SettingsRow` holding:
  - a 32px icon tile and the name;
  - a status line in muted text with a coloured dot (green ok, amber action needed, red failed);
  - the primary action button right-aligned, with the secondary menu (⋯) beside it.

  While a job runs, the row expands below with the progress message, the GitHub device code, and failure details.
  `accounts-list.tsx` keeps its behaviour and only its markup changes; onboarding uses the same rows.
- **Shipline rules & config:**
  - the editor fills the section, `min-height: calc(100vh - header - 160px)`;
  - a sub-tab switch between `config.yml` and `rules.md`;
  - the preview/save bar is sticky at the pane bottom.

### Widths (shared)

- **New file `packages/ui/src/lib/layout.ts`:** one set of named width classes, so pages stop hard-coding `max-w-*`.
  Every page below uses it.
  - `pageWide = 'max-w-[1600px]'` (overview)
  - `pageDetail = 'max-w-[1400px]'` (Usage, Live review)
  - `pageForm = 'max-w-[1100px]'` (Setup)
  - `chatText = 'max-w-[min(960px,100%)]'`, `chatWide = 'max-w-[min(1200px,100%)]'`
- **Chat** (`message-list.tsx`, `chat-page.tsx`):
  - The text column wrapper `max-w-[760px]` becomes `chatText`, used by the transcript, the notices block and the
    bottom block, so they stay aligned.
  - Items that are code blocks, diffs, tables or tool-output cards get a `data-wide` wrapper, allowed to grow to
    `chatWide`, centred on the same axis (negative side margins computed against the column, never wider than the
    scroll box).
  - Plan A's `reserveRight` padding still applies; the wide items respect it.
  - The `max-w-[640px]` empty-state block stays as it is.
- **Overview** (`overview-page.tsx`):
  - `max-w-6xl` becomes `pageWide`;
  - the grid becomes `grid-cols-1 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4`;
  - the cards are denser: about 25% less vertical padding, with the path and the counts on one line where they fit.
- **Setup** (`setup-page.tsx`, `setup-hub.tsx`, the sub-pages):
  - `pageForm`;
  - the hub grid adds `xl:grid-cols-4`;
  - the guardrails and config forms use two columns at ≥ 1200px where their groups are independent. Which groups pair
    up is decided per page in the build, and the builder lists the pairing in the report.
- **Usage** (`usage-page.tsx`, `usage-detail-page.tsx`) and **Live review** (`live-review-list-page.tsx`,
  `live-review-page.tsx`):
  - `pageDetail`;
  - the Live review page shows its list beside the open review at ≥ 1400px;
  - the Usage detail page puts its summary column beside the table at ≥ 1400px.
- **Install wizard and onboarding:** unchanged (they are focused flows).

### Sidebar (`components/ui/sidebar.tsx`, `components/app-sidebar.tsx`)

- **Resize:** dragging the existing `SidebarRail` sets `--sidebar-width`, clamped between 200px and 400px.
  - The width is stored in `localStorage` (`shipline.sidebarWidth`).
  - Double-clicking the rail resets it to 16rem.
  - A click (no drag) still toggles collapse, as today.
  - Keyboard: the rail is focusable; ←/→ resize by 16px.
- **Icon mode in the desktop app:**
  - The 52px title-bar strip stays above the icon rail, so the traffic lights never overlap the icons.
  - The icon rail is 3rem, as today; the traffic lights sit over the strip, not over the rail items.
  - Tooltips show labels in icon mode, as today.

## Files to Touch

**UI (`packages/ui`)**

- `src/lib/layout.ts` — create: the named width classes.
- `src/pages/settings/settings-page.tsx` — modify: the two-pane layout, section routing, last-used section, and the
  rules & config editor sizing with sub-tabs and a sticky save bar.
- `src/pages/settings/settings-row.tsx` — create: the shared `SettingsRow`.
- `src/components/accounts-list.tsx` — modify: the row markup (icon tile, status dot, right-aligned actions,
  expanding job area); behaviour unchanged.
- `src/lib/routes.ts` — modify: the `#/settings/<section>` parsing.
- `src/pages/chat/message-list.tsx`, `src/pages/chat/chat-page.tsx` — modify: `chatText`, and `data-wide` for the wide
  items.
- `src/pages/chat/*` item renderers for code blocks, diffs, tables and tool output — modify: add the `data-wide`
  wrapper. The builder lists the files it touches. Expected: `markdown.tsx` (`src/components/markdown.tsx`),
  `diff-view.tsx`, and the tool-output card component.
- `src/pages/overview/overview-page.tsx` — modify: the width, the grid, card density.
- `src/pages/setup/setup-page.tsx`, `src/pages/setup/setup-hub.tsx`, `src/pages/setup/guardrails-section.tsx`,
  `src/pages/setup/config-form.tsx` — modify: the width, the hub grid, the two-column groups.
- `src/pages/usage/usage-page.tsx`, `src/pages/usage/usage-detail-page.tsx` — modify: the width, side-by-side at ≥ 1400px.
- `src/pages/review/live-review-list-page.tsx`, `src/pages/review/live-review-page.tsx` — modify: the width, list beside
  the review at ≥ 1400px.
- `src/components/ui/sidebar.tsx` — modify: rail drag-to-resize, clamping, the stored width, double-click reset and
  keyboard resize.
- `src/components/app-sidebar.tsx` — modify: icon mode under the desktop title-bar strip.
- `src/index.css` — modify: only if the `data-wide` centring or the sidebar resize cursor needs a rule.

**Checks and docs**

- `scripts/a11y.mjs` — modify, adding these states:
  - Settings at each section (desktop 1440px and phone);
  - the chat at 1920px wide with a code block and a diff;
  - the overview at 1920px;
  - Live review side by side at 1600px;
  - the sidebar resized and collapsed to icons.

  Edit the file without reformatting unrelated lines.
- `docs/plans/shipline-4-0-0-desktop-ui-feedback.md` — modify: mark items 3 and 4 as planned here.

## Behavior & Edge Cases

- **Settings:**
  - Deep links to a section work, and an unknown section opens General.
  - A save in progress in rules & config: switching sections asks "Discard changes?" if unsaved, matching how the
    Setup page treats unsaved changes today.
- **Chat:**
  - A window narrower than 960px plus the sidebar: the column shrinks as today, and the wide items never cause
    horizontal page scroll.
  - Plan A's inline Changes card space is respected.
- **Overview:** with one or two projects, the cards don't stretch to full width (the grid keeps its column sizes).
- **Sidebar:**
  - A stored width outside 200–400px is clamped.
  - On phones, resizing is off (the sheet sidebar as today).
- **Browser:** the same rules by window width. A small browser window looks like today.

## Constraints

- No new dependencies.
- WCAG 2.1 AA:
  - the section list is a `nav` with `aria-current`;
  - the rail resize handle has `role="separator"`, `aria-orientation="vertical"` and `aria-valuenow`/`min`/`max`;
  - focus stays visible.
- Readable line length: chat text never exceeds 960px. Only code, diffs and tables go wider.

## Verification

- **UI:** typecheck, build, `format:check`, and `pnpm a11y` with the new states (0 violations).
- **CLI:** `pnpm test:cli`, unchanged, still passing.
- **Packaged app:** `pnpm desktop:dist`, then `pnpm desktop:smoke`.
- **Manual, in the installed app, on a large display (≥ 1920px) and a laptop (1440px):**
  1. Cmd+, opens Settings with the section list. Each section scrolls on its own and the rows line up. The rules &
     config editor fills the pane, and the save bar stays visible.
  2. In a chat, the text widens up to 960px. A code block and a diff go wider, and nothing scrolls sideways.
  3. All projects shows 4 cards per row at 1920px.
  4. Setup forms use two columns at ≥ 1200px.
  5. Usage and Live review show list and detail side by side at ≥ 1400px.
  6. Drag the sidebar edge: it resizes within 200–400px, and the size survives a relaunch. Collapse it to icons: the
     icons sit below the traffic lights.
  7. In a narrow window and at phone width, the layout looks like today.

## Open Questions

- **Two-column groups on the Setup pages:** which groups pair up is decided per page during the build and reported for
  review. The user can veto pairings in the manual check.
