// The usage index (src/ui/usage/index.mjs): parse, dedupe by requestId, subagent files, incremental byte offsets, a file that
// shrinks, a partial last line, a cwd outside the registered repos, a repoId that outlives its worktree. Node 20+.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { AGENT_LABELS, agentName } from '../../src/ui/agent-names.mjs';
import { DENY_MESSAGE, stopKindOf, stopWord } from '../../src/ui/tool-stops.mjs';
import { createUsageIndex, indexDir, listRepos, loadAll } from '../../src/ui/usage/index.mjs';
import { csvOf, explore, prepare } from '../../src/ui/usage/report.mjs';
import { SESSIONS, useUsageEnv } from './usage-helpers.mjs';

let env;
before(() => {
  env = useUsageEnv();
});
after(() => env.cleanup());

const refresh = () => createUsageIndex().refresh();
// projects/<encoded cwd>/<id>.jsonl: the one folder holding the session.
const sessionFile = (id) => {
  const base = path.join(env.config, 'projects');
  const d = readdirSync(base).find((x) => existsSync(path.join(base, x, `${id}.jsonl`)));
  assert.ok(d, 'session file not found');
  return path.join(base, d, `${id}.jsonl`);
};
const rec = (id) => JSON.parse(readFileSync(path.join(indexDir(), `${id}.json`), 'utf8'));

describe('parsing a session file', () => {
  test('one row per request, deduplicated by requestId, with the cache split and thinking tokens', async () => {
    env.install('main', SESSIONS.main);
    await refresh();
    const r = rec(SESSIONS.main);
    assert.equal(r.repoId, env.repoId);
    assert.equal(r.rows.length, 9, 'req_1 is on two lines and counts once');
    const sum = (k) => r.rows.reduce((n, x) => n + x[k], 0);
    assert.equal(sum('i'), 1190);
    assert.equal(sum('o'), 1280);
    assert.equal(sum('cr'), 454000);
    assert.equal(sum('c5'), 8000);
    assert.equal(sum('c1'), 0);
    const first = r.rows.find((x) => x.r === 'req_1');
    assert.equal(first.th, 150, 'thinking tokens come from output_tokens_details and are part of o');
    assert.equal(first.o, 400);
    assert.equal(r.rows.find((x) => x.r === 'req_2').th, null, 'null when the field is missing');
    assert.equal(first.m, 'claude-opus-5-5');
  });

  test('tool calls keep the target and the result size as estimated tokens, never the output', async () => {
    const r = rec(SESSIONS.main);
    assert.equal(r.tools.length, 7);
    const t1 = r.tools.find((t) => t.id === 'tu_1');
    assert.deepEqual([t1.n, t1.g, t1.z, t1.e], ['Read', 'src/a.js', 100, false]);
    const t4 = r.tools.find((t) => t.id === 'tu_4');
    assert.deepEqual([t4.n, t4.g, t4.z, t4.e], ['Bash', 'npm test', 50, 'error']);
    assert.equal(r.tools.find((t) => t.id === 'tu_7').z, 5000);
    assert.ok(!readFileSync(path.join(indexDir(), `${SESSIONS.main}.json`), 'utf8').includes('xxxxxxxx'), 'no tool output body in the index');
  });

  test('compaction points, prompts (offsets only) and the branch are recorded', async () => {
    const r = rec(SESSIONS.main);
    assert.deepEqual(r.compactions.map((c) => c.uuid), ['cb-1']);
    assert.equal(r.prompts.length, 1);
    assert.equal(typeof r.prompts[0].o, 'number');
    assert.ok(!JSON.stringify(r).includes('Build the CSV export'), 'prompt text is not stored');
    assert.deepEqual(r.branches.map((b) => b.b), ['feat/export']);
    assert.equal(r.cwd, env.root);
  });
});

describe('subagent files', () => {
  test('are attributed to the parent session, marked subagent, and a request in both files counts once', async () => {
    env.install('subagent-main', SESSIONS.sub);
    env.install('subagent-agent', SESSIONS.sub, { sub: true });
    await refresh();
    const r = rec(SESSIONS.sub);
    assert.equal(r.rows.length, 3, 'mreq_1 (also in the subagent file), sreq_1, sreq_2');
    assert.deepEqual(r.rows.filter((x) => x.s === 1).map((x) => x.r).sort(), ['sreq_1', 'sreq_2']);
    assert.equal(r.rows.find((x) => x.r === 'mreq_1').s, 0);
    assert.equal(Object.keys(r.files).length, 2);
  });

  test('loadAll across sessions counts a request id seen in two session files once (the report dedupes)', async () => {
    // A resumed session repeats earlier lines in a new file: the same requestId lives in two index files.
    env.install('clean', SESSIONS.clean);
    env.install('clean', 'aaaaaaaa-0000-4000-8000-0000000000c2');
    await refresh();
    const all = loadAll().filter((s) => s.rows.some((x) => x.r === 'creq_1'));
    assert.equal(all.length, 2);
    const { prepare } = await import('../../src/ui/usage/report.mjs');
    const { listRepos } = await import('../../src/ui/usage/index.mjs');
    const prep = prepare({ repos: listRepos(), sessions: loadAll() });
    assert.equal(prep.sessions.flatMap((s) => s.rows).filter((x) => x.r === 'creq_1').length, 1);
  });
});

describe('which subagent (index format version 3)', () => {
  const agentOf = (r, id) => Object.values(r.files).map((f) => f.agent).find((a) => a && a.id === id);

  test('every subagent file keeps its meta (type, description, the Agent call that started it) and rows and tools carry their agent', async () => {
    env.install('explorer-main', SESSIONS.ex);
    env.install('explorer-agent-plan', SESSIONS.ex, { sub: 'a1', meta: 'explorer-agent-plan' });
    env.install('explorer-agent-explore', SESSIONS.ex, { sub: 'b1', meta: 'explorer-agent-explore' });
    await refresh();
    const r = rec(SESSIONS.ex);
    assert.equal(r.version, 3);
    assert.deepEqual(agentOf(r, 'a1'), { id: 'a1', type: 'plan-reviewer', description: 'Review the plan', toolUseId: 'tu_agent1' });
    assert.deepEqual(agentOf(r, 'b1'), { id: 'b1', type: 'Explore', description: 'Find usages', toolUseId: 'tu_agent2' });
    assert.equal(Object.values(r.files).filter((f) => f.agent === null).length, 1, 'the session file has no agent');
    const a = (id) => r.rows.find((x) => x.r === id).a;
    assert.deepEqual(['x1', 'a1r1', 'b1r1'].map(a), ['main', 'a1', 'b1']);
    const tool = (id) => r.tools.find((x) => x.id === id);
    assert.deepEqual(['tu_x1', 'tu_a1', 'tu_b1', 'tu_agent2'].map((id) => tool(id).a), ['main', 'a1', 'b1', 'a1'], 'the nested Agent call is made by the run that contains it');
    assert.equal(tool('tu_agent1').id, agentOf(r, 'a1').toolUseId, 'a run links to the Agent tool row by id');
    assert.equal(tool('tu_a1').q, 'a1r1', 'a tool row keeps the request that made it');
  });

  test('a subagent file with no meta file, or a broken one, is the type "subagent"; a meta file that appears later is picked up', async () => {
    const session = 'aaaaaaaa-0000-4000-8000-000000000007';
    env.install('subagent-main', session);
    const file = env.install('subagent-agent', session, { sub: 'nometa' });
    env.install('subagent-agent', session, { sub: 'broken' });
    writeFileSync(path.join(path.dirname(file), 'agent-broken.meta.json'), '{ not json');
    await refresh();
    assert.deepEqual(agentOf(rec(session), 'nometa'), { id: 'nometa', type: 'subagent', description: '', toolUseId: null });
    assert.equal(agentOf(rec(session), 'broken').type, 'subagent');
    writeFileSync(path.join(path.dirname(file), 'agent-nometa.meta.json'), JSON.stringify({ agentType: 'Explore', description: 'late', toolUseId: 'mtu_1' }));
    await refresh();
    assert.deepEqual(agentOf(rec(session), 'nometa'), { id: 'nometa', type: 'Explore', description: 'late', toolUseId: 'mtu_1' });
  });

  test('a version-2 index file is ignored by loadAll and rebuilt once by the next refresh', async () => {
    const session = 'aaaaaaaa-0000-4000-8000-000000000008';
    env.install('clean', session);
    await refresh();
    const file = path.join(indexDir(), `${session}.json`);
    writeFileSync(file, JSON.stringify({ ...rec(session), version: 2, rows: [{ r: 'stale', t: 1, m: 'x', i: 1, o: 1, cr: 0, c5: 0, c1: 0, th: null, s: 0, f: 0 }] }));
    assert.ok(!loadAll().some((s) => s.sessionId === session), 'an older file is not read');
    await refresh();
    const after = rec(session);
    assert.equal(after.version, 3);
    assert.deepEqual(after.rows.map((x) => x.r).sort(), ['creq_1', 'creq_2'], 'rebuilt from the session file');
    assert.ok(after.rows.every((x) => x.a === 'main'));
    assert.ok(loadAll().some((s) => s.sessionId === session));
  });
});

describe('incremental reads', () => {
  test('a second refresh with no change reads nothing; appended lines are read from the stored offset', async () => {
    const file = env.install('clean', 'aaaaaaaa-0000-4000-8000-0000000000d1');
    await refresh();
    const before = rec('aaaaaaaa-0000-4000-8000-0000000000d1');
    const entry = before.files[Object.keys(before.files)[0]];
    assert.equal(entry.offset, statSync(file).size);
    assert.equal(entry.size, statSync(file).size);
    const line = JSON.stringify({ type: 'assistant', timestamp: '2026-12-01T11:30:00.000Z', cwd: env.root, requestId: 'creq_new', message: { id: 'm', model: 'claude-sonnet-5-5', usage: { input_tokens: 5, output_tokens: 5 }, content: [] } });
    appendFileSync(file, `${line}\n`);
    await refresh();
    const after = rec('aaaaaaaa-0000-4000-8000-0000000000d1');
    assert.equal(after.rows.length, before.rows.length + 1);
    assert.equal(after.files[Object.keys(after.files)[0]].offset, statSync(file).size);
  });

  test('a last line without a newline is left for the next read', async () => {
    const id = 'aaaaaaaa-0000-4000-8000-0000000000e1';
    const file = env.install('clean', id);
    const half = JSON.stringify({ type: 'assistant', timestamp: '2026-12-01T11:40:00.000Z', cwd: env.root, requestId: 'creq_half', message: { id: 'mh', model: 'claude-sonnet-5-5', usage: { input_tokens: 7, output_tokens: 7 }, content: [] } });
    appendFileSync(file, half.slice(0, 40));
    await refresh();
    let r = rec(id);
    assert.ok(!r.rows.some((x) => x.r === 'creq_half'));
    assert.ok(r.files[Object.keys(r.files)[0]].offset < statSync(file).size, 'the offset stops before the partial line');
    appendFileSync(file, `${half.slice(40)}\n`);
    await refresh();
    r = rec(id);
    assert.ok(r.rows.some((x) => x.r === 'creq_half'));
  });

  test('a malformed line is skipped and counted', async () => {
    const id = 'aaaaaaaa-0000-4000-8000-0000000000f1';
    const file = env.install('clean', id);
    appendFileSync(file, 'this is not json\n');
    await refresh();
    const r = rec(id);
    assert.equal(r.malformed, 1);
    assert.equal(r.rows.length, 2);
  });

  test('a file that shrank is read again from the start, dropping what it contributed', async () => {
    const id = 'aaaaaaaa-0000-4000-8000-000000000a01';
    const file = env.install('main', id);
    await refresh();
    assert.equal(rec(id).rows.length, 9);
    const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean);
    writeFileSync(file, `${lines.slice(0, 3).join('\n')}\n`); // just the prompt and req_1 (two lines)
    await refresh();
    const r = rec(id);
    assert.deepEqual(r.rows.map((x) => x.r), ['req_1']);
    assert.equal(r.tools.length, 1);
  });
});

describe('which sessions are indexed', () => {
  test('a session whose cwd is not in a registered repo is ignored', async () => {
    const other = '/definitely/not/a/registered/repo';
    env.install('clean', 'aaaaaaaa-0000-4000-8000-0000000000b1', { cwd: other });
    await refresh();
    assert.throws(() => rec('aaaaaaaa-0000-4000-8000-0000000000b1'), { code: 'ENOENT' });
  });

  test('a cwd recorded in a task step log matches, and the repoId stays after the task goes', async () => {
    const gone = path.join(env.root, '..', 'removed-worktree');
    const id = 'aaaaaaaa-0000-4000-8000-0000000000b2';
    env.task('wt-task', { step_log: [{ step: 'understand', at: '2026-12-01T09:00:00.000Z', session: id, cwd: gone, event: 'start' }], sessions: [id] });
    env.install('clean', id, { cwd: gone });
    await refresh();
    assert.equal(rec(id).repoId, env.repoId);
    // The task (and so the only link to that cwd) is deleted: the session keeps its repo, new lines are still read.
    rmSync(path.join(env.home, 'projects'), { recursive: true, force: true });
    const file = sessionFile(id);
    appendFileSync(file, `${JSON.stringify({ type: 'assistant', timestamp: '2026-12-01T12:30:00.000Z', cwd: gone, requestId: 'late', message: { id: 'ml', model: 'claude-sonnet-5-5', usage: { input_tokens: 1, output_tokens: 1 }, content: [] } })}\n`);
    await refresh();
    const r = rec(id);
    assert.equal(r.repoId, env.repoId);
    assert.ok(r.rows.some((x) => x.r === 'late'));
  });

  test('a session file Claude Code deleted keeps its index with a missing marker', async () => {
    const id = 'aaaaaaaa-0000-4000-8000-0000000000b3';
    const file = env.install('clean', id);
    await refresh();
    rmSync(file);
    await refresh();
    const r = rec(id);
    assert.equal(r.missing, true);
    assert.equal(r.rows.length, 2);
  });
});

describe('why a tool call failed (4.2.0 plan 8)', () => {
  const GUARD = 'PreToolUse:Bash hook error: [node .shipline/bin/guard.mjs]: Shipline: no push to main';
  const TEXTS = [
    ['guardrail', GUARD],
    ['unanswered', 'No answer within 25 minutes'],
    ['declined', DENY_MESSAGE],
    ['interrupted', 'The command was killed while Claude Code was shutting down'],
    ['error', 'Exit code 1'],
  ];

  test('stopKindOf: each kind by its words; a typed reason, an unknown text or the words further on are an error', () => {
    for (const [kind, text] of TEXTS) assert.equal(stopKindOf(text), kind, text);
    for (const text of ['', null, 'use the other file instead', `Exit code 1\n${GUARD}`, `log: ${DENY_MESSAGE}`]) assert.equal(stopKindOf(text), 'error', String(text));
    assert.equal(stopWord('guardrail'), 'STOPPED (guardrail)');
    assert.equal(stopWord('error'), 'ERROR');
  });

  test('stops are counted by kind and left out of errors, in the rows and the CSV; the texts are not stored', async () => {
    const session = 'aaaaaaaa-0000-4000-8000-0000000000f7';
    const file = env.install('clean', session);
    const line = (o) => JSON.stringify({ timestamp: '2026-12-01T10:30:00.000Z', cwd: env.root, ...o });
    const use = TEXTS.map((_, i) => ({ type: 'tool_use', id: `st_${i}`, name: 'StopTool', input: {} }));
    const usage = { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
    const results = TEXTS.map(([, text], i) => ({ type: 'tool_result', tool_use_id: `st_${i}`, is_error: true, content: i % 2 ? [{ type: 'text', text }] : text }));
    appendFileSync(file, `${line({ type: 'assistant', requestId: 'stop_r', message: { id: 'stop_m', role: 'assistant', model: 'claude-opus-5-5', usage, content: use } })}\n${line({ type: 'user', message: { role: 'user', content: results } })}\n`);
    await refresh();
    const r = rec(session);
    assert.deepEqual(r.tools.filter((t) => t.n === 'StopTool').map((t) => t.e), TEXTS.map(([kind]) => kind));
    assert.ok(!JSON.stringify(r).includes('no push to main'));
    const report = explore(prepare({ repos: listRepos(), sessions: loadAll().filter((x) => x.sessionId === session) }), { range: 'all', group: 'tool' });
    const row = report.rows.find((x) => x.label === 'StopTool');
    assert.equal(row.errors, 1);
    assert.deepEqual(row.stops, { guardrail: 1, unanswered: 1, declined: 1, interrupted: 1 });
    const csv = csvOf(report).trim().split('\n').map((l) => l.split(','));
    assert.equal(csv.find((c) => c[0] === 'StopTool').at(-1), '4');
  });

  test('agent names: the server has the same labels as the app; only Shipline\'s own agents get one', () => {
    const flow = readFileSync(new URL('../../../ui/src/lib/flow.ts', import.meta.url), 'utf8');
    const block = /export const AGENT_LABELS: Record<string, string> = \{\n([\s\S]*?)\n\};/.exec(flow)[1];
    const ui = Object.fromEntries([...block.matchAll(/^ {2}'?([\w-]+)'?: '([^']+)',$/gm)].map((m) => [m[1], m[2]]));
    assert.deepEqual(ui, AGENT_LABELS);
    assert.deepEqual(['main', 'shipline:qa-bug-hunter', 'qa-bug-hunter', 'Explore'].map(agentName), ['Main chat', 'QA tester', 'qa-bug-hunter', 'Explore']);
  });
});
