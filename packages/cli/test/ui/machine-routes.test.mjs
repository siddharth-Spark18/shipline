// The machine setup's server routes (src/ui/machine-routes.mjs): the global settings (config and rules), a machine project's
// commands and terminal toggle. The prerequisites check moved to /api/accounts (desktop only), so /api/prereqs is gone.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { IS_WIN, git, makeRepo, removeDir, tmpDir } from '../helpers.mjs';
import { api, startUi } from './helpers.mjs';

const sha256 = (t) => crypto.createHash('sha256').update(t).digest('hex');
const [major] = process.versions.node.split('.').map(Number);

describe('machine routes', { skip: IS_WIN ? 'macOS only' : major < 22 ? 'Node 22+' : false }, () => {
  let committed; // a repo with Shipline committed: the server's start folder
  let plain; // a git repo with no Shipline: opened with the machine setup
  let ui;
  let repoId;
  const savedEnv = {};

  before(async () => {
    // No developer-global git ignore, so the terminal toggle plans its exclude line.
    const scratch = tmpDir('shipline-mroutes-');
    committed = scratch;
    for (const [k, v] of Object.entries({ GIT_CONFIG_GLOBAL: path.join(scratch, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', XDG_CONFIG_HOME: path.join(scratch, 'xdg') })) {
      savedEnv[k] = process.env[k];
      process.env[k] = v;
    }
    writeFileSync(path.join(scratch, 'gitconfig'), '');
    removeDir(scratch);
    committed = makeRepo({ commitInit: true });
    plain = makeRepo({ init: false });
    writeFileSync(path.join(plain, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }));
    git(plain, 'add', '-A');
    git(plain, 'commit', '-q', '-m', 'pkg');
    ui = await startUi(committed);
    const r = await api(ui, 'POST', '/api/projects/open', { body: { dir: plain, mode: 'machine' } });
    assert.equal(r.status, 200, r.text);
    repoId = r.json.repoId;
  });
  after(async () => {
    if (ui) await ui.close();
    removeDir(committed);
    removeDir(plain);
    for (const [k, v] of Object.entries(savedEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  test('GET /api/prereqs is gone', async () => {
    assert.equal((await api(ui, 'GET', '/api/prereqs')).status, 404);
  });

  test('GET /api/machine/agents: Shipline\'s agents and skills with their descriptions, with no project needed', async () => {
    const r = await api(ui, 'GET', '/api/machine/agents');
    assert.equal(r.status, 200, r.text);
    const names = r.json.agents.map((a) => a.name);
    assert.deepEqual(names, ['planner', 'researcher', 'debugger', 'wireframe-proposer', 'plan-reviewer', 'qa-bug-hunter', 'builder', 'docs-writer', 'reviewer', 'security-reviewer']);
    for (const a of r.json.agents) assert.ok(a.description, `${a.name} has a description`);
    // The default model of each use of Shipline's agents: the Steps tab keeps no copy of the table.
    assert.deepEqual(r.json.modelDefaults, {
      plan: 'opus',
      research: 'sonnet',
      debug: 'sonnet',
      wireframes: 'sonnet',
      plan_review: 'opus',
      qa_write: 'opus',
      qa_match: 'sonnet',
      build: 'sonnet',
      docs: 'sonnet',
      qa_run: 'haiku',
      reviewer: 'opus',
      security_review: 'opus',
    });
    assert.ok(r.json.skills.some((s) => s.name === 'shipline-setup' && s.description));
  });

  test('GET /api/machine/agents also lists your own agents and skills (~/.claude) and each project\'s, without Shipline\'s own, symlinks out or big files', async () => {
    const outside = tmpDir('shipline-outside-');
    const personal = tmpDir('shipline-personal-');
    const saved = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = personal;
    try {
      const put = (file, text) => {
        mkdirSync(path.dirname(file), { recursive: true });
        writeFileSync(file, text);
      };
      // Personal: a same-named agent as Shipline's is listed too (the developer can pick either); a block description is joined.
      put(path.join(personal, 'agents', 'qa-bug-hunter.md'), '---\nname: qa-bug-hunter\ndescription: My own QA agent\n---\nbody\n');
      put(path.join(personal, 'agents', 'my-agent.md'), '---\nname: my-agent\ndescription: >\n  Does a thing\n  across two lines\n---\n');
      put(path.join(personal, 'agents', 'huge.md'), `---\ndescription: big\n---\n${'x'.repeat(300 * 1024)}`);
      put(path.join(personal, 'agents', 'not-an-agent.txt'), 'x');
      put(path.join(personal, 'agents', 'bad name.md'), '---\ndescription: x\n---\n');
      put(path.join(personal, 'agents', 'long.md'), `---\ndescription: ${'d'.repeat(500)}\n---\n`);
      put(path.join(personal, 'skills', 'house-style', 'SKILL.md'), '---\nname: house-style\ndescription: The house style\n---\n');
      mkdirSync(path.join(personal, 'skills', 'no-skill-file'), { recursive: true });
      // The project: its own, minus Shipline's agent files and shipline-* skills; an entry that resolves outside is skipped.
      put(path.join(plain, '.claude', 'agents', 'proj-agent.md'), '---\ndescription: Project agent\n---\n');
      put(path.join(plain, '.claude', 'agents', 'planner.md'), '---\ndescription: Shipline copy\n---\n');
      put(path.join(plain, '.claude', 'skills', 'proj-skill', 'SKILL.md'), '---\ndescription: Project skill\n---\n');
      put(path.join(plain, '.claude', 'skills', 'shipline-foo', 'SKILL.md'), '---\ndescription: x\n---\n');
      put(path.join(outside, 'evil.md'), '---\ndescription: outside\n---\n');
      put(path.join(outside, 'elsewhere', 'SKILL.md'), '---\ndescription: outside\n---\n');
      symlinkSync(path.join(outside, 'evil.md'), path.join(plain, '.claude', 'agents', 'evil.md'));
      symlinkSync(path.join(outside, 'elsewhere'), path.join(plain, '.claude', 'skills', 'elsewhere'));
      const r = await api(ui, 'GET', '/api/machine/agents');
      assert.equal(r.status, 200, r.text);
      const byName = (list) => Object.fromEntries(list.map((x) => [x.name, x.description]));
      const agents = byName(r.json.personal.agents);
      assert.deepEqual(Object.keys(agents).sort(), ['long', 'my-agent', 'qa-bug-hunter']);
      assert.equal(agents['qa-bug-hunter'], 'My own QA agent');
      assert.equal(agents['my-agent'], 'Does a thing across two lines');
      assert.equal(agents.long.length, 200);
      assert.deepEqual(byName(r.json.personal.skills), { 'house-style': 'The house style' });
      const proj = r.json.projects.find((x) => x.id === repoId);
      assert.ok(proj, 'the opened project is listed');
      assert.equal(proj.name, path.basename(plain));
      assert.deepEqual(byName(proj.agents), { 'proj-agent': 'Project agent' });
      assert.deepEqual(byName(proj.skills), { 'proj-skill': 'Project skill' });
      // Shipline's own lists are as before.
      assert.ok(r.json.agents.some((a) => a.name === 'planner'));
    } finally {
      if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = saved;
      rmSync(path.join(plain, '.claude'), { recursive: true, force: true });
      removeDir(outside);
      removeDir(personal);
    }
  });

  test('GET /api/machine/agents: an agent\'s tools and whether it can read files, what is a link, and canDelete false without the Trash', async () => {
    const personal = tmpDir('shipline-personal-');
    const elsewhere = tmpDir('shipline-elsewhere-');
    const saved = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = personal;
    try {
      const put = (file, text) => {
        mkdirSync(path.dirname(file), { recursive: true });
        writeFileSync(file, text);
      };
      const agent = (name, lines) => put(path.join(personal, 'agents', `${name}.md`), `---\ndescription: x\n${lines}---\nbody\n`);
      agent('all-tools', '');
      agent('commas', 'tools: Read, Bash\n');
      agent('dashes', 'tools:\n  - WebSearch\n  - "WebFetch"\nmodel: opus\n');
      agent('brackets', "tools: ['Glob', Grep]\n");
      agent('star', 'tools: "*"\n');
      put(path.join(elsewhere, 'far.md'), '---\ndescription: far\n---\n');
      put(path.join(elsewhere, 'far', 'SKILL.md'), '---\ndescription: far\n---\n');
      put(path.join(personal, 'skills', 'near', 'SKILL.md'), '---\ndescription: near\n---\n');
      mkdirSync(path.join(personal, 'skills', 'file-link'));
      symlinkSync(path.join(elsewhere, 'far.md'), path.join(personal, 'agents', 'far.md'));
      symlinkSync(path.join(elsewhere, 'far'), path.join(personal, 'skills', 'far'));
      symlinkSync(path.join(elsewhere, 'far', 'SKILL.md'), path.join(personal, 'skills', 'file-link', 'SKILL.md'));
      const read = async () => {
        const r = await api(ui, 'GET', '/api/machine/agents');
        assert.equal(r.status, 200, r.text);
        return r.json;
      };
      const lists = await read();
      assert.equal(lists.canDelete, false);
      assert.deepEqual(Object.fromEntries(lists.personal.agents.map((a) => [a.name, [a.tools, a.canRead, a.link]])), {
        'all-tools': [null, true, false],
        brackets: [['Glob', 'Grep'], false, false],
        commas: [['Read', 'Bash'], true, false],
        dashes: [['WebSearch', 'WebFetch'], false, false],
        far: [null, true, true],
        star: [['*'], true, false],
      });
      assert.deepEqual(Object.fromEntries(lists.personal.skills.map((s) => [s.name, s.link])), { far: true, 'file-link': true, near: false });
      const shipped = Object.fromEntries(lists.agents.map((a) => [a.name, a.canRead]));
      assert.equal(shipped.researcher, false, "the researcher can't open files");
      assert.equal(shipped.builder, true);
      // The whole agents folder is a link: everything in it lives elsewhere.
      rmSync(path.join(personal, 'agents'), { recursive: true });
      symlinkSync(elsewhere, path.join(personal, 'agents'));
      assert.deepEqual((await read()).personal.agents.map((a) => [a.name, a.link]), [['far', true]]);
    } finally {
      if (saved === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = saved;
      removeDir(personal);
      removeDir(elsewhere);
    }
  });

  test('GET /api/machine/settings: the machine folder, the config model and the raw rules with a hash', async () => {
    const r = await api(ui, 'GET', '/api/machine/settings');
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.dir, path.join(ui.home, 'machine'));
    assert.equal(r.json.config.kind, 'config');
    assert.ok(r.json.config.model && r.json.config.hash);
    assert.equal(r.json.rules.kind, 'rules');
    assert.equal(r.json.rules.hash, sha256(r.json.rules.raw));
  });

  test('rules: preview shows a diff and writes nothing; save writes rules.md and its plugin copy; a stale hash is 409 changed', async () => {
    const s = (await api(ui, 'GET', '/api/machine/settings')).json;
    const file = path.join(ui.home, 'machine', 'rules.md');
    const text = `${s.rules.raw}\n## Mine\nAlways say hello.\n`;
    const p = await api(ui, 'POST', '/api/machine/settings/preview', { body: { files: [{ kind: 'rules', text, baseHash: s.rules.hash }] } });
    assert.equal(p.status, 200, p.text);
    assert.match(JSON.stringify(p.json.files[0].diff), /Always say hello/);
    assert.equal(readFileSync(file, 'utf8'), s.rules.raw);
    const w = await api(ui, 'PUT', '/api/machine/settings', { body: { files: [{ kind: 'rules', text, baseHash: s.rules.hash }] } });
    assert.equal(w.status, 200, w.text);
    assert.deepEqual(w.json.written, [{ kind: 'rules', hash: sha256(text) }]);
    assert.equal(readFileSync(file, 'utf8'), text);
    assert.equal(readFileSync(path.join(ui.home, 'machine', 'plugin', 'skills', 'shipline-workflow', 'rules.md'), 'utf8'), text);
    const stale = await api(ui, 'PUT', '/api/machine/settings', { body: { files: [{ kind: 'rules', text: 'x', baseHash: s.rules.hash }] } });
    assert.equal(stale.status, 409);
    assert.equal(stale.json.error.code, 'changed');
    assert.equal(readFileSync(file, 'utf8'), text);
  });

  test('settings bodies are validated', async () => {
    for (const body of [{}, { files: [] }, { files: [{ kind: 'rules', text: 'a', baseHash: null }, { kind: 'rules', text: 'b', baseHash: null }] }, { files: [{ kind: 'rules', baseHash: null }] }]) {
      const r = await api(ui, 'PUT', '/api/machine/settings', { body });
      assert.equal(r.status, 400, JSON.stringify(body));
    }
  });

  test('rules notice: reported while rules-notice.json exists; { dismissNotice: true } deletes it, alone or with other fields', async () => {
    const notice = path.join(ui.home, 'machine', 'rules-notice.json');
    assert.equal((await api(ui, 'GET', '/api/machine/settings')).json.rules.notice, null);
    writeFileSync(notice, JSON.stringify({ version: '4.2.0', at: '2026-12-22T10:00:00.000Z' }));
    assert.deepEqual((await api(ui, 'GET', '/api/machine/settings')).json.rules.notice, { version: '4.2.0' });
    const d = await api(ui, 'PUT', '/api/machine/settings', { body: { dismissNotice: true } });
    assert.equal(d.status, 200, d.text);
    assert.deepEqual(d.json.written, []);
    assert.equal(existsSync(notice), false);
    assert.equal((await api(ui, 'GET', '/api/machine/settings')).json.rules.notice, null);
    // Dismissing when there is none is fine; with a save in the same body, both happen.
    assert.equal((await api(ui, 'PUT', '/api/machine/settings', { body: { dismissNotice: true } })).status, 200);
    writeFileSync(notice, JSON.stringify({ version: '4.2.0', at: 'x' }));
    const s = (await api(ui, 'GET', '/api/machine/settings')).json;
    const text = `${s.rules.raw}\n- more\n`;
    const both = await api(ui, 'PUT', '/api/machine/settings', { body: { dismissNotice: true, files: [{ kind: 'rules', text, baseHash: s.rules.hash }] } });
    assert.equal(both.status, 200, both.text);
    assert.equal(existsSync(notice), false);
    assert.equal(readFileSync(path.join(ui.home, 'machine', 'rules.md'), 'utf8'), text);
    // Anything but `true` is not a dismissal.
    writeFileSync(notice, JSON.stringify({ version: '4.2.0', at: 'x' }));
    assert.equal((await api(ui, 'PUT', '/api/machine/settings', { body: { dismissNotice: 'yes' } })).status, 400);
    assert.equal(existsSync(notice), true);
    rmSync(notice);
  });

  test('config: a saved model is written to the machine config.yml', async () => {
    const s = (await api(ui, 'GET', '/api/machine/settings')).json;
    const model = structuredClone(s.config.model);
    model.pr = { ...(model.pr || {}), draft: true };
    const w = await api(ui, 'PUT', '/api/machine/settings', { body: { files: [{ kind: 'config', model, baseHash: s.config.hash }] } });
    assert.equal(w.status, 200, w.text);
    assert.match(readFileSync(path.join(ui.home, 'machine', 'config.yml'), 'utf8'), /draft: true/);
  });

  test('steps: a saved flow and its custom section are written; an invalid flow, a reserved id or a name that is a deeper heading in the rules draft is a 400', async () => {
    const s = (await api(ui, 'GET', '/api/machine/settings')).json;
    const model = structuredClone(s.config.model);
    model.steps = {
      ...model.steps,
      plan_review: 'ask',
      followup: 'ask',
      agents: { qa: 'qa-bug-hunter' },
      skills: { plan: ['house-style'], 'design-review': ['house-style'] },
      custom: [{ id: 'design-review', name: 'Design review', after: 'plan', mode: 'run', agent: null }],
    };
    const rules = `${s.rules.raw}\n## Design review\n\nCheck the mockups.\n`;
    const files = [
      { kind: 'config', model, baseHash: s.config.hash },
      { kind: 'rules', text: rules, baseHash: s.rules.hash },
    ];
    const p = await api(ui, 'POST', '/api/machine/settings/preview', { body: { files } });
    assert.equal(p.status, 200, p.text);
    assert.deepEqual(p.json.files.map((f) => f.errors.filter((e) => e.severity !== 'warning')), [[], []]);
    const w = await api(ui, 'PUT', '/api/machine/settings', { body: { files } });
    assert.equal(w.status, 200, w.text);
    const cfg = readFileSync(path.join(ui.home, 'machine', 'config.yml'), 'utf8');
    assert.match(cfg, /^steps:\n/m);
    assert.match(cfg, /plan_review: ask/);
    assert.match(cfg, /followup: ask/);
    assert.match(cfg, /- id: design-review\n {6}name: Design review\n {6}after: plan\n {6}mode: run/);
    assert.match(cfg, / {4}qa: qa-bug-hunter/);
    assert.match(cfg, / {4}design-review: \[house-style\]/);
    assert.match(readFileSync(path.join(ui.home, 'machine', 'rules.md'), 'utf8'), /## Design review\n\nCheck the mockups\./);
    // The saved file reads back as the same flow.
    const back = (await api(ui, 'GET', '/api/machine/settings')).json;
    assert.equal(back.config.model.steps.custom[0].name, 'Design review');
    assert.deepEqual(back.config.model.steps.skills.plan, ['house-style']);

    const attempt = async (patch, text) => {
      const m = structuredClone(back.config.model);
      m.steps = { ...m.steps, skills: { plan: ['house-style'] }, ...patch };
      const body = { files: [{ kind: 'config', model: m, baseHash: back.config.hash }, ...(text ? [{ kind: 'rules', text, baseHash: back.rules.hash }] : [])] };
      return api(ui, 'PUT', '/api/machine/settings', { body });
    };
    const step = { id: 'x1', name: 'Extra', after: 'build', mode: 'run' };
    for (const [patch, what] of [
      [{ followup: 'sometimes' }, 'a bad mode'],
      [{ custom: [{ ...step, id: 'plan' }] }, 'a reserved id'],
      [{ custom: [{ ...step, id: 'qa' }] }, 'a reserved id'],
      [{ custom: [{ ...step, name: 'Verify' }] }, 'a built-in name'],
      [{ custom: [{ ...step, after: 'pr' }] }, 'after pr'],
      [{ agents: { plan: '../x' } }, 'an agent path'],
      [{ skills: { plan: ['../x'] } }, 'a skill path'],
    ]) {
      const r = await attempt(patch);
      assert.equal(r.status, 400, `${what}: ${r.text}`);
      assert.equal(r.json.error.code, 'invalid', what);
    }
    // The name is checked against the rules draft saved with it: a deeper heading of that name is refused, a `##` one is its section.
    const deeper = await attempt({ custom: [step] }, `${back.rules.raw}\n### Extra\n\nnot a step section\n`);
    assert.equal(deeper.status, 400, deeper.text);
    assert.match(deeper.text, /not a step section/);
    const ok = await attempt({ custom: [step] }, `${back.rules.raw}\n## Extra\n\nthe step\n`);
    assert.equal(ok.status, 200, ok.text);
    // Put the machine config and rules back as they were.
    const now = (await api(ui, 'GET', '/api/machine/settings')).json;
    const restore = structuredClone(now.config.model);
    restore.steps = s.config.model.steps ?? null;
    const r2 = await api(ui, 'PUT', '/api/machine/settings', { body: { files: [{ kind: 'config', model: restore, baseHash: now.config.hash }, { kind: 'rules', text: s.rules.raw, baseHash: now.rules.hash }] } });
    assert.equal(r2.status, 200, r2.text);
  });

  test('a project\'s machine view: commands, what was detected, the terminal state', async () => {
    const r = await api(ui, 'GET', `/api/projects/${repoId}/machine`);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.commandsEdited, false);
    assert.match(r.json.commands.test, /test/);
    assert.equal(r.json.terminal, false);
    assert.equal(r.json.terminalApplied, false);
  });

  test('commands: set by hand (edited), then back to what is detected', async () => {
    let r = await api(ui, 'PUT', `/api/projects/${repoId}/machine/commands`, { body: { commands: { test: 'make check' } } });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.commands.test, 'make check');
    assert.equal(r.json.commandsEdited, true);
    r = await api(ui, 'PUT', `/api/projects/${repoId}/machine/commands`, { body: { redetect: true } });
    assert.equal(r.json.commandsEdited, false);
    assert.notEqual(r.json.commands.test, 'make check');
    for (const body of [null, {}, { commands: 'x' }, { commands: { test: 3 } }]) {
      assert.equal((await api(ui, 'PUT', `/api/projects/${repoId}/machine/commands`, { body })).status, 400, JSON.stringify(body));
    }
  });

  test('terminal: preview shows the diff and the exclude, apply writes them, off removes them', async () => {
    const file = path.join(plain, '.claude', 'settings.local.json');
    const p = await api(ui, 'PUT', `/api/projects/${repoId}/machine/terminal`, { body: { on: true, preview: true } });
    assert.equal(p.status, 200, p.text);
    assert.equal(p.json.file, '.claude/settings.local.json');
    assert.match(JSON.stringify(p.json.diff), /enabledPlugins/);
    assert.deepEqual(p.json.exclude && p.json.exclude.line, '.claude/settings.local.json');
    assert.match(p.json.note, /trust the Shipline marketplace/);
    assert.equal(existsSync(file), false, 'a preview writes nothing');

    const on = await api(ui, 'PUT', `/api/projects/${repoId}/machine/terminal`, { body: { on: true } });
    assert.equal(on.status, 200, on.text);
    assert.equal(on.json.terminal, true);
    assert.equal(on.json.terminalApplied, true);
    assert.ok(existsSync(file));

    const off = await api(ui, 'PUT', `/api/projects/${repoId}/machine/terminal`, { body: { on: false } });
    assert.equal(off.json.terminal, false);
    assert.equal(existsSync(file), false);
    assert.equal((await api(ui, 'PUT', `/api/projects/${repoId}/machine/terminal`, { body: { on: 'yes' } })).status, 400);
  });

  test('an invalid settings.local.json is a 400 bad-settings and stays untouched', async () => {
    const file = path.join(plain, '.claude', 'settings.local.json');
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, '{ nope');
    const r = await api(ui, 'PUT', `/api/projects/${repoId}/machine/terminal`, { body: { on: true } });
    assert.equal(r.status, 400);
    assert.equal(r.json.error.code, 'bad-settings');
    assert.equal(readFileSync(file, 'utf8'), '{ nope');
  });

  test('unknown projects are 404, and a project with committed Shipline is not a machine project', async () => {
    assert.equal((await api(ui, 'GET', '/api/projects/nope/machine')).status, 404);
    const r = await api(ui, 'GET', `/api/projects/${ui.repoId}/machine`);
    assert.equal(r.status, 404);
    assert.equal(r.json.error.code, 'not-machine');
  });
});
