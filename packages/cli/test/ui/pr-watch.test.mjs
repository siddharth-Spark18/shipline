// The UI's PR watcher (PR follow-up, 3.1.0): src/ui/pr-watch.mjs with a fake `gh` (test/fixtures/fake-gh.mjs through
// SHIPLINE_GH_BIN) and real tasks made by the vendored stage.mjs. Polling picks only open tasks at `followup` that have a PR;
// counts follow followup.seen and nothing is ever marked seen by the watcher; SSE `pr` events; a merged PR finishes the task,
// a closed one waits for Finish task or Keep open; a missing or signed-out gh is a quiet status; failures back off. Also the
// chat routes for the PR. Node 20+.
import { test, before, after, beforeEach, afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import * as lib from '../../templates/shipline/bin/lib.mjs';
import { addChat } from '../../src/ui/sessions.mjs';
import { PR_BACKOFF_MS, createPrWatch } from '../../src/ui/pr-watch.mjs';
import { fakeGhBin, homeFor, makeRepo, removeDir, stage, storeOf, tmpDir } from '../helpers.mjs';
import { api, openEvents, sleep, startUi } from './helpers.mjs';

const GH_ENV = ['SHIPLINE_GH_BIN', 'FAKE_GH_MODE', 'FAKE_GH_PR', 'FAKE_GH_PR_ERR', 'FAKE_GH_NO_PR', 'FAKE_GH_THREADS', 'FAKE_GH_LOG', 'FAKE_GH_DIR', 'FAKE_GH_COUNT'];
const PAUSED_SIGNED_OUT = 'PR checks paused: gh not signed in';

let dir;
let tools;
let count;
let n = 0;
let made = []; // slugs of the tasks a test made, abandoned afterwards so the next test starts clean

before(() => {
  dir = makeRepo({ commitInit: true });
  tools = tmpDir('shipline-gh-');
  count = path.join(tools, 'count.jsonl');
  process.env.SHIPLINE_HOME = homeFor(dir); // the in-process store code reads it
});
after(() => {
  for (const k of GH_ENV) delete process.env[k];
  delete process.env.SHIPLINE_PR_WATCH_MS;
  removeDir(dir);
  removeDir(tools);
});
beforeEach(() => {
  for (const k of GH_ENV) delete process.env[k];
  process.env.SHIPLINE_GH_BIN = fakeGhBin();
  process.env.FAKE_GH_COUNT = count;
  writeFileSync(count, '');
  made = [];
});
afterEach(() => {
  for (const slug of made) stage(dir, ['abandon', '--task', slug]);
});

const calls = () => readFileSync(count, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const prViews = () => calls().filter((a) => a[0] === 'pr' && a[1] === 'view');
const manifestOf = (slug) => JSON.parse(readFileSync(path.join(storeOf(dir), 'tasks', slug, 'manifest.json'), 'utf8'));

// A task started in a session (= chat id) and moved to the followup step, with a chat record that lists it.
// opts.step: another step to end on (default followup). opts.chat: false makes a task no chat has worked on (a terminal one).
function makeTask(label, { step = 'followup', chat = true, worktreeId } = {}) {
  const slug = `pw-${label}-${++n}`;
  const chatId = randomUUID();
  assert.equal(stage(dir, ['start', '--title', slug], chatId).code, 0);
  made.push(slug);
  if (step === 'followup') {
    for (const id of ['explore', 'plan', 'build', 'test', 'verify', 'review', 'pr']) assert.equal(stage(dir, ['step', id, '--skip', 'test'], chatId).code, 0);
    assert.equal(stage(dir, ['step', 'followup'], chatId).code, 0);
  }
  const taskDir = path.join(storeOf(dir), 'tasks', slug);
  if (chat) {
    const at = new Date().toISOString();
    addChat(dir, { id: chatId, title: slug, created: at, last_active: at, task_dir: taskDir, task_dirs: [taskDir], status: 'ended', ...(worktreeId ? { worktree_id: worktreeId } : {}) });
  }
  return { slug, chatId, taskDir, branch: `feat/${slug}` };
}

// The context the watcher is given: the repo, a hub that records what is sent, and `changed`.
function fakeApp({ worktreeOf = null, repoLib = lib } = {}) {
  const app = {
    id: 'repo-1',
    root: dir,
    worktreeOf,
    repo: { root: dir, lib: repoLib },
    sent: [],
    changes: 0,
    hub: { send: (type, data) => app.sent.push({ type, data }) },
    changed: () => app.changes++,
  };
  return app;
}
const prEvents = (app) => app.sent.filter((e) => e.type === 'pr').map((e) => e.data);

describe('which tasks are polled', () => {
  test('only open tasks at followup that have a PR; the rest are skipped', async () => {
    const a = makeTask('a');
    const b = makeTask('b', { step: 'build' });
    const c = makeTask('c');
    process.env.FAKE_GH_NO_PR = c.branch;
    const app = fakeApp();
    const watch = createPrWatch(app, { intervalMs: 0 });
    await watch.poll();
    assert.deepEqual(prViews().map((v) => v[2]).sort(), [a.branch, c.branch].sort(), 'the task at build is not asked about');
    assert.equal(watch.view(a.taskDir).number, 12);
    assert.equal(watch.view(b.taskDir), null);
    assert.equal(watch.view(c.taskDir), null, 'no PR for its branch (yet): skipped, no notice');
    assert.deepEqual(prEvents(app).map((e) => e.chatId), [a.chatId]);
  });

  test('once the PR is recorded the task is looked up by its number', async () => {
    const a = makeTask('a');
    stage(dir, ['pr-feedback'], a.chatId);
    writeFileSync(count, '');
    await createPrWatch(fakeApp(), { intervalMs: 0 }).poll();
    assert.equal(prViews()[0][2], '12');
  });

  test('a task no chat worked on belongs to the main checkout; one of another worktree\'s chat is left to that worktree', async () => {
    const terminal = makeTask('term', { chat: false });
    const other = makeTask('other', { worktreeId: 'some-worktree' });
    const main = fakeApp();
    await createPrWatch(main, { intervalMs: 0 }).poll();
    assert.deepEqual(prViews().map((v) => v[2]), [terminal.branch]);
    writeFileSync(count, '');
    const wt = fakeApp({ worktreeOf: 'main-id' });
    await createPrWatch(wt, { intervalMs: 0 }).poll();
    assert.deepEqual(prViews(), [], 'a worktree context watches only its own chats');
    void other;
  });

  test('a task that moves away from followup is dropped, with a `gone` event; at followup again it is watched again', async () => {
    const a = makeTask('a');
    const app = fakeApp();
    const watch = createPrWatch(app, { intervalMs: 0 });
    await watch.poll();
    assert.ok(watch.view(a.taskDir));
    assert.equal(stage(dir, ['step', 'build'], a.chatId).code, 0);
    writeFileSync(count, '');
    await watch.poll();
    assert.deepEqual(prViews(), []);
    assert.equal(watch.view(a.taskDir), null);
    assert.equal(prEvents(app).at(-1).gone, true);
    assert.equal(stage(dir, ['step', 'followup'], a.chatId).code, 0);
    await watch.poll();
    assert.equal(watch.view(a.taskDir).number, 12);
  });
});

describe('new feedback', () => {
  test('counts the new items against followup.seen, tells the chat over SSE, and marks nothing seen', async () => {
    const a = makeTask('a');
    const before = readFileSync(path.join(a.taskDir, 'manifest.json'), 'utf8');
    const app = fakeApp();
    const watch = createPrWatch(app, { intervalMs: 0 });
    await watch.poll();
    const v = watch.view(a.taskDir);
    assert.equal(v.state, 'open');
    assert.deepEqual([v.number, v.url, v.base], [12, 'https://github.com/acme/app/pull/12', 'main']);
    assert.deepEqual([v.unresolved, v.failing, v.pending, v.conflicting], [2, 2, 1, false]);
    assert.deepEqual([v.newCount, v.newComments, v.newChecks, v.newConflict], [7, 5, 2, false]);
    assert.equal(v.summary, '5 new comments, 2 failing checks');
    assert.ok(Date.parse(v.lastChecked) > 0);
    assert.deepEqual([v.finished, v.kept, v.canFinish, v.paused], [false, false, true, null]);
    assert.equal(readFileSync(path.join(a.taskDir, 'manifest.json'), 'utf8'), before, 'read-only: the manifest is untouched');
    // Only reads: pr view, api graphql (and never run view).
    for (const c of calls()) assert.ok(['pr view', 'api graphql'].includes(`${c[0]} ${c[1]}`), c.join(' '));
    // The `pr` event, with the chat's id; the same state again sends nothing new.
    const events = prEvents(app);
    assert.equal(events.length, 1);
    assert.equal(events[0].chatId, a.chatId);
    assert.equal(events[0].newCount, 7);
    await watch.poll();
    assert.equal(prEvents(app).length, 1, 'unchanged state is not sent twice');
    // The sidebar's waiting dot.
    assert.deepEqual(watch.waiting(), [{ chatId: a.chatId, reason: 'pr' }]);
  });

  test('after `stage.mjs pr-feedback` marked it seen the counts drop to 0 without another gh call', async () => {
    const a = makeTask('a');
    const app = fakeApp();
    const watch = createPrWatch(app, { intervalMs: 0 });
    await watch.poll();
    assert.equal(stage(dir, ['pr-feedback'], a.chatId).code, 0);
    writeFileSync(count, '');
    watch.recompute();
    assert.equal(watch.view(a.taskDir).newCount, 0);
    assert.equal(watch.view(a.taskDir).unresolved, 2, 'still open, just not new');
    assert.equal(prEvents(app).at(-1).newCount, 0);
    assert.deepEqual(watch.waiting(), []);
    assert.deepEqual(calls(), []);
    assert.ok(app.changes > 0, 'the project list is asked to refresh (the waiting dot)');
  });

  test('a conflict and a new failing push count as new again', async () => {
    const a = makeTask('a');
    const watch = createPrWatch(fakeApp(), { intervalMs: 0 });
    process.env.FAKE_GH_PR = 'pr-conflict';
    process.env.FAKE_GH_THREADS = 'threads-empty';
    await watch.poll();
    let v = watch.view(a.taskDir);
    assert.deepEqual([v.conflicting, v.newConflict, v.newCount, v.summary], [true, true, 1, 'conflicts with main']);
    stage(dir, ['pr-feedback'], a.chatId);
    process.env.FAKE_GH_PR = 'pr-new-push';
    await watch.poll();
    v = watch.view(a.taskDir);
    assert.deepEqual([v.conflicting, v.failing, v.newChecks, v.newCount], [false, 1, 1, 1]);
  });
});

describe('merged and closed PRs', () => {
  test('a merged PR finishes the task with the repo\'s finishTask, releases the chat\'s session and stops watching it', async () => {
    const a = makeTask('a');
    process.env.FAKE_GH_PR = 'pr-merged';
    const app = fakeApp();
    const watch = createPrWatch(app, { intervalMs: 0 });
    await watch.poll();
    const m = manifestOf(a.slug);
    assert.equal(m.complete, true);
    assert.equal(m.steps.find((s) => s.id === 'followup').status, 'done');
    assert.deepEqual(m.followup.pr, { number: 12, url: 'https://github.com/acme/app/pull/12' });
    const state = JSON.parse(readFileSync(path.join(storeOf(dir), 'state', `${a.chatId}.json`), 'utf8'));
    assert.equal(state.task_dir, undefined);
    assert.equal(state.last_task, a.taskDir, 'like `stage.mjs finish`, the session keeps the task as last_task');
    const v = watch.view(a.taskDir);
    assert.deepEqual([v.state, v.finished, v.newCount], ['merged', true, 0]);
    assert.equal(prEvents(app).at(-1).finished, true);
    assert.deepEqual(watch.waiting(), []);
    // The task is not open any more: it is not asked about again, and its notice stays.
    writeFileSync(count, '');
    await watch.poll();
    assert.deepEqual(prViews(), []);
    assert.equal(watch.view(a.taskDir).finished, true);
  });

  test('repo templates too old to export finishTask: the merge is shown, the task is left for the chat', async () => {
    const a = makeTask('a');
    process.env.FAKE_GH_PR = 'pr-merged';
    const watch = createPrWatch(fakeApp({ repoLib: { ...lib, finishTask: undefined } }), { intervalMs: 0 });
    await watch.poll();
    const v = watch.view(a.taskDir);
    assert.deepEqual([v.state, v.finished, v.canFinish], ['merged', false, false]);
    assert.equal(manifestOf(a.slug).complete, false);
  });

  test('a PR closed without merging is a notice that waits for Finish task or Keep open', async () => {
    const a = makeTask('a');
    const b = makeTask('b');
    process.env.FAKE_GH_PR = 'pr-closed';
    const app = fakeApp();
    const watch = createPrWatch(app, { intervalMs: 0 });
    await watch.poll();
    assert.equal(watch.view(a.taskDir).state, 'closed');
    assert.equal(manifestOf(a.slug).complete, false, 'nothing is finished on its own');
    assert.deepEqual(watch.waiting().map((w) => w.reason), ['pr', 'pr']);
    // Keep open: the notice goes away, the task stays, and a later poll keeps it quiet.
    const kept = watch.close(a.taskDir, false);
    assert.equal(kept.kept, true);
    assert.deepEqual(watch.waiting().map((w) => w.chatId), [b.chatId]);
    await watch.poll();
    assert.equal(watch.view(a.taskDir).kept, true);
    assert.equal(manifestOf(a.slug).complete, false);
    // Finish task: the task is finished and records the PR.
    const done = watch.close(b.taskDir, true);
    assert.equal(done.finished, true);
    assert.equal(manifestOf(b.slug).complete, true);
    assert.deepEqual(manifestOf(b.slug).followup.pr, { number: 12, url: 'https://github.com/acme/app/pull/12' });
    assert.deepEqual(watch.waiting(), []);
  });

  test('close answers null for an open PR and for a task that is not watched', async () => {
    const a = makeTask('a');
    const watch = createPrWatch(fakeApp(), { intervalMs: 0 });
    await watch.poll();
    assert.equal(watch.close(a.taskDir, true), null);
    assert.equal(watch.close(path.join(storeOf(dir), 'tasks', 'nope'), false), null);
  });
});

describe('gh missing, signed out or failing', () => {
  test('signed out: a quiet "paused" status, no events, polling carries on and recovers', async () => {
    const a = makeTask('a');
    const app = fakeApp();
    const watch = createPrWatch(app, { intervalMs: 0 });
    process.env.FAKE_GH_MODE = 'signed-out';
    await watch.poll();
    assert.deepEqual(watch.view(a.taskDir), { paused: PAUSED_SIGNED_OUT });
    assert.deepEqual(app.sent, [], 'nothing is sent while gh is signed out');
    process.env.FAKE_GH_MODE = 'ok';
    await watch.poll();
    const v = watch.view(a.taskDir);
    assert.equal(v.paused, null);
    assert.equal(v.number, 12);
  });

  test('gh missing is paused too', async () => {
    const a = makeTask('a');
    process.env.SHIPLINE_GH_BIN = path.join(tools, 'no-such-gh');
    const watch = createPrWatch(fakeApp(), { intervalMs: 0 });
    await watch.poll();
    assert.deepEqual(watch.view(a.taskDir), { paused: 'PR checks paused: gh is not installed' });
  });

  test('3 failures in a row back off to 10 minutes; a transient error is never a notice', async () => {
    const a = makeTask('a');
    process.env.FAKE_GH_PR_ERR = 'HTTP 502: Bad Gateway';
    let t = 5_000_000;
    const app = fakeApp();
    const watch = createPrWatch(app, { intervalMs: 0, now: () => t });
    for (let i = 0; i < 3; i++) await watch.poll();
    assert.equal(prViews().length, 3);
    assert.equal(watch.view(a.taskDir), null);
    assert.deepEqual(prEvents(app), []);
    await watch.poll();
    assert.equal(prViews().length, 3, 'backed off: no gh call');
    t += PR_BACKOFF_MS - 1;
    await watch.poll();
    assert.equal(prViews().length, 3);
    t += 2;
    delete process.env.FAKE_GH_PR_ERR;
    await watch.poll();
    assert.equal(prViews().length, 4, 'after the back-off it asks again');
    assert.equal(watch.view(a.taskDir).number, 12);
  });

  test('a gh that hangs is cut off at the timeout and counts as a failure', async () => {
    makeTask('a');
    process.env.FAKE_GH_MODE = 'hang';
    const watch = createPrWatch(fakeApp(), { intervalMs: 0, timeoutMs: 300 });
    const t0 = Date.now();
    await watch.poll();
    assert.ok(Date.now() - t0 < 8000);
  });
});

describe('the timer', () => {
  test('polls on its interval and stops when the watcher is stopped', async () => {
    const a = makeTask('a');
    const app = fakeApp();
    const watch = createPrWatch(app, { intervalMs: 40, firstPollMs: 10 });
    watch.start();
    const deadline = Date.now() + 8000;
    while (prViews().length < 2 && Date.now() < deadline) await sleep(20);
    watch.stop();
    assert.ok(prViews().length >= 2);
    assert.equal(watch.view(a.taskDir).number, 12);
    await sleep(100);
    const settled = prViews().length;
    await sleep(150);
    assert.equal(prViews().length, settled, 'nothing runs after stop()');
    await watch.poll();
    assert.equal(prViews().length, settled, 'a stopped watcher does not poll');
  });
});

describe('the chat routes', () => {
  let ui;
  before(async () => {
    process.env.SHIPLINE_PR_WATCH_MS = '0'; // no timer: nothing polls behind the test's back
    ui = await startUi(dir);
  });
  after(async () => {
    if (ui) await ui.close();
    delete process.env.SHIPLINE_PR_WATCH_MS;
  });

  test('GET /api/chats/:id/pr is null for a chat with no watched task; unknown chats are 404; POST /pr/close wants a boolean', async () => {
    const a = makeTask('route');
    const none = await api(ui, 'GET', `/api/chats/${a.chatId}/pr`);
    assert.equal(none.status, 200);
    assert.equal(none.json, null);
    assert.equal((await api(ui, 'GET', `/api/chats/${randomUUID()}/pr`)).status, 404);
    assert.equal((await api(ui, 'POST', `/api/chats/${a.chatId}/pr/close`, { body: {} })).status, 400);
    const open = await api(ui, 'POST', `/api/chats/${a.chatId}/pr/close`, { body: { finish: false } });
    assert.equal(open.status, 409);
    assert.equal(open.json.error.code, 'pr-not-closed');
    assert.equal((await api(ui, 'GET', `/api/chats/${a.chatId}/pr`, { cookie: null })).status, 401);
  });

  test('Address them on an unknown chat is 404 (an ended chat is resumed with the message: see chat.test.mjs)', async () => {
    const r = await api(ui, 'POST', `/api/chats/${randomUUID()}/pr/address`);
    assert.equal(r.status, 404);
  });
});

describe('the watcher in a running server', () => {
  let ui;
  let ev;
  before(async () => {
    process.env.SHIPLINE_PR_WATCH_MS = '150';
    ui = await startUi(dir);
    ev = await openEvents(ui);
  });
  after(async () => {
    if (ev) ev.close();
    if (ui) await ui.close();
    delete process.env.SHIPLINE_PR_WATCH_MS;
  });

  test('new feedback reaches the chat (route, SSE `pr`, the waiting dot), pr-feedback clears it, a merge finishes the task', async () => {
    const since = ev.mark();
    const a = makeTask('e2e');
    const isPr = (pred = () => true) => (e) => e.type === 'pr' && e.data.chatId === a.chatId && pred(e.data);
    const first = await ev.waitFor(isPr((d) => d.newCount === 7), 20_000, since);
    assert.equal(first.data.repoId, ui.repoId);
    assert.equal(first.data.summary, '5 new comments, 2 failing checks');
    const r = await api(ui, 'GET', `/api/chats/${a.chatId}/pr`);
    assert.deepEqual([r.status, r.json.number, r.json.newCount], [200, 12, 7]);
    const flat = await (await fetch(`${ui.base}/api/chats`, { headers: { cookie: ui.cookie } })).json();
    assert.equal(flat.find((c) => c.id === a.chatId).waiting, 'pr');
    // Claude runs pr-feedback: what it printed is seen, and the counts follow without another poll.
    const m = ev.mark();
    assert.equal(stage(dir, ['pr-feedback'], a.chatId).code, 0);
    await ev.waitFor(isPr((d) => d.newCount === 0), 20_000, m);
    // The PR merges: the watcher finishes the task.
    process.env.FAKE_GH_PR = 'pr-merged';
    const done = await ev.waitFor(isPr((d) => d.finished === true), 20_000, m);
    assert.equal(done.data.state, 'merged');
    assert.equal(manifestOf(a.slug).complete, true);
  });
});

describe('GET /api/health: the gh version', () => {
  test('the installed version, and null when gh is missing', async () => {
    process.env.SHIPLINE_PR_WATCH_MS = '0';
    try {
      let ui = await startUi(dir);
      try {
        assert.equal((await api(ui, 'GET', '/api/health')).json.machine.gh, '2.50.0');
      } finally {
        await ui.close();
      }
      process.env.SHIPLINE_GH_BIN = path.join(tools, 'no-such-gh');
      ui = await startUi(dir); // the answer is cached for a minute per server
      try {
        assert.equal((await api(ui, 'GET', '/api/health')).json.machine.gh, null);
      } finally {
        await ui.close();
      }
    } finally {
      delete process.env.SHIPLINE_PR_WATCH_MS;
    }
  });
});
