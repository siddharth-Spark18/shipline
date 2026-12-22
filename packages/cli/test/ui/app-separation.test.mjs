// 4.1.0 plan 2 (docs/plans/shipline-4-1-0-app-separation.md): the desktop app stands on its own. A repo with Shipline committed
// opens as an app (machine) repo in the app and stays a committed repo for `shipline ui`; the one-time migration moves the
// 4.0.0 app registry into the machine repos with the dev override; the install routes are off in the app; an older committed
// install is flagged; a committed repo's chats get the committed-repo system prompt. The UI server runs in-process.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { IS_WIN, makeRepo, removeDir, tmpDir } from '../helpers.mjs';
import { api, startUi } from './helpers.mjs';
import { registerProject, readRegistry, projectId } from '../../src/registry.mjs';
import {
  committedOlder,
  ensureMachineSetup,
  machineChatFlags,
  machinePaths,
  readMachineData,
  readMachineRepos,
  addMachineRepo,
} from '../../src/machine.mjs';
import { MIGRATION_MARKER, migrateAppRepos } from '../../src/ui/app-migration.mjs';
import { readDevOverride, writeDevOverride } from '../../src/ui/dev-server.mjs';
import { isMigrated } from '../../src/ui/preferences.mjs';

const SKIP = IS_WIN ? 'the desktop app is macOS-only' : false;
const versionFile = (dir) => path.join(dir, '.shipline', 'bin', 'VERSION');
const setPackage = (dir, pkg) => {
  const v = JSON.parse(readFileSync(versionFile(dir), 'utf8'));
  v.package = pkg;
  writeFileSync(versionFile(dir), JSON.stringify(v));
};

describe('opening a repo with Shipline committed', { skip: SKIP }, () => {
  let appStart; // the desktop server's start folder (a repo with Shipline committed)
  let cliStart;
  let target; // the repo opened afterwards
  let appUi;
  let cliUi;
  const dirs = [];

  before(async () => {
    appStart = makeRepo({ commitInit: true });
    cliStart = makeRepo({ commitInit: true });
    target = makeRepo({ commitInit: true });
    dirs.push(appStart, cliStart, target);
    appUi = await startUi(appStart, { desktop: true });
    cliUi = await startUi(cliStart);
  });
  after(async () => {
    if (appUi) await appUi.close();
    if (cliUi) await cliUi.close();
    dirs.forEach(removeDir);
  });

  test('in the app it opens as an app (machine) repo, with no managedByCli and no committed-setup answer', async () => {
    const r = await api(appUi, 'POST', '/api/projects/open', { body: { dir: target } });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.mode, 'machine');
    assert.equal(r.json.install, undefined);
    const again = await api(appUi, 'POST', '/api/projects/open', { body: { dir: target, mode: 'machine' } });
    assert.equal(again.status, 200, again.text);
    const list = (await api(appUi, 'GET', '/api/projects')).json;
    const p = list.find((x) => x.id === r.json.repoId);
    assert.ok(p, 'listed');
    assert.equal(p.mode, 'machine');
    assert.equal(p.managedByCli, undefined);
    assert.equal(list.filter((x) => x.id === r.json.repoId).length, 1, 'listed once');
  });

  test('for `shipline ui` it stays a committed repo, and mode machine on it is still 409', async () => {
    const r = await api(cliUi, 'POST', '/api/projects/open', { body: { dir: target } });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.mode, 'repo');
    const m = await api(cliUi, 'POST', '/api/projects/open', { body: { dir: target, mode: 'machine' } });
    assert.equal(m.status, 409);
    assert.equal(m.json.error.code, 'committed-setup');
  });

  test('committedOlder: set for a pre-4.1.0 or legacy committed install, not for a current one', async () => {
    const old = makeRepo({ commitInit: true });
    const current = makeRepo({ commitInit: true });
    const legacy = makeRepo({ commitInit: true });
    dirs.push(old, current, legacy);
    setPackage(old, '4.0.0');
    setPackage(current, '4.1.0');
    writeFileSync(versionFile(legacy), 'not json');
    assert.equal(committedOlder(old), true);
    assert.equal(committedOlder(current), false);
    assert.equal(committedOlder(legacy), true);
    assert.equal(committedOlder(makeRepo({ init: false })), false, 'no committed Shipline: nothing to update');

    const id = (await api(appUi, 'POST', '/api/projects/open', { body: { dir: old } })).json.repoId;
    const idCurrent = (await api(appUi, 'POST', '/api/projects/open', { body: { dir: current } })).json.repoId;
    const list = (await api(appUi, 'GET', '/api/projects')).json;
    assert.equal(list.find((x) => x.id === id).committedOlder, true);
    assert.equal(list.find((x) => x.id === idCurrent).committedOlder, undefined);
  });

  test('the notice can be dismissed per repo, and that is remembered', async () => {
    const id = projectId(target);
    assert.equal((await api(appUi, 'GET', '/api/preferences')).json.dismissedCommittedNotice, undefined);
    const bad = await api(appUi, 'POST', '/api/preferences', { body: { dismissCommittedNotice: 'nope' } });
    assert.equal(bad.status, 400);
    const r = await api(appUi, 'POST', '/api/preferences', { body: { dismissCommittedNotice: id } });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json.dismissedCommittedNotice, [id]);
    const twice = await api(appUi, 'POST', '/api/preferences', { body: { dismissCommittedNotice: id } });
    assert.deepEqual(twice.json.dismissedCommittedNotice, [id]);
    assert.deepEqual((await api(appUi, 'GET', '/api/preferences')).json.dismissedCommittedNotice, [id]);
  });
});

describe('the install routes', { skip: SKIP }, () => {
  let plain;
  let appUi;
  let cliUi;

  before(async () => {
    plain = makeRepo({ init: false }); // a git repo without Shipline: the server's start folder is an install context
    const other = makeRepo({ init: false });
    appUi = await startUi(plain, { desktop: true });
    cliUi = await startUi(other);
    cliUi.other = other;
  });
  after(async () => {
    if (appUi) await appUi.close();
    if (cliUi) await cliUi.close();
    removeDir(plain);
    removeDir(cliUi && cliUi.other);
  });

  test('in the app they answer 404 not-in-app', async () => {
    const info = await api(appUi, 'GET', '/api/install/info');
    assert.equal(info.status, 404, info.text);
    assert.equal(info.json.error.code, 'not-in-app');
    const post = await api(appUi, 'POST', '/api/install', { body: {} });
    assert.equal(post.status, 404, post.text);
    assert.equal(post.json.error.code, 'not-in-app');
  });

  test('for `shipline ui` the install info is served', async () => {
    const info = await api(cliUi, 'GET', '/api/install/info');
    assert.equal(info.status, 200, info.text);
  });
});

describe('the one-time migration of the 4.0.0 app registry', { skip: SKIP }, () => {
  let home;
  let saved;
  const dirs = [];

  before(() => {
    home = tmpDir('shipline-migrate-home-');
    dirs.push(home);
    saved = process.env.SHIPLINE_HOME;
    process.env.SHIPLINE_HOME = home;
  });
  after(() => {
    if (saved === undefined) delete process.env.SHIPLINE_HOME;
    else process.env.SHIPLINE_HOME = saved;
    dirs.forEach(removeDir);
  });

  test('registry entries become machine repos with their dev override; a missing root is dropped; it runs once', () => {
    const withOverride = makeRepo({ commitInit: true });
    const without = makeRepo({ commitInit: true });
    const gone = makeRepo({ commitInit: true });
    dirs.push(withOverride, without, gone);
    for (const d of [withOverride, without, gone]) registerProject(d);
    writeDevOverride(withOverride, 'npm run serve');
    removeDir(gone);

    const r = migrateAppRepos();
    assert.deepEqual(r, { moved: 2, dropped: 1, failed: false });

    const machine = readMachineRepos();
    assert.deepEqual(machine.map((m) => m.id).sort(), [projectId(withOverride), projectId(without)].sort());
    assert.equal(readMachineData(withOverride).commands.dev, 'npm run serve');
    assert.equal(readMachineData(withOverride).commandsEdited, true);
    assert.notEqual(readMachineData(without).commands.dev, 'npm run serve');
    assert.deepEqual(readRegistry().projects, [], 'the app registry is emptied');
    assert.equal(isMigrated(MIGRATION_MARKER), true);

    // Not again: a repo registered afterwards stays where it is.
    const late = makeRepo({ commitInit: true });
    dirs.push(late);
    registerProject(late);
    assert.equal(migrateAppRepos(), null);
    assert.equal(readRegistry().projects.length, 1);
    assert.equal(readDevOverride(withOverride), 'npm run serve', 'the override file itself is left alone');
  });
});

describe('the system prompt of an app chat', { skip: SKIP }, () => {
  let home;
  let saved;
  const dirs = [];

  before(() => {
    home = tmpDir('shipline-sysprompt-home-');
    dirs.push(home);
    saved = process.env.SHIPLINE_HOME;
    process.env.SHIPLINE_HOME = home;
    mkdirSync(home, { recursive: true });
  });
  after(() => {
    if (saved === undefined) delete process.env.SHIPLINE_HOME;
    else process.env.SHIPLINE_HOME = saved;
    dirs.forEach(removeDir);
  });

  test('a repo with committed Shipline gets the extra paragraph; one without gets the plain prompt', () => {
    const committed = makeRepo({ commitInit: true });
    const plain = makeRepo({ init: false });
    dirs.push(committed, plain);
    ensureMachineSetup();
    addMachineRepo(committed);
    addMachineRepo(plain);
    const p = machinePaths();
    const withNote = machineChatFlags(committed);
    const without = machineChatFlags(plain);
    assert.equal(without.systemPrompt, p.systemPrompt);
    assert.equal(withNote.systemPrompt, p.systemPromptCommitted);
    const text = readFileSync(withNote.systemPrompt, 'utf8');
    assert.match(text, /also has Shipline committed for terminal use/);
    assert.match(text, /`shipline:` plugin skills and agents/);
    assert.doesNotMatch(readFileSync(p.systemPrompt, 'utf8'), /committed for terminal use/);
  });
});
