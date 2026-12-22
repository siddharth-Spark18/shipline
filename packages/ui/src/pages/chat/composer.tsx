import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type ComponentProps,
  type DragEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { cn } from '@/lib/cn';
import { ArrowUpIcon, PlusIcon, SquareIcon } from 'lucide-react';
import { IconButton } from '@/components/icon-button';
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
import type { ChatCommand, ImageData, PickedControls, UploadedFile } from '@/lib/types';
import {
  ALLOWED_TYPES,
  AttachButton,
  AttachmentStrip,
  MAX_IMAGES,
  readImages,
  useFileDrafts,
  type Attachment,
} from '@/pages/chat/attachments';
import { ChatControls, useControlsNote } from '@/pages/chat/chat-controls';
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

/**
 * The new-chat message typed so far, shared by the screens that start a chat (a project's and "No folder"), so switching the
 * folder chip does not lose it. Kept in memory only; cleared once the message is sent.
 */
let newChatDraft = '';

/** Forgets the shared draft (a message was sent from outside the box, e.g. by a retry). */
export const clearNewChatDraft = () => {
  newChatDraft = '';
};

/** What a send carries besides the text and images: uploaded files (their ids), the New chat screen's picks, `inCheckout`. */
export interface SendExtra {
  files?: string[];
  controls?: PickedControls;
  inCheckout?: boolean;
}

const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer.types).includes('Files');

/** The message field's classes inside the shell: no border, no fill (the shell is the card). */
export const COMPOSER_FIELD_CLASS =
  'min-h-0 resize-none border-0 bg-transparent px-1.5 py-1 shadow-none focus-visible:ring-0 dark:bg-transparent';

/**
 * The one composer look, shared by the chat's box and Live review's: a rounded card with the message field on top (`top` holds
 * what sits over it inside the card: attachments, the command menu) and, under it, one row: `leading` (the + button), `chips`
 * (the controls; a generic slot) and `action` (the round send or stop button). `attached` joins a prompt card's bottom edge
 * (square top corners); `dragging` shows the drop highlight.
 */
export function ComposerShell({
  top,
  field,
  leading,
  chips,
  action,
  attached = false,
  dragging = false,
  className,
}: {
  top?: ReactNode;
  field: ReactNode;
  leading?: ReactNode;
  chips?: ReactNode;
  action?: ReactNode;
  attached?: boolean;
  dragging?: boolean;
  className?: string;
}) {
  return (
    <div
      className={cn(
        'relative flex flex-col gap-1.5 border bg-card p-2.5 shadow-lg transition-shadow',
        attached ? 'rounded-b-2xl rounded-t-none border-t-0' : 'rounded-2xl',
        dragging && 'border-ring ring-2 ring-ring/40',
        className,
      )}
    >
      {top}
      {field}
      <div className="flex items-center gap-1.5">
        {leading}
        {chips}
        {action}
      </div>
    </div>
  );
}

/** The round send button of the composer look (an arrow up); `mobile` makes it a touch target. */
export function SendButton({
  label,
  mobile = false,
  className,
  ...props
}: Omit<ComponentProps<typeof Button>, 'children' | 'size' | 'variant'> & {
  label: string;
  mobile?: boolean;
}) {
  return (
    <Button
      type="button"
      size="icon"
      className={cn('shrink-0 rounded-full', mobile ? 'size-11' : 'size-8', className)}
      aria-label={label}
      title={label}
      {...props}
    >
      <ArrowUpIcon />
    </Button>
  );
}

/**
 * The floating composer: one rounded card with the message box on top and, under it, the + button (attach files), the
 * permission mode and model chips, the context ring and one round button: Send, or Stop (it interrupts the turn) while
 * Claude works and nothing is typed. Enter sends, Shift+Enter adds a line. A leading `/` opens the command menu, a
 * leading `!` runs a shell command in the chat's repo. Files come from paste, drop or +: images (PNG, JPEG, GIF, WebP) travel
 * in the message, every other file Claude can read (PDF, notebook, text and code) is uploaded at once; Send waits for the uploads.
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
 * `above` and `below`: slots over and under the card (the new-chat screen's chip row is `below`). `sharedDraft` keeps the typed text in memory across the
 * new-chat screens. `hideControls` leaves out the model, effort and mode chips (no project to hold them).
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
  hideMode = false,
  above,
  below,
  controls,
  sharedDraft = false,
  hideControls = false,
  prepareUpload,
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
  /** Puts this text (and the files it carried) in the box (an edit of the queued message); a new `nonce` puts it again. `append` keeps what is typed. */
  fill?: { text: string; nonce: number; append?: boolean; files?: UploadedFile[] };
  /** A new value moves focus into the box without touching its text ("Not yet" on the plan approval). */
  focusNonce?: number;
  /** A prompt card is attached to the top edge. */
  attached?: boolean;
  /** Leaves out the permission mode picker. */
  hideMode?: boolean;
  /** Shown above the message box. */
  above?: ReactNode;
  /** Shown under the message box (the New chat screen's chip row: the folder, changes and Jira chips). */
  below?: ReactNode;
  /** Replaces the mode / model / effort chips inside the box (the No folder screen's own Model chip). */
  controls?: ReactNode;
  /** The typed text outlives this screen: the new-chat screens share one draft. */
  sharedDraft?: boolean;
  /** Leaves out the model, effort, mode and context controls. */
  hideControls?: boolean;
  /** Before an upload, for a screen with no chat yet (No folder): makes the chat and answers its project id. */
  prepareUpload?: () => Promise<string | undefined>;
  /** An interrupt request is in flight. */
  interrupting?: boolean;
  /** Stops the running turn (the round button while Claude works and nothing is typed). */
  onInterrupt?: () => void;
  onSend: (text: string, images: ImageData[], extra?: SendExtra) => Promise<boolean>;
  onShellError?: (e: unknown) => void;
}) {
  const [text, setText] = useState(() => (sharedDraft ? newChatDraft : ''));
  const [images, setImages] = useState<Attachment[]>([]);
  const [note, setNote] = useState<string | null>(null);
  const drafts = useFileDrafts(setNote, prepareUpload);
  // The New chat screen's pickers (model, effort, mode): kept here until the first message, which sends them.
  const [draft, setDraft] = useState<PickedControls>({});
  const startNote = useControlsNote(chatId, ended);
  const [sending, setSending] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [index, setIndex] = useState(0);
  const off = disabled || sending;
  const mobile = useIsMobile();
  const [controlsOpen, setControlsOpen] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const cycleRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (sharedDraft) newChatDraft = text;
  }, [sharedDraft, text]);

  const nonce = fill?.nonce;
  useEffect(() => {
    if (!fill || nonce === undefined) return;
    setText((prev) =>
      fill.append && prev.trim() ? `${prev.replace(/\s+$/, '')}\n\n${fill.text}` : fill.text,
    );
    if (fill.files && fill.files.length > 0) drafts.addUploaded(fill.files);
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

  const hasContent = text.trim() !== '' || images.length > 0 || drafts.files.length > 0;
  // Send waits while an upload is in flight, and while a failed one is still there (retry or remove it).
  const canSend = shellMode ? Boolean(chatId) && shellCommand !== '' : hasContent && drafts.ready;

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
    if ((!value && images.length === 0 && drafts.files.length === 0) || !drafts.ready) return;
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
      const extra: SendExtra = {};
      if (drafts.ids.length > 0) extra.files = drafts.ids;
      if (!chatId && Object.keys(draft).length > 0) extra.controls = draft;
      if (
        await onSend(
          value,
          images.map(({ media_type, data }) => ({ media_type, data })),
          extra,
        )
      ) {
        // This screen may already be gone (the chat opened): the draft is cleared here, not only by the effect.
        if (sharedDraft) newChatDraft = '';
        setText('');
        setImages([]);
        drafts.clear();
        setDraft({});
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

  const addFiles = async (picked: File[]) => {
    if (off || !allowImages || picked.length === 0) return;
    // The four image types travel in the message; every other file is uploaded.
    const pics = picked.filter((f) => ALLOWED_TYPES.includes(f.type));
    const others = picked.filter((f) => !ALLOWED_TYPES.includes(f.type));
    const fileError = drafts.add(others);
    const { added, error } =
      pics.length > 0 ? await readImages(pics, images.length) : { added: [], error: null };
    if (added.length > 0) setImages((prev) => [...prev, ...added].slice(0, MAX_IMAGES));
    setNote([error, fileError].filter(Boolean).join(' ') || null);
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
      {above}
      {startNote && Object.keys(draft).length === 0 && (
        <p className="px-2 text-xs text-muted-foreground">{startNote}</p>
      )}
      <ComposerShell
        attached={attached}
        dragging={dragging}
        top={
          <>
            <AttachmentStrip
              items={images}
              files={drafts.files}
              disabled={off}
              onRemove={(id) => setImages((prev) => prev.filter((i) => i.id !== id))}
              onRemoveFile={drafts.remove}
              onRetryFile={drafts.retry}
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
          </>
        }
        field={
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
              COMPOSER_FIELD_CLASS,
              mobile
                ? 'field-sizing-fixed min-h-11 py-2.5 text-base'
                : // Grows line by line up to 40% of the window, then scrolls inside; the button row below never moves.
                  'max-h-[40vh] overflow-y-auto break-words [overflow-wrap:anywhere]',
              shellMode && 'font-mono',
            )}
            aria-label="Message"
          />
        }
        leading={
          mobile ? (
            <IconButton
              variant="ghost"
              size="icon"
              className="size-11 shrink-0 rounded-full border"
              label="Chat settings"
              icon={<PlusIcon />}
              onClick={() => setControlsOpen(true)}
            />
          ) : (
            allowImages && (
              <AttachButton
                variant="ghost"
                icon={<PlusIcon />}
                className="size-7 shrink-0 rounded-full border"
                disabled={off}
                onFiles={(f) => void addFiles(f)}
              />
            )
          )
        }
        chips={
          controls ? (
            <>
              {controls}
              <span className="flex-1" />
            </>
          ) : mobile || hideControls ? (
            <span className="flex-1" />
          ) : (
            <ChatControls
              chatId={chatId}
              ended={ended}
              busy={busy}
              disabled={disabled}
              onCompact={() => void compact()}
              hideMode={hideMode}
              cycleRef={cycleRef}
              draft={draft}
              onDraft={(patch) => setDraft((d) => ({ ...d, ...patch }))}
            />
          )
        }
        action={
          stopMode ? (
            <IconButton
              variant="default"
              size="icon"
              className={cn('shrink-0 rounded-full', mobile ? 'size-11' : 'size-8')}
              label={interrupting ? 'Stopping' : 'Stop'}
              shortcut={<span className="ml-1 text-background/70">Esc</span>}
              icon={<SquareIcon className="fill-current" />}
              disabled={interrupting}
              onClick={() => onInterrupt?.()}
            />
          ) : (
            <SendButton
              mobile={mobile}
              data-send=""
              label={sendLabel}
              onClick={() => void send()}
              disabled={off || !canSend}
            />
          )
        }
      />
      {below}
      {mobile && (
        <Sheet open={controlsOpen} onOpenChange={setControlsOpen}>
          <SheetContent
            side="bottom"
            className="max-h-[88svh] gap-0 overflow-y-auto p-4 pb-[max(1rem,env(safe-area-inset-bottom))]"
          >
            <SheetHeader className="p-0 pb-3 pr-10">
              <SheetTitle>Chat settings</SheetTitle>
              <SheetDescription className="sr-only">
                Attach files, and the model, effort, permission mode and context for this chat.
              </SheetDescription>
            </SheetHeader>
            {allowImages && (
              <AttachButton
                label="Attach files"
                className="mb-3 h-11 w-full justify-start"
                disabled={off}
                onFiles={(f) => {
                  setControlsOpen(false);
                  void addFiles(f);
                }}
              />
            )}
            {!hideControls && (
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
                hideMode={hideMode}
                cycleRef={cycleRef}
                draft={draft}
                onDraft={(patch) => setDraft((d) => ({ ...d, ...patch }))}
              />
            )}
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
