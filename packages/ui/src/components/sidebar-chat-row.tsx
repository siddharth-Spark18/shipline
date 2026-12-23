import { useCallback, useState, type ReactNode } from 'react';
import {
  ChevronDownIcon,
  GitBranchIcon,
  MoreHorizontalIcon,
  PencilIcon,
  Trash2Icon,
} from 'lucide-react';
import { cn } from '@/lib/cn';
import { WAITING_LABEL } from '@/components/chat-row';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from '@/components/ui/sidebar';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { relativeTime } from '@/lib/time';
import type { ChatListItem, FolderlessChat, WaitingReason } from '@/lib/types';

/**
 * The row's ⋯ button: `SidebarMenuAction`'s look and its `data-sidebar` mark (the row makes room for it), as a plain button so
 * the dropdown trigger can reach its DOM node.
 */
const ROW_MENU =
  'absolute top-1/2 right-1 flex size-5 -translate-y-1/2 items-center justify-center rounded-md p-0 text-sidebar-foreground ring-sidebar-ring outline-hidden group-data-[collapsible=icon]:hidden hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:opacity-100 aria-expanded:opacity-100 group-focus-within/menu-item:opacity-100 group-hover/menu-item:opacity-100 md:opacity-0 [&>svg]:size-4 [&>svg]:shrink-0';

/** What a chat's dot says: Claude is working, it waits for you, nothing runs, or the chat ended. */
export type ChatDotState = 'working' | 'waiting' | 'idle' | 'ended';

const DOT_LABEL: Record<ChatDotState, string> = {
  working: 'Working',
  waiting: 'Waiting for you',
  idle: 'Idle',
  ended: 'Ended',
};

/** One chat as the sidebar and the New chat screen's recent list show it. */
export interface ChatRowData {
  id: string;
  title: string;
  state: ChatDotState;
  /** Why it waits (the dot's label), when `state` is `waiting`. */
  waiting: WaitingReason | null;
  /** The chat's own project id (`chat-<id>` for a chat without a folder): the rename and delete calls go there. */
  repoId: string;
  /** A chat without a folder. */
  scratch: boolean;
  /** The ISO time of its last activity (for ordering and "2h"). */
  updatedAt: string | null;
  /** A worktree chat: its branch (null when unknown). */
  worktree: { branch: string | null } | null;
  /** The chat's worktree is gone. */
  worktreeRemoved: boolean;
  /** A chat without a folder that became a project: the project's name (its row opens the project's chat). */
  movedTo: string | null;
  /** Where a click goes: the chat's id, or the moved chat's id in its project. */
  target: string;
}

/** Waiting beats working beats ended; a chat with none of them is idle. */
function dotState(c: { waiting: boolean; busy: boolean; ended: boolean }): ChatDotState {
  if (c.waiting) return 'waiting';
  if (c.busy) return 'working';
  return c.ended ? 'ended' : 'idle';
}

export function rowFromChat(c: ChatListItem): ChatRowData {
  return {
    id: c.id,
    title: c.title || 'Untitled chat',
    state: dotState({
      waiting: Boolean(c.waiting),
      busy: Boolean(c.busy),
      ended: Boolean(c.ended),
    }),
    waiting: c.waiting,
    repoId: c.repoId,
    scratch: false,
    updatedAt: c.updatedAt,
    worktree: c.worktree ? { branch: c.worktree.branch } : null,
    worktreeRemoved: Boolean(c.worktreeRemoved),
    movedTo: null,
    target: c.id,
  };
}

export function rowFromFolderless(c: FolderlessChat): ChatRowData {
  return {
    id: c.id,
    title: c.title || 'New chat',
    state: dotState({ waiting: c.waiting > 0, busy: c.running, ended: false }),
    waiting: c.waiting > 0 ? 'question' : null,
    repoId: c.repoId,
    scratch: true,
    updatedAt: c.lastActive ?? c.createdAt,
    worktree: null,
    worktreeRemoved: false,
    movedTo: c.movedTo?.name ?? null,
    target: c.movedTo?.chatId ?? c.id,
  };
}

/** The status dot: accent while working, amber while it waits, hollow when idle, hollow and fainter when ended. */
export function StatusDot({
  state,
  waiting,
  onSidebar = false,
  className,
}: {
  state: ChatDotState;
  waiting?: WaitingReason | null;
  /** On the sidebar's own colours (a branded background in most palettes). */
  onSidebar?: boolean;
  className?: string;
}) {
  const label = state === 'waiting' && waiting ? WAITING_LABEL[waiting] : DOT_LABEL[state];
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className={cn(
        'size-2 shrink-0 rounded-full',
        state === 'working' &&
          cn(
            'animate-pulse bg-primary motion-reduce:animate-none',
            onSidebar &&
              'bg-sidebar-primary group-data-[active=true]/menu-button:bg-(color:--sidebar-active-foreground)',
          ),
        state === 'waiting' && 'bg-warning',
        state === 'idle' &&
          cn('border', onSidebar ? 'border-sidebar-foreground/55' : 'border-muted-foreground/70'),
        state === 'ended' &&
          cn('border', onSidebar ? 'border-sidebar-foreground/25' : 'border-muted-foreground/30'),
        className,
      )}
    />
  );
}

/**
 * The sidebar's chat row: about 34px, one line: the status dot, the title (cut), a branch icon for a worktree chat, and a ⋯
 * menu on hover with Rename and Delete. A project's group says which project it is, so the row has no second line. `ChatRow`
 * (a flat, two-line row) stays for the phone's Chats tab.
 */
export function SidebarChatRow({
  row,
  active,
  now,
  onOpen,
  onRename,
  onDelete,
}: {
  row: ChatRowData;
  active: boolean;
  /** The time the ages are counted to; the sidebar refreshes it once a minute. */
  now: number;
  onOpen: () => void;
  /** Opens the rename dialog; absent where the chat can't be renamed (a chat that moved to a project). */
  onRename?: () => void;
  /** Asks to delete (absent on a paired phone, which may not). */
  onDelete?: () => void;
}) {
  const menu = Boolean(onRename || onDelete);
  const age = relativeTime(row.updatedAt, now);
  const fullDate = row.updatedAt ? new Date(row.updatedAt).toLocaleString() : undefined;
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        className="h-[34px] gap-2 py-0 data-active:bg-(color:--sidebar-active) data-active:text-(color:--sidebar-active-foreground)"
        isActive={active}
        title={fullDate ? `${row.title}\n${fullDate}` : row.title}
        onClick={onOpen}
      >
        <StatusDot state={row.state} waiting={row.waiting} onSidebar />
        <span className="min-w-0 flex-1 truncate">{row.title}</span>
        {row.worktree && (
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="shrink-0 opacity-70" role="img" aria-label="Worktree chat">
                <GitBranchIcon className="size-3" />
              </span>
            </TooltipTrigger>
            <TooltipContent side="right">
              {row.worktree.branch
                ? `Runs in its own git worktree, on ${row.worktree.branch}`
                : 'Runs in its own git worktree'}
            </TooltipContent>
          </Tooltip>
        )}
        {row.worktreeRemoved && (
          <Tooltip>
            <TooltipTrigger asChild>
              <span className="shrink-0 opacity-70" role="img" aria-label="Worktree removed">
                <span className="relative inline-flex">
                  <GitBranchIcon className="size-3" />
                  <span
                    aria-hidden
                    className="absolute top-1/2 -left-0.5 h-px w-4 -rotate-45 bg-current"
                  />
                </span>
              </span>
            </TooltipTrigger>
            <TooltipContent side="right">Worktree removed</TooltipContent>
          </Tooltip>
        )}
        {row.movedTo && (
          <span className="shrink-0 text-[11px] opacity-70" title={`Moved to ${row.movedTo}`}>
            → {row.movedTo}
          </span>
        )}
        {age && (
          <span
            className={cn(
              'shrink-0 text-[11px] tabular-nums opacity-80',
              // The age sits where the ⋯ button appears, and gives way to it.
              menu &&
                'md:-mr-6 md:group-focus-within/menu-item:opacity-0 md:group-hover/menu-item:opacity-0 md:group-has-[[aria-expanded=true]]/menu-item:opacity-0',
            )}
          >
            {age}
          </span>
        )}
      </SidebarMenuButton>
      {menu && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              data-sidebar="menu-action"
              aria-label={`More for ${row.title}`}
              className={ROW_MENU}
            >
              <MoreHorizontalIcon />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" side="bottom" className="w-36">
            {onRename && (
              <DropdownMenuItem onSelect={onRename}>
                <PencilIcon />
                Rename
              </DropdownMenuItem>
            )}
            {onDelete && (
              <DropdownMenuItem variant="destructive" onSelect={onDelete}>
                <Trash2Icon />
                Delete
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </SidebarMenuItem>
  );
}

const COLLAPSED_KEY = 'shipline.sidebar.collapsed';

function readCollapsed(): string[] {
  try {
    const v = JSON.parse(localStorage.getItem(COLLAPSED_KEY) ?? '[]');
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

/** The groups the user collapsed, remembered per group in localStorage (`shipline.sidebar.collapsed`). */
export function useCollapsedGroups(): [Set<string>, (key: string) => void] {
  const [collapsed, setCollapsed] = useState(() => new Set(readCollapsed()));
  const toggle = useCallback((key: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      try {
        localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next]));
      } catch {
        // Private mode: the choice lasts until the page is reloaded.
      }
      return next;
    });
  }, []);
  return [collapsed, toggle];
}

/**
 * One collapsible group of the sidebar's chat list: a quiet uppercase label with a chevron, the chat count on the right, and
 * its rows. `open` is decided by the caller (a search keeps every group with a match open).
 */
export function ChatGroup({
  label,
  count,
  open,
  onToggle,
  children,
}: {
  label: string;
  count: number;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="group/group flex h-7 w-full items-center gap-1.5 rounded-md px-2 text-left text-[11px] font-medium tracking-wide text-sidebar-foreground/70 uppercase outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-sidebar-ring"
      >
        <ChevronDownIcon
          aria-hidden
          className={cn('size-3 shrink-0 transition-transform', !open && '-rotate-90')}
        />
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <span className="shrink-0 tabular-nums">{count}</span>
      </button>
      {open && <SidebarMenu className="gap-0.5">{children}</SidebarMenu>}
    </div>
  );
}
