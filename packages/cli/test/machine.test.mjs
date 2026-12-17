// The machine setup (src/machine.mjs): the folder the desktop app writes ($SHIPLINE_HOME/machine/), the hook and stage wrappers
// (with SHIPLINE_HOME, and a space in the path as in "Application Support"), the list of repos, a repo's machine data and the
// terminal toggle. Node 22+.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { IS_WIN, git, makeRepo, removeDir, tmpDir } from './helpers.mjs';
import {
  LOCAL_SETTINGS,
  MARKETPLACE_NAME,
  PLUGIN_ID,
  addMachineRepo,
  applyTerminal,
  findMachineRepo,
  machinePaths,
  materializeMachineSetup,
  planTerminal,
  readMachineData,
  readMachineRepos,
  refreshMachineData,
  removeMachineRepo,
  renderSettings,
  renderSystemPrompt,
  setMachineCommands,
  terminalApplied,
  touchMachineRepo,
} from '../src/machine.mjs';

const [major] = process.versions.node.split('.').map(Number);
const skip = IS_WIN ? 'macOS only (sh wrappers)' : major < 22 ? 'Node 22+' : false;

describe('the machine setup', { skip }, () => {
  let base;
  let home;
  let repo;
  let savedHome;
  const savedEnv = {};

  before(() => {
    base = tmpDir('shipline-machine-');
    // No global git ignore (a developer's own may already ignore .claude/settings.local.json): the toggle then plans the exclude.
    for (const [k, v] of Object.entries({ GIT_CONFIG_GLOBAL: path.join(base, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', XDG_CONFIG_HOME: path.join(base, 'xdg') })) {
      savedEnv[k] = process.env[k];
      process.env[k] = v;
    }
    writeFileSync(path.join(base, 'gitconfig'), '');
    // A data folder with a space in its path, as the app's ~/Library/Application Support/Shipline has.
    home = path.join(base, 'Application Support', 'Shipline');
    mkdirSync(home, { recursive: true });
    savedHome = process.env.SHIPLINE_HOME;
    process.env.SHIPLINE_HOME = home;
    repo = path.join(base, 'a repo');
    mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'config', 'user.name', 'T');
    git(repo, 'config', 'user.email', 't@example.com');
    writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }));
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'init');
  });
  after(() => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    process.env.SHIPLINE_HOME = savedHome;
    removeDir(base);
  });

  test('materialize writes the machine folder, with the user files kept on a second run', () => {
    const p = materializeMachineSetup({ runtime: process.execPath });
    assert.equal(p.dir, path.join(home, 'machine'));
    for (const f of [p.config, p.rules, p.settings, p.systemPrompt, p.marketplaceFile, p.version, p.runHook, p.stage]) assert.ok(existsSync(f), f);
    assert.ok(existsSync(path.join(p.bin, 'lib.mjs')));
    assert.ok(existsSync(path.join(p.plugin, '.claude-plugin', 'plugin.json')));
    assert.ok(statSync(p.runHook).mode & 0o100);
    assert.equal(JSON.parse(readFileSync(p.marketplaceFile, 'utf8')).name, MARKETPLACE_NAME);
    assert.match(readFileSync(p.config, 'utf8'), /plans_dir: false/);
    writeFileSync(p.config, '# mine\nplans_dir: false\n');
    writeFileSync(p.rules, '# my rules\n');
    materializeMachineSetup({ runtime: process.execPath });
    assert.equal(readFileSync(p.config, 'utf8'), '# mine\nplans_dir: false\n');
    assert.equal(readFileSync(p.rules, 'utf8'), '# my rules\n');
  });

  test('the wrappers export SHIPLINE_HOME and quote every path (single quotes, a quote in a path)', () => {
    const p = machinePaths();
    for (const [file, script] of [[p.runHook, 'run-hook.mjs'], [p.stage, 'stage.mjs']]) {
      const text = readFileSync(file, 'utf8');
      assert.match(text, /^#!\/bin\/sh\n/);
      assert.ok(text.includes(`ELECTRON_RUN_AS_NODE=1 SHIPLINE_MACHINE=1 SHIPLINE_HOME='${home}' exec "$APP" '${path.join(p.bin, script)}' "$@"`), text);
      assert.ok(text.includes(`APP='${process.execPath}'`));
    }
    // An apostrophe in a path is escaped for sh.
    const odd = path.join(base, "it's here", 'Shipline');
    mkdirSync(odd, { recursive: true });
    process.env.SHIPLINE_HOME = odd;
    try {
      materializeMachineSetup({ runtime: process.execPath });
      assert.ok(readFileSync(machinePaths().runHook, 'utf8').includes(`SHIPLINE_HOME='${path.join(base, "it'\\''s here", 'Shipline')}'`));
      const r = spawnSync(machinePaths().runHook, ['session-start'], { cwd: repo, input: JSON.stringify({ session_id: 's' }), encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
      assert.ok(!r.stdout.includes('crashed'), r.stdout);
    } finally {
      process.env.SHIPLINE_HOME = home;
      materializeMachineSetup({ runtime: process.execPath });
    }
  });

  test('a hook runs end to end through the wrapper in a data folder with a space, and finds the app\'s store', () => {
    const env = { ...process.env };
    delete env.SHIPLINE_HOME; // the wrapper must supply it
    for (const k of ['CLAUDE_PROJECT_DIR', 'SHIPLINE_SESSION', 'CLAUDE_ENV_FILE']) delete env[k];
    const r = spawnSync(machinePaths().runHook, ['session-start'], { cwd: repo, env, input: JSON.stringify({ session_id: 'abc' }), encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.match(out.hookSpecificOutput.additionalContext, /Session id: abc/);
    assert.ok(existsSync(path.join(home, 'projects')), 'the store is under the app data folder');
    assert.equal(readdirSync(path.join(home, 'projects')).length > 0, true);
    // The stage wrapper too.
    const s = spawnSync(machinePaths().stage, ['status'], { cwd: repo, env: { ...env, SHIPLINE_SESSION: 'abc' }, encoding: 'utf8' });
    assert.ok(s.status === 0 || s.status === 1, s.stderr);
    assert.ok(!/ENOENT|Cannot find module/.test(s.stderr), s.stderr);
  });

  test('a missing runtime: the hook wrapper says so and exits 0; the stage wrapper exits 1', () => {
    const gone = path.join(base, 'gone', 'Shipline');
    materializeMachineSetup({ runtime: gone });
    try {
      const h = spawnSync(machinePaths().runHook, ['session-start'], { cwd: repo, input: '{}', encoding: 'utf8' });
      assert.equal(h.status, 0);
      assert.match(JSON.parse(h.stdout).systemMessage, /app is missing/);
      const s = spawnSync(machinePaths().stage, ['status'], { cwd: repo, encoding: 'utf8' });
      assert.equal(s.status, 1);
      assert.match(s.stderr, /app is missing/);
    } finally {
      materializeMachineSetup({ runtime: process.execPath });
    }
  });

  test('the settings call the quoted wrapper, and the stage allow rule and the store rules name the app data folder', () => {
    const p = machinePaths();
    const s = renderSettings();
    for (const entries of Object.values(s.hooks))
      for (const e of entries) for (const h of e.hooks) assert.ok(h.command.startsWith(`'${p.runHook}' `), h.command);
    assert.ok(s.permissions.allow.includes(`Bash('${p.stage}':*)`));
    const rel = path.relative(process.env.HOME, home);
    const rule = rel.startsWith('..') ? `/${home}` : `~/${rel}`;
    assert.ok(s.permissions.allow.includes(`Read(${rule}/**)`), JSON.stringify(s.permissions.allow));
    assert.ok(s.permissions.allow.includes(`Edit(${rule}/**)`));
    assert.ok(!renderSystemPrompt().includes('~/.shipline'));
  });

  test('repos.json: add, touch, find, remove; the entry carries the git group', () => {
    assert.deepEqual(readMachineRepos(), []);
    const e = addMachineRepo(repo);
    assert.equal(e.root, git(repo, 'rev-parse', '--show-toplevel'));
    assert.ok(findMachineRepo(e.id));
    const before = e.lastOpenedAt;
    const t = touchMachineRepo(e.id);
    assert.ok(t.lastOpenedAt >= before);
    assert.equal(readMachineRepos().length, 1);
    assert.equal(JSON.parse(readFileSync(machinePaths().repos, 'utf8')).version, 1);
    assert.equal(removeMachineRepo(e.id), true);
    assert.equal(removeMachineRepo(e.id), false);
    assert.deepEqual(readMachineRepos(), []);
  });

  test('machine.json: detected commands first, then edited ones stick until redetected', () => {
    refreshMachineData(repo);
    let d = readMachineData(repo);
    assert.equal(d.commandsEdited, false);
    assert.match(d.commands.test, /test/);
    setMachineCommands(repo, { commands: { test: 'make check' } });
    refreshMachineData(repo);
    d = readMachineData(repo);
    assert.equal(d.commands.test, 'make check');
    assert.equal(d.commandsEdited, true);
    setMachineCommands(repo, { redetect: true });
    d = readMachineData(repo);
    assert.equal(d.commandsEdited, false);
    assert.notEqual(d.commands.test, 'make check');
  });

  test('the terminal toggle: plan writes nothing; apply adds the hooks, rule, marketplace and plugin; remove takes exactly those out', () => {
    const file = path.join(repo, LOCAL_SETTINGS);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ permissions: { allow: ['Bash(ls:*)'] }, env: { A: '1' } }, null, 2) + '\n');
    const before = readFileSync(file, 'utf8');
    const plan = planTerminal(repo, true);
    assert.equal(readFileSync(file, 'utf8'), before, 'planning writes nothing');
    assert.equal(plan.unchanged, false);
    assert.deepEqual(plan.exclude && plan.exclude.line, LOCAL_SETTINGS);

    applyTerminal(repo, true);
    const on = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(on.env.A, '1');
    assert.ok(on.permissions.allow.includes('Bash(ls:*)'));
    assert.equal(on.enabledPlugins[PLUGIN_ID], true);
    assert.equal(on.extraKnownMarketplaces[MARKETPLACE_NAME].source.path, machinePaths().marketplace);
    const commands = Object.values(on.hooks).flatMap((l) => l.flatMap((e) => e.hooks.map((h) => h.command)));
    assert.ok(commands.length > 0 && commands.every((c) => c.startsWith(`'${machinePaths().runHook}' `)));
    assert.equal(terminalApplied(repo), true);
    assert.equal(readMachineData(repo).terminal, true);
    assert.ok(readFileSync(path.join(repo, '.git', 'info', 'exclude'), 'utf8').split('\n').includes(LOCAL_SETTINGS));

    applyTerminal(repo, true); // idempotent
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), on);

    applyTerminal(repo, false);
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { permissions: { allow: ['Bash(ls:*)'] }, env: { A: '1' } });
    assert.equal(terminalApplied(repo), false);
    assert.equal(readMachineData(repo).terminal, false);
  });

  test('removing the toggle from a file that held only its work deletes the file; invalid JSON is refused untouched', () => {
    const r2 = makeRepo({ init: false });
    try {
      applyTerminal(r2, true);
      const file = path.join(r2, LOCAL_SETTINGS);
      assert.ok(existsSync(file));
      applyTerminal(r2, false);
      assert.equal(existsSync(file), false);
      writeFileSync(file, '{ nope');
      assert.throws(() => planTerminal(r2, true), /not valid JSON/);
      assert.equal(readFileSync(file, 'utf8'), '{ nope');
    } finally {
      removeDir(r2);
    }
  });
});
