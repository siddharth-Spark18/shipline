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
  session,
  shell,
  Tray,
  utilityProcess,
} from 'electron';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { materializeMachineSetup, readMachineRepos } from '@forgeyard/shipline/src/machine.mjs';
import { readRegistry } from '@forgeyard/shipline/src/registry.mjs';
import { serverLogFile } from '@forgeyard/shipline/src/ui/log.mjs';
import { readServerRecord, serverFile } from '@forgeyard/shipline/src/ui/server-record.mjs';
import { loginPath } from './login-path.mjs';
import { checkForUpdate, startUpdateChecks } from './update-check.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

const IPC_PICK = 'desktop:pick-folder';
const IPC_SHOW = 'desktop:show-window';
const IPC_OPEN = 'desktop:open-dir';
const IPC_NAVIGATE = 'desktop:navigate';
const IPC_NEW_CHAT = 'desktop:new-chat';
const IPC_EXTERNAL = 'desktop:open-external';
const IPC_LOGIN_ITEM = 'desktop:login-item';
const RECENT_MENU = 10;
const RECENT_TRAY = 5;
const STOP_WAIT_MS = 12_000;

app.setName('Shipline');

let win = null;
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
  createWindow(target.url);
  createTray();
  rebuildMenus();
  startUpdateChecks((info) => {
    if (win && !win.isDestroyed()) win.webContents.send('desktop:update-available', info);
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
    });
    child.on('exit', (code) => {
      if (!ready)
        reject(new Error(reason || `The server stopped (exit ${code}) before it started.`));
      else void onServerExit(child, code);
    });
  });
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
  if (!win || win.isDestroyed()) return 0;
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

function loadApp(url) {
  appOrigin = new URL(url).origin;
  if (!win || win.isDestroyed()) return createWindow(url);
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

function createWindow(url) {
  appOrigin = new URL(url).origin;
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 720,
    minHeight: 480,
    title: 'Shipline',
    // The page draws the top strip itself; the traffic lights sit inset in it.
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 16, y: 18 },
    webPreferences: {
      preload: path.join(here, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      // The window is only hidden when closed: its page keeps receiving events and showing notifications.
      backgroundThrottling: false,
      additionalArguments: [`--shipline-version=${app.getVersion()}`],
    },
  });
  win.webContents.setWindowOpenHandler(({ url: target }) => {
    openExternal(target);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (event, target) => {
    if (isAppUrl(target)) return;
    event.preventDefault();
    openExternal(target);
  });
  win.on('close', (event) => {
    if (quitting) return;
    event.preventDefault();
    win.hide();
  });
  win.on('focus', () => rebuildMenus());
  void win.loadURL(url);
}

function showWindow() {
  if (!win || win.isDestroyed()) return;
  app.dock?.show();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// ---------- opening folders ----------

const senderIsApp = (event) => {
  const url = event.senderFrame ? event.senderFrame.url : '';
  return isAppUrl(url);
};

function registerIpc() {
  ipcMain.handle(IPC_PICK, async (event) => {
    if (!senderIsApp(event)) return null;
    const result = await dialog.showOpenDialog(win, {
      title: 'Open Folder',
      properties: ['openDirectory', 'createDirectory'],
    });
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
  ipcMain.handle(IPC_LOGIN_ITEM, (event, enabled) => {
    if (!senderIsApp(event)) return false;
    if (typeof enabled === 'boolean') app.setLoginItemSettings({ openAtLogin: enabled });
    return app.getLoginItemSettings().openAtLogin;
  });
}

// A folder from a menu: show the window and let the page open it (the page owns the open flow).
function openDir(dir) {
  showWindow();
  if (win && !win.isDestroyed()) win.webContents.send(IPC_OPEN, { dir });
  setTimeout(rebuildMenus, 1500);
}

async function pickAndOpen() {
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
            void checkForUpdate({ parent: win }).then((update) => {
              if (update) openExternal(update.url);
            }),
        },
        { type: 'separator' },
        {
          label: 'Settings…',
          accelerator: 'CmdOrCtrl+,',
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
          click: () => {
            showWindow();
            if (win && !win.isDestroyed()) win.webContents.send(IPC_NEW_CHAT);
          },
        },
        { label: 'Open Folder…', accelerator: 'CmdOrCtrl+O', click: () => void pickAndOpen() },
        { label: 'Open Recent', submenu: recentItems(RECENT_MENU) },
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
      { label: 'Open Folder…', click: () => void pickAndOpen() },
      { type: 'separator' },
      ...recentItems(RECENT_TRAY),
      { type: 'separator' },
      { label: 'Quit Shipline', click: () => app.quit() },
    ]),
  );
}
