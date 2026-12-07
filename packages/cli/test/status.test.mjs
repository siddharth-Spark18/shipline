// `stage.mjs status` for humans. Without a session it lists the unfinished tasks of the current branch (all of them
// outside git) instead of failing; with one it prints a short status by default (the nine steps, the two recorded
// answers, the checks, the current step), and --verbose adds the step guidance and the full store paths.
// Runs the vendored stage.mjs of real temp repos. Node 18+ (test:hooks).
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { git, makeRepo, removeDir, runInit, stage, storeOf, tmpDir } from './helpers.mjs';

const dirs = [];
after(() => dirs.forEach(removeDir));

describe('status without a session', () => {
  let dir;
  before(() => {
    dir = makeRepo({ commitInit: true });
    dirs.push(dir);
    // Two unfinished tasks on feat/add-export's branch and one on another branch; one finished task.
    assert.equal(stage(dir, ['start', '--title', 'Add export'], 'st1').code, 0);
    assert.equal(stage(dir, ['start', '--title', 'Fix crash', '--type', 'fix'], 'st2').code, 0);
    assert.equal(stage(dir, ['start', '--title', 'Done already'], 'st3').code, 0);
    const done = path.join(storeOf(dir), 'tasks', 'done-already', 'manifest.json');
    const m = JSON.parse(readFileSync(done, 'utf8'));
    for (const s of m.steps) s.status = 'done';
    m.complete = true;
    writeFileSync(done, JSON.stringify(m));
    // The fix task claims the same branch as the first task, so two tasks show there.
    const bug = path.join(storeOf(dir), 'tasks', 'fix-crash', 'manifest.json');
    const b = JSON.parse(readFileSync(bug, 'utf8'));
    b.task.branch = 'feat/add-export';
    writeFileSync(bug, JSON.stringify(b));
  });

  test('on a branch no task uses: "No unfinished tasks on <branch>." and exit 0', () => {
    const r = stage(dir, ['status']);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, 'No unfinished tasks on main.\n');
  });

  test('on a task\'s branch: its unfinished tasks with type and current step, and how to resume', () => {
    git(dir, 'checkout', '-q', '-b', 'feat/add-export');
    try {
      const r = stage(dir, ['status']);
      assert.equal(r.code, 0, r.stderr);
      const lines = r.stdout.split('\n');
      assert.equal(lines[0], 'Unfinished tasks on feat/add-export:');
      assert.deepEqual(lines.slice(1, 3).sort(), ['  add-export (feat) - current step: understand', '  fix-crash (fix) - current step: understand'].sort());
      assert.ok(!r.stdout.includes('done-already'));
      assert.match(r.stdout, /\nTo continue one, start Claude Code in this repo and run: node \.shipline\/bin\/stage\.mjs resume <slug>\n$/);
      const j = stage(dir, ['status', '--json']);
      assert.equal(j.code, 0, j.stderr);
      const data = JSON.parse(j.stdout);
      assert.equal(data.branch, 'feat/add-export');
      assert.deepEqual(data.tasks.map((t) => t.slug).sort(), ['add-export', 'fix-crash']);
      const fe = data.tasks.find((t) => t.slug === 'add-export');
      assert.deepEqual(fe, { slug: 'add-export', type: 'feat', step: 'understand', task_dir: path.join(storeOf(dir), 'tasks', 'add-export') });
    } finally {
      git(dir, 'checkout', '-q', 'main');
    }
  });

  test('outside a git repo: the branch is unknown, so every unfinished task is listed', () => {
    const plain = tmpDir('shipline-status-nogit-');
    dirs.push(plain);
    assert.equal(runInit(plain).code, 0);
    const none = stage(plain, ['status']);
    assert.equal(none.code, 0, none.stderr);
    assert.equal(none.stdout, 'No unfinished tasks.\n');
    assert.equal(stage(plain, ['start', '--title', 'One', '--type', 'docs'], 'p1').code, 0);
    assert.equal(stage(plain, ['start', '--title', 'Two', '--type', 'chore'], 'p2').code, 0);
    const r = stage(plain, ['status']);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /^Unfinished tasks:\n/);
    assert.match(r.stdout, /^ {2}one \(docs\) - current step: /m);
    assert.match(r.stdout, /^ {2}two \(chore\) - current step: /m);
    assert.equal(JSON.parse(stage(plain, ['status', '--json']).stdout).branch, null);
  });

  test('--task still works without a session (it is not the branch listing)', () => {
    const r = stage(dir, ['status', '--task', 'add-export']);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /^Task add-export \(feat\) branch: feat\/add-export$/m);
  });
});

describe('status with a session: short by default, --verbose for the rules and paths', () => {
  let dir;
  let taskDir;
  before(() => {
    dir = makeRepo({ commitInit: true });
    dirs.push(dir);
    assert.equal(stage(dir, ['start', '--title', 'Add export'], 'v1').code, 0);
    taskDir = path.join(storeOf(dir), 'tasks', 'add-export');
  });

  test('short: the step list, the answers, the checks, the current step and its document; no guidance or store path', () => {
    const r = stage(dir, ['status'], 'v1');
    assert.equal(r.code, 0, r.stderr);
    assert.equal(
      r.stdout,
      [
        'Task add-export (feat) branch: feat/add-export',
        '[>] understand',
        '[ ] explore',
        '[ ] plan',
        '[ ] build',
        '[ ] test',
        '[ ] verify',
        '[ ] review',
        '[ ] pr',
        '[ ] followup',
        '',
        'Plan approved by you: not asked yet',
        'Commit approved: not asked yet',
        'Checks: not run',
        '',
        'Current step: Understand [understand]',
        'Document: brief.md (not written yet)',
        '(--verbose adds the step guidance and full paths)',
        '',
      ].join('\n'),
    );
    assert.ok(!r.stdout.includes(taskDir));
  });

  test('--verbose: the full store path and the step guidance', () => {
    const r = stage(dir, ['status', '--verbose'], 'v1');
    assert.equal(r.code, 0, r.stderr);
    assert.ok(r.stdout.startsWith(`Task ${taskDir} (feat)\n`), r.stdout);
    assert.match(r.stdout, /Current step: Understand \[understand\] \(1 of 9\)/);
    assert.ok(r.stdout.includes(`Document: ${path.join(taskDir, 'brief.md')}`));
    assert.match(r.stdout, /Read the request\. If it names a ticket/);
  });

  test('the document line drops "(not written yet)" once it exists; the plan step names its fixed question', () => {
    writeFileSync(path.join(taskDir, 'brief.md'), '# Brief\n');
    assert.match(stage(dir, ['status'], 'v1').stdout, /^Document: brief\.md$/m);
    assert.equal(stage(dir, ['step', 'explore'], 'v1').code, 0);
    assert.equal(stage(dir, ['step', 'plan'], 'v1').code, 0);
    const r = stage(dir, ['status'], 'v1');
    assert.match(r.stdout, /^Current step: Plan \[plan\]$/m);
    assert.match(r.stdout, /^Fixed question to ask: "Approve this plan and start building\?" \(options: "Approve", "Not yet"\)$/m);
    assert.match(r.stdout, /^\[x\] understand$/m);
  });

  test('the test step shows the recorded check results; the pr step names the commit question', () => {
    assert.equal(stage(dir, ['step', 'build'], 'v1').code, 0);
    assert.equal(stage(dir, ['step', 'test'], 'v1').code, 0);
    const cfg = path.join(dir, '.shipline', 'config.yml');
    writeFileSync(cfg, readFileSync(cfg, 'utf8').replace('  test: ""', `  test: '"${process.execPath}" -e "0"'`));
    assert.equal(stage(dir, ['check'], 'v1').code, 0);
    assert.match(stage(dir, ['status'], 'v1').stdout, /^Checks: test ✓ /m);
    assert.equal(stage(dir, ['step', 'verify', '--skip', 'covered by the test run'], 'v1').code, 0);
    assert.equal(stage(dir, ['step', 'review', '--skip', 'tiny change'], 'v1').code, 0);
    assert.equal(stage(dir, ['step', 'pr'], 'v1').code, 0);
    const r = stage(dir, ['status'], 'v1');
    assert.match(r.stdout, /^\[-\] verify \(covered by the test run\)$/m);
    assert.match(r.stdout, /^Fixed question to ask: "Ready to commit and raise the PR\?" \(options: "Yes, commit and raise the PR", "Not yet"\)$/m);
  });
});
