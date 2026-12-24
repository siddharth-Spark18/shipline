// `shipline upgrade` from a 2.x repo to 3.0: the migration to the standard path. Removes the workflows and the files that
// only served them (the CI file only when unedited), carries the rules the team edited into rules.md, drops the removed
// config keys (the rest byte for byte) and closes the open 2.x tasks. --dry-run writes nothing, and a second run is a
// no-op. The 2.x repo is a fresh install rewritten into its 2.2.0 shape (the fixtures are the 2.2.0 texts). Node 18+.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { BIN, FIXTURES, git, makeRepo, removeDir, run, stage, storeOf } from './helpers.mjs';
import { OLD_RULES_HEADING, RULES_FILE, RULE_SECTIONS, appendOldRules, removeConfigKeys } from '../src/upgrade.mjs';
import { listAllTasks } from '../templates/shipline/bin/lib.mjs';

const sha = (data) => createHash('sha256').update(data).digest('hex');
const FX = path.join(FIXTURES, 'upgrade-2.2.0');
const fx = (rel) => readFileSync(path.join(FX, rel), 'utf8');
const CI = '.github/workflows/shipline.yml';

const dirs = [];
after(() => dirs.forEach(removeDir));

const upgrade = (dir, ...flags) => run(process.execPath, [BIN, 'upgrade', '--dir', dir, ...flags], { cwd: dir });
const read = (dir, rel) => readFileSync(path.join(dir, rel), 'utf8');
const exists = (dir, rel) => existsSync(path.join(dir, rel));
const version = (dir) => JSON.parse(read(dir, '.shipline/bin/VERSION'));
const put = (dir, rel, text) => {
  mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  writeFileSync(path.join(dir, rel), text);
};

function tree(dir) {
  const out = {};
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name === '.git' && d === dir) continue;
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else out[path.relative(dir, full)] = lstatSync(full).isSymbolicLink() ? 'link' : sha(readFileSync(full));
    }
  };
  if (existsSync(dir)) walk(dir);
  return out;
}

const V1_OPEN = (slug) => ({
  version: 1,
  task: { slug, title: slug, key: null, workflow: 'feature', branch: `feature/${slug}`, created: '2026-11-01T00:00:00.000Z', updated: '2026-11-01T00:00:00.000Z', base_commit: null },
  flags: { ui: null },
  complete: false,
  stages: [
    { id: 'plan', status: 'done', updated: '2026-11-01T00:00:00.000Z' },
    { id: 'implement', status: 'in_progress', updated: '2026-11-01T00:00:00.000Z' },
  ],
});

// A repo in its 2.2.0 shape. opts.ci: 'unedited' | 'edited' | null.
function oldRepo({ ci = 'unedited' } = {}) {
  const dir = makeRepo({ commitInit: false });
  dirs.push(dir);
  const v = version(dir);
  v.package = '2.2.0';
  v.interface = 2;
  // 3.0 files that 2.2.0 did not have.
  delete v.files['.claude/skills/shipline-workflow/rules.md'];
  rmFile(dir, RULES_FILE);
  // The files 3.0 removed, each recorded as unedited.
  const legacy = {
    '.shipline/bin/ci-check.mjs': '// ci-check 2.2.0\n',
    '.shipline/bin/workflow-check.mjs': '// workflow-check 2.2.0\n',
    '.shipline/bin/shipped/feature.yml': fx('workflows/feature.yml'),
    '.claude/skills/shipline-workflow-designer/SKILL.md': '# designer 2.2.0\n',
    '.claude/agents/researcher.md': '# researcher 2.2.0\n',
  };
  for (const [rel, text] of Object.entries(legacy)) {
    put(dir, rel, text);
    v.files[rel] = sha(text);
  }
  if (ci) {
    put(dir, CI, ci === 'edited' ? `${fx('shipline-ci.yml')}# our own job\n` : fx('shipline-ci.yml'));
    v.files[CI] = sha(fx('shipline-ci.yml'));
  }
  put(dir, '.shipline/bin/VERSION', JSON.stringify(v, null, 2) + '\n');
  // Team files: config.yml (2.2.0 text, with the team's tracker and a command), workflows and rules.
  put(dir, '.shipline/config.yml', fx('config.yml').replace('tracker: none', 'tracker: jira').replace('  test: ""', '  test: npm test'));
  put(dir, '.shipline/workflows/feature.yml', fx('workflows/feature.yml'));
  put(dir, '.shipline/workflows/custom.yml', 'id: custom\nname: Ours\nstages:\n  - id: only\n');
  // Rules: unedited stubs (dropped), edited ones (carried), one the 2.x shipped set doesn't have.
  put(dir, '.shipline/rules/plan.md', fx('rules/plan.md'));
  put(dir, '.shipline/rules/ticket.md', fx('rules/ticket.md'));
  put(dir, '.shipline/rules/assess.md', fx('rules/assess.md'));
  put(dir, '.shipline/rules/verify.md', `${fx('rules/verify.md')}- Also run the e2e suite.\n`);
  put(dir, '.shipline/rules/review.md', '# Review rules\n\n<!-- team -->\n\n## Checklist\n\n- Docs link check passes.\n');
  put(dir, '.shipline/rules/pr.md', `${fx('rules/pr.md')}- Add the label "needs-qa".\n`);
  put(dir, '.shipline/rules/security.md', '# Security\n\nCheck auth on every route.\n');
  // Tasks: one open 2.x task bound to a session, one finished, one already abandoned.
  const tasks = path.join(storeOf(dir), 'tasks');
  put(tasks, 'open-one/manifest.json', JSON.stringify(V1_OPEN('open-one')));
  const finished = V1_OPEN('finished-one');
  finished.stages.forEach((s) => (s.status = 'done'));
  finished.complete = true;
  put(tasks, 'finished-one/manifest.json', JSON.stringify(finished));
  put(tasks, 'dropped-one/manifest.json', JSON.stringify({ ...V1_OPEN('dropped-one'), abandoned: { at: '2026-11-02T00:00:00.000Z', reason: 'duplicate' } }));
  put(path.dirname(tasks), 'state/sess-old.json', JSON.stringify({ session_id: 'sess-old', workflow: 'feature', task_dir: path.join(tasks, 'open-one') }));
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'a 2.2.0 repo');
  return dir;
}
function rmFile(dir, rel) {
  run('rm', ['-f', path.join(dir, rel)]);
}

describe('--dry-run', () => {
  test('lists the removals, the carry-overs, the removed config keys and the tasks to close, and writes nothing', () => {
    const dir = oldRepo();
    const before = { files: tree(dir), store: tree(storeOf(dir)) };
    const r = upgrade(dir, '--dry-run');
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /Standard path \(3\.0\) migration/);
    assert.match(r.stdout, /- remove {3}\.shipline\/workflows\/ \(2 files\)/);
    assert.match(r.stdout, /- remove {3}\.shipline\/bin\/shipped\/ \(1 file\)/);
    assert.match(r.stdout, /- remove {3}\.shipline\/rules\/ \(\d+ files?\)/);
    assert.match(r.stdout, /- remove {3}\.shipline\/bin\/ci-check\.mjs/);
    assert.match(r.stdout, /- remove {3}\.shipline\/bin\/workflow-check\.mjs/);
    assert.match(r.stdout, /! \.shipline\/workflows\/custom\.yml was edited\. Workflows no longer exist/);
    assert.ok(!/! \.shipline\/workflows\/feature\.yml was edited/.test(r.stdout), 'the shipped feature workflow is not "edited"');
    assert.match(r.stdout, /- remove {3}\.github\/workflows\/shipline\.yml \(unedited/);
    assert.match(r.stdout, /~ carry {4}\.shipline\/rules\/verify\.md -> "Build" in rules\.md/);
    assert.match(r.stdout, /~ carry {4}\.shipline\/rules\/verify\.md -> "Verify" in rules\.md/);
    assert.match(r.stdout, /~ carry {4}\.shipline\/rules\/review\.md -> "Verify"/);
    assert.match(r.stdout, /~ carry {4}\.shipline\/rules\/pr\.md -> "Commit & PR"/);
    assert.match(r.stdout, /~ carry {4}\.shipline\/rules\/security\.md -> "Other old rules \(review\)"/);
    assert.match(r.stdout, /- drop {5}unedited rules: assess\.md, plan\.md, ticket\.md/);
    for (const k of ['tracker', 'confirmations', 'fail_first', 'ci', 'setup']) {
      if (k !== 'setup') assert.match(r.stdout, new RegExp(`- config {3}remove the \`${k}:\` key`), k);
    }
    assert.match(r.stdout, /x close {4}task open-one \(.*"Closed by the 3\.0 upgrade"\)/);
    assert.ok(!/finished-one|dropped-one/.test(r.stdout), 'a finished or already abandoned task is not closed');
    assert.match(r.stdout, /Dry run, nothing written\./);
    assert.deepEqual({ files: tree(dir), store: tree(storeOf(dir)) }, before);
  });
});

describe('the upgrade', () => {
  test('removes the files, the CI file (unedited), and the workflows folder, and installs rules.md', () => {
    const dir = oldRepo();
    const r = upgrade(dir, '--yes');
    assert.equal(r.code, 0, r.stderr);
    for (const rel of ['.shipline/workflows', '.shipline/rules', '.shipline/bin/shipped', '.shipline/bin/ci-check.mjs', '.shipline/bin/workflow-check.mjs', CI, '.claude/skills/shipline-workflow-designer']) {
      assert.ok(!exists(dir, rel), `${rel} is gone`);
    }
    assert.ok(!exists(dir, '.github'), 'the empty .github folders are not left behind');
    assert.ok(exists(dir, RULES_FILE));
    // 3.0 dropped the researcher; 4.2.0 ships one again (web tools only), so the unedited old copy is replaced by the new one.
    assert.ok(exists(dir, '.claude/agents/researcher.md'));
    assert.doesNotMatch(readFileSync(path.join(dir, '.claude/agents/researcher.md'), 'utf8'), /researcher 2\.2\.0/);
    const v = version(dir);
    assert.equal(v.interface, 3);
    assert.ok(!Object.keys(v.files).some((p) => /workflows\/|rules\/[a-z_]+\.md$|ci-check|workflow-check|shipped|designer|\.github/.test(p)), Object.keys(v.files).join(', '));
    assert.equal(v.files[RULES_FILE], sha(readFileSync(path.join(FIXTURES, '..', '..', 'templates', 'claude', 'skills', 'shipline-workflow', 'rules.md'))), 'the recorded hash is the pristine template');
  });

  test('the edited rules are appended to the mapped sections under "From your old rules (review)"; unedited ones are dropped', () => {
    const dir = oldRepo();
    assert.equal(upgrade(dir, '--yes').code, 0);
    const text = read(dir, RULES_FILE);
    const section = (name) => {
      const m = new RegExp(`^## ${name.replace(/[&]/g, '\\$&')}\\n([\\s\\S]*?)(?=^## |$(?![\\s\\S]))`, 'm').exec(text);
      assert.ok(m, name);
      return m[1];
    };
    for (const name of ['Build', 'Verify']) {
      assert.match(section(name), new RegExp(`### ${OLD_RULES_HEADING.replace(/[()]/g, '\\$&')}`));
      assert.match(section(name), /\*\*verify\.md\*\* \(from your old `\.shipline\/rules\/`\):/);
      assert.match(section(name), /- Also run the e2e suite\./);
    }
    const review = section('Verify');
    assert.match(review, /- Docs link check passes\./);
    assert.match(review, /\*\*Checklist\*\*/, 'a heading in an old file becomes bold text, so it cannot end the section');
    assert.ok(!/^# Review rules/m.test(text) && !text.includes('<!-- team -->'), 'the old title and HTML comment are dropped');
    assert.match(section('Commit & PR'), /- Add the label "needs-qa"\./);
    assert.match(text, /^## Other old rules \(review\)\n[\s\S]*Check auth on every route\./m);
    // An unedited stub is not carried: the default text of plan.md / ticket.md / assess.md never appears.
    assert.ok(!text.includes('Write `plan.md` with these headings'), 'plan.md was an unedited stub');
    assert.ok(!text.includes('gh issue view <n> --json number,title,body,labels,url,state` and save the result'), 'ticket.md was an unedited stub');
    // Each step still finds its section: every `## <Step>` heading is intact and in order.
    const headings = [...text.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
    assert.deepEqual(headings.slice(0, 6), ['Understand', 'Plan', 'Build', 'Verify', 'Commit & PR', 'PR follow-up']);
    // The migrated rules reach `stage.mjs` through its step guidance.
    assert.equal(stage(dir, ['start', '--title', 'After upgrade', '--type', 'fix'], 'after-up').code, 0);
    assert.equal(stage(dir, ['step', 'plan'], 'after-up').code, 0);
    const build = stage(dir, ['step', 'build'], 'after-up');
    assert.match(build.stdout, /- Also run the e2e suite\./);
  });

  test('config.yml: the removed keys go (each is printed), the rest stays byte for byte', () => {
    const dir = oldRepo();
    const before = read(dir, '.shipline/config.yml');
    const r = upgrade(dir, '--yes');
    assert.equal(r.code, 0, r.stderr);
    const after = read(dir, '.shipline/config.yml');
    for (const k of ['tracker', 'confirmations', 'fail_first', 'ci', 'non_interactive']) {
      assert.ok(!new RegExp(`^${k}:`, 'm').test(after), k);
      assert.match(r.stdout, new RegExp(`remove the \`${k}:\` key`), k);
    }
    assert.ok(!/Where tickets live|Set to `done`|Bugfixes: require|pull-request check/.test(after), 'the comments of the removed keys went with them');
    // Everything left is a line the old file had, in the same order.
    const old = before.split('\n');
    let at = 0;
    for (const line of after.split('\n')) {
      const i = old.indexOf(line, at);
      assert.ok(i >= at, `a line that is not in the old file, or moved: ${JSON.stringify(line)}`);
      at = i + 1;
    }
    assert.match(after, /^ {2}test: npm test$/m, 'the team\'s command is kept');
    assert.match(after, /^rails:\n/m);
    assert.equal(JSON.stringify(Object.keys(parseTop(after))), JSON.stringify(['branch_pattern', 'commands', 'skills', 'rails', 'rails_commands', 'protected_paths', 'scope_check', 'stale_task_days']));
  });

  test('open 2.x tasks are closed ("Closed by the 3.0 upgrade"); status --all lists them as abandoned; resume refuses', () => {
    const dir = oldRepo();
    assert.equal(upgrade(dir, '--yes').code, 0);
    const tasks = path.join(storeOf(dir), 'tasks');
    const open = JSON.parse(readFileSync(path.join(tasks, 'open-one', 'manifest.json'), 'utf8'));
    assert.equal(open.abandoned.reason, 'Closed by the 3.0 upgrade');
    assert.ok(Date.parse(open.abandoned.at) > 0);
    assert.equal(open.version, 1, 'the manifest is closed, not converted');
    // A finished task and one with its own abandon reason are left as they were.
    assert.equal(JSON.parse(readFileSync(path.join(tasks, 'finished-one', 'manifest.json'), 'utf8')).abandoned, undefined);
    assert.equal(JSON.parse(readFileSync(path.join(tasks, 'dropped-one', 'manifest.json'), 'utf8')).abandoned.reason, 'duplicate');
    // The session bound to it is unbound.
    assert.ok(!exists(path.dirname(tasks), 'state/sess-old.json'));
    const all = stage(dir, ['status', '--all'], null);
    assert.match(all.stdout, /^open-one \(2\.x workflow task\) step: none, .*\[abandoned\]$/m);
    const r = stage(dir, ['resume', 'open-one'], 'new-sess');
    assert.equal(r.code, 1);
    assert.match(r.stderr, /This task was started on a workflow from Shipline 2\.x; start a new task\./);
    const listed = JSON.parse(JSON.stringify(listInStore(dir))).find((t) => t.slug === 'open-one');
    assert.equal(listed.state, 'abandoned');
    assert.equal(listed.legacy, true);
    // A new task on the closed task's branch gets a new folder.
    git(dir, 'switch', '-q', '-c', 'feature/open-one');
    const s = run(process.execPath, [path.join(dir, '.shipline', 'bin', 'session-start.mjs')], { cwd: dir, input: JSON.stringify({ session_id: 'later', cwd: dir }) });
    assert.ok(!s.stdout.includes('open-one'), 'a closed task is never listed or bound');
  });

  test('a second run is a no-op', () => {
    const dir = oldRepo();
    assert.equal(upgrade(dir, '--yes').code, 0);
    const before = { files: tree(dir), store: tree(storeOf(dir)) };
    const r = upgrade(dir, '--yes');
    assert.equal(r.code, 0, r.stderr);
    // The carried rules make rules.md the team's file now (recorded by the shipped hash), so it is not merged again.
    assert.match(r.stdout, /^Already up to date\.\n/);
    assert.deepEqual({ files: tree(dir), store: tree(storeOf(dir)) }, before);
  });

  test('an edited CI file is kept and the preview says it no longer does anything', () => {
    const dir = oldRepo({ ci: 'edited' });
    const r = upgrade(dir, '--yes');
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /= keep {5}\.github\/workflows\/shipline\.yml \(you edited it; it no longer does anything and can be deleted\)/);
    assert.ok(read(dir, CI).endsWith('# our own job\n'));
    assert.ok(!(CI in version(dir).files));
    assert.match(upgrade(dir, '--yes').stdout, /^Already up to date\.\n/);
  });

  test('a repo without a CI file, tasks or edited rules just loses the 2.x files', () => {
    const dir = oldRepo({ ci: null });
    run('rm', ['-rf', path.join(dir, '.shipline', 'rules'), path.join(storeOf(dir), 'tasks')]);
    const r = upgrade(dir, '--yes');
    assert.equal(r.code, 0, r.stderr);
    assert.ok(!r.stdout.includes('carry'));
    assert.equal(read(dir, RULES_FILE), readFileSync(path.join(FIXTURES, '..', '..', 'templates', 'claude', 'skills', 'shipline-workflow', 'rules.md'), 'utf8'));
  });

  test('a repo on 1.x or older with no VERSION is refused as before', () => {
    const dir = oldRepo();
    const v = version(dir);
    v.package = '0.14.0';
    put(dir, '.shipline/bin/VERSION', JSON.stringify(v));
    const r = upgrade(dir, '--yes');
    assert.equal(r.code, 1);
    assert.match(r.stderr, /pre-1\.0/);
  });
});

describe('removeConfigKeys', () => {
  test('removes a key, its nested lines, the comment above it and one blank line above that; keeps every other byte', () => {
    const text = '# my comment\nbranch_pattern: "{type}/{slug}"\n\n# tracker note\n# second line\ntracker: jira # inline\n\nci:\n  missing_block: warn\n  # nested comment\n  stale_checks: warn\n\ncommands:\n  test: npm test   # team\n';
    const r = removeConfigKeys(text, ['tracker', 'ci', 'setup']);
    assert.deepEqual(r.removed, ['tracker', 'ci']);
    assert.equal(r.text, '# my comment\nbranch_pattern: "{type}/{slug}"\n\ncommands:\n  test: npm test   # team\n');
  });

  test('CRLF line endings are kept; a text without the keys is returned as it was', () => {
    const crlf = 'branch_pattern: x\r\n\r\ntracker: none\r\n\r\ncommands:\r\n  test: a\r\n';
    assert.equal(removeConfigKeys(crlf, ['tracker']).text, 'branch_pattern: x\r\n\r\ncommands:\r\n  test: a\r\n');
    const same = 'a: 1\nb: 2\n';
    assert.deepEqual(removeConfigKeys(same, ['tracker']), { text: same, removed: [] });
  });

  test('a leftover `setup: done` goes with the comment above it', () => {
    const text = 'a: 1\n\n# Set to `done` by /shipline-setup (a top-level key `setup: done`).\n# Until then Shipline reminds you.\nsetup: done\n';
    assert.equal(removeConfigKeys(text, ['setup']).text, 'a: 1\n');
  });
});

describe('appendOldRules and the mapping', () => {
  test('the mapping covers every file 2.x shipped', () => {
    const names = Object.keys(RULE_SECTIONS).sort();
    assert.equal(names.length, 21);
    assert.deepEqual(RULE_SECTIONS.verify, ['Build', 'Verify']);
    assert.deepEqual(RULE_SECTIONS.ticket, ['Understand']);
    assert.deepEqual(RULE_SECTIONS.root_cause, ['Plan']);
    assert.deepEqual(RULE_SECTIONS.publish, ['Commit & PR']);
  });

  test('appends under the end of the named section, adds a missing section, and keeps CRLF', () => {
    const md = '# Rules\n\n## Plan\n\n- one\n\n## Build\n\n- two\n';
    const out = appendOldRules(md, [{ section: 'Plan', file: 'plan.md', text: '- mine' }, { section: 'Missing', file: 'x.md', text: '- x' }]);
    assert.match(out, /## Plan\n\n- one\n\n### From your old rules \(review\)\n\n\*\*plan\.md\*\* \(from your old `\.shipline\/rules\/`\):\n\n- mine\n\n## Build/);
    assert.match(out, /## Missing\n\n### From your old rules \(review\)[\s\S]*- x\n$/);
    const crlf = appendOldRules(md.replace(/\n/g, '\r\n'), [{ section: 'Build', file: 'b.md', text: '- b' }]);
    assert.ok(!/(^|[^\r])\n/.test(crlf), 'every line break stays CRLF');
  });
});

function parseTop(text) {
  const out = {};
  for (const line of text.split('\n')) {
    const m = /^([A-Za-z0-9_.-]+):/.exec(line);
    if (m) out[m[1]] = true;
  }
  return out;
}

function listInStore(dir) {
  const saved = process.env.SHIPLINE_HOME;
  process.env.SHIPLINE_HOME = path.resolve(storeOf(dir), '..', '..');
  try {
    return listAllTasks(dir);
  } finally {
    process.env.SHIPLINE_HOME = saved;
  }
}
