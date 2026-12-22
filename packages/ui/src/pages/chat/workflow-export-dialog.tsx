import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronRightIcon, ExternalLinkIcon, GitPullRequestIcon } from 'lucide-react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { DiffView } from '@/components/diff-view';
import { ApiError, api, getCurrentRepo } from '@/lib/api';
import { settingsSectionHash } from '@/lib/routes';
import type {
  DiffHunk,
  DiffLine,
  WorkflowExportFile,
  WorkflowExportPlan,
  WorkflowExportResult,
  WorkflowExportStage,
} from '@/lib/types';

const STAGE_LABEL: Record<WorkflowExportStage, string> = {
  fetching: 'Fetching',
  preparing: 'Preparing',
  committing: 'Committing',
  pushing: 'Pushing',
  opening: 'Opening pull request',
};

const ACTION_LABEL = { create: 'create', update: 'update', remove: 'remove' } as const;

/** The server's text diff (`+ x`, `- x`, `  x`, `...`) as the hunks the diff view draws. */
export function hunksOf(diff: string): DiffHunk[] {
  const hunks: DiffHunk[] = [];
  let lines: DiffLine[] = [];
  const flush = () => {
    if (lines.length) hunks.push({ header: hunks.length === 0 ? 'Changes' : '…', lines });
    lines = [];
  };
  for (const raw of diff.split('\n')) {
    if (raw === '...') {
      flush();
      continue;
    }
    const type = raw.startsWith('+ ') ? 'add' : raw.startsWith('- ') ? 'del' : 'ctx';
    lines.push({ type, text: raw.slice(2), oldNo: null, newNo: null });
  }
  flush();
  return hunks;
}

function FileRow({ file }: { file: WorkflowExportFile }) {
  const hunks = useMemo(() => (file.diff ? hunksOf(file.diff) : []), [file.diff]);
  const label = (
    <>
      <span className="w-14 shrink-0 text-xs text-muted-foreground">
        {ACTION_LABEL[file.action]}
      </span>
      <code className="min-w-0 flex-1 break-all text-xs">{file.path}</code>
    </>
  );
  if (hunks.length === 0) return <li className="flex items-baseline gap-2 py-0.5">{label}</li>;
  return (
    <li className="py-0.5">
      <Collapsible>
        <CollapsibleTrigger className="group flex w-full items-baseline gap-2 text-left">
          {label}
          <span className="flex shrink-0 items-center gap-0.5 text-xs text-muted-foreground">
            Changes
            <ChevronRightIcon
              className="size-3 transition-transform group-data-[state=open]:rotate-90"
              aria-hidden
            />
          </span>
        </CollapsibleTrigger>
        <CollapsibleContent className="pt-1.5">
          <DiffView hunks={hunks} className="max-h-72 overflow-y-auto" />
        </CollapsibleContent>
      </Collapsible>
    </li>
  );
}

function PrLink({ url, children }: { url: string; children: string }) {
  return (
    <Button asChild variant="outline" size="sm">
      <a href={url} target="_blank" rel="noreferrer">
        <GitPullRequestIcon />
        {children}
        <ExternalLinkIcon className="size-3" aria-hidden />
      </a>
    </Button>
  );
}

/** The error of a run as the dialog words it; `fetch-failed` is the one a retry can fix. */
function failureOf(e: unknown): { code: string; message: string; prUrl?: string } {
  if (!(e instanceof ApiError))
    return { code: 'error', message: "Couldn't commit the workflow. Try again." };
  const details = (e.details ?? {}) as { prUrl?: string };
  return { code: e.code, message: e.message, prUrl: details.prUrl };
}

/**
 * Commit the workflow to the repo: the preview (the base branch, the new branch, the files with their diffs), then the run
 * (a branch, a commit, a push and a pull request), and what happened. Opened from the chat header, the older-install notice and
 * the "Commit the workflow" card Claude raises (`promptId`: the server answers that card when the export ends).
 */
export function WorkflowExportDialog({
  open,
  onOpenChange,
  repoName,
  promptId,
  onCancel,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  repoName: string;
  /** The card this dialog belongs to (Claude's call waits on it). */
  promptId?: string;
  /** Cancel with a card behind the dialog: answers the card. Without it Cancel only closes. */
  onCancel?: () => void;
}) {
  const repoId = getCurrentRepo();
  const [base, setBase] = useState<string | null>(null);
  const [replaceConfig, setReplaceConfig] = useState(false);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<WorkflowExportResult | null>(null);
  const [failure, setFailure] = useState<{ code: string; message: string; prUrl?: string } | null>(
    null,
  );
  const [stage, setStage] = useState<WorkflowExportStage | null>(null);

  // Every opening starts over.
  useEffect(() => {
    if (!open) return;
    setBase(null);
    setReplaceConfig(false);
    setRunning(false);
    setResult(null);
    setFailure(null);
    setStage(null);
  }, [open]);

  const plan = useQuery<WorkflowExportPlan>({
    queryKey: ['workflow-export', repoId, base, replaceConfig],
    queryFn: () => api.workflowExportPlan({ base, replaceConfig }),
    enabled: open && !result && !running && !failure,
    retry: false,
    gcTime: 0,
    staleTime: 0,
    refetchOnWindowFocus: false,
  });

  // The server says which step a run is on.
  useEffect(() => {
    if (!running) return;
    let alive = true;
    const tick = () =>
      api
        .workflowExportProgress()
        .then((p) => alive && p.stage && setStage(p.stage))
        .catch(() => {});
    void tick();
    const t = setInterval(() => void tick(), 700);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [running]);

  const run = async (mode: 'export' | 'pr') => {
    setRunning(true);
    setFailure(null);
    setStage(mode === 'pr' ? 'opening' : 'fetching');
    try {
      const body = { base: plan.data?.base ?? base, ...(promptId ? { promptId } : {}) };
      setResult(
        mode === 'pr'
          ? await api.workflowExportPr(body)
          : await api.workflowExportRun({ ...body, replaceConfig }),
      );
    } catch (e) {
      setFailure(failureOf(e));
    } finally {
      setRunning(false);
    }
  };

  const data = plan.data;
  const refused = data?.refused;
  const ready = Boolean(data && !refused && !data.needsBase && data.files.length > 0);
  const cancel = () => {
    onCancel?.();
    onOpenChange(false);
  };

  let content;
  if (result) {
    content = (
      <>
        <Alert>
          <GitPullRequestIcon />
          <AlertTitle>
            {result.stage === 'done'
              ? 'Pull request opened'
              : result.stage === 'local'
                ? 'The branch is ready'
                : result.signIn
                  ? 'Sign in to GitHub to open the pull request'
                  : 'The pull request was not opened'}
          </AlertTitle>
          <AlertDescription>
            {result.stage === 'done' && result.prUrl ? (
              <a
                href={result.prUrl}
                target="_blank"
                rel="noreferrer"
                className="break-all underline"
              >
                {result.prUrl}
              </a>
            ) : result.signIn ? (
              <p>The branch {result.branch} is pushed. Sign in, then open the pull request.</p>
            ) : (
              <p>{result.message}</p>
            )}
          </AlertDescription>
        </Alert>
        <DialogFooter>
          {result.stage === 'pr' && (
            <>
              {result.signIn && (
                <Button
                  variant="outline"
                  onClick={() => {
                    onOpenChange(false);
                    window.location.hash = settingsSectionHash('accounts');
                  }}
                >
                  Sign in to GitHub
                </Button>
              )}
              <Button disabled={running} onClick={() => void run('pr')}>
                {running ? 'Opening…' : 'Open pull request'}
              </Button>
            </>
          )}
          {result.stage === 'done' && result.prUrl && (
            <PrLink url={result.prUrl}>Open on GitHub</PrLink>
          )}
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Close
          </Button>
        </DialogFooter>
        {failure && result.stage === 'pr' && (
          <p role="alert" className="text-sm text-destructive">
            {failure.message}
          </p>
        )}
      </>
    );
  } else if (running) {
    content = (
      <div role="status" className="flex flex-col gap-1 py-4 text-sm">
        <span className="font-medium">{stage ? `${STAGE_LABEL[stage]}…` : 'Working…'}</span>
        <span className="text-muted-foreground">
          Your checkout is not touched; the work happens in a temporary copy.
        </span>
      </div>
    );
  } else if (failure) {
    content = (
      <>
        <Alert variant="destructive">
          <AlertTitle>
            {failure.code === 'fetch-failed'
              ? "Couldn't reach the remote"
              : "The workflow wasn't committed"}
          </AlertTitle>
          <AlertDescription>
            <p>
              {failure.code === 'fetch-failed'
                ? 'Check your connection, then try again.'
                : failure.message}
            </p>
          </AlertDescription>
        </Alert>
        <DialogFooter>
          {failure.prUrl && <PrLink url={failure.prUrl}>Open pull request</PrLink>}
          {failure.code === 'fetch-failed' && (
            <Button onClick={() => void run('export')}>Try again</Button>
          )}
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Close
          </Button>
        </DialogFooter>
      </>
    );
  } else if (plan.isPending) {
    content = (
      <p role="status" className="py-4 text-sm text-muted-foreground">
        Checking the repo…
      </p>
    );
  } else if (plan.error || !data) {
    content = (
      <>
        <Alert variant="destructive">
          <AlertTitle>Couldn&apos;t check the repo</AlertTitle>
          <AlertDescription>
            <p>{plan.error instanceof Error ? plan.error.message : 'Try again.'}</p>
          </AlertDescription>
        </Alert>
        <DialogFooter>
          <Button variant="outline" onClick={() => void plan.refetch()}>
            Try again
          </Button>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Close
          </Button>
        </DialogFooter>
      </>
    );
  } else if (data.needsBase) {
    content = (
      <>
        <p className="text-sm text-muted-foreground">
          Couldn&apos;t tell this repo&apos;s default branch. Pick the branch the pull request
          should go into.
        </p>
        <div className="flex flex-col gap-1" role="radiogroup" aria-label="Base branch">
          {(data.branches ?? []).map((b) => (
            <label key={b} className="flex items-center gap-2 text-sm">
              <input type="radio" name="wfx-base" value={b} onChange={() => setBase(b)} />
              <code>{b}</code>
            </label>
          ))}
          {(data.branches ?? []).length === 0 && (
            <p className="text-sm text-muted-foreground">The remote has no branches yet.</p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={cancel}>
            Cancel
          </Button>
        </DialogFooter>
      </>
    );
  } else if (refused) {
    content = (
      <>
        <Alert variant="destructive">
          <AlertTitle>
            {refused.reason === 'up-to-date'
              ? 'Nothing to commit'
              : "Can't commit the workflow yet"}
          </AlertTitle>
          <AlertDescription className="flex flex-col gap-2">
            <p>{refused.message}</p>
            {refused.paths && (
              <ul className="list-disc pl-5">
                {refused.paths.map((p) => (
                  <li key={p}>
                    <code className="break-all text-xs">{p}</code>
                  </li>
                ))}
              </ul>
            )}
          </AlertDescription>
        </Alert>
        <DialogFooter>
          {refused.prUrl && <PrLink url={refused.prUrl}>Open pull request</PrLink>}
          <Button variant="outline" onClick={cancel}>
            {onCancel ? 'Cancel' : 'Close'}
          </Button>
        </DialogFooter>
      </>
    );
  } else {
    content = (
      <>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
          <dt className="text-muted-foreground">Base branch</dt>
          <dd>
            <code>{data.base}</code>
          </dd>
          <dt className="text-muted-foreground">New branch</dt>
          <dd>
            <code>{data.branch}</code>
          </dd>
        </dl>
        <div className="min-h-0 overflow-y-auto">
          <ul className="flex flex-col" aria-label="Files">
            {data.files.map((f) => (
              <FileRow key={f.path} file={f} />
            ))}
          </ul>
        </div>
        {data.notes.length > 0 && (
          <ul className="flex flex-col gap-0.5 text-xs text-muted-foreground">
            {data.notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        )}
        {data.mode === 'update' && (
          <div className="flex items-start gap-2 text-sm">
            <Checkbox
              id="wfx-replace"
              checked={replaceConfig}
              onCheckedChange={(on) => setReplaceConfig(on === true)}
            />
            <label htmlFor="wfx-replace" className="font-medium">
              Replace config.yml and rules.md with the app&apos;s
            </label>
          </div>
        )}
        {!data.hasRemote && (
          <p className="text-xs text-muted-foreground">
            This repo has no remote: the branch stays on this computer and no pull request is
            opened.
          </p>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={cancel}>
            Cancel
          </Button>
          <Button disabled={!ready} onClick={() => void run('export')}>
            {data.hasRemote ? 'Create pull request' : 'Create branch'}
          </Button>
        </DialogFooter>
      </>
    );
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !running && onOpenChange(next)}>
      <DialogContent className="flex max-h-[85svh] flex-col sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>Commit the workflow to {repoName}</DialogTitle>
          <DialogDescription>
            {data?.mode === 'update'
              ? 'Updates the Shipline workflow committed in this repo, on a branch, through a pull request.'
              : 'Adds the Shipline workflow to this repo so teammates who use Claude Code in a terminal get it, on a branch, through a pull request.'}
          </DialogDescription>
        </DialogHeader>
        {content}
      </DialogContent>
    </Dialog>
  );
}
