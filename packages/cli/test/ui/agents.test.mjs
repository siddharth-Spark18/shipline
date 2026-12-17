// Plan B (agent activity): listAgents / agentSteps read a chat's agents from Claude Code's own files
// (<projects>/<project>/<session id>/subagents/agent-<id>.jsonl + .meta.json), the GET .../agents routes serve them, and the
// per-chat loop sends `agents` when the list changes. The files in test/fixtures/agents are hand-made stand-ins in the
// shape of Claude Code 2.1.347 (see the README there), not real captures.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, copyFileSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { FIXTURES, homeFor, makeRepo, removeDir } from '../helpers.mjs';
import { api, startUi } from './helpers.mjs';
import { useFakeClaude } from './chat-helpers.mjs';
import { addChat } from '../../src/ui/sessions.mjs';
import {
  RESULT_LINES,
  agentState,
  agentStep,
  agentSteps,
  createAgents,
  listAgents,
} from '../../src/ui/agents.mjs';

const AGENTS_FIXTURES = path.join(FIXTURES, 'agents');
const SESSION = 'bbbbbbbb-0000-4000-8000-000000000001';
const NO_AGENTS = 'bbbbbbbb-0000-4000-8000-000000000002';
const NO_TRANSCRIPT = 'bbbbbbbb-0000-4000-8000-000000000003';

let dir;
let fake;
let ui;

const projects = () => path.join(fake.claudeConfig, 'projects');
const munged = () => dir.replace(/[^a-zA-Z0-9]/g, '-');
const entry = (id) => ({
  id,
  title: 't',
  created: '2026-12-15T00:00:00.000Z',
  last_active: '2026-12-15T00:00:00.000Z',
  task_dir: null,
  status: 'ended',
});
const byId = (list, id) => list.find((a) => a.agentId === id);

before(async () => {
  fake = useFakeClaude();
  dir = makeRepo({ commitInit: true });
  process.env.SHIPLINE_HOME = homeFor(dir);
  for (const id of [SESSION, NO_AGENTS, NO_TRANSCRIPT]) addChat(dir, entry(id));
  const proj = path.join(projects(), munged());
  mkdirSync(path.join(proj, SESSION), { recursive: true });
  copyFileSync(path.join(AGENTS_FIXTURES, 'session.jsonl'), path.join(proj, `${SESSION}.jsonl`));
  cpSync(path.join(AGENTS_FIXTURES, 'subagents'), path.join(proj, SESSION, 'subagents'), {
    recursive: true,
  });
  // A session with a transcript and no subagents folder.
  writeFileSync(path.join(proj, `${NO_AGENTS}.jsonl`), '{"type":"user","message":{"role":"user","content":"hi"}}\n');
  ui = await startUi(dir);
});

after(async () => {
  if (ui) await ui.close();
  removeDir(dir);
  if (fake) fake.cleanup();
});

describe('the state of an agent', () => {
  test('finished, failed, running and stopped follow one rule', () => {
    assert.equal(agentState({ finished: true, lastResultError: false, processAlive: true }), 'finished');
    assert.equal(agentState({ finished: true, lastResultError: true, processAlive: false }), 'failed');
    assert.equal(agentState({ finished: false, lastResultError: false, processAlive: true }), 'running');
    assert.equal(agentState({ finished: false, lastResultError: false, processAlive: false }), 'stopped');
    // An unfinished agent whose last result was an error is not "failed": it is still going (or was stopped).
    assert.equal(agentState({ finished: false, lastResultError: true, processAlive: true }), 'running');
  });
});

describe('listAgents', () => {
  test('lists every agent from its meta and transcript, running ones first', () => {
    const list = listAgents(dir, SESSION, { processAlive: true });
    assert.deepEqual(list.map((a) => a.agentId).sort(), ['abg01', 'afail01', 'afin01', 'arun01']);
    assert.deepEqual(list.slice(0, 2).map((a) => a.state).sort(), ['running', 'running']);
    const fin = byId(list, 'afin01');
    assert.deepEqual(
      [fin.type, fin.description, fin.toolUseId, fin.background, fin.finished, fin.state, fin.steps],
      ['explorer', 'Count the fixture files', 'toolu_fin01', false, true, 'finished', 2],
    );
    assert.deepEqual(fin.current, { tool: 'Read', summary: 'fixtures/notes.txt' });
    assert.equal(fin.startedAt, '2026-12-15T10:00:00Z');
    assert.equal(fin.model, 'claude-sonnet-5-5');
  });

  test('a failed agent is a finished one whose last tool result is an error', () => {
    assert.equal(byId(listAgents(dir, SESSION), 'afail01').state, 'failed');
  });

  test('a running agent shows its latest tool call; a background one says so', () => {
    const list = listAgents(dir, SESSION, { processAlive: true });
    const run = byId(list, 'arun01');
    assert.deepEqual([run.state, run.steps, run.current], ['running', 2, { tool: 'Bash', summary: 'npm test' }]);
    const bg = byId(list, 'abg01');
    assert.deepEqual([bg.state, bg.background, bg.steps], ['running', true, 2]);
  });

  test('unfinished agents are stopped once the chat process is gone; finished ones do not change', () => {
    const list = listAgents(dir, SESSION, { processAlive: false });
    assert.equal(byId(list, 'arun01').state, 'stopped');
    assert.equal(byId(list, 'abg01').state, 'stopped');
    assert.equal(byId(list, 'afin01').state, 'finished');
  });

  test('a missing folder, a session without agents and a session without a transcript are []', () => {
    assert.deepEqual(listAgents(dir, NO_AGENTS), []);
    assert.deepEqual(listAgents(dir, NO_TRANSCRIPT), []);
    assert.deepEqual(listAgents(dir, 'not-a-session-id'), []);
  });
});

describe('agentSteps', () => {
  test('returns the prompt once and the steps in order, tool results joined to their calls', () => {
    const r = agentSteps(dir, SESSION, 'afin01');
    assert.equal(r.prompt, 'List the fixture files and say how many there are.');
    assert.equal(r.available, true);
    assert.deepEqual(
      r.steps.map((s) => [s.kind, s.tool ?? s.text]),
      [
        ['text', 'I will list them.'],
        ['tool', 'Bash'],
        ['tool', 'Read'],
        ['text', 'There are 40 entries.'],
      ],
    );
    assert.deepEqual(r.steps.map((s) => s.index), [0, 1, 2, 3]);
    assert.equal(r.steps[2].result, 'short note');
    assert.equal(r.steps[2].isError, false);
    assert.deepEqual(r.steps[1].input, { command: 'ls -la fixtures', description: 'List fixtures' });
  });

  test('a long result is cut to 20 lines and says so; agentStep gives it in full', () => {
    const r = agentSteps(dir, SESSION, 'afin01');
    const long = r.steps[1];
    assert.equal(long.truncated, true);
    assert.equal(long.result.split('\n').length, RESULT_LINES);
    assert.equal(long.lineCount, 40);
    assert.equal(r.steps[2].truncated, undefined);
    const full = agentStep(dir, SESSION, 'afin01', 1);
    assert.equal(full.result.split('\n').length, 40);
    assert.equal(agentStep(dir, SESSION, 'afin01', 99), null);
  });

  test('the malformed line in the fixture is skipped (the steps around it are all there)', () => {
    assert.equal(agentSteps(dir, SESSION, 'afin01').total, 4);
  });

  test('an error result sets isError; a call with no result yet has none', () => {
    const fail = agentSteps(dir, SESSION, 'afail01').steps[0];
    assert.deepEqual([fail.tool, fail.isError, fail.result], ['Bash', true, 'Error: broken.js crashed']);
    const run = agentSteps(dir, SESSION, 'arun01').steps;
    assert.equal(run[1].result, undefined);
  });

  test('an agent started by an agent is a tool step, and a long input is cut', () => {
    const inner = agentSteps(dir, SESSION, 'abg01').steps[0];
    assert.equal(inner.tool, 'Agent');
    assert.ok(inner.input.prompt.length < 3000);
    assert.equal(inner.result, 'helper done');
  });

  test('pages: the last `limit` before a step, with hasEarlier', () => {
    const last = agentSteps(dir, SESSION, 'afin01', { limit: 2 });
    assert.deepEqual([last.steps.map((s) => s.index), last.hasEarlier, last.total], [[2, 3], true, 4]);
    const first = agentSteps(dir, SESSION, 'afin01', { before: 2, limit: 5 });
    assert.deepEqual([first.steps.map((s) => s.index), first.hasEarlier], [[0, 1], false]);
  });

  test('a file that does not exist answers no steps; a bad agent id is refused', () => {
    assert.deepEqual(agentSteps(dir, SESSION, 'nope'), { prompt: null, steps: [], total: 0, hasEarlier: false, available: false });
    assert.equal(agentSteps(dir, SESSION, '../session').available, false);
  });
});

describe('the agents routes', () => {
  test('GET /api/chats/<id>/agents lists them; an unknown chat is 404', async () => {
    const r = await api(ui, 'GET', `/api/chats/${SESSION}/agents`);
    assert.equal(r.status, 200);
    assert.equal(r.json.agents.length, 4);
    // The chat is not running in this server: its unfinished agents are stopped.
    assert.equal(byId(r.json.agents, 'arun01').state, 'stopped');
    assert.equal((await api(ui, 'GET', `/api/chats/${NO_AGENTS}/agents`)).json.agents.length, 0);
    assert.equal((await api(ui, 'GET', `/api/chats/${'bbbbbbbb-0000-4000-8000-0000000000ff'}/agents`)).status, 404);
  });

  test('GET .../agents/<agentId> gives the prompt and steps; ?step= one step in full; ?before= and ?limit= page', async () => {
    const r = await api(ui, 'GET', `/api/chats/${SESSION}/agents/afin01`);
    assert.equal(r.status, 200);
    assert.equal(r.json.prompt, 'List the fixture files and say how many there are.');
    assert.equal(r.json.steps.length, 4);
    assert.equal(r.json.steps[1].truncated, true);
    const one = await api(ui, 'GET', `/api/chats/${SESSION}/agents/afin01?step=1`);
    assert.equal(one.json.step.result.split('\n').length, 40);
    assert.equal((await api(ui, 'GET', `/api/chats/${SESSION}/agents/afin01?step=99`)).status, 404);
    const page = await api(ui, 'GET', `/api/chats/${SESSION}/agents/afin01?limit=1`);
    assert.deepEqual([page.json.steps.map((s) => s.index), page.json.hasEarlier], [[3], true]);
    assert.equal((await api(ui, 'GET', `/api/chats/${SESSION}/agents/afin01?limit=0`)).status, 400);
    const none = await api(ui, 'GET', `/api/chats/${SESSION}/agents/nope`);
    assert.equal(none.status, 200);
    assert.deepEqual(none.json.steps, []);
  });
});

describe('the live loop', () => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  test('activity re-reads at once and sends `agents` only when the list changed', async () => {
    const sent = [];
    let alive = true;
    const agents = createAgents({
      root: dir,
      send: (p) => sent.push(p),
      open: () => true,
      alive: () => alive,
    });
    try {
      agents.activity(SESSION);
      assert.equal(sent.length, 1);
      assert.equal(sent[0].chatId, SESSION);
      assert.equal(sent[0].agents.length, 4);
      await sleep(1300); // the loop re-reads once a second while an agent runs: nothing changed, nothing sent
      assert.equal(sent.length, 1);
      // The process ends: the unfinished agents turn stopped, which the next re-read sends, and the loop ends with it.
      alive = false;
      await sleep(1300);
      assert.equal(sent.length, 2);
      assert.equal(byId(sent[1].agents, 'arun01').state, 'stopped');
      await sleep(1300);
      assert.equal(sent.length, 2, 'no agent runs any more: nothing more is sent');
    } finally {
      agents.close();
    }
  });

  test('nothing is re-read while no tab is connected', async () => {
    const sent = [];
    const agents = createAgents({
      root: dir,
      send: (p) => sent.push(p),
      open: () => false,
      alive: () => true,
    });
    try {
      agents.activity(SESSION);
      assert.equal(sent.length, 1, 'the first read still answers the event');
      await sleep(1300);
      assert.equal(sent.length, 1);
    } finally {
      agents.close();
    }
  });
});

test('the fixture folder holds what the README says', () => {
  assert.deepEqual(
    readdirSync(path.join(AGENTS_FIXTURES, 'subagents')).filter((n) => n.endsWith('.jsonl')).sort(),
    ['agent-abg01.jsonl', 'agent-afail01.jsonl', 'agent-afin01.jsonl', 'agent-arun01.jsonl'],
  );
});
