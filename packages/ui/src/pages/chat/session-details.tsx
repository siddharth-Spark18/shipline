import { useEffect, useState } from 'react';
import { cn } from '@/lib/cn';
import { ClockIcon, CoinsIcon, UsersIcon } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useChatUsage } from '@/lib/queries';
import { usageSessionHash } from '@/lib/routes';
import type { ChatAgent, UsageTotals } from '@/lib/types';
import { cacheWrite, fmtCost, fmtTokens } from '@/lib/usage';
import { toMs, type ChatResult } from '@/pages/chat/timeline';
import { formatElapsed } from '@/pages/chat/working-indicator';

/** The tooltip line under the cost: what the number is. */
export const COST_NOTE = 'API-equivalent cost of every request in this chat, subagents included';

/** The tokens of a chat as the details and the header's cost chip say them: in (new + cache reads + cache writes) and out. */
export function tokenParts(t: UsageTotals) {
  return {
    inTokens: t.input + t.cacheRead + cacheWrite(t),
    lines: [
      `${fmtTokens(t.input)} new`,
      `${fmtTokens(t.cacheRead)} cache read`,
      `${fmtTokens(cacheWrite(t))} cache write`,
    ],
  };
}

/** "1 min 12 s", for a screen reader ("1m 12s" is read as letters). */
export function spokenDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const parts: string[] = [];
  if (h) parts.push(`${h} h`);
  if (m) parts.push(`${m} min`);
  if (s || parts.length === 0) parts.push(`${s} s`);
  return parts.join(' ');
}

/** "1h 05m" past an hour, else `formatElapsed`'s "1m 05s". */
function shortDuration(ms: number): string {
  const total = Math.floor(ms / 1000);
  if (total < 3600) return formatElapsed(total);
  return `${Math.floor(total / 3600)}h ${String(Math.floor((total % 3600) / 60)).padStart(2, '0')}m`;
}

/** The running turn's age, counted on this page's clock from `since`; moves once a second, and only while it runs. */
function useTurnMs(since: string | null, running: boolean): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [running]);
  const start = since ? toMs(since) : NaN;
  return Number.isNaN(start) ? null : Math.max(0, now - start);
}

/**
 * The session's numbers, live: the running time (the turn's own timer while Claude works, the chat's total working time
 * when idle), the chat's cost and tokens (in = new input + cache reads + cache writes, out = output; hovering "in" shows
 * the three parts), how many agents run (opens the Agents tab) and the link to the usage page. Cost and tokens are left
 * out until the usage index knows the session. In the chat header's second row (`row`) and in the phone's details sheet
 * (`list`). The timer is a `timer` (live region off, its label read on focus), so it is not announced every second.
 */
export function SessionDetails({
  chatId,
  repoId,
  busy,
  busySince,
  activeMs,
  agents,
  result,
  onOpenAgents,
  layout = 'row',
}: {
  chatId: string;
  repoId: string | null;
  busy: boolean;
  /** ISO time the running turn started. */
  busySince: string | null;
  /** The chat's total working time in ms (finished turns). */
  activeMs: number | undefined;
  agents: ChatAgent[];
  /** The last turn's result: the usage totals are read again when it changes. */
  result: ChatResult | null;
  onOpenAgents: () => void;
  layout?: 'row' | 'list';
}) {
  const usage = useChatUsage(repoId, chatId, busy);
  const { refetch } = usage;
  useEffect(() => {
    if (result) void refetch();
  }, [result, refetch]);
  const turnMs = useTurnMs(busySince, busy);

  const t = usage.data?.totals;
  const known = Boolean(t && t.requests > 0);
  const inTokens = t ? t.input + t.cacheRead + cacheWrite(t) : 0;
  const running = agents.filter((a) => a.state === 'running').length;
  const href = known && repoId ? usageSessionHash(repoId, chatId) : null;

  const timeMs = busy ? turnMs : activeMs && activeMs > 0 ? activeMs : null;
  const timeLabel = busy ? 'Running time' : 'Time worked';
  const list = layout === 'list';
  const item = cn('flex items-center gap-1.5', list && 'min-h-11 text-sm');
  const icon = 'size-3.5 shrink-0';

  const nothing = timeMs === null && !known && running === 0;
  if (nothing)
    return list ? <p className="text-sm text-muted-foreground">Nothing to show yet.</p> : null;
  return (
    <ul
      aria-label="Session details"
      className={cn(
        list
          ? 'flex flex-col text-muted-foreground'
          : 'flex flex-wrap items-center gap-x-4 gap-y-0.5 px-3 pb-1.5 text-xs text-muted-foreground',
      )}
    >
      {timeMs !== null && (
        <li className={item}>
          <ClockIcon className={icon} aria-hidden />
          <span
            role="timer"
            aria-live="off"
            tabIndex={0}
            aria-label={`${timeLabel} ${spokenDuration(timeMs)}`}
            className="rounded-sm tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {shortDuration(timeMs)}
          </span>
          {list && <span className="text-xs">{busy ? 'this turn' : 'worked in total'}</span>}
        </li>
      )}
      {known && t && (
        <>
          <li className={item}>
            <CoinsIcon className={icon} aria-hidden />
            <span title={COST_NOTE} className="tabular-nums">
              <span className="sr-only">Cost </span>
              {fmtCost(t.costUsd)}
            </span>
          </li>
          <li className={item}>
            <span className="sr-only">Tokens</span>
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-label={`${fmtTokens(inTokens)} in (input tokens): ${fmtTokens(t.input)} new, ${fmtTokens(t.cacheRead)} cache read, ${fmtTokens(cacheWrite(t))} cache write`}
                  className="rounded-sm tabular-nums underline decoration-dotted underline-offset-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {fmtTokens(inTokens)} in
                </button>
              </TooltipTrigger>
              <TooltipContent className="flex-col items-start gap-0.5">
                <span>{fmtTokens(t.input)} new</span>
                <span>{fmtTokens(t.cacheRead)} cache read</span>
                <span>{fmtTokens(cacheWrite(t))} cache write</span>
              </TooltipContent>
            </Tooltip>
            <span aria-hidden>·</span>
            <span className="tabular-nums">{fmtTokens(t.output)} out</span>
          </li>
        </>
      )}
      {running > 0 && (
        <li className={item}>
          <UsersIcon className={icon} aria-hidden />
          <button
            type="button"
            className="rounded-sm underline-offset-2 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring"
            onClick={onOpenAgents}
          >
            {running === 1 ? '1 agent running' : `${running} agents running`}
          </button>
        </li>
      )}
      {href && (
        <li className={item}>
          <a
            href={href}
            className="rounded-sm underline underline-offset-2 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
          >
            Open usage
          </a>
        </li>
      )}
    </ul>
  );
}
