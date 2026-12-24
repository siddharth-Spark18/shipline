#!/usr/bin/env node
// `pnpm desktop:smoke`: starts the PACKAGED app (dist/mac*/Shipline.app) with Playwright, on a scratch SHIPLINE_HOME and the
// repo's fake `claude`, opens a fixture git repo in machine mode through the page (the same call the Open Folder flow makes),
// and checks that the chat page renders, that the machine setup was written, and that the repo's `git status` stays empty.
// The first launch shows the small onboarding window (560x640, fixed size); the smoke goes through its steps, and the main
// window then opens full-screen on the new-chat screen with "No folder", where a chat without a folder is started.
// It also starts a chat without a folder, lets the fake claude ask for a project (request_project), presses Create in a temp
// location and checks that the new folder has git (one empty commit, nothing else) and that the same chat opens in it.
// The app keeps its data in SHIPLINE_DESKTOP_HOME (scratch here), never in ~/.shipline, answers GET /api/accounts, and ignores
// the server record of a `shipline ui` from the npm CLI (one is planted in a second scratch SHIPLINE_HOME).
// Run `pnpm desktop:dist` first. macOS only. Node 22+.
import { execFileSync, spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = path.resolve(here, '..');
const FAKE_CLAUDE = path.resolve(pkg, '..', 'cli', 'test', 'fixtures', 'fake-claude.mjs');
const { _electron: electron } = createRequire(path.resolve(pkg, '..', '..', 'package.json'))(
  'playwright-core',
);

function fail(message) {
  console.error(`desktop smoke: ${message}`);
  process.exitCode = 1;
}

function findApp() {
  const dist = path.join(pkg, 'dist');
  if (!existsSync(dist)) return null;
  for (const d of readdirSync(dist)) {
    const bin = path.join(dist, d, 'Shipline.app', 'Contents', 'MacOS', 'Shipline');
    if (existsSync(bin)) return bin;
  }
  return null;
}

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });

const bin = process.env.SHIPLINE_DESKTOP_BIN || findApp();
if (!bin) {
  console.error(
    'desktop smoke: no packaged app in packages/desktop/dist. Run `pnpm desktop:dist` first.',
  );
  process.exit(2);
}

const tmp = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'shipline-desktop-smoke-')));
const home = path.join(tmp, 'home');
const cliHome = path.join(tmp, 'cli-home');
const repo = path.join(tmp, 'repo');
// A repo with Shipline committed in it (a CLI install): the app must open it like any other repo.
const committed = path.join(tmp, 'committed');
// Where the new project is made, and a git identity for its first commit (the app saves one only when it is given).
const projectsDir = path.join(tmp, 'projects');
const gitConfig = path.join(tmp, 'gitconfig');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Names the fake claude's script for the next chat (read when a chat starts); the app's own environment is fixed at launch.
const scriptFile = path.join(tmp, 'fake-claude-script');
mkdirSync(home);
mkdirSync(cliHome);
mkdirSync(projectsDir);
writeFileSync(gitConfig, '[user]\n\tname = t\n\temail = t@example.com\n');
// A CLI server's record: a port nothing listens on. The app must not try to attach to it or touch it.
const cliRecord = path.join(cliHome, 'server.json');
writeFileSync(
  cliRecord,
  JSON.stringify({
    pid: process.pid,
    port: 9,
    version: '0.0.0',
    key: 'x',
    startedAt: new Date().toISOString(),
  }) + '\n',
);
mkdirSync(repo);
writeFileSync(
  path.join(repo, 'package.json'),
  JSON.stringify(
    {
      name: 'fixture',
      scripts: {
        test: 'node -e 0',
        // A dev server that prints its URL (a free port) and stays up: the dev-auto step below expects it in Preview.
        dev: `node -e "const s=require('http').createServer((q,r)=>r.end('ok')).listen(0,()=>console.log('Local: http://localhost:'+s.address().port+'/'))"`,
      },
    },
    null,
    2,
  ) + '\n',
);
git(repo, 'init', '-q', '-b', 'main');
git(repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'add', '-A');
git(repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'init');

mkdirSync(path.join(committed, '.shipline', 'bin'), { recursive: true });
writeFileSync(
  path.join(committed, '.shipline', 'config.yml'),
  'version: 1\ncommands:\n  test: ""\n  lint: ""\n  build: ""\n  dev: ""\n',
);
writeFileSync(
  path.join(committed, '.shipline', 'bin', 'VERSION'),
  JSON.stringify({ package: '4.0.0', interface: 3 }) + '\n',
);
git(committed, 'init', '-q', '-b', 'main');
git(committed, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'add', '-A');
git(committed, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'init');

// Nothing here may hang CI: the whole run is capped.
const overall = setTimeout(() => {
  console.error('desktop smoke: timed out after 10 minutes');
  process.exit(1);
}, 10 * 60_000);
overall.unref();
let devUrl = null;

const app = await electron.launch({
  executablePath: bin,
  env: {
    ...process.env,
    SHIPLINE_HOME: cliHome, // what a CLI would use: the app must ignore it
    SHIPLINE_DESKTOP_HOME: home,
    CLAUDE_CONFIG_DIR: path.join(tmp, 'claude'),
    SHIPLINE_CLAUDE_BIN: FAKE_CLAUDE,
    FAKE_CLAUDE_SCRIPT: 'relay-bash',
    FAKE_CLAUDE_SCRIPT_FILE: scriptFile,
    // The fake claude leaves a session file, so the chat can be copied into its project and resumed there.
    FAKE_CLAUDE_WRITE_SESSION: '1',
    GIT_CONFIG_GLOBAL: gitConfig,
  },
});
try {
  // A fresh home: the first-run setup comes first, in its own small fixed-size window.
  const onboarding = await app.firstWindow();
  await onboarding.waitForLoadState('domcontentloaded');
  await onboarding
    .waitForFunction(() => window.location.hash === '#/onboarding', null, { timeout: 20_000 })
    .catch(() => fail(`first launch did not show onboarding (address ${onboarding.url()})`));
  const small = await app.evaluate(({ BrowserWindow }) => {
    const [w] = BrowserWindow.getAllWindows();
    return { size: w.getSize(), resizable: w.isResizable(), fullScreenable: w.isFullScreenable() };
  });
  if (small.size[0] !== 560 || small.size[1] !== 640)
    fail(`the onboarding window is ${small.size.join('x')}, not 560x640`);
  if (small.resizable || small.fullScreenable) fail('the onboarding window can be resized');

  // Welcome, Get ready, Connect, then "Start without a folder" finishes: the window closes and the main one opens.
  await onboarding.getByRole('button', { name: 'Get started' }).click();
  const toConnect = onboarding.getByRole('button', { name: 'Continue' });
  await toConnect
    .waitFor({ timeout: 20_000 })
    .catch(() => fail('onboarding has no Continue on Get ready'));
  for (let i = 0; i < 60 && !(await toConnect.isEnabled().catch(() => false)); i++)
    await sleep(500);
  if (!(await toConnect.isEnabled().catch(() => false)))
    fail('Continue stayed off on Get ready (Claude Code and git should both be ok)');
  await toConnect.click();
  await onboarding.getByRole('button', { name: 'Skip', exact: true }).click();
  const mainOpened = app.waitForEvent('window', { timeout: 30_000 });
  // macOS gives full-screen only to the app in front. A user finishing the setup is in it; here, another app may be.
  await app.evaluate(({ app: a }) => a.focus({ steal: true }));
  await onboarding.getByRole('button', { name: /Start without a folder/ }).click();
  const page = await mainOpened;
  await page.waitForLoadState('domcontentloaded');

  // The main window is full-screen, and the onboarding window is gone.
  let full = false;
  for (let i = 0; i < 30 && !full; i++) {
    full = await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().some((w) => w.isFullScreen()),
    );
    if (!full) await sleep(500);
  }
  if (!full) fail('the main window did not open full-screen after onboarding');
  const windows = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length);
  if (windows !== 1) fail(`${windows} windows are open after onboarding, expected 1`);

  // It lands on the new-chat screen with No folder in the chip.
  await page
    .getByRole('button', { name: 'Folder: No folder' })
    .waitFor({ timeout: 20_000 })
    .catch(() => fail('the new-chat screen has no "No folder" chip after onboarding'));

  // The sidebar's theme toggle flips light and dark in one click.
  {
    const isDark = () => page.evaluate(() => document.documentElement.classList.contains('dark'));
    const before = await isDark();
    await page
      .getByRole('button', { name: before ? 'Light mode' : 'Dark mode' })
      .click({ timeout: 10_000 })
      .catch(() => fail('the sidebar has no theme toggle'));
    let after = before;
    for (let i = 0; i < 20 && after === before; i++) {
      await sleep(250);
      after = await isDark();
    }
    if (after === before) fail('the theme toggle did not flip the dark class');
  }

  // Send from there: a chat without a folder starts (nothing posts to a project).
  writeFileSync(scriptFile, 'normal-turn\n');
  {
    const box = page.getByRole('textbox').first();
    await box.fill('smoke: hello without a folder');
    await box.press('Enter');
    await page
      .waitForFunction(() => window.location.hash.startsWith('#/chat/'), null, { timeout: 30_000 })
      .catch(() => fail('sending from "No folder" did not open a chat'));
    const chatId = await page.evaluate(
      () => /^#\/chat\/([^/?]+)/.exec(window.location.hash)?.[1] ?? null,
    );
    const list = await page.evaluate(async () =>
      (await fetch('/api/chats-folderless', { credentials: 'same-origin' })).json(),
    );
    if (!chatId || !list.chats.some((c) => c.id === chatId))
      fail(`the chat from "No folder" is not a chat without a folder (${chatId})`);
    // The sidebar lists it in the "No folder" group, and the search (in the title strip) filters the groups.
    const group = page.getByRole('button', { name: /^No folder\s*\d+$/ });
    await group
      .waitFor({ timeout: 20_000 })
      .catch(() => fail('the sidebar has no "No folder" group for the chat without a folder'));
    const search = page.getByRole('searchbox', { name: 'Search chats' });
    await search.fill('zz-no-such-chat').catch(() => fail('the sidebar has no search'));
    await page
      .getByText('No chats match')
      .waitFor({ timeout: 5_000 })
      .catch(() => fail('the sidebar search did not say "No chats match"'));
    await search.fill('');
    await group
      .waitFor({ timeout: 5_000 })
      .catch(() => fail('clearing the sidebar search did not bring the groups back'));
  }
  // The next chats start from the default script again.
  unlinkSync(scriptFile);
  const opened = await page.evaluate(async (dir) => {
    const r = await fetch('/api/projects/open', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ dir, mode: 'machine' }),
    });
    return { status: r.status, body: await r.json() };
  }, repo);
  if (opened.status !== 200)
    throw new Error(`open answered ${opened.status}: ${JSON.stringify(opened.body)}`);
  const repoId = opened.body.repoId;

  // A repo with Shipline committed opens as an app repo (machine setup), with no "Managed" note and no CLI text.
  const openedCommitted = await page.evaluate(async (dir) => {
    const r = await fetch('/api/projects/open', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ dir }),
    });
    return { status: r.status, body: await r.json() };
  }, committed);
  if (openedCommitted.status !== 200 || openedCommitted.body.mode !== 'machine')
    fail(`a committed repo did not open as an app repo: ${JSON.stringify(openedCommitted.body)}`);
  else {
    await page.evaluate((id) => {
      window.location.hash = `#/setup/${id}`;
    }, openedCommitted.body.repoId);
    await page.waitForLoadState('domcontentloaded');
    await sleep(2_000);
    // The app has one Settings: an old Setup address lands on the project's Commands there.
    const landed = await page.evaluate(() => window.location.hash);
    if (!landed.startsWith(`#/settings/project/${openedCommitted.body.repoId}/commands`))
      fail(`#/setup/<id> did not land on Settings > Project > Commands (got ${landed})`);
    const text = await page.evaluate(() => document.body.innerText);
    if (!/Settings/.test(text) || !/Commands/.test(text))
      fail('the Settings page of a committed repo did not render its Commands');
    if (/Managed by|npx |shipline (ui|init|upgrade|uninstall)|Shipline CLI/i.test(text))
      fail('a committed repo shows CLI text in the app');
  }
  await page.evaluate((id) => {
    window.location.hash = `#/new/${id}`;
  }, repoId);
  await page.getByRole('textbox').first().waitFor({ timeout: 20_000 });

  // A chat whose fake claude asks the permission tool: the approval card shows only if the app's approval relay
  // (an MCP server the app starts with its own binary) really runs.
  const box = page.getByRole('textbox').first();
  await box.fill('smoke: run the tests');
  await box.press('Enter');
  await page
    .getByText('Allow once')
    .first()
    .waitFor({ timeout: 30_000 })
    .catch(() =>
      fail('the chat never showed the approval card (the approval relay did not start)'),
    );

  // Live review of that chat must find it: a project opened in the app is a machine repo, not in the registry.
  const chatId = await page.evaluate(
    () => /^#\/chat\/([^/?]+)/.exec(window.location.hash)?.[1] ?? null,
  );
  if (!chatId) fail(`the chat's address has no chat id (hash ${page.url()})`);
  else {
    const review = await page.evaluate(
      async ({ repoId, chatId }) => {
        const r = await fetch(
          `/api/live-review?repoId=${encodeURIComponent(repoId)}&chatId=${encodeURIComponent(chatId)}`,
          { credentials: 'same-origin' },
        );
        return r.status;
      },
      { repoId, chatId },
    );
    if (review !== 200) fail(`GET /api/live-review for the chat answered ${review}, not 200`);
  }

  // A second chat while the first is still running goes to a worktree of its own: the app's setup reaches it through
  // --settings, so nothing needs to be committed in the repo (no chat-active refusal, no "Commit Shipline" error).
  if (chatId) {
    const second = await page.evaluate(async (id) => {
      const r = await fetch(`/api/repos/${encodeURIComponent(id)}/chats`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ message: 'smoke: second chat' }),
      });
      return { status: r.status, body: await r.json().catch(() => ({})) };
    }, repoId);
    if (second.status !== 200)
      fail(
        `a second chat while one runs answered ${second.status}: ${JSON.stringify(second.body)}`,
      );
    else if (!second.body.repoId || second.body.repoId === repoId)
      fail('the second chat did not start in a worktree of its own');
    else {
      await page.evaluate(
        ({ id, chat }) =>
          fetch(`/api/repos/${encodeURIComponent(id)}/chats/${encodeURIComponent(chat)}/stop`, {
            method: 'POST',
            credentials: 'same-origin',
          }).then((r) => r.status),
        { id: second.body.repoId, chat: second.body.id },
      );
    }
  }

  // Claude trying to start the dev server (`npm run dev`) starts Preview, which opens with the server's URL.
  if (chatId) {
    await page.evaluate(
      ({ repoId, chatId }) =>
        fetch(`/api/repos/${encodeURIComponent(repoId)}/chats/${encodeURIComponent(chatId)}/stop`, {
          method: 'POST',
          credentials: 'same-origin',
        }).then((r) => r.status),
      { repoId, chatId },
    );
    writeFileSync(scriptFile, 'dev-auto\n');
    await page.evaluate((id) => {
      window.location.hash = `#/new/${id}`;
    }, repoId);
    const devBox = page.getByRole('textbox').first();
    await devBox.waitFor({ timeout: 20_000 });
    await devBox.fill('smoke: start the app');
    await devBox.press('Enter');
    const urlText = page.getByText(/http:\/\/localhost:\d+/).first();
    await urlText
      .waitFor({ timeout: 30_000 })
      .catch(() => fail("Preview did not open with the dev server's URL"));
    devUrl =
      /http:\/\/localhost:\d+/.exec((await urlText.textContent().catch(() => '')) || '')?.[0] ??
      null;
  }

  // The side panel: a chat whose fake claude starts a background command shows it in the Overview, opens it as a tab with
  // its output, opens Files and a file as tabs, and finds its tabs again after leaving the chat and coming back.
  {
    const devChat = await page.evaluate(
      () => /^#\/chat\/([^/?]+)/.exec(window.location.hash)?.[1] ?? null,
    );
    if (devChat)
      await page.evaluate(
        ({ repoId, chatId }) =>
          fetch(
            `/api/repos/${encodeURIComponent(repoId)}/chats/${encodeURIComponent(chatId)}/stop`,
            { method: 'POST', credentials: 'same-origin' },
          ).then((r) => r.status),
        { repoId, chatId: devChat },
      );
    writeFileSync(scriptFile, 'background-task\n');
    await page.evaluate((id) => {
      window.location.hash = `#/new/${id}`;
    }, repoId);
    const bgBox = page.getByRole('textbox').first();
    await bgBox.waitFor({ timeout: 20_000 });
    await bgBox.fill('smoke: run in the background');
    await bgBox.press('Enter');
    const show = page.getByRole('button', { name: 'Show panel' });
    if (await show.isVisible({ timeout: 10_000 }).catch(() => false)) await show.click();
    const bgRow = page.getByRole('button', { name: /Wait and print done/ }).first();
    await bgRow
      .waitFor({ timeout: 30_000 })
      .catch(() => fail('the Overview did not list the background task'));
    await bgRow.click();
    await page
      .getByRole('tab', { name: /Wait and print done/ })
      .waitFor({ timeout: 10_000 })
      .catch(() => fail('the background task did not open as a tab'));
    await page
      .getByText('[exited with code 0]')
      .first()
      .waitFor({ timeout: 30_000 })
      .catch(() => fail("the background task's tab did not show its output"));

    await page.getByRole('tab', { name: 'Overview' }).click();
    await page
      .getByRole('button', { name: /^Files/ })
      .first()
      .click();
    await page
      .getByRole('tab', { name: 'Files' })
      .waitFor({ timeout: 10_000 })
      .catch(() => fail('Files did not open as a tab'));
    const fileRow = page.getByRole('treeitem').getByRole('button', { name: /package\.json/ });
    await fileRow
      .first()
      .waitFor({ timeout: 20_000 })
      .catch(() => fail('the Files tree did not list package.json'));
    await fileRow.first().click();
    await page
      .getByRole('tab', { name: /package\.json/ })
      .waitFor({ timeout: 10_000 })
      .catch(() => fail('a file did not open as a tab'));
    await page
      .getByText('"name": "fixture"')
      .first()
      .waitFor({ timeout: 20_000 })
      .catch(() => fail("the file's tab did not show its content"));

    // Leave the chat and come back: the tabs are restored.
    const chatHash = await page.evaluate(() => window.location.hash);
    await page.evaluate((id) => {
      window.location.hash = `#/new/${id}`;
    }, repoId);
    await page.getByRole('textbox').first().waitFor({ timeout: 20_000 });
    await page.evaluate((h) => {
      window.location.hash = h;
    }, chatHash);
    for (const name of [/Wait and print done/, /package\.json/, /^Files$/])
      await page
        .getByRole('tab', { name })
        .first()
        .waitFor({ timeout: 20_000 })
        .catch(() => fail(`the panel did not restore its ${name} tab after coming back`));
  }

  // Watching QA (4.2.0 plan 7): the app's own QA runner opens the project's QA copy in its hidden browser. Once alone, then with a
  // viewer on the live routes: the pictures must arrive and change, and the copy and the live folder must be gone afterwards.
  {
    const chatId = await page.evaluate(
      () => /^#\/chat\/([^/?]+)/.exec(window.location.hash)?.[1] ?? null,
    );
    const pidFile = path.join(tmp, 'qa-copy.pid');
    const server = path.join(tmp, 'qa-app.mjs');
    writeFileSync(
      server,
      `import http from 'node:http';
import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
http.createServer((q, r) => { r.setHeader('content-type', 'text/html'); r.end('<h1 id=t>0</h1><button onclick="t.textContent=+t.textContent+1;document.body.style.background=\\'hsl(\\'+t.textContent*30+\\' 80% 80%)\\'">Add</button>'); }).listen(Number(process.env.PORT));
`,
    );
    const saved = await page.evaluate(
      ({ repoId, qa }) =>
        fetch(`/api/projects/${encodeURIComponent(repoId)}/machine/commands`, {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ commands: { qa } }),
        }).then(async (r) => ({ status: r.status, body: await r.text() })),
      { repoId, qa: `node "${server}"` },
    );
    if (saved.status !== 200) fail(`the QA command was not saved: ${saved.body}`);
    const env = {
      ...process.env,
      SHIPLINE_HOME: home,
      CLAUDE_CONFIG_DIR: path.join(tmp, 'claude'),
      ...(await app.evaluate(() => ({
        SHIPLINE_DESKTOP_RUNTIME: process.env.SHIPLINE_DESKTOP_RUNTIME,
        SHIPLINE_QA_PLAYWRIGHT: process.env.SHIPLINE_QA_PLAYWRIGHT,
      }))),
    };
    const tool = (name) => path.join(home, 'machine', 'bin', name);
    execFileSync(tool('stage'), ['start', '--title', 'smoke qa', '--session', 'smoke-qa'], {
      cwd: repo,
      env,
    });
    const projects = path.join(home, 'projects');
    const taskDir = readdirSync(projects)
      .map((d) => path.join(projects, d, 'tasks'))
      .filter((d) => existsSync(d))
      .flatMap((d) => readdirSync(d).map((t) => path.join(d, t)))
      .find((d) => path.basename(d).includes('smoke-qa'));
    if (!taskDir) throw new Error('no task folder for the QA run');
    const add = { step: 'click', target: { role: 'button', name: 'Add' } };
    const casesFile = path.join(taskDir, 'test-cases.json');
    const run = async (watch) => {
      const cases = Array.from({ length: 6 }, (_, i) => ({
        id: `TC-${i + 1}`,
        title: `Count to 12 (${i + 1})`,
        criterion: 'Add counts',
        type: 'ui',
        expected: '12',
        run: [
          { step: 'goto', path: '/' },
          ...Array(12).fill(add),
          { step: 'expectText', text: '12' },
        ],
      }));
      writeFileSync(casesFile, JSON.stringify({ version: 1, rounds: 0, cases }));
      const started = Date.now();
      let out = '';
      const child = spawn(tool('qa-run'), ['--all', '--session', 'smoke-qa'], { cwd: repo, env });
      child.stdout.on('data', (d) => (out += d));
      child.stderr.on('data', (d) => (out += d));
      let ended = false;
      const done = new Promise((resolve) =>
        child.on('close', (code) => {
          ended = true;
          resolve(code);
        }),
      );
      const frames = new Set();
      let picture = null;
      while (watch && !ended) {
        const seen = await page.evaluate(
          async ({ repoId, chatId, task }) => {
            const base = `/api/repos/${encodeURIComponent(repoId)}/chats/${encodeURIComponent(chatId)}/qa-live/${encodeURIComponent(task)}`;
            const r = await fetch(base, { credentials: 'same-origin' });
            const j = await r.json();
            if (!j.live || !j.live.frame) return { status: r.status, frame: 0 };
            const f = await fetch(`${base}/frame?n=${j.live.frame}`, {
              credentials: 'same-origin',
            });
            return {
              status: r.status,
              frame: j.live.frame,
              type: f.headers.get('content-type'),
              size: (await f.arrayBuffer()).byteLength,
            };
          },
          { repoId, chatId, task: path.basename(taskDir) },
        );
        if (seen.status !== 200) throw new Error(`the live route answered ${seen.status}`);
        if (seen.frame && seen.type === 'image/jpeg') {
          frames.add(seen.frame);
          picture = seen;
        }
        await sleep(100);
      }
      const code = await done;
      const result = JSON.parse(readFileSync(casesFile, 'utf8'));
      const bad = result.cases.filter((c) => c.status !== 'passed');
      if (code !== 0 || bad.length)
        fail(
          `the QA run (${watch ? 'watched' : 'alone'}) ended with ${code}: ${bad[0]?.reason}\n${out}`,
        );
      if (result.lastRun?.ended !== 'finished' || result.lastRun?.passed !== 6)
        fail(`the QA run's progress is wrong: ${JSON.stringify(result.lastRun)}`);
      if (
        existsSync(path.join(path.dirname(taskDir), '..', 'ui', 'qa-live', path.basename(taskDir)))
      )
        fail('the live folder is still there after the QA run');
      let up = true;
      try {
        process.kill(Number(readFileSync(pidFile, 'utf8')), 0);
      } catch {
        up = false;
      }
      if (up) fail('the QA copy of the app kept running after the QA run');
      return { ms: Date.now() - started, frames: frames.size, picture };
    };
    const alone = await run(false);
    const watched = await run(true);
    if (watched.frames < 3 || !(watched.picture?.size > 1000))
      fail(`watching QA showed too little: ${JSON.stringify(watched)}`);
    console.log(
      `desktop smoke: QA alone ${alone.ms} ms, watched ${watched.ms} ms with ${watched.frames} pictures seen`,
    );
  }

  // A chat without a folder: New chat, Claude asks for a project, Create in a temp location, and the same chat carries on in the
  // new folder (which has git, one empty commit and nothing else).
  await page.evaluate(
    (dir) =>
      fetch('/api/preferences', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ projectsLocation: dir }),
      }).then((r) => r.status),
    projectsDir,
  );
  writeFileSync(scriptFile, 'request-project\n');
  await page.evaluate(() => {
    window.location.hash = '#/all';
  });
  // New chat opens the last project's screen; the chip switches it to No folder.
  await page
    .getByRole('button', { name: 'New chat', exact: true })
    .first()
    .click({ timeout: 20_000 })
    .catch(() => fail('the sidebar has no New chat button'));
  await page
    .getByRole('button', { name: /^Folder: / })
    .click({ timeout: 20_000 })
    .catch(() => fail('the new-chat screen has no folder chip'));
  await page
    .getByRole('menuitem', { name: /No folder/ })
    .click({ timeout: 10_000 })
    .catch(() => fail('the folder chip has no "No folder" choice'));
  const folderlessBox = page.getByRole('textbox').first();
  await folderlessBox.waitFor({ timeout: 20_000 });
  await folderlessBox.fill('smoke: build a todo app');
  await folderlessBox.press('Enter');
  await page
    .locator('[data-project-card]')
    .waitFor({ timeout: 30_000 })
    .catch(() => fail('the chat without a folder never showed the "Create a project" card'));
  // The chat that carries on in the project runs a plain script.
  writeFileSync(scriptFile, 'normal-turn\n');
  await page.getByLabel('Project name').fill('smoke-todo');
  await page.getByRole('button', { name: 'Create', exact: true }).click();
  const projectDir = path.join(projectsDir, 'smoke-todo');
  for (let i = 0; i < 300 && !existsSync(path.join(projectDir, '.git')); i++) await sleep(100);
  if (!existsSync(path.join(projectDir, '.git')))
    fail('Create did not make the project folder with git');
  else {
    const real = realpathSync(projectDir);
    const moved = await page
      .waitForFunction(
        async (root) => {
          const projects = await (
            await fetch('/api/projects', { credentials: 'same-origin' })
          ).json();
          const p = projects.find((x) => x.root === root);
          if (!p) return false;
          const chats = await (await fetch('/api/chats', { credentials: 'same-origin' })).json();
          return chats.some((c) => c.repoId === p.id && c.title.startsWith('smoke: build'));
        },
        real,
        { timeout: 90_000 },
      )
      .then(() => true)
      .catch(() => false);
    if (!moved) fail('the chat did not move into the new project');
    await page
      .getByText(/The project folder is ready at/)
      .first()
      .waitFor({ timeout: 30_000 })
      .catch(() => fail('the chat in the new project did not get the "folder is ready" line'));
    const log = git(projectDir, 'log', '--format=%s').trim();
    if (log !== 'Initial commit')
      fail(`the new project's history is not one empty commit:\n${log}`);
    const fresh = git(projectDir, 'status', '--porcelain').trim();
    if (fresh) fail(`the new project is not clean:\n${fresh}`);
    // The server marks the folderless entry as moved once the resumed chat has started, which is when Create answers;
    // the "folder is ready" line can show a moment before that.
    let list = { chats: [] };
    for (let i = 0; i < 300; i++) {
      list = await page.evaluate(async () =>
        (await fetch('/api/chats-folderless', { credentials: 'same-origin' })).json(),
      );
      if (list.chats.some((c) => c.movedTo && c.movedTo.root === real)) break;
      await sleep(200);
    }
    if (!list.chats.some((c) => c.movedTo && c.movedTo.root === real))
      fail(
        `the chat without a folder was not marked as moved (expected ${real}):\n${JSON.stringify(list.chats, null, 2)}`,
      );
  }

  // Still full-screen here: the quit below runs from a full-screen window.
  const stillFull = await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().some((w) => w.isFullScreen()),
  );
  if (!stillFull) fail('the main window left full-screen on its own');

  const accounts = await page.evaluate(async () => {
    const r = await fetch('/api/accounts', { credentials: 'same-origin' });
    return { status: r.status, body: await r.json() };
  });
  if (accounts.status !== 200 || !accounts.body.claude || !accounts.body.git)
    fail(`GET /api/accounts answered ${accounts.status}: ${JSON.stringify(accounts.body)}`);

  const machine = path.join(home, 'machine');
  for (const f of ['settings.json', 'config.yml', 'system-prompt.md', 'repos.json']) {
    if (!existsSync(path.join(machine, f))) fail(`${f} was not written to ${machine}`);
  }
  if (existsSync(path.join(cliHome, 'machine')))
    fail('the app wrote into the CLI home (SHIPLINE_HOME)');
  if (!existsSync(cliRecord)) fail("the app removed the CLI's server record");
  const status = git(repo, 'status', '--porcelain').trim();
  if (status) fail(`the repo is not clean:\n${status}`);
} catch (e) {
  fail(e && e.stack ? e.stack : String(e));
} finally {
  // Quit the way Cmd+Q does. A chat may still be running, so the app asks "Quit Shipline anyway?": answer Quit (a native
  // dialog nobody can click here would hold the quit forever).
  await app
    .evaluate(({ dialog }) => {
      dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false });
    })
    .catch(() => {});
  const closed = await Promise.race([
    app.close().then(
      () => true,
      () => true,
    ),
    sleep(60_000).then(() => false),
  ]);
  if (!closed) fail('the app did not quit within 60 s');
  // Quitting stops the server, and with it every dev server Preview started.
  if (closed && devUrl) {
    let up = false;
    for (let i = 0; i < 20; i++) {
      up = await fetch(devUrl, { signal: AbortSignal.timeout(1000) }).then(
        () => true,
        () => false,
      );
      if (!up) break;
      await sleep(500);
    }
    if (up) fail(`the Preview dev server (${devUrl}) kept running after the app quit`);
  }
}
if (!process.exitCode) console.log('desktop smoke: ok');
process.exit(process.exitCode || 0);
