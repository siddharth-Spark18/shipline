import { useState, type ReactNode } from 'react';
import { FolderOpenIcon } from 'lucide-react';
import { AccountsList } from '@/components/accounts-list';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useAccounts, useCompleteOnboarding, useProjects } from '@/lib/queries';
import { ALL_HASH, newHash } from '@/lib/routes';

type Step = 'welcome' | 'ready' | 'connect' | 'repo';
const STEPS: Step[] = ['welcome', 'ready', 'connect', 'repo'];

/** The "Get ready" rows: Claude Code and git, each with its own fix. Continue is enabled when both are in place. */
function GetReady({ onContinue, title }: { onContinue?: () => void; title?: string }) {
  const accounts = useAccounts(true).data;
  const ready = accounts?.claude.state === 'ok' && accounts?.git.state === 'ok';
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-xl">{title ?? 'Get ready'}</CardTitle>
        <CardDescription>
          Shipline runs your chats with Claude Code and works inside git repositories. Install what
          is missing here; nothing needs a terminal.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <AccountsList tools={['claude', 'git']} />
        {onContinue && (
          <div className="flex items-center gap-3">
            <Button disabled={!ready} onClick={onContinue}>
              Continue
            </Button>
            {!ready && (
              <span className="text-xs text-muted-foreground">
                Continue turns on when Claude Code is signed in and git is installed.
              </span>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

/** The title of the blocked screen: what is missing. */
function blockedTitle(claudeBad: boolean, gitBad: boolean): string {
  if (claudeBad && gitBad) return 'Shipline needs Claude Code and git';
  return claudeBad ? 'Shipline needs Claude Code' : 'Shipline needs git';
}

/**
 * The desktop app's first-run flow, full window with no sidebar: Welcome, Get ready (Claude Code, git), Connect (GitHub and
 * Jira, optional) and Open your first repo. Finishing it, or "Do this later" on the last step, saves `onboardingCompleted`.
 *
 * `blocked` is the same Get ready step alone, shown when the flow was done but Claude Code or git is missing again; it leaves
 * as soon as the check is ok.
 */
export function OnboardingPage({
  blocked = false,
  onOpenFolder,
}: {
  blocked?: boolean;
  /** The native folder picker and the app's open flow. */
  onOpenFolder: () => Promise<void>;
}) {
  const [step, setStep] = useState<Step>('welcome');
  const accounts = useAccounts(true).data;
  const projects = useProjects().data ?? [];
  const complete = useCompleteOnboarding();
  const recent = projects.filter((p) => !p.worktreeOf).slice(0, 5);

  const finish = (hash: string) => {
    complete.mutate(undefined, {
      onSuccess: () => {
        window.location.hash = hash;
      },
    });
  };

  if (blocked) {
    const claudeBad =
      !accounts || accounts.claude.state === 'missing' || accounts.claude.state === 'too-old';
    const gitBad = !accounts || accounts.git.state === 'missing';
    return (
      <Shell>
        <GetReady title={blockedTitle(claudeBad, gitBad)} />
      </Shell>
    );
  }

  const index = STEPS.indexOf(step);
  const next = () => setStep(STEPS[index + 1]);
  return (
    <Shell>
      {step === 'welcome' && (
        <Card>
          <CardHeader>
            <CardTitle className="text-2xl">Welcome to Shipline</CardTitle>
            <CardDescription className="text-base">
              Work on your code with Claude, one standard path from idea to pull request, with
              guardrails that keep it safe. Everything runs on this Mac.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Button onClick={next}>Continue</Button>
          </CardContent>
        </Card>
      )}
      {step === 'ready' && <GetReady onContinue={next} />}
      {step === 'connect' && (
        <Card>
          <CardHeader>
            <CardTitle className="text-xl">Connect</CardTitle>
            <CardDescription>
              Optional. GitHub lets Shipline follow your pull requests; Jira lets you start chats
              from tickets. You can do this later in Settings.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <AccountsList tools={['gh', 'jira']} />
            <div className="flex gap-2">
              <Button onClick={next}>Continue</Button>
              <Button variant="ghost" onClick={next}>
                Skip
              </Button>
            </div>
          </CardContent>
        </Card>
      )}
      {step === 'repo' && (
        <Card>
          <CardHeader>
            <CardTitle className="text-xl">Open your first repo</CardTitle>
            <CardDescription>
              Pick a folder with your code. If it is not a git repository yet, Shipline offers to
              start one.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <div>
              <Button variant="outline" onClick={() => void onOpenFolder()}>
                <FolderOpenIcon aria-hidden />
                Open Folder…
              </Button>
            </div>
            {recent.length > 0 && (
              <div className="flex flex-col gap-2">
                <h3 className="text-sm font-medium">Recent</h3>
                <ul className="flex flex-col gap-1">
                  {recent.map((p) => (
                    <li key={p.id}>
                      <button
                        type="button"
                        className="flex w-full flex-col rounded-md border bg-card px-3 py-2 text-left text-sm hover:bg-muted"
                        onClick={() => finish(newHash(p.id))}
                      >
                        <span className="font-medium">{p.name}</span>
                        <span className="truncate text-xs text-muted-foreground">{p.root}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div className="flex gap-2">
              <Button disabled={complete.isPending} onClick={() => finish(ALL_HASH)}>
                Done
              </Button>
              <Button
                variant="ghost"
                disabled={complete.isPending}
                onClick={() => finish(ALL_HASH)}
              >
                Do this later
              </Button>
            </div>
          </CardContent>
        </Card>
      )}
      <p className="text-center text-xs text-muted-foreground" aria-live="polite">
        Step {index + 1} of {STEPS.length}
      </p>
    </Shell>
  );
}

/** Full window, no sidebar; the top strip drags the window (see the `desktop` class in index.css). */
function Shell({ children }: { children: ReactNode }) {
  return (
    <div className="flex h-svh flex-col overflow-y-auto">
      <div className="desktop-drag h-12 shrink-0" aria-hidden />
      <main
        id="main-content"
        tabIndex={-1}
        className="mx-auto flex w-full max-w-xl flex-col gap-4 p-6 pb-12 outline-none"
      >
        {children}
      </main>
    </div>
  );
}
