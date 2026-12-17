#!/usr/bin/env node
// `pnpm desktop:dist`: builds the UI into the CLI package, deploys this package with its production dependencies (the CLI
// package included, ui-dist and all) into build/app, and has electron-builder make the universal macOS .dmg from there.
// The output is packages/desktop/dist. Run it on macOS. Node 22+.
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = path.resolve(here, '..');
const cli = path.resolve(pkg, '..', 'cli');

function run(cmd, args, cwd) {
  const r = spawnSync(cmd, args, { cwd, stdio: 'inherit' });
  if (r.error) {
    console.error(`Could not run ${cmd}: ${r.error.message}`);
    process.exit(1);
  }
  if (r.status !== 0) process.exit(r.status ?? 1);
}

run(process.execPath, [path.join(cli, 'scripts', 'build-ui.mjs')], cli);
const appDir = path.join(pkg, 'build', 'app');
rmSync(appDir, { recursive: true, force: true });
// --legacy: the deployed copy gets real files (not links into the workspace), which electron-builder needs.
// The target is absolute: pnpm runs from the workspace root, so a relative one would land there.
run('pnpm', ['--filter', '@shipline/desktop', 'deploy', '--legacy', '--prod', appDir], path.resolve(pkg, '..', '..'));
run('pnpm', ['exec', 'electron-builder', '--mac', '--universal', '--projectDir', 'build/app'], pkg);
