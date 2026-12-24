import { ExternalLinkIcon } from 'lucide-react';
import { cn } from '@/lib/cn';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { agentName } from '@/lib/flow';
import { GROUP_TITLE, fmtCost, fmtTokens, totalTokens } from '@/lib/usage';
import type { UsageGroup, UsageRow } from '@/lib/types';
import { openHref } from '@/pages/usage/breakdown-table';

/**
 * The breakdown as a list, most expensive first: one row per item with its name (the project or context in secondary text), a
 * thin bar for its share of the total cost (of the tokens when nothing is priced), the cost and the tokens. Clicking a row
 * drills down (regroups with a filter added, as the table does); a small Open icon on a task or session row opens its page.
 * "Show all columns" on the page switches to the full table (`RowsTable`).
 */
export function BreakdownList({
  rows,
  group,
  caption,
  onDrill,
}: {
  rows: UsageRow[];
  group: UsageGroup;
  caption: string;
  onDrill: (row: UsageRow) => void;
}) {
  const costTotal = rows.reduce((n, r) => n + (r.totals.costUsd ?? 0), 0);
  const byCost = costTotal > 0;
  const tokenTotal = rows.reduce((n, r) => n + totalTokens(r.totals), 0);
  const share = (r: UsageRow) => {
    const v = byCost
      ? (r.totals.costUsd ?? 0) / costTotal
      : totalTokens(r.totals) / (tokenTotal || 1);
    return Math.max(0, Math.min(1, v));
  };
  return (
    <ul aria-label={caption} className="flex flex-col rounded-xl border bg-card">
      {rows.map((r) => {
        const pct = share(r);
        const body = (
          <>
            <span className="flex min-w-0 flex-1 flex-col text-left">
              <span className="text-body truncate font-medium">
                {group === 'agent' ? agentName(r.label) : r.label}
              </span>
              {r.context && <span className="text-meta truncate">{r.context}</span>}
            </span>
            <span className="text-body w-16 shrink-0 text-right font-medium tabular-nums">
              {fmtCost(r.totals.costUsd)}
            </span>
            <span className="text-meta w-20 shrink-0 text-right tabular-nums">
              {fmtTokens(totalTokens(r.totals))} tokens
            </span>
          </>
        );
        return (
          <li
            key={r.key}
            className="relative flex items-center gap-1 overflow-hidden border-b last:border-b-0"
          >
            {/* The row's share of the cost (of the tokens when nothing is priced) as a tint behind it; the numbers stay written out. */}
            <span
              role="img"
              aria-label={`${Math.round(pct * 100)}% of the ${byCost ? 'cost' : 'tokens'}`}
              className="pointer-events-none absolute inset-y-0 left-0 bg-primary/10"
              style={{ width: `${Math.max(pct * 100, pct > 0 ? 2 : 0)}%` }}
            />
            {r.drill ? (
              <button
                type="button"
                className="relative flex min-h-12 min-w-0 flex-1 items-center gap-4 rounded-lg px-3 py-2 text-left outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-14"
                onClick={() => onDrill(r)}
              >
                {body}
                <span className="sr-only">
                  , break down by {GROUP_TITLE[r.drill.group].toLowerCase()}
                </span>
              </button>
            ) : (
              <div className="relative flex min-h-12 min-w-0 flex-1 items-center gap-4 px-3 py-2">
                {body}
              </div>
            )}
            {r.open ? (
              <Tooltip>
                <TooltipTrigger asChild>
                  <a
                    href={openHref(r.open)}
                    aria-label={`Open ${r.label}`}
                    className={cn(
                      'mr-2 inline-flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring max-md:size-11',
                    )}
                  >
                    <ExternalLinkIcon className="size-4" aria-hidden />
                  </a>
                </TooltipTrigger>
                <TooltipContent>
                  Open the {r.open.kind === 'task' ? 'task' : 'session'} page
                </TooltipContent>
              </Tooltip>
            ) : (
              <span className="mr-2 size-8 shrink-0 max-md:hidden" aria-hidden />
            )}
          </li>
        );
      })}
    </ul>
  );
}
