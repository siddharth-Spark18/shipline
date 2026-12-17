import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
} from 'react';
import { cn } from 'cn';
import { ArrowUpIcon, PlusIcon, SquareIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Textarea } from '@/components/ui/textarea';
import { useIsMobile } from '@/hooks/use-mobile';
import { api } from '@/lib/api';
import type { ChatCommand, ImageData } from '@/lib/types';
import {
  AttachButton,
  AttachmentStrip,
  MAX_IMAGES,
  readImages,
  type Attachment,
} from '@/pages/chat/attachments';
import { ChatControls } from '@/pages/chat/chat-controls';
import { isDesktop } from '@/lib/desktop';
import { filterCommands, SlashMenu, useSlashCommands } from '@/pages/chat/slash-menu';

/** Built-ins that need a terminal or aren't available in `claude -p`. Same list as the server's INTERACTIVE_ONLY. */
const INTERACTIVE_ONLY = [
  'help',
  'status',
  'login',
  'logout',
  'config',
  'permissions',
  'doctor',
  'terminal-setup',
  'color',
  'focus',
  'reload-plugins',
];

const IS_WINDOWS = typeof navigator !== 'undefined' && /windows/i.test(navigator.userAgent);

/** About 6 lines of the phone's message box; past this it scrolls. */
const MAX_FIELD_PX = 160;

const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer.types).includes('Files');

/**
 * The floating composer: one rounded card with the message box on top and, under it, the + button (attach images), the
 * permission mode and model chips, the context ring and one round button: Send, or Stop (it interrupts the turn) while
 * Claude works and nothing is typed. Enter sends, Shift+Enter adds a line. A leading `/` opens the command menu, a
 * leading `!` runs a shell command in the chat's repo. Images come from paste, drop or +.
 *
 * `onSend` resolves true when the message was accepted (the box is cleared) and false when it
 * failed (the text stays so nothing is lost). `disabled` turns the whole box off. While `busy` (Claude is
 * mid-turn) the box stays usable: Send becomes Queue and `onSend` is asked to queue the message for after the turn
 * (`!` commands run independently of a turn). While a send is in flight the box is read-only, not disabled, so it keeps
 * focus. Shift+Tab moves the permission mode on.
 *
 * On a phone the box grows with the text (about 6 lines, then it scrolls) and the + button opens a bottom sheet with
 * Attach and the model / effort / mode / context controls.
 *
 * `attached`: a waiting prompt's card is joined to the top edge, so the composer's top corners are square.
 */
export function Composer({
  disabled,
  busy = false,
  ended = false,
  chatId = null,
  allowImages = true,
  placeholder,
  hint,
  fill,
  focusNonce,
  attached = false,
  interrupting = false,
  onInterrupt,
  onSend,
  onShellError,
}: {
  disabled: boolean;
  busy?: boolean;
  /** The chat has ended: sending resumes it, and the model / effort picks are kept for that. */
  ended?: boolean;
  /** The chat `!` commands run in. Null on the new-chat screen, where `!` is off. */
  chatId?: string | null;
  allowImages?: boolean;
  placeholder?: string;
  /** Shown under the box, e.g. "Claude is working...". */
  hint?: string;
  /** Puts this text in the box (an edit of the queued message); a new `nonce` puts it again. `append` keeps what is typed. */
  fill?: { text: string; nonce: number; append?: boolean };
  /** A new value moves focus into the box without touching its text ("Not yet" on the plan approval). */
  focusNonce?: number;
  /** A prompt card is attached to the top edge. */
  attached?: boolean;
  /** An interrupt request is in flight. */
  interrupting?: boolean;
  /** Stops the running turn (the round button while Claude works and nothing is typed). */
  onInterrupt?: () => void;
  onSend: (text: string, images: ImageData[]) => Promise<boolean>;
  onShellError?: (e: unknown) => void;
}) {
  const [text, setText] = useState('');
  const [images, setImages] = useState<Attachment[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [index, setIndex] = useState(0);
  const off = disabled || sending;
  const mobile = useIsMobile();
  const [controlsOpen, setControlsOpen] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const cycleRef = useRef<(() => void) | null>(null);

  const nonce = fill?.nonce;
  useEffect(() => {
    if (!fill || nonce === undefined) return;
    setText((prev) =>
      fill.append && prev.trim() ? `${prev.replace(/\s+$/, '')}\n\n${fill.text}` : fill.text,
    );
    field.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nonce]);

  useEffect(() => {
    if (focusNonce !== undefined) field.current?.focus();
  }, [focusNonce]);

  // Autogrow on a phone (the desktop box is a fixed two rows).
  useEffect(() => {
    const el = field.current;
    if (!mobile || !el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, MAX_FIELD_PX)}px`;
  }, [mobile, text]);

  const shellMode = text.startsWith('!');
  const shellCommand = shellMode ? text.slice(1).trim() : '';
  const slashOpen = !off && !dismissed && /^\/\S*$/.test(text);
  const slash = useSlashCommands(slashOpen, chatId);
  const matches = useMemo(
    () => filterCommands(slash.commands, text.slice(1)),
    [slash.commands, text],
  );
  const at = Math.min(index, Math.max(0, matches.length - 1));

  const canSend = shellMode
    ? Boolean(chatId) && shellCommand !== ''
    : text.trim() !== '' || images.length > 0;

  const change = (value: string) => {
    setText(value);
    setNote(null);
    setDismissed(false);
    setIndex(0);
  };

  const complete = (c: ChatCommand) => {
    change(`/${c.name} `);
    setDismissed(true);
  };

  const send = async () => {
    if (off) return;
    if (shellMode) {
      if (!shellCommand) {
        setNote('Type a command after !');
        return;
      }
      if (!chatId) return;
      setSending(true);
      try {
        await api.startShell(chatId, shellCommand);
        setText('');
      } catch (e) {
        onShellError?.(e);
      } finally {
        setSending(false);
      }
      return;
    }
    const value = text.trim();
    if (!value && images.length === 0) return;
    const name = /^\/(\S+)/.exec(value)?.[1];
    if (name && INTERACTIVE_ONLY.includes(name)) {
      setNote(
        isDesktop()
          ? `/${name} isn't available in Shipline chats.`
          : `/${name} isn't available in the browser chat; use Claude Code in a terminal.`,
      );
      return;
    }
    setSending(true);
    try {
      if (
        await onSend(
          value,
          images.map(({ media_type, data }) => ({ media_type, data })),
        )
      ) {
        setText('');
        setImages([]);
        setNote(null);
      }
    } finally {
      setSending(false);
      keepFocus();
    }
  };

  // A click on Send moves focus to the button: give it back to the box so typing can go on.
  const keepFocus = () => {
    const el = document.activeElement;
    if (!el || el === document.body || el.getAttribute('data-send') !== null)
      field.current?.focus();
  };

  // Compact now: `/compact` as a normal message, so it waits for the turn to end.
  const compact = async () => {
    if (off || busy || !chatId) return;
    setSending(true);
    try {
      await onSend('/compact', []);
    } finally {
      setSending(false);
    }
  };

  const addFiles = async (files: File[]) => {
    if (off || !allowImages || files.length === 0) return;
    const { added, error } = await readImages(files, images.length);
    if (added.length > 0) setImages((prev) => [...prev, ...added].slice(0, MAX_IMAGES));
    setNote(error);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (slashOpen) {
      if (e.key === 'Escape') {
        e.preventDefault();
        setDismissed(true);
        return;
      }
      if (matches.length > 0) {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          const step = e.key === 'ArrowDown' ? 1 : matches.length - 1;
          setIndex((at + step) % matches.length);
          return;
        }
        if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
          e.preventDefault();
          complete(matches[at]);
          return;
        }
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void send();
      return;
    }
    // Shift+Tab: the next permission mode (Tab alone, and Shift+Tab outside the box, keep their normal job).
    if (e.key === 'Tab' && e.shiftKey && cycleRef.current) {
      e.preventDefault();
      cycleRef.current();
    }
  };

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(e.clipboardData.files);
    if (files.length === 0 || !allowImages) return; // plain text paste goes through
    e.preventDefault();
    void addFiles(files);
  };

  const onDrop = (e: DragEvent) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    setDragging(false);
    void addFiles(Array.from(e.dataTransfer.files));
  };

  const shellHint = !chatId
    ? 'Start or continue a chat to run commands'
    : IS_WINDOWS
      ? 'Runs in cmd.exe in the repo folder. Nothing is sent to Claude.'
      : 'Runs in the repo folder, like your terminal. Nothing is sent to Claude.';
  // The phone shows only errors under the box: the hints cost a line of messages.
  const line = mobile
    ? (note ?? (sending ? 'Sending...' : null))
    : (note ?? (sending ? 'Sending...' : shellMode ? shellHint : hint));

  // The round button: Stop while Claude works and there is nothing to queue, otherwise Send (Queue while busy).
  const stopMode = busy && !ended && !canSend && Boolean(onInterrupt) && !shellMode;
  const sendLabel = shellMode ? 'Run command' : busy && !ended ? 'Queue' : 'Send';

  return (
    <div
      className="flex flex-col gap-1"
      data-composer=""
      onDragOver={(e) => {
        if (!off && allowImages && hasFiles(e)) {
          e.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={onDrop}
    >
      <div
        className={cn(
          'relative flex flex-col gap-1.5 border bg-card p-2.5 shadow-lg transition-shadow',
          attached ? 'rounded-b-2xl rounded-t-none border-t-0' : 'rounded-2xl',
          dragging && 'border-ring ring-3 ring-ring/50',
        )}
      >
        <AttachmentStrip
          items={images}
          disabled={off}
          onRemove={(id) => setImages((prev) => prev.filter((i) => i.id !== id))}
        />
        {slashOpen && (
          <SlashMenu
            items={matches}
            index={at}
            loading={slash.loading}
            error={slash.error}
            onPick={complete}
            onHover={setIndex}
          />
        )}
        <Textarea
          ref={field}
          value={text}
          onChange={(e) => change(e.target.value)}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          disabled={disabled}
          readOnly={sending}
          placeholder={
            shellMode
              ? 'Shell command'
              : busy && !ended
                ? 'Type the next message; it is sent when Claude is done'
                : (placeholder ?? 'Ask Claude to work on something')
          }
          rows={mobile ? 1 : 2}
          className={cn(
            'min-h-0 resize-none border-0 bg-transparent px-1.5 py-1 shadow-none focus-visible:ring-0 dark:bg-transparent',
            mobile
              ? 'field-sizing-fixed min-h-11 py-2.5 text-base'
              : // Grows line by line up to 40% of the window, then scrolls inside; the button row below never moves.
                'max-h-[40vh] overflow-y-auto break-words [overflow-wrap:anywhere]',
            shellMode && 'font-mono',
          )}
          aria-label="Message"
        />
        <div className="flex items-center gap-1.5">
          {mobile ? (
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-11 shrink-0 rounded-full border"
              aria-label="Chat settings"
              onClick={() => setControlsOpen(true)}
            >
              <PlusIcon />
            </Button>
          ) : (
            allowImages && (
              <AttachButton
                variant="ghost"
                icon={<PlusIcon />}
                className="size-7 shrink-0 rounded-full border"
                disabled={off || images.length >= MAX_IMAGES}
                onFiles={(f) => void addFiles(f)}
              />
            )
          )}
          {!mobile && (
            <ChatControls
              chatId={chatId}
              ended={ended}
              busy={busy}
              disabled={disabled}
              onCompact={() => void compact()}
              cycleRef={cycleRef}
            />
          )}
          {mobile && <span className="flex-1" />}
          {stopMode ? (
            <Button
              type="button"
              size="icon"
              className={cn('shrink-0 rounded-full', mobile ? 'size-11' : 'size-8')}
              aria-label={interrupting ? 'Stopping' : 'Stop'}
              title="Stop (Esc)"
              disabled={interrupting}
              onClick={() => onInterrupt?.()}
            >
              <SquareIcon className="fill-current" />
            </Button>
          ) : (
            <Button
              type="button"
              size="icon"
              data-send=""
              className={cn('shrink-0 rounded-full', mobile ? 'size-11' : 'size-8')}
              onClick={() => void send()}
              disabled={off || !canSend}
              aria-label={sendLabel}
              title={sendLabel}
            >
              <ArrowUpIcon />
            </Button>
          )}
        </div>
      </div>
      {mobile && (
        <Sheet open={controlsOpen} onOpenChange={setControlsOpen}>
          <SheetContent
            side="bottom"
            className="max-h-[88svh] gap-0 overflow-y-auto p-4 pb-[max(1rem,env(safe-area-inset-bottom))]"
          >
            <SheetHeader className="p-0 pb-3 pr-10">
              <SheetTitle>Chat settings</SheetTitle>
              <SheetDescription className="sr-only">
                Attach images, and the model, effort, permission mode and context for this chat.
              </SheetDescription>
            </SheetHeader>
            {allowImages && (
              <AttachButton
                label={
                  images.length >= MAX_IMAGES
                    ? `Attach images (limit of ${MAX_IMAGES} reached)`
                    : 'Attach images'
                }
                className="mb-3 h-11 w-full justify-start"
                disabled={off || images.length >= MAX_IMAGES}
                onFiles={(f) => {
                  setControlsOpen(false);
                  void addFiles(f);
                }}
              />
            )}
            <ChatControls
              stacked
              chatId={chatId}
              ended={ended}
              busy={busy}
              disabled={disabled}
              onCompact={() => {
                setControlsOpen(false);
                void compact();
              }}
              cycleRef={cycleRef}
            />
          </SheetContent>
        </Sheet>
      )}
      {line && (
        <p
          className={cn('px-2 text-xs', note ? 'text-destructive' : 'text-muted-foreground')}
          role={note ? 'alert' : undefined}
        >
          {line}
        </p>
      )}
    </div>
  );
}
