// The Preview tab's dev server (3.0.0, docs/plans/shipline-3-0-0-task-panel-and-preview.md): URL detection, the frame
// rule and probe, start with PORT, the state file stage.mjs reads (keyed by realpath, removed on stop or exit), crash,
// the no-URL state, one server per chat, the log cap, and stopForRoot. Node 20+.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { homeFor, makeRepo, removeDir, storeOf } from '../helpers.mjs';
import {
  embeddableFrom,
  findUrl,
  LOG_MAX_LINES,
  probeEmbeddable,
  start,
  status,
  stop,
  stopEverything,
  stopForRoot,
  stripAnsi,
} from '../../src/ui/dev-server.mjs';
import { devServerFor } from '../../templates/shipline/bin/lib.mjs';

const node = JSON.stringify(process.execPath);
// A tiny dev app: serves on $PORT and prints its URL the way Vite does (with colours).
const APP = `${node} -e "require('http').createServer((q,s)=>s.end('ok')).listen(process.env.PORT,()=>console.log('\\x1b[32m  Local:\\x1b[0m   http://localhost:'+process.env.PORT+'/'))"`;

let dir;
let n = 0;
const chat = () => `dev-chat-${++n}`;
const stateFile = () => path.join(storeOf(dir), 'ui', 'dev-servers.json');

// Waits until the chat's status passes `pred` (5 s).
async function until(chatId, pred, ms = 5000) {
  const end = Date.now() + ms;
  for (;;) {
    const s = status(chatId);
    if (pred(s)) return s;
    if (Date.now() > end)
      throw new Error(`timed out; last status ${JSON.stringify({ ...s, log: s.log.slice(-5) })}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

before(() => {
  dir = makeRepo({ commitInit: true });
  // The UI server reads the store of its own process.
  process.env.SHIPLINE_HOME = homeFor(dir);
});

after(async () => {
  await stopEverything();
  removeDir(dir);
});

describe('findUrl and embeddableFrom', () => {
  test('the first local URL, colours stripped, 0.0.0.0 shown as localhost, trailing punctuation dropped', () => {
    assert.equal(
      findUrl(stripAnsi('\x1b[32m  Local:\x1b[0m   http://localhost:5173/')),
      'http://localhost:5173/',
    );
    assert.equal(findUrl('Listening on http://0.0.0.0:3000.'), 'http://localhost:3000');
    assert.equal(
      findUrl('see http://127.0.0.1:8080/app, or http://localhost:9'),
      'http://127.0.0.1:8080/app',
    );
    assert.equal(findUrl('https://[::1]:4443/x'), 'https://[::1]:4443/x');
    assert.equal(findUrl('docs at https://vitejs.dev and port 5173'), null);
  });

  test('any X-Frame-Options, or frame-ancestors other than exactly *, is not embeddable', () => {
    assert.equal(embeddableFrom({}), true);
    assert.equal(
      embeddableFrom({ 'content-security-policy': "default-src 'self'; frame-ancestors *" }),
      true,
    );
    assert.equal(embeddableFrom({ 'x-frame-options': 'SAMEORIGIN' }), false);
    assert.equal(embeddableFrom({ 'content-security-policy': "frame-ancestors 'none'" }), false);
    assert.equal(embeddableFrom({ 'content-security-policy': "frame-ancestors 'self'" }), false);
    assert.equal(
      embeddableFrom({
        'content-security-policy': ['script-src x', 'frame-ancestors * https://a'],
      }),
      false,
    );
  });

  test('the probe reads the headers; a request that fails counts as embeddable', async () => {
    const srv = http.createServer((q, s) => {
      if (q.url === '/deny') s.setHeader('X-Frame-Options', 'DENY');
      s.end('x');
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    const { port } = srv.address();
    try {
      assert.equal(await probeEmbeddable(`http://127.0.0.1:${port}/`), true);
      assert.equal(await probeEmbeddable(`http://127.0.0.1:${port}/deny`), false);
    } finally {
      await new Promise((r) => srv.close(r));
    }
    assert.equal(
      await probeEmbeddable(`http://127.0.0.1:${port}/`),
      true,
      'nothing listening any more',
    );
  });
});

describe('start and stop', () => {
  test('runs with PORT, finds the URL, writes the state file stage.mjs reads, and Stop removes it', async () => {
    const id = chat();
    const events = [];
    await start({ chatId: id, root: dir, command: APP, onEvent: (e) => events.push(e) });
    const s = await until(id, (x) => x.state === 'running');
    assert.match(s.url, /^http:\/\/localhost:\d+\/$/);
    assert.equal(s.embeddable, true);
    const entry = devServerFor(dir);
    assert.ok(entry, 'stage.mjs sees the running server');
    assert.equal(entry.url, s.url);
    assert.equal(entry.chat, id);
    assert.ok(!Number.isNaN(Date.parse(entry.started)), 'started is an ISO time');
    assert.deepEqual(
      Object.keys(JSON.parse(readFileSync(stateFile(), 'utf8'))),
      [realpathSync.native(dir)],
      'keyed by realpath',
    );
    await assert.rejects(
      () => start({ chatId: id, root: dir, command: APP, onEvent: () => {} }),
      /already running/,
    );
    await stop(id);
    assert.equal(status(id).state, 'stopped');
    assert.equal(devServerFor(dir), null);
    assert.deepEqual(JSON.parse(readFileSync(stateFile(), 'utf8')), {});
    assert.ok(events.some((e) => e.kind === 'dev' && e.state === 'running'));
    assert.ok(events.some((e) => e.kind === 'dev' && e.state === 'stopped'));
  });

  test('a command that exits is crashed with its exit code and its last lines; the state file has no entry', async () => {
    const id = chat();
    await start({
      chatId: id,
      root: dir,
      command: `${node} -e "console.log('boom');process.exit(3)"`,
      onEvent: () => {},
    });
    const s = await until(id, (x) => x.state === 'crashed');
    assert.equal(s.exitCode, 3);
    await until(id, (x) => x.log.includes('boom'));
    assert.equal(devServerFor(dir), null);
    await stop(id); // clears it
    assert.equal(status(id).state, 'stopped');
  });

  test('no URL in time is no-url; a URL printed later still moves it to running', async () => {
    process.env.SHIPLINE_DEV_NO_URL_MS = '200';
    const id = chat();
    try {
      await start({
        chatId: id,
        root: dir,
        command: `${node} -e "setTimeout(()=>console.log('ready at http://localhost:'+process.env.PORT),800);setInterval(()=>{},1000)"`,
        onEvent: () => {},
      });
      await until(id, (x) => x.state === 'no-url');
      const s = await until(id, (x) => x.state === 'running');
      assert.match(s.url, /^http:\/\/localhost:\d+$/);
    } finally {
      delete process.env.SHIPLINE_DEV_NO_URL_MS;
      await stop(id);
    }
  });

  test('the log keeps at most LOG_MAX_LINES lines, the newest', async () => {
    const id = chat();
    await start({
      chatId: id,
      root: dir,
      command: `${node} -e "for(let i=0;i<${LOG_MAX_LINES + 100};i++)console.log('line '+i)"`,
      onEvent: () => {},
    });
    await until(id, (x) => x.state === 'crashed');
    const s = await until(id, (x) => x.log.at(-1) === `line ${LOG_MAX_LINES + 99}`);
    assert.equal(s.log.length, LOG_MAX_LINES);
    assert.equal(s.exitCode, 0, 'a clean exit is shown with its code too');
    await stop(id);
  });

  test('stopForRoot stops the servers running in that checkout (a worktree being removed)', async () => {
    const id = chat();
    await start({ chatId: id, root: dir, command: APP, onEvent: () => {} });
    await until(id, (x) => x.state === 'running');
    await stopForRoot(dir);
    assert.equal(status(id).state, 'stopped');
    assert.equal(devServerFor(dir), null);
    assert.ok(existsSync(stateFile()));
  });
});
