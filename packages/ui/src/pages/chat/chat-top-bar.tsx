import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { cn } from '@/lib/cn';
import {
  ArrowLeftIcon,
  BellIcon,
  CodeIcon,
  FolderPlusIcon,
  GitBranchIcon,
  GitPullRequestIcon,
  Loader2Icon,
  MessagesSquareIcon,
  MoreHorizontalIcon,
  PanelLeftIcon,
  PanelRightIcon,
  PencilIcon,
  SquareIcon,
  TicketIcon,
  Trash2Icon,
} from 'lucide-react';
import { IconButton } from '@/components/icon-button';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { useSidebar } from '@/components/ui/sidebar';
import { isDesktop } from '@/lib/desktop';
import { formatDuration } from '@/lib/format';
import { editorUrl, isLocalBrowser, useChatUsage } from '@/lib/queries';
import { usageSessionHash } from '@/lib/routes';
import type { EditorId, Project, PullRequest, Task } from '@/lib/types';
import { fmtCost, fmtTokens } from '@/lib/usage';
import { ChatContextRing } from '@/pages/chat/chat-controls';
import { NotificationMenuItems } from '@/pages/chat/notification-settings';
import { COST_NOTE, tokenParts } from '@/pages/chat/session-details';
import { toMs, type ChatResult } from '@/pages/chat/timeline';

/** "Plan · 3/9": the current step and its place on the path; "Done · 9/9" once every step is behind the task. */
export function stepLabel(task: Task | undefined): string | null {
  if (!task || task.steps.length === 0) return null;
  const total = task.steps.length;
  const at = task.steps.findIndex((s) => s.status === 'current');
  if (at >= 0) return `${task.steps[at].name} · ${at + 1}/${total}`;
  const pending = task.steps.findIndex((s) => s.status === 'pending');
  if (pending >= 0) return `${task.steps[pending].name} · ${pending + 1}/${total}`;
  return `Done · ${total}/${total}`;
}

const EDITOR_NAMES: Record<EditorId, string> = {
  vscode: 'VS Code',
  cursor: 'Cursor',
  windsurf: 'Windsurf',
  'vscode-insiders': 'VS Code Insiders',
};

const CHIP =
  'inline-flex h-6 shrink-0 items-center gap-1.5 rounded-md border bg-card px-2 text-xs whitespace-nowrap';

/** The phone's chat header: back to the Chats tab, a title with an optional second line, and the actions. */
export function MobileHeader({
  onBack,
  title,
  subtitle,
  projectLine,
  onProject,
  onTitle,
  trail,
  children,
}: {
  onBack?: () => void;
  title: string;
  /** Makes the title a button (the chat's details sheet). */
  onTitle?: () => void;
  subtitle?: string;
  /** The chat's project and branch; tapping it opens that project's Setup (Settings in the desktop app). */
  projectLine?: string;
  onProject?: () => void;
  trail?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex shrink-0 items-center gap-1 border-b px-1 py-1">
      <IconButton
        size="icon"
        className="size-11 shrink-0"
        label="Back to chats"
        icon={<ArrowLeftIcon />}
        onClick={onBack}
      />
      <div className="min-w-0 flex-1 leading-tight">
        <h2 className="truncate text-sm font-semibold">
          {onTitle ? (
            <button
              type="button"
              className="block max-w-full truncate text-left"
              aria-haspopup="dialog"
              onClick={onTitle}
            >
              {title}
            </button>
          ) : (
            title
          )}
        </h2>
        {(subtitle || projectLine) && (
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            {projectLine && (
              <button
                type="button"
                className="min-w-0 shrink truncate underline-offset-2 active:underline"
                onClick={onProject}
              >
                {projectLine}
              </button>
            )}
            {subtitle && <span className="truncate">{subtitle}</span>}
            {trail}
          </div>
        )}
      </div>
      {children}
    </div>
  );
}

interface TopBarProps {
  title: string;
  ended: boolean;
  project: Project | null;
  onOpenProject?: (repoId: string) => void;
  /** The chat's current task, for the ticket and step chips. */
  task: Task | undefined;
  /** The repo's current branch. */
  branch: string | null;
  pr: PullRequest | null | undefined;
  /** The Jira site URL when a ticket fetch reported it: the ticket chip links to <site>/browse/<key>. */
  jiraSite: string | null;
  editor: EditorId;
  cardOpen: boolean;
  onToggleCard: () => void;
  /** The step chip: opens the compact Overview (when it is hidden) and scrolls to the task block. */
  onOpenTask: () => void;
  /** The chat's id, for the context ring. */
  chatId: string;
  /** Claude is working a turn: the time chip ticks and shows a spinner. */
  busy: boolean;
  /** When the chat started: the time chip counts from here (hidden when missing or unreadable). */
  created?: number | string;
  /** When the last turn started or ended (`last_turn_at`, else `last_active`): the idle time chip stops here. */
  lastTurnAt?: number | string;
  /** The chat's project, for its usage (the cost chip and its link); null until known. */
  usageRepoId?: string | null;
  /** The last turn's result: the cost chip reads the usage again when it changes. */
  result?: ChatResult | null;
  /** The context ring's "Compact now": sends `/compact` as a message. */
  onCompact?: () => void;
  /** Whether there is a panel to show: a chat without a folder has none until it has a subagent. */
  panelAvailable: boolean;
  /** "Plan ready: view": something wanted review while the panel was hidden or you were busy in it. */
  pill?: { label: string } | null;
  onOpenPill?: () => void;
  onEndChat: () => void;
  /** The Live review of the chat's task, or of the chat when it has no task. */
  reviewHref: string | null;
  /** The session's details (running time, cost, tokens, agents) in the phone's sheet; `onDone` closes it after an action. */
  details?: (o: { layout: 'row' | 'list'; onDone?: () => void }) => ReactNode;
  /** Phone only. */
  onBack?: () => void;
  /**
   * A chat without a folder: no project, branch, editor, task card or review; "Make this a project" takes their place.
   * `onMakeProject` opens the "Create a project" card; it is disabled while Claude works or the chat has not started.
   */
  scratch?: boolean;
  onMakeProject?: () => void;
  makeProjectDisabled?: boolean;
  /** The … menu's "Commit workflow to repo…" (the desktop app, a repo chat): opens the workflow export dialog. */
  onCommitWorkflow?: () => void;
  /** The … menu's Rename: saves the new title (1 to 120 characters; rejects when it can't). */
  onRename?: (title: string) => Promise<void>;
  /** The … menu's Delete (the computer running Shipline only, not a paired phone): the page asks for confirmation. */
  onDelete?: () => void;
}

/** Rename: a small dialog with the title in a box (the chat header's ⋯ menu and the sidebar's row menu). */
export function RenameDialog({
  open,
  onOpenChange,
  title,
  onRename,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  onRename: (title: string) => Promise<void>;
}) {
  const [value, setValue] = useState(title);
  const [busy, setBusy] = useState(false);
  const trimmed = value.trim();
  const valid = trimmed.length > 0 && trimmed.length <= 120;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    try {
      await onRename(trimmed);
      onOpenChange(false);
    } catch {
      // The page says why (a toast); the dialog stays for another try.
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (o) setValue(title);
        onOpenChange(o);
      }}
    >
      <DialogContent>
        <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>Rename chat</DialogTitle>
            <DialogDescription>Up to 120 characters.</DialogDescription>
          </DialogHeader>
          <Input
            value={value}
            maxLength={120}
            autoFocus
            aria-label="Chat title"
            onChange={(e) => setValue(e.target.value)}
          />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={!valid || busy}>
              {busy ? 'Saving...' : 'Rename'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** The header's "Make this a project" button (a chat without a folder). */
function MakeProjectButton({
  onClick,
  disabled,
  mobile,
}: {
  onClick?: () => void;
  disabled?: boolean;
  mobile?: boolean;
}) {
  return mobile ? (
    <IconButton
      size="icon"
      className="size-11 shrink-0"
      label="Make this a project"
      icon={<FolderPlusIcon />}
      disabled={disabled}
      onClick={onClick}
    />
  ) : (
    <Button
      variant="outline"
      size="sm"
      title={disabled ? 'Available when Claude is not working' : 'Make this a project'}
      disabled={disabled}
      onClick={onClick}
    >
      <FolderPlusIcon />
      Make this a project
    </Button>
  );
}

/**
 * The … menu: Live review (on a phone, where the top bar has no room for it), Commit workflow to repo…, End chat and the
 * notification settings.
 */
function MoreMenu({
  ended,
  onEndChat,
  reviewHref,
  onCommitWorkflow,
  onRename,
  onDelete,
  mobile,
}: Pick<TopBarProps, 'ended' | 'onEndChat' | 'reviewHref' | 'onCommitWorkflow' | 'onDelete'> & {
  /** Opens the rename dialog (hidden when the page can't rename). */
  onRename?: () => void;
  mobile?: boolean;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton
          className={mobile ? 'size-11 shrink-0' : undefined}
          label="More"
          icon={<MoreHorizontalIcon />}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        {mobile && reviewHref && (
          <DropdownMenuItem asChild>
            <a href={reviewHref}>
              <MessagesSquareIcon />
              Live review
            </a>
          </DropdownMenuItem>
        )}
        {onCommitWorkflow && (
          <DropdownMenuItem onSelect={onCommitWorkflow}>
            <GitPullRequestIcon />
            Commit workflow to repo…
          </DropdownMenuItem>
        )}
        {onRename && (
          <DropdownMenuItem onSelect={onRename}>
            <PencilIcon />
            Rename
          </DropdownMenuItem>
        )}
        {!ended && (
          <DropdownMenuItem onSelect={onEndChat}>
            <SquareIcon />
            End chat
          </DropdownMenuItem>
        )}
        {onDelete && (
          <DropdownMenuItem variant="destructive" onSelect={onDelete}>
            <Trash2Icon />
            Delete
          </DropdownMenuItem>
        )}
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <BellIcon />
            Notification settings
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="w-72">
            <NotificationMenuItems />
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The panel button: "Show panel" / "Hide panel" (Cmd+B, Ctrl+B elsewhere). */
function CardToggle({
  open,
  onToggle,
  mobile,
}: {
  open: boolean;
  onToggle: () => void;
  mobile?: boolean;
}) {
  const label = open ? 'Hide panel' : 'Show panel';
  const key = /Mac|iPhone|iPad/i.test(navigator.platform) ? 'Cmd+B' : 'Ctrl+B';
  return (
    <IconButton
      className={cn(mobile && 'size-11 shrink-0', open && 'bg-accent text-accent-foreground')}
      label={label}
      shortcut={mobile ? undefined : <span className="ml-1 text-background/70">{key}</span>}
      aria-pressed={open}
      aria-keyshortcuts={mobile ? undefined : key.replace('Cmd', 'Meta')}
      onClick={onToggle}
      icon={<PanelRightIcon />}
    />
  );
}

/** The time since `since` (ms): moves every second for the first minute and every 15 seconds after it, only while `on`. */
function useTickingNow(on: boolean, since: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    let timer: ReturnType<typeof setTimeout>;
    const tick = () => {
      const t = Date.now();
      setNow(t);
      timer = setTimeout(tick, t - since < 60_000 ? 1000 : 15_000);
    };
    tick();
    return () => clearTimeout(timer);
  }, [on, since]);
  return now;
}

/**
 * "2h 14m": how long the conversation has been going, from its start. It ticks while Claude works (with a small spinner and the
 * tooltip "Working · session time") and otherwise stops at the end of the last turn. Always shown for a chat that has a start.
 */
function SessionTimeChip({
  created,
  lastTurnAt,
  busy,
}: {
  created?: number | string;
  lastTurnAt?: number | string;
  busy: boolean;
}) {
  const start = created !== undefined ? toMs(created) : NaN;
  const now = useTickingNow(busy, start);
  // The turn that just ended counts to here until the chat's own `last_turn_at` has been read again.
  const [endedHere, setEndedHere] = useState<number | null>(null);
  const wasBusy = useRef(busy);
  useEffect(() => {
    if (wasBusy.current && !busy) setEndedHere(Date.now());
    wasBusy.current = busy;
  }, [busy]);
  if (Number.isNaN(start)) return null;
  const saved = lastTurnAt !== undefined ? toMs(lastTurnAt) : NaN;
  const end = busy ? now : Math.max(Number.isNaN(saved) ? start : saved, endedHere ?? 0);
  return (
    <span
      className={cn(CHIP, 'text-muted-foreground tabular-nums')}
      role="timer"
      aria-live="off"
      title={busy ? 'Working · session time' : 'Session time'}
    >
      {busy && (
        <Loader2Icon
          className="size-3 shrink-0 animate-spin motion-reduce:animate-none"
          aria-hidden
        />
      )}
      {formatDuration(end - start)}
    </span>
  );
}

/**
 * "$1.24": the chat's cost so far, next to the time. Hovering shows the tokens; clicking opens the usage page for this session.
 * It is absent until the usage index knows the session, and reads the totals again after every turn.
 */
function SessionCostChip({
  repoId,
  chatId,
  busy,
  result,
}: {
  repoId: string | null;
  chatId: string;
  busy: boolean;
  result: ChatResult | null;
}) {
  const usage = useChatUsage(repoId, chatId, busy);
  const { refetch } = usage;
  useEffect(() => {
    if (result) void refetch();
  }, [result, refetch]);
  const t = usage.data?.totals;
  if (!t || t.requests === 0 || !repoId) return null;
  const { inTokens, lines } = tokenParts(t);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <a
          href={usageSessionHash(repoId, chatId)}
          className={cn(CHIP, 'text-muted-foreground tabular-nums hover:bg-muted')}
          aria-label={`Session cost ${fmtCost(t.costUsd)}. Open usage`}
        >
          {fmtCost(t.costUsd)}
        </a>
      </TooltipTrigger>
      <TooltipContent className="max-w-72 flex-col items-start gap-0.5 whitespace-normal">
        <span>
          {fmtTokens(inTokens)} in ({lines.join(', ')}) · {fmtTokens(t.output)} out
        </span>
        <span className="opacity-80">{COST_NOTE}</span>
      </TooltipContent>
    </Tooltip>
  );
}

/** The pill in the header: what came up for review while the panel could not show it. */
function PanelPill({
  pill,
  onOpen,
  mobile,
}: {
  pill?: { label: string } | null;
  onOpen?: () => void;
  mobile?: boolean;
}) {
  if (!pill) return null;
  return (
    <Button
      variant="secondary"
      size="xs"
      className={cn('shrink-0', mobile && 'min-h-11')}
      onClick={onOpen}
    >
      {pill.label}: view
    </Button>
  );
}

/**
 * The phone's chat header: the title with the project line, the step chip (it opens the card), "Ended", and the
 * … menu and card toggle. The ticket, branch and pull request are left out; End chat and the notification settings are
 * in the … menu.
 */
export function ChatTopBarMobile(props: TopBarProps) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const label = stepLabel(props.task);
  const projectLine =
    props.project && !props.scratch
      ? props.project.branch
        ? `${props.project.name} · ${props.project.branch}`
        : props.project.name
      : undefined;
  return (
    <>
      <MobileHeader
        onBack={props.onBack}
        title={props.title || 'Chat'}
        onTitle={props.details ? () => setDetailsOpen(true) : undefined}
        projectLine={projectLine}
        onProject={
          props.project && !props.scratch
            ? () => props.onOpenProject?.(props.project!.id)
            : undefined
        }
      >
        {label && (
          <button
            type="button"
            className="inline-flex h-7 shrink-0 items-center rounded-md bg-accent px-2 text-xs text-accent-foreground"
            onClick={props.onOpenTask}
          >
            {label}
          </button>
        )}
        <SessionTimeChip
          created={props.created}
          lastTurnAt={props.lastTurnAt}
          busy={props.busy && !props.ended}
        />
        {props.ended && <span className="shrink-0 text-xs text-muted-foreground">Ended</span>}
        <MoreMenu
          ended={props.ended}
          onEndChat={props.onEndChat}
          reviewHref={props.reviewHref}
          onCommitWorkflow={props.onCommitWorkflow}
          onRename={props.onRename ? () => setRenaming(true) : undefined}
          onDelete={props.onDelete}
          mobile
        />
        <PanelPill pill={props.pill} onOpen={props.onOpenPill} mobile />
        {props.scratch && (
          <MakeProjectButton
            mobile
            onClick={props.onMakeProject}
            disabled={props.makeProjectDisabled}
          />
        )}
        {props.panelAvailable && (
          <CardToggle open={props.cardOpen} onToggle={props.onToggleCard} mobile />
        )}
      </MobileHeader>
      {props.onRename && (
        <RenameDialog
          open={renaming}
          onOpenChange={setRenaming}
          title={props.title}
          onRename={props.onRename}
        />
      )}
      {props.details && (
        <Sheet open={detailsOpen} onOpenChange={setDetailsOpen}>
          <SheetContent side="bottom" className="gap-0">
            <SheetHeader>
              <SheetTitle>Session details</SheetTitle>
              <SheetDescription>{props.title || 'Chat'}</SheetDescription>
            </SheetHeader>
            <div className="px-4 pb-4">
              {props.details({ layout: 'list', onDone: () => setDetailsOpen(false) })}
            </div>
          </SheetContent>
        </Sheet>
      )}
    </>
  );
}

/**
 * The chat's one-row top bar. Left, read as one heading: the title, the project as a chip (opens its Setup / Settings), the
 * ticket chip (links to Jira when the site is known), the step chip and "Ended". Right: the session time ("2h 14m", ticking with
 * a spinner while Claude works), the session cost, the context ring, the branch, the pull request, "Open in editor" (not on a paired phone), Live review, the … menu, the panel
 * toggle (a chat without a folder has none until it has a subagent) and the sidebar toggle.
 */
export function ChatTopBar(props: TopBarProps) {
  const { toggleSidebar } = useSidebar();
  const [renaming, setRenaming] = useState(false);
  const { task, project } = props;
  const label = stepLabel(task);
  const key = task?.key ?? null;
  const ticket = key ? (
    props.jiraSite ? (
      <a
        href={`${props.jiraSite.replace(/\/+$/, '')}/browse/${encodeURIComponent(key)}`}
        target="_blank"
        rel="noreferrer"
        className={cn(CHIP, 'font-mono hover:bg-muted')}
        title={`Open ${key} in Jira`}
      >
        <TicketIcon className="size-3 text-muted-foreground" aria-hidden />
        {key}
      </a>
    ) : (
      <span className={cn(CHIP, 'font-mono')}>
        <TicketIcon className="size-3 text-muted-foreground" aria-hidden />
        {key}
      </span>
    )
  ) : null;
  const scratch = Boolean(props.scratch);
  return (
    <header className="desktop-drag shrink-0 border-b">
      <div className="flex h-12 items-center gap-2 px-3">
        <div className="flex min-w-0 shrink items-center gap-2">
          <h2 className="min-w-0 truncate text-sm font-semibold" title={props.title}>
            {props.title || 'Chat'}
          </h2>
          {project && !scratch && (
            <button
              type="button"
              className={cn(CHIP, 'min-w-0 shrink-[2] text-muted-foreground hover:bg-muted')}
              title={`Open ${isDesktop() ? 'settings' : 'Setup'} for ${project.name}`}
              onClick={() => props.onOpenProject?.(project.id)}
            >
              <span className="min-w-0 truncate">{project.name}</span>
            </button>
          )}
          {ticket}
          {label && (
            <button
              type="button"
              className={cn(
                CHIP,
                'border-transparent bg-accent text-accent-foreground hover:bg-accent/80',
              )}
              title="Show the task"
              onClick={props.onOpenTask}
            >
              {label}
            </button>
          )}
          {props.ended && <span className="shrink-0 text-xs text-muted-foreground">Ended</span>}
        </div>
        <span className="flex-1" />
        <SessionTimeChip
          created={props.created}
          lastTurnAt={props.lastTurnAt}
          busy={props.busy && !props.ended}
        />
        <SessionCostChip
          repoId={props.usageRepoId ?? null}
          chatId={props.chatId}
          busy={props.busy && !props.ended}
          result={props.result ?? null}
        />
        <ChatContextRing
          chatId={props.chatId}
          ended={props.ended}
          busy={props.busy}
          onCompact={props.onCompact}
        />
        {props.branch && (
          <span className={cn(CHIP, 'max-w-44')} title={props.branch}>
            <GitBranchIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden />
            <span className="min-w-0 truncate">{props.branch}</span>
          </span>
        )}
        {props.pr && (
          <a
            href={props.pr.url}
            target="_blank"
            rel="noreferrer"
            className={cn(CHIP, 'hover:bg-muted')}
            title="Open the pull request"
          >
            <GitPullRequestIcon className="size-3 text-muted-foreground" aria-hidden />
            PR #{props.pr.number}
          </a>
        )}
        {project && !scratch && isLocalBrowser() && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon-sm" asChild>
                <a
                  href={editorUrl(props.editor, project.root)}
                  aria-label={`Open in ${EDITOR_NAMES[props.editor]}`}
                >
                  <CodeIcon />
                </a>
              </Button>
            </TooltipTrigger>
            <TooltipContent>Open in {EDITOR_NAMES[props.editor]}</TooltipContent>
          </Tooltip>
        )}
        {props.reviewHref && (
          <a
            href={props.reviewHref}
            className={cn(CHIP, 'hover:bg-muted')}
            title="Ask Claude what happened in this task or chat"
          >
            <MessagesSquareIcon className="size-3 text-muted-foreground" aria-hidden />
            Live review
          </a>
        )}
        {scratch && (
          <MakeProjectButton onClick={props.onMakeProject} disabled={props.makeProjectDisabled} />
        )}
        <MoreMenu
          ended={props.ended}
          onEndChat={props.onEndChat}
          reviewHref={props.reviewHref}
          onCommitWorkflow={props.onCommitWorkflow}
          onRename={props.onRename ? () => setRenaming(true) : undefined}
          onDelete={props.onDelete}
        />
        <PanelPill pill={props.pill} onOpen={props.onOpenPill} />
        {props.panelAvailable && <CardToggle open={props.cardOpen} onToggle={props.onToggleCard} />}
        <IconButton label="Toggle the sidebar" icon={<PanelLeftIcon />} onClick={toggleSidebar} />
      </div>
      {props.onRename && (
        <RenameDialog
          open={renaming}
          onOpenChange={setRenaming}
          title={props.title}
          onRename={props.onRename}
        />
      )}
    </header>
  );
}
