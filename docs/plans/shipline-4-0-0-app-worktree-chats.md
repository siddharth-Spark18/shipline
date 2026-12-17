# Shipline 4.0.0: parallel (worktree) chats for app-setup repos

**Status:** Approved (2026-12-16). Revised during peer review, round 1.
**Release:** inside 4.0.0 (unreleased; branch `release/4-0-0`, uncommitted).

**Stakes:** normal. It is easy to roll back. It adds optional fields to the app's own repo list
(`machine/repos.json`) and changes how a worktree's project is served.

## Request

> for now we can ignore the repo installed shipline, as our focus is the app, if we have to commit the setup, we can
> give option in app, to commit the claude setup

The user wrote this in answer to: "In the app, parallel (worktree) chats never work for app-setup repos, because the
worktree check requires Shipline committed in the repo." The user then decided:

- leave out the commit option;
- keep CLI repos unchanged;
- record app-repo worktrees in the app's own list (`machine/repos.json`), not the shared registry;
- in app repos, a new chat goes to a worktree **only while another chat is running**, not merely because the checkout
  has uncommitted work.

## Problem & Goal

In the desktop app, a second chat while one is running should run in its own git worktree
(`packages/cli/src/ui/worktrees.mjs`). For **app-setup repos** (machine mode: nothing committed, which covers every
repo opened in the app), it never does.

**Today:**

- `startWorktreeChat` (`projects.mjs` around line 1233) refuses machine mode outright, with `409 worktree-unavailable`
  ("Parallel chats in worktrees need Shipline installed in the repo."). `chat-routes.mjs` turns that into
  `chat-active`.
- `worktreeInfo` (around line 1269) returns `blocked: 'no-shipline'` for machine mode. That's why the New chat screen
  shows "Commit Shipline to main first so worktree chats get its hooks". The advice is wrong for an app repo.

All of the user's app projects are affected: shipline-pocs, coding-platform and shipline-app-testing.

**Goal:** a second chat in an app repo, started while one is running, runs in a worktree with the app's own setup
(settings, hooks, plugin, system prompt) exactly as in the main checkout. Nothing is committed into the repo, and the
CLI never sees these worktrees.

**Success** (checkable):

1. In an app repo with a chat running, a second chat starts in a new worktree. There is no `chat-active` refusal and no
   "Commit Shipline" text.
2. The worktree chat runs with the app's hooks, whether the terminal toggle is on or off. A task it makes appears under
   the main project.
3. With leftover uncommitted work and **no** chat running, a new chat in an app repo starts in the checkout, as today.
4. Starting a chat from a worktree chat's own project never nests a worktree inside a worktree.
5. Removing the worktree works, and it never appears in the CLI's registry or in `shipline ui`.

## Scope

### In

- Worktree chats for app repos, started while another chat is running.
- Recording those worktrees in `machine/repos.json`.
- Finding the main project of a worktree in either list.
- Machine-mode chat flags inside a worktree.
- The default branch for app repos.

### Out

- **Repos with Shipline committed (CLI installs):** unchanged, including their dirty-checkout rule.
- **An in-app "commit the Claude setup" option:** not needed.
- **The browser UI's behaviour for committed repos:** unchanged.

## Surface Area

**Why it works with nothing committed (checked in the code):**

- **The store:** `mainRoot(worktreeRoot)` in `templates/shipline/bin/lib.mjs` (lines 402–418) follows git's common
  directory, so a worktree's store is its main checkout's store. Machine roots use scheme 2 (`markMachineRoot`, which
  `resolveMachineRepo` and `readMachineData` already call). So `machine.json` (commands, the terminal setting) and the
  tasks are shared, and `machineChatFlags(worktreeRoot)` reads the main repo's `machine.json`.
- **The hooks:** they come from `<SHIPLINE_HOME>/machine/settings.json`, passed with `--settings`, along with the plugin
  and system prompt. That holds unless the terminal toggle is on (point 4 below).
- **Serving a worktree folder:** `probeRepo(root, MACHINE)` and `resolveRepo(root, MACHINE)` accept any existing folder.

**Changes:**

1. **Remove the two machine guards.** Delete the `ctx.projectMode === MACHINE` early exits in `startWorktreeChat` and
   `worktreeInfo`, so machine projects go through the normal path below.
2. **`canCreate(root, { fetch, machine })`.** When `machine` is true, skip the `.shipline/config.yml` check, so there is
   never a `no-shipline` reason. The `no-git` and `bare` checks are unchanged.
3. **Record app-repo worktrees in the app's list.**
   - `createChatWorktree({ root, mainId, chatId, machine })` registers with a new
     `addMachineWorktree(wtRoot, mainId, chatWorktree)` in `machine.mjs` when `machine` is true, and with
     `registerWorktree` otherwise.
   - A worktree entry in `repos.json` is `{ id, root, group, addedAt, lastOpenedAt, worktreeOf, chatWorktree }`. The
     two optional fields have the same meaning as in the registry. It goes through `updateRepos`, which writes through
     a temp file and a rename.
   - **Unregistering:** `removeChatWorktree` in `worktrees.mjs` (the call that actually unregisters, around line 310)
     takes the unregister function from its caller: `removeMachineRepo` for a machine worktree, `unregisterProject`
     otherwise. `removeWorktree` and the failure cleanup in `startWorktreeChat` pass the right one.
   - **Readers of `readMachineRepos()` that must handle `worktreeOf`:**
     - `projects.mjs`: `list()` around line 857 and `repoEntries()` around line 931. A machine worktree entry is
       emitted exactly as registry worktrees are: `describe({ ...entry, mode: MACHINE })` with `worktreeOf` set. So
       `/api/projects` contains it with `worktreeOf`, its `waiting`/`chatRunning` add onto the main project (around
       lines 883–889), and the frontend filters it out of top-level lists with `!p.worktreeOf`, as it already does. The
       chat header and project picker find it by id (`app.tsx` around lines 359–362, `project-picker.tsx` around line
       36).
     - `usage/index.mjs` `knownProjects()` around line 100 copies `worktreeOf`, so `listRepos` folds the worktree's
       paths into its main repo.
   - `lookup()` already returns `MACHINE` for anything in `repos.json`, so the worktree's context is machine mode
     through the existing path (`createRepoContext`, then `ensureMachineSetup` and `resolveRepo(root, MACHINE)`).
4. **The terminal toggle.**
   - `machineChatFlags(root)` returns `settings: null` when the toggle is on, because the hooks are then expected from
     the main checkout's `.claude/settings.local.json`. That file is untracked and git-excluded, so a worktree doesn't
     have it.
   - So in a worktree context, `ctx.machineFlags()` always passes `machinePaths().settings`, whatever the toggle says.
   - Main-checkout contexts are unchanged.
5. **One way to find a project by id.**
   - **The helper:** a new module, `packages/cli/src/ui/find-project.mjs`, exports `findAnyProject(id)`. It checks the
     registry (`findProject`), then `findMachineRepo(id)`, and returns the entry with `mode` (`'repo'` or `MACHINE`).
     It is a separate module so `registry.mjs` and `machine.mjs` don't import each other.
   - **Where it's used:** every `findProject` call that resolves a project or worktree id outside `registry.mjs`
     switches to it:
     - `projects.mjs`: around line 1225 (`mainOf`), 1259 (the failure cleanup in `startWorktreeChat`), and 1316/1323
       (`removeWorktree`). Line 341 (`lookup`) already checks both lists.
     - `chat-routes.mjs`: around line 151 (resume, 409 `worktree-removed`) and 185 (the main checkout's chat list
       hides worktree chats).
     - `live-review.mjs`: around line 77 (`mainIdOf`) and 158 (`chatCheckout`).
     - `usage/routes.mjs`: around line 59 (`mainIdOf`).
     - `worktrees.mjs`: `listChatWorktrees` and `pruneMissing` (lines 362–397) take the combined entry list, so
       `git worktree prune` runs for app repos too.
   - **Nesting:** `mainOf` of a worktree context then returns the real main repo, so a chat started from a worktree
     chat's project gets a sibling worktree under `<repo>.worktrees/`, never a nested one.
6. **The dirty-checkout rule is for committed repos only.**
   - In `chat-routes.mjs` (around lines 219–231), the branch that sends a new chat to a worktree because of uncommitted
     work (`hasUncommitted(root)` with no chat running) applies only when the project is not machine mode.
   - In `worktreeInfo`, for machine projects, `checkoutDirty` is reported but `worktreeWillBeCreated` is
     `chatRunning && check.ok`.
7. **The default branch for app repos.** `defaultNames(root)` in `worktrees.mjs` (around line 49) loads the repo's own
   `lib.mjs`, which app repos don't have, so it always falls back to `main`/`master`. In machine mode it calls the
   existing `loadRepoLib(root, MACHINE)` (`repo.mjs`, around lines 113–118) instead.
8. **Setup and machine routes resolve a worktree to its main project.** Setup can be opened from a worktree chat's
   header, which passes the worktree's id.
   - `machineProject` in `machine-routes.mjs` (around lines 153–160) maps an entry with `worktreeOf` to its main entry
     through `findAnyProject(worktreeOf)`. Every `/api/projects/:repoId/machine/*` change then applies to the main
     checkout: the terminal toggle writes the main checkout's `.claude/settings.local.json`, and command edits change
     the shared `machine.json`.
   - After a change, `reloaded()` reloads the main context **and** every loaded worktree context of that main project.
   - A test opens Setup with a worktree id and turns the terminal toggle on. The file appears in the main checkout,
     not in the worktree, and the main context's flags change.
9. **Maintenance and pruning see app worktrees.**
   - `listWorktrees` (`projects.mjs`, around lines 1302–1312) and the prune trigger in `list()` (around lines 844–849)
     read both lists, the registry and `repos.json` entries that have `worktreeOf`.
   - `pruneMissing` (`worktrees.mjs`, around lines 362–377) unregisters each entry from the list it came from:
     `removeMachineRepo` for machine entries, `unregisterProject` otherwise. It never calls `unregisterProject` for a
     machine entry, and neither does `rollback()` (around line 186).
   - A test deletes a worktree folder by hand. The entry leaves `repos.json`, it is reported once as pruned, and
     `registry.json` is not rewritten.
10. **Open Recent in the desktop app.** `recentRepos` in `packages/desktop/src/main.mjs` (around lines 431–446) skips
    `repos.json` entries that have `worktreeOf`, so worktrees never appear in File → Open Recent.

**Every `entry.mode` site** (for a builder auditing `projects.mjs`):

- `lookup()`: unchanged; it returns `MACHINE` for any `repos.json` entry, worktrees included.
- `remove()` (around line 1207): unchanged and now correct, because a machine worktree really is in `repos.json`.
- `describe` and `managedByCli` (around line 819): a machine worktree entry is described with `mode: MACHINE` and
  `worktreeOf`, the same as a registry worktree.
- `repoEntries()` (around line 931): passes `worktreeOf` for machine entries.

**API:** no shape changes. `GET /api/chats/new-info` keeps the same fields, and for app repos `blocked` is `null` when
git allows a worktree.

## Files to Touch

- `packages/cli/src/ui/worktrees.mjs` — modify:
  - `canCreate(root, { fetch, machine })`;
  - `createChatWorktree({ …, machine })` records the worktree through `addMachineWorktree` or `registerWorktree`, and
    so does the failure cleanup;
  - `defaultNames` uses the bundled lib in machine mode;
  - `listChatWorktrees` and `pruneMissing` take machine entries too; `pruneMissing` and `rollback()` unregister from
    the entry's own list, and never call `unregisterProject` for app repos (SA 9).
- `packages/cli/src/machine.mjs` — modify: `addMachineWorktree(root, mainId, chatWorktree)`. `isRepoEntry` keeps the
  optional `worktreeOf` and `chatWorktree`.
- `packages/cli/src/ui/projects.mjs` — modify:
  - remove the two machine guards;
  - add `findAnyProject`, used by `mainOf` and `removeWorktree`;
  - `list()` and `repoEntries()` handle machine worktree entries;
  - worktree contexts' `machineFlags` always pass the settings;
  - `worktreeInfo` for machine.
- `packages/cli/src/ui/chat-routes.mjs` — modify:
  - the dirty-checkout worktree branch applies only when not machine mode;
  - `findAnyProject` at the resume check and in the chat-list filter.
- `packages/cli/src/ui/find-project.mjs` — create: `findAnyProject(id)`.
- `packages/cli/src/ui/live-review.mjs`, `packages/cli/src/ui/usage/routes.mjs` — modify: `findAnyProject` in
  `mainIdOf` and `chatCheckout`.
- `packages/cli/src/ui/machine-routes.mjs` — modify: `machineProject` resolves a worktree to its main entry, and
  `reloaded()` reloads the main context and its worktree contexts (SA 8).
- `packages/desktop/src/main.mjs` — modify: `recentRepos` skips worktree entries (SA 10).
- `packages/cli/src/ui/usage/index.mjs` — modify: `knownProjects()` copies `worktreeOf` for machine entries.
- `packages/cli/test/ui/worktree-chats-machine.test.mjs` — create. It uses a desktop server, an app-setup repo opened
  with `mode: 'machine'`, and fake claude, and checks:
  - `new-info` isn't blocked while a chat runs;
  - a second chat while one runs makes a worktree, which is recorded in `machine/repos.json` with `worktreeOf` and is
    **absent from `registry.json`**;
  - it is in `/api/projects` with `worktreeOf` (not as a top-level project), and its running chat counts on the main
    project;
  - the main checkout's chat list excludes the worktree chat, and resuming the worktree chat works (no
    `worktree-removed`);
  - Live review on the worktree chat reads the worktree's folder, keyed by the main project;
  - a chat that fails to start after its worktree was made leaves no worktree and no `repos.json` entry;
  - the worktree chat's argv has `--settings`, `--plugin-dir` and `--append-system-prompt-file`, **also with the
    terminal toggle on**;
  - a task made by the worktree chat's hooks appears under the main project;
  - uncommitted work with no chat running means the new chat starts in the checkout, with no worktree;
  - a chat started from the worktree's own project makes a sibling worktree under `<repo>.worktrees/`, not a nested
    one;
  - removing the worktree drops it from `repos.json`, and `git worktree list` no longer shows it;
  - a clone whose `origin/HEAD` points at `develop`, with the checkout on another branch, gets worktrees based on
    `develop`;
  - Setup opened with a worktree id applies the terminal toggle to the main checkout (SA 8);
  - a worktree folder deleted by hand is pruned from `repos.json` once, and `registry.json` isn't rewritten (SA 9);
  - `registry.json` is byte-for-byte unchanged after making, using, failing to make and removing an app-repo
    worktree;
  - a committed repo without Shipline on main still answers `worktree-no-shipline`, unchanged.
- `packages/desktop/scripts/smoke.mjs` — modify: in the smoke's app repo, start a second chat while the first runs,
  and expect a worktree chat with no `chat-active` or "Commit Shipline" error.
- `docs/plans/shipline-4-0-0-desktop-ui-feedback.md` — modify: note this item, planned here.
- `packages/cli/CHANGELOG.md` — modify: one line in 4.0.0.

## Behavior & Edge Cases

- **Git can't make a worktree** (bare, or not git): the message stays as today ("A worktree cannot be made in this
  folder").
- **The main app repo is removed from the app while its worktree exists:** the worktree entry stays in `repos.json`
  with a `worktreeOf` that no longer resolves. Removing it from Setup → Maintenance still works, through
  `removeMachineRepo` and `git worktree remove` run from `dirname(group)`.
- **Env files** (`.env*`) are copied into the worktree, as today.
- **The terminal toggle on:** the worktree chat still gets `--settings`. The main checkout's `settings.local.json` is
  untouched.
- **An older app or CLI version** reading `repos.json`: an older app would show a worktree entry as an extra project,
  because it ignores `worktreeOf`. This is accepted: 4.0.0 is the first release with `repos.json`, so there is no older
  app.

## Alternatives considered

| Option | Why not chosen |
|---|---|
| An in-app "commit the Claude setup" action | Not needed: the app's setup reaches a worktree through `--settings` and the shared store. The user left it out. |
| Recording app-repo worktrees in the shared registry with an inherited mode | The npm CLI's `shipline ui` and `upgrade --all` would list them as missing projects. The user chose the app's own list (review R1-6). |
| A message only ("not available yet for app repos") | It leaves the feature broken, and the fix is contained. |
| Dirty-checkout rule for app repos too | The user chose "only while a chat runs". App users often leave uncommitted work between chats and expect the next chat to see it (review R1-5). |

## Assumptions

- **Shared store:** `mainRoot(worktreeRoot)` resolves to the main checkout. Checked in the code (`lib.mjs:402-418`).
- **Hooks:** the machine settings' hooks run Shipline's `run-hook` from the app's runtime, with no repo file, so they
  work in any checkout.
- **Serving a worktree:** `probeRepo` and `resolveRepo` in MACHINE mode accept a worktree folder. Checked
  (`repo.mjs:129-140, 216`).
- **Lookups:** `repos.json` is read by `machine.mjs`, `projects.mjs`, `usage/index.mjs` and
  `packages/desktop/src/main.mjs` (`recentRepos`), from searching for `readMachineRepos()`. Every `findProject` site that resolves a worktree id is listed in Surface Area 5.

## Risks

| Risk | Likelihood / impact | Mitigation |
|---|---|---|
| A `readMachineRepos()` reader treats a worktree entry as a project | Low / low | The four readers are listed, and the test checks the project list and Usage |
| `pruneMissing`/`listChatWorktrees` miss machine worktrees, leaving stale ones | Low / low | They take machine entries, and the removal test checks `git worktree list` |
| Hooks in the worktree resolve a different store than the UI | Low / medium | The test checks a task made in the worktree chat appears under the main project |

## Rollout and rollback

Ships inside 4.0.0, app repos only. To roll back, restore the two machine guards. Machine worktrees already made stay
in `repos.json` and can be removed from Maintenance. Nothing is migrated.

## Constraints

- Nothing is ever committed into an app repo, and nothing is written to the CLI's registry for app repos.
- Committed (CLI) repos behave exactly as before.
- No new dependencies.

## Verification

- **CLI:** the new test file, then the full `pnpm test:cli`.
- **Packaged app:** `pnpm desktop:dist`, then `pnpm desktop:smoke` with the new step.
- **Manual, in the installed app,** in shipline-pocs:
  1. Start a chat, then a second while the first runs. The second opens in a worktree, with a worktree note.
  2. In the second chat, Claude follows the Shipline path (hooks active), and its task shows under shipline-pocs.
  3. With uncommitted work and nothing running, a new chat starts in the checkout.
  4. End the second chat with "also remove its worktree", and the worktree is gone.

## Open Questions

None.

## Review log

| ID | Severity | Finding | Response | Outcome |
|---|---|---|---|---|
| R1-1 | blocker | With the terminal toggle on, worktree chats get no `--settings` and run with no hooks | Fixed: worktree contexts always pass the machine settings (Surface Area 4), with a test with the toggle on | fixed |
| R1-2 | major | The plan missed the two hard-coded MACHINE guards that actually block this | Fixed: Problem corrected; both guards removed (Surface Area 1) | fixed |
| R1-3 | major | `mainOf` only searches the registry, so worktrees nest and prune skips | Fixed: `findAnyProject` used by `mainOf`, `removeWorktree`, `listChatWorktrees` and `pruneMissing`, plus a nesting test (Surface Area 5) | fixed |
| R1-4 | major | `modeOf` mixed "how served" with "which list"; `remove()` went to the wrong list | Fixed: superseded. Worktrees now live in `repos.json`, so `remove()` is correct as is; every `entry.mode` site is listed | fixed |
| R1-5 | major / question | The dirty-checkout rule would silently start applying to app repos | Asked the user: only while a chat runs. Fixed (Surface Area 6), with a test | fixed (user decision) |
| R1-6 | minor | Machine worktrees in the shared registry show as missing in the CLI | Asked the user: record them in `machine/repos.json` instead (Surface Area 3). This changed the approach | fixed (user decision) |
| R1-7 | minor | The `repo.mjs` change and the open question are already settled by the code | Fixed: both dropped, and the facts written into Surface Area | fixed |
| R1-8 | minor | App repos never get their real default branch | Fixed: `defaultNames` uses the bundled lib in machine mode (Surface Area 7), with a test | fixed |
| R2-1 | major | Registry-only `findProject` lookups (chat list, resume, Live review, usage, failure cleanup, `removeChatWorktree`) miss app-repo worktrees (introduced by SA 3) | Fixed: `findAnyProject` in a new `find-project.mjs`, used at every listed site; `removeChatWorktree` takes the unregister function; tests added (SA 3, SA 5) | fixed |
| R2-2 | major | "Never listed as a project" conflicts with the frontend, which needs worktrees in `/api/projects` with `worktreeOf` | Fixed: machine worktrees are emitted like registry worktrees, with `worktreeOf`; the test was changed (SA 3) | fixed |
| F1-1 | major | (fresh review) Setup opened from a worktree chat changes the shared setup; the terminal toggle would strip the main checkout's hooks | Fixed: `machineProject` resolves a worktree to its main entry, and the reload covers main plus worktrees, with a test (SA 8) | fixed |
| F1-2 | major | (fresh) Maintenance and pruning still read only the registry; `pruneMissing` always uses `unregisterProject` | Fixed: both lists read, each entry unregistered from its own list, with a hand-deleted-folder test (SA 9) | fixed |
| F1-3 | minor | (fresh) `recentRepos` in `desktop/src/main.mjs` also reads `repos.json` | Fixed: worktree entries skipped (SA 10), and the assumption corrected | fixed |
| F1-4 | minor | (fresh) `rollback()` and `pruneMissing` still rewrite `registry.json` for app repos | Fixed: no `unregisterProject` on the machine path; a byte-for-byte registry test (SA 9) | fixed |
| F1-5 | minor | (fresh) The `develop` test could pass without the change; item 7 is just `loadRepoLib(root, MACHINE)` | Fixed: test from an `origin/HEAD` → `develop` clone; SA 7 reworded | fixed |
