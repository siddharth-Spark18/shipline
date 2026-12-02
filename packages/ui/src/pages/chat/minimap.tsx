import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { cn } from 'cn';

const TICK_GAP = 14;

/** Where an anchor sits in the scroll box's content, in px from its top. */
const offsetIn = (box: HTMLElement, id: string): number | null => {
  const el = box.querySelector<HTMLElement>(`[data-anchor="${CSS.escape(id)}"]`);
  if (!el) return null;
  return el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
};

/**
 * A thin rail of ticks on the left edge of the transcript, one per loaded user message. The highlighted tick is the
 * message the reader is at; hovering a tick shows the message's first line; clicking scrolls to it. Hidden while the chat
 * fits the screen (and by the caller on a phone). Offsets are read on scroll, once per animation frame.
 */
export function Minimap({
  anchors,
  boxRef,
}: {
  anchors: { id: string; label: string }[];
  boxRef: RefObject<HTMLDivElement | null>;
}) {
  const [current, setCurrent] = useState(0);
  const [scrollable, setScrollable] = useState(false);
  const [hover, setHover] = useState<number | null>(null);
  const frame = useRef(0);

  const measure = useCallback(() => {
    const box = boxRef.current;
    if (!box) return;
    setScrollable(box.scrollHeight > box.clientHeight + 8);
    // The message the reader is at: the last one that starts above the top third of the view.
    const line = box.scrollTop + box.clientHeight * 0.33;
    let at = 0;
    anchors.forEach((a, i) => {
      const top = offsetIn(box, a.id);
      if (top !== null && top <= line) at = i;
    });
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

  if (!scrollable || anchors.length === 0) return null;

  const go = (id: string) => {
    const box = boxRef.current;
    if (!box) return;
    const top = offsetIn(box, id);
    if (top !== null) {
      const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      box.scrollTo({ top: Math.max(0, top - 16), behavior: calm ? 'auto' : 'smooth' });
    }
  };

  return (
    <nav
      aria-label="Messages"
      className="pointer-events-none absolute top-0 bottom-0 left-3 z-10 hidden items-center md:flex"
    >
      <ul
        className="pointer-events-auto flex flex-col justify-between py-1"
        style={{ height: `min(70%, ${anchors.length * TICK_GAP}px)` }}
      >
        {anchors.map((a, i) => (
          <li key={a.id} className="relative flex h-3 items-center">
            <button
              type="button"
              aria-label={`Go to: ${a.label}`}
              aria-current={i === current ? 'true' : undefined}
              className="group flex h-3 w-5 items-center outline-none"
              onClick={() => go(a.id)}
              onMouseEnter={() => setHover(i)}
              onMouseLeave={() => setHover((h) => (h === i ? null : h))}
              onFocus={() => setHover(i)}
              onBlur={() => setHover((h) => (h === i ? null : h))}
            >
              <span
                className={cn(
                  'minimap-tick block rounded-full group-focus-visible:bg-ring',
                  i === current ? 'h-[3px] w-4 bg-primary' : 'h-0.5 w-2.5 bg-input group-hover:w-4',
                )}
              />
            </button>
            {hover === i && (
              <span
                role="tooltip"
                className="pointer-events-none absolute left-7 max-w-52 truncate rounded-md bg-foreground px-2 py-1 text-xs whitespace-nowrap text-background shadow"
              >
                {a.label}
              </span>
            )}
          </li>
        ))}
      </ul>
    </nav>
  );
}
