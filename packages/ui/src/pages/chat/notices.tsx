import { useEffect, useState, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  BanIcon,
  BellIcon,
  BellRingIcon,
  CopyIcon,
  GaugeIcon,
  GitPullRequestIcon,
  HandIcon,
  InfoIcon,
  OctagonAlertIcon,
  ShieldAlertIcon,
  ShrinkIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import { cn } from '@/lib/cn';
import { toast } from 'sonner';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  dismissBanner,
  enableNotifications,
  notificationsSupported,
  useNotifyState,
} from '@/lib/notifications';
import type { PrFollowup, QueuedMessage } from '@/lib/types';
import { api, claudeIssueStore } from '@/lib/api';
import { isDesktop, useIsApp } from '@/lib/desktop';
import { queryKeys } from '@/lib/events';
import { useAccounts, useChatBackground, usePreferences, useUsageLimitUntil } from '@/lib/queries';
import type { FatalInfo } from '@/pages/chat/chat-store';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import type { NoticeLevel } from '@/pages/chat/timeline';

// Notices are quiet inline lines: an icon, a title and the text. A level with a tone colours its icon and title
// (--notice-* tokens). Errors (a stopped chat, a missing Claude) stay full red alerts, below.
const NOTICE: Record<NoticeLevel, { title: string; icon: typeof InfoIcon; tone?: string }> = {
  blocked: { title: 'Shipline blocked', icon: ShieldAlertIcon, tone: 'text-notice-blocked' },
  reminder: { title: 'Shipline reminder', icon: BellIcon, tone: 'text-notice-reminder' },
  notice: { title: 'Shipline notice', icon: InfoIcon },
  denied: { title: 'You denied', icon: HandIcon, tone: 'text-notice-denied' },
  'usage-limit': { title: 'Usage limit', icon: GaugeIcon, tone: 'text-notice-blocked' },
  info: { title: 'Claude', icon: InfoIcon },
};

// "PreToolUse:Bash hook error: " in front of a guard denial is Claude Code's own prefix: the person reads the guard's text.
const HOOK_ERROR_PREFIX = /^\s*[A-Za-z]+(?::[^\s:]+)? hook error:\s*/;

/** The time a usage limit resets, in this computer's time: "5:40 pm", with the date added when it isn't today. */
export function formatResetTime(iso: string): string {
  const d = new Date(iso);
  const time = d
    .toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    .replace(/\s*([AP])M$/i, (_, a: string) => ` ${a.toLowerCase()}m`);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return time;
  return `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`;
}

const dismissedKey = (chatId: string) => `shipline.usageLimit.dismissed.${chatId}`;
const readDismissed = (chatId: string): string | null => {
  try {
    return localStorage.getItem(dismissedKey(chatId));
  } catch {
    return null;
  }
};

/**
 * The chat hit Claude's usage limit (the desktop app; the CLI's browser UI has a banner instead). Amber, with a Dismiss that is
 * remembered per chat. Once the reset time has passed it is a muted line without Dismiss.
 */
function UsageLimitNotice({
  chatId,
  text,
  resetAt,
}: {
  chatId: string;
  text: string;
  resetAt?: string | null;
}) {
  const key = `${resetAt ?? ''}|${text}`;
  const [dismissed, setDismissed] = useState(() => readDismissed(chatId) === key);
  const [, tick] = useState(0);
  const resetMs = resetAt ? Date.parse(resetAt) : NaN;
  const past = Number.isFinite(resetMs) && resetMs <= Date.now();
  // Re-render at the reset time, so the notice turns into "(it has reset)" while the chat is open.
  useEffect(() => {
    if (!Number.isFinite(resetMs)) return;
    const ms = resetMs - Date.now();
    if (!(ms > 0)) return;
    const t = setTimeout(() => tick((n) => n + 1), Math.min(ms + 500, 2 ** 31 - 1));
    return () => clearTimeout(t);
  }, [resetMs]);
  if (past)
    return (
      <p className="text-[13px] leading-5 text-muted-foreground" role="note">
        You hit your usage limit here (it has reset).
      </p>
    );
  if (dismissed) return null;
  const message =
    resetAt && Number.isFinite(resetMs)
      ? `You've hit your Claude usage limit. It resets at ${formatResetTime(resetAt)}.`
      : text;
  return (
    <div
      className="flex items-start gap-2 rounded-md border border-warning/40 border-l-4 border-l-warning bg-warning-bg px-3 py-2 text-[13px] leading-5 text-warning"
      role="note"
    >
      <GaugeIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      <p className="min-w-0 flex-1 break-words whitespace-pre-wrap">{message}</p>
      <Button
        variant="ghost"
        size="xs"
        onClick={() => {
          try {
            localStorage.setItem(dismissedKey(chatId), key);
          } catch {
            // Private mode: dismissed until the page is reloaded.
          }
          setDismissed(true);
        }}
      >
        Dismiss
      </Button>
    </div>
  );
}

/** One slim amber line above the New chat composer while a usage limit is active (the desktop app). */
export function UsageLimitLine() {
  const inApp = useIsApp();
  const until = useUsageLimitUntil();
  if (!inApp || !until) return null;
  return (
    <p className="flex items-center gap-1.5 text-xs text-warning" role="status">
      <GaugeIcon className="size-3.5 shrink-0" aria-hidden />
      You&apos;re at your usage limit until {formatResetTime(until)}.
    </p>
  );
}

const BACKGROUND_LINE = /^(Background command|Background agent|Agent) "([^"]+)"([^]*)$/;

/** "Background command "<description>" completed": the description links to that task's Background tab when it is known. */
function BackgroundLine({
  chatId,
  text,
  onOpenBackground,
}: {
  chatId: string;
  text: string;
  onOpenBackground: (taskId: string) => void;
}) {
  const m = BACKGROUND_LINE.exec(text);
  const tasks = useChatBackground(chatId, Boolean(m)).data?.tasks ?? [];
  if (!m) return <>{text}</>;
  const name = m[2];
  const task = tasks.find((t) => t.description === name) ?? tasks.find((t) => t.command === name);
  if (!task) return <>{text}</>;
  return (
    <>
      {m[1]} &ldquo;
      <button
        type="button"
        className="underline underline-offset-2 hover:text-foreground"
        onClick={() => onOpenBackground(task.taskId)}
      >
        {task.description || task.command}
      </button>
      &rdquo;{m[3]}
    </>
  );
}

/**
 * One notice in the timeline. For "Shipline reminder:" text the prefix is dropped (the title says it), and for a guard denial
 * Claude Code's "PreToolUse:Bash hook error:" prefix. `chatId` (with `resetAt`) is for a usage-limit notice, and a
 * background-task line links to its tab through `onOpenBackground`.
 */
export function NoticeItem({
  level,
  text,
  resetAt,
  chatId,
  onOpenBackground,
}: {
  level: NoticeLevel;
  text: string;
  resetAt?: string | null;
  chatId?: string;
  onOpenBackground?: (taskId: string) => void;
}) {
  const inApp = useIsApp();
  if (level === 'usage-limit') {
    // The CLI's browser UI shows the limit as its banner instead.
    return inApp && chatId ? (
      <UsageLimitNotice chatId={chatId} text={text} resetAt={resetAt} />
    ) : null;
  }
  const n = NOTICE[level];
  const Icon = n.icon;
  const body =
    level === 'reminder'
      ? text.replace(/^Shipline reminder:\s*/, '')
      : level === 'blocked'
        ? text.replace(HOOK_ERROR_PREFIX, '')
        : text;
  return (
    <div className="flex items-start gap-2 text-[13px] leading-5 text-muted-foreground" role="note">
      <Icon className={cn('mt-0.5 size-3.5 shrink-0', n.tone)} aria-hidden />
      <p className="min-w-0 break-words whitespace-pre-wrap">
        <span className={cn('font-medium', n.tone)}>{n.title}:</span>{' '}
        {level === 'info' && chatId && onOpenBackground ? (
          <BackgroundLine chatId={chatId} text={body} onOpenBackground={onOpenBackground} />
        ) : (
          body
        )}
      </p>
    </div>
  );
}

export async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success('Copied');
  } catch {
    toast.error('Could not copy. Select the text and copy it by hand.');
  }
}

/** `claude --resume <id>` with a copy button. */
export function ResumeCommand({ command }: { command: string }) {
  return (
    <div className="flex items-center gap-2">
      <code
        className="min-w-0 flex-1 truncate rounded bg-muted px-2 py-1 font-mono text-xs"
        title={command}
      >
        {command}
      </code>
      <Button variant="outline" size="xs" onClick={() => void copyText(command)}>
        <CopyIcon />
        Copy
      </Button>
    </div>
  );
}

const FATAL_TEXT: Record<NonNullable<FatalInfo['reason']>, string> = {
  parse: 'Claude printed a line the UI could not read, so the chat was stopped.',
  exit: 'Claude exited unexpectedly.',
  'resume-failed': 'Claude could not resume this chat.',
};

/**
 * The desktop app, a repo whose committed Shipline is older than 4.1.0: its hooks don't step aside in the app's chats, so they
 * run next to the app's own. "Update it" opens the workflow export (`onUpdate`, wired by the export dialog); the notice can be
 * dismissed per repo, and that is remembered on the server.
 */
export function CommittedOlderNotice({
  repoId,
  onUpdate,
  line = false,
}: {
  repoId: string;
  /** Opens the workflow export, which makes a PR that updates the committed files. No button without it. */
  onUpdate?: (repoId: string) => void;
  /** One slim amber line with Update it and Dismiss (the New chat screen), instead of the card. */
  line?: boolean;
}) {
  const queryClient = useQueryClient();
  const prefs = usePreferences(isDesktop());
  const dismiss = useMutation({
    mutationFn: () => api.setPreferences({ dismissCommittedNotice: repoId }),
    onSuccess: (saved) => queryClient.setQueryData(queryKeys.preferences, saved),
    onError: () => toast.error("Couldn't dismiss the notice."),
  });
  if (!isDesktop() || !prefs.data || prefs.data.dismissedCommittedNotice?.includes(repoId))
    return null;
  if (line)
    return (
      <div
        className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md bg-warning-bg px-3 py-1.5 text-xs text-warning"
        role="status"
      >
        <TriangleAlertIcon className="size-3.5 shrink-0" aria-hidden />
        <span className="min-w-0 flex-1">
          This repo&apos;s committed Shipline is older and runs alongside the app&apos;s workflow.
        </span>
        {onUpdate && (
          <Button
            variant="link"
            size="xs"
            className="h-auto px-0 text-warning underline"
            onClick={() => onUpdate(repoId)}
          >
            Update it
          </Button>
        )}
        <Button
          variant="link"
          size="xs"
          className="h-auto px-0 text-warning underline"
          disabled={dismiss.isPending}
          onClick={() => dismiss.mutate()}
        >
          Dismiss
        </Button>
      </div>
    );
  return (
    <Alert>
      <TriangleAlertIcon />
      <AlertTitle>Older Shipline in this repo</AlertTitle>
      <AlertDescription className="flex flex-col gap-2">
        <p>
          This repo&apos;s committed Shipline is older and runs alongside the app&apos;s workflow.
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {onUpdate && (
            <Button size="sm" onClick={() => onUpdate(repoId)}>
              Update it
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            disabled={dismiss.isPending}
            onClick={() => dismiss.mutate()}
          >
            Dismiss
          </Button>
        </div>
      </AlertDescription>
    </Alert>
  );
}

/** The chat broke: show why and the command to continue in a terminal in the same checkout. */
export function FatalNotice({
  chatId,
  fatal,
  onNewChat,
}: {
  chatId: string;
  fatal: FatalInfo;
  onNewChat: () => void;
}) {
  const command = fatal.resumeCommand ?? `claude --resume ${chatId}`;
  const desk = isDesktop();
  const accounts = useAccounts(desk);
  if (desk) {
    // The app never sends people to a terminal: the way on is a new chat (or Sign in, when that is what broke it), and the
    // detail, with the command, sits behind "Show details".
    const signedOut = accounts.data?.claude.state === 'signed-out';
    return (
      <Alert variant="warning">
        <OctagonAlertIcon />
        <AlertTitle>Chat stopped</AlertTitle>
        <AlertDescription className="flex flex-col gap-2">
          <p>{signedOut ? 'Claude Code is signed out.' : 'This chat stopped unexpectedly.'}</p>
          <div className="flex flex-wrap items-center gap-2">
            {signedOut ? (
              <Button size="sm" onClick={() => claudeIssueStore.set('claude-signed-out')}>
                Sign in to Claude
              </Button>
            ) : (
              <Button size="sm" onClick={onNewChat}>
                Start a new chat
              </Button>
            )}
            <Collapsible>
              <CollapsibleTrigger asChild>
                <Button size="sm" variant="ghost">
                  Show details
                </Button>
              </CollapsibleTrigger>
              <CollapsibleContent className="mt-2 flex flex-col gap-2">
                <p>
                  {FATAL_TEXT[fatal.reason ?? 'exit']}
                  {fatal.code != null && ` Exit code ${fatal.code}.`}
                </p>
                {fatal.stderrTail && (
                  <pre className="max-h-40 overflow-auto rounded bg-muted p-2 font-mono text-xs whitespace-pre-wrap text-foreground">
                    {fatal.stderrTail}
                  </pre>
                )}
                <ResumeCommand command={command} />
              </CollapsibleContent>
            </Collapsible>
          </div>
        </AlertDescription>
      </Alert>
    );
  }
  return (
    <Alert variant="warning">
      <OctagonAlertIcon />
      <AlertTitle>Chat stopped</AlertTitle>
      <AlertDescription className="flex flex-col gap-2">
        <p>
          {FATAL_TEXT[fatal.reason ?? 'exit']}
          {fatal.code != null && ` Exit code ${fatal.code}.`}
        </p>
        {fatal.stderrTail && (
          <pre className="max-h-40 overflow-auto rounded bg-muted p-2 font-mono text-xs whitespace-pre-wrap text-foreground">
            {fatal.stderrTail}
          </pre>
        )}
        {fatal.reason === 'resume-failed' ? (
          <div>
            <Button size="sm" onClick={onNewChat}>
              Start a new chat
            </Button>
          </div>
        ) : (
          <>
            <p>Continue in a terminal in this checkout; the hooks find the same state file.</p>
            <ResumeCommand command={command} />
          </>
        )}
      </AlertDescription>
    </Alert>
  );
}

/** After Stop: something Claude started is still running. The developer decides whether to kill it. */
export function OrphansNotice({ onKill, killing }: { onKill: () => void; killing: boolean }) {
  return (
    <Alert className="border-l-4 border-l-notice-reminder">
      <OctagonAlertIcon />
      <AlertTitle>Still running</AlertTitle>
      <AlertDescription className="flex flex-col gap-2">
        <p>Processes started in this chat are still running.</p>
        <div>
          <Button size="sm" variant="outline" disabled={killing} onClick={onKill}>
            {killing ? 'Killing...' : 'Kill them'}
          </Button>
        </div>
      </AlertDescription>
    </Alert>
  );
}

/** Shown instead of the composer when `claude` is missing or unusable (412). */
export function ClaudeMissingNotice({ code, message }: { code: string; message: string }) {
  return (
    <Alert variant="destructive">
      <BanIcon />
      <AlertTitle>
        {code === 'claude-missing' ? 'Claude Code not found' : 'Claude Code problem'}
      </AlertTitle>
      <AlertDescription>
        {code === 'claude-missing'
          ? 'Install Claude Code and sign in, then reload.'
          : `${message} Fix it, then reload.`}
      </AlertDescription>
    </Alert>
  );
}

/** Another Shipline UI holds the chat lock. There is no take-over. */
export function LockHeldNotice({ heldBy, message }: { heldBy: unknown; message: string }) {
  let port: string | null = null;
  if (typeof heldBy === 'number' || typeof heldBy === 'string') port = String(heldBy);
  else if (heldBy && typeof heldBy === 'object' && 'port' in heldBy)
    port = String((heldBy as { port: unknown }).port);
  return (
    <Alert variant="destructive">
      <BanIcon />
      <AlertTitle>Chat is locked</AlertTitle>
      <AlertDescription>
        {port ? `A chat is active in another Shipline UI on port ${port}; stop it there.` : message}
      </AlertDescription>
    </Alert>
  );
}

/** A compact summary from history: collapsed, so a long summary does not push the conversation away. */
export function CompactedNotice({ text }: { text: string }) {
  return (
    <Collapsible className="text-[13px]">
      <CollapsibleTrigger className="flex w-full items-center gap-2 text-left text-muted-foreground">
        <ShrinkIcon className="size-3.5 shrink-0" aria-hidden />
        <span className="flex-1">Conversation compacted</span>
        <span className="text-xs underline-offset-2 hover:underline">Show summary</span>
      </CollapsibleTrigger>
      <CollapsibleContent className="pt-2 pl-5.5 text-xs whitespace-pre-wrap break-words text-muted-foreground">
        {text}
      </CollapsibleContent>
    </Collapsible>
  );
}

/** The message typed ahead, above the composer: every tab shows it, with Edit and Cancel. */
export function QueuedNotice({
  queue,
  onEdit,
  onCancel,
}: {
  queue: QueuedMessage;
  /** Left out when the message carries images (they can't be put back in the box; files can). */
  onEdit?: () => void;
  onCancel: () => void;
}) {
  return (
    <div
      className="flex items-center gap-2 rounded-md border border-dashed px-3 py-1.5 text-sm"
      role="status"
    >
      <span className="min-w-0 flex-1 truncate" title={queue.text}>
        <span className="text-muted-foreground">Queued: </span>
        {queue.text || '(attachments)'}
        {queue.images > 0 && (
          <span className="text-muted-foreground">
            {' '}
            · {queue.images} image{queue.images > 1 ? 's' : ''}
          </span>
        )}
        {queue.files && queue.files.length > 0 && (
          <span className="text-muted-foreground">
            {' '}
            · {queue.files.map((f) => f.name).join(', ')}
          </span>
        )}
      </span>
      {onEdit && (
        <Button variant="ghost" size="xs" onClick={onEdit}>
          Edit
        </Button>
      )}
      <Button variant="ghost" size="xs" onClick={onCancel}>
        Cancel
      </Button>
    </div>
  );
}

/** The chat ended with a message still queued: send it by resuming, or drop it. */
export function NotSentNotice({
  queue,
  busy,
  onResumeAndSend,
  onDiscard,
}: {
  queue: QueuedMessage;
  busy: boolean;
  onResumeAndSend: () => void;
  onDiscard: () => void;
}) {
  return (
    <Alert className="border-l-4 border-l-notice-reminder py-2">
      <InfoIcon />
      <AlertTitle>Not sent: the chat ended</AlertTitle>
      <AlertDescription className="flex flex-col gap-2">
        <p className="break-words">{queue.text || '(attachments)'}</p>
        {queue.files && queue.files.length > 0 && (
          <p className="text-xs break-words text-muted-foreground">
            {queue.files.map((f) => f.name).join(', ')}
          </p>
        )}
        <div className="flex gap-2">
          <Button size="xs" disabled={busy} onClick={onResumeAndSend}>
            Resume and send
          </Button>
          <Button size="xs" variant="outline" disabled={busy} onClick={onDiscard}>
            Discard
          </Button>
        </div>
      </AlertDescription>
    </Alert>
  );
}

/**
 * The PR follow-up notice above the composer: new feedback with Address them, a closed PR with Finish task and Keep open,
 * a merged one (the task was finished). Nothing here starts by itself: every action is a click.
 */
export function PrNotice({
  pr,
  ended,
  busy,
  onAddress,
  onClose,
}: {
  pr: PrFollowup;
  /** The chat has ended: Address them resumes it first ("Resume and address"). */
  ended: boolean;
  busy: boolean;
  onAddress: () => void;
  onClose: (finish: boolean) => void;
}) {
  if (pr.number === undefined || !pr.state) return null;
  const link = (
    <a
      href={pr.url}
      target="_blank"
      rel="noreferrer"
      className="font-medium text-primary underline underline-offset-2"
    >
      PR #{pr.number}
      <span className="sr-only"> (opens in a new tab)</span>
    </a>
  );
  let body: ReactNode = null;
  let actions: ReactNode = null;
  if (pr.state === 'merged') {
    body = pr.finished ? (
      <>{link} merged, task finished.</>
    ) : (
      <>{link} merged: finish the task in the chat.</>
    );
  } else if (pr.state === 'closed') {
    if (pr.kept || pr.finished) return null;
    body = <>{link} was closed.</>;
    if (pr.canFinish !== false)
      actions = (
        <>
          <Button size="xs" disabled={busy} onClick={() => onClose(true)}>
            Finish task
          </Button>
          <Button size="xs" variant="outline" disabled={busy} onClick={() => onClose(false)}>
            Keep open
          </Button>
        </>
      );
  } else {
    if (!pr.newCount) return null;
    body = (
      <>
        {link}: {pr.summary}.
      </>
    );
    actions = (
      <Button size="xs" disabled={busy} onClick={onAddress}>
        {ended ? 'Resume and address' : 'Address them'}
      </Button>
    );
  }
  return (
    <Alert className="border-l-4 border-l-notice-reminder py-2" role="status">
      <GitPullRequestIcon />
      <AlertTitle>PR follow-up</AlertTitle>
      <AlertDescription className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <p className="min-w-0 break-words">{body}</p>
        {actions && <div className="flex gap-2">{actions}</div>}
      </AlertDescription>
    </Alert>
  );
}

const NOTIFY_TOAST = 'notify-banner';

/** "Turn on": asks the browser, then says what happened. The toast never comes back on this device either way. */
async function turnOnNotifications() {
  const result = await enableNotifications();
  dismissBanner();
  if (result === 'granted')
    toast.success(
      isDesktop()
        ? 'Notifications are on.'
        : 'Notifications are on. Change them any time in Setup.',
    );
  else if (result === 'denied')
    toast.warning(
      "This browser blocks notifications for this page. Allow them in the browser's site settings.",
    );
  else
    toast.warning(
      "The browser didn't ask. Allow notifications in its site settings (the icon left of the address), then reload.",
    );
}

/**
 * While a prompt waits: a toast at the bottom right asks once for permission to notify (it needs a click), or says
 * why there is nothing to turn on. Dismissed for good on this device. Renders nothing itself.
 */
export function NotifyBanner() {
  const { permission, dismissed } = useNotifyState();
  const unsupported = permission === 'unsupported' || !notificationsSupported();
  const show = !dismissed && (unsupported || permission === 'default');
  useEffect(() => {
    if (!show) {
      toast.dismiss(NOTIFY_TOAST);
      return;
    }
    toast.custom(
      (id) => (
        <div
          role="status"
          className="flex w-[356px] max-w-[calc(100vw-2rem)] flex-col gap-2 rounded-lg border border-l-4 border-l-notice-reminder bg-card p-3 text-card-foreground shadow-lg"
        >
          <p className="flex items-start gap-2 text-sm font-medium">
            <BellRingIcon className="mt-0.5 size-4 shrink-0 text-notice-reminder" aria-hidden />
            {unsupported
              ? 'Add to Home Screen to get notifications'
              : 'Turn on notifications to hear when Claude needs you'}
          </p>
          <p className="pl-6 text-sm text-muted-foreground">
            {unsupported
              ? 'This browser has no notifications here. The tab title still shows how many chats wait for you.'
              : 'A permission prompt or question can wait a long time; this tells you when one arrives.'}
          </p>
          <div className="flex justify-end gap-2">
            <Button
              size="xs"
              variant="outline"
              onClick={() => {
                toast.dismiss(id);
                dismissBanner();
              }}
            >
              Not now
            </Button>
            {!unsupported && (
              <Button
                size="xs"
                onClick={() => {
                  toast.dismiss(id);
                  void turnOnNotifications();
                }}
              >
                Turn on
              </Button>
            )}
          </div>
        </div>
      ),
      { id: NOTIFY_TOAST, duration: Infinity },
    );
    return () => {
      toast.dismiss(NOTIFY_TOAST);
    };
  }, [show, unsupported]);
  return null;
}
