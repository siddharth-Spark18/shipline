// 4.1.0 polish A: renaming and deleting a chat. PATCH /api/chats/:id (1-120 characters, the `chats` event, a chat without a
// folder through its own context) and DELETE /api/chats/:id (the running chat is stopped, its sessions.json entry and Claude's
// session file with its <id>/ folder go, nothing of another chat does; a worktree chat's clean worktree goes too and a dirty
// one stays; a paired phone gets 403 laptop-only). Runs the server in-process against test/fixtures/fake-claude.mjs.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { IS_WIN, makeRepo, removeDir } from '../helpers.mjs';
import { api, openEvents, rawRequest, startUi } from './helpers.mjs';
import { isEnd, isEventType, postChat, readLockFile, readSessions, startChat, stopChat, useFakeClaude, waitUntil } from './chat-helpers.mjs';
import { encodePath } from '../../src/store.mjs';
import { updateChat } from '../../src/ui/sessions.mjs';

const PHONE_HOST = 'phone-test.tail1234.ts.net';
const PHONE_USER = 'me@example.com';

let fake;
let dir;
let ui;
let ev;
const saved = {};

before(async () => {
  fake = useFakeClaude();
  // A fake `tailscale` for the phone (paired device) check.
  const bin = path.join(fake.scratch, 'bin');
  mkdirSync(bin);
  const status = JSON.stringify({ BackendState: 'Running', Self: { DNSName: `${PHONE_HOST}.`, UserID: 1 }, User: { 1: { LoginName: PHONE_USER } }, CertDomains: [PHONE_HOST] });
  writeFileSync(path.join(bin, 'tailscale'), `#!/bin/sh\nif [ "$1" = status ]; then echo '${status}'; exit 0; fi\nif [ "$1 $2" = "serve status" ]; then echo '{}'; exit 0; fi\nexit 0\n`);
  chmodSync(path.join(bin, 'tailscale'), 0o755);
  saved.PATH = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;
  dir = makeRepo({ commitInit: true });
  ui = await startUi(dir);
  ev = await openEvents(ui);
});

after(async () => {
  process.env.PATH = saved.PATH;
  if (ev) ev.close();
  if (ui) await ui.close();
  removeDir(`${dir}.worktrees`);
  removeDir(dir);
  if (fake) fake.cleanup();
});

const sessionOf = (id) => readSessions(dir).find((c) => c.id === id);
const claudeDir = (root) => path.join(fake.claudeConfig, 'projects', encodePath(root));
// Claude's session file for a chat, and a sub-agent file in its <id>/ folder.
function writeSession(root, id) {
  const d = claudeDir(root);
  mkdirSync(path.join(d, id, 'subagents'), { recursive: true });
  writeFileSync(path.join(d, `${id}.jsonl`), JSON.stringify({ type: 'user', uuid: 'u1', message: { role: 'user', content: 'hi' } }) + '\n');
  writeFileSync(path.join(d, id, 'subagents', 'agent-1.jsonl'), '{}\n');
}
const hasSession = (root, id) => existsSync(path.join(claudeDir(root), `${id}.jsonl`));
const hasSessionFolder = (root, id) => existsSync(path.join(claudeDir(root), id));

describe('rename', () => {
  let id;
  before(async () => {
    fake.script('normal-turn');
    id = await startChat(ui, ev, 'Rename me');
    await ev.waitFor(isEventType(id, 'result'), 10_000);
  });
  after(async () => {
    await stopChat(ui, ev, id);
  });

  test('PATCH changes the title in sessions.json and sends the chats event; the title is trimmed', async () => {
    const since = ev.mark();
    const r = await api(ui, 'PATCH', `/api/chats/${id}`, { body: { title: '  A better name  ' } });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json, { ok: true, title: 'A better name' });
    assert.equal(sessionOf(id).title, 'A better name');
    await ev.waitFor((e) => e.type === 'chats', 10_000, since);
    assert.equal((await api(ui, 'GET', `/api/chats/${id}`)).json.chat.title, 'A better name');
  });

  test('an empty, blank, long or non-string title is 400 bad-title and changes nothing', async () => {
    for (const title of ['', '   ', 'x'.repeat(121), 42, null, undefined]) {
      const r = await api(ui, 'PATCH', `/api/chats/${id}`, { body: { title } });
      assert.equal(r.status, 400, `${JSON.stringify(title)}: ${r.text}`);
      assert.equal(r.json.error.code, 'bad-title');
    }
    const r = await api(ui, 'PATCH', `/api/chats/${id}`, { body: 'nope' });
    assert.equal(r.status, 400);
    assert.equal(sessionOf(id).title, 'A better name');
    assert.equal((await api(ui, 'PATCH', `/api/chats/${id}`, { body: { title: 'y'.repeat(120) } })).status, 200);
  });

  test('an unknown chat is 404', async () => {
    const r = await api(ui, 'PATCH', `/api/chats/${crypto.randomUUID()}`, { body: { title: 'x' } });
    assert.equal(r.status, 404);
  });
});

describe('delete', () => {
  test('a running chat is stopped; its entry, session file and <id>/ folder go; another chat\'s files stay', async () => {
    fake.script('hang');
    const id = await startChat(ui, ev, 'Delete me');
    writeSession(dir, id);
    const other = crypto.randomUUID();
    writeSession(dir, other);
    assert.ok(readLockFile(dir), 'the chat holds the lock');
    const r = await api(ui, 'DELETE', `/api/chats/${id}`);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.ok, true);
    assert.equal(sessionOf(id), undefined);
    assert.equal(hasSession(dir, id), false);
    assert.equal(hasSessionFolder(dir, id), false);
    assert.equal(hasSession(dir, other), true);
    assert.equal(hasSessionFolder(dir, other), true);
    await waitUntil(() => !readLockFile(dir), 10_000);
    assert.equal((await api(ui, 'GET', `/api/chats/${id}`)).status, 404);
    // The list the sidebar reads no longer has it.
    const all = await fetch(`${ui.base}/api/chats`, { headers: { cookie: ui.cookie } }).then((x) => x.json());
    assert.equal(all.some((c) => c.id === id), false);
  });

  test('a session imported by a later version leaves the list, but Claude Code keeps its session file and folder', async () => {
    fake.script('normal-turn');
    const id = await startChat(ui, ev, 'Imported');
    await ev.waitFor(isEventType(id, 'result'), 10_000);
    writeSession(dir, id);
    updateChat(dir, id, { imported: { source: 'cli', startedAt: '2026-12-20T10:00:00.000Z', at: '2026-12-24T10:00:00.000Z' } });
    assert.equal((await api(ui, 'DELETE', `/api/chats/${id}`)).status, 200);
    assert.equal(sessionOf(id), undefined);
    assert.equal(hasSession(dir, id), true);
    assert.equal(hasSessionFolder(dir, id), true);
  });

  test('an unknown chat is 404, and a chat can only be deleted through the project that owns it', async () => {
    assert.equal((await api(ui, 'DELETE', `/api/chats/${crypto.randomUUID()}`)).status, 404);
    assert.equal((await api(ui, 'DELETE', '/api/chats/not-a-uuid')).status, 404);
  });

  test('deleting a chat takes its usage-limit state with it', async () => {
    fake.script('usage-limit');
    const id = await startChat(ui, ev, 'Limit then delete');
    await ev.waitFor((e) => e.type === 'banner' && e.data.id === `usage-limit:${id}` && !e.data.removed, 10_000);
    assert.notEqual((await api(ui, 'GET', '/api/app-info')).json.usageLimitUntil, null);
    const since = ev.mark();
    assert.equal((await api(ui, 'DELETE', `/api/chats/${id}`)).status, 200);
    const gone = await ev.waitFor((e) => e.type === 'banner' && e.data.id === `usage-limit:${id}` && e.data.removed, 10_000, since);
    assert.equal(gone.data.kind, 'usage-limit', 'the removal names its kind');
    assert.equal((await api(ui, 'GET', '/api/app-info')).json.usageLimitUntil, null);
  });
});

describe('delete: a chat in a worktree', () => {
  let first;
  let second;
  let wt;

  after(async () => {
    await stopChat(ui, ev, first);
  });

  before(async () => {
    fake.script('hang');
    const a = await postChat(ui, 'First chat');
    first = a.json.id;
    await ev.waitFor(isEventType(first, 'system', 'init'), 10_000);
    const b = await postChat(ui, 'Second chat, in a worktree');
    assert.equal(b.status, 200, b.text);
    second = b.json;
    assert.notEqual(second.repoId, ui.repoId);
    await ev.waitFor((e) => isEventType(second.id, 'system', 'init')(e) && e.data.repoId === second.repoId, 10_000);
    process.env.SHIPLINE_HOME = ui.home;
    wt = (await fetch(`${ui.base}/api/projects`, { headers: { cookie: ui.cookie } }).then((x) => x.json())).find((p) => p.id === second.repoId);
  });

  test('a dirty worktree is kept and the answer says so; the chat and its session file still go', async () => {
    writeFileSync(path.join(wt.root, 'unsaved.txt'), 'work in progress\n');
    writeSession(wt.root, second.id);
    const since = ev.mark();
    const r = await api(ui, 'DELETE', `/api/repos/${second.repoId}/chats/${second.id}`);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.worktree, 'kept');
    assert.ok(r.json.reason);
    assert.equal(sessionOf(second.id), undefined, 'out of the shared session list');
    assert.equal(hasSession(wt.root, second.id), false);
    assert.equal(hasSessionFolder(wt.root, second.id), false);
    assert.ok(existsSync(path.join(wt.root, 'unsaved.txt')), 'the worktree and its files stay');
    await ev.waitFor(isEnd(second.id), 10_000, since).catch(() => null);
    // The first chat (main checkout) is untouched.
    assert.ok(sessionOf(first));
    assert.equal(readLockFile(dir).session_id, first);
  });

  test('a clean worktree is removed with its chat', async () => {
    const c = await postChat(ui, 'Third chat, another worktree');
    assert.equal(c.status, 200, c.text);
    await ev.waitFor((e) => isEventType(c.json.id, 'system', 'init')(e) && e.data.repoId === c.json.repoId, 10_000);
    process.env.SHIPLINE_HOME = ui.home;
    const clean = (await fetch(`${ui.base}/api/projects`, { headers: { cookie: ui.cookie } }).then((x) => x.json())).find((p) => p.id === c.json.repoId);
    assert.ok(existsSync(clean.root));
    const r = await api(ui, 'DELETE', `/api/repos/${c.json.repoId}/chats/${c.json.id}`);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.worktree, 'removed');
    assert.equal(existsSync(clean.root), false);
    assert.equal(sessionOf(c.json.id), undefined);
  });
});

describe('a paired phone', { skip: IS_WIN ? 'the desktop tools are POSIX-only' : false }, () => {
  test('may rename but not delete (403 laptop-only)', async () => {
    fake.script('normal-turn');
    const id = await startChat(ui, ev, 'Phone test');
    await ev.waitFor(isEventType(id, 'result'), 10_000);
    const on = await api(ui, 'POST', '/api/remote', { body: { enabled: true } });
    assert.equal(on.status, 200, on.text);
    const pair = await api(ui, 'POST', '/api/remote/pair');
    assert.equal(pair.status, 200, pair.text);
    const code = new URL(pair.json.url).searchParams.get('c');
    const headers = { host: PHONE_HOST, 'tailscale-user-login': PHONE_USER, 'content-type': 'application/json' };
    const claim = await rawRequest(ui.port, { method: 'POST', path: '/api/remote/claim', headers: { ...headers, origin: `https://${PHONE_HOST}` }, body: JSON.stringify({ code, name: 'Phone' }) });
    assert.equal(claim.status, 200, claim.text);
    const cookie = [].concat(claim.headers['set-cookie'])[0].split(';')[0];
    const phone = (method, p, body) => rawRequest(ui.port, { method, path: p, headers: { ...headers, cookie, origin: `https://${PHONE_HOST}` }, body: body === undefined ? undefined : JSON.stringify(body) });
    const renamed = await phone('PATCH', `/api/repos/${ui.repoId}/chats/${id}`, { title: 'From the phone' });
    assert.equal(renamed.status, 200, renamed.text);
    assert.equal(sessionOf(id).title, 'From the phone');
    const del = await phone('DELETE', `/api/repos/${ui.repoId}/chats/${id}`);
    assert.equal(del.status, 403, del.text);
    assert.equal(del.json.error.code, 'laptop-only');
    assert.ok(sessionOf(id), 'nothing was deleted');
  });
});
