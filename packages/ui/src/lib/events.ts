import type { QueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { getCurrentRepo, reportAccessIssue, usageQueryString, type UsageQuery } from '@/lib/api';
import { setServerIsApp } from '@/lib/desktop';
import { applyPalette, isPaletteId } from '@/lib/palette';
import type {
  AccessEndedEvent,
  AppInfo,
  ChatAgentsEvent,
  ChatBackgroundEvent,
  BannerEvent,
  ChatEvent,
  AccountsEvent,
  ChatListItem,
  FolderlessList,
  PromptEvent,
  PrFollowup,
  PromptResolvedEvent,
  Preferences,
  Project,
  LiveReviewEvent,
  LiveReviewSettings,
  ShellEvent,
  TasksData,
  TicketsData,
} from '@/lib/types';

/** The query keys of one repo's data. Events carry a repoId and write to these, whichever repo is on screen. */
export const keysFor = (repoId: string) => ({
  status: ['status', repoId] as const,
  setup: ['setup', repoId] as const,
  /** The rules in the repo's .claude/settings.local.json (Setup > Allowed commands). */
  allowed: ['allowed', repoId] as const,
  tasks: ['tasks', repoId] as const,
  tickets: ['tickets', repoId] as const,
  pr: ['pr', repoId] as const,
  /** The PR follow-up state of a chat's task (the `pr` SSE event writes it). */
  chatPr: (chatId: string) => ['pr', repoId, 'chat', chatId] as const,
  banners: ['banners', repoId] as const,
  chats: ['chats', repoId] as const,
  chat: (id: string) => ['chat', repoId, id] as const,
  /** Every message you sent in a chat (the minimap's ticks); refetched when a user entry arrives. */
  chatAnchors: (id: string) => ['chat-anchors', repoId, id] as const,
  /** Is the fresh-chat line due for a chat (polled once a minute, and on focus). */
  chatFresh: (id: string) => ['chat-fresh', repoId, id] as const,
  /** A chat's agents (the `agents` SSE event writes it). */
  chatAgents: (id: string) => ['chat-agents', repoId, id] as const,
  /** A chat's background tasks (the `background` SSE event writes it). */
  chatBackground: (id: string) => ['chat-background', repoId, id] as const,
  /** One agent's steps (loaded when its row is opened). */
  chatAgentSteps: (id: string, agentId: string) =>
    ['chat-agent-steps', repoId, id, agentId] as const,
  /** `mode` is 'content', 'diff' (against HEAD) or 'diff-base' (against the branch's merge-base). */
  file: (path: string, mode: string) => ['file', repoId, path, mode] as const,
});

const cur = () => keysFor(getCurrentRepo() ?? '');

/**
 * The keys components use: the repo's own ones are for the repo on screen (the app is keyed by it, so they never mix);
 * prompts, remote, projects and overview are server-wide.
 */
export const queryKeys = {
  get status() {
    return cur().status;
  },
  get setup() {
    return cur().setup;
  },
  get allowed() {
    return cur().allowed;
  },
  get tasks() {
    return cur().tasks;
  },
  get tickets() {
    return cur().tickets;
  },
  get pr() {
    return cur().pr;
  },
  get banners() {
    return cur().banners;
  },
  get chats() {
    return cur().chats;
  },
  chat: (id: string) => cur().chat(id),
  chatAnchors: (id: string) => cur().chatAnchors(id),
  chatFresh: (id: string) => cur().chatFresh(id),
  chatAgents: (id: string) => cur().chatAgents(id),
  chatBackground: (id: string) => cur().chatBackground(id),
  chatAgentSteps: (id: string, agentId: string) => cur().chatAgentSteps(id, agentId),
  chatPr: (chatId: string) => cur().chatPr(chatId),
  file: (path: string, mode: string) => cur().file(path, mode),
  /** Pending prompts of every repo; each carries its repoId. */
  prompts: ['prompts'] as const,
  remote: ['remote'] as const,
  /** The desktop app's accounts & tools status, and the last event of its running job. */
  accounts: ['accounts'] as const,
  accountsJob: ['accounts-job'] as const,
  /** Server-wide UI preferences (the palette and the editor). */
  preferences: ['preferences'] as const,
  projects: ['projects'] as const,
  overview: ['overview'] as const,
  /** The flat chat list across every project. (`chats` above is one project's own list.) */
  allChats: ['all-chats'] as const,
  /** The desktop app's chats without a folder. */
  folderless: ['folderless-chats'] as const,
  health: ['health'] as const,
  /** Whether the server is the desktop app's, and the app-wide usage limit (`app-info`). */
  appInfo: ['app-info'] as const,
  /** The explorer's report for a view (range, grouping, filters); every usage query starts with 'usage'. */
  usage: (q: UsageQuery) => ['usage', 'report', usageQueryString(q)] as const,
  /** One task's usage, for the task panel and the task page. */
  usageTask: (repoId: string, slug: string) => ['usage', 'task', repoId, slug] as const,
  usageSession: (repoId: string, sessionId: string) =>
    ['usage', 'session', repoId, sessionId] as const,
  /** A transcript section (a task step, a session or a subagent run). Not refetched when the index refreshes. */
  usageTranscript: (...parts: string[]) => ['usage-transcript', ...parts] as const,
  /** The Live review page's data (header, what it can read, usage, the conversation); `key` is the review key. */
  liveReview: (key: string) => ['live-review', key] as const,
  /** The Live review list across every project (not a prefix of `liveReview`'s keys). */
  liveReviewList: ['live-review-list'] as const,
  /** The Live review mode, cap, spend and unseen problems. */
  liveReviewSettings: ['live-review-settings'] as const,
  /** Chat worktrees (Setup > Maintenance). */
  worktrees: ['worktrees'] as const,
  /** What the new-chat screen says about worktrees. */
  newInfo: ['new-info'] as const,
};

type ChatListener = (event: ChatEvent) => void;
const chatListeners = new Set<ChatListener>();

/** The chat store subscribes here; `chat` events are streams, not cache entries. */
export function subscribeChat(listener: ChatListener): () => void {
  chatListeners.add(listener);
  return () => chatListeners.delete(listener);
}

type LiveReviewListener = (event: LiveReviewEvent) => void;
const liveReviewListeners = new Set<LiveReviewListener>();

/** The Live review store subscribes here: `live-review` events are streams, not cache entries. */
export function subscribeLiveReview(listener: LiveReviewListener): () => void {
  liveReviewListeners.add(listener);
  return () => liveReviewListeners.delete(listener);
}

type ShellListener = (event: ShellEvent) => void;
const shellListeners = new Set<ShellListener>();

/** The chat store subscribes here too: `shell` events are streams of `!` command output. */
export function subscribeShell(listener: ShellListener): () => void {
  shellListeners.add(listener);
  return () => shellListeners.delete(listener);
}

type ReconnectListener = () => void;
const reconnectListeners = new Set<ReconnectListener>();

/** Told every time the event stream (re)opens after the first time, including the browser's own automatic reconnect. */
export function subscribeReconnect(listener: ReconnectListener): () => void {
  reconnectListeners.add(listener);
  return () => reconnectListeners.delete(listener);
}

const REVIEW_LIST_DELAY = 1000;

const MIN_DELAY = 1000;
const MAX_DELAY = 15000;

/**
 * Opens GET /api/events (one stream for every repo) and routes events into the query cache by their repoId. Reconnects with backoff when the
 * connection is closed for good (EventSource retries by itself only while it is still CONNECTING).
 * Returns a function that closes the stream.
 */
export function connectEvents(queryClient: QueryClient): () => void {
  let source: EventSource | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let delay = MIN_DELAY;
  let stopped = false;
  let opened = false;
  let reviewListTimer: ReturnType<typeof setTimeout> | null = null;

  // The Live review list refetches at most once a second, however many events arrive.
  const refreshReviewList = () => {
    if (reviewListTimer) return;
    reviewListTimer = setTimeout(() => {
      reviewListTimer = null;
      void queryClient.invalidateQueries({ queryKey: queryKeys.liveReviewList });
    }, REVIEW_LIST_DELAY);
  };

  const parse = <T>(e: MessageEvent): T | null => {
    try {
      return JSON.parse(e.data) as T;
    } catch {
      return null;
    }
  };

  const open = () => {
    if (stopped) return;
    const es = new EventSource('/api/events', { withCredentials: true });
    source = es;

    es.onopen = () => {
      // The server re-sends every pending prompt on connect, so start from an empty list; this
      // also drops cards resolved while the stream was down.
      queryClient.setQueryData<PromptEvent[]>(queryKeys.prompts, []);
      // After a reconnect (ours, or the browser's own retry), anything missed in between is picked up by refetching.
      // The chat logs catch up by version (lib/chat-sync.ts), which also takes busy / ended from the server.
      if (opened) {
        for (const key of [
          'tasks',
          'tickets',
          'pr',
          'status',
          'chats',
          'chat',
          'banners',
          'chat-anchors',
          'chat-agents',
          'chat-agent-steps',
          'chat-background',
          'chat-background-output',
          'files-tree',
        ])
          void queryClient.invalidateQueries({ queryKey: [key] });
        void queryClient.invalidateQueries({ queryKey: queryKeys.projects });
        void queryClient.invalidateQueries({ queryKey: queryKeys.overview });
        void queryClient.invalidateQueries({ queryKey: queryKeys.allChats });
        void queryClient.invalidateQueries({ queryKey: queryKeys.folderless });
        void queryClient.invalidateQueries({ queryKey: queryKeys.health });
        void queryClient.invalidateQueries({ queryKey: queryKeys.preferences });
        void queryClient.invalidateQueries({ queryKey: ['usage'] });
        void queryClient.invalidateQueries({ queryKey: queryKeys.liveReviewList });
        reconnectListeners.forEach((fn) => fn());
      }
      opened = true;
      delay = MIN_DELAY;
    };

    // Whether this is the desktop app's server, and until when a usage limit holds (sent on connect and when it changes).
    es.addEventListener('app-info', (e) => {
      const data = parse<AppInfo>(e as MessageEvent);
      if (!data) return;
      queryClient.setQueryData(queryKeys.appInfo, data);
      setServerIsApp(data.app);
    });

    // The projects list (registration, state, waiting count, chat running).
    es.addEventListener('projects', (e) => {
      const data = parse<Project[]>(e as MessageEvent);
      if (!data) return;
      queryClient.setQueryData(queryKeys.projects, data);
      void queryClient.invalidateQueries({ queryKey: queryKeys.overview });
      // The Overview's health dot follows registration, state and waiting changes.
      void queryClient.invalidateQueries({ queryKey: queryKeys.health });
      // Chats starting and ending change what the new-chat screen says, and Maintenance's worktree list.
      void queryClient.invalidateQueries({ queryKey: queryKeys.newInfo });
      void queryClient.invalidateQueries({ queryKey: queryKeys.worktrees });
    });

    // The palette was changed (by this browser, another tab or a phone).
    es.addEventListener('preferences', (e) => {
      const data = parse<Preferences>(e as MessageEvent);
      if (!data || !isPaletteId(data.palette)) return;
      queryClient.setQueryData(queryKeys.preferences, data);
      applyPalette(data.palette);
    });

    // The desktop app's accounts job: progress (a message, the browser link, GitHub's code), then how it ended.
    es.addEventListener('accounts', (e) => {
      const data = parse<AccountsEvent>(e as MessageEvent);
      if (!data) return;
      const before = queryClient.getQueryData<AccountsEvent | null>(queryKeys.accountsJob);
      const same = before?.tool === data.tool && before?.action === data.action;
      // The code and link stay on screen through the later progress messages of the same job.
      queryClient.setQueryData<AccountsEvent>(queryKeys.accountsJob, {
        ...(same && data.phase === 'running' ? { url: before?.url, code: before?.code } : {}),
        ...data,
      });
      if (data.phase !== 'running') {
        void queryClient.invalidateQueries({ queryKey: queryKeys.accounts });
        // Jira and the claude state decide what the tickets panel says.
        void queryClient.invalidateQueries({ queryKey: ['tickets'] });
      }
    });

    // The usage index was refreshed: every usage view refetches.
    es.addEventListener('usage', () => {
      void queryClient.invalidateQueries({ queryKey: ['usage'] });
    });

    // A Live review answer streamed, or ended: the page's store folds the entries in (pages/review/live-review-store.ts).
    es.addEventListener('live-review', (e) => {
      const data = parse<LiveReviewEvent>(e as MessageEvent);
      if (!data) return;
      liveReviewListeners.forEach((fn) => fn(data));
      // The list shows the review's state and cost: refetch when an answer ends or a review starts over, not per chunk.
      if (data.busy === false) refreshReviewList();
    });

    // An Auto review ended, or a setting changed: the settings carry the spend and the unseen problems; the list its badges.
    es.addEventListener('live-review-auto', (e) => {
      const data = parse<LiveReviewSettings>(e as MessageEvent);
      if (!data) return;
      queryClient.setQueryData(queryKeys.liveReviewSettings, data);
      if (queryClient.getQueryData(queryKeys.liveReviewList)) refreshReviewList();
    });

    // The flat chat list: a chat was added, a task's step or a waiting state changed.
    es.addEventListener('chats', (e) => {
      const data = parse<ChatListItem[]>(e as MessageEvent);
      if (data) queryClient.setQueryData(queryKeys.allChats, data);
      refreshReviewList();
    });

    // The chats without a folder: one was added, titled, moved into a project, deleted, or started working.
    es.addEventListener('chats-folderless', (e) => {
      const data = parse<FolderlessList>(e as MessageEvent);
      if (data) queryClient.setQueryData(queryKeys.folderless, data);
    });

    es.addEventListener('tasks', (e) => {
      const data = parse<TasksData & { repoId?: string }>(e as MessageEvent);
      if (!data || !data.repoId) return;
      queryClient.setQueryData(keysFor(data.repoId).tasks, data);
      // A chat's task list is part of GET /api/repos/<id>/chats/<id>; refresh the chats being shown.
      void queryClient.invalidateQueries({ queryKey: ['chat', data.repoId] });
      void queryClient.invalidateQueries({ queryKey: queryKeys.overview });
      refreshReviewList();
    });

    // A Jira ticket fetch ended (or its state changed): the New chat picker's list.
    es.addEventListener('tickets', (e) => {
      const data = parse<TicketsData & { repoId?: string }>(e as MessageEvent);
      if (!data || !data.repoId) return;
      queryClient.setQueryData(keysFor(data.repoId).tickets, data);
      queryClient.setQueryData([...keysFor(data.repoId).tickets, 'peek'], data);
    });

    es.addEventListener('banner', (e) => {
      const data = parse<BannerEvent>(e as MessageEvent);
      if (!data || !data.repoId) return;
      queryClient.setQueryData<BannerEvent[]>(keysFor(data.repoId).banners, (old = []) => {
        const rest = old.filter((b) => b.id !== data.id);
        return data.removed ? rest : [...rest, data];
      });
    });

    es.addEventListener('chat', (e) => {
      const data = parse<ChatEvent>(e as MessageEvent);
      if (!data) return;
      chatListeners.forEach((fn) => fn(data));
      const keys = data.repoId ? keysFor(data.repoId) : null;
      if (!keys) return;
      // A message you sent: the minimap gets its tick.
      if (data.entries?.some((x) => x.type === 'user'))
        void queryClient.invalidateQueries({ queryKey: keys.chatAnchors(data.chatId) });
      // The list shows status and last activity; refresh it when a chat ends or a turn finishes.
      const type = (data.event as { type?: unknown } | undefined)?.type;
      const subtype = (data.event as { subtype?: unknown } | undefined)?.subtype;
      // controls, context and busy are live readings, not a change to the chat list.
      if (
        data.kind === 'controls' ||
        data.kind === 'context' ||
        data.kind === 'dev' ||
        data.kind === 'dev-log' ||
        data.kind === 'dev-auto' ||
        data.kind === 'dev-command-needed' ||
        data.kind === 'busy' ||
        data.kind === 'user' ||
        data.kind === 'queue' ||
        data.kind === 'tools_cancelled'
      )
        return;
      // system/init carries the connector list, which GET /api/chats/<id> reports as `jira`.
      if (type === 'system' && subtype === 'init')
        void queryClient.invalidateQueries({ queryKey: keys.chat(data.chatId) });
      if (data.kind !== 'event' || type === 'result') {
        void queryClient.invalidateQueries({ queryKey: keys.chats });
        void queryClient.invalidateQueries({ queryKey: queryKeys.overview });
        void queryClient.invalidateQueries({ queryKey: queryKeys.allChats });
        refreshReviewList();
        if (data.kind !== 'event') {
          void queryClient.invalidateQueries({ queryKey: keys.chat(data.chatId) });
        }
      }
    });

    // The PR watcher found new feedback, a closed or merged PR, or nothing any more for a chat's task.
    es.addEventListener('pr', (e) => {
      const data = parse<
        (PrFollowup & { repoId?: string; chatId?: string; gone?: boolean }) | null
      >(e as MessageEvent);
      if (!data || !data.repoId || !data.chatId) return;
      const { repoId, chatId, gone, ...view } = data;
      queryClient.setQueryData<PrFollowup | null>(
        keysFor(repoId).chatPr(chatId),
        gone ? null : view,
      );
    });

    // A chat's agents changed (one started, took a step, finished): the list the chat card, the header and the panel read.
    es.addEventListener('agents', (e) => {
      const data = parse<ChatAgentsEvent>(e as MessageEvent);
      if (!data || !data.repoId || !Array.isArray(data.agents)) return;
      queryClient.setQueryData(keysFor(data.repoId).chatAgents(data.chatId), {
        agents: data.agents,
      });
      // An agent's open step list grows while it runs.
      void queryClient.invalidateQueries({
        queryKey: ['chat-agent-steps', data.repoId, data.chatId],
      });
    });

    // A chat's background commands changed (one started or ended): the list the panel's Overview and tabs read.
    es.addEventListener('background', (e) => {
      const data = parse<ChatBackgroundEvent>(e as MessageEvent);
      if (!data || !data.repoId || !Array.isArray(data.tasks)) return;
      queryClient.setQueryData(keysFor(data.repoId).chatBackground(data.chatId), {
        tasks: data.tasks,
      });
    });

    es.addEventListener('shell', (e) => {
      const data = parse<ShellEvent>(e as MessageEvent);
      if (data) shellListeners.forEach((fn) => fn(data));
    });

    es.addEventListener('prompt', (e) => {
      const data = parse<PromptEvent>(e as MessageEvent);
      if (!data) return;
      queryClient.setQueryData<PromptEvent[]>(queryKeys.prompts, (old = []) => [
        ...old.filter((p) => p.id !== data.id),
        data,
      ]);
    });

    es.addEventListener('prompt-resolved', (e) => {
      const data = parse<PromptResolvedEvent>(e as MessageEvent);
      if (!data) return;
      queryClient.setQueryData<PromptEvent[]>(queryKeys.prompts, (old = []) =>
        old.filter((p) => p.id !== data.id),
      );
    });

    // The server cut this device off (revoked, or phone access turned off) and closed the stream: do not
    // reconnect; show the "not paired" screen with the reason.
    es.addEventListener('access-ended', (e) => {
      const data = parse<AccessEndedEvent>(e as MessageEvent);
      stopped = true;
      es.close();
      source = null;
      reportAccessIssue(data?.reason === 'remote-off' ? 'remote-off' : 'revoked');
    });

    es.onerror = () => {
      if (es.readyState !== EventSource.CLOSED) return; // the browser is retrying on its own
      es.close();
      if (source === es) source = null;
      if (stopped) return;
      timer = setTimeout(open, delay);
      delay = Math.min(delay * 2, MAX_DELAY);
    };
  };

  open();

  return () => {
    stopped = true;
    if (timer) clearTimeout(timer);
    if (reviewListTimer) clearTimeout(reviewListTimer);
    source?.close();
    source = null;
  };
}
