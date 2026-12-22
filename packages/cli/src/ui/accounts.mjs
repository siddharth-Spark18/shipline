// Accounts & tools for the desktop app (`startServer({ desktop: true })` only; `shipline ui` never registers these routes):
// detect Claude Code, git, GitHub (gh) and Jira, and fix each from the UI (install, sign in, update, connect) through one
// background job at a time. Progress goes out as the SSE event `accounts` on the single live-events stream. Shipline holds
// no credentials: every sign-in stays with its own tool; the only thing stored is accounts.json ({ jiraServerName }).
// Node 22+, no dependencies (unzip is macOS's ditto).
import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { shiplineHome } from '../store.mjs';
import { gitRootOf } from './repo.mjs';
import { initBlocked } from './git-init-safety.mjs';
import { MIN_CLAUDE_VERSION, claudeHealth, findClaude } from './claude.mjs';
import { HttpError, laptopOnly } from './http.mjs';
import { jiraServer } from './stream.mjs';

const STATUS_TTL_MS = 30_000;
const LOGIN_TIMEOUT_MS = 10 * 60_000;
const GIT_POLL_LIMIT_MS = 60 * 60_000;
const LOG_LINES = 200;
const RUN_TIMEOUT_MS = 15_000;
const MCP_LIST_TIMEOUT_MS = 60_000;

const CLAUDE_INSTALL_URL = 'https://claude.ai/install.sh';
const GH_RELEASE_API = 'https://api.github.com/repos/cli/cli/releases/latest';
const JIRA_MCP_NAME = 'shipline-jira';
const JIRA_MCP_URL = 'https://mcp.atlassian.com/v2/mcp';
const GH_DEVICE_URL = 'https://github.com/login/device';
const SCRIPT_BIN = '/usr/bin/script';

const ACTIONS = {
  claude: ['install', 'login', 'update'],
  git: ['install'],
  gh: ['install', 'login', 'logout'],
  jira: ['connect', 'disconnect'],
};

const OFFLINE_CODES = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNREFUSED',
  'ENETUNREACH',
  'ENETDOWN',
  'EHOSTUNREACH',
  'ETIMEDOUT',
  'ECONNRESET',
]);

// ---------- paths and small helpers ----------

export const toolsDir = () => path.join(shiplineHome(), 'tools');
export const toolsBin = () => path.join(toolsDir(), 'bin');
const appGhBin = () => path.join(toolsDir(), 'gh', 'bin', 'gh');
const accountsFile = () => path.join(shiplineHome(), 'accounts.json');
const xcodeBin = () => process.env.SHIPLINE_XCODE_SELECT_BIN || 'xcode-select';
const ghOverride = () => process.env.SHIPLINE_GH_BIN || null;

// The ANSI and OSC-8 escape codes, `\r`, backspaces and the pty's echoed "^D" removed. The visible text of an OSC-8 link is
// the link itself, so the URL survives.
const OSC = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;
const CSI = /\u001b\[[0-9;?]*[ -/]*[@-~]/g;
export function cleanOutput(text) {
  return String(text)
    .replace(OSC, '')
    .replace(CSI, '')
    .replace(/\^D\u0008*/g, '')
    .replace(/\u0008/g, '')
    .replace(/\r\n?/g, '\n');
}

// The first https URL with the given prefix in raw terminal output: the OSC-8 link target when there is one (whole, never
// cut by the terminal's width), else the visible text.
export function findUrl(raw, prefix) {
  const text = String(raw);
  const osc = /\u001b\]8;[^;\u0007\u001b]*;(https:\/\/[^\u0007\u001b]+)(?:\u0007|\u001b\\)/g;
  let m;
  while ((m = osc.exec(text))) if (m[1].startsWith(prefix)) return m[1];
  const plain = new RegExp(`${prefix.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^\\s\\u001b]*`);
  const hit = plain.exec(cleanOutput(text));
  return hit ? hit[0] : null;
}

function run(bin, args, { timeoutMs = RUN_TIMEOUT_MS, env } = {}) {
  return new Promise((resolve) => {
    execFile(
      bin,
      args,
      { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, env: env || process.env },
      (err, stdout, stderr) => {
        resolve({
          ok: !err,
          code: err ? (typeof err.code === 'number' ? err.code : null) : 0,
          stdout: String(stdout),
          stderr: String(stderr),
        });
      },
    );
  });
}

function readAccounts() {
  try {
    const v = JSON.parse(readFileSync(accountsFile(), 'utf8'));
    return v && typeof v === 'object' && typeof v.jiraServerName === 'string' ? v : {};
  } catch {
    return {};
  }
}
function writeAccounts(value) {
  const file = accountsFile();
  if (!value || !value.jiraServerName) return void rmSync(file, { force: true });
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 });
}

function isExecutable(file) {
  try {
    if (!statSync(file).isFile()) return false;
    accessSync(file, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

// The first `name` on `dirs` (default PATH), or null.
function findOnPath(name, dirs = String(process.env.PATH || '').split(path.delimiter)) {
  for (const dir of dirs) {
    if (!dir) continue;
    const file = path.join(dir, name);
    if (isExecutable(file)) return file;
  }
  return null;
}

// ---------- tools bin and the node shim (called by the server at start, desktop only) ----------

// Appends <home>/tools/bin to this process's PATH (so a system gh or node wins; chats inherit it) and writes a `node` shim
// there when no node is on PATH: committed-repo hooks (`node .shipline/bin/run-hook.mjs`) then run on the app's own binary.
export function prepareTools({ runtime = process.env.SHIPLINE_DESKTOP_RUNTIME } = {}) {
  const bin = toolsBin();
  const dirs = String(process.env.PATH || '').split(path.delimiter);
  // (Not counting the shim itself: it is there from an earlier start.)
  const hadNode =
    findOnPath(
      'node',
      dirs.filter((d) => d && path.resolve(d) !== path.resolve(bin)),
    ) !== null;
  if (!dirs.includes(bin)) process.env.PATH = [...dirs.filter(Boolean), bin].join(path.delimiter);
  try {
    mkdirSync(bin, { recursive: true });
    const shim = path.join(bin, 'node');
    if (!hadNode && runtime) {
      const text = `#!/bin/sh\n# Written by Shipline: runs the app's bundled Node, for the hooks of repos with Shipline committed.\nELECTRON_RUN_AS_NODE=1 exec '${String(runtime).replace(/'/g, `'\\''`)}' "$@"\n`;
      let current = null;
      try {
        current = readFileSync(shim, 'utf8');
      } catch {
        // none yet
      }
      if (current !== text) writeFileSync(shim, text, { mode: 0o755 });
      chmodSync(shim, 0o755);
    }
  } catch {
    // No tools folder: gh and the shim are then simply not available.
  }
}

// ---------- detection ----------

// `claude mcp list` -> [{ name, target, status: 'connected' | 'needs-auth' | 'failed' }]. Lines that don't look like a
// server ("Checking MCP server health…", blank) are skipped.
export function parseMcpList(text) {
  const out = [];
  const re = /^(.+?): (.+?)(?: \(([A-Za-z]+)\))? - (.+)$/;
  for (const line of cleanOutput(text).split('\n')) {
    const m = re.exec(line.trim());
    if (!m) continue;
    const label = m[4];
    const status = /needs auth/i.test(label)
      ? 'needs-auth'
      : /✓|^\W*connected/i.test(label) && !/fail/i.test(label)
        ? 'connected'
        : 'failed';
    out.push({ name: m[1], target: m[2], status });
  }
  return out;
}

// The Atlassian/Jira entry of a parsed list (the rule of stream.mjs jiraServer, over name and URL): { name, status } with
// status connected | needs-auth | failed | missing.
export function jiraFromList(entries) {
  const composite = entries.map((e) => ({ name: `${e.name} ${e.target}`, status: e.status }));
  const hit = jiraServer(composite);
  if (!hit || hit.name === null) return { name: null, status: 'missing' };
  const entry = entries[composite.findIndex((c) => c.name === hit.name)];
  return { name: entry.name, status: hit.status };
}

// `gh auth status` output -> true when signed in to github.com. gh exits 0 even when signed out, so the text decides.
export function ghSignedIn(text) {
  return /Logged in to github\.com/i.test(text) && !/not logged in/i.test(text);
}

async function claudeStatus() {
  const h = await claudeHealth(MIN_CLAUDE_VERSION, { desktop: true }).catch(() => null);
  if (!h || !h.installed)
    return { state: 'missing', version: null, minVersion: MIN_CLAUDE_VERSION, account: null };
  const state = !h.meetsMinVersion ? 'too-old' : !h.loggedIn ? 'signed-out' : 'ok';
  return {
    state,
    version: h.version,
    minVersion: MIN_CLAUDE_VERSION,
    account: h.loggedIn ? h.account || null : null,
  };
}

// `xcode-select -p` first: calling the /usr/bin/git stub without the Command Line Tools would pop Apple's dialog.
async function gitStatus() {
  if (process.env.SHIPLINE_XCODE_SELECT_BIN || process.platform === 'darwin') {
    const x = await run(xcodeBin(), ['-p']);
    if (!x.ok) return { state: 'missing', version: null };
  }
  const g = await run('git', ['--version']);
  const m = g.ok ? /git version (\S+)/i.exec(g.stdout) : null;
  return m ? { state: 'ok', version: m[1] } : { state: 'missing', version: null };
}

// { bin, source } of the gh to use: one on PATH ('system', outside our own tools/bin), else the app's download.
function findGh() {
  if (ghOverride()) return { bin: ghOverride(), source: 'system' };
  const dirs = String(process.env.PATH || '')
    .split(path.delimiter)
    .filter((d) => d && path.resolve(d) !== path.resolve(toolsBin()));
  const sys = findOnPath('gh', dirs);
  if (sys) return { bin: sys, source: 'system' };
  if (isExecutable(appGhBin())) return { bin: appGhBin(), source: 'app' };
  return null;
}

async function ghStatus() {
  const found = findGh();
  if (!found) return { state: 'missing', version: null, user: null, source: null };
  const v = await run(found.bin, ['--version']);
  const vm = v.ok ? /gh version (\S+)/i.exec(v.stdout) : null;
  if (!vm) return { state: 'missing', version: null, user: null, source: null };
  const a = await run(found.bin, ['auth', 'status', '--hostname', 'github.com']);
  if (!ghSignedIn(a.stdout + a.stderr))
    return { state: 'signed-out', version: vm[1], user: null, source: found.source };
  const u = await run(found.bin, ['api', 'user', '--jq', '.login']);
  const login = u.ok ? u.stdout.trim() : '';
  return { state: 'ok', version: vm[1], user: login || null, source: found.source };
}

async function jiraStatus(claude) {
  const none = { state: 'missing', via: null, ownedByApp: false };
  const bin = findClaude();
  if (!bin || claude.state === 'missing') return none;
  const l = await run(bin, ['mcp', 'list'], { timeoutMs: MCP_LIST_TIMEOUT_MS });
  if (!l.ok && !l.stdout) return none;
  const hit = jiraFromList(parseMcpList(l.stdout));
  if (hit.status === 'missing') return none;
  const state =
    hit.status === 'connected' ? 'ok' : hit.status === 'needs-auth' ? 'needs-auth' : 'failed';
  return { state, via: hit.name, ownedByApp: readAccounts().jiraServerName === hit.name };
}

// ---------- jobs ----------

// A failed job: a plain-language message (and a short code) the UI shows; `detail` goes to "Show details".
class Fail extends Error {
  constructor(code, message, detail) {
    super(message);
    this.code = code;
    this.detail = detail;
  }
}

// What went wrong with a download, in words: no internet, or a plain failure.
function downloadFail(e) {
  if (e instanceof Fail) return e;
  const code = e && e.code;
  if (OFFLINE_CODES.has(code)) return new Fail('offline', 'No internet connection', e && e.message);
  return new Fail('download-failed', 'Download failed', e && e.message);
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost']);

// GET `url` into a Buffer. HTTPS only (plain http only to the loopback, which the tests use); follows up to 5 redirects.
function fetchBuffer(url, { signal, headers = {}, redirects = 5 } = {}) {
  return new Promise((resolve, reject) => {
    let u;
    try {
      u = new URL(url);
    } catch (e) {
      return reject(new Fail('download-failed', 'Download failed', e.message));
    }
    const lib =
      u.protocol === 'https:'
        ? https
        : u.protocol === 'http:' && LOOPBACK.has(u.hostname)
          ? http
          : null;
    if (!lib)
      return reject(
        new Fail('download-failed', 'Download failed', `Refusing ${u.protocol} download`),
      );
    const req = lib.get(u, { headers: { 'User-Agent': 'Shipline', ...headers }, signal }, (res) => {
      const status = res.statusCode || 0;
      if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
        res.resume();
        if (redirects <= 0)
          return reject(new Fail('download-failed', 'Download failed', 'Too many redirects'));
        return resolve(
          fetchBuffer(new URL(res.headers.location, u).href, {
            signal,
            headers,
            redirects: redirects - 1,
          }),
        );
      }
      if (status !== 200) {
        res.resume();
        return reject(
          new Fail('download-failed', 'Download failed', `HTTP ${status} from ${u.host}`),
        );
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    });
    req.on('error', reject);
  });
}

function killTree(child) {
  if (!child || child.exitCode !== null || child.pid === undefined) return;
  const send = (sig) => {
    try {
      process.kill(-child.pid, sig);
    } catch {
      try {
        child.kill(sig);
      } catch {
        // already gone
      }
    }
  };
  send('SIGTERM');
  setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) send('SIGKILL');
  }, 3000).unref();
}

// app: the server ({ hub, serverLogger }). Returns the route table; sets app.accounts = { stop }.
// ----- git init (also used by the new-project card: scratch-chats / projects.mjs) -----

const gitIn = (dir, args) =>
  new Promise((resolve) => {
    execFile('git', args, { cwd: dir, timeout: 30_000 }, (err, stdout, stderr) =>
      resolve({ ok: !err, stdout: String(stdout).trim(), stderr: String(stderr).trim() }),
    );
  });

const givenText = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

// The git identity to commit with: the one given, else the configured one. Throws 409 git-identity (with what is known)
// when name or email is missing. `dir` only picks which git config is read.
export async function resolveGitIdentity(dir, identity = {}) {
  const haveName = (await gitIn(dir, ['config', 'user.name'])).stdout || null;
  const haveEmail = (await gitIn(dir, ['config', 'user.email'])).stdout || null;
  const name = givenText(identity.name) || haveName;
  const email = givenText(identity.email) || haveEmail;
  if (!name || !email)
    throw new HttpError(
      409,
      'git-identity',
      'Git needs your name and email to save the first commit.',
      { name: name || null, email: email || null },
    );
  return { name, email, haveName, haveEmail };
}

// Starts a repository in the existing folder `dir` (branch main) with an empty first commit. The caller has checked that
// `dir` is a directory where a repository may start. A given identity is saved to the global git config
// only after init and the first commit worked.
export async function initRepo(dir, identity = {}) {
  const { haveName, haveEmail } = await resolveGitIdentity(dir, identity);
  const name = givenText(identity.name);
  const email = givenText(identity.email);

  const init = await gitIn(dir, ['init', '-b', 'main']);
  if (!init.ok)
    throw new HttpError(
      500,
      'git-failed',
      `git could not start a repository here (${init.stderr})`,
    );
  // The identity goes per command here; the global config is written only after init and the commit worked.
  const commit = await gitIn(dir, [
    ...(name ? ['-c', `user.name=${name}`] : []),
    ...(email ? ['-c', `user.email=${email}`] : []),
    'commit',
    '--allow-empty',
    '-m',
    'Initial commit',
  ]);
  if (!commit.ok)
    throw new HttpError(
      500,
      'git-failed',
      `git could not make the first commit (${commit.stderr})`,
    );
  if (name && name !== haveName) await gitIn(dir, ['config', '--global', 'user.name', name]);
  if (email && email !== haveEmail) await gitIn(dir, ['config', '--global', 'user.email', email]);
}

export function routes(app) {
  let job = null; // { tool, action, startedAt, ac, children, tail }
  let cache = null; // { at, value }
  let pending = null; // an in-flight status detection, shared

  const log = (event, data) => {
    if (app.serverLogger) app.serverLogger.log(event, data);
  };

  // ----- status -----

  async function detect() {
    const claude = await claudeStatus();
    const [git, gh, jira] = await Promise.all([gitStatus(), ghStatus(), jiraStatus(claude)]);
    return { claude, git, gh, jira };
  }

  async function status({ fresh = false } = {}) {
    let value;
    if (!fresh && cache && Date.now() - cache.at < STATUS_TTL_MS) value = cache.value;
    else {
      if (!pending || fresh) {
        const p = detect().finally(() => {
          if (pending === p) pending = null;
        });
        pending = p;
      }
      value = await pending;
      cache = { at: Date.now(), value };
    }
    return {
      ...value,
      job: job
        ? { tool: job.tool, action: job.action, phase: 'running', startedAt: job.startedAt }
        : null,
    };
  }

  // ----- the job runner -----

  const send = (j, phase, message, extra = {}) =>
    app.hub.send('accounts', { tool: j.tool, action: j.action, phase, message, ...extra });

  function pushLog(j, text) {
    for (const line of cleanOutput(text).split('\n')) {
      if (line.trim() === '') continue;
      j.tail.push(line);
      if (j.tail.length > LOG_LINES) j.tail.shift();
    }
  }

  // Runs a child of the job. Resolves { code, signal, timedOut, error }; never rejects. `onData(text, child)` sees the raw output.
  function exec(j, cmd, args, { stdin = 'ignore', timeoutMs, onData, env } = {}) {
    return new Promise((resolve) => {
      if (j.ac.signal.aborted) return resolve({ code: null, aborted: true });
      let child;
      try {
        child = spawn(cmd, args, {
          stdio: [stdin, 'pipe', 'pipe'],
          env: env || process.env,
          detached: true,
        });
      } catch (e) {
        pushLog(j, e.message);
        return resolve({ code: null, error: e });
      }
      j.children.add(child);
      let timedOut = false;
      let settled = false;
      const timer = timeoutMs
        ? setTimeout(() => {
            timedOut = true;
            killTree(child);
          }, timeoutMs)
        : null;
      const done = (r) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        j.children.delete(child);
        resolve(r);
      };
      if (child.stdin) child.stdin.on('error', () => {});
      const feed = (buf) => {
        const text = String(buf);
        pushLog(j, text);
        if (onData) onData(text, child);
      };
      child.stdout.on('data', feed);
      child.stderr.on('data', feed);
      child.on('error', (e) => {
        pushLog(j, e.message);
        done({ code: null, error: e });
      });
      child.on('close', (code, signal) => done({ code, signal, timedOut }));
    });
  }

  function startJob(tool, action, work) {
    const j = {
      tool,
      action,
      startedAt: new Date().toISOString(),
      ac: new AbortController(),
      children: new Set(),
      tail: [],
    };
    job = j;
    j.ac.signal.addEventListener('abort', () => {
      for (const c of j.children) killTree(c);
    });
    log('accounts', { tool, action, phase: 'start' });
    send(j, 'running', 'Starting…');
    const ctx = {
      signal: j.ac.signal,
      say: (message, extra) => send(j, 'running', message, extra),
      exec: (cmd, args, opts) => exec(j, cmd, args, opts),
      note: (text) => pushLog(j, text),
      tailText: () => j.tail.join('\n'),
    };
    (async () => {
      let final;
      try {
        const message = await work(ctx);
        final = j.ac.signal.aborted
          ? ['cancelled', 'Cancelled']
          : ['done', typeof message === 'string' ? message : 'Done'];
      } catch (e) {
        if (j.ac.signal.aborted || (e && e.name === 'AbortError'))
          final = ['cancelled', 'Cancelled'];
        else if (e instanceof Fail) {
          if (e.detail) pushLog(j, e.detail);
          final = ['failed', e.message, { code: e.code, log: j.tail.join('\n') }];
        } else {
          pushLog(j, (e && e.message) || String(e));
          final = ['failed', 'Something went wrong', { code: 'failed', log: j.tail.join('\n') }];
        }
      }
      job = null;
      cache = null;
      log('accounts', { tool, action, phase: final[0], code: final[2] && final[2].code });
      send(j, final[0], final[1], final[2]);
    })();
  }

  // ----- the actions -----

  async function afterClaudeInstall(ctx) {
    cache = null;
    const s = await claudeStatus();
    if (s.state === 'missing')
      throw new Fail(
        'not-found',
        "Installed, but Shipline can't find Claude Code. Restart Shipline.",
      );
    ctx.note(`claude ${s.version}`);
  }

  const actions = {
    'claude/install': async (ctx) => {
      ctx.say('Downloading the Claude Code installer…');
      let script;
      try {
        script = await fetchBuffer(process.env.SHIPLINE_CLAUDE_INSTALL_URL || CLAUDE_INSTALL_URL, {
          signal: ctx.signal,
        });
      } catch (e) {
        if (ctx.signal.aborted) throw e;
        throw downloadFail(e);
      }
      const dir = mkdtempSync(path.join(os.tmpdir(), 'shipline-claude-'));
      const file = path.join(dir, 'install.sh');
      try {
        writeFileSync(file, script, { mode: 0o700 });
        ctx.say('Installing Claude Code…');
        const r = await ctx.exec('/bin/bash', [file]);
        if (ctx.signal.aborted) return;
        if (r.code !== 0)
          throw new Fail(
            'install-failed',
            "The Claude Code installer didn't finish",
            r.error && r.error.message,
          );
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
      await afterClaudeInstall(ctx);
      return 'Claude Code is installed';
    },

    'claude/login': async (ctx) => {
      const bin = findClaude();
      if (!bin) throw new Fail('claude-missing', 'Install Claude Code first');
      ctx.say('Finish signing in in your browser…');
      let said = false;
      const raw = { text: '' };
      const r = await ctx.exec(bin, ['auth', 'login'], {
        timeoutMs: LOGIN_TIMEOUT_MS,
        onData: (text) => {
          raw.text += text;
          const url = findUrl(raw.text, 'https://claude.ai/');
          if (url && !said) {
            said = true;
            ctx.say('Finish signing in in your browser…', { url });
          }
        },
      });
      if (ctx.signal.aborted) return;
      if (r.timedOut) throw new Fail('timeout', 'Sign-in timed out');
      cache = null;
      const s = await claudeStatus();
      if (r.code !== 0 || s.state === 'signed-out' || s.state === 'missing')
        throw new Fail('sign-in-failed', "Sign-in didn't finish");
      return s.account ? `Signed in as ${s.account}` : 'Signed in to Claude';
    },

    'claude/update': async (ctx) => {
      const bin = findClaude();
      if (!bin) throw new Fail('claude-missing', 'Install Claude Code first');
      ctx.say('Updating Claude Code…');
      const r = await ctx.exec(bin, ['update'], { timeoutMs: 10 * 60_000 });
      if (ctx.signal.aborted) return;
      if (r.code !== 0) throw new Fail('update-failed', "Claude Code couldn't be updated");
      cache = null;
      const s = await claudeStatus();
      if (s.state === 'too-old' || s.state === 'missing')
        throw new Fail(
          'still-old',
          'Claude Code is still too old. Restart Shipline and try again.',
        );
      return 'Claude Code is up to date';
    },

    'git/install': async (ctx) => {
      ctx.say("Opening Apple's installer…");
      const r = await ctx.exec(xcodeBin(), ['--install']);
      if (ctx.signal.aborted) return;
      const text = ctx.tailText();
      if (r.code === 1 && /already installed/i.test(text)) return 'git is already installed';
      if (r.code !== 0)
        throw new Fail(
          'install-failed',
          "Apple's installer couldn't be started",
          r.error && r.error.message,
        );
      ctx.say("Waiting for Apple's installer to finish…");
      const every = Number(process.env.SHIPLINE_ACCOUNTS_POLL_MS) || 5000;
      const limit = Number(process.env.SHIPLINE_ACCOUNTS_POLL_LIMIT_MS) || GIT_POLL_LIMIT_MS;
      const until = Date.now() + limit;
      while (Date.now() < until) {
        await sleep(every, ctx.signal);
        if (ctx.signal.aborted) return;
        const p = await run(xcodeBin(), ['-p']);
        if (p.ok) return 'git is installed';
      }
      throw new Fail('timeout', "Apple's installer didn't finish");
    },

    'gh/install': async (ctx) => {
      ctx.say('Looking up the latest GitHub CLI…');
      let release;
      try {
        const buf = await fetchBuffer(process.env.SHIPLINE_GH_RELEASE_API || GH_RELEASE_API, {
          signal: ctx.signal,
          headers: { Accept: 'application/vnd.github+json' },
        });
        release = JSON.parse(buf.toString('utf8'));
      } catch (e) {
        if (ctx.signal.aborted) throw e;
        throw downloadFail(
          e instanceof SyntaxError ? new Fail('download-failed', 'Download failed', e.message) : e,
        );
      }
      const version = String(release.tag_name || '').replace(/^v/, '');
      const zipName = `gh_${version}_macOS_universal.zip`;
      const sumsName = `gh_${version}_checksums.txt`;
      const assets = Array.isArray(release.assets) ? release.assets : [];
      const zipAsset = assets.find((a) => a && a.name === zipName);
      const sumsAsset = assets.find((a) => a && a.name === sumsName);
      if (!version || !zipAsset || !sumsAsset)
        throw new Fail('download-failed', 'Download failed', `No ${zipName} in the latest release`);
      ctx.say(`Downloading GitHub CLI ${version}…`);
      let zip;
      let sums;
      try {
        zip = await fetchBuffer(zipAsset.browser_download_url, { signal: ctx.signal });
        sums = (await fetchBuffer(sumsAsset.browser_download_url, { signal: ctx.signal })).toString(
          'utf8',
        );
      } catch (e) {
        if (ctx.signal.aborted) throw e;
        throw downloadFail(e);
      }
      const want = sums
        .split('\n')
        .map((l) => l.trim().split(/\s+/))
        .find((p) => p[1] === zipName || p[1] === `*${zipName}`);
      const got = crypto.createHash('sha256').update(zip).digest('hex');
      if (!want || want[0].toLowerCase() !== got)
        throw new Fail(
          'checksum',
          'The download was damaged. Try again.',
          `expected ${want ? want[0] : 'no checksum'}, got ${got}`,
        );
      ctx.say('Installing GitHub CLI…');
      const tmp = mkdtempSync(path.join(os.tmpdir(), 'shipline-gh-'));
      try {
        const zipFile = path.join(tmp, zipName);
        writeFileSync(zipFile, zip);
        const out = path.join(tmp, 'out');
        mkdirSync(out);
        const u = await ctx.exec('/usr/bin/ditto', ['-x', '-k', zipFile, out]);
        if (ctx.signal.aborted) return;
        if (u.code !== 0) throw new Fail('install-failed', "GitHub CLI couldn't be unpacked");
        const inner = path.join(out, `gh_${version}_macOS_universal`);
        if (!existsSync(path.join(inner, 'bin', 'gh')))
          throw new Fail(
            'install-failed',
            "GitHub CLI couldn't be unpacked",
            'bin/gh is missing in the download',
          );
        const dest = path.join(toolsDir(), 'gh');
        mkdirSync(toolsDir(), { recursive: true });
        rmSync(dest, { recursive: true, force: true });
        renameSync(inner, dest);
        chmodSync(appGhBin(), 0o755);
        mkdirSync(toolsBin(), { recursive: true });
        const link = path.join(toolsBin(), 'gh');
        try {
          unlinkSync(link);
        } catch {
          // none yet
        }
        symlinkSync(appGhBin(), link);
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
      const v = await run(appGhBin(), ['--version']);
      if (!v.ok)
        throw new Fail('install-failed', "GitHub CLI was installed but doesn't start", v.stderr);
      return 'GitHub CLI is installed';
    },

    'gh/login': async (ctx) => {
      const found = findGh();
      if (!found) throw new Fail('gh-missing', 'Install GitHub CLI first');
      ctx.say('Starting GitHub sign-in…');
      let said = false;
      let entered = false;
      let seen = '';
      const r = await ctx.exec(
        found.bin,
        ['auth', 'login', '--hostname', 'github.com', '--git-protocol', 'https', '--web'],
        {
          stdin: 'pipe',
          timeoutMs: LOGIN_TIMEOUT_MS,
          onData: (text, child) => {
            seen += text;
            const m = /\b([A-Z0-9]{4}-[A-Z0-9]{4})\b/.exec(cleanOutput(seen));
            if (m && !said) {
              said = true;
              ctx.say('Enter this code on GitHub', { code: m[1], url: GH_DEVICE_URL });
            }
            // gh asks to press Enter before it opens the browser (when it has a terminal; without one it just goes on).
            if (
              !entered &&
              (m || /Press Enter/i.test(seen)) &&
              child.stdin &&
              child.stdin.writable
            ) {
              entered = true;
              child.stdin.write('\n');
            }
          },
        },
      );
      if (ctx.signal.aborted) return;
      if (r.timedOut) throw new Fail('timeout', 'Sign-in timed out');
      if (r.code !== 0) throw new Fail('sign-in-failed', "Sign-in didn't finish");
      return 'Signed in to GitHub';
    },

    'gh/logout': async (ctx) => {
      const found = findGh();
      if (!found) throw new Fail('gh-missing', 'GitHub CLI is not installed');
      ctx.say('Signing out of GitHub…');
      const r = await ctx.exec(found.bin, ['auth', 'logout', '--hostname', 'github.com']);
      if (ctx.signal.aborted) return;
      if (r.code !== 0) throw new Fail('failed', "Couldn't sign out of GitHub");
      return 'Signed out of GitHub';
    },

    'jira/connect': async (ctx) => {
      const bin = findClaude();
      if (!bin) throw new Fail('claude-missing', 'Install Claude Code first');
      const l = await run(bin, ['mcp', 'list'], { timeoutMs: MCP_LIST_TIMEOUT_MS });
      const hit = jiraFromList(parseMcpList(l.stdout));
      if (hit.status === 'connected') return `Already connected through ${hit.name}`;
      let name = hit.name;
      if (hit.status === 'missing') {
        ctx.say('Adding Atlassian to Claude Code…');
        name = JIRA_MCP_NAME;
        const add = await ctx.exec(bin, [
          'mcp',
          'add',
          '--scope',
          'user',
          '--transport',
          'http',
          name,
          JIRA_MCP_URL,
        ]);
        if (ctx.signal.aborted) return;
        if (add.code !== 0) throw new Fail('add-failed', "Couldn't add Atlassian to Claude Code");
        writeAccounts({ jiraServerName: name });
      }
      ctx.say('Finish connecting in your browser…');
      // `mcp login` refuses to run without a terminal ("this isn't an interactive terminal"), so it runs under macOS's
      // `script`, which gives it a pty. `script` fails on a piped stdin, so stdin is 'ignore'.
      let said = false;
      const raw = { text: '' };
      const r = await ctx.exec(SCRIPT_BIN, ['-q', '/dev/null', bin, 'mcp', 'login', name], {
        timeoutMs: LOGIN_TIMEOUT_MS,
        onData: (text) => {
          raw.text += text;
          const url = findUrl(raw.text, 'https://auth.atlassian.com/');
          if (url && !said) {
            said = true;
            ctx.say('Finish connecting in your browser…', { url });
          }
        },
      });
      if (ctx.signal.aborted) return;
      if (r.timedOut) throw new Fail('timeout', 'Connecting timed out');
      cache = null;
      const after = jiraFromList(
        parseMcpList((await run(bin, ['mcp', 'list'], { timeoutMs: MCP_LIST_TIMEOUT_MS })).stdout),
      );
      if (r.code !== 0 || after.status !== 'connected')
        throw new Fail('sign-in-failed', "Connecting didn't finish");
      return 'Jira is connected';
    },

    'jira/disconnect': async (ctx) => {
      const bin = findClaude();
      const name = readAccounts().jiraServerName;
      if (!bin || !name) throw new Fail('not-owned', 'Shipline did not add this connection');
      ctx.say('Disconnecting Jira…');
      const r = await ctx.exec(bin, ['mcp', 'remove', '--scope', 'user', name]);
      if (ctx.signal.aborted) return;
      if (r.code !== 0) throw new Fail('failed', "Couldn't disconnect Jira");
      writeAccounts(null);
      return 'Jira is disconnected';
    },
  };

  const sleep = (ms, signal) =>
    new Promise((resolve) => {
      const t = setTimeout(done, ms);
      function done() {
        clearTimeout(t);
        if (signal) signal.removeEventListener('abort', done);
        resolve();
      }
      if (signal) signal.addEventListener('abort', done);
    });

  async function runAction(tool, action) {
    const list = ACTIONS[tool];
    if (!list || !list.includes(action)) throw new HttpError(404, 'not-found', 'Not found');
    if (job) throw new HttpError(409, 'busy', `Waiting for ${job.tool} ${job.action} to finish`);
    if (tool === 'gh' && action === 'logout') {
      const found = findGh();
      if (!found || found.source !== 'app')
        throw new HttpError(409, 'not-owned', 'Shipline did not install this GitHub CLI');
    }
    if (tool === 'jira' && action === 'disconnect') {
      const s = await status({ fresh: true });
      if (!s.jira.ownedByApp)
        throw new HttpError(409, 'not-owned', 'Shipline did not add this connection');
      if (job) throw new HttpError(409, 'busy', `Waiting for ${job.tool} ${job.action} to finish`);
    }
    startJob(tool, action, actions[`${tool}/${action}`]);
    return { started: true };
  }

  // ----- git init -----

  // POST /api/projects/git-init { dir, name?, email? }
  async function gitInit(body) {
    if (!body || typeof body.dir !== 'string' || !body.dir)
      throw new HttpError(400, 'bad-request', 'dir is required');
    if (!path.isAbsolute(body.dir))
      throw new HttpError(400, 'bad-dir', 'dir must be an absolute path.');
    const dir = path.resolve(body.dir);
    let isDir = false;
    try {
      isDir = statSync(dir).isDirectory();
    } catch {
      isDir = false;
    }
    if (!isDir) throw new HttpError(400, 'bad-dir', `${dir} is not a directory.`);
    if (gitRootOf(dir))
      throw new HttpError(409, 'already-git', 'This folder is already in a git repository.');
    // Never in the home folder, the disk's root, a system folder or a folder of repos (git-init-safety.mjs).
    const blocked = initBlocked(dir);
    if (blocked) throw new HttpError(409, 'init-not-here', blocked.message, blocked);

    await initRepo(dir, { name: body.name, email: body.email });
    log('git-init', { dir });
    return { dir };
  }

  app.accounts = {
    stop() {
      if (job) job.ac.abort();
    },
  };

  return [
    {
      method: 'GET',
      path: '/api/accounts',
      handler: ({ url }) => status({ fresh: url.searchParams.get('fresh') === '1' }),
    },
    {
      method: 'POST',
      path: '/api/accounts/cancel',
      handler: ({ who }) => {
        laptopOnly(who);
        if (!job) return { cancelled: false };
        job.ac.abort();
        return { cancelled: true };
      },
    },
    {
      method: 'POST',
      path: '/api/accounts/:tool/:action',
      handler: ({ params, who }) => {
        laptopOnly(who);
        return runAction(params.tool, params.action);
      },
    },
    {
      method: 'POST',
      path: '/api/projects/git-init',
      handler: ({ body, who }) => {
        laptopOnly(who);
        return gitInit(body);
      },
    },
  ];
}
