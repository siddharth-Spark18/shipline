import {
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
  LoaderCircleIcon,
  Maximize2Icon,
  MessagesSquareIcon,
  XIcon,
} from 'lucide-react';
import { cn } from '@/lib/cn';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { PreviewPane } from '@/components/preview-pane';
import { ReviewViewer, itemTitle } from '@/components/review-panel';
import {
  OverviewList,
  agentState,
  backgroundTitle,
  type OverviewDoc,
} from '@/components/side-panel/overview-list';
import { Gone, TabStrip } from '@/components/side-panel/tab-strip';
import { StepDot } from '@/components/stage-dots';
import { TestCasesLine, casesText, taskFolder } from '@/components/test-cases';
import {
  MAX_WIDTH,
  MIN_WIDTH,
  OVERVIEW,
  itemKey,
  reviewPanel,
  useReviewPanel,
  type PanelItem,
} from '@/lib/review-panel';
import { panelSections, usePanelSections } from '@/lib/panel-sections';
import { getCurrentRepo } from '@/lib/api';
import { AGENT_LABELS } from '@/lib/flow';
import { useChatBackground, useTaskUsage } from '@/lib/queries';
import { reviewTaskHash, usageTaskHash } from '@/lib/routes';
import { STATUS_LABEL, answerText, currentStep, pushRows } from '@/lib/stages';
import { useChatLive } from '@/pages/chat/chat-store';
import { stepLabel } from '@/pages/chat/chat-top-bar';
import { fmtCost, fmtTokens, totalTokens, unknownNote, usageLine } from '@/lib/usage';
import type {
  BackgroundTask,
  BranchChanges,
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

/** What the current step shows in its tinted block: its document, whether Claude needs you, the checks and the test cases. */
function CurrentBlock({
  task,
  step,
  waiting,
  pr,
  follow,
  onAddress,
  ended = false,
}: {
  task: Task;
  step: TaskStep;
  waiting: boolean;
  pr: PullRequest | null | undefined;
  follow: PrFollowup | null | undefined;
  onAddress?: () => void;
  ended?: boolean;
}) {
  const file: TaskFile | undefined = step.document
    ? task.files.find((f) => f.name === step.document)
    : undefined;
  const cases = step.id === 'verify' ? task.testCases : null;
  const prStep = step.id === 'pr' || step.id === 'followup';
  // Nothing to say (a custom step, or Commit & PR before there is a PR): no empty block.
  if (!step.document && !waiting && !cases && step.id !== 'build' && !(prStep && pr))
    if (step.id !== 'followup' || !(follow || task.followup?.pr)) return null;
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
      {waiting ? <p>Claude is waiting for your answer.</p> : null}
      {pr && prStep && <PrLink pr={pr} />}
      {step.id === 'followup' && (
        <PrFollowupBlock task={task} follow={follow} onAddress={onAddress} ended={ended} />
      )}
      {step.id === 'build' && <ChecksRows checks={task.checks} />}
      {cases && <TestCasesLine testCases={cases} taskId={taskFolder(task.dir)} />}
    </div>
  );
}

/** What works on the task right now: the running subagents by name, else QA's runner, else Claude; null when nothing runs. */
function runningNow(task: Task, agents: ChatAgent[], busy: boolean): string | null {
  const now = Date.now();
  const names = [
    ...new Set(
      agents
        .filter((a) => agentState(a, now) === 'running')
        .map((a) => a.type.replace(/^shipline:/, ''))
        .map((t) => AGENT_LABELS[t] ?? t),
    ),
  ];
  if (names.length > 2) return `${names.slice(0, 2).join(', ')} +${names.length - 2}`;
  if (names.length > 0) return names.join(', ');
  if (task.testCases && !('error' in task.testCases) && task.testCases.run?.state === 'running')
    return AGENT_LABELS['qa-bug-hunter'];
  return busy ? 'Claude' : null;
}

/**
 * Vertical timeline of the task's steps (the six built-in ones and any custom ones it started with), read-only, on one continuous 2px rail. Every step is one tight line (a skipped one
 * with its reason); the current one carries a tinted block with its details. The dot of the current step beats while
 * Claude works and pulses in amber while it waits for an answer.
 */
export function StepTimeline({
  task,
  waiting = false,
  running = null,
  pr = null,
  follow = null,
  onAddress,
  ended = false,
}: {
  task: Task;
  waiting?: boolean;
  /** Who works on the task now ("QA tester"), shown beside the current step's name; null when nothing runs. */
  running?: string | null;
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
                working={current && running !== null}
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
                {s.custom && (
                  <Badge variant="outline" className="h-4 px-1.5 text-[11px] font-normal">
                    Custom
                  </Badge>
                )}
                {s.mode === 'ask' && s.status !== 'done' && (
                  <span className="text-xs text-muted-foreground">asks first</span>
                )}
                {current && waiting ? (
                  <span className="rounded-full bg-enf-warn/15 px-2 text-[11.5px] font-semibold text-enf-warn">
                    Needs you
                  </span>
                ) : current && running ? (
                  <span className="inline-flex min-w-0 items-center gap-1 self-center text-xs text-muted-foreground">
                    <LoaderCircleIcon
                      className="size-3 shrink-0 animate-spin text-stage-progress motion-reduce:animate-none"
                      aria-hidden
                    />
                    <span className="min-w-0 [overflow-wrap:anywhere]">
                      {running}
                      <span className="sr-only"> is working</span>
                    </span>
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
                  {s.id === 'build' && s.status !== 'pending' && (
                    <ChecksRows checks={task.checks} />
                  )}
                  {s.id === 'verify' && s.status !== 'skipped' && task.testCases && (
                    <TestCasesLine testCases={task.testCases} taskId={taskFolder(task.dir)} />
                  )}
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

/** The id the header's step chip scrolls to. */
export const TASK_BLOCK_ID = 'task-block';

/**
 * The task block at the top of the Overview: the notes (abandoned, another session), the title with its current step as a
 * chip, the approvals given, the step timeline (the current step expanded, with its approvals and PR status; a 2.x task
 * shows its old stages), and a footer with the task's usage (per-step split on click) and the Live review link. A click on the
 * title folds it to the title and its step.
 */
function TaskBlock({
  task,
  chatId,
  agents,
  waiting,
  busy,
  pr,
  follow,
  onAddress,
  ended,
}: {
  task: Task;
  chatId?: string | null;
  agents: ChatAgent[];
  waiting: boolean;
  busy: boolean;
  pr: PullRequest | null;
  follow: PrFollowup | null | undefined;
  onAddress?: () => void;
  ended: boolean;
}) {
  const label = stepLabel(task);
  const open = usePanelSections().task;
  return (
    <section
      id={TASK_BLOCK_ID}
      aria-label="Task"
      className="mb-1 flex scroll-mt-2 flex-col gap-3 rounded-lg border bg-muted/30 p-3"
    >
      <TaskNotes task={task} chatId={chatId} />
      <h4>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => panelSections.setTask(!open)}
          className="-m-1 flex w-[calc(100%+0.5rem)] items-start gap-2 rounded-md p-1 text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:min-h-11"
        >
          <span className="min-w-0 flex-1 text-sm leading-5 font-semibold [overflow-wrap:anywhere]">
            {task.title || task.slug}
          </span>
          {!open && waiting && (
            <span className="shrink-0 rounded-full bg-enf-warn/15 px-2 text-[11.5px] leading-5 font-semibold text-enf-warn">
              Needs you
            </span>
          )}
          {label && (
            <span className="inline-flex h-5 shrink-0 items-center rounded-full bg-accent px-2 text-xs font-normal whitespace-nowrap text-accent-foreground">
              {label}
            </span>
          )}
          <span className="flex h-5 shrink-0 items-center">
            <ChevronDownIcon
              className={cn(
                'size-3.5 text-muted-foreground transition-transform motion-reduce:transition-none',
                open && 'rotate-180',
              )}
              aria-hidden
            />
          </span>
        </button>
      </h4>
      {!open ? null : task.legacy ? (
        <LegacyStages task={task} />
      ) : (
        <>
          <Answers task={task} />
          <StepTimeline
            task={task}
            waiting={waiting}
            running={runningNow(task, agents, busy)}
            pr={pr}
            follow={follow}
            onAddress={onAddress}
            ended={ended}
          />
        </>
      )}
      {open && (
        <div className="flex flex-col gap-1 border-t pt-2">
          <TaskUsage task={task} />
          <TaskReviewLink task={task} />
        </div>
      )}
    </section>
  );
}

/**
 * The Overview's Documents rows: one per workflow document (the steps' documents and wireframes.html): its name, the step
 * that owns it, when it was updated, and the repo path of the plan and wireframes. Any other file in the task folder isn't
 * listed.
 */
function overviewDocs(task: Task): OverviewDoc[] {
  const names = task.steps.map((s) => s.document).filter((d): d is string => !!d);
  const written = new Map(task.files.map((f) => [f.name, f]));
  if (written.has('wireframes.html') && !names.includes('wireframes.html')) {
    const at = names.indexOf('plan.md');
    names.splice(at >= 0 ? at + 1 : names.length, 0, 'wireframes.html');
  }
  // A step that was skipped has no document to wait for; one it wrote before being skipped still shows.
  const skipped = new Set(task.steps.filter((s) => s.status === 'skipped').map((s) => s.document));
  const docs: OverviewDoc[] = names
    .filter((n) => written.has(n) || !skipped.has(n))
    .map((name) => {
      const file = written.get(name);
      return {
        name,
        path: docPathOf(task, name),
        chip: stepChip(name),
        repoPath: file?.repoPath ?? null,
        updated: file ? `updated ${ago(file.mtime)}` : 'not written yet',
        written: Boolean(file),
      };
    });
  const { testCases } = task;
  if (testCases) {
    const row: OverviewDoc = {
      name: 'test-cases.md',
      path: `${normDir(task.dir)}/test-cases.md`,
      item: { kind: 'cases', taskId: taskFolder(task.dir) },
      chip: 'Verify',
      repoPath: null,
      updated: 'error' in testCases ? "can't be read" : casesText(testCases),
      written: true,
    };
    // Beside the other Verify document.
    const at = docs.findIndex((d) => d.name === 'verification.md');
    docs.splice(at >= 0 ? at : docs.length, 0, row);
  }
  return docs;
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

/** The tab's text: a document or file by its name, an agent by its description, a background task by what it runs. */
function tabTitle(item: PanelItem, agents: ChatAgent[], background: BackgroundTask[]): string {
  if (item.kind === 'agent') {
    const a = agents.find((x) => x.agentId === item.agentId);
    return a ? a.description.trim() || a.type : 'Subagent';
  }
  if (item.kind === 'background') {
    const t = background.find((x) => x.taskId === item.taskId);
    return t ? backgroundTitle(t) : 'Background task';
  }
  return itemTitle(item);
}

/**
 * The chat's side panel, in three sizes. Compact (the card): the Overview list (the task block with the steps first, then
 * Changes / Files / Preview and the Subagents, Background tasks and Documents sections with their counts). Expanded: a tab
 * strip (the Overview first, then one closable tab per open item) over the selected tab; "Full view" hides the chat. On a
 * phone's sheet (`bare`) there is no strip: the Overview, and a tapped row's item full-screen with a Back button; the targets
 * are 44px.
 *
 * Tabs: the Overview (with the current document beside it in the expanded panel at 720px or wider), Changes (the diff view),
 * Files (the tree), File, Preview, Document, Image, Subagent and Background task. `approval` is the pinned plan or commit approval at the foot. Esc collapses (see the chat page).
 */
export function ChatRightCard({
  tasks,
  currentDir,
  changes,
  branchChanges = null,
  chatId,
  fallbackStat,
  waiting,
  busy = false,
  pr = null,
  prFollowup = null,
  onAddressPr,
  prEnded = false,
  onHide,
  onQuote,
  onOpenSetup,
  approval,
  agents = [],
  folderless = false,
  bare = false,
}: {
  tasks: Task[];
  /** The chat's agents (the Subagents section and tabs). */
  agents?: ChatAgent[];
  /** The chat's current task folder (`task_dir`). */
  currentDir: string | null | undefined;
  /** The uncommitted changes. */
  changes: Change[];
  /** Everything since the branch left its base (the Changes view's "All changes"), or null. */
  branchChanges?: BranchChanges | null;
  /** The chat's own session id, to tell its own ownership from another session's, and to read its agents and tasks. */
  chatId?: string | null;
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
  /** Hides the panel. Only the full view shows its own Hide button (it covers the header's panel button); otherwise the header's does it. */
  onHide: () => void;
  /** "Ask Claude about this": the quote goes into the composer. */
  onQuote: (text: string) => void;
  /** The Preview tab's "Open Setup". */
  onOpenSetup?: () => void;
  /** The pinned plan / commit approval for the item on screen, or null. */
  approval?: ReactNode;
  /** A chat without a folder: only Subagents. */
  folderless?: boolean;
  bare?: boolean;
}) {
  const panel = useReviewPanel();
  const current = currentDir ? normDir(currentDir) : null;
  const currentTask = tasks.find((t) => normDir(t.dir) === current) ?? tasks[tasks.length - 1];
  const hasTask = tasks.length > 0 && !folderless;
  const expanded = panel.size !== 'compact';
  const item = expanded ? panel.item : null;
  const bgQuery = useChatBackground(chatId ?? null, !folderless);
  const background = bgQuery.data?.tasks ?? [];
  const devState = useChatLive(chatId ?? '').dev?.state;
  // The Changes row counts the whole branch when the panel lists it.
  const stat = branchChanges?.diffStat ?? currentTask?.diffStat ?? fallbackStat;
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
  // Wide mode: the expanded panel is at least 720px wide and on the Overview: the task block and rows go left, the task's
  // current document beside them.
  const side =
    expanded && !bare && !item && hasTask && bodyWidth >= 720 ? sideDocument(currentTask) : null;

  const overview = (
    <OverviewList
      folderless={folderless}
      hasTask={hasTask}
      taskBlock={
        currentTask && hasTask ? (
          <TaskBlock
            task={currentTask}
            chatId={chatId}
            agents={agents}
            waiting={waiting}
            busy={busy}
            pr={pr}
            follow={prFollowup}
            onAddress={onAddressPr}
            ended={prEnded}
          />
        ) : null
      }
      stat={stat}
      previewRunning={devState === undefined ? null : devState === 'running'}
      agents={agents}
      background={background}
      docs={currentTask && hasTask && !currentTask.legacy ? overviewDocs(currentTask) : []}
      attention={panel.attention}
      onOpen={(it) => reviewPanel.open(it)}
    />
  );

  const closeSelected = () => item && reviewPanel.closeTab(itemKey(item));
  // The selected tab's view.
  const view = (it: PanelItem) => {
    if (it.kind === 'preview')
      return chatId ? (
        <div className="min-h-0 flex-1 overflow-y-auto p-3">
          <PreviewPane chatId={chatId} phone={bare} onOpenSetup={onOpenSetup} />
        </div>
      ) : null;
    return (
      <ReviewViewer
        item={it}
        changes={changes}
        branchChanges={branchChanges}
        version={version}
        onQuote={onQuote}
        chatId={chatId ?? undefined}
        onClose={closeSelected}
      />
    );
  };

  const ib = cn('shrink-0', bare ? 'size-11' : 'size-8');
  const pill = panel.pill ? (
    <Button
      variant="secondary"
      size="xs"
      className={cn('shrink-0', bare && 'min-h-11')}
      onClick={() => reviewPanel.openPill()}
    >
      {panel.pill.label}: view
    </Button>
  ) : null;
  const hideButton = (
    <Button
      variant="ghost"
      size="icon"
      className={ib}
      aria-label="Hide panel"
      title="Hide panel"
      onClick={onHide}
    >
      <XIcon />
    </Button>
  );

  return (
    <div
      {...(expanded
        ? {
            'data-review-panel': '',
            onPointerDownCapture: () => reviewPanel.touch(),
            onKeyDownCapture: () => reviewPanel.touch(),
          }
        : {})}
      className={cn(
        'flex min-h-0 w-full flex-col overflow-hidden bg-card text-sm',
        expanded ? 'h-full' : 'max-h-full',
        !bare &&
          (expanded
            ? 'border-l shadow-xl motion-safe:animate-in motion-safe:slide-in-from-right-6 motion-safe:duration-200'
            : 'rounded-2xl border shadow-xl'),
      )}
    >
      {bare ? (
        <div className="flex min-h-11 shrink-0 items-center gap-2 border-b px-2">
          {item ? (
            <>
              <Button
                variant="ghost"
                size="sm"
                className="min-h-11"
                onClick={() => reviewPanel.back()}
              >
                <ArrowLeftIcon />
                Back
              </Button>
              <h3 className="min-w-0 flex-1 truncate font-mono text-xs font-semibold">
                {tabTitle(item, agents, background)}
              </h3>
            </>
          ) : (
            <h3 className="flex-1 px-1 text-sm font-semibold">Overview</h3>
          )}
          {pill}
        </div>
      ) : expanded ? (
        <TabStrip
          tabs={panel.tabs}
          selected={panel.selected}
          titleOf={(t) => tabTitle(t, agents, background)}
          onSelect={(k) => reviewPanel.select(k)}
          onClose={(k) => reviewPanel.closeTab(k)}
          full={panel.size === 'full'}
          onToggleFull={() => reviewPanel.setSize(panel.size === 'full' ? 'expanded' : 'full')}
          pill={pill}
          trailing={panel.size === 'full' ? hideButton : undefined}
        />
      ) : (
        <div className="flex shrink-0 items-center border-b pr-1 pl-3">
          <h3 className="flex-1 text-sm font-semibold">Overview</h3>
          <Button
            variant="ghost"
            size="icon"
            className={ib}
            aria-label="Expand the panel"
            title="Expand the panel"
            onClick={() => reviewPanel.setSize('expanded')}
          >
            <Maximize2Icon />
          </Button>
        </div>
      )}
      <div ref={body} className="relative flex min-h-0 flex-1 flex-col">
        <div
          key={item ? itemKey(item) : OVERVIEW}
          className="panel-fade-in flex min-h-0 flex-1 flex-col"
        >
          {item && (expanded || bare) ? (
            view(item)
          ) : side ? (
            <div className="flex min-h-0 flex-1">
              <div className="min-h-0 w-[340px] shrink-0 overflow-y-auto border-r p-2">
                {overview}
              </div>
              <div className="flex min-h-0 min-w-0 flex-1 flex-col">
                <ReviewViewer
                  item={side.item}
                  changes={changes}
                  branchChanges={branchChanges}
                  version={side.version}
                  onQuote={onQuote}
                />
              </div>
            </div>
          ) : (
            <div className="min-h-0 flex-1 overflow-y-auto p-2">{overview}</div>
          )}
        </div>
      </div>
      {approval}
    </div>
  );
}
