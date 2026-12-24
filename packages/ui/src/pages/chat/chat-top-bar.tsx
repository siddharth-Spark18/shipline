import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { cn } from '@/lib/cn';
import {
  ArrowLeftIcon,
  BellIcon,
  CodeIcon,
  FolderIcon,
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
/** Line 2's quiet text: muted, no box; links and buttons underline on hover and keep a focus ring. */
const META =
  'inline-flex shrink-0 items-center gap-1 text-xs whitespace-nowrap text-muted-foreground';
const META_LINK =
  'rounded-sm underline-offset-2 hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none';

/** The dot between two items of line 2. */
const Dot = () => (
  <span aria-hidden className="shrink-0 text-xs text-muted-foreground/60">
    {'·'}
  </span>
);

/** The items that exist, with a dot between each two. */
function Dotted({ items }: { items: { key: string; node: ReactNode; shrink?: number }[] }) {
  return (
    <>
      {items.map((it, i) => (
        <span
          key={it.key}
          className={cn('flex min-w-0 items-center gap-1.5', it.shrink ? '' : 'shrink-0')}
          style={it.shrink ? { flexShrink: it.shrink } : undefined}
        >
          {i > 0 && <Dot />}
          {it.node}
        </span>
      ))}
    </>
  );
}

/** The header's width, kept current with a ResizeObserver (0 until measured). */
function useWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return width;
}

/** Under this header width (the panel can narrow the chat) the cost and the ticket leave line 2 and Live review is an icon. */
const NARROW_HEADER = 720;

/**
 * The phone's chat header, two lines. Line 1: back to the Chats tab, the title (a button when `onTitle` is set: the chat's
 * details sheet) and the actions in `children`. Line 2 (`second`): the project and branch, the step, the time and the pill.
 */
export function MobileHeader({
  onBack,
  title,
  onTitle,
  second,
  children,
}: {
  onBack?: () => void;
  title: string;
  /** Makes the title a button (the chat's details sheet). */
  onTitle?: () => void;
  second?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex shrink-0 flex-col border-b">
      <div className="flex items-center gap-1 px-1 pt-1">
        <IconButton
          size="icon"
          className="size-11 shrink-0"
          label="Back to chats"
          icon={<ArrowLeftIcon />}
          onClick={onBack}
        />
        <h2 className="min-w-0 flex-1 truncate text-[15px] font-semibold">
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
        {children}
      </div>
      {second && <div className="flex h-8 items-center gap-2 pr-3 pl-[52px]">{second}</div>}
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

/** The header's "Make this a project" button (a chat without a folder; on the phone it is in the … menu). */
function MakeProjectButton({ onClick, disabled }: { onClick?: () => void; disabled?: boolean }) {
  return (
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
  onMakeProject,
  makeProjectDisabled,
  mobile,
}: Pick<TopBarProps, 'ended' | 'onEndChat' | 'reviewHref' | 'onCommitWorkflow' | 'onDelete'> & {
  /** Opens the rename dialog (hidden when the page can't rename). */
  onRename?: () => void;
  /** Phone, chat without a folder: "Make this a project" (the desktop header has its own button). */
  onMakeProject?: () => void;
  makeProjectDisabled?: boolean;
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
        {mobile && onMakeProject && (
          <DropdownMenuItem disabled={makeProjectDisabled} onSelect={onMakeProject}>
            <FolderPlusIcon />
            Make this a project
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
      className={cn(META, 'tabular-nums')}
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
          className={cn(META, META_LINK, 'tabular-nums')}
          aria-label={`Session cost ${fmtCost(t.costUsd)}. Open usage`}
        >
          <span aria-hidden className="inline-block text-muted-foreground/60 no-underline">
            {'·'}
          </span>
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
      className="shrink-0"
      aria-label={mobile ? `${pill.label}: view` : undefined}
      onClick={onOpen}
    >
      {mobile ? pill.label.replace(/ to review$/, '') : `${pill.label}: view`}
    </Button>
  );
}

/** The step as a filled chip: the one status to notice. */
function StepChip({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      className={cn(
        CHIP,
        'border-transparent bg-accent text-accent-foreground hover:bg-accent/80 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
      )}
      title="Show the task"
      onClick={onClick}
    >
      {label}
    </button>
  );
}

/**
 * The phone's chat header, two lines. Line 1: back, the title, the … menu and the panel button. Line 2: the project and branch
 * (cut with an ellipsis), the step, the time or "Ended", and the pill. "Make this a project" is in the … menu. The ticket, pull
 * request and cost are in the details sheet (tap the title).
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
        second={
          <>
            {projectLine && (
              <button
                type="button"
                className={cn(
                  'min-w-[3.5rem] flex-1 truncate text-left text-xs text-muted-foreground active:underline',
                  META_LINK,
                )}
                onClick={() => props.project && props.onOpenProject?.(props.project.id)}
              >
                {projectLine}
              </button>
            )}
            {!projectLine && <span className="flex-1" />}
            {label && <StepChip label={label} onClick={props.onOpenTask} />}
            <SessionTimeChip
              created={props.created}
              lastTurnAt={props.lastTurnAt}
              busy={props.busy && !props.ended}
            />
            {props.ended && <span className={META}>Ended</span>}
            <PanelPill pill={props.pill} onOpen={props.onOpenPill} mobile />
          </>
        }
      >
        <MoreMenu
          ended={props.ended}
          onEndChat={props.onEndChat}
          reviewHref={props.reviewHref}
          onCommitWorkflow={props.onCommitWorkflow}
          onRename={props.onRename ? () => setRenaming(true) : undefined}
          onDelete={props.onDelete}
          onMakeProject={props.scratch ? props.onMakeProject : undefined}
          makeProjectDisabled={props.makeProjectDisabled}
          mobile
        />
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

/** The one sidebar button, at the header's far left (the same place as on the other pages). */
function SidebarButton() {
  const { state, toggleSidebar, isMobile, openMobile } = useSidebar();
  const open = isMobile ? openMobile : state === 'expanded';
  return (
    <IconButton
      label={open ? 'Hide sidebar' : 'Show sidebar'}
      aria-expanded={open}
      data-sidebar="trigger"
      icon={<PanelLeftIcon />}
      onClick={toggleSidebar}
    />
  );
}

/**
 * The chat's two-line top bar. Line 1: the sidebar button, the title (alone, with all the free width), the pill, "Make this a
 * project", Live review, Open in editor, the … menu and the panel button. Line 2, starting under the title: the project, branch,
 * pull request, ticket and "Ended" on the left; the step, the session time, the cost and the context ring on the right. Line 2 is
 * quiet text; only the step is a chip. When the header is short of room line 2 cuts the branch, then the project; under 720px the
 * cost and the ticket leave it (they stay in the session details) and Live review is an icon.
 */
export function ChatTopBar(props: TopBarProps) {
  const { state, isMobile } = useSidebar();
  const [renaming, setRenaming] = useState(false);
  const header = useRef<HTMLElement>(null);
  const width = useWidth(header);
  const narrow = width > 0 && width < NARROW_HEADER;
  const { task, project } = props;
  const label = stepLabel(task);
  const key = task?.key ?? null;
  const scratch = Boolean(props.scratch);
  // With the sidebar collapsed in the desktop app the header starts under the window's traffic lights.
  const clearLights = isDesktop() && !isMobile && state === 'collapsed';
  const busy = props.busy && !props.ended;

  const ticket =
    key && !narrow ? (
      props.jiraSite ? (
        <a
          href={`${props.jiraSite.replace(/\/+$/, '')}/browse/${encodeURIComponent(key)}`}
          target="_blank"
          rel="noreferrer"
          className={cn(META, META_LINK, 'font-mono')}
          title={`Open ${key} in Jira`}
        >
          <TicketIcon className="size-3" aria-hidden />
          {key}
        </a>
      ) : (
        <span className={cn(META, 'font-mono')}>
          <TicketIcon className="size-3" aria-hidden />
          {key}
        </span>
      )
    ) : null;
  const leftItems: ({ key: string; node: ReactNode; shrink?: number } | null)[] = [
    project && !scratch
      ? {
          key: 'project',
          shrink: 1,
          node: (
            <button
              type="button"
              className={cn(META, META_LINK, 'min-w-0')}
              title={`Open ${isDesktop() ? 'settings' : 'Setup'} for ${project.name}`}
              onClick={() => props.onOpenProject?.(project.id)}
            >
              <FolderIcon className="size-3 shrink-0" aria-hidden />
              <span className="min-w-0 truncate">{project.name}</span>
            </button>
          ),
        }
      : null,
    props.branch
      ? {
          key: 'branch',
          shrink: 4,
          node: (
            <span className={cn(META, 'min-w-0')} title={props.branch}>
              <GitBranchIcon className="size-3 shrink-0" aria-hidden />
              <span className="min-w-0 truncate">{props.branch}</span>
            </span>
          ),
        }
      : null,
    props.pr
      ? {
          key: 'pr',
          node: (
            <a
              href={props.pr.url}
              target="_blank"
              rel="noreferrer"
              className={cn(META, META_LINK)}
              title="Open the pull request"
            >
              <GitPullRequestIcon className="size-3" aria-hidden />
              PR #{props.pr.number}
            </a>
          ),
        }
      : null,
    ticket ? { key: 'ticket', node: ticket } : null,
    props.ended ? { key: 'ended', node: <span className={META}>Ended</span> } : null,
  ];
  const left = leftItems.filter((x) => x !== null);

  return (
    <header
      ref={header}
      className="desktop-drag shrink-0 border-b pr-4"
      style={{
        paddingLeft: clearLights ? 'max(1rem, calc(84px - var(--sidebar-width-icon)))' : '1rem',
      }}
    >
      <div className="flex h-10 items-center gap-2 pt-1">
        <SidebarButton />
        <h2 className="min-w-0 flex-1 truncate text-[15px] font-semibold" title={props.title}>
          {props.title || 'Chat'}
        </h2>
        <PanelPill pill={props.pill} onOpen={props.onOpenPill} />
        {scratch && (
          <MakeProjectButton onClick={props.onMakeProject} disabled={props.makeProjectDisabled} />
        )}
        {props.reviewHref &&
          (narrow ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button variant="ghost" size="icon-sm" asChild>
                  <a href={props.reviewHref} aria-label="Live review">
                    <MessagesSquareIcon />
                  </a>
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                Live review: ask Claude what happened in this task or chat
              </TooltipContent>
            </Tooltip>
          ) : (
            <a
              href={props.reviewHref}
              className={cn(CHIP, 'hover:bg-muted')}
              title="Ask Claude what happened in this task or chat"
            >
              <MessagesSquareIcon className="size-3 text-muted-foreground" aria-hidden />
              Live review
            </a>
          ))}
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
        <MoreMenu
          ended={props.ended}
          onEndChat={props.onEndChat}
          reviewHref={props.reviewHref}
          onCommitWorkflow={props.onCommitWorkflow}
          onRename={props.onRename ? () => setRenaming(true) : undefined}
          onDelete={props.onDelete}
        />
        {props.panelAvailable && <CardToggle open={props.cardOpen} onToggle={props.onToggleCard} />}
      </div>
      <div className="flex h-7 items-center gap-3 pl-10">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <Dotted items={left} />
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {label && <StepChip label={label} onClick={props.onOpenTask} />}
          <div className="flex items-center gap-1.5">
            <SessionTimeChip created={props.created} lastTurnAt={props.lastTurnAt} busy={busy} />
            {!narrow && (
              <SessionCostChip
                repoId={props.usageRepoId ?? null}
                chatId={props.chatId}
                busy={busy}
                result={props.result ?? null}
              />
            )}
          </div>
          <ChatContextRing
            chatId={props.chatId}
            ended={props.ended}
            busy={props.busy}
            onCompact={props.onCompact}
          />
        </div>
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
