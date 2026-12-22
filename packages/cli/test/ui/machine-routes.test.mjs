// The machine setup's server routes (src/ui/machine-routes.mjs): the global settings (config and rules), a machine project's
// commands and terminal toggle. The prerequisites check moved to /api/accounts (desktop only), so /api/prereqs is gone.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { IS_WIN, git, makeRepo, removeDir, tmpDir } from '../helpers.mjs';
import { api, startUi } from './helpers.mjs';

const sha256 = (t) => crypto.createHash('sha256').update(t).digest('hex');
const [major] = process.versions.node.split('.').map(Number);

describe('machine routes', { skip: IS_WIN ? 'macOS only' : major < 22 ? 'Node 22+' : false }, () => {
  let committed; // a repo with Shipline committed: the server's start folder
  let plain; // a git repo with no Shipline: opened with the machine setup
  let ui;
  let repoId;
  const savedEnv = {};

  before(async () => {
    // No developer-global git ignore, so the terminal toggle plans its exclude line.
    const scratch = tmpDir('shipline-mroutes-');
    committed = scratch;
    for (const [k, v] of Object.entries({ GIT_CONFIG_GLOBAL: path.join(scratch, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', XDG_CONFIG_HOME: path.join(scratch, 'xdg') })) {
      savedEnv[k] = process.env[k];
      process.env[k] = v;
    }
    writeFileSync(path.join(scratch, 'gitconfig'), '');
    removeDir(scratch);
    committed = makeRepo({ commitInit: true });
    plain = makeRepo({ init: false });
    writeFileSync(path.join(plain, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }));
    git(plain, 'add', '-A');
    git(plain, 'commit', '-q', '-m', 'pkg');
    ui = await startUi(committed);
    const r = await api(ui, 'POST', '/api/projects/open', { body: { dir: plain, mode: 'machine' } });
    assert.equal(r.status, 200, r.text);
    repoId = r.json.repoId;
  });
  after(async () => {
    if (ui) await ui.close();
    removeDir(committed);
    removeDir(plain);
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  test('GET /api/prereqs is gone', async () => {
    assert.equal((await api(ui, 'GET', '/api/prereqs')).status, 404);
  });

  test('GET /api/machine/agents: Shipline\'s agents and skills with their descriptions, with no project needed', async () => {
    const r = await api(ui, 'GET', '/api/machine/agents');
    assert.equal(r.status, 200, r.text);
    const names = r.json.agents.map((a) => a.name);
    assert.deepEqual(names.slice(0, 4), ['planner', 'builder', 'reviewer', 'qa-bug-hunter']);
    for (const a of r.json.agents) assert.ok(a.description, `${a.name} has a description`);
    assert.ok(r.json.skills.some((s) => s.name === 'shipline-setup' && s.description));
  });

  test('GET /api/machine/settings: the machine folder, the config model and the raw rules with a hash', async () => {
    const r = await api(ui, 'GET', '/api/machine/settings');
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.dir, path.join(ui.home, 'machine'));
    assert.equal(r.json.config.kind, 'config');
    assert.ok(r.json.config.model && r.json.config.hash);
    assert.equal(r.json.rules.kind, 'rules');
    assert.equal(r.json.rules.hash, sha256(r.json.rules.raw));
  });

  test('rules: preview shows a diff and writes nothing; save writes rules.md and its plugin copy; a stale hash is 409 changed', async () => {
    const s = (await api(ui, 'GET', '/api/machine/settings')).json;
    const file = path.join(ui.home, 'machine', 'rules.md');
    const text = `${s.rules.raw}\n## Mine\nAlways say hello.\n`;
    const p = await api(ui, 'POST', '/api/machine/settings/preview', { body: { files: [{ kind: 'rules', text, baseHash: s.rules.hash }] } });
    assert.equal(p.status, 200, p.text);
    assert.match(JSON.stringify(p.json.files[0].diff), /Always say hello/);
    assert.equal(readFileSync(file, 'utf8'), s.rules.raw);
    const w = await api(ui, 'PUT', '/api/machine/settings', { body: { files: [{ kind: 'rules', text, baseHash: s.rules.hash }] } });
    assert.equal(w.status, 200, w.text);
    assert.deepEqual(w.json.written, [{ kind: 'rules', hash: sha256(text) }]);
    assert.equal(readFileSync(file, 'utf8'), text);
    assert.equal(readFileSync(path.join(ui.home, 'machine', 'plugin', 'skills', 'shipline-workflow', 'rules.md'), 'utf8'), text);
    const stale = await api(ui, 'PUT', '/api/machine/settings', { body: { files: [{ kind: 'rules', text: 'x', baseHash: s.rules.hash }] } });
    assert.equal(stale.status, 409);
    assert.equal(stale.json.error.code, 'changed');
    assert.equal(readFileSync(file, 'utf8'), text);
  });

  test('settings bodies are validated', async () => {
    for (const body of [{}, { files: [] }, { files: [{ kind: 'rules', text: 'a', baseHash: null }, { kind: 'rules', text: 'b', baseHash: null }] }, { files: [{ kind: 'rules', baseHash: null }] }]) {
      const r = await api(ui, 'PUT', '/api/machine/settings', { body });
      assert.equal(r.status, 400, JSON.stringify(body));
    }
  });

  test('rules notice: reported while rules-notice.json exists; { dismissNotice: true } deletes it, alone or with other fields', async () => {
    const notice = path.join(ui.home, 'machine', 'rules-notice.json');
    assert.equal((await api(ui, 'GET', '/api/machine/settings')).json.rules.notice, null);
    writeFileSync(notice, JSON.stringify({ version: '4.2.0', at: '2026-12-22T10:00:00.000Z' }));
    assert.deepEqual((await api(ui, 'GET', '/api/machine/settings')).json.rules.notice, { version: '4.2.0' });
    const d = await api(ui, 'PUT', '/api/machine/settings', { body: { dismissNotice: true } });
    assert.equal(d.status, 200, d.text);
    assert.deepEqual(d.json.written, []);
    assert.equal(existsSync(notice), false);
    assert.equal((await api(ui, 'GET', '/api/machine/settings')).json.rules.notice, null);
    // Dismissing when there is none is fine; with a save in the same body, both happen.
    assert.equal((await api(ui, 'PUT', '/api/machine/settings', { body: { dismissNotice: true } })).status, 200);
    writeFileSync(notice, JSON.stringify({ version: '4.2.0', at: 'x' }));
    const s = (await api(ui, 'GET', '/api/machine/settings')).json;
    const text = `${s.rules.raw}\n- more\n`;
    const both = await api(ui, 'PUT', '/api/machine/settings', { body: { dismissNotice: true, files: [{ kind: 'rules', text, baseHash: s.rules.hash }] } });
    assert.equal(both.status, 200, both.text);
    assert.equal(existsSync(notice), false);
    assert.equal(readFileSync(path.join(ui.home, 'machine', 'rules.md'), 'utf8'), text);
    // Anything but `true` is not a dismissal.
    writeFileSync(notice, JSON.stringify({ version: '4.2.0', at: 'x' }));
    assert.equal((await api(ui, 'PUT', '/api/machine/settings', { body: { dismissNotice: 'yes' } })).status, 400);
    assert.equal(existsSync(notice), true);
    rmSync(notice);
  });

  test('config: a saved model is written to the machine config.yml', async () => {
    const s = (await api(ui, 'GET', '/api/machine/settings')).json;
    const model = structuredClone(s.config.model);
    model.pr = { ...(model.pr || {}), draft: true };
    const w = await api(ui, 'PUT', '/api/machine/settings', { body: { files: [{ kind: 'config', model, baseHash: s.config.hash }] } });
    assert.equal(w.status, 200, w.text);
    assert.match(readFileSync(path.join(ui.home, 'machine', 'config.yml'), 'utf8'), /draft: true/);
  });

  test('a project\'s machine view: commands, what was detected, the terminal state', async () => {
    const r = await api(ui, 'GET', `/api/projects/${repoId}/machine`);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.commandsEdited, false);
    assert.match(r.json.commands.test, /test/);
    assert.equal(r.json.terminal, false);
    assert.equal(r.json.terminalApplied, false);
  });

  test('commands: set by hand (edited), then back to what is detected', async () => {
    let r = await api(ui, 'PUT', `/api/projects/${repoId}/machine/commands`, { body: { commands: { test: 'make check' } } });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.commands.test, 'make check');
    assert.equal(r.json.commandsEdited, true);
    r = await api(ui, 'PUT', `/api/projects/${repoId}/machine/commands`, { body: { redetect: true } });
    assert.equal(r.json.commandsEdited, false);
    assert.notEqual(r.json.commands.test, 'make check');
    for (const body of [null, {}, { commands: 'x' }, { commands: { test: 3 } }]) {
      assert.equal((await api(ui, 'PUT', `/api/projects/${repoId}/machine/commands`, { body })).status, 400, JSON.stringify(body));
    }
  });

  test('terminal: preview shows the diff and the exclude, apply writes them, off removes them', async () => {
    const file = path.join(plain, '.claude', 'settings.local.json');
    const p = await api(ui, 'PUT', `/api/projects/${repoId}/machine/terminal`, { body: { on: true, preview: true } });
    assert.equal(p.status, 200, p.text);
    assert.equal(p.json.file, '.claude/settings.local.json');
    assert.match(JSON.stringify(p.json.diff), /enabledPlugins/);
    assert.deepEqual(p.json.exclude && p.json.exclude.line, '.claude/settings.local.json');
    assert.match(p.json.note, /trust the Shipline marketplace/);
    assert.equal(existsSync(file), false, 'a preview writes nothing');

    const on = await api(ui, 'PUT', `/api/projects/${repoId}/machine/terminal`, { body: { on: true } });
    assert.equal(on.status, 200, on.text);
    assert.equal(on.json.terminal, true);
    assert.equal(on.json.terminalApplied, true);
    assert.ok(existsSync(file));

    const off = await api(ui, 'PUT', `/api/projects/${repoId}/machine/terminal`, { body: { on: false } });
    assert.equal(off.json.terminal, false);
    assert.equal(existsSync(file), false);
    assert.equal((await api(ui, 'PUT', `/api/projects/${repoId}/machine/terminal`, { body: { on: 'yes' } })).status, 400);
  });

  test('an invalid settings.local.json is a 400 bad-settings and stays untouched', async () => {
    const file = path.join(plain, '.claude', 'settings.local.json');
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, '{ nope');
    const r = await api(ui, 'PUT', `/api/projects/${repoId}/machine/terminal`, { body: { on: true } });
    assert.equal(r.status, 400);
    assert.equal(r.json.error.code, 'bad-settings');
    assert.equal(readFileSync(file, 'utf8'), '{ nope');
  });

  test('unknown projects are 404, and a project with committed Shipline is not a machine project', async () => {
    assert.equal((await api(ui, 'GET', '/api/projects/nope/machine')).status, 404);
    const r = await api(ui, 'GET', `/api/projects/${ui.repoId}/machine`);
    assert.equal(r.status, 404);
    assert.equal(r.json.error.code, 'not-machine');
  });
});
