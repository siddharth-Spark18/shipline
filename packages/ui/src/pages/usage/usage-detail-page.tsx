import { useState, type ReactNode } from 'react';
import { ArrowLeftIcon, ChevronDownIcon, ChevronRightIcon } from 'lucide-react';
import { cn } from '@/lib/cn';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { usageQueryString } from '@/lib/api';
import {
  useSessionTranscript,
  useSessionUsage,
  useTaskTranscript,
  useTaskUsage,
} from '@/lib/queries';
import { USAGE_HASH, chatHash, usageViewHash } from '@/lib/routes';
import { pageDetail } from '@/lib/layout';
import { fmtCost, fmtTokens, fmtWhen, totalTokens } from '@/lib/usage';
import type {
  UsageFilters,
  UsageGroup,
  UsageIndexing,
  UsageRow,
  UsageTranscript,
} from '@/lib/types';
import { RowsTable } from '@/pages/usage/breakdown-table';
import { Totals } from '@/pages/usage/usage-page';
import { Transcript } from '@/pages/usage/usage-transcript';

/** The task or the session a detail page is about. */
export type DetailTarget =
  | { kind: 'task'; repoId: string; slug: string }
  | { kind: 'session'; repoId: string; sessionId: string };

const sumCalls = (rows: UsageRow[]) => rows.reduce((n, r) => n + r.toolCalls, 0);

/** The explorer with a view: what a click on a row of these tables opens. */
const explorerHref = (group: UsageGroup, filters: UsageFilters): string =>
  usageViewHash(usageQueryString({ range: 'all', group, filters }));

/** What a transcript query shows: a skeleton while it loads, its error, "Nothing in this section." or the entries. */
export function TranscriptBody({
  query,
  repoId,
}: {
  query: { data: UsageTranscript | undefined; isPending: boolean; error: Error | null };
  repoId: string;
}) {
  return (
    <>
      {query.isPending && !query.error && (
        <Skeleton className="h-20 rounded-md" aria-label="Loading the transcript" />
      )}
      {query.error && (
        <Alert variant="destructive">
          <AlertDescription>Could not load the transcript: {query.error.message}</AlertDescription>
        </Alert>
      )}
      {query.data && query.data.entries.length === 0 && (
        <p className="text-sm text-muted-foreground">Nothing in this section.</p>
      )}
      {query.data && <Transcript entries={query.data.entries} repoId={repoId} />}
    </>
  );
}

/**
 * One step's transcript body, for a caller that shows it only while the step is open: mounting it starts the request (the
 * same one `StepSection` makes when it is opened), so a closed step loads nothing.
 */
export function StepTranscript({
  repoId,
  slug,
  step,
  live = false,
}: {
  repoId: string;
  slug: string;
  step: string;
  live?: boolean;
}) {
  const query = useTaskTranscript(repoId, slug, step, true, live);
  return <TranscriptBody query={query} repoId={repoId} />;
}

/** A collapsible section of a transcript: its header always shows, its entries only once it is open. */
function SectionShell({
  title,
  detail,
  open,
  onToggle,
  badges,
  action,
  query,
  repoId,
}: {
  title: string;
  detail: string;
  badges?: ReactNode;
  action?: ReactNode;
  open: boolean;
  onToggle: () => void;
  query: { data: UsageTranscript | undefined; isPending: boolean; error: Error | null };
  repoId: string;
}) {
  return (
    <section className="flex flex-col gap-2 rounded-lg border bg-card">
      <div className="flex items-center gap-2 pr-2">
        <h3 className="min-w-0 flex-1 text-sm">
          <button
            type="button"
            aria-expanded={open}
            className="flex min-h-11 w-full flex-wrap items-center gap-x-2 gap-y-0.5 px-3 py-2 text-left"
            onClick={onToggle}
          >
            {open ? (
              <ChevronDownIcon className="size-4 shrink-0" aria-hidden />
            ) : (
              <ChevronRightIcon className="size-4 shrink-0" aria-hidden />
            )}
            <b className="font-medium">{title}</b>
            <span className="text-xs text-muted-foreground tabular-nums">{detail}</span>
            {badges}
          </button>
        </h3>
        {action}
      </div>
      {open && (
        <div className="flex flex-col gap-2 px-3 pb-3">
          <TranscriptBody query={query} repoId={repoId} />
        </div>
      )}
    </section>
  );
}

/** One step's section of a task's transcript: read from the session files when it is first opened. */
export function StepSection({
  repoId,
  slug,
  step,
  name,
  detail,
  badges,
  action,
  live = false,
}: {
  repoId: string;
  slug: string;
  /** The step's id (the transcript's key). */
  step: string;
  /** The step's name, shown as the title; the id when missing. */
  name?: string;
  detail: string;
  /** Small elements shown after the detail, inside the toggle. */
  badges?: ReactNode;
  /** Shown in the header row beside the toggle (not inside it). */
  action?: ReactNode;
  /** Refetch the open transcript every 30 s. */
  live?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const query = useTaskTranscript(repoId, slug, step, open, live);
  return (
    <SectionShell
      title={name || step}
      detail={detail}
      badges={badges}
      action={action}
      open={open}
      onToggle={() => setOpen((o) => !o)}
      query={query}
      repoId={repoId}
    />
  );
}

/** A whole session's transcript as one section. */
export function SessionSection({
  repoId,
  sessionId,
  detail,
  badges,
  action,
  live = false,
}: {
  repoId: string;
  sessionId: string;
  detail: string;
  badges?: ReactNode;
  action?: ReactNode;
  live?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const query = useSessionTranscript(repoId, sessionId, open, live);
  return (
    <SectionShell
      title="The whole session"
      detail={detail}
      badges={badges}
      action={action}
      open={open}
      onToggle={() => setOpen((o) => !o)}
      query={query}
      repoId={repoId}
    />
  );
}

/** One table of the page, with its heading. */
function Table({
  title,
  rows,
  group,
  hrefOf,
  note,
}: {
  title: string;
  rows: UsageRow[];
  group: UsageGroup;
  hrefOf: (row: UsageRow) => string | null;
  note?: string;
}) {
  if (rows.length === 0) return null;
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-sm font-semibold">{title}</h2>
      <RowsTable rows={rows} group={group} caption={title} hrefOf={hrefOf} />
      {note && <p className="text-xs text-muted-foreground">{note}</p>}
    </section>
  );
}

/** From 1400px the summary (the totals) stands in a column beside the tables and the transcript. */
function Split({ summary, children }: { summary: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-4 min-[1400px]:grid min-[1400px]:grid-cols-[360px_minmax(0,1fr)] min-[1400px]:items-start">
      <div className="min-[1400px]:sticky min-[1400px]:top-4">{summary}</div>
      <div className="flex min-w-0 flex-col gap-4">{children}</div>
    </div>
  );
}

function Frame({
  title,
  badges,
  meta,
  indexing,
  children,
}: {
  title: string;
  badges?: ReactNode;
  meta?: ReactNode;
  indexing: UsageIndexing | null | undefined;
  children: ReactNode;
}) {
  return (
    <div className={cn('mx-auto flex flex-col gap-4 p-4', pageDetail)}>
      <div className="flex flex-col gap-2">
        <Button asChild size="sm" variant="ghost" className="w-fit max-md:h-11">
          <a href={USAGE_HASH}>
            <ArrowLeftIcon /> Usage
          </a>
        </Button>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="min-w-0 break-words text-base font-semibold">{title}</h1>
          {badges}
        </div>
        {meta && <div className="flex flex-wrap items-center gap-x-3 text-sm">{meta}</div>}
      </div>
      {indexing && (
        <p role="status" className="text-sm text-muted-foreground">
          Indexing {indexing.done} of {indexing.total} sessions… The numbers below are what is
          indexed so far.
        </p>
      )}
      {children}
    </div>
  );
}

const loading = (
  <div className="flex flex-col gap-3" aria-busy="true" aria-label="Loading usage">
    <Skeleton className="h-24 rounded-xl" />
    <Skeleton className="h-56 rounded-xl" />
  </div>
);

function Failed({ error, retry }: { error: Error; retry: () => void }) {
  return (
    <Alert variant="destructive">
      <AlertDescription className="flex flex-wrap items-center gap-2">
        Could not load usage: {error.message}
        <Button variant="outline" size="sm" onClick={retry}>
          Retry
        </Button>
      </AlertDescription>
    </Alert>
  );
}

/** `#/usage/task/<repoId>/<slug>`: a task's header, totals, the tables by step, agent and tool, and the transcript by step. */
function TaskPage({ repoId, slug }: { repoId: string; slug: string }) {
  const usage = useTaskUsage(repoId, slug);
  const d = usage.data;
  if (usage.error)
    return (
      <Frame title="Task usage" indexing={null}>
        <Failed error={usage.error} retry={() => void usage.refetch()} />
      </Frame>
    );
  if (!d)
    return (
      <Frame title="Task usage" indexing={null}>
        {loading}
      </Frame>
    );
  const base = { repo: repoId, task: slug };
  const t = d.task;
  return (
    <Frame
      title={t.title}
      indexing={d.indexing}
      badges={
        <>
          {t.type && <Badge variant="secondary">{t.type}</Badge>}
          <Badge variant={t.status === 'open' ? 'default' : 'outline'}>{t.status}</Badge>
        </>
      }
      meta={
        t.chatId ? (
          <a className="underline underline-offset-2 max-md:py-2" href={chatHash(t.chatId)}>
            Open the task&apos;s chat
          </a>
        ) : undefined
      }
    >
      {d.totals.requests === 0 ? (
        <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
          No usage recorded for this task.
        </p>
      ) : (
        <Split summary={<Totals t={d.totals} toolCalls={sumCalls(d.byStep)} stacked />}>
          <Table
            title="By step"
            rows={d.byStep}
            group="step"
            hrefOf={(r) => explorerHref('tool', { ...base, step: r.key })}
          />
          <Table
            title="By agent"
            rows={d.byAgent}
            group="agent"
            hrefOf={(r) => explorerHref('tool', { ...base, agent: r.key })}
          />
          <Table
            title="By tool"
            rows={d.byTool}
            group="tool"
            hrefOf={(r) => explorerHref('target', { ...base, tool: r.key })}
            note="A tool's tokens and cost are the share of the requests that made its calls; a request with several calls gives each an equal part. Result sizes are estimates (characters divided by 4)."
          />
          <section aria-labelledby="usage-transcript" className="flex flex-col gap-2">
            <h2 id="usage-transcript" className="text-sm font-semibold">
              Transcript by step
            </h2>
            {d.steps.map((s) => (
              <StepSection
                key={s.step}
                repoId={repoId}
                slug={slug}
                step={s.step}
                name={s.name}
                detail={`${fmtTokens(totalTokens(s.totals))} tokens · ${fmtCost(s.totals.costUsd)} · ${s.entryCount} requests and tool calls`}
              />
            ))}
          </section>
        </Split>
      )}
    </Frame>
  );
}

/** `#/usage/session/<repoId>/<sessionId>`: the same page for one session (the "No task" ones), the transcript as one section. */
function SessionPage({ repoId, sessionId }: { repoId: string; sessionId: string }) {
  const usage = useSessionUsage(repoId, sessionId);
  const d = usage.data;
  if (usage.error)
    return (
      <Frame title="Session usage" indexing={null}>
        <Failed error={usage.error} retry={() => void usage.refetch()} />
      </Frame>
    );
  if (!d)
    return (
      <Frame title="Session usage" indexing={null}>
        {loading}
      </Frame>
    );
  const s = d.session;
  const base = { repo: repoId };
  return (
    <Frame
      title={`Session ${s.sessionId.slice(0, 8)}`}
      indexing={d.indexing}
      meta={
        <>
          <span>{s.project}</span>
          {s.first !== null && (
            <span className="text-muted-foreground">
              {fmtWhen(s.first)}
              {s.last !== null ? ` to ${fmtWhen(s.last)}` : ''}
            </span>
          )}
        </>
      }
    >
      {d.totals.requests === 0 ? (
        <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
          No usage recorded for this session.
        </p>
      ) : (
        <Split summary={<Totals t={d.totals} toolCalls={sumCalls(d.byAgent)} stacked />}>
          <Table
            title="By agent"
            rows={d.byAgent}
            group="agent"
            hrefOf={(r) => explorerHref('tool', { ...base, agent: r.key })}
          />
          <Table
            title="By tool"
            rows={d.byTool}
            group="tool"
            hrefOf={(r) => explorerHref('target', { ...base, tool: r.key })}
            note="A tool's tokens and cost are the share of the requests that made its calls. Result sizes are estimates (characters divided by 4)."
          />
          <section aria-labelledby="usage-transcript" className="flex flex-col gap-2">
            <h2 id="usage-transcript" className="text-sm font-semibold">
              Transcript
            </h2>
            <SessionSection
              repoId={repoId}
              sessionId={sessionId}
              detail={`${fmtTokens(totalTokens(d.totals))} tokens · ${fmtCost(d.totals.costUsd)}`}
            />
          </section>
        </Split>
      )}
    </Frame>
  );
}

/** The task page and the session page: one component, with steps when it is a task. */
export function UsageDetailPage({ target }: { target: DetailTarget }) {
  return target.kind === 'task' ? (
    <TaskPage repoId={target.repoId} slug={target.slug} />
  ) : (
    <SessionPage repoId={target.repoId} sessionId={target.sessionId} />
  );
}
