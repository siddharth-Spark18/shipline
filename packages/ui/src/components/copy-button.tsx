import { useEffect, useRef, useState, type ReactNode } from 'react';
import { CheckIcon, CopyIcon } from 'lucide-react';
import { toast } from 'sonner';
import { IconButton } from '@/components/icon-button';
import { cn } from '@/lib/cn';

/** How long the button shows "Copied" before it goes back to Copy. */
const COPIED_MS = 1500;

/**
 * Copy to the clipboard with the button's own feedback: `copied` is true for 1.5 s after a successful copy. A failed write
 * shows the toast "Couldn't copy" and leaves `copied` false.
 */
export function useCopy(): { copied: boolean; copy: (text: string) => Promise<void> } {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      toast.error("Couldn't copy");
      return;
    }
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), COPIED_MS);
  };
  return { copied, copy };
}

/** Announces "Copied" politely to a screen reader (the visible state is the button's check icon). */
function CopiedAnnouncer({ copied }: { copied: boolean }) {
  return (
    <span role="status" aria-live="polite" className="sr-only">
      {copied ? 'Copied' : ''}
    </span>
  );
}

/**
 * A code block's Copy button: a small text button like the block's Wrap button ("Copy", then a check and "Copied").
 * `getText` is read at click time, so the block's own text is copied exactly.
 */
export function CodeCopyButton({
  getText,
  className,
}: {
  getText: () => string;
  className?: string;
}) {
  const { copied, copy } = useCopy();
  return (
    <>
      <button
        type="button"
        aria-label="Copy code"
        onClick={() => void copy(getText())}
        className={cn(
          'flex h-7 items-center gap-1 rounded-md border bg-card px-2 text-[11px] font-medium text-muted-foreground hover:text-foreground',
          className,
        )}
      >
        {copied ? (
          <CheckIcon className="size-3" aria-hidden />
        ) : (
          <CopyIcon className="size-3" aria-hidden />
        )}
        {copied ? 'Copied' : 'Copy'}
      </button>
      <CopiedAnnouncer copied={copied} />
    </>
  );
}

/** An icon-only copy button (under a reply): the label is the tooltip and the name, the check shows for 1.5 s. */
export function CopyIconButton({
  label,
  getText,
  className,
}: {
  label: string;
  getText: () => string;
  className?: string;
}): ReactNode {
  const { copied, copy } = useCopy();
  return (
    <>
      <IconButton
        label={copied ? 'Copied' : label}
        size="icon-xs"
        className={cn('text-muted-foreground hover:text-foreground', className)}
        icon={copied ? <CheckIcon /> : <CopyIcon />}
        onClick={() => void copy(getText())}
      />
      <CopiedAnnouncer copied={copied} />
    </>
  );
}
