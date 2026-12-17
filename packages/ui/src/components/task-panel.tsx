import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import {
  ArrowLeftIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  FileTextIcon,
  LayoutTemplateIcon,
  Maximize2Icon,
  MessagesSquareIcon,
  Minimize2Icon,
  XIcon,
} from 'lucide-react';
import { cn } from 'cn';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ChangesSummary } from '@/components/changes-view';
import { PreviewPane } from '@/components/preview-pane';
import { ReviewViewer, itemTitle } from '@/components/review-panel';
import { StepDot } from '@/components/stage-dots';
import {
  MAX_WIDTH,
  MIN_WIDTH,
  reviewPanel,
  useReviewPanel,
  type PanelItem,
} from '@/lib/review-panel';
import { getCurrentRepo } from '@/lib/api';
import { useTaskUsage } from '@/lib/queries';
import { reviewTaskHash, usageTaskHash } from '@/lib/routes';
import { STATUS_LABEL, answerText, pushRows } from '@/lib/stages';
import { AgentsPane } from '@/pages/chat/agents-card';
import { fmtCost, fmtTokens, totalTokens, unknownNote, usageLine } from '@/lib/usage';
import type {
  Change,
  ChatAgent,
  DiffStat,
  PrFollowup,
  PullRequest,
  Task,
  TaskChecks,
  TaskFile,
  TaskStep,
} from '@/lib/types';

const normDir = (p: string) => p.replace(/\/+$/, '');

/** A file's mtime as milliseconds (the server sends a number or an ISO time); 0 when unknown. */
function mtimeMs(m: number | string | undefined): number {
  if (m === undefined) return 0;
  const n = Number(m);
  if (Number.isFinite(n)) return n;
  const t = Date.parse(String(m));
  return Number.isFinite(t) ? t : 0;
}

/** "2 min ago": coarse and short; refreshed whenever the task data is. */
function ago(m: number | string | undefined): string {
  const t = mtimeMs(m);
  if (!t) return '';
  const min = Math.max(0, Math.round((Date.now() - t) / 60000));
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 48) return `${h} h ago`;
  return `${Math.round(h / 24)} d ago`;
}

/** The path a task document opens by: its repo path when it lives in the repo, else its task-folder path. */
const docPathOf = (task: Task, name: string) =>
  task.files.find((f) => f.name === name)?.repoPath ?? `${normDir(task.dir)}/${name}`;

const openDoc = (task: Task, name: string) =>
  reviewPanel.open({ kind: 'doc', path: docPathOf(task, name), name });

/** The standard path step a task file belongs to (the Documents tab's chip). */
function stepChip(name: string): string | null {
  if (name === 'brief.md') return 'Understand';
  if (name === 'plan.md' || name === 'wireframes.html') return 'Plan';
  if (name === 'verification.md') return 'Verify';
  return null;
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

/** The two answers the developer gave to the fixed questions, or that they were not asked yet. */
function Answers({ task }: { task: Task }) {
  const rows = [
    answerText('plan', task.answers.plan),
    answerText('commit', task.answers.commit),
    ...pushRows(task.answers, (at) => ago(at ?? undefined)),
  ];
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

/** "PR #12 · Open" with its state (open, merged, closed). */
function PrLink({ pr }: { pr: PullRequest }) {
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
      <a
        href={pr.url}
        target="_blank"
        rel="noreferrer"
        className="inline-flex items-center gap-1 font-medium text-primary underline underline-offset-2"
      >
        PR #{pr.number} · Open
        <ExternalLinkIcon className="size-3" aria-hidden />
        <span className="sr-only">(opens in a new tab)</span>
      </a>
      <Badge variant="outline">{pr.state.toLowerCase()}</Badge>
    </span>
  );
}

/**
 * The PR follow-up step's block: the PR, when it was last checked, the open threads and failing checks, the merge state,
 * and Address them when something is new (Resume and address when the chat has ended). Read-only apart from that button
 * (it only sends a chat message, resuming an ended chat first).
 */
function PrFollowupBlock({
  task,
  follow,
  onAddress,
  ended = false,
}: {
  task: Task;
  follow: PrFollowup | null | undefined;
  onAddress?: () => void;
  ended?: boolean;
}) {
  const recorded = task.followup?.pr ?? null;
  if (!follow && !recorded) return null;
  if (!follow?.state) {
    return (
      <div className="flex flex-col gap-1 text-xs">
        {recorded && (
          <a
            href={recorded.url}
            target="_blank"
            rel="noreferrer"
            className="font-medium text-primary underline underline-offset-2"
          >
            PR #{recorded.number}
            <span className="sr-only"> (opens in a new tab)</span>
          </a>
        )}
        {follow?.paused && <p className="text-muted-foreground">{follow.paused}</p>}
      </div>
    );
  }
  const checked = follow.lastChecked ?? task.followup?.lastChecked ?? null;
  const merge = follow.conflicting
    ? `conflicts with ${follow.base || 'the base branch'}`
    : 'no conflicts';
  return (
    <div className="flex flex-col gap-1 text-xs">
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
        <dt className="text-muted-foreground">Checked</dt>
        <dd>{checked ? ago(checked) : 'not yet'}</dd>
        <dt className="text-muted-foreground">Unresolved threads</dt>
        <dd>{follow.unresolved ?? 0}</dd>
        <dt className="text-muted-foreground">Failing checks</dt>
        <dd>{follow.failing ?? 0}</dd>
        <dt className="text-muted-foreground">Merge state</dt>
        <dd className={cn(follow.conflicting && 'font-medium text-enf-warn')}>{merge}</dd>
      </dl>
      {follow.paused && <p className="text-muted-foreground">{follow.paused}</p>}
      {follow.state === 'merged' && (
        <p>
          {follow.finished
            ? 'PR merged, task finished.'
            : 'PR merged: finish the task in the chat.'}
        </p>
      )}
      {follow.state === 'closed' && <p>PR was closed.</p>}
      {follow.state === 'open' && (follow.newCount ?? 0) > 0 && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">{follow.summary}</span>
          {onAddress && (
            <Button size="xs" onClick={onAddress}>
              {ended ? 'Resume and address' : 'Address them'}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

/** What the current step shows in its tinted block: its document, whether Claude is working or needs you, and the checks. */
function CurrentBlock({
  task,
  step,
  waiting,
  busy,
  pr,
  follow,
  onAddress,
  ended = false,
}: {
  task: Task;
  step: TaskStep;
  waiting: boolean;
  busy: boolean;
  pr: PullRequest | null | undefined;
  follow: PrFollowup | null | undefined;
  onAddress?: () => void;
  ended?: boolean;
}) {
  const file: TaskFile | undefined = step.document
    ? task.files.find((f) => f.name === step.document)
    : undefined;
  return (
    <div
      className={cn(
        'panel-ease-in mt-1.5 flex flex-col gap-1.5 rounded-r-md border-l-2 py-2 pr-2 pl-3 text-xs',
        waiting ? 'border-enf-warn bg-enf-warn/10' : 'border-stage-progress bg-stage-progress/10',
      )}
    >
      {step.document && (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          {file ? (
            <>
              <Button
                variant="link"
                size="xs"
                className="h-auto px-0 font-mono text-xs"
                onClick={() => openDoc(task, step.document as string)}
              >
                {step.document}
              </Button>
              <span className="text-muted-foreground">written {ago(file.mtime)}</span>
            </>
          ) : (
            <>
              <span className="font-mono">{step.document}</span>
              <span className="text-muted-foreground">not written yet</span>
            </>
          )}
        </div>
      )}
      {waiting ? (
        <p>Claude is waiting for your answer.</p>
      ) : busy ? (
        <p className="text-muted-foreground">Claude is working.</p>
      ) : null}
      {pr && (step.id === 'pr' || step.id === 'followup') && <PrLink pr={pr} />}
      {step.id === 'followup' && (
        <PrFollowupBlock task={task} follow={follow} onAddress={onAddress} ended={ended} />
      )}
      {step.id === 'test' && <ChecksRows checks={task.checks} />}
    </div>
  );
}

/**
 * Vertical timeline of the nine steps, read-only, on one continuous 2px rail. Every step is one tight line (a skipped one
 * with its reason); the current one carries a tinted block with its details. The dot of the current step beats while
 * Claude works and pulses in amber while it waits for an answer.
 */
export function StepTimeline({
  task,
  waiting = false,
  busy = false,
  pr = null,
  follow = null,
  onAddress,
  ended = false,
}: {
  task: Task;
  waiting?: boolean;
  busy?: boolean;
  pr?: PullRequest | null;
  /** The PR watcher's state for this task. */
  follow?: PrFollowup | null;
  onAddress?: () => void;
  /** The chat has ended: Address them is "Resume and address". */
  ended?: boolean;
}) {
  const curIdx = task.steps.findIndex((s) => s.status === 'current');
  return (
    <div className="flex flex-col gap-2">
      {curIdx < 0 && <p className="rounded-md bg-muted px-3 py-2 text-sm">All steps are done.</p>}
      <ol className="flex flex-col">
        {task.steps.map((s, i) => {
          const current = i === curIdx;
          const last = i === task.steps.length - 1;
          const behind = s.status === 'done' || s.status === 'skipped';
          return (
            <li
              key={s.id}
              className="relative py-[3px] pl-6 text-sm"
              aria-current={current ? 'step' : undefined}
            >
              {!last && (
                // The rail: from this dot's centre to the next one's. The fill grows when the step is behind the task.
                <span
                  aria-hidden
                  className="absolute top-[13px] -bottom-[13px] left-[4px] w-0.5 rounded-full bg-border"
                >
                  <span
                    className={cn(
                      'block h-full w-full origin-top rounded-full transition-transform duration-[180ms] ease-out',
                      s.status === 'skipped' ? 'bg-stage-skipped' : 'bg-stage-done',
                      behind ? 'scale-y-100' : 'scale-y-0',
                    )}
                  />
                </span>
              )}
              <StepDot
                status={s.status}
                working={current && busy}
                waiting={current && waiting}
                className="absolute top-2 left-0 z-10"
              />
              <div className="flex min-h-5 flex-wrap items-baseline gap-x-2 leading-5">
                <span
                  className={cn(
                    current && 'font-semibold',
                    s.status === 'skipped' && 'text-stage-skipped line-through',
                    s.status === 'pending' && 'text-muted-foreground',
                  )}
                >
                  {s.name}
                </span>
                {current && waiting ? (
                  <span className="rounded-full bg-enf-warn/15 px-2 text-[11.5px] font-semibold text-enf-warn">
                    Needs you
                  </span>
                ) : (
                  !current && (
                    <span className="text-xs text-muted-foreground">
                      {s.status === 'skipped' && s.reason
                        ? `Skipped: ${s.reason}`
                        : STATUS_LABEL[s.status]}
                    </span>
                  )
                )}
              </div>
              {current ? (
                <CurrentBlock
                  task={task}
                  step={s}
                  waiting={waiting}
                  busy={busy}
                  pr={pr}
                  follow={follow}
                  onAddress={onAddress}
                  ended={ended}
                />
              ) : (
                <>
                  {pr && (s.id === 'followup' || (s.id === 'pr' && s.status === 'done')) && (
                    <div className="mt-0.5">
                      <PrLink pr={pr} />
                    </div>
                  )}
                  {s.id === 'followup' && s.status === 'done' && follow?.state && (
                    <div className="mt-0.5">
                      <PrFollowupBlock task={task} follow={follow} />
                    </div>
                  )}
                  {s.id === 'test' && s.status !== 'pending' && <ChecksRows checks={task.checks} />}
                </>
              )}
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

/**
 * The task's own spend: "1.2M tokens · $3.40 API-eq", expandable to the per-step split, with a link to the task's usage page.
 * Hidden until the task has any recorded usage.
 */
function TaskUsage({ task }: { task: Task }) {
  const [open, setOpen] = useState(false);
  const repoId = getCurrentRepo();
  const usage = useTaskUsage(repoId, task.slug);
  const d = usage.data;
  if (!d || d.totals.requests === 0) return null;
  const steps = [...d.byStep].sort((a, b) => totalTokens(b.totals) - totalTokens(a.totals));
  const note = unknownNote(d.totals);
  return (
    <section aria-label="Usage of this task" className="flex flex-col gap-1.5 text-xs">
      <div className="flex flex-wrap items-center gap-x-3">
        <button
          type="button"
          aria-expanded={open}
          className="flex min-h-6 items-center gap-1 text-left max-md:min-h-11"
          onClick={() => setOpen((o) => !o)}
        >
          {open ? (
            <ChevronDownIcon className="size-3.5 shrink-0" aria-hidden />
          ) : (
            <ChevronRightIcon className="size-3.5 shrink-0" aria-hidden />
          )}
          <span>{usageLine(d.totals)}</span>
        </button>
        {repoId && (
          <a
            className="inline-flex min-h-6 items-center underline underline-offset-2 max-md:min-h-11"
            href={usageTaskHash(repoId, task.slug)}
          >
            Open usage
          </a>
        )}
      </div>
      {open && (
        <div className="flex flex-col gap-2 pl-5">
          <ul className="flex flex-col gap-0.5">
            {steps.map((r) => (
              <li key={r.key} className="flex gap-2">
                <span className="min-w-0 flex-1 truncate">{r.label}</span>
                <span className="tabular-nums text-muted-foreground">
                  {fmtTokens(totalTokens(r.totals))} · {fmtCost(r.totals.costUsd)}
                </span>
              </li>
            ))}
          </ul>
          {note && <p className="text-muted-foreground">Cost {note}.</p>}
        </div>
      )}
    </section>
  );
}

/** The way into the task's Live review: ask Claude what happened in this task (it reads the transcripts and the code). */
function TaskReviewLink({ task }: { task: Task }) {
  const repoId = getCurrentRepo();
  if (!repoId || task.legacy) return null;
  return (
    <a
      className="inline-flex min-h-6 w-fit items-center gap-1.5 text-xs underline underline-offset-2 max-md:min-h-11"
      href={reviewTaskHash(repoId, task.slug)}
    >
      <MessagesSquareIcon className="size-3.5 shrink-0" aria-hidden />
      Live review
    </a>
  );
}

export type CardTab = 'task' | 'changes' | 'documents' | 'preview' | 'agents';

/**
 * One row per workflow document (the steps' documents and wireframes.html): an icon, its name, the step that owns it and
 * when it was updated; plan and wireframes show their repo path. Any other file in the task folder isn't listed.
 */
function DocumentRows({ task }: { task: Task }) {
  const names = task.steps.map((s) => s.document).filter((d): d is string => !!d);
  const written = new Map(task.files.map((f) => [f.name, f]));
  if (written.has('wireframes.html') && !names.includes('wireframes.html')) {
    const at = names.indexOf('plan.md');
    names.splice(at >= 0 ? at + 1 : names.length, 0, 'wireframes.html');
  }
  // A step that was skipped has no document to wait for; one it wrote before being skipped still shows.
  const skipped = new Set(task.steps.filter((s) => s.status === 'skipped').map((s) => s.document));
  const shown = names.filter((n) => written.has(n) || !skipped.has(n));

  const row = (name: string) => {
    const file = written.get(name);
    const chip = stepChip(name);
    const Icon = name.endsWith('.html') ? LayoutTemplateIcon : FileTextIcon;
    const body = (
      <>
        <Icon className="size-[18px] shrink-0 text-muted-foreground" aria-hidden />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5 text-left">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="font-mono text-[13px] font-medium">{name}</span>
            {chip && (
              <span className="rounded-full bg-secondary px-2 text-[11.5px] text-secondary-foreground">
                {chip}
              </span>
            )}
          </span>
          <span className="text-xs text-muted-foreground">
            {file ? `updated ${ago(file.mtime)}` : 'not written yet'}
          </span>
          {file?.repoPath && (
            <span className="font-mono text-xs [overflow-wrap:anywhere] text-muted-foreground">
              {file.repoPath}
            </span>
          )}
        </span>
      </>
    );
    return (
      <li key={name} className="border-b last:border-b-0">
        {file ? (
          <button
            type="button"
            onClick={() => openDoc(task, name)}
            className="flex min-h-11 w-full items-center gap-2.5 rounded-md px-1.5 py-2 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            {body}
            <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          </button>
        ) : (
          <div className="flex min-h-11 items-center gap-2.5 px-1.5 py-2">{body}</div>
        )}
      </li>
    );
  };

  return <ul className="flex flex-col">{shown.map(row)}</ul>;
}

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
          <DocumentRows task={t} />
        </section>
      ))}
    </div>
  );
}

/** The width of an element, kept current with a ResizeObserver (0 until measured). */
function useWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return width;
}

/** Wide mode's document: the current step's own (brief at Understand, plan at Plan, verification at Verify), else the plan, else the brief. */
function sideDocument(task: Task | undefined): { item: PanelItem; version: number } | null {
  if (!task || task.legacy) return null;
  const cur = task.steps.find((s) => s.status === 'current');
  const name = [cur?.document, 'plan.md', 'brief.md'].find(
    (n): n is string => !!n && task.files.some((f) => f.name === n),
  );
  if (!name) return null;
  const file = task.files.find((f) => f.name === name);
  return {
    item: { kind: 'doc', path: docPathOf(task, name), name },
    version: mtimeMs(file?.mtime),
  };
}

const TASK_TAB_LABEL: Record<CardTab, string> = {
  task: 'Task',
  changes: 'Changes',
  documents: 'Documents',
  preview: 'Preview',
  agents: 'Agents',
};

/** The tabs of the header, with one underline that slides to the active tab (160 ms; none under reduced motion). */
function PanelTabs({
  tabs,
  shown,
  onPick,
  phone,
  dense = false,
  badges = {},
}: {
  tabs: CardTab[];
  /** A count after a tab's name (Agents: how many run). */
  badges?: Partial<Record<CardTab, number>>;
  shown: CardTab;
  onPick: (tab: CardTab) => void;
  phone: boolean;
  /** The compact card: tighter tabs, so all four fit beside its two buttons. */
  dense?: boolean;
}) {
  const list = useRef<HTMLDivElement>(null);
  const [ink, setInk] = useState<{ x: number; w: number } | null>(null);
  const key = tabs.join();
  useLayoutEffect(() => {
    const el = list.current;
    if (!el) return;
    const measure = () => {
      const active = el.querySelector<HTMLElement>('[role="tab"][data-state="active"]');
      if (active) setInk({ x: active.offsetLeft, w: active.offsetWidth });
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [shown, key]);
  return (
    <div ref={list} className="relative flex min-w-0 flex-1">
      <TabsList
        variant="line"
        className="h-auto w-full min-w-0 justify-start gap-0 overflow-x-auto p-0 group-data-horizontal/tabs:h-auto"
      >
        {tabs.map((t) => (
          <TabsTrigger
            key={t}
            value={t}
            onClick={() => onPick(t)}
            className={cn(
              'h-auto min-h-11 flex-none rounded-none px-2.5 text-[13px] after:hidden',
              dense && (tabs.length > 4 ? 'px-1.5' : 'px-2'),
              phone && 'px-2 text-xs',
            )}
          >
            {TASK_TAB_LABEL[t]}
            {(badges[t] ?? 0) > 0 && (
              <span className="ml-1 rounded-full bg-primary px-1.5 text-[10px] leading-4 text-primary-foreground">
                {badges[t]}
                <span className="sr-only"> running</span>
              </span>
            )}
          </TabsTrigger>
        ))}
      </TabsList>
      {ink && (
        <span
          aria-hidden
          className="pointer-events-none absolute bottom-0 left-0 h-0.5 rounded-full bg-foreground transition-[transform,width] duration-[160ms] ease-out motion-reduce:transition-none"
          style={{ width: ink.w, transform: `translateX(${ink.x}px)` }}
        />
      )}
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
 * The chat's right card, in two sizes and with one header. The header is a single row: the tabs (Task, Changes, Documents,
 * Preview; the two task ones only when the chat has a task) on the left, then an expand button and Close. It never shows the
 * task's title, ticket or branch: the chat header has them. Compact: the expand button opens the expanded panel. Expanded:
 * the same card grown to full height, and the button toggles full width. On a phone's sheet (`bare`) there is no expand button
 * and no Close (the sheet supplies it), and the targets are 44px.
 *
 * Task: the notes, the approvals the developer gave, then the step timeline; in the expanded panel at 720px or wider the
 * timeline sits on the left and a document (the current step's own) on the right. Changes: the branch's line counts and the
 * changed files. Documents: one row per document. Preview: the chat's dev server.
 *
 * An open item (a document, a file or the diff) slides in over the tab's list, with a slim Back row under the tabs (Back, the
 * item's name, the pill); `approval` is the pinned plan or commit approval at the foot. Esc collapses (see the chat page).
 */
export function ChatRightCard({
  tasks,
  currentDir,
  changes,
  chatId,
  branch,
  fallbackStat,
  waiting,
  busy = false,
  pr = null,
  prFollowup = null,
  onAddressPr,
  prEnded = false,
  tab,
  onTab,
  onClose,
  onQuote,
  onOpenSetup,
  approval,
  agents = [],
  knownToolUseIds,
  bare = false,
}: {
  tasks: Task[];
  /** The chat's agents (the Agents tab) and the Task/Agent calls of this chat's messages, to tell "Other agents" apart. */
  agents?: ChatAgent[];
  knownToolUseIds?: ReadonlySet<string>;
  /** The chat's current task folder (`task_dir`). */
  currentDir: string | null | undefined;
  changes: Change[];
  /** The chat's own session id, to tell its own ownership from another session's. */
  chatId?: string | null;
  /** The repo's current branch (the Changes tab shows it). */
  branch: string | null;
  /** The uncommitted totals against HEAD, for a chat without a task. */
  fallbackStat: DiffStat | null;
  /** A question or permission request is waiting on the developer. */
  waiting: boolean;
  /** Claude is working (a turn is running). */
  busy?: boolean;
  /** The pull request of the repo's branch, when there is one. */
  pr?: PullRequest | null;
  /** The PR watcher's state for the chat's task, and the Address them action. */
  prFollowup?: PrFollowup | null;
  onAddressPr?: () => void;
  /** The chat has ended: Address them is "Resume and address". */
  prEnded?: boolean;
  tab: CardTab;
  onTab: (tab: CardTab) => void;
  onClose: () => void;
  /** "Ask Claude about this": the quote goes into the composer. */
  onQuote: (text: string) => void;
  /** The Preview tab's "Open Setup". */
  onOpenSetup?: () => void;
  /** The pinned plan / commit approval for the item on screen, or null. */
  approval?: ReactNode;
  bare?: boolean;
}) {
  const panel = useReviewPanel();
  const current = currentDir ? normDir(currentDir) : null;
  const currentTask = tasks.find((t) => normDir(t.dir) === current) ?? tasks[tasks.length - 1];
  const defaultDir = currentTask ? normDir(currentTask.dir) : null;
  const hasTask = tasks.length > 0;
  const expanded = panel.size !== 'compact';
  const item = expanded ? panel.item : null;
  // The tab the open item belongs to: a diff is Changes, a document or file is Documents.
  const itemTab: CardTab | null = item ? (item.kind === 'changes' ? 'changes' : 'documents') : null;
  const tabs: CardTab[] = hasTask
    ? ['task', 'changes', 'documents', 'preview', 'agents']
    : ['changes', 'preview', 'agents'];
  const runningAgents = agents.filter((a) => a.state === 'running').length;
  const shown: CardTab = itemTab ?? (tabs.includes(tab) ? tab : 'changes');
  const stat = currentTask?.diffStat ?? fallbackStat;
  const docFile =
    item?.kind === 'doc'
      ? tasks
          .flatMap((t) => t.files.map((f) => ({ dir: normDir(t.dir), f })))
          .find((x) => item.path === (x.f.repoPath ?? `${x.dir}/${x.f.name}`))
      : undefined;
  // The document's mtime refreshes it when Claude rewrites it.
  const version = mtimeMs(docFile?.f.mtime);

  const body = useRef<HTMLDivElement>(null);
  const bodyWidth = useWidth(body);
  // Wide mode: the expanded panel is at least 720px wide, the Task tab has a document to show beside the timeline.
  const side =
    expanded && !bare && shown === 'task' && bodyWidth >= 720 ? sideDocument(currentTask) : null;

  // Back slides the item out (160 ms) before the panel returns to the compact card.
  const [leaving, setLeaving] = useState(false);
  const leaveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(leaveTimer.current), []);
  useEffect(() => {
    if (!item) setLeaving(false);
  }, [item]);
  const back = () => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      reviewPanel.back();
      return;
    }
    setLeaving(true);
    leaveTimer.current = setTimeout(() => reviewPanel.back(), 160);
  };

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
  const expand = () => {
    if (shown === 'changes') reviewPanel.open({ kind: 'changes' });
    else reviewPanel.setSize('expanded');
  };

  const taskPane = currentTask ? (
    <div className="flex flex-col gap-3">
      <TaskNotes task={currentTask} chatId={chatId} />
      <TaskUsage task={currentTask} />
      <TaskReviewLink task={currentTask} />
      {currentTask.legacy ? (
        <LegacyStages task={currentTask} />
      ) : (
        <>
          <Answers task={currentTask} />
          <StepTimeline
            task={currentTask}
            waiting={waiting}
            busy={busy}
            pr={pr}
            follow={prFollowup}
            onAddress={onAddressPr}
            ended={prEnded}
          />
        </>
      )}
    </div>
  ) : null;

  const lists = (
    <>
      {shown === 'task' && taskPane}
      {shown === 'changes' && (
        <>
          {!hasTask && (
            <p className="mb-3 text-xs text-muted-foreground">No Shipline task in this chat.</p>
          )}
          <ChangesSummary branch={branch} stat={stat} changes={changes} />
        </>
      )}
      {shown === 'documents' && <DocumentsPane tasks={tasks} currentDir={defaultDir} />}
      {shown === 'preview' && chatId && (
        <PreviewPane chatId={chatId} phone={bare} onOpenSetup={onOpenSetup} />
      )}
      {shown === 'agents' && chatId && (
        <AgentsPane
          agents={agents}
          chatId={chatId}
          knownToolUseIds={knownToolUseIds ?? new Set<string>()}
        />
      )}
    </>
  );

  const ib = cn('shrink-0', bare ? 'size-11' : 'size-8');
  return (
    <Tabs
      value={shown}
      onValueChange={(v) => pickTab(v as CardTab)}
      {...(expanded
        ? {
            'data-review-panel': '',
            onPointerDownCapture: () => reviewPanel.touch(),
            onKeyDownCapture: () => reviewPanel.touch(),
          }
        : {})}
      className={cn(
        'min-h-0 w-full gap-0 overflow-hidden bg-card text-sm',
        expanded ? 'h-full' : 'max-h-full',
        !bare &&
          (expanded
            ? 'border-l shadow-xl motion-safe:animate-in motion-safe:slide-in-from-right-6 motion-safe:duration-200'
            : 'rounded-2xl border shadow-xl'),
      )}
    >
      <div className={cn('flex shrink-0 items-center border-b pr-1 pl-2', bare && 'pr-0 pl-1')}>
        <PanelTabs
          tabs={tabs}
          shown={shown}
          onPick={pickTab}
          phone={bare}
          dense={!expanded}
          badges={{ agents: runningAgents }}
        />
        {!bare && (
          <Button
            variant="ghost"
            size="icon"
            className={ib}
            aria-label={expanded ? 'Full width' : 'Expand the panel'}
            aria-pressed={expanded ? panel.size === 'full' : undefined}
            title={
              expanded
                ? panel.size === 'full'
                  ? 'Show the chat beside the panel'
                  : 'Full width'
                : 'Expand the panel'
            }
            onClick={() =>
              expanded ? reviewPanel.setSize(panel.size === 'full' ? 'expanded' : 'full') : expand()
            }
          >
            {expanded && panel.size === 'full' ? <Minimize2Icon /> : <Maximize2Icon />}
          </Button>
        )}
        {!bare && (
          <Button
            variant="ghost"
            size="icon"
            className={ib}
            aria-label="Close"
            title="Close"
            onClick={onClose}
          >
            <XIcon />
          </Button>
        )}
      </div>
      {item && (
        <div className="flex min-h-10 shrink-0 items-center gap-2 border-b px-2 py-1">
          <Button variant="ghost" size="sm" className={cn(bare && 'min-h-11')} onClick={back}>
            <ArrowLeftIcon />
            Back
          </Button>
          <h3 className="min-w-0 flex-1 truncate font-mono text-xs font-semibold">
            {itemTitle(item as PanelItem)}
          </h3>
          {panel.pill && (
            <Button
              variant="secondary"
              size="xs"
              className={cn(bare && 'min-h-11')}
              onClick={() => reviewPanel.openPill()}
            >
              {panel.pill.label}: view
            </Button>
          )}
        </div>
      )}
      <div ref={body} className="relative flex min-h-0 flex-1 flex-col">
        <TabsContent
          key={shown}
          value={shown}
          className={cn('panel-fade-in min-h-0 flex-1', side ? 'flex' : 'overflow-y-auto p-3')}
        >
          {side ? (
            <>
              <div className="min-h-0 w-[300px] shrink-0 overflow-y-auto border-r p-3">{lists}</div>
              <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                <ReviewViewer
                  item={side.item}
                  changes={changes}
                  version={side.version}
                  onQuote={onQuote}
                />
              </div>
            </>
          ) : (
            lists
          )}
        </TabsContent>
        {item && (
          <div
            className={cn(
              'absolute inset-0 z-10 flex min-h-0 flex-col bg-card',
              leaving ? 'panel-slide-out' : 'panel-slide-in',
            )}
          >
            <ReviewViewer item={item} changes={changes} version={version} onQuote={onQuote} />
          </div>
        )}
      </div>
      {approval}
    </Tabs>
  );
}
