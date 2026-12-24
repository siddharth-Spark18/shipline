// The machine setup (src/machine.mjs): the folder the desktop app writes ($SHIPLINE_HOME/machine/), the hook and stage wrappers
// (with SHIPLINE_HOME, and a space in the path as in "Application Support"), the list of repos, a repo's machine data and the
// terminal toggle. Node 22+.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { IS_WIN, git, makeRepo, removeDir, tmpDir } from './helpers.mjs';
import {
  LOCAL_SETTINGS,
  MARKETPLACE_NAME,
  PLUGIN_ID,
  addMachineRepo,
  applyTerminal,
  chatSettings,
  clearChatSettings,
  findMachineRepo,
  machinePaths,
  materializeMachineSetup,
  planTerminal,
  readMachineData,
  readMachineRepos,
  refreshMachineData,
  removeChatSettings,
  removeMachineRepo,
  renderMachineText as renderMachineTextOf,
  renderSettings,
  renderSystemPrompt,
  commandProblem,
  setMachineCommands,
  terminalApplied,
  touchMachineRepo,
} from '../src/machine.mjs';
import { shippedAgents } from '../src/install.mjs';
import { SHIPLINE_AGENTS } from '../templates/shipline/bin/lib.mjs';

const [major] = process.versions.node.split('.').map(Number);
const skip = IS_WIN ? 'macOS only (sh wrappers)' : major < 22 ? 'Node 22+' : false;

describe('the machine setup', { skip }, () => {
  let base;
  let home;
  let repo;
  let savedHome;
  const savedEnv = {};

  before(() => {
    base = tmpDir('shipline-machine-');
    // No global git ignore (a developer's own may already ignore .claude/settings.local.json): the toggle then plans the exclude.
    for (const [k, v] of Object.entries({ GIT_CONFIG_GLOBAL: path.join(base, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', XDG_CONFIG_HOME: path.join(base, 'xdg') })) {
      savedEnv[k] = process.env[k];
      process.env[k] = v;
    }
    writeFileSync(path.join(base, 'gitconfig'), '');
    // A data folder with a space in its path, as the app's ~/Library/Application Support/Shipline has.
    home = path.join(base, 'Application Support', 'Shipline');
    mkdirSync(home, { recursive: true });
    savedHome = process.env.SHIPLINE_HOME;
    process.env.SHIPLINE_HOME = home;
    repo = path.join(base, 'a repo');
    mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'config', 'user.name', 'T');
    git(repo, 'config', 'user.email', 't@example.com');
    writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }));
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'init');
  });
  after(() => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    process.env.SHIPLINE_HOME = savedHome;
    removeDir(base);
  });

  test('materialize writes the machine folder, with the user files kept on a second run', () => {
    const p = materializeMachineSetup({ runtime: process.execPath });
    assert.equal(p.dir, path.join(home, 'machine'));
    for (const f of [p.config, p.rules, p.settings, p.systemPrompt, p.marketplaceFile, p.version, p.runHook, p.stage]) assert.ok(existsSync(f), f);
    assert.ok(existsSync(path.join(p.bin, 'lib.mjs')));
    assert.ok(existsSync(path.join(p.plugin, '.claude-plugin', 'plugin.json')));
    assert.ok(statSync(p.runHook).mode & 0o100);
    assert.equal(JSON.parse(readFileSync(p.marketplaceFile, 'utf8')).name, MARKETPLACE_NAME);
    assert.match(readFileSync(p.config, 'utf8'), /plans_dir: false/);
    writeFileSync(p.config, '# mine\nplans_dir: false\n');
    writeFileSync(p.rules, '# my rules\n');
    materializeMachineSetup({ runtime: process.execPath });
    assert.equal(readFileSync(p.config, 'utf8'), '# mine\nplans_dir: false\n');
    assert.equal(readFileSync(p.rules, 'utf8'), '# my rules\n');
  });

  // 4.2.0: the templates tell a committed repo's terminal user to update the workflow from the app or ask whoever added Shipline;
  // the machine setup has nothing committed, so what the app writes and the chat's system prompt carry the app-side wording.
  test('the rendered hook scripts and system prompt have no npx command and no committed-repo instruction', () => {
    const p = materializeMachineSetup({ runtime: process.execPath });
    const texts = [['system prompt', renderSystemPrompt()], ['system-prompt.md', readFileSync(p.systemPrompt, 'utf8')]];
    for (const name of readdirSync(p.bin)) if (name.endsWith('.mjs')) texts.push([name, readFileSync(path.join(p.bin, name), 'utf8')]);
    for (const [label, text] of texts) {
      assert.ok(!/npx @forgeyard\/shipline/.test(text), `${label}: an npx command`);
      assert.ok(!text.includes('Update workflow…'), `${label}: Update workflow…`);
      assert.ok(!text.includes('whoever added Shipline'), `${label}: whoever added Shipline`);
      assert.ok(!text.includes('Commit workflow to repo'), `${label}: Commit workflow to repo`);
    }
    assert.match(readFileSync(path.join(p.bin, 'run-hook.mjs'), 'utf8'), /Open the Shipline app once to repair the setup\./);
    assert.match(readFileSync(path.join(p.bin, 'run-hook.mjs'), 'utf8'), /Update the Shipline app\./);
    assert.match(readFileSync(path.join(p.bin, 'stage.mjs'), 'utf8'), /Open the Shipline app once to repair the setup\./);
    assert.match(renderSystemPrompt(), /Customize with `\/shipline:shipline-setup` or the Shipline app \(Setup\)\./);
  });

  test('the wrappers export SHIPLINE_HOME and quote every path (single quotes, a quote in a path)', () => {
    const p = machinePaths();
    for (const [file, script] of [[p.runHook, 'run-hook.mjs'], [p.stage, 'stage.mjs']]) {
      const text = readFileSync(file, 'utf8');
      assert.match(text, /^#!\/bin\/sh\n/);
      assert.ok(text.includes(`ELECTRON_RUN_AS_NODE=1 SHIPLINE_MACHINE=1 SHIPLINE_HOME='${home}' exec "$APP" '${path.join(p.bin, script)}' "$@"`), text);
      assert.ok(text.includes(`APP='${process.execPath}'`));
    }
    // An apostrophe in a path is escaped for sh.
    const odd = path.join(base, "it's here", 'Shipline');
    mkdirSync(odd, { recursive: true });
    process.env.SHIPLINE_HOME = odd;
    try {
      materializeMachineSetup({ runtime: process.execPath });
      assert.ok(readFileSync(machinePaths().runHook, 'utf8').includes(`SHIPLINE_HOME='${path.join(base, "it'\\''s here", 'Shipline')}'`));
      const r = spawnSync(machinePaths().runHook, ['session-start'], { cwd: repo, input: JSON.stringify({ session_id: 's' }), encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
      assert.ok(!r.stdout.includes('crashed'), r.stdout);
    } finally {
      process.env.SHIPLINE_HOME = home;
      materializeMachineSetup({ runtime: process.execPath });
    }
  });

  test('a hook runs end to end through the wrapper in a data folder with a space, and finds the app\'s store', () => {
    const env = { ...process.env };
    delete env.SHIPLINE_HOME; // the wrapper must supply it
    for (const k of ['CLAUDE_PROJECT_DIR', 'SHIPLINE_SESSION', 'CLAUDE_ENV_FILE']) delete env[k];
    const r = spawnSync(machinePaths().runHook, ['session-start'], { cwd: repo, env, input: JSON.stringify({ session_id: 'abc' }), encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const out = JSON.parse(r.stdout);
    assert.match(out.hookSpecificOutput.additionalContext, /Session id: abc/);
    assert.ok(existsSync(path.join(home, 'projects')), 'the store is under the app data folder');
    assert.equal(readdirSync(path.join(home, 'projects')).length > 0, true);
    // The stage wrapper too.
    const s = spawnSync(machinePaths().stage, ['status'], { cwd: repo, env: { ...env, SHIPLINE_SESSION: 'abc' }, encoding: 'utf8' });
    assert.ok(s.status === 0 || s.status === 1, s.stderr);
    assert.ok(!/ENOENT|Cannot find module/.test(s.stderr), s.stderr);
  });

  test('a missing runtime: the hook wrapper says so and exits 0; the stage wrapper exits 1', () => {
    const gone = path.join(base, 'gone', 'Shipline');
    materializeMachineSetup({ runtime: gone });
    try {
      const h = spawnSync(machinePaths().runHook, ['session-start'], { cwd: repo, input: '{}', encoding: 'utf8' });
      assert.equal(h.status, 0);
      assert.match(JSON.parse(h.stdout).systemMessage, /app is missing/);
      const s = spawnSync(machinePaths().stage, ['status'], { cwd: repo, encoding: 'utf8' });
      assert.equal(s.status, 1);
      assert.match(s.stderr, /app is missing/);
    } finally {
      materializeMachineSetup({ runtime: process.execPath });
    }
  });

  test('the settings call the quoted wrapper, and the stage allow rule and the store rules name the app data folder', () => {
    const p = machinePaths();
    const s = renderSettings();
    for (const entries of Object.values(s.hooks))
      for (const e of entries) for (const h of e.hooks) assert.ok(h.command.startsWith(`'${p.runHook}' `), h.command);
    assert.ok(s.permissions.allow.includes(`Bash('${p.stage}':*)`));
    const rel = path.relative(process.env.HOME, home);
    const rule = rel.startsWith('..') ? `/${home}` : `~/${rel}`;
    assert.ok(s.permissions.allow.includes(`Read(${rule}/**)`), JSON.stringify(s.permissions.allow));
    assert.ok(s.permissions.allow.includes(`Edit(${rule}/**)`));
    assert.ok(!renderSystemPrompt().includes('~/.shipline'));
  });

  test('repos.json: add, touch, find, remove; the entry carries the git group', () => {
    assert.deepEqual(readMachineRepos(), []);
    const e = addMachineRepo(repo);
    assert.equal(e.root, git(repo, 'rev-parse', '--show-toplevel'));
    assert.ok(findMachineRepo(e.id));
    const before = e.lastOpenedAt;
    const t = touchMachineRepo(e.id);
    assert.ok(t.lastOpenedAt >= before);
    assert.equal(readMachineRepos().length, 1);
    assert.equal(JSON.parse(readFileSync(machinePaths().repos, 'utf8')).version, 1);
    assert.equal(removeMachineRepo(e.id), true);
    assert.equal(removeMachineRepo(e.id), false);
    assert.deepEqual(readMachineRepos(), []);
  });

  test('machine.json: detected commands first, then edited ones stick until redetected', () => {
    refreshMachineData(repo);
    let d = readMachineData(repo);
    assert.equal(d.commandsEdited, false);
    assert.match(d.commands.test, /test/);
    setMachineCommands(repo, { commands: { test: 'make check' } });
    refreshMachineData(repo);
    d = readMachineData(repo);
    assert.equal(d.commands.test, 'make check');
    assert.equal(d.commandsEdited, true);
    setMachineCommands(repo, { redetect: true });
    d = readMachineData(repo);
    assert.equal(d.commandsEdited, false);
    assert.notEqual(d.commands.test, 'make check');
  });

  test('commands.qa: saving only it leaves detection on, and a later detection and "Detect again" keep it', () => {
    setMachineCommands(repo, { commands: { qa: 'node qa-server.js' } });
    let d = readMachineData(repo);
    assert.equal(d.commandsEdited, false, 'the other commands are still detected');
    refreshMachineData(repo);
    assert.equal(readMachineData(repo).commands.qa, 'node qa-server.js');
    setMachineCommands(repo, { commands: { test: 'make check' } });
    setMachineCommands(repo, { redetect: true });
    d = readMachineData(repo);
    assert.equal(d.commandsEdited, false);
    assert.equal(d.commands.qa, 'node qa-server.js');
    setMachineCommands(repo, { commands: { qa: '' } });
    assert.equal(readMachineData(repo).commands.qa, '');
  });

  test('commandProblem: one line, at most 500 characters, no control characters; the QA command must pass the guardrails', () => {
    for (const ok of ['PORT=4000 node src/server.js', 'HOME="$(mktemp -d)" node src/server.js', '', '  ']) assert.equal(commandProblem(repo, 'qa', ok), null, ok);
    assert.match(commandProblem(repo, 'test', 'a\nb'), /one line/);
    assert.match(commandProblem(repo, 'test', 'a\u0007b'), /control characters/);
    assert.match(commandProblem(repo, 'test', 'x'.repeat(501)), /longer than 500/);
    assert.match(commandProblem(repo, 'test', 5), /text/);
    assert.match(commandProblem(repo, 'qa', 'npm install left-pad && npm start'), /guardrails would stop QA/);
    assert.equal(commandProblem(repo, 'test', 'npm install left-pad && npm test'), null, 'only the QA command starts on its own');
  });

  test('the terminal toggle: plan writes nothing; apply adds the hooks, rule, marketplace and plugin; remove takes exactly those out', () => {
    const file = path.join(repo, LOCAL_SETTINGS);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ permissions: { allow: ['Bash(ls:*)'] }, env: { A: '1' } }, null, 2) + '\n');
    const before = readFileSync(file, 'utf8');
    const plan = planTerminal(repo, true);
    assert.equal(readFileSync(file, 'utf8'), before, 'planning writes nothing');
    assert.equal(plan.unchanged, false);
    assert.deepEqual(plan.exclude && plan.exclude.line, LOCAL_SETTINGS);

    applyTerminal(repo, true);
    const on = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(on.env.A, '1');
    assert.ok(on.permissions.allow.includes('Bash(ls:*)'));
    assert.equal(on.enabledPlugins[PLUGIN_ID], true);
    assert.equal(on.extraKnownMarketplaces[MARKETPLACE_NAME].source.path, machinePaths().marketplace);
    const commands = Object.values(on.hooks).flatMap((l) => l.flatMap((e) => e.hooks.map((h) => h.command)));
    assert.ok(commands.length > 0 && commands.every((c) => c.startsWith(`'${machinePaths().runHook}' `)));
    assert.equal(terminalApplied(repo), true);
    assert.equal(readMachineData(repo).terminal, true);
    assert.ok(readFileSync(path.join(repo, '.git', 'info', 'exclude'), 'utf8').split('\n').includes(LOCAL_SETTINGS));

    applyTerminal(repo, true); // idempotent
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), on);

    applyTerminal(repo, false);
    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { permissions: { allow: ['Bash(ls:*)'] }, env: { A: '1' } });
    assert.equal(terminalApplied(repo), false);
    assert.equal(readMachineData(repo).terminal, false);
  });

  test('removing the toggle from a file that held only its work deletes the file; invalid JSON is refused untouched', () => {
    const r2 = makeRepo({ init: false });
    try {
      applyTerminal(r2, true);
      const file = path.join(r2, LOCAL_SETTINGS);
      assert.ok(existsSync(file));
      applyTerminal(r2, false);
      assert.equal(existsSync(file), false);
      writeFileSync(file, '{ nope');
      assert.throws(() => planTerminal(r2, true), /not valid JSON/);
      assert.equal(readFileSync(file, 'utf8'), '{ nope');
    } finally {
      removeDir(r2);
    }
  });
});

// 4.2.0: the qa-run wrapper, the security files and the rules.md merge of the machine setup.
describe('the machine setup: qa-run, security files, rules migration', { skip }, () => {
  let base;
  let home;
  let repo;
  let savedHome;
  const savedEnv = {};
  const TPL = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'templates', 'claude', 'skills', 'shipline-workflow');
  const RELEASED = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'released');
  const SECURITY = ['appsec-checklist.md', 'core.md', 'requirements.md', 'stack-aws-s3.md', 'stack-express.md', 'stack-fastapi.md', 'stack-firebase.md', 'stack-llm.md', 'stack-nextjs.md', 'stack-spa.md', 'stack-supabase.md'];

  before(() => {
    base = tmpDir('shipline-machine42-');
    for (const [k, v] of Object.entries({ GIT_CONFIG_GLOBAL: path.join(base, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', XDG_CONFIG_HOME: path.join(base, 'xdg') })) {
      savedEnv[k] = process.env[k];
      process.env[k] = v;
    }
    writeFileSync(path.join(base, 'gitconfig'), '');
    home = path.join(base, 'Application Support', 'Shipline');
    mkdirSync(home, { recursive: true });
    savedHome = process.env.SHIPLINE_HOME;
    process.env.SHIPLINE_HOME = home;
    repo = path.join(base, 'a repo');
    mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'config', 'user.name', 'T');
    git(repo, 'config', 'user.email', 't@example.com');
    writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ dependencies: { next: '15.0.0', '@supabase/supabase-js': '2.0.0' } }));
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'init');
  });
  after(() => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    process.env.SHIPLINE_HOME = savedHome;
    removeDir(base);
  });

  test('the qa-run wrapper is written like the stage one; the allow rule, the prompt and the skill name it', () => {
    const p = materializeMachineSetup({ runtime: process.execPath });
    const text = readFileSync(p.qaRun, 'utf8');
    assert.ok(text.includes(`ELECTRON_RUN_AS_NODE=1 SHIPLINE_MACHINE=1 SHIPLINE_HOME='${home}' exec "$APP" '${path.join(p.bin, 'qa-run.mjs')}' "$@"`), text);
    assert.ok(statSync(p.qaRun).mode & 0o100);
    assert.ok(existsSync(path.join(p.bin, 'qa-run.mjs')));
    assert.ok(renderSettings().permissions.allow.includes(`Bash('${p.qaRun}':*)`));
    const skill = readFileSync(path.join(p.plugin, 'skills', 'shipline-workflow', 'rules.md'), 'utf8');
    assert.ok(skill.includes(`'${p.qaRun}' --all`) || skill.includes(`${p.qaRun} --all`), 'the rules name the wrapper');
    assert.ok(!skill.includes('node .shipline/bin/qa-run.mjs'));
  });

  test('qa-run works in machine mode: it finds the task of its session and runs an approved command case', () => {
    const p = machinePaths();
    const env = { ...process.env, SHIPLINE_SESSION: 'qa-m1' };
    for (const k of ['CLAUDE_PROJECT_DIR', 'CLAUDE_ENV_FILE']) delete env[k];
    const start = spawnSync(p.stage, ['start', '--title', 'Machine QA'], { cwd: repo, env, encoding: 'utf8' });
    assert.equal(start.status, 0, start.stderr);
    const dir = /Started \w+ task in (.+)\n/.exec(start.stdout)[1];
    const cases = [{ id: 'TC-1', title: 't', criterion: 'c', type: 'cli', expected: 'e', run: [{ step: 'command', command: 'echo from the machine' }] }];
    writeFileSync(path.join(dir, 'test-cases.json'), JSON.stringify({ version: 1, rounds: 0, cases }));
    const shown = spawnSync(p.stage, ['cases', '--commands'], { cwd: repo, env, encoding: 'utf8' });
    assert.equal(shown.status, 0, shown.stderr);
    // The developer's answer, as the hook records it.
    const hash = JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8')).qa_commands_shown.commandsHash;
    const m = JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    m.answers = { qa_commands: { answer: 'Yes, run them', at: 'x', commandsHash: hash } };
    writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(m));
    const r = spawnSync(p.qaRun, ['--all'], { cwd: repo, env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /TC-1 passed/);
    const out = JSON.parse(readFileSync(path.join(dir, 'test-cases.json'), 'utf8'));
    assert.equal(out.cases[0].status, 'passed');
    assert.equal(out.cases[0].evidence[0].output.trim(), 'from the machine');
  });

  test('the security files are written (11), worded for the machine, overriding the plugin copies; session start names the detected stacks', () => {
    const p = materializeMachineSetup({ runtime: process.execPath });
    assert.deepEqual(readdirSync(p.security).filter((n) => n.endsWith('.md')).sort(), SECURITY);
    for (const name of SECURITY) {
      assert.equal(readFileSync(path.join(p.plugin, 'skills', 'shipline-workflow', 'security', name), 'utf8'), readFileSync(path.join(p.security, name), 'utf8'), name);
    }
    const rules = readFileSync(p.rules, 'utf8');
    assert.ok(rules.includes(`${p.security}/requirements.md`), 'the rules point at the machine folder');
    assert.ok(!rules.includes('.claude/skills/shipline-workflow/security/'));
    const r = spawnSync(p.runHook, ['session-start'], { cwd: repo, input: JSON.stringify({ session_id: 'sec1' }), encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const ctx = JSON.parse(r.stdout).hookSpecificOutput.additionalContext;
    assert.ok(ctx.includes(`Security rules: \`${p.security}/core.md\`, plus \`${p.security}/stack-nextjs.md\`, \`${p.security}/stack-supabase.md\` (detected: Next.js, Supabase).`), ctx);
  });

  test('an edited security file is kept on the next launch; an unedited one is replaced when the shipped text changes', () => {
    const p = materializeMachineSetup({ runtime: process.execPath });
    const mine = path.join(p.security, 'core.md');
    writeFileSync(mine, '# my security rules\n');
    // The shipped text of stack-spa.md "changed": the file holds the old text its record names.
    const spa = path.join(p.security, 'stack-spa.md');
    const oldText = '# an older shipped text\n';
    writeFileSync(spa, oldText);
    const record = JSON.parse(readFileSync(path.join(p.security, '.shipped.json'), 'utf8'));
    record['stack-spa.md'] = createHash('sha256').update(oldText).digest('hex');
    writeFileSync(path.join(p.security, '.shipped.json'), JSON.stringify(record));
    materializeMachineSetup({ runtime: process.execPath });
    assert.equal(readFileSync(mine, 'utf8'), '# my security rules\n');
    assert.match(readFileSync(spa, 'utf8'), /React \/ Vite \/ Vue SPAs/);
    assert.equal(readFileSync(path.join(p.plugin, 'skills', 'shipline-workflow', 'security', 'core.md'), 'utf8'), '# my security rules\n');
    // Still kept after another launch (the record forgot it).
    materializeMachineSetup({ runtime: process.execPath });
    assert.equal(readFileSync(mine, 'utf8'), '# my security rules\n');
    rmSync(mine);
    materializeMachineSetup({ runtime: process.execPath });
    assert.match(readFileSync(mine, 'utf8'), /^# Security rules/, 'a missing file is written again');
  });

  describe('rules.md', () => {
    const old31 = () => readFileSync(path.join(RELEASED, 'rules-3.1.0.md'), 'utf8');
    const reset = (text) => {
      const p = machinePaths();
      writeFileSync(p.rules, text);
      writeFileSync(p.version, '4.1.0\n');
      rmSync(p.rulesNotice, { force: true });
      return p;
    };

    test('a 3.1.0 rules.md (4.0.0 and 4.1.0 wrote it) that nobody edited becomes the new one, with no notice', () => {
      const p = reset(renderMachineTextOf(old31()));
      materializeMachineSetup({ runtime: process.execPath });
      const now = readFileSync(p.rules, 'utf8');
      assert.deepEqual([...now.matchAll(/^## (.+)$/gm)].map((m) => m[1]), ['Understand', 'Plan', 'Build', 'Verify', 'Commit & PR', 'PR follow-up']);
      assert.equal(existsSync(p.rulesNotice), false);
      assert.equal(readFileSync(path.join(p.plugin, 'skills', 'shipline-workflow', 'rules.md'), 'utf8'), now);
    });

    test('an edited one is merged ((review) markers) and rules-notice.json is written; a later launch leaves it alone', () => {
      const edited = renderMachineTextOf(old31()).replace(/(## Build\n\n)/, '$1- TEAM RULE: run the linter first.\n').replace(/(## Explore\n\n)/, '$1- TEAM RULE: read the ADRs.\n');
      const p = reset(edited);
      materializeMachineSetup({ runtime: process.execPath });
      const merged = readFileSync(p.rules, 'utf8');
      assert.ok(merged.includes('- TEAM RULE: run the linter first.'));
      assert.ok(merged.includes('### New in 4.2.0 (review)'));
      assert.ok(merged.includes('### From your old rules (review)\n\n- TEAM RULE: read the ADRs.'));
      assert.ok(!merged.includes('## Explore'));
      const notice = JSON.parse(readFileSync(p.rulesNotice, 'utf8'));
      assert.equal(notice.version, '4.2.0');
      assert.ok(Date.parse(notice.at) > 0);
      assert.equal(readFileSync(path.join(p.plugin, 'skills', 'shipline-workflow', 'rules.md'), 'utf8'), merged);
      materializeMachineSetup({ runtime: process.execPath });
      assert.equal(readFileSync(p.rules, 'utf8'), merged, 'not merged twice');
    });

    test('a rules.md that is not for the nine-step path (a 4.2 user\'s own) is left as it is', () => {
      const p = machinePaths();
      writeFileSync(p.rules, '# my rules\n\n## Plan\n\n- mine\n');
      writeFileSync(p.version, '4.2.0\n');
      rmSync(p.rulesNotice, { force: true });
      materializeMachineSetup({ runtime: process.execPath });
      assert.equal(readFileSync(p.rules, 'utf8'), '# my rules\n\n## Plan\n\n- mine\n');
      assert.equal(existsSync(p.rulesNotice), false);
    });
  });
});

describe('the machine setup: the customizable flow', { skip }, () => {
  let base;
  let home;
  let repo;
  let savedHome;
  const savedEnv = {};
  const CONTRACTS = ['debug.md', 'docs.md', 'plan-review.md', 'plan.md', 'qa.md', 'research.md', 'review.md', 'security-review.md'];

  before(() => {
    base = tmpDir('shipline-machine-flow-');
    for (const [k, v] of Object.entries({ GIT_CONFIG_GLOBAL: path.join(base, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', XDG_CONFIG_HOME: path.join(base, 'xdg') })) {
      savedEnv[k] = process.env[k];
      process.env[k] = v;
    }
    writeFileSync(path.join(base, 'gitconfig'), '');
    home = path.join(base, 'Application Support', 'Shipline');
    mkdirSync(home, { recursive: true });
    savedHome = process.env.SHIPLINE_HOME;
    process.env.SHIPLINE_HOME = home;
    repo = path.join(base, 'a repo');
    mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'config', 'user.name', 'T');
    git(repo, 'config', 'user.email', 't@example.com');
    writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }));
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'init');
  });
  after(() => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    process.env.SHIPLINE_HOME = savedHome;
    removeDir(base);
  });

  test('the contracts are in the plugin, and every machine path named in the plugin\'s files exists', () => {
    const p = materializeMachineSetup({ runtime: process.execPath });
    const dir = path.join(p.plugin, 'skills', 'shipline-workflow', 'contracts');
    assert.deepEqual(readdirSync(dir).sort(), CONTRACTS);
    assert.equal(p.contracts, dir);
    const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
    const escaped = p.dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`${escaped}[A-Za-z0-9_./-]*`, 'g');
    let checked = 0;
    for (const file of walk(p.plugin)) {
      const text = readFileSync(file, 'utf8');
      for (const m of text.matchAll(re)) {
        // A glob or a placeholder in the prose (`stack-*.md`, `<role>.md`) is not a path.
        const found = m[0].replace(/[.,;:]+$/, '');
        const after = text[m.index + m[0].length];
        if (after === '*' || after === '<' || /\*|</.test(found)) continue;
        if (/stack-$|\/stack-$/.test(found)) continue;
        assert.ok(existsSync(found), `${path.relative(p.plugin, file)} names ${found}, which does not exist`);
        checked++;
      }
    }
    assert.ok(checked > 10, `checked ${checked} paths`);
    // The agents point at their contracts in the plugin's own folder.
    const planner = readFileSync(path.join(p.plugin, 'agents', 'planner.md'), 'utf8');
    assert.ok(planner.includes(`${p.contracts}/plan.md`), planner);
    assert.ok(!planner.includes('.claude/skills/shipline-workflow/contracts/'));
  });

  test('the names renderMachineText rewrites and the system prompt lists follow the agent files Shipline ships', () => {
    const shipped = shippedAgents();
    assert.deepEqual(shipped, ['planner', 'researcher', 'debugger', 'wireframe-proposer', 'plan-reviewer', 'qa-bug-hunter', 'builder', 'docs-writer', 'reviewer', 'security-reviewer']);
    assert.deepEqual([...shipped].sort(), [...SHIPLINE_AGENTS].sort(), 'plan 4 ships every agent a `shipline:` value may name');
    for (const name of shipped) {
      assert.equal(renderMachineTextOf(`the ${name} agent, \`${name}\``), `the shipline:${name} agent, \`shipline:${name}\``, name);
      assert.ok(renderSystemPrompt().includes(`\`shipline:${name}\``), name);
    }
    // `docs-writer`, not `docs`: `docs` is also a task type and a commit prefix, and the list of types must not be rewritten.
    assert.equal(renderMachineTextOf('the types feat, fix, chore, `docs`, refactor and the docs agent'), 'the types feat, fix, chore, `docs`, refactor and the docs agent');
    assert.equal(renderMachineTextOf('`docs-writer`'), '`shipline:docs-writer`');
  });

  test('the contracts folder is rewritten to the plugin\'s, and `stage.mjs` prints Shipline\'s agents with the plugin prefix and the contract\'s absolute path', () => {
    const p = materializeMachineSetup({ runtime: process.execPath });
    assert.equal(renderMachineTextOf('see .claude/skills/shipline-workflow/contracts/qa.md'), `see ${p.contracts}/qa.md`);
    const env = { ...process.env, SHIPLINE_SESSION: 'flow-m1' };
    for (const k of ['CLAUDE_PROJECT_DIR', 'CLAUDE_ENV_FILE']) delete env[k];
    const start = spawnSync(p.stage, ['start', '--title', 'Machine flow'], { cwd: repo, env, encoding: 'utf8' });
    assert.equal(start.status, 0, start.stderr);
    const plan = spawnSync(p.stage, ['step', 'plan'], { cwd: repo, env, encoding: 'utf8' });
    assert.equal(plan.status, 0, plan.stderr);
    assert.ok(plan.stdout.includes(`- Plan: the agent \`shipline:planner\`, with \`model: "opus"\`. Give the agent \`${p.contracts}/plan.md\`: its output must follow it.`), plan.stdout);
    assert.ok(plan.stdout.includes('- QA, writing the test cases after the plan is approved: the agent `shipline:qa-bug-hunter`, with `model: "opus"`.'), plan.stdout);
    assert.ok(plan.stdout.includes(`the agent \`shipline:researcher\`, with \`model: "sonnet"\`. Read \`${p.contracts}/research.md\` yourself and put its rules in the agent's prompt`), plan.stdout);
  });

  test('a custom step in the machine config.yml, an own agent and a skill: printed as written, the skill only when it exists', () => {
    const p = materializeMachineSetup({ runtime: process.execPath });
    const cfg = readFileSync(p.config, 'utf8');
    const personal = path.join(base, 'personal');
    mkdirSync(path.join(personal, 'skills', 'house-style'), { recursive: true });
    writeFileSync(path.join(personal, 'skills', 'house-style', 'SKILL.md'), '---\nname: house-style\n---\n');
    const steps = 'steps:\n  plan_review: run\n  custom:\n    - id: design-review\n      name: Design review\n      after: plan\n      mode: ask\n      agent: my-design-agent\n  skills:\n    design-review: [house-style, nope]\n';
    writeFileSync(p.config, cfg.slice(0, cfg.indexOf('\nsteps:') + 1) + steps + cfg.slice(cfg.indexOf('  custom: []\n') + '  custom: []\n'.length));
    try {
      const env = { ...process.env, SHIPLINE_SESSION: 'flow-m2', CLAUDE_CONFIG_DIR: personal };
      for (const k of ['CLAUDE_PROJECT_DIR', 'CLAUDE_ENV_FILE']) delete env[k];
      const start = spawnSync(p.stage, ['start', '--title', 'Machine custom flow'], { cwd: repo, env, encoding: 'utf8' });
      assert.equal(start.status, 0, start.stderr);
      assert.match(start.stdout, /\(1 of 7\)/);
      const plan = spawnSync(p.stage, ['step', 'plan'], { cwd: repo, env, encoding: 'utf8' });
      assert.match(plan.stdout, /Plan review is on: /);
      assert.ok(plan.stdout.includes('- Plan review: the agent `shipline:plan-reviewer`, with `model: "opus"`.'), plan.stdout);
      const design = spawnSync(p.stage, ['step', 'design-review'], { cwd: repo, env, encoding: 'utf8' });
      assert.equal(design.status, 0, design.stderr);
      assert.ok(design.stdout.includes('- Design review: the agent `my-design-agent` (your own agent; don\'t pass a `model`; if it isn\'t installed here, do the step yourself).'), design.stdout);
      assert.ok(design.stdout.includes(`Put this in the agent's prompt: before you start, read these skill files and follow them: \`${path.join(personal, 'skills', 'house-style', 'SKILL.md')}\`. Shipline's contract`), design.stdout);
      assert.ok(!design.stdout.includes('nope'), design.stdout);
      assert.ok(design.stdout.includes(`On "Skip it", run \`'${p.stage}' step design-review --skip "Skipped by the developer"\`.`), design.stdout);
    } finally {
      writeFileSync(p.config, cfg);
    }
  });
});

describe('the machine setup: the read rules of a chat (chatSettings)', { skip }, () => {
  let base;
  let repo;
  let personal; // the CLAUDE_CONFIG_DIR of these tests, never the real ~/.claude
  let p;
  let shippedConfig;
  let n = 0;
  const savedEnv = {};

  before(() => {
    base = tmpDir('shipline-chat-settings-');
    personal = path.join(base, 'personal');
    const env = {
      GIT_CONFIG_GLOBAL: path.join(base, 'gitconfig'),
      GIT_CONFIG_NOSYSTEM: '1',
      XDG_CONFIG_HOME: path.join(base, 'xdg'),
      SHIPLINE_HOME: path.join(base, 'Application Support', 'Shipline'),
      CLAUDE_CONFIG_DIR: personal,
      HOME: path.join(base, 'home'),
    };
    for (const [k, v] of Object.entries(env)) {
      savedEnv[k] = process.env[k];
      process.env[k] = v;
    }
    writeFileSync(path.join(base, 'gitconfig'), '');
    for (const d of [process.env.SHIPLINE_HOME, process.env.HOME, personal]) mkdirSync(d, { recursive: true });
    repo = path.join(base, 'a repo');
    mkdirSync(repo);
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'config', 'user.name', 'T');
    git(repo, 'config', 'user.email', 't@example.com');
    writeFileSync(path.join(repo, 'a.txt'), 'a\n');
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', 'init');
    p = materializeMachineSetup({ runtime: process.execPath });
    shippedConfig = readFileSync(p.config, 'utf8');
    for (const name of ['house-style', 'other', 'never-chosen']) skill(path.join(personal, 'skills', name));
  });
  after(() => {
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    removeDir(base);
  });

  function skill(folder) {
    mkdirSync(folder, { recursive: true });
    writeFileSync(path.join(folder, 'SKILL.md'), '---\nname: x\n---\n');
    return folder;
  }
  const folderOf = (name) => path.join(personal, 'skills', name);
  const ruleOf = (folder) => `Read(/${folder}/**)`;
  const read = (file) => JSON.parse(readFileSync(file, 'utf8'));
  // Runs fn with `steps.skills` of the machine config set to { build: names }.
  function withSkills(names, fn) {
    const start = shippedConfig.indexOf('\nsteps:') + 1;
    const end = shippedConfig.indexOf('  custom: []\n') + '  custom: []\n'.length;
    writeFileSync(p.config, `${shippedConfig.slice(0, start)}steps:\n  skills:\n    build: [${names.join(', ')}]\n${shippedConfig.slice(end)}`);
    try {
      return fn();
    } finally {
      writeFileSync(p.config, shippedConfig);
    }
  }
  // The rules chatSettings adds to the machine's own allow list, or null when it writes no file.
  function rulesFor(names, opts) {
    return withSkills(names, () => {
      const id = `chat-${++n}`;
      const file = chatSettings(repo, id, opts);
      if (file === null) {
        assert.equal(existsSync(path.join(p.chatSettings, `${id}.json`)), false);
        return null;
      }
      const own = read(p.settings).permissions?.allow || [];
      const { allow } = read(file).permissions;
      assert.deepEqual(allow.slice(0, own.length), own);
      return allow.slice(own.length);
    });
  }
  const stageRun = (session, ...args) => {
    const env = { ...process.env, SHIPLINE_SESSION: session };
    for (const k of ['CLAUDE_PROJECT_DIR', 'CLAUDE_ENV_FILE']) delete env[k];
    const r = spawnSync(p.stage, args, { cwd: repo, env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r;
  };
  // The manifest file of the task called `slug`, wherever the store keeps this repo.
  const manifestFile = (slug) => {
    const projects = path.join(process.env.SHIPLINE_HOME, 'projects');
    return readdirSync(projects).map((d) => path.join(projects, d, 'tasks', slug, 'manifest.json')).find((f) => existsSync(f));
  };

  test('no skills chosen: null and no file, so the chat starts as before', () => {
    assert.equal(chatSettings(repo, 'chat-none'), null);
    assert.equal(existsSync(p.chatSettings), false);
  });

  test('a plain skill: the machine settings plus one Read rule for its folder, and nothing broader', () => {
    withSkills(['house-style'], () => {
      const file = chatSettings(repo, 'chat-plain');
      assert.equal(file, path.join(p.chatSettings, 'chat-plain.json'));
      assert.equal(statSync(file).mode & 0o777, 0o600);
      const machine = read(p.settings);
      const own = machine.permissions?.allow || [];
      assert.ok(machine.hooks);
      assert.deepEqual(read(file), { ...machine, permissions: { ...machine.permissions, allow: [...own, ruleOf(folderOf('house-style'))] } });
      assert.ok(!readFileSync(file, 'utf8').includes('never-chosen'), "a skill that wasn't chosen has no rule");
    });
  });

  test('a linked skill gets a second rule, for its real folder', () => {
    const real = skill(path.join(base, 'dotfiles', 'linked'));
    symlinkSync(real, folderOf('linked'));
    assert.deepEqual(rulesFor(['linked']), [ruleOf(folderOf('linked')), ruleOf(real)]);
  });

  test("a skill that isn't personal (a repo's, or missing) needs no rule", () => {
    skill(path.join(repo, '.claude', 'skills', 'repo-skill'));
    mkdirSync(folderOf('empty'));
    assert.equal(rulesFor(['repo-skill', 'missing', 'empty']), null);
    assert.deepEqual(rulesFor(['repo-skill', 'other']), [ruleOf(folderOf('other'))]);
  });

  test('with the terminal toggle on the file holds only the rules; a worktree (full) always gets the whole settings', () => {
    applyTerminal(repo, true);
    try {
      assert.equal(readMachineData(repo).terminal, true);
      withSkills(['house-style'], () => {
        const rules = { permissions: { allow: [ruleOf(folderOf('house-style'))] } };
        assert.deepEqual(read(chatSettings(repo, 'chat-toggle')), rules);
        const full = read(chatSettings(repo, 'chat-worktree', { full: true }));
        assert.deepEqual(full.hooks, read(p.settings).hooks);
        assert.ok(full.permissions.allow.includes(rules.permissions.allow[0]));
      });
      assert.equal(rulesFor([]), null);
    } finally {
      applyTerminal(repo, false);
    }
  });

  test('a skill only an unfinished task names is covered, until the task is finished', () => {
    withSkills(['other'], () => stageRun('cs-1', 'start', '--title', 'Rules task'));
    assert.deepEqual(rulesFor([]), [ruleOf(folderOf('other'))], 'no longer in the settings');
    assert.deepEqual(rulesFor(['house-style', 'other']), [ruleOf(folderOf('house-style')), ruleOf(folderOf('other'))], 'each once');
    stageRun('cs-1', 'finish');
    assert.equal(rulesFor([]), null);
  });

  test("an older task's step skills are covered too; a ../ name, a path or a non-string in a manifest gets no rule", () => {
    stageRun('cs-2', 'start', '--title', 'Hand edited');
    const file = manifestFile('hand-edited');
    const m = read(file);
    skill(path.join(personal, 'secret'));
    const evil = ['../secret', '..', '.', '/etc', 'house-style/../never-chosen', '', 5, null, { a: 1 }];
    writeFileSync(file, JSON.stringify({ ...m, skills: { build: evil, plan: 'house-style' } }));
    assert.equal(rulesFor([]), null);
    delete m.skills;
    m.steps[1].skills = ['other', '../secret'];
    writeFileSync(file, JSON.stringify(m));
    assert.deepEqual(rulesFor([]), [ruleOf(folderOf('other'))]);
    stageRun('cs-2', 'finish');
  });

  test('no rule when the folder or its real path holds a character that means something in a rule', () => {
    for (const [i, c] of ['*', '?', '[', ']', '(', ')', '{', '}', '!'].entries()) {
      const real = skill(path.join(base, `odd${c}dir`, `s${i}`));
      symlinkSync(real, folderOf(`odd-${i}`));
      assert.equal(rulesFor([`odd-${i}`]), null, c);
    }
    assert.deepEqual(rulesFor(['odd-0', 'other']), [ruleOf(folderOf('other'))], 'the others keep theirs');
    const odd = path.join(base, 'personal (work)');
    skill(path.join(odd, 'skills', 'house-style'));
    process.env.CLAUDE_CONFIG_DIR = odd;
    try {
      assert.equal(rulesFor(['house-style']), null, 'the skills folder itself');
    } finally {
      process.env.CLAUDE_CONFIG_DIR = personal;
    }
  });

  test('no rule for a skill linked to the home folder, or to a parent of it', () => {
    const home = process.env.HOME;
    for (const [name, target] of [['homey', home], ['parent', base]]) {
      writeFileSync(path.join(target, 'SKILL.md'), 'x');
      symlinkSync(target, folderOf(name));
      assert.equal(rulesFor([name]), null, name);
    }
    const inside = skill(path.join(home, 'my-skill'));
    symlinkSync(inside, folderOf('inside'));
    assert.deepEqual(rulesFor(['inside']), [ruleOf(folderOf('inside')), ruleOf(inside)], 'a folder inside the home folder is fine');
  });

  test('the home folder is recognised when HOME is itself a link', () => {
    const saved = process.env.HOME;
    const real = path.join(base, 'volume', 'home');
    skill(real);
    symlinkSync(real, path.join(base, 'home-link'));
    symlinkSync(real, folderOf('homey-link'));
    process.env.HOME = path.join(base, 'home-link');
    try {
      assert.equal(rulesFor(['homey-link']), null);
    } finally {
      process.env.HOME = saved;
    }
  });

  test('a chat id that is not a plain id writes nothing; a file that cannot be written gives null', () => {
    withSkills(['house-style'], () => {
      for (const id of ['../x', 'a/b', '', '.hidden', undefined, 5]) assert.equal(chatSettings(repo, id), null, String(id));
      clearChatSettings();
      writeFileSync(p.chatSettings, 'a file where the folder goes');
      try {
        assert.equal(chatSettings(repo, 'chat-blocked'), null);
      } finally {
        rmSync(p.chatSettings);
      }
    });
  });

  test("removeChatSettings removes one chat's file; the app's start removes the leftovers", () => {
    withSkills(['house-style'], () => {
      const a = chatSettings(repo, 'chat-a');
      const b = chatSettings(repo, 'chat-b');
      removeChatSettings('chat-a');
      removeChatSettings('chat-a');
      removeChatSettings('../settings');
      assert.equal(existsSync(a), false);
      assert.equal(existsSync(b), true);
      assert.ok(existsSync(p.settings), 'a path as the id removes nothing');
      materializeMachineSetup({ runtime: process.execPath });
      assert.equal(existsSync(b), false);
    });
  });
});
