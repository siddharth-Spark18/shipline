import { useId, useState } from 'react';
import {
  AlertTriangleIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  MessageSquareIcon,
} from 'lucide-react';
import { cn } from '@/lib/cn';
import { StepDot } from '@/components/stage-dots';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { STATUS_LABEL } from '@/lib/stages';
import { stopsText } from '@/lib/stops';
import type { LiveReviewData, StepStatus, UsageTaskDetail } from '@/lib/types';
import { fmtCost, fmtTokens, totalTokens } from '@/lib/usage';
import { StepTranscript } from '@/pages/usage/usage-detail-page';

type Header = LiveReviewData['header'];

/** One line of the timeline: a step the task lists, or usage recorded under a step it no longer lists (no status). */
interface Line {
  id: string;
  name: string;
  status: StepStatus | null;
  custom: boolean;
  usage: UsageTaskDetail['steps'][number] | null;
}

/** `plan` -> `Plan`, `commit-pr` -> `Commit pr`: a step id as a label. */
const labelOf = (id: string) => {
  const s = id.replace(/[-_]/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
};

/** The task's steps in order (custom ones included), then usage under steps it no longer lists, so the totals add up. */
export function timelineLines(header: Header, usage: UsageTaskDetail): Line[] {
  const byId = new Map(usage.steps.map((s) => [s.step, s]));
  const listed = (header.steps ?? []).map<Line>((s) => ({
    id: s.id,
    name: s.name || labelOf(s.id),
    status: s.status,
    custom: Boolean(s.custom),
    usage: byId.get(s.id) ?? null,
  }));
  const known = new Set(listed.map((l) => l.id));
  const extra = usage.steps
    .filter((s) => !known.has(s.step))
    .map<Line>((s) => ({
      id: s.step,
      name: s.name && s.name !== s.step ? s.name : labelOf(s.step),
      status: null,
      custom: false,
      usage: s,
    }));
  return [...listed, ...extra];
}

/** Open at first: the current step; without one, the first with errors; else none. */
function firstOpen(lines: Line[]): string | null {
  const cur = lines.find((l) => l.status === 'current');
  if (cur) return cur.id;
  return lines.find((l) => (l.usage?.errors ?? 0) > 0)?.id ?? null;
}

function StatusText({ line, running }: { line: Line; running: boolean }) {
  if (!line.status) return null;
  const label =
    line.status === 'pending'
      ? 'Not started'
      : `${STATUS_LABEL[line.status]}${line.status === 'current' && running ? ' · Running' : ''}`;
  return (
    <Badge
      variant={line.status === 'current' ? 'default' : 'outline'}
      className="h-4 px-1.5 text-[10px]"
    >
      {label}
    </Badge>
  );
}

function TimelineStep({
  line,
  open,
  onToggle,
  repoId,
  slug,
  running,
  onAsk,
}: {
  line: Line;
  open: boolean;
  onToggle: () => void;
  repoId: string;
  slug: string;
  running: boolean;
  onAsk: (question: string) => void;
}) {
  const bodyId = useId();
  const u = line.usage;
  const errors = u?.errors ?? 0;
  const question =
    errors > 0
      ? `Why did ${errors} tool calls fail in the ${line.name} step?`
      : `What happened in the ${line.name} step?`;
  return (
    <li className="flex items-start gap-2">
      <span className="flex h-11 w-5 shrink-0 items-center justify-center">
        {line.status ? (
          <StepDot status={line.status} />
        ) : (
          <span
            className="size-2 rounded-full border border-dashed border-muted-foreground"
            aria-hidden
          />
        )}
      </span>
      <div className="flex min-w-0 flex-1 flex-col rounded-lg border bg-card">
        <h4 className="text-sm">
          <button
            type="button"
            aria-expanded={open}
            aria-controls={bodyId}
            onClick={onToggle}
            className="flex min-h-11 w-full min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-lg px-3 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <b className="min-w-0 break-words font-medium">{line.name}</b>
            {line.custom && (
              <Badge variant="outline" className="h-4 px-1.5 text-[10px]">
                Custom
              </Badge>
            )}
            <StatusText line={line} running={running} />
            <span className="flex-1" />
            {errors > 0 && (
              <span className="flex items-center gap-1 text-xs text-destructive">
                <AlertTriangleIcon className="size-3" aria-hidden />
                {errors} {errors === 1 ? 'error' : 'errors'}
              </span>
            )}
            {stopsText(u?.stops) && (
              <span className="text-xs text-muted-foreground">{stopsText(u?.stops)}</span>
            )}
            {/* The cost and the chevron wrap together, at the right. */}
            <span className="ml-auto flex shrink-0 items-center gap-2 text-xs text-muted-foreground tabular-nums">
              {u ? fmtCost(u.totals.costUsd) : 'No cost yet'}
              {open ? (
                <ChevronDownIcon className="size-4 shrink-0 text-foreground" aria-hidden />
              ) : (
                <ChevronRightIcon className="size-4 shrink-0 text-foreground" aria-hidden />
              )}
            </span>
          </button>
        </h4>
        {open && (
          <div id={bodyId} className="flex flex-col gap-2 px-3 pb-3">
            {u ? (
              <>
                <p className="text-xs text-muted-foreground tabular-nums">
                  {fmtTokens(totalTokens(u.totals))} tokens · {u.entryCount} requests and tool calls
                </p>
                <StepTranscript repoId={repoId} slug={slug} step={line.id} live={running} />
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="w-fit max-md:h-11"
                  aria-label={`Ask about this: the ${line.name} step`}
                  onClick={() => onAsk(question)}
                >
                  <MessageSquareIcon /> Ask about this
                </Button>
              </>
            ) : (
              <p className="text-sm text-muted-foreground">Nothing recorded for this step yet.</p>
            )}
          </div>
        )}
      </div>
    </li>
  );
}

/**
 * The right side's timeline: the task's steps in order, each a row that opens to its details. An open step loads its
 * transcript with the usage request `StepSection` makes; closed steps load nothing. The first open one is the current step.
 */
export function ReviewTimeline({
  repoId,
  slug,
  header,
  usage,
  onAsk,
}: {
  repoId: string;
  slug: string;
  header: Header;
  usage: UsageTaskDetail;
  onAsk: (question: string) => void;
}) {
  const lines = timelineLines(header, usage);
  const [openIds, setOpenIds] = useState<Set<string>>(() => {
    const first = firstOpen(lines);
    return new Set(first ? [first] : []);
  });
  const toggle = (id: string) =>
    setOpenIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  return (
    <section aria-label="Steps" className="flex flex-col gap-2">
      <h3 className="text-xs font-semibold text-muted-foreground">Steps</h3>
      <ol className={cn('flex flex-col gap-2')}>
        {lines.map((l) => (
          <TimelineStep
            key={l.id}
            line={l}
            open={openIds.has(l.id)}
            onToggle={() => toggle(l.id)}
            repoId={repoId}
            slug={slug}
            running={header.running}
            onAsk={onAsk}
          />
        ))}
      </ol>
    </section>
  );
}
