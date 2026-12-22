# Shipline 4.1.0 polish, plan B: visual foundation

**Status:** Approved (2026-12-18)
**Release:** the desktop app 4.1.0.
**Plan set:** B of four (A fixes → **B foundation** → C screens → D Settings and lists). It builds on A.
**Source:**
- the design review §3 (inconsistencies) and §8 (visual polish), in `.claude/design-reviews/2026-12-18/design-review.md`;
- the approved mockups in `.claude/wireframes/native-polish/`, whose shared tokens and components are in `tokens.css` and
  `shared.css`.

**Stakes:** normal: UI tokens, components and styling, plus window vibrancy; no data changes.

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
- **A new component library:** rejected. Keep shadcn and edit it.
- **Per-screen restyling without shared components:** rejected. That is how today's inconsistencies happened.

## Assumptions (to check)
- Electron 45 supports `vibrancy: 'sidebar'` with a transparent `backgroundColor` on macOS, without breaking the opaque
  main area.
- Tailwind v4 (the version `packages/ui` uses) allows the custom utilities and the `focus-visible` styles described.

## Rollback
Revert the commit. There's no data or migration.

## Problem & Goal

The app looks raw:
- **Colour and borders:** a heavy dark accent everywhere, thick focus rings, and boxes inside boxes.
- **Inconsistent patterns:** type sizes, empty states, save patterns, button alignment and casing all vary from page to
  page.
- **Not native:** it doesn't feel like a Mac app.

**Goal:** one set of tokens and shared components that every screen uses. Plans C and D then restyle the screens on top
of it.

## Scope

**In:** the tokens, the shared components and the app-wide rules below, plus applying them to existing shared UI
primitives (`components/ui/*`).

**Out:**
- Per-screen layouts (plans C and D).
- New features.
- Changing the palette set: Classic, Graphite, Ink, Sage and Mocha all stay, and Mocha stays the default.

## Behavior

### Tokens (`packages/ui/src/index.css`, every palette, light and dark)
- **New tokens:**
  - `--warning` and `--warning-foreground`. Amber: Mocha light `#a8650c` / dark `#e0a84a`, with equivalents chosen per
    palette for contrast.
  - `--diff-add-bg`, `--diff-del-bg`, `--diff-add-fg`, `--diff-del-fg`. Mocha light `#d7f0dc` / `#f8d9d6`, dark `#173a22` /
    `#43201d`.
  - `--surface-raised`: a card one step lighter than the background in dark mode, the same as the card in light.
- **Contrast:** every new colour must reach WCAG AA contrast for text, checked against the palette backgrounds.
- **Using them:**
  - Notices that are warnings, not errors (usage limit, "Chat stopped", the older install, uncommitted changes), use
    `--warning`.
  - `--destructive` is kept for real errors and destructive actions.
  - `diff-view.tsx` uses the diff tokens.

### Type scale (Tailwind utilities in `index.css`)
| Class | Size / weight | Used for |
|---|---|---|
| `text-page-title` | 20/28, 600 | The page heading (one per page) |
| `text-section-title` | 15/22, 600 | Section headings |
| `text-body` | 14/20, 400 | Body text |
| `text-secondary` | 13/18, 400, muted | Help text, metadata |

- **Numbers:** `tabular-nums` on every number shown for comparison: usage stats and tables, durations, counts and badges.
- **Monospace:** only for code, commands, paths and diffs, never for tab names or labels.

### Accent use
- **One solid primary per screen:** the screen's main action, for example Send, Create or Save.
- **Lighter New chat button:** the sidebar's New chat uses the new `variant="soft"` (a tinted background with
  accent-coloured text).
- **Selected states:** selected segments in segmented controls and selected chips use a tinted background (`bg-accent`)
  with medium text, not the solid primary.
- **New button variant:** `soft` in `components/ui/button.tsx`. The existing variants keep their names.

### Focus
- **Every focusable primitive:** button, input, textarea, select trigger, toggle, tabs, checkbox, switch, dropdown items
  and the custom option rows in the permission and question cards.
- **The ring:** `focus-visible` only, `outline: 2px solid var(--ring)` at 60% opacity, with a `2px` offset.
- **Removed:** the thick `ring-[3px]` focus styles.
- **Mouse clicks show no ring.**

### Borders and surfaces
- **Cards:** cards keep a 1px `--border`.
- **Groups inside a card or section:** a `bg-muted/40` tint and spacing, never a nested bordered card. That gives a new
  `SettingsGroup` look, used by plan D.
- **Dashed boxes are gone:** they're replaced by the `EmptyState` component.
- **Dark mode:** cards use `--surface-raised` instead of relying on the border.

### Shared components (create in `packages/ui/src/components/`)
- **`page.tsx`:** `Page` and `PageHeader` set one page width rule for every page.
  - `Page({ width: 'narrow' | 'wide' })`: narrow is 760px for forms and New chat; wide is 1100px for lists and
    dashboards. Both are centred, with 24px side padding.
  - `PageHeader({ title, description?, actions? })` uses `text-page-title`.
  - **The app header's title:** it stays in the window's title row. A page that shows the same text as its `PageHeader`
    hides the app-header title.
- **`empty-state.tsx`:** `EmptyState({ icon | illustration, title, description?, action? })`.
  - Centred, with a 48px muted icon or a small line illustration (reusing the onboarding SVG style), a `text-body` title
    and an optional button.
- **`save-bar.tsx`:** `SaveBar({ dirtyCount, onSave, onDiscard, saving })`.
  - It sticks to the bottom of the content and shows **only** when `dirtyCount > 0`: "2 unsaved changes · Discard ·
    Save" (Save is the primary).
  - It slides up in 150ms.
- **`icon-button.tsx`:** `IconButton({ label, icon, ... })` renders a ghost button and always wraps it in a `Tooltip`
  with `label`, and sets `aria-label`.
  - Every icon-only button in `pages/` and `components/` moves to it: chat header, panel, sidebar, composer, cards and
    menus.

### Buttons and text
- **Button groups:**
  - Dialogs and forms: right-aligned, primary last.
  - Inline cards and notices: left-aligned under the text, with no extra indent.
  - Never vertical stacks, except on the phone.
- **Text:**
  - Sentence case for every button, label, heading and menu item ("Open folder…", "New chat", "Allowed commands").
  - A real ellipsis `…` on items that open a dialog or picker.
  - Field labels are sentence case ("Test", "Lint", "Build", "Dev server").

### Motion
- **Transitions:** 150–200ms ease-out on panel open, expand and collapse, tab switches, menus and popovers, toasts and
  the save bar.
- **Loading:** a `Skeleton` (`components/ui/skeleton.tsx`, already present) for lists and panel views while loading,
  instead of blank space.
- **Reduced motion:** all of it is off under `prefers-reduced-motion: reduce`.

### Native macOS
- **Window:** `packages/desktop/src/main.mjs` creates the main window with `vibrancy: 'sidebar'`,
  `visualEffectState: 'followWindow'` and `backgroundColor: '#00000000'`. The onboarding window stays opaque.
- **UI:**
  - The sidebar's background becomes translucent in the app (`--sidebar` at about 70% alpha, with
    `backdrop-filter: none`, since the window provides the blur). The body and main area stay opaque, using
    `--background`.
  - This applies only when `isDesktop()` and the platform is macOS; a `desktop-vibrancy` class is set on `<html>`.
- **Scrollbars:** thin overlay scrollbars, 6px, shown on hover or while scrolling, through CSS `scrollbar-width: thin`
  and `::-webkit-scrollbar` styles.

### One composer look
- **The shell:** `Composer`'s shell (rounded card, chips row, round send button) becomes `ComposerShell` in
  `pages/chat/composer.tsx`.
- **Live review:** Live review's input (`pages/review/live-review-page.tsx`) uses `ComposerShell`, with its model as a
  chip and the round send button, instead of the text "Send" button.

### Review amendments (round 1, binding where they differ from the text above)
- **Vibrancy (R1-1, R1-2):**
  - **Under `html.desktop-vibrancy` only,** `html` and `body` are transparent. The opaque main area comes from
    `SidebarInset`, which is already `bg-background`, and from any full-page route outside it. The onboarding window, the
    browser UI and the phone stay opaque.
  - **The bridge gains:**
    - `platform: string`, from `process.platform` in preload; the class needs `darwin`;
    - `setNativeTheme(mode: 'light' | 'dark' | 'system')`, which sets `nativeTheme.themeSource` in `main.mjs`, so the
      vibrancy material follows the app's theme. The UI passes next-themes' `theme`, the user's setting, whenever it
      changes, and never `resolvedTheme`. System maps to `themeSource = 'system'`, so `prefers-color-scheme` keeps
      following macOS (R2-1).
  - **Below the mobile breakpoint** (768px; the window's `minWidth` is 720), where the sidebar renders as a Sheet, the
    Sheet stays opaque.
- **Type scale (R1-3):** `text-secondary` is taken by the colour utility, so the fourth class is **`text-meta`** (13/18,
  muted colour). It and the other three are defined with Tailwind v4 `@utility`, carrying both size and colour, not via
  `--text-*` theme keys.
- **Focus (R1-4):**
  - **The global unlayered `:focus-visible` outline in `index.css` stays as it is:** 2px `--ring`, 2px offset, 3:1
    against every palette.
  - **The change** is to remove every `focus-visible:ring-*` box-shadow (`ring-3`, `ring-[3px]`, `ring-2`, `ring-1`, and
    `ring-ring/50`) from `components/ui/*`. That includes `radio-group`, `scroll-area`, `resizable` and `sidebar`, so
    only the single outline remains.
  - **No opacity change.**
  - **Text inputs and textareas** still show the ring on mouse focus, which is the browser's `:focus-visible` behaviour.
    That's correct and stays.
- **Amber (R1-5):**
  - **`--warning` aliases the existing `--enf-warn`,** #8f5700 light (about 5.6:1) and #f0b452 dark, per palette. There's
    no new hue.
  - **`--warning-bg`** is a tint for warning notice backgrounds, checked so `--warning` text on it is at least 4.5:1.
  - **`--warning-foreground` is dropped.** Warning text uses `text-warning` on `bg-warning-bg`.
  - **Plan A's amber notices** use these tokens.
  - **Verification adds `pnpm a11y`.**
- **IconButton (R1-6):**
  - **Composition:** `IconButton` is `forwardRef`. It renders `<Tooltip><TooltipTrigger asChild><Button ref {...rest}
    aria-label={label} /></TooltipTrigger></Tooltip>`. So `<DropdownMenuTrigger asChild><IconButton …/></...>` passes
    the trigger's props and ref through to the real button.
  - **Existing wrappers:** any existing `Tooltip` around a migrated button is removed.
  - **Labels are kept** where the smoke and screens scripts select them: "Show panel", "Hide panel", "Light mode", "Dark
    mode", "New chat". The scripts are updated wherever a label changes.
- **`--surface-raised` is dropped (R1-7):** dark cards already use `--card`.
- **Dashed boxes (R1-8):** the rule covers empty states only. `stage-dots`, `image-viewer` and the task note keep their
  dashed styles. Plans C and D replace the empty states on their own screens.
- **Scope of the passes (R1-9):**
  - **B changes** the primitives, the new shared components, and these shared surfaces: the chat header, composer,
    permission, question and project cards, decision dock, dialogs and toasts.
  - **Elsewhere,** plans C and D adopt `IconButton`, sentence case and `EmptyState` on their screens. B doesn't sweep the
    whole tree.
- **Checks B can't rely on (R1-10):**
  - **Vibrancy** is checked by hand in the running app; Playwright screenshots don't capture it.
  - **`ComposerShell`** has a generic `chips` slot. Live review passes its own `ReviewModel` dropdown as a chip there.

## Files to Touch
- `packages/ui/src/index.css`: modify. Tokens, type scale, focus, scrollbars, vibrancy class, motion and
  reduced-motion.
- `packages/ui/src/components/ui/button.tsx`, `input.tsx`, `textarea.tsx`, `select.tsx`, `toggle.tsx`,
  `toggle-group.tsx`, `tabs.tsx`, `checkbox.tsx`, `switch.tsx`, `dropdown-menu.tsx`, `card.tsx`, `dialog.tsx`,
  `sheet.tsx`, `tooltip.tsx`, `badge.tsx`: modify. The focus ring, the `soft` variant, surfaces and motion.
- `packages/ui/src/components/page.tsx`, `empty-state.tsx`, `save-bar.tsx`, `icon-button.tsx`: create.
- `packages/ui/src/components/diff-view.tsx`: modify. Diff tokens.
- `packages/ui/src/pages/chat/composer.tsx`: modify. Extract `ComposerShell`.
- `packages/ui/src/pages/review/live-review-page.tsx`: modify. Use `ComposerShell`.
- `packages/ui/src/pages/chat/permission-card.tsx`, `question-card.tsx`: modify. Option-row focus style.
- `packages/ui/src/main.tsx` or `packages/ui/src/app.tsx`: modify. Set the `desktop-vibrancy` class.
- `packages/desktop/src/main.mjs`: modify. Vibrancy and a transparent window background (main window only).
- **Shared surfaces** (`IconButton`, sentence case and ellipsis, per R1-9): modify.
  - `packages/ui/src/pages/chat/chat-top-bar.tsx`, `composer.tsx`, `permission-card.tsx`, `question-card.tsx`,
    `project-card.tsx`, `decision-dock.tsx`.
  - `packages/ui/src/components/ui/dialog.tsx`, `sonner.tsx`.
  - Other screens are left to plans C and D.
- `packages/desktop/CHANGELOG.md`: modify.

- **Added in review:**
  - `packages/ui/src/components/ui/radio-group.tsx`, `scroll-area.tsx`, `resizable.tsx`, `sidebar.tsx`: modify. Remove
    the box-shadow rings.
  - `packages/desktop/src/preload.cjs`: modify. `platform` and `setNativeTheme`.
  - `packages/ui/src/lib/desktop.ts`: modify. Types for `platform` and `setNativeTheme`.
  - `packages/desktop/scripts/smoke.mjs`, `packages/desktop/scripts/screens.mjs`: modify, only where a label changes.

## Edge cases
- **Palettes other than Mocha:** each gets its own warning and diff tokens checked for contrast; none may be left
  undefined.
- **Vibrancy unavailable or "Reduce transparency" on:** macOS renders an opaque sidebar by itself. The CSS falls back to
  an opaque `--sidebar` under `prefers-reduced-transparency: reduce`.
- **The CLI's browser UI:** it gets the tokens, components, focus and type scale, but no vibrancy.

## Constraints
- No new dependencies.
- Shadcn components stay shadcn; they are edited, not replaced.
- Any colour contrast regression is a bug.

## Verification
- **Automated:** the UI `tsc`, `pnpm format:check`, `pnpm test:cli` (unchanged), the desktop smoke test and `pnpm a11y`.
  `scripts/a11y.mjs` covers Mocha and Graphite.
- **Manual contrast check:** `--warning` on `--warning-bg` for Classic, Ink and Sage.
- **Visual:**
  - Run `pnpm desktop:screens` and compare every screen in light and dark.
  - Tab through the chat, Settings and a dialog to check the focus ring.
  - Switch palettes in Settings > General to check the warning and diff colours.

## Open Questions
None.

## Review log

### Round 1 (reviewer verdict: changes needed)

| ID | Severity | Finding | Response |
|---|---|---|---|
| R1-1 | major | With the body opaque, the vibrancy never shows | **Fixed:** `html` and `body` are transparent under the class; `SidebarInset` stays opaque. |
| R1-2 | major | The vibrancy material follows the system theme | **Fixed:** `setNativeTheme` and the `platform` bridge; the mobile Sheet stays opaque. |
| R1-3 | major | `text-secondary` collides with the colour utility | **Fixed:** `text-meta`, defined with `@utility`. |
| R1-4 | major | The focus section doesn't match the code | **Fixed:** keep the global outline, remove the box-shadow rings everywhere, no opacity, correct claim about mouse focus. |
| R1-5 | major | The amber fails AA, and an amber token exists | **Fixed:** alias `--enf-warn`, add `--warning-bg`, add `pnpm a11y`. |
| R1-6 | major | `IconButton` breaks `asChild` triggers | **Fixed:** a `forwardRef` contract; script labels kept. |
| R1-7 | minor | `--surface-raised` duplicates `--card` | **Fixed:** dropped. |
| R1-8 | minor | The dashed rule is too broad | **Fixed:** empty states only. |
| R1-9 | minor | The passes are open-ended | **Fixed:** B covers primitives and shared surfaces; C and D adopt on their screens. |
| R1-10 | minor | Vibrancy can't be screenshot; Live review chip | **Fixed:** a manual check; a `chips` slot. |

### Round 2 (reviewer verdict: changes needed, for R2-1 only)

The reviewer confirmed every round 1 fix in the plan itself.

| ID | Severity | Finding | Response |
|---|---|---|---|
| R2-1 | major | Passing `resolvedTheme` pins System to one appearance | **Fixed:** pass `theme`; System maps to `'system'`. |
| — | minor | Files to Touch still listed the tree-wide passes | **Fixed:** names the shared-surface files only. |
| — | minor | `pnpm a11y` missing from Verification; it covers only 2 palettes | **Fixed:** added, with a manual check for the other three. |

**Stopped:** the reviewer said that once R2-1 is fixed, the rest is minor only. The stakes are normal and the approach
didn't change, so there was no fresh review.
