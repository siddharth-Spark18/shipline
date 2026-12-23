import { useEffect, useState, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { projectLabel } from '@/components/chat-row';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { api } from '@/lib/api';
import { desktop, isDesktop, openFolderFromPicker, useIsApp } from '@/lib/desktop';
import { queryKeys } from '@/lib/events';
import { useHealth, useProjects, useWorktrees } from '@/lib/queries';
import { SettingsGroup, SettingsRow } from '@/pages/settings/settings-row';
import { TerminalToggle } from '@/pages/setup/machine-setup';
import type { HealthData, Project, WorktreeRow } from '@/lib/types';

function Section({ title, children }: { title: string; children: ReactNode }) {
  const inApp = useIsApp();
  return (
    <section className="flex flex-col gap-2">
      <h2 className={inApp ? 'text-section-title' : 'text-sm font-semibold'}>{title}</h2>
      {children}
    </section>
  );
}

function Facts({ rows }: { rows: [string, ReactNode][] }) {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-lg border bg-card p-3 text-sm">
      {rows.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-muted-foreground">{k}</dt>
          <dd className="font-mono break-all">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function phoneText(phone: HealthData['machine']['phone']): string {
  if (!phone) return 'unknown';
  if (phone.enabled) return `on, ${phone.url ?? ''}`;
  if (phone.tailscale.state !== 'ok')
    return `off (${phone.tailscale.message || phone.tailscale.state})`;
  return 'off';
}

function MachineSection({ machine }: { machine: HealthData['machine'] }) {
  const c = machine.claude;
  const claudeText = !c.installed
    ? 'not installed'
    : `${c.version ?? 'unknown version'}${c.meetsMinVersion ? '' : ` (needs ${c.minVersion} or newer)`}, ${c.signedIn ? 'signed in' : 'not signed in'}`;
  return (
    <Section title="This machine">
      <Facts
        rows={[
          ['Shipline server', machine.uiVersion],
          // The npm CLI isn't part of the app: the row is for `shipline ui` only.
          ...(isDesktop()
            ? []
            : ([['Started by CLI', machine.cliVersion]] as [string, ReactNode][])),
          ['Claude', claudeText],
          ['Claude path', c.path ?? 'not found'],
          ['Node', machine.node],
          ['GitHub CLI (gh)', machine.gh ?? 'not found'],
          ['Port', String(machine.port)],
          ['Phone access', phoneText(machine.phone)],
        ]}
      />
      <details className="rounded-lg border bg-card p-3 text-sm">
        <summary className="cursor-pointer">
          Server log (last {machine.logTail.length} lines)
        </summary>
        {machine.logTail.length === 0 ? (
          <p className="pt-2 text-muted-foreground">The log is empty.</p>
        ) : (
          <pre className="mt-2 max-h-72 overflow-auto rounded-md border bg-muted p-2 font-mono text-xs whitespace-pre-wrap">
            {machine.logTail.join('\n')}
          </pre>
        )}
      </details>
    </Section>
  );
}

function formatBytes(n: number): string {
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  if (n < 1024 * 1024 * 1024) return `${Math.round(n / (1024 * 1024))} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

/** Remove asks first: a worktree with work that isn't merged or pushed is only removed after a second warning. */
function WorktreesSection() {
  const queryClient = useQueryClient();
  const worktrees = useWorktrees();
  const [target, setTarget] = useState<WorktreeRow | null>(null);
  const remove = useMutation({
    mutationFn: (w: WorktreeRow) => api.removeWorktree(w.repoId, !w.safe),
    onSuccess: (r) => {
      if (r.removed)
        toast.success(r.reason ? `Worktree removed. ${r.reason}` : 'Worktree removed.');
      else toast.error(r.reason ?? 'The worktree was not removed.');
      setTarget(null);
      void queryClient.invalidateQueries({ queryKey: queryKeys.worktrees });
      void queryClient.invalidateQueries({ queryKey: queryKeys.projects });
      void queryClient.invalidateQueries({ queryKey: queryKeys.allChats });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Couldn't remove the worktree"),
  });
  const rows = worktrees.data ?? [];
  return (
    <Section title="Worktrees">
      <p className="text-xs text-muted-foreground">
        Chats started while another chat was running get their own git worktree.
      </p>
      {worktrees.error ? (
        <p className="text-xs text-destructive" role="alert">
          {worktrees.error.message}
        </p>
      ) : rows.length === 0 ? (
        <p className="rounded-lg border border-dashed p-3 text-xs text-muted-foreground">
          No chat worktrees.
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {rows.map((w) => (
            <li
              key={w.repoId}
              className="flex flex-wrap items-center gap-2 rounded-lg border bg-card p-3 text-sm"
            >
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="font-mono text-xs font-medium">{w.branch ?? 'detached HEAD'}</span>
                <span className="font-mono text-xs break-all text-muted-foreground">{w.path}</span>
                <span className="text-xs text-muted-foreground">
                  {formatBytes(w.diskBytes)} ·{' '}
                  {w.chatStatus === 'active' ? 'Chat running' : 'Chat ended'} ·{' '}
                  {w.safe ? 'Safe to remove' : (w.reason ?? 'Has unsaved work')}
                </span>
              </div>
              <Button
                variant="outline"
                size="sm"
                disabled={w.chatStatus === 'active' || remove.isPending}
                title={w.chatStatus === 'active' ? 'End the chat first' : undefined}
                onClick={() => setTarget(w)}
              >
                Remove
                <span className="sr-only"> worktree {w.branch ?? w.path}</span>
              </Button>
            </li>
          ))}
        </ul>
      )}
      <Dialog open={target !== null} onOpenChange={(open) => !open && setTarget(null)}>
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>Remove this worktree?</DialogTitle>
            <DialogDescription>
              {target?.safe
                ? 'Its work is merged, pushed or empty. The folder and its chat branch are removed; the task branch stays.'
                : `${target?.reason ?? 'It has work that is not saved elsewhere'}. Removing it deletes that work.`}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setTarget(null)}>
              Keep it
            </Button>
            <Button
              variant="destructive"
              disabled={remove.isPending}
              onClick={() => target && remove.mutate(target)}
            >
              {target?.safe ? 'Remove' : 'Remove anyway'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Section>
  );
}

/** Projects: the registered repos, each with Remove from list (the folder and its task data stay). */
function ProjectsSection() {
  const queryClient = useQueryClient();
  const projects = useProjects();
  const [target, setTarget] = useState<Project | null>(null);
  const remove = useMutation({
    mutationFn: (id: string) => api.removeProject(id),
    onSuccess: () => {
      setTarget(null);
      void queryClient.invalidateQueries({ queryKey: queryKeys.projects });
      void queryClient.invalidateQueries({ queryKey: queryKeys.overview });
      void queryClient.invalidateQueries({ queryKey: queryKeys.allChats });
      void queryClient.invalidateQueries({ queryKey: queryKeys.health });
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Couldn't remove this project"),
  });
  const rows = (projects.data ?? []).filter((p) => !p.worktreeOf);
  return (
    <Section title="Projects">
      {rows.length === 0 ? (
        <div className="flex flex-col items-start gap-2 rounded-lg border border-dashed p-3 text-xs text-muted-foreground">
          {isDesktop() ? (
            <>
              <p>No projects yet.</p>
              <Button size="sm" onClick={() => void openFolderFromPicker()}>
                Open Folder…
              </Button>
            </>
          ) : (
            <p>No projects yet. Open a folder in the Shipline app on your Mac.</p>
          )}
        </div>
      ) : (
        <ul className="flex flex-col gap-2">
          {rows.map((p) => (
            <li
              key={p.id}
              className="flex flex-wrap items-center gap-2 rounded-lg border bg-card p-3 text-sm"
            >
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="truncate font-medium">{projectLabel(p)}</span>
                <span className="font-mono text-xs break-all text-muted-foreground">{p.root}</span>
              </div>
              <Button
                variant="outline"
                size="sm"
                disabled={remove.isPending}
                onClick={() => setTarget(p)}
              >
                Remove from list
                <span className="sr-only"> {projectLabel(p)}</span>
              </Button>
            </li>
          ))}
        </ul>
      )}
      <Dialog open={target !== null} onOpenChange={(open) => !open && setTarget(null)}>
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>
              Remove {target ? projectLabel(target) : 'this project'} from the list?
            </DialogTitle>
            <DialogDescription>
              {isDesktop()
                ? 'The folder and its task data stay. Open the folder again to add it back.'
                : 'The folder and its task data stay. Open it again in the Shipline app to add it back.'}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setTarget(null)}>
              Keep it
            </Button>
            <Button
              variant="destructive"
              disabled={remove.isPending}
              onClick={() => target && remove.mutate(target.id)}
            >
              Remove from list
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Section>
  );
}

/** Setup > Maintenance: machine-wide housekeeping (the removed Health page's worktrees, projects and machine facts). */
export function MaintenancePage({ machineRepoId }: { machineRepoId?: string }) {
  const health = useHealth();
  return (
    <div className="flex max-w-4xl flex-col gap-6">
      {machineRepoId && <TerminalToggle repoId={machineRepoId} />}
      <WorktreesSection />
      <ProjectsSection />
      {health.isPending ? (
        <p className="text-sm text-muted-foreground">Loading...</p>
      ) : health.error || !health.data ? (
        <p className="text-sm text-destructive" role="alert">
          {health.error?.message ?? 'Could not load this machine.'}
        </p>
      ) : (
        <MachineSection machine={health.data.machine} />
      )}
    </div>
  );
}

/** A value of the diagnostics list: a label and a value that wraps instead of pushing the row wider. */
function DiagRow({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 px-4 py-2.5 text-sm">
      <span className="shrink-0 text-muted-foreground">{label}</span>
      <span className="min-w-0 text-right font-mono text-xs break-all">{value}</span>
    </div>
  );
}

/** The version, and whether the update check found a newer release this session (the check itself runs at launch and from the menu). */
function VersionSection({ uiVersion }: { uiVersion: string | undefined }) {
  const [update, setUpdate] = useState<{ version: string; url: string } | null>(null);
  useEffect(() => desktop()?.onUpdateAvailable(setUpdate), []);
  const version = desktop()?.version || uiVersion;
  return (
    <Section title="Version">
      <SettingsGroup className="bg-background">
        <SettingsRow
          label="App version"
          control={
            <span className="text-muted-foreground">{version ? `Shipline ${version}` : ''}</span>
          }
        />
        <SettingsRow
          label="Updates"
          description={
            update
              ? `Shipline ${update.version} is available.`
              : 'Checked when the app starts, and from Shipline > Check for Updates….'
          }
          control={
            update ? (
              <Button size="sm" onClick={() => void desktop()?.openExternal(update.url)}>
                Download
              </Button>
            ) : undefined
          }
        />
      </SettingsGroup>
    </Section>
  );
}

/** Claude, Node, gh and the port, collapsed until asked for. */
function DiagnosticsSection({ machine }: { machine: HealthData['machine'] }) {
  const c = machine.claude;
  const claudeText = !c.installed
    ? 'not installed'
    : `${c.version ?? 'unknown version'}${c.meetsMinVersion ? '' : ` (needs ${c.minVersion} or newer)`}, ${c.signedIn ? 'signed in' : 'not signed in'}`;
  return (
    <details open className="group">
      <summary className="text-section-title cursor-pointer list-none marker:hidden [&::-webkit-details-marker]:hidden">
        <span className="group-open:hidden">Diagnostics ›</span>
        <span className="hidden group-open:inline">Diagnostics ⌄</span>
      </summary>
      <SettingsGroup className="mt-2 bg-background">
        <DiagRow label="Claude" value={claudeText} />
        <DiagRow label="Claude path" value={c.path ?? 'not found'} />
        <DiagRow label="Node" value={machine.node} />
        <DiagRow label="GitHub CLI (gh)" value={machine.gh ?? 'not found'} />
        <DiagRow label="Port" value={String(machine.port)} />
        <DiagRow label="Phone access" value={phoneText(machine.phone)} />
      </SettingsGroup>
    </details>
  );
}

/** The server log, collapsed. */
function LogSection({ machine }: { machine: HealthData['machine'] }) {
  return (
    <details open className="text-sm">
      <summary className="text-section-title cursor-pointer">
        Server log (last {machine.logTail.length} lines)
      </summary>
      {machine.logTail.length === 0 ? (
        <p className="pt-2 text-muted-foreground">The log is empty.</p>
      ) : (
        <pre
          tabIndex={0}
          role="region"
          aria-label="Server log"
          className="mt-2 max-h-72 overflow-auto rounded-md bg-background p-2 font-mono text-xs break-all whitespace-pre-wrap outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {machine.logTail.join('\n')}
        </pre>
      )}
    </details>
  );
}

/** One of the four cards of About & diagnostics: a tinted block that holds its own section. */
function AboutCard({ children }: { children: ReactNode }) {
  return <div className="min-w-0 rounded-xl bg-muted/50 p-4">{children}</div>;
}

/**
 * Settings > About & diagnostics, in the desktop app: the version and update check, the chat worktrees, the diagnostics
 * (collapsed) and the server log. The projects list is on All projects, so it is not here.
 */
export function AboutDiagnostics() {
  const health = useHealth();
  return (
    // Two by two from 760px of content width (container query), one column below. Diagnostics and the log start open.
    <div className="grid items-start gap-4 @[760px]:grid-cols-2">
      <AboutCard>
        <VersionSection uiVersion={health.data?.machine.uiVersion} />
      </AboutCard>
      <AboutCard>
        <WorktreesSection />
      </AboutCard>
      {health.isPending ? (
        <p className="text-sm text-muted-foreground">Loading...</p>
      ) : health.error || !health.data ? (
        <p className="text-sm text-destructive" role="alert">
          {health.error?.message ?? 'Could not load this machine.'}
        </p>
      ) : (
        <>
          <AboutCard>
            <DiagnosticsSection machine={health.data.machine} />
          </AboutCard>
          <AboutCard>
            <LogSection machine={health.data.machine} />
          </AboutCard>
        </>
      )}
    </div>
  );
}
