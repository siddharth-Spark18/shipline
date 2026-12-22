import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { cn } from '@/lib/cn';
import { toast } from 'sonner';
import type { ChatAnchor } from '@/lib/types';

const TICK_GAP = 14;
/** Within this many px of the bottom, the view counts as "at the bottom" (the same limit the stick-to-bottom uses). */
const BOTTOM_EDGE = 80;

/** Where an anchor sits in the scroll box's content, in px from its top. */
const offsetIn = (box: HTMLElement, id: string): number | null => {
  const el = box.querySelector<HTMLElement>(`[data-anchor="${CSS.escape(id)}"]`);
  if (!el) return null;
  return el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
};

/** "today 3:02 PM", or "Dec 12, 3:02 PM" (with the year when it isn't this one). */
export function sentAt(iso: string | null, now = new Date()): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (d.toDateString() === now.toDateString()) return `today ${time}`;
  const date = d.toLocaleDateString([], {
    month: 'short',
    day: 'numeric',
    ...(d.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }),
  });
  return `${date}, ${time}`;
}

/** True when a key press belongs to a text field (Alt+arrows are left alone there). */
const inTextField = (el: EventTarget | null): boolean => {
  if (!(el instanceof HTMLElement)) return false;
  return el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName);
};

/**
 * A thin rail of ticks on the left edge of the transcript, one per message you sent in the chat, loaded or not (the
 * server's list, so a long chat has all of them). The lit tick is the message the reader is at: the last one starting
 * above the top third of the view, or, with the view at the bottom, the last one on screen. Hovering or focusing a
 * tick shows the first 3 lines of the message and when it was sent. A click or Alt+Up / Alt+Down (not in a text
 * field) jumps to a message: `jumpTo` loads earlier history if it has to, then puts the message 16 px below the top of
 * the view (message-list.tsx). Hidden while the chat fits the screen (and by the caller on a phone). Offsets are read on
 * scroll, once per animation frame.
 */
export function Minimap({
  anchors,
  boxRef,
  jumpTo,
}: {
  anchors: ChatAnchor[];
  boxRef: RefObject<HTMLDivElement | null>;
  /** Scrolls to the message with this id; false when it can't be found any more (the view went to the oldest one loaded). */
  jumpTo: (id: string) => Promise<boolean>;
}) {
  const [current, setCurrent] = useState(0);
  const [scrollable, setScrollable] = useState(false);
  const [hover, setHover] = useState<number | null>(null);
  const frame = useRef(0);
  const currentRef = useRef(0);
  const busyJump = useRef(false);

  const measure = useCallback(() => {
    const box = boxRef.current;
    if (!box) return;
    setScrollable(box.scrollHeight > box.clientHeight + 8);
    const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < BOTTOM_EDGE;
    // The line a message has to start above to count as "the one the reader is at": the top third of the view; at the
    // bottom, the bottom of the view, so a short last message lights too.
    const line = atBottom ? box.scrollTop + box.clientHeight : box.scrollTop + box.clientHeight / 3;
    let at = -1;
    let firstLoaded = -1;
    anchors.forEach((a, i) => {
      const top = offsetIn(box, a.id);
      if (top === null) return;
      if (firstLoaded < 0) firstLoaded = i;
      if (atBottom ? top < line : top <= line) at = i;
    });
    // Above every loaded message (the older ones aren't loaded yet): the first loaded one.
    if (at < 0) at = Math.max(0, firstLoaded);
    currentRef.current = at;
    setCurrent(at);
  }, [anchors, boxRef]);

  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const schedule = () => {
      if (frame.current) return;
      frame.current = requestAnimationFrame(() => {
        frame.current = 0;
        measure();
      });
    };
    schedule();
    box.addEventListener('scroll', schedule, { passive: true });
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
    ro?.observe(box);
    if (box.firstElementChild) ro?.observe(box.firstElementChild);
    return () => {
      box.removeEventListener('scroll', schedule);
      ro?.disconnect();
      if (frame.current) cancelAnimationFrame(frame.current);
      frame.current = 0;
    };
  }, [boxRef, measure]);

  const go = useCallback(
    async (id: string) => {
      // One jump at a time: a second click while earlier history is still loading would fight the first.
      if (busyJump.current) return;
      busyJump.current = true;
      try {
        if (!(await jumpTo(id))) toast.info("That message isn't available anymore.");
      } finally {
        busyJump.current = false;
      }
    },
    [jumpTo],
  );

  // Alt+Up / Alt+Down: the previous / next of your messages, relative to the lit one. Nothing at either end.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || e.defaultPrevented) return;
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
      if (inTextField(e.target) || anchors.length === 0) return;
      const next = currentRef.current + (e.key === 'ArrowUp' ? -1 : 1);
      if (next < 0 || next >= anchors.length) return;
      e.preventDefault();
      void go(anchors[next].id);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [anchors, go]);

  if (!scrollable || anchors.length === 0) return null;

  return (
    <nav
      aria-label="Messages"
      className="pointer-events-none absolute top-0 bottom-0 left-3 z-10 hidden items-center md:flex"
    >
      <ul
        className="pointer-events-auto flex flex-col justify-between py-1"
        style={{ height: `min(70%, ${anchors.length * TICK_GAP}px)` }}
      >
        {anchors.map((a, i) => {
          const when = sentAt(a.at);
          return (
            <li key={a.id} className="relative flex h-3 items-center">
              <button
                type="button"
                aria-label={`Go to: ${a.label.split('\n')[0]}`}
                aria-current={i === current ? 'true' : undefined}
                className="group flex h-3 w-5 items-center outline-none"
                onClick={() => void go(a.id)}
                onMouseEnter={() => setHover(i)}
                onMouseLeave={() => setHover((h) => (h === i ? null : h))}
                onFocus={() => setHover(i)}
                onBlur={() => setHover((h) => (h === i ? null : h))}
              >
                <span
                  className={cn(
                    'minimap-tick block rounded-full group-focus-visible:bg-ring',
                    i === current
                      ? 'h-[3px] w-4 bg-primary'
                      : 'h-0.5 w-2.5 bg-input group-hover:w-4',
                  )}
                />
              </button>
              {hover === i && (
                <span
                  role="tooltip"
                  className="pointer-events-none absolute top-1/2 left-7 z-20 w-max max-w-80 -translate-y-1/2 rounded-md bg-foreground px-2.5 py-1.5 text-xs text-background shadow"
                >
                  <span className="line-clamp-3 break-words whitespace-pre-wrap">{a.label}</span>
                  {when && <span className="mt-1 block opacity-70">{when}</span>}
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
