import { BellIcon } from 'lucide-react';
import { WAITING_LABEL } from '@/components/chat-row';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { Overview } from '@/lib/types';

/**
 * The Needs you tab: every waiting chat, also those without a task. Title, project, checkpoint, the reason and Open chat.
 * Titles and names are rendered as text.
 */
export function NeedsYou({
  items,
  onOpenChat,
}: {
  items: Overview['needsYou'];
  onOpenChat: (chatId: string) => void;
}) {
  if (items.length === 0) {
    return <p className="py-6 text-sm text-muted-foreground">Nothing is waiting for you.</p>;
  }
  return (
    <ul className="flex flex-col gap-2">
      {items.map((n) => (
        <li
          key={`${n.repoId}:${n.chatId}`}
          className="flex min-w-0 flex-col gap-2 rounded-lg border-2 border-primary bg-card p-3 text-sm sm:flex-row sm:items-center"
        >
          <BellIcon className="hidden size-4 shrink-0 text-primary sm:block" aria-hidden />
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="line-clamp-2 font-medium break-words">
              {n.title || 'Untitled chat'}
            </span>
            <span className="text-meta flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 text-xs">
              <span className="max-w-full truncate">{n.repoName}</span>
              <span>· {n.task ? n.task.stepName : 'Chat only, no task'}</span>
              <Badge className="h-4 px-1.5 text-[10px]">{WAITING_LABEL[n.reason]}</Badge>
            </span>
          </div>
          <Button
            variant="outline"
            size="sm"
            className="max-sm:h-11 sm:shrink-0"
            onClick={() => onOpenChat(n.chatId)}
            aria-label={`Open chat: ${n.title || 'Untitled chat'}`}
          >
            Open chat
          </Button>
        </li>
      ))}
    </ul>
  );
}
