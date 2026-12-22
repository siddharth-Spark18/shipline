// Chats without a folder (the desktop app; docs/plans/shipline-4-0-0-folderless-chats.md): the chats.json store, the name
// rules, the rendered settings/system prompt/plugin, moveSession, parentBlocked, the routes (create, list, delete, the scratch
// context's mounted routes, chatRepo), scratch never listed as a project, project/create's errors, the relay's request_project
// path with the fake claude (Not now, Create and the move), Delete's direct-path-only rule, and usage counting a moved session.
// Runs the UI server in-process against test/fixtures/fake-claude.mjs; never the real claude or ~/.claude.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { git, homeFor, IS_WIN, makeRepo, removeDir, tmpDir } from '../helpers.mjs';
import { api, openEvents, rawRequest, startUi } from './helpers.mjs';
import { isEventType, useFakeClaude, waitUntil } from './chat-helpers.mjs';
import { useUsageEnv } from './usage-helpers.mjs';
import { encodePath } from '../../src/store.mjs';
import { addChat, getChat, listChats, uiStateDir } from '../../src/ui/sessions.mjs';
import { parentBlocked, initBlocked } from '../../src/ui/git-init-safety.mjs';
import { handleMessage } from '../../src/ui/relay.mjs';
import { createUsageIndex, indexDir, listRepos } from '../../src/ui/usage/index.mjs';
import {
  AUTO_ALLOWED_TOOLS,
  DENIED_TOOLS,
  REQUEST_PROJECT_TOOL,
  chatIdOf,
  chatsDir,
  checkProjectName,
  createScratchChat,
  deleteScratchChat,
  getScratchChat,
  isChatId,
  listScratchChats,
  markScratchMoved,
  moveSession,
  repoIdOf,
  safeProjectName,
  scratchChatFlags,
  setScratchTitle,
} from '../../src/ui/scratch-chats.mjs';

const WAIT_MS = 15_000;
const UUID_A = '11111111-2222-4333-8444-555555555555';

// A temp SHIPLINE_HOME and CLAUDE_CONFIG_DIR for the module-level tests; restored after.
function useModuleEnv() {
  const saved = {
    SHIPLINE_HOME: process.env.SHIPLINE_HOME,
    CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
  };
  const scratch = tmpDir('shipline-scratch-mod-');
  process.env.SHIPLINE_HOME = homeFor(scratch);
  process.env.CLAUDE_CONFIG_DIR = path.join(scratch, 'claude-config');
  mkdirSync(path.join(process.env.CLAUDE_CONFIG_DIR, 'projects'), { recursive: true });
  return {
    scratch,
    restore() {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      removeDir(scratch);
    },
  };
}

const sessionPath = (root, id) =>
  path.join(process.env.CLAUDE_CONFIG_DIR, 'projects', encodePath(root), `${id}.jsonl`);

// ---------- the store, names and rendered files ----------

describe('the store (chats.json)', () => {
  let env;
  before(() => {
    env = useModuleEnv();
  });
  after(() => env.restore());

  test('create, title from the first message, movedTo, delete; written as { version: 1, chats }', () => {
    assert.deepEqual(listScratchChats(), [], 'no file: an empty list');
    const a = createScratchChat();
    assert.ok(isChatId(a.id));
    assert.equal(a.title, '');
    assert.equal(a.movedTo, null);
    assert.ok(existsSync(path.join(chatsDir(), a.id)), 'its private folder is made');
    const file = JSON.parse(readFileSync(path.join(chatsDir(), 'chats.json'), 'utf8'));
    assert.equal(file.version, 1);
    assert.deepEqual(
      file.chats.map((c) => c.id),
      [a.id],
    );
    assert.ok(!readdirSync(chatsDir()).some((n) => n.endsWith('.tmp')), 'no temp file left behind');

    const long = `Plan a\nsmall ${'x'.repeat(100)}`;
    assert.equal(setScratchTitle(a.id, long).title, `Plan a small ${'x'.repeat(100)}`.slice(0, 60));
    assert.equal(
      setScratchTitle(a.id, 'a second message').title.startsWith('Plan a small'),
      true,
      'the first title stays',
    );
    assert.equal(setScratchTitle(UUID_A, 'unknown'), null);

    const b = createScratchChat();
    const movedTo = { repoId: 'r1', root: '/x/todo', chatId: b.id, at: new Date().toISOString() };
    assert.deepEqual(markScratchMoved(b.id, movedTo).movedTo, movedTo);
    assert.deepEqual(getScratchChat(b.id).movedTo, movedTo);
    assert.deepEqual(
      listScratchChats().map((c) => c.id),
      [a.id, b.id],
    );

    assert.equal(deleteScratchChat(a.id), true);
    assert.equal(getScratchChat(a.id), null);
    assert.equal(existsSync(path.join(chatsDir(), a.id)), false, 'the private folder is removed');
    assert.equal(deleteScratchChat('not-a-uuid'), false);
    assert.deepEqual(
      listScratchChats().map((c) => c.id),
      [b.id],
    );
  });

  test('a malformed chats.json reads as empty; entries without a uuid id are dropped', () => {
    writeFileSync(path.join(chatsDir(), 'chats.json'), '{ nope');
    assert.deepEqual(listScratchChats(), []);
    writeFileSync(
      path.join(chatsDir(), 'chats.json'),
      JSON.stringify({ version: 1, chats: [{ id: 'x' }, { id: UUID_A, title: 3 }] }),
    );
    assert.deepEqual(listScratchChats(), [
      { id: UUID_A, title: '', createdAt: null, movedTo: null },
    ]);
  });

  test('repo ids: chat-<uuid> only', () => {
    assert.equal(repoIdOf(UUID_A), `chat-${UUID_A}`);
    assert.equal(chatIdOf(`chat-${UUID_A}`), UUID_A);
    assert.equal(chatIdOf('chat-nope'), null);
    assert.equal(chatIdOf(UUID_A), null);
    assert.equal(chatIdOf(undefined), null);
  });
});

describe('project names', () => {
  test('safeProjectName: trimmed, spaces to -, only [A-Za-z0-9._-], case kept, no leading dot, at most 64', () => {
    assert.equal(safeProjectName('  My Todo  App! '), 'My-Todo-App');
    assert.equal(safeProjectName('café/app'), 'cafapp');
    assert.equal(safeProjectName('..hidden'), 'hidden');
    assert.equal(safeProjectName('a_b.c-d'), 'a_b.c-d');
    assert.equal(safeProjectName('x'.repeat(100)).length, 64);
    assert.equal(safeProjectName('!!!'), '');
    assert.equal(safeProjectName(undefined), '');
  });

  test('checkProjectName: empty, . and .., a separator, reserved names and non-strings are refused', () => {
    for (const bad of [
      '',
      '   ',
      '.',
      '..',
      'a/b',
      'a\\b',
      '/abs',
      'con',
      'CON',
      'nul.txt',
      'com1',
      'lpt9',
      'node_modules',
      '!!!',
      42,
      null,
    ])
      assert.equal(checkProjectName(bad), null, `refused: ${JSON.stringify(bad)}`);
    assert.equal(checkProjectName(' todo app '), 'todo-app');
    assert.equal(checkProjectName('console'), 'console', 'only the exact reserved stem is refused');
  });
});

describe('scratchChatFlags and the rendered files', () => {
  let env;
  before(() => {
    env = useModuleEnv();
  });
  after(() => env.restore());

  test('settings.json denies the file and shell tools, allows the web tools and request_project, holds no hooks', () => {
    const flags = scratchChatFlags();
    assert.deepEqual(Object.keys(flags).sort(), ['pluginDir', 'settings', 'systemPrompt']);
    assert.equal(path.dirname(flags.settings), chatsDir());
    const s = JSON.parse(readFileSync(flags.settings, 'utf8'));
    for (const t of [
      'Edit',
      'Write',
      'MultiEdit',
      'NotebookEdit',
      'Bash',
      'PowerShell',
      'Read',
      'Glob',
      'Grep',
    ])
      assert.ok(s.permissions.deny.includes(t), `deny has ${t}`);
    assert.deepEqual(s.permissions.deny, DENIED_TOOLS);
    for (const t of ['WebSearch', 'WebFetch', 'mcp__shipline_ui__request_project'])
      assert.ok(s.permissions.allow.includes(t), `allow has ${t}`);
    assert.equal(REQUEST_PROJECT_TOOL, 'mcp__shipline_ui__request_project');
    assert.deepEqual(
      AUTO_ALLOWED_TOOLS.sort(),
      ['WebFetch', 'WebSearch', REQUEST_PROJECT_TOOL].sort(),
    );
    assert.equal(s.hooks, undefined);
  });

  test('system-prompt.md: no folder, no files or commands, request_project, created and declined', () => {
    const text = readFileSync(scratchChatFlags().systemPrompt, 'utf8');
    assert.match(text, /no project folder/);
    assert.match(text, /cannot read, edit or create files/);
    assert.match(text, /cannot run commands/);
    assert.ok(text.includes('mcp__shipline_ui__request_project'));
    assert.match(text, /`created`/);
    assert.match(text, /`declined`/);
  });

  test('the plugin is empty: only .claude-plugin/plugin.json, named shipline-chat', () => {
    const { pluginDir } = scratchChatFlags();
    assert.deepEqual(readdirSync(pluginDir), ['.claude-plugin']);
    assert.deepEqual(readdirSync(path.join(pluginDir, '.claude-plugin')), ['plugin.json']);
    assert.equal(
      JSON.parse(readFileSync(path.join(pluginDir, '.claude-plugin', 'plugin.json'), 'utf8')).name,
      'shipline-chat',
    );
  });
});

// ---------- moveSession ----------

describe('moveSession', () => {
  let env;
  before(() => {
    env = useModuleEnv();
  });
  after(() => env.restore());

  test('copies the .jsonl and the <id>/ folder into the new root projects dir, and keeps the source', () => {
    const from = path.join(env.scratch, 'from');
    const to = path.join(env.scratch, 'to');
    const src = sessionPath(from, UUID_A);
    mkdirSync(path.join(path.dirname(src), UUID_A, 'subagents'), { recursive: true });
    writeFileSync(src, '{"type":"user"}\n');
    writeFileSync(
      path.join(path.dirname(src), UUID_A, 'subagents', 'agent-1.jsonl'),
      '{"sub":1}\n',
    );
    const { file } = moveSession(from, to, UUID_A);
    assert.equal(file, sessionPath(to, UUID_A));
    assert.equal(readFileSync(file, 'utf8'), '{"type":"user"}\n');
    assert.equal(
      readFileSync(path.join(path.dirname(file), UUID_A, 'subagents', 'agent-1.jsonl'), 'utf8'),
      '{"sub":1}\n',
    );
    assert.ok(existsSync(src), 'the source stays');
    assert.ok(!readdirSync(path.dirname(file)).some((n) => n.endsWith('.tmp')));
  });

  test('without a session file or with a bad id it throws', () => {
    assert.throws(() =>
      moveSession(
        path.join(env.scratch, 'none'),
        path.join(env.scratch, 'to2'),
        '22222222-2222-4222-8222-222222222222',
      ),
    );
    assert.throws(() => moveSession('/a', '/b', 'nope'));
  });
});

// ---------- parentBlocked ----------

describe('parentBlocked', () => {
  test('home, Documents, Desktop and Downloads are allowed; root, /usr and ~/Library are blocked', () => {
    const home = os.homedir();
    for (const ok of [
      home,
      path.join(home, 'Documents'),
      path.join(home, 'Desktop'),
      path.join(home, 'Downloads'),
      path.join(home, 'Projects'),
    ])
      assert.equal(parentBlocked(ok), null, `allowed: ${ok}`);
    assert.ok(initBlocked(home), 'initBlocked still blocks home itself');
    assert.equal(parentBlocked(path.parse(home).root).reason, 'root');
    assert.equal(parentBlocked(path.join(home, 'Library')).reason, 'system');
    assert.equal(parentBlocked(path.join(home, 'Library', 'Caches')).reason, 'system');
    if (!IS_WIN) {
      assert.equal(parentBlocked('/usr').reason, 'system');
      assert.equal(parentBlocked('/usr/local/lib').reason, 'system');
      assert.equal(parentBlocked('/System').reason, 'system');
    }
  });

  test('the home option is honoured', () => {
    const home = '/Users/someone-else';
    assert.equal(parentBlocked(home, { home }), null);
    assert.equal(parentBlocked(path.join(home, 'Library'), { home }).reason, 'system');
  });
});

// ---------- the relay lists request_project only for folderless chats ----------

describe('relay: request_project', () => {
  test('tools/list names it only when SHIPLINE_UI_RELAY_TOOLS does; a call goes to askProject, not approve', async () => {
    const saved = process.env.SHIPLINE_UI_RELAY_TOOLS;
    try {
      delete process.env.SHIPLINE_UI_RELAY_TOOLS;
      let r = await handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
      assert.deepEqual(
        r.result.tools.map((t) => t.name),
        ['approve'],
      );
      r = await handleMessage({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'request_project', arguments: {} },
      });
      assert.ok(r.error, 'unknown tool without the env');
      process.env.SHIPLINE_UI_RELAY_TOOLS = 'approve,request_project';
      r = await handleMessage({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
      assert.deepEqual(
        r.result.tools.map((t) => t.name),
        ['approve', 'request_project'],
      );
      let asked = null;
      r = await handleMessage(
        {
          jsonrpc: '2.0',
          id: 4,
          method: 'tools/call',
          params: { name: 'request_project', arguments: { name: 'x', reason: 'y' } },
        },
        () => assert.fail('approve must not be asked'),
        async (args) => {
          asked = args;
          return { result: 'declined' };
        },
      );
      assert.deepEqual(asked, { name: 'x', reason: 'y' });
      assert.deepEqual(JSON.parse(r.result.content[0].text), { result: 'declined' });
    } finally {
      if (saved === undefined) delete process.env.SHIPLINE_UI_RELAY_TOOLS;
      else process.env.SHIPLINE_UI_RELAY_TOOLS = saved;
    }
  });
});

// ---------- usage: a moved session counts toward its project ----------

describe('usage: a moved session', () => {
  let env;
  const saved = {};
  before(() => {
    for (const k of ['SHIPLINE_HOME', 'CLAUDE_CONFIG_DIR']) saved[k] = process.env[k];
    env = useUsageEnv();
  });
  after(() => {
    env.cleanup();
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  test('a session whose cwd is a scratch folder is attributed to the repo whose sessions.json holds its id', async () => {
    const id = 'aaaaaaaa-0000-4000-8000-0000000000c1';
    const scratchRoot = path.join(env.home, 'chats', id); // never a repo path
    env.install('clean', id, { cwd: scratchRoot });
    await createUsageIndex().refresh();
    assert.equal(
      existsSync(path.join(indexDir(), `${id}.json`)),
      false,
      'not matched before the move',
    );
    addChat(env.root, {
      id,
      title: 't',
      created: new Date().toISOString(),
      last_active: new Date().toISOString(),
      task_dir: null,
      task_dirs: [],
      status: 'ended',
    });
    const repo = listRepos().find((r) => r.repoId === env.repoId);
    assert.ok(repo.sessionIds.has(id), 'listRepos reads sessions.json ids');
    assert.ok(!listRepos().some((r) => r.root === scratchRoot), 'the scratch root is never a repo');
    await createUsageIndex().refresh();
    const rec = JSON.parse(readFileSync(path.join(indexDir(), `${id}.json`), 'utf8'));
    assert.equal(rec.repoId, env.repoId);
  });
});

// ---------- the server ----------

describe('the server (desktop)', { skip: IS_WIN ? 'the desktop app is macOS-only' : false }, () => {
  let dir; // the start repo
  let loc; // where new projects are made
  let fake;
  let ui;
  let ev;
  let gitConfig;
  let fakeBin;
  const saved = {};
  const PHONE_HOST = 'phone-test.tail1234.ts.net';
  const PHONE_USER = 'me@example.com';

  before(async () => {
    fake = useFakeClaude();
    dir = makeRepo({ commitInit: true });
    loc = path.join(fake.scratch, 'Projects');
    mkdirSync(loc);
    gitConfig = path.join(fake.scratch, 'gitconfig');
    writeFileSync(gitConfig, '[user]\n\tname = Ada\n\temail = ada@example.com\n');
    // A fake `tailscale` for the phone (paired device) checks.
    fakeBin = path.join(fake.scratch, 'bin');
    mkdirSync(fakeBin);
    const status = JSON.stringify({
      BackendState: 'Running',
      Self: { DNSName: `${PHONE_HOST}.`, UserID: 1 },
      User: { 1: { LoginName: PHONE_USER } },
      CertDomains: [PHONE_HOST],
    });
    writeFileSync(
      path.join(fakeBin, 'tailscale'),
      `#!/bin/sh\nif [ "$1" = status ]; then echo '${status}'; exit 0; fi\nif [ "$1 $2" = "serve status" ]; then echo '{}'; exit 0; fi\nexit 0\n`,
    );
    chmodSync(path.join(fakeBin, 'tailscale'), 0o755);
    for (const [k, v] of Object.entries({
      GIT_CONFIG_GLOBAL: gitConfig,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: undefined,
      GIT_AUTHOR_EMAIL: undefined,
      GIT_COMMITTER_NAME: undefined,
      GIT_COMMITTER_EMAIL: undefined,
      EMAIL: undefined,
      PATH: `${fakeBin}${path.delimiter}${process.env.PATH}`,
    })) {
      saved[k] = process.env[k];
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    fake.script('normal-turn', { FAKE_CLAUDE_WRITE_SESSION: '1' });
    ui = await startUi(dir, { desktop: true });
    ev = await openEvents(ui);
  });

  after(async () => {
    if (ev) ev.close();
    if (ui) await ui.close();
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    removeDir(dir);
    if (fake) fake.cleanup();
  });

  const scratchPath = (chatId, p) => `/api/repos/chat-${chatId}${p}`;
  // A server-wide path that helpers.repoPath would prefix (it isn't in SERVER_WIDE): fetched as is.
  const globalGet = async (p) => {
    process.env.SHIPLINE_HOME = ui.home;
    const r = await fetch(`${ui.base}${p}`, { headers: { cookie: ui.cookie } });
    const text = await r.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      // not JSON
    }
    return { status: r.status, json, text };
  };
  const newChat = async () => {
    const r = await api(ui, 'POST', '/api/chats-folderless');
    assert.equal(r.status, 200, r.text);
    return r.json;
  };
  const scratchRootOf = (chatId) => path.join(realpathSync(path.join(ui.home, 'chats')), chatId);
  // Sends the first message and waits for the turn's result.
  const startScratch = async (chatId, message = 'hello there') => {
    const since = ev.mark();
    const r = await api(ui, 'POST', scratchPath(chatId, '/chats'), { body: { message } });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.id, chatId, 'the chat id is the chats.json id');
    return since;
  };

  describe('routes', () => {
    test('create, list (newest first) and delete folderless chats', async () => {
      const a = await newChat();
      assert.ok(isChatId(a.id));
      assert.equal(a.repoId, `chat-${a.id}`);
      const b = await newChat();
      const list = await api(ui, 'GET', '/api/chats-folderless');
      assert.equal(list.status, 200);
      const ids = list.json.chats.map((c) => c.id);
      assert.ok(ids.indexOf(b.id) < ids.indexOf(a.id), 'newest first');
      const entry = list.json.chats.find((c) => c.id === a.id);
      assert.equal(entry.repoId, `chat-${a.id}`);
      assert.equal(entry.movedTo, null);
      assert.ok(
        entry.lastActive === null || typeof entry.lastActive === 'string',
        'lastActive: an ISO time, or null before the first message',
      );
      assert.equal(typeof list.json.projectsLocation, 'string');
      const del = await api(ui, 'DELETE', `/api/chats-folderless/${b.id}`);
      assert.equal(del.status, 200, del.text);
      assert.ok(
        !(await api(ui, 'GET', '/api/chats-folderless')).json.chats.some((c) => c.id === b.id),
      );
      assert.equal(existsSync(path.join(ui.home, 'chats', b.id)), false);
      assert.equal((await api(ui, 'DELETE', `/api/chats-folderless/${b.id}`)).status, 404);
      assert.equal(
        (await api(ui, 'GET', `/api/repos/chat-${b.id}/chats`)).status,
        404,
        'a deleted chat has no context',
      );
      await api(ui, 'DELETE', `/api/chats-folderless/${a.id}`);
    });

    test('POST /api/chats uses the chats.json id; a second call is 409 chat-exists; the title comes from the message', async () => {
      const { id } = await newChat();
      fake.script('normal-turn', { FAKE_CLAUDE_WRITE_SESSION: '1' });
      const since = await startScratch(id, 'Tell me about\nHTTP caching');
      await ev.waitFor(isEventType(id, 'result'), WAIT_MS, since);
      const run = fake.runs().at(-1);
      assert.equal(run.argv[run.argv.indexOf('--session-id') + 1], id);
      assert.equal(realpathSync(run.cwd), scratchRootOf(id), 'claude runs in the private folder');
      assert.ok(
        run.argv.includes('--settings') &&
          run.argv.includes('--append-system-prompt-file') &&
          run.argv.includes('--plugin-dir'),
      );
      assert.equal(
        run.argv[run.argv.indexOf('--settings') + 1],
        path.join(ui.home, 'chats', 'settings.json'),
      );
      const again = await api(ui, 'POST', scratchPath(id, '/chats'), {
        body: { message: 'again' },
      });
      assert.equal(again.status, 409);
      assert.equal(again.json.error.code, 'chat-exists');
      assert.equal(getScratchChat(id).title, 'Tell me about HTTP caching');
      const repo = await globalGet(`/api/chats/${id}/repo`);
      assert.equal(repo.status, 200, repo.text);
      assert.deepEqual(
        repo.json,
        { repoId: `chat-${id}`, scratch: true },
        'chatRepo resolves a folderless chat',
      );
      assert.equal((await globalGet(`/api/chats/${UUID_A}/repo`)).status, 404);
      await api(ui, 'POST', scratchPath(id, `/chats/${id}/stop`));
    });

    test('every mounted scratch route answers non-500; unmounted ones (dev, pr, shell, tasks, trust …) are 404', async () => {
      const { id } = await newChat();
      fake.script('normal-turn', { FAKE_CLAUDE_WRITE_SESSION: '1' });
      const since = await startScratch(id);
      await ev.waitFor(isEventType(id, 'result'), WAIT_MS, since);
      const mounted = [
        ['GET', '/status'],
        ['GET', '/chats'],
        ['GET', `/chats/${id}`],
        ['GET', `/chats/${id}/events`],
        ['GET', `/chats/${id}/anchors`],
        ['GET', `/chats/${id}/agents`],
        ['GET', `/chats/${id}/agents/nope`, { routeOnly: false }],
        ['GET', `/chats/${id}/images/t:nope:0`, { routeOnly: false }],
        ['GET', '/chat/commands'],
        ['GET', '/chat/controls'],
        ['POST', '/chat/controls', { body: {} }],
        ['PUT', `/chats/${id}/queue`, { body: { text: 'later' } }],
        ['DELETE', `/chats/${id}/queue`],
        ['POST', `/chats/${id}/message`, { body: {} }],
        ['POST', '/prompts/nope', { body: { decision: 'deny' }, routeOnly: false }],
        ['POST', '/relay', { body: {}, origin: null }],
        ['POST', '/project/request', { body: {}, origin: null }],
        ['POST', `/chats/${id}/interrupt`],
        ['POST', `/chats/${id}/stop`],
        ['POST', `/chats/${id}/continue`, { body: {} }],
        ['POST', `/chats/${id}/kill`, { routeOnly: false }], // 404 not-found: nothing is left running
      ];
      for (const [method, p, o = {}] of mounted) {
        const r = await api(ui, method, scratchPath(id, p), {
          body: o.body,
          ...(o.origin !== undefined ? { origin: o.origin } : {}),
        });
        assert.ok(r.status < 500, `${method} ${p}: ${r.status} ${r.text}`);
        if (o.routeOnly !== false)
          assert.ok(
            !(r.status === 404 && r.json && r.json.error.code === 'not-found'),
            `${method} ${p} is mounted`,
          );
      }
      const offer = await api(ui, 'POST', scratchPath(id, '/project/offer'), {
        body: { name: 'from the header' },
      });
      assert.equal(offer.status, 200, offer.text);
      assert.equal(typeof offer.json.id, 'string');
      const notNow = await api(ui, 'POST', scratchPath(id, `/prompts/${offer.json.id}`), {
        body: { decision: 'deny' },
      });
      assert.equal(notNow.status, 200, notNow.text);

      const unmounted = [
        ['GET', `/chats/${id}/dev`],
        ['POST', `/chats/${id}/dev`],
        ['GET', `/chats/${id}/pr`],
        ['GET', '/pr'],
        ['POST', `/chats/${id}/shell`],
        ['GET', '/chats/new-info'],
        ['GET', '/dev/override'],
        ['POST', '/trust'],
        ['GET', '/tasks'],
        ['GET', '/setup'],
        ['GET', '/worktrees'],
        ['GET', '/git/status'],
      ];
      for (const [method, p] of unmounted) {
        const r = await api(ui, method, scratchPath(id, p), {
          body: method === 'GET' ? undefined : {},
        });
        assert.equal(r.status, 404, `${method} ${p}: ${r.status} ${r.text}`);
      }
    });

    test('the web tools are allowed by the scratch relay itself, with no approval card', async () => {
      const { id } = await newChat();
      fake.script('scratch-web', { FAKE_CLAUDE_WRITE_SESSION: '1' });
      const since = await startScratch(id, 'search the web');
      await ev.waitFor(isEventType(id, 'result'), WAIT_MS, since);
      const answers = fake.relayAnswers();
      assert.equal(answers.length, 1);
      assert.equal(answers[0].answer.behavior, 'allow');
      assert.ok(
        !ev.events.slice(since).some((e) => e.type === 'prompt' && e.data.chatId === id),
        'no card',
      );
      await api(ui, 'POST', scratchPath(id, `/chats/${id}/stop`));
    });
  });

  describe('scratch is never listed as a project', () => {
    test('after loading a scratch context: absent from /api/projects, overview, the chat list and usage listRepos', async () => {
      const { id } = await newChat();
      const root = scratchRootOf(id);
      assert.equal(
        (await api(ui, 'GET', scratchPath(id, '/chats'))).status,
        200,
        'the context is loaded',
      );
      const projects = await api(ui, 'GET', '/api/projects');
      assert.equal(projects.status, 200);
      assert.ok(!projects.text.includes(id), '/api/projects');
      assert.ok(!projects.text.includes(root));
      const overview = await api(ui, 'GET', '/api/overview');
      assert.equal(overview.status, 200);
      assert.ok(!overview.text.includes(id), '/api/overview');
      const chats = await globalGet('/api/chats');
      assert.ok(!chats.text.includes(`chat-${id}`), '/api/chats');
      const sse = ev.events.filter((e) => e.type === 'projects');
      assert.ok(!sse.some((e) => JSON.stringify(e.data).includes(id)), 'the projects SSE event');
      process.env.SHIPLINE_HOME = ui.home;
      const repos = listRepos();
      assert.ok(
        !repos.some((r) => r.repoId === `chat-${id}` || r.root === root),
        'usage listRepos',
      );
      const usage = await api(ui, 'GET', '/api/usage');
      assert.ok(usage.status < 500);
      assert.ok(!usage.text.includes(`chat-${id}`));
    });
  });

  describe('project/create errors', () => {
    let id;
    before(async () => {
      ({ id } = await newChat());
    });
    const create = (body) => api(ui, 'POST', scratchPath(id, '/project/create'), { body });

    test('bad-dir: relative, missing or not a folder', async () => {
      for (const parent of ['relative/path', path.join(loc, 'nope'), undefined]) {
        const r = await create({ name: 'x', parent });
        assert.equal(r.status, 400, r.text);
        assert.equal(r.json.error.code, 'bad-dir');
      }
      const file = path.join(fake.scratch, 'a-file');
      writeFileSync(file, '');
      assert.equal((await create({ name: 'x', parent: file })).json.error.code, 'bad-dir');
    });

    test('init-not-here: the disk root and /usr', async () => {
      for (const parent of ['/', '/usr']) {
        const r = await create({ name: 'x', parent });
        assert.equal(r.status, 409, r.text);
        assert.equal(r.json.error.code, 'init-not-here');
      }
      assert.equal(existsSync('/x'), false);
    });

    test('already-git: the parent is inside a repository', async () => {
      const r = await create({ name: 'nested', parent: path.join(dir, 'src') });
      assert.equal(r.status, 409, r.text);
      assert.equal(r.json.error.code, 'already-git');
      assert.equal(existsSync(path.join(dir, 'src', 'nested')), false);
    });

    test('bad-name and exists', async () => {
      for (const name of ['', '..', 'a/b', 'con', 42]) {
        const r = await create({ name, parent: loc });
        assert.equal(r.status, 400, `${JSON.stringify(name)}: ${r.text}`);
        assert.equal(r.json.error.code, 'bad-name');
      }
      mkdirSync(path.join(loc, 'taken'));
      const r = await create({ name: 'taken', parent: loc });
      assert.equal(r.status, 409);
      assert.equal(r.json.error.code, 'exists');
    });

    test('git-identity: 409 and nothing is made', async () => {
      const before = readFileSync(gitConfig, 'utf8');
      writeFileSync(gitConfig, '');
      try {
        const r = await create({ name: 'no-identity', parent: loc });
        assert.equal(r.status, 409, r.text);
        assert.equal(r.json.error.code, 'git-identity');
        assert.equal(existsSync(path.join(loc, 'no-identity')), false);
      } finally {
        writeFileSync(gitConfig, before);
      }
    });

    test('a chat that never started: 409 chat-empty, and nothing is made', async () => {
      const r = await create({ name: 'too-early', parent: loc });
      assert.equal(r.status, 409, r.text);
      assert.equal(r.json.error.code, 'chat-empty');
      assert.equal(existsSync(path.join(loc, 'too-early')), false);
    });

    test('a paired device: project/create and projectsLocation are 403 laptop-only', async () => {
      const on = await api(ui, 'POST', '/api/remote', { body: { enabled: true } });
      assert.equal(on.status, 200, on.text);
      const pair = await api(ui, 'POST', '/api/remote/pair');
      assert.equal(pair.status, 200, pair.text);
      const code = new URL(pair.json.url).searchParams.get('c');
      const phoneHeaders = {
        host: PHONE_HOST,
        'tailscale-user-login': PHONE_USER,
        'content-type': 'application/json',
      };
      const claim = await rawRequest(ui.port, {
        method: 'POST',
        path: '/api/remote/claim',
        headers: { ...phoneHeaders, origin: `https://${PHONE_HOST}` },
        body: JSON.stringify({ code, name: 'Phone' }),
      });
      assert.equal(claim.status, 200, claim.text);
      const cookie = [].concat(claim.headers['set-cookie'])[0].split(';')[0];
      const phone = (method, p, body) =>
        rawRequest(ui.port, {
          method,
          path: p,
          headers: {
            ...phoneHeaders,
            cookie,
            ...(method === 'GET' ? {} : { origin: `https://${PHONE_HOST}` }),
          },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
      // The phone can list and open folderless chats …
      assert.equal((await phone('GET', '/api/chats-folderless')).status, 200);
      // … but not create a project, nor change where projects go.
      const r = await phone('POST', scratchPath(id, '/project/create'), {
        name: 'from-phone',
        parent: loc,
      });
      assert.equal(r.status, 403, r.text);
      assert.equal(r.json.error.code, 'laptop-only');
      assert.equal(existsSync(path.join(loc, 'from-phone')), false);
      // … nor delete a folderless chat (it removes the conversation from Claude's history).
      const del = await phone('DELETE', `/api/chats-folderless/${id}`);
      assert.equal(del.status, 403, del.text);
      assert.equal(del.json.error.code, 'laptop-only');
      const pref = await phone('POST', '/api/preferences', { projectsLocation: loc });
      assert.equal(pref.status, 403, pref.text);
      assert.equal(pref.json.error.code, 'laptop-only');
      // The offer stays open to the phone (it shows "Finish this on your computer").
      const offer = await phone('POST', scratchPath(id, '/project/offer'), {});
      assert.equal(offer.status, 200, offer.text);
      const notNow = await phone('POST', scratchPath(id, `/prompts/${offer.json.id}`), {
        decision: 'deny',
      });
      assert.equal(notNow.status, 200, notNow.text);
      await api(ui, 'POST', '/api/remote', { body: { enabled: false } });
    });
  });

  describe('relay request_project with the fake claude', () => {
    const isProjectCard = (id) => (e) =>
      e.type === 'prompt' && e.data.chatId === id && e.data.kind === 'project';

    test('the project card appears with no approval card; Not now answers declined', async () => {
      const { id } = await newChat();
      fake.script('request-project', { FAKE_CLAUDE_WRITE_SESSION: '1' });
      const since = await startScratch(id, 'build a small todo app');
      const card = await ev.waitFor(isProjectCard(id), WAIT_MS, since);
      assert.equal(card.data.offer, false);
      assert.deepEqual(card.data.input, {
        name: 'todo-app',
        reason: 'A small todo app needs files and code.',
      });
      assert.equal(card.data.repoId, `chat-${id}`);
      const r = await api(ui, 'POST', scratchPath(id, `/prompts/${card.data.id}`), {
        body: { decision: 'deny' },
      });
      assert.equal(r.status, 200, r.text);
      await ev.waitFor(isEventType(id, 'result'), WAIT_MS, since);
      const answers = await waitUntil(
        () => (fake.relayAnswers().length ? fake.relayAnswers() : null),
        WAIT_MS,
      );
      assert.deepEqual(
        answers.map((a) => a.answer),
        [{ result: 'declined' }],
      );
      assert.ok(
        answers[0].handshake.list.result.tools.some((t) => t.name === 'request_project'),
        'the relay lists request_project here',
      );
      assert.ok(
        !ev.events
          .slice(since)
          .some((e) => e.type === 'prompt' && e.data.chatId === id && e.data.kind !== 'project'),
        'no approval card',
      );
      assert.equal(getScratchChat(id).movedTo, null);
      await api(ui, 'POST', scratchPath(id, `/chats/${id}/stop`));
    });

    test('Create: created, the chat continues in the new project with the same id, the continue line, movedTo, one empty commit; Delete keeps the project copy', async () => {
      const { id } = await newChat();
      const scratchRoot = scratchRootOf(id);
      fake.script('request-project', { FAKE_CLAUDE_WRITE_SESSION: '1' });
      const since = await startScratch(id, 'build a small todo app');
      const card = await ev.waitFor(isProjectCard(id), WAIT_MS, since);
      assert.ok(existsSync(sessionPath(scratchRoot, id)), 'the scratch session file exists');
      const relayFile = process.env.FAKE_CLAUDE_RELAY_OUT;
      // The resumed claude in the new project: a normal turn, recording what it is sent.
      const stdinOut = path.join(fake.scratch, 'stdin-move.jsonl');
      fake.script('normal-turn', {
        FAKE_CLAUDE_WRITE_SESSION: '1',
        FAKE_CLAUDE_STDIN_OUT: stdinOut,
      });

      const r = await api(ui, 'POST', scratchPath(id, '/project/create'), {
        body: { name: 'todo-app', parent: loc, promptId: card.data.id },
      });
      assert.equal(r.status, 200, r.text);
      const root = path.join(loc, 'todo-app');
      assert.equal(r.json.mode, 'resume');
      assert.equal(r.json.chatId, id, 'the same chat id');
      assert.equal(realpathSync(r.json.root), realpathSync(root));
      const repoId = r.json.repoId;

      // The waiting call got `created`.
      const answers = readFileSync(relayFile, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l));
      assert.equal(answers.length, 1);
      assert.equal(answers[0].answer.result, 'created');
      assert.equal(realpathSync(answers[0].answer.root), realpathSync(root));

      // One empty commit on main, nothing committed into the repo.
      assert.equal(git(root, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
      assert.equal(git(root, 'rev-list', '--count', 'HEAD'), '1');
      assert.equal(git(root, 'log', '--format=%s'), 'Initial commit');
      assert.equal(git(root, 'show', '--stat', '--format=', 'HEAD'), '');

      // The session was copied, and the chat resumed there with the same id and the continue line.
      const real = realpathSync(root);
      assert.ok(existsSync(sessionPath(real, id)), 'the session file is copied into the project');
      assert.ok(existsSync(sessionPath(scratchRoot, id)), 'the source stays until Delete');
      const run = await waitUntil(
        () => fake.runs().find((x) => x.argv.includes('--resume')),
        WAIT_MS,
      );
      assert.equal(run.argv[run.argv.indexOf('--resume') + 1], id);
      assert.equal(realpathSync(run.cwd), real);
      const sent = await waitUntil(
        () => (existsSync(stdinOut) ? readFileSync(stdinOut, 'utf8') : null),
        WAIT_MS,
      );
      assert.ok(
        sent.includes(`The project folder is ready at ${real}; continue.`) ||
          sent.includes(`The project folder is ready at ${root}; continue.`),
        sent,
      );
      assert.ok(getChat(real, id), 'the project lists the chat');

      // The folderless entry is marked moved; chatRepo now resolves the project.
      const entry = getScratchChat(id);
      assert.equal(entry.movedTo.repoId, repoId);
      assert.equal(entry.movedTo.chatId, id);
      const listed = (await api(ui, 'GET', '/api/chats-folderless')).json.chats.find(
        (c) => c.id === id,
      );
      assert.equal(listed.movedTo.name, 'todo-app');
      assert.equal((await globalGet(`/api/chats/${id}/repo`)).json.repoId, repoId);
      assert.equal(
        (await api(ui, 'GET', scratchPath(id, '/chats'))).status,
        410,
        'the scratch context is gone (chat-moved)',
      );
      const projects = await api(ui, 'GET', '/api/projects');
      assert.ok(
        projects.json.some((p) => p.id === repoId),
        'the new project is listed',
      );
      const prefs = await api(ui, 'GET', '/api/preferences');
      assert.equal(prefs.json.projectsLocation, loc, 'the location is remembered');

      // A moved chat's Claude session in the project counts toward it in usage.
      process.env.SHIPLINE_HOME = ui.home;
      assert.ok(
        listRepos()
          .find((x) => x.repoId === repoId)
          .sessionIds.has(id),
      );

      // Stop the resumed chat, then delete the folderless entry: only the scratch copy goes.
      await api(ui, 'POST', `/api/repos/${repoId}/chats/${id}/stop`);
      const del = await api(ui, 'DELETE', `/api/chats-folderless/${id}`);
      assert.equal(del.status, 200, del.text);
      assert.equal(
        existsSync(sessionPath(scratchRoot, id)),
        false,
        'the scratch session file is removed',
      );
      assert.ok(existsSync(sessionPath(real, id)), "the project's copy survives");
      assert.ok(existsSync(path.join(real, '.git')));
      assert.ok((await api(ui, 'GET', '/api/projects')).json.some((p) => p.id === repoId));
    });
  });

  describe('chats without a folder: mode and the Create race', () => {
    const isProjectCard = (id) => (e) =>
      e.type === 'prompt' && e.data.chatId === id && e.data.kind === 'project';

    test('a permissionMode change is accepted like any chat\'s (no 400 for a folderless chat)', async () => {
      const { id } = await newChat();
      for (const body of [
        { permissionMode: 'acceptEdits' },
        { effort: 'low', permissionMode: 'auto' },
        { effort: 'low' },
      ]) {
        const r = await api(ui, 'POST', scratchPath(id, '/chat/controls'), { body });
        assert.equal(r.status, 200, r.text);
        assert.equal(r.json.applied, 'next-start');
      }
    });

    const setDefaults = (chatDefaults) =>
      api(ui, 'POST', '/api/preferences', { body: { chatDefaults } });
    const DEFAULTS = { model: 'opus', effort: 'high', permissionMode: 'auto' };

    test('a scratch chat starts with the Settings defaults, Auto included, whatever the saved controls say', async () => {
      const { id } = await newChat();
      const stateDir = uiStateDir(scratchRootOf(id));
      mkdirSync(stateDir, { recursive: true });
      writeFileSync(
        path.join(stateDir, 'controls.json'),
        JSON.stringify({ permissionMode: 'acceptEdits' }),
      );
      fake.script('normal-turn', { FAKE_CLAUDE_WRITE_SESSION: '1' });
      const since = await startScratch(id);
      await ev.waitFor(isEventType(id, 'result'), WAIT_MS, since);
      const run = fake.runs().find((x) => x.argv.includes(id));
      assert.ok(run, 'claude was started');
      const flag = (f) => run.argv[run.argv.indexOf(f) + 1];
      assert.equal(flag('--permission-mode'), 'auto');
      assert.equal(flag('--model'), 'opus');
      assert.equal(flag('--effort'), 'high');
      assert.ok(!run.argv.includes('acceptEdits'));
      // The attachments folder of this chat, and no other, is added.
      assert.equal(flag('--add-dir'), path.join(ui.home, 'attachments', id));
      assert.equal(run.argv.filter((a) => a === '--add-dir').length, 1);
      await api(ui, 'POST', scratchPath(id, `/chats/${id}/stop`));
    });

    test('a model without Auto starts in Manual, with the note; the controls on the start call pick the model', async () => {
      const { id } = await newChat();
      const stateDir = uiStateDir(scratchRootOf(id));
      mkdirSync(stateDir, { recursive: true });
      writeFileSync(
        path.join(stateDir, 'controls.json'),
        JSON.stringify({
          models: [
            {
              value: 'haiku',
              displayName: 'Haiku',
              supportsEffort: false,
              supportedEffortLevels: [],
              supportsAutoMode: false,
            },
          ],
        }),
      );
      // The New chat screen's picks travel with the first message (validated like a controls change).
      const bad = await api(ui, 'POST', scratchPath(id, '/chats'), {
        body: { message: 'hi', controls: { permissionMode: 'bypassPermissions' } },
      });
      assert.equal(bad.status, 400, bad.text);
      assert.equal(bad.json.error.code, 'bad-control');
      const before = await api(ui, 'GET', scratchPath(id, '/chat/controls'));
      assert.equal(before.status, 200, before.text);
      fake.script('normal-turn', { FAKE_CLAUDE_WRITE_SESSION: '1' });
      const since = ev.mark();
      const r = await api(ui, 'POST', scratchPath(id, '/chats'), {
        body: { message: 'hi', controls: { model: 'haiku' } },
      });
      assert.equal(r.status, 200, r.text);
      await ev.waitFor(isEventType(id, 'result'), WAIT_MS, since);
      const run = fake.runs().find((x) => x.argv.includes(id));
      const flag = (f) => run.argv[run.argv.indexOf(f) + 1];
      assert.equal(flag('--model'), 'haiku');
      assert.equal(flag('--permission-mode'), 'manual');
      assert.ok(!run.argv.includes('--effort'), 'Haiku takes no effort level');
      const c = await api(ui, 'GET', scratchPath(id, `/chat/controls?chat=${id}`));
      assert.match(c.json.note, /Haiku doesn't support Auto, so this chat asks before using tools/);
      // Changing the mode answers the note.
      const set = await api(ui, 'POST', scratchPath(id, '/chat/controls'), {
        body: { chat: id, permissionMode: 'plan' },
      });
      assert.equal(set.status, 200, set.text);
      await waitUntil(async () => {
        const x = await api(ui, 'GET', scratchPath(id, `/chat/controls?chat=${id}`));
        return x.json.note === null && x.json.permissionMode === 'plan';
      }, WAIT_MS);
      await api(ui, 'POST', scratchPath(id, `/chats/${id}/stop`));
    });

    test('changing a chat\'s controls does not change the next chat; Settings do', async () => {
      const a = await newChat();
      fake.script('normal-turn', { FAKE_CLAUDE_WRITE_SESSION: '1' });
      let since = await startScratch(a.id);
      await ev.waitFor(isEventType(a.id, 'result'), WAIT_MS, since);
      const set = await api(ui, 'POST', scratchPath(a.id, '/chat/controls'), {
        body: { chat: a.id, permissionMode: 'plan' },
      });
      assert.equal(set.status, 200, set.text);
      await api(ui, 'POST', scratchPath(a.id, `/chats/${a.id}/stop`));
      const b = await newChat();
      const next = await api(ui, 'GET', scratchPath(b.id, '/chat/controls'));
      assert.deepEqual(
        [next.json.model, next.json.effort, next.json.permissionMode],
        ['opus', 'high', 'auto'],
      );
      assert.equal((await setDefaults({ permissionMode: 'acceptEdits' })).status, 200);
      try {
        const after = await api(ui, 'GET', scratchPath(b.id, '/chat/controls'));
        assert.equal(after.json.permissionMode, 'acceptEdits');
      } finally {
        await setDefaults(DEFAULTS);
      }
    });

    test('a file attached to a folderless chat travels inside the message as a document block; the chat keeps a copy', async () => {
      const { id } = await newChat();
      const up = (name, buf) =>
        fetch(`${ui.base}${scratchPath(id, `/attachments?name=${encodeURIComponent(name)}`)}`, {
          method: 'POST',
          headers: { cookie: ui.cookie, origin: ui.origin, 'content-type': 'application/octet-stream' },
          body: buf,
        }).then(async (x) => ({ status: x.status, json: await x.json() }));
      const pdf = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Page >>\nendobj\n%%EOF\n');
      const txt = await up('notes.txt', Buffer.from('plain notes\n'));
      const doc = await up('paper.pdf', pdf);
      assert.equal(txt.status, 200, JSON.stringify(txt.json));
      assert.equal(doc.status, 200, JSON.stringify(doc.json));
      const stdinOut = path.join(fake.scratch, `stdin-inline-${id}.jsonl`);
      fake.script('normal-turn', {
        FAKE_CLAUDE_WRITE_SESSION: '1',
        FAKE_CLAUDE_STDIN_OUT: stdinOut,
      });
      const since = ev.mark();
      const r = await api(ui, 'POST', scratchPath(id, '/chats'), {
        body: { message: '', files: [txt.json.id, doc.json.id] },
      });
      assert.equal(r.status, 200, r.text);
      await ev.waitFor(isEventType(id, 'result'), WAIT_MS, since);
      try {
        const sent = JSON.parse(readFileSync(stdinOut, 'utf8').split('\n').filter(Boolean)[0]);
        const content = sent.message.content;
        assert.deepEqual(content.slice(0, 2), [
          {
            type: 'document',
            title: 'notes.txt',
            source: { type: 'text', media_type: 'text/plain', data: 'plain notes\n' },
          },
          {
            type: 'document',
            title: 'paper.pdf',
            source: { type: 'base64', media_type: 'application/pdf', data: pdf.toString('base64') },
          },
        ]);
        const last = content[content.length - 1];
        assert.equal(last.type, 'text');
        assert.ok(last.text.startsWith('Attached files (their contents are included above):'));
        assert.ok(last.text.includes(path.join(ui.home, 'attachments', id, txt.json.id, 'notes.txt')));
        assert.equal(getScratchChat(id).title, 'notes.txt', 'a files-only chat is titled by its first file');
        // The files are kept for the chips.
        assert.ok(existsSync(path.join(ui.home, 'attachments', id, doc.json.id, 'paper.pdf')));
        const dl = await fetch(
          `${ui.base}${scratchPath(id, `/chats/${id}/attachments/${doc.json.id}/paper.pdf`)}`,
          { headers: { cookie: ui.cookie } },
        );
        assert.equal(dl.status, 200);
        assert.equal(dl.headers.get('content-type'), 'application/pdf');
      } finally {
        delete process.env.FAKE_CLAUDE_STDIN_OUT;
        await api(ui, 'POST', scratchPath(id, `/chats/${id}/stop`));
      }
    });

    // Raw upload to a folderless chat's context.
    const upload = (id, name, buf) =>
      fetch(`${ui.base}${scratchPath(id, `/attachments?name=${encodeURIComponent(name)}`)}`, {
        method: 'POST',
        headers: { cookie: ui.cookie, origin: ui.origin, 'content-type': 'application/octet-stream' },
        body: buf,
      }).then(async (x) => ({ status: x.status, json: await x.json() }));
    // A PDF-looking file with `pages` page objects, padded to `size` bytes.
    const fakePdf = (pages, size = 0) => {
      const head = `%PDF-1.4\n${'<< /Type /Page >>\n'.repeat(pages)}`;
      return Buffer.concat([Buffer.from(head), Buffer.alloc(Math.max(0, size - head.length), 0x20)]);
    };

    test('inline limits: a 500 KB text file is refused at upload; three 9 MB PDFs in one message pass 20 MB in total and are refused', async () => {
      const { id } = await newChat();
      const big = await upload(id, 'big.txt', Buffer.alloc(500 * 1024, 'a'));
      assert.equal(big.status, 413, JSON.stringify(big.json));
      assert.equal(big.json.error.code, 'inline-limit');
      assert.match(big.json.error.message, /Open a folder to attach bigger files/);
      const ids = [];
      for (const n of ['a', 'b', 'c']) {
        const u = await upload(id, `${n}.pdf`, fakePdf(1, 9 * 1024 * 1024));
        assert.equal(u.status, 200, JSON.stringify(u.json));
        ids.push(u.json.id);
      }
      const refused = await api(ui, 'POST', scratchPath(id, '/chats'), {
        body: { message: 'read these', files: ids },
      });
      assert.equal(refused.status, 413, refused.text);
      assert.equal(refused.json.error.code, 'inline-limit');
      assert.equal(listChats(scratchRootOf(id)).length, 0, 'nothing was started');
      assert.ok(
        existsSync(path.join(ui.home, 'attachments', 'pending', ids[0])),
        'the uploads stay pending, so a smaller message can still use them',
      );
    });

    test('inline limits: a 60-page PDF sent twice is refused the second time (100 pages per chat)', async () => {
      const { id } = await newChat();
      const first = await upload(id, 'one.pdf', fakePdf(60));
      const second = await upload(id, 'two.pdf', fakePdf(60));
      assert.equal(first.status, 200, JSON.stringify(first.json));
      fake.script('normal-turn', { FAKE_CLAUDE_WRITE_SESSION: '1' });
      const since = ev.mark();
      const r = await api(ui, 'POST', scratchPath(id, '/chats'), {
        body: { message: 'first', files: [first.json.id] },
      });
      assert.equal(r.status, 200, r.text);
      await ev.waitFor(isEventType(id, 'result'), WAIT_MS, since);
      try {
        assert.deepEqual(getChat(scratchRootOf(id), id).inline_bytes.pdfPages, 60);
        const again = await api(ui, 'POST', scratchPath(id, `/chats/${id}/message`), {
          body: { text: 'second', files: [second.json.id] },
        });
        assert.equal(again.status, 413, again.text);
        assert.equal(again.json.error.code, 'inline-limit');
      } finally {
        await api(ui, 'POST', scratchPath(id, `/chats/${id}/stop`));
      }
    });

    test('deleting a moved entry keeps the files when the chat kept its id, and removes them when it went by brief', async () => {
      const keep = await newChat();
      const gone = await newChat();
      for (const [chat, movedId] of [
        [keep, keep.id],
        [gone, '33333333-4444-4555-8666-777777777777'],
      ]) {
        const dir = path.join(ui.home, 'attachments', chat.id, 'abcdef0123456789');
        mkdirSync(dir, { recursive: true });
        writeFileSync(path.join(dir, 'f.txt'), 'x');
        process.env.SHIPLINE_HOME = ui.home;
        markScratchMoved(chat.id, {
          repoId: 'abcdef012345',
          root: path.join(loc, 'p'),
          chatId: movedId,
          at: new Date().toISOString(),
        });
        const del = await api(ui, 'DELETE', `/api/chats-folderless/${chat.id}`);
        assert.equal(del.status, 200, del.text);
      }
      assert.ok(existsSync(path.join(ui.home, 'attachments', keep.id)), 'the project chat owns them');
      assert.equal(existsSync(path.join(ui.home, 'attachments', gone.id)), false);
      rmSync(path.join(ui.home, 'attachments', keep.id), { recursive: true, force: true });
    });

    test('Create with a stale card id answers the waiting call at once (no 60 s wait)', async () => {
      const { id } = await newChat();
      fake.script('request-project', { FAKE_CLAUDE_WRITE_SESSION: '1' });
      const since = await startScratch(id, 'build a small blog');
      await ev.waitFor(isProjectCard(id), WAIT_MS, since);
      const relayFile = process.env.FAKE_CLAUDE_RELAY_OUT;
      fake.script('normal-turn', { FAKE_CLAUDE_WRITE_SESSION: '1' });
      const started = Date.now();
      const r = await api(ui, 'POST', scratchPath(id, '/project/create'), {
        body: { name: 'blog-app', parent: loc, promptId: 'an-older-offer-card' },
      });
      assert.equal(r.status, 200, r.text);
      assert.ok(Date.now() - started < 20_000, `Create took ${Date.now() - started} ms`);
      const answers = readFileSync(relayFile, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l));
      assert.equal(answers.at(-1).answer.result, 'created');
      await api(ui, 'POST', `/api/repos/${r.json.repoId}/chats/${id}/stop`);
    });
  });

  describe('Create when nothing can be carried over', () => {
    const isProjectCard = (id) => (e) =>
      e.type === 'prompt' && e.data.chatId === id && e.data.kind === 'project';
    test("resume and brief both fail: mode 'kept', the folderless chat is not marked moved and still opens", async () => {
      const { id } = await newChat();
      fake.script('request-project', { FAKE_CLAUDE_WRITE_SESSION: '1' });
      const since = await startScratch(id, 'build a small notes app');
      const card = await ev.waitFor(isProjectCard(id), WAIT_MS, since);
      // Every claude from here on exits before starting: the resume in the project, the brief and the new chat.
      fake.script('resume-fail');

      const r = await api(ui, 'POST', scratchPath(id, '/project/create'), {
        body: { name: 'notes-app', parent: loc, promptId: card.data.id },
      });
      assert.equal(r.status, 200, r.text);
      assert.equal(r.json.mode, 'kept');
      assert.notEqual(r.json.chatId, id, 'a new chat in the project');
      assert.ok(existsSync(path.join(loc, 'notes-app', '.git')), 'the project exists');

      // Detailed design 12: nothing is lost. The entry is not marked moved and the conversation still opens.
      assert.equal(getScratchChat(id).movedTo, null);
      const listed = (await api(ui, 'GET', '/api/chats-folderless')).json.chats.find(
        (c) => c.id === id,
      );
      assert.equal(listed.movedTo, null);
      assert.equal(
        (await api(ui, 'GET', scratchPath(id, '/chats'))).status,
        200,
        'the folderless chat still opens',
      );
      assert.equal((await globalGet(`/api/chats/${id}/repo`)).json.repoId, `chat-${id}`);
    });
  });

  describe('Delete never searches', () => {
    test("with the direct session file missing, another folder's copy with the same id survives", async () => {
      const { id } = await newChat();
      fake.script('normal-turn', { FAKE_CLAUDE_WRITE_SESSION: '1' });
      const since = await startScratch(id);
      await ev.waitFor(isEventType(id, 'result'), WAIT_MS, since);
      await api(ui, 'POST', scratchPath(id, `/chats/${id}/stop`));
      const scratchRoot = scratchRootOf(id);
      const direct = sessionPath(scratchRoot, id);
      assert.ok(existsSync(direct));
      const elsewhere = sessionPath(path.join(fake.scratch, 'some-project'), id);
      mkdirSync(path.join(path.dirname(elsewhere), id), { recursive: true });
      writeFileSync(elsewhere, '{"type":"user"}\n');
      rmSync(direct);
      const del = await api(ui, 'DELETE', `/api/chats-folderless/${id}`);
      assert.equal(del.status, 200, del.text);
      assert.ok(existsSync(elsewhere), 'the copy found by a scan is never deleted');
      assert.ok(existsSync(path.join(path.dirname(elsewhere), id)), 'nor its <id>/ folder');
      assert.equal(existsSync(scratchRoot), false);
      assert.equal(getScratchChat(id), null);
    });
  });
});
