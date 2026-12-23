// Shipline for macOS: the main process. It hosts the Shipline UI server (the same one `shipline ui` runs) in a utility process,
// shows the UI in a window, and keeps running in the menu bar when the window is closed. Folders are opened by the page
// itself: the native dialog and every menu only hand it a folder (desktop:open-dir). Node 22+ (the one inside Electron).
//
// The app is separate from the npm CLI: it keeps its data in its own folder (SHIPLINE_HOME = the app's userData, or
// SHIPLINE_DESKTOP_HOME for tests and dev) and never attaches to a `shipline ui` server.
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  screen,
  session,
  shell,
  Tray,
  utilityProcess,
} from 'electron';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { materializeMachineSetup, readMachineRepos } from '@forgeyard/shipline/src/machine.mjs';
import { readRegistry } from '@forgeyard/shipline/src/registry.mjs';
import { readPreferences } from '@forgeyard/shipline/src/ui/preferences.mjs';
import { serverLogFile } from '@forgeyard/shipline/src/ui/log.mjs';
import { readServerRecord, serverFile } from '@forgeyard/shipline/src/ui/server-record.mjs';
import { loginPath } from './login-path.mjs';
import { attachmentAction } from './open-attachment.mjs';
import { checkForUpdate, startUpdateChecks } from './update-check.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

const IPC_PICK = 'desktop:pick-folder';
const IPC_SHOW = 'desktop:show-window';
const IPC_OPEN = 'desktop:open-dir';
const IPC_NAVIGATE = 'desktop:navigate';
const IPC_NEW_CHAT = 'desktop:new-chat';
const IPC_EXTERNAL = 'desktop:open-external';
const IPC_REVEAL = 'desktop:reveal-in-finder';
const IPC_OPEN_ATTACHMENT = 'desktop:open-attachment';
const IPC_LOGIN_ITEM = 'desktop:login-item';
const IPC_ONBOARDING_DONE = 'desktop:onboarding-done';
const IPC_NATIVE_THEME = 'desktop:native-theme';
// What the page may ask the app to open when the first-run flow finishes: a hash route, nothing else.
const FINISH_HASH = /^#\/[A-Za-z0-9/_-]*$/;
const RECENT_MENU = 10;
const RECENT_TRAY = 5;
const STOP_WAIT_MS = 12_000;

app.setName('Shipline');

// The main window only; null while the first-run (onboarding) window is up.
let win = null;
let onboardingWin = null;
// Set just before the onboarding window is closed by finishing, so its `closed` handler doesn't quit the app.
let finishingOnboarding = false;
// The server's address (it ends in a fragment: window URLs replace it, see urlWithHash).
let serverUrl = null;
// An update notice that arrived while there was no main window: sent once it has loaded.
let heldUpdate = null;
// The main window was closed while full-screen: it left full-screen to hide, and is saved as full-screen.
let hidingFromFullScreen = false;
let tray = null;
let appOrigin = null;
let quitting = false;
// The server this app started: { child, port }. null before one is running.
let owned = null;

// Where the app keeps its data. Set before anything from the shipline package reads it (it reads SHIPLINE_HOME on every call),
// and inherited by the server's utility process. The node shim and the machine wrapper point at this runtime.
// A SHIPLINE_DESKTOP_HOME (tests, dev) is Electron's userData too: its own single-instance lock, cookies and port, so
// it runs beside an installed Shipline instead of quitting into it.
if (process.env.SHIPLINE_DESKTOP_HOME) app.setPath('userData', process.env.SHIPLINE_DESKTOP_HOME);
process.env.SHIPLINE_HOME = app.getPath('userData');
process.env.SHIPLINE_DESKTOP_RUNTIME = process.execPath;
// For the QA runner (qa-run.mjs): where the bundled playwright-core is, and, when this is a bare Electron binary run
// from source (`electron .`), the app folder it has to be given to start QA mode.
try {
  process.env.SHIPLINE_QA_PLAYWRIGHT = path.dirname(createRequire(import.meta.url).resolve('playwright-core/package.json'));
} catch {
  /* playwright-core isn't installed: UI test cases report that they can't run */
}
if (process.defaultApp) process.env.SHIPLINE_QA_APP = app.getAppPath();

// ---------- single instance ----------

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => showWindow());
  app.whenReady().then(start).catch(fatal);
}

function fatal(e) {
  dialog.showErrorBox('Shipline could not start', (e && e.message) || String(e));
  quitting = true;
  app.quit();
}

// ---------- start ----------

async function start() {
  // A GUI app gets a minimal PATH; the server and the chats it starts need claude, git and gh.
  process.env.PATH = await loginPath();
  // The machine setup is rewritten on every launch, so it always matches this version and where this app is.
  materializeMachineSetup({ runtime: process.execPath });
  clearStaleServerRecord();

  installPermissionRules();
  registerIpc();
  const target = await resolveTarget();
  if (!target) {
    quitting = true;
    app.quit();
    return;
  }
  serverUrl = target.url;
  appOrigin = new URL(serverUrl).origin;
  // A first launch shows the small onboarding window; the main window opens when it is finished.
  if (readPreferences().onboardingCompleted === true) createMainWindow(serverUrl);
  else createOnboardingWindow();
  createTray();
  rebuildMenus();
  startUpdateChecks((info) => {
    if (mainReady()) win.webContents.send('desktop:update-available', info);
    else heldUpdate = info;
  });
  app.on('activate', () => showWindow());
  // Closing the last window only hides it: the app (and its chats) keep running in the menu bar.
  app.on('window-all-closed', () => {});
  app.on('before-quit', (e) => {
    if (quitting) return;
    e.preventDefault();
    void confirmAndQuit();
  });
}

// What to show: the server this app starts. It never attaches to a `shipline ui` server from the npm CLI: that one has its own data.
async function resolveTarget() {
  const server = await startOwnServer();
  return { url: server.url };
}

// A server.json left in the app's own data folder by a previous run of this app (a crash, a force quit). If its process is still
// alive and is this app's utility process, stop it (SIGTERM runs its own shutdown); otherwise the record is just stale.
function clearStaleServerRecord() {
  const rec = readServerRecord();
  if (!rec) return;
  let command = '';
  try {
    command = execFileSync('ps', ['-o', 'command=', '-p', String(rec.pid)], { encoding: 'utf8' });
  } catch {
    command = ''; // no such process
  }
  if (command.includes('--type=utility') && command.includes(app.getName())) {
    try {
      process.kill(rec.pid, 'SIGTERM');
    } catch {
      // Gone already.
    }
    return;
  }
  try {
    unlinkSync(serverFile());
  } catch {
    // Already gone.
  }
}

// ---------- the server (a utility process) ----------

const portFile = () => path.join(app.getPath('userData'), 'port.json');

function portFree(port) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once('error', () => resolve(false));
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)));
  });
}

// The last port that worked, when it is free again: the page's origin (and its saved choices, like the theme and which
// notifications you want) stays the same from one launch to the next. Otherwise any free port.
async function pickPort() {
  let preferred = 0;
  try {
    preferred = Number(JSON.parse(readFileSync(portFile(), 'utf8')).port) || 0;
  } catch {
    preferred = 0;
  }
  return preferred && (await portFree(preferred)) ? preferred : 0;
}

function launchServer(port) {
  return new Promise((resolve, reject) => {
    const child = utilityProcess.fork(path.join(here, 'server-host.mjs'), [], {
      serviceName: 'Shipline server',
      stdio: 'pipe',
      env: { ...process.env, SHIPLINE_DESKTOP_PORT: String(port) },
    });
    let ready = false;
    let reason = null;
    if (!app.isPackaged) {
      child.stdout?.on('data', (d) => process.stdout.write(d));
      child.stderr?.on('data', (d) => process.stderr.write(d));
    }
    child.on('message', (m) => {
      if (m && m.type === 'ready') {
        ready = true;
        resolve({ child, url: m.url, port: m.port });
      } else if (m && m.type === 'error') reason = m.error;
      else if (m && m.type === 'trash') void trashForServer(child, m);
    });
    child.on('exit', (code) => {
      if (!ready)
        reject(new Error(reason || `The server stopped (exit ${code}) before it started.`));
      else void onServerExit(child, code);
    });
  });
}

// A file the user's agents or skills library asked to delete (library.mjs, through server-host.mjs). Only an absolute, normalized
// path that ends in /agents/<name>.md or /skills/<name> goes to the Trash, and the path is used as it is: a link is never resolved,
// so a linked skill or agent moves the link and not the original. Anything else is refused.
const TRASHABLE = /[\\/](?:agents[\\/][A-Za-z0-9][A-Za-z0-9_.-]{0,63}\.md|skills[\\/][A-Za-z0-9][A-Za-z0-9_.-]{0,63})$/;
const trashable = (file) =>
  typeof file === 'string' && path.isAbsolute(file) && path.normalize(file) === file && TRASHABLE.test(file);

async function trashForServer(child, m) {
  let ok = false;
  if (owned && owned.child === child && trashable(m.file)) {
    try {
      await shell.trashItem(m.file);
      ok = true;
    } catch {
      ok = false;
    }
  }
  try {
    child.postMessage({ type: 'trash-result', id: m.id, ok });
  } catch {
    // The server stopped meanwhile.
  }
}

async function startOwnServer() {
  const preferred = await pickPort();
  let server;
  try {
    server = await launchServer(preferred);
  } catch (e) {
    if (!preferred) throw e;
    server = await launchServer(0); // the saved port was taken in the meantime
  }
  owned = { child: server.child, port: server.port };
  try {
    mkdirSync(path.dirname(portFile()), { recursive: true });
    writeFileSync(portFile(), JSON.stringify({ port: server.port }) + '\n');
  } catch {
    // Not fatal: the next launch picks any free port.
  }
  return server;
}

// The server stopped by itself (a crash, or process.exit after an uncaught error): say where its log is.
async function onServerExit(child, code) {
  if (quitting || !owned || owned.child !== child) return;
  owned = null;
  const answer = await dialog.showMessageBox({
    type: 'error',
    buttons: ['Restart', 'Quit'],
    defaultId: 0,
    cancelId: 1,
    message: 'The Shipline server stopped unexpectedly.',
    detail: `Exit code ${code}. Its log is at ${serverLogFile()}. Chats it was running have ended.`,
  });
  if (answer.response !== 0) {
    quitting = true;
    return void app.quit();
  }
  await restartOwn();
}

async function restartOwn() {
  try {
    const server = await startOwnServer();
    loadApp(server.url);
  } catch (e) {
    fatal(e);
  }
}

// Stops the server this app started (every chat it ran stops with it), waiting for the process to go.
function stopOwnServer() {
  if (!owned) return Promise.resolve();
  const { child } = owned;
  owned = null;
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.kill();
      resolve();
    }, STOP_WAIT_MS);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    child.postMessage({ type: 'close' });
  });
}

// ---------- quit ----------

// How many chats are running, asked from inside the page (it holds the session): the app never calls the server's API itself.
async function runningChats() {
  if (!mainReady()) return 0;
  try {
    const script =
      "fetch('/api/projects', { credentials: 'same-origin' }).then((r) => r.json()).then((l) => Array.isArray(l) ? l.filter((p) => p.chatRunning).length : 0)";
    return await Promise.race([
      win.webContents.executeJavaScript(script),
      new Promise((resolve) => setTimeout(() => resolve(0), 2000)),
    ]);
  } catch {
    return 0;
  }
}

async function confirmAndQuit() {
  if (owned) {
    const n = await runningChats();
    if (n > 0) {
      showWindow();
      const answer = await dialog.showMessageBox(win, {
        type: 'warning',
        buttons: ['Quit', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
        message: `${n} ${n === 1 ? 'chat is' : 'chats are'} running and will stop.`,
        detail: 'Quit Shipline anyway?',
      });
      if (answer.response !== 0) return;
    }
  }
  quitting = true;
  await stopOwnServer();
  app.quit();
}

// ---------- the window ----------

// The server's address with another fragment (`hash` starts with #). Never appended: the address already has one.
function urlWithHash(url, hash) {
  const u = new URL(url);
  u.hash = hash.replace(/^#/, '');
  return u.toString();
}

const mainReady = () => Boolean(win && !win.isDestroyed());

function loadApp(url) {
  serverUrl = url;
  appOrigin = new URL(url).origin;
  if (onboardingWin && !onboardingWin.isDestroyed())
    return void onboardingWin.loadURL(urlWithHash(url, '#/onboarding'));
  if (!mainReady()) return createMainWindow(url);
  void win.loadURL(url);
}

// Only the server's own address may load in the window; any other link opens in the default browser.
const isAppUrl = (u) => {
  try {
    return appOrigin !== null && new URL(u).origin === appOrigin;
  } catch {
    return false;
  }
};

function openExternal(u) {
  try {
    const parsed = new URL(u);
    if (['http:', 'https:', 'mailto:'].includes(parsed.protocol)) void shell.openExternal(u);
  } catch {
    // Not a URL.
  }
}

// The page may show notifications and nothing else that asks for permission.
function installPermissionRules() {
  const allowed = (permission, origin) => permission === 'notifications' && isAppUrl(origin);
  session.defaultSession.setPermissionRequestHandler((_wc, permission, callback, details) =>
    callback(allowed(permission, details.requestingUrl)),
  );
  session.defaultSession.setPermissionCheckHandler((_wc, permission, origin) =>
    allowed(permission, origin),
  );
}

const windowPreferences = () => ({
  preload: path.join(here, 'preload.cjs'),
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  // The window is only hidden when closed: its page keeps receiving events and showing notifications.
  backgroundThrottling: false,
  additionalArguments: [`--shipline-version=${app.getVersion()}`],
});

// Only the server's own address loads in a window; any other link opens in the default browser.
function guardNavigation(w) {
  w.webContents.setWindowOpenHandler(({ url: target }) => {
    openExternal(target);
    return { action: 'deny' };
  });
  w.webContents.on('will-navigate', (event, target) => {
    if (isAppUrl(target)) return;
    event.preventDefault();
    openExternal(target);
  });
  w.on('focus', () => rebuildMenus());
}

// The first-run window: small, centred, fixed size. Closing it quits the app unless it was closed by finishing.
function createOnboardingWindow() {
  const w = new BrowserWindow({
    width: 560,
    height: 640,
    center: true,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    minimizable: true,
    title: 'Shipline',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 18 },
    webPreferences: windowPreferences(),
  });
  onboardingWin = w;
  guardNavigation(w);
  w.on('closed', () => {
    if (onboardingWin === w) onboardingWin = null;
    if (finishingOnboarding) finishingOnboarding = false;
    else app.quit();
  });
  void w.loadURL(urlWithHash(serverUrl, '#/onboarding'));
}

// The first-run flow is done: close its window and open the main window (full-screen) on `hash`.
function finishOnboarding(hash) {
  if (!onboardingWin || onboardingWin.isDestroyed() || mainReady()) return;
  finishingOnboarding = true;
  onboardingWin.close();
  createMainWindow(urlWithHash(serverUrl, hash), { fullScreen: true });
}

// ---------- the main window's size and place ----------

const stateFile = () => path.join(app.getPath('userData'), 'window-state.json');

function readWindowState() {
  try {
    const s = JSON.parse(readFileSync(stateFile(), 'utf8'));
    const b = s && s.bounds;
    if (!b || !['x', 'y', 'width', 'height'].every((k) => Number.isFinite(b[k]))) return null;
    return { bounds: b, fullScreen: s.fullScreen === true };
  } catch {
    return null;
  }
}

// Saved at close and quit, from the normal (not full-screen) bounds, so a full-screen window comes back at its own size.
function saveWindowState() {
  if (!mainReady()) return;
  try {
    const { x, y, width, height } = win.getNormalBounds();
    writeFileSync(
      stateFile(),
      JSON.stringify({
        bounds: { x, y, width, height },
        fullScreen: win.isFullScreen() || hidingFromFullScreen,
      }) + '\n',
    );
  } catch {
    // Not fatal: the next launch uses the default size.
  }
}

// The saved bounds put on a display that is still there (else centred on the primary one), no larger than its work area.
function usableBounds(b) {
  const primary = screen.getPrimaryDisplay().workArea;
  const size = (area) => ({
    width: Math.min(Math.max(Math.round(b.width), 780), area.width),
    height: Math.min(Math.max(Math.round(b.height), 480), area.height),
  });
  const area = screen.getAllDisplays().find((d) => {
    const a = d.workArea;
    return (
      b.x + b.width - 100 > a.x &&
      b.x + 100 < a.x + a.width &&
      b.y + b.height - 100 > a.y &&
      b.y + 100 < a.y + a.height
    );
  })?.workArea;
  if (!area) return size(primary);
  return { x: Math.round(b.x), y: Math.round(b.y), ...size(area) };
}

function createMainWindow(url, { fullScreen = false } = {}) {
  const state = fullScreen ? null : readWindowState();
  const bounds = state ? usableBounds(state.bounds) : null;
  const wantFull = fullScreen || state?.fullScreen === true;
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    ...(bounds ?? {}),
    // Below 768px the page switches to the phone's layout, which is for phones.
    minWidth: 780,
    minHeight: 480,
    show: false,
    title: 'Shipline',
    // The page draws the top strip itself; the traffic lights sit inset in it.
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 18 },
    // macOS: the window is the sidebar's vibrancy material; the page paints the opaque main area itself (the onboarding window
    // stays opaque).
    ...(process.platform === 'darwin'
      ? { vibrancy: 'sidebar', visualEffectState: 'followWindow', backgroundColor: '#00000000' }
      : {}),
    webPreferences: windowPreferences(),
  });
  const w = win;
  hidingFromFullScreen = false;
  guardNavigation(w);
  let shown = false;
  const reveal = () => {
    if (shown || w.isDestroyed()) return;
    shown = true;
    w.show();
    if (wantFull) w.setFullScreen(true);
  };
  w.once('ready-to-show', reveal);
  setTimeout(reveal, 10_000).unref();
  w.webContents.on('did-finish-load', () => {
    if (!heldUpdate) return;
    w.webContents.send('desktop:update-available', heldUpdate);
    heldUpdate = null;
  });
  w.on('close', (event) => {
    saveWindowState();
    if (quitting) return;
    event.preventDefault();
    hideMain();
  });
  void w.loadURL(url);
  rebuildMenus();
}

// Closing the main window hides it (the app stays in the menu bar). A full-screen window leaves full-screen first: hiding it
// as it is would leave an empty black Space.
function hideMain() {
  if (!mainReady()) return;
  const w = win;
  if (!w.isFullScreen()) return w.hide();
  hidingFromFullScreen = true;
  w.once('leave-full-screen', () => {
    if (!w.isDestroyed()) w.hide();
  });
  w.setFullScreen(false);
}

function showWindow() {
  const target = mainReady()
    ? win
    : onboardingWin && !onboardingWin.isDestroyed()
      ? onboardingWin
      : null;
  if (!target) return;
  // Shown again, it stays as it is (not full-screen).
  if (target === win) hidingFromFullScreen = false;
  app.dock?.show();
  if (target.isMinimized()) target.restore();
  target.show();
  target.focus();
}

// ---------- opening folders ----------

const senderIsApp = (event) => {
  const url = event.senderFrame ? event.senderFrame.url : '';
  return isAppUrl(url);
};

function registerIpc() {
  ipcMain.handle(IPC_PICK, async (event) => {
    if (!senderIsApp(event)) return null;
    // A sheet on the window that asked (the onboarding window, or the main one).
    const options = { title: 'Open Folder', properties: ['openDirectory', 'createDirectory'] };
    const parent = BrowserWindow.fromWebContents(event.sender);
    const result = parent
      ? await dialog.showOpenDialog(parent, options)
      : await dialog.showOpenDialog(options);
    return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0];
  });
  ipcMain.on(IPC_SHOW, (event) => {
    if (senderIsApp(event)) showWindow();
  });
  // Sign-in links (GitHub's device page, Jira's authorize page): the page asks, only https is opened.
  ipcMain.handle(IPC_EXTERNAL, (event, url) => {
    if (!senderIsApp(event) || typeof url !== 'string') return;
    try {
      if (new URL(url).protocol === 'https:') void shell.openExternal(url);
    } catch {
      // Not a URL.
    }
  });
  // "Reveal in Finder" on a project card: the page names an absolute folder; true when it was shown, false when it is gone.
  ipcMain.handle(IPC_REVEAL, (event, dir) => {
    if (!senderIsApp(event) || typeof dir !== 'string' || !path.isAbsolute(dir)) return false;
    if (!existsSync(dir)) return false;
    shell.showItemInFolder(dir);
    return true;
  });
  // A chip of an attached file: opened in its default app when its type is a safe one, else shown in Finder. Only a file inside
  // <this app's data folder>/attachments/ (open-attachment.mjs). true when it was handled, false when the file is gone.
  ipcMain.handle(IPC_OPEN_ATTACHMENT, async (event, file) => {
    if (!senderIsApp(event)) return false;
    const decision = attachmentAction(file, process.env.SHIPLINE_HOME);
    if (decision.action === 'refuse') return false;
    if (decision.action === 'reveal') {
      shell.showItemInFolder(decision.file);
      return true;
    }
    return (await shell.openPath(decision.file)) === '';
  });
  // The first-run flow is finished: its window closes and the main window opens (full-screen) on the hash it names.
  ipcMain.on(IPC_ONBOARDING_DONE, (event, hash) => {
    if (!senderIsApp(event) || typeof hash !== 'string' || !FINISH_HASH.test(hash)) return;
    if (!onboardingWin || onboardingWin.isDestroyed() || event.sender !== onboardingWin.webContents)
      return;
    finishOnboarding(hash);
  });
  // The app's theme setting, so the vibrancy material follows it ('system' follows macOS).
  ipcMain.on(IPC_NATIVE_THEME, (event, mode) => {
    if (!senderIsApp(event)) return;
    if (mode === 'light' || mode === 'dark' || mode === 'system') nativeTheme.themeSource = mode;
  });
  ipcMain.handle(IPC_LOGIN_ITEM, (event, enabled) => {
    if (!senderIsApp(event)) return false;
    if (typeof enabled === 'boolean') app.setLoginItemSettings({ openAtLogin: enabled });
    return app.getLoginItemSettings().openAtLogin;
  });
}

// A folder from a menu: show the window and let the page open it (the page owns the open flow).
function openDir(dir) {
  if (!mainReady()) return; // nothing opens during the first-run flow
  showWindow();
  win.webContents.send(IPC_OPEN, { dir });
  setTimeout(rebuildMenus, 1500);
}

async function pickAndOpen() {
  if (!mainReady()) return;
  showWindow();
  const result = await dialog.showOpenDialog(win, {
    title: 'Open Folder',
    properties: ['openDirectory', 'createDirectory'],
  });
  if (!result.canceled && result.filePaths[0]) openDir(result.filePaths[0]);
}

// The repos used lately, most recent first: the registry (repos with Shipline committed) and the machine list, read on every
// menu build. A folder that is gone is left out.
function recentRepos(limit) {
  const items = new Map();
  const add = (id, root, at) => {
    if (!existsSync(root)) return;
    const prev = items.get(id);
    if (!prev || at > prev.at) items.set(id, { id, root, at });
  };
  try {
    for (const p of readRegistry().projects)
      if (!p.worktreeOf) add(p.id, p.root, Date.parse(p.addedAt) || 0);
    for (const r of readMachineRepos())
      if (!r.worktreeOf) add(r.id, r.root, Date.parse(r.lastOpenedAt || r.addedAt) || 0);
  } catch {
    // An unreadable list leaves the menu without recent repos.
  }
  return [...items.values()].sort((a, b) => b.at - a.at).slice(0, limit);
}

const recentItems = (limit) => {
  const repos = recentRepos(limit);
  return repos.length
    ? repos.map((r) => ({
        label: path.basename(r.root),
        sublabel: r.root,
        click: () => openDir(r.root),
      }))
    : [{ label: 'No recent repos', enabled: false }];
};

function rebuildMenus() {
  const template = [
    {
      label: app.name,
      submenu: [
        { role: 'about' },
        {
          label: 'Check for Updates…',
          click: () =>
            void checkForUpdate({ parent: win ?? onboardingWin }).then((update) => {
              if (update) openExternal(update.url);
            }),
        },
        { type: 'separator' },
        {
          label: 'Settings…',
          accelerator: 'CmdOrCtrl+,',
          enabled: mainReady(),
          click: () => {
            showWindow();
            if (win && !win.isDestroyed()) win.webContents.send(IPC_NAVIGATE, '#/settings');
          },
        },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'File',
      submenu: [
        {
          // A chat without a folder, from any page (even inside a project); the page makes it and opens it.
          label: 'New Chat',
          accelerator: 'CmdOrCtrl+N',
          enabled: mainReady(),
          click: () => {
            showWindow();
            if (win && !win.isDestroyed()) win.webContents.send(IPC_NEW_CHAT);
          },
        },
        {
          label: 'Open Folder…',
          accelerator: 'CmdOrCtrl+O',
          enabled: mainReady(),
          click: () => void pickAndOpen(),
        },
        {
          label: 'Open Recent',
          enabled: mainReady(),
          submenu: mainReady()
            ? recentItems(RECENT_MENU)
            : [{ label: 'No recent repos', enabled: false }],
        },
        { type: 'separator' },
        { role: 'close' },
      ],
    },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        ...(app.isPackaged ? [] : [{ role: 'toggleDevTools' }]),
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
  refreshTray();
}

// ---------- the menu-bar icon ----------

function trayImage() {
  const dir = app.isPackaged ? process.resourcesPath : path.join(here, '..', 'build');
  const image = nativeImage.createFromPath(path.join(dir, 'trayTemplate.png'));
  image.setTemplateImage(true);
  return image;
}

function createTray() {
  tray = new Tray(trayImage());
  tray.setToolTip('Shipline');
  refreshTray();
}

function refreshTray() {
  if (!tray) return;
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: 'Show Shipline', click: () => showWindow() },
      ...(mainReady()
        ? [
            { label: 'Open Folder…', click: () => void pickAndOpen() },
            { type: 'separator' },
            ...recentItems(RECENT_TRAY),
          ]
        : []),
      { type: 'separator' },
      { label: 'Quit Shipline', click: () => app.quit() },
    ]),
  );
}
