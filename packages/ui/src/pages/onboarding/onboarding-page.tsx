import { useEffect, useState, type MutableRefObject, type ReactNode } from 'react';
import { ChevronRightIcon, FolderOpenIcon, MessageSquareIcon } from 'lucide-react';
import { cn } from '@/lib/cn';
import { AccountsList } from '@/components/accounts-list';
import { Button } from '@/components/ui/button';
import { desktop } from '@/lib/desktop';
import { useAccounts, useCompleteOnboarding, useProjects } from '@/lib/queries';
import { NEW_HASH, newHash } from '@/lib/routes';
import {
  ConnectIllustration,
  FolderIllustration,
  ReadyIllustration,
  WelcomeIllustration,
} from '@/pages/onboarding/illustrations';

type Step = 'welcome' | 'ready' | 'connect' | 'repo';
const STEPS: Step[] = ['welcome', 'ready', 'connect', 'repo'];

const READY_SUBTITLE =
  'Shipline runs your chats with Claude Code and works inside git repositories. Install what is missing here; nothing needs a terminal.';

/** The "Get ready" rows: Claude Code and git, each with its own fix. */
function GetReadyRows() {
  return <AccountsList tools={['claude', 'git']} />;
}

/** The title of the blocked screen: what is missing. */
function blockedTitle(claudeBad: boolean, gitBad: boolean): string {
  if (claudeBad && gitBad) return 'Shipline needs Claude Code and git';
  return claudeBad ? 'Shipline needs Claude Code' : 'Shipline needs git';
}

/** One page of the flow: an illustration, a title and a line under it, then the step's content. */
function Page({
  illustration,
  title,
  subtitle,
  children,
}: {
  illustration: ReactNode;
  title: string;
  subtitle: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-5">
      <div className="flex justify-center">{illustration}</div>
      <div className="flex flex-col gap-1.5 text-center">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        <p className="text-sm text-muted-foreground">{subtitle}</p>
      </div>
      {children}
    </div>
  );
}

/** A large choice on the last page. */
function Choice({
  icon,
  title,
  text,
  disabled,
  onClick,
}: {
  icon: ReactNode;
  title: string;
  text: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="flex w-full items-center gap-3 rounded-xl border bg-card px-4 py-3 text-left transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50"
    >
      <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted text-foreground [&_svg]:size-5">
        {icon}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-sm font-medium">{title}</span>
        <span className="text-xs text-muted-foreground">{text}</span>
      </span>
      <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
    </button>
  );
}

/**
 * The desktop app's first-run flow, in its own small window with no sidebar: Welcome, Get ready (Claude Code, git), Connect
 * (GitHub and Jira, optional) and Where to start. One step per page, with the step dots, Back and the main button in a footer.
 * The last page finishes the flow (saves `onboardingCompleted`, then asks the app to open the main window).
 *
 * `blocked` is the same Get ready step alone, shown in the main window when the flow was done but Claude Code or git is
 * missing again; it leaves as soon as the check is ok.
 */
export function OnboardingPage({
  blocked = false,
  onOpenFolder,
  gitInitOpened,
}: {
  blocked?: boolean;
  /** The native folder picker and the app's open flow, without navigating. Answers the project it opened, or null. */
  onOpenFolder: () => Promise<{ repoId: string } | null>;
  /** The git-init dialog reports here once it initialized and opened the folder the picker chose. */
  gitInitOpened: MutableRefObject<((repoId: string) => void) | null>;
}) {
  const [step, setStep] = useState<Step>('welcome');
  const accounts = useAccounts(true).data;
  const projects = useProjects().data ?? [];
  const complete = useCompleteOnboarding();
  const recent = projects.filter((p) => !p.worktreeOf && p.state === 'ok').slice(0, 5);
  const ready = accounts?.claude.state === 'ok' && accounts?.git.state === 'ok';

  // Saves the flag, then the app closes this window and opens the main one on `hash`.
  const finish = (hash: string) => {
    // mutateAsync, not mutate's own callbacks: saving the flag moves the app off this route, which unmounts this page first.
    complete.mutateAsync().then(
      () => {
        const bridge = desktop();
        if (bridge) bridge.finishOnboarding(hash);
        else window.location.hash = hash;
      },
      () => {}, // the mutation already showed its error
    );
  };

  useEffect(() => {
    if (blocked) return;
    gitInitOpened.current = (repoId) => finish(newHash(repoId));
    return () => {
      gitInitOpened.current = null;
    };
  });

  if (blocked) {
    const claudeBad =
      !accounts || accounts.claude.state === 'missing' || accounts.claude.state === 'too-old';
    const gitBad = !accounts || accounts.git.state === 'missing';
    return (
      <div className="flex h-svh flex-col overflow-y-auto">
        <div className="desktop-drag h-12 shrink-0" aria-hidden />
        <main
          id="main-content"
          tabIndex={-1}
          className="mx-auto flex w-full max-w-[560px] flex-1 flex-col justify-center gap-5 p-6 pb-16 outline-none"
        >
          <Page
            illustration={<ReadyIllustration />}
            title={blockedTitle(claudeBad, gitBad)}
            subtitle={READY_SUBTITLE}
          >
            <GetReadyRows />
          </Page>
        </main>
      </div>
    );
  }

  const index = STEPS.indexOf(step);
  const next = () => setStep(STEPS[index + 1]);
  const back = () => setStep(STEPS[index - 1]);
  const openFolder = async () => {
    const r = await onOpenFolder();
    if (r) finish(newHash(r.repoId));
  };

  let primary: { label: string; disabled?: boolean; onClick: () => void } | null = null;
  if (step === 'welcome') primary = { label: 'Get started', onClick: next };
  if (step === 'ready') primary = { label: 'Continue', disabled: !ready, onClick: next };
  if (step === 'connect') primary = { label: 'Continue', onClick: next };

  return (
    <div className="flex h-svh flex-col">
      {/* The top strip drags the window; the traffic lights sit in it. */}
      <div className="desktop-drag h-10 shrink-0" aria-hidden />
      <main
        id="main-content"
        tabIndex={-1}
        className="min-h-0 flex-1 overflow-y-auto px-8 pb-4 outline-none"
      >
        {step === 'welcome' && (
          <Page
            illustration={<WelcomeIllustration />}
            title="Welcome to Shipline"
            subtitle="Work on your code with Claude, from idea to pull request, with guardrails that keep it safe."
          />
        )}
        {step === 'ready' && (
          <Page illustration={<ReadyIllustration />} title="Get ready" subtitle={READY_SUBTITLE}>
            <GetReadyRows />
          </Page>
        )}
        {step === 'connect' && (
          <Page
            illustration={<ConnectIllustration />}
            title="Connect your accounts"
            subtitle="Optional. GitHub lets Shipline follow your pull requests; Jira lets you start chats from tickets. You can do this later in Settings."
          >
            <AccountsList tools={['gh', 'jira']} />
          </Page>
        )}
        {step === 'repo' && (
          <Page
            illustration={<FolderIllustration />}
            title="Where do you want to start?"
            subtitle="Open a folder with your code, or just start chatting."
          >
            <div className="flex flex-col gap-2">
              <Choice
                icon={<FolderOpenIcon aria-hidden />}
                title="Open a folder"
                text="Work in a project on this Mac."
                disabled={complete.isPending}
                onClick={() => void openFolder()}
              />
              <Choice
                icon={<MessageSquareIcon aria-hidden />}
                title="Start without a folder"
                text="Just chat; make it a project when you need files."
                disabled={complete.isPending}
                onClick={() => finish(NEW_HASH)}
              />
            </div>
            {recent.length > 0 && (
              <div className="flex flex-col gap-2">
                <h2 className="text-sm font-medium">Recent</h2>
                <ul className="flex flex-col gap-1">
                  {recent.map((p) => (
                    <li key={p.id}>
                      <button
                        type="button"
                        disabled={complete.isPending}
                        className="flex w-full flex-col rounded-md border bg-card px-3 py-2 text-left text-sm hover:bg-muted disabled:opacity-50"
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
          </Page>
        )}
        {step === 'ready' && !ready && (
          <p className="pt-3 text-center text-xs text-muted-foreground">
            Continue turns on when Claude Code is signed in and git is installed.
          </p>
        )}
      </main>
      <footer className="grid shrink-0 grid-cols-[1fr_auto_1fr] items-center gap-3 border-t px-6 py-4">
        <div className="flex">
          {index > 0 && (
            <Button variant="ghost" onClick={back} disabled={complete.isPending}>
              Back
            </Button>
          )}
        </div>
        <ol className="flex items-center gap-2" aria-label={`Step ${index + 1} of ${STEPS.length}`}>
          {STEPS.map((s, i) => (
            <li
              key={s}
              aria-current={i === index ? 'step' : undefined}
              className={cn(
                'size-2 rounded-full',
                i === index ? 'bg-primary' : 'bg-muted-foreground/30',
              )}
            />
          ))}
        </ol>
        <div className="flex items-center justify-end gap-2">
          {step === 'connect' && (
            <Button variant="ghost" onClick={next}>
              Skip
            </Button>
          )}
          {primary && (
            <Button disabled={primary.disabled} onClick={primary.onClick}>
              {primary.label}
            </Button>
          )}
        </div>
      </footer>
    </div>
  );
}
