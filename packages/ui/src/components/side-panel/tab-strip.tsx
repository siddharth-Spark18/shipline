import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import {
  BotIcon,
  FileDiffIcon,
  FileTextIcon,
  FlaskConicalIcon,
  FolderTreeIcon,
  ImageIcon,
  LayoutDashboardIcon,
  LayoutTemplateIcon,
  ListChecksIcon,
  Maximize2Icon,
  MonitorPlayIcon,
  MoreHorizontalIcon,
  Minimize2Icon,
  PlusIcon,
  TerminalIcon,
  XIcon,
} from 'lucide-react';
import { cn } from '@/lib/cn';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/icon-button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { OVERVIEW, itemKey, type PanelItem } from '@/lib/review-panel';

function TabIcon({ item }: { item: PanelItem }) {
  const c = 'size-3.5 shrink-0 text-muted-foreground';
  switch (item.kind) {
    case 'changes':
      return <FileDiffIcon className={c} aria-hidden />;
    case 'files':
      return <FolderTreeIcon className={c} aria-hidden />;
    case 'preview':
      return <MonitorPlayIcon className={c} aria-hidden />;
    case 'agent':
      return <BotIcon className={c} aria-hidden />;
    case 'qa':
      return <FlaskConicalIcon className={c} aria-hidden />;
    case 'cases':
      return <ListChecksIcon className={c} aria-hidden />;
    case 'background':
      return <TerminalIcon className={c} aria-hidden />;
    case 'image':
      return <ImageIcon className={c} aria-hidden />;
    case 'doc':
      return item.name.endsWith('.html') ? (
        <LayoutTemplateIcon className={c} aria-hidden />
      ) : (
        <FileTextIcon className={c} aria-hidden />
      );
    case 'file':
      return <FileTextIcon className={c} aria-hidden />;
  }
}

/**
 * The expanded panel's tab strip: the Overview (pinned at the left: never closable, never scrolls out; the + button also
 * selects it), one tab per open item with an icon, a title cut with an ellipsis (its full text is the tooltip) and a ×
 * (middle-click closes too), and the Full view button at the right. When the tabs overflow they scroll sideways with fade
 * edges, and a ⋯ menu at the right end lists every open tab (select or close). `trailing` adds buttons after Full view.
 */
export function TabStrip({
  tabs,
  selected,
  titleOf,
  onSelect,
  onClose,
  full,
  onToggleFull,
  trailing,
  pill,
}: {
  tabs: PanelItem[];
  selected: string;
  titleOf: (item: PanelItem) => string;
  onSelect: (key: string) => void;
  onClose: (key: string) => void;
  full: boolean;
  onToggleFull: () => void;
  trailing?: ReactNode;
  pill?: ReactNode;
}) {
  const list = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  // Whether tabs are cut off on either side of the scrolling part (the fade edges, and the ⋯ menu).
  const [edges, setEdges] = useState({ left: false, right: false });
  const measure = useCallback(() => {
    const el = scroller.current;
    if (!el) return;
    const left = el.scrollLeft > 1;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setEdges((e) => (e.left === left && e.right === right ? e : { left, right }));
  }, []);
  useEffect(() => {
    measure();
    const el = scroller.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [measure, tabs.length]);
  // The selected tab scrolls into view (a tab opened by itself may be off to the right).
  useEffect(() => {
    const el = list.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    el?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }, [selected, tabs.length]);

  const keys = [OVERVIEW, ...tabs.map(itemKey)];
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target instanceof HTMLElement && e.target.getAttribute('role') !== 'tab') return;
    const at = keys.indexOf(selected);
    let next = -1;
    if (e.key === 'ArrowRight') next = Math.min(keys.length - 1, at + 1);
    else if (e.key === 'ArrowLeft') next = Math.max(0, at - 1);
    else if (e.key === 'Home') next = 0;
    else if (e.key === 'End') next = keys.length - 1;
    else if ((e.key === 'Delete' || e.key === 'Backspace') && selected !== OVERVIEW) {
      // The keyboard way to close a tab: the × buttons are mouse-only (a tablist may hold only tabs).
      e.preventDefault();
      onClose(selected);
      requestAnimationFrame(() =>
        list.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus(),
      );
      return;
    } else return;
    e.preventDefault();
    onSelect(keys[next]);
    requestAnimationFrame(() =>
      list.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus(),
    );
  };

  const tabClass = (on: boolean) =>
    cn(
      'group/tab relative flex h-9 max-w-48 min-w-0 shrink-0 items-center gap-1.5 rounded-md border px-2 text-[13px]',
      on
        ? 'border-border bg-background text-foreground shadow-xs'
        : 'border-transparent text-muted-foreground hover:bg-muted/70 hover:text-foreground',
    );
  const main =
    'flex min-w-0 flex-1 items-center gap-1.5 self-stretch outline-none focus-visible:underline';

  return (
    <div className="flex shrink-0 items-center gap-1 border-b bg-muted/30 px-1.5 py-1 [--tab-fade:color-mix(in_oklab,var(--muted)_30%,var(--card))]">
      <div
        ref={list}
        role="tablist"
        aria-label="Panel tabs"
        onKeyDown={onKeyDown}
        className="flex min-w-0 flex-1 items-center gap-1"
      >
        <div className={cn(tabClass(selected === OVERVIEW), 'z-10')}>
          <button
            type="button"
            role="tab"
            aria-selected={selected === OVERVIEW}
            tabIndex={selected === OVERVIEW ? 0 : -1}
            className={main}
            onClick={() => onSelect(OVERVIEW)}
          >
            <LayoutDashboardIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            Overview
          </button>
        </div>
        <div className="relative min-w-0 flex-1">
          <div
            ref={scroller}
            onScroll={measure}
            className="flex items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            {tabs.map((t) => {
              const key = itemKey(t);
              const on = selected === key;
              const title = titleOf(t);
              return (
                <div
                  key={key}
                  className={tabClass(on)}
                  title={title}
                  onAuxClick={(e) => {
                    if (e.button === 1) {
                      e.preventDefault();
                      onClose(key);
                    }
                  }}
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={on}
                    aria-keyshortcuts="Delete"
                    tabIndex={on ? 0 : -1}
                    className={main}
                    onClick={() => onSelect(key)}
                  >
                    <TabIcon item={t} />
                    <span className="min-w-0 truncate">{title}</span>
                  </button>
                  <button
                    type="button"
                    aria-hidden
                    title="Close (Delete)"
                    tabIndex={-1}
                    className="flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                    onClick={() => onClose(key)}
                  >
                    <XIcon className="size-3" />
                  </button>
                </div>
              );
            })}
          </div>
          {edges.left && (
            <span
              aria-hidden
              className="pointer-events-none absolute inset-y-0 left-0 w-6 bg-linear-to-r from-(--tab-fade) to-transparent"
            />
          )}
          {edges.right && (
            <span
              aria-hidden
              className="pointer-events-none absolute inset-y-0 right-0 w-6 bg-linear-to-l from-(--tab-fade) to-transparent"
            />
          )}
        </div>
      </div>
      {/* Outside the tablist, which may hold only tabs. */}
      <Button
        variant="ghost"
        size="icon"
        className="size-7 shrink-0"
        aria-label="Overview"
        title="Overview"
        onClick={() => onSelect(OVERVIEW)}
      >
        <PlusIcon />
      </Button>
      {(edges.left || edges.right) && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <IconButton
              size="icon-sm"
              className="shrink-0"
              label="All tabs"
              icon={<MoreHorizontalIcon />}
            />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="max-h-80 w-64 overflow-y-auto">
            <DropdownMenuItem
              onSelect={() => onSelect(OVERVIEW)}
              className={cn(selected === OVERVIEW && 'bg-accent')}
            >
              <LayoutDashboardIcon />
              Overview
            </DropdownMenuItem>
            {tabs.map((t) => {
              const key = itemKey(t);
              const title = titleOf(t);
              return (
                <DropdownMenuItem
                  key={key}
                  onSelect={() => onSelect(key)}
                  className={cn('gap-2', selected === key && 'bg-accent')}
                >
                  <TabIcon item={t} />
                  <span className="min-w-0 flex-1 truncate">{title}</span>
                  <button
                    type="button"
                    aria-label={`Close ${title}`}
                    className="flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground"
                    onClick={(e) => {
                      e.stopPropagation();
                      onClose(key);
                    }}
                    onPointerUp={(e) => e.stopPropagation()}
                  >
                    <XIcon className="size-3" />
                  </button>
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {pill}
      <Button
        variant="ghost"
        size="icon"
        className="size-8 shrink-0"
        aria-label={full ? 'Show the chat beside the panel' : 'Full view'}
        aria-pressed={full}
        title={full ? 'Show the chat beside the panel' : 'Full view'}
        onClick={onToggleFull}
      >
        {full ? <Minimize2Icon /> : <Maximize2Icon />}
      </Button>
      {trailing}
    </div>
  );
}

/** What a tab shows when its item no longer exists (a deleted document, a transcript that's gone, a removed file). */
export function Gone({ onClose }: { onClose?: () => void }) {
  return (
    <div className="flex flex-col items-start gap-3 p-4 text-sm">
      <p className="text-muted-foreground">This item is gone.</p>
      {onClose && (
        <Button variant="outline" size="sm" onClick={onClose}>
          Close
        </Button>
      )}
    </div>
  );
}
