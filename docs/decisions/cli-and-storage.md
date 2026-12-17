# CLI, storage, multi-repo, publishing and upgrades

Shipline ships as the npm package `@forgeyard/shipline` (bin `shipline`), with the commands `init`, `upgrade`,
`uninstall`, `ui`, `usage`, `prune`, `relink` and `help`. `init` vendors hooks and Claude files into a repo. All task data
lives outside the repo in a per-repo store under `$SHIPLINE_HOME` (default `~/.shipline`). The store key is shared by
every git worktree of a repo. A machine-wide registry (`projects.json`) lets one `shipline ui` server serve every repo
and lets `upgrade --all` find them. `upgrade` refreshes the files Shipline owns using a per-file hash record. Releases
publish from a `v*.*.*` tag through npm trusted publishing. This describes 3.1.0.

4.0.0 (desktop app, machine-mode repos, `machine/repos.json`, the app's own `SHIPLINE_HOME`) touches this area. Those
changes stay in `docs/plans/` (`shipline-4-0-0-*`) until 4.0.0 ships.

User-facing docs: [install, upgrade and uninstall](../install.md) and [troubleshooting](../troubleshooting.md).

## Timeline
- pre-1.0 (0.7.0, never published; commits of 2026-11-04, no CHANGELOG entry): the package was renamed
  `@forgeyard/shipline`, task data moved to `~/.shipline/projects/<encoded path>/`, `shipline upgrade` arrived with
  `VERSION.files` hashes and `known-hashes.json`, and a tag-triggered publish workflow was added.
  Source: shipline-adoption-roadmap.md, shipline-phase1-storage-upgrade-publish.md
- pre-1.0 (0.7.0, 2026-11-04): `shipline uninstall`, interactive `init` with agent clashes and `VERSION.excluded`,
  and repo `skills:` (plus UI and workflow work owned by other areas). Source: shipline-prepublish-uninstall-init-ui.md
- pre-1.0 (0.7.0, 2026-11-04): the v1 hub (`apps/*`, `packages/shared`, `packages/plugin`), turbo and the plugin
  marketplace were removed, the README was rewritten CLI-first, and Windows support came in, with CI on
  `windows-latest`. Source: shipline-cleanup-rollout.md
- 1.0.0 (2026-11-06): first npm release, MIT. The upgrade history was reset (INTERFACE 1, only 1.0.0 hashes, every
  pre-1.0 migration deleted), pre-1.0 repos are refused, the CLI became strict, init warns about missing git or tools,
  and `examples/todo-node/` was added. Source: shipline-1.0.md
- 1.2.0 (2026-11-12): the CLI and UI need Node 22+ (`engines.node >=22`). The vendored hooks still run on Node 18.
  (Not from these plans; recorded because it overrides their Node numbers.)
- 2.0.0 (2026-11-16): one `shipline ui` server per machine with `server.json` handoff, the `projects.json` registry,
  per-repo API routes `/api/repos/:repoId/...`, one phone URL, and `upgrade --all`. Source: shipline-multi-repo-ui.md
- 2.2.0 (2026-11-20): collision-proof store keys shared by worktrees (INTERFACE 2), lazy store migration, `prune`,
  `relink`, a subfolder note at init, per-file upgrade conflicts with `.shipline-new` side files, the help overhaul and
  publish guards (tag on `main`, merged PR's `ci` green, one publish per tag). Source: shipline-2-2-0-cli-store-hygiene.md
- 3.0.0 (2026-11-30): `init` asks nothing, so `@inquirer/prompts` was dropped and the CLI has no runtime dependencies.
  INTERFACE 3, and `upgrade` gained the 2.x → 3.0 migration. Chat worktrees became registry entries (`worktreeOf`,
  `chatWorktree`). (Owned by other areas; listed because it removed parts of the plans above.)
- 3.1.0 (2026-12-11): Health and Diagnostics were removed. Setup > Maintenance lists registered projects and worktrees.
  `GET /api/health` stays for the project cards.

## How it works now
- **Entry point:** `packages/cli/bin/shipline.mjs`. Each command declares its own flags. The target folder is given
  only by `--dir <path>`, so a bare positional argument exits 2 ("unexpected argument ... (use --dir)"). An unknown flag
  exits 2 with `see shipline <cmd> --help`. `-y` = `--yes`, and `-v`/`--version` and `-h`/`--help` work on every
  command. `shipline help` and `--help` print the overview plus every command's help. `help <cmd>` prints one command's
  help, and an unknown topic exits 2. Heavy modules (the UI server, usage) are imported lazily, only for their command.
- **Version stamp:** `.shipline/bin/VERSION` = `{ package, interface, files, excluded }` (`src/interface.mjs`,
  `readRepoVersion`). `INTERFACE` is 3 and `MISSING_BEFORE` holds the banner text for older interfaces.
  `compareInterface` decides between ok, repo-older and repo-newer. `isPreOne` is true for a package below 1.0.0, a
  missing package, or a missing or unreadable file.
- **`files`:** sha256 of what Shipline last wrote to each Shipline-owned path. That covers `.shipline/bin/*`,
  Shipline's agents and skills, and two virtual entries: `CLAUDE.md#shipline` (the text between
  `<!-- shipline:start -->`/`<!-- shipline:end -->`) and `.claude/settings.json#shipline` (Shipline's hook entries
  and allow rules as canonical JSON). `.shipline/config.yml` belongs to the team and is never tracked or replaced
  (`isTeamOwned` in `src/hashes.mjs`).
- **`excluded`:** Shipline-owned paths the team chose not to have: a deselected agent, or a "keep yours" agent clash.
  `upgrade` never adds, replaces or removes one, and `uninstall` never deletes one.
- **`src/known-hashes.json`:** `{ path: { sha256: version } }` for every released template. It tells an unedited file
  from an edited one when `VERSION.files` has no record. Regenerate it with `packages/cli/scripts/hash-templates.mjs`
  before a release. `publish.yml` fails if any current template hash is missing. `src/known-stub-rules.mjs` holds the 2.x
  rules-file hashes, which the 3.0 migration uses to tell untouched rules from edited ones.
- **`init`** (`src/init.mjs`, planning and writing in `src/install.mjs`) refuses a non-directory. On an installed repo
  it prints "already set up ... run npx @forgeyard/shipline@latest upgrade" and exits 0, writing nothing. It notes a
  subfolder install (a monorepo package), preflights collisions and the settings merge, then writes everything and
  rolls back on failure. It opens the store with `storeDirFor(root, INTERFACE)`, because VERSION doesn't exist yet,
  registers the repo, and warns when the folder isn't in git or a detected command's tool isn't on PATH. `--yes` is
  accepted and does nothing. `--dry-run` previews.
- **`upgrade`** (`src/upgrade.mjs`, `runUpgrade`):
  - **Refusals:** a missing `.shipline/config.yml` ("run init"), a pre-1.0 repo (uninstall, then init), and a repo
    newer than the CLI (run that version).
  - **Plans:**
    - **Owned files:** add, replace when unedited, skip when edited, and remove a no-longer-shipped file when unedited.
    - **Shared parts:** the CLAUDE.md block and the settings entries.
    - **The 2.x → 3.0 migration.**
  - **Edits under `.shipline/bin/`:** any edit there stops the whole upgrade (exit 1) unless `--force`.
  - **Other edited files:** in a terminal you choose per file: keep mine, replace, write `<file>.shipline-new`, or show
    the diff. With `--yes`, without a TTY, or under `--all`, it writes the `.shipline-new` files. `--force` replaces
    everything.
  - **Order:** VERSION is written last, then the store is migrated (`storeDir(root)`). It never runs git or commits.
    Running it twice prints "Already up to date."
- **`upgrade --all`** (`runUpgradeAll`): one `runUpgrade` per registered repo, sorted by path, skipping repos whose
  folder is gone. One failure doesn't stop the rest. It prints a summary and exits 1 if any repo failed. `--all` with
  `--dir` is a usage error.
- **`uninstall`** (`src/uninstall.mjs`):
  - **Removes:** `.shipline/`, every `VERSION.files` path not in `excluded`, the CLAUDE.md block (and the file if it
    ends up empty), Shipline's hook entries (matched by `.shipline/bin/`), its allow rules, any `*.shipline-new` side
    files and the 2.x leftovers (`LEGACY_CLAUDE_FILES`).
  - **Lock:** it refuses while a live UI holds the repo's `lock.json` (same host, pid alive). A stale lock is only noted.
  - **Task data:** in a terminal it asks separately whether to delete the task data. With `--yes`, the data is deleted
    only with `--purge`, and never when another existing checkout still uses that store.
  - **After:** it deletes from disk only (never git) and unregisters the repo.
- **Store layout** (`templates/shipline/bin/lib.mjs`, re-exported by `src/store.mjs`): `$SHIPLINE_HOME/projects/<key>/`
  holds `repo.json`, `tasks/<slug>/` (manifest and artifacts), `state/`, `ui/` (`sessions.json`, `lock.json`, `ui.log`,
  `tmp/`) and, since 3.0, per-worktree `lock-<id>.json`. The `init` settings merge adds `Read(~/.shipline/**)`,
  `Edit(~/.shipline/**)` and `Bash(node .shipline/bin/stage.mjs:*)` to `permissions.allow`.
- **Store key (scheme 2):** `storeKey(mainRoot)` = the last 80 characters of `encodePath(mainRoot)` + `-` + the first
  10 hex characters of sha256(mainRoot).
  - **Windows:** the hash input is lowercased and the drive letter uppercased.
  - **`mainRoot`:** the main checkout for a linked worktree whose common dir is `.git`. Everything else keeps its own
    native realpath: subfolder installs, submodules, bare repos and `--separate-git-dir` repos.
  - **`repo.json`:** `{ root, main_root, key_version: 2, created }`. A store whose `repo.json` names another root throws
    `STORE_COLLISION`.
  - **Scheme 1:** the 2.1 key, `encodePath(realpath)`. A checkout whose VERSION interface is below 2 still uses it.
    `storeScheme(root)` decides, and `storeDir(root)` keeps a single argument so every caller agrees.
- **Lazy migration:** the first `storeDir` call in a process looks for this checkout's scheme-1 folder, whose
  `repo.json.root` must match the checkout. If the new folder doesn't exist yet, the old folder is renamed to the new
  key. If it already exists, the old store is merged entry by entry (a clash in `tasks`/`state` gets `-2`, `-3`) and the
  old folder is renamed `<old>.migrated-<YYYY-MM-DD>`. Nothing is deleted. A migration failure never stops a hook.
- **`prune`** (`src/prune.mjs`):
  - **Removes:** stores whose repo folder is gone, unless a registered, still-existing checkout resolves to them.
    `.migrated-<date>` backups older than 30 days, aged by the date in the name, are removed too.
  - **Running chats:** it checks each store's `ui/lock.json` before removing it.
  - **Without a TTY and without `--yes`:** it behaves like `--dry-run`.
- **`relink --from <old path>`** (`src/relink.mjs`) finds the old path's store under either scheme and moves it to this
  repo's key. It updates `repo.json` and the registry. A non-empty target store is renamed aside, never deleted.
- **Registry** (`src/registry.mjs`): `$SHIPLINE_HOME/projects.json`, a list of entries.
  - **Entry fields:** `{ version: 1, projects: [{ id, root, group, addedAt, worktreeOf?, chatWorktree? }] }`. `id` is the
    first 12 hex characters of sha256 of the real root (lowercased on Windows). `group` is the realpath of the git
    common dir, or null.
  - **Writes:** temp file plus rename, re-read and merged by `id`.
  - **A missing file** is seeded once from the existing stores' `repo.json` (only roots that still have
    `.shipline/config.yml`). **An unparseable file** is treated as empty and kept as `.bak`.
  - **Who registers:** `init`, `ui` and `upgrade` register the repo (`registerQuietly`), and `uninstall` unregisters it.
    A failed write is only a warning.
- **One UI server per machine** (`src/ui/server-record.mjs`, `src/ui/projects.mjs`, `src/ui/server.mjs`):
  - **`server.json`:** `{ pid, port, version, key, startedAt }` at mode 0600. The server writes it after `listen`, and on
    a clean shutdown removes it only if the pid is its own.
  - **Handoff:** a later `shipline ui` pings `GET /api/handoff/ping` with `X-Shipline-Key` (2 s timeout), then
    `POST /api/handoff` `{ dir, remote }`. It gets back a one-time login URL, opens it and exits 0. Both routes are
    loopback-only and key-checked, and `dir` must be absolute.
  - **Dead or stale server:** a new server starts and overwrites `server.json`.
  - **Repo contexts:** created lazily on the first `/api/repos/:repoId/...` request and never unloaded, except by
    `DELETE /api/projects/:id`. Listings (`/api/projects`, `/api/overview`, `/api/chats`, `/api/health`) read files and
    don't create contexts.
  - **Per-repo route errors:** 404 `unknown-repo`, 410 `repo-missing`, 409 `repo-too-old` or `repo-newer`.
  - **Logs:** server events go to `$SHIPLINE_HOME/ui.log`. Each repo logs to its own store's `ui/ui.log`.
- **Publishing** (`.github/workflows/publish.yml`):
  - **Trigger:** a `v*.*.*` tag, at most one run per tag (concurrency group).
  - **Release checks:** the tag commit must be on `origin/main`, and its merged PR's head must have a successful `ci`
    check run. The tag must equal `v` + the version in `packages/cli/package.json`, the CHANGELOG must have a
    `## [<version>]` heading, and every current template hash must be in `known-hashes.json`.
  - **Build:** `pnpm install --frozen-lockfile`, the CLI tests, the UI typecheck.
  - **Publish:** skipped if the version is already on npm, otherwise `npm publish --access public --provenance` through
    npm trusted publishing (OIDC, Node 24, no token). `prepack` builds `ui-dist`. The package's `files` are `bin`,
    `src`, `templates`, `ui-dist`, `CHANGELOG.md` and `LICENSE`.
- **CI** (`.github/workflows/cli.yml`): runs on PRs only, with one required `ci` summary check. Tests run on Ubuntu
  Node 22 (the full job), Ubuntu Node 26 and Windows Node 22, and the hooks are also run on Node 18. Tests are skipped
  when no CLI, UI, dependency or workflow file changed.
- **Windows:**
  - **Claude binary:** `findClaude()` resolves `claude.exe`, then `.cmd`, then `.bat`. A `.cmd`/`.bat` file is started
    with `shell: true` and quoted arguments.
  - **Stopping a chat:** `taskkill /PID <pid> /T`, then `/T /F` after 5 s.
  - **Opening the browser:** `cmd /c start "" <url>`.
  - **`git diff --no-index`:** uses the literal `/dev/null` (`GIT_NULL`), not `os.devNull`.
  - **Path comparisons:** `sameRoot` and `isInside` compare case-insensitively.
  - **Line endings:** YAML, the CLAUDE.md block and rules writes keep the file's first line ending (`detectEol`,
    `toEol`). New files are written with `\n`.

## Key decisions

### Task data lives outside the repo, keyed per repo, like Claude Code's own chats (pre-1.0, kept in 1.0.0)
Writing task folders into the repo (`docs/shipline/<task>/`, `.shipline/.state/`) cluttered PRs and caused merge
conflicts in `manifest.json`. The author wanted no extra metadata in repo folders. Tasks are personal, so they are not
shared between people or machines. PRs carry a summary of the plan and verification, not links to task files. Since
3.0 the plan and wireframes can be written to `docs/plans/` in the repo (`plans_dir`); see the workflow area.

### Claude reaches the store through committed allow rules (pre-1.0)
`init` merges `Read(~/.shipline/**)` and `Edit(~/.shipline/**)` into `.claude/settings.json`, so artifact writes need
no prompt. The plan flagged as untested that Claude Code honours `~/` rules in project settings, and the success
criterion on a real repo was to check it. A custom `SHIPLINE_HOME` is not covered by these rules, so Claude asks; this
was accepted and documented.

### `upgrade` is hash-driven and never touches what the team owns (pre-1.0, kept)
Per-file hashes in `VERSION.files`, with `known-hashes.json` as the fallback, separate "unedited, safe to replace" from
"edited, ask". The team owns `config.yml`, so upgrades edit it only through targeted key removals shown in the preview.
A skipped file keeps its old hash, so the next upgrade still sees it as edited. `upgrade` stages nothing and never
commits. `uninstall` never runs git either: the developer commits the result.

### Reset the upgrade history at 1.0 and refuse pre-1.0 repos (1.0.0)
Every pre-1.0 migration (`artifact_root`/`folder_pattern` removal and the in-repo task move, jira → ticket, the
verify regex, checks/sections defaults, confirmations/checkpoint) was deleted with its fixtures. INTERFACE went back to
1 and `known-hashes.json` kept only 1.0.0 hashes. A pre-1.0 repo, including one with no readable VERSION, gets "run
`uninstall --yes` then `init`; task data in ~/.shipline is kept" from `upgrade` and the UI. This was accepted for the
author's own pre-1.0 repos. Interface numbers restarted, so the pre-1.0 "interface 3" has nothing to do with today's.

### A strict CLI (1.0.0)
Unknown flags, unknown commands and positional arguments fail with exit 2. The target is only `--dir`. This removes
ambiguous invocations. Later releases must keep existing flags working: `init --yes` survived 3.0 as a no-op so
scripts don't break.

### `.shipline/bin/` upgrades as one unit (2.2.0)
New scripts may need new exports from `lib.mjs`, so mixed versions in `bin/` broke enforcement. An edited script there
stops the whole upgrade unless `--force`. Per-file choices apply only outside `bin/`.

### Per-file conflict resolution with `.shipline-new` side files (2.2.0)
Before, an edited file could only be replaced with everything else through `--force`. Now each edited file gets keep /
replace / write `.shipline-new` / diff in a terminal. Non-interactive runs write side files, which nothing loads,
because loaders match `*.yml` and `*.md` and GitHub reads only `.yml`/`.yaml`. The CLAUDE.md block and settings entries
don't get side files: they are still skipped with a message, or replaced by `--force`. A file the team edited that is
no longer shipped asks keep or delete, and `--yes` keeps it.

### Collision-proof, length-capped store keys keyed by the main checkout (2.2.0, INTERFACE 2)
`encodePath(realpath)` collided (`~/c/my-app` vs `~/c/my/app`) and could exceed file-name limits. The new key keeps the
last 80 encoded characters, because the tail is the distinctive part, plus a 10-hex hash. Keying by the main checkout
makes every worktree share tasks. Config is still read from each worktree's own `.shipline/`, so a branch that edits
its config is tested in its own worktree. `encodePath` stays unchanged, because `ui/transcript.mjs` uses it for Claude
Code's own `~/.claude/projects` folder names.

### Store scheme follows each checkout's installed interface; migration is lazy and never destructive (2.2.0)
`storeDir(root)` kept one argument. The scheme comes from that checkout's VERSION, so hooks, `stage.mjs`, the CLI and
the UI always agree. A worktree whose branch still has 2.1 hooks keeps its old store until it is upgraded, then merges
in. Migration renames, or merges and then renames the old folder `.migrated-<date>`. It is safe with concurrent
processes (a rename conflict falls through to merge) and never deletes data. The plan review found that the first
trigger design ("migrate when the new folder doesn't exist") would strand worktree stores; the per-process "first
resolve" check fixed that.

### `prune` removes only stores whose repo folder is gone (2.2.0, build-time decision)
The plan contradicted itself: "no `.shipline/config.yml`" against "never touches a store whose root exists". The user
chose: a repo that still exists keeps its store even without Shipline. `uninstall` keeps the store on purpose, and
`uninstall --purge` removes it. A store that a registered, existing worktree still uses is kept, even if its main
checkout is gone (review must-fix).

### One UI server per machine with file-based discovery (2.0.0)
Several repos used to mean several servers, ports, tabs and phone URLs, and phone access was capped at three repos.
`server.json` plus a key-checked loopback handoff lets a second `shipline ui` hand its folder over and exit. A
different version or `--port` on a later run does not start a second server: you get a note and the folder is handed
over. The server lives as long as its terminal. A background service was explicitly out of scope.

### The registry is automatic, with no "add project" command (2.0.0)
Repos join through `init`, `ui` (when installed), `upgrade` and one-time seeding, and leave through `uninstall` or
Remove from list. Remove forgets the repo but never touches its folder or store. A missing repo is shown as "Folder not
found" and never removed automatically. Registry write failures are warnings, so a broken registry never fails a
command.

### Lazy per-repo contexts; listings never open a repo (2.0.0)
Startup cost must stay flat with many repos. Listing endpoints read small files (`config.yml`, VERSION, task files,
`ui/sessions.json`). A context is created on first use, with concurrent first requests sharing one promise, and only
unregistering disposes it (watch, shells, lock).

### A paired phone reaches every registered repo (2.0.0)
There is one `tailscale serve` mapping per server, and the 443 → 8443 → 10000 fallback stayed. A per-repo phone opt-in
was rejected as out of scope. The wider reach is documented.

### No runtime dependencies in the CLI (3.0.0)
`@inquirer/prompts` (pinned `^8.7.5` in 0.7.0) was the only runtime dependency, loaded only by interactive `init`, and
it needed Node 20.17+. When `init` stopped asking questions in 3.0, it was dropped. The hooks stay dependency-free
and Node 18-compatible, and the CLI and UI need Node 22+ (1.2.0).

### Publish only reviewed, CI-green commits from `main`, without a stored token (1.0.0, 2.2.0)
The CHANGELOG heading check came in 1.0.0. The on-`main`, merged-PR `ci` and per-tag concurrency guards came in 2.2.0,
because any `v*.*.*` tag used to publish. CI runs only on PRs, so the check run is read from the merged PR's head SHA
(a squash merge has a different SHA). A direct push to `main` cannot be released. The 1.0 plan's `NPM_TOKEN` secret was
replaced during the 1.0 release by npm trusted publishing (commit 122f9d7). 1.0.0 was published by hand to create the
package, so the job skips a version already on npm.

### Windows is supported and proven by CI only (pre-1.0)
Nobody on the team had a Windows machine, so `windows-latest` CI is the only check. Process-tree killing uses
`taskkill`, not a `tree-kill` dependency. Tests skipped on win32 must give a reason and name the Windows test that
covers the same behaviour. The pure path, line-ending and `sameRoot` logic takes an injectable `platform` so it runs on
every OS (review must-fix).

## Superseded or removed
- **The pre-1.0 in-repo task migration** (`artifact_root`, `folder_pattern`, `git rm` of `docs/shipline`, moving
  `.shipline/.state`) and the UI's interface-2 read-only mode with 423 `needs-upgrade` were removed in 1.0.0. Pre-1.0
  repos are refused instead.
- **The `/shipline:init` Claude Code plugin and the marketplace entry** were removed with the hub (pre-1.0).
  `npx @forgeyard/shipline init` replaces them.
- **`NPM_TOKEN` publishing** was replaced by trusted publishing (OIDC) during the 1.0.0 release.
- **Interactive `init`** (workflow, agent and skill checkboxes, per-clash keep/ours/skip, a missing-agent prompt,
  `init-prompts.mjs`), the 1.1.0 browser wizard and `init --terminal` were removed in 3.0.0. `init` now installs
  defaults and keeps the repo's own agent on a name clash. `VERSION.excluded` and Setup > Agents & skills remain.
- **Small change and the other workflows** (pre-1.0, 2.0.0) were replaced by the 3.0.0 standard path, and `upgrade`
  removes them. See the workflow area.
- **Tracker `none` as the default and the ticket auto-skip** (1.0.0) went in 3.0.0, when `tracker` left `config.yml`.
  So did the CI check (`ci-check.mjs --config-from`, `templates/github/shipline.yml`).
- **The init subfolder question** (2.2.0 E5: "Install here anyway?", default No) became a printed note in 3.0.0, when
  init stopped asking anything. The 2.2.0 CHANGELOG still says it asks; the code doesn't.
- **The 2.0.0 project switcher** was deleted in Revision 1, before 2.0.0 shipped, and replaced by a flat cross-project
  chat list, the New chat and Setup project dropdowns, and All projects.
- **The Health page and the Diagnostics sheet** (2.0.0 Revision 1) were removed in 3.1.0. Setup > Maintenance lists
  projects and worktrees with Remove, and `GET /api/health` stays for the health dots.
- **"No new tests" for multi-repo** (2.0.0): `test/registry.test.mjs` was added in 3.0.0.

## Known limits and open questions
- **Windows hooks through Git Bash.** The hook command `node "$CLAUDE_PROJECT_DIR/..."` assumes Claude Code runs hooks
  through Git Bash. This has never been checked on a real Windows machine (see the troubleshooting doc).
  `taskkill /T` killing Claude's grandchildren is likewise unconfirmed. A polite `taskkill` without `/F` often fails,
  so a Windows stop usually takes the full 5 s.
- **Windows test skips with no Windows cover:** Ctrl+C on `shipline ui`, the `0600` mode check, failed-write rollback
  in init and upgrade, and the unwritable-store messages.
- **A custom `SHIPLINE_HOME`** is not covered by the committed allow rules, so artifact writes prompt.
- **Moved repos are not detected.** Tasks seem lost until `relink --from <old path>` is run.
- **Two cold `shipline ui` starts at once** can create two servers. The last to write `server.json` wins, and the
  per-checkout chat lock prevents conflicts. A machine lock was judged not worth it.
- **Install contexts** (a folder without Shipline opened in the server) are not persisted across restarts.
- **The `errorUnseen` waiting flag** is in memory and resets when the server restarts.
- **A worktree on a branch with interface-1 hooks** keeps its own store, so its tasks aren't shared, until that branch
  is upgraded.
- **Worktrees share one store,** so each worktree entry's task list shows every task with its branch. The plan left
  open whether to filter by branch in the UI.
- **Submodules, bare repos and `--separate-git-dir`** keep their own store, because they fall back to their own path.
- **Upgrades are not atomic.** VERSION is written last, so a failure leaves VERSION at the old version and a re-run
  redoes the work. There is no rollback.
- **Uninstall is CLI only;** the UI has no uninstall.
- **The `scripts/hash-templates.mjs` header** says the publish job fails when "the version has no entry". The job
  actually checks that every current template hash is recorded, so a release that changes no template passes.

## Ideas, not built

### Background UI server (from shipline-multi-repo-ui.md, planned as 2.0.0 Out)
The server lives only as long as the terminal that started it. The plan explicitly left out a server that outlives
its terminal or starts at login. If it is built, keep `server.json` (pid, port, version, key, 0600) as the discovery
contract and the loopback key-checked handoff, so CLI runs keep working unchanged. The 4.0.0 desktop app (in
`docs/plans/`) takes a different route to the same need.

### Detecting moved repos automatically (from shipline-phase1-storage-upgrade-publish.md and shipline-2-2-0-cli-store-hygiene.md, planned as later)
Today a moved repo gets a new store key and looks empty until `relink --from <old path>`. The plans kept auto-detection
out. `relink` already knows how to find an old store under both schemes by matching `repo.json.root`. An automatic
version would need a safe trigger (for example: the new key has no tasks, and some store's `repo.json.root` no longer
exists but has the same folder name). It must never merge into a store that already has tasks, which is the same rule
`relink` enforces.

### Pruning old finished or abandoned tasks (from shipline-2-2-0-cli-store-hygiene.md, planned as 2.2.0 Out)
`prune` removes only whole stores of gone repos and old `.migrated-*` backups. Old finished or abandoned tasks and
stale session state in live stores are never cleaned up. A future command would need an age rule
(`stale_task_days` already exists for display) and must keep the "never delete without a preview and confirm" pattern
that `prune` and `uninstall` use.

### Atomic upgrade with rollback, and agent-clash backups (from shipline-2-2-0-cli-store-hygiene.md, planned as 2.2.0 Out)
`upgrade` writes VERSION last, so a failed run is re-runnable, but files already written stay written. The plan listed
an atomic/rollback upgrade, backups when an agent clash replaces the team's file, and keeping `settings.json`'s
indentation as out of scope. `init` already rolls back on a failed write, and its mechanism is the natural model.

### Smaller npx payload and `prepack` without pnpm (from shipline-1.0.md and shipline-2-2-0-cli-store-hygiene.md, planned as Out)
The package ships `ui-dist`, and `prepack` (`scripts/build-ui.mjs`) needs pnpm. Both plans deferred building or
packing without pnpm and shrinking what `npx` downloads. Since 3.0 there are no runtime dependencies, so the remaining
weight is the UI bundle and templates.

### Usage metrics and telemetry (from shipline-adoption-roadmap.md and shipline-cleanup-rollout.md, planned as Phase 5)
A `stats` command, a Stats view and recording guardrail hits were dropped by the author. Telemetry and error reporting
were also out in 1.0. (Token usage from Claude's own transcripts later became the 3.1.0 Usage page; see the usage
area. It records nothing new.)

## Sources
- shipline-adoption-roadmap.md: folded into 1.0.0. Phases 1, 2 (install, uninstall), 3 (small changes) and 5 were
  built pre-1.0. Phase 4 had its own Trust plan. Metrics were dropped.
- shipline-phase1-storage-upgrade-publish.md: folded into 1.0.0. Built as the unpublished 0.7.0. The store, `upgrade`
  and the hash records were kept. The in-repo migration and the interface-2 UI mode were removed in 1.0.0, and token
  publishing was superseded by trusted publishing.
- shipline-prepublish-uninstall-init-ui.md: folded into 1.0.0. `uninstall` and `excluded` are kept. Interactive init
  and Small change were superseded in 3.0.0.
- shipline-cleanup-rollout.md: folded into 1.0.0. Hub removal, the CLI-first README and Windows support were built
  pre-1.0.
- shipline-1.0.md: shipped in 1.0.0 (2026-11-06). Its tracker `none` and CI-check parts were superseded in 3.0.0.
- shipline-multi-repo-ui.md: shipped in 2.0.0 (2026-11-16). The Revision 1 Health page was superseded in 3.1.0.
- shipline-2-2-0-cli-store-hygiene.md: shipped in 2.2.0 (2026-11-20). The E5 subfolder question became a note in
  3.0.0.
