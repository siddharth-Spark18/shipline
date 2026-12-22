// The Preview tab's routes (3.0.0, docs/plans/shipline-3-0-0-task-panel-and-preview.md): GET / POST / DELETE
// /api/chats/<id>/dev, 400 without commands.dev, 409 while one runs, `dev` events over SSE, and the dev server stopping
// with its chat. The UI server runs in-process against test/fixtures/fake-claude.mjs; never the real claude.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { git, makeRepo, removeDir } from '../helpers.mjs';
import { api, openEvents, startUi } from './helpers.mjs';
import { pidAlive, startChat, stopChat, useFakeClaude, waitUntil } from './chat-helpers.mjs';
import { stopEverything } from '../../src/ui/dev-server.mjs';

const node = JSON.stringify(process.execPath);
const APP = `${node} -e "require('http').createServer((q,s)=>s.end('ok')).listen(process.env.PORT,()=>console.log('Local: http://localhost:'+process.env.PORT+'/'))"`;

let dir;
let fake;
let ui;
let ev;

// Sets commands.dev in config.yml and commits it (a dirty checkout would send new chats to a worktree).
function setDev(command) {
  const file = path.join(dir, '.shipline', 'config.yml');
  const text = readFileSync(file, 'utf8');
  assert.match(text, /^ {2}dev: .*$/m, 'the shipped config has a dev line');
  writeFileSync(file, text.replace(/^ {2}dev: .*$/m, `  dev: ${JSON.stringify(command)}`));
  git(dir, 'commit', '-qam', 'dev command');
}

const dev = (id, method = 'GET') => api(ui, method, `/api/chats/${id}/dev`);
const isDev = (id, state) => (e) =>
  e.type === 'chat' &&
  e.data.chatId === id &&
  e.data.kind === 'dev' &&
  (!state || e.data.state === state);

before(async () => {
  fake = useFakeClaude();
  dir = makeRepo({ commitInit: true });
  ui = await startUi(dir);
  ev = await openEvents(ui);
});

after(async () => {
  await stopEverything();
  if (ev) ev.close();
  if (ui) await ui.close();
  removeDir(dir);
  if (fake) fake.cleanup();
});

describe('/api/chats/<id>/dev', () => {
  test('without commands.dev: GET says none, POST is 400 no-dev-command', async () => {
    fake.script('normal-turn');
    const id = await startChat(ui, ev);
    try {
      const g = await dev(id);
      assert.equal(g.status, 200, g.text);
      assert.equal(g.json.state, 'none');
      const p = await dev(id, 'POST');
      assert.equal(p.status, 400);
      assert.match(p.text, /no-dev-command/);
    } finally {
      await stopChat(ui, ev, id);
    }
  });

  test('POST starts it (SSE dev events with the URL), a second POST is 409, DELETE stops it', async () => {
    setDev(APP);
    fake.script('normal-turn');
    const id = await startChat(ui, ev);
    try {
      const since = ev.mark();
      const p = await dev(id, 'POST');
      assert.equal(p.status, 200, p.text);
      const running = await ev.waitFor(isDev(id, 'running'), 10_000, since);
      assert.match(running.data.url, /^http:\/\/localhost:\d+\/$/);
      const again = await dev(id, 'POST');
      assert.equal(again.status, 409);
      assert.match(again.text, /dev-running/);
      const g = await dev(id);
      assert.equal(g.json.state, 'running');
      assert.equal(g.json.url, running.data.url);
      const d = await dev(id, 'DELETE');
      assert.equal(d.status, 200, d.text);
      assert.equal((await dev(id)).json.state, 'stopped');
    } finally {
      await stopChat(ui, ev, id);
    }
  });

  test('stopping the chat stops its dev server', async () => {
    setDev(
      `${node} -e "console.log('pid '+process.pid);require('http').createServer((q,s)=>s.end()).listen(process.env.PORT,()=>console.log('http://localhost:'+process.env.PORT))"`,
    );
    fake.script('normal-turn');
    const id = await startChat(ui, ev);
    const since = ev.mark();
    assert.equal((await dev(id, 'POST')).status, 200);
    await ev.waitFor(isDev(id, 'running'), 10_000, since);
    // The log lines reach the status once their 250 ms batch is sent.
    let pid = 0;
    await waitUntil(async () => {
      pid = Number(/pid (\d+)/.exec((await dev(id)).json.log.join('\n'))?.[1]) || 0;
      return pid > 0;
    }, 5000);
    assert.equal(pidAlive(pid), true);
    await stopChat(ui, ev, id);
    await waitUntil(() => !pidAlive(pid), 10_000);
  });
});

// 4.0.0 plan D: the dev-command card's route. It starts Preview with the confirmed command; with save, it remembers it in
// machine.json for a machine project. The browser UI saves through Setup instead, so the route writes nothing there. (4.1.0:
// the app-local override is gone; /api/dev/override always answers empty.)
describe('POST /api/chats/<id>/dev/command and /api/dev/override', () => {
  const cmd = (u, id, body) => api(u, 'POST', `/api/chats/${id}/dev/command`, { body });

  test('browser UI: an empty command is 400; a command starts Preview; save writes no override; a second is 409', async () => {
    fake.script('normal-turn');
    const id = await startChat(ui, ev);
    try {
      assert.equal((await cmd(ui, id, { command: '  ' })).status, 400);
      const since = ev.mark();
      const r = await cmd(ui, id, { command: APP, save: true });
      assert.equal(r.status, 200, r.text);
      await ev.waitFor(isDev(id, 'running'), 10_000, since);
      assert.equal((await api(ui, 'GET', '/api/dev/override')).json.override, '', 'not the app: no override');
      const again = await cmd(ui, id, { command: APP });
      assert.equal(again.status, 409);
      assert.match(again.text, /dev-running/);
    } finally {
      await stopChat(ui, ev, id);
    }
  });

  test('desktop app: save writes no app override any more; GET /api/dev/override is always empty', async () => {
    const appDir = makeRepo({ commitInit: true });
    const appUi = await startUi(appDir, { desktop: true });
    const appEv = await openEvents(appUi);
    try {
      fake.script('normal-turn');
      const id = await startChat(appUi, appEv);
      try {
        const since = appEv.mark();
        const r = await cmd(appUi, id, { command: APP, save: true });
        assert.equal(r.status, 200, r.text);
        await appEv.waitFor(isDev(id, 'running'), 10_000, since);
        assert.equal((await api(appUi, 'GET', '/api/dev/override')).json.override, '');
        const d = await api(appUi, 'DELETE', '/api/dev/override');
        assert.equal(d.status, 200, d.text);
        assert.equal((await api(appUi, 'GET', '/api/dev/override')).json.override, '');
      } finally {
        await stopChat(appUi, appEv, id);
      }
    } finally {
      appEv.close();
      await appUi.close();
      removeDir(appDir);
    }
  });
});
