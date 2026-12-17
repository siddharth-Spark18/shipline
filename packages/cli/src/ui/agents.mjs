// The agents (sub-agents) of a chat, read from Claude Code's own files, read-only: for session <id>, each agent has
// <claude projects dir>/<project>/<id>/subagents/agent-<agentId>.jsonl (its transcript) and agent-<agentId>.meta.json
// (type, description, the tool call that started it, `finished`). Shipline never writes there.
//
// Seen on Claude Code 2.1.347 (the format is Claude Code's, not a public contract, so everything is parsed tolerantly
// and a missing or odd file only means "no agents" / "Steps unavailable"):
//   meta:  { agentType, description, toolUseId, spawnDepth, requestShape: 'background' | ..., model, finished, ... }
//   jsonl: one JSON object per line; `assistant` / `user` lines carry message.content blocks (text, tool_use,
//          tool_result), with a `timestamp`; the first `user` line is the agent's prompt; other line types
//          (attachment, api-request*, ...) are skipped. A finished agent usually ends with the tool_result of its
//          hand-back call. The meta has no failure field.
// Node 20+, no dependencies.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { capText } from './chat-log.mjs';
import { toolResultText } from './stream.mjs';
import { fileLines, findTranscript } from './transcript.mjs';

export const RESULT_LINES = 20; // a step's result is cut to this many lines (the rest is fetched on "Show all")
export const STEP_PAGE = 200; // steps per page of an agent's step list
const INPUT_STRING_CAP = 2000;
const SUMMARY_CHARS = 160;
const RELOAD_MS = 1000; // the re-read tick while an agent of an open chat runs
const GRACE_MS = 10_000; // after an event the loop keeps reading this long even if no agent runs yet (its files appear a moment after its call)
const COALESCE_MS = 250; // an event right after a re-read waits for this long instead of re-reading again
const AGENT_ID = /^[A-Za-z0-9_-]{1,80}$/;
const CACHE_MAX = 300;

const isRec = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const asStr = (v) => (typeof v === 'string' ? v : undefined);

// <project dir>/<sessionId>/subagents, or null when the session has no transcript.
export function subagentsDir(root, sessionId) {
  const transcript = findTranscript(root, sessionId);
  return transcript ? path.join(path.dirname(transcript), sessionId, 'subagents') : null;
}

function readJson(file) {
  try {
    const v = JSON.parse(readFileSync(file, 'utf8'));
    return isRec(v) ? v : null;
  } catch {
    return null;
  }
}

function parseLine(line) {
  if (!line.trim()) return null;
  try {
    const v = JSON.parse(line);
    return isRec(v) ? v : null;
  } catch {
    return null; // a malformed line is skipped
  }
}

const blocksOf = (d) => {
  const m = d.message;
  return isRec(m) && Array.isArray(m.content) ? m.content.filter(isRec) : [];
};

const atOf = (d) => {
  const t = asStr(d.timestamp);
  return t && !Number.isNaN(Date.parse(t)) ? t : undefined;
};

// One line description of a call's input, for the "doing now" text.
export function inputSummary(input) {
  if (typeof input === 'string') return input.split('\n')[0].slice(0, SUMMARY_CHARS);
  if (!isRec(input)) return '';
  for (const k of [
    'command',
    'file_path',
    'notebook_path',
    'path',
    'pattern',
    'url',
    'query',
    'description',
    'prompt',
  ]) {
    const v = asStr(input[k]);
    if (v && v.trim()) return v.trim().split('\n')[0].slice(0, SUMMARY_CHARS);
  }
  return '';
}

// ---------- the list ----------

// What a transcript file says about its agent, cached by the file's size and mtime (a running agent is re-read every
// second, but only a changed file is parsed again).
const scans = new Map(); // file -> { sig, scan }

function scanFile(file) {
  let st;
  try {
    st = statSync(file);
  } catch {
    return null;
  }
  const sig = `${st.size}:${st.mtimeMs}`;
  const hit = scans.get(file);
  if (hit && hit.sig === sig) return hit.scan;
  const scan = { steps: 0, current: null, startedAt: null, lastAt: null, lastResultError: false };
  try {
    for (const line of fileLines(file)) {
      const d = parseLine(line);
      if (!d || (d.type !== 'assistant' && d.type !== 'user')) continue;
      const at = atOf(d);
      if (at) {
        scan.startedAt ??= at;
        scan.lastAt = at;
      }
      for (const b of blocksOf(d)) {
        if (d.type === 'assistant' && b.type === 'tool_use') {
          scan.steps++;
          scan.current = { tool: asStr(b.name) ?? 'tool', summary: inputSummary(b.input) };
        } else if (d.type === 'user' && b.type === 'tool_result') {
          scan.lastResultError = b.is_error === true;
        }
      }
    }
  } catch {
    return null;
  }
  scan.lastModified = st.mtime.toISOString();
  if (scans.size >= CACHE_MAX) scans.delete(scans.keys().next().value);
  scans.set(file, { sig, scan });
  return scan;
}

// The state of one agent (one rule, no guessing from times):
//   finished: meta.finished === true; failed: finished and the transcript's last tool result carries an error;
//   running: not finished while the chat's claude process lives; stopped: not finished and the process is gone
//   (Stop, a crash, the chat ended).
export function agentState({ finished, lastResultError, processAlive }) {
  if (finished) return lastResultError ? 'failed' : 'finished';
  return processAlive ? 'running' : 'stopped';
}

// [{ agentId, toolUseId, type, description, background, model, finished, startedAt, lastActivityAt, steps,
//    current: { tool, summary } | null, state }], running ones first, then by start time. `processAlive`: the chat's claude
// process is running. [] when the session has no transcript or no agents.
export function listAgents(root, sessionId, { processAlive = false } = {}) {
  const dir = subagentsDir(root, sessionId);
  if (!dir) return [];
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    const m = /^agent-(.+)\.meta\.json$/.exec(name);
    if (!m || !AGENT_ID.test(m[1])) continue;
    const meta = readJson(path.join(dir, name));
    if (!meta) continue;
    const agentId = m[1];
    const scan = scanFile(path.join(dir, `agent-${agentId}.jsonl`));
    const finished = meta.finished === true;
    out.push({
      agentId,
      toolUseId: asStr(meta.toolUseId) ?? null,
      type: asStr(meta.agentType) ?? 'agent',
      description: asStr(meta.description) ?? '',
      background: meta.requestShape === 'background',
      model: asStr(meta.model) ?? null,
      finished,
      startedAt: scan?.startedAt ?? null,
      lastActivityAt: scan?.lastAt ?? scan?.lastModified ?? null,
      steps: scan?.steps ?? 0,
      current: scan?.current ?? null,
      state: agentState({
        finished,
        lastResultError: Boolean(scan?.lastResultError),
        processAlive,
      }),
    });
  }
  const rank = (a) => (a.state === 'running' ? 0 : 1);
  return out.sort(
    (a, b) =>
      rank(a) - rank(b) || String(a.startedAt ?? '').localeCompare(String(b.startedAt ?? '')),
  );
}

// ---------- the steps ----------

// A long string in a tool input (a file being written) is cut; the step is for reading, not for replaying.
function capInput(input) {
  if (typeof input === 'string')
    return input.length > INPUT_STRING_CAP ? `${input.slice(0, INPUT_STRING_CAP)}…` : input;
  if (!isRec(input)) return input;
  const out = {};
  for (const [k, v] of Object.entries(input)) out[k] = typeof v === 'string' ? capInput(v) : v;
  return out;
}

// Cuts text to `lines` lines: { text, truncated }.
export function cutLines(text, lines = RESULT_LINES) {
  const all = text.split('\n');
  if (all.length <= lines) return { text, truncated: false };
  return { text: all.slice(0, lines).join('\n'), truncated: true, lineCount: all.length };
}

// Every step of an agent, in file order: { kind: 'tool', tool, input, result?, isError, at } (results joined to their
// call by id; `index` is the step's place in the list) and { kind: 'text', text, at }. `prompt` is the agent's first user
// message. An agent started by this agent (spawn depth above 1) is just a tool step here. null when the agent has no
// transcript file.
function readSteps(root, sessionId, agentId) {
  if (!AGENT_ID.test(agentId)) return null;
  const dir = subagentsDir(root, sessionId);
  if (!dir) return null;
  const file = path.join(dir, `agent-${agentId}.jsonl`);
  if (!existsSync(file)) return null;
  let prompt = null;
  const steps = [];
  const byId = new Map();
  try {
    for (const line of fileLines(file)) {
      const d = parseLine(line);
      if (!d || (d.type !== 'assistant' && d.type !== 'user')) continue;
      const at = atOf(d);
      if (d.type === 'user') {
        const content = isRec(d.message) ? d.message.content : undefined;
        if (prompt === null && typeof content === 'string' && content.trim()) {
          prompt = content;
          continue;
        }
        let sawResult = false;
        for (const b of blocksOf(d)) {
          if (b.type !== 'tool_result') continue;
          sawResult = true;
          const step = byId.get(asStr(b.tool_use_id));
          if (step) {
            step.resultText = toolResultText(b);
            step.isError = b.is_error === true;
          }
        }
        if (!sawResult && prompt === null) {
          const text = blocksOf(d)
            .filter((b) => b.type === 'text' && typeof b.text === 'string')
            .map((b) => b.text)
            .join('\n');
          if (text.trim()) prompt = text;
        }
        continue;
      }
      for (const b of blocksOf(d)) {
        if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
          steps.push({ kind: 'text', text: b.text, at });
        } else if (b.type === 'tool_use') {
          const step = {
            kind: 'tool',
            tool: asStr(b.name) ?? 'tool',
            input: capInput(b.input),
            isError: false,
            at,
          };
          steps.push(step);
          if (asStr(b.id)) byId.set(b.id, step);
        }
      }
    }
  } catch {
    return null;
  }
  return { prompt, steps };
}

// The step as the list shows it: the result cut to RESULT_LINES (`truncated`, `lineCount` say there is more).
function shown(step, index) {
  if (step.kind === 'text') return { ...step, index };
  const { resultText, ...rest } = step;
  if (resultText === undefined) return { ...rest, index };
  const cut = cutLines(resultText);
  return {
    ...rest,
    index,
    result: cut.text,
    ...(cut.truncated ? { truncated: true, lineCount: cut.lineCount } : {}),
  };
}

// A page of an agent's steps: the last `limit` before step `before` (default: the end). `{ prompt, steps, total,
// hasEarlier }`; `steps` is [] when the file does not exist.
export function agentSteps(root, sessionId, agentId, { before, limit = STEP_PAGE } = {}) {
  const read = readSteps(root, sessionId, agentId);
  if (!read) return { prompt: null, steps: [], total: 0, hasEarlier: false, available: false };
  const total = read.steps.length;
  const end = before === undefined ? total : Math.max(0, Math.min(total, before));
  const from = Math.max(0, end - limit);
  return {
    prompt: read.prompt,
    steps: read.steps.slice(from, end).map((s, i) => shown(s, from + i)),
    total,
    hasEarlier: from > 0,
    available: true,
  };
}

// One step in full (a long result for "Show all"), or null.
export function agentStep(root, sessionId, agentId, index) {
  const read = readSteps(root, sessionId, agentId);
  const step = read && read.steps[index];
  if (!step) return null;
  if (step.kind === 'tool' && step.resultText !== undefined) {
    const { resultText, ...rest } = step;
    return { ...rest, index, result: capText(resultText) };
  }
  return { ...step, index };
}

// ---------- the live loop ----------

// Keeps the open chats' agent lists fresh. `send(payload)` puts { chatId, agents } on the live-events channel as `agents`;
// `open()` says whether any client is connected; `alive(chatId)` whether the chat's claude process runs.
// `activity(chatId)` re-reads at once (events of the chat's agents call it) and keeps re-reading every second while an
// agent runs and a client is connected. It sends only when the list changed.
export function createAgents({ root, send, open = () => true, alive = () => false }) {
  const loops = new Map(); // chatId -> { timer, soon, lastRun, graceUntil }, only while a loop runs
  const sigs = new Map(); // chatId -> the list last sent (kept after its loop ends, so an unchanged list is not sent again)
  let closed = false;

  const read = (chatId) => listAgents(root, chatId, { processAlive: alive(chatId) });

  function stop(chatId) {
    const l = loops.get(chatId);
    if (!l) return;
    clearTimeout(l.timer);
    clearTimeout(l.soon);
    loops.delete(chatId);
  }

  function run(chatId, l) {
    l.lastRun = Date.now();
    clearTimeout(l.timer);
    l.timer = null;
    let agents;
    try {
      agents = read(chatId);
    } catch {
      agents = [];
    }
    const sig = JSON.stringify(agents);
    if (sig !== sigs.get(chatId)) {
      sigs.set(chatId, sig);
      send({ chatId, agents });
    }
    if (
      closed ||
      !open() ||
      !(agents.some((a) => a.state === 'running') || Date.now() < l.graceUntil)
    ) {
      // Nothing running and the grace is over (or nobody looking): the loop ends; the next event or request starts it again.
      loops.delete(chatId);
      clearTimeout(l.soon);
      return;
    }
    l.timer = setTimeout(() => run(chatId, l), RELOAD_MS);
    l.timer.unref();
  }

  return {
    list: (chatId) => read(chatId),
    steps: (chatId, agentId, opts) => agentSteps(root, chatId, agentId, opts),
    step: (chatId, agentId, index) => agentStep(root, chatId, agentId, index),

    activity(chatId) {
      if (closed) return;
      let l = loops.get(chatId);
      if (!l) {
        l = { timer: null, soon: null, lastRun: 0, graceUntil: 0 };
        loops.set(chatId, l);
      }
      l.graceUntil = Date.now() + GRACE_MS;
      const wait = l.lastRun + COALESCE_MS - Date.now();
      if (wait <= 0) return run(chatId, l);
      if (l.soon) return; // a re-read is already waiting
      l.soon = setTimeout(() => {
        l.soon = null;
        if (loops.get(chatId) === l) run(chatId, l);
      }, wait);
      l.soon.unref();
    },

    close() {
      closed = true;
      for (const id of [...loops.keys()]) stop(id);
    },
  };
}
