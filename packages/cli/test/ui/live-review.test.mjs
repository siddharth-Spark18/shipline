// The Live review: the read-only `claude -p` argv, what the reviewer may read (a task, a chat), a question over the API with
// SSE entries, the record on disk, resume and the fallback to a new session, Stop, the answer timeout, a failing process,
// Start over, the review's cost, the log rebuilt from the review's JSONL, and review sessions staying out of the usage index.
// Runs the real server in-process against test/fixtures/fake-claude.mjs; never the real claude. Node 20+.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { tmpDir, removeDir } from '../helpers.mjs';
import { REVIEW_MODELS, reviewArgs } from '../../src/ui/claude.mjs';
import {
  NOTICE_NEW_SESSION,
  NOTICE_STOPPED,
  NOTICE_TIMEOUT,
  keyOf,
  transcriptFolderName,
} from '../../src/ui/live-review.mjs';
import { registerWorktree } from '../../src/registry.mjs';
import { addChat } from '../../src/ui/sessions.mjs';
import { loadAll } from '../../src/ui/usage/index.mjs';
import { costOf } from '../../src/ui/usage/prices.mjs';
import { encodePath, tasksDir } from '../../src/store.mjs';
import { UUID_RE, useFakeClaude } from './chat-helpers.mjs';
import { api, openEvents, startUi } from './helpers.mjs';
import { SESSIONS, entry, installExplorer, useUsageEnv } from './usage-helpers.mjs';

const CHAT_SOLO = SESSIONS.solo; // a chat with no task, whose session file is installed
const CHAT_GONE = 'bbbbbbbb-0000-4000-8000-000000000001'; // a chat with no session file
const CHAT_WORK = 'cccccccc-0000-4000-8000-000000000001'; // a chat that worked on ex-two
const TIMEOUT_MS = 6000; // the review timeout in these tests: long enough that a slow runner (Windows CI) presses Stop before it fires

let env;
let fake;
let ui;
let ev;
let checkout; // a directory a task's step log says it ran in

const transcriptsDir = () => path.join(env.home, 'live-review', 'transcripts');
const transcriptFolder = (key) => path.join(transcriptsDir(), key.replaceAll('~', '_'));
const transcriptPath = (key) => path.join(transcriptFolder(key), 'transcript.md');
const reviewCwd = () => path.join(env.home, 'live-review', 'cwd');
const recordFile = (key) => path.join(env.home, 'live-review', `${key}.json`);
const readRecord = (key) => JSON.parse(readFileSync(recordFile(key), 'utf8'));
const projectDirOf = (cwd) => path.join(env.config, 'projects', encodePath(cwd));
const taskQ = (slug) => `repoId=${env.repoId}&slug=${slug}`;
const chatQ = (id) => `repoId=${env.repoId}&chatId=${id}`;
const getReview = async (q) => {
  const r = await api(ui, 'GET', `/api/live-review?${q}`);
  assert.equal(r.status, 200, r.text);
  return r.json;
};
const ask = (target, text = 'What went wrong?', model = 'haiku') =>
  api(ui, 'POST', '/api/live-review/message', { body: { repoId: env.repoId, ...target, text, model } });
const stopReq = (target) => api(ui, 'POST', '/api/live-review/stop', { body: { repoId: env.repoId, ...target } });
const resetReq = (q) => api(ui, 'DELETE', `/api/live-review?${q}`);
const keyTask = (slug) => keyOf({ kind: 'task', repoId: env.repoId, slug });
const keyChat = (chatId) => keyOf({ kind: 'chat', repoId: env.repoId, chatId });

// The next `live-review` event of `key` that says the answer ended, received after `since`.
const ended = (key, since, ms = 10_000) => ev.waitFor((e) => e.type === 'live-review' && e.data.key === key && e.data.busy === false, ms, since);
const entriesSince = (key, since) => ev.events.slice(since).filter((e) => e.type === 'live-review' && e.data.key === key).flatMap((e) => e.data.entries);
const argvOf = (run) => {
  const a = run.argv;
  const all = (flag) => a.flatMap((x, i) => (x === flag ? [a[i + 1]] : []));
  return { a, one: (flag) => all(flag)[0], all };
};

// A review session's own JSONL, where Claude Code would have written it (under the review's cwd).
function writeReviewJsonl(sessionId, lines) {
  const dir = projectDirOf(reviewCwd());
  mkdirSync(dir, { recursive: true });
  const at = new Date().toISOString();
  const text = lines.map((l) => JSON.stringify({ sessionId, cwd: reviewCwd(), timestamp: at, ...l })).join('\n') + '\n';
  writeFileSync(path.join(dir, `${sessionId}.jsonl`), text);
  return path.join(dir, `${sessionId}.jsonl`);
}
const usageOf = (o, i = 1000, cr = 5000, c5 = 100) => ({ input_tokens: i, output_tokens: o, cache_read_input_tokens: cr, cache_creation_input_tokens: c5, cache_creation: { ephemeral_5m_input_tokens: c5, ephemeral_1h_input_tokens: 0 } });

before(async () => {
  env = useUsageEnv();
  fake = useFakeClaude();
  process.env.CLAUDE_CONFIG_DIR = env.config; // the usage fixtures and the review JSONL live in the usage env's config dir
  installExplorer(env);
  checkout = tmpDir('shipline-review-code-');
  env.install('explorer-solo', CHAT_SOLO);
  env.install('clean', SESSIONS.clean);
  env.install('clean', CHAT_WORK);
  const base = { created: '2026-12-01T09:00:00.000Z', last_active: '2026-12-01T10:00:00.000Z', task_dir: null, task_dirs: [], status: 'ended' };
  addChat(env.root, { ...base, id: CHAT_SOLO, title: 'Fix the login bug' });
  addChat(env.root, { ...base, id: CHAT_GONE, title: 'A chat without a session file' });
  const twoDir = path.join(tasksDir(env.root), 'ex-two');
  addChat(env.root, { ...base, id: CHAT_WORK, title: 'Work on export two', task_dir: twoDir, task_dirs: [twoDir] });
  env.task('fresh', { title: 'Just started' });
  env.task('moved', {
    title: 'Ran in a checkout',
    step_log: [entry('understand', '2026-12-01T09:00:00.000Z', 'start', SESSIONS.clean, checkout)],
  });
  fake.script('normal-turn');
  ui = await startUi(env.dir, { env: { SHIPLINE_LIVE_REVIEW_TIMEOUT_MS: String(TIMEOUT_MS) } });
  ev = await openEvents(ui);
});
after(async () => {
  if (ev) ev.close();
  if (ui) await ui.close();
  fake.cleanup();
  removeDir(checkout);
  env.cleanup();
});

describe('transcriptFolderName', () => {
  // Claude Code refuses a path with '~' and a digit ("suspicious Windows path pattern"): a repo id starting with a digit
  // used to block the reviewer's readable transcript.
  test('has no ~ even when the repo id starts with a digit', () => {
    const key = keyOf({ kind: 'task', repoId: '2dfaba6b2642', slug: 'habit-grid-web-app' });
    assert.equal(key, 'task~2dfaba6b2642~habit-grid-web-app');
    assert.equal(transcriptFolderName(key), 'task_2dfaba6b2642_habit-grid-web-app');
    const chat = keyOf({ kind: 'chat', repoId: '9abc', chatId: '1b2c3d4e-0000-4000-8000-000000000000' });
    assert.doesNotMatch(transcriptFolderName(chat), /~/);
  });
});

describe('reviewArgs', () => {
  const base = { sessionId: '5a11ed00-0000-4000-8000-000000000001', model: 'haiku', addDirs: ['/a', '/b'], systemPromptFile: '/p/prompt.md' };

  test('a first question passes --session-id, a later one --resume (never --fork-session)', () => {
    const first = reviewArgs(base);
    assert.deepEqual(first.slice(0, 9), ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', '--session-id', base.sessionId]);
    assert.ok(!first.includes('--resume'));
    const later = reviewArgs({ ...base, resume: true });
    assert.equal(later[7], '--resume');
    assert.ok(!later.includes('--session-id'));
    for (const a of [first, later]) assert.ok(!a.includes('--fork-session'));
  });

  test('only Read, Grep and Glob, the model, one --add-dir per directory, the system prompt, and no MCP or permission prompt tool', () => {
    const a = reviewArgs(base);
    assert.equal(a[a.indexOf('--tools') + 1], 'Read,Grep,Glob');
    assert.equal(a[a.indexOf('--model') + 1], 'haiku');
    assert.equal(a[a.indexOf('--permission-mode') + 1], 'default');
    assert.ok(a.includes('--strict-mcp-config'), 'no MCP servers load');
    assert.deepEqual(a.flatMap((x, i) => (x === '--add-dir' ? [a[i + 1]] : [])), ['/a', '/b']);
    assert.equal(a[a.indexOf('--append-system-prompt-file') + 1], '/p/prompt.md');
    assert.ok(!a.includes('--append-system-prompt'), 'the prompt goes in a file (cmd.exe cuts arguments at a newline)');
    for (const flag of ['--mcp-config', '--permission-prompt-tool', '--allowedTools', '--settings', '--bare']) assert.ok(!a.includes(flag), flag);
  });

  test('refuses a model that is not on the list', () => {
    assert.deepEqual(REVIEW_MODELS, ['haiku', 'sonnet', 'opus']);
    assert.throws(() => reviewArgs({ ...base, model: 'gpt' }), /Unknown review model/);
  });
});

describe('GET /api/live-review: what the reviewer may read', () => {
  test('a task: the index sessions, the manifest sessions, the chats that worked on it, subagent runs, the task folder and the code', async () => {
    const d = await getReview(taskQ('ex-two'));
    assert.equal(d.key, keyTask('ex-two'));
    assert.deepEqual(d.target, { kind: 'task', repoId: env.repoId, slug: 'ex-two' });
    assert.equal(d.header.kind, 'task');
    assert.equal(d.header.title, 'Export two');
    assert.equal(d.header.chatId, CHAT_WORK, 'the chat with the latest activity among those that worked on it');
    assert.equal(d.header.running, false);
    assert.equal(typeof d.header.step, 'string');
    assert.ok(d.header.project);
    const paths = d.readable.map((r) => r.path);
    const projectDir = projectDirOf(env.root);
    assert.ok(paths.includes(path.join(projectDir, `${SESSIONS.ex}.jsonl`)), 'a manifest and index session');
    assert.ok(paths.includes(path.join(projectDir, `${CHAT_WORK}.jsonl`)), "the task's chat");
    assert.equal(d.readable.find((r) => r.path === path.join(projectDir, `${CHAT_WORK}.jsonl`)).label, `Session ${CHAT_WORK.slice(0, 8)} (main chat)`);
    const subs = d.readable.find((r) => /subagent runs/.test(r.label));
    assert.match(subs.label, /^2 subagent runs/);
    assert.equal(subs.path, path.join(projectDir, SESSIONS.ex, 'subagents'));
    assert.deepEqual(d.readable.find((r) => r.label === 'Task folder'), { label: 'Task folder', path: path.join(tasksDir(env.root), 'ex-two') });
    assert.deepEqual(d.readable.at(-1), { label: `Code: ${env.root}`, path: env.root });
    assert.ok(d.usage && d.usage.requests > 0, 'the task totals from the index');
    assert.equal(d.review.sessionId, null);
    assert.equal(d.review.model, 'haiku');
    assert.equal(d.review.costUsd, null);
    assert.equal(d.review.busy, false);
    assert.deepEqual(d.review.entries, []);
    assert.equal(typeof d.review.epoch, 'string');
    assert.equal(d.review.version, 0);
  });

  test("a task's code is the checkout its step log ran in", async () => {
    const d = await getReview(taskQ('moved'));
    assert.deepEqual(d.readable.at(-1), { label: `Code: ${checkout}`, path: checkout });
    assert.ok(d.readable.some((r) => r.path === path.join(projectDirOf(env.root), `${SESSIONS.clean}.jsonl`)), 'the session in its step log');
  });

  test('a task that has just started has the readable transcript, the task folder and the code only', async () => {
    const d = await getReview(taskQ('fresh'));
    assert.deepEqual(d.readable.map((r) => r.label), ['Readable transcript', 'Task folder', `Code: ${env.root}`]);
    assert.equal(d.usage, null);
  });

  test('a chat with no task: its own session, the repo root as the code, and its usage totals', async () => {
    const d = await getReview(chatQ(CHAT_SOLO));
    assert.equal(d.key, keyChat(CHAT_SOLO));
    assert.deepEqual(d.header, { kind: 'chat', title: 'Fix the login bug', project: d.header.project, step: null, running: false, status: 'ended', steps: [], chatId: CHAT_SOLO });
    assert.equal(d.auto, null);
    assert.deepEqual(d.readable.map((r) => r.label), ['Readable transcript', `Session ${CHAT_SOLO.slice(0, 8)} (main chat)`, `Code: ${env.root}`]);
    assert.ok(d.usage && d.usage.requests > 0);
  });

  test("the header's status is the list's, for each kind of task, and the steps include a custom one", async () => {
    const step = (id, status, extra = {}) => ({ id, name: id, status, ...extra });
    env.task('st-done', { complete: true });
    env.task('st-left', { abandoned: true });
    env.task('st-open', { steps: [step('build', 'current'), step('design-review', 'pending', { name: 'Design review', custom: true })] });
    const rows = (await api(ui, 'GET', '/api/live-review/list')).json.items;
    for (const [slug, status] of [['st-done', 'finished'], ['st-left', 'abandoned'], ['st-open', 'open']]) {
      const d = await getReview(taskQ(slug));
      assert.equal(d.header.status, status, slug);
      const row = rows.find((r) => r.slug === slug);
      assert.equal(row?.status, status, `${slug} in the list`);
      assert.equal(row.stepName, slug === 'st-open' ? 'build' : null);
      if (slug === 'st-open') {
        assert.deepEqual(d.header.steps, [
          { id: 'build', name: 'build', status: 'current' },
          { id: 'design-review', name: 'Design review', status: 'pending', custom: true },
        ]);
      }
    }
  });

  test('the automatic review comes with the page, already marked as seen', async () => {
    env.task('st-auto', { complete: true });
    const key = keyTask('st-auto');
    mkdirSync(path.dirname(recordFile(key)), { recursive: true });
    writeFileSync(recordFile(key), JSON.stringify({ version: 1, key, sessionId: SESSIONS.clean, model: 'haiku', auto: { at: '2026-12-01T10:00:00.000Z', verdict: 'problem', summary: 'The export test was never run.', unseen: true } }));
    const d = await getReview(taskQ('st-auto'));
    assert.equal(d.auto.verdict, 'problem');
    assert.equal(d.auto.summary, 'The export test was never run.');
    assert.equal(d.auto.unseen, false);
  });

  test('400 for a bad target, 404 for an unknown one', async () => {
    const q = async (s) => (await api(ui, 'GET', `/api/live-review?${s}`)).status;
    assert.equal(await q(`repoId=${env.repoId}`), 400, 'neither slug nor chatId');
    assert.equal(await q(`repoId=${env.repoId}&slug=a&chatId=b`), 400, 'both');
    assert.equal(await q(`repoId=${env.repoId}&slug=..`), 400);
    assert.equal(await q(`repoId=${env.repoId}&chatId=a%20b`), 400);
    assert.equal(await q('slug=ex-one'), 400, 'repoId is required');
    assert.equal(await q(`repoId=${env.repoId}&slug=no-such-task`), 404);
    assert.equal(await q(`repoId=${env.repoId}&chatId=${'dddddddd-0000-4000-8000-000000000001'}`), 404);
    assert.equal(await q('repoId=deadbeef&slug=ex-one'), 404);
  });
});

describe('POST /api/live-review/message', () => {
  test('answers 202, streams the entries, writes the record first, and the argv is the read-only one', async () => {
    const key = keyChat(CHAT_SOLO);
    const stdinOut = path.join(fake.scratch, 'stdin-1.jsonl');
    const argvOut = fake.script('normal-turn', { FAKE_CLAUDE_STDIN_OUT: stdinOut });
    const since = ev.mark();
    const r = await ask({ chatId: CHAT_SOLO }, 'What went wrong?', 'haiku');
    assert.equal(r.status, 202, r.text);
    assert.deepEqual(r.json, { key });
    const record = readRecord(key);
    assert.equal(record.version, 1);
    assert.equal(record.key, key);
    assert.deepEqual(record.target, { kind: 'chat', repoId: env.repoId, chatId: CHAT_SOLO });
    assert.match(record.sessionId, UUID_RE);
    assert.equal(record.model, 'haiku');

    const last = await ended(key, since);
    assert.equal(last.data.costUsd, null, 'no review JSONL yet, so no cost');
    const entries = entriesSince(key, since);
    assert.ok(entries.some((e) => e.type === 'user' && e.text === 'What went wrong?'), 'the question is echoed');
    assert.ok(entries.some((e) => e.type === 'text' && e.text === 'Two entries.'), 'the answer streams in');
    assert.ok(entries.some((e) => e.type === 'result'));
    const events = ev.events.slice(since).filter((e) => e.type === 'live-review' && e.data.key === key);
    assert.equal(events[0].data.busy, true);
    assert.equal(typeof events[0].data.epoch, 'string');
    assert.equal(events.filter((e) => e.data.busy === false).length, 1, 'busy: false arrives once');

    const runs = fake.runs(argvOut);
    assert.equal(runs.length, 1);
    const { a, one, all } = argvOf(runs[0]);
    assert.equal(one('--session-id'), record.sessionId);
    assert.ok(!a.includes('--resume'));
    assert.equal(one('--model'), 'haiku');
    assert.equal(one('--tools'), 'Read,Grep,Glob');
    assert.deepEqual(all('--add-dir').sort(), [projectDirOf(env.root), transcriptFolder(key), env.root].sort());
    for (const flag of ['--mcp-config', '--permission-prompt-tool', '--fork-session', '--allowedTools']) assert.ok(!a.includes(flag), flag);
    assert.match(readFileSync(one('--append-system-prompt-file'), 'utf8'), new RegExp(`${path.join(projectDirOf(env.root), `${CHAT_SOLO}.jsonl`).replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}`), 'the system prompt names the exact files');
    assert.equal(realpathSync(runs[0].cwd), realpathSync(reviewCwd()), 'runs in its own folder, not in a repo');
    assert.equal(runs[0].mcpConfig, null);
    const sent = readFileSync(stdinOut, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0].message.content, [{ type: 'text', text: 'What went wrong?' }]);

    const d = await getReview(chatQ(CHAT_SOLO));
    assert.equal(d.review.sessionId, record.sessionId);
    assert.equal(d.review.busy, false);
    assert.ok(d.review.version > 0);
  });

  test('the next question resumes the same session, with the model of that question', async () => {
    const key = keyChat(CHAT_SOLO);
    const before = readRecord(key);
    // What Claude Code writes: the review session's JSONL, so the session can be resumed.
    writeReviewJsonl(before.sessionId, [
      { type: 'user', uuid: 'q-u1', message: { role: 'user', content: 'What went wrong?' } },
      { type: 'assistant', uuid: 'q-a1', requestId: 'rq1', message: { id: 'mq1', model: 'claude-haiku-4-5', usage: usageOf(10), content: [{ type: 'text', text: 'Nothing, as far as the transcript shows.' }] } },
    ]);
    const argvOut = fake.script('normal-turn');
    const since = ev.mark();
    const r = await ask({ chatId: CHAT_SOLO }, 'And the tokens?', 'sonnet');
    assert.equal(r.status, 202, r.text);
    await ended(key, since);
    const { a, one } = argvOf(fake.runs(argvOut)[0]);
    assert.equal(one('--resume'), before.sessionId);
    assert.ok(!a.includes('--session-id'));
    assert.ok(!a.includes('--fork-session'));
    assert.equal(one('--model'), 'sonnet');
    const after = readRecord(key);
    assert.equal(after.sessionId, before.sessionId);
    assert.equal(after.model, 'sonnet');
    assert.equal(after.created, before.created);
    assert.ok(!entriesSince(key, since).some((e) => e.type === 'notice' && e.text === NOTICE_NEW_SESSION));
  });

  test('GET: the conversation is rebuilt from the review JSONL and the cost comes from the price table, once per request', async () => {
    const key = keyChat(CHAT_SOLO);
    const { sessionId } = readRecord(key);
    // One request written twice (an early block with a partial count, then the final one), and a second request.
    writeReviewJsonl(sessionId, [
      { type: 'user', uuid: 'q-u1', message: { role: 'user', content: 'What went wrong?' } },
      { type: 'assistant', uuid: 'q-a1', requestId: 'rq1', message: { id: 'mq1', model: 'claude-haiku-4-5', usage: usageOf(10), content: [{ type: 'text', text: 'Looking.' }] } },
      { type: 'assistant', uuid: 'q-a2', requestId: 'rq1', message: { id: 'mq1', model: 'claude-haiku-4-5', usage: usageOf(50), content: [{ type: 'tool_use', id: 'q-t1', name: 'Read', input: { file_path: 'README.md' } }] } },
      { type: 'user', uuid: 'q-u2', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'q-t1', content: '# Todo' }] } },
      { type: 'assistant', uuid: 'q-a3', requestId: 'rq2', message: { id: 'mq2', model: 'claude-haiku-4-5', usage: usageOf(80, 2000, 9000, 0), content: [{ type: 'text', text: 'Nothing went wrong.' }] } },
    ]);
    const d = await getReview(chatQ(CHAT_SOLO));
    const row = (o, i, cr, c5) => ({ m: 'claude-haiku-4-5', i, o, cr, c5, c1: 0 });
    const expected = costOf(row(50, 1000, 5000, 100)) + costOf(row(80, 2000, 9000, 0));
    assert.ok(expected > 0);
    assert.ok(Math.abs(d.review.costUsd - expected) < 1e-12, `${d.review.costUsd} vs ${expected}`);
    const types = d.review.entries.map((e) => e.type);
    assert.deepEqual(types, ['user', 'text', 'tool_use', 'tool_result', 'text']);
    assert.equal(d.review.entries[0].text, 'What went wrong?');
    assert.equal(d.review.entries.at(-1).text, 'Nothing went wrong.');
    assert.deepEqual(d.review.entries.map((e) => e.pos), [1, 2, 3, 4, 5]);
  });

  test('review sessions never appear in the usage index', async () => {
    const { sessionId } = readRecord(keyChat(CHAT_SOLO));
    const r = await api(ui, 'GET', '/api/usage?range=all&group=session');
    assert.equal(r.status, 200);
    assert.ok(!r.text.includes(sessionId), 'not in the explorer');
    assert.ok(loadAll().every((rec) => rec.sessionId !== sessionId), 'not in the index files');
    const chats = await api(ui, 'GET', '/api/chats');
    assert.ok(!chats.text.includes(sessionId), 'not in the chat list');
  });

  test('the first question of a task with no transcript yet says so in the system prompt', async () => {
    const key = keyTask('fresh');
    const argvOut = fake.script('normal-turn');
    const since = ev.mark();
    assert.equal((await ask({ slug: 'fresh' })).status, 202);
    await ended(key, since);
    const run = fake.runs(argvOut)[0];
    const { one, all } = argvOf(run);
    assert.match(readFileSync(one('--append-system-prompt-file'), 'utf8'), /No transcript exists yet/);
    assert.deepEqual(all('--add-dir').sort(), [path.join(tasksDir(env.root), 'fresh'), transcriptFolder(key), env.root].sort());
  });

  test('400 for empty text or a model that is not on the list, 404 for an unknown target', async () => {
    assert.equal((await ask({ chatId: CHAT_SOLO }, '   ')).status, 400);
    assert.equal((await ask({ chatId: CHAT_SOLO }, 'hi', 'gpt-9')).status, 400);
    assert.equal((await api(ui, 'POST', '/api/live-review/message', { body: { repoId: env.repoId, chatId: CHAT_SOLO, text: 'hi' } })).status, 400, 'no model');
    assert.equal((await ask({ slug: 'no-such-task' })).status, 404);
    assert.equal((await ask({ chatId: CHAT_SOLO, slug: 'ex-one' })).status, 400);
  });

  test('503 claude-unavailable when there is no claude; the GET still works', async () => {
    const savedBin = process.env.SHIPLINE_CLAUDE_BIN;
    const savedPath = process.env.PATH;
    delete process.env.SHIPLINE_CLAUDE_BIN;
    process.env.PATH = '';
    try {
      const r = await ask({ chatId: CHAT_GONE });
      assert.equal(r.status, 503);
      assert.equal(r.json.error.code, 'claude-unavailable');
      assert.equal(existsSync(recordFile(keyChat(CHAT_GONE))), false, 'nothing was started');
    } finally {
      process.env.SHIPLINE_CLAUDE_BIN = savedBin;
      process.env.PATH = savedPath;
    }
    assert.equal((await api(ui, 'GET', `/api/live-review?${chatQ(CHAT_GONE)}`)).status, 200);
  });
});

describe('the readable transcript', () => {
  const SID = 'dddddddd-0000-4000-8000-000000000001';
  const BIG = 'dddddddd-0000-4000-8000-000000000002';
  const readTranscript = (key) => readFileSync(transcriptPath(key), 'utf8');
  const jsonl = (file, lines) => {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, lines.map((l) => JSON.stringify({ cwd: env.root, ...l })).join('\n') + '\n');
  };
  const at = (hms) => `2026-12-03T${hms}.000Z`;
  const asst = (hms, requestId, content, usage) => ({ type: 'assistant', timestamp: at(hms), requestId, message: { id: `m-${requestId}`, role: 'assistant', model: 'claude-opus-5-5', content, usage } });
  const userText = (hms, text) => ({ type: 'user', timestamp: at(hms), message: { role: 'user', content: text } });
  const result = (hms, id, content, isError = false) => ({ type: 'user', timestamp: at(hms), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, ...(isError ? { is_error: true } : {}) }] } });

  before(() => {
    const main = path.join(projectDirOf(env.root), `${SID}.jsonl`);
    jsonl(main, [
      userText('10:00:00', 'Plan it'),
      asst('10:00:05', 'r1', [{ type: 'thinking', thinking: 'hmmmm' }, { type: 'text', text: 'Reading.' }, { type: 'tool_use', id: 'tu1', name: 'Read', input: { file_path: '/x/a.js' } }], usageOf(2, 1, 3, 4)),
      result('10:00:06', 'tu1', 'fine'),
      asst('10:00:10', 'r2', [{ type: 'tool_use', id: 'tu2', name: 'Agent', input: { description: 'Look around' } }], usageOf(7, 5, 6, 0)),
      result('10:02:00', 'tu2', 'X'.repeat(700), true),
      result('10:02:01', 'tu2b', 'PreToolUse:Bash hook error: Shipline: not on main', true),
      asst('10:03:00', 'r3', [{ type: 'text', text: 'Z'.repeat(2500) }], usageOf(1, 1, 1, 1)),
      { type: 'user', timestamp: at('10:04:00'), isCompactSummary: true, message: { role: 'user', content: 'Summary of the work.' } },
      userText('10:04:30', '<task-notification><summary>Background job done</summary></task-notification>'),
    ]);
    jsonl(path.join(projectDirOf(env.root), SID, 'subagents', 'agent-s1.jsonl'), [
      { ...userText('10:00:20', 'Look around please'), isSidechain: true },
      { ...asst('10:00:30', 's1r1', [{ type: 'tool_use', id: 'su1', name: 'Grep', input: { pattern: 'foo' } }], usageOf(1, 1, 1, 1)), isSidechain: true },
    ]);
    writeFileSync(path.join(projectDirOf(env.root), SID, 'subagents', 'agent-s1.meta.json'), JSON.stringify({ agentType: 'shipline:qa-bug-hunter', description: 'Look around' }));
    env.task('readable', { title: 'Readable one', sessions: [SID], step_log: [entry('plan', at('10:00:15'), 'start', SID)] });
    env.task('bigtask', { title: 'Big one', sessions: [BIG] });
    jsonl(path.join(projectDirOf(env.root), `${BIG}.jsonl`), Array.from({ length: 300 }, (_, i) => userText(`11:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}`, `Q${String(i).padStart(4, '0')} ${'w'.repeat(2000)}`)));
  });

  test('written before the question: all sessions and subagent runs in time order, with step markers and [file:line]', async () => {
    const key = keyTask('readable');
    const since = ev.mark();
    fake.script('normal-turn');
    assert.equal((await ask({ slug: 'readable' })).status, 202);
    await ended(key, since);
    const t = readTranscript(key);
    const order = [
      `## 2026-12-03T10:00:00Z session ${SID} started (${env.root})`,
      `2026-12-03T10:00:00Z [${SID}.jsonl:1] USER: Plan it`,
      `[${SID}.jsonl:2] (thinking, 5 chars)`,
      `[${SID}.jsonl:2] CLAUDE: Reading.`,
      `[${SID}.jsonl:2] → Read: /x/a.js {"file_path":"/x/a.js"}`,
      '(tokens: in 1, out 2, cache read 3, cache write 4)',
      `[${SID}.jsonl:3] ← ok fine`,
      '## 2026-12-03T10:00:15Z step plan start',
      '### Subagent QA tester (s1): Look around',
      '[subagents/agent-s1.jsonl:1] USER: Look around please',
      '[subagents/agent-s1.jsonl:2] → Grep: foo {"pattern":"foo"}',
      '### End of subagent QA tester',
      `[${SID}.jsonl:5] ← ERROR ${'X'.repeat(600)} (700 chars)`,
      `[${SID}.jsonl:6] ← STOPPED (guardrail) PreToolUse:Bash hook error: Shipline: not on main`,
    ];
    let from = 0;
    for (const part of order) {
      const i = t.indexOf(part, from);
      assert.ok(i >= from, `"${part}" is there, after the one before it`);
      from = i;
    }
    assert.ok(t.indexOf('[subagents/agent-s1.jsonl:2]') < t.indexOf(`[${SID}.jsonl:5]`), 'the subagent sits where it happened, before the main result at 10:02');
    assert.ok(t.includes(`CLAUDE: ${'Z'.repeat(2000)}... (2500 chars)`), "Claude's text is capped at 2000 characters");
    assert.ok(!t.includes('Z'.repeat(2001)));
    assert.ok(t.includes('(tokens: in 5, out 7, cache read 6, cache write 0)'), 'a request with no text still has its tokens');
    assert.ok(t.split('\n').some((l) => l === '## compacted'), 'the compaction point');
    assert.ok(t.includes('task notification: Background job done'));
    assert.ok(!t.startsWith('Earlier entries were trimmed'));
  });

  test('the folder is an --add-dir and the system prompt says to read the transcript first', async () => {
    const key = keyTask('readable');
    const argvOut = fake.script('normal-turn');
    const since = ev.mark();
    assert.equal((await ask({ slug: 'readable' })).status, 202);
    await ended(key, since);
    const { one, all } = argvOf(fake.runs(argvOut)[0]);
    assert.ok(all('--add-dir').includes(transcriptFolder(key)));
    assert.ok(!all('--add-dir').includes(transcriptsDir()), 'not the whole folder');
    const prompt = readFileSync(one('--append-system-prompt-file'), 'utf8');
    assert.ok(prompt.includes(`Readable transcript: ${transcriptPath(key)}`), 'listed with its exact path');
    assert.match(prompt, /Read the Readable transcript first/);
    assert.match(prompt, /raw session files only for detail/);
    const d = await getReview(taskQ('readable'));
    assert.equal(d.readable[0].label, 'Readable transcript');
  });

  test('the file is overwritten on each question, with no temp file left', async () => {
    const key = keyTask('readable');
    const file = transcriptPath(key);
    mkdirSync(transcriptFolder(key), { recursive: true });
    writeFileSync(file, 'stale');
    const since = ev.mark();
    fake.script('normal-turn');
    assert.equal((await ask({ slug: 'readable' })).status, 202);
    await ended(key, since);
    assert.ok(readFileSync(file, 'utf8').includes('Plan it'));
    assert.deepEqual(readdirSync(transcriptFolder(key)).filter((n) => n.endsWith('.tmp')), []);
  });

  test('past 400,000 characters the oldest entries are dropped and the file says so', async () => {
    const key = keyTask('bigtask');
    const since = ev.mark();
    fake.script('normal-turn');
    assert.equal((await ask({ slug: 'bigtask' })).status, 202);
    await ended(key, since);
    const t = readTranscript(key);
    assert.ok(t.startsWith('Earlier entries were trimmed; the raw files have everything.'));
    assert.ok(t.length <= 400_000);
    assert.ok(t.includes('Q0299 '), 'the newest entry stays');
    assert.ok(!t.includes('Q0000 '), 'the oldest is gone');
  });
});

describe('busy, Stop, the timeout and a failing process', () => {
  test('a second question, and Start over, while one is answering are 409; Stop is a no-op when idle', async () => {
    const key = keyTask('ex-two');
    assert.equal((await stopReq({ slug: 'ex-two' })).status, 200, 'Stop with nothing running');
    fake.unrelease();
    fake.script('busy-turn');
    const since = ev.mark();
    assert.equal((await ask({ slug: 'ex-two' })).status, 202);
    await ev.waitFor((e) => e.type === 'live-review' && e.data.key === key && e.data.entries.some((x) => x.type === 'text'), 8000, since);
    const second = await ask({ slug: 'ex-two' }, 'Another question');
    assert.equal(second.status, 409);
    assert.equal(second.json.error.code, 'review-busy');
    assert.equal((await getReview(taskQ('ex-two'))).review.busy, true);
    const del = await resetReq(taskQ('ex-two'));
    assert.equal(del.status, 409, 'Start over while busy');
    assert.equal(del.json.error.code, 'review-busy');
    assert.ok(existsSync(recordFile(key)), 'the record is still there');
    fake.release();
    await ended(key, since);
    assert.equal((await getReview(taskQ('ex-two'))).review.busy, false);
    fake.unrelease();
  });

  test('Stop kills the run, keeps what streamed and adds a "Stopped" notice', async () => {
    const key = keyTask('ex-two');
    fake.unrelease();
    fake.script('busy-turn');
    const since = ev.mark();
    assert.equal((await ask({ slug: 'ex-two' }, 'Stop me')).status, 202);
    await ev.waitFor((e) => e.type === 'live-review' && e.data.key === key && e.data.entries.some((x) => x.type === 'text' && x.text === 'Working on it.'), 8000, since);
    assert.equal((await stopReq({ slug: 'ex-two' })).status, 200);
    await ended(key, since);
    const entries = entriesSince(key, since);
    assert.ok(entries.some((e) => e.type === 'text' && e.text === 'Working on it.'), 'what streamed stays');
    assert.ok(entries.some((e) => e.type === 'notice' && e.text === NOTICE_STOPPED));
    assert.equal((await getReview(taskQ('ex-two'))).review.busy, false);
    assert.ok(existsSync(recordFile(key)));
  });

  test('an answer that takes too long is killed and says so', async () => {
    const key = keyTask('ex-two');
    fake.unrelease();
    fake.script('busy-turn');
    const since = ev.mark();
    const t0 = Date.now();
    assert.equal((await ask({ slug: 'ex-two' }, 'Take your time')).status, 202);
    await ended(key, since, TIMEOUT_MS + 8000);
    assert.ok(Date.now() - t0 >= TIMEOUT_MS - 200, 'not before the timeout');
    assert.ok(entriesSince(key, since).some((e) => e.type === 'notice' && e.text === NOTICE_TIMEOUT));
    assert.equal((await getReview(taskQ('ex-two'))).review.busy, false);
  });

  test('a process that fails shows the last stderr line and leaves the record; the next question falls back to a new session', async () => {
    const key = keyChat(CHAT_GONE);
    fake.script('early-exit');
    let since = ev.mark();
    assert.equal((await ask({ chatId: CHAT_GONE }, 'Will this work?')).status, 202);
    await ended(key, since);
    const failed = entriesSince(key, since).find((e) => e.type === 'notice' && e.level === 'error');
    assert.equal(failed.text, 'fake-claude: something went badly wrong');
    const first = readRecord(key);
    assert.match(first.sessionId, UUID_RE);

    // No review JSONL was ever written for that session, so --resume would fail: a new session is started instead.
    const argvOut = fake.script('normal-turn');
    since = ev.mark();
    assert.equal((await ask({ chatId: CHAT_GONE }, 'Try again', 'opus')).status, 202);
    await ended(key, since);
    const second = readRecord(key);
    assert.notEqual(second.sessionId, first.sessionId, 'the record points at the new session');
    assert.equal(second.model, 'opus');
    assert.equal(second.created, first.created);
    const { a, one } = argvOf(fake.runs(argvOut)[0]);
    assert.equal(one('--session-id'), second.sessionId);
    assert.ok(!a.includes('--resume'));
    assert.ok(entriesSince(key, since).some((e) => e.type === 'notice' && e.text === NOTICE_NEW_SESSION));
  });
});

describe('DELETE /api/live-review (Start over)', () => {
  test('removes the record and the conversation; the next question starts a new session; an idle review with no record is a no-op', async () => {
    const key = keyChat(CHAT_SOLO);
    const old = readRecord(key);
    const epoch = (await getReview(chatQ(CHAT_SOLO))).review.epoch;
    const since = ev.mark();
    assert.equal((await resetReq(chatQ(CHAT_SOLO))).status, 200);
    assert.equal(existsSync(recordFile(key)), false);
    const event = await ev.waitFor((e) => e.type === 'live-review' && e.data.key === key && e.data.entries.length === 0 && e.data.busy === false, 3000, since);
    assert.notEqual(event.data.epoch, epoch, 'other tabs see a new epoch and load the page again');
    const d = await getReview(chatQ(CHAT_SOLO));
    assert.equal(d.review.sessionId, null);
    assert.deepEqual(d.review.entries, []);
    assert.equal(d.review.costUsd, null);
    assert.equal(d.review.model, 'haiku');
    assert.equal((await resetReq(chatQ(CHAT_SOLO))).status, 200, 'nothing to remove');
    assert.equal((await resetReq(taskQ('no-such-task'))).status, 404);
    assert.equal((await resetReq(`repoId=${env.repoId}`)).status, 400);
    assert.ok(existsSync(path.join(projectDirOf(reviewCwd()), `${old.sessionId}.jsonl`)), "the old review session's JSONL is left where Claude Code wrote it");

    const argvOut = fake.script('normal-turn');
    const next = ev.mark();
    assert.equal((await ask({ chatId: CHAT_SOLO })).status, 202);
    await ended(key, next);
    const fresh = readRecord(key);
    assert.notEqual(fresh.sessionId, old.sessionId);
    assert.equal(argvOf(fake.runs(argvOut)[0]).one('--session-id'), fresh.sessionId);
  });
});

describe('Stop and Start over after the target is gone', () => {
  test('a record left behind by a deleted task is stopped and reset by key; a key with nothing is still 404', async () => {
    const target = { kind: 'task', repoId: env.repoId, slug: 'deleted-task' };
    const key = keyOf(target);
    mkdirSync(path.dirname(recordFile(key)), { recursive: true });
    writeFileSync(recordFile(key), JSON.stringify({ version: 1, key, target, sessionId: '5a11ed00-0000-4000-8000-0000000000dd', model: 'haiku', created: 'x', updated: 'x' }));
    mkdirSync(transcriptFolder(key), { recursive: true });
    writeFileSync(transcriptPath(key), 'old');
    assert.equal((await api(ui, 'GET', `/api/live-review?${taskQ('deleted-task')}`)).status, 404, 'the task itself is gone');
    assert.equal((await stopReq({ slug: 'deleted-task' })).status, 200);
    assert.equal((await resetReq(taskQ('deleted-task'))).status, 200);
    assert.equal(existsSync(recordFile(key)), false);
    assert.equal(existsSync(transcriptFolder(key)), false, 'its transcript folder goes too');
    assert.equal((await stopReq({ slug: 'deleted-task' })).status, 404, 'nothing left for that key');
    assert.equal((await resetReq(taskQ('deleted-task'))).status, 404);
  });
});

describe('GET /api/live-review/list', () => {
  const CHAT_WT = 'eeeeeeee-0000-4000-8000-000000000001'; // a chat with no task, in a worktree of the project
  const CHAT_REVIEWED = 'ffffffff-0000-4000-8000-000000000001'; // a chat with no task and a stored review
  const REVIEWED_SESSION = '5a11ed00-0000-4000-8000-0000000000aa';
  let worktree;
  const list = async () => {
    const r = await api(ui, 'GET', '/api/live-review/list');
    assert.equal(r.status, 200, r.text);
    return r.json.items;
  };
  const taskRow = (items, slug) => items.find((i) => i.kind === 'task' && i.repoId === env.repoId && i.slug === slug);
  const chatRow = (items, id) => items.find((i) => i.kind === 'chat' && i.chatId === id);

  before(() => {
    env.task('abandoned-one', { title: 'Given up', abandoned: true, step_log: [entry('understand', '2026-12-05T08:00:00.000Z', 'start', null)] });
    worktree = tmpDir('shipline-review-wt-');
    registerWorktree(worktree, env.repoId, { chatId: CHAT_WT });
    const base = { created: '2026-12-03T09:00:00.000Z', last_active: '2026-12-03T10:00:00.000Z', task_dir: null, task_dirs: [], status: 'ended' };
    addChat(realpathSync(worktree), { ...base, id: CHAT_WT, title: 'A chat in a worktree' });
    addChat(env.root, { ...base, id: CHAT_REVIEWED, title: 'A reviewed chat', last_active: '2026-12-04T10:00:00.000Z' });
    writeReviewJsonl(REVIEWED_SESSION, [
      { type: 'user', uuid: 'l-u1', message: { role: 'user', content: 'Why?' } },
      { type: 'assistant', uuid: 'l-a1', requestId: 'lr1', message: { id: 'lm1', model: 'claude-haiku-4-5', usage: usageOf(40), content: [{ type: 'text', text: 'Because.' }] } },
    ]);
    const key = keyChat(CHAT_REVIEWED);
    mkdirSync(path.dirname(recordFile(key)), { recursive: true });
    writeFileSync(recordFile(key), JSON.stringify({ version: 1, key, target: { kind: 'chat', repoId: env.repoId, chatId: CHAT_REVIEWED }, sessionId: REVIEWED_SESSION, model: 'haiku', created: '2026-12-04T11:00:00.000Z', updated: '2026-12-04T11:05:00.000Z' }));
  });
  after(() => {
    if (worktree) removeDir(worktree);
  });

  test('a finished, an abandoned and an open task each have a row, with their status, step and title', async () => {
    const items = await list();
    const done = taskRow(items, 'ex-one');
    assert.equal(done.status, 'finished');
    assert.equal(done.title, 'Export one');
    assert.equal(done.step, null);
    assert.equal(done.kind, 'task');
    assert.ok(done.project);
    const gone = taskRow(items, 'abandoned-one');
    assert.equal(gone.status, 'abandoned');
    assert.equal(gone.title, 'Given up');
    assert.equal(gone.step, null);
    assert.equal(gone.lastActivity, '2026-12-05T08:00:00.000Z', 'the latest step-log entry');
    const open = taskRow(items, 'ex-two');
    assert.equal(open.status, 'open');
    assert.equal(typeof open.step, 'string');
    assert.equal(open.chatId, undefined);
  });

  test('a task with no step log is dated by its manifest file', async () => {
    const fresh = taskRow(await list(), 'fresh');
    assert.ok(Number.isFinite(Date.parse(fresh.lastActivity)));
  });

  test('a chat that ran a task has no row of its own; a chat without a task does', async () => {
    const items = await list();
    assert.equal(chatRow(items, CHAT_WORK), undefined, "covered by ex-two's row");
    const solo = chatRow(items, CHAT_SOLO);
    assert.equal(solo.kind, 'chat');
    assert.equal(solo.title, 'Fix the login bug');
    assert.equal(solo.status, 'ended');
    assert.equal(solo.step, null);
    assert.equal(solo.slug, undefined);
    assert.ok(chatRow(items, CHAT_GONE));
  });

  test('a worktree chat is listed under its main project', async () => {
    const row = chatRow(await list(), CHAT_WT);
    assert.equal(row.repoId, env.repoId);
    assert.equal(row.title, 'A chat in a worktree');
    assert.equal(row.project, taskRow(await list(), 'ex-one').project);
  });

  test('usage comes from the index and is null when nothing is indexed', async () => {
    const items = await list();
    const two = taskRow(items, 'ex-two');
    assert.ok(two.usage.tokens > 0);
    assert.equal(typeof two.usage.costUsd, 'number');
    assert.ok(chatRow(items, CHAT_SOLO).usage.tokens > 0, "the chat's own session");
    assert.equal(taskRow(items, 'fresh').usage, null);
    assert.equal(chatRow(items, CHAT_GONE).usage, null);
  });

  test('a review record shows when it was updated and its cost; no record is null', async () => {
    const items = await list();
    const row = chatRow(items, CHAT_REVIEWED);
    const expected = costOf({ m: 'claude-haiku-4-5', i: 1000, o: 40, cr: 5000, c5: 100, c1: 0 });
    assert.equal(row.review.updated, '2026-12-04T11:05:00.000Z');
    assert.ok(Math.abs(row.review.costUsd - expected) < 1e-12, `${row.review.costUsd} vs ${expected}`);
    assert.equal(taskRow(items, 'abandoned-one').review, null);
    assert.equal(chatRow(items, CHAT_WT).review, null);
  });

  test('sorted by the newest activity first', async () => {
    const items = await list();
    const at = items.map((i) => Date.parse(i.lastActivity) || 0);
    assert.deepEqual(at, [...at].sort((a, b) => b - a));
  });

  test('a review that was started over drops out of the row', async () => {
    assert.equal((await resetReq(chatQ(CHAT_REVIEWED))).status, 200);
    assert.equal(chatRow(await list(), CHAT_REVIEWED).review, null);
  });
});
