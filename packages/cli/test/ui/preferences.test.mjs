// The server-wide UI preferences: GET/POST /api/preferences, backed by $SHIPLINE_HOME/ui-preferences.json.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { makeRepo, removeDir } from '../helpers.mjs';
import { api, openEvents, startUi } from './helpers.mjs';

// What every new chat starts with until Settings say otherwise.
const DEFAULTS = { model: 'opus', effort: 'high', permissionMode: 'auto' };

let dir;
let ui;
let file;

before(async () => {
  dir = makeRepo({ commitInit: true });
  ui = await startUi(dir);
  file = path.join(ui.home, 'ui-preferences.json');
});
after(async () => {
  if (ui) await ui.close();
  removeDir(dir);
});

describe('/api/preferences', () => {
  test('a missing file reads as mocha, and is not created by reading', async () => {
    rmSync(file, { force: true });
    const r = await api(ui, 'GET', '/api/preferences');
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { palette: 'mocha', editor: 'vscode', chatDefaults: DEFAULTS });
    assert.throws(() => readFileSync(file, 'utf8'), { code: 'ENOENT' });
  });

  test('a corrupt file or an unknown palette reads as mocha, and reading leaves the file alone', async () => {
    writeFileSync(file, '{ not json');
    assert.deepEqual((await api(ui, 'GET', '/api/preferences')).json, { palette: 'mocha', editor: 'vscode', chatDefaults: DEFAULTS });
    assert.equal(readFileSync(file, 'utf8'), '{ not json');
    writeFileSync(file, JSON.stringify({ version: 1, palette: 'neon' }));
    assert.deepEqual((await api(ui, 'GET', '/api/preferences')).json, { palette: 'mocha', editor: 'vscode', chatDefaults: DEFAULTS });
  });

  test('POST saves the palette, answers it, broadcasts it and GET returns it', async () => {
    rmSync(file, { force: true });
    const events = await openEvents(ui);
    try {
      const since = events.mark();
      const r = await api(ui, 'POST', '/api/preferences', { body: { palette: 'sage' } });
      assert.equal(r.status, 200);
      assert.deepEqual(r.json, { palette: 'sage', editor: 'vscode', chatDefaults: DEFAULTS });
      const ev = await events.waitFor((e) => e.type === 'preferences', 3000, since);
      assert.deepEqual(ev.data, { palette: 'sage', editor: 'vscode', chatDefaults: DEFAULTS });
    } finally {
      events.close();
    }
    assert.deepEqual((await api(ui, 'GET', '/api/preferences')).json, { palette: 'sage', editor: 'vscode', chatDefaults: DEFAULTS });
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).palette, 'sage');
  });

  test('an unknown or missing palette is a 400 and changes nothing', async () => {
    await api(ui, 'POST', '/api/preferences', { body: { palette: 'ink' } });
    for (const body of [{ palette: 'neon' }, {}, { palette: 3 }]) {
      const r = await api(ui, 'POST', '/api/preferences', { body });
      assert.equal(r.status, 400);
      assert.equal(r.json.error.code, 'bad-request');
      assert.match(r.json.error.message, /classic, graphite, ink, sage, mocha/);
    }
    assert.deepEqual((await api(ui, 'GET', '/api/preferences')).json, { palette: 'ink', editor: 'vscode', chatDefaults: DEFAULTS });
  });

  test('other keys in the file are kept on write', async () => {
    writeFileSync(file, JSON.stringify({ version: 1, palette: 'classic', density: 'compact' }));
    const r = await api(ui, 'POST', '/api/preferences', { body: { palette: 'ink' } });
    assert.equal(r.status, 200);
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(saved.palette, 'ink');
    assert.equal(saved.density, 'compact');
    assert.equal(saved.version, 1);
  });
});

describe('the editor preference', () => {
  test('defaults to vscode; an unknown stored value reads as the default', async () => {
    rmSync(file, { force: true });
    assert.equal((await api(ui, 'GET', '/api/preferences')).json.editor, 'vscode');
    writeFileSync(file, JSON.stringify({ version: 1, palette: 'ink', editor: 'emacs' }));
    assert.deepEqual((await api(ui, 'GET', '/api/preferences')).json, { palette: 'ink', editor: 'vscode', chatDefaults: DEFAULTS });
  });

  test('POST { editor } saves it alone, keeps the palette, answers both and broadcasts them', async () => {
    writeFileSync(file, JSON.stringify({ version: 1, palette: 'sage' }));
    const events = await openEvents(ui);
    try {
      const since = events.mark();
      for (const editor of ['cursor', 'windsurf', 'vscode-insiders', 'vscode']) {
        const r = await api(ui, 'POST', '/api/preferences', { body: { editor } });
        assert.equal(r.status, 200);
        assert.deepEqual(r.json, { palette: 'sage', editor, chatDefaults: DEFAULTS });
        assert.equal(JSON.parse(readFileSync(file, 'utf8')).editor, editor);
      }
      const ev = await events.waitFor((e) => e.type === 'preferences' && e.data.editor === 'vscode-insiders', 3000, since);
      assert.deepEqual(ev.data, { palette: 'sage', editor: 'vscode-insiders', chatDefaults: DEFAULTS });
    } finally {
      events.close();
    }
  });

  test('palette and editor can be sent together; an unknown editor is a 400 that changes nothing', async () => {
    writeFileSync(file, JSON.stringify({ version: 1, palette: 'sage', editor: 'cursor' }));
    const ok = await api(ui, 'POST', '/api/preferences', { body: { palette: 'ink', editor: 'windsurf' } });
    assert.deepEqual(ok.json, { palette: 'ink', editor: 'windsurf', chatDefaults: DEFAULTS });
    for (const body of [{ editor: 'emacs' }, { editor: 3 }, { palette: 'classic', editor: 'emacs' }]) {
      const r = await api(ui, 'POST', '/api/preferences', { body });
      assert.equal(r.status, 400);
      assert.match(r.json.error.message, /editor must be one of vscode, cursor, windsurf, vscode-insiders/);
    }
    assert.deepEqual((await api(ui, 'GET', '/api/preferences')).json, { palette: 'ink', editor: 'windsurf', chatDefaults: DEFAULTS });
  });
});

describe('the usage key of 3.1.0 builds', () => {
  test('a stored usage key is ignored on read, and dropped on the next write (other keys stay)', async () => {
    writeFileSync(file, JSON.stringify({ version: 1, palette: 'sage', editor: 'cursor', density: 'compact', usage: { mode: 'ai-auto', aiModel: 'sonnet' } }));
    assert.deepEqual((await api(ui, 'GET', '/api/preferences')).json, { palette: 'sage', editor: 'cursor', chatDefaults: DEFAULTS });
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).usage.mode, 'ai-auto', 'reading leaves the file alone');
    const r = await api(ui, 'POST', '/api/preferences', { body: { palette: 'ink' } });
    assert.deepEqual(r.json, { palette: 'ink', editor: 'cursor', chatDefaults: DEFAULTS });
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal('usage' in saved, false);
    assert.equal(saved.density, 'compact');
    assert.equal(saved.palette, 'ink');
  });

  test('a POST with usage is a 400 and changes nothing', async () => {
    writeFileSync(file, JSON.stringify({ version: 1, palette: 'sage' }));
    for (const body of [{ usage: { mode: 'off' } }, { palette: 'ink', usage: {} }, { usage: null }]) {
      const r = await api(ui, 'POST', '/api/preferences', { body });
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.equal(r.json.error.code, 'bad-request');
      assert.match(r.json.error.message, /usage is not a preference anymore/);
    }
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).palette, 'sage');
  });

  test('chatDefaults: a bad or missing value reads as its default; a POST merges what it names and tells every tab', async () => {
    writeFileSync(
      file,
      JSON.stringify({ version: 1, chatDefaults: { model: 'gpt-9', effort: 'max', permissionMode: 'nope' } }),
    );
    assert.deepEqual((await api(ui, 'GET', '/api/preferences')).json.chatDefaults, {
      model: 'opus',
      effort: 'max',
      permissionMode: 'auto',
    });
    const ev = await openEvents(ui);
    try {
      const since = ev.mark();
      const r = await api(ui, 'POST', '/api/preferences', {
        body: { chatDefaults: { model: 'sonnet', permissionMode: 'acceptEdits' } },
      });
      assert.equal(r.status, 200, r.text);
      assert.deepEqual(r.json.chatDefaults, { model: 'sonnet', effort: 'max', permissionMode: 'acceptEdits' });
      const sent = await ev.waitFor((e) => e.type === 'preferences', 5000, since);
      assert.deepEqual(sent.data.chatDefaults, r.json.chatDefaults);
    } finally {
      ev.close();
    }
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')).chatDefaults, {
      model: 'sonnet',
      effort: 'max',
      permissionMode: 'acceptEdits',
    });
  });

  test('chatDefaults: bad values are 400 and change nothing', async () => {
    writeFileSync(file, JSON.stringify({ version: 1 }));
    for (const chatDefaults of [
      { model: 'claude-opus-5-5' },
      { model: 3 },
      { effort: 'extreme' },
      { permissionMode: 'bypassPermissions' },
      { permissionMode: 'default' },
      [],
      'auto',
      null,
    ]) {
      const r = await api(ui, 'POST', '/api/preferences', { body: { chatDefaults } });
      assert.equal(r.status, 400, JSON.stringify(chatDefaults));
      assert.equal(r.json.error.code, 'bad-request');
    }
    assert.equal('chatDefaults' in JSON.parse(readFileSync(file, 'utf8')), false);
  });
});
