import { useState } from 'react';
import { TerminalSquareIcon } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ApiError, api } from '@/lib/api';
import { queryKeys } from '@/lib/events';
import { isLocalBrowser } from '@/lib/queries';
import type { CommandsProposal, MachineCommands, PromptEvent } from '@/lib/types';
import { Countdown } from '@/pages/chat/permission-card';

export const COMMAND_FIELDS = [
  { key: 'test', label: 'Test' },
  { key: 'lint', label: 'Lint' },
  { key: 'build', label: 'Build' },
  { key: 'dev', label: 'Dev server' },
  { key: 'qa', label: 'QA' },
] as const;

type Key = (typeof COMMAND_FIELDS)[number]['key'];

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

/** The prompt's input, read defensively (it comes from the relay as JSON). */
export function parseProposal(input: unknown): CommandsProposal {
  const r = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
  const obj = (v: unknown) =>
    (typeof v === 'object' && v !== null ? v : {}) as Record<string, unknown>;
  const commands: Partial<MachineCommands> = {};
  const current = { test: '', lint: '', build: '', dev: '', qa: '' } as MachineCommands;
  for (const { key } of COMMAND_FIELDS) {
    const proposed = str(obj(r.commands)[key]);
    if (proposed) commands[key] = proposed;
    current[key] = str(obj(r.current)[key]);
  }
  return { reason: str(r.reason), commands, current };
}

/**
 * The "Commands for this project" card: Claude called `propose_commands` because a command is missing or can't work. One
 * editable field per proposed command, with what is saved now under it. Save stores them (Mac only) and Claude carries on;
 * Not now tells Claude to go on without. On a paired phone it only shows the commands.
 */
export function CommandsCard({ prompt, counter }: { prompt: PromptEvent; counter: string | null }) {
  const queryClient = useQueryClient();
  const proposal = parseProposal(prompt.input);
  const shown = COMMAND_FIELDS.filter((f) => proposal.commands[f.key] !== undefined);
  const [values, setValues] = useState<Record<Key, string>>(
    () =>
      Object.fromEntries(
        COMMAND_FIELDS.map((f) => [f.key, proposal.commands[f.key] ?? '']),
      ) as Record<Key, string>,
  );
  const [pending, setPending] = useState(false);
  const [problem, setProblem] = useState<{ field: string; message: string } | null>(null);
  const mac = isLocalBrowser();

  const remove = () =>
    queryClient.setQueryData<PromptEvent[]>(queryKeys.prompts, (old = []) =>
      old.filter((p) => p.id !== prompt.id),
    );
  const send = async (body: Parameters<typeof api.answerCommands>[1]) => {
    setPending(true);
    setProblem(null);
    try {
      await api.answerCommands(prompt.id, body);
      remove();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'not-found') {
        remove(); // answered elsewhere, or timed out
      } else if (e instanceof ApiError && e.code === 'bad-command') {
        const d = (e.details ?? {}) as { field?: unknown; message?: unknown };
        setProblem({
          field: typeof d.field === 'string' ? d.field : '',
          message: typeof d.message === 'string' ? d.message : e.message,
        });
      } else {
        toast.error(e instanceof Error ? e.message : 'Could not send the answer.');
      }
    } finally {
      setPending(false);
    }
  };
  const save = () => {
    const commands: Partial<MachineCommands> = {};
    for (const f of shown) if (values[f.key].trim()) commands[f.key] = values[f.key].trim();
    void send({ action: 'save', commands });
  };
  const canSave = shown.some((f) => values[f.key].trim() !== '');
  const idOf = (k: Key) => `commands-${prompt.id}-${k}`;

  return (
    <>
      <div className="flex items-center gap-2 text-sm font-medium">
        <TerminalSquareIcon className="size-4 shrink-0" aria-hidden />
        <span className="min-w-0 flex-1 truncate">Commands for this project</span>
        {counter && <span className="text-xs font-normal text-muted-foreground">{counter}</span>}
        <Countdown expiresAt={prompt.expiresAt} outcome="Not now" />
      </div>
      {proposal.reason && <p className="text-sm text-muted-foreground">{proposal.reason}</p>}
      <div className="flex max-h-[40svh] flex-col gap-3 overflow-y-auto">
        {shown.map((f) => {
          const now = proposal.current[f.key];
          const bad = problem?.field === f.key ? problem.message : null;
          const errorId = bad ? `${idOf(f.key)}-error` : undefined;
          const nowId = now && now !== values[f.key] ? `${idOf(f.key)}-now` : undefined;
          return (
            <div key={f.key} className="flex flex-col gap-1">
              <Label htmlFor={idOf(f.key)} className="text-[13px] font-normal">
                {f.label}
              </Label>
              {mac ? (
                <Input
                  id={idOf(f.key)}
                  value={values[f.key]}
                  onChange={(e) => setValues({ ...values, [f.key]: e.target.value })}
                  className="font-mono text-[13px]"
                  spellCheck={false}
                  autoComplete="off"
                  maxLength={500}
                  aria-invalid={bad ? true : undefined}
                  aria-describedby={[errorId, nowId].filter(Boolean).join(' ') || undefined}
                />
              ) : (
                <code
                  id={idOf(f.key)}
                  className="rounded bg-muted px-2 py-1.5 font-mono text-[13px] [overflow-wrap:anywhere]"
                >
                  {values[f.key]}
                </code>
              )}
              {bad && (
                <p id={errorId} role="alert" className="text-xs text-destructive">
                  {bad}
                </p>
              )}
              {nowId && (
                <p id={nowId} className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                  Now: {now}
                </p>
              )}
            </div>
          );
        })}
      </div>
      {problem && !shown.some((f) => f.key === problem.field) && (
        <p role="alert" className="text-xs text-destructive">
          {problem.message}
        </p>
      )}
      {!mac && (
        <p role="note" className="rounded-md border bg-muted/50 p-3 text-sm">
          Save these on your Mac
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          disabled={pending}
          onClick={() => void send({ action: 'decline' })}
        >
          Not now
        </Button>
        {mac && (
          <Button type="button" disabled={pending || !canSave} onClick={save}>
            Save
          </Button>
        )}
      </div>
    </>
  );
}
