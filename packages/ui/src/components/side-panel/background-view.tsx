import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckIcon, CopyIcon } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { useChatBackground } from '@/lib/queries';
import type { BackgroundOutput } from '@/lib/types';
import {
  StateMark,
  backgroundElapsed,
  backgroundStateLabel,
  backgroundTitle,
  useNow,
} from '@/components/side-panel/overview-list';
import { Gone } from '@/components/side-panel/tab-strip';

const POLL_MS = 1000;
/** The text kept in view: the server sends at most 256 KB per request; appended reads stay under twice that. */
const KEEP_CHARS = 512 * 1024;

function useVisible(ref: React.RefObject<HTMLElement | null>): boolean {
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    const el = ref.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(([e]) => setVisible(e.isIntersecting));
    io.observe(el);
    return () => io.disconnect();
  }, [ref]);
  const [tabVisible, setTabVisible] = useState(() => document.visibilityState !== 'hidden');
  useEffect(() => {
    const on = () => setTabVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, []);
  return visible && tabVisible;
}

/** The tail of a background task's output file; while it runs, new output is asked for every second (only while visible). */
function Output({ chatId, taskId, running }: { chatId: string; taskId: string; running: boolean }) {
  const box = useRef<HTMLPreElement>(null);
  const wrap = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const visible = useVisible(wrap);
  const [out, setOut] = useState<{
    text: string;
    size: number;
    truncated: boolean;
    missing: boolean;
  } | null>(null);
  const [error, setError] = useState(false);
  const [copied, setCopied] = useState(false);
  const size = useRef(0);
  const wasRunning = useRef(running);

  const read = useCallback(async () => {
    try {
      const r: BackgroundOutput = await api.chatBackgroundOutput(chatId, taskId, size.current);
      setError(false);
      if (r.missing) {
        setOut({ text: '', size: 0, truncated: false, missing: true });
        return;
      }
      setOut((prev) => {
        // The first read, a gap (more than 256 KB since the last one) or a file that restarted replaces what is shown;
        // later reads append.
        if (!prev || prev.missing || r.truncated || r.size < prev.size)
          return { text: r.text, size: r.size, truncated: r.truncated, missing: false };
        if (r.text === '') return prev.size === r.size ? prev : { ...prev, size: r.size };
        const joined = prev.text + r.text;
        const text = joined.slice(-KEEP_CHARS);
        return {
          text,
          size: r.size,
          truncated: prev.truncated || text.length < joined.length,
          missing: false,
        };
      });
      size.current = r.size;
    } catch {
      setError(true);
    }
  }, [chatId, taskId]);

  // The first read, and a poll while the task runs and the view is on screen. One last read after it ends.
  useEffect(() => {
    if (!visible) return;
    void read();
    if (!running) return;
    const t = setInterval(() => void read(), POLL_MS);
    return () => clearInterval(t);
  }, [visible, running, read]);
  useEffect(() => {
    if (wasRunning.current && !running) void read();
    wasRunning.current = running;
  }, [running, read]);

  useEffect(() => {
    const el = box.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [out?.text]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(out?.text ?? '');
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error("Couldn't copy the output.");
    }
  };

  return (
    <div ref={wrap} className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b px-3 py-1.5">
        <span className="flex-1 text-xs text-muted-foreground">Output</span>
        <Button variant="outline" size="xs" disabled={!out?.text} onClick={() => void copy()}>
          {copied ? <CheckIcon /> : <CopyIcon />}
          Copy output
        </Button>
      </div>
      {out?.missing ? (
        <p className="p-4 text-sm text-muted-foreground">
          Output no longer available (Claude keeps it in a temporary folder).
        </p>
      ) : (
        <pre
          ref={box}
          tabIndex={0}
          role="region"
          aria-label="Background task output"
          aria-live="off"
          onScroll={(e) => {
            const el = e.currentTarget;
            pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
          }}
          className="min-h-0 flex-1 overflow-auto p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {out?.truncated && (
            <span className="mb-2 block text-muted-foreground italic">
              Earlier output not shown
            </span>
          )}
          {out === null
            ? error
              ? 'Could not read the output.'
              : 'Loading...'
            : out.text || '(no output yet)'}
        </pre>
      )}
    </div>
  );
}

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString() : null);

/**
 * The Background task tab: the description and command (monospace, with a copy button), the state with its exit code, the
 * start time and duration, and the output below. Watch only: there is no stop button.
 */
export function BackgroundView({
  chatId,
  taskId,
  onClose,
}: {
  chatId: string;
  taskId: string;
  onClose?: () => void;
}) {
  const query = useChatBackground(chatId);
  const task = query.data?.tasks.find((t) => t.taskId === taskId);
  const now = useNow(task?.state === 'running');
  const [copied, setCopied] = useState(false);
  if (query.isPending) return <p className="p-4 text-sm text-muted-foreground">Loading...</p>;
  if (!task) return <Gone onClose={onClose} />;
  const elapsed = backgroundElapsed(task, now);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(task.command);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error("Couldn't copy the command.");
    }
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex shrink-0 flex-col gap-1.5 border-b px-3 py-2 text-sm">
        <div className="flex min-w-0 items-center gap-2">
          <StateMark state={task.state} />
          <h3 className="min-w-0 flex-1 truncate font-semibold">{backgroundTitle(task)}</h3>
          <span className="shrink-0 text-xs text-muted-foreground" aria-live="off">
            {[backgroundStateLabel(task), elapsed].filter(Boolean).join(' · ')}
          </span>
        </div>
        <div className="flex items-start gap-2">
          <code className="min-w-0 flex-1 rounded bg-muted px-2 py-1 font-mono text-xs [overflow-wrap:anywhere] whitespace-pre-wrap">
            {task.command}
          </code>
          <Button
            variant="ghost"
            size="icon"
            className="size-7 shrink-0"
            aria-label="Copy the command"
            title="Copy the command"
            onClick={() => void copy()}
          >
            {copied ? <CheckIcon /> : <CopyIcon />}
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          {[task.startedAt ? `Started ${when(task.startedAt)}` : null, task.summary]
            .filter(Boolean)
            .join(' · ')}
        </p>
      </header>
      <Output chatId={chatId} taskId={taskId} running={task.state === 'running'} />
    </div>
  );
}
