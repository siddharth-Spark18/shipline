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
//     The app under test is the dev server the app's Preview started: this script never starts one.
// --round counts one fix round (rounds + 1 in test-cases.json); with no ids it only counts the round and runs nothing. One run at a time per task (qa-run.lock).
// Node 18+, no dependencies: playwright-core is only imported from the app's path.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import {
  COMMAND_DEFAULT_TIMEOUT, OUTPUT_KEEP, TEST_CASES_FILE, TEST_CASES_MD, bashDecision, commandsApproval, devServerFor, findRoot,
  loadConfig, makeMatchCtx, readJson, readManifest, readSession, renderTestCasesMd, stepText, tasksDir, validateTestCases, writeJson,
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

let held = false; // this process owns the lock file
function takeLock() {
  mkdirSync(taskDir, { recursive: true });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(lockFile, JSON.stringify({ pid: process.pid, at: now() }), { flag: 'wx' });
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
      rmSync(lockFile, { force: true });
    }
  }
  die('Could not take the QA run lock.');
}

let browser = null; // { app, page } once launched
let closing = false;
async function cleanup() {
  if (closing) return;
  closing = true;
  try {
    if (browser && browser.app) await browser.app.close();
  } catch {
    // Already gone.
  }
  if (held) rmSync(lockFile, { force: true });
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
  process.on(sig, () => {
    cleanup().finally(() => process.exit(130));
  });
}
process.on('exit', () => {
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

// Merges the result fields of one case (by id) into the file as it is now, written atomically. Stops when the case's
// definition no longer matches the snapshot the run started from.
function writeResult(snapshotCase, fields) {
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
  writeJson(casesFile, raw);
}

function writeTop(fields) {
  const { raw } = readCases();
  Object.assign(raw, fields);
  writeJson(casesFile, raw);
}

// ---------- command steps ----------

const killGroup = (child) => {
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F']);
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

// Runs one shell command in the repo root: { exit, output, timedOut }. `output` is the last OUTPUT_KEEP characters.
function runShell(command, timeoutSec) {
  return new Promise((resolve) => {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE; // the wrapper set it for this script; a command is not the app's own Node
    delete env.SHIPLINE_MACHINE;
    const isWin = process.platform === 'win32';
    const child = spawn(isWin ? 'cmd' : '/bin/sh', isWin ? ['/d', '/s', '/c', command] : ['-c', command], {
      cwd: root,
      env,
      detached: !isWin,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let text = '';
    const take = (d) => {
      text = (text + d.toString('utf8')).slice(-2_000_000);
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

// -> { status, reason, evidence }
async function runCommandCase(c, approval, ctx) {
  const steps = c.run.filter((s) => s.step === 'command');
  if (!steps.length) return { status: 'not-run', reason: 'No steps to run', evidence: [] };
  if (!approval.ok) return { status: 'not-run', reason: approval.reason, evidence: [] };
  const evidence = [];
  for (const s of steps) {
    const d = bashDecision(s.command, ctx);
    if (d.decision !== 'allow') return { status: 'not-run', reason: `Needs your OK: ${d.reason} Run it yourself or change the case.`, evidence };
  }
  for (const s of steps) {
    const r = await runShell(s.command, s.timeout || COMMAND_DEFAULT_TIMEOUT);
    evidence.push({ kind: 'output', command: s.command, exit: r.exit, output: r.output });
    if (r.timedOut) return { status: 'failed', reason: `Timed out after ${s.timeout || COMMAND_DEFAULT_TIMEOUT}s`, evidence };
    const want = s.expectExit === undefined ? 0 : s.expectExit;
    if (r.exit !== want) return { status: 'failed', reason: `Exit ${r.exit === null ? 'none (it did not run)' : r.exit}, expected ${want}`, evidence };
    if (s.expectOutput && !outputMatches(r.full, s.expectOutput)) return { status: 'failed', reason: `The output doesn't contain ${s.expectOutput}`, evidence };
    if (c.type === 'unit' && ZERO_TESTS.some((re) => re.test(r.full))) return { status: 'failed', reason: 'No test matched', evidence };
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
  return browser;
}

async function closeBrowser() {
  const b = browser;
  browser = null;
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
    for (const s of c.run) {
      // The step's record comes first; a screenshot it takes follows it.
      const rec = { kind: 'step', text: stepText(s), ok: true };
      evidence.push(rec);
      try {
        await doStep(page, s, base, shot);
      } catch (e) {
        const error = firstLine(e);
        rec.ok = false;
        rec.error = error;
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

// The dev app's URL: the one the app's Preview started for this checkout, waiting for it to appear.
async function waitForDevApp() {
  const ms = Number(flags['dev-wait-ms'] !== undefined ? flags['dev-wait-ms'] : process.env.SHIPLINE_QA_DEV_WAIT_MS);
  const wait = Number.isFinite(ms) && ms >= 0 && (flags['dev-wait-ms'] !== undefined || (process.env.SHIPLINE_QA_DEV_WAIT_MS !== undefined && process.env.SHIPLINE_QA_DEV_WAIT_MS !== '')) ? ms : 90_000;
  const end = Date.now() + wait;
  for (;;) {
    const d = devServerFor(root);
    if (d) return d;
    if (Date.now() >= end) return null;
    await sleep(Math.min(500, Math.max(0, end - Date.now())));
  }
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
    if (c.status === 'running') writeResult(c, { status: 'not-run', reason: 'interrupted' });
  }
  const rounds = data.rounds + (flags.round === true ? 1 : 0);
  if (flags.round === true) writeTop({ rounds });
  if (countOnly) {
    console.log(`Round ${rounds} counted; no case to rerun.`);
    return;
  }

  const approval = commandsApproval(manifest, snapshot);
  const ctx = makeMatchCtx(root, root, cfg);
  const benv = browserEnv();
  let base; // URL of the dev app, once looked for
  let baseReason = null;
  const results = [];
  for (const c of selected) {
    let r;
    if (c.type === 'ui') {
      if (!c.run.length) r = { status: 'not-run', reason: c.reason || 'No steps to run', evidence: [] };
      else if (benv.reason) r = { status: 'not-run', reason: benv.reason, evidence: [] };
      else {
        if (base === undefined) {
          const d = await waitForDevApp();
          if (d) {
            try {
              base = new URL(d.url);
            } catch {
              base = null;
            }
          } else base = null;
          if (!base) baseReason = "No dev app: start it from Shipline's Preview (or set commands.dev)";
        }
        r = base ? undefined : { status: 'not-run', reason: baseReason, evidence: [] };
        if (!r) {
          writeResult(c, { status: 'running', reason: undefined, round: rounds });
          r = await runUiCase(c, base, benv);
        }
      }
    } else {
      if (c.run.some((s) => s.step === 'command')) writeResult(c, { status: 'running', reason: undefined, round: rounds });
      r = await runCommandCase(c, approval, ctx);
      if (!c.run.length && c.reason) r.reason = c.reason;
    }
    writeResult(c, { status: r.status, reason: r.reason || undefined, round: rounds, evidence: r.evidence });
    results.push({ id: c.id, ...r });
    console.log(`${c.id} ${r.status}${r.reason ? `: ${r.reason}` : ''}`);
  }
  await closeBrowser();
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
