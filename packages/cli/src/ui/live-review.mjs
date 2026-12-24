// The Live review: a conversation with Claude about what happened in one task, or in one chat that has no task. Each question
// starts a read-only `claude -p` run that resumes the review's own Claude session, reads the transcripts, the subagent
// transcripts, the task folder and the code (Read, Grep and Glob only, inside the directories it is given) and streams its
// answer over SSE as `live-review` events. Nothing runs unless the developer asks. One review per target, kept in
// $SHIPLINE_HOME/live-review/<key>.json; the conversation itself is the review session's own JSONL, which Claude Code writes
// (never in a registered repo, so the usage index never counts it). Before every question it writes one readable transcript of
// the target (all its sessions and subagent runs in time order, with the step markers) to transcripts/<key>/transcript.md (its own folder, the only transcripts folder the reviewer is given) for the reviewer to read first. Server-wide, created next to createUsage in projects.mjs.
// Node 20+, no dependencies.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import {
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { findAnyProject } from './find-project.mjs';
import { shiplineHome, tasksDir } from '../store.mjs';
import { killProcessTree } from './chat.mjs';
import { createChatLog, createFolder, taskNotificationText } from './chat-log.mjs';
import { REVIEW_MODELS, findClaude, reviewArgs, startSpec } from './claude.mjs';
import { HttpError } from './http.mjs';
import { log } from './log.mjs';
import { listChats, pidAlive, readLock } from './sessions.mjs';
import { isResult, parseLine, toolResultText, userMessage } from './stream.mjs';
import { readTask } from './tasks.mjs';
import {
  fileLines,
  findTranscript,
  readEntries,
  summarize,
  transcriptSignature,
} from './transcript.mjs';
import { agentName } from './agent-names.mjs';
import { stopKindOf, stopWord } from './tool-stops.mjs';
import { knownProjects, listRepos, loadAll, usageRow } from './usage/index.mjs';
import { costOf } from './usage/prices.mjs';
import { prepare, sessionSummary, taskSummary } from './usage/report.mjs';

export const LIVE_REVIEW_TIMEOUT_MS = 10 * 60 * 1000;
export const MODELS = REVIEW_MODELS;
export const DEFAULT_MODEL = 'haiku';
export const TEXT_MAX = 100_000;
export const TRANSCRIPT_MAX = 400_000; // the readable transcript file, in characters
export const TRANSCRIPT_TRIMMED = 'Earlier entries were trimmed; the raw files have everything.';
export const READABLE_LABEL = 'Readable transcript';
const TEXT_CAP = 2000; // a user's or Claude's text in the readable transcript
const INPUT_CAP = 500; // a tool call's input
const RESULT_CAP = 600; // a tool result
export const NOTICE_TIMEOUT = 'The answer took too long and was stopped.';
export const NOTICE_STOPPED = 'Stopped';
export const NOTICE_NEW_SESSION =
  'The earlier review conversation was not found; this is a new one.';
const CLAUDE_UNAVAILABLE = "Claude Code isn't available";
const KILL_GRACE_MS = 3000;
const STDERR_TAIL_BYTES = 4096;

const ID = /^[A-Za-z0-9._-]{1,200}$/;
const validId = (v) => typeof v === 'string' && ID.test(v) && !/^\.+$/.test(v);

export const liveReviewDir = () => path.join(shiplineHome(), 'live-review');
export const transcriptsDir = () => path.join(liveReviewDir(), 'transcripts');
// The folder is named after the key with '_' for '~': Claude Code refuses to read a path where '~' is followed by a digit (it
// looks like a Windows 8.3 short name, `task~2dfa...`), so a hex repo id starting with a digit blocked the reviewer's
// readable transcript. The key itself (records, prompts, the API) keeps its '~'.
export const transcriptFolderName = (key) => key.replaceAll('~', '_');
export const transcriptFolder = (key) => path.join(transcriptsDir(), transcriptFolderName(key));
export const transcriptFile = (key) => path.join(transcriptFolder(key), 'transcript.md');
// The reviewer's system prompt, passed as --append-system-prompt-file (written before every run).
export const promptFile = (key) => path.join(liveReviewDir(), 'prompts', `${key}.md`);
export const reviewCwd = () => path.join(liveReviewDir(), 'cwd');
export const recordFile = (key) => path.join(liveReviewDir(), `${key}.json`);

// task~<repoId>~<slug> or chat~<repoId>~<chatId>
export const keyOf = (t) => `${t.kind}~${t.repoId}~${t.kind === 'task' ? t.slug : t.chatId}`;

// A worktree's project id means its main project: usage and tasks are kept per repo.
const mainIdOf = (id) => {
  const p = findAnyProject(id);
  return (p && p.worktreeOf) || id;
};

const bad = (message) => new HttpError(400, 'bad-request', message);

// { repoId, slug } | { repoId, chatId } (from a query string or a body) -> { kind, repoId, slug | chatId }. 400 when it is
// neither or both, or an id is not valid. The repo is the main project's.
export function parseTarget(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const has = (v) => v !== undefined && v !== null && v !== '';
  if (!has(r.repoId)) throw bad('repoId is required');
  if (!validId(r.repoId)) throw bad('repoId is not valid');
  if (has(r.slug) === has(r.chatId)) throw bad('Give either slug (a task) or chatId (a chat)');
  const repoId = mainIdOf(r.repoId);
  if (has(r.slug)) {
    if (!validId(r.slug)) throw bad('slug is not valid');
    return { kind: 'task', repoId, slug: r.slug };
  }
  if (!validId(r.chatId)) throw bad('chatId is not valid');
  return { kind: 'chat', repoId, chatId: r.chatId };
}

// ---------- records ----------

export function writeAtomic(file, text) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
}

// { version: 1, key, target, sessionId, model, created, updated, auto? }, or null. `auto` is the last Auto review's
// { at, verdict, summary, unseen }, written by live-review-auto.mjs.
export function readRecord(key) {
  try {
    const r = JSON.parse(readFileSync(recordFile(key), 'utf8'));
    if (!r || typeof r !== 'object' || r.version !== 1 || r.key !== key) return null;
    if (typeof r.sessionId !== 'string' || !r.sessionId) return null;
    return r;
  } catch {
    return null;
  }
}

export const writeRecord = (rec) =>
  writeAtomic(recordFile(rec.key), JSON.stringify(rec, null, 2) + '\n');

// ---------- what the reviewer may read ----------

const short = (id) => id.slice(0, 8);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// The number of subagent runs of a session (its <session>/subagents/agent-*.jsonl files).
function subagentCount(projectDir, sessionId) {
  try {
    return readdirSync(path.join(projectDir, sessionId, 'subagents')).filter(
      (n) => n.startsWith('agent-') && n.endsWith('.jsonl'),
    ).length;
  } catch {
    return 0;
  }
}

const isDir = (p) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

// The checkout a task's code is in: the cwd of its latest step-log entry that still exists, else the repo root.
function taskCheckout(repo, task) {
  for (const e of [...(task ? task.stepLog : [])].reverse())
    if (e.cwd && isDir(e.cwd)) return e.cwd;
  return repo.root;
}

// The chat's worktree when it has one (and it still exists), else the repo root.
function chatCheckout(repo, chat) {
  const wt = chat.worktree_id ? findAnyProject(chat.worktree_id) : null;
  return wt && isDir(wt.root) ? wt.root : repo.root;
}

// Is the chat running right now? Recorded as active, and its checkout's lock is held by a live process for this chat (a
// chat that was active when its server died stays 'active' in the session list).
function chatRunning(repo, chat) {
  if (chat.status !== 'active') return false;
  const lock = readLock(chatCheckout(repo, chat));
  return Boolean(lock && lock.session_id === chat.id && pidAlive(lock.pid));
}

// The session ids the usage index attributes to a task (rows or tool calls with its slug), the way taskStepEntries picks them.
const indexSessionsOf = (prep, repoId, slug) =>
  prep.sessions
    .filter(
      (s) =>
        s.repoId === repoId &&
        (s.rows.some((r) => r.att && r.att.slug === slug) ||
          s.tools.some((t) => t.att && t.att.slug === slug)),
    )
    .map((s) => s.sessionId);

// -> { readable: [{ label, path }], addDirs: [dir], files: [{ label, path }] }. Computed on every question, so a task that
// moved on is current. `transcript` is the readable transcript's file (written by `ask`, so it is not added as a directory here). `sessions` is a Set of session ids, `chatIds` the ones that are a chat's own session.
function readableOf({ repo, sessions, chatIds, taskDir, code, transcript }) {
  const readable = [{ label: READABLE_LABEL, path: transcript }];
  const addDirs = [];
  const addDir = (d) => {
    if (d && isDir(d) && !addDirs.includes(d)) addDirs.push(d);
  };
  for (const sid of sessions) {
    const file = findTranscript(repo.root, sid);
    if (!file) continue;
    const projectDir = path.dirname(file);
    readable.push({
      label: `Session ${short(sid)}${chatIds.has(sid) ? ' (main chat)' : ''}`,
      path: file,
    });
    const n = subagentCount(projectDir, sid);
    if (n > 0)
      readable.push({
        label: `${plural(n, 'subagent run')} (session ${short(sid)})`,
        path: path.join(projectDir, sid, 'subagents'),
      });
    addDir(projectDir);
  }
  if (taskDir) {
    readable.push({ label: 'Task folder', path: taskDir });
    addDir(taskDir);
  }
  readable.push({ label: `Code: ${code}`, path: code });
  addDir(code);
  return { readable, addDirs };
}

// ---------- the readable transcript ----------

const isoSec = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z');
const cap = (text, n) => (text.length > n ? `${text.slice(0, n)}... (${text.length} chars)` : text);

// One session or subagent file -> { first, items: [{ t, text }] }, an entry per line of readable text. `name` is what [file:line]
// shows (the file's basename, subagent files with their subagents/ prefix).
function transcriptItems(file, name) {
  const items = [];
  let t = 0; // the last time seen: an entry with no time of its own goes with it
  let first = null;
  let cwd = null;
  const best = new Map(); // requestId -> the usage with the most output
  const last = new Map(); // requestId -> the number of its last line
  let n = 0;
  const parsed = [];
  try {
    for (const line of fileLines(file)) {
      n++;
      if (!line.trim()) continue;
      let o;
      try {
        o = JSON.parse(line);
      } catch {
        continue;
      }
      if (!o || typeof o !== 'object') continue;
      parsed.push([n, o]);
      const m = o.type === 'assistant' && o.message;
      if (!m || typeof m !== 'object' || m.model === '<synthetic>') continue;
      const id = typeof o.requestId === 'string' && o.requestId ? o.requestId : m.id;
      const row = usageRow(m.usage);
      if (typeof id !== 'string' || !row) continue;
      last.set(id, n);
      const old = best.get(id);
      if (!old || row.o > old.o) best.set(id, row);
    }
  } catch {
    // Unreadable: what was read so far.
  }
  for (const [num, o] of parsed) {
    const at = Date.parse(o.timestamp);
    if (Number.isFinite(at)) t = at;
    if (first === null && Number.isFinite(at)) first = at;
    if (!cwd && typeof o.cwd === 'string') cwd = o.cwd;
    if (o.isMeta || !o.message || !o.message.content) continue;
    const head = `${isoSec(t)} [${name}:${num}]`;
    const add = (text) => items.push({ t, text: `${head} ${text}` });
    const content = o.message.content;
    if (o.type === 'user') {
      if (o.isCompactSummary === true) {
        items.push({ t, text: '## compacted' });
        continue;
      }
      const blocks = typeof content === 'string' ? [{ type: 'text', text: content }] : content;
      if (!Array.isArray(blocks)) continue;
      for (const b of blocks) {
        if (!b) continue;
        if (b.type === 'tool_result') {
          const text = toolResultText(b);
          const trimmed = text.length > RESULT_CAP;
          add(
            `← ${b.is_error === true ? stopWord(stopKindOf(text)) : 'ok'} ${text.slice(0, RESULT_CAP)}${trimmed ? ` (${text.length} chars)` : ''}`,
          );
        } else if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
          const note = taskNotificationText(b.text.trim());
          add(note ? `task notification: ${note}` : `USER: ${cap(b.text.trim(), TEXT_CAP)}`);
        } else if (b.type === 'image') add('USER: (image)');
      }
    } else if (o.type === 'assistant' && Array.isArray(content)) {
      for (const b of content) {
        if (!b) continue;
        if (b.type === 'text' && typeof b.text === 'string' && b.text.trim())
          add(`CLAUDE: ${cap(b.text.trim(), TEXT_CAP)}`);
        else if (b.type === 'thinking') {
          const len = typeof b.thinking === 'string' ? b.thinking.length : 0;
          if (len > 0) add(`(thinking, ${len} chars)`); // redacted thinking has no text: nothing to say
        } else if (b.type === 'tool_use') {
          let input = '';
          try {
            input = JSON.stringify(b.input ?? {}) || '';
          } catch {
            // No input shown.
          }
          // A Bash call's summary is already its command: its input would only repeat it.
          const cmd = b.name === 'Bash' && b.input && typeof b.input.command === 'string';
          const keys = b.input && typeof b.input === 'object' ? Object.keys(b.input) : [];
          const only = cmd && keys.every((k) => k === 'command' || k === 'description');
          add(
            `→ ${summarize(b.name, b.input)}${only ? '' : ` ${cap(input, INPUT_CAP)}`}`.trimEnd(),
          );
        }
      }
      const id = typeof o.requestId === 'string' && o.requestId ? o.requestId : o.message.id;
      const u = best.get(id);
      if (u && last.get(id) === num)
        add(`(tokens: in ${u.i}, out ${u.o}, cache read ${u.cr}, cache write ${u.c5 + u.c1})`);
    }
  }
  return { first, cwd, items };
}

// The target's sessions (and their subagent runs) and step log -> the readable transcript text.
function buildTranscript({ repo, sessions, stepLog }) {
  const units = []; // { t, order, lines: [text] }: an entry, a marker, or a whole subagent run
  let order = 0;
  const push = (t, lines) => units.push({ t, order: order++, lines });
  for (const e of stepLog || []) {
    const at = Date.parse(e.at);
    if (Number.isFinite(at)) push(at, [`## ${isoSec(at)} step ${e.step} ${e.event}`]);
  }
  for (const sid of sessions) {
    const file = findTranscript(repo.root, sid);
    if (!file) continue;
    const main = transcriptItems(file, path.basename(file));
    if (main.first !== null)
      push(main.first, [
        `## ${isoSec(main.first)} session ${sid} started (${main.cwd || 'unknown'})`,
      ]);
    for (const it of main.items) push(it.t, [it.text]);
    const subDir = path.join(path.dirname(file), sid, 'subagents');
    let names = [];
    try {
      names = readdirSync(subDir)
        .filter((f) => f.startsWith('agent-') && f.endsWith('.jsonl'))
        .sort();
    } catch {
      // No subagent runs.
    }
    for (const f of names) {
      const agentId = f.slice('agent-'.length, -'.jsonl'.length);
      let meta = {};
      try {
        meta =
          JSON.parse(readFileSync(path.join(subDir, `agent-${agentId}.meta.json`), 'utf8')) || {};
      } catch {
        // No meta: unknown type.
      }
      const type = typeof meta.agentType === 'string' && meta.agentType ? meta.agentType : 'agent';
      const description = typeof meta.description === 'string' ? meta.description : '';
      const sub = transcriptItems(path.join(subDir, f), `subagents/${f}`);
      if (!sub.items.length) continue;
      push(sub.first ?? sub.items[0].t, [
        `### Subagent ${agentName(type)} (${agentId}): ${description}`,
        ...sub.items.map((i) => i.text),
        `### End of subagent ${agentName(type)}`,
      ]);
    }
  }
  units.sort((a, b) => a.t - b.t || a.order - b.order);
  let lines = units.flatMap((u) => u.lines);
  let size = lines.reduce((n, l) => n + l.length + 1, 0);
  if (size <= TRANSCRIPT_MAX) return lines.join('\n') + '\n';
  const room = TRANSCRIPT_MAX - TRANSCRIPT_TRIMMED.length - 2;
  let drop = 0;
  while (drop < lines.length - 1 && size > room) size -= lines[drop++].length + 1;
  lines = lines.slice(drop);
  return `${TRANSCRIPT_TRIMMED}\n\n${lines.join('\n')}\n`;
}

// Writes the target's readable transcript, atomically over the previous one. false when it could not be written.
function writeTranscript(key, input) {
  try {
    writeAtomic(transcriptFile(key), buildTranscript(input));
    return true;
  } catch (e) {
    log('live-review-transcript-failed', { key, message: e && e.message });
    return false;
  }
}

// The name of a task entry's current step, from its manifest; null when it has none.
function stepNameOf(entry) {
  const steps =
    entry && entry.manifest && Array.isArray(entry.manifest.steps) ? entry.manifest.steps : [];
  const cur = steps.find((s) => s && s.id === entry.next);
  return cur && typeof cur.name === 'string' && cur.name ? cur.name : null;
}

// The status word the list and the details page share: a task is running, abandoned, finished or open; a chat is
// running or ended. One helper, so the two can't differ.
function reviewStatus({ kind, running, abandoned, complete }) {
  if (kind === 'chat') return running ? 'running' : 'ended';
  if (running) return 'running';
  if (abandoned) return 'abandoned';
  return complete ? 'finished' : 'open';
}

// A task's steps as the details page's timeline reads them, custom ones included; [] without steps.
function stepsOf(entry) {
  const steps =
    entry && entry.manifest && Array.isArray(entry.manifest.steps) ? entry.manifest.steps : [];
  return steps
    .filter((s) => s && typeof s.id === 'string')
    .map((s) => ({
      id: s.id,
      name: typeof s.name === 'string' && s.name ? s.name : s.id,
      status: typeof s.status === 'string' ? s.status : 'pending',
      ...(s.custom === true ? { custom: true } : {}),
    }));
}

// What a Shipline run is, one line per step, for the system prompt.
const STEP_LINES = [
  'understand: read the request and the code, ask what is unclear',
  'plan: write the plan (a document in the task folder) and get it approved',
  'implement: make the change',
  'test: write and run the tests',
  'review: review the change',
  'commit / PR: commit and open the pull request',
];

export function buildSystemPrompt({ kind, title, readable }) {
  const lines = [
    `You are reviewing ${kind === 'task' ? 'a Shipline task' : 'a Claude Code chat run through Shipline'} for its developer, who wants to know what happened: ${JSON.stringify(title)}.`,
    'You can only read: your tools are Read, Grep and Glob, and only inside the directories you were given. You cannot change anything. Never say or suggest that you changed, fixed or ran something; you only report what you found.',
    '',
    'Shipline guides a task through steps (a task may skip some):',
    ...STEP_LINES.map((l) => `- ${l}`),
    '',
    readable.some((r) => r.label.startsWith('Session'))
      ? 'These are the files and folders you may read:'
      : 'No transcript exists yet for this task or chat (it has just started). These are the files and folders you may read:',
    ...readable.map((r) => `- ${r.label}: ${r.path}`),
    '',
    ...(readable.some((r) => r.label === READABLE_LABEL)
      ? [
          `Read the Readable transcript first: it is the whole story in time order, with the step markers and the subagent runs inline. Each entry starts with its time and [file:line], the raw line it came from. A failed tool call reads ERROR, or STOPPED (guardrail | unanswered | declined | interrupted) when it was stopped on purpose (a guardrail or hook, a card nobody answered, the user's decline, a shutdown): a stop is not a failure of the work, so say "stopped" for those and "error" only for ERROR. Subagents are named as the app names them (for example "QA tester"), not by their raw type. Open the raw session files only for detail the transcript lacks (long texts and tool results are shortened in it).`,
          '',
        ]
      : []),
    'Session files (.jsonl) hold one JSON object per line. User and assistant lines have message.content, a string or blocks of type text, thinking, tool_use (id, name, input) and tool_result (tool_use_id, content, is_error). An assistant line has requestId and message.usage (token counts); several lines can share one requestId. Subagent runs are under <session>/subagents/agent-<id>.jsonl, each with an agent-<id>.meta.json (its type and description). The task folder has manifest.json: its steps, and step_log, an ordered list of { step, at, session, cwd, event } saying when each step started, was skipped, resumed or finished.',
    '',
    'How to answer: cite the step, the time and the tool call or message behind each claim. Read only what the question needs: files are large, so Grep before you Read, and read a few lines at a time. If something you need is outside what you may read, say that you could not read it.',
  ];
  return lines.join('\n');
}

// ---------- the review's cost ----------

// The API-equivalent cost of everything the review session said: each assistant request once (by requestId, else message.id),
// priced like every other cost. null when nothing could be priced.
export function reviewCost(sessionId) {
  if (!sessionId) return null;
  const file = findTranscript(reviewCwd(), sessionId);
  if (!file) return null;
  const rows = new Map();
  try {
    for (const line of fileLines(file)) {
      if (!line.includes('"usage"')) continue;
      let obj;
      try {
        obj = JSON.parse(line);
      } catch {
        continue;
      }
      const msg = obj && obj.type === 'assistant' ? obj.message : null;
      if (!msg || typeof msg !== 'object' || msg.model === '<synthetic>') continue;
      const id =
        typeof obj.requestId === 'string' && obj.requestId
          ? obj.requestId
          : typeof msg.id === 'string'
            ? msg.id
            : null;
      const row = usageRow(msg.usage);
      if (!id || !row) continue;
      const old = rows.get(id);
      if (!old || row.o > old.o)
        rows.set(id, { ...row, m: typeof msg.model === 'string' ? msg.model : '' });
    }
  } catch {
    return null;
  }
  let total = null;
  for (const row of rows.values()) {
    const c = costOf(row);
    if (c !== null) total = (total || 0) + c;
  }
  return total;
}

// ---------- the module ----------

// app: the server (hub). opts: refresh() -> Promise, refreshes the usage index (bounded wait) before the sessions of a target
// are worked out; timeoutMs (tests; else SHIPLINE_LIVE_REVIEW_TIMEOUT_MS, else 10 minutes).
// -> { overview, list, ask, askAuto, busy, stop, reset, stopAll, running, hooks }. They throw HttpError (overview and ask are
// async). hooks is { onRunEnd, onReset, onSeen }, filled in by live-review-auto.mjs.
export function createLiveReview(app, opts = {}) {
  const hub = app.hub;
  const envTimeout = Number(process.env.SHIPLINE_LIVE_REVIEW_TIMEOUT_MS);
  const timeoutMs =
    opts.timeoutMs ??
    (Number.isFinite(envTimeout) && envTimeout > 0 ? envTimeout : LIVE_REVIEW_TIMEOUT_MS);
  const refreshIndex = async () => {
    try {
      if (opts.refresh) await opts.refresh();
    } catch {
      // Whatever is indexed so far.
    }
  };
  const runs = new Map(); // key -> the answering run
  const logs = new Map(); // key -> { sessionId, log, folder, sig, live }
  const costs = new Map(); // key -> { sig, cost }
  const hooks = { onRunEnd: null, onReset: null, onSeen: null };

  // Transcripts used to be flat files, transcripts/<key>.md, and then folders named with the key's '~'; neither is read any
  // more (each question rewrites the transcript), so they go on server start.
  try {
    for (const name of readdirSync(transcriptsDir()))
      if (name.endsWith('.md') || name.includes('~'))
        rmSync(path.join(transcriptsDir(), name), { recursive: true, force: true });
  } catch {
    // No transcripts folder yet.
  }

  const emit = (payload) => {
    try {
      hub.send('live-review', payload);
    } catch {
      // No browser connected.
    }
  };

  const sigOf = (sessionId) => (sessionId ? transcriptSignature(reviewCwd(), sessionId) : '');

  // The log of a review: the answering run's, or one built from the review session's JSONL (reused while the file is
  // unchanged, so a terminal `claude --resume` in between shows up on the next open).
  function logFor(key, sessionId) {
    const cached = logs.get(key);
    if (
      cached &&
      cached.sessionId === sessionId &&
      (cached.live || cached.sig === sigOf(sessionId))
    )
      return cached;
    const t = sessionId ? readEntries(reviewCwd(), sessionId) : { entries: [] };
    const chatLog = createChatLog({ history: t.unavailable ? [] : t.entries });
    const entry = {
      sessionId,
      log: chatLog,
      folder: createFolder(chatLog),
      sig: sigOf(sessionId),
      live: false,
    };
    logs.set(key, entry);
    return entry;
  }

  function costFor(key, sessionId) {
    const sig = sigOf(sessionId);
    const hit = costs.get(key);
    if (hit && hit.sig === sig && hit.sessionId === sessionId) return hit.cost;
    const cost = reviewCost(sessionId);
    costs.set(key, { sessionId, sig, cost });
    return cost;
  }

  const buildPrep = () => prepare({ repos: listRepos(), sessions: loadAll() });

  // The target as it is now -> { target, key, repo, prep, kind, title, task?, entry?, chat?, sessions, chatIds, ... }.
  // 404 for an unknown project, task or chat (an existing record for it is left alone).
  function resolve(target) {
    const prep = buildPrep();
    const repo = prep.repos.get(target.repoId);
    if (!repo) throw new HttpError(404, 'unknown-repo', 'No such project');
    const key = keyOf(target);
    const chats = listChats(repo.root);
    if (target.kind === 'task') {
      const entry = readTask(repo.root, path.join(tasksDir(repo.root), target.slug));
      if (!entry || entry.legacy) throw new HttpError(404, 'unknown-task', 'No such task');
      const task = repo.tasks.find((t) => t.slug === target.slug) || null;
      const withTask = chats.filter((c) =>
        c.task_dirs.some((d) => path.basename(d) === target.slug),
      );
      const sessions = new Set(indexSessionsOf(prep, target.repoId, target.slug));
      const manifestSessions = Array.isArray(entry.manifest.sessions)
        ? entry.manifest.sessions
        : [];
      for (const s of [...manifestSessions, ...(task ? task.sessions : [])])
        if (typeof s === 'string' && s) sessions.add(s);
      for (const c of withTask) sessions.add(c.id);
      const latest = [...withTask].sort((a, b) =>
        String(b.last_active || '').localeCompare(String(a.last_active || '')),
      )[0];
      const running = withTask.some((c) => chatRunning(repo, c));
      return {
        target,
        key,
        repo,
        prep,
        kind: 'task',
        title:
          typeof entry.manifest.task.title === 'string' && entry.manifest.task.title
            ? entry.manifest.task.title
            : target.slug,
        step: entry.next || null,
        // The current step's name (a custom step has one of its own); the page falls back to the id.
        stepName: stepNameOf(entry),
        stepLog: task ? task.stepLog : [],
        running,
        status: reviewStatus({
          kind: 'task',
          running,
          abandoned: task ? task.abandoned : Boolean(entry.manifest.abandoned),
          complete: task ? task.complete : Boolean(entry.manifest.complete),
        }),
        steps: stepsOf(entry),
        chatId: latest ? latest.id : null,
        sessions,
        chatIds: new Set(withTask.map((c) => c.id)),
        taskDir: entry.dir,
        code: taskCheckout(repo, task),
      };
    }
    const chat = chats.find((c) => c.id === target.chatId);
    if (!chat) throw new HttpError(404, 'unknown-chat', 'No such chat');
    const chatIsRunning = chatRunning(repo, chat);
    return {
      target,
      key,
      repo,
      prep,
      kind: 'chat',
      title: chat.title || `Chat ${short(chat.id)}`,
      step: null,
      stepLog: [],
      running: chatIsRunning,
      status: reviewStatus({ kind: 'chat', running: chatIsRunning }),
      steps: [],
      chatId: chat.id,
      sessions: new Set([chat.id]),
      chatIds: new Set([chat.id]),
      taskDir: null,
      code: chatCheckout(repo, chat),
    };
  }

  const readableFor = (r) =>
    readableOf({
      repo: r.repo,
      sessions: r.sessions,
      chatIds: r.chatIds,
      taskDir: r.taskDir,
      code: r.code,
      transcript: transcriptFile(r.key),
    });

  // GET /api/live-review
  async function overview(target) {
    await refreshIndex();
    const r = resolve(target);
    let record = readRecord(r.key);
    // Opening the review marks its Auto problem seen.
    if (record && record.auto && record.auto.unseen) {
      record = { ...record, auto: { ...record.auto, unseen: false } };
      writeRecord(record);
      if (hooks.onSeen) hooks.onSeen();
    }
    const entry = logFor(r.key, record ? record.sessionId : null);
    const summary =
      r.kind === 'task'
        ? taskSummary(r.prep, target.repoId, target.slug)
        : sessionSummary(r.prep, target.repoId, target.chatId);
    return {
      key: r.key,
      target,
      header: {
        kind: r.kind,
        title: r.title,
        project: r.repo.name,
        step: r.step,
        ...(r.stepName ? { stepName: r.stepName } : {}),
        running: r.running,
        status: r.status,
        steps: r.steps,
        chatId: r.chatId,
      },
      auto: record && record.auto ? record.auto : null,
      readable: readableFor(r).readable,
      usage: summary && summary.totals.requests > 0 ? summary.totals : null,
      review: {
        sessionId: record ? record.sessionId : null,
        model: record && MODELS.includes(record.model) ? record.model : DEFAULT_MODEL,
        costUsd: record ? costFor(r.key, record.sessionId) : null,
        busy: runs.has(r.key),
        epoch: entry.log.epoch,
        version: entry.log.version,
        entries: entry.log.slice(undefined, Infinity),
      },
    };
  }

  // GET /api/live-review/list -> { items }: every task (open, finished, abandoned) and every chat that has no task, of every
  // registered project, newest activity first. One usage prep for the whole list; review costs come from the costs cache.
  async function list() {
    await refreshIndex();
    const repos = listRepos();
    const prep = prepare({ repos, sessions: loadAll() });
    const projects = knownProjects();

    // Tokens and cost per task (repoId~slug) and per session, summed in one pass over the prepared requests.
    const taskUse = new Map();
    const sessionUse = new Map();
    const add = (map, key, r) => {
      let u = map.get(key);
      if (!u) map.set(key, (u = { tokens: 0, costUsd: null }));
      u.tokens += r.i + r.o + r.cr + r.c5 + r.c1;
      if (r.cost !== null && r.cost !== undefined) u.costUsd = (u.costUsd || 0) + r.cost;
    };
    for (const s of prep.sessions)
      for (const r of s.rows) {
        add(sessionUse, `${s.repoId}~${s.sessionId}`, r);
        if (r.att && r.att.slug) add(taskUse, `${s.repoId}~${r.att.slug}`, r);
      }
    const usageOf = (map, key) => {
      const u = map.get(key);
      return u ? { tokens: u.tokens, costUsd: u.costUsd } : null;
    };
    const reviewOf = (key) => {
      const rec = readRecord(key);
      return rec ? { updated: rec.updated, costUsd: costFor(key, rec.sessionId) } : null;
    };
    const autoOf = (key) => {
      const rec = readRecord(key);
      return rec && rec.auto ? rec.auto : null;
    };

    const items = [];
    for (const repo of repos) {
      const roots = [
        repo.root,
        ...projects.filter((p) => p.worktreeOf === repo.repoId).map((p) => p.root),
      ];
      const seen = new Set();
      const chats = [];
      for (const root of roots)
        for (const c of listChats(root))
          if (c && typeof c.id === 'string' && !seen.has(c.id)) {
            seen.add(c.id);
            chats.push(c);
          }

      for (const task of repo.tasks) {
        const key = keyOf({ kind: 'task', repoId: repo.repoId, slug: task.slug });
        const entry = readTask(repo.root, task.dir);
        const running = chats.some(
          (c) => c.task_dirs.some((d) => path.basename(d) === task.slug) && chatRunning(repo, c),
        );
        let lastActivity = task.stepLog.length ? task.stepLog[task.stepLog.length - 1].at : null;
        if (!lastActivity) {
          try {
            lastActivity = statSync(path.join(task.dir, 'manifest.json')).mtime.toISOString();
          } catch {
            lastActivity = null;
          }
        }
        items.push({
          kind: 'task',
          repoId: repo.repoId,
          project: repo.name,
          slug: task.slug,
          title: task.title || task.slug,
          status: reviewStatus({
            kind: 'task',
            running,
            abandoned: task.abandoned,
            complete: task.complete,
          }),
          step: entry && !task.abandoned && !task.complete ? entry.next || null : null,
          stepName: entry && !task.abandoned && !task.complete ? stepNameOf(entry) : null,
          lastActivity,
          usage: usageOf(taskUse, `${repo.repoId}~${task.slug}`),
          review: reviewOf(key),
          auto: autoOf(key),
        });
      }

      for (const chat of chats) {
        if (chat.task_dirs.length || chat.task_dir) continue;
        const key = keyOf({ kind: 'chat', repoId: repo.repoId, chatId: chat.id });
        items.push({
          kind: 'chat',
          repoId: repo.repoId,
          project: repo.name,
          chatId: chat.id,
          title: chat.title || `Chat ${short(chat.id)}`,
          status: reviewStatus({ kind: 'chat', running: chatRunning(repo, chat) }),
          step: null,
          lastActivity: chat.last_active || chat.created || null,
          usage: usageOf(sessionUse, `${repo.repoId}~${chat.id}`),
          review: reviewOf(key),
          auto: autoOf(key),
        });
      }
    }
    const at = (i) => Date.parse(i.lastActivity) || 0;
    items.sort((a, b) => at(b) - at(a));
    return { items };
  }

  // POST /api/live-review/message -> { key }. Starts the run; the answer arrives as `live-review` events.
  async function ask(target, text, model) {
    if (typeof text !== 'string' || !text.trim()) throw bad('text is required');
    if (text.length > TEXT_MAX) throw bad('text is too long');
    if (typeof model !== 'string' || !MODELS.includes(model))
      throw bad(`model must be one of ${MODELS.join(', ')}`);
    return startRun(target, text, { model, auto: false });
  }

  // An Auto review's question (live-review-auto.mjs): Haiku, no validation, and every problem drops the checkpoint instead of
  // throwing. -> 'started', 'busy' (this review is answering now: the caller queues the checkpoint again) or 'dropped'.
  async function askAuto(target, text) {
    try {
      await startRun(target, text, { model: DEFAULT_MODEL, auto: true });
      return 'started';
    } catch (e) {
      if (e instanceof HttpError && e.status === 409) return 'busy';
      log('live-review-auto-dropped', {
        key: keyOf(target),
        message: e && e.message,
      });
      return 'dropped';
    }
  }

  // Starts one run of a review: the question, the record, the process and its answer stream. Throws HttpError.
  async function startRun(target, text, { model, auto }) {
    await refreshIndex();
    const r = resolve(target);
    const key = r.key;
    if (runs.has(key))
      throw new HttpError(409, 'review-busy', 'This review is already answering. Stop it or wait.');
    const bin = findClaude();
    if (!bin) throw new HttpError(503, 'claude-unavailable', CLAUDE_UNAVAILABLE);

    const { readable: all, addDirs } = readableFor(r);
    // The readable transcript is written before every question; without it the reviewer works from the raw files.
    const wrote = writeTranscript(key, r);
    const readable = wrote ? all : all.filter((x) => x.label !== READABLE_LABEL);
    if (wrote) addDirs.unshift(transcriptFolder(key)); // only this review's own folder
    const systemPrompt = buildSystemPrompt({ kind: r.kind, title: r.title, readable });

    // The record is written before the run starts, so a spawn that fails still leaves one. A record whose session has no
    // JSONL (Claude never wrote it, or it was deleted) starts a new session for this question.
    const now = new Date().toISOString();
    const old = readRecord(key);
    let sessionId;
    let resume = false;
    let lostSession = false;
    if (old && findTranscript(reviewCwd(), old.sessionId)) {
      sessionId = old.sessionId;
      resume = true;
    } else {
      sessionId = crypto.randomUUID();
      lostSession = Boolean(old);
    }
    // An Auto run keeps the record's model (its own run is Haiku); every rewrite carries the Auto verdict over.
    writeRecord({
      version: 1,
      key,
      target,
      sessionId,
      model: auto && old && MODELS.includes(old.model) ? old.model : model,
      created: old ? old.created : now,
      updated: now,
      ...(old && old.auto ? { auto: old.auto } : {}),
    });

    mkdirSync(reviewCwd(), { recursive: true });
    const costBefore = reviewCost(sessionId); // before the process exists, so the run's own cost is the difference
    writeAtomic(promptFile(key), systemPrompt);
    const argv = reviewArgs({
      sessionId,
      resume,
      model,
      addDirs,
      systemPromptFile: promptFile(key),
    });
    const spec = startSpec(bin, argv);
    let child;
    try {
      child = spawn(spec.command, spec.args, {
        cwd: reviewCwd(),
        env: process.env,
        detached: process.platform !== 'win32', // POSIX: its own process group, stopped with kill(-pid)
        stdio: ['pipe', 'pipe', 'pipe'],
        ...spec.options,
      });
    } catch (e) {
      log('live-review-spawn-failed', { key, message: e && e.message });
      throw new HttpError(503, 'claude-unavailable', CLAUDE_UNAVAILABLE);
    }

    // The log: the previous answers, then this question. A first question keeps the empty log a tab already holds.
    let entry = logs.get(key);
    if (entry && !entry.sessionId && entry.log.version === 0) entry.sessionId = sessionId;
    else entry = logFor(key, sessionId);
    entry.live = true;
    const { log: chatLog, folder } = entry;
    const run = {
      child,
      stopped: false,
      timedOut: false,
      sawResult: false,
      auto,
      costBefore,
      resultText: null,
      stderr: '',
      buf: '',
      timer: null,
      killTimer: null,
      done: false,
    };
    runs.set(key, run);

    const send = (changes, extra = {}) => {
      if (!changes.length && !('busy' in extra)) return;
      emit({ key, epoch: chatLog.epoch, entries: changes, busy: true, ...extra });
    };
    const notice = (level, textOf) => chatLog.append({ type: 'notice', level, text: textOf });

    const first = [];
    if (lostSession) first.push({ ...notice('info', NOTICE_NEW_SESSION) });
    first.push(...folder.echo(text, undefined, 'composer'));
    send(first);

    run.timer = setTimeout(() => {
      run.timedOut = true;
      terminate(run);
    }, timeoutMs);
    run.timer.unref();

    const onLine = (line) => {
      const p = parseLine(line);
      if (p.skip) return;
      if (!p.ok) {
        run.badLine = true;
        return;
      }
      const ev = p.event;
      send(folder.ingest(ev));
      if (isResult(ev) && !run.sawResult) {
        run.sawResult = true;
        if (typeof ev.result === 'string') run.resultText = ev.result;
        try {
          child.stdin.end(); // the process exits once its stdin is closed
        } catch {
          // Already closed.
        }
        run.killTimer = setTimeout(() => terminate(run), KILL_GRACE_MS);
        run.killTimer.unref();
      }
    };

    child.stdin.on('error', () => {});
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (data) => {
      run.buf += data;
      let i;
      while ((i = run.buf.indexOf('\n')) >= 0) {
        const line = run.buf.slice(0, i);
        run.buf = run.buf.slice(i + 1);
        onLine(line);
      }
    });
    child.stderr.on('data', (data) => {
      run.stderr = (run.stderr + data).slice(-STDERR_TAIL_BYTES);
    });

    const finish = (code, signal, spawnError) => {
      if (run.done) return;
      run.done = true;
      clearTimeout(run.timer);
      clearTimeout(run.killTimer);
      if (run.buf.trim()) {
        const rest = run.buf;
        run.buf = '';
        onLine(rest);
      }
      const changes = [...folder.cancelOpen()];
      if (run.timedOut) changes.push({ ...notice('info', NOTICE_TIMEOUT) });
      else if (run.stopped) changes.push({ ...notice('info', NOTICE_STOPPED) });
      else if (!run.sawResult) {
        const last = run.stderr.trim().split(/\r?\n/).filter(Boolean).pop();
        const why =
          last ||
          (spawnError
            ? spawnError
            : run.badLine
              ? 'Claude sent something Shipline could not read.'
              : `Claude stopped without answering${code !== null && code !== undefined ? ` (exit code ${code})` : signal ? ` (${signal})` : ''}.`);
        changes.push({ ...notice('error', why) });
      }
      entry.live = false;
      runs.delete(key);
      const rec = readRecord(key);
      if (rec) writeRecord({ ...rec, updated: new Date().toISOString() });
      emit({
        key,
        epoch: chatLog.epoch,
        entries: changes,
        busy: false,
        costUsd: costFor(key, sessionId),
      });
      if (hooks.onRunEnd) {
        try {
          hooks.onRunEnd(key, {
            auto: Boolean(run.auto),
            text: run.resultText ?? null,
            costDelta: Math.max(0, (reviewCost(sessionId) ?? 0) - (run.costBefore ?? 0)),
            stopped: Boolean(run.stopped),
            timedOut: Boolean(run.timedOut),
          });
        } catch (e) {
          log('live-review-auto-failed', { key, message: e && e.message });
        }
      }
    };
    child.on('error', (e) => finish(null, null, (e && e.message) || CLAUDE_UNAVAILABLE));
    child.on('close', (code, signal) => finish(code, signal));

    try {
      child.stdin.write(userMessage(text));
    } catch {
      // The process is already gone: close reports it.
    }
    return { key };
  }

  // SIGTERM to the process group, SIGKILL after a grace period.
  function terminate(run) {
    if (run.done || run.terminating) return;
    run.terminating = true;
    killProcessTree(run.child.pid, 'SIGTERM', run.child);
    const t = setTimeout(() => killProcessTree(run.child.pid, 'SIGKILL', run.child), KILL_GRACE_MS);
    t.unref();
    run.child.once('close', () => clearTimeout(t));
  }

  // POST /api/live-review/stop: a no-op when nothing runs. Acts by key, so a target that is gone (its task or chat deleted) can
  // still be stopped while a run or record exists; only a key with neither is checked against the target (404 when unknown).
  function stop(target) {
    const key = keyOf(target);
    const run = runs.get(key);
    if (run) {
      run.stopped = true;
      terminate(run);
      return;
    }
    if (!readRecord(key)) resolve(target);
  }

  // DELETE /api/live-review: removes the record and the review's readable transcript (the review session's JSONL stays where
  // Claude Code wrote it). Acts by key, so it works for a target that is gone while a record, log or transcript remains.
  function reset(target) {
    const key = keyOf(target);
    if (runs.has(key))
      throw new HttpError(409, 'review-busy', 'This review is answering. Stop it first.');
    const kept = readRecord(key) || logs.has(key) || costs.has(key) || isDir(transcriptFolder(key));
    if (!kept) resolve(target); // nothing of it left: unknown targets are 404 like everywhere else
    rmSync(recordFile(key), { force: true });
    rmSync(transcriptFolder(key), { recursive: true, force: true });
    rmSync(promptFile(key), { force: true });
    logs.delete(key);
    costs.delete(key);
    if (hooks.onReset) hooks.onReset(key);
    // Other tabs hold the old log: a new epoch with nothing in it makes them load the page again.
    emit({
      key,
      epoch: crypto.randomBytes(6).toString('hex'),
      entries: [],
      busy: false,
      costUsd: null,
    });
  }

  return {
    overview,
    list,
    ask,
    askAuto,
    busy: (key) => runs.has(key),
    stop,
    reset,
    hooks,
    // On server stop: kills every running review process.
    stopAll() {
      for (const run of runs.values()) {
        run.stopped = true;
        killProcessTree(run.child.pid, 'SIGKILL', run.child);
      }
    },
    running: () => [...runs.keys()],
  };
}
