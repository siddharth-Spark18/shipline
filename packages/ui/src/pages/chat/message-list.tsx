import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { cn } from '@/lib/cn';
import { ChevronRightIcon, GitBranchIcon } from 'lucide-react';
import { toast } from 'sonner';
import { CopyIconButton } from '@/components/copy-button';
import { Button } from '@/components/ui/button';
import { useIsMobile } from '@/hooks/use-mobile';
import { api, getCurrentRepo } from '@/lib/api';
import { desktop } from '@/lib/desktop';
import { chatText } from '@/lib/layout';
import type { ChatAgent, ChatAnchor, PromptEvent } from '@/lib/types';
import { Markdown } from '@/components/markdown';
import { ChatImages } from '@/components/image-viewer';
import { ActivityGroup } from '@/pages/chat/activity-group';
import { FileChip, parseAttached, type AttachedFile } from '@/pages/chat/attachments';
import { AgentsCard } from '@/pages/chat/agents-card';
import { Minimap } from '@/pages/chat/minimap';
import { CompactedNotice, NoticeItem } from '@/pages/chat/notices';
import { ShellBlock } from '@/pages/chat/shell-block';
import { userAnchors, type Item } from '@/pages/chat/timeline';
import { ToolCall } from '@/pages/chat/tool-call';
import { WorkingIndicator, formatElapsed } from '@/pages/chat/working-indicator';

/** A sent message's attached file as a chip: the desktop app opens it, a phone or a browser downloads it. */
function AttachedChip({ file, chatId }: { file: AttachedFile; chatId: string }) {
  const app = desktop();
  const repoId = getCurrentRepo();
  if (app)
    return (
      <FileChip
        name={file.name}
        size={file.size}
        onOpen={() =>
          void app
            .openAttachment(file.path)
            .then((ok) => {
              if (!ok) toast.error('That file is no longer there.');
            })
            .catch(() => toast.error('That file is no longer there.'))
        }
      />
    );
  return (
    <FileChip
      name={file.name}
      size={file.size}
      href={repoId ? api.attachmentUrl(repoId, chatId, file.uploadId, file.name) : undefined}
    />
  );
}

/** How close to the top (px) a scroll has to be for the earlier entries to load by themselves. */
const TOP_EDGE = 40;
/** `(Shipline: this chat runs in a fresh git worktree …)` followed by a blank line, at the start of a user message. */
const WORKTREE_NOTE = /^\((Shipline: this chat runs in a fresh git worktree[^\n]*)\)\n\n/;
const ANNOUNCE_CHARS = 400;
/** Where a message you jump to sits, in px below the top of the scroll box. */
const JUMP_INSET = 16;
/** After a jump, one more look this long after it, for images and code blocks above the target that were still laying out. */
const JUMP_SETTLE_MS = 400;
/** How long a jump waits for one page of earlier history before it gives up. */
const LOAD_WAIT_MS = 10_000;

/**
 * The chat's items in a centered column (Claude's text unboxed, your messages as bubbles, tool calls as quiet activity
 * lines), then the working line while a turn runs. Sticks to the bottom while new items arrive. At the top, "Load earlier"
 * (also when scrolled to the top) adds older entries without moving what is on screen. The minimap rail on the left jumps
 * to your messages. Waiting questions and approvals are not here: the decision dock attached to the composer shows them.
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
  reserveRight = 0,
  anchors: serverAnchors,
  agents = [],
  onOpenAgent,
  onOpenBackground,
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
  onLoadEarlier: () => void | Promise<void>;
  onSendToClaude: (text: string) => Promise<boolean>;
  /**
   * Pixels kept clear on the right of the content, for the floating Changes card laid over the chat. The padding is
   * inside the scroll box, so its scrollbar stays at the window's edge.
   */
  reserveRight?: number;
  /** Every message you sent, loaded or not (the minimap's ticks). Without it the ticks come from the loaded items. */
  anchors?: ChatAnchor[];
  /** The chat's agents (from Claude Code's files), for the agents cards. */
  agents?: ChatAgent[];
  /** The agents cards' "Open in the panel": the right card's Agents tab. */
  onOpenAgent?: (agentId: string) => void;
  /** A background-task notice links to that task's tab. */
  onOpenBackground?: (taskId: string) => void;
}) {
  const mobile = useIsMobile();
  const working = busy && prompts.length === 0 && !ended;
  const box = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const loadedAnchors = useMemo(
    () => userAnchors(items).map((a): ChatAnchor => ({ ...a, at: null })),
    [items],
  );
  const anchors = serverAnchors ?? loadedAnchors;
  // True from a jump (a minimap click or Alt+Up/Down) until the reader scrolls by hand: neither the stick-to-bottom nor
  // the near-top auto-load may move the view meanwhile.
  const jumping = useRef(false);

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

  // The last item of each finished run of text items -> the run's Markdown source, for "Copy reply". A run still streaming is
  // left out, and so is one at the very end while the turn runs.
  const replies = useMemo(() => {
    const out = new Map<number, string>();
    items.forEach((it, i) => {
      if (it.kind !== 'text' || items[i + 1]?.kind === 'text') return;
      const parts: string[] = [];
      let streaming = false;
      for (let j = i; j >= 0; j--) {
        const t = items[j];
        if (t.kind !== 'text') break;
        parts.unshift(t.text);
        streaming = streaming || Boolean(t.streaming);
      }
      if (streaming || (i === items.length - 1 && busy && !ended)) return;
      const source = parts.join('\n\n');
      if (source.trim()) out.set(i, source);
    });
    return out;
  }, [items, busy, ended]);

  const last = items[items.length - 1];
  const grow =
    last?.kind === 'text' ? last.text.length : last?.kind === 'shell' ? last.output.length : '';
  const tick = `${items.length}:${grow}:${working}`;
  useEffect(() => {
    const el = box.current;
    if (el && stick.current && !jumping.current) el.scrollTop = el.scrollHeight;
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
    void onLoadEarlier();
  };

  // What the jump below reads after it has awaited: the props as of the latest render.
  const latest = useRef({ firstId, hasEarlier, loadingEarlier, loadEarlier });
  useLayoutEffect(() => {
    latest.current = { firstId, hasEarlier, loadingEarlier, loadEarlier };
  });
  const findAnchor = (id: string) =>
    box.current?.querySelector<HTMLElement>(`[data-anchor="${CSS.escape(id)}"]`) ?? null;

  /**
   * Scrolls so the message with this id starts JUMP_INSET below the top of the view, loading earlier history first when it
   * isn't on the page yet. Returns false when it can't be found even after all history is loaded (deleted or compacted
   * away): the view then goes to the oldest message loaded. Layout above the target can still change after the jump
   * (images, code blocks): the position is corrected once on the next resize and once more after JUMP_SETTLE_MS.
   */
  const jumpTo = async (id: string): Promise<boolean> => {
    const el = box.current;
    if (!el) return false;
    jumping.current = true;
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
    while (!findAnchor(id) && latest.current.hasEarlier) {
      const before = latest.current.firstId;
      if (!latest.current.loadingEarlier) latest.current.loadEarlier();
      const started = Date.now();
      // A page arrived (the first item changed), or there is nothing more to load.
      while (
        latest.current.firstId === before &&
        latest.current.hasEarlier &&
        Date.now() - started < LOAD_WAIT_MS
      )
        await sleep(40);
      if (latest.current.firstId === before) break;
    }
    await sleep(0); // the page that just arrived is in the DOM
    const found = findAnchor(id);
    const target = () =>
      findAnchor(id) ?? box.current?.querySelector<HTMLElement>('[data-anchor]') ?? null;
    const place = () => {
      const scroller = box.current;
      const t = target();
      if (!scroller || !t) return;
      const top =
        t.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
      scroller.scrollTop = Math.max(0, top - JUMP_INSET);
    };
    place();
    const content = el.firstElementChild;
    if (content && typeof ResizeObserver !== 'undefined') {
      let first = true;
      const ro = new ResizeObserver(() => {
        if (first) {
          first = false; // the observation that starts it
          return;
        }
        if (jumping.current) place();
        ro.disconnect();
      });
      ro.observe(content);
      setTimeout(() => ro.disconnect(), JUMP_SETTLE_MS * 4);
    }
    setTimeout(() => {
      if (!jumping.current) return;
      place();
      // The jump ended at the bottom (the last message): following new messages resumes.
      const scroller = box.current;
      if (scroller && scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80) {
        stick.current = true;
        jumping.current = false;
      }
    }, JUMP_SETTLE_MS);
    return Boolean(found);
  };

  // The box shrinks when the keyboard opens (phone) or the dock appears: keep the latest messages in view.
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (stick.current && !jumping.current) el.scrollTop = el.scrollHeight;
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // The reader takes over the scroll by hand: a jump no longer holds the view.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const release = () => {
      jumping.current = false;
    };
    const keys = (e: KeyboardEvent) => {
      if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End', ' '].includes(e.key))
        release();
    };
    el.addEventListener('wheel', release, { passive: true });
    el.addEventListener('touchmove', release, { passive: true });
    el.addEventListener('pointerdown', release);
    el.addEventListener('keydown', keys);
    return () => {
      el.removeEventListener('wheel', release);
      el.removeEventListener('touchmove', release);
      el.removeEventListener('pointerdown', release);
      el.removeEventListener('keydown', keys);
    };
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
      {!mobile && <Minimap anchors={anchors} boxRef={box} jumpTo={jumpTo} />}
      <div
        ref={box}
        role="log"
        aria-live="off"
        aria-label="Conversation"
        // A scroll box has to be reachable by keyboard (arrow keys scroll it once it has focus).
        tabIndex={0}
        data-chat-log
        className={cn(
          'min-h-0 flex-1 [container-type:inline-size] overflow-y-auto',
          mobile && 'overscroll-contain',
        )}
        onScroll={(e) => {
          const el = e.currentTarget;
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
          if (hasEarlier && !loadingEarlier && !jumping.current && el.scrollTop < TOP_EDGE)
            loadEarlier();
        }}
      >
        <div
          style={
            reserveRight
              ? ({
                  paddingRight: reserveRight,
                  '--reserve-right': `${reserveRight}px`,
                } as CSSProperties)
              : undefined
          }
        >
          {/* Block layout, not flex-col: as flex items, cards with overflow-hidden shrank to their title in a scroll box. */}
          <div
            className={cn('mx-auto w-full space-y-4', chatText, mobile ? 'px-3 py-3' : 'px-6 py-5')}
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
            {loaded && items.length === 0 && !working && (
              <p className="text-sm text-muted-foreground">No messages yet.</p>
            )}
            {items.map((item, index) => {
              switch (item.kind) {
                case 'user':
                  return (
                    <div
                      key={item.id}
                      data-anchor={item.id}
                      className="ml-auto flex w-fit max-w-[85%] flex-col items-end gap-2"
                    >
                      {(() => {
                        // The list of attached files at the end becomes chips; the worktree note Shipline put in front of
                        // a worktree chat's first message is shown as a quiet line above the bubble, not as part of what
                        // you typed.
                        const attached = parseAttached(item.text);
                        const m = WORKTREE_NOTE.exec(attached.text);
                        const text = m ? attached.text.slice(m[0].length) : attached.text;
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
                            {attached.files.length > 0 && (
                              <ul
                                className="flex flex-wrap justify-end gap-2"
                                aria-label="Attached files"
                              >
                                {attached.files.map((f) => (
                                  <li key={f.path} className="min-w-0">
                                    <AttachedChip file={f} chatId={chatId} />
                                  </li>
                                ))}
                              </ul>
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
                    <div key={item.id} data-wide>
                      <ShellBlock
                        item={item}
                        chatId={chatId}
                        busy={busy}
                        ended={ended}
                        onSendToClaude={onSendToClaude}
                      />
                    </div>
                  );
                case 'text': {
                  const reply = replies.get(index);
                  // Before "Worked for ..." the button sits in that row instead.
                  const inWorkedRow = items[index + 1]?.kind === 'worked';
                  return (
                    <div key={item.id}>
                      <Markdown>{item.text}</Markdown>
                      {reply !== undefined && !inWorkedRow && (
                        <div className="mt-1">
                          <CopyIconButton label="Copy reply" getText={() => reply} />
                        </div>
                      )}
                    </div>
                  );
                }
                case 'tool':
                  return (
                    <div key={item.id} data-wide>
                      <ToolCall item={item} />
                    </div>
                  );
                case 'agents':
                  return (
                    <AgentsCard
                      key={item.id}
                      item={item}
                      agents={agents}
                      chatId={chatId}
                      onOpenAgent={onOpenAgent}
                    />
                  );
                case 'activity':
                  return (
                    <ActivityGroup key={item.id} item={item} forceOpen={forced.has(item.id)} />
                  );
                case 'worked': {
                  const open = openTurns.has(item.id);
                  const reply = replies.get(index - 1);
                  return (
                    <div key={item.id} className="flex items-center gap-1">
                      <button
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
                      {reply !== undefined && (
                        <CopyIconButton label="Copy reply" getText={() => reply} />
                      )}
                    </div>
                  );
                }
                case 'notice':
                  return (
                    <NoticeItem
                      key={item.id}
                      level={item.level}
                      text={item.text}
                      resetAt={item.resetAt}
                      chatId={chatId}
                      onOpenBackground={onOpenBackground}
                    />
                  );
                case 'compact':
                  return <CompactedNotice key={item.id} text={item.text} />;
                default:
                  return null;
              }
            })}
            {working && <WorkingIndicator items={items} busySince={busySince} agents={agents} />}
          </div>
        </div>
      </div>
    </div>
  );
}
