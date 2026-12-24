import { useEffect, useRef, useState } from 'react';
import {
  ChevronDownIcon,
  ChevronUpIcon,
  GitPullRequestIcon,
  MessageCircleQuestionIcon,
} from 'lucide-react';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Button } from '@/components/ui/button';
import { useIsMobile } from '@/hooks/use-mobile';
import { isDesktop } from '@/lib/desktop';
import type { DevCommandNeeded, PromptEvent } from '@/lib/types';
import { CommandsCard } from '@/pages/chat/commands-card';
import { DevCommandCard } from '@/pages/chat/dev-command-card';
import { FreshChatCard } from '@/pages/chat/fresh-chat';
import {
  AskedBy,
  Countdown,
  InputPreview,
  PermissionActions,
  PermissionSummary,
  useAnswerPrompt,
} from '@/pages/chat/permission-card';
import { ProjectCard } from '@/pages/chat/project-card';
import { QaCommandsCard } from '@/pages/chat/qa-commands-card';
import { QuestionCard, parseQuestions, type QuestionItem } from '@/pages/chat/question-card';
import { inputSummary } from '@/pages/chat/timeline';

function QuestionDock({
  prompt,
  questions,
  counter,
}: {
  prompt: PromptEvent;
  questions: QuestionItem[];
  counter: string | null;
}) {
  const first = questions[0];

  return (
    <>
      <div className="flex items-center gap-2 text-sm font-medium">
        <MessageCircleQuestionIcon className="size-4 shrink-0" aria-hidden />
        <span className="min-w-0 flex-1 truncate">
          {first.header?.trim() ||
            (questions.length > 1 ? `${questions.length} questions` : 'Claude has a question')}
        </span>
        {counter && <span className="text-xs font-normal text-muted-foreground">{counter}</span>}
        <Countdown expiresAt={prompt.expiresAt} outcome="Skip" />
      </div>
      <QuestionCard prompt={prompt} questions={questions} bare />
    </>
  );
}

/**
 * The "Commit the workflow" card of an app repo chat: Claude called `commit_workflow`. Review opens the preview dialog (the files,
 * then the branch and the pull request), which the chat page holds so it stays up after the card is answered; Not now answers
 * Claude "cancelled".
 */
function WorkflowDock({
  prompt,
  counter,
  repoName,
  onReview,
}: {
  prompt: PromptEvent;
  counter: string | null;
  repoName: string;
  onReview?: (promptId: string) => void;
}) {
  const { answer, pending } = useAnswerPrompt(prompt);
  const canExport = isDesktop() && Boolean(onReview);
  return (
    <>
      <div className="flex items-center gap-2 text-sm font-medium">
        <GitPullRequestIcon className="size-4 shrink-0" aria-hidden />
        <span className="min-w-0 flex-1 truncate">Commit the workflow to this repo</span>
        {counter && <span className="text-xs font-normal text-muted-foreground">{counter}</span>}
        <Countdown expiresAt={prompt.expiresAt} outcome="Cancel" />
      </div>
      <p className="text-sm text-muted-foreground">
        Claude wants to add the Shipline workflow to {repoName} so teammates who use Claude Code in
        a terminal get it. You see the files first, and it goes in as a pull request.
      </p>
      {!canExport && (
        <p role="note" className="rounded-md border bg-muted/50 p-3 text-sm">
          Finish this on your computer
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          disabled={pending}
          onClick={() => void answer({ decision: 'deny' })}
        >
          Not now
        </Button>
        {canExport && (
          <Button type="button" onClick={() => onReview?.(prompt.id)}>
            Review the files…
          </Button>
        )}
      </div>
    </>
  );
}

function ApprovalDock({ prompt, counter }: { prompt: PromptEvent; counter: string | null }) {
  const { answer, pending } = useAnswerPrompt(prompt);
  const mobile = useIsMobile();
  const [open, setOpen] = useState(false);

  return (
    <>
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <span className="flex-1">Claude wants to use a tool</span>
        {counter && <span>{counter}</span>}
        <Countdown expiresAt={prompt.expiresAt} />
      </div>
      <button
        type="button"
        className="flex min-h-11 w-full items-center gap-2 rounded-md text-left"
        aria-expanded={mobile ? undefined : open}
        onClick={() => setOpen(!open || mobile)}
      >
        <PermissionSummary prompt={prompt} />
        <span className="sr-only">: show the full {prompt.tool} request</span>
        {!mobile && open ? (
          <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        ) : (
          <ChevronUpIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        )}
      </button>
      {!mobile && open && (
        <div className="min-w-0">
          <InputPreview tool={prompt.tool} input={prompt.input} tall />
        </div>
      )}
      <AskedBy prompt={prompt} />
      <PermissionActions prompt={prompt} pending={pending} answer={answer} />
      <Sheet open={mobile && open} onOpenChange={setOpen}>
        <SheetContent
          side="bottom"
          className="max-h-[88svh] gap-0 overflow-y-auto p-4 pb-[max(1rem,env(safe-area-inset-bottom))]"
        >
          <SheetHeader className="p-0 pb-3 pr-10">
            <SheetTitle>
              Claude wants to use <span className="font-mono">{prompt.tool}</span>
            </SheetTitle>
            <SheetDescription className="sr-only">
              Allow this tool call once, for this chat or always in this repo, or deny it.
            </SheetDescription>
          </SheetHeader>
          <div className="mb-4 min-w-0">
            <InputPreview tool={prompt.tool} input={prompt.input} tall />
          </div>
          <AskedBy prompt={prompt} />
          <PermissionActions prompt={prompt} pending={pending} answer={answer} />
        </SheetContent>
      </Sheet>
    </>
  );
}

/**
 * The place for a chat's waiting prompts, on desktop and phone: a card joined to the top edge of the composer, so one is
 * never out of sight.
 * Shows the oldest one (the cache keeps arrival order) with "1 of N" when more wait. Keyed by prompt, so the
 * sheet it opened (phone) goes away with the prompt (answered elsewhere, timed out) and the next one takes over.
 */
export function DecisionDock({
  prompts,
  chatId,
  chatTitle = 'Chat',
  projectName = 'this repo',
  onReviewWorkflow,
  devCommand,
}: {
  prompts: PromptEvent[];
  chatId: string;
  /** The chat's title: the project card's name suggestion when Claude gave none. */
  chatTitle?: string;
  /** The project's name: the "Commit the workflow" card names it. */
  projectName?: string;
  /** "Review the files" on the "Commit the workflow" card: the chat page opens the export dialog for that card. */
  onReviewWorkflow?: (promptId: string) => void;
  /** Claude tried to start the dev server and none is set: a card asks for the command (above the prompts). */
  devCommand?: DevCommandNeeded | null;
}) {
  const dock = useRef<HTMLDivElement>(null);
  const current = prompts[0];
  const currentId = current?.id;
  // A new prompt takes focus when it was in the composer or nowhere (so 1-4 / Enter / Esc work at once); anywhere
  // else (another field, a button) it is only announced.
  useEffect(() => {
    if (!currentId) return;
    const el = document.activeElement;
    if (el && el !== document.body && !el.closest('[data-composer]')) return;
    dock.current
      ?.querySelector<HTMLElement>(
        '[data-permission-actions] [role="radio"][tabindex="0"], [data-question-card], [data-project-card] input, [data-qa-commands-list]',
      )
      ?.focus({ preventScroll: true });
  }, [currentId]);
  if (!current) return devCommand ? <DevCommandCard chatId={chatId} need={devCommand} /> : null;
  const counter = prompts.length > 1 ? `1 of ${prompts.length}` : null;
  const questions = current.tool === 'AskUserQuestion' ? parseQuestions(current.input) : null;
  const isProject = current.kind === 'project';
  const isWorkflow = current.kind === 'workflow-export';
  const isCommands = current.kind === 'commands';
  const isQaCommands = current.kind === 'qa-commands';
  const isFreshChat = current.kind === 'fresh-chat';
  return (
    // One card joined to the composer: the dev-command card (when Claude also asked for the dev server) sits above the
    // waiting prompt inside the same border, so two cards never stack with clashing corners.
    <div className="flex max-h-[60svh] shrink-0 flex-col overflow-y-auto rounded-t-2xl border border-primary/40 bg-card shadow-[0_-4px_16px_rgb(0_0_0/0.06)]">
      {devCommand && <DevCommandCard chatId={chatId} need={devCommand} joined />}
      <div
        ref={dock}
        role="region"
        aria-label="Waiting for your answer"
        className="flex flex-col gap-2 p-3"
      >
        <div key={`alert-${current.id}`} role="status" aria-live="polite" className="sr-only">
          {isProject
            ? 'Create a project: this chat needs a folder to work with files.'
            : isWorkflow
              ? 'Commit the workflow: Claude wants to add the Shipline workflow to this repo through a pull request.'
              : isCommands
                ? 'Commands for this project: Claude suggests commands to save. Edit them, then Save or Not now.'
                : isQaCommands
                  ? 'Run these test commands? QA needs your approval to run the whole list. Read it, then Run them or Not yet.'
                  : isFreshChat
                    ? 'Verify starts now. Continue in a fresh chat? This chat is large.'
                    : questions
                      ? `Claude needs your answer: ${questions[0].header?.trim() || questions[0].question}`
                      : `Claude needs your answer: it wants to use ${current.tool}, ${inputSummary(current.tool, current.input)}`}
        </div>
        {isProject ? (
          <ProjectCard key={current.id} prompt={current} chatTitle={chatTitle} counter={counter} />
        ) : isWorkflow ? (
          <WorkflowDock
            key={current.id}
            prompt={current}
            counter={counter}
            repoName={projectName}
            onReview={onReviewWorkflow}
          />
        ) : isCommands ? (
          <CommandsCard key={current.id} prompt={current} counter={counter} />
        ) : isQaCommands ? (
          <QaCommandsCard key={current.id} prompt={current} counter={counter} />
        ) : isFreshChat ? (
          <FreshChatCard key={current.id} prompt={current} counter={counter} />
        ) : questions ? (
          <QuestionDock key={current.id} prompt={current} questions={questions} counter={counter} />
        ) : (
          <ApprovalDock key={current.id} prompt={current} counter={counter} />
        )}
      </div>
    </div>
  );
}
