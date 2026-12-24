import { useMemo, useState, type ReactNode } from 'react';
import { DownloadIcon, InfoIcon, XIcon } from 'lucide-react';
import { cn } from '@/lib/cn';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { EmptyState } from '@/components/empty-state';
import { Page, PageHeader } from '@/components/page';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { api, usageQueryString, type UsageQuery } from '@/lib/api';
import { useProjects, useUsage } from '@/lib/queries';
import { usageViewHash } from '@/lib/routes';
import {
  FILTER_KEYS,
  GROUP_TITLE,
  PICKABLE_GROUPS,
  chipText,
  drilled,
  fmtCost,
  fmtTokens,
  parseUsageSearch,
  sanitizeFilters,
  totalTokens,
  unknownNote,
  withoutFilter,
} from '@/lib/usage';
import type { UsageRange, UsageReport, UsageRow, UsageTotals } from '@/lib/types';
import { BreakdownList } from '@/pages/usage/breakdown-list';
import { RowsTable } from '@/pages/usage/breakdown-table';
import { TrendCharts } from '@/pages/usage/trend-chart';

const ALL_PROJECTS = '__all__';

function Stat({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5 rounded-xl border bg-card p-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-xl font-extrabold tracking-tight tabular-nums">{value}</dd>
      {detail && <dd className="text-xs text-muted-foreground">{detail}</dd>}
    </div>
  );
}

/** The totals of a view, a task or a session: input, output, cache, cost and, when known, the tool calls. */
export function Totals({
  t,
  asOf,
  toolCalls,
  stacked = false,
}: {
  t: UsageTotals;
  /** The date the bundled prices are from; left out where the page has no report to take it from. */
  asOf?: string | null;
  toolCalls?: number;
  /** In a narrow column beside a table: two stats per row at every width. */
  stacked?: boolean;
}) {
  const note = unknownNote(t);
  return (
    <section aria-labelledby="usage-totals" className="flex flex-col gap-2">
      <h2 id="usage-totals" className="sr-only">
        Totals
      </h2>
      <dl className={cn('grid grid-cols-2 gap-2', !stacked && 'md:grid-cols-3 lg:grid-cols-6')}>
        <Stat label="Input tokens" value={fmtTokens(t.input)} />
        <Stat
          label="Output tokens"
          value={fmtTokens(t.output)}
          detail={t.thinking !== null ? `${fmtTokens(t.thinking)} of it thinking` : undefined}
        />
        <Stat label="Cache read tokens" value={fmtTokens(t.cacheRead)} />
        <Stat label="Cache write tokens" value={fmtTokens(t.cacheWrite5m + t.cacheWrite1h)} />
        <Stat
          label="API-equivalent cost"
          value={fmtCost(t.costUsd)}
          detail={asOf ? `Prices as of ${asOf}` : undefined}
        />
        {toolCalls !== undefined && <Stat label="Tool calls" value={String(toolCalls)} />}
      </dl>
      <p className="text-xs text-muted-foreground">
        {fmtTokens(totalTokens(t))} tokens in {t.requests} requests. Cost is what the same tokens
        would cost at API prices, not a bill.
        {note ? ` Cost ${note}.` : ''}
      </p>
    </section>
  );
}

const RANGE_OPTIONS: { value: UsageRange; label: string; name: string }[] = [
  { value: 'today', label: 'Today', name: 'Today' },
  { value: '7d', label: '7d', name: '7 days' },
  { value: '30d', label: '30d', name: '30 days' },
  { value: 'all', label: 'All', name: 'All time' },
];

/** What the change chip compares with: "yesterday", "previous 7 days", "previous 30 days". */
const PREVIOUS_LABEL: Partial<Record<UsageRange, string>> = {
  today: 'yesterday',
  '7d': 'previous 7 days',
  '30d': 'previous 30 days',
};

/**
 * "↑ 12% vs previous 30 days" under the cost: green when the cost fell, amber when it rose. Hidden for All, when the previous
 * window had no usage or no price, and when this period has none.
 */
function ChangeChip({ report }: { report: UsageReport }) {
  const prev = report.previous;
  const label = PREVIOUS_LABEL[report.range];
  const now = report.totals.costUsd;
  if (!prev || !label || prev.requests === 0 || !prev.costUsd || now === null) return null;
  const pct = Math.round(((now - prev.costUsd) / prev.costUsd) * 100);
  const up = pct > 0;
  return (
    <span
      className={cn(
        'inline-flex h-6 w-fit items-center rounded-full px-2 text-xs font-medium tabular-nums',
        pct === 0
          ? 'bg-muted text-muted-foreground'
          : up
            ? 'bg-warning-bg text-warning'
            : 'bg-stage-done/15 text-stage-done',
      )}
    >
      {pct === 0 ? `No change vs ${label}` : `${up ? '↑' : '↓'} ${Math.abs(pct)}% vs ${label}`}
    </span>
  );
}

/** What the Requests tile says its count covers: "today", "in 7 days", "across all time". */
const periodText = (range: UsageRange): string => {
  const name = RANGE_OPTIONS.find((o) => o.value === range)?.name ?? '';
  return range === 'today' ? 'today' : range === 'all' ? 'across all time' : `in ${name}`;
};

function Tile({
  label,
  labelExtra,
  value,
  sub,
  extra,
  note,
}: {
  label: string;
  labelExtra?: ReactNode;
  value: string;
  sub?: ReactNode;
  extra?: ReactNode;
  note?: string;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5 rounded-xl border bg-card p-4">
      <dt className="flex items-center gap-1.5 text-meta">
        {label}
        {labelExtra}
      </dt>
      <dd className="text-[32px] leading-10 font-semibold tabular-nums">{value}</dd>
      {sub && <dd className="text-meta tabular-nums">{sub}</dd>}
      {extra && <dd className="mt-auto pt-1">{extra}</dd>}
      {note && <dd className="text-meta">{note}</dd>}
    </div>
  );
}

/** The headline as three tiles: the API-equivalent cost (with the change under it), Tokens and Requests. */
function Headline({ report }: { report: UsageReport }) {
  const t = report.totals;
  const note = unknownNote(t);
  const detailBox =
    'rounded-md border bg-background px-3 py-1.5 text-xs text-muted-foreground tabular-nums';
  return (
    <section aria-label="Totals">
      <dl className="grid grid-cols-1 gap-3 md:grid-cols-3">
        <Tile
          label="API-equivalent cost"
          labelExtra={
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-label="What API-equivalent cost means"
                  className="inline-flex size-5 items-center justify-center rounded-full outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring max-md:size-11"
                >
                  <InfoIcon className="size-3.5" aria-hidden />
                </button>
              </TooltipTrigger>
              <TooltipContent className="max-w-64 text-wrap">
                What these tokens would cost at API prices, not a bill.
                {report.pricesAsOf ? ` Prices as of ${report.pricesAsOf}.` : ''}
              </TooltipContent>
            </Tooltip>
          }
          value={fmtCost(t.costUsd)}
          sub={<ChangeChip report={report} />}
          note={note ? `Cost ${note}.` : undefined}
        />
        <Tile
          label="Tokens"
          value={fmtTokens(totalTokens(t))}
          sub={`across ${t.requests} ${t.requests === 1 ? 'request' : 'requests'}`}
          extra={
            <p className={detailBox}>
              {fmtTokens(t.input)} in · {fmtTokens(t.output)} out · {fmtTokens(t.cacheRead)} cache
              read · {fmtTokens(t.cacheWrite5m + t.cacheWrite1h)} cache write
            </p>
          }
        />
        <Tile
          label="Requests"
          value={String(t.requests)}
          sub={periodText(report.range)}
          extra={
            report.pricesAsOf ? <p className={detailBox}>Prices as of {report.pricesAsOf}</p> : null
          }
        />
      </dl>
    </section>
  );
}

/** A small line illustration for the empty state: three bars on a baseline. */
function BarsIllustration() {
  return (
    <svg
      viewBox="0 0 64 48"
      className="h-12 w-16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
    >
      <path d="M6 42h52" strokeLinecap="round" />
      <rect x="12" y="26" width="9" height="16" rx="2" />
      <rect x="27" y="14" width="9" height="28" rx="2" />
      <rect x="42" y="20" width="9" height="22" rx="2" />
    </svg>
  );
}

/**
 * `#/usage`: where tokens go. Token use and API-equivalent cost across every registered project, sliced by project, task,
 * step, agent, tool and target. The view (range, grouping, chips) is the address's query, so it can be shared and Back steps
 * through the drill-downs. Top to bottom: the filter bar, the headline, two charts in one row (cost and tokens per day) and
 * the breakdown.
 */
export function UsagePage({ search }: { search: string }) {
  const query = useMemo(() => parseUsageSearch(search), [search]);
  const usage = useUsage(query);
  const projects = useProjects();
  const report = usage.data;
  const [allColumns, setAllColumns] = useState(false);

  const names = useMemo(
    () =>
      new Map(
        (projects.data ?? []).filter((p) => !p.worktreeOf).map((p) => [p.id, p.name] as const),
      ),
    [projects.data],
  );
  const go = (q: UsageQuery) => {
    window.location.hash = usageViewHash(usageQueryString(q));
  };
  const setProject = (id: string) => {
    const filters = { ...query.filters };
    // A task slug and a step belong to one project: changing it drops the chips under it.
    delete filters.task;
    delete filters.step;
    delete filters.session;
    if (id === ALL_PROJECTS) delete filters.repo;
    else filters.repo = id;
    go({
      ...query,
      group: query.group === 'session' ? 'task' : query.group,
      filters: sanitizeFilters(filters),
    });
  };
  const chips = FILTER_KEYS.filter((k) => query.filters[k]);
  const onDrill = (row: UsageRow) => go(drilled(query, row));
  const empty = report && report.totals.requests === 0 && !report.indexing;
  const projectOptions = [...names].sort((a, b) => a[1].localeCompare(b[1]));
  // Group by offers the five groupings; a drilled view (target, session) shows its own name, which isn't in the list.
  const groupValue = PICKABLE_GROUPS.includes(query.group) ? query.group : '';

  return (
    <Page width="wide" className="flex flex-col gap-5">
      <PageHeader title="Usage" className="mb-0" />

      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div
          role="group"
          aria-label="Range"
          className="inline-flex rounded-lg bg-muted p-0.5 max-md:w-full"
        >
          {RANGE_OPTIONS.map((r) => (
            <button
              key={r.value}
              type="button"
              aria-pressed={query.range === r.value}
              className={cn(
                'h-7 rounded-md px-3 text-sm font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:h-11 max-md:flex-1',
                query.range === r.value
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground',
              )}
              onClick={() => go({ ...query, range: r.value })}
            >
              {r.label}
              {/* The full name after the short label (the name starts with the text on screen). */}
              {r.name !== r.label && <span className="sr-only">{` (${r.name})`}</span>}
            </button>
          ))}
        </div>
        <Select value={query.filters.repo ?? ALL_PROJECTS} onValueChange={setProject}>
          <SelectTrigger size="sm" className="max-md:h-11" aria-label="Project">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL_PROJECTS}>All projects</SelectItem>
            {projectOptions.map(([id, name]) => (
              <SelectItem key={id} value={id}>
                {name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={groupValue}
          onValueChange={(g) => go({ ...query, group: g as UsageQuery['group'] })}
        >
          <SelectTrigger size="sm" className="max-md:h-11" aria-label="Group by">
            <span className="text-muted-foreground">Group by</span>
            <SelectValue placeholder={GROUP_TITLE[query.group]} />
          </SelectTrigger>
          <SelectContent>
            {PICKABLE_GROUPS.map((g) => (
              <SelectItem key={g} value={g}>
                {GROUP_TITLE[g]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span className="flex-1" />
        {report && !empty && (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button asChild variant="ghost" size="icon-sm" className="max-md:size-11">
                <a href={api.usageCsvUrl(query)} download aria-label="Export CSV">
                  <DownloadIcon />
                </a>
              </Button>
            </TooltipTrigger>
            <TooltipContent>Export CSV</TooltipContent>
          </Tooltip>
        )}
      </div>

      {chips.length > 0 && (
        <ul aria-label="Filters" className="flex flex-wrap items-center gap-2">
          {chips.map((k) => {
            const text = chipText(k, query.filters[k] as string, names.get(query.filters[k] ?? ''));
            return (
              <li
                key={k}
                className="flex items-center gap-1 rounded-full border bg-secondary py-0.5 pr-0.5 pl-3 text-xs"
              >
                <span className="break-all">{text}</span>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  className="max-md:size-11"
                  aria-label={`Remove filter ${text}`}
                  onClick={() => go(withoutFilter(query, k))}
                >
                  <XIcon />
                </Button>
              </li>
            );
          })}
          {chips.length > 1 && (
            <li>
              <Button
                size="xs"
                variant="ghost"
                className="max-md:h-11"
                onClick={() =>
                  go({
                    ...query,
                    group:
                      query.group === 'session' || query.group === 'target' ? 'task' : query.group,
                    filters: {},
                  })
                }
              >
                Clear all
              </Button>
            </li>
          )}
        </ul>
      )}

      {report?.indexing && (
        <p role="status" className="text-meta">
          Indexing {report.indexing.done} of {report.indexing.total} sessions… The numbers below are
          what is indexed so far.
        </p>
      )}

      {usage.error && (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center gap-2">
            Could not load usage: {usage.error.message}
            <Button variant="outline" size="sm" onClick={() => void usage.refetch()}>
              Retry
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {usage.isPending && !usage.error && (
        <div className="flex flex-col gap-3" aria-busy="true" aria-label="Loading usage">
          <Skeleton className="h-24 rounded-xl" />
          <Skeleton className="h-56 rounded-xl" />
        </div>
      )}

      {empty && (
        <EmptyState
          illustration={<BarsIllustration />}
          title="No usage yet"
          description="Usage appears after your first chat."
        />
      )}

      {report && !empty && (
        <>
          <Headline report={report} />

          <TrendCharts days={report.trend} range={report.range} />

          <section aria-labelledby="usage-rows" className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <h2 id="usage-rows" className="text-section-title">
                By {GROUP_TITLE[report.group].toLowerCase()}
              </h2>
              <Button
                variant="ghost"
                size="sm"
                className="max-md:h-11"
                aria-pressed={allColumns}
                onClick={() => setAllColumns((v) => !v)}
              >
                {allColumns ? 'Show the list' : 'Show all columns'}
              </Button>
            </div>
            {allColumns ? (
              <RowsTable
                rows={report.rows}
                group={report.group}
                caption={`Usage by ${GROUP_TITLE[report.group].toLowerCase()}, the most expensive first`}
                onDrill={onDrill}
              />
            ) : (
              <BreakdownList
                rows={report.rows}
                group={report.group}
                caption={`Usage by ${GROUP_TITLE[report.group].toLowerCase()}, the most expensive first`}
                onDrill={onDrill}
              />
            )}
            <p className="text-meta">
              Cost is API-equivalent
              {report.pricesAsOf ? ` (prices as of ${report.pricesAsOf})` : ''}. A model with no
              price shows tokens only.
              {report.group === 'tool' || report.group === 'target'
                ? ' A tool or target row shows the share of the requests that made its calls: a request with several calls gives each an equal part. Result sizes are estimates (characters divided by 4).'
                : ''}
            </p>
          </section>
        </>
      )}
    </Page>
  );
}
