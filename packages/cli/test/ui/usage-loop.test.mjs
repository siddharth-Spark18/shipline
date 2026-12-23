// The usage refresh must not feed itself: a page refetches on the SSE event `usage`, and its GET refreshes the index.
// A scan that reads one file sends two events: the progress and the end.
import assert from 'node:assert/strict';
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import { registerProject } from '../../src/registry.mjs';
import { createUsage } from '../../src/ui/usage/routes.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const saved = { home: process.env.SHIPLINE_HOME, claude: process.env.CLAUDE_CONFIG_DIR };
let tmp, repo, session, n, usage, events;

const addLine = () => {
  n++;
  const line = {
    type: 'assistant',
    timestamp: new Date(1767225600000 + n * 1000).toISOString(),
    cwd: repo,
    sessionId: 'loop-1',
    requestId: `r${n}`,
    uuid: `u${n}`,
    message: {
      id: `m${n}`,
      model: 'claude-sonnet-5',
      content: [{ type: 'text', text: 'x' }],
      usage: { input_tokens: 10, output_tokens: 1 },
    },
  };
  appendFileSync(session, JSON.stringify(line) + '\n');
};

// A server whose one page refetches on every `usage` event, as packages/ui/src/lib/events.ts does.
function open(reuseMs) {
  events = 0;
  const app = {
    hub: {
      send: (type) => {
        if (type !== 'usage') return;
        events++;
        setTimeout(() => void get(), 1);
      },
    },
  };
  usage = createUsage(app, { reuseMs });
}
const get = () =>
  usage
    .routes()
    .find((r) => r.path === '/api/usage')
    .handler({ url: new URL('http://x/api/usage?range=all') });

before(() => {
  tmp = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'usage-loop-')));
  process.env.SHIPLINE_HOME = path.join(tmp, 'home');
  process.env.CLAUDE_CONFIG_DIR = path.join(tmp, 'claude');
  repo = path.join(tmp, 'repo');
  mkdirSync(repo, { recursive: true });
  registerProject(repo);
  const dir = path.join(tmp, 'claude', 'projects', 'p');
  mkdirSync(dir, { recursive: true });
  session = path.join(dir, 'loop-1.jsonl');
  writeFileSync(session, '');
  n = 0;
});
beforeEach(() => addLine());
after(() => {
  for (const [k, v] of [
    ['SHIPLINE_HOME', saved.home],
    ['CLAUDE_CONFIG_DIR', saved.claude],
  ])
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  rmSync(tmp, { recursive: true, force: true });
});

describe('the usage refresh', () => {
  test('a refresh that read nothing new sends no event', async () => {
    open(0);
    await get();
    await sleep(300);
    assert.equal(events, 2, 'the events of the one scan that read the new line, none for the refetches they caused');
    usage.stop();
  });

  test('a session file that keeps changing does not make an open page scan in a loop', async () => {
    open(60_000);
    const writer = setInterval(addLine, 5);
    await get();
    await sleep(300);
    clearInterval(writer);
    assert.equal(events, 2);
    usage.stop();
  });

  test('a change written during the reuse time still arrives', async () => {
    open(150);
    const before = (await get()).totals.requests;
    addLine();
    assert.equal((await get()).totals.requests, before, 'answered from the index');
    await sleep(600);
    assert.equal(events, 4, 'the later scan found the line and said so');
    assert.equal((await get()).totals.requests, before + 1);
    usage.stop();
  });
});
