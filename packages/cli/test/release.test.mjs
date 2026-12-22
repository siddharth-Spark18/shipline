// Release guards that outlived the npm CLI (moved from publish.test.mjs in 4.2.0): the desktop release workflow, the package
// is private and no longer a published command, LICENSE and the changelog. Node 18+ (runs in test:hooks).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { CLI_ROOT } from './helpers.mjs';
import { PACKAGE_VERSION } from '../src/hashes.mjs';

const REPO = path.resolve(CLI_ROOT, '..', '..');
const pkg = JSON.parse(readFileSync(path.join(CLI_ROOT, 'package.json'), 'utf8'));

describe('package.json (the app\'s internal library, not a published CLI)', () => {
  test('private, no bin, no publishConfig, no prepack; files keep what the app bundles', () => {
    assert.equal(pkg.name, '@forgeyard/shipline');
    assert.equal(pkg.version, '4.2.0');
    assert.equal(pkg.private, true);
    assert.equal(pkg.bin, undefined);
    assert.equal(pkg.publishConfig, undefined);
    assert.equal(pkg.scripts.prepack, undefined);
    for (const f of ['src', 'templates', 'ui-dist', 'CHANGELOG.md', 'LICENSE']) assert.ok(pkg.files.includes(f), f);
    for (const f of ['bin', 'scripts', 'test']) assert.ok(!pkg.files.includes(f), `${f} never ships in the app`);
    assert.ok(!existsSync(path.join(CLI_ROOT, 'bin')), 'the shipline command is gone');
    assert.ok(!existsSync(path.join(REPO, '.github', 'workflows', 'publish.yml')), 'nothing publishes to npm');
    assert.deepEqual(Object.keys(pkg.dependencies || {}), [], 'no runtime dependencies');
  });

  test('the root workspace scripts filter on the new name (or the folder), never the old one', () => {
    const root = JSON.parse(readFileSync(path.join(REPO, 'package.json'), 'utf8'));
    for (const [name, script] of Object.entries(root.scripts || {})) {
      assert.ok(!/--filter[ =]shipline\b/.test(script), `${name}: ${script}`);
    }
  });

  test('the retired plugin and its marketplace entry are gone', () => {
    for (const f of ['packages/plugin', '.claude-plugin/marketplace.json', 'turbo.json']) {
      assert.ok(!existsSync(path.join(REPO, f)), `${f} was removed with the hub`);
    }
  });
});

describe('.github/workflows/desktop.yml (the app has its own tags)', () => {
  const yml = readFileSync(path.join(REPO, '.github', 'workflows', 'desktop.yml'), 'utf8');

  test('runs on v*.*.* tags only, and the tag must equal v + the desktop package version, before the build', () => {
    assert.match(yml, /on:\n\s+push:\n\s+tags:\n\s+- 'v\*\.\*\.\*'\n/);
    assert.doesNotMatch(yml, /- 'cli-v/);
    assert.match(yml, /packages\/desktop\/package\.json/);
    assert.match(yml, /\$\{GITHUB_REF_NAME\}" != "v\$\{version\}"/);
    assert.ok(yml.indexOf('Tag must match the desktop app version') < yml.indexOf('pnpm desktop:dist'));
  });

  test('the release is named "Shipline <version>" and gets the dmg; nothing publishes npm', () => {
    assert.match(yml, /--title "Shipline \$\{version\}"/);
    assert.match(yml, /gh release upload/);
    assert.doesNotMatch(yml, /npm publish/);
  });

  test('the desktop package version is 4.2.0 in this release', () => {
    const desktop = JSON.parse(readFileSync(path.join(REPO, 'packages', 'desktop', 'package.json'), 'utf8'));
    assert.equal(desktop.version, '4.2.0');
  });
});

describe('LICENSE and CHANGELOG.md', () => {
  test('MIT, 2026 Siddharth Paneri, at the repo root and in the package (same text)', () => {
    const root = readFileSync(path.join(REPO, 'LICENSE'), 'utf8');
    assert.match(root, /^MIT License\n/);
    assert.match(root, /Copyright \(c\) 2026 Siddharth Paneri/);
    assert.equal(readFileSync(path.join(CLI_ROOT, 'LICENSE'), 'utf8'), root);
  });

  test('CHANGELOG.md has a Keep a Changelog heading for this version, and none before 1.0.0', () => {
    const log = readFileSync(path.join(CLI_ROOT, 'CHANGELOG.md'), 'utf8');
    assert.match(log, /Keep a Changelog/);
    assert.ok(log.includes(`## [${PACKAGE_VERSION}] - `), `## [${PACKAGE_VERSION}]`);
    assert.equal(PACKAGE_VERSION, '4.2.0');
    assert.ok(log.indexOf('## [4.2.0] - ') < log.indexOf('## [4.1.0] - '), 'newest first');
    assert.ok(log.indexOf('## [4.1.0] - ') < log.indexOf('## [4.0.0] - '), 'newest first');
    assert.ok(log.indexOf('## [4.0.0] - ') < log.indexOf('## [3.1.0] - '), 'newest first');
    assert.ok(log.indexOf('## [2.2.0] - ') < log.indexOf('## [2.1.0] - '), 'newest first');
    assert.ok(log.indexOf('## [2.1.0] - ') < log.indexOf('## [2.0.0] - '), 'newest first');
    assert.ok(log.indexOf('## [2.0.0] - ') < log.indexOf('## [1.0.0] - '), 'newest first, 1.0.0 kept');
    assert.deepEqual([...log.matchAll(/^## \[(\d+\.\d+\.\d+)\]/gm)].map((m) => m[1]).filter((v) => v.startsWith('0.')), []);
  });
});
