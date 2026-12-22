# Contributing

The repo holds only the CLI product:

```
packages/cli   the npm package: bin, src (init, upgrade, uninstall, UI server), templates (what init installs), tests
packages/ui    the React app behind `shipline ui` (built into packages/cli/ui-dist)
docs/          plans and images
.github/       CI and the publish workflow
```

```bash
pnpm install            # the only native build is esbuild
pnpm build:ui           # builds packages/ui into packages/cli/ui-dist
pnpm test               # all CLI tests (Node 22+)
```

After changing anything under `packages/cli/templates/`, run `node packages/cli/scripts/hash-templates.mjs` to
record the new template hashes. When a rules template changes, also keep the old text's hash in
`packages/cli/src/known-stub-rules.mjs`, so `upgrade` can still tell an untouched copy from an edited one.

**CI** (`.github/workflows/cli.yml`) runs on pull requests only. It reports one required check, `ci`, over three jobs:
the full suite, the UI typecheck, format check, UI build and accessibility check on Ubuntu with Node 22; the hook
scripts on Node 18; and the desktop app's build and smoke test on macOS. Each is skipped when a PR doesn't touch what it
covers, and `ci` still passes. Windows and Node 26, which only the npm CLI needs, run in the publish workflow before a
CLI release. The publish workflow also requires the tag commit to be on `main` and its merged PR's `ci` check to have
succeeded.

**Releasing the desktop app.** Bump the version in `packages/desktop/package.json`, add a `## [<version>]` entry to
`packages/desktop/CHANGELOG.md`, merge, then push a tag `v<version>` (for example `v4.1.0`).
`.github/workflows/desktop.yml` checks that the tag equals `v` + the desktop package version, builds the .dmg, runs the
smoke test and attaches the .dmg to the GitHub Release "Shipline <version>". It never publishes npm.

**Releasing the CLI.** Bump the version in `packages/cli/package.json`, add a `## [<version>]` entry to
`packages/cli/CHANGELOG.md`, run the hash script, commit, then push a tag `cli-v<version>` (for example `cli-v4.1.0`).
`.github/workflows/publish.yml` checks that the tag matches the package version, that the CHANGELOG has the heading and
that the hashes are recorded, and publishes `@forgeyard/shipline` to npm through **trusted publishing** (GitHub's OIDC
identity, no npm token stored anywhere; the package's Settings → Trusted publishing on npmjs.com names this repo and
`publish.yml`). A version that is already on npm is skipped. 1.0.0 was published by hand to create the package, since
npm only accepts a trusted publisher for a package that already exists.

Design decisions, by product area, are in [`docs/decisions/`](docs/decisions/README.md). Plans for work in progress live in `docs/plans/` until their release ships, then their lasting decisions are folded into `docs/decisions/`.
