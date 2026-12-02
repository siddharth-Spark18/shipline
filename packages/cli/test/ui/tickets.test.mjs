// The Jira ticket picker (3.0.0, part 2): GET /api/tickets and POST /api/tickets/refresh, the SSE event `tickets`, the
// internal probe and fetch runs of `claude -p` (against test/fixtures/fake-claude.mjs, never the real claude), the strict
// result parser, the cache and single-flight. Node 20+.
import { test, before, after, beforeEach, afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { makeRepo, removeDir } from '../helpers.mjs';
import { api, openEvents, sleep, startUi } from './helpers.mjs';
import { startChat, stopChat, useFakeClaude, waitUntil } from './chat-helpers.mjs';
import { fetchArgs, jiraSearchTools } from '../../src/ui/claude.mjs';
import { fetchPrompt, jqlFor, parseFetchResult } from '../../src/ui/tickets.mjs';

const CONNECTED = JSON.stringify([
  { name: 'shipline_ui', status: 'connected' },
  { name: 'claude.ai Atlassian', status: 'connected', source: 'claudeai' },
]);
const ENV_KEYS = [
  'FAKE_CLAUDE_MCP_SERVERS',
  'FAKE_CLAUDE_PROBE',
  'FAKE_CLAUDE_FETCH',
  'FAKE_CLAUDE_FETCH_RESULT',
  'FAKE_CLAUDE_FETCH_DELAY_MS',
  'SHIPLINE_TICKETS_FETCH_TIMEOUT_MS',
  'SHIPLINE_TICKETS_PROBE_TIMEOUT_MS',
];

const envelope = (result, extra = {}) => JSON.stringify({ type: 'result', is_error: false, result, ...extra });
const GOOD = JSON.stringify({
  site: 'https://acme.atlassian.net',
  tickets: [{ key: 'PROJ-1', title: 'First', status: 'To Do', statusCategory: 'todo', priority: 'High', updated: '2026-11-01T00:00:00Z', url: 'https://acme.atlassian.net/browse/PROJ-1' }],
});

describe('parseFetchResult', () => {
  test('a good envelope: only the known fields are kept, and a ticket without a string key and title is skipped', () => {
    const r = parseFetchResult(
      envelope(
        JSON.stringify({
          site: 'https://acme.atlassian.net/',
          tickets: [
            { key: 'PROJ-1', title: 'First', status: 'In Progress', statusCategory: 'indeterminate', priority: 'High', updated: '2026-11-01T00:00:00Z', url: 'https://acme.atlassian.net/browse/PROJ-1', secret: 'x' },
            { key: 'PROJ-2', title: 3 },
            { title: 'no key' },
            null,
            { key: 'PROJ-3', title: 'Bare' },
          ],
        }),
      ),
    );
    assert.equal(r.error, undefined);
    assert.equal(r.site, 'https://acme.atlassian.net');
    assert.deepEqual(r.tickets, [
      { key: 'PROJ-1', title: 'First', status: 'In Progress', statusCategory: 'in-progress', priority: 'High', updated: '2026-11-01T00:00:00.000Z', url: 'https://acme.atlassian.net/browse/PROJ-1' },
      { key: 'PROJ-3', title: 'Bare', status: '', statusCategory: null, priority: null, updated: null, url: null },
    ]);
  });

  test('one surrounding code fence is stripped', () => {
    assert.equal(parseFetchResult(envelope('```json\n' + GOOD + '\n```')).tickets.length, 1);
    assert.equal(parseFetchResult(envelope('```\n' + GOOD + '\n```')).tickets.length, 1);
    assert.equal(parseFetchResult(envelope('  ' + GOOD + '\n')).tickets.length, 1);
  });

  test('text around the JSON is ignored (a real Atlassian connector notice came after it)', () => {
    const notice = '\n\nYour Atlassian connection is using a deprecated V1 endpoint. Update it at https://mcp.atlassian.com/v2/mcp {see docs}.';
    assert.equal(parseFetchResult(envelope(GOOD + notice)).tickets.length, 1);
    assert.equal(parseFetchResult(envelope('Here you go: ' + GOOD)).tickets.length, 1);
    assert.equal(parseFetchResult(envelope('Note {not json} then ' + GOOD)).tickets.length, 1, 'a balanced non-JSON brace pair is skipped');
    const braces = JSON.stringify({ site: null, tickets: [{ key: 'A-1', title: 'Use } and { and \\" in titles' }] });
    assert.equal(parseFetchResult(envelope(braces + ' trailing')).tickets[0].title, 'Use } and { and \\" in titles');
  });

  test('partial JSON, a wrong shape, an error envelope and a non-string result are errors', () => {
    for (const bad of [
      envelope('Sorry, I could not search Jira.'),
      envelope(GOOD.slice(0, 30)),
      envelope('{"tickets":"none"}'),
      envelope('[]'),
      envelope('null'),
      envelope(GOOD, { is_error: true }),
      JSON.stringify({ type: 'result', is_error: false, result: { tickets: [] } }),
      JSON.stringify({ type: 'result', is_error: false }),
      'not json at all',
      '',
    ]) {
      assert.ok(parseFetchResult(bad).error, `should be an error: ${bad.slice(0, 50)}`);
    }
  });

  test('an unsafe site or ticket url becomes null', () => {
    const r = parseFetchResult(envelope(JSON.stringify({ site: 'javascript:alert(1)', tickets: [{ key: 'A-1', title: 't', url: 'javascript:alert(1)' }] })));
    assert.equal(r.site, null);
    assert.equal(r.tickets[0].url, null);
  });
});

describe('the fetch argv and prompt', () => {
  test('--allowedTools lists only the three search tools of the matched server, with MCP name sanitising', () => {
    const argv = fetchArgs({ serverName: 'claude.ai Atlassian' });
    assert.deepEqual(argv.slice(0, 7), ['-p', '--model', 'haiku', '--output-format', 'json', '--no-session-persistence', '--allowedTools']);
    assert.equal(argv.length, 8);
    assert.deepEqual(argv[7].split(','), [
      'mcp__claude_ai_Atlassian__searchJiraIssuesUsingJql',
      'mcp__claude_ai_Atlassian__getAccessibleAtlassianResources',
      'mcp__claude_ai_Atlassian__jira_search',
    ]);
    assert.deepEqual(jiraSearchTools('jira-local'), [
      'mcp__jira-local__searchJiraIssuesUsingJql',
      'mcp__jira-local__getAccessibleAtlassianResources',
      'mcp__jira-local__jira_search',
    ]);
  });

  test('the JQL and prompt carry the project filter only when one is set', () => {
    assert.equal(jqlFor(null), 'assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC');
    assert.equal(jqlFor('PROJ'), 'assignee = currentUser() AND statusCategory != Done AND project = PROJ ORDER BY updated DESC');
    assert.match(fetchPrompt('PROJ'), /AND project = PROJ ORDER BY updated DESC/);
    assert.doesNotMatch(fetchPrompt(null), /project =/);
    assert.match(fetchPrompt(null), /at most 50/);
  });
});

describe('GET /api/tickets against the fake claude', () => {
  let dir;
  let ui;
  let fake;
  let cache;
  let argvOut;

  const runs = () => fake.runs(argvOut);
  const fetches = () => runs().filter((r) => r.argv.includes('json'));
  const probes = () => runs().filter((r) => r.argv.includes('stream-json') && !r.argv.includes('--input-format'));
  const prompts = () => fake.records(argvOut).filter((r) => typeof r.prompt === 'string').map((r) => r.prompt);
  const settled = async () => {
    await waitUntil(async () => !(await api(ui, 'GET', '/api/tickets')).json.refreshing, 8000);
    return (await api(ui, 'GET', '/api/tickets')).json;
  };

  before(() => {
    dir = makeRepo({ commitInit: true });
    fake = useFakeClaude();
  });
  after(() => {
    fake.cleanup();
    removeDir(dir);
  });
  beforeEach(async () => {
    for (const k of ENV_KEYS) delete process.env[k];
    argvOut = fake.script('noop');
    process.env.FAKE_CLAUDE_MCP_SERVERS = CONNECTED;
    ui = await startUi(dir);
    cache = path.join(ui.home, 'jira-tickets.json');
    rmSync(cache, { force: true });
  });
  afterEach(async () => {
    if (ui) await ui.close();
    ui = null;
  });

  test('connected: a probe, then one haiku fetch; the list is cached (0600) and sent as the SSE event `tickets`', async () => {
    const ev = await openEvents(ui);
    try {
      const first = await api(ui, 'GET', '/api/tickets');
      assert.equal(first.status, 200);
      assert.equal(first.json.status, 'unknown');
      assert.equal(first.json.refreshing, true);
      assert.deepEqual(first.json.tickets, []);
      const event = await ev.waitFor((e) => e.type === 'tickets', 10_000);
      assert.equal(event.data.repoId, ui.repoId);
      assert.equal(event.data.status, 'connected');
      assert.equal(event.data.refreshing, false);
      assert.equal(event.data.tickets.length, 2);
    } finally {
      ev.close();
    }
    const r = (await api(ui, 'GET', '/api/tickets')).json;
    assert.equal(r.status, 'connected');
    assert.equal(r.project, null);
    assert.equal(r.site, 'https://acme.atlassian.net');
    assert.equal(r.error, null);
    assert.equal(r.refreshing, false);
    assert.ok(Date.parse(r.fetchedAt) > Date.now() - 60_000);
    assert.deepEqual(r.tickets[0], {
      key: 'PROJ-12',
      title: 'Add a todo list',
      status: 'In Progress',
      statusCategory: 'in-progress',
      priority: 'High',
      updated: '2026-11-28T10:00:00.000Z',
      url: 'https://acme.atlassian.net/browse/PROJ-12',
    });
    assert.equal(r.tickets[1].key, 'PROJ-7');
    assert.equal(r.tickets[1].url, null);

    const saved = JSON.parse(readFileSync(cache, 'utf8'));
    assert.equal(saved.lists.all.tickets.length, 2);
    if (process.platform !== 'win32') assert.equal(statSync(cache).mode & 0o777, 0o600);

    assert.equal(probes().length, 1);
    assert.equal(fetches().length, 1);
    const argv = fetches()[0].argv;
    assert.equal(argv[argv.indexOf('--allowedTools') + 1], jiraSearchTools('claude.ai Atlassian').join(','));
    assert.equal(argv[argv.indexOf('--model') + 1], 'haiku');
    assert.ok(argv.includes('--no-session-persistence'));
    for (const f of ['--mcp-config', '--permission-prompt-tool', '--input-format', '--session-id', '--resume'])
      assert.ok(!argv.includes(f), `${f} is not passed to the internal fetch`);
    assert.match(prompts()[0], /assignee = currentUser\(\) AND statusCategory != Done ORDER BY updated DESC/);
  });

  for (const [status, servers] of [
    ['needs-auth', [{ name: 'claude.ai Atlassian', status: 'needs-auth' }]],
    ['failed', [{ name: 'atlassian', status: 'failed' }]],
    ['missing', [{ name: 'shipline_ui', status: 'connected' }]],
  ]) {
    test(`probe: ${status} -> that status, no fetch, no tokens`, async () => {
      process.env.FAKE_CLAUDE_MCP_SERVERS = JSON.stringify(servers);
      await api(ui, 'GET', '/api/tickets');
      const r = await settled();
      assert.equal(r.status, status);
      assert.deepEqual(r.tickets, []);
      assert.equal(r.error, null);
      assert.equal(fetches().length, 0);
      assert.equal(probes().length, 1);
      // Asked again: the probe result is reused.
      await api(ui, 'GET', '/api/tickets');
      assert.equal(probes().length, 1);
    });
  }

  test('probe: a claude that never answers (the trust prompt) is killed at the timeout and reported as failed', async () => {
    process.env.FAKE_CLAUDE_PROBE = 'silent';
    process.env.SHIPLINE_TICKETS_PROBE_TIMEOUT_MS = '400';
    await ui.close();
    ui = await startUi(dir);
    await api(ui, 'GET', '/api/tickets');
    const r = await settled();
    assert.equal(r.status, 'failed');
    assert.match(r.error, /Open this folder in Claude Code once to trust it/);
    assert.equal(fetches().length, 0);
  });

  test('a chat init already names the servers, so no probe is run', async () => {
    // Start a real chat against the fake: its system/init lists the connected server.
    fake.script('reliability', { FAKE_CLAUDE_MCP_SERVERS: CONNECTED });
    argvOut = process.env.FAKE_CLAUDE_ARGV_OUT;
    fake.release(); // the script waits for this before its system/init
    const ev = await openEvents(ui);
    try {
      const id = await startChat(ui, ev, 'hello');
      await stopChat(ui, ev, id);
    } finally {
      ev.close();
    }
    await api(ui, 'GET', '/api/tickets');
    const r = await settled();
    assert.equal(r.status, 'connected');
    assert.equal(r.tickets.length, 2);
    assert.equal(probes().length, 0, 'the chat init was used instead of a probe');
    assert.equal(fetches().length, 1);
  });

  for (const mode of ['partial', 'shape', 'envelope-error', 'exit1']) {
    test(`fetch answer "${mode}" -> an error, no list written`, async () => {
      process.env.FAKE_CLAUDE_FETCH = mode;
      await api(ui, 'GET', '/api/tickets');
      const r = await settled();
      assert.equal(r.status, 'connected');
      assert.equal(typeof r.error, 'string');
      assert.deepEqual(r.tickets, []);
      assert.equal(r.fetchedAt, null);
      assert.throws(() => statSync(cache), { code: 'ENOENT' });
    });
  }

  for (const mode of ['fenced', 'prose']) {
    test(`a ${mode} answer is accepted`, async () => {
      process.env.FAKE_CLAUDE_FETCH = mode;
      await api(ui, 'GET', '/api/tickets');
      const r = await settled();
      assert.equal(r.error, null);
      assert.equal(r.tickets.length, 2);
    });
  }

  test('a fetch that hangs is killed at the timeout', async () => {
    process.env.FAKE_CLAUDE_FETCH = 'hang';
    process.env.SHIPLINE_TICKETS_FETCH_TIMEOUT_MS = '500';
    await ui.close();
    ui = await startUi(dir);
    const t0 = Date.now();
    await api(ui, 'GET', '/api/tickets');
    const r = await settled();
    assert.ok(Date.now() - t0 < 8000);
    assert.match(r.error, /too long/);
    assert.deepEqual(r.tickets, []);
  });

  test('a fresh cache is served without a fetch; a stale one starts a background fetch; Refresh always fetches', async () => {
    await api(ui, 'GET', '/api/tickets');
    await settled();
    assert.equal(fetches().length, 1);

    const again = await api(ui, 'GET', '/api/tickets');
    assert.equal(again.json.refreshing, false);
    assert.equal(again.json.tickets.length, 2, 'shown straight away');
    await sleep(200);
    assert.equal(fetches().length, 1, 'fresh: no new fetch');

    const saved = JSON.parse(readFileSync(cache, 'utf8'));
    saved.lists.all.fetchedAt = new Date(Date.now() - 20 * 60_000).toISOString();
    writeFileSync(cache, JSON.stringify(saved));
    const stale = await api(ui, 'GET', '/api/tickets');
    assert.equal(stale.json.refreshing, true, 'stale: a background fetch starts');
    assert.equal(stale.json.tickets.length, 2, 'the old list is still shown meanwhile');
    await settled();
    assert.equal(fetches().length, 2);

    const refresh = await api(ui, 'POST', '/api/tickets/refresh');
    assert.equal(refresh.status, 200);
    assert.equal(refresh.json.refreshing, true);
    await settled();
    assert.equal(fetches().length, 3, 'Refresh fetches even when the list is fresh');
  });

  test('one fetch per key: a second request joins the one in flight', async () => {
    process.env.FAKE_CLAUDE_FETCH_DELAY_MS = '600';
    const [a, b, c] = await Promise.all([
      api(ui, 'POST', '/api/tickets/refresh'),
      api(ui, 'POST', '/api/tickets/refresh'),
      api(ui, 'GET', '/api/tickets'),
    ]);
    for (const r of [a, b, c]) assert.equal(r.json.refreshing, true);
    await settled();
    assert.equal(fetches().length, 1);
    assert.equal(probes().length, 1);
  });

  test('jira_project filters the prompt and picks the cache key; changing it refetches', async () => {
    await api(ui, 'GET', '/api/tickets');
    let r = await settled();
    assert.equal(r.project, null);
    assert.doesNotMatch(prompts()[0], /project =/);

    const cfg = path.join(dir, '.shipline', 'config.yml');
    const original = readFileSync(cfg, 'utf8');
    try {
      writeFileSync(cfg, original + '\njira_project: PROJ\n');
      const started = await api(ui, 'GET', '/api/tickets');
      assert.equal(started.json.project, 'PROJ');
      assert.equal(started.json.refreshing, true, 'a different key has no list yet');
      assert.deepEqual(started.json.tickets, []);
      r = await settled();
      assert.equal(r.project, 'PROJ');
      assert.equal(fetches().length, 2);
      assert.match(prompts()[1], /AND project = PROJ ORDER BY updated DESC/);
      const saved = JSON.parse(readFileSync(cache, 'utf8'));
      assert.deepEqual(Object.keys(saved.lists).sort(), ['PROJ', 'all']);

      // An invalid key is ignored (all projects).
      writeFileSync(cfg, original + '\njira_project: "proj 1"\n');
      assert.equal((await api(ui, 'GET', '/api/tickets')).json.project, null);
    } finally {
      writeFileSync(cfg, original);
    }
  });

  test('?peek=1 reports what is known without starting a fetch (the chat top bar reads the Jira site this way)', async () => {
    const cold = await api(ui, 'GET', '/api/tickets?peek=1');
    assert.equal(cold.json.refreshing, false);
    assert.equal(cold.json.status, 'unknown');
    await sleep(200);
    assert.equal(probes().length + fetches().length, 0, 'nothing was run');
    await api(ui, 'GET', '/api/tickets');
    await settled();
    const warm = await api(ui, 'GET', '/api/tickets?peek=1');
    assert.equal(warm.json.site, 'https://acme.atlassian.net');
    assert.equal(warm.json.refreshing, false);
  });

  test('the routes need the session cookie, and POST the server origin', async () => {
    assert.equal((await api(ui, 'GET', '/api/tickets', { cookie: null })).status, 401);
    assert.equal((await api(ui, 'POST', '/api/tickets/refresh', { origin: 'http://evil.example' })).status, 403);
  });
});
