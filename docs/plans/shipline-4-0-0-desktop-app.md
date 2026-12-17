# Shipline 4.0.0: desktop app and machine setup

**Status:** Approved (review must-fixes 1–4 applied 2026-12-14)
**Release:** 4.0.0 (major). Branch `release/4-0-0`, cut from `main` after 3.1.0 merges.

> **Superseded in part by [shipline-4-0-0-desktop-production.md](shipline-4-0-0-desktop-production.md).** Where they differ, the
> production plan wins: the app keeps its own data folder (`SHIPLINE_HOME` = the app's userData, not `~/.shipline`), it never
> attaches to a `shipline ui` server from the CLI, and the first-launch prerequisites check (`/api/prereqs`) became the accounts
> flow (`/api/accounts`, the onboarding page and Settings). Corrections found while building: step 5.2 of the hook checks is a
> guardrail deny (not a prompt); the local marketplace lives at the machine folder's root (`<machine>/marketplace`); and
> `--plugin-dir` is always passed for a machine project, whatever the terminal toggle says.

## Problem & Goal

Today Shipline has one way in: `npx @forgeyard/shipline init` commits the setup (`.shipline/`, `.claude/agents`,
`.claude/skills`, hooks in `.claude/settings.json`, a CLAUDE.md block) into every repo, and `shipline ui` serves it.
Someone who does not want to push the setup into each of their repos (personal use, a team that has not adopted it,
many repos) has no option.

4.0.0 gives two ways to use Shipline locally:

1. **In the repo (CLI, unchanged):** `init` commits the setup; `shipline ui` serves it. Shared with the team.
2. **On the machine (new desktop app):** a macOS Electron app. The user opens any local folder ("Open Folder…", like the
   Claude / ChatGPT desktop apps) and uses Shipline on it with **nothing written to the repo**. The setup lives once on
   the machine and applies to every repo opened this way.

**Success:** a user with only the app, Claude Code and git installed (no Node, no npx) downloads the .dmg, opens a repo,
starts a chat, and the guardrails work (an edit before plan approval is refused, stages advance), with `git status`
showing nothing new in the repo.

## Scope

### In

- `packages/desktop`: an Electron app (macOS only) that hosts the existing `shipline ui` server and shows the existing
  React UI in a native window.
- **Machine setup** ("app mode"): one global setup in `~/.shipline/machine/`, applied to chats the app starts, with no
  repo files.
- Native "Open Folder…" (window menu, project picker, menu-bar icon), recent repos in File → Open Recent and the
  menu-bar menu.
- Attach to an already-running CLI `shipline ui` server of the same version; offer to restart it when the version
  differs.
- Close window → app keeps running in the menu bar (server and chats continue); Quit stops what the app started.
- Native macOS notifications (the existing notification code, through Electron) when a chat needs input or finishes,
  also while the window is closed.
- First-run prerequisite check (claude, git, gh) with install guidance and a Re-check button. No auto-install.
- Per-repo **terminal toggle**: makes plain `claude` in a terminal in that repo use the machine setup too, through
  git-ignored local files only.
- Global Settings page for the machine config; per-repo detected commands, editable.
- Phone access (`--remote` / pairing) works in the app as in the CLI (it is the same server).
- Unsigned universal macOS .dmg built by CI on release tags and attached to the GitHub Release.
- Tests: CLI test-suite coverage for machine mode, a Playwright-Electron smoke test, a manual walkthrough.

### Out (later)

- Windows and Linux builds.
- Code signing, notarization, auto-update (users bypass Gatekeeper; new versions downloaded by hand).
- Installing a `shipline` terminal command from the app.
- Clone from a git URL (only existing local folders).
- Switching a repo between modes (machine → committed or back). Needs manual uninstall in v1.
- Machine mode from the CLI: `shipline ui` keeps today's behaviour. The server supports machine-mode repos, but the
  "Use without installing" choice only appears inside the desktop app.
- Any change to the in-repo (committed) mode.

## Surface Area

### Architecture

- **One server, one codebase.** The desktop app runs `startServer()` from `@forgeyard/shipline` (workspace
  dependency; imported as `@forgeyard/shipline/src/ui/server.mjs` and `@forgeyard/shipline/src/machine.mjs`, which
  works because the package has no `exports` field) in an Electron `utilityProcess` (the app's own Node; a server
  crash or `process.exit` does not kill the app), with `{ dir: false, open: false }`. The window loads the URL
  `startServer` returns (`http://127.0.0.1:<port>/?t=<token>#/…`), so the existing token/cookie auth is unchanged.
- **No start folder (`dir: false`).** New in `startServer`: `dir: false` means "no start folder". It skips
  `resolveRepo` and does not create an install context; `cwd` is never used (a Finder-launched app runs in `/`). The
  returned URL opens the overview (`#/`), or the welcome screen when prerequisites are missing (the UI decides).
  `dir: null`/`undefined` keeps today's meaning (the current folder) for the CLI. Startup errors that call `fail()`
  still exit the server process; `server-host.mjs` catches what it can, posts `{ error }` to main, and main shows the
  crash dialog (log path, Restart / Quit) for both a posted error and an unexpected exit.
- **Attach.** On launch the app reads `~/.shipline/server.json` (`readServerRecord` + `serverAlive`).
  - Same version → it uses the running server through `handoff()` and loads the URL it answers. It never starts a
    second server. Quit leaves an attached server running.
  - Different version → a dialog: "Shipline UI <x> is running from the terminal. Restart it with the app's <y>? Chats
    running in it will stop." Restart sends SIGTERM to the recorded pid (the server's own `shutdown` runs), waits for
    the record to go, then starts the app's own server. Cancel quits the app.
- **Single instance.** `app.requestSingleInstanceLock()`; a second launch focuses the first window.
- **PATH.** A macOS GUI app gets a minimal PATH, so `claude`, `git` and `gh` would not be found. On startup the app
  reads the login shell's PATH (`$SHELL -ilc 'printf %s "$PATH"'`, 5 s timeout, fallback: the current PATH plus
  `/opt/homebrew/bin`, `/usr/local/bin`, `~/.local/bin`) and passes it to the server process.
- **Preload bridge.** `window.shiplineDesktop = { isDesktop: true, version, pickFolder(): Promise<string|null>,
  showWindow(): void, onOpenDir(cb: (dir: string) => void): () => void }` through `contextBridge` (contextIsolation
  on, nodeIntegration off, sandbox on). The UI shows desktop-only controls only when the bridge exists.
- **IPC.** Three channels, nothing else:
  - `desktop:pick-folder` (invoke, renderer → main) → the native folder dialog → `string | null`.
  - `desktop:show-window` (send, renderer → main) → show and focus the window.
  - `desktop:open-dir { dir }` (send, main → renderer). Every main-side open (File → Open Folder… / Cmd+O after the
    native picker, Open Recent, the menu-bar items) shows the window and sends this; the renderer runs the same open
    flow as its own "Open Folder…" button. **The renderer owns the open flow**; main never calls the server API.
  - The recent list is built in main (from the registry and `repos.json`, read with `@forgeyard/shipline` helpers on
    each menu build) and is not exposed to the renderer.
- **Window lifecycle.** Close hides the window instead of destroying it, so the renderer (and its notification code)
  keeps running. The menu-bar (Tray) icon and the Dock icon show it again. Quit (Cmd+Q, menu-bar → Quit) shuts down an
  app-owned server (`close()`) and exits.
- **Menus.** App menu (About, Quit), File → Open Folder… (Cmd+O), File → Open Recent (last 10 repos from the
  registry and the machine repo list, most recently opened first), Edit (standard roles so copy/paste work), View
  (reload, devtools only in dev builds), Window. Menu-bar icon menu: Show Shipline, Open Folder…, recent repos (5),
  Quit.
- **Open a folder.** `pickFolder()` (or a `desktop:open-dir` event) → the UI calls `POST /api/projects/open { dir,
  mode? }` (new route, normal session auth) and navigates to the result. The server resolves the git root:
  - folder has committed Shipline (`.shipline/config.yml`) → opened as an in-repo project, as `handoff` does today. A
    note in the install/project screen says it uses the repo's committed setup. **Machine mode is never offered for
    it.**
  - no Shipline → the install wizard, which in the desktop app offers **"Use without installing"** (machine mode,
    default and first) and "Install in this repo" (the existing init flow).
  - not a git repo → an error: "Shipline needs a git repository. Run `git init` in this folder first."

### Machine setup (data on disk)

All under `~/.shipline/machine/` (`shiplineHome()/machine`). Written by the desktop app's main process on every
launch, before the server starts (`materializeMachineSetup({ runtime: process.execPath })`), so it always matches the
bundled CLI version and the app's current location:

| Path | What | On launch |
| --- | --- | --- |
| `config.yml` | The one global config (same schema as `.shipline/config.yml`, `commands` ignored). Created from `templates/shipline/config.yml`. | Kept if present (user edits). |
| `rules.md` | The global project rules (what `.claude/skills/shipline-workflow/rules.md` is in a repo). | Kept if present. |
| `bin/` | Copy of `templates/shipline/bin/*.mjs`. | Overwritten. |
| `bin/run-hook`, `bin/stage` | sh wrappers: `ELECTRON_RUN_AS_NODE=1 SHIPLINE_MACHINE=1 exec "<app binary>" "<machine>/bin/run-hook.mjs" "$@"` (and `stage.mjs`). If the app binary is gone (app moved/deleted), print the existing `systemMessage` JSON ("Shipline's app is missing; open it once to repair the setup") and exit 0. | Overwritten (fixes a moved app). |
| `plugin/` | A Claude Code plugin: `.claude-plugin/plugin.json` (name `shipline`), `agents/`, `skills/`, rendered from `templates/claude/`. `rules.md` copied in from `../rules.md`. | Overwritten, then rules.md copied. |
| `marketplace/.claude-plugin/marketplace.json` | A local marketplace listing `plugin/` (for the terminal toggle). | Overwritten. |
| `settings.json` | Hooks + permissions from `templates/settings-hooks.json`, rendered to call `<machine>/bin/run-hook <event>`; allow rule `Bash(<machine>/bin/stage:*)`. | Overwritten. |
| `system-prompt.md` | `templates/claude-md-section.md` rendered (stands in for the CLAUDE.md block). | Overwritten. |
| `repos.json` | `{ version: 1, repos: [{ id, root, addedAt, lastOpenedAt }] }`: the repos using machine mode. | Kept. |
| `version` | The CLI version that wrote it. | Overwritten. |

**Rendering.** Template text that refers to `.shipline/bin/<x>.mjs`, `node .shipline/bin/stage.mjs` and
`.shipline/config.yml` is rewritten to the machine paths (`<machine>/bin/stage`, `<machine>/config.yml`). Done by one
function in `src/machine.mjs` with an explicit replacement table, and a test that fails if any machine-rendered file
still contains `.shipline/bin` or `.shipline/config.yml`.

**Machine repos live in their own list (`repos.json`), not in the registry.** An older CLI that reads the registry
would see a machine repo as having no `.shipline/config.yml` and treat it as missing; a separate list keeps older
versions blind to it. `projects.mjs` merges both lists, and each project carries `mode: 'repo' | 'machine'`.

**Per-repo machine data** in the repo's existing store (`storeDir(root)`), file `machine.json`:
`{ version: 1, commands: { test, lint, build, dev, … }, commandsEdited: boolean, terminal: boolean }`.
`commands` is filled from `detect-commands.mjs` when the repo is first opened, and re-detected on each open while
`commandsEdited` is false.

### Hook library (`templates/shipline/bin/lib.mjs`)

When `SHIPLINE_MACHINE=1` (set by the wrappers):
- root = the git toplevel of `CLAUDE_PROJECT_DIR` / cwd (no `.shipline/config.yml` walk);
- config = `~/.shipline/machine/config.yml`, with `commands` taken from `<store>/machine.json`;
- rules = `~/.shipline/machine/rules.md`.

Without the variable nothing changes, so committed repos behave exactly as today. lib.mjs is vendored into repos, so
this change goes through the normal upgrade path.

### Chats the app starts (`src/ui/claude.mjs`, `src/ui/chat.mjs`)

For a machine-mode repo `buildArgs` adds Shipline's own flags. `FORBIDDEN_FLAGS` still refuses them from anything
user-supplied (picker controls). The comment documents the second exception:
- terminal toggle **off**: `--settings <machine>/settings.json --plugin-dir <machine>/plugin
  --append-system-prompt-file <machine>/system-prompt.md`
- terminal toggle **on**: only `--append-system-prompt-file …`. The hooks and plugin already come from the repo's
  `.claude/settings.local.json`; passing them again would run every hook twice.

In-repo projects: argv unchanged.

### Terminal toggle (per machine-mode repo, Setup → Maintenance, default off)

**On:**
- merges into the repo's `.claude/settings.local.json` (created if missing; other keys kept):
  - the hooks and allow rule from `<machine>/settings.json`;
  - `extraKnownMarketplaces: { "shipline-machine": { source: { source: "directory", path: "<machine>/marketplace" } } }`;
  - `enabledPlugins: { "shipline@shipline-machine": true }`.
- adds `.claude/settings.local.json` to `.git/info/exclude` unless `git check-ignore` already ignores it.

**Off:** removes exactly those keys (and the file if it is left empty); the exclude line stays.

`machine.json.terminal` records the state. Every write is shown before saving (the existing save-dialog pattern),
since it touches a file in the repo folder.

### API (new and changed routes, all under existing session auth)

- `POST /api/projects/open { dir, mode?: 'machine' }` is the **only** place a machine-mode repo is registered: with
  `mode: 'machine'` it writes `repos.json` and `machine.json` (detected commands). The wizard's "Use without
  installing" calls it. →
  - `{ repoId, mode }` when opened;
  - `{ install: true, root }` when it needs the wizard choice;
  - 400 for a folder that is not a git repo.
  - `mode: 'machine'` on a folder with committed Shipline: 409.
- `GET /api/projects`: each entry gains `mode`.
- `GET /api/machine/settings` / `PUT /api/machine/settings`: the global config.yml and rules.md, same
  read/preview/save shape as the existing setup routes.
- `GET /api/projects/:repoId/machine` → `{ commands, detected, commandsEdited, terminal }`.
  - `PUT …/machine/commands` updates commands.
  - `PUT …/machine/terminal { on, preview? }` returns the diff on preview and applies it otherwise.
- `GET /api/prereqs` → `{ claude: { found, version, ok }, git: { found, version }, gh: { found, version } }`, reusing
  `claudeHealth` / `ghVersion`.
- Existing setup routes for a machine-mode repo: config edits go to the global config (with the banner below), and
  agents and skills are read-only (they are the shipped plugin).

### UI (packages/ui)

- **Desktop detection:** `lib/desktop.ts` wraps `window.shiplineDesktop`.
- **Project picker / sidebar:** "Open Folder…" when in the desktop app. A small "machine" badge on machine-mode
  projects.
- **Install wizard (desktop):** a first step choosing "Use without installing" (recommended, explains nothing is written
  to the repo) or "Install in this repo" (existing flow). Committed repos skip it and show the "uses this repo's
  committed setup" note.
- **Settings (machine-mode repo):** the Setup page edits the global config, under a banner: "This is your machine
  setup. Changes apply to every repo opened without installing." It also has:
  - a "Commands for this repo" card: detected values, editable, "Re-detect";
  - in Maintenance, the terminal toggle with its preview.
- **Welcome / prerequisites:** first launch, and whenever `claude` or `git` is missing. Shows what is found, install
  hints (Claude Code install command, Xcode CLT for git, `brew install gh`, marked optional) and a Re-check button. The
  app is usable once claude and git are found.
- **Notifications:** the existing `lib/notifications.ts`. Clicking one calls `shiplineDesktop.showWindow()` before
  navigating.

## Files to Touch

**packages/desktop (create)**
- `packages/desktop/package.json` (create): `@shipline/desktop`, private, version `4.0.0`. Deps: `@forgeyard/shipline:
  workspace:*`. Dev deps: `electron`, `electron-builder`. Scripts: `dev` (`electron .` against the workspace),
  `dist`, `smoke`. `dist`:
  1. builds ui-dist (`node ../cli/scripts/build-ui.mjs`);
  2. `pnpm --filter @shipline/desktop deploy --prod build/app` (copies `@forgeyard/shipline` with `src`,
     `templates` and `ui-dist` as real files, no symlinks);
  3. `electron-builder --mac --universal --projectDir build/app` (config read from this package.json via
     `--config`).

  electron-builder config: appId `dev.forgeyard.shipline`, productName `Shipline`, `asar: false` (unsigned, so asar
  gains nothing; the server, templates and `bin/*.mjs` stay plain files readable by the utilityProcess and by
  `materializeMachineSetup`), `mac.identity: null`, target `dmg`, icon `build/icon.png`. `build/app` is git-ignored.
- `packages/desktop/src/main.mjs` (create): single-instance lock, PATH fix, machine-setup materialize, attach / version
  dialog / start server, window, close-to-hide, menus, tray, recent list, quit.
- `packages/desktop/src/server-host.mjs` (create): the utilityProcess entry. Calls `startServer({ dir: null, open:
  false })` and posts `{ url, port }` (or an error) to the parent.
- `packages/desktop/src/preload.cjs` (create): the `shiplineDesktop` bridge (IPC to main).
- `packages/desktop/src/login-path.mjs` (create): login-shell PATH with timeout and fallback.
- `packages/desktop/build/icon.png` (create): 1024×1024, from `packages/ui/public/icon.svg`.
- `packages/desktop/build/trayTemplate.png`, `trayTemplate@2x.png` (create): monochrome menu-bar icons from the same svg.
- `packages/desktop/scripts/smoke.mjs` (create): Playwright `_electron` launch **of the packaged
  `Shipline.app/Contents/MacOS/Shipline`** (path from `dist` output; fails if it is missing, never falls back to
  `electron .`), using root `playwright-core`, with a temp
  `SHIPLINE_HOME` and a fixture git repo. Opens it through `POST /api/projects/open` (machine mode), then asserts:
  - the chat page renders;
  - `~/.shipline/machine/settings.json` exists;
  - `git status --porcelain` in the fixture is empty.
- `packages/desktop/.gitignore` (create): `build/app`, `dist`.
- `packages/desktop/README.md` (create): dev/build instructions and the Gatekeeper bypass for unsigned builds.

**packages/cli**
- `src/machine.mjs` (create):
  - machine paths and `materializeMachineSetup({ runtime })` (render table included);
  - `repos.json` read/add/remove/touch;
  - per-repo `machine.json` read/write;
  - commands detection on open;
  - terminal toggle plan/apply/remove (`settings.local.json` merge, `.git/info/exclude`).
- `src/ui/machine-routes.mjs` (create): `/api/machine/settings`, `/api/projects/:repoId/machine*`, `/api/prereqs`.
- `src/ui/projects.mjs` (modify): merge machine repos into the list with `mode`, machine-mode contexts,
  `POST /api/projects/open`, route table entries.
- `src/ui/repo.mjs` (modify):
  - `configFileOf(root, mode)` and `libFor(root, mode)`;
  - machine-aware `probeRepo` / `resolveRepo` / `loadRepoLib` (machine → `<machine>/bin/lib.mjs`).
- `src/ui/claude.mjs` (modify): `buildArgs` takes `machine: { settings, pluginDir, systemPrompt } | null`. Comment
  update on `FORBIDDEN_FLAGS`.
- `src/ui/chat.mjs` (modify): pass the machine flags from the context (toggle-aware).
- `src/ui/setup.mjs` (modify): `targetPath` for machine mode (global config / rules), agents read-only for machine repos.
- `src/ui/server.mjs` (modify): `startServer({ dir: false })` no-start-folder mode (see Architecture).
- `src/ui/tickets.mjs`, `src/ui/watch.mjs`, `src/ui/chat-routes.mjs`, `src/ui/server.mjs` (modify): replace the
  hard-coded `.shipline/config.yml` paths with `configFileOf`. In `watch.mjs`, watch the global config for machine repos.
- `templates/shipline/bin/lib.mjs` (modify): `SHIPLINE_MACHINE` root/config/commands/rules resolution.
- `templates/shipline/bin/stage.mjs`, `run-hook.mjs`, `session-start.mjs`, `guard.mjs` (modify only if they resolve
  config or rules paths themselves rather than through lib.mjs): use lib.mjs.
- `package.json` (modify): version `4.0.0`.
- `CHANGELOG.md` (modify): 4.0.0 entry.
- `README.md` (modify): "Two ways to use Shipline" section (CLI in-repo vs desktop app).
- `test/machine.test.mjs` (create):
  - materialize: files, render table, no `.shipline/bin` left, wrapper missing-binary message, user config kept;
  - repos.json; machine.json + command detection / edit flag;
  - terminal toggle merge/remove/exclude, including an existing settings.local.json with other keys;
  - lib.mjs under `SHIPLINE_MACHINE`: guard refuses an edit before plan approval in a repo with no `.shipline/`.
- `test/ui/…` (create `test/ui/machine-routes.test.mjs`; modify the existing claude argv test file):
  - `buildArgs` with and without machine flags, toggle on/off;
  - `/api/projects/open` cases (committed, no Shipline, machine, non-git, 409);
  - `/api/projects` mode;
  - `/api/prereqs` shape.

**packages/ui**
- `src/lib/desktop.ts` (create): typed bridge access.
- `src/lib/api.ts`, `src/lib/types.ts`, `src/lib/queries.ts` (modify): new routes, `mode` on projects.
- `src/components/project-picker.tsx`, `src/components/app-sidebar.tsx` (modify): Open Folder…, machine badge.
- `src/pages/install/install-wizard.tsx` (modify): desktop mode choice, committed-setup note.
- `src/pages/setup/setup-page.tsx`, `config-form.tsx`, `maintenance-page.tsx`, `agents-skills.tsx` (modify): banner,
  commands card, terminal toggle, read-only agents for machine repos.
- `src/pages/welcome/welcome-page.tsx` (create): prerequisites screen.
- `src/app.tsx`, `src/lib/routes.ts` (modify): welcome route and the redirect when prereqs are missing (desktop only).
- `src/lib/notifications.ts` (modify): `showWindow()` on click when in desktop.

**Repo root**
- `pnpm-workspace.yaml` (modify): add `electron` (and `electron-builder`'s native deps if pnpm asks) to
  `onlyBuiltDependencies`.
- `package.json` (modify): `desktop:dev`, `desktop:dist`, `desktop:smoke` scripts.
- `.github/workflows/desktop.yml` (create): on `v*.*.*` tags, `macos-latest`, Node 22, `pnpm install`,
  `desktop:dist`, `desktop:smoke` against the built app, then upload the .dmg to the tag's GitHub Release (create
  the release if missing; `contents: write`).
- `.github/workflows/cli.yml` (modify): run `test/machine.test.mjs` with the rest. No Electron in PR CI.

## Behavior & Edge Cases

- **No claude / git** → the welcome screen. Nothing else is reachable until both are found; `gh` is optional (PR
  features show their existing "gh missing" state).
- **Claude Code too old** → the existing `MIN_CLAUDE_VERSION` message on the welcome screen.
- **Folder is not a git repo** → the error above, no list entry.
- **Folder already in the list** → opens it (updates `lastOpenedAt`), no duplicate.
- **Machine-mode repo folder deleted or moved** → shown as missing, like a registry repo today, with "Remove from
  list" (removes from `repos.json` only; store untouched).
- **App moved or deleted** → the next launch rewrites the wrappers. Until then, hooks in terminal sessions print the
  "open the app once" system message and do not block.
- **CLI server started later while the app's server runs** → the existing handoff: the CLI hands off to the app's
  server (same record file). A different-version CLI prints its existing "already running; stop it to use x" line.
- **App attached to a CLI server and the user quits the terminal server** → the window loses the connection, shows the
  existing reconnect state, and the app offers "Start Shipline's own server" after the server record disappears.
- **Server process crashes** (utilityProcess exits) → a dialog with the log path (`serverLogFile()`) and
  Restart / Quit.
- **Port**: always a free port (0). There is no port setting in the app.
- **Quit with running chats** (app-owned server) → confirm "N chats are running and will stop".
- **Terminal toggle on and the user deletes `.claude/settings.local.json` by hand** → the Maintenance page shows the
  toggle as on but "not applied" (checked on read) with "Re-apply".
- **Global config edit while chats run** → applies to new turns as today (`watch.mjs` change event); there is no
  restart.
- **Phone access** → works as today. The phone sees machine-mode repos like any other.

## Constraints

- Committed (in-repo) behaviour, files and CLI output must not change. The existing test suite must pass unchanged.
- Nothing is written to a machine-mode repo's working tree except, when the user turns on the terminal toggle and
  confirms the preview, `.claude/settings.local.json` and a line in `.git/info/exclude`.
- Electron security defaults: `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`. Only
  `http://127.0.0.1:<port>` may load in the window; other links open in the default browser
  (`setWindowOpenHandler`, `will-navigate` guard).
- Machine setup files hold no secrets. The server token stays out of logs (existing rule).
- **Plugin skill names:** Claude Code namespaces plugin skills (`shipline:shipline-workflow`). Every place that names
  a skill or agent (session-start text, guard messages, the system prompt, the workflow skill itself) must work when
  loaded as a plugin. The builder verifies this against a real `claude` run and renders names in `materialize`
  where needed.
- Depends on 3.1.0 being merged. 4.0.0 is cut from main after that.

## Verification

1. **CLI tests** (`pnpm test`): the new machine and route tests, and everything existing still green.
2. **UI checks:** typecheck, build, `format:check`, `pnpm a11y` on the welcome page, the install choice and the
   machine Settings.
3. **Smoke** (`pnpm desktop:smoke`, after `desktop:dist`): the Playwright-Electron run against the packaged app,
   locally and in `desktop.yml`. It also checks the window opens on the overview (not an install screen for `/`).
4. **CI:** a test tag on a fork or a pre-release tag builds the universal .dmg and attaches it to the Release.
5. **Manual walkthrough** (the user, clean macOS account, only Claude Code + git installed, no Node):
   1. Install the .dmg, bypass Gatekeeper, launch → welcome screen shows everything found.
   2. Open Folder… on a repo without Shipline → "Use without installing" → start a chat → ask for a code edit
      before a plan → refused by the guard; approve a plan → stages advance; `git status` clean.
   3. Close the window → the menu-bar icon remains; a chat question arrives → native notification → click → window
      shows the chat.
   4. Settings: edit a global config value; edit a repo command; turn the terminal toggle on (preview shown) →
      `claude` in a terminal in that repo is guarded the same way; `git status` still clean; toggle off → keys gone.
   5. Open Folder… on a repo with committed Shipline → opens with the "committed setup" note, no machine option.
   6. Run `npx @forgeyard/shipline ui` in a terminal while the app runs → hands off to the app's server.
   7. Quit the app; start a CLI 3.1.0 `shipline ui`; launch the app → version dialog → Restart → app's server runs.
   8. Move Shipline.app to another folder, launch → terminal hooks work again.

## Open Questions

- **Plugin namespacing** (see Constraints): whether every skill/agent reference survives being loaded as plugin
  `shipline`, and whether a local `directory` marketplace + `enabledPlugins` in `settings.local.json` loads without a
  trust prompt in the current Claude Code. The builder verifies this first. If the local marketplace needs a one-time
  interactive trust step, the terminal toggle shows that instruction.
- **Terminal sessions get no system-prompt block** (the CLAUDE.md section equivalent is passed only to app chats). It is
  assumed the session-start hook's context is enough in the terminal; confirm during the walkthrough.
- **Electron version / Node inside it:** the hooks require Node 18+ and the CLI Node 22+. Pin an Electron whose
  bundled Node is ≥ 22 (exact version chosen at build time, recorded in `packages/desktop/package.json`).
- The PR watcher covers only repos the UI has loaded (carried over from 3.1.0). This plan does not change that.
