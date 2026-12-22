import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  ExternalLinkIcon,
  Loader2Icon,
  MonitorPlayIcon,
  PlayIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SquareIcon,
} from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/cn';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { api } from '@/lib/api';
import { isDesktop } from '@/lib/desktop';
import type { DevLive, DevServer } from '@/lib/types';
import { chatStore, useChatLive } from '@/pages/chat/chat-store';

const STOPPED: DevLive = {
  state: 'stopped',
  url: null,
  embeddable: true,
  exitCode: null,
  startedAt: null,
  log: [],
};

/** The dev server's output: monospace, not announced line by line, kept at the bottom unless the reader scrolled up. */
function LogView({ lines, label = 'Dev server output' }: { lines: string[]; label?: string }) {
  const box = useRef<HTMLPreElement>(null);
  const pinned = useRef(true);
  useEffect(() => {
    const el = box.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [lines]);
  return (
    <pre
      ref={box}
      tabIndex={0}
      role="region"
      aria-label={label}
      aria-live="off"
      onScroll={(e) => {
        const el = e.currentTarget;
        pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      }}
      className="max-h-40 min-h-10 overflow-auto rounded-b-lg border-t bg-muted p-2 font-mono text-[11.5px] leading-relaxed whitespace-pre-wrap text-foreground"
    >
      {lines.length ? lines.join('\n') : '(no output yet)'}
    </pre>
  );
}

/** The logs, collapsible; opened by the states that need them (no URL found, crashed). */
function Logs({ lines, openBy }: { lines: string[]; openBy: boolean }) {
  const [open, setOpen] = useState(openBy);
  useEffect(() => {
    if (openBy) setOpen(true);
  }, [openBy]);
  return (
    <details
      open={open}
      onToggle={(e) => setOpen(e.currentTarget.open)}
      className="mt-3 rounded-lg border"
    >
      <summary className="min-h-9 cursor-pointer rounded-lg px-3 py-2 text-[13px] font-medium">
        Logs
        <span className="ml-2 text-xs font-normal text-muted-foreground">
          {lines.length} {lines.length === 1 ? 'line' : 'lines'}
        </span>
      </summary>
      <LogView lines={lines} />
    </details>
  );
}

function Empty({
  title,
  children,
  action,
}: {
  title: string;
  children: React.ReactNode;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-2 px-3 py-7 text-center">
      <span className="flex size-11 items-center justify-center rounded-xl bg-muted text-muted-foreground">
        <MonitorPlayIcon className="size-5" aria-hidden />
      </span>
      <p className="text-sm font-semibold">{title}</p>
      <p className="max-w-[28ch] text-xs text-muted-foreground">{children}</p>
      {action}
    </div>
  );
}

/** The framed app, with a reload button. Never proxied: the browser asks the app itself. */
function Embed({ url, embeddable }: { url: string; embeddable: boolean }) {
  const [reload, setReload] = useState(0);
  if (!embeddable) {
    return (
      <div className="mt-3 flex flex-col items-start gap-2 rounded-lg border bg-muted/50 p-3 text-sm">
        <p>This app doesn&apos;t allow being shown inside Shipline.</p>
        <Button variant="outline" size="sm" asChild>
          <a href={url} target="_blank" rel="noreferrer">
            Open <ExternalLinkIcon aria-hidden />
          </a>
        </Button>
      </div>
    );
  }
  return (
    <div className="mt-3 overflow-hidden rounded-lg border">
      <div className="flex items-center gap-1 border-b bg-muted px-1.5 py-0.5">
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Reload the preview"
          onClick={() => setReload((n) => n + 1)}
        >
          <RefreshCwIcon />
        </Button>
        <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">
          {url}
        </span>
      </div>
      <iframe
        key={reload}
        title="App preview"
        src={url}
        // Scripts and forms work; the framed app can't navigate Shipline itself.
        sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals"
        className="block h-[380px] w-full bg-white"
      />
    </div>
  );
}

/**
 * The Preview tab: starts and stops the chat's dev server (`commands.dev`), shows its URL and output, and can frame the
 * running app. Nothing starts by itself. On a phone there is no embed: localhost only opens on the computer that runs
 * Shipline.
 */
export function PreviewPane({
  chatId,
  phone = false,
  onOpenSetup,
}: {
  chatId: string;
  phone?: boolean;
  /** "Open Setup" (in the desktop app, "Open settings") in the empty state: this project's Setup or Settings. */
  onOpenSetup?: () => void;
}) {
  const live = useChatLive(chatId).dev;
  const [embed, setEmbed] = useState(false);
  // The command and the first reading come from the server; SSE keeps the state and log current from then on.
  const q = useQuery<DevServer>({
    queryKey: ['dev', chatId],
    queryFn: () => api.devStatus(chatId),
    staleTime: 0,
    refetchOnMount: 'always',
  });
  useEffect(() => {
    if (q.data) {
      const { command: _command, override: _override, ...dev } = q.data;
      chatStore.setDev(chatId, dev);
    }
  }, [chatId, q.data]);

  const apply = (d: DevServer) => {
    const { command: _command, override: _override, ...dev } = d;
    chatStore.setDev(chatId, dev);
  };
  const start = useMutation({
    mutationFn: () => api.devStart(chatId),
    onSuccess: apply,
    onError: (e) => toast.error(e instanceof Error ? e.message : "Couldn't start the dev server."),
  });
  const stop = useMutation({
    mutationFn: () => api.devStop(chatId),
    onSuccess: apply,
    onError: (e) => toast.error(e instanceof Error ? e.message : "Couldn't stop the dev server."),
  });

  const command = q.data?.command ?? '';
  const dev = live ?? (q.data ? { ...q.data } : STOPPED);
  const state = dev.state === 'stopped' && !command && q.data ? 'none' : dev.state;
  const busy = start.isPending || stop.isPending;

  if (q.isPending && !live) return <p className="p-1 text-sm text-muted-foreground">Loading...</p>;

  // How this server came to be: nothing for one you started, a note for Claude's and for one that was already running.
  const originNote = dev.adopted ? (
    <p className="mt-2 text-xs text-muted-foreground">Adopted: started outside Shipline.</p>
  ) : dev.auto ? (
    <p className="mt-2 text-xs text-muted-foreground">Started by Claude.</p>
  ) : null;
  const startButton = (label: string, Icon = PlayIcon) => (
    <Button size="sm" disabled={busy} onClick={() => start.mutate()}>
      <Icon aria-hidden />
      {label}
    </Button>
  );
  const stopButton = (
    <Button variant="outline" size="sm" disabled={busy} onClick={() => stop.mutate()}>
      <SquareIcon aria-hidden />
      Stop
    </Button>
  );
  const openLink = dev.url && (
    <Button variant="outline" size="sm" asChild>
      <a href={dev.url} target="_blank" rel="noreferrer">
        Open <ExternalLinkIcon aria-hidden />
      </a>
    </Button>
  );
  const localNote = phone && (
    <p className="mt-3 text-xs text-muted-foreground">
      localhost opens only on the computer running Shipline.
    </p>
  );

  if (state === 'none') {
    return (
      <Empty
        title="No dev command"
        action={
          onOpenSetup && (
            <Button variant="outline" size="sm" onClick={onOpenSetup}>
              {isDesktop() ? 'Open settings' : 'Open Setup'}
            </Button>
          )
        }
      >
        Set a dev command in {isDesktop() ? 'Settings' : 'Setup'} to run your app from here, for
        example npm run dev.
      </Empty>
    );
  }

  if (state === 'stopped') {
    return (
      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <Badge variant="secondary">Stopped</Badge>
          <code className="min-w-0 flex-1 truncate rounded bg-muted px-1.5 py-0.5 font-mono text-xs">
            {command}
          </code>
        </div>
        <div>{startButton('Start')}</div>
        {dev.log.length > 0 && <Logs lines={dev.log} openBy={false} />}
        {localNote}
      </div>
    );
  }

  if (state === 'starting') {
    return (
      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-2 text-sm" role="status">
          <Loader2Icon className="size-4 animate-spin motion-reduce:animate-none" aria-hidden />
          Starting the dev server...
        </div>
        {originNote}
        <div>{stopButton}</div>
        <div className="rounded-lg border">
          <LogView lines={dev.log.slice(-8)} />
        </div>
      </div>
    );
  }

  if (state === 'crashed') {
    return (
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="destructive">
            {dev.exitCode === null ? 'Exited' : `Exited with code ${dev.exitCode}`}
          </Badge>
          <span className="text-xs text-muted-foreground">The dev server is not running.</span>
        </div>
        <div>{startButton('Restart', RotateCcwIcon)}</div>
        <Logs lines={dev.log} openBy />
        {localNote}
      </div>
    );
  }

  if (state === 'no-url') {
    return (
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline">Running</Badge>
          <span className="text-xs text-muted-foreground">
            No URL found in its output yet. It keeps running.
          </span>
        </div>
        {originNote}
        <div>{stopButton}</div>
        <Logs lines={dev.log} openBy />
        {localNote}
      </div>
    );
  }

  // running
  return (
    <div className="flex flex-col">
      <div className="flex items-center gap-2">
        <Badge variant="secondary" className="text-stage-done">
          Running
        </Badge>
      </div>
      {originNote}
      <p className="mt-2 rounded-lg bg-muted px-2.5 py-2 font-mono text-[13px] break-all">
        {dev.url}
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        {openLink}
        {!dev.adopted && stopButton}
      </div>
      {!phone && (
        <label className={cn('mt-3 flex min-h-8 items-center gap-2 text-[13px]', 'cursor-pointer')}>
          <Switch checked={embed} onCheckedChange={setEmbed} />
          Show preview
        </label>
      )}
      {!phone && embed && dev.url && <Embed url={dev.url} embeddable={dev.embeddable} />}
      {dev.adopted ? (
        <p className="mt-3 text-xs text-muted-foreground">
          Shipline didn&apos;t start this server, so its output isn&apos;t shown here.
        </p>
      ) : (
        <Logs lines={dev.log} openBy={false} />
      )}
      {localNote}
    </div>
  );
}
