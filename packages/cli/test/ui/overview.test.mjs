// GET /api/overview, what All projects draws: the task a waiting chat is on, a task's ticket, its latest chat (a worktree's chat
// counts, one of a removed worktree does not) and the custom steps. The server in-process, the fake claude. Node 20+.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { makeRepo, removeDir } from '../helpers.mjs';
import { addChat, listChats, updateChat } from '../../src/ui/sessions.mjs';
import { startChat, stopChat, tasksDirOf, useFakeClaude, waitUntil } from './chat-helpers.mjs';
import { api, openEvents, startUi } from './helpers.mjs';

const AT = '2026-12-01T09:00:00.000Z';
const id = (n) => `aaaaaaaa-0000-4000-8000-00000000000${n}`;

describe('GET /api/overview', () => {
  let dir;
  let fake;
  let ui;
  let ev;
  const overview = async () => {
    const r = await api(ui, 'GET', '/api/overview');
    assert.equal(r.status, 200, r.text);
    return r.json;
  };
  const taskOf = async (slug) => (await overview()).tasks.find((t) => t.slug === slug);

  function makeTask(slug, { key = null, complete = false, abandoned = false } = {}) {
    const d = path.join(tasksDirOf(dir), slug);
    mkdirSync(d, { recursive: true });
    const steps = [
      { id: 'understand', name: 'Understand', status: 'done' },
      { id: 'plan', name: 'Plan', status: complete ? 'done' : 'current' },
      { id: 'release-note', name: 'Release note', status: complete ? 'done' : 'pending', custom: true },
    ];
    writeFileSync(
      path.join(d, 'manifest.json'),
      JSON.stringify({
        version: 3,
        task: { slug, title: slug, key, type: 'feat', branch: `feat/${slug}`, created: AT, updated: AT, base_commit: null, docs: null },
        complete,
        steps,
        answers: {},
        ...(abandoned ? { abandoned: { at: AT, reason: '' } } : {}),
      }),
    );
    return d;
  }
  const chat = (n, o) =>
    addChat(dir, { id: id(n), title: `Chat ${n}`, created: AT, last_active: AT, task_dir: null, task_dirs: [], status: 'ended', ...o });

  before(async () => {
    fake = useFakeClaude();
    dir = makeRepo();
    ui = await startUi(dir);
    ev = await openEvents(ui);
  });
  after(async () => {
    if (ev) ev.close();
    if (ui) await ui.close();
    fake.cleanup();
    removeDir(dir);
  });

  test("a task has its ticket, its custom step and no chat until one is bound to it", async () => {
    makeTask('with-ticket', { key: 'SHOP-151' });
    makeTask('no-ticket');
    const t = await taskOf('with-ticket');
    assert.equal(t.ticket, 'SHOP-151');
    assert.equal(t.chatId, null);
    assert.deepEqual(t.steps.map((s) => [s.id, s.custom]), [
      ['understand', undefined],
      ['plan', undefined],
      ['release-note', true],
    ]);
    assert.equal((await taskOf('no-ticket')).ticket, null);
  });

  test('chatId is the most recently active chat of the task, and never one of a removed worktree', async () => {
    const d = makeTask('chats');
    chat(1, { task_dir: d, task_dirs: [d], last_active: '2026-12-01T10:00:00.000Z' });
    chat(2, { task_dir: d, task_dirs: [d], last_active: '2026-12-01T12:00:00.000Z' });
    chat(3, { task_dir: null, task_dirs: [d], last_active: '2026-12-01T13:00:00.000Z' });
    chat(4, { task_dir: d, task_dirs: [d], last_active: '2026-12-01T14:00:00.000Z', worktree_id: 'feedfacefeed' });
    assert.equal((await taskOf('chats')).chatId, id(2));
  });

  test('needsYou names the unfinished task a waiting chat is on, and nothing for no task or a closed one', async () => {
    fake.script('relay-bash');
    const c = await startChat(ui, ev);
    const chatId = typeof c === 'string' ? c : c.id;
    const row = async () => (await overview()).needsYou.find((x) => x.chatId === chatId);
    await waitUntil(row, 15_000);
    assert.ok(listChats(dir).some((x) => x.id === chatId));
    assert.equal((await row()).task, null);
    const bind = (d) => updateChat(dir, chatId, { task_dir: d, task_dirs: [d] });
    bind(makeTask('waiting'));
    assert.deepEqual((await row()).task, { repoId: ui.repoId, slug: 'waiting', stepName: 'Plan' });
    assert.equal((await taskOf('waiting')).chatId, chatId);
    for (const d of [makeTask('done', { complete: true }), makeTask('left', { abandoned: true }), path.join(tasksDirOf(dir), 'gone')]) {
      bind(d);
      assert.equal((await row()).task, null, d);
    }
    await stopChat(ui, ev, chatId);
  });
});
