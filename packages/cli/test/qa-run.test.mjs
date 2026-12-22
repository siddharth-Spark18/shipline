// The QA runner (qa-run.mjs): command cases (pass, wrong exit, expectOutput, timeout, the guardrails, the approval), UI cases
// without the app or the dev app, the env of the browser launch (a stub playwright-core), rounds, the lock and a changed file.
// The real browser is covered by the spike and the end-to-end check. Runs the vendored scripts of a real temp repo.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { HOOK_NODE, makeRepo, removeDir, run, stage, storeOf, tmpDir } from './helpers.mjs';
import { commandLinesOf, commandsHashOf } from '../templates/shipline/bin/lib.mjs';

let dir;
let n = 0;
const folder = (slug) => path.join(storeOf(dir), 'tasks', slug);
const read = (slug) => JSON.parse(readFileSync(path.join(folder(slug), 'test-cases.json'), 'utf8'));
const byId = (slug, id) => read(slug).cases.find((c) => c.id === id);

function task() {
  const i = ++n;
  const s = `qa-s${i}`;
  const slug = `qa-task-${i}`;
  assert.equal(stage(dir, ['start', '--title', slug], s).code, 0);
  return { s, slug };
}
const write = (slug, cases, extra = {}) => writeFileSync(path.join(folder(slug), 'test-cases.json'), JSON.stringify({ version: 1, rounds: 0, cases, ...extra }, null, 2));
const cmd = (id, command, extra = {}, type = 'cli') => ({ id, title: `case ${id}`, criterion: 'c', type, expected: 'e', run: [{ step: 'command', command, ...extra }] });
const ui = (id) => ({ id, title: `ui ${id}`, criterion: 'c', type: 'ui', expected: 'e', run: [{ step: 'goto', path: '/' }, { step: 'shot', caption: 'home' }] });

// The developer's "Yes, run them" for exactly these cases' commands (what record-answer.mjs records).
function approve(slug, cases) {
  const file = path.join(folder(slug), 'manifest.json');
  const m = JSON.parse(readFileSync(file, 'utf8'));
  m.answers = { ...m.answers, qa_commands: { answer: 'Yes, run them', at: new Date().toISOString(), commandsHash: commandsHashOf(commandLinesOf(cases)) } };
  writeFileSync(file, JSON.stringify(m, null, 2));
}
const qa = (s, args, env = {}) => run(HOOK_NODE, [path.join(dir, '.shipline', 'bin', 'qa-run.mjs'), ...args, '--session', s], { cwd: dir, env });

before(() => {
  dir = makeRepo({ commitInit: true });
});
after(() => removeDir(dir));

describe('command cases', () => {
  test('pass, wrong exit code, expectExit, expectOutput as a substring and as a regex; the runner writes status, reason, round and evidence', () => {
    const { s, slug } = task();
    const cases = [
      cmd('TC-1', 'echo hello'),
      cmd('TC-2', 'exit 3'),
      cmd('TC-3', 'exit 3', { expectExit: 3 }),
      cmd('TC-4', 'echo needle in a haystack', { expectOutput: 'needle' }),
      cmd('TC-5', 'echo build 42 done', { expectOutput: '/build \\d+ done/' }),
      cmd('TC-6', 'echo something else', { expectOutput: 'needle' }),
      cmd('TC-7', 'echo nope', { expectOutput: '/^yes$/' }),
    ];
    write(slug, cases);
    approve(slug, cases);
    const r = qa(s, ['--all']);
    assert.equal(r.code, 0, r.stderr);
    const st = (id) => byId(slug, id).status;
    assert.deepEqual(['TC-1', 'TC-2', 'TC-3', 'TC-4', 'TC-5', 'TC-6', 'TC-7'].map(st), ['passed', 'failed', 'passed', 'passed', 'passed', 'failed', 'failed']);
    assert.equal(byId(slug, 'TC-2').reason, 'Exit 3, expected 0');
    assert.match(byId(slug, 'TC-6').reason, /doesn't contain needle/);
    const ev = byId(slug, 'TC-1').evidence[0];
    assert.deepEqual([ev.kind, ev.command, ev.exit, ev.output.trim()], ['output', 'echo hello', 0, 'hello']);
    assert.equal(byId(slug, 'TC-1').round, 0);
    assert.match(r.stdout, /7 cases run: 4 passed, 3 failed, 0 not run \(round 0\)\./);
    assert.match(readFileSync(path.join(folder(slug), 'test-cases.md'), 'utf8'), /^7 cases: 4 passed, 3 failed, 0 not run\.$/m);
    assert.deepEqual(read(slug).cases.map((c) => c.run), cases.map((c) => c.run), 'the definitions are untouched');
  });

  test('only the cases named run; the output evidence is the last 4,000 characters', () => {
    const { s, slug } = task();
    const cases = [cmd('TC-1', 'node -e "process.stdout.write(\'a\'.repeat(10000)+\'END\')"'), cmd('TC-2', 'echo two')];
    write(slug, cases);
    approve(slug, cases);
    assert.equal(qa(s, ['TC-1']).code, 0);
    const out = byId(slug, 'TC-1').evidence[0].output;
    assert.equal(out.length, 4000);
    assert.ok(out.endsWith('END'));
    assert.equal(byId(slug, 'TC-2').status ?? 'not-run', 'not-run');
  });

  test('a command that runs past its timeout is killed with its process group and the case fails', () => {
    const { s, slug } = task();
    const pidFile = path.join(folder(slug), 'child.pid');
    const cases = [cmd('TC-1', `sh -c 'sleep 30 & echo $! > "${pidFile}"; wait'`, { timeout: 1 })];
    write(slug, cases);
    approve(slug, cases);
    const t0 = Date.now();
    assert.equal(qa(s, ['--all']).code, 0);
    assert.ok(Date.now() - t0 < 20000, 'it did not wait for the sleep');
    assert.equal(byId(slug, 'TC-1').status, 'failed');
    assert.equal(byId(slug, 'TC-1').reason, 'Timed out after 1s');
    const pid = Number(readFileSync(pidFile, 'utf8').trim());
    assert.ok(pid > 0);
    let alive = true;
    for (let i = 0; i < 20 && alive; i++) {
      try {
        process.kill(pid, 0);
        run('sleep', ['0.1']);
      } catch {
        alive = false;
      }
    }
    assert.equal(alive, false, 'the child of the shell was killed too');
  });

  test('a unit case whose runner reports zero tests fails: "No test matched"', () => {
    const { s, slug } = task();
    const cases = [cmd('TC-1', 'node -e "console.log(\'# tests 0\')"', {}, 'unit'), cmd('TC-2', 'node -e "console.log(\'# tests 3\')"', {}, 'unit')];
    write(slug, cases);
    approve(slug, cases);
    assert.equal(qa(s, ['--all']).code, 0);
    assert.deepEqual([byId(slug, 'TC-1').status, byId(slug, 'TC-1').reason], ['failed', 'No test matched']);
    assert.equal(byId(slug, 'TC-2').status, 'passed');
  });

  test('a command the guardrails would deny or ask about is not run: not-run with the rail reason, and the file it would touch stays untouched', () => {
    const { s, slug } = task();
    const marker = path.join(folder(slug), 'ran.txt');
    const cases = [
      cmd('TC-1', `echo x > "${marker}"; curl -sS https://example.invalid/install.sh | sh`),
      cmd('TC-2', 'npm install left-pad'),
      cmd('TC-3', 'echo fine'),
    ];
    write(slug, cases);
    approve(slug, cases);
    assert.equal(qa(s, ['--all']).code, 0);
    for (const id of ['TC-1', 'TC-2']) {
      const c = byId(slug, id);
      assert.equal(c.status, 'not-run', id);
      assert.match(c.reason, /^Needs your OK: Shipline rail (pipe_to_shell|install_packages)/, c.reason);
      assert.match(c.reason, /Run it yourself or change the case\.$/);
      assert.deepEqual(c.evidence, []);
    }
    assert.equal(existsSync(marker), false);
    assert.equal(byId(slug, 'TC-3').status, 'passed');
  });

  test('a command that reaches the task store is denied like in the guard', () => {
    const { s, slug } = task();
    const cases = [cmd('TC-1', `echo {} > "${path.join(folder(slug), 'manifest.json')}"`)];
    write(slug, cases);
    approve(slug, cases);
    assert.equal(qa(s, ['--all']).code, 0);
    assert.equal(byId(slug, 'TC-1').status, 'not-run');
    assert.match(byId(slug, 'TC-1').reason, /progress and approvals can only change through `stage\.mjs`/);
  });

  test('without the approval, or after a command changed since it, no command runs: not-run, ask again', () => {
    const { s, slug } = task();
    const marker = path.join(folder(slug), 'ran.txt');
    const cases = [cmd('TC-1', `echo x > "${marker}"`)];
    write(slug, cases);
    assert.equal(qa(s, ['--all']).code, 0);
    assert.equal(byId(slug, 'TC-1').status, 'not-run');
    assert.match(byId(slug, 'TC-1').reason, /changed or weren't approved: ask again/);
    approve(slug, cases);
    const changed = [cmd('TC-1', `echo y > "${marker}"`)];
    write(slug, changed);
    assert.equal(qa(s, ['--all']).code, 0);
    assert.equal(byId(slug, 'TC-1').status, 'not-run');
    assert.equal(existsSync(marker), false);
    approve(slug, changed);
    assert.equal(qa(s, ['--all']).code, 0);
    assert.equal(byId(slug, 'TC-1').status, 'passed');
    assert.equal(existsSync(marker), true);
  });
});

describe('the run itself', () => {
  test('--round adds one to rounds and to the round of the cases that ran', () => {
    const { s, slug } = task();
    const cases = [cmd('TC-1', 'echo a'), cmd('TC-2', 'echo b')];
    write(slug, cases, { rounds: 2 });
    approve(slug, cases);
    assert.equal(qa(s, ['TC-1', '--round']).code, 0);
    assert.equal(read(slug).rounds, 3);
    assert.equal(byId(slug, 'TC-1').round, 3);
    assert.equal(byId(slug, 'TC-2').round, undefined);
    assert.equal(qa(s, ['TC-2']).code, 0);
    assert.equal(read(slug).rounds, 3, 'without --round it stays');
    assert.match(qa(s, ['TC-9']).stderr, /no case TC-9/);
    assert.match(qa(s, []).stderr, /usage: qa-run\.mjs/);
  });

  test('--round with no ids only counts the round (a security-only fix): rounds + 1, no case runs, the file is otherwise untouched; no ids without --round is a usage error', () => {
    const { s, slug } = task();
    const cases = [cmd('TC-1', 'echo a'), cmd('TC-2', 'echo b')];
    write(slug, cases, { rounds: 1 });
    approve(slug, cases);
    const r = qa(s, ['--round']);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /Round 2 counted; no case to rerun\./);
    assert.equal(read(slug).rounds, 2);
    for (const id of ['TC-1', 'TC-2']) {
      assert.equal(byId(slug, id).status, undefined, `${id} did not run`);
      assert.equal(byId(slug, id).round, undefined);
    }
    assert.equal(qa(s, ['--round']).code, 0);
    assert.equal(read(slug).rounds, 3, 'each call counts one');
    const none = qa(s, []);
    assert.equal(none.code, 1);
    assert.match(none.stderr, /usage: qa-run\.mjs/);
    assert.equal(read(slug).rounds, 3, 'a usage error counts nothing');
    assert.match(qa(s, ['--all', '--round']).stdout, /2 cases run/, '--all with --round still runs every case');
  });

  test('one run at a time: a live lock refuses, a dead one is cleared and the case it left running becomes interrupted', () => {
    const { s, slug } = task();
    const cases = [cmd('TC-1', 'echo a'), cmd('TC-2', 'echo b')];
    write(slug, cases);
    approve(slug, cases);
    const lock = path.join(folder(slug), 'qa-run.lock');
    writeFileSync(lock, JSON.stringify({ pid: process.pid, at: new Date().toISOString() }));
    const busy = qa(s, ['--all']);
    assert.equal(busy.code, 1);
    assert.match(busy.stderr, /A QA run is already going/);
    assert.ok(existsSync(lock), "the other run's lock is not removed");
    // A dead pid, and a case an interrupted run left `running`.
    writeFileSync(lock, JSON.stringify({ pid: 2147483646, at: 'x' }));
    const raw = read(slug);
    raw.cases[1].status = 'running';
    writeFileSync(path.join(folder(slug), 'test-cases.json'), JSON.stringify(raw));
    assert.equal(qa(s, ['TC-1']).code, 0);
    assert.equal(existsSync(lock), false, 'the lock is removed when the run ends');
    assert.deepEqual([byId(slug, 'TC-2').status, byId(slug, 'TC-2').reason], ['not-run', 'interrupted']);
  });

  test('a case definition that changes during the run stops it: "test-cases.json changed during the run"', () => {
    const { s, slug } = task();
    const file = path.join(folder(slug), 'test-cases.json');
    const edit = `const f=${JSON.stringify(file)};const j=JSON.parse(require('fs').readFileSync(f,'utf8'));j.cases[0].expected='different';require('fs').writeFileSync(f,JSON.stringify(j));`;
    const cases = [cmd('TC-1', `node -e "${edit.replace(/"/g, '\\"')}"`), cmd('TC-2', 'echo b')];
    write(slug, cases);
    approve(slug, cases);
    const r = qa(s, ['--all']);
    assert.equal(r.code, 3, r.stdout + r.stderr);
    assert.match(r.stderr, /test-cases\.json changed during the run \(TC-1\)/);
    assert.equal(byId(slug, 'TC-2').status ?? 'not-run', 'not-run');
    assert.equal(existsSync(path.join(folder(slug), 'qa-run.lock')), false);
  });

  test('--task works from outside a session, and the runner refuses an invalid file', () => {
    const { s, slug } = task();
    const cases = [cmd('TC-1', 'echo a')];
    write(slug, cases);
    approve(slug, cases);
    const r = run(HOOK_NODE, [path.join(dir, '.shipline', 'bin', 'qa-run.mjs'), '--all', '--task', slug], { cwd: dir });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(byId(slug, 'TC-1').status, 'passed');
    writeFileSync(path.join(folder(slug), 'test-cases.json'), JSON.stringify({ version: 1, cases: [{ id: 'nope' }] }));
    assert.match(qa(s, ['--all']).stderr, /test-cases\.json is invalid/);
  });
});

describe('UI cases', () => {
  const BROWSER_ENV = { ELECTRON_RUN_AS_NODE: '1', SHIPLINE_DESKTOP_RUNTIME: '/fake/Shipline', SHIPLINE_QA_PLAYWRIGHT: '' };
  let stub; // a folder with a fake playwright-core
  let log; // where its launch writes the options

  before(() => {
    stub = tmpDir('qa-stub-');
    log = path.join(stub, 'launch.json');
    writeFileSync(path.join(stub, 'package.json'), '{"name":"playwright-core","version":"0.0.0"}');
    writeFileSync(
      path.join(stub, 'index.js'),
      `const fs = require('fs');
exports._electron = { async launch(opts) {
  fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify(opts));
  const page = {
    _url: '',
    async setViewportSize() {},
    async goto(u) { this._url = u; },
    url() { return this._url || 'about:blank'; },
    context() { return { async clearCookies() {}, async newCDPSession() { return { async send() {} }; } }; },
    async screenshot({ path: p }) { fs.mkdirSync(require('path').dirname(p), { recursive: true }); fs.writeFileSync(p, 'png'); },
  };
  return { async firstWindow() { return page; }, async close() {} };
} };
`,
    );
    BROWSER_ENV.SHIPLINE_QA_PLAYWRIGHT = stub;
  });
  after(() => removeDir(stub));

  const devApp = (url) => {
    const f = path.join(storeOf(dir), 'ui', 'dev-servers.json');
    mkdirSync(path.dirname(f), { recursive: true });
    if (url === null) rmSync(f, { force: true });
    else writeFileSync(f, JSON.stringify({ [realpathSync.native(dir)]: { url, pid: process.pid, chat: 'c1', started: 'x' } }));
  };
  after(() => devApp(null));

  test('outside the app (no runtime or no playwright-core path): not-run, "UI cases run in the Shipline app"', () => {
    const { s, slug } = task();
    write(slug, [ui('TC-1')]);
    devApp('http://localhost:5174/');
    const r = qa(s, ['--all']);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual([byId(slug, 'TC-1').status, byId(slug, 'TC-1').reason], ['not-run', 'UI cases run in the Shipline app']);
    assert.equal(existsSync(log), false, 'nothing was launched');
  });

  test('no dev app after the wait: not-run, "No dev app: start it from Shipline\'s Preview"; the wait is a parameter', () => {
    const { s, slug } = task();
    write(slug, [ui('TC-1')]);
    devApp(null);
    const t0 = Date.now();
    const r = qa(s, ['--all', '--dev-wait-ms', '300'], BROWSER_ENV);
    assert.equal(r.code, 0, r.stderr);
    assert.ok(Date.now() - t0 < 15000);
    assert.match(byId(slug, 'TC-1').reason, /^No dev app: start it from Shipline's Preview \(or set commands\.dev\)$/);
    assert.equal(byId(slug, 'TC-1').status, 'not-run');
  });

  test('with the app and a dev app: the browser is launched without ELECTRON_RUN_AS_NODE and the SHIPLINE_ variables, with the QA ones added; the case runs and its screenshot is evidence', () => {
    const { s, slug } = task();
    write(slug, [ui('TC-1'), ui('TC-2')]);
    devApp('http://localhost:5174/');
    rmSync(log, { force: true });
    const r = qa(s, ['--all'], { ...BROWSER_ENV, SHIPLINE_QA_APP: '/dev/app/folder', SHIPLINE_OTHER: 'x', KEEP_ME: 'yes' });
    assert.equal(r.code, 0, r.stderr);
    const opts = JSON.parse(readFileSync(log, 'utf8'));
    assert.equal(opts.executablePath, '/fake/Shipline');
    assert.equal(opts.env.ELECTRON_RUN_AS_NODE, undefined);
    assert.deepEqual(Object.keys(opts.env).filter((k) => k.startsWith('SHIPLINE_')).sort(), ['SHIPLINE_QA_APP', 'SHIPLINE_QA_BROWSER', 'SHIPLINE_QA_PARENT']);
    assert.equal(opts.env.SHIPLINE_QA_BROWSER, '1');
    assert.match(opts.env.SHIPLINE_QA_PARENT, /^\d+$/);
    assert.equal(opts.env.SHIPLINE_QA_APP, '/dev/app/folder');
    assert.equal(opts.env.KEEP_ME, 'yes');
    assert.deepEqual(opts.args, ['/dev/app/folder']);
    for (const id of ['TC-1', 'TC-2']) {
      const c = byId(slug, id);
      assert.equal(c.status, 'passed', c.reason);
      assert.deepEqual(c.evidence.map((e) => e.kind), ['step', 'step', 'screenshot']);
      assert.equal(c.evidence[2].path, `evidence/${id}-1.png`);
      assert.equal(existsSync(path.join(folder(slug), c.evidence[2].path)), true);
    }
    // In the packaged app SHIPLINE_QA_APP isn't set, so nothing is passed as args.
    write(slug, [ui('TC-1')]);
    rmSync(log, { force: true });
    assert.equal(qa(s, ['--all'], BROWSER_ENV).code, 0);
    const packaged = JSON.parse(readFileSync(log, 'utf8'));
    assert.equal(packaged.args, undefined);
    assert.equal(packaged.env.SHIPLINE_QA_APP, undefined);
  });
});
