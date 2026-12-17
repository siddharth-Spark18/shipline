// 4.0.0 plan A: Live review and Usage list projects through knownProjects(), so a repo opened in the desktop app (kept
// only in <SHIPLINE_HOME>/machine/repos.json, not in the registry) is found. Before this, Live review answered 404 for
// every chat in such a repo.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { removeDir, tmpDir } from '../helpers.mjs';
import { registerProject } from '../../src/registry.mjs';
import { knownProjects, listRepos } from '../../src/ui/usage/index.mjs';

let home;
let saved;
let cliRepo;
let appRepo;

const writeMachineRepos = (repos) => {
  mkdirSync(path.join(home, 'machine'), { recursive: true });
  writeFileSync(path.join(home, 'machine', 'repos.json'), JSON.stringify({ version: 1, repos }, null, 2) + '\n');
};

before(() => {
  saved = process.env.SHIPLINE_HOME;
  home = tmpDir('shipline-known-home-');
  process.env.SHIPLINE_HOME = home;
  cliRepo = tmpDir('shipline-known-cli-');
  appRepo = tmpDir('shipline-known-app-');
});

after(() => {
  if (saved === undefined) delete process.env.SHIPLINE_HOME;
  else process.env.SHIPLINE_HOME = saved;
  for (const d of [home, cliRepo, appRepo]) removeDir(d);
});

describe('knownProjects / listRepos', () => {
  test('a repo only in machine/repos.json is listed, with its folder name', () => {
    registerProject(cliRepo);
    const appId = 'abc123abc123';
    writeMachineRepos([{ id: appId, root: appRepo, group: null, addedAt: 'x', lastOpenedAt: 'x' }]);

    const ids = knownProjects().map((p) => p.id);
    assert.ok(ids.includes(appId), 'the app-opened repo is known');
    assert.equal(ids.length, 2);

    const app = listRepos().find((r) => r.repoId === appId);
    assert.ok(app, 'Usage and Live review see it');
    assert.equal(app.root, appRepo);
    assert.equal(app.name, path.basename(appRepo));
  });

  test('a repo in both lists appears once, the registry entry winning', () => {
    const id = knownProjects().find((p) => p.root === cliRepo).id;
    writeMachineRepos([{ id, root: '/somewhere/else', group: null, addedAt: 'x', lastOpenedAt: 'x' }]);
    const matches = knownProjects().filter((p) => p.id === id);
    assert.equal(matches.length, 1);
    assert.equal(matches[0].root, cliRepo);
  });

  test('no machine list (a CLI-only install): just the registry', () => {
    removeDir(path.join(home, 'machine'));
    assert.deepEqual(knownProjects().map((p) => p.root), [cliRepo]);
  });
});
