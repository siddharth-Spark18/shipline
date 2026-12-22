import { useEffect, useRef, type KeyboardEvent } from 'react';
import { SearchIcon } from 'lucide-react';
import { cn } from '@/lib/cn';

const isMac = () => typeof navigator !== 'undefined' && /Mac|iPhone|iPad/i.test(navigator.platform);

/** Whether `title` matches what was typed (case-insensitive, every word). */
export function matchesSearch(title: string, query: string): boolean {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const t = title.toLowerCase();
  return words.every((w) => t.includes(w));
}

/**
 * The sidebar's chat search: a small field with a search icon and the Cmd+K hint (Ctrl+K elsewhere). Cmd+K focuses it from
 * anywhere; Esc clears it (and leaves the field). The caller filters the chat titles with `matchesSearch`; this only holds
 * what was typed. In the desktop app it sits in the title strip beside the window buttons, elsewhere at the top of the sidebar.
 */
export function SidebarSearch({
  value,
  onChange,
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  className?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'k' || e.shiftKey || e.altKey) return;
      if (!(isMac() ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey)) return;
      e.preventDefault();
      input.current?.focus();
      input.current?.select();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation();
    if (value) onChange('');
    else input.current?.blur();
  };
  return (
    <div
      className={cn(
        'relative flex h-7 min-w-0 items-center rounded-md bg-sidebar-foreground/[0.06] text-sm focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-ring focus-within:outline-solid',
        className,
      )}
    >
      <SearchIcon
        aria-hidden
        className="pointer-events-none absolute left-2 size-3.5 text-sidebar-foreground/60"
      />
      <input
        data-field-ring
        ref={input}
        type="text"
        role="searchbox"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
        placeholder="Search"
        aria-label="Search chats"
        aria-keyshortcuts={isMac() ? 'Meta+K' : 'Control+K'}
        autoComplete="off"
        spellCheck={false}
        className="h-full min-w-0 flex-1 bg-transparent pr-12 pl-7 text-[13px] text-sidebar-foreground outline-none placeholder:text-sidebar-foreground/55"
      />
      <kbd
        aria-hidden
        className="pointer-events-none absolute right-2 text-[11px] text-sidebar-foreground/70"
      >
        {isMac() ? '⌘K' : 'Ctrl K'}
      </kbd>
    </div>
  );
}
