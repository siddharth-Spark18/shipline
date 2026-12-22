# Contributing

The repo holds the Shipline desktop app and the library behind it:

```
packages/cli       the app's internal library (private; the npm CLI is retired): src (workflow install and upgrade, UI server), templates (what "Commit workflow to repo" writes), tests
packages/ui        the React app (built into packages/cli/ui-dist)
packages/desktop   the Electron app
docs/              guides, plans and decisions
.github/           CI and the desktop release workflow
```

```bash
pnpm install            # the only native build is esbuild
pnpm build:ui           # builds packages/ui into packages/cli/ui-dist
pnpm test               # all tests (Node 22+)
```

After changing anything under `packages/cli/templates/`, run `node packages/cli/scripts/hash-templates.mjs` to
record the new template hashes. When a rules template changes, also keep the old text's hash in
`packages/cli/src/known-stub-rules.mjs`, so `upgrade` can still tell an untouched copy from an edited one.

**CI** (`.github/workflows/cli.yml`) runs on pull requests only. It reports one required check, `ci`, over four jobs:
the full suite, the UI typecheck, format check, UI build and accessibility check on Ubuntu with Node 22; the hook
scripts on Node 18; the same hook-script tests on Windows (only when a PR changes the hook scripts or what writes or
tests them); and the desktop app's build and smoke test on macOS. Each is skipped when a PR doesn't touch what it
covers, and `ci` still passes.

**Releasing the desktop app.** Bump the version in `packages/desktop/package.json`, add a `## [<version>]` entry to
`packages/desktop/CHANGELOG.md`, merge, then push a tag `v<version>` (for example `v4.1.0`).
`.github/workflows/desktop.yml` checks that the tag equals `v` + the desktop package version, builds the .dmg, runs the
smoke test and attaches the .dmg to the GitHub Release "Shipline <version>". It never publishes npm.

Design decisions, by product area, are in [`docs/decisions/`](docs/decisions/README.md). Plans for work in progress live in `docs/plans/` until their release ships, then their lasting decisions are folded into `docs/decisions/`.
