#!/usr/bin/env node
// The QA runner: runs the test cases the QA agent wrote (test-cases.json in the task folder) and records the results and the
// evidence itself. The agent never writes a status or evidence: only this script does.
//   node .shipline/bin/qa-run.mjs <id>... | --all [--round] [--task <folder>] [--session <id>] [--dev-wait-ms <ms>]
// A case is data: a closed set of steps (stage.mjs cases validates them), never code.
//   command steps (api, cli and unit cases) run through the system shell in the repo root, but only when the developer approved
//     this exact set of commands (answers.qa_commands, recorded with the hash of the list the question showed), and each one
//     still passes the guardrails' own Bash check (bashDecision). Exit code and the last 4,000 characters of output are the evidence.
//   ui steps run in a hidden window of the Shipline app's own Chromium, driven through the app's bundled playwright-core
//     (SHIPLINE_QA_PLAYWRIGHT) with the app's executable (SHIPLINE_DESKTOP_RUNTIME). Outside the app they are `not-run`.
//     The app under test is the dev server the app's Preview started, or, when `commands.qa` is set, a separate copy of the app
//     this script starts for the run (its own process group, ended with the run). It never falls back to Preview then.
// --round counts one fix round (rounds + 1 in test-cases.json); with no ids it only counts the round and runs nothing. One run at a time per task (qa-run.lock).
// `lastRun` in test-cases.json is this run's own progress ({ total, done, current, passed, failed, notRun, ended }); only this script writes it.
// The live view: while the Shipline app's side panel asks for it (it touches `watching` in <store>/ui/qa-live/<task folder>/), the picture
// of the page (screencast, the last frame only) and the steps and command output go to that folder, which is removed when the run ends.
// Node 18+, no dependencies: playwright-core is only imported from the app's path.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { execFile, spawn, spawnSync } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import { createRequire } from 'node:module';
import path from 'node:path';
import {
  COMMAND_DEFAULT_TIMEOUT, OUTPUT_KEEP, TEST_CASES_FILE, TEST_CASES_MD, bashDecision, commandsApproval, devServerFor, findLocalUrl, findRoot,
  loadConfig, makeMatchCtx, qaLiveDir, readJson, readManifest, readSession, renderTestCasesMd, stepText, stripAnsi, tasksDir, validateTestCases,
  writeJson,
} from './lib.mjs';

function die(msg, code = 1) {
  console.error(`shipline: ${msg}`);
  process.exit(code);
}

const { pos, flags } = (() => {
  const argv = process.argv.slice(2);
  const p = [];
  const f = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const next = argv[i + 1];
      if (['task', 'session', 'dev-wait-ms'].includes(a.slice(2)) && next !== undefined) {
        f[a.slice(2)] = next;
        i++;
      } else f[a.slice(2)] = true;
    } else p.push(a);
  }
  return { pos: p, flags: f };
})();

const root = findRoot(process.cwd());
if (!root) die(process.env.SHIPLINE_MACHINE === '1' ? 'this folder is not inside a git repository.' : 'no .shipline/config.yml found.');
let cfg;
try {
  cfg = loadConfig(root);
} catch (e) {
  die(e.message);
}
const sessionId = typeof flags.session === 'string' ? flags.session : process.env.SHIPLINE_SESSION;

function taskDirOf() {
  if (typeof flags.task === 'string') {
    const t = flags.task.replace(/[\\/]+$/, '');
    return path.isAbsolute(t) ? t : path.join(tasksDir(root), t);
  }
  const s = sessionId ? readSession(root, sessionId) : null;
  const dir = s && (s.task_dir || s.last_task);
  if (!dir) die('No task in this session. Pass --task <folder> or --session <id>.');
  return dir;
}

const taskDir = taskDirOf();
const casesFile = path.join(taskDir, TEST_CASES_FILE);
const lockFile = path.join(taskDir, 'qa-run.lock');
const now = () => new Date().toISOString();

// ---------- one run at a time ----------

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return Boolean(e && e.code === 'EPERM');
  }
}

// When a process started, as `ps` prints it (null when it can't be told, and on Windows): with its pid it names one process.
function startedAt(pid) {
  if (process.platform === 'win32') return null;
  try {
    const r = spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', timeout: 5000 });
    const t = r.status === 0 ? String(r.stdout).trim() : '';
    return t || null;
  } catch {
    return null;
  }
}

// Ends a process group, or on Windows the process and its children: SIGTERM first when `soft`, else at once.
function signalGroup(pid, soft) {
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(pid), '/T', ...(soft ? [] : ['/F'])], { windowsHide: true });
    else process.kill(-pid, soft ? 'SIGTERM' : 'SIGKILL');
  } catch {
    // Already gone.
  }
}
const groupAlive = (pid) => {
  if (process.platform === 'win32') return alive(pid);
  try {
    process.kill(-pid, 0);
    return true;
  } catch (e) {
    return Boolean(e && e.code === 'EPERM');
  }
};

// The QA copy a killed run left behind: ended only when its pid and its start time both match what the lock recorded.
function reapStaleCopy(old) {
  if (!old || !Number.isInteger(old.pid) || old.pid <= 1 || typeof old.started !== 'string' || !old.started) return;
  if (!alive(old.pid) || startedAt(old.pid) !== old.started) return;
  signalGroup(old.pid, true);
  const end = Date.now() + 3000;
  while (groupAlive(old.pid) && Date.now() < end) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
  if (groupAlive(old.pid)) signalGroup(old.pid, false);
}

let held = false; // this process owns the lock file
const lockData = { pid: process.pid, at: now() };
function writeLock() {
  const tmp = `${lockFile}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(lockData));
  renameSync(tmp, lockFile);
}
function takeLock() {
  mkdirSync(taskDir, { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(lockFile, JSON.stringify(lockData), { flag: 'wx' });
      held = true;
      return;
    } catch (e) {
      if (!e || e.code !== 'EEXIST') throw e;
      let other = null;
      try {
        other = JSON.parse(readFileSync(lockFile, 'utf8'));
      } catch {
        // An unreadable lock is a dead one.
      }
      if (other && Number.isInteger(other.pid) && other.pid !== process.pid && alive(other.pid)) die('A QA run is already going for this task. Wait for it to end.');
      reapStaleCopy(other && other.qa);
      rmSync(lockFile, { force: true });
    }
  }
  die('Could not take the QA run lock.');
}

let browser = null; // { app, page } once launched
let qaCopy = null; // the QA copy of the app: { child, pid, started, output, ended }
let closing = false;
async function cleanup() {
  if (closing) return;
  closing = true;
  stopWatching();
  try {
    if (browser && browser.app) await browser.app.close();
  } catch {
    // Already gone.
  }
  await endCopy();
  removeLive();
  if (held) rmSync(lockFile, { force: true });
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, () => {
    cleanup().finally(() => process.exit(130));
  });
}
// Every other way out (a die, exit code 3, a direct process.exit): the copy is ended and the live folder removed here, in this
// order and synchronously, before the lock goes.
process.on('exit', () => {
  if (qaCopy && groupAlive(qaCopy.pid)) signalGroup(qaCopy.pid, false);
  removeLive();
  if (held) rmSync(lockFile, { force: true });
});

// ---------- reading and writing the cases ----------

const DEFINITION = ['id', 'title', 'criterion', 'type', 'area', 'expected', 'run'];
const definitionOf = (c) => JSON.stringify(DEFINITION.map((k) => (k === 'area' ? c.area || [] : c[k])));

function readCases() {
  let raw;
  try {
    raw = readJson(casesFile);
  } catch (e) {
    die(`${TEST_CASES_FILE} is not valid JSON: ${e.message}`);
  }
  if (raw === null) die(`no ${TEST_CASES_FILE} in ${taskDir}. The QA agent writes it first.`);
  const r = validateTestCases(raw, { taskDir });
  if (!r.ok) die(`${TEST_CASES_FILE} is invalid: ${r.error}`);
  return { raw, data: r.data };
}

// Merges the result fields of one case (by id) into the file as it is now, written atomically, together with this run's
// progress (lastRun). Stops when the case's definition no longer matches the snapshot the run started from.
function writeResult(snapshotCase, fields, withRun = true) {
  const { raw, data } = readCases();
  const cur = data.cases.find((c) => c.id === snapshotCase.id);
  if (!cur || definitionOf(cur) !== definitionOf(snapshotCase)) {
    console.error(`shipline: ${TEST_CASES_FILE} changed during the run (${snapshotCase.id}). Stopping.`);
    process.exit(3);
  }
  const target = raw.cases.find((c) => c.id === snapshotCase.id);
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined) delete target[k];
    else target[k] = v;
  }
  if (withRun) raw.lastRun = { ...run };
  writeJson(casesFile, raw);
}

function writeTop(fields) {
  const { raw } = readCases();
  Object.assign(raw, fields);
  writeJson(casesFile, raw);
}

// ---------- this run's progress (lastRun in test-cases.json) ----------

const run = { total: 0, done: 0, current: null, passed: 0, failed: 0, notRun: 0, ended: null };

// Records the end of a case in the counts.
function countCase(status) {
  run.done += 1;
  run.current = null;
  if (status === 'passed') run.passed += 1;
  else if (status === 'failed') run.failed += 1;
  else run.notRun += 1;
}

// ---------- the live view (a folder shared with the server; nothing is written without a viewer, except the state) ----------

const WATCH_FRESH_MS = 3000; // the server touches `watching` while the view is open
const WATCH_CHECK_MS = 500;
const FRAME_GAP_MS = 100; // at most 10 pictures a second
const OUTPUT_FLUSH_MS = 200;
const liveDir = qaLiveDir(root, taskDir);
const liveFile = (name) => path.join(liveDir, name);
let liveOn = false; // the folder exists and this run owns it
const live = { runPid: process.pid, phase: 'starting', caseId: null, title: null, type: null, stepIndex: 0, steps: [], command: null, output: '', frame: 0 };

// Every write here is atomic (a temp file, then a rename) and never fails a case.
function liveWrite(name, data) {
  if (!liveOn) return;
  try {
    const tmp = liveFile(`${name}.${process.pid}.tmp`);
    writeFileSync(tmp, data, { mode: 0o600 });
    renameSync(tmp, liveFile(name));
  } catch {
    // The live view is a convenience; the run goes on.
  }
}

function liveInit() {
  try {
    rmSync(liveDir, { recursive: true, force: true });
    mkdirSync(liveDir, { recursive: true, mode: 0o700 });
    chmodSync(liveDir, 0o700);
    liveOn = true;
  } catch {
    liveOn = false;
  }
}

// Synchronous: the exit handler calls it.
function removeLive() {
  if (!liveOn) return; // only the run that made the folder removes it
  liveOn = false;
  try {
    rmSync(liveDir, { recursive: true, force: true });
  } catch {
    // Gone, or not ours to remove.
  }
}

function liveFlush() {
  if (outTimer) {
    clearTimeout(outTimer);
    outTimer = null;
  }
  liveWrite('state.json', JSON.stringify(live));
}

// Changes the state and writes it. `patch` is merged into the state first.
function liveSet(patch) {
  Object.assign(live, patch);
  liveFlush();
}

// The case that starts: its steps, none done yet.
function liveCase(c) {
  liveSet({ phase: 'case', caseId: c.id, title: c.title, type: c.type, stepIndex: 0, steps: c.run.map((s) => ({ text: stepText(s), ok: null })), command: null, output: '' });
}

function liveStepStart(i, command) {
  liveSet({ stepIndex: i, command: command === undefined ? live.command : command, output: command === undefined ? live.output : '' });
}

function liveStepEnd(i, ok) {
  if (live.steps[i]) live.steps[i] = { ...live.steps[i], ok };
  liveFlush();
}

// Command output: the last 4,000 characters, written at most every 200 ms.
let outTimer = null;
function liveOutput(text) {
  live.output = stripAnsi(text).slice(-OUTPUT_KEEP);
  if (!outTimer) outTimer = setTimeout(liveFlush, OUTPUT_FLUSH_MS);
}

// Is a viewer there? The server touches the file each time the view asks for state.
function watched() {
  try {
    return Date.now() - statSync(liveFile('watching')).mtimeMs < WATCH_FRESH_MS;
  } catch {
    return false;
  }
}

// The picture: Chromium's screencast over a CDP session, only while watched, only the last frame kept.
const cap = { on: false, page: null, cdp: null, latest: null, last: 0, timer: null, starting: false };

function flushFrame() {
  cap.timer = null;
  const data = cap.latest;
  cap.latest = null;
  if (!data || !cap.on) return;
  liveWrite('frame.jpg', Buffer.from(data, 'base64'));
  cap.last = Date.now();
  live.frame += 1;
  liveFlush();
}

function onFrame(cdp, params) {
  // Every frame is acknowledged, or the browser stops sending.
  cdp.send('Page.screencastFrameAck', { sessionId: params.sessionId }).catch(() => {});
  if (!cap.on) return;
  cap.latest = params.data;
  const wait = FRAME_GAP_MS - (Date.now() - cap.last);
  if (wait <= 0) flushFrame();
  else if (!cap.timer) cap.timer = setTimeout(flushFrame, wait);
}

async function stopCapture() {
  const cdp = cap.cdp;
  cap.on = false;
  cap.latest = null;
  if (cap.timer) {
    clearTimeout(cap.timer);
    cap.timer = null;
  }
  try {
    if (cdp) await cdp.send('Page.stopScreencast');
  } catch {
    // The page is gone.
  }
}

async function startCapture() {
  if (cap.on || cap.starting || !browser || closing) return;
  cap.starting = true;
  try {
    const page = browser.page;
    if (cap.page !== page || !cap.cdp) {
      const cdp = await page.context().newCDPSession(page);
      cdp.on('Page.screencastFrame', (params) => onFrame(cdp, params));
      cap.cdp = cdp;
      cap.page = page;
    }
    cap.on = true;
    await cap.cdp.send('Page.startScreencast', { format: 'jpeg', quality: 60, maxWidth: 1280, maxHeight: 800 });
  } catch {
    cap.on = false;
    cap.cdp = null;
    cap.page = null;
  } finally {
    cap.starting = false;
  }
}

// Starts or stops the capture to match the viewer. Called every 500 ms, when a browser opens and when a case starts.
async function syncCapture() {
  if (!liveOn || closing) return;
  const w = watched();
  if (w && !cap.on) await startCapture();
  else if (!w && cap.on) await stopCapture();
}

// A page that navigated may have lost the screencast: start it again, with a fresh session.
async function restartCapture() {
  if (!cap.on) return;
  await stopCapture();
  cap.cdp = null;
  cap.page = null;
  await syncCapture();
}

let watchTimer = null;
function startWatching() {
  if (watchTimer) return;
  watchTimer = setInterval(() => void syncCapture().catch(() => {}), WATCH_CHECK_MS);
  watchTimer.unref();
}
function stopWatching() {
  if (watchTimer) clearInterval(watchTimer);
  watchTimer = null;
}

// ---------- command steps ----------

const killGroup = (child) => {
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
    else process.kill(-child.pid, 'SIGKILL');
  } catch {
    try {
      child.kill('SIGKILL');
    } catch {
      // Already gone.
    }
  }
};

const ZERO_TESTS = [/^# tests 0\s*$/m, /No test files found/i, /No tests found/i, /^\s*Tests:\s+0 total/m, /no tests ran/i, /collected 0 items/i, /Tests\s+no tests/i];

// Runs one shell command in the repo root: { exit, output, timedOut }. `output` is the last OUTPUT_KEEP characters. `extraEnv` is
// added to the environment (SHIPLINE_QA_URL); `onText(text)` gets the text so far, for the live view.
function runShell(command, timeoutSec, extraEnv = {}, onText = null) {
  return new Promise((resolve) => {
    const env = { ...process.env, ...extraEnv };
    delete env.ELECTRON_RUN_AS_NODE; // the wrapper set it for this script; a command is not the app's own Node
    delete env.SHIPLINE_MACHINE;
    const isWin = process.platform === 'win32';
    // cmd takes the line as it is, inside one pair of quotes: Node's own quoting (\\") would break a command that has quotes.
    const child = spawn(isWin ? 'cmd' : '/bin/sh', isWin ? ['/d', '/s', '/c', `"${command}"`] : ['-c', command], {
      windowsVerbatimArguments: isWin,
      cwd: root,
      env,
      detached: !isWin,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let text = '';
    const take = (d) => {
      text = (text + d.toString('utf8')).slice(-2_000_000);
      if (onText) onText(text);
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup(child);
    }, timeoutSec * 1000);
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ exit: null, output: `${e.message}`, full: '', timedOut: false });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ exit: typeof code === 'number' ? code : null, output: text.slice(-OUTPUT_KEEP), full: text, timedOut });
    });
  });
}

function outputMatches(full, expectOutput) {
  const m = /^\/(.+)\/([a-z]*)$/s.exec(expectOutput);
  if (m) {
    try {
      return new RegExp(m[1], m[2]).test(full);
    } catch {
      return false;
    }
  }
  return full.includes(expectOutput);
}

const USES_QA_URL = /\$\{?SHIPLINE_QA_URL\b|%SHIPLINE_QA_URL%/;

// Does this command name Preview's own address (the dev app's URL)? Only meaningful when a QA command is set.
function namesPreview(command) {
  const d = devServerFor(root);
  if (!d) return false;
  let port;
  try {
    port = new URL(d.url).port;
  } catch {
    return false;
  }
  if (!port) return false;
  return new RegExp(`(?:localhost|127\\.0\\.0\\.1|0\\.0\\.0\\.0|\\[::1\\]):${port}(?![0-9])`, 'i').test(command);
}

// -> { status, reason, evidence }. `appAddress()` is asked (once for the run) only for a case with a command that uses $SHIPLINE_QA_URL.
async function runCommandCase(c, approval, ctx, appAddress) {
  const steps = c.run.filter((s) => s.step === 'command');
  if (!steps.length) return { status: 'not-run', reason: 'No steps to run', evidence: [] };
  if (!approval.ok) return { status: 'not-run', reason: approval.reason, evidence: [] };
  const evidence = [];
  for (const s of steps) {
    const d = bashDecision(s.command, ctx);
    if (d.decision !== 'allow') return { status: 'not-run', reason: `Needs your OK: ${d.reason} Run it yourself or change the case.`, evidence };
  }
  if (qaCommand() && steps.some((s) => namesPreview(s.command))) {
    return { status: 'not-run', reason: 'It uses the app in Preview, not the QA copy.', evidence };
  }
  const extraEnv = {};
  if (steps.some((s) => USES_QA_URL.test(s.command))) {
    const a = await appAddress();
    if (!a.url) return { status: 'not-run', reason: a.reason, evidence };
    extraEnv.SHIPLINE_QA_URL = a.url;
  }
  for (const [i, s] of steps.entries()) {
    liveStepStart(i, s.command);
    const r = await runShell(s.command, s.timeout || COMMAND_DEFAULT_TIMEOUT, extraEnv, liveOutput);
    liveSet({ output: stripAnsi(r.full).slice(-OUTPUT_KEEP) });
    evidence.push({ kind: 'output', command: s.command, exit: r.exit, output: r.output });
    const fail = (reason) => {
      liveStepEnd(i, false);
      return { status: 'failed', reason, evidence };
    };
    if (r.timedOut) return fail(`Timed out after ${s.timeout || COMMAND_DEFAULT_TIMEOUT}s`);
    const want = s.expectExit === undefined ? 0 : s.expectExit;
    if (r.exit !== want) return fail(`Exit ${r.exit === null ? 'none (it did not run)' : r.exit}, expected ${want}`);
    if (s.expectOutput && !outputMatches(r.full, s.expectOutput)) return fail(`The output doesn't contain ${s.expectOutput}`);
    if (c.type === 'unit' && ZERO_TESTS.some((re) => re.test(r.full))) return fail('No test matched');
    liveStepEnd(i, true);
  }
  return { status: 'passed', reason: '', evidence };
}

// ---------- ui steps ----------

const STEP_TIMEOUT_MS = 15_000;
const CASE_TIMEOUT_MS = 120_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// What the browser needs from the app, or a reason it can't be used.
function browserEnv() {
  const runtime = process.env.SHIPLINE_DESKTOP_RUNTIME;
  const pw = process.env.SHIPLINE_QA_PLAYWRIGHT;
  if (!runtime || !pw) return { reason: 'UI cases run in the Shipline app' };
  return { runtime, pw, appFolder: process.env.SHIPLINE_QA_APP || null };
}

// The env of the QA instance: this process's, without ELECTRON_RUN_AS_NODE (the app's node shim sets it, and Electron would
// start as plain Node) and without the other SHIPLINE_ variables, then what QA mode reads.
function qaLaunchEnv(env, parentPid, appFolder) {
  const out = {};
  for (const [k, v] of Object.entries(env)) if (k !== 'ELECTRON_RUN_AS_NODE' && !k.startsWith('SHIPLINE_') && v !== undefined) out[k] = v;
  out.SHIPLINE_QA_BROWSER = '1';
  out.SHIPLINE_QA_PARENT = String(parentPid);
  if (appFolder) out.SHIPLINE_QA_APP = appFolder;
  return out;
}

async function launchBrowser(env) {
  const { _electron } = createRequire(import.meta.url)(path.join(env.pw, 'index.js'));
  const opts = { executablePath: env.runtime, env: qaLaunchEnv(process.env, process.pid, env.appFolder), timeout: 30_000 };
  if (env.appFolder) opts.args = [env.appFolder];
  const app = await _electron.launch(opts);
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1280, height: 800 });
  browser = { app, page };
  void syncCapture().catch(() => {}); // a viewer who is already there sees this browser at once
  return browser;
}

async function closeBrowser() {
  const b = browser;
  browser = null;
  cap.on = false;
  cap.cdp = null;
  cap.page = null;
  cap.latest = null;
  if (cap.timer) {
    clearTimeout(cap.timer);
    cap.timer = null;
  }
  try {
    if (b && b.app) await b.app.close();
  } catch {
    // A crashed instance is already gone.
  }
}

function locatorOf(page, t) {
  if (t.role) return page.getByRole(t.role, t.name ? { name: t.name } : undefined);
  if (t.label) return page.getByLabel(t.label);
  if (t.text) return page.getByText(t.text);
  return page.getByTestId(t.testId);
}

async function poll(check, what) {
  const end = Date.now() + STEP_TIMEOUT_MS;
  for (;;) {
    let ok = false;
    try {
      ok = await check();
    } catch {
      ok = false;
    }
    if (ok) return;
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await sleep(200);
  }
}

// Does the page's URL have this path (and query, when the path has one)?
function atPath(page, p) {
  const u = new URL(page.url());
  return p.includes('?') ? `${u.pathname}${u.search}` === p : u.pathname === p;
}

async function doStep(page, s, base, shot) {
  const to = { timeout: STEP_TIMEOUT_MS };
  switch (s.step) {
    case 'goto': {
      const url = new URL(s.path, base);
      if (url.origin !== base.origin) throw new Error('A goto step stays on the dev app');
      await page.goto(url.href, { timeout: STEP_TIMEOUT_MS, waitUntil: 'load' });
      return;
    }
    case 'click': return void (await locatorOf(page, s.target).first().click(to));
    case 'fill': return void (await locatorOf(page, s.target).first().fill(s.value, to));
    case 'press': return void (await page.keyboard.press(s.key));
    case 'select': return void (await locatorOf(page, s.target).first().selectOption(s.value, to));
    case 'expectText':
      if (!s.target) return void (await page.getByText(s.text).first().waitFor({ state: 'visible', ...to }));
      return void (await poll(async () => ((await locatorOf(page, s.target).first().innerText({ timeout: 2000 })) || '').includes(s.text), `the text "${s.text}"`));
    case 'expectVisible': return void (await locatorOf(page, s.target).first().waitFor({ state: 'visible', ...to }));
    case 'expectHidden': return void (await locatorOf(page, s.target).first().waitFor({ state: 'hidden', ...to }));
    case 'expectUrl': return void (await poll(() => atPath(page, s.path), `the page to be at ${s.path}`));
    case 'wait': return void (await sleep(s.ms));
    case 'shot': return void (await shot(s.caption));
    default: throw new Error(`Unknown step ${s.step}`);
  }
}

const firstLine = (e) => String((e && e.message) || e).split('\n')[0].slice(0, 500);

async function runUiCase(c, base, env) {
  const evidence = [];
  const dir = path.join(taskDir, 'evidence');
  let n = 0;
  const shot = async (caption) => {
    mkdirSync(dir, { recursive: true });
    n += 1;
    const rel = `evidence/${c.id}-${n}.png`;
    await browser.page.screenshot({ path: path.join(taskDir, ...rel.split('/')) });
    evidence.push({ kind: 'screenshot', path: rel, caption });
  };
  const body = async () => {
    if (!browser) await launchBrowser(env);
    const page = browser.page;
    // A fresh page for each case: blank, with the cookies and site data of the dev app cleared.
    await page.goto('about:blank');
    try {
      await page.context().clearCookies();
      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Storage.clearDataForOrigin', { origin: base.origin, storageTypes: 'all' });
    } catch {
      // Best effort: a context without CDP keeps its data.
    }
    await restartCapture(); // the page was cleared: the screencast starts again, so the picture follows this case
    for (const [i, s] of c.run.entries()) {
      // The step's record comes first; a screenshot it takes follows it.
      const rec = { kind: 'step', text: stepText(s), ok: true };
      evidence.push(rec);
      liveStepStart(i);
      try {
        await doStep(page, s, base, shot);
        liveStepEnd(i, true);
        if (s.step === 'goto') await restartCapture();
      } catch (e) {
        const error = firstLine(e);
        rec.ok = false;
        rec.error = error;
        liveStepEnd(i, false);
        try {
          await shot(`Failed: ${stepText(s)}`);
        } catch {
          // No screenshot of a crashed page.
        }
        return { status: 'failed', reason: `${stepText(s)}: ${error}`, evidence };
      }
    }
    return { status: 'passed', reason: '', evidence };
  };
  let timer;
  const limit = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ status: 'failed', reason: `The case took longer than ${CASE_TIMEOUT_MS / 1000}s`, evidence, hung: true }), CASE_TIMEOUT_MS);
  });
  try {
    const r = await Promise.race([body(), limit]);
    if (r.hung) await closeBrowser();
    return r;
  } catch (e) {
    // The browser crashed or could not start: this case fails; the next one launches it again.
    await closeBrowser();
    return { status: 'failed', reason: `The QA browser failed: ${firstLine(e)}`, evidence };
  } finally {
    clearTimeout(timer);
  }
}

// How long to wait for the app: Preview's to appear, or the QA copy's to answer.
function devWaitMs() {
  const ms = Number(flags['dev-wait-ms'] !== undefined ? flags['dev-wait-ms'] : process.env.SHIPLINE_QA_DEV_WAIT_MS);
  return Number.isFinite(ms) && ms >= 0 && (flags['dev-wait-ms'] !== undefined || (process.env.SHIPLINE_QA_DEV_WAIT_MS !== undefined && process.env.SHIPLINE_QA_DEV_WAIT_MS !== '')) ? ms : 90_000;
}

// The dev app's URL: the one the app's Preview started for this checkout, waiting for it to appear.
async function waitForDevApp() {
  const end = Date.now() + devWaitMs();
  for (;;) {
    const d = devServerFor(root);
    if (d) return d;
    if (Date.now() >= end) return null;
    await sleep(Math.min(500, Math.max(0, end - Date.now())));
  }
}

// ---------- the QA copy of the app (commands.qa) ----------
// A separate copy of the app for this run, so QA never touches what Preview runs (or its data). It is started once, in its own
// process group, and ended with the run. Its address is only a port that group itself listens on: Preview's is never used, and
// when the copy fails there is no fallback to Preview.

const qaCommand = () => (cfg.commands && typeof cfg.commands.qa === 'string' ? cfg.commands.qa.trim() : '');
const lsofBin = () => process.env.SHIPLINE_LSOF_BIN || 'lsof';

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

// The TCP ports the process group `pgid` listens on (numbers), or null when lsof can't be run.
function groupPorts(pgid) {
  return new Promise((resolve) => {
    try {
      execFile(lsofBin(), ['-a', '-g', String(pgid), '-iTCP', '-sTCP:LISTEN', '-nP', '-Fn'], { timeout: 5000, windowsHide: true }, (err, stdout) => {
        // lsof exits 1 when it finds nothing: that is an answer (none), not a failure.
        if (err && (err.code === 'ENOENT' || err.killed || (err.code !== 1 && !stdout))) return resolve(null);
        const ports = new Set();
        for (const line of String(stdout || '').split('\n')) {
          const m = /^n.*:(\d+)$/.exec(line.trim());
          if (m) ports.add(Number(m[1]));
        }
        resolve([...ports]);
      });
    } catch {
      resolve(null);
    }
  });
}

// Does something answer HTTP on this port (any status)? Both loopback addresses are tried.
function answers(port) {
  const probe = (host) =>
    new Promise((resolve) => {
      const req = http.request({ host, port, path: '/', method: 'GET', timeout: 2000 }, (res) => {
        res.resume();
        resolve(true);
      });
      req.on('timeout', () => {
        req.destroy();
        resolve(false);
      });
      req.on('error', () => resolve(false));
      req.end();
    });
  return probe('127.0.0.1').then((ok) => ok || probe('::1'));
}

// The ports named in local URLs in the copy's output, in order.
function printedPorts(text) {
  const out = [];
  for (const line of stripAnsi(text).split(/\r\n|\n|\r/)) {
    const u = findLocalUrl(line);
    if (!u) continue;
    try {
      const p = Number(new URL(u).port);
      if (p) out.push(p);
    } catch {
      // Not a URL.
    }
  }
  return out;
}

const lastLines = (text, n = 8) => stripAnsi(text).replace(/\s+$/, '').split(/\r\n|\n|\r/).slice(-n).join('\n').slice(-800);

// Ends the QA copy: SIGTERM to its group, SIGKILL after 5 s.
async function endCopy() {
  const c = qaCopy;
  if (!c || c.ended) return;
  signalGroup(c.pid, true);
  const end = Date.now() + 5000;
  while (groupAlive(c.pid) && Date.now() < end) await sleep(100);
  if (groupAlive(c.pid)) signalGroup(c.pid, false);
  c.ended = true;
}

// -> { url } once the copy answers on a port its own group listens on, else { reason }.
async function startCopy(command, ctx) {
  const d = bashDecision(command, ctx);
  if (d.decision !== 'allow') return { reason: `The QA command can't run: ${d.reason}` };
  if (process.platform === 'win32') return { reason: "The QA command can't be used here: QA can't tell which port the copy listens on (no lsof)." };
  const probe = spawnSync(lsofBin(), ['-h'], { timeout: 5000 });
  if (probe.error && probe.error.code === 'ENOENT') return { reason: "The QA command can't be used here: QA can't tell which port the copy listens on (lsof is not installed)." };
  const wanted = await freePort();
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (k !== 'ELECTRON_RUN_AS_NODE' && !k.startsWith('SHIPLINE_') && v !== undefined) env[k] = v;
  env.PORT = String(wanted);
  const shell = process.env.SHELL && path.isAbsolute(process.env.SHELL) && existsSync(process.env.SHELL) ? process.env.SHELL : '/bin/sh';
  const child = spawn(shell, ['-c', command], { cwd: root, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const copy = { child, pid: child.pid, started: null, output: '', ended: false, gone: false, code: null };
  qaCopy = copy;
  const take = (chunk) => {
    copy.output = (copy.output + chunk.toString('utf8')).slice(-20_000);
  };
  child.stdout.on('data', take);
  child.stderr.on('data', take);
  child.on('error', (e) => {
    copy.output += `${e.message}\n`;
    copy.gone = true;
  });
  child.on('exit', (code) => {
    copy.gone = true;
    copy.code = code;
  });
  if (!Number.isInteger(child.pid)) {
    await sleep(50);
    return { reason: `The QA command didn't start the app: ${lastLines(copy.output) || 'it did not run'}` };
  }
  copy.started = startedAt(child.pid);
  lockData.qa = { pid: child.pid, started: copy.started };
  try {
    writeLock();
  } catch {
    // The lock only helps a later run find a stray copy.
  }
  const failed = async (why) => {
    await endCopy();
    return { reason: `${why}${lastLines(copy.output) ? `\n${lastLines(copy.output)}` : ''}` };
  };
  const end = Date.now() + devWaitMs();
  let several = null;
  for (;;) {
    // A copy that exited with an error, or exited and left nothing running, is a copy that did not start.
    if (copy.gone && ((copy.code !== null && copy.code !== 0) || !groupAlive(copy.pid))) return failed("The QA command didn't start the app");
    const ports = await groupPorts(copy.pid);
    if (ports === null) return failed("The QA command can't be used here: QA can't tell which port the copy listens on (lsof failed)");
    if (ports.length) {
      const own = printedPorts(copy.output).find((p) => ports.includes(p));
      const port = own || (ports.includes(wanted) ? wanted : ports.length === 1 ? ports[0] : null);
      if (port) {
        if (await answers(port)) return { url: `http://localhost:${port}` };
      } else several = ports;
    }
    if (Date.now() >= end) break;
    await sleep(Math.min(300, Math.max(0, end - Date.now())));
  }
  if (several) return failed(`The QA command listens on several ports (${several.join(', ')}) and did not print which one is the app's address`);
  return failed("The QA command didn't start the app (it did not answer in time)");
}

// ---------- the run ----------

async function main() {
  const manifest = readManifest(root, taskDir);
  if (!manifest) die(`no manifest.json in ${taskDir}`);
  takeLock();
  const { data } = readCases();
  const snapshot = data.cases; // the definitions this run works from
  const ids = flags.all === true ? snapshot.map((c) => c.id) : pos;
  // `--round` with no ids counts a fix round that has no case to rerun (a security-only fix): it adds one to `rounds` and runs nothing.
  const countOnly = !ids.length && flags.round === true && flags.all !== true;
  if (!ids.length && !countOnly) die('usage: qa-run.mjs <case id>... | --all [--round]  (--round alone only counts a round)');
  for (const id of ids) if (!snapshot.some((c) => c.id === id)) die(`no case ${id} in ${TEST_CASES_FILE}`);
  const selected = snapshot.filter((c) => ids.includes(c.id));

  // A case an interrupted run left `running` was not run.
  for (const c of snapshot) {
    if (c.status === 'running') writeResult(c, { status: 'not-run', reason: 'interrupted' }, false);
  }
  const rounds = data.rounds + (flags.round === true ? 1 : 0);
  if (flags.round === true) writeTop({ rounds });
  if (countOnly) {
    console.log(`Round ${rounds} counted; no case to rerun.`);
    return;
  }

  // The run's own progress, and the live folder: both exist before the QA copy starts.
  run.total = selected.length;
  writeTop({ lastRun: { ...run } });
  liveInit();
  startWatching();

  // An approval by Auto mode holds only in the app chat it was made for: the session comes from the environment of this process
  // (the chat's own), never from --session, which another chat could pass.
  const approval = commandsApproval(manifest, snapshot, { session: process.env.SHIPLINE_SESSION || null, uiChat: process.env.SHIPLINE_UI_CHAT === '1' });
  const ctx = makeMatchCtx(root, root, cfg);
  const benv = browserEnv();
  // The address of the app QA uses, found once: the QA copy when commands.qa is set (never Preview then), else Preview's.
  let addressMemo = null;
  const appAddress = () => {
    if (!addressMemo) {
      addressMemo = (async () => {
        if (qaCommand()) return startCopy(qaCommand(), ctx);
        const d = await waitForDevApp();
        let url = null;
        if (d) {
          try {
            url = new URL(d.url).href;
          } catch {
            url = null;
          }
        }
        return url ? { url } : { reason: "No dev app: start it from Shipline's Preview (or set commands.dev)" };
      })();
    }
    return addressMemo;
  };
  if (qaCommand()) {
    const needsPage = !benv.reason && selected.some((c) => c.type === 'ui' && c.run.length);
    const needsUrl = approval.ok && selected.some((c) => c.type !== 'ui' && c.run.some((s) => s.step === 'command' && USES_QA_URL.test(s.command)));
    if (needsPage || needsUrl) {
      liveSet({ phase: 'starting' });
      await appAddress();
      liveSet({ phase: 'case' });
    }
  }

  const results = [];
  for (const c of selected) {
    let r;
    if (c.type === 'ui') {
      if (!c.run.length) r = { status: 'not-run', reason: c.reason || 'No steps to run', evidence: [] };
      else if (benv.reason) r = { status: 'not-run', reason: benv.reason, evidence: [] };
      else {
        const a = await appAddress();
        let base = null;
        if (a.url) {
          try {
            base = new URL(a.url);
          } catch {
            base = null;
          }
        }
        if (!base) r = { status: 'not-run', reason: a.reason || "No dev app: start it from Shipline's Preview (or set commands.dev)", evidence: [] };
        else {
          run.current = c.id;
          writeResult(c, { status: 'running', reason: undefined, round: rounds });
          liveCase(c);
          r = await runUiCase(c, base, benv);
        }
      }
    } else {
      if (c.run.some((s) => s.step === 'command')) {
        run.current = c.id;
        writeResult(c, { status: 'running', reason: undefined, round: rounds });
        liveCase(c);
      }
      r = await runCommandCase(c, approval, ctx, appAddress);
      if (!c.run.length && c.reason) r.reason = c.reason;
    }
    countCase(r.status);
    writeResult(c, { status: r.status, reason: r.reason || undefined, round: rounds, evidence: r.evidence });
    results.push({ id: c.id, ...r });
    console.log(`${c.id} ${r.status}${r.reason ? `: ${r.reason}` : ''}`);
  }
  await closeBrowser();
  run.ended = 'finished';
  writeTop({ lastRun: { ...run } });
  // The readable copy follows the results.
  try {
    const fresh = readCases();
    writeFileSync(path.join(taskDir, TEST_CASES_MD), renderTestCasesMd(fresh.data));
  } catch {
    // The md is a convenience; the json is the record.
  }
  const count = (st) => results.filter((r) => r.status === st).length;
  console.log(`\n${results.length} ${results.length === 1 ? 'case' : 'cases'} run: ${count('passed')} passed, ${count('failed')} failed, ${count('not-run')} not run (round ${rounds}).`);
}

try {
  await main();
} catch (e) {
  console.error(`shipline: ${(e && e.message) || e}`);
  await cleanup();
  process.exit(1);
}
await cleanup();
process.exit(0);
