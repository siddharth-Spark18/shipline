import { useMemo, useRef, useState } from 'react';
import { cn } from '@/lib/cn';
import { Textarea } from '@/components/ui/textarea';

export interface RulesHeading {
  /** The heading text without the `## `. */
  title: string;
  /** Where its line starts in the text. */
  offset: number;
}

/**
 * The `## ` headings of the rules text, in order. A line inside a code fence (``` or ~~~) is not a heading, even when it
 * starts with `## ` (a shell comment, a markdown example). Only the text itself is read, so edits show up at once.
 */
export function rulesHeadings(text: string): RulesHeading[] {
  const out: RulesHeading[] = [];
  let fence: string | null = null;
  let offset = 0;
  for (const line of text.split('\n')) {
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (f) {
      const mark = f[1][0];
      if (fence === null) fence = mark;
      else if (fence === mark) fence = null;
    } else if (fence === null) {
      const h = /^## +(.+?)\s*#*\s*$/.exec(line);
      if (h && h[1].trim()) out.push({ title: h[1].trim(), offset });
    }
    offset += line.length + 1;
  }
  return out;
}

/** How far down the textarea the text before `offset` reaches, wrapped lines included (measured on a hidden copy). */
function topOf(ta: HTMLTextAreaElement, offset: number): number {
  const cs = window.getComputedStyle(ta);
  const mirror = document.createElement('div');
  const copy = [
    'fontFamily',
    'fontSize',
    'fontWeight',
    'lineHeight',
    'letterSpacing',
    'tabSize',
    'paddingLeft',
    'paddingRight',
    'borderLeftWidth',
    'borderRightWidth',
  ] as const;
  for (const k of copy) mirror.style[k] = cs[k];
  mirror.style.position = 'absolute';
  mirror.style.visibility = 'hidden';
  mirror.style.pointerEvents = 'none';
  mirror.style.boxSizing = 'border-box';
  mirror.style.width = `${ta.clientWidth + parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth)}px`;
  mirror.style.whiteSpace = 'pre-wrap';
  mirror.style.overflowWrap = 'break-word';
  mirror.textContent = ta.value.slice(0, offset) || '\u200b';
  document.body.appendChild(mirror);
  const h = mirror.scrollHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
  mirror.remove();
  return Math.max(0, h);
}

/**
 * The rules editor with an "On this page" outline beside it: the `## ` headings of the text in the editor. Choosing one
 * moves the caret to that heading and scrolls the editor to it; the editor stays the only thing that holds the text.
 * Below 760px of container width the outline sits above the editor as a wrapping row.
 */
export function RulesEditor({
  id,
  value,
  onChange,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [caret, setCaret] = useState(0);
  const headings = useMemo(() => rulesHeadings(value), [value]);
  // The heading the caret is in (or the first one before any).
  let active = -1;
  headings.forEach((h, i) => {
    if (h.offset <= caret) active = i;
  });

  const jump = (h: RulesHeading) => {
    const ta = ref.current;
    if (!ta) return;
    const end = value.indexOf('\n', h.offset);
    ta.focus({ preventScroll: true });
    ta.setSelectionRange(h.offset, end === -1 ? value.length : end);
    ta.scrollTop = topOf(ta, h.offset);
    setCaret(h.offset);
  };

  return (
    <div className="grid gap-3 @[760px]:grid-cols-[minmax(0,1fr)_12rem]">
      {headings.length > 0 && (
        <nav
          aria-label="On this page"
          className="@[760px]:sticky @[760px]:top-0 @[760px]:col-start-2 @[760px]:row-start-1 @[760px]:self-start"
        >
          <p className="mb-1 text-xs font-medium text-muted-foreground @[760px]:mb-2">
            On this page
          </p>
          <ul className="flex flex-wrap gap-1 @[760px]:flex-col @[760px]:gap-0 @[760px]:border-l">
            {headings.map((h, i) => (
              <li key={`${h.offset}`}>
                <button
                  type="button"
                  aria-current={i === active ? 'location' : undefined}
                  onClick={() => jump(h)}
                  className={cn(
                    'min-h-11 w-full rounded-md px-2.5 py-1 text-left text-sm outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 @[760px]:min-h-8 @[760px]:rounded-none @[760px]:border-l-2 @[760px]:border-transparent @[760px]:-ml-px',
                    i === active
                      ? 'bg-muted font-semibold text-foreground @[760px]:border-primary @[760px]:bg-transparent'
                      : 'text-muted-foreground',
                  )}
                >
                  {h.title}
                </button>
              </li>
            ))}
          </ul>
        </nav>
      )}
      <Textarea
        ref={ref}
        id={id}
        className="field-sizing-fixed h-[60vh] min-h-64 bg-background font-mono text-xs @[760px]:col-start-1 @[760px]:row-start-1"
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          setCaret(e.target.selectionStart);
        }}
        onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
      />
    </div>
  );
}
