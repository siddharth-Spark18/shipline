import { useEffect, useMemo, useState } from 'react';
import { cn } from 'cn';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import {
  useLiveReviewList,
  useLiveReviewSettings,
  useProjects,
  useSaveLiveReviewSettings,
} from '@/lib/queries';
import { pageDetail } from '@/lib/layout';
import { reviewChatHash, reviewListHash, reviewTaskHash } from '@/lib/routes';
import type { LiveReviewListItem, LiveReviewSettings } from '@/lib/types';
import { fmtCost, fmtTokens, fmtWhen } from '@/lib/usage';

const ALL_PROJECTS = '__all__';
const CAP_MIN = 0.1;
const CAP_MAX = 100;

/** `plan` -> `Plan`, `commit-pr` -> `Commit pr`: a step id as a badge label. */
const stepName = (id: string) => {
  const s = id.replace(/[-_]/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
};

/** The filters as the address's query string: `repo=<id>&q=<text>`, without the empty ones. */
const searchOf = (repo: string | null, q: string) => {
  const p = new URLSearchParams();
  if (repo) p.set('repo', repo);
  if (q) p.set('q', q);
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

function StatusBadge({ item }: { item: LiveReviewListItem }) {
  switch (item.status) {
    case 'running':
      return <Badge>Running</Badge>;
    case 'open':
      return <Badge variant="outline">{item.step ? stepName(item.step) : 'Open'}</Badge>;
    case 'finished':
      return <Badge variant="secondary">Finished</Badge>;
    case 'abandoned':
      return <Badge variant="secondary">Abandoned</Badge>;
    default:
      return <Badge variant="secondary">Ended</Badge>;
  }
}

/** A daily cap as the input shows it: dollars, no trailing zeros. */
const capText = (usd: number) => String(usd);

/** The cap as a number from 0.1 to 100, or null when the text is not one. */
const parseCap = (text: string) => {
  const n = Number(text);
  return text.trim() !== '' && Number.isFinite(n) && n >= CAP_MIN && n <= CAP_MAX ? n : null;
};

/**
 * The mode switch: On demand (the default) or Auto, which reviews each task by itself at a few checkpoints. With Auto on it
 * shows the daily cap (saved on blur or Enter), today's spend and, at the cap, that Auto is paused.
 */
function AutoControls({ settings }: { settings: LiveReviewSettings }) {
  const save = useSaveLiveReviewSettings();
  const [cap, setCap] = useState(capText(settings.dailyCapUsd));
  const [capError, setCapError] = useState<string | null>(null);
  // The server's value wins when it changes (another tab, a saved edit).
  useEffect(() => {
    setCap(capText(settings.dailyCapUsd));
    setCapError(null);
  }, [settings.dailyCapUsd]);

  const commitCap = () => {
    const n = parseCap(cap);
    if (n === null) {
      setCapError(`Enter an amount from $${CAP_MIN} to $${CAP_MAX}.`);
      return;
    }
    setCapError(null);
    if (n !== settings.dailyCapUsd) save.mutate({ dailyCapUsd: n });
  };

  const auto = settings.mode === 'auto';
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span id="live-review-mode" className="text-sm font-medium">
          Live review mode
        </span>
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          spacing={0}
          value={settings.mode}
          onValueChange={(v) => {
            if (v === 'on-demand' || v === 'auto') save.mutate({ mode: v });
          }}
          aria-labelledby="live-review-mode"
        >
          <ToggleGroupItem value="on-demand" className="max-md:h-11">
            On demand
          </ToggleGroupItem>
          <ToggleGroupItem value="auto" className="max-md:h-11">
            Auto
          </ToggleGroupItem>
        </ToggleGroup>
        {auto && (
          <>
            <div className="flex items-center gap-2">
              <Label htmlFor="live-review-cap" className="text-sm">
                Daily cap $
              </Label>
              <Input
                id="live-review-cap"
                type="number"
                inputMode="decimal"
                step={0.5}
                min={CAP_MIN}
                max={CAP_MAX}
                value={cap}
                onChange={(e) => setCap(e.target.value)}
                onBlur={commitCap}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') commitCap();
                }}
                aria-invalid={capError ? true : undefined}
                aria-describedby={capError ? 'live-review-cap-error' : undefined}
                className="w-24 max-md:h-11"
              />
            </div>
            <span className="text-sm text-muted-foreground">
              {`Spent today ${fmtCost(settings.spentTodayUsd)} of ${fmtCost(settings.dailyCapUsd)}`}
            </span>
          </>
        )}
      </div>
      {auto && capError && (
        <p id="live-review-cap-error" role="alert" className="text-sm text-destructive">
          {capError}
        </p>
      )}
      {auto && settings.paused && (
        <p role="status" className="text-sm text-muted-foreground">
          Auto paused: daily cap reached. Starts again at midnight.
        </p>
      )}
      {auto && (
        <p className="text-sm text-muted-foreground">
          Reviews each task when a step ends, when it finishes, and when a chat hits an error. Uses
          Haiku.
        </p>
      )}
    </div>
  );
}

/**
 * `#/review[?repo=<id>&q=<text>]`: the Live review list. Every task (open, finished, abandoned) and every chat that has no task,
 * of every project, newest activity first; each row opens its Live review. The project and the search filter the list here and
 * are kept in the address. Refetched when the server says a task, a chat or a review changed (lib/events.ts).
 */
export function LiveReviewListPage({
  search,
  selected,
}: {
  search: string;
  /**
   * Set when the list stands beside an open review (from 1400px): the address of that review. The list is then a narrow
   * pane: no intro, no project filter, the open review marked, and the search does not touch the address.
   */
  selected?: string;
}) {
  const beside = selected !== undefined;
  const params = useMemo(() => new URLSearchParams(search), [search]);
  const repo = params.get('repo') || null;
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

  const setProject = (id: string) => {
    window.location.hash = reviewListHash(searchOf(id === ALL_PROJECTS ? null : id, text));
  };
  const setText2 = (v: string) => {
    setText(v);
    if (beside) return;
    const hash = reviewListHash(searchOf(repo, v));
    window.history.replaceState(null, '', hash);
  };

  const items = list.data?.items;
  const shown = useMemo(
    () => (items ?? []).filter((i) => (!repo || i.repoId === repo) && matches(i, text)),
    [items, repo, text],
  );

  return (
    <div className={cn('flex flex-col gap-4 p-4', !beside && ['mx-auto', pageDetail])}>
      <h1 className="text-base font-semibold">{beside ? 'All reviews' : 'Live review'}</h1>
      {!beside && (
        <p className="text-sm text-muted-foreground">
          Ask Claude what happened in any task or chat. Pick one to open its review.
        </p>
      )}
      {settings.data && <AutoControls settings={settings.data} />}
      <div className="flex flex-wrap items-center gap-2">
        {!beside && (
          <Select value={repo ?? ALL_PROJECTS} onValueChange={setProject}>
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
        )}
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
        <div className="flex flex-col gap-2" aria-busy="true" aria-label="Loading the list">
          {[0, 1, 2, 3].map((n) => (
            <Skeleton key={n} className="h-20 rounded-xl" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <p role="status" className="text-sm text-muted-foreground">
          No tasks or chats yet.
        </p>
      ) : shown.length === 0 ? (
        <p role="status" className="text-sm text-muted-foreground">
          Nothing matches.
        </p>
      ) : (
        <ul className="flex flex-col gap-2" aria-label="Tasks and chats">
          {shown.map((i) => (
            <li key={`${i.kind}~${i.repoId}~${i.kind === 'task' ? i.slug : i.chatId}`}>
              <Row item={i} current={selected !== undefined && hrefOf(i) === selected} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The last Auto review's verdict: "Problem found" (its summary as the title and for screen readers) or "Auto: OK". */
function AutoBadge({ auto }: { auto: LiveReviewListItem['auto'] }) {
  if (!auto) return null;
  if (auto.verdict === 'ok') return <Badge variant="outline">Auto: OK</Badge>;
  return (
    <Badge variant="destructive" title={auto.summary ?? undefined}>
      Problem found
      {auto.summary && <span className="sr-only">{`: ${auto.summary}`}</span>}
    </Badge>
  );
}

function Row({ item, current }: { item: LiveReviewListItem; current: boolean }) {
  const when = fmtWhen(item.lastActivity);
  return (
    <a
      href={hrefOf(item)}
      aria-current={current ? 'page' : undefined}
      className={cn(
        'flex flex-col gap-1.5 rounded-xl border p-3 hover:bg-accent aria-[current=page]:bg-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring max-md:min-h-11',
      )}
    >
      <span className="flex flex-wrap items-center gap-2">
        <span
          className={cn(
            'min-w-0 break-words text-sm',
            item.auto?.verdict === 'problem' && item.auto.unseen ? 'font-bold' : 'font-medium',
          )}
        >
          {item.title}
        </span>
        <Badge variant="outline">{item.kind === 'task' ? 'Task' : 'Chat'}</Badge>
        <StatusBadge item={item} />
        <AutoBadge auto={item.auto} />
      </span>
      <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
        <span>{item.project}</span>
        {when && <span>{when}</span>}
        <span>
          {item.usage
            ? `${fmtTokens(item.usage.tokens)} tokens · ${fmtCost(item.usage.costUsd)}`
            : 'No usage recorded'}
        </span>
        <span>
          {item.review
            ? `Reviewed ${fmtWhen(item.review.updated)}${
                item.review.costUsd === null ? '' : ` · ${fmtCost(item.review.costUsd)}`
              }`
            : 'No review yet'}
        </span>
      </span>
    </a>
  );
}
