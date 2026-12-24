import { useEffect, useRef, useState } from 'react';
import { ShieldQuestionIcon } from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { cn } from '@/lib/cn';
import { railName } from '@/lib/rails';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { ChoiceRows, type ChoiceOption } from '@/components/choice-rows';
import { Input } from '@/components/ui/input';
import { useIsMobile } from '@/hooks/use-mobile';
import { ApiError, api } from '@/lib/api';
import { queryKeys } from '@/lib/events';
import { ruleToast } from '@/lib/rule-toast';
import type { PromptAnswer, PromptEvent } from '@/lib/types';
import { inputSummary, toMs } from '@/pages/chat/timeline';

/** Seconds left until `expiresAt`, ticking once a second. */
function useCountdown(expiresAt: number | string): number | null {
  const end = toMs(expiresAt);
  const left = () => (Number.isNaN(end) ? null : Math.max(0, Math.ceil((end - Date.now()) / 1000)));
  const [secs, setSecs] = useState(left);
  useEffect(() => {
    setSecs(left());
    const t = setInterval(() => setSecs(left()), 1000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [end]);
  return secs;
}

/** What happens to the prompt when the time runs out: a permission is denied, a question skipped, and so on. */
export type CountdownOutcome = 'Deny' | 'Skip' | 'Not now' | 'Not yet' | 'Cancel';

// The countdown only shows in the last two minutes, and turns amber in the last 30 seconds.
const SHOW_COUNTDOWN_MS = 120_000;
const WARN_COUNTDOWN_MS = 30_000;

/** "No answer in 1:59 → Deny": only in the last 2 minutes, muted, amber under 30 seconds. */
export function Countdown({
  expiresAt,
  outcome = 'Deny',
}: {
  expiresAt: number | string;
  /** What happens when the time runs out. */
  outcome?: CountdownOutcome;
}) {
  const secs = useCountdown(expiresAt);
  if (secs === null || secs * 1000 > SHOW_COUNTDOWN_MS) return null;
  if (secs === 0) return <span className="text-xs text-muted-foreground">Timing out…</span>;
  const m = Math.floor(secs / 60);
  const s = String(secs % 60).padStart(2, '0');
  return (
    <span
      className={cn(
        'text-xs tabular-nums',
        secs * 1000 <= WARN_COUNTDOWN_MS ? 'font-medium text-warning' : 'text-muted-foreground',
      )}
      title={`${outcome} when the time runs out`}
    >
      No answer in {m}:{s} → {outcome}
    </span>
  );
}

/** Answers a prompt. The card disappears on success (and on `prompt-resolved` from the server). */
export function useAnswerPrompt(prompt: PromptEvent) {
  const queryClient = useQueryClient();
  const [pending, setPending] = useState(false);

  const remove = () =>
    queryClient.setQueryData<PromptEvent[]>(queryKeys.prompts, (old = []) =>
      old.filter((p) => p.id !== prompt.id),
    );

  const answer = async (body: PromptAnswer) => {
    setPending(true);
    try {
      await api.answerPrompt(prompt.id, body);
      if (body.decision === 'allow_repo' && prompt.rule) ruleToast(prompt.rule, prompt.repoId);
      remove();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'not-found') {
        remove(); // already answered in another tab, or timed out
      } else {
        toast.error(e instanceof Error ? e.message : 'Could not send the answer.');
      }
    } finally {
      setPending(false);
    }
  };
  return { answer, pending };
}

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (typeof v === 'object' && v !== null ? (v as Rec) : {});
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

const maxH = (tall?: boolean) => (tall ? 'max-h-[50svh]' : 'max-h-56');

function DiffPreview({
  oldText,
  newText,
  tall,
}: {
  oldText: string;
  newText: string;
  tall?: boolean;
}) {
  const lines = (t: string) => (t === '' ? [] : t.split('\n'));
  const rows = [
    ...lines(oldText).map((l) => ({ sign: '-', l })),
    ...lines(newText).map((l) => ({ sign: '+', l })),
  ].slice(0, 60);
  return (
    <pre className={cn('overflow-auto rounded bg-muted p-2 font-mono text-xs', maxH(tall))}>
      {rows.map((r, i) => (
        <div key={i} className={r.sign === '-' ? 'text-enf-block' : 'text-stage-done'}>
          {r.sign} {r.l}
        </div>
      ))}
    </pre>
  );
}

/**
 * A readable view of the call: the command for Bash, path and diff for Edit/Write, JSON otherwise.
 * `tall` lets it grow (the phone's detail sheet); the card keeps it short.
 */
export function InputPreview({
  tool,
  input,
  tall,
}: {
  tool: string;
  input: unknown;
  tall?: boolean;
}) {
  const i = rec(input);
  const box = cn(
    'overflow-auto rounded bg-muted p-2 font-mono text-xs whitespace-pre-wrap',
    maxH(tall),
  );
  if (tool === 'Bash' && typeof i.command === 'string') {
    return <pre className={box}>$ {i.command}</pre>;
  }
  const path = str(i.file_path) || str(i.notebook_path);
  if (path && tool === 'Edit') {
    return (
      <div className="flex flex-col gap-1">
        <p className="font-mono text-xs">{path}</p>
        <DiffPreview oldText={str(i.old_string)} newText={str(i.new_string)} tall={tall} />
      </div>
    );
  }
  if (path && tool === 'MultiEdit' && Array.isArray(i.edits)) {
    return (
      <div className="flex flex-col gap-1">
        <p className="font-mono text-xs">{path}</p>
        {i.edits.map((e, n) => (
          <DiffPreview
            key={n}
            oldText={str(rec(e).old_string)}
            newText={str(rec(e).new_string)}
            tall={tall}
          />
        ))}
      </div>
    );
  }
  if (path && tool === 'Write') {
    return (
      <div className="flex flex-col gap-1">
        <p className="font-mono text-xs">{path}</p>
        <DiffPreview oldText="" newText={str(i.content)} tall={tall} />
      </div>
    );
  }
  let json: string;
  try {
    json = JSON.stringify(input, null, 2) ?? '';
  } catch {
    json = String(input);
  }
  return <pre className={box}>{json.length > 4000 ? `${json.slice(0, 4000)}\n...` : json}</pre>;
}

/** The one-line summary of a permission prompt: the tool and its command or file path (the phone's dock row). */
export function PermissionSummary({ prompt }: { prompt: PromptEvent }) {
  return (
    <span className="flex min-w-0 flex-1 flex-col text-left">
      <span className="flex items-center gap-1.5 text-sm font-medium">
        <ShieldQuestionIcon className="size-4 shrink-0" aria-hidden />
        <span className="font-mono">{prompt.tool}</span>
      </span>
      <span className="truncate font-mono text-xs text-muted-foreground">
        {inputSummary(prompt.tool, prompt.input)}
      </span>
    </span>
  );
}

/** Why the card is there when a Shipline guardrail asked: guardrails ask in every mode, so Auto doesn't look broken. */
export function AskedBy({ prompt }: { prompt: PromptEvent }) {
  if (!prompt.askedBy) return null;
  const { kind, id } = prompt.askedBy;
  return (
    <p className="text-xs text-muted-foreground">
      {kind === 'rail' ? (
        <>
          Asked by the Shipline guardrail{' '}
          <span className="font-medium text-foreground">{railName(id)}</span>
        </>
      ) : (
        <>
          Asked by Shipline: <span className="font-mono text-foreground">{id}</span> is a protected
          path
        </>
      )}
      , in every mode. Change it in Settings &gt; Workflow.
    </p>
  );
}

/**
 * The answers to one permission prompt, in the same order on the card and in the dock, as compact choice rows (a radio
 * group): Allow once (1), Allow for this chat (2), Always allow in this repo (3), Deny (4, with an optional message for
 * Claude). Options 2 and 3 show the exact rule they would remember in mono, and are left out when there is none (or, for 2,
 * when this Claude Code cannot do it). Keys, while the rows have focus: arrows move, Enter or the row's number chooses.
 * Esc opens the deny message only while the Deny row itself is focused, so a stray Esc never denies; in the message field
 * Enter denies and Esc goes back to the rows.
 */
export function PermissionActions({
  prompt,
  pending,
  answer,
}: {
  prompt: PromptEvent;
  pending: boolean;
  answer: (body: PromptAnswer) => Promise<void>;
}) {
  const mobile = useIsMobile();
  const box = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const [denying, setDenying] = useState(false);
  const [reason, setReason] = useState('');
  const rule = prompt.rule ?? null;
  const chatOk = prompt.allowForChat === true && rule !== null;
  const repoOk = rule !== null;
  const size = mobile ? 'lg' : 'default';

  useEffect(() => {
    if (denying) field.current?.focus();
  }, [denying]);

  const deny = () =>
    void answer({ decision: 'deny', ...(reason.trim() ? { message: reason } : {}) });

  const options: ChoiceOption[] = [
    { value: 'allow', label: 'Allow once', description: 'Just this call', hint: 1 },
    ...(chatOk && rule
      ? [
          {
            value: 'allow_chat',
            label: 'Allow for this chat',
            description: 'Until this chat ends',
            rule,
            hint: 2,
          },
        ]
      : []),
    ...(repoOk && rule
      ? [
          {
            value: 'allow_repo',
            label: 'Always allow in this repo',
            description: 'Saved in .claude/settings.local.json',
            rule,
            hint: 3,
          },
        ]
      : []),
    {
      value: 'deny',
      label: 'Deny',
      description: 'Tell Claude no, with an optional reason',
      hint: 4,
    },
  ];

  const choose = (v: string) => {
    if (pending) return;
    if (v === 'allow' || v === 'allow_chat' || v === 'allow_repo') void answer({ decision: v });
    else setDenying(true);
  };

  return (
    <div
      ref={box}
      tabIndex={-1}
      data-permission-actions=""
      className="flex flex-col gap-2 rounded-md outline-none"
    >
      <ChoiceRows
        label="Your answer"
        options={options}
        onChoose={choose}
        // Esc is the Deny row's own: anywhere else it is left alone (the page may collapse the panel).
        onEscape={(v) => {
          if (v !== 'deny') return false;
          choose('deny');
        }}
        big={mobile}
      />
      {denying && (
        <div
          className="flex items-center gap-2"
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Enter') {
              e.preventDefault();
              if (!pending) deny();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              setDenying(false);
              box.current?.querySelector<HTMLElement>('[role="radio"][tabindex="0"]')?.focus();
            }
          }}
        >
          <Input
            ref={field}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Tell Claude why, or what to do instead (optional)"
            aria-label="Message for Claude"
            className={mobile ? 'h-12' : undefined}
            disabled={pending}
          />
          <Button
            size={size}
            variant="outline"
            className={mobile ? 'h-12 shrink-0' : 'shrink-0'}
            disabled={pending}
            onClick={deny}
          >
            Deny
          </Button>
        </div>
      )}
    </div>
  );
}

/** A card for one permission prompt: the call, then the four answers. */
export function PermissionCard({ prompt }: { prompt: PromptEvent }) {
  const { answer, pending } = useAnswerPrompt(prompt);
  return (
    <Card className="ring-2 ring-primary/40">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-sm">
          <ShieldQuestionIcon className="size-4" />
          Claude wants to use <span className="font-mono">{prompt.tool}</span>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <InputPreview tool={prompt.tool} input={prompt.input} />
      </CardContent>
      <CardFooter className="flex-col items-stretch gap-2">
        <PermissionActions prompt={prompt} pending={pending} answer={answer} />
        <span className="self-end">
          <Countdown expiresAt={prompt.expiresAt} />
        </span>
      </CardFooter>
    </Card>
  );
}
