import { useEffect, useRef, useState } from 'react';
import { ApiError, api } from '@/lib/api';
import { cn } from '@/lib/cn';
import { isLocalBrowser, useTasks } from '@/lib/queries';
import type { QaLiveState, TestRun } from '@/lib/types';
import { CaseList } from '@/components/test-cases';

/** How soon the next state is asked for once the last answer is in (never two requests at once). */
const POLL_MS = 250;
/** After a failed request. */
const RETRY_MS = 2000;

const folderName = (dir: string) => dir.split(/[\\/]/).filter(Boolean).pop() ?? dir;

function useTabVisible(): boolean {
  const [visible, setVisible] = useState(() => document.visibilityState === 'visible');
  useEffect(() => {
    const on = () => setVisible(document.visibilityState === 'visible');
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, []);
  return visible;
}

/**
 * The state of the run, asked for with a timeout after each answer. Only while the view is mounted, the window is visible
 * and the run is going (the server's answer, or the task's own run state: a rerun starts it again). Closing the tab,
 * switching away or hiding the window stops the requests, and so the capture.
 */
function useQaLive(chatId: string, taskId: string, taskRunState: TestRun['state'] | null) {
  const visible = useTabVisible();
  const [data, setData] = useState<QaLiveState | null>(null);
  const [error, setError] = useState<'forbidden' | 'gone' | 'failed' | null>(null);
  const last = useRef('');
  const going = data === null || data.run?.state === 'running' || taskRunState === 'running';
  const poll = visible && going && error !== 'forbidden' && error !== 'gone' && isLocalBrowser();

  useEffect(() => {
    if (!poll) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = async () => {
      let wait = POLL_MS;
      try {
        const next = await api.qaLive(chatId, taskId);
        if (cancelled) return;
        const json = JSON.stringify(next);
        if (json !== last.current) {
          last.current = json;
          setData(next);
        }
        setError(null);
      } catch (e) {
        if (cancelled) return;
        if (e instanceof ApiError && e.status === 403) {
          setError('forbidden');
          return;
        }
        if (e instanceof ApiError && e.status === 404) {
          setError('gone');
          return;
        }
        setError('failed');
        wait = RETRY_MS;
      }
      timer = setTimeout(() => void tick(), wait);
    };
    void tick();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [poll, chatId, taskId]);

  return { data, error };
}

/**
 * The latest picture. The next one loads in the background and replaces the shown one only when it is ready, so the
 * view never flickers or goes blank between frames.
 */
function Picture({
  chatId,
  taskId,
  frame,
  alt,
}: {
  chatId: string;
  taskId: string;
  frame: number;
  alt: string;
}) {
  const [shown, setShown] = useState<{ src: string; frame: number } | null>(null);
  const wanted = useRef(0);
  useEffect(() => {
    if (frame <= 0 || frame === wanted.current) return;
    wanted.current = frame;
    const src = api.qaLiveFrameUrl(chatId, taskId, frame);
    const img = new Image();
    img.onload = () => {
      if (wanted.current === frame) setShown({ src, frame });
    };
    img.src = src;
    return () => {
      img.onload = null;
    };
  }, [chatId, taskId, frame]);
  if (!shown) return <Notice>Waiting for the page...</Notice>;
  return (
    <img
      src={shown.src}
      alt={alt}
      className="block h-auto w-full rounded-md border bg-muted"
      draggable={false}
    />
  );
}

/** A command case: the command and its output as it is printed, scrolled to the end. */
function Terminal({ command, output }: { command: string; output: string }) {
  const box = useRef<HTMLPreElement>(null);
  const pinned = useRef(true);
  useEffect(() => {
    const el = box.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  }, [output]);
  return (
    <pre
      ref={box}
      tabIndex={0}
      role="region"
      aria-label="Command output"
      aria-live="off"
      onScroll={(e) => {
        const el = e.currentTarget;
        pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      }}
      className="max-h-72 min-h-24 overflow-auto rounded-md border bg-muted p-2 font-mono text-xs leading-relaxed whitespace-pre-wrap [overflow-wrap:anywhere]"
    >
      {`$ ${command}\n${output || '(no output yet)'}`}
    </pre>
  );
}

function Notice({ children }: { children: React.ReactNode }) {
  return (
    <p className="rounded-md border bg-muted/50 p-3 text-sm text-muted-foreground">{children}</p>
  );
}

function Steps({ steps, index }: { steps: { text: string; ok: boolean | null }[]; index: number }) {
  if (steps.length === 0) return null;
  return (
    <ol aria-label="Steps" className="flex flex-col gap-1 text-xs">
      {steps.map((s, i) => {
        const current = s.ok === null && i === index;
        return (
          <li key={i} className="flex gap-1.5">
            <span
              className={cn(
                'w-3 shrink-0 text-center',
                s.ok === true && 'text-stage-done',
                s.ok === false && 'text-destructive',
                s.ok === null && !current && 'text-muted-foreground',
                current && 'text-primary',
              )}
              role="img"
              aria-label={
                s.ok === true ? 'Done' : s.ok === false ? 'Failed' : current ? 'Now' : 'Waiting'
              }
            >
              {s.ok === true ? '✓' : s.ok === false ? '✗' : current ? '▸' : '·'}
            </span>
            <span
              className={cn(
                'min-w-0 [overflow-wrap:anywhere]',
                current && 'font-medium',
                s.ok === null && !current && 'text-muted-foreground',
              )}
            >
              {s.text}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** What the view shows while the run goes: the page or the command, and the case's steps. */
function Running({
  chatId,
  taskId,
  live,
}: {
  chatId: string;
  taskId: string;
  live: NonNullable<QaLiveState['live']>;
}) {
  if (live.phase === 'starting') return <Notice>Starting the app for QA...</Notice>;
  const step = live.steps[live.stepIndex]?.text;
  return (
    <>
      {live.command !== null ? (
        <Terminal command={live.command} output={live.output} />
      ) : (
        <Picture
          chatId={chatId}
          taskId={taskId}
          frame={live.frame}
          alt={step ? `The page now: ${step}` : 'The page now'}
        />
      )}
      <Steps steps={live.steps} index={live.stepIndex} />
    </>
  );
}

/**
 * The QA tab: what QA is doing right now, watch only (a click on the picture does nothing). Top: this run's counts and the
 * current case. Middle: the page as QA uses it, or the command's output. Below: the case's steps. When the run ends, the
 * result with the failed cases first. Mac app only: a paired phone sees the progress and the results in the task panel.
 */
export function QaLive({ chatId, taskId }: { chatId: string; taskId: string }) {
  const tasks = useTasks();
  const task = tasks.data?.tasks.find((t) => folderName(t.dir) === taskId);
  const cases = task?.testCases && !('error' in task.testCases) ? task.testCases : null;
  const { data, error } = useQaLive(chatId, taskId, cases?.run?.state ?? null);
  const mac = isLocalBrowser();
  const run = data?.run ?? null;
  const live = data?.live ?? null;
  const running = run?.state === 'running';
  const caseId = running ? (live?.caseId ?? null) : null;
  const [announce, setAnnounce] = useState('');
  useEffect(() => {
    if (caseId) setAnnounce(`Now testing ${caseId}${live?.title ? `: ${live.title}` : ''}`);
    // The title belongs to the case, so a new case id is the only trigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [caseId]);

  let body: React.ReactNode;
  if (!mac || error === 'forbidden') {
    body = <Notice>Watching works on your Mac. Here you see the progress and the results.</Notice>;
  } else if (error === 'gone') {
    body = <Notice>This run isn&apos;t available any more.</Notice>;
  } else if (!data) {
    body = (
      <Notice>{error === 'failed' ? "Couldn't reach QA. Trying again..." : 'Loading...'}</Notice>
    );
  } else if (!run) {
    body = <Notice>No QA run yet.</Notice>;
  } else if (running) {
    body = live ? (
      <Running chatId={chatId} taskId={taskId} live={live} />
    ) : (
      <Notice>Waiting for the page...</Notice>
    );
  } else {
    body = (
      <>
        <p className="text-sm font-medium">
          {run.state === 'interrupted' ? 'The run stopped before it finished.' : 'QA is done.'}
        </p>
        {cases ? (
          <div className="flex flex-col gap-2 text-xs">
            <CaseList cases={cases.cases} failedFirst />
          </div>
        ) : null}
      </>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="flex shrink-0 flex-col gap-1 border-b px-3 py-2 text-sm">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
          <h3 className="font-semibold">{run ? `${run.done} of ${run.total}` : 'QA'}</h3>
          {run && (
            <span className="text-xs text-muted-foreground">
              <span className="text-stage-done">{run.passed} passed</span>
              {' · '}
              <span className={cn(run.failed > 0 && 'text-destructive')}>{run.failed} failed</span>
              {run.notRun > 0 && ` · ${run.notRun} not run`}
            </span>
          )}
        </div>
        {running && live?.caseId && (
          <p className="min-w-0 text-xs [overflow-wrap:anywhere]">
            <span className="font-mono">{live.caseId}</span>
            {live.title ? ` ${live.title}` : ''}
          </p>
        )}
        <div role="status" aria-live="polite" className="sr-only">
          {announce}
        </div>
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">{body}</div>
    </div>
  );
}
