// The desktop app never offers (or runs) `git init` in the home folder, the disk's root, a system folder or a folder
// that already holds git repositories (git-init-safety.mjs). The open route says why; the git-init route refuses.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { IS_WIN, makeRepo, removeDir, tmpDir } from '../helpers.mjs';
import { api, startUi } from './helpers.mjs';
import { initBlocked, reposInside } from '../../src/ui/git-init-safety.mjs';

const repoAt = (d) => {
  mkdirSync(path.join(d, '.git'), { recursive: true });
};

describe('initBlocked', { skip: IS_WIN ? 'macOS paths' : false }, () => {
  let home;
  before(() => {
    home = tmpDir('shipline-fakehome-');
  });
  after(() => removeDir(home));

  test('the disk root, the home folder and its standard folders are blocked', () => {
    assert.equal(initBlocked('/', { home }).reason, 'root');
    assert.equal(initBlocked(home, { home }).reason, 'home');
    for (const n of ['Desktop', 'Documents', 'Downloads'])
      assert.equal(initBlocked(path.join(home, n), { home }).reason, 'standard', n);
    assert.equal(initBlocked(path.join(home, 'Library', 'Caches'), { home }).reason, 'system');
  });

  test('system folders are blocked; the temp area is only blocked as itself', () => {
    assert.equal(initBlocked('/usr/local/thing', { home }).reason, 'system');
    assert.equal(initBlocked('/Applications', { home }).reason, 'system');
    assert.equal(initBlocked('/var', { home }).reason, 'system');
    assert.equal(initBlocked('/tmp', { home }).reason, 'system');
    const plain = path.join(home, 'work', 'notes');
    mkdirSync(plain, { recursive: true });
    assert.equal(initBlocked(plain, { home }), null, 'a plain project folder may be initialized');
  });

  test('a folder holding repos one or two levels down is blocked and names them; three at most', () => {
    const parent = path.join(home, 'Projects');
    for (const r of ['a', 'b', 'group/c', 'group/d']) repoAt(path.join(parent, r));
    mkdirSync(path.join(parent, 'node_modules', 'x', '.git'), { recursive: true }); // skipped
    const b = initBlocked(parent, { home });
    assert.equal(b.reason, 'has-repos');
    assert.equal(b.repos.length, 3);
    assert.match(b.message, /and more/);
    assert.deepEqual(reposInside(path.join(parent, 'group')).repos.sort(), ['c', 'd']);
  });
});

describe('the routes', { skip: IS_WIN ? 'macOS only' : false }, () => {
  let dir;
  let scratch;
  let ui;
  before(async () => {
    dir = makeRepo({ commitInit: true });
    scratch = tmpDir('shipline-gitinit-safety-');
    ui = await startUi(dir, { desktop: true });
  });
  after(async () => {
    await ui.close();
    removeDir(dir);
    removeDir(scratch);
  });

  test('a folder of repos: open answers not-git with initBlocked; git-init is 409 init-not-here and writes nothing', async () => {
    const parent = path.join(scratch, 'Projects');
    repoAt(path.join(parent, 'app'));
    const o = await api(ui, 'POST', '/api/projects/open', { body: { dir: parent } });
    assert.equal(o.status, 400, o.text);
    assert.equal(o.json.error.code, 'not-git');
    assert.equal(o.json.error.details.initBlocked.reason, 'has-repos');
    assert.deepEqual(o.json.error.details.initBlocked.repos, ['app']);

    const r = await api(ui, 'POST', '/api/projects/git-init', { body: { dir: parent } });
    assert.equal(r.status, 409, r.text);
    assert.equal(r.json.error.code, 'init-not-here');
    assert.equal(existsSync(path.join(parent, '.git')), false, 'no repository was started');
  });

  test('a plain folder: open answers not-git with initBlocked null, so the app offers git init', async () => {
    const plain = path.join(scratch, 'notes');
    mkdirSync(plain);
    writeFileSync(path.join(plain, 'a.txt'), 'x\n');
    const o = await api(ui, 'POST', '/api/projects/open', { body: { dir: plain } });
    assert.equal(o.status, 400, o.text);
    assert.equal(o.json.error.code, 'not-git');
    assert.equal(o.json.error.details.initBlocked, null);
  });
});
