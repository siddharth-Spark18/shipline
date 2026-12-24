import { useSyncExternalStore } from 'react';

/** The Overview's lists that fold. One is open at a time, so the panel stays short. */
export type PanelSection = 'agents' | 'background' | 'docs';

interface Open {
  /** The open list, or null when all are folded (the start). */
  section: PanelSection | null;
  /** The task block shows its steps. */
  task: boolean;
}

const KEY = 'shipline.panel.open';
const SECTIONS: PanelSection[] = ['agents', 'background', 'docs'];

function read(): Open {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Open> | null;
    return {
      section: SECTIONS.find((s) => s === raw?.section) ?? null,
      task: raw?.task !== false,
    };
  } catch {
    return { section: null, task: true };
  }
}

let state = read();
const listeners = new Set<() => void>();

function set(patch: Partial<Open>) {
  state = { ...state, ...patch };
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    // Not remembered: it still works until the page is reloaded.
  }
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const panelSections = {
  /** Opens a list and folds the others, or folds it when it is open. */
  toggle: (section: PanelSection) => set({ section: state.section === section ? null : section }),
  setTask: (task: boolean) => set({ task }),
};

/** What is open in the Overview, the same in every chat and remembered in this browser. */
export const usePanelSections = (): Open => useSyncExternalStore(subscribe, () => state);
