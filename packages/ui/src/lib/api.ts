import type {
  AccessIssue,
  AgentsChange,
  AgentsPreviewResponse,
  ApiErrorEnvelope,
  ChatCatchUp,
  ChatCommand,
  ChatControls,
  ChatEarlier,
  ClaimBody,
  ChatDetail,
  ChatListItem,
  ChatsResponse,
  DevServer,
  NewChatInfo,
  WorktreeResult,
  WorktreeRow,
  HealthData,
  Diagnostics,
  FileMode,
  FileResponse,
  ImageData,
  InstallBase,
  InstallInfo,
  PairResponse,
  PreviewResponse,
  PickedControls,
  PromptAnswer,
  QueueResponse,
  RemoteInfo,
  SaveRequest,
  SaveResponse,
  SetControlsResponse,
  SetupData,
  TicketsData,
  Overview,
  Preferences,
  Project,
  PullRequest,
  Status,
  TasksData,
} from '@/lib/types';

/** The server's error envelope, raised as an exception. */
export class ApiError extends Error {
  status: number;
  code: string;
  details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const ACCESS_CODES: Record<string, AccessIssue> = {
  'not-paired': 'not-paired',
  'remote-off': 'remote-off',
  'wrong-tailscale-user': 'wrong-tailscale-user',
};
let accessIssue: AccessIssue | null = null;
const accessListeners = new Set<() => void>();

/** Called by the API client and the event stream when this device may not use the server any more. */
export function reportAccessIssue(issue: AccessIssue) {
  if (accessIssue === issue) return;
  accessIssue = issue;
  accessListeners.forEach((fn) => fn());
}

/** For useSyncExternalStore: the reason this device is locked out, or null. */
export const accessIssueStore = {
  subscribe(fn: () => void) {
    accessListeners.add(fn);
    return () => accessListeners.delete(fn);
  },
  get: () => accessIssue,
};

/**
 * The repo the app is showing (the project of the chat, new-chat or Setup view). Per-repo calls go to /api/repos/<repoId>/..., and the
 * app is keyed by it, so every query and event in view belongs to this repo.
 */
let currentRepoId: string | null = null;

export function setCurrentRepo(id: string | null) {
  currentRepoId = id;
}

export const getCurrentRepo = () => currentRepoId;

/** '/api/chats' -> '/api/repos/<current repo>/chats'. */
function repoPath(path: string): string {
  if (!currentRepoId) throw new ApiError(0, 'no-repo', 'No project is selected.');
  return `/api/repos/${encodeURIComponent(currentRepoId)}${path.slice('/api'.length)}`;
}

async function request<T>(
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  body?: unknown,
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(
      0,
      'network',
      'Could not reach the Shipline UI server. Is `npx @forgeyard/shipline ui` still running?',
    );
  }
  if (!res.ok) {
    let envelope: Partial<ApiErrorEnvelope> | null = null;
    try {
      envelope = (await res.json()) as Partial<ApiErrorEnvelope>;
    } catch {
      envelope = null;
    }
    const e = envelope?.error;
    if (e?.code && e.code in ACCESS_CODES) reportAccessIssue(ACCESS_CODES[e.code]);
    throw new ApiError(
      res.status,
      e?.code ?? 'http-error',
      e?.message ?? `Request failed (${res.status})`,
      e?.details,
    );
  }
  return (await res.json()) as T;
}

/** A call to the current repo's routes. */
function repoRequest<T>(
  method: 'GET' | 'POST' | 'PUT' | 'DELETE',
  path: string,
  body?: unknown,
): Promise<T> {
  return request<T>(method, repoPath(path), body);
}

export const api = {
  projects: () => request<Project[]>('GET', '/api/projects'),
  overview: () => request<Overview>('GET', '/api/overview'),
  /** Every chat of every project (the sidebar's flat list). */
  allChats: () => request<ChatListItem[]>('GET', '/api/chats'),
  /** Which project a chat belongs to (404 unknown-chat). */
  chatRepo: (chatId: string) =>
    request<{ repoId: string }>('GET', `/api/chats/${encodeURIComponent(chatId)}/repo`),
  health: () => request<HealthData>('GET', '/api/health'),
  /** The Health page asks about a project that isn't on screen, so these name the repo. */
  statusOf: (repoId: string) =>
    request<Status>('GET', `/api/repos/${encodeURIComponent(repoId)}/status`),
  diagnosticsOf: (repoId: string) =>
    request<Diagnostics>('GET', `/api/repos/${encodeURIComponent(repoId)}/diagnostics`),
  /** Unregisters the project (or dismisses a "Not set up" one). The folder and its task data stay. */
  removeProject: (id: string) =>
    request<{ ok: true }>('DELETE', `/api/projects/${encodeURIComponent(id)}`),
  preferences: () => request<Preferences>('GET', '/api/preferences'),
  setPreferences: (body: Partial<Preferences>) =>
    request<Preferences>('POST', '/api/preferences', body),
  remote: () => request<RemoteInfo>('GET', '/api/remote'),
  setRemote: (enabled: boolean) => request<RemoteInfo>('POST', '/api/remote', { enabled }),
  createPairing: () => request<PairResponse>('POST', '/api/remote/pair'),
  claimPairing: (body: ClaimBody) =>
    request<{ id: string; name: string }>('POST', '/api/remote/claim', body),
  revokeDevice: (id: string) =>
    request<{ ok: true }>('POST', `/api/remote/devices/${encodeURIComponent(id)}/revoke`),
  status: () => repoRequest<Status>('GET', '/api/status'),
  setup: () => repoRequest<SetupData>('GET', '/api/setup'),
  previewSetup: (req: SaveRequest) =>
    repoRequest<PreviewResponse>('POST', '/api/setup/preview', req),
  saveSetup: (req: SaveRequest) => repoRequest<SaveResponse>('POST', '/api/setup/save', req),
  agentsPreview: (req: AgentsChange) =>
    repoRequest<AgentsPreviewResponse>('POST', '/api/setup/agents?preview=1', req),
  agentsApply: (req: AgentsChange) => repoRequest<unknown>('POST', '/api/setup/agents', req),
  installInfo: () => repoRequest<InstallInfo>('GET', '/api/install/info'),
  install: (base: InstallBase) =>
    repoRequest<{ installed: true; nextSteps: string[] }>('POST', '/api/install', { base }),
  tasks: () => repoRequest<TasksData>('GET', '/api/tasks'),
  /** Your open Jira tickets (the cached list; a stale one starts a background fetch). */
  tickets: () => repoRequest<TicketsData>('GET', '/api/tickets'),
  /** What is known about the tickets (the Jira site, mostly), without starting a fetch. */
  ticketsPeek: () => repoRequest<TicketsData>('GET', '/api/tickets?peek=1'),
  /** Starts a fetch whatever the list's age. */
  refreshTickets: () => repoRequest<TicketsData>('POST', '/api/tickets/refresh'),
  /** The pull request of the repo's current branch, or null. */
  /** `fresh` skips the server's 2-minute cache (right after the chat ran `gh pr create`). */
  pr: (fresh = false) =>
    repoRequest<PullRequest | null>('GET', fresh ? '/api/pr?fresh=1' : '/api/pr'),
  file: (path: string, mode: FileMode) =>
    repoRequest<FileResponse>('GET', `/api/file?path=${encodeURIComponent(path)}&mode=${mode}`),
  chats: () => repoRequest<ChatsResponse>('GET', '/api/chats'),
  /** The chat and the last page (200) of its log. */
  chat: (id: string) => repoRequest<ChatDetail>('GET', `/api/chats/${encodeURIComponent(id)}`),
  /** Older entries ("Load earlier"): the last `limit` with pos < `before`. */
  chatEarlier: (id: string, before: number, limit = 200) =>
    repoRequest<ChatEarlier>(
      'GET',
      `/api/chats/${encodeURIComponent(id)}/events?before=${before}&limit=${limit}`,
    ),
  /** What changed in a chat's log after `since`. Names the repo: a reconnect catches up chats that are not on screen. 410 `gap`: load the page again. */
  chatCatchUp: (repoId: string, id: string, since: number, epoch: string) =>
    request<ChatCatchUp>(
      'GET',
      `/api/repos/${encodeURIComponent(repoId)}/chats/${encodeURIComponent(id)}/events?since=${since}&epoch=${encodeURIComponent(epoch)}`,
    ),
  /** One image of a chat, by the reference an entry carries (404: no longer available). */
  chatImage: (id: string, ref: string) =>
    repoRequest<ImageData>(
      'GET',
      `/api/chats/${encodeURIComponent(id)}/images/${encodeURIComponent(ref)}`,
    ),
  /** Sets the message typed ahead (`queueId`: the one being edited; 409 `queue-sent` when it already went out). */
  putQueue: (id: string, text: string, images: ImageData[] = [], queueId?: number) =>
    repoRequest<QueueResponse>('PUT', `/api/chats/${encodeURIComponent(id)}/queue`, {
      text,
      ...(images.length > 0 ? { images } : {}),
      ...(queueId !== undefined ? { id: queueId } : {}),
    }),
  deleteQueue: (id: string, queueId?: number) =>
    repoRequest<{ ok: true }>(
      'DELETE',
      `/api/chats/${encodeURIComponent(id)}/queue${queueId !== undefined ? `?id=${queueId}` : ''}`,
    ),
  /**
   * `repoId` is the project the chat runs in: a new worktree's when another chat was active or the checkout had
   * uncommitted changes. `inCheckout` keeps it in this checkout (resuming the task whose changes those are).
   */
  createChat: (message: string, images: ImageData[] = [], { inCheckout = false } = {}) =>
    repoRequest<{ id: string; repoId: string }>('POST', '/api/chats', {
      message,
      ...(images.length > 0 ? { images } : {}),
      ...(inCheckout ? { inCheckout: true } : {}),
    }),
  sendMessage: (id: string, text: string, images: ImageData[] = []) =>
    repoRequest<{ ok: true }>('POST', `/api/chats/${encodeURIComponent(id)}/message`, {
      text,
      ...(images.length > 0 ? { images } : {}),
    }),
  listCommands: (chatId?: string | null) =>
    repoRequest<{ commands: ChatCommand[] }>(
      'GET',
      `/api/chat/commands${chatId ? `?chat=${encodeURIComponent(chatId)}` : ''}`,
    ),
  getControls: (chatId?: string | null) =>
    repoRequest<ChatControls>(
      'GET',
      `/api/chat/controls${chatId ? `?chat=${encodeURIComponent(chatId)}` : ''}`,
    ),
  setControls: (body: PickedControls & { chat?: string }) =>
    repoRequest<SetControlsResponse>('POST', '/api/chat/controls', body),
  trustRepo: (path: string) =>
    repoRequest<{ trusted: true; takesEffect: string }>('POST', '/api/trust', { path }),
  startShell: (id: string, command: string) =>
    repoRequest<{ runId: string }>('POST', `/api/chats/${encodeURIComponent(id)}/shell`, {
      command,
    }),
  stopShell: (id: string, runId: string) =>
    repoRequest<{ stopped: true }>(
      'POST',
      `/api/chats/${encodeURIComponent(id)}/shell/${encodeURIComponent(runId)}/stop`,
    ),
  /** The Preview tab's dev server of a chat: its state, URL and log. */
  devStatus: (id: string) =>
    repoRequest<DevServer>('GET', `/api/chats/${encodeURIComponent(id)}/dev`),
  devStart: (id: string) =>
    repoRequest<DevServer>('POST', `/api/chats/${encodeURIComponent(id)}/dev`),
  devStop: (id: string) =>
    repoRequest<DevServer>('DELETE', `/api/chats/${encodeURIComponent(id)}/dev`),
  /** `removeWorktree` ends the chat and removes its worktree too (refused when it isn't safe, unless `force`). */
  stopChat: (id: string, opts?: { removeWorktree?: boolean; force?: boolean }) =>
    repoRequest<{ ok: true; worktree?: WorktreeResult }>(
      'POST',
      `/api/chats/${encodeURIComponent(id)}/stop`,
      opts,
    ),
  /** How many chats run here and whether the next one gets a worktree. */
  newInfo: () => repoRequest<NewChatInfo>('GET', '/api/chats/new-info'),
  worktrees: () => request<WorktreeRow[]>('GET', '/api/worktrees'),
  removeWorktree: (repoId: string, force = false) =>
    request<WorktreeResult>(
      'DELETE',
      `/api/worktrees/${encodeURIComponent(repoId)}`,
      force ? { force: true } : {},
    ),
  /** The URL of a file's bytes (task wireframes and images), for an iframe or an img. */
  rawFileUrl: (path: string) => repoPath(`/api/file?path=${encodeURIComponent(path)}&raw=1`),
  interruptChat: (id: string) =>
    repoRequest<{ ok: true }>('POST', `/api/chats/${encodeURIComponent(id)}/interrupt`),
  killChat: (id: string) =>
    repoRequest<{ killed: true }>('POST', `/api/chats/${encodeURIComponent(id)}/kill`),
  /** `sendQueued`: the queued message that was not sent when the chat ended goes out as soon as it is running. */
  continueChat: (id: string, sendQueued = false) =>
    repoRequest<{ ok: true }>(
      'POST',
      `/api/chats/${encodeURIComponent(id)}/continue`,
      sendQueued ? { sendQueued: true } : undefined,
    ),
  answerPrompt: (id: string, answer: PromptAnswer) =>
    repoRequest<{ ok: true }>('POST', `/api/prompts/${encodeURIComponent(id)}`, answer),
};
