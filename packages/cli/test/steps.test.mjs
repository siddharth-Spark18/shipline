// The standard path in stage.mjs: the nine steps, `step`, `step --skip`, `finish`, the refusals, moving back, the guidance
// each step prints (from rules.md, or a built-in line), the fixed questions and the answers record-answer.mjs stores.
// Runs the vendored scripts of a real temp repo. Node 18+ (test:hooks).
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { hook, makeRepo, removeDir, stage, storeOf } from './helpers.mjs';
import { FIXED_QUESTIONS, STEPS, STEP_IDS, TASK_TYPES, logStepEvent, moveToStep, newSteps, skipStep, finishTask, stepRules } from '../templates/shipline/bin/lib.mjs';

let dir;
let n = 0;
const manifestOf = (slug) => JSON.parse(readFileSync(path.join(storeOf(dir), 'tasks', slug, 'manifest.json'), 'utf8'));
const statuses = (slug) => manifestOf(slug).steps.map((s) => s.status);
const RULES = path.join('.claude', 'skills', 'shipline-workflow', 'rules.md');

// A fresh task in its own session. Returns { s, slug }.
function task(extra = []) {
  const i = ++n;
  const s = `steps-s${i}`;
  const slug = `steps-task-${i}`;
  const r = stage(dir, ['start', '--title', slug, ...extra], s);
  assert.equal(r.code, 0, r.stderr);
  return { s, slug, r };
}
const step = (s, ...args) => stage(dir, ['step', ...args], s);

function answer(session, question, label) {
  const r = hook(dir, 'record-answer.mjs', {
    session_id: session,
    cwd: dir,
    hook_event_name: 'PostToolUse',
    tool_name: 'AskUserQuestion',
    tool_use_id: `toolu_${session}`,
    tool_input: { questions: [{ question, header: 'Shipline', options: [{ label }], multiSelect: false }] },
    tool_response: { answers: { [question]: label } },
  });
  assert.equal(r.code, 0, r.stderr);
}

before(() => {
  dir = makeRepo({ commitInit: true });
});
after(() => removeDir(dir));

describe('start', () => {
  test('creates a version 2 manifest: nine steps in order, understand current, no answers, the type and the branch', () => {
    const { slug, r } = task(['--type', 'fix', '--ticket', 'ab-7']);
    const m = manifestOf('AB-7-' + slug);
    assert.equal(m.version, 2);
    assert.deepEqual(m.steps.map((s) => s.id), ['understand', 'explore', 'plan', 'build', 'test', 'verify', 'review', 'pr', 'followup']);
    assert.deepEqual(m.steps.map((s) => s.status), ['current', 'pending', 'pending', 'pending', 'pending', 'pending', 'pending', 'pending', 'pending']);
    assert.deepEqual(m.answers, {});
    assert.equal(m.task.type, 'fix');
    assert.equal(m.task.key, 'AB-7');
    assert.equal(m.task.branch, `fix/AB-7-${slug}`);
    assert.equal(m.complete, false);
    assert.equal(m.flags, undefined);
    assert.equal(m.stages, undefined);
    assert.match(r.stdout, /^Started fix task in /);
    assert.match(r.stdout, /Current step: Understand \[understand\] \(1 of 9\)/);
  });

  test('the type defaults to feat; only the five conventional types are accepted', () => {
    assert.equal(manifestOf(task().slug).task.type, 'feat');
    for (const t of TASK_TYPES) assert.equal(stage(dir, ['start', '--title', `type ${t}`, '--type', t], `ty-${t}`).code, 0, t);
    const bad = stage(dir, ['start', '--title', 'bad type', '--type', 'hotfix'], 'ty-bad');
    assert.equal(bad.code, 1);
    assert.match(bad.stderr, /--type must be one of feat, fix, chore, docs, refactor/);
  });

  test('prints the Understand section of rules.md; edits to rules.md take effect at once; a missing file or section gives a built-in line', () => {
    const first = task();
    assert.match(first.r.stdout, /Read the request\. If it names a ticket/);
    const file = path.join(dir, RULES);
    const original = readFileSync(file, 'utf8');
    try {
      writeFileSync(file, original.replace(/(## Understand\n\n)/, '$1- TEAM RULE: always ask about the rollout.\n'));
      assert.match(task().r.stdout, /TEAM RULE: always ask about the rollout\./);
      writeFileSync(file, '# Rules\n\n## Plan\n\n- only plan\n');
      assert.match(task().r.stdout, /Read the request\. If it names a ticket, fetch it with whatever is connected, or ask the developer to paste it/, 'section missing: the one-line default');
      rmSync(file);
      const t = task();
      assert.equal(t.r.code, 0);
      assert.match(t.r.stdout, /Write brief\.md\./);
    } finally {
      writeFileSync(file, original);
    }
  });

  test('every step has a section in the shipped rules.md', () => {
    for (const s of STEPS) assert.ok(stepRules(dir, s.id), s.id);
  });
});

describe('step', () => {
  test('moves to the next step: the current one becomes done; guidance, the document and the repo skills are printed', () => {
    const { s, slug } = task();
    const r = step(s, 'explore');
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(statuses(slug).slice(0, 3), ['done', 'current', 'pending']);
    assert.match(r.stdout, /^Now at Explore\./);
    assert.match(r.stdout, /Current step: Explore \[explore\] \(2 of 9\)/);
    const p = step(s, 'plan');
    // A new task's plan lives in the repo (plans_dir defaults to docs/plans); the wireframes go next to it.
    assert.match(p.stdout, new RegExp(`^Document: docs/plans/${slug}\\.md$`, 'm'));
    assert.match(p.stdout, new RegExp(`^Wireframes \\(UI work\\): docs/plans/${slug}\\.wireframes\\.html$`, 'm'));
  });

  test('the plan and pr steps print their fixed question word for word; other steps print none', () => {
    const { s } = task();
    assert.equal(step(s, 'explore').stdout.includes('AskUserQuestion'), false);
    const plan = step(s, 'plan');
    assert.ok(plan.stdout.includes('  question: Approve this plan and start building?\n'), plan.stdout);
    assert.ok(plan.stdout.includes('  options: "Approve" and "Not yet"\n'));
    assert.equal(step(s, 'build').stdout.includes('AskUserQuestion'), false);
    assert.equal(step(s, 'test').stdout.includes('AskUserQuestion'), false);
    assert.equal(step(s, 'verify', '--skip', 'covered by the test run').code, 0);
    assert.equal(step(s, 'review', '--skip', 'tiny').code, 0);
    const pr = step(s, 'pr');
    assert.equal(pr.code, 0, pr.stderr);
    assert.ok(pr.stdout.includes('  question: Ready to commit and raise the PR?\n'), pr.stdout);
    assert.ok(pr.stdout.includes('  options: "Yes, commit and raise the PR" and "Not yet"\n'));
  });

  test('a pending step in between must be skipped first: the refusal names them and shows the --skip form', () => {
    const { s, slug } = task();
    const r = step(s, 'build');
    assert.equal(r.code, 1);
    assert.match(r.stderr, /can't go to "build" yet: explore, plan are still pending\./);
    assert.match(r.stderr, /stage\.mjs step explore --skip "<reason>"/);
    assert.match(r.stderr, /stage\.mjs step plan --skip "<reason>"/);
    assert.deepEqual(statuses(slug).slice(0, 4), ['current', 'pending', 'pending', 'pending'], 'nothing changed');
    assert.equal(step(s, 'explore', '--skip', 'a one-line fix').code, 0);
    assert.equal(step(s, 'plan', '--skip', 'obvious').code, 0);
    assert.equal(step(s, 'build').code, 0);
    assert.deepEqual(statuses(slug).slice(0, 4), ['done', 'skipped', 'skipped', 'current']);
  });

  test('an unknown step, no step, and the step it is already at are refused', () => {
    const { s } = task();
    assert.match(step(s, 'deploy').stderr, /unknown step "deploy"\. The steps are: understand, explore, plan/);
    assert.match(step(s).stderr, /usage: step <id>/);
    assert.match(step(s, 'understand').stderr, /"understand" is already the current step/);
  });

  test('moving back makes that step current again; the step that was current returns to pending; later done steps stay done', () => {
    const { s, slug } = task();
    for (const id of ['explore', 'plan', 'build', 'test']) assert.equal(step(s, id).code, 0, id);
    assert.deepEqual(statuses(slug).slice(0, 5), ['done', 'done', 'done', 'done', 'current']);
    const back = step(s, 'plan');
    assert.equal(back.code, 0, back.stderr);
    assert.deepEqual(statuses(slug).slice(0, 5), ['done', 'done', 'current', 'done', 'pending']);
    // Forward again over the done build step, then test (which went back to pending, and is next).
    assert.equal(step(s, 'build').code, 0);
    assert.deepEqual(statuses(slug).slice(0, 5), ['done', 'done', 'done', 'current', 'pending']);
  });

  test('a skipped step moved back to is current without its reason', () => {
    const { s, slug } = task();
    assert.equal(step(s, 'explore', '--skip', 'not needed').code, 0);
    assert.equal(step(s, 'plan').code, 0);
    assert.equal(manifestOf(slug).steps[1].reason, 'not needed');
    assert.equal(step(s, 'explore').code, 0);
    const e = manifestOf(slug).steps[1];
    assert.equal(e.status, 'current');
    assert.equal(e.reason, undefined);
  });

  test('--task works for another task, and abandoned or 2.x tasks are refused', () => {
    const a = task();
    const b = task();
    assert.equal(step(a.s, 'explore', '--task', b.slug).code, 0);
    assert.equal(statuses(b.slug)[1], 'current');
    assert.equal(statuses(a.slug)[1], 'pending');
    assert.equal(stage(dir, ['abandon'], b.s).code, 0);
    assert.match(step(a.s, 'explore', '--task', b.slug).stderr, /is abandoned\. Resume it first/);
  });

  test('with no task bound: the plain message, and the guardrails are untouched', () => {
    const r = stage(dir, ['step', 'plan'], 'no-task-session');
    assert.equal(r.code, 1);
    assert.match(r.stderr, /No task in this session\. Start one with `stage\.mjs start --title …` or resume one \(`stage\.mjs status --all`\)\./);
  });
});

describe('step --skip', () => {
  test('marks a pending step skipped with its reason; the reason is required', () => {
    const { s, slug } = task();
    const r = step(s, 'verify', '--skip', 'covered by tests');
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /^Skipped verify: covered by tests/);
    const v = manifestOf(slug).steps.find((x) => x.id === 'verify');
    assert.equal(v.status, 'skipped');
    assert.equal(v.reason, 'covered by tests');
    const none = step(s, 'review', '--skip');
    assert.equal(none.code, 1);
    assert.match(none.stderr, /skipping needs a reason: stage\.mjs step review --skip "<reason>"/);
    assert.equal(step(s, 'review', '--skip', '   ').code, 1);
  });

  test('skipping the current step hands over to the next pending step', () => {
    const { s, slug } = task();
    step(s, 'explore');
    const r = step(s, 'explore', '--skip', 'tiny');
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(statuses(slug).slice(0, 3), ['done', 'skipped', 'current']);
    assert.match(r.stdout, /Current step: Plan \[plan\]/);
  });

  test('understand always runs and cannot be skipped; a done or already skipped step cannot be skipped again', () => {
    const { s } = task();
    assert.match(step(s, 'understand', '--skip', 'nothing to read').stderr, /understand always runs/);
    step(s, 'explore');
    assert.match(step(s, 'understand', '--skip', 'x').stderr, /understand always runs/);
    step(s, 'plan');
    assert.match(step(s, 'explore', '--skip', 'x').stderr, /"explore" is already done/);
    step(s, 'build', '--skip', 'x');
    assert.match(step(s, 'build', '--skip', 'again').stderr, /"build" is already skipped/);
  });

  test('pr cannot be skipped once the commit answer is yes', () => {
    const { s } = task();
    answer(s, FIXED_QUESTIONS.commit.question, FIXED_QUESTIONS.commit.options[0]);
    const r = step(s, 'pr', '--skip', 'no PR needed');
    assert.equal(r.code, 1);
    assert.match(r.stderr, /already approved the commit, so "pr" is not skippable/);
    const { s: s2 } = task();
    answer(s2, FIXED_QUESTIONS.commit.question, 'Not yet');
    assert.equal(step(s2, 'pr', '--skip', 'no PR needed').code, 0, 'a "Not yet" does not block skipping');
  });

  test('skipping the last pending step completes the task and unbinds the session', () => {
    const { s, slug } = task();
    step(s, 'explore');
    for (const id of ['explore', 'plan', 'build', 'test', 'verify', 'review', 'pr', 'followup']) assert.equal(step(s, id, '--skip', 'n/a').code, 0, id);
    const m = manifestOf(slug);
    assert.equal(m.complete, true);
    assert.ok(!m.steps.some((x) => x.status === 'current'));
    assert.equal(JSON.parse(readFileSync(path.join(storeOf(dir), 'state', `${s}.json`), 'utf8')).task_dir, undefined);
  });
});

describe('finish', () => {
  test('marks the current step done, steps left pending skipped "Task finished", and the task complete', () => {
    const { s, slug } = task();
    step(s, 'explore');
    step(s, 'plan', '--skip', 'trivial');
    const r = stage(dir, ['finish'], s);
    assert.equal(r.code, 0, r.stderr);
    const m = manifestOf(slug);
    assert.equal(m.complete, true);
    assert.deepEqual(m.steps.slice(0, 3).map((x) => x.status), ['done', 'current', 'skipped'].map((v, i) => (i === 1 ? 'done' : v)));
    assert.equal(m.steps[2].reason, 'trivial', 'an earlier skip keeps its own reason');
    for (const x of m.steps.slice(3)) assert.deepEqual([x.status, x.reason], ['skipped', 'Task finished']);
    assert.match(r.stdout, /skipped \("Task finished"\)/);
  });

  test('is allowed from any step, once; the status then says all steps are done', () => {
    const { s } = task();
    assert.equal(stage(dir, ['finish'], s).code, 0);
    assert.match(stage(dir, ['status'], s).stdout, /All steps are done\. The task is complete\./);
    const again = stage(dir, ['finish', '--task', path.basename(path.dirname(path.join(storeOf(dir), 'tasks', `steps-task-${n}`, 'manifest.json')))], s);
    assert.equal(again.code, 1);
    assert.match(again.stderr, /is already complete/);
  });

  test('a step on a complete task reopens it', () => {
    const { s, slug } = task();
    const t = path.join(storeOf(dir), 'tasks', slug);
    assert.ok(existsSync(t));
    assert.equal(stage(dir, ['finish'], s).code, 0);
    const r = stage(dir, ['step', 'followup', '--task', slug], s);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /^Reopened the task at PR follow-up\./);
    const m = manifestOf(slug);
    assert.equal(m.complete, false);
    assert.equal(m.steps.find((x) => x.status === 'current').id, 'followup');
  });
});

describe('the recorded answers', () => {
  test('the plan approval and the commit answer are recorded; others are ignored; nothing is blocked by them', () => {
    const { s, slug } = task();
    answer(s, 'Anything else?', 'Approve');
    assert.deepEqual(manifestOf(slug).answers, {});
    answer(s, FIXED_QUESTIONS.plan.question, 'Not yet');
    assert.equal(manifestOf(slug).answers.plan.answer, 'Not yet');
    answer(s, FIXED_QUESTIONS.plan.question, 'Approve');
    assert.equal(manifestOf(slug).answers.plan.answer, 'Approve');
    // Moving on does not depend on an answer in either direction.
    for (const id of ['explore', 'plan', 'build', 'test']) assert.equal(step(s, id).code, 0, id);
    assert.equal(step(s, 'verify', '--skip', 'x').code, 0);
    assert.equal(step(s, 'review', '--skip', 'x').code, 0);
    assert.equal(step(s, 'pr').code, 0, 'no commit answer yet, and the step still moves');
    answer(s, FIXED_QUESTIONS.commit.question, FIXED_QUESTIONS.commit.options[0]);
    assert.equal(manifestOf(slug).answers.commit.answer, FIXED_QUESTIONS.commit.options[0]);
    const status = stage(dir, ['status'], s).stdout;
    assert.match(status, /^Plan approved by you: yes \(/m);
    assert.match(status, /^Commit approved: yes \(/m);
  });

  test('status shows a "Not yet" as such', () => {
    const { s } = task();
    answer(s, FIXED_QUESTIONS.commit.question, 'Not yet');
    assert.match(stage(dir, ['status'], s).stdout, /^Commit approved: Not yet \(/m);
  });
});

describe('the step model (lib.mjs)', () => {
  test('STEPS and STEP_IDS', () => {
    assert.deepEqual(STEP_IDS, ['understand', 'explore', 'plan', 'build', 'test', 'verify', 'review', 'pr', 'followup']);
    assert.deepEqual(STEPS.filter((x) => x.document).map((x) => [x.id, x.document]), [['understand', 'brief.md'], ['plan', 'plan.md'], ['verify', 'verification.md']]);
  });

  test('moveToStep, skipStep and finishTask on a plain manifest', () => {
    const m = { steps: newSteps('t0'), answers: {}, complete: false };
    assert.equal(moveToStep(m, 'plan', 't1').ok, false);
    assert.equal(skipStep(m, 'explore', 'why', 't1').ok, true);
    assert.equal(moveToStep(m, 'plan', 't2').ok, true);
    assert.deepEqual(m.steps.slice(0, 3).map((x) => x.status), ['done', 'skipped', 'current']);
    finishTask(m, 't3');
    assert.equal(m.complete, true);
    assert.ok(m.steps.every((x) => x.status === 'done' || x.status === 'skipped'));
  });
});

describe('the dev app line at Verify (3.0.0 Preview tab)', () => {
  const file = () => path.join(storeOf(dir), 'ui', 'dev-servers.json');
  const write = (map) => {
    mkdirSync(path.dirname(file()), { recursive: true });
    writeFileSync(file(), JSON.stringify(map));
  };
  const entry = (pid) => ({ url: 'http://localhost:5174/', pid, chat: 'c1', started: '2026-12-04T10:00:00.000Z' });

  test('printed at Verify only, for this checkout (realpath key), only while its process is alive', () => {
    const { s } = task();
    try {
      write({ [realpathSync.native(dir)]: entry(process.pid) });
      const at = (id) => {
        const r = step(s, id);
        assert.equal(r.code, 0, r.stderr);
        return r.stdout;
      };
      for (const id of ['explore', 'plan', 'build', 'test']) assert.doesNotMatch(at(id), /Dev app running at http/, id);
      const v = at('verify');
      assert.match(v, /Dev app running at http:\/\/localhost:5174\/ \(started from Shipline\); check the UI there/);
      assert.match(stage(dir, ['status'], s).stdout, /Dev app running at http:\/\/localhost:5174\//);
      // A process that is gone (an entry left by a crashed UI) and another checkout's entry print nothing.
      write({ [realpathSync.native(dir)]: entry(2147483646) });
      assert.doesNotMatch(stage(dir, ['status', '--verbose'], s).stdout, /Dev app running at http/);
      write({ [path.join(realpathSync.native(dir), 'elsewhere')]: entry(process.pid) });
      assert.doesNotMatch(stage(dir, ['status', '--verbose'], s).stdout, /Dev app running at http/);
    } finally {
      rmSync(file(), { force: true });
    }
  });
});

describe('the step log and session list (usage attribution)', () => {
  test('start, step, step --skip and finish append { step, at, session, cwd, event } and list the session once', () => {
    const { s, slug } = task();
    assert.equal(step(s, 'explore').code, 0);
    assert.equal(step(s, 'plan').code, 0);
    assert.equal(step(s, 'build').code, 0);
    assert.equal(step(s, 'test', '--skip', 'nothing to test').code, 0, 'skipping a pending step');
    assert.equal(stage(dir, ['finish'], s).code, 0);
    const m = manifestOf(slug);
    assert.deepEqual(m.step_log.map((e) => [e.event, e.step]), [['start', 'understand'], ['step', 'explore'], ['step', 'plan'], ['step', 'build'], ['skip', 'build'], ['finish', 'build']]);
    for (const e of m.step_log) {
      assert.equal(e.session, s);
      assert.equal(e.cwd, realpathSync(dir));
      assert.ok(Number.isFinite(Date.parse(e.at)));
      assert.deepEqual(Object.keys(e).sort(), ['at', 'cwd', 'event', 'session', 'step']);
    }
    assert.deepEqual(m.sessions, [s]);
  });

  test('skipping the current step logs the step the task is at afterwards', () => {
    const { s, slug } = task();
    step(s, 'explore');
    assert.equal(step(s, 'explore', '--skip', 'not needed').code, 0);
    const last = manifestOf(slug).step_log.at(-1);
    assert.deepEqual([last.event, last.step], ['skip', 'plan']);
  });

  test('moving back is a `step` entry for the step it returns to', () => {
    const { s, slug } = task();
    step(s, 'explore');
    step(s, 'understand');
    assert.deepEqual(manifestOf(slug).step_log.map((e) => e.step), ['understand', 'explore', 'understand']);
  });

  test('a task made before 3.1 (no step_log) gains one from its next command, without a rewrite of the rest', () => {
    const { s, slug } = task();
    const file = path.join(storeOf(dir), 'tasks', slug, 'manifest.json');
    const m = manifestOf(slug);
    delete m.step_log;
    delete m.sessions;
    writeFileSync(file, JSON.stringify(m, null, 2));
    step(s, 'explore');
    const after = manifestOf(slug);
    assert.deepEqual(after.step_log.map((e) => e.event), ['step']);
    assert.deepEqual(after.sessions, [s]);
  });

  test('logStepEvent (lib.mjs): the session is listed once, a null session (a UI finish) is logged without one, an unknown event is ignored', () => {
    const m = { task: {}, steps: [] };
    logStepEvent(m, { step: 'build', event: 'step', at: 'a', session: 's1', cwd: '/x' });
    logStepEvent(m, { step: 'build', event: 'step', at: 'b', session: 's1', cwd: '/x' });
    logStepEvent(m, { step: 'followup', event: 'finish', at: 'c', session: null, cwd: '/x', via: 'ui' });
    logStepEvent(m, { step: 'build', event: 'nonsense', at: 'd', session: 's2' });
    assert.deepEqual(m.sessions, ['s1']);
    assert.equal(m.step_log.length, 3);
    assert.deepEqual(m.step_log[2], { step: 'followup', at: 'c', session: null, cwd: '/x', event: 'finish', via: 'ui' });
  });
});

