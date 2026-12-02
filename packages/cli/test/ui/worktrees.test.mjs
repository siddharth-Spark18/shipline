// Worktrees for parallel chats (worktrees.mjs): creation (branch from origin/<default>, the local fallback, the sibling
// path, .env* copied and nothing else), the no-Shipline refusal, rollback, registration, the safety rules, removal and
// branch deletion, pruning a missing folder, and the list. Real git in temp repos; no server.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { findProject, listProjects, projectId, registerProject } from '../../src/registry.mjs';
import {
  canCreate,
  createChatWorktree,
  envFilesOf,
  listChatWorktrees,
  pruneMissing,
  removeChatWorktree,
  safetyOf,
} from '../../src/ui/worktrees.mjs';
import { IS_WIN, git, homeFor, makeRepo, removeDir, tmpDir } from '../helpers.mjs';

let saved;
const dirs = [];

before(() => {
  saved = process.env.SHIPLINE_HOME;
});

after(() => {
  if (saved === undefined) delete process.env.SHIPLINE_HOME;
  else process.env.SHIPLINE_HOME = saved;
  for (const d of dirs) {
    removeDir(`${d}.worktrees`);
    removeDir(d);
  }
});

// A repo with Shipline committed on main, registered, with its own SHIPLINE_HOME; `remote` adds a bare origin that
// main is pushed to.
function setup({ remote = false, init = true, commitInit = true } = {}) {
  const dir = makeRepo({ init, commitInit });
  dirs.push(dir);
  process.env.SHIPLINE_HOME = homeFor(dir);
  if (remote) {
    const bare = tmpDir('shipline-origin-');
    dirs.push(bare);
    git(bare, 'init', '-q', '--bare');
    git(dir, 'remote', 'add', 'origin', bare);
    git(dir, 'push', '-q', '-u', 'origin', 'main');
    git(dir, 'remote', 'set-head', 'origin', 'main');
  }
  const main = registerProject(dir);
  return { dir, main };
}

const create = (dir, main) => createChatWorktree({ root: dir, mainId: main.id, chatId: 'chat-uuid-1' });
const worktreeList = (dir) => git(dir, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree '));
const branches = (dir) => git(dir, 'branch', '--format=%(refname:short)').split('\n');

describe('createChatWorktree', () => {
  test('branches from origin/<default> (not the local main), in a sibling <repo>.worktrees/chat-<hex> folder', async () => {
    const { dir, main } = setup({ remote: true });
    writeFileSync(path.join(dir, 'local-only.txt'), 'x\n');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'local only');
    const wt = await create(dir, main);
    assert.match(wt.branch, /^chat\/[0-9a-f]{6}$/);
    assert.equal(wt.ref, 'origin/main');
    assert.equal(wt.root, path.join(`${dir}.worktrees`, `chat-${wt.branch.slice(5)}`));
    assert.equal(path.dirname(path.dirname(wt.root)), path.dirname(dir));
    assert.ok(existsSync(path.join(wt.root, '.shipline', 'config.yml')));
    assert.ok(!existsSync(path.join(wt.root, 'local-only.txt')), 'started from origin/main, which lacks the local commit');
    assert.equal(git(wt.root, 'rev-parse', '--abbrev-ref', 'HEAD'), wt.branch);
    assert.equal(wt.id, projectId(wt.root));
  });

  test('without a remote it starts from the local default branch', async () => {
    const { dir, main } = setup();
    const wt = await create(dir, main);
    assert.equal(wt.ref, 'main');
    assert.equal(git(wt.root, 'rev-parse', 'HEAD'), git(dir, 'rev-parse', 'main'));
  });

  test('a fetch that fails (an unreachable origin) falls back to the refs it already has', async () => {
    const { dir, main } = setup({ remote: true });
    git(dir, 'remote', 'set-url', 'origin', path.join(dir, 'does-not-exist.git'));
    const wt = await create(dir, main);
    assert.equal(wt.ref, 'origin/main');
  });

  test('registers the worktree as a project with worktreeOf and chatWorktree', async () => {
    const { dir, main } = setup();
    const wt = await create(dir, main);
    const entry = findProject(wt.id);
    assert.equal(entry.worktreeOf, main.id);
    assert.equal(entry.chatWorktree.chatId, 'chat-uuid-1');
    assert.equal(entry.chatWorktree.branch, wt.branch);
    assert.equal(entry.group, main.group);
    assert.ok(entry.chatWorktree.createdAt);
  });

  test('copies untracked .env, .env.local and .env.* files, with mode 0600, and nothing else', async () => {
    const { dir, main } = setup();
    writeFileSync(path.join(dir, '.env'), 'SECRET=1\n');
    writeFileSync(path.join(dir, '.env.local'), 'LOCAL=2\n');
    writeFileSync(path.join(dir, '.env.staging'), 'STAGING=3\n');
    writeFileSync(path.join(dir, 'notes.txt'), 'not copied\n');
    writeFileSync(path.join(dir, 'config.json'), '{}\n');
    mkdirSync(path.join(dir, 'sub'));
    writeFileSync(path.join(dir, 'sub', '.env'), 'NESTED=1\n');
    writeFileSync(path.join(dir, '.env.example'), 'EXAMPLE=\n');
    git(dir, 'add', '.env.example');
    git(dir, 'commit', '-q', '-m', 'example env');
    assert.deepEqual(await envFilesOf(dir), ['.env', '.env.local', '.env.staging']);
    const wt = await create(dir, main);
    assert.deepEqual(wt.copied, ['.env', '.env.local', '.env.staging']);
    assert.equal(readFileSync(path.join(wt.root, '.env'), 'utf8'), 'SECRET=1\n');
    assert.equal(readFileSync(path.join(wt.root, '.env.local'), 'utf8'), 'LOCAL=2\n');
    if (!IS_WIN) assert.equal(statSync(path.join(wt.root, '.env')).mode & 0o777, 0o600);
    assert.ok(!existsSync(path.join(wt.root, 'notes.txt')));
    assert.ok(!existsSync(path.join(wt.root, 'config.json')));
    assert.ok(!existsSync(path.join(wt.root, 'sub', '.env')));
    assert.deepEqual(findProject(wt.id).chatWorktree.copied, wt.copied);
  });

  test('refuses with 409 worktree-no-shipline when Shipline is not committed on the base ref', async () => {
    const { dir, main } = setup({ commitInit: false });
    assert.deepEqual((await canCreate(dir)).reason, 'no-shipline');
    await assert.rejects(create(dir, main), (e) => e.status === 409 && e.code === 'worktree-no-shipline' && /Commit Shipline to main first/.test(e.message));
    assert.equal(worktreeList(dir).length, 1);
    assert.ok(!existsSync(`${dir}.worktrees`));
  });

  test('checks the same ref the worktree comes from: committed locally but not on origin/main is refused too', async () => {
    const { dir, main } = setup({ remote: true, commitInit: false });
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'shipline init (not pushed)');
    await assert.rejects(create(dir, main), (e) => e.code === 'worktree-no-shipline');
  });

  test('a bare repo and a folder that is not a repo cannot get worktrees', async () => {
    const bare = tmpDir('shipline-bare-');
    dirs.push(bare);
    git(bare, 'init', '-q', '--bare');
    assert.equal((await canCreate(bare)).reason, 'bare');
    const plain = tmpDir('shipline-plain-');
    dirs.push(plain);
    assert.equal((await canCreate(plain)).reason, 'no-git');
  });

  test('rolls back when a step after `git worktree add` fails: no folder, no branch, no registry entry', async () => {
    const { dir, main } = setup();
    // The registry write fails when its home is not a directory.
    const blocker = path.join(homeFor(dir), 'blocker');
    writeFileSync(blocker, 'file');
    const home = process.env.SHIPLINE_HOME;
    process.env.SHIPLINE_HOME = path.join(blocker, 'home');
    try {
      await assert.rejects(create(dir, main), (e) => e.status === 500 && e.code === 'worktree-failed');
    } finally {
      process.env.SHIPLINE_HOME = home;
    }
    assert.equal(worktreeList(dir).length, 1);
    assert.ok(!branches(dir).some((b) => b.startsWith('chat/')));
    assert.ok(!existsSync(`${dir}.worktrees`), 'the folder this attempt made is removed');
    assert.ok(!listProjects().some((p) => p.worktreeOf));
  });

  test('two requests at once get two worktrees, each with its own id', async () => {
    const { dir, main } = setup();
    const [a, b] = await Promise.all([create(dir, main), create(dir, main)]);
    assert.notEqual(a.root, b.root);
    assert.notEqual(a.branch, b.branch);
    assert.equal(worktreeList(dir).length, 3);
  });
});

describe('safety rules and removal', () => {
  const entryOf = (wt) => findProject(wt.id);

  test('a fresh worktree is safe, and is removed with its chat/<id> branch, its registry entry and the empty folder', async () => {
    const { dir, main } = setup({ remote: true });
    const wt = await create(dir, main);
    assert.equal((await safetyOf(entryOf(wt), dir)).safe, true);
    const r = await removeChatWorktree(entryOf(wt), dir);
    assert.deepEqual(r, { removed: true });
    assert.ok(!existsSync(wt.root));
    assert.ok(!branches(dir).includes(wt.branch));
    assert.equal(findProject(wt.id), null);
    assert.ok(!existsSync(`${dir}.worktrees`), 'the empty .worktrees folder goes too');
    assert.equal(worktreeList(dir).length, 1);
  });

  test('uncommitted changes make it unsafe, and removal is refused without force', async () => {
    const { dir, main } = setup();
    const wt = await create(dir, main);
    writeFileSync(path.join(wt.root, 'a.txt'), 'a\n');
    writeFileSync(path.join(wt.root, 'b.txt'), 'b\n');
    const s = await safetyOf(entryOf(wt), dir);
    assert.equal(s.safe, false);
    assert.equal(s.reason, '2 uncommitted files');
    assert.deepEqual(await removeChatWorktree(entryOf(wt), dir), { removed: false, reason: '2 uncommitted files' });
    assert.ok(existsSync(wt.root), 'nothing was removed');
    assert.ok(findProject(wt.id));
  });

  test('the .env files this server copied do not count as changes', async () => {
    const { dir, main } = setup();
    writeFileSync(path.join(dir, '.env'), 'A=1\n');
    const wt = await create(dir, main);
    assert.equal((await safetyOf(entryOf(wt), dir)).safe, true);
    assert.deepEqual(await removeChatWorktree(entryOf(wt), dir), { removed: true });
    assert.ok(!existsSync(wt.root));
  });

  test('commits that are neither merged nor pushed are unsafe; force removes the worktree but keeps the unmerged branch (never -D)', async () => {
    const { dir, main } = setup({ remote: true });
    const wt = await create(dir, main);
    writeFileSync(path.join(wt.root, 'work.txt'), 'work\n');
    git(wt.root, 'add', '-A');
    git(wt.root, 'commit', '-q', '-m', 'work');
    const s = await safetyOf(entryOf(wt), dir);
    assert.equal(s.safe, false);
    assert.match(s.reason, /^1 commit not (merged or )?pushed$/);
    assert.equal((await removeChatWorktree(entryOf(wt), dir)).removed, false);
    const r = await removeChatWorktree(entryOf(wt), dir, { force: true });
    assert.equal(r.removed, true);
    assert.match(r.reason, new RegExp(`${wt.branch} was kept`));
    assert.ok(branches(dir).includes(wt.branch), 'the unmerged branch survives');
    assert.ok(!existsSync(wt.root));
    assert.equal(findProject(wt.id), null);
  });

  test('pushed with no unpushed commits is safe', async () => {
    const { dir, main } = setup({ remote: true });
    const wt = await create(dir, main);
    git(wt.root, 'switch', '-q', '-c', 'feat/x-thing');
    writeFileSync(path.join(wt.root, 'work.txt'), 'work\n');
    git(wt.root, 'add', '-A');
    git(wt.root, 'commit', '-q', '-m', 'work');
    assert.equal((await safetyOf(entryOf(wt), dir)).safe, false);
    git(wt.root, 'push', '-q', '-u', 'origin', 'feat/x-thing');
    assert.equal((await safetyOf(entryOf(wt), dir)).safe, true);
    writeFileSync(path.join(wt.root, 'more.txt'), 'more\n');
    git(wt.root, 'add', '-A');
    git(wt.root, 'commit', '-q', '-m', 'more');
    const s = await safetyOf(entryOf(wt), dir);
    assert.equal(s.safe, false);
    assert.equal(s.reason, '1 commit not pushed');
    git(wt.root, 'push', '-q');
    assert.equal((await safetyOf(entryOf(wt), dir)).safe, true);
    // The task branch is never deleted: only chat/<id> is.
    const r = await removeChatWorktree(entryOf(wt), dir);
    assert.equal(r.removed, true);
    assert.ok(branches(dir).includes('feat/x-thing'));
    assert.ok(!branches(dir).includes(wt.branch));
  });

  test('merged into the default branch is safe', async () => {
    const { dir, main } = setup({ remote: true });
    const wt = await create(dir, main);
    writeFileSync(path.join(wt.root, 'work.txt'), 'work\n');
    git(wt.root, 'add', '-A');
    git(wt.root, 'commit', '-q', '-m', 'work');
    assert.equal((await safetyOf(entryOf(wt), dir)).safe, false);
    git(dir, 'merge', '-q', '--no-edit', wt.branch);
    git(dir, 'push', '-q', 'origin', 'main');
    assert.equal((await safetyOf(entryOf(wt), dir)).safe, true);
    assert.deepEqual(await removeChatWorktree(entryOf(wt), dir), { removed: true });
    assert.ok(!branches(dir).includes(wt.branch), 'merged, so -d deletes it');
  });

  test('without a remote, merged means merged into the local default branch', async () => {
    const { dir, main } = setup();
    const wt = await create(dir, main);
    writeFileSync(path.join(wt.root, 'work.txt'), 'work\n');
    git(wt.root, 'add', '-A');
    git(wt.root, 'commit', '-q', '-m', 'work');
    assert.equal((await safetyOf(entryOf(wt), dir)).safe, false);
    git(dir, 'merge', '-q', '--no-edit', wt.branch);
    assert.equal((await safetyOf(entryOf(wt), dir)).safe, true);
  });

  test('a branch another worktree has checked out is not deleted', async () => {
    const { dir, main } = setup();
    const wt = await create(dir, main);
    const other = path.join(path.dirname(dir), `${path.basename(dir)}-other`);
    dirs.push(other);
    git(dir, 'worktree', 'add', '-q', '--force', other, wt.branch);
    const r = await removeChatWorktree(entryOf(wt), dir, { force: true });
    assert.equal(r.removed, true);
    assert.ok(branches(dir).includes(wt.branch));
  });

  test('only a registered chat worktree can be removed', async () => {
    const { dir } = setup();
    const entry = findProject(projectId(dir));
    await assert.rejects(removeChatWorktree(entry, dir, { force: true }), (e) => e.status === 400);
    assert.ok(existsSync(dir));
  });
});

describe('pruneMissing and the list', () => {
  test('a worktree folder deleted by hand is pruned from git and the registry', async () => {
    const { dir, main } = setup();
    const wt = await create(dir, main);
    rmSync(wt.root, { recursive: true, force: true });
    assert.equal(worktreeList(dir).length, 2, 'git still lists the missing folder');
    const pruned = await pruneMissing(listProjects());
    assert.deepEqual(pruned, [wt.id]);
    assert.equal(findProject(wt.id), null);
    assert.equal(worktreeList(dir).length, 1);
    assert.ok(findProject(main.id), 'the main project stays');
  });

  test('listChatWorktrees gives branch, path, disk use, the chat state and the safety result', async () => {
    const { dir, main } = setup();
    const a = await create(dir, main);
    const b = await create(dir, main);
    writeFileSync(path.join(b.root, 'dirty.txt'), 'x\n');
    const rows = await listChatWorktrees(listProjects(), (e) => (e.id === a.id ? 'active' : 'ended'));
    assert.equal(rows.length, 2);
    const ra = rows.find((r) => r.repoId === a.id);
    const rb = rows.find((r) => r.repoId === b.id);
    assert.equal(ra.mainRepoId, main.id);
    assert.equal(ra.path, a.root);
    assert.equal(ra.branch, a.branch);
    assert.equal(ra.chatId, 'chat-uuid-1');
    assert.equal(ra.chatStatus, 'active');
    assert.equal(ra.safe, true);
    assert.ok(ra.diskBytes > 0);
    assert.equal(rb.chatStatus, 'ended');
    assert.equal(rb.safe, false);
    assert.equal(rb.reason, '1 uncommitted file');
  });
});
