// 4.1.0 plan 4 (docs/plans/shipline-4-1-0-workflow-export.md): commit the workflow to a repo. The plan for a clean repo, an older
// install, a partial install and a collision; a run against a local bare remote (the branch is pushed, the user's checkout is
// unchanged, the files match the machine config and rules); no remote; gh signed out and the PR retry (the fake gh); a branch that
// exists; a concurrent run (409); the relay's commit_workflow tool. Real git, a fake gh (SHIPLINE_GH_BIN), no network.
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { IS_WIN, fakeGhBin, git, homeFor, makeRepo, removeDir, tmpDir } from '../helpers.mjs';
import { api, startUi } from './helpers.mjs';
import { committedOlder, ensureMachineSetup, writeMachineData } from '../../src/machine.mjs';
import { PACKAGE_VERSION, TEMPLATES } from '../../src/hashes.mjs';
import { BRANCH, planExport, retryPr, runExport } from '../../src/ui/workflow-export.mjs';
import { HttpError } from '../../src/ui/http.mjs';
import { isRelayPath } from '../../src/ui/auth.mjs';
import { handleMessage, workflowText } from '../../src/ui/relay.mjs';

const SKIP = IS_WIN ? 'the desktop app is macOS-only' : false;
const sha256 = (t) => crypto.createHash('sha256').update(t).digest('hex');
const SHIPPED_RULES = readFileSync(path.join(TEMPLATES, 'claude', 'skills', 'shipline-workflow', 'rules.md'), 'utf8');
const RULES_ADDITION = '\n- Teammates: always run the formatter.\n';
const GH_ENV = ['SHIPLINE_GH_BIN', 'FAKE_GH_MODE', 'FAKE_GH_PRS', 'FAKE_GH_NO_PR', 'FAKE_GH_PR_CREATE_ERR', 'FAKE_GH_PR_URL', 'FAKE_GH_COUNT'];

const ctxOf = (root) => ({ id: 'test', root, prompts: null });
const commitAll = (repo, message) => {
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', message);
};
// A bare repo as `origin`, with main pushed.
function addRemote(repo) {
  const bare = tmpDir('shipline-bare-');
  git(bare, 'init', '-q', '--bare');
  git(repo, 'remote', 'add', 'origin', bare);
  git(repo, 'push', '-q', '-u', 'origin', 'main');
  return bare;
}
const show = (bare, p, ref = BRANCH) => git(bare, 'show', `${ref}:${p}`);
const listFiles = (bare, ref = BRANCH) => git(bare, 'ls-tree', '-r', '--name-only', ref).split('\n');
const snapshot = (repo) => ({
  head: git(repo, 'rev-parse', 'HEAD'),
  branch: git(repo, 'rev-parse', '--abbrev-ref', 'HEAD'),
  status: git(repo, 'status', '--porcelain'),
  worktrees: git(repo, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).length,
});
const paths = (plan) => plan.files.map((f) => f.path);
const rejects = async (promise, code) => {
  const e = await promise.then(() => null, (err) => err);
  assert.ok(e instanceof HttpError, `expected an HttpError, got ${e && e.stack}`);
  assert.equal(e.code, code, e.message);
  return e;
};

// A repo with Shipline committed by an older app: one shipped script differs from the template, and VERSION says 4.0.0 and
// records that script as it was (so it counts as unedited and is replaced by the update).
function olderRepo() {
  const repo = makeRepo({ commitInit: true });
  const guard = path.join(repo, '.shipline', 'bin', 'guard.mjs');
  writeFileSync(guard, `${readFileSync(guard, 'utf8')}\n// an older guard\n`);
  const versionFile = path.join(repo, '.shipline', 'bin', 'VERSION');
  const v = JSON.parse(readFileSync(versionFile, 'utf8'));
  v.package = '4.0.0';
  v.files['.shipline/bin/guard.mjs'] = sha256(readFileSync(guard));
  writeFileSync(versionFile, JSON.stringify(v, null, 2) + '\n');
  commitAll(repo, 'older shipline');
  return repo;
}

// A repo set up with an old Shipline, committed: a config.yml, an old script (and one that is no longer shipped), the team's
// own agent file and an old hook entry. `version` is the VERSION it carries: undefined for none (pre-1.0), or an object.
const OLD_SETTINGS = { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node .shipline/bin/guard.mjs' }] }] } };
function legacyRepo({ version, scripts = true, agents = { 'builder.md': '# my own builder\n' } } = {}) {
  const repo = makeRepo({ init: false });
  const put = (p, text) => {
    mkdirSync(path.dirname(path.join(repo, p)), { recursive: true });
    writeFileSync(path.join(repo, p), text);
  };
  put('.shipline/config.yml', 'version: 1\ncommands:\n  test: "npm test"\n  lint: ""\n  build: ""\n  dev: ""\n');
  if (scripts) {
    put('.shipline/bin/guard.mjs', '// an old guard\n');
    put('.shipline/bin/old-tool.mjs', '// no longer shipped\n');
  }
  put('.claude/settings.json', JSON.stringify(OLD_SETTINGS, null, 2) + '\n');
  for (const [name, text] of Object.entries(agents)) put(`.claude/agents/${name}`, text);
  if (version) put('.shipline/bin/VERSION', JSON.stringify(version, null, 2) + '\n');
  commitAll(repo, 'old shipline');
  return repo;
}

describe('workflow export', { skip: SKIP }, () => {
  const dirs = [];
  const saved = {};
  let home;
  let ghPrs;
  let machine;

  const repoOf = (opts = { init: false }) => {
    const r = makeRepo(opts);
    dirs.push(r);
    return r;
  };

  before(() => {
    for (const k of GH_ENV) saved[k] = process.env[k];
    const scratch = tmpDir('shipline-wfx-');
    dirs.push(scratch);
    home = homeFor(scratch);
    ghPrs = path.join(scratch, 'prs.json');
    process.env.SHIPLINE_HOME = home;
    machine = ensureMachineSetup();
    // The app's own settings: edited rules and config, so the export has something of the user's to carry.
    writeFileSync(machine.rules, readFileSync(machine.rules, 'utf8') + RULES_ADDITION);
    writeFileSync(machine.config, readFileSync(machine.config, 'utf8').replace('branch_pattern: "{type}/{key}-{slug}"', 'branch_pattern: "{type}/{slug}"'));
  });
  beforeEach(() => {
    process.env.SHIPLINE_HOME = home;
    process.env.SHIPLINE_GH_BIN = fakeGhBin();
    for (const k of GH_ENV.slice(1)) delete process.env[k];
    writeFileSync(ghPrs, '{}');
    process.env.FAKE_GH_PRS = ghPrs;
  });
  after(() => {
    for (const k of GH_ENV) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    dirs.forEach(removeDir);
  });

  describe('the plan', () => {
    test('a clean repo: an install, the files to create, diffs for the four shared files, the app config and rules', async () => {
      const repo = repoOf();
      addRemote(repo);
      writeMachineData(repo, { commands: { test: 'npm test', lint: '', build: '', dev: 'npm run dev' }, commandsEdited: true });
      const before = snapshot(repo);
      const plan = await planExport(ctxOf(repo));
      assert.equal(plan.refused, undefined);
      assert.equal(plan.base, 'main');
      assert.equal(plan.branch, 'shipline/workflow');
      assert.equal(plan.mode, 'install');
      assert.equal(plan.hasRemote, true);
      for (const p of [
        '.shipline/bin/lib.mjs',
        '.shipline/bin/stage.mjs',
        '.shipline/bin/guard.mjs',
        '.shipline/bin/session-start.mjs',
        '.shipline/bin/prompt-submit.mjs',
        '.shipline/bin/record-answer.mjs',
        '.shipline/bin/run-hook.mjs',
        '.shipline/bin/VERSION',
        '.shipline/config.yml',
        '.claude/skills/shipline-workflow/rules.md',
        '.claude/skills/shipline-workflow/SKILL.md',
        '.claude/skills/shipline-setup/SKILL.md',
        '.claude/agents/planner.md',
        '.claude/settings.json',
        'CLAUDE.md',
      ]) {
        const f = plan.files.find((x) => x.path === p);
        assert.ok(f, `lists ${p}`);
        assert.equal(f.action, 'create', p);
      }
      assert.ok(!paths(plan).includes('.claude/agents/wireframe-proposer.md'), 'no UI, no wireframe-proposer');
      for (const p of ['.claude/settings.json', 'CLAUDE.md', '.shipline/config.yml', '.claude/skills/shipline-workflow/rules.md'])
        assert.ok(plan.files.find((x) => x.path === p).diff, `${p} has a diff`);
      assert.match(plan.files.find((x) => x.path === '.shipline/config.yml').diff, /test: npm test/);
      assert.match(plan.files.find((x) => x.path === '.claude/skills/shipline-workflow/rules.md').diff, /always run the formatter/);
      assert.deepEqual(snapshot(repo), before, 'planning changes nothing');
      assert.ok(!existsSync(path.join(repo, '.shipline')), 'and writes nothing into the checkout');
    });

    test('the plan reads the base branch, not the checkout: a committed install on main is seen from another branch', async () => {
      const repo = repoOf({ init: true, commitInit: true });
      addRemote(repo);
      git(repo, 'checkout', '-q', '-b', 'topic', 'HEAD~1'); // before shipline init: the checkout has none
      assert.ok(!existsSync(path.join(repo, '.shipline')));
      const plan = await planExport(ctxOf(repo));
      assert.equal(plan.mode, 'update');
    });

    test('an older install: an update; config.yml and rules.md are kept unless replaced', async () => {
      const repo = olderRepo();
      dirs.push(repo);
      addRemote(repo);
      const kept = await planExport(ctxOf(repo));
      assert.equal(kept.refused, undefined);
      assert.equal(kept.mode, 'update');
      const by = (plan, p) => plan.files.find((f) => f.path === p);
      assert.equal(by(kept, '.shipline/bin/guard.mjs').action, 'update');
      assert.equal(by(kept, '.shipline/bin/VERSION').action, 'update');
      assert.equal(by(kept, '.shipline/config.yml'), undefined);
      assert.equal(by(kept, '.claude/skills/shipline-workflow/rules.md'), undefined);
      assert.ok(kept.notes.some((n) => /kept as the repo has them/.test(n)));
      const replaced = await planExport(ctxOf(repo), { replaceConfig: true });
      assert.equal(by(replaced, '.claude/skills/shipline-workflow/rules.md').action, 'update');
      assert.match(by(replaced, '.claude/skills/shipline-workflow/rules.md').diff, /always run the formatter/);
      assert.equal(by(replaced, '.shipline/config.yml').action, 'update');
      assert.match(by(replaced, '.shipline/config.yml').diff, /branch_pattern: "\{type\}\/\{slug\}"/);
    });

    test('a pre-1.0 install (config.yml, no VERSION) is updated by path, not refused; config, rules and agents are kept', async () => {
      const repo = legacyRepo();
      dirs.push(repo);
      addRemote(repo);
      const plan = await planExport(ctxOf(repo));
      assert.equal(plan.refused, undefined);
      assert.equal(plan.mode, 'update');
      const by = (p) => plan.files.find((f) => f.path === p);
      assert.equal(by('.shipline/bin/guard.mjs').action, 'update');
      assert.equal(by('.shipline/bin/old-tool.mjs').action, 'remove', 'a script that is no longer shipped goes');
      assert.equal(by('.shipline/bin/VERSION').action, 'create');
      assert.equal(by('.claude/settings.json').action, 'update', 'the Shipline hook entries are replaced');
      assert.equal(by('.shipline/config.yml'), undefined);
      assert.equal(by('.claude/skills/shipline-workflow/rules.md')?.action, 'create', 'rules.md did not exist, so it is added');
      assert.equal(by('.claude/agents/builder.md'), undefined, "the team's agent file is not touched");
      assert.ok(plan.notes.some((n) => /builder\.md.*may reference old commands/.test(n)), plan.notes.join('|'));
      assert.ok(plan.notes.some((n) => /kept as the repo has them/.test(n)));
    });

    test('a 0.7-style VERSION (a package below 1.0.0, with a files record) is legacy too: unedited agents are replaced, edited ones kept', async () => {
      const planner = '# planner as 0.7 shipped it\n';
      const repo = legacyRepo({
        version: { package: '0.7.2', interface: 1, files: { '.claude/agents/planner.md': sha256(planner) } },
        agents: { 'planner.md': planner, 'builder.md': '# my own builder\n' },
      });
      dirs.push(repo);
      addRemote(repo);
      const plan = await planExport(ctxOf(repo));
      assert.equal(plan.refused, undefined, JSON.stringify(plan.refused));
      assert.equal(plan.mode, 'update');
      const by = (p) => plan.files.find((f) => f.path === p);
      assert.equal(by('.claude/agents/planner.md').action, 'update');
      assert.equal(by('.claude/agents/builder.md'), undefined);
      assert.equal(by('.shipline/bin/VERSION').action, 'update');
    });

    test('a 3.x install (VERSION 3.0.0, interface 1: the screenshot fixture legacy-api) reaches a working preview', async () => {
      // (No scripts of its own: this fixture has config.yml and VERSION only, as the screenshot repo does.)
      const repo = legacyRepo({ version: { package: '3.0.0', interface: 1 }, scripts: false });
      dirs.push(repo);
      addRemote(repo);
      const plan = await planExport(ctxOf(repo));
      assert.equal(plan.refused, undefined, JSON.stringify(plan.refused));
      assert.equal(plan.mode, 'update');
      assert.equal(plan.files.find((f) => f.path === '.shipline/bin/guard.mjs').action, 'create');
      assert.equal(plan.files.find((f) => f.path === '.shipline/bin/VERSION').action, 'update');
    });

    test('an install that is already current has nothing to commit', async () => {
      const repo = repoOf({ init: true, commitInit: true });
      addRemote(repo);
      const plan = await planExport(ctxOf(repo));
      assert.equal(plan.refused.reason, 'up-to-date');
    });

    test('a partial install is refused, listing what is there', async () => {
      const repo = repoOf();
      writeFileSync(path.join(repo, 'CLAUDE.md'), '# mine\n\n<!-- shipline:start -->\nold\n<!-- shipline:end -->\n');
      commitAll(repo, 'partial');
      addRemote(repo);
      const plan = await planExport(ctxOf(repo));
      assert.equal(plan.refused.reason, 'partial');
      assert.equal(plan.refused.message, 'This repo has part of a Shipline setup; remove these files first.');
      assert.deepEqual(plan.refused.paths, ['CLAUDE.md']);
      assert.deepEqual(plan.files, []);
    });

    test('a file that is not Shipline\'s in the way is a collision, listed', async () => {
      const repo = repoOf();
      mkdirSync(path.join(repo, '.shipline', 'bin'), { recursive: true });
      writeFileSync(path.join(repo, '.shipline', 'bin', 'lib.mjs'), '// mine\n');
      commitAll(repo, 'mine');
      addRemote(repo);
      const plan = await planExport(ctxOf(repo));
      assert.equal(plan.refused.reason, 'collision');
      assert.deepEqual(plan.refused.paths, ['.shipline/bin/lib.mjs']);
    });

    test('an invalid .claude/settings.json stops the export with its message', async () => {
      const repo = repoOf();
      mkdirSync(path.join(repo, '.claude'));
      writeFileSync(path.join(repo, '.claude', 'settings.json'), '{ nope');
      commitAll(repo, 'bad settings');
      addRemote(repo);
      const plan = await planExport(ctxOf(repo));
      assert.equal(plan.refused.reason, 'bad-settings');
      assert.equal(plan.refused.message, "`.claude/settings.json` isn't valid JSON; fix it first.");
    });

    test('an agent file the repo already has is kept and noted', async () => {
      const repo = repoOf();
      mkdirSync(path.join(repo, '.claude', 'agents'), { recursive: true });
      writeFileSync(path.join(repo, '.claude', 'agents', 'planner.md'), '---\nname: planner\n---\nmine\n');
      commitAll(repo, 'own planner');
      addRemote(repo);
      const plan = await planExport(ctxOf(repo));
      assert.ok(!paths(plan).includes('.claude/agents/planner.md'));
      assert.ok(plan.notes.some((n) => n.includes('.claude/agents/planner.md')));
    });

    test('a default branch that cannot be found offers the branches to pick from', async () => {
      const repo = repoOf();
      git(repo, 'branch', '-m', 'trunk');
      const bare = tmpDir('shipline-bare-');
      git(bare, 'init', '-q', '--bare');
      git(repo, 'remote', 'add', 'origin', bare);
      git(repo, 'push', '-q', 'origin', 'trunk');
      git(repo, 'fetch', '-q', 'origin');
      const plan = await planExport(ctxOf(repo));
      assert.equal(plan.needsBase, true);
      assert.deepEqual(plan.branches, ['trunk']);
      const picked = await planExport(ctxOf(repo), { base: 'trunk' });
      assert.equal(picked.base, 'trunk');
      assert.equal(picked.refused, undefined);
    });
  });

  describe('a run against a local bare remote', () => {
    test('the branch is pushed with the files, the PR opens, and the user\'s checkout is not touched', async () => {
      const repo = repoOf();
      const bare = addRemote(repo);
      writeMachineData(repo, { commands: { test: 'npm test', lint: '', build: '', dev: 'npm run dev' }, commandsEdited: true });
      // Uncommitted work in the checkout stays exactly as it is.
      writeFileSync(path.join(repo, 'wip.txt'), 'work in progress\n');
      const before = snapshot(repo);
      const stores = readdirSync(path.join(home, 'projects')).sort();
      const registry = existsSync(path.join(home, 'projects.json')) ? readFileSync(path.join(home, 'projects.json'), 'utf8') : null;

      const r = await runExport(ctxOf(repo));
      assert.equal(r.stage, 'done');
      assert.equal(r.pushed, true);
      assert.equal(r.branch, 'shipline/workflow');
      assert.equal(r.prUrl, 'https://github.com/acme/app/pull/77');

      assert.deepEqual(snapshot(repo), before, 'the checkout: HEAD, branch, status and worktrees are the same');
      assert.equal(readFileSync(path.join(repo, 'wip.txt'), 'utf8'), 'work in progress\n');
      assert.ok(!existsSync(path.join(repo, '.shipline')), 'no .shipline in the checkout');
      assert.deepEqual(readdirSync(path.join(home, 'projects')).sort(), stores, 'no task store was made');
      assert.equal(existsSync(path.join(home, 'projects.json')) ? readFileSync(path.join(home, 'projects.json'), 'utf8') : null, registry, 'the repo was not registered');

      assert.equal(git(bare, 'log', '-1', '--format=%s', BRANCH), 'Add the Shipline workflow');
      assert.equal(git(bare, 'log', '-1', '--format=%an', BRANCH), 'Shipline Test', "with the user's identity");
      assert.equal(git(bare, 'rev-parse', `${BRANCH}~1`), git(bare, 'rev-parse', 'main'), 'one commit on top of main');
      const files = listFiles(bare);
      for (const p of ['.shipline/bin/run-hook.mjs', '.shipline/bin/VERSION', '.shipline/config.yml', '.claude/settings.json', 'CLAUDE.md', 'README.md'])
        assert.ok(files.includes(p), p);
      assert.ok(!files.includes('wip.txt'));
      // The app's config and rules, in the committed form.
      const config = show(bare, '.shipline/config.yml');
      assert.match(config, /^# Shipline config\./);
      assert.match(config, /branch_pattern: "\{type\}\/\{slug\}"/);
      assert.match(config, /test: npm test/);
      assert.match(config, /dev: npm run dev/);
      assert.equal(show(bare, '.claude/skills/shipline-workflow/rules.md'), (SHIPPED_RULES + RULES_ADDITION).trimEnd());
      // The committed form of the hooks and VERSION.
      const settings = JSON.parse(show(bare, '.claude/settings.json'));
      assert.ok(JSON.stringify(settings.hooks).includes('run-hook.mjs'));
      assert.ok(!JSON.stringify(settings).includes(machine.dir));
      assert.equal(show(bare, '.shipline/bin/run-hook.mjs'), readFileSync(path.join(TEMPLATES, 'shipline', 'bin', 'run-hook.mjs'), 'utf8').trimEnd());
      const version = JSON.parse(show(bare, '.shipline/bin/VERSION'));
      assert.equal(version.package, PACKAGE_VERSION);
      assert.equal(version.files['.claude/skills/shipline-workflow/rules.md'], sha256(readFileSync(path.join(TEMPLATES, 'claude', 'skills', 'shipline-workflow', 'rules.md'))), 'rules.md counts as edited for a later upgrade');
      assert.ok(show(bare, 'CLAUDE.md').includes('<!-- shipline:start -->'));
    });

    test('a teammate who checks the branch out gets a working setup', async () => {
      const repo = repoOf();
      const bare = addRemote(repo);
      await runExport(ctxOf(repo));
      const clone = tmpDir('shipline-clone-');
      dirs.push(clone);
      git(clone, 'clone', '-q', '--branch', BRANCH, bare, 'c');
      const work = path.join(clone, 'c');
      assert.ok(existsSync(path.join(work, '.claude', 'skills', 'shipline-workflow', 'SKILL.md')));
      assert.ok(existsSync(path.join(work, '.claude', 'agents', 'builder.md')));
      assert.ok(JSON.stringify(JSON.parse(readFileSync(path.join(work, '.claude', 'settings.json'), 'utf8')).hooks).includes('.shipline/bin/run-hook.mjs'));
      assert.ok(existsSync(path.join(work, '.shipline', 'bin', 'guard.mjs')));
    });

    test('an older install is updated: the commit says so, shipped files are replaced, config and rules stay', async () => {
      const repo = olderRepo();
      dirs.push(repo);
      const bare = addRemote(repo);
      const committedRules = readFileSync(path.join(repo, '.claude', 'skills', 'shipline-workflow', 'rules.md'), 'utf8');
      const r = await runExport(ctxOf(repo));
      assert.equal(r.stage, 'done');
      assert.equal(git(bare, 'log', '-1', '--format=%s', BRANCH), 'Update the Shipline workflow');
      assert.equal(show(bare, '.shipline/bin/guard.mjs'), readFileSync(path.join(TEMPLATES, 'shipline', 'bin', 'guard.mjs'), 'utf8').trimEnd());
      assert.equal(JSON.parse(show(bare, '.shipline/bin/VERSION')).package, PACKAGE_VERSION);
      assert.equal(show(bare, '.claude/skills/shipline-workflow/rules.md'), committedRules.trimEnd(), 'rules.md kept');
      assert.match(readFileSync(path.join(repo, '.shipline', 'bin', 'guard.mjs'), 'utf8'), /an older guard/, "the user's checkout still has the old guard");
    });

    test('a pre-1.0 install is updated end to end: the PR carries VERSION with files and excluded; once merged, committedOlder is false and a second export plans nothing', async () => {
      const repo = legacyRepo();
      dirs.push(repo);
      const bare = addRemote(repo);
      assert.equal(committedOlder(repo), true);
      const r = await runExport(ctxOf(repo));
      assert.equal(r.stage, 'done', JSON.stringify(r));
      assert.equal(git(bare, 'log', '-1', '--format=%s', BRANCH), 'Update the Shipline workflow');
      assert.equal(show(bare, '.shipline/bin/guard.mjs'), readFileSync(path.join(TEMPLATES, 'shipline', 'bin', 'guard.mjs'), 'utf8').trimEnd());
      assert.ok(!listFiles(bare).includes('.shipline/bin/old-tool.mjs'), 'the script that is no longer shipped is gone');
      assert.equal(show(bare, '.claude/agents/builder.md'), '# my own builder', "the team's agent is kept");
      assert.match(show(bare, '.shipline/config.yml'), /test: "npm test"/, 'config.yml is kept');
      const version = JSON.parse(show(bare, '.shipline/bin/VERSION'));
      assert.equal(version.package, PACKAGE_VERSION);
      assert.ok(version.files && version.files['.shipline/bin/guard.mjs'], 'a files record of what was written');
      assert.deepEqual(version.excluded, ['.claude/agents/builder.md'], 'the kept agent file is named');
      assert.ok(!JSON.stringify(JSON.parse(show(bare, '.claude/settings.json'))).includes('"node .shipline/bin/guard.mjs"'), 'the old hook entry is replaced');

      // Merge it (as the team would), and ask again.
      git(repo, 'fetch', '-q', 'origin');
      git(repo, 'merge', '-q', '--ff-only', `origin/${BRANCH}`);
      git(repo, 'branch', '-D', BRANCH);
      git(repo, 'push', '-q', 'origin', 'main');
      assert.equal(committedOlder(repo), false);
      const again = await planExport(ctxOf(repo));
      assert.equal(again.refused.reason, 'up-to-date', JSON.stringify(again));
    });

    test('the steps: key and a custom section go out in the committed form: shipline:<name> agents are the repo\'s own bare names, the contracts folder is the repo\'s', async () => {
      const repo = repoOf();
      const bare = addRemote(repo);
      const cfgBefore = readFileSync(machine.config, 'utf8');
      const rulesBefore = readFileSync(machine.rules, 'utf8');
      const start = cfgBefore.indexOf('\nsteps:') + 1;
      const end = cfgBefore.indexOf('  custom: []\n', start) + '  custom: []\n'.length;
      writeFileSync(
        machine.config,
        `${cfgBefore.slice(0, start)}steps:\n  plan_review: ask\n  agents:\n    plan: shipline:planner\n    qa: my-qa\n    research: shipline:researcher\n    docs: shipline:docs-writer\n    debug: my-debugger\n  models:\n    build: opus\n    qa_run: haiku\n  custom:\n    - id: design-review\n      name: Design review\n      after: plan\n      mode: run\n      agent: shipline:builder\n      model: sonnet\n${cfgBefore.slice(end)}`,
      );
      writeFileSync(machine.rules, `${rulesBefore}\n## Design review\n\nFollow \`${machine.contracts}/qa.md\` and ask shipline:planner.\n`);
      try {
        await runExport(ctxOf(repo));
      } finally {
        writeFileSync(machine.config, cfgBefore);
        writeFileSync(machine.rules, rulesBefore);
      }
      const config = show(bare, '.shipline/config.yml');
      assert.match(config, /plan_review: ask/);
      assert.match(config, /^ {4}plan: planner$/m);
      assert.match(config, /^ {4}qa: my-qa$/m);
      assert.match(config, /^ {6}agent: builder$/m);
      // The roles plan 4 adds go out bare too; the models are copied as they are.
      assert.match(config, /^ {4}research: researcher$/m);
      assert.match(config, /^ {4}docs: docs-writer$/m);
      assert.match(config, /^ {4}debug: my-debugger$/m);
      assert.match(config, /^ {4}build: opus$/m);
      assert.match(config, /^ {4}qa_run: haiku$/m);
      assert.match(config, /^ {6}model: sonnet$/m);
      assert.ok(!config.includes('shipline:'), 'no plugin prefix in the committed config');
      const rules = show(bare, '.claude/skills/shipline-workflow/rules.md');
      assert.match(rules, /## Design review/);
      assert.ok(rules.includes('Follow `.claude/skills/shipline-workflow/contracts/qa.md` and ask planner.'), rules);
      assert.ok(!rules.includes(machine.dir));
      // The contracts themselves are part of the committed skill.
      for (const f of ['plan.md', 'qa.md', 'review.md', 'security-review.md', 'plan-review.md', 'research.md', 'debug.md', 'docs.md'])
        assert.ok(listFiles(bare).includes(`.claude/skills/shipline-workflow/contracts/${f}`), f);
    });

    test('a 3.x install (VERSION 3.0.0) gets a PR too', async () => {
      const repo = legacyRepo({ version: { package: '3.0.0', interface: 1 }, scripts: false });
      dirs.push(repo);
      const bare = addRemote(repo);
      const r = await runExport(ctxOf(repo));
      assert.equal(r.stage, 'done', JSON.stringify(r));
      assert.equal(JSON.parse(show(bare, '.shipline/bin/VERSION')).package, PACKAGE_VERSION);
    });

    test('updating with "replace config and rules" writes the app\'s', async () => {
      const repo = olderRepo();
      dirs.push(repo);
      const bare = addRemote(repo);
      await runExport(ctxOf(repo), { replaceConfig: true });
      assert.equal(show(bare, '.claude/skills/shipline-workflow/rules.md'), (SHIPPED_RULES + RULES_ADDITION).trimEnd());
      assert.match(show(bare, '.shipline/config.yml'), /branch_pattern: "\{type\}\/\{slug\}"/);
    });

    test('a refused plan stops the run and leaves nothing behind', async () => {
      const repo = repoOf();
      writeFileSync(path.join(repo, 'CLAUDE.md'), '<!-- shipline:start -->\nx\n<!-- shipline:end -->\n');
      commitAll(repo, 'partial');
      addRemote(repo);
      const before = snapshot(repo);
      const e = await rejects(runExport(ctxOf(repo)), 'partial');
      assert.deepEqual(e.details.paths, ['CLAUDE.md']);
      assert.deepEqual(snapshot(repo), before);
      assert.equal(git(repo, 'branch', '--list', BRANCH), '', 'the local branch was removed');
    });

    test('the remote cannot be reached: "Couldn\'t reach the remote", nothing left, and trying again works', async () => {
      const repo = repoOf();
      const bare = addRemote(repo);
      const real = bare;
      git(repo, 'remote', 'set-url', 'origin', path.join(bare, 'does-not-exist'));
      const e = await rejects(runExport(ctxOf(repo)), 'fetch-failed');
      assert.equal(e.message, "Couldn't reach the remote");
      assert.equal(git(repo, 'branch', '--list', BRANCH), '');
      git(repo, 'remote', 'set-url', 'origin', real);
      assert.equal((await runExport(ctxOf(repo))).stage, 'done');
    });

    test('a refused push removes the branch and the worktree', async () => {
      const repo = repoOf();
      const bare = addRemote(repo);
      mkdirSync(path.join(bare, 'hooks'), { recursive: true });
      const hook = path.join(bare, 'hooks', 'pre-receive');
      writeFileSync(hook, '#!/bin/sh\necho "no pushes today" >&2\nexit 1\n');
      chmodSync(hook, 0o755);
      const before = snapshot(repo);
      const e = await rejects(runExport(ctxOf(repo)), 'push-refused');
      assert.match(e.message, /no pushes today/);
      assert.deepEqual(snapshot(repo), before);
      assert.equal(git(repo, 'branch', '--list', BRANCH), '');
    });
  });

  describe('no remote', () => {
    test('the branch is kept locally with the commit, and no pull request is opened', async () => {
      const repo = repoOf();
      const before = snapshot(repo);
      const calls = path.join(path.dirname(ghPrs), 'gh-calls.txt');
      process.env.FAKE_GH_COUNT = calls;
      const plan = await planExport(ctxOf(repo));
      assert.equal(plan.hasRemote, false);
      assert.equal(plan.base, 'main');
      const r = await runExport(ctxOf(repo));
      assert.equal(r.stage, 'local');
      assert.equal(r.pushed, false);
      assert.equal(r.prUrl, undefined);
      assert.equal(r.message, 'The branch shipline/workflow has the commit. This repo has no remote, so no pull request was opened.');
      assert.equal(git(repo, 'log', '-1', '--format=%s', BRANCH), 'Add the Shipline workflow');
      assert.ok(git(repo, 'ls-tree', '-r', '--name-only', BRANCH).includes('.shipline/bin/run-hook.mjs'));
      assert.deepEqual(snapshot(repo), before, 'the checkout is the same and the worktree is gone');
      assert.ok(!existsSync(calls), 'gh was never called');
    });
  });

  describe('gh signed out', () => {
    test('the branch is pushed, the dialog is told to sign in, and "Open pull request" retries the PR only', async () => {
      const repo = repoOf();
      const bare = addRemote(repo);
      const calls = path.join(path.dirname(ghPrs), 'gh-calls-2.txt');
      process.env.FAKE_GH_COUNT = calls;
      process.env.FAKE_GH_MODE = 'signed-out';
      const r = await runExport(ctxOf(repo));
      assert.equal(r.stage, 'pr');
      assert.equal(r.pushed, true);
      assert.equal(r.signIn, true);
      assert.equal(r.message, 'Sign in to GitHub to open the pull request.');
      assert.equal(r.prUrl, undefined);
      assert.ok(listFiles(bare).includes('.shipline/bin/VERSION'), 'the branch is on the remote');
      assert.equal(git(repo, 'worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).length, 1);

      delete process.env.FAKE_GH_MODE; // signed in now
      const retried = await retryPr(ctxOf(repo));
      assert.equal(retried.stage, 'done');
      assert.equal(retried.prUrl, 'https://github.com/acme/app/pull/77');
      const created = readFileSync(calls, 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l))
        .filter((a) => a[0] === 'pr' && a[1] === 'create');
      assert.equal(created.length, 2, 'one failed call, one retry');
      assert.deepEqual(created[1].slice(0, 7), ['pr', 'create', '--base', 'main', '--head', 'shipline/workflow', '--title']);
      assert.equal(created[1][7], 'Add the Shipline workflow');
      assert.match(created[1][created[1].indexOf('--body') + 1], /Claude Code in a terminal|run `claude`/);
      assert.match(created[1][created[1].indexOf('--body') + 1], /optional/);
    });

    test('gh missing counts as "sign in" too, and another gh failure is shown as it is', async () => {
      const repo = repoOf();
      addRemote(repo);
      process.env.SHIPLINE_GH_BIN = path.join(path.dirname(ghPrs), 'no-such-gh');
      const r = await runExport(ctxOf(repo));
      assert.equal(r.stage, 'pr');
      assert.equal(r.signIn, true);
      process.env.SHIPLINE_GH_BIN = fakeGhBin();
      process.env.FAKE_GH_PR_CREATE_ERR = 'GraphQL: Something broke';
      const again = await retryPr(ctxOf(repo));
      assert.equal(again.stage, 'pr');
      assert.equal(again.signIn, false);
      assert.match(again.message, /Something broke/);
    });
  });

  describe('the branch exists', () => {
    test('refused with "A shipline/workflow branch already exists" and the open PR\'s link', async () => {
      const repo = repoOf();
      addRemote(repo);
      git(repo, 'branch', BRANCH);
      const plan = await planExport(ctxOf(repo));
      assert.equal(plan.refused.reason, 'branch-exists');
      assert.equal(plan.refused.message, 'A shipline/workflow branch already exists.');
      assert.equal(plan.refused.prUrl, 'https://github.com/acme/app/pull/12', 'gh pr view finds an open PR');
      assert.deepEqual(plan.files, []);
      const e = await rejects(runExport(ctxOf(repo)), 'branch-exists');
      assert.equal(e.details.prUrl, 'https://github.com/acme/app/pull/12');
      assert.ok(git(repo, 'branch', '--list', BRANCH), "the user's own branch is left alone");
    });

    test('no link when there is no open PR', async () => {
      const repo = repoOf();
      addRemote(repo);
      git(repo, 'branch', BRANCH);
      process.env.FAKE_GH_NO_PR = BRANCH;
      const plan = await planExport(ctxOf(repo));
      assert.equal(plan.refused.reason, 'branch-exists');
      assert.equal(plan.refused.prUrl, undefined);
    });
  });

  describe('one run per repo', () => {
    test('a second run while the first is going gets 409 export-running, and the first finishes', async () => {
      const repo = repoOf();
      const bare = addRemote(repo);
      const first = runExport(ctxOf(repo));
      await rejects(runExport(ctxOf(repo)), 'export-running');
      await rejects(retryPr(ctxOf(repo)), 'export-running');
      assert.equal((await first).stage, 'done');
      assert.ok(listFiles(bare).includes('.shipline/bin/VERSION'));
    });
  });
});

describe('the export routes (the app)', { skip: SKIP }, () => {
  const dirs = [];
  const saved = {};
  let ui;
  let repo;
  let bare;
  let repoId;
  const url = (p = '') => `/api/repos/${repoId}/workflow-export${p}`;

  before(async () => {
    for (const k of GH_ENV) saved[k] = process.env[k];
    process.env.SHIPLINE_GH_BIN = fakeGhBin();
    const start = makeRepo({ commitInit: true });
    repo = makeRepo({ init: false });
    bare = addRemote(repo);
    dirs.push(start, repo, bare);
    ui = await startUi(start, { desktop: true });
    const r = await api(ui, 'POST', '/api/projects/open', { body: { dir: repo } });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.mode, 'machine');
    repoId = r.json.repoId;
  });
  after(async () => {
    if (ui) await ui.close();
    for (const k of GH_ENV) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    dirs.forEach(removeDir);
  });

  test('GET gives the plan, and nothing is written', async () => {
    const r = await api(ui, 'GET', url());
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.mode, 'install');
    assert.equal(r.json.base, 'main');
    assert.ok(r.json.files.some((f) => f.path === '.shipline/bin/VERSION'));
    assert.ok(!existsSync(path.join(repo, '.shipline')));
    const idle = await api(ui, 'GET', url('/progress'));
    assert.deepEqual(idle.json, { running: false, stage: null });
  });

  test('POST runs it; two at once: one succeeds and the other is 409 export-running', async () => {
    const results = await Promise.all([api(ui, 'POST', url(), { body: {} }), api(ui, 'POST', url(), { body: {} })]);
    const statuses = results.map((r) => r.status).sort();
    assert.deepEqual(statuses, [200, 409], results.map((r) => r.text).join('\n'));
    const ok = results.find((r) => r.status === 200);
    assert.equal(ok.json.stage, 'done');
    assert.equal(ok.json.prUrl, 'https://github.com/acme/app/pull/77');
    assert.equal(results.find((r) => r.status === 409).json.error.code, 'export-running');
    assert.ok(existsSync(path.join(repo, '.git')) && !existsSync(path.join(repo, '.shipline')));
    assert.ok(git(bare, 'ls-tree', '-r', '--name-only', BRANCH).includes('.shipline/bin/VERSION'));
  });

  test('a second export is refused while the branch exists, with a 409 and the code', async () => {
    const r = await api(ui, 'POST', url(), { body: {} });
    assert.equal(r.status, 409);
    assert.equal(r.json.error.code, 'branch-exists');
  });

  test('POST /pr retries the PR only', async () => {
    const r = await api(ui, 'POST', url('/pr'), { body: {} });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.stage, 'done');
  });

  test('a non-object body is 400', async () => {
    const r = await api(ui, 'POST', url(), { body: '[]' });
    assert.equal(r.status, 400);
  });

  test('the relay\'s commit_workflow request is on the relay paths (no cookie)', () => {
    assert.ok(isRelayPath('/api/repos/abc/workflow-export/request'));
    assert.ok(!isRelayPath('/api/repos/abc/workflow-export'));
  });
});

describe('the commit_workflow relay tool', () => {
  const savedTools = process.env.SHIPLINE_UI_RELAY_TOOLS;
  after(() => {
    if (savedTools === undefined) delete process.env.SHIPLINE_UI_RELAY_TOOLS;
    else process.env.SHIPLINE_UI_RELAY_TOOLS = savedTools;
  });

  test('listed only when SHIPLINE_UI_RELAY_TOOLS names it; the call answers "created PR <url>", "cancelled" or the error', async () => {
    delete process.env.SHIPLINE_UI_RELAY_TOOLS;
    const none = await handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    assert.deepEqual(none.result.tools.map((t) => t.name), ['approve']);
    const refused = await handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'commit_workflow', arguments: {} } });
    assert.ok(refused.error, 'not listed, so not callable');

    process.env.SHIPLINE_UI_RELAY_TOOLS = 'approve,commit_workflow';
    const listed = await handleMessage({ jsonrpc: '2.0', id: 3, method: 'tools/list' });
    assert.deepEqual(listed.result.tools.map((t) => t.name), ['approve', 'commit_workflow']);
    const call = async (answer) => {
      const seen = [];
      const r = await handleMessage(
        { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'commit_workflow', arguments: { x: 1 } } },
        async () => assert.fail('not approve'),
        async () => assert.fail('not request_project'),
        async (args) => {
          seen.push(args);
          return answer;
        },
      );
      assert.deepEqual(seen, [{ x: 1 }]);
      return r.result;
    };
    const created = await call({ result: 'created', prUrl: 'https://github.com/acme/app/pull/5' });
    assert.equal(created.content[0].text, 'created PR https://github.com/acme/app/pull/5');
    assert.equal(created.isError, undefined);
    assert.equal((await call({ result: 'cancelled' })).content[0].text, 'cancelled');
    const failed = await call({ result: 'error', message: 'The push was refused: no' });
    assert.equal(failed.content[0].text, 'The push was refused: no');
    assert.equal(failed.isError, true);
    assert.equal(workflowText({ result: 'created', message: 'The branch shipline/workflow has the commit.' }), 'The branch shipline/workflow has the commit.');
  });
});

describe('the system prompt', () => {
  test('both machine variants tell Claude about commit_workflow', async () => {
    const { renderCommittedSystemPrompt, renderSystemPrompt } = await import('../../src/machine.mjs');
    for (const text of [renderSystemPrompt(), renderCommittedSystemPrompt()])
      assert.match(text, /If the user wants teammates to get this workflow, call commit_workflow/);
  });
});
