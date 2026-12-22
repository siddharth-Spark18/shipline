# Shipline 4.1.0: first run, New chat with a folder chip, and the theme toggle

**Status:** Approved (2026-12-18)
**Release:** the desktop app 4.1.0 (tag `v4.1.0`). Built after the five other 4.1.0 plans, which are in the working tree
on `release/4-1-0`, uncommitted.
**Source:** the user's first-run test on 2026-12-18, with screenshots in `~/Desktop`: "Screenshot 2026-12-18 at
10.32.12 AM", "10.34.21 AM" and "10.35.25 AM".

**Stakes:** normal. UI and window handling only, with no data migration. The one new file (`window-state.json`) is
disposable.

## The user's request (verbatim, 2026-12-18)

> check my 3 latest screenshot, that is two of them are from the first setup screen, do you think the ui is correct ? i
> don't think it is good, it is not the best ui, what we can do is for the setup or onboarding can have a small screen
> like any other apps, also need to improve the UI, and once the setup is done, maximise the window.
> and for 1 screenshot, when clicked on the new chat button that is what is saw, which is not correct, i think it should
> behave like a new chat opens, the folder selection should be just above the input field just like claude code

> and also we need that dark mode toggle in the sidebar bottom

The interview answers it rests on:
- in 4.1.0;
- a small centred window, one step per page;
- "maximise" means macOS full-screen, only right after first setup;
- keep the 4 steps, with a clearer last step;
- simple code-drawn SVG illustrations;
- a Claude Code-style folder chip, with the Chats "+" removed;
- a one-click sun/moon toggle that flips to the explicit opposite;
- verified by the smoke test and a first run by hand.

## Alternatives considered

- **One window that resizes** (small for onboarding, then grown): rejected by the user in favour of a separate small
  window.
- **Fill-the-screen (zoom) instead of macOS full-screen:** the user chose full-screen.
- **Keeping the Chats "+" as a shortcut:** the user chose to remove it, since New chat with No folder covers it.
- **The existing Light/Dark/System menu in the app's sidebar:** the user chose a one-click toggle.

## Assumptions (to check)

- `readPreferences()` (`packages/cli/src/ui/preferences.mjs`) can be called from the Electron main process before the
  server starts, with `SHIPLINE_HOME` already set to the app's data folder, which `main.mjs` sets at startup. It returns
  `onboardingCompleted`.
- A chat without a folder can be started with a first message through its `chat-<id>` repo's normal start-chat route,
  the same call `ChatPage` makes for a new chat in a project.
- `next-themes` exposes `resolvedTheme` (it is already a dependency).
- Electron's `setFullScreen(true)` on a newly created window works right after `ready-to-show`.

## Rollback

The change is in the app only, and the CLI's browser UI is untouched. Reverting the commit restores today's behaviour.
`window-state.json` is ignored by older builds.

## Problem & Goal

1. **Onboarding** (`packages/ui/src/pages/onboarding/onboarding-page.tsx`, `#/onboarding`) runs in the full 1280×860 main
   window. It shows a small card at the top of a large empty dark window, with no app identity. The last step's
   Done / Do this later buttons are unclear.
2. **New chat with no project** shows a dead end: "No project is set up for chats yet. Open Setup to set one up, or All
   projects to see them." (`packages/ui/src/app.tsx` ~591; "Setup" is also stale wording now).
3. **There's no quick light/dark switch** in the app's sidebar. The browser UI has one, but the app hides it.

**Goal:**
- Onboarding runs in its own small, fixed-size window with a clean, illustrated, one-step-per-page design. Finishing it
  opens the main window in macOS full-screen.
- New chat always opens a real new-chat screen, with a folder chip above the message box, as in Claude Code.
- A sun/moon toggle sits at the bottom of the sidebar.

**Success:**
- A first launch shows a small centred window. Finishing setup closes it and the main window opens full-screen.
- New chat with no projects shows the message box with "No folder" in the chip. Sending starts a chat without a
  folder. Picking a project or opening a folder starts the chat there.
- One click on the sidebar toggle switches between light and dark.

## Scope

**In:**
- The onboarding window and its redesign, with four SVG illustrations.
- Opening the main window full-screen after onboarding, and remembering the window state on later launches.
- New chat with the folder chip, and removing the dead-end screen.
- Removing the Chats "+" in the sidebar.
- The sidebar theme toggle (app only).

**Out:**
- Changing what onboarding checks or connects (Claude Code, git, GitHub, Jira stay as they are).
- Raster artwork; the illustrations are code-drawn SVG.
- The CLI's browser UI. It keeps its new-chat screen, its theme menu and no onboarding.
- Windows and Linux.
- Settings > General's theme choice, which stays and still offers System.

## Behavior

### 1. The onboarding window (desktop)

- **When it shows:** `packages/desktop/src/main.mjs` reads the onboarding flag at launch, with `readPreferences()` from
  the CLI's `src/ui/preferences.mjs`, the same `onboardingCompleted` field the UI uses today. `SHIPLINE_HOME` is set at
  `main.mjs:58` before this.
  - **Not completed:** it creates the **onboarding window** instead of the main window.
  - **Completed:** the main window opens as today.
- **URLs (R1-1):** the server URL already ends in a fragment (`http://127.0.0.1:<port>/?t=<token>#/`,
  `cli/src/ui/server.mjs:429`). Every window URL is therefore built by **replacing** the fragment, never by appending to
  it: `const u = new URL(serverUrl); u.hash = '/onboarding'` (or the finish hash without its `#`), then `loadURL(u)`.
  One helper, `urlWithHash(serverUrl, hash)`, is used for both windows.
- **Two globals (R1-2):**
  - `win` is the **main window** only, and is null while onboarding runs.
  - `onboardingWin` holds the onboarding window.
- **The onboarding window:**
  - 560×640, centred, `resizable: false`, `maximizable: false`, `fullscreenable: false`, `minimizable: true`, and the
    same `titleBarStyle: 'hiddenInset'` as the main window.
  - It loads `urlWithHash(serverUrl, '#/onboarding')`.
  - Its `closed` handler quits the app (`app.quit()`) **unless** the module flag `finishingOnboarding` is true. That
    flag is set just before the window is closed on finish, so the red button or Cmd+W during onboarding quits, and
    finishing doesn't.
- **Entry points while onboarding is open (R1-2):**
  - `showWindow()`, used by the dock's `activate`, `second-instance` and the tray's "Show Shipline", shows and focuses
    `onboardingWin` when `win` is null.
  - These are disabled in the menu: Settings…, New Chat (Cmd+N), Open Folder… (Cmd+O) and Open Recent. The tray's recent
    projects aren't listed, `rebuildMenus()` runs on both transitions, and `openDir`/`pickAndOpen` in `main.mjs` do nothing
    while `win` is null.
  - **`IPC_PICK`:** the folder dialog's parent is the window that asked, `BrowserWindow.fromWebContents(event.sender)`,
    not `win`, so it opens as a sheet on the onboarding window.
  - **`senderIsApp`:** it accepts either window's webContents, since both load the app's origin.
  - **Update check:** `desktop:update-available` is sent only to `win`. When it fires during onboarding, it is kept and
    sent once the main window has loaded.
  - **`runningChats`:** returns 0 when `win` is null. There are no chats during onboarding.
- **Finishing:** the last step calls the new preload method `desktop.finishOnboarding(hash)`, IPC
  `desktop:onboarding-done`, after the existing `useCompleteOnboarding` mutation has succeeded.
  - **Validation:** the handler checks `senderIsApp` and that `hash` is a string matching `^#\/[A-Za-z0-9/_-]*$`.
    Anything else is ignored.
  - **Steps:**
    1. set `finishingOnboarding = true` and close `onboardingWin`;
    2. create the main window (`win`) with `urlWithHash(serverUrl, hash)`;
    3. once its `ready-to-show` fires, show it and call `win.setFullScreen(true)`.
- **Hiding a full-screen main window (R1-5):** the main window's close handler hides it (the app stays in the menu
  bar). On macOS, hiding a full-screen window can leave an empty black Space. So when `win.isFullScreen()`, the handler
  calls `setFullScreen(false)`, waits for `leave-full-screen`, then hides. Showing it again doesn't re-enter full-screen.
- **The blocked state (R1-6):** the UI shows it only after onboarding is complete (`app.tsx:670-675`), in the main
  window. It stays there. The redesigned "Get ready" content is a 560px-wide column, centred horizontally and vertically
  in the main window, with the same illustration, title and actions as onboarding's step 2.
- **The browser UI** never shows onboarding. Its route guard is unchanged.

### 2. The onboarding pages (`onboarding-page.tsx`)

- **The same four steps:** Welcome, Get ready, Connect, and Where to start.
- **Layout** for every page, with no sidebar and no app header:
  - a 160px illustration at the top, centred;
  - a title (text-2xl) and a one-line subtitle;
  - the step's content;
  - a footer fixed to the bottom with step dots (4) in the middle, **Back** on the left (except on step 1) and the
    primary button on the right.

  It follows light and dark. The page fills the 560×640 window, with content scrolling between the illustration and the
  footer if needed.
- **Pages:**
  1. **Welcome:** the Shipline app icon inside the welcome illustration. Title "Welcome to Shipline". Subtitle "Work on
     your code with Claude, from idea to pull request, with guardrails that keep it safe." Primary: **Get started**.
  2. **Get ready:** a checklist illustration. Today's Claude Code and git checks with their actions. Primary:
     **Continue**, enabled once both pass, as today.
  3. **Connect:** a connected-accounts illustration. Today's GitHub and Jira rows (`AccountsList tools={['gh','jira']}`).
     **Skip** sits as a text button left of the primary, and the primary **Continue** is always enabled.
  4. **Where do you want to start?** A folder illustration and two large choice rows:
     - **Open a folder:** "Work in a project on this Mac." It opens the native picker through the app's open flow, which
       now **resolves with its result** (R1-4). After a successful open, onboarding finishes with `#/new/<repoId>`; see
       "Open flow result" below.
     - **Start without a folder:** "Just chat; make it a project when you need files." It finishes with `#/new` and the
       chip set to No folder.

     When recent projects exist, from a reset machine setup, they're listed under the two rows, and clicking one finishes
     with its new-chat hash. There's no Done button. Cancelling the picker stays on this page.
- **Open flow result (R1-4):** `openDir` in `app.tsx` (264-287) and `pickFolder` return
  `Promise<{ repoId: string } | null>`. That is null on cancel, on an error (already shown as a toast), and when the
  git-init dialog is shown.
  - **Onboarding** passes `{ navigate: false }`, so `openDir` doesn't set `window.location.hash`, which would otherwise
    bounce back off the onboarding redirect at `app.tsx:143`. It finishes with the returned id.
  - **Git init:** the git-init dialog (`GitInitDialog.onInitialized → openDir`, `app.tsx:655-658`) takes an optional
    `onOpened(repoId)` callback, registered by the onboarding page while it waits. It is called after the folder is
    initialised and opened, and onboarding finishes from it.
  - **No install branch:** an `install` result can't happen in the app, because the separation plan opens every git
    folder as an app repo.
- **Illustrations:** four inline SVG React components in `packages/ui/src/pages/onboarding/illustrations.tsx`. They are
  simple line drawings using `currentColor` and the theme's primary and muted colours, so they follow light and dark.
  Welcome includes the app icon, which already exists as `packages/ui/public/icon-512.png` (R1-9), so there's no new
  file.

### 3. Main window state after onboarding

- **Saving:** `main.mjs` saves the main window's state on close, hide and quit to `<userData>/window-state.json`:
  `{ bounds: {x,y,width,height}, fullScreen: boolean }`. The bounds come from `getNormalBounds()` (R1-10), so a
  full-screen window saves its normal size, not the screen's.
- **Restoring:** at launch, after onboarding is complete, the main window opens with the saved bounds, clamped to a
  visible display. It enters full-screen once `ready-to-show` fires when `fullScreen` was true.
- **Defaults:** with no saved state, it uses today's 1280×860.
- **When full-screen is forced:** only right after onboarding. Later launches reopen as the user left the window, which
  is what this file is for; the user chose "only after first setup".

### 4. New chat with a folder chip

- **Routes (R1-9).** `routes.ts` already parses `#/new` with no id. In the app, its meaning changes:
  - **`#/new` (no repo id)** is the new-chat screen with **No folder**. The `preset()` fallback to the last or first
    project no longer applies in the app; the browser UI keeps it.
  - **`#/new/<repoId>`** is the same screen with that project.
  - **Callers:**
    - The sidebar's **New chat** and the menu's New Chat (Cmd+N) open `#/new/<lastRepo()>` when that project exists and
      is ok, else `#/new`. Cmd+N sends `desktop:new-chat` as today, and the UI now navigates instead of calling
      `newFolderless()`.
    - `newTarget()` and `install-wizard.tsx:335`'s `newHash(getCurrentRepo())` land on No folder when there's no repo.
      That's correct in the app.
  - **Inside a chat without a folder,** the chat's own New chat (`onSelect(null)`, `app.tsx:616-619`) goes to `#/new`
    with No folder, instead of creating an empty chat (R1-8).
- **The project screen** (`#/new/<repoId>`) is today's `ChatPage` inside `RepoScope`, unchanged apart from the chip.
- **The No-folder screen (R1-3)** has no repo, so it is **not** `ChatPage` and is not inside `RepoScope`. It is a new
  component, `NoFolderNewChat` (`packages/ui/src/pages/chat/no-folder-new-chat.tsx`), rendered by `app.tsx` for `#/new`
  in the app.
  - It shows the same empty new-chat layout as `ChatPage` (centred heading "New chat", the composer at the bottom with
    the chip above it).
  - It reuses `Composer` as `ChatPage` does. The builder checks `Composer`'s props, and anything it needs from repo
    context is passed in or left out.
  - There is no ticket picker or task controls here; folderless chats can't use them.
  - The dead-end "No project is set up for chats yet…" screen is removed in the app. In the browser UI, `#/new` without
    a project keeps the old text.
- **The chip** (`folder-chip.tsx`) sits just above the composer's input, left-aligned, on both screens. It replaces
  today's `newChatTop` `ProjectPicker` at the top of the page.
  - It shows a folder icon and the project name, or "No folder".
  - **Its menu:**
    - **Projects:** up to 8 ok projects (not worktrees). The last-used one (`lastRepo()`) comes first, then the rest in
      the order `/api/projects` returns them. There's no recency claim beyond that (R1-9). Each row shows the name and
      the path in muted text.
    - **Open folder…:** the native picker and `openDir`. When it resolves with a repo id, the chip selects it.
    - **No folder (chat only).**
  - Changing it changes the route (`#/new/<id>` or `#/new`). The typed draft is kept through a draft store that lives
    in memory and is shared by both screens, so the text isn't lost when the component changes.
- **Sending:**
  - **With a project:** exactly as today.
  - **With No folder (R1-3):** the call order is explicit, so nothing posts to a previously selected project.
    1. `const r = await api.newFolderlessChat()` (`POST /api/chats-folderless`).
    2. `setCurrentRepo('chat-' + r.id)`.
    3. `api.createChat(...)` with the typed message and attachments, the same call and arguments `ChatPage`'s new-chat
       submit uses (`chat-page.tsx:345`).
    4. `await queryClient.refetchQueries({ queryKey: queryKeys.folderless })`, as `newFolderless()` does today
       (`app.tsx:296`). Without it, the `scratchGone` check could show "That chat was not found." (R2-2)
    5. `window.location.hash = chatHash(r.id)`.

    Steps 2 and 3 run with no `await` between them, so a re-render can't reset the current repo first.
  - **When the start fails (R1-7):**
    - **A `claude-*` error** (Claude Code missing or signed out): the chat is **kept**, and its id is held by
      `NoFolderNewChat` as the pending chat.
      - The app's sign-in sheet opens with a retry that runs `setCurrentRepo('chat-' + id)` and then `createChat`, with
        no `await` between, then steps 4 and 5 (R2-1).
      - A later Send from the same screen reuses the pending chat (steps 2 to 5) instead of creating another, so no
        empty chat is left over.
      - Switching the chip to a project, or leaving the screen, deletes the pending chat, since it is still empty.
    - **Any other error:** the empty folderless chat is deleted (`DELETE /api/chats-folderless/:id`), the current repo
      goes back to null, the draft stays and an error toast shows.
- **Sidebar:**
  - The "+" next to the **Chats** heading (`folderless-chats.tsx:98`, `SidebarGroupAction`) is removed in the app,
    since New chat covers it. The phone's `FolderlessMobileSection` is unchanged.
  - The Chats section and its list of chats without a folder stay.
  - The line "Chat without a folder. Make it a project when you need files." stays.

### 5. Sidebar theme toggle (desktop)

- At the bottom of the sidebar (`SidebarFooter`, shown in the app too now) is a single icon button: a moon in light
  mode, a sun in dark mode.
  - Its label and tooltip are "Dark mode" or "Light mode".
  - A click sets the theme explicitly to the opposite of the look on screen (`next-themes` `setTheme('dark'|'light')`,
    with `resolvedTheme` for the current look).
  - When the theme was System, it becomes the explicit opposite.
- The collapsed (icon) sidebar shows the same button.
- The browser UI keeps its existing `ThemeMenu` (Light / Dark / System).

## Surface Area

- **Desktop main process and preload:** the onboarding window, the `onboarding-done` IPC, the saved window state, and
  the menu states.
- **UI:**
  - onboarding page and illustrations;
  - `app.tsx` routes for `#/new` without a repo;
  - the chat page and composer for the chip and the No-folder send;
  - the sidebar.
- **Server:** no new routes. It uses `POST /api/chats-folderless`, the folderless chat's start route and
  `DELETE /api/chats-folderless/:id`, which already exist.
- **Data:** a new `<userData>/window-state.json` (app only). No other data changes.

## Files to Touch

- `packages/desktop/src/main.mjs`: modify.
  - `urlWithHash`.
  - The `onboardingWin` / `win` split.
  - `finishingOnboarding`.
  - The `desktop:onboarding-done` handler with validation.
  - The entry points during onboarding: `showWindow`, menus, tray, `openDir`/`pickAndOpen`, the `IPC_PICK` parent,
    `senderIsApp`, and the held update notice.
  - Leaving full-screen before hiding.
  - Window-state save and restore with `getNormalBounds()`.
  - Full-screen after onboarding.
- `packages/desktop/src/preload.cjs`: modify. `finishOnboarding(hash)`.
- `packages/ui/src/lib/desktop.ts`: modify. The `finishOnboarding` type.
- `packages/ui/src/pages/onboarding/onboarding-page.tsx`: modify. The new layout and pages, finishing through
  `finishOnboarding`, the open-flow result, and the git-init `onOpened` wait.
- `packages/ui/src/pages/onboarding/illustrations.tsx`: create. Four SVG illustrations; Welcome uses
  `/icon-512.png`.
- `packages/ui/src/lib/routes.ts`: modify. `#/new` without an id means No folder in the app.
- `packages/ui/src/app.tsx`: modify.
  - `openDir`/`pickFolder` resolve with `{repoId} | null` and take `{navigate}`.
  - The git-init dialog's `onOpened`.
  - Route `#/new` to `NoFolderNewChat` in the app, and remove the dead-end text there.
  - New chat and Cmd+N targets, and the folderless `onSelect(null)` going to `#/new`.
  - Remove `newChatTop`'s `ProjectPicker`.
  - The centred blocked layout.
- `packages/ui/src/components/git-init-dialog.tsx`: modify. The optional `onOpened(repoId)` callback.
- `packages/ui/src/pages/chat/chat-page.tsx`: modify. The chip above the composer on the project new-chat screen, and
  the shared draft.
- `packages/ui/src/pages/chat/no-folder-new-chat.tsx`: create. The No-folder new-chat screen and its send flow.
- `packages/ui/src/pages/chat/folder-chip.tsx`: create. The chip and its menu.
- `packages/ui/src/pages/chat/composer.tsx`: modify. A slot above the input for the chip.
- `packages/ui/src/components/app-sidebar.tsx`: modify. The theme toggle in the app's footer.
- `packages/ui/src/components/folderless-chats.tsx`: modify. No "+" in the app.
- `packages/ui/src/components/theme-toggle.tsx`: create. The sun/moon button.
- `packages/desktop/scripts/smoke.mjs`: modify (R1-10).
  - On first launch, `app.firstWindow()` is the onboarding window: check its size is 560×640 and that it isn't
    resizable, with `app.evaluate` on `BrowserWindow`.
  - Go through the steps to "Start without a folder", then take the main window with `app.waitForEvent('window')`, and
    use it for every step after that.
  - Wait for full-screen with `app.evaluate`, polling `isFullScreen()` for up to 15 s.
  - Check `#/new` shows "No folder".
  - Send there and check a folderless chat starts. The existing Create-a-project step starts from it.
  - Check the sidebar toggle flips the `dark` class.
  - Check that quitting while full-screen still quits cleanly.
- `packages/desktop/CHANGELOG.md`: modify. The 4.1.0 lines.

## Edge cases

- **The server isn't up when onboarding opens:** the existing startup handling and error page apply to the onboarding
  window too.
- **Quitting during onboarding:** the flag stays false, so onboarding opens again next launch.
- **"Open a folder" picks a non-git folder:** the existing git-init dialog shows inside the onboarding window. Onboarding
  finishes only when a project is open.
- **A saved window-state display no longer connected:** the bounds are clamped onto the primary display.
- **The No-folder send fails:** see above. A `claude-*` error keeps the chat for the sign-in retry; anything else removes
  it, and the draft and the error stay.
- **The dock, the tray or a second launch during onboarding:** focuses the onboarding window.
- **Closing the full-screen main window:** it leaves full-screen first, then hides.
- **A paired phone** never shows onboarding or the toggle.

## Constraints

- macOS only (the app). No new dependencies: SVGs are inline, and `next-themes` is already used.
- The CLI's browser UI is unchanged; everything is gated on `isDesktop()` / `app.desktop`.

## Verification

- **Smoke test:** as above, plus the existing steps.
- **Automated:** the UI `tsc`, `pnpm format:check`, and `pnpm test:cli` (unchanged, still passing).
- **Manual, by the user:**
  - Clear the app's data again and go through onboarding in the new window, both "Open a folder" and "Start without a
    folder".
  - Check the main window opens full-screen, and that quitting while not full-screen relaunches not full-screen.
  - Close the full-screen main window with the red button: no black screen. Reopen it from the dock.
  - During onboarding, click the dock icon and try Cmd+O: the onboarding window stays in front and nothing else opens.
  - New chat with and without projects; switch the chip.
  - Flip the theme from the sidebar.

## Open Questions

None. Decided with the user on 2026-12-18:
- It goes into 4.1.0.
- Onboarding uses a small separate window with one step per page and code-drawn SVG illustrations.
- macOS full-screen only right after onboarding.
- New chat gets a Claude Code-style chip, and the Chats "+" is removed.
- The theme control is a one-click sun/moon that flips to the explicit opposite.

## Review log

### Round 1 (reviewer verdict: changes needed)

| ID | Severity | Finding | Response |
|---|---|---|---|
| R1-1 | major | Window URLs built by appending give `#/#/onboarding` | **Fixed:** `urlWithHash` replaces the fragment (§1). |
| R1-2 | major | Onboarding window lifecycle unspecified; one close handler would quit on finish; entry points use `win` | **Fixed:** `win`/`onboardingWin` split, `finishingOnboarding` flag, each entry point specified, `IPC_PICK` parent from the sender (§1). |
| R1-3 | major | No-folder screen has no repo; `createChat` posts to whatever the current repo is | **Fixed:** new `NoFolderNewChat` outside `RepoScope`, and an explicit create → `setCurrentRepo` → `createChat` order (§4). |
| R1-4 | major | Finishing onboarding through Open a folder has no mechanism | **Fixed:** `openDir` resolves with `{repoId}` and takes `{navigate:false}`; git init reports through `onOpened` (§2). |
| R1-5 | major | Hiding a full-screen window can leave a black Space | **Fixed:** leave full-screen, then hide; added to manual checks (§1). |
| R1-6 | minor | The blocked state shows in the main window, not the small one | **Fixed:** the plan now says so, with a centred 560px layout (§1). |
| R1-7 | minor | Deleting on a failed start breaks the `claude-*` sign-in retry | **Fixed:** keep the chat on `claude-*` errors and retry the start (§4). |
| R1-8 | minor | A folderless chat's own New chat still creates an empty chat | **Fixed:** it goes to `#/new` (§4). |
| R1-9 | minor | No recency data; `#/new` already parsed with another meaning; the icon already exists | **Fixed:** the order is the last-used project first, then the list order; the route meaning change and its callers are stated; `icon-512.png` is used. |
| R1-10 | minor | `getNormalBounds`, smoke window switch and full-screen wait, IPC validation, scope of window state | **Fixed:** the first three are in the plan. **Kept:** window state, because the user's "only after first setup" choice needs it. |

### Round 2 (reviewer verdict: minor only)

The reviewer checked every round-1 fix in the plan and confirmed it. It conceded the window-state point.

| ID | Severity | Finding | Response |
|---|---|---|---|
| R2-1 | minor | The sign-in retry must set the repo again; a second Send would orphan the kept chat | **Fixed:** the retry is `setCurrentRepo` then `createChat`; a later Send reuses the pending chat; leaving deletes it (§4). |
| R2-2 | minor | Navigating before the folderless list refreshes can show "That chat was not found." | **Fixed:** refetch `queryKeys.folderless` before navigating (§4). |

Stopped after round 2 (minor only), as the review process prescribes. No fresh review: the stakes are normal and the
approach didn't change.
