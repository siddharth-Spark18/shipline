/**
 * The desktop app's bridge (`window.shiplineDesktop`, set by the app's preload script). It is absent in a browser, so every
 * desktop-only control checks `desktop()` first. The renderer owns the "open a folder" flow: the native picker and the app's
 * menus only hand it a folder (`onOpenDir`).
 */
export interface ShiplineDesktop {
  isDesktop: true;
  version: string;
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
  /** "Open at login". */
  getLoginItem: () => Promise<boolean>;
  setLoginItem: (on: boolean) => Promise<boolean>;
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

let pickAndOpen: (() => Promise<void>) | null = null;

/** The app shell registers its "pick a folder and open it" flow here, so any page can offer an Open Folder… button. */
export function registerOpenFolder(fn: () => Promise<void>): () => void {
  pickAndOpen = fn;
  return () => {
    if (pickAndOpen === fn) pickAndOpen = null;
  };
}

/** The native folder picker, then the same open flow as the sidebar's Open Folder… (the desktop app only). */
export const openFolderFromPicker = (): Promise<void> =>
  pickAndOpen ? pickAndOpen() : Promise.resolve();
