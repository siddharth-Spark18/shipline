// `shipline ui` in a folder without Shipline serves the install screen ("install mode"): one summary (GET
// /api/install/info: what was detected and the files an install writes) and one Install button (POST /api/install).
// Nothing is written to the repo or the store until Install, and then the same server (port, cookie) switches to the
// normal UI. The real server runs in-process on temp repos. Node 20+.
import { test, after, afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { TEMPLATES, homeFor, makeRepo, removeDir, runInit, storeOf, tmpDir } from '../helpers.mjs';
import { api, openEvents, startUi } from './helpers.mjs';
import { nextSteps } from '../../src/install.mjs';

const sha = (data) => createHash('sha256').update(data).digest('hex');
const AGENT = (n) => `.claude/agents/${n}.md`;

const dirs = [];
const servers = [];
// Each test closes its servers: one in repo mode keeps a task watch, which (all servers sharing this process's
// SHIPLINE_HOME) would otherwise create its store in the next test's home.
afterEach(async () => {
  for (const u of servers.splice(0)) await u.close();
});
after(() => dirs.forEach(removeDir));

// A git repo with one commit and no Shipline (README.md, src/a.js), plus optional team files { rel: text }.
function cleanRepo(files = {}) {
  const dir = makeRepo({ init: false });
  dirs.push(dir);
  write(dir, files);
  return dir;
}

function write(dir, files) {
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), text);
  }
}

async function start(dir) {
  const u = await startUi(dir);
  servers.push(u);
  return u;
}

// { relative posix path: sha256 } of every file under dir (skipping .git); null when dir doesn't exist.
function tree(dir) {
  if (!existsSync(dir)) return null;
  const out = {};
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name === '.git' && d === dir) continue;
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else out[path.relative(dir, full).split(path.sep).join('/')] = lstatSync(full).isFile() ? sha(readFileSync(full)) : 'other';
    }
  };
  walk(dir);
  return out;
}

// Everything Install could touch: the repo's files and the repo's SHIPLINE_HOME.
// home: the task stores (<home>/projects). The server's own files in the home (ui.log, server.json) change on their own.
const snapshot = (dir) => ({ files: tree(dir), home: tree(path.join(homeFor(dir), 'projects')) || {} });

const info = async (u) => {
  const r = await api(u, 'GET', '/api/install/info');
  assert.equal(r.status, 200, r.text);
  return r.json;
};
const install = (u, base) => api(u, 'POST', '/api/install', { body: { base } });

describe('install mode', () => {
  test('starts in a clean repo, from a subfolder too: status mode install with the git root; nothing written', async () => {
    const dir = cleanRepo();
    const before = snapshot(dir);
    const u = await start(path.join(dir, 'src'));
    const s = await api(u, 'GET', '/api/status');
    assert.equal(s.status, 200, s.text);
    assert.deepEqual(s.json, { mode: 'install', root: dir, state: 'clean', uiVersion: s.json.uiVersion });
    assert.match(s.json.uiVersion, /^\d+\.\d+\.\d+$/);
    assert.equal((await info(u)).isGit, true);
    assert.deepEqual(snapshot(dir), before, 'starting install mode writes nothing (no store, no UI log)');
    assert.deepEqual(before.home, {}, "the repo's SHIPLINE_HOME has no store");
  });

  test('a folder outside git installs at the folder itself, with isGit false', async () => {
    const dir = tmpDir();
    dirs.push(dir);
    const u = await start(dir);
    assert.equal((await api(u, 'GET', '/api/status')).json.root, dir);
    const i = await info(u);
    assert.equal(i.isGit, false);
    assert.equal(i.root, dir);
    const r = await install(u, i.base);
    assert.equal(r.status, 200, r.text);
    assert.ok(existsSync(path.join(dir, '.shipline', 'config.yml')));
    assert.equal((await api(u, 'GET', '/api/status')).json.mode, 'repo');
  });

  test('every other API route gives 409 not-installed; static files and the auth checks are as in normal mode', async () => {
    const dir = cleanRepo();
    const u = await start(dir);
    for (const [method, p] of [
      ['GET', '/api/setup'],
      ['GET', '/api/tasks'],
      ['GET', '/api/nope'],
      ['POST', '/api/setup/save'],
      ['POST', '/api/install/preview'],
      ['GET', '/api/install'],
    ]) {
      const r = await api(u, method, p, method === 'POST' ? { body: {} } : {});
      assert.equal(r.status, 409, `${method} ${p}: ${r.text}`);
      assert.equal(r.json.error.code, 'not-installed', `${method} ${p}`);
    }
    const page = await api(u, 'GET', '/');
    assert.notEqual(page.status, 409);
    assert.ok(!page.json, 'the app (or the "not built" text), not an API error');
    // The same cookie, Origin and Host checks as in normal mode.
    assert.equal((await api(u, 'GET', '/api/install/info', { cookie: null })).status, 401);
    assert.equal((await api(u, 'GET', '/api/status', { cookie: 'shipline_ui_1=nope' })).status, 401);
    assert.equal((await api(u, 'POST', '/api/install', { body: {}, origin: 'http://evil.example' })).status, 403);
    assert.equal((await api(u, 'POST', '/api/install', { body: {}, origin: null })).status, 403);
  });
});

describe('GET /api/install/info', () => {
  test('the summary: detected commands, the agents an install writes, the repo\'s own, the file list, collisions and the base hashes; nothing else to choose', async () => {
    const dir = cleanRepo({
      [AGENT('planner')]: '# our planner\n',
      'package.json': JSON.stringify({ scripts: { test: 'vitest', lint: 'eslint .' } }),
    });
    const before = snapshot(dir);
    const u = await start(dir);
    const i = await info(u);
    assert.deepEqual(Object.keys(i).sort(), ['agents', 'base', 'collisions', 'detected', 'excluded', 'files', 'found', 'isGit', 'repoAgents', 'root', 'state', 'uiDetected']);
    assert.equal(i.state, 'clean');
    assert.equal(i.uiDetected, false);
    assert.equal(i.detected.test, 'npm test');
    assert.equal(i.detected.lint, 'npm run lint');
    assert.equal(i.detected.build, '');
    assert.ok(i.detected.sources.test);
    assert.deepEqual(i.agents.map((a) => a.name), ['researcher', 'debugger', 'plan-reviewer', 'qa-bug-hunter', 'builder', 'docs-writer', 'reviewer', 'security-reviewer']);
    assert.ok(i.agents.every((a) => typeof a.description === 'string' && a.description.length > 10));
    assert.deepEqual(i.repoAgents, ['planner']);
    assert.deepEqual(i.excluded, [AGENT('planner'), AGENT('wireframe-proposer')]);
    assert.deepEqual(i.collisions, []);
    assert.deepEqual(i.base, { settings: null, claudeMd: null });
    const paths = i.files.map((f) => f.path);
    for (const p of ['.shipline/config.yml', '.shipline/bin/VERSION', '.claude/skills/shipline-workflow/rules.md', '.claude/settings.json', 'CLAUDE.md']) assert.ok(paths.includes(p), p);
    assert.ok(!paths.some((p) => /workflows\/|\.shipline\/rules|ci-check|designer|\.github/.test(p)), paths.join(', '));
    assert.deepEqual(i.files.find((f) => f.path === 'CLAUDE.md'), { path: 'CLAUDE.md', action: 'create' });
    assert.ok(!paths.includes(AGENT('planner')), "the team's own agent is not written");
    assert.deepEqual(snapshot(dir), before, 'reading the summary writes nothing');
  });

  test('existing CLAUDE.md and settings.json are merged; a UI adds wireframe-proposer; base carries their hashes', async () => {
    const dir = cleanRepo({ 'CLAUDE.md': '# Team\n', '.claude/settings.json': '{}\n', 'web/index.html': '<p>\n' });
    const u = await start(dir);
    const i = await info(u);
    assert.equal(i.uiDetected, true);
    assert.ok(i.agents.some((a) => a.name === 'wireframe-proposer'));
    assert.deepEqual(i.excluded, []);
    assert.deepEqual(i.files.find((f) => f.path === 'CLAUDE.md'), { path: 'CLAUDE.md', action: 'merge' });
    assert.deepEqual(i.files.find((f) => f.path === '.claude/settings.json'), { path: '.claude/settings.json', action: 'merge' });
    assert.deepEqual(i.base, { settings: sha('{}\n'), claudeMd: sha('# Team\n') });
  });

  test('with no commands detected the summary has empty commands (the screen says to add them in Setup)', async () => {
    const dir = cleanRepo();
    const u = await start(dir);
    const i = await info(u);
    assert.deepEqual([i.detected.test, i.detected.lint, i.detected.build], ['', '', '']);
  });

  test('colliding paths are listed; a .claude/settings.json that does not parse gives 400 bad-settings', async () => {
    const dir = cleanRepo({ '.shipline/bin/VERSION': 'x\n', '.claude/skills/shipline-workflow/rules.md': 'mine\n' });
    const u = await start(dir);
    const i = await info(u);
    assert.deepEqual(i.collisions.sort(), ['.claude/skills/shipline-workflow/rules.md', '.shipline/bin/VERSION']);
    const bad = cleanRepo({ '.claude/settings.json': '{ nope' });
    const u2 = await start(bad);
    const r = await api(u2, 'GET', '/api/install/info');
    assert.equal(r.status, 400, r.text);
    assert.equal(r.json.error.code, 'bad-settings');
  });
});

describe('POST /api/install', () => {
  test('installs, then the same port and cookie serve the normal UI: status mode repo, the full routes, events, ui.log', async () => {
    const dir = cleanRepo();
    const u = await start(dir);
    const i = await info(u);
    const r = await install(u, i.base);
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json, { installed: true, nextSteps: nextSteps() });
    // Exactly the files the summary listed.
    const files = Object.keys(tree(dir)).filter((f) => !['README.md', 'src/a.js'].includes(f)).sort();
    assert.deepEqual(files, i.files.map((f) => f.path).sort());
    assert.ok(!existsSync(path.join(dir, AGENT('wireframe-proposer'))));

    const s = await api(u, 'GET', '/api/status');
    assert.equal(s.status, 200, s.text);
    assert.equal(s.json.mode, 'repo');
    assert.equal(s.json.root, dir);
    assert.equal(s.json.storeDir, storeOf(dir));
    assert.equal(s.json.versionState, 'same');
    const setup = await api(u, 'GET', '/api/setup');
    assert.equal(setup.status, 200, setup.text);
    assert.deepEqual(setup.json.agents.shipline.filter((a) => a.installed).map((a) => a.name), ['planner', 'researcher', 'debugger', 'plan-reviewer', 'qa-bug-hunter', 'builder', 'docs-writer', 'reviewer', 'security-reviewer']);
    assert.equal((await api(u, 'GET', '/api/tasks')).status, 200);
    assert.equal((await api(u, 'GET', '/api/diagnostics')).status, 404);
    const ev = await openEvents(u);
    ev.close();
    // The UI log is in the new store, with the start and the install.
    const log = readFileSync(path.join(storeOf(dir), 'ui', 'ui.log'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    assert.ok(log.some((e) => e.event === 'start' && e.root === dir));
    assert.ok(log.some((e) => e.event === 'installed' && e.root === dir && e.ui === false));
    // A second tab pressing Install, or a screen reloading late: 409 installed (the screen then reloads).
    for (const [method, pth, body] of [
      ['POST', '/api/install', { base: i.base }],
      ['GET', '/api/install/info'],
    ]) {
      const again = await api(u, method, pth, body ? { body } : {});
      assert.equal(again.status, 409, `${pth}: ${again.text}`);
      assert.equal(again.json.error.code, 'installed');
    }
  });

  test('a body without base is 400 invalid, and nothing is written', async () => {
    const dir = cleanRepo();
    const u = await start(dir);
    const before = snapshot(dir);
    for (const body of [{}, { base: {} }, { base: { settings: 'x' } }, { selection: {} }]) {
      const r = await api(u, 'POST', '/api/install', { body });
      assert.equal(r.status, 400, `${JSON.stringify(body)}: ${r.text}`);
      assert.equal(r.json.error.code, 'invalid');
    }
    assert.deepEqual(snapshot(dir), before);
  });

  test('409 changed: a merge target changed since the summary; nothing is written', async () => {
    const dir = cleanRepo({ 'CLAUDE.md': '# Team\n' });
    const u = await start(dir);
    const i = await info(u);
    writeFileSync(path.join(dir, 'CLAUDE.md'), '# Team, edited\n');
    const before = snapshot(dir);
    const r = await install(u, i.base);
    assert.equal(r.status, 409, r.text);
    assert.equal(r.json.error.code, 'changed');
    assert.deepEqual(r.json.error.details, { paths: ['CLAUDE.md'] });
    assert.deepEqual(snapshot(dir), before);
    assert.equal((await api(u, 'GET', '/api/status')).json.mode, 'install');
    // Read the summary again: a fresh base installs.
    const i2 = await info(u);
    assert.equal((await install(u, i2.base)).status, 200);
  });

  test('409 collision: a path to create now exists; nothing is written', async () => {
    const dir = cleanRepo();
    const u = await start(dir);
    const i = await info(u);
    write(dir, { '.claude/skills/shipline-workflow/rules.md': 'ours\n' });
    const before = snapshot(dir);
    const r = await install(u, i.base);
    assert.equal(r.status, 409, r.text);
    assert.equal(r.json.error.code, 'collision');
    assert.deepEqual(r.json.error.details, { paths: ['.claude/skills/shipline-workflow/rules.md'] });
    assert.deepEqual(snapshot(dir), before);
  });

  test('409 installed: a terminal `init` ran while the screen was open; the server then serves the repo', async () => {
    const dir = cleanRepo();
    const u = await start(dir);
    const i = await info(u);
    assert.equal(runInit(dir).code, 0);
    const before = snapshot(dir);
    const r = await install(u, i.base);
    assert.equal(r.status, 409, r.text);
    assert.equal(r.json.error.code, 'installed');
    assert.deepEqual(snapshot(dir).files, before.files, "the install wrote nothing over init's files");
    const s = await api(u, 'GET', '/api/status');
    assert.equal(s.json.mode, 'repo');
    assert.equal((await api(u, 'GET', '/api/setup')).status, 200);
  });

  test('a partial install: state partial with what was found; Install gives 409 installed and writes nothing', async () => {
    const dir = cleanRepo({
      'CLAUDE.md': '# T\n\n<!-- shipline:start -->\nold\n<!-- shipline:end -->\n',
      '.claude/settings.json': JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node .shipline/bin/guard.mjs' }] }] } }),
    });
    const before = snapshot(dir);
    const u = await start(dir);
    assert.equal((await api(u, 'GET', '/api/status')).json.state, 'partial');
    const i = await info(u);
    assert.equal(i.state, 'partial');
    assert.deepEqual(i.found, ['claude-md-block', 'hooks']);
    assert.deepEqual(i.files, []);
    const r = await install(u, { settings: null, claudeMd: null });
    assert.equal(r.status, 409, r.text);
    assert.equal(r.json.error.code, 'installed');
    assert.deepEqual(r.json.error.details, { state: 'partial', found: ['claude-md-block', 'hooks'] });
    assert.deepEqual(snapshot(dir), before);
    assert.equal((await api(u, 'GET', '/api/status')).json.mode, 'install');
  });

  test('a store that cannot be written: 500 install-failed with the store error, and nothing is written', async () => {
    const dir = cleanRepo();
    const u = await start(dir);
    const i = await info(u);
    writeFileSync(path.join(homeFor(dir), 'projects'), 'not a folder\n');
    const before = tree(dir);
    const err = console.error;
    console.error = () => {};
    let r;
    try {
      r = await install(u, i.base);
    } finally {
      console.error = err;
    }
    assert.equal(r.status, 500, r.text);
    assert.equal(r.json.error.code, 'install-failed');
    assert.match(r.json.error.message, /Shipline can't write its task store/);
    assert.deepEqual(tree(dir), before);
    assert.equal((await api(u, 'GET', '/api/status')).json.mode, 'install');
  });
});

describe('the screen install matches init byte for byte', () => {
  test('the files the screen writes and the files `init` writes are the same, detected commands included', async () => {
    const files = {
      'CLAUDE.md': '# Team\r\n\r\nNotes.\r\n',
      [AGENT('planner')]: '# our planner\n',
      '.claude/skills/deploy/SKILL.md': '# Deploy\n',
      'package.json': JSON.stringify({ scripts: { test: 'vitest', lint: 'eslint .' } }),
    };
    const a = cleanRepo(files);
    const u = await start(a);
    const i = await info(u);
    assert.equal((await install(u, i.base)).status, 200);
    const b = cleanRepo(files);
    assert.equal(runInit(b).code, 0);
    const want = tree(a);
    assert.ok(Object.keys(want).length > 15);
    assert.deepEqual(tree(b), want);
  });
});
