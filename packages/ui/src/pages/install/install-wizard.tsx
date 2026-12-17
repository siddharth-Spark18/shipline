import { useState } from 'react';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { ApiError, api, getCurrentRepo } from '@/lib/api';
import { isDesktop } from '@/lib/desktop';
import { queryKeys } from '@/lib/events';
import { newHash } from '@/lib/routes';
import type { InstallInfo } from '@/lib/types';

const FOUND_TEXT = { 'claude-md-block': 'the CLAUDE.md block', hooks: "Shipline's hooks" } as const;
const COMMANDS = ['test', 'lint', 'build'] as const;
const NO_COMMANDS = 'No test/lint/build commands found; add them in Setup or config.yml';

/**
 * The install screen: one summary of what Shipline detected and the files it will write, and an Install button.
 * There is nothing to choose; everything can be tailored later in Setup or with /shipline-setup.
 */
export function InstallWizard() {
  const infoQuery = useQuery({
    queryKey: ['install-info', getCurrentRepo()],
    queryFn: api.installInfo,
    staleTime: 0,
    gcTime: 0,
  });
  if (infoQuery.error) {
    return (
      <Shell>
        <Alert variant="destructive">
          <AlertTitle>Could not load the setup summary</AlertTitle>
          <AlertDescription>{infoQuery.error.message}</AlertDescription>
        </Alert>
      </Shell>
    );
  }
  if (!infoQuery.data) {
    return (
      <Shell>
        <p className="text-sm text-muted-foreground">Loading...</p>
      </Shell>
    );
  }
  const info = infoQuery.data;
  if (info.state !== 'clean') {
    return (
      <Shell root={info.root}>
        <Alert>
          <AlertTitle>Shipline is partly installed here</AlertTitle>
          <AlertDescription>
            Shipline is partly installed here (found{' '}
            {info.found.map((f) => FOUND_TEXT[f]).join(' and ')}
            ). Run <code>npx @forgeyard/shipline uninstall</code>, then set up again.
          </AlertDescription>
        </Alert>
      </Shell>
    );
  }
  return <Choice info={info} refetch={() => void infoQuery.refetch()} />;
}

/**
 * In the desktop app a folder without Shipline first asks how to use it: on this machine (nothing is written to the repo) or
 * installed in the repo (the summary below). A browser goes straight to the summary.
 */
function Choice({ info, refetch }: { info: InstallInfo; refetch: () => void }) {
  const queryClient = useQueryClient();
  const [installHere, setInstallHere] = useState(!isDesktop());
  const useOnMachine = useMutation({
    mutationFn: () => api.openFolder(info.root, 'machine'),
    onSuccess: async (r) => {
      await queryClient.refetchQueries({ queryKey: queryKeys.projects });
      void queryClient.invalidateQueries({ queryKey: queryKeys.overview });
      void queryClient.invalidateQueries({ queryKey: queryKeys.allChats });
      window.location.hash = newHash(r.repoId);
      window.location.reload();
    },
  });
  if (installHere) return <Summary info={info} refetch={refetch} />;
  return (
    <Shell root={info.root}>
      {!info.isGit && (
        <Alert>
          <AlertTitle>Not a git repository</AlertTitle>
          <AlertDescription>
            {isDesktop() ? (
              'Shipline needs a git repository. Open the folder again and choose "Initialize git here".'
            ) : (
              <>
                Shipline needs a git repository. Run <code>git init</code> in this folder first.
              </>
            )}
          </AlertDescription>
        </Alert>
      )}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Use without installing</CardTitle>
          <CardDescription>Recommended. Nothing is written to this repo.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 text-sm">
          <p className="text-muted-foreground">
            Shipline&apos;s workflow, guardrails and agents live once on this Mac and apply to every
            folder you open this way. Your repo stays exactly as it is; teammates are not affected.
          </p>
          {useOnMachine.error && (
            <Alert variant="destructive">
              <AlertTitle>Could not open this folder</AlertTitle>
              <AlertDescription>{useOnMachine.error.message}</AlertDescription>
            </Alert>
          )}
          <div>
            <Button
              disabled={!info.isGit || useOnMachine.isPending}
              onClick={() => useOnMachine.mutate()}
            >
              {useOnMachine.isPending ? 'Opening...' : 'Use without installing'}
            </Button>
          </div>
        </CardContent>
      </Card>
      {/* The app uses the machine setup only; installing into a repo is the CLI's job. */}
      {!isDesktop() && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Install in this repo</CardTitle>
            <CardDescription>
              Commits Shipline&apos;s files to the repo, so the whole team gets the same workflow.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button variant="outline" onClick={() => setInstallHere(true)}>
              Install in this repo
            </Button>
          </CardContent>
        </Card>
      )}
    </Shell>
  );
}

function Shell({ root, children }: { root?: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="mx-auto flex max-w-5xl flex-col gap-4 p-4">
        <header>
          <h1 className="text-lg font-semibold">Set up Shipline</h1>
          {root && <p className="font-mono text-xs break-all text-muted-foreground">{root}</p>}
        </header>
        {children}
      </div>
    </div>
  );
}

function Summary({ info, refetch }: { info: InstallInfo; refetch: () => void }) {
  const install = useMutation({
    mutationFn: () => api.install(info.base),
    onError: (e) => {
      if (e instanceof ApiError && e.code === 'installed') window.location.reload();
      // A shared file or a path changed since the summary was read: read it again.
      else if (e instanceof ApiError && (e.code === 'changed' || e.code === 'collision')) refetch();
    },
  });

  if (install.data) {
    return (
      <Shell root={info.root}>
        <DoneScreen steps={install.data.nextSteps} />
      </Shell>
    );
  }

  const found = COMMANDS.filter((k) => info.detected[k]);
  const changed =
    install.error instanceof ApiError &&
    (install.error.code === 'changed' || install.error.code === 'collision');
  const blocked = info.collisions.length > 0 || install.isPending;

  return (
    <Shell root={info.root}>
      {!info.isGit && (
        <Alert>
          <AlertTitle>Not a git repository</AlertTitle>
          <AlertDescription>
            Scope checks and pushes need git. Run <code>git init</code> in this folder first.
          </AlertDescription>
        </Alert>
      )}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">What Shipline found</CardTitle>
          <CardDescription>
            Every task follows one standard path. Nothing here needs choosing; tailor it later in
            Setup.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 text-sm">
          <div>
            <h3 className="mb-1 font-medium">Commands for the Test step</h3>
            {found.length === 0 ? (
              <p className="text-muted-foreground">{NO_COMMANDS}</p>
            ) : (
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
                {found.map((k) => (
                  <div key={k} className="contents">
                    <dt className="text-muted-foreground">{k}</dt>
                    <dd className="font-mono text-xs break-all">
                      {info.detected[k]}
                      {info.detected.sources[k] ? (
                        <span className="text-muted-foreground">
                          {' '}
                          (from {info.detected.sources[k]})
                        </span>
                      ) : null}
                    </dd>
                  </div>
                ))}
              </dl>
            )}
          </div>
          <div>
            <h3 className="mb-1 font-medium">Agents</h3>
            <p className="text-muted-foreground">
              {info.agents.map((a) => a.name).join(', ') || 'none'}
              {info.uiDetected ? '' : '. No UI detected, so wireframe-proposer is not installed.'}
              {info.repoAgents.length > 0
                ? ` Your own agents (kept): ${info.repoAgents.join(', ')}.`
                : ''}
            </p>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Files it will write</CardTitle>
        </CardHeader>
        <CardContent>
          <ul className="flex flex-col gap-0.5 font-mono text-xs">
            {info.files.map((f) => (
              <li key={f.path} className="break-all">
                <span className="text-muted-foreground">{f.action === 'create' ? '+' : '~'} </span>
                {f.path}
                {f.action === 'merge' ? (
                  <span className="text-muted-foreground">
                    {' '}
                    (Shipline&apos;s part is merged in)
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        </CardContent>
      </Card>

      {info.collisions.length > 0 && (
        <Alert variant="destructive">
          <AlertTitle>These paths already exist</AlertTitle>
          <AlertDescription>
            {info.collisions.join(', ')}. Rename or move them, then reload this page.
          </AlertDescription>
        </Alert>
      )}
      {changed && (
        <Alert>
          <AlertTitle>A file changed since this summary</AlertTitle>
          <AlertDescription>
            The summary was read again. Check it, then press Install.
          </AlertDescription>
        </Alert>
      )}
      {install.error && !changed && (
        <Alert variant="destructive">
          <AlertTitle>Install failed</AlertTitle>
          <AlertDescription>{install.error.message}</AlertDescription>
        </Alert>
      )}
      <div>
        <Button disabled={blocked} onClick={() => install.mutate()}>
          {install.isPending ? 'Installing...' : 'Install'}
        </Button>
      </div>
    </Shell>
  );
}

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success('Copied');
  } catch {
    toast.error('Could not copy. Select the text and copy it by hand.');
  }
}

/** The commands in the next step: the `git add ... && git commit ...` line and anything in backticks. */
function commandsOf(text: string): string[] {
  const out: string[] = [];
  const git = /git add [^()]*? && git commit -m "[^"]*"/.exec(text);
  if (git) out.push(git[0]);
  for (const m of text.matchAll(/`([^`]+)`/g)) out.push(m[1]);
  return out;
}

/** Shown after a successful install: the next step, with a copy button on each command. */
function DoneScreen({ steps }: { steps: string[] }) {
  // The first line is the heading ("Next step"); the rest is the step, wrapped over several lines.
  const text = steps
    .slice(1)
    .map((l) => l.trim())
    .filter(Boolean)
    .join(' ');
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">You&apos;re set up</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <p className="text-sm">{text}</p>
        {commandsOf(text).map((c) => (
          <div key={c} className="flex items-center gap-2">
            <code className="min-w-0 flex-1 rounded bg-muted px-2 py-1 font-mono text-xs break-all">
              {c}
            </code>
            <Button variant="outline" size="sm" onClick={() => void copy(c)}>
              Copy
            </Button>
          </div>
        ))}
        <div>
          <Button
            onClick={() => {
              window.location.hash = newHash(getCurrentRepo());
              window.location.reload();
            }}
          >
            Open Shipline
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
