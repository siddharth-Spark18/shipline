import { cn } from '@/lib/cn';
import { STATUS_LABEL } from '@/lib/stages';
import type { StepStatus, TaskStep } from '@/lib/types';

/**
 * One step state as a dot. Colour is never the only cue: done is filled, current is
 * filled with a halo, pending is a ring, skipped is a dashed ring (--stage-* tokens).
 */
export function StepDot({
  status,
  className,
  title,
  working = false,
  waiting = false,
}: {
  status: StepStatus;
  className?: string;
  title?: string;
  /** The current step while Claude is working: a primary-colour heartbeat. */
  working?: boolean;
  /** The current step while Claude waits for an answer: an amber pulse that replaces the heartbeat. */
  waiting?: boolean;
}) {
  const current = status === 'current';
  return (
    <span
      role="img"
      aria-label={STATUS_LABEL[status]}
      title={title}
      className={cn(
        // The fill and ring change over 180 ms when a step moves on (off under reduced motion, see index.css).
        'inline-block size-2.5 shrink-0 rounded-full border-2 border-transparent bg-card transition-[background-color,border-color,box-shadow] duration-[180ms] ease-out',
        status === 'done' && 'border-stage-done bg-stage-done',
        current && 'border-stage-progress bg-stage-progress ring-4 ring-stage-progress/25',
        current && waiting && 'border-enf-warn bg-enf-warn ring-enf-warn/25',
        status === 'pending' && 'border-stage-pending',
        status === 'skipped' && 'border-dashed border-stage-skipped',
        current && waiting && 'step-dot-waiting',
        current && working && !waiting && 'step-dot-working',
        className,
      )}
    />
  );
}

/** A row of small dots, one per step: the compact "where is this task" trail. */
export function StepTrail({
  steps,
  className,
}: {
  steps: Pick<TaskStep, 'id' | 'name' | 'status'>[];
  className?: string;
}) {
  return (
    <span className={cn('flex items-center gap-0.5', className)} aria-hidden>
      {steps.map((s) => (
        <span
          key={s.id}
          title={`${s.name}: ${STATUS_LABEL[s.status]}`}
          className={cn(
            'size-1.5 rounded-full',
            s.status === 'done' && 'bg-stage-done',
            s.status === 'current' && 'bg-stage-progress',
            s.status === 'pending' && 'bg-stage-pending/40',
            s.status === 'skipped' && 'bg-stage-skipped/60',
          )}
        />
      ))}
    </span>
  );
}
