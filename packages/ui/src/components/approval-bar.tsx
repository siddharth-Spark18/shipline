import { CheckIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { PromptEvent } from '@/lib/types';
import { Countdown, useAnswerPrompt } from '@/pages/chat/permission-card';
import { parseQuestions } from '@/pages/chat/question-card';

/**
 * The pinned plan and commit approval at the foot of the review panel: the fixed question repeated beside the document or
 * the diff it is about, with its two answers. It is the same pending prompt the composer card shows, answered through the
 * same call, so whichever is used first removes the other (the server also refuses a second answer). "Not yet" answers and
 * then asks the page to focus the composer, where you say what should change.
 */
export function ApprovalBar({ prompt, onNotYet }: { prompt: PromptEvent; onNotYet: () => void }) {
  const { answer, pending } = useAnswerPrompt(prompt);
  const q = parseQuestions(prompt.input)?.[0];
  // The fixed questions have two options: the approval first, "Not yet" last.
  if (!q || q.options.length < 2) return null;
  const yes = q.options[0].label;
  const no = q.options[q.options.length - 1].label;
  const send = (label: string) => answer({ decision: 'allow', answers: { [q.question]: label } });
  return (
    <div
      role="group"
      aria-label="Your approval"
      className="panel-ease-in flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1.5 border-t border-t-primary/40 bg-card px-3 py-2.5 pb-[max(0.625rem,env(safe-area-inset-bottom))] shadow-[0_-6px_14px_-8px_rgba(0,0,0,0.18)]"
    >
      <p className="min-w-0 flex-1 basis-48 text-[13px] leading-5 font-medium">{q.question}</p>
      <Countdown expiresAt={prompt.expiresAt} outcome="Skip" />
      <Button size="sm" disabled={pending} onClick={() => void send(yes)}>
        <CheckIcon />
        {yes}
      </Button>
      <Button
        size="sm"
        variant="outline"
        disabled={pending}
        onClick={() => {
          void send(no).then(onNotYet);
        }}
      >
        {no}
      </Button>
    </div>
  );
}
