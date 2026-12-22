// Attribution of requests to tasks and steps (src/ui/usage/attribute.mjs, and through the report): the step log, one session
// across two tasks, the request that started a task, the older-task fallback and the "No task" bucket. Node 20+.
import { test, describe, before, after } from 'node:test';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { branchAt, makeAttributor, readTasks } from '../../src/ui/usage/attribute.mjs';
import { createUsageIndex, listRepos, loadAll } from '../../src/ui/usage/index.mjs';
import { explore, prepare, taskSummary } from '../../src/ui/usage/report.mjs';
import { loadRepoLib } from '../../src/ui/repo.mjs';
import { finishTaskFromUi } from '../../src/ui/tasks.mjs';
import { stage, storeOf } from '../helpers.mjs';
import { NOW, SESSIONS, entry, installExplorer, useUsageEnv } from './usage-helpers.mjs';

let env;
before(() => {
  env = useUsageEnv();
});
after(() => env.cleanup());

const at = (hhmmss) => Date.parse(`2026-12-01T${hhmmss}.000Z`);
const attributor = () => makeAttributor(readTasks(env.root));
const S = SESSIONS.main;

describe('the step log', () => {
  test('a request belongs to the task whose sessions hold its session, at the last step-log entry before it', () => {
    env.task('task-a', {
      sessions: [S],
      step_log: [entry('understand', '2026-12-01T09:59:00.000Z', 'start', S), entry('build', '2026-12-01T10:03:00.000Z', 'step', S), entry('build', '2026-12-01T10:07:30.000Z', 'finish', S)],
    });
    const attribute = attributor();
    assert.deepEqual(attribute(S, at('10:00:05')), { slug: 'task-a', title: 'task-a', step: 'understand' });
    assert.equal(attribute(S, at('10:03:00')).step, 'build');
    assert.equal(attribute(S, at('10:07:00')).step, 'build');
    assert.equal(attribute('some-other-session', at('10:00:05')), null);
  });

  test('after the finish entry (and with no later task) a request is no one\'s', () => {
    assert.equal(attributor()(S, at('10:09:00')), null);
  });

  test('a UI finish (session null) closes the span without adding a session', () => {
    env.task('ui-done', {
      sessions: ['ui-s'],
      step_log: [entry('understand', '2026-12-01T08:00:00.000Z', 'start', 'ui-s'), { step: 'followup', at: '2026-12-01T08:30:00.000Z', session: null, cwd: null, event: 'finish', via: 'ui' }],
    });
    const attribute = attributor();
    assert.equal(attribute('ui-s', Date.parse('2026-12-01T08:10:00.000Z')).slug, 'ui-done');
    assert.equal(attribute('ui-s', Date.parse('2026-12-01T08:45:00.000Z')), null);
  });

  test('one session across two tasks is split at the boundaries; the request that started the second goes to its first step', () => {
    env.task('task-b', {
      sessions: [S],
      step_log: [entry('understand', '2026-12-01T10:09:30.000Z', 'start', S), entry('plan', '2026-12-01T10:12:00.000Z', 'step', S)],
    });
    const attribute = attributor();
    assert.equal(attribute(S, at('10:05:00')).slug, 'task-a');
    // 10:09:00 is after task-a's finish and before task-b's first entry: the prompt that started task-b.
    assert.deepEqual(attribute(S, at('10:09:00')), { slug: 'task-b', title: 'task-b', step: 'understand' });
    assert.equal(attribute(S, at('10:13:00')).step, 'plan');
  });
});

describe('tasks started before 3.1.0 (no step log)', () => {
  test('are found through the owner file, with the git branch checked, and have no step', () => {
    env.task('old-task', { owner: SESSIONS.clean, branch: 'main', created: '2026-12-01T09:00:00.000Z', updated: '2026-12-01T18:00:00.000Z' });
    const attribute = attributor();
    assert.deepEqual(attribute(SESSIONS.clean, at('11:00:05'), 'main'), { slug: 'old-task', title: 'old-task', step: null });
    assert.equal(attribute(SESSIONS.clean, at('11:00:05'), 'feat/elsewhere'), null, 'another branch is not this task');
  });
});

describe('the report', () => {
  const taskRow = (rep, slug) => rep.rows.find((r) => r.slug === slug);

  test('puts unattributed requests in the repo\'s "No task" row and sums what each session recorded', async () => {
    env.install('main', S);
    env.install('clean', SESSIONS.clean);
    await createUsageIndex().refresh();
    const prep = prepare({ repos: listRepos(), sessions: loadAll() });
    const report = explore(prep, { range: 'all', group: 'task', now: NOW });
    // main: req_1..8 inside task-a or task-b's span or before; req_9 goes to task-b (the next one to start). clean: old-task.
    assert.deepEqual(report.rows.map((r) => r.slug).filter(Boolean).sort(), ['old-task', 'task-a', 'task-b']);
    assert.ok(!report.rows.some((r) => r.label === 'No task'));
    assert.equal(taskRow(report, 'task-a').requests, 8);
    assert.equal(taskRow(report, 'task-b').requests, 1);
    assert.equal(taskRow(report, 'old-task').requests, 2);
    const steps = explore(prep, { range: 'all', group: 'step', filters: { repo: env.repoId, task: 'task-a' }, now: NOW });
    assert.deepEqual(steps.rows.map((r) => r.key).sort(), ['build', 'understand']);
    assert.equal(steps.rows.find((r) => r.key === 'understand').requests, 3);
    assert.deepEqual(explore(prep, { range: 'all', group: 'step', filters: { repo: env.repoId, task: 'old-task' }, now: NOW }).rows.map((r) => r.key), ['—']);
    assert.equal(report.totals.requests, 11);
    assert.equal(report.totals.input, 1190 + 120);
    assert.equal(report.totals.thinking, 150);
  });

  test('a session no task claims lands in "No task"', async () => {
    env.install('churn', SESSIONS.churn);
    await createUsageIndex().refresh();
    const prep = prepare({ repos: listRepos(), sessions: loadAll() });
    const rows = explore(prep, { range: 'all', group: 'task', filters: { repo: env.repoId, task: 'none' }, now: NOW }).rows;
    assert.equal(rows.length, 1);
    assert.equal(rows[0].requests, 2);
  });

  test('branchAt is the branch a session was on at a moment', () => {
    const branches = [{ t: 100, b: 'a' }, { t: 200, b: 'b' }];
    assert.deepEqual([50, 100, 199, 200, 999].map((t) => branchAt(branches, t)), [null, 'a', 'a', 'b', 'b']);
  });
});

describe('a subagent run', () => {
  test('takes the task and step of the Agent call that started it, through nested runs, and is never split across steps', async () => {
    installExplorer(env, { shift: false });
    await createUsageIndex().refresh();
    const prep = prepare({ repos: listRepos(), sessions: loadAll() });
    const ex = prep.sessionById.get(SESSIONS.ex);
    const att = (id) => ex.rows.find((r) => r.r === id).att;
    // The Agent call is at 14:01:00 (understand); the plan step begins at 14:01:15, before the runs' own lines.
    assert.equal(att('x2').step, 'understand');
    for (const id of ['a1r1', 'a1r2', 'b1r1']) assert.deepEqual([att(id).slug, att(id).step], ['ex-one', 'understand'], id);
    assert.equal(att('x2b').step, 'plan', 'a main request after the step change is in the plan step');
    const tools = (id) => ex.tools.find((t) => t.id === id);
    assert.deepEqual(['tu_a1', 'tu_agent2', 'tu_b1'].map((id) => tools(id).att.step), ['understand', 'understand', 'understand']);
    assert.deepEqual([att('a1r1').slug, att('x3').slug], ['ex-one', 'ex-two']);
    assert.equal(ex.rows.find((r) => r.r === 'a1r1').agentType, 'plan-reviewer');
    assert.equal(ex.rows.find((r) => r.r === 'b1r1').agentType, 'Explore');
  });

  test('a run no Agent call links to is attributed at its own first timestamp', async () => {
    const session = 'aaaaaaaa-0000-4000-8000-000000000009';
    env.task('orphan-task', { sessions: [session], step_log: [entry('understand', '2026-12-01T12:59:00.000Z', 'start', session), entry('build', '2026-12-01T13:00:15.000Z', 'step', session)] });
    env.install('subagent-main', session);
    env.install('subagent-agent', session, { sub: 'lone' });
    await createUsageIndex().refresh();
    const prep = prepare({ repos: listRepos(), sessions: loadAll() });
    const s = prep.sessionById.get(session);
    const lone = s.rows.filter((r) => r.a === 'lone');
    assert.deepEqual(lone.map((r) => r.agentType), ['subagent', 'subagent']);
    // its first line is 13:00:10 (before the build step at 13:00:15) and its second 13:00:20: the whole run stays in "understand".
    assert.deepEqual(lone.map((r) => r.att.step), ['understand', 'understand']);
  });
});

describe('a finish done by the UI server', () => {
  test('appends { session: null, event: "finish", via: "ui" } through the repo\'s lib.mjs', async () => {
    const session = 'ui-finish-session';
    assert.equal(stage(env.dir, ['start', '--title', 'finish from the ui'], session).code, 0);
    const slug = 'finish-from-the-ui';
    const taskDir = path.join(storeOf(env.dir), 'tasks', slug);
    const lib = await loadRepoLib(env.root);
    assert.equal(finishTaskFromUi({ id: env.repoId, repo: { root: env.root, lib } }, taskDir, { pr: { number: 7, url: 'https://github.com/o/r/pull/7' } }), true);
    const m = JSON.parse(readFileSync(path.join(taskDir, 'manifest.json'), 'utf8'));
    const last = m.step_log.at(-1);
    assert.deepEqual([last.session, last.event, last.via, last.step, last.cwd], [null, 'finish', 'ui', 'followup', env.root]);
    assert.deepEqual(m.sessions, [session], 'the null session is not listed');
    assert.equal(m.complete, true);
  });

  test('a task whose path ends at Commit & PR (PR follow-up off) is logged as finished at its last step, not at followup', async () => {
    const session = 'ui-finish-session-2';
    assert.equal(stage(env.dir, ['start', '--title', 'finish without followup'], session).code, 0);
    const taskDir = path.join(storeOf(env.dir), 'tasks', 'finish-without-followup');
    const file = path.join(taskDir, 'manifest.json');
    const manifest = JSON.parse(readFileSync(file, 'utf8'));
    manifest.steps = manifest.steps.filter((x) => x.id !== 'followup');
    writeFileSync(file, JSON.stringify(manifest, null, 2));
    const lib = await loadRepoLib(env.root);
    assert.equal(finishTaskFromUi({ id: env.repoId, repo: { root: env.root, lib } }, taskDir), true);
    const m = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(m.step_log.at(-1).step, 'pr');
    assert.equal(m.complete, true);
  });
});


describe('the six-step path (4.2.0)', () => {
  test('a version 3 task is attributed; a version 2 (nine-step) task is read as version 3 and its explore, test and review log entries fold into plan, build and verify', () => {
    const S3 = 'six-session';
    env.task('six-steps', {
      sessions: [S3],
      step_log: [entry('understand', '2026-12-02T09:00:00.000Z', 'start', S3), entry('plan', '2026-12-02T09:10:00.000Z', 'step', S3), entry('verify', '2026-12-02T09:50:00.000Z', 'step', S3), entry('verify', '2026-12-02T10:30:00.000Z', 'finish', S3)],
    });
    const S2 = 'nine-session';
    const dir = env.task('nine-steps', {
      sessions: [S2],
      step_log: [
        entry('understand', '2026-12-03T09:00:00.000Z', 'start', S2),
        entry('explore', '2026-12-03T09:10:00.000Z', 'step', S2),
        entry('test', '2026-12-03T09:40:00.000Z', 'step', S2),
        entry('review', '2026-12-03T09:50:00.000Z', 'step', S2),
        entry('review', '2026-12-03T10:30:00.000Z', 'finish', S2),
      ],
    });
    // Make the second one a manifest written by 4.1.0: version 2, nine steps.
    const file = path.join(dir, 'manifest.json');
    const m = JSON.parse(readFileSync(file, 'utf8'));
    m.version = 2;
    m.steps = ['understand', 'explore', 'plan', 'build', 'test', 'verify', 'review', 'pr', 'followup'].map((id, i) => ({ id, status: i === 0 ? 'current' : 'pending', updated: m.task.created }));
    writeFileSync(file, JSON.stringify(m));
    const attribute = attributor();
    const day = (d, t) => Date.parse(`2026-12-0${d}T${t}.000Z`);
    assert.equal(attribute(S3, day(2, '09:20:00')).step, 'plan');
    assert.equal(attribute(S2, day(3, '09:20:00')).step, 'plan', 'explore is part of plan');
    assert.equal(attribute(S2, day(3, '09:45:00')).step, 'build', 'test is part of build');
    assert.equal(attribute(S2, day(3, '09:55:00')).step, 'verify', 'review is part of verify');
    assert.ok(readTasks(env.root).some((t) => t.slug === 'nine-steps'));
  });
});

describe('a task with custom steps', () => {
  const A = 'aaaaaaaa-0000-4000-8000-0000000000c1';
  const B = 'aaaaaaaa-0000-4000-8000-0000000000c2';
  const steps = ['understand', 'plan', 'design-review', 'build', 'verify', 'pr', 'followup'].map((id, i) => ({
    id,
    name: id === 'design-review' ? 'Design review' : id === 'pr' ? 'Commit & PR' : id === 'followup' ? 'PR follow-up' : id[0].toUpperCase() + id.slice(1),
    status: 'pending',
    updated: '2026-12-01T09:00:00.000Z',
    mode: 'run',
    ...(id === 'design-review' ? { custom: true } : {}),
    ...(i === 0 ? { status: 'current' } : {}),
  }));

  test('readTasks carries the task\'s own step order and names', () => {
    env.task('custom-task', { sessions: [A], steps, step_log: [entry('understand', '2026-12-01T12:59:00.000Z', 'start', A)] });
    const t = readTasks(env.root).find((x) => x.slug === 'custom-task');
    assert.deepEqual(t.stepOrder, ['understand', 'plan', 'design-review', 'build', 'verify', 'pr', 'followup']);
    assert.equal(t.stepNames['design-review'], 'Design review');
    assert.equal(t.stepNames.pr, 'Commit & PR');
  });

  test('the task summary lists its steps in the task\'s own order, with their names (a custom step is not last)', async () => {
    env.task('custom-task', {
      sessions: [A, B],
      steps,
      step_log: [
        entry('understand', '2026-12-01T12:59:00.000Z', 'start', A),
        entry('design-review', '2026-12-01T13:00:01.000Z', 'step', A),
        entry('build', '2026-12-01T13:09:00.000Z', 'step', A),
      ],
    });
    // The same fixture twice (the second ten minutes later), each with its own request id (an id is counted once across all files).
    const fileA = env.install('subagent-main', A);
    writeFileSync(fileA, readFileSync(fileA, 'utf8').replaceAll('mreq_1', 'mreq_c1'));
    const fileB = env.install('subagent-main', B, { shiftToNow: 10 * 60 * 1000 });
    writeFileSync(fileB, readFileSync(fileB, 'utf8').replaceAll('mreq_1', 'mreq_c2'));
    await createUsageIndex().refresh();
    const prep = prepare({ repos: listRepos(), sessions: loadAll() });
    const sum = taskSummary(prep, env.repoId, 'custom-task');
    assert.deepEqual(sum.steps.map((s) => [s.step, s.name]), [['design-review', 'Design review'], ['build', 'Build']]);
    assert.deepEqual(sum.byStep.map((r) => r.label).sort(), ['Build', 'Design review']);
  });
});
