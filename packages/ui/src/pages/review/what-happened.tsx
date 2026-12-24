import { ChevronDownIcon, ChevronRightIcon, MessageSquareIcon } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { agentName } from '@/lib/flow';
import { useSessionUsage, useTaskUsage } from '@/lib/queries';
import { usageSessionHash, usageTaskHash } from '@/lib/routes';
import { stopsText, sumStops } from '@/lib/stops';
import { fmtCost, fmtTokens, fmtWhen, totalTokens, unknownNote } from '@/lib/usage';
import type {
  LiveReviewData,
  ReviewTarget,
  UsageIndexing,
  UsageRow,
  UsageStops,
  UsageTotals,
} from '@/lib/types';
import { ReviewTimeline } from '@/pages/review/review-timeline';
import { SessionSection } from '@/pages/usage/usage-detail-page';

type Header = LiveReviewData['header'];

const sumCalls = (rows: UsageRow[]) => rows.reduce((n, r) => n + r.toolCalls, 0);

/** The pane's body for a task, or for a chat that has no task: what happened, read from the usage index. */
export function WhatHappened({
  target,
  header,
  onAsk,
}: {
  target: ReviewTarget;
  header: Header;
  /** Fills the composer with a question (never sends it). */
  onAsk: (question: string) => void;
}) {
  return target.kind === 'task' ? (
    <TaskPane repoId={target.repoId} slug={target.slug} header={header} onAsk={onAsk} />
  ) : (
    <ChatPane
      repoId={target.repoId}
      chatId={target.chatId}
      running={header.running}
      onAsk={onAsk}
    />
  );
}

function Failed({ error, retry }: { error: Error; retry: () => void }) {
  return (
    <Alert variant="destructive">
      <AlertDescription className="flex flex-wrap items-center gap-2">
        Could not load what happened: {error.message}
        <Button variant="outline" size="sm" className="max-md:h-11" onClick={retry}>
          Retry
        </Button>
      </AlertDescription>
    </Alert>
  );
}

const loading = (
  <div className="flex flex-col gap-3" aria-busy="true" aria-label="Loading what happened">
    <Skeleton className="h-12 rounded-xl" />
    <Skeleton className="h-24 rounded-xl" />
    <Skeleton className="h-32 rounded-xl" />
  </div>
);

function Indexing({ indexing }: { indexing: UsageIndexing | null }) {
  if (!indexing) return null;
  return (
    <p role="status" className="text-sm text-muted-foreground">
      Indexing {indexing.done} of {indexing.total} sessions… The numbers below are what is indexed
      so far.
    </p>
  );
}

/** Tokens · cost · requests · tool calls · errors, then the link to the Usage page. */
function TotalsLine({
  totals,
  toolCalls,
  errors,
  stops,
  href,
}: {
  totals: UsageTotals;
  toolCalls: number;
  errors: number;
  stops?: UsageStops;
  href: string;
}) {
  const note = unknownNote(totals);
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm tabular-nums">
      <span>{fmtTokens(totalTokens(totals))} tokens</span>
      <span>{fmtCost(totals.costUsd)}</span>
      <span>{totals.requests} requests</span>
      <span>{toolCalls} tool calls</span>
      <span className={errors > 0 ? 'text-destructive' : 'text-muted-foreground'}>
        {errors} {errors === 1 ? 'error' : 'errors'}
      </span>
      {stopsText(stops) && (
        <span className="text-xs text-muted-foreground">{stopsText(stops)}</span>
      )}
      {note && <span className="text-xs text-muted-foreground">{note}</span>}
      <a className="underline underline-offset-2 max-md:py-2" href={href}>
        Open usage
      </a>
    </div>
  );
}

/** The top three rows by cost (the server sends them in that order), one line each. */
function TopList({
  title,
  rows,
  href,
  agents = false,
}: {
  title: string;
  rows: UsageRow[];
  href: string;
  agents?: boolean;
}) {
  if (rows.length === 0) return null;
  return (
    <section className="flex min-w-0 flex-1 flex-col gap-1">
      <h3 className="text-xs font-semibold text-muted-foreground">{title}</h3>
      <ul className="flex flex-col gap-1 text-sm">
        {rows.slice(0, 3).map((r) => (
          <li key={r.key} className="flex flex-wrap items-baseline gap-x-2 tabular-nums">
            <span className="min-w-0 break-words font-medium">
              {agents ? agentName(r.label) : r.label}
            </span>
            <span className="text-xs text-muted-foreground">
              {fmtTokens(totalTokens(r.totals))} tokens · {fmtCost(r.totals.costUsd)}
            </span>
            {(r.errors ?? 0) > 0 && (
              <span className="text-xs text-destructive">
                {r.errors} {r.errors === 1 ? 'error' : 'errors'}
              </span>
            )}
            {stopsText(r.stops) && (
              <span className="text-xs text-muted-foreground">{stopsText(r.stops)}</span>
            )}
          </li>
        ))}
      </ul>
      <a className="w-fit text-xs underline underline-offset-2 max-md:py-2" href={href}>
        All in Usage →
      </a>
    </section>
  );
}

function Breakdown({
  byAgent,
  byTool,
  href,
}: {
  byAgent: UsageRow[];
  byTool: UsageRow[];
  href: string;
}) {
  return (
    <div className="flex flex-col gap-4 sm:flex-row">
      <TopList title="Top agents" rows={byAgent} href={href} agents />
      <TopList title="Top tools" rows={byTool} href={href} />
    </div>
  );
}

/** "Ask about this": a ghost button beside a section's toggle; it fills the composer and never sends. */
function AskButton({
  label,
  question,
  onAsk,
}: {
  label: string;
  question: string;
  onAsk: (q: string) => void;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className="shrink-0 max-md:h-11"
      aria-label={label}
      onClick={() => onAsk(question)}
    >
      <MessageSquareIcon /> Ask about this
    </Button>
  );
}

/** Token details, closed at first: model requests, tokens and the cache numbers (and the top agents and tools). */
function TokenDetails({
  totals,
  byAgent,
  byTool,
  href,
}: {
  totals: UsageTotals;
  byAgent: UsageRow[];
  byTool: UsageRow[];
  href: string;
}) {
  const rows: [string, string][] = [
    ['Model requests', String(totals.requests)],
    ['Input tokens', fmtTokens(totals.input)],
    ['Output tokens', fmtTokens(totals.output)],
    ...(totals.thinking !== null
      ? [['Thinking tokens', fmtTokens(totals.thinking)] as [string, string]]
      : []),
    ['Cache read', fmtTokens(totals.cacheRead)],
    ['Cache write (5 min)', fmtTokens(totals.cacheWrite5m)],
    ['Cache write (1 h)', fmtTokens(totals.cacheWrite1h)],
  ];
  return (
    <Collapsible className="rounded-lg border bg-card">
      <CollapsibleTrigger asChild>
        <button
          type="button"
          className="group/details flex min-h-11 w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ChevronRightIcon
            className="size-4 shrink-0 group-data-[state=open]/details:hidden"
            aria-hidden
          />
          <ChevronDownIcon
            className="size-4 shrink-0 group-data-[state=closed]/details:hidden"
            aria-hidden
          />
          <b className="font-medium">Token details</b>
          <span className="ml-auto text-xs text-muted-foreground">Requests, tokens and cache</span>
        </button>
      </CollapsibleTrigger>
      <CollapsibleContent className="flex flex-col gap-3 px-3 pb-3">
        <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm tabular-nums">
          {rows.map(([k, v]) => (
            <div key={k} className="col-span-2 grid grid-cols-subgrid">
              <dt className="text-muted-foreground">{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
        <Breakdown byAgent={byAgent} byTool={byTool} href={href} />
      </CollapsibleContent>
    </Collapsible>
  );
}

function TaskPane({
  repoId,
  slug,
  header,
  onAsk,
}: {
  repoId: string;
  slug: string;
  header: Header;
  onAsk: (question: string) => void;
}) {
  const usage = useTaskUsage(repoId, slug, header.running);
  const d = usage.data;
  if (usage.error && !d) return <Failed error={usage.error} retry={() => void usage.refetch()} />;
  if (!d) return loading;
  if (d.totals.requests === 0)
    return (
      <>
        <Indexing indexing={d.indexing} />
        <p className="text-sm text-muted-foreground">Nothing recorded for this task yet.</p>
        {(header.steps ?? []).length > 0 && (
          <ReviewTimeline repoId={repoId} slug={slug} header={header} usage={d} onAsk={onAsk} />
        )}
      </>
    );
  const errors = d.steps.reduce((n, s) => n + s.errors, 0);
  const stops = sumStops(d.steps.map((s) => s.stops));
  const href = usageTaskHash(repoId, slug);
  return (
    <>
      <Indexing indexing={d.indexing} />
      <TotalsLine
        totals={d.totals}
        toolCalls={sumCalls(d.byStep)}
        errors={errors}
        stops={stops}
        href={href}
      />
      <ReviewTimeline repoId={repoId} slug={slug} header={header} usage={d} onAsk={onAsk} />
      <TokenDetails totals={d.totals} byAgent={d.byAgent} byTool={d.byTool} href={href} />
    </>
  );
}

function ChatPane({
  repoId,
  chatId,
  running,
  onAsk,
}: {
  repoId: string;
  chatId: string;
  running: boolean;
  onAsk: (question: string) => void;
}) {
  // A chat's id is its Claude session's id.
  const usage = useSessionUsage(repoId, chatId, running);
  const d = usage.data;
  if (usage.error && !d) return <Failed error={usage.error} retry={() => void usage.refetch()} />;
  if (!d) return loading;
  if (d.totals.requests === 0)
    return (
      <>
        <Indexing indexing={d.indexing} />
        <p className="text-sm text-muted-foreground">Nothing recorded for this chat yet.</p>
      </>
    );
  const errors = d.byTool.reduce((n, r) => n + (r.errors ?? 0), 0);
  const stops = sumStops(d.byTool.map((r) => r.stops));
  const href = usageSessionHash(repoId, chatId);
  const question =
    errors > 0 ? `Why did ${errors} tool calls fail in this chat?` : 'What happened in this chat?';
  return (
    <>
      <Indexing indexing={d.indexing} />
      <TotalsLine
        totals={d.totals}
        toolCalls={sumCalls(d.byAgent)}
        errors={errors}
        stops={stops}
        href={href}
      />
      <section aria-label="Transcript" className="flex flex-col gap-2">
        <SessionSection
          repoId={repoId}
          sessionId={chatId}
          detail={
            d.session.first !== null
              ? `since ${fmtWhen(d.session.first)}`
              : 'the whole conversation'
          }
          live={running}
          action={<AskButton label="Ask about this chat" question={question} onAsk={onAsk} />}
        />
      </section>
      <TokenDetails totals={d.totals} byAgent={d.byAgent} byTool={d.byTool} href={href} />
    </>
  );
}
