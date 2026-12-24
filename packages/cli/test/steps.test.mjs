// The standard path in stage.mjs: the six steps, `step`, `step --skip`, `finish`, the refusals, moving back, the guidance
// each step prints (from rules.md, or a built-in line), the fixed questions and the answers record-answer.mjs stores.
// Runs the vendored scripts of a real temp repo. Node 18+ (test:hooks).
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { hook, makeRepo, removeDir, stage, storeOf } from './helpers.mjs';
import { FIXED_QUESTIONS, RETIRED_STEPS, STEPS, STEP_IDS, TASK_TYPES, logStepEvent, migrateManifest, moveToStep, newSteps, skipStep, finishTask, stepRules } from '../templates/shipline/bin/lib.mjs';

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
  test('creates a version 3 manifest: six steps in order, understand current, no answers, the type and the branch', () => {
    const { slug, r } = task(['--type', 'fix', '--ticket', 'ab-7']);
    const m = manifestOf('AB-7-' + slug);
    assert.equal(m.version, 3);
    assert.deepEqual(m.steps.map((s) => s.id), ['understand', 'plan', 'build', 'verify', 'pr', 'followup']);
    assert.deepEqual(m.steps.map((s) => s.status), ['current', 'pending', 'pending', 'pending', 'pending', 'pending']);
    assert.deepEqual(m.answers, {});
    assert.equal(m.task.type, 'fix');
    assert.equal(m.task.key, 'AB-7');
    assert.equal(m.task.branch, `fix/AB-7-${slug}`);
    assert.equal(m.complete, false);
    assert.equal(m.flags, undefined);
    assert.equal(m.stages, undefined);
    assert.match(r.stdout, /^Started fix task in /);
    assert.match(r.stdout, /Current step: Understand \[understand\] \(1 of 6\)/);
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
    const p = step(s, 'plan');
    assert.equal(p.code, 0, p.stderr);
    assert.deepEqual(statuses(slug).slice(0, 3), ['done', 'current', 'pending']);
    assert.match(p.stdout, /^Now at Plan\./);
    assert.match(p.stdout, /Current step: Plan \[plan\] \(2 of 6\)/);
    // A new task's plan lives in the repo (plans_dir defaults to docs/plans); the wireframes go next to it.
    assert.match(p.stdout, new RegExp(`^Document: docs/plans/${slug}\\.md$`, 'm'));
    assert.match(p.stdout, new RegExp(`^Wireframes \\(UI work\\): docs/plans/${slug}\\.wireframes\\.html$`, 'm'));
  });

  test('the plan, verify and pr steps print their fixed question word for word; other steps print none', () => {
    const { s } = task();
    const plan = step(s, 'plan');
    assert.ok(plan.stdout.includes('  question: Approve this plan and start building?\n'), plan.stdout);
    assert.ok(plan.stdout.includes('  options: "Approve" and "Not yet"\n'));
    assert.equal(step(s, 'build').stdout.includes('AskUserQuestion'), false);
    const verify = step(s, 'verify');
    assert.ok(verify.stdout.includes('  question: Run the test commands listed above?\n'), verify.stdout);
    assert.ok(verify.stdout.includes('  options: "Yes, run them" and "Not yet"\n'));
    assert.ok(verify.stdout.includes('cases --commands'));
    const pr = step(s, 'pr');
    assert.equal(pr.code, 0, pr.stderr);
    assert.ok(pr.stdout.includes('  question: Ready to commit and raise the PR?\n'), pr.stdout);
    assert.ok(pr.stdout.includes('  options: "Yes, commit and raise the PR" and "Not yet"\n'));
  });

  test('a pending step in between must be skipped first: the refusal names them and shows the --skip form', () => {
    const { s, slug } = task();
    const r = step(s, 'verify');
    assert.equal(r.code, 1);
    assert.match(r.stderr, /can't go to "verify" yet: plan, build are still pending\./);
    assert.match(r.stderr, /stage\.mjs step plan --skip "<reason>"/);
    assert.match(r.stderr, /stage\.mjs step build --skip "<reason>"/);
    assert.deepEqual(statuses(slug).slice(0, 4), ['current', 'pending', 'pending', 'pending'], 'nothing changed');
    assert.equal(step(s, 'plan', '--skip', 'a one-line fix').code, 0);
    assert.equal(step(s, 'build', '--skip', 'obvious').code, 0);
    assert.equal(step(s, 'verify').code, 0);
    assert.deepEqual(statuses(slug).slice(0, 4), ['done', 'skipped', 'skipped', 'current']);
  });

  test('an unknown step, no step, and the step it is already at are refused', () => {
    const { s } = task();
    assert.match(step(s, 'deploy').stderr, /unknown step "deploy"\. The steps are: understand, plan, build, verify, pr, followup/);
    assert.match(step(s).stderr, /usage: step <id>/);
    assert.match(step(s, 'understand').stderr, /"understand" is already the current step/);
  });

  test('the retired ids of the nine-step path move to the step that took them over and say so; they are never an error', () => {
    assert.deepEqual(RETIRED_STEPS, { explore: 'plan', test: 'build', review: 'verify' });
    const { s, slug } = task();
    const e = step(s, 'explore');
    assert.equal(e.code, 0, e.stderr);
    assert.match(e.stdout, /^`explore` is part of `plan` now\. Now at Plan\./);
    assert.deepEqual(statuses(slug).slice(0, 2), ['done', 'current']);
    // The step it maps to is already current: no move, the note and the step.
    const again = step(s, 'explore');
    assert.equal(again.code, 0);
    assert.match(again.stdout, /`explore` is part of `plan` now\. It is the current step\./);
    assert.match(again.stdout, /Current step: Plan/);
    step(s, 'build');
    assert.match(step(s, 'test').stdout, /^`test` is part of `build` now\./);
    // --skip on a retired id never skips the step it maps to.
    const skip = step(s, 'review', '--skip', 'tiny');
    assert.equal(skip.code, 0);
    assert.match(skip.stdout, /`review` is part of `verify` now\. There is nothing to skip/);
    assert.equal(manifestOf(slug).steps.find((x) => x.id === 'verify').status, 'pending');
  });

  test('moving back makes that step current again; the step that was current returns to pending; later done steps stay done', () => {
    const { s, slug } = task();
    for (const id of ['plan', 'build', 'verify']) assert.equal(step(s, id).code, 0, id);
    assert.deepEqual(statuses(slug).slice(0, 4), ['done', 'done', 'done', 'current']);
    const back = step(s, 'plan');
    assert.equal(back.code, 0, back.stderr);
    assert.deepEqual(statuses(slug).slice(0, 4), ['done', 'current', 'done', 'pending']);
    // Forward again over the done build step, then verify (which went back to pending, and is next).
    assert.equal(step(s, 'build').code, 0);
    assert.deepEqual(statuses(slug).slice(0, 4), ['done', 'done', 'current', 'pending']);
  });

  test('a skipped step moved back to is current without its reason', () => {
    const { s, slug } = task();
    assert.equal(step(s, 'plan', '--skip', 'not needed').code, 0);
    assert.equal(step(s, 'build').code, 0);
    assert.equal(manifestOf(slug).steps[1].reason, 'not needed');
    assert.equal(step(s, 'plan').code, 0);
    const e = manifestOf(slug).steps[1];
    assert.equal(e.status, 'current');
    assert.equal(e.reason, undefined);
  });

  test('--task works for another task, and abandoned or 2.x tasks are refused', () => {
    const a = task();
    const b = task();
    assert.equal(step(a.s, 'plan', '--task', b.slug).code, 0);
    assert.equal(statuses(b.slug)[1], 'current');
    assert.equal(statuses(a.slug)[1], 'pending');
    assert.equal(stage(dir, ['abandon'], b.s).code, 0);
    assert.match(step(a.s, 'plan', '--task', b.slug).stderr, /is abandoned\. Resume it first/);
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
    const none = step(s, 'pr', '--skip');
    assert.equal(none.code, 1);
    assert.match(none.stderr, /skipping needs a reason: stage\.mjs step pr --skip "<reason>"/);
    assert.equal(step(s, 'pr', '--skip', '   ').code, 1);
  });

  test('skipping the current step hands over to the next pending step', () => {
    const { s, slug } = task();
    step(s, 'plan');
    const r = step(s, 'plan', '--skip', 'tiny');
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(statuses(slug).slice(0, 3), ['done', 'skipped', 'current']);
    assert.match(r.stdout, /Current step: Build \[build\]/);
  });

  test('understand always runs and cannot be skipped; a done or already skipped step cannot be skipped again', () => {
    const { s } = task();
    assert.match(step(s, 'understand', '--skip', 'nothing to read').stderr, /understand always runs/);
    step(s, 'plan');
    assert.match(step(s, 'understand', '--skip', 'x').stderr, /understand always runs/);
    step(s, 'build');
    assert.match(step(s, 'plan', '--skip', 'x').stderr, /"plan" is already done/);
    step(s, 'verify', '--skip', 'x');
    assert.match(step(s, 'verify', '--skip', 'again').stderr, /"verify" is already skipped/);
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
    step(s, 'plan');
    for (const id of ['plan', 'build', 'verify', 'pr', 'followup']) assert.equal(step(s, id, '--skip', 'n/a').code, 0, id);
    const m = manifestOf(slug);
    assert.equal(m.complete, true);
    assert.ok(!m.steps.some((x) => x.status === 'current'));
    assert.equal(JSON.parse(readFileSync(path.join(storeOf(dir), 'state', `${s}.json`), 'utf8')).task_dir, undefined);
  });
});

describe('finish', () => {
  test('marks the current step done, steps left pending skipped "Task finished", and the task complete', () => {
    const { s, slug } = task();
    step(s, 'plan');
    step(s, 'build', '--skip', 'trivial');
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
    for (const id of ['plan', 'build']) assert.equal(step(s, id).code, 0, id);
    assert.equal(step(s, 'verify', '--skip', 'x').code, 0);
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
    assert.deepEqual(STEP_IDS, ['understand', 'plan', 'build', 'verify', 'pr', 'followup']);
    assert.deepEqual(STEPS.filter((x) => x.document).map((x) => [x.id, x.document]), [['understand', 'brief.md'], ['plan', 'plan.md'], ['verify', 'verification.md']]);
  });

  test('moveToStep, skipStep and finishTask on a plain manifest', () => {
    const m = { steps: newSteps('t0'), answers: {}, complete: false };
    assert.equal(moveToStep(m, 'build', 't1').ok, false);
    assert.equal(skipStep(m, 'plan', 'why', 't1').ok, true);
    assert.equal(moveToStep(m, 'build', 't2').ok, true);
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
      for (const id of ['plan', 'build']) assert.doesNotMatch(at(id), /Dev app running at http/, id);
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
    assert.equal(step(s, 'plan').code, 0);
    assert.equal(step(s, 'build').code, 0);
    assert.equal(step(s, 'verify', '--skip', 'nothing to verify').code, 0, 'skipping a pending step');
    assert.equal(stage(dir, ['finish'], s).code, 0);
    const m = manifestOf(slug);
    assert.deepEqual(m.step_log.map((e) => [e.event, e.step]), [['start', 'understand'], ['step', 'plan'], ['step', 'build'], ['skip', 'build'], ['finish', 'build']]);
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
    step(s, 'plan');
    assert.equal(step(s, 'plan', '--skip', 'not needed').code, 0);
    const last = manifestOf(slug).step_log.at(-1);
    assert.deepEqual([last.event, last.step], ['skip', 'build']);
  });

  test('moving back is a `step` entry for the step it returns to', () => {
    const { s, slug } = task();
    step(s, 'plan');
    step(s, 'understand');
    assert.deepEqual(manifestOf(slug).step_log.map((e) => e.step), ['understand', 'plan', 'understand']);
  });

  test('a task made before 3.1 (no step_log) gains one from its next command, without a rewrite of the rest', () => {
    const { s, slug } = task();
    const file = path.join(storeOf(dir), 'tasks', slug, 'manifest.json');
    const m = manifestOf(slug);
    delete m.step_log;
    delete m.sessions;
    writeFileSync(file, JSON.stringify(m, null, 2));
    step(s, 'plan');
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


describe('migrateManifest: a version 2 (nine-step) manifest becomes version 3', () => {
  const NINE = ['understand', 'explore', 'plan', 'build', 'test', 'verify', 'review', 'pr', 'followup'];
  // statuses: the nine old statuses in order (a skipped one as ['skipped', reason]).
  const old = (statuses, extra = {}) => ({
    version: 2,
    task: { slug: 't', type: 'feat' },
    complete: false,
    answers: { plan: { answer: 'Approve', at: 'a' } },
    checks: { ran_at: 'x', results: [] },
    followup: { pr: { number: 1, url: 'u' } },
    steps: NINE.map((id, i) => {
      const [status, reason] = Array.isArray(statuses[i]) ? statuses[i] : [statuses[i]];
      return { id, status, ...(reason ? { reason } : {}), updated: `2026-01-0${i + 1}T00:00:00.000Z` };
    }),
    ...extra,
  });
  const D = 'done';
  const C = 'current';
  const P = 'pending';
  const result = (m) => migrateManifest(m).steps.map((s) => `${s.id}:${s.status}`).join(' ');

  const cases = [
    ['understand current', [C, P, P, P, P, P, P, P, P], 'understand:current plan:pending build:pending verify:pending pr:pending followup:pending'],
    ['explore current -> plan current', [D, C, P, P, P, P, P, P, P], 'understand:done plan:current build:pending verify:pending pr:pending followup:pending'],
    ['explore done, plan pending -> plan current', [D, D, P, P, P, P, P, P, P], 'understand:done plan:current build:pending verify:pending pr:pending followup:pending'],
    ['went back to explore with plan done -> plan current', [D, C, D, P, P, P, P, P, P], 'understand:done plan:current build:pending verify:pending pr:pending followup:pending'],
    ['plan current', [D, D, C, P, P, P, P, P, P], 'understand:done plan:current build:pending verify:pending pr:pending followup:pending'],
    ['build current', [D, D, D, C, P, P, P, P, P], 'understand:done plan:done build:current verify:pending pr:pending followup:pending'],
    ['test current -> build current', [D, D, D, D, C, P, P, P, P], 'understand:done plan:done build:current verify:pending pr:pending followup:pending'],
    ['build done, test pending -> build current', [D, D, D, D, P, P, P, P, P], 'understand:done plan:done build:current verify:pending pr:pending followup:pending'],
    ['build and test done, verify current', [D, D, D, D, D, C, P, P, P], 'understand:done plan:done build:done verify:current pr:pending followup:pending'],
    ['review current -> verify current', [D, D, D, D, D, D, C, P, P], 'understand:done plan:done build:done verify:current pr:pending followup:pending'],
    ['verify done, review pending -> verify current', [D, D, D, D, D, D, P, P, P], 'understand:done plan:done build:done verify:current pr:pending followup:pending'],
    ['pr current', [D, D, D, D, D, D, D, C, P], 'understand:done plan:done build:done verify:done pr:current followup:pending'],
    ['followup current', [D, D, D, D, D, D, D, D, C], 'understand:done plan:done build:done verify:done pr:done followup:current'],
    ['test skipped, build done -> build done', [D, D, D, D, ['skipped', 'no tests'], D, D, D, D], 'understand:done plan:done build:done verify:done pr:done followup:done'],
    ['explore skipped, plan done', [D, ['skipped', 'tiny'], D, C, P, P, P, P, P], 'understand:done plan:done build:current verify:pending pr:pending followup:pending'],
    ['plan skipped keeps its reason on plan', [D, D, ['skipped', 'one-liner'], C, P, P, P, P, P], 'understand:done plan:skipped build:current verify:pending pr:pending followup:pending'],
  ];
  for (const [name, statuses, want] of cases) {
    test(name, () => assert.equal(result(old(statuses)), want));
  }

  test('a skip reason stays on the step it belonged to; a retired step\'s reason is dropped', () => {
    const m = migrateManifest(old([D, ['skipped', 'tiny'], ['skipped', 'obvious'], C, P, P, P, P, P]));
    assert.deepEqual(m.steps.find((s) => s.id === 'plan'), { id: 'plan', name: 'Plan', status: 'skipped', reason: 'obvious', updated: '2026-01-03T00:00:00.000Z', mode: 'run' });
    assert.equal(JSON.stringify(m).includes('tiny'), false);
  });

  test('more than one current: the first stays; none left on an open task: the first step not done or skipped becomes current', () => {
    // build current and verify current (after merging nothing is wrong); make two currents via test current + verify current.
    assert.equal(result(old([D, D, D, D, C, C, P, P, P])), 'understand:done plan:done build:current verify:pending pr:pending followup:pending');
    // Nothing current on an open task.
    assert.equal(result(old([D, D, D, D, D, D, D, P, P])), 'understand:done plan:done build:done verify:done pr:current followup:pending');
    // A complete task, and an abandoned one, get no current step.
    const complete = migrateManifest(old([D, D, D, D, D, D, D, D, D], { complete: true }));
    assert.equal(complete.steps.some((s) => s.status === 'current'), false);
    const abandoned = migrateManifest(old([D, D, D, P, P, P, P, P, P], { abandoned: { at: 'x', reason: 'r' } }));
    assert.equal(abandoned.steps.some((s) => s.status === 'current'), false);
  });

  test('answers, followup, checks, task, abandoned, complete and the step log are carried over; version becomes 3; version 3 and 1 are returned as they are', () => {
    const m = old([D, D, D, C, P, P, P, P, P], { step_log: [{ step: 'test', at: 'a', event: 'step' }], sessions: ['s'] });
    const out = migrateManifest(m);
    assert.equal(out.version, 3);
    for (const k of ['answers', 'followup', 'checks', 'task', 'complete', 'step_log', 'sessions']) assert.deepEqual(out[k], m[k], k);
    assert.equal(m.version, 2, 'the input is not changed');
    const v3 = { version: 3, steps: [], task: {} };
    assert.equal(migrateManifest(v3), v3);
    const v1 = { version: 1, stages: [] };
    assert.equal(migrateManifest(v1), v1);
    assert.equal(migrateManifest(null), null);
  });

  test('stage.mjs reads a nine-step task on its mapped step, finishes it as version 3, and the status says six steps', () => {
    const { s, slug } = task();
    const file = path.join(storeOf(dir), 'tasks', slug, 'manifest.json');
    const m = old([D, D, D, D, C, P, P, P, P]);
    m.task = { ...manifestOf(slug).task };
    writeFileSync(file, JSON.stringify(m, null, 2));
    const st = stage(dir, ['status'], s);
    assert.equal(st.code, 0, st.stderr);
    assert.match(st.stdout, /^\[x\] Understand \[understand\]\n\[x\] Plan \[plan\]\n\[>\] Build \[build\]\n\[ \] Verify \[verify\]\n\[ \] Commit & PR \[pr\]\n\[ \] PR follow-up \[followup\]$/m);
    assert.match(st.stdout, /Current step: Build \[build\]/);
    assert.equal(JSON.parse(readFileSync(file, 'utf8')).version, 2, 'reading does not rewrite it');
    assert.equal(step(s, 'verify').code, 0);
    assert.equal(manifestOf(slug).version, 3);
    assert.equal(stage(dir, ['finish'], s).code, 0);
    assert.equal(manifestOf(slug).complete, true);
    assert.equal(stage(dir, ['status', '--all']).code, 0);
  });
});

// ---------- the customizable flow: config.yml `steps:`, per-task step lists ----------

describe('customizable flow', () => {
  const configFile = () => path.join(dir, '.shipline', 'config.yml');
  const rulesFile = () => path.join(dir, RULES);
  // Replaces the shipped `steps:` block of config.yml with `block` (a `steps:` text) while `fn` runs.
  function withSteps(block, fn, { rules } = {}) {
    const cfg = readFileSync(configFile(), 'utf8');
    const rl = readFileSync(rulesFile(), 'utf8');
    const start = cfg.indexOf('\nsteps:');
    const end = cfg.indexOf('  custom: []\n', start) + '  custom: []\n'.length;
    assert.ok(start > 0 && end > start, 'the shipped config.yml has a steps: block');
    writeFileSync(configFile(), cfg.slice(0, start + 1) + block + cfg.slice(end));
    if (rules !== undefined) writeFileSync(rulesFile(), rl + rules);
    try {
      return fn();
    } finally {
      writeFileSync(configFile(), cfg);
      writeFileSync(rulesFile(), rl);
    }
  }
  const DESIGN = 'steps:\n  custom:\n    - id: design-review\n      name: Design review\n      after: plan\n      mode: run\n';

  test('the shipped config.yml has the default steps: key and the manifest of a default task lists names, modes and the passes', () => {
    assert.match(readFileSync(configFile(), 'utf8'), /^steps:\n {2}# .*\n {2}plan_review: off\n/m);
    const { slug } = task();
    const m = manifestOf(slug);
    assert.deepEqual(m.steps.map((s) => s.name), ['Understand', 'Plan', 'Build', 'Verify', 'Commit & PR', 'PR follow-up']);
    assert.ok(m.steps.every((s) => s.mode === 'run' && !s.custom));
    assert.deepEqual(m.passes, { plan_review: { mode: 'off' }, security_review: { mode: 'off' } });
    assert.equal(m.agents, undefined);
  });

  test('start copies the flow into the manifest: custom steps in place with their fields, "n of N", names in the status', () => {
    withSteps(`${DESIGN}      agent: design-agent\n`, () => {
      const { s, slug, r } = task();
      const m = manifestOf(slug);
      assert.deepEqual(m.steps.map((x) => x.id), ['understand', 'plan', 'design-review', 'build', 'verify', 'pr', 'followup']);
      assert.deepEqual(m.steps[2], { id: 'design-review', name: 'Design review', status: 'pending', updated: m.steps[2].updated, custom: true, mode: 'run', document: null, agent: 'design-agent' });
      assert.match(r.stdout, /Current step: Understand \[understand\] \(1 of 7\)/);
      const st = stage(dir, ['status'], s);
      assert.match(st.stdout, /^\[ \] Design review \[design-review\]$/m);
      assert.equal(step(s, 'plan').code, 0);
      assert.match(stage(dir, ['status', '--verbose'], s).stdout, /Current step: Plan \[plan\] \(2 of 7\)/);
    });
  });

  test('a task keeps the flow it started with: editing config.yml afterwards changes nothing for it', () => {
    let started;
    withSteps(DESIGN, () => {
      started = task();
    });
    const m = manifestOf(started.slug);
    assert.equal(m.steps.length, 7);
    const st = stage(dir, ['status', '--verbose'], started.s);
    assert.match(st.stdout, /\(1 of 7\)/);
    assert.match(st.stdout, /Design review \[design-review\]/);
    assert.equal(manifestOf(task().slug).steps.length, 6, 'a new task follows the config as it is now');
  });

  test('moving through a custom step: `step <id>` goes to it, refuses to jump past it while pending, and it can be skipped with a reason', () => {
    withSteps(DESIGN, () => {
      const { s, slug } = task();
      assert.equal(step(s, 'plan').code, 0);
      const jump = step(s, 'build');
      assert.equal(jump.code, 1);
      assert.match(jump.stderr, /design-review is still pending/);
      assert.equal(step(s, 'design-review').code, 0);
      assert.deepEqual(statuses(slug), ['done', 'done', 'current', 'pending', 'pending', 'pending', 'pending']);
      const skip = step(s, 'design-review', '--skip', 'no design change');
      assert.equal(skip.code, 0, skip.stderr);
      assert.deepEqual(statuses(slug), ['done', 'done', 'skipped', 'current', 'pending', 'pending', 'pending']);
      assert.match(step(s, 'nowhere').stderr, /unknown step "nowhere"\. The steps are: understand, plan, design-review, build/);
      assert.match(stage(dir, ['step'], s).stderr, /usage: step <id>.*The steps are: understand, plan, design-review, build, verify, pr, followup\./);
    });
  });

  test('the locks stay: understand can\'t be skipped; a custom step can be skipped; finish skips what is left', () => {
    withSteps(DESIGN, () => {
      const { s, slug } = task();
      const r = step(s, 'understand', '--skip', 'x');
      assert.equal(r.code, 1);
      assert.match(r.stderr, /understand always runs/);
      assert.equal(step(s, 'design-review', '--skip', 'not needed').code, 0);
      assert.equal(manifestOf(slug).steps.find((x) => x.id === 'design-review').status, 'skipped');
      assert.equal(stage(dir, ['finish'], s).code, 0);
      assert.equal(manifestOf(slug).complete, true);
    });
  });

  test('a custom step prints its rules.md section, its agent and the skills that exist; a missing section says so', () => {
    const personal = path.join(dir, '..', `personal-${Date.now()}`);
    mkdirSync(path.join(personal, 'skills', 'house-style'), { recursive: true });
    writeFileSync(path.join(personal, 'skills', 'house-style', 'SKILL.md'), '---\nname: house-style\n---\n');
    mkdirSync(path.join(dir, '.claude', 'skills', 'repo-skill'), { recursive: true });
    writeFileSync(path.join(dir, '.claude', 'skills', 'repo-skill', 'SKILL.md'), '---\nname: repo-skill\n---\n');
    const before = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = personal;
    try {
      withSteps(
        `${DESIGN}      agent: design-agent\n  skills:\n    design-review: [house-style, repo-skill, ghost-skill]\n    plan: [repo-skill]\n`,
        () => {
          const { s } = task();
          const none = step(s, 'plan');
          assert.equal(none.code, 0);
          const file = (root, name) => `\`${path.join(root, 'skills', name, 'SKILL.md')}\``;
          const repoSkill = file(path.join(dir, '.claude'), 'repo-skill');
          assert.ok(none.stdout.includes(`\n\nBefore you start, read these skill files and follow them: ${repoSkill}. Shipline's contract and rules win over a skill.\n\nAgents:\n`), none.stdout);
          const r = step(s, 'design-review');
          assert.match(r.stdout, /Now at Design review\./);
          assert.match(r.stdout, /Current step: Design review \[design-review\] \(3 of 7\)/);
          assert.match(r.stdout, /No guidance written for this step yet: ask the developer what it should do\./);
          assert.match(r.stdout, /Agents:\n {2}- Design review: the agent `design-agent` \(your own agent; don't pass a `model`; if it isn't installed here, do the step yourself\)\./);
          const design = r.stdout.split('\n').find((l) => l.startsWith('  - Design review:'));
          assert.ok(design.includes(`Put this in the agent's prompt: before you start, read these skill files and follow them: ${file(personal, 'house-style')}, ${repoSkill}.`), design);
          assert.ok(!r.stdout.includes('Skills to use at this step'));
          assert.ok(!r.stdout.includes('ghost-skill'));
          assert.ok(!r.stdout.includes('undefined'));
        },
      );
      withSteps(
        DESIGN,
        () => {
          const { s } = task();
          step(s, 'plan');
          const r = step(s, 'design-review');
          assert.match(r.stdout, /Check the mockups against the design system\./);
          assert.ok(!r.stdout.includes('No guidance written'));
        },
        { rules: '\n## Design review\n\nCheck the mockups against the design system.\n\n### Detail\n\nmore\n' },
      );
    } finally {
      if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = before;
      rmSync(personal, { recursive: true, force: true });
      rmSync(path.join(dir, '.claude', 'skills', 'repo-skill'), { recursive: true, force: true });
    }
  });

  test('a step set to ask tells Claude to ask first and to skip with the existing form; the last step finishes instead', () => {
    withSteps('steps:\n  followup: ask\n  custom:\n    - id: changelog\n      name: Changelog\n      after: verify\n      mode: ask\n', () => {
      const { s } = task();
      for (const id of ['plan', 'build', 'verify']) step(s, id);
      const r = step(s, 'changelog');
      assert.match(r.stdout, /This step is set to ask: before doing it, ask the developer with AskUserQuestion: "Do the Changelog step now\?" \(options "Yes" and "Skip it"\)\. On "Skip it", run `node \.shipline\/bin\/stage\.mjs step changelog --skip "Skipped by the developer"`\./);
      step(s, 'pr');
      const f = step(s, 'followup');
      assert.match(f.stdout, /"Do the PR follow-up step now\?"/);
      assert.match(f.stdout, /On "Skip it", run `node \.shipline\/bin\/stage\.mjs finish`\./);
      assert.ok(!/followup --skip/.test(f.stdout), 'the last step has no next step to hand over to');
    });
  });

  test('PR follow-up off: the task has no followup step, pr says to finish, finish works and logs the last step', () => {
    withSteps('steps:\n  followup: off\n', () => {
      const { s, slug } = task();
      assert.deepEqual(manifestOf(slug).steps.map((x) => x.id), ['understand', 'plan', 'build', 'verify', 'pr']);
      for (const id of ['plan', 'build', 'verify']) step(s, id);
      const pr = step(s, 'pr');
      assert.match(pr.stdout, /\(5 of 5\)/);
      assert.match(pr.stdout, /PR follow-up is off: run `node \.shipline\/bin\/stage\.mjs finish` after the PR is open\./);
      assert.match(step(s, 'followup').stderr, /unknown step "followup"\. The steps are: understand, plan, build, verify, pr\./);
      assert.equal(stage(dir, ['finish'], s).code, 0);
      const m = manifestOf(slug);
      assert.equal(m.complete, true);
      assert.equal(m.step_log.at(-1).step, 'pr');
      assert.equal(m.step_log.at(-1).event, 'finish');
    });
  });

  test('an invalid steps: gives the default flow and start prints the errors; the task is still started', () => {
    withSteps('steps:\n  followup: maybe\n  custom:\n    - id: plan\n      name: Dupe\n      after: build\n', () => {
      const { slug, r } = task();
      assert.deepEqual(manifestOf(slug).steps.map((x) => x.id), ['understand', 'plan', 'build', 'verify', 'pr', 'followup']);
      assert.match(r.stdout, /The `steps:` in config\.yml is not valid, so the default flow is used:/);
      assert.match(r.stdout, /steps\.followup: must be run, ask, off/);
      assert.match(r.stdout, /steps\.custom\[0\]\.id: "plan" is reserved/);
    });
  });

  test('Plan review and Security review: nothing when off, the run text when on, the ask text when ask; the agent lines carry the contract', () => {
    const planStdout = (block) => {
      let out;
      withSteps(block, () => {
        const { s } = task();
        out = step(s, 'plan').stdout;
      });
      return out;
    };
    const verifyStdout = (block) => {
      let out;
      withSteps(block, () => {
        const { s } = task();
        step(s, 'plan');
        step(s, 'build');
        out = step(s, 'verify').stdout;
      });
      return out;
    };
    const off = planStdout('steps:\n  plan_review: off\n');
    assert.ok(!/Plan review/.test(off));
    assert.match(off, /Agents:\n(?: {2}- .*\n)* {2}- Plan: .*\n(?: {2}- .*\n)* {2}- QA, writing the test cases after the plan is approved: /);
    const run = planStdout('steps:\n  plan_review: run\n');
    assert.match(run, /Plan review is on: before asking for approval, run up to 3 rounds with the plan review agent listed above\. Give it only the plan path and the brief path, and the skill files its line names \(/);
    assert.ok(!run.includes('nothing else'), 'no text left that keeps the skill files from the reviewer');
    assert.match(run, /Verdict: changes needed \| minor only \| agree/);
    assert.match(run, /- Plan review: the agent `plan-reviewer`, with `model: "opus"`\. Give the agent `\.claude\/skills\/shipline-workflow\/contracts\/plan-review\.md`/);
    const ask = planStdout('steps:\n  plan_review: ask\n  agents:\n    plan_review: my-reviewer\n');
    assert.match(ask, /Plan review is set to ask: ask the developer "Run a plan review before approval\?" \(AskUserQuestion, options "Yes" and "Skip it"\)/);
    assert.match(ask, /- Plan review: the agent `my-reviewer` \(your own agent; don't pass a `model`; if it isn't installed here, use Shipline's `plan-reviewer` instead, with `model: "opus"`\)\. Give the agent `\.claude\/skills\/shipline-workflow\/contracts\/plan-review\.md`/);
    const vOff = verifyStdout('steps:\n  security_review: off\n');
    assert.ok(!/Security review/.test(vOff));
    assert.match(vOff, /- QA, then running the test cases: the agent `qa-bug-hunter`, with `model: "haiku"`\. Give the agent `\.claude\/skills\/shipline-workflow\/contracts\/qa\.md`: its output must follow it\./);
    assert.match(vOff, /- Code review: the agent `reviewer`, with `model: "opus"`\. Give the agent `\.claude\/skills\/shipline-workflow\/contracts\/review\.md`/);
    const vRun = verifyStdout('steps:\n  security_review: run\n  agents:\n    qa: qa-bug-hunter\n');
    assert.match(vRun, /Security review is on: in parallel with QA and the code review/);
    assert.match(vRun, /Verdict: pass \| fail/);
    assert.match(vRun, /accepted-risks\.md/);
    assert.match(vRun, /- QA, then running the test cases: the agent `qa-bug-hunter` \(your own agent; don't pass a `model`; if it isn't installed here, use Shipline's `qa-bug-hunter` instead, with `model: "haiku"`\)/);
    assert.match(vRun, /- Security review: the agent `security-reviewer`, with `model: "opus"`\./);
    const vAsk = verifyStdout('steps:\n  security_review: ask\n');
    assert.match(vAsk, /Security review is set to ask: ask the developer "Run a security review now\?"/);
  });

  test('the passes and role agents are saved in the manifest at start', () => {
    withSteps('steps:\n  plan_review: run\n  security_review: ask\n  agents:\n    plan: my-planner\n    security_review: sec\n', () => {
      const m = manifestOf(task().slug);
      assert.deepEqual(m.passes, { plan_review: { mode: 'run' }, security_review: { mode: 'ask', agent: 'sec' } });
      assert.deepEqual(m.agents, { plan: 'my-planner' });
    });
  });

  test('a version 3 manifest written without names gets them from the built-in steps when read', () => {
    const { s, slug } = task();
    const file = path.join(storeOf(dir), 'tasks', slug, 'manifest.json');
    const m = manifestOf(slug);
    for (const x of m.steps) {
      delete x.name;
      delete x.mode;
    }
    writeFileSync(file, JSON.stringify(m, null, 2));
    const st = stage(dir, ['status'], s);
    assert.match(st.stdout, /^\[>\] Understand \[understand\]$/m);
    assert.match(st.stdout, /^\[ \] Commit & PR \[pr\]$/m);
    assert.equal(step(s, 'plan').code, 0);
    assert.equal(manifestOf(slug).steps[1].name, 'Plan');
  });
});

// ---------- more agents, and a model per agent (4.2.0 plan 4) ----------

describe('agents and models', () => {
  const configFile = () => path.join(dir, '.shipline', 'config.yml');
  const versionFile = () => path.join(dir, '.shipline', 'bin', 'VERSION');
  const agentFile = (name) => path.join(dir, '.claude', 'agents', `${name}.md`);
  const taskDirOf = (slug) => path.join(storeOf(dir), 'tasks', slug);
  // Replaces the shipped `steps:` block of config.yml with `block` while `fn` runs.
  function withSteps(block, fn) {
    const cfg = readFileSync(configFile(), 'utf8');
    const start = cfg.indexOf('\nsteps:');
    const end = cfg.indexOf('  custom: []\n', start) + '  custom: []\n'.length;
    assert.ok(start > 0 && end > start);
    writeFileSync(configFile(), cfg.slice(0, start + 1) + block + cfg.slice(end));
    try {
      return fn();
    } finally {
      writeFileSync(configFile(), cfg);
    }
  }
  // Runs fn with the file `file` replaced by `text` (null: removed); restores it afterwards.
  function withFile(file, text, fn) {
    const before = existsSync(file) ? readFileSync(file) : null;
    if (text === null) rmSync(file, { force: true });
    else writeFileSync(file, text);
    try {
      return fn();
    } finally {
      if (before === null) rmSync(file, { force: true });
      else writeFileSync(file, before);
    }
  }
  // The agent line starting with `label` in a step's output, or null.
  const lineOf = (out, label) => out.split('\n').find((l) => l.startsWith(`  - ${label}`)) || null;
  const at = (s, id) => {
    const r = step(s, id);
    assert.equal(r.code, 0, r.stderr);
    return r.stdout;
  };
  // A task moved to `id`.
  function outAt(id) {
    const { s } = task();
    for (const x of ['plan', 'build', 'verify', 'pr']) {
      const out = at(s, x);
      if (x === id) return out;
    }
    throw new Error(id);
  }

  test('with nothing changed, every agent line prints the default model of its role', () => {
    const plan = outAt('plan');
    assert.match(lineOf(plan, 'Debugging'), /the agent `debugger`, with `model: "sonnet"`\. Give the agent `\.claude\/skills\/shipline-workflow\/contracts\/debug\.md`/);
    assert.match(lineOf(plan, 'Research'), /the agent `researcher`, with `model: "sonnet"`\./);
    assert.match(lineOf(plan, 'Plan:'), /the agent `planner`, with `model: "opus"`\./);
    assert.match(lineOf(plan, 'QA, writing'), /the agent `qa-bug-hunter`, with `model: "opus"`\./);
    assert.match(lineOf(plan, 'Wireframes'), /no agent is installed here/, 'the UI agent is installed only with a UI');
    const build = outAt('build');
    assert.match(lineOf(build, 'Build'), /the agent `builder`, with `model: "sonnet"`\./);
    assert.match(lineOf(build, 'Docs'), /the agent `docs-writer`, with `model: "sonnet"`\. Give the agent `\.claude\/skills\/shipline-workflow\/contracts\/docs\.md`/);
    const verify = outAt('verify');
    assert.match(lineOf(verify, 'QA, first matching'), /the agent `qa-bug-hunter`, with `model: "sonnet"`\./);
    assert.match(lineOf(verify, 'QA, then running'), /the agent `qa-bug-hunter`, with `model: "haiku"`\./);
    assert.match(lineOf(verify, 'Code review'), /the agent `reviewer`, with `model: "opus"`\./);
    assert.equal(lineOf(verify, 'Security review'), null, 'off by default');
  });

  test('matching the cases has a model of its own: your choice, your own agent, and a task made before the key existed', () => {
    const matching = (s) => {
      for (const x of ['plan', 'build']) at(s, x);
      return lineOf(at(s, 'verify'), 'QA, first matching');
    };
    withSteps('steps:\n  models:\n    qa_match: opus\n', () => assert.match(matching(task().s), /the agent `qa-bug-hunter`, with `model: "opus"`/));
    withSteps('steps:\n  agents:\n    qa: my-qa\n', () => assert.match(matching(task().s), /the agent `my-qa` \(your own agent; don't pass a `model`;/));
    // An older open task: other choices saved, no qa_match.
    withSteps('steps:\n  models:\n    qa_write: haiku\n', () => {
      const t = task();
      assert.deepEqual(manifestOf(t.slug).models, { qa_write: 'haiku' });
      assert.match(matching(t.s), /with `model: "sonnet"`/);
    });
  });

  test('the plan, build and verify lines say when each new agent runs', () => {
    const plan = outAt('plan');
    assert.match(lineOf(plan, 'Debugging'), /^ {2}- Debugging \(only for a fix task that is not a small change with an obvious cause; before the plan is drafted\):/);
    assert.match(lineOf(plan, 'Research'), /^ {2}- Research \(only when the plan depends on an outside fact the repo can't answer; one question per agent\):/);
    assert.match(lineOf(outAt('build'), 'Docs'), /^ {2}- Docs \(only when the change affects something documented: after the builder returns, before Verify\):/);
  });

  test('a model picked in config.yml is printed for the next new task and saved in its manifest; an open task keeps its own', () => {
    const open = task();
    const before = at(open.s, 'plan');
    withSteps('steps:\n  models:\n    build: opus\n    qa_run: chat\n    docs: haiku\n    plan: sonnet\n', () => {
      const t = task();
      assert.deepEqual(manifestOf(t.slug).models, { plan: 'sonnet', build: 'opus', docs: 'haiku', qa_run: 'chat' });
      assert.match(lineOf(at(t.s, 'plan'), 'Plan:'), /with `model: "sonnet"`/);
      const build = at(t.s, 'build');
      assert.match(lineOf(build, 'Build'), /with `model: "opus"`/);
      assert.match(lineOf(build, 'Docs'), /with `model: "haiku"`/);
      assert.match(lineOf(at(t.s, 'verify'), 'QA, then running'), /the agent `qa-bug-hunter`, with `model` set to the family this chat runs on\./);
      // The task that was open before the change keeps the defaults.
      assert.equal(manifestOf(open.slug).models, undefined);
      assert.match(lineOf(step(open.s, 'build').stdout, 'Build'), /with `model: "sonnet"`/);
    });
    assert.match(before, /the agent `planner`, with `model: "opus"`/);
  });

  test('a manifest without models (started by an earlier build) uses the defaults', () => {
    const { s, slug } = task();
    const file = path.join(taskDirOf(slug), 'manifest.json');
    const m = manifestOf(slug);
    assert.equal(m.models, undefined);
    writeFileSync(file, JSON.stringify({ ...m, models: 'junk' }, null, 2));
    assert.match(lineOf(at(s, 'plan'), 'Plan:'), /with `model: "opus"`/, 'a malformed models is ignored');
  });

  test("your own agent runs on the model in its own file unless one is picked; the fallback uses the explicit value, else Shipline's default", () => {
    withSteps('steps:\n  agents:\n    build: my-builder\n    docs: my-docs\n  models:\n    docs: haiku\n', () => {
      const t = task();
      at(t.s, 'plan');
      const build = at(t.s, 'build');
      assert.match(lineOf(build, 'Build'), /the agent `my-builder` \(your own agent; don't pass a `model`; if it isn't installed here, use Shipline's `builder` instead, with `model: "sonnet"`\)\./);
      assert.match(lineOf(build, 'Docs'), /the agent `my-docs` \(your own agent; with `model: "haiku"`; if it isn't installed here, use Shipline's `docs-writer` instead, with `model: "haiku"`\)\./);
    });
  });

  test("a built-in role set to another Shipline agent gets the role's default model", () => {
    withSteps('steps:\n  agents:\n    build: shipline:planner\n', () => {
      const t = task();
      at(t.s, 'plan');
      assert.match(lineOf(at(t.s, 'build'), 'Build'), /the agent `planner`, with `model: "sonnet"`/);
    });
  });

  test('a custom step passes no default model, only its own choice', () => {
    withSteps('steps:\n  custom:\n    - id: design-review\n      name: Design review\n      after: plan\n      mode: run\n      agent: design-agent\n      model: haiku\n    - id: audit\n      name: Audit\n      after: plan\n      mode: run\n      agent: shipline:reviewer\n', () => {
      const t = task();
      const out = at(t.s, 'plan');
      assert.equal(lineOf(out, 'Design review'), null, 'a custom step prints its own line when it is current');
      assert.deepEqual(manifestOf(t.slug).steps.filter((x) => x.custom).map((x) => [x.id, x.model]), [['design-review', 'haiku'], ['audit', undefined]]);
      assert.match(lineOf(at(t.s, 'design-review'), 'Design review'), /the agent `design-agent` \(your own agent; with `model: "haiku"`; if it isn't installed here, do the step yourself\)\./);
      assert.match(lineOf(at(t.s, 'audit'), 'Audit'), /the agent `reviewer`, don't pass a `model`\./);
    });
  });

  test('a team that edited a Shipline agent keeps its own model: no default is passed, an explicit choice is', () => {
    const file = agentFile('builder');
    const text = readFileSync(file, 'utf8');
    withFile(file, `${text}\nTeam addition.\n`, () => {
      const t = task();
      at(t.s, 'plan');
      assert.match(lineOf(at(t.s, 'build'), 'Build'), /the agent `builder` \(edited by this team\), don't pass a `model`\./);
      withSteps('steps:\n  models:\n    build: opus\n', () => {
        const u = task();
        at(u.s, 'plan');
        assert.match(lineOf(at(u.s, 'build'), 'Build'), /the agent `builder` \(edited by this team\), with `model: "opus"`\./);
      });
    });
    // Back to the shipped file: Shipline's again.
    const t = task();
    at(t.s, 'plan');
    assert.match(lineOf(at(t.s, 'build'), 'Build'), /the agent `builder`, with `model: "sonnet"`/);
  });

  test("a repo's own agent with a Shipline name (kept at install: listed as excluded) is named as the repo's own, with no default model", () => {
    const version = JSON.parse(readFileSync(versionFile(), 'utf8'));
    const rel = '.claude/agents/builder.md';
    const own = { ...version, files: Object.fromEntries(Object.entries(version.files).filter(([p]) => p !== rel)), excluded: [rel] };
    withFile(versionFile(), JSON.stringify(own), () => {
      const t = task();
      at(t.s, 'plan');
      const line = lineOf(at(t.s, 'build'), 'Build');
      assert.match(line, /the agent `builder` \(this repo's own agent\), don't pass a `model`\.$/);
    });
    // Listed in `excluded` while the file is also in `files`: still the repo's own.
    withFile(versionFile(), JSON.stringify({ ...version, excluded: [rel] }), () => {
      const t = task();
      at(t.s, 'plan');
      assert.match(lineOf(at(t.s, 'build'), 'Build'), /\(this repo's own agent\)/);
    });
  });

  test('an older install (no VERSION, or one without a files record) keeps the check that the file exists: the default model applies', () => {
    const version = JSON.parse(readFileSync(versionFile(), 'utf8'));
    for (const text of [null, '{not json', JSON.stringify({ package: '3.0.0' })]) {
      withFile(versionFile(), text, () => {
        const t = task();
        at(t.s, 'plan');
        assert.match(lineOf(at(t.s, 'build'), 'Build'), /the agent `builder`, with `model: "sonnet"`\./, String(text));
      });
    }
    assert.ok(version.files['.claude/agents/builder.md'], 'a normal install lists the agent with its hash');
    const t = task();
    at(t.s, 'plan');
    assert.match(lineOf(at(t.s, 'build'), 'Build'), /the agent `builder`, with `model: "sonnet"`\./, 'a normal install gets the default models');
  });

  test('an agent Shipline ships that is not installed is "do it yourself"; research says to list an unchecked assumption instead', () => {
    withFile(agentFile('docs-writer'), null, () => {
      withFile(agentFile('researcher'), null, () => {
        const t = task();
        const plan = at(t.s, 'plan');
        assert.match(lineOf(plan, 'Research'), /no agent is installed here for this; don't research it yourself from raw web pages: list the point as an unchecked assumption, or ask the developer\./);
        assert.match(lineOf(at(t.s, 'build'), 'Docs'), /no agent is installed here for this; do it yourself \(follow `\.claude\/skills\/shipline-workflow\/contracts\/docs\.md`\)\./);
      });
    });
  });

  test("the research line hands over its contract as text (the agent can't open files); your own research agent too, and its tools are noted", () => {
    const plan = outAt('plan');
    const line = lineOf(plan, 'Research');
    assert.match(line, /Read `\.claude\/skills\/shipline-workflow\/contracts\/research\.md` yourself and put its rules in the agent's prompt: the agent can't open files\./);
    assert.doesNotMatch(line, /Give the agent/);
    assert.doesNotMatch(line, /own tools apply/, "Shipline's researcher has only web tools");
    withSteps('steps:\n  agents:\n    research: my-research\n', () => {
      const t = task();
      const own = lineOf(at(t.s, 'plan'), 'Research');
      assert.match(own, /the agent `my-research` \(your own agent; don't pass a `model`; if it isn't installed here, use Shipline's `researcher` instead, with `model: "sonnet"`\)\. Its own tools apply, so it may be able to read the project: the question must hold nothing private\. Read `\.claude\/skills\/shipline-workflow\/contracts\/research\.md` yourself/);
    });
    // A repo's own agent that has the name `researcher`: its own tools apply too.
    const version = JSON.parse(readFileSync(versionFile(), 'utf8'));
    const rel = '.claude/agents/researcher.md';
    withFile(versionFile(), JSON.stringify({ ...version, files: Object.fromEntries(Object.entries(version.files).filter(([p]) => p !== rel)), excluded: [rel] }), () => {
      const t = task();
      assert.match(lineOf(at(t.s, 'plan'), 'Research'), /\(this repo's own agent\), don't pass a `model`\. Its own tools apply/);
    });
  });

  test('Plan review prints the rounds text; Security review the verdict, the shared rounds and the accepted-findings rule', () => {
    withSteps('steps:\n  plan_review: run\n  security_review: run\n', () => {
      const t = task();
      const plan = at(t.s, 'plan');
      assert.match(plan, /run up to 3 rounds with the plan review agent listed above/);
      assert.match(plan, /SendMessage/);
      assert.match(plan, /Stop on `minor only` \(fix those yourself\) or `agree`, or after round 3/);
      assert.doesNotMatch(plan, /One pass, no loop/);
      at(t.s, 'build');
      const verify = at(t.s, 'verify');
      assert.match(verify, /ending in `Verdict: pass \| fail`|returns a table ending in `Verdict: pass \| fail`/);
      assert.match(verify, /shares the 3-round limit and the question after round 3 with QA/);
      assert.match(verify, /write each one \(finding, severity, reason\) to `accepted-risks\.md` in the task folder/);
    });
  });

  test('at the pr step, accepted-risks.md in the task folder adds the line that keeps it out of the commits and the PR', () => {
    const { s, slug } = task();
    for (const x of ['plan', 'build', 'verify']) at(s, x);
    assert.doesNotMatch(at(s, 'pr'), /Accepted security findings are in/);
    writeFileSync(path.join(taskDirOf(slug), 'accepted-risks.md'), '# Accepted\n\n- finding, major, reason\n');
    const pr = stage(dir, ['status', '--verbose'], s).stdout;
    assert.match(pr, /Accepted security findings are in accepted-risks\.md\. Don't mention them in commits or the pull request unless the developer asks\./);
  });
});

// ---------- skills and the worker of each checkpoint (4.2.0 plan 5) ----------

describe('skills per worker', () => {
  const configFile = () => path.join(dir, '.shipline', 'config.yml');
  let personal; // this describe's CLAUDE_CONFIG_DIR: never the real ~/.claude
  let savedConfigDir;
  const made = []; // repo files to remove at the end

  const skill = (root, name) => {
    const file = path.join(root, 'skills', name, 'SKILL.md');
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, `---\nname: ${name}\n---\n`);
    return file;
  };
  const agent = (root, name, tools) => {
    const file = path.join(root, 'agents', `${name}.md`);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, `---\nname: ${name}\ndescription: d\n${tools}---\n\nText.\n`);
    return file;
  };
  const personalPath = (name) => path.join(personal, 'skills', name, 'SKILL.md');
  const repoPath = (name) => path.join(dir, '.claude', 'skills', name, 'SKILL.md');
  const reads = (...files) => `ead these skill files and follow them: ${files.map((f) => `\`${f}\``).join(', ')}.`;
  const forAgent = (...files) => `Put this in the agent's prompt: before you start, r${reads(...files)}`;
  const forClaude = (...files) => `Before you start, r${reads(...files)}`;
  const LEFT_OUT = "(its skills are left out: this agent can't read files)";

  before(() => {
    savedConfigDir = process.env.CLAUDE_CONFIG_DIR;
    personal = path.join(dir, '..', `workers-${process.pid}-${Date.now()}`);
    process.env.CLAUDE_CONFIG_DIR = personal;
    for (const n of ['interview', 'planning', 'building', 'testing', 'reviewing', 'securing', 'documenting', 'shared', 'shipping', 'plan-checks', 'both']) skill(personal, n);
    for (const n of ['repo-only', 'both']) {
      skill(path.join(dir, '.claude'), n);
      made.push(path.join(dir, '.claude', 'skills', n));
    }
  });
  after(() => {
    if (savedConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = savedConfigDir;
    rmSync(personal, { recursive: true, force: true });
    for (const f of made) rmSync(f, { recursive: true, force: true });
  });

  function withSteps(block, fn) {
    const cfg = readFileSync(configFile(), 'utf8');
    const start = cfg.indexOf('\nsteps:');
    const end = cfg.indexOf('  custom: []\n', start) + '  custom: []\n'.length;
    assert.ok(start > 0 && end > start);
    writeFileSync(configFile(), cfg.slice(0, start + 1) + block + cfg.slice(end));
    try {
      return fn();
    } finally {
      writeFileSync(configFile(), cfg);
    }
  }
  const at = (s, id) => {
    const r = step(s, id);
    assert.equal(r.code, 0, r.stderr);
    return r.stdout;
  };
  const lineOf = (out, label) => out.split('\n').find((l) => l.startsWith(`  - ${label}`)) || null;
  // Claude's own line, not the agents' lines.
  const claudeLine = (out) => out.split('\n').find((l) => l.startsWith('Before you start, read these skill files')) || null;
  // Every step's output for a new task with `block` as its steps: { understand, plan, build, ... }.
  const outputs = (block) =>
    withSteps(block, () => {
      const { s, slug, r } = task();
      const out = { understand: r.stdout };
      for (const x of manifestOf(slug).steps.slice(1)) out[x.id] = at(s, x.id);
      return out;
    });
  const CUSTOM = (extra = '') => `  custom:\n    - id: design-review\n      name: Design review\n      after: plan\n      mode: run\n${extra}`;

  test('with no settings changed the agents and models are the same as before, and no skill line is printed', () => {
    const out = outputs('steps:\n');
    const C = '`.claude/skills/shipline-workflow/contracts';
    const gets = (f) => ` Give the agent ${C}/${f}.md\`: its output must follow it.`;
    const agents = (text) => text.slice(text.indexOf('\nAgents:\n') + 1).split('\n').slice(1).filter((l) => l.startsWith('  - '));
    assert.deepEqual(agents(out.plan), [
      `  - Debugging (only for a fix task that is not a small change with an obvious cause; before the plan is drafted): the agent \`debugger\`, with \`model: "sonnet"\`.${gets('debug')}`,
      `  - Research (only when the plan depends on an outside fact the repo can't answer; one question per agent): the agent \`researcher\`, with \`model: "sonnet"\`. Read ${C}/research.md\` yourself and put its rules in the agent's prompt: the agent can't open files.`,
      `  - Plan: the agent \`planner\`, with \`model: "opus"\`.${gets('plan')}`,
      '  - Wireframes (UI-affecting work only): no agent is installed here for this; do it yourself.',
      `  - QA, writing the test cases after the plan is approved: the agent \`qa-bug-hunter\`, with \`model: "opus"\`.${gets('qa')}`,
    ]);
    assert.match(lineOf(out.build, 'Build'), /the agent `builder`, with `model: "sonnet"`\.$/);
    assert.ok(lineOf(out.build, 'Docs').endsWith(`the agent \`docs-writer\`, with \`model: "sonnet"\`.${gets('docs')}`));
    assert.ok(lineOf(out.verify, 'QA, first').endsWith(`the agent \`qa-bug-hunter\`, with \`model: "sonnet"\`.${gets('qa')}`));
    assert.ok(lineOf(out.verify, 'QA, then').endsWith(`the agent \`qa-bug-hunter\`, with \`model: "haiku"\`.${gets('qa')}`));
    assert.ok(lineOf(out.verify, 'Code review').endsWith(`the agent \`reviewer\`, with \`model: "opus"\`.${gets('review')}`));
    for (const [id, text] of Object.entries(out)) assert.ok(!text.includes('ead these skill files and follow them: `'), id);
  });

  test('the manifest saves the skills by worker', () => {
    withSteps('steps:\n  skills:\n    plan: [interview]\n    planner: [planning]\n    verify: [testing]\n', () => {
      assert.deepEqual(manifestOf(task().slug).skills, { plan: ['interview'], planner: ['planning'], qa: ['testing'], reviewer: ['testing'] });
    });
    assert.deepEqual(manifestOf(task().slug).skills, {});
  });

  test("Plan: Claude's skills are a line before the agents, the Planner's are on its own line, the plan reviewer's on its", () => {
    const { plan } = outputs('steps:\n  plan_review: run\n  skills:\n    plan: [interview, shared]\n    planner: [planning]\n    plan_review: [plan-checks]\n');
    assert.ok(claudeLine(plan).startsWith(forClaude(personalPath('interview'), personalPath('shared'))), claudeLine(plan));
    assert.ok(plan.indexOf(claudeLine(plan)) < plan.indexOf('\nAgents:\n'), 'before the agent lines');
    const planner = lineOf(plan, 'Plan:');
    assert.ok(planner.includes(forAgent(personalPath('planning'))), planner);
    assert.ok(planner.endsWith("Shipline's contract and rules win over a skill."), planner);
    assert.ok(!planner.includes('interview'));
    assert.ok(lineOf(plan, 'Plan review').includes(forAgent(personalPath('plan-checks'))));
    for (const label of ['Debugging', 'Research', 'QA, writing']) assert.ok(!lineOf(plan, label).includes('skill files'), label);
    assert.ok(!plan.includes('nothing else'));
  });

  test("Build: a skill chosen for Build is on the builder's line, not Claude's and not the docs writer's", () => {
    const { build } = outputs('steps:\n  skills:\n    build: [building]\n    docs: [documenting]\n');
    assert.ok(lineOf(build, 'Build').includes(forAgent(personalPath('building'))), lineOf(build, 'Build'));
    assert.ok(!lineOf(build, 'Build').includes('documenting'));
    assert.ok(lineOf(build, 'Docs').includes(forAgent(personalPath('documenting'))));
    assert.equal(claudeLine(build), null);
  });

  test('QA gets its skills in all three calls; one chosen for the reviewer is not on them', () => {
    const { plan, verify } = outputs('steps:\n  security_review: run\n  skills:\n    qa: [testing]\n    reviewer: [reviewing]\n    security_review: [securing]\n');
    for (const line of [lineOf(plan, 'QA, writing'), lineOf(verify, 'QA, first'), lineOf(verify, 'QA, then')]) {
      assert.ok(line.includes(forAgent(personalPath('testing'))), line);
      assert.ok(!line.includes('reviewing'), line);
    }
    assert.ok(lineOf(verify, 'Code review').includes(forAgent(personalPath('reviewing'))));
    assert.ok(!lineOf(verify, 'Code review').includes(personalPath('testing')));
    assert.ok(lineOf(verify, 'Security review').includes(forAgent(personalPath('securing'))));
    assert.equal(claudeLine(verify), null);
  });

  test('the old key verify reaches QA and the reviewer', () => {
    const { verify } = outputs('steps:\n  skills:\n    verify: [testing]\n');
    for (const label of ['QA, first', 'QA, then', 'Code review']) assert.ok(lineOf(verify, label).includes(forAgent(personalPath('testing'))), label);
  });

  test('Understand, Commit & PR and PR follow-up: the skills are for Claude', () => {
    const out = outputs('steps:\n  skills:\n    understand: [shared]\n    pr: [shipping]\n    followup: [shared, shipping]\n');
    assert.ok(claudeLine(out.understand).startsWith(forClaude(personalPath('shared'))));
    assert.ok(claudeLine(out.pr).startsWith(forClaude(personalPath('shipping'))));
    assert.ok(claudeLine(out.followup).startsWith(forClaude(personalPath('shared'), personalPath('shipping'))));
    assert.equal(claudeLine(out.build), null);
  });

  test('chat at Plan and Build: Claude does it, follows the contract, and gets the skills of both plan and planner', () => {
    const { plan, build } = outputs('steps:\n  agents:\n    plan: chat\n    build: chat\n  skills:\n    plan: [interview, shared]\n    planner: [shared, planning]\n    build: [building]\n');
    assert.equal(lineOf(plan, 'Plan:'), '  - Plan: Claude does this in the chat: do it yourself (follow `.claude/skills/shipline-workflow/contracts/plan.md`).');
    assert.ok(claudeLine(plan).startsWith(forClaude(personalPath('interview'), personalPath('shared'), personalPath('planning'))), claudeLine(plan));
    assert.equal(lineOf(build, 'Build'), '  - Build: Claude does this in the chat: do it yourself.');
    assert.ok(claudeLine(build).startsWith(forClaude(personalPath('building'))));
  });

  test('a custom step: its skills are on its agent\'s line, or for Claude when it has no agent', () => {
    const skills = '  skills:\n    design-review: [shared, repo-only]\n';
    const own = outputs(`steps:\n${skills}${CUSTOM('      agent: design-agent\n')}`)['design-review'];
    assert.ok(lineOf(own, 'Design review').includes(forAgent(personalPath('shared'), repoPath('repo-only'))), own);
    assert.equal(claudeLine(own), null);
    const claude = outputs(`steps:\n${skills}${CUSTOM()}`)['design-review'];
    assert.ok(claudeLine(claude).startsWith(forClaude(personalPath('shared'), repoPath('repo-only'))));
    assert.equal(lineOf(claude, 'Design review'), null);
  });

  test('a Shipline agent that is not installed: Claude does the work, so the line tells Claude to read the skills', () => {
    const file = path.join(dir, '.claude', 'agents', 'docs-writer.md');
    const text = readFileSync(file);
    rmSync(file);
    try {
      const line = lineOf(outputs('steps:\n  skills:\n    docs: [documenting]\n').build, 'Docs');
      assert.match(line, /no agent is installed here for this; do it yourself/);
      assert.ok(line.includes(forClaude(personalPath('documenting'))), line);
      assert.ok(!line.includes("Put this in the agent's prompt"), line);
    } finally {
      writeFileSync(file, text);
    }
  });

  test("your own agent, which can't be checked: the agent wording, and Claude reads them if it does the work itself", () => {
    const line = lineOf(outputs('steps:\n  agents:\n    build: my-builder\n  skills:\n    build: [building]\n').build, 'Build');
    assert.ok(line.includes(forAgent(personalPath('building'))), line);
    assert.ok(line.endsWith('If you do it yourself instead, read them yourself.'), line);
    const none = lineOf(outputs('steps:\n  agents:\n    build: my-builder\n').build, 'Build');
    assert.ok(!none.includes('read them yourself'), 'only when it has skills');
  });

  test('an agent without the Read tool gets no skills, and the line says so', () => {
    agent(personal, 'no-read', 'tools: Bash, WebSearch\n');
    agent(personal, 'no-read-list', 'tools:\n  - Bash\n  - Grep\nmodel: opus\n');
    agent(personal, 'reads-list', 'tools:\n  - Bash\n  - Read\n');
    agent(personal, 'reads', 'tools: Bash, Read\n');
    agent(personal, 'all-tools', '');
    const lineFor = (name) => lineOf(outputs(`steps:\n  agents:\n    build: ${name}\n  skills:\n    build: [building]\n`).build, 'Build');
    for (const name of ['no-read', 'no-read-list']) {
      const line = lineFor(name);
      assert.ok(line.endsWith(LEFT_OUT), line);
      assert.ok(!line.includes('building'), line);
    }
    for (const name of ['reads', 'reads-list', 'all-tools', 'not-installed']) assert.ok(lineFor(name).includes(forAgent(personalPath('building'))), name);
  });

  test('the researcher at a custom checkpoint gets no skills either: it has only web tools', () => {
    const out = outputs(`steps:\n  skills:\n    design-review: [shared]\n${CUSTOM('      agent: shipline:researcher\n')}`)['design-review'];
    assert.match(lineOf(out, 'Design review'), /the agent `researcher`/);
    assert.ok(lineOf(out, 'Design review').endsWith(LEFT_OUT), lineOf(out, 'Design review'));
    assert.ok(!out.includes(personalPath('shared')));
  });

  test("an agent in both places: the project's file decides whether it can read", () => {
    agent(personal, 'twice', 'tools: Read\n');
    const file = agent(path.join(dir, '.claude'), 'twice', 'tools: Bash\n');
    const line = () => lineOf(outputs('steps:\n  agents:\n    build: twice\n  skills:\n    build: [building]\n').build, 'Build');
    try {
      assert.ok(line().endsWith(LEFT_OUT));
    } finally {
      rmSync(file);
    }
    assert.ok(line().includes(forAgent(personalPath('building'))), "without the project's file the personal one counts");
  });

  test('a skill in both places is the personal one; a repo skill is used when there is no personal one; a missing one is left out', () => {
    const { build } = outputs('steps:\n  skills:\n    build: [both, repo-only, ghost]\n');
    assert.ok(lineOf(build, 'Build').includes(forAgent(personalPath('both'), repoPath('repo-only'))), lineOf(build, 'Build'));
    assert.ok(!build.includes(repoPath('both')), "a repo can't replace a chosen personal skill");
    assert.ok(!build.includes('ghost'));
    const gone = lineOf(outputs('steps:\n  skills:\n    build: [ghost]\n').build, 'Build');
    assert.ok(!gone.includes('skill'), gone);
  });

  test("a task started before manifest.skills: its steps' skills go to Claude, the Builder, QA and the reviewer, and the custom step's agent", () => {
    withSteps(`steps:\n${CUSTOM('      agent: design-agent\n')}`, () => {
      const { s, slug } = task();
      const m = manifestOf(slug);
      delete m.skills;
      const by = { understand: 'shared', plan: 'interview', 'design-review': 'planning', build: 'building', verify: 'testing', pr: 'shipping', followup: 'shared' };
      for (const x of m.steps) x.skills = [by[x.id]];
      writeFileSync(path.join(storeOf(dir), 'tasks', slug, 'manifest.json'), JSON.stringify(m, null, 2));
      assert.ok(claudeLine(stage(dir, ['status', '--verbose'], s).stdout).startsWith(forClaude(personalPath('shared'))));
      const plan = at(s, 'plan');
      assert.ok(claudeLine(plan).startsWith(forClaude(personalPath('interview'))));
      assert.ok(!lineOf(plan, 'Plan:').includes('skill files'), 'the Planner had none');
      assert.ok(!lineOf(plan, 'QA, writing').includes('interview'));
      assert.ok(lineOf(at(s, 'design-review'), 'Design review').includes(forAgent(personalPath('planning'))));
      const build = at(s, 'build');
      assert.ok(lineOf(build, 'Build').includes(forAgent(personalPath('building'))));
      assert.equal(claudeLine(build), null);
      const verify = at(s, 'verify');
      for (const label of ['QA, first', 'QA, then', 'Code review']) assert.ok(lineOf(verify, label).includes(forAgent(personalPath('testing'))), label);
      assert.ok(claudeLine(at(s, 'pr')).startsWith(forClaude(personalPath('shipping'))));
    });
  });

  test('a name in a manifest that is a path is ignored', () => {
    const { s, slug } = task();
    const m = manifestOf(slug);
    m.skills = { build: ['../skills/building', 'building'] };
    writeFileSync(path.join(storeOf(dir), 'tasks', slug, 'manifest.json'), JSON.stringify(m, null, 2));
    at(s, 'plan');
    assert.ok(lineOf(at(s, 'build'), 'Build').includes(forAgent(personalPath('building'))));
  });
});
