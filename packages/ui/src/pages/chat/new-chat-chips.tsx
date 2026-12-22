import { useState } from 'react';
import { GitCompareArrowsIcon, TicketIcon } from 'lucide-react';
import { Popover as PopoverPrimitive } from 'radix-ui';
import { cn } from '@/lib/cn';
import { ChangesView } from '@/components/changes-view';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { isApp } from '@/lib/desktop';
import { useTickets } from '@/lib/queries';
import { settingsSectionHash } from '@/lib/routes';
import type { Change, Ticket } from '@/lib/types';
import { TicketPicker } from '@/pages/chat/ticket-picker';

/** One chip of the New chat screen's row under the composer. */
export const CHIP =
  'inline-flex h-7 max-w-full shrink-0 items-center gap-1.5 rounded-full bg-muted px-2.5 text-xs font-normal whitespace-nowrap text-foreground';

/**
 * "Uncommitted changes · View", in amber, when the project has changes in its checkout. View opens the changes (the same diff
 * tree the review panel's Changes uses) in a dialog: a new chat has no panel to open yet.
 */
export function ChangesChip({ changes }: { changes: Change[] }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <span className={cn(CHIP, 'bg-warning-bg text-warning')}>
        <GitCompareArrowsIcon className="size-3.5" aria-hidden />
        Uncommitted changes ·
        <button
          type="button"
          className="-ml-0.5 rounded-sm underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => setOpen(true)}
        >
          View
        </button>
      </span>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[80vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Uncommitted changes</DialogTitle>
            <DialogDescription>
              What is changed in this folder now, before the new chat starts.
            </DialogDescription>
          </DialogHeader>
          <ChangesView changes={changes} />
        </DialogContent>
      </Dialog>
    </>
  );
}

/**
 * The Jira chip. Not connected, or needing a sign-in: "Connect Jira" (in the app it opens Settings > Accounts & tools). Connected:
 * "Pick a Jira ticket", which opens today's ticket picker as a popover above the composer, with the same tiles. A picked ticket
 * fills the composer and its key shows on the chip.
 */
export function JiraChip({
  selectedKey,
  onPick,
}: {
  selectedKey: string | null;
  onPick: (ticket: Ticket) => void;
}) {
  const tickets = useTickets();
  const [open, setOpen] = useState(false);
  const status = tickets.data?.status;
  const needsConnect = status === 'missing' || status === 'needs-auth';
  if (needsConnect && isApp())
    return (
      <a href={settingsSectionHash('accounts')} className={cn(CHIP, 'hover:bg-muted/70')}>
        <TicketIcon className="size-3.5 text-muted-foreground" aria-hidden />
        Connect Jira
      </a>
    );
  return (
    <PopoverPrimitive.Root open={open} onOpenChange={setOpen}>
      <PopoverPrimitive.Trigger asChild>
        <button type="button" className={cn(CHIP, 'hover:bg-muted/70')} aria-haspopup="dialog">
          <TicketIcon className="size-3.5 text-muted-foreground" aria-hidden />
          {needsConnect ? 'Connect Jira' : selectedKey ? selectedKey : 'Pick a Jira ticket'}
        </button>
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          side="top"
          align="end"
          sideOffset={8}
          collisionPadding={16}
          aria-label="Your Jira tickets"
          className="z-50 w-[min(680px,calc(100vw-2rem))] overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-lg outline-none data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0"
        >
          <TicketPicker
            inPopover
            selectedKey={selectedKey}
            onPick={(t) => {
              onPick(t);
              setOpen(false);
            }}
          />
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
