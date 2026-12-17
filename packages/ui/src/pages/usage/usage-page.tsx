import { useMemo } from 'react';
import { DownloadIcon, XIcon } from 'lucide-react';
import { cn } from 'cn';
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
import { api, usageQueryString, type UsageQuery } from '@/lib/api';
import { pageDetail } from '@/lib/layout';
import { useProjects, useUsage } from '@/lib/queries';
import { usageViewHash } from '@/lib/routes';
import {
  FILTER_KEYS,
  GROUP_TITLE,
  PICKABLE_GROUPS,
  RANGES,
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
import type { UsageRow, UsageTotals } from '@/lib/types';
import { RowsTable } from '@/pages/usage/breakdown-table';
import { TrendChart } from '@/pages/usage/trend-chart';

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

/**
 * `#/usage`: where tokens go. Token use and API-equivalent cost across every registered project, sliced by project, task,
 * step, agent, tool and target. The view (range, grouping, chips) is the address's query, so it can be shared and Back steps
 * through the drill-downs.
 */
export function UsagePage({ search }: { search: string }) {
  const query = useMemo(() => parseUsageSearch(search), [search]);
  const usage = useUsage(query);
  const projects = useProjects();
  const report = usage.data;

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

  return (
    <div className={cn('mx-auto flex flex-col gap-4 p-4', pageDetail)}>
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="text-base font-semibold">Usage</h1>
        <div role="group" aria-label="Range" className="ml-auto flex flex-wrap gap-1">
          {RANGES.map((r) => (
            <Button
              key={r.value}
              size="sm"
              variant={query.range === r.value ? 'default' : 'outline'}
              className="max-md:h-11"
              aria-pressed={query.range === r.value}
              onClick={() => go({ ...query, range: r.value })}
            >
              {r.label}
            </Button>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex items-center gap-2">
          <span className="text-sm text-muted-foreground">Project</span>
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
        </div>
        <div role="group" aria-label="Group by" className="flex flex-wrap items-center gap-1">
          <span className="mr-1 text-sm text-muted-foreground" aria-hidden>
            Group by
          </span>
          {PICKABLE_GROUPS.map((g) => (
            <Button
              key={g}
              size="sm"
              variant={query.group === g ? 'default' : 'outline'}
              className="max-md:h-11"
              aria-pressed={query.group === g}
              onClick={() => go({ ...query, group: g })}
            >
              {GROUP_TITLE[g]}
            </Button>
          ))}
        </div>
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
        <p role="status" className="text-sm text-muted-foreground">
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
        <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
          No Claude usage in this range.
        </p>
      )}

      {report && !empty && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild size="sm" variant="outline" className="max-md:h-11">
              <a href={api.usageCsvUrl(query)} download>
                <DownloadIcon /> Export CSV
              </a>
            </Button>
          </div>

          <Totals t={report.totals} asOf={report.pricesAsOf} />

          <section aria-labelledby="usage-trend" className="flex flex-col gap-2">
            <h2 id="usage-trend" className="text-sm font-semibold">
              Daily trend
            </h2>
            <div className="rounded-xl border bg-card p-3">
              <TrendChart days={report.trend} />
            </div>
          </section>

          <section aria-labelledby="usage-rows" className="flex flex-col gap-2">
            <h2 id="usage-rows" className="text-sm font-semibold">
              By {GROUP_TITLE[report.group].toLowerCase()}
            </h2>
            <RowsTable
              rows={report.rows}
              group={report.group}
              caption={`Usage by ${GROUP_TITLE[report.group].toLowerCase()}, the most expensive first`}
              onDrill={onDrill}
            />
            <p className="text-xs text-muted-foreground">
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
    </div>
  );
}
