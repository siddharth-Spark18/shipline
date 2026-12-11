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
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'packages', 'cli');
const FIXTURE = path.join(ROOT, 'scripts', 'a11y-fixture');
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
    [path.join(CLI, 'bin', 'shipline.mjs'), 'init', '--dir', dir],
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
async function startServer(env, dir, home, claudeConfig) {
  const child = spawn(
    process.execPath,
    [path.join(CLI, 'bin', 'shipline.mjs'), 'ui', '--dir', dir, '--no-open'],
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
  const usage = (i, o, cr, c5) => ({ input_tokens: i, output_tokens: o, cache_read_input_tokens: cr, cache_creation: { ephemeral_5m_input_tokens: c5, ephemeral_1h_input_tokens: 0 } });
  const lines = [];
  [2, 1, 0].forEach((ago, n) => {
    const at = new Date(Date.now() - ago * day - 60_000).toISOString();
    lines.push(line({ type: 'assistant', timestamp: at, requestId: `${sessionId}-req-${n}`, message: { id: `${sessionId}-msg-${n}`, model: n === 1 ? 'claude-sonnet-5-5' : 'claude-opus-5-5', usage: usage(1200 * (n + 1), 800, 40_000 * (n + 1), 3000), content: [{ type: 'tool_use', id: `tool-${n}`, name: 'Read', input: { file_path: 'README.md' } }] } }));
    lines.push(line({ type: 'user', timestamp: at, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `tool-${n}`, content: 'x'.repeat(n === 2 ? 120_000 : 400) }] } }));
  });
  const at = new Date(Date.now() - 30_000).toISOString();
  lines.push(line({ type: 'assistant', timestamp: at, requestId: `${sessionId}-req-agent`, message: { id: `${sessionId}-msg-agent`, model: 'claude-opus-5-5', usage: usage(900, 300, 20_000, 0), content: [{ type: 'tool_use', id: 'tool-agent', name: 'Agent', input: { description: 'Look around', subagent_type: 'Explore' } }] } }));
  lines.push(line({ type: 'user', timestamp: at, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool-agent', content: 'Found it.', is_error: false }] } }));
  lines.push(line({ type: 'user', timestamp: at, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool-0', content: 'No such file', is_error: true }] } }));
  writeFileSync(path.join(dir, `${sessionId}.jsonl`), lines.join('\n') + '\n');
  const sub = path.join(dir, sessionId, 'subagents');
  mkdirSync(sub, { recursive: true });
  const subLine = (o) => JSON.stringify({ cwd: s.fixture, sessionId, isSidechain: true, agentId: 'a1', ...o });
  writeFileSync(
    path.join(sub, 'agent-a1.jsonl'),
    [
      subLine({ type: 'user', timestamp: at, message: { role: 'user', content: 'Look around' } }),
      subLine({ type: 'assistant', timestamp: at, requestId: `${sessionId}-req-sub`, message: { id: `${sessionId}-msg-sub`, model: 'claude-haiku-4-5', usage: usage(300, 100, 5000, 0), content: [{ type: 'tool_use', id: 'tool-sub', name: 'Grep', input: { pattern: 'usage' } }] } }),
      subLine({ type: 'user', timestamp: at, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tool-sub', content: 'src/a.js:1:usage' }] } }),
    ].join('\n') + '\n',
  );
  writeFileSync(path.join(sub, 'agent-a1.meta.json'), JSON.stringify({ agentType: 'Explore', description: 'Look around', toolUseId: 'tool-agent' }));
}

/**
 * A stored Live review of the chat s.chatId: the record and the review session's own JSONL (a question, an answer with a Read
 * call and its result, and the final text), where Claude Code would have written them. `auto` is the record's Auto verdict.
 */
function writeLiveReview(s, auto = null) {
  const claudeConfig = path.join(path.dirname(s.home), 'claude-config');
  const dir = path.join(claudeConfig, 'projects', 'a11y-live-review');
  mkdirSync(dir, { recursive: true });
  const sessionId = '5a11ed00-0000-4000-8000-000000000001';
  const key = `chat~${s.repoId}~${s.chatId}`;
  const at = new Date(Date.now() - 60_000).toISOString();
  const line = (o) => JSON.stringify({ sessionId, cwd: path.join(s.home, 'live-review', 'cwd'), timestamp: at, ...o });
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
          usage: { input_tokens: 2400, output_tokens: 160, cache_read_input_tokens: 9000, cache_creation: { ephemeral_5m_input_tokens: 600, ephemeral_1h_input_tokens: 0 } },
          content: [
            { type: 'text', text: 'I will look at the chat transcript first.' },
            { type: 'tool_use', id: 'r-tool-1', name: 'Read', input: { file_path: 'README.md' } },
          ],
        },
      }),
      line({ type: 'user', uuid: 'r-u2', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'r-tool-1', content: '# Todo app' }] } }),
      line({
        type: 'assistant',
        uuid: 'r-a2',
        requestId: 'req-r2',
        message: {
          id: 'msg-r2',
          model: 'claude-haiku-4-5',
          usage: { input_tokens: 2600, output_tokens: 220, cache_read_input_tokens: 9600, cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 0 } },
          content: [{ type: 'text', text: 'Nothing went wrong in this chat: the turn ended with a result and no tool errors.' }],
        },
      }),
    ].join('\n') + '\n',
  );
  const reviews = path.join(s.home, 'live-review');
  mkdirSync(reviews, { recursive: true });
  const now = new Date().toISOString();
  writeFileSync(
    path.join(reviews, `${key}.json`),
    JSON.stringify({ version: 1, key, target: { kind: 'chat', repoId: s.repoId, chatId: s.chatId }, sessionId, model: 'haiku', created: now, updated: now, ...(auto ? { auto } : {}) }),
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

  const tickets = (name, extraEnv, ready) => ({
    name: `tickets ${name}`,
    env: { FAKE_CLAUDE_SCRIPT: 'noop', FAKE_CLAUDE_MCP_SERVERS: MCP_CONNECTED, ...extraEnv },
    states: [
      {
        name: `new chat, ticket picker ${name}`,
        phone: name === 'ok',
        async run(page, s) {
          await go(page, s, `#/new/${s.repoId}`);
          await page.waitForSelector(ready, { timeout: 15_000 });
          await settle(page, 300);
        },
      },
    ],
  });
  S.push(tickets('ok', { FAKE_CLAUDE_FETCH: 'ok' }, 'text=/PROJ-|Jira|ticket/i'));
  S.push(
    tickets(
      'empty',
      {
        FAKE_CLAUDE_FETCH_RESULT: JSON.stringify({
          site: 'https://acme.atlassian.net',
          tickets: [],
        }),
      },
      'text=/no open tickets|nothing assigned|No tickets|empty/i',
    ),
  );
  S.push(
    tickets(
      'missing',
      { FAKE_CLAUDE_MCP_SERVERS: JSON.stringify([{ name: 'shipline_ui', status: 'connected' }]) },
      'text=/connect|Atlassian|Jira/i',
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
      'text=/sign in|authenticate|needs|Atlassian/i',
    ),
  );
  S.push(
    tickets(
      'error',
      { FAKE_CLAUDE_FETCH: 'envelope-error' },
      'text=/could not|couldn.t|failed|error/i',
    ),
  );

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
          await page.getByRole('button', { name: 'More' }).click();
          await page.waitForSelector('[role="menu"]');
        },
      },
      {
        name: 'chat: End chat dialog',
        async run(page, s) {
          await go(page, s, `#/chat/${s.chatId}`);
          await page.getByRole('button', { name: 'More' }).click();
          await page.getByRole('menuitem', { name: 'End chat' }).click();
          await page.waitForSelector('[role="dialog"]');
        },
      },
      {
        name: 'all projects (overview)',
        phone: true,
        async run(page, s) {
          await go(page, s, '#/all');
          await page.waitForSelector('main');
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
        name: 'usage explorer, by task',
        phone: true,
        async run(page, s) {
          writeUsageSession(s);
          await go(page, s, '#/usage?range=7d&group=task');
          await page.waitForSelector('text=API-equivalent cost');
          await page.waitForSelector('text=Daily trend');
        },
      },
      {
        name: 'usage explorer, by tool with filter chips',
        phone: true,
        async run(page, s) {
          writeUsageSession(s);
          await go(page, s, `#/usage?range=all&group=tool&repo=${s.repoId}`);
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
          await page.getByRole('button', { name: /Explore/ }).click();
          await page.waitForSelector('text=Grep');
        },
      },
      {
        name: 'live review, empty',
        phone: true,
        async run(page, s) {
          await go(page, s, `#/review/chat/${s.repoId}/${s.chatId}`);
          // Below `lg` the page opens on "What happened" when there is no conversation yet.
          if (page.viewportSize().width < 1024) await page.getByRole('tab', { name: 'Ask Claude' }).click();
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
          await page.getByRole('button', { name: 'More' }).click();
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
          if (page.viewportSize().width < 1024) await page.getByRole('tab', { name: 'What happened' }).click();
          await page.getByRole('button', { name: /The whole session/ }).click();
          await page.waitForSelector('[aria-label="Loading the transcript"]', { state: 'detached' });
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
          await page.waitForSelector('[aria-label="Tasks and chats"]');
          await page.waitForSelector('text=Reviewed', { state: 'attached' });
        },
      },
      {
        name: 'live review list, Auto on with a problem found',
        phone: true,
        // After the list scenario above; the settings file stays for the scenarios after it.
        async run(page, s) {
          writeUsageSession(s);
          writeLiveReview(s, { at: new Date().toISOString(), verdict: 'problem', summary: 'Two tool calls failed in a row', unseen: true });
          writeFileSync(path.join(s.home, 'live-review', 'settings.json'), JSON.stringify({ mode: 'auto', dailyCapUsd: 2 }));
          await go(page, s, '#/review');
          await page.waitForSelector('[aria-label="Tasks and chats"]');
          await page.waitForSelector('text=Problem found');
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
          await page.waitForSelector('text=Rails');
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
          await field.scrollIntoViewIfNeeded();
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
            [path.join(CLI, 'bin', 'shipline.mjs'), 'ui', '--dir', plain, '--no-open'],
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
  S.push(
    promptScenario(
      'relay-ask',
      'question prompt (single and multi-select tabs)',
      '[data-question-card]',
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
      await api.waitFor(async () => {
        const c = await api('GET', `/api/repos/${s.repoId}/chats/${r.id}`);
        return c.chat.task_dir || null;
      });
    },
    states: [
      {
        name: 'task panel: compact Task tab, Claude working',
        async run(page, s) {
          await go(page, s, `#/chat/${s.chatId}`);
          await page.waitForSelector('[aria-current="step"]');
          await settle(page, 200);
        },
      },
    ],
  });

  // Plan approval: the task's documents are written first, then the fake claude asks the fixed plan question.
  S.push({
    name: 'plan approval and the review panel',
    env: { FAKE_CLAUDE_SCRIPT: 'a11y-plan-approval', FAKE_CLAUDE_MCP_SERVERS: MCP_CONNECTED },
    async prepare(s, api) {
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
      writeFileSync(s.release, 'go');
      await api.waitFor(
        async () => (await api('GET', `/api/repos/${s.repoId}/chats/${r.id}`)).entries.length > 2,
      );
    },
    states: [
      {
        name: 'plan approval: panel opens on plan.md, approval bar',
        phone: true,
        async run(page, s) {
          await go(page, s, `#/chat/${s.chatId}`);
          await page.waitForSelector('[aria-label="Your approval"]', { timeout: 15_000 });
          await page.waitForSelector('text=Plan: add a CSV export');
          if (page.viewportSize().width > 800) {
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
          await go(page, s, `#/chat/${s.chatId}`);
          await page.waitForSelector('[aria-label="Your approval"]');
          await page.getByRole('button', { name: 'src/index.js' }).first().click();
          await page.waitForSelector('[role="group"][aria-label="File or diff"]');
          await page.getByRole('button', { name: 'File', exact: true }).click();
          await page.waitForSelector('text=exportRows');
        },
      },
      {
        name: 'panel: image view',
        async run(page, s) {
          await go(page, s, `#/chat/${s.chatId}`);
          await page.waitForSelector('[aria-label="Your approval"]');
          await page.evaluate(() => {
            // plan.md names assets/shot.png in its table; open it through its path button when there is one.
          });
          const link = page.getByRole('button', { name: 'assets/shot.png' });
          if (await link.count()) await link.first().click();
          else throw new Error('plan.md has no assets/shot.png link');
          await page.waitForSelector('img[alt="assets/shot.png"]');
        },
      },
      {
        name: 'panel: changes diff, unified and split, stepping with j',
        async run(page, s) {
          await go(page, s, `#/chat/${s.chatId}`);
          await page.waitForSelector('[aria-label="Review panel"]');
          await page.getByRole('tab', { name: 'Changes' }).click();
          await page.waitForSelector('[aria-label="Changed files"]');
          await page.getByRole('button', { name: 'Split' }).click();
          await page.locator('[aria-label="Changed files"] button').first().focus();
          await page.keyboard.press('j');
          await page.waitForTimeout(200);
        },
      },
      {
        name: 'panel: full width',
        async run(page, s) {
          await go(page, s, `#/chat/${s.chatId}`);
          await page.waitForSelector('[aria-label="Review panel"]');
          await page.getByRole('button', { name: 'Full width' }).click();
          await page.waitForTimeout(200);
        },
      },
      {
        name: 'panel: Documents list, verification.md',
        phone: true,
        async run(page, s) {
          await go(page, s, `#/chat/${s.chatId}`);
          await page.waitForSelector('[aria-label="Your approval"]');
          await page.getByRole('tab', { name: 'Documents' }).click();
          await page.getByRole('button', { name: 'verification.md' }).click();
          await page.waitForSelector('text=Verification');
        },
      },
      {
        name: 'panel: expanded wide, Task tab with Needs you',
        async run(page, s) {
          await go(page, s, `#/chat/${s.chatId}`);
          await page.waitForSelector('[aria-label="Your approval"]');
          await page.getByRole('button', { name: 'Full width' }).click();
          await page.getByRole('tab', { name: 'Task' }).click();
          await page.getByText('Needs you', { exact: true }).locator('visible=true').first().waitFor();
          await settle(page, 200);
        },
      },
      {
        name: 'panel: Documents tab (rows with step chips)',
        phone: true,
        async run(page, s) {
          await go(page, s, `#/chat/${s.chatId}`);
          await page.waitForSelector('[aria-label="Your approval"]');
          await page.getByRole('tab', { name: 'Documents' }).click();
          await page.waitForSelector('text=/updated/');
        },
      },
      {
        name: 'panel: an open document with checklists (verification.md)',
        async run(page, s) {
          await go(page, s, `#/chat/${s.chatId}`);
          await page.waitForSelector('[aria-label="Your approval"]');
          await page.getByRole('tab', { name: 'Documents' }).click();
          await page.getByRole('button', { name: 'verification.md' }).click();
          await page.waitForSelector('[role="img"][aria-label="Done"]');
        },
      },
      {
        name: 'panel: Preview stopped',
        phone: true,
        async run(page, s) {
          await go(page, s, `#/chat/${s.chatId}`);
          await page.waitForSelector('[aria-label="Your approval"]');
          await page.getByRole('tab', { name: 'Preview' }).click();
          await page.getByRole('button', { name: 'Start', exact: true }).waitFor();
        },
      },
      {
        name: 'panel: Preview running and embedded',
        async run(page, s) {
          await go(page, s, `#/chat/${s.chatId}`);
          await page.waitForSelector('[aria-label="Your approval"]');
          await page.getByRole('tab', { name: 'Preview' }).click();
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
          await go(page, s, `#/chat/${s.chatId}`);
          await page.waitForSelector('[aria-label="Your approval"]');
          await page.getByRole('tab', { name: 'Preview' }).click();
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
          await go(page, s, `#/chat/${s.chatId}`);
          await page.waitForSelector('[aria-label="Your approval"]');
          await page.getByRole('tab', { name: 'Preview' }).click();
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
        name: 'panel: wireframes.html in the sandboxed iframe',
        async run(page, s) {
          await go(page, s, `#/chat/${s.chatId}`);
          await page.waitForSelector('[aria-label="Your approval"]');
          await page.getByRole('tab', { name: 'Documents' }).click();
          await page.getByRole('button', { name: 'wireframes.html' }).click();
          await page.waitForSelector('iframe[sandbox="allow-scripts"]');
          await page.waitForTimeout(400);
        },
      },
      {
        name: 'panel: resize handle focused',
        async run(page, s) {
          await go(page, s, `#/chat/${s.chatId}`);
          await page.waitForSelector('[role="separator"]');
          await page.locator('[role="separator"]').focus();
          await page.keyboard.press('ArrowLeft');
        },
      },
      {
        name: 'compact card (Back from the panel)',
        phone: true,
        async run(page, s) {
          await go(page, s, `#/chat/${s.chatId}`);
          await page.waitForSelector('[aria-label="Your approval"]');
          await page.getByRole('button', { name: 'Back' }).click();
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
        name: 'commit approval: the Changes diff in the panel',
        phone: true,
        async run(page, s) {
          await go(page, s, `#/chat/${s.chatId}`);
          await page.waitForSelector('[aria-label="Your approval"]', { timeout: 15_000 });
          await settle(page, 300);
        },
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
          await page.getByRole('button', { name: 'More' }).click();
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
