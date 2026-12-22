// The Files tab's GET /api/files/tree?dir=: the direct children of a folder from git (tracked plus untracked and not
// ignored), folders first, secret files left out, change markers, and the path checks.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { git, homeFor, makeRepo, removeDir, tmpDir } from '../helpers.mjs';
import { api, startUi } from './helpers.mjs';
import { treeListing } from '../../src/ui/tasks.mjs';

let dir;
let ui;
let plain;

const write = (root, rel, text = 'x\n') => {
  const abs = path.join(root, rel);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, text);
};
const tree = (d = '', u = ui) => api(u, 'GET', `/api/files/tree?dir=${encodeURIComponent(d)}`);
const names = (r) => r.json.entries.map((e) => `${e.kind === 'dir' ? '/' : ''}${e.name}`);

before(async () => {
  dir = makeRepo({ commitInit: true });
  process.env.SHIPLINE_HOME = homeFor(dir);
  write(dir, '.gitignore', 'dist/\n.env\n');
  write(dir, 'src/b.js');
  write(dir, 'src/lib/deep.js');
  write(dir, 'dist/out.js');
  write(dir, '.env', 'SECRET=1\n');
  write(dir, 'config/.env.local', 'SECRET=2\n');
  write(dir, 'config/app.json', '{}\n');
  write(dir, 'zeta.txt');
  git(dir, 'add', '.gitignore', 'src/b.js', 'config/app.json');
  git(dir, 'commit', '-q', '-m', 'more files');
  write(dir, 'src/a.js', 'export const a = 2;\n'); // modified
  write(dir, 'src/new.js'); // untracked
  git(dir, 'add', 'src/new.js'); // added
  write(dir, 'src/lib/fresh.js'); // untracked
  ui = await startUi(dir);
});

after(async () => {
  if (ui) await ui.close();
  removeDir(dir);
  if (plain) removeDir(plain);
});

describe('GET /api/files/tree', () => {
  test('the root lists folders first, then files alphabetically; ignored and secret files are left out', async () => {
    const r = await tree();
    assert.equal(r.status, 200);
    const list = names(r);
    const folders = list.filter((n) => n.startsWith('/'));
    assert.ok(folders.includes('/config') && folders.includes('/src'));
    assert.deepEqual(folders, [...folders].sort());
    assert.ok(list.indexOf('/src') < list.indexOf('.gitignore'));
    assert.ok(list.includes('README.md') && list.includes('zeta.txt'));
    assert.ok(!list.includes('/dist') && !list.includes('.env'));
    assert.ok(!list.includes('/.shipline'));
    const files = list.filter((n) => !n.startsWith('/'));
    assert.deepEqual(files, [...files].sort());
  });

  test('a subfolder lists its own children with change markers (M, A, ? for untracked)', async () => {
    const r = await tree('src');
    assert.deepEqual(names(r), ['/lib', 'a.js', 'b.js', 'new.js']);
    const mark = (n) => r.json.entries.find((e) => e.name === n).change;
    assert.deepEqual([mark('a.js'), mark('b.js'), mark('new.js')], ['M', undefined, 'A']);
    assert.equal((await tree('src/lib')).json.entries.find((e) => e.name === 'fresh.js').change, '?');
  });

  test('a secret file in a folder is left out', async () => {
    assert.deepEqual(names(await tree('config')), ['app.json']);
  });

  test('a deleted tracked file shows D', async () => {
    const { rmSync } = await import('node:fs');
    rmSync(path.join(dir, 'config', 'app.json'));
    await new Promise((r) => setTimeout(r, 0));
    const e = (await tree('config')).json.entries.find((x) => x.name === 'app.json');
    assert.equal(e?.change, 'D');
  });

  test('.. and absolute folders are refused; a missing folder is 404', async () => {
    assert.equal((await tree('..')).status, 404);
    assert.equal((await tree('src/../../x')).status, 404);
    assert.equal((await tree('/etc')).status, 404);
    assert.equal((await tree('nope')).status, 404);
  });

  test('a folder that is not a git checkout is 409 not-git', async () => {
    plain = tmpDir();
    writeFileSync(path.join(plain, 'a.txt'), 'x\n');
    await assert.rejects(treeListing(plain, ''), (e) => e.status === 409 && e.code === 'not-git');
  });
});
