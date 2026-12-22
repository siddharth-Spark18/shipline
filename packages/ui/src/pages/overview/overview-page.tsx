import { useMemo, useRef, useState, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { FolderIcon, MoreHorizontalIcon } from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/cn';
import { DOT_CLASS, DOT_LABEL } from '@/components/app-sidebar';
import { STATE_LABEL } from '@/components/banners';
import { WAITING_LABEL } from '@/components/chat-row';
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
import { StepTrail } from '@/components/stage-dots';
import { api, getCurrentRepo, setCurrentRepo } from '@/lib/api';
import { desktop, isDesktop, useIsApp } from '@/lib/desktop';
import { queryKeys } from '@/lib/events';
import { useOverview } from '@/lib/queries';
import type { Overview } from '@/lib/types';
import { WorkflowExportDialog } from '@/pages/chat/workflow-export-dialog';

type Card = Overview['projects'][number];

function Section({
  title,
  count,
  children,
}: {
  title: string;
  count?: number;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-section-title flex items-center gap-2">
        {title}
        {count !== undefined && count > 0 && (
          <Badge variant="secondary" className="h-4 px-1.5 text-[10px]">
            {count}
          </Badge>
        )}
      </h2>
      {children}
    </section>
  );
}

const rowClass =
  'flex min-h-12 w-full min-w-0 items-center gap-2 rounded-lg border bg-card px-3 py-2 text-left text-sm hover:bg-muted active:bg-muted';

/** The step a task is at. */
const currentStep = (steps: Overview['tasks'][number]['steps']) =>
  steps.find((s) => s.status === 'current') ?? steps.find((s) => s.status === 'pending');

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

/** What a project that isn't ok says in the Health section: "acme-shop: the folder is gone". */
function healthLine(p: Card): string {
  if (p.state === 'missing') return `${p.name}: the folder is gone`;
  const why = p.message ?? STATE_LABEL[p.state];
  return why ? `${p.name}: ${why}` : `${p.name}: needs a look`;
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
 * `#/all`: what needs you across projects (only when something does), one card per project (worktrees grouped under their
 * repo), the tasks in progress (only when there are any) and the projects that aren't healthy (only when one isn't). It reads
 * GET /api/overview, which never opens a repo.
 */
export function OverviewPage({
  onOpenFolder,
  onOpenChat,
  onNewChat,
  onSetup,
}: {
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
  const unhealthy = projects.filter((p) => p.dot !== 'green');
  const tasksByProject = new Map<string, typeof tasks>();
  for (const t of tasks) tasksByProject.set(t.repoId, [...(tasksByProject.get(t.repoId) ?? []), t]);
  const cardProps = {
    onNewChat,
    onSetup,
    onRemove: setRemoving,
    onUpdateWorkflow: openUpdate,
  };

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

      {needsYou.length > 0 && (
        <Section title="Needs you" count={needsYou.length}>
          <ul className="flex flex-col gap-2">
            {needsYou.map((n) => (
              <li key={`${n.repoId}:${n.chatId}`}>
                <button type="button" className={rowClass} onClick={() => onOpenChat(n.chatId)}>
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate font-medium">{n.title || 'Untitled chat'}</span>
                    <span className="text-meta truncate">
                      {n.repoName} · {WAITING_LABEL[n.reason]}
                    </span>
                  </div>
                  <Badge className="h-4 px-1.5 text-[10px]">Needs you</Badge>
                </button>
              </li>
            ))}
          </ul>
        </Section>
      )}

      {projects.length === 0 ? (
        <EmptyState
          icon={<FolderIcon />}
          title="No projects yet"
          description={
            onOpenFolder
              ? 'Open a folder with your code'
              : 'Run `shipline init` or `shipline ui` in a repo.'
          }
          action={onOpenFolder && <Button onClick={onOpenFolder}>Open folder…</Button>}
        />
      ) : (
        <Section title="Projects" count={projects.length}>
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
        </Section>
      )}

      {tasks.length > 0 && (
        <Section title="Tasks in progress" count={tasks.length}>
          <div className="flex flex-col gap-3">
            {projects
              .filter((p) => tasksByProject.has(p.id))
              .map((p) => (
                <div key={p.id} className="flex flex-col gap-2">
                  <h3 className="text-meta truncate">
                    {p.name}
                    {p.branch ? ` · ${p.branch}` : ''}
                  </h3>
                  <ul className="flex flex-col gap-2">
                    {(tasksByProject.get(p.id) ?? []).map((t) => {
                      const step = currentStep(t.steps);
                      return (
                        <li key={t.dir}>
                          <button
                            type="button"
                            className={rowClass}
                            onClick={() => onNewChat(t.repoId)}
                          >
                            <div className="flex min-w-0 flex-1 flex-col gap-1">
                              <span className="truncate font-medium">{t.title || t.slug}</span>
                              <span className="text-meta truncate">
                                {t.type ?? 'task'}
                                {step ? ` · ${step.name}` : ''}
                              </span>
                            </div>
                            <StepTrail steps={t.steps} />
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              ))}
          </div>
        </Section>
      )}

      {unhealthy.length > 0 && (
        <Section title="Health">
          <ul className="flex flex-col gap-1 text-sm">
            {unhealthy.map((p) => (
              <li key={p.id}>{healthLine(p)}</li>
            ))}
          </ul>
        </Section>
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
                : 'This only forgets the project here. The folder, its Shipline files and its task data stay where they are, and `shipline init`, `ui` or `upgrade` in it adds it back.'}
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
