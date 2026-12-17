# Plan review: shipline-4-0-0-desktop-production.md

> Written out by the main session from the plan-reviewer's report (the reviewer had no write tool in this run).
> Reviewer's words, lightly formatted. A "Checked" note marks where the main session verified a claim against the code.

**Verdict:** Ready after must-fixes. **Must-fix count:** 3.

## Paraphrase

The plan makes the 4.0.0 Electron Mac app usable by someone with nothing installed:

- **Data:** its own data folder (Electron userData, via SHIPLINE_HOME).
- **Server:** always its own server; it never attaches to, restarts or reads a CLI `shipline ui`.
- **Accounts:** a desktop-only server module, `accounts.mjs`, detects and fixes Claude Code, git, gh, Jira and Node. It
  has a status route, a one-job-at-a-time action route with SSE progress, and cancel.
- **UI:**
  - onboarding;
  - a blocking "Get ready" screen;
  - Settings (Cmd+,);
  - a Claude sign-in sheet;
  - a git-init dialog;
  - an update banner;
  - native chrome;
  - plain-language copy.
- **Committed repos:** shown read-only as "Managed by the Shipline CLI".
- **Updates:** a GitHub Releases check that only offers a download.
- **Tests:** added, including the ones the base plan owed.

The reviewer's paraphrase matched the plan with no ambiguity.

## Must-fix

1. **The PATH claim for claude install (Behavior & Edge Cases).** The plan says the server PATH "already includes
   `~/.local/bin` (`login-path.mjs`)". `login-path.mjs` is in `packages/desktop/src/`. The plan doesn't say it adds
   `~/.local/bin`, or that this happens before `claude/install` is checked. It also doesn't say `claudeHealth()` must
   re-resolve the binary after install rather than use a cached result.
   - *Checked:* `fallbackPath()` always appends `~/.local/bin`. `loginPath()` passes its result through it, and `main.mjs`
     sets `process.env.PATH` before it forks the server. `findClaude()` scans PATH on every call, with no cache.
   - So the behaviour is already right. The fix is wording only: name the facts precisely, and say the 30 s status cache
     is cleared after an action.
2. **The test fixture paths (Files to Touch).** The plan creates `test/fixtures/fake-bin/{claude,gh,xcode-select}`,
   although `test/fixtures/fake-claude.mjs` and `fake-gh.mjs` exist. It says "reuse the existing claude test shim if…",
   which leaves the builder to decide.
   - *Checked:* both fakes are node-shebang executables, started through `SHIPLINE_CLAUDE_BIN` / `SHIPLINE_GH_BIN`.
     `fake-claude.mjs` covers `--version` and `auth status` only.
3. **How the accounts routes and events attach (Files to Touch, `server.mjs`).** The plan doesn't name the registration
   interface, the event channel, or how `/api/projects/git-init` attaches when it lives in `accounts.mjs`.
   - *Checked:* route modules export `routes(app)`, which returns `{ method, path, handler }[]` (`machine-routes.mjs`,
     `preferences.mjs`). Events go through `app.hub.send(type, data)` (`sse.mjs` `createHub`), the one global stream.

## Optional (non-blocking)

- **Output parsing is fragile.** gh's "press Enter", the `XXXX-XXXX` code, xcode-select's "already installed" and the
  `claude mcp list` lines are all parsed from text output. The spike should record sample outputs as test fixtures.
- **The `desktop` option is overloaded.** It switches routes, PATH, `managedByCli` and copy. A note to keep the
  branching in `server.mjs` only would help.
- **`claude/install` runs an unverified remote script** (no checksum exists). State it as an accepted risk.
- **The spike gate.** If a non-TTY login fails, the UI work could be partly wasted. It is already sequenced spike-first.
- **Success criterion 1 vs. the right-click → Open step.** That step happens in Finder, not Terminal. Fine as written.
- **`shipline-jira` name collision.** A user entry with that same name would count as app-owned. Low risk.
- **Build order.** Note an internal order: separation → accounts server → UI.

## Files-to-touch check

- **Paths:** all existing paths to modify are present, and none of the paths to create exist yet.
- **Not listed, needs confirming:**
  - `packages/desktop/src/login-path.mjs`: no change needed (see must-fix 1).
  - Where the repo `.claude/settings.local.json` hook commands are written. *Checked:* `machine.mjs`
    (`LOCAL_SETTINGS`, `addMachineToSettings`), so it is covered.
  - `stream.mjs` `jiraServer()`. *Checked:* it is already exported, so reuse it by import; no modification.
  - `tickets.mjs` `TRUST_HINT` / `CLAUDE_MISSING`: the mapping is UI only, by error code.
  - `packages/desktop/package.json`, `.github/workflows/desktop.yml`: say whether they change.
