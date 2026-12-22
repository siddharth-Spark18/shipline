// The task lifecycle on the standard path: abandon and title collisions, ownership, `status --all`, unbinding on `finish`
// and `last_task`, `explain`, the guard's non-interactive asks, SessionStart auto-bind and worktree roots. Runs the vendored
// scripts of real temp repos. Node 18+ (test:hooks).
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { git, homeFor, hook, makeRepo, removeDir, run, stage, storeOf, tmpDir, HOOK_NODE } from './helpers.mjs';
import { findRoot, listAllTasks, listOpenTasks } from '../templates/shipline/bin/lib.mjs';

let dir;
const tasksOf = (d = dir) => path.join(storeOf(d), 'tasks');
const stateOf = (session, d = dir) => path.join(storeOf(d), 'state', `${session}.json`);
const readState = (session, d = dir) => JSON.parse(readFileSync(stateOf(session, d), 'utf8'));
const manifestOf = (slug, d = dir) => JSON.parse(readFileSync(path.join(tasksOf(d), slug, 'manifest.json'), 'utf8'));
const writeManifest = (slug, m, d = dir) => writeFileSync(path.join(tasksOf(d), slug, 'manifest.json'), JSON.stringify(m, null, 2));
const ownerOf = (slug, d = dir) => JSON.parse(readFileSync(path.join(tasksOf(d), slug, 'owner.json'), 'utf8'));
// The lib functions read the store of $SHIPLINE_HOME; point this process at the temp repo's own home for the call.
function inStore(d, fn) {
  const saved = process.env.SHIPLINE_HOME;
  process.env.SHIPLINE_HOME = homeFor(d);
  try {
    return fn();
  } finally {
    process.env.SHIPLINE_HOME = saved;
  }
}
let uniq = 0;
const nextSession = (p = 'ls') => `${p}${++uniq}`;

// The guard hook for one tool call; `env` adds environment. Returns { json, hso, decision, reason }.
function guard(session, tool, toolInput, { env, cwd = dir, root = dir } = {}) {
  const r = run(HOOK_NODE, [path.join(root, '.shipline', 'bin', 'guard.mjs')], {
    cwd,
    input: JSON.stringify({ session_id: session, cwd, hook_event_name: 'PreToolUse', tool_name: tool, tool_input: toolInput }),
    env,
  });
  assert.equal(r.code, 0, r.stderr);
  const json = r.stdout.trim() ? JSON.parse(r.stdout) : null;
  const hso = (json && json.hookSpecificOutput) || null;
  return { json, hso, decision: hso ? hso.permissionDecision || null : null, reason: hso ? hso.permissionDecisionReason || '' : '' };
}
const edit = (session, file, opts) => guard(session, 'Edit', { file_path: path.join(opts && opts.root ? opts.root : dir, file), old_string: 'a', new_string: 'b' }, opts);
const bash = (session, command, opts) => guard(session, 'Bash', { command }, opts);
const headless = { SHIPLINE_NONINTERACTIVE: '1' };

const startTask = (title, session, extra = []) => {
  const r = stage(dir, ['start', '--title', title, ...extra], session);
  assert.equal(r.code, 0, r.stderr);
  return r;
};
// Every step done: the task is complete.
const completeManifest = (slug, d = dir) => {
  const m = manifestOf(slug, d);
  for (const s of m.steps) s.status = 'done';
  m.complete = true;
  writeManifest(slug, m, d);
};

before(() => {
  dir = makeRepo({ commitInit: true });
});
after(() => removeDir(dir));

describe('abandon and title collisions', () => {
  test('abandon: abandoned, unbound, hidden from open lists, shown by status --all; resume brings it back', () => {
    const s = nextSession();
    startTask('Old idea', s);
    const done = stage(dir, ['abandon', '--reason', 'not needed'], s);
    assert.equal(done.code, 0, done.stderr);
    assert.equal(done.stdout.trim(), 'Abandoned old-idea. Resume it any time with stage.mjs resume old-idea.');
    const ab = manifestOf('old-idea').abandoned;
    assert.equal(ab.reason, 'not needed');
    assert.ok(Date.parse(ab.at) > 0);
    assert.equal(existsSync(stateOf(s)), false, 'the binding is removed');
    assert.ok(!inStore(dir, () => listOpenTasks(dir)).some((t) => t.slug === 'old-idea'));
    const all = inStore(dir, () => listAllTasks(dir)).find((t) => t.slug === 'old-idea');
    assert.equal(all.state, 'abandoned');
    const st = stage(dir, ['status', '--all'], s);
    assert.equal(st.code, 0, st.stderr);
    assert.match(st.stdout, /^old-idea \(feat\) step: understand, .*\[abandoned\]$/m);
    // Resume clears it.
    const r = stage(dir, ['resume', 'old-idea'], s);
    assert.equal(r.code, 0, r.stderr);
    assert.equal(manifestOf('old-idea').abandoned, undefined);
    assert.equal(readState(s).task_dir, path.join(tasksOf(), 'old-idea'));
    assert.ok(inStore(dir, () => listOpenTasks(dir)).some((t) => t.slug === 'old-idea'));
  });

  test('abandon --task <folder> abandons that task; a complete or already abandoned task is refused', () => {
    const s = nextSession();
    startTask('Other task', nextSession());
    assert.equal(stage(dir, ['abandon', '--task', 'other-task'], s).code, 0);
    assert.ok(manifestOf('other-task').abandoned);
    const twice = stage(dir, ['abandon', '--task', 'other-task'], s);
    assert.equal(twice.code, 1);
    assert.match(twice.stderr, /already abandoned/);
    startTask('Done task', nextSession());
    completeManifest('done-task');
    const complete = stage(dir, ['abandon', '--task', 'done-task'], s);
    assert.equal(complete.code, 1);
    assert.match(complete.stderr, /is complete; there is nothing to abandon/);
  });

  test('a guard call from a session still bound to an abandoned task is an ordinary call', () => {
    const a = nextSession();
    const b = nextSession();
    startTask('Docs only', a);
    assert.equal(stage(dir, ['resume', 'docs-only'], b).code, 0);
    assert.equal(stage(dir, ['abandon'], a).code, 0);
    assert.equal(edit(b, 'src/a.js').decision, null);
  });

  test('a title whose folder exists (open, done or abandoned) gets -2, -3, and the branch follows', () => {
    const s1 = nextSession();
    const first = startTask('Same title', s1, ['--type', 'chore']);
    assert.match(first.stdout, /in .*tasks[\\/]same-title\n/);
    const second = startTask('Same title', nextSession(), ['--type', 'chore']);
    assert.match(second.stdout, /A task folder for "same-title" already exists; using same-title-2\./);
    assert.match(second.stdout, /Suggested branch: chore\/same-title-2\n/);
    const m2 = manifestOf('same-title-2');
    assert.equal(m2.task.title, 'Same title');
    assert.equal(m2.task.slug, 'same-title-2');
    // A finished and an abandoned one count too.
    completeManifest('same-title');
    startTask('Same title', nextSession());
    assert.ok(existsSync(path.join(tasksOf(), 'same-title-3', 'manifest.json')));
    assert.equal(stage(dir, ['abandon', '--task', 'same-title-3'], nextSession()).code, 0);
    startTask('Same title', nextSession());
    assert.ok(existsSync(path.join(tasksOf(), 'same-title-4', 'manifest.json')));
  });

  test('with a ticket the folder is <KEY>-<slug>-2; a ticket URL or an issue number becomes a key', () => {
    const r1 = stage(dir, ['start', '--title', 'Ticketed', '--ticket', 'ab-1'], nextSession());
    assert.equal(r1.code, 0, r1.stderr);
    const r2 = stage(dir, ['start', '--title', 'Ticketed', '--ticket', 'ab-1'], nextSession());
    assert.equal(r2.code, 0, r2.stderr);
    assert.ok(existsSync(path.join(tasksOf(), 'AB-1-ticketed-2', 'manifest.json')));
    const url = stage(dir, ['start', '--title', 'From url', '--ticket', 'https://acme.atlassian.net/browse/PROJ-7'], nextSession());
    assert.equal(url.code, 0, url.stderr);
    assert.equal(manifestOf('PROJ-7-from-url').task.key, 'PROJ-7');
    const num = stage(dir, ['start', '--title', 'Gh issue', '--ticket', '#42'], nextSession());
    assert.equal(num.code, 0, num.stderr);
    assert.equal(manifestOf('issue-42-gh-issue').task.key, 'issue-42');
    assert.match(num.stdout, /Suggested branch: feat\/issue-42-gh-issue/);
  });
});

describe('ownership', () => {
  test('start writes owner.json; resume while another session is active warns and takes ownership', () => {
    const a = nextSession();
    const b = nextSession();
    startTask('Shared task', a);
    assert.equal(ownerOf('shared-task').session, a);
    const r = stage(dir, ['resume', 'shared-task'], b);
    assert.equal(r.code, 0, r.stderr);
    assert.ok(r.stdout.startsWith(`Another Claude session (${a.slice(0, 8)}) was working on this task 0 min ago. Both sessions now see it; avoid editing the same files.\n`), r.stdout);
    assert.equal(ownerOf('shared-task').session, b);
    assert.equal(readState(a).task_dir, readState(b).task_dir, 'both stay bound');
  });

  test('a stale owner (over 10 minutes) gives no warning', () => {
    const a = nextSession();
    startTask('Stale owner', a);
    const f = path.join(tasksOf(), 'stale-owner', 'owner.json');
    writeFileSync(f, JSON.stringify({ session: a, last_seen: new Date(Date.now() - 11 * 60 * 1000).toISOString() }));
    const r = stage(dir, ['resume', 'stale-owner'], nextSession());
    assert.equal(r.code, 0, r.stderr);
    assert.ok(!r.stdout.includes('Another Claude session'), r.stdout);
  });

  test('a corrupt owner.json is treated as absent', () => {
    const a = nextSession();
    startTask('Corrupt owner', a);
    writeFileSync(path.join(tasksOf(), 'corrupt-owner', 'owner.json'), '{nope');
    const r = stage(dir, ['resume', 'corrupt-owner'], nextSession());
    assert.equal(r.code, 0, r.stderr);
    assert.ok(!r.stdout.includes('Another Claude session'));
  });

  test('the guard refreshes owner.json at most once a minute', () => {
    const s = nextSession();
    startTask('Heartbeat', s);
    const f = path.join(tasksOf(), 'heartbeat', 'owner.json');
    const old = new Date(Date.now() - 2 * 60 * 1000).toISOString();
    writeFileSync(f, JSON.stringify({ session: 'someone-else', last_seen: old }));
    edit(s, 'src/a.js');
    const o1 = ownerOf('heartbeat');
    assert.equal(o1.session, s);
    assert.ok(Date.parse(o1.last_seen) > Date.parse(old));
    edit(s, 'src/a.js');
    assert.equal(ownerOf('heartbeat').last_seen, o1.last_seen, 'throttled: no write within 60 s');
  });
});

describe('status --all', () => {
  test('lists every task with type, step, age, branch and marker (with or without a session)', () => {
    const s = nextSession();
    startTask('Listed open', s);
    startTask('Listed done', nextSession(), ['--type', 'docs']);
    completeManifest('listed-done');
    for (const session of [s, null]) {
      const r = stage(dir, ['status', '--all'], session);
      assert.equal(r.code, 0, r.stderr);
      assert.match(r.stdout, /^listed-open \(feat\) step: understand, today, branch: feat\/listed-open$/m);
      assert.match(r.stdout, /^listed-done \(docs\) step: none, .*\[done\]$/m);
    }
    const j = JSON.parse(stage(dir, ['status', '--all', '--json'], null).stdout);
    assert.ok(j.tasks.some((t) => t.slug === 'listed-open' && t.state === 'open' && t.step === 'understand' && t.type === 'feat'));
    assert.ok(j.tasks.some((t) => t.slug === 'listed-done' && t.state === 'done'));
  });
});

describe('finish: unbind on completion, and last_task', () => {
  test('finishing unbinds the session, keeps last_task, and the prompt hook treats the next request as new', () => {
    const s = nextSession();
    startTask('Finish me', s);
    const r = stage(dir, ['finish'], s);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /This session is no longer tracking a task/);
    const st = readState(s);
    assert.equal(st.task_dir, undefined);
    assert.equal(st.last_task, path.join(tasksOf(), 'finish-me'));
    const p = hook(dir, 'prompt-submit.mjs', { session_id: s, cwd: dir, prompt: 'next thing' });
    assert.equal(p.json.hookSpecificOutput.additionalContext, 'If this is a task, follow the Shipline standard path (the shipline-workflow skill). Quick questions and chatter are not tasks.');
    assert.equal(edit(s, 'src/a.js').decision, null);
  });

  test('status with no binding and no --task uses last_task and says so on stderr; other commands need a bound task', () => {
    const s = nextSession();
    startTask('Summarise me', s);
    assert.equal(stage(dir, ['finish'], s).code, 0);
    const status = stage(dir, ['status'], s);
    assert.equal(status.code, 0, status.stderr);
    assert.match(status.stderr, /\(task .*summarise-me, finished in this session\)/);
    assert.match(status.stdout, /All steps are done/);
    const step = stage(dir, ['step', 'plan'], s);
    assert.equal(step.code, 1);
    assert.match(step.stderr, /No task in this session\. Start one with `stage\.mjs start --title …` or resume one \(`stage\.mjs status --all`\)\./);
    // A session that never finished a task gets no such fallback.
    assert.equal(stage(dir, ['check'], nextSession()).code, 1);
  });

  test('starting another task replaces last_task', () => {
    const s = nextSession();
    startTask('First done', s);
    assert.equal(stage(dir, ['finish'], s).code, 0);
    startTask('Second one', s);
    const st = readState(s);
    assert.equal(st.last_task, undefined);
    assert.equal(st.task_dir, path.join(tasksOf(), 'second-one'));
  });

  test('a task finished through a skip unbinds too; --task of another task leaves the binding', () => {
    const s = nextSession();
    startTask('Skip to the end', s);
    assert.equal(stage(dir, ['step', 'explore'], s).code, 0);
    for (const id of ['explore', 'plan', 'build', 'test', 'verify', 'review', 'pr', 'followup']) {
      const r = stage(dir, ['step', id, '--skip', 'not needed here'], s);
      assert.equal(r.code, 0, `${id}: ${r.stderr}`);
    }
    assert.equal(manifestOf('skip-to-the-end').complete, true);
    assert.equal(readState(s).task_dir, undefined);
  });

  test('finish --task of another task leaves this session bound', () => {
    const s = nextSession();
    startTask('Keep bound', s);
    startTask('Finish elsewhere', nextSession());
    const other = stage(dir, ['finish', '--task', 'finish-elsewhere'], s);
    assert.equal(other.code, 0, other.stderr);
    assert.equal(readState(s).task_dir, path.join(tasksOf(), 'keep-bound'));
    assert.doesNotMatch(other.stdout, /no longer tracking/);
  });
});

describe('explain', () => {
  test('a rail: its id, level and config key', () => {
    const s = nextSession();
    assert.equal(bash(s, 'cat .env').decision, 'deny'); // no task needed
    const r = stage(dir, ['explain'], s);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /guardrail print_credentials \(currently deny\)/);
    assert.match(r.stdout, /rails\.print_credentials: ask\|off: in the Shipline app, Settings > Workflow; with the CLI, \.shipline\/config\.yml\./);
  });

  test('a protected path (an ask) names its protected_paths entry', () => {
    const s = nextSession();
    assert.equal(edit(s, 'migrations/001.sql').decision, 'ask');
    const r = stage(dir, ['explain'], s);
    assert.match(r.stdout, /asked about Edit/);
    assert.match(r.stdout, /protected_paths entry migrations\/\*\*/);
  });

  test('the last decision wins; nothing recorded prints the plain message', () => {
    const s = nextSession();
    assert.equal(stage(dir, ['explain'], s).stdout.trim(), 'No Shipline denial recorded for this session.');
    bash(s, 'cat .env');
    edit(s, 'migrations/001.sql');
    assert.match(stage(dir, ['explain'], s).stdout, /protected_paths/);
    writeFileSync(path.join(storeOf(dir), 'state', `${s}.decision.json`), '{nope');
    assert.equal(stage(dir, ['explain'], s).stdout.trim(), 'No Shipline denial recorded for this session.', 'a corrupt record is absent');
  });
});

describe('the non-interactive guard', () => {
  test('the guard returns an ask as a deny, with the suffix, and records it as a deny', () => {
    const s = nextSession();
    const normal = bash(s, 'source .env && echo ok');
    assert.equal(normal.decision, 'ask');
    const r = bash(s, 'source .env && echo ok', { env: headless });
    assert.equal(r.decision, 'deny');
    assert.ok(r.reason.endsWith("(non-interactive run: this needs a developer's approval)"), r.reason);
    const rec = JSON.parse(readFileSync(path.join(storeOf(dir), 'state', `${s}.decision.json`), 'utf8'));
    assert.equal(rec.decision, 'deny');
    assert.equal(rec.kind, 'rail');
    assert.equal(rec.id, 'print_credentials');
    // A protected path too.
    assert.equal(edit(s, 'migrations/001.sql', { env: headless }).decision, 'deny');
  });
});

describe('SessionStart auto-bind', () => {
  let repo;
  const start = (session, source = 'startup', extra = {}) => hook(repo, 'session-start.mjs', { session_id: session, cwd: repo, hook_event_name: 'SessionStart', source, ...extra });
  const ctx = (r) => r.json.hookSpecificOutput.additionalContext;
  const bindingOf = (session) => (existsSync(stateOf(session, repo)) ? readState(session, repo) : null);
  const taskIn = (title, session, type = 'fix') => {
    const r = stage(repo, ['start', '--title', title, '--type', type], session);
    assert.equal(r.code, 0, r.stderr);
  };

  before(() => {
    repo = makeRepo({ commitInit: true });
  });
  after(() => removeDir(repo));

  test('one open task on the branch: a new session (source clear) is bound, with the "continuing" context', () => {
    taskIn('Auto one', 'first');
    git(repo, 'switch', '-q', '-c', 'fix/auto-one');
    const r = start('after-clear', 'clear');
    assert.equal(r.code, 0, r.stderr);
    assert.match(ctx(r), /Shipline: continuing task auto-one \(fix\), current step "understand"\. Run: node \.shipline\/bin\/stage\.mjs status/);
    assert.equal(bindingOf('after-clear').task_dir, path.join(tasksOf(repo), 'auto-one'));
    assert.equal(ownerOf('auto-one', repo).session, 'after-clear');
    git(repo, 'switch', '-q', 'main');
  });

  test('an existing binding is kept (whatever the source); no task on the branch means no bind', () => {
    git(repo, 'switch', '-q', 'fix/auto-one');
    stage(repo, ['resume', 'auto-one'], 'bound-already');
    const r = start('bound-already', 'resume');
    assert.match(ctx(r), /This session is already working on task .*auto-one/);
    git(repo, 'switch', '-q', 'main');
    const none = start('on-main', 'startup');
    assert.equal(bindingOf('on-main'), null);
    assert.match(ctx(none), /Unfinished Shipline tasks/);
  });

  test('two open tasks on the branch: no bind, both listed', () => {
    taskIn('Auto two', 'second');
    const f = path.join(tasksOf(repo), 'auto-two', 'manifest.json');
    const m = JSON.parse(readFileSync(f, 'utf8'));
    m.task.branch = 'fix/auto-one';
    writeFileSync(f, JSON.stringify(m));
    git(repo, 'switch', '-q', 'fix/auto-one');
    try {
      const r = start('two-match', 'startup');
      assert.equal(bindingOf('two-match'), null);
      assert.match(ctx(r), /- auto-one \[fix\].*\(matches the current git branch, likely this one\)/);
      assert.match(ctx(r), /- auto-two \[fix\].*\(matches the current git branch, likely this one\)/);
    } finally {
      git(repo, 'switch', '-q', 'main');
      m.task.branch = 'fix/auto-two';
      writeFileSync(f, JSON.stringify(m));
    }
  });

  test('an abandoned task on the branch is not bound; a detached HEAD never binds; a task without a branch never binds', () => {
    git(repo, 'switch', '-q', 'fix/auto-one');
    try {
      assert.equal(stage(repo, ['abandon', '--task', 'auto-one'], 'abandoner').code, 0);
      const r = start('abandoned-match', 'startup');
      assert.equal(bindingOf('abandoned-match'), null);
      assert.ok(!/auto-one/.test(ctx(r)), 'an abandoned task is not even listed');
      stage(repo, ['resume', 'auto-one'], 'resumer'); // back to open
      git(repo, 'checkout', '-q', '--detach');
      const d = start('detached', 'startup');
      assert.equal(bindingOf('detached'), null);
      assert.match(ctx(d), /Unfinished Shipline tasks/);
    } finally {
      git(repo, 'switch', '-q', 'main');
    }
    const f = path.join(tasksOf(repo), 'auto-two', 'manifest.json');
    const m = JSON.parse(readFileSync(f, 'utf8'));
    delete m.task.branch;
    writeFileSync(f, JSON.stringify(m));
    git(repo, 'switch', '-q', '-c', 'whatever');
    const r = start('no-branch', 'startup');
    assert.equal(bindingOf('no-branch'), null);
    git(repo, 'switch', '-q', 'main');
    assert.match(ctx(r), /auto-two/);
  });

  test('a closed 2.x task on the branch is never bound, and start there makes a new task', () => {
    const slug = 'old-two-x';
    const folder = path.join(tasksOf(repo), slug);
    writeFileSync(path.join(storeOf(repo), 'tasks', '.keep'), '');
    git(repo, 'switch', '-q', '-c', 'feature/old-two-x');
    try {
      stage(repo, ['start', '--title', 'Placeholder', '--slug', slug], 'seed'); // creates the folder, then it is rewritten as 2.x
      const v1 = {
        version: 1,
        task: { slug, title: 'Old', key: null, workflow: 'feature', branch: 'feature/old-two-x', created: new Date().toISOString(), updated: new Date().toISOString() },
        flags: { ui: null },
        complete: false,
        stages: [{ id: 'plan', status: 'in_progress', updated: new Date().toISOString() }],
        abandoned: { at: new Date().toISOString(), reason: 'Closed by the 3.0 upgrade' },
      };
      writeFileSync(path.join(folder, 'manifest.json'), JSON.stringify(v1));
      const r = start('v1-branch', 'startup');
      assert.equal(bindingOf('v1-branch'), null);
      assert.ok(!new RegExp(slug).test(ctx(r)), 'not listed as unfinished');
      const again = stage(repo, ['start', '--title', 'Old two x', '--slug', slug, '--type', 'feat'], 'v1-branch');
      assert.equal(again.code, 0, again.stderr);
      assert.match(again.stdout, /using old-two-x-2/);
      assert.match(again.stdout, /Suggested branch: feat\/old-two-x-2/);
    } finally {
      git(repo, 'switch', '-q', 'main');
    }
  });

  test('the ownership warning: another session was active on the task a moment ago', () => {
    taskIn('Warned task', 'earlier');
    git(repo, 'switch', '-q', '-c', 'fix/warned-task');
    const r = start('later', 'startup');
    assert.match(ctx(r), /continuing task warned-task/);
    assert.match(ctx(r), /Another Claude session \(earlier\) was working on this task \d+ min ago\./);
    git(repo, 'switch', '-q', 'main');
  });

  test('stale tasks collapse into a count; a task on the current branch is always listed; ages are shown', () => {
    const old = new Date(Date.now() - 20 * 86400000).toISOString();
    const age = (slug) => {
      const f = path.join(tasksOf(repo), slug, 'manifest.json');
      const m = JSON.parse(readFileSync(f, 'utf8'));
      m.task.updated = old;
      for (const s of m.steps) s.updated = old;
      writeFileSync(f, JSON.stringify(m));
      writeFileSync(path.join(tasksOf(repo), slug, 'owner.json'), JSON.stringify({ session: 'gone', last_seen: old }));
    };
    const cfgFile = path.join(repo, '.shipline', 'config.yml');
    writeFileSync(cfgFile, readFileSync(cfgFile, 'utf8').replace(/^stale_task_days: .*$/m, 'stale_task_days: 7'));
    // Tasks left over from the tests above: the 2.x one and the placeholder are not part of this check.
    for (const slug of ['old-two-x', 'old-two-x-2']) {
      const f = path.join(tasksOf(repo), slug, 'manifest.json');
      if (existsSync(f)) {
        const m = JSON.parse(readFileSync(f, 'utf8'));
        m.abandoned = { at: old, reason: 'test' };
        writeFileSync(f, JSON.stringify(m));
      }
    }
    age('auto-two');
    age('warned-task');
    age('auto-one');
    // Everything is old and nothing is on this branch: collapsed to a count.
    const r = start('fresh-stale', 'startup');
    assert.doesNotMatch(ctx(r), /Unfinished Shipline tasks/);
    assert.match(ctx(r), /^\+3 older tasks \(idle over 7 days\): node \.shipline\/bin\/stage\.mjs status --all$/m);
    // A recent task is listed with its age; the old ones stay in the count.
    taskIn('Fresh one', 'fresh-owner');
    const r2 = start('fresh-stale-2', 'startup');
    assert.match(ctx(r2), /- fresh-one \[fix\]: .*\(0d ago\)/);
    assert.match(ctx(r2), /\+3 older tasks/);
    // Two old tasks on the current branch: never collapsed (and two matches means no bind).
    for (const slug of ['auto-one', 'auto-two']) {
      const f = path.join(tasksOf(repo), slug, 'manifest.json');
      const m = JSON.parse(readFileSync(f, 'utf8'));
      m.task.branch = 'fix/shared-old';
      writeFileSync(f, JSON.stringify(m));
    }
    git(repo, 'switch', '-q', '-c', 'fix/shared-old');
    try {
      const r3 = start('fresh-stale-3', 'startup');
      assert.match(ctx(r3), /- auto-one \[fix\]: .*\(20d ago\) \(matches the current git branch/);
      assert.match(ctx(r3), /- auto-two \[fix\]: .*\(20d ago\) \(matches the current git branch/);
      assert.match(ctx(r3), /\+1 older tasks/);
    } finally {
      git(repo, 'switch', '-q', 'main');
    }
    const all = stage(repo, ['status', '--all'], null);
    assert.match(all.stdout, /^auto-one \(fix\) step: understand, 20d ago/m);
    assert.match(all.stdout, /^fresh-one \(fix\) step: understand, today/m);
  });
});

describe('worktrees', () => {
  let repo;
  let wt;
  before(() => {
    repo = makeRepo({ commitInit: true });
    wt = path.join(repo, '.claude', 'worktrees', 'wt');
    git(repo, 'worktree', 'add', '-q', wt, '-b', 'wt-branch');
    assert.ok(existsSync(path.join(wt, '.shipline', 'config.yml')), 'the worktree has its own .shipline');
  });
  after(() => removeDir(repo));

  test("findRoot: the cwd's git toplevel wins over CLAUDE_PROJECT_DIR; without a config there it falls back", () => {
    const saved = process.env.CLAUDE_PROJECT_DIR;
    process.env.CLAUDE_PROJECT_DIR = repo;
    try {
      assert.equal(findRoot(wt), wt);
      assert.equal(findRoot(path.join(wt, 'src')), wt, 'a subfolder resolves to the worktree root');
      assert.equal(findRoot(repo), repo);
      const plain = tmpDir();
      try {
        git(plain, 'init', '-q');
        assert.equal(findRoot(plain), repo, 'a repo without .shipline/config.yml: the CLAUDE_PROJECT_DIR walk');
      } finally {
        removeDir(plain);
      }
    } finally {
      if (saved === undefined) delete process.env.CLAUDE_PROJECT_DIR;
      else process.env.CLAUDE_PROJECT_DIR = saved;
    }
  });

  test('guard from the worktree: src/a.js is an ordinary edit, not agent config', () => {
    const r = guard('wt-s', 'Edit', { file_path: path.join(wt, 'src', 'a.js'), old_string: 'a', new_string: 'b' }, { cwd: wt, root: wt, env: { CLAUDE_PROJECT_DIR: repo } });
    assert.equal(r.decision, null, r.reason);
    // Real agent config in the worktree is still agent config.
    const cfg = guard('wt-s', 'Edit', { file_path: path.join(wt, 'CLAUDE.md'), old_string: 'a', new_string: 'b' }, { cwd: wt, root: wt, env: { CLAUDE_PROJECT_DIR: repo } });
    assert.equal(cfg.decision, 'ask');
  });

  test('guard from the main checkout: .claude/worktrees/** is not agent config, the rest of .claude/ is', () => {
    const inWt = guard('wt-s2', 'Edit', { file_path: path.join(repo, '.claude', 'worktrees', 'wt', 'src', 'a.js'), old_string: 'a', new_string: 'b' }, { cwd: repo, root: repo });
    assert.equal(inWt.decision, null, inWt.reason);
    const settings = guard('wt-s2', 'Edit', { file_path: path.join(repo, '.claude', 'settings.json'), old_string: 'a', new_string: 'b' }, { cwd: repo, root: repo });
    assert.equal(settings.decision, 'ask');
  });

  test("stage.mjs run from the worktree uses the worktree as its root and the main checkout's shared store", () => {
    const ok = run(HOOK_NODE, [path.join(wt, '.shipline', 'bin', 'stage.mjs'), 'start', '--title', 'In worktree', '--session', 'wt-stage'], { cwd: wt, env: { CLAUDE_PROJECT_DIR: repo } });
    assert.equal(ok.code, 0, ok.stderr);
    // Every worktree of a repo shares the main checkout's store.
    assert.equal(storeOf(wt), storeOf(repo));
    assert.ok(existsSync(path.join(storeOf(repo), 'tasks', 'in-worktree', 'manifest.json')), 'in the shared store');
  });
});

describe('the step log across sessions, resume and abandon', () => {
  test('abandon and a resume from another session are logged, and both sessions are listed', () => {
    const a = nextSession('log');
    const b = nextSession('log');
    startTask('step log across sessions', a);
    const slug = readdirTasks().find((t) => manifestOf(t).sessions && manifestOf(t).sessions.includes(a));
    assert.ok(slug);
    assert.equal(stage(dir, ['abandon', '--reason', 'switching'], a).code, 0);
    assert.equal(stage(dir, ['resume', slug], b).code, 0);
    const m = manifestOf(slug);
    assert.deepEqual(m.step_log.map((e) => [e.event, e.session]), [['start', a], ['abandon', a], ['resume', b]]);
    assert.deepEqual(m.sessions, [a, b]);
    assert.ok(!m.abandoned, 'resume clears the abandon, as before');
  });

  test('a worktree task logs the worktree root as its cwd', () => {
    // Inside the repo, as the worktrees tests above do, so the worktree resolves to the same SHIPLINE_HOME.
    const wt = path.join(dir, '.claude', 'worktrees', 'usage-log-wt');
    git(dir, 'worktree', 'add', '-q', '-b', 'usage-log-wt', wt);
    try {
      const s = nextSession('log');
      const r = stage(wt, ['start', '--title', 'worktree step log'], s);
      assert.equal(r.code, 0, r.stderr);
      const slug = readdirTasks().find((t) => manifestOf(t).sessions && manifestOf(t).sessions.includes(s));
      assert.equal(manifestOf(slug).step_log[0].cwd, realpathSync(wt));
    } finally {
      git(dir, 'worktree', 'remove', '--force', wt);
    }
  });
});

// 4.1.0: in a chat the desktop app starts (SHIPLINE_APP_CHAT=1), the committed stage.mjs refuses unless it runs in machine mode.
describe('stage.mjs in an app chat', () => {
  const STAGE = () => path.join(dir, '.shipline', 'bin', 'stage.mjs');
  const MESSAGE = "This chat runs in the Shipline app: use the app's workflow commands from your instructions, not .shipline/bin/stage.mjs.";

  test('SHIPLINE_APP_CHAT=1 outside machine mode: the message on stderr, exit 1, no task is made', () => {
    const before = readdirSync(tasksOf()).length;
    const r = run(HOOK_NODE, [STAGE(), 'start', '--title', 'app chat refusal', '--session', nextSession('app')], { cwd: dir, env: { SHIPLINE_APP_CHAT: '1' } });
    assert.equal(r.code, 1);
    assert.ok(r.stderr.includes(MESSAGE), r.stderr);
    assert.equal(readdirSync(tasksOf()).length, before);
  });

  test('without the marker, or in machine mode, it does not refuse', () => {
    const plain = run(HOOK_NODE, [STAGE(), 'status'], { cwd: dir, env: { SHIPLINE_APP_CHAT: '' } });
    assert.ok(!plain.stderr.includes(MESSAGE), plain.stderr);
    const machine = run(HOOK_NODE, [STAGE(), 'status'], { cwd: dir, env: { SHIPLINE_APP_CHAT: '1', SHIPLINE_MACHINE: '1' } });
    assert.ok(!machine.stderr.includes(MESSAGE), machine.stderr);
  });
});

function readdirTasks() {
  return readdirSync(tasksOf()).filter((d) => existsSync(path.join(tasksOf(), d, 'manifest.json')));
}

