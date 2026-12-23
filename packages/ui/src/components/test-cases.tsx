import { useState } from 'react';
import { ChevronDownIcon, ChevronRightIcon, EyeIcon } from 'lucide-react';
import { cn } from '@/lib/cn';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { isLocalBrowser } from '@/lib/queries';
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

/**
 * The task's test cases (QA's `test-cases.json`): the counts as badges, one row per case that opens to its criterion, steps,
 * expected result, reason and the evidence the runner captured (screenshots, command output). Shown once a task has the file.
 * While a run goes it starts with "QA is running: 12 of 54" and, on the Mac app, a Watch button for the live view (`taskId`
 * is the task folder's name).
 */
export function TestCasesSection({
  testCases,
  taskId,
}: {
  testCases: TaskTestCases;
  taskId?: string;
}) {
  if ('error' in testCases) {
    return (
      <section aria-label="Test cases" className="flex flex-col gap-1 border-t pt-2 text-xs">
        <h5 className="text-sm font-semibold">Test cases</h5>
        <p className="text-muted-foreground [overflow-wrap:anywhere]">
          test-cases.json couldn&apos;t be read: {testCases.error}
        </p>
      </section>
    );
  }
  const { counts, rounds, cases, run } = testCases;
  const running = run?.state === 'running';
  // The case QA is on counts as not run; it has its own badge.
  const notRun = Math.max(0, counts.notRun - cases.filter((c) => c.status === 'running').length);
  return (
    <section aria-label="Test cases" className="flex flex-col gap-2 border-t pt-2 text-xs">
      {run && running && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <p className="min-w-0 flex-1 text-sm font-medium">
            QA is running: {run.done} of {run.total}
          </p>
          {taskId && isLocalBrowser() && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => reviewPanel.open({ kind: 'qa', taskId })}
            >
              <EyeIcon />
              Watch
            </Button>
          )}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        <h5 className="mr-1 text-sm font-semibold">Test cases</h5>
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
      </div>
      {testCases.note && <p className="text-muted-foreground">{testCases.note}</p>}
      <CaseList cases={cases} />
    </section>
  );
}
