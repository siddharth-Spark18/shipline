import { cn } from 'cn';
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
}: {
  status: StepStatus;
  className?: string;
  title?: string;
}) {
  return (
    <span
      role="img"
      aria-label={STATUS_LABEL[status]}
      title={title}
      className={cn(
        'inline-block size-2.5 shrink-0 rounded-full',
        status === 'done' && 'bg-stage-done',
        status === 'current' && 'bg-stage-progress ring-4 ring-stage-progress/25',
        status === 'pending' && 'border-2 border-stage-pending',
        status === 'skipped' && 'border-2 border-dashed border-stage-skipped',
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
