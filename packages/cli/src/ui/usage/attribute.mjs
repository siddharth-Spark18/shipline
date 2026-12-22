// Which task and step a request belongs to, from the task manifests (step_log, sessions) of a repo. Runs at query time:
// manifests change, so the index keeps only raw rows. Node 20+, no dependencies.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { RETIRED_STEPS, migrateManifest } from '../../../templates/shipline/bin/lib.mjs';
import { stateDir, tasksDir } from '../../store.mjs';

const readJson = (file) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const ms = (iso) => {
  const n = Date.parse(iso);
  return Number.isFinite(n) ? n : null;
};

// Every task of a repo's store (open, done, abandoned) as the usage analysis needs it:
// { slug, dir, title, type, branch, created, updated, complete, abandoned, stepLog [{ step, at, ms, session, cwd, event }],
//   sessions (from the step log and `sessions`), bound (sessions of the owner and state files: the older-task link), cwds }.
// A 2.x manifest and an unreadable one are left out; a nine-step (version 2) one is read as version 3.
export function readTasks(root) {
  const base = tasksDir(root);
  if (!existsSync(base)) return [];
  // state/<session>.json: { session_id, task_dir | last_task } binds a session to a task folder.
  const boundBy = new Map(); // resolved task dir -> Set<session>
  try {
    for (const f of readdirSync(stateDir(root))) {
      if (!f.endsWith('.json')) continue;
      const st = readJson(path.join(stateDir(root), f));
      if (!isObj(st) || typeof st.session_id !== 'string') continue;
      for (const d of [st.task_dir, st.last_task]) {
        if (typeof d !== 'string' || !d) continue;
        const key = path.resolve(root, d);
        if (!boundBy.has(key)) boundBy.set(key, new Set());
        boundBy.get(key).add(st.session_id);
      }
    }
  } catch {
    // No session state.
  }
  const tasks = [];
  for (const d of readdirSync(base, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const dir = path.join(base, d.name);
    // A version 2 manifest (nine steps) is read as version 3; the retired step ids in its log are mapped (explore -> plan, ...).
    const m = migrateManifest(readJson(path.join(dir, 'manifest.json')));
    if (!isObj(m) || !isObj(m.task) || m.version !== 3 || !Array.isArray(m.steps)) continue;
    const stepLog = (Array.isArray(m.step_log) ? m.step_log : [])
      .filter((e) => isObj(e) && ms(e.at) !== null && typeof e.event === 'string')
      .map((e) => ({
        step:
          typeof e.step === 'string'
            ? Object.prototype.hasOwnProperty.call(RETIRED_STEPS, e.step)
              ? RETIRED_STEPS[e.step]
              : e.step
            : null,
        at: e.at,
        ms: ms(e.at),
        session: typeof e.session === 'string' ? e.session : null,
        cwd: typeof e.cwd === 'string' ? e.cwd : null,
        event: e.event,
      }))
      .sort((a, b) => a.ms - b.ms);
    const sessions = new Set(
      Array.isArray(m.sessions) ? m.sessions.filter((s) => typeof s === 'string') : [],
    );
    for (const e of stepLog) if (e.session) sessions.add(e.session);
    const bound = new Set(boundBy.get(path.resolve(dir)) || []);
    const owner = readJson(path.join(dir, 'owner.json'));
    if (isObj(owner) && typeof owner.session === 'string') bound.add(owner.session);
    tasks.push({
      slug: d.name,
      dir,
      title: typeof m.task.title === 'string' && m.task.title ? m.task.title : d.name,
      type: m.task.type || null,
      branch: typeof m.task.branch === 'string' ? m.task.branch : null,
      created: ms(m.task.created),
      updated: ms(m.task.updated),
      complete: m.complete === true,
      abandoned: isObj(m.abandoned),
      // The task's own steps, in its order, with their names (custom steps have ids of their own).
      stepOrder: m.steps.filter((s) => isObj(s) && typeof s.id === 'string').map((s) => s.id),
      stepNames: Object.fromEntries(
        m.steps
          .filter(
            (s) => isObj(s) && typeof s.id === 'string' && typeof s.name === 'string' && s.name,
          )
          .map((s) => [s.id, s.name]),
      ),
      stepLog,
      sessions: [...sessions],
      bound: [...bound],
      cwds: [...new Set(stepLog.map((e) => e.cwd).filter(Boolean))],
    });
  }
  return tasks;
}

// The git branch a session was on at `t`, from its record's branch changes [{ t, b }] (oldest first), or null.
export const branchAt = (branches, t) => {
  let b = null;
  for (const x of branches || []) {
    if (x.t > t) break;
    b = x.b;
  }
  return b;
};

// The task is closed when its step log ends with a finish or an abandon (a resume or a step after one reopens it).
const endOf = (t) => {
  const last = t.stepLog[t.stepLog.length - 1];
  return last.event === 'finish' || last.event === 'abandon' ? last.ms : Infinity;
};

// -> attribute(sessionId, atMs, branch?) -> { slug, title, step } | null, for one repo's tasks.
//   - a task with a step log owns the requests of its sessions inside its span (first entry to its finish/abandon entry,
//     else open-ended); with several such tasks for one session the one whose span holds the request wins; a request
//     before the span (the one that started the task) goes to the next task to start, at its first step;
//   - its step is the last step-log entry at or before the request;
//   - a task without a step log (started before 3.1.0) is found through the owner and state files of its sessions, and
//     the request's git branch must be the task's branch (when both are known); its step is null.
export function makeAttributor(tasks) {
  const logged = new Map(); // session -> tasks with a step log
  const older = new Map(); // session -> tasks without one
  for (const t of tasks) {
    const [map, ids] = t.stepLog.length ? [logged, t.sessions] : [older, t.bound];
    for (const s of ids) {
      if (!map.has(s)) map.set(s, []);
      map.get(s).push(t);
    }
  }
  const stepAt = (t, at) => {
    let step = t.stepLog[0].step;
    for (const e of t.stepLog) {
      if (e.ms > at) break;
      if (e.step) step = e.step;
    }
    return step;
  };
  return function attribute(sessionId, at, branch) {
    const withLog = logged.get(sessionId);
    if (withLog) {
      const inside = withLog.filter((t) => t.stepLog[0].ms <= at && at <= endOf(t));
      if (inside.length) {
        const t = inside.reduce((a, b) => (b.stepLog[0].ms > a.stepLog[0].ms ? b : a));
        return { slug: t.slug, title: t.title, step: stepAt(t, at) };
      }
      const next = withLog.filter((t) => t.stepLog[0].ms > at);
      if (next.length) {
        const t = next.reduce((a, b) => (b.stepLog[0].ms < a.stepLog[0].ms ? b : a));
        return { slug: t.slug, title: t.title, step: t.stepLog[0].step };
      }
    }
    const old = (older.get(sessionId) || []).filter((t) => {
      if (t.created !== null && t.created > at) return false;
      if ((t.complete || t.abandoned) && t.updated !== null && at > t.updated) return false;
      return !(branch && t.branch && branch !== t.branch);
    });
    if (old.length) {
      const t = old.reduce((a, b) => ((b.created || 0) > (a.created || 0) ? b : a));
      return { slug: t.slug, title: t.title, step: null };
    }
    return null;
  };
}
