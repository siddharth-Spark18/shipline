import { useSyncExternalStore } from 'react';

/**
 * The review panel's state: what it shows, how big it is, and the rules for opening it by itself. One panel per chat on
 * screen (the chat page resets it when the chat changes). The right card is the panel's compact size; opening an item
 * grows it into the expanded panel, and "full width" hides the chat.
 */

/** What the panel shows. Paths of `doc` items are absolute task-folder paths; the others are repo-relative. */
export type PanelItem =
  /** A task document: Markdown, a wireframes page (sandboxed iframe) or plain text. */
  | { kind: 'doc'; path: string; name: string }
  /** The Changes diff: the list of changed files and one file's diff (`path`, else the first file). */
  | { kind: 'changes'; path?: string }
  /** Any file of the repo; on its diff when it changed (a File / Diff switch). */
  | { kind: 'file'; path: string; line?: number }
  /** An image at full size: a data: URL (an attachment) or a raw file URL. */
  | { kind: 'image'; src: string; name: string };

export type PanelSize = 'compact' | 'expanded' | 'full';

export interface PanelState {
  size: PanelSize;
  item: PanelItem | null;
  /** "Plan ready: view": an item that came up while you were using the panel on another one. */
  pill: { label: string; item: PanelItem } | null;
  /** Said once through a polite live region ("Plan ready to review"). */
  announcement: { text: string; nonce: number } | null;
}

export const WIDTH_KEY = 'shipline.panel.width';
export const MIN_WIDTH = 35;
export const MAX_WIDTH = 75;
export const DEFAULT_WIDTH = 55;
/** Auto-open leaves a panel you used in the last 30 s alone (a pill appears instead). */
export const BUSY_MS = 30_000;

/** A stable key of an item, for "closed for this item" and for comparing. */
export function itemKey(item: PanelItem): string {
  switch (item.kind) {
    case 'doc':
      return `doc:${item.path}`;
    case 'changes':
      return 'changes';
    case 'file':
      return `file:${item.path}`;
    case 'image':
      return `image:${item.name}`;
  }
}

/** Files a task's documents are told apart by. */
export const isMarkdown = (path: string) => /\.(md|markdown)$/i.test(path);
export const isHtml = (path: string) => /\.html?$/i.test(path);
export const isImagePath = (path: string) => /\.(png|jpe?g|gif|webp|svg)$/i.test(path);

const clampWidth = (n: number) => Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.round(n)));

function readWidth(): number {
  try {
    const n = Number(localStorage.getItem(WIDTH_KEY));
    return Number.isFinite(n) && n > 0 ? clampWidth(n) : DEFAULT_WIDTH;
  } catch {
    return DEFAULT_WIDTH;
  }
}

const INITIAL: PanelState = { size: 'compact', item: null, pill: null, announcement: null };

let state: PanelState = INITIAL;
let width = readWidth();
let lastInteraction = 0;
let nonce = 0;
/** Items the user closed: auto-open doesn't bring them back (until the chat changes). */
let closed = new Set<string>();
const listeners = new Set<() => void>();

function set(next: Partial<PanelState>) {
  state = { ...state, ...next };
  listeners.forEach((fn) => fn());
}

function setWidth(pct: number) {
  width = clampWidth(pct);
  try {
    localStorage.setItem(WIDTH_KEY, String(width));
  } catch {
    // Private mode: the width lasts until the page is reloaded.
  }
  listeners.forEach((fn) => fn());
}

export const reviewPanel = {
  get: () => state,
  getWidth: () => width,
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },

  /** A new chat is on screen: nothing is open and nothing is remembered as closed. */
  reset() {
    closed = new Set();
    lastInteraction = 0;
    state = INITIAL;
    listeners.forEach((fn) => fn());
  },

  /** The user opens something (a click or a key): the panel expands onto it. */
  open(item: PanelItem) {
    lastInteraction = Date.now();
    closed.delete(itemKey(item));
    set({ item, pill: null, size: state.size === 'full' ? 'full' : 'expanded' });
  },

  /**
   * Something wants review (a plan question, "ready to commit", verification.md, wireframes.html). Never moves keyboard
   * focus. Not reopened for an item you closed; not switched away from an item you used in the last 30 s (a pill is shown).
   */
  autoOpen(item: PanelItem, label: string) {
    if (closed.has(itemKey(item))) return;
    const announcement = { text: label, nonce: ++nonce };
    if (state.size === 'compact' || !state.item) {
      set({ item, pill: null, size: state.size === 'full' ? 'full' : 'expanded', announcement });
      return;
    }
    if (state.item && itemKey(state.item) === itemKey(item)) return;
    if (Date.now() - lastInteraction > BUSY_MS) set({ item, pill: null, announcement });
    else set({ pill: { label, item }, announcement });
  },

  /** The pill was used. */
  openPill() {
    if (state.pill) reviewPanel.open(state.pill.item);
  },

  /** Marks the panel as in use (a click, a key or a scroll inside it). */
  touch() {
    lastInteraction = Date.now();
  },

  setSize(size: PanelSize) {
    set({ size });
  },

  /** A tab's own list instead of an item (the panel stays as big as it is). */
  clearItem() {
    set({ item: null });
  },

  /** Back: the expanded panel returns to the compact card. */
  back() {
    set({ size: 'compact', item: null, pill: null });
  },

  /** Close: the panel goes away and the item it showed is not auto-opened again. */
  close() {
    if (state.item) closed.add(itemKey(state.item));
    if (state.pill) closed.add(itemKey(state.pill.item));
    set({ size: 'compact', item: null, pill: null });
  },

  /** Esc: full width goes to expanded, expanded goes to compact. Returns false when there was nothing to collapse. */
  collapse(): boolean {
    if (state.size === 'full') {
      set({ size: 'expanded' });
      return true;
    }
    if (state.size === 'expanded') {
      reviewPanel.back();
      return true;
    }
    return false;
  },

  setWidth,
  /** Arrow keys on the handle, in percent of the window. */
  nudgeWidth(delta: number) {
    setWidth(width + delta);
  },
};

/** The panel's state, re-rendered when it changes. */
export function useReviewPanel(): PanelState & { width: number } {
  const s = useSyncExternalStore(reviewPanel.subscribe, reviewPanel.get);
  const w = useSyncExternalStore(reviewPanel.subscribe, reviewPanel.getWidth);
  return { ...s, width: w };
}

/** Shortens a path for display: the last two segments. */
export function shortPath(path: string): string {
  const parts = path.split('/').filter(Boolean);
  return parts.slice(-2).join('/');
}

/**
 * A file path inside the repo, as the file route takes it, from the text of an inline code span or a tool call's
 * argument. Absolute paths under `root` are made relative; anything else (a URL, a path outside, a bare word) is null.
 */
export function repoRelativePath(text: string, root: string | null | undefined): string | null {
  const t = text.trim().replace(/^["'`]|["'`]$/g, '');
  if (!t || t.length > 300 || /\s/.test(t) || /^[a-z][a-z0-9+.-]*:\/\//i.test(t)) return null;
  const clean = t.replace(/[:#]\d+(?:[:#-]\d+)*$/, '').replace(/\\/g, '/');
  if (clean.startsWith('/')) {
    if (!root) return null;
    const base = root.replace(/\\/g, '/').replace(/\/+$/, '');
    if (!clean.startsWith(`${base}/`)) return null;
    return clean.slice(base.length + 1) || null;
  }
  const rel = clean.replace(/^\.\//, '');
  if (rel.startsWith('../') || rel === '..' || !/[./]/.test(rel)) return null;
  // A path has a file name with an extension, or a folder part: `src/app.tsx`, `README.md`, not `e.g.` or `v1.2`.
  if (!/(^|\/)[\w@.-]+\.[A-Za-z0-9]{1,8}$/.test(rel) || /^\d+(\.\d+)+$/.test(rel)) return null;
  return rel;
}
