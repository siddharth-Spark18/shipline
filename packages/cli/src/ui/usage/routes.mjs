// The /api/usage* routes: the explorer, the task and session pages with their transcripts and the CSV. Also the index
// refresh every 5 minutes and the SSE event `usage` (the index refreshed: clients refetch). Server-wide: registered next to
// /api/health in projects.mjs. Node 20+, no dependencies.
import { rmSync } from 'node:fs';
import path from 'node:path';
import { findAnyProject } from '../find-project.mjs';
import { HttpError } from '../http.mjs';
import { log } from '../log.mjs';
import { listChats } from '../sessions.mjs';
import { createUsageIndex, listRepos, loadAll, usageDir } from './index.mjs';
import { PRICES_AS_OF } from './prices.mjs';
import {
  FILTER_KEYS,
  GROUPS,
  RANGES,
  cleanFilters,
  csvOf,
  explore,
  filterError,
  prepare,
  sessionSummary,
  taskSummary,
} from './report.mjs';
import { sessionEntries, subagentEntries, taskStepEntries } from './transcript.mjs';

export const REFRESH_INTERVAL_MS = 5 * 60 * 1000;
// A GET waits this long for a refresh, then answers with what is indexed so far (a cold index of hundreds of MB finishes
// in the background; the page shows the progress and refetches on the SSE `usage` event).
export const REFRESH_WAIT_MS = 1500;
// A page's GET doesn't scan the session files again this soon after a scan. Without it, a chat that is writing its session file
// keeps every open page in a loop: the scan finds a change, the `usage` event makes the page refetch, the refetch scans.
export const REUSE_MS = 5000;

const ID = /^[A-Za-z0-9._-]{1,200}$/; // repo ids, task slugs and session ids
const AGENT_ID = /^[A-Za-z0-9_-]+$/;
const FILTER_MAX = 2000;

// The chat that worked on each task, from the chats' task_dirs: `${repoId}/${slug}` -> the most recent chat's id.
function chatIndex(repos) {
  const map = new Map();
  for (const repo of repos) {
    let chats = [];
    try {
      chats = listChats(repo.root);
    } catch {
      continue;
    }
    for (const c of chats) {
      for (const dir of c.task_dirs || []) {
        const key = `${repo.repoId}/${path.basename(dir)}`;
        const prev = map.get(key);
        if (!prev || String(c.last_active || '') >= String(prev.at))
          map.set(key, { id: c.id, at: c.last_active || '' });
      }
    }
  }
  return map;
}

// A chat worktree's project id means its main project: usage is kept per repo.
const mainIdOf = (id) => {
  const p = findAnyProject(id);
  return (p && p.worktreeOf) || id;
};

const bad = (message) => new HttpError(400, 'bad-request', message);

// A required id parameter (repoId, slug, sessionId), checked against its pattern.
function idParam(url, name) {
  const v = url.searchParams.get(name) || '';
  if (!v) throw bad(`${name} is required`);
  if (!ID.test(v)) throw bad(`${name} is not valid`);
  return v;
}

// The explorer's query string -> { range, group, filters }. 400 for a bad value or a filter that needs another one.
function parseQuery(url) {
  const range = url.searchParams.get('range') || '7d';
  if (!RANGES.includes(range)) throw bad(`range must be one of ${RANGES.join(', ')}`);
  const group = url.searchParams.get('group') || 'task';
  if (!GROUPS.includes(group)) throw bad(`group must be one of ${GROUPS.join(', ')}`);
  const raw = {};
  for (const k of FILTER_KEYS) {
    const v = url.searchParams.get(k);
    if (v === null || v === '') continue;
    if (v.length > FILTER_MAX) throw bad(`${k} is too long`);
    raw[k] = v;
  }
  if (raw.repo) {
    if (!ID.test(raw.repo)) throw bad('repo is not valid');
    raw.repo = mainIdOf(raw.repo);
  }
  const filters = cleanFilters(raw);
  const problem = filterError(filters);
  if (problem) throw bad(problem);
  return { range, group, filters };
}

// app: the server (hub). opts (tests): refreshWaitMs, intervalMs, reuseMs. -> { routes, start, stop, index, tick }.
export function createUsage(app, opts = {}) {
  const hub = app.hub;
  const index = createUsageIndex({
    onChange: (progress) => {
      try {
        hub.send('usage', { indexing: progress });
      } catch {
        // No browser connected.
      }
    },
  });
  let timer = null;
  let stopped = false;
  let scannedAt = -Infinity; // when the last scan ended (monotonic ms)
  let later = null; // the scan a skipped GET left for the end of the reuse time

  const buildPrep = () => prepare({ repos: listRepos(), sessions: loadAll() });

  async function scan() {
    try {
      await index.refresh();
    } catch (e) {
      log('usage-refresh-error', { message: e && e.message });
    }
    scannedAt = performance.now();
  }

  // For the pages: as `refreshed`, but right after a scan it answers from the index and scans once when the reuse time is over,
  // so what was written in between still arrives (that scan sends the `usage` event if it finds something).
  async function fresh() {
    const left = scannedAt + (opts.reuseMs ?? REUSE_MS) - performance.now();
    if (left <= 0 || index.running()) return refreshed();
    if (later || stopped) return;
    later = setTimeout(() => {
      later = null;
      void tick();
    }, left);
    later.unref();
  }

  // Refreshes the index (one refresh shared by everyone who asks) and waits for it, but not past `refreshWaitMs`.
  async function refreshed() {
    const p = scan();
    await Promise.race([
      p,
      new Promise((r) => setTimeout(r, opts.refreshWaitMs ?? REFRESH_WAIT_MS).unref()),
    ]);
  }

  async function tick() {
    if (!stopped) await scan();
  }

  const requireRepo = (prep, repoId) => {
    if (!prep.repos.has(repoId)) throw new HttpError(404, 'unknown-repo', 'No such project');
  };
  const requireFilterRepo = (prep, filters) => {
    if (filters.repo) requireRepo(prep, filters.repo);
  };

  const routes = () => [
    {
      method: 'GET',
      path: '/api/usage',
      async handler({ url }) {
        const q = parseQuery(url);
        await fresh();
        const prep = buildPrep();
        requireFilterRepo(prep, q.filters);
        return {
          ...explore(prep, q),
          pricesAsOf: PRICES_AS_OF,
          indexing: index.progress(),
          refreshedAt: index.lastRefresh(),
        };
      },
    },
    {
      method: 'GET',
      path: '/api/usage/task',
      async handler({ url }) {
        const repoId = mainIdOf(idParam(url, 'repoId'));
        const slug = idParam(url, 'slug');
        await fresh();
        const prep = buildPrep();
        requireRepo(prep, repoId);
        const chats = chatIndex([prep.repos.get(repoId)]);
        const out = taskSummary(prep, repoId, slug, {
          chatIdOf: (r, s) => (chats.get(`${r}/${s}`) || {}).id || null,
        });
        if (!out) throw new HttpError(404, 'unknown-task', 'No such task');
        return { ...out, indexing: index.progress() };
      },
    },
    {
      method: 'GET',
      path: '/api/usage/task/transcript',
      async handler({ url }) {
        const repoId = mainIdOf(idParam(url, 'repoId'));
        const slug = idParam(url, 'slug');
        const step = url.searchParams.get('step') || '';
        if (!step || step.length > 200) throw bad('step is required');
        await fresh();
        const prep = buildPrep();
        requireRepo(prep, repoId);
        if (!prep.repos.get(repoId).tasks.some((t) => t.slug === slug))
          throw new HttpError(404, 'unknown-task', 'No such task');
        return taskStepEntries(prep, repoId, slug, step);
      },
    },
    {
      method: 'GET',
      path: '/api/usage/session',
      async handler({ url }) {
        const repoId = mainIdOf(idParam(url, 'repoId'));
        const sessionId = idParam(url, 'sessionId');
        await fresh();
        const prep = buildPrep();
        requireRepo(prep, repoId);
        const out = sessionSummary(prep, repoId, sessionId);
        if (!out) throw new HttpError(404, 'unknown-session', 'No such session');
        return { ...out, indexing: index.progress() };
      },
    },
    {
      method: 'GET',
      path: '/api/usage/session/transcript',
      async handler({ url }) {
        const repoId = mainIdOf(idParam(url, 'repoId'));
        const sessionId = idParam(url, 'sessionId');
        await fresh();
        const prep = buildPrep();
        requireRepo(prep, repoId);
        const out = sessionEntries(prep, repoId, sessionId);
        if (!out) throw new HttpError(404, 'unknown-session', 'No such session');
        return out;
      },
    },
    {
      method: 'GET',
      path: '/api/usage/subagent',
      async handler({ url }) {
        const repoId = mainIdOf(idParam(url, 'repoId'));
        const sessionId = idParam(url, 'sessionId');
        const agentId = url.searchParams.get('agentId') || '';
        if (!AGENT_ID.test(agentId)) throw bad('agentId is not valid');
        await fresh();
        const prep = buildPrep();
        requireRepo(prep, repoId);
        const out = subagentEntries(prep, repoId, sessionId, agentId);
        if (!out) throw new HttpError(404, 'unknown-agent', 'No such subagent run');
        return out;
      },
    },
    {
      method: 'GET',
      path: '/api/usage/export.csv',
      async handler({ url, res }) {
        const q = parseQuery(url);
        await fresh();
        const prep = buildPrep();
        requireFilterRepo(prep, q.filters);
        const text = csvOf(explore(prep, q));
        res.writeHead(200, {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Length': Buffer.byteLength(text),
          'Content-Disposition': `attachment; filename="shipline-usage-${q.range}-${q.group}.csv"`,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(text);
      },
    },
  ];

  return {
    routes,
    index,
    // A refresh that is waited for, but not past `refreshWaitMs` (the Live review asks for the sessions as they are now).
    refreshed,
    // Starts the 5-minute index refresh and removes what the 3.1.0 dev review left behind (once per start, errors ignored).
    start() {
      if (timer) return;
      for (const name of ['reviews', 'review-cwd']) {
        try {
          rmSync(path.join(usageDir(), name), { recursive: true, force: true });
        } catch {
          // Not removable: left alone.
        }
      }
      stopped = false;
      timer = setInterval(tick, opts.intervalMs ?? REFRESH_INTERVAL_MS);
      timer.unref();
    },
    stop() {
      stopped = true;
      clearInterval(timer);
      timer = null;
      clearTimeout(later);
      later = null;
    },
    tick,
  };
}
