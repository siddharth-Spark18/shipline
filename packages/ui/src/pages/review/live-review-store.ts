import { useSyncExternalStore } from 'react';
import { subscribeLiveReview } from '@/lib/events';
import type { ChatEntry, LiveReviewData, LiveReviewEvent } from '@/lib/types';
import { foldLive, type SyncReason } from '@/pages/chat/chat-store';

/**
 * Live state of one review conversation. Immutable: every change makes a new object. It carries the fields the chat store's
 * `foldLive` reads (`loaded`, `epoch`, `version`, `entries`), so the chat's own folding rules apply to the answer as it
 * streams in.
 */
export interface LiveReviewState {
  /** True once the page's data has been applied: only then can events be folded in. */
  loaded: boolean;
  epoch?: string;
  version: number;
  entries: ChatEntry[];
  /** A question is being answered. */
  busy: boolean;
  /** The review's cost so far (API-equivalent), as the server last reported it. */
  costUsd: number | null;
}

const EMPTY: LiveReviewState = {
  loaded: false,
  version: 0,
  entries: [],
  busy: false,
  costUsd: null,
};

// SSE `live-review` events are streams, not cache entries, and the page unmounts when you leave it. So they are folded here, at
// module level (by review key), and the page reads them back.
const states = new Map<string, LiveReviewState>();
const listeners = new Set<() => void>();

type SyncListener = (key: string, reason: SyncReason) => void;
const syncListeners = new Set<SyncListener>();

/** Told when an event cannot be folded in (`gap`: a version was skipped; `epoch`: the log was rebuilt or restarted): load the page again. */
export function subscribeLiveReviewSync(listener: SyncListener): () => void {
  syncListeners.add(listener);
  return () => syncListeners.delete(listener);
}

function update(key: string, fn: (s: LiveReviewState) => Partial<LiveReviewState>) {
  const cur = states.get(key) ?? EMPTY;
  states.set(key, { ...cur, ...fn(cur) });
  listeners.forEach((l) => l());
}

function ingest(e: LiveReviewEvent) {
  let sync: SyncReason | undefined;
  update(e.key, (s) => {
    const patch: Partial<LiveReviewState> = { busy: e.busy };
    if (e.costUsd !== undefined) patch.costUsd = e.costUsd;
    if (!s.loaded || s.epoch === undefined) return patch; // the page load will have the entries
    if (e.entries.length === 0) {
      // A restarted review has no entries but a new epoch.
      if (e.epoch !== s.epoch) sync = 'epoch';
      return patch;
    }
    const r = foldLive(s, e.epoch, e.entries);
    sync = r.sync;
    return {
      ...patch,
      ...(r.patch.entries ? { entries: r.patch.entries, version: r.patch.version } : {}),
    };
  });
  if (sync) {
    const reason = sync;
    syncListeners.forEach((fn) => fn(e.key, reason));
  }
}

subscribeLiveReview(ingest);

export const liveReviewStore = {
  get: (key: string): LiveReviewState => states.get(key) ?? EMPTY,

  /**
   * Applies a freshly fetched page (GET /api/live-review). In the same epoch a page older than what events already delivered
   * is ignored; another epoch replaces everything.
   */
  load(key: string, d: LiveReviewData) {
    update(key, (s) => {
      if (s.loaded && s.epoch === d.review.epoch && d.review.version < s.version) return {};
      return {
        loaded: true,
        epoch: d.review.epoch,
        version: d.review.version,
        entries: d.review.entries,
        busy: d.review.busy,
        costUsd: d.review.costUsd,
      };
    });
  },

  /** After a question was accepted: the answer has started (the server's `busy` event says the same). */
  asked: (key: string) => update(key, () => ({ busy: true })),

  /** Forgets the conversation: the next page load starts from scratch. */
  unload: (key: string) =>
    update(key, () => ({
      loaded: false,
      epoch: undefined,
      version: 0,
      entries: [],
      costUsd: null,
    })),
};

export function useLiveReviewState(key: string | null): LiveReviewState {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => (key ? liveReviewStore.get(key) : EMPTY),
  );
}
