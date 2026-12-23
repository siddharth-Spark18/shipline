import { AlertTriangleIcon, PlusIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import {
  BUILTIN_STEPS,
  CHAT_AGENT,
  GAPS,
  agentName,
  customAfter,
  modeOf,
  pathItems,
  type Gap,
} from '@/lib/flow';
import type { StepsModel } from '@/lib/types';

/** Who does a checkpoint, in a few words ("Planner", "QA tester and Reviewer", "Custom, by Claude"). */
export function workerSummary(steps: StepsModel | null | undefined, id: string): string {
  const agent = (role: string) => {
    const v = steps?.agents?.[role];
    return v === CHAT_AGENT ? 'Claude' : agentName(v || `shipline:${ROLE_DEFAULT_OF[role]}`);
  };
  switch (id) {
    case 'understand':
    case 'pr':
    case 'followup':
      return 'Claude';
    case 'plan':
      return steps?.agents?.plan === CHAT_AGENT ? 'Claude' : agent('plan');
    case 'build':
      return agent('build');
    case 'verify':
      return `${agent('qa')} and ${agent('reviewer')}`;
    default: {
      const c = steps?.custom?.find((x) => x.id === id);
      return `Custom, by ${agentName(c?.agent)}`;
    }
  }
}

const ROLE_DEFAULT_OF: Record<string, string> = {
  plan: 'planner',
  build: 'builder',
  qa: 'qa-bug-hunter',
  reviewer: 'reviewer',
};

const FOLLOWUP_STATE = { run: 'On', ask: 'Asks first', off: 'Off' } as const;

/**
 * The path on the left: each checkpoint with its number, name and worker, and "Add checkpoint" in the four gaps. At a narrow pane
 * (a Steps pane under 44rem wide: the nearest container) only the names show; the worker is in the detail then.
 */
export function CheckpointPath({
  steps,
  selected,
  errorIds,
  onSelect,
  onAdd,
  className,
}: {
  steps: StepsModel;
  selected: string;
  /** The custom checkpoints that need a fix. */
  errorIds: Set<string>;
  onSelect: (id: string) => void;
  onAdd: (after: Gap) => void;
  className?: string;
}) {
  const items = pathItems(steps);
  const numberOf = new Map(items.map((it, i) => [it.id, i + 1]));
  return (
    <nav aria-label="Path of a task" className={cn('flex flex-col gap-2', className)}>
      <div className="flex flex-col gap-0.5 px-1">
        <h3 className="text-sm font-medium">Path of a task</h3>
        <p className="text-xs text-muted-foreground">
          Each checkpoint has someone who gets the task there.
        </p>
      </div>
      <ol className="flex flex-col">
        {BUILTIN_STEPS.map((b) => {
          const gapAfter = (GAPS as readonly string[]).includes(b.id) ? (b.id as Gap) : null;
          const entries = [
            { id: b.id as string, name: b.name as string, custom: false },
            ...(gapAfter
              ? customAfter(steps, gapAfter).map((c) => ({ id: c.id, name: c.name, custom: true }))
              : []),
          ];
          return entries.map((e, i) => {
            const first = e.id === BUILTIN_STEPS[0].id;
            const last = e.id === BUILTIN_STEPS[BUILTIN_STEPS.length - 1].id;
            const isLastOfGap = i === entries.length - 1;
            const on = e.id === selected;
            const bad = errorIds.has(e.id);
            const summary = workerSummary(steps, e.id);
            const tail = e.id === 'followup' ? FOLLOWUP_STATE[modeOf(steps.followup, 'run')] : null;
            return (
              <li key={e.id} className="relative">
                <span
                  aria-hidden
                  className={cn(
                    'absolute left-[22px] w-px bg-border',
                    first ? 'top-5' : 'top-0',
                    last ? 'h-5' : 'bottom-0',
                  )}
                />
                <button
                  type="button"
                  data-checkpoint={e.id}
                  aria-current={on ? 'step' : undefined}
                  onClick={() => onSelect(e.id)}
                  className={cn(
                    'relative flex min-h-11 w-full items-center gap-3 rounded-xl border border-transparent px-2.5 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50 md:min-h-10',
                    on ? 'border-foreground/70 bg-card shadow-xs' : 'hover:bg-background/60',
                  )}
                >
                  <span
                    aria-hidden
                    className={cn(
                      'flex size-6 shrink-0 items-center justify-center rounded-full border text-xs font-medium tabular-nums',
                      on
                        ? 'border-primary bg-primary text-primary-foreground'
                        : 'border-border bg-card text-muted-foreground',
                    )}
                  >
                    {numberOf.get(e.id)}
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="text-sm font-medium break-words">
                      <span className="sr-only">Checkpoint {numberOf.get(e.id)}: </span>
                      {e.name}
                    </span>
                    {bad ? (
                      <span className="inline-flex items-center gap-1 text-xs text-destructive">
                        <AlertTriangleIcon className="size-3" aria-hidden />
                        Needs a fix
                      </span>
                    ) : (
                      <span className="hidden text-xs break-words text-muted-foreground @[44rem]:block max-md:block">
                        {summary}
                      </span>
                    )}
                  </span>
                  {tail && (
                    <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                      {tail}
                    </span>
                  )}
                </button>
                {gapAfter && isLastOfGap && (
                  <div className="ml-8 flex">
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-8 gap-1.5 px-2 text-xs font-normal text-muted-foreground max-md:h-11"
                      aria-label={`Add checkpoint after ${entries[entries.length - 1].name}`}
                      onClick={() => onAdd(gapAfter)}
                    >
                      <PlusIcon aria-hidden />
                      Add checkpoint
                    </Button>
                  </div>
                )}
              </li>
            );
          });
        })}
      </ol>
    </nav>
  );
}
