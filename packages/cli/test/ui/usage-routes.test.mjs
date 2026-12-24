// The /api/usage* routes over the real server: the explorer's groupings, filters and drill-downs, the `all`
// range, the CSV of the current view, the task, session and subagent pages with their transcripts, and the 404s and 400s.
// The fixtures' timestamps are shifted to "now" so the clock-relative ranges include them. Node 20+.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { explore as exploreReport, previousWindow } from '../../src/ui/usage/report.mjs';
import { createUsageIndex } from '../../src/ui/usage/index.mjs';
import { NO_FILE_NOTE, OTHER_THINGS_NOTE } from '../../src/ui/usage/transcript.mjs';
import { api, openEvents, startUi } from './helpers.mjs';
import { SESSIONS, entry, installExplorer, useUsageEnv } from './usage-helpers.mjs';

let env;
let ui;
before(async () => {
  env = useUsageEnv();
  installExplorer(env);
  // What the 3.1.0 dev review left behind: the server removes it when it starts.
  for (const name of ['reviews', 'review-cwd']) {
    mkdirSync(path.join(env.home, 'usage', name), { recursive: true });
    writeFileSync(path.join(env.home, 'usage', name, 'old.json'), '{}');
  }
  ui = await startUi(env.dir);
});
after(async () => {
  if (ui) await ui.close();
  env.cleanup();
});

const TOTALS_KEYS = [
  'cacheRead',
  'cacheWrite1h',
  'cacheWrite5m',
  'costUsd',
  'input',
  'output',
  'requests',
  'thinking',
  'unknownPriceRequests',
];
const explore = async (query = '') => {
  const r = await api(ui, 'GET', `/api/usage?${query}`);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.json;
};
const rowOf = (report, label) => report.rows.find((r) => r.label === label);
const sum = (rows, f) => rows.reduce((n, r) => n + f(r), 0);

describe('GET /api/usage', () => {
  test('has the documented shape, and groups by task by default over the last 7 days', async () => {
    const r = await explore();
    assert.deepEqual(Object.keys(r).sort(), [
      'filters',
      'group',
      'indexing',
      'previous',
      'pricesAsOf',
      'range',
      'refreshedAt',
      'rows',
      'totals',
      'trend',
    ]);
    assert.equal(r.range, '7d');
    assert.equal(r.group, 'task');
    assert.deepEqual(r.filters, {});
    assert.deepEqual(Object.keys(r.totals).sort(), TOTALS_KEYS);
    assert.match(r.pricesAsOf, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(r.trend.length, 7);
    for (const d of r.trend) {
      assert.match(d.date, /^\d{4}-\d{2}-\d{2}$/);
      assert.deepEqual(Object.keys(d).sort(), ['date', ...TOTALS_KEYS].sort());
    }
    assert.equal(
      sum(r.trend, (d) => d.requests),
      r.totals.requests,
    );
    assert.deepEqual(r.rows.map((x) => x.label).sort(), ['Export one', 'Export two', 'No task']);
    const one = rowOf(r, 'Export one');
    assert.deepEqual(Object.keys(one).sort(), [
      'context',
      'drill',
      'key',
      'label',
      'open',
      'repoId',
      'requests',
      'slug',
      'toolCalls',
      'totals',
    ]);
    assert.deepEqual(one.drill, { group: 'step', filter: { repo: env.repoId, task: 'ex-one' } });
    assert.deepEqual(one.open, { kind: 'task', repoId: env.repoId, slug: 'ex-one' });
    assert.equal(one.requests, 6);
    assert.equal(one.toolCalls, 5, 'the subagent runs count');
    const none = rowOf(r, 'No task');
    assert.deepEqual(none.drill, { group: 'session', filter: { repo: env.repoId, task: 'none' } });
    assert.equal(none.open, null);
  });

  test('rows are the most expensive first, and totals are the sum of the deduplicated requests', async () => {
    const r = await explore('group=task');
    const costs = r.rows.map((x) => x.totals.costUsd);
    assert.deepEqual(
      costs,
      [...costs].sort((a, b) => b - a),
    );
    assert.equal(r.totals.requests, 12);
    assert.equal(r.totals.input, 610);
    assert.equal(r.totals.output, 610);
    assert.equal(r.totals.cacheRead, 7200);
    assert.equal(r.totals.thinking, 60, 'part of output, not added to it');
    assert.equal(r.totals.unknownPriceRequests, 0);
    assert.ok(r.totals.costUsd > 0);
    assert.equal(
      sum(r.rows, (x) => x.totals.input),
      r.totals.input,
    );
    assert.ok(Math.abs(sum(r.rows, (x) => x.totals.costUsd) - r.totals.costUsd) < 1e-9);
  });

  test('every grouping, and the drill path of its rows', async () => {
    const project = await explore('group=project');
    assert.equal(project.rows.length, 1);
    assert.deepEqual(project.rows[0].drill, { group: 'task', filter: { repo: env.repoId } });
    assert.equal(project.rows[0].requests, 12);

    const step = await explore(`group=step&repo=${env.repoId}&task=ex-one`);
    assert.deepEqual(step.rows.map((x) => [x.label, x.requests]).sort(), [
      ['plan', 1],
      ['understand', 5],
    ]);
    assert.deepEqual(rowOf(step, 'understand').drill, {
      group: 'tool',
      filter: { repo: env.repoId, task: 'ex-one', step: 'understand' },
    });

    const agent = await explore('group=agent');
    assert.deepEqual(agent.rows.map((x) => [x.label, x.requests, x.runs]).sort(), [
      ['Explore', 1, 1],
      ['main', 9, 2],
      ['plan-reviewer', 2, 1],
    ]);
    assert.equal(rowOf(agent, 'plan-reviewer').context, 'Review the plan');
    assert.deepEqual(rowOf(agent, 'plan-reviewer').drill, {
      group: 'tool',
      filter: { agent: 'plan-reviewer' },
    });

    const tool = await explore('group=tool');
    assert.deepEqual(tool.rows.map((x) => [x.label, x.toolCalls]).sort(), [
      ['Agent', 2],
      ['Bash', 1],
      ['Grep', 1],
      ['Read', 6],
    ]);
    assert.deepEqual(rowOf(tool, 'Read').drill, { group: 'target', filter: { tool: 'Read' } });
    assert.equal(rowOf(tool, 'Bash').errors, 1);
    assert.equal(rowOf(tool, 'Read').errors, 0);
    assert.equal(
      rowOf(tool, 'Read').estResultTokens,
      100 + 10 + 20 + 25 * 3,
      'est. result tokens: characters / 4',
    );

    const target = await explore('group=target&tool=Read');
    assert.deepEqual(target.rows.map((x) => [x.label, x.toolCalls]).sort(), [
      ['src/a.js', 3],
      ['src/b.js', 3],
    ]);
    assert.equal(target.rows[0].drill, null);
    assert.equal(target.rows[0].context, 'Read');

    const session = await explore(`group=session&repo=${env.repoId}&task=none`);
    assert.deepEqual(
      session.rows.map((x) => [x.sessionId, x.requests]),
      [[SESSIONS.solo, 4]],
    );
    assert.deepEqual(session.rows[0].open, {
      kind: 'session',
      repoId: env.repoId,
      sessionId: SESSIONS.solo,
    });
    assert.equal(session.rows[0].drill, null);
  });

  test('a request that made k tool calls gives each 1/k of its tokens and cost, and nothing is counted twice', async () => {
    const tool = await explore('group=tool');
    // a1r1 (input 200) made two calls, Read and Agent: 100 each. Read: x1 100 + a1r1/2 100 + x3 30 + solo 100 + 10 + 10.
    assert.equal(rowOf(tool, 'Read').totals.input, 350);
    assert.equal(rowOf(tool, 'Agent').totals.input, 50 + 100, 'x2, and half of a1r1');
    assert.equal(rowOf(tool, 'Grep').totals.input, 50);
    assert.equal(
      rowOf(tool, 'Read').totals.requests,
      6,
      'requests are distinct requests, not shares',
    );
    // The requests that made no call (x2b, a1r2, x4) have no tool row: 40 input tokens.
    assert.equal(tool.totals.input, 610 - 40);
    assert.equal(
      sum(tool.rows, (x) => x.totals.input),
      tool.totals.input,
    );
    const costs = sum(tool.rows, (x) => x.totals.costUsd);
    assert.ok(Math.abs(costs - tool.totals.costUsd) < 1e-9);
  });

  test('filters narrow rows and totals; drilling is filtering and regrouping', async () => {
    const q = `repo=${env.repoId}&task=ex-one&step=understand&group=tool`;
    const r = await explore(q);
    assert.deepEqual(r.filters, { repo: env.repoId, task: 'ex-one', step: 'understand' });
    assert.deepEqual(r.rows.map((x) => [x.label, x.toolCalls]).sort(), [
      ['Agent', 2],
      ['Grep', 1],
      ['Read', 2],
    ]);
    const byAgent = await explore('group=tool&agent=plan-reviewer');
    assert.deepEqual(byAgent.rows.map((x) => [x.label, x.toolCalls]).sort(), [
      ['Agent', 1],
      ['Read', 1],
    ]);
    const view = await explore('group=task&agent=Explore');
    assert.deepEqual(
      view.rows.map((x) => x.label),
      ['Export one'],
    );
    assert.equal(view.totals.requests, 1);
    const none = await explore(`group=step&repo=${env.repoId}&task=none`);
    assert.equal(none.totals.requests, 4);
    assert.equal(none.rows[0].drill, null, 'a step row with no task to keep has nowhere to go');
  });

  test('the all range has no start, and its trend begins at the first day with usage', async () => {
    const all = await explore('range=all');
    assert.equal(all.range, 'all');
    assert.equal(all.totals.requests, 12);
    assert.ok(all.trend.length >= 1 && all.trend.length <= 2, 'the fixtures are one hour apart');
    assert.equal(all.trend[0].requests > 0, true);
    assert.equal(
      sum(all.trend, (d) => d.requests),
      12,
    );
    const today = await explore('range=today');
    assert.equal(today.trend.length, 1);
  });

  test('previous is the window just before the range: totals for 7d and today, null for all', async () => {
    for (const range of ['today', '7d', '30d']) {
      const r = await explore(`range=${range}`);
      assert.deepEqual(Object.keys(r.previous).sort(), TOTALS_KEYS, range);
      assert.equal(r.previous.requests, 0, 'the fixtures are all inside the current range');
    }
    assert.equal((await explore('range=all')).previous, null);
  });

  test('bad parameters are 400, an unknown project is 404', async () => {
    const bad = [
      'range=year',
      'group=nope',
      'task=ex-one',
      'step=plan',
      `repo=${env.repoId}&step=plan`,
      `session=${SESSIONS.solo}`,
      `repo=${env.repoId}&task=ex-one&session=${SESSIONS.solo}`,
      'repo=bad%20id',
    ];
    for (const q of bad) {
      const r = await api(ui, 'GET', `/api/usage?${q}`);
      assert.equal(r.status, 400, q);
      assert.equal(r.json.error.code, 'bad-request');
    }
    const r = await api(ui, 'GET', '/api/usage?repo=000000000000');
    assert.equal(r.status, 404);
    assert.equal(r.json.error.code, 'unknown-repo');
  });

  test('an index refresh is announced as the SSE event `usage`', async () => {
    const events = await openEvents(ui);
    try {
      const since = events.mark();
      await explore();
      const ev = await events.waitFor((e) => e.type === 'usage', 5000, since).catch(() => null);
      // A warm index has nothing to read and may not emit; the first view after a file change does.
      if (ev) assert.ok('indexing' in ev.data);
    } finally {
      events.close();
    }
  });
});

describe('GET /api/usage/export.csv', () => {
  const csv = async (query) => {
    const r = await fetch(`${ui.base}/api/usage/export.csv?${query}`, {
      headers: { cookie: ui.cookie },
    });
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /^text\/csv/);
    return (await r.text())
      .trim()
      .split('\n')
      .map((l) => l.split(','));
  };

  test('is exactly the rows and columns of the current view (grouping, range, filters)', async () => {
    const query = `range=7d&group=tool&repo=${env.repoId}&task=ex-one`;
    const rows = await csv(query);
    const view = await explore(query);
    assert.deepEqual(rows[0], [
      'tool',
      'context',
      'input',
      'output',
      'thinking',
      'cache_read',
      'cache_write_5m',
      'cache_write_1h',
      'cost_usd',
      'tool_calls',
      'requests',
      'errors',
      'est_result_tokens',
      'stops',
    ]);
    assert.deepEqual(
      rows.slice(1).map((c) => c[0]),
      view.rows.map((r) => r.label),
    );
    assert.deepEqual(
      rows.slice(1).map((c) => Number(c[2])),
      view.rows.map((r) => r.totals.input),
    );
    assert.deepEqual(
      rows.slice(1).map((c) => Number(c[9])),
      view.rows.map((r) => r.toolCalls),
    );
    assert.ok(rows.every((c) => c.length === rows[0].length));
  });

  test('each grouping has its own extra columns; the default view is by task', async () => {
    assert.deepEqual((await csv('group=agent'))[0].slice(-1), ['runs']);
    const byTask = await csv('range=30d');
    assert.equal(byTask[0][0], 'task');
    assert.equal(byTask.length - 1, 3);
    assert.equal(
      sum(byTask.slice(1), (c) => Number(c[2])),
      610,
    );
  });

  test('bad parameters are a 400', async () => {
    assert.equal((await api(ui, 'GET', '/api/usage/export.csv?range=nope')).status, 400);
    assert.equal((await api(ui, 'GET', '/api/usage/export.csv?group=nope')).status, 400);
  });
});

describe('GET /api/usage/task', () => {
  test('answers the header, totals, the three tables and the step sections', async () => {
    const r = await api(ui, 'GET', `/api/usage/task?repoId=${env.repoId}&slug=ex-one`);
    assert.equal(r.status, 200);
    assert.deepEqual(Object.keys(r.json).sort(), [
      'byAgent',
      'byStep',
      'byTool',
      'indexing',
      'steps',
      'task',
      'totals',
    ]);
    assert.deepEqual(r.json.task, {
      slug: 'ex-one',
      title: 'Export one',
      type: 'feat',
      status: 'done',
      chatId: null,
    });
    assert.equal(r.json.totals.requests, 6);
    assert.deepEqual(
      r.json.steps.map((s) => [s.step, s.totals.requests]),
      [
        ['understand', 5],
        ['plan', 1],
      ],
      'in step order',
    );
    assert.deepEqual(Object.keys(r.json.steps[0]).sort(), [
      'entryCount',
      'errors',
      'name',
      'step',
      'stops',
      'totals',
    ]);
    assert.deepEqual(r.json.steps[0].stops, {
      guardrail: 0,
      unanswered: 0,
      declined: 0,
      interrupted: 0,
    });
    assert.equal(
      r.json.steps.reduce((n, s) => n + s.errors, 0),
      0,
      'ex-one has no failed calls',
    );
    assert.deepEqual(
      r.json.byStep.map((x) => x.errors).sort(),
      r.json.steps.map((x) => x.errors).sort(),
      'step rows carry errors too',
    );
    assert.deepEqual(r.json.byAgent.map((x) => x.label).sort(), [
      'Explore',
      'main',
      'plan-reviewer',
    ]);
    assert.equal(r.json.byAgent.find((x) => x.label === 'plan-reviewer').runs, 1);
    assert.deepEqual(r.json.byTool.map((x) => x.label).sort(), ['Agent', 'Grep', 'Read']);
    const two = (await api(ui, 'GET', `/api/usage/task?repoId=${env.repoId}&slug=ex-two`)).json;
    assert.equal(two.task.status, 'open');
    const steps = (await api(ui, 'GET', '/api/usage?range=all&group=step')).json;
    assert.equal(
      steps.rows.reduce((n, x) => n + x.errors, 0),
      1,
      "step rows count the fixture's failed Bash call",
    );
  });

  test('a task with no usage still answers its header; unknown or invalid ids are 404 or 400', async () => {
    env.task('quiet-task', {
      title: 'Quiet',
      sessions: ['nobody'],
      step_log: [entry('understand', '2026-12-01T08:00:00.000Z', 'start', 'nobody')],
    });
    const q = (await api(ui, 'GET', `/api/usage/task?repoId=${env.repoId}&slug=quiet-task`)).json;
    assert.equal(q.task.title, 'Quiet');
    assert.equal(q.totals.requests, 0);
    assert.deepEqual(q.steps, []);
    assert.equal((await api(ui, 'GET', '/api/usage/task?repoId=x')).status, 400);
    assert.equal((await api(ui, 'GET', '/api/usage/task?repoId=000000000000&slug=a')).status, 404);
    assert.equal(
      (await api(ui, 'GET', `/api/usage/task?repoId=${env.repoId}&slug=no-such`)).status,
      404,
    );
    assert.equal(
      (await api(ui, 'GET', `/api/usage/task?repoId=${env.repoId}&slug=..%2Fx`)).status,
      400,
    );
  });
});

describe('GET /api/usage/task/transcript', () => {
  const section = async (slug, step) => {
    const r = await api(
      ui,
      'GET',
      `/api/usage/task/transcript?repoId=${env.repoId}&slug=${slug}&step=${encodeURIComponent(step)}`,
    );
    assert.equal(r.status, 200, JSON.stringify(r.json));
    return r.json;
  };

  test('a step section has only the turns attributed to it, with request badges and a subagent block at the Agent call', async () => {
    const { entries, truncated } = await section('ex-one', 'understand');
    assert.equal(truncated, 0);
    assert.deepEqual(
      entries[0],
      { type: 'note', text: OTHER_THINGS_NOTE },
      'the session also worked on ex-two',
    );
    assert.deepEqual(
      entries.slice(1).map((e) => e.type),
      [
        'user',
        'request',
        'thinking',
        'text',
        'tool_use',
        'tool_result',
        'request',
        'text',
        'tool_use',
        'subagent',
      ],
    );
    assert.equal(entries[1].text, 'Plan the export');
    assert.deepEqual(entries[2], {
      type: 'request',
      requestId: 'x1',
      model: 'claude-opus-5-5',
      input: 100,
      output: 200,
      cacheRead: 1000,
      cacheWrite: 0,
      costUsd: entries[2].costUsd,
    });
    assert.ok(entries[2].costUsd > 0);
    assert.deepEqual(entries[3], {
      type: 'thinking',
      text: 'I should read the file first.',
      tokens: 8,
    });
    assert.deepEqual(entries[5], {
      type: 'tool_use',
      id: 'tu_x1',
      name: 'Read',
      input: 'Read: src/a.js',
    });
    assert.deepEqual(entries[6], {
      type: 'tool_result',
      toolUseId: 'tu_x1',
      text: 'a'.repeat(400),
      isError: false,
      estTokens: 100,
    });
    const block = entries.at(-1);
    assert.deepEqual(
      [block.agentId, block.agentType, block.description, block.toolCalls],
      ['a1', 'plan-reviewer', 'Review the plan', 3],
    );
    assert.equal(block.totals.requests, 3, 'the run and the Explore run nested in it');
    assert.deepEqual(Object.keys(block.totals).sort(), TOTALS_KEYS);
  });

  test('the numbers and the transcript agree: every step has as many requests as badges and blocks', async () => {
    const task = (await api(ui, 'GET', `/api/usage/task?repoId=${env.repoId}&slug=ex-one`)).json;
    for (const s of task.steps) {
      const { entries } = await section('ex-one', s.step);
      const badges = entries.filter((e) => e.type === 'request').length;
      const runs = sum(
        entries.filter((e) => e.type === 'subagent'),
        (e) => e.totals.requests,
      );
      assert.equal(badges + runs, s.totals.requests, s.step);
    }
  });

  test('the plan step holds only what follows the step change; the second task is its own', async () => {
    const plan = (await section('ex-one', 'plan')).entries;
    assert.deepEqual(
      plan.map((e) => e.type),
      ['note', 'request', 'text', 'tool_result'],
    );
    assert.equal(plan[1].requestId, 'x2b');
    assert.equal(plan[3].toolUseId, 'tu_agent1');
    const two = (await section('ex-two', 'understand')).entries;
    assert.equal(two[0].text, OTHER_THINGS_NOTE);
    assert.deepEqual(
      two.slice(1).map((e) => e.type),
      ['user', 'request', 'thinking', 'tool_use', 'tool_result', 'request', 'text'],
    );
    assert.deepEqual(
      two[3],
      { type: 'thinking', text: null, tokens: 0 },
      'a thinking block with no text shows its size only',
    );
    assert.ok(!JSON.stringify(two).includes('Plan the export'));
  });

  test('a step with nothing is an empty section; bad requests are 400 and 404', async () => {
    assert.deepEqual(await section('ex-one', 'verify'), { entries: [], truncated: 0 });
    assert.equal(
      (await api(ui, 'GET', `/api/usage/task/transcript?repoId=${env.repoId}&slug=ex-one`)).status,
      400,
    );
    assert.equal(
      (await api(ui, 'GET', `/api/usage/task/transcript?repoId=${env.repoId}&slug=nope&step=plan`))
        .status,
      404,
    );
    assert.equal(
      (await api(ui, 'GET', '/api/usage/task/transcript?repoId=000000000000&slug=a&step=plan'))
        .status,
      404,
    );
  });
});

describe('the session page and its transcript', () => {
  test('GET /api/usage/session has the totals, by agent and by tool, and no steps', async () => {
    const r = await api(
      ui,
      'GET',
      `/api/usage/session?repoId=${env.repoId}&sessionId=${SESSIONS.solo}`,
    );
    assert.equal(r.status, 200);
    assert.deepEqual(Object.keys(r.json).sort(), [
      'byAgent',
      'byTool',
      'indexing',
      'session',
      'totals',
    ]);
    assert.equal(r.json.session.sessionId, SESSIONS.solo);
    assert.equal(r.json.session.project, (await explore('group=project')).rows[0].label);
    assert.equal(r.json.totals.requests, 4);
    assert.deepEqual(
      r.json.byAgent.map((x) => x.label),
      ['main'],
    );
    assert.deepEqual(r.json.byTool.map((x) => [x.label, x.toolCalls]).sort(), [
      ['Bash', 1],
      ['Read', 3],
    ]);
    assert.equal(
      (await api(ui, 'GET', `/api/usage/session?repoId=${env.repoId}&sessionId=nope`)).status,
      404,
    );
    assert.equal(
      (await api(ui, 'GET', `/api/usage/session?repoId=000000000000&sessionId=${SESSIONS.solo}`))
        .status,
      404,
    );
  });

  test('the transcript is the whole session as one section, with the errored result marked', async () => {
    const r = await api(
      ui,
      'GET',
      `/api/usage/session/transcript?repoId=${env.repoId}&sessionId=${SESSIONS.solo}`,
    );
    assert.equal(r.status, 200);
    assert.equal(r.json.truncated, 0);
    assert.equal(r.json.entries[0].text, 'Fix a typo');
    assert.equal(r.json.entries.filter((e) => e.type === 'request').length, 4);
    const err = r.json.entries.filter((e) => e.type === 'tool_result' && e.isError);
    assert.deepEqual(
      err.map((e) => [e.toolUseId, e.text, e.estTokens]),
      [['tu_s4', 'boom', 1]],
    );
    assert.ok(
      !r.json.entries.some((e) => e.type === 'note'),
      'no "other things" note on a whole session',
    );
  });

  test("a session with several tasks has every task's turns and its subagent block once", async () => {
    const r = await api(
      ui,
      'GET',
      `/api/usage/session/transcript?repoId=${env.repoId}&sessionId=${SESSIONS.ex}`,
    );
    assert.equal(r.status, 200);
    assert.equal(
      r.json.entries.filter((e) => e.type === 'request').length,
      5,
      'x1, x2, x2b, x3, x4: the runs have their own',
    );
    assert.deepEqual(
      r.json.entries.filter((e) => e.type === 'subagent').map((e) => e.agentId),
      ['a1'],
    );
  });

  test('more than 2,000 entries in a section: the first 2,000, a note, and the count', async () => {
    const id = 'aaaaaaaa-0000-4000-8000-00000000000a';
    const base = Date.parse('2026-12-01T16:00:00.000Z');
    const lines = [
      JSON.stringify({
        type: 'assistant',
        timestamp: new Date(Date.now() - 3600_000).toISOString(),
        cwd: env.root,
        requestId: 'big1',
        message: {
          id: 'bigm',
          model: 'claude-opus-5-5',
          usage: { input_tokens: 5, output_tokens: 5 },
          content: [{ type: 'text', text: 'start' }],
        },
      }),
    ];
    for (let i = 0; i < 2100; i++)
      lines.push(
        JSON.stringify({
          type: 'user',
          timestamp: new Date(base + i).toISOString(),
          cwd: env.root,
          message: { role: 'user', content: `message ${i}` },
        }),
      );
    writeFileSync(env.install('clean', id), lines.join('\n') + '\n');
    await createUsageIndex().refresh(); // a GET right after another one doesn't scan
    const r = await api(
      ui,
      'GET',
      `/api/usage/session/transcript?repoId=${env.repoId}&sessionId=${id}`,
    );
    assert.equal(r.status, 200);
    assert.equal(r.json.truncated, 2102 - 2000);
    assert.equal(r.json.entries.length, 2001);
    assert.deepEqual(r.json.entries.at(-1), { type: 'note', text: '102 more entries not shown.' });
  });

  test('a session whose file Claude Code deleted keeps its numbers and shows a note instead of a transcript', async () => {
    const id = SESSIONS.clean;
    const file = env.install('clean', id, { shiftToNow: true });
    await createUsageIndex().refresh(); // a GET right after another one doesn't scan
    assert.equal(
      (await api(ui, 'GET', `/api/usage/session?repoId=${env.repoId}&sessionId=${id}`)).json.totals
        .requests,
      2,
    );
    rmSync(file);
    await createUsageIndex().refresh();
    assert.equal(
      (await api(ui, 'GET', `/api/usage/session?repoId=${env.repoId}&sessionId=${id}`)).json.totals
        .requests,
      2,
    );
    const r = await api(
      ui,
      'GET',
      `/api/usage/session/transcript?repoId=${env.repoId}&sessionId=${id}`,
    );
    assert.deepEqual(r.json.entries, [{ type: 'note', text: NO_FILE_NOTE }]);
  });
});

describe('GET /api/usage/subagent', () => {
  const run = (agentId, sessionId = SESSIONS.ex, repoId = env.repoId) =>
    api(
      ui,
      'GET',
      `/api/usage/subagent?repoId=${repoId}&sessionId=${sessionId}&agentId=${agentId}`,
    );

  test("a run's own entries, with the run nested in it as a block to open", async () => {
    const r = await run('a1');
    assert.equal(r.status, 200);
    assert.deepEqual(
      r.json.entries.map((e) => e.type),
      [
        'user',
        'request',
        'text',
        'tool_use',
        'tool_use',
        'subagent',
        'tool_result',
        'tool_result',
        'request',
        'text',
      ],
    );
    assert.equal(r.json.entries[0].text, 'Review the plan');
    const nested = r.json.entries[5];
    assert.deepEqual(
      [
        nested.agentId,
        nested.agentType,
        nested.description,
        nested.toolCalls,
        nested.totals.requests,
      ],
      ['b1', 'Explore', 'Find usages', 1, 1],
    );
    const inner = await run('b1');
    assert.deepEqual(
      inner.json.entries.map((e) => e.type),
      ['user', 'request', 'tool_use', 'tool_result'],
    );
    assert.equal(inner.json.entries[2].input, 'Grep: export');
  });

  test('the parent session must belong to the repo, and the agent id must be valid', async () => {
    assert.equal((await run('a1', SESSIONS.ex, '000000000000')).status, 404);
    assert.equal((await run('a1', 'no-such-session')).status, 404);
    assert.equal((await run('nope')).status, 404);
    assert.equal((await run('a1', SESSIONS.solo)).status, 404, 'a run of another session');
    assert.equal((await run('..%2Fa1')).status, 400);
    assert.equal((await run('a%20b')).status, 400);
    assert.equal(
      (await api(ui, 'GET', `/api/usage/subagent?repoId=${env.repoId}&sessionId=${SESSIONS.ex}`))
        .status,
      400,
    );
  });
});

describe('the 3.1.0 dev review is gone', () => {
  test('its routes are 404 and the responses carry no devReview field', async () => {
    assert.equal('devReview' in (await explore()), false);
    assert.equal(
      (await api(ui, 'POST', '/api/usage/review', { body: { model: 'haiku' } })).status,
      404,
    );
    assert.equal((await api(ui, 'GET', '/api/usage/reviews')).status, 404);
    assert.equal((await api(ui, 'GET', '/api/usage/reviews/anything')).status, 404);
  });

  test('the old reviews and review-cwd folders were deleted when the server started', () => {
    assert.equal(existsSync(path.join(env.home, 'usage', 'reviews')), false);
    assert.equal(existsSync(path.join(env.home, 'usage', 'review-cwd')), false);
  });
});

describe('the previous window of explore()', () => {
  const DAY = 24 * 3600 * 1000;
  // 2026-12-10 10:00 local, so no window crosses a DST change.
  const now = new Date(2026, 11, 10, 10, 0, 0).getTime();
  const at = (daysBack, hour) => {
    const d = new Date(now);
    d.setDate(d.getDate() - daysBack);
    d.setHours(hour, 0, 0, 0);
    return d.getTime();
  };
  const req = (id, t, repoId, input) => ({
    r: id,
    t,
    i: input,
    o: 0,
    th: null,
    cr: 0,
    c5: 0,
    c1: 0,
    cost: input / 1000,
    att: null,
    agentType: 'main',
    repoId,
    sessionId: `s-${repoId}`,
    a: 'main',
    k: 0,
  });
  const prep = (rows) => ({
    repos: new Map([
      ['a', { repoId: 'a', name: 'A', tasks: [] }],
      ['b', { repoId: 'b', name: 'B', tasks: [] }],
    ]),
    sessions: ['a', 'b'].map((id) => ({
      sessionId: `s-${id}`,
      repoId: id,
      rows: rows.filter((r) => r.repoId === id),
      tools: [],
      agents: new Map(),
    })),
    sessionById: new Map(),
    requests: new Map(),
  });
  const rows = [
    req('1', at(0, 9), 'a', 100), // today, before 10am
    req('2', at(1, 9), 'a', 200), // yesterday before 10am: in today's previous window
    req('3', at(1, 15), 'a', 400), // yesterday after 10am: not in it
    req('4', at(10, 12), 'b', 800), // 7 to 14 days back: in 7d's previous window
    req('5', at(3, 12), 'b', 1600),
  ];

  test('windows keep the same elapsed span', () => {
    const w = previousWindow('today', now);
    assert.equal(w.until, at(1, 10));
    assert.equal(w.from, at(1, 0));
    const w7 = previousWindow('7d', now);
    assert.equal(w7.until, at(7, 10));
    assert.equal(w7.from, at(13, 0));
    assert.equal(previousWindow('all', now), null);
    assert.ok(w.until - w.from <= DAY);
  });

  test('Today compares with yesterday up to the same time of day', () => {
    const r = exploreReport(prep(rows), { range: 'today', now });
    assert.equal(r.totals.input, 100);
    assert.equal(r.previous.input, 200);
    assert.equal(r.previous.requests, 1);
  });

  test('7d compares with the 7 days before', () => {
    const r = exploreReport(prep(rows), { range: '7d', now });
    assert.equal(r.totals.input, 100 + 200 + 400 + 1600);
    assert.equal(
      r.previous.input,
      800,
      'row 4 is 10 days back, inside the window of 13 to 7 days back',
    );
  });

  test('a filter narrows the previous totals too, and all has none', () => {
    const r = exploreReport(prep(rows), { range: '7d', now, filters: { repo: 'b' } });
    assert.equal(r.totals.input, 1600);
    assert.equal(r.previous.input, 800);
    const none = exploreReport(prep(rows), { range: '7d', now, filters: { repo: 'a' } });
    assert.equal(none.previous.input, 0);
    assert.equal(exploreReport(prep(rows), { range: 'all', now }).previous, null);
  });
});
