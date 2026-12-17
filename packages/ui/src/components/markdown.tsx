import { useMemo, useState, type ComponentProps } from 'react';
import { CheckIcon } from 'lucide-react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { cn } from 'cn';
import { FileLink } from '@/components/file-viewer';
import { useIsMobile } from '@/hooks/use-mobile';
import { useRepoRoot } from '@/lib/queries';
import { repoRelativePath } from '@/lib/review-panel';

/**
 * A fenced code block on a phone: full width, long lines scroll sideways, and a small Wrap toggle
 * wraps them instead.
 */
function CodeBlock({
  children,
  className,
  node: _node,
  ...rest
}: ComponentProps<'pre'> & { node?: unknown }) {
  const [wrap, setWrap] = useState(false);
  return (
    <div data-wide className="relative">
      <pre
        {...rest}
        // Long lines scroll sideways: focusable so a keyboard can scroll them (axe scrollable-region-focusable).
        tabIndex={0}
        className={cn(
          'max-w-full outline-none focus-visible:ring-2 focus-visible:ring-ring',
          wrap ? 'whitespace-pre-wrap [&_code]:[white-space:inherit] [&_code]:break-words' : '',
          className,
        )}
      >
        {children}
      </pre>
      <button
        type="button"
        aria-pressed={wrap}
        onClick={() => setWrap((w) => !w)}
        className={cn(
          'absolute top-1.5 right-1.5 flex h-7 items-center rounded-md border px-2 text-[11px] font-medium',
          wrap
            ? 'border-primary/40 bg-accent text-accent-foreground'
            : 'bg-card text-muted-foreground',
        )}
      >
        Wrap
      </button>
    </div>
  );
}

/**
 * Inline code that is a file path inside the repo (`src/app.tsx`, an absolute path under the repo root) becomes a button
 * that opens the file in the review panel (on its diff when it changed). Fenced blocks and other code stay as they are.
 */
function InlineCode({
  root,
  className,
  children,
  node: _node,
  ...rest
}: ComponentProps<'code'> & { root: string | null; node?: unknown }) {
  const text = typeof children === 'string' ? children : null;
  const rel =
    text !== null && !className && !text.includes('\n') ? repoRelativePath(text, root) : null;
  if (rel) {
    return (
      <code className="rounded bg-muted px-1 py-0.5 font-normal">
        <FileLink path={rel}>{text}</FileLink>
      </code>
    );
  }
  return (
    <code className={className} {...rest}>
      {children}
    </code>
  );
}

const MOBILE_COMPONENTS: Components = { pre: CodeBlock };

/** Fenced blocks and tables may grow wider than the chat's text column (see `data-wide` in index.css). */
const WIDE_COMPONENTS: Components = {
  pre: ({ node: _node, className, ...rest }) => (
    <pre
      data-wide
      tabIndex={0}
      className={cn('outline-none focus-visible:ring-2 focus-visible:ring-ring', className)}
      {...rest}
    />
  ),
  table: ({ node: _node, ...rest }) => (
    <div data-wide className="overflow-x-auto">
      <table {...rest} />
    </div>
  ),
};

/** A task-list item's checkbox as a tick or an empty box at full contrast (the disabled input is faded by the browser). */
function Tick({ checked }: { checked: boolean }) {
  return (
    <span
      role="img"
      aria-label={checked ? 'Done' : 'Not done'}
      className={cn(
        'mt-[3px] inline-flex size-4 shrink-0 items-center justify-center rounded border-2',
        checked ? 'border-stage-done bg-stage-done text-background' : 'border-foreground/60',
      )}
    >
      {checked && <CheckIcon className="size-3" strokeWidth={3} aria-hidden />}
    </span>
  );
}

const COMPACT_COMPONENTS: Components = {
  input: ({ node: _node, type, checked, ...rest }) =>
    type === 'checkbox' ? <Tick checked={Boolean(checked)} /> : <input type={type} {...rest} />,
};

/** The panel's type scale: title about 20px, h2 16px, h3 14px semibold, body 14px; task lists without bullets. */
const COMPACT_CLASSES = [
  'prose-h1:mt-0 prose-h1:mb-3 prose-h1:text-xl prose-h1:leading-7',
  'prose-h2:mt-5 prose-h2:mb-2 prose-h2:text-base prose-h2:leading-6',
  'prose-h3:mt-4 prose-h3:mb-1.5 prose-h3:text-sm prose-h3:font-semibold',
  'prose-p:my-2 prose-li:my-0.5',
  '[&_ul.contains-task-list]:pl-0 [&_li.task-list-item]:flex [&_li.task-list-item]:list-none [&_li.task-list-item]:items-start [&_li.task-list-item]:gap-2 [&_li.task-list-item]:ps-0',
  '[&_li.task-list-item>p]:my-0 [&_li.task-list-item]:marker:content-none',
].join(' ');

/** Renders markdown with GitHub extensions. Raw HTML in the source is dropped, never rendered. */
export function Markdown({
  children,
  className,
  compact = false,
}: {
  children: string;
  className?: string;
  /** The task panel's documents: compact type scale and task-list ticks. */
  compact?: boolean;
}) {
  const mobile = useIsMobile();
  const root = useRepoRoot();
  const components = useMemo<Components>(
    () => ({
      ...WIDE_COMPONENTS,
      ...(mobile ? MOBILE_COMPONENTS : {}),
      ...(compact ? COMPACT_COMPONENTS : {}),
      code: (props) => <InlineCode root={root} {...props} />,
    }),
    [mobile, compact, root],
  );
  return (
    <div
      className={cn(
        'prose prose-sm max-w-none dark:prose-invert',
        // Inline code as a small chip, without the typography plugin's literal backticks.
        'prose-code:before:content-none prose-code:after:content-none prose-code:rounded prose-code:bg-muted prose-code:px-1 prose-code:py-0.5 prose-code:font-normal',
        // A fenced block keeps its own styling.
        '[&_pre_code]:bg-transparent [&_pre_code]:p-0',
        compact && COMPACT_CLASSES,
        className,
      )}
    >
      <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml components={components}>
        {children}
      </ReactMarkdown>
    </div>
  );
}
