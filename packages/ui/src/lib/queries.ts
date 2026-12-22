import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import {
  ApiError,
  accessIssueStore,
  api,
  getCurrentRepo,
  isScratchRepo,
  type UsageQuery,
} from '@/lib/api';
import { queryKeys } from '@/lib/events';
import { setServerIsApp } from '@/lib/desktop';
import type {
  AccessIssue,
  AppInfo,
  AllowedRules,
  AccountAction,
  AccountTool,
  AccountsEvent,
  AccountsStatus,
  BackgroundTask,
  ChatAgent,
  ChatAnchor,
  ChatListItem,
  ClaimBody,
  EditorId,
  FolderlessList,
  MachineRepo,
  NewChatInfo,
  Preferences,
  Project,
  PrFollowup,
  PromptEvent,
  PullRequest,
  Task,
  LiveReviewData,
  LiveReviewListItem,
  LiveReviewSettings,
  ReviewModel,
  ReviewTarget,
  TicketsData,
  WorktreeRow,
} from '@/lib/types';

/** Kept fresh by SSE `tasks` events; the first load comes from GET /api/tasks. */
export function useTasks() {
  // Off where no repo is selected (All projects, Usage), and in a chat without a folder (it has no tasks).
  return useQuery({
    queryKey: queryKeys.tasks,
    queryFn: api.tasks,
    staleTime: Infinity,
    enabled: getCurrentRepo() !== null && !isScratchRepo(getCurrentRepo()),
  });
}

/**
 * Your open Jira tickets for the repo on screen (GET /api/tickets). The first answer can be an empty list with
 * `refreshing: true`; the SSE `tickets` event delivers the result. `enabled` is off where the picker isn't shown.
 */
export function useTickets(enabled = true) {
  return useQuery<TicketsData>({
    queryKey: queryKeys.tickets,
    queryFn: api.tickets,
    staleTime: Infinity,
    enabled: enabled && getCurrentRepo() !== null && !isScratchRepo(getCurrentRepo()),
  });
}

/** The Jira site the last ticket fetch reported (for the ticket chip's link), or null. Never starts a fetch. */
export function useJiraSite(enabled = true): string | null {
  const { data } = useQuery<TicketsData>({
    queryKey: [...queryKeys.tickets, 'peek'],
    queryFn: api.ticketsPeek,
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
    enabled: enabled && getCurrentRepo() !== null && !isScratchRepo(getCurrentRepo()),
  });
  return data?.site ?? null;
}

/** Refresh (and Retry): starts a fetch and shows its `refreshing` state at once; the SSE event brings the result. */
export function useRefreshTickets() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: api.refreshTickets,
    onSuccess: (data) => queryClient.setQueryData(queryKeys.tickets, data),
    onError: (e) =>
      toast.error(e instanceof Error ? e.message : "Couldn't start the ticket refresh."),
  });
}

/** The pull request of the repo's current branch (GET /api/pr); null when there is none. Re-asked every 2 minutes. */
export function usePullRequest(branch: string | null | undefined) {
  return useQuery<PullRequest | null>({
    queryKey: [...queryKeys.pr, branch ?? null],
    queryFn: () => api.pr(),
    staleTime: 2 * 60_000,
    refetchOnWindowFocus: false,
    enabled: Boolean(branch) && getCurrentRepo() !== null,
  });
}

/**
 * The PR follow-up state of a chat's task (GET /api/chats/<id>/pr), kept fresh by the SSE `pr` event and re-asked every
 * 2 minutes. `enabled` is true while the task is at the follow-up step.
 */
export function usePrFollowup(chatId: string | null | undefined, enabled = true) {
  return useQuery<PrFollowup | null>({
    queryKey: queryKeys.chatPr(chatId ?? ''),
    queryFn: () => api.prFollowup(chatId as string),
    staleTime: 2 * 60_000,
    refetchOnWindowFocus: false,
    enabled: Boolean(chatId) && enabled && getCurrentRepo() !== null,
  });
}

/** Address them: the chat gets "Address the new PR feedback" (queued while Claude works; an ended chat is resumed). */
export function useAddressPr(chatId: string) {
  return useMutation({
    mutationFn: () => api.addressPr(chatId),
    onSuccess: (r) =>
      toast.success(
        r.resumed
          ? 'Chat resumed. Sending to Claude.'
          : r.sent
            ? 'Sent to Claude.'
            : 'Queued: Claude is still working.',
      ),
    onError: (e) => toast.error(e instanceof Error ? e.message : "Couldn't send that. Try again."),
  });
}

/** A closed PR: Finish task or Keep open. */
export function useClosePr(chatId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (finish: boolean) => api.closePr(chatId, finish),
    onSuccess: (v) => queryClient.setQueryData(queryKeys.chatPr(chatId), v),
    onError: (e) => toast.error(e instanceof Error ? e.message : "Couldn't do that. Try again."),
  });
}

export const DEFAULT_EDITOR: EditorId = 'vscode';

/** The editor the top bar's "Open in" button uses (a server-wide preference). */
export function useEditor(enabled = true): EditorId {
  const { data } = useQuery<Preferences>({
    queryKey: queryKeys.preferences,
    queryFn: api.preferences,
    staleTime: Infinity,
    enabled,
  });
  return data?.editor ?? DEFAULT_EDITOR;
}

/** Changes the editor for every project and device; reverted with a toast when the save fails. */
export function useSetEditor() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (editor: EditorId) => api.setPreferences({ editor }),
    onMutate: (editor) => {
      const previous = queryClient.getQueryData<Preferences>(queryKeys.preferences);
      if (previous)
        queryClient.setQueryData<Preferences>(queryKeys.preferences, { ...previous, editor });
      return { previous };
    },
    onError: (e, _editor, ctx) => {
      if (ctx?.previous) queryClient.setQueryData(queryKeys.preferences, ctx.previous);
      toast.error(`Could not save the editor: ${e instanceof Error ? e.message : 'try again'}`);
    },
  });
}

/** GET /api/usage for a view (range, grouping, filters). Refetched on the SSE `usage` event (the index refreshed). */
export function useUsage(q: UsageQuery) {
  return useQuery({
    queryKey: queryKeys.usage(q),
    queryFn: () => api.usage(q),
    staleTime: 30_000,
    placeholderData: (prev) => prev,
  });
}

/** One task's usage (the task panel's spend line, and the task page): `repoId` is the task's project. */
export function useTaskUsage(repoId: string | null, slug: string | null, live = false) {
  return useQuery({
    queryKey: queryKeys.usageTask(repoId ?? '', slug ?? ''),
    queryFn: () => api.usageTask(repoId as string, slug as string),
    enabled: Boolean(repoId && slug),
    staleTime: 30_000,
    // While a task is running (the Live review page), keep the totals moving.
    refetchInterval: live ? 30_000 : false,
  });
}

/** One session's usage (the session page). */
export function useSessionUsage(repoId: string, sessionId: string, live = false) {
  return useQuery({
    queryKey: queryKeys.usageSession(repoId, sessionId),
    queryFn: () => api.usageSession(repoId, sessionId),
    staleTime: 30_000,
    refetchInterval: live ? 30_000 : false,
  });
}

/** Every message you sent in the chat, loaded or not: the minimap's ticks. Refetched when a user entry arrives (lib/events.ts). */
export function useChatAnchors(chatId: string | null) {
  return useQuery<{ anchors: ChatAnchor[] }>({
    queryKey: queryKeys.chatAnchors(chatId ?? ''),
    queryFn: () => api.chatAnchors(chatId as string),
    enabled: chatId !== null,
    staleTime: 30_000,
  });
}

/** The chat's agents, running ones first. The SSE `agents` event keeps it live; no polling here. */
export function useChatAgents(chatId: string | null) {
  return useQuery<{ agents: ChatAgent[] }>({
    queryKey: queryKeys.chatAgents(chatId ?? ''),
    queryFn: () => api.chatAgents(chatId as string),
    enabled: chatId !== null,
    staleTime: 60_000,
    retry: false,
  });
}

/** The chat's background commands, newest first. The SSE `background` event keeps it live; no polling here. */
export function useChatBackground(chatId: string | null, enabled = true) {
  return useQuery<{ tasks: BackgroundTask[] }>({
    queryKey: queryKeys.chatBackground(chatId ?? ''),
    queryFn: () => api.chatBackground(chatId as string),
    enabled: chatId !== null && enabled,
    staleTime: 60_000,
    retry: false,
  });
}

/** One folder of the checkout for the Files tab. */
export function useFilesTree(dir: string, enabled = true) {
  return useQuery({
    queryKey: ['files-tree', getCurrentRepo() ?? '', dir] as const,
    queryFn: () => api.filesTree(dir),
    enabled,
    staleTime: 5_000,
    retry: false,
  });
}

/** One agent's prompt and latest page of steps, read when its row is open. Refetched when the `agents` event arrives. */
export function useAgentSteps(chatId: string, agentId: string, enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.chatAgentSteps(chatId, agentId),
    queryFn: () => api.chatAgentSteps(chatId, agentId),
    enabled,
    staleTime: 5_000,
    retry: false,
  });
}

/**
 * A chat's whole usage for the line under the chat: its Claude session's totals from the usage index (the chat id is its
 * session id). No retry: a session the index has not matched yet is a 404, and the line falls back to the last result.
 */
export function useChatUsage(repoId: string | null, chatId: string, busy = false) {
  return useQuery({
    queryKey: queryKeys.usageSession(repoId ?? '', chatId),
    queryFn: () => api.usageSession(repoId as string, chatId),
    enabled: Boolean(repoId),
    retry: false,
    staleTime: 30_000,
    // A long turn (background agents) can run for many minutes: keep the totals moving while it works.
    refetchInterval: busy ? 30_000 : false,
  });
}

/** One step's section of a task's transcript, read from the session files only when `enabled` (its section is opened). */
export function useTaskTranscript(
  repoId: string,
  slug: string,
  step: string,
  enabled: boolean,
  live = false,
) {
  return useQuery({
    queryKey: queryKeys.usageTranscript('task', repoId, slug, step),
    queryFn: () => api.usageTaskTranscript(repoId, slug, step),
    enabled,
    staleTime: 60_000,
    refetchInterval: live ? 30_000 : false,
  });
}

/** A whole session's transcript. */
export function useSessionTranscript(
  repoId: string,
  sessionId: string,
  enabled: boolean,
  live = false,
) {
  return useQuery({
    queryKey: queryKeys.usageTranscript('session', repoId, sessionId),
    queryFn: () => api.usageSessionTranscript(repoId, sessionId),
    enabled,
    staleTime: 60_000,
    refetchInterval: live ? 30_000 : false,
  });
}

/** One subagent run's entries, loaded when its block is expanded. */
export function useSubagentTranscript(
  repoId: string,
  sessionId: string,
  agentId: string,
  enabled: boolean,
) {
  return useQuery({
    queryKey: queryKeys.usageTranscript('subagent', repoId, sessionId, agentId),
    queryFn: () => api.usageSubagent(repoId, sessionId, agentId),
    enabled,
    staleTime: 60_000,
  });
}

/**
 * The Live review of a task or a chat: header, what it can read, usage and the stored conversation. Loaded once per visit;
 * the answer streams in through SSE (pages/review/live-review-store.ts), and the store asks for a refetch when it must.
 */
export function useLiveReview(target: ReviewTarget, key: string) {
  return useQuery<LiveReviewData>({
    queryKey: queryKeys.liveReview(key),
    queryFn: () => api.liveReview(target),
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
}

/** The Live review list: every task and task-less chat of every project. Refetched by the SSE events (lib/events.ts). */
export function useLiveReviewList() {
  return useQuery<{ items: LiveReviewListItem[] }>({
    queryKey: queryKeys.liveReviewList,
    queryFn: () => api.liveReviewList(),
  });
}

/** The Live review mode, cap, today's spend and unseen problems. Kept current by SSE `live-review-auto` (lib/events.ts). */
export function useLiveReviewSettings() {
  return useQuery<LiveReviewSettings>({
    queryKey: queryKeys.liveReviewSettings,
    queryFn: () => api.liveReviewSettings(),
  });
}

/** Saves the mode or the cap; the answer is the new settings. An invalid value (400) shows as a toast. */
export function useSaveLiveReviewSettings() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (patch: Partial<Pick<LiveReviewSettings, 'mode' | 'dailyCapUsd'>>) =>
      api.saveLiveReviewSettings(patch),
    onSuccess: (data) => queryClient.setQueryData(queryKeys.liveReviewSettings, data),
    onError: (e) => toast.error(e instanceof Error ? e.message : "Couldn't save the setting."),
  });
}

/** Sends a question; a busy review (409) or a missing Claude Code (503) shows as a toast. */
export function useSendLiveReview(target: ReviewTarget) {
  return useMutation({
    mutationFn: (v: { text: string; model: ReviewModel }) =>
      api.sendLiveReview(target, v.text, v.model),
    // A missing Claude Code is said in the composer area (the page reads `error`), not as a toast.
    onError: (e) => {
      if (e instanceof ApiError && e.code === 'claude-unavailable') return;
      toast.error(e instanceof Error ? e.message : "Couldn't send the question.");
    },
  });
}

export function useStopLiveReview(target: ReviewTarget) {
  return useMutation({
    mutationFn: () => api.stopLiveReview(target),
    onError: (e) => toast.error(e instanceof Error ? e.message : "Couldn't stop the review."),
  });
}

/** Removes the conversation; the page loads again afterwards. */
export function useStartOverLiveReview(target: ReviewTarget, key: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.startOverLiveReview(target),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.liveReview(key) }),
    onError: (e) => toast.error(e instanceof Error ? e.message : "Couldn't start over."),
  });
}

/** `<scheme>://file/<repo root>`; on Windows the path gets forward slashes (`vscode://file/C:/path`). */
export function editorUrl(editor: EditorId, root: string): string {
  const path = root.replace(/\\/g, '/');
  return `${editor}://file/${path}`;
}

/** True when this browser is on the computer running the server (not a paired phone over Tailscale). */
export const isLocalBrowser = () =>
  ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname);

/** Pending permission/question prompts of the repo on screen, pushed over SSE into the query cache. */
export function usePrompts(): PromptEvent[] {
  const repoId = getCurrentRepo();
  const { data = [] } = useQuery<PromptEvent[]>({
    queryKey: queryKeys.prompts,
    queryFn: () => [],
    staleTime: Infinity,
    gcTime: Infinity,
    enabled: false,
    initialData: [],
  });
  return useMemo(() => data.filter((p) => p.repoId === repoId), [data, repoId]);
}

/**
 * GET /api/projects: every registered repo (and the "Not set up" folders this server opened). Kept fresh by the SSE
 * `projects` event.
 */
export function useProjects() {
  return useQuery<Project[]>({
    queryKey: queryKeys.projects,
    queryFn: api.projects,
    staleTime: Infinity,
  });
}

/** GET /api/overview: the combined view. Refreshed when the SSE stream says something changed. */
export function useOverview() {
  return useQuery({ queryKey: queryKeys.overview, queryFn: api.overview, staleTime: 5_000 });
}

/**
 * GET /api/chats-folderless: the desktop app's chats without a folder, and where a new project starts. Kept fresh by the SSE
 * `chats-folderless` event. Only asked in the desktop app.
 */
export function useFolderlessChats(enabled = true) {
  return useQuery<FolderlessList>({
    queryKey: queryKeys.folderless,
    queryFn: api.folderlessChats,
    staleTime: Infinity,
    enabled,
    retry: false,
  });
}

/** GET /api/chats: every chat of every project. Kept fresh by the SSE `chats` event. */
export function useAllChats() {
  return useQuery<ChatListItem[]>({
    queryKey: queryKeys.allChats,
    queryFn: api.allChats,
    staleTime: Infinity,
  });
}

/**
 * GET /api/chats/new-info: how many chats run in the project on screen and whether the next one gets its own
 * worktree. Refreshed when the projects event says a chat started or ended.
 */
export function useNewChatInfo(enabled = true) {
  const repoId = getCurrentRepo();
  return useQuery<NewChatInfo>({
    queryKey: [...queryKeys.newInfo, repoId],
    queryFn: api.newInfo,
    staleTime: 10_000,
    refetchOnWindowFocus: false,
    enabled: enabled && repoId !== null,
  });
}

/** GET /api/setup/allowed: the repo's "Always allow in this repo" rules. Re-read on open and after each Remove. */
export function useAllowedRules(enabled = true) {
  return useQuery<AllowedRules>({
    queryKey: queryKeys.allowed,
    queryFn: api.allowedRules,
    staleTime: 0,
    enabled: enabled && getCurrentRepo() !== null,
  });
}

/** GET /api/worktrees: the chat worktrees on this machine (Health). */
export function useWorktrees(enabled = true) {
  return useQuery<WorktreeRow[]>({
    queryKey: queryKeys.worktrees,
    queryFn: api.worktrees,
    staleTime: 15_000,
    enabled,
  });
}

/**
 * GET /api/app-info, kept current by the `app-info` event: `app` (a phone paired to the app learns it here) and
 * `usageLimitUntil`. A failed fetch leaves the CLI wording rather than blocking anything.
 */
export function useAppInfo() {
  const query = useQuery<AppInfo>({
    queryKey: queryKeys.appInfo,
    queryFn: api.appInfo,
    staleTime: Infinity,
    retry: 1,
  });
  const app = query.data?.app;
  useEffect(() => {
    if (app !== undefined) setServerIsApp(app);
  }, [app]);
  return query.data ?? null;
}

/** When the app-wide usage limit resets (ISO), or null. It follows the clock: null once the time has passed. */
export function useUsageLimitUntil(): string | null {
  const until = useAppInfo()?.usageLimitUntil ?? null;
  const [, tick] = useState(0);
  useEffect(() => {
    if (!until) return;
    const ms = Date.parse(until) - Date.now();
    if (!(ms > 0)) return;
    const t = setTimeout(() => tick((n) => n + 1), Math.min(ms + 500, 2 ** 31 - 1));
    return () => clearTimeout(t);
  }, [until]);
  return until && Date.parse(until) > Date.now() ? until : null;
}

/** GET /api/health: the machine and every project's health. Refreshed with the `projects` event. */
export function useHealth() {
  return useQuery({ queryKey: queryKeys.health, queryFn: api.health, staleTime: 15_000 });
}

const normDir = (p: string) => p.replace(/\/+$/, '');

/** The task whose folder a chat works in. Both sides are absolute store paths, compared as opaque ids. */
export function findTask(tasks: Task[] | undefined, taskDir: string | null | undefined) {
  if (!tasks || !taskDir) return undefined;
  const dir = normDir(taskDir);
  return tasks.find((t) => normDir(t.dir) === dir);
}

/** True while the viewport matches the media query. */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mql = window.matchMedia(query);
    const onChange = () => setMatches(mql.matches);
    onChange();
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, [query]);
  return matches;
}

/** Why this device is locked out (not paired, phone access off, wrong Tailscale user, revoked), or null. */
export function useAccessIssue(): AccessIssue | null {
  return useSyncExternalStore(accessIssueStore.subscribe, accessIssueStore.get);
}

/** GET /api/remote: phone access state and the paired devices. */
export function useRemote(enabled = true, fast = false) {
  return useQuery({
    queryKey: queryKeys.remote,
    queryFn: api.remote,
    enabled,
    // `fast` while a pairing is open, so "pairing cancelled" shows up quickly.
    refetchInterval: fast ? 3_000 : 15_000,
  });
}

/** The Phone access panel's actions: switch, pair, claim and revoke. Each refreshes GET /api/remote. */
export function useRemoteMutations() {
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: queryKeys.remote });
  return {
    setEnabled: useMutation({
      mutationFn: (enabled: boolean) => api.setRemote(enabled),
      onSettled: refresh,
    }),
    pair: useMutation({ mutationFn: () => api.createPairing(), onSettled: refresh }),
    claim: useMutation({
      mutationFn: (v: ClaimBody) => api.claimPairing(v),
    }),
    revoke: useMutation({
      mutationFn: (id: string) => api.revokeDevice(id),
      onSettled: refresh,
    }),
  };
}

/** The folder of the project on screen (to turn absolute paths in Claude's text into repo paths), or null. */
export function useRepoRoot(): string | null {
  const repoId = getCurrentRepo();
  const { data } = useQuery<Project[]>({
    queryKey: queryKeys.projects,
    queryFn: api.projects,
    staleTime: Infinity,
  });
  return (repoId && data?.find((p) => p.id === repoId)?.root) || null;
}

/**
 * GET /api/accounts: claude, git, gh and Jira (the desktop app only). Fresh for a minute, so a window focus refetches it at
 * most that often; an `accounts` event that ends a job refetches it at once (lib/events.ts).
 */
export function useAccounts(enabled: boolean) {
  return useQuery<AccountsStatus>({
    queryKey: queryKeys.accounts,
    queryFn: () => api.accounts(),
    enabled,
    staleTime: 60_000,
    refetchOnWindowFocus: true,
  });
}

/** The last `accounts` event: the running job's message, the one-time code, or how it ended. null before any. */
export function useAccountsJob(): AccountsEvent | null {
  const { data } = useQuery<AccountsEvent | null>({
    queryKey: queryKeys.accountsJob,
    queryFn: () => null,
    staleTime: Infinity,
    gcTime: Infinity,
    enabled: false,
    initialData: null,
  });
  return data ?? null;
}

/** Starts an accounts action. A 409 `busy` is said in a toast; the job's own progress comes from `useAccountsJob`. */
export function useAccountAction() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ tool, action }: { tool: AccountTool; action: AccountAction }) =>
      api.accountAction(tool, action),
    onSuccess: (_r, { tool, action }) => {
      const starting: AccountsEvent = { tool, action, phase: 'running', message: 'Starting…' };
      queryClient.setQueryData<AccountsEvent | null>(queryKeys.accountsJob, starting);
      void queryClient.invalidateQueries({ queryKey: queryKeys.accounts });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Couldn't start that. Try again."),
  });
}

/** Saves `onboardingCompleted` (the desktop app's first-run flow is over). */
export function useCompleteOnboarding() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => api.setPreferences({ onboardingCompleted: true }),
    onSuccess: (saved) => queryClient.setQueryData(queryKeys.preferences, saved),
    onError: (e) => toast.error(e instanceof Error ? e.message : "Couldn't save that. Try again."),
  });
}

/** GET /api/preferences (the palette, the editor, whether the first-run flow was completed). */
export function usePreferences(enabled = true) {
  return useQuery<Preferences>({
    queryKey: queryKeys.preferences,
    queryFn: api.preferences,
    staleTime: Infinity,
    enabled,
  });
}

/** GET /api/projects/:repoId/machine: a machine project's commands and terminal toggle. */
export function useMachineRepo(repoId: string, enabled = true) {
  return useQuery<MachineRepo>({
    queryKey: ['machine-repo', repoId],
    queryFn: () => api.machineRepo(repoId),
    enabled,
    staleTime: 0,
  });
}
