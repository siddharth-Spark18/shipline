# Setup: installing and configuring Shipline in a repo

As of 3.1.0, installing Shipline involves no choices. `init` (terminal) and the browser install screen (`shipline ui` in a
folder without Shipline) share `packages/cli/src/install.mjs`. Both detect the commands and whether the repo has a UI,
then write the defaults all-or-nothing. After install, the Setup area of the UI is a hub of cards: Commands, Guardrails,
Agents & skills, Phone access and Maintenance, plus an Appearance card for the palette. It edits `.shipline/config.yml`
and the installed agents through a preview-then-save flow. The large browser wizard and stepper from 1.x and 2.x were
removed in 3.0.0, when workflows were replaced by one standard path.
4.0.0 (desktop app, machine setup, the install screen's committed-vs-machine choice, a Settings screen) changes this
area. Those plans stay in `docs/plans/` until 4.0.0 ships.

User-facing reference: [`docs/configuration.md`](../configuration.md) (config keys) and
[`docs/install.md`](../install.md) (install, upgrade, uninstall). This file covers only the decisions and history.

## Timeline

- 0.12.0 (pre-public, commit `ebcbb78`; first published in 1.0.0, 2026-11-06): browser setup wizard. Shared
  `install.mjs`, `detect-ui.mjs`, an install mode for `shipline ui`, writing only the chosen files, and Setup → Add shipped
  workflow. Source: `shipline-setup-wizard.md`
- 1.1.0 (2026-11-09): `init` opens the wizard by default, plus `init --terminal`. Also a terminal review with a
  `Install these files? (Y/n)` question, guardrails on/off and the branch pattern at setup, the `nextSteps` checklist and
  "You're set up" screen, a Guardrails topic in `/shipline-setup`, and the npm README. Source: `shipline-setup-polish.md`
- 1.3.0 (2026-11-13): the wizard's path choice (Set up with Claude / Set up here), the 7-step stepper, the Review issue
  list grouped by step, `setup: done` written by the stepper, and Mark setup as done. Source:
  `shipline-setup-stepper.md`
- 2.0.0 (2026-11-16): the install wizard runs inside the single machine-wide server; a folder is listed as "Not set up"
  until Install. This came from the one-server plan, not from these plans.
- 2.1.0 (2026-11-17): Setup becomes a task hub with focused pages and hash addresses, a 5-step stage page (also reused by
  the install stepper), and selectable palettes (Classic, Graphite, Ink, Sage, Mocha; Mocha is the default). Source:
  `shipline-setup-redesign-and-palettes.md`
- 2.3.0 (planned, never released): Setup edit safety. It was not built, and 3.0.0 overtook it. Source:
  `shipline-2-3-0-setup-safety.md`
- 3.0.0 (2026-11-30): `init` asks nothing; `--terminal` and the browser wizard are removed; `--yes` is accepted and
  ignored. The install screen is one summary with an Install button. Setup loses Workflows, the stage and workflow editors,
  drafts, the CI page, the per-stage rules editor and the tracker notice. The `setup` key is dropped from `config.yml`, so
  Mark setup as done goes too. These were standard-path plans, not plans in this file.
- 3.1.0 (2026-12-11): Setup → Maintenance (machine-wide worktrees, projects, and "This machine" versions) replaces the
  Health and Diagnostics pages. This came from the 3.1.0 plans.

## How it works now

- **`packages/cli/src/install.mjs`** is the one install module. It exports:
  - `installState(root)`: `installed` / `partial` / `clean`, with `found`;
  - `installInfo(root)`;
  - `planInstall(root, info)`, which reads and never writes;
  - `applyInstall(root, plan, { base })`;
  - `baseHashes(root)`;
  - `nextSteps()`.
  `init.mjs` and `ui/install-routes.mjs` are thin wrappers around it.
- **What an install writes:** every template file, `config.yml` with the detected `commands` (`test`, `lint`, `build`,
  `dev`), the merged `.claude/settings.json`, a marked block appended to `CLAUDE.md`, and `.shipline/bin/VERSION` last.
- **Agents left out:** `wireframe-proposer` (`UI_AGENT`) is installed only when `detectUi(root).ui` is true. A shipped
  agent whose name the repo already uses is not installed, so the team's own file is kept. Every shipped agent that isn't
  installed is listed in `VERSION.excluded`, so `upgrade` doesn't add it.
- **`packages/cli/src/detect-ui.mjs`** reads files only and runs nothing. It returns true when:
  - `package.json` has a known framework dependency, or
  - a UI file extension is found within 4 folder levels, skipping dependency, build and cache folders, and scanning at
    most 5 000 entries.
  The extension and skip lists have grown beyond the plan (server templates, iOS views, many build-output folders).
- **`applyInstall`:**
  1. Re-checks against `base`: 409 `installed`, `changed` (a merge target's sha256 differs) or `collision`.
  2. Creates the store, and fails before writing anything if it can't (`store`).
  3. Writes files with `wx`, then the two merges, then VERSION.
  4. On any failure, removes created files and restores the merge targets (`write-failed`).
- **`init`** (`src/init.mjs`, `runInit({ target, dryRun })`):
  - refuses when the state isn't `clean`;
  - notes when the folder is inside another git repo;
  - preflights collisions and a settings merge error;
  - `--dry-run` prints the file list;
  - prints the `nextSteps()` text when it's done.
- **Browser install:**
  - The server keeps an "install context" for a project that isn't set up (`app.install.root`, `app.install.isGit`).
  - Routes, in `install-routes.mjs`:
    - `GET /api/install/info`: detected commands, agents, file list, collisions, and `base` hashes;
    - `POST /api/install` with `{ base }`.
  - Every other repo route answers 409 `not-installed`.
  - After install, `installedRoutes()` answers 409 `installed` to a stale tab.
  - UI: `packages/ui/src/pages/install/install-wizard.tsx` (despite its name, one summary screen).
- **Setup after install:**
  - The API is `packages/cli/src/ui/setup.mjs`:
    - `GET /api/setup`;
    - `POST /api/setup/preview`;
    - `POST /api/setup/save`, hash-checked: 409 when the file changed on disk;
    - `POST /api/setup/agents`.
  - Only `config` is a saveable kind (`KINDS = ['config']`). Saves re-emit through `emitConfig` (`yaml-emit.mjs`) with
    `configLayout()` and are validated by `validateConfig` (`setup-schema.mjs`).
- **Setup UI** (`packages/ui/src/pages/setup/`):
  - `setup-page.tsx` is the shell: the query, the edit copy of the config, the live preview 300 ms after an edit, and
    the save dialog.
  - `setup-hub.tsx` holds the cards and the "Tailor with Claude" call to action, which starts a chat with
    `/shipline-setup`.
  - Focused pages: `guardrails-section.tsx`, `agents-skills.tsx`, `phone-access.tsx`, `config-form.tsx` (Commands),
    `maintenance-page.tsx`.
  - `config-edits.ts` has the dirty check and the save entries.
  - `save-dialog.tsx` shows the diff, errors and removed comments.
- **Setup addresses** (`lib/routes.ts`): `#/setup/<repoId>`, plus `/guardrails`, `/agents`, `/phone`, `/config` and
  `/maintenance`. Any other sub-path, including the removed workflow, stage and CI pages, opens the hub.
- **Palettes:**
  - Server side, `packages/cli/src/ui/preferences.mjs` keeps `$SHIPLINE_HOME/ui-preferences.json`
    (`{ version: 1, palette, editor }`). The ids are `classic`, `graphite`, `ink`, `sage` and `mocha`, with `mocha` as
    the default, and an unknown id reads as the default.
  - The routes are `GET`/`POST /api/preferences`, plus the server-wide SSE event `preferences`.
  - UI side, `lib/palette.ts` (`applyPalette`, `usePalette`, `useSetPalette`) and `appearance-card.tsx`. An inline
    script in `index.html` paints from the localStorage `shipline.palette` cache before the app loads.
- **`/shipline-setup`** (`templates/claude/skills/shipline-setup/SKILL.md`) is the Claude-led alternative to editing by
  hand. It covers `rules.md`, the commands, skills, branch naming and guardrails.

## Key decisions

### Nothing is written until the developer confirms (0.12.0)
Opening the install screen, reading info, and closing the tab write nothing, not even to `~/.shipline` or the UI log.
The store is created only inside `applyInstall`. The same rule carried into Setup, where every change goes through a
preview before it is written.

### One install module for terminal and browser (0.12.0)
The planning and writing logic lives in `install.mjs` so that `init` and the UI produce byte-identical files. The plan
required identical output for the same answers across the wizard, interactive `init` and `--yes`. With no choices left
(3.0.0), that reduces to: both paths call `installInfo` → `planInstall` → `applyInstall`.

### Install only what the repo needs (0.12.0, narrowed in 3.0.0)
The original request: "the files should be only added after the setup so that only the required files are added". From
3.0.0 the only trimming left is `wireframe-proposer` without a detected UI, plus agents whose names the repo already
uses. Both are recorded in `VERSION.excluded` so `upgrade` respects them. UI detection is a heuristic. The developer
used to confirm it in the wizard; now it is trusted, and the agent can be added later in Setup → Agents & skills.

### Re-check the repo just before writing (0.12.0)
The browser shows a summary, and time passes before Install. `POST /api/install` therefore carries the sha256 of
`.claude/settings.json` and `CLAUDE.md` as they were at Review. If they changed, the server answers 409 `changed`. If a
path to create now exists, it answers 409 `collision`. If another tab or `init` installed first, it answers 409
`installed`. Nothing is written in any of these cases.

### All-or-nothing writes, VERSION last (0.12.0)
Files are created with `wx`. If any write fails, created files are removed and the merge targets restored. VERSION is the
last write, so a half install never looks installed.

### A partly installed repo is refused, not repaired (0.12.0)
`partial` means there is no `config.yml`, but the `CLAUDE.md` block or Shipline's hooks are present. The wizard and
`init` don't install over it. They point to `uninstall`, then setup again.

### The install screen keeps the server's security model (0.12.0)
Install mode uses the same 127.0.0.1 binding, token-to-cookie exchange and Host/Origin checks as the normal UI. Every other
API route answers 409 `not-installed`.

### Every setup path covers the same settings and ends in a next step (1.1.0)
The goal was that setup "ends with a review and then a numbered next-steps checklist" on every path. 3.0.0 kept
`nextSteps()` as the one shared text for the terminal and the UI, but cut it to one paragraph: commit, open Claude Code
and trust the folder, ask for a change, and tailor the rules with `/shipline-setup`.

### The default-rules banner must clear however setup was done (1.3.0)
Bug found by the user: only `/shipline-setup` wrote `setup: done`, so an in-app setup kept the banner. The fix wrote
`setup: done` from the stepper and added Mark setup as done. In 3.0.0 the `setup` key and the session-start nudge were
removed, so the banner is gone. The lesson still applies: any "not set up yet" signal needs a way to clear it from every
setup path.

### Server is the validation authority; the client mirrors only what editors need (1.3.0)
Install and Setup saves are validated on the server (`validateConfig`). Problems come back as 400 `invalid` with
`[{ file, path, message }]` issues. The client maps each issue to the step or page that fixes it. Client-side checks
(for example `plansDirError` and `jiraProjectError` in `config-edits.ts`) only repeat the server's rule for inline
feedback.

### Setup is a hub of focused pages with real addresses (2.1.0)
Users said the one long Setup page was "too long and cluttered" and "hard to find things in". The hub shows each area's
state at a glance. Each area has its own hash address, so back, forward and reload keep the place. Existing addresses
(`#/setup/<id>`) must keep working, and unknown sub-paths fall back to the hub. That fallback is what made removing pages
in 3.0.0 painless.

### Palettes are presets, chosen per machine, live everywhere (2.1.0)
Users can pick a palette, but they can't define colours. The choice is stored server-wide in
`$SHIPLINE_HOME/ui-preferences.json`, written atomically with mode 0600, and pushed to every open window and paired
phone by SSE. Light, dark or system stays per browser (next-themes).
- **Rejected:** a custom colour editor and per-repo colours.
- **The first set was replaced:** Ultramarine, Ember and Harbor, with a coloured sidebar, were swapped after trying them
  for quieter near-neutral palettes with a light sidebar. Mocha is the default.
- **Constraint:** every palette must reach WCAG 4.5:1 for text, sidebar, button and status colours in light and in dark.
  Failing tokens are overridden only in that palette's block. Classic is today's look exactly, including two known
  sub-4.5 cells that were kept on purpose.

### Unsaved Setup edits survive moving between Setup pages, not leaving Setup (2.1.0)
The edit state lives in `setup-page.tsx`, so moving between cards keeps edits. Leaving Setup or reloading drops them.
The 2.3.0 safety plan was written to fix this; it was never built (see Ideas).

## Superseded or removed

- **Choice-driven install wizard** (0.12.0 to 2.x). It had steps for workflows, the UI question, agents with clash
  handling (keep / ours / skip) and stage replacements, skills, commands, tracker and CI, a Review step with per-file
  diffs, and `POST /api/install/preview`. All of it was removed in 3.0.0: "`init` asks nothing". Preview was folded into
  `GET /api/install/info`.
- **The selection object** (`workflows`, `ui`, `agents`, `clashes`, `stageAgents`, `skills`, `commands`, `tracker`,
  `ci`, later `guardrails`, `branchPattern`, `workflowModels`, `rules`, `guardrailConfig` and `setupDone`), with
  `defaultSelection` and `checkSelection`. Removed in 3.0.0.
- **Trimming `ui_only` stages from workflow text** (line-based stage-block removal) and `applyStageAgents`. Removed in
  3.0.0 with workflows.
- **"Terminal or browser?" question** (0.12.0). It was replaced in 1.1.0 by the browser opening by default with
  `init --terminal`, and both were removed in 3.0.0. The `@inquirer/prompts` dependency went with them.
- **Terminal review and `Install these files? (Y/n)`** (1.1.0). Removed in 3.0.0. `--dry-run` remains the way to preview.
- **Guardrails on/off switch and branch pattern at install** (1.1.0), and the per-rail Guardrails step (1.3.0). Removed
  in 3.0.0. Guardrails are edited after install in Setup → Guardrails or with `/shipline-setup`.
- **Path choice and the 7-step stepper** (1.3.0), which reused `StageList`, `StageEditor` and `GuardrailsSection`.
  Removed in 3.0.0.
- **`setup: done` and Mark setup as done** (1.3.0). The key was dropped in 3.0.0; `upgrade` removes it from
  `config.yml`.
- **Setup → Add shipped workflow** (0.12.0, `POST /api/setup/add-workflow`). Removed in 3.0.0 with workflows.
- **Workflows area, workflow page, 5-step stage page, drafts, CI check page** (2.1.0). Removed in 3.0.0. The hub now has
  Commands, Guardrails, Agents & skills, Phone access and Maintenance, plus Appearance.
- **In-process switch from install mode to normal mode** (`startRepoMode` on the same port and cookie, 0.12.0). Replaced
  in 2.0.0 by one machine-wide server with a per-project install context.
- **Plan vs code:** the wizard plan said the UI needs Node 20+. The CLI and UI need Node 22+ since 1.2.0, and the dead
  "Node below 20" branch was removed in 2.2.0. The code wins.

## Known limits and open questions

- **`init --yes` is a silent no-op flag.** It was kept for scripts. Since 3.0.0 `init` never asks, so `--yes` changes
  nothing.
- **UI detection is trusted without confirmation.** A repo detected wrongly as having no UI won't get
  `wireframe-proposer` until someone adds it in Setup.
- **Unsaved Setup edits are still fragile** (3.1.0 code):
  - `setup-page.tsx` resets the edit copy whenever the setup query reloads.
  - The query uses `staleTime: Infinity`, and no SSE event refreshes it, so after Claude or the CLI edits `config.yml`,
    Setup shows old values until the next save fails with 409.
  - There is no `beforeunload` guard.
  - The scope is smaller than in 2.x (only `config.yml`), but the 2.3.0 findings still apply.
- **`FileNotes` in `save-dialog.tsx` shows only errors and removed comments.** Server `warnings` and `notes` are still
  not shown.
- **Revoke in Phone access has no confirmation**, and it can revoke the device in use.
- **The health dot still turns every project red when Claude is missing or signed out** (`dotOf` in `projects.mjs`).
  The 2.3.0 plan's machine-level alert was not built.
- **No automated UI tests for Setup or install screens.** This was accepted in 1.3.0 and 2.1.0. Server-side behaviour is
  covered by `test/ui/setup.test.mjs`, `test/ui/install.test.mjs` and `test/ui/preferences.test.mjs`.
- **The detection scan order is unspecified.** When the 5 000-entry cap is hit, the result depends on traversal order.

## Ideas, not built

### Setup edit safety (from `shipline-2-3-0-setup-safety.md`, planned as 2.3.0)
**Problem:** Setup can lose unsaved edits silently (on refetch, navigation or reload), shows stale values after on-disk
changes, hides server warnings, and has some misleading wording. The plan's decisions that still fit the 3.x Setup:

- **Edit store:** `packages/ui/src/lib/setup-edits.ts`, using `useSyncExternalStore` (no dependency). Keyed by repo id,
  then by Setup file id (`config`, `agent:<name>`). Each entry holds `{ base_hash, model }`.
- **localStorage mirror:** `shipline.setupEdits.<repoId>`, written 500 ms after the last edit and flushed on `pagehide`.
  On load, edits whose `base_hash` still matches disk are restored.
- **`beforeunload` prompt:** only when localStorage is unavailable, to avoid noise.
- **`setup` SSE event `{ repoId, paths }`:** the server hashes the Setup-managed files on every watcher change and every
  2 s poll tick, and emits the event when a hash changes. The Setup GET response carries the same `hash` per file.
- **Per-file merge on refetch:**
  - unedited files take the disk version;
  - edited files whose disk hash is unchanged are kept;
  - edited files that also changed on disk show "Changed on disk" with Keep mine (rebase `base_hash`, write nothing,
    and the next preview warns that it overwrites disk changes), Take theirs, or View diff;
  - files deleted on disk show Restore mine / Drop.
  Saving is blocked until every conflict is resolved.
- **Discard:** confirmed when edits span 2 or more files.
- **Save dialog:** `FileNotes` renders errors (red), warnings (amber) and notes (muted).
- **`customised` flag on agents:** true when the file's sha256 matches neither the `VERSION.files` hash nor any
  `known-hashes.json` hash for that path. Removing a customised agent requires a confirm.
- **Revoke:** a confirm dialog, with a destructive warning when revoking the current device.
- **Machine-level Claude state:**
  - `machine.claude` reported at the top level;
  - project dots no longer consider Claude;
  - one app banner when Claude is missing or signed out;
  - `warnings: null` (shown as "—", grey dot) for repos that aren't loaded yet.

Parts that no longer apply after 3.0.0 and 3.1.0:
- the mark-done line patch (no `setup` key);
- the blocks and guide wording;
- `fail_first` and the workflow-delete references;
- `stale_checks`;
- "Also used by" for rules;
- the `#/settings` page (3.1.0 put machine-wide items in Setup → Maintenance; 4.0.0 work adds its own Settings screen).

**Constraints the plan set:** no new UI dependencies; edits are never auto-saved; every write still goes through the
preview and hash-checked save; a 390 px phone layout for every changed screen.

### Per-rail guardrails and more settings at install (from `shipline-setup-polish.md`, out of scope for 1.1.0)
These were explicitly left out: prerequisite checks at setup (`claude`, `gh` and its auth, the Atlassian MCP, a git
remote), and an "edit a section" loop in the terminal review. Prerequisite checks later appeared in the 4.0.0 desktop
app's Accounts & tools. For the CLI they remain unbuilt.

### Better command detection (from `shipline-setup-stepper.md`, deferred to its own plan)
Monorepos, Python without pytest, polyglot ordering and more stacks. 1.3.0 "better coverage of stacks beyond Node"
covered part of this through a separate plan. Monorepo-aware detection still isn't there: `init` in a subfolder only
notes the enclosing repo and takes the package manager from the root lockfile (2.2.0).

## Sources

- `shipline-setup-wizard.md` (+ `.review.md`): shipped in 0.12.0 (pre-public), first published in 1.0.0 (2026-11-06).
  The choice-driven parts and Add shipped workflow were superseded in 3.0.0. The shared `install.mjs`, `detect-ui.mjs`,
  install state, base re-check and rollback remain.
- `shipline-setup-polish.md` (+ `.review.md`): shipped in 1.1.0 (2026-11-09). Wizard-by-default, `--terminal`, the
  terminal review and the install-time guardrails and branch pattern were superseded in 3.0.0. The npm README,
  `nextSteps()` (shortened) and the `/shipline-setup` Guardrails topic remain.
- `shipline-setup-stepper.md` (+ `.review.md`): shipped in 1.3.0 (2026-11-13). Superseded in 3.0.0: the path choice,
  stepper, `setup: done` and Mark setup as done were all removed.
- `shipline-setup-redesign-and-palettes.md`: shipped in 2.1.0 (2026-11-17), with Revision 1's palettes. The hub,
  addresses and palettes remain. The workflow and stage pages were superseded in 3.0.0.
- `shipline-2-3-0-setup-safety.md` (+ `.review.md`): not built. 2.3.0 was never released, and 3.0.0 removed most of
  its targets. The rest is kept under Ideas.
