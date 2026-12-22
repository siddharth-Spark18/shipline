// 4.0.0 plan D: Preview starts itself when Claude starts the dev server (autoDev), adopts a server that is already
// running in the checkout (found through lsof; a fake one here) and never signals it, adopts after the fact for repos
// whose committed hooks are older, asks for a command when there is none, and keeps an app-local dev command override.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { homeFor, makeRepo, removeDir, storeOf, tmpDir } from '../helpers.mjs';
import {
  autoDev,
  autoDevResult,
  devCommandOf,
  hooksCurrent,
  readDevOverride,
  saveTargetOf,
  status,
  stop,
  stopEverything,
  writeDevOverride,
} from '../../src/ui/dev-server.mjs';

const IS_WIN = process.platform === 'win32';
const node = JSON.stringify(process.execPath);
// Serves on $PORT and prints its URL the way Vite does.
const APP = `${node} -e "require('http').createServer((q,s)=>s.end('ok')).listen(process.env.PORT,()=>console.log('  Local:   http://localhost:'+process.env.PORT+'/'))"`;

let dir;
let bin; // the fake lsof's folder
let sleeper; // a stand-in for a server someone else started
let n = 0;
const chatOf = () => ({ id: `auto-chat-${++n}` });
const versionFile = () => path.join(dir, '.shipline', 'bin', 'VERSION');
let versionText;
const stateFile = () => path.join(storeOf(dir), 'ui', 'dev-servers.json');

const appOf = ({ dev = '', mode = 'committed', desktop = false } = {}) => ({
  desktop,
  repo: { root: dir, mode, lib: { loadConfig: () => ({ commands: dev ? { dev } : {} }) } },
});
const ctxOf = (app) => {
  const events = [];
  return { events, ctx: { app, onEvent: (e) => events.push(e) } };
};
const bash = (command, id = 'tu-1') => ({ id, name: 'Bash', input: { command } });
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const fakeListener = (port, pid, cwd) => {
  process.env.FAKE_LSOF_PORT = String(port);
  process.env.FAKE_LSOF_PID = String(pid);
  process.env.FAKE_LSOF_CWD = cwd;
};
const noListener = () => {
  process.env.FAKE_LSOF_PORT = '0';
};

before(() => {
  dir = makeRepo({ commitInit: true });
  process.env.SHIPLINE_HOME = homeFor(dir);
  versionText = readFileSync(versionFile(), 'utf8');
  bin = tmpDir('shipline-fake-lsof-');
  // A fake lsof: `-iTCP:<port> ... -Fp` answers p<pid> for FAKE_LSOF_PORT; `-a -p <pid> -d cwd -Fn` answers n<cwd>.
  const script = path.join(bin, 'lsof.mjs');
  writeFileSync(
    script,
    `const a = process.argv.slice(2);
const tcp = a.find((x) => x.startsWith('-iTCP:'));
if (tcp) {
  if (tcp.slice(6) === process.env.FAKE_LSOF_PORT) process.stdout.write('p' + process.env.FAKE_LSOF_PID + '\\n');
  else process.exit(1);
} else process.stdout.write('p' + process.env.FAKE_LSOF_PID + '\\nfcwd\\nn' + process.env.FAKE_LSOF_CWD + '\\n');
`,
  );
  const sh = path.join(bin, 'lsof');
  writeFileSync(sh, `#!/bin/sh\nexec ${node} ${JSON.stringify(script)} "$@"\n`);
  chmodSync(sh, 0o755);
  process.env.SHIPLINE_LSOF_BIN = sh;
  noListener();
  sleeper = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
});

after(async () => {
  await stopEverything();
  if (sleeper) sleeper.kill();
  for (const k of ['SHIPLINE_LSOF_BIN', 'FAKE_LSOF_PORT', 'FAKE_LSOF_PID', 'FAKE_LSOF_CWD']) delete process.env[k];
  removeDir(bin);
  removeDir(dir);
});

async function until(pred, ms = 8000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = pred();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe('the dev command, the save target and the hooks version', () => {
  test('save target: machine.json for a machine repo, config.yml otherwise (4.1.0: the app has no override target)', () => {
    assert.equal(saveTargetOf(appOf({ mode: 'machine' })), 'machine');
    assert.equal(saveTargetOf(appOf({ mode: 'machine', desktop: true })), 'machine');
    assert.equal(saveTargetOf(appOf({ desktop: true })), 'config');
    assert.equal(saveTargetOf(appOf()), 'config');
  });

  test('the override file is only read by the migration: no app or browser UI reads it for the dev command (4.1.0)', () => {
    writeDevOverride(dir, '  npm run serve  ');
    try {
      assert.equal(readDevOverride(dir), 'npm run serve');
      assert.equal(devCommandOf(appOf({ dev: 'vite', desktop: true })), 'vite');
      assert.equal(devCommandOf(appOf({ dev: 'vite' })), 'vite');
    } finally {
      writeDevOverride(dir, '');
    }
    assert.equal(readDevOverride(dir), '');
    assert.equal(devCommandOf(appOf({ dev: 'vite', desktop: true })), 'vite');
  });

  test('hooks: 4.0.0 is current; older, missing or unreadable VERSION is old; a machine repo is always current', () => {
    try {
      assert.equal(hooksCurrent(appOf()), true, 'a fresh init is 4.0.0');
      writeFileSync(versionFile(), JSON.stringify({ ...JSON.parse(versionText), package: '3.1.0' }));
      assert.equal(hooksCurrent(appOf()), false);
      writeFileSync(versionFile(), '{ nope');
      assert.equal(hooksCurrent(appOf()), false);
      assert.equal(hooksCurrent(appOf({ mode: 'machine' })), true);
    } finally {
      writeFileSync(versionFile(), versionText);
    }
  });
});

describe('autoDev', () => {
  test('a command that does not start the dev server does nothing', async () => {
    const { events, ctx } = ctxOf(appOf({ dev: APP }));
    const chat = chatOf();
    await autoDev(ctx, chat, bash('npm test'));
    await autoDev(ctx, chat, { id: 'x', name: 'Read', input: { file_path: 'a' } });
    assert.deepEqual(events, []);
    assert.equal(status(chat.id).state, 'stopped');
  });

  test("Claude's npm run dev starts Preview with the repo's dev command; a second call reports 'already'", async () => {
    const { events, ctx } = ctxOf(appOf({ dev: APP }));
    const chat = chatOf();
    await autoDev(ctx, chat, bash('npm run dev'));
    assert.ok(events.some((e) => e.kind === 'dev-auto'), 'dev-auto sent');
    const s = await until(() => (status(chat.id).url ? status(chat.id) : null));
    assert.match(s.url, /^http:\/\/localhost:\d+/);
    assert.equal(s.auto, true);
    await autoDev(ctx, chat, bash('npm run dev', 'tu-2'));
    assert.ok(events.some((e) => e.kind === 'dev-auto' && e.reason === 'already'));
    await stop(chat.id);
  });

  test('no dev command: asks once in-app with a guess and the save target, starts nothing', async () => {
    const { events, ctx } = ctxOf(appOf({ mode: 'machine', desktop: true }));
    const chat = chatOf();
    await autoDev(ctx, chat, bash('npm run dev', 'tu-need'));
    const need = events.find((e) => e.kind === 'dev-command-needed');
    assert.ok(need, JSON.stringify(events));
    assert.equal(need.chatId, chat.id);
    assert.equal(need.toolUseId, 'tu-need');
    assert.equal(need.saveTarget, 'machine');
    assert.equal(typeof need.guess, 'string');
    assert.equal(status(chat.id).state, 'stopped');
  });

  test('a server already listening in the checkout is adopted (listener pid recorded) and never signalled', { skip: IS_WIN }, async () => {
    fakeListener(5174, sleeper.pid, realpathSync(dir));
    try {
      const { events, ctx } = ctxOf(appOf({ dev: 'npx vite --port 5174' }));
      const chat = chatOf();
      await autoDev(ctx, chat, bash('npx vite --port 5174'));
      const auto = events.find((e) => e.kind === 'dev-auto');
      assert.ok(auto && auto.adopted === true, JSON.stringify(events));
      const s = status(chat.id);
      assert.equal(s.state, 'running');
      assert.equal(s.adopted, true);
      assert.equal(s.url, 'http://localhost:5174');
      const entry = JSON.parse(readFileSync(stateFile(), 'utf8'))[realpathSync(dir)];
      assert.equal(entry.pid, sleeper.pid, 'the listening pid');
      assert.equal(entry.adopted, true);

      await stop(chat.id);
      assert.equal(alive(sleeper.pid), true, 'an adopted server is never killed');
      assert.equal(status(chat.id).state, 'stopped');
      const after = existsSync(stateFile()) ? JSON.parse(readFileSync(stateFile(), 'utf8')) : {};
      assert.equal(after[realpathSync(dir)], undefined, 'its entry is forgotten');
    } finally {
      noListener();
    }
  });

  test('a listener outside the checkout is not adopted: Preview starts its own', { skip: IS_WIN }, async () => {
    const elsewhere = tmpDir('shipline-elsewhere-');
    fakeListener(5174, sleeper.pid, realpathSync(elsewhere));
    try {
      const { events, ctx } = ctxOf(appOf({ dev: APP }));
      const chat = chatOf();
      await autoDev(ctx, chat, bash('npx vite --port 5174'));
      assert.ok(!events.some((e) => e.kind === 'dev-auto' && e.adopted === true));
      const s = await until(() => (status(chat.id).url ? status(chat.id) : null));
      assert.notEqual(s.adopted, true);
      await stop(chat.id);
      assert.equal(alive(sleeper.pid), true);
    } finally {
      noListener();
      removeDir(elsewhere);
    }
  });

  test('older committed hooks: nothing starts at tool_use; the server Claude started is adopted after its result', { skip: IS_WIN }, async () => {
    writeFileSync(versionFile(), JSON.stringify({ ...JSON.parse(versionText), package: '3.1.0' }));
    try {
      const { events, ctx } = ctxOf(appOf({ dev: 'npm run dev' }));
      const chat = chatOf();
      await autoDev(ctx, chat, bash('npm run dev', 'tu-old'));
      assert.deepEqual(events, [], 'no start at tool_use time');
      assert.equal(status(chat.id).state, 'stopped');

      fakeListener(5888, sleeper.pid, realpathSync(dir));
      await autoDevResult(ctx, chat, 'tu-old', '  Local:   http://localhost:5888/\n');
      const auto = events.find((e) => e.kind === 'dev-auto');
      assert.ok(auto && auto.adopted === true, JSON.stringify(events));
      assert.equal(status(chat.id).url, 'http://localhost:5888');
      await stop(chat.id);
      assert.equal(alive(sleeper.pid), true);

      events.length = 0;
      await autoDevResult(ctx, chat, 'tu-unknown', 'http://localhost:5888/');
      assert.deepEqual(events, [], 'a result nobody waits for does nothing');
    } finally {
      noListener();
      writeFileSync(versionFile(), versionText);
    }
  });
});
