import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { cn } from '@/lib/cn';
import type { ReactNode } from 'react';
import { toast } from 'sonner';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Separator } from '@/components/ui/separator';
import { SidebarTrigger } from '@/components/ui/sidebar';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ApprovalBar } from '@/components/approval-bar';
import { Checkbox } from '@/components/ui/checkbox';
import { panelSections } from '@/lib/panel-sections';
import { ChatRightCard, PanelResizeHandle, TASK_BLOCK_ID } from '@/components/task-panel';
import { useIsMobile } from '@/hooks/use-mobile';
import { ApiError, api, claudeIssueStore, getCurrentRepo } from '@/lib/api';
import { isDesktop, useIsApp } from '@/lib/desktop';
import { chatText } from '@/lib/layout';
import { queryKeys, subscribeChat } from '@/lib/events';
import {
  useChatAgents,
  useChatAnchors,
  isLocalBrowser,
  useAllChats,
  useEditor,
  useJiraSite,
  useAddressPr,
  useClosePr,
  useMediaQuery,
  useNewChatInfo,
  usePrFollowup,
  usePrompts,
  usePullRequest,
  useTasks,
  useWorktrees,
} from '@/lib/queries';
import {
  OVERVIEW,
  cardDefaultOpen,
  changesScopeStore,
  reviewPanel,
  useReviewPanel,
  type PanelItem,
} from '@/lib/review-panel';
import { chatReviewHash } from '@/lib/routes';
import { setViewingChat } from '@/lib/notifications';
import { currentStep } from '@/lib/stages';
import type {
  ChatSummary,
  ChatsResponse,
  ImageData,
  UploadedFile,
  Project,
  PromptEvent,
  QueuedMessage,
  Task,
  NewChatInfo,
  Ticket,
  VersionState,
} from '@/lib/types';
import { chatStore, resultOf, useChatLive } from '@/pages/chat/chat-store';
import { ChatTopBar, ChatTopBarMobile, MobileHeader } from '@/pages/chat/chat-top-bar';
import { Composer, type SendExtra } from '@/pages/chat/composer';
import { parseQuestions } from '@/pages/chat/question-card';
import { DecisionDock } from '@/pages/chat/decision-dock';
import { FreshChatNotice, useFreshChatSwitch } from '@/pages/chat/fresh-chat';
import { MessageList } from '@/pages/chat/message-list';
import {
  ClaudeMissingNotice,
  CommittedOlderNotice,
  FatalNotice,
  LockHeldNotice,
  NotSentNotice,
  NotifyBanner,
  OrphansNotice,
  PrNotice,
  QueuedNotice,
  UsageLimitLine,
} from '@/pages/chat/notices';
import { SessionDetails } from '@/pages/chat/session-details';
import { ticketPrompt } from '@/pages/chat/ticket-picker';
import { ChangesChip, JiraChip } from '@/pages/chat/new-chat-chips';
import { RecentChats, useRecentProjectChats } from '@/pages/chat/recent-chats';
import { WorkflowExportDialog } from '@/pages/chat/workflow-export-dialog';
import { buildItems } from '@/pages/chat/timeline';

/** Why the chat can't be started or continued right now. Cleared by the next success. */
interface Blocker {
  code: string;
  message: string;
  heldBy?: unknown;
}

const NOTE_KEY = 'shipline.chat.terminalNote';

const normDir = (p: string) => p.replace(/\/+$/, '');

/**
 * GET /api/chats/<id>: the last page of the chat's log and the chat's tasks. Shared by the page
 * (right panel) and the open chat; they use one query. Refetched on `tasks` and chat `task` events (see lib/events.ts).
 * The open chat hands the page to the chat store (chatStore.loadPage), which keeps the log up to date from SSE events.
 */
function useChatDetail(id: string | null) {
  return useQuery({
    queryKey: queryKeys.chat(id ?? ''),
    queryFn: () => api.chat(id as string),
    enabled: id !== null,
    gcTime: 0,
    staleTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: false,
  });
}

/** The step the task is at (the current one, else the first pending). */
function currentStepOf(task: Task | undefined) {
  return currentStep(task?.steps) ?? task?.steps.find((s) => s.status === 'pending');
}

/**
 * New chat while other chats run in this project: the next one gets its own git worktree (a new branch from the default
 * branch), or, when Shipline isn't committed there, can't start at all. Said before you write, so it is no surprise: one
 * compact line under the chip row.
 */
function WorktreeNote({
  info,
  projectName,
  creating,
}: {
  info: NewChatInfo | undefined;
  projectName: string | undefined;
  creating: boolean;
}) {
  if (!info || (info.activeChats === 0 && !info.checkoutDirty)) return null;
  const count = info.checkoutDirty
    ? `${projectName ?? 'This folder'} has uncommitted changes`
    : `${info.activeChats} ${info.activeChats === 1 ? 'chat is' : 'chats are'} active${projectName ? ` in ${projectName}` : ''}`;
  const base = info.base.replace(/^origin\//, '') || 'main';
  const detail = info.worktreeWillBeCreated
    ? `${
        info.checkoutDirty
          ? 'They belong to another task, so this chat gets its own worktree'
          : 'Another chat is working in this folder. This one gets its own worktree'
      } (a new branch from ${base}).${info.checkoutDirty ? ' Resume keeps a task in this folder.' : ''}${
        info.copies.length > 0 ? ` It gets a copy of ${info.copies.join(', ')}.` : ''
      }`
    : info.blocked === 'no-shipline'
      ? info.checkoutDirty
        ? `Commit Shipline to ${base} to give new chats their own worktree. Until then a new chat starts on top of these changes.`
        : `Commit Shipline to ${base} first so worktree chats get its hooks. Until then a second chat can't start here.`
      : null;
  return (
    <div
      className={cn(
        'flex flex-col gap-0.5 px-1 text-xs',
        info.blocked && !info.worktreeWillBeCreated ? 'text-destructive' : 'text-muted-foreground',
      )}
      role={info.blocked ? 'alert' : 'note'}
    >
      <p>
        <span className="font-medium">{count}.</span> {detail}
      </p>
      {creating && info.worktreeWillBeCreated && <p role="status">Creating a worktree…</p>}
    </div>
  );
}

/** Unfinished tasks that no active chat is working on, each with a Resume button (new-chat screen). */
function UnfinishedTasks({ tasks, onResume }: { tasks: Task[]; onResume: (task: Task) => void }) {
  if (tasks.length === 0) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm">Unfinished tasks</CardTitle>
      </CardHeader>
      <CardContent>
        <ul className="flex flex-col divide-y">
          {tasks.map((t) => (
            <li key={t.dir} className="flex items-center gap-3 py-2 first:pt-0 last:pb-0">
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{t.title || t.slug}</p>
                <p className="truncate text-xs text-muted-foreground">
                  {t.type ?? 'task'}
                  {' · next: '}
                  {currentStepOf(t)?.name ?? 'nothing'}
                </p>
              </div>
              <Button variant="outline" size="sm" onClick={() => onResume(t)}>
                Resume
              </Button>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}

/** A value kept in this browser's localStorage (null until the user has chosen). */
function useStored(key: string): [string | null, (value: string) => void] {
  const [value, setValue] = useState<string | null>(() => {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  });
  const set = (next: string) => {
    setValue(next);
    try {
      localStorage.setItem(key, next);
    } catch {
      // Private mode: the choice lasts until the page is reloaded.
    }
  };
  return [value, set];
}

const CARD_KEY = 'shipline.chat.card';
const isMac = () => /Mac|iPhone|iPad/i.test(navigator.platform);
/**
 * Width the floating card takes from the right of the chat column: 12px from the edge + 360px wide + 16px of air, so the
 * conversation, the notices and the composer stop short of it. (`pr-[388px]` below is the same number as a class.)
 */
const CARD_RESERVE = 388;

/** Said once: chats started outside the UI aren't in its list. */
function TerminalNote() {
  const [hidden, setHidden] = useState(() => localStorage.getItem(NOTE_KEY) === '1');
  if (hidden) return null;
  return (
    <div className="rounded-md border p-2 text-xs text-muted-foreground">
      Chats you start in a terminal or an IDE aren&apos;t listed here.{' '}
      <button
        type="button"
        className="underline"
        onClick={() => {
          localStorage.setItem(NOTE_KEY, '1');
          setHidden(true);
        }}
      >
        Got it
      </button>
    </div>
  );
}

/** Shown in place of the chat for a repo that hasn't been upgraded: the old hooks write state the chat can't read. */
export default function ChatPage({
  versionState,
  versionMessage = null,
  chats,
  selectedId,
  onSelect,
  onBack,
  project = null,
  onOpenProject,
  newChatTop,
  composerTop,
  onUpdateCommitted,
}: {
  versionState?: VersionState;
  /** The pre-1.0 guidance from /api/status, shown instead of the generic text. */
  versionMessage?: string | null;
  chats: UseQueryResult<ChatsResponse>;
  selectedId: string | null;
  onSelect: (id: string | null) => void;
  /** Phone only: the chat header's back arrow, which goes to the Chats tab. */
  onBack?: () => void;
  /** The project this chat (or the new chat) belongs to: shown next to the title. */
  project?: Project | null;
  /** The project name in the header: opens that project's Setup. */
  onOpenProject?: (repoId: string) => void;
  /** The new-chat screen's project dropdown. */
  newChatTop?: ReactNode;
  /** The desktop app's new-chat screen: the folder chip, just above the message box. */
  composerTop?: ReactNode;
  /** "Update it" on the older-install notice: opens the workflow export for this repo (the export dialog, when not given). */
  onUpdateCommitted?: (repoId: string) => void;
}) {
  const queryClient = useQueryClient();
  const mobile = useIsMobile();
  const inApp = useIsApp();
  const prompts = usePrompts();
  const tasks = useTasks();
  const [blocker, setBlocker] = useState<Blocker | null>(null);
  // The workflow export dialog: opened from the chat header, the older-install notice or Claude's "Commit the workflow" card
  // (`promptId`). Held here, not in the card, so it stays up once the card is answered.
  const [exportDialog, setExportDialog] = useState<{ promptId?: string } | null>(null);
  const openExport = (promptId?: string) => setExportDialog({ promptId });
  const readOnly = versionState === 'repo-newer' || versionState === 'pre-1.0';

  const list = chats.data?.chats ?? [];
  const select = onSelect;
  // A chat without a folder: talks and uses the web; "Make this a project" moves it into a new folder. Its page has no task
  // card, Changes, Preview, worktree, ticket picker or Setup link.
  const scratch = project?.mode === 'scratch';
  // The chat exists in the app's list before its first message; it only has a conversation to show once that is sent.
  const scratchWaiting = scratch && selectedId !== null && chats.isPending;
  const showChat =
    selectedId !== null && !scratchWaiting && (!scratch || list.some((c) => c.id === selectedId));

  /** Maps an API error to UI state. Returns nothing; callers keep their own text on failure. */
  const handleError = (e: unknown) => {
    if (!(e instanceof ApiError)) {
      toast.error('Something went wrong.');
      return;
    }
    const details = (e.details ?? {}) as { chatId?: string; heldBy?: unknown };
    switch (e.code) {
      case 'chat-active':
        if (details.chatId) {
          toast.info('A chat is already active here. Switched to it.');
          select(details.chatId);
        } else toast.error(e.message);
        void queryClient.invalidateQueries({ queryKey: queryKeys.chats });
        break;
      case 'worktree-no-shipline':
        toast.error(e.message, {
          action: details.chatId
            ? { label: 'Go to the active chat', onClick: () => select(details.chatId as string) }
            : undefined,
        });
        break;
      case 'claude-missing':
      case 'claude-too-old':
      case 'claude-signed-out':
        // The desktop app answers these with its sign-in sheet (opened where the call failed), not a notice.
        if (isDesktop()) break;
        setBlocker({ code: e.code, message: e.message, heldBy: details.heldBy });
        break;
      case 'lock-held':
      case 'repo-newer':
      case 'pre-1.0':
        setBlocker({ code: e.code, message: e.message, heldBy: details.heldBy });
        break;
      default:
        toast.error(e.message);
    }
  };

  const [creating, setCreating] = useState(false);
  const newInfo = useNewChatInfo(!selectedId && !readOnly && !scratch);
  const recent = useRecentProjectChats(
    scratch ? null : (project?.worktreeOf ?? project?.id ?? null),
  );

  const startChat = async (
    text: string,
    images: ImageData[],
    opts: SendExtra = {},
  ): Promise<boolean> => {
    setCreating(true);
    try {
      const { id, repoId } = await api.createChat(text, images, opts);
      setBlocker(null);
      // A chat that got its own worktree belongs to another project: the app needs that project (and the chat's entry
      // in the flat list) before it can show it.
      if (repoId !== getCurrentRepo())
        await Promise.all([
          queryClient.refetchQueries({ queryKey: queryKeys.projects }),
          queryClient.refetchQueries({ queryKey: queryKeys.allChats }),
        ]);
      // A chat without a folder keeps its address: the page switches to the conversation once the list has the chat.
      if (scratch) await queryClient.refetchQueries({ queryKey: queryKeys.chats });
      select(id);
      void queryClient.invalidateQueries({ queryKey: queryKeys.chats });
      return true;
    } catch (e) {
      // After the sheet fixes Claude Code, one click starts this chat again.
      if (isDesktop() && e instanceof ApiError && e.code.startsWith('claude-'))
        claudeIssueStore.setRetry(() => void startChat(text, images, opts));
      handleError(e);
      return false;
    } finally {
      setCreating(false);
    }
  };

  const selected = list.find((c) => c.id === selectedId) ?? null;
  // Unfinished tasks that are not the current task of an active chat: offered with Resume on the new-chat screen.
  const busyDirs = new Set(
    list
      .filter((c) => c.status === 'active' && c.task_dir)
      .map((c) => normDir(c.task_dir as string)),
  );
  const resumable = (tasks.data?.tasks ?? []).filter((t) => !busyDirs.has(normDir(t.dir)));

  // Resume on an unfinished task: continue the chat that last worked on it (same Claude session, its messages kept)
  // and ask it to pick the task up again. Only a task no UI chat has worked on (one started in the terminal) gets a
  // new chat. `list` comes newest first, so find() gives the latest chat for the task.
  const resumeTask = async (t: Task) => {
    const text = `Resume the Shipline task ${t.slug}`;
    const dir = normDir(t.dir);
    const prev = list.find(
      (c) =>
        !c.worktreeRemoved &&
        [...(c.task_dirs ?? []), c.task_dir].some((d) => d && normDir(d) === dir),
    );
    if (!prev) return void startChat(text, [], { inCheckout: true });
    // A chat that is running (on another task) or that lives in another project is only opened: sending to it here
    // would cut into its work, or go to the wrong project.
    if (prev.status === 'active' || (prev.worktree_id && prev.worktree_id !== getCurrentRepo())) {
      select(prev.id);
      return;
    }
    setCreating(true);
    try {
      await api.continueChat(prev.id);
      chatStore.resumed(prev.id);
      await api.sendMessage(prev.id, text);
      chatStore.turnStarted(prev.id);
      setBlocker(null);
      select(prev.id);
      void queryClient.invalidateQueries({ queryKey: queryKeys.chats });
    } catch (e) {
      handleError(e);
    } finally {
      setCreating(false);
    }
  };

  // Ticket picked on the new-chat screen: its text goes into the composer (never sent by itself).
  const [picked, setPicked] = useState<{ key: string; nonce: number } | null>(null);
  const [fill, setFill] = useState<{ text: string; nonce: number } | undefined>();
  const pickTicket = (t: Ticket) => {
    const nonce = Date.now();
    setPicked({ key: t.key, nonce });
    setFill({ text: ticketPrompt(t), nonce });
  };

  const olderInstall =
    project?.committedOlder && !scratch ? (
      <CommittedOlderNotice
        line={!selectedId}
        repoId={project.id}
        onUpdate={onUpdateCommitted ?? (isDesktop() ? () => openExport() : undefined)}
      />
    ) : null;
  // The alerts above the conversation (and above the New chat composer). The New chat screen has no terminal hint, and
  // shows the older-install notice as one slim line above the composer instead of here.
  const notices = (
    <>
      {selectedId && !mobile && !scratch && !inApp && <TerminalNote />}
      {selectedId && olderInstall}
      {chats.error && (
        <Alert variant="destructive">
          <AlertTitle>Could not load chats</AlertTitle>
          <AlertDescription>{chats.error.message}</AlertDescription>
        </Alert>
      )}
      {readOnly && (
        <Alert variant="destructive">
          <AlertTitle>Chat is disabled</AlertTitle>
          <AlertDescription>
            {versionState === 'pre-1.0' && versionMessage
              ? versionMessage
              : "This repo was set up with a newer Shipline, so chats can't be started or continued here."}
          </AlertDescription>
        </Alert>
      )}
      {blocker?.code === 'lock-held' && (
        <LockHeldNotice heldBy={blocker.heldBy} message={blocker.message} />
      )}
      {(blocker?.code === 'repo-newer' || blocker?.code === 'pre-1.0') && (
        <Alert variant="destructive">
          <AlertTitle>Chat is disabled</AlertTitle>
          <AlertDescription>{blocker.message}</AlertDescription>
        </Alert>
      )}
    </>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {mobile && !showChat && <MobileHeader onBack={onBack} title="New chat" />}
      {!mobile && scratch && !showChat && (
        <header className="desktop-drag flex h-12 shrink-0 items-center gap-2 border-b px-3">
          <SidebarTrigger />
          <Separator orientation="vertical" className="h-4" />
          <h1 className="text-sm font-semibold">New chat</h1>
        </header>
      )}

      {showChat && selectedId ? (
        <ChatView
          key={selectedId}
          id={selectedId}
          summary={selected}
          project={project}
          scratch={scratch}
          onOpenProject={onOpenProject}
          prompts={prompts.filter((p) => p.chatId === selectedId)}
          readOnly={readOnly}
          blocker={blocker}
          notices={notices}
          onNewChat={() => select(null)}
          onOpenChat={select}
          onBack={onBack}
          onCommitWorkflow={openExport}
          onError={handleError}
          onOk={() => setBlocker(null)}
        />
      ) : scratchWaiting ? null : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div
            className={cn(
              'mx-auto flex w-full max-w-[calc(760px+3rem)] flex-col gap-3',
              mobile ? 'px-3 py-3' : 'px-6 pt-[15vh] pb-8',
            )}
          >
            {notices}
            {blocker?.code.startsWith('claude-') ? (
              <ClaudeMissingNotice code={blocker.code} message={blocker.message} />
            ) : (
              <>
                {newChatTop}
                {scratch && (
                  <p className="text-sm text-muted-foreground">
                    Talk it through with Claude. This chat has no folder: Claude can search the web
                    and read what you attach, but it can&apos;t change files. When you want
                    something built, it offers to create a project for it.
                  </p>
                )}
                <UsageLimitLine />
                {olderInstall}
                <Composer
                  disabled={readOnly}
                  chatId={null}
                  sharedDraft={Boolean(composerTop)}
                  fill={fill}
                  hint={
                    creating && newInfo.data?.worktreeWillBeCreated
                      ? 'Creating a worktree…'
                      : undefined
                  }
                  below={
                    !scratch && (
                      <div className="flex flex-wrap items-center gap-2 pt-1">
                        {composerTop}
                        {!readOnly && newInfo.data?.checkoutDirty && (
                          <ChangesChip changes={tasks.data?.changes ?? []} />
                        )}
                        {!readOnly && (
                          <>
                            <span className="flex-1" />
                            <JiraChip selectedKey={picked?.key ?? null} onPick={pickTicket} />
                          </>
                        )}
                      </div>
                    )
                  }
                  onSend={startChat}
                />
                {!readOnly && !scratch && (
                  <WorktreeNote
                    info={newInfo.data}
                    projectName={project?.name}
                    creating={creating}
                  />
                )}
                {!scratch && (
                  <RecentChats
                    title={`Recent in ${project?.name ?? 'this project'}`}
                    rows={recent}
                  />
                )}
                {!scratch && (
                  <UnfinishedTasks tasks={resumable} onResume={(t) => void resumeTask(t)} />
                )}
              </>
            )}
          </div>
        </div>
      )}
      {isDesktop() && (
        <WorkflowExportDialog
          open={exportDialog !== null}
          onOpenChange={(open) => {
            if (!open) setExportDialog(null);
          }}
          repoName={project?.name ?? 'this repo'}
          promptId={exportDialog?.promptId}
          onCancel={() => {
            const promptId = exportDialog?.promptId;
            // A card behind the dialog: Cancel answers it, so Claude's call gets "cancelled".
            if (promptId) void api.answerPrompt(promptId, { decision: 'deny' }).catch(() => {});
          }}
        />
      )}
    </div>
  );
}

function ChatView({
  id,
  summary,
  project,
  scratch,
  onOpenProject,
  prompts,
  readOnly,
  blocker,
  notices,
  onNewChat,
  onOpenChat,
  onBack,
  onCommitWorkflow,
  onError,
  onOk,
}: {
  id: string;
  summary: ChatSummary | null;
  project?: Project | null;
  /** A chat without a folder (see ChatPage). */
  scratch: boolean;
  onOpenProject?: (repoId: string) => void;
  prompts: PromptEvent[];
  readOnly: boolean;
  blocker: Blocker | null;
  /** The page's alerts (disabled chat, lock held, ...), shown above the conversation. */
  notices: ReactNode;
  onNewChat: () => void;
  /** Opens another chat (the fresh chat that continues this one). */
  onOpenChat: (id: string) => void;
  onBack?: () => void;
  /** Opens the workflow export dialog (for a "Commit the workflow" card, with its prompt id). */
  onCommitWorkflow: (promptId?: string) => void;
  onError: (e: unknown) => void;
  onOk: () => void;
}) {
  const queryClient = useQueryClient();
  const mobile = useIsMobile();
  const live = useChatLive(id);
  const detail = useChatDetail(id);
  // Claude wrote the handover note at Verify and its turn ended: the server started the fresh chat; open it.
  useFreshChatSwitch(id, onOpenChat);
  const repoId = getCurrentRepo();
  const tasksQuery = useTasks();
  // The right card sits beside the column from 1200px; below that it overlays the transcript (a sheet on a phone).
  const wide = useMediaQuery('(min-width: 1200px)');
  const [cardPref, setCardPref] = useStored(CARD_KEY);
  const [overlayOpen, setOverlayOpen] = useState(false);
  const panel = useReviewPanel();
  const rowRef = useRef<HTMLDivElement>(null);
  // The panel's tabs are remembered per chat: this chat's come back, and nothing counts as "closed by you" from another.
  // (The phone's sheet remembers nothing; `configure` runs first so `enter` knows.)
  useEffect(() => {
    reviewPanel.configure({ hidden: reviewPanelHidden.current, phone: mobile });
    reviewPanel.enter(repoId, id);
    return () => reviewPanel.reset();
  }, [id, repoId]);

  // Every page load (open, refetch after a task or turn event) goes to the store, which merges it with what streamed in.
  useEffect(() => {
    if (detail.data && repoId) chatStore.loadPage(id, repoId, detail.data);
  }, [id, repoId, detail.data]);
  // Prompts of the chat on screen do not notify while the tab is in front.
  useEffect(() => {
    setViewingChat(id);
    return () => setViewingChat(null);
  }, [id]);

  const chat = detail.data?.chat ?? summary;
  const items = useMemo(() => buildItems(live.entries, live.shells), [live.entries, live.shells]);
  // Your messages (the minimap's ticks) and the chat's agents (cards, header, Agents tab). The `agents` and `chat` SSE
  // events keep both current (lib/events.ts); a rebuilt log (another epoch: a terminal turn) asks for the ticks again.
  const anchors = useChatAnchors(id);
  const agentsQuery = useChatAgents(id);
  const agents = useMemo(() => agentsQuery.data?.agents ?? [], [agentsQuery.data]);
  const epochSeen = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (
      epochSeen.current !== undefined &&
      live.epoch !== undefined &&
      epochSeen.current !== live.epoch
    )
      void queryClient.invalidateQueries({ queryKey: queryKeys.chatAnchors(id) });
    if (live.epoch !== undefined) epochSeen.current = live.epoch;
  }, [live.epoch, id, queryClient]);
  const result = useMemo(() => resultOf(live), [live]);
  const queue: QueuedMessage | null = live.queue ?? detail.data?.queue ?? null;

  const ended = live.ended ?? chat?.status === 'ended';
  const busy = live.busy ?? chat?.busy ?? false;
  const busySince = live.busySince ?? chat?.busySince ?? null;
  const chatTask = detail.data?.tasks?.find(
    (t) => chat?.task_dir && normDir(t.dir) === normDir(chat.task_dir),
  );
  // The card shows only the chat's current task, never the others it touched earlier.
  const chatTasks = chatTask ? [chatTask] : [];
  const hasTask = chatTasks.length > 0 || Boolean(chat?.task_dir);
  const branch = tasksQuery.data?.branch ?? null;
  const pr = usePullRequest(branch);
  // The PR watcher's state for the chat's task (new feedback, a closed or merged PR).
  const prFollow = usePrFollowup(id, hasTask);
  const addressPr = useAddressPr(id);
  const closePr = useClosePr(id);
  // `gh pr create` finished in this chat: ask for the PR at once (past the server's cache) instead of waiting for the
  // 2-minute refresh. The calls already in the log when the chat opened are only the baseline.
  const prSeen = useRef<{ chat: string; ids: Set<string> } | null>(null);
  useEffect(() => {
    if (!live.loaded) return;
    const before = prSeen.current?.chat === id ? prSeen.current.ids : null;
    const ids = new Set<string>();
    let fresh = false;
    for (const it of items) {
      if (it.kind !== 'tool' || it.name !== 'Bash' || !it.result || it.result.isError || it.outcome)
        continue;
      const cmd = (it.input as { command?: unknown } | null)?.command;
      if (typeof cmd !== 'string' || !/\bgh\s+pr\s+create\b/.test(cmd)) continue;
      ids.add(it.id);
      if (before && !before.has(it.id)) fresh = true;
    }
    prSeen.current = { chat: id, ids };
    if (!fresh) return;
    api
      .pr(true)
      .then((found) => queryClient.setQueryData([...queryKeys.pr, branch], found))
      .catch(() => void queryClient.invalidateQueries({ queryKey: queryKeys.pr }));
  }, [items, live.loaded, id, branch]);
  const jiraSite = useJiraSite(Boolean(chatTask?.key));
  const editor = useEditor();
  // Beside the column the panel follows the remembered toggle (open by default in every repo chat; a chat without a folder has
  // no panel until it has a subagent); over it, it starts closed every time. Hidden (beside the column only): auto-open
  // shows the pill instead of opening it.
  const sideBySide = wide && !mobile;
  const panelAvailable = !scratch || agents.length > 0;
  const cardOpen = !panelAvailable
    ? false
    : sideBySide
      ? (cardPref ??
          (cardDefaultOpen({ folderless: scratch, agents: agents.length }) ? 'open' : 'closed')) ===
        'open'
      : overlayOpen;
  const reviewPanelHidden = useRef(false);
  reviewPanelHidden.current = sideBySide && !cardOpen;
  useEffect(() => {
    reviewPanel.configure({ hidden: sideBySide && !cardOpen, phone: mobile });
  }, [sideBySide, cardOpen, mobile]);
  // Opening an item grows the card into the expanded panel (not on a phone, where the sheet shows it full screen).
  const expandedPanel = !mobile && panel.size !== 'compact' && (!wide || cardOpen);
  const toggleCard = () => {
    if (!panelAvailable) return;
    if (sideBySide) setCardPref(cardOpen ? 'closed' : 'open');
    else if (expandedPanel) {
      reviewPanel.back();
      setOverlayOpen(false);
    } else setOverlayOpen(!overlayOpen);
  };
  const showCard = () => {
    if (sideBySide) setCardPref('open');
    else setOverlayOpen(true);
  };
  const openItem = (item: PanelItem) => {
    showCard();
    reviewPanel.configure({ hidden: false, phone: mobile });
    reviewPanel.open(item);
  };
  // The header's agent count, and "Open in the panel" on an Agents card: a subagent's tab (the running one, else the latest).
  const openAgent = (agentId?: string) => {
    const target =
      agentId ?? (agents.find((a) => a.state === 'running') ?? agents[agents.length - 1])?.agentId;
    if (target) openItem({ kind: 'agent', agentId: target });
    else showCard();
  };
  // The header's step chip: the Overview shows (the card is opened when it was hidden) and scrolls to the task block.
  const showTask = () => {
    showCard();
    panelSections.setTask(true);
    reviewPanel.configure({ hidden: false, phone: mobile });
    if (panel.size !== 'compact' || mobile) reviewPanel.select(OVERVIEW);
    setTimeout(
      () =>
        document
          .getElementById(TASK_BLOCK_ID)
          ?.scrollIntoView({ block: 'start', behavior: 'smooth' }),
      80,
    );
  };
  // Preview started or adopted a dev server by itself (Claude tried to start one): the panel opens the Preview tab.
  const showCardRef = useRef(showCard);
  showCardRef.current = showCard;
  useEffect(
    () =>
      subscribeChat((e) => {
        if (e.kind !== 'dev-auto' || e.chatId !== id) return;
        showCardRef.current();
        reviewPanel.configure({ hidden: false, phone: mobile });
        reviewPanel.autoOpen({ kind: 'preview' }, 'Preview opened: the dev server is running');
      }),
    [id, mobile],
  );
  const closeCard = () => {
    if (sideBySide) setCardPref('closed');
    else {
      setOverlayOpen(false);
      reviewPanel.back();
    }
  };
  // Cmd+B (Ctrl+B elsewhere) shows and hides the panel, unless a field (the composer) has focus.
  useEffect(() => {
    if (mobile) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'b' || e.shiftKey || e.altKey || e.defaultPrevented) return;
      if (!(isMac() ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey)) return;
      const t = e.target;
      if (
        t instanceof HTMLElement &&
        (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))
      )
        return;
      e.preventDefault();
      toggleRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobile]);
  const toggleRef = useRef(toggleCard);
  toggleRef.current = toggleCard;
  // Over the transcript the card closes on Esc.
  useEffect(() => {
    if (!overlayOpen || (wide && !mobile) || mobile) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      setOverlayOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [overlayOpen, wide, mobile]);
  // ---- The review panel: when it opens by itself, the quote, the approval bar ----
  const taskDir = chatTask ? normDir(chatTask.dir) : null;
  const fixedPrompt = ended ? undefined : prompts.find((p) => p.fixed);
  const fixedId = fixedPrompt?.id;
  const fixedKind = fixedPrompt?.fixed;
  // The path a task document opens by: its repo path when it lives in the repo, else the task folder.
  const docPath = (name: string) =>
    chatTask?.files.find((f) => f.name === name)?.repoPath ?? `${taskDir}/${name}`;
  // The plan question opens plan.md; "ready to commit" opens the Changes diff. Focus never moves.
  useEffect(() => {
    if (!fixedId) return;
    if (fixedKind === 'plan' && taskDir)
      reviewPanel.autoOpen(
        { kind: 'doc', path: docPath('plan.md'), name: 'plan.md' },
        'Plan ready to review',
      );
    else if (fixedKind === 'commit') {
      // "All changes" is what the pull request will contain.
      changesScopeStore.set('all');
      reviewPanel.autoOpen({ kind: 'changes' }, 'Ready to commit: the changes are open for review');
    }
  }, [fixedId, fixedKind, taskDir]);
  // verification.md and wireframes.html being written (or rewritten) open too. The first load of the task's files is
  // only the baseline: documents that were already there are history.
  const seenFiles = useRef<{ dir: string; files: Map<string, string | number> } | null>(null);
  useEffect(() => {
    if (!chatTask || !taskDir) return;
    const files = new Map(chatTask.files.map((f) => [f.name, f.mtime]));
    const prev =
      seenFiles.current && seenFiles.current.dir === taskDir ? seenFiles.current.files : null;
    seenFiles.current = { dir: taskDir, files };
    if (!prev) return;
    for (const name of ['verification.md', 'wireframes.html']) {
      const m = files.get(name);
      if (m !== undefined && m !== prev.get(name))
        reviewPanel.autoOpen(
          { kind: 'doc', path: docPath(name), name },
          name === 'verification.md'
            ? 'Verification ready to review'
            : 'Wireframes ready to review',
        );
    }
  }, [chatTask, taskDir]);
  // The phone's sheet follows the panel.
  useEffect(() => {
    if (mobile && panel.size !== 'compact') setOverlayOpen(true);
  }, [mobile, panel.size]);
  // Esc collapses the panel (full width to expanded, expanded to compact). An open dialog takes it first; so does a
  // permission prompt's Deny row (it stops the key itself). Registered before the interrupt handler so it wins.
  useEffect(() => {
    if (panel.size === 'compact' || mobile) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (document.querySelector('[role="dialog"][data-state="open"], [role="menu"]')) return;
      if (reviewPanel.collapse()) e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [panel.size, mobile]);
  // "Ask Claude about this": the quote goes into the composer, kept beside what is typed; nothing is sent.
  const quote = (text: string) => {
    setFill({ text, nonce: Date.now(), append: true });
    if (mobile) {
      reviewPanel.back();
      setOverlayOpen(false);
    }
  };
  const item = panel.item;
  const approvalHere =
    fixedPrompt &&
    item &&
    // The plan is a doc named plan.md: in the task folder, or at its repo path (docs/plans/<task>.md).
    ((fixedKind === 'plan' &&
      item.kind === 'doc' &&
      (/(^|\/)plan\.md$/.test(item.path) || item.path === docPath('plan.md'))) ||
      (fixedKind === 'commit' && item.kind === 'changes'));
  const missing = blocker?.code.startsWith('claude-') ? blocker : null;
  // The same pending prompt is a card in the composer's decision dock. The bar is only for when that dock isn't on screen:
  // the panel at full width (it hides the chat column) and the phone's overlay (it covers the composer).
  const dockShown =
    !mobile &&
    !(expandedPanel && panel.size === 'full') &&
    !missing &&
    live.fatal?.reason !== 'resume-failed';
  const approval =
    !dockShown && approvalHere && fixedPrompt && parseQuestions(fixedPrompt.input) ? (
      <ApprovalBar
        prompt={fixedPrompt}
        onNotYet={() => {
          setComposerHint({
            text:
              fixedKind === 'plan'
                ? 'What should change in the plan?'
                : 'What should change before committing?',
            nonce: Date.now(),
          });
          if (mobile) {
            reviewPanel.back();
            setOverlayOpen(false);
          }
        }}
      />
    ) : null;

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.chats });
    void queryClient.invalidateQueries({ queryKey: queryKeys.chat(id) });
  };

  // The message typed ahead is edited by taking its text back into the box; the next Queue replaces it.
  const [editing, setEditing] = useState<QueuedMessage | null>(null);
  const [fill, setFill] = useState<
    { text: string; nonce: number; append?: boolean; files?: UploadedFile[] } | undefined
  >();
  const [resuming, setResuming] = useState(false);
  // "Not yet" on an approval: the composer is focused, with a hint about what to say.
  const [composerHint, setComposerHint] = useState<{ text: string; nonce: number } | null>(null);

  // Claude is working: the message waits on the server and goes out when the turn is over.
  const queueMessage = async (
    text: string,
    images: ImageData[],
    files: string[] = [],
  ): Promise<boolean> => {
    try {
      const r = await api.putQueue(id, text, images, editing?.id, files);
      chatStore.setQueue(id, r.queue);
      if (r.sent) chatStore.turnStarted(id); // the turn had just ended: it went out at once
      setEditing(null);
      onOk();
      return true;
    } catch (e) {
      if (e instanceof ApiError && e.code === 'queue-sent') {
        toast.info('The queued message was already sent.');
        setEditing(null);
        chatStore.setQueue(id, null);
        return false;
      }
      if (e instanceof ApiError && e.code === 'chat-ended') refresh();
      onError(e);
      return false;
    }
  };

  const send = async (
    text: string,
    images: ImageData[] = [],
    extra: SendExtra = {},
  ): Promise<boolean> => {
    if (busy && !ended) return queueMessage(text, images, extra.files);
    // An ended chat is continued first (with the model / effort picked in the composer), then the message goes out.
    if (ended) {
      try {
        await api.continueChat(id);
        chatStore.resumed(id);
        refresh();
      } catch (e) {
        onError(e);
        return false;
      }
    }
    try {
      await api.sendMessage(id, text, images, extra.files);
      chatStore.turnStarted(id); // the server echoes the message to every tab; this only covers the gap before `busy` arrives
      setComposerHint(null);
      onOk();
      return true;
    } catch (e) {
      // 409 busy means a turn is running that this page did not know about.
      chatStore.setBusy(id, e instanceof ApiError && e.code === 'busy');
      if (e instanceof ApiError && e.code === 'chat-ended') {
        refresh();
      }
      onError(e);
      return false;
    }
  };

  const editQueue = () => {
    if (!queue) return;
    setEditing(queue);
    setFill({ text: queue.text, nonce: Date.now(), files: queue.files });
  };

  const cancelQueue = async () => {
    try {
      await api.deleteQueue(id, queue?.id);
      chatStore.setQueue(id, null);
      setEditing(null);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'queue-sent') {
        toast.info('The queued message was already sent.');
        chatStore.setQueue(id, null);
        setEditing(null);
      } else onError(e);
    }
  };

  // The chat ended with a message still queued: resume the chat and the server sends it (attachments included).
  const resumeAndSend = async () => {
    setResuming(true);
    try {
      await api.continueChat(id, true);
      chatStore.resumed(id);
      refresh();
    } catch (e) {
      onError(e);
    } finally {
      setResuming(false);
    }
  };

  // Address them: a running chat gets the message; an ended chat is resumed by the server, which then sends it.
  const addressPrNow = () =>
    addressPr.mutate(undefined, {
      onSuccess: (r) => {
        if (!r.resumed) return;
        chatStore.resumed(id);
        refresh();
      },
    });

  // Interrupt ends the current turn (the chat stays active). One request at a time; a failure is shown, never silent.
  const interruptingNow = useRef(false);
  const [interrupting, setInterrupting] = useState(false);
  const interrupt = useCallback(async () => {
    if (interruptingNow.current) return;
    interruptingNow.current = true;
    setInterrupting(true);
    try {
      await api.interruptChat(id);
    } catch (err) {
      if (!(err instanceof ApiError && err.code === 'not-busy'))
        // not-busy: the turn just ended
        toast.error(err instanceof Error ? err.message : 'Could not interrupt Claude.');
    } finally {
      interruptingNow.current = false;
      setInterrupting(false);
    }
  }, [id]);

  // Esc interrupts the current turn. Not when something else already took the key: the composer's slash menu or a
  // permission card's deny field (defaultPrevented) or an open dialog or sheet, which close on Esc as usual.
  const canInterrupt = busy && !ended;
  const waitingNow = !ended && prompts.length > 0;
  useEffect(() => {
    if (!canInterrupt) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (document.querySelector('[role="dialog"][data-state="open"]')) return;
      if (document.querySelector('[data-card-overlay]')) return; // Esc closes the card over the transcript first
      // A waiting prompt's Esc is its Deny row's: a stray Esc must neither deny nor interrupt (interrupting denies it).
      if (waitingNow) return;
      void interrupt();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [canInterrupt, interrupt, waitingNow]);

  // "Load earlier": the entries before the first one this page holds.
  const loadEarlier = async () => {
    const s = chatStore.get(id);
    if (s.loadingEarlier || !s.hasEarlier || s.entries.length === 0) return;
    chatStore.setLoadingEarlier(id, true);
    try {
      const r = await api.chatEarlier(id, s.entries[0].pos);
      // Nothing came back although the server says there is more (entries that left its memory): stop asking.
      chatStore.prependEarlier(id, r.entries, r.entries.length > 0 && r.hasEarlier);
    } catch (e) {
      chatStore.setLoadingEarlier(id, false);
      toast.error(e instanceof Error ? e.message : 'Could not load earlier messages.');
    }
  };

  const [endOpen, setEndOpen] = useState(false);
  // A chat in its own worktree can take the worktree with it. The box starts ticked only when that is safe (no
  // uncommitted work, and the branch merged or pushed); otherwise it says why, and ticking it warns again.
  const inWorktree = Boolean(detail.data?.chat.worktree_id ?? summary?.worktree_id);
  const worktrees = useWorktrees(endOpen && inWorktree);
  const wtRow = inWorktree ? worktrees.data?.find((w) => w.repoId === repoId) : undefined;
  const [removeWt, setRemoveWt] = useState(false);
  useEffect(() => {
    if (!endOpen || !inWorktree) return;
    void worktrees
      .refetch()
      .then((r) => setRemoveWt(Boolean(r.data?.find((w) => w.repoId === repoId)?.safe)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [endOpen]);

  const stop = async () => {
    setEndOpen(false);
    try {
      const r = await api.stopChat(
        id,
        inWorktree
          ? { removeWorktree: removeWt, force: removeWt && wtRow?.safe === false }
          : undefined,
      );
      if (r.worktree) {
        if (r.worktree.removed)
          toast.success(
            r.worktree.reason ? `Worktree removed. ${r.worktree.reason}` : 'Worktree removed.',
          );
        else toast.info(`Worktree kept${r.worktree.reason ? `: ${r.worktree.reason}` : ''}.`);
      }
      refresh();
    } catch (e) {
      onError(e);
    }
  };

  // Rename (the ⋯ menu's dialog) and Delete (asks first). Delete removes the conversation, here and from Claude's history.
  const rename = async (title: string) => {
    try {
      await api.renameChat(id, title);
      refresh();
      void queryClient.invalidateQueries({ queryKey: queryKeys.allChats });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't rename the chat.");
      throw e;
    }
  };
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const deletedHere = useRef(false);
  // Deleted from another window or a phone: the chat list loses it, the open page asks again, gets 404 and moves to New chat.
  const allChats = useAllChats();
  const inList = allChats.data ? allChats.data.some((c) => c.id === id) : true;
  useEffect(() => {
    if (!inList && !scratch && !deletedHere.current) void detail.refetch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [inList]);
  const gone = detail.error instanceof ApiError && detail.error.status === 404;
  useEffect(() => {
    if (!gone || deletedHere.current) return;
    toast.info('This chat was deleted.');
    onNewChat();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gone]);
  const deleteChat = async () => {
    setDeleting(true);
    deletedHere.current = true;
    try {
      // A chat without a folder keeps its own route (its folder and store go too).
      const r = scratch ? await api.deleteFolderlessChat(id) : await api.deleteChat(id);
      setDeleteOpen(false);
      void queryClient.invalidateQueries({ queryKey: queryKeys.allChats });
      void queryClient.invalidateQueries({ queryKey: queryKeys.folderless });
      void queryClient.invalidateQueries({ queryKey: queryKeys.projects });
      onNewChat();
      const kept = 'worktree' in r && r.worktree === 'kept';
      if (kept)
        toast.info(
          `Chat deleted. Its worktree has changes, so it was kept${'reason' in r && r.reason ? ` (${r.reason})` : ''}.`,
        );
      else toast.success('Chat deleted.');
    } catch (e) {
      deletedHere.current = false;
      toast.error(e instanceof Error ? e.message : "Couldn't delete the chat.");
    } finally {
      setDeleting(false);
    }
  };

  const [killing, setKilling] = useState(false);
  const killOrphans = async () => {
    setKilling(true);
    try {
      await api.killChat(id);
      chatStore.clearOrphans(id);
    } catch (e) {
      // 404: nothing was left (they ended on their own), so the notice can go either way.
      if (e instanceof ApiError && e.status === 404) chatStore.clearOrphans(id);
      else onError(e);
    } finally {
      setKilling(false);
    }
  };

  if (detail.error && !chat) {
    return (
      <Alert variant="destructive">
        <AlertTitle>Could not open this chat</AlertTitle>
        <AlertDescription>{detail.error.message}</AlertDescription>
      </Alert>
    );
  }

  const cardProps = {
    tasks: chatTasks,
    currentDir: chat?.task_dir,
    changes: tasksQuery.data?.changes ?? [],
    branchChanges: tasksQuery.data?.branchChanges ?? null,
    chatId: id,
    fallbackStat: tasksQuery.data?.diffStat ?? null,
    waiting: prompts.length > 0 && !ended,
    busy: busy && !ended,
    pr: pr.data ?? null,
    prFollowup: prFollow.data ?? null,
    onAddressPr: addressPrNow,
    prEnded: Boolean(ended),
    onOpenSetup: onOpenProject && repoId ? () => onOpenProject(repoId) : undefined,
    onHide: closeCard,
    onQuote: quote,
    approval,
    agents,
    folderless: scratch,
  };
  const topBar = {
    title: chat?.title || 'Chat',
    ended: Boolean(ended),
    project: project ?? null,
    onOpenProject,
    task: chatTask,
    branch,
    pr: pr.data,
    jiraSite,
    editor,
    cardOpen: cardOpen || expandedPanel,
    onToggleCard: toggleCard,
    chatId: id,
    busy: busy && !ended,
    created: chat?.created,
    lastTurnAt: chat?.last_turn_at ?? chat?.last_active,
    usageRepoId: repoId,
    result,
    onCompact: () => void send('/compact'),
    panelAvailable,
    onOpenTask: showTask,
    pill: panel.pill && !expandedPanel ? panel.pill : null,
    onOpenPill: () => {
      showCard();
      reviewPanel.openPill();
    },
    details: ({ layout, onDone }: { layout: 'row' | 'list'; onDone?: () => void }) => (
      <SessionDetails
        chatId={id}
        repoId={repoId}
        busy={busy && !ended}
        busySince={busySince}
        activeMs={live.activeMs ?? detail.data?.chat.activeMs}
        agents={agents}
        result={result}
        onOpenAgents={() => {
          onDone?.();
          openAgent();
        }}
        layout={layout}
      />
    ),
    onEndChat: () => setEndOpen(true),
    reviewHref: !scratch && repoId && chat ? chatReviewHash(repoId, chat.id, chat.task_dir) : null,
    onBack,
    scratch,
    // "Make this a project": the card arrives as a prompt over the event stream (the dock shows it).
    onMakeProject: () => {
      api.offerProject().catch((e) => onError(e));
    },
    makeProjectDisabled: !chat || (busy && !ended),
    // "Commit workflow to repo…": the desktop app's repo chats (the app's own setup is what gets exported).
    onCommitWorkflow:
      isDesktop() && !scratch && project?.mode === 'machine' ? () => onCommitWorkflow() : undefined,
    onRename: rename,
    // A paired phone may rename but not delete (the server refuses it too).
    onDelete: isLocalBrowser() ? () => setDeleteOpen(true) : undefined,
  };
  const inline = wide && !mobile && cardOpen && !expandedPanel;
  const overlay = !wide && !mobile && cardOpen && !expandedPanel;
  const waiting = !ended && prompts.length > 0;

  return (
    <>
      {mobile ? <ChatTopBarMobile {...topBar} /> : <ChatTopBar {...topBar} />}

      {/* Said politely, once: the panel opened by itself (it never moves focus). */}
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {panel.announcement?.text}
      </div>

      <Dialog open={endOpen} onOpenChange={setEndOpen}>
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>End this chat?</DialogTitle>
            <DialogDescription>
              Claude&apos;s process is stopped; you can resume it later.
            </DialogDescription>
          </DialogHeader>
          {inWorktree && (
            <div className="flex items-start gap-2 text-sm">
              <Checkbox
                id="remove-worktree"
                checked={removeWt}
                onCheckedChange={(on) => setRemoveWt(on === true)}
                aria-describedby="remove-worktree-note"
              />
              <div className="flex flex-col gap-0.5">
                <label htmlFor="remove-worktree" className="font-medium">
                  Also remove its worktree?
                </label>
                <p id="remove-worktree-note" className="text-xs text-muted-foreground">
                  {wtRow?.safe === false
                    ? removeWt
                      ? `Careful: ${wtRow.reason ?? 'it has work that is not saved elsewhere'}. Removing the worktree deletes it.`
                      : `Kept by default: ${wtRow.reason ?? 'it has work that is not saved elsewhere'}.`
                    : 'Nothing is lost: its work is merged, pushed or empty. The task branch is kept.'}
                </p>
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setEndOpen(false)}>
              Keep going
            </Button>
            <Button variant="destructive" onClick={() => void stop()}>
              End chat
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={deleteOpen} onOpenChange={(o) => !deleting && setDeleteOpen(o)}>
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>Delete this chat?</DialogTitle>
            <DialogDescription>
              Its conversation is removed from Shipline and from Claude&apos;s history on this Mac.
              Code changes in the repo stay.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" disabled={deleting} onClick={() => setDeleteOpen(false)}>
              Cancel
            </Button>
            <Button variant="destructive" disabled={deleting} onClick={() => void deleteChat()}>
              {deleting ? 'Deleting...' : 'Delete'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <div ref={rowRef} className="relative flex min-h-0 flex-1">
        <div
          className={cn(
            'flex min-h-0 min-w-0 flex-1 flex-col',
            expandedPanel && panel.size === 'full' && 'hidden',
          )}
        >
          {(notices || detail.data?.unavailable) && (
            // The floating Changes card is over the right of the column: notices and the composer keep clear of it
            // here, and the conversation does the same inside its scroll box (reserveRight), so its scrollbar stays
            // at the window's edge.
            <div className={cn('shrink-0', inline && 'pr-[388px]')}>
              <div
                className={cn(
                  'mx-auto flex w-full flex-col gap-2 px-4 pt-3 empty:hidden',
                  chatText,
                )}
              >
                {notices}
                {detail.data?.unavailable && (
                  <p className="text-xs text-muted-foreground">
                    History unavailable for this Claude version; you can still continue the chat.
                  </p>
                )}
              </div>
            </div>
          )}

          <MessageList
            items={items}
            prompts={prompts}
            chatId={id}
            busy={busy}
            busySince={busySince}
            ended={Boolean(ended)}
            loaded={live.loaded}
            hasEarlier={live.hasEarlier}
            loadingEarlier={live.loadingEarlier}
            onLoadEarlier={() => void loadEarlier()}
            onSendToClaude={(text) => send(text)}
            reserveRight={inline ? CARD_RESERVE : 0}
            anchors={anchors.data?.anchors}
            agents={agents}
            onOpenAgent={(agentId) => openAgent(agentId)}
            onOpenBackground={(taskId) => openItem({ kind: 'background', taskId })}
          />

          <div className={cn('shrink-0', inline && 'pr-[388px]')}>
            <div
              className={cn(
                'mx-auto flex w-full flex-col gap-2',
                chatText,
                mobile ? 'px-3 pb-2' : 'px-6 pb-4',
              )}
            >
              {live.fatal && <FatalNotice chatId={id} fatal={live.fatal} onNewChat={onNewChat} />}
              {live.orphans && (
                <OrphansNotice onKill={() => void killOrphans()} killing={killing} />
              )}

              {waiting && <NotifyBanner />}
              {!scratch && !busy && !queue && !waiting && (
                <FreshChatNotice chatId={id} onOpen={onOpenChat} />
              )}
              {prFollow.data && (
                <PrNotice
                  pr={prFollow.data}
                  ended={Boolean(ended)}
                  busy={addressPr.isPending || closePr.isPending}
                  onAddress={addressPrNow}
                  onClose={(finish) => closePr.mutate(finish)}
                />
              )}
              {queue && !ended && (
                <QueuedNotice
                  queue={queue}
                  onEdit={queue.images === 0 ? editQueue : undefined}
                  onCancel={() => void cancelQueue()}
                />
              )}
              {queue && ended && (
                <NotSentNotice
                  queue={queue}
                  busy={resuming}
                  onResumeAndSend={() => void resumeAndSend()}
                  onDiscard={() => void cancelQueue()}
                />
              )}

              {missing ? (
                <ClaudeMissingNotice code={missing.code} message={missing.message} />
              ) : live.fatal?.reason === 'resume-failed' ? null : (
                <div className="flex flex-col">
                  {(!ended || scratch) && (
                    <DecisionDock
                      prompts={prompts}
                      chatId={id}
                      chatTitle={chat?.title || 'Chat'}
                      projectName={project?.name}
                      onReviewWorkflow={onCommitWorkflow}
                      devCommand={live.devCommand}
                    />
                  )}
                  <Composer
                    disabled={readOnly}
                    busy={busy}
                    ended={Boolean(ended)}
                    chatId={id}
                    fill={fill}
                    placeholder={composerHint?.text}
                    focusNonce={composerHint?.nonce}
                    attached={waiting}
                    interrupting={interrupting}
                    onInterrupt={() => void interrupt()}
                    onShellError={(e) => {
                      if (e instanceof ApiError && e.code === 'chat-ended') refresh();
                      onError(e);
                    }}
                    onSend={send}
                  />
                </div>
              )}
            </div>
          </div>
        </div>

        {expandedPanel && (
          <>
            {panel.size !== 'full' && <PanelResizeHandle container={rowRef} />}
            <aside
              aria-label="Review panel"
              style={panel.size === 'full' ? undefined : { width: `${panel.width}%` }}
              className={cn('flex min-h-0 shrink-0', panel.size === 'full' && 'flex-1')}
            >
              <ChatRightCard {...cardProps} />
            </aside>
          </>
        )}
        {inline && (
          <aside
            aria-label="Task card"
            className="absolute top-3 right-3 z-10 flex max-h-[calc(100%-1.5rem)] w-[360px]"
          >
            <ChatRightCard {...cardProps} />
          </aside>
        )}
        {overlay && (
          <>
            <div className="absolute inset-0 z-20 bg-black/20" aria-hidden onClick={closeCard} />
            <aside
              aria-label="Task card"
              data-card-overlay=""
              className="absolute top-3 right-3 z-30 flex max-h-[calc(100%-1.5rem)] w-[min(360px,calc(100%-1.5rem))]"
            >
              <ChatRightCard {...cardProps} />
            </aside>
          </>
        )}
      </div>

      <Sheet
        open={mobile && (cardOpen || panel.size !== 'compact')}
        onOpenChange={(o) => {
          setOverlayOpen(o);
          if (!o) reviewPanel.close();
        }}
      >
        <SheetContent
          side="right"
          className="gap-0 p-0 data-[side=right]:w-full data-[side=right]:sm:max-w-md motion-reduce:!animate-none motion-reduce:!transition-none"
        >
          <SheetHeader>
            <SheetTitle>Review</SheetTitle>
            <SheetDescription>
              The task, the changes, the files, the subagents and the background tasks of this chat.
            </SheetDescription>
          </SheetHeader>
          <div className="flex min-h-0 flex-1">
            <ChatRightCard {...cardProps} bare />
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
}
