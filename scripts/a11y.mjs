#!/usr/bin/env node
// `pnpm a11y`: the accessibility check. Builds the UI, starts the UI server on a scratch SHIPLINE_HOME with a fixture repo
// (scripts/a11y-fixture, Shipline committed on main) and the fake `claude` (packages/cli/test/fixtures), opens every page
// and state in headless Chromium and runs axe-core on it with the wcag2a, wcag2aa, wcag21a and wcag21aa tags, in light and
// dark, with the mocha palette and graphite. Any violation fails the run, printed with its rule, the element and the page.
// Reduced motion is on, so nothing is mid-animation when axe looks.
//
//   pnpm a11y                  build, then check everything
//   pnpm a11y --no-build       skip the UI build (packages/cli/ui-dist is used as it is)
//   pnpm a11y --only <text>    only the scenarios and states whose name contains <text>
//   pnpm a11y --no-phone       skip the 390x844 pass
//   pnpm a11y --reflow         also report pages that scroll sideways at 320 px (a warning, not a failure)
//   pnpm a11y --shots <dir>    also save a screenshot of every state and combination (to look at by eye)
//
// Chromium is found through PLAYWRIGHT_CHROMIUM_PATH, or in the playwright cache; if there is none the script says how to
// install it (`npx playwright install chromium`). Node 22+. Not part of the published package.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'packages', 'cli');
const FIXTURE = path.join(ROOT, 'scripts', 'a11y-fixture');
// A 1x1 PNG, the screenshot of a failed test case.
const TINY_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const FAKE_CLAUDE = path.join(CLI, 'test', 'fixtures', 'fake-claude.mjs');
const AXE = createRequire(import.meta.url).resolve('axe-core/axe.min.js');
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
const COMBOS = [
  { palette: 'mocha', dark: false },
  { palette: 'mocha', dark: true },
  { palette: 'graphite', dark: false },
  { palette: 'graphite', dark: true },
];
const DESKTOP = { width: 1280, height: 900 };
const PHONE = { width: 390, height: 844 };

const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const shots = args.includes('--shots')
  ? path.resolve(String(args[args.indexOf('--shots') + 1] || 'a11y-shots'))
  : '';
const only = args.includes('--only')
  ? String(args[args.indexOf('--only') + 1] || '').toLowerCase()
  : '';

const log = (m) => console.log(m);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- Chromium ----------

function findChromium() {
  const fromEnv = process.env.PLAYWRIGHT_CHROMIUM_PATH;
  if (fromEnv) {
    if (existsSync(fromEnv)) return fromEnv;
    console.error(`a11y: PLAYWRIGHT_CHROMIUM_PATH does not exist: ${fromEnv}`);
    process.exit(2);
  }
  const cache =
    process.env.PLAYWRIGHT_BROWSERS_PATH && process.env.PLAYWRIGHT_BROWSERS_PATH !== '0'
      ? process.env.PLAYWRIGHT_BROWSERS_PATH
      : process.platform === 'darwin'
        ? path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright')
        : process.platform === 'win32'
          ? path.join(
              process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
              'ms-playwright',
            )
          : path.join(os.homedir(), '.cache', 'ms-playwright');
  const rel = {
    darwin: [
      [
        'chrome-mac-arm64',
        'Google Chrome for Testing.app',
        'Contents',
        'MacOS',
        'Google Chrome for Testing',
      ],
      [
        'chrome-mac-x64',
        'Google Chrome for Testing.app',
        'Contents',
        'MacOS',
        'Google Chrome for Testing',
      ],
      ['chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'],
      ['chrome-mac-arm64', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'],
    ],
    win32: [
      ['chrome-win64', 'chrome.exe'],
      ['chrome-win', 'chrome.exe'],
    ],
    linux: [
      ['chrome-linux64', 'chrome'],
      ['chrome-linux', 'chrome'],
    ],
  }[process.platform] || [['chrome-linux', 'chrome']];
  let names = [];
  try {
    names = readdirSync(cache)
      .filter((n) => /^chromium-\d+$/.test(n))
      .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
  } catch {
    names = [];
  }
  for (const n of names)
    for (const r of rel) {
      const p = path.join(cache, n, ...r);
      if (existsSync(p)) return p;
    }
  console.error(
    [
      'a11y: no Chromium found.',
      '  Install one:       npx playwright install chromium',
      '  or point at one:   PLAYWRIGHT_CHROMIUM_PATH=/path/to/chrome pnpm a11y',
      `  (looked in ${cache})`,
    ].join('\n'),
  );
  process.exit(2);
}

// ---------- fixtures ----------

const git = (cwd, ...a) =>
  execFileSync('git', a, { cwd, stdio: ['ignore', 'pipe', 'pipe'] })
    .toString()
    .trim();

function makeFixtureRepo(scratch) {
  const dir = path.join(scratch, 'repo');
  cpSync(path.join(FIXTURE, 'repo'), dir, { recursive: true });
  git(dir, 'init', '-q');
  git(dir, 'checkout', '-q', '-b', 'main');
  git(dir, 'config', 'user.name', 'A11y Fixture');
  git(dir, 'config', 'user.email', 'a11y@example.com');
  git(dir, 'config', 'commit.gpgsign', 'false');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'initial');
  const r = spawnSync(
    process.execPath,
    [path.join(CLI, 'scripts', 'dev-cli.mjs'), 'init', '--dir', dir],
    {
      env: process.env,
      encoding: 'utf8',
    },
  );
  if (r.status !== 0) throw new Error(`shipline init failed: ${r.stderr || r.stdout}`);
  // The Preview tab's dev command: a small server that prints its URL (scripts/a11y-fixture/dev-app.mjs).
  setDevCommand(dir, `node ${JSON.stringify(path.join(FIXTURE, 'dev-app.mjs'))}`);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'shipline init');
  return dir;
}

/** Sets `commands.dev` in the fixture's config.yml (the server reads it when Start is pressed). */
function setDevCommand(dir, command) {
  const file = path.join(dir, '.shipline', 'config.yml');
  const text = readFileSync(file, 'utf8');
  const line = `  dev: ${JSON.stringify(command)}`;
  writeFileSync(
    file,
    /^ {2}dev:.*$/m.test(text)
      ? text.replace(/^ {2}dev:.*$/m, () => line)
      : text.replace(/^commands:\n/m, () => `commands:\n${line}\n`),
  );
}

/** Uncommitted work in the fixture repo (the Changes diff), and an untracked .env that worktrees copy. */
function dirtyFixtureRepo(dir) {
  writeFileSync(
    path.join(dir, 'src', 'index.js'),
    `import { formatRow } from './format.js';\n\nexport function exportRows(rows) {\n  const header = 'id,name';\n  return [header, ...rows.map(formatRow)].join('\\n');\n}\n`,
  );
  writeFileSync(
    path.join(dir, 'src', 'format.js'),
    `export function formatRow(row) {\n  return \`\${row.id},"\${row.name}"\`;\n}\n`,
  );
  writeFileSync(
    path.join(dir, 'src', 'quote.js'),
    `export const quote = (s) => \`"\${String(s).replaceAll('"', '""')}"\`;\n`,
  );
  cpSync(path.join(dir, 'assets', 'pixel.png'), path.join(dir, 'assets', 'shot.png'));
  writeFileSync(path.join(dir, '.env'), 'EXAMPLE=1\n');
}

// ---------- servers ----------

/** Starts `shipline ui` for the fixture repo with this env; resolves { url, base, stop }. */
async function startServer(env, dir, home, claudeConfig, { desktop = false } = {}) {
  // The desktop app's server (chats without a folder, the project card) is `startServer({ desktop: true })`, which the CLI's
  // `ui` command does not offer: it is started here directly. Its Trash is a folder next to the scratch home, never the Mac's.
  const trash = path.join(path.dirname(home), 'trash');
  const cmd = desktop
    ? [
        '--input-type=module',
        '-e',
        `import { startServer } from ${JSON.stringify(pathToFileURL(path.join(CLI, 'src', 'ui', 'server.mjs')).href)}; await startServer({ dir: ${JSON.stringify(dir)}, open: false, desktop: true, trash: async (file) => { const fs = await import('node:fs'); fs.mkdirSync(${JSON.stringify(trash)}, { recursive: true }); fs.renameSync(file, ${JSON.stringify(trash)} + '/' + Date.now() + '-' + file.split('/').pop()); } });`,
      ]
    : [path.join(CLI, 'scripts', 'dev-cli.mjs'), 'ui', '--dir', dir, '--no-open'];
  const child = spawn(
    process.execPath,
    cmd,
    {
      env: {
        ...process.env,
        SHIPLINE_HOME: home,
        CLAUDE_CONFIG_DIR: claudeConfig,
        SHIPLINE_CLAUDE_BIN: FAKE_CLAUDE,
        ...env,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let out = '';
  let err = '';
  child.stderr.on('data', (d) => (err += d));
  const url = await new Promise((resolve, reject) => {
    const t = setTimeout(
      () => reject(new Error(`the UI server did not start in 20 s:\n${out}\n${err}`)),
      20_000,
    );
    child.stdout.on('data', (d) => {
      out += d;
      const m = /(http:\/\/127\.0\.0\.1:\d+\/\?t=[0-9a-f]+#\/\S*)/.exec(out);
      if (m) {
        clearTimeout(t);
        resolve(m[1]);
      }
    });
    child.on('exit', (c) => reject(new Error(`the UI server exited (${c}):\n${out}\n${err}`)));
  });
  const base = new URL(url).origin;
  const repoId = /#\/new\/([0-9a-f]+)/.exec(url)?.[1];
  return {
    url,
    base,
    repoId,
    async stop() {
      child.removeAllListeners('exit');
      child.kill('SIGINT');
      await new Promise((resolve) => {
        const t = setTimeout(() => {
          child.kill('SIGKILL');
          resolve();
        }, 10_000);
        child.once('exit', () => {
          clearTimeout(t);
          resolve();
        });
      });
    },
  };
}

/**
 * A small Claude session for the Usage pages: a few requests today and yesterday, a repeated read, an error result, an
 * Agent call with its subagent file (and meta).
 */
function writeUsageSession(s, sessionId = 'a11y-usage-session') {
  const claudeConfig = path.join(path.dirname(s.home), 'claude-config');
  const dir = path.join(claudeConfig, 'projects', 'a11y-usage');
  mkdirSync(dir, { recursive: true });
  const day = 24 * 60 * 60 * 1000;
  const line = (o) => JSON.stringify({ cwd: s.fixture, sessionId, ...o });
  const usage = (i, o, cr, c5) => ({
    input_tokens: i,
    output_tokens: o,
    cache_read_input_tokens: cr,
    cache_creation: { ephemeral_5m_input_tokens: c5, ephemeral_1h_input_tokens: 0 },
  });
  const lines = [];
  [2, 1, 0].forEach((ago, n) => {
    const at = new Date(Date.now() - ago * day - 60_000).toISOString();
    lines.push(
      line({
        type: 'assistant',
        timestamp: at,
        requestId: `${sessionId}-req-${n}`,
        message: {
          id: `${sessionId}-msg-${n}`,
          model: n === 1 ? 'claude-sonnet-5-5' : 'claude-opus-5-5',
          usage: usage(1200 * (n + 1), 800, 40_000 * (n + 1), 3000),
          content: [
            { type: 'tool_use', id: `tool-${n}`, name: 'Read', input: { file_path: 'README.md' } },
          ],
        },
      }),
    );
    lines.push(
      line({
        type: 'user',
        timestamp: at,
        message: {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              tool_use_id: `tool-${n}`,
              content: 'x'.repeat(n === 2 ? 120_000 : 400),
            },
          ],
        },
      }),
    );
  });
  const at = new Date(Date.now() - 30_000).toISOString();
  lines.push(
    line({
      type: 'assistant',
      timestamp: at,
      requestId: `${sessionId}-req-agent`,
      message: {
        id: `${sessionId}-msg-agent`,
        model: 'claude-opus-5-5',
        usage: usage(900, 300, 20_000, 0),
        content: [
          {
            type: 'tool_use',
            id: 'tool-agent',
            name: 'Agent',
            input: { description: 'Look around', subagent_type: 'Explore' },
          },
        ],
      },
    }),
  );
  lines.push(
    line({
      type: 'user',
      timestamp: at,
      message: {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'tool-agent', content: 'Found it.', is_error: false },
        ],
      },
    }),
  );
  lines.push(
    line({
      type: 'user',
      timestamp: at,
      message: {
        role: 'user',
        content: [
          { type: 'tool_result', tool_use_id: 'tool-0', content: 'No such file', is_error: true },
        ],
      },
    }),
  );
  // A call a guardrail stopped: counted apart from errors.
  lines.push(
    line({
      type: 'assistant',
      timestamp: at,
      requestId: `${sessionId}-req-stop`,
      message: {
        id: `${sessionId}-msg-stop`,
        model: 'claude-opus-5-5',
        usage: usage(100, 50, 20_000, 0),
        content: [{ type: 'tool_use', id: 'tool-stop', name: 'Bash', input: { command: 'git push origin main' } }],
      },
    }),
    line({
      type: 'user',
      timestamp: at,
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'tool-stop', content: 'PreToolUse:Bash hook error: Shipline: no push to main', is_error: true }],
      },
    }),
  );
  writeFileSync(path.join(dir, `${sessionId}.jsonl`), lines.join('\n') + '\n');
  const sub = path.join(dir, sessionId, 'subagents');
  mkdirSync(sub, { recursive: true });
  const subLine = (o) =>
    JSON.stringify({ cwd: s.fixture, sessionId, isSidechain: true, agentId: 'a1', ...o });
  writeFileSync(
    path.join(sub, 'agent-a1.jsonl'),
    [
      subLine({ type: 'user', timestamp: at, message: { role: 'user', content: 'Look around' } }),
      subLine({
        type: 'assistant',
        timestamp: at,
        requestId: `${sessionId}-req-sub`,
        message: {
          id: `${sessionId}-msg-sub`,
          model: 'claude-haiku-4-5',
          usage: usage(300, 100, 5000, 0),
          content: [
            { type: 'tool_use', id: 'tool-sub', name: 'Grep', input: { pattern: 'usage' } },
          ],
        },
      }),
      subLine({
        type: 'user',
        timestamp: at,
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'tool-sub', content: 'src/a.js:1:usage' }],
        },
      }),
    ].join('\n') + '\n',
  );
  writeFileSync(
    path.join(sub, 'agent-a1.meta.json'),
    JSON.stringify({ agentType: 'Explore', description: 'Look around', toolUseId: 'tool-agent' }),
  );
}

/**
 * A chat that ran two agents (plan B, agent activity), as Claude Code would have written it: 14 short turns (so the minimap
 * shows), then a turn that started two agents, one finished (a 30-line result) and one not (a background one still going),
 * each with its transcript and meta in <session>/subagents/. The chat is added to the session index; the caller resumes it
 * so that the unfinished agent counts as running. Hand-made in the shape of Claude Code 2.1.347. Returns the chat id.
 */
async function writeAgentsSession(s) {
  const id = '5a11ed00-0000-4000-8000-0000000000a9';
  const claudeConfig = path.join(path.dirname(s.home), 'claude-config');
  const dir = path.join(claudeConfig, 'projects', 'a11y-agents');
  const sub = path.join(dir, id, 'subagents');
  mkdirSync(sub, { recursive: true });
  const t0 = Date.now() - 3 * 60 * 60 * 1000;
  let n = 0;
  const at = () => new Date(t0 + n++ * 40_000).toISOString();
  const line = (o) => JSON.stringify({ cwd: s.fixture, sessionId: id, timestamp: at(), ...o });
  const usage = (i, o, cr, c5) => ({
    input_tokens: i,
    output_tokens: o,
    cache_read_input_tokens: cr,
    cache_creation: { ephemeral_5m_input_tokens: c5, ephemeral_1h_input_tokens: 0 },
  });
  const lines = [];
  const reply = (k, content) =>
    line({
      type: 'assistant',
      uuid: `a11y-agents-a${k}`,
      requestId: `${id}-req-${k}`,
      message: {
        id: `${id}-msg-${k}`,
        model: 'claude-sonnet-5-5',
        usage: usage(900 + k, 400, 30_000, 2000),
        content,
      },
    });
  for (let k = 0; k < 14; k++) {
    lines.push(
      line({
        type: 'user',
        uuid: `a11y-agents-u${k}`,
        message: {
          role: 'user',
          content: `Question ${k + 1}: how does the export treat quotes?\nSecond line of the question.\nThird line.\nFourth line, left out of the preview.`,
        },
      }),
    );
    lines.push(
      reply(k, [
        {
          type: 'text',
          text: `Answer ${k + 1}. ${'The export wraps each field in quotes and doubles any quote inside it. '.repeat(6)}${
            k === 0
              ? '\n\n```js\nexport function quoteField(value) {\n  return `"${String(value).replaceAll(\'"\', \'""\')}"`; // doubles every quote, wraps the field, and keeps a long line here to check the wide layout\n}\n```\n\n| Field | Quoted | Doubled |\n| --- | --- | --- |\n| name | yes | no |\n| note | yes | yes |\n'
              : ''
          }`,
        },
      ]),
    );
  }
  lines.push(
    line({
      type: 'user',
      uuid: 'a11y-agents-u-last',
      message: {
        role: 'user',
        content: 'Run two agents in parallel: one to look around, one to watch the build.',
      },
    }),
  );
  lines.push(
    reply(100, [
      { type: 'text', text: 'Starting both agents.' },
      {
        type: 'tool_use',
        id: 'toolu_a11y_fin',
        name: 'Agent',
        input: { description: 'Look around the export code', subagent_type: 'explorer', prompt: 'Find the export code.' },
      },
      {
        type: 'tool_use',
        id: 'toolu_a11y_run',
        name: 'Agent',
        input: { description: 'Watch the build', subagent_type: 'watcher', prompt: 'Watch the build.' },
      },
    ]),
  );
  lines.push(
    line({
      type: 'user',
      uuid: 'a11y-agents-r1',
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'toolu_a11y_fin', content: 'Found it in src/index.js.' }],
      },
    }),
  );
  writeFileSync(path.join(dir, `${id}.jsonl`), lines.join('\n') + '\n');
  const subLine = (agentId, o) =>
    JSON.stringify({ sessionId: id, isSidechain: true, agentId, timestamp: at(), ...o });
  const toolUse = (tid, name, input) => ({
    type: 'assistant',
    message: { role: 'assistant', content: [{ type: 'tool_use', id: tid, name, input }] },
  });
  const toolResult = (tid, text) => ({
    type: 'user',
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: tid, content: text }] },
  });
  const listing = Array.from({ length: 30 }, (_, i) => `src/file-${i + 1}.js`).join('\n');
  writeFileSync(
    path.join(sub, 'agent-a11yfin01.jsonl'),
    [
      subLine('a11yfin01', { type: 'user', message: { role: 'user', content: 'Find the export code.' } }),
      subLine('a11yfin01', toolUse('tu-1', 'Bash', { command: 'ls src', description: 'List the sources' })),
      subLine('a11yfin01', toolResult('tu-1', listing)),
      subLine('a11yfin01', {
        type: 'assistant',
        message: { role: 'assistant', content: [{ type: 'text', text: 'The export lives in src/index.js.' }] },
      }),
    ].join('\n') + '\n',
  );
  writeFileSync(
    path.join(sub, 'agent-a11yfin01.meta.json'),
    JSON.stringify({
      agentType: 'explorer',
      description: 'Look around the export code',
      toolUseId: 'toolu_a11y_fin',
      spawnDepth: 1,
      requestShape: 'foreground',
      finished: true,
    }),
  );
  writeFileSync(
    path.join(sub, 'agent-a11yrun01.jsonl'),
    [
      subLine('a11yrun01', { type: 'user', message: { role: 'user', content: 'Watch the build.' } }),
      subLine('a11yrun01', toolUse('tu-2', 'Bash', { command: 'npm test', description: 'Run the tests' })),
    ].join('\n') + '\n',
  );
  writeFileSync(
    path.join(sub, 'agent-a11yrun01.meta.json'),
    JSON.stringify({
      agentType: 'watcher',
      description: 'Watch the build',
      toolUseId: 'toolu_a11y_run',
      spawnDepth: 1,
      requestShape: 'background',
      finished: false,
    }),
  );
  const { addChat } = await import(
    new URL('../packages/cli/src/ui/sessions.mjs', import.meta.url).href
  );
  const stamp = new Date().toISOString();
  addChat(s.fixture, {
    id,
    title: 'Two agents in parallel',
    created: stamp,
    last_active: stamp,
    task_dir: null,
    task_dirs: [],
    status: 'ended',
  });
  return id;
}

/**
 * A stored Live review of the chat s.chatId (or of the task `task`: { repoId, slug }): the record and the review session's own
 * JSONL (a question, an answer with a Read call and its result, and the final text), where Claude Code would have written them.
 * `auto` is the record's Auto verdict.
 */
function writeLiveReview(s, auto = null, task = null) {
  const claudeConfig = path.join(path.dirname(s.home), 'claude-config');
  const dir = path.join(claudeConfig, 'projects', 'a11y-live-review');
  mkdirSync(dir, { recursive: true });
  const sessionId = task ? randomUUID() : '5a11ed00-0000-4000-8000-000000000001';
  const key = task ? `task~${task.repoId}~${task.slug}` : `chat~${s.repoId}~${s.chatId}`;
  const at = new Date(Date.now() - 60_000).toISOString();
  const line = (o) =>
    JSON.stringify({
      sessionId,
      cwd: path.join(s.home, 'live-review', 'cwd'),
      timestamp: at,
      ...o,
    });
  writeFileSync(
    path.join(dir, `${sessionId}.jsonl`),
    [
      line({ type: 'user', uuid: 'r-u1', message: { role: 'user', content: 'What went wrong?' } }),
      line({
        type: 'assistant',
        uuid: 'r-a1',
        requestId: 'req-r1',
        message: {
          id: 'msg-r1',
          model: 'claude-haiku-4-5',
          usage: {
            input_tokens: 2400,
            output_tokens: 160,
            cache_read_input_tokens: 9000,
            cache_creation: { ephemeral_5m_input_tokens: 600, ephemeral_1h_input_tokens: 0 },
          },
          content: [
            { type: 'text', text: 'I will look at the chat transcript first.' },
            { type: 'tool_use', id: 'r-tool-1', name: 'Read', input: { file_path: 'README.md' } },
          ],
        },
      }),
      line({
        type: 'user',
        uuid: 'r-u2',
        message: {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'r-tool-1', content: '# Todo app' }],
        },
      }),
      line({
        type: 'assistant',
        uuid: 'r-a2',
        requestId: 'req-r2',
        message: {
          id: 'msg-r2',
          model: 'claude-haiku-4-5',
          usage: {
            input_tokens: 2600,
            output_tokens: 220,
            cache_read_input_tokens: 9600,
            cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 0 },
          },
          content: [
            {
              type: 'text',
              text: 'Nothing went wrong in this chat: the turn ended with a result and no tool errors.',
            },
          ],
        },
      }),
    ].join('\n') + '\n',
  );
  const reviews = path.join(s.home, 'live-review');
  mkdirSync(reviews, { recursive: true });
  const now = new Date().toISOString();
  writeFileSync(
    path.join(reviews, `${key}.json`),
    JSON.stringify({
      version: 1,
      key,
      target: task ? { kind: 'task', ...task } : { kind: 'chat', repoId: s.repoId, chatId: s.chatId },
      sessionId,
      model: 'haiku',
      created: now,
      updated: now,
      ...(auto ? { auto } : {}),
    }),
  );
}

// ---------- axe ----------

const violations = []; // { page, viewport, combo, rule, impact, help, target, summary }
const counts = new Map(); // page label -> number of checks
let checks = 0;

async function applyCombo(page, { palette, dark }) {
  await page.evaluate(
    ({ palette, dark }) => {
      const root = document.documentElement;
      root.dataset.palette = palette;
      root.classList.toggle('dark', dark);
      root.style.colorScheme = dark ? 'dark' : 'light';
    },
    { palette, dark },
  );
  await page.waitForTimeout(120);
}

async function axeCheck(page, label, viewport) {
  if (!(await page.evaluate(() => typeof window.axe !== 'undefined'))) {
    await page.addScriptTag({ path: AXE });
    // No transition is mid-way when axe reads a colour after the palette was switched.
    await page.addStyleTag({
      content: '*,*::before,*::after{transition:none!important;animation:none!important}',
    });
  }
  for (const combo of COMBOS) {
    await applyCombo(page, combo);
    const results = await page.evaluate(
      (tags) =>
        window.axe.run(document, {
          runOnly: { type: 'tag', values: tags },
          resultTypes: ['violations'],
        }),
      TAGS,
    );
    checks++;
    counts.set(label, (counts.get(label) || 0) + 1);
    if (shots) {
      mkdirSync(shots, { recursive: true });
      const name = `${label} ${viewport} ${combo.palette} ${combo.dark ? 'dark' : 'light'}`.replace(
        /[^\w.-]+/g,
        '-',
      );
      await page.screenshot({ path: path.join(shots, `${name}.png`) });
    }
    for (const v of results.violations) {
      for (const n of v.nodes) {
        violations.push({
          page: label,
          viewport,
          combo: `${combo.palette} ${combo.dark ? 'dark' : 'light'}`,
          rule: v.id,
          impact: v.impact,
          help: v.help,
          target: n.target.join(' '),
          summary: (n.failureSummary || '').split('\n').slice(1, 3).join(' ').trim(),
        });
      }
    }
  }
  await applyCombo(page, COMBOS[0]);
}

async function reflowCheck(page, label) {
  await page.setViewportSize({ width: 320, height: 700 });
  await page.waitForTimeout(150);
  const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (over > 1) reflow.push(`${label}: scrolls sideways by ${over}px at 320px`);
}
const reflow = [];

// ---------- the scenarios ----------

const MCP_CONNECTED = JSON.stringify([
  { name: 'shipline_ui', status: 'connected' },
  { name: 'claude.ai Atlassian', status: 'connected', source: 'claudeai' },
]);

/**
 * A scenario = a server (its env fixes what the fake claude does) and the states it can show. `prepare` makes the chats
 * the states need; `states` open a page on them. phone: also run at 390x844.
 */
function scenarios(ctx) {
  const { fixture, plain } = ctx;
  const S = [];
  const settle = async (page, ms = 500) => {
    await page.waitForLoadState('load');
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(ms);
  };
  const go = async (page, s, hash) => {
    await page.goto(`${s.base}/${hash}`);
    await settle(page);
  };
  // Stops the chat's dev server (the Preview states leave none running for the next state).
  const stopDev = (page, s) =>
    page.evaluate(
      (url) => fetch(url, { method: 'DELETE' }).then((r) => r.status),
      `${s.base}/api/repos/${s.repoId}/chats/${s.chatId}/dev`,
    );
  const dismissToasts = (page) =>
    page.evaluate(() =>
      document.querySelectorAll('[data-sonner-toast]').forEach((t) => t.remove()),
    );
  const isPhone = (page) => page.viewportSize().width < 768;
  // The side panel remembers its tabs per chat in localStorage: each state starts from a closed panel, so the one before it
  // doesn't decide what it shows.
  const freshPanel = (page) =>
    page.addInitScript(() => {
      try {
        for (const k of Object.keys(localStorage))
          if (k.startsWith('shipline.panel.tabs') || k === 'shipline.panel.open') localStorage.removeItem(k);
      } catch {}
    });
  // The side panel's Overview: the Overview tab of the expanded panel, Back on the phone's sheet, or the panel shown from the
  // header (the compact card on a laptop, the sheet on a phone).
  const showOverview = async (page) => {
    const tab = page.getByRole('tab', { name: 'Overview' });
    if (await tab.isVisible()) return tab.click();
    const back = page.getByRole('button', { name: 'Back', exact: true });
    if (await back.isVisible()) return back.click();
    // The panel button is always in the header's first line, with or without a pill (the header states assert it).
    const show = page.getByRole('button', { name: 'Show panel' });
    if (await show.isVisible()) await show.click();
    await page.getByRole('heading', { name: 'Overview', exact: true }).first().waitFor();
  };
  // An Overview row (Changes, Files, Preview, a subagent, a document) opens its tab.
  const PANEL = 'aside[aria-label="Task card"], aside[aria-label="Review panel"], [role="dialog"]';
  // Unfolds a list of the Overview (Subagents, Background tasks, Documents); the others fold.
  const openSection = async (page, title) => {
    const head = page.locator(PANEL).getByRole('button', { name: new RegExp(`^${title}`), expanded: false }).first();
    if (await head.isVisible()) await head.click();
  };
  const openRow = async (page, name, section) => {
    await showOverview(page);
    if (section) await openSection(page, section);
    await page.locator(PANEL).getByRole('button', { name }).first().click();
  };
  // The plan-approval chat, with the fixed plan question waiting (in the composer's dock, or the panel's approval bar).
  const planChat = async (page, s) => {
    await freshPanel(page);
    await go(page, s, `#/chat/${s.chatId}`);
    await page
      .getByText('Approve this plan and start building?')
      .first()
      .waitFor({ timeout: 15_000 });
  };

  const tickets = (name, extraEnv, ready) => ({
    name: `tickets ${name}`,
    env: { FAKE_CLAUDE_SCRIPT: 'noop', FAKE_CLAUDE_MCP_SERVERS: MCP_CONNECTED, ...extraEnv },
    states: [
      {
        name: `new chat, ticket picker ${name}`,
        phone: name === 'ok',
        async run(page, s) {
          await go(page, s, `#/new/${s.repoId}`);
          // The picker is a popover from the composer's Jira chip.
          await page
            .getByRole('button', { name: /Jira/ })
            .and(page.locator('[aria-haspopup="dialog"]'))
            .click({ timeout: 15_000 });
          await page
            .getByRole('dialog', { name: 'Your Jira tickets' })
            .getByText(ready)
            .first()
            .waitFor({ timeout: 15_000 });
          await settle(page, 300);
        },
      },
    ],
  });
  S.push(tickets('ok', { FAKE_CLAUDE_FETCH: 'ok' }, /PROJ-/));
  S.push(
    tickets(
      'empty',
      {
        FAKE_CLAUDE_FETCH_RESULT: JSON.stringify({
          site: 'https://acme.atlassian.net',
          tickets: [],
        }),
      },
      /No open tickets/,
    ),
  );
  S.push(
    tickets(
      'missing',
      { FAKE_CLAUDE_MCP_SERVERS: JSON.stringify([{ name: 'shipline_ui', status: 'connected' }]) },
      /Connect Jira/,
    ),
  );
  S.push(
    tickets(
      'needs-auth',
      {
        FAKE_CLAUDE_MCP_SERVERS: JSON.stringify([
          { name: 'claude.ai Atlassian', status: 'needs-auth' },
        ]),
      },
      /sign in again/,
    ),
  );
  S.push(tickets('error', { FAKE_CLAUDE_FETCH: 'envelope-error' }, /Couldn.t load your tickets/));

  // The pages that need no chat, and the chat with activity groups, the minimap and the composer.
  S.push({
    name: 'pages',
    env: { FAKE_CLAUDE_SCRIPT: 'normal-turn', FAKE_CLAUDE_MCP_SERVERS: MCP_CONNECTED },
    async prepare(s, api) {
      const r = await api('POST', `/api/repos/${s.repoId}/chats`, {
        message: 'Explain the repo, then run the tests',
        inCheckout: true,
      });
      s.chatId = r.id;
      await api.waitFor(async () => {
        const c = await api('GET', `/api/repos/${s.repoId}/chats/${r.id}`);
        return JSON.stringify(c.entries).includes('"result"') && !c.chat.busy;
      });
    },
    states: [
      {
        name: 'new chat',
        phone: true,
        async run(page, s) {
          await go(page, s, `#/new/${s.repoId}`);
        },
      },
      {
        name: 'chat: transcript, activity groups, minimap, composer, top bar',
        phone: true,
        async run(page, s) {
          await go(page, s, `#/chat/${s.chatId}`);
          await page.waitForSelector('[role="log"]');
          for (const b of await page.locator('button[aria-expanded="false"]').all()) {
            if (/Ran|Read|Edited|Worked/.test((await b.innerText().catch(() => '')) || ''))
              await b.click().catch(() => {});
          }
          await page.waitForTimeout(200);
        },
      },
      {
        name: 'chat: the … menu open',
        async run(page, s) {
          await go(page, s, `#/chat/${s.chatId}`);
          await page
            .locator('main header')
            .getByRole('button', { name: 'More', exact: true })
            .click();
          await page.waitForSelector('[role="menu"]');
        },
      },
      {
        name: 'chat: End chat dialog',
        async run(page, s) {
          await go(page, s, `#/chat/${s.chatId}`);
          await page
            .locator('main header')
            .getByRole('button', { name: 'More', exact: true })
            .click();
          await page.getByRole('menuitem', { name: 'End chat' }).click();
          await page.waitForSelector('[role="dialog"]');
        },
      },
      {
        name: 'all projects (overview)',
        phone: true,
        async run(page, s) {
          await go(page, s, '#/all');
          await page.getByRole('tab', { name: /^Board/, selected: true }).waitFor();
        },
      },
      {
        name: 'phone chats list',
        phoneOnly: true,
        async run(page, s) {
          await go(page, s, '#/chats');
        },
      },
      {
        name: 'setup maintenance',
        phone: true,
        async run(page, s) {
          await go(page, s, `#/setup/${s.repoId}/maintenance`);
          await page.waitForSelector('text=This machine');
        },
      },
      {
        name: 'setup allowed commands, three rules (one very long)',
        phone: true,
        async run(page, s) {
          const file = path.join(s.fixture, '.claude', 'settings.local.json');
          mkdirSync(path.dirname(file), { recursive: true });
          const long = `Bash(${Array.from({ length: 12 }, (_, i) => `git log --oneline --since=${i}.days.ago -- packages/cli/src/ui/some/very/long/path/${i}.mjs`).join(' && ')})`;
          writeFileSync(
            file,
            JSON.stringify(
              { permissions: { allow: ['Bash(git status:*)', 'Edit', long] } },
              null,
              2,
            ),
          );
          await go(page, s, `#/setup/${s.repoId}/allowed`);
          await page.waitForSelector('[aria-label="Remove rule Bash(git status:*)"]');
        },
      },
      {
        name: 'setup allowed commands, empty',
        phone: true,
        async run(page, s) {
          rmSync(path.join(s.fixture, '.claude', 'settings.local.json'), { force: true });
          await go(page, s, `#/setup/${s.repoId}/allowed`);
          await page.waitForSelector('text=No commands are always allowed');
        },
      },
      {
        name: 'chat: a long draft in the composer (stops at 40% of the window, buttons stay)',
        async run(page, s) {
          await go(page, s, `#/chat/${s.chatId}`);
          const box = page.getByRole('textbox', { name: 'Message' });
          await box.fill(
            `${Array.from({ length: 200 }, (_, i) => `line ${i}`).join('\n')}\n${'x'.repeat(2000)}`,
          );
          await page.waitForTimeout(150);
          const m = await page.evaluate(() => {
            const t = document
              .querySelector('textarea[aria-label="Message"]')
              .getBoundingClientRect();
            const send = [...document.querySelectorAll('button')]
              .find((b) => /^(Send|Queue)$/.test(b.getAttribute('aria-label') || ''))
              ?.getBoundingClientRect();
            return { t: t.height, h: window.innerHeight, sendBottom: send ? send.bottom : null };
          });
          if (m.t > m.h * 0.4 + 2) throw new Error(`composer grew to ${m.t}px of ${m.h}px`);
          if (m.sendBottom !== null && m.sendBottom > m.h)
            throw new Error('send button is off screen');
        },
      },
      {
        name: 'usage explorer, by task',
        phone: true,
        async run(page, s) {
          writeUsageSession(s);
          await go(page, s, '#/usage?range=7d&group=task');
          await page.waitForSelector('text=API-equivalent cost');
          await page.waitForSelector('text=Cost per day');
        },
      },
      {
        name: 'usage explorer, by tool with filter chips, all columns',
        phone: true,
        async run(page, s) {
          writeUsageSession(s);
          await go(page, s, `#/usage?range=all&group=tool&repo=${s.repoId}`);
          // The rows are a list until "Show all columns" turns them into the table with the tool columns.
          await page.getByRole('button', { name: 'Show all columns' }).click();
          // A phone shows each row as a collapsed card: open the first to check its tool columns too.
          if (page.viewportSize().width < 768) {
            await page.locator('li button[aria-expanded="false"]').first().click();
          }
          await page.waitForSelector('text=Est. result tokens', { state: 'attached' });
          await page.waitForSelector('[aria-label="Filters"]');
        },
      },
      {
        name: 'usage session page, subagent block open',
        phone: true,
        async run(page, s) {
          writeUsageSession(s);
          await go(page, s, `#/usage/session/${s.repoId}/a11y-usage-session`);
          await page.waitForSelector('text=By agent');
          await page.getByRole('button', { name: /The whole session/ }).click();
          // The block (on a phone the summary above it is a button named Explore too).
          await page.getByRole('button', { name: /Explore/ }).filter({ hasText: 'tool calls' }).click();
          await page.waitForSelector('text=Grep');
        },
      },
      {
        name: 'live review, empty',
        phone: true,
        async run(page, s) {
          await go(page, s, `#/review/chat/${s.repoId}/${s.chatId}`);
          // The tabs layout (a phone) opens on "What happened" when there is no conversation yet.
          if (isPhone(page)) await page.getByRole('tab', { name: 'Ask Claude' }).click();
          await page.waitForSelector('text=What happened so far?');
          await page.waitForSelector('[aria-label="Ask a question about this review"]');
        },
      },
      {
        name: 'live review, with a stored conversation',
        phone: true,
        async run(page, s) {
          writeLiveReview(s);
          await go(page, s, `#/review/chat/${s.repoId}/${s.chatId}`);
          await page.waitForSelector('text=Nothing went wrong in this chat');
          await page.waitForSelector('text=Review cost so far');
          await page.getByRole('main').getByRole('button', { name: 'More', exact: true }).click();
          await page.getByRole('menuitem', { name: 'What it can read' }).click();
          await page.waitForSelector('text=Code:');
        },
      },
      {
        name: 'live review, Ask Claude tab on the phone',
        phoneOnly: true,
        async run(page, s) {
          await go(page, s, `#/review/chat/${s.repoId}/${s.chatId}`);
          await page.getByRole('tab', { name: 'Ask Claude' }).click();
          await page.waitForSelector('[aria-label="Ask a question about this review"]');
        },
      },
      {
        name: 'live review, a transcript section open in What happened',
        phone: true,
        async run(page, s) {
          writeUsageSession(s, s.chatId);
          await go(page, s, `#/review/chat/${s.repoId}/${s.chatId}`);
          // Wide: "What happened" is always on the right. A phone has it in a tab.
          if (isPhone(page)) await page.getByRole('tab', { name: 'What happened' }).click();
          else await page.getByRole('complementary', { name: 'What happened' }).waitFor();
          await page.getByRole('button', { name: /The whole session/ }).click();
          await page.waitForSelector('[aria-label="Loading the transcript"]', {
            state: 'detached',
          });
          await page.waitForSelector('[aria-label="Ask about this chat"]');
        },
      },
      {
        name: 'live review list, with items',
        phone: true,
        // After the two review scenarios: the empty one needs the chat without a stored review.
        async run(page, s) {
          writeUsageSession(s);
          writeLiveReview(s);
          await go(page, s, '#/review');
          await page.waitForSelector('[aria-label="Tasks and chats"] a');
        },
      },
      {
        name: 'live review list, Auto on with a problem found',
        phone: true,
        // After the list scenario above; the settings file stays for the scenarios after it.
        async run(page, s) {
          writeUsageSession(s);
          writeLiveReview(s, {
            at: new Date().toISOString(),
            verdict: 'problem',
            summary: 'Two tool calls failed in a row',
            unseen: true,
          });
          writeFileSync(
            path.join(s.home, 'live-review', 'settings.json'),
            JSON.stringify({ mode: 'auto', dailyCapUsd: 2 }),
          );
          await go(page, s, '#/review');
          await page.waitForSelector('[aria-label="Tasks and chats"]');
          await page.waitForSelector('[aria-label="Tasks and chats"] >> text=Problem');
          await page.waitForSelector('text=Daily cap $');
          await page.waitForSelector('text=Spent today');
          await page.waitForSelector('text=problem found)', { state: 'attached' });
        },
      },
      {
        name: 'setup hub',
        phone: true,
        async run(page, s) {
          await go(page, s, `#/setup/${s.repoId}`);
          await page.waitForSelector('text=Setup');
        },
      },
      {
        name: 'setup guardrails',
        phone: true,
        async run(page, s) {
          await go(page, s, `#/setup/${s.repoId}/guardrails`);
          await page.getByRole('table', { name: 'Rails' }).waitFor();
        },
      },
      {
        name: 'setup agents and skills',
        phone: true,
        async run(page, s) {
          await go(page, s, `#/setup/${s.repoId}/agents`);
          await settle(page, 600);
        },
      },
      {
        name: 'setup phone access',
        phone: true,
        async run(page, s) {
          await go(page, s, `#/setup/${s.repoId}/phone`);
          await settle(page, 600);
        },
      },
      {
        name: 'setup: the Plans card, kept out of the repo',
        async run(page, s) {
          await go(page, s, `#/setup/${s.repoId}/config`);
          const field = page.getByLabel('Plans folder');
          await field.scrollIntoViewIfNeeded();
          await page.getByLabel(/Keep plans out of the repo/).click();
          await page.waitForSelector('[aria-label="Unsaved changes"]');
          await field.waitFor({ state: 'detached' });
        },
      },
      {
        name: 'setup commands, with a validation error and the save bar',
        phone: true,
        async run(page, s) {
          await go(page, s, `#/setup/${s.repoId}/config`);
          const field = page.getByLabel('Branch pattern');
          await field.fill('feature/no-slug-here');
          await page.waitForSelector('text=Must contain {slug}');
          await page.waitForSelector('[aria-label="Unsaved changes"]');
        },
      },
      {
        name: 'setup: the Dev server field in the Commands card',
        phone: true,
        async run(page, s) {
          await go(page, s, `#/setup/${s.repoId}/config`);
          const field = page.getByLabel('Dev server');
          await field.scrollIntoViewIfNeeded();
          await field.focus();
        },
      },
      {
        name: 'setup: appearance and phone cards (hub, scrolled)',
        async run(page, s) {
          await go(page, s, `#/setup/${s.repoId}`);
          await page.mouse.wheel(0, 2000);
          await page.waitForTimeout(200);
        },
      },
      {
        name: 'install screen',
        phone: true,
        async run(page, s) {
          const r = spawnSync(
            process.execPath,
            [path.join(CLI, 'scripts', 'dev-cli.mjs'), 'ui', '--dir', plain, '--no-open'],
            {
              env: { ...process.env, SHIPLINE_HOME: s.home },
              encoding: 'utf8',
            },
          );
          const url = /(http:\/\/127\.0\.0\.1:\d+\/\?t=[0-9a-f]+#\/\S*)/.exec(r.stdout)?.[1];
          if (!url) throw new Error(`no install URL from the handoff: ${r.stdout}${r.stderr}`);
          await page.goto(url);
          await settle(page, 800);
          await page.waitForSelector('text=/Install/i');
        },
      },
      {
        name: 'pairing page',
        phone: true,
        async run(page, s) {
          await page.goto(`${s.base}/pair?c=a11y-fixture-code`);
          await settle(page, 300);
        },
      },
      ...['not-paired', 'remote-off', 'wrong-tailscale-user'].map((code) => ({
        name: `not paired: ${code}`,
        phone: code === 'not-paired',
        async run(page, s) {
          await page.route('**/api/**', (route) =>
            route.fulfill({
              status: 403,
              contentType: 'application/json',
              body: JSON.stringify({
                error: { code, message: 'This device cannot use Shipline.' },
              }),
            }),
          );
          await page.goto(`${s.base}/`);
          await settle(page, 500);
        },
      })),
    ],
  });

  S.push({
    name: 'working turn',
    env: { FAKE_CLAUDE_SCRIPT: 'busy-turn', FAKE_CLAUDE_MCP_SERVERS: MCP_CONNECTED },
    async prepare(s, api) {
      const r = await api('POST', `/api/repos/${s.repoId}/chats`, {
        message: 'Do a long task',
        inCheckout: true,
      });
      s.chatId = r.id;
    },
    states: [
      {
        name: 'chat: working line',
        phone: true,
        async run(page, s) {
          await go(page, s, `#/chat/${s.chatId}`);
          await page.waitForSelector('text=/Thinking|Writing|Working/');
        },
      },
      {
        name: 'chat: two-row header with the live timer (phone: the details sheet)',
        phone: true,
        async run(page, s) {
          await go(page, s, `#/chat/${s.chatId}`);
          if (page.viewportSize().width < 768) {
            await page.getByRole('button', { name: 'Do a long task' }).click();
            await page.waitForSelector('[role="dialog"] [role="timer"]', { timeout: 15_000 });
          } else {
            await page.waitForSelector('[role="timer"]', { timeout: 15_000 });
          }
        },
      },
    ],
  });

  // Plan B: the header's second row, the agents card and tab, the minimap's preview. A resumed chat, so its unfinished agent
  // counts as running (the fake claude idles).
  S.push({
    name: 'agents',
    env: { FAKE_CLAUDE_SCRIPT: 'noop', FAKE_CLAUDE_MCP_SERVERS: MCP_CONNECTED },
    async prepare(s, api) {
      s.chatId = await writeAgentsSession(s);
      try {
        await api('POST', `/api/repos/${s.repoId}/chats/${s.chatId}/continue`, {});
        await api.waitFor(
          async () =>
            (await api('GET', `/api/repos/${s.repoId}/chats/${s.chatId}`)).chat.status === 'active',
        );
      } catch {
        // Not resumed: the unfinished agent shows as stopped, the states still run.
      }
    },
    states: [
      {
        name: 'chat: two-row header, agents card collapsed',
        phone: true,
        async run(page, s) {
          await go(page, s, `#/chat/${s.chatId}`);
          await page.waitForSelector('section[aria-label^="Agents ("]', { timeout: 15_000 });
          await page.waitForTimeout(500);
        },
      },
      {
        name: 'chat: agents card, one row expanded',
        phone: true,
        async run(page, s) {
          await go(page, s, `#/chat/${s.chatId}`);
          await page.waitForSelector('section[aria-label^="Agents ("]', { timeout: 15_000 });
          await page
            .locator('section[aria-label^="Agents ("] button[aria-expanded="false"]')
            .first()
            .click();
          await page.waitForSelector('text=Prompt', { timeout: 10_000 });
          await settle(page, 300);
        },
      },
      {
        name: 'chat: the side panel with Subagents unfolded',
        phone: true,
        async run(page, s) {
          await freshPanel(page);
          await go(page, s, `#/chat/${s.chatId}`);
          await showOverview(page);
          await openSection(page, 'Subagents');
          await page.locator(PANEL).getByRole('button', { name: /^explorer Look around/ }).first().waitFor();
          await settle(page, 300);
        },
      },
      {
        name: "chat: a subagent tab of the side panel (from the Overview's Subagents)",
        phone: true,
        async run(page, s) {
          await freshPanel(page);
          await go(page, s, `#/chat/${s.chatId}`);
          await openRow(page, /^explorer Look around the export code/, 'Subagents');
          await page
            .getByRole('heading', { name: 'explorer', level: 3 })
            .waitFor({ timeout: 10_000 });
          await settle(page, 300);
        },
      },
      {
        name: 'chat: a minimap preview card open',
        async run(page, s) {
          await go(page, s, `#/chat/${s.chatId}`);
          await page.waitForSelector('nav[aria-label="Messages"] button', { timeout: 15_000 });
          await page.locator('nav[aria-label="Messages"] button').first().hover();
          await page.waitForSelector('[role="tooltip"]');
        },
      },
    ],
  });

  const promptScenario = (script, label, ready, extra = {}) => ({
    name: `prompt ${label}`,
    env: { FAKE_CLAUDE_SCRIPT: script, FAKE_CLAUDE_MCP_SERVERS: MCP_CONNECTED },
    async prepare(s, api) {
      const r = await api('POST', `/api/repos/${s.repoId}/chats`, {
        message: 'Start',
        inCheckout: true,
      });
      s.chatId = r.id;
    },
    states: [
      {
        name: `chat: ${label}`,
        phone: true,
        async run(page, s) {
          await go(page, s, `#/chat/${s.chatId}`);
          await page.waitForSelector(ready, { timeout: 15_000 });
          await settle(page, 300);
        },
      },
      ...(extra.more || []),
    ],
  });
  S.push(
    promptScenario(
      'permission-turn',
      'permission prompt',
      '[role="radiogroup"][aria-label="Your answer"]',
      {
        more: [
          {
            name: 'chat: permission prompt, Deny row chosen (message field)',
            async run(page, s) {
              await go(page, s, `#/chat/${s.chatId}`);
              await page.waitForSelector('[role="radiogroup"][aria-label="Your answer"]');
              await page.getByRole('radio', { name: /^Deny/ }).focus();
              await page.keyboard.press('Escape');
              await page.waitForSelector('input[aria-label="Message for Claude"]');
            },
          },
          {
            // Headless Chromium reports notifications as denied: this page acts as if it was never asked.
            name: 'chat: permission prompt with the notifications toast',
            keepToasts: true,
            async run(page, s) {
              await page.addInitScript(() => {
                Object.defineProperty(Notification, 'permission', { get: () => 'default' });
                localStorage.removeItem('shipline.notify.bannerDismissed');
              });
              await go(page, s, `#/chat/${s.chatId}`);
              await page.waitForSelector('[role="radiogroup"][aria-label="Your answer"]');
              await page.waitForSelector(
                'text=Turn on notifications to hear when Claude needs you',
              );
              await settle(page, 600);
            },
          },
        ],
      },
    ),
  );
  // The same card when a Shipline guardrail asked: it names the guardrail (read from the guard hook's record of that call).
  const guardrailAsk = promptScenario(
    '../../../../../scripts/a11y-fixture/streams/guardrail-ask',
    'permission prompt from a guardrail',
    'text=Asked by the Shipline guardrail',
  );
  S.push({
    ...guardrailAsk,
    async prepare(s, api) {
      await guardrailAsk.prepare(s, api);
      const projects = path.join(s.home, 'projects');
      for (const d of readdirSync(projects)) {
        mkdirSync(path.join(projects, d, 'state'), { recursive: true });
        writeFileSync(
          path.join(projects, d, 'state', `${s.chatId}.decision.json`),
          JSON.stringify({ toolUseId: 'toolu_gr1', decision: 'ask', kind: 'rail', id: 'agent_config' }),
        );
      }
    },
  });
  // Several questions: answering the first (a row) goes on to the second, which has Previous; the last tab lists the answers.
  const secondQuestion = async (page, s) => {
    await go(page, s, `#/chat/${s.chatId}`);
    await page.getByRole('radio', { name: /^CSV/ }).click({ timeout: 15_000 });
    await page.getByRole('button', { name: 'Previous' }).waitFor();
    await page.getByRole('checkbox', { name: /^name/ }).click();
  };
  S.push(
    promptScenario(
      'relay-ask',
      'question prompt (single and multi-select tabs)',
      '[data-question-card]',
      {
        more: [
          {
            name: 'chat: several questions, the second with Previous and a ticked checkbox',
            phone: true,
            run: secondQuestion,
          },
          {
            name: 'chat: several questions, the Submit tab',
            phone: true,
            async run(page, s) {
              await secondQuestion(page, s);
              await page.getByRole('button', { name: 'Next' }).click();
              await page.getByText('Review your answers').waitFor();
            },
          },
        ],
      },
    ),
  );
  // One question, one answer (a stream of this script's own): bordered rows with a radio, no tabs.
  S.push(
    promptScenario(
      '../../../../../scripts/a11y-fixture/streams/question-one',
      'one question (radio rows, a recommended one)',
      '[data-question-card]',
      {
        more: [
          {
            name: 'chat: one question, Other typed',
            phone: true,
            async run(page, s) {
              await go(page, s, `#/chat/${s.chatId}`);
              await page.getByLabel(/^Other answer for: Where should/).fill('In the menu bar');
            },
          },
        ],
      },
    ),
  );
  S.push(
    promptScenario(
      'a11y-question-multi',
      'question prompt (checkboxes, Other)',
      '[data-question-card]',
      {
        more: [
          {
            name: 'chat: question prompt, Other typed',
            async run(page, s) {
              await go(page, s, `#/chat/${s.chatId}`);
              await page.waitForSelector('[data-question-card]');
              await page.getByLabel(/^Other answer for: Which columns/).fill('everything');
              await page.waitForTimeout(100);
            },
          },
        ],
      },
    ),
  );

  // A task is running and Claude is working (the fake never asks): the current step's dot beats.
  S.push({
    name: 'task working',
    env: { FAKE_CLAUDE_SCRIPT: 'a11y-plan-approval', FAKE_CLAUDE_MCP_SERVERS: MCP_CONNECTED },
    async prepare(s, api) {
      const r = await api('POST', `/api/repos/${s.repoId}/chats`, {
        message: 'Add a CSV export',
        inCheckout: true,
      });
      s.chatId = r.id;
      const taskDir = await api.waitFor(async () => {
        const c = await api('GET', `/api/repos/${s.repoId}/chats/${r.id}`);
        return c.chat.task_dir || null;
      });
      // A custom step in the task's own flow (as `stage.mjs start` copies it from config.yml): marked "Custom", set to ask,
      // with an agent and skills on its row.
      const file = path.join(taskDir, 'manifest.json');
      const manifest = JSON.parse(readFileSync(file, 'utf8'));
      if (!manifest.steps.some((x) => x.id === 'design-review')) {
        const at = manifest.steps.findIndex((x) => x.id === 'plan') + 1;
        manifest.steps.splice(at, 0, {
          id: 'design-review',
          name: 'Design review',
          status: 'pending',
          updated: new Date().toISOString(),
          custom: true,
          mode: 'ask',
          agent: 'design-agent',
          skills: ['house-style', 'api-conventions', 'interview-style', 'release-notes'],
          document: null,
        });
        writeFileSync(file, JSON.stringify(manifest, null, 2));
      }
    },
    states: [
      {
        name: 'task panel: compact card (the Overview with the task block), a custom step, Claude working',
        async run(page, s) {
          await go(page, s, `#/chat/${s.chatId}`);
          await page.waitForSelector('[aria-current="step"]');
          // Who works now is beside the current step; the steps don't list their agents and skills.
          await page.locator('[aria-current="step"]').getByText('Claude is working').waitFor();
          const task = page.getByRole('region', { name: 'Task', exact: true });
          if (await task.getByText(/api-conventions|\d skills|^Agent:/).count()) throw new Error('a step lists its agents or skills');
          await settle(page, 200);
        },
      },
      {
        name: 'task panel: the inline Changes card over the conversation (scrollbar at the window edge)',
        async run(page, s) {
          await go(page, s, `#/chat/${s.chatId}`);
          await page.waitForSelector('[aria-current="step"]');
          await settle(page, 200);
          // Pad the transcript so it scrolls, then the scroll box must reach the window's right edge.
          await page.evaluate(() => {
            const inner = document.querySelector('[role="log"] > div > div');
            for (let i = 0; i < 40; i++) {
              const p = document.createElement('p');
              p.textContent = `Filler line ${i} so the transcript scrolls under the card.`;
              inner.appendChild(p);
            }
          });
          const m = await page.evaluate(() => {
            const r = document.querySelector('[role="log"]').getBoundingClientRect();
            return {
              right: r.right,
              w: window.innerWidth,
              card: !!document.querySelector('aside[aria-label="Task card"]'),
            };
          });
          if (m.card && m.right < m.w - 1)
            throw new Error(`the conversation ends at ${m.right}px of ${m.w}px`);
        },
      },
    ],
  });

  // Watching QA (4.2.0 plan 7). The runner's files are written by hand: test-cases.json with `lastRun`, the lock with this
  // process's pid (a run that is alive) and the live folder with its state and picture.
  const qaCases = (statuses) =>
    ['Export the list as CSV', 'The Export button downloads the file', 'An empty list exports a header only'].map((title, i) => ({
      id: `TC-${i + 1}`,
      title,
      criterion: 'The user can export the list as CSV',
      type: i === 1 ? 'ui' : 'cli',
      expected: 'The file has a header row',
      run: i === 1 ? [{ step: 'goto', path: '/' }, { step: 'click', target: { role: 'button', name: 'Export' } }] : [{ step: 'command', command: 'node export.js' }],
      status: statuses[i],
      ...(statuses[i] === 'failed' ? { reason: 'click button "Export": Timed out waiting for the button' } : {}),
      evidence: [],
    }));
  const writeQa = async (page, s, lastRun, statuses, live, { alive = true } = {}) => {
    const liveDir = path.join(s.taskDir, '..', '..', 'ui', 'qa-live', path.basename(s.taskDir));
    writeFileSync(path.join(s.taskDir, 'qa-run.lock'), JSON.stringify({ pid: alive ? process.pid : 2147483646, at: 'x' }));
    rmSync(liveDir, { recursive: true, force: true });
    if (live) {
      mkdirSync(liveDir, { recursive: true });
      if (live.frame) {
        const p = await page.context().newPage();
        await p.setViewportSize({ width: 1280, height: 800 });
        await p.setContent('<body style="font:20px sans-serif;padding:40px"><h1>Export</h1><button style="font:inherit">Export</button><p>3 rows</p>');
        writeFileSync(path.join(liveDir, 'frame.jpg'), await p.screenshot({ type: 'jpeg', quality: 60 }));
        await p.close();
      }
      writeFileSync(path.join(liveDir, 'state.json'), JSON.stringify(live));
    }
    writeFileSync(path.join(s.taskDir, 'test-cases.json'), JSON.stringify({ version: 1, rounds: 0, lastRun, cases: qaCases(statuses) }));
  };
  const QA_GOING = { total: 3, done: 1, current: 'TC-2', passed: 1, failed: 0, notRun: 0, ended: null };
  const QA_PAGE = {
    phase: 'case',
    caseId: 'TC-2',
    title: 'The Export button downloads the file',
    type: 'ui',
    stepIndex: 1,
    steps: [{ text: 'go to /', ok: true }, { text: 'click button "Export"', ok: null }],
    command: null,
    output: '',
    frame: 3,
  };
  const watchQa = async (page, s) => {
    await go(page, s, `#/chat/${s.chatId}`);
    // The tab stays open between states (the side panel keeps its tabs per chat).
    const tab = page.locator('[data-review-panel]').getByRole('tab', { name: /^QA/ });
    const watch = page.getByRole('button', { name: 'Watch', exact: true }).first();
    await tab.or(watch).first().waitFor({ timeout: 15_000 });
    if (await tab.count()) await tab.click();
    else await watch.click();
  };
  S.push({
    name: 'watching QA',
    env: { FAKE_CLAUDE_SCRIPT: 'a11y-plan-approval', FAKE_CLAUDE_MCP_SERVERS: MCP_CONNECTED },
    async prepare(s, api) {
      const r = await api('POST', `/api/repos/${s.repoId}/chats`, { message: 'Add a CSV export', inCheckout: true });
      s.chatId = r.id;
      s.taskDir = await api.waitFor(async () => (await api('GET', `/api/repos/${s.repoId}/chats/${r.id}`)).chat.task_dir || null);
    },
    states: [
      {
        name: 'watching QA: the progress line and Watch at the Verify step in the task panel',
        async run(page, s) {
          await writeQa(page, s, QA_GOING, ['passed', 'running', 'not-run'], QA_PAGE);
          await go(page, s, `#/chat/${s.chatId}`);
          await page.getByRole('button', { name: '1 of 3 test cases' }).first().waitFor({ timeout: 15_000 });
          await page.getByRole('button', { name: 'Watch', exact: true }).first().waitFor();
        },
      },
      {
        name: 'watching QA: a page case, the picture and its steps',
        async run(page, s) {
          await writeQa(page, s, QA_GOING, ['passed', 'running', 'not-run'], QA_PAGE);
          await watchQa(page, s);
          const img = page.getByRole('img', { name: 'The page now: click button "Export"' });
          await img.waitFor({ timeout: 15_000 });
          if (!(await img.evaluate((el) => el.complete && el.naturalWidth === 1280))) throw new Error('the picture did not load');
        },
      },
      {
        name: 'watching QA: a command case with its output',
        async run(page, s) {
          await writeQa(page, s, { ...QA_GOING, current: 'TC-1', done: 0, passed: 0 }, ['running', 'not-run', 'not-run'], {
            ...QA_PAGE,
            caseId: 'TC-1',
            title: 'Export the list as CSV',
            type: 'cli',
            stepIndex: 0,
            steps: [{ text: 'run node export.js', ok: null }],
            command: 'node export.js',
            output: Array.from({ length: 60 }, (_, i) => `row ${i + 1} exported`).join('\n'),
            frame: 0,
          });
          await watchQa(page, s);
          await page.getByText('row 60 exported').waitFor({ timeout: 15_000 });
        },
      },
      {
        name: 'watching QA: starting the app',
        async run(page, s) {
          await writeQa(page, s, { ...QA_GOING, current: null, done: 0, passed: 0 }, ['not-run', 'not-run', 'not-run'], {
            ...QA_PAGE,
            phase: 'starting',
            caseId: null,
            title: null,
            type: null,
            steps: [],
            stepIndex: 0,
            frame: 0,
          });
          await watchQa(page, s);
          await page.getByText('Starting the app for QA...').waitFor({ timeout: 15_000 });
        },
      },
      {
        name: 'watching QA: the result, failed cases first (the run ended while watching)',
        async run(page, s) {
          await writeQa(page, s, QA_GOING, ['passed', 'running', 'not-run'], QA_PAGE);
          await watchQa(page, s);
          await page.getByRole('img', { name: /^The page now/ }).waitFor({ timeout: 15_000 });
          await writeQa(page, s, { ...QA_GOING, done: 3, current: null, passed: 2, failed: 1, ended: 'finished' }, ['passed', 'failed', 'passed'], null);
          await page.getByText('QA is done.').waitFor({ timeout: 15_000 });
        },
      },
      {
        name: 'watching QA: the run stopped before it finished',
        async run(page, s) {
          await writeQa(page, s, QA_GOING, ['passed', 'running', 'not-run'], QA_PAGE);
          await watchQa(page, s);
          await page.getByRole('img', { name: /^The page now/ }).waitFor({ timeout: 15_000 });
          await writeQa(page, s, QA_GOING, ['passed', 'running', 'not-run'], null, { alive: false });
          await page.getByText('The run stopped before it finished.').waitFor({ timeout: 15_000 });
        },
      },
    ],
  });

  // The plan-approval chat: the task's documents written, then the fake claude asks the fixed plan question.
  const preparePlanChat = async (s, api) => {
    const r = await api('POST', `/api/repos/${s.repoId}/chats`, {
      message: 'Add a CSV export',
      inCheckout: true,
    });
    s.chatId = r.id;
    // This chat's own task (an earlier scenario may have left another task in the fixture repo).
    const taskDir = await api.waitFor(async () => {
      const c = await api('GET', `/api/repos/${s.repoId}/chats/${r.id}`);
      return c.chat.task_dir || null;
    });
    // The plan and wireframes go where the task keeps them (task.docs: docs/plans/<task>.md in the repo); the
    // verification stays in the task folder.
    const docs = JSON.parse(readFileSync(path.join(taskDir, 'manifest.json'), 'utf8')).task.docs;
    const target = (f) =>
      docs && f === 'plan.md'
        ? path.join(s.fixture, docs.plan)
        : docs && f === 'wireframes.html'
          ? path.join(s.fixture, docs.wireframes)
          : path.join(taskDir, f);
    for (const f of ['plan.md', 'verification.md', 'wireframes.html']) {
      mkdirSync(path.dirname(target(f)), { recursive: true });
      cpSync(path.join(FIXTURE, 'task', f), target(f));
    }
    // QA's test cases with the runner's results: one passed, one failed with a screenshot and command output, one not run.
    mkdirSync(path.join(taskDir, 'evidence'), { recursive: true });
    writeFileSync(path.join(taskDir, 'evidence', 'TC-2-1.png'), Buffer.from(TINY_PNG, 'base64'));
    writeFileSync(
      path.join(taskDir, 'test-cases.json'),
      JSON.stringify({
        version: 1,
        rounds: 1,
        adjusted: [],
        cases: [
          {
            id: 'TC-1',
            title: 'Export the list as CSV',
            criterion: 'The user can export the list as CSV',
            type: 'api',
            expected: 'The export command exits 0 and prints a header row',
            run: [{ step: 'command', command: 'node export.js --csv', expectOutput: 'id,name' }],
            status: 'passed',
            round: 1,
            evidence: [{ kind: 'output', command: 'node export.js --csv', exit: 0, output: 'id,name\n1,Ada\n' }],
          },
          {
            id: 'TC-2',
            title: 'The Export button downloads the file',
            criterion: 'Export is one click from the list',
            type: 'ui',
            expected: 'A download starts after one click on Export',
            run: [
              { step: 'goto', path: '/' },
              { step: 'click', target: { role: 'button', name: 'Export' } },
              { step: 'shot', caption: 'After clicking Export' },
            ],
            status: 'failed',
            reason: 'click button "Export": Timed out waiting for the button',
            round: 1,
            evidence: [
              { kind: 'step', text: 'go to /', ok: true },
              { kind: 'step', text: 'click button "Export"', ok: false, error: 'Timed out waiting for the button' },
              { kind: 'screenshot', path: 'evidence/TC-2-1.png', caption: 'Failed: click button "Export"' },
            ],
          },
          {
            id: 'TC-3',
            title: 'An empty list exports a header only',
            criterion: 'Edge case: the list is empty',
            type: 'unit',
            expected: 'Only the header row is written',
            run: [{ step: 'command', command: 'pnpm test -- -t "empty export"' }],
            status: 'not-run',
            reason: "You didn't approve its commands",
            evidence: [],
          },
        ],
      }),
    );
    writeFileSync(s.release, 'go');
    await api.waitFor(
      async () => (await api('GET', `/api/repos/${s.repoId}/chats/${r.id}`)).entries.length > 2,
    );
  };

  // Plan approval: the task's documents are written first, then the fake claude asks the fixed plan question.
  S.push({
    name: 'plan approval and the review panel',
    env: { FAKE_CLAUDE_SCRIPT: 'a11y-plan-approval', FAKE_CLAUDE_MCP_SERVERS: MCP_CONNECTED },
    prepare: preparePlanChat,
    states: [
      {
        // A laptop: the panel opens on plan.md by itself and the question waits in the composer's dock. A phone: the panel
        // stays shut and shows a pill; the pill opens plan.md in the sheet, with the approval bar at its foot.
        name: 'plan approval: panel opens on plan.md (phone: from the pill, with the approval bar)',
        phone: true,
        async run(page, s) {
          await planChat(page, s);
          if (isPhone(page)) {
            await page
              .getByRole('button', { name: /^Plan ready to review/ })
              .first()
              .click();
            await page.waitForSelector('[aria-label="Your approval"]', { timeout: 15_000 });
          }
          await page.waitForSelector('text=Plan: add a CSV export');
          if (!isPhone(page)) {
            const focused = await page.evaluate(
              () => document.activeElement?.closest('[data-review-panel]') !== null,
            );
            if (focused) throw new Error('auto-open moved keyboard focus into the panel');
          }
          await settle(page, 200);
        },
      },
      {
        name: 'panel: file view and the File / Diff switch (a path in plan.md)',
        async run(page, s) {
          await planChat(page, s);
          const panel = page.locator('[data-review-panel]');
          await panel.getByRole('button', { name: 'src/index.js' }).first().click();
          await panel.locator('[role="group"][aria-label="File or diff"]').waitFor();
          await panel.getByRole('button', { name: 'File', exact: true }).click();
          await panel.getByText('exportRows').first().waitFor();
        },
      },
      {
        name: 'panel: image view',
        async run(page, s) {
          await planChat(page, s);
          // plan.md names assets/shot.png in its text; its path button opens it.
          const link = page
            .locator('[data-review-panel]')
            .getByRole('button', { name: 'assets/shot.png' });
          if (await link.count()) await link.first().click();
          else throw new Error('plan.md has no assets/shot.png link');
          await page.waitForSelector('img[alt="assets/shot.png"]');
        },
      },
      {
        name: 'panel: changes diff, unified and split, stepping with j',
        async run(page, s) {
          await planChat(page, s);
          await openRow(page, /^Changes/);
          const panel = page.locator('[data-review-panel]');
          await panel.locator('[aria-label="Changed files"]').waitFor();
          await panel.getByRole('button', { name: 'Split', exact: true }).first().click();
          await panel.locator('[aria-label="Changed files"] button').first().focus();
          await page.keyboard.press('j');
          await page.waitForTimeout(200);
        },
      },
      {
        // At full view the chat (and its composer dock) is hidden: the approval is the bar at the panel's foot.
        name: 'panel: full view, the approval bar at its foot',
        async run(page, s) {
          await planChat(page, s);
          await page.getByRole('button', { name: 'Full view' }).click();
          await page.waitForSelector('[aria-label="Your approval"]');
          await page.waitForTimeout(200);
        },
      },
      {
        name: 'panel: Documents, verification.md open',
        phone: true,
        async run(page, s) {
          await planChat(page, s);
          await openRow(page, /^verification\.md/, 'Documents');
          await page.waitForSelector('text=Verification');
        },
      },
      {
        name: 'panel: full view on the Overview, the task block with Needs you',
        async run(page, s) {
          await planChat(page, s);
          await page.getByRole('button', { name: 'Full view' }).click();
          await showOverview(page);
          await page
            .getByText('Needs you', { exact: true })
            .locator('visible=true')
            .first()
            .waitFor();
          await settle(page, 200);
        },
      },
      {
        name: 'panel: the Overview with every list folded, and the task block folded',
        phone: true,
        async run(page, s) {
          await planChat(page, s);
          await showOverview(page);
          const panel = page.locator(PANEL);
          await panel.getByRole('button', { name: /^Documents/, expanded: false }).first().waitFor();
          await page.getByRole('region', { name: 'Task', exact: true }).getByRole('button', { expanded: true }).first().click();
          await settle(page, 300);
        },
      },
      {
        name: "panel: the Overview's Documents section (rows with step chips)",
        phone: true,
        async run(page, s) {
          await planChat(page, s);
          await showOverview(page);
          await openSection(page, 'Documents');
          await page.getByRole('region', { name: /^Documents \(/ }).waitFor();
          await page.waitForSelector('text=/updated/');
        },
      },
      {
        name: 'panel: the Test cases tab (passed, failed with a screenshot, not run), one case expanded',
        phone: true,
        async run(page, s) {
          await planChat(page, s);
          await openRow(page, /^test-cases\.md/, 'Documents');
          const section = page.getByRole('region', { name: 'Test cases' });
          await section.waitFor();
          await section.getByRole('button', { name: /TC-2/ }).click();
          await section.getByRole('img', { name: /Failed: click button/ }).waitFor();
          await section.getByRole('button', { name: /TC-1/ }).click();
          await section.getByText('id,name').first().waitFor();
          await settle(page, 200);
        },
      },
      {
        name: 'panel: an open document with checklists (verification.md)',
        async run(page, s) {
          await planChat(page, s);
          await openRow(page, /^verification\.md/, 'Documents');
          await page.waitForSelector('[role="img"][aria-label="Done"]');
        },
      },
      {
        name: 'panel: Preview stopped',
        phone: true,
        async run(page, s) {
          await planChat(page, s);
          await openRow(page, /^Preview/);
          await page.getByRole('button', { name: 'Start', exact: true }).waitFor();
        },
      },
      {
        name: 'panel: Preview running and embedded',
        async run(page, s) {
          await planChat(page, s);
          await openRow(page, /^Preview/);
          await page.getByRole('button', { name: 'Start', exact: true }).click();
          await page.waitForSelector('text=http://localhost:', { timeout: 15_000 });
          await page.getByRole('switch', { name: 'Show preview' }).click();
          await page.waitForSelector('iframe[title="App preview"]');
          await settle(page, 400);
        },
        after: (page, s) => stopDev(page, s),
      },
      {
        name: 'panel: Preview running on the phone (no embed)',
        phoneOnly: true,
        async run(page, s) {
          await planChat(page, s);
          await openRow(page, /^Preview/);
          await page.getByRole('button', { name: 'Start', exact: true }).click();
          await page.waitForSelector('text=http://localhost:', { timeout: 15_000 });
          await page.waitForSelector('text=localhost opens only on the computer running Shipline');
        },
        after: (page, s) => stopDev(page, s),
      },
      {
        name: 'panel: Preview crashed',
        async run(page, s) {
          setDevCommand(
            s.fixture,
            `node -e "console.log('compiling'); console.error('boom'); process.exit(3)"`,
          );
          await planChat(page, s);
          await openRow(page, /^Preview/);
          await page.getByRole('button', { name: 'Start', exact: true }).click();
          await page.waitForSelector('text=Exited with code 3', { timeout: 15_000 });
          await settle(page, 200);
        },
        async after(page, s) {
          setDevCommand(s.fixture, `node ${JSON.stringify(path.join(FIXTURE, 'dev-app.mjs'))}`);
          await stopDev(page, s);
        },
      },
      {
        name: 'panel: Preview started by Claude',
        async run(page, s) {
          await planChat(page, s);
          await openRow(page, /^Preview/);
          await page.getByRole('button', { name: 'Start', exact: true }).waitFor();
          // What the card's Start does: the route marks the server as started on Claude's behalf.
          await page.evaluate(
            ([url, command]) =>
              fetch(url, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ command, save: false }),
              }).then((r) => r.status),
            [
              `${s.base}/api/repos/${s.repoId}/chats/${s.chatId}/dev/command`,
              `node ${JSON.stringify(path.join(FIXTURE, 'dev-app.mjs'))}`,
            ],
          );
          await page.waitForSelector('text=Started by Claude', { timeout: 15_000 });
          await settle(page, 200);
        },
        after: (page, s) => stopDev(page, s),
      },
      {
        name: 'panel: wireframes.html in the sandboxed iframe',
        async run(page, s) {
          await planChat(page, s);
          await openRow(page, /^wireframes\.html/, 'Documents');
          await page.waitForSelector('iframe[sandbox="allow-scripts"]');
          await page.waitForTimeout(400);
        },
      },
      {
        name: 'panel: resize handle focused',
        async run(page, s) {
          await planChat(page, s);
          await page.waitForSelector('[role="separator"]:not([aria-label="Resize sidebar"])');
          await page.locator('[role="separator"]:not([aria-label="Resize sidebar"])').focus();
          await page.keyboard.press('ArrowLeft');
        },
      },
      {
        // A laptop: Esc takes the expanded panel back to the compact card. A phone: Back takes the sheet to its Overview.
        name: 'compact card (Esc from the expanded panel; phone: Back to the Overview)',
        phone: true,
        async run(page, s) {
          await planChat(page, s);
          if (isPhone(page)) {
            await page
              .getByRole('button', { name: /^Plan ready to review/ })
              .first()
              .click();
            await page.getByRole('button', { name: 'Back', exact: true }).click();
          } else {
            await page.waitForSelector('[data-review-panel]');
            await page.keyboard.press('Escape');
            await page.getByRole('button', { name: 'Expand the panel' }).waitFor();
          }
          await page.waitForTimeout(250);
        },
      },
    ],
  });

  S.push({
    name: 'commit approval',
    env: { FAKE_CLAUDE_SCRIPT: 'a11y-commit-approval', FAKE_CLAUDE_MCP_SERVERS: MCP_CONNECTED },
    async prepare(s, api) {
      const r = await api('POST', `/api/repos/${s.repoId}/chats`, {
        message: 'Finish up',
        inCheckout: true,
      });
      s.chatId = r.id;
    },
    states: [
      {
        // A laptop: the Changes diff opens by itself beside the question. A phone: the pill opens it with the approval bar.
        name: 'commit approval: the Changes diff in the panel',
        phone: true,
        async run(page, s) {
          await freshPanel(page);
          await go(page, s, `#/chat/${s.chatId}`);
          await page
            .getByText('Ready to commit and raise the PR?')
            .first()
            .waitFor({ timeout: 15_000 });
          if (isPhone(page)) {
            await page
              .getByRole('button', { name: /^Ready to commit/ })
              .first()
              .click();
            await page.waitForSelector('[aria-label="Your approval"]', { timeout: 15_000 });
          }
          await page.waitForSelector('[aria-label="Changed files"]', { timeout: 15_000 });
          await settle(page, 300);
        },
      },
    ],
  });

  // The chat header (two lines) and the Changes view on a branch. The chat is the plan-approval one on a feature branch with a
  // commit, a fake `gh` that finds its pull request (#31, base main), a ticket key and a 120-character title, so every item of the
  // header is present at once.
  const branchName = 'feat/csv-export-for-large-files';
  const ghScript = path.join(path.dirname(fixture), 'fake-gh.mjs');
  writeFileSync(
    ghScript,
    `#!/usr/bin/env node\nconsole.log(JSON.stringify({ number: 31, url: 'https://github.com/acme/app/pull/31', state: 'OPEN', baseRefName: 'main' }));\n`,
  );
  chmodSync(ghScript, 0o755);
  const onBranch = (s) => {
    let made = true;
    try {
      git(s.fixture, 'rev-parse', '--verify', '-q', branchName);
    } catch {
      made = false;
    }
    if (made) git(s.fixture, 'checkout', '-q', branchName);
    else {
      git(s.fixture, 'checkout', '-q', '-b', branchName);
      mkdirSync(path.join(s.fixture, 'docs'), { recursive: true });
      writeFileSync(
        path.join(s.fixture, 'docs', 'csv-notes.md'),
        '# CSV export notes\n\nRows are streamed so large files do not fill memory.\n',
      );
      git(s.fixture, 'add', 'docs/csv-notes.md');
      git(s.fixture, 'commit', '-q', '-m', 'docs: csv export notes');
    }
  };
  const offBranch = (s) => git(s.fixture, 'checkout', '-q', 'main');
  const LONG_TITLE =
    'Fix the CSV export so very large files stream to the browser without running out of memory or freezing the page';
  // Every item of the header must sit inside it: nothing overflows, and no two siblings of a line overlap.
  const assertHeaderFits = async (page, what) => {
    const problems = await page.evaluate(() => {
      const back = [...document.querySelectorAll('button')].find(
        (b) => b.getAttribute('aria-label') === 'Back to chats',
      );
      const root = document.querySelector('main header') || back?.closest('.border-b');
      if (!root) return ['no header found'];
      const out = [];
      const box = (el) => el.getBoundingClientRect();
      const shown = (el) => {
        const r = box(el);
        const st = getComputedStyle(el);
        return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none';
      };
      const hr = box(root);
      if (root.scrollWidth > root.clientWidth + 1) out.push('the header scrolls sideways');
      for (const el of root.querySelectorAll('*')) {
        if (!shown(el)) continue;
        const r = box(el);
        if (r.left < hr.left - 1 || r.right > hr.right + 1 || r.right > innerWidth + 1)
          out.push(`${el.tagName} "${(el.textContent || el.getAttribute('aria-label') || '').slice(0, 24)}" is outside the header`);
        if (getComputedStyle(el).display.includes('flex')) {
          const kids = [...el.children].filter(shown).map((k) => [k, box(k)]);
          for (let i = 0; i < kids.length; i++)
            for (let j = i + 1; j < kids.length; j++) {
              const a = kids[i][1];
              const b = kids[j][1];
              if (a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1)
                out.push(`two items overlap: "${(kids[i][0].textContent || '').slice(0, 20)}" and "${(kids[j][0].textContent || '').slice(0, 20)}"`);
            }
        }
      }
      const panel = [...root.querySelectorAll('button')].find((b) =>
        /^(Show|Hide) panel$/.test(b.getAttribute('aria-label') || ''),
      );
      if (panel) {
        const r = box(panel);
        if (r.left < 0 || r.right > innerWidth) out.push('the panel button is off screen');
      }
      return out;
    });
    if (problems.length) throw new Error(`${what}: ${[...new Set(problems)].slice(0, 4).join('; ')}`);
  };
  const closedCard = (page) =>
    page.addInitScript(() => {
      try {
        localStorage.setItem('shipline.chat.card', 'closed');
      } catch {}
    });
  // The card's choice is kept in localStorage, which a browser context shares between pages: states say which they want.
  const cardPref = (page, value) =>
    page.addInitScript((v) => {
      try {
        localStorage.setItem('shipline.chat.card', v);
      } catch {}
    }, value);
  S.push({
    name: 'chat header and branch changes',
    env: {
      FAKE_CLAUDE_SCRIPT: 'a11y-plan-approval',
      FAKE_CLAUDE_MCP_SERVERS: MCP_CONNECTED,
      SHIPLINE_GH_BIN: ghScript,
    },
    async prepare(s, api) {
      await preparePlanChat(s, api);
      await api('PATCH', `/api/repos/${s.repoId}/chats/${s.chatId}`, { title: LONG_TITLE });
      const c = await api('GET', `/api/repos/${s.repoId}/chats/${s.chatId}`);
      const file = path.join(c.chat.task_dir, 'manifest.json');
      const m = JSON.parse(readFileSync(file, 'utf8'));
      m.task.key = 'SHIP-42';
      writeFileSync(file, JSON.stringify(m, null, 2));
    },
    states: [
      {
        // The panel is hidden, so the plan question shows the pill: everything is in the header, at its widest.
        name: 'header: every item, pill, hidden panel, long title',
        phone: true,
        async run(page, s) {
          onBranch(s);
          await freshPanel(page);
          await closedCard(page);
          await go(page, s, `#/chat/${s.chatId}`);
          await page.getByRole('button', { name: /^Plan ready/ }).first().waitFor({ timeout: 15_000 });
          await settle(page, 300);
          await assertHeaderFits(page, `${page.viewportSize().width}px`);
          if (isPhone(page)) {
            // The pill no longer pushes Show panel off the screen, at 390px or at 360px.
            for (const width of [390, 360]) {
              await page.setViewportSize({ width, height: 844 });
              await page.waitForTimeout(200);
              const box = await page.getByRole('button', { name: 'Show panel' }).boundingBox();
              if (!box || box.x < 0 || box.x + box.width > width)
                throw new Error(`Show panel is outside the ${width}px screen`);
              await assertHeaderFits(page, `${width}px`);
            }
            await page.setViewportSize({ width: 390, height: 844 });
          }
        },
        after: async (_page, s) => offBranch(s),
      },
      {
        // The panel open beside the chat: the header's one panel button hides it, and the panel has no Hide button of its own.
        name: 'header: panel open, one Hide panel in the header, the ⋯ menu',
        async run(page, s) {
          onBranch(s);
          await freshPanel(page);
          await cardPref(page, 'open');
          await go(page, s, `#/chat/${s.chatId}`);
          await page.waitForSelector('text=Plan: add a CSV export');
          await settle(page, 300);
          await assertHeaderFits(page, 'panel open');
          const hide = await page.locator('main header').getByRole('button', { name: 'Hide panel' }).count();
          if (hide !== 1) throw new Error(`expected one Hide panel button, found ${hide}`);
          const inPanel = await page.locator('[data-review-panel]').getByRole('button', { name: 'Hide panel' }).count();
          if (inPanel) throw new Error('the open panel has its own Hide panel button');
          await page.locator('main header').getByRole('button', { name: 'More', exact: true }).click();
          await page.waitForSelector('[role="menu"]');
        },
        after: async (_page, s) => offBranch(s),
      },
      {
        name: 'header: sidebar collapsed, the one sidebar button at the far left',
        async run(page, s) {
          onBranch(s);
          await freshPanel(page);
          await closedCard(page);
          await go(page, s, `#/chat/${s.chatId}`);
          const header = page.locator('main header');
          const hide = header.getByRole('button', { name: 'Hide sidebar' });
          await hide.waitFor();
          const x = (await hide.boundingBox()).x - (await header.boundingBox()).x;
          if (x > 24) throw new Error(`the sidebar button is ${x}px from the header's left edge`);
          await hide.click();
          const show = header.getByRole('button', { name: 'Show sidebar' });
          await show.waitFor();
          if ((await show.getAttribute('aria-expanded')) !== 'false')
            throw new Error('Show sidebar should be aria-expanded=false');
          if ((await header.getByRole('button', { name: /sidebar/i }).count()) !== 1)
            throw new Error('the header has more than one sidebar button');
          await page.waitForTimeout(300);
          await assertHeaderFits(page, 'sidebar collapsed');
        },
        after: async (page, s) => {
          // The sidebar's state is a cookie the next states share.
          await page
            .locator('main header')
            .getByRole('button', { name: 'Show sidebar' })
            .click()
            .catch(() => {});
          offBranch(s);
        },
      },
      {
        name: 'changes: All changes on a branch (a committed file, the uncommitted ones, the count)',
        phone: true,
        async run(page, s) {
          onBranch(s);
          await freshPanel(page);
          await cardPref(page, 'open');
          await go(page, s, `#/chat/${s.chatId}`);
          await openRow(page, /^Changes/);
          const scope = page.locator('[role="group"][aria-label="Which changes"]');
          await scope.waitFor({ timeout: 15_000 });
          if ((await scope.getByRole('button', { name: 'All changes' }).getAttribute('aria-pressed')) !== 'true')
            throw new Error('All changes is not the default');
          await page.getByText('Compared with main').first().waitFor();
          await page.locator('[aria-label="Changed files"] button[title="docs/csv-notes.md"]').waitFor();
          await page.locator('[aria-label="Changed files"] button[title="src/format.js"]').waitFor();
          await settle(page, 300);
        },
        after: async (_page, s) => offBranch(s),
      },
      {
        name: 'changes: Uncommitted on a branch, the committed file is gone from the list',
        phone: true,
        async run(page, s) {
          onBranch(s);
          await freshPanel(page);
          await cardPref(page, 'open');
          await go(page, s, `#/chat/${s.chatId}`);
          await openRow(page, /^Changes/);
          await page.getByRole('button', { name: 'Uncommitted', exact: true }).click();
          await page.locator('[aria-label="Changed files"] button[title="src/format.js"]').waitFor();
          if (await page.locator('[aria-label="Changed files"] button[title="docs/csv-notes.md"]').count())
            throw new Error('a committed file is listed under Uncommitted');
          await settle(page, 300);
        },
        after: async (_page, s) => offBranch(s),
      },
      {
        // A window under 976px wide leaves the header under 720px: the cost and the ticket leave line 2, Live review is an icon.
        name: 'header: narrow window (cost and ticket hidden, Live review an icon)',
        async run(page, s) {
          onBranch(s);
          await freshPanel(page);
          await cardPref(page, 'closed');
          await page.setViewportSize({ width: 940, height: 800 });
          await go(page, s, `#/chat/${s.chatId}`);
          const header = page.locator('main header');
          await header.getByRole('link', { name: 'Live review' }).waitFor();
          if (await header.getByText('SHIP-42').count()) throw new Error('the ticket is still on line 2');
          if (await header.getByText('Live review', { exact: true }).count())
            throw new Error('Live review still has its text');
          await settle(page, 300);
          await assertHeaderFits(page, '940px window');
        },
        after: async (_page, s) => offBranch(s),
      },
      {
        name: 'header: an ended chat',
        async run(page, s) {
          onBranch(s);
          await freshPanel(page);
          await closedCard(page);
          await go(page, s, `#/chat/${s.chatId}`);
          await page.locator('main header').getByRole('button', { name: 'More', exact: true }).click();
          await page.getByRole('menuitem', { name: 'End chat' }).click();
          await page.getByRole('dialog').getByRole('button', { name: 'End chat' }).click();
          await page.locator('main header').getByText('Ended', { exact: true }).waitFor({ timeout: 15_000 });
          await settle(page, 300);
          await assertHeaderFits(page, 'ended');
        },
        after: async (_page, s) => offBranch(s),
      },
    ],
  });

  // Two chats at once: the second gets a worktree.
  S.push({
    name: 'worktree chat',
    env: { FAKE_CLAUDE_SCRIPT: 'hang', FAKE_CLAUDE_MCP_SERVERS: MCP_CONNECTED },
    async prepare(s, api) {
      const a = await api('POST', `/api/repos/${s.repoId}/chats`, {
        message: 'First chat',
        inCheckout: true,
      });
      await api.waitFor(
        async () => (await api('GET', `/api/repos/${s.repoId}/chats/${a.id}`)).entries.length > 0,
      );
      const b = await api('POST', `/api/repos/${s.repoId}/chats`, {
        message: 'Second chat, in a worktree',
        inCheckout: true,
      });
      if (b.repoId === s.repoId) throw new Error('the second chat did not get a worktree');
      s.chatId = b.id;
      s.worktreeRepoId = b.repoId;
    },
    states: [
      {
        name: 'new chat with the worktree note',
        phone: true,
        async run(page, s) {
          await go(page, s, `#/new/${s.repoId}`);
          await page.waitForSelector('text=/gets its own worktree/');
        },
      },
      {
        name: 'worktree chat in the sidebar',
        phone: true,
        async run(page, s) {
          await go(page, s, page.viewportSize().width < 768 ? '#/chats' : `#/chat/${s.chatId}`);
          await page.waitForSelector('text=worktree');
        },
      },
      {
        name: 'End chat dialog with "Also remove its worktree?"',
        async run(page, s) {
          await go(page, s, `#/chat/${s.chatId}`);
          await page
            .locator('main header')
            .getByRole('button', { name: 'More', exact: true })
            .click();
          await page.getByRole('menuitem', { name: 'End chat' }).click();
          await page.waitForSelector('text=Also remove its worktree?');
          await page.waitForTimeout(300);
        },
      },
      {
        name: 'setup maintenance with a worktree listed',
        phone: true,
        async run(page, s) {
          await go(page, s, `#/setup/${s.repoId}/maintenance`);
          await page.waitForSelector('text=/chat\\/[0-9a-f]{6}/');
        },
      },
    ],
  });

  // Plan C: Settings (the desktop app's), and the wide layouts. The page is made the desktop app by a stand-in bridge.
  const asDesktopApp = (page) =>
    page.addInitScript(() => {
      window.shiplineDesktop = {
        isDesktop: true,
        version: '0.0.0',
        // Not darwin: the macOS window's see-through sidebar has no colour for axe to check against.
        platform: 'linux',
        pickFolder: async () => null,
        showWindow() {},
        onOpenDir: () => () => {},
        onNavigate: () => () => {},
        onNewChat: () => () => {},
        onUpdateAvailable: () => () => {},
        openExternal: async () => {},
        revealInFinder: async () => true,
        openAttachment: async () => true,
        getLoginItem: async () => false,
        setLoginItem: async (on) => on,
        setNativeTheme() {},
        finishOnboarding() {},
      };
    });
  // The desktop pass at a given width (the phone pass keeps its own).
  const widen = async (page, width) => {
    if (page.viewportSize().width > 800) await page.setViewportSize({ width, height: 1000 });
  };
  S.push({
    name: 'plan C layouts',
    env: { FAKE_CLAUDE_SCRIPT: 'noop', FAKE_CLAUDE_MCP_SERVERS: MCP_CONNECTED },
    async prepare(s, api) {
      await api('POST', '/api/preferences', { onboardingCompleted: true });
      s.chatId = await writeAgentsSession(s);
      try {
        await api('POST', `/api/repos/${s.repoId}/chats/${s.chatId}/continue`, {});
        await api.waitFor(
          async () =>
            (await api('GET', `/api/repos/${s.repoId}/chats/${s.chatId}`)).chat.status === 'active',
        );
      } catch {
        // Not resumed: the states still run.
      }
    },
    states: [
      ...[
        ['general', 'General'],
        ['accounts', 'Accounts & tools'],
        ['workflow', 'Workflow'],
        ['review', 'Live review'],
      ].map(([section, heading]) => ({
        name: `settings, ${heading} (1440px; phone)`,
        phone: true,
        async run(page, s) {
          await asDesktopApp(page);
          await widen(page, 1440);
          await go(page, s, `#/settings/${section}`);
          await page.getByRole('heading', { name: heading, level: 2 }).waitFor({ timeout: 15_000 });
          await settle(page, 300);
        },
      })),
      {
        name: 'settings, the Rules tab of Workflow (1440px)',
        async run(page, s) {
          await asDesktopApp(page);
          await widen(page, 1440);
          await go(page, s, '#/settings/workflow');
          await page
            .getByRole('group', { name: 'Workflow file' })
            .getByRole('button', { name: 'Rules' })
            .click({ timeout: 15_000 });
          await page.waitForSelector('#machine-rules', { timeout: 15_000 });
          await settle(page, 300);
        },
      },
      {
        name: 'settings, the Rules tab of Workflow with the merged-rules notice (1440px; phone)',
        phone: true,
        async run(page, s) {
          await asDesktopApp(page);
          await widen(page, 1440);
          const notice = path.join(s.home, 'machine', 'rules-notice.json');
          mkdirSync(path.dirname(notice), { recursive: true });
          writeFileSync(notice, JSON.stringify({ version: '4.2.0', at: new Date().toISOString() }));
          await go(page, s, '#/settings/workflow');
          await page
            .getByRole('group', { name: 'Workflow file' })
            .getByRole('button', { name: 'Rules' })
            .click({ timeout: 15_000 });
          await page.getByText(/merged its new step rules into your edited rules/).waitFor({ timeout: 15_000 });
          await page.getByRole('button', { name: 'Dismiss' }).waitFor();
          await settle(page, 300);
          rmSync(notice, { force: true });
        },
      },
      {
        name: 'chat at 1920px with a code block and a table',
        async run(page, s) {
          await widen(page, 1920);
          await go(page, s, `#/chat/${s.chatId}`);
          await page.waitForSelector('[role="log"] pre', { timeout: 15_000 });
          await settle(page, 300);
        },
      },
      {
        name: 'all projects at 1920px',
        async run(page, s) {
          await widen(page, 1920);
          await go(page, s, '#/all');
          await page.getByRole('tab', { name: /^Board/ }).waitFor();
          await settle(page, 300);
        },
      },
      {
        name: 'live review at 1600px (one column, All reviews in the header)',
        async run(page, s) {
          writeLiveReview(s);
          await widen(page, 1600);
          await go(page, s, `#/review/chat/${s.repoId}/${s.chatId}`);
          await page.waitForSelector('text=Nothing went wrong in this chat', { timeout: 15_000 });
          await page.getByRole('link', { name: 'All reviews' }).waitFor();
        },
      },
      {
        name: 'sidebar resized wider',
        async run(page, s) {
          await page.addInitScript(() => {
            try {
              localStorage.setItem('shipline.sidebarWidth', '340');
            } catch {}
          });
          await go(page, s, '#/all');
          await page.waitForSelector('[role="separator"][aria-valuenow="340"]');
        },
      },
      {
        name: 'sidebar collapsed to icons',
        async run(page, s) {
          await go(page, s, '#/all');
          await page.waitForSelector('[role="separator"][aria-label="Resize sidebar"]');
          await page.keyboard.press('Control+b');
          await page.waitForSelector('[data-state="collapsed"]');
          await settle(page, 400);
        },
      },
    ],
  });

  // Chats without a folder (the desktop app's server): the sidebar's Chats section, an empty chat, a chat that asked for a
  // project (the card with Claude's reason, and with the identity form), the phone's card, and a chat that already moved.
  // No git identity is configured for this server, so Create asks for one.
  const noGitConfig = path.join(path.dirname(fixture), 'no-git-config');
  writeFileSync(noGitConfig, '');
  S.push({
    name: 'chats without a folder',
    desktop: true,
    env: {
      FAKE_CLAUDE_SCRIPT: 'request-project',
      FAKE_CLAUDE_MCP_SERVERS: MCP_CONNECTED,
      GIT_CONFIG_GLOBAL: noGitConfig,
      GIT_CONFIG_NOSYSTEM: '1',
    },
    async prepare(s, api) {
      await api('POST', '/api/preferences', { onboardingCompleted: true });
      // A folder to make projects in (a plain one: the fixture's folders are git repositories).
      const projects = path.join(path.dirname(fixture), 'projects');
      mkdirSync(projects, { recursive: true });
      await api('POST', '/api/preferences', { projectsLocation: projects });
      s.emptyId = (await api('POST', '/api/chats-folderless', {})).id;
      s.askId = (await api('POST', '/api/chats-folderless', {})).id;
      const askRepo = `/api/repos/chat-${s.askId}`;
      await api('POST', `${askRepo}/chats`, { message: 'Build me a small todo app' });
      // The card is waiting when the chat's events carry a prompt.
      await api.waitFor(async () => {
        const c = await api('GET', `${askRepo}/chats/${s.askId}`);
        const e = await api('GET', `${askRepo}/chats/${s.askId}/events?since=0&epoch=${c.epoch}`);
        return e.prompts.length > 0;
      });
      // A chat that already became a project: its entry stays in Chats with "moved to <project>".
      const file = path.join(s.home, 'chats', 'chats.json');
      const list = JSON.parse(readFileSync(file, 'utf8'));
      list.chats.push({
        id: randomUUID(),
        title: 'Plan a todo app',
        createdAt: new Date().toISOString(),
        movedTo: { repoId: s.repoId, root: s.fixture, chatId: randomUUID(), at: new Date().toISOString() },
      });
      // One whose chat in the project is listed: it shows there only.
      const moved = await api('POST', `/api/repos/${s.repoId}/chats`, { message: 'Moved for good' });
      list.chats.push({
        id: randomUUID(),
        title: 'Moved for good',
        createdAt: new Date().toISOString(),
        movedTo: { repoId: s.repoId, root: s.fixture, chatId: moved.id, at: new Date().toISOString() },
      });
      writeFileSync(file, JSON.stringify(list, null, 2));
    },
    states: [
      {
        // 4.1.0 groups the sidebar by project: the chats without a folder are the "No folder" group.
        name: 'sidebar: the No folder group (empty, asking and moved chats)',
        async run(page, s) {
          await asDesktopApp(page);
          await go(page, s, '#/all');
          await page.getByRole('button', { name: /^No folder/ }).waitFor();
          await page.getByRole('button', { name: /Plan a todo app → / }).waitFor();
          await page.getByRole('button', { name: /^(?:\S+ )*Moved for good/ }).first().waitFor();
          if ((await page.getByRole('button', { name: /Moved for good → / }).count()) > 0)
            throw new Error('a moved chat that is listed in its project also shows under No folder');
        },
      },
      {
        // Typing / on New chat with No folder blanked the app (4.1.0): no project to list commands from. The menu opens and
        // says commands are listed once the chat has started.
        name: 'new chat with No folder: the / menu',
        async run(page, s) {
          await asDesktopApp(page);
          await go(page, s, '#/new');
          const box = page.getByRole('textbox').first();
          await box.click();
          await box.fill('/');
          await page.getByText('Commands are listed once the chat has started.').waitFor();
        },
      },
      {
        name: 'phone: the Chats list with the Chats section',
        phoneOnly: true,
        async run(page, s) {
          await go(page, s, '#/chats');
          await page.getByRole('heading', { name: 'Chats', exact: true }).waitFor();
        },
      },
      {
        name: 'new chat without a folder',
        phone: true,
        async run(page, s) {
          await asDesktopApp(page);
          await go(page, s, `#/chat/${s.emptyId}`);
          await page.getByRole('textbox', { name: 'Message' }).waitFor();
        },
      },
      {
        name: 'chat asking for a project: the card with a reason, Make this a project disabled',
        async run(page, s) {
          await asDesktopApp(page);
          await go(page, s, `#/chat/${s.askId}`);
          await page.waitForSelector('[data-project-card]', { timeout: 15_000 });
          await page.getByText('A small todo app needs files and code.').waitFor();
        },
      },
      {
        name: 'the project card with the identity form',
        async run(page, s) {
          await asDesktopApp(page);
          await go(page, s, `#/chat/${s.askId}`);
          await page.waitForSelector('[data-project-card]', { timeout: 15_000 });
          await page.getByRole('button', { name: 'Create', exact: true }).click();
          await page.getByLabel('Email', { exact: true }).waitFor({ timeout: 15_000 });
          await settle(page, 300);
        },
      },
      {
        name: 'the project card on the phone (Finish this on your computer)',
        phoneOnly: true,
        async run(page, s) {
          await go(page, s, `#/chat/${s.askId}`);
          await page.getByText('Finish this on your computer').waitFor({ timeout: 15_000 });
        },
      },
    ],
  });

  // The steps of a task (Settings > Workflow > Steps) and the library (Settings > Agents & skills), 4.2.0 plan 5. Last, because it
  // adds agents and skills to the scratch CLAUDE_CONFIG_DIR and steps to the scratch settings. The server is the desktop app's, so
  // Delete is offered (its Trash is a scratch folder). FAKE_CLAUDE_FETCH_RESULT is what the draft run answers.
  const libraryFolder = path.join(path.dirname(fixture), 'claude-config');
  const writeAgent = (base, name, front, text) => {
    mkdirSync(path.join(base, 'agents'), { recursive: true });
    writeFileSync(
      path.join(base, 'agents', `${name}.md`),
      `---\nname: ${name}\n${front}\n---\n\n${text}\n`,
    );
  };
  const writeSkill = (base, name, description, text = 'Follow the house rules.') => {
    mkdirSync(path.join(base, 'skills', name), { recursive: true });
    writeFileSync(
      path.join(base, 'skills', name, 'SKILL.md'),
      `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n---\n\n${text}\n`,
    );
  };
  const seedLibrary = () => {
    const mine = libraryFolder;
    const project = path.join(fixture, '.claude');
    writeAgent(
      mine,
      'api-critic',
      'description: "Reviews an API change for naming, versioning and error shapes before it ships. Use it when a route or a public type changes."\ntools: Read, Glob, Grep\nmodel: sonnet',
      'You review API changes. Read the diff, then list what would break a client.',
    );
    writeAgent(
      mine,
      'command-runner',
      'description: "Runs one command and reports what it printed."\ntools: Bash',
      'Run the command you are given and report the result.',
    );
    writeAgent(
      mine,
      'ticket-writer',
      'description: "Turns a finding into a ticket."\ntools: Read, mcp__jira__create_issue\nmodel: claude-opus-4-1',
      'Write a ticket for the finding you are given.',
    );
    writeSkill(mine, 'release-notes', 'How to write a short release note: what changed, who it affects, what to do after upgrading.');
    writeSkill(mine, 'api-conventions', 'The naming, versioning and error rules of our HTTP APIs. Use it for any new route.');
    writeSkill(mine, 'interview-style', 'Ask one question at a time, with a recommended answer.');
    writeAgent(
      project,
      'schema-checker',
      'description: "Checks that a migration can be rolled back."\ntools: Read, Grep',
      'Check the migration in the diff.',
    );
    writeSkill(project, 'csv-format', 'The CSV dialect the exports of this project use.');
    writeSkill(project, 'release-notes', "This project's own release notes.");
  };
  // Opens a page as a paired phone's browser does: a host name that is not this computer's (the UI hides what writes files). The
  // requests go to the scratch server under its own address; the event stream is answered empty. The bridge's stand-in is kept: without
  // it app.tsx sends every Settings address to All projects.
  const PHONE_ORIGIN = 'https://phone.a11y.test';
  const goAsPhone = async (page, s, hash) => {
    await asDesktopApp(page);
    await page.route(`${PHONE_ORIGIN}/**`, async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      if (url.pathname === '/api/events')
        return route.fulfill({ contentType: 'text/event-stream', body: 'retry: 600000\n\n' });
      const res = await page.context().request.fetch(`${s.base}${url.pathname}${url.search}`, {
        method: req.method(),
        data: req.postData() ?? undefined,
        headers: { origin: s.base, 'content-type': 'application/json' },
      });
      await route.fulfill({ response: res });
    });
    await page.goto(`${PHONE_ORIGIN}/${hash}`);
    await settle(page);
  };
  const noWriteActions = async (page) => {
    const n = await page
      .getByRole('button', { name: /^(New (skill|agent)|Create new|Edit |Delete (?!step)|Duplicate )/ })
      .count();
    if (n) throw new Error(`${n} write actions are shown on a phone`);
  };
  const openSteps = async (page, s, id, width = 1440) => {
    await asDesktopApp(page);
    await widen(page, width);
    await go(page, s, `#/settings/workflow/steps${id ? `/${id}` : ''}`);
    await page.getByRole('navigation', { name: 'Path of a task' }).waitFor({ timeout: 15_000 });
  };
  const openLibrary = async (page, s, tab = 'Agents', width = 1440) => {
    await asDesktopApp(page);
    await widen(page, width);
    await go(page, s, '#/settings/agents');
    await page.getByRole('tab', { name: tab }).click({ timeout: 15_000 });
  };
  const describeItem = async (page, s, kind) => {
    await openLibrary(page, s);
    await page.getByRole('button', { name: `New ${kind}`, exact: true }).click();
    await page
      .getByLabel(`What should this ${kind} do?`)
      .fill('Checks that the docs still match the code after a change. It only reads.');
  };
  const DRAFT_ANSWER = {
    name: 'Docs Checker',
    description: 'Checks that the docs still match the code after a change.',
    text: 'You check that the documentation still matches the code.\n\nList each place where the docs are wrong or missing.',
  };
  const checkpointsScenario = (name, env, states) => ({
    name,
    desktop: true,
    env: { FAKE_CLAUDE_SCRIPT: 'noop', FAKE_CLAUDE_MCP_SERVERS: MCP_CONNECTED, ...env },
    async prepare(s, api) {
      await api('POST', '/api/preferences', { onboardingCompleted: true });
      seedLibrary();
      const now = await api('GET', '/api/machine/settings');
      const model = now.config.model;
      model.steps = {
        ...model.steps,
        plan_review: 'ask',
        agents: null,
        models: null,
        skills: {
          plan: ['interview-style'],
          build: ['api-conventions', 'gone-skill'],
          'release-note': ['release-notes'],
        },
        custom: [
          { id: 'release-note', name: 'Release note', after: 'build', mode: 'run', agent: null, model: null },
          { id: 'api-review', name: 'API review', after: 'build', mode: 'ask', agent: 'api-critic', model: null },
        ],
      };
      await api('PUT', '/api/machine/settings', {
        files: [{ kind: 'config', model, baseHash: now.config.hash }],
      });
    },
    states,
  });
  S.push(
    checkpointsScenario(
      'checkpoints',
      { FAKE_CLAUDE_FETCH: 'ok', FAKE_CLAUDE_FETCH_RESULT: JSON.stringify(DRAFT_ANSWER) },
      [
        ...[
          ['understand', 'Understand'],
          ['plan', 'Plan'],
          ['build', 'Build'],
          ['verify', 'Verify'],
          ['pr', 'Commit & PR'],
          ['followup', 'PR follow-up'],
          ['release-note', 'Release note'],
        ].flatMap(([id, title]) =>
          [1440, ...(['plan', 'build', 'release-note'].includes(id) ? [1024] : [])].map((width) => ({
            name: `Steps, ${title} selected (${width}px)`,
            async run(page, s) {
              await openSteps(page, s, id, width);
              await page.getByRole('heading', { name: title, level: 3, exact: true }).waitFor();
            },
          })),
        ),
        {
          name: 'Steps, Plan with a review and a helper open (1440px)',
          async run(page, s) {
            await openSteps(page, s, 'plan');
            await page.getByRole('button', { name: /^Plan review/ }).click();
            await page.getByRole('button', { name: /^Research / }).click();
            await page.getByText('The researcher reads no files').waitFor();
          },
        },
        {
          name: 'Steps, Claude does all of Plan (1440px)',
          async run(page, s) {
            await openSteps(page, s, 'plan');
            await page.getByRole('button', { name: 'Change who does Writing the plan at Plan' }).click();
            await page.getByRole('radio', { name: /^Claude/ }).click();
            await page.getByRole('button', { name: 'Done' }).click();
            await page.getByRole('heading', { name: 'Interview and plan' }).waitFor();
          },
        },
        {
          name: 'Steps, Build by an agent that cannot read files (1440px)',
          async run(page, s) {
            await openSteps(page, s, 'build');
            await page.getByRole('button', { name: 'Change who does Build at Build' }).click();
            await page.getByRole('radio', { name: /^command-runner/ }).click();
            await page.getByText(/its skills are not used/).waitFor();
            await page.getByRole('button', { name: 'Done' }).click();
            await page.getByText(/Add skill is off/).waitFor();
          },
        },
        {
          name: 'Steps, a new step, unnamed, that needs a fix (1440px)',
          async run(page, s) {
            await openSteps(page, s, 'build');
            await page.getByRole('button', { name: /^Add step after/ }).first().click();
            await page.getByText('Name the step first.').waitFor();
          },
        },
        {
          name: 'Steps, a named step with nothing set (1440px)',
          async run(page, s) {
            await openSteps(page, s, 'release-note');
            await page.getByRole('button', { name: /^Remove skill release-notes/ }).click();
            await page.getByText(/It needs at least one of them/).waitFor();
          },
        },
        ...[1440, 1024].map((width) => ({
          name: `Steps, Add skill open (${width}px)`,
          async run(page, s) {
            await openSteps(page, s, 'build', width);
            await page.getByRole('button', { name: /^Add skill to/ }).first().click();
            await page.getByText('Your own skill with this name is used.').waitFor();
          },
        })),
        {
          name: 'Steps, Change open (1440px)',
          async run(page, s) {
            await openSteps(page, s, 'build');
            await page.getByRole('button', { name: 'Change who does Build at Build' }).click();
            await page.getByRole('radio', { name: /^api-critic/ }).click();
          },
        },
        {
          name: 'create a skill from Steps: describe (1440px)',
          async run(page, s) {
            await openSteps(page, s, 'build');
            await page.getByRole('button', { name: /^Add skill to/ }).first().click();
            await page.getByRole('button', { name: 'Create new skill' }).click();
            await page.getByLabel('What should this skill do?').waitFor();
          },
        },
        {
          name: 'create an agent: the draft from Claude, with a name error (1440px)',
          async run(page, s) {
            await describeItem(page, s, 'agent');
            await page.getByRole('button', { name: 'Draft with Claude' }).click();
            await page.getByText('Claude drafted this from your description.').waitFor({ timeout: 15_000 });
            await page.getByRole('dialog').getByRole('alert').first().waitFor();
          },
        },
        {
          name: 'create a skill: a name that is taken (1440px)',
          async run(page, s) {
            await openLibrary(page, s, 'Skills');
            await page.getByRole('button', { name: 'New skill', exact: true }).first().click();
            await page.getByRole('button', { name: 'Write it myself' }).click();
            await page.getByLabel('Name', { exact: true }).fill('release-notes');
            await page.getByLabel('Description', { exact: true }).fill('A second one.');
            await page.getByLabel('Instructions for Claude').fill('Write it.');
            await page.getByRole('button', { name: 'Save skill' }).click();
            await page.getByText('You already have a skill called release-notes').waitFor();
          },
        },
        {
          name: 'duplicate an agent (1440px)',
          async run(page, s) {
            await openLibrary(page, s);
            await page.getByRole('button', { name: 'Duplicate as your own: reviewer' }).click();
            await page.getByLabel('Name', { exact: true }).waitFor();
          },
        },
        {
          name: 'edit an agent (1440px)',
          async run(page, s) {
            await openLibrary(page, s);
            await page.getByRole('button', { name: 'Edit api-critic' }).click();
            await page.getByLabel('Instructions').waitFor();
          },
        },
        {
          name: 'edit an agent whose tools and model are set in the file (1440px)',
          async run(page, s) {
            await openLibrary(page, s);
            await page.getByRole('button', { name: 'Edit ticket-writer' }).click();
            await page.getByText('Set in the file:').first().waitFor();
          },
        },
        {
          name: 'edit a skill of a project (1440px)',
          async run(page, s) {
            await openLibrary(page, s, 'Skills');
            await page.getByRole('button', { name: 'Edit csv-format' }).click();
            await page.getByText('This changes a file in the project, for you to commit.').waitFor();
          },
        },
        ...[
          ['Agents', 'api-critic', 'an agent in use', 'These steps use it'],
          ['Skills', 'release-notes', 'a skill in two places', /steps that use this name are left as they are/],
          ['Skills', 'api-conventions', 'a skill in use', 'These steps have it'],
        ].map(([tab, item, what, text]) => ({
          name: `delete ${what}, what it would do (1440px)`,
          async run(page, s) {
            await openLibrary(page, s, tab);
            await page.getByRole('button', { name: `Delete ${item}` }).first().click();
            await page.getByText(text).waitFor();
          },
        })),
        ...['Agents', 'Skills'].flatMap((tab) =>
          [1440, 1024].map((width) => ({
            name: `library, ${tab} (${width}px)`,
            async run(page, s) {
              await openLibrary(page, s, tab, width);
              await page.getByText(tab === 'Agents' ? 'Works at' : 'Used by').first().waitFor();
            },
          })),
        ),
        {
          name: 'library, Add to a step (1440px)',
          async run(page, s) {
            await openLibrary(page, s, 'Skills');
            await page.getByRole('button', { name: 'Add to a step: csv-format' }).click();
            await page.getByLabel('Worker').waitFor();
          },
        },
        {
          name: 'phone: the path',
          phoneOnly: true,
          async run(page, s) {
            await goAsPhone(page, s, '#/settings/workflow/steps');
            await page.getByRole('navigation', { name: 'Path of a task' }).waitFor();
          },
        },
        ...[
          ['plan', 'Plan'],
          ['release-note', 'Release note'],
        ].map(([id, title]) => ({
          name: `phone: ${title}`,
          phoneOnly: true,
          async run(page, s) {
            await goAsPhone(page, s, `#/settings/workflow/steps/${id}`);
            await page.getByRole('button', { name: 'Back to the path' }).waitFor();
            await page.getByRole('heading', { name: title, level: 3, exact: true }).waitFor();
          },
        })),
        {
          name: 'phone: Add skill, no Create',
          phoneOnly: true,
          async run(page, s) {
            await goAsPhone(page, s, '#/settings/workflow/steps/build');
            await page.getByRole('button', { name: /^Add skill to/ }).first().click();
            await page.getByLabel('Search skills').waitFor();
            await noWriteActions(page);
          },
        },
        {
          name: 'phone: Change, no Create',
          phoneOnly: true,
          async run(page, s) {
            await goAsPhone(page, s, '#/settings/workflow/steps/build');
            await page.getByRole('button', { name: 'Change who does Build at Build' }).click();
            await page.getByRole('radio', { name: /^Claude/ }).waitFor();
            await noWriteActions(page);
          },
        },
        ...['Agents', 'Skills'].map((tab) => ({
          name: `phone: library, ${tab}, nothing that writes`,
          phoneOnly: true,
          async run(page, s) {
            await goAsPhone(page, s, '#/settings/agents');
            await page.getByRole('tab', { name: tab }).click({ timeout: 15_000 });
            await page.getByText(tab === 'Agents' ? 'Works at' : 'Used by').first().waitFor();
            await noWriteActions(page);
          },
        })),
      ],
    ),
    checkpointsScenario('checkpoints, a slow draft', { FAKE_CLAUDE_FETCH: 'hang' }, [
      {
        name: 'Claude is writing a draft (1440px)',
        async run(page, s) {
          await describeItem(page, s, 'skill');
          await page.getByRole('button', { name: 'Draft with Claude' }).click();
          await page.getByText('Claude is writing a draft…').waitFor();
        },
      },
    ]),
    checkpointsScenario('checkpoints, a failed draft', { FAKE_CLAUDE_FETCH: 'exit1' }, [
      {
        name: 'the draft failed, the description is kept (1440px)',
        async run(page, s) {
          await describeItem(page, s, 'skill');
          await page.getByRole('button', { name: 'Draft with Claude' }).click();
          await page.getByText("Couldn't write the draft").waitFor({ timeout: 15_000 });
        },
      },
    ]),
  );

  // The layout round (4.2.0 plan 6): All projects with its tabs, the Live review details of a task, the settings pages. The desktop
  // app's server with its own projects next to the fixture: acme-shop (tasks at every step, chats that wait), docs-site (a
  // task and a waiting chat without one), old-tools (Shipline 4.0 committed) and lost-site (its folder is gone).
  const layoutDir = path.join(path.dirname(fixture), 'layout');
  const scriptFile = path.join(path.dirname(fixture), 'fake-claude-script');
  const STEP_NAMES = [
    ['understand', 'Understand'],
    ['plan', 'Plan'],
    ['build', 'Build'],
    ['release-note', 'Release note'],
    ['verify', 'Verify'],
    ['pr', 'Commit & PR'],
    ['followup', 'PR follow-up'],
  ];
  const makeProject = (name, files = {}) => {
    const dir = path.join(layoutDir, name);
    if (existsSync(dir)) return dir;
    mkdirSync(dir, { recursive: true });
    for (const [f, text] of Object.entries({ 'README.md': `# ${name}\n`, ...files })) {
      mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      writeFileSync(path.join(dir, f), text);
    }
    git(dir, 'init', '-q', '-b', 'main');
    git(dir, 'config', 'user.name', 'A11y Fixture');
    git(dir, 'config', 'user.email', 'a11y@example.com');
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', 'initial');
    return dir;
  };
  // A project's folder in the scratch store (made by the server when the project is opened or its first chat starts).
  const storeFolder = (s, name) => {
    const base = path.join(s.home, 'projects');
    const found = readdirSync(base).find((n) => n.includes(`layout-${name}`));
    if (!found) throw new Error(`no store folder for ${name}`);
    return path.join(base, found);
  };
  /** An unfinished task at step `at` (custom steps only when `custom`). Returns its folder. */
  const writeTask = (store, slug, { title, at, type = 'feat', key = null, custom = false, sessions = [], log = [] }) => {
    const dir = path.join(store, 'tasks', slug);
    mkdirSync(dir, { recursive: true });
    const steps = STEP_NAMES.filter(([id]) => custom || id !== 'release-note');
    const cur = steps.findIndex(([id]) => id === at);
    const stamp = new Date().toISOString();
    writeFileSync(
      path.join(dir, 'manifest.json'),
      JSON.stringify({
        version: 3,
        task: { slug, title, key, type, branch: `${type}/${slug}`, created: stamp, updated: stamp, base_commit: null, docs: null },
        complete: false,
        steps: steps.map(([id, name], i) => ({
          id,
          name,
          status: i < cur ? 'done' : i === cur ? 'current' : 'pending',
          updated: stamp,
          ...(id === 'release-note' ? { custom: true } : {}),
        })),
        answers: {},
        sessions,
        step_log: log,
      }),
    );
    return dir;
  };
  const editChats = (store, fn) => {
    const file = path.join(store, 'ui', 'sessions.json');
    const list = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : [];
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(fn(list), null, 2));
  };
  const REVIEW_CHAT = '5a11ed00-0000-4000-8000-0000000000b1';
  /** The review task's session: requests and tool calls under four steps (one the task no longer lists), two failed in Build. */
  const writeStepUsage = (s, cwd) => {
    const dir = path.join(path.dirname(s.home), 'claude-config', 'projects', 'a11y-layout');
    mkdirSync(dir, { recursive: true });
    const t0 = Date.now() - 60 * 60_000;
    const iso = (min) => new Date(t0 + min * 60_000).toISOString();
    const lines = [];
    let n = 0;
    const call = (min, name, input, result, isError = false) => {
      n++;
      const base = { cwd, sessionId: REVIEW_CHAT, timestamp: iso(min) };
      lines.push(
        JSON.stringify({
          ...base,
          type: 'assistant',
          uuid: `layout-a${n}`,
          requestId: `layout-req-${n}`,
          message: {
            id: `layout-msg-${n}`,
            role: 'assistant',
            model: 'claude-sonnet-5-5',
            usage: {
              input_tokens: 900 * n,
              output_tokens: 300,
              cache_read_input_tokens: 9000,
              cache_creation: { ephemeral_5m_input_tokens: 800, ephemeral_1h_input_tokens: 0 },
            },
            content: [
              { type: 'text', text: `Working on it (${n}).` },
              { type: 'tool_use', id: `layout-tool-${n}`, name, input },
            ],
          },
        }),
        JSON.stringify({
          ...base,
          type: 'user',
          uuid: `layout-r${n}`,
          message: {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: `layout-tool-${n}`, content: result, is_error: isError }],
          },
        }),
      );
    };
    call(1, 'Read', { file_path: 'README.md' }, '# acme-shop');
    call(11, 'Grep', { pattern: 'export' }, 'src/index.js:1');
    call(16, 'Read', { file_path: 'docs/design.md' }, 'The design.');
    call(21, 'Edit', { file_path: 'src/format.js', old_string: 'a', new_string: 'b' }, 'Edited.');
    call(22, 'Bash', { command: 'npm test' }, 'SyntaxError: Unexpected token', true);
    call(23, 'Bash', { command: 'npm test -- --reporter=a-very-long-reporter-name-that-must-wrap' }, 'SyntaxError: Unexpected token', true);
    writeFileSync(path.join(dir, `${REVIEW_CHAT}.jsonl`), lines.join('\n') + '\n');
    const at = (step, min, event = 'step') => ({ step, at: iso(min), session: REVIEW_CHAT, cwd, event });
    return [at('understand', 0, 'start'), at('plan', 10), at('design-check', 15), at('build', 20)];
  };
  const prepareLayout = async (s, api) => {
    await api('POST', '/api/preferences', { onboardingCompleted: true });
    const open = async (dir) => (await api('POST', '/api/projects/open', { dir, mode: 'machine' })).repoId;
    const shop = makeProject('acme-shop', { 'src/index.js': 'export const rows = [];\n' });
    s.shopId = await open(shop);
    s.docsId = await open(makeProject('docs-site'));
    await open(
      makeProject('old-tools', {
        '.shipline/config.yml': 'version: 1\ncommands:\n  test: ""\n  lint: ""\n  build: ""\n  dev: ""\n',
        '.shipline/bin/VERSION': `${JSON.stringify({ package: '4.0.0', interface: 3 })}\n`,
      }),
    );
    const lost = makeProject('lost-site');
    await open(lost);
    rmSync(lost, { recursive: true, force: true });

    // The chats that wait: two of one task (the second runs in a worktree), one of another project without a task.
    const waiting = async () => (await api('GET', '/api/overview')).needsYou;
    const start = async (repoId, script, message) => {
      writeFileSync(scriptFile, script);
      const { id } = await api('POST', `/api/repos/${repoId}/chats`, { message, inCheckout: true });
      await api.waitFor(async () => (await waiting()).some((w) => w.chatId === id));
      return id;
    };
    const ONE = '../../../../../scripts/a11y-fixture/streams/question-one';
    s.questionChat = await start(s.shopId, ONE, 'Dark mode for the settings page');
    s.permissionChat = await start(s.shopId, 'permission-turn', 'Check the dark mode colours');
    s.freeChat = await start(s.docsId, 'relay-ask', 'Which export format do the docs need?');

    const store = storeFolder(s, 'acme-shop');
    const log = writeStepUsage(s, shop);
    const task = (slug, o) => writeTask(store, slug, o);
    task('csv-export', { title: 'Add a CSV export', at: 'understand', key: 'SHOP-142' });
    const dark = task('dark-mode', { title: 'Dark mode for the settings page', at: 'plan', key: 'SHOP-151' });
    task('orders-page', { title: 'Paginate the orders list', at: 'plan', key: 'SHOP-322' });
    s.reviewSlug = 'webhooks';
    const review = task('webhooks', {
      title: 'Retry failed webhook deliveries',
      at: 'build',
      key: 'SHOP-309',
      custom: true,
      sessions: [REVIEW_CHAT],
      log,
    });
    task('build-image', { title: 'Bump the build image', at: 'release-note', type: 'chore', custom: true });
    task('long-title', {
      title: 'Make the very large order export stream to the browser without_running_out_of_memory_or_freezing_the_whole_page for anyone',
      at: 'verify',
      type: 'fix',
      key: 'SHOPPLATFORMINTEGRATIONS-100301',
    });
    task('rate-limit', { title: 'Add rate limiting to the API', at: 'pr', key: 'SHOP-297' });
    task('toolbar', { title: 'Add the export button to the toolbar', at: 'followup', key: 'SHOP-136' });
    writeTask(storeFolder(s, 'docs-site'), 'install-guide', { title: 'Update the install guide', at: 'plan', type: 'docs' });
    const stamp = new Date(Date.now() - 3 * 3_600_000).toISOString();
    editChats(store, (list) => [
      ...list
        .filter((c) => c.id !== REVIEW_CHAT)
        .map((c) =>
          [s.questionChat, s.permissionChat].includes(c.id) ? { ...c, task_dir: dark, task_dirs: [dark] } : c,
        ),
      {
        id: REVIEW_CHAT,
        title: 'Retry failed webhook deliveries',
        created: stamp,
        last_active: stamp,
        task_dir: review,
        task_dirs: [review],
        status: 'ended',
      },
    ]);
    s.reviewChat = REVIEW_CHAT;
    await api.waitFor(async () => (await waiting()).filter((w) => w.task).length === 2);
  };
  const openAll = async (page, s, query = '', width = 1440) => {
    await asDesktopApp(page);
    await widen(page, width);
    await go(page, s, `#/all${query}`);
    await page.getByRole('tab', { name: /^Board/ }).waitFor({ timeout: 15_000 });
  };
  // The overview with parts of it taken out, for the empty states.
  const withOverview = (page, change) =>
    page.route('**/api/overview', async (route) => {
      const res = await route.fetch();
      await route.fulfill({ response: res, json: { ...(await res.json()), ...change } });
    });
  const PROBLEM = {
    at: new Date().toISOString(),
    verdict: 'problem',
    summary: 'The export test was never run: both test calls failed on a syntax error in src/format.js.',
    unseen: true,
  };
  const openReview = async (page, s, { auto = null, width = 1440, asked = true } = {}) => {
    const task = { repoId: s.shopId, slug: s.reviewSlug };
    rmSync(path.join(s.home, 'live-review', `task~${task.repoId}~${task.slug}.json`), { force: true });
    if (asked || auto) writeLiveReview(s, auto, task);
    await asDesktopApp(page);
    await widen(page, width);
    await go(page, s, `#/review/task/${task.repoId}/${task.slug}`);
    await page.getByRole('link', { name: 'All reviews' }).waitFor();
  };
  const timelineStep = (page, name) =>
    page.getByRole('region', { name: 'Steps' }).getByRole('button', { name: new RegExp(`^${name}`) });
  // Phone access as it is with Tailscale running, one paired phone and a pairing open (nothing is asked of the real Tailscale).
  const phoneOn = async (page) => {
    await page.route('**/api/remote', (route) =>
      route.fulfill({
        json: {
          enabled: true,
          url: 'https://my-mac.tail1234.ts.net:8443',
          httpsPort: 8443,
          tailscale: { state: 'ok', message: '' },
          devices: [
            { id: 'd1', name: "A phone", pairedAt: '2026-12-01T09:00:00.000Z', lastSeenAt: '2026-12-20T09:00:00.000Z', current: false },
          ],
          pairing: { cancelled: false },
        },
      }),
    );
    await page.route('**/api/remote/pair', (route) =>
      route.fulfill({
        json: {
          url: 'https://my-mac.tail1234.ts.net:8443/pair?c=a11y-fixture-code',
          shortCode: 'K7QF-2MXD',
          expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
        },
      }),
    );
  };
  const openSettings = async (page, s, address, width = 1440) => {
    await asDesktopApp(page);
    await widen(page, width);
    await go(page, s, `#/settings/${address(s)}`);
    await page.getByRole('navigation', { name: 'Settings sections' }).waitFor({ timeout: 15_000 });
  };
  const workflowTab = (page, name) =>
    page.getByRole('group', { name: 'Workflow file' }).getByRole('button', { name }).click({ timeout: 15_000 });
  const RULES_TEXT = `# Rules\n\nRead these first.\n\n## Understand\n\n${'Ask one question at a time and wait for the answer before the next one. '.repeat(12)}\n\n## Build\n\n\`\`\`sh\n## not a heading, a comment in a script\nnpm test\n\`\`\`\n\n${'Keep the change small.\n'.repeat(30)}\n## Verify\n\nRun the checks.\n${'\n- one more check'.repeat(40)}\n`;
  S.push({
    name: 'layout',
    desktop: true,
    env: { FAKE_CLAUDE_SCRIPT_FILE: scriptFile, FAKE_CLAUDE_MCP_SERVERS: MCP_CONNECTED },
    prepare: prepareLayout,
    states: [
      ...[1440, 1024].map((width) => ({
        name: `all projects, Board (${width}px${width === 1440 ? '; phone' : ''})`,
        phone: width === 1440,
        async run(page, s) {
          await openAll(page, s, '', width);
          await page.getByRole('region', { name: /^Build/ }).getByText('At Release note, after Build').waitFor();
          await page.getByText('2 chats waiting').waitFor();
        },
      })),
      {
        name: 'all projects, Board filtered to one project (1440px; phone)',
        phone: true,
        async run(page, s) {
          await openAll(page, s, `?project=${s.docsId}`);
          await page.getByRole('button', { name: 'Update the install guide' }).waitFor();
          if (await page.getByRole('main').getByRole('button', { name: 'Add a CSV export' }).count())
            throw new Error('the filter shows a task of another project');
        },
      },
      {
        name: 'all projects, Board, the project filter open (1440px)',
        async run(page, s) {
          await openAll(page, s);
          await page.getByRole('combobox', { name: 'Project' }).click();
          await page.getByRole('option', { name: 'docs-site' }).waitFor();
        },
      },
      ...[1440, 1024].map((width) => ({
        name: `all projects, Projects, with problems on cards (${width}px${width === 1440 ? '; phone' : ''})`,
        phone: width === 1440,
        async run(page, s) {
          await openAll(page, s, '?tab=projects', width);
          await page.getByText('The folder is gone').waitFor();
        },
      })),
      ...[1440, 1024].map((width) => ({
        name: `all projects, Needs you (${width}px${width === 1440 ? '; phone' : ''})`,
        phone: width === 1440,
        async run(page, s) {
          await openAll(page, s, '?tab=needs', width);
          await page.getByText('Chat only, no task').waitFor();
        },
      })),
      {
        name: 'all projects, no tasks (1440px; phone)',
        phone: true,
        async run(page, s) {
          await withOverview(page, { tasks: [], needsYou: [] });
          await openAll(page, s);
          await page.getByText('No tasks in progress.').waitFor();
        },
      },
      {
        name: 'all projects, nothing waits (1440px)',
        async run(page, s) {
          await withOverview(page, { needsYou: [] });
          await openAll(page, s, '?tab=needs');
          await page.getByText('Nothing is waiting for you.').waitFor();
        },
      },
      {
        name: 'all projects, no projects (1440px; phone)',
        phone: true,
        async run(page, s) {
          await withOverview(page, { projects: [], tasks: [], needsYou: [] });
          await asDesktopApp(page);
          await widen(page, 1440);
          await go(page, s, '#/all');
          await page.getByText('No projects yet').first().waitFor();
          if (await page.getByRole('tab').count()) throw new Error('tabs without a project');
        },
      },
      ...[1440, 1024].map((width) => ({
        name: `live review of a task, a problem found, Build open (${width}px${width === 1440 ? '; phone, What happened' : ''})`,
        phone: width === 1440,
        async run(page, s) {
          await openReview(page, s, { auto: PROBLEM, width });
          if (isPhone(page)) await page.getByRole('tab', { name: 'What happened' }).click();
          await timelineStep(page, 'Build').and(page.locator('[aria-expanded="true"]')).waitFor({ timeout: 15_000 });
          await page.waitForSelector('[aria-label="Loading the transcript"]', { state: 'detached' });
          // Usage of a step the task no longer lists, under the only name it has: its id.
          await timelineStep(page, 'Design check').waitFor();
        },
      })),
      {
        name: 'live review of a task, a problem found, Ask Claude',
        phoneOnly: true,
        async run(page, s) {
          await openReview(page, s, { auto: PROBLEM });
          await page.getByRole('tab', { name: 'Ask Claude' }).click();
          await page.getByRole('button', { name: 'Ask what went wrong' }).waitFor();
        },
      },
      {
        name: 'live review of a task, OK (1440px)',
        async run(page, s) {
          await openReview(page, s, { auto: { ...PROBLEM, verdict: 'ok', summary: 'The checks ran and passed.', unseen: false } });
          await page.getByRole('region', { name: 'Auto review' }).waitFor();
        },
      },
      {
        name: 'live review of a task, no review yet, Plan and Token details open (1440px; phone)',
        phone: true,
        async run(page, s) {
          await openReview(page, s, { asked: false });
          await timelineStep(page, 'Plan').click({ timeout: 15_000 });
          await timelineStep(page, 'Release note').click();
          await page.getByText('Nothing recorded for this step yet.').waitFor();
          await page.getByRole('button', { name: /^Token details/ }).click();
          await page.getByText('Model requests').waitFor();
          if (await page.getByRole('region', { name: 'Auto review' }).count()) throw new Error('a verdict without a review');
        },
      },
      {
        name: 'live review of a task, What happened failed to load (1440px)',
        async run(page, s) {
          await page.route('**/api/usage/task?**', (route) =>
            route.fulfill({ status: 500, json: { error: { code: 'internal', message: 'The usage index could not be read.' } } }),
          );
          await openReview(page, s);
          await page.getByRole('complementary', { name: 'What happened' }).getByRole('button', { name: 'Retry' }).waitFor({ timeout: 20_000 });
          await page.getByRole('textbox', { name: 'Ask a question about this review' }).waitFor();
        },
      },
      {
        name: 'live review of a chat without a task (1440px; phone)',
        phone: true,
        async run(page, s) {
          writeUsageSession({ ...s, fixture: path.join(layoutDir, 'docs-site') }, s.freeChat);
          await asDesktopApp(page);
          await widen(page, 1440);
          await go(page, s, `#/review/chat/${s.docsId}/${s.freeChat}`);
          if (isPhone(page)) await page.getByRole('tab', { name: 'What happened' }).click();
          await page.getByRole('button', { name: /The whole session/ }).waitFor({ timeout: 15_000 });
        },
      },
      ...[1440, 1024].map((width) => ({
        name: `live review list, a problem and one without (${width}px${width === 1440 ? '; phone' : ''})`,
        phone: width === 1440,
        async run(page, s) {
          writeLiveReview(s, PROBLEM, { repoId: s.shopId, slug: s.reviewSlug });
          writeLiveReview(s, { ...PROBLEM, verdict: 'ok', summary: '', unseen: false }, { repoId: s.shopId, slug: 'rate-limit' });
          await asDesktopApp(page);
          await widen(page, width);
          await go(page, s, '#/review?show=all');
          await page.getByRole('list', { name: 'Tasks and chats' }).getByText('Problem found').first().waitFor({ timeout: 15_000 });
        },
      })),
      ...[
        ['General', () => 'general', (p) => p.getByRole('heading', { name: 'Behaviour' })],
        ['Accounts & tools', () => 'accounts', (p) => p.getByText('Ready', { exact: true }).first()],
        ['Tasks & plans', () => 'workflow', (p) => p.getByLabel('Branch pattern')],
        ['Guardrails', () => 'workflow/guardrails', (p) => p.getByRole('table', { name: 'Rails' })],
        ['Live review', () => 'review', (p) => p.getByRole('heading', { name: 'Live review', level: 2 })],
        ['About & diagnostics', () => 'about', (p) => p.getByText(/^Server log/)],
        ['Phone access, off', () => 'phone', (p) => p.getByRole('switch', { name: 'Phone access' })],
        ['Project commands', (s) => `project/${s.shopId}/commands`, (p) => p.getByLabel('Dev server')],
        ['Allowed commands', (s) => `project/${s.shopId}/allowed`, (p) => p.getByRole('heading', { name: /Allowed commands/ }).first()],
        ['Terminal access', (s) => `project/${s.shopId}/terminal`, (p) => p.getByRole('heading', { name: /Terminal access/ }).first()],
      ].flatMap(([label, address, ready]) =>
        [1440, 1024].map((width) => ({
          name: `settings page ${label} (${width}px${width === 1440 ? '; phone' : ''})`,
          phone: width === 1440,
          async run(page, s) {
            await openSettings(page, s, address, width);
            await ready(page).waitFor({ timeout: 15_000 });
            await settle(page, 400);
          },
        })),
      ),
      ...[1440, 1024].map((width) => ({
        name: `settings page Rules with the outline (${width}px${width === 1440 ? '; phone' : ''})`,
        phone: width === 1440,
        async run(page, s) {
          await openSettings(page, s, () => 'workflow', width);
          await workflowTab(page, 'Rules');
          await page.getByLabel('Rules', { exact: true }).fill(RULES_TEXT);
          const outline = page.getByRole('navigation', { name: 'On this page' });
          if ((await outline.getByRole('button').count()) !== 3) throw new Error('the outline should have 3 headings');
          await outline.getByRole('button', { name: 'Verify' }).click();
        },
      })),
      ...[1440, 1024].map((width) => ({
        name: `settings page Phone access, on, pairing (${width}px${width === 1440 ? '; phone' : ''})`,
        phone: width === 1440,
        async run(page, s) {
          await phoneOn(page);
          await openSettings(page, s, () => 'phone', width);
          await page.getByRole('button', { name: 'Pair a phone' }).click({ timeout: 15_000 });
          await page.getByText('K7QF-2MXD').waitFor();
        },
      })),
      {
        name: 'settings, Discard changes? when leaving through the sidebar (1440px)',
        async run(page, s) {
          // A page that does not scroll: axe reports a scrolling region behind a modal dialog as unreachable by keyboard.
          await openSettings(page, s, () => `project/${s.shopId}/commands`);
          await page.getByLabel('Dev server').fill('npm run dev', { timeout: 15_000 });
          await page.waitForSelector('[aria-label="Unsaved changes"]');
          await page.getByRole('button', { name: /^All projects/ }).first().click();
          await page.getByRole('dialog', { name: 'Discard changes?' }).waitFor();
        },
      },
      {
        name: 'usage, tiles and By task with bars (1440px; phone)',
        phone: true,
        async run(page, s) {
          await asDesktopApp(page);
          await widen(page, 1440);
          await go(page, s, '#/usage?range=7d&group=task');
          await page.getByRole('region', { name: 'Totals' }).waitFor({ timeout: 15_000 });
          await page.getByText('Retry failed webhook deliveries').first().waitFor();
        },
      },
      {
        name: 'usage, tiles (1024px)',
        async run(page, s) {
          await asDesktopApp(page);
          await widen(page, 1024);
          await go(page, s, '#/usage?range=7d&group=task');
          await page.getByRole('region', { name: 'Totals' }).waitFor({ timeout: 15_000 });
        },
      },
    ],
  });

  // The "Commands for this project" card (4.2.0 plan 7): an app repo's chat asks for it over the relay, as propose_commands does.
  S.push({
    name: 'the command card',
    desktop: true,
    env: { FAKE_CLAUDE_SCRIPT: 'hang', FAKE_CLAUDE_MCP_SERVERS: MCP_CONNECTED },
    async prepare(s, api) {
      await api('POST', '/api/preferences', { onboardingCompleted: true });
      s.cardRepo = (await api('POST', '/api/projects/open', { dir: makeProject('card-app'), mode: 'machine' })).repoId;
      s.chatId = (await api('POST', `/api/repos/${s.cardRepo}/chats`, { message: 'Start the project', inCheckout: true })).id;
      const mcp = path.join(storeFolder(s, 'card-app'), 'ui', `mcp-${s.chatId}.json`);
      await api.waitFor(async () => existsSync(mcp));
      const { env } = JSON.parse(readFileSync(mcp, 'utf8')).mcpServers.shipline_ui;
      // Held until the card is answered or the server stops.
      fetch(env.SHIPLINE_UI_COMMANDS_URL, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-shipline-relay': env.SHIPLINE_UI_RELAY_SECRET },
        body: JSON.stringify({ test: 'node --test', dev: 'node src/server.js', qa: 'HOME="$(mktemp -d)" node src/server.js', reason: 'This project has no commands yet, and QA needs its own copy of the app with test data.' }),
      }).catch(() => {});
      await sleep(500);
    },
    states: [
      {
        name: 'the command card: three commands to save',
        phone: true,
        async run(page, s) {
          await go(page, s, `#/chat/${s.chatId}`);
          await page.getByText('Commands for this project').first().waitFor({ timeout: 15_000 });
        },
      },
      {
        name: 'the command card: a refused QA command',
        phone: true,
        async run(page, s) {
          await go(page, s, `#/chat/${s.chatId}`);
          await page.getByLabel('QA', { exact: true }).fill('npm install x && npm start');
          await page.getByRole('button', { name: 'Save', exact: true }).click();
          await page.getByText(/guardrails would stop QA/).waitFor({ timeout: 15_000 });
        },
      },
    ],
  });

  // The test-commands card, the offer of a fresh chat at Verify and the line after a break (4.2.0 plan 8).
  S.push({
    name: 'plan 8 cards',
    env: { FAKE_CLAUDE_SCRIPT: 'hang', FAKE_CLAUDE_MCP_SERVERS: MCP_CONNECTED },
    async prepare(s, api) {
      const repo = `/api/repos/${s.repoId}`;
      s.chatId = (await api('POST', `${repo}/chats`, { message: 'Add an export', controls: { permissionMode: 'manual' }, inCheckout: true })).id;
      const store = path.join(s.home, 'projects');
      const mcpOf = () => readdirSync(store).map((d) => path.join(store, d, 'ui', `mcp-${s.chatId}.json`)).find(existsSync);
      await api.waitFor(async () => mcpOf());
      const mcp = mcpOf();
      s.relay = JSON.parse(readFileSync(mcp, 'utf8')).mcpServers.shipline_ui.env;
      execFileSync(process.execPath, [path.join(s.fixture, '.shipline', 'bin', 'stage.mjs'), 'start', '--title', 'a11y plan 8'], {
        cwd: s.fixture,
        env: { ...process.env, SHIPLINE_HOME: s.home, SHIPLINE_SESSION: s.chatId },
      });
      const task = path.join(path.dirname(path.dirname(mcp)), 'tasks', 'a11y-plan-8');
      const commands = [
        'printf "safe \u202egnp.exe"',
        `curl -sS -X POST localhost:3000/api/items -H "content-type: application/json" -d '${JSON.stringify({ name: 'x'.repeat(160) })}'`,
        ...Array.from({ length: 40 }, (_, i) => `node --test --test-name-pattern="export case ${i + 1}"`),
      ];
      writeFileSync(
        path.join(task, 'test-cases.json'),
        JSON.stringify({ version: 1, rounds: 0, cases: commands.map((command, i) => ({ id: `TC-${i + 1}`, title: 't', criterion: 'c', type: 'cli', expected: 'e', run: [{ step: 'command', command }] })) }),
      );
      // Commands approved before: the first two are new.
      const manifest = path.join(task, 'manifest.json');
      const m = JSON.parse(readFileSync(manifest, 'utf8'));
      m.qa_commands_last = { commands: commands.slice(2), commandsHash: 'x', at: new Date().toISOString() };
      writeFileSync(manifest, JSON.stringify(m));
      // A session file that says the chat is large.
      const dir = path.join(path.dirname(s.home), 'claude-config', 'projects', 'a11y-large');
      mkdirSync(dir, { recursive: true });
      writeFileSync(path.join(dir, `${s.chatId}.jsonl`), `${JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [], usage: { input_tokens: 10, cache_read_input_tokens: 212_000 } } })}\n`);
      // Held until the card is answered or the server stops.
      s.call = (url) => {
        fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'x-shipline-relay': s.relay.SHIPLINE_UI_RELAY_SECRET }, body: '{}' }).catch(() => {});
      };
      s.call(s.relay.SHIPLINE_UI_QA_COMMANDS_URL);
      await sleep(500);
    },
    states: [
      {
        name: 'the test commands card, a long list with new ones first',
        phone: true,
        async run(page, s) {
          await go(page, s, `#/chat/${s.chatId}`);
          await page.getByText('2 new since your last approval').waitFor({ timeout: 15_000 });
          await page.getByRole('button', { name: 'Run them' }).waitFor();
        },
      },
      {
        name: 'the fresh chat card at Verify',
        phone: true,
        async run(page, s) {
          await go(page, s, `#/chat/${s.chatId}`);
          if (!s.verifyAsked) {
            s.verifyAsked = true;
            await page.getByRole('button', { name: 'Not yet' }).click();
            s.call(s.relay.SHIPLINE_UI_FRESH_CHAT_URL);
          }
          await page.getByRole('button', { name: 'Continue in a fresh chat' }).waitFor({ timeout: 15_000 });
        },
      },
    ],
  });
  S.push({
    name: 'plan 8 break line',
    env: { FAKE_CLAUDE_SCRIPT: 'normal-turn', FAKE_CLAUDE_MCP_SERVERS: MCP_CONNECTED },
    async prepare(s, api) {
      s.chatId = (await api('POST', `/api/repos/${s.repoId}/chats`, { message: 'Add an export', inCheckout: true })).id;
      await sleep(1000);
    },
    states: [
      {
        name: 'the line above the composer after a long break',
        phone: true,
        async run(page, s) {
          await page.route(`**/chats/${s.chatId}/fresh`, (route) =>
            route.fulfill({ json: { offer: true, tokens: 212_000, at: new Date(Date.now() - 7_200_000).toISOString(), limit: 100_000, breakMs: 3_600_000 } }),
          );
          await go(page, s, `#/chat/${s.chatId}`);
          await page.getByText('This chat is large (212').waitFor({ timeout: 15_000 });
        },
      },
    ],
  });

  return S.map((sc) => ({ ...sc, settle, go, dismissToasts }));
}

// ---------- main ----------

async function main() {
  if (process.platform === 'win32') {
    console.log(
      'a11y: the check runs on macOS and Linux (the fake claude needs a POSIX shebang); skipped on Windows.',
    );
    return 0;
  }
  const executablePath = findChromium();
  if (!flag('--no-build')) {
    log('Building the UI...');
    execFileSync('pnpm', ['--filter', './packages/ui', 'build'], { cwd: ROOT, stdio: 'inherit' });
  } else if (!existsSync(path.join(CLI, 'ui-dist', 'index.html'))) {
    console.error('a11y: packages/cli/ui-dist is not built; run without --no-build.');
    return 2;
  }
  chmodSync(FAKE_CLAUDE, 0o755);

  const scratch = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'shipline-a11y-')));
  const home = path.join(scratch, 'home');
  const claudeConfig = path.join(scratch, 'claude-config');
  mkdirSync(path.join(claudeConfig, 'projects'), { recursive: true });
  process.env.SHIPLINE_HOME = home;
  const plain = path.join(scratch, 'plain');
  mkdirSync(plain);
  git(plain, 'init', '-q');
  const fixture = makeFixtureRepo(scratch);
  dirtyFixtureRepo(fixture);
  const release = path.join(scratch, 'release');
  log(`Fixture repo: ${fixture}`);

  const browser = await chromium.launch({ executablePath, headless: true });
  let failed = false;
  try {
    for (const sc of scenarios({ fixture, plain })) {
      const wanted = (st) => !only || `${sc.name} ${st.name}`.toLowerCase().includes(only);
      if (!sc.states.some(wanted)) continue;
      rmSync(path.join(home, 'jira-tickets.json'), { force: true });
      rmSync(release, { force: true });
      const server = await startServer(
        { FAKE_CLAUDE_RELEASE: release, ...sc.env },
        fixture,
        home,
        claudeConfig,
        { desktop: Boolean(sc.desktop) },
      );
      const context = await browser.newContext({
        viewport: DESKTOP,
        reducedMotion: 'reduce',
        colorScheme: 'light',
      });
      // The notifications toast stays away unless a state asks for it (it would sit over what a state clicks).
      await context.addInitScript(() => {
        try {
          localStorage.setItem('shipline.notify.bannerDismissed', '1');
        } catch {}
      });
      const s = { ...server, home, release, fixture };
      const api = async (method, p, body) => {
        const r = await context.request.fetch(`${server.base}${p}`, {
          method,
          data: body,
          headers: { origin: server.base },
        });
        const text = await r.text();
        if (!r.ok()) throw new Error(`${method} ${p}: ${r.status()} ${text}`);
        return text ? JSON.parse(text) : {};
      };
      api.waitFor = async (fn, ms = 20_000) => {
        const t0 = Date.now();
        for (;;) {
          const v = await fn().catch(() => null);
          if (v) return v;
          if (Date.now() - t0 > ms) throw new Error(`timed out waiting in "${sc.name}"`);
          await sleep(150);
        }
      };
      try {
        // The token exchange sets the cookie for this context.
        const first = await context.newPage();
        await first.goto(server.url);
        await first.close();
        if (sc.prepare) await sc.prepare(s, api);
        for (const st of sc.states) {
          if (!wanted(st)) continue;
          const views = [];
          if (!st.phoneOnly) views.push(['desktop', DESKTOP]);
          if ((st.phone || st.phoneOnly) && !flag('--no-phone')) views.push(['phone', PHONE]);
          for (const [vname, size] of views) {
            const label = `${sc.name} / ${st.name}`;
            const page = await context.newPage();
            await page.setViewportSize(size);
            try {
              await st.run(page, s);
              if (!st.keepToasts) await sc.dismissToasts(page);
              await axeCheck(page, label, vname);
              if (flag('--reflow')) await reflowCheck(page, `${label} (${vname})`);
              log(`  checked ${label} (${vname})`);
            } catch (e) {
              failed = true;
              console.error(`  ERROR in ${label} (${vname}): ${e.message.split('\n')[0]}`);
              // What the page showed when the state failed, to look at by eye.
              if (shots) {
                mkdirSync(shots, { recursive: true });
                const name = `ERROR-${label}-${vname}`.replace(/[^A-Za-z0-9]+/g, '-');
                await page.screenshot({ path: path.join(shots, `${name}.png`) }).catch(() => {});
              }
            } finally {
              // A state's cleanup runs after its check (e.g. stopping a dev server it started).
              if (st.after)
                await st
                  .after(page, s)
                  .catch((e) => console.error(`  cleanup in ${label}: ${e.message}`));
              await page.close();
            }
          }
        }
      } finally {
        await context.close();
        await server.stop();
      }
    }
  } finally {
    await browser.close();
    rmSync(scratch, { recursive: true, force: true });
  }

  // The report: one entry per rule and element, with where it showed.
  const grouped = new Map();
  for (const v of violations) {
    const key = `${v.page}\u0000${v.rule}\u0000${v.target}`;
    const g = grouped.get(key) || { ...v, where: new Set() };
    g.where.add(`${v.viewport} ${v.combo}`);
    grouped.set(key, g);
  }
  const byPage = new Map();
  for (const g of grouped.values()) byPage.set(g.page, (byPage.get(g.page) || 0) + 1);
  for (const g of grouped.values()) {
    console.error(
      `\n[${g.impact}] ${g.rule}: ${g.help}\n  page:    ${g.page}\n  element: ${g.target}\n  why:     ${g.summary}\n  in:      ${[...g.where].join(', ')}`,
    );
  }
  for (const r of reflow) console.warn(`reflow: ${r}`);
  log(
    `\n${checks} axe runs over ${counts.size} pages and states (wcag2a, wcag2aa, wcag21a, wcag21aa; mocha and graphite, light and dark).`,
  );
  log('Violations by page:');
  for (const [p] of counts) log(`  ${String(byPage.get(p) || 0).padStart(3)}  ${p}`);
  log(`Total: ${grouped.size} violation${grouped.size === 1 ? '' : 's'}.`);
  return grouped.size > 0 || failed ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
