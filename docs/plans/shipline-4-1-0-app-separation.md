# Shipline 4.1.0: the desktop app stands on its own

**Status:** Approved (2026-12-17)
**Release:** the desktop app 4.1.0 (tag `v4.1.0`). The npm CLI is not released with it.
**Build order:** second of the five 4.1.0 plans, after the review fixes.

## Problem & Goal

The user's direction (2026-12-17): "we want our app to be not dependent on the cli we built before, app is a separate
thing, we will come back to the cli later, so any link between these two should be removed, for now app is the priority."

Today the app and the CLI are linked in three ways that a user can notice:

1. **Repos.** A repo with Shipline committed by the CLI opens in the app as a "committed" repo:
   - its setup is read-only;
   - the "Managed by the Shipline CLI" notes, the toast "This repo has Shipline committed…" and a separate dev-command
     override all apply;
   - Install and Upgrade text appears on some paths.
2. **Text.** Some screens and server messages tell a desktop user to run `npx @forgeyard/shipline …`, `shipline ui` or
   `shipline init`.
3. **Releases.** One `v*` tag publishes npm and builds the dmg, and both carry one version number.

The code stays shared: the app still runs the server from `packages/cli` and the UI from `packages/ui`. The user didn't
pick code separation.

**Goal:**
- In the app, every repo is an app repo with the machine setup, whether or not the CLI committed Shipline into it.
- No screen tells the user about the CLI.
- The app is released on its own tags and versions, and an app release never publishes npm.

**Success:**
- Opening a CLI-installed repo in the app gives the same experience as any other repo.
- A text search of what the app can show finds no `npx`, `shipline ui`, `shipline init`/`upgrade`/`uninstall` and
  no "Shipline CLI".
- Tagging an app release (`vX.Y.Z`) builds and attaches only the dmg; npm is published only from `cli-vX.Y.Z`.

## Scope

**In:** the repo handling, the text, and the release split below (the app on `v*` tags, the CLI on `cli-v*`). That includes:
- the app's update check;
- committed hooks stepping aside in app chats;
- the warning for older committed installs.

**Out:**
- Moving code into app-owned packages.
- Any CLI feature work or an npm release. The CLI keeps working and its tests pass.
- The workflow export itself, in `shipline-4-1-0-workflow-export.md`.
- Windows and Linux.

## Behavior

### 1. Every repo is an app repo (desktop only, `app.desktop`)

- **Opening a folder** (`openFolder`, `packages/cli/src/ui/projects.mjs` ~1365):
  - In the app, a committed `.shipline/config.yml` no longer makes the repo mode `'repo'`. The git root is opened as a
    machine repo (`ensureMachineSetup`, `addMachineRepo`/`touchMachineRepo`, `refreshMachineData`), exactly like a repo
    without Shipline.
  - The 409 `committed-setup` answer and `registerQuietly` are not used in the app.
  - The `install: true` answer is never returned in the app: a git folder always opens as a machine repo, and a non-git
    folder keeps today's git-init flow.
- **Looking projects up:** in the app, `lookup()`, `list()` and `allEntries()` read machine repos first. Registry
  entries whose root is also a machine repo are skipped.
- **One-time migration, at server start in the app:** every repo in the app's own registry (`<app data>/projects.json`,
  only repos the app opened as committed in 4.0.0) is:
  - added to the machine repos (`addMachineRepo`);
  - given its commands, copying the app-local dev override (`dev-command.json`) into the machine repo's `commands.dev`
    when present;
  - removed from the app's registry.

  It runs once; a marker `migrated-4.1.0` is kept in the app's preferences. The CLI's registry
  (`~/.shipline/projects.json`) is never touched.
- **Install routes in the app:** `/api/install/info` and `POST /api/install` answer 404 `not-in-app` when `app.desktop`.
  The install wizard isn't reachable in the app.
- **Removed from the app path:**
  - `managedByCli` (`describe()`) and its UI uses: the setup read-only flag, `ManagedNote`, the hub alert, and Overview's
    hidden "Upgrade available".
  - The app-local dev override: `devCommandOf`'s override branch, `saveTargetOf` → `'app'`, and the `override` field in
    chat-routes.
  - The committed-repo toast in `app.tsx`.
  - `hideVersion` for managed repos.

  The code paths used by the CLI's `shipline ui` stay.

### 2. Committed hooks step aside in app chats

A CLI-installed repo also has hooks in `.claude/settings.json`, which Claude Code loads by itself. Without a change, every
hook would run twice in the app: the committed one and the app's.

- **App marker:** app chats get `SHIPLINE_APP_CHAT=1` in their environment (`chat.mjs`, where `SHIPLINE_UI_CHAT` is set,
  only when `app.desktop`).
- **Template change:** `templates/shipline/bin/run-hook.mjs` exits 0 at once, doing nothing, when
  `SHIPLINE_APP_CHAT === '1'` and `SHIPLINE_MACHINE !== '1'`. The app's own hooks run with `SHIPLINE_MACHINE=1`
  through the machine wrapper, so they still run.
- **Template change:** `templates/shipline/bin/stage.mjs`, when `SHIPLINE_APP_CHAT === '1'` and not in machine mode,
  prints "This chat runs in the Shipline app: use the app's workflow commands from your instructions, not
  .shipline/bin/stage.mjs." and exits 1. Then Claude can't drive the committed copy by mistake.
- **App system prompt:** the machine system prompt (`templates`/`renderSystemPrompt`, `machine.mjs`) gains one paragraph,
  shown only when the repo has a committed `.shipline/config.yml`. It says the repo also has Shipline committed for
  terminal use, and that in this app Claude follows the app's workflow (the `shipline:` plugin skills and agents), not
  the repo's CLAUDE.md Shipline block, `.claude/skills/shipline-*` or `.shipline/bin`.
- **Older committed installs** (`readRepoVersion(root).package` below 4.1.0, or legacy) don't have this check, so their
  hooks still run twice. The chat header shows a warning notice in those repos: "This repo's committed Shipline is older
  and runs alongside the app's workflow." It has the action **Update it**, which opens the workflow export and makes a
  PR that updates the committed files (`shipline-4-1-0-workflow-export.md`). The notice can be dismissed per repo, and
  that is remembered.

### 3. No CLI text in the app

Every string below changes when shown in the app (`isDesktop()` in the UI, `app.desktop` on the server). The CLI's
wording stays as it is.

| Where | Today | In the app |
|---|---|---|
| `ui/src/pages/install/install-wizard.tsx:54` | "Run `npx … uninstall`, then set up again" | Not reachable in the app (install is off) |
| `ui/src/components/banners.tsx:31,35,67,228` | upgrade / uninstall / `npx …@X ui` | Never shown in the app (machine repos have no version banner) |
| `ui/src/pages/setup/maintenance-page.tsx:61` | "Started by CLI" fact row | Row hidden in the app |
| `ui/src/pages/setup/agents-skills.tsx:126` | "Installed into .claude/agents … after an upgrade" | Committed-only text; not reachable in the app |
| `ui/src/pages/chat/chat-page.tsx:228` | "Chats you start in a terminal or an IDE aren't listed here." | Unchanged (neutral) |
| `cli/src/ui/repo.mjs:155,205`, `cli/src/interface.mjs:56` | repo-newer / pre-1.0 `npx …` | Not reachable in the app (repo mode isn't used) |
| `cli/src/ui/setup.mjs:415` | "`npx … upgrade`" | Not reachable in the app |
| `cli/src/ui/claude.mjs:95` | "Run `claude` in a terminal and complete its login" | In the app: "Sign in to Claude in Settings > Accounts & tools." |
| `templates/shipline/bin/run-hook.mjs:26` | "Run `npx … upgrade`." (unknown hook) | Machine rendering rewrites it like line 19: "Update the Shipline app." |

The builder searches the UI and server for `npx`, `shipline ui|init|upgrade|uninstall`, `@forgeyard` and "Shipline CLI".
Any further hit that the app can show is changed the same way and listed in the PR.

### 4. Separate app releases

- **Versions:** `packages/desktop/package.json` holds the app's version, starting at 4.1.0. `packages/cli/package.json`
  holds the CLI's.
  - The CLI is bumped to 4.1.0 too, in the repo only, because templates change (`run-hook.mjs`, `stage.mjs`, `lib.mjs`)
    and `known-hashes.json` records template hashes under the CLI package version.
  - The CLI's npm release (`v4.1.0`) is not tagged now.
- **Tags (decided 2026-12-17):** the app keeps the plain tags `vX.Y.Z`, so 4.0.0 users get the update notice. npm
  releases move to `cli-vX.Y.Z`.
  - `.github/workflows/desktop.yml` triggers on `v*.*.*` only. Its first step fails unless the tag equals `v` +
    `packages/desktop/package.json` version. It creates the Release "Shipline X.Y.Z" and attaches the dmg.
  - `.github/workflows/publish.yml` triggers on `cli-v*.*.*` only. Its tag check becomes `cli-v` + the CLI package
    version. No other change: the main-branch, CI and changelog checks stay.
- **Update check** (`packages/desktop/src/update-check.mjs`):
  - It lists releases (`/releases?per_page=30`) instead of `/releases/latest`, because a CLI release could be the latest
    one.
  - It keeps tags matching `^v(\d+)\.(\d+)\.(\d+)$` that have a `.dmg` asset, and offers the highest one newer than the
    running app. `cli-v` tags never match.
- **Release notes:** the app gets `packages/desktop/CHANGELOG.md`, starting with 4.1.0. The CLI changelog doesn't get app
  entries any more.
- **The app's own version** shows in Settings > General ("Shipline 4.1.0"). The machine setup's stamped version
  (`<machine>/version`, the plugin version) stays the CLI package version, the template version, and isn't shown.

## Files to Touch

- `packages/cli/src/ui/projects.mjs`: modify. `openFolder` in the app, lookup/list order, migration call, and
  `managedByCli` removed from the app path.
- `packages/cli/src/ui/app-migration.mjs`: create. The one-time registry → machine repos migration, with the override
  copy.
- `packages/cli/src/ui/install-routes.mjs`: modify. 404 `not-in-app` in the app.
- `packages/cli/src/ui/dev-server.mjs`: modify. The app override branch is removed from the app path.
- `packages/cli/src/ui/chat-routes.mjs`: modify. The `override` field is removed.
- `packages/cli/src/ui/chat.mjs`: modify. `SHIPLINE_APP_CHAT=1` in app chats.
- `packages/cli/src/ui/claude.mjs`: modify. The login message in the app.
- `packages/cli/src/ui/preferences.mjs`: modify. The migration marker, and the dismissed-notice repos.
- `packages/cli/src/machine.mjs`: modify.
  - The system-prompt paragraph for committed repos.
  - The run-hook line-26 rewrite.
  - Flag the older-install notice. A repo field `committedOlder` is returned by the project describe.
- `packages/cli/templates/shipline/bin/run-hook.mjs`: modify. Step aside on the app marker.
- `packages/cli/templates/shipline/bin/stage.mjs`: modify. Refuse in app chats outside machine mode.
- `packages/cli/package.json`: modify. Version 4.1.0.
- `packages/cli/src/known-hashes.json`: modify (generated).
- `packages/cli/test/publish.test.mjs`: modify. The 4.1.0 changed-template list.
- `packages/ui/src/app.tsx`: modify. Remove the toast and `managed`.
- `packages/ui/src/pages/setup/setup-page.tsx`, `setup-hub.tsx`: modify. No `managedByCli` in the app.
- `packages/ui/src/pages/overview/overview-page.tsx`: modify. Same.
- `packages/ui/src/pages/setup/maintenance-page.tsx`: modify. The "Started by CLI" row hidden in the app.
- `packages/ui/src/pages/chat/notices.tsx` or `chat-top-bar.tsx`: modify. The older-install notice with Update it.
- `packages/ui/src/lib/types.ts`: modify. `committedOlder`, and `managedByCli` marked CLI-only.
- `packages/ui/src/pages/settings/settings-page.tsx`: modify. The app version in General.
- `packages/desktop/package.json`: modify. Version 4.1.0.
- `packages/desktop/CHANGELOG.md`: create.
- `packages/desktop/src/update-check.mjs`: modify. List releases and ignore `cli-v` tags.
- `.github/workflows/desktop.yml`: modify. The `v*` trigger checked against the desktop version.
- `.github/workflows/publish.yml`: modify. The `cli-v*` trigger and tag check.
- `packages/cli/test/publish.test.mjs`: modify. The workflow assertions for the `cli-v*` trigger and tag check.
- `CONTRIBUTING.md`: modify. The release steps (app: `vX.Y.Z`; CLI: `cli-vX.Y.Z`).
- `packages/cli/test/ui/app-separation.test.mjs`: create.
  - A committed repo opens as machine in desktop mode and stays `'repo'` in CLI mode.
  - The migration moves the registry entries with their dev override.
  - Install routes give 404 in the app.
  - `committedOlder` for a pre-4.1.0 VERSION.
- `packages/cli/test/run-hook.test.mjs`: modify. Steps aside with `SHIPLINE_APP_CHAT=1`, and runs with
  `SHIPLINE_MACHINE=1` too.
- `packages/cli/test/stage*.test.mjs` (the stage tests): modify. The app-chat refusal.
- `packages/desktop/scripts/smoke.mjs`: modify. Open a fixture repo with a committed `.shipline/` and check it opens as
  an app repo with no "Managed" note.

## Edge cases

- **The same repo was registered by the CLI** (`~/.shipline`): not affected. The app has its own data folder.
- **A committed repo with a terminal toggle on:** unchanged. The toggle writes `.claude/settings.local.json`, and the
  committed hooks still step aside in app chats.
- **The migration finds a root that no longer exists:** that entry is dropped from the registry and not added.
- **The update check after the split:** a 4.0.0 app looks at `/releases/latest`. A later `cli-v*` release would be the
  latest and hide an app update from 4.0.0 users until they are on 4.1.0, which lists all releases. The CLI is on hold,
  so this doesn't come up for now.

## Constraints

- The CLI's behaviour (`shipline ui`, `init`, `upgrade`) is unchanged, and its tests pass.
- No new dependencies.

## Verification

- **Automated:** the new and changed tests, `pnpm test:cli`, the UI `tsc`, `pnpm format:check`, and the desktop smoke
  test.
- **Manual (the user):**
  - Open a CLI-installed repo in the app. It behaves like any app repo, and a chat's hooks run once (the Live review
    timeline shows one set).
  - An older install shows the notice.
  - Search the app's screens for CLI text.

## Open Questions

None open. Decided 2026-12-17:
- The app keeps `v*` tags and the CLI moves to `cli-v*`.
- The CLI's version goes to 4.1.0 in the repo, unreleased; npm stays at 4.0.0.
