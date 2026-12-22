// POST /api/projects/git-init (desktop only): "Initialize git here" for a folder outside git.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { git, IS_WIN, makeRepo, removeDir, tmpDir } from '../helpers.mjs';
import { api, startUi } from './helpers.mjs';

describe('git-init', { skip: IS_WIN ? 'macOS only' : false }, () => {
  let dir;
  let scratch;
  let ui;
  let gitConfig;
  const saved = {};

  before(async () => {
    dir = makeRepo({ commitInit: true });
    scratch = tmpDir('shipline-gitinit-');
    // The server runs in this process: its git reads this global config (never the developer's own).
    gitConfig = path.join(scratch, 'gitconfig');
    writeFileSync(gitConfig, '');
    for (const [k, v] of Object.entries({ GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: undefined, GIT_AUTHOR_EMAIL: undefined, GIT_COMMITTER_NAME: undefined, GIT_COMMITTER_EMAIL: undefined, EMAIL: undefined })) {
      saved[k] = process.env[k];
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    ui = await startUi(dir, { desktop: true });
  });
  after(async () => {
    await ui.close();
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    removeDir(dir);
    removeDir(scratch);
  });

  const post = (body) => api(ui, 'POST', '/api/projects/git-init', { body });
  const folder = (name) => {
    const d = path.join(scratch, name);
    mkdirSync(d);
    writeFileSync(path.join(d, 'a.txt'), 'hello\n');
    return d;
  };

  test('git init -b main, then an empty first commit', async () => {
    writeFileSync(gitConfig, '[user]\n\tname = Ada\n\temail = ada@example.com\n');
    const d = folder('plain');
    const r = await post({ dir: d });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.dir, d);
    assert.equal(git(d, 'rev-parse', '--abbrev-ref', 'HEAD'), 'main');
    assert.equal(git(d, 'log', '--format=%s'), 'Initial commit');
    assert.equal(git(d, 'show', '--stat', '--format=', 'HEAD'), '', 'an empty commit: the files stay untracked');
    assert.equal(git(d, 'status', '--porcelain'), '?? a.txt');
  });

  test('a folder already inside a git repo is 409 already-git, and nothing is written', async () => {
    const r = await post({ dir: path.join(dir, 'src') });
    assert.equal(r.status, 409);
    assert.equal(r.json.error.code, 'already-git');
    assert.equal(existsSync(path.join(dir, 'src', '.git')), false);
  });

  test('a missing or relative folder is 400', async () => {
    assert.equal((await post({ dir: path.join(scratch, 'nope') })).status, 400);
    assert.equal((await post({ dir: 'relative' })).status, 400);
    assert.equal((await post({})).status, 400);
  });

  test('no git identity: 409 git-identity and nothing is created; given, it is saved globally and the retry works', async () => {
    writeFileSync(gitConfig, '');
    const d = folder('identity');
    let r = await post({ dir: d });
    assert.equal(r.status, 409);
    assert.equal(r.json.error.code, 'git-identity');
    assert.equal(existsSync(path.join(d, '.git')), false);
    r = await post({ dir: d, name: 'Grace Hopper' });
    assert.equal(r.status, 409, 'both the name and the email are needed');
    r = await post({ dir: d, name: 'Grace Hopper', email: 'grace@example.com' });
    assert.equal(r.status, 200, r.text);
    const config = readFileSync(gitConfig, 'utf8');
    assert.match(config, /name = Grace Hopper/);
    assert.match(config, /email = grace@example.com/);
    assert.equal(git(d, 'log', '--format=%an <%ae>'), 'Grace Hopper <grace@example.com>');
  });

  test('a failed first commit leaves the global git config without the given identity', async () => {
    const hooks = path.join(scratch, 'hooks');
    mkdirSync(hooks, { recursive: true });
    writeFileSync(path.join(hooks, 'pre-commit'), '#!/bin/sh\nexit 1\n');
    chmodSync(path.join(hooks, 'pre-commit'), 0o755);
    const before = `[core]\n\thooksPath = ${hooks}\n`;
    writeFileSync(gitConfig, before);
    const d = folder('failing');
    const r = await post({ dir: d, name: 'Grace Hopper', email: 'grace@example.com' });
    assert.equal(r.status, 500, r.text);
    assert.equal(r.json.error.code, 'git-failed');
    assert.equal(readFileSync(gitConfig, 'utf8'), before, 'the global config is untouched');
    writeFileSync(gitConfig, '');
  });
});
