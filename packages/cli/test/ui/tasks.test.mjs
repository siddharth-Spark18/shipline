// Plan item 45, Tasks (Goals 6 and 7): GET /api/tasks, SSE `tasks` updates from the watcher, and /api/file.
// Phase 1: tasks live in the store ($SHIPLINE_HOME/projects/<encoded>/tasks/), Task.dir is the absolute store
// path, /api/file accepts absolute paths inside the store's tasks/ (anything absolute outside the repo and the
// store is 400 bad-path). (1.0 dropped the pre-store interface-2 layout: every 1.x repo keeps its tasks in the store.)
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { git, hook, makeRepo, removeDir, runInit, stage, storeOf, tmpDir } from '../helpers.mjs';
import { api, openEvents, sleep, startUi } from './helpers.mjs';
import {
  branchChangesOf,
  changeStatus,
  clearDiffStatCache,
  collectChanges,
  isSecretFile,
  parseNameStatusZ,
  parseNumstatZ,
  parseStatusZ,
} from '../../src/ui/tasks.mjs';

let TASK; // the absolute store path of the first task
let dir;
let outside;
let ui;
let ev;

// rel is repo-relative, or absolute (a store path).
const write = (rel, text) => {
  const abs = path.resolve(dir, rel);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, text);
};
const file = (p, mode = 'content') => api(ui, 'GET', `/api/file?path=${encodeURIComponent(p)}&mode=${mode}`);

// Resolves once no event has arrived for `ms`.
async function quiet(ms = 600, limit = 5000) {
  const start = Date.now();
  for (;;) {
    const n = ev.events.length;
    await sleep(ms);
    if (ev.events.length === n || Date.now() - start > limit) return;
  }
}

before(async () => {
  dir = makeRepo({ commitInit: true });
  outside = tmpDir();
  writeFileSync(path.join(outside, 'secret.txt'), 'outside the repo\n');
  TASK = path.join(storeOf(dir), 'tasks', 'add-export');
  ui = await startUi(dir);
  ev = await openEvents(ui);
  const r = stage(dir, ['start', '--title', 'Add export'], 's1');
  assert.equal(r.code, 0, r.stderr);
});

after(async () => {
  if (ev) ev.close();
  if (ui) await ui.close();
  removeDir(dir);
  removeDir(outside);
});

describe('GET /api/tasks', () => {
  test('lists the open task with its type, the six steps, the answers, its files, and the changes', async () => {
    const r = await api(ui, 'GET', '/api/tasks');
    assert.equal(r.status, 200);
    assert.equal(r.json.configError, undefined);
    assert.equal(r.json.tasks.length, 1);
    const t = r.json.tasks[0];
    assert.equal(t.dir, TASK);
    assert.equal(t.slug, 'add-export');
    assert.equal(t.title, 'Add export');
    assert.equal(t.type, 'feat');
    assert.equal(t.branch, 'feat/add-export');
    assert.equal(t.workflow, undefined);
    assert.equal(t.stages, undefined);
    assert.deepEqual(t.steps[0], { id: 'understand', name: 'Understand', status: 'current', document: 'brief.md' });
    assert.deepEqual(t.steps.map((s) => s.id), ['understand', 'plan', 'build', 'verify', 'pr', 'followup']);
    assert.deepEqual(t.steps.map((s) => s.name), ['Understand', 'Plan', 'Build', 'Verify', 'Commit & PR', 'PR follow-up']);
    assert.deepEqual(t.steps.map((s) => s.document), ['brief.md', 'plan.md', null, 'verification.md', null, null]);
    assert.equal(t.testCases, null, 'no test-cases.json yet');
    assert.deepEqual(t.answers, {});
    assert.deepEqual(t.files, []); // manifest.json is Shipline's own state, not listed
    assert.equal(t.legacy, undefined);
    // The task lives in the store, so starting it changes nothing in the repo (success criterion 2).
    assert.deepEqual(r.json.changes, []);
    assert.equal(git(dir, 'status', '--porcelain', '--untracked-files=all'), '');
  });

  test('a task with a custom step: the view carries its name, custom mark, ask mode, agent, skills and the passes it started with', async () => {
    const cfgFile = path.join(dir, '.shipline', 'config.yml');
    const cfg = readFileSync(cfgFile, 'utf8');
    const start = cfg.indexOf('\nsteps:') + 1;
    const end = cfg.indexOf('  custom: []\n', start) + '  custom: []\n'.length;
    writeFileSync(
      cfgFile,
      `${cfg.slice(0, start)}steps:\n  plan_review: run\n  security_review: ask\n  agents:\n    security_review: sec-agent\n  skills:\n    design-review: [house-style]\n  custom:\n    - id: design-review\n      name: Design review\n      after: plan\n      mode: ask\n      agent: design-agent\n${cfg.slice(end)}`,
    );
    try {
      assert.equal(stage(dir, ['start', '--title', 'Custom flow'], 's-custom').code, 0);
    } finally {
      writeFileSync(cfgFile, cfg);
    }
    const r = await api(ui, 'GET', '/api/tasks');
    const t = r.json.tasks.find((x) => x.slug === 'custom-flow');
    assert.deepEqual(t.steps.map((s) => s.id), ['understand', 'plan', 'design-review', 'build', 'verify', 'pr', 'followup']);
    assert.deepEqual(t.steps[2], { id: 'design-review', name: 'Design review', status: 'pending', document: null, custom: true, mode: 'ask', agent: 'design-agent', skills: ['house-style'] });
    assert.deepEqual(t.passes, { plan_review: { mode: 'run' }, security_review: { mode: 'ask', agent: 'sec-agent' } });
    assert.equal(stage(dir, ['finish'], 's-custom').code, 0);
  });

  test('the view carries the model each use of an agent runs on: the defaults, then the task\'s own choices, your own agent\'s file', async () => {
    const cfgFile = path.join(dir, '.shipline', 'config.yml');
    const cfg = readFileSync(cfgFile, 'utf8');
    const start = cfg.indexOf('\nsteps:') + 1;
    const end = cfg.indexOf('  custom: []\n', start) + '  custom: []\n'.length;
    const run = (title, session, block) => {
      writeFileSync(cfgFile, `${cfg.slice(0, start)}${block}${cfg.slice(end)}`);
      try {
        assert.equal(stage(dir, ['start', '--title', title], session).code, 0);
      } finally {
        writeFileSync(cfgFile, cfg);
      }
    };
    run('Default models', 's-models-1', 'steps:\n');
    run('Chosen models', 's-models-2', 'steps:\n  agents:\n    docs: my-docs\n    qa: shipline:planner\n  models:\n    build: opus\n    qa_run: chat\n  custom:\n    - id: design-review\n      name: Design review\n      after: plan\n      mode: run\n      agent: design-agent\n      model: haiku\n');
    const r = await api(ui, 'GET', '/api/tasks');
    const d = r.json.tasks.find((x) => x.slug === 'default-models');
    assert.deepEqual(d.models, { plan: 'opus', research: 'sonnet', debug: 'sonnet', wireframes: 'sonnet', plan_review: 'opus', qa_write: 'opus', qa_match: 'sonnet', build: 'sonnet', docs: 'sonnet', qa_run: 'haiku', reviewer: 'opus', security_review: 'opus' });
    const c = r.json.tasks.find((x) => x.slug === 'chosen-models');
    assert.equal(c.models.build, 'opus', 'an explicit choice');
    assert.equal(c.models.qa_run, 'chat');
    assert.equal(c.models.qa_write, 'opus', 'QA\'s uses are independent; a Shipline agent in the role gets the role\'s default');
    assert.equal(c.models.docs, null, 'your own agent with no choice: its own file decides');
    assert.equal(c.models.plan, 'opus');
    assert.equal(c.steps.find((x) => x.id === 'design-review').model, 'haiku');
    assert.equal(d.steps.some((x) => 'model' in x), false);
    for (const [slug, session] of [['default-models', 's-models-1'], ['chosen-models', 's-models-2']]) {
      assert.equal(stage(dir, ['finish'], session).code, 0, slug);
    }
  });

  test('the view names the workers that have skills at each built-in step; Claude for the interview and for a role set to chat', async () => {
    const cfgFile = path.join(dir, '.shipline', 'config.yml');
    const cfg = readFileSync(cfgFile, 'utf8');
    const start = cfg.indexOf('\nsteps:') + 1;
    const end = cfg.indexOf('  custom: []\n', start) + '  custom: []\n'.length;
    const run = (title, session, block) => {
      writeFileSync(cfgFile, `${cfg.slice(0, start)}${block}${cfg.slice(end)}`);
      try {
        assert.equal(stage(dir, ['start', '--title', title], session).code, 0);
      } finally {
        writeFileSync(cfgFile, cfg);
      }
    };
    const SKILLS = '  skills:\n    plan: [ask-well, shared]\n    planner: [shared, plan-well]\n    build: [api]\n    qa: [cases]\n    reviewer: [strict]\n    pr: [ship]\n';
    run('Agent workers', 's-w1', `steps:\n  agents:\n    reviewer: my-reviewer\n${SKILLS}    design-review: [ds]\n  custom:\n    - id: design-review\n      name: Design review\n      after: plan\n      mode: run\n`);
    run('Chat workers', 's-w2', `steps:\n  agents:\n    plan: chat\n    build: chat\n${SKILLS}`);
    run('Older task', 's-w3', 'steps:\n');
    const old = path.join(storeOf(dir), 'tasks', 'older-task', 'manifest.json');
    const m = JSON.parse(readFileSync(old, 'utf8'));
    delete m.skills;
    for (const s of m.steps) if (['plan', 'build', 'verify', 'pr'].includes(s.id)) s.skills = [`${s.id}-skill`];
    writeFileSync(old, JSON.stringify(m));
    const { tasks } = (await api(ui, 'GET', '/api/tasks')).json;
    const workers = (slug) => Object.fromEntries(tasks.find((t) => t.slug === slug).steps.filter((s) => s.workers).map((s) => [s.id, s.workers]));
    const qa = { worker: 'qa', name: 'QA tester', skills: ['cases'] };
    const verify = [qa, { worker: 'reviewer', name: 'my-reviewer', skills: ['strict'] }];
    const pr = [{ worker: 'pr', name: 'Claude', skills: ['ship'] }];
    assert.deepEqual(workers('agent-workers'), {
      plan: [{ worker: 'plan', name: 'Claude', skills: ['ask-well', 'shared'] }, { worker: 'planner', name: 'Planner', skills: ['shared', 'plan-well'] }, qa],
      build: [{ worker: 'build', name: 'Builder', skills: ['api'] }],
      verify,
      pr,
    });
    assert.deepEqual(tasks.find((t) => t.slug === 'agent-workers').steps[2].skills, ['ds'], 'a custom step keeps its skills on the step');
    assert.deepEqual(workers('chat-workers'), {
      plan: [{ worker: 'plan', name: 'Claude', skills: ['ask-well', 'shared', 'plan-well'] }, qa],
      build: [{ worker: 'build', name: 'Claude', skills: ['api'] }],
      verify: [qa, { worker: 'reviewer', name: 'Reviewer', skills: ['strict'] }],
      pr,
    });
    assert.deepEqual(workers('older-task'), {
      plan: [{ worker: 'plan', name: 'Claude', skills: ['plan-skill'] }],
      build: [{ worker: 'build', name: 'Builder', skills: ['build-skill'] }],
      verify: [{ worker: 'qa', name: 'QA tester', skills: ['verify-skill'] }, { worker: 'reviewer', name: 'Reviewer', skills: ['verify-skill'] }],
      pr: [{ worker: 'pr', name: 'Claude', skills: ['pr-skill'] }],
    });
    assert.deepEqual(workers('add-export'), {}, 'no skills: no workers');
    for (const session of ['s-w1', 's-w2', 's-w3']) assert.equal(stage(dir, ['finish'], session).code, 0);
  });

  test('a skipped step carries its reason; the recorded answers are returned; finished tasks are not listed', async () => {
    assert.equal(stage(dir, ['start', '--title', 'Quick'], 's2').code, 0);
    assert.equal(stage(dir, ['step', 'plan', '--skip', 'one-line fix'], 's2').code, 0);
    hook(dir, 'record-answer.mjs', {
      session_id: 's2',
      cwd: dir,
      hook_event_name: 'PostToolUse',
      tool_name: 'AskUserQuestion',
      tool_input: { questions: [{ question: 'Approve this plan and start building?', header: 'Shipline', options: [{ label: 'Approve' }], multiSelect: false }] },
      tool_response: { answers: { 'Approve this plan and start building?': 'Approve' } },
    });
    let r = await api(ui, 'GET', '/api/tasks');
    const quick = r.json.tasks.find((t) => t.slug === 'quick');
    assert.deepEqual(quick.steps[1], { id: 'plan', name: 'Plan', status: 'skipped', reason: 'one-line fix', document: 'plan.md' });
    assert.equal(quick.answers.plan.answer, 'Approve');
    assert.ok(Date.parse(quick.answers.plan.at) > 0);
    assert.equal(quick.answers.commit, undefined);
    assert.equal(stage(dir, ['finish'], 's2').code, 0);
    r = await api(ui, 'GET', '/api/tasks');
    assert.deepEqual(r.json.tasks.map((t) => t.slug), ['add-export'], 'a finished task is not listed');
    rmSync(path.join(storeOf(dir), 'tasks', 'quick'), { recursive: true });
  });

  test('PR follow-up: the push answers and the recorded PR are on the task (followup is null before pr-feedback ran)', async () => {
    assert.equal(stage(dir, ['start', '--title', 'Follow up'], 's-fu').code, 0);
    const slug = 'follow-up';
    let t = (await api(ui, 'GET', '/api/tasks')).json.tasks.find((x) => x.slug === slug);
    assert.equal(t.followup, null);
    const answered = (question, label) =>
      hook(dir, 'record-answer.mjs', {
        session_id: 's-fu',
        cwd: dir,
        hook_event_name: 'PostToolUse',
        tool_name: 'AskUserQuestion',
        tool_input: { questions: [{ question, header: 'Shipline', options: [{ label }], multiSelect: false }] },
        tool_response: { answers: { [question]: label } },
      });
    answered('Push fixes to the PR as I make them, or ask you before each push?', 'Ask before each push');
    answered('Push these fixes and reply to the comments?', 'Yes, push and reply');
    // What `stage.mjs pr-feedback` writes: the PR and the time; seen is internal and not sent to the browser.
    const f = path.join(storeOf(dir), 'tasks', slug, 'manifest.json');
    const m = JSON.parse(readFileSync(f, 'utf8'));
    m.followup = { pr: { number: 12, url: 'https://github.com/acme/app/pull/12' }, seen: { threads: ['PRRT_1'] }, lastChecked: '2026-12-08T10:00:00.000Z' };
    writeFileSync(f, JSON.stringify(m));
    t = (await api(ui, 'GET', '/api/tasks')).json.tasks.find((x) => x.slug === slug);
    assert.equal(t.answers.push_mode.answer, 'ask');
    assert.ok(Date.parse(t.answers.push_mode.at) > 0);
    assert.equal(t.answers.push.answer, 'Yes, push and reply');
    assert.deepEqual(t.followup, { pr: { number: 12, url: 'https://github.com/acme/app/pull/12' }, lastChecked: '2026-12-08T10:00:00.000Z' });
    assert.equal(stage(dir, ['finish'], 's-fu').code, 0);
    rmSync(path.join(storeOf(dir), 'tasks', slug), { recursive: true });
  });

  test('a task from Shipline 2.x is not unfinished work; its view is abandoned, with its old stages as plain data', async () => {
    const folder = path.join(storeOf(dir), 'tasks', 'two-x');
    mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(folder, 'manifest.json'), JSON.stringify({
      version: 1,
      task: { slug: 'two-x', title: 'Old task', workflow: 'feature', branch: 'feature/two-x' },
      flags: { ui: null },
      complete: false,
      stages: [{ id: 'plan', status: 'done' }, { id: 'implement', status: 'skipped', reason: 'n/a' }],
    }));
    try {
      const r = await api(ui, 'GET', '/api/tasks');
      assert.ok(!r.json.tasks.some((t) => t.slug === 'two-x'));
      const { readTask, makeTaskView } = await import('../../src/ui/tasks.mjs');
      const t = makeTaskView({ repo: { root: dir } })(readTask(dir, folder));
      assert.equal(t.type, null);
      assert.deepEqual(t.steps, []);
      assert.deepEqual(t.abandoned, { at: null, reason: 'Closed by the 3.0 upgrade' });
      assert.deepEqual(t.legacy, { workflow: 'feature', stages: [{ id: 'plan', status: 'done' }, { id: 'implement', status: 'skipped', reason: 'n/a' }] });
    } finally {
      rmSync(folder, { recursive: true });
    }
  });
});

describe('abandoned tasks and owners (2.2.0, part D)', () => {
  test('owner.json is not a task file; the task carries its owner, active within 10 minutes', async () => {
    let r = await api(ui, 'GET', '/api/tasks');
    const t = r.json.tasks.find((x) => x.slug === 'add-export');
    assert.ok(!t.files.some((f) => f.name === 'owner.json'));
    assert.equal(t.owner.session, 's1');
    assert.equal(t.owner.active, true);
    assert.equal(t.abandoned, null);
    writeFileSync(path.join(TASK, 'owner.json'), JSON.stringify({ session: 's1', last_seen: new Date(Date.now() - 11 * 60 * 1000).toISOString() }));
    r = await api(ui, 'GET', '/api/tasks');
    assert.equal(r.json.tasks.find((x) => x.slug === 'add-export').owner.active, false);
    unlinkSync(path.join(TASK, 'owner.json'));
    r = await api(ui, 'GET', '/api/tasks');
    assert.equal(r.json.tasks.find((x) => x.slug === 'add-export').owner, null, 'a missing owner.json is no owner');
  });

  test('an abandoned task leaves the unfinished list and carries abandoned; resume brings it back', async () => {
    assert.equal(stage(dir, ['start', '--title', 'Dropped'], 's9').code, 0);
    let r = await api(ui, 'GET', '/api/tasks');
    assert.ok(r.json.tasks.some((t) => t.slug === 'dropped'));
    const done = stage(dir, ['abandon', '--reason', 'not needed'], 's9');
    assert.equal(done.code, 0, done.stderr);
    r = await api(ui, 'GET', '/api/tasks');
    assert.ok(!r.json.tasks.some((t) => t.slug === 'dropped'), 'hidden from the unfinished list');
    // The chat view of a task (readTask) still shows it, marked.
    const { readTask, makeTaskView } = await import('../../src/ui/tasks.mjs');
    const saved = process.env.SHIPLINE_HOME;
    try {
      const view = makeTaskView({ repo: { root: dir } });
      const t = view(readTask(dir, path.join(storeOf(dir), 'tasks', 'dropped')));
      assert.equal(t.abandoned.reason, 'not needed');
      assert.ok(Date.parse(t.abandoned.at) > 0);
    } finally {
      process.env.SHIPLINE_HOME = saved;
    }
    assert.equal(stage(dir, ['resume', 'dropped'], 's9').code, 0);
    r = await api(ui, 'GET', '/api/tasks');
    const back = r.json.tasks.find((t) => t.slug === 'dropped');
    assert.ok(back);
    assert.equal(back.abandoned, null);
    rmSync(path.join(storeOf(dir), 'tasks', 'dropped'), { recursive: true });
  });
});

describe('SSE updates', () => {
  test('after `stage.mjs step`, a tasks event arrives within 1 s', async () => {
    write(`${TASK}/brief.md`, '# Brief\n');
    await quiet();
    const since = ev.mark();
    const r = stage(dir, ['step', 'plan'], 's1');
    assert.equal(r.code, 0, r.stderr);
    const done = Date.now();
    const hit = await ev.waitFor(
      (e) => e.type === 'tasks' && e.data.tasks.some((t) => t.dir === TASK && t.steps[0].status === 'done' && t.steps[1].status === 'current'),
      1000,
      since,
    );
    assert.ok(hit.at - done <= 1000, `${hit.at - done} ms`);
  });

  test('editing a source file sends a tasks event with the change', async () => {
    await quiet();
    const since = ev.mark();
    write('src/a.js', 'export const a = 2;\n');
    const hit = await ev.waitFor((e) => e.type === 'tasks' && e.data.changes.some((c) => c.path === 'src/a.js'), 3000, since);
    assert.deepEqual(
      hit.data.changes.find((c) => c.path === 'src/a.js'),
      { path: 'src/a.js', status: 'modified', additions: 1, deletions: 1 },
    );
  });

  test('a new task folder in the store (outside the repo) sends a tasks event', async () => {
    await quiet();
    const since = ev.mark();
    assert.equal(stage(dir, ['start', '--title', 'Watch me'], 's-watch').code, 0);
    const watched = path.join(storeOf(dir), 'tasks', 'watch-me');
    try {
      await ev.waitFor((e) => e.type === 'tasks' && e.data.tasks.some((t) => t.dir === watched), 3000, since);
    } finally {
      rmSync(watched, { recursive: true });
    }
    await ev.waitFor((e) => e.type === 'tasks' && !e.data.tasks.some((t) => t.dir === watched), 3000, since);
  });

  test('an artifact_root hand-added to config.yml of an interface-3 repo is ignored: tasks still come from the store', async () => {
    const cfgPath = path.join(dir, '.shipline/config.yml');
    const original = readFileSync(cfgPath, 'utf8');
    write('elsewhere/moved-task/manifest.json', readFileSync(path.join(TASK, 'manifest.json'), 'utf8'));
    await quiet();
    const since = ev.mark();
    writeFileSync(cfgPath, `artifact_root: elsewhere\n${original}`);
    try {
      const hit = await ev.waitFor((e) => e.type === 'tasks', 3000, since);
      assert.deepEqual(hit.data.tasks.map((t) => t.dir), [TASK]);
      assert.deepEqual((await api(ui, 'GET', '/api/tasks')).json.tasks.map((t) => t.dir), [TASK]);
    } finally {
      writeFileSync(cfgPath, original);
      rmSync(path.join(dir, 'elsewhere'), { recursive: true });
    }
  });

  test('staging a file (a change only the git directory sees) sends a tasks event', async () => {
    await quiet();
    const since = ev.mark();
    git(dir, 'add', 'src/a.js');
    try {
      // changes[] no longer tells staged from unstaged (plan: out of scope), so any tasks event after the mark counts.
      const hit = await ev.waitFor((e) => e.type === 'tasks' && e.data.changes.some((c) => c.path === 'src/a.js'), 3000, since);
      assert.deepEqual(hit.data.changes.find((c) => c.path === 'src/a.js'), { path: 'src/a.js', status: 'modified', additions: 1, deletions: 1 });
    } finally {
      git(dir, 'reset', '-q', '--', 'src/a.js');
    }
  });

  test('writing to .shipline/.state/ sends no event', async () => {
    // A longer quiet window: the previous test's `git reset` refresh (git status plus the numstat runs for the
    // line counts) can take over 600 ms under a loaded full-suite run, and its late event must not land here.
    await quiet(1500);
    const since = ev.mark();
    write('.shipline/.state/other-session.json', '{"session_id":"x"}\n');
    write('.shipline/.state/ui/scratch.txt', 'x\n');
    await sleep(1500);
    assert.deepEqual(ev.events.slice(since).filter((e) => e.type === 'tasks'), []);
  });
});

describe('GET /api/file', () => {
  test('reads a task artifact by its absolute store path', async () => {
    const r = await file(`${TASK}/brief.md`);
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json, { path: path.join(TASK, 'brief.md'), content: '# Brief\n' });
  });

  test('a missing file inside the store tasks/ folder is 404', async () => {
    const r = await file(`${TASK}/nope.md`);
    assert.equal(r.status, 404, r.text);
    assert.equal(r.json.error.code, 'not-found');
  });

  test('an absolute path inside the repo is accepted like a relative one', async () => {
    const r = await file(path.join(dir, 'src/a.js'), 'diff');
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.path, 'src/a.js');
  });

  test('diffs a changed tracked file', async () => {
    const r = await file('src/a.js', 'diff');
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.path, 'src/a.js');
    const lines = r.json.hunks.flatMap((h) => h.lines);
    assert.ok(lines.some((l) => l.type === 'del' && l.text === 'export const a = 1;'));
    assert.ok(lines.some((l) => l.type === 'add' && l.text === 'export const a = 2;'));
  });

  test('diffs an untracked file against the null device (/dev/null, which git accepts on every platform)', async () => {
    write('src/new.js', 'one\ntwo\n');
    const r = await file('src/new.js', 'diff');
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json.hunks[0].lines.map((l) => [l.type, l.text]), [['add', 'one'], ['add', 'two']]);
  });

  test('a deleted tracked file still has a diff, but no content', async () => {
    unlinkSync(path.join(dir, 'README.md'));
    try {
      const d = await file('README.md', 'diff');
      assert.equal(d.status, 200, d.text);
      assert.ok(d.json.hunks[0].lines.every((l) => l.type === 'del'));
      assert.equal((await file('README.md')).status, 404);
    } finally {
      git(dir, 'checkout', '--', 'README.md');
    }
  });

  test('binary files are reported as binary', async () => {
    writeFileSync(path.join(dir, 'src/blob.bin'), Buffer.from([1, 0, 2, 0, 3]));
    assert.deepEqual((await file('src/blob.bin')).json, { path: 'src/blob.bin', binary: true });
    assert.deepEqual((await file('src/blob.bin', 'diff')).json, { path: 'src/blob.bin', binary: true });
  });

  test('content over 1 MB gives 413', async () => {
    write('src/big.txt', 'x'.repeat(1024 * 1024 + 1));
    const r = await file('src/big.txt');
    assert.equal(r.status, 413);
    assert.equal(r.json.error.code, 'too-large');
  });

  test('rejects relative ../ paths with 404', async () => {
    for (const p of ['../secret.txt', '../../etc/passwd', 'src/../../README.md', '..']) {
      const r = await file(p);
      assert.equal(r.status, 404, p);
      assert.equal(r.json.error.code, 'not-found');
    }
  });

  test('an absolute path outside both the repo and the store tasks/ folder gives 400 bad-path', async () => {
    const store = storeOf(dir);
    for (const p of [
      '/etc/passwd',
      path.join(outside, 'secret.txt'),
      `${TASK}/../../../README.md`, // normalizes to <home>/projects/README.md
      `${TASK}/../../../../${path.basename(outside)}/secret.txt`,
      path.join(store, 'repo.json'), // in the store, but not in tasks/
      path.join(store, 'state', 's1.json'),
      path.join(store, 'ui', 'ui.log'),
    ]) {
      const r = await file(p);
      assert.equal(r.status, 400, `${p}: ${r.text}`);
      assert.equal(r.json.error.code, 'bad-path', p);
      assert.ok(!r.text.includes('outside the repo\n'));
    }
  });

  test('rejects a symlink pointing outside: in a store task folder (400) or in the changes (404)', async () => {
    symlinkSync(path.join(outside, 'secret.txt'), path.join(TASK, 'leak.md'));
    symlinkSync(path.join(outside, 'secret.txt'), path.join(dir, 'src', 'leak.txt'));
    for (const [p, status] of [[`${TASK}/leak.md`, 400], ['src/leak.txt', 404]]) {
      for (const mode of ['content', 'diff']) {
        const r = await file(p, mode);
        assert.equal(r.status, status, `${p} ${mode}: ${r.text}`);
        assert.ok(!r.text.includes('outside the repo'));
      }
    }
  });

  test('the relative docs/shipline path of a store task is not readable (the repo has no task folders)', async () => {
    const r = await file('docs/shipline/add-export/ticket.md');
    assert.equal(r.status, 404);
  });

  test('an unchanged file is readable (not its diff); .shipline/, .git/, secrets and missing files are not', async () => {
    for (const p of ['.shipline/config.yml', '.shipline/bin/guard.mjs', 'src/does-not-exist.js', '.git/config']) {
      const r = await file(p);
      assert.equal(r.status, 404, p);
    }
    // README.md is committed and unchanged: readable for the review panel, but it has no diff.
    assert.equal((await file('README.md')).status, 200);
    assert.equal((await file('README.md', 'diff')).status, 404);
  });

  test('isSecretFile', () => {
    for (const p of ['.env', 'a/.env.local', '.env.staging', 'keys/server.key', 'id_rsa', 'x/cert.p12', '.npmrc', 'a/credentials.json', '.docker/config.json', '.git/HEAD', '.shipline/config.yml'])
      assert.equal(isSecretFile(p), true, p);
    for (const p of ['README.md', '.env.example', 'id_rsa.pub', 'src/key.ts', 'docs/env.md'])
      assert.equal(isSecretFile(p), false, p);
  });

  test('needs the cookie', async () => {
    const r = await api(ui, 'GET', `/api/file?path=${encodeURIComponent(`${TASK}/ticket.md`)}`, { cookie: null });
    assert.equal(r.status, 401);
  });
});

describe('parseStatusZ', () => {
  test('splits on NUL and reads the old path after R and C', () => {
    const out = ' M src/a.js\0R  src/b.js\0src/old.js\0?? docs/x y.md\0C  c2.js\0c1.js\0';
    assert.deepEqual(parseStatusZ(out), [
      { path: 'src/a.js', index: ' ', worktree: 'M' },
      { path: 'src/b.js', oldPath: 'src/old.js', index: 'R', worktree: ' ' },
      { path: 'docs/x y.md', index: '?', worktree: '?' },
      { path: 'c2.js', oldPath: 'c1.js', index: 'C', worktree: ' ' },
    ]);
  });

  test("the app's git status never writes the index, so it can't hold index.lock while Claude commits", async () => {
    const { gitRun } = await import('../../src/ui/git.mjs');
    const later = new Date(Date.now() - 5000);
    utimesSync(path.join(dir, 'README.md'), later, later); // the index is out of date: a plain `git status` would save it
    const index = path.join(dir, '.git', 'index');
    const before = statSync(index, { bigint: true });
    await gitRun(dir, ['status', '--porcelain']);
    const after = statSync(index, { bigint: true });
    assert.deepEqual([after.ino, after.mtimeNs], [before.ino, before.mtimeNs]);
  });

  test('a staged rename shows up in /api/tasks with oldPath', async () => {
    git(dir, 'mv', 'README.md', 'READ.md');
    try {
      const r = await api(ui, 'GET', '/api/tasks');
      assert.deepEqual(r.json.changes.find((c) => c.path === 'READ.md'), { path: 'READ.md', oldPath: 'README.md', status: 'renamed', additions: 0, deletions: 0 });
      const d = await file('READ.md', 'diff');
      assert.equal(d.status, 200, d.text);
    } finally {
      git(dir, 'mv', 'READ.md', 'README.md');
    }
  });
});

describe('changes[]: status and line counts (prepublish plan, F)', () => {
  test('changeStatus maps the raw codes; untracked counts as added', () => {
    const cases = [
      [' M', 'modified'], ['M ', 'modified'], ['MM', 'modified'], ['T ', 'modified'],
      ['A ', 'added'], ['AM', 'added'], ['??', 'added'],
      [' D', 'deleted'], ['D ', 'deleted'], ['AD', 'deleted'],
      ['R ', 'renamed'], ['RM', 'renamed'], ['C ', 'renamed'],
    ];
    for (const [code, status] of cases) assert.equal(changeStatus({ index: code[0], worktree: code[1] }), status, JSON.stringify(code));
  });

  test('parseNumstatZ reads plain, renamed and binary records, keyed by the new path', () => {
    const out = '3\t1\tsrc/a.js\0' + '0\t0\t\0old name.md\0new name.md\0' + '-\t-\tlogo.png\0' + '5\t0\tdir/with\ttab.txt\0';
    const m = parseNumstatZ(out);
    assert.deepEqual(Object.fromEntries(m), {
      'src/a.js': { additions: 3, deletions: 1 },
      'new name.md': { additions: 0, deletions: 0 },
      'logo.png': { additions: null, deletions: null },
      'dir/with\ttab.txt': { additions: 5, deletions: 0 },
    });
    assert.equal(parseNumstatZ('').size, 0);
  });

  test('GET /api/tasks: added (untracked, nested), modified, deleted, renamed with edits, and binary files', async () => {
    const d = makeRepo({ commitInit: true });
    let u;
    try {
      writeFileSync(path.join(d, 'logo.bin'), Buffer.from([0, 1, 2, 3, 0, 255]));
      writeFileSync(path.join(d, 'notes.txt'), 'one\ntwo\nthree\nfour\nfive\n');
      git(d, 'add', '-A');
      git(d, 'commit', '-q', '-m', 'more files');
      // modified: 2 lines added, 1 removed
      writeFileSync(path.join(d, 'src', 'a.js'), 'export const a = 2;\nexport const b = 3;\nexport const c = 4;\n');
      // deleted (not staged)
      rmSync(path.join(d, 'README.md'));
      // renamed (staged) with one line changed
      git(d, 'mv', 'notes.txt', 'notes.md');
      writeFileSync(path.join(d, 'notes.md'), 'one\ntwo\nTHREE\nfour\nfive\n');
      // untracked text, in a new folder (listed file by file)
      mkdirSync(path.join(d, 'docs', 'deep'), { recursive: true });
      writeFileSync(path.join(d, 'docs', 'deep', 'new.md'), 'a\nb\nc\n');
      writeFileSync(path.join(d, 'docs', 'empty.txt'), '');
      // binary: a modified tracked one and an untracked one
      writeFileSync(path.join(d, 'logo.bin'), Buffer.from([0, 9, 9, 9, 0, 255, 1]));
      writeFileSync(path.join(d, 'pic.bin'), Buffer.from([0, 0, 1, 2, 3]));
      u = await startUi(d);
      const t = await api(u, 'GET', '/api/tasks');
      assert.equal(t.status, 200, t.text);
      const by = Object.fromEntries(t.json.changes.map((c) => [c.path, c]));
      assert.deepEqual(by['src/a.js'], { path: 'src/a.js', status: 'modified', additions: 3, deletions: 1 });
      assert.deepEqual(by['README.md'], { path: 'README.md', status: 'deleted', additions: 0, deletions: 1 });
      assert.deepEqual(by['notes.md'], { path: 'notes.md', oldPath: 'notes.txt', status: 'renamed', additions: 1, deletions: 1 });
      assert.deepEqual(by['docs/deep/new.md'], { path: 'docs/deep/new.md', status: 'added', additions: 3, deletions: 0 });
      assert.deepEqual(by['docs/empty.txt'], { path: 'docs/empty.txt', status: 'added', additions: 0, deletions: 0 });
      assert.deepEqual(by['logo.bin'], { path: 'logo.bin', status: 'modified', additions: null, deletions: null });
      assert.deepEqual(by['pic.bin'], { path: 'pic.bin', status: 'added', additions: null, deletions: null });
      assert.ok(!('notes.txt' in by), 'a rename is one entry, under its new path');
      for (const c of t.json.changes) {
        assert.ok(!('index' in c) && !('worktree' in c), `${c.path} still has raw codes`);
        assert.ok(['added', 'modified', 'deleted', 'renamed'].includes(c.status), c.path);
      }
      // The diff of an untracked file still works (the view calls it on expand).
      const diff = await api(u, 'GET', `/api/file?path=${encodeURIComponent('docs/deep/new.md')}&mode=diff`);
      assert.equal(diff.status, 200, diff.text);
    } finally {
      if (u) await u.close();
      removeDir(d);
    }
  });

  test('a clean tree gives changes: []', async () => {
    const d = makeRepo({ commitInit: true });
    let u;
    try {
      u = await startUi(d);
      const t = await api(u, 'GET', '/api/tasks');
      assert.deepEqual(t.json.changes, []);
    } finally {
      if (u) await u.close();
      removeDir(d);
    }
  });
});

describe('a repo with no commits yet', () => {
  test('a staged file diffs against the index (git diff --cached)', async () => {
    const d = tmpDir();
    let u;
    try {
      git(d, 'init', '-q');
      writeFileSync(path.join(d, 'first.txt'), 'hello\n');
      assert.equal(runInit(d).code, 0);
      git(d, 'add', 'first.txt');
      u = await startUi(d);
      const t = await api(u, 'GET', '/api/tasks');
      assert.deepEqual(t.json.changes.find((c) => c.path === 'first.txt'), { path: 'first.txt', status: 'added', additions: 1, deletions: 0 });
      const r = await api(u, 'GET', '/api/file?path=first.txt&mode=diff');
      assert.equal(r.status, 200, r.text);
      assert.deepEqual(r.json.hunks[0].lines.map((l) => [l.type, l.text]), [['add', 'hello']]);
    } finally {
      if (u) await u.close();
      removeDir(d);
    }
  });
});

// Teams Phase 2, F: the task shape gains `checks` ({ ran_at, stale, results } or null). `stale` compares the
// recorded fingerprint with the current code's (cached for 5 s per repo, so this test orders its steps to match).
describe('checks on the task shape (Teams Phase 2)', () => {
  test('null before a run; then the results, and stale while the code differs from the run', async () => {
    const d = makeRepo({ commitInit: true });
    const scripts = tmpDir('shipline-tasks-scripts-');
    let u;
    try {
      writeFileSync(path.join(scripts, 'pass.js'), "console.log('ok');\n");
      writeFileSync(path.join(scripts, 'fail.js'), "console.log('lint says no');\nprocess.exit(2);\n");
      const cmd = (f) => `'"${process.execPath}" "${path.join(scripts, f)}"'`;
      const cfg = path.join(d, '.shipline', 'config.yml');
      writeFileSync(cfg, readFileSync(cfg, 'utf8').replace('  test: ""\n  lint: ""\n', `  test: ${cmd('pass.js')}\n  lint: ${cmd('fail.js')}\n`));
      assert.equal(stage(d, ['start', '--title', 'Checked'], 'c1').code, 0);
      u = await startUi(d);
      const task = async () => (await api(u, 'GET', '/api/tasks')).json.tasks.find((t) => t.slug === 'checked');
      assert.equal((await task()).checks, null, 'no run yet');

      assert.equal(stage(d, ['check'], 'c1').code, 1);
      const mf = path.join(storeOf(d), 'tasks', 'checked', 'manifest.json');
      const m = JSON.parse(readFileSync(mf, 'utf8'));
      // The code changes after the run, before the server first computes the current fingerprint.
      writeFileSync(path.join(d, 'src', 'a.js'), 'export const a = 5;\n');
      let t = await task();
      assert.deepEqual(Object.keys(t.checks).sort(), ['ran_at', 'results', 'stale']);
      assert.equal(t.checks.ran_at, m.checks.ran_at);
      assert.equal(t.checks.stale, true);
      assert.deepEqual(t.checks.results.map((r) => Object.keys(r).sort()), [0, 1].map(() => ['command', 'duration_ms', 'exit', 'name', 'tail']));
      assert.deepEqual(t.checks.results.map((r) => [r.name, r.exit, r.tail]), [['test', 0, 'ok'], ['lint', 2, 'lint says no']]);
      assert.equal(t.checks.results[0].command, m.checks.results[0].command);
      assert.equal(typeof t.checks.results[0].duration_ms, 'number');

      // A new run on the current (changed) code: not stale.
      assert.equal(stage(d, ['check'], 'c1').code, 1);
      t = await task();
      assert.equal(t.checks.stale, false);
      assert.deepEqual(t.checks.results.map((r) => r.name), ['test', 'lint']);
    } finally {
      if (u) await u.close();
      removeDir(d);
      removeDir(scripts);
    }
  });
});

describe('chat redesign fields: Task.key, branch and diffStat', () => {
  test('a task started from a ticket carries its key; one without carries null', async () => {
    const d = makeRepo({ commitInit: true });
    let u;
    try {
      assert.equal(stage(d, ['start', '--title', 'Add todos', '--ticket', 'PROJ-12'], 'k1').code, 0);
      assert.equal(stage(d, ['start', '--title', 'No ticket'], 'k2').code, 0);
      u = await startUi(d);
      const r = await api(u, 'GET', '/api/tasks');
      const byTitle = (t) => r.json.tasks.find((x) => x.title === t);
      assert.equal(byTitle('Add todos').key, 'PROJ-12');
      assert.equal(byTitle('No ticket').key, null);
    } finally {
      if (u) await u.close();
      removeDir(d);
    }
  });

  test('branch is the checked-out branch, and null on a detached HEAD', async () => {
    const d = makeRepo({ commitInit: true });
    let u;
    try {
      git(d, 'checkout', '-q', '-b', 'feat/PROJ-12-todos');
      u = await startUi(d);
      assert.equal((await api(u, 'GET', '/api/tasks')).json.branch, 'feat/PROJ-12-todos');
      git(d, 'checkout', '-q', '--detach');
      assert.equal((await api(u, 'GET', '/api/tasks')).json.branch, null);
    } finally {
      if (u) await u.close();
      removeDir(d);
    }
  });

  test('diffStat: from the task base_commit to the working tree (commits included), else the uncommitted totals against HEAD', async () => {
    const d = makeRepo({ commitInit: true });
    let u;
    try {
      assert.equal(stage(d, ['start', '--title', 'Counted'], 'd1').code, 0);
      const manifestFile = path.join(storeOf(d), 'tasks', 'counted', 'manifest.json');
      const base = JSON.parse(readFileSync(manifestFile, 'utf8')).task.base_commit;
      assert.match(base, /^[0-9a-f]{7,}$/);
      u = await startUi(d);
      const get = async () => {
        clearDiffStatCache();
        const r = await api(u, 'GET', '/api/tasks');
        return { top: r.json.diffStat, task: r.json.tasks.find((t) => t.slug === 'counted').diffStat };
      };
      assert.deepEqual(await get(), { top: { additions: 0, deletions: 0 }, task: { additions: 0, deletions: 0 } });

      // A committed change: the task counts it, the uncommitted totals do not.
      writeFileSync(path.join(d, 'src', 'a.js'), 'export const a = 1;\nexport const b = 2;\nexport const c = 3;\n');
      git(d, 'add', 'src/a.js');
      git(d, 'commit', '-q', '-m', 'work');
      let r = await get();
      assert.deepEqual(r.top, { additions: 0, deletions: 0 });
      assert.deepEqual(r.task, { additions: 2, deletions: 0 }, 'the two lines added by the commit');

      // An uncommitted edit and an untracked file add to the task's totals and form the top-level ones.
      writeFileSync(path.join(d, 'src', 'a.js'), 'export const a = 1;\nexport const b = 2;\n');
      writeFileSync(path.join(d, 'new.txt'), 'one\ntwo\n');
      r = await get();
      assert.deepEqual(r.top, { additions: 2, deletions: 1 }, 'against HEAD: new.txt added, one line of a.js removed');
      assert.deepEqual(r.task, { additions: 3, deletions: 0 }, 'against base_commit: one line of a.js and new.txt added');

      // A base_commit that is not in the repo: null for the task, the top-level totals stay.
      const m = JSON.parse(readFileSync(manifestFile, 'utf8'));
      m.task.base_commit = 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef';
      writeFileSync(manifestFile, JSON.stringify(m, null, 2));
      r = await get();
      assert.equal(r.task, null);
      assert.deepEqual(r.top, { additions: 2, deletions: 1 });
      delete m.task.base_commit;
      writeFileSync(manifestFile, JSON.stringify(m, null, 2));
      assert.equal((await get()).task, null, 'a missing base_commit is null too');
    } finally {
      if (u) await u.close();
      removeDir(d);
    }
  });
});

describe('branchChanges: the whole branch against its base (4.2.0)', () => {
  const put = (d, rel, text) => {
    mkdirSync(path.dirname(path.join(d, rel)), { recursive: true });
    writeFileSync(path.join(d, rel), text);
  };
  const commit = (d, msg) => {
    git(d, 'add', '-A');
    git(d, 'commit', '-q', '-m', msg);
  };
  // An app stand-in for branchChangesOf: the repo root, the default branch names and the cached PR base.
  const appOf = (d, prBase = null) => ({
    repo: { root: d, lib: { defaultBranches: () => ['main'] } },
    pr: { cachedBase: () => prBase },
  });
  const branchOf = async (d, prBase = null) => {
    clearDiffStatCache();
    return branchChangesOf(appOf(d, prBase), await collectChanges(d));
  };
  const byPath = (bc) => Object.fromEntries(bc.changes.map((c) => [c.path, c]));

  test('parseNameStatusZ reads plain and renamed records', () => {
    assert.deepEqual(parseNameStatusZ('M\0a.js\0A\0b.js\0D\0c.js\0R100\0old.js\0new.js\0T\0t.js\0'), [
      { path: 'a.js', status: 'modified' },
      { path: 'b.js', status: 'added' },
      { path: 'c.js', status: 'deleted' },
      { path: 'new.js', oldPath: 'old.js', status: 'renamed' },
      { path: 't.js', status: 'modified' },
    ]);
  });

  test('committed, committed then edited, untracked, deleted, renamed, and changed then reverted', async () => {
    const d = makeRepo({ commitInit: true });
    try {
      put(d, 'keep.txt', 'one\ntwo\nthree\nfour\nfive\n');
      put(d, 'gone.txt', 'bye\n');
      put(d, 'was.txt', 'a\nb\nc\nd\ne\nf\n');
      put(d, 'flip.txt', 'x\n');
      commit(d, 'base files');
      git(d, 'checkout', '-q', '-b', 'feat/x');
      const empty = await branchOf(d);
      assert.deepEqual(empty && empty.changes, [], 'no changes compared with main');
      put(d, 'committed.txt', 'c1\nc2\n');
      put(d, 'keep.txt', 'one\nTWO\nthree\nfour\nfive\n');
      git(d, 'rm', '-q', 'gone.txt');
      git(d, 'mv', 'was.txt', 'now.txt');
      put(d, 'flip.txt', 'y\n');
      commit(d, 'work');
      put(d, 'flip.txt', 'x\n');
      commit(d, 'revert flip');
      // Edited again after the commit, plus an untracked file.
      put(d, 'keep.txt', 'one\nTWO\nthree\nfour\nFIVE\n');
      put(d, 'fresh/new.txt', 'n1\nn2\nn3\n');
      const bc = await branchOf(d);
      assert.equal(bc.base, 'main');
      const rows = byPath(bc);
      assert.deepEqual(Object.keys(rows).sort(), ['committed.txt', 'fresh/new.txt', 'gone.txt', 'keep.txt', 'now.txt']);
      assert.equal(rows['committed.txt'].status, 'added');
      assert.deepEqual([rows['committed.txt'].additions, rows['committed.txt'].deletions], [2, 0]);
      assert.equal(rows['gone.txt'].status, 'deleted');
      assert.equal(rows['now.txt'].status, 'renamed');
      assert.equal(rows['now.txt'].oldPath, 'was.txt');
      assert.equal(rows['fresh/new.txt'].status, 'added');
      assert.equal(rows['fresh/new.txt'].additions, 3);
      assert.equal(rows['keep.txt'].status, 'modified');
      assert.deepEqual([rows['keep.txt'].additions, rows['keep.txt'].deletions], [2, 2], 'one combined diff');
      assert.ok(!rows['flip.txt'], 'changed then reverted is not listed');
      assert.deepEqual(bc.diffStat, {
        additions: bc.changes.reduce((n, c) => n + c.additions, 0),
        deletions: bc.changes.reduce((n, c) => n + c.deletions, 0),
      });
      // The uncommitted list stays what it was: only the edit and the untracked file.
      assert.deepEqual((await collectChanges(d)).map((c) => c.path).sort(), ['fresh/new.txt', 'keep.txt']);
    } finally {
      removeDir(d);
    }
  });

  test('the base moving ahead does not list its new commits; a base only on origin works', async () => {
    const d = makeRepo({ commitInit: true });
    const origin = tmpDir();
    try {
      git(d, 'checkout', '-q', '-b', 'feat/y');
      put(d, 'mine.txt', 'mine\n');
      commit(d, 'mine');
      git(d, 'checkout', '-q', 'main');
      put(d, 'theirs.txt', 'theirs\n');
      commit(d, 'theirs on main');
      git(d, 'checkout', '-q', 'feat/y');
      let bc = await branchOf(d);
      assert.deepEqual(bc.changes.map((c) => c.path), ['mine.txt']);

      // main exists only as origin/main: the local one is gone.
      git(origin, 'init', '-q', '--bare');
      git(d, 'remote', 'add', 'origin', origin);
      git(d, 'push', '-q', 'origin', 'main');
      git(d, 'fetch', '-q', 'origin');
      git(d, 'branch', '-q', '-D', 'main');
      bc = await branchOf(d);
      assert.deepEqual(bc.changes.map((c) => c.path), ['mine.txt']);
    } finally {
      removeDir(d);
      removeDir(origin);
    }
  });

  test('the pull request base wins over the default branch', async () => {
    const d = makeRepo({ commitInit: true });
    try {
      git(d, 'checkout', '-q', '-b', 'feat/parent');
      put(d, 'parent.txt', 'p\n');
      commit(d, 'parent work');
      git(d, 'checkout', '-q', '-b', 'feat/child');
      put(d, 'child.txt', 'c\n');
      commit(d, 'child work');
      assert.deepEqual((await branchOf(d)).changes.map((c) => c.path), ['child.txt', 'parent.txt'], 'no PR: the default branch');
      const bc = await branchOf(d, 'feat/parent');
      assert.equal(bc.base, 'feat/parent');
      assert.deepEqual(bc.changes.map((c) => c.path), ['child.txt']);
      assert.equal((await branchOf(d, '--upload-pack=x')).base, 'main', 'an unsafe name is ignored');
    } finally {
      removeDir(d);
    }
  });

  test('null on the base branch, on a detached HEAD, and in a repo with no commits', async () => {
    const d = makeRepo({ commitInit: true });
    const empty = tmpDir();
    try {
      put(d, 'wip.txt', 'w\n');
      assert.equal(await branchOf(d), null, 'on main');
      git(d, 'checkout', '-q', '-b', 'feat/z');
      put(d, 'z.txt', 'z\n');
      commit(d, 'z');
      assert.ok(await branchOf(d));
      git(d, 'checkout', '-q', '--detach');
      assert.equal(await branchOf(d), null, 'detached HEAD');
      git(empty, 'init', '-q');
      git(empty, 'checkout', '-q', '-b', 'feat/none');
      put(empty, 'a.txt', 'a\n');
      assert.equal(await branchOf(empty), null, 'no commits');
    } finally {
      removeDir(d);
      removeDir(empty);
    }
  });

  describe('through the API', () => {
    let d;
    let u;
    before(async () => {
      d = makeRepo({ commitInit: true });
      put(d, 'src/a.js', 'export const a = 1;\nexport const b = 2;\n');
      put(d, 'old.txt', 'old\n');
      commit(d, 'base');
      git(d, 'checkout', '-q', '-b', 'feat/api');
      put(d, 'src/a.js', 'export const a = 1;\nexport const b = 3;\nexport const c = 4;\n');
      git(d, 'rm', '-q', 'old.txt');
      put(d, 'added.txt', 'added\n');
      commit(d, 'work');
      put(d, 'src/a.js', 'export const a = 1;\nexport const b = 3;\nexport const c = 5;\n');
      put(d, 'loose.txt', 'l1\nl2\n');
      u = await startUi(d);
    });
    after(async () => {
      if (u) await u.close();
      removeDir(d);
    });
    const diff = (p) => api(u, 'GET', `/api/file?path=${encodeURIComponent(p)}&mode=diff&against=base`);

    test('GET /api/tasks: branchChanges next to the uncommitted changes, counts matching the list', async () => {
      clearDiffStatCache();
      const r = await api(u, 'GET', '/api/tasks');
      assert.equal(r.status, 200);
      const { branchChanges: bc, changes } = r.json;
      assert.equal(bc.base, 'main');
      assert.deepEqual(changes.map((c) => c.path).sort(), ['loose.txt', 'src/a.js']);
      assert.deepEqual(bc.changes.map((c) => c.path), ['added.txt', 'loose.txt', 'old.txt', 'src/a.js']);
      assert.equal(bc.diffStat.additions, bc.changes.reduce((n, c) => n + c.additions, 0));
      assert.equal(bc.diffStat.deletions, bc.changes.reduce((n, c) => n + c.deletions, 0));
    });

    test('against=base: the diff from the merge-base for edited, deleted, committed and untracked files', async () => {
      const edited = await diff('src/a.js');
      assert.equal(edited.status, 200);
      const text = JSON.stringify(edited.json.hunks);
      assert.match(text, /const c = 5/);
      assert.match(text, /const b = 2/, 'the base side of the change');
      const deleted = await diff('old.txt');
      assert.equal(deleted.status, 200);
      assert.match(JSON.stringify(deleted.json.hunks), /"type":"del"/);
      const committed = await diff('added.txt');
      assert.match(JSON.stringify(committed.json.hunks), /added/);
      const loose = await diff('loose.txt');
      assert.match(JSON.stringify(loose.json.hunks), /l2/);
      // Without against=base the committed-only file has no diff, as before.
      assert.equal((await file('added.txt', 'diff')).status, 404);
    });

    test('against=base: a path outside the list is 404, and so are absolute and ../ paths', async () => {
      assert.equal((await diff('README.md')).status, 404);
      assert.equal((await diff('../etc/passwd')).status, 404);
      assert.equal((await diff(path.join(d, 'src/a.js'))).status, 404);
      assert.equal((await api(u, 'GET', '/api/file?mode=diff&against=base')).status, 404);
    });
  });

  test('against=base on the base branch is 404 and branchChanges is null', async () => {
    const d = makeRepo({ commitInit: true });
    let u;
    try {
      put(d, 'src/a.js', 'export const a = 2;\n');
      u = await startUi(d);
      clearDiffStatCache();
      assert.equal((await api(u, 'GET', '/api/tasks')).json.branchChanges, null);
      const r = await api(u, 'GET', `/api/file?path=${encodeURIComponent('src/a.js')}&mode=diff&against=base`);
      assert.equal(r.status, 404);
    } finally {
      if (u) await u.close();
      removeDir(d);
    }
  });
});
