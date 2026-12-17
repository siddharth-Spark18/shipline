#!/usr/bin/env node
// `pnpm desktop:smoke`: starts the PACKAGED app (dist/mac*/Shipline.app) with Playwright, on a scratch SHIPLINE_HOME and the
// repo's fake `claude`, opens a fixture git repo in machine mode through the page (the same call the Open Folder flow makes),
// and checks that the chat page renders, that the machine setup was written, and that the repo's `git status` stays empty.
// It also starts a chat without a folder, lets the fake claude ask for a project (request_project), presses Create in a temp
// location and checks that the new folder has git (one empty commit, nothing else) and that the same chat opens in it.
// The app keeps its data in SHIPLINE_DESKTOP_HOME (scratch here), never in ~/.shipline, answers GET /api/accounts, and ignores
// the server record of a `shipline ui` from the npm CLI (one is planted in a second scratch SHIPLINE_HOME).
// Run `pnpm desktop:dist` first. macOS only. Node 22+.
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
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
  const page = await app.firstWindow();
  await page.waitForLoadState('domcontentloaded');
  // A fresh home: the first-run setup comes first. Check it does, then mark it done so the rest can use the app.
  await page
    .waitForFunction(() => window.location.hash.startsWith('#/onboarding'), null, {
      timeout: 20_000,
    })
    .catch(() => fail(`first launch did not show onboarding (hash ${page.url()})`));
  const onboarded = await page.evaluate(async () => {
    const r = await fetch('/api/preferences', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ onboardingCompleted: true }),
    });
    return r.status;
  });
  if (onboarded !== 200) fail(`POST /api/preferences answered ${onboarded}`);
  await page.reload();
  await page.waitForLoadState('domcontentloaded');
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
      fail(`a second chat while one runs answered ${second.status}: ${JSON.stringify(second.body)}`);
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
    devUrl = /http:\/\/localhost:\d+/.exec((await urlText.textContent().catch(() => '')) || '')?.[0] ?? null;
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
  await page
    .getByRole('button', { name: 'New chat without a folder' })
    .click({ timeout: 20_000 })
    .catch(() => fail('the sidebar has no "New chat without a folder" button'));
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
  if (!existsSync(path.join(projectDir, '.git'))) fail('Create did not make the project folder with git');
  else {
    const real = realpathSync(projectDir);
    const moved = await page
      .waitForFunction(
        async (root) => {
          const projects = await (await fetch('/api/projects', { credentials: 'same-origin' })).json();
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
    if (log !== 'Initial commit') fail(`the new project's history is not one empty commit:\n${log}`);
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
