// Plan and wireframes in the repo (3.0.0, docs/plans/shipline-3-0-0-plans-in-repo.md): `start` records task.docs
// (docs/plans/<task>.md and .wireframes.html by default), a clash gets -2, `plans_dir: false` keeps today's task-folder
// layout, an older task without task.docs still reads its task folder, the scope check never lists the task's own docs,
// the config rule matches the UI's file reader, and the task view lists repo docs with their repoPath. Node 18+.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { git, homeFor, makeRepo, removeDir, stage, storeOf } from './helpers.mjs';
import { cleanPlansDir, taskDocPaths } from '../templates/shipline/bin/lib.mjs';
import { plansDirError } from '../src/setup-schema.mjs';
import { isSecretFile, makeTaskView, readTask } from '../src/ui/tasks.mjs';

const PLAN = '# Plan\n\n## Files to touch\n\n- `src/a.js` (modify): the change\n';

let dir;
let configText;
let n = 0;
const taskDir = (slug) => path.join(storeOf(dir), 'tasks', slug);
const manifestOf = (slug) => JSON.parse(readFileSync(path.join(taskDir(slug), 'manifest.json'), 'utf8'));
const write = (rel, text = 'x\n') => {
  mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  writeFileSync(path.join(dir, rel), text);
};
const setPlansDir = (line) =>
  writeFileSync(path.join(dir, '.shipline', 'config.yml'), line ? `${configText}\n${line}\n` : configText);
function start(title) {
  const session = `docs-s${++n}`;
  const r = stage(dir, ['start', '--title', title], session);
  assert.equal(r.code, 0, r.stderr);
  return { session, slug: path.basename(r.stdout.match(/Started \w+ task in (.+)/)[1].trim()), out: r.stdout };
}

before(() => {
  dir = makeRepo({ commitInit: true });
  configText = readFileSync(path.join(dir, '.shipline', 'config.yml'), 'utf8');
});

after(() => removeDir(dir));

describe('stage.mjs start and the task docs', () => {
  test('a new task records docs/plans/<task>.md and .wireframes.html and writes nothing into the repo', () => {
    setPlansDir(null);
    const { session, slug } = start('Add export');
    assert.deepEqual(manifestOf(slug).task.docs, {
      plan: `docs/plans/${slug}.md`,
      wireframes: `docs/plans/${slug}.wireframes.html`,
    });
    assert.equal(git(dir, 'status', '--porcelain', '--', 'docs'), '', 'start creates no file or folder in the repo');
    assert.equal(stage(dir, ['step', 'explore'], session).code, 0);
    assert.equal(stage(dir, ['step', 'plan'], session).code, 0);
    const st = stage(dir, ['status'], session);
    assert.match(st.stdout, new RegExp(`docs/plans/${slug}\\.md`));
    assert.match(st.stdout, /plan not found at/);
    write(`docs/plans/${slug}.md`, PLAN);
    assert.doesNotMatch(stage(dir, ['status'], session).stdout, /plan not found at/);
    rmSync(path.join(dir, 'docs'), { recursive: true, force: true });
  });

  test('an existing file of that name is never overwritten: both docs get -2', () => {
    setPlansDir(null);
    write('docs/plans/clash-task.md', '# Someone else\'s plan\n');
    try {
      const { slug, out } = start('Clash task');
      assert.equal(slug, 'clash-task');
      assert.deepEqual(manifestOf(slug).task.docs, {
        plan: 'docs/plans/clash-task-2.md',
        wireframes: 'docs/plans/clash-task-2.wireframes.html',
      });
      assert.match(out, /docs\/plans\/clash-task-2\.md/);
      // Only the wireframes file existing is a clash too.
      write('docs/plans/wire-only.wireframes.html', '<p>x</p>\n');
      assert.equal(manifestOf(start('Wire only').slug).task.docs.plan, 'docs/plans/wire-only-2.md');
    } finally {
      rmSync(path.join(dir, 'docs'), { recursive: true, force: true });
    }
  });

  test('a configured folder is used; plans_dir: false keeps the task folder (docs: null)', () => {
    setPlansDir('plans_dir: design/specs');
    const a = start('Custom folder');
    assert.equal(manifestOf(a.slug).task.docs.plan, `design/specs/${a.slug}.md`);
    setPlansDir('plans_dir: false');
    const b = start('Store only');
    assert.equal(manifestOf(b.slug).task.docs, null);
    const st = stage(dir, ['step', 'explore'], b.session);
    assert.equal(st.code, 0, st.stderr);
    const p = stage(dir, ['step', 'plan'], b.session);
    assert.match(p.stdout, new RegExp(`Document: ${path.join(taskDir(b.slug), 'plan.md').replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}`));
    // An invalid folder falls back to docs/plans.
    setPlansDir('plans_dir: ../outside');
    const c = start('Bad folder');
    assert.equal(manifestOf(c.slug).task.docs.plan, `docs/plans/${c.slug}.md`);
    setPlansDir(null);
  });
});

describe('the scope check and older tasks', () => {
  test("the task's own plan and wireframes are never outside the plan; another file is", () => {
    setPlansDir(null);
    const { session, slug } = start('Scoped');
    const { plan, wireframes } = manifestOf(slug).task.docs;
    try {
      write(plan, PLAN);
      write(wireframes, '<p>w</p>\n');
      write('src/a.js');
      write('src/other.js');
      assert.equal(stage(dir, ['check'], session).code, 0);
      const sc = manifestOf(slug).checks.scope;
      assert.ok(sc.changed.includes(plan) && sc.changed.includes(wireframes), 'they are changed files');
      assert.deepEqual(sc.outside_plan, ['src/other.js']);
    } finally {
      rmSync(path.join(dir, 'docs'), { recursive: true, force: true });
      rmSync(path.join(dir, 'src'), { recursive: true, force: true });
    }
  });

  test('a task without task.docs (started before 3.0.0) still reads plan.md from its task folder', () => {
    setPlansDir(null);
    const { session, slug } = start('Old task');
    const file = path.join(taskDir(slug), 'manifest.json');
    const m = JSON.parse(readFileSync(file, 'utf8'));
    delete m.task.docs;
    writeFileSync(file, JSON.stringify(m, null, 2));
    writeFileSync(path.join(taskDir(slug), 'plan.md'), PLAN);
    assert.deepEqual(taskDocPaths(dir, m, taskDir(slug)), {
      plan: path.join(taskDir(slug), 'plan.md'),
      wireframes: path.join(taskDir(slug), 'wireframes.html'),
      repo: null,
    });
    try {
      write('src/other.js');
      assert.equal(stage(dir, ['check'], session).code, 0);
      assert.deepEqual(manifestOf(slug).checks.scope.outside_plan, ['src/other.js'], 'the store plan was read');
    } finally {
      rmSync(path.join(dir, 'src'), { recursive: true, force: true });
    }
  });

  test('a recorded path that is absolute or climbs out of the repo is ignored', () => {
    const m = { task: { docs: { plan: '../x.md', wireframes: 'docs/plans/x.wireframes.html' } } };
    assert.equal(taskDocPaths(dir, m, '/store/t').repo, null);
    m.task.docs.plan = path.resolve('/abs/x.md');
    assert.equal(taskDocPaths(dir, m, '/store/t').repo, null);
  });
});

describe('the plans_dir rule', () => {
  const good = ['docs/plans', 'design/specs/', 'Plans', 'a/b/c'];
  const bad = ['/abs', '../up', 'docs/../x', 'C:/x', '~/plans', '.git', '.shipline/plans', 'a/.ssh', '.aws/x', 'a//b', './docs'];

  test('lib.mjs and setup-schema.mjs agree', () => {
    for (const v of good) {
      assert.ok(cleanPlansDir(v), v);
      assert.equal(plansDirError(v), null, v);
    }
    for (const v of bad) {
      assert.equal(cleanPlansDir(v), null, v);
      assert.ok(plansDirError(v), v);
    }
    assert.equal(plansDirError(false), null, 'false is valid: keep plans out of the repo');
    assert.equal(cleanPlansDir('design/specs/'), 'design/specs');
  });

  test("an accepted folder is one the UI's file reader serves; each refused folder segment is one it refuses", () => {
    for (const v of good) assert.equal(isSecretFile(`${cleanPlansDir(v)}/t.md`), false, v);
    for (const seg of ['.git', '.shipline', '.ssh', '.aws']) assert.equal(isSecretFile(`${seg}/t.md`), true, seg);
  });
});

describe('the task view (Documents tab, review panel)', () => {
  test('repo docs are listed with repoPath when written; the store copies of those names are not', () => {
    setPlansDir(null);
    const { slug } = start('Viewed');
    const { plan } = manifestOf(slug).task.docs;
    // The store of this temp repo (the UI server reads $SHIPLINE_HOME of its own process).
    process.env.SHIPLINE_HOME = homeFor(dir);
    const view = () => makeTaskView({ repo: { root: dir } })(readTask(dir, taskDir(slug)));
    try {
      writeFileSync(path.join(taskDir(slug), 'plan.md'), 'stale store copy\n');
      writeFileSync(path.join(taskDir(slug), 'brief.md'), '# Brief\n');
      assert.deepEqual(
        view()
          .files.filter((f) => f.name.endsWith('.md') || f.name.endsWith('.html'))
          .map((f) => [f.name, f.repoPath]),
        [['brief.md', undefined]],
        'no repo plan yet: nothing for plan.md, and the store copy is not shown',
      );
      write(plan, PLAN);
      const files = view().files;
      assert.deepEqual(files.find((f) => f.name === 'plan.md').repoPath, plan);
      assert.ok(files.some((f) => f.name === 'brief.md' && !f.repoPath));
    } finally {
      rmSync(path.join(dir, 'docs'), { recursive: true, force: true });
    }
  });
});
