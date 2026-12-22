// File attachments of chats (any file Claude can read besides the four image types, which travel inside the message):
// content-based classification, the unsent uploads ($SHIPLINE_HOME/attachments/pending/<uploadId>/), the files of a chat
// ($SHIPLINE_HOME/attachments/<chatId>/<uploadId>/), the block of paths added to a message, and the clean-up.
// The folder is outside every repo, so the files are never committed. Node 20+, no dependencies.
import crypto from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { shiplineHome } from '../store.mjs';
import { HttpError } from './http.mjs';
import { log } from './log.mjs';

export const MAX_FILE_BYTES = 20 * 1024 * 1024;
export const MAX_FILES = 10;
export const MAX_PENDING_BYTES = 400 * 1024 * 1024;
const PENDING_TTL_MS = 24 * 60 * 60 * 1000;
const QUEUED_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const NAME_LIMIT = 120;
const SNIFF_BYTES = 8 * 1024;

// The text of the block added to a message. The chat UI looks for the same text (message-list.tsx).
export const ATTACHED_HEADER = 'Attached files (read each one with the Read tool):';
// A chat without a folder can't read by path (Read is denied there): the files travel inside the message.
export const ATTACHED_INLINE_HEADER = 'Attached files (their contents are included above):';

// What a chat without a folder may carry inline, per file and for the whole chat (the contents are sent again on every turn).
export const INLINE_LIMITS = {
  textFile: 400 * 1024,
  textTotal: 600 * 1024,
  pdfFile: 10 * 1024 * 1024,
  pdfTotal: 20 * 1024 * 1024,
  pdfPages: 100,
};
export const INLINE_REFUSAL =
  'Too large for a chat without a folder. Open a folder to attach bigger files.';

const UPLOAD_ID = /^[0-9a-f]{16}$/;
const META_NAME = '.shipline-attachment.json';

export const isUploadId = (v) => typeof v === 'string' && UPLOAD_ID.test(v);

// ---------- paths ----------

export const attachmentsRoot = () => path.join(shiplineHome(), 'attachments');
export const pendingRoot = () => path.join(attachmentsRoot(), 'pending');
const pendingDirOf = (id) => path.join(pendingRoot(), id);
export const chatAttachmentsDir = (chatId) => path.join(attachmentsRoot(), chatId);

// The chat's folder, created when it is missing: passed to claude as --add-dir on every spawn.
export function ensureChatDir(chatId) {
  const dir = chatAttachmentsDir(chatId);
  mkdirSync(dir, { recursive: true });
  return dir;
}

// Removes every file of a chat. Never throws.
export function removeChatFiles(chatId) {
  try {
    rmSync(chatAttachmentsDir(chatId), { recursive: true, force: true });
  } catch (e) {
    log('attachments-remove-failed', { chatId, message: e && e.message });
  }
}

// ---------- names ----------

// The base name only, with `/`, `\`, NUL and control characters replaced by `_`, cut to 120 characters while keeping the
// extension. Never empty, `.` or `..` (those become `file`).
export function safeName(raw) {
  let name = String(raw ?? '');
  name = name.split(/[\\/]/).pop() || '';
  // eslint-disable-next-line no-control-regex
  name = name.replace(/[\u0000-\u001f\u007f]/g, '_').trim();
  if (name.length > NAME_LIMIT) {
    const ext = path.extname(name);
    const keep = ext && ext.length < 20 ? ext : '';
    name = name.slice(0, NAME_LIMIT - keep.length) + keep;
  }
  if (!name || name === '.' || name === '..') return 'file';
  if (name === META_NAME) return `_${name}`;
  return name;
}

// ---------- classification ----------

const startsWith = (buf, bytes) => bytes.every((b, i) => buf[i] === b);

export function isImageBytes(buf) {
  return (
    startsWith(buf, [0x89, 0x50, 0x4e, 0x47]) || // PNG
    startsWith(buf, [0xff, 0xd8, 0xff]) || // JPEG
    startsWith(buf, [0x47, 0x49, 0x46, 0x38]) || // GIF
    (startsWith(buf, [0x52, 0x49, 0x46, 0x46]) && buf.subarray(8, 12).toString('latin1') === 'WEBP')
  );
}

// The index to cut the first `end` bytes at so that no UTF-8 character is split.
function cutToBoundary(buf, end) {
  if (end >= buf.length) return buf.length;
  let i = end;
  while (i > 0 && end - i < 4 && (buf[i] & 0xc0) === 0x80) i--;
  return i;
}

const isUtf16Bom = (buf) =>
  buf.length >= 2 && ((buf[0] === 0xff && buf[1] === 0xfe) || (buf[0] === 0xfe && buf[1] === 0xff));

function isUtf8Text(buf) {
  const head = buf.subarray(0, cutToBoundary(buf, SNIFF_BYTES));
  if (head.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(head);
    return true;
  } catch {
    return false;
  }
}

// The file's text as UTF-8 (a UTF-16 file with a BOM is converted).
export function decodeText(buf) {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe)
    return buf.subarray(2).toString('utf16le');
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff)
    return Buffer.from(buf.subarray(2)).swap16().toString('utf16le');
  return buf.toString('utf8');
}

// What Claude can read, judged by content: -> 'pdf' | 'notebook' | 'text'. Throws HttpError: 400 empty-file, 400 use-image
// (an image belongs in the message), 415 unreadable-file.
export function classify(name, buf) {
  if (!Buffer.isBuffer(buf) || buf.length === 0)
    throw new HttpError(400, 'empty-file', 'This file is empty');
  if (isImageBytes(buf))
    throw new HttpError(
      400,
      'use-image',
      'Images are attached to the message, not uploaded as files',
    );
  if (startsWith(buf, [0x25, 0x50, 0x44, 0x46, 0x2d])) return 'pdf';
  if (/\.ipynb$/i.test(String(name))) {
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(buf);
      JSON.parse(buf.toString('utf8'));
      return 'notebook';
    } catch {
      // Not a notebook: it may still be text.
    }
  }
  if (isUtf16Bom(buf) || isUtf8Text(buf)) return 'text';
  throw new HttpError(415, 'unreadable-file', "Claude can't read this kind of file");
}

// A rough count of a PDF's pages (the API's page limit is what it is for): `/Type /Page` objects, not `/Pages`; the
// objects inside compressed object streams are counted too; with none found, one page per 100 KB (at least 1).
export function countPdfPages(buf) {
  const re = /\/Type\s*\/Page(?![A-Za-z])/g;
  const count = (s) => (s.match(re) || []).length;
  const latin = buf.toString('latin1');
  let n = count(latin);
  if (n === 0 && latin.includes('/ObjStm')) {
    let at = 0;
    for (;;) {
      const s = latin.indexOf('stream', at);
      if (s < 0) break;
      let from = s + 'stream'.length;
      if (latin[from] === '\r') from++;
      if (latin[from] === '\n') from++;
      const e = latin.indexOf('endstream', from);
      if (e < 0) break;
      try {
        n += count(
          zlib
            .inflateSync(buf.subarray(from, e), { maxOutputLength: 32 * 1024 * 1024 })
            .toString('latin1'),
        );
      } catch {
        // Not a deflate stream.
      }
      at = e + 'endstream'.length;
    }
  }
  return n > 0 ? n : Math.max(1, Math.ceil(buf.length / (100 * 1024)));
}

// "1.2 MB" / "48 KB": KB rounded (at least 1), MB with one decimal.
export function formatSize(n) {
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

// The block added at the end of the text written to claude: a blank line, the header, one "- <path> (<size>)" line per file.
export function attachedBlock(files, { inline = false } = {}) {
  const lines = files.map((f) => `- ${f.path} (${formatSize(f.size)})`);
  return `${inline ? ATTACHED_INLINE_HEADER : ATTACHED_HEADER}\n${lines.join('\n')}`;
}

// ---------- pending uploads ----------

function readMeta(dir) {
  try {
    const m = JSON.parse(readFileSync(path.join(dir, META_NAME), 'utf8'));
    return m && typeof m === 'object' ? m : null;
  } catch {
    return null;
  }
}

const writeMeta = (dir, meta) =>
  writeFileSync(path.join(dir, META_NAME), JSON.stringify(meta) + '\n', { mode: 0o600 });

// The unsent uploads' total size.
export function pendingTotal() {
  let total = 0;
  let names = [];
  try {
    names = readdirSync(pendingRoot());
  } catch {
    return 0;
  }
  for (const n of names) {
    const m = readMeta(path.join(pendingRoot(), n));
    if (m && Number.isFinite(m.size)) total += m.size;
  }
  return total;
}

// Saves one upload under a server-made id, for the context it was uploaded to. Checks the pending cap (413 pending-full).
// -> { id, name, size, kind }.
export function savePending({ context, name, buf, kind }) {
  if (pendingTotal() + buf.length > MAX_PENDING_BYTES)
    throw new HttpError(413, 'pending-full', 'Too many unsent files; send or remove some first.');
  const id = crypto.randomBytes(8).toString('hex');
  const safe = safeName(name);
  const dir = pendingDirOf(id);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    writeFileSync(path.join(dir, safe), buf, { mode: 0o600 });
    writeMeta(dir, {
      context,
      name: safe,
      size: buf.length,
      kind,
      ...(kind === 'pdf' ? { pages: countPdfPages(buf) } : {}),
      createdAt: new Date().toISOString(),
    });
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
  return { id, name: safe, size: buf.length, kind };
}

// { id, name, size, kind, pages?, context } of an unsent upload, or null (unknown id, files gone).
export function readPending(id) {
  if (!isUploadId(id)) return null;
  const dir = pendingDirOf(id);
  const m = readMeta(dir);
  if (!m || typeof m.name !== 'string' || !existsSync(path.join(dir, m.name))) return null;
  return {
    id,
    name: m.name,
    size: m.size,
    kind: m.kind,
    pages: m.pages,
    context: m.context,
    queuedAt: m.queuedAt,
  };
}

// What the UI shows of a queued message's files: [{ id, name, size, kind }] (an id that is gone is left out).
export function describePending(ids) {
  return ids
    .map((id) => readPending(id))
    .filter(Boolean)
    .map(({ id, name, size, kind }) => ({ id, name, size, kind }));
}

// A queued message keeps its uploads for a week, not a day.
export function markQueued(ids) {
  for (const id of ids) {
    const dir = pendingDirOf(id);
    const m = readMeta(dir);
    if (!m) continue;
    try {
      writeMeta(dir, { ...m, queuedAt: new Date().toISOString() });
    } catch (e) {
      log('attachments-queue-mark-failed', { id, message: e && e.message });
    }
  }
}

// Removes the unsent uploads that are too old (24 hours; a queued message's, 7 days). Best effort: never throws.
export function cleanupPending(now = Date.now()) {
  let removed = 0;
  let names = [];
  try {
    names = readdirSync(pendingRoot());
  } catch {
    return 0;
  }
  for (const n of names) {
    const dir = path.join(pendingRoot(), n);
    try {
      const m = readMeta(dir);
      const created = m && Date.parse(m.createdAt);
      const born = Number.isFinite(created) ? created : statSync(dir).mtimeMs;
      const queued = m && m.queuedAt ? Date.parse(m.queuedAt) : NaN;
      if (Number.isFinite(queued) && now - queued < QUEUED_TTL_MS) continue;
      if (now - born < PENDING_TTL_MS) continue;
      rmSync(dir, { recursive: true, force: true });
      removed++;
    } catch (e) {
      log('attachments-cleanup-failed', { id: n, message: e && e.message });
    }
  }
  return removed;
}

// ---------- sending ----------

// Checks that every id is an unsent upload written for one of `contexts` (the context itself, and for a worktree chat the
// checkout it was made from). -> the uploads, in order. Throws 400 bad-file.
export function takePending(ids, contexts) {
  if (!Array.isArray(ids)) throw new HttpError(400, 'bad-file', 'files must be a list');
  if (ids.length > MAX_FILES)
    throw new HttpError(400, 'bad-file', `At most ${MAX_FILES} files per message`);
  const seen = new Set();
  return ids.map((id) => {
    if (typeof id !== 'string' || seen.has(id))
      throw new HttpError(400, 'bad-file', 'Not an attached file');
    seen.add(id);
    const p = readPending(id);
    if (!p || !contexts.filter(Boolean).includes(p.context))
      throw new HttpError(400, 'bad-file', 'That file is no longer available; attach it again.');
    return p;
  });
}

// Moves the uploads into the chat's folder: <attachments>/<chatId>/<uploadId>/<name> (rename, else copy and remove).
// -> [{ id, name, size, kind, pages?, path }]. A file already moved (a repeated call) is found where it is.
export function moveToChat(chatId, ids, contexts) {
  const base = ensureChatDir(chatId);
  return takeOrFind(ids, contexts, base).map((p) => {
    const dest = path.join(base, p.id);
    if (p.pending) {
      const from = pendingDirOf(p.id);
      try {
        renameSync(from, dest);
      } catch {
        cpSync(from, dest, { recursive: true });
        rmSync(from, { recursive: true, force: true });
      }
    }
    return {
      id: p.id,
      name: p.name,
      size: p.size,
      kind: p.kind,
      pages: p.pages,
      path: path.join(dest, p.name),
    };
  });
}

function takeOrFind(ids, contexts, base) {
  return ids.map((id) => {
    const p = readPending(id);
    if (p) {
      if (!contexts.filter(Boolean).includes(p.context))
        throw new HttpError(400, 'bad-file', 'That file is no longer available; attach it again.');
      return { ...p, pending: true };
    }
    const m = isUploadId(id) ? readMeta(path.join(base, id)) : null;
    if (m && typeof m.name === 'string' && existsSync(path.join(base, id, m.name)))
      return { id, name: m.name, size: m.size, kind: m.kind, pages: m.pages, pending: false };
    throw new HttpError(400, 'bad-file', 'That file is no longer available; attach it again.');
  });
}

// The documents of a message for a chat without a folder: a PDF as base64, text and notebooks as text (UTF-16 converted).
// `files` are what moveToChat returned.
export function inlineDocuments(files) {
  return files.map((f) => {
    const buf = readFileSync(f.path);
    if (f.kind === 'pdf')
      return {
        type: 'document',
        title: f.name,
        source: { type: 'base64', media_type: 'application/pdf', data: buf.toString('base64') },
      };
    return {
      type: 'document',
      title: f.name,
      source: { type: 'text', media_type: 'text/plain', data: decodeText(buf) },
    };
  });
}

// The per-file limit of a chat without a folder. Throws 413 inline-limit.
export function checkInlineFile({ kind, size }) {
  const over = kind === 'pdf' ? size > INLINE_LIMITS.pdfFile : size > INLINE_LIMITS.textFile;
  if (over) throw new HttpError(413, 'inline-limit', INLINE_REFUSAL);
}

// What a chat without a folder carries once these files are sent: `used` is the sessions.json entry's inline_bytes.
export function inlineTotals(files, used) {
  const u = used && typeof used === 'object' ? used : {};
  const next = {
    text: Number(u.text) || 0,
    pdf: Number(u.pdf) || 0,
    pdfPages: Number(u.pdfPages) || 0,
  };
  for (const f of files) {
    if (f.kind === 'pdf') {
      next.pdf += f.size;
      next.pdfPages += f.pages || 1;
    } else next.text += f.size;
  }
  return next;
}

// The chat-wide limits: this message's files plus what the chat already carries. Throws 413 inline-limit.
export function checkInlineTotals(files, used) {
  for (const f of files) checkInlineFile(f);
  const next = inlineTotals(files, used);
  if (
    next.text > INLINE_LIMITS.textTotal ||
    next.pdf > INLINE_LIMITS.pdfTotal ||
    next.pdfPages > INLINE_LIMITS.pdfPages
  )
    throw new HttpError(413, 'inline-limit', INLINE_REFUSAL);
  return next;
}

// ---------- serving ----------

const CONTENT_TYPES = { pdf: 'application/pdf', notebook: 'application/json' };

// The file <chatId>/<uploadId>/<name> for download: { file, name, type }, or null when it isn't there or is not inside the
// chat's folder (realpath, so a symlink out is refused too).
export function resolveChatFile(chatId, uploadId, name) {
  if (!isUploadId(uploadId) || typeof name !== 'string' || !name || name === META_NAME) return null;
  if (/[\\/\u0000]/.test(name)) return null;
  try {
    const base = realpathSync(chatAttachmentsDir(chatId));
    const file = realpathSync(path.join(base, uploadId, name));
    const inside = path.relative(base, file);
    if (inside.startsWith('..') || path.isAbsolute(inside) || !statSync(file).isFile()) return null;
    const m = readMeta(path.join(base, uploadId));
    return {
      file,
      name,
      type: (m && CONTENT_TYPES[m.kind]) || 'text/plain; charset=utf-8',
    };
  } catch {
    return null;
  }
}
