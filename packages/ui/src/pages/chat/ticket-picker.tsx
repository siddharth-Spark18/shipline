import { useEffect, useMemo, useState } from 'react';
import { cn } from '@/lib/cn';
import { ExternalLinkIcon, RefreshCwIcon, SearchIcon, TicketIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { claudeIssueStore } from '@/lib/api';
import { isDesktop } from '@/lib/desktop';
import { useAccountAction, useRefreshTickets, useTickets } from '@/lib/queries';
import type { Ticket, TicketStatusCategory } from '@/lib/types';

const DOCS_URL = 'https://docs.claude.com/en/docs/claude-code/mcp';

/** What picking a ticket puts in the composer. */
export const ticketPrompt = (t: Pick<Ticket, 'key' | 'title'>) => `Work on ${t.key}: ${t.title}`;

/** "just now", "4 min ago", "3 h ago", "2d ago" from an ISO time; '' when unreadable. */
export function ago(iso: string | null | undefined, now = Date.now()): string {
  const t = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(t)) return '';
  const min = Math.max(0, Math.floor((now - t) / 60_000));
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

const STATUS_TONE: Record<TicketStatusCategory, string> = {
  todo: 'bg-muted text-muted-foreground',
  'in-progress': 'bg-stage-progress/15 text-stage-progress',
  done: 'bg-stage-done/15 text-stage-done',
};

/** Three bars, filled by priority: high (all, warm), medium (two), low (one). Nothing for an unknown priority. */
function Priority({ name }: { name: string | null }) {
  const p = (name ?? '').toLowerCase();
  const level = /highest|critical|blocker|urgent|high|major/.test(p)
    ? 3
    : /medium|normal/.test(p)
      ? 2
      : /low|minor|trivial/.test(p)
        ? 1
        : 0;
  if (level === 0 || !name) return null;
  return (
    <span
      className="flex h-3 shrink-0 items-end gap-[1.5px]"
      role="img"
      aria-label={`Priority: ${name}`}
      title={name}
    >
      {[5, 8, 12].map((h, i) => (
        <i
          key={h}
          style={{ height: h }}
          className={cn(
            'w-[3px] rounded-[1px]',
            i < level ? (level === 3 ? 'bg-enf-warn' : 'bg-muted-foreground') : 'bg-input',
          )}
        />
      ))}
    </span>
  );
}

function Tile({
  ticket,
  selected,
  onPick,
}: {
  ticket: Ticket;
  selected: boolean;
  onPick: () => void;
}) {
  const updated = ago(ticket.updated);
  return (
    <button
      type="button"
      aria-pressed={selected}
      className={cn(
        'flex h-full min-h-[84px] w-full min-w-0 flex-col gap-1.5 rounded-xl border p-2.5 text-left outline-none transition-colors hover:bg-muted/60 focus-visible:ring-3 focus-visible:ring-ring/50',
        selected && 'border-primary/50 bg-accent',
      )}
      onClick={onPick}
    >
      <span className="flex items-center justify-between gap-2">
        <span className="font-mono text-[12.5px] font-semibold whitespace-nowrap">
          {ticket.key}
        </span>
        {ticket.status && (
          <span
            className={cn(
              'flex h-5 min-w-0 items-center gap-1.5 rounded-full px-2 text-[11.5px] whitespace-nowrap',
              STATUS_TONE[ticket.statusCategory ?? 'todo'],
            )}
          >
            <span className="size-1.5 shrink-0 rounded-full bg-current" aria-hidden />
            <span className="truncate">{ticket.status}</span>
          </span>
        )}
      </span>
      <span className="line-clamp-2 text-[12.5px] leading-snug">{ticket.title}</span>
      <span className="mt-auto flex items-center gap-2 text-[11.5px] text-muted-foreground">
        <Priority name={ticket.priority} />
        {updated && <span>updated {updated}</span>}
      </span>
    </button>
  );
}

function Message({
  title,
  children,
  tone,
}: {
  title: string;
  children?: React.ReactNode;
  tone?: 'error';
}) {
  return (
    <div className="flex flex-col items-center gap-2 px-5 py-6 text-center text-sm">
      <span
        className={cn(
          'flex size-9 items-center justify-center rounded-full bg-muted text-muted-foreground',
          tone === 'error' && 'text-destructive',
        )}
        aria-hidden
      >
        <TicketIcon className="size-4" />
      </span>
      <p className="font-medium">{title}</p>
      {children}
    </div>
  );
}

/**
 * "Your Jira tickets" on the New chat screen, above the composer: a search box, Refresh with the list's age, and the
 * tickets as a two-column grid of tiles (one column on a phone), up to 8 visible and then scrolling inside the section.
 * Picking a tile selects it and hands its text to `onPick` (the composer is filled, nothing is sent). Five states: loading
 * (skeletons, or the cached list with a spinner on Refresh), Jira missing, needs sign-in, an error with Retry, and none.
 * Ticket text is always shown as plain text.
 */
export function TicketPicker({
  selectedKey,
  onPick,
  inPopover = false,
}: {
  selectedKey: string | null;
  onPick: (ticket: Ticket) => void;
  /** Shown inside the New chat screen's Jira popover: no card border, and a shorter list. */
  inPopover?: boolean;
}) {
  const query = useTickets();
  const refresh = useRefreshTickets();
  const [search, setSearch] = useState('');
  // The age ("updated 4 min ago") moves on without any data change.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  const data = query.data;
  const tickets = useMemo(() => {
    const all = data?.tickets ?? [];
    const q = search.trim().toLowerCase();
    return q
      ? all.filter((t) => t.key.toLowerCase().includes(q) || t.title.toLowerCase().includes(q))
      : all;
  }, [data?.tickets, search]);

  const refreshing = Boolean(data?.refreshing) || refresh.isPending;
  const hasList = (data?.tickets.length ?? 0) > 0;
  const retry = () => refresh.mutate();
  // The desktop app fixes Jira in the app: Connect runs the accounts job, and Claude Code problems open the sign-in sheet.
  const desk = isDesktop();
  const connect = useAccountAction();
  const connectJira = (
    <Button
      size="sm"
      disabled={connect.isPending}
      onClick={() => connect.mutate({ tool: 'jira', action: 'connect' })}
    >
      {connect.isPending ? 'Connecting…' : 'Connect Jira'}
    </Button>
  );

  let body: React.ReactNode;
  if (query.isPending || (!data && !query.error)) {
    body = <Skeletons />;
  } else if (query.error && !data) {
    body = (
      <Message title="Couldn't load your tickets" tone="error">
        <Button variant="outline" size="sm" onClick={() => void query.refetch()}>
          Retry
        </Button>
      </Message>
    );
  } else if (desk && data && data.status === 'missing') {
    body = (
      <Message title="Connect Jira to pick tickets here">
        <p className="max-w-md text-xs text-muted-foreground">
          Shipline connects through Claude Code and opens your browser to sign in.
        </p>
        {connectJira}
      </Message>
    );
  } else if (desk && data && data.status === 'needs-auth') {
    body = (
      <Message title="Jira needs you to sign in again">
        {connectJira}
        <Button variant="outline" size="sm" disabled={refreshing} onClick={retry}>
          Check again
        </Button>
      </Message>
    );
  } else if (desk && data && !hasList && data.error && /Claude Code not found/.test(data.error)) {
    body = (
      <Message title="Claude Code isn't set up" tone="error">
        <Button size="sm" onClick={() => claudeIssueStore.set('claude-missing')}>
          Set up Claude Code
        </Button>
      </Message>
    );
  } else if (desk && data && !hasList && data.error && /trust it/.test(data.error)) {
    body = (
      <Message title="Jira can't be checked yet" tone="error">
        <p className="max-w-md text-xs text-muted-foreground">
          Claude Code has not been opened in this folder yet. Start a chat here once, then check
          again.
        </p>
        <Button variant="outline" size="sm" disabled={refreshing} onClick={retry}>
          Check again
        </Button>
      </Message>
    );
  } else if (data && data.status === 'missing') {
    body = (
      <Message title="Connect Jira in Claude Code to pick tickets here">
        <a
          href={DOCS_URL}
          target="_blank"
          rel="noreferrer"
          className="inline-flex items-center gap-1 text-primary underline underline-offset-2"
        >
          How to connect an MCP server
          <ExternalLinkIcon className="size-3" aria-hidden />
        </a>
      </Message>
    );
  } else if (data && data.status === 'needs-auth') {
    body = (
      <Message title="Jira needs you to sign in again: run /mcp in Claude Code">
        <Button variant="outline" size="sm" disabled={refreshing} onClick={retry}>
          Check again
        </Button>
      </Message>
    );
  } else if (data && !hasList && refreshing) {
    body = <Skeletons />;
  } else if (data && !hasList && (data.error || data.status === 'failed')) {
    body = (
      <Message title="Couldn't load your tickets" tone="error">
        {data.error && <p className="max-w-md text-xs text-muted-foreground">{data.error}</p>}
        <Button variant="outline" size="sm" disabled={refreshing} onClick={retry}>
          Retry
        </Button>
      </Message>
    );
  } else if (data && !hasList && data.status === 'unknown') {
    body = <Skeletons />;
  } else if (data && !hasList) {
    body = (
      <Message
        title={`No open tickets assigned to you${data.project ? ` in ${data.project}` : ''}`}
      />
    );
  } else if (tickets.length === 0) {
    body = <Message title="No ticket matches your search" />;
  } else {
    body = (
      <ul
        className={cn(
          'grid grid-cols-1 gap-2 overflow-y-auto p-2.5 md:grid-cols-2',
          inPopover ? 'max-h-[min(22rem,50svh)]' : 'max-h-[min(23.5rem,40svh)]',
        )}
      >
        {tickets.map((t) => (
          <li key={t.key} className="min-w-0">
            <Tile ticket={t} selected={t.key === selectedKey} onPick={() => onPick(t)} />
          </li>
        ))}
      </ul>
    );
  }

  const age = ago(data?.fetchedAt, now);
  const showControls = data && (data.status === 'connected' || data.status === 'unknown');
  return (
    <section
      className={cn('overflow-hidden', !inPopover && 'rounded-2xl border bg-card')}
      aria-labelledby="ticket-picker-heading"
    >
      <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
        <h3 id="ticket-picker-heading" className="text-[13px] font-semibold whitespace-nowrap">
          Your Jira tickets
        </h3>
        {showControls && (
          <>
            <div className="relative min-w-32 flex-1">
              <SearchIcon
                className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground"
                aria-hidden
              />
              <Input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search by key or title"
                aria-label="Search tickets"
                className="h-7 pl-7 text-[12.5px]"
              />
            </div>
            <Button
              variant="outline"
              size="xs"
              className="h-7 gap-1.5"
              disabled={refreshing}
              onClick={retry}
            >
              <RefreshCwIcon className={cn(refreshing && 'animate-spin')} />
              Refresh
              {age && <span className="text-[11.5px] text-muted-foreground">updated {age}</span>}
            </Button>
          </>
        )}
      </div>
      {body}
    </section>
  );
}

function Skeletons() {
  return (
    <div
      className="grid grid-cols-1 gap-2 p-2.5 md:grid-cols-2"
      role="status"
      aria-label="Loading your tickets"
    >
      {Array.from({ length: 6 }, (_, i) => (
        <div key={i} className="flex min-h-[84px] flex-col gap-2.5 rounded-xl border p-2.5">
          <div className="h-2.5 w-16 animate-pulse rounded-full bg-muted" />
          <div className="h-2.5 w-full animate-pulse rounded-full bg-muted" />
          <div className="mt-auto h-2.5 w-24 animate-pulse rounded-full bg-muted" />
        </div>
      ))}
    </div>
  );
}
