import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronLeftIcon, ChevronRightIcon, CodeIcon, QuoteIcon } from 'lucide-react';
import { cn } from '@/lib/cn';
import { Button } from '@/components/ui/button';
import { DiffView, type DiffMode } from '@/components/diff-view';
import { Markdown } from '@/components/markdown';
import { AgentView } from '@/components/side-panel/agent-view';
import { QaLive } from '@/components/qa-live';
import { TestCasesView } from '@/components/test-cases';
import { BackgroundView } from '@/components/side-panel/background-view';
import { FilesTree } from '@/components/side-panel/files-tree';
import { Gone } from '@/components/side-panel/tab-strip';
import { ApiError, api } from '@/lib/api';
import { queryKeys } from '@/lib/events';
import { editorUrl, isLocalBrowser, useEditor, useRepoRoot } from '@/lib/queries';
import {
  isHtml,
  isImagePath,
  isMarkdown,
  changesScopeStore,
  reviewPanel,
  shortPath,
  useChangesScope,
  type PanelItem,
} from '@/lib/review-panel';
import type { BranchChanges, Change, DiffAgainst, FileResponse } from '@/lib/types';

/** What "Ask Claude about this" puts in the composer: the selection as a quote, then where it came from. */
export function quoteText(selection: string, source: string, lines: string | null): string {
  const quoted = selection
    .split('\n')
    .map((l) => `> ${l}`)
    .join('\n');
  return `${quoted}\n\n(${source}${lines ? `, ${lines}` : ''}) `;
}

/** "line 12" or "lines 12-14" from the data-line of where a selection starts and ends, or null. */
function lineRange(a: string | null | undefined, b: string | null | undefined): string | null {
  const x = Number(a);
  const y = Number(b);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !a || !b) return null;
  const lo = Math.min(x, y);
  const hi = Math.max(x, y);
  return lo === hi ? `line ${lo}` : `lines ${lo}-${hi}`;
}

/**
 * Text selected inside `children` shows an "Ask Claude about this" button, which puts a quote in the composer without
 * sending it. The panel itself stays read-only. Rows that carry `data-line` give the line range.
 */
function Selectable({
  source,
  onQuote,
  className,
  children,
}: {
  source: string;
  onQuote: (text: string) => void;
  className?: string;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [sel, setSel] = useState<{ text: string; lines: string | null } | null>(null);
  useEffect(() => {
    const onChange = () => {
      const s = window.getSelection();
      const el = box.current;
      if (!s || s.isCollapsed || !el || !s.anchorNode || !s.focusNode) return setSel(null);
      if (!el.contains(s.anchorNode) || !el.contains(s.focusNode)) return setSel(null);
      const text = s.toString().trim();
      if (!text) return setSel(null);
      const lineOf = (n: Node) =>
        (n instanceof Element ? n : n.parentElement)
          ?.closest('[data-line]')
          ?.getAttribute('data-line');
      setSel({
        text: text.slice(0, 4000),
        lines: lineRange(lineOf(s.anchorNode), lineOf(s.focusNode)),
      });
    };
    document.addEventListener('selectionchange', onChange);
    return () => document.removeEventListener('selectionchange', onChange);
  }, []);
  return (
    <div
      ref={box}
      // A scroll box has to be reachable by keyboard.
      tabIndex={0}
      role="region"
      aria-label={source}
      className={cn('relative min-h-0 flex-1 overflow-auto', className)}
    >
      {children}
      {sel && (
        <div className="pointer-events-none sticky bottom-3 flex justify-center">
          <Button
            size="sm"
            className="pointer-events-auto shadow-lg"
            // Pressing the button must not clear the selection it quotes.
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              onQuote(quoteText(sel.text, source, sel.lines));
              window.getSelection()?.removeAllRanges();
              setSel(null);
            }}
          >
            <QuoteIcon />
            Ask Claude about this
          </Button>
        </div>
      )}
    </div>
  );
}

/** A two-button switch (File / Diff, Unified / Split): toggle buttons in a labelled group. */
function Switch<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
}) {
  return (
    <div role="group" aria-label={label} className="inline-flex rounded-md border p-0.5">
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={value === o.value}
          onClick={() => onChange(o.value)}
          className={cn(
            'inline-flex h-6 min-w-6 items-center rounded px-2 text-xs font-medium focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
            value === o.value
              ? 'bg-accent text-accent-foreground'
              : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function Note({ children, error }: { children: ReactNode; error?: boolean }) {
  return (
    <p
      className={cn('p-4 text-sm', error ? 'text-destructive' : 'text-muted-foreground')}
      role={error ? 'alert' : undefined}
    >
      {children}
    </p>
  );
}

/** The friendly text for a file the route would not give (missing, outside the repo, or a protected file). */
function fileError(message: string): string {
  return /not found|not inside/i.test(message)
    ? "This file can't be shown here: it doesn't exist, or it's a protected file (.env and other secrets, .git/, .shipline/)."
    : message;
}

function Code({ content }: { content: string }) {
  const lines = useMemo(() => content.split('\n'), [content]);
  return (
    <pre className="min-w-0 p-3 font-mono text-xs">
      {lines.map((l, i) => (
        <div key={i} data-line={i + 1} className="flex">
          <span className="w-10 shrink-0 pr-2 text-right text-muted-foreground select-none">
            {i + 1}
          </span>
          <span className="min-w-0 flex-1 break-words whitespace-pre-wrap">{l}</span>
        </div>
      ))}
    </pre>
  );
}

function ImageBody({ src, name }: { src: string; name: string }) {
  const [fit, setFit] = useState(true);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-2 border-b px-3 py-1.5">
        <Switch
          label="Image size"
          value={fit ? 'fit' : 'actual'}
          options={[
            { value: 'fit', label: 'Fit' },
            { value: 'actual', label: '100%' },
          ]}
          onChange={(v) => setFit(v === 'fit')}
        />
      </div>
      <div
        tabIndex={0}
        role="region"
        aria-label={`${name}, scrollable`}
        className="min-h-0 flex-1 overflow-auto bg-muted/40 p-3"
      >
        <img
          src={src}
          alt={name}
          className={fit ? 'mx-auto max-h-full max-w-full object-contain' : 'max-w-none'}
        />
      </div>
    </div>
  );
}

/**
 * A task document: Markdown rendered, a wireframes page in a sandboxed iframe (scripts, no origin), or plain text. Fills
 * the room it is given, so it is the review panel's document view and the task tab's right column in wide mode alike.
 */
function DocBody({
  path,
  name,
  version,
  onQuote,
  onClose,
}: {
  path: string;
  name: string;
  version: number;
  onQuote: (t: string) => void;
  onClose?: () => void;
}) {
  const html = isHtml(path);
  const q = useQuery({
    queryKey: [...queryKeys.file(path, 'content'), version],
    queryFn: () => api.file(path, 'content'),
    enabled: !html,
  });
  if (html) {
    return (
      <iframe
        title={`${name} (wireframes)`}
        sandbox="allow-scripts"
        src={`${api.rawFileUrl(path)}&v=${version}`}
        className="min-h-0 w-full flex-1 bg-white"
      />
    );
  }
  if (q.isPending) return <Note>Loading...</Note>;
  if (q.error instanceof ApiError && q.error.status === 404) return <Gone onClose={onClose} />;
  if (q.error) return <Note error>{fileError(q.error.message)}</Note>;
  const data = q.data;
  if (!('content' in data)) return <Note>Binary file, not shown.</Note>;
  return (
    <Selectable source={name} onQuote={onQuote}>
      {isMarkdown(data.path) ? (
        <div className="mx-auto max-w-3xl p-4">
          <Markdown compact>{data.content}</Markdown>
        </div>
      ) : (
        <Code content={data.content} />
      )}
    </Selectable>
  );
}

function OpenInEditor({ path }: { path: string }) {
  const root = useRepoRoot();
  const editor = useEditor();
  if (!root || !isLocalBrowser()) return null;
  return (
    <Button variant="outline" size="xs" asChild>
      <a href={editorUrl(editor, `${root.replace(/\/+$/, '')}/${path}`)}>
        <CodeIcon />
        Open in editor
      </a>
    </Button>
  );
}

/** One changed file's diff, fetched when shown (the counts are part of the key: a file that changed again is fetched again). */
function DiffBody({
  entry,
  mode,
  against = 'head',
  onQuote,
}: {
  entry: Change;
  mode: DiffMode;
  /** HEAD for the uncommitted changes, the branch's merge-base for All changes. */
  against?: DiffAgainst;
  onQuote: (t: string) => void;
}) {
  const q = useQuery({
    queryKey: [
      ...queryKeys.file(entry.path, against === 'base' ? 'diff-base' : 'diff'),
      entry.additions,
      entry.deletions,
    ],
    queryFn: () => api.file(entry.path, 'diff', against),
    staleTime: Infinity,
  });
  if (q.isPending) return <Note>Loading diff...</Note>;
  if (q.error)
    return (
      <div className="flex flex-wrap items-center gap-2 p-4 text-sm text-destructive" role="alert">
        Could not load the diff: {q.error.message}
        <Button variant="outline" size="xs" onClick={() => void q.refetch()}>
          Retry
        </Button>
      </div>
    );
  const data: FileResponse = q.data;
  if ('binary' in data) return <Note>Binary file, no preview.</Note>;
  if (!('hunks' in data)) return <Note>No preview.</Note>;
  return (
    <Selectable source={`${entry.path} (diff)`} onQuote={onQuote}>
      <div className="p-3">
        {data.truncated && (
          <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            This diff is cut at 3000 lines.
            <OpenInEditor path={entry.path} />
          </div>
        )}
        <DiffView hunks={data.hunks} mode={mode} />
      </div>
    </Selectable>
  );
}

const STATUS_WORD: Record<Change['status'], string> = {
  added: 'Added',
  modified: 'Modified',
  deleted: 'Deleted',
  renamed: 'Renamed',
};

const isTyping = (t: EventTarget) =>
  t instanceof HTMLInputElement ||
  t instanceof HTMLTextAreaElement ||
  (t instanceof HTMLElement && t.isContentEditable);

/**
 * The Changes view of the panel: the changed files in a list, one file's diff (unified or split), and next / previous
 * to step through all of them. `j` and `k` do the same from the keyboard while focus is inside the panel. On a branch it
 * lists everything since the branch left its base ("All changes", the default) or only the uncommitted files, with a
 * switch; on the base branch it lists the uncommitted files only.
 */
function ChangesViewer({
  changes,
  branch,
  path,
  onQuote,
}: {
  /** The uncommitted changes. */
  changes: Change[];
  /** The whole branch against its base, or null. */
  branch: BranchChanges | null;
  path?: string;
  onQuote: (t: string) => void;
}) {
  const [mode, setMode] = useState<DiffMode>('unified');
  const stored = useChangesScope();
  const scope = branch ? stored : 'uncommitted';
  // A file link opens the view that contains the file.
  useEffect(() => {
    if (!branch || !path) return;
    const inAll = branch.changes.some((c) => c.path === path);
    const inUncommitted = changes.some((c) => c.path === path);
    if (stored === 'all' && !inAll && inUncommitted) changesScopeStore.set('uncommitted');
    else if (stored === 'uncommitted' && !inUncommitted && inAll) changesScopeStore.set('all');
  }, [branch, changes, path, stored]);
  const list = scope === 'all' && branch ? branch.changes : changes;
  const against: DiffAgainst = scope === 'all' ? 'base' : 'head';
  const index = Math.max(
    0,
    list.findIndex((c) => c.path === path),
  );
  const entry = list[index];
  const step = (d: number) => {
    const next = list[index + d];
    if (next) reviewPanel.open({ kind: 'changes', path: next.path });
  };
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.metaKey || e.ctrlKey || e.altKey || isTyping(e.target)) return;
    if (e.key === 'j') step(1);
    else if (e.key === 'k') step(-1);
    else return;
    e.preventDefault();
  };
  const scopeSwitch = branch ? (
    <>
      <Switch
        label="Which changes"
        value={scope}
        options={[
          { value: 'all', label: 'All changes' },
          { value: 'uncommitted', label: 'Uncommitted' },
        ]}
        onChange={(v) => changesScopeStore.set(v)}
      />
      <span className="min-w-0 truncate text-xs text-muted-foreground" title={branch.base}>
        Compared with {branch.base}
      </span>
    </>
  ) : null;
  if (list.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        {scopeSwitch && (
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b px-3 py-1.5">
            {scopeSwitch}
          </div>
        )}
        <Note>
          {scope === 'all' && branch
            ? `No changes compared with ${branch.base}.`
            : 'No uncommitted changes.'}
        </Note>
      </div>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col" onKeyDown={onKeyDown}>
      {scopeSwitch && (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b px-3 py-1.5">
          {scopeSwitch}
        </div>
      )}
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b px-3 py-1.5">
        <Button
          variant="outline"
          size="icon-xs"
          aria-label="Previous changed file"
          disabled={index === 0}
          onClick={() => step(-1)}
        >
          <ChevronLeftIcon />
        </Button>
        <Button
          variant="outline"
          size="icon-xs"
          aria-label="Next changed file"
          disabled={index >= list.length - 1}
          onClick={() => step(1)}
        >
          <ChevronRightIcon />
        </Button>
        <span className="text-xs text-muted-foreground" aria-live="polite">
          File {index + 1} of {list.length}
          <span className="hidden sm:inline"> (j next, k previous)</span>
        </span>
        <span className="flex-1" />
        <Switch
          label="Diff layout"
          value={mode}
          options={[
            { value: 'unified', label: 'Unified' },
            { value: 'split', label: 'Split' },
          ]}
          onChange={setMode}
        />
      </div>
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <ul
          aria-label="Changed files"
          className="max-h-36 shrink-0 overflow-y-auto border-b p-1 lg:max-h-none lg:w-56 lg:border-r lg:border-b-0"
        >
          {list.map((c) => (
            <li key={c.path}>
              <button
                type="button"
                aria-current={c.path === entry.path ? 'true' : undefined}
                title={c.path}
                onClick={() => reviewPanel.open({ kind: 'changes', path: c.path })}
                className={cn(
                  'flex w-full min-w-0 items-center gap-2 rounded px-2 py-1 text-left text-xs hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
                  c.path === entry.path && 'bg-accent text-accent-foreground',
                )}
              >
                <span className="min-w-0 flex-1 truncate font-mono">{shortPath(c.path)}</span>
                <span className="shrink-0 text-[11px] text-muted-foreground">
                  {STATUS_WORD[c.status]}
                </span>
              </button>
            </li>
          ))}
        </ul>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <p
            className="shrink-0 truncate border-b px-3 py-1.5 font-mono text-xs"
            title={entry.path}
          >
            {entry.path}
          </p>
          <DiffBody
            key={`${against}:${entry.path}`}
            entry={entry}
            mode={mode}
            against={against}
            onQuote={onQuote}
          />
        </div>
      </div>
    </div>
  );
}

/** Any file of the repo: its content, or its diff when it changed, with a File / Diff switch. */
function FileBody({
  path,
  changes,
  branch,
  onQuote,
  onClose,
}: {
  path: string;
  changes: Change[];
  branch: BranchChanges | null;
  onQuote: (t: string) => void;
  onClose?: () => void;
}) {
  // The diff comes from the list the Changes view is showing when it holds the file, else from the other one.
  const stored = useChangesScope();
  const inAll = branch ? branch.changes.find((c) => c.path === path) : undefined;
  const inUncommitted = changes.find((c) => c.path === path);
  const useAll = branch && (stored === 'all' ? Boolean(inAll) : !inUncommitted && Boolean(inAll));
  const changed = useAll ? inAll : (inUncommitted ?? undefined);
  const against: DiffAgainst = useAll ? 'base' : 'head';
  const [view, setView] = useState<'file' | 'diff'>(changed ? 'diff' : 'file');
  const [mode, setMode] = useState<DiffMode>('unified');
  const image = isImagePath(path);
  const content = useQuery({
    queryKey: queryKeys.file(path, 'content'),
    queryFn: () => api.file(path, 'content'),
    enabled: view === 'file' && !image,
  });
  if (image) return <ImageBody src={api.rawFileUrl(path)} name={path} />;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b px-3 py-1.5">
        {changed && (
          <Switch
            label="File or diff"
            value={view}
            options={[
              { value: 'file', label: 'File' },
              { value: 'diff', label: 'Diff' },
            ]}
            onChange={setView}
          />
        )}
        {changed && view === 'diff' && (
          <Switch
            label="Diff layout"
            value={mode}
            options={[
              { value: 'unified', label: 'Unified' },
              { value: 'split', label: 'Split' },
            ]}
            onChange={setMode}
          />
        )}
        <OpenInEditor path={path} />
      </div>
      {changed && view === 'diff' ? (
        <DiffBody entry={changed} mode={mode} against={against} onQuote={onQuote} />
      ) : content.isPending ? (
        <Note>Loading...</Note>
      ) : content.error instanceof ApiError && content.error.status === 404 ? (
        <Gone onClose={onClose} />
      ) : content.error ? (
        <Note error>{fileError(content.error.message)}</Note>
      ) : !('content' in content.data) ? (
        <Note>Binary file, not shown.</Note>
      ) : (
        <Selectable source={path} onQuote={onQuote}>
          {isMarkdown(path) ? (
            <div className="mx-auto max-w-3xl p-4">
              <Markdown compact>{content.data.content}</Markdown>
            </div>
          ) : (
            <Code content={content.data.content} />
          )}
        </Selectable>
      )}
    </div>
  );
}

/** The title of what the panel shows (its file name), for the tab and the panel's accessible name. */
export function itemTitle(item: PanelItem): string {
  switch (item.kind) {
    case 'files':
      return 'Files';
    case 'preview':
      return 'Preview';
    case 'agent':
      return 'Subagent';
    case 'background':
      return 'Background task';
    case 'qa':
      return 'QA';
    case 'cases':
      return 'Test cases';
    case 'doc':
      // A document in the repo (docs/plans/<task>.md) shows where it lives; one in the task folder, its name.
      return /^(\/|[A-Za-z]:)/.test(item.path) ? item.name : shortPath(item.path);
    case 'changes':
      return item.path ? shortPath(item.path) : 'Changes';
    case 'file':
      return shortPath(item.path);
    case 'image':
      return item.name;
  }
}

/**
 * What a tab shows for one item: a task document, the Changes diff (with its file list and stepper), the Files tree, any file
 * (with a File / Diff switch), an image, a subagent's work or a background command's output. Read-only: selecting text
 * offers "Ask Claude about this". `version` (a document's mtime) refreshes a document Claude rewrote. The Task and
 * Preview tabs are drawn by the panel host (they need the task and the dev server); here they render nothing.
 */
export function ReviewViewer({
  item,
  changes,
  branchChanges = null,
  version = 0,
  onQuote,
  chatId,
  onClose,
}: {
  item: PanelItem;
  /** The uncommitted changes. */
  changes: Change[];
  /** The whole branch against its base (the Changes view's "All changes"), or null. */
  branchChanges?: BranchChanges | null;
  version?: number;
  onQuote: (text: string) => void;
  /** The chat the Subagent and Background task tabs belong to. */
  chatId?: string;
  /** The Close button of "This item is gone". */
  onClose?: () => void;
}) {
  switch (item.kind) {
    case 'doc':
      return (
        <DocBody
          key={item.path}
          path={item.path}
          name={item.name}
          version={version}
          onQuote={onQuote}
          onClose={onClose}
        />
      );
    case 'changes':
      return (
        <ChangesViewer
          changes={changes}
          branch={branchChanges}
          path={item.path}
          onQuote={onQuote}
        />
      );
    case 'file':
      return (
        <FileBody
          key={item.path}
          path={item.path}
          changes={changes}
          branch={branchChanges}
          onQuote={onQuote}
          onClose={onClose}
        />
      );
    case 'image':
      return <ImageBody src={item.src} name={item.name} />;
    case 'files':
      return (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <FilesTree />
        </div>
      );
    case 'agent':
      return chatId ? (
        <AgentView key={item.agentId} chatId={chatId} agentId={item.agentId} onClose={onClose} />
      ) : null;
    case 'background':
      return chatId ? (
        <BackgroundView key={item.taskId} chatId={chatId} taskId={item.taskId} onClose={onClose} />
      ) : null;
    case 'qa':
      return chatId ? <QaLive key={item.taskId} chatId={chatId} taskId={item.taskId} /> : null;
    case 'cases':
      return <TestCasesView key={item.taskId} taskId={item.taskId} onClose={onClose} />;
    case 'preview':
      return null;
  }
}
