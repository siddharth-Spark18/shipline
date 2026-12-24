import { agentName } from '@/lib/flow';
import { useChatAgents } from '@/lib/queries';
import { AgentSteps } from '@/pages/chat/agent-steps';
import { Gone } from '@/components/side-panel/tab-strip';
import { StateMark, agentElapsed, agentState, useNow } from '@/components/side-panel/overview-list';

/**
 * The Subagent tab: a header (type, description, model, state, elapsed time), then the agent's steps at full height. It
 * is read-only and live: the `agents` SSE event refreshes the list and the steps while the agent runs.
 */
export function AgentView({
  chatId,
  agentId,
  onClose,
}: {
  chatId: string;
  agentId: string;
  onClose?: () => void;
}) {
  const query = useChatAgents(chatId);
  const agent = query.data?.agents.find((a) => a.agentId === agentId);
  const now = useNow(agent?.state === 'running');
  if (query.isPending) return <p className="p-4 text-sm text-muted-foreground">Loading...</p>;
  if (!agent) return <Gone onClose={onClose} />;
  const elapsed = agentElapsed(agent, now);
  const state = agentState(agent, now);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex shrink-0 flex-col gap-1 border-b px-3 py-2 text-sm">
        <div className="flex min-w-0 items-center gap-2">
          <StateMark state={state} />
          <h3 className="font-semibold">{agentName(agent.type)}</h3>
          <span className="text-xs text-muted-foreground" aria-live="off">
            {[state, elapsed].filter(Boolean).join(' · ')}
          </span>
        </div>
        {agent.description && <p className="text-[13px]">{agent.description}</p>}
        <p className="text-xs text-muted-foreground">
          {[
            agent.model,
            `${agent.steps} ${agent.steps === 1 ? 'step' : 'steps'}`,
            agent.background ? 'background' : null,
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <AgentSteps chatId={chatId} agentId={agentId} open full />
      </div>
    </div>
  );
}
