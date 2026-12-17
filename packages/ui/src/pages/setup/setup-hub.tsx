import type { ReactNode } from 'react';
import { ChevronRightIcon } from 'lucide-react';
import { cn } from 'cn';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { AppearanceCard } from '@/pages/setup/appearance-card';
import { railCounts } from '@/pages/setup/guardrails-section';
import { isConfigDirty } from '@/pages/setup/config-edits';
import { useIsMobile } from '@/hooks/use-mobile';
import { useAllowedRules, useMachineRepo, useRemote, useWorktrees } from '@/lib/queries';
import { setupSubHash, type SetupSub } from '@/lib/routes';
import type { ConfigModel, SetupData } from '@/lib/types';

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * One summary card: a title that opens the page (a real link, stretched over the card), the number or state, a
 * line of detail, and optional actions. On a phone it is a list row with a chevron.
 */
function HubCard({
  repoId,
  to,
  title,
  value,
  detail,
  hero,
  mobile,
  children,
}: {
  repoId: string;
  to: SetupSub;
  title: string;
  value: ReactNode;
  detail: ReactNode;
  hero?: boolean;
  mobile: boolean;
  /** Actions that sit above the stretched link. */
  children?: ReactNode;
}) {
  const href = setupSubHash(repoId, to);
  if (mobile) {
    return (
      <div
        className={cn(
          'relative flex min-h-14 flex-col gap-1 border-b bg-card px-3 py-3 last:border-b-0',
          hero && 'bg-primary text-primary-foreground',
        )}
      >
        <a
          href={href}
          className="flex items-center gap-2 outline-none after:absolute after:inset-0 focus-visible:after:ring-3 focus-visible:after:ring-ring/50"
        >
          <b className="text-sm">{title}</b>
          <span className="ml-auto text-sm font-semibold">{value}</span>
          <ChevronRightIcon className="size-4 shrink-0 opacity-70" aria-hidden />
        </a>
        <span className={cn('text-xs', hero ? 'text-primary-foreground' : 'text-muted-foreground')}>
          {detail}
        </span>
        {children && <div className="relative z-10 flex flex-wrap gap-2 pt-1">{children}</div>}
      </div>
    );
  }
  return (
    <div
      className={cn(
        'relative flex min-h-32 flex-col gap-1.5 rounded-xl border bg-card p-4 shadow-[0_1px_0_var(--border)]',
        hero && 'border-0 bg-primary text-primary-foreground',
      )}
    >
      <b className="text-sm">
        <a
          href={href}
          className="outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:ring-3 focus-visible:after:ring-ring/50"
        >
          {title}
        </a>
      </b>
      <span className={cn('text-2xl font-extrabold tracking-tight', !hero && 'text-primary')}>
        {value}
      </span>
      <span className={cn('text-xs', hero ? 'text-primary-foreground' : 'text-muted-foreground')}>
        {detail}
      </span>
      {children && (
        <div className="relative z-10 mt-auto flex flex-wrap gap-2 pt-2">{children}</div>
      )}
    </div>
  );
}

/** The hub while the setup files load. */
export function SetupHubSkeleton() {
  return (
    <div
      className="grid gap-3 md:grid-cols-3 xl:grid-cols-4"
      aria-busy="true"
      aria-label="Loading setup"
    >
      {Array.from({ length: 6 }, (_, i) => (
        <Skeleton key={i} className="h-32 rounded-xl" />
      ))}
    </div>
  );
}

/**
 * Setup's front page: a call to tailor the rules with Claude, then one summary card per area (Commands, Guardrails,
 * Agents & skills, Phone access, Maintenance) and the Appearance card. Every summary comes from data the Setup page already holds.
 */
export function SetupHub({
  repoId,
  data,
  config,
  readOnly,
  readOnlyMessage,
  managedByCli = false,
  machine = false,
  startingChat,
  onRunSetup,
}: {
  repoId: string;
  data: SetupData;
  /** The edit copy of config.yml (unsaved changes included), or null when it does not parse. */
  config: ConfigModel | null;
  readOnly: boolean;
  /** Why the repo is read-only (the server's version text), or null for the generic one. */
  readOnlyMessage: string | null;
  /** The desktop app, and Shipline is committed in this repo: the CLI owns the setup. */
  managedByCli?: boolean;
  /** A machine project: its commands are the repo's own, and its agents come with the app. */
  machine?: boolean;
  startingChat: boolean;
  onRunSetup: () => void;
}) {
  const mobile = useIsMobile();
  const remote = useRemote();
  const worktrees = useWorktrees();
  const allowed = useAllowedRules();

  const rails = railCounts(config);
  const protectedPaths = config?.protected_paths?.length ?? 0;
  const extraCommands =
    (config?.rails_commands?.deploy?.length ?? 0) +
    (config?.rails_commands?.migrate?.length ?? 0) +
    (config?.rails_commands?.install_packages?.length ?? 0);

  const machineRepo = useMachineRepo(repoId, machine);
  const commandSource = machine ? machineRepo.data?.commands : config?.commands;
  const commands = (['test', 'lint', 'build'] as const).filter((k) => !!commandSource?.[k]);

  const shiplineInstalled = data.agents.shipline.filter((a) => a.installed && !a.excluded).length;
  const own =
    data.agents.repo.length + data.agents.shipline.filter((a) => a.installed && a.excluded).length;

  const configDirty = isConfigDirty(data, config);
  const devices = remote.data?.devices.length ?? 0;

  const cards = (
    <>
      <HubCard
        repoId={repoId}
        to={{ page: 'config' }}
        title="Commands"
        hero
        mobile={mobile}
        value={`${commands.length} of 3`}
        detail={`${commands.length ? commands.join(', ') : 'No test, lint or build command set'}${configDirty ? ' · 1 unsaved' : ''}`}
      />
      <HubCard
        repoId={repoId}
        to={{ page: 'guardrails' }}
        title="Guardrails"
        mobile={mobile}
        value={config ? `${rails.deny} deny / ${rails.ask} ask` : 'Unreadable'}
        detail={
          config
            ? `${plural(protectedPaths, 'protected path')}, ${plural(extraCommands, 'extra command')}`
            : 'config.yml does not parse'
        }
      />
      <HubCard
        repoId={repoId}
        to={{ page: 'agents' }}
        title="Agents & skills"
        mobile={mobile}
        value={shiplineInstalled + own}
        detail={`${shiplineInstalled} Shipline ${shiplineInstalled === 1 ? 'agent' : 'agents'} ${machine ? 'from the app' : 'installed'}, ${own} of yours`}
      />
      <HubCard
        repoId={repoId}
        to={{ page: 'phone' }}
        title="Phone access"
        mobile={mobile}
        value={remote.data ? plural(devices, 'device') : '...'}
        detail={
          remote.data
            ? remote.data.enabled
              ? 'On, over Tailscale'
              : remote.data.tailscale.state === 'ok'
                ? 'Off'
                : 'Off, Tailscale needs attention'
            : 'Checking'
        }
      />
      <HubCard
        repoId={repoId}
        to={{ page: 'allowed' }}
        title="Allowed commands"
        mobile={mobile}
        value={allowed.data ? plural(allowed.data.rules.length, 'rule') : '...'}
        detail="Commands you always allow in this repo"
      />
      <HubCard
        repoId={repoId}
        to={{ page: 'maintenance' }}
        title="Maintenance"
        mobile={mobile}
        value={worktrees.data ? plural(worktrees.data.length, 'worktree') : '...'}
        detail="Worktrees, projects and this machine"
      />
    </>
  );

  return (
    <div className="flex flex-col gap-4">
      <Alert className="bg-accent text-accent-foreground">
        <AlertTitle>Every task follows the Shipline standard path</AlertTitle>
        <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-accent-foreground">
          <span>
            The rules for each step live in one file, <code>rules.md</code> in the shipline-workflow
            skill. Claude can interview you and tailor them, and the commands, to this repo.
          </span>
          <Button
            size="sm"
            className="max-md:h-11"
            disabled={readOnly || startingChat}
            onClick={onRunSetup}
          >
            Tailor with Claude
          </Button>
        </AlertDescription>
      </Alert>
      {managedByCli ? (
        <Alert>
          <AlertTitle>Managed by the Shipline CLI in this repo</AlertTitle>
          <AlertDescription>
            Shipline is committed in this repo, so chats here use the repo&apos;s own setup. The
            cards open so you can look around; changing it is done with the Shipline CLI.
          </AlertDescription>
        </Alert>
      ) : (
        readOnly && (
          <Alert>
            <AlertTitle>This repo is read-only here</AlertTitle>
            <AlertDescription>
              {readOnlyMessage ??
                'It was set up with a different Shipline than this UI, so nothing can be saved from this page.'}{' '}
              The cards still open so you can look around.
            </AlertDescription>
          </Alert>
        )
      )}

      {mobile ? (
        <div className="overflow-hidden rounded-xl border bg-card">{cards}</div>
      ) : (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-3 xl:grid-cols-4">{cards}</div>
      )}

      <AppearanceCard />
    </div>
  );
}
