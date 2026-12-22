# Shipline 4.2.0: a two-line chat header

**Status:** Approved
**Stakes:** normal (UI only)
**Release:** 4.2.0. Built together with `docs/plans/shipline-4-2-0-branch-changes.md`, after plan 3 and before plan 4.

## The request

> "also there are two collapse buttons on the task header which is confusing, we need to do something about it and also we need to make the header two lines so we can show content in better way and spacious and a better layout"

The user chose layout A (title on top), the sidebar button moved to the far left, and the panel's own hide button removed.

## Problem

`ChatTopBar` is one 48px row with up to 13 items. The title is cut first. "Toggle the sidebar" and "Show/Hide panel" sit side by
side at the right end with mirrored icons, although the sidebar is on the left; the open panel has a second Hide button. On a
390px phone, the "Plan ready" pill pushes "Show panel" off screen.

## Success criteria

1. One button for the sidebar, at the header's far left. One button for the panel, at the far right.
2. The title is alone with the buttons on line 1; everything else is on line 2.
3. Nothing overflows or overlaps from 360px phones to wide windows, with every item present and a 120-character title.
4. Every action in today's header is still there.

## Decisions

### Desktop

```
[◧]  Fix CSV export for large files          Plan ready: view  Live review  </>  ⋯  [◨]
     shipline · ⎇ feat/csv-export · PR #31 · SHIP-42     Build · 3/6   2h 14m · $1.24 · ◔
```

1. **Size:** about 76px in all. Line 1 is 40px, line 2 is 28px, 16px side padding. The title is 15px semibold.
2. **Line 1:** the sidebar button, the title (truncates, full text in the tooltip, takes all free width), the pill, "Make this a
   project" (chats without a folder), Live review, Open in editor, the ⋯ menu, the panel button.
3. **Line 2,** starting under the title:
   - left: project, branch, pull request, ticket, then "Ended" for an ended chat;
   - right: the step, session time, cost, the context ring.
   - Plain muted text with small icons and a dot between items, not bordered chips. Links and buttons underline on hover and keep
     a focus ring. Only the step keeps its filled chip, since it is the one status to notice.
4. **When space is short,** line 2 cuts the branch, then the project name (tooltips keep the full text). The right group never
   shrinks. Under 720px of header width (a container query, since the panel can narrow the chat), cost and ticket are hidden;
   both stay in session details. Live review becomes an icon with a tooltip.
5. **Missing items** leave no gap or stray dot. A new or folderless chat with nothing for line 2's left side still shows line 2
   with the time, so the header's height doesn't jump.
6. **The buttons:**
   - Sidebar: left end, "Hide sidebar" / "Show sidebar", `aria-expanded`. In the desktop app with the sidebar collapsed, the header
     starts clear of the window's traffic lights (at least 84px from the window's left edge).
   - Panel: right end, unchanged label and Cmd+B.
   - The Hide button inside the open panel is removed on desktop. Its Expand and Full view buttons stay. The phone's panel sheet
     keeps its own close button, since it covers the header.
   - **Full view** covers the chat header, so there the strip keeps one Hide button.
7. The header stays a window-drag area; every control in it opts out, as today.
8. **Other pages' headers** (`app.tsx:900`, `chat-page.tsx:490`) stay one line, with the sidebar button moved to the left too, so
   it is always in the same place.

### Phone

- Line 1: back, the title, the ⋯ menu, the panel button (44px targets).
- Line 2: project and branch (truncates), then the step, the time or "Ended", and the pill, without its ": view"
  ending ("Plan ready"). "Make this a project" moves into the ⋯ menu.

## Files to touch

- `packages/ui/src/pages/chat/chat-top-bar.tsx`: **modify**. Both headers.
- `packages/ui/src/pages/chat/chat-page.tsx`, `packages/ui/src/app.tsx`: **modify**. The sidebar button's place in the one-line
  headers.
- `packages/ui/src/components/task-panel.tsx`: **modify**. The Hide button only in full view and on the phone.
- `scripts/a11y.mjs`: **modify**. States: every item present with a long title; the panel open; the sidebar collapsed; ended;
  folderless; phone with the pill, asserting that "Show panel" is inside the viewport at 390px and 360px.
- `packages/desktop/CHANGELOG.md`: **modify**.

## Out of scope

New header information, the sidebar's own design, the panel's tabs.

## Security

Security: no sensitive surface. Layout only.

## Verification

UI typecheck, format, `pnpm a11y --shots` with the screenshots looked at in light and dark, `pnpm desktop:dist` and
`desktop:smoke`. In the built app: collapse the sidebar and check the traffic lights; drag the window by the header; Cmd+B.

## Open questions

None.
