// `shipline upgrade` at 1.0 (docs/plans/shipline-1.0.md, item 3): the generic mechanism only (the version check, the
// refresh of unedited Shipline files by hash, --force, preview and apply). Every pre-1.0 migration is gone, and a repo
// set up with a pre-1.0 Shipline (or with no VERSION) is refused with nothing written. Runs the real bin on temp repos
// made by a fresh 1.0 init; an "older 1.x" file is simulated by writing other content and recording its hash in
// VERSION.files, as a previous release would have. Node 18+.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFileSync, chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BIN, CLI_ROOT, git, homeFor, makeRepo, removeDir, run, storeOf, tmpDir } from './helpers.mjs';
import { SETTINGS_KEY, START, canonicalSettingsPart } from '../src/hashes.mjs';
import { INTERFACE } from '../src/interface.mjs';
import { encodePath } from '../src/store.mjs';

const TEMPLATES_ROOT = path.join(CLI_ROOT, 'templates');
const PACKAGE_VERSION = JSON.parse(readFileSync(path.join(CLI_ROOT, 'package.json'), 'utf8')).version;
const sha = (data) => createHash('sha256').update(data).digest('hex');
const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;

const dirs = [];
after(() => dirs.forEach(removeDir));

// ---------- helpers ----------

const upgrade = (dir, ...flags) => run(process.execPath, [BIN, 'upgrade', '--dir', dir, ...flags], { cwd: dir });
const read = (dir, rel) => readFileSync(path.join(dir, rel), 'utf8');
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const version = (dir) => readJson(path.join(dir, '.shipline', 'bin', 'VERSION'));
const template = (to) =>
  readFileSync(path.join(TEMPLATES_ROOT, to.startsWith('.shipline/') ? 'shipline' : 'claude', to.replace(/^\.(shipline|claude)\//, '')));

// { relative path: sha256 } of every file under dir (skipping .git), plus symlinks and empty dirs as markers.
function tree(dir) {
  const out = {};
  if (!existsSync(dir)) return null;
  const walk = (d) => {
    const entries = readdirSync(d, { withFileTypes: true });
    if (!entries.length) out[path.relative(dir, d) + '/'] = 'dir';
    for (const e of entries) {
      if (e.name === '.git' && d === dir) continue;
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else out[path.relative(dir, full)] = lstatSync(full).isSymbolicLink() ? 'link' : sha(readFileSync(full));
    }
  };
  walk(dir);
  return out;
}

// Everything upgrade could touch: the working tree, the index, HEAD, and the store.
function snapshot(dir, { withGit = true } = {}) {
  return {
    files: tree(dir),
    store: tree(storeOf(dir)),
    index: withGit ? git(dir, 'status', '--porcelain', '--untracked-files=all') : null,
    head: withGit ? git(dir, 'rev-parse', 'HEAD') : null,
  };
}


// ---------- refusals ----------

// An older 1.x install with one unedited Shipline file to refresh (as a previous release would have left it).
function olderRepo() {
  const dir = makeRepo({ commitInit: true });
  dirs.push(dir);
  const old = '// stage.mjs from an older 1.x release\n';
  writeFileSync(path.join(dir, '.shipline/bin/stage.mjs'), old);
  const v = version(dir);
  v.files['.shipline/bin/stage.mjs'] = sha(old);
  writeFileSync(path.join(dir, '.shipline/bin/VERSION'), JSON.stringify(v, null, 2) + '\n');
  git(dir, 'commit', '-q', '-am', 'as an older 1.x left it');
  return dir;
}

describe('refusals', () => {
  test('a repo newer than the CLI is refused and nothing changes', () => {
    // Same interface as this CLI but a newer package, then a newer interface.
    for (const v of [{ package: '9.9.9', interface: INTERFACE }, { package: '1.0.0', interface: 99 }]) {
      const dir = makeRepo({ commitInit: true });
      dirs.push(dir);
      writeFileSync(path.join(dir, '.shipline', 'bin', 'VERSION'), JSON.stringify(v) + '\n');
      const before = snapshot(dir);
      const r = upgrade(dir, '--yes');
      assert.equal(r.code, 1, r.stdout);
      assert.match(r.stderr, new RegExp(`set up with Shipline ${v.package.replace(/\./g, '\\.')}, which is newer than this version \\(${PACKAGE_VERSION.replace(/\./g, '\\.')}\\)`));
      assert.match(r.stderr, /Update the Shipline app\. Nothing was changed/);
      assert.match(r.stderr, /Nothing was changed/);
      assert.deepEqual(snapshot(dir), before);
    }
  });

  // 1.0 plan, item 3: a repo whose VERSION package is below 1.0.0 (or that has no VERSION) starts over.
  test('a pre-1.0 repo (0.14.0, 0.6.0, no package, no VERSION) is refused with the update-the-workflow message; nothing is written', () => {
    const cases = [
      ['0.14.0', (d) => writeFileSync(path.join(d, '.shipline/bin/VERSION'), JSON.stringify({ package: '0.14.0', interface: 7, files: {} }) + '\n')],
      ['0.6.0', (d) => writeFileSync(path.join(d, '.shipline/bin/VERSION'), JSON.stringify({ package: '0.6.0', interface: 2 }) + '\n')],
      ['unknown version', (d) => writeFileSync(path.join(d, '.shipline/bin/VERSION'), JSON.stringify({ interface: 1 }) + '\n')],
      ['unknown version', (d) => rmSync(path.join(d, '.shipline/bin/VERSION'))],
      ['unknown version', (d) => writeFileSync(path.join(d, '.shipline/bin/VERSION'), 'not json\n')],
    ];
    for (const [shown, prepare] of cases) {
      const dir = makeRepo({ commitInit: true });
      dirs.push(dir);
      prepare(dir);
      // Something upgrade would otherwise refresh, so a refusal is the only reason nothing changes.
      writeFileSync(path.join(dir, '.shipline/bin/guard.mjs'), '// old guard\n');
      const before = snapshot(dir);
      for (const flags of [['--yes'], ['--yes', '--force'], ['--dry-run']]) {
        const r = upgrade(dir, ...flags);
        assert.equal(r.code, 1, `${shown} ${flags.join(' ')}: ${r.stdout}`);
        assert.equal(r.stdout, '', `${shown}: no preview`);
        assert.equal(
          r.stderr,
          `shipline: This repo was set up with a pre-1.0 Shipline (${shown}). Choose Update workflow… on All projects in the Shipline app; task data in ~/.shipline is kept. Nothing was changed.\n`,
        );
        assert.deepEqual(snapshot(dir), before, `${shown} ${flags.join(' ')}`);
      }
    }
  });

  test('no .shipline/ says to set the repo up first', () => {
    const dir = tmpDir();
    dirs.push(dir);
    const r = upgrade(dir, '--yes');
    assert.equal(r.code, 1);
    assert.match(r.stderr, /no \.shipline\/ found here\. Set the repo up first/);
    assert.deepEqual(readdirSync(dir), []);
  });

  test('a target that is not a directory is refused', () => {
    const dir = tmpDir();
    dirs.push(dir);
    const r = run(process.execPath, [BIN, 'upgrade', '--dir', path.join(dir, 'nope'), '--yes'], { cwd: dir });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /is not a directory/);
  });

  test('without a TTY and without --yes it refuses, and nothing is written', () => {
    const dir = olderRepo();
    const before = snapshot(dir);
    const r = upgrade(dir); // stdin is a pipe here, not a terminal
    assert.equal(r.code, 1);
    assert.match(r.stdout, /Shipline upgrade for /, 'the preview is still shown');
    assert.match(r.stderr, /not a terminal, so there is nobody to confirm\. Re-run with --yes to apply, or --dry-run to preview\./);
    assert.deepEqual(snapshot(dir), before);
  });
});

// ---------- already up to date ----------

describe('a fresh 1.0 install', () => {
  test('is "Already up to date." and nothing is written', () => {
    const dir = makeRepo({ commitInit: true });
    dirs.push(dir);
    const before = snapshot(dir);
    const r = upgrade(dir, '--yes');
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, 'Already up to date.\n');
    assert.deepEqual(snapshot(dir), before);
  });

  test('team additions outside Shipline\'s parts (other hooks, allow rules, CLAUDE.md text) are not edits', () => {
    const dir = makeRepo({ commitInit: true });
    dirs.push(dir);
    const sf = path.join(dir, '.claude', 'settings.json');
    const s = readJson(sf);
    s.permissions.allow.unshift('Bash(npm test:*)');
    s.hooks.PreToolUse.push({ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo team' }] });
    s.env = { FOO: '1' };
    writeFileSync(sf, JSON.stringify(s, null, 2));
    appendFileSync(path.join(dir, 'CLAUDE.md'), '\n## Team notes\nBe nice.\n');
    git(dir, 'commit', '-q', '-am', 'team edits');
    const r = upgrade(dir, '--yes');
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, 'Already up to date.\n');
  });
});

// Prepublish plan: VERSION.excluded lists Shipline agent paths the team doesn't have from Shipline (deselected,
// skipped, or their own file kept on a name clash). upgrade never adds, replaces or removes them, and keeps the list.
describe('VERSION.excluded', () => {
  // A fresh install where wireframe-proposer was left out (no UI, no file) and planner.md is the team's own (kept on a clash).
  function excludedRepo() {
    const dir = makeRepo();
    dirs.push(dir);
    writeFileSync(path.join(dir, '.claude/agents/planner.md'), '# Our own planner\n');
    const v = version(dir);
    delete v.files['.claude/agents/planner.md'];
    v.excluded = ['.claude/agents/planner.md', '.claude/agents/wireframe-proposer.md'];
    writeFileSync(path.join(dir, '.shipline/bin/VERSION'), JSON.stringify(v, null, 2) + '\n');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'shipline init (with exclusions)');
    return dir;
  }

  test('an excluded path is never added or replaced, even with --force: "Already up to date."', () => {
    const dir = excludedRepo();
    const before = snapshot(dir);
    for (const flags of [['--yes'], ['--yes', '--force']]) {
      const r = upgrade(dir, ...flags);
      assert.equal(r.code, 0, r.stderr);
      assert.equal(r.stdout, 'Already up to date.\n', flags.join(' '));
    }
    assert.deepEqual(snapshot(dir), before);
    assert.ok(!existsSync(path.join(dir, '.claude/agents/wireframe-proposer.md')));
    assert.equal(read(dir, '.claude/agents/planner.md'), '# Our own planner\n');
  });

  test('a real upgrade keeps excluded in the new VERSION and still skips those paths', () => {
    const dir = excludedRepo();
    const old = '// stage.mjs from an older release\n';
    writeFileSync(path.join(dir, '.shipline/bin/stage.mjs'), old);
    const v = version(dir);
    v.files['.shipline/bin/stage.mjs'] = sha(old);
    writeFileSync(path.join(dir, '.shipline/bin/VERSION'), JSON.stringify(v, null, 2) + '\n');
    const r = upgrade(dir, '--yes', '--force');
    assert.equal(r.code, 0, r.stderr);
    assert.ok(r.stdout.includes('  ~ replace  .shipline/bin/stage.mjs\n'), r.stdout);
    assert.ok(!r.stdout.includes('wireframe-proposer.md'), r.stdout);
    assert.ok(!r.stdout.includes('planner.md'), r.stdout);
    assert.equal(read(dir, '.claude/agents/planner.md'), '# Our own planner\n');
    assert.ok(!existsSync(path.join(dir, '.claude/agents/wireframe-proposer.md')));
    const after = version(dir);
    assert.deepEqual(after.excluded, ['.claude/agents/planner.md', '.claude/agents/wireframe-proposer.md']);
    assert.ok(!('.claude/agents/planner.md' in after.files));
    assert.ok(!('.claude/agents/wireframe-proposer.md' in after.files));
    assert.equal(after.files['.shipline/bin/stage.mjs'], sha(template('.shipline/bin/stage.mjs')));
  });

  test('an excluded path that a VERSION.files record still lists is not removed as "no longer shipped"', () => {
    const dir = excludedRepo();
    const v = version(dir);
    writeFileSync(path.join(dir, '.claude/agents/retired.md'), 'team agent\n');
    v.files['.claude/agents/retired.md'] = sha('team agent\n');
    v.excluded = [...v.excluded, '.claude/agents/retired.md'];
    writeFileSync(path.join(dir, '.shipline/bin/VERSION'), JSON.stringify(v, null, 2) + '\n');
    const r = upgrade(dir, '--yes');
    assert.equal(r.code, 0, r.stderr);
    assert.ok(!r.stdout.includes('remove   .claude/agents/retired.md'), r.stdout);
    assert.equal(read(dir, '.claude/agents/retired.md'), 'team agent\n');
  });

  test('a config.yml with skills is left alone by upgrade', () => {
    const dir = makeRepo();
    dirs.push(dir);
    const cfg = read(dir, '.shipline/config.yml').replace('skills: []', 'skills: [deploy]');
    writeFileSync(path.join(dir, '.shipline/config.yml'), cfg);
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'init');
    const r = upgrade(dir, '--yes', '--force');
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, 'Already up to date.\n');
    assert.equal(read(dir, '.shipline/config.yml'), cfg);
  });
});

// ---------- edited files ----------

describe('edited files', () => {
  test('an edited file is shown as a diff and skipped on every run; --force replaces it', () => {
    const dir = makeRepo({ commitInit: true });
    dirs.push(dir);
    appendFileSync(path.join(dir, '.claude/agents/planner.md'), '// team tweak\n');
    // An unedited file from an older 1.x (recorded in VERSION.files) next to it, so there is something to apply.
    const old = '// lib.mjs from an older 1.x release\n';
    writeFileSync(path.join(dir, '.shipline/bin/lib.mjs'), old);
    const v = version(dir);
    v.files['.shipline/bin/lib.mjs'] = sha(old);
    writeFileSync(path.join(dir, '.shipline/bin/VERSION'), JSON.stringify(v, null, 2) + '\n');
    const guard = read(dir, '.claude/agents/planner.md');

    const first = upgrade(dir, '--yes');
    assert.equal(first.code, 0, first.stderr);
    assert.ok(first.stdout.includes('  ! skip     .claude/agents/planner.md: edited by your team; use --force to replace. Changes it would get:'), first.stdout);
    assert.ok(first.stdout.includes('    - // team tweak'), 'the diff shows the team line going away');
    assert.ok(first.stdout.includes('  ~ replace  .shipline/bin/lib.mjs\n'), first.stdout);
    assert.ok(first.stdout.includes(`\nUpgraded to ${PACKAGE_VERSION} (interface ${INTERFACE}).\n`), first.stdout);
    assert.equal(read(dir, '.claude/agents/planner.md'), guard);
    assert.equal(read(dir, '.shipline/bin/lib.mjs'), template('.shipline/bin/lib.mjs').toString());
    assert.equal(version(dir).interface, INTERFACE);

    const second = upgrade(dir, '--yes');
    assert.equal(second.code, 0, second.stderr);
    assert.equal(second.stdout, 'Already up to date.\nSkipped (edited by your team; use --force to replace): .claude/agents/planner.md\n');
    assert.equal(read(dir, '.claude/agents/planner.md'), guard);

    const forced = upgrade(dir, '--yes', '--force');
    assert.equal(forced.code, 0, forced.stderr);
    assert.ok(forced.stdout.includes('  ~ replace  .claude/agents/planner.md (edited, --force)'), forced.stdout);
    assert.equal(read(dir, '.claude/agents/planner.md'), template('.claude/agents/planner.md').toString());
    assert.equal(version(dir).files['.claude/agents/planner.md'], sha(template('.claude/agents/planner.md')));
    assert.equal(upgrade(dir, '--yes').stdout, 'Already up to date.\n');
  });

  // Plan A, A4: the scripts in .shipline/bin/ are upgraded as one unit.
  describe('an edited .shipline/bin script', () => {
    function editedBinRepo() {
      const dir = makeRepo({ commitInit: true });
      dirs.push(dir);
      appendFileSync(path.join(dir, '.shipline/bin/lib.mjs'), '// team tweak\n');
      // An unedited older script next to it, so a mixed upgrade would have something to write.
      const old = '// stage.mjs from an older release\n';
      writeFileSync(path.join(dir, '.shipline/bin/stage.mjs'), old);
      const v = version(dir);
      v.files['.shipline/bin/stage.mjs'] = sha(old);
      writeFileSync(path.join(dir, '.shipline/bin/VERSION'), JSON.stringify(v, null, 2) + '\n');
      return dir;
    }

    test('--yes refuses with exit 1 and changes nothing', () => {
      const dir = editedBinRepo();
      const before = snapshot(dir);
      const r = upgrade(dir, '--yes');
      assert.equal(r.code, 1, r.stdout);
      assert.match(r.stderr, /\.shipline\/bin\/ has local edits \(lib\.mjs\)/);
      assert.match(r.stderr, /upgrade --force/);
      assert.ok(r.stderr.includes('    - // team tweak'), 'the diff is shown');
      assert.deepEqual(snapshot(dir), before);
    });

    test('--dry-run reports the same refusal', () => {
      const dir = editedBinRepo();
      const before = snapshot(dir);
      const r = upgrade(dir, '--dry-run');
      assert.equal(r.code, 1, r.stdout);
      assert.match(r.stderr, /has local edits \(lib\.mjs\)/);
      assert.deepEqual(snapshot(dir), before);
    });

    test('--force replaces every bin script', () => {
      const dir = editedBinRepo();
      const r = upgrade(dir, '--yes', '--force');
      assert.equal(r.code, 0, r.stderr);
      for (const f of ['lib', 'stage', 'guard', 'run-hook']) assert.equal(read(dir, `.shipline/bin/${f}.mjs`), template(`.shipline/bin/${f}.mjs`).toString(), f);
    });

    test('a team-added file in .shipline/bin/ does not count', () => {
      const dir = makeRepo({ commitInit: true });
      dirs.push(dir);
      writeFileSync(path.join(dir, '.shipline/bin/my-helper.mjs'), '// ours\n');
      const old = '// stage.mjs from an older release\n';
      writeFileSync(path.join(dir, '.shipline/bin/stage.mjs'), old);
      const v = version(dir);
      v.files['.shipline/bin/stage.mjs'] = sha(old);
      writeFileSync(path.join(dir, '.shipline/bin/VERSION'), JSON.stringify(v, null, 2) + '\n');
      const r = upgrade(dir, '--yes');
      assert.equal(r.code, 0, r.stderr);
      assert.equal(read(dir, '.shipline/bin/my-helper.mjs'), '// ours\n');
    });
  });

  test('with a VERSION.files record: an unedited older file is replaced, an edited one keeps its recorded hash', () => {
    const dir = makeRepo({ commitInit: true });
    dirs.push(dir);
    // As if a previous release had written different content for stage.mjs (and recorded its hash).
    const old = '// stage.mjs from an older release\n';
    writeFileSync(path.join(dir, '.shipline/bin/stage.mjs'), old);
    const v = version(dir);
    v.files['.shipline/bin/stage.mjs'] = sha(old);
    // And the team edited planner.md after init.
    appendFileSync(path.join(dir, '.claude/agents/planner.md'), '\nTeam rule.\n');
    writeFileSync(path.join(dir, '.shipline/bin/VERSION'), JSON.stringify(v, null, 2) + '\n');
    const recordedPlanner = v.files['.claude/agents/planner.md'];

    const r = upgrade(dir, '--yes');
    assert.equal(r.code, 0, r.stderr);
    assert.ok(r.stdout.includes('  ~ replace  .shipline/bin/stage.mjs\n'), r.stdout);
    assert.ok(r.stdout.includes('  ! skip     .claude/agents/planner.md: edited by your team'));
    assert.ok(!r.stdout.includes('Task data ->'), 'no task data migration at 1.0');
    assert.equal(read(dir, '.shipline/bin/stage.mjs'), template('.shipline/bin/stage.mjs').toString());
    assert.match(read(dir, '.claude/agents/planner.md'), /Team rule\.\n$/);
    const after = version(dir);
    assert.equal(after.files['.shipline/bin/stage.mjs'], sha(template('.shipline/bin/stage.mjs')));
    assert.equal(after.files['.claude/agents/planner.md'], recordedPlanner, 'the previous hash is kept, so the edit is seen again next time');

    const again = upgrade(dir, '--yes');
    assert.equal(again.stdout, 'Already up to date.\nSkipped (edited by your team; use --force to replace): .claude/agents/planner.md\n');
    const forced = upgrade(dir, '--yes', '--force');
    assert.equal(forced.code, 0, forced.stderr);
    assert.equal(read(dir, '.claude/agents/planner.md'), template('.claude/agents/planner.md').toString());
    assert.equal(version(dir).files['.claude/agents/planner.md'], sha(template('.claude/agents/planner.md')));
  });

  test('a recorded Shipline file this version no longer ships is removed when unedited, kept when edited', () => {
    const dir = makeRepo({ commitInit: true });
    dirs.push(dir);
    const v = version(dir);
    writeFileSync(path.join(dir, '.claude/agents/retired.md'), 'old agent\n');
    v.files['.claude/agents/retired.md'] = sha('old agent\n');
    writeFileSync(path.join(dir, '.claude/agents/retired-edited.md'), 'old agent, edited\n');
    v.files['.claude/agents/retired-edited.md'] = sha('old agent\n');
    writeFileSync(path.join(dir, '.shipline/bin/VERSION'), JSON.stringify(v, null, 2) + '\n');
    const r = upgrade(dir, '--yes');
    assert.equal(r.code, 0, r.stderr);
    assert.ok(r.stdout.includes('  - remove   .claude/agents/retired.md'), r.stdout);
    assert.ok(r.stdout.includes('  ! skip     .claude/agents/retired-edited.md: edited by your team (no longer shipped)'));
    assert.ok(!existsSync(path.join(dir, '.claude/agents/retired.md')));
    assert.ok(existsSync(path.join(dir, '.claude/agents/retired-edited.md')));
    const after = version(dir).files;
    assert.ok(!('.claude/agents/retired.md' in after));
    assert.equal(after['.claude/agents/retired-edited.md'], sha('old agent\n'));
  });

  test('settings.json: a team edit to a Shipline hook entry skips the whole virtual entry; --force restores it', () => {
    const dir = makeRepo({ commitInit: true });
    dirs.push(dir);
    const sf = path.join(dir, '.claude/settings.json');
    const s = readJson(sf);
    s.hooks.PreToolUse[0].matcher = 'Edit|Write';
    s.permissions.allow = s.permissions.allow.filter((x) => x !== 'Edit(~/.shipline/**)');
    s.hooks.Stop = [{ hooks: [{ type: 'command', command: 'echo team' }] }];
    writeFileSync(sf, JSON.stringify(s, null, 2) + '\n');
    const text = readFileSync(sf, 'utf8');
    const r = upgrade(dir, '--yes');
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /^Already up to date\.\nSkipped \(edited by your team; use --force to replace\): \.claude\/settings\.json \(Shipline hook entries and allow rules\)\n$/);
    assert.equal(readFileSync(sf, 'utf8'), text);

    const forced = upgrade(dir, '--yes', '--force');
    assert.equal(forced.code, 0, forced.stderr);
    assert.match(forced.stdout, /\.claude\/settings\.json \(hook entries, allow rules for ~\/\.shipline\): replace/);
    const after = readJson(sf);
    assert.equal(after.hooks.PreToolUse[0].matcher, readJson(path.join(TEMPLATES_ROOT, 'settings-hooks.json')).hooks.PreToolUse[0].matcher);
    assert.deepEqual(after.hooks.Stop, s.hooks.Stop, 'the team\'s own hook stays');
    assert.ok(after.permissions.allow.includes('Edit(~/.shipline/**)'));
    assert.equal(upgrade(dir, '--yes').stdout, 'Already up to date.\n');
  });

  test('CLAUDE.md: an edit inside the Shipline block is skipped with a diff; --force replaces only the block', () => {
    const dir = makeRepo({ commitInit: true });
    dirs.push(dir);
    const f = path.join(dir, 'CLAUDE.md');
    writeFileSync(f, '# Team\n\n' + readFileSync(f, 'utf8').replace('<!-- shipline:end -->', '- Team line inside the block.\n<!-- shipline:end -->') + '\nAfter.\n');
    const text = readFileSync(f, 'utf8');
    const r = upgrade(dir, '--yes');
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /Skipped \(edited by your team; use --force to replace\): CLAUDE\.md \(Shipline block\)/);
    assert.equal(readFileSync(f, 'utf8'), text);
    const forced = upgrade(dir, '--yes', '--force');
    assert.equal(forced.code, 0, forced.stderr);
    const md = readFileSync(f, 'utf8');
    assert.ok(!md.includes('Team line inside the block.'));
    assert.ok(md.startsWith('# Team\n\n<!-- shipline:start -->'));
    assert.ok(md.endsWith('\nAfter.\n'));
  });
});


// ---------- dry run ----------

describe('--dry-run', () => {
  test('shows the full preview, exits 0 and writes nothing (repo, index or store); -y does not override it', () => {
    const dir = olderRepo();
    const before = snapshot(dir);
    const r = upgrade(dir, '--dry-run');
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /~ replace {2}\.shipline\/bin\/stage\.mjs/);
    assert.ok(!r.stdout.includes('Config and workflows'), 'no config or workflow migration at 1.0');
    assert.ok(!r.stdout.includes('Task data ->'));
    assert.match(r.stdout, /\nDry run, nothing written\.\n$/);
    assert.deepEqual(snapshot(dir), before);
    assert.equal(upgrade(dir, '--dry-run', '-y').code, 0);
    assert.deepEqual(snapshot(dir), before);
  });
});

// ---------- a team-owned file stays the team's ----------

describe('team-owned files', () => {
  test('config.yml is never touched, even when it differs from the template', () => {
    const dir = olderRepo();
    const cfg = read(dir, '.shipline/config.yml').replace('stale_task_days: 14', 'stale_task_days: 30') + '\nteam_key: yes\n';
    writeFileSync(path.join(dir, '.shipline/config.yml'), cfg);
    const r = upgrade(dir, '--yes', '--force');
    assert.equal(r.code, 0, r.stderr);
    assert.equal(read(dir, '.shipline/config.yml'), cfg);
  });

  test('edited hook entries without Grep: left alone, with the warning that Read and Grep are not guarded', () => {
    const dir = makeRepo({ commitInit: true });
    dirs.push(dir);
    const sf = path.join(dir, '.claude', 'settings.json');
    const s = readJson(sf);
    s.hooks.PreToolUse[0].matcher = 'Edit|Write|MultiEdit|NotebookEdit|Bash|Read';
    writeFileSync(sf, JSON.stringify(s, null, 2) + '\n');
    // Something else to do, so the full preview (with its warnings) is printed.
    writeFileSync(path.join(dir, '.shipline/bin/stage.mjs'), '// older\n');
    const v = version(dir);
    v.files['.shipline/bin/stage.mjs'] = sha('// older\n');
    writeFileSync(path.join(dir, '.shipline/bin/VERSION'), JSON.stringify(v, null, 2) + '\n');
    const r = upgrade(dir, '--yes');
    assert.equal(r.code, 0, r.stderr);
    assert.ok(r.stdout.includes('  ! Your Shipline hook entries in .claude/settings.json were edited, so reading credential files (the Read and Grep tools) is not guarded. Add Read and Grep to the PreToolUse matcher to enable it.'), r.stdout);
    assert.equal(readJson(sf).hooks.PreToolUse[0].matcher, 'Edit|Write|MultiEdit|NotebookEdit|Bash|Read');
  });
});

// ---------- failure safety ----------

describe('a failure before VERSION is written', () => {
  test('while writing files: VERSION stays, the step is named', { skip: isRoot ? 'needs a non-root user' : process.platform === 'win32' && 'relies on POSIX file modes to make a write fail; no Windows test covers the failed-write path (its logic is platform-neutral)' }, () => {
    const dir = olderRepo();
    const stageFile = path.join(dir, '.shipline', 'bin', 'stage.mjs');
    const versionText = read(dir, '.shipline/bin/VERSION');
    chmodSync(stageFile, 0o444); // stage.mjs can't be replaced
    let r;
    try {
      r = upgrade(dir, '--yes');
    } finally {
      chmodSync(stageFile, 0o644);
    }
    assert.equal(r.code, 1, r.stdout);
    assert.match(r.stderr, /shipline: upgrade failed while writing files: /);
    assert.match(r.stderr, /\.shipline\/bin\/VERSION was not rewritten, so the repo still reports its old version\./);
    assert.equal(read(dir, '.shipline/bin/VERSION'), versionText);
    assert.equal(git(dir, 'diff', '--cached', '--name-only'), '');
  });
});

// Trust plan, F and Files to Touch: the optional CI workflow is updated only when the repo has it and it is
// Shipline's unedited copy; upgrade never adds it.
describe('the CI workflow (.github/workflows/shipline.yml)', () => {
  const CI = '.github/workflows/shipline.yml';
  // 3.0 no longer ships the file: upgrade never adds it, and a copy it did not write is left alone (its removal, when
  // unedited, is covered in upgrade-3.test.mjs).

  // A fresh install with `content` as the file and `recorded` as its VERSION hash (when given).
  function ciRepo(content, recorded) {
    const dir = makeRepo({ commitInit: true });
    dirs.push(dir);
    mkdirSync(path.join(dir, '.github', 'workflows'), { recursive: true });
    writeFileSync(path.join(dir, CI), content);
    if (recorded !== undefined) {
      const v = version(dir);
      v.files[CI] = recorded;
      writeFileSync(path.join(dir, '.shipline/bin/VERSION'), JSON.stringify(v, null, 2) + '\n');
    }
    return dir;
  }

  test('absent: never added, even with --force', () => {
    const dir = makeRepo({ commitInit: true });
    dirs.push(dir);
    const old = '// stage.mjs from an older release\n';
    writeFileSync(path.join(dir, '.shipline/bin/stage.mjs'), old);
    const v = version(dir);
    v.files['.shipline/bin/stage.mjs'] = sha(old);
    writeFileSync(path.join(dir, '.shipline/bin/VERSION'), JSON.stringify(v, null, 2) + '\n');
    for (const flags of [['--yes'], ['--yes', '--force']]) {
      const r = upgrade(dir, ...flags);
      assert.equal(r.code, 0, r.stderr);
      assert.ok(!r.stdout.includes(CI), r.stdout);
    }
    assert.ok(!existsSync(path.join(dir, '.github')));
    assert.ok(!(CI in version(dir).files));
  });

  test('the team\'s own file with that name (not recorded, not a known Shipline copy) is left alone, even with --force', () => {
    const own = 'name: Our own shipline job\non: push\n';
    const dir = ciRepo(own);
    for (const flags of [['--yes'], ['--yes', '--force']]) {
      const r = upgrade(dir, ...flags);
      assert.equal(r.code, 0, r.stderr);
      assert.equal(r.stdout, 'Already up to date.\n', flags.join(' '));
    }
    assert.equal(read(dir, CI), own);
    assert.ok(!(CI in version(dir).files));
  });
});


// Setup polish plan, item 9: 1.1.0 keeps the 1.0.0 hashes, so an install 1.0.0 left gets the new /shipline-setup
// skill when the team didn't edit it. The fixture is the skill exactly as 1.0.0 shipped it (git 43667bb).
describe('from a 1.0.0 install: the shipline-setup skill', () => {
  const SKILL = '.claude/skills/shipline-setup/SKILL.md';
  const OLD = readFileSync(path.join(CLI_ROOT, 'test', 'fixtures', 'upgrade-1.0.0', 'shipline-setup-SKILL.md'), 'utf8').replace(/\r\n/g, '\n');

  // A fresh install turned back into what 1.0.0 left: the old skill, VERSION package 1.0.0 (and, with
  // record: false, no VERSION.files entry for the skill, so only known-hashes.json can tell it is unedited).
  function repo10({ record = true, text = OLD } = {}) {
    const dir = makeRepo({ commitInit: true });
    dirs.push(dir);
    writeFileSync(path.join(dir, SKILL), text);
    const v = version(dir);
    v.package = '1.0.0';
    if (record) v.files[SKILL] = sha(OLD);
    else delete v.files[SKILL];
    writeFileSync(path.join(dir, '.shipline/bin/VERSION'), JSON.stringify(v, null, 2) + '\n');
    git(dir, 'commit', '-q', '-am', 'as 1.0.0 left it');
    return dir;
  }

  test('the fixture is the 1.0.0 text known-hashes.json records', () => {
    assert.equal(sha(OLD), 'dada383a26cf8d85288156129d53c3b684455bea529fa78c314c299667cc3c39');
  });

  for (const record of [true, false]) {
    test(`unedited (${record ? 'recorded in VERSION.files' : 'no VERSION.files entry: known-hashes.json decides'}): replaced with the current skill`, () => {
      const dir = repo10({ record });
      const r = upgrade(dir, '--yes');
      assert.equal(r.code, 0, r.stderr);
      assert.ok(r.stdout.includes(`  ~ replace  ${SKILL}\n`), r.stdout);
      assert.ok(r.stdout.includes(`\nUpgraded to ${PACKAGE_VERSION} (interface ${INTERFACE}).\n`), r.stdout);
      assert.equal(read(dir, SKILL), template(SKILL).toString());
      assert.match(read(dir, SKILL), /\*\*Guardrails:\*\*/);
      const v = version(dir);
      assert.equal(v.package, PACKAGE_VERSION);
      assert.equal(v.files[SKILL], sha(template(SKILL)));
      assert.equal(upgrade(dir, '--yes').stdout, 'Already up to date.\n');
    });
  }

  test('edited by the team: skipped with a diff, and kept', () => {
    const edited = `${OLD}\nTeam note.\n`;
    const dir = repo10({ text: edited });
    const r = upgrade(dir, '--yes');
    assert.equal(r.code, 0, r.stderr);
    assert.ok(r.stdout.includes(`  ! skip     ${SKILL}: edited by your team; use --force to replace.`), r.stdout);
    assert.equal(read(dir, SKILL), edited);
  });
});

// ---------- per-file conflicts and .shipline-new side files (Plan E, E6) ----------

describe('edited files: per-file choices and .shipline-new', () => {
  // A repo with two edited agents and one unedited older script (so there is something to apply).
  function conflictRepo() {
    const dir = makeRepo({ commitInit: true });
    dirs.push(dir);
    appendFileSync(path.join(dir, '.claude/agents/planner.md'), '// team tweak\n');
    appendFileSync(path.join(dir, '.claude/agents/builder.md'), '// builder tweak\n');
    const old = '// lib.mjs from an older 1.x release\n';
    writeFileSync(path.join(dir, '.shipline/bin/lib.mjs'), old);
    const v = version(dir);
    v.files['.shipline/bin/lib.mjs'] = sha(old);
    writeFileSync(path.join(dir, '.shipline/bin/VERSION'), JSON.stringify(v, null, 2) + '\n');
    return dir;
  }

  // runUpgrade in this process, with a terminal-like stdin and scripted answers. Returns { code, stdout, asked }.
  async function interactive(dir, answers, opts = {}) {
    const { runUpgrade } = await import('../src/upgrade.mjs');
    const asked = [];
    const ask = async (q) => {
      asked.push(q);
      if (!answers.length) throw new Error(`unexpected question: ${q}`);
      return answers.shift();
    };
    const had = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
    Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true, writable: true });
    const out = [];
    const log = console.log;
    console.log = (...a) => out.push(a.join(' '));
    let code;
    try {
      code = await runUpgrade({ target: dir, ask, ...opts });
    } finally {
      console.log = log;
      if (had) Object.defineProperty(process.stdin, 'isTTY', had);
      else delete process.stdin.isTTY;
    }
    return { code, stdout: out.join('\n'), asked };
  }

  test('--yes: every edited file gets <file>.shipline-new with the new version; the edit stays and keeps its recorded hash', () => {
    const dir = conflictRepo();
    const recorded = version(dir).files['.claude/agents/planner.md'];
    const planner = read(dir, '.claude/agents/planner.md');
    const r = upgrade(dir, '--yes');
    assert.equal(r.code, 0, r.stderr);
    assert.equal(read(dir, '.claude/agents/planner.md'), planner);
    assert.equal(read(dir, '.claude/agents/planner.md.shipline-new'), template('.claude/agents/planner.md').toString());
    assert.equal(read(dir, '.claude/agents/builder.md.shipline-new'), template('.claude/agents/builder.md').toString());
    assert.equal(version(dir).files['.claude/agents/planner.md'], recorded, 'still seen as edited next time');
    assert.ok(!('.claude/agents/planner.md.shipline-new' in version(dir).files));
    assert.match(r.stdout, /Merge these by hand, then delete the \.shipline-new files:\n {2}\.claude\/agents\/builder\.md\.shipline-new\n {2}\.claude\/agents\/planner\.md\.shipline-new/);
    assert.match(r.stdout, /\+ new {6}\.claude\/agents\/planner\.md\.shipline-new/);
  });

  test('--dry-run with --yes lists the side files it would write; without --yes it lists the questions; nothing is written', () => {
    const dir = conflictRepo();
    const before = snapshot(dir);
    const y = upgrade(dir, '--yes', '--dry-run');
    assert.match(y.stdout, /Edited files\n {2}\+ new {6}\.claude\/agents\/builder\.md\.shipline-new/);
    const n = upgrade(dir, '--dry-run');
    assert.match(n.stdout, /\? \.claude\/agents\/planner\.md: you would be asked: keep mine, replace, write \.shipline-new, or show the diff/);
    assert.deepEqual(snapshot(dir), before);
  });

  test('in a terminal each file is asked about: keep, replace (after showing the diff), and the final confirm', async () => {
    const dir = conflictRepo();
    const planner = read(dir, '.claude/agents/planner.md');
    const recorded = version(dir).files['.claude/agents/planner.md'];
    // Files are asked in template order: builder.md, then planner.md.
    const r = await interactive(dir, ['d', 'r', 'k', 'y']);
    assert.equal(r.code, 0, r.stdout);
    assert.equal(r.asked.length, 4);
    assert.match(r.asked[0], /\[k\]eep mine/);
    assert.ok(r.stdout.includes('    - // builder tweak'), 'show diff printed it');
    assert.equal(read(dir, '.claude/agents/builder.md'), template('.claude/agents/builder.md').toString());
    assert.equal(version(dir).files['.claude/agents/builder.md'], sha(template('.claude/agents/builder.md')), 'a replaced file records the new hash');
    assert.equal(read(dir, '.claude/agents/planner.md'), planner);
    assert.equal(version(dir).files['.claude/agents/planner.md'], recorded);
    assert.ok(!existsSync(path.join(dir, '.claude/agents/planner.md.shipline-new')));
    assert.ok(!existsSync(path.join(dir, '.claude/agents/builder.md.shipline-new')));
  });

  test('"write .shipline-new" in a terminal, and nothing is written when the final confirm is declined', async () => {
    const dir = conflictRepo();
    const declined = await interactive(dir, ['r', 'r', 'n']);
    assert.equal(declined.code, 1);
    assert.ok(!existsSync(path.join(dir, '.claude/agents/planner.md.shipline-new')));
    assert.match(read(dir, '.claude/agents/planner.md'), /team tweak/);
    const r = await interactive(dir, ['n', 'k', 'y']);
    assert.equal(r.code, 0, r.stdout);
    assert.equal(read(dir, '.claude/agents/builder.md.shipline-new'), template('.claude/agents/builder.md').toString());
    assert.ok(!existsSync(path.join(dir, '.claude/agents/planner.md.shipline-new')));
  });

  test('upgrade --all style (perFile: false): no per-file questions, side files, only the final confirm', async () => {
    const dir = conflictRepo();
    const r = await interactive(dir, ['y'], { perFile: false });
    assert.equal(r.code, 0, r.stdout);
    assert.equal(r.asked.length, 1);
    assert.ok(existsSync(path.join(dir, '.claude/agents/planner.md.shipline-new')));
  });

  test('--force still replaces every edited file and writes no side files', () => {
    const dir = conflictRepo();
    const r = upgrade(dir, '--yes', '--force');
    assert.equal(r.code, 0, r.stderr);
    assert.equal(read(dir, '.claude/agents/planner.md'), template('.claude/agents/planner.md').toString());
    assert.ok(!existsSync(path.join(dir, '.claude/agents/planner.md.shipline-new')));
  });

  test('an edited file that is no longer shipped: --yes keeps it; in a terminal Delete removes it and drops its record', async () => {
    const make = () => {
      const dir = conflictRepo();
      writeFileSync(path.join(dir, '.claude/agents/retired-edited.md'), 'old agent, edited\n');
      const v = version(dir);
      v.files['.claude/agents/retired-edited.md'] = sha('old agent\n');
      writeFileSync(path.join(dir, '.shipline/bin/VERSION'), JSON.stringify(v, null, 2) + '\n');
      return dir;
    };
    const kept = make();
    const y = upgrade(kept, '--yes');
    assert.equal(y.code, 0, y.stderr);
    assert.match(y.stdout, /= keep {5}\.claude\/agents\/retired-edited\.md/);
    assert.ok(existsSync(path.join(kept, '.claude/agents/retired-edited.md')));
    assert.ok(!existsSync(path.join(kept, '.claude/agents/retired-edited.md.shipline-new')));

    const dir = make();
    const r = await interactive(dir, ['k', 'k', 'd', 'y']);
    assert.equal(r.code, 0, r.stdout);
    assert.ok(!existsSync(path.join(dir, '.claude/agents/retired-edited.md')));
    assert.ok(!('.claude/agents/retired-edited.md' in version(dir).files));
  });

  test('the CLAUDE.md block and settings.json hook entries keep the old behaviour: skipped, no side files', () => {
    const dir = conflictRepo();
    const md = read(dir, 'CLAUDE.md');
    writeFileSync(path.join(dir, 'CLAUDE.md'), md.replace(START, `${START}\nteam edit inside the block`));
    const r = upgrade(dir, '--yes');
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /! skip {5}CLAUDE\.md \(Shipline block\)/);
    assert.ok(!existsSync(path.join(dir, 'CLAUDE.md.shipline-new')));
    assert.ok(!existsSync(path.join(dir, '.claude/settings.json.shipline-new')));
  });

  test('an upgrade from interface 1 brings this checkout\'s old-key tasks into the new store', () => {
    const dir = makeRepo({ commitInit: true });
    dirs.push(dir);
    const real = realpathSync(dir);
    const v = version(dir);
    v.interface = 1;
    writeFileSync(path.join(dir, '.shipline/bin/VERSION'), JSON.stringify(v, null, 2) + '\n');
    const old = path.join(homeFor(dir), 'projects', encodePath(real));
    mkdirSync(path.join(old, 'tasks', 'kept-task'), { recursive: true });
    writeFileSync(path.join(old, 'tasks', 'kept-task', 'manifest.json'), '{}');
    writeFileSync(path.join(old, 'repo.json'), JSON.stringify({ root: real }));
    const r = upgrade(dir, '--yes');
    assert.equal(r.code, 0, r.stderr);
    assert.equal(version(dir).interface, INTERFACE);
    assert.ok(existsSync(path.join(storeOf(dir), 'tasks', 'kept-task', 'manifest.json')));
    assert.ok(!existsSync(old), 'the old folder was renamed away, not left in place');
  });
});

// 4.2.0: rules.md written for the nine-step path is replaced when unedited and merged (marked "(review)") when edited.
describe('rules.md of a repo from before 4.2.0', () => {
  const RULES = '.claude/skills/shipline-workflow/rules.md';
  const released = (v) => readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'released', `rules-${v}.md`), 'utf8');
  const headings = (text) => [...text.matchAll(/^## (.+)$/gm)].map((m) => m[1]);

  // A repo as 4.1.0 (or 3.0.0) left it: this version's files, but rules.md is the old text and VERSION says so.
  function repoWith(oldText, from, recorded = true) {
    const dir = makeRepo({ commitInit: true });
    dirs.push(dir);
    writeFileSync(path.join(dir, RULES), oldText);
    const v = version(dir);
    v.package = from;
    if (recorded) v.files[RULES] = sha(released(from === '3.0.0' ? '3.0.0' : '3.1.0'));
    else delete v.files[RULES];
    writeFileSync(path.join(dir, '.shipline/bin/VERSION'), JSON.stringify(v, null, 2) + '\n');
    git(dir, 'commit', '-q', '-am', `as ${from} left it`);
    return dir;
  }

  test('unedited: replaced by the new rules.md, nothing merged, nothing to review', () => {
    const dir = repoWith(released('3.1.0'), '4.1.0');
    const r = upgrade(dir, '--yes');
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /~ replace {2}\.claude\/skills\/shipline-workflow\/rules\.md\n/);
    assert.ok(!/merged with your edits/.test(r.stdout));
    assert.equal(sha(read(dir, RULES)), sha(template(RULES)), 'exactly the shipped file');
    assert.deepEqual(headings(read(dir, RULES)), ['Understand', 'Plan', 'Build', 'Verify', 'Commit & PR', 'PR follow-up']);
    assert.equal(version(dir).files[RULES], sha(template(RULES)));
  });

  test('edited: merged with (review) markers, the result says so, VERSION records the shipped hash, and a second upgrade changes nothing', () => {
    const edited = released('3.1.0').replace(/(## Build\n\n)/, '$1- TEAM RULE: run the linter first.\n').replace(/(## Self-review\n\n)/, '$1- TEAM RULE: check the changelog.\n');
    const dir = repoWith(edited, '4.1.0');
    const r = upgrade(dir, '--yes');
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /~ replace {2}\.claude\/skills\/shipline-workflow\/rules\.md: merged with your edits; look for \(review\)/);
    assert.match(r.stdout, /rules\.md: merged with your edits; look for \(review\) in \.claude\/skills\/shipline-workflow\/rules\.md/);
    const text = read(dir, RULES);
    assert.deepEqual(headings(text).slice(0, 6), ['Understand', 'Plan', 'Build', 'Verify', 'Commit & PR', 'PR follow-up']);
    assert.ok(text.includes('- TEAM RULE: run the linter first.') && text.includes('### New in 4.2.0 (review)'));
    assert.ok(text.includes('### From your old rules (review)\n\n- TEAM RULE: check the changelog.'));
    assert.equal(version(dir).files[RULES], sha(template(RULES)), 'recorded by the shipped file\'s hash, so it counts as edited from now on');
    const again = upgrade(dir, '--yes');
    assert.equal(again.code, 0, again.stderr);
    assert.match(again.stdout, /^Already up to date\.\n/);
    assert.equal(read(dir, RULES), text, 'not merged twice');
  });

  test('a repo from 3.0.0 is merged against the 3.0.0 text (the recorded hash picks it)', () => {
    const edited = released('3.0.0').replace(/(## Verify\n\n)/, '$1- V30 EDIT\n');
    const dir = repoWith(edited, '3.0.0');
    const r = upgrade(dir, '--yes');
    assert.equal(r.code, 0, r.stderr);
    const text = read(dir, RULES);
    assert.ok(/## Verify\n\n- V30 EDIT\n/.test(text));
    assert.ok(text.includes('### New in 4.2.0 (review)'));
    assert.ok(!text.includes('## Test'));
  });

  test('--dry-run shows the merge and writes nothing', () => {
    const dir = repoWith(released('3.1.0').replace(/(## Plan\n\n)/, '$1- PLAN EDIT\n'), '4.1.0');
    const before = snapshot(dir);
    const r = upgrade(dir, '--dry-run');
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /merged with your edits; look for \(review\)/);
    assert.deepEqual(snapshot(dir), before);
  });
});
