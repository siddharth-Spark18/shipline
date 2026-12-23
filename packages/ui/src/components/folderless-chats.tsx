import { useState } from 'react';
import { PlusIcon, Trash2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { FolderlessChat } from '@/lib/types';

export const folderlessTitle = (c: FolderlessChat) => c.title || 'New chat';

/** Where a row leads: a chat that moved opens in its project, the others in their own page. */
export const folderlessTarget = (c: FolderlessChat) => c.movedTo?.chatId ?? c.id;

/** The chats without a folder, minus the ones that moved into a project whose chat is in `listed` (it is shown there). */
export function withoutMoved(chats: FolderlessChat[], listed: { id: string }[]): FolderlessChat[] {
  const ids = new Set(listed.map((c) => c.id));
  return chats.filter((c) => !c.movedTo || !ids.has(c.movedTo.chatId));
}

/**
 * The confirmation before a chat without a folder is deleted (its private folder and Claude's session file go with it). The
 * sidebar's "No folder" group (app-sidebar.tsx) and the phone's list both use it.
 */
export function FolderlessDeleteDialog({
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
      <FolderlessDeleteDialog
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
