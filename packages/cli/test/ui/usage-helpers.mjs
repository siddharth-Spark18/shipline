// Helpers for the usage tests: a registered temp repo with its own SHIPLINE_HOME, a Claude config dir the fixture
// transcripts are installed into, and task manifests written straight into the repo's store. Not a test file. Node 20+.
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { newSteps } from '../../templates/shipline/bin/lib.mjs';
import { registerProject } from '../../src/registry.mjs';
import { encodePath, tasksDir } from '../../src/store.mjs';
import { FIXTURES, homeFor, makeRepo, removeDir, tmpDir } from '../helpers.mjs';

export const USAGE_FIXTURES = path.join(FIXTURES, 'usage');

// The session ids the fixture files are installed as.
export const SESSIONS = {
  main: 'aaaaaaaa-0000-4000-8000-000000000001',
  clean: 'aaaaaaaa-0000-4000-8000-000000000002',
  churn: 'aaaaaaaa-0000-4000-8000-000000000003',
  sub: 'aaaaaaaa-0000-4000-8000-000000000004',
  ex: 'aaaaaaaa-0000-4000-8000-000000000005',
  solo: 'aaaaaaaa-0000-4000-8000-000000000006',
};

// Points this process at the repo's own SHIPLINE_HOME and a scratch CLAUDE_CONFIG_DIR, and registers the repo.
export function useUsageEnv() {
  const dir = makeRepo({ commitInit: true });
  process.env.SHIPLINE_HOME = homeFor(dir);
  const config = tmpDir('shipline-claude-');
  mkdirSync(path.join(config, 'projects'), { recursive: true });
  process.env.CLAUDE_CONFIG_DIR = config;
  const root = realpathSync(dir);
  const entry = registerProject(root);
  const env = {
    dir,
    root,
    config,
    repoId: entry.id,
    home: process.env.SHIPLINE_HOME,
    // Installs fixture `name` as session `sessionId` with `cwd` (default: the repo root). Returns the file written.
    // shiftToNow: every timestamp moves so the file's last line is 10 minutes old (for routes, whose ranges follow the clock);
    // a number is the delta in ms to move by (the files of one session must all move by the same one: see deltaFor).
    // sub: the file is a subagent file, agent-<id>.jsonl (`true` is the id "1"); meta: the name of a fixture
    // `<meta>.meta.json` (or an object) written as its sibling agent-<id>.meta.json.
    install(name, sessionId, { cwd = root, sub, meta, shiftToNow = false } = {}) {
      let text = readFileSync(path.join(USAGE_FIXTURES, `${name}.jsonl`), 'utf8').replaceAll('"{{CWD}}"', JSON.stringify(cwd));
      if (shiftToNow) text = shiftTimestamps(text, typeof shiftToNow === 'number' ? shiftToNow : undefined);
      const projectDir = path.join(config, 'projects', encodePath(cwd));
      const agentId = sub === true ? '1' : sub;
      const file = sub ? path.join(projectDir, sessionId, 'subagents', `agent-${agentId}.jsonl`) : path.join(projectDir, `${sessionId}.jsonl`);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, text);
      if (sub && meta) {
        const body = typeof meta === 'string' ? readFileSync(path.join(USAGE_FIXTURES, `${meta}.meta.json`), 'utf8') : JSON.stringify(meta);
        writeFileSync(file.replace(/\.jsonl$/, '.meta.json'), body);
      }
      return file;
    },
    // A task manifest in the repo's store: { steps, step_log, sessions, branch, created, updated, complete, abandoned, owner }.
    task(slug, o = {}) {
      const taskDir = path.join(tasksDir(root), slug);
      mkdirSync(taskDir, { recursive: true });
      const manifest = {
        version: 3,
        task: { slug, title: o.title ?? slug, key: null, type: 'feat', branch: o.branch ?? `feat/${slug}`, created: o.created ?? '2026-12-01T09:00:00.000Z', updated: o.updated ?? '2026-12-01T09:00:00.000Z', base_commit: null, docs: null },
        complete: Boolean(o.complete),
        steps: o.steps ?? newSteps('2026-12-01T09:00:00.000Z'),
        answers: {},
        ...(o.step_log ? { step_log: o.step_log } : {}),
        ...(o.sessions ? { sessions: o.sessions } : {}),
        ...(o.abandoned ? { abandoned: { at: '2026-12-01T09:30:00.000Z', reason: '' } } : {}),
      };
      writeFileSync(path.join(taskDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
      if (o.owner) writeFileSync(path.join(taskDir, 'owner.json'), JSON.stringify({ session: o.owner, last_seen: '2026-12-01T10:00:00.000Z' }));
      return taskDir;
    },
    cleanup() {
      removeDir(dir);
      removeDir(config);
    },
  };
  return env;
}

// One step-log entry.
export const entry = (step, at, event, session, cwd = null) => ({ step, at, session, cwd, event });

// The moment the fixtures were "written" and a "now" a day later.
export const NOW = Date.parse('2026-12-02T12:00:00.000Z');

// The delta (ms) that moves a fixture's timestamps so its latest line is `ageMs` before now.
export function deltaFor(text, ageMs = 10 * 60 * 1000) {
  const latest = Math.max(...text.split('\n').filter(Boolean).map((l) => Date.parse(JSON.parse(l).timestamp)).filter(Number.isFinite));
  return Date.now() - ageMs - latest;
}

// The fixture's timestamps are fixed (2026-12-01); this moves them all by one delta (default: so the latest is 10 minutes before now).
export function shiftTimestamps(text, delta = deltaFor(text)) {
  const lines = text.split('\n').filter(Boolean).map((l) => JSON.parse(l));
  return lines.map((o) => JSON.stringify({ ...o, timestamp: new Date(Date.parse(o.timestamp) + delta).toISOString() })).join('\n') + '\n';
}

// A fixture's delta (see deltaFor), without installing it.
export const fixtureDelta = (name, ageMs) => deltaFor(readFileSync(path.join(USAGE_FIXTURES, `${name}.jsonl`), 'utf8'), ageMs);

// The explorer fixtures: one session ("ex") that worked on two tasks (ex-one: understand, then plan; ex-two: understand), where
// a plan-reviewer run (a1) starts an Explore run (b1), while ex-one is at "understand" (its plan step begins at
// 14:01:15, before the runs' own timestamps, which must not move them), plus a session ("solo") no task claims, with a repeated read, an error and no subagent.
// shift: move every timestamp by the same delta so the newest line is 10 minutes old (the routes' ranges follow the clock).
// -> { delta, at(hh:mm:ss) -> the fixture moment as an ISO string after the shift }.
export function installExplorer(env, { shift = true } = {}) {
  const delta = shift ? fixtureDelta('explorer-solo') : 0;
  const o = delta ? { shiftToNow: delta } : {};
  env.install('explorer-main', SESSIONS.ex, o);
  env.install('explorer-agent-plan', SESSIONS.ex, { ...o, sub: 'a1', meta: 'explorer-agent-plan' });
  env.install('explorer-agent-explore', SESSIONS.ex, { ...o, sub: 'b1', meta: 'explorer-agent-explore' });
  env.install('explorer-solo', SESSIONS.solo, o);
  const at = (hms) => new Date(Date.parse(`2026-12-01T${hms}.000Z`) + delta).toISOString();
  env.task('ex-one', {
    title: 'Export one',
    sessions: [SESSIONS.ex],
    step_log: [entry('understand', at('13:59:00'), 'start', SESSIONS.ex), entry('plan', at('14:01:15'), 'step', SESSIONS.ex), entry('plan', at('14:03:30'), 'finish', SESSIONS.ex)],
    complete: true,
  });
  env.task('ex-two', {
    title: 'Export two',
    sessions: [SESSIONS.ex],
    step_log: [entry('understand', at('14:04:30'), 'start', SESSIONS.ex)],
  });
  return { delta, at };
}
