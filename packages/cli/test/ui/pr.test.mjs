// GET /api/pr (3.0.0, part 2): `gh pr view --json number,url,state,baseRefName` for the repo's current branch, cached for 2 minutes
// per repo and branch, 10 s timeout, null when gh is missing, signed out or finds no PR. A fake `gh` stands in for the
// real one (SHIPLINE_GH_BIN). Node 20+.
import { test, before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { IS_WIN, git, makeRepo, removeDir, tmpDir, writeCmdShim } from '../helpers.mjs';
import { api, startUi } from './helpers.mjs';
import { PR_TTL_MS, createPr, parsePr } from '../../src/ui/pr.mjs';

const PR = { number: 12, url: 'https://github.com/acme/app/pull/12', state: 'OPEN' };

let dir;
let tools;
let count;
let shim;

// The fake gh: appends a line to $FAKE_GH_COUNT per call, then answers by $FAKE_GH_MODE (pr | none | signed-out | hang | junk).
const FAKE_GH = `#!/usr/bin/env node
const fs = require('node:fs');
fs.appendFileSync(process.env.FAKE_GH_COUNT, JSON.stringify(process.argv.slice(2)) + '\\n');
const mode = process.env.FAKE_GH_MODE || 'pr';
if (mode === 'hang') setInterval(() => {}, 1000);
else if (mode === 'none') { console.error('no pull requests found for branch'); process.exit(1); }
else if (mode === 'signed-out') { console.error('gh auth login'); process.exit(4); }
else if (mode === 'junk') console.log('<html>');
else if (mode === 'pr-base') console.log(JSON.stringify({ ...${JSON.stringify(PR)}, baseRefName: 'develop' }));
else if (mode === 'pr-base-bad') console.log(JSON.stringify({ ...${JSON.stringify(PR)}, baseRefName: '--upload-pack=x' }));
else console.log(JSON.stringify(${JSON.stringify(PR)}));
`;

const calls = () => (existsSync(count) ? readFileSync(count, 'utf8').split('\n').filter(Boolean).length : 0);
const fakeApp = (root = dir) => ({ repo: { root, lib: { defaultBranches: () => ['main'] } } });

before(() => {
  dir = makeRepo({ commitInit: true });
  git(dir, 'checkout', '-q', '-b', 'feat/PROJ-12-todos');
  tools = tmpDir('shipline-gh-');
  count = path.join(tools, 'count.jsonl');
  const script = path.join(tools, 'gh.cjs');
  writeFileSync(script, FAKE_GH);
  if (IS_WIN) shim = writeCmdShim(path.join(tools, 'gh.cmd'), script);
  else {
    shim = script;
    chmodSync(script, 0o755);
  }
  process.env.FAKE_GH_COUNT = count;
});
after(() => {
  delete process.env.SHIPLINE_GH_BIN;
  delete process.env.FAKE_GH_MODE;
  delete process.env.FAKE_GH_COUNT;
  removeDir(dir);
  removeDir(tools);
});
beforeEach(() => {
  rmSync(count, { force: true });
  process.env.SHIPLINE_GH_BIN = shim;
  process.env.FAKE_GH_MODE = 'pr';
});

describe('parsePr', () => {
  test('keeps number, url and state; anything else is null', () => {
    assert.deepEqual(parsePr(JSON.stringify({ ...PR, title: 'x' })), PR);
    assert.deepEqual(parsePr(JSON.stringify({ ...PR, baseRefName: 'develop' })), { ...PR, baseRefName: 'develop' });
    assert.deepEqual(parsePr(JSON.stringify({ ...PR, baseRefName: '--upload-pack=x' })), PR, 'an unsafe base name is dropped');
    assert.deepEqual(parsePr(JSON.stringify({ ...PR, baseRefName: 'a..b' })), PR);
    assert.equal(parsePr('{}'), null);
    assert.equal(parsePr('<html>'), null);
    assert.equal(parsePr(JSON.stringify({ number: 1, url: 'javascript:alert(1)' })), null);
  });
});

describe('createPr', () => {
  test('a PR found for the current branch', async () => {
    const pr = createPr(fakeApp());
    assert.deepEqual(await pr.lookup(), PR);
    assert.deepEqual(JSON.parse(readFileSync(count, 'utf8').trim()), ['pr', 'view', '--json', 'number,url,state,baseRefName']);
  });

  test('cachedBase: the cached PR base, never a gh run', async () => {
    process.env.FAKE_GH_MODE = 'pr-base';
    const pr = createPr(fakeApp());
    assert.equal(pr.cachedBase(), null, 'nothing cached yet');
    assert.equal(calls(), 0, 'and no gh run for asking');
    await pr.lookup();
    assert.equal(pr.cachedBase(), 'develop');
    assert.equal(calls(), 1);
    process.env.FAKE_GH_MODE = 'pr-base-bad';
    const other = createPr(fakeApp());
    await other.lookup();
    assert.equal(other.cachedBase(), null, 'an unsafe base name is not kept');
    process.env.FAKE_GH_MODE = 'pr';
    const plain = createPr(fakeApp());
    await plain.lookup();
    assert.equal(plain.cachedBase(), null, 'gh without baseRefName');
  });

  test('no PR, a signed-out gh and unreadable output are all null', async () => {
    for (const mode of ['none', 'signed-out', 'junk']) {
      process.env.FAKE_GH_MODE = mode;
      assert.equal(await createPr(fakeApp()).lookup(), null, mode);
    }
  });

  test('gh not installed is null', async () => {
    process.env.SHIPLINE_GH_BIN = path.join(tools, 'no-such-gh');
    assert.equal(await createPr(fakeApp()).lookup(), null);
  });

  test('the result, "no PR" included, is cached for 2 minutes per branch, then looked up again', async () => {
    let t = 1_000_000;
    const pr = createPr(fakeApp(), { now: () => t });
    await pr.lookup();
    await pr.lookup();
    assert.equal(calls(), 1);
    t += PR_TTL_MS - 1;
    await pr.lookup();
    assert.equal(calls(), 1);
    t += 2;
    await pr.lookup();
    assert.equal(calls(), 2, 'expired');

    process.env.FAKE_GH_MODE = 'none';
    t += PR_TTL_MS + 1;
    assert.equal(await pr.lookup(), null);
    process.env.FAKE_GH_MODE = 'pr';
    assert.equal(await pr.lookup(), null, 'the "no PR" answer is cached too');
    assert.equal(calls(), 3);
  });

  test('concurrent lookups share one gh run', async () => {
    const pr = createPr(fakeApp());
    await Promise.all([pr.lookup(), pr.lookup(), pr.lookup()]);
    assert.equal(calls(), 1);
  });

  test('a gh that hangs is killed at the timeout and answers null', async () => {
    process.env.FAKE_GH_MODE = 'hang';
    const t0 = Date.now();
    assert.equal(await createPr(fakeApp(), { timeoutMs: 400 }).lookup(), null);
    assert.ok(Date.now() - t0 < 5000);
  });

  test('the default branch and a detached HEAD are not looked up', async () => {
    const d = makeRepo({ commitInit: true });
    try {
      const app = fakeApp(d);
      const branch = git(d, 'rev-parse', '--abbrev-ref', 'HEAD');
      app.repo.lib.defaultBranches = () => [branch];
      assert.equal(await createPr(app).lookup(), null);
      assert.equal(calls(), 0);
      git(d, 'checkout', '-q', '--detach');
      app.repo.lib.defaultBranches = () => ['main'];
      assert.equal(await createPr(app).lookup(), null);
      assert.equal(calls(), 0);
    } finally {
      removeDir(d);
    }
  });
});

describe('GET /api/pr', () => {
  test('answers the PR (or null) and needs the cookie', async () => {
    const ui = await startUi(dir);
    try {
      const r = await api(ui, 'GET', '/api/pr');
      assert.equal(r.status, 200);
      assert.deepEqual(r.json, PR);
      assert.equal((await api(ui, 'GET', '/api/pr', { cookie: null })).status, 401);
    } finally {
      await ui.close();
    }
  });
});
