import { useState } from 'react';
import { ChevronDownIcon, ChevronRightIcon } from 'lucide-react';
import { cn } from '@/lib/cn';
import { Badge } from '@/components/ui/badge';
import { api } from '@/lib/api';
import { reviewPanel } from '@/lib/review-panel';
import type { TaskTestCases, TestCase, TestCaseEvidence, TestCaseStatus } from '@/lib/types';

const STATUS_TEXT: Record<TestCaseStatus, string> = {
  passed: 'Passed',
  failed: 'Failed',
  'not-run': 'Not run',
};

/** A case's status as a small badge: passed in the success colour, failed destructive, not run muted. */
function StatusBadge({ status }: { status: TestCaseStatus }) {
  return (
    <Badge
      variant={status === 'failed' ? 'destructive' : 'outline'}
      className={cn(
        status === 'passed' && 'text-stage-done',
        status === 'not-run' && 'text-muted-foreground',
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

function CaseRow({ c }: { c: TestCase }) {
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

/**
 * The task's test cases (QA's `test-cases.json`): the counts as badges, one row per case that opens to its criterion, steps,
 * expected result, reason and the evidence the runner captured (screenshots, command output). Shown once a task has the file.
 */
export function TestCasesSection({ testCases }: { testCases: TaskTestCases }) {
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
  const { counts, rounds, cases } = testCases;
  return (
    <section aria-label="Test cases" className="flex flex-col gap-2 border-t pt-2 text-xs">
      <div className="flex flex-wrap items-center gap-1.5">
        <h5 className="mr-1 text-sm font-semibold">Test cases</h5>
        <Badge variant="outline" className="text-stage-done">
          {counts.passed} passed
        </Badge>
        <Badge variant={counts.failed > 0 ? 'destructive' : 'outline'}>
          {counts.failed} failed
        </Badge>
        <Badge variant="outline" className="text-muted-foreground">
          {counts.notRun} not run
        </Badge>
        {rounds > 0 && (
          <Badge variant="outline" className="text-muted-foreground">
            round {rounds}
          </Badge>
        )}
      </div>
      {testCases.note && <p className="text-muted-foreground">{testCases.note}</p>}
      {cases.length === 0 ? (
        <p className="text-muted-foreground">No cases yet.</p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {cases.map((c) => (
            <CaseRow key={c.id} c={c} />
          ))}
        </ul>
      )}
    </section>
  );
}
