// The customizable flow (config.yml `steps:`): validateFlow, resolveFlow and the level-2 section lookup in lib.mjs.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AGENT_ROLES, CHAT_ROLES, MODEL_DEFAULTS, MODEL_KEYS, RESERVED_STEP_IDS, SKILL_WORKERS, defaultFlow, effectiveModel, findLevel2Section, findSection, parseYaml, resolveFlow, validateFlow,
} from '../templates/shipline/bin/lib.mjs';

const AT = '2026-12-01T00:00:00.000Z';
const ok = (raw, opts) => {
  const r = validateFlow(raw, opts);
  assert.deepEqual(r.errors, []);
  return r.flow;
};
const bad = (raw, opts) => {
  const r = validateFlow(raw, opts);
  assert.ok(r.errors.length > 0, 'expected errors');
  assert.deepEqual(r.flow, defaultFlow(), 'an invalid steps: gives the default flow');
  return r.errors;
};
const step = (extra = {}) => ({ id: 'design-review', name: 'Design review', after: 'plan', mode: 'run', ...extra });

describe('validateFlow', () => {
  test('nothing given: the default flow', () => {
    assert.deepEqual(ok(undefined), defaultFlow());
    assert.deepEqual(ok(null), defaultFlow());
    assert.deepEqual(ok({}), defaultFlow());
    assert.equal(defaultFlow().plan_review, 'off');
    assert.equal(defaultFlow().security_review, 'off');
    assert.equal(defaultFlow().followup, 'run');
  });

  test('a map of modes, agents, skills and custom steps is normalized', () => {
    const flow = ok({
      plan_review: 'ask',
      security_review: 'run',
      followup: 'off',
      agents: { plan: 'shipline:planner', qa: 'qa-bug-hunter', security_review: 'security-reviewer' },
      skills: { plan: ['api-conventions'], build: ['api-conventions', 'house-style', 'house-style'], 'design-review': ['ds'] },
      custom: [step({ agent: 'design-agent' })],
    });
    assert.equal(flow.plan_review, 'ask');
    assert.equal(flow.security_review, 'run');
    assert.equal(flow.followup, 'off');
    assert.deepEqual(flow.agents, { plan: 'shipline:planner', qa: 'qa-bug-hunter', security_review: 'security-reviewer' });
    assert.deepEqual(flow.skills.build, ['api-conventions', 'house-style'], 'a repeated skill is listed once');
    assert.deepEqual(flow.custom, [{ id: 'design-review', name: 'Design review', after: 'plan', mode: 'run', agent: 'design-agent' }]);
  });

  test('modes: run, ask or off', () => {
    for (const k of ['plan_review', 'security_review', 'followup']) {
      assert.equal(bad({ [k]: 'sometimes' })[0].path, `steps.${k}`);
      for (const m of ['run', 'ask', 'off']) assert.equal(ok({ [k]: m })[k], m);
    }
  });

  test('steps must be a map; custom a list of maps', () => {
    assert.equal(bad('on')[0].path, 'steps');
    assert.equal(bad(['a'])[0].path, 'steps');
    assert.equal(bad({ custom: 'x' })[0].path, 'steps.custom');
    assert.equal(bad({ custom: ['x'] })[0].path, 'steps.custom[0]');
  });

  test('custom ids: 2 to 32 characters of a-z, 0-9 and -; not reserved; unique', () => {
    for (const id of ['A', 'a', 'x'.repeat(33), 'has space', 'under_score', undefined, 5]) assert.match(bad({ custom: [step({ id })] })[0].path, /\.id$/, String(id));
    for (const id of ['understand', 'plan', 'build', 'verify', 'pr', 'followup', 'explore', 'test', 'review', 'plan_review', 'security_review', 'qa', 'reviewer']) {
      assert.match(bad({ custom: [step({ id, name: `N ${id}` })] })[0].message, /reserved|2 to 32/, id);
    }
    const dup = bad({ custom: [step(), step({ name: 'Other name' })] });
    assert.match(dup[0].message, /used by another custom step/);
    assert.equal(ok({ custom: [step({ id: 'a1' }), step({ id: 'a2', name: 'Second' })] }).custom.length, 2);
  });

  test('custom names: 1 to 40 characters, unique case-insensitively among every step name, not a built-in step or the title', () => {
    assert.match(bad({ custom: [step({ name: '' })] })[0].path, /name$/);
    assert.match(bad({ custom: [step({ name: 'x'.repeat(41) })] })[0].path, /name$/);
    for (const name of ['Plan', 'plan', 'COMMIT & PR', 'pr follow-up', 'Understand', 'Shipline rules']) assert.match(bad({ custom: [step({ name })] })[0].message, /already a step name/, name);
    assert.match(bad({ custom: [step(), step({ id: 'other', name: 'design REVIEW' })] })[0].message, /already a step name/);
    assert.equal(ok({ custom: [step({ name: 'x'.repeat(40) })] }).custom[0].name.length, 40);
  });

  test('custom names are checked against the rules.md headings: a level-2 heading is the step\'s own section, a deeper heading or the title is refused', () => {
    const rules = '# Shipline rules\n\n## Plan\n\n### Design review\n\n- text\n\n## Changelog\n\n- c\n```\n### Fenced\n```\n';
    assert.match(bad({ custom: [step()] }, { rulesText: rules })[0].message, /not a step section/);
    assert.equal(ok({ custom: [step({ id: 'changelog', name: 'Changelog' })] }, { rulesText: rules }).custom.length, 1, 'a ## heading with the name is its section');
    assert.equal(ok({ custom: [step({ id: 'fenced', name: 'Fenced' })] }, { rulesText: rules }).custom.length, 1, 'a heading in a code fence is not a heading');
    assert.equal(ok({ custom: [step()] }, { rulesText: '# Shipline rules\n\n## Plan\n' }).custom.length, 1);
    assert.equal(ok({ custom: [step()] }).custom.length, 1, 'without the rules text the check is skipped');
  });

  test('after: the four gaps before Commit & PR', () => {
    for (const after of ['understand', 'plan', 'build', 'verify']) assert.equal(ok({ custom: [step({ after })] }).custom[0].after, after);
    for (const after of ['pr', 'followup', 'nowhere', undefined]) assert.match(bad({ custom: [step({ after })] })[0].path, /after$/, String(after));
  });

  test('a custom step mode defaults to run; off is accepted; others are refused', () => {
    assert.equal(ok({ custom: [step({ mode: undefined })] }).custom[0].mode, 'run');
    assert.equal(ok({ custom: [step({ mode: 'off' })] }).custom[0].mode, 'off');
    assert.match(bad({ custom: [step({ mode: 'later' })] })[0].path, /mode$/);
  });

  test('agent values: a plain name, or shipline: and a name Shipline ships; never a path', () => {
    for (const v of ['qa-bug-hunter', 'My_agent.v2', 'shipline:planner', 'shipline:plan-reviewer', 'shipline:security-reviewer']) assert.equal(ok({ agents: { plan: v } }).agents.plan, v);
    for (const v of ['../evil', 'a/b', 'shipline:nope', 'shipline:', 'has space', '-lead', 5]) assert.match(bad({ agents: { plan: v } })[0].path, /agents\.plan/, String(v));
    assert.match(bad({ agents: { qa_bot: 'x' } })[0].message, /not an agent role/);
    assert.match(bad({ custom: [step({ agent: '../x' })] })[0].path, /agent$/);
    assert.equal(ok({ custom: [step({ agent: 'shipline:builder' })] }).custom[0].agent, 'shipline:builder');
  });

  test('skills: a map of a worker or custom step id to skill names (never paths)', () => {
    assert.match(bad({ skills: { nowhere: ['a'] } })[0].message, /not a worker or a step/);
    assert.match(bad({ skills: { plan: 'a' } })[0].message, /list of skill names/);
    for (const n of ['../x', 'a/b', '', 'has space', '.hidden', 'x'.repeat(65)]) assert.match(bad({ skills: { plan: [n] } })[0].path, /skills\.plan\[0\]/, n);
    assert.deepEqual(ok({ skills: { plan: ['a', 'b.c', 'D_e-f'] } }).skills.plan, ['a', 'b.c', 'D_e-f']);
    assert.deepEqual(ok({ skills: { 'design-review': ['x'] }, custom: [step()] }).skills['design-review'], ['x']);
  });

  test('a flow read from yaml validates the same as the object', () => {
    const text = 'steps:\n  plan_review: ask\n  followup: off\n  agents:\n    qa: qa-bug-hunter\n  skills:\n    build: [api, house]\n  custom:\n    - id: design-review\n      name: Design review\n      after: plan\n      mode: ask\n      agent:\n';
    const flow = ok(parseYaml(text).steps);
    assert.equal(flow.plan_review, 'ask');
    assert.equal(flow.followup, 'off');
    assert.deepEqual(flow.skills.build, ['api', 'house']);
    assert.equal(flow.custom[0].mode, 'ask');
    assert.equal(flow.custom[0].agent, null);
  });
});

describe('resolveFlow', () => {
  const resolve = (steps) => resolveFlow({ steps: validateFlow(steps).flow }, AT);
  const ids = (r) => r.steps.map((s) => s.id);

  test('the default flow: six built-in steps with names, understand current, both reviews off', () => {
    const r = resolve(undefined);
    assert.deepEqual(ids(r), ['understand', 'plan', 'build', 'verify', 'pr', 'followup']);
    assert.deepEqual(r.steps.map((s) => s.name), ['Understand', 'Plan', 'Build', 'Verify', 'Commit & PR', 'PR follow-up']);
    assert.deepEqual(r.steps.map((s) => s.status), ['current', 'pending', 'pending', 'pending', 'pending', 'pending']);
    assert.ok(r.steps.every((s) => s.mode === 'run' && s.updated === AT && !s.custom));
    assert.deepEqual(r.passes, { plan_review: { mode: 'off' }, security_review: { mode: 'off' } });
    assert.deepEqual(r.agents, {});
  });

  test('a config without a valid flow (a plain config object) gives the default path', () => {
    assert.deepEqual(ids(resolveFlow({}, AT)), ['understand', 'plan', 'build', 'verify', 'pr', 'followup']);
    assert.deepEqual(ids(resolveFlow({ steps: { custom: 'x' } }, AT)), ['understand', 'plan', 'build', 'verify', 'pr', 'followup']);
  });

  test('custom steps go after their gap\'s built-in step, in list order within a gap, and carry their fields', () => {
    const r = resolve({
      custom: [
        step({ id: 'b2', name: 'Second', after: 'build' }),
        step({ id: 'u1', name: 'First', after: 'understand', mode: 'ask', agent: 'my-agent' }),
        step({ id: 'b1', name: 'Third', after: 'build' }),
        step({ id: 'v1', name: 'Fourth', after: 'verify' }),
        step({ id: 'p1', name: 'Fifth', after: 'plan' }),
      ],
      skills: { u1: ['s1'], plan: ['s2'] },
    });
    assert.deepEqual(ids(r), ['understand', 'u1', 'plan', 'p1', 'build', 'b2', 'b1', 'verify', 'v1', 'pr', 'followup']);
    const u1 = r.steps.find((s) => s.id === 'u1');
    assert.deepEqual(u1, { id: 'u1', name: 'First', status: 'pending', updated: AT, custom: true, mode: 'ask', document: null, agent: 'my-agent', skills: ['s1'] });
    assert.equal('skills' in r.steps.find((s) => s.id === 'plan'), false, 'a built-in step has its skills in the skills map only');
    assert.deepEqual(r.skills, { plan: ['s2'], u1: ['s1'] });
    assert.equal(r.steps.filter((s) => s.status === 'current').length, 1);
  });

  test('off custom steps and an off PR follow-up are left out; ask is kept; the passes and role agents are saved', () => {
    const r = resolve({
      followup: 'off',
      plan_review: 'run',
      security_review: 'ask',
      agents: { plan: 'my-planner', qa: 'shipline:qa-bug-hunter', security_review: 'sec', plan_review: 'shipline:plan-reviewer' },
      custom: [step({ mode: 'off' }), step({ id: 'asky', name: 'Asky', after: 'verify', mode: 'ask' })],
    });
    assert.deepEqual(ids(r), ['understand', 'plan', 'build', 'verify', 'asky', 'pr']);
    assert.equal(r.steps.find((s) => s.id === 'asky').mode, 'ask');
    assert.deepEqual(r.passes, { plan_review: { mode: 'run', agent: 'shipline:plan-reviewer' }, security_review: { mode: 'ask', agent: 'sec' } });
    assert.deepEqual(r.agents, { plan: 'my-planner', qa: 'shipline:qa-bug-hunter' });
  });

  test('PR follow-up set to ask is a step with mode ask', () => {
    assert.equal(resolve({ followup: 'ask' }).steps.at(-1).mode, 'ask');
  });
});

describe('agents, models and the four new roles (4.2.0 plan 4)', () => {
  const resolve = (steps) => resolveFlow({ steps: validateFlow(steps).flow }, AT);

  test('the roles research, debug, docs and wireframes are valid agent roles and reserved step ids', () => {
    for (const role of ['research', 'debug', 'docs', 'wireframes']) {
      assert.ok(AGENT_ROLES.includes(role), role);
      assert.ok(RESERVED_STEP_IDS.includes(role), role);
      assert.equal(ok({ agents: { [role]: 'my-agent' } }).agents[role], 'my-agent');
      assert.match(bad({ custom: [step({ id: role, name: `N ${role}` })] })[0].message, /reserved/, role);
    }
    assert.equal(ok({ agents: { docs: 'shipline:docs-writer', debug: 'shipline:debugger', research: 'shipline:researcher' } }).agents.docs, 'shipline:docs-writer');
    assert.match(bad({ agents: { docs: 'shipline:docs' } })[0].path, /agents\.docs/, 'the docs agent is docs-writer');
  });

  test('steps.models: the twelve keys take opus, sonnet, haiku or chat; unknown keys and values are refused', () => {
    assert.equal(MODEL_KEYS.length, 12);
    assert.deepEqual(defaultFlow().models, {});
    for (const key of MODEL_KEYS) for (const v of ['opus', 'sonnet', 'haiku', 'chat']) assert.equal(ok({ models: { [key]: v } }).models[key], v);
    assert.deepEqual(ok({ models: { build: null, qa_run: '' } }).models, {}, 'an empty value is the default');
    assert.match(bad({ models: { nope: 'opus' } })[0].message, /not a model key/);
    assert.equal(bad({ models: { qa: 'opus' } })[0].path, 'steps.models.qa', 'qa has three keys: qa_write, qa_match and qa_run');
    for (const v of ['opus-4', 'gpt', 'OPUS', 5, true]) assert.equal(bad({ models: { build: v } })[0].path, 'steps.models.build', String(v));
    assert.equal(bad({ models: ['opus'] })[0].path, 'steps.models');
  });

  test('a custom step takes a model only with an agent', () => {
    assert.equal(ok({ custom: [step({ agent: 'design-agent', model: 'sonnet' })] }).custom[0].model, 'sonnet');
    assert.equal(ok({ custom: [step({ agent: 'shipline:builder', model: 'chat' })] }).custom[0].model, 'chat');
    assert.equal('model' in ok({ custom: [step({ agent: 'design-agent' })] }).custom[0], false);
    assert.match(bad({ custom: [step({ model: 'sonnet' })] })[0].message, /only be set together with an agent/);
    assert.match(bad({ custom: [step({ agent: 'x', model: 'gpt' })] })[0].path, /model$/);
  });

  test('a flow with models read from yaml', () => {
    const flow = ok(parseYaml('steps:\n  models:\n    build: opus\n    qa_run: sonnet\n').steps);
    assert.deepEqual(flow.models, { build: 'opus', qa_run: 'sonnet' });
  });

  test('resolveFlow copies the explicit models, the new roles\' agents and a custom step\'s model; a default flow has none', () => {
    assert.deepEqual(resolve(undefined).models, {});
    const r = resolve({
      agents: { research: 'my-researcher', debug: 'shipline:debugger', docs: 'my-docs', wireframes: 'x', plan: 'p', plan_review: 'pr' },
      models: { build: 'opus', qa_run: 'sonnet', docs: 'chat' },
      custom: [step({ agent: 'design-agent', model: 'haiku' })],
    });
    assert.deepEqual(r.models, { build: 'opus', qa_run: 'sonnet', docs: 'chat' });
    assert.deepEqual(r.agents, { plan: 'p', research: 'my-researcher', debug: 'shipline:debugger', docs: 'my-docs', wireframes: 'x' });
    assert.deepEqual(r.passes.plan_review, { mode: 'off', agent: 'pr' });
    assert.equal(r.steps.find((x) => x.id === 'design-review').model, 'haiku');
    assert.equal('model' in resolve({ custom: [step({ agent: 'a' })] }).steps.find((x) => x.id === 'design-review'), false);
  });

  test('effectiveModel: an explicit value wins; else the role\'s default for any Shipline agent; else none', () => {
    assert.equal(effectiveModel('build', undefined, undefined), 'sonnet');
    assert.equal(effectiveModel('build', 'shipline:builder', {}), 'sonnet');
    assert.equal(effectiveModel('build', undefined, { build: 'opus' }), 'opus');
    assert.equal(effectiveModel('build', 'my-builder', { build: 'haiku' }), 'haiku', 'an explicit value applies to your own agent');
    assert.equal(effectiveModel('build', 'my-builder', {}), null, 'your own agent: its own file decides');
    assert.equal(effectiveModel('build', 'shipline:planner', {}), 'sonnet', 'the role\'s default, not the agent\'s');
    assert.equal(effectiveModel('plan', 'shipline:builder', {}), 'opus');
    assert.equal(effectiveModel('qa_write', undefined, {}), 'opus');
    assert.equal(effectiveModel('qa_run', undefined, {}), 'haiku');
    assert.equal(effectiveModel('qa_run', undefined, { qa_write: 'sonnet' }), 'haiku', 'the two QA keys are independent');
    assert.equal(effectiveModel('build', undefined, { build: 'bogus' }), 'sonnet', 'an unknown value is ignored');
    assert.equal(effectiveModel('build', undefined, { build: 'sonnet' }, { noDefault: true }), 'sonnet', 'an explicit choice is passed for an edited agent');
    assert.equal(effectiveModel('build', undefined, {}, { noDefault: true }), null, 'a team\'s edited agent: no default');
    for (const key of MODEL_KEYS) assert.equal(effectiveModel(key, undefined, undefined), MODEL_DEFAULTS[key], key);
  });
});

describe('workers and their skills (4.2.0 plan 5)', () => {
  const resolve = (steps) => resolveFlow({ steps: validateFlow(steps).flow }, AT);

  test('every worker key takes skills; research is refused with the reason', () => {
    assert.deepEqual([...SKILL_WORKERS].sort(), ['build', 'debug', 'docs', 'followup', 'plan', 'plan_review', 'planner', 'pr', 'qa', 'reviewer', 'security_review', 'understand', 'wireframes']);
    for (const key of SKILL_WORKERS) {
      assert.deepEqual(ok({ skills: { [key]: ['a'] } }).skills[key], ['a'], key);
      assert.deepEqual(resolve({ skills: { [key]: ['a'] } }).skills, { [key]: ['a'] }, `${key} gets it and no other worker does`);
    }
    const [e] = bad({ skills: { research: ['a'] } });
    assert.equal(e.path, 'steps.skills.research');
    assert.equal(e.message, "The researcher can't open files");
  });

  test('planner is a worker key, so a custom step can\'t have it as its id', () => {
    assert.ok(RESERVED_STEP_IDS.includes('planner'));
    assert.match(bad({ custom: [step({ id: 'planner', name: 'My planner' })] })[0].message, /reserved/);
  });

  test('the old key verify is read: its skills go to qa and reviewer, each only when it has none of its own', () => {
    assert.deepEqual(resolve({ skills: { verify: ['old'] } }).skills, { qa: ['old'], reviewer: ['old'] });
    assert.deepEqual(resolve({ skills: { verify: ['old'], qa: ['mine'] } }).skills, { qa: ['mine'], reviewer: ['old'] });
    assert.deepEqual(resolve({ skills: { verify: ['old'], qa: ['a'], reviewer: ['b'] } }).skills, { qa: ['a'], reviewer: ['b'] });
  });

  test('chat (Claude does it) is an agent of plan and build only; a custom step leaves its agent out instead', () => {
    assert.deepEqual(CHAT_ROLES, ['plan', 'build']);
    for (const role of AGENT_ROLES) {
      if (CHAT_ROLES.includes(role)) {
        assert.equal(ok({ agents: { [role]: 'chat' } }).agents[role], 'chat');
        assert.deepEqual(resolve({ agents: { [role]: 'chat' } }).agents, { [role]: 'chat' });
      } else {
        const [e] = bad({ agents: { [role]: 'chat' } });
        assert.equal(e.path, `steps.agents.${role}`);
        assert.match(e.message, /only plan and build can be done by Claude/);
      }
    }
    assert.match(bad({ custom: [step({ agent: 'chat' })] })[0].path, /agent$/);
  });

  test('a custom step with no agent and no skills is not an error (only the Steps form refuses it)', () => {
    assert.equal(ok({ custom: [step()] }).custom[0].agent, null);
  });

  test('resolveFlow: skills by worker, a custom step keeps its own on its entry too, and a default flow has an empty map', () => {
    assert.deepEqual(resolve(undefined).skills, {});
    assert.deepEqual(resolveFlow({}, AT).skills, {});
    const r = resolve({ skills: { plan: ['i'], planner: ['p'], build: ['b'], 'design-review': ['d'] }, custom: [step()] });
    assert.deepEqual(r.skills, { plan: ['i'], planner: ['p'], build: ['b'], 'design-review': ['d'] });
    assert.deepEqual(r.steps.filter((s) => s.skills).map((s) => [s.id, s.skills]), [['design-review', ['d']]]);
  });
});

describe('findLevel2Section', () => {
  const md = '# Rules\n\n## Plan\n\nplan text\n\n### Plan detail\n\ndeep\n\n## Design review\n\ndesign text\n\n#### Design review\n\nnot it\n\n## Last\n\nend\n';

  test('finds only a level-2 heading, running to the next heading of level 2 or higher', () => {
    const r = findLevel2Section(md, 'design review');
    assert.equal(r.found, true);
    assert.equal(r.text, 'design text\n\n#### Design review\n\nnot it');
    assert.equal(findLevel2Section(md, 'Plan').text, 'plan text\n\n### Plan detail\n\ndeep');
    assert.equal(findLevel2Section(md, 'Plan detail').found, false, 'a ### heading is not a step section');
    assert.equal(findLevel2Section(md, 'Rules').found, false, 'the title is not');
    assert.equal(findLevel2Section(md, 'Missing').found, false);
  });

  test('findSection (any level) still finds the deeper heading', () => {
    assert.equal(findSection(md, 'Plan detail').found, true);
  });
});
