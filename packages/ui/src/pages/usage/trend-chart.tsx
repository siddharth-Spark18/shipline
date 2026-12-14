import { useMemo } from 'react';
import { fmtCost, fmtTokens, totalTokens } from '@/lib/usage';
import type { UsageTrendDay } from '@/lib/types';

const W = 640;
const H = 220;
const PAD = { top: 10, right: 8, bottom: 26, left: 48 };

/**
 * One bar per day, the API-equivalent cost of that day (hand-rolled SVG, no chart library); each bar's tooltip also has the
 * day's total tokens. When no request in the view was priced the bars are tokens instead. A visually hidden table carries the
 * same numbers for screen readers; the SVG has a text alternative. The days are the explorer's `trend`: for `all` they start
 * at the first day with usage.
 */
export function TrendChart({ days }: { days: UsageTrendDay[] }) {
  const { rows, max, byCost } = useMemo(() => {
    const byCost = days.some((d) => (d.costUsd ?? 0) > 0);
    const rows = days.map((d) => ({
      date: d.date,
      value: byCost ? (d.costUsd ?? 0) : totalTokens(d),
      cost: d.costUsd,
      tokens: totalTokens(d),
    }));
    return { rows, max: Math.max(byCost ? 0.01 : 1, ...rows.map((r) => r.value)), byCost };
  }, [days]);
  const fmt = (v: number) => (byCost ? fmtCost(v) : fmtTokens(Math.round(v)));
  const innerW = W - PAD.left - PAD.right;
  const innerH = H - PAD.top - PAD.bottom;
  const slot = innerW / Math.max(1, rows.length);
  const barW = Math.max(1, Math.min(48, slot * 0.7));
  const labelEvery = Math.ceil(rows.length / 10);
  const y = (v: number) => PAD.top + innerH - (v / max) * innerH;
  const what = byCost ? 'API-equivalent cost' : 'tokens';
  const summary = `Daily ${what}, ${rows[0]?.date ?? ''} to ${rows[rows.length - 1]?.date ?? ''}. The most in one day was ${fmt(max)}.`;

  return (
    <figure className="flex flex-col gap-2">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label={summary}>
        {[0, 0.5, 1].map((f) => (
          <g key={f}>
            <line
              x1={PAD.left}
              x2={W - PAD.right}
              y1={y(max * f)}
              y2={y(max * f)}
              stroke="var(--border)"
              strokeWidth="1"
            />
            <text
              x={PAD.left - 6}
              y={y(max * f) + 4}
              textAnchor="end"
              fontSize="11"
              fill="var(--muted-foreground)"
            >
              {fmt(max * f)}
            </text>
          </g>
        ))}
        {rows.map((r, i) => {
          const x = PAD.left + slot * i + (slot - barW) / 2;
          const top = y(r.value);
          return (
            <g key={r.date}>
              {r.value > 0 && (
                <rect
                  x={x}
                  y={top}
                  width={barW}
                  height={Math.max(1, y(0) - top)}
                  fill="var(--chart-1)"
                >
                  <title>{`${r.date}: ${fmtCost(r.cost)}, ${fmtTokens(r.tokens)} tokens`}</title>
                </rect>
              )}
              {i % labelEvery === 0 && (
                <text
                  x={x + barW / 2}
                  y={H - 8}
                  textAnchor="middle"
                  fontSize="11"
                  fill="var(--muted-foreground)"
                >
                  {r.date.slice(5)}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      <table className="sr-only">
        <caption>Daily {what}</caption>
        <thead>
          <tr>
            <th scope="col">Date</th>
            <th scope="col">API-equivalent cost</th>
            <th scope="col">Tokens</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.date}>
              <th scope="row">{r.date}</th>
              <td>{fmtCost(r.cost)}</td>
              <td>{fmtTokens(r.tokens)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}
