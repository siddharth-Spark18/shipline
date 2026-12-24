// The Tasks panel's data: open tasks, working-tree changes and file access. Node 20+, no dependencies.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
// git's own name for "no file" in --no-index mode; it works on every platform (see git.mjs).
const GIT_NULL = '/dev/null';
import path from 'node:path';
import {
  CHAT_AGENT,
  LEGACY_CLOSED_REASON,
  MODEL_KEYS,
  MODEL_ROLES,
  STEPS,
  cleanLastRun,
  currentStep,
  effectiveModel,
  fingerprint,
  isStepManifest,
  migrateManifest,
  taskDocPaths,
  validateTestCases,
  TEST_CASES_FILE,
  stepText,
  writeJson as packagedWriteJson,
} from '../../templates/shipline/bin/lib.mjs';
import { stateDir, tasksDir } from '../store.mjs';
import { HttpError } from './http.mjs';
import {
  fileDiff,
  gitOk,
  gitRun,
  looksBinary,
  mergeBase,
  clearMergeBaseCache,
  gitEnv,
} from './git.mjs';
import { log } from './log.mjs';
import { gitBranch } from './repo.mjs';

const RAW_LIMIT = 20 * 1024 * 1024;
const FILE_LIMIT = 1024 * 1024;

const FINGERPRINT_TTL_MS = 5000;
// The current code fingerprint per repo root, recomputed at most once per FINGERPRINT_TTL_MS (it runs git).
const fingerprints = new Map();

function currentFingerprint(root) {
  const hit = fingerprints.get(root);
  const t = Date.now();
  if (hit && t - hit.at < FINGERPRINT_TTL_MS) return hit.value;
  const value = fingerprint(root);
  fingerprints.set(root, { at: t, value });
  return value;
}

const DIFF_STAT_FILE_LIMIT = 1024 * 1024;

const sumCounts = (items) => ({
  additions: items.reduce((n, c) => n + (c.additions || 0), 0),
  deletions: items.reduce((n, c) => n + (c.deletions || 0), 0),
});

// Lines in an untracked file as `git diff --numstat --no-index` counts them: 0 for a binary or an unreadable file.
function untrackedLines(root, file) {
  try {
    const buf = readFileSync(path.join(root, file));
    if (buf.length > DIFF_STAT_FILE_LIMIT || looksBinary(buf)) return 0;
    let n = 0;
    for (const byte of buf) if (byte === 10) n++;
    return buf.length > 0 && buf[buf.length - 1] !== 10 ? n + 1 : n;
  } catch {
    return 0;
  }
}

const gitSync = (root, args) =>
  execFileSync('git', args, {
    cwd: root,
    env: gitEnv(),
    stdio: ['ignore', 'pipe', 'ignore'],
    maxBuffer: 64 * 1024 * 1024,
    timeout: 30_000,
  }).toString();

// { additions, deletions } from `base` to the working tree: commits and uncommitted changes together
// (`git diff --numstat <base>`), plus the untracked files, whose lines all count as added. null when `base` is
// missing or not a commit in this repo. Cached per root and base with the fingerprint TTL, so an SSE refresh
// doesn't rerun git for every task.
const diffStats = new Map();
// Forgets the cached counts (tests change the tree and ask again within the TTL).
export const clearDiffStatCache = () => {
  diffStats.clear();
  branchLists.clear();
  clearMergeBaseCache();
};
export function diffStatSince(root, base) {
  if (typeof base !== 'string' || !/^[0-9a-fA-F]{7,64}$/.test(base)) return null;
  const cacheKey = `${root}\0${base}`;
  const hit = diffStats.get(cacheKey);
  const t = Date.now();
  if (hit && t - hit.at < FINGERPRINT_TTL_MS) return hit.value;
  let value = null;
  try {
    gitSync(root, ['cat-file', '-e', `${base}^{commit}`]);
    const tracked = [
      ...parseNumstatZ(gitSync(root, ['diff', '--numstat', '-M', '-z', base])).values(),
    ];
    const untracked = gitSync(root, ['ls-files', '--others', '--exclude-standard', '-z'])
      .split('\0')
      .filter(Boolean)
      .map((f) => ({ additions: untrackedLines(root, f), deletions: 0 }));
    value = sumCounts([...tracked, ...untracked]);
  } catch {
    value = null;
  }
  diffStats.set(cacheKey, { at: t, value });
  return value;
}

// manifest.checks -> { ran_at, stale, results } for the browser, or null before the first run. `stale` is true when
// the code changed since the run.
function checksView(root, manifest) {
  const ch = manifest.checks;
  if (!ch || typeof ch !== 'object' || !Array.isArray(ch.results)) return null;
  const stale =
    typeof ch.fingerprint === 'string' &&
    ch.fingerprint !== '' &&
    (() => {
      const now = currentFingerprint(root);
      return now !== null && now !== ch.fingerprint;
    })();
  return {
    ran_at: ch.ran_at ?? null,
    stale,
    results: ch.results.map((r) => ({
      name: r.name,
      command: r.command ?? '',
      exit: typeof r.exit === 'number' ? r.exit : null,
      duration_ms: typeof r.duration_ms === 'number' ? r.duration_ms : 0,
      tail: typeof r.tail === 'string' ? r.tail : '',
    })),
  };
}

// Is the process in a QA run lock alive? (qa-run.lock holds { pid, at } and, once the QA copy of the app is up, { qa: { pid, started } }.)
function lockAlive(dir) {
  try {
    const lock = JSON.parse(readFileSync(path.join(dir, 'qa-run.lock'), 'utf8'));
    if (!lock || !Number.isInteger(lock.pid) || lock.pid <= 0) return false;
    process.kill(lock.pid, 0);
    return true;
  } catch (e) {
    return Boolean(e && e.code === 'EPERM');
  }
}

// The progress of the task's last QA run, from `lastRun` (written only by qa-run.mjs) and the run's lock:
// { state: 'running' | 'finished' | 'interrupted', total, done, current, passed, failed, notRun }, or null when there is none.
// Running: it has not ended and the lock's process is alive. Interrupted: it has not ended and that process is gone.
export function qaRunOf(dir, lastRun) {
  const lr = cleanLastRun(lastRun);
  if (!lr) return null;
  const state = lr.ended === 'finished' ? 'finished' : lockAlive(dir) ? 'running' : 'interrupted';
  return {
    state,
    total: lr.total,
    done: lr.done,
    current: lr.current,
    passed: lr.passed,
    failed: lr.failed,
    notRun: lr.notRun,
  };
}

// qaRunOf for a task folder: reads `lastRun` from its test-cases.json (null when there is no file, or none in it).
export function qaRunOfTask(dir) {
  try {
    const raw = JSON.parse(readFileSync(path.join(dir, TEST_CASES_FILE), 'utf8'));
    return raw && typeof raw === 'object' ? qaRunOf(dir, raw.lastRun) : null;
  } catch {
    return null;
  }
}

// The task's test-cases.json for the panel: { run, rounds, counts, cases } (screenshot paths absolute, inside the task folder), null
// when there is no file, or { error } when it can't be read or is invalid.
function testCasesView(dir) {
  const file = path.join(dir, TEST_CASES_FILE);
  let raw;
  try {
    raw = readFileSync(file, 'utf8');
  } catch (e) {
    return e && e.code === 'ENOENT' ? null : { error: 'it could not be read' };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { error: 'it is not valid JSON' };
  }
  const r = validateTestCases(parsed, { taskDir: dir });
  if (!r.ok) return { error: r.error };
  const run = qaRunOf(dir, r.data.lastRun);
  return {
    run,
    rounds: r.data.rounds,
    note: r.data.note,
    counts: r.counts,
    adjusted: r.data.adjusted,
    cases: r.data.cases.map((c) => ({
      id: c.id,
      title: c.title,
      criterion: c.criterion,
      type: c.type,
      expected: c.expected,
      // A case recorded as running is running only while its run is alive; otherwise it was not run.
      status: c.status === 'running' && !(run && run.state === 'running') ? 'not-run' : c.status,
      reason: c.reason || '',
      steps: c.run.map((s) => stepText(s)),
      evidence: c.evidence.map((ev) =>
        ev.kind === 'screenshot'
          ? {
              kind: 'screenshot',
              path: path.join(dir, ...ev.path.split('/')),
              caption: ev.caption || '',
              missing: ev.missing === true,
            }
          : ev,
      ),
    })),
  };
}

// The task's owner.json ({ session, last_seen }) as { session, last_seen, active } (active: seen in the last 10
// minutes), or null when missing or unreadable.
function readOwnerOf(dir) {
  try {
    const o = JSON.parse(readFileSync(path.join(dir, 'owner.json'), 'utf8'));
    if (!o || typeof o.session !== 'string') return null;
    const seen = Date.parse(o.last_seen);
    return {
      session: o.session,
      last_seen: o.last_seen,
      active: Number.isFinite(seen) && Date.now() - seen < 10 * 60 * 1000,
    };
  } catch {
    return null;
  }
}

// A version 2 manifest (the nine-step path) is returned as version 3, in memory; stage.mjs writes it back on its next write.
function readManifest(dir) {
  try {
    return migrateManifest(JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8')));
  } catch {
    return null;
  }
}

// The folder task folders are read from: the store's tasks/ folder (every 1.x repo keeps its tasks there).
export function tasksBase(root) {
  return tasksDir(root);
}

// The task entry the panel is built from: { dir, slug, type, branch, done, next, legacy, manifest }. `next` is the id of
// the current step. A version 1 manifest (a 2.x workflow task) is `legacy` and has no steps.
function entryOf(dir, slug, m) {
  if (!m || !m.task) return null;
  if (isStepManifest(m)) {
    const cur = currentStep(m);
    return {
      dir,
      slug,
      type: m.task.type ?? null,
      branch: m.task.branch,
      done: m.steps.filter((s) => s.status === 'done').map((s) => s.id),
      next: cur ? cur.id : null,
      legacy: false,
      manifest: m,
    };
  }
  if (!Array.isArray(m.stages)) return null;
  return {
    dir,
    slug,
    type: null,
    branch: m.task.branch,
    done: m.stages.filter((s) => s.status === 'done').map((s) => s.id),
    next: null,
    legacy: true,
    manifest: m,
  };
}

// Every task folder under the tasks base that is still open: a current step, not complete, not abandoned. With its
// manifest. `dir` is the absolute folder path (an opaque id for the browser). The UI's own copy of the scan, used for
// every repo whatever its interface. A version 1 manifest is never open.
export function readOpenTasks(root) {
  const open = [];
  const base = tasksBase(root);
  if (!existsSync(base)) return open;
  let entries;
  try {
    entries = readdirSync(base, { withFileTypes: true });
  } catch {
    return open;
  }
  for (const d of entries) {
    if (!d.isDirectory()) continue;
    const dir = path.join(base, d.name);
    const m = readManifest(dir);
    if (!isStepManifest(m) || m.complete || m.abandoned) continue; // an abandoned task is not unfinished work (`stage.mjs resume` brings one back)
    const entry = entryOf(dir, d.name, m);
    if (entry && entry.next) open.push(entry);
  }
  return open;
}

// Same shape as listOpenTasks in the vendored lib.mjs: { dir, slug, type, branch, done, next }.
export function listOpenTasks(root) {
  return readOpenTasks(root).map(({ manifest, legacy: _legacy, ...task }) => task);
}

// One task folder in the store, finished or not: { dir, slug, type, branch, done, next, legacy, manifest }, or null when
// the folder is outside this repo's store, missing, or has no readable manifest (each with a log line only). `dir` is
// an absolute store path, as the chat state stores it.
export function readTask(root, dir) {
  if (typeof dir !== 'string' || !dir || dir.includes('\0')) return null;
  const inStore = resolveInsideStore(root, path.resolve(dir));
  if (!inStore) {
    log('task-outside-store', { dir });
    return null;
  }
  if (inStore.missing) {
    log('task-missing', { dir });
    return null;
  }
  const entry = entryOf(dir, path.basename(inStore.real), readManifest(inStore.real));
  if (!entry) {
    log('task-unreadable', { dir });
    return null;
  }
  return entry;
}

// `git status --porcelain=v1 -z --untracked-files=all` -> [{ path, oldPath?, index, worktree }].
export function parseStatusZ(out) {
  const tokens = out.split('\0');
  const changes = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.length < 4) continue;
    const index = t[0];
    const worktree = t[1];
    const change = { path: t.slice(3), index, worktree };
    if (index === 'R' || index === 'C' || worktree === 'R' || worktree === 'C')
      change.oldPath = tokens[++i];
    changes.push(change);
  }
  return changes;
}

export async function gitChanges(root) {
  try {
    const { stdout } = await gitRun(root, [
      'status',
      '--porcelain=v1',
      '-z',
      '--untracked-files=all',
    ]);
    return parseStatusZ(stdout);
  } catch {
    return []; // not a git repo, or git failed
  }
}

// 'added' | 'modified' | 'deleted' | 'renamed' for one raw status entry. Untracked files count as added.
export function changeStatus({ index, worktree }) {
  if (index === 'D' || worktree === 'D') return 'deleted';
  if (index === 'R' || index === 'C' || worktree === 'R' || worktree === 'C') return 'renamed';
  if (index === 'A' || index === '?' || worktree === 'A') return 'added';
  return 'modified';
}

const countOf = (v) => (v === '-' ? null : Number(v));

// `git diff --numstat -M -z` output -> Map<path, { additions, deletions }> (null counts for binary files).
// A rename record is `adds\tdels\t\0old\0new\0`, a plain one `adds\tdels\tpath\0`. Keyed by the new path.
export function parseNumstatZ(out) {
  const tokens = out.split('\0');
  const map = new Map();
  for (let i = 0; i < tokens.length; i++) {
    const m = /^(-|\d+)\t(-|\d+)\t(.*)$/s.exec(tokens[i]);
    if (!m) continue;
    const counts = { additions: countOf(m[1]), deletions: countOf(m[2]) };
    if (m[3] === '') {
      const to = tokens[i + 2];
      i += 2;
      if (to !== undefined) map.set(to, counts);
    } else map.set(m[3], counts);
  }
  return map;
}

// Line counts of one file against nothing: `git diff --numstat --no-index /dev/null <path>` (exit 1 = differs).
async function untrackedCounts(root, file) {
  try {
    const { stdout } = await gitRun(
      root,
      ['diff', '--numstat', '--no-index', '--', GIT_NULL, file],
      [0, 1],
    );
    const m = /^(-|\d+)\t(-|\d+)\t/.exec(stdout);
    return m
      ? { additions: countOf(m[1]), deletions: countOf(m[2]) }
      : { additions: null, deletions: null };
  } catch {
    return { additions: null, deletions: null };
  }
}

// The GET /api/tasks `changes` list:
// [{ path, oldPath?, status, additions: number|null, deletions: number|null }].
export async function collectChanges(root) {
  const raw = await gitChanges(root);
  if (raw.length === 0) return [];
  const hasCommits = await gitOk(root, ['rev-parse', '--verify', '--quiet', 'HEAD']);
  let tracked = new Map();
  if (hasCommits) {
    try {
      tracked = parseNumstatZ(
        (await gitRun(root, ['diff', '--numstat', '-M', '-z', 'HEAD'])).stdout,
      );
    } catch {
      // Counts stay null.
    }
  }
  const out = new Array(raw.length);
  const pending = [];
  raw.forEach((c, i) => {
    const entry = {
      path: c.path,
      ...(c.oldPath ? { oldPath: c.oldPath } : {}),
      status: changeStatus(c),
      additions: null,
      deletions: null,
    };
    out[i] = entry;
    const known = tracked.get(c.path);
    if (known) Object.assign(entry, known);
    else if (!hasCommits || (c.index === '?' && c.worktree === '?')) pending.push(i);
  });
  for (let n = 0; n < pending.length; n += 16) {
    await Promise.all(
      pending.slice(n, n + 16).map(async (i) => {
        // A deleted file has nothing to read; only files on disk are counted this way.
        if (out[i].status === 'deleted') return;
        Object.assign(out[i], await untrackedCounts(root, out[i].path));
      }),
    );
  }
  return out;
}

// ---------- the whole branch's changes ----------

const NAME_STATUS = { A: 'added', D: 'deleted', R: 'renamed', C: 'renamed' };

// `git diff --name-status -M -z` output -> [{ path, oldPath?, status }] ('added' | 'modified' | 'deleted' | 'renamed').
export function parseNameStatusZ(out) {
  const tokens = out.split('\0');
  const list = [];
  for (let i = 0; i < tokens.length; i++) {
    const code = tokens[i];
    if (!code) continue;
    const letter = code[0];
    if (letter === 'R' || letter === 'C') {
      const from = tokens[i + 1];
      const to = tokens[i + 2];
      i += 2;
      if (from !== undefined && to !== undefined)
        list.push({ path: to, oldPath: from, status: 'renamed' });
    } else {
      const file = tokens[++i];
      if (file !== undefined) list.push({ path: file, status: NAME_STATUS[letter] || 'modified' });
    }
  }
  return list;
}

// Branch lists per root: { at, key, value }. Same short lifetime as diffStatSince, and dropped at once when HEAD, the
// base or the uncommitted list changed (the key), so an edit is never hidden behind a stale list.
const branchLists = new Map();

// The base branch names to try, in order: the open pull request's base (only what GET /api/pr has cached; never a new
// gh call from here), then the default branch(es).
function baseNames(app) {
  const names = [];
  try {
    const fromPr = app.pr && typeof app.pr.cachedBase === 'function' ? app.pr.cachedBase() : null;
    if (fromPr) names.push(fromPr);
  } catch {
    // No pull request base.
  }
  let defaults = ['main', 'master'];
  try {
    const found = app.repo.lib.defaultBranches(app.repo.root);
    if (Array.isArray(found) && found.length) defaults = found;
  } catch {
    // The default names stand.
  }
  return [...names, ...defaults];
}

// The merge-base for the current branch, or null on a base branch itself (a default branch, or the base of its own pull
// request), a detached HEAD, a repo with no commits or when no merge-base resolves.
async function branchBase(app) {
  const { root } = app.repo;
  const branch = gitBranch(root);
  if (!branch) return null;
  const names = baseNames(app);
  if (names.includes(branch)) return null;
  return mergeBase(root, names);
}

// GET /api/tasks `branchChanges`: { base, changes, diffStat } for everything since the branch left its base, committed
// and uncommitted together (plus untracked files), or null when the panel should show the uncommitted list only.
export async function branchChangesOf(app, uncommitted) {
  const { root } = app.repo;
  const mb = await branchBase(app);
  if (!mb) return null;
  const key = `${mb.name}\0${mb.commit}\0${JSON.stringify(uncommitted)}`;
  const hit = branchLists.get(root);
  const t = Date.now();
  if (hit && hit.key === key && t - hit.at < FINGERPRINT_TTL_MS) return hit.value;
  let value = null;
  try {
    const [nameStatus, numstat, others] = await Promise.all([
      gitRun(root, ['diff', '--name-status', '-M', '-z', mb.commit]),
      gitRun(root, ['diff', '--numstat', '-M', '-z', mb.commit]),
      gitRun(root, ['ls-files', '--others', '--exclude-standard', '-z']),
    ]);
    const counts = parseNumstatZ(numstat.stdout);
    const changes = parseNameStatusZ(nameStatus.stdout).map((c) => ({
      ...c,
      additions: null,
      deletions: null,
      ...(counts.get(c.path) || {}),
    }));
    const known = new Set(changes.map((c) => c.path));
    const untracked = others.stdout
      .split('\0')
      .filter((f) => f && !known.has(f))
      .map((f) => ({ path: f, status: 'added', additions: null, deletions: null }));
    for (let n = 0; n < untracked.length; n += 16) {
      await Promise.all(
        untracked
          .slice(n, n + 16)
          .map(async (c) => Object.assign(c, await untrackedCounts(root, c.path))),
      );
    }
    const all = [...changes, ...untracked].sort((a, b) =>
      a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
    );
    value = { base: mb.name, changes: all, diffStat: sumCounts(all) };
  } catch {
    value = null;
  }
  branchLists.set(root, { at: t, key, value });
  return value;
}

function storeFiles(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isFile() && !d.name.endsWith('.json')) // every .json here (manifest.json, owner.json) is Shipline's own state, not a task document
      .map((d) => {
        const st = statSync(path.join(dir, d.name));
        return { name: d.name, size: st.size, mtime: Math.floor(st.mtimeMs) };
      });
  } catch {
    return [];
  }
}

// A task's files: those in its store folder, and, for a task whose plan and wireframes live in the repo (task.docs), the
// ones that exist in this checkout under their usual names (plan.md, wireframes.html) with `repoPath` (repo-relative).
// For such a task the store's own plan.md and wireframes.html are not listed. A task without task.docs lists the store.
function taskFiles(dir, root, manifest) {
  const files = storeFiles(dir);
  const repo = taskDocPaths(root, manifest, dir).repo;
  if (!repo) return files;
  const out = files.filter((f) => f.name !== 'plan.md' && f.name !== 'wireframes.html');
  for (const [name, repoPath] of [
    ['plan.md', repo.plan],
    ['wireframes.html', repo.wireframes],
  ]) {
    try {
      const st = statSync(path.join(root, repoPath));
      if (st.isFile()) out.push({ name, size: st.size, mtime: Math.floor(st.mtimeMs), repoPath });
    } catch {
      // Not written in this checkout (yet).
    }
  }
  return out;
}

// The GET /api/tasks body (also the SSE `tasks` event data).
export async function collectTasks(app) {
  const { root } = app.repo;
  const { cfg, error } = app.repo.getConfig();
  const changes = await collectChanges(root);
  const branch = gitBranch(root);
  const diffStat = sumCounts(changes);
  const branchChanges = await branchChangesOf(app, changes);
  if (!cfg) return { tasks: [], changes, branchChanges, branch, diffStat, configError: error };

  const taskView = makeTaskView(app);
  const tasks = readOpenTasks(root).map(taskView);
  return { tasks, changes, branchChanges, branch, diffStat };
}

// Task entries (from readOpenTasks or readTask) -> the Task shape the browser gets: the six steps with their status
// and skip reasons, the two recorded answers and the type. A version 1 task (Shipline 2.x) is shown as abandoned, with
// its old stage list as plain read-only data under `legacy`.
export function makeTaskView(app) {
  const { root } = app.repo;
  return (t) => {
    const m = t.manifest;
    const abandoned =
      m.abandoned && typeof m.abandoned === 'object'
        ? { at: m.abandoned.at ?? null, reason: m.abandoned.reason ?? '' }
        : t.legacy
          ? { at: null, reason: LEGACY_CLOSED_REASON }
          : null;
    const view = {
      dir: t.dir,
      slug: t.slug,
      title: m.task.title ?? t.slug,
      key: typeof m.task.key === 'string' && m.task.key ? m.task.key : null,
      type: t.type,
      branch: t.branch,
      steps: t.legacy
        ? []
        : m.steps.map((s) => {
            const def = STEPS.find((d) => d.id === s.id);
            const step = {
              id: s.id,
              name: typeof s.name === 'string' && s.name ? s.name : def ? def.name : s.id,
              status: s.status,
              document: def ? def.document : null,
            };
            if (s.custom === true) step.custom = true;
            if (s.mode === 'ask') step.mode = 'ask';
            if (typeof s.agent === 'string' && s.agent) step.agent = s.agent;
            if (typeof s.model === 'string' && s.model) step.model = s.model;
            if (Array.isArray(s.skills) && s.skills.length)
              step.skills = s.skills.filter((n) => typeof n === 'string');
            if (s.reason) step.reason = s.reason;
            const workers = t.legacy ? [] : workersView(m, s);
            if (workers.length) step.workers = workers;
            return step;
          }),
      passes: passesView(m.passes),
      models: t.legacy ? null : modelsView(m),
      answers: answersView(m.answers),
      followup: followupView(m.followup),
      files: taskFiles(t.dir, root, m),
      checks: t.legacy ? null : checksView(root, m),
      testCases: t.legacy ? null : testCasesView(t.dir),
      abandoned,
      owner: readOwnerOf(t.dir),
      diffStat: diffStatSince(root, m.task.base_commit),
    };
    if (t.legacy) {
      view.legacy = {
        workflow: m.task.workflow ?? null,
        stages: m.stages.map((s) => ({
          id: s.id,
          status: s.status,
          ...(s.reason ? { reason: s.reason } : {}),
        })),
      };
    }
    return view;
  };
}

// What the panel calls each agent worker (the labels of the Steps tab); Claude when the chat does the work.
const WORKER_NAMES = {
  planner: 'Planner',
  build: 'Builder',
  qa: 'QA tester',
  reviewer: 'Reviewer',
  plan_review: 'Plan reviewer',
  security_review: 'Security reviewer',
  debug: 'Debugger',
  docs: 'Docs writer',
  wireframes: 'Wireframes',
};

// The workers that have skills at one step of a task: [{ worker, name, skills }], in the order of the step. `worker` is the
// settings key (`plan` is Claude's interview, `planner` the Planner); `name` is "Claude" for the chat, else the agent's label (an
// agent of your own shows its own name). A custom step's own agent and skills stay on the step. A task from before manifest.skills
// has only its steps' skills: they go to Claude for Plan, to the Builder for Build, to QA and the reviewer for Verify and to Claude
// for the other steps.
function workersView(m, s) {
  if (s.custom === true) return [];
  const strings = (v) => (Array.isArray(v) ? v.filter((n) => typeof n === 'string') : []);
  const agents = m.agents && typeof m.agents === 'object' ? m.agents : {};
  const passes = m.passes && typeof m.passes === 'object' ? m.passes : {};
  const agentOf = (key) =>
    key === 'planner'
      ? agents.plan
      : key === 'plan_review' || key === 'security_review'
        ? passes[key]?.agent
        : agents[key];
  const out = [];
  const add = (worker, name, skills) => {
    if (skills.length) out.push({ worker, name, skills });
  };
  const agentName = (key) => {
    const v = agentOf(key);
    return typeof v === 'string' && v && !v.startsWith('shipline:') && v !== CHAT_AGENT
      ? v
      : WORKER_NAMES[key];
  };
  const has = m.skills && typeof m.skills === 'object' && !Array.isArray(m.skills);
  if (!has) {
    const own = strings(s.skills);
    if (s.id === 'build') add('build', agentName('build'), own);
    else if (s.id === 'verify') {
      add('qa', agentName('qa'), own);
      add('reviewer', agentName('reviewer'), own);
    } else add(s.id, 'Claude', own);
    return out;
  }
  const of = (key) => strings(m.skills[key]);
  if (s.id === 'plan') {
    const planner = agents.plan === CHAT_AGENT;
    add('plan', 'Claude', [
      ...of('plan'),
      ...(planner ? of('planner').filter((n) => !of('plan').includes(n)) : []),
    ]);
    if (!planner) add('planner', agentName('planner'), of('planner'));
    for (const key of ['debug', 'wireframes', 'plan_review', 'qa'])
      add(key, agentName(key), of(key));
  } else if (s.id === 'build') {
    add('build', agents.build === CHAT_AGENT ? 'Claude' : agentName('build'), of('build'));
    add('docs', agentName('docs'), of('docs'));
  } else if (s.id === 'verify') {
    for (const key of ['qa', 'reviewer', 'security_review']) add(key, agentName(key), of(key));
  } else add(s.id, 'Claude', of(s.id));
  return out;
}

// manifest.passes -> { plan_review, security_review }, each { mode: run | ask | off, agent? }; null for a task started before
// the passes existed.
function passesView(p) {
  if (!p || typeof p !== 'object') return null;
  const out = {};
  for (const k of ['plan_review', 'security_review']) {
    const r = p[k];
    if (r && typeof r === 'object' && ['run', 'ask', 'off'].includes(r.mode)) {
      out[k] = { mode: r.mode };
      if (typeof r.agent === 'string' && r.agent) out[k].agent = r.agent;
    }
  }
  return Object.keys(out).length ? out : null;
}

// The model each use of an agent runs on in this task, as `stage.mjs` passes it: { <MODEL_KEYS entry>: 'opus' | 'sonnet' |
// 'haiku' | 'chat' | null } (null: the agent's own file decides). The task's explicit choices (manifest.models) win, then the
// default of the role for a Shipline agent. An older task without `models` shows the defaults.
function modelsView(m) {
  const agents = m.agents && typeof m.agents === 'object' ? m.agents : {};
  const passes = m.passes && typeof m.passes === 'object' ? m.passes : {};
  const out = {};
  for (const key of MODEL_KEYS) {
    const role = MODEL_ROLES[key];
    const value =
      role === 'plan_review' || role === 'security_review' ? passes[role]?.agent : agents[role];
    out[key] = effectiveModel(key, typeof value === 'string' ? value : undefined, m.models);
  }
  return out;
}

// manifest.answers -> { plan?, commit?, push_mode?, push? }, each { answer, at }, with only well-formed records. The push
// mode's answer is "auto" or "ask".
function answersView(a) {
  const out = {};
  if (!a || typeof a !== 'object') return out;
  for (const k of ['plan', 'commit', 'push_mode', 'push']) {
    const r = a[k];
    if (r && typeof r === 'object' && typeof r.answer === 'string')
      out[k] = { answer: r.answer, at: r.at ?? null };
  }
  return out;
}

// manifest.followup -> { pr: { number, url } | null, lastChecked } for the task panel (the watcher's counts come from GET
// /api/chats/:id/pr), or null before `stage.mjs pr-feedback` found the PR.
function followupView(f) {
  if (!f || typeof f !== 'object') return null;
  const pr =
    f.pr &&
    typeof f.pr === 'object' &&
    Number.isInteger(f.pr.number) &&
    typeof f.pr.url === 'string'
      ? { number: f.pr.number, url: f.pr.url }
      : null;
  return { pr, lastChecked: typeof f.lastChecked === 'string' ? f.lastChecked : null };
}

// Finishes an open task the way `stage.mjs finish` does, with the repo's own vendored `finishTask` (one implementation),
// records the PR in `followup`, and releases the sessions bound to it (they keep it as `last_task`, like `finish`).
// Used when the PR merged or the developer chose Finish task. false when the repo's templates are too old to export
// finishTask, or the task isn't an open task of this repo's store.
export function finishTaskFromUi(app, dir, { pr } = {}) {
  const lib = app.repo.lib;
  if (!lib || typeof lib.finishTask !== 'function') return false;
  const root = app.repo.root;
  const inStore = resolveInsideStore(root, path.resolve(dir));
  if (!inStore || inStore.missing) return false;
  const m = readManifest(inStore.real);
  if (!isStepManifest(m) || m.complete || m.abandoned) return false;
  const at = new Date().toISOString();
  lib.finishTask(m, at);
  // The step log (3.1 templates; older ones have no helper): a finish with no session, done by the UI server.
  if (typeof lib.logStepEvent === 'function')
    lib.logStepEvent(m, {
      step: m.steps.length ? m.steps[m.steps.length - 1].id : 'followup',
      event: 'finish',
      at,
      session: null,
      cwd: root,
      via: 'ui',
    });
  if (pr)
    m.followup = {
      ...(m.followup && typeof m.followup === 'object' ? m.followup : {}),
      pr,
      lastChecked: at,
    };
  m.task.updated = at;
  (typeof lib.writeJson === 'function' ? lib.writeJson : packagedWriteJson)(
    path.join(inStore.real, 'manifest.json'),
    m,
  );
  try {
    for (const f of readdirSync(stateDir(root))) {
      if (!f.endsWith('.json')) continue;
      const file = path.join(stateDir(root), f);
      const st = JSON.parse(readFileSync(file, 'utf8'));
      if (st && typeof st.task_dir === 'string' && path.resolve(st.task_dir) === path.resolve(dir))
        (typeof lib.writeJson === 'function' ? lib.writeJson : packagedWriteJson)(file, {
          session_id: st.session_id,
          last_task: st.task_dir,
        });
    }
  } catch {
    // No session state to release.
  }
  log('task-finished', { dir, via: 'ui' });
  return true;
}

// ---------- the approval of QA's test commands (the card, Auto mode) ----------

// The task folder `dir` as the real path inside this project's store tasks/ folder, or null (outside it, or gone). The one place a
// path that did not come from the store itself is turned into a task folder.
export function storeTaskDir(root, dir) {
  if (typeof dir !== 'string' || !dir) return null;
  const r = resolveInsideStore(root, path.resolve(dir));
  return r && !r.missing ? r.real : null;
}

// What the approval needs from the repo's own lib.mjs (the runner of that repo checks the approval with it). Without them there is
// no card. `session` is the Auto mode record's chat check, which only a lib that has QA_COMMANDS_FILE (4.2.0) makes.
export function commandsLib(app) {
  const lib = app.repo && app.repo.lib;
  const ok =
    lib &&
    typeof lib.commandsApproval === 'function' &&
    typeof lib.commandLinesOf === 'function' &&
    typeof lib.commandsHashOf === 'function' &&
    typeof lib.validateTestCases === 'function';
  return ok ? { lib, sessionAware: typeof lib.QA_COMMANDS_FILE === 'string' } : null;
}

// The test commands of the task folder `dir` (checked to be inside the store): { ok: true, dir, title, manifest, cases, lines, hash }
// or { ok: false, message }. The cases are read from test-cases.json here, never from the caller.
export function taskCommands(app, dir) {
  const c = commandsLib(app);
  if (!c) return { ok: false, message: 'This project has no test commands to approve from here.' };
  const real = storeTaskDir(app.repo.root, dir);
  if (!real) return { ok: false, message: 'This chat has no task to run test commands for.' };
  const manifest = readRawManifest(real);
  if (!manifest || !isStepManifest(manifest))
    return { ok: false, message: "This chat's task has no manifest that Shipline can read." };
  let raw;
  try {
    raw = JSON.parse(readFileSync(path.join(real, TEST_CASES_FILE), 'utf8'));
  } catch (e) {
    return {
      ok: false,
      message:
        e && e.code === 'ENOENT'
          ? `There is no ${TEST_CASES_FILE} in the task folder yet.`
          : `${TEST_CASES_FILE} is not valid JSON.`,
    };
  }
  const r = c.lib.validateTestCases(raw, { taskDir: real });
  if (!r.ok) return { ok: false, message: `${TEST_CASES_FILE} is invalid: ${r.error}` };
  const lines = c.lib.commandLinesOf(r.data.cases);
  if (!lines.length)
    return { ok: false, message: 'No test case has a command step: there is nothing to approve.' };
  const title = manifest.task && typeof manifest.task.title === 'string' ? manifest.task.title : '';
  return {
    ok: true,
    dir: real,
    title,
    manifest,
    cases: r.data.cases,
    lines,
    hash: c.lib.commandsHashOf(lines),
  };
}

function readRawManifest(real) {
  try {
    return JSON.parse(readFileSync(path.join(real, 'manifest.json'), 'utf8'));
  } catch {
    return null;
  }
}

// Changes the manifest of the task folder `real` as it is on disk now: `change(manifest)` returns true to save. The read, the
// change and the atomic write happen together. Returns true when it saved. Throws when the file can't be written.
export function updateManifest(app, real, change) {
  const m = readRawManifest(real);
  if (!m || !isStepManifest(m)) return false;
  if (!change(m)) return false;
  const lib = app.repo.lib;
  m.task = { ...(m.task || {}), updated: new Date().toISOString() };
  (lib && typeof lib.writeJson === 'function' ? lib.writeJson : packagedWriteJson)(
    path.join(real, 'manifest.json'),
    m,
  );
  return true;
}

const YES = 'Yes, run them';
const NOT_YET = 'Not yet';

// Records the approval of exactly `lines` (hash `hash`) in the task folder `real`: answers.qa_commands, and for the user's own
// approval (`via: 'app'`) the list as manifest.qa_commands_last, which only marks what is new next time. A list Auto mode let
// through isn't kept there: the user didn't see it.
export function recordCommandsApproval(app, real, { lines, hash, via, session }) {
  const at = new Date().toISOString();
  return updateManifest(app, real, (m) => {
    m.answers = {
      ...(m.answers && typeof m.answers === 'object' ? m.answers : {}),
      qa_commands: { answer: YES, at, commandsHash: hash, via, session },
    };
    if (via === 'app') m.qa_commands_last = { commands: lines, commandsHash: hash, at };
    return true;
  });
}

// Replaces an approval of the test commands with "Not yet" (only when there is a "Yes" to replace), so the runner refuses the
// commands. `only(record)` limits it to some records. Returns true when it did.
export function revokeCommandsApproval(app, real, only = () => true) {
  return updateManifest(app, real, (m) => {
    const a = m.answers && m.answers.qa_commands;
    if (!a || typeof a !== 'object' || a.answer !== YES || !only(a)) return false;
    m.answers = { ...m.answers, qa_commands: { answer: NOT_YET, at: new Date().toISOString() } };
    return true;
  });
}

// The commands that are not in the list the user last approved, for the card's "New" marks: { command, isNew }, new ones first.
export function markNewCommands(lines, manifest) {
  const last = manifest && manifest.qa_commands_last;
  const before = new Set(
    last && Array.isArray(last.commands) ? last.commands.filter((x) => typeof x === 'string') : [],
  );
  const hasPrevious = before.size > 0;
  const marked = lines.map((command) => ({ command, isNew: hasPrevious && !before.has(command) }));
  return {
    commands: [...marked.filter((x) => x.isNew), ...marked.filter((x) => !x.isNew)],
    hasPrevious,
  };
}

// The tasks a chat has worked on, in order: its task_dirs resolved to the GET /api/tasks Task shape, finished tasks
// included. A folder that is gone, unreadable or outside the store is left out.
export function chatTasks(app, taskDirs) {
  const view = makeTaskView(app);
  const out = [];
  for (const dir of taskDirs || []) {
    const t = readTask(app.repo.root, dir);
    if (t) out.push(view(t));
  }
  return out;
}

// ---------- file access (ported from the v1 hub (removed)) ----------

export class AssetError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// Resolves a requested path (absolute or relative) to a real file inside the repo, or throws. Symlinks are
// resolved first, so a link pointing outside the repo is rejected too.
export function resolveInsideWorktree(worktree, requested) {
  const root = realpathSync(worktree);
  let real;
  try {
    real = realpathSync(path.resolve(root, requested));
  } catch {
    throw new AssetError(404, 'File not found');
  }
  const rel = path.relative(root, real);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new AssetError(403, 'Files can only be read from inside the repo');
  }
  return real;
}

const notFound = () => new HttpError(404, 'not-found', 'File not found');
const badPath = () =>
  new HttpError(400, 'bad-path', 'That path is not inside this repo or its task store');

const outside = (rel) => rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel);

// A file inside this repo's store tasks/ folder (realpath-checked), or null when the absolute path is
// somewhere else.
function resolveInsideStore(root, abs) {
  let base;
  let real;
  try {
    base = realpathSync(tasksDir(root));
  } catch {
    return null;
  }
  try {
    real = realpathSync(abs);
  } catch {
    // Not on disk: it can only be a store path if it lexically starts there.
    return outside(path.relative(base, path.resolve(abs))) ? null : { missing: true };
  }
  return outside(path.relative(base, real)) ? null : { real };
}

// An unchanged file the review panel may show: inside the repo, a regular file under UNCHANGED_LIMIT, not under .git/ or
// .shipline/, and not a credential or env file (.env*, .envrc, keys and certificates, .netrc, .npmrc, .pypirc,
// .pgpass, .git-credentials, credentials.json). Same name rules as the read_credentials rail, but stricter: every
// .env.<name> is refused, and samples (.env.example) are allowed.
const UNCHANGED_LIMIT = 2 * 1024 * 1024;
const SAMPLE_SUFFIX = /\.(example|sample|template|dist)$/;
const SECRET_NAMES = new Set([
  '.envrc',
  '.netrc',
  '.git-credentials',
  '.pgpass',
  '.npmrc',
  '.pypirc',
  'credentials.json',
]);
export function isSecretFile(rel) {
  const lower = rel.replace(/\\/g, '/').toLowerCase();
  const name = path.posix.basename(lower);
  if (
    lower
      .split('/')
      .some((part) => part === '.git' || part === '.shipline' || part === '.ssh' || part === '.aws')
  )
    return true;
  if (SAMPLE_SUFFIX.test(name)) return false;
  return (
    /^\.env(\..+)?$/.test(name) ||
    (/\.(pem|key)$/.test(name) && !/\.pub$/.test(name)) ||
    (/^id_(rsa|ed25519|ecdsa|dsa)/.test(name) && !/\.pub$/.test(name)) ||
    /\.(p12|pfx)$/.test(name) ||
    SECRET_NAMES.has(name) ||
    lower.endsWith('.docker/config.json')
  );
}

// Reads are limited to: files in a task folder in the store (absolute paths), files in an open task folder,
// files listed in the current `git status`, and other files inside the repo that pass isSecretFile and the size cap
// (read-only, for the review panel). Anything else is 404, or 400 for an absolute path that is outside both the repo
// and the store.
async function resolveRequested(app, requested) {
  if (!requested || requested.includes('\0')) throw notFound();
  const { root } = app.repo;

  if (path.isAbsolute(requested)) {
    const abs = path.resolve(requested);
    const inStore = resolveInsideStore(root, abs);
    if (inStore) {
      if (inStore.missing) throw notFound();
      return { rel: abs, change: undefined, real: inStore.real };
    }
    let realRoot;
    try {
      realRoot = realpathSync(root);
    } catch {
      throw badPath();
    }
    const lexical = path.relative(root, abs);
    const realRel = path.relative(realRoot, abs);
    if (outside(lexical) && outside(realRel)) throw badPath();
    requested = outside(lexical) ? realRel : lexical;
  }

  const rel = path.posix.normalize(requested.replace(/\\/g, '/'));
  if (path.posix.isAbsolute(rel) || rel === '..' || rel.startsWith('../') || rel === '.')
    throw notFound();

  const changes = await gitChanges(root);
  const change = changes.find((c) => c.path === rel);
  if (!change) {
    // An unchanged file: read-only, for the review panel, when it isn't a secret and isn't too large.
    if (isSecretFile(rel) || !existsSync(path.join(root, rel))) throw notFound();
    let real;
    try {
      real = resolveInsideWorktree(root, rel);
    } catch (e) {
      if (e instanceof AssetError) throw notFound();
      throw e;
    }
    // The realpath may differ (a symlink): check the target too.
    if (isSecretFile(path.relative(realpathSync(root), real))) throw notFound();
    const st = statSync(real);
    if (!st.isFile()) throw notFound();
    if (st.size > UNCHANGED_LIMIT)
      throw new HttpError(
        413,
        'too-large',
        'This file is larger than 2 MB, so it is not shown here',
      );
    return { rel, change: undefined, real };
  }

  let real = null;
  if (existsSync(path.join(root, rel))) {
    try {
      real = resolveInsideWorktree(root, rel);
    } catch (e) {
      if (e instanceof AssetError) throw notFound();
      throw e;
    }
  } else {
    // Deleted path: no realpath, so check containment lexically.
    const lex = path.relative(root, path.resolve(root, rel));
    if (lex.startsWith('..') || path.isAbsolute(lex)) throw notFound();
  }
  return { rel, change, real };
}

// ---------- the Files tab's tree ----------

const TREE_TTL_MS = 5000;
const TREE_LIMIT = 2000; // entries of one folder sent at once; the rest is only counted
const treeCache = new Map(); // root -> { at, files }

// Every path git tracks plus the untracked ones that aren't ignored, relative to `root`; cached for a few seconds.
async function listTreeFiles(root) {
  const hit = treeCache.get(root);
  if (hit && Date.now() - hit.at < TREE_TTL_MS) return hit.files;
  let stdout;
  try {
    ({ stdout } = await gitRun(root, ['ls-files', '-co', '--exclude-standard', '-z']));
  } catch {
    throw new HttpError(409, 'not-git', 'This folder is not a git checkout');
  }
  const files = stdout.split('\0').filter(Boolean);
  if (treeCache.size >= 20) treeCache.delete(treeCache.keys().next().value);
  treeCache.set(root, { at: Date.now(), files });
  return files;
}

const TREE_MARKS = { added: 'A', modified: 'M', deleted: 'D', renamed: 'R' };

// The direct children of `dir` ('' is the root): { entries: [{ name, kind, change? }], more? }, folders first, then
// alphabetical. Secret files are left out; `change` is the Changes view's marker.
export async function treeListing(root, dir) {
  if (dir.includes('\0')) throw badPath();
  const rel = dir.replace(/\\/g, '/');
  const norm = rel === '' ? '' : path.posix.normalize(rel).replace(/\/+$/, '');
  if (norm === '..' || norm.startsWith('../') || path.posix.isAbsolute(norm) || norm === '.')
    throw notFound();
  if (norm !== '') {
    try {
      resolveInsideWorktree(root, norm);
    } catch (e) {
      if (e instanceof AssetError) throw notFound();
      throw e;
    }
  }
  const files = await listTreeFiles(root);
  const prefix = norm === '' ? '' : `${norm}/`;
  const dirs = new Set();
  const leaves = new Set();
  for (const f of files) {
    if (!f.startsWith(prefix) || isSecretFile(f)) continue;
    const rest = f.slice(prefix.length);
    const slash = rest.indexOf('/');
    if (slash >= 0) dirs.add(rest.slice(0, slash));
    else leaves.add(rest);
  }
  const changes = new Map((await gitChanges(root)).map((c) => [c.path, c]));
  const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const entries = [
    ...[...dirs].sort(byName).map((name) => ({ name, kind: 'dir' })),
    ...[...leaves].sort(byName).map((name) => {
      const c = changes.get(prefix + name);
      const mark = c ? (c.index === '?' ? '?' : TREE_MARKS[changeStatus(c)]) : undefined;
      return { name, kind: 'file', ...(mark ? { change: mark } : {}) };
    }),
  ];
  return entries.length > TREE_LIMIT
    ? { entries: entries.slice(0, TREE_LIMIT), more: entries.length - TREE_LIMIT }
    : { entries };
}

// ?raw=1: the file's bytes, for what the browser renders itself (the review panel's wireframes iframe and images).
// Only HTML and image files, always with a sandboxing Content-Security-Policy: a wireframe may run scripts but has
// no origin of its own, so it can't reach the UI's API or cookies.
const RAW_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};

function sendRaw(res, real) {
  const type = RAW_TYPES[path.extname(real).toLowerCase()];
  if (!type) throw new HttpError(400, 'not-renderable', 'Only HTML and image files can be shown');
  const size = statSync(real).size;
  if (size > RAW_LIMIT) throw new HttpError(413, 'too-large', 'File is larger than 20 MB');
  const body = readFileSync(real);
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': type.startsWith('text/html') ? 'sandbox allow-scripts' : 'sandbox',
  });
  res.end(body);
}

// GET /api/file?mode=diff&against=base: one file's diff from the branch's merge-base. The server works out the base; the
// path must be in the branch list, else 404.
async function baseDiff(app, requested) {
  const { root } = app.repo;
  if (!requested || requested.includes('\0')) throw notFound();
  const rel = path.posix.normalize(requested.replace(/\\/g, '/'));
  if (path.posix.isAbsolute(rel) || rel === '..' || rel.startsWith('../') || rel === '.')
    throw notFound();
  const branchChanges = await branchChangesOf(app, await collectChanges(root));
  const change = branchChanges && branchChanges.changes.find((c) => c.path === rel);
  if (!change) throw notFound();
  const mb = await branchBase(app);
  if (!mb) throw notFound();
  let real = null;
  let untracked = false;
  if (existsSync(path.join(root, rel))) {
    try {
      real = resolveInsideWorktree(root, rel);
    } catch (e) {
      if (e instanceof AssetError) throw notFound();
      throw e;
    }
    untracked =
      change.status === 'added' && !(await gitOk(root, ['ls-files', '--error-unmatch', '--', rel]));
  }
  return {
    path: rel,
    ...(await fileDiff(
      root,
      { path: change.path, ...(change.oldPath ? { oldPath: change.oldPath } : {}), untracked },
      real,
      mb.commit,
    )),
  };
}

export function routes(app) {
  return [
    { method: 'GET', path: '/api/tasks', handler: () => collectTasks(app) },
    {
      // One folder of the checkout for the Files tab: ?dir=<repo-relative folder, empty for the root>.
      method: 'GET',
      path: '/api/files/tree',
      handler: ({ url }) => treeListing(app.repo.root, url.searchParams.get('dir') ?? ''),
    },
    {
      method: 'GET',
      path: '/api/file',
      async handler({ url, res }) {
        const mode = url.searchParams.get('mode') === 'diff' ? 'diff' : 'content';
        if (mode === 'diff' && url.searchParams.get('against') === 'base')
          return baseDiff(app, url.searchParams.get('path'));
        const { rel, change, real } = await resolveRequested(app, url.searchParams.get('path'));
        if (mode === 'diff') {
          if (!change) throw notFound(); // task files that aren't changed have no diff
          return { path: rel, ...(await fileDiff(app.repo.root, change, real)) };
        }
        if (!real || !statSync(real).isFile()) throw notFound();
        if (url.searchParams.get('raw') === '1') return sendRaw(res, real);
        if (statSync(real).size > FILE_LIMIT)
          throw new HttpError(413, 'too-large', 'File is larger than 1 MB');
        const buf = readFileSync(real);
        if (looksBinary(buf)) return { path: rel, binary: true };
        return { path: rel, content: buf.toString('utf8') };
      },
    },
  ];
}
