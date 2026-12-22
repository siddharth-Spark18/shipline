// `claude -p --output-format stream-json` lines and the helpers that read them. Ported from the v1 hub (removed).
// Node 20+, no dependencies.

// Event types the chat forwards. A valid JSON line with another `type` is logged and skipped.
export const KNOWN_TYPES = new Set(['system', 'assistant', 'user', 'result', 'stream_event']);

// Verified 2026-11-05 (claude 2.1.317): the guard's denial arrives as a tool_result with is_error: true and the
// text `PreToolUse:Edit hook error: Shipline (…): …`, so the `Shipline (` prefix is inside the first 300 characters.
export const GUARD_DENIAL_PATTERN = /Shipline (?:\(|rail )/;
const GUARD_DENIAL_WINDOW = 300;

// Verified 2026-11-05 (claude 2.1.317): a hook's systemMessage arrives as its own event,
// {type:'system', subtype:'informational', level:'notice', content:'<Event>:<Tool> says: <message>'}. There is no
// hook_response event for PreToolUse.
const INFORMATIONAL_PREFIX = /^[A-Za-z]+(?::[^\s:]+)? says: /;
const FAIL_OPEN_PATTERN = /^Shipline: ignoring a problem and continuing without enforcement/;
const LOST_TASK_PATTERN = /^Shipline: branch .* isn't tracking it/s;

const USAGE_LIMIT =
  /(usage limit|rate limit|limit reached|5-hour limit|weekly limit|hit your [\w -]*limit)/i;

// { ok: true, event } | { ok: false, error, line } | { skip: true } for a blank line.
export function parseLine(line) {
  const trimmed = String(line).trim();
  if (!trimmed) return { skip: true };
  try {
    const parsed = JSON.parse(trimmed);
    if (!parsed || typeof parsed !== 'object' || typeof parsed.type !== 'string') {
      return { ok: false, error: 'event has no string "type"', line };
    }
    return { ok: true, event: parsed };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'invalid JSON', line };
  }
}

// The line written to stdin with --input-format stream-json. Image blocks come first, then the text block
// (left out when the text is empty). `images` is [{ media_type, data }] with base64 data.
// `documents` are ready `document` blocks (a folderless chat's attached files): they go after the images and before the text.
export function userMessage(text, images = [], documents = []) {
  const content = images.map((i) => ({
    type: 'image',
    source: { type: 'base64', media_type: i.media_type, data: i.data },
  }));
  content.push(...documents);
  if (text || content.length === 0) content.push({ type: 'text', text });
  return JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n';
}

export const isInit = (e) => !!e && e.type === 'system' && e.subtype === 'init';
export const isResult = (e) => !!e && e.type === 'result';

// A string, or a `result` event (its `result` text).
export function isUsageLimit(textOrEvent) {
  const text = typeof textOrEvent === 'string' ? textOrEvent : textOrEvent && textOrEvent.result;
  return typeof text === 'string' && USAGE_LIMIT.test(text);
}

// Claude's usage-limit text comes in two forms (the second seen in real session files, 2026-12):
//   "<message>|<epoch seconds>"                                  (older builds; the test fixture)
//   "You've hit your 5-hour limit · resets 5:40pm (Asia/Calcutta)"
//   "You've hit your weekly limit · resets Dec 10 at 2:30am (Asia/Calcutta)"
const EPOCH_FORM = /^([^]*?)\s*\|\s*(\d{9,13})\s*$/;
const RESETS_FORM =
  /resets\s+(?:([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2})\s+at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)(?:\s*\(([A-Za-z0-9_+\-/]+)\))?/i;
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

// The wall-clock fields of an instant in a time zone (undefined: this computer's). Throws RangeError for an unknown zone.
function zonedParts(ms, zone) {
  const f = new Intl.DateTimeFormat('en-US', {
    ...(zone ? { timeZone: zone } : {}),
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  });
  const p = {};
  for (const part of f.formatToParts(new Date(ms))) p[part.type] = Number(part.value);
  return p;
}

// The instant at which the wall clock of `zone` reads y-m-d h:min.
function zonedToMs(y, m, d, h, min, zone) {
  const wall = Date.UTC(y, m - 1, d, h, min);
  let ms = wall;
  for (let i = 0; i < 2; i++) {
    const p = zonedParts(ms, zone);
    const shown = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
    ms += wall - shown;
  }
  return ms;
}

// -> { text, resetAt }: `text` is the message without any `|epoch` part; `resetAt` is an ISO time, or null when neither
// form parses (the text is then shown as is). The "resets 5:40pm (zone)" form is the next such time after `atMs`.
export function parseUsageLimit(raw, atMs = Date.now()) {
  const full = String(raw ?? '');
  const epoch = EPOCH_FORM.exec(full);
  if (epoch) {
    const n = Number(epoch[2]);
    const ms = n < 1e11 ? n * 1000 : n;
    const text = epoch[1].trim();
    return {
      text: text || full.trim(),
      resetAt: Number.isFinite(ms) ? new Date(ms).toISOString() : null,
    };
  }
  const text = full.trim();
  const m = RESETS_FORM.exec(text);
  if (!m) return { text, resetAt: null };
  let hour = Number(m[3]) % 12;
  if (m[5].toLowerCase() === 'pm') hour += 12;
  const minute = m[4] ? Number(m[4]) : 0;
  if (Number(m[3]) < 1 || Number(m[3]) > 12 || minute > 59) return { text, resetAt: null };
  try {
    const zone = m[6] || undefined;
    const now = zonedParts(atMs, zone);
    let ms;
    if (m[1]) {
      const month = MONTHS.indexOf(m[1].toLowerCase()) + 1;
      if (!month) return { text, resetAt: null };
      ms = zonedToMs(now.year, month, Number(m[2]), hour, minute, zone);
      if (ms < atMs - 24 * 3600 * 1000)
        ms = zonedToMs(now.year + 1, month, Number(m[2]), hour, minute, zone);
    } else {
      ms = zonedToMs(now.year, now.month, now.day, hour, minute, zone);
      if (ms <= atMs) ms = zonedToMs(now.year, now.month, now.day + 1, hour, minute, zone);
    }
    return { text, resetAt: Number.isFinite(ms) ? new Date(ms).toISOString() : null };
  } catch {
    return { text, resetAt: null };
  }
}

export function toolResultText(block) {
  const c = block && block.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c))
    return c
      .filter((b) => b && typeof b.text === 'string')
      .map((b) => b.text)
      .join('\n');
  return '';
}

// For a tool_result block: the guard's deny text when it is one, otherwise null.
export function guardDenial(toolResult) {
  if (!toolResult || toolResult.is_error !== true) return null;
  const text = toolResultText(toolResult);
  return GUARD_DENIAL_PATTERN.test(text.slice(0, GUARD_DENIAL_WINDOW)) ? text : null;
}

function asObject(v) {
  if (v && typeof v === 'object') return v;
  if (typeof v === 'string') {
    try {
      const p = JSON.parse(v);
      return p && typeof p === 'object' ? p : null;
    } catch {
      return null;
    }
  }
  return null;
}

// The text of a hook's systemMessage, or null. Reads the `system`/`informational` event's `content` (prefix
// stripped), otherwise the event itself or `output`/`stdout`/`data` (an object or a JSON string).
export function hookSystemMessage(event) {
  if (!event || event.type !== 'system') return null;
  if (event.subtype === 'informational' && typeof event.content === 'string' && event.content)
    return event.content.replace(INFORMATIONAL_PREFIX, '');
  for (const holder of [
    event,
    asObject(event.output),
    asObject(event.stdout),
    asObject(event.data),
  ]) {
    if (holder && typeof holder.systemMessage === 'string' && holder.systemMessage)
      return holder.systemMessage;
  }
  return null;
}

// { kind: 'reminder' | 'notice', banner?: 'fail-open' | 'lost-task' }
export function classifyHookMessage(text) {
  if (text.startsWith('Shipline reminder:')) return { kind: 'reminder' };
  if (FAIL_OPEN_PATTERN.test(text)) return { kind: 'notice', banner: 'fail-open' };
  if (LOST_TASK_PATTERN.test(text)) return { kind: 'notice', banner: 'lost-task' };
  return { kind: 'notice' };
}

// The `mcp_servers` list of a system/init event, or null for any other event (or when it has no list).
export function initMcpServers(event) {
  return isInit(event) && Array.isArray(event.mcp_servers) ? event.mcp_servers : null;
}

// system/init.mcp_servers is [{ name, status: 'connected' | 'needs-auth' | 'failed', source }].
// -> { name, status } for the Atlassian / Jira server, with status 'connected' | 'needs-auth' | 'failed' | 'missing'
// (name is null when missing), or null when there is no list yet (no system/init seen). Several matches: the first
// connected one wins, otherwise the first match.
export function jiraServer(mcpServers) {
  if (!Array.isArray(mcpServers)) return null;
  const matches = mcpServers.filter(
    (s) => s && typeof s.name === 'string' && /atlassian|jira/i.test(s.name),
  );
  if (!matches.length) return { name: null, status: 'missing' };
  // `pending` is what a claude.ai connector reports at system/init while it is still connecting (checked against
  // Claude Code 2.1.333): it is usually usable a moment later, so it counts as connected and the fetch decides.
  const usable = (s) => s.status === 'connected' || s.status === 'pending';
  const hit = matches.find((s) => s.status === 'connected') || matches.find(usable) || matches[0];
  const status = usable(hit) ? 'connected' : hit.status === 'needs-auth' ? 'needs-auth' : 'failed';
  return { name: hit.name, status };
}

// -> 'connected' | 'needs-auth' | 'failed' | 'missing', or null when there is no list yet.
export function jiraStatus(mcpServers) {
  const server = jiraServer(mcpServers);
  return server ? server.status : null;
}
