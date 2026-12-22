import { useEffect, useMemo, useState } from 'react';
import { ChevronRightIcon, WrenchIcon } from 'lucide-react';
import { cn } from '@/lib/cn';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Markdown } from '@/components/markdown';
import { api } from '@/lib/api';
import { useAgentSteps } from '@/lib/queries';
import type { AgentStep } from '@/lib/types';
import { inputSummary } from '@/pages/chat/timeline';

const INPUT_MAX = 4000;

function pretty(v: unknown): string {
  if (typeof v === 'string') return v;
  try {
    return JSON.stringify(v, null, 2) ?? '';
  } catch {
    return String(v);
  }
}

const clip = (s: string) =>
  s.length > INPUT_MAX
    ? `${s.slice(0, INPUT_MAX)}\n... (${s.length - INPUT_MAX} more characters)`
    : s;

type ToolStep = Extract<AgentStep, { kind: 'tool' }>;

/**
 * One tool call of an agent, like a tool call in the main chat: name and one-line summary, then the input and the
 * result. The result comes cut to 20 lines; "Show all" asks for the rest.
 */
function ToolStepRow({
  step,
  chatId,
  agentId,
}: {
  step: ToolStep;
  chatId: string;
  agentId: string;
}) {
  const [full, setFull] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const summary = inputSummary(step.tool, step.input);
  const result = full ?? step.result;
  const showAll = async () => {
    setLoading(true);
    setFailed(false);
    try {
      const r = await api.chatAgentStep(chatId, agentId, step.index);
      if (r.step.kind === 'tool') setFull(r.step.result ?? '');
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  };
  return (
    <Collapsible className="group rounded-md">
      <CollapsibleTrigger className="flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1 text-left text-[13px] hover:bg-muted/50">
        <ChevronRightIcon
          className="size-3.5 shrink-0 transition-transform group-data-[state=open]:rotate-90"
          aria-hidden
        />
        <WrenchIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <span className="font-medium">{step.tool}</span>
        <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">
          {summary}
        </span>
        {step.isError && (
          <Badge variant="outline" className="border-notice-blocked/40 text-notice-blocked">
            Error
          </Badge>
        )}
        {step.result === undefined && <Badge variant="outline">No result</Badge>}
      </CollapsibleTrigger>
      <CollapsibleContent className="flex flex-col gap-2 px-2 py-2">
        <div>
          <p className="mb-1 text-xs font-medium text-muted-foreground">Input</p>
          <pre
            tabIndex={0}
            aria-label="Step input"
            className="max-h-60 overflow-auto rounded bg-muted p-2 font-mono text-xs whitespace-pre-wrap outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {clip(pretty(step.input))}
          </pre>
        </div>
        {result !== undefined && (
          <div>
            <p className="mb-1 text-xs font-medium text-muted-foreground">Result</p>
            <pre
              tabIndex={0}
              aria-label="Step result"
              className="max-h-96 overflow-auto rounded bg-muted p-2 font-mono text-xs whitespace-pre-wrap outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {result || '(empty)'}
            </pre>
            {step.truncated && full === null && (
              <div className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
                <span>Showing the first 20 of {step.lineCount ?? 'more'} lines.</span>
                <Button
                  variant="outline"
                  size="xs"
                  disabled={loading}
                  onClick={() => void showAll()}
                >
                  {loading ? 'Loading...' : 'Show all'}
                </Button>
                {failed && <span role="alert">Could not load the rest.</span>}
              </div>
            )}
          </div>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}

/**
 * An agent's steps, newest page first (the last 200), "Show earlier steps" for the rest: its prompt (collapsed), each
 * tool call with its input and result, and the agent's own text. Read from Claude Code's files when the row is open;
 * the `agents` event refreshes the latest page while the agent runs. Shared by the chat card and the Agents tab.
 */
export function AgentSteps({
  chatId,
  agentId,
  open,
  full = false,
}: {
  chatId: string;
  agentId: string;
  /** Read the steps only once the row is opened. */
  open: boolean;
  /** The Subagent tab: the steps at full height, with no indent rail. */
  full?: boolean;
}) {
  const query = useAgentSteps(chatId, agentId, open);
  const page = query.data;
  const [earlier, setEarlier] = useState<AgentStep[]>([]);
  const [hasEarlier, setHasEarlier] = useState<boolean | null>(null);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [earlierError, setEarlierError] = useState(false);

  // Steps older than the page's first one, added by "Show earlier steps"; the page refetches as the agent runs.
  const steps = useMemo(() => {
    const byIndex = new Map<number, AgentStep>();
    for (const s of earlier) byIndex.set(s.index, s);
    for (const s of page?.steps ?? []) byIndex.set(s.index, s);
    return [...byIndex.values()].sort((a, b) => a.index - b.index);
  }, [earlier, page]);
  useEffect(() => {
    setEarlier([]);
    setHasEarlier(null);
  }, [agentId]);
  const first = steps[0]?.index ?? 0;
  const more = hasEarlier ?? page?.hasEarlier ?? false;

  const showEarlier = async () => {
    setLoadingEarlier(true);
    setEarlierError(false);
    try {
      const r = await api.chatAgentSteps(chatId, agentId, first);
      setEarlier((prev) => [...r.steps, ...prev]);
      setHasEarlier(r.hasEarlier);
    } catch {
      setEarlierError(true);
    } finally {
      setLoadingEarlier(false);
    }
  };

  if (!open) return null;
  if (query.isPending)
    return <p className="px-2 py-1 text-xs text-muted-foreground">Loading steps...</p>;
  if (query.isError || !page || !page.available)
    return <p className="px-2 py-1 text-xs text-muted-foreground">Steps unavailable.</p>;
  return (
    <div className={cn('flex flex-col gap-0.5', full ? 'p-2' : 'border-l pl-2')}>
      {page.prompt && (
        <Collapsible className="group">
          <CollapsibleTrigger className="flex w-full items-center gap-2 rounded-md px-2 py-1 text-left text-xs text-muted-foreground hover:bg-muted/50">
            <ChevronRightIcon
              className="size-3.5 shrink-0 transition-transform group-data-[state=open]:rotate-90"
              aria-hidden
            />
            Prompt
          </CollapsibleTrigger>
          <CollapsibleContent className="px-2 py-1">
            <pre
              tabIndex={0}
              aria-label="Agent prompt"
              className="max-h-60 overflow-auto rounded bg-muted p-2 font-mono text-xs whitespace-pre-wrap outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {clip(page.prompt)}
            </pre>
          </CollapsibleContent>
        </Collapsible>
      )}
      {more && (
        <div className="flex items-center gap-2 px-2 py-1">
          <Button
            variant="outline"
            size="xs"
            disabled={loadingEarlier}
            onClick={() => void showEarlier()}
          >
            {loadingEarlier ? 'Loading...' : 'Show earlier steps'}
          </Button>
          {earlierError && (
            <span role="alert" className="text-xs text-muted-foreground">
              Could not load them.
            </span>
          )}
        </div>
      )}
      {steps.length === 0 && (
        <p className="px-2 py-1 text-xs text-muted-foreground">No steps yet.</p>
      )}
      {steps.map((s) =>
        s.kind === 'text' ? (
          <div key={s.index} className="px-2 py-1 text-[13px]">
            <Markdown>{s.text}</Markdown>
          </div>
        ) : (
          <ToolStepRow key={s.index} step={s} chatId={chatId} agentId={agentId} />
        ),
      )}
    </div>
  );
}
