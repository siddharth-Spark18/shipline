import { useRef, useState, type ChangeEvent, type ReactNode } from 'react';
import {
  FileIcon,
  FileTextIcon,
  FileCodeIcon,
  Loader2Icon,
  NotebookIcon,
  PaperclipIcon,
  XIcon,
} from 'lucide-react';
import { cn } from '@/lib/cn';
import { IconButton } from '@/components/icon-button';
import { Button } from '@/components/ui/button';
import { ApiError, api } from '@/lib/api';
import type { FileKind, ImageData, UploadedFile } from '@/lib/types';

/** The image types that travel inside the message; every other file is uploaded. */
export const ALLOWED_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_IMAGES = 5;
export const IMAGE_RULE = 'Only PNG, JPEG, GIF or WebP up to 5 MB, 5 per message';
/** Files other than images: up to 20 MB each and 10 per message. */
export const MAX_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_FILES = 10;

/** An image attached to the message being written. */
export interface Attachment extends ImageData {
  id: string;
  name: string;
}

export const imageSrc = (img: ImageData) => `data:${img.media_type};base64,${img.data}`;

const mb = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

/** "48 KB" or "1.2 MB": the same wording the server writes in the message's list of files. */
export function formatFileSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return mb(bytes);
}

/** The icon of a file: a PDF, a notebook, or text and code (the kind comes from the server once it has seen the file). */
function iconFor(name: string, kind?: FileKind) {
  const ext = name.toLowerCase().split('.').pop();
  if (kind === 'pdf' || ext === 'pdf') return FileTextIcon;
  if (kind === 'notebook' || ext === 'ipynb') return NotebookIcon;
  return kind === 'text' ? FileCodeIcon : FileIcon;
}

/** A file's chip in a sent message: its icon, name and size. A button (the app opens it) or a link (download). */
export function FileChip({
  name,
  size,
  href,
  onOpen,
}: {
  name: string;
  size?: string;
  /** A download link (a phone or the browser). */
  href?: string;
  /** Opens the file in its app (the desktop app). */
  onOpen?: () => void;
}) {
  const Icon = iconFor(name);
  const body = (
    <>
      <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0 truncate">{name}</span>
      {size && <span className="shrink-0 text-xs text-muted-foreground">{size}</span>}
    </>
  );
  const cls =
    'flex max-w-64 items-center gap-2 rounded-lg border bg-card px-2.5 py-1.5 text-sm text-foreground outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-11';
  return onOpen ? (
    <button type="button" className={cls} onClick={onOpen} title={`Open ${name}`}>
      {body}
    </button>
  ) : (
    <a className={cls} href={href} download={name} title={`Download ${name}`}>
      {body}
    </a>
  );
}

/** A file being attached to the message being written. */
export interface DraftFile {
  id: string;
  name: string;
  size: number;
  kind?: FileKind;
  /** The server's id once the upload finished (what the send passes in `files`). */
  uploadId?: string;
  status: 'uploading' | 'done' | 'error';
  /** Kept while the upload can still be retried. */
  file?: File;
}

let fileSeq = 0;

/**
 * The files of the message being written: each is uploaded as soon as it is added, and the send passes the finished ones'
 * ids. A refused file (not readable, too large, the server's waiting space full) drops out with a note; a failed upload keeps
 * a red chip with Retry. `onNote` gets the message to show under the box.
 */
export function useFileDrafts(
  onNote: (message: string | null) => void,
  /** Runs before each upload, for a screen with no project yet; it answers the project the upload belongs to. */
  prepare?: () => Promise<string | undefined>,
) {
  const [files, setFiles] = useState<DraftFile[]>([]);
  const count = useRef(0);

  const patch = (id: string, next: Partial<DraftFile>) =>
    setFiles((prev) => prev.map((f) => (f.id === id ? { ...f, ...next } : f)));

  const upload = async (draft: DraftFile) => {
    if (!draft.file) return;
    patch(draft.id, { status: 'uploading' });
    try {
      const r = await api.uploadAttachment(draft.file, prepare ? await prepare() : undefined);
      patch(draft.id, {
        status: 'done',
        uploadId: r.id,
        name: r.name,
        size: r.size,
        kind: r.kind,
        file: undefined,
      });
    } catch (e) {
      if (e instanceof ApiError && e.status >= 400 && e.status < 500) {
        // Refused for good (not readable, empty, too large, no room): the chip goes and the note says why.
        count.current--;
        setFiles((prev) => prev.filter((f) => f.id !== draft.id));
        onNote(`${draft.name}: ${e.message}`);
      } else patch(draft.id, { status: 'error' });
    }
  };

  /** Adds files (up to the room left) and starts their uploads. Returns the note for the ones refused here, or null. */
  const add = (picked: File[]): string | null => {
    const refused: string[] = [];
    for (const file of picked) {
      const name = file.name || 'file';
      if (file.size > MAX_FILE_BYTES) refused.push(`${name}: larger than 20 MB`);
      else if (count.current >= MAX_FILES)
        refused.push(`${name}: up to ${MAX_FILES} files per message`);
      else {
        count.current++;
        const draft: DraftFile = {
          id: `file-${Date.now()}-${++fileSeq}`,
          name,
          size: file.size,
          status: 'uploading',
          file,
        };
        setFiles((prev) => [...prev, draft]);
        void upload(draft);
      }
    }
    return refused.length > 0 ? refused.join('. ') : null;
  };

  /** Adds files the server already holds (a queued message taken back into the box). */
  const addUploaded = (items: UploadedFile[]) => {
    count.current += items.length;
    setFiles((prev) => [
      ...prev,
      ...items.map((f): DraftFile => ({
        id: `file-${Date.now()}-${++fileSeq}`,
        name: f.name,
        size: f.size,
        kind: f.kind,
        uploadId: f.id,
        status: 'done',
      })),
    ]);
  };

  return {
    files,
    add,
    addUploaded,
    remove: (id: string) => {
      count.current--;
      setFiles((prev) => prev.filter((f) => f.id !== id));
    },
    retry: (id: string) => {
      const draft = files.find((f) => f.id === id);
      if (draft) void upload(draft);
    },
    clear: () => {
      count.current = 0;
      setFiles([]);
    },
    /** Every file is uploaded: nothing is in flight and nothing failed. */
    ready: files.every((f) => f.status === 'done'),
    /** The ids to send. */
    ids: files.flatMap((f) => (f.status === 'done' && f.uploadId ? [f.uploadId] : [])),
  };
}

function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error('read failed'));
    reader.onload = () => {
      // "data:<type>;base64,<data>": the server wants the data alone.
      const url = typeof reader.result === 'string' ? reader.result : '';
      resolve(url.slice(url.indexOf(',') + 1));
    };
    reader.readAsDataURL(file);
  });
}

let seq = 0;

/**
 * Checks and reads files. Valid ones come back as attachments (up to the room left); the refused
 * ones come back as one message listing them, so nothing is silently dropped.
 */
export async function readImages(
  files: File[],
  alreadyAttached: number,
): Promise<{ added: Attachment[]; error: string | null }> {
  const added: Attachment[] = [];
  const refused: string[] = [];
  let tooMany = 0;
  for (const file of files) {
    const name = file.name || 'image';
    if (file.size > MAX_IMAGE_BYTES) {
      refused.push(`${name} (${mb(file.size)}, over 5 MB)`);
    } else if (alreadyAttached + added.length >= MAX_IMAGES) {
      tooMany++;
    } else {
      try {
        const data = await readBase64(file);
        added.push({ id: `img-${Date.now()}-${++seq}`, name, media_type: file.type, data });
      } catch {
        refused.push(`${name} (could not be read)`);
      }
    }
  }
  if (tooMany > 0) refused.push(`${tooMany} more (5 per message)`);
  return {
    added,
    error: refused.length > 0 ? `Not attached: ${refused.join(', ')}. ${IMAGE_RULE}` : null,
  };
}

/** Paperclip button that opens the file picker. */
export function AttachButton({
  disabled,
  onFiles,
  className,
  label,
  variant = 'outline',
  icon,
}: {
  disabled: boolean;
  onFiles: (files: File[]) => void;
  className?: string;
  variant?: 'outline' | 'ghost';
  /** Replaces the paperclip (the composer's round + button). */
  icon?: ReactNode;
  /** Shows this text next to the icon (the phone's chat options sheet). Icon only when omitted. */
  label?: string;
}) {
  const input = useRef<HTMLInputElement>(null);
  const change = (e: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = ''; // so picking the same file again still fires
    if (files.length > 0) onFiles(files);
  };
  return (
    <>
      <input
        ref={input}
        type="file"
        multiple
        className="hidden"
        onChange={change}
        tabIndex={-1}
        aria-hidden
      />
      {label ? (
        <Button
          type="button"
          variant={variant}
          className={className}
          disabled={disabled}
          onClick={() => input.current?.click()}
        >
          {icon ?? <PaperclipIcon />}
          {label}
        </Button>
      ) : (
        <IconButton
          variant={variant}
          size="icon"
          className={className}
          disabled={disabled}
          onClick={() => input.current?.click()}
          label="Attach files"
          icon={icon ?? <PaperclipIcon />}
        />
      )}
    </>
  );
}

/** Thumbnails of the attached images and chips of the attached files, each with a remove button. */
export function AttachmentStrip({
  items,
  files = [],
  disabled,
  onRemove,
  onRemoveFile,
  onRetryFile,
}: {
  items: Attachment[];
  files?: DraftFile[];
  disabled?: boolean;
  onRemove: (id: string) => void;
  onRemoveFile?: (id: string) => void;
  onRetryFile?: (id: string) => void;
}) {
  if (items.length === 0 && files.length === 0) return null;
  return (
    <ul className="flex flex-wrap gap-2" aria-label="Attachments">
      {files.map((f) => {
        const Icon = iconFor(f.name, f.kind);
        return (
          <li
            key={f.id}
            className={cn(
              'flex max-w-64 items-center gap-2 rounded-lg border bg-muted/40 py-1 pr-1 pl-2.5 text-sm',
              f.status === 'error' && 'border-destructive/60 bg-destructive/5',
            )}
          >
            {f.status === 'uploading' ? (
              <Loader2Icon
                className="size-4 shrink-0 animate-spin text-muted-foreground"
                aria-label="Uploading"
              />
            ) : (
              <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
            )}
            <span className="min-w-0 truncate" title={f.name}>
              {f.name}
            </span>
            {f.status === 'error' ? (
              <Button
                type="button"
                variant="ghost"
                size="xs"
                className="text-destructive"
                onClick={() => onRetryFile?.(f.id)}
              >
                Retry
              </Button>
            ) : (
              <span className="shrink-0 text-xs text-muted-foreground">
                {formatFileSize(f.size)}
              </span>
            )}
            <IconButton
              variant="ghost"
              size="icon-xs"
              disabled={disabled}
              onClick={() => onRemoveFile?.(f.id)}
              label={`Remove ${f.name}`}
              icon={<XIcon />}
            />
          </li>
        );
      })}
      {items.map((img) => (
        <li key={img.id} className="relative">
          <img
            src={imageSrc(img)}
            alt={img.name}
            className="size-16 rounded-md border object-cover"
          />
          <IconButton
            variant="secondary"
            size="icon-xs"
            disabled={disabled}
            onClick={() => onRemove(img.id)}
            label={`Remove ${img.name}`}
            icon={<XIcon />}
            className="absolute -top-1.5 -right-1.5 rounded-full"
          />
        </li>
      ))}
    </ul>
  );
}

/** The two headers the server puts above the list of attached files in a message (attachments.mjs). */
const ATTACHED_HEADERS = [
  'Attached files (read each one with the Read tool):',
  'Attached files (their contents are included above):',
];
const ATTACHED_LINE = /^- (.+) \(([^()]+)\)$/;

/** A file named in a sent message's "Attached files" block. */
export interface AttachedFile {
  /** The path the server saved it at (what the desktop app opens). */
  path: string;
  name: string;
  /** The upload id: the folder the file sits in. */
  uploadId: string;
  /** "1.2 MB", as the server wrote it. */
  size: string;
}

/**
 * Cuts the "Attached files" block off the end of a user message's text and parses it into chips. Each line is read from its
 * end ("- <path> (<size>)"), so a path with spaces or brackets still works. A text without the block, or with a line that
 * doesn't parse, is returned as it is.
 */
export function parseAttached(text: string): { text: string; files: AttachedFile[] } {
  for (const header of ATTACHED_HEADERS) {
    const at = text.lastIndexOf(header);
    if (at < 0 || (at > 0 && text[at - 1] !== '\n')) continue;
    const lines = text
      .slice(at + header.length)
      .split('\n')
      .map((l) => l.replace(/\r$/, ''))
      .filter((l) => l.trim() !== '');
    const files: AttachedFile[] = [];
    for (const line of lines) {
      const m = ATTACHED_LINE.exec(line);
      if (!m) return { text, files: [] };
      const parts = m[1].split(/[\\/]/);
      files.push({
        path: m[1],
        name: parts[parts.length - 1],
        uploadId: parts[parts.length - 2] ?? '',
        size: m[2],
      });
    }
    if (files.length === 0) continue;
    return { text: text.slice(0, at).replace(/\s+$/, ''), files };
  }
  return { text, files: [] };
}
