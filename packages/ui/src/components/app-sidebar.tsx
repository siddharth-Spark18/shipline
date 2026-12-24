import { useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  ChartColumnIcon,
  FolderOpenIcon,
  LayoutDashboardIcon,
  MonitorIcon,
  MoonIcon,
  MessageSquareTextIcon,
  PlusIcon,
  SettingsIcon,
  SunIcon,
} from 'lucide-react';
import { useTheme } from 'next-themes';
import { toast } from 'sonner';
import { cn } from '@/lib/cn';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  useSidebar,
} from '@/components/ui/sidebar';
import { sortChats } from '@/components/chat-row';
import { FolderlessDeleteDialog, withoutMoved } from '@/components/folderless-chats';
import {
  ChatGroup,
  SidebarChatRow,
  rowFromChat,
  rowFromFolderless,
  useCollapsedGroups,
  type ChatRowData,
} from '@/components/sidebar-chat-row';
import { useNow } from '@/lib/time';
import { SidebarSearch, matchesSearch } from '@/components/sidebar-search';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ThemeToggle } from '@/components/theme-toggle';
import { api } from '@/lib/api';
import { isDesktop } from '@/lib/desktop';
import { queryKeys } from '@/lib/events';
import { isLocalBrowser, useLiveReviewSettings } from '@/lib/queries';
import { RenameDialog } from '@/pages/chat/chat-top-bar';
import type { ChatListItem, FolderlessChat, HealthDot, Project } from '@/lib/types';

/** The highlighted item: a chat (the list row is highlighted instead), or one of the fixed items. */
export type NavItem = 'new' | 'all' | 'setup' | 'settings' | 'usage' | 'review' | 'chat';

/** The dot colour classes (the same ones the stage dots and banners use). */
export const DOT_CLASS: Record<HealthDot, string> = {
  green: 'bg-stage-done',
  amber: 'bg-enf-warn',
  red: 'bg-enf-block',
};
export const DOT_LABEL: Record<HealthDot, string> = {
  green: 'Healthy',
  amber: 'Needs a look',
  red: 'Needs attention',
};

export const THEMES = [
  { value: 'system', label: 'System', icon: MonitorIcon },
  { value: 'light', label: 'Light', icon: SunIcon },
  { value: 'dark', label: 'Dark', icon: MoonIcon },
] as const;

/** The selected item: the palette's --sidebar-active (a solid brand colour, or Classic's soft accent). */
const ACTIVE =
  'data-active:bg-(color:--sidebar-active) data-active:text-(color:--sidebar-active-foreground)';

function ThemeMenu() {
  const { theme = 'system', setTheme } = useTheme();
  const current = THEMES.find((t) => t.value === theme) ?? THEMES[0];
  const Icon = current.icon;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <SidebarMenuButton tooltip="Theme">
          <Icon />
          <span>Theme: {current.label}</span>
        </SidebarMenuButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="w-40">
        <DropdownMenuRadioGroup value={theme} onValueChange={setTheme}>
          {THEMES.map((t) => (
            <DropdownMenuRadioItem key={t.value} value={t.value}>
              <t.icon />
              {t.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The group key of the chats that have no folder. */
const NO_FOLDER = '__no-folder';

interface GroupData {
  key: string;
  label: string;
  rows: ChatRowData[];
  /** The newest activity in the group (ms): the groups are ordered by it. */
  newest: number;
}

const stamp = (iso: string | null) => (iso ? new Date(iso).getTime() || 0 : 0);

/** The soft New chat button's colours (plan B's `soft` Button variant, on the sidebar's menu button). */
const NEW_CHAT =
  'bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary active:bg-primary/15 active:text-primary';

export function AppSidebar({
  onOpenFolder,
  active,
  chats,
  projects,
  selectedChatId,
  waitingTotal,
  onNavigate,
  folderless,
  onOpenFolderless,
  onDeleteFolderless,
}: {
  /** The desktop app's native "Open Folder…" (absent in a browser). */
  onOpenFolder?: () => void;
  active: NavItem;
  /** The flat chat list across every project, newest first. */
  chats: ChatListItem[];
  projects: Project[];
  selectedChatId: string | null;
  /** Chats waiting for you, across all projects. */
  waitingTotal: number;
  onNavigate: (
    target: 'new' | 'all' | 'setup' | 'settings' | 'usage' | 'review' | { chat: string },
  ) => void;
  /** The desktop app's chats without a folder (undefined elsewhere: no "No folder" group). */
  folderless?: FolderlessChat[];
  onOpenFolderless?: (chat: FolderlessChat) => void;
  onDeleteFolderless?: (chat: FolderlessChat) => void;
}) {
  const { isMobile, setOpenMobile } = useSidebar();
  const queryClient = useQueryClient();
  const desk = isDesktop();
  const unseenProblems = useLiveReviewSettings().data?.unseenProblems ?? 0;
  const sorted = useMemo(() => sortChats(chats), [chats]);
  const byId = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
  // Chats of a project that is gone from the list (or not served) are not listed.
  const listed = useMemo(
    () => sorted.filter((c) => byId.get(c.repoId)?.state === 'ok'),
    [sorted, byId],
  );
  const [query, setQuery] = useState('');
  const searching = query.trim() !== '';
  const [collapsed, toggleGroup] = useCollapsedGroups();
  // One timer for every row's age.
  const now = useNow();
  const [renaming, setRenaming] = useState<ChatRowData | null>(null);
  const [deleting, setDeleting] = useState<ChatRowData | null>(null);
  const [deletingBusy, setDeletingBusy] = useState(false);
  const [deletingFolderless, setDeletingFolderless] = useState<FolderlessChat | null>(null);

  // Each project is a group (a worktree chat counts toward its main project); the chats without a folder form "No folder".
  // Groups are ordered by their latest activity, and the chats inside a group the same way.
  const groups = useMemo(() => {
    const out = new Map<string, GroupData>();
    for (const c of listed) {
      const key = c.mainRepoId ?? c.repoId;
      let g = out.get(key);
      if (!g) {
        g = { key, label: byId.get(key)?.name ?? 'Unknown project', rows: [], newest: 0 };
        out.set(key, g);
      }
      g.rows.push(rowFromChat(c));
      g.newest = Math.max(g.newest, stamp(c.updatedAt));
    }
    // A chat that moved into a project is listed there; its "No folder" entry stays only when that chat isn't listed.
    const loose = withoutMoved(folderless ?? [], listed);
    if (loose.length > 0) {
      const rows = [...loose]
        .sort((a, b) => stamp(b.lastActive ?? b.createdAt) - stamp(a.lastActive ?? a.createdAt))
        .map(rowFromFolderless);
      out.set(NO_FOLDER, {
        key: NO_FOLDER,
        label: 'No folder',
        rows,
        newest: Math.max(0, ...rows.map((r) => stamp(r.updatedAt))),
      });
    }
    return [...out.values()].sort((a, b) => b.newest - a.newest);
  }, [listed, byId, folderless]);

  const total = groups.reduce((n, g) => n + g.rows.length, 0);
  const visible = useMemo(
    () =>
      searching
        ? groups
            .map((g) => ({ ...g, rows: g.rows.filter((r) => matchesSearch(r.title, query)) }))
            .filter((g) => g.rows.length > 0)
        : groups,
    [groups, query, searching],
  );

  // Close the mobile drawer after a navigation; no-op on desktop.
  const go = (target: Parameters<typeof onNavigate>[0]) => {
    onNavigate(target);
    if (isMobile) setOpenMobile(false);
  };
  const openRow = (row: ChatRowData) => {
    if (row.scratch) {
      const c = folderless?.find((f) => f.id === row.id);
      if (c && onOpenFolderless) onOpenFolderless(c);
      else go({ chat: row.target });
      if (isMobile) setOpenMobile(false);
      return;
    }
    go({ chat: row.id });
  };

  const refreshLists = () => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.allChats });
    void queryClient.invalidateQueries({ queryKey: queryKeys.folderless });
  };
  const rename = async (title: string) => {
    if (!renaming) return;
    try {
      await api.renameChatIn(renaming.repoId, renaming.id, title);
      refreshLists();
      void queryClient.invalidateQueries({ queryKey: queryKeys.chats });
      void queryClient.invalidateQueries({ queryKey: queryKeys.chat(renaming.id) });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't rename the chat.");
      throw e;
    }
  };
  const deleteProjectChat = async () => {
    if (!deleting) return;
    setDeletingBusy(true);
    try {
      const r = await api.deleteChatIn(deleting.repoId, deleting.id);
      const wasSelected = deleting.id === selectedChatId;
      setDeleting(null);
      refreshLists();
      void queryClient.invalidateQueries({ queryKey: queryKeys.projects });
      if (wasSelected) go('new');
      if (r.worktree === 'kept')
        toast.info(
          `Chat deleted. Its worktree has changes, so it was kept${r.reason ? ` (${r.reason})` : ''}.`,
        );
      else toast.success('Chat deleted.');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't delete the chat.");
    } finally {
      setDeletingBusy(false);
    }
  };
  const askDelete = (row: ChatRowData) => {
    if (!row.scratch) return setDeleting(row);
    const c = folderless?.find((f) => f.id === row.id);
    if (c) setDeletingFolderless(c);
  };

  return (
    <>
      <Sidebar collapsible="icon">
        {/* The desktop app's traffic lights sit in the top-left corner: this strip is where the title bar was (and drags the
          window). The search sits in it, to the right of the window buttons. */}
        {desk && (
          <div className="desktop-drag flex h-[52px] shrink-0 items-start pt-[10px] pr-3 pl-[84px] group-data-[collapsible=icon]:hidden">
            <SidebarSearch value={query} onChange={setQuery} className="flex-1" />
          </div>
        )}
        <SidebarContent>
          <SidebarGroup>
            {!desk && (
              <SidebarSearch
                value={query}
                onChange={setQuery}
                className="mb-2 group-data-[collapsible=icon]:hidden"
              />
            )}
            <SidebarMenu>
              <SidebarMenuItem>
                <SidebarMenuButton
                  tooltip="New chat"
                  className={NEW_CHAT}
                  onClick={() => go('new')}
                >
                  <PlusIcon />
                  <span>New chat</span>
                  {desk && (
                    <span
                      aria-hidden
                      className="ml-auto text-xs font-normal opacity-90 group-data-[collapsible=icon]:hidden"
                    >
                      ⌘N
                    </span>
                  )}
                </SidebarMenuButton>
              </SidebarMenuItem>
              {onOpenFolder && (
                <SidebarMenuItem>
                  <SidebarMenuButton
                    tooltip="Open Folder…"
                    onClick={() => {
                      onOpenFolder();
                      if (isMobile) setOpenMobile(false);
                    }}
                  >
                    <FolderOpenIcon />
                    <span>Open folder…</span>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              )}
              <SidebarMenuItem>
                <SidebarMenuButton
                  tooltip="All projects"
                  className={ACTIVE}
                  isActive={active === 'all'}
                  onClick={() => go('all')}
                >
                  <LayoutDashboardIcon />
                  <span>All projects</span>
                  {waitingTotal > 0 && (
                    <Badge
                      className="ml-auto h-4 min-w-4 bg-sidebar-primary px-1.5 text-[10px] text-sidebar-primary-foreground group-data-[collapsible=icon]:hidden"
                      aria-label={`${waitingTotal} waiting for you`}
                    >
                      {waitingTotal}
                    </Badge>
                  )}
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton
                  tooltip="Usage"
                  className={ACTIVE}
                  isActive={active === 'usage'}
                  onClick={() => go('usage')}
                >
                  <ChartColumnIcon />
                  <span>Usage</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton
                  tooltip="Live review"
                  className={cn('relative', ACTIVE)}
                  isActive={active === 'review'}
                  onClick={() => go('review')}
                >
                  <MessageSquareTextIcon />
                  <span>Live review</span>
                  {unseenProblems > 0 && (
                    <>
                      <span
                        aria-hidden
                        className="absolute top-1.5 right-1.5 size-2 rounded-full bg-destructive"
                      />
                      <span className="sr-only">
                        {`(${unseenProblems} ${unseenProblems === 1 ? 'problem' : 'problems'} found)`}
                      </span>
                    </>
                  )}
                </SidebarMenuButton>
              </SidebarMenuItem>
              <SidebarMenuItem>
                <SidebarMenuButton
                  tooltip={desk ? 'Settings' : 'Setup'}
                  className={ACTIVE}
                  isActive={active === (desk ? 'settings' : 'setup')}
                  onClick={() => go(desk ? 'settings' : 'setup')}
                >
                  <SettingsIcon />
                  <span>{desk ? 'Settings' : 'Setup'}</span>
                </SidebarMenuButton>
              </SidebarMenuItem>
            </SidebarMenu>
          </SidebarGroup>

          <SidebarGroup className="gap-1 border-t py-2 group-data-[collapsible=icon]:hidden">
            {total === 0 && <p className="px-2 text-xs text-muted-foreground">No chats yet.</p>}
            {total > 0 && searching && visible.length === 0 && (
              <div className="flex flex-col items-start gap-1 px-2 text-xs text-muted-foreground">
                <p>No chats match</p>
                <Button variant="ghost" size="xs" onClick={() => setQuery('')}>
                  Clear
                </Button>
              </div>
            )}
            {visible.map((g) => (
              <ChatGroup
                key={g.key}
                label={g.label}
                count={g.rows.length}
                open={searching || !collapsed.has(g.key)}
                onToggle={() => toggleGroup(g.key)}
              >
                {g.rows.map((r) => (
                  <SidebarChatRow
                    key={r.id}
                    row={r}
                    active={
                      active === 'chat' && (r.id === selectedChatId || r.target === selectedChatId)
                    }
                    now={now}
                    onOpen={() => openRow(r)}
                    onRename={r.movedTo ? undefined : () => setRenaming(r)}
                    onDelete={
                      // A paired phone may rename but not delete (the server refuses it too).
                      isLocalBrowser() || r.scratch ? () => askDelete(r) : undefined
                    }
                  />
                ))}
              </ChatGroup>
            ))}
          </SidebarGroup>
        </SidebarContent>

        {/* The browser UI has the Light / Dark / System menu; the app a one-click sun / moon (Settings > General has System). */}
        <SidebarFooter>
          <SidebarMenu>
            <SidebarMenuItem>{desk ? <ThemeToggle /> : <ThemeMenu />}</SidebarMenuItem>
          </SidebarMenu>
        </SidebarFooter>
        <SidebarRail />
      </Sidebar>

      <RenameDialog
        key={renaming?.id ?? 'none'}
        open={renaming !== null}
        onOpenChange={(o) => !o && setRenaming(null)}
        title={renaming?.title ?? ''}
        onRename={rename}
      />
      <Dialog
        open={deleting !== null}
        onOpenChange={(o) => !deletingBusy && !o && setDeleting(null)}
      >
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>Delete this chat?</DialogTitle>
            <DialogDescription>
              {deleting ? `"${deleting.title}": ` : ''}its conversation is removed from Shipline and
              from Claude&apos;s history on this Mac. Code changes in the repo stay.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" disabled={deletingBusy} onClick={() => setDeleting(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={deletingBusy}
              onClick={() => void deleteProjectChat()}
            >
              {deletingBusy ? 'Deleting...' : 'Delete'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <FolderlessDeleteDialog
        chat={deletingFolderless}
        onCancel={() => setDeletingFolderless(null)}
        onConfirm={(c) => {
          setDeletingFolderless(null);
          onDeleteFolderless?.(c);
        }}
      />
    </>
  );
}
