import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { reviewPanel } from '@/lib/review-panel';

export interface FileTarget {
  path: string;
}

/**
 * A file path that opens in the review panel (on its diff when the file changed). It replaces the old read-only dialog:
 * documents, diffs and files all open in the panel now (see components/review-panel.tsx).
 */
export function FileLink({
  path,
  line,
  className,
  children,
}: {
  /** Repo-relative path. */
  path: string;
  line?: number;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <button
      type="button"
      className={cn(
        'rounded font-mono underline decoration-dotted underline-offset-2 hover:decoration-solid focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
        className,
      )}
      title={`Open ${path} in the review panel`}
      onClick={() => reviewPanel.open({ kind: 'file', path, line })}
    >
      {children ?? path}
    </button>
  );
}
