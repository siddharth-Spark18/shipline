import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { CheckIcon, MessageCircleQuestionIcon } from 'lucide-react';
import { cn } from '@/lib/cn';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import {
  ChoiceChecks,
  ChoiceRows,
  OtherRow,
  PreviewLayout,
  splitRecommended,
  type ChoiceOption,
} from '@/components/choice-rows';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useIsMobile } from '@/hooks/use-mobile';
import type { PromptEvent } from '@/lib/types';
import { Countdown, useAnswerPrompt } from '@/pages/chat/permission-card';

export interface QuestionOption {
  label: string;
  description?: string;
  /** Shown in a side panel while the option is hovered or focused. */
  preview?: string;
}

export interface QuestionItem {
  question: string;
  header?: string;
  options: QuestionOption[];
  multiSelect?: boolean;
}

/** The AskUserQuestion input's questions, or null when the input is not in the expected shape. */
export function parseQuestions(input: unknown): QuestionItem[] | null {
  const qs = (input as { questions?: unknown } | null)?.questions;
  if (!Array.isArray(qs) || qs.length === 0) return null;
  const out: QuestionItem[] = [];
  for (const q of qs) {
    if (typeof q !== 'object' || q === null) return null;
    const r = q as Record<string, unknown>;
    if (typeof r.question !== 'string') return null;
    const options = Array.isArray(r.options)
      ? r.options
          .filter((o): o is Record<string, unknown> => typeof o === 'object' && o !== null)
          .filter((o) => typeof o.label === 'string')
          .map((o) => ({
            label: o.label as string,
            description: typeof o.description === 'string' ? o.description : undefined,
            preview: typeof o.preview === 'string' && o.preview ? o.preview : undefined,
          }))
      : [];
    out.push({
      question: r.question,
      header: typeof r.header === 'string' ? r.header : undefined,
      options,
      multiSelect: r.multiSelect === true,
    });
  }
  return out;
}

interface Selection {
  labels: string[];
  other: string;
}

const tabLabel = (q: QuestionItem, i: number) => q.header?.trim() || `Q${i + 1}`;

/**
 * AskUserQuestion as tabs: one per question (labelled by its header, or Q1, Q2...) and, with more
 * than one question, a final Submit tab that lists the answers and has the Send button. A single
 * question has no tab bar. Keys: left/right switch tabs, 1-9 pick an option, Enter goes to the
 * next tab or submits. A filled-in "Other" replaces the chosen labels. The answer is
 * `{ [question text]: label }`, multi-select labels joined by ", ".
 *
 * `bare` drops the card shell (frame, title, countdown) so the decision dock, which has its own header and
 * countdown, can hold the same question body and buttons; on a phone the options and buttons get larger touch targets.
 */
export function QuestionCard({
  prompt,
  questions,
  bare = false,
}: {
  prompt: PromptEvent;
  questions: QuestionItem[];
  bare?: boolean;
}) {
  const { answer, pending } = useAnswerPrompt(prompt);
  const mobile = useIsMobile();
  const btn = mobile ? 'h-11 px-4 text-sm' : '';
  const [sel, setSel] = useState<Record<string, Selection>>({});
  const n = questions.length;
  const multi = n > 1;
  /** 0..n-1 are the questions; n is the Submit tab (only when there is more than one question). */
  const [tab, setTab] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const [activeOption, setActiveOption] = useState<string | null>(null);

  const get = (q: QuestionItem): Selection => sel[q.question] ?? { labels: [], other: '' };
  const valueOf = (q: QuestionItem) => get(q).other.trim() || get(q).labels.join(', ');
  const complete = questions.every((q) => valueOf(q) !== '');
  const set = (q: QuestionItem, next: Selection) => setSel((s) => ({ ...s, [q.question]: next }));
  const onSubmitTab = multi && tab === n;

  const goto = (t: number) => setTab(Math.max(0, Math.min(multi ? n : 0, t)));
  const next = () => goto(tab + 1);

  const submit = () =>
    void answer({
      decision: 'allow',
      answers: Object.fromEntries(questions.map((q) => [q.question, valueOf(q)])),
    });

  // Keys go to the card; the decision dock gives it focus when it appears (see DecisionDock).
  // Switching tabs can unmount the focused option; keep the keys working.
  useEffect(() => {
    // Checked a frame later: the old tab's content is still in the page when this effect runs.
    const frame = requestAnimationFrame(() => {
      const el = document.activeElement;
      if (!el || el === document.body) box.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [tab]);

  /** Enter (or a field's Enter): on to the next tab, or send when this is the last one and everything is answered. */
  const advance = () => {
    if (pending) return;
    if (!multi || onSubmitTab) {
      if (complete) submit();
    } else if (valueOf(questions[tab]) !== '') next();
  };

  /** Chooses one option (a click, Enter on its row or its number key). */
  const pick = (q: QuestionItem, label: string) => {
    const s = get(q);
    if (q.multiSelect) {
      set(q, {
        other: '',
        labels: s.labels.includes(label)
          ? s.labels.filter((l) => l !== label)
          : [...s.labels, label],
      });
    } else {
      set(q, { labels: [label], other: '' });
      if (multi) next();
      // The only question, one answer: choosing it is answering.
      else if (!pending) void answer({ decision: 'allow', answers: { [q.question]: label } });
    }
  };

  const onKeyDownCapture = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    const t = e.target as HTMLElement;
    // Inside a field the arrows move the caret; inside the rows (a radio group) they move between the rows.
    if (
      !multi ||
      t instanceof HTMLInputElement ||
      t instanceof HTMLTextAreaElement ||
      t.closest('[role="radiogroup"]')
    )
      return;
    // Handled here, before Radix moves a tab on its own.
    e.preventDefault();
    e.stopPropagation();
    goto(tab + (e.key === 'ArrowRight' ? 1 : -1));
    box.current?.focus({ preventScroll: true });
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
    const t = e.target as HTMLElement;
    const typing = t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement;
    const role = t.getAttribute('role');
    if (/^[1-9]$/.test(e.key) && !typing) {
      const q = questions[tab];
      const o = q?.options[Number(e.key) - 1];
      if (q && o) {
        e.preventDefault();
        pick(q, o.label);
      }
      return;
    }
    if (e.key === 'Enter') {
      // A focused button does its own thing on Enter (a row chooses, Skip and Submit press); a checkbox and a tab
      // go on instead.
      if (t instanceof HTMLButtonElement && role !== 'tab' && role !== 'checkbox') return;
      if (pending) return;
      e.preventDefault();
      advance();
    }
  };

  const questionBody = (q: QuestionItem, qi: number) => {
    const s = get(q);
    const options: ChoiceOption[] = q.options.map((o) => {
      const r = splitRecommended(o.label);
      return {
        value: o.label,
        label: r.label,
        description: o.description,
        recommended: r.recommended,
        preview: o.preview,
      };
    });
    const hasPreview = options.some((o) => o.preview);
    const previewText = hasPreview
      ? (options.find((o) => o.value === activeOption)?.preview ??
        'Hover or focus an option to see its preview.')
      : null;
    return (
      <fieldset className="flex min-w-0 flex-col gap-2">
        <legend className="text-sm font-semibold">{q.question}</legend>
        <p className="mb-1 text-xs text-muted-foreground">
          {q.multiSelect ? 'Choose all that apply.' : 'Choose one.'}
        </p>
        <PreviewLayout preview={previewText}>
          {q.multiSelect ? (
            <ChoiceChecks
              label={q.question}
              options={options}
              values={s.labels}
              big={mobile}
              onToggle={(label, on) =>
                set(q, {
                  other: '',
                  labels: on ? [...s.labels, label] : s.labels.filter((l) => l !== label),
                })
              }
            />
          ) : (
            <ChoiceRows
              label={q.question}
              options={options}
              value={s.other.trim() ? null : (s.labels[0] ?? null)}
              onChoose={(label) => pick(q, label)}
              onActive={setActiveOption}
              numberKeys={false}
              radio
              big={mobile}
            />
          )}
        </PreviewLayout>
        <OtherRow
          value={s.other}
          onChange={(v) => set(q, { other: v, labels: v.trim() ? [] : s.labels })}
          onSubmit={advance}
          label={`Other answer for: ${q.question}`}
          radio={!q.multiSelect}
          big={mobile}
        />
      </fieldset>
    );
  };

  const sendButton = (
    <Button size="sm" className={btn} disabled={pending || !complete} onClick={submit}>
      Submit
    </Button>
  );

  const body = multi ? (
    <Tabs value={String(tab)} onValueChange={(v) => goto(Number(v))}>
      <TabsList variant="line" className="h-auto w-full flex-wrap justify-start border-b">
        {questions.map((q, i) => {
          const done = valueOf(q) !== '';
          return (
            <TabsTrigger
              key={i}
              value={String(i)}
              className={cn('flex-none px-3', mobile && 'min-h-11')}
            >
              {done ? (
                <CheckIcon className="text-stage-done" aria-hidden />
              ) : (
                <span className="size-1.5 rounded-full bg-warning" aria-hidden />
              )}
              {tabLabel(q, i)}
              <span className="sr-only">{done ? ' (answered)' : ' (not answered)'}</span>
            </TabsTrigger>
          );
        })}
        <TabsTrigger value={String(n)} className={cn('flex-none px-3', mobile && 'min-h-11')}>
          Submit
        </TabsTrigger>
      </TabsList>
      {questions.map((q, i) => (
        <TabsContent key={i} value={String(i)} className="pt-2">
          {questionBody(q, i)}
        </TabsContent>
      ))}
      <TabsContent value={String(n)} className="pt-2">
        <div className="flex flex-col gap-2">
          <p className="text-sm font-medium">Review your answers</p>
          <dl className="flex flex-col gap-2 text-sm">
            {questions.map((q, i) => {
              const v = valueOf(q);
              return (
                <div key={i} className="flex flex-col">
                  <dt className="text-xs text-muted-foreground">
                    {tabLabel(q, i)}: {q.question}
                  </dt>
                  <dd>
                    <button
                      type="button"
                      className={cn(
                        'text-left underline-offset-2 hover:underline',
                        mobile && 'min-h-11',
                        v === '' && 'text-warning',
                      )}
                      onClick={() => goto(i)}
                    >
                      {v === '' ? 'Not answered' : v}
                    </button>
                  </dd>
                </div>
              );
            })}
          </dl>
          {!complete && (
            <p className="text-xs text-muted-foreground">Answer every question before sending.</p>
          )}
        </div>
      </TabsContent>
    </Tabs>
  ) : (
    questionBody(questions[0], 0)
  );

  // One row: the primary action (Next on a question tab, Send on the Submit tab or a single question), then Skip.
  const buttons = (
    <>
      {multi && tab > 0 && (
        <Button
          size="sm"
          variant="ghost"
          className={btn}
          disabled={pending}
          onClick={() => goto(tab - 1)}
        >
          Previous
        </Button>
      )}
      {!multi || onSubmitTab ? (
        sendButton
      ) : (
        <Button
          size="sm"
          className={btn}
          disabled={pending || valueOf(questions[tab]) === ''}
          onClick={next}
        >
          Next
        </Button>
      )}
      <Button
        size="sm"
        variant="outline"
        className={btn}
        disabled={pending}
        onClick={() => void answer({ decision: 'deny' })}
      >
        Skip
      </Button>
    </>
  );

  return (
    <div
      ref={box}
      tabIndex={-1}
      data-question-card=""
      onKeyDownCapture={onKeyDownCapture}
      onKeyDown={onKeyDown}
      className="rounded-xl outline-none"
    >
      {bare ? (
        <div className="flex flex-col gap-4">
          {body}
          <div className="flex items-center gap-2">{buttons}</div>
        </div>
      ) : (
        <Card className="ring-2 ring-primary/40">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-sm">
              <MessageCircleQuestionIcon className="size-4" />
              Claude has {multi ? 'some questions' : 'a question'}
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">{body}</CardContent>
          <CardFooter className="flex items-center gap-2">
            {buttons}
            <span className="ml-auto">
              <Countdown expiresAt={prompt.expiresAt} outcome="Skip" />
            </span>
          </CardFooter>
        </Card>
      )}
    </div>
  );
}
