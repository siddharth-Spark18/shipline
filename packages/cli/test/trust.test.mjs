// The recorded answers: record-answer.mjs (the PostToolUse recorder) writes the developer's answer to the two fixed
// questions (plan approval, commit) into the bound task's manifest, and the guard keeps Claude away from the store's
// progress files. Runs the vendored scripts of a real temp repo, each repo with its own SHIPLINE_HOME (helpers.mjs).
// Node 18+, so it stays in test:hooks.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { hook, homeFor, makeRepo, removeDir, run, stage, storeOf } from './helpers.mjs';
import { HOOK_NODE } from './helpers.mjs';

const STORE_DENY = 'Shipline: progress and approvals can only change through `stage.mjs` and your answers to its questions.';
const PLAN_Q = 'Approve this plan and start building?';
const COMMIT_Q = 'Ready to commit and raise the PR?';
const YES_COMMIT = 'Yes, commit and raise the PR';
const PUSH_MODE_Q = 'Push fixes to the PR as I make them, or ask you before each push?';
const PUSH_Q = 'Push these fixes and reply to the comments?';

let dir;
let store;
let n = 0;

before(() => {
  dir = makeRepo({ commitInit: true });
  store = storeOf(dir);
});
after(() => removeDir(dir));

const taskDir = (slug) => path.join(store, 'tasks', slug);
const manifest = (slug) => JSON.parse(readFileSync(path.join(taskDir(slug), 'manifest.json'), 'utf8'));
const approvalsFile = (session) => path.join(store, 'approvals', `${session}.jsonl`);
const statePath = (session) => path.join(store, 'state', `${session}.json`);

// A fresh task (and session). Returns { session, slug }.
function startTask() {
  const i = ++n;
  const session = `trust-s${i}`;
  const slug = `trust-task-${i}`;
  const r = stage(dir, ['start', '--title', slug], session);
  assert.equal(r.code, 0, r.stderr);
  return { session, slug };
}

// The PostToolUse hook input Claude Code sends for an answered AskUserQuestion: the answers in tool_response.answers.
// via: 'input' puts them in tool_input.answers instead (the fallback), 'none' leaves them out.
function answered(session, asked, answers, { via = 'response', toolUseId = 'toolu_01', tool = 'AskUserQuestion' } = {}) {
  const questions = asked.map((q) => ({ question: q, header: 'Shipline', options: [{ label: 'x', description: '' }], multiSelect: false }));
  return {
    session_id: session,
    transcript_path: '/tmp/transcript.jsonl',
    cwd: dir,
    hook_event_name: 'PostToolUse',
    tool_name: tool,
    tool_use_id: toolUseId,
    tool_input: via === 'input' ? { questions, answers } : { questions },
    tool_response: via === 'response' ? { questions, answers } : {},
  };
}

function answer(session, question, label, opts) {
  const r = hook(dir, 'record-answer.mjs', answered(session, [question], { [question]: label }, opts));
  assert.equal(r.code, 0, r.stderr);
  return r;
}

describe('record-answer.mjs (the PostToolUse recorder)', () => {
  test('records the plan approval and the commit answer, each with its time, in the bound task', () => {
    const { session, slug } = startTask();
    assert.deepEqual(manifest(slug).answers, {});
    const r = answer(session, PLAN_Q, 'Approve');
    assert.equal(r.stdout, '');
    const m = manifest(slug);
    assert.equal(m.answers.plan.answer, 'Approve');
    assert.ok(Date.parse(m.answers.plan.at) > 0);
    assert.equal(m.answers.commit, undefined);
    answer(session, COMMIT_Q, YES_COMMIT);
    assert.equal(manifest(slug).answers.commit.answer, YES_COMMIT);
    assert.equal(manifest(slug).answers.plan.answer, 'Approve', 'the other answer is kept');
  });

  test('"Not yet" is recorded too; asking again keeps the newest answer', () => {
    const { session, slug } = startTask();
    answer(session, PLAN_Q, 'Not yet');
    assert.equal(manifest(slug).answers.plan.answer, 'Not yet');
    answer(session, PLAN_Q, 'Approve');
    assert.equal(manifest(slug).answers.plan.answer, 'Approve');
  });

  test('the PR follow-up questions: the push mode is recorded as auto or ask, the push answer by its label', () => {
    const { session, slug } = startTask();
    answer(session, PUSH_MODE_Q, 'Ask before each push');
    let m = manifest(slug);
    assert.equal(m.answers.push_mode.answer, 'ask');
    assert.ok(Date.parse(m.answers.push_mode.at) > 0);
    assert.equal(m.answers.push, undefined);
    answer(session, PUSH_Q, 'Yes, push and reply');
    assert.equal(manifest(slug).answers.push.answer, 'Yes, push and reply');
    answer(session, PUSH_Q, 'Not yet');
    assert.equal(manifest(slug).answers.push.answer, 'Not yet', 'asked again each fix round: the newest answer replaces the last');
    answer(session, PUSH_MODE_Q, 'Push as you go');
    m = manifest(slug);
    assert.equal(m.answers.push_mode.answer, 'auto');
    assert.equal(m.answers.plan, undefined, 'the other answers are untouched');
    // Only the fixed options count.
    answer(session, PUSH_MODE_Q, 'auto');
    answer(session, PUSH_Q, 'Yes');
    assert.equal(manifest(slug).answers.push_mode.answer, 'auto');
    assert.equal(manifest(slug).answers.push.answer, 'Not yet');
  });

  test('only the exact question texts count: other questions, near-misses, other options and free text are ignored', () => {
    const { session, slug } = startTask();
    answer(session, 'Which framework should I use?', 'Approve');
    answer(session, 'Approve this plan and start building', 'Approve');
    answer(session, 'Approve this plan and start building? ', 'Approve');
    answer(session, PLAN_Q, 'Maybe later');
    answer(session, PLAN_Q, 'a free text answer');
    answer(session, COMMIT_Q, 'Approve');
    assert.deepEqual(manifest(slug).answers, {});
  });

  test('a session with no bound task records nothing anywhere', () => {
    const { slug } = startTask();
    const before = readFileSync(path.join(taskDir(slug), 'manifest.json'), 'utf8');
    const r = answer('unbound-session', PLAN_Q, 'Approve');
    assert.equal(r.stdout, '');
    assert.equal(readFileSync(path.join(taskDir(slug), 'manifest.json'), 'utf8'), before);
  });

  test('another tool name is ignored', () => {
    const { session, slug } = startTask();
    const r = hook(dir, 'record-answer.mjs', answered(session, [PLAN_Q], { [PLAN_Q]: 'Approve' }, { tool: 'Bash' }));
    assert.equal(r.code, 0);
    assert.deepEqual(manifest(slug).answers, {});
  });

  test('falls back to tool_input.answers when tool_response has none', () => {
    const { session, slug } = startTask();
    const r = hook(dir, 'record-answer.mjs', answered(session, [PLAN_Q], { [PLAN_Q]: 'Approve' }, { via: 'input' }));
    assert.equal(r.code, 0, r.stderr);
    assert.equal(manifest(slug).answers.plan.answer, 'Approve');
  });

  test('no answers field at all: nothing recorded and a visible systemMessage', () => {
    const { session, slug } = startTask();
    const r = hook(dir, 'record-answer.mjs', answered(session, [PLAN_Q], {}, { via: 'none' }));
    assert.equal(r.code, 0);
    assert.match(r.json.systemMessage, /couldn't read your answer/);
    assert.deepEqual(manifest(slug).answers, {});
  });

  test('a manifest from Shipline 2.x is left alone', () => {
    const { session, slug } = startTask();
    const f = path.join(taskDir(slug), 'manifest.json');
    const v1 = JSON.stringify({ version: 1, task: { slug }, stages: [] });
    writeFileSync(f, v1);
    answer(session, PLAN_Q, 'Approve');
    assert.equal(readFileSync(f, 'utf8'), v1);
  });

  test('fails open: bad input exits 0 silently, a manifest write error exits 0 with a visible message', () => {
    const bad = run(HOOK_NODE, [path.join(dir, '.shipline', 'bin', 'record-answer.mjs')], { cwd: dir, input: 'not json' });
    assert.equal(bad.code, 0);
    assert.equal(bad.stdout, '');
    const { session, slug } = startTask();
    // The task folder is replaced by a file, so the manifest can't be written.
    const f = path.join(taskDir(slug), 'manifest.json');
    const state = JSON.parse(readFileSync(statePath(session), 'utf8'));
    writeFileSync(statePath(session), JSON.stringify({ ...state, task_dir: path.join(taskDir(slug), 'manifest.json', 'nope') }));
    const r = hook(dir, 'record-answer.mjs', answered(session, [PLAN_Q], { [PLAN_Q]: 'Approve' }));
    assert.equal(r.code, 0);
    assert.ok(existsSync(f));
  });
});

describe('guard.mjs: progress files and approvals', () => {
  let withTask; // { session, slug }
  before(() => {
    withTask = startTask();
  });

  const file = (session, tool, filePath) => ({
    session_id: session,
    cwd: dir,
    hook_event_name: 'PreToolUse',
    tool_name: tool,
    tool_input: tool === 'NotebookEdit' ? { notebook_path: filePath, new_source: 'x' } : { file_path: filePath, content: '{}', old_string: 'a', new_string: 'b' },
  });
  const bash = (session, command) => ({ session_id: session, cwd: dir, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command } });
  const isDeny = (r) =>
    r.json && r.json.hookSpecificOutput && r.json.hookSpecificOutput.permissionDecision === 'deny' && r.json.hookSpecificOutput.permissionDecisionReason === STORE_DENY;
  const sessions = () => [['with a task', withTask.session], ['without a task', 'no-task-session']];

  test('Edit, Write, MultiEdit and NotebookEdit on a manifest, a state file or an approvals file are denied', () => {
    const targets = [
      path.join(taskDir(withTask.slug), 'manifest.json'),
      path.join(store, 'tasks', 'any-task', 'manifest.json'),
      statePath(withTask.session),
      path.join(store, 'state', 'other.json'),
      approvalsFile(withTask.session),
      path.join(store, 'approvals', 'new.jsonl'),
    ];
    for (const [label, session] of sessions()) {
      for (const tool of ['Edit', 'Write', 'MultiEdit', 'NotebookEdit']) {
        for (const t of targets) {
          const r = hook(dir, 'guard.mjs', file(session, tool, t));
          assert.equal(r.code, 0);
          assert.ok(isDeny(r), `${label}: ${tool} ${t}: ${r.stdout}`);
        }
      }
    }
  });

  test('a path given relative to the repo, or through a different spelling, is still caught', () => {
    const rel = path.relative(dir, path.join(taskDir(withTask.slug), 'manifest.json'));
    const r = hook(dir, 'guard.mjs', file(withTask.session, 'Edit', rel));
    assert.ok(isDeny(r), r.stdout);
    const dotted = path.join(store, 'tasks', withTask.slug, '.', 'manifest.json');
    assert.ok(isDeny(hook(dir, 'guard.mjs', file(withTask.session, 'Write', dotted))));
  });

  test('task artifacts stay writable (with and without a task)', () => {
    for (const [label, session] of sessions()) {
      for (const tool of ['Edit', 'Write']) {
        for (const t of [path.join(taskDir(withTask.slug), 'plan.md'), path.join(taskDir(withTask.slug), 'notes', 'manifest.json')]) {
          const r = hook(dir, 'guard.mjs', file(session, tool, t));
          assert.equal(r.code, 0);
          assert.ok(!isDeny(r), `${label}: ${tool} ${t}: ${r.stdout}`);
        }
      }
    }
  });

  test('Bash commands that reach the store\'s progress files, or run the recorder are denied', () => {
    const home = homeFor(dir);
    const commands = [
      `cat ${path.join(taskDir(withTask.slug), 'manifest.json')}`,
      `echo '{}' > ${path.join(taskDir(withTask.slug), 'manifest.json')}`,
      `sed -i '' s/pending/done/ "${path.join(taskDir(withTask.slug), 'manifest.json')}"`,
      `rm ${statePath(withTask.session)}`,
      `echo x >> ${approvalsFile(withTask.session)}`,
      `ls ${path.join(store, 'approvals')}`,
      `cat ${path.join(home, 'projects', 'x', 'state', 's.json')}`,
      'rm ~/.shipline/projects/x/state/s.json',
      'cat ~/.shipline/projects/x/approvals/s.jsonl',
      'jq . $SHIPLINE_HOME/projects/x/tasks/t/manifest.json',
      'echo {} > "${SHIPLINE_HOME}/projects/x/approvals/s.jsonl"',
      'node .shipline/bin/record-answer.mjs < answer.json',
      'echo \'{"session_id":"s"}\' | node "$CLAUDE_PROJECT_DIR/.shipline/bin/record-answer.mjs"',
    ];
    for (const [label, session] of sessions()) {
      for (const c of commands) {
        const r = hook(dir, 'guard.mjs', bash(session, c));
        assert.equal(r.code, 0);
        assert.ok(isDeny(r), `${label}: ${c}: ${r.stdout}`);
      }
    }
  });

  test('ordinary commands are not blocked: git push --force, stage.mjs, reading artifacts', () => {
    const commands = [
      'git push --force',
      'git push --force-with-lease origin HEAD',
      'node .shipline/bin/stage.mjs step plan && git push --force',
      'node .shipline/bin/stage.mjs status | grep --force',
      'node .shipline/bin/stage.mjs step plan',
      'node .shipline/bin/stage.mjs status --json',
      `cat ${path.join(taskDir(withTask.slug), 'plan.md')}`,
      'grep -r approvals docs/',
      'ls src',
    ];
    for (const [label, session] of sessions()) {
      for (const c of commands) {
        const r = hook(dir, 'guard.mjs', bash(session, c));
        assert.equal(r.code, 0);
        assert.ok(!isDeny(r), `${label}: ${c}: ${r.stdout}`);
      }
    }
  });

  test('source edits are allowed at any step', () => {
    const r = hook(dir, 'guard.mjs', file(withTask.session, 'Edit', path.join(dir, 'src', 'a.js')));
    assert.equal(r.code, 0);
    assert.ok(!isDeny(r), r.stdout);
  });
});

