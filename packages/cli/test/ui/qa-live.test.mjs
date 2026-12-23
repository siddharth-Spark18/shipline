// 4.2.0 plan 7 (docs/plans/shipline-4-2-0-qa-live.md): the live view's routes (state, picture, `watching`), the run on the task
// view, and the "Commands for this project" card (propose_commands). An app repo on a desktop server, the fake claude, a phone.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { IS_WIN, git, makeRepo, removeDir } from '../helpers.mjs';
import { api, openEvents, rawRequest, startUi } from './helpers.mjs';
import { isEventType, useFakeClaude } from './chat-helpers.mjs';
import { readMachineData } from '../../src/machine.mjs';
import { qaLiveDir } from '../../templates/shipline/bin/lib.mjs';
import { tasksDir } from '../../src/store.mjs';
import { qaRunOfTask } from '../../src/ui/tasks.mjs';
import { commandsText, handleMessage } from '../../src/ui/relay.mjs';

const PHONE_HOST = 'phone-test.tail1234.ts.net';
const PHONE_USER = 'me@example.com';
const DEAD = 2147483646;

describe('watching QA and the command card', { skip: IS_WIN ? 'the desktop app is macOS-only' : false }, () => {
  let fake;
  let committed;
  let repo;
  let ui;
  let app; // ui, pointed at the app repo
  let ev;
  let chat;
  let secret;
  let phone;
  const savedPath = process.env.PATH;

  before(async () => {
    fake = useFakeClaude();
    const bin = path.join(fake.scratch, 'bin');
    mkdirSync(bin);
    const status = JSON.stringify({ BackendState: 'Running', Self: { DNSName: `${PHONE_HOST}.`, UserID: 1 }, User: { 1: { LoginName: PHONE_USER } }, CertDomains: [PHONE_HOST] });
    writeFileSync(path.join(bin, 'tailscale'), `#!/bin/sh\nif [ "$1" = status ]; then echo '${status}'; exit 0; fi\nif [ "$1 $2" = "serve status" ]; then echo '{}'; exit 0; fi\nexit 0\n`);
    chmodSync(path.join(bin, 'tailscale'), 0o755);
    process.env.PATH = `${bin}${path.delimiter}${savedPath}`;
    committed = makeRepo({ commitInit: true });
    repo = makeRepo({ init: false });
    writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }));
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'pkg');
    fake.script('hang');
    ui = await startUi(committed, { desktop: true });
    const r = await api(ui, 'POST', '/api/projects/open', { body: { dir: repo, mode: 'machine' } });
    assert.equal(r.status, 200, r.text);
    app = { ...ui, repoId: r.json.repoId };
    repo = r.json.root;
    ev = await openEvents(ui);
    chat = (await api(app, 'POST', '/api/chats', { body: { message: 'hello' } })).json;
    await ev.waitFor((e) => isEventType(chat.id, 'system', 'init')(e) && e.data.repoId === chat.repoId, 10_000);
    const env = fake.runs()[0].mcpConfig.mcpServers.shipline_ui.env;
    secret = env.SHIPLINE_UI_RELAY_SECRET;
    assert.match(env.SHIPLINE_UI_RELAY_TOOLS, /propose_commands/);
    assert.match(env.SHIPLINE_UI_COMMANDS_URL, new RegExp(`/api/repos/${app.repoId}/commands/request$`));

    const on = await api(ui, 'POST', '/api/remote', { body: { enabled: true } });
    assert.equal(on.status, 200, on.text);
    const pair = await api(ui, 'POST', '/api/remote/pair');
    const code = new URL(pair.json.url).searchParams.get('c');
    const headers = { host: PHONE_HOST, 'tailscale-user-login': PHONE_USER, 'content-type': 'application/json', origin: `https://${PHONE_HOST}` };
    const claim = await rawRequest(ui.port, { method: 'POST', path: '/api/remote/claim', headers, body: JSON.stringify({ code, name: 'Phone' }) });
    assert.equal(claim.status, 200, claim.text);
    const cookie = [].concat(claim.headers['set-cookie'])[0].split(';')[0];
    phone = (method, p, body) => rawRequest(ui.port, { method, path: p, headers: { ...headers, cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
  });
  after(async () => {
    process.env.PATH = savedPath;
    if (ev) ev.close();
    if (ui) await ui.close();
    for (const d of [committed, repo]) if (d) removeDir(d);
    if (fake) fake.cleanup();
  });

  describe('the live view', () => {
    const NAME = '2026-12-23-live-task';
    const base = () => `/api/chats/${chat.id}/qa-live/${NAME}`;
    let taskDir;
    let live;
    const cases = (lastRun, status) =>
      writeFileSync(
        path.join(taskDir, 'test-cases.json'),
        JSON.stringify({ version: 1, rounds: 0, lastRun, cases: [{ id: 'TC-1', title: 'one', criterion: 'c', type: 'cli', expected: 'e', status, run: [{ step: 'command', command: 'echo a' }] }] }),
      );
    const lock = (pid) => writeFileSync(path.join(taskDir, 'qa-run.lock'), JSON.stringify({ pid, at: 'x' }));
    const going = { total: 3, done: 1, current: 'TC-1', passed: 1, failed: 0, notRun: 0, ended: null };

    before(() => {
      taskDir = path.join(tasksDir(repo), NAME);
      mkdirSync(taskDir, { recursive: true });
      live = qaLiveDir(repo, taskDir);
    });

    test('no run yet, then running, interrupted and finished; `watching` is only written while a run goes and never creates the folder', async () => {
      const none = await api(app, 'GET', base());
      assert.equal(none.status, 200, none.text);
      assert.deepEqual(none.json, { run: null, live: null });
      cases(going, 'running');
      lock(process.pid);
      let r = (await api(app, 'GET', base())).json;
      assert.deepEqual(r, { run: { state: 'running', total: 3, done: 1, current: 'TC-1', passed: 1, failed: 0, notRun: 0 }, live: null });
      assert.ok(!existsSync(live), 'a read never makes the folder');

      mkdirSync(live, { recursive: true });
      writeFileSync(path.join(live, 'state.json'), JSON.stringify({ phase: 'case', caseId: 'TC-1', title: 'one', type: 'ui', stepIndex: 0, steps: [{ text: 'open /', ok: null }], command: null, output: '', frame: 4, runPid: 1, extra: 'x' }));
      r = (await api(app, 'GET', base())).json;
      assert.deepEqual(r.live, { phase: 'case', caseId: 'TC-1', title: 'one', type: 'ui', stepIndex: 0, steps: [{ text: 'open /', ok: null }], command: null, output: '', frame: 4 });
      const watching = path.join(live, 'watching');
      assert.ok(existsSync(watching));
      rmSync(watching);

      lock(DEAD);
      assert.equal(qaRunOfTask(taskDir).state, 'interrupted');
      r = (await api(app, 'GET', base())).json;
      assert.deepEqual([r.run.state, r.live], ['interrupted', null]);
      cases({ ...going, done: 3, current: null, passed: 3, ended: 'finished' }, 'passed');
      assert.equal((await api(app, 'GET', base())).json.run.state, 'finished');
      assert.ok(!existsSync(watching), 'nobody is told about a viewer once the run is over');
    });

    test('the picture: the latest JPEG, never cached; anything else is 404', async () => {
      const frame = path.join(live, 'frame.jpg');
      assert.equal((await api(app, 'GET', `${base()}/frame`)).status, 404);
      writeFileSync(frame, '<html>');
      assert.equal((await api(app, 'GET', `${base()}/frame`)).status, 404, 'not a JPEG');
      writeFileSync(frame, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]));
      const r = await api(app, 'GET', `${base()}/frame?n=2`);
      assert.equal(r.status, 200);
      assert.equal(r.headers.get('content-type'), 'image/jpeg');
      assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(r.headers.get('cache-control'), 'no-store');
    });

    test('an unknown task, a path in the task name, an unknown chat: 404; no session: refused; a phone: 403', async () => {
      for (const p of ['nope', '..', '%2e%2e', '..%2F..', encodeURIComponent(taskDir)]) {
        const r = await api(app, 'GET', `/api/chats/${chat.id}/qa-live/${p}`);
        assert.equal(r.status, 404, `${p}: ${r.text}`);
      }
      assert.equal((await api(app, 'GET', `/api/chats/00000000-0000-4000-8000-000000000000/qa-live/${NAME}`)).status, 404);
      assert.ok([401, 403].includes((await api(app, 'GET', base(), { cookie: null })).status));
      for (const tail of ['', '/frame']) {
        const r = await phone('GET', `/api/repos/${app.repoId}/chats/${chat.id}/qa-live/${NAME}${tail}`);
        assert.equal(r.status, 403, r.text);
        assert.equal(r.json.error.code, 'laptop-only');
      }
    });
  });

  describe('the command card', () => {
    const request = (body, s = secret, headers = {}) =>
      rawRequest(ui.port, { method: 'POST', path: `/api/repos/${app.repoId}/commands/request`, headers: { 'content-type': 'application/json', 'x-shipline-relay': s, ...headers }, body: JSON.stringify(body) });
    // Sends a proposal and waits for its card.
    async function propose(body) {
      const since = ev.mark();
      const answer = request(body);
      const card = await ev.waitFor((e) => e.type === 'prompt' && e.data.kind === 'commands', 10_000, since);
      return { answer, card: card.data };
    }
    const answerCard = (body) => api(app, 'POST', '/api/commands/answer', { body });

    test('Save stores the edited values, and Claude gets those back', async () => {
      const { answer, card } = await propose({ test: 'npm test', qa: 'node qa.js', reason: 'QA needs test data' });
      assert.equal(card.input.reason, 'QA needs test data');
      assert.deepEqual(card.input.commands, { test: 'npm test', qa: 'node qa.js' });
      assert.deepEqual(Object.keys(card.input.current), ['test', 'lint', 'build', 'dev', 'qa']);
      // A refused value keeps the card open.
      const bad = await answerCard({ promptId: card.id, action: 'save', commands: { qa: 'npm install x && node qa.js' } });
      assert.equal(bad.status, 400, bad.text);
      assert.equal(bad.json.error.code, 'bad-command');
      assert.equal(bad.json.error.details.field, 'qa');
      assert.match(bad.json.error.details.message, /guardrails would stop QA/);
      assert.equal((await answerCard({ promptId: card.id, action: 'save', commands: { shell: 'x' } })).status, 400);
      // The generic answer can refuse the card, never save it.
      const generic = await api(app, 'POST', `/api/prompts/${card.id}`, { body: { decision: 'allow' } });
      assert.equal(generic.status, 400, generic.text);
      const ok = await answerCard({ promptId: card.id, action: 'save', commands: { test: 'npm test', qa: 'PORT=0 node qa.js' } });
      assert.equal(ok.status, 200, ok.text);
      assert.deepEqual((await answer).json, { result: 'saved', commands: { test: 'npm test', qa: 'PORT=0 node qa.js' } });
      process.env.SHIPLINE_HOME = ui.home;
      assert.equal(readMachineData(repo).commands.qa, 'PORT=0 node qa.js');
      assert.equal((await answerCard({ promptId: card.id, action: 'save', commands: { test: 'x' } })).status, 404, 'answered once');
    });

    test('a phone can only decline', async () => {
      const { answer, card } = await propose({ lint: 'npm run lint', reason: 'r' });
      const url = `/api/repos/${app.repoId}/commands/answer`;
      const save = await phone('POST', url, { promptId: card.id, action: 'save', commands: { lint: 'npm run lint' } });
      assert.equal(save.status, 403, save.text);
      assert.equal(save.json.error.code, 'laptop-only');
      const settings = await phone('PUT', `/api/projects/${app.repoId}/machine/commands`, { commands: { lint: 'x' } });
      assert.equal(settings.status, 403, settings.text);
      assert.equal((await phone('POST', url, { promptId: card.id, action: 'decline' })).status, 200);
      assert.deepEqual((await answer).json, { result: 'declined' });
      process.env.SHIPLINE_HOME = ui.home;
      assert.notEqual(readMachineData(repo).commands.lint, 'npm run lint');
    });

    test('a bad proposal shows no card and Claude gets the reason; a wrong secret or a browser origin is refused', async () => {
      const since = ev.mark();
      for (const [body, re] of [
        [{ reason: 'r' }, /at least one command/],
        [{ test: 'a\nb', reason: 'r' }, /one line/],
        [{ qa: 'npm install x && npm start', reason: 'r' }, /guardrails would stop QA/],
      ]) {
        const r = await request(body);
        assert.equal(r.json.result, 'error', r.text);
        assert.match(r.json.message, re);
      }
      assert.equal((await request({ test: 'x', reason: 'r' }, 'f'.repeat(64))).status, 403);
      assert.equal((await request({ test: 'x', reason: 'r' }, secret, { origin: ui.origin })).status, 403);
      await assert.rejects(ev.waitFor((e) => e.type === 'prompt', 300, since));
    });

    test('Settings: a QA command the guardrails would stop is refused at its field; a good one is saved', async () => {
      const url = `/api/projects/${app.repoId}/machine/commands`;
      const bad = await api(ui, 'PUT', url, { body: { commands: { qa: 'npm install x && npm start' } } });
      assert.equal(bad.status, 400, bad.text);
      assert.deepEqual([bad.json.error.code, bad.json.error.details.field], ['bad-command', 'qa']);
      const ok = await api(ui, 'PUT', url, { body: { commands: { qa: 'node qa.js' } } });
      assert.equal(ok.json.commands.qa, 'node qa.js');
    });
  });
});

describe('the propose_commands relay tool', () => {
  const saved = process.env.SHIPLINE_UI_RELAY_TOOLS;
  after(() => {
    if (saved === undefined) delete process.env.SHIPLINE_UI_RELAY_TOOLS;
    else process.env.SHIPLINE_UI_RELAY_TOOLS = saved;
  });
  test('listed only when named; the answer goes back as JSON, a refusal as an error', async () => {
    delete process.env.SHIPLINE_UI_RELAY_TOOLS;
    const none = await handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    assert.ok(!none.result.tools.some((t) => t.name === 'propose_commands'));
    process.env.SHIPLINE_UI_RELAY_TOOLS = 'approve,commit_workflow,propose_commands';
    const no = async () => assert.fail('another tool');
    const call = (answer) => handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'propose_commands', arguments: { test: 'x' } } }, no, no, no, async () => answer);
    const good = await call({ result: 'saved', commands: { test: 'y' } });
    assert.deepEqual(JSON.parse(good.result.content[0].text), { result: 'saved', commands: { test: 'y' } });
    assert.equal(good.result.isError, undefined);
    assert.equal(commandsText({ result: 'declined' }), '{"result":"declined"}');
    const bad = await call({ result: 'error', message: 'The qa command was refused.' });
    assert.equal(bad.result.isError, true);
    assert.equal(bad.result.content[0].text, 'The qa command was refused.');
  });
});
