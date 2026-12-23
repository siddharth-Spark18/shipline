// src/setup-schema.mjs: the checks for config.yml (the one file the Setup screen edits), the known fields and the shipped
// layout. Node 18+.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { DROPPED_CONFIG_KEYS, KNOWN_FIELDS, RAIL_IDS, RAIL_LEVELS, branchPatternError, configLayout, validateConfig } from '../src/setup-schema.mjs';
import { parseYaml } from '../templates/shipline/bin/lib.mjs';
import { TEMPLATES } from './helpers.mjs';
import { emitConfig } from '../src/yaml-emit.mjs';

const baseConfig = () => parseYaml(readFileSync(path.join(TEMPLATES, 'config.yml'), 'utf8'));
const errorsOnly = (issues) => issues.filter((i) => i.severity !== 'warning');
const paths = (issues) => issues.map((i) => i.path);

describe('config.yml checks', () => {
  const bad = (patch, p, re) => {
    const issues = validateConfig({ ...baseConfig(), ...patch });
    assert.ok(issues.some((i) => i.path === p && re.test(i.message)), `${JSON.stringify(patch)} -> ${JSON.stringify(issues)}`);
  };
  test('the shipped config.yml passes', () => assert.deepEqual(validateConfig(baseConfig()), []));
  test('the shipped config.yml has none of the keys 3.0 dropped', () => {
    for (const k of DROPPED_CONFIG_KEYS) assert.ok(!(k in baseConfig()), k);
  });
  test('branch_pattern without {slug} is rejected', () => bad({ branch_pattern: 'feat/{key}' }, 'branch_pattern', /\{slug\}/));
  test('a pattern with an unknown variable is rejected', () => bad({ branch_pattern: '{slug}-{date}' }, 'branch_pattern', /\{date\} is not allowed/));
  test('commands must be a map', () => bad({ commands: 'pnpm test' }, 'commands', /map/));
  test('commands.dev is a string like the others', () => bad({ commands: { dev: 5 } }, 'commands.dev', /./));
  test('a line break in a command is rejected', () => bad({ commands: { test: 'a\nb' } }, 'commands.test', /line breaks are not allowed here/));
  test('stale_task_days is a whole number, 1 or more', () => {
    bad({ stale_task_days: 0 }, 'stale_task_days', /whole number/);
    bad({ stale_task_days: 'x' }, 'stale_task_days', /whole number/);
    assert.deepEqual(validateConfig({ ...baseConfig(), stale_task_days: 30 }), []);
  });
  test('jira_project is a Jira project key (capital letters, digits, _), or left out', () => {
    for (const v of ['proj', 'P', '1PROJ', 'PROJ-1', 'PR OJ', 3, ['PROJ']]) bad({ jira_project: v }, 'jira_project', /Jira project key/);
    for (const v of ['PROJ', 'AB_C2', null, '']) assert.deepEqual(validateConfig({ ...baseConfig(), jira_project: v }), [], String(v));
  });
  test('skills: names only; a missing folder is a warning when the folders are known', () => {
    bad({ skills: 'a' }, 'skills', /list/);
    bad({ skills: ['bad name'] }, 'skills[0]', /letters, digits/);
    const w = validateConfig({ ...baseConfig(), skills: ['deploy'] }, { skills: [] });
    assert.deepEqual(w.map((i) => [i.path, i.severity]), [['skills[0]', 'warning']]);
    assert.deepEqual(validateConfig({ ...baseConfig(), skills: ['deploy'] }, { skills: ['deploy'] }), []);
  });
  test('unknown keys are allowed (kept), and so are the keys of Shipline 2.x', () => {
    assert.deepEqual(validateConfig({ ...baseConfig(), team_owner: 'platform', tracker: 'jira', ci: { missing_block: 'whatever' } }), []);
  });
  test('a non-map config is an error', () => assert.deepEqual(validateConfig([]), [{ path: '', message: 'config must be a map' }]));
});

describe('branchPatternError', () => {
  test('null for a good pattern; the first message otherwise', () => {
    assert.equal(branchPatternError('{type}/{key}-{slug}'), null);
    assert.equal(branchPatternError('{slug}'), null);
    assert.match(branchPatternError('{key}'), /must contain \{slug\}/);
    assert.match(branchPatternError('{slug}{x}'), /\{x\} is not allowed here/);
  });
});

describe('known fields and layout', () => {
  test('KNOWN_FIELDS lists the form fields: commands, guardrails, skills, the branch pattern and the stale days', () => {
    assert.deepEqual(KNOWN_FIELDS.config.top, ['branch_pattern', 'commands', 'skills', 'rails', 'rails_commands', 'protected_paths', 'scope_check', 'stale_task_days', 'jira_project', 'plans_dir', 'steps']);
    assert.deepEqual(KNOWN_FIELDS.config.rails, RAIL_IDS);
    assert.deepEqual(KNOWN_FIELDS.config.rails_commands, ['deploy', 'migrate', 'install_packages']);
    assert.deepEqual(KNOWN_FIELDS.config.scope_check, ['enabled', 'sensitive_extra']);
    assert.deepEqual(KNOWN_FIELDS.config.commands, ['test', 'lint', 'build', 'dev', 'qa']);
    assert.deepEqual(RAIL_LEVELS, ['deny', 'ask', 'off']);
  });

  test('configLayout is the shipped config.yml', () => {
    assert.equal(configLayout(), readFileSync(path.join(TEMPLATES, 'config.yml'), 'utf8'));
  });

  test('DROPPED_CONFIG_KEYS names the keys 3.0 removed', () => {
    assert.deepEqual(DROPPED_CONFIG_KEYS, ['tracker', 'confirmations', 'fail_first', 'ci', 'setup', 'non_interactive']);
  });
});

describe('guardrails', () => {
  const issuesOf = (patch) => validateConfig({ ...baseConfig(), ...patch });
  const errorPaths = (patch) => paths(errorsOnly(issuesOf(patch)));
  const warningPaths = (patch) => paths(issuesOf(patch).filter((i) => i.severity === 'warning'));

  test('the shipped config.yml has every rail at its default, the protected paths, rails_commands and scope_check', () => {
    const c = baseConfig();
    assert.deepEqual(c.rails, {
      force_push_default: 'deny',
      push_default: 'ask',
      pipe_to_shell: 'deny',
      print_credentials: 'deny',
      read_credentials: 'ask',
      deploy: 'ask',
      migrate: 'ask',
      install_packages: 'ask',
      agent_config: 'ask',
    });
    assert.deepEqual(c.rails_commands, { deploy: [], migrate: [], install_packages: [] });
    assert.deepEqual(c.scope_check, { enabled: true, sensitive_extra: [] });
    assert.ok(c.protected_paths.includes('migrations/**') && c.protected_paths.includes('composer.lock'));
  });

  test('every key is optional, and empty values pass', () => {
    const c = baseConfig();
    for (const k of ['rails', 'rails_commands', 'protected_paths', 'scope_check']) delete c[k];
    assert.deepEqual(validateConfig(c), []);
    assert.deepEqual(validateConfig({ ...c, rails: null, rails_commands: null, protected_paths: [], scope_check: null }), []);
    assert.deepEqual(validateConfig({ ...c, rails: { deploy: 'off' }, rails_commands: { deploy: ['make ship'] }, scope_check: { enabled: false } }), []);
  });

  test('rails: an unknown rail or level is a warning (the default is used); a non-map is an error', () => {
    assert.deepEqual(warningPaths({ rails: { deploy: 'maybe', nuke: 'deny', migrate: 'off' } }), ['rails.deploy', 'rails.nuke']);
    assert.deepEqual(errorPaths({ rails: { deploy: 'maybe', nuke: 'deny' } }), []);
    assert.deepEqual(errorPaths({ rails: ['deploy'] }), ['rails']);
    assert.deepEqual(errorPaths({ rails: 'deny' }), ['rails']);
  });

  test('rails_commands: lists of non-empty text; an unknown key warns', () => {
    assert.deepEqual(errorPaths({ rails_commands: 'make ship' }), ['rails_commands']);
    assert.deepEqual(errorPaths({ rails_commands: { deploy: 'make ship' } }), ['rails_commands.deploy']);
    assert.deepEqual(errorPaths({ rails_commands: { migrate: ['ok', ''] } }), ['rails_commands.migrate[1]']);
    assert.deepEqual(warningPaths({ rails_commands: { deploy: [], publish: [] } }), ['rails_commands.publish']);
    assert.deepEqual(errorPaths({ rails_commands: { install_packages: ['make deps', ' '] } }), ['rails_commands.install_packages[1]']);
    assert.deepEqual(issuesOf({ rails_commands: { install_packages: ['make deps'] } }), []);
  });

  test('protected_paths: a list of non-empty text', () => {
    assert.deepEqual(errorPaths({ protected_paths: 'infra/**' }), ['protected_paths']);
    assert.deepEqual(errorPaths({ protected_paths: ['infra/**', '  ', 3] }), ['protected_paths[1]', 'protected_paths[2]']);
  });

  test('scope_check: enabled is true or false, sensitive_extra a list', () => {
    assert.deepEqual(errorPaths({ scope_check: true }), ['scope_check']);
    assert.deepEqual(errorPaths({ scope_check: { enabled: 'yes' } }), ['scope_check.enabled']);
    assert.deepEqual(errorPaths({ scope_check: { enabled: true, sensitive_extra: 'x' } }), ['scope_check.sensitive_extra']);
  });

  test('a line break in a guardrail value is rejected', () => {
    assert.ok(errorPaths({ protected_paths: ['a\nb'] }).length > 0);
  });

  test('the keys survive an emit in the layout, edits included, and the protected_paths block list stays a block list', () => {
    const raw = readFileSync(path.join(TEMPLATES, 'config.yml'), 'utf8');
    const model = baseConfig();
    model.rails.deploy = 'deny';
    model.rails.agent_config = 'off';
    model.rails_commands.deploy = ['make ship'];
    model.protected_paths.push('secrets/**');
    model.scope_check = { enabled: false, sensitive_extra: ['config/**'] };
    const out = emitConfig(model, { layout: configLayout(), raw });
    const back = parseYaml(out);
    assert.deepEqual(back.rails, model.rails);
    assert.deepEqual(back.rails_commands, model.rails_commands);
    assert.deepEqual(back.protected_paths, model.protected_paths);
    assert.deepEqual(back.scope_check, model.scope_check);
    assert.match(out, /^ {2}- '\*\*\/\*\.tf'$/m, 'unchanged items keep their quoting');
    assert.match(out, /^ {2}- composer\.lock\n {2}- secrets\/\*\*\n\n# `stage\.mjs check`/m);
    assert.match(out, /^ {2}# Edits to \.claude[^\n]*\n {2}agent_config: off$/m, 'the comment above each rail is kept');
    assert.deepEqual(validateConfig(back), []);
  });
});

describe('steps', () => {
  const withSteps = (steps, opts) => validateConfig({ ...baseConfig(), steps }, opts);
  const step = (extra = {}) => ({ id: 'design-review', name: 'Design review', after: 'plan', mode: 'run', ...extra });

  test('the shipped steps: key is valid and is the default flow', () => {
    const steps = baseConfig().steps;
    assert.deepEqual(steps, { plan_review: 'off', security_review: 'off', followup: 'run', agents: null, models: null, skills: null, custom: [] });
    assert.deepEqual(withSteps(steps), []);
    assert.deepEqual(withSteps(undefined), []);
  });

  test('a full flow passes; every kind of mistake is an error at its own path', () => {
    assert.deepEqual(withSteps({ plan_review: 'ask', security_review: 'run', followup: 'off', agents: { qa: 'mine', plan: 'shipline:planner' }, skills: { build: ['a'], 'design-review': ['b'] }, custom: [step()] }), []);
    const path = (steps, opts) => paths(errorsOnly(withSteps(steps, opts)));
    assert.deepEqual(path({ followup: 'sometimes' }), ['steps.followup']);
    assert.deepEqual(path({ custom: [step({ id: 'plan' })] }), ['steps.custom[0].id']);
    assert.deepEqual(path({ custom: [step({ name: 'Build' })] }), ['steps.custom[0].name']);
    assert.deepEqual(path({ custom: [step({ after: 'followup' })] }), ['steps.custom[0].after']);
    assert.deepEqual(path({ agents: { plan: 'shipline:nope' } }), ['steps.agents.plan']);
    assert.deepEqual(path({ skills: { plan: ['../x'] } }), ['steps.skills.plan[0]']);
    assert.deepEqual(path('on'), ['steps']);
  });

  test('a role Claude does in the chat takes no model; with an agent, or on another role, a model is fine', () => {
    const path = (steps) => paths(errorsOnly(withSteps(steps)));
    assert.deepEqual(path({ agents: { plan: 'chat', build: 'chat' } }), []);
    assert.deepEqual(path({ agents: { build: 'chat' }, models: { build: 'opus' } }), ['steps.models.build']);
    assert.deepEqual(path({ agents: { plan: 'chat' }, models: { plan: 'chat' } }), ['steps.models.plan']);
    assert.deepEqual(path({ agents: { build: 'chat' }, models: { build: null, plan: 'opus', docs: 'haiku' } }), []);
    assert.deepEqual(path({ agents: { build: 'my-builder' }, models: { build: 'opus' } }), []);
    assert.deepEqual(path({ agents: { qa: 'chat' } }), ['steps.agents.qa']);
    assert.deepEqual(path({ skills: { research: ['a'] } }), ['steps.skills.research']);
  });

  test('a custom step name is checked against the rules text when it is given', () => {
    const rules = '# Shipline rules\n\n## Plan\n\n### Design review\n';
    assert.deepEqual(paths(errorsOnly(withSteps({ custom: [step()] }, { rulesText: rules }))), ['steps.custom[0].name']);
    assert.deepEqual(errorsOnly(withSteps({ custom: [step()] }, { rulesText: '# Shipline rules\n\n## Design review\n' })), []);
    assert.deepEqual(errorsOnly(withSteps({ custom: [step()] })), []);
  });

  test('a line break in a name is an error', () => {
    assert.ok(errorsOnly(withSteps({ custom: [step({ name: 'a\nb' })] })).length > 0);
  });

  test('a saved flow keeps its place in the shipped layout and reads back', () => {
    const model = { ...baseConfig(), steps: { plan_review: 'ask', security_review: 'off', followup: 'ask', agents: { qa: 'mine' }, skills: { plan: ['a', 'b'] }, custom: [step({ agent: 'my-agent' })] } };
    const text = emitConfig(model, { layout: configLayout(), raw: '' });
    assert.match(text, /\nskills: \[\]\n\n# The flow of a task[^]*?\nsteps:\n {2}# An independent reviewer[^\n]*\n {2}plan_review: ask\n[^]*\n {2}followup: ask\n[^]*\n {2}custom:\n {4}- id: design-review\n {6}name: Design review\n {6}after: plan\n {6}mode: run\n {6}agent: my-agent\n\n# Guardrails:/);
    const back = parseYaml(text);
    assert.deepEqual(back.steps.custom, [step({ agent: 'my-agent' })]);
    assert.deepEqual(back.steps.agents, { qa: 'mine' });
    assert.deepEqual(back.steps.skills, { plan: ['a', 'b'] });
    assert.deepEqual(validateConfig(back), []);
  });
});
