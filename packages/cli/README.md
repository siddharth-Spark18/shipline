# @forgeyard/shipline (internal)

Shipline's workflow, server and UI library. It is **not a product and not published**: the npm CLI is retired (4.0.0 was
its last npm release), and this package is private. The Shipline desktop app (`packages/desktop`) bundles it and imports
it by this name. See the [repo README](../../README.md) for Shipline itself.

## What is in it

- `src/`: the workflow install and update code (`install.mjs`, `upgrade.mjs`, `init.mjs`), the machine setup the app writes
  (`machine.mjs`), the project registry, the local server and its routes (`src/ui/`), and the template hashes.
- `templates/`: what "Commit workflow to repo" writes into a repo (`.shipline/`, `.claude/`, the `CLAUDE.md` block).
- `ui-dist/`: the built UI from `packages/ui` (gitignored; `node scripts/build-ui.mjs`).
- `scripts/`: the UI build, the size check, the test runner, `hash-templates.mjs`, and `dev-cli.mjs`.

## Tests and development

```bash
pnpm test:cli                  # from the repo root: every test (Node 22+)
node --test test/foo.test.mjs  # one file, from packages/cli
node scripts/run-tests.mjs hooks   # the non-UI subset that also runs on Node 18 and, for hook changes, on Windows
node scripts/hash-templates.mjs    # after changing anything under templates/: records the new template hashes
```

`scripts/dev-cli.mjs` runs `init`, `upgrade` and `ui` on their own, for the tests and local development only (it is not a
`bin` and not in the app):

```bash
node packages/cli/scripts/dev-cli.mjs init --dir <path> [--dry-run]
node packages/cli/scripts/dev-cli.mjs upgrade --dir <path> [--yes] [--dry-run] [--force]
node packages/cli/scripts/dev-cli.mjs ui --dir <path> [--port <n>] [--no-open] [--remote]
```

See [CONTRIBUTING](../../CONTRIBUTING.md), and the [changelog](CHANGELOG.md) for what changed in each release.
