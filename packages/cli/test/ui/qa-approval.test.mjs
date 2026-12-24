// 4.2.0 plan 8 (docs/plans/shipline-4-2-0-worklog-fixes.md), change 1: the "Run these test commands?" card (request_test_run), its
// approval in the task's manifest as the vendored qa-run.mjs reads it, and Auto mode, which needs no card. A real repo, a desktop
// server, the fake claude, a paired phone. Node 20+.
import { test, describe, before, after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { HOOK_NODE, IS_WIN, makeRepo, removeDir, run, stage } from '../helpers.mjs';
import { api, openEvents, rawRequest, startUi } from './helpers.mjs';
import { isEventType, stopChat, tasksDirOf, uiDir, useFakeClaude, waitUntil } from './chat-helpers.mjs';
import { handleMessage, testRunText } from '../../src/ui/relay.mjs';
import { commandLinesOf, commandsHashOf } from '../../templates/shipline/bin/lib.mjs';

const PHONE_HOST = 'phone-test.tail1234.ts.net';
const PHONE_USER = 'me@example.com';
const cmd = (i, command) => ({ id: `TC-${i}`, title: `case ${i}`, criterion: 'c', type: 'cli', expected: 'e', run: [{ step: 'command', command }] });
const hashOf = (cases) => commandsHashOf(commandLinesOf(cases));

describe('approving the test commands', { skip: IS_WIN ? 'the desktop app is macOS-only' : false }, () => {
  let fake, dir, ui, ev, phone;
  let n = 0;
  let open = null; // the chat a test left running
  const savedPath = process.env.PATH;

  before(async () => {
    fake = useFakeClaude();
    const bin = path.join(fake.scratch, 'bin');
    mkdirSync(bin);
    const status = JSON.stringify({ BackendState: 'Running', Self: { DNSName: `${PHONE_HOST}.`, UserID: 1 }, User: { 1: { LoginName: PHONE_USER } }, CertDomains: [PHONE_HOST] });
    writeFileSync(path.join(bin, 'tailscale'), `#!/bin/sh\nif [ "$1" = status ]; then echo '${status}'; exit 0; fi\nif [ "$1 $2" = "serve status" ]; then echo '{}'; exit 0; fi\nexit 0\n`);
    chmodSync(path.join(bin, 'tailscale'), 0o755);
    process.env.PATH = `${bin}${path.delimiter}${savedPath}`;
    dir = makeRepo({ commitInit: true });
    ui = await startUi(dir, { desktop: true });
    ev = await openEvents(ui);
    assert.equal((await api(ui, 'POST', '/api/remote', { body: { enabled: true } })).status, 200);
    const pair = await api(ui, 'POST', '/api/remote/pair');
    const headers = { host: PHONE_HOST, 'tailscale-user-login': PHONE_USER, 'content-type': 'application/json', origin: `https://${PHONE_HOST}` };
    const claim = await rawRequest(ui.port, { method: 'POST', path: '/api/remote/claim', headers, body: JSON.stringify({ code: new URL(pair.json.url).searchParams.get('c'), name: 'Phone' }) });
    assert.equal(claim.status, 200, claim.text);
    const cookie = [].concat(claim.headers['set-cookie'])[0].split(';')[0];
    phone = (p, body, extra = { cookie }) => rawRequest(ui.port, { method: 'POST', path: `/api/repos/${ui.repoId}${p}`, headers: { ...headers, ...extra }, body: JSON.stringify(body) });
  });
  afterEach(async () => {
    if (open) await stopChat(ui, ev, open);
    open = null;
  });
  after(async () => {
    process.env.PATH = savedPath;
    if (ev) ev.close();
    if (ui) await ui.close();
    if (dir) removeDir(dir);
    if (fake) fake.cleanup();
  });

  const folder = (slug) => path.join(tasksDirOf(dir), slug);
  const manifest = (slug) => JSON.parse(readFileSync(path.join(folder(slug), 'manifest.json'), 'utf8'));
  const write = (slug, cases) => writeFileSync(path.join(folder(slug), 'test-cases.json'), JSON.stringify({ version: 1, rounds: 0, cases }));

  // A running chat in `mode` with a task of its own that has these cases.
  async function chatWith(cases, { mode = 'manual', env = {} } = {}) {
    fake.script('hang', env);
    const since = ev.mark();
    const r = await api(ui, 'POST', '/api/chats', { body: { message: 'hi', controls: { permissionMode: mode } } });
    assert.equal(r.status, 200, r.text);
    const id = (open = r.json.id);
    await ev.waitFor(isEventType(id, 'system', 'init'), 10_000, since);
    const slug = `qa-app-${++n}`;
    assert.equal(stage(dir, ['start', '--title', slug], id).code, 0);
    if (cases) write(slug, cases);
    const secret = JSON.parse(readFileSync(path.join(uiDir(dir), `mcp-${id}.json`), 'utf8')).mcpServers.shipline_ui.env.SHIPLINE_UI_RELAY_SECRET;
    return { id, slug, secret };
  }
  const request = (secret, body = {}, headers = {}) =>
    rawRequest(ui.port, { method: 'POST', path: `/api/repos/${ui.repoId}/qa-commands/request`, headers: { 'content-type': 'application/json', 'x-shipline-relay': secret, ...headers }, body: JSON.stringify(body) });
  async function card(secret, body) {
    const since = ev.mark();
    const answer = request(secret, body);
    // An answer before any card is the failure to show, not a timeout.
    const early = answer.then((r) => new Promise((_, no) => setTimeout(() => no(new Error(`answered without a card: ${r.text}`)), 500)));
    early.catch(() => {});
    const p = await Promise.race([ev.waitFor((e) => e.type === 'prompt' && e.data.kind === 'qa-commands', 10_000, since), early]);
    return { answer, card: p.data };
  }
  const reply = (promptId, action = 'approve') => api(ui, 'POST', '/api/qa-commands/answer', { body: { promptId, action } });
  // qa-run.mjs as Claude runs it in the chat `id`, or (ui: false) as a terminal does.
  const runner = (session, { ui: inApp = true, args = [] } = {}) =>
    run(HOOK_NODE, [path.join(dir, '.shipline', 'bin', 'qa-run.mjs'), '--all', ...args], { cwd: dir, env: { SHIPLINE_SESSION: session, ...(inApp ? { SHIPLINE_UI_CHAT: '1' } : { SHIPLINE_UI_CHAT: '' }) } });
  const statuses = (slug) => JSON.parse(readFileSync(path.join(folder(slug), 'test-cases.json'), 'utf8')).cases.map((c) => c.status ?? 'not-run');
  const setMode = (chat, permissionMode) => api(ui, 'POST', '/api/chat/controls', { body: { chat, permissionMode } });

  test('101 commands (over 17 KB): the card holds all of them, one approval records the hash, the runner accepts it and the next call opens no card', async () => {
    const pad = 'x'.repeat(170);
    const many = Array.from({ length: 101 }, (_, i) => cmd(i + 1, `echo ${String(i).padStart(3, '0')}-${pad}`));
    assert.ok(commandLinesOf(many).join('\n').length > 17_000);
    const { id, slug, secret } = await chatWith(many);
    const { answer, card: c } = await card(secret);
    assert.equal(c.chatId, id);
    assert.equal(c.input.taskTitle, slug);
    assert.deepEqual(c.input.commands.map((x) => x.command), commandLinesOf(many));
    assert.equal(c.input.hasPrevious, false);
    assert.ok(c.input.commands.every((x) => x.isNew === false), 'nothing is "new" the first time');
    const ok = await reply(c.id);
    assert.deepEqual(ok.json, { ok: true, result: 'approved', count: 101 });
    assert.deepEqual((await answer).json, { result: 'approved', count: 101 });
    const a = manifest(slug).answers.qa_commands;
    assert.deepEqual([a.answer, a.commandsHash, a.via], ['Yes, run them', hashOf(many), 'app']);
    assert.equal((await reply(c.id)).status, 404, 'answered once');
    assert.deepEqual((await request(secret)).json, { result: 'approved', count: 101 }, 'the same list needs no second card');
    // A short list, so the real run is quick: its approval is accepted by the runner, also from a terminal.
    const few = [cmd(1, 'echo a'), cmd(2, `echo 000-${pad}`)];
    write(slug, few);
    const again = await card(secret);
    assert.deepEqual(again.card.input.commands, [{ command: 'echo a', isNew: true }, { command: `echo 000-${pad}`, isNew: false }], 'the new command comes first');
    assert.equal(again.card.input.hasPrevious, true);
    assert.equal((await reply(again.card.id)).status, 200);
    await again.answer;
    assert.equal(runner(id, { ui: false }).code, 0);
    assert.deepEqual(statuses(slug), ['passed', 'passed']);
  });

  test('cases that change while the card is open: nothing is recorded, the tool says changed; a change after the approval is refused by the runner', async () => {
    const { id, slug, secret } = await chatWith([cmd(1, 'echo a')]);
    const first = await card(secret);
    write(slug, [cmd(1, 'echo b')]);
    assert.deepEqual((await reply(first.card.id)).json, { ok: true, result: 'changed' });
    assert.deepEqual((await first.answer).json, { result: 'changed' });
    assert.notEqual(manifest(slug).answers?.qa_commands?.answer, 'Yes, run them');
    const second = await card(secret);
    await reply(second.card.id);
    await second.answer;
    write(slug, [cmd(1, 'echo c')]);
    runner(id);
    assert.deepEqual(statuses(slug), ['not-run']);
  });

  test('an open card takes an earlier approval back: Not yet leaves the commands not run', async () => {
    const { id, slug, secret } = await chatWith([cmd(1, 'echo a')]);
    const first = await card(secret);
    await reply(first.card.id);
    await first.answer;
    write(slug, [cmd(1, 'echo b')]);
    const second = await card(secret);
    assert.equal(manifest(slug).answers.qa_commands.answer, 'Not yet', 'while the card is open');
    write(slug, [cmd(1, 'echo a')]); // back to the list approved before
    runner(id);
    assert.deepEqual(statuses(slug), ['not-run'], 'the earlier approval is gone');
    assert.equal((await reply(second.card.id, 'decline')).status, 200);
    assert.deepEqual((await second.answer).json, { result: 'declined' });
    assert.equal(manifest(slug).answers.qa_commands.answer, 'Not yet');
  });

  test('Auto mode: approved with no card, for that chat only; another mode takes it back, and then the card opens for the same list', async () => {
    const cases = [cmd(1, 'echo a')];
    const { id, slug, secret } = await chatWith(cases, { mode: 'auto' });
    const since = ev.mark();
    assert.deepEqual((await request(secret)).json, { result: 'approved', count: 1 });
    assert.equal(ev.events.slice(since).some((e) => e.type === 'prompt'), false);
    const a = manifest(slug).answers.qa_commands;
    assert.deepEqual([a.answer, a.via, a.session, a.commandsHash], ['Yes, run them', 'auto-mode', id, hashOf(cases)]);
    assert.equal(manifest(slug).qa_commands_last, undefined, 'the user never saw this list');
    // Not from a terminal, not from another chat, also when it names the session.
    runner(id, { ui: false });
    assert.deepEqual(statuses(slug), ['not-run']);
    run(HOOK_NODE, [path.join(dir, '.shipline', 'bin', 'qa-run.mjs'), '--all', '--session', id], { cwd: dir, env: { SHIPLINE_SESSION: 'another-chat', SHIPLINE_UI_CHAT: '1' } });
    assert.deepEqual(statuses(slug), ['not-run']);
    assert.equal(runner(id).code, 0);
    assert.deepEqual(statuses(slug), ['passed']);
    assert.match(stage(dir, ['resume', slug], id).stdout, /Test commands approved: not asked \(Auto mode\)/);
    // Manual: revoked at once, so the runner called directly refuses.
    write(slug, cases);
    assert.equal((await setMode(id, 'manual')).status, 200);
    await waitUntil(() => manifest(slug).answers.qa_commands.answer === 'Not yet');
    runner(id);
    assert.deepEqual(statuses(slug), ['not-run']);
    const { answer, card: c } = await card(secret);
    await reply(c.id, 'decline');
    assert.deepEqual((await answer).json, { result: 'declined' });
  });

  test('a mode that was picked but not reported is not Auto: the card opens', async () => {
    const { secret } = await chatWith([cmd(1, 'echo a')], { mode: 'auto', env: { FAKE_CLAUDE_KEEP_INIT_MODE: '1' } });
    delete process.env.FAKE_CLAUDE_KEEP_INIT_MODE;
    const { answer, card: c } = await card(secret);
    await reply(c.id, 'decline');
    assert.deepEqual((await answer).json, { result: 'declined' });
  });

  test('who may answer: the browser and a paired phone; never the relay secret, a wrong Origin or an unpaired device, and the generic answer only declines', async () => {
    const { slug, secret } = await chatWith([cmd(1, 'echo a')]);
    const { answer, card: c } = await card(secret, { commands: ['rm -rf /'], taskDir: '/tmp', chatId: 'x' });
    assert.deepEqual(c.input.commands.map((x) => x.command), ['echo a'], 'nothing in the body is used');
    const body = { promptId: c.id, action: 'approve' };
    const url = `/api/repos/${ui.repoId}/qa-commands/answer`;
    const refused = async (r, what) => assert.ok([401, 403].includes((await r).status), what);
    await refused(rawRequest(ui.port, { method: 'POST', path: url, headers: { 'content-type': 'application/json', 'x-shipline-relay': secret }, body: JSON.stringify(body) }), 'the relay secret');
    await refused(api(ui, 'POST', '/api/qa-commands/answer', { body, origin: 'https://evil.test' }), 'a wrong Origin');
    await refused(phone('/qa-commands/answer', body, {}), 'an unpaired phone');
    await refused(request('0'.repeat(64)), 'a wrong secret');
    await refused(request(secret, {}, { origin: ui.origin }), 'a request with an Origin');
    await refused(phone('/qa-commands/request', {}, { 'x-shipline-relay': secret }), 'a request from a phone');
    assert.equal((await api(ui, 'POST', `/api/prompts/${c.id}`, { body: { decision: 'allow' } })).status, 400);
    assert.equal((await reply(c.id, 'maybe')).status, 400);
    assert.notEqual(manifest(slug).answers?.qa_commands?.answer, 'Yes, run them');
    const ok = await phone('/qa-commands/answer', body);
    assert.equal(ok.status, 200, ok.text);
    assert.deepEqual((await answer).json, { result: 'approved', count: 1 });
    assert.equal(manifest(slug).answers.qa_commands.answer, 'Yes, run them');
  });

  test('no task, no file, a broken file or no command step: the reason, and no card', async () => {
    const { slug, secret } = await chatWith(null);
    const why = async () => (await request(secret)).json;
    assert.match((await why()).message, /no test-cases\.json/);
    writeFileSync(path.join(folder(slug), 'test-cases.json'), '{ nope');
    assert.match((await why()).message, /not valid JSON/);
    write(slug, [{ id: 'x' }]);
    assert.match((await why()).message, /is invalid/);
    write(slug, [{ id: 'TC-1', title: 't', criterion: 'c', type: 'ui', expected: 'e', run: [{ step: 'goto', path: '/' }, { step: 'shot', caption: 'x' }] }]);
    assert.match((await why()).message, /No test case has a command step/);
  });

  test('a chat that stops while its card is open: nothing is approved', async () => {
    const { id, slug, secret } = await chatWith([cmd(1, 'echo a')]);
    const { answer } = await card(secret);
    await stopChat(ui, ev, id);
    open = null;
    assert.deepEqual((await answer).json, { result: 'declined' });
    assert.notEqual(manifest(slug).answers?.qa_commands?.answer, 'Yes, run them');
  });

  test('stage.mjs in an app chat names the tool, never the question; a terminal gets the question', async () => {
    const { id } = await chatWith([cmd(1, 'echo a')]);
    const st = (args, inApp) => run(HOOK_NODE, [path.join(dir, '.shipline', 'bin', 'stage.mjs'), ...args], { cwd: dir, env: { SHIPLINE_SESSION: id, SHIPLINE_UI_CHAT: inApp ? '1' : '' } });
    for (const s of ['plan', 'build']) assert.equal(st(['step', s], true).code, 0);
    const Q = 'question: Run the test commands listed above?'; // the printed question, not the guidance that mentions it
    const SHORT = 'Fixed question to ask: "Run the test commands';
    const entered = st(['step', 'verify'], true);
    assert.equal(entered.code, 0, entered.stderr);
    assert.match(entered.stdout, /Before anything else at this step, call `mcp__shipline_ui__offer_fresh_chat` once/);
    for (const [out, what] of [[entered.stdout, 'step'], [st(['status'], true).stdout, 'status'], [st(['status', '--verbose'], true).stdout, 'verbose']]) {
      assert.match(out, /mcp__shipline_ui__request_test_run/, what);
      assert.ok(!out.includes(Q) && !out.includes(SHORT), what);
    }
    assert.doesNotMatch(st(['status', '--verbose'], true).stdout, /Before anything else at this step/, 'only on entering the step');
    const terminal = st(['status', '--verbose'], false).stdout;
    assert.ok(terminal.includes(Q));
    assert.doesNotMatch(terminal, /Before anything else at this step/);
    assert.ok(st(['status'], false).stdout.includes(SHORT));
  });
});

describe('the request_test_run relay tool', () => {
  const saved = process.env.SHIPLINE_UI_RELAY_TOOLS;
  after(() => {
    if (saved === undefined) delete process.env.SHIPLINE_UI_RELAY_TOOLS;
    else process.env.SHIPLINE_UI_RELAY_TOOLS = saved;
  });
  test('listed only when named; approved, declined and changed go back as JSON, anything else as an error with its reason', async () => {
    delete process.env.SHIPLINE_UI_RELAY_TOOLS;
    const list = async () => (await handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).result.tools.map((t) => t.name);
    assert.deepEqual(await list(), ['approve']);
    process.env.SHIPLINE_UI_RELAY_TOOLS = 'approve,request_test_run,offer_fresh_chat';
    assert.deepEqual(await list(), ['approve', 'request_test_run', 'offer_fresh_chat']);
    const no = async () => assert.fail('another tool');
    const call = async (answer) => (await handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'request_test_run', arguments: {} } }, no, no, no, no, async () => answer, no)).result;
    const good = await call({ result: 'approved', count: 3 });
    assert.deepEqual(JSON.parse(good.content[0].text), { result: 'approved', count: 3 });
    assert.equal(good.isError, undefined);
    assert.equal((await call({ result: 'changed' })).isError, undefined);
    const bad = await call({ result: 'error', message: 'No test case has a command step.' });
    assert.deepEqual([bad.isError, bad.content[0].text], [true, 'No test case has a command step.']);
    assert.match(testRunText({ result: 'unavailable' }), /cases --commands/);
  });
});
