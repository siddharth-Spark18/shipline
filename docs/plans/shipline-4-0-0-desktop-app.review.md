# Review: Shipline 4.0.0 desktop app plan

Plan: docs/plans/shipline-4-0-0-desktop-app.md
Reviewer: plan-reviewer (fresh context). Saved by the main session because the reviewer returned it inline.

## Verdict

**Ready after must-fixes.** There are 4 must-fixes, all narrow.

## Must-fix

1. **How menus and the tray reach the renderer is undefined.** Cmd+O, the menu-bar "Open Folder…" and Open Recent run
   in the main process. Nothing says how a click there makes the renderer open the repo. `openRecent: list` in the
   bridge is unclear.
   - Fix: define the IPC channels and their payloads.
   - Fix: state whether the main process or the renderer calls `POST /api/projects/open`.
2. **Two different ways to register a machine-mode repo.** Both of these are described as doing the
   `repos.json`/`machine.json` writes:
   - `POST /api/projects/open { mode: 'machine' }`;
   - the install-routes "machine-mode choice path".

   Fix: pick one owner.
3. **The electron-builder layout is underspecified.** The plan does not say:
   - how the pnpm workspace dependency (a symlink, with src, templates and ui-dist) gets bundled;
   - what is `asarUnpack`ed (the utilityProcess entry, templates, the `bin/*.mjs` copies);
   - how `server-host.mjs` resolves the CLI package at runtime.

   Also add a smoke assertion that runs against the packaged .app, not `electron .`.
4. **`startServer({ dir: null })` is not confirmed to work.** `resolveRepo(null)` falls back to `process.cwd()`. Any
   other failure calls `fail()`, which runs `process.exit`. Fix: state the change to `server.mjs`/`repo.mjs` and list it
   under Files to touch.
   - Main-session check: confirmed. A Finder-launched app has cwd `/`, so the server would open an install context for
     `/`.

## Optional

- **Hook-command rendering.** Say that the `command -v node` fallback and `$CLAUDE_PROJECT_DIR` are dropped in machine
  settings. Also say that the `Bash(node .shipline/bin/stage.mjs:*)` allow rule is rewritten.
- **Argv test file.** Name the existing argv test file. The candidates are `test/ui/chat.test.mjs` and
  `test/ui/controls.test.mjs`.
- **Hidden-window notifications.** Set `backgroundThrottling: false` on the BrowserWindow, so notifications keep
  working while the window is hidden.
- **Electron version.** Name the minimum Electron major (one that bundles Node 22 or later).
- **Desktop imports.** State which `@forgeyard/shipline` paths the desktop code imports. The package has no `exports`,
  so deep imports work.

## Files-to-touch check

All the existing paths exist. Possibly missing: the `server.mjs`/`repo.mjs` change for a missing start folder
(must-fix 4).
