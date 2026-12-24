#!/usr/bin/env node
// `pnpm desktop:screens`: captures every screen and meaningful state of the PACKAGED desktop app (dist/mac*/Shipline.app) as PNGs,
// in light and dark, so a design reviewer never has to run the app by hand. It is modelled on smoke.mjs: Playwright `_electron`,
// a scratch SHIPLINE_DESKTOP_HOME and CLAUDE_CONFIG_DIR, the repo's fake `claude` (a stream script per chat, named through
// FAKE_CLAUDE_SCRIPT_FILE), a scratch GIT_CONFIG_GLOBAL, fixture repos in a temp dir and a stub for the quit dialog. It never
// touches ~/Library/Application Support/Shipline or ~/.claude.
//
//   node scripts/screens.mjs [--out <dir>]      (default: <repo>/.claude/design-reviews/<YYYY-MM-DD>/screens)
//
// Output: NN-area-state-theme.png (light and dark of one state share NN) and index.md (one line per file, and the skipped states
// with the reason). A state that cannot be reached is skipped and listed; the run goes on. Run `pnpm desktop:dist` first.
// macOS only. Node 22+.
import { execFileSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const pkg = path.resolve(here, '..');
const root = path.resolve(pkg, '..', '..');
const FAKE_CLAUDE = path.resolve(pkg, '..', 'cli', 'test', 'fixtures', 'fake-claude.mjs');
const AGENTS_FIXTURES = path.resolve(pkg, '..', 'cli', 'test', 'fixtures', 'agents');
const STAGE_BIN = path.resolve(pkg, '..', 'cli', 'templates', 'shipline', 'bin');
const { _electron: electron } = createRequire(path.join(root, 'package.json'))('playwright-core');

// ---- arguments ----------------------------------------------------------------------------------------------------------------
const today = new Date().toISOString().slice(0, 10);
let outDir = path.join(root, '.claude', 'design-reviews', today, 'screens');
{
  const a = process.argv.slice(2);
  const i = a.indexOf('--out');
  if (i >= 0) {
    if (!a[i + 1]) {
      console.error('desktop screens: --out needs a folder');
      process.exit(2);
    }
    outDir = path.resolve(a[i + 1]);
  }
}

function findApp() {
  const dist = path.join(pkg, 'dist');
  const roots = [dist, path.join(root, 'dist')];
  for (const d0 of roots) {
    if (!existsSync(d0)) continue;
    for (const d of readdirSync(d0)) {
      const bin = path.join(d0, d, 'Shipline.app', 'Contents', 'MacOS', 'Shipline');
      if (existsSync(bin)) return bin;
    }
  }
  return null;
}
const bin = process.env.SHIPLINE_DESKTOP_BIN || findApp();
if (!bin) {
  console.error(
    'desktop screens: no packaged app in packages/desktop/dist. Run `pnpm desktop:dist` first.',
  );
  process.exit(2);
}

// ---- scratch world ------------------------------------------------------------------------------------------------------------
const git = (cwd, ...args) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
    cwd,
    encoding: 'utf8',
  });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'shipline-desktop-screens-')));
const gitConfig = path.join(tmp, 'gitconfig');
const scriptFile = path.join(tmp, 'fake-claude-script');
const releaseFile = path.join(tmp, 'fake-claude-release');
const pickFile = path.join(tmp, 'pick-folder');
// `gh` reads its own config (a signed-in account would leak into the captures, and the app's PR calls would reach GitHub):
// it gets an empty scratch folder (review finding B9).
const ghConfig = path.join(tmp, 'gh-config');
mkdirSync(ghConfig, { recursive: true });
writeFileSync(gitConfig, '[user]\n\tname = t\n\temail = t@example.com\n');
mkdirSync(outDir, { recursive: true });
for (const f of readdirSync(outDir))
  if (/\.png$|^index\.md$/.test(f)) unlinkSync(path.join(outDir, f));

function makeRepo(name, files = {}, { remote = false } = {}) {
  const dir = path.join(tmp, name);
  mkdirSync(dir, { recursive: true });
  for (const [f, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    writeFileSync(path.join(dir, f), content);
  }
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'init');
  if (remote) {
    const bare = path.join(tmp, `${name}-remote.git`);
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
    git(dir, 'remote', 'add', 'origin', bare);
    git(dir, 'push', '-q', 'origin', 'main');
  }
  return dir;
}

const devScript = `node -e "const s=require('http').createServer((q,r)=>r.end('<h1>Fixture app</h1>')).listen(0,()=>console.log('Local: http://localhost:'+s.address().port+'/'))"`;
const readme = '# Fixture\n\nA small project for the design review.\n\n- one\n- two\n';
// The main project: a few files for the Files tree and a diff, and a dev script for Preview.
const repo = makeRepo('acme-shop', {
  'package.json':
    JSON.stringify({ name: 'fixture', scripts: { test: 'node -e 0', dev: devScript } }, null, 2) +
    '\n',
  'README.md': readme,
  'src/index.js': 'export const total = (items) => items.reduce((n, i) => n + i.price, 0);\n',
  'src/cart.js': 'export function add(cart, item) {\n  return [...cart, item];\n}\n',
});
// A repo with Shipline installed by the CLI (committed): the 4.1.0 app opens it as an app repo, with the committed-older notice.
const oldRepo = makeRepo('legacy-api', {
  '.shipline/config.yml': 'version: 1\ncommands:\n  test: ""\n  lint: ""\n  build: ""\n  dev: ""\n',
  '.shipline/bin/VERSION': JSON.stringify({ package: '3.0.0', interface: 1 }) + '\n',
  'index.js': 'console.log("legacy");\n',
});
// A repo set up with a Shipline before 1.0 (a config.yml and no VERSION): "Update it" updates it by path.
const preOneRepo = makeRepo('ancient-app', {
  '.shipline/config.yml': 'version: 1\ncommands:\n  test: ""\n  lint: ""\n  build: ""\n  dev: ""\n',
  '.shipline/bin/guard.mjs': '// an old guard\n',
  'index.js': 'console.log("ancient");\n',
});
// A repo with a remote and Shipline's task scripts committed: task chats (stage-start) and the workflow export dialog.
const taskRepo = makeRepo(
  'tasks-app',
  { 'package.json': '{"name":"tasks-app"}\n', 'app.js': 'console.log("tasks");\n' },
  { remote: true },
);
// A folder that is not a git repo (the git-init dialog).
const plainDir = path.join(tmp, 'notes-folder');
mkdirSync(plainDir);
writeFileSync(path.join(plainDir, 'ideas.txt'), 'ideas\n');
const projectsDir = path.join(tmp, 'projects');
mkdirSync(projectsDir);

// ---- recording ----------------------------------------------------------------------------------------------------------------
const shots = []; // { file, area, state, desc, size, theme, hash }
const skipped = []; // { what, reason }
let counter = 0;
let currentPage = null;
let currentApp = null;
const skip = (what, reason) => {
  skipped.push({ what, reason: String(reason).split('\n')[0].slice(0, 300) });
  console.log(`  skipped: ${what} (${String(reason).split('\n')[0].slice(0, 160)})`);
};

/** Runs one named capture group; a failure skips it (and is listed) instead of ending the run. */
async function step(what, fn) {
  console.log(`- ${what}`);
  try {
    await fn();
  } catch (e) {
    skip(what, e && e.message ? e.message : e);
  }
}

async function setTheme(page, theme) {
  const dark = () => page.evaluate(() => document.documentElement.classList.contains('dark'));
  if ((await dark()) === (theme === 'dark')) return;
  // next-themes follows a `storage` event for its key, the same path another window's change takes.
  await page.evaluate((t) => {
    localStorage.setItem('theme', t);
    window.dispatchEvent(new StorageEvent('storage', { key: 'theme', newValue: t }));
  }, theme);
  for (let i = 0; i < 12 && (await dark()) !== (theme === 'dark'); i++) await sleep(150);
  if ((await dark()) !== (theme === 'dark'))
    await page
      .getByRole('button', { name: theme === 'dark' ? 'Dark mode' : 'Light mode' })
      .click({ timeout: 3000 })
      .catch(() => {});
  if ((await dark()) !== (theme === 'dark')) throw new Error(`could not switch to ${theme}`);
  await sleep(250);
}

/**
 * Captures the page as it is now, in light and then dark (`themes` narrows it). `n` keeps one NN for the whole group of states
 * given the same `index` call; a new call to `next()` moves it on.
 */
const next = () => ++counter;
async function shoot(
  area,
  state,
  desc,
  { page = currentPage, themes = ['light', 'dark'], settle = 700 } = {},
) {
  const nn = String(counter).padStart(2, '0');
  for (const theme of themes) {
    await setTheme(page, theme);
    await sleep(settle);
    await page.evaluate(() => document.fonts && document.fonts.ready);
    const file = `${nn}-${area}-${state}-${theme}.png`;
    await page.screenshot({ path: path.join(outDir, file), animations: 'disabled' });
    const meta = await page.evaluate(() => ({
      size: [window.innerWidth, window.innerHeight],
      hash: window.location.hash || '(none)',
    }));
    shots.push({ file, area, state, desc, size: meta.size.join('x'), theme, hash: meta.hash });
  }
}
/** `next()` then `shoot()`. */
const snap = (area, state, desc, opts) => {
  next();
  return shoot(area, state, desc, opts);
};

// ---- page helpers -------------------------------------------------------------------------------------------------------------
const apiCall = (page, method, url, body) =>
  page.evaluate(
    async ({ method, url, body }) => {
      const r = await fetch(url, {
        method,
        headers: body === undefined ? {} : { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      let data = null;
      try {
        data = await r.json();
      } catch {}
      return { status: r.status, body: data };
    },
    { method, url, body },
  );

async function go(page, hash) {
  await page.evaluate((h) => {
    window.location.hash = h;
  }, hash);
  await sleep(500);
}
const currentChatId = (page) =>
  page.evaluate(() => /^#\/chat\/([^/?]+)/.exec(window.location.hash)?.[1] ?? null);

async function openProject(page, dir, mode = 'machine') {
  const r = await apiCall(page, 'POST', '/api/projects/open', { dir, mode });
  if (r.status !== 200)
    throw new Error(`open ${dir} answered ${r.status}: ${JSON.stringify(r.body)}`);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  return r.body.repoId;
}

/** Starts a chat in a project with the named fake-claude script; returns its id once the chat page is up. */
async function startChat(page, repoId, script, message) {
  if (script) writeFileSync(scriptFile, `${script}\n`);
  await go(page, `#/new/${repoId}`);
  const box = page.getByRole('textbox').first();
  await box.waitFor({ timeout: 20_000 });
  await box.fill(message);
  await box.press('Enter');
  await page.waitForFunction(() => window.location.hash.startsWith('#/chat/'), null, {
    timeout: 30_000,
  });
  return currentChatId(page);
}

async function stopAll(page) {
  writeFileSync(releaseFile, '1');
  const list = await apiCall(page, 'GET', '/api/chats');
  for (const c of Array.isArray(list.body) ? list.body : [])
    await apiCall(
      page,
      'POST',
      `/api/repos/${encodeURIComponent(c.repoId)}/chats/${encodeURIComponent(c.id)}/stop`,
    );
  await sleep(600);
  if (existsSync(releaseFile)) unlinkSync(releaseFile);
}

const waitText = (page, text, timeout = 30_000) =>
  page.getByText(text).first().waitFor({ timeout });

async function resizeMain(app, w, h) {
  await app.evaluate(
    ({ BrowserWindow }, [w, h]) => {
      const win = BrowserWindow.getAllWindows()[0];
      win.setFullScreen(false);
      win.setMinimumSize(300, 400);
      win.setContentSize(w, h);
    },
    [w, h],
  );
  // Leaving full-screen is animated.
  for (let i = 0; i < 40; i++) {
    const s = await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0];
      return { full: win.isFullScreen(), size: win.getContentSize() };
    });
    if (!s.full && s.size[0] === w && s.size[1] === h) break;
    if (!s.full)
      await app.evaluate(
        ({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h),
        [w, h],
      );
    await sleep(250);
  }
  await sleep(600);
}

const stubQuit = (app) =>
  app
    .evaluate(({ dialog }) => {
      dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false });
    })
    .catch(() => {});

async function closeApp(app) {
  await stubQuit(app);
  await Promise.race([
    app.close().then(
      () => true,
      () => true,
    ),
    sleep(60_000),
  ]);
}

function launch(home, extraEnv = {}) {
  mkdirSync(home, { recursive: true });
  return electron.launch({
    executablePath: bin,
    env: {
      ...process.env,
      SHIPLINE_HOME: path.join(tmp, 'cli-home'), // what a CLI would use: the app ignores it
      SHIPLINE_DESKTOP_HOME: home,
      CLAUDE_CONFIG_DIR: path.join(tmp, `claude-${path.basename(home)}`),
      SHIPLINE_CLAUDE_BIN: FAKE_CLAUDE,
      FAKE_CLAUDE_SCRIPT: 'normal-turn',
      FAKE_CLAUDE_SCRIPT_FILE: scriptFile,
      FAKE_CLAUDE_RELEASE: releaseFile,
      FAKE_CLAUDE_WRITE_SESSION: '1',
      FAKE_CLAUDE_ACCOUNT: 'dev@example.com',
      GIT_CONFIG_GLOBAL: gitConfig,
      GH_CONFIG_DIR: ghConfig,
      ...extraEnv,
    },
  });
}

// Nothing here may hang: the whole run is capped.
const overall = setTimeout(() => {
  console.error('desktop screens: timed out after 25 minutes');
  writeIndex();
  process.exit(1);
}, 25 * 60_000);
overall.unref();

function writeIndex() {
  const lines = [
    '# Desktop screens',
    '',
    `Captured ${today} from the packaged app (\`${path.relative(root, bin)}\`), fixtures in a scratch folder, the fake claude.`,
    `Regenerate: \`pnpm desktop:screens\` (\`--out <dir>\`). ${shots.length} files.`,
    '',
    'Format: file: screen and state; window (viewport, CSS px); theme; address (hash).',
    '',
    '## Captures',
    '',
  ];
  for (const s of shots)
    lines.push(`- \`${s.file}\`: ${s.desc}; ${s.size}; ${s.theme}; \`${s.hash}\``);
  lines.push('', '## Skipped', '');
  if (!skipped.length) lines.push('Nothing skipped.');
  for (const s of skipped) lines.push(`- ${s.what}: ${s.reason}`);
  lines.push('');
  writeFileSync(path.join(outDir, 'index.md'), lines.join('\n'));
}

// ===============================================================================================================================
// Launch 1: the first-run flow of a machine where Claude Code is missing (the blocked "Get ready" state).
// ===============================================================================================================================
await step('onboarding: blocked Get ready (no claude)', async () => {
  const app = await launch(path.join(tmp, 'home-blocked'), {
    SHIPLINE_CLAUDE_BIN: path.join(tmp, 'no-such-claude'),
  });
  try {
    const page = await app.firstWindow();
    currentPage = page;
    await page.waitForFunction(() => window.location.hash === '#/onboarding', null, {
      timeout: 20_000,
    });
    await page.getByRole('button', { name: 'Get started' }).click();
    await page
      .getByRole('heading', { name: /Shipline needs|Get ready/ })
      .first()
      .waitFor({ timeout: 20_000 });
    await sleep(2500); // the probes
    await snap(
      'onboarding',
      'get-ready-blocked',
      'Onboarding, Get ready blocked (Claude Code missing)',
    );
  } finally {
    await closeApp(app);
  }
});

// ===============================================================================================================================
// Launch 2: everything else.
// ===============================================================================================================================
const home = path.join(tmp, 'home');
const app = await launch(home);
currentApp = app;
let page;
const ids = {};
try {
  // ---- Onboarding (560x640) ---------------------------------------------------------------------------------------------------
  const onboarding = await app.firstWindow();
  await onboarding.waitForLoadState('domcontentloaded');
  await onboarding.waitForFunction(() => window.location.hash === '#/onboarding', null, {
    timeout: 20_000,
  });
  currentPage = onboarding;
  await sleep(800);
  await step('onboarding: welcome', () =>
    snap('onboarding', 'welcome', 'Onboarding step 1 of 4: Welcome'),
  );
  await onboarding.getByRole('button', { name: 'Get started' }).click();
  const cont = onboarding.getByRole('button', { name: 'Continue' });
  await cont.waitFor({ timeout: 20_000 });
  for (let i = 0; i < 60 && !(await cont.isEnabled().catch(() => false)); i++) await sleep(500);
  await sleep(1000);
  await step('onboarding: get ready', () =>
    snap('onboarding', 'get-ready', 'Onboarding step 2 of 4: Get ready (Claude Code and git ok)'),
  );
  await cont.click();
  await onboarding.getByText('Connect your accounts').first().waitFor({ timeout: 10_000 });
  await sleep(1500);
  await step('onboarding: connect', () =>
    snap('onboarding', 'connect', 'Onboarding step 3 of 4: Connect your accounts'),
  );
  await onboarding.getByRole('button', { name: 'Skip', exact: true }).click();
  await onboarding.getByText('Where do you want to start?').waitFor({ timeout: 10_000 });
  await sleep(500);
  await step('onboarding: repo', () =>
    snap('onboarding', 'where-to-start', 'Onboarding step 4 of 4: Where do you want to start?'),
  );
  const mainOpened = app.waitForEvent('window', { timeout: 30_000 });
  await onboarding.getByRole('button', { name: /Start without a folder/ }).click();
  page = await mainOpened;
  currentPage = page;
  await page.waitForLoadState('domcontentloaded');
  await page.getByRole('button', { name: 'Folder: No folder' }).waitFor({ timeout: 30_000 });

  // The main window opens full-screen: leave it and size it.
  await resizeMain(app, 1440, 900);
  await stubQuit(app);

  // ---- Empty app: nothing opened yet ------------------------------------------------------------------------------------------
  await step('new chat: no folder', async () => {
    await go(page, '#/new');
    await page.getByRole('button', { name: 'Folder: No folder' }).waitFor({ timeout: 15_000 });
    await snap('new-chat', 'no-folder', 'New chat, No folder (empty app: no projects, no chats)');
  });
  await step('new chat: folder menu (no projects)', async () => {
    await page.getByRole('button', { name: /^Folder: / }).click();
    await page.getByRole('menuitem').first().waitFor({ timeout: 5000 });
    await snap(
      'new-chat',
      'folder-menu-empty',
      'New chat, folder chip menu open (no projects yet)',
    );
    await page.keyboard.press('Escape');
  });
  await step('all projects: empty', async () => {
    await go(page, '#/all');
    await sleep(800);
    await snap('all-projects', 'empty', 'All projects, empty (nothing opened)');
  });
  await step('usage: empty', async () => {
    await go(page, '#/usage');
    await sleep(1000);
    await snap('usage', 'empty', 'Usage, empty (no sessions)');
  });
  await step('live review list: empty', async () => {
    await go(page, '#/review');
    await sleep(1000);
    await snap('live-review', 'list-empty', 'Live review list, empty');
  });
  await step('settings: project group with no project', async () => {
    await go(page, '#/settings/project');
    await sleep(800);
    await snap('settings', 'project-none', 'Settings > Project with no project open');
  });
  await step('sidebar: collapsed and expanded', async () => {
    await go(page, '#/new');
    await page.getByRole('button', { name: 'Folder: No folder' }).waitFor({ timeout: 15_000 });
    await snap('sidebar', 'expanded-empty', 'Sidebar expanded, no chats (new chat screen)');
    const toggle = page.getByRole('button', { name: /Toggle (the )?sidebar/i }).first();
    await toggle.click();
    await sleep(600);
    await snap('sidebar', 'collapsed-icon', 'Sidebar collapsed to icons');
    await toggle.click();
    await sleep(600);
  });

  // ---- Projects --------------------------------------------------------------------------------------------------------------
  ids.repo = await openProject(page, repo);
  ids.old = await openProject(page, oldRepo);
  ids.preOne = await openProject(page, preOneRepo);
  ids.task = await openProject(page, taskRepo);
  // The task repo carries Shipline's scripts, so the fake claude's @stage-start can start a task in it.
  mkdirSync(path.join(taskRepo, '.shipline'), { recursive: true });
  cpSync(STAGE_BIN, path.join(taskRepo, '.shipline', 'bin'), { recursive: true });
  // The app's own wrapper runs stage.mjs in machine mode; the fake claude runs the repo's copy, so that copy switches it on
  // (without it the task lands in a store folder the app does not read).
  const stageFile = path.join(taskRepo, '.shipline', 'bin', 'stage.mjs');
  cpSync(stageFile, path.join(taskRepo, '.shipline', 'bin', 'stage-real.mjs'));
  writeFileSync(
    stageFile,
    "process.env.SHIPLINE_MACHINE = '1';\nawait import('./stage-real.mjs');\n",
  );
  writeFileSync(
    path.join(taskRepo, '.shipline', 'config.yml'),
    'version: 1\ncommands:\n  test: ""\n  lint: ""\n  build: ""\n  dev: ""\n',
  );
  // A proper (older) VERSION: the export dialog then shows an update, not a refusal for a "partial" install.
  writeFileSync(
    path.join(taskRepo, '.shipline', 'bin', 'VERSION'),
    JSON.stringify({ package: '4.0.0', interface: 3 }, null, 2) + '\n',
  );
  git(taskRepo, 'add', '-A');
  git(taskRepo, 'commit', '-q', '-m', 'shipline scripts');
  git(taskRepo, 'push', '-q', 'origin', 'main');
  await sleep(500);

  await step('all projects: with projects', async () => {
    await go(page, '#/all');
    await sleep(1500);
    await snap('all-projects', 'with-projects', 'All projects, the Board tab with no task yet');
    await page.getByRole('tab', { name: /^Projects/ }).click();
    await sleep(600);
    await snap('all-projects', 'projects-tab', 'All projects, the Projects tab with its cards');
    await page.getByRole('tab', { name: /^Needs you/ }).click();
    await sleep(600);
    await snap('all-projects', 'needs-you-empty', 'All projects, Needs you with nothing waiting');
  });

  await step('new chat: project selected', async () => {
    await go(page, `#/new/${ids.repo}`);
    await page.getByRole('textbox').first().waitFor({ timeout: 15_000 });
    await sleep(1200);
    await snap('new-chat', 'project', 'New chat with a project selected (acme-shop)');
  });
  await step('new chat: folder menu with projects', async () => {
    await page.getByRole('button', { name: /^Folder: / }).click();
    await page.getByRole('menuitem').first().waitFor({ timeout: 5000 });
    await snap(
      'new-chat',
      'folder-menu',
      'New chat, folder chip menu open (projects, Open folder, No folder)',
    );
    await page.keyboard.press('Escape');
  });
  await step('new chat: Jira chip + ticket popover', async () => {
    // The chip row under the composer: the folder chip, the changes chip when the project has changes, and the Jira chip.
    const pick = page.getByRole('button', { name: 'Pick a Jira ticket' });
    const connect = page
      .getByRole('link', { name: 'Connect Jira' })
      .or(page.getByRole('button', { name: 'Connect Jira' }));
    await snap(
      'new-chat',
      'chip-row',
      'New chat: the chip row under the composer (folder, changes, Jira)',
    );
    if (await pick.isVisible().catch(() => false)) {
      await pick.click();
      await page.getByRole('dialog', { name: 'Your Jira tickets' }).waitFor({ timeout: 5000 });
      await snap(
        'new-chat',
        'tickets',
        'New chat with the ticket picker popover above the composer',
      );
      await page.keyboard.press('Escape');
    } else if (
      await connect
        .first()
        .isVisible()
        .catch(() => false)
    ) {
      skipped.push({
        what: 'new chat: ticket popover',
        reason: 'Jira is not connected in the fixtures: the chip says Connect Jira',
      });
    } else throw new Error('the chip row has no Jira chip');
  });
  await step('new chat: slash menu', async () => {
    const box = page.getByRole('textbox').first();
    await box.fill('/');
    await page.getByRole('listbox').first().waitFor({ timeout: 5000 });
    await snap('new-chat', 'slash-menu', 'New chat composer with the slash menu open');
    await box.fill('');
  });
  await step('committed-older notice', async () => {
    await go(page, `#/new/${ids.old}`);
    await page.getByRole('textbox').first().waitFor({ timeout: 15_000 });
    await sleep(1500);
    await snap(
      'new-chat',
      'committed-older',
      'New chat in a repo with an older Shipline committed (legacy-api): the notice',
    );
  });
  // "Update it" on an older install (3.x, interface 1) and on a pre-1.0 one: the dialog reaches a preview, not a refusal.
  for (const [key, label, id] of [
    ['update-it-3x', 'legacy-api (3.x)', () => ids.old],
    ['update-it-pre-1', 'ancient-app (pre-1.0)', () => ids.preOne],
  ]) {
    await step(`"Update it": ${label}`, async () => {
      await go(page, `#/new/${id()}`);
      await page.getByRole('button', { name: 'Update it' }).click({ timeout: 15_000 });
      await page.getByRole('dialog').waitFor({ timeout: 10_000 });
      await sleep(2500);
      await snap('dialog', key, `The workflow export dialog from "Update it" on ${label}`);
      await page.keyboard.press('Escape');
      await sleep(400);
    });
  }
  await step('sidebar: with projects', async () => {
    await go(page, `#/new/${ids.repo}`);
    await sleep(800);
  });

  // ---- Chats ------------------------------------------------------------------------------------------------------------------
  const ctx = { chats: {} };

  await step('chat: normal turn', async () => {
    ctx.chats.normal = await startChat(
      page,
      ids.repo,
      'normal-turn',
      'Show me what is in the repo',
    );
    await waitText(page, 'Two entries.');
    await sleep(800);
    await snap(
      'chat',
      'normal-turn',
      'A chat with content (normal-turn), panel closed or card by default',
    );
  });

  await step('chat: agents card + subagent tab', async () => {
    // Claude Code's own files for the chat's agents: next to the chat's session file.
    const sid = ctx.chats.normal;
    const projectsRoot = path.join(tmp, 'claude-home', 'projects');
    let transcript = null;
    for (const d of existsSync(projectsRoot) ? readdirSync(projectsRoot) : []) {
      const f = path.join(projectsRoot, d, `${sid}.jsonl`);
      if (existsSync(f)) transcript = f;
    }
    if (!transcript) throw new Error('the chat left no session file to hang agents on');
    cpSync(
      path.join(AGENTS_FIXTURES, 'subagents'),
      path.join(path.dirname(transcript), sid, 'subagents'),
      { recursive: true },
    );
    await go(page, '#/all');
    await go(page, `#/chat/${sid}`);
    await sleep(2500);
    await snap('chat', 'agents-card', 'Chat with agents: the agents card in the transcript');
  });

  await step('chat: busy turn', async () => {
    await stopAll(page);
    ctx.chats.busy = await startChat(page, ids.repo, 'busy-turn', 'Refactor the cart module');
    await waitText(page, 'Working on it.');
    await sleep(1500);
    await snap('chat', 'busy-turn', 'A running turn (busy-turn): working indicator, Stop');
  });

  await step('chat: permission card + toast', async () => {
    await stopAll(page);
    ctx.chats.perm = await startChat(page, ids.repo, 'relay-bash', 'Run the tests');
    await waitText(page, 'Allow once');
    await sleep(800);
    await snap(
      'chat',
      'permission',
      'Permission card (relay-bash): Allow once / for this chat / Always allow / Deny',
    );
    const always = page.getByText('Always allow in this repo').first();
    await always.click();
    await sleep(500);
    await snap('chat', 'always-allow-toast', 'After "Always allow in this repo": the toast', {
      settle: 300,
    });
  });

  await step('chat: question card (relay-ask)', async () => {
    await stopAll(page);
    ctx.chats.ask = await startChat(page, ids.repo, 'relay-ask', 'Export the orders');
    await waitText(page, 'Which format?');
    await sleep(800);
    await snap('chat', 'question', 'Question card (relay-ask): the first of several questions');
    await page.getByRole('radio', { name: /^CSV/ }).click({ timeout: 5000 });
    await page.getByRole('button', { name: 'Previous' }).waitFor({ timeout: 5000 });
    await snap('chat', 'question-second', 'Question card: the second question, with Previous');
    await go(page, '#/all?tab=needs');
    await page.getByRole('button', { name: 'Open chat' }).first().waitFor({ timeout: 15_000 });
    await snap('all-projects', 'needs-you', 'All projects, Needs you with a question waiting');
  });

  await step('chat: multi question (a11y-question-multi)', async () => {
    await stopAll(page);
    await startChat(page, ids.repo, 'a11y-question-multi', 'Which columns');
    await waitText(page, 'Which columns should the export include?');
    await sleep(800);
    await snap(
      'chat',
      'question-multi',
      'Question card with a multi-select (checkboxes plus Submit)',
    );
  });

  await step('chat: guard denial', async () => {
    await stopAll(page);
    await startChat(page, ids.repo, 'guard-denial', 'Print the env file');
    await waitText(page, /print_credentials|rail/i);
    await sleep(1000);
    await snap('chat', 'guard-denial', 'A guard denial in the transcript (Shipline rail)');
  });

  await step('chat: usage limit', async () => {
    await stopAll(page);
    await startChat(page, ids.repo, 'usage-limit', 'Keep going');
    await waitText(page, /usage limit/i);
    await sleep(800);
    await snap('chat', 'usage-limit', 'Usage-limit notice');
    await page
      .getByText('Usage limit', { exact: true })
      .first()
      .locator('xpath=ancestor::*[.//button][1]')
      .locator('button')
      .first()
      .click({ timeout: 2000 })
      .catch(() => {});
  });

  await step('chat: early exit', async () => {
    await stopAll(page);
    await startChat(page, ids.repo, 'early-exit', 'Crash please');
    await waitText(page, /something went badly wrong|exited|stopped|failed/i);
    await sleep(800);
    await snap('chat', 'early-exit', 'Error notice: Claude exited early (early-exit)');
  });

  await step('chat: dev-auto -> Preview', async () => {
    await stopAll(page);
    await startChat(page, ids.repo, 'dev-auto', 'Start the app');
    await page
      .getByText(/http:\/\/localhost:\d+/)
      .first()
      .waitFor({ timeout: 30_000 });
    await sleep(1500);
    await snap('chat', 'dev-auto-preview', 'dev-auto: Preview open with the dev server URL');
  });

  // The panel: a background task, the tabs, a diff to look at.
  await step('panel: compact overview + tabs', async () => {
    await stopAll(page);
    writeFileSync(
      path.join(repo, 'src', 'cart.js'),
      'export function add(cart, item) {\n  if (!item) return cart;\n  return [...cart, item];\n}\n\nexport const count = (cart) => cart.length;\n',
    );
    writeFileSync(path.join(repo, 'src', 'tax.js'), 'export const tax = (n) => n * 0.2;\n');
    ctx.chats.bg = await startChat(page, ids.repo, 'background-task', 'Run it in the background');
    // The same session's agents (arun01 runs, the others are done).
    {
      const sid = ctx.chats.bg;
      const projectsRoot = path.join(tmp, 'claude-home', 'projects');
      for (
        let i = 0;
        i < 40 &&
        !(
          existsSync(projectsRoot) &&
          readdirSync(projectsRoot).some((d) =>
            existsSync(path.join(projectsRoot, d, `${sid}.jsonl`)),
          )
        );
        i++
      )
        await sleep(250);
      for (const d of existsSync(projectsRoot) ? readdirSync(projectsRoot) : []) {
        const f = path.join(projectsRoot, d, `${sid}.jsonl`);
        if (existsSync(f))
          cpSync(
            path.join(AGENTS_FIXTURES, 'subagents'),
            path.join(projectsRoot, d, sid, 'subagents'),
            { recursive: true },
          );
      }
    }
    const show = page.getByRole('button', { name: 'Show panel' });
    if (await show.isVisible({ timeout: 8000 }).catch(() => false)) await show.click();
    await page
      .getByRole('button', { name: /Wait and print done/ })
      .first()
      .waitFor({ timeout: 30_000 });
    await waitText(page, 'The background command finished.', 30_000).catch(() => {});
    await sleep(1500);
    await snap(
      'panel',
      'compact-overview',
      'Side panel, compact Overview card (Changes, Files, Preview, Subagents, Background tasks)',
    );

    // Expanded, with several tabs.
    await page
      .getByRole('button', { name: /Wait and print done/ })
      .first()
      .click();
    await page.getByRole('tab', { name: /Wait and print done/ }).waitFor({ timeout: 10_000 });
    await page
      .getByText('[exited with code 0]')
      .first()
      .waitFor({ timeout: 20_000 })
      .catch(() => {});
    await sleep(500);
    await snap('panel', 'tab-background', 'Expanded panel, background task tab with its output');

    const overviewTab = page.getByRole('tab', { name: 'Overview' });
    await overviewTab.click();
    await page
      .getByRole('button', { name: /^Changes/ })
      .first()
      .click();
    await page.getByRole('tab', { name: 'Changes' }).waitFor({ timeout: 10_000 });
    await sleep(1500);
    await snap('panel', 'tab-changes', 'Expanded panel, Changes tab (diff of the working tree)');

    await overviewTab.click();
    await page
      .getByRole('button', { name: /^Files/ })
      .first()
      .click();
    await page.getByRole('treeitem').first().waitFor({ timeout: 20_000 });
    await sleep(500);
    await snap('panel', 'tab-files', 'Expanded panel, Files tree');
    await page
      .getByRole('treeitem')
      .getByRole('button', { name: /package\.json/ })
      .first()
      .click();
    await page.getByText('"name": "fixture"').first().waitFor({ timeout: 20_000 });
    await snap('panel', 'tab-file', 'Expanded panel, a file tab (package.json)');

    await overviewTab.click();
    const agentRow = page.getByRole('button', { name: /tester|Run the checks/ }).first();
    if (await agentRow.isVisible().catch(() => false)) {
      await snap(
        'panel',
        'overview-with-agents',
        'Panel Overview with Subagents and a finished background task (expanded)',
      );
      await agentRow.click();
      await sleep(1200);
      await snap('panel', 'tab-subagent', 'Expanded panel, a subagent tab (steps and result)');
    } else
      skipped.push({
        what: 'panel: subagent tab',
        reason: 'the fixture agents did not show in the Overview',
      });

    // Full view.
    await page.getByRole('button', { name: 'Full view' }).click();
    await sleep(600);
    await snap('panel', 'full-view', 'Panel full view (the chat is hidden)');
    await page.getByRole('button', { name: 'Show the chat beside the panel' }).click();
    await sleep(400);

    // Hidden panel.
    await page.getByRole('button', { name: 'Hide panel' }).first().click();
    await sleep(600);
    await snap('panel', 'hidden', 'Panel hidden: the chat alone, Show panel in the header');
    await page.getByRole('button', { name: 'Show panel' }).first().click();
    await sleep(500);
  });

  // A task chat: Task and Documents rows.
  await step('chat: task chat (plan approval)', async () => {
    await stopAll(page);
    ctx.chats.plan = await startChat(page, ids.task, 'a11y-plan-approval', 'Add CSV export');
    // The task folder is made by stage start; give it a plan document the Documents row can open.
    let dir = null;
    for (let i = 0; i < 60 && !dir; i++) {
      const tasks = await apiCall(page, 'GET', `/api/repos/${ids.task}/tasks`);
      const list = Array.isArray(tasks.body) ? tasks.body : (tasks.body?.tasks ?? []);
      dir = list[list.length - 1]?.dir ?? null;
      if (!dir) await sleep(500);
    }
    if (!dir) throw new Error('stage start made no task (the fake claude could not run stage.mjs)');
    writeFileSync(
      path.join(dir, 'plan.md'),
      '# Plan: Add CSV export\n\n## Steps\n\n1. Add an export route.\n2. Add the button.\n3. Test it.\n\n## Risks\n\nLarge exports may be slow.\n',
    );
    ids.taskDir = dir;
    writeFileSync(releaseFile, '1');
    await waitText(page, 'Approve this plan and start building?', 30_000);
    await sleep(1500);
    await snap('chat', 'plan-approval', 'Plan approval (a11y-plan-approval) in a task chat');
    const show = page.getByRole('button', { name: 'Show panel' });
    if (await show.isVisible().catch(() => false)) await show.click();
    await sleep(1000);
    await snap(
      'panel',
      'task-overview',
      'Panel Overview of a task chat: the task block with the steps on top, then Changes, Files, Preview and Documents',
    );
    const doc = page.getByRole('button', { name: /plan\.md|Plan/ }).first();
    await doc.click();
    await sleep(1200);
    await snap('panel', 'tab-document', 'Expanded panel, a document tab (plan.md)');
    // Wide layout: the Overview's task block and rows on the left, the task's current document beside them.
    await page.getByRole('tab', { name: 'Overview' }).click();
    await sleep(1200);
    await snap(
      'panel',
      'overview-wide-task',
      'Expanded panel on the Overview: the task block and rows with the plan beside them',
    );
    if (existsSync(releaseFile)) unlinkSync(releaseFile);
    // The same task on the Board, waiting, and its review with the steps on the right.
    await go(page, '#/all');
    await sleep(1500);
    await snap('all-projects', 'board', 'All projects, the Board with a task that waits for you');
    await go(page, `#/review/task/${ids.task}/${path.basename(dir)}`);
    await page.getByRole('complementary', { name: 'What happened' }).waitFor({ timeout: 15_000 });
    await sleep(1500);
    await snap('live-review', 'task', 'Live review of a task: the steps timeline on the right');
  });

  await step('chat: commit approval', async () => {
    await stopAll(page);
    await startChat(page, ids.task, 'a11y-commit-approval', 'Commit this');
    await waitText(page, 'Ready to commit and raise the PR?', 30_000);
    await sleep(1000);
    await snap('chat', 'commit-approval', 'Commit approval (a11y-commit-approval)');
  });

  // Dialogs from the chat menu.
  await step('dialog: workflow export', async () => {
    await stopAll(page);
    // The committed scripts as they were: the export refuses to update scripts with local edits.
    const bin = path.join(taskRepo, '.shipline', 'bin');
    cpSync(path.join(bin, 'stage-real.mjs'), path.join(bin, 'stage.mjs'));
    unlinkSync(path.join(bin, 'stage-real.mjs'));
    git(taskRepo, 'add', '-A');
    git(taskRepo, 'commit', '-q', '-m', 'the scripts as they were');
    git(taskRepo, 'push', '-q', 'origin', 'HEAD');
    ctx.chats.export = await startChat(page, ids.task, 'normal-turn', 'Hello');
    await waitText(page, 'Two entries.');
    // The header's … menu (every chat row in the sidebar has one too).
    await page.locator('main header').getByRole('button', { name: 'More', exact: true }).click();
    await snap(
      'chat',
      'more-menu',
      'Chat ⋯ menu (Commit workflow to repo, End chat, Notification settings)',
      { settle: 300 },
    );
    await page.getByRole('menuitem', { name: /Commit workflow to repo/ }).click();
    await page.getByRole('dialog').waitFor({ timeout: 10_000 });
    await sleep(2500);
    await snap(
      'dialog',
      'workflow-export',
      'Workflow export dialog (project with a local bare remote)',
    );
    await page.keyboard.press('Escape');
    await sleep(400);
  });

  // Chat without a folder.
  await step('folderless: chat, create-project card, sidebar', async () => {
    await stopAll(page);
    writeFileSync(scriptFile, 'request-project\n');
    await apiCall(page, 'POST', '/api/preferences', { projectsLocation: projectsDir });
    await go(page, '#/new');
    const chip = page.getByRole('button', { name: /^Folder: / });
    await chip.waitFor({ timeout: 15_000 });
    if (!/No folder/.test((await chip.textContent()) ?? '')) {
      await chip.click();
      await page.getByRole('menuitem', { name: /No folder/ }).click();
    }
    const box = page.getByRole('textbox').first();
    await box.fill('Build me a todo app');
    await box.press('Enter');
    await page.locator('[data-project-card]').waitFor({ timeout: 30_000 });
    await sleep(1000);
    await snap(
      'chat-no-folder',
      'create-project-card',
      'Chat without a folder: the "Create a project" card (request-project)',
    );
    ctx.chats.folderless = await currentChatId(page);
  });
  await step('folderless: plain chat + sidebar list', async () => {
    await stopAll(page);
    writeFileSync(scriptFile, 'normal-turn\n');
    await go(page, '#/new');
    const chip = page.getByRole('button', { name: /^Folder: / });
    await chip.waitFor({ timeout: 15_000 });
    if (!/No folder/.test((await chip.textContent()) ?? '')) {
      await chip.click();
      await page.getByRole('menuitem', { name: /No folder/ }).click();
    }
    const box = page.getByRole('textbox').first();
    await box.fill('What is a monorepo?');
    await box.press('Enter');
    await waitText(page, 'Two entries.');
    await sleep(800);
    await snap(
      'chat-no-folder',
      'chat',
      'A chat without a folder (page, sidebar lists folderless chats)',
    );
  });

  // Sidebar with everything.
  await step('sidebar: full list', async () => {
    await go(page, `#/new/${ids.repo}`);
    await page.getByRole('textbox').first().waitFor({ timeout: 15_000 });
    await sleep(1000);
    await snap(
      'sidebar',
      'expanded-chats',
      'Sidebar expanded: chats grouped by project and "No folder", search in the title strip, theme toggle at the foot',
    );
  });
  await step('sidebar: search', async () => {
    const search = page.getByRole('searchbox', { name: 'Search chats' });
    await search.fill('monorepo');
    await sleep(500);
    await snap('sidebar', 'search', 'Sidebar search: only the matching chats, their groups open');
    await search.fill('no-such-chat-title');
    await sleep(400);
    await snap(
      'sidebar',
      'search-empty',
      'Sidebar search with no match: "No chats match" and Clear',
    );
    await search.fill('');
    const group = page.getByRole('button', { name: /^No folder\s*\d+$/ });
    await group.click();
    await sleep(400);
    await snap('sidebar', 'group-collapsed', 'Sidebar with the "No folder" group collapsed');
    await group.click();
  });

  // ---- Settings ---------------------------------------------------------------------------------------------------------------
  const sections = [
    ['general', 'General'],
    ['accounts', 'Accounts & tools'],
    ['workflow', 'Workflow'],
    ['workflow/steps', 'Workflow > Steps tab'],
    ['workflow/guardrails', 'Workflow > Guardrails tab'],
    ['review', 'Live review'],
    ['agents', 'Agents & skills'],
    ['phone', 'Phone access'],
    ['about', 'About & diagnostics'],
  ];
  for (const [hash, label] of sections)
    await step(`settings: ${label}`, async () => {
      await go(page, `#/settings/${hash}`);
      await sleep(2000);
      await snap('settings', hash.replace('/', '-'), `Settings > ${label}`);
    });
  for (const [sub, label] of [
    ['commands', 'Commands'],
    ['allowed', 'Allowed commands'],
    ['terminal', 'Terminal access'],
  ])
    await step(`settings: project ${label}`, async () => {
      await go(page, `#/settings/project/${ids.repo}/${sub}`);
      await sleep(2000);
      await snap('settings', `project-${sub}`, `Settings > Project > ${label} (acme-shop)`);
    });
  await step('settings: Rules tab', async () => {
    await go(page, '#/settings/workflow');
    await page
      .getByRole('group', { name: 'Workflow file' })
      .getByRole('button', { name: 'Rules' })
      .click({ timeout: 10_000 });
    await page.getByRole('navigation', { name: 'On this page' }).waitFor({ timeout: 10_000 });
    await snap('settings', 'workflow-rules', 'Settings > Workflow > Rules with its outline');
  });
  await step('settings: unsaved-changes bar', async () => {
    await go(page, `#/settings/project/${ids.repo}/commands`);
    await sleep(1500);
    const field = page.getByRole('textbox').first();
    await field.waitFor({ timeout: 10_000 });
    await field.fill('npm run check-everything');
    await sleep(600);
    await snap(
      'settings',
      'unsaved-bar',
      'Settings > Project > Commands with an edit: the unsaved-changes bar',
    );
    // Leaving with the edit asks first.
    await go(page, '#/all');
    const ask = page.getByRole('dialog', { name: 'Discard changes?' });
    await ask.waitFor({ timeout: 5000 });
    await snap('dialog', 'discard-changes', 'Leaving Settings with an edit: Discard changes?');
    await ask.getByRole('button', { name: 'Discard' }).click();
    await ask.waitFor({ state: 'detached', timeout: 5000 });
  });
  await step('settings: claude sign-in sheet', async () => {
    await go(page, '#/settings/accounts');
    await sleep(1500);
    const signIn = page.getByRole('button', { name: /Sign in|Sign-in|Log in/ }).first();
    if (!(await signIn.isVisible().catch(() => false)))
      throw new Error('no Sign in button shows: the fake claude is signed in');
    await signIn.click();
    await page.getByRole('dialog').waitFor({ timeout: 5000 });
    await snap('dialog', 'claude-sign-in', 'Claude sign-in sheet');
  });

  // ---- Usage and live review --------------------------------------------------------------------------------------------------
  await step('usage: overview', async () => {
    // The fake claude's session files carry no token counts: add a few requests so Usage has data to show.
    const projectsRoot = path.join(tmp, 'claude-home', 'projects');
    let n = 0;
    for (const d of existsSync(projectsRoot) ? readdirSync(projectsRoot) : [])
      for (const f of readdirSync(path.join(projectsRoot, d)).filter((x) => x.endsWith('.jsonl'))) {
        const lines = [];
        for (let k = 0; k < 3; k++) {
          n++;
          lines.push(
            JSON.stringify({
              type: 'assistant',
              uuid: `u-${n}`,
              requestId: `req-${n}`,
              timestamp: new Date(Date.now() - (n % 5) * 3_600_000).toISOString(),
              message: {
                id: `msg-${n}`,
                role: 'assistant',
                model: 'claude-fable-5-1',
                content: [{ type: 'text', text: 'ok' }],
                usage: {
                  input_tokens: 1200 * (k + 1),
                  output_tokens: 600 * (k + 1),
                  cache_read_input_tokens: 20000,
                  cache_creation_input_tokens: 3000,
                },
              },
            }),
          );
        }
        writeFileSync(
          path.join(projectsRoot, d, f),
          readFileSync(path.join(projectsRoot, d, f), 'utf8') + lines.join('\n') + '\n',
        );
      }
    await go(page, '#/usage?range=all');
    await page
      .getByRole('button', { name: 'All time' })
      .click()
      .catch(() => {});
    for (
      let i = 0;
      i < 40 &&
      (await page
        .getByText('No usage yet')
        .isVisible()
        .catch(() => false));
      i++
    )
      await sleep(1000);
    await sleep(1500);
    if (
      await page
        .getByText('No usage yet')
        .isVisible()
        .catch(() => false)
    )
      skipped.push({
        what: 'usage: overview with data',
        reason:
          'the usage index stayed empty for the fake claude sessions; only the empty state is captured',
      });
    await snap(
      'usage',
      'overview',
      'Usage overview: filter bar, headline, the two charts (cost and tokens per day) and the breakdown list',
    );
  });
  await step('usage: all columns', async () => {
    await page.getByRole('button', { name: 'Show all columns' }).click({ timeout: 5000 });
    await sleep(600);
    await snap('usage', 'all-columns', 'Usage with "Show all columns": the full table');
    await page.getByRole('button', { name: 'Show the list' }).click();
  });
  await step('usage: session/task page', async () => {
    await page.locator('a[aria-label^="Open "]').first().click({ timeout: 8000 });
    await page.waitForFunction(
      () => /^#\/usage\/(task|session)\//.test(window.location.hash),
      null,
      { timeout: 8000 },
    );
    await sleep(2000);
    await snap('usage', 'detail', 'Usage detail page for one task or session');
  });
  await step('live review: list', async () => {
    await go(page, '#/review');
    await sleep(2000);
    await snap('live-review', 'list', 'Live review list');
  });
  await step('live review: list, all chats', async () => {
    await go(page, '#/review?show=all');
    await sleep(2000);
    await snap('live-review', 'list-all', 'Live review list, filter "All"');
  });
  await step('live review: page + What happened', async () => {
    await go(page, `#/review/chat/${ids.repo}/${ctx.chats.normal}`);
    await sleep(2500);
    await page.getByRole('complementary', { name: 'What happened' }).waitFor({ timeout: 10_000 });
    await snap('live-review', 'page', 'Live review of a chat: What happened on the right');
  });

  // ---- Dialogs through the real open flow -------------------------------------------------------------------------------------
  await step('dialog: git init', async () => {
    // The native picker is stubbed to answer a folder that is not a git repo.
    await app.evaluate(({ dialog }, dir) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [dir] });
    }, plainDir);
    await go(page, `#/new/${ids.repo}`);
    await page.getByRole('button', { name: /^Folder: / }).click();
    await page.getByRole('menuitem', { name: /Open folder/ }).click();
    await page.getByRole('dialog').waitFor({ timeout: 15_000 });
    await sleep(1200);
    await snap('dialog', 'git-init', 'Git init dialog (opened a folder that is not a git repo)');
    await page.keyboard.press('Escape');
    await sleep(500);
  });

  // ---- Narrower window: the chat page with the overlay card -------------------------------------------------------------------
  await step('narrow 1000x800: chat + overlay card', async () => {
    await resizeMain(app, 1000, 800);
    await go(page, `#/chat/${ctx.chats.bg}`);
    await sleep(2000);
    const show = page.getByRole('button', { name: 'Show panel' }).first();
    if (await show.isVisible().catch(() => false)) {
      await snap('narrow', 'chat', 'Chat at 1000x800, panel closed');
      await show.click();
      await sleep(800);
    }
    await snap(
      'narrow',
      'chat-overlay-card',
      'Chat at 1000x800 with the side panel as an overlay card',
    );
    await page
      .getByRole('button', { name: /Hide panel/ })
      .first()
      .click()
      .catch(() => {});
  });

  // ---- Phone: 390x844 -------------------------------------------------------------------------------------------------------
  await step('phone 390x844', async () => {
    await resizeMain(app, 390, 844);
    await go(page, `#/new/${ids.repo}`);
    await sleep(1500);
    await snap('phone', 'new-chat', 'Phone layout: new chat');
    await go(page, `#/chat/${ctx.chats.bg}`);
    await sleep(2000);
    await snap('phone', 'chat', 'Phone layout: a chat');
    const show = page.getByRole('button', { name: 'Show panel' }).first();
    await show.click({ timeout: 5000 });
    await sleep(1000);
    await snap('phone', 'panel-sheet', 'Phone layout: the panel sheet (Overview)');
    await page.keyboard.press('Escape');
    await go(page, '#/settings/general');
    await sleep(1500);
    await snap('phone', 'settings', 'Phone layout: Settings');
    await go(page, '#/all');
    await sleep(1500);
    await snap('phone', 'all-projects', 'Phone layout: All projects');
  });
  await resizeMain(app, 1440, 900).catch(() => {});
} catch (e) {
  skip('run aborted', e && e.stack ? e.stack : String(e));
  process.exitCode = 1;
} finally {
  await closeApp(app);
  writeIndex();
  rmSync(tmp, { recursive: true, force: true, maxRetries: 3 });
}
console.log(`desktop screens: ${shots.length} files, ${skipped.length} skipped, in ${outDir}`);
process.exit(process.exitCode || 0);
