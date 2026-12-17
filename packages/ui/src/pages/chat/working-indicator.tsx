import { useEffect, useRef, useState } from 'react';
import type { ChatAgent } from '@/lib/types';
import { toMs, type Item, type ToolItem } from '@/pages/chat/timeline';

const COMMAND_CHARS = 40;

const field = (input: unknown, ...keys: string[]): string => {
  if (typeof input !== 'object' || input === null) return '';
  for (const k of keys) {
    const v = (input as Record<string, unknown>)[k];
    if (typeof v === 'string' && v) return v;
  }
  return '';
};

/** What one running tool call is doing, as a short phrase ("Editing src/todo.js"). */
export function describeTool(tool: ToolItem): string {
  const path = field(tool.input, 'file_path', 'notebook_path');
  switch (tool.name) {
    case 'Bash':
      return `Running Bash: ${field(tool.input, 'command').split('\n')[0].slice(0, COMMAND_CHARS)}`;
    case 'Edit':
    case 'Write':
    case 'MultiEdit':
    case 'NotebookEdit':
      return path ? `Editing ${path}` : `Using ${tool.name}`;
    case 'Read':
      return path ? `Reading ${path}` : `Using ${tool.name}`;
    case 'Grep':
    case 'Glob':
      return 'Searching';
    case 'Task':
    case 'Agent':
      return 'Running an agent';
    default:
      return `Using ${tool.name}`;
  }
}

/** The running tool call of a group (the last one without a result that was not cancelled). */
export function runningTool(tools: ToolItem[]): ToolItem | undefined {
  for (let i = tools.length - 1; i >= 0; i--) {
    if (!tools[i].result && !tools[i].cancelled) return tools[i];
  }
  return undefined;
}

/** What Claude is doing right now, from this turn's items (those after the last user message). */
export function activityOf(items: Item[]): string {
  let streaming = false;
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.kind === 'user') break;
    if (it.kind === 'text' && it.streaming) streaming = true;
    const tool =
      it.kind === 'tool'
        ? it.result
          ? undefined
          : it
        : it.kind === 'activity'
          ? runningTool(it.tools)
          : undefined;
    if (tool) return describeTool(tool);
  }
  return streaming ? 'Writing' : 'Thinking';
}

/**
 * "Running 2 agents · qa-bug-hunter: Bash npm test": how many agents run and what the first of them is doing (its latest
 * tool call), or '' when none runs.
 */
export function agentsActivity(agents: ChatAgent[]): string {
  const running = agents.filter((a) => a.state === 'running');
  if (running.length === 0) return '';
  const head = `Running ${running.length === 1 ? '1 agent' : `${running.length} agents`}`;
  const doing = running.find((a) => a.current);
  if (!doing || !doing.current) return head;
  const { tool, summary } = doing.current;
  const what = summary ? `${tool} ${summary}` : tool;
  return `${head} · ${doing.type}: ${what}`.slice(0, 120);
}

/** `12s` under a minute, `1m 05s` after. */
export function formatElapsed(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 60) return `${s}s`;
  return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
}

function useElapsed(since: string | null): string | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const start = since ? toMs(since) : NaN;
  return Number.isNaN(start) ? null : formatElapsed((now - start) / 1000);
}

/** `value`, but changing at most every `ms` (a screen reader should not hear every tool call in a fast run). */
function useThrottled(value: string, ms: number): string {
  const [shown, setShown] = useState(value);
  const last = useRef(0);
  useEffect(() => {
    if (value === shown) return;
    const wait = Math.max(0, last.current + ms - Date.now());
    const t = setTimeout(() => {
      last.current = Date.now();
      setShown(value);
    }, wait);
    return () => clearTimeout(t);
  }, [value, shown, ms]);
  return shown;
}

/**
 * The last line of the message list while a turn runs: one muted, shimmering line with what Claude is doing and the
 * time since the turn started ("Editing src/todo.js · 42s", "Thinking · 42s"). Stop is the composer's round button
 * (Esc does the same). Only the activity is announced, not every second.
 */
export function WorkingIndicator({
  items,
  busySince,
  agents = [],
}: {
  items: Item[];
  busySince: string | null;
  /** The chat's agents: while any runs, the line says so instead of what Claude itself is doing. */
  agents?: ChatAgent[];
}) {
  const elapsed = useElapsed(busySince);
  const activity = agentsActivity(agents) || activityOf(items);
  const spoken = useThrottled(activity, 5000);
  return (
    <div className="flex min-w-0 items-center gap-2 py-1 text-[13px]">
      <span
        className="size-1.5 shrink-0 animate-pulse rounded-full bg-primary motion-reduce:animate-none"
        aria-hidden
      />
      <span role="status" aria-live="polite" className="sr-only">
        {spoken}
      </span>
      <span className="shimmer min-w-0 truncate" aria-hidden>
        {activity}
        {elapsed ? ` · ${elapsed}` : ''}
      </span>
    </div>
  );
}
