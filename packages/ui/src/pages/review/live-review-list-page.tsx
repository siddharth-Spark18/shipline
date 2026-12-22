import { useMemo, useState } from 'react';
import { InboxIcon } from 'lucide-react';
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
import { useLiveReviewList, useLiveReviewSettings, useProjects } from '@/lib/queries';
import { reviewChatHash, reviewListHash, reviewTaskHash } from '@/lib/routes';
import type { LiveReviewListItem } from '@/lib/types';
import { fmtCost, fmtWhen } from '@/lib/usage';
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
      {/* The app has these in Settings > Live review; the CLI's browser UI has no Settings page. */}
      {!inApp && settings.data && <AutoControls settings={settings.data} />}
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
        <ul className="flex flex-col" aria-label="Tasks and chats">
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

/** The review's state in a row: "Problem" (amber, the summary for screen readers and the tooltip), "OK" (green) or nothing. */
function ReviewState({ auto }: { auto: LiveReviewListItem['auto'] }) {
  if (!auto) return null;
  if (auto.verdict === 'ok') return <span className="text-stage-done text-xs font-medium">OK</span>;
  return (
    <span className="text-xs font-medium text-warning" title={auto.summary ?? undefined}>
      Problem
      {auto.summary && <span className="sr-only">{`: ${auto.summary}`}</span>}
    </span>
  );
}

/** One compact row (about 36px): the title, the project, the time, the review state and the cost. */
function Row({ item }: { item: LiveReviewListItem }) {
  const when = fmtWhen(item.lastActivity);
  const unseenProblem = item.auto?.verdict === 'problem' && item.auto.unseen;
  return (
    <a
      href={hrefOf(item)}
      className="flex min-h-9 items-center gap-3 rounded-lg px-2 py-1.5 text-sm hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring max-md:min-h-11"
    >
      <span className={cn('min-w-0 flex-1 truncate', unseenProblem ? 'font-bold' : 'font-medium')}>
        {item.title}
      </span>
      <Badge variant="outline" className="max-w-32 shrink-0 truncate max-sm:hidden">
        {item.project}
      </Badge>
      {when && <span className="text-meta shrink-0 tabular-nums max-md:hidden">{when}</span>}
      <span className="w-14 shrink-0 text-right">
        <ReviewState auto={item.auto} />
      </span>
      <span className="text-meta w-14 shrink-0 text-right tabular-nums max-sm:hidden">
        {item.usage ? fmtCost(item.usage.costUsd) : ''}
      </span>
    </a>
  );
}
