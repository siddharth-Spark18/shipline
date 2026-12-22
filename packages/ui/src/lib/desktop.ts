import { useSyncExternalStore } from 'react';

/**
 * The desktop app's bridge (`window.shiplineDesktop`, set by the app's preload script). It is absent in a browser, so every
 * desktop-only control checks `desktop()` first. The renderer owns the "open a folder" flow: the native picker and the app's
 * menus only hand it a folder (`onOpenDir`).
 */
export interface ShiplineDesktop {
  isDesktop: true;
  version: string;
  /** `process.platform` (`darwin` on a Mac); the vibrancy styling needs `darwin`. */
  platform: string;
  /** The native folder dialog: the chosen folder, or null when cancelled. */
  pickFolder: () => Promise<string | null>;
  /** Shows and focuses the app's window (a notification was clicked). */
  showWindow: () => void;
  /** The app's menus (Open Folder, Open Recent, the menu-bar icon) hand over a folder to open. Returns the unsubscribe. */
  onOpenDir: (cb: (dir: string) => void) => () => void;
  /** App menu > Settings… (Cmd+,) and the like: navigate to this hash (for example `#/settings`). Returns the unsubscribe. */
  onNavigate: (cb: (hash: string) => void) => () => void;
  /** App menu > New Chat (Cmd+N): start a chat without a folder, from any page. Returns the unsubscribe. */
  onNewChat: (cb: () => void) => () => void;
  /** A newer release exists (the update check): its version and the .dmg download URL. Returns the unsubscribe. */
  onUpdateAvailable: (cb: (update: { version: string; url: string }) => void) => () => void;
  /** Opens an https URL in the default browser (main refuses anything else). */
  openExternal: (url: string) => Promise<void>;
  /** Shows an absolute folder in Finder: true when it was shown, false when the folder is gone (main checks the path). */
  revealInFinder: (path: string) => Promise<boolean>;
  /**
   * Opens an attached file (a chip in a message): in its default app when its type is a safe one, else shown in Finder.
   * True when it was handled, false when the file is gone (main checks the path is inside the app's attachments folder).
   */
  openAttachment: (path: string) => Promise<boolean>;
  /** "Open at login". */
  getLoginItem: () => Promise<boolean>;
  setLoginItem: (on: boolean) => Promise<boolean>;
  /** The app's theme setting (never the resolved one), so the window's vibrancy follows it; `system` follows macOS. */
  setNativeTheme: (mode: 'light' | 'dark' | 'system') => void;
  /** The first-run flow is done: its small window closes and the main window opens (full-screen) on this hash (`#/new`...). */
  finishOnboarding: (hash: string) => void;
}

declare global {
  interface Window {
    shiplineDesktop?: ShiplineDesktop;
  }
}

/** The bridge, or null in a browser. */
export function desktop(): ShiplineDesktop | null {
  const d = typeof window === 'undefined' ? undefined : window.shiplineDesktop;
  return d && d.isDesktop === true ? d : null;
}

export const isDesktop = (): boolean => desktop() !== null;

// Whether the server this page talks to runs inside the desktop app (GET /api/app-info, the `app-info` event). A phone
// paired to the app has no bridge, so it learns this from the server; until it does it reads as the CLI's browser UI.
let serverIsApp = false;
const appListeners = new Set<() => void>();

/** Called with what `app-info` says. */
export function setServerIsApp(value: boolean): void {
  if (value === serverIsApp) return;
  serverIsApp = value;
  appListeners.forEach((fn) => fn());
}

/**
 * True in the desktop app and in a browser or phone paired to it: every "in the app" wording and behaviour rule uses this.
 * Only actions that need the bridge (folder picker, Reveal in Finder, vibrancy, login item) check `isDesktop()`.
 */
export const isApp = (): boolean => isDesktop() || serverIsApp;

const subscribeApp = (fn: () => void) => {
  appListeners.add(fn);
  return () => appListeners.delete(fn);
};

/** `isApp()` for a component: it renders again when a phone's first `app-info` arrives. */
export const useIsApp = (): boolean => useSyncExternalStore(subscribeApp, isApp, () => false);

let pickAndOpen: (() => Promise<unknown>) | null = null;

/** The app shell registers its "pick a folder and open it" flow here, so any page can offer an Open Folder… button. */
export function registerOpenFolder(fn: () => Promise<unknown>): () => void {
  pickAndOpen = fn;
  return () => {
    if (pickAndOpen === fn) pickAndOpen = null;
  };
}

/** The native folder picker, then the same open flow as the sidebar's Open Folder… (the desktop app only). */
export const openFolderFromPicker = (): Promise<unknown> =>
  pickAndOpen ? pickAndOpen() : Promise.resolve();
