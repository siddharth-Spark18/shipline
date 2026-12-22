// The background commands of a chat (Bash calls Claude ran with run_in_background, or that were moved to the background),
// read from the chat's own Claude session file, read-only. Shipline's stored history drops the flag, so this module reads
// <claude projects dir>/<project>/<sessionId>.jsonl itself (located as transcript.mjs does) and caches the parse by the
// file's size and mtime.
//
// Captured on Claude Code 2.1.351 (see test/fixtures/sessions/background-bash.jsonl; the format is Claude Code's, not a
// public contract, so everything is parsed tolerantly):
//   assistant line: tool_use { name: 'Bash', id, input: { command, description?, run_in_background: true } }
//   user line:      tool_result { tool_use_id, content: 'Command running in background with ID: <taskId>. Output is being
//                   written to: <file>.output. You will be notified when it completes. ...' }, and on the line itself
//                   toolUseResult { backgroundTaskId, backgroundOutputPath }
//   the end:        an `attachment` line { type: 'queued_command', prompt: '<task-notification>...' } (and a
//                   `queue-operation` line with the same text as `content`); older versions may write the same text as a user
//                   message. The notification holds <task-id>, <tool-use-id>, <output-file>, <status>
//                   (completed | failed | ...) and <summary> ('Background command "x" completed (exit code 0)' /
//                   'failed with exit code 3').
//   the output file: the command's output, then a blank line and '[exited with code N]' once it ends.
// Node 20+, no dependencies.
import { closeSync, existsSync, openSync, readSync, realpathSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { toolResultText } from './stream.mjs';
import { fileLines, findTranscript } from './transcript.mjs';

export const OUTPUT_TAIL = 256 * 1024; // the most output sent per request
export const TASK_ID = /^[A-Za-z0-9_-]{1,80}$/;
const CACHE_MAX = 200;
const RELOAD_MS = 2000; // the re-read tick while a task of an open chat runs
const COALESCE_MS = 250;

const isRec = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const asStr = (v) => (typeof v === 'string' ? v : undefined);

function parseLine(line) {
  if (!line.trim()) return null;
  try {
    const v = JSON.parse(line);
    return isRec(v) ? v : null;
  } catch {
    return null; // a malformed line is skipped
  }
}

const atOf = (d) => {
  const t = asStr(d.timestamp);
  return t && !Number.isNaN(Date.parse(t)) ? t : undefined;
};

const tag = (text, name) => {
  const m = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text);
  return m ? m[1].trim() : undefined;
};

// 'completed' | 'failed' | 'killed' | 'unknown' from a notification's <status>.
function endState(status) {
  const s = (status ?? '').toLowerCase();
  if (s === 'completed' || s === 'complete' || s === 'success') return 'completed';
  if (s === 'failed' || s === 'error') return 'failed';
  if (s === 'killed' || s === 'stopped' || s === 'cancelled' || s === 'canceled') return 'killed';
  return 'unknown';
}

// Every <task-notification> text of one session line (an attachment, or a user message).
function notificationTexts(d) {
  const out = [];
  const add = (v) => {
    if (typeof v === 'string' && v.includes('<task-notification>')) out.push(v);
  };
  if (d.type === 'attachment' && isRec(d.attachment)) add(d.attachment.prompt);
  else if (d.type === 'user' && isRec(d.message)) {
    const c = d.message.content;
    if (typeof c === 'string') add(c);
    else if (Array.isArray(c)) for (const b of c) if (isRec(b) && b.type === 'text') add(b.text);
  }
  return out;
}

function parseNotification(text, at) {
  const taskId = tag(text, 'task-id');
  if (!taskId) return null;
  const summary = tag(text, 'summary');
  const exit = summary ? /exit code (-?\d+)/i.exec(summary) : null;
  return {
    taskId,
    state: endState(tag(text, 'status')),
    summary: summary ?? null,
    exitCode: exit ? Number(exit[1]) : null,
    endedAt: at ?? null,
    outputFile: tag(text, 'output-file') ?? null,
  };
}

const scans = new Map(); // file -> { sig, tasks }

// The tasks of a session file, oldest first (state 'running' until a notification ends them).
function scanFile(file) {
  let st;
  try {
    st = statSync(file);
  } catch {
    return null;
  }
  const sig = `${st.size}:${st.mtimeMs}`;
  const hit = scans.get(file);
  if (hit && hit.sig === sig) return hit.tasks;
  const calls = new Map(); // tool_use id -> { command, description, startedAt, background }
  const tasks = new Map(); // taskId -> task
  const ends = new Map(); // taskId -> notification (may come before the task's result is read)
  try {
    for (const line of fileLines(file)) {
      const d = parseLine(line);
      if (!d) continue;
      const at = atOf(d);
      for (const text of notificationTexts(d)) {
        const n = parseNotification(text, at);
        if (n) ends.set(n.taskId, n);
      }
      const content = isRec(d.message) ? d.message.content : undefined;
      if (!Array.isArray(content)) continue;
      for (const b of content) {
        if (!isRec(b)) continue;
        if (d.type === 'assistant' && b.type === 'tool_use' && b.name === 'Bash' && asStr(b.id)) {
          const input = isRec(b.input) ? b.input : {};
          calls.set(b.id, {
            command: asStr(input.command) ?? '',
            description: asStr(input.description) ?? '',
            startedAt: at ?? null,
            background: input.run_in_background === true,
          });
        } else if (d.type === 'user' && b.type === 'tool_result' && asStr(b.tool_use_id)) {
          const call = calls.get(b.tool_use_id);
          if (!call) continue;
          const text = toolResultText(b);
          const tur = isRec(d.toolUseResult) ? d.toolUseResult : {};
          let taskId = asStr(tur.backgroundTaskId);
          let outputFile = asStr(tur.backgroundOutputPath);
          if (!taskId) {
            const m = /background with ID: ([A-Za-z0-9_-]+)/i.exec(text);
            if (m) taskId = m[1];
          }
          if (!outputFile) {
            const m = /written to: (\S+?\.output)/.exec(text);
            if (m) outputFile = m[1];
          }
          if (!taskId || !TASK_ID.test(taskId)) continue;
          tasks.set(taskId, {
            taskId,
            toolUseId: b.tool_use_id,
            command: call.command,
            description: call.description,
            startedAt: call.startedAt,
            outputFile: outputFile ?? null,
            state: 'running',
            exitCode: null,
            endedAt: null,
            summary: null,
          });
        }
      }
    }
  } catch {
    return null;
  }
  for (const [taskId, n] of ends) {
    const t = tasks.get(taskId);
    if (!t) continue;
    t.state = n.state;
    t.exitCode = n.exitCode;
    t.endedAt = n.endedAt;
    t.summary = n.summary;
    t.outputFile ??= n.outputFile;
  }
  const list = [...tasks.values()];
  if (scans.size >= CACHE_MAX) scans.delete(scans.keys().next().value);
  scans.set(file, { sig, tasks: list });
  return list;
}

// [{ taskId, toolUseId, command, description, startedAt, outputFile, state, exitCode, endedAt, summary }], newest first.
// `processAlive`: the chat's claude process runs; a task with no end notification after it is gone is 'unknown'.
// [] when the session has no transcript.
export function listBackgroundTasks(root, sessionId, { processAlive = false } = {}) {
  const file = findTranscript(root, sessionId);
  if (!file) return [];
  const tasks = scanFile(file);
  if (!tasks) return [];
  return tasks
    .map((t) => (t.state === 'running' && !processAlive ? { ...t, state: 'unknown' } : { ...t }))
    .reverse();
}

// ---------- the output ----------

const realOrNull = (p) => {
  try {
    return realpathSync(p);
  } catch {
    return null;
  }
};

const within = (child, parent) => {
  const rel = path.relative(parent, child);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
};

// The temp folders an output file may sit in: os.tmpdir() and /tmp, symlinks resolved (/private/tmp on macOS).
function tempRoots() {
  const roots = new Set();
  for (const p of [os.tmpdir(), '/tmp']) {
    const r = realOrNull(p);
    if (r) roots.add(r);
  }
  return [...roots];
}

// The output path rule: its real path ends in .output, sits in a folder named `tasks` and is inside a temp folder.
// Returns { real } (the file exists), { missing: true } (a path that passes the rule lexically but is gone) or null
// (refused). A file that is gone is judged by its real parent folder.
export function checkOutputPath(file) {
  if (typeof file !== 'string' || !file || file.includes('\0') || !path.isAbsolute(file))
    return null;
  const roots = tempRoots();
  const ok = (p) =>
    p.endsWith('.output') &&
    path.basename(path.dirname(p)) === 'tasks' &&
    roots.some((r) => within(p, r));
  const real = realOrNull(file);
  if (real) return ok(real) ? { real } : null;
  const parent = realOrNull(path.dirname(file));
  const lexical = parent ? path.join(parent, path.basename(file)) : path.resolve(file);
  return ok(lexical) ? { missing: true } : null;
}

// { text, size, from, truncated, missing } for a task's output: the bytes from max(since, size - 256 KB) to the end.
// Returns null when the output path is refused (the route answers 403 not-a-task-output).
export function readTaskOutput(task, { since = 0 } = {}) {
  const checked = checkOutputPath(task.outputFile);
  if (!checked) return null;
  if (checked.missing) return { text: '', size: 0, from: 0, truncated: false, missing: true };
  let size;
  try {
    size = statSync(checked.real).size;
  } catch {
    return { text: '', size: 0, from: 0, truncated: false, missing: true };
  }
  const floor = Math.max(0, size - OUTPUT_TAIL);
  const want = Number.isFinite(since) && since > 0 ? Math.floor(since) : 0;
  if (want >= size) return { text: '', size, from: size, truncated: false, missing: false };
  const from = Math.max(want, floor);
  const length = size - from;
  const buf = Buffer.alloc(length);
  let fd;
  try {
    fd = openSync(checked.real, 'r');
    let got = 0;
    while (got < length) {
      const n = readSync(fd, buf, got, length - got, from + got);
      if (n === 0) break;
      got += n;
    }
  } catch {
    return { text: '', size, from, truncated: false, missing: !existsSync(checked.real) };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  return {
    text: buf.toString('utf8'),
    size,
    from,
    truncated: from > want,
    missing: false,
  };
}

// ---------- the live loop ----------

// Keeps the open chats' background lists fresh. `send({ chatId, tasks })` puts them on the live-events channel as
// `background`; `open()` says whether a client is connected; `alive(chatId)` whether the chat's claude process runs.
// `activity(chatId)` re-reads (chat events about a background call call it) and keeps re-reading every 2 s while a
// task runs and a client is connected. It sends only when the list changed.
export function createBackgroundTasks({ root, send, open = () => true, alive = () => false }) {
  const loops = new Map(); // chatId -> { timer, soon, lastRun }
  const sigs = new Map(); // chatId -> the list last sent
  let closed = false;

  const read = (chatId) => listBackgroundTasks(root, chatId, { processAlive: alive(chatId) });

  function run(chatId, l) {
    l.lastRun = Date.now();
    clearTimeout(l.timer);
    l.timer = null;
    let tasks;
    try {
      tasks = read(chatId);
    } catch {
      tasks = [];
    }
    const sig = JSON.stringify(tasks);
    if (sig !== sigs.get(chatId)) {
      sigs.set(chatId, sig);
      send({ chatId, tasks });
    }
    if (closed || !open() || !tasks.some((t) => t.state === 'running')) {
      loops.delete(chatId);
      clearTimeout(l.soon);
      return;
    }
    l.timer = setTimeout(() => run(chatId, l), RELOAD_MS);
    l.timer.unref();
  }

  return {
    list: (chatId) => read(chatId),
    // The task of this chat with that id (from the chat's own session file only), or null.
    find: (chatId, taskId) => read(chatId).find((t) => t.taskId === taskId) ?? null,

    activity(chatId) {
      if (closed) return;
      let l = loops.get(chatId);
      if (!l) {
        l = { timer: null, soon: null, lastRun: 0 };
        loops.set(chatId, l);
      }
      const wait = l.lastRun + COALESCE_MS - Date.now();
      if (wait <= 0) return run(chatId, l);
      if (l.soon) return;
      l.soon = setTimeout(() => {
        l.soon = null;
        if (loops.get(chatId) === l) run(chatId, l);
      }, wait);
      l.soon.unref();
    },

    close() {
      closed = true;
      for (const l of loops.values()) {
        clearTimeout(l.timer);
        clearTimeout(l.soon);
      }
      loops.clear();
    },
  };
}
