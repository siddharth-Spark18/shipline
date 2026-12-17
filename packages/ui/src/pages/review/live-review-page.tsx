import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { cn } from 'cn';
import { ArrowLeftIcon, ListTreeIcon, MoreHorizontalIcon, SquareIcon } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { ApiError } from '@/lib/api';
import { queryKeys } from '@/lib/events';
import {
  useLiveReview,
  useMediaQuery,
  useSendLiveReview,
  useStartOverLiveReview,
  useStopLiveReview,
} from '@/lib/queries';
import { pageDetail } from '@/lib/layout';
import { REVIEW_HASH, USAGE_HASH, chatHash, reviewChatHash, reviewTaskHash } from '@/lib/routes';
import { LiveReviewListPage } from '@/pages/review/live-review-list-page';
import { fmtCost } from '@/lib/usage';
import type { LiveReviewData, ReviewModel, ReviewTarget } from '@/lib/types';
import { MessageList } from '@/pages/chat/message-list';
import { buildItems } from '@/pages/chat/timeline';
import { WhatHappened } from '@/pages/review/what-happened';
import {
  liveReviewStore,
  subscribeLiveReviewSync,
  useLiveReviewState,
} from '@/pages/review/live-review-store';

const MODELS: { value: ReviewModel; label: string }[] = [
  { value: 'haiku', label: 'Haiku' },
  { value: 'sonnet', label: 'Sonnet' },
  { value: 'opus', label: 'Opus' },
];

const DRAWER_KEY = 'shipline.liveReview.whatHappenedOpen';

const STARTERS = ['What happened so far?', 'What went wrong?', 'Where did the tokens go?'];

/** The query key of a review before its data has loaded (afterwards the server's own key names it). */
const localKey = (t: ReviewTarget) =>
  `${t.kind}~${t.repoId}~${t.kind === 'task' ? t.slug : t.chatId}`;

/** `plan` -> `Plan`, `commit-pr` -> `Commit pr`: a step id as a badge label. */
const stepName = (id: string) => {
  const s = id.replace(/[-_]/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
};

/** "Review cost so far: $0.03 API-equivalent", or null before anything was asked. */
const costLine = (cost: number | null) =>
  cost === null ? null : `Review cost so far: ${fmtCost(cost)} API-equivalent`;

/**
 * `#/review/task/<repoId>/<slug>` and `#/review/chat/<repoId>/<chatId>`: a conversation with Claude about what happened in a task,
 * or in a chat that has no task. Claude reads the transcripts, the subagent transcripts, the task folder and the code, read-only,
 * and only when you ask. The answer streams in over SSE; the conversation is kept, so you can come back to it.
 */
export function LiveReviewPage({ target }: { target: ReviewTarget }) {
  // From 1400px the list of reviews stands beside the open one (a narrow window opens the review full width).
  const beside = useMediaQuery('(min-width: 1400px)');
  if (!beside) return <ReviewPage target={target} />;
  return (
    <div className={cn('mx-auto flex min-h-0 w-full flex-1', pageDetail)}>
      <aside aria-label="All reviews" className="w-[360px] shrink-0 overflow-y-auto border-r">
        <LiveReviewListPage
          search=""
          selected={
            target.kind === 'task'
              ? reviewTaskHash(target.repoId, target.slug)
              : reviewChatHash(target.repoId, target.chatId)
          }
        />
      </aside>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <ReviewPage target={target} />
      </div>
    </div>
  );
}

function ReviewPage({ target }: { target: ReviewTarget }) {
  const queryClient = useQueryClient();
  const local = localKey(target);
  const query = useLiveReview(target, local);
  const data = query.data;
  const key = data ? data.key : null;
  const state = useLiveReviewState(key);

  // The server's page data lands in the store; an event that can't be folded in asks for the page again.
  useEffect(() => {
    if (data) liveReviewStore.load(data.key, data);
  }, [data]);
  useEffect(
    () =>
      subscribeLiveReviewSync((k) => {
        if (k === key)
          void queryClient.invalidateQueries({ queryKey: queryKeys.liveReview(local) });
      }),
    [key, local, queryClient],
  );
  // Leaving the page forgets the conversation here: coming back loads it from the server again.
  useEffect(
    () => () => {
      if (key) liveReviewStore.unload(key);
    },
    [key],
  );

  if (query.error) {
    const gone = query.error instanceof ApiError && query.error.status === 404;
    return (
      <Frame title="Live review">
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center gap-2">
            {gone
              ? 'This task or chat no longer exists.'
              : `Could not load the review: ${query.error.message}`}
            {!gone && (
              <Button variant="outline" size="sm" onClick={() => void query.refetch()}>
                Retry
              </Button>
            )}
          </AlertDescription>
        </Alert>
      </Frame>
    );
  }
  if (!data || !state.loaded) {
    return (
      <Frame title="Live review">
        <div className="flex flex-col gap-3" aria-busy="true" aria-label="Loading the review">
          <Skeleton className="h-16 rounded-xl" />
          <Skeleton className="h-40 rounded-xl" />
        </div>
      </Frame>
    );
  }
  return <Review data={data} local={local} />;
}

/** The page's frame: a column that fills the view, so the conversation scrolls inside it and the composer stays in view. */
function Frame({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div
      className={cn(
        'mx-auto flex min-h-0 w-full flex-1 flex-col gap-4 overflow-y-auto p-4',
        pageDetail,
      )}
    >
      <h1 className="text-base font-semibold">{title}</h1>
      {children}
    </div>
  );
}

function Review({ data, local }: { data: LiveReviewData; local: string }) {
  const { target, header, readable } = data;
  const key = data.key;
  const state = useLiveReviewState(key);
  const send = useSendLiveReview(target);
  const stop = useStopLiveReview(target);
  const startOver = useStartOverLiveReview(target, local);
  const [model, setModel] = useState<ReviewModel | null>(null);
  const [text, setText] = useState('');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [readOpen, setReadOpen] = useState(false);
  const wide = useMediaQuery('(min-width: 1024px)');
  // The starting tab below `lg`: the conversation when there is one, otherwise what happened. The composer text and the tab
  // live here, so switching tabs keeps what was typed.
  const [tab, setTab] = useState<'what' | 'ask'>(() => (state.entries.length > 0 ? 'ask' : 'what'));
  // Wide layout: "What happened" is a drawer over the right side; Ask Claude fills the page. Open or closed is
  // remembered on this device for the next review.
  const [drawer, setDrawerState] = useState(() => {
    try {
      return localStorage.getItem(DRAWER_KEY) === '1';
    } catch {
      return false;
    }
  });
  const setDrawer = (open: boolean) => {
    setDrawerState(open);
    try {
      localStorage.setItem(DRAWER_KEY, open ? '1' : '0');
    } catch {
      // Private mode: not remembered.
    }
  };
  const [focusTick, setFocusTick] = useState(0);
  const box = useRef<HTMLTextAreaElement>(null);

  const queryClient = useQueryClient();
  const picked = model ?? data.review.model;
  const items = useMemo(() => buildItems(state.entries), [state.entries]);
  const busy = state.busy;
  const unavailable = send.error instanceof ApiError && send.error.code === 'claude-unavailable';

  const ask = (question: string) => {
    const t = question.trim();
    if (!t || busy || send.isPending) return;
    send.mutate(
      { text: t, model: picked },
      {
        onSuccess: () => {
          liveReviewStore.asked(key);
          setText('');
        },
        onError: (e) => {
          // A question was already being answered (409): load the page to see it.
          if (e instanceof ApiError && e.code === 'review-busy')
            void queryClient.invalidateQueries({ queryKey: queryKeys.liveReview(local) });
        },
      },
    );
  };
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      ask(text);
    }
  };

  const cost = costLine(state.costUsd);

  // The question buttons of "What happened" fill the composer (never send): an empty box takes the question, otherwise it
  // goes on a new line. On the tabs layout this also switches to "Ask Claude" and focuses the box once it is on screen.
  const fill = (question: string) => {
    setText((t) => (t.trim() ? `${t.replace(/\s+$/, '')}\n${question}` : question));
    setTab('ask');
    setDrawer(false);
    setFocusTick((n) => n + 1);
  };
  useEffect(() => {
    if (focusTick > 0) box.current?.focus();
  }, [focusTick, tab]);

  const conversation =
    items.length === 0 && !busy ? (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 overflow-y-auto p-4">
        <p className="text-center text-sm text-muted-foreground">
          Ask Claude what happened here. It reads the transcripts, the task folder and the code, and
          only when you ask.
        </p>
        <div className="flex flex-wrap justify-center gap-2">
          {STARTERS.map((q) => (
            <Button
              key={q}
              variant="outline"
              size="sm"
              className="max-md:h-11"
              disabled={send.isPending}
              onClick={() => ask(q)}
            >
              {q}
            </Button>
          ))}
        </div>
      </div>
    ) : (
      <MessageList
        items={items}
        prompts={[]}
        chatId={key}
        busy={busy}
        busySince={null}
        ended={false}
        loaded
        hasEarlier={false}
        loadingEarlier={false}
        onLoadEarlier={() => {}}
        onSendToClaude={async () => false}
        startLabel="Start of review"
      />
    );

  const composer = (
    <div className="flex shrink-0 flex-col gap-2 border-t p-3">
      {unavailable && (
        <Alert variant="destructive">
          <AlertDescription>Claude Code isn&apos;t available.</AlertDescription>
        </Alert>
      )}
      <Textarea
        ref={box}
        aria-label="Ask a question about this review"
        placeholder="Ask about what happened…"
        rows={2}
        className="max-h-40 min-h-16 resize-none"
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKey}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Select value={picked} onValueChange={(v) => setModel(v as ReviewModel)}>
          <SelectTrigger size="sm" className="max-md:h-11" aria-label="Model">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {MODELS.map((m) => (
              <SelectItem key={m.value} value={m.value}>
                {m.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {cost && <span className="text-xs text-muted-foreground">{cost}</span>}
        <span className="flex-1" />
        {busy && (
          <Button
            variant="outline"
            size="sm"
            className="max-md:h-11"
            disabled={stop.isPending}
            onClick={() => stop.mutate()}
          >
            <SquareIcon /> Stop
          </Button>
        )}
        <Button
          size="sm"
          className="max-md:h-11"
          disabled={busy || send.isPending || !text.trim()}
          onClick={() => ask(text)}
        >
          Send
        </Button>
      </div>
    </div>
  );

  const happened = (
    <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
      <WhatHappened target={target} header={header} onAsk={fill} />
    </div>
  );
  const asking = (
    <>
      {conversation}
      {composer}
    </>
  );

  return (
    <div className="flex min-h-0 w-full flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b px-3 py-2">
        <Button asChild size="sm" variant="ghost" className="w-fit max-md:h-11">
          <a href={REVIEW_HASH}>
            <ArrowLeftIcon /> All reviews
          </a>
        </Button>
        <h1 className="min-w-0 break-words text-base font-semibold">{header.title}</h1>
        <Badge variant="secondary">{header.kind === 'task' ? 'Task' : 'Chat'}</Badge>
        {header.step && <Badge variant="outline">{stepName(header.step)}</Badge>}
        {header.running && <Badge>Running</Badge>}
        <span className="text-xs text-muted-foreground">{header.project}</span>
        <span className="ml-auto" />
        {wide && (
          <Button
            size="sm"
            variant={drawer ? 'secondary' : 'ghost'}
            aria-expanded={drawer}
            onClick={() => setDrawer(!drawer)}
          >
            <ListTreeIcon /> What happened
          </Button>
        )}
        <Button asChild size="sm" variant="ghost" className="w-fit max-md:h-11">
          <a href={header.chatId ? chatHash(header.chatId) : USAGE_HASH}>
            {header.chatId ? 'Open chat' : 'Usage'}
          </a>
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="More"
              title="More"
              className="max-md:size-11"
            >
              <MoreHorizontalIcon />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem disabled={busy} onSelect={() => setConfirmOpen(true)}>
              Start over
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => setReadOpen(true)}>What it can read</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {wide ? (
        <>
          <section aria-labelledby="review-ask" className="flex min-h-0 min-w-0 flex-1 flex-col">
            <h2 id="review-ask" className="sr-only">
              Ask Claude
            </h2>
            {asking}
          </section>
          <Sheet open={drawer} onOpenChange={setDrawer}>
            <SheetContent
              side="right"
              className="flex w-[min(560px,92vw)] flex-col gap-0 p-0 sm:max-w-none"
            >
              <SheetHeader className="shrink-0 border-b">
                <SheetTitle>What happened</SheetTitle>
                <SheetDescription className="sr-only">
                  Tokens, cost, agents, tools and steps of this {header.kind}.
                </SheetDescription>
              </SheetHeader>
              <div className="flex min-h-0 flex-1 flex-col">{happened}</div>
            </SheetContent>
          </Sheet>
        </>
      ) : (
        <Tabs
          value={tab}
          onValueChange={(v) => setTab(v as 'what' | 'ask')}
          className="min-h-0 flex-1 gap-0"
        >
          <TabsList
            variant="line"
            className="h-auto w-full shrink-0 justify-start gap-0 border-b p-0 group-data-horizontal/tabs:h-auto"
          >
            <TabsTrigger
              value="what"
              className="h-auto min-h-11 flex-1 rounded-none text-foreground/75"
            >
              What happened
            </TabsTrigger>
            <TabsTrigger
              value="ask"
              className="h-auto min-h-11 flex-1 rounded-none text-foreground/75"
            >
              Ask Claude
            </TabsTrigger>
          </TabsList>
          <TabsContent value="what" className="flex min-h-0 flex-col">
            {happened}
          </TabsContent>
          <TabsContent value="ask" className="flex min-h-0 flex-col">
            {asking}
          </TabsContent>
        </Tabs>
      )}

      <Dialog open={readOpen} onOpenChange={setReadOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>What it can read</DialogTitle>
            <DialogDescription>
              Claude reads these, read-only, and only when you ask.
            </DialogDescription>
          </DialogHeader>
          <ul className="flex max-h-72 flex-col gap-1 overflow-y-auto text-sm">
            {readable.map((r) => (
              <li key={`${r.label}:${r.path}`} className="break-all">
                <span className="font-medium">{r.label}:</span>
                <span className="text-muted-foreground"> {r.path}</span>
              </li>
            ))}
          </ul>
        </DialogContent>
      </Dialog>

      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>Start over?</DialogTitle>
            <DialogDescription>
              This removes the review conversation for this {header.kind}. The next question starts
              a new one. The task or chat itself is not touched.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={startOver.isPending}
              onClick={() =>
                startOver.mutate(undefined, {
                  onSettled: () => setConfirmOpen(false),
                })
              }
            >
              Start over
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
