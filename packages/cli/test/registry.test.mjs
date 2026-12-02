// The project registry ($SHIPLINE_HOME/projects.json): the optional worktreeOf / chatWorktree fields for the git
// worktrees the UI makes for parallel chats, registerWorktree, and that old entries and old readers still work.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  findProject,
  listProjects,
  projectId,
  registerProject,
  registerWorktree,
  registryFile,
  unregisterProject,
} from '../src/registry.mjs';
import { git, homeFor, makeRepo, removeDir } from './helpers.mjs';

let dir;
let saved;

before(() => {
  saved = process.env.SHIPLINE_HOME;
  dir = makeRepo({ commitInit: true });
  process.env.SHIPLINE_HOME = homeFor(dir);
});

after(() => {
  if (saved === undefined) delete process.env.SHIPLINE_HOME;
  else process.env.SHIPLINE_HOME = saved;
  removeDir(dir);
});

const onDisk = () => JSON.parse(readFileSync(registryFile(), 'utf8'));

describe('registry worktree entries', () => {
  test('registerWorktree adds an entry with worktreeOf and chatWorktree, sharing the main repo group', () => {
    const main = registerProject(dir);
    const wt = path.join(path.dirname(dir), `${path.basename(dir)}.worktrees`, 'chat-abc123');
    git(dir, 'worktree', 'add', '-q', '-b', 'chat/abc123', wt);
    const chatWorktree = { chatId: 'c1', branch: 'chat/abc123', createdAt: '2026-12-01T00:00:00.000Z' };
    const entry = registerWorktree(wt, main.id, chatWorktree);
    assert.equal(entry.id, projectId(wt));
    assert.equal(entry.worktreeOf, main.id);
    assert.deepEqual(entry.chatWorktree, chatWorktree);
    assert.equal(entry.group, main.group, 'the store is shared through the git common dir');
    assert.deepEqual(findProject(entry.id).chatWorktree, chatWorktree);
    assert.ok(onDisk().projects.some((p) => p.id === entry.id && p.worktreeOf === main.id));
  });

  test('registering the same worktree again keeps addedAt, and registerProject keeps worktreeOf and chatWorktree', () => {
    const main = findProject(projectId(dir));
    const wt = listProjects().find((p) => p.worktreeOf === main.id);
    const again = registerProject(wt.root);
    assert.equal(again.addedAt, wt.addedAt);
    assert.equal(again.worktreeOf, main.id);
    assert.deepEqual(again.chatWorktree, wt.chatWorktree);
    const re = registerWorktree(wt.root, main.id, { ...wt.chatWorktree, copied: ['.env'] });
    assert.equal(re.addedAt, wt.addedAt);
    assert.deepEqual(findProject(wt.id).chatWorktree.copied, ['.env']);
  });

  test('entries without the new fields read as before (old registries), and extra keys survive a rewrite', () => {
    const file = onDisk();
    file.projects = file.projects.map((p) => (p.worktreeOf ? p : { id: p.id, root: p.root, group: p.group, addedAt: p.addedAt }));
    writeFileSync(registryFile(), JSON.stringify(file));
    const main = findProject(projectId(dir));
    assert.equal(main.worktreeOf, undefined);
    assert.equal(main.chatWorktree, undefined);
    const again = registerProject(dir);
    assert.equal('worktreeOf' in again, false);
    assert.ok(listProjects().some((p) => p.worktreeOf), 'the worktree entry is still there');
  });

  test('an old reader (one that knows only id and root) still lists a registry with the new keys', () => {
    const raw = onDisk();
    const entry = raw.projects.find((p) => p.worktreeOf);
    assert.ok(entry);
    // The shape older servers rely on: version 1 and an array of entries with a string id and root.
    assert.equal(raw.version, 1);
    assert.ok(raw.projects.every((p) => typeof p.id === 'string' && typeof p.root === 'string'));
  });

  test('unregisterProject removes a worktree entry and leaves the main project', () => {
    const wt = listProjects().find((p) => p.worktreeOf);
    assert.equal(unregisterProject(wt.id), true);
    assert.equal(findProject(wt.id), null);
    assert.ok(findProject(projectId(dir)));
  });
});
