// `init --dry-run` without a terminal, init's warnings (no git, a detected tool not on PATH), its file count and the
// message in an already-set-up repo. Runs init through the dev entry (scripts/dev-cli.mjs; children have no terminal).
// The command-line handling of the old `shipline` command is gone with it. Node 18+.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { BIN, CLI_ROOT, git, makeRepo, removeDir, run, storeOf, tmpDir } from './helpers.mjs';
import { toolOnPath } from '../src/detect-commands.mjs';

const VERSION = JSON.parse(readFileSync(path.join(CLI_ROOT, 'package.json'), 'utf8')).version;
const dirs = [];
after(() => dirs.forEach(removeDir));
const fresh = (prefix) => {
  const d = tmpDir(prefix);
  dirs.push(d);
  return d;
};
const cli = (args, cwd = CLI_ROOT, env) => run(process.execPath, [BIN, ...args], { cwd, env });

// Every file under dir (relative, sorted), skipping .git.
function files(dir) {
  const out = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name === '.git' && d === dir) continue;
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else out.push(path.relative(dir, full).split(path.sep).join('/'));
    }
  };
  walk(dir);
  return out.sort();
}

describe('init asks no questions', () => {
  test('--dry-run previews the files and the detected commands, exits 0 and writes nothing (repo or store)', () => {
    const dir = fresh('shipline-cli-dry-');
    writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }));
    const r = cli(['init', '--dir', dir, '--dry-run'], dir);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /\+ \.shipline\/bin\/VERSION/);
    assert.match(r.stdout, /\+ \.claude\/skills\/shipline-workflow\/rules\.md/);
    assert.match(r.stdout, /= \.claude\/agents\/wireframe-proposer\.md \(not installed; recorded as excluded\)/, 'no UI detected');
    assert.match(r.stdout, /test: npm test \(from package\.json\)/);
    assert.doesNotMatch(r.stdout, /workflows\/|\.shipline\/rules|shipline-workflow-designer|\.github/);
    assert.match(r.stdout, /\+ \.claude\/agents\/researcher\.md/, 'the researcher is a shipped agent again (4.2.0)');
    assert.deepEqual(files(dir), ['package.json']);
    assert.ok(!existsSync(storeOf(dir)), 'the store was not created');
    // --yes changes nothing.
    const y = cli(['init', '--dir', dir, '--dry-run', '--yes'], dir);
    assert.equal(y.stdout, r.stdout);
  });

  test('a non-TTY run with no flags installs, and writes no workflows, rules folder, CI file or designer skill', () => {
    const dir = fresh('shipline-cli-noq-');
    const r = cli(['init', '--dir', dir], dir);
    assert.equal(r.code, 0, r.stderr);
    const written = files(dir);
    assert.ok(written.includes('.shipline/config.yml') && written.includes('.shipline/bin/stage.mjs'));
    assert.ok(written.includes('.claude/skills/shipline-workflow/rules.md'));
    assert.ok(!written.some((f) => /^\.shipline\/(workflows|rules)\//.test(f)), 'no workflows or rules folder');
    assert.ok(!written.includes('.shipline/bin/ci-check.mjs') && !written.includes('.shipline/bin/workflow-check.mjs'));
    assert.ok(!written.some((f) => f.startsWith('.github/')), 'no CI file');
    assert.ok(!written.some((f) => f.includes('shipline-workflow-designer')), 'no designer skill');
    for (const a of ['researcher', 'debugger', 'plan-reviewer', 'security-reviewer', 'docs-writer']) assert.ok(written.includes(`.claude/agents/${a}.md`), a);
    assert.match(r.stdout, /Next step/);
  });
});

describe('init: the file count and the warnings', () => {
  // 1.0 plan, item 7: the count includes VERSION.
  test('"created N files" counts every file written under .shipline/ and .claude/ except settings.json, VERSION included', () => {
    for (const withSettings of [false, true]) {
      const dir = fresh('shipline-cli-count-');
      if (withSettings) {
        mkdirSync(path.join(dir, '.claude'));
        writeFileSync(path.join(dir, '.claude', 'settings.json'), '{}\n');
      }
      const r = cli(['init', '--dir', dir, '--yes'], dir);
      assert.equal(r.code, 0, r.stderr);
      const written = files(dir).filter((f) => /^\.(shipline|claude)\//.test(f) && f !== '.claude/settings.json');
      assert.ok(written.includes('.shipline/bin/VERSION'));
      const m = /created (\d+) files under \.shipline\/ and \.claude\//.exec(r.stdout);
      assert.ok(m, r.stdout);
      assert.equal(Number(m[1]), written.length, written.join(', '));
    }
  });

  test('outside a git repo: installs, then warns after the summary (exit 0)', () => {
    const dir = fresh('shipline-cli-nogit-');
    const r = cli(['init', '--dir', dir, '--yes'], dir);
    assert.equal(r.code, 0, r.stderr);
    assert.ok(files(dir).includes('.shipline/config.yml'), 'not refused');
    const at = r.stdout.indexOf('\nWarnings\n');
    assert.ok(at > r.stdout.indexOf('Next step\n  Commit the setup'), 'after the summary');
    assert.ok(
      r.stdout.includes("\nWarnings\n  ! Not a git repository: scope checks and pushes need git. Run `git init` first.\n"),
      r.stdout,
    );
  });

  test('inside a git repo with nothing detected: no Warnings section', () => {
    const dir = fresh('shipline-cli-git-');
    git(dir, 'init', '-q');
    const r = cli(['init', '--dir', dir, '--yes'], dir);
    assert.equal(r.code, 0, r.stderr);
    assert.ok(!r.stdout.includes('Warnings'), r.stdout);
  });

  // A PATH with only git and sh (POSIX): pytest and ruff, detected from requirements.txt, are not on it.
  test('a detected command whose tool is not on PATH is a warning; the command stays in config.yml', { skip: process.platform === 'win32' && 'builds a PATH from symlinks to git and sh (POSIX); toolOnPath itself is checked on Windows below' }, () => {
    const dir = fresh('shipline-cli-tool-');
    git(dir, 'init', '-q');
    writeFileSync(path.join(dir, 'requirements.txt'), 'pytest==8\nruff\n');
    const bin = fresh('shipline-cli-bin-');
    for (const tool of ['git', 'sh']) {
      const where = spawnSync('sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).stdout.trim();
      assert.ok(where, tool);
      symlinkSync(where, path.join(bin, tool));
    }
    const r = cli(['init', '--dir', dir, '--yes'], dir, { PATH: bin });
    assert.equal(r.code, 0, r.stderr);
    assert.ok(!r.stdout.includes('Not a git repository'), r.stdout);
    assert.ok(r.stdout.includes('\nWarnings\n  ! Detected `pytest` for test, but `pytest` isn\'t installed here.\n  ! Detected `ruff` for lint, but `ruff` isn\'t installed here.\n'), r.stdout);
    const cfg = readFileSync(path.join(dir, '.shipline', 'config.yml'), 'utf8');
    assert.match(cfg, /^ {2}test: pytest$/m);
    assert.match(cfg, /^ {2}lint: ruff check \.$/m);
  });

  test('toolOnPath: a program on PATH is found; a missing one, a path or anything not a bare name is not', () => {
    const saved = process.env.PATH;
    process.env.PATH = [path.dirname(process.execPath), saved].join(path.delimiter);
    try {
      assert.equal(toolOnPath('node'), true);
      assert.equal(toolOnPath('shipline-no-such-tool-xyz'), false);
      for (const bad of ['', './node', '../x', 'a b', 'x;rm', '$(id)', null, undefined, 3]) assert.equal(toolOnPath(bad), false, String(bad));
    } finally {
      process.env.PATH = saved;
    }
  });
});

describe('init in an initialized repo', () => {
  test('exits 0 with the already-set-up message and where to update it', () => {
    const repo = makeRepo({ commitInit: true });
    try {
      const r = cli(['init', '--dir', repo, '--yes'], repo);
      assert.equal(r.code, 0);
      assert.match(r.stdout, new RegExp(`^Shipline is already set up in ${repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\(version ${VERSION.replace(/\./g, '\\.')}\\)\\. Nothing was written\\.\\nTo update it, use the Shipline desktop app \\(All projects, the repo's ⋯ menu, Update workflow…\\)\\.\\n`));
    } finally {
      removeDir(repo);
    }
  });
});
