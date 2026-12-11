// Live review, Auto mode: with Auto on, Shipline asks the review for a short verdict at checkpoints (a task's step ended, a
// task finished or was abandoned, a chat turn ended with an error) and keeps the result in that review's record
// (`auto`). Checkpoints that arrive while the review is busy are queued and merged into one question. A daily cap on the
// API-equivalent cost stops Auto runs for the rest of the (local) day. On demand questions are never blocked or counted.
// Settings and spend live in $SHIPLINE_HOME/live-review/ (settings.json, auto-spend.json). Server-wide, created next to
// createLiveReview in projects.mjs. Node 20+, no dependencies.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { tasksDir } from '../store.mjs';
import { HttpError } from './http.mjs';
import { log } from './log.mjs';
import { keyOf, liveReviewDir, readRecord, writeAtomic, writeRecord } from './live-review.mjs';
import { getChat } from './sessions.mjs';
import { readTask } from './tasks.mjs';

export const MODES = ['on-demand', 'auto'];
export const DEFAULT_SETTINGS = { mode: 'on-demand', dailyCapUsd: 2 };
export const CAP_MIN = 0.1;
export const CAP_MAX = 100;
export const SUMMARY_MAX = 200;
export const DEDUPE_MS = 5000; // one chat's error counted by both chat.mjs hooks is one checkpoint
export const NO_VERDICT = 'No clear verdict';
export const TIMED_OUT = 'The review timed out';

const settingsFile = () => path.join(liveReviewDir(), 'settings.json');
const spendFile = () => path.join(liveReviewDir(), 'auto-spend.json');
const RESERVED = new Set(['settings.json', 'auto-spend.json']);

const validCap = (v) => typeof v === 'number' && Number.isFinite(v) && v >= CAP_MIN && v <= CAP_MAX;

// The local date as YYYY-MM-DD: the spend count resets at local midnight.
export function localDate(d = new Date()) {
  const two = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

// The first non-empty line of a review's final text -> { verdict: 'ok' | 'problem', summary: string | null }.
export function parseVerdict(text) {
  const line = String(text ?? '')
    .split(/\r?\n/)
    .find((l) => l.trim());
  if (line && /^\s*\**verdict:\s*ok\b/i.test(line)) return { verdict: 'ok', summary: null };
  const m = line ? /^\s*\**verdict:\s*problem\s*:\s*(.*)$/i.exec(line) : null;
  const summary = m ? m[1].replace(/[\s*]+$/, '').trim() : '';
  return { verdict: 'problem', summary: summary ? summary.slice(0, SUMMARY_MAX) : NO_VERDICT };
}

const CHECKPOINT_LINES = {
  step: (c) => `The ${c.step} step just ended.`,
  finished: () => 'The task just finished.',
  abandoned: () => 'The task was abandoned.',
  'chat-error': (c) => `A chat turn ended with an error (chat ${c.chatId.slice(0, 8)}).`,
};

// The merged checkpoints of one review -> the question text.
export function autoQuestion(checkpoints) {
  return [
    '[Auto review]',
    ...checkpoints.map((c) => `- ${CHECKPOINT_LINES[c.kind](c)}`),
    'Check what happened since the last review: errors, retries, loops, wasted tokens, anything that went wrong or looks risky.',
    'Start your reply with exactly one line: "Verdict: OK" or "Verdict: Problem: <one short line>". Then at most 8 short bullet points.',
  ].join('\n');
}

// liveReview: createLiveReview(app). hub: where `live-review-auto` is sent (app.hub). now: the clock (tests).
// -> { onTasks, onChatError, onRunEnd, settings: { get, put }, clearQueues }.
export function createAutoReview({ liveReview, hub, now = () => new Date() }) {
  const queues = new Map(); // key -> { target, items: [checkpoint] }
  const starting = new Set(); // keys whose Auto question is being started (the run is not in liveReview.busy yet)
  const seenTasks = new Map(); // repoId (the main project) -> Map(slug -> { steps: Map(stepId -> status), abandoned })
  const recentChatErrors = new Map(); // chatId -> time of the last counted error

  // ---------- settings and spend ----------

  function readSettings() {
    try {
      const j = JSON.parse(readFileSync(settingsFile(), 'utf8'));
      if (j && typeof j === 'object' && MODES.includes(j.mode) && validCap(j.dailyCapUsd))
        return { mode: j.mode, dailyCapUsd: j.dailyCapUsd };
    } catch {
      // Missing or unreadable: the defaults.
    }
    return { ...DEFAULT_SETTINGS };
  }

  function spentToday() {
    try {
      const j = JSON.parse(readFileSync(spendFile(), 'utf8'));
      if (j && j.date === localDate(now()) && typeof j.usd === 'number' && Number.isFinite(j.usd))
        return j.usd;
    } catch {
      // No spend yet.
    }
    return 0;
  }

  function addSpend(usd) {
    if (!(usd > 0)) return;
    writeAtomic(
      spendFile(),
      JSON.stringify({ date: localDate(now()), usd: spentToday() + usd }, null, 2) + '\n',
    );
  }

  const capReached = (s = readSettings()) => spentToday() >= s.dailyCapUsd;

  // Review records whose last Auto verdict is a problem nobody has opened yet.
  function unseenProblems() {
    let n = 0;
    let names = [];
    try {
      names = readdirSync(liveReviewDir());
    } catch {
      return 0;
    }
    for (const name of names) {
      if (!name.endsWith('.json') || RESERVED.has(name)) continue;
      const rec = readRecord(name.slice(0, -'.json'.length));
      if (rec && rec.auto && rec.auto.verdict === 'problem' && rec.auto.unseen) n++;
    }
    return n;
  }

  function body() {
    const s = readSettings();
    const spent = spentToday();
    return {
      mode: s.mode,
      dailyCapUsd: s.dailyCapUsd,
      spentTodayUsd: spent,
      paused: s.mode === 'auto' && spent >= s.dailyCapUsd,
      unseenProblems: unseenProblems(),
    };
  }

  function broadcast() {
    try {
      hub.send('live-review-auto', body());
    } catch {
      // No browser connected.
    }
  }

  // PUT /api/live-review/settings
  function putSettings(raw) {
    const b = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const bad = (message) => new HttpError(400, 'bad-request', message);
    if (b.mode !== undefined && !MODES.includes(b.mode))
      throw bad(`mode must be one of ${MODES.join(', ')}`);
    if (b.dailyCapUsd !== undefined && !validCap(b.dailyCapUsd))
      throw bad(`dailyCapUsd must be a number from ${CAP_MIN} to ${CAP_MAX}`);
    const next = { ...readSettings() };
    if (b.mode !== undefined) next.mode = b.mode;
    if (b.dailyCapUsd !== undefined) next.dailyCapUsd = b.dailyCapUsd;
    writeAtomic(settingsFile(), JSON.stringify(next, null, 2) + '\n');
    if (next.mode === 'on-demand') queues.clear(); // a run already going finishes
    const out = body();
    try {
      hub.send('live-review-auto', out);
    } catch {
      // No browser connected.
    }
    return out;
  }

  // ---------- queue and runs ----------

  // Starts the review's queue as one question, unless Auto is off, the cap is reached, or the review is answering (its run's
  // end flushes again).
  function flush(key) {
    const q = queues.get(key);
    if (!q || !q.items.length) return;
    const s = readSettings();
    if (s.mode !== 'auto') {
      queues.delete(key);
      return;
    }
    if (capReached(s)) {
      queues.clear(); // later checkpoints that day are dropped, not queued
      broadcast(); // so `paused` shows
      return;
    }
    if (starting.has(key) || liveReview.busy(key)) return;
    queues.delete(key);
    starting.add(key);
    liveReview
      .askAuto(q.target, autoQuestion(q.items))
      .then((result) => {
        starting.delete(key);
        if (result === 'busy') {
          // Another run got in first: the checkpoints go back in front of any newer ones.
          const newer = queues.get(key);
          queues.set(key, { target: q.target, items: [...q.items, ...(newer ? newer.items : [])] });
        } else if (result === 'dropped') flush(key); // what arrived while it was starting
      })
      .catch((e) => {
        starting.delete(key);
        log('live-review-auto-failed', { key, message: e && e.message });
      });
  }

  function enqueue(target, checkpoint) {
    if (readSettings().mode !== 'auto') return;
    const key = keyOf(target);
    const q = queues.get(key);
    if (q) q.items.push(checkpoint);
    else queues.set(key, { target, items: [checkpoint] });
    flush(key);
  }

  // Called by live-review.mjs after every run of `key` ends (on demand or Auto).
  function onRunEnd(key, info = {}) {
    if (info.auto) {
      addSpend(info.costDelta);
      if (!info.stopped) {
        const rec = readRecord(key);
        if (rec) {
          const v = info.timedOut
            ? { verdict: 'problem', summary: TIMED_OUT }
            : parseVerdict(info.text);
          writeRecord({
            ...rec,
            auto: {
              at: now().toISOString(),
              verdict: v.verdict,
              summary: v.summary,
              unseen: v.verdict === 'problem',
            },
          });
        }
      }
      broadcast();
    }
    flush(key);
  }

  // Start over: the review's queue goes with its record.
  function onReset(key) {
    queues.delete(key);
    broadcast();
  }

  liveReview.hooks.onRunEnd = onRunEnd;
  liveReview.hooks.onReset = onReset;
  liveReview.hooks.onSeen = broadcast;

  // ---------- checkpoints ----------

  // A task's steps as { stepId -> status } and whether it is abandoned.
  const snapshot = (t) => ({
    steps: new Map((Array.isArray(t.steps) ? t.steps : []).map((s) => [s.id, s.status])),
    abandoned: Boolean(t.abandoned),
  });

  // Every `tasks` event of one repo (the open tasks). State is kept per repoId, so a worktree's context and the main project's share it. The first one after the server starts is only the baseline.
  function onTasks(repoId, root, tasks) {
    if (!Array.isArray(tasks)) return;
    const prev = seenTasks.get(repoId);
    const next = new Map();
    for (const t of tasks) if (t && typeof t.slug === 'string') next.set(t.slug, snapshot(t));
    seenTasks.set(repoId, next);
    if (!prev || readSettings().mode !== 'auto') return;

    for (const t of tasks) {
      if (!t || typeof t.slug !== 'string') continue;
      const target = { kind: 'task', repoId, slug: t.slug };
      const before = prev.get(t.slug);
      const after = next.get(t.slug);
      const names = new Map((Array.isArray(t.steps) ? t.steps : []).map((s) => [s.id, s.name]));
      for (const [stepId, status] of after.steps)
        if (status === 'done' && !(before && before.steps.get(stepId) === 'done'))
          enqueue(target, { kind: 'step', step: names.get(stepId) || stepId });
      if (after.abandoned && !(before && before.abandoned)) enqueue(target, { kind: 'abandoned' });
    }
    // A task that left the open list finished or was abandoned.
    for (const slug of prev.keys()) {
      if (next.has(slug)) continue;
      let entry = null;
      try {
        entry = readTask(root, path.join(tasksDir(root), slug));
      } catch {
        // Unreadable: no checkpoint.
      }
      if (!entry || entry.legacy) continue;
      const target = { kind: 'task', repoId, slug };
      if (entry.manifest.abandoned) {
        if (!prev.get(slug).abandoned) enqueue(target, { kind: 'abandoned' });
      } else if (entry.manifest.complete) enqueue(target, { kind: 'finished' });
    }
  }

  // A chat's turn ended with an error: its latest task's review, else its own.
  function onChatError(repoId, root, chat) {
    if (!chat || typeof chat.id !== 'string' || readSettings().mode !== 'auto') return;
    const t = now().getTime();
    const last = recentChatErrors.get(chat.id);
    if (last !== undefined && t - last < DEDUPE_MS) return;
    recentChatErrors.set(chat.id, t);
    for (const [id, at] of recentChatErrors) if (t - at >= DEDUPE_MS) recentChatErrors.delete(id);

    let taskDir = null;
    try {
      const entry = getChat(root, chat.id);
      const dirs = entry ? entry.task_dirs : [];
      taskDir = dirs.length ? dirs[dirs.length - 1] : chat.taskDir || null;
    } catch {
      taskDir = chat.taskDir || null;
    }
    const target = taskDir
      ? { kind: 'task', repoId, slug: path.basename(taskDir) }
      : { kind: 'chat', repoId, chatId: chat.id };
    enqueue(target, { kind: 'chat-error', chatId: chat.id });
  }

  return {
    onTasks,
    onChatError,
    onRunEnd,
    settings: { get: body, put: putSettings },
    // On server stop.
    clearQueues: () => queues.clear(),
  };
}
