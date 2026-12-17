import { useState } from 'react';
import { PlusIcon, Trash2Icon } from 'lucide-react';
import { cn } from 'cn';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuButton,
  SidebarMenuItem,
} from '@/components/ui/sidebar';
import type { FolderlessChat } from '@/lib/types';

/** The ACTIVE row colours the sidebar uses (the palette's --sidebar-active). */
const ACTIVE =
  'data-active:bg-(color:--sidebar-active) data-active:text-(color:--sidebar-active-foreground)';

export const folderlessTitle = (c: FolderlessChat) => c.title || 'New chat';

/** Where a row leads: a chat that moved opens in its project, the others in their own page. */
export const folderlessTarget = (c: FolderlessChat) => c.movedTo?.chatId ?? c.id;

/** The confirmation before a chat without a folder is deleted (its private folder and Claude's session file go with it). */
function DeleteDialog({
  chat,
  onCancel,
  onConfirm,
}: {
  chat: FolderlessChat | null;
  onCancel: () => void;
  onConfirm: (chat: FolderlessChat) => void;
}) {
  return (
    <Dialog open={chat !== null} onOpenChange={(o) => !o && onCancel()}>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>Delete this chat?</DialogTitle>
          <DialogDescription>
            {chat?.movedTo
              ? `"${chat ? folderlessTitle(chat) : ''}" moved to ${chat.movedTo.name}. Only this entry in Chats is removed; the project and its chat stay.`
              : `"${chat ? folderlessTitle(chat) : ''}" and its history are removed. This can't be undone.`}
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>
            Keep it
          </Button>
          <Button variant="destructive" onClick={() => chat && onConfirm(chat)}>
            Delete chat
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** A chat's small status line: moved to a project, working, or waiting for you. */
function Status({ chat }: { chat: FolderlessChat }) {
  if (chat.movedTo) return <span className="truncate">moved to {chat.movedTo.name}</span>;
  if (chat.waiting > 0) return <span className="truncate">Waiting for you</span>;
  if (chat.running) return <span className="truncate">Working</span>;
  return null;
}

/**
 * The sidebar's Chats section (the desktop app): the chats that have no folder, newest first, with a + that starts one. A
 * chat that became a project stays here with a "moved to <project>" note until it is deleted.
 */
export function FolderlessSidebarGroup({
  chats,
  selectedChatId,
  active,
  onNew,
  onOpen,
  onDelete,
}: {
  chats: FolderlessChat[];
  selectedChatId: string | null;
  /** Whether a chat page is the highlighted item. */
  active: boolean;
  onNew: () => void;
  onOpen: (chat: FolderlessChat) => void;
  onDelete: (chat: FolderlessChat) => void;
}) {
  const [deleting, setDeleting] = useState<FolderlessChat | null>(null);
  return (
    <SidebarGroup className="border-t py-1 group-data-[collapsible=icon]:hidden">
      <SidebarGroupLabel>Chats</SidebarGroupLabel>
      <SidebarGroupAction title="New chat without a folder" onClick={onNew}>
        <PlusIcon />
        <span className="sr-only">New chat without a folder</span>
      </SidebarGroupAction>
      {chats.length === 0 ? (
        <p className="px-2 pb-1 text-xs text-muted-foreground">
          Chat without a folder. Make it a project when you want files.
        </p>
      ) : (
        <SidebarMenu aria-label="Chats without a folder">
          {chats.map((c) => (
            <SidebarMenuItem key={c.id}>
              <SidebarMenuButton
                className={cn('h-auto py-1.5', ACTIVE)}
                isActive={
                  active && (c.id === selectedChatId || c.movedTo?.chatId === selectedChatId)
                }
                onClick={() => onOpen(c)}
              >
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="min-w-0 truncate">{folderlessTitle(c)}</span>
                  <span className="flex min-w-0 text-xs text-sidebar-foreground/70 group-data-[active=true]/menu-button:text-(color:--sidebar-active-foreground)">
                    <Status chat={c} />
                  </span>
                </div>
              </SidebarMenuButton>
              <SidebarMenuAction showOnHover onClick={() => setDeleting(c)}>
                <Trash2Icon />
                <span className="sr-only">Delete {folderlessTitle(c)}</span>
              </SidebarMenuAction>
            </SidebarMenuItem>
          ))}
        </SidebarMenu>
      )}
      <DeleteDialog
        chat={deleting}
        onCancel={() => setDeleting(null)}
        onConfirm={(c) => {
          setDeleting(null);
          onDelete(c);
        }}
      />
    </SidebarGroup>
  );
}

/** The phone's Chats tab: the same chats without a folder, above the flat list, with a button that starts one. */
export function FolderlessMobileSection({
  chats,
  selectedId,
  onNew,
  onOpen,
  onDelete,
}: {
  chats: FolderlessChat[];
  selectedId: string | null;
  onNew: () => void;
  onOpen: (chat: FolderlessChat) => void;
  onDelete: (chat: FolderlessChat) => void;
}) {
  const [deleting, setDeleting] = useState<FolderlessChat | null>(null);
  return (
    <section aria-labelledby="folderless-heading" className="border-b">
      <div className="flex min-h-12 items-center justify-between px-4">
        <h2 id="folderless-heading" className="text-sm font-medium">
          Chats
        </h2>
        <Button variant="ghost" className="h-11" onClick={onNew}>
          <PlusIcon />
          New chat
        </Button>
      </div>
      {chats.length > 0 && (
        <ul className="divide-y border-t">
          {chats.map((c) => (
            <li key={c.id} className="flex items-center">
              <button
                type="button"
                onClick={() => onOpen(c)}
                aria-current={
                  c.id === selectedId || c.movedTo?.chatId === selectedId ? 'true' : undefined
                }
                className="flex min-h-14 min-w-0 flex-1 flex-col justify-center px-4 py-2 text-left text-sm active:bg-muted"
              >
                <span className="truncate">{folderlessTitle(c)}</span>
                <span className="flex text-xs text-muted-foreground">
                  <Status chat={c} />
                </span>
              </button>
              <Button
                variant="ghost"
                size="icon"
                className="size-11 shrink-0"
                onClick={() => setDeleting(c)}
              >
                <Trash2Icon />
                <span className="sr-only">Delete {folderlessTitle(c)}</span>
              </Button>
            </li>
          ))}
        </ul>
      )}
      <DeleteDialog
        chat={deleting}
        onCancel={() => setDeleting(null)}
        onConfirm={(c) => {
          setDeleting(null);
          onDelete(c);
        }}
      />
    </section>
  );
}
