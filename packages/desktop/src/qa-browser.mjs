// QA mode: a hidden window of the app's own Chromium that the QA runner (`qa-run.mjs`) drives through playwright-core's
// `_electron.launch`. It is a separate instance: a temp userData folder, no server, no tray, no menu, no update check, no
// machine setup, and a window with no preload and no Node. Nothing of the app's own windows, data or tokens is reachable.
import { app, BrowserWindow } from 'electron';
import { mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

const PREFIX = 'shipline-qa-';
const STALE_MS = 60 * 60 * 1000;
const PARENT_CHECK_MS = 2000;

// Leftover folders of runs that were killed, older than an hour.
function cleanStale() {
  try {
    for (const name of readdirSync(os.tmpdir())) {
      if (!name.startsWith(PREFIX)) continue;
      const p = path.join(os.tmpdir(), name);
      try {
        if (Date.now() - statSync(p).mtimeMs > STALE_MS) rmSync(p, { recursive: true, force: true });
      } catch {
        /* another run's folder: leave it */
      }
    }
  } catch {
    /* no temp folder to read */
  }
}

cleanStale();
const userData = mkdtempSync(path.join(os.tmpdir(), PREFIX));
app.setPath('userData', userData);
app.setName('Shipline QA');
if (app.dock) app.dock.hide();

function parentGone() {
  const pid = Number(process.env.SHIPLINE_QA_PARENT);
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (e) {
    return e && e.code === 'ESRCH';
  }
}

app.on('window-all-closed', () => app.quit());
app.on('quit', () => {
  try {
    rmSync(userData, { recursive: true, force: true });
  } catch {
    /* removed with the stale cleanup later */
  }
});

app
  .whenReady()
  .then(() => {
    const win = new BrowserWindow({
      show: false,
      width: 1280,
      height: 800,
      paintWhenInitiallyHidden: true,
      webPreferences: {
        partition: `qa-${crypto.randomBytes(8).toString('hex')}`,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        backgroundThrottling: false,
      },
    });
    win.loadURL('about:blank');
    const timer = setInterval(() => {
      if (parentGone()) app.quit();
    }, PARENT_CHECK_MS);
    timer.unref();
  })
  .catch(() => app.quit());
