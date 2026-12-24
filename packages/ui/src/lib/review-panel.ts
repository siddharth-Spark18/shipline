import { useSyncExternalStore } from 'react';

/**
 * The side panel's state: its open tabs and the selected one, how big it is, and the rules for opening things by itself.
 * One panel per chat on screen (the chat page enters a chat and the open tabs are remembered per chat). The right card is
 * the panel's compact size and always shows the Overview list; opening an item grows it into the expanded panel, where the
 * Overview is the first tab and every item opens as its own closable tab. "Full width" hides the chat.
 */

/** What a tab shows. Paths of `doc` items are absolute task-folder paths; the others are repo-relative. */
export type PanelItem =
  /** The Changes diff: the list of changed files and one file's diff (`path`, else the first file). */
  | { kind: 'changes'; path?: string }
  /** The tree of the chat's checkout. */
  | { kind: 'files' }
  /** Any file of the repo; on its diff when it changed (a File / Diff switch). `line` is ignored. */
  | { kind: 'file'; path: string; line?: number }
  /** The chat's dev server. */
  | { kind: 'preview' }
  /** A task document: Markdown, a wireframes page (sandboxed iframe) or plain text. */
  | { kind: 'doc'; path: string; name: string }
  /** An image at full size: a data: URL (an attachment) or a raw file URL. */
  | { kind: 'image'; src: string; name: string }
  /** A subagent's work, read-only and live. */
  | { kind: 'agent'; agentId: string }
  /** A background command's output, watch only. */
  | { kind: 'background'; taskId: string }
  /** A QA run's live view, watch only (Mac app). `taskId` is the task folder's name. */
  | { kind: 'qa'; taskId: string }
  /** A task's test cases with their results. `taskId` is the task folder's name. */
  | { kind: 'cases'; taskId: string };

/** The panel's tabs are its items. */
export type PanelTab = PanelItem;

export type PanelSize = 'compact' | 'expanded' | 'full';

/** The selected "tab" that is the Overview list (always first, never closable). */
export const OVERVIEW = 'overview';

export interface PanelState {
  size: PanelSize;
  /** The open tabs, in order (the Overview is not in the list). */
  tabs: PanelItem[];
  /** The key of the selected tab, or OVERVIEW. */
  selected: string;
  /** The selected tab's item, or null on the Overview. */
  item: PanelItem | null;
  /** "Plan ready: view": an item that came up while you were using the panel on another one, or while it was hidden. */
  pill: { label: string; item: PanelItem } | null;
  /** Said once through a polite live region ("Plan ready to review"). */
  announcement: { text: string; nonce: number } | null;
  /** Keys of auto-opened items you haven't looked at yet: their Overview rows get a dot. */
  attention: string[];
}

export const WIDTH_KEY = 'shipline.panel.width';
export const MIN_WIDTH = 35;
export const MAX_WIDTH = 75;
export const DEFAULT_WIDTH = 55;
/** Auto-open leaves a panel you used in the last 30 s alone (a pill appears instead). */
export const BUSY_MS = 30_000;
/** Per-chat tabs are saved under `${TABS_PREFIX}<repoId>.<chatId>`; only the most recently used chats are kept. */
export const TABS_PREFIX = 'shipline.panel.tabs.';
export const TABS_INDEX_KEY = 'shipline.panel.tabs.index';
export const MAX_REMEMBERED_CHATS = 30;

/** A stable key of an item (its kind plus its id or path), for tabs, "closed for this item" and comparing. */
export function itemKey(item: PanelItem): string {
  switch (item.kind) {
    case 'changes':
    case 'files':
    case 'preview':
      return item.kind;
    case 'file':
      return `file:${item.path}`;
    case 'doc':
      return `doc:${item.path}`;
    case 'image':
      return `image:${item.name}`;
    case 'agent':
      return `agent:${item.agentId}`;
    case 'background':
      return `background:${item.taskId}`;
    case 'qa':
      return `qa:${item.taskId}`;
    case 'cases':
      return `cases:${item.taskId}`;
  }
}

/** Files a task's documents are told apart by. */
export const isMarkdown = (path: string) => /\.(md|markdown)$/i.test(path);
export const isHtml = (path: string) => /\.html?$/i.test(path);
export const isImagePath = (path: string) => /\.(png|jpe?g|gif|webp|svg)$/i.test(path);

/**
 * Whether the compact Overview card shows by default beside the chat (wide windows): every repo chat. A chat without a folder
 * only once it has a subagent, since the card has nothing else for it.
 */
export const cardDefaultOpen = (opts: { folderless: boolean; agents: number }): boolean =>
  !opts.folderless || opts.agents > 0;

const clampWidth = (n: number) => Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, Math.round(n)));

function readWidth(): number {
  try {
    const n = Number(localStorage.getItem(WIDTH_KEY));
    return Number.isFinite(n) && n > 0 ? clampWidth(n) : DEFAULT_WIDTH;
  } catch {
    return DEFAULT_WIDTH;
  }
}

const INITIAL: PanelState = {
  size: 'compact',
  tabs: [],
  selected: OVERVIEW,
  item: null,
  pill: null,
  announcement: null,
  attention: [],
};

let state: PanelState = INITIAL;
let width = readWidth();
let lastInteraction = 0;
let nonce = 0;
/** Items the user closed: auto-open doesn't bring them back (until the chat changes). */
let closed = new Set<string>();
/** The chat whose tabs are saved (`<repoId>.<chatId>`), or null: nothing is remembered. */
let chatKey: string | null = null;
/** The panel is hidden (the chat page says so): auto-open only shows the pill. */
let hidden = false;
/** The phone's sheet: one item at a time, nothing remembered, auto-open only shows the pill. */
let phone = false;
const listeners = new Set<() => void>();

const isItem = (v: unknown): v is PanelItem => {
  if (!v || typeof v !== 'object') return false;
  const r = v as Record<string, unknown>;
  const str = (k: string) => typeof r[k] === 'string' && (r[k] as string).length > 0;
  switch (r.kind) {
    case 'files':
    case 'preview':
      return true;
    case 'changes':
      return r.path === undefined || typeof r.path === 'string';
    case 'file':
      return str('path');
    case 'doc':
      return str('path') && str('name');
    case 'agent':
      return str('agentId');
    case 'background':
    case 'qa':
    case 'cases':
      return str('taskId');
    default:
      // Images (a data: URL can be huge) are not remembered. A saved `task` tab (4.0) is dropped too: the task block is at the
      // top of the Overview now, so its tab comes back as the Overview, not as an "item gone" tab.
      return false;
  }
};

function readIndex(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(TABS_INDEX_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

function save() {
  if (!chatKey || phone) return;
  try {
    const index = readIndex().filter((k) => k !== chatKey);
    if (state.tabs.length === 0 && state.size === 'compact') {
      localStorage.removeItem(TABS_PREFIX + chatKey);
      localStorage.setItem(TABS_INDEX_KEY, JSON.stringify(index));
      return;
    }
    index.unshift(chatKey);
    for (const old of index.splice(MAX_REMEMBERED_CHATS))
      localStorage.removeItem(TABS_PREFIX + old);
    localStorage.setItem(TABS_INDEX_KEY, JSON.stringify(index));
    localStorage.setItem(
      TABS_PREFIX + chatKey,
      JSON.stringify({
        tabs: state.tabs.filter((t) => t.kind !== 'image'),
        selected: state.selected,
        size: state.size,
      }),
    );
  } catch {
    // Private mode or a full store: the tabs last until the page is reloaded.
  }
}

function load(key: string): Partial<PanelState> {
  try {
    const v = JSON.parse(localStorage.getItem(TABS_PREFIX + key) ?? 'null') as {
      tabs?: unknown;
      selected?: unknown;
      size?: unknown;
    } | null;
    if (!v || !Array.isArray(v.tabs)) return {};
    const tabs = v.tabs.filter(isItem);
    const keys = tabs.map(itemKey);
    const selected =
      typeof v.selected === 'string' && keys.includes(v.selected) ? v.selected : OVERVIEW;
    const size: PanelSize = v.size === 'expanded' || v.size === 'full' ? v.size : 'compact';
    return { tabs, selected, size: tabs.length === 0 ? 'compact' : size };
  } catch {
    return {};
  }
}

const withItem = (s: PanelState): PanelState => ({
  ...s,
  item: s.tabs.find((t) => itemKey(t) === s.selected) ?? null,
});

function set(next: Partial<PanelState>) {
  state = withItem({ ...state, ...next });
  save();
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

/** The tab list with `item` added (a tab of the same key gets the new data, e.g. Changes on another file). */
function withTab(tabs: PanelItem[], item: PanelItem): PanelItem[] {
  const key = itemKey(item);
  const at = tabs.findIndex((t) => itemKey(t) === key);
  if (at < 0) return [...tabs, item];
  const next = [...tabs];
  next[at] = item;
  return next;
}

export const reviewPanel = {
  get: () => state,
  getWidth: () => width,
  subscribe(fn: () => void) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },

  /** Nothing is open, nothing is remembered and nothing counts as "closed by you" (no chat is on screen). */
  reset() {
    closed = new Set();
    lastInteraction = 0;
    chatKey = null;
    state = INITIAL;
    listeners.forEach((fn) => fn());
  },

  /** A chat comes on screen: its remembered tabs come back (not on a phone). */
  enter(repoId: string | null, chatId: string) {
    closed = new Set();
    lastInteraction = 0;
    chatKey = `${repoId ?? '-'}.${chatId}`;
    changesScopeStore.set('all');
    state = withItem({ ...INITIAL, ...(phone ? {} : load(chatKey)) });
    save();
    listeners.forEach((fn) => fn());
  },

  /** The chat page says whether the panel is hidden (then auto-open only shows the pill) and whether this is a phone. */
  configure(opts: { hidden: boolean; phone: boolean }) {
    hidden = opts.hidden;
    if (phone !== opts.phone) {
      phone = opts.phone;
      if (phone && (state.tabs.length > 1 || state.selected === OVERVIEW))
        set({ tabs: state.item ? [state.item] : [], size: state.item ? 'expanded' : 'compact' });
    }
  },

  /** The user opens something (a click or a key): its tab is added or selected and the panel expands onto it. */
  open(item: PanelItem) {
    lastInteraction = Date.now();
    const key = itemKey(item);
    closed.delete(key);
    set({
      tabs: phone ? [item] : withTab(state.tabs, item),
      selected: key,
      pill: state.pill && itemKey(state.pill.item) === key ? null : state.pill,
      attention: state.attention.filter((k) => k !== key),
      size: state.size === 'full' ? 'full' : 'expanded',
    });
  },

  /** Selects an open tab, or the Overview. */
  select(key: string) {
    lastInteraction = Date.now();
    if (key !== OVERVIEW && !state.tabs.some((t) => itemKey(t) === key)) return;
    set({
      selected: key,
      attention: state.attention.filter((k) => k !== key),
      size: state.size === 'compact' && !phone ? 'expanded' : state.size,
    });
  },

  /** Closes a tab: the one to its left is selected, or the Overview. It isn't auto-opened again in this chat. */
  closeTab(key: string) {
    lastInteraction = Date.now();
    const at = state.tabs.findIndex((t) => itemKey(t) === key);
    if (at < 0) return;
    closed.add(key);
    const tabs = state.tabs.filter((_, i) => i !== at);
    const selected =
      state.selected !== key ? state.selected : at > 0 ? itemKey(tabs[at - 1]) : OVERVIEW;
    set({
      tabs,
      selected,
      pill: state.pill && itemKey(state.pill.item) === key ? null : state.pill,
    });
  },

  /**
   * Something wants review (a plan question, "ready to commit", verification.md, wireframes.html, a dev server). Never
   * moves keyboard focus. Not reopened for an item you closed; not switched away from what you used in the last 30 s, and
   * not opened at all while the panel is hidden or on a phone (a pill is shown instead).
   */
  autoOpen(item: PanelItem, label: string) {
    const key = itemKey(item);
    if (closed.has(key)) return;
    const announcement = { text: label, nonce: ++nonce };
    const attention = state.attention.includes(key) ? state.attention : [...state.attention, key];
    if (hidden || phone) {
      set({ pill: { label, item }, announcement, attention });
      return;
    }
    const opened = state.tabs.some((t) => itemKey(t) === key);
    if (state.size !== 'compact' && state.selected === key) return;
    if (state.size === 'compact' || Date.now() - lastInteraction > BUSY_MS) {
      set({
        tabs: withTab(state.tabs, item),
        selected: key,
        pill: null,
        size: state.size === 'full' ? 'full' : 'expanded',
        announcement,
        attention: state.attention.filter((k) => k !== key),
      });
      return;
    }
    set({
      pill: { label, item },
      announcement,
      attention: opened ? state.attention : attention,
    });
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

  /** Back: the expanded panel returns to the compact card (its tabs stay), or the phone's item to the Overview. */
  back() {
    set({
      size: phone ? state.size : 'compact',
      selected: phone ? OVERVIEW : state.selected,
      pill: null,
    });
  },

  /** The phone's sheet closes: nothing stays selected. */
  close() {
    set({ size: 'compact', selected: OVERVIEW, pill: null, ...(phone ? { tabs: [] } : {}) });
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

/** Which list the Changes view shows when the branch has one: everything since the base, or only the uncommitted files. */
export type ChangesScope = 'all' | 'uncommitted';
let changesScope: ChangesScope = 'all';
const scopeListeners = new Set<() => void>();
/** The Changes view's scope, kept while the app runs (a new chat starts on "all"). */
export const changesScopeStore = {
  get: () => changesScope,
  set(next: ChangesScope) {
    if (next === changesScope) return;
    changesScope = next;
    scopeListeners.forEach((fn) => fn());
  },
  subscribe(fn: () => void) {
    scopeListeners.add(fn);
    return () => scopeListeners.delete(fn);
  },
};
export function useChangesScope(): ChangesScope {
  return useSyncExternalStore(changesScopeStore.subscribe, changesScopeStore.get);
}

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
