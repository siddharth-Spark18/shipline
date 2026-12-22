// 4.0.0 plan D: in a chat started from the Shipline UI or app, the guard denies Claude's own dev-server start and tells it
// the Preview URL (or that Preview is still starting). Terminal sessions are unchanged.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { HOOK_NODE, makeRepo, removeDir, run, storeOf } from './helpers.mjs';
import { devPortCandidates, isDevCommand } from '../templates/shipline/bin/lib.mjs';

let dir;
const guard = (command, env = {}, cwd = dir) => {
  const r = run(HOOK_NODE, [path.join(dir, '.shipline', 'bin', 'guard.mjs')], {
    cwd: dir,
    env,
    input: JSON.stringify({ session_id: 'dev-s', cwd, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } }),
  });
  const json = r.stdout.trim() ? JSON.parse(r.stdout) : null;
  const hso = (json && json.hookSpecificOutput) || {};
  return { ...r, decision: hso.permissionDecision || null, reason: hso.permissionDecisionReason || '' };
};
const UI = { SHIPLINE_UI_CHAT: '1', SHIPLINE_DEV_WAIT_MS: '300' };
const writeDevServers = (map) => {
  const ui = path.join(storeOf(dir), 'ui');
  mkdirSync(ui, { recursive: true });
  writeFileSync(path.join(ui, 'dev-servers.json'), JSON.stringify(map));
};

before(() => {
  dir = makeRepo({ commitInit: true });
});
after(() => removeDir(dir));

describe('isDevCommand', () => {
  const root = '/repo';
  const is = (cmd, dev = null, cwd = root) => isDevCommand(cmd, dev, { root, cwd });

  test('known dev commands match; other commands do not', () => {
    for (const c of ['npm run dev', 'pnpm dev', 'pnpm run dev', 'yarn dev', 'bun run dev', 'npx vite', 'next dev', 'ng serve', 'python manage.py runserver', 'flask run', 'rails s', 'bin/dev'])
      assert.equal(is(c), true, c);
    for (const c of ['npm test', 'npm run build', 'pnpm install', 'ls', 'git status', 'node server.mjs', 'NPM run dev', ''])
      assert.equal(is(c), false, c);
  });

  test("the repo's commands.dev matches, also with a port added", () => {
    assert.equal(is('node scripts/serve.mjs', 'node scripts/serve.mjs'), true);
    assert.equal(is('node scripts/serve.mjs --port 4000', 'node scripts/serve.mjs'), true);
    assert.equal(is('PORT=4000 node scripts/serve.mjs', 'node scripts/serve.mjs'), true);
    assert.equal(is('node scripts/other.mjs', 'node scripts/serve.mjs'), false);
  });

  test('a cd to the root still matches; a cd outside the checkout does not', () => {
    assert.equal(is('cd /repo && npm run dev'), true);
    assert.equal(is('cd web && cd .. && npm run dev'), true);
    assert.equal(is('cd /elsewhere/api && npm run dev'), false);
    assert.equal(is('cd .. && npm run dev'), false);
  });

  test("a known dev command in a subfolder is another app of a monorepo; commands.dev there still matches", () => {
    assert.equal(is('cd web && npm run dev'), false);
    assert.equal(is('cd /repo/packages/web && pnpm dev'), false);
    assert.equal(is('npm run dev', null, '/repo/packages/web'), false, "Claude's shell already in the subfolder");
    assert.equal(is('cd packages/web && npm run dev', 'cd packages/web && npm run dev'), true);
    assert.equal(is('npm run dev', 'cd packages/web && npm run dev', '/repo/packages/web'), true);
    assert.equal(is('cd packages/api && npm run dev', 'cd packages/web && npm run dev'), false);
    assert.equal(is('cd packages/web && npm run dev', 'npm run dev'), false);
  });
});

describe('isDevCommand: start forms', () => {
  const startRoot = (script) => {
    const d = makeRepo({ commitInit: true });
    if (script === undefined) writeFileSync(path.join(d, 'package.json'), JSON.stringify({ name: 'x' }));
    else if (script !== null) writeFileSync(path.join(d, 'package.json'), JSON.stringify({ scripts: { start: script } }));
    return d;
  };
  const STARTS = ['npm start', 'npm run start', 'pnpm start', 'pnpm run start', 'yarn start', 'bun start', 'bun run start'];
  const counts = (script, cmds = STARTS) => {
    const d = startRoot(script);
    try {
      return cmds.map((c) => isDevCommand(c, null, { root: d, cwd: d }));
    } finally {
      removeDir(d);
    }
  };

  test('a start script that runs a dev server counts for every start form', () => {
    for (const script of ['vite', 'next start', 'npm run build && vite preview', 'nodemon server.js', 'serve -s build'])
      assert.deepEqual(counts(script), STARTS.map(() => true), script);
    assert.deepEqual(counts('vite', ['npm start -- --port 4000']), [true]);
  });

  test('a start script that is not a dev server, no script, no package.json or a bad file do not count', () => {
    assert.deepEqual(counts('node bin/cli.js'), STARTS.map(() => false));
    assert.deepEqual(counts('vite-node build.ts'), STARTS.map(() => false), 'a longer name is not the word');
    assert.deepEqual(counts(undefined), STARTS.map(() => false), 'no start script');
    assert.deepEqual(counts(null), STARTS.map(() => false), 'no package.json');
    const d = startRoot(null);
    try {
      writeFileSync(path.join(d, 'package.json'), '{ nope');
      assert.equal(isDevCommand('npm start', null, { root: d, cwd: d }), false);
      assert.equal(isDevCommand('npm start', null), false, 'no root given: not read');
    } finally {
      removeDir(d);
    }
  });

  test("commands.dev as `npm start` still counts; a subfolder's start does not", () => {
    const d = startRoot('node bin/cli.js');
    try {
      assert.equal(isDevCommand('npm start', 'npm start', { root: d, cwd: d }), true);
      mkdirSync(path.join(d, 'web'));
      writeFileSync(path.join(d, 'web', 'package.json'), JSON.stringify({ scripts: { start: 'vite' } }));
      assert.equal(isDevCommand('cd web && npm start', null, { root: d, cwd: d }), false);
    } finally {
      removeDir(d);
    }
  });
});

describe('devPortCandidates', () => {
  test('the port in the command wins, then the one in commands.dev, then the framework default', () => {
    assert.ok(devPortCandidates('npx vite --port 4100', null).includes(4100));
    assert.ok(devPortCandidates('npm run dev', 'vite --port 4200').includes(4200));
    assert.ok(devPortCandidates('npx vite', null).includes(5173));
    assert.ok(devPortCandidates('next dev', null).includes(3000));
  });
});

describe('the guard in a UI chat', () => {
  test('without SHIPLINE_UI_CHAT (a terminal session) the dev command is not denied for this reason', () => {
    const r = guard('npm run dev');
    assert.equal(r.code, 0, r.stderr);
    assert.doesNotMatch(r.reason, /Preview/);
  });

  test('a non-dev command in a UI chat is not denied for this reason', () => {
    const r = guard('npm test', UI);
    assert.doesNotMatch(r.reason, /Preview/);
  });

  test('a cd out of the checkout is another service: not denied for this reason', () => {
    const r = guard('cd /tmp && npm run dev', UI);
    assert.doesNotMatch(r.reason, /Preview/);
  });

  test('Preview not up within the wait: denied with "isn\'t up yet"', () => {
    const r = guard('npm run dev', UI);
    assert.equal(r.decision, 'deny', r.stdout);
    assert.match(r.reason, /isn't up yet/);
  });

  test("Preview running (a live pid): denied with its URL", () => {
    writeDevServers({ [realpathSync(dir)]: { url: 'http://localhost:5999/', pid: process.pid, chat: 'c1', started: 'x' } });
    const r = guard('npm run dev', UI);
    assert.equal(r.decision, 'deny', r.stdout);
    assert.match(r.reason, /http:\/\/localhost:5999\//);
    assert.match(r.reason, /don't start another copy/);
  });

  test('an entry whose process is gone counts as not running', () => {
    writeDevServers({ [realpathSync(dir)]: { url: 'http://localhost:5999/', pid: 999999, chat: 'c1', started: 'x' } });
    const r = guard('npm run dev', UI);
    assert.match(r.reason, /isn't up yet/);
  });
});
