import { useState } from 'react';
import { ChevronDownIcon, ChevronRightIcon, EyeIcon } from 'lucide-react';
import { cn } from '@/lib/cn';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { Gone } from '@/components/side-panel/tab-strip';
import { isLocalBrowser, useTasks } from '@/lib/queries';
import { reviewPanel } from '@/lib/review-panel';
import type { TaskTestCases, TestCase, TestCaseEvidence, TestCaseStatus } from '@/lib/types';

const STATUS_TEXT: Record<TestCaseStatus, string> = {
  passed: 'Passed',
  failed: 'Failed',
  'not-run': 'Not run',
  running: 'Running',
};

/** A case's status as a small badge: passed in the success colour, failed destructive, not run muted. */
function StatusBadge({ status }: { status: TestCaseStatus }) {
  return (
    <Badge
      variant={status === 'failed' ? 'destructive' : 'outline'}
      className={cn(
        status === 'passed' && 'text-stage-done',
        status === 'not-run' && 'text-muted-foreground',
        status === 'running' && 'text-primary',
      )}
    >
      {STATUS_TEXT[status]}
    </Badge>
  );
}

const fileName = (p: string) => p.split(/[\\/]/).pop() || p;

/** The steps of a case: the recorded results (a check or a cross each) once it ran, else the steps in words. */
function Steps({ c }: { c: TestCase }) {
  const results = c.evidence.filter(
    (e): e is Extract<TestCaseEvidence, { kind: 'step' }> => e.kind === 'step',
  );
  if (results.length === 0 && c.steps.length === 0) return null;
  return (
    <div>
      <dt className="text-muted-foreground">Steps</dt>
      <dd>
        <ol className="flex flex-col gap-0.5">
          {(results.length > 0
            ? results.map((r) => ({ text: r.text, ok: r.ok, error: r.error }))
            : c.steps.map((text) => ({ text, ok: null as boolean | null, error: undefined }))
          ).map((s, i) => (
            <li key={i} className="flex gap-1.5">
              {s.ok === null ? (
                <span className="w-3 shrink-0 text-muted-foreground" aria-hidden>
                  {i + 1}.
                </span>
              ) : (
                <span
                  className={cn('w-3 shrink-0', s.ok ? 'text-stage-done' : 'text-destructive')}
                  role="img"
                  aria-label={s.ok ? 'Passed' : 'Failed'}
                >
                  {s.ok ? '✓' : '✗'}
                </span>
              )}
              <span className="min-w-0 [overflow-wrap:anywhere]">
                {s.text}
                {s.error && <span className="text-destructive"> ({s.error})</span>}
              </span>
            </li>
          ))}
        </ol>
      </dd>
    </div>
  );
}

function Evidence({ ev }: { ev: TestCaseEvidence }) {
  if (ev.kind === 'screenshot') {
    if (ev.missing)
      return <p className="text-muted-foreground">Evidence missing: {fileName(ev.path)}</p>;
    return (
      <figure className="flex flex-col gap-1">
        <button
          type="button"
          className="block w-full text-left"
          aria-label={`Open the screenshot${ev.caption ? `: ${ev.caption}` : ''}`}
          onClick={() => reviewPanel.open({ kind: 'doc', path: ev.path, name: fileName(ev.path) })}
        >
          <img
            src={api.rawFileUrl(ev.path)}
            alt={ev.caption || 'Screenshot'}
            loading="lazy"
            className="max-w-full rounded-md border"
          />
        </button>
        {ev.caption && (
          <figcaption className="text-muted-foreground [overflow-wrap:anywhere]">
            {ev.caption}
          </figcaption>
        )}
      </figure>
    );
  }
  if (ev.kind === 'output') {
    return (
      <div className="flex flex-col gap-1">
        <p className="text-muted-foreground">
          Exit {ev.exit === null ? 'none (did not run)' : ev.exit}
        </p>
        <pre className="max-h-60 overflow-auto rounded-md border bg-muted p-2 font-mono text-xs whitespace-pre-wrap">
          {`$ ${ev.command}\n${ev.output || '(no output)'}`}
        </pre>
      </div>
    );
  }
  return null;
}

export function CaseRow({ c }: { c: TestCase }) {
  const [open, setOpen] = useState(false);
  const Chevron = open ? ChevronDownIcon : ChevronRightIcon;
  const evidence = c.evidence.filter((e) => e.kind !== 'step');
  return (
    <li>
      <button
        type="button"
        className="flex w-full flex-wrap items-center gap-x-2 gap-y-1 text-left"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Chevron className="size-3 shrink-0 text-muted-foreground" aria-hidden />
        <span className="font-mono">{c.id}</span>
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{c.title}</span>
        <StatusBadge status={c.status} />
        <span className="text-muted-foreground">{c.type}</span>
      </button>
      {open && (
        <dl className="mt-1.5 ml-5 flex flex-col gap-2 border-l pl-3">
          <div>
            <dt className="text-muted-foreground">Covers</dt>
            <dd className="[overflow-wrap:anywhere]">{c.criterion}</dd>
          </div>
          <Steps c={c} />
          <div>
            <dt className="text-muted-foreground">Expected</dt>
            <dd className="[overflow-wrap:anywhere]">{c.expected}</dd>
          </div>
          {c.reason && (
            <div>
              <dt className="text-muted-foreground">
                {c.status === 'failed' ? 'Why it failed' : 'Why not run'}
              </dt>
              <dd className="[overflow-wrap:anywhere]">{c.reason}</dd>
            </div>
          )}
          {evidence.length > 0 && (
            <div className="flex flex-col gap-2">
              <dt className="text-muted-foreground">Evidence</dt>
              {evidence.map((ev, i) => (
                <dd key={i}>
                  <Evidence ev={ev} />
                </dd>
              ))}
            </div>
          )}
        </dl>
      )}
    </li>
  );
}

const RANK: Record<TestCaseStatus, number> = { failed: 0, running: 1, 'not-run': 1, passed: 2 };

/** The cases in their own order, or failed first, then not run, then passed (each group keeps its order). */
export function sortCases(cases: TestCase[], failedFirst: boolean): TestCase[] {
  if (!failedFirst) return cases;
  return [...cases].sort((a, b) => RANK[a.status] - RANK[b.status]);
}

/** One row per case; they open to the criterion, steps, expected result, reason and evidence. */
export function CaseList({
  cases,
  failedFirst = false,
}: {
  cases: TestCase[];
  failedFirst?: boolean;
}) {
  if (cases.length === 0) return <p className="text-muted-foreground">No cases yet.</p>;
  return (
    <ul className="flex flex-col gap-1.5">
      {sortCases(cases, failedFirst).map((c) => (
        <CaseRow key={c.id} c={c} />
      ))}
    </ul>
  );
}

/** The task folder's name: what the QA and Test cases tabs know the task by. */
export const taskFolder = (dir: string) => dir.split(/[\\/]/).filter(Boolean).pop() ?? dir;

/** "54 test cases", or "12 of 54 test cases" while QA runs them. */
export function casesText(t: Exclude<TaskTestCases, { error: string }>): string {
  const n = t.run?.state === 'running' ? t.run.total : t.cases.length;
  const words = `${n} test ${n === 1 ? 'case' : 'cases'}`;
  return t.run?.state === 'running' ? `${t.run.done} of ${words}` : words;
}

/** Opens QA's live view (Mac app only). */
function WatchButton({ taskId }: { taskId: string }) {
  if (!isLocalBrowser()) return null;
  return (
    <Button
      type="button"
      variant="outline"
      size="xs"
      onClick={() => reviewPanel.open({ kind: 'qa', taskId })}
    >
      <EyeIcon />
      Watch
    </Button>
  );
}

/**
 * The Verify step's one line about the test cases: how many there are, how far QA is while it runs them (with Watch), and
 * after a run how many passed and failed. The cases themselves open from Documents, or from the count here.
 */
export function TestCasesLine({ testCases, taskId }: { testCases: TaskTestCases; taskId: string }) {
  if ('error' in testCases) return null;
  const { counts, run } = testCases;
  const running = run?.state === 'running';
  const { passed, failed } = running && run ? run : counts;
  return (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
      <Button
        type="button"
        variant="link"
        size="xs"
        className="h-auto min-h-6 px-0 text-xs tabular-nums max-md:min-h-11"
        onClick={() => reviewPanel.open({ kind: 'cases', taskId })}
      >
        {casesText(testCases)}
      </Button>
      {!running && passed > 0 && <span className="text-stage-done">{passed} passed</span>}
      {failed > 0 && <span className="text-destructive">{failed} failed</span>}
      {running && <WatchButton taskId={taskId} />}
    </div>
  );
}

/**
 * The Test cases tab (QA's `test-cases.json`): the counts, QA's own note (folded), and one row per case that opens to its
 * criterion, steps, expected result, reason and the evidence the runner captured (screenshots, command output).
 */
export function TestCasesView({ taskId, onClose }: { taskId: string; onClose?: () => void }) {
  const tasks = useTasks();
  const testCases = tasks.data?.tasks.find((t) => taskFolder(t.dir) === taskId)?.testCases;
  if (!testCases) {
    return tasks.data ? (
      <Gone onClose={onClose} />
    ) : (
      <p className="p-3 text-sm text-muted-foreground">Loading...</p>
    );
  }
  if ('error' in testCases) {
    return (
      <p className="p-3 text-sm [overflow-wrap:anywhere] text-muted-foreground">
        test-cases.json couldn&apos;t be read: {testCases.error}
      </p>
    );
  }
  const { counts, rounds, cases, run } = testCases;
  const running = run?.state === 'running';
  // The case QA is on counts as not run; it has its own badge.
  const notRun = Math.max(0, counts.notRun - cases.filter((c) => c.status === 'running').length);
  return (
    <section aria-label="Test cases" className="flex min-h-0 flex-1 flex-col text-xs">
      <header className="flex shrink-0 flex-wrap items-center gap-1.5 border-b px-3 py-2">
        <h3 className="mr-1 text-sm font-semibold tabular-nums">{casesText(testCases)}</h3>
        <Badge variant="outline" className="text-stage-done">
          {counts.passed} passed
        </Badge>
        <Badge variant={counts.failed > 0 ? 'destructive' : 'outline'}>
          {counts.failed} failed
        </Badge>
        <Badge variant="outline" className="text-muted-foreground">
          {notRun} not run
        </Badge>
        {rounds > 0 && (
          <Badge variant="outline" className="text-muted-foreground">
            round {rounds}
          </Badge>
        )}
        {running && (
          <span className="ml-auto">
            <WatchButton taskId={taskId} />
          </span>
        )}
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
        {testCases.note && (
          <details>
            <summary className="min-h-6 w-fit cursor-pointer text-muted-foreground hover:text-foreground">
              QA&apos;s notes
            </summary>
            <p className="mt-1 [overflow-wrap:anywhere] text-muted-foreground">{testCases.note}</p>
          </details>
        )}
        <CaseList cases={cases} />
      </div>
    </section>
  );
}
