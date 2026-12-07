import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { accessIssueStore, api, getCurrentRepo } from '@/lib/api';
import { queryKeys } from '@/lib/events';
import type {
  AccessIssue,
  ChatListItem,
  ClaimBody,
  EditorId,
  NewChatInfo,
  Preferences,
  Project,
  PromptEvent,
  PullRequest,
  Task,
  TicketsData,
  WorktreeRow,
} from '@/lib/types';

/** Kept fresh by SSE `tasks` events; the first load comes from GET /api/tasks. */
export function useTasks() {
  // Off where no repo is selected (All projects, Health).
  return useQuery({
    queryKey: queryKeys.tasks,
    queryFn: api.tasks,
    staleTime: Infinity,
    enabled: getCurrentRepo() !== null,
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
    enabled: enabled && getCurrentRepo() !== null,
  });
}

/** The Jira site the last ticket fetch reported (for the ticket chip's link), or null. Never starts a fetch. */
export function useJiraSite(enabled = true): string | null {
  const { data } = useQuery<TicketsData>({
    queryKey: [...queryKeys.tickets, 'peek'],
    queryFn: api.ticketsPeek,
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
    enabled: enabled && getCurrentRepo() !== null,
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

/** GET /api/worktrees: the chat worktrees on this machine (Health). */
export function useWorktrees(enabled = true) {
  return useQuery<WorktreeRow[]>({
    queryKey: queryKeys.worktrees,
    queryFn: api.worktrees,
    staleTime: 15_000,
    enabled,
  });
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
