import { useMemo, useState, type ComponentProps } from 'react';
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
    <div className="relative">
      <pre
        {...rest}
        className={cn(
          'max-w-full',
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

/** Renders markdown with GitHub extensions. Raw HTML in the source is dropped, never rendered. */
export function Markdown({ children, className }: { children: string; className?: string }) {
  const mobile = useIsMobile();
  const root = useRepoRoot();
  const components = useMemo<Components>(
    () => ({
      ...(mobile ? MOBILE_COMPONENTS : {}),
      code: (props) => <InlineCode root={root} {...props} />,
    }),
    [mobile, root],
  );
  return (
    <div
      className={cn(
        'prose prose-sm max-w-none dark:prose-invert',
        // Inline code as a small chip, without the typography plugin's literal backticks.
        'prose-code:before:content-none prose-code:after:content-none prose-code:rounded prose-code:bg-muted prose-code:px-1 prose-code:py-0.5 prose-code:font-normal',
        // A fenced block keeps its own styling.
        '[&_pre_code]:bg-transparent [&_pre_code]:p-0',
        className,
      )}
    >
      <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml components={components}>
        {children}
      </ReactMarkdown>
    </div>
  );
}
