import { isDesktop } from '@/lib/desktop';
import type {
  FreshChatView,
  QaCommandsAnswerResult,
  AccessIssue,
  AgentSteps,
  AgentsChange,
  AgentsPreviewResponse,
  AgentStep,
  ApiErrorEnvelope,
  AppInfo,
  BackgroundOutput,
  BackgroundTask,
  ChatAgent,
  FilesTree,
  ChatAnchor,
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
  DiffAgainst,
  FileMode,
  FileResponse,
  ImageData,
  UploadedFile,
  InstallBase,
  InstallInfo,
  MachineCommands,
  MachineRepo,
  MachineAgents,
  LibraryDeletePlan,
  LibraryDraft,
  LibraryItem,
  LibraryKind,
  LibrarySaveBody,
  MachineSettings,
  MachineSettingsEntry,
  OpenFolderResult,
  AccountAction,
  AccountTool,
  AccountsStatus,
  TerminalPreview,
  PairResponse,
  PreviewResponse,
  PickedControls,
  PromptAnswer,
  QaLiveState,
  PrFollowup,
  QueueResponse,
  RemoteInfo,
  SaveRequest,
  SaveResponse,
  SetControlsResponse,
  SetupData,
  AllowedRules,
  TicketsData,
  Overview,
  CreateProjectBody,
  CreateProjectResult,
  FolderlessList,
  Preferences,
  Project,
  UsageFilters,
  UsageGroup,
  UsageRange,
  UsageReport,
  UsageSessionDetail,
  UsageTaskDetail,
  UsageTranscript,
  LiveReviewData,
  LiveReviewListItem,
  LiveReviewSettings,
  ReviewModel,
  ReviewTarget,
  PullRequest,
  Status,
  TasksData,
  WorkflowExportPlan,
  WorkflowExportResult,
  WorkflowExportStage,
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
/**
 * A 412 `claude-*` answer (Claude Code missing, too old or signed out): the desktop app opens its sign-in sheet for it (see
 * components/claude-sheet.tsx). `null` once handled.
 */
export type ClaudeIssue = 'claude-missing' | 'claude-too-old' | 'claude-signed-out';
let claudeIssue: ClaudeIssue | null = null;
const claudeListeners = new Set<() => void>();
let claudeRetry: (() => void) | null = null;
export const claudeIssueStore = {
  subscribe(fn: () => void) {
    claudeListeners.add(fn);
    return () => claudeListeners.delete(fn);
  },
  get: () => claudeIssue,
  set(issue: ClaudeIssue | null) {
    claudeIssue = issue;
    if (issue === null) claudeRetry = null;
    claudeListeners.forEach((fn) => fn());
  },
  /** What the sheet offers once Claude Code is ready again ("Start chat again"): set by the screen whose call failed. */
  setRetry(fn: (() => void) | null) {
    claudeRetry = fn;
  },
  retry: () => claudeRetry,
};
const CLAUDE_CODES = new Set<string>(['claude-missing', 'claude-too-old', 'claude-signed-out']);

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

/** A chat without a folder is served by its own context, `chat-<chatId>` (never in the project list). */
export const isScratchRepo = (repoId: string | null | undefined): boolean =>
  typeof repoId === 'string' && repoId.startsWith('chat-');

/** '/api/chats' -> '/api/repos/<current repo>/chats'. */
function repoPath(path: string): string {
  if (!currentRepoId) throw new ApiError(0, 'no-repo', 'No project is selected.');
  return `/api/repos/${encodeURIComponent(currentRepoId)}${path.slice('/api'.length)}`;
}

async function request<T>(
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  return send<T>(path, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
}

/** One fetch of the server's API: the answer's JSON, or the error envelope raised as an `ApiError`. */
async function send<T>(path: string, init: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { ...init, credentials: 'same-origin' });
  } catch {
    throw new ApiError(
      0,
      'network',
      // The desktop app wording is above; a phone or browser tab reaches the app's server, so it asks to restart the app.
      isDesktop()
        ? 'Lost the connection to Shipline. Try again in a moment; if it keeps happening, quit and reopen the app.'
        : 'Could not reach Shipline. Restart the app.',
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
    if (res.status === 412 && e?.code && CLAUDE_CODES.has(e.code))
      claudeIssueStore.set(e.code as ClaudeIssue);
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
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  path: string,
  body?: unknown,
): Promise<T> {
  // No project selected (a chat without a folder, New chat with No folder): a rejected promise, never a synchronous
  // throw, so a caller's .catch (or React Query) handles it instead of it escaping a render or an effect.
  try {
    return request<T>(method, repoPath(path), body);
  } catch (e) {
    return Promise.reject(e);
  }
}

/** The explorer's query: a range, a grouping and the filters (its chips). */
export interface UsageQuery {
  range: UsageRange;
  group: UsageGroup;
  filters: UsageFilters;
}

/** `range=7d&group=task&repo=...`: the explorer's query string (the API's and the CSV's). */
export function usageQueryString(q: UsageQuery): string {
  const p = new URLSearchParams({ range: q.range, group: q.group });
  for (const [k, v] of Object.entries(q.filters)) if (v) p.set(k, v);
  return p.toString();
}

/** A query string of the given parameters that have a value. */
const idQuery = (o: Record<string, string | undefined>): string =>
  new URLSearchParams(
    Object.entries(o).filter((e): e is [string, string] => Boolean(e[1])),
  ).toString();

/** The review target as the API's parameters: `repoId` with `slug` (a task) or `chatId` (a chat). */
const reviewBody = (t: ReviewTarget) =>
  t.kind === 'task' ? { repoId: t.repoId, slug: t.slug } : { repoId: t.repoId, chatId: t.chatId };
const reviewQuery = (t: ReviewTarget): string => idQuery(reviewBody(t));

export const api = {
  projects: () => request<Project[]>('GET', '/api/projects'),
  overview: () => request<Overview>('GET', '/api/overview'),
  /** Every chat of every project (the sidebar's flat list). */
  allChats: () => request<ChatListItem[]>('GET', '/api/chats'),
  /** Which project a chat belongs to (404 unknown-chat). */
  chatRepo: (chatId: string) =>
    request<{ repoId: string; scratch?: boolean }>(
      'GET',
      `/api/chats/${encodeURIComponent(chatId)}/repo`,
    ),
  /** The desktop app's chats without a folder, newest first, and where a new project starts. */
  folderlessChats: () => request<FolderlessList>('GET', '/api/chats-folderless'),
  /** A new, empty chat without a folder: its `repoId` serves the normal chat routes. */
  newFolderlessChat: () =>
    request<{ id: string; repoId: string }>('POST', '/api/chats-folderless', {}),
  deleteFolderlessChat: (id: string) =>
    request<{ ok: true }>('DELETE', `/api/chats-folderless/${encodeURIComponent(id)}`),
  health: () => request<HealthData>('GET', '/api/health'),
  /** Whether this server is the desktop app's, and the app-wide usage limit (tiny: no process spawns). */
  appInfo: () => request<AppInfo>('GET', '/api/app-info'),
  /** Renames a chat of the current project (1 to 120 characters). */
  renameChat: (id: string, title: string) =>
    repoRequest<{ ok: true; title: string }>('PATCH', `/api/chats/${encodeURIComponent(id)}`, {
      title,
    }),
  /** Deletes a chat of the current project and its Claude transcript. A worktree chat's worktree goes too when it is clean. */
  deleteChat: (id: string) =>
    repoRequest<{ ok: true; worktree?: 'removed' | 'kept'; reason?: string }>(
      'DELETE',
      `/api/chats/${encodeURIComponent(id)}`,
    ),
  /** `renameChat` for a chat of any project (the sidebar's row menu): `repoId` is the chat's own project (`chat-<id>` without a folder). */
  renameChatIn: (repoId: string, id: string, title: string) =>
    request<{ ok: true; title: string }>(
      'PATCH',
      `/api/repos/${encodeURIComponent(repoId)}/chats/${encodeURIComponent(id)}`,
      { title },
    ),
  /** `deleteChat` for a chat of any project (the sidebar's row menu). */
  deleteChatIn: (repoId: string, id: string) =>
    request<{ ok: true; worktree?: 'removed' | 'kept'; reason?: string }>(
      'DELETE',
      `/api/repos/${encodeURIComponent(repoId)}/chats/${encodeURIComponent(id)}`,
    ),
  /** Unregisters the project (or dismisses a "Not set up" one). The folder and its task data stay. */
  removeProject: (id: string) =>
    request<{ ok: true }>('DELETE', `/api/projects/${encodeURIComponent(id)}`),
  /** The desktop app's "Open Folder": opens the folder as a project, or answers `install: true` (the wizard must choose). */
  openFolder: (dir: string, mode?: 'machine') =>
    request<OpenFolderResult>('POST', '/api/projects/open', { dir, ...(mode ? { mode } : {}) }),
  /** The desktop app's accounts & tools: claude, git, gh and Jira. */
  accounts: (fresh = false) =>
    request<AccountsStatus>('GET', `/api/accounts${fresh ? '?fresh=1' : ''}`),
  /** Starts a fix (install, sign in, update, connect...); its progress arrives as `accounts` events. 409 `busy` while another runs. */
  accountAction: (tool: AccountTool, action: AccountAction) =>
    request<{ started: true }>('POST', `/api/accounts/${tool}/${action}`, {}),
  cancelAccountJob: () => request<{ cancelled: boolean }>('POST', '/api/accounts/cancel', {}),
  /** "Initialize git here": `git init` and a first commit in a folder outside git. 409 `git-identity` asks for a name and email. */
  gitInit: (dir: string, identity?: { name: string; email: string }) =>
    request<{ dir: string }>('POST', '/api/projects/git-init', { dir, ...identity }),
  /** A machine project's own commands and terminal toggle. */
  machineRepo: (repoId: string) =>
    request<MachineRepo>('GET', `/api/projects/${encodeURIComponent(repoId)}/machine`),
  setMachineCommands: (
    repoId: string,
    body: { commands: Partial<MachineCommands> } | { redetect: true },
  ) =>
    request<MachineRepo>(
      'PUT',
      `/api/projects/${encodeURIComponent(repoId)}/machine/commands`,
      body,
    ),
  previewMachineTerminal: (repoId: string, on: boolean) =>
    request<TerminalPreview>(
      'PUT',
      `/api/projects/${encodeURIComponent(repoId)}/machine/terminal`,
      { on, preview: true },
    ),
  setMachineTerminal: (repoId: string, on: boolean) =>
    request<MachineRepo>('PUT', `/api/projects/${encodeURIComponent(repoId)}/machine/terminal`, {
      on,
    }),
  /** The machine-wide config.yml and rules.md (Settings > Shipline rules & config). */
  machineSettings: () => request<MachineSettings>('GET', '/api/machine/settings'),
  machineAgents: () => request<MachineAgents>('GET', '/api/machine/agents'),
  /** Drafts an agent or a skill from a description (laptop only). Aborting `signal` cancels the run on the server. */
  libraryDraft: (kind: LibraryKind, description: string, signal?: AbortSignal) =>
    request<LibraryDraft>('POST', '/api/machine/library/draft', { kind, description }, signal),
  /** One item's file for editing; `scope` is `personal`, a project id, or `shipline` (an agent, for Duplicate). */
  libraryItem: (kind: LibraryKind, scope: string, name: string) =>
    request<LibraryItem>(
      'GET',
      `/api/machine/library/item?${new URLSearchParams({ kind, scope, name }).toString()}`,
    ),
  /** Creates (`baseHash: null`) or edits one item. */
  librarySave: (body: LibrarySaveBody) =>
    request<{ hash: string }>('PUT', '/api/machine/library/item', body),
  /** What deleting would do (writes nothing). */
  libraryDeletePlan: (kind: LibraryKind, scope: string, name: string, hash: string) =>
    request<LibraryDeletePlan>('DELETE', '/api/machine/library/item', {
      kind,
      scope,
      name,
      hash,
      dryRun: true,
    }),
  /** Moves the item to the Trash and cleans up the steps that name it. */
  libraryDelete: (kind: LibraryKind, scope: string, name: string, hash: string) =>
    request<{ removedFrom: string[] }>('DELETE', '/api/machine/library/item', {
      kind,
      scope,
      name,
      hash,
    }),
  previewMachineSettings: (files: MachineSettingsEntry[]) =>
    request<PreviewResponse>('POST', '/api/machine/settings/preview', { files }),
  saveMachineSettings: (files: MachineSettingsEntry[]) =>
    request<{ written: { kind: string; hash: string }[] }>('PUT', '/api/machine/settings', {
      files,
    }),
  /** Dismisses the notice that 4.2.0 merged its new step rules into edited rules. */
  dismissRulesNotice: () =>
    request<{ written: { kind: string; hash: string }[] }>('PUT', '/api/machine/settings', {
      dismissNotice: true,
    }),
  preferences: () => request<Preferences>('GET', '/api/preferences'),
  setPreferences: (
    body: Partial<Omit<Preferences, 'chatDefaults'>> & {
      dismissCommittedNotice?: string;
      chatDefaults?: PickedControls;
    },
  ) => request<Preferences>('POST', '/api/preferences', body),
  usage: (q: UsageQuery) => request<UsageReport>('GET', `/api/usage?${usageQueryString(q)}`),
  usageTask: (repoId: string, slug: string) =>
    request<UsageTaskDetail>('GET', `/api/usage/task?${idQuery({ repoId, slug })}`),
  /** One step's section of a task's transcript ('—' is the section of requests with no step). */
  usageTaskTranscript: (repoId: string, slug: string, step: string) =>
    request<UsageTranscript>(
      'GET',
      `/api/usage/task/transcript?${idQuery({ repoId, slug, step })}`,
    ),
  usageSession: (repoId: string, sessionId: string) =>
    request<UsageSessionDetail>('GET', `/api/usage/session?${idQuery({ repoId, sessionId })}`),
  usageSessionTranscript: (repoId: string, sessionId: string) =>
    request<UsageTranscript>(
      'GET',
      `/api/usage/session/transcript?${idQuery({ repoId, sessionId })}`,
    ),
  /** One subagent run's own entries (loaded when its block is opened). */
  usageSubagent: (repoId: string, sessionId: string, agentId: string) =>
    request<UsageTranscript>(
      'GET',
      `/api/usage/subagent?${idQuery({ repoId, sessionId, agentId })}`,
    ),
  /** The explorer's CSV: exactly the rows and columns of the view. */
  usageCsvUrl: (q: UsageQuery) => `/api/usage/export.csv?${usageQueryString(q)}`,
  /** Every task and every task-less chat of every project, newest activity first. */
  liveReviewList: () => request<{ items: LiveReviewListItem[] }>('GET', '/api/live-review/list'),
  /** The Live review mode (On demand or Auto), the daily cap, today's spend and the unseen problems. */
  liveReviewSettings: () => request<LiveReviewSettings>('GET', '/api/live-review/settings'),
  saveLiveReviewSettings: (patch: Partial<Pick<LiveReviewSettings, 'mode' | 'dailyCapUsd'>>) =>
    request<LiveReviewSettings>('PUT', '/api/live-review/settings', patch),
  /** The Live review of a task or of a chat with no task (404 when it no longer exists). */
  liveReview: (t: ReviewTarget) =>
    request<LiveReviewData>('GET', `/api/live-review?${reviewQuery(t)}`),
  /** Asks a question; the answer streams back as SSE `live-review`. */
  sendLiveReview: (t: ReviewTarget, text: string, model: ReviewModel) =>
    request<{ key: string }>('POST', '/api/live-review/message', {
      ...reviewBody(t),
      text,
      model,
    }),
  stopLiveReview: (t: ReviewTarget) =>
    request<Record<string, never>>('POST', '/api/live-review/stop', reviewBody(t)),
  /** Removes the review conversation (the next question starts a new one). */
  startOverLiveReview: (t: ReviewTarget) =>
    request<Record<string, never>>('DELETE', `/api/live-review?${reviewQuery(t)}`),
  remote: () => request<RemoteInfo>('GET', '/api/remote'),
  setRemote: (enabled: boolean) => request<RemoteInfo>('POST', '/api/remote', { enabled }),
  createPairing: () => request<PairResponse>('POST', '/api/remote/pair'),
  claimPairing: (body: ClaimBody) =>
    request<{ id: string; name: string }>('POST', '/api/remote/claim', body),
  revokeDevice: (id: string) =>
    request<{ ok: true }>('POST', `/api/remote/devices/${encodeURIComponent(id)}/revoke`),
  status: () => repoRequest<Status>('GET', '/api/status'),
  setup: () => repoRequest<SetupData>('GET', '/api/setup'),
  allowedRules: () => repoRequest<AllowedRules>('GET', '/api/setup/allowed'),
  removeAllowedRule: (rule: string) =>
    repoRequest<{ removed: boolean; rules: string[] }>('DELETE', '/api/setup/allowed', { rule }),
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
  /** The PR follow-up state of a chat's task (null: nothing to show). */
  prFollowup: (chatId: string) =>
    repoRequest<PrFollowup | null>('GET', `/api/chats/${encodeURIComponent(chatId)}/pr`),
  /**
   * Address them: sends "Address the new PR feedback" to the chat (queued while Claude works). An ended chat is resumed
   * first (`resumed`), and the server sends the message once Claude is running again.
   */
  addressPr: (chatId: string) =>
    repoRequest<{ queued: boolean; sent: boolean; resumed?: boolean }>(
      'POST',
      `/api/chats/${encodeURIComponent(chatId)}/pr/address`,
    ),
  /** A closed PR: finish the task, or keep it open. */
  closePr: (chatId: string, finish: boolean) =>
    repoRequest<PrFollowup>('POST', `/api/chats/${encodeURIComponent(chatId)}/pr/close`, {
      finish,
    }),
  file: (path: string, mode: FileMode, against: DiffAgainst = 'head') =>
    repoRequest<FileResponse>(
      'GET',
      `/api/file?path=${encodeURIComponent(path)}&mode=${mode}${against === 'base' ? '&against=base' : ''}`,
    ),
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
  /** Every message you sent in the chat, loaded or not (the minimap's ticks). */
  chatAnchors: (id: string) =>
    repoRequest<{ anchors: ChatAnchor[] }>('GET', `/api/chats/${encodeURIComponent(id)}/anchors`),
  /** The chat's agents, running ones first. */
  chatAgents: (id: string) =>
    repoRequest<{ agents: ChatAgent[] }>('GET', `/api/chats/${encodeURIComponent(id)}/agents`),
  /** One agent's prompt and a page of its steps (the last 200 before step `before`). */
  chatAgentSteps: (id: string, agentId: string, before?: number) =>
    repoRequest<AgentSteps>(
      'GET',
      `/api/chats/${encodeURIComponent(id)}/agents/${encodeURIComponent(agentId)}${before === undefined ? '' : `?before=${before}`}`,
    ),
  /** The chat's background commands, newest first. */
  chatBackground: (id: string) =>
    repoRequest<{ tasks: BackgroundTask[] }>(
      'GET',
      `/api/chats/${encodeURIComponent(id)}/background`,
    ),
  /** A background task's output from byte `since` (the last 256 KB at most). */
  chatBackgroundOutput: (id: string, taskId: string, since = 0) =>
    repoRequest<BackgroundOutput>(
      'GET',
      `/api/chats/${encodeURIComponent(id)}/background/${encodeURIComponent(taskId)}/output?since=${since}`,
    ),
  /** The live view of a QA run: the run's progress and what the runner last wrote. Mac only (a phone gets 403). */
  qaLive: (id: string, task: string) =>
    repoRequest<QaLiveState>(
      'GET',
      `/api/chats/${encodeURIComponent(id)}/qa-live/${encodeURIComponent(task)}`,
    ),
  /** The latest picture of a QA run; `n` is the state's `frame` number (it only avoids the browser's cache). */
  qaLiveFrameUrl: (id: string, task: string, n: number) =>
    repoPath(
      `/api/chats/${encodeURIComponent(id)}/qa-live/${encodeURIComponent(task)}/frame?n=${n}`,
    ),
  /** One folder of the checkout: folders first, then files. `dir` is repo-relative ('' is the root). */
  filesTree: (dir: string) =>
    repoRequest<FilesTree>('GET', `/api/files/tree?dir=${encodeURIComponent(dir)}`),
  /** One step of an agent with its whole result ("Show all"). */
  chatAgentStep: (id: string, agentId: string, index: number) =>
    repoRequest<{ step: AgentStep }>(
      'GET',
      `/api/chats/${encodeURIComponent(id)}/agents/${encodeURIComponent(agentId)}?step=${index}`,
    ),
  /** One image of a chat, by the reference an entry carries (404: no longer available). */
  chatImage: (id: string, ref: string) =>
    repoRequest<ImageData>(
      'GET',
      `/api/chats/${encodeURIComponent(id)}/images/${encodeURIComponent(ref)}`,
    ),
  /**
   * Uploads one file for the next message (any file Claude can read besides an image): the raw bytes, which the server
   * judges by content. The answer's `id` goes in `files` of the send. 415 `unreadable-file`, 413 `too-large`.
   * `repoId` names the project (or `chat-<id>`) the upload belongs to when it isn't the current one.
   */
  uploadAttachment: (file: File, repoId?: string) => {
    const query = `?name=${encodeURIComponent(file.name || 'file')}`;
    let url: string;
    try {
      url = repoId
        ? `/api/repos/${encodeURIComponent(repoId)}/attachments${query}`
        : repoPath(`/api/attachments${query}`);
    } catch (e) {
      return Promise.reject(e); // no project selected: a failed upload, not a throw
    }
    return send<UploadedFile>(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: file,
    });
  },
  /** The download URL of an attached file (a phone's chip, or any browser's), from the chat's own project. */
  attachmentUrl: (repoId: string, chatId: string, uploadId: string, name: string) =>
    `/api/repos/${encodeURIComponent(repoId)}/chats/${encodeURIComponent(chatId)}/attachments/${encodeURIComponent(uploadId)}/${encodeURIComponent(name)}`,
  /** Sets the message typed ahead (`queueId`: the one being edited; 409 `queue-sent` when it already went out). */
  putQueue: (
    id: string,
    text: string,
    images: ImageData[] = [],
    queueId?: number,
    files: string[] = [],
  ) =>
    repoRequest<QueueResponse>('PUT', `/api/chats/${encodeURIComponent(id)}/queue`, {
      text,
      ...(images.length > 0 ? { images } : {}),
      ...(files.length > 0 ? { files } : {}),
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
  createChat: (
    message: string,
    images: ImageData[] = [],
    {
      inCheckout = false,
      files = [],
      controls,
    }: { inCheckout?: boolean; files?: string[]; controls?: PickedControls } = {},
  ) =>
    repoRequest<{ id: string; repoId: string }>('POST', '/api/chats', {
      message,
      ...(images.length > 0 ? { images } : {}),
      ...(files.length > 0 ? { files } : {}),
      ...(controls && Object.keys(controls).length > 0 ? { controls } : {}),
      ...(inCheckout ? { inCheckout: true } : {}),
    }),
  sendMessage: (id: string, text: string, images: ImageData[] = [], files: string[] = []) =>
    repoRequest<{ ok: true }>('POST', `/api/chats/${encodeURIComponent(id)}/message`, {
      text,
      ...(images.length > 0 ? { images } : {}),
      ...(files.length > 0 ? { files } : {}),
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
  /** Starts Preview with a command confirmed in the card; `save` remembers it (machine.json or the app's override). */
  devCommand: (id: string, body: { command: string; save: boolean }) =>
    repoRequest<DevServer>('POST', `/api/chats/${encodeURIComponent(id)}/dev/command`, body),
  /** The app-local dev command of this repo ('' when none), and its removal. */
  devOverride: () => repoRequest<{ override: string }>('GET', '/api/dev/override'),
  devOverrideRemove: () => repoRequest<{ override: string }>('DELETE', '/api/dev/override'),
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
  /** The commands card: Save (Mac only) or Not now. A refused value answers 400 `bad-command` with `{ field, message }` in `details`. */
  answerCommands: (
    promptId: string,
    body: { action: 'save'; commands: Partial<MachineCommands> } | { action: 'decline' },
  ) => repoRequest<{ ok: true }>('POST', '/api/commands/answer', { promptId, ...body }),
  /** The test-commands card: Run them (`approve`) or Not yet. `changed`: the commands changed while the card was open. */
  answerQaCommands: (promptId: string, action: 'approve' | 'decline') =>
    repoRequest<QaCommandsAnswerResult>('POST', '/api/qa-commands/answer', { promptId, action }),
  /** The fresh-chat card at Verify: Continue in a fresh chat (`accept`: Claude writes the handover note first) or Not now. */
  answerFreshChat: (promptId: string, action: 'accept' | 'decline') =>
    repoRequest<{ ok: true }>('POST', '/api/fresh-chat/answer', { promptId, action }),
  /** Is the fresh-chat line due for this chat? */
  freshChat: (id: string) =>
    repoRequest<FreshChatView>('GET', `/api/chats/${encodeURIComponent(id)}/fresh`),
  /** Continue in a fresh chat (the line after a break): the new chat's id. */
  continueFresh: (id: string) =>
    repoRequest<{ id: string; repoId: string }>(
      'POST',
      `/api/chats/${encodeURIComponent(id)}/fresh`,
    ),
  /** "Not now" on the fresh-chat line. */
  dismissFresh: (id: string) =>
    repoRequest<{ ok: true }>('POST', `/api/chats/${encodeURIComponent(id)}/fresh/dismiss`),
  answerPrompt: (id: string, answer: PromptAnswer) =>
    repoRequest<{ ok: true }>('POST', `/api/prompts/${encodeURIComponent(id)}`, answer),
  /** The header's "Make this a project": opens the "Create a project" card of the folderless chat on screen. */
  offerProject: () => repoRequest<{ id: string }>('POST', '/api/project/offer', {}),
  /** Create: makes the folder, starts git, and moves the chat there (up to about a minute). */
  createProject: (body: CreateProjectBody) =>
    repoRequest<CreateProjectResult>('POST', '/api/project/create', body),
  /** Commit the workflow to the repo (the app): the preview, the run, its progress, and the PR retry. */
  workflowExportPlan: (opts: { base?: string | null; replaceConfig?: boolean } = {}) => {
    const q = new URLSearchParams();
    if (opts.base) q.set('base', opts.base);
    if (opts.replaceConfig) q.set('replaceConfig', '1');
    const qs = q.toString();
    return repoRequest<WorkflowExportPlan>('GET', `/api/workflow-export${qs ? `?${qs}` : ''}`);
  },
  workflowExportRun: (body: { base?: string | null; replaceConfig?: boolean; promptId?: string }) =>
    repoRequest<WorkflowExportResult>('POST', '/api/workflow-export', body),
  workflowExportPr: (body: { base?: string | null; promptId?: string }) =>
    repoRequest<WorkflowExportResult>('POST', '/api/workflow-export/pr', body),
  workflowExportProgress: () =>
    repoRequest<{ running: boolean; stage: WorkflowExportStage | null }>(
      'GET',
      '/api/workflow-export/progress',
    ),
};
