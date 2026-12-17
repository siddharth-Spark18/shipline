import { useEffect, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { AccountsList } from '@/components/accounts-list';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { claudeIssueStore, type ClaudeIssue } from '@/lib/api';
import { isDesktop } from '@/lib/desktop';
import { queryKeys } from '@/lib/events';
import { useAccountsJob } from '@/lib/queries';
import type { AccountsEvent } from '@/lib/types';

const COPY: Record<ClaudeIssue, { title: string; text: string }> = {
  'claude-missing': {
    title: 'Install Claude Code',
    text: 'Shipline runs your chats with Claude Code, and it is not installed on this Mac.',
  },
  'claude-too-old': {
    title: 'Update Claude Code',
    text: 'The installed Claude Code is too old for Shipline.',
  },
  'claude-signed-out': {
    title: 'Sign in to Claude',
    text: 'Claude Code is signed out, so the chat could not start. Sign in and carry on.',
  },
};

/**
 * The desktop app's answer to a 412 `claude-*` (Claude Code missing, too old or signed out): a sheet with the matching fix, the
 * same accounts job the Settings list runs. When it finishes the sheet closes, and the call that failed can be started again
 * with one click ("Start chat again").
 */
export function ClaudeSheet() {
  const issue = useSyncExternalStore(claudeIssueStore.subscribe, claudeIssueStore.get);
  const queryClient = useQueryClient();
  const job = useAccountsJob();
  const open = isDesktop() && issue !== null;

  // A fresh look at the machine, and no old job result, each time the sheet opens.
  useEffect(() => {
    if (!open) return;
    queryClient.setQueryData<AccountsEvent | null>(queryKeys.accountsJob, null);
    void queryClient.invalidateQueries({ queryKey: queryKeys.accounts });
  }, [open, queryClient]);

  const finished = open && job && job.tool === 'claude' && job.phase === 'done';
  useEffect(() => {
    if (!finished) return;
    const retry = claudeIssueStore.retry();
    claudeIssueStore.set(null);
    toast.success('Claude Code is ready', {
      action: retry ? { label: 'Start chat again', onClick: retry } : undefined,
    });
  }, [finished]);

  if (!open || !issue) return null;
  const copy = COPY[issue];
  return (
    <Sheet open onOpenChange={(o) => !o && claudeIssueStore.set(null)}>
      <SheetContent className="gap-4 sm:max-w-md">
        <SheetHeader>
          <SheetTitle>{copy.title}</SheetTitle>
          <SheetDescription>{copy.text}</SheetDescription>
        </SheetHeader>
        <div className="px-4">
          <AccountsList tools={['claude']} />
        </div>
      </SheetContent>
    </Sheet>
  );
}
