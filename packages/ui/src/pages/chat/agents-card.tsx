import { useEffect, useState } from 'react';
import { cn } from 'cn';
import { CheckIcon, ChevronRightIcon, CircleXIcon, SquareIcon } from 'lucide-react';
import type { AgentState, ChatAgent } from '@/lib/types';
import { AgentSteps } from '@/pages/chat/agent-steps';
import { toMs, type AgentsItem, type ToolItem } from '@/pages/chat/timeline';
import { formatElapsed } from '@/pages/chat/working-indicator';

const STATE_LABEL: Record<AgentState, string> = {
  running: 'running',
  finished: 'finished',
  failed: 'failed',
  stopped: 'stopped',
};

/** What a row shows: an agent from Claude Code's files, or (no files yet) what the Task/Agent call itself says. */
export interface AgentRowData {
  key: string;
  agentId: string | null;
  type: string;
  description: string;
  state: AgentState;
  /** Its latest tool call ("Bash: npm test"), while it runs. */
  current: string;
  steps: number | null;
  startedAt: string | null;
  lastActivityAt: string | null;
  /** No transcript is known: "Steps unavailable", not expandable. */
  unavailable: boolean;
}

const asRec = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {};

/** The type and description a Task/Agent call carries (a history entry's input is the string "Agent: <description>"). */
function callDetails(call: ToolItem): { type: string; description: string } {
  if (typeof call.input === 'string') {
    const m = /^\w+:\s*(.*)$/s.exec(call.input);
    return { type: 'agent', description: (m ? m[1] : call.input).trim() };
  }
  const i = asRec(call.input);
  const type = typeof i.subagent_type === 'string' && i.subagent_type ? i.subagent_type : 'agent';
  const description = typeof i.description === 'string' ? i.description : '';
  return { type, description };
}

const fromAgent = (a: ChatAgent): AgentRowData => ({
  key: a.agentId,
  agentId: a.agentId,
  type: a.type,
  description: a.description,
  state: a.state,
  current: a.current
    ? a.current.summary
      ? `${a.current.tool}: ${a.current.summary}`
      : a.current.tool
    : '',
  steps: a.steps,
  startedAt: a.startedAt,
  lastActivityAt: a.lastActivityAt,
  unavailable: false,
});

function fromCall(call: ToolItem): AgentRowData {
  const { type, description } = callDetails(call);
  const state: AgentState =
    call.cancelled && !call.result
      ? 'stopped'
      : !call.result
        ? 'running'
        : call.result.isError
          ? 'failed'
          : 'finished';
  return {
    key: call.id,
    agentId: null,
    type,
    description,
    state,
    current: '',
    steps: null,
    startedAt: null,
    lastActivityAt: null,
    unavailable: true,
  };
}

/** The rows of a card: one per Task/Agent call of the turn, from the agent on disk when there is one. */
export function rowsOf(item: AgentsItem, agents: ChatAgent[]): AgentRowData[] {
  return item.calls.map((call) => {
    const agent = agents.find((a) => a.toolUseId === call.id);
    return agent ? fromAgent(agent) : fromCall(call);
  });
}

/** Re-renders every second while `on`, so a running agent's elapsed time moves. */
function useNow(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}

function StateIcon({ state }: { state: AgentState }) {
  if (state === 'running')
    return (
      <span
        className="size-1.5 shrink-0 animate-pulse rounded-full bg-primary motion-reduce:animate-none"
        aria-hidden
      />
    );
  if (state === 'finished')
    return <CheckIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />;
  if (state === 'failed')
    return <CircleXIcon className="size-3.5 shrink-0 text-notice-blocked" aria-hidden />;
  return <SquareIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden />;
}

/**
 * One agent: a button (aria-expanded) with its type, description, what it is doing now, its elapsed time, step count and
 * state; opened, it lists the agent's steps (agent-steps.tsx). Shared by the chat card and the Agents tab. The elapsed time
 * is not announced (aria-live off): the state is text in the row.
 */
export function AgentRow({ row, chatId }: { row: AgentRowData; chatId: string }) {
  const [open, setOpen] = useState(false);
  const running = row.state === 'running';
  const now = useNow(running);
  const start = row.startedAt ? toMs(row.startedAt) : NaN;
  const end = running ? now : row.lastActivityAt ? toMs(row.lastActivityAt) : NaN;
  const elapsed =
    Number.isNaN(start) || Number.isNaN(end) ? null : formatElapsed((end - start) / 1000);
  const meta = [
    elapsed,
    row.steps !== null ? `${row.steps} ${row.steps === 1 ? 'step' : 'steps'}` : null,
    STATE_LABEL[row.state],
  ].filter(Boolean);
  const body = (
    <>
      <span className="flex min-w-0 items-center gap-2">
        <StateIcon state={row.state} />
        <span className="font-medium">{row.type}</span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground">{row.description}</span>
      </span>
      <span className="flex min-w-0 items-center gap-2 pl-5.5 text-xs text-muted-foreground">
        <span className="min-w-0 flex-1 truncate font-mono" aria-live="off">
          {running && row.current ? row.current : row.unavailable ? 'Steps unavailable' : ''}
        </span>
        <span className="shrink-0 whitespace-nowrap" aria-live="off">
          {meta.join(' · ')}
        </span>
      </span>
    </>
  );
  if (row.unavailable || !row.agentId)
    return <div className="flex flex-col gap-0.5 rounded-md px-2 py-1.5 text-[13px]">{body}</div>;
  return (
    <div className="flex flex-col">
      <button
        type="button"
        aria-expanded={open}
        className="group flex min-h-9 w-full flex-col gap-0.5 rounded-md px-2 py-1.5 text-left text-[13px] hover:bg-muted/50"
        onClick={() => setOpen((o) => !o)}
      >
        <span className="flex min-w-0 items-center gap-1">
          <ChevronRightIcon
            className={cn('size-3.5 shrink-0 transition-transform', open && 'rotate-90')}
            aria-hidden
          />
          <span className="flex min-w-0 flex-1 flex-col gap-0.5">{body}</span>
        </span>
      </button>
      <AgentSteps chatId={chatId} agentId={row.agentId} open={open} />
    </div>
  );
}

/**
 * The agents a turn started, as one "Agents (n)" card where the first of them was started: a row per agent, live while
 * they run (the list arrives over SSE) and after, for the ones left running in the background.
 */
export function AgentsCard({
  item,
  agents,
  chatId,
  onOpenAgents,
}: {
  item: AgentsItem;
  agents: ChatAgent[];
  chatId: string;
  onOpenAgents?: () => void;
}) {
  const rows = rowsOf(item, agents);
  const running = rows.filter((r) => r.state === 'running').length;
  return (
    <section
      aria-label={`Agents (${rows.length})`}
      className="rounded-lg border bg-card/50 text-sm"
    >
      <div className="flex items-center gap-2 border-b px-3 py-1.5 text-xs text-muted-foreground">
        <h3 className="font-medium text-foreground">Agents ({rows.length})</h3>
        {running > 0 && <span>{running} running</span>}
        <span className="flex-1" />
        {onOpenAgents && (
          <button
            type="button"
            className="underline-offset-2 hover:text-foreground hover:underline"
            onClick={onOpenAgents}
          >
            Open in the panel
          </button>
        )}
      </div>
      <div className="flex flex-col p-1">
        {rows.map((r) => (
          <AgentRow key={r.key} row={r} chatId={chatId} />
        ))}
      </div>
    </section>
  );
}

/**
 * The right panel's Agents tab: every agent of the chat, running ones first (the server's order). Agents whose starting call
 * isn't in this chat's loaded messages (a terminal session's earlier turns, say) are listed under "Other agents".
 */
export function AgentsPane({
  agents,
  chatId,
  knownToolUseIds,
}: {
  agents: ChatAgent[];
  chatId: string;
  knownToolUseIds: ReadonlySet<string>;
}) {
  if (agents.length === 0)
    return <p className="text-xs text-muted-foreground">No agents in this chat.</p>;
  const mine = agents.filter((a) => a.toolUseId && knownToolUseIds.has(a.toolUseId));
  const other = agents.filter((a) => !(a.toolUseId && knownToolUseIds.has(a.toolUseId)));
  const list = (items: ChatAgent[]) => (
    <div className="flex flex-col">
      {items.map((a) => (
        <AgentRow key={a.agentId} row={fromAgent(a)} chatId={chatId} />
      ))}
    </div>
  );
  return (
    <div className="flex flex-col gap-3">
      {mine.length > 0 && list(mine)}
      {other.length > 0 && (
        <div className="flex flex-col gap-1">
          {mine.length > 0 && (
            <h3 className="px-2 text-xs font-medium text-muted-foreground">Other agents</h3>
          )}
          {list(other)}
        </div>
      )}
    </div>
  );
}
