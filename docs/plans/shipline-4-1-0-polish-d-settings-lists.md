# Shipline 4.1.0 polish, plan D: Settings and lists

**Status:** Approved (2026-12-18)
**Release:** the desktop app 4.1.0.
**Plan set:** D of four (A fixes → B foundation → C screens → **D Settings and lists**). It uses plan B's tokens and
components.
**Source:**
- the approved mockup `.claude/wireframes/native-polish/settings-v1.html` (the user picked "settings v1");
- the design review, groups 4 and 5 (`.claude/design-reviews/2026-12-18/design-review.md`, §4).

**Stakes:** normal: UI, plus agent descriptions in the setup answer and a Reveal in Finder IPC.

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
- **Settings v2 (a top section strip):** not chosen; v1 is used.
- **Keeping the Live review mode switch on the list page:** moved to Settings > Workflow instead, as the review
  recommended.

## Assumptions (to check)
- Agent and skill templates have a frontmatter `description`.
- `shell.showItemInFolder` is available in Electron's main process.

## Rollback
Revert the commit. There's no data migration; the `maintenance` section id maps to `about`.

## Problem & Goal
**Goal:**
- Settings looks like `settings-v1`: a left inner nav, one content column, tinted groups and the type scale, with one save
  pattern.
- The lists (All projects and Live review) are calmer.
- Narrow windows don't cram three columns.

## Scope
**In:**
- Settings v1.
- Agents as a list.
- About & diagnostics.
- Phone access cleanup.
- Hiding the Project group with no projects.
- All projects cards.
- The Live review list and page.
- The sidebar auto-collapse on narrow windows.

**Out:**
- New settings.
- The CLI's Setup pages (they get plan B's primitives only).

## Behavior

### Settings (`settings-v1`) `[11] [46]–[56] [66]`
- **Layout:** the left inner nav stays, as today's section list, restyled with sentence case, tinted selection and
  icons. The content is one column, 560px wide (the mockup uses 520px), using `PageHeader` with the section's title and
  description.
- **Groups:** every section is made of `SettingsGroup`s (plan B's tinted groups, no nested borders). Each row is a label
  with secondary help, and the control on the right.
- **Save:**
  - Workflow and Commands use plan B's `SaveBar` (shown only when dirty). The inline "Save commands" and the
    always-visible "Review changes / Discard changes" bar are removed.
  - Saving Workflow still opens the review-diff dialog.
- **General:**
  - Appearance (palette cards; theme as a segmented control).
  - "Open in" as a segmented control, using the same selected style as the theme.
  - Behaviour (notifications, open at login).
  - The version line.
- **Workflow:**
  - **Tabs:** **Tasks & plans · Guardrails · Rules**, renamed from config.yml, Guardrails and rules.md, and not monospace.
  - **"Tailor with Claude":** a button aligned right in the `PageHeader` actions.
  - **Live review settings** don't go in a Workflow tab: they get their own Settings section (see the amendment
    "Live review settings" below).
- **Agents & skills** `[50]`:
  - A read-only list. Each agent row shows its name, a one-line description of what it does (from its template's
    frontmatter `description`, cut to one line). There's no model column, since no template sets one.
  - No toggles and no "Installed".
  - A "Skills" group lists the plugin's skills with their descriptions.
  - The section title stays "Agents & skills".
- **Phone access** `[51]`: the same heading size as the other sections, with plan A's single Tailscale line.
- **Maintenance becomes "About & diagnostics"** `[52]`, and the section id `maintenance` maps to `about`.
  - **Order:**
    1. the version and update check;
    2. Worktrees (unchanged);
    3. Diagnostics, collapsed by default: Claude, Node, gh and port, with values that wrap.
    4. The server log.
  - "Shipline server" is renamed "App version".
  - **The Projects list is removed,** since it's on All projects.
- **Project group:**
  - Hidden while there are no projects; Cmd+, then opens General `[11]`.
  - The project picker label drops "· machine" (plan A) and shows "acme-shop · main".
- **Phone layout** `[66]`: the section strip scrolls horizontally as today, restyled.

### All projects `[08] [14] [67]`
- **Layout:** a wide page with a `PageHeader` titled "All projects" and an "Open folder…" action.
- **Cards:**
  - The name, branch and a path shown as `~/…`, truncated in the middle. The server sends it as `displayRoot` in
    `describe()`, so the UI never has to know the home folder.
  - **One primary button: New chat.**
  - A ⋯ menu with Settings, Reveal in Finder (desktop app only) and Remove from list (with a confirm).
  - "0 unfinished tasks" is hidden; "2 tasks in progress" shows when it's more than 0.
- **Sections:**
  - **"Needs you":** shown only when something needs the user.
  - **"Tasks in progress":** renamed from "Unfinished tasks", and shown only when there are any.
  - **"Health":** shown only when a project is unhealthy, naming it: "acme-shop: the folder is gone".
- **Empty:** `EmptyState` with "No projects yet", "Open a folder with your code" and Open folder….

### Live review `[10] [58]–[60]`
- **List page:** a wide page with a `PageHeader` titled "Live review" and the description.
  - **Default filter:** "With reviews", meaning chats and tasks that have a review or a problem.
  - A segmented "With reviews · All" switch next to search.
  - Rows are compact (34–40px): the title, the project chip, the time, the review state (Problem in amber, OK in green,
    or none) and the cost.
  - **In the app,** the mode, cap and spend controls are removed from this page; they're now in Settings > Live review.
    The CLI's browser UI keeps them here, since it has no Settings page.
- **Review page:**
  - The left list is removed; "← All reviews" is the one way back.
  - The list page's "beside" mode (`live-review-list-page.tsx:191`), which is now unused, is removed. (`ComposerShell` is
    plan B's change; plan D doesn't touch the composer.)
- **Empty:** `EmptyState` with "No reviews yet" and, in the app, "Open a chat and ask what happened, or turn on automatic
  reviews in Settings > Live review." In the browser, the text ends "…or turn on Auto above". The original wording was
  Settings."

### Narrow windows `[62]`
- **Collapse:** in the app, when the window is narrower than 1100px **and** the chat panel is expanded, the sidebar
  collapses to icons by itself.
- **Restore:** it returns when the window widens or the panel collapses, unless the user collapsed it themselves; a
  manual choice wins and is remembered.

### Review amendments (round 1, binding where they differ from the text above)
- **Live review settings (R1-1, R1-2):**
  - **A new app-wide section,** "Live review" (id `review`), placed between Workflow and Agents & skills, in the app only.
  - **It holds today's whole `AutoControls`,** restyled into groups: the mode (On demand or Auto), the daily cap with its
    validation, "Spent today $X of $Y", the "Auto paused: daily cap reached" notice and the checkpoint/Haiku note.
  - **It saves at once** through the existing `PUT /api/live-review/settings`, outside any `SaveBar`.
  - **The browser UI** keeps `AutoControls` on the Live review list.
- **Agents & skills data (R1-3):**
  - **A new route,** `GET /api/machine/agents` in `cli/src/ui/machine-routes.mjs`, is app-wide and needs no project open.
  - **It returns** `{ agents: [{ name, description }], skills: [{ name, description }] }`. The agents come from
    `templates/claude/agents/*.md`, using `install.mjs` `agentDescription` (exported, or generalised into
    `frontmatterDescription(file)`). The skills come from `templates/claude/skills/*/SKILL.md` frontmatter.
  - **The Settings section uses this route.** The "Open a folder to see Shipline's agents" state is gone.
  - **The CLI's `/api/setup` answer is unchanged.**
- **Narrow-window auto-collapse (R1-4):**
  - **"Panel expanded"** means the review panel's size is `expanded` or `full`: `useReviewPanel().size !== 'compact'`,
    from `lib/review-panel.ts`, which `app.tsx` reads directly. The compact card and the narrow overlay don't count.
  - **`SidebarProvider` becomes controlled in `app.tsx`:**
    - `userOpen` is stored in localStorage `shipline.sidebar.open`, defaults to true, and is changed only by the sidebar
      trigger button and the sidebar shortcut.
    - `autoCollapsed` is true when the window is under 1100px **and** the panel is expanded. It is never stored.
    - The sidebar shows as open when `userOpen && !autoCollapsed`.
    - A manual toggle while `autoCollapsed` is true sets `userOpen` and clears `autoCollapsed` until the window or panel
      state changes again.
  - **Shortcuts:** Cmd+B stays the panel toggle on the chat page, as in the 4.1.0 side-panel plan. The sidebar's own
    Cmd+B binding (`components/ui/sidebar.tsx:140`) moves to **Ctrl+Cmd+S** when `isApp()`, the macOS "Show sidebar"
    convention, and its tooltip says so. The browser UI keeps its current binding. `SidebarRail` clicks count as a manual
    toggle, like the trigger.
- **Reveal in Finder (R1-5):**
  - **Preload:** `revealInFinder(path: string): Promise<boolean>`.
  - **The handler** checks `senderIsApp`, that `path` is a string, and `path.isAbsolute`. It runs `existsSync`, then
    `shell.showItemInFolder`, and returns `true`, or `false` when the folder is missing; the UI then shows the toast.
- **The `maintenance` → `about` mapping (R1-7):**
  - **Where it applies:** `parseHash`; the saved last view in `lastView()` (`settings-page.tsx`), where a stored
    `maintenance` becomes `about`; `settingsTargetFor` (`routes.ts`); and the window title map in `app.tsx`.
  - **The CLI's Setup** (`SetupSub`, `setup-page.tsx`, `setup-hub.tsx`) keeps `maintenance`.
- **Cards for projects that aren't ok (R1-8):**
  - The state label stays (`STATE_LABEL`).
  - **The primary action depends on the state:**
    - `missing` (the folder is gone): **Remove from list**.
    - Any other error: **Open settings**.
    - `install` can't happen in the app.
  - **"Upgrade available"** isn't shown in the app.
  - **`committedOlder`:** a small amber dot by the name, and **Update workflow…** in the ⋯ menu, which opens the export
    dialog.
- **Terminal access (R1-9):** it stays in the Project group, unchanged. The mockup left it out, but nobody asked to remove
  a setting.
- **Live review filter (R1-10):** the "With reviews · All" filter goes in the address as `?show=all`, next to `repo` and
  `q`.

## Files to Touch
- `packages/ui/src/pages/settings/settings-page.tsx`: modify. The v1 layout, `PageHeader`, groups, `SaveBar`, the tab
  names, the new Live review section and the About section.
- `packages/ui/src/pages/settings/settings-row.tsx`: modify. Tinted `SettingsGroup` and the row layout.
- `packages/ui/src/pages/settings/project-settings.tsx`: modify. Groups, `SaveBar` for Commands, and hidden with no
  projects.
- `packages/ui/src/pages/setup/agents-skills.tsx`: modify. The read-only list with descriptions in the app (the CLI's form
  is unchanged).
- `packages/ui/src/pages/setup/maintenance-page.tsx`: modify. The About & diagnostics form in the app (no Projects
  list, collapsed diagnostics).
- `packages/ui/src/pages/setup/machine-setup.tsx`: modify. The Commands card uses groups and `SaveBar`.
- `packages/ui/src/pages/setup/config-form.tsx`, `guardrails-section.tsx`: modify. Groups and tab names in the app.
- `packages/ui/src/lib/routes.ts`: modify. The `about` and `review` section ids in `SETTINGS_SECTIONS` and `parseHash`,
  with `maintenance` mapped to `about`.
- `packages/ui/src/lib/types.ts`: modify. Descriptions on agents and skills.
- `packages/ui/src/pages/overview/overview-page.tsx`: modify. `PageHeader`, cards, the ⋯ menu, and conditional sections.
- `packages/ui/src/pages/review/live-review-list-page.tsx`: modify. The default filter, compact rows, and no
  `AutoControls` in the app (the browser keeps them).
- `packages/ui/src/pages/review/live-review-page.tsx`: modify. Drop the left list.
- `packages/ui/src/app.tsx`: modify. The controlled sidebar, `userOpen`/`autoCollapsed`, and the `about` title.
- `packages/desktop/src/main.mjs`: modify. A "Reveal in Finder" IPC (`shell.showItemInFolder`), validated like the
  others, and the preload entry.
- `packages/desktop/src/preload.cjs`, `packages/ui/src/lib/desktop.ts`: modify. `revealInFinder(path)` returns
  `Promise<boolean>`.
- `packages/cli/src/ui/machine-routes.mjs`: modify. `GET /api/machine/agents`.
- `packages/cli/src/install.mjs`: modify. Export or generalise the frontmatter description helper.
- `packages/cli/src/ui/projects.mjs`: modify. `displayRoot` in `describe()`.
- `packages/ui/src/components/ui/sidebar.tsx`: modify. The sidebar shortcut becomes Ctrl+Cmd+S, and the sidebar is
  controllable.
- `packages/ui/src/pages/review/live-review-settings.tsx`: create. `AutoControls`, restyled for Settings (the list page
  keeps using it in the browser).
- `packages/cli/test/ui/machine-routes.test.mjs`: modify. `GET /api/machine/agents`.
- `packages/desktop/scripts/smoke.mjs`, `packages/desktop/scripts/screens.mjs`: modify. Selectors and the new captures.
- `packages/desktop/CHANGELOG.md`: modify.

## Edge cases
- **Unsaved Workflow edits when switching sections:** the existing "Discard changes?" guard stays.
- **An agent template without a description:** the row shows the name only.
- **The Live review list with "With reviews" and none yet:** it shows the empty state with a "Show all chats" button.
- **Reveal in Finder for a project whose folder is gone:** a toast says "That folder no longer exists."

## Constraints
- No new dependencies.
- The CLI's browser UI keeps its Setup pages, which pick up plan B's primitives.

## Verification
- **Automated:** the UI `tsc`, `pnpm format:check`, `pnpm test:cli`, and the desktop smoke and screens scripts.
- **Manual:** compare Settings with `settings-v1` in light and dark. Then:
  - edit Workflow, Commands and Guardrails and save each;
  - check Agents;
  - check About;
  - check All projects with 0 and 3 projects;
  - check the Live review filters;
  - make the window narrower with the panel expanded.

## Open Questions
None.

## Review log

### Round 1 (reviewer verdict: changes needed)

| ID | Severity | Finding | Response |
|---|---|---|---|
| R1-1 | major | The browser loses the Live review mode switch | **Fixed:** removed in the app only; the browser keeps it. |
| R1-2 | major | The move drops the cap, spend and paused state, and mixes save patterns | **Fixed:** its own Live review section with all controls, saving immediately. |
| R1-3 | major | Agents and skills data missing | **Fixed:** `GET /api/machine/agents`, no project needed; no model column. |
| R1-4 | major | Auto-collapse underspecified | **Fixed:** a controlled sidebar, `userOpen` and `autoCollapsed`, "expanded" defined, the sidebar shortcut becomes Ctrl+Cmd+S. |
| R1-5 | minor | Reveal in Finder contract | **Fixed:** a boolean, absolute paths only, desktop-only. |
| R1-6 | minor | `~/` needs the home folder | **Fixed:** `displayRoot` from the server. |
| R1-7 | minor | More places for the `maintenance` mapping | **Fixed:** listed; the CLI's Setup keeps it. |
| R1-8 | minor | Cards for unhealthy projects | **Fixed:** a primary action per state; `committedOlder` gets a dot and a menu item. |
| R1-9 | question | Keep Terminal access? | **Kept** (nobody asked to remove it). |
| R1-10 | minor | `ComposerShell` overlap; filter in the address | **Fixed:** left to plan B; `?show=all`. |

### Round 2 (reviewer verdict: minor only)

The reviewer confirmed every round 1 fix and conceded R1-9 (keeping Terminal access).

| ID | Severity | Finding | Response |
|---|---|---|---|
| R2-1 | minor | Stale Files to Touch and Behavior entries contradict the amendments | **Fixed:** removed `setup.mjs` and `setup.test.mjs`; updated `routes.ts` (adds `review`), `settings-page.tsx`, `live-review-list-page.tsx` and the Workflow bullet. |
| R2-2 | minor | The shortcut change reaches the browser; `SidebarRail` is a manual toggle | **Fixed:** Ctrl+Cmd+S only when `isApp()`, and the browser keeps its binding. The rail counts as a manual toggle. |

**Stopped:** the verdict was minor only and the minors are fixed.
