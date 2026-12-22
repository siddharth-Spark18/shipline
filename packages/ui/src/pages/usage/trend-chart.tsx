import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { cacheWrite, fmtCost, fmtTokens, totalTokens } from '@/lib/usage';
import type { UsageRange, UsageTrendDay } from '@/lib/types';

/** Height of a chart's drawing, and the room its axes take. */
const H = 170;
const PAD = { top: 8, right: 4, bottom: 22, left: 40 };
const MAX_BAR = 24;
const TICKS = 3; // 3 steps above zero: at most 4 y-axis labels
/** The four token kinds, bottom to top of a stacked bar, and the share of the accent colour each is drawn in. */
const SEGMENTS = [
  { key: 'input', label: 'Input', tint: 100 },
  { key: 'output', label: 'Output', tint: 70 },
  { key: 'cacheRead', label: 'Cache read', tint: 45 },
  { key: 'cacheWrite', label: 'Cache write', tint: 25 },
] as const;
const tintOf = (pct: number) => `color-mix(in srgb, var(--primary) ${pct}%, transparent)`;

interface DayRow {
  date: string;
  cost: number | null;
  tokens: number;
  parts: Record<(typeof SEGMENTS)[number]['key'], number>;
  has: boolean;
}

const toRow = (d: UsageTrendDay): DayRow => ({
  date: d.date,
  cost: d.costUsd,
  tokens: totalTokens(d),
  parts: { input: d.input, output: d.output, cacheRead: d.cacheRead, cacheWrite: cacheWrite(d) },
  has: d.requests > 0,
});

/** "2026-12-18" -> "Dec 18". */
export function dayLabel(date: string): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(y, (m ?? 1) - 1, d ?? 1).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
  });
}

/** A step for the y axis from the biggest value: 1, 2, 2.5, 5 or 10 times a power of ten, so `TICKS` steps cover it. */
function niceStep(max: number): number {
  const raw = Math.max(max, 1e-9) / TICKS;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const f = raw / pow;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * pow;
}

/** A bar with rounded top corners (radius `r`, never more than half its width or its height). */
function barPath(x: number, y: number, w: number, h: number, r: number): string {
  const rr = Math.max(0, Math.min(r, w / 2, h));
  return `M${x},${y + h} V${y + rr} Q${x},${y} ${x + rr},${y} H${x + w - rr} Q${x + w},${y} ${x + w},${y + rr} V${y + h} Z`;
}

/** The element's width, kept current (0 until measured). */
function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width] as const;
}

/** One card: a title, the period's total at the right, and the chart (or its totals when there are too few days). */
function Card({ title, total, children }: { title: string; total: string; children: ReactNode }) {
  return (
    <section
      aria-label={title}
      className="flex min-w-0 flex-col gap-2 rounded-xl border bg-card p-4"
    >
      <div className="flex items-baseline justify-between gap-2">
        <h3 className="text-section-title">{title}</h3>
        <span className="text-meta tabular-nums">{total}</span>
      </div>
      {children}
    </section>
  );
}

/**
 * One bar chart (hand-rolled SVG, no library), about 170px tall: bars at most 24px wide with rounded tops, small muted axis
 * labels ("Dec 18", at most 4 y labels). `stacked` draws the four token kinds as tints of the accent colour. `hover` is shared
 * with the other chart: the same day is highlighted in both, and a tooltip names its date, cost and tokens.
 */
function BarChart({
  rows,
  value,
  format,
  stacked,
  hover,
  onHover,
  label,
}: {
  rows: DayRow[];
  /** The bar's height for a day. */
  value: (r: DayRow) => number;
  format: (v: number) => string;
  stacked: boolean;
  hover: string | null;
  onHover: (date: string | null) => void;
  label: string;
}) {
  const [ref, width] = useWidth();
  const max = Math.max(0, ...rows.map(value));
  const step = niceStep(max);
  const top = step * TICKS;
  const innerW = Math.max(0, width - PAD.left - PAD.right);
  const innerH = H - PAD.top - PAD.bottom;
  const slot = innerW / Math.max(1, rows.length);
  const barW = Math.max(1, Math.min(MAX_BAR, slot * 0.7));
  const labelEvery = Math.max(1, Math.ceil(60 / Math.max(1, slot)));
  const y = (v: number) => PAD.top + innerH - (v / top) * innerH;
  const hovered = rows.findIndex((r) => r.date === hover);
  const tipRow = hovered >= 0 ? rows[hovered] : null;
  const tipLeft = tipRow
    ? Math.min(Math.max(PAD.left + slot * hovered + slot / 2, 80), Math.max(80, width - 80))
    : 0;

  return (
    <div ref={ref} className="relative" style={{ height: H }}>
      {width > 0 && (
        <svg
          width={width}
          height={H}
          role="img"
          aria-label={label}
          onMouseLeave={() => onHover(null)}
        >
          {Array.from({ length: TICKS + 1 }, (_, i) => i * step).map((v) => (
            <g key={v}>
              <line
                x1={PAD.left}
                x2={width - PAD.right}
                y1={y(v)}
                y2={y(v)}
                stroke="var(--border)"
                strokeWidth="1"
              />
              <text
                x={PAD.left - 6}
                y={y(v) + 3.5}
                textAnchor="end"
                fontSize="11"
                fill="var(--muted-foreground)"
              >
                {format(v)}
              </text>
            </g>
          ))}
          {rows.map((r, i) => {
            const x0 = PAD.left + slot * i;
            const x = x0 + (slot - barW) / 2;
            const on = r.date === hover;
            return (
              <g key={r.date}>
                {on && (
                  <rect
                    x={x0}
                    y={PAD.top}
                    width={slot}
                    height={innerH}
                    fill="var(--muted)"
                    opacity="0.6"
                    rx="4"
                  />
                )}
                {stacked ? (
                  <StackedBar r={r} x={x} w={barW} y={y} />
                ) : (
                  value(r) > 0 && (
                    <path
                      d={barPath(x, y(value(r)), barW, Math.max(1, y(0) - y(value(r))), 4)}
                      fill="var(--primary)"
                    />
                  )
                )}
                {i % labelEvery === 0 && (
                  <text
                    x={x0 + slot / 2}
                    y={H - 6}
                    textAnchor="middle"
                    fontSize="11"
                    fill="var(--muted-foreground)"
                  >
                    {dayLabel(r.date)}
                  </text>
                )}
                <rect
                  x={x0}
                  y={PAD.top}
                  width={slot}
                  height={innerH + PAD.bottom}
                  fill="transparent"
                  onMouseEnter={() => onHover(r.date)}
                />
              </g>
            );
          })}
        </svg>
      )}
      {tipRow && (
        <div
          role="presentation"
          className="pointer-events-none absolute top-0 z-10 -translate-x-1/2 rounded-md border bg-popover px-2 py-1 text-xs whitespace-nowrap text-popover-foreground shadow-md"
          style={{ left: tipLeft }}
        >
          <div className="font-medium">{dayLabel(tipRow.date)}</div>
          <div className="tabular-nums">
            {fmtCost(tipRow.cost)} · {fmtTokens(tipRow.tokens)} tokens
          </div>
        </div>
      )}
    </div>
  );
}

/** A day's token bar: input, output, cache read, cache write from the bottom up; only the top segment has rounded corners. */
function StackedBar({ r, x, w, y }: { r: DayRow; x: number; w: number; y: (v: number) => number }) {
  let acc = 0;
  const segs = SEGMENTS.map((s) => ({ s, v: r.parts[s.key] })).filter((p) => p.v > 0);
  return (
    <>
      {segs.map(({ s, v }, i) => {
        const from = acc;
        acc += v;
        const yTop = y(acc);
        const h = Math.max(1, y(from) - yTop);
        return i === segs.length - 1 ? (
          <path key={s.key} d={barPath(x, yTop, w, h, 4)} fill={tintOf(s.tint)} />
        ) : (
          <rect key={s.key} x={x} y={yTop} width={w} height={h} fill={tintOf(s.tint)} />
        );
      })}
    </>
  );
}

/** The legend of the token chart. */
function Legend() {
  return (
    <ul className="flex flex-wrap gap-x-3 gap-y-1 text-meta" aria-label="Legend">
      {SEGMENTS.map((s) => (
        <li key={s.key} className="flex items-center gap-1.5">
          <span
            aria-hidden
            className="size-2.5 rounded-sm"
            style={{ background: tintOf(s.tint) }}
          />
          {s.label}
        </li>
      ))}
    </ul>
  );
}

/**
 * The two charts in one row: cost per day (bars) and tokens per day (stacked bars with a legend). The days are the explorer's
 * `trend` (for All they start at the first day with usage). Today shows "Today so far" with the day's totals, and any other
 * range with fewer than 3 days of data shows its totals and "Not enough days for a trend yet" instead of bars. A visually
 * hidden table carries the same numbers for screen readers.
 */
export function TrendCharts({ days, range }: { days: UsageTrendDay[]; range: UsageRange }) {
  const rows = useMemo(() => days.map(toRow), [days]);
  const [hover, setHover] = useState<string | null>(null);
  const withData = rows.filter((r) => r.has).length;
  const totalCost = rows.reduce((n, r) => n + (r.cost ?? 0), 0);
  const priced = rows.some((r) => r.cost !== null);
  const totalTok = rows.reduce((n, r) => n + r.tokens, 0);
  const costTotal = priced ? fmtCost(totalCost) : '—';
  const tokTotal = `${fmtTokens(totalTok)} tokens`;
  const today = range === 'today';
  const bars = !today && withData >= 3;
  const note = today ? 'Today so far' : 'Not enough days for a trend yet';
  const summary = (what: string) =>
    `Daily ${what}, ${rows[0]?.date ?? ''} to ${rows[rows.length - 1]?.date ?? ''}.`;

  const fewDays = (big: string) => (
    <div className="flex h-[170px] flex-col items-start justify-center gap-1">
      <p className="text-[32px] leading-10 font-semibold tabular-nums">{big}</p>
      <p className="text-meta">{note}</p>
    </div>
  );

  return (
    <div className="flex flex-col gap-2">
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Card title="Cost per day" total={costTotal}>
          {bars ? (
            <BarChart
              rows={rows}
              value={(r) => r.cost ?? 0}
              format={(v) => fmtCost(v)}
              stacked={false}
              hover={hover}
              onHover={setHover}
              label={summary('API-equivalent cost')}
            />
          ) : (
            fewDays(costTotal)
          )}
        </Card>
        <Card title="Tokens per day" total={tokTotal}>
          {bars ? (
            <BarChart
              rows={rows}
              value={(r) => r.tokens}
              format={(v) => fmtTokens(Math.round(v))}
              stacked
              hover={hover}
              onHover={setHover}
              label={summary('tokens')}
            />
          ) : (
            fewDays(fmtTokens(totalTok))
          )}
          {bars && <Legend />}
        </Card>
      </div>
      <table className="sr-only">
        <caption>Daily usage</caption>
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
    </div>
  );
}
