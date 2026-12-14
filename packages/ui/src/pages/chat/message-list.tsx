import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { cn } from 'cn';
import { ChevronRightIcon, GitBranchIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useIsMobile } from '@/hooks/use-mobile';
import type { PromptEvent } from '@/lib/types';
import { Markdown } from '@/components/markdown';
import { ChatImages } from '@/components/image-viewer';
import { ActivityGroup } from '@/pages/chat/activity-group';
import { Minimap } from '@/pages/chat/minimap';
import { CompactedNotice, NoticeItem } from '@/pages/chat/notices';
import { ShellBlock } from '@/pages/chat/shell-block';
import { userAnchors, type Item } from '@/pages/chat/timeline';
import { ToolCall } from '@/pages/chat/tool-call';
import { WorkingIndicator, formatElapsed } from '@/pages/chat/working-indicator';

/** How close to the top (px) a scroll has to be for the earlier entries to load by themselves. */
const TOP_EDGE = 40;
/** `(Shipline: this chat runs in a fresh git worktree …)` followed by a blank line, at the start of a user message. */
const WORKTREE_NOTE = /^\((Shipline: this chat runs in a fresh git worktree[^\n]*)\)\n\n/;
const ANNOUNCE_CHARS = 400;

/**
 * The chat's items in a centered column (Claude's text unboxed, your messages as bubbles, tool calls as quiet activity
 * lines), then the working line while a turn runs. Sticks to the bottom while new items arrive. At the top, "Load earlier"
 * (also when scrolled to the top) adds older entries without moving what is on screen; when there are none the list starts
 * with "Start of chat". The minimap rail on the left jumps to your messages. Waiting questions and approvals are not
 * here: the decision dock attached to the composer shows them.
 *
 * It is a `log` landmark whose own announcements are off (a streamed reply would be read word by word); a finished
 * assistant message is announced once, politely, through a hidden live region.
 */
export function MessageList({
  items,
  prompts,
  chatId,
  busy,
  busySince,
  ended,
  loaded,
  hasEarlier,
  loadingEarlier,
  onLoadEarlier,
  onSendToClaude,
  startLabel = 'Start of chat',
}: {
  items: Item[];
  prompts: PromptEvent[];
  chatId: string;
  busy: boolean;
  busySince: string | null;
  ended: boolean;
  /** The first page of the chat has arrived (before that there is nothing to say about an empty list). */
  loaded: boolean;
  hasEarlier: boolean;
  loadingEarlier: boolean;
  onLoadEarlier: () => void;
  onSendToClaude: (text: string) => Promise<boolean>;
  /** The note above the first entry (the Live review says "Start of review"). */
  startLabel?: string;
}) {
  const mobile = useIsMobile();
  const working = busy && prompts.length === 0 && !ended;
  const box = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const anchors = useMemo(() => userAnchors(items), [items]);

  // "Worked for Ns" opens every group of its turn; closing it leaves a group open only if it was opened by hand.
  const [openTurns, setOpenTurns] = useState<ReadonlySet<string>>(new Set());
  const forced = useMemo(() => {
    const ids = new Set<string>();
    for (const it of items) {
      if (it.kind === 'worked' && openTurns.has(it.id)) for (const g of it.groupIds) ids.add(g);
    }
    return ids;
  }, [items, openTurns]);
  const toggleTurn = (id: string) =>
    setOpenTurns((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const last = items[items.length - 1];
  const grow =
    last?.kind === 'text' ? last.text.length : last?.kind === 'shell' ? last.output.length : '';
  const tick = `${items.length}:${grow}:${working}`;
  useEffect(() => {
    const el = box.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [tick]);

  // Older entries were added above: keep what the reader was looking at where it is.
  const anchor = useRef<{ height: number; top: number } | null>(null);
  const firstId = items[0]?.id;
  useLayoutEffect(() => {
    const el = box.current;
    const a = anchor.current;
    if (!el || !a) return;
    anchor.current = null;
    el.scrollTop = a.top + (el.scrollHeight - a.height);
  }, [firstId]);
  const loadEarlier = () => {
    const el = box.current;
    if (!el || loadingEarlier) return;
    anchor.current = { height: el.scrollHeight, top: el.scrollTop };
    onLoadEarlier();
  };

  // The box shrinks when the keyboard opens (phone) or the dock appears: keep the latest messages in view.
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (stick.current) el.scrollTop = el.scrollHeight;
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // The finished assistant message to announce: the latest text that is no longer streaming and came after the page
  // was first shown (history is not read out).
  const [announcement, setAnnouncement] = useState('');
  const seen = useRef<string | null | undefined>(undefined);
  const lastDone = [...items].reverse().find((i) => i.kind === 'text' && !i.streaming);
  useEffect(() => {
    if (!loaded) return;
    if (seen.current === undefined) {
      seen.current = lastDone?.id ?? null;
      return;
    }
    if (lastDone && lastDone.kind === 'text' && lastDone.id !== seen.current) {
      seen.current = lastDone.id;
      setAnnouncement(lastDone.text.trim().slice(0, ANNOUNCE_CHARS));
    }
  }, [lastDone, loaded]);

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {!mobile && <Minimap anchors={anchors} boxRef={box} />}
      <div
        ref={box}
        role="log"
        aria-live="off"
        aria-label="Conversation"
        // A scroll box has to be reachable by keyboard (arrow keys scroll it once it has focus).
        tabIndex={0}
        className={cn('min-h-0 flex-1 overflow-y-auto', mobile && 'overscroll-contain')}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
          if (hasEarlier && !loadingEarlier && el.scrollTop < TOP_EDGE) loadEarlier();
        }}
      >
        {/* Block layout, not flex-col: as flex items, cards with overflow-hidden shrank to their title in a scroll box. */}
        <div
          className={cn(
            'mx-auto w-full max-w-[760px] space-y-4',
            mobile ? 'px-3 py-3' : 'px-6 py-5',
          )}
        >
          <div className="sr-only" aria-live="polite" aria-atomic="true">
            {announcement}
          </div>
          {loaded && hasEarlier && (
            <div className="flex justify-center">
              <Button variant="outline" size="xs" disabled={loadingEarlier} onClick={loadEarlier}>
                {loadingEarlier ? 'Loading...' : 'Load earlier'}
              </Button>
            </div>
          )}
          {loaded && !hasEarlier && items.length > 0 && (
            <p className="text-center text-xs text-muted-foreground">{startLabel}</p>
          )}
          {loaded && items.length === 0 && !working && (
            <p className="text-sm text-muted-foreground">No messages yet.</p>
          )}
          {items.map((item) => {
            switch (item.kind) {
              case 'user':
                return (
                  <div
                    key={item.id}
                    data-anchor={item.id}
                    className="ml-auto flex w-fit max-w-[85%] flex-col items-end gap-2"
                  >
                    {(() => {
                      // The worktree note Shipline put in front of a worktree chat's first message: shown as a quiet
                      // line above the bubble, not as part of what you typed.
                      const m = WORKTREE_NOTE.exec(item.text);
                      const text = m ? item.text.slice(m[0].length) : item.text;
                      return (
                        <>
                          {m && (
                            <p className="flex max-w-full items-start gap-1.5 text-xs text-muted-foreground">
                              <GitBranchIcon className="mt-0.5 size-3 shrink-0" aria-hidden />
                              <span className="break-words">{m[1]}</span>
                            </p>
                          )}
                          {text.trim() && (
                            <div className="w-fit rounded-2xl rounded-br-sm bg-muted px-3.5 py-2 text-sm break-words whitespace-pre-wrap text-foreground">
                              {text}
                            </div>
                          )}
                        </>
                      );
                    })()}
                    {item.images && item.images.length > 0 && (
                      <ChatImages chatId={chatId} refs={item.images} />
                    )}
                  </div>
                );
              case 'image':
                return (
                  <div key={item.id} className="ml-auto w-fit max-w-[85%]">
                    <ChatImages chatId={chatId} refs={[item.ref]} />
                  </div>
                );
              case 'shell':
                return (
                  <ShellBlock
                    key={item.id}
                    item={item}
                    chatId={chatId}
                    busy={busy}
                    ended={ended}
                    onSendToClaude={onSendToClaude}
                  />
                );
              case 'text':
                return <Markdown key={item.id}>{item.text}</Markdown>;
              case 'tool':
                return <ToolCall key={item.id} item={item} />;
              case 'activity':
                return <ActivityGroup key={item.id} item={item} forceOpen={forced.has(item.id)} />;
              case 'worked': {
                const open = openTurns.has(item.id);
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-expanded={open}
                    className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
                    onClick={() => toggleTurn(item.id)}
                  >
                    Worked for {formatElapsed(item.durationMs / 1000)}
                    <ChevronRightIcon
                      className={cn('size-3 transition-transform', open && 'rotate-90')}
                      aria-hidden
                    />
                  </button>
                );
              }
              case 'notice':
                return <NoticeItem key={item.id} level={item.level} text={item.text} />;
              case 'compact':
                return <CompactedNotice key={item.id} text={item.text} />;
              default:
                return null;
            }
          })}
          {working && <WorkingIndicator items={items} busySince={busySince} />}
        </div>
      </div>
    </div>
  );
}
