import { useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';
import {
  ArrowLeftIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FileTextIcon,
  GitBranchIcon,
  Maximize2Icon,
  Minimize2Icon,
  XIcon,
} from 'lucide-react';
import { cn } from 'cn';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ChangesSummary, DiffCounts } from '@/components/changes-view';
import { ReviewViewer, itemTitle } from '@/components/review-panel';
import { StepDot } from '@/components/stage-dots';
import {
  MAX_WIDTH,
  MIN_WIDTH,
  reviewPanel,
  useReviewPanel,
  type PanelItem,
} from '@/lib/review-panel';
import { STATUS_LABEL, answerText } from '@/lib/stages';
import type { Change, DiffStat, Task, TaskChecks, TaskStep } from '@/lib/types';

/** The documents of the standard path (brief, plan, verification), then any other file in the task folder. Clicking one opens it in the review panel. */
export function ArtifactList({ task }: { task: Task }) {
  const dir = task.dir.replace(/\/+$/, '');
  const documents = task.steps.map((s) => s.document).filter((d): d is string => !!d);
  const written = new Set(task.files.map((f) => f.name));
  const others = task.files.filter((f) => !documents.includes(f.name));
  const open = (name: string) => (
    <Button
      variant="link"
      size="xs"
      className="h-auto px-0 font-mono"
      onClick={() => reviewPanel.open({ kind: 'doc', path: `${dir}/${name}`, name })}
    >
      <FileTextIcon />
      {name}
    </Button>
  );
  return (
    <ul className="flex flex-col gap-1">
      {documents.map((name) => (
        <li key={name} className="flex flex-wrap items-center gap-2">
          {written.has(name) ? (
            open(name)
          ) : (
            <span className="font-mono text-xs text-muted-foreground">{name}</span>
          )}
          {!written.has(name) && (
            <span className="text-xs text-muted-foreground">not written yet</span>
          )}
        </li>
      ))}
      {others.map((f) => (
        <li key={f.name}>{open(f.name)}</li>
      ))}
    </ul>
  );
}

/** The latest check run (`stage.mjs check`): one row per command, its output tail on click, and the scope of the change. */
function ChecksRows({ checks }: { checks: TaskChecks | null }) {
  const [open, setOpen] = useState<string | null>(null);
  if (!checks) return <p className="mt-2 text-xs text-muted-foreground">No check run yet.</p>;
  if (checks.results.length === 0)
    return <p className="mt-2 text-xs text-muted-foreground">No commands are configured.</p>;
  return (
    <div className="mt-2 flex flex-col gap-1 text-xs">
      {checks.stale && (
        <div>
          <Badge variant="outline" className="text-enf-warn">
            Out of date
          </Badge>
          <span className="ml-2 text-muted-foreground">The code changed since this run.</span>
        </div>
      )}
      <ul className="flex flex-col gap-1">
        {checks.results.map((r) => {
          const ok = r.exit === 0;
          const expanded = open === r.name;
          const Chevron = expanded ? ChevronDownIcon : ChevronRightIcon;
          return (
            <li key={r.name}>
              <button
                type="button"
                className="flex w-full items-center gap-2 text-left"
                aria-expanded={expanded}
                onClick={() => setOpen(expanded ? null : r.name)}
              >
                <Chevron className="size-3 shrink-0 text-muted-foreground" />
                <span className="font-mono">{r.name}</span>
                <span
                  className={ok ? 'text-stage-done' : 'text-destructive'}
                  role="img"
                  aria-label={ok ? 'Passed' : 'Failed'}
                >
                  {ok ? '✓' : '✗'}
                </span>
                <span className="text-muted-foreground">
                  {r.exit === null
                    ? 'did not run'
                    : ok
                      ? `${(r.duration_ms / 1000).toFixed(1)}s`
                      : `exit ${r.exit}`}
                </span>
              </button>
              {expanded && (
                <pre className="mt-1 max-h-60 overflow-auto rounded-md border bg-muted p-2 font-mono text-xs whitespace-pre-wrap">
                  {r.command ? `$ ${r.command}\n` : ''}
                  {r.tail || '(no output)'}
                </pre>
              )}
            </li>
          );
        })}
      </ul>
      {checks.scope &&
        (checks.scope.sensitive.length > 0 || (checks.scope.outside_plan?.length ?? 0) > 0) && (
          <p className="text-muted-foreground">
            Scope:{' '}
            {[
              checks.scope.sensitive.length > 0
                ? `${checks.scope.sensitive.length} test, lint or CI ${checks.scope.sensitive.length === 1 ? 'file' : 'files'} edited`
                : null,
              (checks.scope.outside_plan?.length ?? 0) > 0
                ? `${checks.scope.outside_plan!.length} ${checks.scope.outside_plan!.length === 1 ? 'file' : 'files'} outside the plan`
                : null,
            ]
              .filter(Boolean)
              .join(', ')}
            .
          </p>
        )}
    </div>
  );
}

/** What a step leaves behind, as one line: its document and whether it is written yet. */
function StepFacts({ task, step }: { task: Task; step: TaskStep }) {
  const written = step.document ? task.files.some((f) => f.name === step.document) : false;
  return (
    <p className="mt-2 text-xs text-muted-foreground">
      {step.document ? (
        <>
          Document: <span className="font-mono text-foreground">{step.document}</span>
          {written ? ' (written)' : ' (not written yet)'}
        </>
      ) : (
        'No document for this step.'
      )}
    </p>
  );
}

/** The two answers the developer gave to the fixed questions, or that they were not asked yet. */
function Answers({ task }: { task: Task }) {
  const rows = [answerText('plan', task.answers.plan), answerText('commit', task.answers.commit)];
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
      {rows.map((r) => (
        <div key={r.label} className="contents">
          <dt className="text-muted-foreground">{r.label}</dt>
          <dd className={cn(r.value === 'Yes' && 'font-medium text-stage-done')}>{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * Vertical timeline of the nine steps, read-only. The current step is expanded with its document;
 * every other step is one line (a skipped one with its reason).
 */
export function StepTimeline({ task, waiting = false }: { task: Task; waiting?: boolean }) {
  const curIdx = task.steps.findIndex((s) => s.status === 'current');
  return (
    <div className="flex flex-col gap-3">
      {curIdx < 0 && <p className="rounded-md bg-muted px-3 py-2 text-sm">All steps are done.</p>}
      <ol className="flex flex-col">
        {task.steps.map((s, i) => {
          const current = i === curIdx;
          const last = i === task.steps.length - 1;
          return (
            <li
              key={s.id}
              className={cn(
                'relative flex gap-3 py-2 pl-0 text-sm',
                !last &&
                  !current &&
                  'before:absolute before:top-6 before:bottom-[-0.5rem] before:left-[4.5px] before:w-px before:bg-border',
                current && '-mx-1 rounded-lg border bg-card p-3 shadow-xs',
              )}
              aria-current={current ? 'step' : undefined}
            >
              <StepDot status={s.status} className="mt-1.5" />
              <div className="min-w-0 flex-1">
                {current ? (
                  <>
                    <span className="font-semibold">{s.name}</span>
                    {waiting && (
                      <span className="ml-2 text-xs font-semibold text-enf-warn">Needs you</span>
                    )}
                    <StepFacts task={task} step={s} />
                  </>
                ) : (
                  <span
                    className={cn(
                      s.status === 'skipped' && 'text-stage-skipped line-through',
                      s.status === 'pending' && 'text-muted-foreground',
                    )}
                  >
                    {s.name}
                  </span>
                )}
                {!current && (
                  <span className="ml-2 text-xs text-muted-foreground">
                    {s.status === 'skipped' && s.reason
                      ? `Skipped: ${s.reason}`
                      : STATUS_LABEL[s.status]}
                  </span>
                )}
                {s.id === 'test' && s.status !== 'pending' && <ChecksRows checks={task.checks} />}
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/** A task from Shipline 2.x: closed by the 3.0 upgrade, its old stage list shown as plain text. */
function LegacyStages({ task }: { task: Task }) {
  if (!task.legacy) return null;
  return (
    <div className="flex flex-col gap-1 text-xs text-muted-foreground">
      <p>
        Started on the {task.legacy.workflow ?? 'workflow'} workflow from Shipline 2.x; start a new
        task to use the standard path. Its old stages:
      </p>
      <ul className="font-mono">
        {task.legacy.stages.map((s) => (
          <li key={s.id}>
            {s.id}: {s.status}
            {s.reason ? ` (${s.reason})` : ''}
          </li>
        ))}
      </ul>
    </div>
  );
}

const normDir = (p: string) => p.replace(/\/+$/, '');

const finished = (t: Task) => t.steps.filter((s) => s.status === 'done' || s.status === 'skipped');

function TaskHeading({ task }: { task: Task }) {
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold">{task.title || task.slug}</h3>
        {task.type && <Badge variant="secondary">{task.type}</Badge>}
      </div>
      <p className="font-mono text-xs text-muted-foreground">{task.branch}</p>
    </div>
  );
}

function formatDate(iso: string | null | undefined): string {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? new Date(t).toLocaleDateString() : '';
}

/** The abandoned banner, and the owner line when another session is working on the task. */
function TaskNotes({ task, chatId }: { task: Task; chatId?: string | null }) {
  const owner = task.owner;
  const other =
    owner && owner.active && owner.session !== (chatId ?? '').replace(/[^A-Za-z0-9_-]/g, '_');
  const minutes = owner
    ? Math.max(0, Math.round((Date.now() - Date.parse(owner.last_seen)) / 60000))
    : 0;
  if (!task.abandoned && !other) return null;
  return (
    <div className="flex flex-col gap-1 text-xs">
      {task.abandoned && (
        <p className="rounded-md border border-dashed px-2 py-1 text-muted-foreground">
          Abandoned {formatDate(task.abandoned.at)}
          {task.abandoned.reason ? `: ${task.abandoned.reason}` : ''}
        </p>
      )}
      {other && (
        <p className="text-muted-foreground">
          Another session is working on this task (active {minutes} min ago).
        </p>
      )}
    </div>
  );
}

/** One task in the chat's list: a one-line summary, and when expanded its step timeline, answers and documents. */
function ChatTaskRow({
  task,
  current,
  expanded,
  onToggle,
  chatId,
  waiting,
}: {
  task: Task;
  current: boolean;
  expanded: boolean;
  onToggle: () => void;
  chatId?: string | null;
  /** Claude is waiting on the developer (a question or a permission request). */
  waiting: boolean;
}) {
  const done = finished(task).length;
  const complete = task.steps.length > 0 && done === task.steps.length;
  const Chevron = expanded ? ChevronDownIcon : ChevronRightIcon;
  return (
    <li className="rounded-lg border bg-card">
      <button
        type="button"
        className="flex w-full min-w-0 items-center gap-2 px-3 py-2 text-left text-sm"
        aria-expanded={expanded}
        onClick={onToggle}
      >
        <Chevron className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate">
          <span className={cn(expanded && 'font-semibold')}>{task.title || task.slug}</span>
          <span className="text-muted-foreground">
            {task.type ? ` · ${task.type}` : ''}
            {task.steps.length > 0 ? ` · ${done}/${task.steps.length} steps` : ''}
          </span>
        </span>
        {task.abandoned && (
          <Badge variant="outline" className="shrink-0">
            Abandoned
          </Badge>
        )}
        {complete && (
          <span className="shrink-0 text-stage-done" role="img" aria-label="Complete">
            ✓
          </span>
        )}
        {current && !expanded && (
          <Badge variant="secondary" className="shrink-0">
            Current
          </Badge>
        )}
      </button>
      {expanded && (
        <div className="flex flex-col gap-4 border-t p-3">
          <TaskHeading task={task} />
          <TaskNotes task={task} chatId={chatId} />
          {task.legacy ? (
            <LegacyStages task={task} />
          ) : (
            <>
              <Answers task={task} />
              <StepTimeline task={task} waiting={current && waiting} />
            </>
          )}
        </div>
      )}
    </li>
  );
}

export type CardTab = 'task' | 'changes' | 'documents';

/** The documents of every task the chat has worked on: the current task's first, each under its title when there are several. */
function DocumentsPane({ tasks, currentDir }: { tasks: Task[]; currentDir: string | null }) {
  const live = tasks.filter((t) => !t.legacy);
  if (live.length === 0) return <p className="text-sm text-muted-foreground">No documents yet.</p>;
  const ordered = [...live].sort(
    (a, b) => Number(normDir(b.dir) === currentDir) - Number(normDir(a.dir) === currentDir),
  );
  return (
    <div className="flex flex-col gap-4">
      {ordered.map((t) => (
        <section key={t.dir} className="flex flex-col gap-1.5">
          {ordered.length > 1 && (
            <h3 className="truncate text-xs font-medium text-muted-foreground">
              {t.title || t.slug}
            </h3>
          )}
          <ArtifactList task={t} />
        </section>
      ))}
    </div>
  );
}

/**
 * The drag handle between the chat and the expanded panel. A window splitter: drag it, or use the left and right arrow
 * keys (Home and End jump to the limits). The width is a percentage of the area the chat and panel share, kept between
 * 35% and 75% and remembered per browser.
 */
export function PanelResizeHandle({
  container,
}: {
  container: React.RefObject<HTMLElement | null>;
}) {
  const { width } = useReviewPanel();
  const dragging = useRef(false);
  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    dragging.current = true;
    e.currentTarget.setPointerCapture(e.pointerId);
    reviewPanel.touch();
  };
  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const box = container.current?.getBoundingClientRect();
    if (!dragging.current || !box || box.width === 0) return;
    reviewPanel.setWidth(((box.right - e.clientX) / box.width) * 100);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 10 : 2;
    if (e.key === 'ArrowLeft') reviewPanel.nudgeWidth(step);
    else if (e.key === 'ArrowRight') reviewPanel.nudgeWidth(-step);
    else if (e.key === 'Home') reviewPanel.setWidth(MIN_WIDTH);
    else if (e.key === 'End') reviewPanel.setWidth(MAX_WIDTH);
    else return;
    e.preventDefault();
  };
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize the review panel (left and right arrow keys)"
      aria-valuenow={width}
      aria-valuemin={MIN_WIDTH}
      aria-valuemax={MAX_WIDTH}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={() => (dragging.current = false)}
      onPointerCancel={() => (dragging.current = false)}
      onKeyDown={onKeyDown}
      className="relative z-10 -mx-1 w-3 shrink-0 cursor-col-resize touch-none outline-none before:absolute before:inset-y-0 before:left-1/2 before:w-px before:bg-border hover:before:w-0.5 hover:before:bg-primary focus-visible:before:w-1 focus-visible:before:bg-ring"
    />
  );
}

/**
 * The chat's right card, in two sizes. Compact: a header (the ticket key or "Task", the "<branch> · +N −M" pill, which
 * opens the Changes tab, and a close button) over three tabs. Task: every task the chat has worked on, oldest first, the
 * current one expanded. Changes: the branch's line counts and the changed files; a file opens its diff in the panel.
 * Documents: brief.md, plan.md, verification.md and the other task files; one opens in the panel.
 *
 * Expanded (an item is open): the same card grown to full height. The header keeps the tabs as a slim row, with Back (to
 * compact), a full-width toggle and Close; the body is the item (`ReviewViewer`) or the tab's own list; `approval` is the
 * pinned plan or commit approval at the foot. Esc collapses (see the chat page). With no task in the chat only Changes
 * shows. `bare` drops the card's own border and close button (the phone's sheet supplies both).
 */
export function ChatRightCard({
  tasks,
  currentDir,
  changes,
  chatId,
  branch,
  fallbackStat,
  waiting,
  tab,
  onTab,
  onClose,
  onQuote,
  approval,
  bare = false,
}: {
  tasks: Task[];
  /** The chat's current task folder (`task_dir`). */
  currentDir: string | null | undefined;
  changes: Change[];
  /** The chat's own session id, to tell its own ownership from another session's. */
  chatId?: string | null;
  /** The repo's current branch. */
  branch: string | null;
  /** The uncommitted totals against HEAD, for a chat without a task. */
  fallbackStat: DiffStat | null;
  /** A question or permission request is waiting on the developer. */
  waiting: boolean;
  tab: CardTab;
  onTab: (tab: CardTab) => void;
  onClose: () => void;
  /** "Ask Claude about this": the quote goes into the composer. */
  onQuote: (text: string) => void;
  /** The pinned plan / commit approval for the item on screen, or null. */
  approval?: ReactNode;
  bare?: boolean;
}) {
  const panel = useReviewPanel();
  const current = currentDir ? normDir(currentDir) : null;
  // A task the user opened by hand holds only while the chat's current task stays the same.
  const [picked, setPicked] = useState<{ dir: string | null; forCurrent: string | null } | null>(
    null,
  );
  const currentTask = tasks.find((t) => normDir(t.dir) === current) ?? tasks[tasks.length - 1];
  const defaultDir = currentTask ? normDir(currentTask.dir) : null;
  const expandedDir = picked && picked.forCurrent === defaultDir ? picked.dir : defaultDir;
  const hasTask = tasks.length > 0;
  const expanded = panel.size !== 'compact';
  const item = expanded ? panel.item : null;
  // The tab the open item belongs to: a diff is Changes, a document or file is Documents.
  const itemTab: CardTab | null = item ? (item.kind === 'changes' ? 'changes' : 'documents') : null;
  const shown: CardTab = hasTask ? (itemTab ?? tab) : 'changes';
  const stat = currentTask?.diffStat ?? fallbackStat;
  const docFile =
    item?.kind === 'doc'
      ? tasks
          .flatMap((t) => t.files.map((f) => ({ dir: normDir(t.dir), f })))
          .find((x) => item.path === `${x.dir}/${x.f.name}`)
      : undefined;
  // The document's mtime refreshes it when Claude rewrites it.
  const version = Number(docFile?.f.mtime ?? 0) || 0;

  const pickTab = (next: CardTab) => {
    onTab(next);
    if (!expanded) return;
    // In the expanded panel Changes shows the diff view; the other tabs show their own lists.
    if (next === 'changes')
      reviewPanel.open({
        kind: 'changes',
        path: panel.item?.kind === 'changes' ? panel.item.path : undefined,
      });
    else reviewPanel.clearItem();
  };

  const tabs = (
    <TabsList
      variant="line"
      className={cn(
        'h-auto justify-start',
        expanded ? 'border-0 p-0' : 'w-full border-b px-2 pt-1.5',
      )}
    >
      {hasTask && (
        <TabsTrigger value="task" className="flex-none" onClick={() => pickTab('task')}>
          Task
        </TabsTrigger>
      )}
      <TabsTrigger value="changes" className="flex-none" onClick={() => pickTab('changes')}>
        Changes
      </TabsTrigger>
      {hasTask && (
        <TabsTrigger value="documents" className="flex-none" onClick={() => pickTab('documents')}>
          Documents
        </TabsTrigger>
      )}
    </TabsList>
  );

  const lists = (
    <>
      {shown === 'task' && (
        <ul className="flex flex-col gap-2">
          {tasks.map((t) => {
            const dir = normDir(t.dir);
            return (
              <ChatTaskRow
                key={t.dir}
                task={t}
                current={dir === defaultDir}
                chatId={chatId}
                waiting={waiting}
                expanded={dir === expandedDir}
                onToggle={() =>
                  setPicked({ dir: dir === expandedDir ? null : dir, forCurrent: defaultDir })
                }
              />
            );
          })}
        </ul>
      )}
      {shown === 'changes' && (
        <>
          {!hasTask && (
            <p className="mb-3 text-xs text-muted-foreground">No Shipline task in this chat.</p>
          )}
          <ChangesSummary branch={branch} stat={stat} changes={changes} />
        </>
      )}
      {shown === 'documents' && <DocumentsPane tasks={tasks} currentDir={defaultDir} />}
    </>
  );

  if (expanded) {
    const title = item ? itemTitle(item as PanelItem) : currentTask?.key || 'Review';
    return (
      <Tabs
        value={shown}
        onValueChange={(v) => pickTab(v as CardTab)}
        data-review-panel=""
        onPointerDownCapture={() => reviewPanel.touch()}
        onKeyDownCapture={() => reviewPanel.touch()}
        className={cn(
          'h-full min-h-0 w-full gap-0 overflow-hidden bg-card text-sm',
          !bare &&
            'border-l shadow-xl motion-safe:animate-in motion-safe:slide-in-from-right-6 motion-safe:duration-200',
        )}
      >
        <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b px-2 py-1.5">
          <Button variant="ghost" size="sm" onClick={() => reviewPanel.back()}>
            <ArrowLeftIcon />
            Back
          </Button>
          <h3
            className="min-w-0 flex-1 truncate font-mono text-xs font-semibold"
            title={item ? undefined : title}
          >
            {title}
          </h3>
          {panel.pill && (
            <Button variant="secondary" size="xs" onClick={() => reviewPanel.openPill()}>
              {panel.pill.label}: view
            </Button>
          )}
          <div className="order-last w-full sm:order-none sm:w-auto">{tabs}</div>
          {!bare && (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Full width"
              aria-pressed={panel.size === 'full'}
              title={panel.size === 'full' ? 'Show the chat beside the panel' : 'Full width'}
              onClick={() => reviewPanel.setSize(panel.size === 'full' ? 'expanded' : 'full')}
            >
              {panel.size === 'full' ? <Minimize2Icon /> : <Maximize2Icon />}
            </Button>
          )}
          {!bare && (
            <Button variant="ghost" size="icon-sm" aria-label="Close" onClick={onClose}>
              <XIcon />
            </Button>
          )}
        </div>
        <TabsContent value={shown} className="flex min-h-0 flex-1 flex-col">
          {item ? (
            <ReviewViewer item={item} changes={changes} version={version} onQuote={onQuote} />
          ) : (
            <div className="min-h-0 flex-1 overflow-y-auto p-3">{lists}</div>
          )}
        </TabsContent>
        {approval}
      </Tabs>
    );
  }

  return (
    <div
      className={cn(
        'flex max-h-full min-h-0 w-full flex-col overflow-hidden bg-card text-sm',
        !bare && 'rounded-2xl border shadow-xl',
      )}
    >
      <div className="flex items-center gap-2 border-b px-3 py-2.5">
        <span className="min-w-0 flex-1 truncate font-semibold">{currentTask?.key || 'Task'}</span>
        <button
          type="button"
          className="flex max-w-[62%] min-w-0 items-center gap-1.5 rounded-full bg-muted px-2.5 py-0.5 text-xs hover:bg-muted/70"
          title="Show the changes"
          onClick={() => onTab('changes')}
        >
          <GitBranchIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 truncate font-mono">{branch ?? 'detached HEAD'}</span>
          {stat && (
            <>
              <span className="text-muted-foreground">·</span>
              <DiffCounts stat={stat} className="shrink-0" />
            </>
          )}
        </button>
        {!bare && (
          <Button variant="ghost" size="icon-xs" aria-label="Close" onClick={onClose}>
            <XIcon />
          </Button>
        )}
      </div>
      <Tabs
        value={shown}
        onValueChange={(v) => pickTab(v as CardTab)}
        className="min-h-0 flex-1 gap-0"
      >
        {tabs}
        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          <TabsContent value={shown}>{lists}</TabsContent>
        </div>
      </Tabs>
    </div>
  );
}
