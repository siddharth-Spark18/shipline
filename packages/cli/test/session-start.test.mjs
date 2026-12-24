// The SessionStart hook: the resume list, auto-binding to the task on the current branch, the stale count, the session
// id export, and no setup nudge any more. Runs the vendored hook on a real temp repo. Node 18+ (test:hooks).
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { TEMPLATES, git, hook, makeRepo, removeDir, run, stage, storeOf, tmpDir } from './helpers.mjs';
import { detectStacks } from '../templates/shipline/bin/lib.mjs';
import { HOOK_NODE } from './helpers.mjs';

let dir;
let tasks; // the store's tasks/ folder

before(() => {
  dir = makeRepo({ commitInit: true });
  tasks = path.join(storeOf(dir), 'tasks');
  // A task at its plan step, an untouched one, and a finished one that is not listed.
  assert.equal(stage(dir, ['start', '--title', 'Add export', '--ticket', 'll-12'], 's1').code, 0);
  assert.equal(stage(dir, ['step', 'plan'], 's1').code, 0);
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
  assert.equal(lines[1], 'Security rules: `.claude/skills/shipline-workflow/security/core.md`. The builder and the reviewer read them.');
  assert.equal(lines[2], 'Shipline: continuing task LL-12-add-export (feat), current step "Plan" (`plan`). Run: node .shipline/bin/stage.mjs status');
  assert.match(lines[3], /^Another Claude session \(s1\) was working on this task \d+ min ago\. Both sessions now see it; avoid editing the same files\.$/);
  assert.equal(lines.length, 4);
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
    assert.match(ctx, /^- fix-crash \[fix\]: nothing done yet, current step: Understand \(understand\) \(0d ago\)$/m);
    assert.match(ctx, /^- LL-12-add-export \[feat\]: understand done, current step: Plan \(plan\) \(0d ago\)$/m);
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

// 4.2.0: detectStacks (lib.mjs) and the "Security rules:" line it feeds.
describe('detectStacks', () => {
  const dirs = [];
  after(() => dirs.forEach(removeDir));
  const repoWith = (files) => {
    const d = tmpDir('shipline-stacks-');
    dirs.push(d);
    for (const [rel, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(d, rel)), { recursive: true });
      writeFileSync(path.join(d, rel), text);
    }
    return d;
  };
  const pkg = (deps = {}, dev = {}) => JSON.stringify({ dependencies: deps, devDependencies: dev });
  const ids = (d) => detectStacks(d).map((s) => s.id);

  test('nothing detected: no stacks', () => {
    assert.deepEqual(ids(repoWith({ 'README.md': 'x' })), []);
    assert.deepEqual(ids(repoWith({ 'package.json': pkg({ lodash: '1' }) })), []);
  });

  test('each rule: next, express, supabase (package or folder), firebase (package or json), aws-s3, fastapi, llm, spa', () => {
    assert.deepEqual(ids(repoWith({ 'package.json': pkg({ next: '15', react: '19' }) })), ['nextjs'], 'next wins over spa');
    assert.deepEqual(ids(repoWith({ 'package.json': pkg({ express: '4' }) })), ['express']);
    assert.deepEqual(ids(repoWith({ 'package.json': pkg({ '@supabase/supabase-js': '2' }) })), ['supabase']);
    assert.deepEqual(ids(repoWith({ 'supabase/config.toml': '' })), ['supabase']);
    assert.deepEqual(ids(repoWith({ 'package.json': pkg({ 'firebase-admin': '12' }) })), ['firebase']);
    assert.deepEqual(ids(repoWith({ 'firebase.json': '{}' })), ['firebase']);
    assert.deepEqual(ids(repoWith({ 'package.json': pkg({ '@aws-sdk/client-s3': '3' }) })), ['aws-s3']);
    assert.deepEqual(ids(repoWith({ 'package.json': pkg({ 'aws-sdk': '2' }) })), ['aws-s3']);
    assert.deepEqual(ids(repoWith({ 'pyproject.toml': '[project]\ndependencies = ["fastapi>=0.110", "uvicorn"]\n' })), ['fastapi']);
    assert.deepEqual(ids(repoWith({ 'requirements.txt': 'FastAPI==0.110\n' })), ['fastapi']);
    assert.deepEqual(ids(repoWith({ 'requirements.txt': 'flask==3\n' })), []);
    for (const dep of ['openai', '@anthropic-ai/sdk', 'anthropic', 'ai', 'langchain', '@langchain/core']) assert.deepEqual(ids(repoWith({ 'package.json': pkg({ [dep]: '1' }) })), ['llm'], dep);
    assert.deepEqual(ids(repoWith({ 'requirements.txt': 'anthropic\n' })), ['llm']);
    for (const dep of ['react', 'vue', 'svelte', 'vite']) assert.deepEqual(ids(repoWith({ 'package.json': pkg({}, { [dep]: '1' }) })), ['spa'], dep);
  });

  test('monorepos: the package.json files one level under packages/, apps/ and services/ count; deeper ones and dot folders do not', () => {
    const d = repoWith({
      'package.json': JSON.stringify({ name: 'root', private: true }),
      'packages/ui/package.json': pkg({ react: '19' }, { vite: '6' }),
      'apps/web/package.json': pkg({ next: '15' }),
      'services/api/package.json': pkg({ express: '4' }),
      'packages/deep/inner/package.json': pkg({ firebase: '10' }),
      'packages/.hidden/package.json': pkg({ openai: '4' }),
    });
    // next anywhere in the repo means "without next" fails for spa.
    assert.deepEqual(ids(d), ['nextjs', 'express']);
    assert.deepEqual(detectStacks(d).map((s) => s.name), ['Next.js', 'Express']);
  });

  test('the SessionStart context names core.md only, or core.md plus the stack files with what was detected', () => {
    const none = repoWith({ 'README.md': 'x' });
    const withStacks = repoWith({ 'package.json': pkg({ next: '15', '@supabase/supabase-js': '2' }) });
    for (const d of [none, withStacks]) {
      git(d, 'init', '-q');
      mkdirSync(path.join(d, '.shipline'), { recursive: true });
      writeFileSync(path.join(d, '.shipline', 'config.yml'), 'plans_dir: docs/plans\n');
      mkdirSync(path.join(d, '.shipline', 'bin'), { recursive: true });
      for (const f of readdirSync(path.join(TEMPLATES, 'bin'))) copyFileSync(path.join(TEMPLATES, 'bin', f), path.join(d, '.shipline', 'bin', f));
    }
    const ctx = (d) => hook(d, 'session-start.mjs', { session_id: 'stk', cwd: d, hook_event_name: 'SessionStart', source: 'startup' }).json.hookSpecificOutput.additionalContext;
    assert.ok(ctx(none).includes('Security rules: `.claude/skills/shipline-workflow/security/core.md`. The builder and the reviewer read them.'));
    assert.ok(!ctx(none).includes('detected'));
    assert.ok(
      ctx(withStacks).includes('Security rules: `.claude/skills/shipline-workflow/security/core.md`, plus `.claude/skills/shipline-workflow/security/stack-nextjs.md`, `.claude/skills/shipline-workflow/security/stack-supabase.md` (detected: Next.js, Supabase).'),
      ctx(withStacks),
    );
  });
});
