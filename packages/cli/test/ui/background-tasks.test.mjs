// The side panel's Background tasks: listBackgroundTasks reads a chat's own Claude session file (the fixture is a trimmed
// copy of a real capture, claude 2.1.351, 2026-12-17: sessions/background-bash.jsonl), the output reader tails the task's
// .output file under the path rule, and the routes serve both.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { FIXTURES, homeFor, makeRepo, removeDir, tmpDir } from '../helpers.mjs';
import { api, openEvents, startUi } from './helpers.mjs';
import { startChat, stopChat, useFakeClaude, waitUntil } from './chat-helpers.mjs';
import { addChat } from '../../src/ui/sessions.mjs';
import {
  OUTPUT_TAIL,
  checkOutputPath,
  createBackgroundTasks,
  listBackgroundTasks,
  readTaskOutput,
} from '../../src/ui/background-tasks.mjs';

const SESSION = 'cccccccc-0000-4000-8000-000000000001';
const OTHER = 'cccccccc-0000-4000-8000-000000000002';
const CAPTURE_DIR = '/private/tmp/claude-502/-private-tmp-claude-502-s-520193782497-scratchpad-bgcap';

let dir;
let fake;
let ui;
let tasksDir; // <tmp>/tasks, where the task outputs of this test live
let outputBase;

const entry = (id) => ({
  id,
  title: 't',
  created: '2026-12-17T00:00:00.000Z',
  last_active: '2026-12-17T00:00:00.000Z',
  task_dir: null,
  status: 'ended',
});
const byId = (list, id) => list.find((t) => t.taskId === id);
const projectDir = () => path.join(fake.claudeConfig, 'projects', dir.replace(/[^a-zA-Z0-9]/g, '-'));

before(async () => {
  fake = useFakeClaude();
  dir = makeRepo({ commitInit: true });
  process.env.SHIPLINE_HOME = homeFor(dir);
  for (const id of [SESSION, OTHER]) addChat(dir, entry(id));
  outputBase = tmpDir('shipline-bg-');
  tasksDir = path.join(realpathSync(outputBase), 'tasks');
  mkdirSync(tasksDir, { recursive: true });
  // The captured session with its output paths moved into this test's temp folder, plus a third task with no end.
  const captured = readFileSync(path.join(FIXTURES, 'sessions', 'background-bash.jsonl'), 'utf8')
    .split(CAPTURE_DIR)
    .join(path.dirname(tasksDir));
  // <capture dir>/<session id>/tasks/ becomes this test's tasks folder.
  const fixed = captured.replace(/\/[^"\\ <>]*?\/(9a182e66-[0-9a-f-]+|f5126148-[0-9a-f-]+)\/tasks\//g, `${tasksDir}/`);
  mkdirSync(projectDir(), { recursive: true });
  writeFileSync(path.join(projectDir(), `${SESSION}.jsonl`), fixed + runningTask());
  writeFileSync(path.join(tasksDir, 'b1rn8cm80.output'), 'done\n\n[exited with code 0]\n');
  writeFileSync(path.join(tasksDir, 'brunning1.output'), 'x'.repeat(OUTPUT_TAIL + 1000) + 'END');
  // Another chat whose session names a task output outside the temp folder's rule.
  writeFileSync(path.join(projectDir(), `${OTHER}.jsonl`), evilTask());
  ui = await startUi(dir);
});

after(async () => {
  if (ui) await ui.close();
  removeDir(dir);
  removeDir(outputBase);
  if (fake) fake.cleanup();
});

function runningTask() {
  const call = { type: 'assistant', timestamp: '2026-12-17T12:00:00.000Z', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_run1', name: 'Bash', input: { command: 'npm run watch', run_in_background: true } }] } };
  const res = {
    type: 'user',
    timestamp: '2026-12-17T12:00:01.000Z',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_run1', content: `Command running in background with ID: brunning1. Output is being written to: ${tasksDir}/brunning1.output. You will be notified when it completes.` }] },
  };
  return JSON.stringify(call) + '\n' + JSON.stringify(res) + '\n';
}

function evilTask() {
  const call = { type: 'assistant', timestamp: '2026-12-17T12:00:00.000Z', message: { role: 'assistant', content: [{ type: 'tool_use', id: 'toolu_evil', name: 'Bash', input: { command: 'x', run_in_background: true } }] } };
  const res = {
    type: 'user',
    timestamp: '2026-12-17T12:00:01.000Z',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_evil', content: 'Command running in background with ID: bevil1. Output is being written to: /etc/passwd.output. You will be notified.' }] },
    toolUseResult: { backgroundTaskId: 'bevil1', backgroundOutputPath: path.join(dir, 'README.md') },
  };
  return JSON.stringify(call) + '\n' + JSON.stringify(res) + '\n';
}

describe('listBackgroundTasks', () => {
  test('a completed task: command, description, id, output file, end from the notification', () => {
    const t = byId(listBackgroundTasks(dir, SESSION, { processAlive: true }), 'b1rn8cm80');
    assert.equal(t.toolUseId, 'toolu_01GLbgFn2dkYrkKsgEsjpfCF');
    assert.equal(t.command, 'sleep 2; echo done');
    assert.equal(t.description, 'Sleep two seconds then print done');
    assert.equal(t.state, 'completed');
    assert.equal(t.exitCode, 0);
    assert.equal(t.startedAt, '2026-12-17T11:24:29.613Z');
    assert.equal(t.endedAt, '2026-12-17T11:24:33.567Z');
    assert.ok(t.outputFile.endsWith('/tasks/b1rn8cm80.output'));
    assert.match(t.summary, /completed \(exit code 0\)/);
  });

  test('a failed task carries its exit code, even though its result line is written after the notification', () => {
    const t = byId(listBackgroundTasks(dir, SESSION, { processAlive: true }), 'b0or2b932');
    assert.deepEqual([t.state, t.exitCode], ['failed', 3]);
    assert.match(t.summary, /failed with exit code 3/);
  });

  test('a task with no notification is running while the chat runs and unknown once it ended; a foreground call is not a task', () => {
    const alive = listBackgroundTasks(dir, SESSION, { processAlive: true });
    assert.equal(byId(alive, 'brunning1').state, 'running');
    assert.equal(byId(alive, 'brunning1').command, 'npm run watch');
    assert.equal(alive.length, 3);
    const gone = listBackgroundTasks(dir, SESSION, { processAlive: false });
    assert.equal(byId(gone, 'brunning1').state, 'unknown');
    assert.equal(byId(gone, 'b1rn8cm80').state, 'completed');
  });

  test('newest first; no transcript or a bad id is []', () => {
    assert.equal(listBackgroundTasks(dir, SESSION)[0].taskId, 'brunning1');
    assert.deepEqual(listBackgroundTasks(dir, 'cccccccc-0000-4000-8000-0000000000ff'), []);
    assert.deepEqual(listBackgroundTasks(dir, 'nope'), []);
  });
});

describe('the output', () => {
  const task = (name) => ({ outputFile: path.join(tasksDir, name) });

  test('a short file is read whole; the end marker is part of it', () => {
    const r = readTaskOutput(task('b1rn8cm80.output'));
    assert.deepEqual(r, { text: 'done\n\n[exited with code 0]\n', size: 27, from: 0, truncated: false, missing: false });
  });

  test('a file over 256 KB gives its tail and says earlier output was skipped', () => {
    const r = readTaskOutput(task('brunning1.output'));
    assert.equal(r.text.length, OUTPUT_TAIL);
    assert.equal(r.truncated, true);
    assert.equal(r.from, r.size - OUTPUT_TAIL);
    assert.ok(r.text.endsWith('END'));
  });

  test('since returns only what came after; a since past the end is empty; growth is picked up', () => {
    const first = readTaskOutput(task('b1rn8cm80.output'));
    assert.equal(readTaskOutput(task('b1rn8cm80.output'), { since: first.size }).text, '');
    assert.equal(readTaskOutput(task('b1rn8cm80.output'), { since: 9999 }).text, '');
    appendFileSync(path.join(tasksDir, 'grow.output'), 'one\n');
    const a = readTaskOutput(task('grow.output'));
    appendFileSync(path.join(tasksDir, 'grow.output'), 'two\n');
    const b = readTaskOutput(task('grow.output'), { since: a.size });
    assert.deepEqual([b.text, b.from, b.truncated], ['two\n', 4, false]);
    const c = readTaskOutput(task('brunning1.output'), { since: 5 });
    assert.equal(c.text.length, OUTPUT_TAIL);
    assert.equal(c.truncated, true);
  });

  test('a file that is gone is `missing`', () => {
    const r = readTaskOutput(task('gone.output'));
    assert.deepEqual([r.missing, r.text, r.size], [true, '', 0]);
  });

  test('the path rule: .output in a folder named tasks inside a temp folder, symlinks resolved', () => {
    assert.ok(checkOutputPath(path.join(tasksDir, 'b1rn8cm80.output')));
    assert.equal(checkOutputPath(path.join(dir, 'README.md')), null);
    assert.equal(checkOutputPath(path.join(tasksDir, '..', 'x.output')), null); // not in a tasks folder
    assert.equal(checkOutputPath('/etc/passwd'), null);
    assert.equal(checkOutputPath('relative/tasks/a.output'), null);
    assert.equal(checkOutputPath(path.join(home(), 'tasks', 'a.output')), null); // outside the temp folders
    // A task-looking name that links to a file outside the rule is refused.
    symlinkSync(path.join(dir, 'README.md'), path.join(tasksDir, 'link.output'));
    assert.equal(checkOutputPath(path.join(tasksDir, 'link.output')), null);
  });
});

function home() {
  const h = os.homedir();
  return realpathSync(h).startsWith(realpathSync(os.tmpdir())) ? path.join(dir, 'nowhere') : h;
}

describe('the routes', () => {
  test('GET /api/chats/<id>/background lists the tasks; an unknown chat is 404', async () => {
    const r = await api(ui, 'GET', `/api/chats/${SESSION}/background`);
    assert.equal(r.status, 200);
    assert.equal(r.json.tasks.length, 3);
    // Not running in this server: the task without a notification is unknown.
    assert.equal(byId(r.json.tasks, 'brunning1').state, 'unknown');
    assert.equal((await api(ui, 'GET', `/api/chats/cccccccc-0000-4000-8000-0000000000ff/background`)).status, 404);
  });

  test('GET .../background/<taskId>/output gives the text, size, from, truncated and missing', async () => {
    const r = await api(ui, 'GET', `/api/chats/${SESSION}/background/b1rn8cm80/output`);
    assert.equal(r.status, 200);
    console.log(JSON.stringify(r.json));assert.equal(r.json.text, 'done\n\n[exited with code 0]\n');
    assert.deepEqual([r.json.truncated, r.json.missing, r.json.from], [false, false, 0]);
    const more = await api(ui, 'GET', `/api/chats/${SESSION}/background/b1rn8cm80/output?since=${r.json.size}`);
    assert.equal(more.json.text, '');
    assert.equal((await api(ui, 'GET', `/api/chats/${SESSION}/background/b0or2b932/output`)).json.missing, true);
    assert.equal((await api(ui, 'GET', `/api/chats/${SESSION}/background/nope/output`)).status, 404);
  });

  test('another chat\'s task is not served, and a task whose output path breaks the rule is 403', async () => {
    assert.equal((await api(ui, 'GET', `/api/chats/${OTHER}/background/b1rn8cm80/output`)).status, 404);
    const evil = await api(ui, 'GET', `/api/chats/${OTHER}/background/bevil1/output`);
    assert.equal(evil.status, 403);
    assert.equal(evil.json.error.code, 'not-a-task-output');
  });
});

describe('the live loop', () => {
  test('activity re-reads at once and sends `background` only when the list changed', () => {
    const sent = [];
    const bg = createBackgroundTasks({ root: dir, send: (p) => sent.push(p), alive: () => false });
    bg.activity(SESSION);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].tasks.length, 3);
    bg.activity(SESSION);
    assert.equal(sent.length, 1);
    bg.close();
  });
});

describe('a chat that starts a background command (fake claude)', () => {
  test('the list follows the command, `background` events carry it, and its output is served until the end line', async () => {
    fake.script('background-task', { FAKE_CLAUDE_WRITE_SESSION: '1' });
    const ev = await openEvents(ui);
    try {
      const id = await startChat(ui, ev, 'run it in the background');
      const first = await ev.waitFor((e) => e.type === 'background' && e.data.chatId === id, 10_000);
      assert.equal(first.data.tasks[0].taskId, 'bgfake001');
      assert.equal(first.data.tasks[0].command, 'sleep 2; echo done');
      assert.equal(first.data.tasks[0].state, 'running');
      assert.ok(first.data.repoId);
      await ev.waitFor((e) => e.type === 'background' && e.data.chatId === id && e.data.tasks[0].state === 'completed', 15_000);
      const list = (await api(ui, 'GET', `/api/chats/${id}/background`)).json.tasks;
      assert.deepEqual([list[0].state, list[0].exitCode], ['completed', 0]);
      const out = await waitUntil(async () => {
        const r = await api(ui, 'GET', `/api/chats/${id}/background/bgfake001/output`);
        return r.json.text.includes('[exited with code 0]') ? r.json : null;
      });
      assert.match(out.text, /^working\ndone\n/);
      await stopChat(ui, ev, id);
      removeDir(path.join(realpathSync(os.tmpdir()), 'fake-claude-bg', id));
    } finally {
      ev.close();
    }
  });
});
