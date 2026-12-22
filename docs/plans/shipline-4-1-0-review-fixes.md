# Shipline 4.1.0: fixes from the 4.0.0 code review

**Status:** Approved (2026-12-17)
**Release:** the desktop app 4.1.0 (tag `v4.1.0`; see `shipline-4-1-0-app-separation.md` for the separate app versions).
**Build order:** first of the five 4.1.0 plans (fixes, app separation, one Settings, workflow export, side panel).
**Source:** the optional findings of `.claude/reviews/shipline-4-0-0-release-2026-12-16.md` (2, 5, 6, 7) and the `npm start`
case left over from finding 3.

## Problem & Goal

The 4.0.0 review left five small problems that a desktop-app user can hit:

1. `npm start` at the root of a repo that is not a web app (a CLI, a script) counts as "starting the dev server". Claude's
   command is denied and Preview tries to start something that isn't a server.
2. Pressing Create on a project card can wait about 72 s before it finishes.
3. A chat without a folder can be switched to a permissive permission mode. Its tool limits are a deny list, so a file or
   exec tool that a future Claude Code adds would run there without asking.
4. The git-init safety checks compare paths without resolving symlinks, so a link to `~` or `/etc` is not blocked.
5. Starting a project saves the git name and email to the global git config before `git init`, so they stay even when
   init fails.

**Success:** each case behaves as below, each with an automated test, and the 4.0.0 tests still pass.

## Scope

**In:** the five fixes below.

**Out:** the review's findings 1 (fixed in 4.0.0), 4 (phone routes: accepted, not an escalation) and 8 (untracked folders);
stopping or killing anything; any change to `npm run dev` matching or the subfolder rule shipped in 4.0.0.

## Behavior

### Fix 1: `start` counts only when it starts a dev server

In `isDevCommand` (`packages/cli/templates/shipline/bin/lib.mjs`), the known-command list keeps `npm run dev`, `pnpm dev`,
`pnpm run dev`, `yarn dev`, `bun dev`, `bun run dev` and the framework commands as they are. The `start` forms (`npm start`,
`npm run start`, `pnpm start`, `pnpm run start`, `yarn start`, `bun start`, `bun run start`) count only when one of these is true:

- The command equals the repo's `commands.dev`, which already counts today and is unchanged.
- The `start` script in the `package.json` of the folder the command runs in is a dev server. Its body contains one of
  these program names as a word: `vite`, `next`, `nuxt`, `astro`, `remix`, `react-scripts`, `webpack serve`,
  `webpack-dev-server`, `ng serve`, `parcel`, `gatsby develop`, `svelte-kit dev`, `expo start`, `nodemon`, `http-server`,
  `serve`, `live-server`, `browser-sync`.

Otherwise it does not count: no package.json, no `start` script, an unreadable file, or a script such as `node bin/cli.js`.
The check runs only at the checkout root, because the 4.0.0 subfolder rule already leaves subfolders to Claude.
`isDevCommand` reads package.json only for a `start` command, and only when `opts.root` is given.

The guard (`guard.mjs`) and the server's `autoDev` (`src/ui/dev-server.mjs`) both call `isDevCommand`, so both follow this
rule. `detectCommands` (`src/detect-commands.mjs`) still guesses `npm run start` as the dev command when there is no
`dev` script. That guess is what the "dev command" card offers, which is unchanged.

### Fix 2: Create answers the waiting card even when the ids differ

`createProject` (`src/ui/projects.mjs` ~579) works out `callWaiting` from the chat's current project card. When the UI
sends the id of a header-offer card that a real `request_project` card has since replaced, `prompts.projectCreated`
(`src/ui/prompts.mjs:341`) returns false and leaves the waiting call unanswered. `waitIdle` then times out after 60 s, and
an interrupt waits another 12 s.

Change: `projectCreated(chatId, root, promptId)` settles the chat's pending project card whatever its id when that card is
a waiting `request_project` call (`!p.offer`). It still refuses an offer card whose id doesn't match. It returns whether a
call was waiting, as today. Create then finishes without the 72 s wait.

### Fix 3: chats without a folder always run in the default permission mode

- **Server:** for a scratch context (`projectMode === 'scratch'`), `POST /api/chat/controls` refuses a `permissionMode`
  change with 400 `bad-control` and the message "Chats without a folder always ask before using a tool." Model and effort
  changes still work. Scratch chats start with `--permission-mode default` whatever the saved default mode is. The
  saved default is not changed.
- **UI:** the mode picker in the chat controls is hidden for scratch chats (`scratch` is already passed to
  `chat-top-bar.tsx`). Model and effort stay.
- The deny list in `<app data>/chats/settings.json` stays as it is.

### Fix 4: the git-init safety checks resolve symlinks

`initBlocked` and `parentBlocked` (`src/ui/git-init-safety.mjs`) check the folder twice: once as given (`path.resolve`)
and once with symlinks resolved (`realpathSync.native`; when that throws, only the given path is checked). If either
check blocks, the answer is blocked. `home` is resolved the same way, and so are the system folder lists: on macOS `/etc`
is `/private/etc`. Messages are unchanged.

### Fix 5: the git identity is saved only after `git init` and the first commit succeed

`initRepo` (`src/ui/accounts.mjs:404`) runs `git init -b main`. It then makes the first commit with the given identity
passed per command (`git -c user.name=… -c user.email=… commit --allow-empty -m "Initial commit"`). Only after both succeed
does it save the given name and email to the global config, and only those that differ from what git already has, as
today. If init or the commit fails, the global config is untouched.

## Surface Area

- **Template:** `lib.mjs` changes, so `known-hashes.json` gets a new hash. How template hashes are recorded while the CLI
  isn't released is settled in `shipline-4-1-0-app-separation.md`.
- **API:** `POST /api/chat/controls` has a new refusal for scratch chats. No new routes, and no data model changes.

## Files to Touch

- `packages/cli/templates/shipline/bin/lib.mjs`: modify. `start` forms count only for a dev-server `start` script or
  `commands.dev`.
- `packages/cli/src/known-hashes.json`: modify (generated). The new `lib.mjs` hash, via `scripts/hash-templates.mjs`.
- `packages/cli/src/ui/prompts.mjs`: modify. `projectCreated` settles a waiting `request_project` card whatever its id.
- `packages/cli/src/ui/chat-routes.mjs`: modify. `POST /api/chat/controls` refuses `permissionMode` for scratch contexts.
- `packages/cli/src/ui/scratch-chats.mjs`: modify. Scratch chats start in the default permission mode.
- `packages/cli/src/ui/projects.mjs`: modify, only if the scratch context needs a flag for the refusal above.
- `packages/ui/src/pages/chat/chat-top-bar.tsx`: modify. No mode picker for scratch chats.
- `packages/ui/src/pages/chat/chat-controls.tsx`: modify. A prop to leave out the mode control.
- `packages/cli/src/ui/git-init-safety.mjs`: modify. Symlink-resolved second check.
- `packages/cli/src/ui/accounts.mjs`: modify. `initRepo` order and per-command identity.
- `packages/cli/test/guard-dev-server.test.mjs`: modify. `start` cases.
- `packages/cli/test/ui/scratch-chats.test.mjs`: modify. The controls refusal, the default mode at start, and the
  Create race (no 72 s wait).
- `packages/cli/test/ui/git-init-safety.test.mjs`: modify. Symlink cases.
- `packages/cli/test/ui/git-init.test.mjs` or `packages/cli/test/ui/accounts.test.mjs`: modify. A failed init leaves the
  global config untouched.
- `packages/desktop/CHANGELOG.md` (created by the separation plan): modify. One line per fix.

## Edge cases

- **Fix 1:**
  - `npm start -- --port 4000` with a vite `start` script counts.
  - `start` scripts that chain commands (`npm run build && vite preview`) count, because `vite` appears.
  - A `start` script that only names `node` does not count.
  - A monorepo root whose `start` runs `turbo dev` does not count, unless `turbo` is the saved `commands.dev`. Not in
    the list; noted under Open Questions.
- **Fix 2:** two cards for one chat can't exist (`projectPending` is one per chat). An offer card with a stale id is still
  refused, as today.
- **Fix 3:** a scratch chat started before the update keeps its mode until it restarts. Resume starts it with `default`.
- **Fix 4:** a path that doesn't exist yet can't be realpath'd. Only the given path is checked, which is today's
  behaviour.
- **Fix 5:** with no identity given and none in git, the existing `git-identity` 409 comes first, unchanged.

## Constraints

- **Node:** templates must run on Node 18 (the hooks run in terminal sessions too). No new dependencies.
- **Hook speed:** fix 1's file read happens only for `start` commands, so other Bash calls don't get slower.

## Verification

- **Automated:** the tests listed above, plus the full suite: `pnpm test:cli`, the UI `tsc`, and `pnpm format:check`.
- **Manual, in the app:**
  - In a CLI repo, Claude runs `npm start`, and it isn't denied or moved to Preview.
  - In a Vite repo whose `start` runs vite, it is.
  - A chat without a folder has no mode picker.

## Open Questions

- Should `turbo dev` / `nx serve` (monorepo task runners) be added to the dev-server word list? This plan leaves them out;
  a repo using them can save its dev command once.
