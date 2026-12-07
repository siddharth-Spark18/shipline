// The SessionStart hook: the resume list, auto-binding to the task on the current branch, the stale count, the session
// id export, and no setup nudge any more. Runs the vendored hook on a real temp repo. Node 18+ (test:hooks).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { git, hook, makeRepo, removeDir, run, stage, storeOf, tmpDir } from './helpers.mjs';
import { HOOK_NODE } from './helpers.mjs';

let dir;
let tasks; // the store's tasks/ folder

before(() => {
  dir = makeRepo({ commitInit: true });
  tasks = path.join(storeOf(dir), 'tasks');
  // A task at its explore step, an untouched one, and a finished one that is not listed.
  assert.equal(stage(dir, ['start', '--title', 'Add export', '--ticket', 'll-12'], 's1').code, 0);
  assert.equal(stage(dir, ['step', 'explore'], 's1').code, 0);
  assert.equal(stage(dir, ['start', '--title', 'Fix crash', '--type', 'fix'], 's2').code, 0);
  assert.equal(stage(dir, ['start', '--title', 'Done already'], 's3').code, 0);
  assert.equal(stage(dir, ['finish'], 's3').code, 0);
  assert.ok(!existsSync(path.join(dir, 'docs')), 'stage.mjs wrote nothing into the repo');
  git(dir, 'switch', '-q', '-c', 'feat/LL-12-add-export');
});

after(() => removeDir(dir));

test('a new session on the branch of exactly one open task is bound to it and told about the other session', () => {
  const now = hook(dir, 'session-start.mjs', { session_id: 'fresh', cwd: dir, hook_event_name: 'SessionStart', source: 'clear' });
  assert.equal(now.code, 0, now.stderr);
  const ctx = now.json.hookSpecificOutput.additionalContext;
  assert.equal(now.json.hookSpecificOutput.hookEventName, 'SessionStart');
  assert.equal(now.json.systemMessage, undefined, 'no setup nudge');
  const lines = ctx.split('\n');
  assert.equal(lines[0], 'Shipline is installed. Session id: fresh (stage commands read $SHIPLINE_SESSION, or pass --session fresh).');
  assert.equal(lines[1], 'Shipline: continuing task LL-12-add-export (feat), current step "explore". Run: node .shipline/bin/stage.mjs status');
  assert.match(lines[2], /^Another Claude session \(s1\) was working on this task \d+ min ago\. Both sessions now see it; avoid editing the same files\.$/);
  assert.equal(lines.length, 3);
  const state = JSON.parse(readFileSync(path.join(storeOf(dir), 'state', 'fresh.json'), 'utf8'));
  assert.equal(state.task_dir, path.join(tasks, 'LL-12-add-export'));
  assert.equal(JSON.parse(readFileSync(path.join(tasks, 'LL-12-add-export', 'owner.json'), 'utf8')).session, 'fresh');
});

test('a chat started in the Shipline UI is not bound to the branch task; the task is listed to offer instead', () => {
  process.env.SHIPLINE_UI_CHAT = '1';
  try {
    const r = hook(dir, 'session-start.mjs', { session_id: 'ui-chat', cwd: dir, hook_event_name: 'SessionStart' });
    assert.equal(r.code, 0, r.stderr);
    const ctx = r.json.hookSpecificOutput.additionalContext;
    assert.ok(!ctx.includes('continuing task'), ctx);
    assert.match(ctx, /- LL-12-add-export \[feat\]: .*\(matches the current git branch, likely this one\)/);
    assert.ok(!existsSync(path.join(storeOf(dir), 'state', 'ui-chat.json')), 'no binding written');
  } finally {
    delete process.env.SHIPLINE_UI_CHAT;
  }
});

test('a session already bound to a task is told so', () => {
  const r = hook(dir, 'session-start.mjs', { session_id: 's2', cwd: dir });
  assert.ok(r.json.hookSpecificOutput.additionalContext.includes(`already working on task ${path.join(tasks, 'fix-crash')}`), r.stdout);
});

test('an odd session id and a branch no task uses: the list of unfinished tasks by step, with their age', () => {
  git(dir, 'switch', '-q', '-c', 'other');
  try {
    const r = hook(dir, 'session-start.mjs', { session_id: 'x/y z', cwd: dir });
    const ctx = r.json.hookSpecificOutput.additionalContext;
    assert.match(ctx, /Session id: x_y_z /);
    assert.match(ctx, /^Unfinished Shipline tasks \(offer to resume; if several, list them and ask which\):$/m);
    assert.match(ctx, /^- fix-crash \[fix\]: nothing done yet, current step: understand \(0d ago\)$/m);
    assert.match(ctx, /^- LL-12-add-export \[feat\]: understand done, current step: explore \(0d ago\)$/m);
    assert.ok(!ctx.includes('done-already'), 'a finished task is not listed');
    assert.ok(!ctx.includes('matches the current git branch'));
    assert.ok(ctx.includes('To resume: node .shipline/bin/stage.mjs resume <task folder>'));
  } finally {
    git(dir, 'switch', '-q', 'feat/LL-12-add-export');
  }
});

test('with the default config there is no systemMessage, and a repo that never ran /shipline-setup is not nagged', () => {
  const r = hook(dir, 'session-start.mjs', { session_id: 'nonudge', cwd: dir });
  assert.equal(r.json.systemMessage, undefined);
  assert.ok(!existsSync(path.join(storeOf(dir), 'state', 'setup-nudged')));
});

test('CLAUDE_ENV_FILE gets the SHIPLINE_SESSION export', () => {
  const envDir = tmpDir();
  try {
    const envFile = path.join(envDir, 'env');
    writeFileSync(envFile, '');
    const withEnv = run(HOOK_NODE, [path.join(dir, '.shipline', 'bin', 'session-start.mjs')], {
      cwd: dir,
      input: JSON.stringify({ session_id: 'abc', cwd: dir }),
      env: { CLAUDE_ENV_FILE: envFile },
    });
    assert.equal(withEnv.code, 0);
    assert.equal(readFileSync(envFile, 'utf8'), 'export SHIPLINE_SESSION=abc\n');
  } finally {
    removeDir(envDir);
  }
});
