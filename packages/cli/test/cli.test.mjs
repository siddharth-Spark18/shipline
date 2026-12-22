// Shipline 1.0 (docs/plans/shipline-1.0.md), items 4-7: the strict command line (help, version, -y, --dir, exit 2 on
// unknown options, positional arguments or commands), `init --dry-run` without a terminal, init's warnings (no git, a
// detected tool not on PATH) and its file count. Runs the real bin (children have no terminal). Node 18+.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { BIN, CLI_ROOT, git, makeRepo, removeDir, run, storeOf, tmpDir } from './helpers.mjs';
import { toolOnPath } from '../src/detect-commands.mjs';
import { createUsageIndex, listRepos, loadAll } from '../src/ui/usage/index.mjs';
import { explore, prepare } from '../src/ui/usage/report.mjs';
import { SESSIONS, installExplorer, useUsageEnv } from './ui/usage-helpers.mjs';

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

describe('help and version', () => {
  test('--help, -h, `help` and no arguments print the usage and exit 0', () => {
    for (const args of [['--help'], ['-h'], ['help'], []]) {
      const r = cli(args);
      assert.equal(r.code, 0, args.join(' '));
      assert.match(r.stdout, /^shipline - repo-installed Claude Code workflow\n/, args.join(' '));
      assert.match(r.stdout, /-v, --version {3}Print the version/);
      assert.equal(r.stderr, '');
    }
  });

  test('each command\'s --help / -h prints that command\'s usage, exit 0, and runs nothing', () => {
    const dir = fresh('shipline-cli-help-');
    for (const c of ['init', 'upgrade', 'uninstall', 'ui']) {
      for (const h of ['--help', '-h']) {
        const r = cli([c, h], dir);
        assert.equal(r.code, 0, `${c} ${h}`);
        const dirArg = c === 'upgrade' ? '[--dir <path> | --all]' : '[--dir <path>]';
        assert.ok(r.stdout.startsWith(`Usage: npx @forgeyard/shipline ${c} ${dirArg}`), r.stdout);
        assert.match(r.stdout, /--dir <path> {3}Target folder/);
      }
    }
    // init's help: no questions, no --terminal.
    const init = cli(['init', '--help'], dir);
    assert.ok(init.stdout.startsWith('Usage: npx @forgeyard/shipline init [--dir <path>] [--dry-run]\n'), init.stdout);
    assert.match(init.stdout, /It asks nothing/);
    assert.match(init.stdout, /^ {2}-y, --yes {6}Accepted and does nothing/m);
    assert.doesNotMatch(init.stdout, /--terminal/);
    // init --help used to run init: nothing was written.
    assert.deepEqual(readdirSync(dir), []);
  });

  test('--version and -v print the version, alone or after a command', () => {
    for (const args of [['--version'], ['-v'], ['init', '--version'], ['upgrade', '-v'], ['uninstall', '--version']]) {
      const r = cli(args);
      assert.equal(r.code, 0, args.join(' '));
      assert.equal(r.stdout, `${VERSION}\n`, args.join(' '));
    }
    assert.equal(VERSION, '4.1.0');
  });
});

describe('usage errors exit 2 and write nothing', () => {
  test('an unknown option, globally and per command', () => {
    const dir = fresh('shipline-cli-bad-');
    for (const [args, msg] of [
      [['--bogus'], 'shipline: unknown option --bogus (see shipline --help)\n'],
      [['init', '--bogus'], 'shipline: unknown option --bogus (see shipline init --help)\n'],
      [['init', '--yes', '--force'], 'shipline: unknown option --force (see shipline init --help)\n'],
      [['upgrade', '--terminal'], 'shipline: unknown option --terminal (see shipline upgrade --help)\n'],
      [['upgrade', '--purge'], 'shipline: unknown option --purge (see shipline upgrade --help)\n'],
      [['uninstall', '-f'], 'shipline: unknown option -f (see shipline uninstall --help)\n'],
    ]) {
      const r = cli(args, dir);
      assert.equal(r.code, 2, args.join(' '));
      assert.equal(r.stderr, msg, args.join(' '));
      assert.equal(r.stdout, '');
    }
    assert.deepEqual(readdirSync(dir), []);
  });

  test('a bare folder argument is an error: use --dir', () => {
    const dir = fresh('shipline-cli-pos-');
    for (const c of ['init', 'upgrade', 'uninstall']) {
      const r = cli([c, 'some/dir', '--yes'], dir);
      assert.equal(r.code, 2, c);
      assert.equal(r.stderr, 'shipline: unexpected argument some/dir (use --dir)\n', c);
    }
    // `upgrade -y` once targeted a folder named "-y"; now it is --yes, and a positional after it is still an error.
    const y = cli(['init', '-y', '.'], dir);
    assert.equal(y.code, 2);
    assert.equal(y.stderr, 'shipline: unexpected argument . (use --dir)\n');
    assert.deepEqual(readdirSync(dir), []);
  });

  test('--dir without a path', () => {
    for (const args of [['init', '--dir'], ['init', '--dir='], ['upgrade', '--yes', '--dir']]) {
      const r = cli(args);
      assert.equal(r.code, 2, args.join(' '));
      assert.match(r.stderr, /^shipline: --dir needs a path \(see shipline (init|upgrade) --help\)\n$/, args.join(' '));
    }
  });

  test('an unknown command prints the help on stdout and exits 2', () => {
    const r = cli(['instal']);
    assert.equal(r.code, 2);
    assert.equal(r.stderr, 'shipline: unknown command instal\n\n');
    assert.match(r.stdout, /^shipline - repo-installed Claude Code workflow\n/);
  });
});

describe('--dir and -y', () => {
  test('init --dir <path> -y installs there, from any cwd; --dir=<path> works too', () => {
    const cwd = fresh('shipline-cli-cwd-');
    const a = fresh('shipline-cli-a-');
    const b = fresh('shipline-cli-b-');
    const r = cli(['init', '--dir', a, '-y'], cwd);
    assert.equal(r.code, 0, r.stderr);
    assert.ok(files(a).includes('.shipline/config.yml'));
    const r2 = cli(['init', `--dir=${b}`, '--yes'], cwd);
    assert.equal(r2.code, 0, r2.stderr);
    assert.ok(files(b).includes('.shipline/bin/VERSION'));
    assert.deepEqual(readdirSync(cwd), [], 'nothing in the cwd');
  });

  test('upgrade -y and uninstall -y take -y as --yes', () => {
    const dir = makeRepo({ commitInit: true });
    dirs.push(dir);
    const u = cli(['upgrade', '-y', '--dir', dir], dir);
    assert.equal(u.code, 0, u.stderr);
    assert.equal(u.stdout, 'Already up to date.\n');
    const x = cli(['uninstall', '-y', '--dir', dir], dir);
    assert.equal(x.code, 0, x.stderr);
    assert.ok(!files(dir).some((f) => f.startsWith('.shipline/')));
  });

  test('the cwd is the default target', () => {
    const dir = fresh('shipline-cli-default-');
    const r = cli(['init', '--yes'], dir);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, new RegExp(`^Shipline initialized in ${dir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\n`, 'm'));
  });
});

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
    assert.doesNotMatch(r.stdout, /workflows\/|\.shipline\/rules|researcher|shipline-workflow-designer|\.github/);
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
    assert.ok(!written.includes('.claude/agents/researcher.md'));
    assert.match(r.stdout, /Next step/);
  });

  test('--terminal is gone', () => {
    const dir = fresh('shipline-cli-terminal-');
    const r = cli(['init', '--dir', dir, '--terminal'], dir);
    assert.equal(r.code, 2);
    assert.match(r.stderr, /unknown option --terminal/);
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

describe('help for every command (Plan E, E7)', () => {
  const COMMANDS = ['init', 'upgrade', 'uninstall', 'ui', 'prune', 'relink', 'usage'];

  test('`help`, `--help` and `-h` print the overview and then every command\'s help under a heading', () => {
    for (const args of [['help'], ['--help'], ['-h'], []]) {
      const r = cli(args);
      assert.equal(r.code, 0, args.join(' '));
      assert.match(r.stdout, /^shipline - repo-installed Claude Code workflow\n/);
      for (const c of COMMANDS) {
        assert.ok(r.stdout.includes(`----- npx @forgeyard/shipline ${c} -----\n${cli([c, '--help']).stdout.trimEnd()}`), `${args.join(' ')}: ${c}`);
      }
    }
  });

  test('`help <command>` prints that command\'s help only, the same text as `<command> --help`', () => {
    for (const c of COMMANDS) {
      const r = cli(['help', c]);
      assert.equal(r.code, 0, c);
      assert.equal(r.stdout, cli([c, '--help']).stdout);
      assert.ok(r.stdout.startsWith(`Usage: npx @forgeyard/shipline ${c}`), r.stdout);
      assert.ok(!r.stdout.includes('shipline - repo-installed'));
    }
  });

  test('`help <unknown>` is an error with the overview, exit 2', () => {
    const r = cli(['help', 'frobnicate']);
    assert.equal(r.code, 2);
    assert.equal(r.stderr, 'shipline: unknown command frobnicate\n\n');
    assert.match(r.stdout, /^shipline - repo-installed Claude Code workflow\n/);
  });

  test('the overview lists prune, relink and help', () => {
    const r = cli(['--help']);
    assert.match(r.stdout, /^ {2}prune {7}Remove the task data of repos that no longer exist$/m);
    assert.match(r.stdout, /^ {2}relink {6}Give a moved repo back the task data of its old path$/m);
  });

  test('prune takes no --dir; relink needs a value for --from', () => {
    assert.equal(cli(['prune', '--dir', '/x']).code, 2);
    const r = cli(['relink', '--from']);
    assert.equal(r.code, 2);
    assert.match(r.stderr, /--from needs a value/);
  });

  test('init in an initialized repo exits 0 with the already-set-up message and the @latest upgrade command', () => {
    const repo = makeRepo({ commitInit: true });
    try {
      const r = cli(['init', '--dir', repo, '--yes'], repo);
      assert.equal(r.code, 0);
      assert.match(r.stdout, new RegExp(`^Shipline is already set up in ${repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\(version 4\\.1\\.0\\)\\. Nothing was written\\.\\nTo update it, run: npx @forgeyard/shipline@latest upgrade\\n`));
    } finally {
      removeDir(repo);
    }
  });
});

describe('shipline usage', () => {
  let env;
  const withEnv = (fn) => async () => {
    env = useUsageEnv();
    try {
      await fn();
    } finally {
      env.cleanup();
    }
  };
  const json = (args) => {
    const r = cli(['usage', '--json', ...args], env.dir);
    assert.equal(r.code, 0, r.stderr);
    return JSON.parse(r.stdout);
  };

  test('is in the overview, has its own help, and takes no --dir', () => {
    assert.match(cli(['--help']).stdout, /^ {2}usage {7}Token use and API-equivalent cost/m);
    const h = cli(['usage', '--help']);
    assert.equal(h.code, 0);
    assert.match(h.stdout, /^Usage: npx @forgeyard\/shipline usage \[--range today\|7d\|30d\|all\] \[--repo <path>\] \[--group project\|task\|step\|agent\|tool\] \[--json\]/);
    assert.match(h.stdout, /never\s+runs a review/);
    assert.doesNotMatch(h.stdout, /finding/i);
    const r = cli(['usage', '--dir', '/x']);
    assert.equal(r.code, 2);
    assert.match(r.stderr, /unknown option --dir/);
  });

  test('--json prints the explorer\'s report for the grouping: rows, totals, trend, and no findings', withEnv(() => {
    installExplorer(env);
    const j = json(['--range', '30d']);
    assert.equal(j.range, '30d');
    assert.equal(j.group, 'task', 'task is the default grouping');
    assert.deepEqual(Object.keys(j).sort(), ['filters', 'group', 'previous', 'pricesAsOf', 'range', 'rows', 'totals', 'trend']);
    assert.equal(j.totals.requests, 12);
    assert.deepEqual(j.rows.map((r) => r.label).sort(), ['Export one', 'Export two', 'No task']);
    assert.equal(j.trend.length, 30);
    assert.ok(!('findings' in j) && !('mode' in j));
  }));

  test('--group picks the grouping, --range all has no start, and the rows are the ones the explorer shows', withEnv(async () => {
    installExplorer(env);
    const tool = json(['--group', 'tool', '--range', 'all']);
    assert.equal(tool.group, 'tool');
    assert.equal(tool.range, 'all');
    assert.deepEqual(tool.rows.map((r) => [r.label, r.toolCalls]).sort(), [['Agent', 2], ['Bash', 1], ['Grep', 1], ['Read', 6]]);
    assert.equal(json(['--group', 'agent']).rows.find((r) => r.label === 'plan-reviewer').runs, 1);
    for (const group of ['project', 'step']) assert.equal(json(['--group', group]).group, group);
    // The same function the route calls, over the same index.
    await createUsageIndex().refresh();
    const direct = explore(prepare({ repos: listRepos(), sessions: loadAll() }), { range: 'all', group: 'tool' });
    assert.deepEqual(tool.rows.map((r) => [r.key, r.totals.input, r.toolCalls, r.estResultTokens]), direct.rows.map((r) => [r.key, r.totals.input, r.toolCalls, r.estResultTokens]));
  }));

  test('prints the totals and one line per row; the default is the last 7 days by task, with no findings', withEnv(() => {
    installExplorer(env);
    const r = cli(['usage'], env.dir);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /^Usage for the last 7 days, by task \(cost is API-equivalent, prices as of \d{4}-\d{2}-\d{2}\)\n/);
    assert.match(r.stdout, /^Total: [\d.]+[kM]? tokens \(input .*output .*cache read .*cache write .*\) · \$[\d.]+ API-eq · 12 requests$/m);
    assert.match(r.stdout, /^By task$/m);
    assert.match(r.stdout, /^ {2}Export one \(.*\): [\d.]+[kM]? tokens \(input .*\), \$[\d.]+, 5 tool calls, 6 requests$/m);
    assert.match(r.stdout, /^ {2}No task \(.*\): .*, 4 requests$/m);
    assert.doesNotMatch(r.stdout, /finding|flag/i);
    const agents = cli(['usage', '--group', 'agent'], env.dir).stdout;
    assert.match(agents, /^ {2}plan-reviewer \(Review the plan\): .*, 1 run$/m);
    const tools = cli(['usage', '--group', 'tool', '--range', 'all'], env.dir).stdout;
    assert.match(tools, /^Usage for all time, by tool/);
    assert.match(tools, /^ {2}Bash: .*, 1 tool call, 1 request, 1 error, ~1 est\. result tokens$/m);
  }));

  test('no usage says so; a bad --range or --group is exit 2; --repo outside every registered project is exit 1', withEnv(() => {
    assert.equal(cli(['usage'], env.dir).stdout.trim(), 'No Claude usage in this range.');
    const bad = cli(['usage', '--range', 'year'], env.dir);
    assert.equal(bad.code, 2);
    assert.match(bad.stderr, /--range must be one of today, 7d, 30d, all/);
    const group = cli(['usage', '--group', 'target'], env.dir);
    assert.equal(group.code, 2);
    assert.match(group.stderr, /--group must be one of task, project, step, agent, tool/);
    const out = cli(['usage', '--repo', tmpDir('shipline-elsewhere-')], env.dir);
    assert.equal(out.code, 1);
    assert.match(out.stderr, /is not in a project registered with Shipline/);
  }));

  test('--repo limits the report to one registered project', withEnv(() => {
    env.install('clean', SESSIONS.clean, { shiftToNow: true });
    const j = json(['--repo', env.dir, '--group', 'project']);
    assert.equal(j.rows.length, 1);
    assert.deepEqual(j.filters, { repo: env.repoId });
  }));
});

