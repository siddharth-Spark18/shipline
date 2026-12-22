// Plan item 58, Chat (Goals 8-10, CUJs 3 and 4): the spawn argv, --session-id / --resume, the relay secret
// staying out of claude's environment, stream handling (invalid line, early exit, resume failure, busy turns,
// guard denials, usage limits) and the task binding. Runs the UI server in-process against
// test/fixtures/fake-claude.mjs; never the real claude.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  copyFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CLI_ROOT, git, hook, makeRepo, removeDir, stage, storeOf } from '../helpers.mjs';
import { api, openEvents, sleep, startUi } from './helpers.mjs';
import {
  FORBIDDEN,
  UUID_RE,
  groupPids,
  isChat,
  isEnd,
  isEventType,
  lockPath,
  pidAlive,
  postChat,
  readLockFile,
  readSessions,
  readUiLog,
  startChat,
  stateDirOf,
  tasksDirOf,
  stopChat,
  uiDir,
  useFakeClaude,
  waitUntil,
} from './chat-helpers.mjs';
import {
  FORBIDDEN_FLAGS,
  MIN_CLAUDE_VERSION,
  PERMISSION_TOOL,
  buildArgs,
  fetchArgs,
} from '../../src/ui/claude.mjs';
import { guardDenial } from '../../src/ui/stream.mjs';
import { initLog } from '../../src/ui/log.mjs';
import { addChat } from '../../src/ui/sessions.mjs';
import { hasUncommitted } from '../../src/ui/worktrees.mjs';

const RELAY = path.join(CLI_ROOT, 'src', 'ui', 'relay.mjs');
const OTHER_SESSION_ID = '00000000-0000-4000-8000-0000000000ff'; // fake-claude.mjs {{OTHER_SESSION_ID}}

let dir;
let fake;
let ui;
let ev;

// New chats start with the Settings defaults (Opus, High, Auto) and get their own attachments folder as the one --add-dir.
const expectedArgv = (flag, id, mcp) => [
  '-p',
  '--input-format',
  'stream-json',
  '--output-format',
  'stream-json',
  '--verbose',
  '--include-partial-messages',
  flag,
  id,
  '--mcp-config',
  mcp,
  '--permission-prompt-tool',
  'mcp__shipline_ui__approve',
  '--model',
  'opus',
  '--effort',
  'high',
  '--permission-mode',
  'auto',
  '--add-dir',
  path.join(ui.home, 'attachments', id),
];
const sessionOf = (id) => readSessions(dir).find((c) => c.id === id);

before(async () => {
  fake = useFakeClaude();
  dir = makeRepo({ commitInit: true });
  ui = await startUi(dir);
  ev = await openEvents(ui);
});

after(async () => {
  if (ev) ev.close();
  if (ui) await ui.close();
  removeDir(dir);
  if (fake) fake.cleanup();
});

describe('spawn', () => {
  let id;
  let firstSecret;

  test('a new chat spawns claude with exactly the plan argv (--session-id) plus the Settings defaults and its attachments folder, in the repo root, with SHIPLINE_SESSION', async () => {
    fake.script('normal-turn');
    const since = ev.mark();
    id = await startChat(ui, ev);
    assert.match(id, UUID_RE);
    await ev.waitFor(isEventType(id, 'result'), 10_000, since);

    const runs = fake.runs();
    assert.equal(runs.length, 1);
    const run = runs[0];
    const mcp = path.join(uiDir(dir), `mcp-${id}.json`);
    assert.deepEqual(run.argv, expectedArgv('--session-id', id, mcp));
    for (const f of FORBIDDEN) assert.ok(!run.argv.includes(f), `${f} must never be passed`);
    assert.ok(!run.argv.includes('--resume'));
    assert.equal(run.cwd, dir);
    assert.equal(run.shiplineEnv.SHIPLINE_SESSION, id);
  });

  test("the relay secret is only in the MCP config env, never in claude's environment", async () => {
    const run = fake.runs()[0];
    const server = run.mcpConfig.mcpServers.shipline_ui;
    assert.deepEqual(Object.keys(run.mcpConfig.mcpServers), ['shipline_ui']);
    assert.equal(server.command, process.execPath);
    assert.deepEqual(server.args, [RELAY]);
    assert.equal(
      server.env.SHIPLINE_UI_RELAY_URL,
      `http://127.0.0.1:${ui.port}/api/repos/${ui.repoId}/relay`,
    );
    assert.match(server.env.SHIPLINE_UI_RELAY_SECRET, /^[0-9a-f]{64}$/); // 32 random bytes
    assert.equal(run.secretInEnv, false, 'no env value of claude contains the secret');
    assert.ok(!run.envKeys.includes('SHIPLINE_UI_RELAY_SECRET'));
    assert.ok(!run.envKeys.includes('SHIPLINE_UI_RELAY_URL'));
    // The config file is 0600 while the chat runs. Windows has no POSIX modes (chmod is a no-op there, cleanup
    // plan C), so that one check is POSIX-only; the rest of this test runs everywhere.
    const mcp = path.join(uiDir(dir), `mcp-${id}.json`);
    if (process.platform !== 'win32') assert.equal(statSync(mcp).mode & 0o777, 0o600);
    firstSecret = server.env.SHIPLINE_UI_RELAY_SECRET;
    // Never logged.
    assert.ok(!readFileSync(path.join(uiDir(dir), 'ui.log'), 'utf8').includes(firstSecret));
    // The MCP config (it holds the secret) lives in the store, never in the repo.
    assert.ok(mcp.startsWith(storeOf(dir) + path.sep));
    assert.ok(!existsSync(path.join(dir, '.shipline', '.state')));
  });

  test('the stream is forwarded as SSE chat events; an unknown type is logged and skipped', async () => {
    const mine = ev.events.filter(isChat(id, 'event')).map((e) => e.data.event.type);
    assert.deepEqual(mine, [
      'system',
      'stream_event',
      'assistant',
      'assistant',
      'user',
      'assistant',
      'result',
    ]);
    assert.ok(
      readUiLog(dir).some(
        (l) =>
          l.event === 'unknown-event-type' && l.type === 'fake_unknown_event' && l.chatId === id,
      ),
    );
    const spawnLog = readUiLog(dir).find((l) => l.event === 'spawn' && l.sessionId === id);
    assert.ok(spawnLog, 'each spawn is logged');
    assert.equal(spawnLog.argv[0], '-p');
  });

  test('sessions.json and lock.json describe the active chat', async () => {
    const s = sessionOf(id);
    assert.equal(s.status, 'active');
    assert.equal(s.title, 'Add a CSV export');
    assert.equal(s.task_dir, null);
    assert.ok(s.created && s.last_active);
    // The session-time chip ends at the last turn: written when a message goes out and when a result arrives, never when the
    // process ends (that only moves last_active).
    assert.ok(Date.parse(s.last_turn_at) >= Date.parse(s.created));
    assert.deepEqual(readLockFile(dir), {
      pid: process.pid,
      hostname: os.hostname(),
      port: ui.port,
      session_id: id,
    });
    const list = await api(ui, 'GET', '/api/chats');
    assert.equal(list.json.chats.find((c) => c.id === id).status, 'active');
  });

  test('stop ends the chat, releases the lock and deletes the MCP config (it holds the secret)', async () => {
    const pid = fake.runs()[0].pid;
    const lastTurn = sessionOf(id).last_turn_at;
    const end = await stopChat(ui, ev, id);
    assert.equal(end.data.kind, 'ended');
    assert.equal(sessionOf(id).last_turn_at, lastTurn, 'ending the process is not a turn');
    assert.equal(existsSync(lockPath(dir)), false);
    assert.equal(sessionOf(id).status, 'ended');
    assert.equal(existsSync(path.join(uiDir(dir), `mcp-${id}.json`)), false);
    await waitUntil(() => !pidAlive(pid));
  });

  test('continue resumes the same id with --resume (never --session-id or --fork-session)', async () => {
    fake.script('normal-turn');
    const r = await api(ui, 'POST', `/api/chats/${id}/continue`);
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json, { ok: true });
    const since = ev.mark();
    assert.equal(
      (await api(ui, 'POST', `/api/chats/${id}/message`, { body: { text: 'go on' } })).status,
      200,
    );
    await ev.waitFor(isEventType(id, 'result'), 10_000, since);
    const run = fake.runs()[0];
    assert.deepEqual(
      run.argv,
      expectedArgv('--resume', id, path.join(uiDir(dir), `mcp-${id}.json`)),
    );
    for (const f of FORBIDDEN) assert.ok(!run.argv.includes(f), `${f} must never be passed`);
    assert.ok(!run.argv.includes('--session-id'));
    assert.equal(run.shiplineEnv.SHIPLINE_SESSION, id);
    assert.equal(run.secretInEnv, false);
    const secret = run.mcpConfig.mcpServers.shipline_ui.env.SHIPLINE_UI_RELAY_SECRET;
    assert.match(secret, /^[0-9a-f]{64}$/);
    assert.notEqual(secret, firstSecret, 'a new secret for each spawn');
    assert.equal(sessionOf(id).status, 'active');
    assert.equal(
      readSessions(dir).filter((c) => c.id === id).length,
      1,
      'continuing does not add a second entry',
    );
    await stopChat(ui, ev, id);
  });

  test('a resumed claude reporting a different session id: logged as a mismatch, the chat keeps its id (no rebind, plan "Session id")', async () => {
    fake.script('resume-new-id');
    assert.equal((await api(ui, 'POST', `/api/chats/${id}/continue`)).status, 200);
    const since = ev.mark();
    assert.equal(
      (await api(ui, 'POST', `/api/chats/${id}/message`, { body: { text: 'again' } })).status,
      200,
    );
    const init = await ev.waitFor(isEventType(id, 'system', 'init'), 10_000, since);
    assert.equal(init.data.event.session_id, OTHER_SESSION_ID);
    await ev.waitFor(isEventType(id, 'result'), 10_000, since);
    const mismatch = readUiLog(dir).filter((l) => l.event === 'session-id-mismatch');
    assert.equal(mismatch.length, 1);
    assert.equal(mismatch[0].chatId, id);
    assert.equal(mismatch[0].reported, OTHER_SESSION_ID);
    assert.equal(
      ev.events.some(isChat(OTHER_SESSION_ID)),
      false,
      'no events under the reported id',
    );
    assert.equal(
      readSessions(dir).some((c) => c.id === OTHER_SESSION_ID),
      false,
    );
    assert.equal(readLockFile(dir).session_id, id);
    await stopChat(ui, ev, id);
  });

  test('buildArgs never includes a forbidden flag, in either mode', () => {
    assert.deepEqual(
      [...FORBIDDEN_FLAGS].sort(),
      FORBIDDEN.filter((f) => f !== '--fork-session').sort(),
    );
    for (const resume of [false, true]) {
      const argv = buildArgs({ sessionId: 'abc', resume, mcpConfig: '/x.json' });
      for (const f of FORBIDDEN) assert.ok(!argv.includes(f), f);
      assert.equal(argv[argv.indexOf('--permission-prompt-tool') + 1], PERMISSION_TOOL);
    }
  });

  test('buildArgs in machine mode adds --settings, --plugin-dir and --append-system-prompt-file after the checked flags; committed repos get none', () => {
    const machine = {
      settings: '/m/settings.json',
      pluginDir: '/m/plugin',
      systemPrompt: '/m/system-prompt.md',
    };
    const plain = buildArgs({ sessionId: 'abc', mcpConfig: '/x.json' });
    for (const f of ['--settings', '--plugin-dir', '--append-system-prompt-file'])
      assert.ok(!plain.includes(f), `${f} only in machine mode`);
    for (const resume of [false, true]) {
      const argv = buildArgs({ sessionId: 'abc', resume, mcpConfig: '/x.json', machine });
      assert.deepEqual(argv.slice(0, 3), ['-p', '--input-format', 'stream-json']);
      assert.equal(argv[argv.indexOf('--settings') + 1], '/m/settings.json');
      assert.equal(argv[argv.indexOf('--plugin-dir') + 1], '/m/plugin');
      assert.equal(argv[argv.indexOf('--append-system-prompt-file') + 1], '/m/system-prompt.md');
      assert.equal(argv.indexOf(resume ? '--resume' : '--session-id') >= 0, true);
      assert.ok(argv.includes('--permission-prompt-tool'));
      // The machine flags come last, so a control can never smuggle one in before them.
      assert.deepEqual(argv.slice(-6), [
        '--settings',
        '/m/settings.json',
        '--plugin-dir',
        '/m/plugin',
        '--append-system-prompt-file',
        '/m/system-prompt.md',
      ]);
      for (const f of [
        '--bare',
        '--allowedTools',
        '--append-system-prompt',
        '--strict-mcp-config',
        '--fork-session',
      ])
        assert.ok(!argv.includes(f), f);
    }
    // --plugin-dir is always passed; --settings only when the machine has settings.
    const noSettings = buildArgs({
      sessionId: 'abc',
      mcpConfig: '/x.json',
      machine: { ...machine, settings: null },
    });
    assert.ok(!noSettings.includes('--settings'));
    assert.equal(noSettings[noSettings.indexOf('--plugin-dir') + 1], '/m/plugin');
    // A picker control named like a machine flag is dropped, not forwarded.
    const smuggled = buildArgs({
      sessionId: 'abc',
      mcpConfig: '/x.json',
      controls: { '--settings': '/evil.json', '--plugin-dir': '/evil' },
    });
    assert.ok(!smuggled.includes('/evil.json') && !smuggled.includes('/evil'));
  });

  test('a chat never gets --allowedTools; only the internal ticket fetch does, with the Jira search tools alone', () => {
    assert.ok(FORBIDDEN_FLAGS.includes('--allowedTools'));
    const withControls = buildArgs({
      sessionId: 'abc',
      mcpConfig: '/x.json',
      controls: { model: 'haiku', allowedTools: 'Bash', '--allowedTools': 'Bash' },
    });
    assert.ok(
      !withControls.includes('--allowedTools') && !withControls.includes('Bash'),
      'a control is never turned into --allowedTools',
    );
    for (const resume of [false, true])
      assert.ok(
        !buildArgs({ sessionId: 'abc', resume, mcpConfig: '/x.json' }).includes('--allowedTools'),
      );
    const fetch = fetchArgs({ serverName: 'atlassian' });
    assert.equal(fetch.filter((a) => a === '--allowedTools').length, 1);
    for (const tool of fetch[fetch.indexOf('--allowedTools') + 1].split(','))
      assert.match(
        tool,
        /^mcp__atlassian__(searchJiraIssuesUsingJql|getAccessibleAtlassianResources|jira_search)$/,
      );
  });

  test('the title is the first 60 characters of the first message, line breaks replaced by spaces', async () => {
    fake.script('normal-turn');
    const message = 'line one\nline two\r\nline three ' + 'x'.repeat(100);
    const since = ev.mark();
    const cid = await startChat(ui, ev, message);
    await ev.waitFor(isEventType(cid, 'result'), 10_000, since);
    assert.equal(sessionOf(cid).title, 'line one line two line three ' + 'x'.repeat(31));
    assert.equal(sessionOf(cid).title.length, 60);
    await stopChat(ui, ev, cid);
  });
});

describe('turns', () => {
  test('a message sent while a turn is running gets 409 busy; after result it is accepted', async () => {
    fake.unrelease();
    fake.script('busy-turn');
    const since = ev.mark();
    const id = await startChat(ui, ev);
    try {
      const busy = await api(ui, 'POST', `/api/chats/${id}/message`, { body: { text: 'second' } });
      assert.equal(busy.status, 409);
      assert.equal(busy.json.error.code, 'busy');
      fake.release();
      await ev.waitFor(isEventType(id, 'result'), 10_000, since);
      const mark = ev.mark();
      const ok = await api(ui, 'POST', `/api/chats/${id}/message`, { body: { text: 'second' } });
      assert.equal(ok.status, 200, ok.text);
      const echo = await ev.waitFor(isEventType(id, 'result'), 10_000, mark);
      assert.equal(echo.data.event.result, 'echo: second');
    } finally {
      fake.unrelease();
      await stopChat(ui, ev, id);
    }
  });

  test('a message to an ended chat gets 409 chat-ended; an unknown chat 404', async () => {
    const ended = readSessions(dir).find((c) => c.status === 'ended');
    const r = await api(ui, 'POST', `/api/chats/${ended.id}/message`, { body: { text: 'hi' } });
    assert.equal(r.status, 409);
    assert.equal(r.json.error.code, 'chat-ended');
    const unknown = '11111111-1111-4111-8111-111111111111';
    for (const [m, p] of [
      ['POST', `/api/chats/${unknown}/message`],
      ['POST', `/api/chats/${unknown}/stop`],
      ['POST', `/api/chats/${unknown}/continue`],
      ['GET', `/api/chats/${unknown}`],
    ]) {
      const x = await api(ui, m, p, m === 'POST' ? { body: { text: 'hi' } } : {});
      assert.equal(x.status, 404, `${m} ${p}`);
      assert.equal(x.json.error.code, 'not-found');
    }
  });

  test('a usage limit whose reset time has passed raises no banner and leaves usageLimitUntil alone; its notice reads as past', async () => {
    fake.script('usage-limit-past');
    const since = ev.mark();
    const id = await startChat(ui, ev);
    await ev.waitFor(isEventType(id, 'result'), 10_000, since);
    assert.equal((await api(ui, 'GET', '/api/app-info')).json.usageLimitUntil, null);
    const notice = (await api(ui, 'GET', `/api/chats/${id}`)).json.entries.find(
      (e) => e.type === 'notice' && e.level === 'usage-limit',
    );
    assert.ok(notice, 'the chat still shows the notice');
    assert.ok(Date.parse(notice.resetAt) < Date.now());
    assert.equal(sessionOf(id).usageLimit.resetAt, notice.resetAt);
    await stopChat(ui, ev, id);
  });

  test('a result event with usage-limit text raises a banner of its own for the chat, with the parsed text and reset time, saved on the chat', async () => {
    fake.script('usage-limit');
    const since = ev.mark();
    const id = await startChat(ui, ev);
    const banner = await ev.waitFor(
      (e) => e.type === 'banner' && e.data.kind === 'usage-limit',
      10_000,
      since,
    );
    assert.equal(banner.data.id, `usage-limit:${id}`);
    assert.equal(banner.data.chatId, id);
    assert.equal(banner.data.text, 'Claude AI usage limit reached', 'the |epoch part is not shown');
    const resetMs = Date.parse(banner.data.resetAt);
    assert.ok(
      resetMs > Date.now() + 3600_000 && resetMs <= Date.now() + 2 * 3600_000 + 5000,
      'the fixture resets in about 2 hours',
    );
    // Saved on the chat, so a rebuilt log and a restart still know.
    const saved = sessionOf(id).usageLimit;
    assert.deepEqual(
      [saved.text, saved.resetAt],
      ['Claude AI usage limit reached', banner.data.resetAt],
    );
    assert.ok(Date.parse(saved.at) <= Date.now());
    // The app-wide state: GET /api/app-info, and warnings don't count the banner.
    const info = await api(ui, 'GET', '/api/app-info');
    assert.deepEqual(info.json, { app: false, usageLimitUntil: banner.data.resetAt });
    const health = await fetch(`${ui.base}/api/health`, { headers: { cookie: ui.cookie } }).then(
      (x) => x.json(),
    );
    assert.equal(health.projects.find((p) => p.id === ui.repoId).warnings, 0);
    // The chat's own log carries the notice (not an info line with the raw text).
    const entries = (await api(ui, 'GET', `/api/chats/${id}`)).json.entries;
    const notice = entries.find((e) => e.type === 'notice' && e.level === 'usage-limit');
    assert.deepEqual(
      [notice.text, notice.resetAt],
      ['Claude AI usage limit reached', banner.data.resetAt],
    );
    assert.equal(
      entries.some((e) => e.type === 'notice' && e.level === 'info'),
      false,
    );
    await stopChat(ui, ev, id);
  });

  test('every SSE connect starts with app-info', async () => {
    const fresh = await openEvents(ui);
    try {
      const first = await fresh.waitFor((e) => e.type === 'app-info', 10_000);
      assert.equal(first.data.app, false);
      assert.notEqual(
        first.data.usageLimitUntil,
        null,
        'the limit from the test before is still in the future',
      );
    } finally {
      fresh.close();
    }
  });
});

// F2-1: the notice lives in the chat's sessions.json entry, because a log rebuilt from Claude's session file never sees a
// result event (app restart, a log leaving the cache, every continue).
describe('a usage limit after a restart', () => {
  let d;
  let u;
  let e;
  before(async () => {
    d = makeRepo({ commitInit: true });
    u = await startUi(d);
    e = await openEvents(u);
  });
  after(async () => {
    if (e) e.close();
    if (u) await u.close();
    removeDir(d);
  });

  const restart = async () => {
    e.close();
    await u.close();
    u = await startUi(d);
    e = await openEvents(u);
  };
  const limitNotice = async (id) =>
    (await api(u, 'GET', `/api/chats/${id}`)).json.entries.find(
      (x) => x.type === 'notice' && x.level === 'usage-limit',
    );

  test('the notice and usageLimitUntil come back with the same resetAt; once it is past, usageLimitUntil is empty again', async () => {
    fake.script('usage-limit');
    const since = e.mark();
    const id = await startChat(u, e);
    const banner = await e.waitFor(
      (x) => x.type === 'banner' && x.data.kind === 'usage-limit',
      10_000,
      since,
    );
    await stopChat(u, e, id);
    await restart();
    assert.equal(
      (await api(u, 'GET', '/api/app-info')).json.usageLimitUntil,
      banner.data.resetAt,
      'rebuilt from the saved record',
    );
    const notice = await limitNotice(id);
    assert.ok(notice, 'the notice is in the rebuilt log');
    assert.equal(notice.resetAt, banner.data.resetAt);

    // The clock past resetAt: the record's time is in the past, so nothing is held and the notice reads as reset.
    const sessions = path.join(uiDir(d), 'sessions.json');
    const list = JSON.parse(readFileSync(sessions, 'utf8'));
    const past = new Date(Date.now() - 3600_000).toISOString();
    list.find((c) => c.id === id).usageLimit.resetAt = past;
    writeFileSync(sessions, JSON.stringify(list));
    await restart();
    assert.equal((await api(u, 'GET', '/api/app-info')).json.usageLimitUntil, null);
    assert.equal((await limitNotice(id)).resetAt, past);
  });
});

describe('notices', () => {
  test('the fixture deny text is exactly what the vendored guard produces, and guardDenial matches it', () => {
    const repo = makeRepo({ commitInit: true });
    try {
      const fixture = readFileSync(
        path.join(CLI_ROOT, 'test', 'fixtures', 'streams', 'guard-denial.jsonl'),
        'utf8',
      );
      for (const command of ['cat .env', 'git push --force origin main']) {
        const r = hook(repo, 'guard.mjs', {
          session_id: 'g1',
          cwd: repo,
          hook_event_name: 'PreToolUse',
          tool_name: 'Bash',
          tool_input: { command },
        });
        const reason = r.json.hookSpecificOutput.permissionDecisionReason;
        assert.ok(
          fixture.includes(JSON.stringify(reason).slice(1, -1)),
          `guard-denial.jsonl carries the real guard text for ${command}`,
        );
        assert.ok(reason.startsWith('Shipline rail '));
        assert.equal(guardDenial({ type: 'tool_result', is_error: true, content: reason }), reason);
        assert.equal(
          guardDenial({
            type: 'tool_result',
            is_error: true,
            content: [{ type: 'text', text: reason }],
          }),
          reason,
        );
        assert.equal(guardDenial({ type: 'tool_result', is_error: false, content: reason }), null);
      }
    } finally {
      removeDir(repo);
    }
  });

  test('a guard denial in the stream is labelled shipline-block; an ordinary tool error is not', async () => {
    fake.script('guard-denial');
    const since = ev.mark();
    const id = await startChat(ui, ev);
    await ev.waitFor(isEventType(id, 'result'), 10_000, since);
    const results = ev.events
      .slice(since)
      .filter(isEventType(id, 'user'))
      .map((e) => ({
        toolUseId: e.data.event.message.content[0].tool_use_id,
        notices: e.data.notices,
      }));
    assert.equal(results.length, 3);
    for (const r of results.slice(0, 2)) {
      assert.equal(r.notices.length, 1, r.toolUseId);
      assert.equal(r.notices[0].kind, 'shipline-block');
      assert.equal(r.notices[0].toolUseId, r.toolUseId);
      assert.match(
        r.notices[0].text,
        /^(PreToolUse:Bash hook error: )?Shipline rail (print_credentials|force_push_default): /,
      );
    }
    assert.equal(results[2].toolUseId, 'toolu_fail');
    assert.equal(results[2].notices, undefined);
    await stopChat(ui, ev, id);
  });
});

describe('failures', () => {
  test('an invalid line stops the session with a fatal parse event carrying the resume command', async () => {
    fake.script('invalid-line');
    const since = ev.mark();
    const id = await startChat(ui, ev);
    const fatal = await ev.waitFor(isEnd(id), 15_000, since);
    assert.equal(fatal.data.kind, 'fatal');
    assert.equal(fatal.data.reason, 'parse');
    assert.equal(fatal.data.resumeCommand, `claude --resume ${id}`);
    assert.equal(existsSync(lockPath(dir)), false);
    assert.equal(sessionOf(id).status, 'ended');
    await waitUntil(() => !pidAlive(fake.runs()[0].pid));
    assert.ok(readUiLog(dir).some((l) => l.event === 'stream-parse-error' && l.chatId === id));
    // Nothing after the bad line is forwarded as an event.
    assert.equal(ev.events.slice(since).filter(isChat(id, 'event')).length, 1);
  });

  test('an early exit gives a fatal exit event (code, stderr tail, resume command) and releases the lock', async () => {
    fake.script('early-exit');
    const since = ev.mark();
    const id = await startChat(ui, ev);
    const fatal = await ev.waitFor(isEnd(id), 10_000, since);
    assert.equal(fatal.data.kind, 'fatal');
    assert.equal(fatal.data.reason, 'exit');
    assert.equal(fatal.data.code, 3);
    assert.match(fatal.data.stderrTail, /something went badly wrong/);
    assert.equal(fatal.data.resumeCommand, `claude --resume ${id}`);
    assert.equal(existsSync(lockPath(dir)), false);
    assert.equal(sessionOf(id).status, 'ended');
    const list = await api(ui, 'GET', '/api/chats');
    assert.equal(list.json.chats.find((c) => c.id === id).status, 'ended');
    // The lock is free: a new chat can start.
    fake.script('normal-turn');
    const next = await startChat(ui, ev);
    await stopChat(ui, ev, next);
  });

  test('an exit before system/init on resume gives resume-failed', async () => {
    const ended = readSessions(dir).find((c) => c.status === 'ended');
    fake.script('resume-fail');
    const since = ev.mark();
    const r = await api(ui, 'POST', `/api/chats/${ended.id}/continue`);
    assert.equal(r.status, 200, r.text);
    const fatal = await ev.waitFor(isEnd(ended.id), 10_000, since);
    assert.equal(fatal.data.kind, 'fatal');
    assert.equal(fatal.data.reason, 'resume-failed');
    assert.match(fatal.data.stderrTail, /No conversation found/);
    assert.equal(existsSync(lockPath(dir)), false);
    assert.equal(sessionOf(ended.id).status, 'ended');
  });

  test('claude missing from PATH gives 412 claude-missing and starts nothing', async () => {
    const savedPath = process.env.PATH;
    const savedBin = process.env.SHIPLINE_CLAUDE_BIN;
    const before = readSessions(dir).length;
    try {
      delete process.env.SHIPLINE_CLAUDE_BIN;
      process.env.PATH = fake.scratch; // no `claude` in here
      const r = await postChat(ui);
      assert.equal(r.status, 412);
      assert.equal(r.json.error.code, 'claude-missing');
      assert.match(r.json.error.message, /Install Claude Code/);
      process.env.SHIPLINE_CLAUDE_BIN = path.join(fake.scratch, 'no-such-claude');
      const r2 = await postChat(ui);
      assert.equal(r2.status, 412);
      assert.equal(r2.json.error.code, 'claude-missing');
    } finally {
      process.env.PATH = savedPath;
      process.env.SHIPLINE_CLAUDE_BIN = savedBin;
    }
    assert.equal(readSessions(dir).length, before);
    assert.equal(existsSync(lockPath(dir)), false);
  });

  test('an old claude gives 412 claude-too-old, a signed-out one 412 claude-signed-out', async () => {
    fake.script('normal-turn', { FAKE_CLAUDE_VERSION: '0.0.1' });
    let r = await postChat(ui);
    assert.equal(r.status, 412);
    assert.equal(r.json.error.code, 'claude-too-old');
    assert.equal(r.json.error.details.minVersion, MIN_CLAUDE_VERSION);
    fake.script('normal-turn', { FAKE_CLAUDE_VERSION: MIN_CLAUDE_VERSION });
    fake.script('normal-turn', {
      FAKE_CLAUDE_VERSION: MIN_CLAUDE_VERSION,
      FAKE_CLAUDE_LOGGED_OUT: '1',
    });
    r = await postChat(ui);
    assert.equal(r.status, 412);
    assert.equal(r.json.error.code, 'claude-signed-out');
    assert.equal(fake.runs().length, 0, 'nothing was spawned');
    assert.equal(existsSync(lockPath(dir)), false);
  });

  test('a claude at exactly MIN_CLAUDE_VERSION is accepted', async () => {
    fake.script('normal-turn', { FAKE_CLAUDE_VERSION: MIN_CLAUDE_VERSION });
    const id = await startChat(ui, ev);
    await stopChat(ui, ev, id);
  });

  test(
    'a spawn ENOENT is handled like an early exit (fatal event, lock released, chat ended)',
    {
      skip:
        process.platform === 'win32' &&
        'starts a self-deleting .mjs directly (Windows needs a .cmd shim, so no ENOENT); covered by windows.test.mjs "a .cmd claude whose script is gone after the health checks ends the chat with a fatal exit event"',
    },
    async () => {
      const copy = path.join(fake.scratch, 'claude-vanishing.mjs');
      copyFileSync(path.join(CLI_ROOT, 'test', 'fixtures', 'fake-claude.mjs'), copy);
      chmodSync(copy, 0o755);
      const savedBin = process.env.SHIPLINE_CLAUDE_BIN;
      try {
        // The copy answers --version and auth status, then deletes itself, so the spawn that follows fails.
        fake.script('normal-turn', { SHIPLINE_CLAUDE_BIN: copy, FAKE_CLAUDE_DELETE_SELF: '1' });
        const since = ev.mark();
        const r = await postChat(ui);
        assert.equal(existsSync(copy), false);
        if (r.status === 200) {
          const id = r.json.id;
          const fatal = await ev.waitFor(isEnd(id), 10_000, since);
          assert.equal(fatal.data.kind, 'fatal');
          assert.equal(fatal.data.reason, 'exit');
          assert.match(fatal.data.stderrTail, /ENOENT/);
          assert.equal(fatal.data.resumeCommand, `claude --resume ${id}`);
          assert.equal(sessionOf(id).status, 'ended');
        } else {
          assert.fail(
            `expected the chat to start and then fail like an early exit, got ${r.status} ${r.text}`,
          );
        }
        assert.equal(existsSync(lockPath(dir)), false);
      } finally {
        process.env.SHIPLINE_CLAUDE_BIN = savedBin;
      }
    },
  );
});

describe('task binding', () => {
  test("when claude runs stage.mjs start, the chat's task_dir is filled in", async () => {
    fake.script('stage-start');
    const since = ev.mark();
    const id = await startChat(ui, ev);
    const task = await ev.waitFor(isChat(id, 'task'), 10_000, since);
    const taskDir = path.join(tasksDirOf(dir), 'add-export');
    assert.equal(task.data.taskDir, taskDir);
    assert.equal(sessionOf(id).task_dir, taskDir);
    const state = JSON.parse(readFileSync(path.join(stateDirOf(dir), `${id}.json`), 'utf8'));
    assert.equal(state.session_id, id, 'stage.mjs found the session through SHIPLINE_SESSION');
    assert.equal(state.task_dir, taskDir);
    assert.ok(existsSync(path.join(taskDir, 'manifest.json')));
    assert.ok(!existsSync(path.join(dir, 'docs')), 'the task is not written into the repo');
    const got = await api(ui, 'GET', `/api/chats/${id}`);
    assert.equal(got.json.chat.task_dir, taskDir);
    await stopChat(ui, ev, id);
  });
});

describe('lost-task banner', () => {
  test('the banner is per chat, and goes once that chat is bound to a task', async () => {
    fake.script('lost-task');
    const since = ev.mark();
    const id = await startChat(ui, ev);
    await ev.waitFor(isEventType(id, 'result'), 10_000, since);
    const banner = await ev.waitFor(
      (e) => e.type === 'banner' && e.data.kind === 'lost-task',
      5000,
      since,
    );
    assert.equal(banner.data.id, `lost-task:${id}`);

    const m = ev.mark();
    const r = stage(dir, ['start', '--title', 'Banner goes'], id); // what Claude runs once it tracks the task
    assert.equal(r.code, 0, r.stderr);
    const gone = await ev.waitFor(
      (e) => e.type === 'banner' && e.data.id === `lost-task:${id}` && e.data.removed === true,
      5000,
      m,
    );
    assert.equal(gone.data.id, `lost-task:${id}`);

    // A page that connects now is not sent it again.
    const late = await openEvents(ui);
    try {
      await sleep(300);
      assert.ok(!late.events.some((e) => e.type === 'banner' && e.data.id === `lost-task:${id}`));
    } finally {
      late.close();
    }
    await stopChat(ui, ev, id);
  });
});

// Teams Phase 1, G: chat-first tasks. A chat remembers every task it bound to (task_dirs, oldest first, no
// duplicates; task_dir is the current one), and GET /api/chats/<id> returns them as `tasks`, finished ones included.
describe('chat-first tasks', () => {
  const A = () => path.join(tasksDirOf(dir), 'first-task');
  const B = () => path.join(tasksDirOf(dir), 'second-task');
  let chatId;

  test('a chat that starts task A, then B, then resumes A has task_dirs [A, B] and task_dir A', async () => {
    fake.script('normal-turn');
    const since = ev.mark();
    chatId = await startChat(ui, ev);
    await ev.waitFor(isEventType(chatId, 'result'), 10_000, since);
    // What Claude would run through Bash in this chat (stage.mjs writes <store>/state/<chat id>.json).
    const bound = async (args, taskDir) => {
      const m = ev.mark();
      const r = stage(dir, args, chatId);
      assert.equal(r.code, 0, r.stderr);
      await ev.waitFor((e) => isChat(chatId, 'task')(e) && e.data.taskDir === taskDir, 5000, m);
    };
    await bound(['start', '--title', 'First task'], A());
    assert.deepEqual(sessionOf(chatId).task_dirs, [A()]);
    await bound(['start', '--title', 'Second task'], B());
    assert.deepEqual(sessionOf(chatId).task_dirs, [A(), B()]);
    assert.equal(sessionOf(chatId).task_dir, B());
    // B is finished before the chat goes back to A.
    const mf = path.join(B(), 'manifest.json');
    const m = JSON.parse(readFileSync(mf, 'utf8'));
    for (const st of m.steps) st.status = 'done';
    m.complete = true;
    writeFileSync(mf, JSON.stringify(m, null, 2));
    await bound(['resume', 'first-task'], A());
    assert.deepEqual(sessionOf(chatId).task_dirs, [A(), B()], 're-binding A moves nothing');
    assert.equal(sessionOf(chatId).task_dir, A());
  });

  test('GET /api/chats/<id> returns both tasks in order, the finished one included; GET /api/chats has task_dirs', async () => {
    const r = await api(ui, 'GET', `/api/chats/${chatId}`);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.chat.task_dir, A());
    assert.deepEqual(r.json.chat.task_dirs, [A(), B()]);
    assert.deepEqual(
      r.json.tasks.map((t) => t.dir),
      [A(), B()],
    );
    const [a, b] = r.json.tasks;
    assert.equal(a.slug, 'first-task');
    assert.equal(a.title, 'First task');
    assert.equal(a.type, 'feat');
    assert.equal(a.branch, 'feat/first-task');
    assert.deepEqual(a.steps[0], {
      id: 'understand',
      name: 'Understand',
      status: 'current',
      document: 'brief.md',
    });
    assert.deepEqual(a.answers, {});
    assert.deepEqual(
      a.files.map((f) => f.name),
      [],
      'the manifest is Shipline state, not a document',
    );
    assert.ok(
      b.steps.every((st) => st.status === 'done'),
      'the finished task is listed',
    );
    // The same Task shape as GET /api/tasks, which lists only unfinished tasks.
    const open = (await api(ui, 'GET', '/api/tasks')).json.tasks;
    assert.deepEqual(
      open.find((t) => t.dir === A()),
      a,
    );
    assert.ok(!open.some((t) => t.dir === B()));
    const list = await api(ui, 'GET', '/api/chats');
    assert.deepEqual(list.json.chats.find((c) => c.id === chatId).task_dirs, [A(), B()]);
    await stopChat(ui, ev, chatId);
  });

  test('an old entry without task_dirs reads as [task_dir] (or []); nothing is rewritten', async () => {
    const OLD = '22222222-2222-4222-8222-000000000001';
    const NONE = '22222222-2222-4222-8222-000000000002';
    const file = path.join(uiDir(dir), 'sessions.json');
    const now = new Date().toISOString();
    const list = JSON.parse(readFileSync(file, 'utf8'));
    list.push({
      id: OLD,
      title: 'old',
      created: now,
      last_active: now,
      task_dir: A(),
      status: 'ended',
    });
    list.push({
      id: NONE,
      title: 'none',
      created: now,
      last_active: now,
      task_dir: null,
      status: 'ended',
    });
    writeFileSync(file, JSON.stringify(list));
    const old = await api(ui, 'GET', `/api/chats/${OLD}`);
    assert.deepEqual(old.json.chat.task_dirs, [A()]);
    assert.deepEqual(
      old.json.tasks.map((t) => t.dir),
      [A()],
    );
    const none = await api(ui, 'GET', `/api/chats/${NONE}`);
    assert.deepEqual(none.json.chat.task_dirs, []);
    assert.deepEqual(none.json.tasks, []);
    const chats = (await api(ui, 'GET', '/api/chats')).json.chats;
    assert.deepEqual(chats.find((c) => c.id === OLD).task_dirs, [A()]);
    assert.deepEqual(chats.find((c) => c.id === NONE).task_dirs, []);
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    assert.ok(!('task_dirs' in raw.find((c) => c.id === OLD)), 'normalised on read, not migrated');
  });

  test('a task_dirs entry outside the store, or whose folder is missing or has no manifest, is left out of tasks (with a log line)', async () => {
    const MIXED = '22222222-2222-4222-8222-000000000003';
    // A real task folder copied outside the store, a traversal out of it, a folder that is gone, one with no manifest.
    const outside = path.join(fake.scratch, 'elsewhere', 'first-task');
    mkdirSync(outside, { recursive: true });
    copyFileSync(path.join(A(), 'manifest.json'), path.join(outside, 'manifest.json'));
    const traversal = path.join(tasksDirOf(dir), '..', '..', 'first-task');
    const missing = path.join(tasksDirOf(dir), 'gone-task');
    const empty = path.join(tasksDirOf(dir), 'no-manifest');
    mkdirSync(empty, { recursive: true });
    const file = path.join(uiDir(dir), 'sessions.json');
    const now = new Date().toISOString();
    const list = JSON.parse(readFileSync(file, 'utf8'));
    const dirs = [outside, traversal, missing, empty, A()];
    list.push({
      id: MIXED,
      title: 'mixed',
      created: now,
      last_active: now,
      task_dir: A(),
      task_dirs: dirs,
      status: 'ended',
    });
    writeFileSync(file, JSON.stringify(list));
    try {
      const r = await api(ui, 'GET', `/api/chats/${MIXED}`);
      assert.equal(r.status, 200, r.text);
      assert.deepEqual(r.json.chat.task_dirs, dirs);
      assert.deepEqual(
        r.json.tasks.map((t) => t.dir),
        [A()],
      );
      const logged = readUiLog(dir);
      for (const [event, d] of [
        ['task-outside-store', outside],
        ['task-outside-store', traversal],
        ['task-missing', missing],
        ['task-unreadable', empty],
      ]) {
        assert.ok(
          logged.some((l) => l.event === event && l.dir === d),
          `${event} ${d}`,
        );
      }
    } finally {
      rmSync(empty, { recursive: true, force: true });
    }
  });
});

// 1.0: chat is disabled for a repo set up before 1.0 (its hooks predate the store). In the one-server UI such a repo is
// listed with a card (the same guidance `upgrade` gives) and its per-repo routes answer 409 repo-too-old, so claude is
// never spawned.
describe('a pre-1.0 repo', () => {
  test('POST /api/chats, /message and /continue return 409 repo-too-old; nothing is spawned; no lock is taken', async () => {
    const legacy = makeRepo({ commitInit: true });
    writeFileSync(
      path.join(legacy, '.shipline', 'bin', 'VERSION'),
      JSON.stringify({ package: '0.14.0', interface: 7 }) + '\n',
    );
    // A chat recorded earlier, so /message and /continue get past the 404 for an unknown chat.
    const chatId = '11111111-2222-4333-8444-555555555555';
    const ui2Dir = path.join(storeOf(legacy), 'ui');
    mkdirSync(ui2Dir, { recursive: true });
    const now = new Date().toISOString();
    writeFileSync(
      path.join(ui2Dir, 'sessions.json'),
      JSON.stringify([
        {
          id: chatId,
          title: 'old',
          created: now,
          last_active: now,
          task_dir: null,
          status: 'ended',
        },
      ]),
    );
    const prevHome = process.env.SHIPLINE_HOME;
    const argvFile = fake.script('normal-turn');
    let legacyUi;
    try {
      legacyUi = await startUi(legacy);
      const message =
        'This repo was set up with a pre-1.0 Shipline (0.14.0). Choose Update workflow… on All projects in the Shipline app; task data in ~/.shipline is kept.';
      const listed = (await api(legacyUi, 'GET', '/api/projects')).json.find(
        (x) => x.id === legacyUi.repoId,
      );
      assert.equal(listed.state, 'pre-1.0');
      assert.equal(listed.message, message);
      for (const [p, body] of [
        ['/api/chats', { message: 'hi' }],
        [`/api/chats/${chatId}/message`, { text: 'hi' }],
        [`/api/chats/${chatId}/continue`, {}],
      ]) {
        const r = await api(legacyUi, 'POST', p, { body });
        assert.equal(r.status, 409, `${p}: ${r.text}`);
        assert.equal(r.json.error.code, 'repo-too-old', p);
        assert.equal(r.json.error.message, message, p);
      }
      assert.deepEqual(fake.records(argvFile), [], 'claude was never spawned');
      assert.ok(!existsSync(path.join(ui2Dir, 'lock.json')), 'no lock was taken');
    } finally {
      if (legacyUi) await legacyUi.close();
      process.env.SHIPLINE_HOME = prevHome;
      removeDir(legacy);
    }
  });
});

// Chat input plan (docs/plans/shipline-chat-input.md), B. Images: the message and start-chat routes take
// base64 images, checked on the server, and claude gets one stream-json user message with the image blocks
// first, then the text block (left out when the text is empty).
describe('images', () => {
  const MB = 1024 * 1024;
  const b64 = (bytes, fill = 7) => Buffer.alloc(bytes, fill).toString('base64');
  const img = (media_type, bytes = 16) => ({ media_type, data: b64(bytes) });
  const block = (i) => ({
    type: 'image',
    source: { type: 'base64', media_type: i.media_type, data: i.data },
  });
  const stdinFile = () => process.env.FAKE_CLAUDE_STDIN_OUT;
  const stdinMessages = () =>
    existsSync(stdinFile())
      ? readFileSync(stdinFile(), 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((l) => JSON.parse(l))
      : [];
  let endedId;

  test('a message with images reaches claude as image blocks first, then the text block', async () => {
    const png = img('image/png');
    const jpeg = img('image/jpeg', 32);
    fake.script('normal-turn', {
      FAKE_CLAUDE_STDIN_OUT: path.join(fake.scratch, 'stdin-images.jsonl'),
    });
    const since = ev.mark();
    const r = await api(ui, 'POST', '/api/chats', {
      body: { message: 'What is this?', images: [png, jpeg] },
    });
    assert.equal(r.status, 200, r.text);
    const id = r.json.id;
    try {
      await ev.waitFor(isEventType(id, 'result'), 10_000, since);
      assert.deepEqual(stdinMessages()[0], {
        type: 'user',
        message: {
          role: 'user',
          content: [block(png), block(jpeg), { type: 'text', text: 'What is this?' }],
        },
      });

      // Images only: no text block at all. A 5 MB image makes the body far bigger than the 1 MB default.
      const gif = img('image/gif', 5 * MB);
      const webp = img('image/webp');
      let mark = ev.mark();
      const onlyImages = await api(ui, 'POST', `/api/chats/${id}/message`, {
        body: { text: '', images: [gif, webp] },
      });
      assert.equal(onlyImages.status, 200, onlyImages.text);
      await ev.waitFor(isEventType(id, 'result'), 10_000, mark);
      assert.deepEqual(stdinMessages()[1].message.content, [block(gif), block(webp)]);

      // Text only: unchanged, one text block.
      mark = ev.mark();
      const textOnly = await api(ui, 'POST', `/api/chats/${id}/message`, {
        body: { text: 'plain' },
      });
      assert.equal(textOnly.status, 200, textOnly.text);
      await ev.waitFor(isEventType(id, 'result'), 10_000, mark);
      assert.deepEqual(stdinMessages()[2].message.content, [{ type: 'text', text: 'plain' }]);

      // Image data is never logged.
      assert.ok(
        !readFileSync(path.join(uiDir(dir), 'ui.log'), 'utf8').includes(gif.data.slice(0, 64)),
      );
    } finally {
      delete process.env.FAKE_CLAUDE_STDIN_OUT;
      await stopChat(ui, ev, id);
    }
    endedId = id;
  });

  test('a chat started with images only is titled "Image" and claude gets no text block', async () => {
    const png = img('image/png');
    fake.script('normal-turn', {
      FAKE_CLAUDE_STDIN_OUT: path.join(fake.scratch, 'stdin-image-only.jsonl'),
    });
    const since = ev.mark();
    const r = await api(ui, 'POST', '/api/chats', { body: { message: '', images: [png] } });
    assert.equal(r.status, 200, r.text);
    try {
      await ev.waitFor(isEventType(r.json.id, 'result'), 10_000, since);
      assert.equal(sessionOf(r.json.id).title, 'Image');
      assert.deepEqual(stdinMessages()[0].message.content, [block(png)]);
    } finally {
      delete process.env.FAKE_CLAUDE_STDIN_OUT;
      await stopChat(ui, ev, r.json.id);
    }
  });

  test('400 bad-image: wrong type, over 5 MB, more than 5 images, a data: prefix, not base64', async () => {
    assert.ok(endedId, 'needs the chat from the first images test');
    const png = img('image/png');
    const cases = [
      ['svg', [img('image/svg+xml')]],
      ['bmp', [img('image/bmp')]],
      ['no type', [{ data: png.data }]],
      ['over 5 MB', [img('image/png', 5 * MB + 1)]],
      ['6 images', Array.from({ length: 6 }, () => png)],
      ['data: prefix', [{ media_type: 'image/png', data: `data:image/png;base64,${png.data}` }]],
      ['not base64', [{ media_type: 'image/png', data: 'not base64!' }]],
      ['empty data', [{ media_type: 'image/png', data: '' }]],
      ['not a list', png],
      ['not an object', ['x']],
    ];
    const argvFile = fake.script('normal-turn');
    for (const [what, images] of cases) {
      // On the message route (checked before the chat-ended check) and on start-chat (before anything spawns).
      const m = await api(ui, 'POST', `/api/chats/${endedId}/message`, {
        body: { text: 'hi', images },
      });
      assert.equal(m.status, 400, `message, ${what}: ${m.text}`);
      assert.equal(m.json.error.code, 'bad-image', what);
      const s = await api(ui, 'POST', '/api/chats', { body: { message: 'hi', images } });
      assert.equal(s.status, 400, `start, ${what}: ${s.text}`);
      assert.equal(s.json.error.code, 'bad-image', what);
    }
    assert.deepEqual(fake.records(argvFile), [], 'nothing was spawned');
    assert.equal(existsSync(lockPath(dir)), false);
  });

  test('exactly 5 images of exactly 5 MB pass the checks (the ~33 MB body is accepted on the message route)', async () => {
    const big = Array.from({ length: 5 }, (_, n) => ({
      media_type: 'image/png',
      data: b64(5 * MB, n),
    }));
    const r = await api(ui, 'POST', `/api/chats/${endedId}/message`, {
      body: { text: 'hi', images: big },
    });
    // Past the body limit and the image checks; the chat itself has ended.
    assert.equal(r.status, 409, r.text);
    assert.equal(r.json.error.code, 'chat-ended');
  });

  test('the 40 MB limit holds on the message and start-chat routes; 1 MB stays the limit elsewhere (413)', async () => {
    const over40 = JSON.stringify({ text: 'hi', pad: 'x'.repeat(40 * MB + 1) });
    for (const p of [`/api/chats/${endedId}/message`, '/api/chats']) {
      const r = await api(ui, 'POST', p, { body: over40 });
      assert.equal(r.status, 413, `${p}: ${r.text}`);
      assert.equal(r.json.error.code, 'too-large');
    }
    const under40 = JSON.stringify({ text: 'hi', pad: 'x'.repeat(39 * MB) });
    const ok = await api(ui, 'POST', `/api/chats/${endedId}/message`, { body: under40 });
    assert.equal(ok.status, 409, 'a 39 MB body is read and handled (the chat has ended)');

    const two = JSON.stringify({ command: 'echo hi', pad: 'x'.repeat(2 * MB) });
    for (const p of [
      `/api/chats/${endedId}/stop`,
      `/api/chats/${endedId}/shell`,
      `/api/chats/${endedId}/continue`,
    ]) {
      const r = await api(ui, 'POST', p, { body: two });
      assert.equal(r.status, 413, `${p}: ${r.text}`);
      assert.equal(r.json.error.code, 'too-large');
      assert.match(r.json.error.message, /1 MB/);
    }
  });
});

// Trust plan, E: processes a stopped chat leaves running. POSIX only: on Windows, Stop already takes down the
// whole tree with taskkill /T.
describe(
  'leftover processes after Stop (Trust plan, E)',
  {
    skip:
      process.platform === 'win32' &&
      'POSIX process groups only; on Windows Stop kills the whole tree with taskkill /T, covered by windows.test.mjs "Stop leaves no fake-claude or child process in tasklist"',
  },
  () => {
    const kill = (id) => api(ui, 'POST', `/api/chats/${id}/kill`);
    const isOrphans = (id) => isChat(id, 'orphans');
    const isCleared = (id) => isChat(id, 'orphans-cleared');

    // Starts the hang-orphan script and stops it: claude dies on SIGTERM, its grandchild (which ignores SIGTERM)
    // stays in claude's process group. Returns { id, pgid, child, orphans }.
    async function stopWithOrphan() {
      fake.script('hang-orphan');
      const id = await startChat(ui, ev, 'Start a dev server');
      const since = ev.mark();
      const end = await stopChat(ui, ev, id);
      assert.equal(end.data.kind, 'ended');
      const pgid = fake.runs()[0].pid;
      const child = fake.records().find((r) => r.child).child;
      const orphans = await ev.waitFor(isOrphans(id), 5000, since);
      return { id, pgid, child, orphans };
    }

    test('a grandchild that ignores SIGTERM produces the orphans event with the group id; claude itself is gone', async () => {
      const { id, pgid, child, orphans } = await stopWithOrphan();
      try {
        assert.deepEqual(orphans.data, { chatId: id, kind: 'orphans', pgid, repoId: ui.repoId });
        assert.ok(!pidAlive(pgid), 'claude exited');
        assert.ok(pidAlive(child), 'the grandchild is still running');
        assert.deepEqual(groupPids(pgid), [child]);
      } finally {
        await kill(id);
      }
    });

    test('POST /kill SIGKILLs the group, answers { killed: true } and sends orphans-cleared; a second /kill is 404', async () => {
      const { id, pgid, child } = await stopWithOrphan();
      const since = ev.mark();
      const r = await kill(id);
      assert.equal(r.status, 200, r.text);
      assert.deepEqual(r.json, { killed: true });
      const cleared = await ev.waitFor(isCleared(id), 2000, since);
      assert.deepEqual(cleared.data, { chatId: id, kind: 'orphans-cleared', repoId: ui.repoId });
      await waitUntil(() => !pidAlive(child), 3000);
      assert.deepEqual(groupPids(pgid), []);
      const again = await kill(id);
      assert.equal(again.status, 404, again.text);
      assert.equal(again.json.error.code, 'not-found');
    });

    test('a group that empties by itself clears the notice (orphans-cleared), and /kill is then 404', async () => {
      const { id, child } = await stopWithOrphan();
      const since = ev.mark();
      process.kill(child, 'SIGKILL');
      const cleared = await ev.waitFor(isCleared(id), 5000, since); // the poll runs every 2 s
      assert.deepEqual(cleared.data, { chatId: id, kind: 'orphans-cleared', repoId: ui.repoId });
      assert.equal((await kill(id)).status, 404);
    });

    test('a Stop that leaves nothing running sends no orphans event, and /kill is 404', async () => {
      fake.script('hang'); // its grandchild dies on SIGTERM
      const id = await startChat(ui, ev);
      const since = ev.mark();
      await stopChat(ui, ev, id);
      const child = fake.records().find((r) => r.child).child;
      await waitUntil(() => !pidAlive(child), 3000);
      await sleep(800); // past the ~400 ms check after the exit
      assert.ok(!ev.events.slice(since).some(isOrphans(id)), 'no orphans event');
      const r = await kill(id);
      assert.equal(r.status, 404, r.text);
      assert.equal(r.json.error.code, 'not-found');
    });

    test('/kill on an unknown chat is 404', async () => {
      const r = await kill('00000000-0000-4000-8000-00000000abcd');
      assert.equal(r.status, 404);
      assert.equal(r.json.error.code, 'not-found');
    });
  },
);

// ---------- Chat reliability plan (docs/plans/shipline-chat-reliability.md) ----------

// Paths from claude's own output compared with the repo: Windows paths are case-insensitive.
const samePath = (a, b) =>
  process.platform === 'win32'
    ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase()
    : path.resolve(a) === path.resolve(b);

describe('chat reliability: reminders, trust, commands (2026-11-05 captures)', () => {
  let id;
  let since;

  // Another server in this process may have pointed the (process-wide) log at its own repo; point it back.
  before(() => initLog(dir));

  test('a hook reminder (system/informational) is forwarded with a reminder notice, prefix stripped', async () => {
    fake.release(); // reliability.jsonl waits for the release before system/init
    fake.script('reliability');
    since = ev.mark();
    id = await startChat(ui, ev);
    await ev.waitFor(isEventType(id, 'result'), 10_000, since);
    const info = ev.events.slice(since).find(isEventType(id, 'system', 'informational'));
    assert.ok(info, 'the informational event is forwarded');
    assert.equal(info.data.notices.length, 1);
    assert.equal(info.data.notices[0].kind, 'reminder');
    assert.match(info.data.notices[0].text, /^Shipline reminder: /);
    assert.ok(
      !ev.events
        .slice(since)
        .some((e) => e.type === 'banner' && ['fail-open', 'lost-task'].includes(e.data.kind)),
    );
  });

  test('the trust warning on stderr (printed twice) gives one trust banner, with the path from projects["…"]', async () => {
    const banner = await ev.waitFor(
      (e) => e.type === 'banner' && e.data.kind === 'trust',
      5000,
      since,
    );
    assert.equal(banner.data.id, 'trust');
    assert.ok(samePath(banner.data.path, dir), `${banner.data.path} is the repo`);
    assert.match(
      banner.data.text,
      /ignores this repo's Shipline permission rules until the repo is trusted/,
    );
    await sleep(200);
    assert.equal(
      ev.events.slice(since).filter((e) => e.type === 'banner' && e.data.kind === 'trust').length,
      1,
    );
    const logged = readUiLog(dir).filter((l) => l.event === 'trust-needed' && l.chatId === id);
    assert.equal(logged.length, 1, 'once per chat');
    assert.ok(samePath(logged[0].path, dir));
  });

  test("GET /api/chat/commands?chat=<id> merges that chat's slash_commands, minus terminal, namespaced and interactive-only ones", async () => {
    const plain = await api(ui, 'GET', '/api/chat/commands');
    assert.equal(plain.status, 200, plain.text);
    const merged = await api(ui, 'GET', `/api/chat/commands?chat=${id}`);
    assert.equal(merged.status, 200, merged.text);
    const names = (r) => r.json.commands.map((c) => c.name);
    const m = Object.fromEntries(merged.json.commands.map((c) => [c.name, c]));
    for (const n of ['review', 'security-review']) {
      assert.ok(!names(plain).includes(n), `${n} is not listed without ?chat=`);
      assert.deepEqual(m[n], { name: n, description: '', source: 'builtin', kind: 'command' });
    }
    for (const n of [
      'doctor',
      'color',
      'focus',
      'reload-plugins',
      'example-plugin:deploy',
      'help',
      'status',
    ])
      assert.ok(!(n in m), `${n} is left out`);
    assert.equal(
      m.context.description,
      'Show context usage',
      'a verified built-in keeps its description',
    );
    assert.equal(
      names(merged).filter((n) => n === 'shipline-workflow').length,
      1,
      'no duplicate of a listed name',
    );
    assert.equal(new Set(names(merged)).size, names(merged).length);
    const unknown = await api(
      ui,
      'GET',
      '/api/chat/commands?chat=00000000-0000-4000-8000-00000000beef',
    );
    assert.deepEqual(names(unknown), names(plain), 'an unknown chat adds nothing');
  });

  test('GET /api/chats/<id> reports no ticket or Jira status any more (the tracker notice is gone)', async () => {
    const r = await api(ui, 'GET', `/api/chats/${id}`);
    assert.equal(r.status, 200, r.text);
    assert.ok(!('ticket' in r.json) && !('jira' in r.json));
    await stopChat(ui, ev, id);
    assert.ok(!('ticket' in (await api(ui, 'GET', `/api/chats/${id}`)).json));
  });
});

describe('chat controls: model, effort, permission mode, context', () => {
  const controlsFile = () => path.join(uiDir(dir), 'controls.json');
  const controlsOut = () =>
    path.join(fake.scratch, `controls-${Date.now()}-${Math.random().toString(36).slice(2)}.jsonl`);
  const readControlOut = (f) =>
    existsSync(f)
      ? readFileSync(f, 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((l) => JSON.parse(l))
      : [];
  const subtypes = (f) => readControlOut(f).map((r) => r.request.subtype);
  const setControls = (body) => api(ui, 'POST', '/api/chat/controls', { body });
  const isControls =
    (cid, pred = () => true) =>
    (e) =>
      isChat(cid, 'controls')(e) && pred(e.data);
  const isContext = (cid) => isChat(cid, 'context');
  const flagsOf = (argv) => {
    const out = {};
    for (const f of ['--model', '--effort', '--permission-mode'])
      if (argv.includes(f)) out[f] = argv[argv.indexOf(f) + 1];
    return out;
  };

  before(() => {
    initLog(dir); // see the reliability describe
    rmSync(controlsFile(), { force: true });
    fake.release();
  });
  after(() => {
    rmSync(controlsFile(), { force: true });
    fake.unrelease();
  });

  let idle; // a running chat with its first turn done
  let idleOut;

  test('a new chat starts with the Settings defaults as flags; start-up sends initialize then get_settings, and keeps only models[] and applied.*', async () => {
    idleOut = controlsOut();
    fake.script('controls-turn', { FAKE_CLAUDE_CONTROL_OUT: idleOut });
    const since = ev.mark();
    idle = await startChat(ui, ev);
    await ev.waitFor(isEventType(idle, 'result'), 10_000, since);
    const ctx = await ev.waitFor(isContext(idle), 10_000, since);

    assert.deepEqual(
      flagsOf(fake.runs()[0].argv),
      { '--model': 'opus', '--effort': 'high', '--permission-mode': 'auto' },
      'nothing picked: the Settings defaults (Opus, High, Auto) apply',
    );
    const reqs = readControlOut(idleOut);
    assert.deepEqual(
      reqs.slice(0, 2).map((r) => r.request),
      [{ subtype: 'initialize' }, { subtype: 'get_settings' }],
    );
    assert.ok(
      reqs.every((r) => /^shipline-\d+$/.test(r.request_id)),
      'every request_id is shipline-<n>',
    );
    assert.equal(new Set(reqs.map((r) => r.request_id)).size, reqs.length);
    assert.ok(
      reqs.slice(0, 2).every((r) => r.results === 0),
      'sent before the first turn ended',
    );

    // context: after the result, the listed fields only, top 5 categories by tokens.
    assert.ok(
      reqs.some((r) => r.request.subtype === 'get_context_usage' && r.results === 1),
      'get_context_usage after the result',
    );
    assert.deepEqual(Object.keys(ctx.data.context).sort(), [
      'autoCompactThreshold',
      'categories',
      'isAutoCompactEnabled',
      'maxTokens',
      'percentage',
      'totalTokens',
    ]);
    assert.equal(ctx.data.context.totalTokens, 20614);
    assert.equal(ctx.data.context.autoCompactThreshold, 967000);
    assert.equal(ctx.data.context.maxTokens, 1000000);
    assert.equal(ctx.data.context.isAutoCompactEnabled, true);
    assert.deepEqual(
      ctx.data.context.categories.map((c) => c.name),
      ['System tools', 'System prompt', 'Messages', 'MCP tools', 'Memory files'],
    );
    assert.ok(ctx.data.context.categories.every((c) => Object.keys(c).join() === 'name,tokens'));

    // controls: effort from get_settings.applied, mode from initialize (the mode claude started in), models cached.
    const c = await api(ui, 'GET', `/api/chat/controls?chat=${idle}`);
    assert.equal(c.status, 200, c.text);
    assert.equal(c.json.effort, 'high');
    assert.equal(c.json.permissionMode, 'auto');
    assert.equal(c.json.note, null);
    assert.equal(c.json.pending, null);
    assert.equal(c.json.context.totalTokens, 20614);
    assert.deepEqual(
      c.json.models.map((m) => m.value),
      ['default', 'opus', 'sonnet', 'haiku'],
    );
    const saved = JSON.parse(readFileSync(controlsFile(), 'utf8'));
    assert.deepEqual(
      saved.models.map((m) => m.value),
      ['default', 'opus', 'sonnet', 'haiku'],
    );
    assert.ok(!('isDefault' in saved.models[0]), 'only the listed model fields are kept');
    assert.equal(saved.model, undefined, 'nothing picked, nothing remembered');

    // initialize's account and get_settings' merged settings never leave the server.
    const everything = [
      readFileSync(path.join(uiDir(dir), 'ui.log'), 'utf8'),
      readFileSync(controlsFile(), 'utf8'),
      readFileSync(path.join(uiDir(dir), 'sessions.json'), 'utf8'),
      JSON.stringify(ev.events.slice(since)),
      c.text,
    ].join('\n');
    for (const secret of ['dev@example.com', 'Example Org', 'do-not-forward', 'SECRET_TOKEN'])
      assert.ok(!everything.includes(secret), `${secret} is never stored, logged or forwarded`);
  });

  test('control_response lines are not forwarded as chat events and never log unknown-event-type', () => {
    assert.ok(
      !ev.events.some(
        (e) =>
          e.type === 'chat' && e.data.kind === 'event' && e.data.event.type === 'control_response',
      ),
    );
    assert.ok(
      !readUiLog(dir).some(
        (l) => l.event === 'unknown-event-type' && l.type === 'control_response',
      ),
    );
  });

  test('idle chat: a pick is sent now (set_model, set_permission_mode, apply_flag_settings) and kept on the chat only', async () => {
    let since = ev.mark();
    const r = await setControls({ chat: idle, model: 'sonnet' });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.applied, 'now');
    assert.equal(r.json.controls.model, 'sonnet');
    await ev.waitFor(
      isControls(idle, (d) => d.controls.model === 'sonnet' && d.pending === null && !d.error),
      5000,
      since,
    );
    await ev.waitFor(isContext(idle), 5000, since); // a fresh reading after a successful set_model
    let reqs = readControlOut(idleOut);
    const setModel = reqs.find((x) => x.request.subtype === 'set_model');
    assert.deepEqual(setModel.request, { subtype: 'set_model', model: 'sonnet' });
    assert.ok(
      reqs.indexOf(setModel) < reqs.findLastIndex((x) => x.request.subtype === 'get_context_usage'),
    );

    since = ev.mark();
    assert.equal((await setControls({ chat: idle, permissionMode: 'plan' })).json.applied, 'now');
    await ev.waitFor(
      isControls(idle, (d) => d.controls.permissionMode === 'plan'),
      5000,
      since,
    );
    assert.equal((await setControls({ chat: idle, effort: 'low' })).json.applied, 'now');
    await ev.waitFor(
      isControls(idle, (d) => d.controls.effort === 'low'),
      5000,
      since,
    );
    assert.equal((await setControls({ chat: idle, permissionMode: 'manual' })).json.applied, 'now');
    await ev.waitFor(
      isControls(idle, (d) => d.controls.permissionMode === 'manual'),
      5000,
      since,
    );
    reqs = readControlOut(idleOut);
    assert.deepEqual(
      reqs.filter((x) => x.request.subtype === 'set_permission_mode').map((x) => x.request.mode),
      ['plan', 'default'],
      'manual is "default" in control messages',
    );
    assert.deepEqual(reqs.find((x) => x.request.subtype === 'apply_flag_settings').request, {
      subtype: 'apply_flag_settings',
      settings: { effortLevel: 'low' },
    });
    assert.ok(!reqs.some((x) => x.request.subtype === 'set_effort'), 'set_effort is unsupported');

    // The chat keeps working, and the picks are on its sessions.json entry; the repo remembers none of them.
    const m = ev.mark();
    assert.equal(
      (await api(ui, 'POST', `/api/chats/${idle}/message`, { body: { text: 'next' } })).status,
      200,
    );
    await ev.waitFor(isEventType(idle, 'result'), 10_000, m);
    assert.deepEqual(sessionOf(idle).controls, {
      model: 'sonnet',
      effort: 'low',
      permissionMode: 'manual',
    });
    const saved = JSON.parse(readFileSync(controlsFile(), 'utf8'));
    assert.deepEqual(
      [saved.model, saved.effort, saved.permissionMode],
      [undefined, undefined, undefined],
    );
    const c = (await api(ui, 'GET', `/api/chat/controls?chat=${idle}`)).json;
    assert.deepEqual(
      [c.model, c.effort, c.permissionMode, c.pending],
      ['sonnet', 'low', 'manual', null],
    );
    await stopChat(ui, ev, idle);
  });

  const setDefaults = (chatDefaults) =>
    api(ui, 'POST', '/api/preferences', { body: { chatDefaults } });

  test('a new chat starts with the Settings defaults as separate argv flags', async () => {
    assert.equal(
      (await setDefaults({ model: 'sonnet', effort: 'low', permissionMode: 'manual' })).status,
      200,
    );
    const d = await api(ui, 'GET', '/api/chat/controls');
    assert.deepEqual(
      [d.json.model, d.json.effort, d.json.permissionMode, d.json.context, d.json.pending],
      ['sonnet', 'low', 'manual', null, null],
    );
    fake.script('controls-turn', { FAKE_CLAUDE_CONTROL_OUT: controlsOut() });
    const since = ev.mark();
    const cid = await startChat(ui, ev);
    try {
      await ev.waitFor(isEventType(cid, 'result'), 10_000, since);
      const argv = fake.runs()[0].argv;
      assert.deepEqual(argv.slice(-8, -2), [
        '--model',
        'sonnet',
        '--effort',
        'low',
        '--permission-mode',
        'manual',
      ]);
      // system/init reports the resolved id and "default"; the controls show the picker's values.
      const c = (await api(ui, 'GET', `/api/chat/controls?chat=${cid}`)).json;
      assert.deepEqual([c.model, c.effort, c.permissionMode], ['sonnet', 'low', 'manual']);
      assert.deepEqual(sessionOf(cid).controls, {
        model: 'sonnet',
        effort: 'low',
        permissionMode: 'manual',
      });
    } finally {
      await stopChat(ui, ev, cid);
      await setDefaults({ model: 'opus', effort: 'high', permissionMode: 'auto' });
    }
  });

  test("POST /api/chats takes the New chat screen's picks as `controls` (the Settings defaults fill the rest); bad ones are 400", async () => {
    const bad = await api(ui, 'POST', '/api/chats', {
      body: { message: 'x', controls: { effort: 'extreme' } },
    });
    assert.equal(bad.status, 400, bad.text);
    assert.equal(bad.json.error.code, 'bad-control');
    fake.script('controls-turn', { FAKE_CLAUDE_CONTROL_OUT: controlsOut() });
    const since = ev.mark();
    const r = await api(ui, 'POST', '/api/chats', {
      body: { message: 'go', controls: { model: 'sonnet', effort: 'low' } },
    });
    assert.equal(r.status, 200, r.text);
    try {
      await ev.waitFor(isEventType(r.json.id, 'result'), 10_000, since);
      assert.deepEqual(flagsOf(fake.runs()[0].argv), {
        '--model': 'sonnet',
        '--effort': 'low',
        '--permission-mode': 'auto',
      });
      assert.deepEqual(sessionOf(r.json.id).controls, {
        model: 'sonnet',
        effort: 'low',
        permissionMode: 'auto',
      });
    } finally {
      await stopChat(ui, ev, r.json.id);
    }
  });

  test('a picked alias that shares its resolved id with another (opus and default) stays as picked after system/init', async () => {
    assert.equal((await setControls({ model: 'opus' })).json.applied, 'next-start');
    fake.script('controls-turn');
    const since = ev.mark();
    const cid = await startChat(ui, ev);
    try {
      const init = await ev.waitFor(isEventType(cid, 'system', 'init'), 10_000, since);
      assert.equal(
        init.data.event.model,
        'claude-opus-5-5',
        'init reports the resolved id, which default also resolves to',
      );
      await ev.waitFor(isEventType(cid, 'result'), 10_000, since);
      assert.equal((await api(ui, 'GET', `/api/chat/controls?chat=${cid}`)).json.model, 'opus');
      assert.ok(
        !ev.events.slice(since).some(isControls(cid, (d) => d.controls.model === 'default')),
        'never shown as Default',
      );
    } finally {
      await stopChat(ui, ev, cid);
      await setControls({ model: 'sonnet' });
    }
  });

  test('busy chat: picks wait for the result (last value of each wins), then are sent; pending is mirrored to sessions.json', async () => {
    fake.unrelease();
    const out = controlsOut();
    fake.script('controls-turn', { FAKE_CLAUDE_CONTROL_OUT: out });
    const since = ev.mark();
    const cid = await startChat(ui, ev);
    try {
      let r = await setControls({ chat: cid, model: 'haiku' });
      assert.equal(r.status, 200, r.text);
      assert.equal(r.json.applied, 'after-turn');
      await ev.waitFor(
        isControls(cid, (d) => d.pending && d.pending.model === 'haiku'),
        5000,
        since,
      );
      r = await setControls({ chat: cid, model: 'opus', effort: 'max' });
      assert.equal(r.json.applied, 'after-turn');
      const c = (await api(ui, 'GET', `/api/chat/controls?chat=${cid}`)).json;
      assert.deepEqual(c.pending, { model: 'opus', effort: 'max' });
      assert.deepEqual(sessionOf(cid).controls.pending, { model: 'opus', effort: 'max' });
      await sleep(300);
      assert.ok(
        !subtypes(out).some((s) => s === 'set_model' || s === 'apply_flag_settings'),
        'nothing is sent mid-turn',
      );

      const m = ev.mark();
      fake.release();
      await ev.waitFor(isEventType(cid, 'result'), 10_000, m);
      await ev.waitFor(
        isControls(
          cid,
          (d) => d.controls.model === 'opus' && d.controls.effort === 'max' && d.pending === null,
        ),
        5000,
        m,
      );
      const reqs = readControlOut(out);
      const sent = reqs.filter((x) =>
        ['set_model', 'apply_flag_settings'].includes(x.request.subtype),
      );
      assert.deepEqual(
        sent.map((x) => x.request),
        [
          { subtype: 'set_model', model: 'opus' },
          { subtype: 'apply_flag_settings', settings: { effortLevel: 'max' } },
        ],
      );
      assert.ok(
        sent.every((x) => x.results === 1),
        "sent after the turn's result",
      );
      assert.equal((await api(ui, 'GET', `/api/chat/controls?chat=${cid}`)).json.pending, null);
      const entry = sessionOf(cid).controls;
      assert.equal(entry.pending, undefined);
      assert.deepEqual([entry.model, entry.effort], ['opus', 'max']);
    } finally {
      await stopChat(ui, ev, cid);
    }
  });

  test('ended chat: a pick (and a pending one left by a stop mid-turn) is passed as flags when the chat continues', async () => {
    fake.unrelease();
    fake.script('controls-turn');
    const cid = await startChat(ui, ev);
    // Picked during the turn, then the chat stops before the result: the pick stays pending on the entry.
    assert.equal(
      (await setControls({ chat: cid, permissionMode: 'acceptEdits' })).json.applied,
      'after-turn',
    );
    await stopChat(ui, ev, cid);
    assert.deepEqual(sessionOf(cid).controls.pending, { permissionMode: 'acceptEdits' });
    const pend = (await api(ui, 'GET', `/api/chat/controls?chat=${cid}`)).json;
    assert.deepEqual(pend.pending, { permissionMode: 'acceptEdits' });

    const r = await setControls({ chat: cid, model: 'haiku' });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.applied, 'next-start');
    assert.equal(r.json.controls.model, 'haiku');
    assert.equal(sessionOf(cid).controls.model, 'haiku');

    fake.release();
    fake.script('controls-turn');
    const since = ev.mark();
    assert.equal((await api(ui, 'POST', `/api/chats/${cid}/continue`)).status, 200);
    try {
      assert.equal(
        (await api(ui, 'POST', `/api/chats/${cid}/message`, { body: { text: 'go on' } })).status,
        200,
      );
      await ev.waitFor(isEventType(cid, 'result'), 10_000, since);
      const flags = flagsOf(fake.runs()[0].argv);
      assert.equal(flags['--model'], 'haiku');
      assert.equal(
        flags['--permission-mode'],
        'acceptEdits',
        'the pending pick is merged in at continue',
      );
      assert.ok(fake.runs()[0].argv.includes('--resume'));
      const entry = sessionOf(cid).controls;
      assert.equal(entry.pending, undefined);
      assert.equal(entry.permissionMode, 'acceptEdits');
    } finally {
      await stopChat(ui, ev, cid);
    }
  });

  test('system/status (Claude changing the mode itself) emits controls with the new mode', async () => {
    fake.script('status-change');
    const since = ev.mark();
    const cid = await startChat(ui, ev);
    try {
      const e = await ev.waitFor(
        isControls(cid, (d) => d.controls.permissionMode === 'acceptEdits'),
        10_000,
        since,
      );
      assert.equal(e.data.chatId, cid);
      await ev.waitFor(isEventType(cid, 'result'), 10_000, since);
      assert.equal(
        (await api(ui, 'GET', `/api/chat/controls?chat=${cid}`)).json.permissionMode,
        'acceptEdits',
      );
    } finally {
      await stopChat(ui, ev, cid);
    }
  });

  test('an error response reverts the value and sends the error for the toast', async () => {
    fake.script('controls-turn', { FAKE_CLAUDE_CONTROL_FAIL: 'set_model' });
    const since = ev.mark();
    const cid = await startChat(ui, ev);
    try {
      await ev.waitFor(isEventType(cid, 'result'), 10_000, since);
      const before = (await api(ui, 'GET', `/api/chat/controls?chat=${cid}`)).json.model;
      const m = ev.mark();
      assert.equal((await setControls({ chat: cid, model: 'opus' })).json.applied, 'now');
      const e = await ev.waitFor(
        isControls(cid, (d) => d.error),
        5000,
        m,
      );
      assert.match(e.data.error, /^Couldn't change model: Fake failure for set_model/);
      assert.equal(e.data.controls.model, before);
      assert.equal((await api(ui, 'GET', `/api/chat/controls?chat=${cid}`)).json.model, before);
    } finally {
      await stopChat(ui, ev, cid);
    }
  });

  test(
    'no response within 10 s reverts the value; the chat refuses messages while the change is in flight',
    { timeout: 30_000 },
    async () => {
      fake.script('controls-turn', { FAKE_CLAUDE_CONTROL_SILENT: 'set_permission_mode' });
      const since = ev.mark();
      const cid = await startChat(ui, ev);
      try {
        await ev.waitFor(isEventType(cid, 'result'), 10_000, since);
        const before = (await api(ui, 'GET', `/api/chat/controls?chat=${cid}`)).json.permissionMode;
        const m = ev.mark();
        assert.equal(
          (await setControls({ chat: cid, permissionMode: 'plan' })).json.applied,
          'now',
        );
        const busy = await api(ui, 'POST', `/api/chats/${cid}/message`, { body: { text: 'hi' } });
        assert.equal(busy.status, 409);
        assert.equal(busy.json.error.code, 'busy');
        const e = await ev.waitFor(
          isControls(cid, (d) => d.error),
          15_000,
          m,
        );
        assert.match(
          e.data.error,
          /^Couldn't change mode: No answer from Claude within 10 seconds/,
        );
        assert.equal(e.data.controls.permissionMode, before);
      } finally {
        await stopChat(ui, ev, cid);
      }
    },
  );

  test('POST /api/chat/controls without a chat remembers nothing; bad values are 400 bad-control', async () => {
    const r = await setControls({ effort: 'medium' });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.applied, 'next-start');
    assert.equal(r.json.controls.effort, 'medium');
    assert.equal(
      JSON.parse(readFileSync(controlsFile(), 'utf8')).effort,
      undefined,
      "the repo no longer remembers picks; the next chat starts with Settings' defaults",
    );
    const d = await api(ui, 'GET', '/api/chat/controls');
    assert.equal(d.json.effort, 'high');
    for (const body of [
      { model: 'opus; rm -rf /' },
      { model: '$(whoami)' },
      { effort: 'extreme' },
      { permissionMode: 'bypassPermissions' },
      { permissionMode: 'dontAsk' },
      { permissionMode: 'default' },
      {},
    ]) {
      const x = await setControls(body);
      assert.equal(x.status, 400, JSON.stringify(body));
      assert.equal(x.json.error.code, 'bad-control');
    }
    const unknown = await setControls({
      chat: '00000000-0000-4000-8000-00000000cafe',
      effort: 'low',
    });
    assert.equal(unknown.status, 404);
  });
});

// ---------- chat reliability (C1.1 - C1.5, C1.9): the ordered log, catch-up, echo, cancelled tools, interrupt, queue ----------

const entriesOf = (e) => e.data.entries || [];
const page = (id, q = '') => api(ui, 'GET', `/api/chats/${id}${q}`);
const events = (id, q) => api(ui, 'GET', `/api/chats/${id}/events?${q}`);
const userTexts = (entries) => entries.filter((e) => e.type === 'user').map((e) => e.text);
const sendMessage = (id, text, extra = {}) =>
  api(ui, 'POST', `/api/chats/${id}/message`, { body: { text, ...extra } });
const isUserEcho = (id, text) => (e) => isChat(id, 'user')(e) && entriesOf(e)[0].text === text;

describe('chat log over the API (C1.1, C1.2)', () => {
  test('a message sent from any tab is echoed to every tab, in order; repeated identical messages all stay', async () => {
    fake.unrelease();
    fake.script('busy-turn');
    const tabB = await openEvents(ui);
    const id = await startChat(ui, ev, 'go');
    try {
      const first = await tabB.waitFor(isUserEcho(id, 'go'), 5000);
      assert.deepEqual(
        entriesOf(first).map((e) => [e.type, e.text, e.from, e.pos]),
        [['user', 'go', 'composer', 1]],
      );
      assert.ok(entriesOf(first)[0].ver >= 1);
      fake.release();
      await ev.waitFor(isEventType(id, 'result'), 10_000);
      for (let i = 0; i < 2; i++) {
        const markA = ev.mark();
        const markB = tabB.mark();
        assert.equal((await sendMessage(id, 'yes')).status, 200);
        const a = await ev.waitFor(isUserEcho(id, 'yes'), 5000, markA);
        const b = await tabB.waitFor(isUserEcho(id, 'yes'), 5000, markB);
        assert.deepEqual(entriesOf(a), entriesOf(b), 'the same entry reaches both tabs');
        await ev.waitFor(isEventType(id, 'result'), 10_000, markA);
      }
      const r = await page(id);
      assert.deepEqual(userTexts(r.json.entries), ['go', 'yes', 'yes']);
      const order = r.json.entries.map((e) => `${e.type}:${e.text ?? ''}`);
      assert.deepEqual(
        order.filter((o) => o.startsWith('user') || o.startsWith('text')),
        [
          'user:go',
          'text:Working on it.',
          'user:yes',
          'text:echo: yes',
          'user:yes',
          'text:echo: yes',
        ],
      );
      const pos = r.json.entries.map((e) => e.pos);
      assert.deepEqual(
        pos,
        pos.map((_, i) => pos[0] + i),
        'pos is 1-based and contiguous',
      );
      assert.equal(r.json.version, r.json.entries[r.json.entries.length - 1].ver);
    } finally {
      tabB.close();
      fake.unrelease();
      await stopChat(ui, ev, id);
    }
  });

  test('live events carry the epoch and entries; the SSE id is <repo>:<chat>:<epoch>:<version>', async () => {
    fake.unrelease();
    fake.script('log-grow');
    const since = ev.mark();
    const id = await startChat(ui, ev);
    try {
      const delta = await ev.waitFor(
        (e) => isChat(id, 'event')(e) && entriesOf(e).some((x) => x.delta === 'Hel'),
        5000,
        since,
      );
      const epoch = (await page(id)).json.epoch;
      assert.equal(delta.data.epoch, epoch);
      const last = entriesOf(delta).at(-1);
      assert.equal(delta.id, `${ui.repoId}:${id}:${epoch}:${last.ver}`);
      assert.deepEqual(Object.keys(last).sort(), ['delta', 'pos', 'type', 'ver']);
      // The raw event is still there for existing readers.
      assert.equal(delta.data.event.type, 'stream_event');
    } finally {
      fake.release();
      await ev.waitFor(isEventType(id, 'result'), 10_000, since);
      fake.unrelease();
      await stopChat(ui, ev, id);
    }
  });

  test('catch-up: since=<version> returns created and updated entries (a block that grew comes back in full); busy, ended and prompts come from the server', async () => {
    fake.unrelease();
    fake.script('log-grow');
    const since = ev.mark();
    const id = await startChat(ui, ev);
    try {
      await ev.waitFor(
        (e) => isChat(id, 'event')(e) && entriesOf(e).some((x) => x.delta === 'Hel'),
        5000,
        since,
      );
      const p = await page(id);
      const growing = p.json.entries.find((e) => e.type === 'text');
      assert.deepEqual([growing.text, growing.streaming], ['Hel', true]);
      fake.release();
      await ev.waitFor(isEventType(id, 'result'), 10_000, since);
      const c = await events(id, `since=${p.json.version}&epoch=${p.json.epoch}`);
      assert.equal(c.status, 200, c.text);
      const byType = Object.fromEntries(c.json.entries.map((e) => [e.type, e]));
      assert.equal(byType.text.pos, growing.pos, 'the same entry, updated');
      assert.equal(byType.text.text, 'Hello there.', 'full current content, not a delta');
      assert.equal('streaming' in byType.text, false);
      assert.ok(byType.text.ver > p.json.version);
      assert.equal(byType.tool_use.id, 'toolu_open1');
      assert.ok(byType.result && byType.tools_cancelled);
      assert.deepEqual(byType.tools_cancelled.ids, ['toolu_open1']);
      assert.ok(c.json.entries.every((e) => e.ver > p.json.version));
      assert.deepEqual(
        [c.json.busy, c.json.ended, c.json.prompts, c.json.queue],
        [false, false, [], null],
      );
      assert.equal(c.json.version, (await page(id)).json.version);
      // Up to date: nothing, same version.
      const none = await events(id, `since=${c.json.version}&epoch=${p.json.epoch}`);
      assert.deepEqual(none.json.entries, []);
    } finally {
      fake.unrelease();
      await stopChat(ui, ev, id);
    }
  });

  test('catch-up: another epoch, or a version ahead of the log, is 410 gap', async () => {
    fake.script('normal-turn');
    const since = ev.mark();
    const id = await startChat(ui, ev);
    try {
      await ev.waitFor(isEventType(id, 'result'), 10_000, since);
      const p = (await page(id)).json;
      for (const q of [
        `since=${p.version}&epoch=0000000000aa`,
        `since=${p.version}`,
        `since=${p.version + 1}&epoch=${p.epoch}`,
      ]) {
        const r = await events(id, q);
        assert.equal(r.status, 410, q);
        assert.equal(r.json.error.code, 'gap', q);
      }
      assert.equal((await events(id, `since=abc&epoch=${p.epoch}`)).status, 400);
      assert.equal((await events(id, `since=-1&epoch=${p.epoch}`)).status, 400);
      assert.equal((await events(id, `epoch=${p.epoch}`)).status, 400);
    } finally {
      await stopChat(ui, ev, id);
    }
  });

  test('a resumed chat: history and live overlap by uuid only; the log is rebuilt (new epoch) and an old catch-up is a gap', async () => {
    const id = '5e5e5e5e-0000-4000-8000-000000000001';
    const projectDir = path.join(fake.claudeConfig, 'projects', dir.replace(/[^a-zA-Z0-9]/g, '-'));
    mkdirSync(projectDir, { recursive: true });
    writeFileSync(
      path.join(projectDir, `${id}.jsonl`),
      [
        { type: 'user', uuid: 't-1', message: { role: 'user', content: 'earlier question' } },
        {
          type: 'assistant',
          uuid: 'ev-o1',
          message: { role: 'assistant', content: [{ type: 'text', text: 'Already in history' }] },
        },
      ]
        .map((l) => JSON.stringify(l))
        .join('\n') + '\n',
    );
    process.env.SHIPLINE_HOME = ui.home;
    addChat(dir, {
      id,
      title: 'old',
      created: '2026-11-01T00:00:00.000Z',
      last_active: '2026-11-01T00:00:00.000Z',
      task_dir: null,
      status: 'ended',
    });
    const before = (await page(id)).json;
    assert.deepEqual(
      before.entries.map((e) => e.text),
      ['earlier question', 'Already in history'],
    );
    fake.script('overlap-turn');
    const since = ev.mark();
    assert.equal((await api(ui, 'POST', `/api/chats/${id}/continue`)).status, 200);
    try {
      assert.equal((await sendMessage(id, 'again')).status, 200);
      await ev.waitFor(isEventType(id, 'result'), 10_000, since);
      const after = (await page(id)).json;
      assert.notEqual(after.epoch, before.epoch);
      assert.deepEqual(
        after.entries.filter((e) => e.type === 'user' || e.type === 'text').map((e) => e.text),
        ['earlier question', 'Already in history', 'again', 'New reply', 'No uuid, never deduped'],
      );
      assert.equal((await events(id, `since=${before.version}&epoch=${before.epoch}`)).status, 410);
    } finally {
      await stopChat(ui, ev, id);
    }
  });

  test('a message with images: the echo carries refs, the image route serves them, the page keeps them', async () => {
    fake.script('normal-turn');
    const since = ev.mark();
    const id = await startChat(ui, ev);
    try {
      await ev.waitFor(isEventType(id, 'result'), 10_000, since);
      const m = ev.mark();
      const png = { media_type: 'image/png', data: 'iVBORw0KGgo=' };
      assert.equal(
        (
          await sendMessage(id, 'look', {
            images: [png, { media_type: 'image/gif', data: 'R0lGODlhAQABAA==' }],
          })
        ).status,
        200,
      );
      const echo = await ev.waitFor(isUserEcho(id, 'look'), 5000, m);
      const entry = entriesOf(echo)[0];
      assert.deepEqual(entry.images, [`l:${entry.pos}:0`, `l:${entry.pos}:1`]);
      assert.equal(
        JSON.stringify(echo.data).includes(png.data),
        false,
        'image data is never broadcast',
      );
      const img = await api(
        ui,
        'GET',
        `/api/chats/${id}/images/${encodeURIComponent(entry.images[0])}`,
      );
      assert.deepEqual(img.json, png);
      const p = (await page(id)).json;
      assert.deepEqual(p.entries.find((e) => e.text === 'look').images, entry.images);
      await ev.waitFor(isEventType(id, 'result'), 10_000, m);
    } finally {
      await stopChat(ui, ev, id);
    }
  });
});

describe('minimap anchors and the chat total (plan B)', () => {
  test('GET anchors lists every user message with its timeline id, a 3-line label and a time; the page carries activeMs', async () => {
    fake.script('normal-turn');
    const since = ev.mark();
    const id = await startChat(ui, ev, 'first line\nsecond\nthird\nfourth line is left out');
    try {
      await ev.waitFor(isEventType(id, 'result'), 10_000, since);
      for (const text of ['yes', 'and one more']) {
        const m = ev.mark();
        assert.equal((await sendMessage(id, text)).status, 200);
        await ev.waitFor(isEventType(id, 'result'), 10_000, m);
      }
      const p = (await page(id)).json;
      const users = p.entries.filter((e) => e.type === 'user');
      assert.equal(users.length, 3);
      const r = await api(ui, 'GET', `/api/chats/${id}/anchors`);
      assert.equal(r.status, 200);
      assert.deepEqual(
        r.json.anchors.map((a) => [a.id, a.label]),
        [
          [`e${users[0].pos}`, 'first line\nsecond\nthird'],
          [`e${users[1].pos}`, 'yes'],
          [`e${users[2].pos}`, 'and one more'],
        ],
      );
      for (const a of r.json.anchors) assert.ok(!Number.isNaN(Date.parse(a.at)), 'an ISO time');
      assert.equal(typeof p.chat.activeMs, 'number');
      assert.equal((await api(ui, 'GET', `/api/chats/${OTHER_SESSION_ID}/anchors`)).status, 404);
    } finally {
      await stopChat(ui, ev, id);
    }
  });
});

describe('cancelled tool calls (C1.4)', () => {
  const cancelled = (id) => isChat(id, 'tools_cancelled');

  test('a turn that ends with a tool call that has no result: the result step carries tools_cancelled with its id', async () => {
    fake.unrelease();
    fake.script('log-grow');
    const since = ev.mark();
    const id = await startChat(ui, ev);
    try {
      fake.release();
      const r = await ev.waitFor(isEventType(id, 'result'), 10_000, since);
      assert.deepEqual(
        entriesOf(r).map((e) => e.type),
        ['result', 'tools_cancelled'],
      );
      assert.deepEqual(entriesOf(r)[1].ids, ['toolu_open1']);
    } finally {
      fake.unrelease();
      await stopChat(ui, ev, id);
    }
  });

  test('End chat: tools_cancelled comes before ended; the page has it; the process group is still killed', async () => {
    fake.script('open-tool-hang');
    const since = ev.mark();
    const id = await startChat(ui, ev);
    await ev.waitFor(
      (e) => isChat(id, 'event')(e) && entriesOf(e).some((x) => x.type === 'tool_use'),
      5000,
      since,
    );
    const pid = fake.runs()[0].pid;
    const m = ev.mark();
    assert.equal((await api(ui, 'POST', `/api/chats/${id}/stop`)).status, 200);
    const c = await ev.waitFor(cancelled(id), 10_000, m);
    assert.deepEqual(c.data.ids, ['toolu_hang1']);
    assert.deepEqual(
      entriesOf(c).map((e) => e.type),
      ['tools_cancelled'],
    );
    const end = await ev.waitFor(isChat(id, 'ended'), 10_000, m);
    assert.ok(ev.events.indexOf(c) < ev.events.indexOf(end));
    assert.equal(
      (await page(id)).json.entries.filter((e) => e.type === 'tools_cancelled').length,
      1,
    );
    await waitUntil(() => !pidAlive(pid), 10_000);
  });

  test('a crash: tools_cancelled, then the fatal event', async () => {
    fake.script('open-tool-crash');
    const since = ev.mark();
    const id = await startChat(ui, ev);
    const c = await ev.waitFor(cancelled(id), 10_000, since);
    assert.deepEqual(c.data.ids, ['toolu_crash1']);
    const end = await ev.waitFor(isChat(id, 'fatal'), 10_000, since);
    assert.ok(ev.events.indexOf(c) < ev.events.indexOf(end));
    assert.equal(end.data.code, 3);
  });
});

describe('interrupt and the queue (C1.5, C1.9)', () => {
  const stdinFile = () => path.join(fake.scratch, 'stdin.jsonl');
  const stdinTexts = () =>
    existsSync(stdinFile())
      ? readFileSync(stdinFile(), 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((l) =>
            JSON.parse(l)
              .message.content.map((b) => b.text)
              .join(''),
          )
      : [];
  const put = (id, text, extra = {}) =>
    api(ui, 'PUT', `/api/chats/${id}/queue`, { body: { text, ...extra } });
  const del = (id, q = '') => api(ui, 'DELETE', `/api/chats/${id}/queue${q}`);
  const isQueue =
    (id, pred = () => true) =>
    (e) =>
      isChat(id, 'queue')(e) && pred(e.data.queue);

  // A busy chat (busy-turn waits for the release file); `body` runs with its id, and the chat is stopped after.
  async function withBusyChat(body) {
    rmSync(stdinFile(), { force: true });
    fake.unrelease();
    fake.script('busy-turn', { FAKE_CLAUDE_STDIN_OUT: stdinFile() });
    const id = await startChat(ui, ev, 'first');
    try {
      await body(id);
    } finally {
      fake.unrelease();
      await stopChat(ui, ev, id);
    }
  }

  test('interrupt: 409 not-busy when idle; while busy it ends the turn (error result) and the chat stays active', async () => {
    fake.script('normal-turn');
    const since = ev.mark();
    const idle = await startChat(ui, ev);
    try {
      await ev.waitFor(isEventType(idle, 'result'), 10_000, since);
      const r = await api(ui, 'POST', `/api/chats/${idle}/interrupt`);
      assert.equal(r.status, 409);
      assert.equal(r.json.error.code, 'not-busy');
    } finally {
      await stopChat(ui, ev, idle);
    }
    await withBusyChat(async (id) => {
      const m = ev.mark();
      assert.equal((await api(ui, 'POST', `/api/chats/${id}/interrupt`)).status, 200);
      const res = await ev.waitFor(isEventType(id, 'result'), 10_000, m);
      assert.equal(res.data.event.subtype, 'error_during_execution');
      const p = (await page(id)).json;
      assert.equal(p.chat.status, 'active');
      assert.ok(p.entries.some((e) => e.type === 'notice' && e.text === 'Interrupted'));
      assert.equal(
        p.entries.some((e) => e.type === 'notice' && e.text.startsWith('Turn ended')),
        false,
        'nothing more after the interrupt',
      );
    });
  });

  test('PUT while busy stores the message and broadcasts it; another PUT replaces it; DELETE clears it', async () => {
    await withBusyChat(async (id) => {
      const m = ev.mark();
      const a = await put(id, 'then do B');
      assert.equal(a.status, 200, a.text);
      assert.deepEqual(
        [a.json.queued, a.json.sent, a.json.queue.text, a.json.queue.images],
        [true, false, 'then do B', 0],
      );
      const e1 = await ev.waitFor(
        isQueue(id, (q) => q && q.text === 'then do B'),
        5000,
        m,
      );
      assert.equal(e1.data.queue.id, a.json.queue.id);
      assert.deepEqual((await page(id)).json.queue, a.json.queue);
      assert.deepEqual(stdinTexts(), ['first'], 'nothing was sent yet');
      // Edit: replaces it (expecting the id being edited).
      const b = await put(id, 'then do C', { id: a.json.queue.id });
      assert.equal(b.status, 200, b.text);
      assert.notEqual(b.json.queue.id, a.json.queue.id);
      assert.equal((await page(id)).json.queue.text, 'then do C');
      const m2 = ev.mark();
      assert.equal((await del(id, `?id=${b.json.queue.id}`)).status, 200);
      await ev.waitFor(
        isQueue(id, (q) => q === null),
        5000,
        m2,
      );
      assert.equal((await page(id)).json.queue, null);
      assert.equal((await del(id)).status, 200, 'clearing nothing is fine');
      // Attachments count.
      const withImg = await put(id, 'see this', {
        images: [{ media_type: 'image/png', data: 'iVBORw0KGgo=' }],
      });
      assert.equal(withImg.json.queue.images, 1);
    });
  });

  test("the queued message is sent after the turn's result: queue cleared, `user` echo from the queue, one stdin write", async () => {
    await withBusyChat(async (id) => {
      assert.equal((await put(id, 'next please')).status, 200);
      const m = ev.mark();
      fake.release();
      const echo = await ev.waitFor(isUserEcho(id, 'next please'), 10_000, m);
      assert.equal(entriesOf(echo)[0].from, 'queue');
      const cleared = ev.events.slice(m).findIndex(isQueue(id, (q) => q === null));
      assert.ok(
        cleared >= 0 && cleared < ev.events.slice(m).indexOf(echo),
        'the queue is cleared before the echo',
      );
      const done = await ev.waitFor(
        (e) => isEventType(id, 'result')(e) && e.data.event.result === 'echo: next please',
        10_000,
        m,
      );
      assert.ok(done);
      assert.deepEqual(stdinTexts(), ['first', 'next please']);
      assert.equal((await page(id)).json.queue, null);
    });
  });

  test('interrupt, then the result: the queued message (the redirect) is sent', async () => {
    await withBusyChat(async (id) => {
      assert.equal((await put(id, 'do this instead')).status, 200);
      const m = ev.mark();
      assert.equal((await api(ui, 'POST', `/api/chats/${id}/interrupt`)).status, 200);
      const echo = await ev.waitFor(isUserEcho(id, 'do this instead'), 10_000, m);
      assert.equal(entriesOf(echo)[0].from, 'queue');
      await ev.waitFor(
        (e) => isEventType(id, 'result')(e) && e.data.event.result === 'echo: do this instead',
        10_000,
        m,
      );
      assert.deepEqual(stdinTexts(), ['first', 'do this instead']);
    });
  });

  test('an edit that arrives after the message was sent is 409 queue-sent (PUT and DELETE)', async () => {
    await withBusyChat(async (id) => {
      const a = await put(id, 'queued once');
      const m = ev.mark();
      fake.release();
      await ev.waitFor(isUserEcho(id, 'queued once'), 10_000, m);
      const late = await put(id, 'edited too late', { id: a.json.queue.id });
      assert.equal(late.status, 409);
      assert.equal(late.json.error.code, 'queue-sent');
      const lateDel = await del(id, `?id=${a.json.queue.id}`);
      assert.equal(lateDel.status, 409);
      assert.equal(lateDel.json.error.code, 'queue-sent');
      await ev.waitFor(isEventType(id, 'result'), 10_000, m);
    });
  });

  test('PR follow-up: Address them queues "Address the new PR feedback" while busy and never replaces a queued message; /pr is null without a watched task', async () => {
    await withBusyChat(async (id) => {
      assert.equal(
        (await api(ui, 'GET', `/api/chats/${id}/pr`)).json,
        null,
        'no task, nothing watched',
      );
      const m = ev.mark();
      const a = await api(ui, 'POST', `/api/chats/${id}/pr/address`);
      assert.equal(a.status, 200, a.text);
      assert.deepEqual(
        [a.json.queued, a.json.sent, a.json.queue.text],
        [true, false, 'Address the new PR feedback'],
      );
      await ev.waitFor(
        isQueue(id, (q) => q && q.text === 'Address the new PR feedback'),
        5000,
        m,
      );
      // Something is queued already: not replaced.
      const again = await api(ui, 'POST', `/api/chats/${id}/pr/address`);
      assert.equal(again.status, 409);
      assert.equal(again.json.error.code, 'queue-full');
      assert.equal((await page(id)).json.queue.text, 'Address the new PR feedback');
      // It goes out once the turn ends, like any queued message.
      fake.release();
      await ev.waitFor(isUserEcho(id, 'Address the new PR feedback'), 10_000, m);
      // Read stdin only after the turn's result: the fake records its input asynchronously, so the echo can come first.
      await ev.waitFor(
        (e) =>
          isEventType(id, 'result')(e) &&
          e.data.event.result === 'echo: Address the new PR feedback',
        10_000,
        m,
      );
      assert.deepEqual(stdinTexts(), ['first', 'Address the new PR feedback']);
    });
  });

  test('PR follow-up: the close route wants a boolean and refuses a task with no closed PR', async () => {
    fake.script('normal-turn');
    const since = ev.mark();
    const id = await startChat(ui, ev);
    try {
      await ev.waitFor(isEventType(id, 'result'), 10_000, since);
      const bad = await api(ui, 'POST', `/api/chats/${id}/pr/close`, { body: { finish: 'yes' } });
      assert.equal(bad.status, 400);
      const none = await api(ui, 'POST', `/api/chats/${id}/pr/close`, { body: { finish: true } });
      assert.equal(none.status, 409);
      assert.equal(none.json.error.code, 'pr-not-closed');
      assert.equal(
        (await api(ui, 'POST', `/api/chats/${id}/pr/address`, { origin: null })).status,
        403,
        'needs the same Origin as every POST',
      );
    } finally {
      await stopChat(ui, ev, id);
    }
  });

  test('PUT when the chat is idle sends it at once (no queue)', async () => {
    fake.script('normal-turn', { FAKE_CLAUDE_STDIN_OUT: stdinFile() });
    rmSync(stdinFile(), { force: true });
    const since = ev.mark();
    const id = await startChat(ui, ev);
    try {
      await ev.waitFor(isEventType(id, 'result'), 10_000, since);
      const m = ev.mark();
      const r = await put(id, 'straight away');
      assert.deepEqual(
        [r.status, r.json.queued, r.json.sent, r.json.queue],
        [200, false, true, null],
      );
      const echo = await ev.waitFor(isUserEcho(id, 'straight away'), 5000, m);
      assert.equal(entriesOf(echo)[0].from, 'composer');
    } finally {
      await stopChat(ui, ev, id);
    }
  });

  test('a chat that ends with a queued message keeps it (not sent); it can be discarded; PUT on an ended chat is 409 chat-ended', async () => {
    rmSync(stdinFile(), { force: true });
    fake.unrelease();
    fake.script('busy-turn', { FAKE_CLAUDE_STDIN_OUT: stdinFile() });
    const id = await startChat(ui, ev, 'first');
    await put(id, 'never sent');
    await stopChat(ui, ev, id);
    const p = (await page(id)).json;
    assert.equal(p.chat.status, 'ended');
    assert.equal(p.queue.text, 'never sent');
    assert.deepEqual(stdinTexts(), ['first']);
    const r = await put(id, 'too late');
    assert.equal(r.status, 409);
    assert.equal(r.json.error.code, 'chat-ended');
    assert.equal((await del(id)).status, 200);
    assert.equal((await page(id)).json.queue, null);
  });

  test('continue with sendQueued sends the message the ended chat was left with (images kept); a plain continue does not', async () => {
    fake.unrelease();
    fake.script('busy-turn', { FAKE_CLAUDE_STDIN_OUT: stdinFile() });
    rmSync(stdinFile(), { force: true });
    const id = await startChat(ui, ev, 'first');
    const png = { media_type: 'image/png', data: 'iVBORw0KGgo=' };
    assert.equal((await put(id, 'left over', { images: [png] })).status, 200);
    await stopChat(ui, ev, id);
    // A plain continue leaves it queued.
    fake.script('normal-turn', { FAKE_CLAUDE_STDIN_OUT: stdinFile() });
    assert.equal((await api(ui, 'POST', `/api/chats/${id}/continue`)).status, 200);
    assert.equal((await page(id)).json.queue.text, 'left over');
    await stopChat(ui, ev, id);
    // Continue and send.
    fake.script('normal-turn', { FAKE_CLAUDE_STDIN_OUT: stdinFile() });
    rmSync(stdinFile(), { force: true });
    const m = ev.mark();
    assert.equal(
      (await api(ui, 'POST', `/api/chats/${id}/continue`, { body: { sendQueued: true } })).status,
      200,
    );
    try {
      const echo = await ev.waitFor(isUserEcho(id, 'left over'), 10_000, m);
      assert.equal(entriesOf(echo)[0].from, 'queue');
      assert.equal(entriesOf(echo)[0].images.length, 1);
      await ev.waitFor(isEventType(id, 'result'), 10_000, m);
      const sent = readFileSync(stdinFile(), 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l));
      assert.deepEqual(
        sent[0].message.content.map((b) => b.type),
        ['image', 'text'],
      );
      assert.equal((await page(id)).json.queue, null);
    } finally {
      await stopChat(ui, ev, id);
    }
  });

  test('PR follow-up: Address them on an ended chat queues the message and resumes the chat, which sends it; a failed resume takes it out again', async () => {
    fake.unrelease();
    fake.script('normal-turn', { FAKE_CLAUDE_STDIN_OUT: stdinFile() });
    rmSync(stdinFile(), { force: true });
    const id = await startChat(ui, ev, 'first');
    await stopChat(ui, ev, id);
    // The resume fails (claude is not available): the queued message does not stay behind.
    const savedBin = process.env.SHIPLINE_CLAUDE_BIN;
    const savedPath = process.env.PATH;
    delete process.env.SHIPLINE_CLAUDE_BIN;
    process.env.PATH = fake.scratch; // no `claude` in here
    let failed;
    try {
      failed = await api(ui, 'POST', `/api/chats/${id}/pr/address`);
    } finally {
      process.env.SHIPLINE_CLAUDE_BIN = savedBin;
      process.env.PATH = savedPath;
    }
    assert.equal(failed.status, 412, failed.text);
    assert.equal(failed.json.error.code, 'claude-missing');
    assert.equal((await page(id)).json.queue, null, 'the queued message was cleared again');
    // Claude is available again: queued, resumed and sent.
    fake.script('normal-turn', { FAKE_CLAUDE_STDIN_OUT: stdinFile() });
    rmSync(stdinFile(), { force: true });
    const m = ev.mark();
    const r = await api(ui, 'POST', `/api/chats/${id}/pr/address`);
    assert.equal(r.status, 200, r.text);
    try {
      await ev.waitFor(isUserEcho(id, 'Address the new PR feedback'), 10_000, m);
      await ev.waitFor(isEventType(id, 'result'), 10_000, m);
      assert.deepEqual(stdinTexts(), ['Address the new PR feedback']);
      assert.equal((await page(id)).json.queue, null);
    } finally {
      await stopChat(ui, ev, id);
    }
  });

  test('bad PUT bodies are 400; an unknown chat is 404; POST message keeps its 409 busy', async () => {
    await withBusyChat(async (id) => {
      for (const body of [
        {},
        { text: 5 },
        { text: '   ' },
        { text: 'x', id: 'a' },
        { text: 'x', images: 'no' },
      ]) {
        const r = await api(ui, 'PUT', `/api/chats/${id}/queue`, { body });
        assert.equal(r.status, 400, JSON.stringify(body));
      }
      assert.equal((await put('11111111-1111-4111-8111-111111111111', 'x')).status, 404);
      assert.equal((await sendMessage(id, 'direct')).json.error.code, 'busy');
      assert.equal(
        (await put(id, 'x', { id: 7 })).json.error.code,
        'queue-sent',
        'nothing queued under that id',
      );
    });
  });
});

// Parallel chats (3.0.0, part 3): the first chat in a project uses the checkout, every chat started while another is
// active gets its own git worktree (worktrees.mjs) with its own repo context, lock and session entries.
describe('parallel chats in worktrees', () => {
  let wdir;
  let wui;
  let wev;
  const stdinFile = () => path.join(fake.scratch, 'worktree-stdin.jsonl');
  const stdinTexts = () =>
    existsSync(stdinFile())
      ? readFileSync(stdinFile(), 'utf8')
          .split('\n')
          .filter(Boolean)
          .map((l) =>
            JSON.parse(l)
              .message.content.map((b) => b.text || '')
              .join(''),
          )
      : [];

  before(async () => {
    wdir = makeRepo({ commitInit: true });
    wui = await startUi(wdir);
    wev = await openEvents(wui);
  });

  after(async () => {
    if (wev) wev.close();
    if (wui) await wui.close();
    removeDir(`${wdir}.worktrees`);
    removeDir(wdir);
  });

  const wSessionOf = (id) => readSessions(wdir).find((c) => c.id === id);
  // The server-wide routes share their paths with the per-repo ones (api() would prefix them with the repo).
  const global = async (p) => {
    process.env.SHIPLINE_HOME = wui.home;
    const r = await fetch(`${wui.base}${p}`, { headers: { cookie: wui.cookie } });
    return { status: r.status, json: await r.json() };
  };
  const post = (message) => api(wui, 'POST', '/api/chats', { body: { message } });

  test('the first chat runs in the checkout; the second, while it runs, gets a worktree and its own repoId', async () => {
    rmSync(stdinFile(), { force: true });
    fake.script('hang', { FAKE_CLAUDE_STDIN_OUT: stdinFile() });
    const first = await post('First chat');
    assert.equal(first.status, 200, first.text);
    assert.deepEqual(Object.keys(first.json).sort(), ['id', 'repoId']);
    assert.equal(first.json.repoId, wui.repoId, 'the first chat does not get a worktree');
    await wev.waitFor(isEventType(first.json.id, 'system', 'init'), 10_000);

    const info = await api(wui, 'GET', '/api/chats/new-info');
    assert.equal(info.status, 200, info.text);
    assert.equal(info.json.activeChats, 1);
    assert.equal(info.json.worktreeWillBeCreated, true);
    assert.equal(info.json.base, 'main');

    const second = await post('Second chat: add a CSV export');
    assert.equal(second.status, 200, second.text);
    assert.notEqual(second.json.repoId, wui.repoId);
    await wev.waitFor(
      (e) =>
        isEventType(second.json.id, 'system', 'init')(e) && e.data.repoId === second.json.repoId,
      10_000,
    );

    const wt = (await api(wui, 'GET', '/api/projects')).json.find(
      (p) => p.id === second.json.repoId,
    );
    assert.equal(wt.worktreeOf, wui.repoId);
    assert.equal(wt.root, path.join(`${wdir}.worktrees`, path.basename(wt.root)));
    assert.match(path.basename(wt.root), /^chat-[0-9a-f]{6}$/);
    assert.match(wt.branch, /^chat\/[0-9a-f]{6}$/);
    assert.equal(wt.state, 'ok');

    // The chat's claude runs in the worktree, with its own lock; the first chat's lock is untouched.
    const runs = fake.runs();
    assert.equal(runs.length, 2);
    assert.equal(runs[0].cwd, wdir);
    assert.equal(runs[1].cwd, wt.root);
    assert.equal(readLockFile(wdir).session_id, first.json.id);
    assert.ok(
      readdirSync(uiDir(wdir)).some((f) => /^lock-[0-9a-f]{12}\.json$/.test(f)),
      'a lock of its own',
    );

    // The note is in front of the first message; the user's text follows unchanged, and is the chat's title.
    const texts = stdinTexts();
    assert.equal(texts[0], 'First chat');
    assert.match(
      texts[1],
      /^\(Shipline: this chat runs in a fresh git worktree at .+ on branch chat\/[0-9a-f]{6}; .*install dependencies before running commands\.\)\n\nSecond chat: add a CSV export$/,
    );
    assert.ok(texts[1].includes(wt.root));
    const entry = wSessionOf(second.json.id);
    assert.equal(entry.title, 'Second chat: add a CSV export');
    assert.equal(entry.worktree_id, second.json.repoId);
    assert.equal(wSessionOf(first.json.id).worktree_id, undefined);

    // Each chat belongs to one project; both count toward the main project (mainRepoId).
    const chats = (await global('/api/chats')).json;
    const c1 = chats.find((c) => c.id === first.json.id);
    const c2 = chats.find((c) => c.id === second.json.id);
    assert.equal(
      chats.filter((c) => c.id === second.json.id).length,
      1,
      'listed once, not under the main project too',
    );
    assert.equal(c1.repoId, wui.repoId);
    assert.equal(c1.mainRepoId, wui.repoId);
    assert.equal(c1.worktree, undefined);
    // The sidebar's status: both chats are running in this server, one is working or idle, none is ended.
    for (const c of [c1, c2]) {
      assert.equal(typeof c.busy, 'boolean');
      assert.equal(c.ended, false, 'an active chat this server runs is not ended');
    }
    assert.equal(c2.repoId, second.json.repoId);
    assert.equal(c2.mainRepoId, wui.repoId);
    assert.equal(c2.worktree.path, wt.root);
    assert.equal(
      (await global(`/api/chats/${second.json.id}/repo`)).json.repoId,
      second.json.repoId,
    );
    // Each project's own chat list holds its own chats (the session index is shared by the worktrees).
    const mainList = (await api(wui, 'GET', '/api/chats')).json.chats.map((c) => c.id);
    assert.deepEqual(mainList, [first.json.id]);
    const wtList = (await api(wui, 'GET', `/api/repos/${second.json.repoId}/chats`)).json.chats.map(
      (c) => c.id,
    );
    assert.deepEqual(wtList, [second.json.id]);

    // The list for Setup > Maintenance, and removal refused while the chat is active.
    const list = (await api(wui, 'GET', '/api/worktrees')).json;
    assert.equal(list.length, 1);
    assert.equal(list[0].chatId, second.json.id);
    assert.equal(list[0].chatStatus, 'active');
    const refused = await api(wui, 'DELETE', `/api/worktrees/${second.json.repoId}`, { body: {} });
    assert.equal(refused.status, 409);
    assert.equal(refused.json.error.code, 'chat-active');
    assert.ok(existsSync(wt.root));

    // The overview and health lists don't show the worktree as a project of its own.
    const overview = (await api(wui, 'GET', '/api/overview')).json;
    assert.ok(!overview.projects.some((p) => p.id === second.json.repoId));
    assert.ok(
      !(await global('/api/health')).json.projects.some((p) => p.id === second.json.repoId),
    );

    // Stop the worktree chat and remove its worktree in the same call.
    const stop = await api(
      wui,
      'POST',
      `/api/repos/${second.json.repoId}/chats/${second.json.id}/stop`,
      { body: { removeWorktree: true } },
    );
    assert.equal(stop.status, 200, stop.text);
    assert.deepEqual(stop.json, { ok: true, worktree: { removed: true } });
    assert.ok(!existsSync(wt.root));
    assert.ok(!git(wdir, 'branch', '--format=%(refname:short)').split('\n').includes(wt.branch));
    assert.ok(
      !(await api(wui, 'GET', '/api/projects')).json.some((p) => p.id === second.json.repoId),
    );
    // The chat is still listed, under the main project, as one whose worktree is gone.
    const after = (await global('/api/chats')).json.find((c) => c.id === second.json.id);
    assert.equal(after.repoId, wui.repoId);
    assert.equal(after.worktreeRemoved, true);
    const cont = await api(wui, 'POST', `/api/chats/${second.json.id}/continue`);
    assert.equal(cont.status, 409);
    assert.equal(cont.json.error.code, 'worktree-removed');
    // The first chat was never touched.
    assert.equal(readLockFile(wdir).session_id, first.json.id);
    await stopChat(wui, wev, first.json.id);
  });

  test('ending a worktree chat with uncommitted changes keeps the worktree unless forced', async () => {
    fake.script('hang');
    const first = await post('One');
    await wev.waitFor(isEventType(first.json.id, 'system', 'init'), 10_000);
    const second = await post('Two');
    assert.equal(second.status, 200, second.text);
    const wt = (await api(wui, 'GET', '/api/projects')).json.find(
      (p) => p.id === second.json.repoId,
    );
    writeFileSync(path.join(wt.root, 'wip.txt'), 'work in progress\n');
    const stopPath = `/api/repos/${second.json.repoId}/chats/${second.json.id}/stop`;
    const kept = await api(wui, 'POST', stopPath, { body: { removeWorktree: true } });
    assert.equal(kept.status, 200, kept.text);
    assert.deepEqual(kept.json.worktree, { removed: false, reason: '1 uncommitted file' });
    assert.ok(existsSync(wt.root));
    const del = await api(wui, 'DELETE', `/api/worktrees/${second.json.repoId}`, {
      body: { force: true },
    });
    assert.equal(del.status, 200, del.text);
    assert.deepEqual(del.json, { removed: true });
    assert.ok(!existsSync(wt.root));
    assert.equal((await api(wui, 'GET', '/api/worktrees')).json.length, 0);
    await stopChat(wui, wev, first.json.id);
  });

  test('a chat in the main checkout can stop without removeWorktree: the response has no worktree key', async () => {
    fake.script('hang');
    const first = await post('Plain');
    await wev.waitFor(isEventType(first.json.id, 'system', 'init'), 10_000);
    const stop = await api(wui, 'POST', `/api/chats/${first.json.id}/stop`);
    assert.deepEqual(stop.json, { ok: true });
    const asked = await api(wui, 'POST', `/api/chats/${first.json.id}/stop`, {
      body: { removeWorktree: true },
    });
    assert.deepEqual(
      asked.json.worktree.removed,
      false,
      'a chat in the main checkout has no worktree to remove',
    );
  });

  test('without Shipline committed on main the second chat is refused with 409 worktree-no-shipline', async () => {
    const bare = makeRepo({ commitInit: false });
    const u = await startUi(bare);
    const e = await openEvents(u);
    try {
      fake.script('hang');
      const first = await api(u, 'POST', '/api/chats', { body: { message: 'a' } });
      assert.equal(first.status, 200, first.text);
      await e.waitFor(isEventType(first.json.id, 'system', 'init'), 10_000);
      const second = await api(u, 'POST', '/api/chats', { body: { message: 'b' } });
      assert.equal(second.status, 409, second.text);
      assert.equal(second.json.error.code, 'worktree-no-shipline');
      assert.match(second.json.error.message, /Commit Shipline to main first/);
      assert.equal(second.json.error.details.chatId, first.json.id);
      assert.equal(fake.runs().length, 1, 'no chat was started');
      assert.ok(!existsSync(`${bare}.worktrees`));
      const info = await api(u, 'GET', '/api/chats/new-info');
      assert.equal(info.json.worktreeWillBeCreated, false);
      assert.equal(info.json.blocked, 'no-shipline');
      await stopChat(u, e, first.json.id);
    } finally {
      e.close();
      await u.close();
      removeDir(bare);
    }
  });
});

describe('a new chat on a checkout with uncommitted changes', () => {
  let dir;
  let ui;
  let ev;

  before(async () => {
    dir = makeRepo({ commitInit: true });
    writeFileSync(path.join(dir, 'wip.txt'), 'another task in progress\n');
    ui = await startUi(dir);
    ev = await openEvents(ui);
  });

  after(async () => {
    if (ev) ev.close();
    if (ui) await ui.close();
    removeDir(`${dir}.worktrees`);
    removeDir(dir);
  });

  test('an untracked .env or .claude/settings.local.json alone is not uncommitted work', async () => {
    const clean = makeRepo({ commitInit: true });
    try {
      writeFileSync(path.join(clean, '.env.local'), 'X=1\n');
      mkdirSync(path.join(clean, '.claude'), { recursive: true });
      writeFileSync(path.join(clean, '.claude', 'settings.local.json'), '{}\n');
      assert.equal(await hasUncommitted(clean), false);
      writeFileSync(path.join(clean, 'notes.txt'), 'wip\n');
      assert.equal(await hasUncommitted(clean), true);
    } finally {
      removeDir(clean);
    }
  });

  test('gets a worktree even with no other chat running; Resume (inCheckout) stays in the checkout', async () => {
    const info = await api(ui, 'GET', '/api/chats/new-info');
    assert.equal(info.json.activeChats, 0);
    assert.equal(info.json.checkoutDirty, true);
    assert.equal(info.json.worktreeWillBeCreated, true);

    fake.script('hang');
    const fresh = await api(ui, 'POST', '/api/chats', {
      body: { message: 'Work on a new ticket' },
    });
    assert.equal(fresh.status, 200, fresh.text);
    assert.notEqual(fresh.json.repoId, ui.repoId, 'the new chat runs in a worktree');
    await ev.waitFor(
      (e) => isEventType(fresh.json.id, 'system', 'init')(e) && e.data.repoId === fresh.json.repoId,
      10_000,
    );
    const wt = (await api(ui, 'GET', '/api/projects')).json.find((p) => p.id === fresh.json.repoId);
    assert.ok(!existsSync(path.join(wt.root, 'wip.txt')), "the other task's changes stay behind");

    const resume = await api(ui, 'POST', '/api/chats', {
      body: { message: 'Resume the Shipline task x', inCheckout: true },
    });
    assert.equal(resume.status, 200, resume.text);
    assert.equal(resume.json.repoId, ui.repoId, 'Resume runs in the checkout');
    await ev.waitFor(isEventType(resume.json.id, 'system', 'init'), 10_000);
    await stopChat(ui, ev, resume.json.id);
    const wtUi = { ...ui, repoId: fresh.json.repoId };
    await stopChat(wtUi, ev, fresh.json.id);
  });
});
