import { useMemo, useRef, useState, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { AlertTriangleIcon, BellIcon, FolderIcon, MoreHorizontalIcon } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/cn';
import { DOT_CLASS, DOT_LABEL } from '@/components/app-sidebar';
import { STATE_LABEL } from '@/components/banners';
import { EmptyState } from '@/components/empty-state';
import { IconButton } from '@/components/icon-button';
import { Page, PageHeader } from '@/components/page';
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
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { api, getCurrentRepo, setCurrentRepo } from '@/lib/api';
import { desktop, isDesktop, useIsApp } from '@/lib/desktop';
import { queryKeys } from '@/lib/events';
import { useOverview } from '@/lib/queries';
import { ALL_TABS, type AllTab } from '@/lib/routes';
import type { Overview } from '@/lib/types';
import { NeedsYou } from '@/pages/overview/needs-you';
import { TaskBoard } from '@/pages/overview/task-board';
import { WorkflowExportDialog } from '@/pages/chat/workflow-export-dialog';

type Card = Overview['projects'][number];

const ALL_FILTER = '__all__';

/** A long path with its middle cut out (`~/Projects/…/acme-shop`): the start says where, the end says which. */
function middleTruncate(path: string, max = 38): string {
  if (path.length <= max) return path;
  const keep = max - 1;
  const tail = Math.ceil(keep * 0.55);
  return `${path.slice(0, keep - tail)}…${path.slice(path.length - tail)}`;
}

interface Group {
  key: string;
  label: string;
  items: Card[];
}

/** Worktrees of one repo share a `group` (git's common dir) and sit together under the repo's folder name. */
function groupProjects(projects: Card[]): Group[] {
  const groups = new Map<string, Group>();
  for (const p of projects) {
    const key = p.group ?? `solo:${p.id}`;
    const g = groups.get(key) ?? { key, label: p.groupName ?? p.name, items: [] };
    g.items.push(p);
    groups.set(key, g);
  }
  return [...groups.values()]
    .map((g) => ({ ...g, items: [...g.items].sort((a, b) => a.root.localeCompare(b.root)) }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

/** The problem a project card writes out (text with an icon, never colour alone), or null when it has none. */
function problemOf(p: Card): string | null {
  if (p.state === 'missing') return 'The folder is gone';
  if (p.state !== 'ok' && p.state !== 'install')
    return p.message ?? STATE_LABEL[p.state] ?? 'Needs a look';
  if (p.committedOlder)
    return "Its committed Shipline is older than this app's. Update workflow… is in the menu.";
  if (p.message) return p.message;
  if (p.dot !== 'green') return 'Needs a look';
  return null;
}

function ProjectCard({
  p,
  onNewChat,
  onSetup,
  onRemove,
  onUpdateWorkflow,
}: {
  p: Card;
  onNewChat: (id: string) => void;
  onSetup: (id: string) => void;
  onRemove: (p: Card) => void;
  onUpdateWorkflow: (p: Card) => void;
}) {
  const state = STATE_LABEL[p.state];
  const problem = problemOf(p);
  const inApp = useIsApp();
  const where = p.displayRoot ?? p.root;
  const canSettings = p.state === 'ok' || p.state === 'install';
  const reveal = () => {
    void desktop()
      ?.revealInFinder(p.root)
      .then((shown) => {
        if (!shown) toast.error('That folder no longer exists.');
      })
      .catch(() => toast.error("Couldn't open Finder."));
  };
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-xl border bg-card p-4 text-sm">
      <div className="flex min-w-0 items-center gap-2">
        <span
          role="img"
          aria-label={DOT_LABEL[p.dot]}
          title={DOT_LABEL[p.dot]}
          className={cn('size-2.5 shrink-0 rounded-full', DOT_CLASS[p.dot])}
        />
        <span className="min-w-0 truncate font-medium">{p.name}</span>
        {p.committedOlder && (
          <span
            role="img"
            aria-label="Its committed Shipline is older"
            title="Its committed Shipline is older than this app's. Update workflow… in the menu."
            className="size-2 shrink-0 rounded-full bg-warning"
          />
        )}
        {p.mode === 'machine' && !inApp && (
          <Badge variant="secondary" className="h-4 px-1.5 text-[10px]">
            machine
          </Badge>
        )}
        {p.branch && <span className="text-meta min-w-0 truncate">{p.branch}</span>}
        {p.waiting > 0 && (
          <Badge
            className="ml-auto h-4 min-w-4 px-1.5 text-[10px]"
            aria-label={`${p.waiting} waiting for you`}
          >
            {p.waiting}
          </Badge>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <IconButton
              label={`More for ${p.name}`}
              icon={<MoreHorizontalIcon />}
              className={cn('shrink-0', p.waiting === 0 && 'ml-auto')}
            />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            {canSettings && (
              <DropdownMenuItem onSelect={() => onSetup(p.id)}>
                {isDesktop() ? 'Settings' : 'Setup'}
              </DropdownMenuItem>
            )}
            {isDesktop() && <DropdownMenuItem onSelect={reveal}>Reveal in Finder</DropdownMenuItem>}
            {inApp && p.committedOlder && (
              <DropdownMenuItem onSelect={() => onUpdateWorkflow(p)}>
                Update workflow…
              </DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onSelect={() => onRemove(p)}>
              Remove from list
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <div className="text-meta truncate font-mono text-xs" title={p.root}>
        {middleTruncate(where)}
      </div>
      {(state || p.unfinished > 0 || (!inApp && p.upgradeAvailable)) && (
        <div className="flex flex-wrap items-center gap-x-3 text-xs text-muted-foreground">
          {state && (
            <span className={cn(p.state !== 'install' && 'text-destructive')}>{state}</span>
          )}
          {p.state === 'ok' && p.unfinished > 0 && (
            <span>
              {p.unfinished} {p.unfinished === 1 ? 'task' : 'tasks'} in progress
            </span>
          )}
          {!inApp && p.upgradeAvailable && (
            <span className="text-notice-reminder">Upgrade available</span>
          )}
        </div>
      )}
      {problem && (
        <p className="flex items-start gap-1.5 text-xs text-muted-foreground">
          <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden />
          <span className="min-w-0 break-words">{problem}</span>
        </p>
      )}
      {p.note && <div className="text-meta">{p.note}</div>}
      <div className="mt-auto flex flex-wrap gap-2 pt-1">
        {p.state === 'ok' ? (
          <Button size="sm" onClick={() => onNewChat(p.id)}>
            New chat
          </Button>
        ) : p.state === 'missing' ? (
          <Button size="sm" onClick={() => onRemove(p)}>
            Remove from list
          </Button>
        ) : (
          <Button size="sm" onClick={() => onSetup(p.id)}>
            {inApp ? 'Open settings' : p.state === 'install' ? 'Set up' : 'Open setup'}
          </Button>
        )}
      </div>
    </div>
  );
}

/**
 * `#/all`: three tabs (Board, Projects, Needs you), each with a count. The Board has a column per checkpoint with the unfinished
 * tasks of every project; Projects is one card per project (worktrees grouped under their repo, a problem written on its
 * card); Needs you lists every waiting chat. The tab and the Board's project filter are in the address. It reads
 * GET /api/overview, which never opens a repo.
 */
export function OverviewPage({
  tab,
  project,
  onTab,
  onOpenFolder,
  onOpenChat,
  onNewChat,
  onSetup,
}: {
  tab: AllTab;
  /** The Board's project filter from the address; an id that is not a project shows all. */
  project: string | null;
  onTab: (tab: AllTab, project: string | null) => void;
  /** The desktop app's native "Open Folder…" (absent in a browser). */
  onOpenFolder?: () => void;
  onOpenChat: (chatId: string) => void;
  onNewChat: (repoId: string) => void;
  onSetup: (repoId: string) => void;
}) {
  const queryClient = useQueryClient();
  const overview = useOverview();
  const [removing, setRemoving] = useState<Card | null>(null);
  // "Update workflow…": the export dialog works on the current repo, which on this page is the card's project while it is open.
  const [updating, setUpdating] = useState<Card | null>(null);
  const previousRepo = useRef<string | null>(null);
  if (updating) setCurrentRepo(updating.id);
  const openUpdate = (p: Card) => {
    previousRepo.current = getCurrentRepo();
    setUpdating(p);
  };
  const remove = useMutation({
    mutationFn: (id: string) => api.removeProject(id),
    onSuccess: () => {
      setRemoving(null);
      void queryClient.invalidateQueries({ queryKey: queryKeys.projects });
      void queryClient.invalidateQueries({ queryKey: queryKeys.overview });
      void queryClient.invalidateQueries({ queryKey: queryKeys.allChats });
      void queryClient.invalidateQueries({ queryKey: queryKeys.health });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Couldn't remove this project"),
  });
  const groups = useMemo(() => groupProjects(overview.data?.projects ?? []), [overview.data]);
  const solos = groups.filter((g) => g.items.length === 1).flatMap((g) => g.items);
  const multis = groups.filter((g) => g.items.length > 1);
  const gridClass = 'grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3';

  if (overview.isPending) return <p className="p-4 text-sm text-muted-foreground">Loading...</p>;
  if (overview.error || !overview.data) {
    return (
      <p className="p-4 text-sm text-destructive">
        {overview.error?.message ?? 'Could not load the overview.'}
      </p>
    );
  }
  const { needsYou, projects, tasks } = overview.data;
  const cardProps = {
    onNewChat,
    onSetup,
    onRemove: setRemoving,
    onUpdateWorkflow: openUpdate,
  };
  // The filter only counts when it names a project; the tab counts ignore it.
  const filter = project && projects.some((p) => p.id === project) ? project : null;
  const shownTasks = filter ? tasks.filter((t) => t.repoId === filter) : tasks;
  const countBadge = (n: number) =>
    n > 0 ? (
      <Badge variant="secondary" className="h-4 px-1.5 text-[10px]">
        {n}
      </Badge>
    ) : null;

  return (
    <Page width="wide" className="flex flex-col gap-6">
      <PageHeader
        className="mb-0"
        title="All projects"
        actions={
          onOpenFolder && (
            <Button variant="soft" onClick={onOpenFolder}>
              Open folder…
            </Button>
          )
        }
      />

      {projects.length === 0 ? (
        <EmptyState
          icon={<FolderIcon />}
          title="No projects yet"
          description={
            onOpenFolder
              ? 'Open a folder with your code'
              : 'Open a folder in the Shipline app on your Mac.'
          }
          action={onOpenFolder && <Button onClick={onOpenFolder}>Open folder…</Button>}
        />
      ) : (
        <Tabs
          value={ALL_TABS.includes(tab) ? tab : 'board'}
          onValueChange={(v) => onTab(v as AllTab, filter)}
          className="gap-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <TabsList className="max-md:h-11" aria-label="All projects views">
              <TabsTrigger value="board" className="text-foreground/75 max-md:min-h-9">
                Board {countBadge(tasks.length)}
              </TabsTrigger>
              <TabsTrigger value="projects" className="text-foreground/75 max-md:min-h-9">
                Projects {countBadge(projects.length)}
              </TabsTrigger>
              <TabsTrigger value="needs" className="text-foreground/75 max-md:min-h-9">
                {needsYou.length > 0 && <BellIcon aria-hidden />}
                Needs you {countBadge(needsYou.length)}
              </TabsTrigger>
            </TabsList>
            {tab === 'board' && projects.length >= 2 && (
              <div className="flex items-center gap-2 text-sm">
                <span id="board-project-label" className="text-meta">
                  Project
                </span>
                <Select
                  value={filter ?? ALL_FILTER}
                  onValueChange={(id) => onTab('board', id === ALL_FILTER ? null : id)}
                >
                  <SelectTrigger
                    size="sm"
                    className="max-md:h-11"
                    aria-labelledby="board-project-label"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={ALL_FILTER}>All projects</SelectItem>
                    {projects.map((p) => (
                      <SelectItem key={p.id} value={p.id}>
                        {p.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
          </div>

          <TabsContent value="board">
            {shownTasks.length === 0 ? (
              <p className="py-6 text-sm text-muted-foreground">
                {filter ? 'No tasks in progress in this project.' : 'No tasks in progress.'}
              </p>
            ) : null}
            <TaskBoard
              tasks={shownTasks}
              needsYou={needsYou}
              onOpenChat={onOpenChat}
              onNewChat={onNewChat}
            />
          </TabsContent>

          <TabsContent value="projects">
            <div className="flex flex-col gap-4">
              {/* Projects without worktrees share one grid; a repo with worktrees gets its own labelled grid. */}
              {solos.length > 0 && (
                <div className={gridClass}>
                  {solos.map((p) => (
                    <ProjectCard key={p.id} p={p} {...cardProps} />
                  ))}
                </div>
              )}
              {multis.map((g) => (
                <div key={g.key} className="flex flex-col gap-2">
                  <h3 className="text-meta truncate">{g.label}</h3>
                  <div className={cn(gridClass, 'pl-3')}>
                    {g.items.map((p) => (
                      <ProjectCard key={p.id} p={p} {...cardProps} />
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </TabsContent>

          <TabsContent value="needs">
            <NeedsYou items={needsYou} onOpenChat={onOpenChat} />
          </TabsContent>
        </Tabs>
      )}

      {updating && (
        <WorkflowExportDialog
          open
          onOpenChange={(o) => {
            if (o) return;
            setCurrentRepo(previousRepo.current);
            setUpdating(null);
          }}
          repoName={updating.name}
        />
      )}

      <Dialog
        open={removing !== null}
        onOpenChange={(o) => !remove.isPending && !o && setRemoving(null)}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Remove {removing?.name} from the list?</DialogTitle>
            <DialogDescription>
              {onOpenFolder
                ? 'This only forgets the project here. The folder, its Shipline files and its task data stay where they are. Open the folder again to add it back.'
                : 'This only forgets the project here. The folder, its Shipline files and its task data stay where they are. Open the folder again in the Shipline app to add it back.'}
            </DialogDescription>
          </DialogHeader>
          <code className="rounded bg-muted px-2 py-1 font-mono text-xs break-all">
            {removing?.root}
          </code>
          <DialogFooter>
            <Button variant="outline" disabled={remove.isPending} onClick={() => setRemoving(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={remove.isPending}
              onClick={() => removing && remove.mutate(removing.id)}
            >
              {remove.isPending ? 'Removing...' : 'Remove from list'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Page>
  );
}
