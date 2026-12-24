// Parallel (worktree) chats for app-setup repos (docs/plans/shipline-4-0-0-app-worktree-chats.md): a repo opened in the desktop
// app with the machine setup has nothing committed, yet a second chat started while one runs gets its own git worktree. The
// worktree is recorded in machine/repos.json (never in the CLI's registry), runs with the app's own --settings, plugin and system
// prompt (also with the terminal toggle on), and is found, pruned and removed through both lists. Real git in temp repos, the
// UI server in-process on a desktop server, the fake claude. Never the real claude or ~/.claude.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, watch, writeFileSync } from 'node:fs';
import path from 'node:path';
import { IS_WIN, git, homeFor, makeRepo, removeDir, tmpDir } from '../helpers.mjs';
import { api, openEvents, sleep, startUi } from './helpers.mjs';
import { isEventType, stopChat, useFakeClaude } from './chat-helpers.mjs';
import { machinePaths, readMachineRepos, removeMachineRepo } from '../../src/machine.mjs';
import { registryFile } from '../../src/registry.mjs';
import { chatAttachmentsDir } from '../../src/ui/attachments.mjs';
import { canCreate, createChatWorktree, pruneMissing, removeChatWorktree } from '../../src/ui/worktrees.mjs';

const [major] = process.versions.node.split('.').map(Number);
const SKIP = IS_WIN ? 'the desktop app is macOS-only' : major < 22 ? 'Node 22+' : false;

// A git repo with no Shipline in it (what the app opens with mode 'machine'), one commit on main.
function makeAppRepo() {
  const dir = makeRepo({ init: false });
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }));
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'pkg');
  return dir;
}

const worktreePaths = (dir) =>
  git(dir, 'worktree', 'list', '--porcelain')
    .split('\n')
    .filter((l) => l.startsWith('worktree '))
    .map((l) => l.slice('worktree '.length));

describe('worktree chats in an app-setup repo', { skip: SKIP }, () => {
  let fake;
  let committed; // the server's start folder, a repo with Shipline committed
  let app; // the app repo (machine setup)
  let ui;
  let ev;
  let appUi; // ui, pointed at the app repo
  let registryBefore;
  const savedEnv = {};
  const dirs = [];
  const reposJson = () => readMachineRepos();
  const wtUi = (id) => ({ ...ui, repoId: id });
  const registryText = () => (existsSync(registryFile()) ? readFileSync(registryFile(), 'utf8') : null);
  const projects = async () => (await api(ui, 'GET', '/api/projects')).json;
  const post = (u, message, extra = {}) => api(u, 'POST', '/api/chats', { body: { message, ...extra } });
  const waitInit = (chat) =>
    ev.waitFor((e) => isEventType(chat.id, 'system', 'init')(e) && e.data.repoId === chat.repoId, 10_000);
  const argvOf = (chat) => {
    const wt = (reposJson().find((r) => r.id === chat.repoId) || {}).root;
    const run = fake.runs().find((r) => r.cwd === (wt || app) || r.cwd === (wt || app).replace(/^\/private/, ''));
    return run ? run.argv : null;
  };
  // Stops the chat and waits for its last event.
  const stopOf = async (chat, body = {}) => {
    const since = ev.mark();
    const r = await api(ui, 'POST', `/api/repos/${chat.repoId}/chats/${chat.id}/stop`, { body });
    if (r.status === 200)
      await ev.waitFor((e) => e.type === 'chat' && e.data.chatId === chat.id && (e.data.kind === 'ended' || e.data.kind === 'fatal'), 10_000, since).catch(() => null);
    return r;
  };

  before(async () => {
    fake = useFakeClaude();
    // No developer-global git config, so the terminal toggle plans its exclude line.
    const cfg = path.join(fake.scratch, 'gitconfig');
    writeFileSync(cfg, '');
    for (const [k, v] of Object.entries({ GIT_CONFIG_GLOBAL: cfg, GIT_CONFIG_NOSYSTEM: '1', XDG_CONFIG_HOME: path.join(fake.scratch, 'xdg') })) {
      savedEnv[k] = process.env[k];
      process.env[k] = v;
    }
    committed = makeRepo({ commitInit: true });
    app = makeAppRepo();
    dirs.push(committed, app);
    fake.script('hang');
    ui = await startUi(committed, { desktop: true });
    const r = await api(ui, 'POST', '/api/projects/open', { body: { dir: app, mode: 'machine' } });
    assert.equal(r.status, 200, r.text);
    appUi = wtUi(r.json.repoId);
    app = r.json.root; // the real path
    ev = await openEvents(ui);
    registryBefore = registryText();
  });

  after(async () => {
    if (ev) ev.close();
    if (ui) await ui.close();
    for (const d of dirs) {
      removeDir(`${d}.worktrees`);
      removeDir(d);
    }
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    if (fake) fake.cleanup();
  });

  let first; // { id, repoId }
  let second;

  test('new-info is not blocked while a chat runs, and a clean checkout means no worktree', async () => {
    let info = (await api(appUi, 'GET', '/api/chats/new-info')).json;
    assert.equal(info.blocked, null);
    assert.equal(info.worktreeWillBeCreated, false);
    first = (await post(appUi, 'First chat')).json;
    assert.equal(first.repoId, appUi.repoId, 'the first chat uses the checkout');
    await waitInit(first);
    info = (await api(appUi, 'GET', '/api/chats/new-info')).json;
    assert.equal(info.activeChats, 1);
    assert.equal(info.blocked, null);
    assert.equal(info.worktreeWillBeCreated, true);
  });

  test('a second chat while one runs makes a worktree: in repos.json with worktreeOf, never in registry.json', async () => {
    const r = await post(appUi, 'Second chat');
    assert.equal(r.status, 200, r.text);
    second = r.json;
    assert.notEqual(second.repoId, appUi.repoId);
    await waitInit(second);
    const entry = reposJson().find((e) => e.id === second.repoId);
    assert.ok(entry, 'recorded in machine/repos.json');
    assert.equal(entry.worktreeOf, appUi.repoId);
    assert.equal(entry.chatWorktree.chatId, second.id);
    assert.match(entry.chatWorktree.branch, /^chat\/[0-9a-f]{6}$/);
    assert.equal(path.dirname(entry.root), `${app}.worktrees`);
    assert.equal(registryText(), registryBefore, 'registry.json is untouched');
    assert.ok(!JSON.parse(registryText()).projects.some((p) => p.id === second.repoId));
    assert.ok(worktreePaths(app).includes(entry.root));
  });

  test('it is in /api/projects with worktreeOf, and its running chat counts on the main project', async () => {
    const list = await projects();
    const wt = list.find((p) => p.id === second.repoId);
    assert.equal(wt.worktreeOf, appUi.repoId);
    assert.equal(wt.mode, 'machine');
    assert.equal(wt.state, 'ok');
    assert.equal(list.filter((p) => p.root === wt.root).length, 1);
    assert.equal(list.find((p) => p.id === appUi.repoId).chatRunning, true);
    const overview = (await api(ui, 'GET', '/api/overview')).json;
    assert.ok(!overview.projects.some((p) => p.id === second.repoId), 'not a top-level project');
  });

  test("the main chat list excludes the worktree chat, and a resume of it is not 'worktree-removed'", async () => {
    const main = (await api(appUi, 'GET', '/api/chats')).json.chats.map((c) => c.id);
    assert.deepEqual(main, [first.id]);
    const own = (await api(wtUi(second.repoId), 'GET', '/api/chats')).json.chats.map((c) => c.id);
    assert.deepEqual(own, [second.id]);
    await stopOf(second);
    const wrong = await api(appUi, 'POST', `/api/chats/${second.id}/continue`);
    assert.equal(wrong.json.error.code, 'wrong-project', 'the worktree is found, so the chat is not "removed"');
    const cont = await api(wtUi(second.repoId), 'POST', `/api/chats/${second.id}/continue`);
    assert.equal(cont.status, 200, cont.text);
    await waitInit(second).catch(() => null);
  });

  test("Live review on the worktree chat reads the worktree's folder, keyed by the main project", async () => {
    const wt = reposJson().find((e) => e.id === second.repoId);
    const r = await api(ui, 'GET', `/api/live-review?repoId=${appUi.repoId}&chatId=${second.id}`);
    assert.equal(r.status, 200, r.text);
    assert.ok(r.json.readable.some((x) => x.label === `Code: ${wt.root}`), JSON.stringify(r.json.readable.map((x) => x.label)));
  });

  test('the worktree chat gets --settings, --plugin-dir and --append-system-prompt-file', async () => {
    const argv = argvOf(second);
    assert.ok(argv, 'the worktree chat ran claude in the worktree');
    const p = machinePaths();
    assert.equal(argv[argv.indexOf('--settings') + 1], p.settings);
    assert.equal(argv[argv.indexOf('--plugin-dir') + 1], p.plugin);
    assert.equal(argv[argv.indexOf('--append-system-prompt-file') + 1], p.systemPrompt);
  });

  test('a task made by the worktree chat hooks appears under the main project', async () => {
    const wt = reposJson().find((e) => e.id === second.repoId);
    const env = { ...process.env, SHIPLINE_SESSION: 'wt-session-1', SHIPLINE_HOME: ui.home };
    for (const k of ['CLAUDE_PROJECT_DIR', 'CLAUDE_ENV_FILE']) delete env[k];
    const s = spawnSync(machinePaths().stage, ['start', '--workflow', 'feature', '--title', 'Made in a worktree'], { cwd: wt.root, env, encoding: 'utf8' });
    assert.equal(s.status, 0, s.stderr);
    const tasks = await api(appUi, 'GET', '/api/tasks');
    assert.equal(tasks.status, 200, tasks.text);
    assert.match(JSON.stringify(tasks.json), /Made in a worktree/);
  });

  test('Setup opened with a worktree id applies the terminal toggle to the main checkout, and the worktree chat still gets --settings', async () => {
    const file = '.claude/settings.local.json';
    const on = await api(ui, 'PUT', `/api/projects/${second.repoId}/machine/terminal`, { body: { on: true } });
    assert.equal(on.status, 200, on.text);
    assert.equal(on.json.terminal, true);
    assert.ok(existsSync(path.join(app, file)), 'the file is in the main checkout');
    const wt = reposJson().find((e) => e.id === second.repoId);
    assert.ok(!existsSync(path.join(wt.root, file)), 'not in the worktree');
    // The main context now passes no --settings (the hooks come from the file); a worktree chat still does.
    const main = await api(appUi, 'GET', '/api/chats/new-info');
    assert.equal(main.status, 200);
    await stopOf(second);
    const before = fake.runs().length;
    const third = (await post(appUi, 'Third chat, toggle on')).json;
    assert.notEqual(third.repoId, appUi.repoId);
    await waitInit(third);
    const runs = fake.runs();
    assert.equal(runs.length, before + 1);
    const argv = runs[runs.length - 1].argv;
    assert.equal(argv[argv.indexOf('--settings') + 1], machinePaths().settings, 'also with the terminal toggle on');
    assert.ok(argv.includes('--plugin-dir') && argv.includes('--append-system-prompt-file'));
    // A chat in the main checkout is unchanged: no --settings while the toggle is on.
    await stopOf(first);
    const mainChat = (await post(appUi, 'Main chat, toggle on', { inCheckout: true })).json;
    assert.equal(mainChat.repoId, appUi.repoId);
    await waitInit(mainChat);
    const mainArgv = fake.runs().at(-1).argv;
    assert.ok(!mainArgv.includes('--settings'), 'the main checkout takes its hooks from settings.local.json');
    await stopOf(mainChat);
    await stopOf(third);
    for (const id of [second.repoId, third.repoId]) {
      const del = await api(ui, 'DELETE', `/api/worktrees/${id}`, { body: { force: true } });
      assert.equal(del.status, 200, del.text);
    }
    await api(ui, 'PUT', `/api/projects/${appUi.repoId}/machine/terminal`, { body: { on: false } });
    assert.ok(!existsSync(path.join(app, file)));
  });

  test('a chat started from the worktree own project makes a sibling worktree, never a nested one', async () => {
    const a = (await post(appUi, 'Hold the checkout')).json;
    await waitInit(a);
    const b = (await post(appUi, 'Make a worktree')).json;
    await waitInit(b);
    const wtB = reposJson().find((e) => e.id === b.repoId);
    const c = await post(wtUi(b.repoId), 'From the worktree project');
    assert.equal(c.status, 200, c.text);
    await waitInit(c.json);
    const wtC = reposJson().find((e) => e.id === c.json.repoId);
    assert.equal(wtC.worktreeOf, appUi.repoId, 'the real main repo');
    assert.equal(path.dirname(wtC.root), `${app}.worktrees`);
    assert.ok(!wtC.root.startsWith(`${wtB.root}${path.sep}`));
    // Removing one: the entry leaves repos.json and git no longer lists it.
    for (const chat of [c.json, b]) {
      const stop = await stopOf(chat, { removeWorktree: true });
      assert.equal(stop.status, 200, stop.text);
      assert.deepEqual(stop.json.worktree, { removed: true });
    }
    assert.ok(!reposJson().some((e) => e.worktreeOf));
    assert.ok(!worktreePaths(app).some((p) => p.endsWith('.worktrees') || p.includes('.worktrees')));
    await stopOf(a);
  });

  test('uncommitted work with no chat running: the new chat starts in the checkout', async () => {
    writeFileSync(path.join(app, 'wip.txt'), 'another task\n');
    const info = (await api(appUi, 'GET', '/api/chats/new-info')).json;
    assert.equal(info.checkoutDirty, true);
    assert.equal(info.worktreeWillBeCreated, false, 'an app repo only uses a worktree while a chat runs');
    const r = await post(appUi, 'Start on dirty work');
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.repoId, appUi.repoId);
    await waitInit(r.json);
    assert.ok(!reposJson().some((e) => e.worktreeOf));
    await stopOf(r.json);
    rmSync(path.join(app, 'wip.txt'));
  });

  test("a chosen personal skill: a chat gets its own --settings with the read rule, and the file goes when the chat ends or fails to start", async () => {
    const p = machinePaths();
    const cfg = readFileSync(p.config, 'utf8');
    const start = cfg.indexOf('\nsteps:') + 1;
    const end = cfg.indexOf('  custom: []\n') + '  custom: []\n'.length;
    const folder = path.join(fake.claudeConfig, 'skills', 'house-style');
    mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(folder, 'SKILL.md'), '---\nname: house-style\n---\n');
    writeFileSync(p.config, `${cfg.slice(0, start)}steps:\n  skills:\n    build: [house-style]\n${cfg.slice(end)}`);
    const left = () => (existsSync(p.chatSettings) ? readdirSync(p.chatSettings) : []);
    const settingsOf = (run) => run.argv[run.argv.indexOf('--settings') + 1];
    try {
      const a = (await post(appUi, 'With a skill')).json;
      await waitInit(a);
      const own = path.join(p.chatSettings, `${a.id}.json`);
      assert.equal(settingsOf(fake.runs().at(-1)), own);
      const full = JSON.parse(readFileSync(own, 'utf8'));
      assert.ok(full.permissions.allow.includes(`Read(/${folder}/**)`));
      assert.deepEqual(full.hooks, JSON.parse(readFileSync(p.settings, 'utf8')).hooks);
      // With the terminal toggle on, a worktree chat still gets the whole settings; the checkout's gets only the rules.
      assert.equal((await api(ui, 'PUT', `/api/projects/${appUi.repoId}/machine/terminal`, { body: { on: true } })).status, 200);
      const b = (await post(appUi, 'In a worktree')).json;
      assert.notEqual(b.repoId, appUi.repoId);
      await waitInit(b);
      assert.deepEqual(JSON.parse(readFileSync(settingsOf(fake.runs().at(-1)), 'utf8')), full);
      await stopOf(b, { removeWorktree: true });
      await stopOf(a);
      assert.deepEqual(left(), [], 'removed when the chats ended');
      const c = (await post(appUi, 'Toggle on', { inCheckout: true })).json;
      await waitInit(c);
      assert.deepEqual(JSON.parse(readFileSync(settingsOf(fake.runs().at(-1)), 'utf8')), { permissions: { allow: [`Read(/${folder}/**)`] } });
      await stopOf(c);
      assert.deepEqual(left(), []);
      // A start that fails after the file was written: the chat's attachments folder can't be made.
      const attachments = path.dirname(chatAttachmentsDir('x'));
      const runs = fake.runs().length;
      renameSync(attachments, `${attachments}.away`);
      writeFileSync(attachments, 'a file where the folder goes');
      let seen = false;
      // The folder itself, not recursive: on Linux a recursive watch starts late and misses a file that is gone at once.
      mkdirSync(p.chatSettings, { recursive: true });
      const watcher = watch(p.chatSettings, () => (seen = true));
      try {
        const d = await post(appUi, 'Fails to start', { inCheckout: true });
        assert.notEqual(d.status, 200, d.text);
        assert.equal(fake.runs().length, runs, 'claude was not started');
        const until = Date.now() + 5000;
        while (!seen && Date.now() < until) await sleep(50);
        assert.ok(seen, 'the settings file had been written');
      } finally {
        watcher.close();
        rmSync(attachments);
        renameSync(`${attachments}.away`, attachments);
      }
      assert.deepEqual(left(), [], 'removed when the chat failed to start');
    } finally {
      writeFileSync(p.config, cfg);
      rmSync(folder, { recursive: true, force: true });
      await api(ui, 'PUT', `/api/projects/${appUi.repoId}/machine/terminal`, { body: { on: false } });
    }
  });

  test('registry.json is byte-for-byte unchanged after making, using and removing worktrees', () => {
    assert.equal(registryText(), registryBefore);
  });

  test('removing a worktree by its Maintenance row works, and /api/worktrees lists app worktrees', async () => {
    const a = (await post(appUi, 'Hold')).json;
    await waitInit(a);
    const b = (await post(appUi, 'Maintained')).json;
    await waitInit(b);
    const list = (await api(ui, 'GET', '/api/worktrees')).json;
    assert.equal(list.length, 1);
    assert.equal(list[0].repoId, b.repoId);
    assert.equal(list[0].mainRepoId, appUi.repoId);
    await stopOf(b);
    const del = await api(ui, 'DELETE', `/api/worktrees/${b.repoId}`, { body: {} });
    assert.equal(del.status, 200, del.text);
    assert.equal(del.json.removed, true);
    assert.ok(!reposJson().some((e) => e.id === b.repoId));
    assert.equal(registryText(), registryBefore);
    await stopOf(a);
  });

  test('a worktree folder deleted by hand is pruned from repos.json once, and registry.json is not rewritten', async () => {
    process.env.SHIPLINE_HOME = ui.home;
    const made = await createChatWorktree({ root: app, mainId: appUi.repoId, chatId: 'hand-deleted', machine: true });
    assert.ok(reposJson().some((e) => e.id === made.id));
    removeDir(made.root);
    const entries = () => [...JSON.parse(registryText()).projects, ...readMachineRepos().map((r) => ({ ...r, mode: 'machine' }))];
    assert.deepEqual(await pruneMissing(entries()), [made.id]);
    assert.deepEqual(await pruneMissing(entries()), [], 'reported once');
    assert.ok(!reposJson().some((e) => e.id === made.id));
    assert.ok(!worktreePaths(app).includes(made.root), 'git pruned it too');
    assert.equal(registryText(), registryBefore);
  });

  test('a worktree that fails after it was made leaves no worktree and no repos.json entry', async () => {
    const before = reposJson();
    const branchesBefore = git(app, 'branch', '--format=%(refname:short)');
    const blocker = path.join(fake.scratch, 'blocker');
    writeFileSync(blocker, 'file');
    process.env.SHIPLINE_HOME = path.join(blocker, 'home'); // the list cannot be written there
    try {
      await assert.rejects(
        createChatWorktree({ root: app, mainId: appUi.repoId, chatId: 'fails', machine: true }),
        (e) => e.status === 500 && e.code === 'worktree-failed',
      );
    } finally {
      process.env.SHIPLINE_HOME = ui.home;
    }
    assert.deepEqual(reposJson(), before);
    assert.equal(worktreePaths(app).length, 1);
    assert.equal(git(app, 'branch', '--format=%(refname:short)'), branchesBefore, 'no new branch');
    assert.deepEqual(readdirSync(`${app}.worktrees`), [], 'no folder was left in the container');
    assert.equal(registryText(), registryBefore);
  });

  test('a clone whose origin/HEAD is develop, on another branch, gets worktrees based on develop', async () => {
    process.env.SHIPLINE_HOME = ui.home;
    const origin = tmpDir('shipline-origin-');
    const clone = path.join(tmpDir('shipline-clone-'), 'clone');
    dirs.push(origin, path.dirname(clone));
    git(origin, 'init', '-q', '--bare', '-b', 'develop');
    const seed = makeAppRepo();
    dirs.push(seed);
    git(seed, 'branch', '-M', 'develop');
    git(seed, 'remote', 'add', 'origin', origin);
    git(seed, 'push', '-q', 'origin', 'develop');
    git(path.dirname(clone), 'clone', '-q', origin, clone);
    git(clone, 'config', 'user.name', 'T');
    git(clone, 'config', 'user.email', 't@example.com');
    git(clone, 'checkout', '-q', '-b', 'feature/x');
    writeFileSync(path.join(clone, 'x.txt'), 'x\n');
    git(clone, 'add', '-A');
    git(clone, 'commit', '-q', '-m', 'x');
    const check = await canCreate(clone, { machine: true });
    assert.equal(check.ok, true);
    assert.equal(check.base.ref, 'origin/develop');
    const home = process.env.SHIPLINE_HOME;
    const made = await createChatWorktree({ root: clone, mainId: 'aaaaaaaaaaaa', chatId: 'develop-chat', machine: true });
    try {
      assert.equal(made.ref, 'origin/develop');
      assert.equal(git(made.root, 'rev-parse', 'HEAD'), git(clone, 'rev-parse', 'origin/develop'));
    } finally {
      const entry = { ...readMachineRepos().find((e) => e.id === made.id), mode: 'machine' };
      await removeChatWorktree(entry, clone, { force: true, unregister: removeMachineRepo });
      process.env.SHIPLINE_HOME = home;
    }
    assert.ok(!readMachineRepos().some((e) => e.id === made.id));
    removeDir(`${clone}.worktrees`);
  });

  test('a committed repo without Shipline on main still answers worktree-no-shipline', async () => {
    const bare = makeRepo({ commitInit: false });
    dirs.push(bare);
    process.env.SHIPLINE_HOME = homeFor(bare);
    try {
      assert.equal((await canCreate(bare)).reason, 'no-shipline');
      await assert.rejects(
        createChatWorktree({ root: bare, mainId: 'bbbbbbbbbbbb', chatId: 'x' }),
        (e) => e.status === 409 && e.code === 'worktree-no-shipline',
      );
    } finally {
      process.env.SHIPLINE_HOME = ui.home;
    }
  });
});
