// The Preview tab's dev server: runs the repo's `commands.dev` in a chat's checkout or worktree (through startShell, so
// it gets its own process group and the same Stop), finds the URL it prints, keeps the last lines of its output in memory,
// and tells stage.mjs about it through <store>/ui/dev-servers.json. One server per chat. A press of Start runs it; so does
// Claude's own attempt to start the dev server in a UI chat (autoDev: the guard denies Claude's copy), and a server that is
// already running for the checkout is adopted (shown, never stopped).
// It is never proxied and its headers are never changed: `embeddable` only says whether a browser will frame it.
// Node 20+, no dependencies. No HTTP handlers here, and no import of chat.mjs (chat.mjs imports this module).
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { execFile } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { startShell } from './shell.mjs';
import { log } from './log.mjs';
import { uiDir } from '../store.mjs';
import { detectCommands } from '../detect-commands.mjs';
import { readRepoVersion, semverGt } from '../interface.mjs';
import { devPortCandidates, isDevCommand } from '../../templates/shipline/bin/lib.mjs';

export const LOG_MAX_LINES = 500;
export const LOG_MAX_BYTES = 256 * 1024;
const LINE_MAX = 2000;
const FLUSH_MS = 250;
const PROBE_TIMEOUT_MS = 5000;
const STOP_WAIT_MS = 7000;
const DEFAULT_NO_URL_MS = 60_000;

// Read at start, so a test can shorten it.
const noUrlMs = () => {
  const n = Number(process.env.SHIPLINE_DEV_NO_URL_MS);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_NO_URL_MS;
};

const ACTIVE = new Set(['starting', 'running', 'no-url']);

// chatId -> server
const servers = new Map();

const ANSI = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\-_])/g;
export const stripAnsi = (s) => String(s).replace(ANSI, '');

const URL_RE = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):\d+[^\s"'<>`)\]]*/i;

// The first local URL in `text` (ANSI already stripped), with 0.0.0.0 shown as localhost; null when there is none.
export function findUrl(text) {
  const m = URL_RE.exec(text);
  if (!m) return null;
  const url = m[0].replace(/[.,;:!?]+$/, '').replace(/^(https?:\/\/)0\.0\.0\.0/i, '$1localhost');
  try {
    new URL(url);
    return url;
  } catch {
    return null;
  }
}

// Whether a browser may frame a response with these headers (a Node `headers` object, names lower-cased): false with any
// X-Frame-Options, or a Content-Security-Policy whose frame-ancestors is anything but exactly `*`. No origin matching.
export function embeddableFrom(headers) {
  if (headers['x-frame-options'] !== undefined) return false;
  const csp = headers['content-security-policy'];
  const values = Array.isArray(csp) ? csp : csp === undefined ? [] : [csp];
  for (const v of values) {
    for (const directive of String(v).split(';')) {
      const parts = directive.trim().split(/\s+/);
      if (parts[0].toLowerCase() === 'frame-ancestors') {
        if (!(parts.length === 2 && parts[1] === '*')) return false;
      }
    }
  }
  return true;
}

// One GET to `url` (5 s), reading only the headers. A failure or timeout counts as embeddable: the iframe then shows the
// browser's own error.
export function probeEmbeddable(url) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      resolve(v);
    };
    try {
      const mod = url.startsWith('https:') ? https : http;
      const req = mod.get(
        url,
        {
          agent: false,
          timeout: PROBE_TIMEOUT_MS,
          headers: { accept: 'text/html' },
          rejectUnauthorized: false,
        },
        (res) => {
          const v = embeddableFrom(res.headers);
          res.destroy();
          finish(v);
        },
      );
      req.on('timeout', () => {
        req.destroy();
        finish(true);
      });
      req.on('error', () => finish(true));
    } catch {
      finish(true);
    }
  });
}

// A free TCP port: the OS picks one on loopback, and it is released again straight away.
function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

const realOf = (root) => {
  try {
    return realpathSync.native(root);
  } catch {
    return path.resolve(root);
  }
};

// ---------- the state file stage.mjs reads: { <checkout root, realpath>: { url, pid, chat, started } } ----------

const stateFile = (root) => path.join(uiDir(root), 'dev-servers.json');

function readState(file) {
  try {
    const v = JSON.parse(readFileSync(file, 'utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}

// Reads the file, changes one entry (null removes it), writes it back through a temp file and a rename.
function updateState(root, key, entry) {
  const file = stateFile(root);
  try {
    const map = readState(file);
    if (entry) map[key] = entry;
    else delete map[key];
    mkdirSync(path.dirname(file), { recursive: true });
    const tmp = path.join(path.dirname(file), `.dev-servers.${process.pid}.${Date.now()}.tmp`);
    writeFileSync(tmp, JSON.stringify(map, null, 2) + '\n');
    renameSync(tmp, file);
  } catch (e) {
    log('dev-server-state-error', { message: e && e.message });
  }
}

// ---------- servers ----------

function snapshot(srv) {
  return {
    state: srv.state,
    url: srv.url,
    embeddable: srv.embeddable,
    exitCode: srv.exitCode,
    startedAt: srv.startedAt,
    adopted: srv.adopted,
    auto: srv.auto,
  };
}

function emit(srv, e) {
  try {
    srv.onEvent({ chatId: srv.chatId, ...e });
  } catch (err) {
    log('dev-server-event-error', { chatId: srv.chatId, message: err && err.message });
  }
}

const emitState = (srv) => emit(srv, { kind: 'dev', ...snapshot(srv) });

function flush(srv) {
  clearTimeout(srv.flushTimer);
  srv.flushTimer = null;
  if (srv.pending.length === 0) return;
  const lines = srv.pending;
  srv.pending = [];
  emit(srv, { kind: 'dev-log', lines });
}

function addLine(srv, line) {
  const text = line.length > LINE_MAX ? `${line.slice(0, LINE_MAX)}...` : line;
  srv.log.push(text);
  srv.logBytes += Buffer.byteLength(text) + 1;
  while (srv.log.length > LOG_MAX_LINES || (srv.logBytes > LOG_MAX_BYTES && srv.log.length > 1)) {
    srv.logBytes -= Buffer.byteLength(srv.log.shift()) + 1;
  }
  srv.pending.push(text);
  if (!srv.flushTimer) srv.flushTimer = setTimeout(() => flush(srv), FLUSH_MS);
}

function foundUrl(srv, url) {
  if (srv.url || srv.gone) return;
  srv.url = url;
  srv.state = 'running';
  clearTimeout(srv.noUrlTimer);
  if (srv.pid)
    updateState(srv.root, srv.key, { url, pid: srv.pid, chat: srv.chatId, started: srv.startedAt });
  emitState(srv);
  void probeEmbeddable(url).then((embeddable) => {
    if (srv.gone || srv.url !== url || srv.embeddable === embeddable) return;
    srv.embeddable = embeddable;
    emitState(srv);
  });
}

function onOutput(srv, data) {
  const parts = (srv.partial + stripAnsi(data)).split(/\r\n|\n|\r/);
  srv.partial = (parts.pop() || '').slice(-4096);
  for (const line of parts) {
    if (line === '') continue;
    addLine(srv, line);
    if (!srv.url) {
      const url = findUrl(line);
      if (url) foundUrl(srv, url);
    }
  }
}

function onExit(srv, code) {
  if (srv.partial) {
    addLine(srv, srv.partial);
    srv.partial = '';
  }
  flush(srv);
  clearTimeout(srv.noUrlTimer);
  srv.gone = true;
  updateState(srv.root, srv.key, null);
  if (servers.get(srv.chatId) === srv) {
    if (srv.stopping) {
      servers.delete(srv.chatId);
      srv.state = 'stopped';
    } else {
      srv.state = 'crashed';
      srv.exitCode = code ?? null;
    }
    srv.url = srv.stopping ? null : srv.url;
    emitState(srv);
  }
  srv.resolveExited();
}

// Starts the dev server of a chat. `root` is the chat's checkout or worktree. Throws when one is already active for the
// chat (the route answers 409 before calling this). Resolves to the status once the process has been spawned.
export async function start({ chatId, root, command, onEvent, auto = false }) {
  const prev = servers.get(chatId);
  if (prev && ACTIVE.has(prev.state))
    throw new Error('A dev server is already running for this chat');
  const port = await freePort();
  const again = servers.get(chatId); // another request got in while the port was being found
  if (again && ACTIVE.has(again.state))
    throw new Error('A dev server is already running for this chat');
  const srv = {
    chatId,
    root,
    key: realOf(root),
    command,
    onEvent,
    state: 'starting',
    url: null,
    embeddable: true,
    exitCode: null,
    startedAt: new Date().toISOString(),
    adopted: false,
    auto: Boolean(auto),
    log: [],
    logBytes: 0,
    pending: [],
    partial: '',
    pid: undefined,
    stopping: false,
    gone: false,
    flushTimer: null,
    noUrlTimer: null,
    handle: null,
    resolveExited: () => {},
  };
  srv.exited = new Promise((resolve) => (srv.resolveExited = resolve));
  servers.set(chatId, srv);
  emitState(srv);
  srv.noUrlTimer = setTimeout(() => {
    if (srv.state === 'starting') {
      srv.state = 'no-url';
      emitState(srv);
    }
  }, noUrlMs());
  srv.handle = startShell({
    chatId,
    root,
    command,
    env: { PORT: String(port) },
    onEvent: (e) => {
      if (e.kind === 'output') onOutput(srv, e.data);
      else if (e.kind === 'exit') onExit(srv, e.code);
    },
  });
  srv.pid = srv.handle.pid;
  return status(chatId);
}

// Stops the chat's server (SIGTERM, then SIGKILL, as the `!` runner's Stop does) and forgets it. Resolves once the process
// has exited; also clears a crashed one. Nothing running: resolves at once.
export async function stop(chatId) {
  const srv = servers.get(chatId);
  if (!srv) return;
  if (srv.adopted) {
    forgetAdopted(srv);
    return;
  }
  if (srv.gone) {
    servers.delete(chatId);
    srv.state = 'stopped';
    srv.url = null;
    emitState(srv);
    return;
  }
  srv.stopping = true;
  srv.handle.stop();
  let cap;
  await Promise.race([
    srv.exited,
    new Promise((resolve) => (cap = setTimeout(resolve, STOP_WAIT_MS))),
  ]);
  clearTimeout(cap);
}

// Stops every server that runs in `root` (a worktree that is being removed).
export async function stopForRoot(root) {
  const key = realOf(root);
  await Promise.all([...servers.values()].filter((s) => s.key === key).map((s) => stop(s.chatId)));
}

// Server shutdown.
export async function stopEverything() {
  await Promise.all([...servers.keys()].map((id) => stop(id)));
}

export const isActive = (chatId) => {
  const s = servers.get(chatId);
  return Boolean(s && ACTIVE.has(s.state));
};

// The chat's state, with its log lines: { state, url, embeddable, exitCode, startedAt, log }. A chat with no server is 'stopped'.
// The log leaves out the lines still waiting for their next `dev-log` batch, so a client that applies this and then the
// batch has every line once.
export function status(chatId) {
  const srv = servers.get(chatId);
  if (!srv)
    return {
      state: 'stopped',
      url: null,
      embeddable: true,
      exitCode: null,
      startedAt: null,
      adopted: false,
      auto: false,
      log: [],
    };
  return {
    ...snapshot(srv),
    log: srv.log.slice(0, Math.max(0, srv.log.length - srv.pending.length)),
  };
}

// ---------- adopting a server Shipline didn't start ----------

const LSOF_TIMEOUT_MS = 3000;
const ADOPT_RETRY_MS = 1000;
const ADOPT_TRIES = 15;
const ADOPTED_POLL_MS = 3000;

const lsofBin = () => process.env.SHIPLINE_LSOF_BIN || 'lsof';

// Runs lsof; the stdout, or null when it is missing, fails or times out.
function lsof(args) {
  return new Promise((resolve) => {
    try {
      execFile(lsofBin(), args, { timeout: LSOF_TIMEOUT_MS, windowsHide: true }, (err, stdout) => {
        // lsof exits 1 when it finds nothing: that is an answer (empty), not a failure.
        if (err && err.code !== 1) return resolve(null);
        resolve(String(stdout || ''));
      });
    } catch {
      resolve(null);
    }
  });
}

const fieldOf = (text, letter) =>
  String(text)
    .split('\n')
    .filter((l) => l.startsWith(letter))
    .map((l) => l.slice(1).trim());

// The pid listening on TCP `port` and the folder it runs in: { pid, cwd }, or null (nothing listens, or lsof can't say).
async function listener(port) {
  const a = await lsof(['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fp']);
  if (a === null) return null;
  const pid = Number(fieldOf(a, 'p')[0]);
  if (!Number.isInteger(pid) || pid <= 0) return null;
  const b = await lsof(['-a', '-p', String(pid), '-d', 'cwd', '-Fn']);
  if (b === null) return null;
  const cwd = fieldOf(b, 'n')[0];
  return cwd ? { pid, cwd } : null;
}

const insideDir = (parent, child) => {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

// A server in the chat's checkout already listening on one of `ports`: { url, pid, port }, or null. Off on Windows.
export async function findRunning(root, ports) {
  if (process.platform === 'win32') return null;
  const realRoot = realOf(root);
  for (const port of ports) {
    const l = await listener(port);
    if (!l) continue;
    if (insideDir(realRoot, realOf(l.cwd)))
      return { url: `http://localhost:${port}`, pid: l.pid, port };
  }
  return null;
}

// Shows a server that is already running in the chat's Preview: nothing is started, and nothing is ever signalled.
function adopt({ chatId, root, onEvent, found }) {
  const srv = {
    chatId,
    root,
    key: realOf(root),
    command: '',
    onEvent,
    state: 'running',
    url: found.url,
    embeddable: true,
    exitCode: null,
    startedAt: new Date().toISOString(),
    adopted: true,
    auto: true,
    log: [],
    logBytes: 0,
    pending: [],
    partial: '',
    pid: found.pid,
    stopping: false,
    gone: false,
    flushTimer: null,
    noUrlTimer: null,
    watch: null,
    handle: null,
    resolveExited: () => {},
  };
  srv.exited = Promise.resolve();
  servers.set(chatId, srv);
  updateState(root, srv.key, {
    url: srv.url,
    pid: found.pid,
    chat: chatId,
    started: srv.startedAt,
    adopted: true,
  });
  emitState(srv);
  void probeEmbeddable(srv.url).then((embeddable) => {
    if (srv.gone || srv.embeddable === embeddable) return;
    srv.embeddable = embeddable;
    emitState(srv);
  });
  // A listener that exits is forgotten, so Preview doesn't keep showing a dead server.
  srv.watch = setInterval(() => {
    try {
      process.kill(found.pid, 0);
    } catch (e) {
      if (!e || e.code !== 'EPERM') forgetAdopted(srv);
    }
  }, ADOPTED_POLL_MS);
  srv.watch.unref();
  return srv;
}

// Drops an adopted server from Preview and from dev-servers.json (when the entry is still this chat's). Signals nothing.
function forgetAdopted(srv) {
  clearInterval(srv.watch);
  srv.gone = true;
  const entry = readState(stateFile(srv.root))[srv.key];
  if (!entry || entry.chat === srv.chatId) updateState(srv.root, srv.key, null);
  if (servers.get(srv.chatId) === srv) {
    servers.delete(srv.chatId);
    srv.state = 'stopped';
    srv.url = null;
    emitState(srv);
  }
}

// ---------- the dev command ----------

const overrideFile = (root) => path.join(uiDir(root), 'dev-command.json');

// The app-local dev command of this repo ('' when none): kept out of the committed config.yml.
export function readDevOverride(root) {
  try {
    const v = JSON.parse(readFileSync(overrideFile(root), 'utf8'));
    return v && typeof v.command === 'string' ? v.command.trim() : '';
  } catch {
    return '';
  }
}

// Sets the override, or removes it with '' / null.
export function writeDevOverride(root, command) {
  const file = overrideFile(root);
  const text = typeof command === 'string' ? command.trim() : '';
  if (!text) {
    rmSync(file, { force: true });
    return;
  }
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ command: text }, null, 2) + '\n');
  renameSync(tmp, file);
}

// `commands.dev` for this project: the app's override (the desktop app only), else the config (machine.json for a machine
// project, config.yml for a committed one). '' when none.
export function devCommandOf(app) {
  if (app.desktop) {
    const o = readDevOverride(app.repo.root);
    if (o) return o;
  }
  try {
    const c = app.repo.lib.loadConfig(app.repo.root).commands;
    return c && typeof c.dev === 'string' ? c.dev.trim() : '';
  } catch {
    return '';
  }
}

// Where a dev command the user confirms is remembered: 'machine' (machine.json), 'app' (the override, desktop app only) or
// 'config' (the committed config.yml, saved by the client through Setup).
export const saveTargetOf = (app) =>
  app.repo.mode === 'machine' ? 'machine' : app.desktop ? 'app' : 'config';

// The committed hooks catch Claude's dev-server start from 4.0.0 on. A machine project is always current; a missing or
// unreadable VERSION counts as old.
export function hooksCurrent(app) {
  if (app.repo.mode === 'machine') return true;
  const v = readRepoVersion(app.repo.root);
  return Boolean(v && v.package) && !semverGt('4.0.0', v.package);
}

// ---------- auto start ----------

// Old-hooks repos: tool_use id -> { chatId, command, devCommand }, kept until the tool_result arrives.
const awaitingResult = new Map();

// Called for every tool_use of a UI chat. ctx: { app, onEvent }; chat: { id }; toolUse: { id, name, input }.
// Starts (or adopts, or reuses) the chat's Preview when the Bash command starts the dev server; never throws.
export async function autoDev(ctx, chat, toolUse) {
  try {
    if (
      !toolUse ||
      toolUse.name !== 'Bash' ||
      !toolUse.input ||
      typeof toolUse.input.command !== 'string'
    )
      return;
    const { app, onEvent } = ctx;
    const root = app.repo.root;
    const command = toolUse.input.command;
    const devCommand = devCommandOf(app);
    if (!isDevCommand(command, devCommand, { root, cwd: root })) return;
    if (!hooksCurrent(app)) {
      // No guard to deny Claude's copy: adopt it afterwards, once its result is in.
      awaitingResult.set(toolUse.id, { chatId: chat.id, command, devCommand });
      return;
    }
    const prev = servers.get(chat.id);
    if (prev && ACTIVE.has(prev.state)) {
      emit(prev, { kind: 'dev-auto', url: prev.url, adopted: prev.adopted, reason: 'already' });
      return;
    }
    const found = await findRunning(root, devPortCandidates(command, devCommand));
    if (found && !isActive(chat.id)) {
      const srv = adopt({ chatId: chat.id, root, onEvent, found });
      emit(srv, { kind: 'dev-auto', url: srv.url, adopted: true });
      return;
    }
    if (!devCommand) {
      const guess = (() => {
        try {
          return detectCommands(root).dev || '';
        } catch {
          return '';
        }
      })();
      onEvent({
        chatId: chat.id,
        kind: 'dev-command-needed',
        guess,
        toolUseId: toolUse.id,
        saveTarget: saveTargetOf(app),
      });
      return;
    }
    await start({ chatId: chat.id, root, command: devCommand, onEvent, auto: true });
    onEvent({ chatId: chat.id, kind: 'dev-auto', url: null, adopted: false });
  } catch (e) {
    log('dev-auto-error', { chatId: chat && chat.id, message: e && e.message });
  }
}

// Called for every tool_result of a UI chat. Only a repo with old hooks has something waiting: Claude started its own
// server, so Preview adopts it (the port it listens on, in the checkout), once it is up.
export async function autoDevResult(ctx, chat, toolUseId, text) {
  const w = awaitingResult.get(toolUseId);
  if (!w) return;
  awaitingResult.delete(toolUseId);
  try {
    const { app, onEvent } = ctx;
    const root = app.repo.root;
    if (isActive(chat.id)) return;
    const urlPort = (() => {
      const u = findUrl(stripAnsi(text || ''));
      try {
        return u ? Number(new URL(u).port) : null;
      } catch {
        return null;
      }
    })();
    const ports = [
      ...new Set([...(urlPort ? [urlPort] : []), ...devPortCandidates(w.command, w.devCommand)]),
    ];
    for (let i = 0; i < ADOPT_TRIES; i++) {
      if (isActive(chat.id)) return;
      const found = await findRunning(root, ports);
      if (found) {
        const srv = adopt({ chatId: chat.id, root, onEvent, found });
        emit(srv, { kind: 'dev-auto', url: srv.url, adopted: true });
        return;
      }
      if (process.platform === 'win32') return;
      await new Promise((resolve) => setTimeout(resolve, ADOPT_RETRY_MS).unref());
    }
  } catch (e) {
    log('dev-auto-error', { chatId: chat && chat.id, message: e && e.message });
  }
}
