// The server-ordered log of one chat: every message block and server event is an entry with a `pos` (its 1-based place
// in the chat) and a `ver` (the log version it was last created or changed at). History from the transcript and the
// live stream-json events share this one shape, so a browser tab only has to fold entries in `pos` order.
// Node 20+, no dependencies.
import crypto from 'node:crypto';
import { isUsageLimit, toolResultText } from './stream.mjs';

// The last this-many entries stay in memory; older positions are read from the transcript again on demand.
export const MEMORY_ENTRIES = 2000;
export const DEFAULT_PAGE = 200;
const RESULT_TEXT_CAP = 20_000;

export const DENIED_TEXT = 'Denied by the developer in Shipline UI';
export const INTERRUPTED_TEXT = '[Request interrupted by user]';
export const INTERRUPTED_NOTICE = 'Interrupted';

const isRec = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const asStr = (v) => (typeof v === 'string' ? v : undefined);
const asNum = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

// The note Shipline puts in front of a worktree chat's first message (chat-routes.mjs worktreeNote): not part of what
// the developer typed, so not part of a minimap label either.
const WORKTREE_NOTE = /^\(Shipline: this chat runs in a fresh git worktree[^\n]*\)\n\n/;
const LABEL_LINES = 3;
const LABEL_CHARS = 240;

// The first three lines of a user message, about 240 characters at most: the minimap's hover preview. 'Image' when
// the message has no text.
export function anchorLabel(text) {
  const body = String(text ?? '')
    .replace(WORKTREE_NOTE, '')
    .trim();
  if (!body) return 'Image';
  const label = body
    .split(/\r\n|\r|\n/)
    .slice(0, LABEL_LINES)
    .join('\n');
  return label.length > LABEL_CHARS ? `${label.slice(0, LABEL_CHARS - 1).trimEnd()}…` : label;
}

export const capText = (s) =>
  s.length > RESULT_TEXT_CAP
    ? `${s.slice(0, RESULT_TEXT_CAP)}\n... (${s.length - RESULT_TEXT_CAP} more characters)`
    : s;

// Entry shapes (all also carry pos and ver):
//   { type: 'user', text, images?: [ref], from?: 'composer' | 'queue' }
//   { type: 'image', ref, media_type }                       history only: an image sent with a user message
//   { type: 'text', text, streaming?: true, done?: boolean, msgId? }
//   { type: 'tool_use', id, name, input }
//   { type: 'tool_result', toolUseId, text, isError, outcome?: 'blocked' | 'denied' }
//   { type: 'notice', level, text }                           level 'usage-limit' also carries `resetAt` (ISO or null)
//   { type: 'compact', text }                                 a compact summary
//   { type: 'result', result: { costUsd?, durationMs?, turns?, inputTokens?, outputTokens?, isError } }
//   { type: 'tools_cancelled', ids }
// A change that only grows a streaming text block goes over SSE as { pos, ver, type: 'text', delta }.

// `history`: entries converted from the transcript (each may carry a `key`, `<uuid>:<block index>`, which live events
// are never added twice for, and a user entry an `at`, the ISO time it was sent). Their pos is 1..N in order and their
// ver is their pos. Besides the entries in memory the log keeps two small totals over the whole chat, memory or not:
// `anchors()` (every user message: { id, label, at }, `id` being the timeline's `e<pos>`) and `activeMs` (the sum of
// every turn's duration).
//
// `usageLimit` ({ at, text, resetAt }, the chat's saved record of its last usage-limit hit) puts the `usage-limit` notice
// back into a log rebuilt from the transcript, which never sees the result event: at the end of the turn that was
// running at `at` (after the last user message sent at or before it), or at the end when no message has a time.
export function createChatLog({
  history: transcript = [],
  usageLimit = null,
  epoch = crypto.randomBytes(6).toString('hex'),
} = {}) {
  const history = withUsageLimit(transcript, usageLimit);
  let entries = []; // the last MEMORY_ENTRIES entries, in pos order
  let first = 1; // pos of entries[0]
  let version = 0;
  let evictedVer = 0; // the highest ver among entries dropped from memory
  const keys = new Set();
  const anchorList = []; // { id, label, at } of every user entry, in pos order; never evicted
  let activeMs = 0;
  const images = new Map(); // `l:<pos>:<i>` -> { media_type, data }
  const imagesOf = new Map(); // pos -> [refs], dropped with the entry

  function remember(entry) {
    entries.push(entry);
    if (entries.length > MEMORY_ENTRIES) {
      const gone = entries.shift();
      first = gone.pos + 1;
      evictedVer = Math.max(evictedVer, gone.ver);
      for (const ref of imagesOf.get(gone.pos) || []) images.delete(ref);
      imagesOf.delete(gone.pos);
    }
  }

  // `at`: when a user entry was sent (history carries it, a live one is stamped now).
  function note(entry, at) {
    if (entry.type === 'user')
      anchorList.push({ id: `e${entry.pos}`, label: anchorLabel(entry.text), at: at ?? null });
    else if (entry.type === 'result' && isRec(entry.result)) {
      const ms = asNum(entry.result.durationMs);
      if (ms !== undefined && ms > 0) activeMs += ms;
    }
  }

  for (const h of history) {
    const { key, at, ...entry } = h;
    if (key) keys.add(key);
    version++;
    const stored = { ...entry, pos: version, ver: version };
    note(stored, at);
    remember(stored);
  }
  const historyCount = version;

  const at = (pos) => (pos >= first && pos < first + entries.length ? entries[pos - first] : null);

  const log = {
    epoch,
    historyCount,
    get version() {
      return version;
    },
    get firstPos() {
      return first;
    },
    get lastPos() {
      return first + entries.length - 1;
    },

    // Every user message of the whole chat: [{ id, label, at }] (`at` is null when the transcript gave no time).
    anchors: () => anchorList.map((a) => ({ ...a })),
    // The summed duration of every finished turn the log knows of (the live ones: a transcript has no durations).
    get activeMs() {
      return activeMs;
    },

    hasKey: (key) => keys.has(key),
    addKey: (key) => void keys.add(key),

    // Adds an entry at the end. `images` is [{ media_type, data }] stored with it; the entry gets their refs.
    // Returns the stored entry (never changed by the caller).
    append(entry, { key, images: imgs } = {}) {
      if (key) keys.add(key);
      const pos = (entries.length ? log.lastPos : first - 1) + 1;
      version++;
      const stored = { ...entry, pos, ver: version };
      if (imgs && imgs.length) {
        const refs = imgs.map((img, i) => {
          const ref = `l:${pos}:${i}`;
          images.set(ref, { media_type: img.media_type, data: img.data });
          return ref;
        });
        imagesOf.set(pos, refs);
        stored.images = refs;
      }
      note(stored, new Date().toISOString());
      remember(stored);
      return stored;
    },

    // Changes an entry in place (an `undefined` value removes the field) and bumps the version. null when the entry
    // is no longer in memory.
    update(pos, patch) {
      const cur = at(pos);
      if (!cur) return null;
      for (const [k, v] of Object.entries(patch)) {
        if (v === undefined) delete cur[k];
        else cur[k] = v;
      }
      cur.ver = ++version;
      return cur;
    },

    get: at,
    last: () => (entries.length ? entries[entries.length - 1] : null),
    findLast: (pred) => {
      for (let i = entries.length - 1; i >= 0; i--) if (pred(entries[i])) return entries[i];
      return null;
    },

    // Every entry created or changed after `since`, or null when the client has to refetch (it is ahead of this
    // log, or an entry it would need has left memory).
    since(since) {
      if (!Number.isInteger(since) || since < 0 || since > version) return null;
      if (since < evictedVer) return null;
      return entries.filter((e) => e.ver > since);
    },

    // The last `limit` entries in memory with pos < before (default: all of them).
    slice(before, limit) {
      const end =
        before === undefined
          ? entries.length
          : Math.max(0, Math.min(entries.length, before - first));
      return entries.slice(Math.max(0, end - limit), end);
    },

    // { media_type, data } of an image sent live with a message, or null.
    image: (ref) => images.get(ref) || null,
  };
  return log;
}

function withUsageLimit(history, rec) {
  if (!isRec(rec) || typeof rec.text !== 'string' || !rec.text) return history;
  const notice = {
    type: 'notice',
    level: 'usage-limit',
    text: rec.text,
    resetAt: typeof rec.resetAt === 'string' ? rec.resetAt : null,
  };
  const t = Date.parse(rec.at);
  let last = -1;
  if (Number.isFinite(t))
    history.forEach((h, i) => {
      if (h.type === 'user' && typeof h.at === 'string' && Date.parse(h.at) <= t) last = i;
    });
  let insertAt = history.length;
  if (last >= 0) {
    const next = history.findIndex((h, i) => i > last && h.type === 'user');
    if (next >= 0) insertAt = next;
  }
  return [...history.slice(0, insertAt), notice, ...history.slice(insertAt)];
}

// ---------- live events -> entries ----------

// A copy: an entry that changes again in the same step must still carry the ver it had when it was reported.
const wire = (e) => ({ ...e });

function resultSummary(ev) {
  const usage = isRec(ev.usage) ? ev.usage : {};
  return {
    costUsd: asNum(ev.total_cost_usd) ?? asNum(ev.cost_usd),
    durationMs: asNum(ev.duration_ms),
    turns: asNum(ev.num_turns),
    inputTokens: asNum(usage.input_tokens),
    outputTokens: asNum(usage.output_tokens),
    isError: ev.is_error === true,
  };
}

// Folds a chat's stream-json events and server events into its log. Each method returns the entries it created or
// changed, in the form the SSE message carries them (a streaming text growth is { pos, ver, type: 'text', delta }).
//
// `onAgentActivity` (optional) is called after an event that may have changed what a sub-agent is doing: any event with a
// `parent_tool_use_id` (kept out of the timeline), a Task/Agent tool_use and its tool_result, and a background task's
// notification. chat.mjs passes the call that re-reads the chat's agents (agents.mjs).
export function createFolder(log, { onAgentActivity } = {}) {
  let curMsg = null;
  const streams = new Map(); // `${msgId}:${index}` -> pos, while the partial text has no final message yet
  const toolPos = new Map(); // tool_use id -> pos
  const toolNames = new Map();
  const open = new Set(); // tool_use ids with no tool_result yet
  let agentTouched = false;
  const isAgentTool = (name) => name === 'Task' || name === 'Agent';

  const notice = (out, level, text) => out.push(wire(log.append({ type: 'notice', level, text })));

  function streamPartial(out, se) {
    if (!isRec(se)) return;
    const index = asNum(se.index) ?? 0;
    switch (se.type) {
      case 'message_start':
        curMsg = isRec(se.message) ? (asStr(se.message.id) ?? null) : null;
        return;
      case 'message_stop':
        curMsg = null;
        return;
      case 'content_block_start': {
        const block = se.content_block;
        if (!isRec(block) || block.type !== 'text' || !curMsg) return;
        const e = log.append({
          type: 'text',
          text: asStr(block.text) ?? '',
          streaming: true,
          done: false,
          msgId: curMsg,
        });
        streams.set(`${curMsg}:${index}`, e.pos);
        out.push(wire(e));
        return;
      }
      case 'content_block_delta': {
        const d = se.delta;
        if (!isRec(d) || d.type !== 'text_delta' || !curMsg) return;
        const pos = streams.get(`${curMsg}:${index}`);
        const cur = pos === undefined ? null : log.get(pos);
        const delta = asStr(d.text) ?? '';
        if (!cur || !delta) return;
        const e = log.update(pos, { text: cur.text + delta });
        out.push({ pos: e.pos, ver: e.ver, type: 'text', delta });
        return;
      }
      case 'content_block_stop': {
        const pos = curMsg ? streams.get(`${curMsg}:${index}`) : undefined;
        const cur = pos === undefined ? null : log.get(pos);
        if (cur && cur.streaming) out.push(wire(log.update(pos, { done: true })));
        return;
      }
      default:
    }
  }

  function assistant(out, ev) {
    const msg = ev.message;
    if (!isRec(msg)) return;
    const msgId = asStr(msg.id);
    const blocks =
      typeof msg.content === 'string' ? [{ type: 'text', text: msg.content }] : msg.content;
    if (!Array.isArray(blocks)) return;
    blocks.forEach((block, bi) => {
      if (!isRec(block)) return;
      const key = asStr(ev.uuid) ? `${ev.uuid}:${bi}` : null;
      if (key && log.hasKey(key)) return; // already in the log (from the transcript)
      if (block.type === 'text') {
        const text = asStr(block.text) ?? '';
        if (!text.trim()) return;
        // The final text replaces the partial it was streamed as, in place. The `assistant` event for a block can
        // come before that block's content_block_stop, so a partial counts as soon as it has no final text.
        let hit = null;
        for (const [k, pos] of streams) {
          const cur = log.get(pos);
          if (cur && cur.msgId === msgId) {
            hit = [k, pos];
            break;
          }
        }
        if (hit) {
          streams.delete(hit[0]);
          out.push(wire(log.update(hit[1], { text, streaming: undefined, done: undefined })));
        } else out.push(wire(log.append({ type: 'text', text })));
        if (key) log.addKey(key);
      } else if (block.type === 'tool_use') {
        const id = asStr(block.id) ?? `t${log.version + 1}`;
        const entry = {
          type: 'tool_use',
          id,
          name: asStr(block.name) ?? 'tool',
          input: block.input,
        };
        toolNames.set(id, entry.name);
        if (isAgentTool(entry.name)) agentTouched = true;
        const pos = toolPos.get(id);
        if (pos !== undefined && log.get(pos)) out.push(wire(log.update(pos, entry)));
        else {
          const e = log.append(entry);
          toolPos.set(id, e.pos);
          out.push(wire(e));
        }
        open.add(id);
        if (key) log.addKey(key);
      }
    });
  }

  function user(out, ev, notices) {
    const msg = ev.message;
    if (!isRec(msg) || ev.isMeta === true) return;
    const content = msg.content;
    const text = typeof content === 'string' ? content : userBlocksText(content);
    // Claude replays the output of a local command (for example `/model`) as a user event: not a message.
    if (ev.isReplay === true && /^\s*<local-command-stdout>/.test(text)) return;
    if (text.trim() === INTERRUPTED_TEXT) {
      notice(out, 'info', INTERRUPTED_NOTICE);
      return;
    }
    // A background agent or shell finished: one line, as a reload shows it (transcript.mjs).
    const task = taskNotificationText(text);
    if (task) {
      agentTouched = true;
      notice(out, 'info', task);
      return;
    }
    if (!Array.isArray(content)) return;
    content.forEach((block, bi) => {
      if (!isRec(block) || block.type !== 'tool_result') return;
      const key = asStr(ev.uuid) ? `${ev.uuid}:${bi}` : null;
      if (key && log.hasKey(key)) return;
      const resultText = toolResultText(block);
      const isError = block.is_error === true;
      const toolUseId = asStr(block.tool_use_id);
      const name = toolUseId ? toolNames.get(toolUseId) : undefined;
      if (isAgentTool(name)) agentTouched = true;
      const forThis = (kind) => notices.find((n) => n.kind === kind && n.toolUseId === toolUseId);
      let outcome;
      if (forThis('shipline-block')) outcome = 'blocked';
      else if (forThis('you-denied') || (isError && resultText.includes(DENIED_TEXT)))
        outcome = 'denied';
      const entry = { type: 'tool_result', toolUseId, text: capText(resultText), isError };
      if (outcome) entry.outcome = outcome;
      out.push(wire(log.append(entry)));
      if (key) log.addKey(key);
      if (toolUseId) open.delete(toolUseId);
      if (outcome === 'blocked') notice(out, 'blocked', resultText);
      else if (outcome === 'denied')
        notice(out, 'denied', name ? `You denied ${name}.` : 'You denied this call.');
      else if (isError && resultText.includes('No answer within'))
        notice(out, 'notice', resultText);
    });
  }

  function result(out, ev) {
    const text = asStr(ev.result) ?? '';
    const isError = ev.is_error === true || (asStr(ev.subtype) ?? '').startsWith('error');
    // The usage-limit message is its own `usage-limit` notice (chat.mjs annotate); any other error text that
    // repeats the last assistant text is not shown twice.
    const lastText = log.findLast((e) => e.type === 'text');
    const repeated = Boolean(lastText) && lastText.text.trim() === text.trim();
    if (isError && text) {
      if (!isUsageLimit(text) && !repeated) notice(out, 'info', text);
    } else if (isError) {
      // The result that follows an interrupt has no text and nothing to report beyond the notice before it.
      const prev = log.last();
      const afterInterrupt =
        ev.subtype === 'error_during_execution' &&
        prev &&
        prev.type === 'notice' &&
        prev.text === INTERRUPTED_NOTICE;
      if (!afterInterrupt) notice(out, 'info', `Turn ended: ${asStr(ev.subtype) ?? 'error'}`);
    }
    // Any partial that never got its final message stops being "streaming".
    for (const pos of streams.values()) {
      const cur = log.get(pos);
      if (cur && cur.streaming)
        out.push(wire(log.update(pos, { streaming: undefined, done: undefined })));
    }
    streams.clear();
    out.push(wire(log.append({ type: 'result', result: resultSummary(ev) })));
  }

  const folder = {
    // `notices` is what chat.mjs's annotate() found in the event (hook messages, guard blocks, your denials).
    ingest(ev, notices = []) {
      const out = [];
      for (const n of notices)
        if (n.kind === 'reminder' || n.kind === 'notice') notice(out, n.kind, n.text);
        else if (n.kind === 'usage-limit')
          out.push(
            wire(
              log.append({
                type: 'notice',
                level: 'usage-limit',
                text: n.text,
                resetAt: n.resetAt ?? null,
              }),
            ),
          );
      // Sub-agent traffic (parent_tool_use_id set) stays out of the main timeline.
      const sidechain = ev.parent_tool_use_id != null;
      if (sidechain) agentTouched = true;
      switch (ev.type) {
        case 'stream_event':
          if (!sidechain) streamPartial(out, ev.event);
          break;
        case 'assistant':
          if (!sidechain) assistant(out, ev);
          break;
        case 'user':
          if (!sidechain) user(out, ev, notices);
          break;
        case 'result':
          result(out, ev);
          out.push(...folder.cancelOpen());
          break;
        default:
      }
      if (agentTouched) {
        agentTouched = false;
        if (onAgentActivity) onAgentActivity();
      }
      return out;
    },

    // A message the server wrote to claude's stdin (from a tab or the queue).
    echo(text, imgs, from) {
      const e = log.append(
        { type: 'user', text, from },
        { images: imgs && imgs.length ? imgs : undefined },
      );
      return [wire(e)];
    },

    // Marks the tool calls that never got a result as cancelled (turn ended, interrupted, chat stopped or crashed).
    cancelOpen() {
      if (open.size === 0) return [];
      const ids = [...open];
      open.clear();
      return [wire(log.append({ type: 'tools_cancelled', ids }))];
    },
  };
  return folder;
}

// Claude Code tells the session that a background task (an agent, a shell) stopped with a user message holding a
// `<task-notification>` block. It is not something the user typed: shown as one line, its <summary> (or a fallback).
const TASK_NOTIFICATION = /^\s*<task-notification>([^]*?)(?:<\/task-notification>|$)/;
export function taskNotificationText(text) {
  const m = typeof text === 'string' ? TASK_NOTIFICATION.exec(text) : null;
  if (!m) return null;
  const summary = /<summary>([^]*?)<\/summary>/.exec(m[1]);
  return summary && summary[1].trim() ? summary[1].trim() : 'A background task finished.';
}

function userBlocksText(content) {
  if (!Array.isArray(content)) return '';
  return content
    .filter((b) => isRec(b) && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n');
}
