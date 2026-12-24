// The template hashes recorded in src/known-hashes.json (`upgrade` uses them to tell an unedited file from an edited one),
// the stub-rules hashes, the hash script, and a scan that keeps the retired npx command out of what the app ships.
// Moved from publish.test.mjs (4.2.0, when the npm CLI was retired). Node 18+ (runs in test:hooks).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, cpSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { CLI_ROOT, makeRepo, removeDir, run, tmpDir } from './helpers.mjs';
import { PACKAGE_VERSION, templateHashes, sha256 } from '../src/hashes.mjs';

const require = createRequire(import.meta.url);
const REPO = path.resolve(CLI_ROOT, '..', '..');

describe('known-hashes.json', () => {
  const KNOWN = require('../src/known-hashes.json');
  const REMOVED_PATHS = ['.github/workflows/shipline.yml', '.shipline/bin/ci-check.mjs', '.shipline/bin/workflow-check.mjs', '.shipline/bin/shipped/feature.yml', '.claude/agents/researcher.md', '.claude/skills/shipline-workflow-designer/SKILL.md'];

  test('records every current template hash (hash-templates.mjs was run for this version)', () => {
    const missing = Object.entries(templateHashes()).filter(([p, h]) => !(KNOWN[p] && KNOWN[p][h])).map(([p]) => p);
    assert.deepEqual(missing, [], 'run: node packages/cli/scripts/hash-templates.mjs');
  });

  test('format: { "<install path>": { "<sha256>": "<version>" } }, sorted by path', () => {
    const paths = Object.keys(KNOWN);
    assert.deepEqual(paths, [...paths].sort());
    for (const [p, byHash] of Object.entries(KNOWN)) {
      // The optional CI workflow (Trust plan, C) is the one Shipline-owned file outside .shipline/ and .claude/.
      assert.ok(/^\.(shipline|claude)\/|^CLAUDE\.md#shipline$|^\.github\/workflows\/shipline\.yml$/.test(p), p);
      for (const [h, v] of Object.entries(byHash)) {
        assert.match(h, /^[0-9a-f]{64}$/, p);
        assert.match(v, /^\d+\.\d+\.\d+$/, p);
      }
      assert.ok(!/^\.shipline\/(config\.yml|rules\/)/.test(p) && !/^\.shipline\/workflows\//.test(p), `${p} is team-owned and must not be listed`);
    }
  });

  // The registry keeps every version's hash, so upgrade recognises an unedited file from any release. Files 3.0 no longer
  // ships stay listed (upgrade removes them when unedited); the current templates map to this version or an older one.
  const REMOVED_IN_3 = (p) =>
    /^\.shipline\/bin\/(shipped\/|ci-check\.mjs$|workflow-check\.mjs$)|^\.claude\/skills\/shipline-workflow-designer\/|^\.github\/workflows\/shipline\.yml$/.test(p);

  test('every path is a current template or one 3.0 removed; the removed ones keep their old hashes, nothing newer', () => {
    const current = templateHashes();
    for (const [p, byHash] of Object.entries(KNOWN)) {
      assert.ok(p in current || REMOVED_IN_3(p), `${p} is neither a current template nor a path 3.0 removed`);
      if (REMOVED_IN_3(p)) assert.ok(!Object.values(byHash).includes('3.0.0'), `${p}: removed in 3.0, so no 3.0.0 hash`);
    }
    for (const p of REMOVED_PATHS) assert.ok(KNOWN[p], `${p} keeps its hashes so upgrade can tell it is unedited`);
  });

  test('every current template has exactly one hash for this version, and the old ones are kept', () => {
    const current = templateHashes();
    for (const [p, h] of Object.entries(current)) {
      const byHash = KNOWN[p];
      assert.ok(byHash && byHash[h], p);
      const mine = Object.entries(byHash).filter(([, v]) => v === PACKAGE_VERSION);
      // An unchanged template keeps the version that first shipped it; a changed or new one is recorded as this version.
      assert.ok(mine.length <= 1, `${p}: more than one ${PACKAGE_VERSION} hash`);
      assert.match(byHash[h], /^\d+\.\d+\.\d+$/);
    }
    // The templates 3.0 rewrote or added keep their 3.0.0 hash, and their 2.2.0 text where there was one.
    for (const p of ['.shipline/bin/lib.mjs', '.shipline/bin/stage.mjs', '.shipline/bin/guard.mjs', '.claude/skills/shipline-workflow/SKILL.md', 'CLAUDE.md#shipline']) {
      assert.ok(Object.values(KNOWN[p]).includes('3.0.0'), `${p} keeps its 3.0.0 hash`);
      assert.ok(Object.values(KNOWN[p]).includes('2.2.0'), `${p} keeps its 2.2.0 hash`);
    }
    assert.ok(Object.values(KNOWN['.claude/skills/shipline-workflow/rules.md']).includes('3.0.0'), 'rules.md keeps its 3.0.0 hash');
    // The templates 3.1 changed (PR follow-up, step log) keep their 3.1.0 hash; the ones 4.0 left alone are still current at 3.1.0.
    for (const p of ['.shipline/bin/lib.mjs', '.shipline/bin/stage.mjs', '.shipline/bin/record-answer.mjs', '.claude/skills/shipline-workflow/SKILL.md', '.claude/skills/shipline-workflow/rules.md']) {
      assert.ok(Object.values(KNOWN[p]).includes('3.1.0'), `${p} keeps its 3.1.0 hash`);
    }
    // The templates 4.0 changed (machine mode for the desktop app; the guard's dev-server catch, plan D; SKILL.md's note on
    // where the plan and wireframes go) keep their 4.0.0 hash.
    for (const p of ['.shipline/bin/guard.mjs', '.claude/skills/shipline-workflow/SKILL.md']) {
      assert.ok(Object.values(KNOWN[p]).includes('4.0.0'), `${p} keeps its 4.0.0 hash`);
    }
    for (const p of ['.shipline/bin/lib.mjs', '.shipline/bin/stage.mjs']) {
      assert.ok(Object.values(KNOWN[p]).includes('4.0.0'), `${p} keeps its 4.0.0 hash`);
    }
    // The templates 4.1 changed (the review fixes in lib.mjs; the app-chat marker in run-hook.mjs and stage.mjs) keep their 4.1.0
    // hash; lib.mjs is still current at 4.1.0.
    for (const p of ['.shipline/bin/lib.mjs', '.shipline/bin/run-hook.mjs', '.shipline/bin/stage.mjs']) {
      assert.ok(Object.values(KNOWN[p]).includes('4.1.0'), `${p} keeps its 4.1.0 hash`);
    }
    // The templates 4.2 changed (their messages point to the app, not to npx; the six-step path, the test cases and the security
    // rules) are recorded as 4.2.0, and the security files are new in it.
    for (const p of [
      '.shipline/bin/run-hook.mjs', '.shipline/bin/stage.mjs', '.shipline/bin/lib.mjs', '.shipline/bin/guard.mjs', '.shipline/bin/record-answer.mjs',
      '.shipline/bin/session-start.mjs', '.shipline/bin/qa-run.mjs', '.claude/skills/shipline-setup/SKILL.md', '.claude/skills/shipline-workflow/SKILL.md',
      '.claude/skills/shipline-workflow/rules.md', '.claude/agents/planner.md', '.claude/agents/builder.md', '.claude/agents/reviewer.md',
      '.claude/agents/qa-bug-hunter.md', '.claude/agents/wireframe-proposer.md', 'CLAUDE.md#shipline', '.claude/settings.json#shipline',
      // The agents and contracts plan 4 adds, and what it changed.
      '.claude/agents/researcher.md', '.claude/agents/debugger.md', '.claude/agents/plan-reviewer.md', '.claude/agents/security-reviewer.md', '.claude/agents/docs-writer.md',
      '.claude/skills/shipline-workflow/contracts/research.md', '.claude/skills/shipline-workflow/contracts/debug.md', '.claude/skills/shipline-workflow/contracts/docs.md',
    ]) {
      assert.equal(KNOWN[p][current[p]], '4.2.0', p);
    }
    for (const p of Object.keys(current).filter((x) => x.startsWith('.claude/skills/shipline-workflow/security/'))) assert.equal(KNOWN[p][current[p]], '4.2.0', p);
    assert.equal(Object.keys(current).filter((x) => x.startsWith('.claude/skills/shipline-workflow/security/')).length, 11);
  });

  test('every Shipline file a fresh init writes (and its CLAUDE.md block and settings part) is known', () => {
    const dir = makeRepo();
    try {
      const v = JSON.parse(readFileSync(path.join(dir, '.shipline', 'bin', 'VERSION'), 'utf8'));
      assert.equal(v.package, PACKAGE_VERSION);
      let checked = 0;
      for (const [p, h] of Object.entries(v.files)) {
        assert.ok(KNOWN[p] && KNOWN[p][h], p);
        if (!p.includes('#')) assert.equal(sha256(readFileSync(path.join(dir, p))), h, p);
        checked++;
      }
      assert.ok(checked >= 10, `checked ${checked} files`);
      assert.ok(!Object.keys(v.files).some(REMOVED_IN_3), 'a fresh install records nothing 3.0 removed');
    } finally {
      removeDir(dir);
    }
  });
});

// known-stub-rules.mjs: one hash per rules file Shipline 2.x shipped, used by the upgrade to tell an unedited file from an edited one.
// 1.0 plan, item 3: known-stub-rules.mjs keeps only the 1.0 stubs, one per shipped rules file.
describe('known-stub-rules.mjs', () => {
  test('one hash for each of the 21 rules files 2.x shipped; the copies kept as fixtures match', async () => {
    const { KNOWN_STUB_RULES } = await import('../src/known-stub-rules.mjs');
    assert.equal(Object.keys(KNOWN_STUB_RULES).length, 21);
    for (const hashes of Object.values(KNOWN_STUB_RULES)) {
      assert.equal(hashes.length, 1);
      assert.match(hashes[0], /^[0-9a-f]{64}$/);
    }
    const dir = path.join(CLI_ROOT, 'test', 'fixtures', 'upgrade-2.2.0', 'rules');
    for (const f of readdirSync(dir)) {
      assert.deepEqual(KNOWN_STUB_RULES[f], [sha256(readFileSync(path.join(dir, f), 'utf8').replace(/\r\n/g, '\n'))], f);
    }
  });
});

describe('scripts/hash-templates.mjs', () => {
  // Run on a copy of the package (it writes src/known-hashes.json next to itself).
  test('is idempotent for this version, and records an edited template under the package version', () => {
    const copy = tmpDir('shipline-pkg-');
    try {
      for (const p of ['package.json', 'src', 'scripts', 'templates']) cpSync(path.join(CLI_ROOT, p), path.join(copy, p), { recursive: true });
      const file = path.join(copy, 'src', 'known-hashes.json');
      const original = readFileSync(file, 'utf8');
      const r1 = run(process.execPath, [path.join(copy, 'scripts', 'hash-templates.mjs')], { cwd: copy });
      assert.equal(r1.code, 0, r1.stderr);
      assert.equal(r1.stdout, `known-hashes.json: 0 new hash(es) recorded for ${PACKAGE_VERSION}.\n`);
      assert.equal(readFileSync(file, 'utf8'), original);

      appendFileSync(path.join(copy, 'templates', 'shipline', 'bin', 'guard.mjs'), '// changed\n');
      const r2 = run(process.execPath, [path.join(copy, 'scripts', 'hash-templates.mjs')], { cwd: copy });
      assert.equal(r2.code, 0, r2.stderr);
      assert.equal(r2.stdout, `known-hashes.json: 1 new hash(es) recorded for ${PACKAGE_VERSION}.\n`);
      const known = JSON.parse(readFileSync(file, 'utf8'));
      const h = sha256(readFileSync(path.join(copy, 'templates', 'shipline', 'bin', 'guard.mjs')));
      assert.equal(known['.shipline/bin/guard.mjs'][h], PACKAGE_VERSION);
      // Older entries are kept.
      for (const [p, byHash] of Object.entries(JSON.parse(original))) for (const [hh, v] of Object.entries(byHash)) assert.equal(known[p][hh], v);
    } finally {
      removeDir(copy);
    }
  });
});

// The retired CLI's command must not come back into what the app ships or shows. History (CHANGELOG, docs/decisions,
// docs/plans) and the tests that assert old released text are not scanned.
describe('no npx command for the retired CLI', () => {
  const COMMAND = /npx @forgeyard\/shipline/;

  test('packages/cli/templates, packages/cli/src and packages/ui/src never tell anyone to run it', () => {
    const offenders = [];
    const walk = (dir) => {
      if (!existsSync(dir)) return;
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full);
        else if (/\.(mjs|js|json|md|yml|html|txt|tsx?|css)$/.test(e.name)) {
          readFileSync(full, 'utf8').split('\n').forEach((line, i) => {
            if (COMMAND.test(line)) offenders.push(`${path.relative(REPO, full)}:${i + 1}: ${line.trim().slice(0, 100)}`);
          });
        }
      }
    };
    for (const d of [path.join(CLI_ROOT, 'templates'), path.join(CLI_ROOT, 'src'), path.join(REPO, 'packages', 'ui', 'src')]) walk(d);
    assert.deepEqual(offenders, []);
  });
});
