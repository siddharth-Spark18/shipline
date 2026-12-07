// The scope check of `stage.mjs check`. `start` records task.base_commit; `check` stores manifest.checks.scope (changed,
// sensitive, outside_plan) and prints a Scope line; nothing is asked. Runs the vendored scripts of real temp repos;
// commands are `"<node>" "<script>"` with absolute paths (sh and cmd.exe alike). Node 18+.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { git, hook, makeRepo, removeDir, runInit, stage, storeOf, tmpDir } from './helpers.mjs';
import { scopeOf, scopeText, sensitiveKind } from '../templates/shipline/bin/lib.mjs';

const PLAN = '# Plan\n\n## Scope\n\nThe CSV export, nothing else at all.\n\n## Files to touch\n\n- `src/a.js` (modify): add the export\n- src/lib/ (create): helpers\n- docs/*.md: notes\n';
const PLAN_NO_FILES = '# Plan\n\n## Scope\n\nThe CSV export, nothing else.\n';
const VERIFICATION = '# Verification\n\nAll checked by hand.\n';

let dir;
let scripts;
let configText;
let n = 0;
const NODE = `"${process.execPath}"`;
const script = (name) => `${NODE} "${path.join(scripts, name)}"`;
const taskDir = (slug) => path.join(storeOf(dir), 'tasks', slug);
const manifestOf = (slug) => JSON.parse(readFileSync(path.join(taskDir(slug), 'manifest.json'), 'utf8'));
const sessionState = (session) => JSON.parse(readFileSync(path.join(storeOf(dir), 'state', `${session}.json`), 'utf8'));
// Test and lint files these tests edit exist in the baseline commit with this text, so writing them is a modification
// (a newly added test file is not "sensitive": see the D10 tests below).
const BASELINE = ['test/a.test.js', 'test/b.test.js', 'src/b.spec.ts', 'pkg/x_test.go', 'app/test_views.py', 'app/views_test.py', 'web/__tests__/a.js', 'tests/e2e/b.py', 'eslint.config.mjs', 'pyproject/ruff.toml', '.prettierrc', 'config/app.yml', '.eslintrc.json', '.github/workflows/ci.yml'];
const write = (rel, text = 'changed\n') => {
  mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  writeFileSync(path.join(dir, rel), text);
};
const check = (session) => stage(dir, ['check'], session);

// Sets config.yml's commands and (optionally) scope_check; everything else as installed.
function setConfig(cmds, scopeCheck) {
  const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
  const block = ['test', 'lint', 'build'].map((k) => `  ${k}: ${cmds[k] === undefined ? '""' : q(cmds[k])}`).join('\n');
  let text = configText.replace(/\ncommands:\n(?: {2}[^\n]*\n)*/, `\ncommands:\n${block}\n`);
  if (scopeCheck !== undefined) {
    const re = /\nscope_check:\n(?: {2}[^\n]*\n)*/;
    assert.match(text, re);
    text = text.replace(re, `\nscope_check:\n${scopeCheck}\n`);
  }
  writeFileSync(path.join(dir, '.shipline', 'config.yml'), text);
}
const PASSING = () => ({ test: script('pass.js') });
const LINT_FAILS = () => ({ test: script('pass.js'), lint: script('fail3.js') });

// A task with a plan.md written. Returns { session, slug }.
function atPlan({ plan = PLAN } = {}) {
  const i = ++n;
  const session = `scope-s${i}`;
  const slug = `scope-task-${i}`;
  const r = stage(dir, ['start', '--title', slug], session);
  assert.equal(r.code, 0, r.stderr);
  // A new task's plan lives in the repo at task.docs.plan (docs/plans/<task>.md by default).
  if (plan !== null) write(manifestOf(slug).task.docs.plan, plan);
  return { session, slug };
}

// Removes what a test wrote into the repo (tracked files back to HEAD, untracked ones deleted; .shipline kept).
function cleanRepo() {
  rmSync(path.join(dir, 'node_modules'), { recursive: true, force: true }); // ignored, so git clean keeps it
  git(dir, 'checkout', '-q', '--', 'src', ...BASELINE);
  git(dir, 'clean', '-fdq', '-e', '.shipline');
}

before(() => {
  dir = makeRepo({ commitInit: true });
  scripts = tmpDir('shipline-scope-scripts-');
  writeFileSync(path.join(scripts, 'pass.js'), "console.log('ok');\n");
  writeFileSync(path.join(scripts, 'fail3.js'), "console.log('lint error');\nprocess.exit(3);\n");
  for (const f of BASELINE) {
    mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    writeFileSync(path.join(dir, f), 'x\n');
  }
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'scope baseline');
  configText = readFileSync(path.join(dir, '.shipline', 'config.yml'), 'utf8');
});
after(() => {
  removeDir(dir);
  removeDir(scripts);
});

describe('base_commit', () => {
  test('start records git rev-parse HEAD; resume does not change it', () => {
    setConfig(PASSING());
    const { session, slug } = atPlan();
    const head = git(dir, 'rev-parse', 'HEAD');
    assert.equal(manifestOf(slug).task.base_commit, head);
    write('src/later.js');
    git(dir, 'add', 'src/later.js');
    git(dir, 'commit', '-q', '-m', 'later');
    try {
      assert.equal(stage(dir, ['resume', slug], session).code, 0);
      assert.equal(manifestOf(slug).task.base_commit, head);
    } finally {
      git(dir, 'reset', '-q', '--hard', head);
    }
  });
});

describe('stage.mjs check: the scope', () => {
  test('changed covers committed, uncommitted and untracked files; sensitive and outside_plan are listed', () => {
    cleanRepo(); // an earlier test's plan file under docs/plans would show up as changed
    setConfig(PASSING());
    const { session, slug } = atPlan();
    const base = manifestOf(slug).task.base_commit;
    try {
      write('src/committed.js');
      git(dir, 'add', 'src/committed.js');
      git(dir, 'commit', '-q', '-m', 'committed after start');
      write('src/a.js', 'export const a = 2;\n'); // in the plan, uncommitted
      write('src/lib/util.js'); // in the plan (a folder entry), untracked
      write('docs/notes.md'); // in the plan (a glob)
      write('test/a.test.js'); // test
      write('src/b.spec.ts'); // test
      write('.eslintrc.json', '{}\n'); // lint
      write('.github/workflows/ci.yml'); // CI
      write('pnpm-lock.yaml'); // lockfile: never outside the plan
      write('.claude/agents/mine.md'); // .claude/: never outside the plan
      write('node_modules/x/index.js'); // ignored by git: not changed at all
      write('.gitignore', 'node_modules/\n');
      const r = check(session);
      assert.equal(r.code, 0, `${r.stdout}\n${r.stderr}`);
      const sc = manifestOf(slug).checks.scope;
      assert.deepEqual(sc.changed, [
        '.claude/agents/mine.md',
        '.eslintrc.json',
        '.github/workflows/ci.yml',
        '.gitignore',
        '.shipline/config.yml', // setConfig: changed, but never outside the plan
        'docs/notes.md',
        `docs/plans/${slug}.md`, // the task's own plan: changed, but never outside the plan
        'pnpm-lock.yaml',
        'src/a.js',
        'src/b.spec.ts',
        'src/committed.js',
        'src/lib/util.js',
        'test/a.test.js',
      ]);
      assert.deepEqual(sc.sensitive, ['.eslintrc.json', '.github/workflows/ci.yml', 'src/b.spec.ts', 'test/a.test.js']);
      assert.deepEqual(sc.outside_plan, ['.eslintrc.json', '.github/workflows/ci.yml', '.gitignore', 'src/b.spec.ts', 'src/committed.js', 'test/a.test.js']);
      assert.match(r.stdout, /^Scope: 1 lint config file, 1 CI config file, 2 test files, 6 files outside the plan$/m);
      assert.match(r.stdout, /^ {2}Test, lint and CI files edited:\n {4}\.eslintrc\.json\n {4}\.github\/workflows\/ci\.yml\n {4}src\/b\.spec\.ts\n {4}test\/a\.test\.js$/m);
      assert.match(r.stdout, /^ {2}Files outside the plan's "Files to touch":\n {4}\.eslintrc\.json\n/m);
    } finally {
      git(dir, 'reset', '-q', '--hard', base);
      cleanRepo();
    }
  });

  test('more sensitive kinds: Go and Python tests, __tests__, lint configs, sensitive_extra', () => {
    setConfig(PASSING(), "  enabled: true\n  sensitive_extra: ['config/**']");
    const { session, slug } = atPlan();
    try {
      for (const f of ['pkg/x_test.go', 'app/test_views.py', 'app/views_test.py', 'web/__tests__/a.js', 'tests/e2e/b.py', 'eslint.config.mjs', 'pyproject/ruff.toml', '.prettierrc', 'config/app.yml', 'src/lib/ok.js']) write(f);
      assert.equal(check(session).code, 0);
      const sc = manifestOf(slug).checks.scope;
      assert.deepEqual(sc.sensitive, ['.prettierrc', 'app/test_views.py', 'app/views_test.py', 'config/app.yml', 'eslint.config.mjs', 'pkg/x_test.go', 'pyproject/ruff.toml', 'tests/e2e/b.py', 'web/__tests__/a.js']);
    } finally {
      cleanRepo();
    }
  });

  test('outside_plan is null (unknown, never empty) with no "Files to touch", and with no plan at all', () => {
    setConfig(PASSING());
    const { session, slug } = atPlan({ plan: PLAN_NO_FILES });
    try {
      write('src/x.js');
      const r = check(session);
      assert.equal(r.code, 0);
      assert.equal(manifestOf(slug).checks.scope.outside_plan, null);
      assert.match(r.stdout, /^Scope: no test, lint or CI files touched \(the plan lists no files, so changes outside it are not checked\)$/m);
      // A task with no plan.md at all.
      const s2 = 'scope-small';
      assert.equal(stage(dir, ['start', '--title', s2], s2).code, 0);
      assert.equal(check(s2).code, 0);
      assert.equal(manifestOf(s2).checks.scope.outside_plan, null);
      // Nothing to ask either: no sensitive file, outside_plan unknown.
      assert.deepEqual(manifestOf(s2).checks.scope.sensitive, []);
    } finally {
      cleanRepo();
    }
  });

  test('scopeOf: a task from before 0.13.0 (no base_commit) and one with base_commit null are unknown', () => {
    const cfg = { scope_check: { enabled: true, sensitive_extra: [] } };
    assert.deepEqual(scopeOf(dir, { task: {} }, PLAN, cfg), { changed: null, sensitive: [], outside_plan: null, note: 'unknown (task started before 0.13.0)' });
    assert.equal(scopeOf(dir, { task: { base_commit: null } }, PLAN, cfg).changed, null);
    assert.match(scopeOf(dir, { task: { base_commit: '0'.repeat(40) } }, PLAN, cfg).note, /git could not list the changes/);
  });

  test('a task without a base_commit: check reports "unknown" and still succeeds', () => {
    setConfig(PASSING());
    const { session, slug } = atPlan();
    const mf = path.join(taskDir(slug), 'manifest.json');
    const m = JSON.parse(readFileSync(mf, 'utf8'));
    delete m.task.base_commit;
    writeFileSync(mf, JSON.stringify(m, null, 2));
    try {
      write('test/x.test.js');
      const r = check(session);
      assert.equal(r.code, 0);
      assert.match(r.stdout, /^Scope: unknown \(task started before 0\.13\.0\)$/m);
    } finally {
      cleanRepo();
    }
  });
});

describe('outside git', () => {
  let plain;
  before(() => {
    plain = tmpDir('shipline-scope-nogit-');
    const r = runInit(plain);
    assert.equal(r.code, 0, r.stderr);
  });
  after(() => removeDir(plain));

  test('base_commit is null, and check still runs and reports the scope as unknown', () => {
    const slug = 'nogit';
    const r = stage(plain, ['start', '--title', slug], 'ng1');
    assert.equal(r.code, 0, r.stderr);
    const mf = path.join(storeOf(plain), 'tasks', slug, 'manifest.json');
    assert.equal(JSON.parse(readFileSync(mf, 'utf8')).task.base_commit, null);
    const c = stage(plain, ['check'], 'ng1');
    assert.equal(c.code, 0, c.stderr);
    assert.match(c.stdout, /^Scope: unknown \(not a git repository, or it had no commits when the task started\)$/m);
    assert.equal(JSON.parse(readFileSync(mf, 'utf8')).checks.scope.changed, null);
  });
});

// Stack gaps (1.3.0): test and lint files of more stacks count as sensitive.
describe('sensitiveKind across stacks', () => {
  const cfg = { scope_check: { enabled: true, sensitive_extra: [] } };
  test('test files: RSpec, Minitest, ExUnit, JUnit, xUnit, PHPUnit, XCTest', () => {
    for (const f of ['spec/models/user_spec.rb', 'lib/x_test.rb', 'apps/a/x_test.exs', 'src/main/FooTest.java', 'app/FooTest.kt', 'MyApp.Tests/FooTests.cs', 'src/BarTest.cs', 'app/FooTest.php', 'Tests/AppTests/AppTests.swift'])
      assert.equal(sensitiveKind(f, cfg), 'test', f);
  });
  test('lint config: pylint, mypy, pyright, rustfmt, clippy, SwiftLint, PHP_CodeSniffer, PHPStan, Checkstyle, detekt, Credo, clang', () => {
    for (const f of ['.pylintrc', 'mypy.ini', 'pyrightconfig.json', 'rustfmt.toml', 'clippy.toml', '.swiftlint.yml', 'phpcs.xml.dist', 'phpstan.neon', 'config/checkstyle.xml', 'detekt.yml', '.credo.exs', '.clang-format'])
      assert.equal(sensitiveKind(f, cfg), 'lint', f);
  });
  test('ordinary source files are not sensitive', () => {
    for (const f of ['src/main.rs', 'app/models/user.rb', 'lib/foo.ex', 'src/Foo.java', 'Program.cs', 'index.php', 'Sources/App/main.swift', 'specification.md'])
      assert.equal(sensitiveKind(f, cfg), null, f);
  });
});

// ---------- 2.2.0, part D10: the diff starts at the merge-base; a newly added test file is not sensitive ----------

describe('D10: scope base and added test files', () => {
  let repo;
  const cfg = { scope_check: { enabled: true, sensitive_extra: [] } };
  const put = (rel, text) => {
    mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    writeFileSync(path.join(repo, rel), text);
  };
  const commit = (msg) => {
    git(repo, 'add', '-A');
    git(repo, 'commit', '-q', '-m', msg);
    return git(repo, 'rev-parse', 'HEAD');
  };
  before(() => {
    repo = tmpDir('shipline-scope-base-');
    git(repo, 'init', '-q');
    git(repo, 'checkout', '-q', '-b', 'main');
    git(repo, 'config', 'user.name', 'Shipline Test');
    git(repo, 'config', 'user.email', 'test@example.com');
    git(repo, 'config', 'commit.gpgsign', 'false');
    put('src/a.js', 'a\n');
    put('test/old.test.js', 'old\n');
    put('test/gone.test.js', 'gone\n');
  });
  after(() => removeDir(repo));

  test('a branch rebased onto a newer main shows only its own files; on main the task base_commit is used', () => {
    const m1 = commit('m1');
    git(repo, 'switch', '-q', '-c', 'feature/x');
    put('src/feature.js', 'f\n');
    commit('feature work');
    git(repo, 'switch', '-q', 'main');
    put('src/upstream.js', 'u\n');
    commit('upstream work');
    git(repo, 'switch', '-q', 'feature/x');
    git(repo, 'rebase', '-q', 'main');
    // The task started at m1, before the rebase: the old base_commit would pull the upstream file into the scope.
    const sc = scopeOf(repo, { task: { base_commit: m1 } }, null, cfg);
    assert.deepEqual(sc.changed, ['src/feature.js']);
    assert.match(sc.base, /^merge-base with main [0-9a-f]{7}$/);
    assert.equal(sc.base, `merge-base with main ${git(repo, 'rev-parse', 'main').slice(0, 7)}`);
    assert.match(scopeText(sc, cfg, false), /\(since merge-base with main [0-9a-f]{7}\)$/);
    // On the default branch the task's base_commit is the base, and no base is named.
    git(repo, 'switch', '-q', 'main');
    const onMain = scopeOf(repo, { task: { base_commit: m1 } }, null, cfg);
    assert.deepEqual(onMain.changed, ['src/upstream.js']);
    assert.equal(onMain.base, undefined);
    assert.doesNotMatch(scopeText(onMain, cfg, false), /since/);
  });

  test('a detached HEAD or a repo with no default branch resolves nothing: the task base_commit is used', () => {
    const head = git(repo, 'rev-parse', 'HEAD');
    git(repo, 'switch', '-q', 'feature/x');
    git(repo, 'checkout', '-q', '--detach');
    try {
      const sc = scopeOf(repo, { task: { base_commit: head } }, null, cfg);
      assert.equal(sc.base, undefined);
    } finally {
      git(repo, 'switch', '-q', 'main');
    }
  });

  test('an added (or untracked) test file is not sensitive; a modified, deleted or lint/CI file still is', () => {
    git(repo, 'switch', '-q', 'main');
    const base = git(repo, 'rev-parse', 'HEAD');
    put('test/new.test.js', 'new\n'); // untracked
    put('test/staged.test.js', 'staged\n');
    git(repo, 'add', 'test/staged.test.js'); // added to the index
    put('test/old.test.js', 'changed\n'); // modified
    git(repo, 'rm', '-q', 'test/gone.test.js'); // deleted
    put('.eslintrc.json', '{}\n'); // a new lint file: still sensitive
    put('src/b.js', 'b\n');
    try {
      const sc = scopeOf(repo, { task: { base_commit: base } }, null, cfg);
      assert.deepEqual(sc.changed, ['.eslintrc.json', 'src/b.js', 'test/gone.test.js', 'test/new.test.js', 'test/old.test.js', 'test/staged.test.js']);
      assert.deepEqual(sc.sensitive, ['.eslintrc.json', 'test/gone.test.js', 'test/old.test.js']);
      assert.equal(sensitiveKind('test/new.test.js', cfg), 'test', 'the kind itself is unchanged');
    } finally {
      git(repo, 'reset', '-q', '--hard', base);
      git(repo, 'clean', '-fdq');
    }
  });
});
