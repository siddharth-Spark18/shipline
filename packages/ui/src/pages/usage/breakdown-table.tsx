import { useState } from 'react';
import { ChevronDownIcon, ChevronRightIcon } from 'lucide-react';
import { useIsMobile } from '@/hooks/use-mobile';
import { agentName } from '@/lib/flow';
import { usageSessionHash, usageTaskHash } from '@/lib/routes';
import { stopsText } from '@/lib/stops';
import { GROUP_TITLE, cacheWrite, fmtCost, fmtTokens, totalTokens } from '@/lib/usage';
import type { UsageGroup, UsageRow } from '@/lib/types';

const TH = 'px-2 py-1.5 text-right font-medium';
const TD = 'px-2 py-1.5 text-right tabular-nums';

/** Where a row's Open action goes: the task page or the session page. */
export const openHref = (open: NonNullable<UsageRow['open']>): string =>
  open.kind === 'task'
    ? usageTaskHash(open.repoId, open.slug)
    : usageSessionHash(open.repoId, open.sessionId);

interface TableProps {
  rows: UsageRow[];
  group: UsageGroup;
  /** The table's name for screen readers. */
  caption: string;
  /** Clicking a row regroups the explorer (a row with no `drill` has no button). */
  onDrill?: (row: UsageRow) => void;
  /** A row's name as a link instead (the task and session pages go to the explorer with a filter). */
  hrefOf?: (row: UsageRow) => string | null;
}

/** What a row is called: an agent by its friendly name (the row's key stays the raw type, for filters and links). */
const labelOf = (row: UsageRow, group: UsageGroup) =>
  group === 'agent' ? agentName(row.label) : row.label;

/** The name of a row and, under it, its context (the project, the agent's description, the tool of a target). */
function Name({
  row,
  group,
  onDrill,
  hrefOf,
}: Pick<TableProps, 'onDrill' | 'hrefOf' | 'group'> & { row: UsageRow }) {
  const href = hrefOf ? hrefOf(row) : null;
  const text = <span className="min-w-0 break-words font-medium">{labelOf(row, group)}</span>;
  return (
    <span className="flex min-w-0 flex-col items-start gap-0.5 text-left">
      {href ? (
        <a className="underline underline-offset-2 max-md:py-2" href={href}>
          {text}
        </a>
      ) : onDrill && row.drill ? (
        <button
          type="button"
          className="min-h-6 text-left underline underline-offset-2 max-md:min-h-11"
          onClick={() => onDrill(row)}
        >
          {text}
          <span className="sr-only">
            , break down by {GROUP_TITLE[row.drill.group].toLowerCase()}
          </span>
        </button>
      ) : (
        text
      )}
      {row.context && (
        <span className="min-w-0 break-words text-xs font-normal text-muted-foreground">
          {row.context}
        </span>
      )}
    </span>
  );
}

/** The Open action of a task or session row. */
function OpenLink({ row }: { row: UsageRow }) {
  if (!row.open) return null;
  return (
    <a
      className="inline-flex min-h-6 items-center text-xs underline underline-offset-2 max-md:min-h-11"
      href={openHref(row.open)}
    >
      Open<span className="sr-only"> {row.label}</span>
    </a>
  );
}

/** Output, with the thinking part under it when the files carried it. */
function OutputCell({ row }: { row: UsageRow }) {
  const t = row.totals;
  return (
    <td className={TD}>
      {fmtTokens(t.output)}
      {t.thinking !== null && (
        <span className="block text-xs font-normal text-muted-foreground">
          {fmtTokens(t.thinking)} thinking
        </span>
      )}
    </td>
  );
}

/** The stops of a row under its error count, muted: they are not errors. Nothing when there are none. */
function Stops({ stops }: { stops: UsageRow['stops'] }) {
  const text = stopsText(stops);
  return text ? (
    <span className="block text-xs font-normal text-muted-foreground">{text}</span>
  ) : null;
}

const hasTools = (group: UsageGroup) => group === 'tool' || group === 'target';

/**
 * The explorer's table: one row per group, the most expensive first (the server orders them). Columns: input, output (with
 * thinking under it), cache read, cache write, cost, tool calls, requests, and by grouping the runs of an agent or the errors
 * and estimated result tokens of a tool or target. On a phone each row is a small card (see `RowCards`).
 */
export function RowsTable(props: TableProps) {
  const mobile = useIsMobile();
  if (mobile) return <RowCards {...props} />;
  const { rows, group, caption, onDrill, hrefOf } = props;
  const anyOpen = rows.some((r) => r.open);
  return (
    <div className="overflow-x-auto rounded-lg border bg-card">
      <table className="w-full min-w-[44rem] text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead className="border-b text-xs text-muted-foreground">
          <tr>
            <th scope="col" className="px-2 py-1.5 text-left font-medium">
              {GROUP_TITLE[group]}
            </th>
            <th scope="col" className={TH}>
              Input
            </th>
            <th scope="col" className={TH}>
              Output
            </th>
            <th scope="col" className={TH}>
              Cache read
            </th>
            <th scope="col" className={TH}>
              Cache write
            </th>
            <th scope="col" className={TH}>
              API-eq. cost
            </th>
            <th scope="col" className={TH}>
              Tool calls
            </th>
            <th scope="col" className={TH}>
              Requests
            </th>
            {group === 'agent' && (
              <th scope="col" className={TH}>
                Runs
              </th>
            )}
            {hasTools(group) && (
              <>
                <th scope="col" className={TH}>
                  Errors
                </th>
                <th scope="col" className={TH}>
                  Est. result tokens
                </th>
              </>
            )}
            {anyOpen && (
              <th scope="col" className={TH}>
                <span className="sr-only">Open</span>
              </th>
            )}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className="border-b last:border-b-0">
              <th scope="row" className="px-2 py-1.5 text-left font-normal">
                <Name row={r} group={group} onDrill={onDrill} hrefOf={hrefOf} />
              </th>
              <td className={TD}>{fmtTokens(r.totals.input)}</td>
              <OutputCell row={r} />
              <td className={TD}>{fmtTokens(r.totals.cacheRead)}</td>
              <td className={TD}>{fmtTokens(cacheWrite(r.totals))}</td>
              <td className={`${TD} font-medium`}>{fmtCost(r.totals.costUsd)}</td>
              <td className={TD}>{r.toolCalls}</td>
              <td className={TD}>{r.requests}</td>
              {group === 'agent' && <td className={TD}>{r.runs ?? ''}</td>}
              {hasTools(group) && (
                <>
                  <td className={TD}>
                    {r.errors ?? 0}
                    <Stops stops={r.stops} />
                  </td>
                  <td className={TD}>~{fmtTokens(r.estResultTokens ?? 0)}</td>
                </>
              )}
              {anyOpen && (
                <td className={`${TD} whitespace-nowrap`}>
                  <OpenLink row={r} />
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** One label and value of a card's detail list. */
function Fact({ label, value }: { label: string; value: string }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right tabular-nums">{value}</dd>
    </>
  );
}

/** A phone's row: name, cost and total tokens; tapping shows the other columns and the actions. */
function RowCard({
  row,
  group,
  onDrill,
  hrefOf,
}: Pick<TableProps, 'onDrill' | 'hrefOf' | 'group'> & { row: UsageRow }) {
  const [open, setOpen] = useState(false);
  const t = row.totals;
  const href = hrefOf ? hrefOf(row) : null;
  return (
    <li className="flex flex-col rounded-lg border bg-card">
      <button
        type="button"
        aria-expanded={open}
        className="flex min-h-11 items-center gap-2 px-3 py-2 text-left"
        onClick={() => setOpen((o) => !o)}
      >
        {open ? (
          <ChevronDownIcon className="size-4 shrink-0" aria-hidden />
        ) : (
          <ChevronRightIcon className="size-4 shrink-0" aria-hidden />
        )}
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="break-words text-sm font-medium">{labelOf(row, group)}</span>
          {row.context && (
            <span className="break-words text-xs text-muted-foreground">{row.context}</span>
          )}
        </span>
        <span className="flex shrink-0 flex-col items-end text-xs tabular-nums">
          <span className="font-medium">{fmtCost(t.costUsd)}</span>
          <span className="text-muted-foreground">{fmtTokens(totalTokens(t))} tokens</span>
        </span>
      </button>
      {open && (
        <div className="flex flex-col gap-2 border-t px-3 py-2 text-xs">
          <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1">
            <Fact label="Input" value={fmtTokens(t.input)} />
            <Fact
              label="Output"
              value={`${fmtTokens(t.output)}${t.thinking !== null ? ` (${fmtTokens(t.thinking)} thinking)` : ''}`}
            />
            <Fact label="Cache read" value={fmtTokens(t.cacheRead)} />
            <Fact label="Cache write" value={fmtTokens(cacheWrite(t))} />
            <Fact label="Tool calls" value={String(row.toolCalls)} />
            <Fact label="Requests" value={String(row.requests)} />
            {group === 'agent' && <Fact label="Runs" value={String(row.runs ?? 0)} />}
            {hasTools(group) && (
              <>
                <Fact label="Errors" value={String(row.errors ?? 0)} />
                {stopsText(row.stops) && <Fact label="Stopped" value={stopsText(row.stops)} />}
                <Fact
                  label="Est. result tokens"
                  value={`~${fmtTokens(row.estResultTokens ?? 0)}`}
                />
              </>
            )}
          </dl>
          <div className="flex flex-wrap gap-x-4">
            {href && (
              <a
                className="inline-flex min-h-11 items-center underline underline-offset-2"
                href={href}
              >
                Show in the explorer
              </a>
            )}
            {!href && onDrill && row.drill && (
              <button
                type="button"
                className="min-h-11 underline underline-offset-2"
                onClick={() => onDrill(row)}
              >
                Break down by {GROUP_TITLE[row.drill.group].toLowerCase()}
              </button>
            )}
            <OpenLink row={row} />
          </div>
        </div>
      )}
    </li>
  );
}

/** The phone's version of the table: a list of small cards. */
function RowCards({ rows, group, caption, onDrill, hrefOf }: TableProps) {
  return (
    <ul aria-label={caption} className="flex flex-col gap-2">
      {rows.map((r) => (
        <RowCard key={r.key} row={r} group={group} onDrill={onDrill} hrefOf={hrefOf} />
      ))}
    </ul>
  );
}
