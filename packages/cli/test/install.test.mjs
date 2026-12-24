// src/install.mjs, the code `init` and the browser install screen share. An install has no choices: it detects the
// commands, writes the default files (wireframe-proposer only with a detected UI) and merges two shared files.
// planInstall reads and writes nothing; applyInstall writes all or nothing, and with a base re-checks the repo first.
// Node 18+.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { applyInstall, baseHashes, installInfo, installState, nextSteps, planInstall } from '../src/install.mjs';
import { loadConfig } from '../templates/shipline/bin/lib.mjs';
import { CLI_ROOT, TEMPLATES, homeFor, removeDir, runInit, storeOf, tmpDir } from './helpers.mjs';

const sha = (data) => createHash('sha256').update(data).digest('hex');
const AGENT = (n) => `.claude/agents/${n}.md`;
// The ten agents, in the order of the Steps tab (plan 4 of 4.2.0).
const ALL_AGENTS = ['planner', 'researcher', 'debugger', 'wireframe-proposer', 'plan-reviewer', 'qa-bug-hunter', 'builder', 'docs-writer', 'reviewer', 'security-reviewer'];
const AGENTS_NO_UI = ALL_AGENTS.filter((a) => a !== 'wireframe-proposer');

const dirs = [];
after(() => dirs.forEach(removeDir));

// A temp folder (no git needed) with optional team files { rel: text }. Its SHIPLINE_HOME is used in-process.
function repo(files = {}) {
  const dir = tmpDir();
  dirs.push(dir);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), text);
  }
  process.env.SHIPLINE_HOME = homeFor(dir);
  return dir;
}

// { relative posix path: sha256 } of every file under dir (skipping .git).
function tree(dir) {
  const out = {};
  if (!existsSync(dir)) return null;
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name === '.git' && d === dir) continue;
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else out[path.relative(dir, full).split(path.sep).join('/')] = lstatSync(full).isFile() ? sha(readFileSync(full)) : 'other';
    }
  };
  walk(dir);
  return out;
}

const read = (dir, rel) => readFileSync(path.join(dir, rel), 'utf8');
const versionOf = (dir) => JSON.parse(read(dir, '.shipline/bin/VERSION'));
const paths = (plan) => plan.writes.map((w) => w.to);
const plan = (dir) => planInstall(dir, installInfo(dir));

describe('installState and installInfo', () => {
  test("clean, installed (config.yml) and partial (the CLAUDE.md block and/or Shipline's hooks)", () => {
    const hooks = JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node .shipline/bin/guard.mjs' }] }] } });
    const block = '# T\n\n<!-- shipline:start -->\nx\n<!-- shipline:end -->\n';
    assert.deepEqual(installState(repo()), { state: 'clean', found: [] });
    assert.deepEqual(installState(repo({ 'CLAUDE.md': '# Team notes\n', '.claude/settings.json': '{"hooks":{}}' })), { state: 'clean', found: [] });
    assert.deepEqual(installState(repo({ '.shipline/config.yml': 'branch_pattern: x\n', 'CLAUDE.md': block })), { state: 'installed', found: [] });
    assert.deepEqual(installState(repo({ 'CLAUDE.md': block })), { state: 'partial', found: ['claude-md-block'] });
    assert.deepEqual(installState(repo({ '.claude/settings.json': hooks })), { state: 'partial', found: ['hooks'] });
    assert.deepEqual(installState(repo({ 'CLAUDE.md': block, '.claude/settings.json': hooks })), { state: 'partial', found: ['claude-md-block', 'hooks'] });
  });

  test('installInfo: what ships, what the repo has, the detected UI and the agents an install writes', () => {
    const dir = repo({ [AGENT('mine')]: 'x\n', '.claude/skills/deploy/SKILL.md': 'x\n', 'web/index.html': 'x' });
    const info = installInfo(dir);
    assert.deepEqual(info.agents, ALL_AGENTS);
    assert.deepEqual(info.repoAgents, ['mine']);
    assert.deepEqual(info.repoSkills, ['deploy']);
    assert.equal(info.uiDetected, true);
    assert.deepEqual(info.installAgents, ALL_AGENTS, 'a UI: wireframe-proposer too');
    assert.equal(info.state, 'clean');
    const noUi = installInfo(repo());
    assert.equal(noUi.uiDetected, false);
    assert.deepEqual(noUi.installAgents, AGENTS_NO_UI);
    assert.ok(noUi.agents.includes('researcher') && noUi.installAgents.includes('researcher'), 'the researcher is shipped again, web tools only (plan 4)');
  });
});

describe('planInstall', () => {
  test('the default files: no workflows, no rules folder, no CI file, no designer skill; rules.md and the standard-path skills', () => {
    const p = plan(repo());
    const to = paths(p);
    assert.deepEqual(to.filter((t) => t.startsWith('.claude/agents/')).sort(), AGENTS_NO_UI.map(AGENT).sort());
    for (const t of ['.shipline/config.yml', '.shipline/bin/guard.mjs', '.shipline/bin/stage.mjs', '.shipline/bin/lib.mjs', '.claude/skills/shipline-workflow/SKILL.md', '.claude/skills/shipline-workflow/rules.md', '.claude/skills/shipline-setup/SKILL.md']) {
      assert.ok(to.includes(t), t);
    }
    assert.ok(!to.some((t) => /workflows\/|\/rules\/|shipped|ci-check|workflow-check|designer|\.github/.test(t)), to.join(', '));
    assert.deepEqual(p.excluded, [AGENT('wireframe-proposer')]);
    assert.deepEqual(p.collisions, []);
    assert.equal(p.mergeError, null);
    assert.ok(p.claudeMd.after.includes('<!-- shipline:start -->'));
  });

  test('a detected UI adds wireframe-proposer and excludes nothing', () => {
    const p = plan(repo({ 'web/index.html': 'x' }));
    assert.ok(paths(p).includes(AGENT('wireframe-proposer')));
    assert.deepEqual(p.excluded, []);
  });

  test('the detected commands are written into config.yml, the rest of the template byte for byte', () => {
    const dir = repo({ 'package.json': JSON.stringify({ scripts: { test: 'node --test', lint: 'eslint .' } }) });
    const cfg = plan(dir).writes.find((w) => w.to === '.shipline/config.yml').data.toString('utf8');
    assert.match(cfg, /^ {2}test: npm test$/m);
    assert.match(cfg, /^ {2}lint: npm run lint$/m);
    assert.match(cfg, /^ {2}build: ""$/m);
    const plain = plan(repo()).writes.find((w) => w.to === '.shipline/config.yml').data.toString('utf8');
    assert.equal(plain, readFileSync(path.join(TEMPLATES, 'config.yml'), 'utf8'), 'nothing detected: the template as shipped');
    assert.doesNotMatch(plain, /^(tracker|confirmations|fail_first|ci|setup):/m);
  });

  test("a Shipline agent whose name the repo already uses stays the team's: not written, recorded as excluded", () => {
    const p = plan(repo({ [AGENT('builder')]: '# our builder\n' }));
    assert.ok(!paths(p).includes(AGENT('builder')));
    assert.ok(p.excluded.includes(AGENT('builder')));
  });

  test('collisions and merge errors are reported', () => {
    const p = plan(repo({ '.shipline/bin/VERSION': 'x\n', '.claude/settings.json': '{ not json' }));
    assert.ok(p.collisions.includes('.shipline/bin/VERSION'));
    assert.match(p.mergeError, /not valid JSON/);
    assert.equal(p.settings.after, null);
  });
});

describe('applyInstall', () => {
  test('writes the plan, the store and VERSION (with excluded); returns the written paths', () => {
    const dir = repo();
    const p = plan(dir);
    const r = applyInstall(dir, p);
    assert.deepEqual(r.written.sort(), paths(p).sort());
    assert.ok(existsSync(storeOf(dir)));
    const v = versionOf(dir);
    assert.deepEqual(v.excluded, [AGENT('wireframe-proposer')]);
    assert.equal(v.files[AGENT('planner')], sha(readFileSync(path.join(CLI_ROOT, 'templates', 'claude', 'agents', 'planner.md'))));
    assert.equal(v.files['.claude/skills/shipline-workflow/rules.md'], sha(readFileSync(path.join(CLI_ROOT, 'templates', 'claude', 'skills', 'shipline-workflow', 'rules.md'))));
    assert.ok(!('.shipline/config.yml' in v.files), 'config.yml is the team\'s');
    assert.equal(installState(dir).state, 'installed');
    assert.equal(loadConfig(dir).branch_pattern, '{type}/{key}-{slug}');
  });

  describe('the re-check against a base (nothing is written on a mismatch)', () => {
    function reviewed(files) {
      const dir = repo(files);
      return { dir, plan: plan(dir), base: baseHashes(dir) };
    }
    const rejects = (dir, p, base, code) => {
      const before = tree(dir);
      assert.throws(() => applyInstall(dir, p, { base }), (e) => e.code === code, code);
      assert.deepEqual(tree(dir), before, `${code}: nothing written`);
      assert.ok(!existsSync(storeOf(dir)), `${code}: no store`);
    };

    test('base hashes: sha256 of the merge targets, or null', () => {
      const dir = repo({ 'CLAUDE.md': '# Team\n' });
      assert.deepEqual(baseHashes(dir), { settings: null, claudeMd: sha('# Team\n') });
    });

    test('changed: a merge target was created, edited or deleted since the review', () => {
      let x = reviewed({ 'CLAUDE.md': '# Team\n' });
      writeFileSync(path.join(x.dir, 'CLAUDE.md'), '# Team, edited\n');
      rejects(x.dir, x.plan, x.base, 'changed');
      x = reviewed({});
      mkdirSync(path.join(x.dir, '.claude'));
      writeFileSync(path.join(x.dir, '.claude', 'settings.json'), '{}\n');
      assert.throws(() => applyInstall(x.dir, x.plan, { base: x.base }), (e) => e.code === 'changed' && e.details.paths[0] === '.claude/settings.json');
    });

    test('collision: a path to create now exists', () => {
      const x = reviewed({});
      mkdirSync(path.join(x.dir, '.claude', 'skills', 'shipline-workflow'), { recursive: true });
      writeFileSync(path.join(x.dir, '.claude', 'skills', 'shipline-workflow', 'rules.md'), 'mine\n');
      assert.throws(() => applyInstall(x.dir, x.plan, { base: x.base }), (e) => e.code === 'collision' && e.details.paths.includes('.claude/skills/shipline-workflow/rules.md'));
      rejects(x.dir, x.plan, x.base, 'collision');
    });

    test('installed: something installed in the meantime', () => {
      const x = reviewed({});
      mkdirSync(path.join(x.dir, '.shipline'));
      writeFileSync(path.join(x.dir, '.shipline', 'config.yml'), 'branch_pattern: x\n');
      rejects(x.dir, x.plan, x.base, 'installed');
    });

    test('an unchanged repo installs', () => {
      const x = reviewed({ 'CLAUDE.md': '# Team\n' });
      applyInstall(x.dir, x.plan, { base: x.base });
      assert.equal(installState(x.dir).state, 'installed');
    });
  });

  test('a store that is not writable: code "store", and nothing is written', () => {
    const dir = repo();
    const p = plan(dir);
    const block = path.join(homeFor(dir), 'a-file');
    writeFileSync(block, 'x');
    const before = tree(dir);
    const saved = process.env.SHIPLINE_HOME;
    process.env.SHIPLINE_HOME = path.join(block, 'home');
    try {
      assert.throws(() => applyInstall(dir, p), (e) => e.code === 'store' && /Shipline can't write its task store/.test(e.message));
    } finally {
      process.env.SHIPLINE_HOME = saved;
    }
    assert.deepEqual(tree(dir), before);
  });

  test('a failing write rolls everything back: created files removed and merged files restored', () => {
    const team = { 'CLAUDE.md': '# Team\n', '.claude/settings.json': '{"env":{"A":"1"}}\n' };
    const dir = repo(team);
    const p = plan(dir);
    // VERSION is written last, with wx: a file there now makes the very last write fail.
    mkdirSync(path.join(dir, '.shipline', 'bin'), { recursive: true });
    writeFileSync(path.join(dir, '.shipline', 'bin', 'VERSION'), 'x\n');
    const before = tree(dir);
    assert.throws(() => applyInstall(dir, p), (e) => e.code === 'write-failed');
    assert.deepEqual(tree(dir), before);
    for (const [rel, text] of Object.entries(team)) assert.equal(read(dir, rel), text, rel);
  });

  test('a write failing part-way (a folder that is a file) also leaves nothing behind', () => {
    const dir = repo();
    const p = plan(dir);
    mkdirSync(path.join(dir, '.claude'));
    writeFileSync(path.join(dir, '.claude', 'skills'), 'not a folder\n');
    const before = tree(dir);
    assert.throws(() => applyInstall(dir, p), (e) => e.code === 'write-failed' || e.code === 'collision');
    assert.deepEqual(tree(dir), before);
    assert.ok(!existsSync(path.join(dir, 'CLAUDE.md')) && !existsSync(path.join(dir, '.claude', 'settings.json')));
  });
});

describe('init and applyInstall give byte-identical files', () => {
  test('the real `init` and planInstall + applyInstall on the same folder', () => {
    const files = { 'package.json': JSON.stringify({ scripts: { test: 'node --test' } }), 'CLAUDE.md': '# Team\n' };
    const a = repo(files);
    const b = repo(files);
    const p = plan(b);
    applyInstall(b, p);
    const r = runInit(a);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(tree(a), tree(b));
  });
});

describe('nextSteps', () => {
  test('one next step: commit the setup, open Claude Code, ask for a change; no CI step and no numbered list', () => {
    const steps = nextSteps();
    assert.equal(steps[0], 'Next step');
    const text = steps.join('\n');
    assert.match(text, /git add \.shipline \.claude CLAUDE\.md && git commit -m "Add Shipline"/);
    assert.match(text, /ask for a change/);
    assert.match(text, /\/shipline-setup/);
    assert.doesNotMatch(text, /CI|CODEOWNERS|\n {2}1\. /);
  });
});
