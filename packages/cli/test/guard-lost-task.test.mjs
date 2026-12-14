// The guard's lost-task warning, and that a step order never blocks anything, on a real temp repo.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { git, hook, makeRepo, removeDir, stage, storeOf } from './helpers.mjs';

let dir;
let task; // { dir, branch } of the feature task started by session s1 (dir is the absolute store path)
const marker = (name) => path.join(storeOf(dir), 'state', `${name}.lost-warned`);

const edit = (session, file = 'src/a.js') => ({
  session_id: session,
  cwd: dir,
  hook_event_name: 'PreToolUse',
  tool_name: 'Edit',
  tool_input: { file_path: path.isAbsolute(file) ? file : path.join(dir, file), old_string: 'a', new_string: 'b' },
});

const lostMessage = (branch, taskDir) =>
  `Shipline: branch ${branch} belongs to unfinished task ${taskDir}, but this session isn't tracking it, ` +
  `so its progress isn't shown. Run: node .shipline/bin/stage.mjs resume ${taskDir}`;

before(() => {
  dir = makeRepo({ commitInit: true });
  const r = stage(dir, ['start', '--title', 'Add export'], 's1');
  assert.equal(r.code, 0, r.stderr);
  const taskDir = path.join(storeOf(dir), 'tasks', 'add-export');
  assert.ok(r.stdout.includes(`Started feat task in ${taskDir}`), r.stdout);
  const manifest = JSON.parse(readFileSync(path.join(taskDir, 'manifest.json'), 'utf8'));
  task = { dir: taskDir, branch: manifest.task.branch };
  assert.ok(!existsSync(path.join(dir, 'docs')), 'nothing is written to the repo');
  assert.equal(task.branch, 'feat/add-export');
  // stage.mjs only suggests the branch; it doesn't create it.
  git(dir, 'switch', '-q', '-c', task.branch);
});

after(() => removeDir(dir));

describe('lost-task warning', () => {
  test('a session with no state file on a task branch is warned once', () => {
    const first = hook(dir, 'guard.mjs', edit('s2'));
    assert.equal(first.code, 0);
    assert.deepEqual(first.json, { systemMessage: lostMessage(task.branch, task.dir) });
    assert.ok(existsSync(marker('s2')));

    const second = hook(dir, 'guard.mjs', edit('s2'));
    assert.equal(second.code, 0);
    assert.equal(second.stdout, '');
  });

  test('the marker file name uses safeId for unusual session ids', () => {
    const r = hook(dir, 'guard.mjs', edit('a/b:c'));
    assert.equal(r.json.systemMessage, lostMessage(task.branch, task.dir));
    assert.ok(existsSync(marker('a_b_c')));
  });

  test('a Write and a NotebookEdit warn too, once per session', () => {
    for (const [tool, session] of [['Write', 's-write'], ['NotebookEdit', 's-nb']]) {
      const input = { session_id: session, cwd: dir, tool_name: tool, tool_input: { file_path: path.join(dir, 'src/a.js'), notebook_path: path.join(dir, 'n.ipynb') } };
      const r = hook(dir, 'guard.mjs', input);
      assert.equal(r.code, 0);
      assert.deepEqual(r.json, { systemMessage: lostMessage(task.branch, task.dir) }, tool);
      assert.equal(hook(dir, 'guard.mjs', input).stdout, '', `${tool} again`);
    }
  });

  test('a Read, the workflow Skill, a Bash call (stage.mjs included) and a question warn nothing and leave no marker', () => {
    const calls = [
      ['Read', { file_path: path.join(dir, 'src/a.js') }],
      ['Skill', { skill: 'shipline-workflow' }],
      ['Bash', { command: 'node .shipline/bin/stage.mjs start --title x' }],
      ['Bash', { command: 'git commit -m x' }],
      ['AskUserQuestion', { questions: [] }],
    ];
    calls.forEach(([tool, tool_input], i) => {
      const session = `s-quiet-${i}`;
      const r = hook(dir, 'guard.mjs', { session_id: session, cwd: dir, tool_name: tool, tool_input });
      assert.equal(r.code, 0, tool);
      assert.ok(!r.stdout.includes('belongs to unfinished task'), `${tool}: ${r.stdout}`);
      assert.ok(!existsSync(marker(session)), `${tool} writes no marker`);
    });
    // The first edit after them still warns.
    const first = hook(dir, 'guard.mjs', edit('s-quiet-0'));
    assert.deepEqual(first.json, { systemMessage: lostMessage(task.branch, task.dir) });
  });

  test('on a branch that no task uses, nothing is printed and no marker is written', () => {
    git(dir, 'switch', '-q', '-c', 'unrelated');
    try {
      const r = hook(dir, 'guard.mjs', edit('s3'));
      assert.equal(r.code, 0);
      assert.equal(r.stdout, '');
      assert.ok(!existsSync(marker('s3')));
    } finally {
      git(dir, 'switch', '-q', task.branch);
    }
  });

  test('a finished task on the branch is not "lost"', () => {
    const file = path.join(task.dir, 'manifest.json');
    const original = readFileSync(file, 'utf8');
    const m = JSON.parse(original);
    for (const s of m.steps) s.status = 'done';
    m.complete = true;
    writeFileSync(file, JSON.stringify(m));
    try {
      const r = hook(dir, 'guard.mjs', edit('s4'));
      assert.equal(r.stdout, '');
    } finally {
      writeFileSync(file, original);
    }
  });

  test('an error on this path (broken config.yml) still exits 0 without denying', () => {
    const file = path.join(dir, '.shipline', 'config.yml');
    const original = readFileSync(file, 'utf8');
    writeFileSync(file, 'branch_pattern: [unclosed\n  bad: indent\n');
    try {
      const r = hook(dir, 'guard.mjs', edit('s5'));
      assert.equal(r.code, 0);
      assert.ok(!r.stdout.includes('"deny"'));
    } finally {
      writeFileSync(file, original);
    }
  });

  test('the session that owns the task gets no lost-task warning', () => {
    const r = hook(dir, 'guard.mjs', edit('s1'));
    assert.equal(r.code, 0);
    assert.ok(!r.stdout.includes('belongs to unfinished task'), r.stdout);
  });
});

describe('no step order is enforced', () => {
  test('a source edit and a commit in the first step are not denied', () => {
    const r = hook(dir, 'guard.mjs', edit('s1'));
    assert.equal(r.code, 0);
    assert.equal(r.stdout, '');
    const c = hook(dir, 'guard.mjs', { session_id: 's1', cwd: dir, tool_name: 'Bash', tool_input: { command: 'git commit -m wip' } });
    assert.equal(c.stdout, '');
  });

  test('an artifact write (in the store, outside the repo) is allowed', () => {
    const r = hook(dir, 'guard.mjs', edit('s1', `${task.dir}/plan.md`));
    assert.equal(r.stdout, '');
  });
});
