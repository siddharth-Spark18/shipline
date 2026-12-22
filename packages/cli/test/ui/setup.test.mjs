// Setup, against a real server on temporary repos: GET /api/setup, preview and save of config.yml, the agents and
// skills sections, the version contract and the guardrails. The workflow, stage, draft, rules and CI routes of 2.x are gone.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { BIN, CLI_ROOT, makeRepo, removeDir, run, runInit, stage, storeOf } from '../helpers.mjs';
import { api, startUi } from './helpers.mjs';
import { INTERFACE } from '../../src/interface.mjs';
import { parseYaml } from '../../templates/shipline/bin/lib.mjs';
import { HOOK_NODE } from '../helpers.mjs';

const sha256 = (t) => crypto.createHash('sha256').update(t).digest('hex');
const clone = (v) => JSON.parse(JSON.stringify(v));

let dir;
let ui;
const extra = []; // other repos/servers to clean up

const read = (rel) => readFileSync(path.join(dir, rel), 'utf8');
const write = (rel, text) => writeFileSync(path.join(dir, rel), text);
const getSetup = async (u = ui) => {
  const r = await api(u, 'GET', '/api/setup');
  assert.equal(r.status, 200, r.text);
  return r.json;
};
const asSave = (f) => ({ kind: f.kind, model: f.model, baseHash: f.hash });
const save = (files, u = ui) => api(u, 'POST', '/api/setup/save', { body: { files } });
const preview = (files, u = ui) => api(u, 'POST', '/api/setup/preview', { body: { files } });

function snapshot(root) {
  const out = {};
  const walk = (rel) => {
    for (const e of readdirSync(path.join(root, rel), { withFileTypes: true })) {
      const r = path.join(rel, e.name);
      if (e.name === '.state') continue;
      if (e.isDirectory()) walk(r);
      else out[r.split(path.sep).join('/')] = readFileSync(path.join(root, r), 'utf8'); // posix keys on every OS
    }
  };
  walk('.shipline');
  return out;
}

async function scratchRepo(prepare) {
  const d = makeRepo();
  if (prepare) prepare(d);
  const u = await startUi(d);
  extra.push({ dir: d, ui: u });
  return { dir: d, ui: u };
}

before(async () => {
  dir = makeRepo({ commitInit: true });
  ui = await startUi(dir);
});

after(async () => {
  for (const x of extra) {
    await x.ui.close();
    removeDir(x.dir);
  }
  if (ui) await ui.close();
  removeDir(dir);
});

describe('GET /api/setup', () => {
  test('returns config.yml with model, raw and hash, the agents, the skills and the VERSION hash; nothing about workflows, rules or CI', async () => {
    const s = await getSetup();
    assert.deepEqual(Object.keys(s).sort(), ['agents', 'config', 'skills', 'uiDetected', 'versionHash']);
    assert.equal(s.config.kind, 'config');
    assert.equal(s.config.raw, read('.shipline/config.yml'));
    assert.equal(s.config.hash, sha256(s.config.raw));
    for (const k of ['tracker', 'confirmations', 'fail_first', 'ci', 'setup', 'artifact_root']) assert.ok(!(k in s.config.model), k);
    // agents is { shipline: [{ name, installed, excluded, hash }], repo: [name] }; no UI here, so wireframe-proposer is left out.
    assert.deepEqual(s.agents.shipline.map((a) => a.name), ['planner', 'researcher', 'debugger', 'wireframe-proposer', 'plan-reviewer', 'qa-bug-hunter', 'builder', 'docs-writer', 'reviewer', 'security-reviewer']);
    for (const a of s.agents.shipline.filter((x) => x.name !== 'wireframe-proposer')) {
      assert.deepEqual(a, { name: a.name, installed: true, excluded: false, hash: sha256(read(`.claude/agents/${a.name}.md`)) });
    }
    assert.deepEqual(s.agents.shipline.find((a) => a.name === 'wireframe-proposer'), { name: 'wireframe-proposer', installed: false, excluded: true, hash: null });
    assert.deepEqual(s.agents.repo, []);
    assert.deepEqual(s.skills, { repo: [], selected: [] });
    assert.equal(s.uiDetected, false);
    assert.equal(s.versionHash, sha256(read('.shipline/bin/VERSION')));
  });

  test('the routes of 2.x are gone: workflows, add-workflow, drafts, mark-done and the CI check answer 404', async () => {
    for (const [method, p, body] of [
      ['POST', '/api/setup/workflows', { action: 'create', id: 'x', name: 'X' }],
      ['POST', '/api/setup/add-workflow', { id: 'feature', ui: true }],
      ['POST', '/api/setup/ci', { install: true }],
      ['POST', '/api/setup/mark-done'],
      ['GET', '/api/setup/drafts'],
      ['POST', '/api/setup/drafts/feature/save', {}],
    ]) {
      const r = await api(ui, method, p, body ? { body } : {});
      assert.equal(r.status, 404, `${method} ${p}: ${r.text}`);
    }
  });
});

describe('saving', () => {
  test('saving config.yml unchanged leaves its bytes unchanged', async () => {
    const before = snapshot(dir);
    const s = await getSetup();
    const files = [asSave(s.config)];
    const p = await preview(files);
    assert.equal(p.status, 200, p.text);
    for (const f of p.json.files) {
      assert.deepEqual(f.diff, [], f.kind);
      assert.deepEqual(f.removedComments, [], f.kind);
      assert.deepEqual(f.errors, [], f.kind);
    }
    assert.equal(p.json.impact, undefined);
    const r = await save(files);
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(snapshot(dir), before);
  });

  test('an edit is saved in place, comments kept, and a save logs the hashes before and after', async () => {
    const s = await getSetup();
    const cfg = clone(s.config.model);
    cfg.stale_task_days = 30;
    cfg.commands.test = 'pnpm test';
    const r = await save([{ kind: 'config', model: cfg, baseHash: s.config.hash }]);
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json.written, [{ kind: 'config', hash: sha256(read('.shipline/config.yml')) }]);
    assert.match(read('.shipline/config.yml'), /^stale_task_days: 30$/m);
    assert.match(read('.shipline/config.yml'), /^ {2}test: pnpm test$/m);
    assert.match(read('.shipline/config.yml'), /^# Session start lists tasks idle/m);
    const log = readFileSync(path.join(storeOf(dir), 'ui', 'ui.log'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    const entry = log.filter((e) => e.event === 'save').pop();
    assert.equal(entry.file, path.join('.shipline', 'config.yml'));
    assert.equal(entry.hashAfter, sha256(read('.shipline/config.yml')));
    assert.match(entry.hashBefore, /^[0-9a-f]{64}$/);
    // The hooks read it: the next `stage.mjs check` runs the command saved here.
    assert.match(stage(dir, ['start', '--title', 'After save'], 's-save').stdout, /Started feat task/);
  });

  test('unknown keys survive a save, and so do the keys of Shipline 2.x', async () => {
    const s = await getSetup();
    const cfg = clone(s.config.model);
    cfg.team_owner = 'platform';
    cfg.commands.typecheck = 'pnpm tsc';
    cfg.tracker = 'jira';
    const r = await save([{ kind: 'config', model: cfg, baseHash: s.config.hash }]);
    assert.equal(r.status, 200, r.text);
    const s2 = await getSetup();
    const m2 = clone(s2.config.model);
    m2.branch_pattern = '{type}/{slug}';
    assert.equal((await save([{ kind: 'config', model: m2, baseHash: s2.config.hash }])).status, 200);
    const s3 = await getSetup();
    assert.equal(s3.config.model.team_owner, 'platform');
    assert.equal(s3.config.model.commands.typecheck, 'pnpm tsc');
    assert.equal(s3.config.model.tracker, 'jira');
    assert.match(read('.shipline/config.yml'), /\n {2}typecheck: pnpm tsc\n\n# Where a task's plan[^]*?\n# plans_dir: docs\/plans\n\n# Optional[^\n]*\nskills: \[\]\n\n# The flow of a task[^]*?\nsteps:\n[^]*?\n {2}custom: \[\]\n\n# Guardrails:[^]*\nprotected_paths:\n {2}- migrations\/\*\*\n[^]*\n {2}- composer\.lock\n\n# `stage\.mjs check`[^]*\nscope_check:\n {2}enabled: true\n {2}sensitive_extra: \[\]\n\n# Session start[^\n]*\nstale_task_days: [0-9]+\n\n# Optional\. Show only[^\n]*\n# jira_project: PROJ\n\n(?:team_owner: platform\ntracker: jira|tracker: jira\nteam_owner: platform)\n$/);
    assert.equal(s3.config.model.branch_pattern, '{type}/{slug}');
  });

  test('jira_project round-trips through Setup: validated as a Jira key, written after the commented example, and removable', async () => {
    const s = await getSetup();
    const bad = clone(s.config.model);
    bad.jira_project = 'proj-1';
    const refused = await save([{ kind: 'config', model: bad, baseHash: s.config.hash }]);
    assert.equal(refused.status, 400, refused.text);
    assert.match(refused.text, /jira_project/);

    const cfg = clone(s.config.model);
    cfg.jira_project = 'PROJ';
    const r = await save([{ kind: 'config', model: cfg, baseHash: s.config.hash }]);
    assert.equal(r.status, 200, r.text);
    assert.match(read('.shipline/config.yml'), /^# jira_project: PROJ$/m, 'the commented example stays');
    assert.match(read('.shipline/config.yml'), /^jira_project: PROJ$/m);
    const s2 = await getSetup();
    assert.equal(s2.config.model.jira_project, 'PROJ');

    const cleared = clone(s2.config.model);
    delete cleared.jira_project;
    assert.equal((await save([{ kind: 'config', model: cleared, baseHash: s2.config.hash }])).status, 200);
    assert.doesNotMatch(read('.shipline/config.yml'), /^jira_project:/m);
    assert.equal((await getSetup()).config.model.jira_project, undefined);
  });

  test('a file changed on disk gives 409 changed, and nothing is written', async () => {
    const s = await getSetup();
    const cfg = clone(s.config.model);
    cfg.commands.test = 'pnpm vitest';
    const handEdited = read('.shipline/config.yml') + '# hand edit\n';
    write('.shipline/config.yml', handEdited);
    const r = await save([{ kind: 'config', model: cfg, baseHash: s.config.hash }]);
    assert.equal(r.status, 409, r.text);
    assert.equal(r.json.error.code, 'changed');
    assert.equal(read('.shipline/config.yml'), handEdited);
  });

  test('baseHash: null for the existing file gives 409 (exists)', async () => {
    const s = await getSetup();
    const before = read('.shipline/config.yml');
    const r = await save([{ kind: 'config', model: s.config.model, baseHash: null }]);
    assert.equal(r.status, 409, r.text);
    assert.equal(r.json.error.code, 'exists');
    assert.equal(read('.shipline/config.yml'), before);
  });

  test('an invalid model sent straight to save gives 400 with the error list; the same in a preview is a list of errors', async () => {
    const s = await getSetup();
    const before = read('.shipline/config.yml');
    const bad = { ...clone(s.config.model), branch_pattern: '{key}', commands: 'pnpm test' };
    const r = await save([{ kind: 'config', model: bad, baseHash: s.config.hash }]);
    assert.equal(r.status, 400);
    assert.equal(r.json.error.code, 'invalid');
    assert.deepEqual(r.json.error.details.map((d) => `${d.kind}:${d.path}`).sort(), ['config:branch_pattern', 'config:commands']);
    assert.equal(read('.shipline/config.yml'), before);
    const p = await preview([{ kind: 'config', model: bad, baseHash: s.config.hash }]);
    assert.equal(p.status, 200);
    assert.equal(p.json.files[0].errors.length, 2);
  });

  test('a model the writer cannot read back gives 400 round-trip', async () => {
    const s = await getSetup();
    const model = clone(s.config.model);
    model['bad key'] = 1;
    const r = await save([{ kind: 'config', model, baseHash: s.config.hash }]);
    assert.equal(r.status, 400);
    assert.equal(r.json.error.code, 'round-trip');
  });

  test('only config.yml is a target: workflow, rules and file kinds give 400 bad-target', async () => {
    const guard = read('.shipline/bin/guard.mjs');
    const cases = [
      { kind: 'rules', id: 'plan', text: 'pwned', baseHash: null },
      { kind: 'workflow', id: 'feature', model: { id: 'feature', stages: [] }, baseHash: null },
      { kind: 'workflow', id: '../../bin/guard', model: { id: 'x', stages: [] }, baseHash: sha256(guard) },
      { kind: 'file', id: 'x', text: 'x', baseHash: null },
    ];
    for (const entry of cases) {
      for (const send of [save, preview]) {
        const r = await send([entry]);
        assert.equal(r.status, 400, `${JSON.stringify(entry)}: ${r.text}`);
        assert.equal(r.json.error.code, 'bad-target');
      }
    }
    assert.equal(read('.shipline/bin/guard.mjs'), guard);
    assert.ok(!existsSync(path.join(dir, '.shipline/workflows')) && !existsSync(path.join(dir, '.shipline/rules')));
  });

  test('a request body over 1 MB gives 413', async () => {
    const r = await save([{ kind: 'config', model: { x: 'x'.repeat(1024 * 1024 + 1) }, baseHash: null }]);
    assert.equal(r.status, 413);
    assert.equal(r.json.error.code, 'too-large');
  });
});

describe('preview', () => {
  test('a team comment in config.yml is shown as removed', async () => {
    const cfgText = read('.shipline/config.yml');
    write('.shipline/config.yml', cfgText.replace('stale_task_days: 14', 'stale_task_days: 14 # cloud instance').replace('stale_task_days: 30', 'stale_task_days: 30 # cloud instance'));
    try {
      const s = await getSetup();
      const r = await preview([{ kind: 'config', model: s.config.model, baseHash: s.config.hash }]);
      assert.ok(r.json.files[0].removedComments.includes('# cloud instance'), JSON.stringify(r.json.files[0].removedComments));
      const dels = r.json.files[0].diff.flatMap((h) => h.lines).filter((l) => l.type === 'del');
      assert.ok(dels.length >= 1);
      assert.ok(!existsSync(path.join(dir, '.shipline/.state')));
    } finally {
      write('.shipline/config.yml', cfgText);
    }
  });
});

describe('agents and skills (prepublish plan, Setup -> Agents & skills)', () => {
  const AGENT = (n) => `.claude/agents/${n}.md`;
  const template = (n) => readFileSync(path.join(CLI_ROOT, 'templates', 'claude', 'agents', `${n}.md`), 'utf8');
  const agentsPost = (x, body, { preview = false } = {}) => api(x.ui, 'POST', `/api/setup/agents${preview ? '?preview=1' : ''}`, { body });
  const versionOf = (x) => JSON.parse(readFileSync(path.join(x.dir, '.shipline/bin/VERSION'), 'utf8'));
  const xread = (x, rel) => readFileSync(path.join(x.dir, rel), 'utf8');
  const xexists = (x, rel) => existsSync(path.join(x.dir, rel));
  // The base hashes the page would send: the agent file hashes from GET /api/setup (null = must not exist).
  async function bases(x, names) {
    const s = await getSetup(x.ui);
    const baseHashes = {};
    for (const n of names) baseHashes[AGENT(n)] = s.agents.shipline.find((a) => a.name === n).hash;
    return { baseHashes, baseVersionHash: s.versionHash };
  }

  // A repo whose team had its own planner.md before `init` (a "keep yours" clash), plus its own agent and skill.
  async function teamRepo() {
    const d = makeRepo({ init: false });
    mkdirSync(path.join(d, '.claude/agents'), { recursive: true });
    writeFileSync(path.join(d, AGENT('planner')), '# Our planner\n');
    writeFileSync(path.join(d, AGENT('mine')), '# Our own agent\n');
    mkdirSync(path.join(d, '.claude/skills/deploy'), { recursive: true });
    writeFileSync(path.join(d, '.claude/skills/deploy/SKILL.md'), '# Deploy\n');
    const r = runInit(d);
    assert.equal(r.code, 0, r.stderr);
    const u = await startUi(d);
    extra.push({ dir: d, ui: u });
    return { dir: d, ui: u };
  }

  test('GET /api/setup: a kept clash is excluded, agents.repo lists only non-Shipline names, skills.repo skips shipline-*', async () => {
    const x = await teamRepo();
    const s = await getSetup(x.ui);
    assert.deepEqual(s.agents.shipline.find((a) => a.name === 'planner'), { name: 'planner', installed: true, excluded: true, hash: sha256('# Our planner\n') });
    assert.deepEqual(s.agents.repo, ['mine']);
    assert.deepEqual(s.skills, { repo: ['deploy'], selected: [] });
  });

  test('skills saved through POST /api/setup/save: a missing skill folder is a warning, not an error', async () => {
    const x = await teamRepo();
    const s = await getSetup(x.ui);
    const model = clone(s.config.model);
    model.skills = ['deploy', 'gone'];
    const p = await preview([{ kind: 'config', model, baseHash: s.config.hash }], x.ui);
    assert.equal(p.status, 200, p.text);
    assert.deepEqual(p.json.files[0].errors, []);
    const r = await save([{ kind: 'config', model, baseHash: s.config.hash }], x.ui);
    assert.equal(r.status, 200, r.text);
    assert.match(xread(x, '.shipline/config.yml'), /^skills: \[deploy, gone\]$/m);
    assert.deepEqual((await getSetup(x.ui)).skills, { repo: ['deploy'], selected: ['deploy', 'gone'] });
    const bad = clone(model);
    bad.skills = ['../x'];
    const r2 = await save([{ kind: 'config', model: bad, baseHash: (await getSetup(x.ui)).config.hash }], x.ui);
    assert.equal(r2.status, 400);
    assert.equal(r2.json.error.details[0].path, 'skills[0]');
  });

  test('preview of a removal: text null, every line deleted, VERSION before/after; nothing written', async () => {
    const x = await scratchRepo();
    const before = snapshot(x.dir);
    const agentBefore = xread(x, AGENT('reviewer'));
    const p = await agentsPost(x, { remove: ['reviewer'] }, { preview: true });
    assert.equal(p.status, 200, p.text);
    assert.equal(p.json.files.length, 1);
    const f = p.json.files[0];
    assert.equal(f.kind, 'agent');
    assert.equal(f.id, 'reviewer');
    assert.equal(f.text, null);
    assert.deepEqual(f.errors, []);
    assert.deepEqual(f.removedComments, []);
    const lines = f.diff.flatMap((h) => h.lines);
    assert.ok(lines.length > 0 && lines.every((l) => l.type === 'del'), JSON.stringify(lines.slice(0, 3)));
    assert.equal(f.notes, undefined, 'no workflow stage uses an agent any more, so there is no note');
    assert.deepEqual(p.json.version.before.excluded, [AGENT('wireframe-proposer')]);
    assert.deepEqual(p.json.version.after.excluded, [AGENT('reviewer'), AGENT('wireframe-proposer')]);
    assert.ok(AGENT('reviewer') in p.json.version.before.files);
    assert.ok(!(AGENT('reviewer') in p.json.version.after.files));
    assert.deepEqual(snapshot(x.dir), before);
    assert.equal(xread(x, AGENT('reviewer')), agentBefore);
  });

  test('apply remove, then add back: files and VERSION (files, excluded) follow, VERSION last', async () => {
    const x = await scratchRepo();
    const r = await agentsPost(x, { remove: ['qa-bug-hunter', 'reviewer'], ...(await bases(x, ['qa-bug-hunter', 'reviewer'])) });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json, {
      written: [
        { kind: 'agent', id: 'qa-bug-hunter', action: 'delete' },
        { kind: 'agent', id: 'reviewer', action: 'delete' },
      ],
    });
    assert.ok(!xexists(x, AGENT('qa-bug-hunter')));
    assert.ok(!xexists(x, AGENT('reviewer')));
    let v = versionOf(x);
    assert.deepEqual(v.excluded, [AGENT('qa-bug-hunter'), AGENT('reviewer'), AGENT('wireframe-proposer')]);
    assert.ok(!(AGENT('reviewer') in v.files));
    assert.equal(v.interface, INTERFACE);
    assert.equal(INTERFACE, 3);
    let s = await getSetup(x.ui);
    assert.deepEqual(s.agents.shipline.find((a) => a.name === 'reviewer'), { name: 'reviewer', installed: false, excluded: true, hash: null });
    assert.equal(s.versionHash, sha256(xread(x, '.shipline/bin/VERSION')));

    // Add reviewer back (baseHashes null: the file must not exist).
    const add = await agentsPost(x, { add: ['reviewer'], ...(await bases(x, ['reviewer'])) });
    assert.equal(add.status, 200, add.text);
    assert.deepEqual(add.json, { written: [{ kind: 'agent', id: 'reviewer', action: 'write' }] });
    assert.equal(xread(x, AGENT('reviewer')), template('reviewer'));
    v = versionOf(x);
    assert.deepEqual(v.excluded, [AGENT('qa-bug-hunter'), AGENT('wireframe-proposer')]);
    assert.equal(v.files[AGENT('reviewer')], sha256(template('reviewer')));
    s = await getSetup(x.ui);
    assert.deepEqual(s.agents.shipline.find((a) => a.name === 'reviewer'), { name: 'reviewer', installed: true, excluded: false, hash: sha256(template('reviewer')) });
    const log = readFileSync(path.join(storeOf(x.dir), 'ui', 'ui.log'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    assert.ok(log.some((e) => e.event === 'agents' && e.id === 'reviewer' && e.action === 'write' && e.hashBefore === null));
  });

  test('wireframe-proposer can be added from Setup when the repo has a UI later', async () => {
    const x = await scratchRepo();
    const add = await agentsPost(x, { add: ['wireframe-proposer'], ...(await bases(x, ['wireframe-proposer'])) });
    assert.equal(add.status, 200, add.text);
    assert.equal(xread(x, AGENT('wireframe-proposer')), template('wireframe-proposer'));
    assert.deepEqual(versionOf(x).excluded, []);
  });

  test('adding an agent that is already installed (and not excluded) changes nothing', async () => {
    const x = await scratchRepo();
    const before = snapshot(x.dir);
    const p = await agentsPost(x, { add: ['builder'] }, { preview: true });
    assert.equal(p.status, 200, p.text);
    assert.deepEqual(p.json.files, []);
    const r = await agentsPost(x, { add: ['builder'], ...(await bases(x, [])) });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json.written, []);
    // VERSION may be rewritten (keys sorted, as upgrade writes them), but its content is the same.
    const { ['.shipline/bin/VERSION']: vBefore, ...restBefore } = before;
    const { ['.shipline/bin/VERSION']: vAfter, ...restAfter } = snapshot(x.dir);
    assert.deepEqual(restAfter, restBefore);
    assert.deepEqual(JSON.parse(vAfter), JSON.parse(vBefore));
  });

  test('every affected path needs a baseHashes entry (400), and nothing is written', async () => {
    const x = await scratchRepo();
    const { baseVersionHash } = await bases(x, []);
    for (const body of [
      { remove: ['reviewer'], baseVersionHash, baseHashes: {} },
      { remove: ['reviewer'], baseVersionHash },
      { remove: ['reviewer'], baseHashes: { [AGENT('reviewer')]: sha256(xread(x, AGENT('reviewer'))) } },
    ]) {
      const r = await agentsPost(x, body);
      assert.equal(r.status, 400, `${JSON.stringify(body)}: ${r.text}`);
    }
    assert.ok(xexists(x, AGENT('reviewer')));
    assert.deepEqual(versionOf(x).excluded, [AGENT('wireframe-proposer')]);
  });

  test('409 changed: a stale VERSION hash or a changed agent file, with the paths; nothing is written', async () => {
    const x = await scratchRepo();
    const b = await bases(x, ['reviewer', 'builder']);
    // Someone edits builder.md and VERSION after the page loaded.
    writeFileSync(path.join(x.dir, AGENT('builder')), xread(x, AGENT('builder')) + '\nhand edit\n');
    const v = versionOf(x);
    v.note = 'touched';
    writeFileSync(path.join(x.dir, '.shipline/bin/VERSION'), JSON.stringify(v, null, 2) + '\n');
    const before = snapshot(x.dir);
    const reviewerText = xread(x, AGENT('reviewer'));
    const builder = xread(x, AGENT('builder'));
    const r = await agentsPost(x, { remove: ['reviewer', 'builder'], ...b });
    assert.equal(r.status, 409, r.text);
    assert.equal(r.json.error.code, 'changed');
    assert.deepEqual(r.json.error.details.paths.sort(), ['.claude/agents/builder.md', '.shipline/bin/VERSION']);
    assert.deepEqual(snapshot(x.dir), before);
    assert.equal(xread(x, AGENT('reviewer')), reviewerText);
    assert.equal(xread(x, AGENT('builder')), builder);
    // A file that appeared where null ("must not exist") was sent is a change too.
    const y = await scratchRepo();
    await agentsPost(y, { remove: ['reviewer'], ...(await bases(y, ['reviewer'])) });
    const nb = await bases(y, ['reviewer']);
    assert.equal(nb.baseHashes[AGENT('reviewer')], null);
    writeFileSync(path.join(y.dir, AGENT('reviewer')), '# appeared\n');
    const r2 = await agentsPost(y, { add: ['reviewer'], ...nb });
    assert.equal(r2.status, 409, r2.text);
    assert.deepEqual(r2.json.error.details.paths, ['.claude/agents/reviewer.md']);
    assert.equal(xread(y, AGENT('reviewer')), '# appeared\n');
  });

  test('remove on the team\'s own (kept) agent is 400 not-shipline and leaves the file', async () => {
    const x = await teamRepo();
    const before = snapshot(x.dir);
    for (const preview of [true, false]) {
      const r = await agentsPost(x, { remove: ['planner'], ...(await bases(x, ['planner'])) }, { preview });
      assert.equal(r.status, 400, r.text);
      assert.equal(r.json.error.code, 'not-shipline');
      assert.equal(r.json.error.details.path, '.claude/agents/planner.md');
    }
    assert.equal(xread(x, AGENT('planner')), '# Our planner\n');
    assert.deepEqual(snapshot(x.dir), before);
  });

  test('add on the team\'s own agent: the preview is a normal diff; apply replaces the file and moves the path from excluded to files', async () => {
    const x = await teamRepo();
    assert.deepEqual(versionOf(x).excluded, [AGENT('planner'), AGENT('wireframe-proposer')]);
    const p = await agentsPost(x, { add: ['planner'] }, { preview: true });
    assert.equal(p.status, 200, p.text);
    const f = p.json.files[0];
    assert.equal(f.id, 'planner');
    assert.equal(f.text, template('planner'));
    const lines = f.diff.flatMap((h) => h.lines);
    assert.ok(lines.some((l) => l.type === 'del' && l.text === '# Our planner'));
    assert.ok(lines.some((l) => l.type === 'add'));
    const r = await agentsPost(x, { add: ['planner'], ...(await bases(x, ['planner'])) });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json.written, [{ kind: 'agent', id: 'planner', action: 'write' }]);
    assert.equal(xread(x, AGENT('planner')), template('planner'));
    const v = versionOf(x);
    assert.deepEqual(v.excluded, [AGENT('wireframe-proposer')]);
    assert.equal(v.files[AGENT('planner')], sha256(template('planner')));
    assert.equal(xread(x, AGENT('mine')), '# Our own agent\n', 'the team\'s other agent is untouched');
  });

  test('bad requests give 400: unknown names, nothing to do, the same name in add and remove', async () => {
    const x = await scratchRepo();
    const b = await bases(x, ['builder']);
    const cases = [
      [{ add: ['ghost'], ...b }, 'bad-target'],
      [{ remove: ['../../.shipline/bin/guard'], ...b }, 'bad-target'],
      [{ remove: ['mine'], ...b }, 'bad-target'],
      [{ add: 'builder', ...b }, null],
      [{ ...b }, null],
      [{ add: ['builder'], remove: ['builder'], ...b }, null],
    ];
    for (const [body, code] of cases) {
      const r = await agentsPost(x, body);
      assert.equal(r.status, 400, `${JSON.stringify(body)}: ${r.text}`);
      if (code) assert.equal(r.json.error.code, code, JSON.stringify(body));
    }
    assert.ok(xexists(x, '.shipline/bin/guard.mjs'));
  });

  test('a "repo newer" VERSION refuses it with 409 (the repo is not served)', async () => {
    const x = await scratchRepo((d) => writeFileSync(path.join(d, '.shipline/bin/VERSION'), '{"package":"9.9.9","interface":99}\n'));
    const r = await agentsPost(x, { remove: ['reviewer'], baseVersionHash: 'x', baseHashes: {} });
    assert.equal(r.status, 409, r.text);
    assert.equal(r.json.error.code, 'repo-newer');
    assert.ok(xexists(x, AGENT('reviewer')));
  });
});

describe('interchangeability', () => {
  test('a hand edit, then a UI save, then a hand edit loses no fields', async () => {
    // 1. Hand edit, as /shipline-setup would make it.
    write('.shipline/config.yml', read('.shipline/config.yml').replace('skills: []', "skills: []\nowner: 'qa-team'"));
    // 2. UI save of another field.
    const s = await getSetup();
    const model = clone(s.config.model);
    model.branch_pattern = '{type}/{key}-{slug}-x';
    const r = await save([{ kind: 'config', model, baseHash: s.config.hash }]);
    assert.equal(r.status, 200, r.text);
    const saved = read('.shipline/config.yml');
    assert.match(saved, /^owner: 'qa-team'$/m, 'the hand-written quoting is kept');
    // 3. Another hand edit.
    write('.shipline/config.yml', saved.replace('skills: []', 'labels: [bug, triage]\nskills: []'));
    const s2 = await getSetup();
    assert.equal(s2.config.model.branch_pattern, '{type}/{key}-{slug}-x');
    assert.equal(s2.config.model.owner, 'qa-team');
    assert.deepEqual(s2.config.model.labels, ['bug', 'triage']);
    // The hooks still read it.
    assert.match(stage(dir, ['start', '--title', 'Interchange'], 's-ic').stdout, /Suggested branch: feat\/interchange-x/);
  });
});

describe('version contract', () => {
  // One-server UI: a repo set up with a newer Shipline is listed with a restart card and its per-repo routes answer
  // 409 repo-newer; nothing is written and other repos keep working.
  test('a "repo newer" VERSION is listed with the restart card; every per-repo route answers 409 repo-newer', async () => {
    const x = await scratchRepo((d) => writeFileSync(path.join(d, '.shipline/bin/VERSION'), '{"package":"9.9.9","interface":99}\n'));
    const message = 'This repo was set up with Shipline 9.9.9, newer than this app. Update the Shipline app.';
    const listed = (await api(x.ui, 'GET', '/api/projects')).json.find((p) => p.id === x.ui.repoId);
    assert.equal(listed.state, 'repo-newer');
    assert.equal(listed.message, message);
    const before = snapshot(x.dir);
    for (const [method, p, body] of [
      ['GET', '/api/status'],
      ['GET', '/api/setup'],
      ['GET', '/api/tasks'],
      ['POST', '/api/setup/save', { files: [] }],
      ['POST', '/api/setup/agents', { add: ['builder'], baseVersionHash: 'x', baseHashes: {} }],
    ]) {
      const r = await api(x.ui, method, p, body ? { body } : {});
      assert.equal(r.status, 409, `${method} ${p}: ${r.text}`);
      assert.equal(r.json.error.code, 'repo-newer');
      assert.equal(r.json.error.message, message);
    }
    assert.deepEqual(snapshot(x.dir), before);
  });

  // 1.0 plan, follow-up: a repo set up before 1.0 (a VERSION package below 1.0.0, or no or an unreadable VERSION) gets
  // the same guidance as `upgrade`'s refusal, and saves are refused as for a newer repo. Tasks stays readable.
  for (const [label, prepare, shown] of [
    ['VERSION 0.14.0 (interface 7)', (d) => writeFileSync(path.join(d, '.shipline/bin/VERSION'), '{"package":"0.14.0","interface":7}\n'), '0.14.0'],
    ['VERSION 0.6.0 (interface 2)', (d) => writeFileSync(path.join(d, '.shipline/bin/VERSION'), '{"package":"0.6.0","interface":2}\n'), '0.6.0'],
    ['no VERSION', (d) => rmSync(path.join(d, '.shipline/bin/VERSION')), 'unknown version'],
    ['an unreadable VERSION', (d) => writeFileSync(path.join(d, '.shipline/bin/VERSION'), 'not json\n'), 'unknown version'],
  ]) {
    test(`a pre-1.0 repo (${label}): listed with the update-the-workflow card, every per-repo route answers 409 repo-too-old`, async () => {
      const x = await scratchRepo(prepare);
      const message = `This repo was set up with a pre-1.0 Shipline (${shown}). Choose Update workflow… on All projects in the Shipline app; task data in ~/.shipline is kept.`;
      const listed = (await api(x.ui, 'GET', '/api/projects')).json.find((p) => p.id === x.ui.repoId);
      assert.equal(listed.state, 'pre-1.0');
      assert.equal(listed.message, message);
      const before = snapshot(x.dir);
      for (const [method, p, body] of [
        ['GET', '/api/tasks'],
        ['POST', '/api/setup/save', { files: [] }],
        ['POST', '/api/setup/agents', { add: ['builder'], baseVersionHash: 'x', baseHashes: {} }],
      ]) {
        const r = await api(x.ui, method, p, body ? { body } : {});
        assert.equal(r.status, 409, `${method} ${p}: ${r.text}`);
        assert.equal(r.json.error.code, 'repo-too-old');
        assert.equal(r.json.error.message, message);
      }
      assert.deepEqual(snapshot(x.dir), before);
    });
  }

  test('the pre-1.0 message is the one `upgrade` refuses with', async () => {
    const { preOneMessage } = await import('../../src/interface.mjs');
    const x = await scratchRepo((d) => writeFileSync(path.join(d, '.shipline/bin/VERSION'), '{"package":"0.13.0","interface":6}\n'));
    const r = run(process.execPath, [BIN, 'upgrade', '--dir', x.dir, '--yes'], { cwd: x.dir });
    assert.equal(r.code, 1);
    const listed = (await api(x.ui, 'GET', '/api/projects')).json.find((p) => p.id === x.ui.repoId);
    assert.equal(r.stderr, `shipline: ${listed.message} Nothing was changed.\n`);
    assert.equal(listed.message, preOneMessage({ package: '0.13.0' }));
  });
});

describe('config.yml', () => {
  test("with a config.yml that doesn't parse, the server still starts and /api/tasks returns configError", async () => {
    const x = await scratchRepo((d) => writeFileSync(path.join(d, '.shipline/config.yml'), 'artifact_root: docs\n   bad: indent\n'));
    const t = await api(x.ui, 'GET', '/api/tasks');
    assert.equal(t.status, 200);
    assert.deepEqual(t.json.tasks, []);
    assert.match(t.json.configError, /unexpected indentation/);
    const s = await getSetup(x.ui);
    assert.match(s.config.parseError, /unexpected indentation/);
    assert.equal(s.config.model, undefined);
  });

  test('an interface-3 repo always scans the store: an artifact_root saved into config.yml changes nothing', async () => {
    const x = await scratchRepo();
    const tasks = path.join(storeOf(x.dir), 'tasks');
    assert.equal(stage(x.dir, ['start', '--title', 'Old place'], 'a').code, 0);
    let t = await api(x.ui, 'GET', '/api/tasks');
    assert.deepEqual(t.json.tasks.map((k) => k.dir), [path.join(tasks, 'old-place')]);
    const s = await getSetup(x.ui);
    const model = clone(s.config.model);
    model.artifact_root = 'work/tasks';
    const r = await save([{ kind: 'config', model, baseHash: s.config.hash }], x.ui);
    assert.equal(r.status, 200, r.text);
    assert.equal(stage(x.dir, ['start', '--title', 'New place'], 'b').code, 0);
    t = await api(x.ui, 'GET', '/api/tasks');
    assert.deepEqual(t.json.tasks.map((k) => k.dir).sort(), [path.join(tasks, 'new-place'), path.join(tasks, 'old-place')]);
    assert.ok(!existsSync(path.join(x.dir, 'work')));
  });
});

describe('guardrails', () => {
  let x;
  const xread = (rel) => readFileSync(path.join(x.dir, rel), 'utf8');
  const guard = (command) => {
    const r = spawnGuard(x.dir, { session_id: 'gr', cwd: x.dir, tool_name: 'Bash', tool_input: { command } });
    return r.stdout ? JSON.parse(r.stdout) : null;
  };
  before(async () => {
    x = await scratchRepo();
  });

  test('GET /api/setup returns the guardrail keys in the config model', async () => {
    const s = await getSetup(x.ui);
    assert.equal(s.config.model.rails.force_push_default, 'deny');
    assert.deepEqual(s.config.model.rails_commands, { deploy: [], migrate: [], install_packages: [] });
    assert.ok(s.config.model.protected_paths.includes('migrations/**'));
    assert.deepEqual(s.config.model.scope_check, { enabled: true, sensitive_extra: [] });
  });

  test('rails, protected_paths, rails_commands and scope_check survive a save; comments and quoting are kept; the guard reads them', async () => {
    const s = await getSetup(x.ui);
    const cfg = clone(s.config.model);
    cfg.rails.deploy = 'deny';
    cfg.rails.print_credentials = 'off';
    cfg.protected_paths = [...cfg.protected_paths, 'secrets/**'];
    cfg.rails_commands.deploy = ['make ship'];
    cfg.scope_check = { enabled: false, sensitive_extra: ['config/**'] };
    const p = await preview([{ kind: 'config', model: cfg, baseHash: s.config.hash }], x.ui);
    assert.equal(p.status, 200, p.text);
    assert.deepEqual(p.json.files[0].errors, []);
    const r = await save([{ kind: 'config', model: cfg, baseHash: s.config.hash }], x.ui);
    assert.equal(r.status, 200, r.text);
    const text = xread('.shipline/config.yml');
    const back = parseYaml(text);
    assert.deepEqual(back.rails, cfg.rails);
    assert.deepEqual(back.protected_paths, cfg.protected_paths);
    assert.deepEqual(back.rails_commands, cfg.rails_commands);
    assert.deepEqual(back.scope_check, cfg.scope_check);
    assert.match(text, /^ {2}# kubectl apply[^\n]*\n {2}deploy: deny$/m);
    assert.match(text, /^ {2}- '\*\*\/\*\.tf'$/m);
    assert.match(text, /^ {2}- secrets\/\*\*$/m);
    // The hooks: deploy now denied, printing credentials allowed, make ship counts as a deploy.
    assert.equal(guard('fly deploy').hookSpecificOutput.permissionDecision, 'deny');
    assert.equal(guard('make ship').hookSpecificOutput.permissionDecision, 'deny');
    assert.equal(guard('cat .env'), null);
    // A no-edit save of the saved file gives its exact bytes.
    const s2 = await getSetup(x.ui);
    assert.equal((await save([{ kind: 'config', model: clone(s2.config.model), baseHash: s2.config.hash }], x.ui)).status, 200);
    assert.equal(xread('.shipline/config.yml'), text);
  });

  test('invalid guardrail values are refused (400) and nothing is written; an unknown rail value only warns', async () => {
    const s = await getSetup(x.ui);
    const before = xread('.shipline/config.yml');
    for (const [patch, p] of [
      [{ rails: ['deploy'] }, 'rails'],
      [{ protected_paths: ['ok/**', ''] }, 'protected_paths[1]'],
      [{ scope_check: { enabled: 'yes', sensitive_extra: [] } }, 'scope_check.enabled'],
      [{ rails_commands: { deploy: 'make ship', migrate: [] } }, 'rails_commands.deploy'],
    ]) {
      const r = await save([{ kind: 'config', model: { ...clone(s.config.model), ...patch }, baseHash: s.config.hash }], x.ui);
      assert.equal(r.status, 400, `${JSON.stringify(patch)}: ${r.text}`);
      assert.ok(r.json.error.details.some((d) => d.path === p), r.text);
      assert.equal(xread('.shipline/config.yml'), before);
    }
    const cfg = clone(s.config.model);
    cfg.rails.deploy = 'sometimes';
    const p = await preview([{ kind: 'config', model: cfg, baseHash: s.config.hash }], x.ui);
    assert.equal(p.status, 200, p.text);
    assert.deepEqual(p.json.files[0].errors.filter((e) => e.severity !== 'warning'), []);
  });

});

// Runs the repo's vendored guard with a hook payload.
function spawnGuard(root, payload) {
  return run(HOOK_NODE, [path.join(root, '.shipline', 'bin', 'guard.mjs')], { cwd: root, input: JSON.stringify(payload) });
}

// 4.0.0 plan A: the Allowed commands page (permissions.allow of .claude/settings.local.json).
describe('GET / DELETE /api/setup/allowed', () => {
  const localFile = () => path.join(dir, '.claude', 'settings.local.json');
  const writeLocal = (obj) => {
    mkdirSync(path.dirname(localFile()), { recursive: true });
    writeFileSync(localFile(), JSON.stringify(obj, null, 2) + '\n');
  };
  after(() => rmSync(localFile(), { force: true }));

  test('lists the rules, removes one, keeps the rest of the file; an unknown rule is removed false', async () => {
    const hooks = { Stop: [{ hooks: [{ type: 'command', command: 'true' }] }] };
    writeLocal({ hooks, permissions: { allow: ['Edit', 'Bash(git status:*)'] } });

    let r = await api(ui, 'GET', '/api/setup/allowed');
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json, { rules: ['Edit', 'Bash(git status:*)'], file: '.claude/settings.local.json' });

    r = await api(ui, 'DELETE', '/api/setup/allowed', { body: { rule: 'Edit' } });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json, { removed: true, rules: ['Bash(git status:*)'] });
    assert.deepEqual(JSON.parse(readFileSync(localFile(), 'utf8')), { hooks, permissions: { allow: ['Bash(git status:*)'] } });

    r = await api(ui, 'DELETE', '/api/setup/allowed', { body: { rule: 'Nope' } });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json, { removed: false, rules: ['Bash(git status:*)'] });
  });

  test('no file: an empty list; DELETE without a rule: 400; invalid JSON: 409 local-settings-invalid', async () => {
    rmSync(localFile(), { force: true });
    let r = await api(ui, 'GET', '/api/setup/allowed');
    assert.deepEqual(r.json.rules, []);

    r = await api(ui, 'DELETE', '/api/setup/allowed', { body: {} });
    assert.equal(r.status, 400, r.text);

    mkdirSync(path.dirname(localFile()), { recursive: true });
    writeFileSync(localFile(), '{ nope');
    r = await api(ui, 'GET', '/api/setup/allowed');
    assert.equal(r.status, 409, r.text);
    assert.equal(r.json.error.code, 'local-settings-invalid');
  });
});
