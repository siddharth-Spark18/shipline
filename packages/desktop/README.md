# Shipline for macOS

The Shipline UI in a native window, with a machine-wide setup that writes nothing to your repos. It runs the Shipline server
(from `packages/cli`, the app's internal library) in a separate process and shows the UI (`packages/ui`).

## Develop

```bash
pnpm install
pnpm build:ui   # the window loads packages/cli/ui-dist
pnpm desktop:dev
```

`desktop:dev` runs Electron on `src/main.mjs`. Quit the app from its menu (closing the window only hides it).

## Build the .dmg

```bash
pnpm desktop:dist     # UI build, pnpm deploy into build/app, electron-builder (universal, unsigned); output in dist/
pnpm desktop:smoke    # starts the packaged app against a fixture repo and checks it
```

The build is unsigned. To open it the first time: drag Shipline to Applications, then right-click it and choose Open, or run
`xattr -dr com.apple.quarantine /Applications/Shipline.app`.

## How it works

- `src/main.mjs`: single instance, the login shell's PATH (so `claude`, `git` and `gh` are found), the machine setup written
  to `<data folder>/machine` on every launch (`materializeMachineSetup`), the server in a utility process
  (`src/server-host.mjs`, started with `desktop: true`), the window (hidden title bar), the menus and the menu-bar icon.
- `src/preload.cjs`: `window.shiplineDesktop`: pick a folder, show the window, open a folder, navigate (Settings...), open an
  https link, "open at login", and the update notice.
- `src/update-check.mjs`: asks GitHub for the latest release 10 s after launch and daily. A newer version with a .dmg shows a
  banner with a Download button; the menu's Check for Updates... does it now. There is no auto-update (the build is unsigned).
- Closing the window hides it; Quit (Cmd+Q) asks first when chats are running.
- The tray icon in `build/trayTemplate*.png` is a plain placeholder; replace it with the real mark when there is one.

## Data

The app's data lives in `~/Library/Application Support/Shipline` (`SHIPLINE_HOME` for the server and chats it starts;
override it with `SHIPLINE_DESKTOP_HOME` for tests and dev). It does not read or write `~/.shipline`, where the retired npm
CLI kept its data.

A repo with Shipline committed (by "Commit workflow to repo", or by the old CLI) opens like any other: its committed hooks
step aside in the app's chats, and "Update workflow…" on All projects updates the committed files.

## Accounts

Settings > Accounts & tools (and the first-run flow) installs and signs in what Shipline needs, with no terminal: Claude Code
(install, sign in, update), git (Xcode Command Line Tools), GitHub (the `gh` CLI, installed under the app's data folder, device
code sign-in) and Jira (an MCP server added through Claude Code, then `claude mcp login` run under macOS's `script` for a pty).
Tools the app installs go in `<data folder>/tools/bin`, which is appended to the PATH of the server and its chats.
