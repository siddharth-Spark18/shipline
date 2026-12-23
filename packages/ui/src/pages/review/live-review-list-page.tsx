import { useMemo, useState } from 'react';
import {
  AlertTriangleIcon,
  CircleCheckIcon,
  GitBranchIcon,
  InboxIcon,
  MessageSquareIcon,
} from 'lucide-react';
import { cn } from '@/lib/cn';
import { EmptyState } from '@/components/empty-state';
import { Page, PageHeader } from '@/components/page';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { isDesktop } from '@/lib/desktop';
import { BUILTIN_STEPS } from '@/lib/flow';
import { useLiveReviewList, useLiveReviewSettings, useProjects } from '@/lib/queries';
import { reviewChatHash, reviewListHash, reviewTaskHash } from '@/lib/routes';
import type { LiveReviewListItem } from '@/lib/types';
import { fmtCost, fmtTokens, fmtWhen } from '@/lib/usage';
import { AutoControls } from '@/pages/review/live-review-settings';
import { Segmented } from '@/pages/settings/settings-row';

const ALL_PROJECTS = '__all__';

/** The filters as the address's query string: `repo=<id>&q=<text>&show=all`, without the empty ones. */
const searchOf = (repo: string | null, q: string, all: boolean) => {
  const p = new URLSearchParams();
  if (repo) p.set('repo', repo);
  if (q) p.set('q', q);
  if (all) p.set('show', 'all');
  return p.toString();
};

const hrefOf = (i: LiveReviewListItem) =>
  i.kind === 'task'
    ? reviewTaskHash(i.repoId, i.slug ?? '')
    : reviewChatHash(i.repoId, i.chatId ?? '');

const matches = (i: LiveReviewListItem, q: string) => {
  const needle = q.trim().toLowerCase();
  if (!needle) return true;
  return [i.title, i.slug ?? '', i.chatId ?? ''].some((v) => v.toLowerCase().includes(needle));
};

/** "With reviews": a task or chat that has a review or a problem. */
const hasReview = (i: LiveReviewListItem) => i.review !== null || i.auto !== null;

/**
 * `#/review[?repo=<id>&q=<text>&show=all]`: the Live review list. By default the tasks and chats that have a review or a
 * problem ("With reviews"); "All" adds every other task (open, finished, abandoned) and every chat that has no task, of every
 * project, newest activity first. Each row opens its Live review. The project, the search and the filter are kept in the
 * address. Refetched when the server says a task, a chat or a review changed (lib/events.ts).
 */
export function LiveReviewListPage({ search }: { search: string }) {
  // Settings > Live review has these in the app's own window; a phone paired to the app has no Settings, so it keeps them here.
  const inApp = isDesktop();
  const params = useMemo(() => new URLSearchParams(search), [search]);
  const repo = params.get('repo') || null;
  const showAll = params.get('show') === 'all';
  // The search box is local state, written to the address without a history entry (a keystroke is not a page).
  const [text, setText] = useState(params.get('q') ?? '');
  const list = useLiveReviewList();
  const projects = useProjects();
  const settings = useLiveReviewSettings();

  const options = useMemo(
    () =>
      (projects.data ?? [])
        .filter((p) => !p.worktreeOf)
        .map((p) => [p.id, p.name] as const)
        .sort((a, b) => a[1].localeCompare(b[1])),
    [projects.data],
  );

  const go = (nextRepo: string | null, nextText: string, all: boolean) => {
    window.location.hash = reviewListHash(searchOf(nextRepo, nextText, all));
  };
  const setText2 = (v: string) => {
    setText(v);
    window.history.replaceState(null, '', reviewListHash(searchOf(repo, v, showAll)));
  };

  const items = list.data?.items;
  const shown = useMemo(
    () =>
      (items ?? []).filter(
        (i) => (showAll || hasReview(i)) && (!repo || i.repoId === repo) && matches(i, text),
      ),
    [items, repo, text, showAll],
  );

  return (
    <Page width="wide" className="flex flex-col gap-4">
      <PageHeader
        className="mb-0"
        title="Live review"
        description="Ask Claude what happened in any task or chat. Pick one to open its review."
      />
      <div className="flex flex-wrap items-center gap-2">
        <Segmented
          label="Show"
          value={showAll ? 'all' : 'reviews'}
          options={[
            { value: 'reviews', label: 'With reviews' },
            { value: 'all', label: 'All' },
          ]}
          onChange={(v) => go(repo, text, v === 'all')}
        />
        <Select
          value={repo ?? ALL_PROJECTS}
          onValueChange={(id) => go(id === ALL_PROJECTS ? null : id, text, showAll)}
        >
          <SelectTrigger size="sm" className="max-md:h-11" aria-label="Project">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL_PROJECTS}>All projects</SelectItem>
            {options.map(([id, name]) => (
              <SelectItem key={id} value={id}>
                {name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Input
          type="search"
          value={text}
          onChange={(e) => setText2(e.target.value)}
          placeholder="Search by title, task or chat"
          aria-label="Search tasks and chats"
          className="w-full max-w-sm max-md:h-11"
        />
        {/* The app has the mode in Settings > Live review; the CLI's browser UI has no Settings page. It shares the filters' line. */}
        {!inApp && settings.data && (
          <div className="md:ml-auto">
            <AutoControls settings={settings.data} />
          </div>
        )}
      </div>

      {list.error ? (
        <Alert variant="destructive">
          <AlertDescription className="flex flex-wrap items-center gap-2">
            {`Could not load the list: ${list.error.message}`}
            <Button variant="outline" size="sm" onClick={() => void list.refetch()}>
              Retry
            </Button>
          </AlertDescription>
        </Alert>
      ) : !items ? (
        <div className="flex flex-col gap-1" aria-busy="true" aria-label="Loading the list">
          {[0, 1, 2, 3].map((n) => (
            <Skeleton key={n} className="h-9 rounded-lg" />
          ))}
        </div>
      ) : shown.length === 0 && !text.trim() && !repo ? (
        showAll ? (
          <EmptyState
            icon={<InboxIcon />}
            title="No tasks or chats yet"
            description="Start a chat and it shows up here."
          />
        ) : (
          <EmptyState
            icon={<InboxIcon />}
            title="No reviews yet"
            description={
              inApp
                ? 'Open a chat and ask what happened, or turn on automatic reviews in Settings > Live review.'
                : 'Open a chat and ask what happened, or turn on Auto above.'
            }
            action={
              <Button variant="outline" onClick={() => go(repo, text, true)}>
                Show all chats
              </Button>
            }
          />
        )
      ) : shown.length === 0 ? (
        <p role="status" className="text-meta">
          Nothing matches.
        </p>
      ) : (
        <ul className="flex flex-col gap-2" aria-label="Tasks and chats">
          {shown.map((i) => (
            <li key={`${i.kind}~${i.repoId}~${i.kind === 'task' ? i.slug : i.chatId}`}>
              <Row item={i} />
            </li>
          ))}
        </ul>
      )}
    </Page>
  );
}

const STATUS_LABEL: Record<LiveReviewListItem['status'], string> = {
  running: 'Running',
  open: 'Open',
  finished: 'Finished',
  abandoned: 'Abandoned',
  ended: 'Ended',
};

/** A task's current step as its name (a built-in id has one; any other id is shown as it is). */
const stepName = (id: string | null) =>
  id ? (BUILTIN_STEPS.find((s) => s.id === id)?.name ?? id) : null;

/** The verdict as a chip: icon and words, so it is never colour alone ("Problem found" or "OK"); nothing without a review. */
function VerdictChip({ auto }: { auto: LiveReviewListItem['auto'] }) {
  if (!auto) return null;
  if (auto.verdict === 'ok') {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium text-stage-done">
        <CircleCheckIcon className="size-3" aria-hidden />
        OK
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-warning px-2 py-0.5 text-xs font-medium text-warning">
      <AlertTriangleIcon className="size-3" aria-hidden />
      Problem found
    </span>
  );
}

/**
 * One row, two lines: the title; then the project, Task or Chat with its step, the status and the date. A problem adds its
 * summary (text) on a line of its own. The verdict, cost and tokens are on the right. The cost is the task's or chat's own.
 */
function Row({ item }: { item: LiveReviewListItem }) {
  const when = fmtWhen(item.lastActivity);
  const problem = item.auto?.verdict === 'problem' ? item.auto : null;
  const step = item.stepName || stepName(item.step);
  return (
    <a
      href={hrefOf(item)}
      className={cn(
        'flex min-h-11 items-center gap-3 rounded-lg border bg-card px-3 py-2 text-sm hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring',
        problem && 'border-l-2 border-l-warning',
      )}
    >
      <span
        aria-hidden
        className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground max-sm:hidden"
      >
        {item.kind === 'task' ? (
          <GitBranchIcon className="size-4" />
        ) : (
          <MessageSquareIcon className="size-4" />
        )}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span
          className={cn('truncate', problem?.unseen ? 'font-bold' : 'font-medium')}
          title={item.title}
        >
          {item.title}
        </span>
        <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          <Badge variant="outline" className="max-w-32 shrink-0 truncate">
            {item.project}
          </Badge>
          <span>
            {item.kind === 'task' ? 'Task' : 'Chat'}
            {step ? ` · ${step}` : ''}
          </span>
          <Badge variant="secondary" className="h-4 px-1.5 text-[10px]">
            {STATUS_LABEL[item.status]}
          </Badge>
          {when && <span className="tabular-nums">{when}</span>}
        </span>
        {problem?.summary && (
          <span className="flex min-w-0 items-start gap-1.5 text-xs">
            <AlertTriangleIcon className="mt-0.5 size-3 shrink-0" aria-hidden />
            <span className="min-w-0 break-words">{problem.summary}</span>
          </span>
        )}
      </span>
      <span className="flex shrink-0 flex-col items-end gap-1 sm:flex-row sm:items-center sm:gap-3">
        <VerdictChip auto={item.auto} />
        {item.usage && (
          <span className="flex items-baseline gap-2 tabular-nums">
            <span className="font-medium">{fmtCost(item.usage.costUsd)}</span>
            <span className="text-meta text-xs max-sm:hidden">
              {fmtTokens(item.usage.tokens)} tokens
            </span>
          </span>
        )}
      </span>
    </a>
  );
}
