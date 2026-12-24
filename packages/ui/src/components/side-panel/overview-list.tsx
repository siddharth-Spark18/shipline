import { useEffect, useState, type ReactNode } from 'react';
import {
  BotIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CircleXIcon,
  FileDiffIcon,
  FileTextIcon,
  FolderTreeIcon,
  LayoutTemplateIcon,
  ListChecksIcon,
  MonitorPlayIcon,
  SquareIcon,
  TerminalIcon,
} from 'lucide-react';
import { cn } from '@/lib/cn';
import { agentName } from '@/lib/flow';
import { DiffCounts } from '@/components/changes-view';
import { panelSections, usePanelSections, type PanelSection } from '@/lib/panel-sections';
import { itemKey, type PanelItem } from '@/lib/review-panel';
import type { AgentState, BackgroundState, BackgroundTask, ChatAgent, DiffStat } from '@/lib/types';
import { toMs } from '@/pages/chat/timeline';
import { formatDuration } from '@/lib/format';

/** Rows of a headed section shown before "Show all". */
const SECTION_ROWS = 5;

/** One document row of the Documents section (the task's workflow documents). */
export interface OverviewDoc {
  name: string;
  /** The path the document opens by. */
  path: string;
  /** What the row opens when it isn't the document itself (the test cases have their own view). */
  item?: PanelItem;
  /** The step chip (Understand, Plan, Verify), or null. */
  chip: string | null;
  /** Where it lives in the repo (the plan and wireframes), or null. */
  repoPath: string | null;
  /** "updated 2 min ago", or "not written yet". */
  updated: string;
  /** Written: only a written document can be opened. */
  written: boolean;
}

/** Re-renders every second while `on`, so a running item's elapsed time moves. */
export function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}

const AGENT_STATE: Record<AgentState, string> = {
  running: 'running',
  finished: 'finished',
  failed: 'failed',
  stopped: 'stopped',
};

/** "failed (exit 3)", "completed", "unknown": a background task's state as words. */
export function backgroundStateLabel(t: Pick<BackgroundTask, 'state' | 'exitCode'>): string {
  if (t.state === 'failed') return t.exitCode === null ? 'failed' : `failed (exit ${t.exitCode})`;
  return t.state;
}

/** What a background row calls the task: its description, else the first line of its command. */
export function backgroundTitle(t: Pick<BackgroundTask, 'description' | 'command'>): string {
  const first = t.command.split('\n')[0].trim();
  return t.description.trim() || first || 'Background command';
}

/** An agent that isn't finished but has been quiet this long is shown as stopped. */
const STALE_AGENT_MS = 24 * 3600 * 1000;

/**
 * The state an agent is shown in. The server's `running` (the chat's claude process lives) stands, so background subagents keep
 * running after the turn ends; the one added rule is that a running agent with no activity for more than 24 hours is stopped.
 */
export function agentState(a: ChatAgent, now: number): AgentState {
  if (a.state !== 'running') return a.state;
  const last = a.lastActivityAt ? toMs(a.lastActivityAt) : NaN;
  return !Number.isNaN(last) && now - last > STALE_AGENT_MS ? 'stopped' : 'running';
}

export function agentElapsed(a: ChatAgent, now: number): string | null {
  const start = a.startedAt ? toMs(a.startedAt) : NaN;
  const end =
    agentState(a, now) === 'running' ? now : a.lastActivityAt ? toMs(a.lastActivityAt) : NaN;
  return Number.isNaN(start) || Number.isNaN(end) ? null : formatDuration(end - start);
}

export function backgroundElapsed(t: BackgroundTask, now: number): string | null {
  const start = t.startedAt ? toMs(t.startedAt) : NaN;
  const end = t.state === 'running' ? now : t.endedAt ? toMs(t.endedAt) : NaN;
  return Number.isNaN(start) || Number.isNaN(end) ? null : formatDuration(end - start);
}

/** The small state mark of an agent or a background task. */
export function StateMark({ state }: { state: AgentState | BackgroundState }) {
  if (state === 'running')
    return (
      <span
        className="size-1.5 shrink-0 animate-pulse rounded-full bg-primary motion-reduce:animate-none"
        aria-hidden
      />
    );
  if (state === 'finished' || state === 'completed')
    return <CheckIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />;
  if (state === 'failed')
    return <CircleXIcon className="size-3.5 shrink-0 text-notice-blocked" aria-hidden />;
  return <SquareIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden />;
}

function Dot() {
  return (
    <span
      className="size-2 shrink-0 rounded-full bg-primary"
      role="img"
      aria-label="Needs a look"
    />
  );
}

/** One row: an icon, its text, a right side, and a dot when it needs attention. Opens its tab. */
function Row({
  icon,
  children,
  right,
  attention,
  onClick,
  title,
}: {
  icon: ReactNode;
  children: ReactNode;
  right?: ReactNode;
  attention?: boolean;
  onClick: () => void;
  title?: string;
}) {
  return (
    <button
      type="button"
      title={title}
      onClick={onClick}
      className="flex min-h-9 w-full items-start gap-2.5 rounded-md px-2 py-1.5 text-left text-[13px] hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:min-h-11"
    >
      <span className="flex h-5 w-4 shrink-0 items-center justify-center text-muted-foreground">
        {icon}
      </span>
      <span className="min-w-0 flex-1">{children}</span>
      {attention && (
        <span className="flex h-5 items-center">
          <Dot />
        </span>
      )}
      {right !== undefined && right !== null && (
        <span className="flex h-5 shrink-0 items-center text-xs text-muted-foreground tabular-nums">
          {right}
        </span>
      )}
      <span className="flex h-5 items-center">
        <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground/60" aria-hidden />
      </span>
    </button>
  );
}

/**
 * A list that folds: "Subagents 3", "2 running" on the right, and a dot while folded when a row needs a look. Opening one folds
 * the others (lib/panel-sections.ts). Open, it shows the first five rows, then "Show all n".
 */
function Section({
  id,
  title,
  count,
  running = 0,
  attention = false,
  hideEmpty = false,
  children,
}: {
  id: PanelSection;
  title: string;
  count: number;
  running?: number;
  /** A row of the list needs a look. */
  attention?: boolean;
  /** Leave the section out at zero. */
  hideEmpty?: boolean;
  children: (limit: number) => ReactNode;
}) {
  const [all, setAll] = useState(false);
  const open = usePanelSections().section === id;
  const listId = `panel-section-${id}`;
  if (hideEmpty && count === 0) return null;
  return (
    <section aria-label={`${title} (${count})`} className="flex flex-col">
      <h3>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          onClick={() => {
            setAll(false);
            panelSections.toggle(id);
          }}
          className="flex min-h-9 w-full items-center gap-2 rounded-md px-2 text-left text-xs font-semibold hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:min-h-11"
        >
          {title}
          <span className="rounded-full bg-secondary px-1.5 text-[11px] leading-4 font-medium text-secondary-foreground">
            {count}
          </span>
          <span className="flex-1" />
          {attention && !open && <Dot />}
          {running > 0 && (
            <span className="text-xs font-normal text-muted-foreground">{running} running</span>
          )}
          <ChevronDownIcon
            className={cn(
              'size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none',
              open && 'rotate-180',
            )}
            aria-hidden
          />
        </button>
      </h3>
      {open && (
        <div id={listId} className="flex flex-col pb-1">
          {count > 0 && children(all ? count : SECTION_ROWS)}
          {count > SECTION_ROWS && !all && id !== 'docs' && (
            <button
              type="button"
              className="min-h-8 w-fit rounded-md px-2 text-left text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline max-md:min-h-11"
              onClick={() => setAll(true)}
            >
              Show all {count}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

/**
 * The panel's Overview: the task block (when the chat has a task), the Changes, Files and Preview rows, then the Subagents,
 * Background tasks and Documents lists with their counts, folded at first and one open at a time. Every row opens its tab. A chat without a folder shows only
 * Subagents; a plain chat has no task block or Documents.
 */
export function OverviewList({
  folderless,
  hasTask,
  taskBlock,
  stat,
  previewRunning,
  agents,
  background,
  docs,
  attention,
  onOpen,
}: {
  folderless: boolean;
  hasTask: boolean;
  /** The task block (title, steps, usage), shown first: the chat page builds it, since it needs the task's data. */
  taskBlock?: ReactNode;
  stat: DiffStat | null;
  /** The dev server runs / doesn't (null: not known yet). */
  previewRunning: boolean | null;
  agents: ChatAgent[];
  background: BackgroundTask[];
  docs: OverviewDoc[];
  /** Keys of auto-opened items you haven't looked at. */
  attention: string[];
  onOpen: (item: PanelItem) => void;
}) {
  const now = useNow(
    agents.some((a) => a.state === 'running') || background.some((t) => t.state === 'running'),
  );
  const shown = agents.map((a) => ({ ...a, state: agentState(a, now) }));
  const runningAgents = shown.filter((a) => a.state === 'running').length;
  const runningTasks = background.filter((t) => t.state === 'running').length;
  const flagged = (item: PanelItem) => attention.includes(itemKey(item));
  // Newest first, running ones above the rest (the server lists them oldest first).
  const ordered = [
    ...shown.filter((a) => a.state === 'running').reverse(),
    ...shown.filter((a) => a.state !== 'running').reverse(),
  ];

  return (
    <div className="flex flex-col gap-0.5">
      {!folderless && taskBlock}
      {!folderless && (
        <div className="flex flex-col">
          <Row
            icon={<FileDiffIcon className="size-4" />}
            right={stat ? <DiffCounts stat={stat} /> : null}
            attention={flagged({ kind: 'changes' })}
            onClick={() => onOpen({ kind: 'changes' })}
          >
            Changes
          </Row>
          <Row
            icon={<FolderTreeIcon className="size-4" />}
            onClick={() => onOpen({ kind: 'files' })}
          >
            Files
          </Row>
          <Row
            icon={<MonitorPlayIcon className="size-4" />}
            right={
              previewRunning === null ? null : (
                <span className="flex items-center gap-1.5">
                  <span
                    aria-hidden
                    className={cn(
                      'size-1.5 rounded-full',
                      previewRunning ? 'bg-stage-done' : 'bg-muted-foreground/50',
                    )}
                  />
                  {previewRunning ? 'Running' : 'Stopped'}
                </span>
              )
            }
            attention={flagged({ kind: 'preview' })}
            onClick={() => onOpen({ kind: 'preview' })}
          >
            Preview
          </Row>
        </div>
      )}

      <Section
        id="agents"
        title="Subagents"
        count={agents.length}
        running={runningAgents}
        attention={agents.some((a) => flagged({ kind: 'agent', agentId: a.agentId }))}
        hideEmpty
      >
        {(limit) =>
          ordered.slice(0, limit).map((a) => {
            const elapsed = agentElapsed(a, now);
            return (
              <Row
                key={a.agentId}
                icon={<BotIcon className="size-4" />}
                right={[AGENT_STATE[a.state], elapsed].filter(Boolean).join(' · ')}
                attention={flagged({ kind: 'agent', agentId: a.agentId })}
                title={a.description}
                onClick={() => onOpen({ kind: 'agent', agentId: a.agentId })}
              >
                <span className="flex min-w-0 items-start gap-1.5">
                  <span className="flex h-5 items-center">
                    <StateMark state={a.state} />
                  </span>
                  <span className="line-clamp-2 min-w-0 flex-1 [overflow-wrap:anywhere]">
                    <span className="font-medium">{agentName(a.type)}</span>{' '}
                    <span className="text-muted-foreground">{a.description}</span>
                  </span>
                </span>
              </Row>
            );
          })
        }
      </Section>

      {!folderless && (
        <Section
          id="background"
          title="Background tasks"
          count={background.length}
          running={runningTasks}
          attention={background.some((t) => flagged({ kind: 'background', taskId: t.taskId }))}
          hideEmpty
        >
          {(limit) =>
            background.slice(0, limit).map((t) => {
              const elapsed = backgroundElapsed(t, now);
              return (
                <Row
                  key={t.taskId}
                  icon={<TerminalIcon className="size-4" />}
                  right={[backgroundStateLabel(t), elapsed].filter(Boolean).join(' · ')}
                  attention={flagged({ kind: 'background', taskId: t.taskId })}
                  title={t.command}
                  onClick={() => onOpen({ kind: 'background', taskId: t.taskId })}
                >
                  <span className="flex min-w-0 items-start gap-1.5">
                    <span className="flex h-5 items-center">
                      <StateMark state={t.state} />
                    </span>
                    <span
                      className={cn(
                        'line-clamp-2 min-w-0 flex-1 [overflow-wrap:anywhere]',
                        !t.description.trim() && 'font-mono text-xs',
                      )}
                    >
                      {backgroundTitle(t)}
                    </span>
                  </span>
                </Row>
              );
            })
          }
        </Section>
      )}

      {hasTask && !folderless && (
        <Section
          id="docs"
          title="Documents"
          count={docs.length}
          attention={docs.some((d) =>
            flagged(d.item ?? { kind: 'doc', path: d.path, name: d.name }),
          )}
        >
          {() =>
            docs.map((d) => {
              const item: PanelItem = d.item ?? { kind: 'doc', path: d.path, name: d.name };
              const Icon =
                d.item?.kind === 'cases'
                  ? ListChecksIcon
                  : d.name.endsWith('.html')
                    ? LayoutTemplateIcon
                    : FileTextIcon;
              const body = (
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span className="font-mono text-[13px] font-medium">{d.name}</span>
                    {d.chip && (
                      <span className="rounded-full bg-secondary px-2 text-[11.5px] text-secondary-foreground">
                        {d.chip}
                      </span>
                    )}
                  </span>
                  <span className="text-xs text-muted-foreground">{d.updated}</span>
                  {d.repoPath && (
                    <span className="font-mono text-xs [overflow-wrap:anywhere] text-muted-foreground">
                      {d.repoPath}
                    </span>
                  )}
                </span>
              );
              return d.written ? (
                <Row
                  key={d.path}
                  icon={<Icon className="size-4" />}
                  attention={flagged(item)}
                  onClick={() => onOpen(item)}
                >
                  {body}
                </Row>
              ) : (
                <div key={d.path} className="flex items-center gap-2.5 px-2 py-1.5">
                  <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                  {body}
                </div>
              );
            })
          }
        </Section>
      )}
    </div>
  );
}
