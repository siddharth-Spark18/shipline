import { useState } from 'react';
import { PlayIcon } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ApiError, api } from '@/lib/api';
import { queryKeys } from '@/lib/events';
import type { PromptEvent, QaCommandsInput } from '@/lib/types';
import { Countdown } from '@/pages/chat/permission-card';

/** The prompt's input, read defensively (it comes from the relay as JSON). */
export function parseQaCommands(input: unknown): QaCommandsInput {
  const r = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
  const list = Array.isArray(r.commands) ? r.commands : [];
  const commands = list.flatMap((c) => {
    const o = (typeof c === 'object' && c !== null ? c : {}) as Record<string, unknown>;
    return typeof o.command === 'string' ? [{ command: o.command, isNew: o.isNew === true }] : [];
  });
  return {
    taskTitle: typeof r.taskTitle === 'string' ? r.taskTitle : '',
    commands,
    hasPrevious: r.hasPrevious === true,
  };
}

// Control characters, line breaks and the characters that change the direction of text (or hide): shown as a visible code, so a
// command can't look different from what runs.
const HIDDEN =
  /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;

/** A command as it is shown: its hidden and direction-changing characters written as `\u202e`. */
export const visibleCommand = (command: string): string =>
  command.replace(HIDDEN, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

function CommandList({ items, label }: { items: QaCommandsInput['commands']; label: string }) {
  return (
    <ul aria-label={label} className="flex flex-col gap-1">
      {items.map((c) => (
        <li key={c.command} className="flex items-start gap-2 rounded bg-muted px-2 py-1.5">
          <code className="min-w-0 flex-1 font-mono text-[13px] whitespace-pre-wrap [overflow-wrap:anywhere]">
            {visibleCommand(c.command)}
          </code>
          {c.isNew && (
            <Badge variant="secondary" className="mt-0.5">
              New
            </Badge>
          )}
        </li>
      ))}
    </ul>
  );
}

/**
 * The "Run these test commands?" card: Claude called `request_test_run` before QA runs its command cases. It shows the whole
 * list (one row per command, wrapped, never cut) in a scroll area; on a repeat approval the new commands come first, marked
 * "New". Run them approves exactly this list (the server checks it again) and Not yet leaves the command cases not run. The same
 * on a paired phone. Each command is still checked against the guardrails when it runs.
 */
export function QaCommandsCard({
  prompt,
  counter,
}: {
  prompt: PromptEvent;
  counter: string | null;
}) {
  const queryClient = useQueryClient();
  const input = parseQaCommands(prompt.input);
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const fresh = input.commands.filter((c) => c.isNew);
  const known = input.commands.filter((c) => !c.isNew);
  const n = input.commands.length;

  const remove = () =>
    queryClient.setQueryData<PromptEvent[]>(queryKeys.prompts, (old = []) =>
      old.filter((p) => p.id !== prompt.id),
    );
  const send = async (action: 'approve' | 'decline') => {
    setPending(true);
    setProblem(null);
    try {
      const r = await api.answerQaCommands(prompt.id, action);
      if (r.result === 'changed') toast.info('The commands changed. Claude will ask again.');
      remove();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'not-found') {
        remove(); // answered elsewhere, or timed out
      } else {
        // The approval could not be written: the card stays open with the reason.
        setProblem(e instanceof Error ? e.message : 'Could not send the answer.');
      }
    } finally {
      setPending(false);
    }
  };

  return (
    <div data-qa-commands className="flex flex-col gap-2">
      <div className="flex items-center gap-2 text-sm font-medium">
        <PlayIcon className="size-4 shrink-0" aria-hidden />
        <span className="min-w-0 flex-1 truncate">Run these test commands?</span>
        {counter && <span className="text-xs font-normal text-muted-foreground">{counter}</span>}
        <Countdown expiresAt={prompt.expiresAt} outcome="Not yet" />
      </div>
      <p className="text-sm text-muted-foreground">
        {n} {n === 1 ? 'command' : 'commands'}, run on this Mac by QA. Each is still checked against
        the guardrails.
        {input.taskTitle && <> Task: {input.taskTitle}.</>}
      </p>
      <div
        role="region"
        aria-label="Test commands"
        tabIndex={0}
        data-qa-commands-list
        className="flex max-h-[40svh] flex-col gap-2 overflow-y-auto rounded-md border p-2 outline-none focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring"
      >
        {input.hasPrevious && fresh.length > 0 && (
          <>
            <p className="text-xs font-medium">{fresh.length} new since your last approval</p>
            <CommandList items={fresh} label="New commands" />
            {known.length > 0 && <p className="text-xs text-muted-foreground">Approved before</p>}
          </>
        )}
        {known.length > 0 && <CommandList items={known} label="Commands" />}
      </div>
      {problem && (
        <p role="alert" className="text-xs text-destructive">
          {problem}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          disabled={pending}
          onClick={() => void send('decline')}
        >
          Not yet
        </Button>
        <Button type="button" disabled={pending} onClick={() => void send('approve')}>
          Run them
        </Button>
      </div>
    </div>
  );
}
