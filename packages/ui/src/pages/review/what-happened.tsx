import type { ReactNode } from 'react';
import { MessageSquareIcon } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useSessionUsage, useTaskUsage } from '@/lib/queries';
import { usageSessionHash, usageTaskHash } from '@/lib/routes';
import { fmtCost, fmtTokens, fmtWhen, totalTokens, unknownNote } from '@/lib/usage';
import type {
  LiveReviewData,
  ReviewTarget,
  UsageIndexing,
  UsageRow,
  UsageTotals,
} from '@/lib/types';
import { SessionSection, StepSection } from '@/pages/usage/usage-detail-page';

type Header = LiveReviewData['header'];

const sumCalls = (rows: UsageRow[]) => rows.reduce((n, r) => n + r.toolCalls, 0);

/** `plan` -> `Plan`, `commit-pr` -> `Commit pr`: a step id as a label. */
const stepName = (id: string) => {
  const s = id.replace(/[-_]/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
};

const failed = (n: number) => `${n} failed call${n === 1 ? '' : 's'}`;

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

/** Tokens · cost · requests · tool calls · failed calls, then the link to the Usage page. */
function TotalsLine({
  totals,
  toolCalls,
  errors,
  href,
}: {
  totals: UsageTotals;
  toolCalls: number;
  errors: number;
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
        {errors} failed calls
      </span>
      {note && <span className="text-xs text-muted-foreground">{note}</span>}
      <a className="underline underline-offset-2 max-md:py-2" href={href}>
        Open usage
      </a>
    </div>
  );
}

/** The top three rows by cost (the server sends them in that order), one line each. */
function TopList({ title, rows, href }: { title: string; rows: UsageRow[]; href: string }) {
  if (rows.length === 0) return null;
  return (
    <section className="flex min-w-0 flex-1 flex-col gap-1">
      <h3 className="text-xs font-semibold text-muted-foreground">{title}</h3>
      <ul className="flex flex-col gap-1 text-sm">
        {rows.slice(0, 3).map((r) => (
          <li key={r.key} className="flex flex-wrap items-baseline gap-x-2 tabular-nums">
            <span className="min-w-0 break-words font-medium">{r.label}</span>
            <span className="text-xs text-muted-foreground">
              {fmtTokens(totalTokens(r.totals))} tokens · {fmtCost(r.totals.costUsd)}
            </span>
            {(r.errors ?? 0) > 0 && (
              <span className="text-xs text-destructive">{r.errors} failed</span>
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
      <TopList title="Top agents" rows={byAgent} href={href} />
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

/** A step's status after its name: Current (with a Running dot while it runs), or Done. */
function StatusMarker({ current, running }: { current: boolean; running: boolean }) {
  if (!current) return <span className="text-xs text-muted-foreground">Done</span>;
  return (
    <span className="flex items-center gap-1 text-xs font-medium">
      {running && <span className="size-1.5 rounded-full bg-primary" aria-hidden />}
      Current{running ? ' · Running' : ''}
    </span>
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
      </>
    );
  const errors = d.steps.reduce((n, s) => n + s.errors, 0);
  const href = usageTaskHash(repoId, slug);
  return (
    <>
      <Indexing indexing={d.indexing} />
      <TotalsLine totals={d.totals} toolCalls={sumCalls(d.byStep)} errors={errors} href={href} />
      <Breakdown byAgent={d.byAgent} byTool={d.byTool} href={href} />
      <section aria-label="Steps" className="flex flex-col gap-2">
        <h3 className="text-xs font-semibold text-muted-foreground">Steps</h3>
        {d.steps.map((s) => {
          const name = s.name || stepName(s.step);
          const question =
            s.errors > 0
              ? `Why did ${s.errors} tool calls fail in the ${name} step?`
              : `What happened in the ${name} step?`;
          const badges: ReactNode = (
            <>
              {s.errors > 0 && (
                <span className="text-xs text-destructive">· {s.errors} failed</span>
              )}
              <StatusMarker current={s.step === header.step} running={header.running} />
            </>
          );
          return (
            <StepSection
              key={s.step}
              repoId={repoId}
              slug={slug}
              step={s.step}
              name={s.name}
              detail={`${fmtTokens(totalTokens(s.totals))} tokens · ${fmtCost(s.totals.costUsd)} · ${s.entryCount} requests and tool calls`}
              badges={badges}
              live={header.running}
              action={
                <AskButton
                  label={`Ask about the ${s.step} step`}
                  question={question}
                  onAsk={onAsk}
                />
              }
            />
          );
        })}
      </section>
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
  const href = usageSessionHash(repoId, chatId);
  const question =
    errors > 0 ? `Why did ${errors} tool calls fail in this chat?` : 'What happened in this chat?';
  return (
    <>
      <Indexing indexing={d.indexing} />
      <TotalsLine totals={d.totals} toolCalls={sumCalls(d.byAgent)} errors={errors} href={href} />
      <Breakdown byAgent={d.byAgent} byTool={d.byTool} href={href} />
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
    </>
  );
}
