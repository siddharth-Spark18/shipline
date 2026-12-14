// The PR watcher: every 2 minutes while the UI runs, each open task of this repo that is at the `followup` step and whose
// branch has a PR is read with `gh` and compared with the task's `followup.seen`. It is read-only: it never marks anything
// seen (only `stage.mjs pr-feedback` does) and runs only `gh pr view`, `gh api graphql` queries. New feedback shows as a
// notice in the task's chat, in the sidebar's waiting dot and in a desktop notification (the browser, from the SSE `pr`
// event). A merged PR finishes the task; a closed one asks. Nothing starts on its own. Node 20+, no dependencies.
import { execFile } from 'node:child_process';
import {
  GH_SIGNED_OUT,
  PR_THREADS_QUERY,
  PR_VIEW_FIELDS,
  countNewFeedback,
  describeNewFeedback,
  newPrFeedback,
  normalizePrFeedback,
} from '../../templates/shipline/bin/lib.mjs';
import { startSpec } from './claude.mjs';
import { log } from './log.mjs';
import { ghBin } from './pr.mjs';
import { listChats } from './sessions.mjs';
import { finishTaskFromUi, readOpenTasks, readTask } from './tasks.mjs';

export const PR_WATCH_MS = 2 * 60 * 1000;
export const PR_WATCH_TIMEOUT_MS = 10_000;
export const PR_BACKOFF_MS = 10 * 60 * 1000;
export const PR_FAILURES_BEFORE_BACKOFF = 3;
const FIRST_POLL_MS = 5000;

// SHIPLINE_PR_WATCH_MS (tests only): the poll interval in milliseconds; 0 turns the watcher off.
function intervalFromEnv() {
  const raw = process.env.SHIPLINE_PR_WATCH_MS;
  if (raw === undefined || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

// One gh read in `root`. -> { ok, stdout, stderr, missing, signedOut }
function runGh(root, args, timeoutMs) {
  const spec = startSpec(ghBin(), args);
  return new Promise((resolve) => {
    execFile(
      spec.command,
      spec.args,
      { ...spec.options, cwd: root, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 },
      (err, stdout, stderr) =>
        resolve({
          ok: !err,
          stdout: String(stdout || ''),
          stderr: String(stderr || ''),
          missing: Boolean(err && err.code === 'ENOENT'),
          signedOut: Boolean(err && err.code !== 'ENOENT' && GH_SIGNED_OUT.test(String(stderr))),
        }),
    );
  });
}

const PAUSED_TEXT = {
  'gh-missing': 'PR checks paused: gh is not installed',
  'gh-signed-out': 'PR checks paused: gh not signed in',
};

// app: the repo's context. opts (tests): intervalMs, timeoutMs, backoffMs, firstPollMs, now.
// Returns { start, stop, poll, recompute, view, viewFor, waiting, close, forget }.
export function createPrWatch(app, opts = {}) {
  const intervalMs = opts.intervalMs ?? intervalFromEnv() ?? PR_WATCH_MS;
  const timeoutMs = opts.timeoutMs ?? PR_WATCH_TIMEOUT_MS;
  const backoffMs = opts.backoffMs ?? PR_BACKOFF_MS;
  const now = opts.now || Date.now;
  const root = app.repo.root;
  // task dir -> { fb, lastChecked, finished, kept }: the last read of each watched task. A finished
  // task stays here (its notice must outlive the task being open) until the server stops.
  const states = new Map();
  const lastView = new Map(); // task dir -> JSON of the last view sent
  let paused = null; // 'gh-missing' | 'gh-signed-out' | null
  let failures = 0;
  let retryAt = 0;
  let timer = null;
  let first = null;
  let running = null;
  let stopped = false;

  // The chats of this context that worked on a task, newest first.
  const chatsOf = (dir) =>
    listChats(root)
      .filter(
        (c) => c.task_dir === dir || (Array.isArray(c.task_dirs) && c.task_dirs.includes(dir)),
      )
      .filter((c) => (c.worktree_id ? c.worktree_id === app.id : !app.worktreeOf))
      .sort((a, b) => String(b.last_active).localeCompare(String(a.last_active)));

  // Is this task this context's to watch? One that no chat has worked on (a terminal session) belongs to the main checkout.
  function mine(dir) {
    if (chatsOf(dir).length > 0) return true;
    return (
      !app.worktreeOf &&
      !listChats(root).some((c) => c.task_dir === dir || (c.task_dirs || []).includes(dir))
    );
  }

  // The task's view for the browser, or null (not watched, nothing known, or a closed PR the developer chose to keep).
  function viewFor(dir) {
    const st = states.get(dir);
    if (!st) return null;
    const m = readTask(root, dir);
    const seen = m && m.manifest && m.manifest.followup ? m.manifest.followup.seen : null;
    const fb = st.fb;
    const fresh = newPrFeedback(fb, seen);
    const counts = countNewFeedback(fresh);
    const canFinish = typeof app.repo.lib.finishTask === 'function';
    return {
      number: fb.number,
      url: fb.url,
      state: fb.state.toLowerCase(),
      base: fb.base,
      unresolved: fb.threads.length,
      failing: fb.failing.length,
      pending: fb.pending.length,
      conflicting: fb.conflicting,
      newCount: fb.state === 'OPEN' ? counts.total : 0,
      newComments: counts.comments,
      newChecks: counts.checks,
      newConflict: counts.conflict,
      summary: fb.state === 'OPEN' ? describeNewFeedback(counts, fb.base) : '',
      lastChecked: st.lastChecked,
      finished: st.finished,
      kept: st.kept,
      canFinish,
      paused: paused ? PAUSED_TEXT[paused] : null,
    };
  }

  // What the chat route answers: the task's view, or just the pause notice while gh can't be read.
  function view(dir) {
    const v = viewFor(dir);
    if (v) return v;
    return paused ? { paused: PAUSED_TEXT[paused] } : null;
  }

  function emit(dir) {
    const chat = chatsOf(dir)[0];
    if (!chat) return false; // no chat to tell (yet): sent once one lists the task
    const v = view(dir);
    // The time of the last check alone is no change worth sending (the panel refetches now and then).
    const key = JSON.stringify(v && { ...v, lastChecked: undefined });
    if (lastView.get(dir) === key) return false;
    lastView.set(dir, key);
    app.hub.send('pr', v ? { chatId: chat.id, ...v } : { chatId: chat.id, gone: true });
    return true;
  }

  // Chats waiting on the developer because of the PR: new feedback, or a closed PR nobody decided about. For the sidebar dot.
  function waiting() {
    const items = [];
    for (const dir of states.keys()) {
      const v = viewFor(dir);
      if (!v || v.finished || v.kept) continue;
      if (v.state === 'open' ? v.newCount > 0 : v.state === 'closed') {
        const chat = chatsOf(dir)[0];
        if (chat) items.push({ chatId: chat.id, reason: 'pr' });
      }
    }
    return items;
  }

  // Counts again from the tasks' own `seen` (no gh): after `pr-feedback` ran, the numbers drop to 0 at once.
  function recompute() {
    let changed = false;
    for (const dir of states.keys()) if (emit(dir)) changed = true;
    if (changed && app.changed) app.changed();
  }

  async function checkTask(task) {
    const fu =
      task.manifest.followup && typeof task.manifest.followup === 'object'
        ? task.manifest.followup
        : {};
    const target = fu.pr && Number.isInteger(fu.pr.number) ? String(fu.pr.number) : task.branch;
    const r = await runGh(root, ['pr', 'view', target, '--json', PR_VIEW_FIELDS], timeoutMs);
    if (r.missing || r.signedOut) {
      paused = r.missing ? 'gh-missing' : 'gh-signed-out';
      return 'paused';
    }
    if (!r.ok) {
      if (/no pull requests? found/i.test(r.stderr)) {
        states.delete(task.dir); // no PR for the branch (yet): skipped
        return 'none';
      }
      return 'failed';
    }
    let number;
    try {
      number = JSON.parse(r.stdout).number;
    } catch {
      return 'failed';
    }
    const g = await runGh(
      root,
      [
        'api',
        'graphql',
        '-F',
        'owner={owner}',
        '-F',
        'name={repo}',
        '-F',
        `number=${number}`,
        '-f',
        `query=${PR_THREADS_QUERY}`,
      ],
      timeoutMs,
    );
    if (g.signedOut) {
      paused = 'gh-signed-out';
      return 'paused';
    }
    let fb;
    try {
      fb = normalizePrFeedback(r.stdout, g.ok ? g.stdout : null);
    } catch {
      return 'failed';
    }
    paused = null;
    const prev = states.get(task.dir);
    const st = { fb, lastChecked: new Date(now()).toISOString(), finished: false, kept: false };
    // A closed PR the developer chose to keep open stays quiet while it is the same PR and still closed.
    if (prev && prev.kept && fb.state === 'CLOSED') st.kept = true;
    if (prev && prev.finished) st.finished = true;
    states.set(task.dir, st);
    if (fb.state === 'MERGED' && !st.finished) await finishOnMerge(task, st);
    return 'ok';
  }

  // A merged PR finishes the task (the repo's own finishTask) and stops the watching: the task is no longer open.
  async function finishOnMerge(task, st) {
    if (typeof app.repo.lib.finishTask !== 'function') return;
    try {
      if (finishTaskFromUi(app, task.dir, { pr: { number: st.fb.number, url: st.fb.url } })) {
        st.finished = true;
        log('pr-merged-finished', { task: task.slug, pr: st.fb.number });
      }
    } catch (e) {
      log('pr-finish-failed', { task: task.slug, message: e && e.message });
    }
  }

  // One round over the tasks. Resolves when it is done; a round already running is shared.
  function poll() {
    if (running) return running;
    if (stopped || now() < retryAt) return Promise.resolve();
    running = (async () => {
      let tasks = [];
      try {
        tasks = readOpenTasks(root).filter((t) => t.next === 'followup' && t.branch && mine(t.dir));
      } catch {
        tasks = [];
      }
      const open = new Set(tasks.map((t) => t.dir));
      // A task that left `followup` (or was finished or abandoned elsewhere) is no longer watched, but a finished one keeps its notice.
      for (const dir of [...states.keys()])
        if (!open.has(dir) && !states.get(dir).finished) states.delete(dir);
      let failed = 0;
      let ok = 0;
      for (const t of tasks) {
        if (stopped) return;
        const outcome = await checkTask(t);
        if (outcome === 'failed') failed++;
        else if (outcome === 'ok') ok++;
        else if (outcome === 'paused') break; // gh can't be read at all: the others would fail the same way
      }
      if (failed > 0 && ok === 0) {
        failures++;
        if (failures >= PR_FAILURES_BEFORE_BACKOFF) {
          retryAt = now() + backoffMs;
          failures = 0;
          log('pr-watch-backoff', { minutes: Math.round(backoffMs / 60_000) });
        }
      } else if (ok > 0) failures = 0;
      for (const dir of [...states.keys(), ...lastView.keys()]) emit(dir);
      if (app.changed) app.changed();
    })()
      .catch((e) => log('pr-watch-error', { message: e && e.message }))
      .finally(() => {
        running = null;
      });
    return running;
  }

  function start() {
    if (timer || stopped || intervalMs <= 0) return;
    timer = setInterval(() => void poll(), intervalMs);
    timer.unref();
    first = setTimeout(() => void poll(), opts.firstPollMs ?? Math.min(FIRST_POLL_MS, intervalMs));
    first.unref();
  }

  function stop() {
    stopped = true;
    clearInterval(timer);
    clearTimeout(first);
    timer = null;
    first = null;
  }

  // POST .../pr/close: a closed (or merged, when the merge could not finish it) PR: finish the task, or keep it open.
  function close(dir, finish) {
    const st = states.get(dir);
    if (!st || st.fb.state === 'OPEN') return null;
    if (finish) {
      if (typeof app.repo.lib.finishTask !== 'function') return null;
      if (
        !st.finished &&
        finishTaskFromUi(app, dir, { pr: { number: st.fb.number, url: st.fb.url } })
      )
        st.finished = true;
    } else st.kept = true;
    recompute();
    return view(dir);
  }

  return {
    start,
    stop,
    poll,
    recompute,
    view,
    viewFor,
    waiting,
    close,
    // Forget a task's state (tests).
    forget: (dir) => states.delete(dir),
  };
}
