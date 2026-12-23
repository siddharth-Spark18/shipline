import { useId } from 'react';
import { BellIcon } from 'lucide-react';
import { cn } from '@/lib/cn';
import { WAITING_LABEL } from '@/components/chat-row';
import { Badge } from '@/components/ui/badge';
import { BUILTIN_STEPS } from '@/lib/flow';
import type { Overview } from '@/lib/types';

type Task = Overview['tasks'][number];
type Waiting = Overview['needsYou'][number];

const BUILTIN_IDS: readonly string[] = BUILTIN_STEPS.map((s) => s.id);

/**
 * The checkpoint column a task sits in, and the custom step it is at when that is not a built-in one. A task sits in the
 * column of its current step (else its first pending one, else its last); a custom step sits in the column of the built-in
 * step before it. A task without steps (from Shipline 2.x) sits in Understand.
 */
export function columnOf(task: Task): { column: string; custom: string | null; after: string } {
  const steps = task.steps ?? [];
  const at = steps.findIndex((s) => s.status === 'current');
  const index =
    at >= 0
      ? at
      : steps.findIndex((s) => s.status === 'pending') >= 0
        ? steps.findIndex((s) => s.status === 'pending')
        : steps.length - 1;
  const step = steps[index];
  if (!step) return { column: 'understand', custom: null, after: 'Understand' };
  if (!step.custom && BUILTIN_IDS.includes(step.id)) {
    return { column: step.id, custom: null, after: step.name };
  }
  for (let i = index - 1; i >= 0; i--) {
    const s = steps[i];
    if (!s.custom && BUILTIN_IDS.includes(s.id))
      return { column: s.id, custom: step.name, after: s.name };
  }
  return { column: 'understand', custom: step.name, after: 'Understand' };
}

/** The waiting chats of one task, from the Needs you list. */
export function waitingOf(task: Task, needsYou: Waiting[]): Waiting[] {
  return needsYou.filter(
    (n) => n.task && n.task.repoId === task.repoId && n.task.slug === task.slug,
  );
}

function TaskCard({
  task,
  waiting,
  custom,
  after,
  onOpen,
}: {
  task: Task;
  waiting: Waiting[];
  custom: string | null;
  after: string;
  onOpen: () => void;
}) {
  const metaId = useId();
  // The card shows the most recent waiting chat: the task's latest chat when it waits, else the first one found.
  const shown = waiting.find((w) => w.chatId === task.chatId) ?? waiting[0];
  const title = task.title || task.slug;
  return (
    // The button holds the title only (its name) and its ::after covers the card, so the whole card is one click target.
    <div
      className={cn(
        'relative flex min-h-11 w-full min-w-0 flex-col gap-1 rounded-lg border bg-card p-3 text-left text-sm hover:bg-muted active:bg-muted has-[button:focus-visible]:ring-2 has-[button:focus-visible]:ring-ring',
        shown && 'border-2 border-primary',
      )}
    >
      <button
        type="button"
        aria-describedby={metaId}
        onClick={onOpen}
        className="text-left outline-none after:absolute after:inset-0 after:rounded-lg"
      >
        <span className="line-clamp-2 font-medium break-words">{title}</span>
      </button>
      <span id={metaId} className="flex min-w-0 flex-col gap-1">
        <span className="text-meta flex min-w-0 flex-wrap gap-x-1.5 text-xs">
          <span className="max-w-full truncate">{task.repoName}</span>
          {task.type && <span>· {task.type}</span>}
          {task.ticket && <span className="max-w-full truncate font-mono">{task.ticket}</span>}
        </span>
        {custom && (
          <span className="text-meta break-words text-xs">
            At {custom}, after {after}
          </span>
        )}
        {shown && (
          <span className="flex flex-wrap items-center gap-1.5">
            <Badge className="h-4 gap-1 px-1.5 text-[10px]">
              <BellIcon className="size-2.5" aria-hidden />
              Needs you
            </Badge>
            <span className="text-xs">{WAITING_LABEL[shown.reason]}</span>
            {waiting.length > 1 && (
              <span className="text-meta text-xs">{waiting.length} chats waiting</span>
            )}
          </span>
        )}
      </span>
    </div>
  );
}

/**
 * The Board tab: one column per built-in checkpoint (all six, in order), the unfinished tasks in the column of their step,
 * waiting ones first. Below the width for six columns it scrolls sideways inside itself; on a phone it is a list grouped by
 * checkpoint, empty groups left out. Clicking a card opens its waiting chat, else its latest chat, else New chat.
 */
export function TaskBoard({
  tasks,
  needsYou,
  onOpenChat,
  onNewChat,
}: {
  tasks: Task[];
  needsYou: Waiting[];
  onOpenChat: (chatId: string) => void;
  onNewChat: (repoId: string) => void;
}) {
  const placed = tasks.map((task) => {
    const waiting = waitingOf(task, needsYou);
    return { task, waiting, ...columnOf(task) };
  });
  return (
    <div
      role="group"
      aria-label="Tasks by checkpoint"
      // Without a card there is nothing to focus inside, so the keyboard scrolls the columns from here.
      tabIndex={tasks.length === 0 ? 0 : undefined}
      className="flex flex-col gap-4 outline-none focus-visible:ring-2 focus-visible:ring-ring md:flex-row md:overflow-x-auto md:pb-2"
    >
      {BUILTIN_STEPS.map((col) => {
        // Waiting first, then the order the server gives (the sort is stable).
        const items = placed
          .filter((p) => p.column === col.id)
          .sort((a, b) => Number(b.waiting.length > 0) - Number(a.waiting.length > 0));
        const headId = `board-col-${col.id}`;
        return (
          <section
            key={col.id}
            aria-labelledby={headId}
            className={cn(
              'min-w-0 flex-col gap-2 md:w-0 md:min-w-[170px] md:flex-1',
              items.length === 0 ? 'hidden md:flex' : 'flex',
            )}
          >
            <h3 id={headId} className="text-section-title flex items-center gap-2">
              {col.name}
              {items.length > 0 && (
                <Badge variant="secondary" className="h-4 px-1.5 text-[10px]">
                  {items.length}
                </Badge>
              )}
            </h3>
            <ul className="flex flex-col gap-2">
              {items.map((p) => {
                const chatId =
                  p.waiting.length > 0
                    ? (p.waiting.find((w) => w.chatId === p.task.chatId) ?? p.waiting[0]).chatId
                    : p.task.chatId;
                return (
                  <li key={`${p.task.repoId}:${p.task.dir}`}>
                    <TaskCard
                      task={p.task}
                      waiting={p.waiting}
                      custom={p.custom}
                      after={p.after}
                      onOpen={() => (chatId ? onOpenChat(chatId) : onNewChat(p.task.repoId))}
                    />
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
