# Review: shipline-4-0-0-ui-fixes-d

## 1. Verdict

Ready after must-fixes (3).

## 2. Paraphrase

**What the plan proposes.** When Claude, in a chat started from the UI or app, runs a Bash command that starts the dev server, Shipline should take over. A PreToolUse guard denies Claude's own copy. Meanwhile the server (via `autoDev` in the chat stream handler) starts the repo's dev command in the Preview tab, or adopts an already-running server whose process folder is inside the checkout (found with `lsof`). The guard polls `dev-servers.json` for up to 45 s and tells Claude the Preview URL in its deny message. The side panel opens on Preview. If no dev command is configured, a card asks the user for one and optionally saves it (machine.json, a new app-local override file, or config.yml). Repos with older committed hooks have no guard, so the server adopts the server Claude started after the tool_result arrives.

**How the existing system works, per the plan.** Preview runs `commands.dev` only when the user presses Start, one server per chat. It records the server in `<store>/ui/dev-servers.json`, which `devServerFor()` in the template `lib.mjs` reads. The Verify step uses that to print "Dev app running at <url>". The guard (`guard.mjs`) is a PreToolUse hook with an existing deny output. `chat.mjs` already sees and annotates tool_use events. `setMachineCommands` already exists. Template files are tracked in `known-hashes.json` and `publish.test.mjs`.

## 3. Must-fix

1. **Adopted entry needs a pid, and the plan doesn't say which.** (Server section, step 3; guard poll.) `devServerFor()` in `lib.mjs` (line 595) ignores any entry without a positive integer `pid` that passes `process.kill(pid, 0)`. The plan writes an `adopted: true` entry but never says what `pid` holds. If the builder omits it, or uses Shipline's own pid, the guard either never sees the entry or keeps it alive when the real server is gone. Fix: state that the adopted entry's `pid` is the listening pid from `lsof`, and that `devServerFor` stays unchanged.

2. **Guard poll vs. the hook timeout.** (Guard section, 45 s poll.) The plan doesn't say what hook timeout is configured for PreToolUse. I found no explicit `timeout` in the CLI sources I grepped, so Claude's default would apply. The guard is also currently a one-shot hook, and nothing says how it will wait 500 ms between checks (sync sleep or async). If the timeout is shorter than 45 s the hook is killed and the Bash command may run, which defeats the feature. Fix: name the hook timeout (and where it is set, if anywhere) and confirm it exceeds 45 s. State how the guard sleeps between polls. Also decide what an old settings file (the older hook config in committed repos) implies.

3. **"Desktop only" override and "hooks older than 4.0.0" have no defined detection.** (Dev command section, step 1; Server step 5.) Nothing says how the server knows it is running in the desktop app rather than `shipline ui` to decide whether to read `dev-command.json`. Nothing says how it reads the committed hook version (`.shipline/bin/VERSION` "package") or what happens if that file is missing or unparseable. Fix: name the existing flag or function that identifies the app, and the version-read function, plus the fallback when missing (treat as old, or as current).

## 4. Optional (non-blocking)

- `isDevCommand` "match ignoring `--port N` / `PORT=N` additions" is under-specified (strip tokens and compare? prefix match?). A short rule, plus 2 or 3 example strings, would stop divergent behaviour. The `cd <dir> &&` trimming, compound commands (`a && npm run dev`, pipes, `npm run dev &`), and a `cd` that uses `..` or `~` are not covered either.
- Stale entry handling: a `dev-servers.json` entry left by another chat in the same checkout makes the guard deny with a URL that chat owns. This is probably intended (see edge case 2) but is worth one line.
- The guard denies when "no entry after 45 s", even if the user has since confirmed the command card. This is stated, but the user-visible effect (Claude gets told nothing new until it asks again) is worth confirming as intended.
- The `dev-command-needed` card has no stated behaviour when the chat ends or the turn is cancelled before the user answers. The `toolUseId` is in the payload but never used.
- `POST /api/chats/:id/dev/command` has no stated error responses (empty command, `save` fails, repo kind unknown). `save` for a committed repo in the browser UI says "through the normal Setup config save", but the route is what receives the request. Say whether the route calls that save or the UI does.
- The Open Question on stream/hook ordering is the main risk. It is acknowledged and has a fallback, but if the tool_use arrives only after the hook decides, the first attempt always fails for Claude. Consider calling this the first thing to verify.
- The `lsof` default ports list vs. `commands.dev` with no port: no rule for frameworks not in the list.
- Plan D is a new "plan A, B, C then D" ordering dependency. The Files list modifies `chat-page.tsx`, `decision-dock.tsx` and `preview-pane.tsx`, which A, B and C also change. Say what in those plans D relies on.

## 5. Files-to-touch check

All "modify" paths I checked exist: `templates/shipline/bin/lib.mjs`, `templates/shipline/bin/guard.mjs`, `src/ui/chat-routes.mjs`, `test/guard-actions.test.mjs`, `test/ui/dev-server.test.mjs`, `packages/ui/src/pages/chat/decision-dock.tsx`, `packages/desktop/scripts/smoke.mjs`, `scripts/a11y.mjs`, `docs/plans/shipline-4-0-0-desktop-ui-feedback.md`, `packages/ui/src/lib/review-panel.ts`. `dev-command-card.tsx` and `test/fixtures/streams/dev-auto.jsonl` are new files, correctly marked as create. Fixtures directory `test/fixtures/streams/` exists.

Possibly missing from the list:
- The fixture repo `package.json` change (the `dev` script) for the smoke test is described but no file is named.
- `packages/cli/CHANGELOG.md`, which is already modified in this release, isn't mentioned (probably should be updated).
- The `lib/review-panel` reference ("or the existing equivalent") is vague, though `review-panel.ts` exists.
- `SHIPLINE_LSOF_BIN` and the guard-timeout env var are new env vars with no home in the Files list, which is fine since both are in files already listed.
