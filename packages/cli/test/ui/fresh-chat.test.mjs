// 4.2.0 plan 8 (docs/plans/shipline-4-2-0-worklog-fixes.md), change 4: the offer to continue in a fresh chat (after a long break, and at
// the start of Verify) and the switch itself. The pure rules, then a real server with the fake claude. Node 20+.
import { test, describe, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { HOOK_NODE, makeRepo, removeDir, run, stage } from '../helpers.mjs';
import { api, openEvents, rawRequest, startUi } from './helpers.mjs';
import { isChat, isEnd, isEventType, readSessions, stopChat, tasksDirOf, uiDir, useFakeClaude, waitUntil } from './chat-helpers.mjs';
import { FRESH_BREAK_MS, FRESH_TOKENS, breakOfferDue, continuedTitle, freshMessage, mainChatTokens } from '../../src/ui/fresh-chat.mjs';
import { updateChat } from '../../src/ui/sessions.mjs';

const HOUR = 3_600_000;
const ago = (ms) => new Date(Date.now() - ms).toISOString();

describe('the rules', () => {
  test('the limits: 100k tokens and one hour', () => {
    assert.deepEqual([FRESH_TOKENS, FRESH_BREAK_MS], [100_000, HOUR]);
  });

  test('breakOfferDue: both limits, a dismissal, and each condition', () => {
    const now = 10 * HOUR;
    const ok = { tokens: 100_000, at: now - HOUR - 1, dismissedAt: NaN, now, taskUnfinished: true, idle: true, queued: false, card: false, background: false, otherActive: false };
    assert.equal(breakOfferDue(ok), true);
    for (const bad of [{ tokens: 99_999 }, { at: now - HOUR }, { at: NaN }, { dismissedAt: ok.at }, { dismissedAt: now }, { taskUnfinished: false }, { idle: false }, { queued: true }, { card: true }, { background: true }, { otherActive: true }])
      assert.equal(breakOfferDue({ ...ok, ...bad }), false, JSON.stringify(bad));
    assert.equal(breakOfferDue({ ...ok, dismissedAt: ok.at - 1 }), true, 'a turn after the dismissal, then another break');
  });

  test('the title keeps its suffix within the limit and never repeats it; the message names the note only when there is one', () => {
    assert.equal(continuedTitle('Add export'), 'Add export (continued)');
    assert.equal(continuedTitle('Add export (continued)'), 'Add export (continued)');
    const long = continuedTitle('A'.repeat(80));
    assert.equal(long.length, 60);
    assert.ok(long.endsWith(' (continued)'));
    assert.doesNotMatch(freshMessage('t', false), /handover/);
    assert.match(freshMessage('t', true), /^Resume the Shipline task t\..* Read handover\.md in the task folder first\.$/);
  });
});

describe('the server', () => {
  let fake, dir, ui, ev;
  let n = 0;
  const running = new Set();

  before(async () => {
    fake = useFakeClaude();
    dir = makeRepo({ commitInit: true });
    ui = await startUi(dir);
    ev = await openEvents(ui);
  });
  afterEach(async () => {
    for (const id of running) await stopChat(ui, ev, id);
    running.clear();
    fake.unrelease();
  });
  after(async () => {
    if (ev) ev.close();
    if (ui) await ui.close();
    if (dir) removeDir(dir);
    if (fake) fake.cleanup();
  });

  const entry = (id) => readSessions(dir).find((c) => c.id === id);
  const stdinFile = () => path.join(fake.scratch, `stdin-${n}.jsonl`);
  const messages = () => readFileSync(stdinFile(), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const textOf = (m) => m.message.content.map((b) => b.text || '').join('');
  const get = async (id) => (await api(ui, 'GET', `/api/chats/${id}/fresh`)).json;
  const go = (id) => api(ui, 'POST', `/api/chats/${id}/fresh`);

  // A chat with an unfinished task. `script`: normal-turn ends its turn; busy-turn keeps it running until fake.release().
  async function chat(script = 'normal-turn', { controls = { model: 'sonnet', permissionMode: 'manual' }, title } = {}) {
    n++;
    fake.script(script, { FAKE_CLAUDE_STDIN_OUT: stdinFile() });
    const since = ev.mark();
    const r = await api(ui, 'POST', '/api/chats', { body: { message: title || `Task ${n}`, controls } });
    assert.equal(r.status, 200, r.text);
    const id = r.json.id;
    running.add(id);
    await ev.waitFor(isEventType(id, 'system', 'init'), 10_000, since);
    const slug = `fresh-${n}`;
    assert.equal(stage(dir, ['start', '--title', slug], id).code, 0);
    const taskDir = path.join(tasksDirOf(dir), slug);
    if (script !== 'busy-turn') {
      await ev.waitFor(isEventType(id, 'result'), 10_000, since);
      await waitUntil(() => entry(id).context);
    }
    process.env.SHIPLINE_HOME = ui.home;
    updateChat(dir, id, { task_dir: taskDir, task_dirs: [taskDir] });
    const env = JSON.parse(readFileSync(path.join(uiDir(dir), `mcp-${id}.json`), 'utf8')).mcpServers.shipline_ui.env;
    return { id, slug, taskDir, secret: env.SHIPLINE_UI_RELAY_SECRET };
  }
  // The chat looks as if its last turn ended two hours ago at 150k tokens.
  const makeDue = (id, patch = {}) => {
    process.env.SHIPLINE_HOME = ui.home;
    updateChat(dir, id, { context: { tokens: 150_000, at: ago(2 * HOUR) }, ...patch });
  };
  // Claude's session file, with a main-chat reading of `tokens` and a later, bigger one of a subagent.
  const transcript = (id, tokens) => {
    const folder = path.join(fake.claudeConfig, 'projects', 'some-folder');
    mkdirSync(folder, { recursive: true });
    const line = (cache, extra = {}) => JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [], usage: { input_tokens: 10, cache_read_input_tokens: cache - 10, cache_creation_input_tokens: 0, output_tokens: 5 } }, ...extra });
    writeFileSync(path.join(folder, `${id}.jsonl`), `${line(400_000)}\n${line(tokens)}\n${line(900_000, { isSidechain: true })}\n${JSON.stringify({ type: 'user', message: { role: 'user', content: 'x' } })}\n`);
  };
  const ask = (secret, headers = {}) =>
    rawRequest(ui.port, { method: 'POST', path: `/api/repos/${ui.repoId}/fresh-chat/request`, headers: { 'content-type': 'application/json', 'x-shipline-relay': secret, ...headers }, body: '{}' });
  async function card(secret) {
    const since = ev.mark();
    const answer = ask(secret);
    const p = await ev.waitFor((e) => e.type === 'prompt' && e.data.kind === 'fresh-chat', 10_000, since);
    return { answer, card: p.data };
  }
  const reply = (promptId, action) => api(ui, 'POST', '/api/fresh-chat/answer', { body: { promptId, action } });

  test('the size after a turn is saved with the time the turn ended, and read again after the next one', async () => {
    const { id } = await chat();
    const first = entry(id).context;
    assert.ok(first.tokens > 0);
    assert.ok(Math.abs(Date.parse(first.at) - Date.now()) < 20_000);
    makeDue(id);
    assert.equal((await get(id)).offer, true);
    const since = ev.mark();
    await api(ui, 'POST', `/api/chats/${id}/message`, { body: { text: '/compact' } });
    await ev.waitFor(isEventType(id, 'result'), 10_000, since);
    await waitUntil(() => entry(id).context.tokens < 100_000);
    assert.equal((await get(id)).offer, false, 'small again after /compact');
  });

  test('the offer after a break; Not now hides it until a later turn and another break; a finished task has none', async () => {
    const { id } = await chat();
    assert.equal((await get(id)).offer, false, 'small and recent');
    makeDue(id);
    const v = await get(id);
    assert.deepEqual([v.offer, v.tokens, v.limit, v.breakMs], [true, 150_000, 100_000, HOUR]);
    assert.equal((await api(ui, 'POST', `/api/chats/${id}/fresh/dismiss`)).status, 200);
    assert.equal((await get(id)).offer, false);
    makeDue(id, { fresh_dismissed_at: ago(3 * HOUR) });
    assert.equal((await get(id)).offer, true, 'the last turn ended after the dismissal');
    assert.equal(stage(dir, ['finish'], id).code, 0);
    assert.equal((await get(id)).offer, false);
    const r = await go(id);
    assert.deepEqual([r.status, r.json.error.code], [409, 'no-task']);
    assert.equal(entry(id).status !== 'ended', true, 'nothing was stopped');
  });

  test('Continue: the old chat ends, a new one starts with the same picks, title, task and attachments; one press only', async () => {
    fake.release();
    const { id, slug, taskDir } = await chat('controls-turn', { title: `Long ${'title '.repeat(20)}` });
    makeDue(id);
    const oldFolder = path.join(ui.home, 'attachments', id);
    assert.ok(existsSync(oldFolder));
    const owner = () => (existsSync(path.join(taskDir, 'owner.json')) ? JSON.parse(readFileSync(path.join(taskDir, 'owner.json'), 'utf8')).session : null);
    assert.equal(owner(), id, 'without the switch, the new chat would be warned about this owner');
    fake.script('controls-turn', { FAKE_CLAUDE_STDIN_OUT: stdinFile() });
    const since = ev.mark();
    const both = await Promise.all([go(id), go(id)]);
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 409], 'a double press');
    const { id: next, repoId } = both.find((r) => r.status === 200).json;
    running.delete(id);
    running.add(next);
    assert.equal(repoId, ui.repoId);
    await ev.waitFor(isEnd(id), 10_000, since);
    await ev.waitFor(isEventType(next, 'result'), 10_000, since);
    const e = entry(next);
    assert.equal(e.continued_from, id);
    assert.ok(e.title.endsWith(' (continued)') && e.title.length <= 60, e.title);
    assert.deepEqual([e.controls.model, e.controls.permissionMode], ['sonnet', 'manual']);
    assert.ok(textOf(messages().at(-1)).startsWith(`Resume the Shipline task ${slug}. This is a fresh chat`));
    const { argv, cwd } = fake.runs()[0];
    assert.equal(cwd, dir);
    assert.deepEqual(argv.filter((a, i) => argv[i - 1] === '--add-dir'), [path.join(ui.home, 'attachments', next), oldFolder]);
    // The new chat takes the task over without the "another session" warning.
    const resumed = run(HOOK_NODE, [path.join(dir, '.shipline', 'bin', 'stage.mjs'), 'resume', slug], { cwd: dir, env: { SHIPLINE_SESSION: next, SHIPLINE_UI_CHAT: '1' } });
    assert.equal(resumed.code, 0, resumed.stderr);
    assert.doesNotMatch(resumed.stdout + resumed.stderr, /Another Claude session/);
    assert.notEqual(JSON.parse(readFileSync(path.join(taskDir, 'manifest.json'), 'utf8')).complete, true);
  });

  test('a turn that runs, and a chat of a worktree project, are refused with nothing stopped; a start that fails leaves the old chat whole', async () => {
    const busy = await chat('busy-turn');
    const r = await go(busy.id);
    assert.deepEqual([r.status, r.json.error.code], [409, 'busy']);
    fake.release();
    await stopChat(ui, ev, busy.id);
    running.delete(busy.id);
    process.env.SHIPLINE_HOME = ui.home;
    updateChat(dir, busy.id, { worktree_id: 'other-project' });
    assert.equal((await go(busy.id)).json?.error?.code, 'wrong-project');
    fake.unrelease();

    const old = await chat();
    makeDue(old.id);
    fake.script('normal-turn', { FAKE_CLAUDE_LOGGED_OUT: '1' });
    const before = readSessions(dir).length;
    const out = await go(old.id);
    // claudeHealth may answer from its cache: then the switch works; else it is refused before anything stops.
    if (out.status === 412) {
      assert.equal(readSessions(dir).length, before);
      assert.notEqual(entry(old.id).status, 'ended');
    } else {
      assert.equal(out.status, 200, out.text);
      running.delete(old.id);
      running.add(out.json.id);
    }
    assert.ok(entry(old.id), 'the old chat stays in the list');
  });

  test('mainChatTokens reads the newest main-chat message, never a subagent', () => {
    transcript('aaaaaaaa-0000-4000-8000-00000000f001', 123_456);
    assert.equal(mainChatTokens(dir, 'aaaaaaaa-0000-4000-8000-00000000f001'), 123_456);
    assert.equal(mainChatTokens(dir, 'aaaaaaaa-0000-4000-8000-00000000f002'), null);
  });

  test('at Verify: no card for a small chat, and only one question per task; the call needs the relay secret', async () => {
    const small = await chat('busy-turn');
    transcript(small.id, 99_999);
    assert.equal((await ask('0'.repeat(64))).status, 403);
    assert.equal((await ask(small.secret, { origin: ui.origin })).status, 403);
    assert.deepEqual((await ask(small.secret)).json, { result: 'continue' });
    transcript(small.id, 200_000);
    assert.deepEqual((await ask(small.secret)).json, { result: 'continue' }, 'already asked at this visit');
    fake.release();
  });

  test('Not now at Verify goes on in this chat; the card is refused to the generic allow', async () => {
    const c = await chat('busy-turn');
    transcript(c.id, 200_000);
    const { answer, card: p } = await card(c.secret);
    assert.deepEqual(p.input, { tokens: 200_000, at: 'verify' });
    assert.equal((await api(ui, 'POST', `/api/prompts/${p.id}`, { body: { decision: 'allow' } })).status, 400);
    assert.equal((await reply(p.id, 'decline')).status, 200);
    assert.deepEqual((await answer).json, { result: 'continue' });
    const since = ev.mark();
    fake.release();
    await ev.waitFor(isEventType(c.id, 'result'), 10_000, since);
    assert.equal(ev.events.slice(since).some(isChat(c.id, 'fresh')), false);
    assert.equal(readSessions(dir).some((x) => x.continued_from === c.id), false);
  });

  test('yes at Verify: Claude gets the note\'s path, and when that turn ends the chat continues in a new one that reads it', async () => {
    const c = await chat('busy-turn');
    transcript(c.id, 200_000);
    const { answer, card: p } = await card(c.secret);
    assert.equal((await reply(p.id, 'accept')).status, 200);
    const file = path.join(c.taskDir, 'handover.md');
    const got = (await answer).json;
    assert.equal(got.result, 'handover');
    assert.equal(path.basename(got.file), 'handover.md');
    assert.equal(path.basename(path.dirname(got.file)), c.slug);
    writeFileSync(file, 'Decisions: none.\n');
    const since = ev.mark();
    fake.release();
    const e = await ev.waitFor(isChat(c.id, 'fresh'), 15_000, since);
    assert.ok(e.data.newChatId, JSON.stringify(e.data));
    running.delete(c.id);
    running.add(e.data.newChatId);
    assert.equal(entry(e.data.newChatId).continued_from, c.id);
    await waitUntil(() => messages().some((m) => textOf(m).includes('Read handover.md in the task folder first.')));
  });

  test('an interrupt during the handover cancels the switch', async () => {
    const c = await chat('busy-turn');
    transcript(c.id, 200_000);
    const { answer, card: p } = await card(c.secret);
    await reply(p.id, 'accept');
    await answer;
    const since = ev.mark();
    assert.equal((await api(ui, 'POST', `/api/chats/${c.id}/interrupt`)).status, 200);
    await ev.waitFor(isEventType(c.id, 'result'), 10_000, since);
    const again = ev.mark();
    await api(ui, 'POST', `/api/chats/${c.id}/message`, { body: { text: 'go on' } });
    fake.release();
    await ev.waitFor(isEventType(c.id, 'result'), 10_000, again);
    assert.equal(ev.events.slice(since).some(isChat(c.id, 'fresh')), false);
  });

  test('a message queued during the handover runs first; the switch follows it', async () => {
    const c = await chat('busy-turn');
    transcript(c.id, 200_000);
    const { answer, card: p } = await card(c.secret);
    await reply(p.id, 'accept');
    await answer;
    assert.equal((await api(ui, 'PUT', `/api/chats/${c.id}/queue`, { body: { text: 'one more thing' } })).status, 200);
    const since = ev.mark();
    fake.release();
    const e = await ev.waitFor(isChat(c.id, 'fresh'), 15_000, since);
    const list = ev.events.slice(since);
    const turns = list.slice(0, list.indexOf(e)).filter(isEventType(c.id, 'result'));
    assert.equal(turns.length, 2, 'the handover turn and the queued message');
    running.delete(c.id);
    if (e.data.newChatId) running.add(e.data.newChatId);
    assert.ok(e.data.newChatId, JSON.stringify(e.data));
  });
});
