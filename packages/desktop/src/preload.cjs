// The window's bridge to the app (contextIsolation on, no Node in the page). IPC channels and nothing else:
//   desktop:pick-folder      (invoke)  the native folder dialog -> the folder, or null
//   desktop:show-window      (send)    show and focus the window
//   desktop:open-dir         (receive) the app's menus hand over a folder; the page runs its own open flow
//   desktop:navigate         (receive) the menu's Settings… hands over a hash
//   desktop:new-chat         (receive) the menu's New Chat (Cmd+N): the page starts a chat without a folder
//   desktop:update-available (receive) { version, url } of a newer release
//   desktop:open-external    (invoke)  open an https link in the browser
//   desktop:reveal-in-finder (invoke)  show an absolute folder in Finder -> true, or false when it is gone
//   desktop:open-attachment  (invoke)  open an attached file (a safe type) or show it in Finder -> true, or false when it is gone
//   desktop:login-item       (invoke)  read (no argument) or set "open at login"; answers the current value
//   desktop:native-theme     (send)    the app's theme setting ('light' | 'dark' | 'system'), for the window's vibrancy
//   desktop:onboarding-done  (send)    the first-run flow is finished: close its window, open the main one on this hash
const { contextBridge, ipcRenderer } = require('electron');

const versionArg = process.argv.find((a) => a.startsWith('--shipline-version='));

contextBridge.exposeInMainWorld('shiplineDesktop', {
  isDesktop: true,
  platform: process.platform,
  version: versionArg ? versionArg.slice('--shipline-version='.length) : '',
  pickFolder: () => ipcRenderer.invoke('desktop:pick-folder'),
  showWindow: () => ipcRenderer.send('desktop:show-window'),
  openExternal: (url) => ipcRenderer.invoke('desktop:open-external', url),
  revealInFinder: (dir) => ipcRenderer.invoke('desktop:reveal-in-finder', dir),
  openAttachment: (file) => ipcRenderer.invoke('desktop:open-attachment', file),
  getLoginItem: () => ipcRenderer.invoke('desktop:login-item'),
  setLoginItem: (enabled) => ipcRenderer.invoke('desktop:login-item', Boolean(enabled)),
  setNativeTheme: (mode) => ipcRenderer.send('desktop:native-theme', mode),
  finishOnboarding: (hash) => ipcRenderer.send('desktop:onboarding-done', hash),
  onNavigate: (cb) => {
    const handler = (_event, hash) => {
      if (typeof hash === 'string' && hash.startsWith('#/')) cb(hash);
    };
    ipcRenderer.on('desktop:navigate', handler);
    return () => ipcRenderer.removeListener('desktop:navigate', handler);
  },
  onNewChat: (cb) => {
    const handler = () => cb();
    ipcRenderer.on('desktop:new-chat', handler);
    return () => ipcRenderer.removeListener('desktop:new-chat', handler);
  },
  onUpdateAvailable: (cb) => {
    const handler = (_event, info) => {
      if (info && typeof info.version === 'string' && typeof info.url === 'string') cb(info);
    };
    ipcRenderer.on('desktop:update-available', handler);
    return () => ipcRenderer.removeListener('desktop:update-available', handler);
  },
  onOpenDir: (cb) => {
    const handler = (_event, payload) => {
      if (payload && typeof payload.dir === 'string') cb(payload.dir);
    };
    ipcRenderer.on('desktop:open-dir', handler);
    return () => ipcRenderer.removeListener('desktop:open-dir', handler);
  },
});
