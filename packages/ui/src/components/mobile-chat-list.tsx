import { useMemo } from 'react';
import { PlusIcon } from 'lucide-react';
import { cn } from '@/lib/cn';
import { Button } from '@/components/ui/button';
import { ChatRow, sortChats } from '@/components/chat-row';
import { FolderlessMobileSection, withoutMoved } from '@/components/folderless-chats';
import type { ChatListItem, FolderlessChat, Project } from '@/lib/types';

/**
 * The phone's Chats tab: every chat of every project as a 64px row, chats waiting for you pinned first. Chats of a
 * project that isn't served are left out.
 */
export function MobileChatList({
  chats,
  projects,
  selectedId,
  onSelectChat,
  onNewChat,
  folderless,
  onNewFolderless,
  onOpenFolderless,
  onDeleteFolderless,
}: {
  chats: ChatListItem[];
  projects: Project[];
  selectedId: string | null;
  onSelectChat: (id: string) => void;
  onNewChat: () => void;
  /** Chats without a folder (the desktop app's server); none to show when undefined or empty. */
  folderless?: FolderlessChat[];
  onNewFolderless?: () => void;
  onOpenFolderless?: (chat: FolderlessChat) => void;
  onDeleteFolderless?: (chat: FolderlessChat) => void;
}) {
  const byId = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects]);
  const sorted = useMemo(() => {
    const all = sortChats(chats).filter((c) => byId.get(c.repoId)?.state === 'ok');
    return [...all.filter((c) => c.waiting), ...all.filter((c) => !c.waiting)];
  }, [chats, byId]);

  const section =
    folderless && onNewFolderless && onOpenFolderless && onDeleteFolderless ? (
      <FolderlessMobileSection
        chats={withoutMoved(folderless, sorted)}
        selectedId={selectedId}
        onNew={onNewFolderless}
        onOpen={onOpenFolderless}
        onDelete={onDeleteFolderless}
      />
    ) : null;

  if (sorted.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        {section}
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
          <p className="text-sm text-muted-foreground">
            {section ? 'No project chats yet.' : 'No chats yet.'}
          </p>
          <Button className="h-11 px-5" onClick={onNewChat}>
            <PlusIcon />
            New chat
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      {section}
      <ul className="divide-y">
        {sorted.map((c) => (
          <li key={c.id}>
            <button
              type="button"
              onClick={() => onSelectChat(c.id)}
              aria-current={c.id === selectedId ? 'true' : undefined}
              className={cn(
                'flex min-h-16 w-full items-center px-4 py-2 text-left text-sm active:bg-muted',
                c.id === selectedId && 'bg-accent text-accent-foreground',
              )}
            >
              <ChatRow chat={c} project={byId.get(c.mainRepoId ?? c.repoId)} />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
