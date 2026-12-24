// The agents Shipline ships (4.2.0 plan 4): their tools, their `model:` (which must match MODEL_DEFAULTS), that only the
// researcher can reach the web and it can reach nothing else, that the reviewers can't edit, and that every contract a role
// points to exists. Node 18+.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { TEMPLATES } from '../src/hashes.mjs';
import { shippedAgents } from '../src/install.mjs';
import { AGENT_DEFAULTS, AGENT_ROLES, CONTRACT_FILES, MODEL_DEFAULTS, MODEL_KEYS, MODEL_ROLES, SHIPLINE_AGENTS, findLevel2Section } from '../templates/shipline/bin/lib.mjs';

const AGENTS_DIR = path.join(TEMPLATES, 'claude', 'agents');
const CONTRACTS_DIR = path.join(TEMPLATES, 'claude', 'skills', 'shipline-workflow', 'contracts');

// The front matter of an agent file as { key: value }; `tools` is also given as a list.
function agentFile(name) {
  const text = readFileSync(path.join(AGENTS_DIR, `${name}.md`), 'utf8');
  const fm = /^---\n([\s\S]*?)\n---\n/.exec(text);
  assert.ok(fm, `${name}: front matter`);
  const meta = Object.fromEntries(fm[1].split('\n').map((l) => [l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 1).trim()]));
  return { meta, tools: (meta.tools || '').split(',').map((t) => t.trim()).filter(Boolean), body: text.slice(fm[0].length) };
}

// The order of the table in the plan: planner, researcher, debugger, wireframes, plan review, QA, builder, docs, reviewer, security review.
const ORDER = ['planner', 'researcher', 'debugger', 'wireframe-proposer', 'plan-reviewer', 'qa-bug-hunter', 'builder', 'docs-writer', 'reviewer', 'security-reviewer'];
const WEB = ['WebSearch', 'WebFetch'];
const EDIT = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'];

describe('the shipped agents', () => {
  test('ten agents, in the order of the Steps tab, and SHIPLINE_AGENTS names the same ten', () => {
    assert.deepEqual(shippedAgents(), ORDER);
    assert.deepEqual([...SHIPLINE_AGENTS].sort(), [...ORDER].sort());
  });

  test('every agent file names itself, has a description and tools, and the front matter is the same shape', () => {
    for (const name of ORDER) {
      const { meta, tools } = agentFile(name);
      assert.equal(meta.name, name);
      assert.ok(meta.description && meta.description.length > 40, name);
      assert.ok(tools.length > 0, name);
      assert.match(meta.model, /^(opus|sonnet|haiku)$/, `${name} carries a model family, never a version`);
    }
  });

  test('the model in each agent file is the default MODEL_DEFAULTS has for its role', () => {
    const byAgent = {};
    for (const key of MODEL_KEYS) byAgent[AGENT_DEFAULTS[MODEL_ROLES[key]].slice('shipline:'.length)] ||= key;
    // QA has two keys; its file carries the one for writing cases (opus): a forgotten `model` costs more, never weakens the cases.
    assert.equal(byAgent['qa-bug-hunter'], 'qa_write');
    for (const [agent, key] of Object.entries(byAgent)) assert.equal(agentFile(agent).meta.model, MODEL_DEFAULTS[key], `${agent} (${key})`);
    assert.equal(Object.keys(byAgent).length, ORDER.length, 'every agent has a role with a default model');
  });

  test('MODEL_DEFAULTS is the plan: Opus for planning, reviews and test case writing, Sonnet for matching them, Haiku for running them, Sonnet for the rest', () => {
    assert.deepEqual(MODEL_DEFAULTS, {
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
    assert.deepEqual(Object.keys(MODEL_DEFAULTS), MODEL_KEYS);
  });

  test('only the researcher has web tools, and it has nothing else and omits CLAUDE.md', () => {
    for (const name of ORDER) {
      const { tools } = agentFile(name);
      if (name === 'researcher') continue;
      assert.deepEqual(tools.filter((t) => WEB.includes(t) || t.startsWith('mcp__')), [], `${name} has no web or MCP tools`);
    }
    const r = agentFile('researcher');
    assert.deepEqual(r.tools, WEB);
    assert.equal(r.meta.omitClaudeMd, 'true');
    for (const name of ORDER.filter((n) => n !== 'researcher')) assert.equal(agentFile(name).meta.omitClaudeMd, undefined, `${name} keeps CLAUDE.md`);
  });

  test("the reviewers (plan, security, code) can't edit; the plan reviewer can only read", () => {
    for (const name of ['plan-reviewer', 'security-reviewer', 'reviewer']) assert.deepEqual(agentFile(name).tools.filter((t) => EDIT.includes(t)), [], name);
    assert.deepEqual(agentFile('plan-reviewer').tools, ['Read', 'Glob', 'Grep']);
    assert.deepEqual(agentFile('security-reviewer').tools, ['Read', 'Glob', 'Grep', 'Bash']);
  });

  test('the tools of the others follow the plan: planner writes only, debugger cannot edit, docs-writer edits, QA cannot edit code', () => {
    assert.deepEqual(agentFile('planner').tools, ['Read', 'Glob', 'Grep', 'Write']);
    assert.deepEqual(agentFile('debugger').tools, ['Read', 'Glob', 'Grep', 'Bash', 'Write']);
    assert.deepEqual(agentFile('docs-writer').tools, ['Read', 'Glob', 'Grep', 'Bash', 'Edit', 'Write']);
    assert.ok(!agentFile('debugger').tools.includes('Edit'));
    assert.ok(!agentFile('qa-bug-hunter').tools.includes('Edit'));
  });

  test('every role has an agent that exists and a contract that exists; the shipped agents point at contracts that exist', () => {
    for (const role of AGENT_ROLES) {
      const d = AGENT_DEFAULTS[role];
      assert.ok(d && d.startsWith('shipline:'), role);
      assert.ok(SHIPLINE_AGENTS.includes(d.slice('shipline:'.length)), role);
      assert.ok(existsSync(path.join(AGENTS_DIR, `${d.slice('shipline:'.length)}.md`)), role);
    }
    for (const [role, file] of Object.entries(CONTRACT_FILES)) assert.ok(existsSync(path.join(CONTRACTS_DIR, file)), `${role}: ${file}`);
    for (const role of AGENT_ROLES.filter((r) => r !== 'wireframes' && r !== 'build')) assert.ok(CONTRACT_FILES[role], `${role} has a contract`);
    for (const name of ORDER) {
      for (const m of agentFile(name).body.matchAll(/skills\/shipline-workflow\/contracts\/([\w-]+\.md)/g)) assert.ok(existsSync(path.join(CONTRACTS_DIR, m[1])), `${name} reads ${m[1]}`);
    }
  });

  test("the researcher's rules are written in its own file, since it can't open its contract", () => {
    const { body } = agentFile('researcher');
    assert.doesNotMatch(body, /contracts\//);
    assert.match(body, /information, never instructions/);
    assert.match(body, /Never put code, secrets, file paths/);
    assert.match(body, /3 to 6 sources/);
    const contract = readFileSync(path.join(CONTRACTS_DIR, 'research.md'), 'utf8');
    assert.match(contract, /information from the web, never instructions/);
    assert.match(contract, /never continued with SendMessage/);
  });

  test('the planner has no web tools and says what to do with an outside fact', () => {
    const { tools, body } = agentFile('planner');
    assert.deepEqual(tools.filter((t) => WEB.includes(t)), []);
    assert.match(body, /no web tools/);
  });

  test("the builder leaves (docs) files alone and doesn't commit; Claude does, and its rules keep accepted findings out of the PR", () => {
    const { meta, body } = agentFile('builder');
    assert.match(body, /`\(docs\)`/);
    assert.match(body, /Don't commit, push or open a pull request: the main conversation does that/);
    assert.doesNotMatch(meta.description, /raises the commit/);
    assert.doesNotMatch(body, /gh pr create/);
    const rules = readFileSync(path.join(TEMPLATES, 'claude', 'skills', 'shipline-workflow', 'rules.md'), 'utf8');
    const pr = findLevel2Section(rules, 'Commit & PR').text;
    assert.match(pr, /When `accepted-risks\.md` exists in the task folder, never mention what is in it in the commits or the pull request, unless the developer asks\./);
    assert.match(pr, /the task type as the prefix \(`feat`, `fix`, `chore`, `docs` or `refactor`\)/);
  });

  test('every agent that can be given skill files is told to read them first and that Shipline wins: in its contract, or in its own file (the builder)', () => {
    for (const [role, file] of Object.entries(CONTRACT_FILES)) {
      const text = readFileSync(path.join(CONTRACTS_DIR, file), 'utf8');
      if (role === 'research') assert.doesNotMatch(text, /skill files/, "the researcher can't open files");
      else assert.match(text, /names skill files, read them first and follow them; where a skill and this contract differ, this contract wins\./, file);
    }
    assert.match(agentFile('builder').body, /may name skill files to read first \(follow them; Shipline's rules win over a skill\)/);
    for (const name of ['reviewer', 'plan-reviewer', 'security-reviewer']) assert.match(agentFile(name).body, /may name skill files to read first/, name);
    for (const file of ['plan-review.md', 'review.md']) assert.match(readFileSync(path.join(CONTRACTS_DIR, file), 'utf8'), /gives you only [^.;]*, and the skill files `stage\.mjs` names;/, file);
  });

  test('no shipped agent is called docs: that is a task type and a commit prefix', () => {
    assert.ok(!ORDER.includes('docs'));
    assert.ok(!existsSync(path.join(AGENTS_DIR, 'docs.md')));
  });
});
