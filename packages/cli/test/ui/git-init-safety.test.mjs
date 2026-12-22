// The desktop app never offers (or runs) `git init` in the home folder, the disk's root, a system folder or a folder
// that already holds git repositories (git-init-safety.mjs). The open route says why; the git-init route refuses.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { IS_WIN, makeRepo, removeDir, tmpDir } from '../helpers.mjs';
import { api, startUi } from './helpers.mjs';
import { initBlocked, parentBlocked, reposInside } from '../../src/ui/git-init-safety.mjs';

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

describe('symlinks are resolved', { skip: IS_WIN ? 'macOS paths' : false }, () => {
  let base;
  let home;
  before(() => {
    base = tmpDir('shipline-links-');
    home = path.join(base, 'home');
    mkdirSync(path.join(home, 'Documents'), { recursive: true });
  });
  after(() => removeDir(base));

  test('a link to the home folder or one of its standard folders is blocked', () => {
    const toHome = path.join(base, 'to-home');
    const toDocs = path.join(base, 'to-docs');
    symlinkSync(home, toHome);
    symlinkSync(path.join(home, 'Documents'), toDocs);
    assert.equal(initBlocked(toHome, { home }).reason, 'home');
    assert.equal(initBlocked(toDocs, { home }).reason, 'standard');
  });

  test('a link to a system folder is blocked by both checks; a link to a plain folder is not', () => {
    const toUsr = path.join(base, 'to-usr');
    symlinkSync('/usr/local', toUsr);
    assert.equal(initBlocked(toUsr, { home }).reason, 'system');
    assert.equal(parentBlocked(toUsr, { home }).reason, 'system');
    const toRoot = path.join(base, 'to-root');
    symlinkSync('/', toRoot);
    assert.equal(parentBlocked(toRoot, { home }).reason, 'root');
    const plain = path.join(base, 'plain');
    mkdirSync(plain);
    const toPlain = path.join(base, 'to-plain');
    symlinkSync(plain, toPlain);
    assert.equal(initBlocked(toPlain, { home }), null);
    assert.equal(parentBlocked(toPlain, { home }), null);
  });

  test('a path inside a link to /etc is blocked, and /etc itself whichever way it resolves', () => {
    const toEtc = path.join(base, 'to-etc');
    symlinkSync('/etc', toEtc);
    assert.equal(initBlocked(path.join(toEtc, 'ssh'), { home }).reason, 'system');
    assert.equal(initBlocked('/etc', { home }).reason, 'system');
    // /private/etc is where /etc resolves on macOS; elsewhere it does not exist and is not a system folder.
    if (process.platform === 'darwin') assert.equal(initBlocked('/private/etc', { home })?.reason, 'system');
  });

  test('a path that does not exist yet is checked as given', () => {
    assert.equal(initBlocked(path.join(base, 'not-yet'), { home }), null);
  });
});
