import { useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  ChevronDownIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CopyIcon,
  DownloadIcon,
  EllipsisIcon,
  GitBranchIcon,
  GitPullRequestIcon,
  LoaderCircleIcon,
  SparklesIcon,
  TicketIcon,
  TriangleAlertIcon,
  XIcon,
  type LucideIcon,
} from 'lucide-react';
import { toast } from 'sonner';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/cn';
import { api } from '@/lib/api';
import { desktop } from '@/lib/desktop';
import { queryKeys } from '@/lib/events';
import { useAccountAction, useAccounts, useAccountsJob } from '@/lib/queries';
import type { AccountAction, AccountTool, AccountsEvent, AccountsStatus } from '@/lib/types';

/** One row of the list: what it says about the tool, and what can be done to it. */
interface RowModel {
  tool: AccountTool;
  name: string;
  icon: LucideIcon;
  /** Claude Code and git are needed; GitHub and Jira are optional. */
  optional: boolean;
  ok: boolean;
  /** The tool is there but not working (Jira's connection failed): the status dot is red, not amber. */
  failing?: boolean;
  line: string;
  primary: { label: string; action: AccountAction } | null;
  /** The secondary menu: sign out, disconnect, reinstall. */
  menu: { label: string; action: AccountAction }[];
}

const dot = (parts: (string | null | undefined | false)[]) => parts.filter(Boolean).join(' · ');

/** What the status says about each tool, in plain words, and the one button that fixes or changes it. */
export function rowsFor(s: AccountsStatus): RowModel[] {
  const c = s.claude;
  const claude: RowModel = {
    tool: 'claude',
    name: 'Claude Code',
    icon: SparklesIcon,
    optional: false,
    ok: c.state === 'ok',
    line:
      c.state === 'missing'
        ? 'Not installed'
        : c.state === 'too-old'
          ? `Version ${c.version ?? 'unknown'} is too old (${c.minVersion} or newer is needed)`
          : c.state === 'signed-out'
            ? dot(['Signed out', c.version && `v${c.version}`])
            : dot([
                c.account ? `Signed in as ${c.account}` : 'Signed in',
                c.version && `v${c.version}`,
              ]),
    primary:
      c.state === 'missing'
        ? { label: 'Install', action: 'install' }
        : c.state === 'too-old'
          ? { label: 'Update', action: 'update' }
          : c.state === 'signed-out'
            ? { label: 'Sign in', action: 'login' }
            : null,
    menu: c.state === 'missing' ? [] : [{ label: 'Reinstall', action: 'install' }],
  };
  const git: RowModel = {
    tool: 'git',
    name: 'git',
    icon: GitBranchIcon,
    optional: false,
    ok: s.git.state === 'ok',
    line:
      s.git.state === 'ok'
        ? dot(['Installed', s.git.version && `v${s.git.version}`])
        : "Not installed. Apple's Command Line Tools include it.",
    primary: s.git.state === 'ok' ? null : { label: 'Install', action: 'install' },
    menu: [],
  };
  const g = s.gh;
  const gh: RowModel = {
    tool: 'gh',
    name: 'GitHub',
    icon: GitPullRequestIcon,
    optional: true,
    ok: g.state === 'ok',
    line:
      g.state === 'missing'
        ? 'Not installed. Pull request status and follow-up use it.'
        : g.state === 'signed-out'
          ? dot(['Signed out', g.version && `v${g.version}`])
          : dot([g.user ? `Signed in as ${g.user}` : 'Signed in', g.version && `v${g.version}`]),
    primary:
      g.state === 'missing'
        ? { label: 'Install', action: 'install' }
        : g.state === 'signed-out'
          ? { label: 'Sign in', action: 'login' }
          : null,
    // Only a GitHub CLI that Shipline installed can be signed out or reinstalled from here.
    menu:
      g.state !== 'missing' && g.source === 'app'
        ? [
            ...(g.state === 'ok' ? [{ label: 'Sign out', action: 'logout' as const }] : []),
            { label: 'Reinstall', action: 'install' as const },
          ]
        : [],
  };
  const j = s.jira;
  const jira: RowModel = {
    tool: 'jira',
    name: 'Jira',
    icon: TicketIcon,
    optional: true,
    ok: j.state === 'ok',
    ...(j.state === 'failed' ? { failing: true } : {}),
    line:
      j.state === 'ok'
        ? `Connected${j.via ? ` via ${j.via}` : ''}`
        : j.state === 'needs-auth'
          ? `Needs sign-in${j.via ? ` (${j.via})` : ''}`
          : j.state === 'failed'
            ? `Not working${j.via ? ` (${j.via})` : ''}`
            : 'Not connected. Pick tickets from Jira when you start a chat.',
    primary: j.state === 'ok' ? null : { label: 'Connect', action: 'connect' },
    menu:
      j.state !== 'missing' && j.ownedByApp ? [{ label: 'Disconnect', action: 'disconnect' }] : [],
  };
  return [claude, git, gh, jira];
}

/** The tool names the busy message uses ("Waiting for Claude Code to finish"). */
const TOOL_NAMES: Record<AccountTool, string> = {
  claude: 'Claude Code',
  git: 'git',
  gh: 'GitHub',
  jira: 'Jira',
};

/** Copies text; says so in a toast. */
async function copy(text: string, what: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success(`Copied ${what}`);
  } catch {
    toast.error(`Couldn't copy ${what}`);
  }
}

/** The browser sign-in page, or GitHub's code page: opened in the user's browser through the app. */
function openUrl(url: string) {
  const d = desktop();
  if (d) void d.openExternal(url);
  else window.open(url, '_blank', 'noopener,noreferrer');
}

function FailureDetails({ event, onRetry }: { event: AccountsEvent; onRetry: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col gap-2 text-sm" role="alert">
      <p className="text-destructive">{event.message}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" onClick={onRetry}>
          Retry
        </Button>
        {event.log && (
          <Collapsible open={open} onOpenChange={setOpen}>
            <CollapsibleTrigger asChild>
              <Button size="sm" variant="ghost">
                Show details
                <ChevronDownIcon className={open ? 'rotate-180' : undefined} aria-hidden />
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent className="mt-2 flex flex-col gap-2">
              <pre className="max-h-48 overflow-auto rounded-md bg-muted p-2 font-mono text-xs break-words whitespace-pre-wrap">
                {event.log}
              </pre>
              <Button
                size="sm"
                variant="outline"
                className="w-fit"
                onClick={() => void copy(event.log ?? '', 'the details')}
              >
                <CopyIcon aria-hidden />
                Copy details
              </Button>
            </CollapsibleContent>
          </Collapsible>
        )}
      </div>
    </div>
  );
}

function Row({
  row,
  job,
  runningTool,
  pending,
  onRun,
  onCancel,
}: {
  row: RowModel;
  /** The last accounts event, when it is about this tool. */
  job: AccountsEvent | null;
  /** The tool a job is running for now (any), or null. */
  runningTool: AccountTool | null;
  pending: boolean;
  onRun: (tool: AccountTool, action: AccountAction) => void;
  onCancel: () => void;
}) {
  const running = runningTool === row.tool;
  const blocked = runningTool !== null && !running;
  const failed = job && job.phase === 'failed' ? job : null;
  const Icon = row.icon;
  const showCode = running && job && job.phase === 'running' && job.code && job.tool === 'gh';
  const waitingFor =
    blocked && runningTool ? `Waiting for ${TOOL_NAMES[runningTool]} to finish` : undefined;
  const status = row.ok ? 'ok' : failed || row.failing ? 'failed' : 'action';
  const statusText = running && job && job.phase === 'running' ? job.message : row.line;
  const chip = running
    ? { text: 'Working', icon: LoaderCircleIcon, tone: 'text-muted-foreground', spin: true }
    : status === 'ok'
      ? { text: 'Ready', icon: CircleCheckIcon, tone: 'text-stage-done', spin: false }
      : status === 'failed'
        ? { text: 'Failed', icon: CircleAlertIcon, tone: 'text-destructive', spin: false }
        : { text: 'Needs action', icon: TriangleAlertIcon, tone: 'text-warning', spin: false };
  const ChipIcon = chip.icon;
  return (
    <li className="flex flex-col gap-3 px-4 py-3 text-sm @[760px]:rounded-xl @[760px]:bg-muted/50 @[760px]:p-4">
      <div className="flex items-center gap-3">
        <span
          className={cn(
            'flex size-8 shrink-0 items-center justify-center rounded-md',
            row.ok ? 'bg-stage-done/15 text-stage-done' : 'bg-muted text-muted-foreground',
          )}
        >
          <Icon className="size-4" aria-hidden />
        </span>
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 font-medium">
          {row.name}
          {row.optional && (
            <span className="text-xs font-normal text-muted-foreground">Optional</span>
          )}
        </span>
        {/* The state is a word and an icon, never only a colour. */}
        <span
          className={cn(
            'inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium',
            chip.tone,
          )}
        >
          <ChipIcon className={cn('size-3', chip.spin && 'animate-spin')} aria-hidden />
          {chip.text}
        </span>
      </div>
      <div className="flex flex-col gap-0.5 text-xs text-pretty text-muted-foreground">
        <span>{statusText}</span>
        {waitingFor && <span>{waitingFor}</span>}
      </div>
      {showCode && job && (
        <div className="flex flex-col gap-2 rounded-md bg-muted p-3">
          <span className="text-xs text-muted-foreground">
            Enter this code on GitHub to finish signing in:
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <span
              className="font-mono text-2xl font-semibold tracking-widest"
              aria-label={`Code ${job.code}`}
            >
              {job.code}
            </span>
            <Button
              size="sm"
              variant="outline"
              onClick={() => void copy(job.code ?? '', 'the code')}
            >
              <CopyIcon aria-hidden />
              Copy
            </Button>
            <Button size="sm" onClick={() => openUrl(job.url ?? 'https://github.com/login/device')}>
              Open GitHub
            </Button>
          </div>
        </div>
      )}
      {running && job && job.phase === 'running' && job.url && !showCode && (
        <div>
          <Button size="sm" variant="outline" onClick={() => openUrl(job.url!)}>
            Open the sign-in page again
          </Button>
        </div>
      )}
      {!running && failed && (
        <FailureDetails event={failed} onRetry={() => onRun(failed.tool, failed.action)} />
      )}
      {(running || row.primary || row.menu.length > 0) && (
        <div className="mt-auto flex items-center gap-2">
          {running ? (
            <>
              <Button size="sm" variant="outline" onClick={onCancel}>
                <XIcon aria-hidden />
                Cancel
              </Button>
              <span className="text-xs text-muted-foreground">
                Progress stays in this card. The other cards wait.
              </span>
            </>
          ) : (
            <>
              {row.primary && (
                <Button
                  size="sm"
                  disabled={blocked || pending}
                  title={waitingFor}
                  onClick={() => onRun(row.tool, row.primary!.action)}
                >
                  {row.primary.label === 'Install' && <DownloadIcon aria-hidden />}
                  {row.primary.label}
                </Button>
              )}
              {row.menu.length > 0 && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      className="ml-auto"
                      aria-label={`More for ${row.name}`}
                      disabled={blocked || pending}
                    >
                      <EllipsisIcon aria-hidden />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    {row.menu.map((m) => (
                      <DropdownMenuItem key={m.action} onSelect={() => onRun(row.tool, m.action)}>
                        {m.label}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </>
          )}
        </div>
      )}
    </li>
  );
}

/**
 * The accounts & tools list, shared by the first-run flow and Settings: one row per tool with its state, the button that fixes
 * it, the running job's live message with Cancel, GitHub's one-time code, and a failure's reason with Retry and the details.
 * `tools` picks which rows show.
 */
export function AccountsList({ tools }: { tools?: AccountTool[] }) {
  const queryClient = useQueryClient();
  const accounts = useAccounts(true);
  const job = useAccountsJob();
  const action = useAccountAction();
  const cancel = useMutation({
    mutationFn: () => api.cancelAccountJob(),
    onError: () => toast.error("Couldn't cancel. Try again."),
  });
  const opened = useRef(new Set<string>());

  // The browser sign-ins that Claude Code does not open itself (Jira's, GitHub's) are opened for the user, once per link.
  useEffect(() => {
    if (!job || job.phase !== 'running' || !job.url) return;
    if (job.tool !== 'jira' && job.tool !== 'gh') return;
    if (opened.current.has(job.url)) return;
    opened.current.add(job.url);
    openUrl(job.url);
  }, [job]);

  const status = accounts.data;
  const runningTool: AccountTool | null =
    status?.job?.tool ?? (job && job.phase === 'running' ? job.tool : null);

  if (accounts.error && !status) {
    return (
      <Alert variant="destructive">
        <AlertTitle>Couldn&apos;t check this Mac</AlertTitle>
        <AlertDescription className="flex flex-col items-start gap-2">
          {accounts.error.message}
          <Button size="sm" variant="outline" onClick={() => void accounts.refetch()}>
            Retry
          </Button>
        </AlertDescription>
      </Alert>
    );
  }
  if (!status) return <p className="text-sm text-muted-foreground">Checking this Mac…</p>;

  const rows = rowsFor(status).filter((r) => !tools || tools.includes(r.tool));
  const onRun = (tool: AccountTool, a: AccountAction) => {
    // A new job clears the last failure, so Retry does not leave the old reason on screen.
    queryClient.setQueryData<AccountsEvent | null>(queryKeys.accountsJob, null);
    action.mutate({ tool, action: a });
  };
  return (
    // One column (a tinted list) in a narrow container, a two-column grid of cards from 760px of width.
    <div className="@container">
      <ul className="grid divide-y divide-border/60 overflow-hidden rounded-xl bg-muted/50 text-card-foreground @[760px]:grid-cols-2 @[760px]:gap-3 @[760px]:divide-y-0 @[760px]:overflow-visible @[760px]:bg-transparent">
        {rows.map((row) => (
          <Row
            key={row.tool}
            row={row}
            job={job && job.tool === row.tool ? job : null}
            runningTool={runningTool}
            pending={action.isPending}
            onRun={onRun}
            onCancel={() => cancel.mutate()}
          />
        ))}
      </ul>
    </div>
  );
}
