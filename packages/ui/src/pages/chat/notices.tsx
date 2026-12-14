import { useEffect, type ReactNode } from 'react';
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
} from 'lucide-react';
import { cn } from 'cn';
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
import { useChatUsage } from '@/lib/queries';
import { usageSessionHash } from '@/lib/routes';
import { cacheWrite, fmtCost, fmtTokens, totalTokens } from '@/lib/usage';
import type { FatalInfo } from '@/pages/chat/chat-store';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import type { ChatResult, NoticeLevel } from '@/pages/chat/timeline';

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

/** One notice in the timeline. For "Shipline reminder:" text the prefix is dropped (the title says it). */
export function NoticeItem({ level, text }: { level: NoticeLevel; text: string }) {
  const n = NOTICE[level];
  const Icon = n.icon;
  const body = level === 'reminder' ? text.replace(/^Shipline reminder:\s*/, '') : text;
  return (
    <div className="flex items-start gap-2 text-[13px] leading-5 text-muted-foreground" role="note">
      <Icon className={cn('mt-0.5 size-3.5 shrink-0', n.tone)} aria-hidden />
      <p className="min-w-0 break-words whitespace-pre-wrap">
        <span className={cn('font-medium', n.tone)}>{n.title}:</span> {body}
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
  return (
    <Alert variant="destructive">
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

/**
 * The usage line under the chat: the whole chat's tokens and API-equivalent cost from the usage index, refreshed when a
 * turn ends, then the last turn's duration and turns. Until the index has the session, the cost is the last `result`'s
 * (Claude's running total for the session) and the token counts are left out: a result's own counts are one turn's,
 * without the cache.
 */
export function ChatUsageLine({
  chatId,
  repoId,
  result,
  busy = false,
}: {
  chatId: string;
  repoId: string | null;
  result: ChatResult | null;
  busy?: boolean;
}) {
  const usage = useChatUsage(repoId, chatId, busy);
  const { refetch } = usage;
  useEffect(() => {
    if (result) void refetch();
  }, [result, refetch]);

  const t = usage.data?.totals;
  const chat: string[] = [];
  if (t && t.requests > 0) {
    chat.push(fmtCost(t.costUsd));
    chat.push(
      `${fmtTokens(totalTokens(t))} tokens (${fmtTokens(t.output)} out · ${fmtTokens(t.cacheRead)} cache read · ${fmtTokens(cacheWrite(t))} cache write · ${fmtTokens(t.input)} in)`,
    );
  } else if (result?.costUsd !== undefined) {
    chat.push(`$${result.costUsd.toFixed(2)}`);
  }
  const turn: string[] = [];
  if (result?.durationMs !== undefined) turn.push(`${(result.durationMs / 1000).toFixed(1)} s`);
  if (result?.turns !== undefined)
    turn.push(`${result.turns} ${result.turns === 1 ? 'turn' : 'turns'}`);
  if (chat.length === 0 && turn.length === 0) return null;
  const href = t && t.requests > 0 && repoId ? usageSessionHash(repoId, chatId) : null;
  return (
    <p className="text-xs text-muted-foreground">
      {chat.length > 0 && (
        <>
          <span title="API-equivalent cost of every request in this chat, subagents included">
            This chat: {chat.join(' · ')}
          </span>
          {href && (
            <>
              {' · '}
              <a href={href} className="underline underline-offset-2 hover:text-foreground">
                Open usage
              </a>
            </>
          )}
        </>
      )}
      {chat.length > 0 && turn.length > 0 && ' · '}
      {turn.length > 0 && `Last turn: ${turn.join(', ')}`}
    </p>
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
  /** Left out when the message carries attachments (they can't be put back in the box). */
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
  if (result === 'granted') toast.success('Notifications are on. Change them any time in Setup.');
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
