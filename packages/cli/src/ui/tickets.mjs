// The New chat screen's Jira ticket picker: detects the connected Jira MCP server, fetches the developer's open tickets
// with one cheap internal `claude -p` run, caches them and serves them (GET /api/tickets, POST /api/tickets/refresh,
// the SSE event `tickets`). No tracker credential is stored: Claude Code's own MCP connection does the talking.
// Node 20+, no dependencies.
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { shiplineHome } from '../store.mjs';
import { killProcessTree } from './chat.mjs';
import { fetchArgs, findClaude, probeArgs, startSpec } from './claude.mjs';
import { HttpError } from './http.mjs';
import { configFileOf } from './repo.mjs';
import { initMcpServers, jiraServer, parseLine } from './stream.mjs';

export const FRESH_MS = 15 * 60 * 1000;
export const FETCH_TIMEOUT_MS = 60_000;
export const PROBE_TIMEOUT_MS = 15_000;
const MAX_TICKETS = 50;
const JIRA_KEY_RE = /^[A-Z][A-Z0-9_]+$/;

const CLAUDE_MISSING =
  'Claude Code not found. Install Claude Code and sign in, then reload. See https://docs.claude.com/en/docs/claude-code/setup.';
const TRUST_HINT = 'Open this folder in Claude Code once to trust it';

export const ticketsCacheFile = () => path.join(shiplineHome(), 'jira-tickets.json');

// key -> { subs } for the fetches in flight, shared by every repo (one fetch per project filter).
const inflight = new Map();

const envMs = (name, fallback) => {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
};

// ---------- the prompt and the strict parser ----------

export function jqlFor(project) {
  return `assignee = currentUser() AND statusCategory != Done${project ? ` AND project = ${project}` : ''} ORDER BY updated DESC`;
}

export function fetchPrompt(project) {
  return [
    'List my open Jira tickets using the Jira search tool you have.',
    `Use this JQL: ${jqlFor(project)}`,
    `Return at most ${MAX_TICKETS} results.`,
    'Reply with ONLY one JSON object: no prose, no explanation, no code fence. Its shape is:',
    '{ "site": "<the Jira site base URL, for example https://acme.atlassian.net, or null>",',
    '  "tickets": [ { "key": "PROJ-12", "title": "<summary>", "status": "<status name>",',
    '    "statusCategory": "todo" | "in-progress" | "done", "priority": "<priority name or null>",',
    '    "updated": "<ISO 8601 time>", "url": "<the ticket\'s browse URL or null>" } ] }',
  ].join('\n');
}

const text = (v, max) => (typeof v === 'string' ? v.slice(0, max) : null);
const httpUrl = (v) => {
  if (typeof v !== 'string' || v.length > 2000) return null;
  try {
    const u = new URL(v);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href.replace(/\/$/, '') : null;
  } catch {
    return null;
  }
};

function categoryOf(v) {
  const s = typeof v === 'string' ? v.toLowerCase().replace(/[\s_]+/g, '-') : '';
  if (s === 'todo' || s === 'to-do' || s === 'new') return 'todo';
  if (s === 'in-progress' || s === 'indeterminate') return 'in-progress';
  if (s === 'done') return 'done';
  return null;
}

function isoOrNull(v) {
  if (typeof v !== 'string') return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

// The first complete JSON object in `text` (string- and escape-aware brace matching), or null. Text before and after it
// is ignored: MCP tools add notices that Claude repeats next to its answer (the Atlassian connector's "deprecated V1
// endpoint" notice came after the JSON in a real run), so a strict whole-text parse failed on a good answer.
export function firstJsonObject(text) {
  for (let start = text.indexOf('{'); start !== -1; start = text.indexOf('{', start + 1)) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i++) {
      const c = text[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (c === '\\') escaped = true;
        else if (c === '"') inString = false;
      } else if (c === '"') inString = true;
      else if (c === '{') depth++;
      else if (c === '}' && --depth === 0) {
        try {
          return JSON.parse(text.slice(start, i + 1));
        } catch {
          break; // balanced but not JSON: try the next '{'
        }
      }
    }
  }
  return null;
}

// The `claude -p --output-format json` envelope -> { site, tickets } or { error }. An `is_error` envelope, a `result`
// that isn't a string, no complete JSON object, or a wrong shape is an error. The answer's first complete JSON object is
// used and any text around it ignored (see firstJsonObject). Only the known fields are kept, and a ticket without a
// string `key` and `title` is skipped.
export function parseFetchResult(stdout) {
  let envelope;
  try {
    envelope = JSON.parse(String(stdout));
  } catch {
    return { error: 'Claude answered with something unreadable' };
  }
  if (
    !envelope ||
    typeof envelope !== 'object' ||
    envelope.is_error === true ||
    typeof envelope.result !== 'string'
  )
    return { error: 'Claude could not search Jira' };
  const data = firstJsonObject(envelope.result);
  if (data === null) return { error: 'The ticket list was not valid JSON' };
  if (!data || typeof data !== 'object' || Array.isArray(data) || !Array.isArray(data.tickets))
    return { error: 'The ticket list had an unexpected shape' };
  const tickets = [];
  for (const t of data.tickets) {
    if (!t || typeof t !== 'object') continue;
    if (
      typeof t.key !== 'string' ||
      !t.key.trim() ||
      typeof t.title !== 'string' ||
      !t.title.trim()
    )
      continue;
    tickets.push({
      key: t.key.trim().slice(0, 40),
      title: t.title.trim().slice(0, 300),
      status: text(t.status, 80) || '',
      statusCategory: categoryOf(t.statusCategory),
      priority: text(t.priority, 40) || null,
      updated: isoOrNull(t.updated),
      url: httpUrl(t.url),
    });
    if (tickets.length >= MAX_TICKETS) break;
  }
  return { site: httpUrl(data.site), tickets };
}

// ---------- the cache file: { version: 1, lists: { <all | PROJ>: { fetchedAt, site, tickets } } } ----------

function readCache() {
  try {
    const data = JSON.parse(readFileSync(ticketsCacheFile(), 'utf8'));
    return data && typeof data === 'object' && data.lists && typeof data.lists === 'object'
      ? data.lists
      : {};
  } catch {
    return {};
  }
}

function writeCache(key, entry) {
  const file = ticketsCacheFile();
  const lists = { ...readCache(), [key]: entry };
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify({ version: 1, lists }, null, 2) + '\n', { mode: 0o600 });
  renameSync(tmp, file);
}

// ---------- running claude ----------

// Starts `bin args`, writes `input` to its stdin and collects stdout. `onStdout(textSoFar)` returning true ends the run
// at once (the child is killed). Resolves { stdout, code, timedOut, stopped } or { error }; never rejects.
function runClaude(bin, args, { cwd, input, timeoutMs, onStdout, children }) {
  return new Promise((resolve) => {
    const spec = startSpec(bin, args);
    let child;
    try {
      child = spawn(spec.command, spec.args, {
        cwd,
        env: process.env,
        detached: process.platform !== 'win32',
        stdio: ['pipe', 'pipe', 'pipe'],
        ...spec.options,
      });
    } catch (error) {
      return resolve({ error });
    }
    children.add(child);
    let stdout = '';
    let done = false;
    let timedOut = false;
    const kill = () => killProcessTree(child.pid, 'SIGKILL', child);
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      children.delete(child);
      resolve(result);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      kill();
      finish({ stdout, code: null, timedOut: true });
    }, timeoutMs);
    timer.unref();
    child.stdout.on('data', (d) => {
      stdout += d;
      if (onStdout && onStdout(stdout)) {
        kill();
        finish({ stdout, code: null, stopped: true });
      }
    });
    child.stderr.on('data', () => {});
    child.on('error', (error) => finish({ error }));
    child.on('close', (code) => finish({ stdout, code, timedOut }));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

// The first system/init in the output so far -> its mcp_servers list, or null.
function initListIn(stdout) {
  for (const line of stdout.split('\n')) {
    const parsed = parseLine(line);
    if (parsed.ok) {
      const list = initMcpServers(parsed.event);
      if (list) return list;
    }
  }
  return null;
}

// app: the repo's context (repo, hub, latestMcpInit). Returns { routes, close }.
// opts (tests): now, fetchTimeoutMs, probeTimeoutMs.
export function createTickets(app, opts = {}) {
  const now = opts.now || Date.now;
  const fetchTimeoutMs =
    opts.fetchTimeoutMs || envMs('SHIPLINE_TICKETS_FETCH_TIMEOUT_MS', FETCH_TIMEOUT_MS);
  const probeTimeoutMs =
    opts.probeTimeoutMs || envMs('SHIPLINE_TICKETS_PROBE_TIMEOUT_MS', PROBE_TIMEOUT_MS);
  const children = new Set();
  let closed = false;
  // The last probe of this repo: { at, value: { name, status } }.
  let probe = null;
  // key -> { message, at } of the last failed fetch.
  const errors = new Map();

  // The project filter from .shipline/config.yml, read now: a valid Jira project key, else null (all projects).
  function projectFilter() {
    try {
      const raw = readFileSync(configFileOf(app.repo.root, app.repo.mode), 'utf8');
      const v = app.repo.lib.parseYaml(raw).jira_project;
      return typeof v === 'string' && JIRA_KEY_RE.test(v) ? v : null;
    } catch {
      return null;
    }
  }

  // { name, status } from the newer of the most recent chat's init (any repo) and this repo's last probe, else null.
  function detected() {
    const init = app.latestMcpInit ? app.latestMcpInit() : null;
    const fromInit = init ? { at: init.at, value: jiraServer(init.mcpServers) } : null;
    const best = fromInit && (!probe || fromInit.at >= probe.at) ? fromInit : probe;
    return best && best.value ? best : null;
  }

  function snapshot(key, project) {
    const cache = readCache()[key] || null;
    const d = detected();
    const status = d ? d.value.status : 'unknown';
    const err = errors.get(key);
    return {
      status,
      project,
      site: cache ? cache.site : null,
      fetchedAt: cache ? cache.fetchedAt : null,
      refreshing: inflight.has(key),
      error: err ? err.message : null,
      tickets: cache && (status === 'connected' || status === 'unknown') ? cache.tickets : [],
    };
  }

  const publish = (key, project) => {
    if (!closed) app.hub.send('tickets', snapshot(key, project));
  };

  // Learns the Jira server: a fresh-enough chat init, else a probe (`claude -p`, killed at its system/init).
  async function detect({ force }) {
    const d = detected();
    if (d && !force) return d.value;
    if (d && d.value.status === 'connected') return d.value;
    const bin = findClaude();
    if (!bin) return { name: null, status: 'failed', error: CLAUDE_MISSING };
    const r = await runClaude(bin, probeArgs(), {
      cwd: app.repo.root,
      input: 'hi\n',
      timeoutMs: probeTimeoutMs,
      onStdout: (out) => initListIn(out) !== null,
      children,
    });
    const list = r.stdout ? initListIn(r.stdout) : null;
    const value = list
      ? jiraServer(list)
      : { name: null, status: 'failed', error: r.timedOut ? TRUST_HINT : 'Claude did not start' };
    if (!closed) probe = { at: now(), value };
    return value;
  }

  async function fetchTickets(server, project) {
    const bin = findClaude();
    if (!bin) return { error: CLAUDE_MISSING };
    const r = await runClaude(bin, fetchArgs({ serverName: server.name }), {
      cwd: app.repo.root,
      input: fetchPrompt(project),
      timeoutMs: fetchTimeoutMs,
      children,
    });
    if (r.error)
      return { error: r.error.code === 'ENOENT' ? CLAUDE_MISSING : "Couldn't start Claude" };
    if (r.timedOut) return { error: 'Searching Jira took too long' };
    if (r.code !== 0) return { error: 'Claude could not search Jira' };
    return parseFetchResult(r.stdout);
  }

  // One run: detect, and when Jira is connected, fetch and cache.
  async function run(key, project, force) {
    errors.delete(key);
    const server = await detect({ force });
    if (closed) return;
    if (server.status !== 'connected') {
      if (server.error) errors.set(key, { message: server.error, at: now() });
      return;
    }
    const r = await fetchTickets(server, project);
    if (closed) return; // the server is stopping: nothing is written
    if (r.error) return void errors.set(key, { message: r.error, at: now() });
    try {
      writeCache(key, {
        fetchedAt: new Date(now()).toISOString(),
        site: r.site,
        tickets: r.tickets,
      });
    } catch (e) {
      errors.set(key, { message: "Couldn't save the ticket list", at: now() });
    }
  }

  // Starts a fetch for `key`, or joins the one in flight (one per key, shared by every repo with that filter).
  function start(key, project, force) {
    const running = inflight.get(key);
    if (running) {
      running.subs.add(() => publish(key, project));
      return;
    }
    const entry = { subs: new Set([() => publish(key, project)]) };
    inflight.set(key, entry);
    run(key, project, force)
      .catch((e) => {
        if (!closed) errors.set(key, { message: "Couldn't load your tickets", at: now() });
        if (app.log) app.log('tickets-error', { message: e && e.message });
      })
      .finally(() => {
        inflight.delete(key);
        for (const sub of entry.subs) sub();
      });
  }

  const keyOf = (project) => project || 'all';

  // peek: only report what is known (the chat's top bar wants the Jira site), never start a fetch.
  function get({ peek = false } = {}) {
    const project = projectFilter();
    const key = keyOf(project);
    if (!peek && !inflight.has(key)) {
      const cache = readCache()[key];
      const fresh = cache && now() - Date.parse(cache.fetchedAt) < FRESH_MS;
      const d = detected();
      const err = errors.get(key);
      const errRecent = err && now() - err.at < FRESH_MS;
      // Without a chat's init the probe is the only source, and it is looked at again after FRESH_MS.
      const probeStale = !d || (probe && d.value === probe.value && now() - probe.at >= FRESH_MS);
      const wants = !d ? true : d.value.status === 'connected' ? !fresh : probeStale;
      if (wants && !errRecent) start(key, project, !!d && d.value.status !== 'connected');
    }
    return snapshot(key, project);
  }

  function refresh() {
    const project = projectFilter();
    const key = keyOf(project);
    start(key, project, true);
    return snapshot(key, project);
  }

  return {
    routes: () => [
      {
        method: 'GET',
        path: '/api/tickets',
        handler: ({ url }) => get({ peek: url.searchParams.get('peek') === '1' }),
      },
      {
        method: 'POST',
        path: '/api/tickets/refresh',
        handler: () => {
          if (closed) throw new HttpError(503, 'stopping', 'The UI server is stopping');
          return refresh();
        },
      },
    ],
    // The UI server stops: any child goes with it, and nothing more is written.
    close() {
      closed = true;
      for (const child of children) killProcessTree(child.pid, 'SIGKILL', child);
      children.clear();
    },
  };
}
