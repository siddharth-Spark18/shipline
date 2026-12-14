// Live review, Auto mode: the settings file and their validation, the checkpoints (a step that ended, a task that finished or
// was abandoned, a chat error), the queue that merges checkpoints while a review is busy, the daily cap and the spend date,
// the verdict in the review's record, and `unseen` cleared when the review is opened. The checkpoint tests drive
// createAutoReview with a stand-in review; the verdict tests run the real createLiveReview against test/fixtures/fake-claude.mjs
// (never the real claude). No server. Node 20+.
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createAutoReview, localDate, parseVerdict, NO_VERDICT, TIMED_OUT } from '../../src/ui/live-review-auto.mjs';
import { createLiveReview, keyOf, readRecord } from '../../src/ui/live-review.mjs';
import { addChat } from '../../src/ui/sessions.mjs';
import { tasksDir } from '../../src/store.mjs';
import { useFakeClaude } from './chat-helpers.mjs';
import { useUsageEnv } from './usage-helpers.mjs';

let env;
let fake;
let events; // what the stand-in hub was sent: [{ type, data }]

const hub = { send: (type, data) => events.push({ type, data }) };
const settingsFile = () => path.join(env.home, 'live-review', 'settings.json');
const spendFile = () => path.join(env.home, 'live-review', 'auto-spend.json');
const writeJson = (file, o) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(o));
};
const setMode = (mode, dailyCapUsd = 2) => writeJson(settingsFile(), { mode, dailyCapUsd });
const taskKey = (slug) => keyOf({ kind: 'task', repoId: env.repoId, slug });
const view = (slug, ...steps) => ({
  slug,
  steps: steps.map(([id, name, status]) => ({ id, name, status })),
  abandoned: null,
});
const until = async (cond, ms = 10_000) => {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 25));
  }
};

// A stand-in for createLiveReview: records the questions; `busy` says whether the review is answering.
function stub() {
  const s = {
    calls: [],
    isBusy: false,
    hooks: { onRunEnd: null, onReset: null, onSeen: null },
    busy: () => s.isBusy,
    askAuto: async (target, text) => {
      s.calls.push({ target, text });
      return 'started';
    },
  };
  return s;
}

before(() => {
  env = useUsageEnv();
  fake = useFakeClaude();
  process.env.CLAUDE_CONFIG_DIR = env.config;
  env.task('fresh', { title: 'Just started' });
  env.task('gone', { title: 'Finished task', complete: true });
  env.task('dropped', { title: 'Abandoned task', abandoned: true });
});
after(() => {
  fake.cleanup();
  env.cleanup();
});
beforeEach(() => {
  events = [];
  rmSync(path.join(env.home, 'live-review'), { recursive: true, force: true });
});

describe('settings', () => {
  test('a missing file reads as on demand with a $2 cap', () => {
    const auto = createAutoReview({ liveReview: stub(), hub });
    assert.deepEqual(auto.settings.get(), { mode: 'on-demand', dailyCapUsd: 2, spentTodayUsd: 0, paused: false, unseenProblems: 0 });
  });

  test('an invalid file reads as the defaults', () => {
    writeJson(settingsFile(), { mode: 'auto', dailyCapUsd: 1000 });
    const auto = createAutoReview({ liveReview: stub(), hub });
    assert.equal(auto.settings.get().mode, 'on-demand');
  });

  test('PUT validates the mode and the cap (a finite number from 0.1 to 100) and sends live-review-auto', () => {
    const auto = createAutoReview({ liveReview: stub(), hub });
    for (const bad of [{ mode: 'sometimes' }, { dailyCapUsd: 0.05 }, { dailyCapUsd: 101 }, { dailyCapUsd: '5' }, { dailyCapUsd: Infinity }, { dailyCapUsd: NaN }])
      assert.throws(() => auto.settings.put(bad), (e) => e.status === 400 && e.code === 'bad-request', JSON.stringify(bad));
    assert.equal(existsSync(settingsFile()), false, 'nothing was written');
    const out = auto.settings.put({ mode: 'auto', dailyCapUsd: 5 });
    assert.equal(out.mode, 'auto');
    assert.equal(out.dailyCapUsd, 5);
    assert.deepEqual(JSON.parse(readFileSync(settingsFile(), 'utf8')), { mode: 'auto', dailyCapUsd: 5 });
    assert.deepEqual(events.at(-1), { type: 'live-review-auto', data: out });
    assert.equal(auto.settings.put({ mode: 'on-demand' }).dailyCapUsd, 5, 'a patch keeps the other field');
  });
});

describe('checkpoints', () => {
  test('the first tasks event is the baseline; a step turning done then starts one run with the expected question', async () => {
    setMode('auto');
    const review = stub();
    const auto = createAutoReview({ liveReview: review, hub });
    auto.onTasks(env.repoId, env.root, [view('fresh', ['implement', 'Implement', 'current'])]);
    assert.equal(review.calls.length, 0, 'baseline');
    auto.onTasks(env.repoId, env.root, [view('fresh', ['implement', 'Implement', 'done'])]);
    await until(() => review.calls.length === 1);
    assert.deepEqual(review.calls[0].target, { kind: 'task', repoId: env.repoId, slug: 'fresh' });
    const lines = review.calls[0].text.split('\n');
    assert.equal(lines[0], '[Auto review]');
    assert.equal(lines[1], '- The Implement step just ended.');
    assert.match(lines.at(-2), /^Check what happened since the last review/);
    assert.match(lines.at(-1), /Verdict: OK.*Verdict: Problem:/);
    auto.onTasks(env.repoId, env.root, [view('fresh', ['implement', 'Implement', 'done'])]);
    assert.equal(review.calls.length, 1, 'a step that stays done is not a new checkpoint');
  });

  test('a main project and its worktree reporting the same tasks share one state: one transition, one run', async () => {
    setMode('auto');
    const review = stub();
    const auto = createAutoReview({ liveReview: review, hub });
    const wtRoot = path.join(env.home, 'some-worktree');
    auto.onTasks(env.repoId, env.root, [view('fresh', ['implement', 'Implement', 'current'])]);
    auto.onTasks(env.repoId, wtRoot, [view('fresh', ['implement', 'Implement', 'current'])]);
    auto.onTasks(env.repoId, env.root, [view('fresh', ['implement', 'Implement', 'done'])]);
    auto.onTasks(env.repoId, wtRoot, [view('fresh', ['implement', 'Implement', 'done'])]);
    await until(() => review.calls.length === 1);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(review.calls.length, 1);
    assert.equal(review.calls[0].text.split('\n').filter((l) => l.startsWith('- ')).length, 1);
  });

  test('a step reopened and done again is a new checkpoint', async () => {
    setMode('auto');
    const review = stub();
    const auto = createAutoReview({ liveReview: review, hub });
    auto.onTasks(env.repoId, env.root, [view('fresh', ['test', 'Test', 'done'])]);
    auto.onTasks(env.repoId, env.root, [view('fresh', ['test', 'Test', 'current'])]);
    auto.onTasks(env.repoId, env.root, [view('fresh', ['test', 'Test', 'done'])]);
    await until(() => review.calls.length === 1);
  });

  test('a task that left the list: finished gives a "finished" line, abandoned an "abandoned" one', async () => {
    setMode('auto');
    const review = stub();
    const auto = createAutoReview({ liveReview: review, hub });
    auto.onTasks(env.repoId, env.root, [view('gone', ['plan', 'Plan', 'current']), view('dropped', ['plan', 'Plan', 'current'])]);
    auto.onTasks(env.repoId, env.root, []);
    await until(() => review.calls.length === 2);
    const by = Object.fromEntries(review.calls.map((c) => [c.target.slug, c.text]));
    assert.match(by.gone, /^- The task just finished\.$/m);
    assert.match(by.dropped, /^- The task was abandoned\.$/m);
  });

  test('a task that is gone and unreadable gives nothing', () => {
    setMode('auto');
    const review = stub();
    const auto = createAutoReview({ liveReview: review, hub });
    auto.onTasks(env.repoId, env.root, [view('vanished', ['plan', 'Plan', 'current'])]);
    auto.onTasks(env.repoId, env.root, []);
    assert.equal(review.calls.length, 0);
  });

  test('on demand mode does nothing', () => {
    const review = stub();
    const auto = createAutoReview({ liveReview: review, hub });
    auto.onTasks(env.repoId, env.root, [view('fresh', ['plan', 'Plan', 'current'])]);
    auto.onTasks(env.repoId, env.root, [view('fresh', ['plan', 'Plan', 'done'])]);
    auto.onChatError(env.repoId, env.root, { id: 'aaaaaaaa-0000-4000-8000-000000000001' });
    assert.equal(review.calls.length, 0);
  });

  test("checkpoints that arrive while the review is busy are merged into one run when it ends", async () => {
    setMode('auto');
    const review = stub();
    review.isBusy = true;
    const auto = createAutoReview({ liveReview: review, hub });
    auto.onTasks(env.repoId, env.root, [view('fresh', ['plan', 'Plan', 'current'], ['implement', 'Implement', 'current'])]);
    auto.onTasks(env.repoId, env.root, [view('fresh', ['plan', 'Plan', 'done'], ['implement', 'Implement', 'current'])]);
    auto.onTasks(env.repoId, env.root, [view('fresh', ['plan', 'Plan', 'done'], ['implement', 'Implement', 'done'])]);
    assert.equal(review.calls.length, 0);
    review.isBusy = false;
    auto.onRunEnd(taskKey('fresh'), { auto: false });
    await until(() => review.calls.length === 1);
    assert.match(review.calls[0].text, /- The Plan step just ended\.\n- The Implement step just ended\./);
  });

  test('switching to on demand clears the queue', () => {
    setMode('auto');
    const review = stub();
    review.isBusy = true;
    const auto = createAutoReview({ liveReview: review, hub });
    auto.onTasks(env.repoId, env.root, [view('fresh', ['plan', 'Plan', 'current'])]);
    auto.onTasks(env.repoId, env.root, [view('fresh', ['plan', 'Plan', 'done'])]);
    auto.settings.put({ mode: 'on-demand' });
    auto.settings.put({ mode: 'auto' });
    review.isBusy = false;
    auto.onRunEnd(taskKey('fresh'), { auto: false });
    assert.equal(review.calls.length, 0);
  });

  test("a chat error goes to the review of the chat's latest task, else to its own; both hooks within 5 s are one checkpoint", async () => {
    setMode('auto');
    const review = stub();
    const auto = createAutoReview({ liveReview: review, hub });
    const base = { created: '2026-12-01T09:00:00.000Z', last_active: '2026-12-01T10:00:00.000Z', status: 'ended' };
    const withTask = 'cccccccc-0000-4000-8000-000000000001';
    const solo = 'cccccccc-0000-4000-8000-000000000002';
    const dir = path.join(tasksDir(env.root), 'fresh');
    addChat(env.root, { ...base, id: withTask, title: 'Works on fresh', task_dir: dir, task_dirs: [dir] });
    addChat(env.root, { ...base, id: solo, title: 'No task', task_dir: null, task_dirs: [] });
    auto.onChatError(env.repoId, env.root, { id: withTask });
    auto.onChatError(env.repoId, env.root, { id: withTask });
    auto.onChatError(env.repoId, env.root, { id: solo });
    await until(() => review.calls.length === 2);
    assert.deepEqual(review.calls[0].target, { kind: 'task', repoId: env.repoId, slug: 'fresh' });
    assert.match(review.calls[0].text, /- A chat turn ended with an error \(chat cccccccc\)\./);
    assert.deepEqual(review.calls[1].target, { kind: 'chat', repoId: env.repoId, chatId: solo });
  });
});

describe('the daily cap and the spend date', () => {
  test('at the cap, checkpoints are dropped and paused shows; raising the cap un-pauses', () => {
    setMode('auto', 1);
    writeJson(spendFile(), { date: localDate(), usd: 1.5 });
    const review = stub();
    const auto = createAutoReview({ liveReview: review, hub });
    assert.equal(auto.settings.get().paused, true);
    auto.onTasks(env.repoId, env.root, [view('fresh', ['plan', 'Plan', 'current'])]);
    auto.onTasks(env.repoId, env.root, [view('fresh', ['plan', 'Plan', 'done'])]);
    assert.equal(review.calls.length, 0);
    assert.equal(events.at(-1).type, 'live-review-auto');
    assert.equal(events.at(-1).data.paused, true);
    assert.equal(auto.settings.put({ dailyCapUsd: 5 }).paused, false);
  });

  test("spend counts only for today's date: another date reads as 0", () => {
    writeJson(spendFile(), { date: '2020-01-01', usd: 99 });
    const auto = createAutoReview({ liveReview: stub(), hub });
    assert.equal(auto.settings.get().spentTodayUsd, 0);
    writeJson(spendFile(), { date: localDate(), usd: 0.4 });
    assert.equal(auto.settings.get().spentTodayUsd, 0.4);
  });

  test('an Auto run adds its cost delta to today; an on demand run does not', () => {
    setMode('auto');
    const review = stub();
    const auto = createAutoReview({ liveReview: review, hub });
    auto.onRunEnd(taskKey('fresh'), { auto: false, costDelta: 3 });
    assert.equal(auto.settings.get().spentTodayUsd, 0);
    auto.onRunEnd(taskKey('fresh'), { auto: true, costDelta: 0.25, stopped: true });
    assert.equal(auto.settings.get().spentTodayUsd, 0.25);
    assert.equal(readRecord(taskKey('fresh')), null, 'a stopped run records no verdict (and there is no record here)');
  });
});

describe('parseVerdict', () => {
  test('Verdict: OK (any case, bold markers, leading blank lines) is ok', () => {
    for (const t of ['Verdict: OK\n- fine', '\n\n  verdict: ok', '**Verdict: OK**', 'Verdict: OK.']) assert.deepEqual(parseVerdict(t), { verdict: 'ok', summary: null }, t);
  });

  test('Verdict: Problem: <text> is a problem with the text, cut to 200 characters', () => {
    assert.deepEqual(parseVerdict('Verdict: Problem: two tool calls failed\n- a'), { verdict: 'problem', summary: 'two tool calls failed' });
    assert.equal(parseVerdict(`Verdict: Problem: ${'x'.repeat(300)}`).summary.length, 200);
  });

  test('anything else, or no text, is a problem with "No clear verdict"', () => {
    for (const t of ['It went fine.', '', null, undefined, 'Verdict: Problem:', 'Looks good\nVerdict: OK'])
      assert.deepEqual(parseVerdict(t), { verdict: 'problem', summary: NO_VERDICT }, String(t));
  });
});

describe('the verdict in the record (real review, fake claude)', () => {
  let review;
  let auto;
  const runAuto = async (reply, key = taskKey('fresh')) => {
    fake.script('review-reply', { FAKE_CLAUDE_REPLY: reply });
    auto.onTasks(env.repoId, env.root, [view('fresh', ['plan', 'Plan', 'current'])]);
    auto.onTasks(env.repoId, env.root, [view('fresh', ['plan', 'Plan', 'done'])]);
    await until(() => readRecord(key)?.auto);
    return readRecord(key);
  };
  beforeEach(() => {
    setMode('auto');
    review = createLiveReview({ hub }, {});
    auto = createAutoReview({ liveReview: review, hub });
  });

  test('Verdict: OK is stored as ok, seen; the question is stored in the review with the Auto header', async () => {
    const rec = await runAuto('Verdict: OK\n- nothing wrong');
    assert.equal(rec.auto.verdict, 'ok');
    assert.equal(rec.auto.summary, null);
    assert.equal(rec.auto.unseen, false);
    assert.equal(rec.model, 'haiku');
    const data = await review.overview({ kind: 'task', repoId: env.repoId, slug: 'fresh' });
    assert.match(JSON.stringify(data.review.entries), /\[Auto review\]/);
  });

  test('a problem is stored unseen, counts in unseenProblems, and opening the review clears it', async () => {
    const rec = await runAuto('Verdict: Problem: the tests never ran\n- bullet');
    assert.equal(rec.auto.verdict, 'problem');
    assert.equal(rec.auto.summary, 'the tests never ran');
    assert.equal(rec.auto.unseen, true);
    assert.equal(auto.settings.get().unseenProblems, 1);
    const list = await review.list();
    assert.equal(list.items.find((i) => i.slug === 'fresh').auto.verdict, 'problem');
    events.length = 0;
    await review.overview({ kind: 'task', repoId: env.repoId, slug: 'fresh' });
    assert.equal(readRecord(taskKey('fresh')).auto.unseen, false);
    assert.equal(readRecord(taskKey('fresh')).auto.verdict, 'problem', 'the verdict stays');
    assert.equal(events.at(-1).type, 'live-review-auto');
    assert.equal(events.at(-1).data.unseenProblems, 0);
    assert.equal(auto.settings.get().unseenProblems, 0);
  });

  test('a reply with no verdict line is a problem: No clear verdict', async () => {
    const rec = await runAuto('All good, I think.');
    assert.deepEqual([rec.auto.verdict, rec.auto.summary], ['problem', NO_VERDICT]);
  });

  test('Start over removes the record, including auto', async () => {
    await runAuto('Verdict: OK');
    review.reset({ kind: 'task', repoId: env.repoId, slug: 'fresh' });
    assert.equal(readRecord(taskKey('fresh')), null);
  });

  test('a run that times out is a problem: The review timed out', async () => {
    review = createLiveReview({ hub }, { timeoutMs: 400 });
    auto = createAutoReview({ liveReview: review, hub });
    fake.script('open-tool-hang');
    auto.onTasks(env.repoId, env.root, [view('fresh', ['plan', 'Plan', 'current'])]);
    auto.onTasks(env.repoId, env.root, [view('fresh', ['plan', 'Plan', 'done'])]);
    await until(() => readRecord(taskKey('fresh'))?.auto, 15_000);
    assert.equal(readRecord(taskKey('fresh')).auto.summary, TIMED_OUT);
  });
});
