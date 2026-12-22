import { useMemo, useState } from 'react';
import { cn } from '@/lib/cn';
import { Button } from '@/components/ui/button';
import { useIsMobile } from '@/hooks/use-mobile';
import type { DiffHunk, DiffLine } from '@/lib/types';

/** The rows drawn at first; a large diff shows the rest on request, so the panel stays quick. */
const FIRST_LINES = 800;

export type DiffMode = 'unified' | 'split';

/** One row of the split view: the removed line beside the added one (either side can be empty). */
interface SplitRow {
  left: DiffLine | null;
  right: DiffLine | null;
}

/** Pairs each run of removed lines with the run of added lines that follows it; context lines go on both sides. */
export function splitRows(lines: DiffLine[]): SplitRow[] {
  const rows: SplitRow[] = [];
  let i = 0;
  while (i < lines.length) {
    const l = lines[i];
    if (l.type === 'ctx') {
      rows.push({ left: l, right: l });
      i++;
      continue;
    }
    const dels: DiffLine[] = [];
    const adds: DiffLine[] = [];
    while (i < lines.length && lines[i].type === 'del') dels.push(lines[i++]);
    while (i < lines.length && lines[i].type === 'add') adds.push(lines[i++]);
    const n = Math.max(dels.length, adds.length);
    for (let k = 0; k < n; k++) rows.push({ left: dels[k] ?? null, right: adds[k] ?? null });
  }
  return rows;
}

/**
 * Renders parsed unified-diff hunks. Removed comment lines get a stronger highlight. Long lines
 * scroll sideways inside the box (the rows are as wide as their longest line, so the tint
 * covers the whole row), and the line-number gutter stays on the left while scrolling.
 * On a phone a small Wrap toggle wraps the long lines instead.
 */
export function DiffView({
  hunks,
  className,
  mode = 'unified',
}: {
  hunks: DiffHunk[];
  className?: string;
  /** Split puts the old and the new side by side (the review panel's toggle). */
  mode?: DiffMode;
}) {
  const mobile = useIsMobile();
  const [wrapped, setWrapped] = useState(false);
  const [all, setAll] = useState(false);
  const wrap = mobile && wrapped;
  const total = useMemo(() => hunks.reduce((n, h) => n + h.lines.length, 0), [hunks]);
  // Hunks are cut to FIRST_LINES rows in all; the rest is one click away.
  const shown = useMemo(() => {
    if (all || total <= FIRST_LINES) return hunks;
    const out: DiffHunk[] = [];
    let left = FIRST_LINES;
    for (const h of hunks) {
      if (left <= 0) break;
      out.push({ ...h, lines: h.lines.slice(0, left) });
      left -= h.lines.length;
    }
    return out;
  }, [hunks, all, total]);
  if (hunks.length === 0) {
    return <p className="text-sm text-muted-foreground">No changes.</p>;
  }
  if (mode === 'split' && !mobile) {
    return (
      <div
        data-wide
        className={cn('min-w-0 max-w-full rounded-md border bg-card font-mono text-xs', className)}
      >
        {shown.map((hunk, i) => (
          <div key={i}>
            <div className="bg-muted px-3 py-1 text-muted-foreground">{hunk.header}</div>
            {splitRows(hunk.lines).map((row, j) => (
              <div
                key={j}
                className="grid grid-cols-2 divide-x"
                data-line={(row.right ?? row.left)?.newNo ?? row.left?.oldNo ?? ''}
              >
                {[row.left, row.right].map((line, side) => (
                  <div
                    key={side}
                    className={cn(
                      'flex min-w-0',
                      line?.type === 'add' && 'bg-diff-add-bg text-diff-add-fg',
                      line?.type === 'del' && 'bg-diff-del-bg text-diff-del-fg',
                    )}
                  >
                    <span
                      className={cn(
                        'w-10 shrink-0 select-none px-1 text-right tabular-nums',
                        (!line || line.type === 'ctx') && 'text-muted-foreground',
                      )}
                    >
                      {side === 0 ? (line?.oldNo ?? '') : (line?.newNo ?? '')}
                    </span>
                    <span className="min-w-0 flex-1 pr-2 pl-1 break-words whitespace-pre-wrap">
                      {line?.text ?? ''}
                    </span>
                  </div>
                ))}
              </div>
            ))}
          </div>
        ))}
        {!all && total > FIRST_LINES && <ShowAll total={total} onClick={() => setAll(true)} />}
      </div>
    );
  }
  return (
    <div
      // Long lines scroll sideways: the box can be focused to scroll it with the arrow keys.
      tabIndex={0}
      role="region"
      aria-label="Diff"
      data-wide
      className={cn(
        'min-w-0 max-w-full overflow-x-auto rounded-md border bg-card font-mono text-xs',
        className,
      )}
    >
      {mobile && (
        <div className="sticky left-0 flex w-full justify-end border-b bg-card px-2 py-1">
          <button
            type="button"
            aria-pressed={wrapped}
            onClick={() => setWrapped((w) => !w)}
            className={cn(
              'flex h-7 items-center rounded-md border px-2 font-sans text-[11px] font-medium',
              wrapped
                ? 'border-primary/40 bg-accent text-accent-foreground'
                : 'text-muted-foreground',
            )}
          >
            Wrap
          </button>
        </div>
      )}
      <div className={wrap ? 'w-full' : 'w-max min-w-full'}>
        {shown.map((hunk, i) => (
          <div key={i}>
            <div className="sticky left-0 w-full bg-muted px-3 py-1 text-muted-foreground">
              {hunk.header}
            </div>
            {hunk.lines.map((line, j) => {
              const tint = cn(
                line.type === 'add' && 'bg-diff-add-bg text-diff-add-fg',
                line.type === 'del' && !line.comment && 'bg-diff-del-bg text-diff-del-fg',
                line.type === 'del' && line.comment && 'bg-warning-bg text-warning',
              );
              const num = cn(
                'w-10 shrink-0 select-none px-1 text-right tabular-nums',
                line.type === 'ctx' && 'text-muted-foreground',
              );
              return (
                <div
                  key={j}
                  className={cn('flex', tint)}
                  data-line={line.newNo ?? line.oldNo ?? ''}
                >
                  <span className={cn('sticky left-0 z-[1] flex shrink-0 bg-card')}>
                    <span className={cn('flex', tint)}>
                      <span className={num}>{line.oldNo ?? ''}</span>
                      <span className={num}>{line.newNo ?? ''}</span>
                      <span className="w-4 shrink-0 select-none text-center">
                        {line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' '}
                      </span>
                    </span>
                  </span>
                  <span
                    className={cn(
                      'pr-3',
                      wrap ? 'min-w-0 break-words whitespace-pre-wrap' : 'whitespace-pre',
                    )}
                  >
                    {line.text}
                  </span>
                  {line.type === 'del' && line.comment && (
                    <span className="ml-auto shrink-0 pl-3 pr-2 font-sans whitespace-nowrap text-warning select-none">
                      comment removed
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        ))}
        {!all && total > FIRST_LINES && <ShowAll total={total} onClick={() => setAll(true)} />}
      </div>
    </div>
  );
}

function ShowAll({ total, onClick }: { total: number; onClick: () => void }) {
  return (
    <div className="sticky left-0 flex items-center gap-2 border-t bg-card px-3 py-2 font-sans">
      <span className="text-muted-foreground">
        Showing the first {FIRST_LINES} of {total} lines.
      </span>
      <Button variant="outline" size="xs" onClick={onClick}>
        Show all
      </Button>
    </div>
  );
}
