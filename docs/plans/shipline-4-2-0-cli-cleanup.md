# Shipline 4.2.0: retire the CLI (plan 1 of the 4.2.0 series)

**Status:** Approved
**Stakes:** high (deletes code and a publish path, deprecates a public npm package, changes files that get committed into other teams' repos).
**Release:** 4.2.0. One app release covers this plan and the plans after it (workflow files and flow improvements, customizable flow, more skills and agents), built in that order.

## The request

> "let's start on the next part that is having customizable flow, skills addition, adding more agents, updating the workflow files, cleaning up the cli for now we don't need that anymore, updating or improving our current flow"

The user chose separate plans, with the CLI cleanup first.

## Problem & Goal

Shipline is now a desktop app. The npm CLI (`npx @forgeyard/shipline init|upgrade|ui|usage|prune|relink|uninstall`) has had no release since 4.0.0, and its release line (`cli-v*` tags) is on hold. Keeping it costs:
- CI time (Windows and Node 26 before a publish);
- a publish workflow;
- docs written around `npx`;
- template messages that send terminal users to the CLI.

**Goal:** the CLI stops being a product, and nothing the app uses breaks:
- no `shipline` command, no npm publishing, no CLI docs;
- `@forgeyard/shipline` deprecated on npm with a note pointing to the app;
- the app, "Commit workflow to repo", "Update it" and repos with Shipline committed keep working.

**Success:**
- `packages/cli/bin/` and the CLI-only modules are gone;
- `publish.yml` is gone;
- no file in the repo, the templates or the app tells anyone to run `npx @forgeyard/shipline`, except history: `packages/cli/CHANGELOG.md`, `docs/decisions/**`, `docs/plans/**`, `.claude/plans/**`, and the test fixtures and tests that hold or assert old released text (`packages/cli/test/fixtures/**` are byte-for-byte copies of released files and must never change; tests such as `init-version.test.mjs:129` and `upgrade.test.mjs:88` that assert legacy text stay as they are); a CI test keeps it that way (Decision 6);
- the full test suite, UI typecheck, format, accessibility check, desktop build and smoke test pass.

## Scope

**In:**
1. Delete the `shipline` command and the modules only it reaches.
2. Keep the package as the app's internal library; mark it private.
3. Stop npm publishing; deprecate the npm package (a manual step, below).
4. Reword the template and source messages that mention npx or the CLI, so they point to the app.
5. Keep the `/shipline-setup` skill, reworded for the app.
6. Rewrite README and `docs/` for the desktop app.
7. CI: drop `publish.yml`; add a Windows job for the hook scripts, on PRs that change them.
8. Tests: drop the tests of removed commands; the rest, and the accessibility check, start Shipline through a dev-only entry instead of the bin.

**Out (later plans or never):**
- Renaming or moving `packages/cli` (the user chose "remove the CLI as a product", not a restructure). The folder and the package name `@forgeyard/shipline` stay, because the app imports it by that name.
- Changing the workflow steps, agents or skills (plans 2–4).
- Dropping support for repos with Shipline committed: it stays (user's decision). Committed hooks still step aside in app chats, and the older-install notice, "Update it" and "Commit workflow to repo" stay.
- Unpublishing anything from npm.

## What the app uses (checked 2026-12-22)

The desktop app imports `@forgeyard/shipline/src/{machine,registry}.mjs` and `src/ui/{server,log,preferences,server-record}.mjs`. Walking their imports reaches 70 of the 75 `src/**/*.mjs` files, including:
- `init.mjs`, `install.mjs`, `upgrade.mjs`. The app uses `planUpgrade`/`applyUpgrade` (`src/ui/workflow-export.mjs:50`) and `install.mjs` for "Commit workflow to repo" and "Update it". `runInit` and `runUpgrade` have no caller in `src/`; only the command line (the bin today, `scripts/dev-cli.mjs` after this plan) uses them;
- `ui/relay.mjs` (spawned by chats as an MCP relay, `ui/prompts.mjs:34`);
- `templates/shipline/bin/lib.mjs`.

**Not reached by the app:** `src/prune.mjs`, `src/relink.mjs`, `src/uninstall.mjs`, `src/usage-cli.mjs`, and `bin/shipline.mjs`, which imports them. The builder re-runs that check before deleting (see Verification) and keeps anything the app does reach. `relinkProject` (`registry.mjs:198`) loses its only caller with `relink.mjs` and is deleted too.

**Other users of the bin (not the app):**
- `scripts/a11y.mjs:155` runs `bin/shipline.mjs init --dir`, and `:212` and `:1203` run `ui --dir … --no-open`. It's a required CI check.
- `test/ui/auth.test.mjs:287, 303, 336, 368` and `test/ui/shutdown.test.mjs:35` run `[BIN, 'ui', …]` to test the server's command-line start, auth included.
- `test/helpers.mjs` `BIN`/`runInit`, and about 30 test files through it.

**How the dmg gets the package:** `packages/desktop/scripts/dist.mjs` runs `pnpm deploy --legacy --prod`, which packs `@forgeyard/shipline` by its `files` list. That's why `ui-dist` (gitignored) is in the app and `test/` isn't, so `files` must stay.

## Surface Area

- **Package:** `packages/cli/package.json`:
  - remove `bin`, `publishConfig`, `prepack`;
  - keep `files`, minus `bin` (the app's bundle is built from it: `src`, `templates`, `ui-dist`, `CHANGELOG.md`, `LICENSE`, `README.md`, `package.json`);
  - add `"private": true`;
  - keep `name`, `version` (4.2.0 at release), `type`, `engines`, and the `test`, `test:hooks` and `check:ui` scripts;
  - keep `scripts/build-ui.mjs`, because the app's build uses it.
- **Source:** delete the CLI-only modules. Reword every message that prints an npx command (the list is in Files to Touch). The app shows most of them; the ones in `runInit`/`runUpgrade` (`init.mjs:84-86, 131`, `upgrade.mjs:640, 655, 676`) are printed only by `scripts/dev-cli.mjs`, so they name the dev entry (`node packages/cli/scripts/dev-cli.mjs upgrade --force`) or are cut to a plain statement, not an app action. `src/machine.mjs` rewrites the templates' exact wording for the app's own setup (`machine.mjs:112-113, 135-136`), so its patterns change with the templates.
- **UI:** the notices in `banners.tsx`, the error in `lib/api.ts` and the install wizard still name npx commands; reworded.
- **Templates (written into repos):**
  - reword the npx mentions in `templates/claude-md-section.md`, `templates/shipline/bin/run-hook.mjs`, `templates/shipline/bin/stage.mjs` and `templates/claude/skills/shipline-setup/SKILL.md`;
  - record the new hashes with `node packages/cli/scripts/hash-templates.mjs`, **after** `packages/cli/package.json` says 4.2.0 (the script labels entries with that version), and run it again as the last step before the 4.2.0 release, since plans 2–4 change templates too;
  - released hashes (4.1.0 and earlier) never change;
  - the known-hashes checks that live in `publish.test.mjs` today move to a new `test/known-hashes.test.mjs`, so CI still fails when a template hash isn't recorded. The moved block drops its assertions on `publish.yml`'s text (`publish.test.mjs:195-199`), since that file is deleted;
  - before the script runs again in this release, the 4.2.0 entries that never shipped are removed by hand from `known-hashes.json` (only 4.2.0 entries, never an earlier version's), so each template keeps at most one 4.2.0 hash and the "exactly one hash for this version" test (`publish.test.mjs:237`, moved) still holds.
- **CI:**
  - delete `.github/workflows/publish.yml`;
  - `cli.yml` gains a Windows hook-scripts job that runs only on PRs changing them;
  - fix `desktop.yml` comments that mention `cli-v` tags;
  - delete the `cli-v` paragraph from `CONTRIBUTING.md` and update its CI paragraph.
- **Docs:** README, `docs/install.md`, `configuration.md`, `guardrails.md`, `usage.md`, `troubleshooting.md`, `phone-access.md`, `accessibility.md`, `examples/todo-node/README.md`, and `packages/cli/README.md` (now a short internal README).
- **Data model / API:** none. No server route, stored file or setting changes.

## Decisions

1. **Wording for the app.** Wherever a message told someone to run a CLI command, it now names the app action:

   | Where | Old | New |
   |---|---|---|
   | Committed repos (templates: hook crash, `stage.mjs`, CLAUDE.md section) | `npx @forgeyard/shipline upgrade` | "Update the workflow from the Shipline desktop app (All projects, the repo's ⋯ menu, Update workflow…), or ask whoever added Shipline to this repo to update it." (The app is macOS-only; terminal teammates may be on Windows or Linux.) |
   | Committed repos | `npx @forgeyard/shipline ui` | "the Shipline desktop app's Settings" |
   | App screens: older-install notice, upgrade hint (`banners.tsx:33, 246`), `setup.mjs:415`, `install.mjs:220` | `npx … upgrade` / `upgrade --all` | "Update it" / "Update workflow… on All projects" (no `--all`) |
   | Pre-1.0 notice (`banners.tsx:37`, `interface.mjs:56`) | `uninstall --yes` then `init` | "Update workflow… on All projects; task data in ~/.shipline is kept" (the app handles pre-1.0 installs, plan A) |
   | Repo newer than the app (`banners.tsx:69`, `repo.mjs:155, 205`, `upgrade.mjs:655`) | `npx @forgeyard/shipline@<v> ui` | "This repo was set up with Shipline <v>, newer than this app. Update the Shipline app." |
   | Server not reachable (`lib/api.ts:195`) | "Is `npx @forgeyard/shipline ui` still running?" | "Could not reach Shipline. Restart the app." (A paired phone keeps its own message, if it has one.) |
   | Install trouble (`install-routes.mjs:109`, `install-wizard.tsx:54`, `upgrade.mjs:640`, `init.mjs:84-86, 131`) | run `ui` again / `uninstall` / `init` | name the app action ("Open the folder again", "Commit workflow to repo"), or for a partial setup "remove the files listed, then try again" |
   | Machine setup (`machine.mjs:112-113, 135-136`) | rewrote the npx wording to "open the Shipline app once to repair the setup" / "Update the Shipline app." | the same app-side wording, matched against the **new** template text; nothing about committed repos or "ask whoever added Shipline" in a repo with nothing committed |
   | CLAUDE.md section | "the `shipline` CLI and UI need Node 22+" | dropped (the app ships its own Node; hooks still need Node 18+) |
   | `server.mjs:50` `UI_USAGE` | `Usage: npx @forgeyard/shipline ui …` | `Usage: node packages/cli/scripts/dev-cli.mjs ui …` (dev-only, Decision 2) |

2. **A dev-only entry replaces the bin for tests and the accessibility check.**
   - `bin/shipline.mjs` moves to `packages/cli/scripts/dev-cli.mjs`, trimmed to `init`, `upgrade` and `ui`, with the flags they take today. `prune`, `relink`, `uninstall`, `usage` and `upgrade --all` are gone.
   - It's not in the package's `files` and not a `bin`, so it never ships in the dmg. Its header says it's for tests and local development only.
   - `test/helpers.mjs` `BIN` points at it, so `runInit` and the tests that start `ui` (auth, shutdown) keep running in a child process exactly as before.
   - `scripts/a11y.mjs` starts it instead of `bin/shipline.mjs`.
   - `parseUiArgs` and `launchUi` stay (the dev entry uses them). `runUpgradeAll` is deleted with `upgrade --all`, and so is its test (`upgrade.test.mjs:352` "--all marks that repo failed…").
   - `test/cli.test.mjs` keeps its init/upgrade behaviour cases. Its cases about the bin's own argument handling ("help and version", "usage errors exit 2", "--dir and -y") are deleted rather than ported.
   - Tests whose subject is a removed command are deleted: `prune.test.mjs`, `relink.test.mjs`, `uninstall.test.mjs`, and the usage-CLI part of `cli.test.mjs`. `publish.test.mjs` is deleted after its tests move as Decision 6 says.
   - Any test that used `uninstall` or `relink` only as setup does that setup directly.
   - No prettier on `packages/cli/test/**`.
3. **Windows hook-scripts job (only when the hook scripts change; the user's choice).**
   - The `changes` job gets a third output, `hooks`: true when the PR changes one of the trigger paths listed below.
   - `hooks-windows` mirrors `hooks-node18`: Node 18 for the hook scripts, Node 22 for the runner, `node scripts/run-tests.mjs hooks` on `windows-latest`, with `core.autocrlf false`. It runs only when `changes.hooks` is true, and `ci` accepts it as success or skipped.
   - Note: the `hooks` set is all of `test/*.test.mjs` (the non-UI suite), so it takes several minutes on Windows. That's why it doesn't run on every PR.
   - **The steps, spelled out** (`hooks-node18` uses bash idioms that don't work on Windows as they are):
     - first, `git config --global core.autocrlf false`, before `actions/checkout`;
     - set up Node 18, then record its path with `shell: bash` and `echo "SHIPLINE_TEST_HOOK_NODE=$(cygpath -w "$(command -v node)")" >> "$GITHUB_ENV"`, so `spawnSync` gets a Windows path;
     - set up Node 22 and pnpm, `pnpm install --frozen-lockfile`, then run `node scripts/run-tests.mjs hooks` in `packages/cli`.
   - The trigger paths (`changes.hooks`): `packages/cli/templates/shipline/bin/**`, `packages/cli/templates/settings-hooks.json`, `packages/cli/src/install.mjs`, `packages/cli/src/upgrade.mjs`, `packages/cli/test/windows.test.mjs`, `packages/cli/test/helpers.mjs` and `.github/workflows/cli.yml`.
   - **The Windows suite hasn't run since the 4.0.0 publish (2026-12-17), and hook scripts have never run there on Node 18.** Before the cleanup PR, the builder runs the new job once on a scratch branch (a draft PR) to see what fails. Failures are fixed in this plan's scope only when they are Windows bugs in the hook scripts or tests. Anything larger is reported to the user before going further, not worked around by skipping tests.
4. **npm deprecation (manual, by the user, after release).** The plan's last step is a command for the user to run with their npm login:

   ```
   npm deprecate @forgeyard/shipline "The Shipline CLI is retired. Use the Shipline desktop app: https://github.com/siddharth-Spark18/shipline/releases"
   ```

   Nothing in CI does this. Claude never runs it without the user's go-ahead.
5. **CLI changelog.** `packages/cli/CHANGELOG.md` keeps its history. The `[4.1.0] - Unreleased` entry stays as written (it describes the 4.1.0 template changes). A new `## [4.2.0] - Unreleased` entry on top says: "The CLI is retired; 4.0.0 was its last npm release. The workflow ships with the desktop app. Template changes: messages point to the app." So the heading matches `PACKAGE_VERSION`, which is written into committed repos' `VERSION` files and the hash entries.

6. **What moves out of `publish.test.mjs` before it's deleted.** Most of it is kept; only the parts about the npm product go.
   - Into `test/known-hashes.test.mjs`:
     - the whole `known-hashes.json` describe (`:188-284`), including "exactly one hash for this version" (`:230`) and "every Shipline file a fresh init writes … is known" (`:267`), without its `publish.yml` assertions (`:195-199`);
     - the `known-stub-rules.mjs` test (`:288`);
     - the `scripts/hash-templates.mjs` idempotence test (`:303`);
     - a new test: `packages/cli/templates/`, `packages/cli/src/` and `packages/ui/src/` contain no `npx @forgeyard/shipline`.
   - Into a new `test/release.test.mjs`:
     - the `desktop.yml` describe (`:399-420`), with its desktop version pin bumped to 4.2.0, keeping the assertion that it never matches `cli-v` tags;
     - the LICENSE test (`:422`);
     - the CHANGELOG-heading test (`publish.test.mjs:430`), with its `PACKAGE_VERSION` pin bumped from 4.1.0 to 4.2.0 and a check that `## [4.2.0]` comes before `## [4.1.0]` (Decision 5).
   - Deleted: the package.json `bin`/`files` checks that assume a published package, the npm-pack tests, the npm README tests, the bin tests and the `publish.yml` tests.
   - The builder lists in its report every `test(` in `publish.test.mjs` and where it went (moved, or deleted and why).

7. **No uninstall or relink (the user's choice).** Taking a committed workflow out of a repo is documented as manual removal in `docs/troubleshooting.md`: the files and the CLAUDE.md block to delete. A repo moved to another folder starts a fresh task history. The app's partial-setup refusal (`workflow-export.mjs:266`) already lists the files it found, so it stays as is.

## Files to Touch

- `packages/cli/bin/shipline.mjs`: **delete**. The `shipline` command (its init/upgrade/ui handling moves to `scripts/dev-cli.mjs`).
- `packages/cli/scripts/dev-cli.mjs`: **create**. The dev-only entry (Decision 2).
- `packages/cli/src/prune.mjs`: **delete**. Only the bin uses it.
- `packages/cli/src/relink.mjs`: **delete**. Same.
- `packages/cli/src/uninstall.mjs`: **delete**. Same (`dirSize` and `human` are only imported by `prune.mjs`, which goes too).
- `packages/cli/src/registry.mjs`: **modify**. Delete `relinkProject`, which has no caller left.
- `packages/cli/src/usage-cli.mjs`: **delete**. Same.
- `packages/cli/package.json`: **modify**. Private; no `bin`, `publishConfig` or `prepack`; `files` kept minus `bin`; new description ("Shipline's workflow, server and UI library, used by the desktop app").
- `packages/cli/README.md`: **modify**. A short internal README: what the package is, that the app bundles it, how to run its tests and `scripts/dev-cli.mjs`.
- `packages/cli/CHANGELOG.md`: **modify**. A new `## [4.2.0] - Unreleased` "retired" entry on top; the 4.1.0 entry stays (Decision 5).
- `packages/cli/src/init.mjs`: **modify**. Messages per Decision 1 (`:84-86`, `:131`).
- `packages/cli/src/upgrade.mjs`: **modify**. Messages (`:640`, `:655`, `:676`); delete `runUpgradeAll`.
- `packages/cli/src/interface.mjs`: **modify**. The pre-1.0 message (`:56`).
- `packages/cli/src/install.mjs`: **modify**. `:220`.
- `packages/cli/src/machine.mjs`: **modify**. The rewrite patterns (`:112-113`, `:135-136`) match the new template wording, per Decision 1; the wrapper files' "the app, or `shipline ui`" text (`:218`, `:223`) becomes "the Shipline app".
- `packages/cli/src/ui/repo.mjs`: **modify**. `:155`, `:205`.
- `packages/cli/src/ui/install-routes.mjs`: **modify**. `:109`.
- `packages/cli/src/ui/setup.mjs`: **modify**. `:415`.
- `packages/cli/src/ui/server.mjs`: **modify**. `UI_USAGE` (`:50`) and the "see shipline ui --help" usage errors (`:82`, `:87`), pointing at `scripts/dev-cli.mjs ui --help`.
- `packages/ui/src/components/banners.tsx`: **modify**. `:33`, `:37`, `:69`, `:246`.
- `packages/ui/src/lib/api.ts`: **modify**. `:195`.
- `packages/ui/src/pages/install/install-wizard.tsx`: **modify**. `:54`.
- `packages/ui/vite.config.ts`: **modify**. The comment at `:7`.
- `packages/cli/templates/claude-md-section.md`: **modify**. Per Decision 1.
- `packages/cli/templates/shipline/bin/run-hook.mjs`: **modify**. The two crash messages.
- `packages/cli/templates/shipline/bin/stage.mjs`: **modify**. The "no .shipline/config.yml" message.
- `packages/cli/templates/claude/skills/shipline-setup/SKILL.md`: **modify**. Describe the files as the ones the Shipline app committed ("Commit workflow to repo"); no `init`.
- `packages/cli/src/known-hashes.json`: **modify**. New 4.2.0 hashes only, written by the hash script.
- `packages/cli/test/helpers.mjs`: **modify**. `BIN` points at `scripts/dev-cli.mjs`; drop helpers only the deleted tests use.
- `packages/cli/test/cli.test.mjs`: **modify**. Keep init/upgrade behaviour cases; delete the bin argument-handling and usage-CLI cases.
- `packages/cli/test/upgrade.test.mjs`: **modify**. Delete the `upgrade --all` case.
- `packages/cli/test/machine.test.mjs`: **modify**. Assert that the machine setup's rendered hook scripts and system prompt contain no npx command and no committed-repo instruction ("Update workflow…", "whoever added Shipline").
- `packages/cli/test/known-hashes.test.mjs`: **create**. Per Decision 6.
- `packages/cli/test/release.test.mjs`: **create**. Per Decision 6.
- `packages/cli/test/prune.test.mjs`, `relink.test.mjs`, `uninstall.test.mjs`, `publish.test.mjs`: **delete**.
- `scripts/a11y.mjs`: **modify**. Start `packages/cli/scripts/dev-cli.mjs` instead of `bin/shipline.mjs` (`:155`, `:212`, `:1203`).
- `examples/todo-node/README.md`: **modify**. Walk through the example with the app (open the folder) instead of `npx … init`/`ui`.
- `packages/cli/test/*.test.mjs`, `packages/cli/test/ui/*.test.mjs` that assert an old npx message: **modify**. Only the expected text changes (found by running the suite).
- `.github/workflows/publish.yml`: **delete**.
- `.github/workflows/cli.yml`: **modify**. The `changes` job's `hooks` output and the `hooks-windows` job (Decision 3); `ci` needs it; drop `publish` from the `changes` regex and from its comments.
- `.github/workflows/desktop.yml`: **modify**. Comments only.
- `CONTRIBUTING.md`: **modify**. No CLI release section; CI paragraph lists the four PR jobs.
- `README.md`: **modify**. Rewritten for the app: what Shipline is, download the dmg from Releases (unsigned: right-click Open the first time), open a folder, the standard path, guardrails, phone access, where the data lives; a short "Sharing the workflow with a team" section on "Commit workflow to repo".
- `docs/install.md`: **modify**. Installing the app (dmg, first-run, Claude sign-in), no npx.
- `docs/configuration.md`: **modify**. Settings > Workflow first; `config.yml` described as the file behind it (machine folder, or the repo's after "Commit workflow to repo").
- `docs/guardrails.md`, `docs/usage.md`, `docs/phone-access.md`, `docs/accessibility.md`: **modify**. Remove CLI commands and `shipline ui`; describe the app's screens instead.
- `docs/troubleshooting.md`: **modify**. Same, plus "Removing Shipline from a repo" (Decision 7).
- `packages/desktop/CHANGELOG.md`: **modify**. A `## [4.2.0] - Unreleased` entry: "The npm CLI is retired; the workflow ships with the app. Messages in committed repos point to the app."

## Alternatives considered

- **Restructure the package as well** (rename `packages/cli` to e.g. `packages/core`, move the app's code into it). Not chosen by the user: more churn across imports, tests and docs for no change in behaviour. It can come later.
- **Only freeze the CLI** (stop publishing, keep the code). Not chosen: the dead command, its tests and the npx docs would keep costing CI time and confuse readers.
- **Drop support for repos with Shipline committed.** Not chosen: teams that committed the workflow, and teammates in a terminal, rely on it; "Commit workflow to repo" is how the app shares the workflow.
- **Unpublish from npm.** Not considered: npm allows it only within 72 hours of publishing, and it would break anyone pinned to it. Deprecation warns without breaking.

## Assumptions

- The desktop app reaches the CLI package only through the six imports listed under "What the app uses", plus whatever those import. Re-checked by the import walk in Verification.
- Nothing outside this repo depends on the `shipline` bin except people running `npx`, which deprecation covers.
- `scripts/build-ui.mjs`, `scripts/run-tests.mjs`, `scripts/check-ui.mjs` and `scripts/hash-templates.mjs` are used by the app's build or by CI, and they stay.
- Teammates in a terminal on Windows run the committed hook scripts, so a Windows check is worth its CI time when those scripts change.
- `pnpm deploy` packs the workspace package by its `files` list (checked: `packages/desktop/build/app/node_modules/@forgeyard/shipline/` holds exactly that list).

## Rollout and rollback

- **Rollout:** first a draft PR that only adds the Windows job, to see what the Windows suite does today (Decision 3). Then one PR on `release/4-2-0`, together with the later 4.2.0 plans, released as the app's `v4.2.0`. npm deprecation and removing the trusted publisher happen only after that release, by the user.
- **Rollback:** before release, revert the commit. After release, the deleted CLI code is in git history (last at the 4.1.0 tag). `npm deprecate @forgeyard/shipline ""` lifts the deprecation. A repo that took the reworded templates keeps working with any later app, since the old hashes stay recorded.

## Behavior & Edge Cases

- **A repo with Shipline committed by an older CLI** (4.0.0 or earlier): opens as today. Its hooks step aside in app chats, or it shows the older-install notice. "Update workflow…" brings the reworded templates.
- **A terminal user in a committed repo** whose hook crashes now reads "update the workflow from the Shipline desktop app…, or ask whoever added Shipline to this repo to update it" instead of an npx command. The deprecated npm package still works if they run it anyway.
- **An app chat in a repo with nothing committed** (machine setup) never sees the committed-repo wording: `machine.mjs` rewrites it to the app-side text, checked by `machine.test.mjs`.
- **Someone runs `npx @forgeyard/shipline`** after deprecation: npm prints the deprecation note, and 4.0.0 still installs and runs as before.
- **Template hashes:** the new templates get 4.2.0 hashes. A repo still on 4.1.0 or older templates is recognized as before (released hashes unchanged), so "Update it" can tell untouched files from edited ones.

## Constraints

- The app's imports must keep resolving, so the package name and the `src/` layout stay.
- Hook scripts still promise Node 18; the Node 18 jobs stay.
- Don't run prettier on `packages/cli/test/**`. Import `cn` from `@/lib/cn` in the UI files touched (`banners.tsx`, `install-wizard.tsx`).

## Security

No new sensitive surface. This removes code, a publish workflow and its npm trusted-publishing identity (the `id-token: write` permission goes with `publish.yml`).

Residual risks:
- The npm package stays installable at 4.0.0 (deprecated, not unpublished). Old code keeps running for anyone who uses it, with no further fixes.
- The trusted-publishing link on npmjs.com should also be removed by the user, so nothing can publish from this repo again.

## Verification

1. **Reachability and bundle:** re-run the import walk from the app's entry imports and confirm none of the deleted files is reached. Then run `pnpm desktop:dist`, check that `packages/desktop/build/app/node_modules/@forgeyard/shipline/` has `ui-dist` and no `bin`, `test` or `scripts`, and run `pnpm desktop:smoke`.
2. **Checks:** `pnpm test:cli` (full suite), `cd packages/ui && npx tsc --noEmit -p .`, `pnpm format:check`, and `node packages/cli/scripts/build-ui.mjs && pnpm a11y --no-build`.
3. **No npx left:** `git grep -n "npx @forgeyard/shipline" -- ':!packages/cli/CHANGELOG.md' ':!docs/decisions' ':!docs/plans' ':!.claude/plans' ':!packages/cli/test'` returns nothing, and the new scan in `test/known-hashes.test.mjs` passes. `git diff main -- packages/cli/test/fixtures` is empty.
4. **Hashes:** `git diff main -- packages/cli/src/known-hashes.json` only adds 4.2.0 entries, and `test/known-hashes.test.mjs` passes.
5. **By hand in the app:**
   - open a repo with Shipline committed: the notice or step-aside works;
   - "Commit workflow to repo" shows the reworded CLAUDE.md section;
   - "Update workflow…" on an older install works.
6. **CI on the PR:** Linux tests, Node 18 hooks, the new Windows hooks job (this PR changes the hook scripts, so it runs) and the macOS app job pass.
7. **After release, by the user:** run the `npm deprecate` command, and remove the trusted publisher on npmjs.com.

## Open Questions

None.

## Review log

### Peer review, round 1 (first reviewer)

- **R1-1 (blocker): the a11y check and the auth/shutdown tests start `bin/shipline.mjs ui`.** Fixed. Decision 2: `scripts/dev-cli.mjs` (init, upgrade, ui) replaces the bin for tests and `scripts/a11y.mjs`; `a11y.mjs` is in Files to Touch.
- **R1-2 (major): removing `files` changes the dmg's contents.** Fixed. `files` stays, minus `bin`; Verification 1 checks the bundle.
- **R1-3 (major): `machine.mjs` rewrites the old template text.** Fixed. `machine.mjs` and a `machine.test.mjs` assertion are in Files to Touch, with the app-side wording in Decision 1.
- **R1-4 (major): app screens and server messages still name npx.** Fixed. All 12 places listed, with rows in Decision 1 for repo-newer, server-not-reachable and install trouble.
- **R1-5 (major): deleting `publish.test.mjs` drops the known-hashes checks.** Fixed. They move to `test/known-hashes.test.mjs`; the hash script runs after the 4.2.0 bump and again before release.
- **R1-6 (minor): Verification 3 can't pass.** Fixed. History paths are excluded by name; `examples/todo-node/README.md` and `packages/cli/README.md` are rewritten.
- **R1-7 (question): Windows job on every PR.** The user chose: only on PRs that change the hook scripts (Decision 3).
- **R1-8 (question): crash message for non-Mac teammates.** The user chose "the app, or ask whoever added Shipline to this repo" (Decision 1).
- **R1-9 (question): no uninstall or relink.** The user accepted it; manual removal is documented (Decision 8). `relinkProject` is deleted.
- **R1-10 (minor): ported tests of the bin's own argument handling.** Fixed. They are deleted; `runUpgradeAll` and its test go with `upgrade --all`.

### Peer review, round 2 (first reviewer): minor only

All ten round-1 findings were checked in the plan: fixed or decided by the user.

- **R2-1 (minor, caused by the R1-5 fix): the moved known-hashes block reads `publish.yml`, and running the hash script again under 4.2.0 would leave two 4.2.0 hashes.** Fixed. The `publish.yml` assertions are dropped. Unshipped 4.2.0 entries are removed by hand before the script runs again. Verification 4 compares against `main`.

### Fresh review, round 1

- **F1-1 (major): `publish.test.mjs` holds much more than the known-hashes tests**: stub rules, hash-templates idempotence, the `desktop.yml` release guards, LICENSE; and the line range contradicted `:237`. Fixed. Decision 7 lists what moves where (`known-hashes.test.mjs`, `release.test.mjs`) and adds a CI scan for npx text.
- **F1-2 (major): the success grep would push a builder to edit byte-for-byte fixtures of released files.** Fixed. `packages/cli/test` is excluded, fixtures must not change (Verification 3 checks it), and `vite.config.ts` is added to Files to Touch.
- **F1-3 (major): the Windows job can't run as a copy of `hooks-node18`, and the Windows suite hasn't run since 4.0.0.** Fixed. Decision 3 spells out the steps (autocrlf before checkout, `cygpath -w`), and a draft PR runs the job first, with a rule for what gets fixed versus reported.
- **F1-4 (minor): the trigger misses `settings-hooks.json`, the install/upgrade writers, `windows.test.mjs` and `helpers.mjs`.** Fixed. Added to the trigger.
- **F1-5 (minor): `runInit`/`runUpgrade` aren't used by the app.** Fixed. Surface Area says so; their messages name the dev entry.
- **F1-6 (minor): the CLI changelog's heading vs `PACKAGE_VERSION`.** Fixed. Decision 5 adds a `[4.2.0]` "retired" entry.
- **F1-7 (minor): leftover `shipline ui` text in `machine.mjs:218, 223` and `server.mjs:82, 87`.** Fixed. Added to Files to Touch.
- The dropped minor (`cli.yml` comments about `publish.yml`) is covered by the `cli.yml` line.

### Fresh review, round 2: minor only

All seven findings were checked in the plan and are fixed.

- **R2-1 (minor): three earlier passages still gave the old instructions** (Decision 2's publish-test line, Decision 3's first trigger bullet, the CHANGELOG row). Fixed: they point to the decisions. The decisions are renumbered 1–7 (in the log above, "Decision 7/8" now read 6/7).
- **R2-2 (minor): the CHANGELOG-heading test exists (`:430`) and pins 4.1.0.** Fixed: Decision 6 bumps it to 4.2.0 and checks the heading order.

Review finished: first reviewer 2 rounds (changes needed, then minor only), fresh reviewer 2 rounds (changes needed, then minor only).
