# Shipline 4.0.0: desktop app, production pass (accounts, separation, native UX)

**Status:** Approved (2026-12-15)
**Release:** folded into 4.0.0 (nothing of 4.0.0 is committed or released yet). Builds on
`docs/plans/shipline-4-0-0-desktop-app.md`, which stays the base plan; this plan changes it where they disagree.
**Branch:** `release/4-0-0`

## Problem & Goal

The first real launch of the 4.0.0 app works, but it still behaves like a developer tool:

- Anything missing (Claude Code, its sign-in, git, gh, Jira) is reported as text telling you what to run in a terminal.
- The app and the npm CLI are entangled. The app takes over a running `shipline ui` of the same version, offers to
  restart one of another version, and both read and write `~/.shipline`. People will install one or the other (or both),
  and each must work on its own.
- Errors are raw toasts (for example "Shipline needs a git repository. Run `git init` in this folder first.", which
  doesn't even say which folder).

Goal: a Mac app that a person with nothing installed can open and use, like Claude desktop, ChatGPT desktop or Antigravity.

**Success means all four:**

1. **Fresh Mac, zero terminal.** On a new macOS user account (no claude, no gh, no `~/.shipline`), first launch to a
   working chat without opening Terminal once.
2. **Both installed, no clash.** The app and the npm CLI (`shipline ui`) run at the same time, even on the same repo; neither
   attaches to, restarts or reads the data of the other.
3. **Every failure has an in-app fix.** Every "not installed / not signed in / not connected" state shows a button that
   fixes it, never a terminal command.
4. **Feels native.** First-run flow, native window chrome, plain-language errors, Settings with Cmd+,.

## Scope

### In

1. **Full separation from the CLI.**
   - The app's data lives in `~/Library/Application Support/Shipline` (Electron's `userData` for product name Shipline):
     projects list, chats, preferences, Live review, usage, devices and the machine setup.
   - The app always runs its own server. It never looks at, attaches to or restarts a CLI `shipline ui`.
   - Done by setting `SHIPLINE_HOME` for the app (the CLI already resolves every data path through `shiplineHome()`).
2. **Accounts & tools**, each detected and fixed in-app:
   - **Claude Code** (required): install with the official installer, sign in, update when too old.
   - **git** (required): install Apple's Command Line Tools through Apple's own dialog.
   - **GitHub / gh** (optional): download the official gh release into the app's folder when missing, browser sign-in.
   - **Jira** (optional): detect an existing Atlassian connection in Claude Code and reuse it. Otherwise add Atlassian's
     MCP server to Claude Code (user scope) and run its browser sign-in. Disconnect removes only what the app added.
   - **Node for committed repos** (silent): if `node` is not on PATH, chats the app starts get a `node` shim that runs the
     app's bundled Node, so committed-repo hooks work for app-only users.
3. **First-run setup flow** (full window, shown once): Welcome → Get ready (Claude Code, git) → Connect (GitHub, Jira,
   skippable) → Open your first repo. If a required item breaks later, a blocking "Get ready" screen comes back.
4. **Settings** (sidebar item and App menu → Settings…, Cmd+,), replacing the app's "Setup" item. Sections: General,
   Accounts & tools, Shipline rules & config (today's machine Setup). Per-repo setup stays on each repo's page.
5. **Edge cases with an in-app fix:**
   - Claude Code too old → Update.
   - Folder is not a git repo → Initialize git here (init + first commit) or Choose another folder.
   - Offline or install failure → plain reason + Retry + "Show details".
   - Signed out after onboarding → "Sign in to Claude" sheet instead of a failed chat.
6. **Committed repos in the app:** chats use the repo's committed setup, but the app never edits committed setup
   files. Upgrade/install actions are hidden and the repo is labelled "Managed by the Shipline CLI in this repo".
7. **Native polish:** hidden title bar with inset traffic lights, sidebar to the top, a draggable header.
   - Plain-language errors with a next action everywhere in the app.
   - An update check against GitHub Releases with a Download button.
8. **Tests:** automated tests for this pass, plus the tests the base plan listed and that were never written
   (`test/machine.test.mjs`, `test/ui/machine-routes.test.mjs`, the buildArgs argv cases).

### Out

- Windows and Linux builds.
- Code signing and notarization. The app stays unsigned; the right-click → Open step stays documented in the README and
  the release notes.
- Importing the CLI's projects or chats into the app.
- Trackers other than Jira (Linear etc.).
- In-place auto-update (impossible for an unsigned macOS app); the update check only offers a download.
- Any change to how the npm CLI or `shipline ui` behaves for CLI users, apart from shared error codes gaining a `details`
  field.

## Surface Area

### Separation

- **Data folder.** `packages/desktop/src/main.mjs` sets `process.env.SHIPLINE_HOME = app.getPath('userData')` as its first
  statement after `app` is ready to give paths, before any `@forgeyard/shipline` function is called. Every module already
  calls `shiplineHome()` at call time, so the registry, store, preferences, Live review, usage, tickets cache, devices,
  `server.json`, `ui.log` and `machine/` all move with it. The utility process inherits the env.
  - Smoke tests and dev runs may override it with `SHIPLINE_DESKTOP_HOME` (used as-is when set).
- **Own server always.** Remove the "attach to a running `shipline ui`" path from `main.mjs`: no `readServerRecord()` of
  the CLI, no `handoff()`, no version-mismatch / restart dialogs.
  - Keep the single-instance lock.
  - Keep cleanup of a stale record in the app's **own** home: a leftover `server.json` whose pid is alive and whose
    command line is the app's utility process gets SIGTERM; otherwise the record is removed.
  - The `noFolder` handoff added to `server-record.mjs` in 4.0.0 is removed (it has no other user).
- **Port.** Keep "last-used port if free, else any free port". A CLI `shipline ui` holding the port just means the app
  picks another.
- **Hook wrappers.** The `bin/run-hook` and `bin/stage` wrappers that `machine.mjs` writes export
  `SHIPLINE_HOME="<app data dir>"` besides `ELECTRON_RUN_AS_NODE=1 SHIPLINE_MACHINE=1`, so hooks find the app's store.
  - Every path in the wrappers, in `settings.json`, in `marketplace.json` and in the hook commands written into a repo's
    `.claude/settings.local.json` (terminal toggle) is quoted for spaces. "Application Support" has one.
  - Test: a machine dir whose path contains a space runs a hook end to end.
- **Committed repos.** Detection is unchanged (committed `.shipline/config.yml` wins). In the app (`desktop` server
  option on), such a project reports `managedByCli: true`. The UI then hides "Upgrade available", the upgrade banner, the
  install/upgrade actions and config editing, and shows "Managed by the Shipline CLI in this repo".
  - The repo's Setup page is read-only in the app.
  - The install wizard in the app offers only the machine setup (no "install into this repo" choice).

### Accounts & tools (server, desktop only)

A new server module, `packages/cli/src/ui/accounts.mjs`, with routes registered **only** when `startServer` is called with
`desktop: true` (the app's `server-host.mjs` passes it; `shipline ui` never does). It replaces `GET /api/prereqs` (removed
from `machine-routes.mjs`; the UI moves to the new route).

**How it plugs in:**

- `accounts.mjs` exports `routes(app)`, returning `{ method, path, handler }[]` like `machine-routes.mjs` and
  `preferences.mjs`. `server.mjs` spreads it into its route list only when `desktop` is true. All other `desktop`
  branching (the PATH append, the node shim, `managedByCli`) also lives in `server.mjs`.
- Job progress goes out through `app.hub.send('accounts', data)`, on the existing single live-events stream (`sse.mjs`
  `createHub`), not a per-job stream.
- The git-init route is also defined in `accounts.mjs` (desktop only), at the path `/api/projects/git-init`.
- Jira matching reuses the exported `jiraServer()` rule from `stream.mjs` by import, with no change to `stream.mjs`.
- Binary overrides for tests: `SHIPLINE_CLAUDE_BIN` and `SHIPLINE_GH_BIN` (existing) and `SHIPLINE_XCODE_SELECT_BIN`
  (new, read by `accounts.mjs`).

**Status — `GET /api/accounts`:**

```
{
  claude: { state: 'ok'|'missing'|'too-old'|'signed-out', version, minVersion, account: string|null },
  git:    { state: 'ok'|'missing', version },
  gh:     { state: 'ok'|'missing'|'signed-out', version, user: string|null, source: 'system'|'app'|null },
  jira:   { state: 'ok'|'missing'|'needs-auth'|'failed', via: string|null, ownedByApp: boolean },
  job:    null | { tool, action, phase: 'running', startedAt }
}
```

Detection (sample outputs from the spike are in `packages/cli/test/fixtures/accounts/`; parse against them):

- **claude:** `claudeHealth()` as today. `account` is the email from `claude auth status` JSON when present, else null.
- **git:** `git --version` succeeds and `xcode-select -p` exits 0. Calling the `/usr/bin/git` stub without Command Line
  Tools would pop Apple's dialog, so check `xcode-select -p` **first** and skip `git --version` when it fails.
- **gh:** a `gh` on PATH (`source: 'system'`), else `<SHIPLINE_HOME>/tools/gh/bin/gh` (`source: 'app'`), else missing.
  `gh auth status --hostname github.com` decides signed-in. `user` comes from `gh api user --jq .login`, only when signed in.
- **jira:** `claude mcp list` output, parsed per line. Any server whose name or URL matches `/atlassian|jira/i`, the
  same rule as `jiraServer()` in `stream.mjs`. "✓ Connected" → ok, "Needs authentication" → needs-auth, other → failed,
  none → missing. `via` is the server name (for example `claude.ai Atlassian`). `ownedByApp` is true when the matched entry
  is the one the app added (recorded in `<SHIPLINE_HOME>/accounts.json` as `{ jiraServerName }`).
- Status results are cached for 30 s. Any action that finishes clears the cache.

**Actions — `POST /api/accounts/:tool/:action`:**

- Only one job runs at a time; a second call answers 409 `busy`.
- Each job streams SSE `accounts` events: `{ tool, action, phase: 'running'|'done'|'failed'|'cancelled', message, code?, url?, log? }`.
  - `message` is plain language.
  - `log` is the last 200 lines of raw output, sent only on `failed` (for "Show details").
- `POST /api/accounts/cancel` kills the running job.

| tool / action | What it runs | Ends when |
|---|---|---|
| `claude/install` | Downloads `https://claude.ai/install.sh` to a temp file and runs `/bin/bash <file>` (no `curl \| bash` string). | Exit 0, then `claudeHealth()` finds claude (the server's PATH already includes `~/.local/bin`). |
| `claude/login` | `claude auth login` (opens the browser; stdin closed). | Exit 0 and `claude auth status` says signed in. Timeout 10 min → `failed` "Sign-in timed out". |
| `claude/update` | `claude update`. | Exit 0 and version ≥ min. |
| `git/install` | `xcode-select --install` (Apple's dialog). | Polls `xcode-select -p` every 5 s, up to 60 min. Exit code 1 with "already installed" → done. |
| `gh/install` | GitHub API `repos/cli/cli/releases/latest` → `gh_<v>_macOS_universal.zip`, checked against the release's `gh_<v>_checksums.txt` (SHA-256), unzipped into `<SHIPLINE_HOME>/tools/gh/`. | `gh --version` from there works. |
| `gh/login` | `gh auth login --hostname github.com --git-protocol https --web`. Writes `\n` to stdin when gh asks to press Enter. Parses the one-time code (`XXXX-XXXX`) from its output and sends it as `code` with `url: https://github.com/login/device`; the UI shows the code with a Copy button and opens the URL. | Exit 0. |
| `gh/logout` | `gh auth logout --hostname github.com`, only when `source: 'app'`. With a system gh the UI shows the account but no sign-out. | Exit 0. |
| `jira/connect` | If status is `needs-auth` on an existing entry: `claude mcp login <that name>` (through `script`, as below). If `missing`: `claude mcp add --scope user --transport http shipline-jira https://mcp.atlassian.com/v2/mcp`, record the name in `accounts.json`, then `claude mcp login shipline-jira`. `mcp login` refuses to run without a terminal, so it runs as `/usr/bin/script -q /dev/null claude mcp login <name>` with stdin `ignore` (see Spike results). The app strips ANSI/OSC-8 codes from the output, takes the first `https://auth.atlassian.com/` URL, sends it as `url` and opens it with `openExternal` (claude may open it too; harmless). | Process exit 0 and the re-check says ok. Timeout 10 min. |
| `jira/disconnect` | Only when `ownedByApp`: `claude mcp remove --scope user shipline-jira`, clear `accounts.json`. Otherwise refused with 409 `not-owned` (the UI hides the button). | Removed. |

All actions run with the server's PATH, so the tools bin and the login-shell PATH apply.

**Tools bin and node shim.**

- At server start with `desktop: true`, `<SHIPLINE_HOME>/tools/bin` is **appended** to `process.env.PATH`, so a
  system `gh`/`node` wins. Chats inherit this PATH.
- `tools/bin/gh` is a symlink to the app-downloaded gh, created by `gh/install`.
- `tools/bin/node` is written at server start **only when** no `node` is found on PATH. It is an sh script:
  `ELECTRON_RUN_AS_NODE=1 exec "<app binary>" "$@"`. The app binary path comes from the `SHIPLINE_DESKTOP_RUNTIME` env,
  which `main.mjs` sets to `process.execPath`.
  - If a system node appears later, the shim stays but loses on PATH order.

**Git init — `POST /api/projects/git-init { dir, name?, email? }`** (desktop only):

1. Refuses a folder that is already inside a git repo (409 `already-git`) or that doesn't exist.
2. If `git config user.name` / `user.email` are unset and none are given → 409 `git-identity`. Given → set with
   `git config --global`; the UI form says "Saved for all your repos".
3. `git init -b main`, then `git commit --allow-empty -m "Initial commit"`.
4. Then the normal `/api/projects/open` flow continues from the UI.

**Error codes the UI maps (server text unchanged, shared with the CLI):**

- `not-git` gains `details: { dir }`.
- 412 `claude-missing` / `claude-too-old` / `claude-signed-out` already exist (chat start, tickets, projects).

### UI

**App shell (`app.tsx`):**

- Desktop routing gates: `onboarding` (not completed) → `blocked` (claude or git not ok) → normal routes.
- `GET /api/accounts` is refetched on window focus (throttled to 60 s) and after any `accounts` SSE event.

**Onboarding (`pages/onboarding/onboarding-page.tsx`)**, full window, no sidebar:

1. **Welcome:** app name, one line on what Shipline does, Continue.
2. **Get ready:** rows for Claude Code and git (see Accounts list). Continue is enabled when both are ok.
3. **Connect (optional):** rows for GitHub and Jira. Skip / Continue.
4. **Open your first repo:** Open Folder… (native picker) plus the recent list if any. Done goes to the overview.

Completing step 4 or choosing "Do this later" there sets `onboardingCompleted: true` in preferences (server
`preferences.mjs`, new boolean key). It replaces today's `welcome-page.tsx` and the `hasWelcomed()` local flag.

**Blocked screen:** the same "Get ready" step alone, shown when onboarding is done but claude or git is not ok. It titles
itself "Shipline needs Claude Code" / "Shipline needs git", and leaves when the check is ok.

**Accounts list (`components/accounts-list.tsx`)**, shared by onboarding and Settings. One row per tool:

- Icon, name, status line ("Signed in as a@b.com · v2.1.347", "Not installed", "Signed out").
- One primary button for the state: Install / Sign in / Update / Connect. A secondary menu holds Sign out or Disconnect
  where allowed, and Reinstall.
- While a job runs: a spinner and the live `message`, plus a Cancel button.
- For gh login: the device code, big, with Copy and "Open GitHub".
- On failure: the plain reason, Retry, and a "Show details" disclosure with the `log` and a Copy button.

**Settings (`pages/settings/settings-page.tsx`, route `#/settings`):**

- **General:** theme (moved from the sidebar footer in the app), notifications toggle, "Open at login"
  (`app.setLoginItemSettings` through a new bridge call).
- **Accounts & tools:** the accounts list.
- **Shipline rules & config:** today's machine global config and rules editor, moved out of `machine-setup.tsx`'s
  global part. The per-repo machine bits (commands, terminal toggle) stay on the repo's Setup page.
- The sidebar item "Setup" becomes "Settings" in the app. The browser UI is unchanged.
- App menu → Settings… (Cmd+,) sends `desktop:navigate` with `#/settings`.

**Sign-in sheet (`components/claude-sheet.tsx`):**

- Any API call answering 412 `claude-*` in the app opens a sheet with the matching action (Install / Update / Sign in),
  running the same accounts job.
- When it finishes, the sheet closes and the original action can be retried with one click ("Start chat again").

**Git-init dialog (`components/git-init-dialog.tsx`):**

- On `not-git`: "‹folder name› isn't a git repository yet." with the buttons Initialize git here / Choose another folder /
  Cancel.
- If `git-identity` comes back, the dialog shows Name and Email fields and retries.

**Update banner (`components/update-banner.tsx`):** "Shipline X.Y.Z is available", with Download (opens the release's
`.dmg` URL) and Not now (hides it for that version, stored in localStorage).

**Native chrome:**

- `BrowserWindow` gets `titleBarStyle: 'hiddenInset'` and `trafficLightPosition: { x: 16, y: 18 }`.
- In the app, the UI adds the `desktop` class on `<html>`. It gives the sidebar header 52 px of top padding and
  `-webkit-app-region: drag`, and the page header `drag`. Buttons, inputs and links inside are `no-drag`.

**Copy changes in the app** (browser copy unchanged; switched on `isDesktop()`):

| Where | Browser text (kept) | App text |
|---|---|---|
| `overview-page.tsx`, `maintenance-page.tsx` empty state | "Run `shipline init` or `shipline ui` in a repo." | "No projects yet." + Open Folder… button |
| `maintenance-page.tsx` remove note | "Run `shipline ui` in it again to add it back." | "Open the folder again to add it back." |
| `banners.tsx` upgrade / pre-1.0 | `npx …` commands | Hidden for `managedByCli` projects (the CLI owns them) |
| `notices.tsx` chat broke | the terminal command | "This chat stopped unexpectedly." + Start a new chat; the command moves under "Show details" |
| `composer.tsx` slash note | "…use Claude Code in a terminal." | "/name isn't available in Shipline chats." |
| tickets `TRUST_HINT` / `CLAUDE_MISSING` shown in the Jira panel | as is | mapped to the Jira row's Connect action or the Claude sheet |

### Update check (desktop main)

`packages/desktop/src/update-check.mjs`:

- On launch (after 10 s) and every 24 h, fetch `https://api.github.com/repos/siddharth-Spark18/shipline/releases/latest`
  with no auth.
- If the tag (minus `v`) is a newer semver than `app.getVersion()` **and** the release has a `.dmg` asset, send IPC
  `desktop:update-available { version, url }`.
- App menu → "Check for Updates…" runs it now and shows a native message box for "up to date" and for errors.
- Network errors on the timed checks are silent.

### Preload bridge (`window.shiplineDesktop`)

Adds the following to today's `{isDesktop, version, pickFolder, showWindow, onOpenDir}`:

- `onNavigate(cb)` (channel `desktop:navigate`);
- `onUpdateAvailable(cb)` (`desktop:update-available`);
- `openExternal(url)` (`desktop:open-external`; main only allows `https:` URLs);
- `getLoginItem()` / `setLoginItem(on)` (`desktop:login-item`).

## Files to Touch

**CLI package (`packages/cli`)**

- `src/ui/accounts.mjs` — create: status detection, the job runner (one at a time, SSE `accounts`, cancel), the actions
  table above, the tools bin and node shim, `accounts.json`, and the `git-init` route.
- `src/ui/server.mjs` — modify: `desktop` option. When true: register the accounts routes, append the tools bin to PATH,
  and write the node shim when needed. Set `managedByCli` on committed projects.
- `src/ui/machine-routes.mjs` — modify: remove `GET /api/prereqs`.
- `src/ui/projects.mjs` — modify: `not-git` gets `details.dir`; the projects list gets `managedByCli` when `desktop`.
- `src/ui/claude.mjs` — modify: `claudeHealth()` returns `account` (email from `auth status` JSON, else null).
- `src/ui/preferences.mjs` — modify: `onboardingCompleted` boolean key.
- `src/ui/server-record.mjs` — modify: remove the `noFolder` handoff added in 4.0.0.
- `src/machine.mjs` — modify: the wrappers export `SHIPLINE_HOME`; quote every written path for spaces.
- `test/ui/accounts.test.mjs` — create: status parsing (claude JSON, `claude mcp list` lines, gh auth status), each action
  against fake binaries, busy/cancel, the jira owned-vs-reused rules, the gh checksum mismatch → failed, the node shim
  only when node is absent, and the routes absent without `desktop`.
- `test/ui/git-init.test.mjs` — create: init + empty commit, `already-git`, `git-identity` → set → retry.
- `test/machine.test.mjs` — create (owed by the base plan): materialize, the wrappers with `SHIPLINE_HOME` and a
  space in the path, repos.json, machine.json, the terminal toggle plan/apply/remove.
- `test/ui/machine-routes.test.mjs` — create (owed by the base plan): the machine routes, minus prereqs.
- `test/ui/chat.test.mjs` — modify: the buildArgs argv cases for machine mode (owed by the base plan).
- `test/fixtures/fake-claude.mjs` — modify (started through `SHIPLINE_CLAUDE_BIN`): add `auth login`, `update`, and
  `mcp list` / `mcp add` / `mcp login` / `mcp remove`. Each is driven by `FAKE_CLAUDE_*` env vars (success, failure,
  delay, signed-in after login, mcp list lines). Keep everything it does today.
- `test/fixtures/fake-gh.mjs` — modify (started through `SHIPLINE_GH_BIN`): add `--version`, `auth status`, `auth login --web`
  (prints a device code and waits for Enter on stdin), `auth logout` and `api user`, driven by `FAKE_GH_*` env vars. Keep
  everything it does today.
- `test/fixtures/fake-xcode-select.mjs` — create (started through the new `SHIPLINE_XCODE_SELECT_BIN`): `-p` and
  `--install`, driven by `FAKE_XCODE_*` env vars.
- `CHANGELOG.md`, `README.md` — modify: the app section (separate data, accounts, unsigned open step).

**UI package (`packages/ui`)**

- `src/pages/onboarding/onboarding-page.tsx` — create: the 4 steps and the blocked mode.
- `src/pages/settings/settings-page.tsx` — create: General, Accounts & tools, Shipline rules & config.
- `src/components/accounts-list.tsx` — create: the rows, the job state, the device code, the failure details.
- `src/components/claude-sheet.tsx` — create: the 412 sheet with retry.
- `src/components/git-init-dialog.tsx` — create.
- `src/components/update-banner.tsx` — create.
- `src/pages/welcome/welcome-page.tsx` — delete (replaced by onboarding).
- `src/app.tsx` — modify: the onboarding/blocked gates, the routes, the sheet/dialog/banner mounts, the `desktop` html class,
  and `onNavigate`.
- `src/lib/routes.ts` — modify: `settings` and `onboarding` routes; drop `welcome`.
- `src/lib/api.ts`, `src/lib/queries.ts`, `src/lib/types.ts` — modify: the accounts status/actions/cancel, git-init,
  `onboardingCompleted`, `managedByCli`; drop prereqs.
- `src/lib/desktop.ts` — modify: the new bridge members.
- `src/components/app-sidebar.tsx` — modify: Setup → Settings in the app, the theme moved into Settings in the app,
  and the drag-region header.
- `src/pages/setup/machine-setup.tsx` — modify: the global config/rules part moves to Settings; repo bits stay.
- `src/pages/setup/setup-page.tsx`, `src/pages/setup/setup-hub.tsx`, `src/pages/setup/config-form.tsx` — modify: read-only
  with the "Managed by the Shipline CLI" note when `managedByCli`.
- `src/pages/install/install-wizard.tsx` — modify: machine setup only in the app.
- `src/pages/overview/overview-page.tsx`, `src/pages/setup/maintenance-page.tsx`, `src/components/banners.tsx`,
  `src/pages/chat/notices.tsx`, `src/pages/chat/composer.tsx`, `src/pages/chat/chat-page.tsx` — modify: the app copy
  table, hide upgrade for `managedByCli`, and route 412 / `not-git` to the sheet and dialog.
- `src/index.css` — modify: `.desktop` drag regions and the title-bar padding.

**Desktop package (`packages/desktop`)**

- `src/main.mjs` — modify:
  - set `SHIPLINE_HOME` and `SHIPLINE_DESKTOP_RUNTIME`;
  - remove the CLI server attach/handoff/restart and keep own-record cleanup;
  - `hiddenInset` window;
  - App menu Settings… (Cmd+,) and Check for Updates…;
  - the `open-external` and `login-item` IPC handlers;
  - start the update check.
- `src/server-host.mjs` — modify: `startServer({ dir: false, open: false, port, desktop: true })`.
- `src/preload.cjs` — modify: the new bridge members.
- `src/update-check.mjs` — create.
- `scripts/smoke.mjs` — modify:
  - run with `SHIPLINE_DESKTOP_HOME` set to a temp dir and check the data lands there (not `~/.shipline`);
  - check `GET /api/accounts` answers;
  - check a `shipline ui` record in a temp `SHIPLINE_HOME` is ignored.
- `README.md` — modify: data location, coexistence with the CLI, the accounts.
- No change: `packages/desktop/package.json`, `src/login-path.mjs`, `.github/workflows/desktop.yml`.

**Docs**

- `docs/plans/shipline-4-0-0-desktop-app.md` — modify: a pointer to this plan where they differ (data dir, no CLI
  attach, prereqs → accounts), plus the corrections owed:
  - step 5.2 is a guardrail deny, not a plan-approval refusal;
  - the marketplace lives at the machine dir root;
  - `--plugin-dir` is always passed.

## Behavior & Edge Cases

- **Two app instances:** the single-instance lock; the second focuses the first.
- **CLI and app on the same repo at once:** both run chats. Each keeps its own task store (different `SHIPLINE_HOME`).
  Plans in the repo are shared files, as today when two terminals work in one repo. Accepted, not guarded.
- **Job already running:** buttons for other tools are disabled with "Waiting for … to finish"; the server answers 409 `busy`.
- **App quit during a job:** the server's shutdown kills the job's child. On the next launch, status is re-detected
  (no half-state is stored).
- **claude install puts claude where PATH doesn't look:** checked in the code. `packages/desktop/src/login-path.mjs`
  `fallbackPath()` always appends `~/.local/bin` (the native installer's target), and `loginPath()` passes its result
  through it. `main.mjs` sets `process.env.PATH` from it before it forks the server, so the server and its children
  inherit it. `findClaude()` scans PATH on every call (no cache), and the 30 s status cache is cleared when any action
  finishes. So the re-check right after install sees the new binary. If claude is still not found after exit 0 →
  `failed`, "Installed, but Shipline can't find Claude Code. Restart Shipline."
- **Claude login cancelled in the browser / window closed:** `claude auth login` exits non-zero or times out → `failed`
  "Sign-in didn't finish", with Retry.
- **git dialog dismissed:** polling ends at 60 min or on Cancel; the row goes back to Install.
- **Offline:** network failures map to "No internet connection" (DNS/connect errors) and anything else to "Download failed".
  Both offer Retry and Show details.
- **gh checksum mismatch:** delete the download, `failed` "The download was damaged. Try again."
- **Jira already connected via claude.ai:** shown "Connected via claude.ai Atlassian", with no Disconnect. Sign-out lives
  in the user's Claude account.
- **Jira `needs-auth` on the user's own entry:** Connect runs `claude mcp login <their entry>` (it doesn't add another).
- **Signed out mid-session:** a chat start 412 opens the sheet. A running chat that fails on auth shows the chat-broke
  notice, whose primary action becomes Sign in when the server's health says signed-out.
- **Node shim when the user later installs node:** the system node wins by PATH order; the shim is never used.
- **Folder deleted ("Folder not found"):** unchanged (Remove from list).
- **Existing 4.0.0 dev data in `~/.shipline/machine` and `repos.json`:** ignored by the app from now on (4.0.0 is
  unreleased, so there are no users to migrate). The README notes it can be deleted.

## Constraints

- **No Shipline-held credentials.** Claude, gh and Jira sign-ins stay with their own tools; Shipline stores only
  `accounts.json` `{ jiraServerName }`.
- **Downloads are HTTPS only.**
  - The gh zip is verified against the official checksums.
  - The Claude installer comes from `https://claude.ai/install.sh` only.
  - `openExternal` allows `https:` only.
- **The accounts routes exist only with `desktop: true`.** They are behind the existing token/cookie auth, like every
  route.
- **No new runtime dependencies** in the CLI package (it has none). Unzip uses `/usr/bin/ditto -x -k` (macOS only, fine:
  desktop only).
- **The CLI's behaviour for npm users is unchanged** (see Out).

## Verification

**Automated (CLI):** the new and owed tests in Files to Touch; the full `pnpm -r test`.

**UI:** typecheck, build, `format:check`, the existing a11y check, including the onboarding and Settings pages.

**Packaged app:** `pnpm desktop:dist` and the updated `pnpm desktop:smoke`.

**CI:** `desktop.yml` builds the dmg.

**Spike first (the builder does this before the UI work and stops to report if any fails).** Confirm each runs with no
TTY, from a child process with stdin closed or piped:

- `claude auth login`;
- `claude mcp login <name>`;
- `gh auth login --web` (Enter through stdin, code parseable);
- `xcode-select --install`.

Use a scratch macOS user or a logged-out state; never the developer's real sessions.

**Spike results (2026-12-15, Claude Code 2.1.347, gh, macOS 27.2):**

- `claude auth login`: works with no TTY. It prints the `claude.ai/oauth/authorize` URL (OSC-8 hyperlinked: strip the
  escape codes) and waits. `claude auth status` prints JSON; the signed-out sample has no email field, so `account`
  parsing is unconfirmed. Treat a missing email as `account: null`.
- `claude mcp add/list/remove`: work with no TTY. `mcp list` prints a "Checking MCP server health…" line first; lines look
  like `name: url (HTTP) - ! Needs authentication`.
- `claude mcp login`: exits 1 with no TTY ("this isn't an interactive terminal"). It works through
  `/usr/bin/script -q /dev/null …` with stdin `ignore` (a piped stdin fails: script needs a non-socket stdin). It prints
  the `auth.atlassian.com/authorize` URL with a `localhost` callback and waits.
- `gh auth login --web`: works with no TTY and doesn't need Enter. The code and URL are on **stderr**
  (`! First copy your one-time code: XXXX-XXXX`), so read both streams. `gh auth status` exits 0 even when signed out:
  judge by its text, not the exit code.
- `xcode-select --install`: no TTY needed. Only the "already installed" path could be seen (exit 1, "Command line tools
  are already installed"); the dialog path is checked in the fresh-account walkthrough.

**Manual walkthrough on a fresh macOS user account** (no claude, gh or node; Command Line Tools may be present
system-wide, so note it):

1. Install the dmg, right-click → Open. Onboarding Welcome shows.
2. Get ready → Install Claude Code → Sign in (browser) → row shows "Signed in as …". git row ok or Install via Apple's dialog.
3. Connect → GitHub: Install, then Sign in with the device code → "Signed in as <login>". Jira: Connect → browser → "Connected".
4. Open your first repo → pick a non-git folder → Initialize git here (identity form if asked) → the repo opens with the
   machine setup.
5. Start a chat; it runs. `git status` in the repo shows no Shipline files.
6. Sign out of Claude Code (`claude auth logout` from another account's shell is fine for the test), start a chat → the
   sheet → Sign in → Start chat again works.
7. Open a repo with a committed Shipline 3.x setup → "Managed by the Shipline CLI in this repo", no Upgrade, the chat
   runs (hooks run through the node shim: verify no system node).
8. Settings via Cmd+,: theme, Open at login, Accounts, Shipline rules & config editing.
9. Quit and relaunch: no onboarding, straight to the overview.

**Coexistence:** with the npm CLI installed, run `shipline ui` in a repo and open the app on the same repo.

- Both work.
- The app's project list has none of the CLI's projects.
- `~/.shipline` is untouched by the app (check mtimes before/after).
- Neither prompts about the other.

**Error-copy review:** grep the UI for backtick commands, "terminal" and `npx` on desktop code paths. Every hit is either
behind `!isDesktop()` or under a "Show details" disclosure.

## Open Questions

- ~~Non-TTY logins~~: settled by the spike. `claude mcp login` runs through `/usr/bin/script` (user decision
  2026-12-15; no `node-pty`).
- **Atlassian MCP endpoint:** `claude mcp add` accepts `https://mcp.atlassian.com/v2/mcp`, and `mcp login` reaches
  Atlassian's sign-in. A completed sign-in is checked in the walkthrough.
- **The update check covers npm-only releases too.** Tags are shared with npm releases. A tag without a `.dmg` asset is
  skipped, so an npm-only release never prompts app users. Fine as long as every app release attaches the dmg (CI does).
