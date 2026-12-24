import { useState, type ReactNode } from 'react';
import {
  BotIcon,
  BrainIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  TriangleAlertIcon,
  WrenchIcon,
} from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Skeleton } from '@/components/ui/skeleton';
import { Markdown } from '@/components/markdown';
import { agentName } from '@/lib/flow';
import { useSubagentTranscript } from '@/lib/queries';
import { STOP_LABEL, stopKind } from '@/lib/stops';
import { fmtCost, fmtTokens, totalTokens } from '@/lib/usage';
import type { UsageEntry } from '@/lib/types';

type SubagentEntry = Extract<UsageEntry, { type: 'subagent' }>;

/** Long text starts cut and opens on a button, so one big message doesn't push the rest away. */
function Text({ text, className = '' }: { text: string; className?: string }) {
  const [full, setFull] = useState(false);
  const LIMIT = 800;
  const long = text.length > LIMIT;
  return (
    <div className={`flex flex-col items-start gap-1 ${className}`}>
      <p className="break-words whitespace-pre-wrap">
        {long && !full ? `${text.slice(0, LIMIT)}…` : text}
      </p>
      {long && (
        <button
          type="button"
          className="min-h-6 text-xs underline underline-offset-2 max-md:min-h-11"
          onClick={() => setFull((f) => !f)}
        >
          {full ? 'Show less' : `Show all ${text.length} characters`}
        </button>
      )}
    </div>
  );
}

/** A collapsed part (thinking, a tool result) with its summary always visible. */
function Fold({
  summary,
  children,
  icon,
}: {
  summary: ReactNode;
  children?: ReactNode;
  icon?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  if (children === undefined)
    return (
      <p className="flex min-h-6 items-center gap-1 text-xs text-muted-foreground">
        {icon}
        {summary}
      </p>
    );
  return (
    <div className="flex flex-col gap-1">
      <button
        type="button"
        aria-expanded={open}
        className="flex min-h-6 items-center gap-1 text-left text-xs text-muted-foreground max-md:min-h-11"
        onClick={() => setOpen((o) => !o)}
      >
        {open ? (
          <ChevronDownIcon className="size-3.5 shrink-0" aria-hidden />
        ) : (
          <ChevronRightIcon className="size-3.5 shrink-0" aria-hidden />
        )}
        {icon}
        {summary}
      </button>
      {open && <div className="pl-5 text-xs">{children}</div>}
    </div>
  );
}

/** A subagent run: its block shows the totals; its own entries load only when it is opened. Nested runs work the same way. */
function SubagentBlock({ entry, repoId }: { entry: SubagentEntry; repoId: string }) {
  const [open, setOpen] = useState(false);
  const run = useSubagentTranscript(repoId, entry.sessionId, entry.agentId, open);
  const t = entry.totals;
  return (
    <div className="flex flex-col gap-1 rounded-lg border bg-muted/30 p-2">
      <button
        type="button"
        aria-expanded={open}
        className="flex min-h-6 flex-wrap items-center gap-x-2 gap-y-0.5 text-left text-sm max-md:min-h-11"
        onClick={() => setOpen((o) => !o)}
      >
        {open ? (
          <ChevronDownIcon className="size-4 shrink-0" aria-hidden />
        ) : (
          <ChevronRightIcon className="size-4 shrink-0" aria-hidden />
        )}
        <BotIcon className="size-4 shrink-0" aria-hidden />
        <b className="font-medium">{agentName(entry.agentType)}</b>
        {entry.description && <span className="min-w-0 break-words">{entry.description}</span>}
        <span className="text-xs text-muted-foreground tabular-nums">
          {fmtTokens(totalTokens(t))} tokens · {fmtCost(t.costUsd)} · {t.requests} requests ·{' '}
          {entry.toolCalls} tool calls
        </span>
      </button>
      {open && (
        <div className="flex flex-col gap-2 border-l pl-3">
          {run.isPending && <Skeleton className="h-16 rounded-md" aria-label="Loading the run" />}
          {run.error && (
            <Alert variant="destructive">
              <AlertDescription>Could not load the run: {run.error.message}</AlertDescription>
            </Alert>
          )}
          {run.data && <Transcript entries={run.data.entries} repoId={repoId} />}
        </div>
      )}
    </div>
  );
}

/** One entry. `repoId` is the project of the transcript (a subagent block loads its run through it). */
function Entry({ entry, repoId }: { entry: UsageEntry; repoId: string }) {
  switch (entry.type) {
    case 'note':
      return <p className="text-xs text-muted-foreground italic">{entry.text}</p>;
    case 'user':
      return (
        <div className="flex flex-col gap-0.5 rounded-lg bg-secondary px-3 py-2 text-sm">
          <b className="text-xs font-medium text-muted-foreground">User</b>
          <Text text={entry.text} />
        </div>
      );
    case 'text':
      return <Markdown className="text-sm">{entry.text}</Markdown>;
    case 'thinking':
      return (
        <Fold
          icon={<BrainIcon className="size-3.5 shrink-0" aria-hidden />}
          summary={`Thinking, about ${fmtTokens(entry.tokens)} tokens${entry.text === null ? ' (the text is not in the file)' : ''}`}
        >
          {entry.text === null ? undefined : <Text text={entry.text} />}
        </Fold>
      );
    case 'tool_use':
      return (
        <p className="flex items-start gap-1.5 font-mono text-xs break-all">
          <WrenchIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          {entry.input}
        </p>
      );
    case 'tool_result': {
      // A call stopped on purpose (a guardrail, a card nobody answered, a decline, a shutdown) is muted; only an error is red.
      const stop = stopKind(entry);
      return (
        <Fold
          summary={
            <>
              Result, about {fmtTokens(entry.estTokens)} tokens
              {stop && (
                <span className="inline-flex items-center gap-1 text-muted-foreground">
                  {STOP_LABEL[stop]}
                </span>
              )}
              {entry.isError && !stop && (
                <span className="inline-flex items-center gap-1 font-medium text-destructive">
                  <TriangleAlertIcon className="size-3.5" aria-hidden /> Error
                </span>
              )}
            </>
          }
        >
          <pre className="max-h-64 overflow-auto rounded-md bg-muted p-2 font-mono text-xs break-words whitespace-pre-wrap">
            {entry.text || '(empty)'}
          </pre>
        </Fold>
      );
    }
    case 'request':
      return (
        <p className="flex flex-wrap gap-x-3 gap-y-0.5 border-t pt-2 text-xs text-muted-foreground tabular-nums">
          <b className="font-medium text-foreground">{entry.model || 'unknown model'}</b>
          <span>in {fmtTokens(entry.input)}</span>
          <span>out {fmtTokens(entry.output)}</span>
          <span>cache read {fmtTokens(entry.cacheRead)}</span>
          <span>cache write {fmtTokens(entry.cacheWrite)}</span>
          <span>{fmtCost(entry.costUsd)}</span>
        </p>
      );
    case 'subagent':
      return <SubagentBlock entry={entry} repoId={repoId} />;
  }
}

/** A list of transcript entries (a step's section, a session or a subagent run). */
export function Transcript({ entries, repoId }: { entries: UsageEntry[]; repoId: string }) {
  if (entries.length === 0) return null;
  return (
    <div className="flex flex-col gap-2">
      {entries.map((e, i) => (
        <Entry key={i} entry={e} repoId={repoId} />
      ))}
    </div>
  );
}
