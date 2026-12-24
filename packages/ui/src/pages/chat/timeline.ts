// Turns the chat's server-ordered log entries into timeline items. The server does the conversion (live stream-json
// events and the transcript alike); this only folds entries, in pos order, into what the message list shows.
// Unknown entry types are ignored, never thrown on.

import type { ChatEntry, NoticeLevel } from '@/lib/types';

export type { NoticeLevel };

/** One tool call, as `buildItems` folds it from its tool_use and tool_result entries. */
export interface ToolItem {
  kind: 'tool';
  id: string;
  name: string;
  input: unknown;
  result?: { text: string; isError: boolean };
  outcome?: 'blocked' | 'denied';
  /** The turn ended, was interrupted, or the chat stopped before this call got a result. */
  cancelled?: boolean;
}

export type Item =
  /** `images` are image references (GET /api/chats/<id>/images/<ref>), shown lazily. */
  | { kind: 'user'; id: string; text: string; images?: string[] }
  /** An image from history, shown like a user message (it came with the user text next to it). */
  | { kind: 'image'; id: string; ref: string | null; media_type: string }
  /** A `!` command run: this page session only, never in history. `afterPos` is the log position it follows. */
  | {
      kind: 'shell';
      id: string;
      afterPos: number;
      command: string;
      startedAt?: number | string;
      output: string;
      truncated: boolean;
      running: boolean;
      code?: number | null;
      signal?: string | null;
      durationMs?: number;
    }
  | {
      kind: 'text';
      id: string;
      text: string;
      /** True while the text still comes from `stream_event` partials; the final message replaces it. */
      streaming?: boolean;
    }
  | ToolItem
  /** The agents a turn started: one card for the whole turn, at its first Task/Agent call (see `agentsItem`). */
  | AgentsItem
  /** Consecutive tool calls with no assistant text between them, shown as one quiet line that expands to its calls. */
  | ActivityItem
  /** "Worked for 32s": the end of a finished turn that ran tools. `groupIds` are that turn's activity groups. */
  | { kind: 'worked'; id: string; durationMs: number; groupIds: string[] }
  | { kind: 'notice'; id: string; level: NoticeLevel; text: string; resetAt?: string | null }
  /** A compact summary: shown as a collapsed "Conversation compacted" notice. */
  | { kind: 'compact'; id: string; text: string };

/**
 * One per turn (the span between two user messages) that started agents: `toolUseIds` are the Task/Agent calls it
 * covers, `calls` the calls themselves (their input and result stand in for an agent Claude Code has no files for).
 * `id` is the first call's id.
 */
export interface AgentsItem {
  kind: 'agents';
  id: string;
  /** The user message the turn began with (`start` before the first one). */
  turnId: string;
  toolUseIds: string[];
  calls: ToolItem[];
}

/** The tool names that start an agent. */
export const isAgentTool = (name: string): boolean => name === 'Task' || name === 'Agent';

/** What a tool call did, for the one-line summary of a group. */
export type ToolKind = 'command' | 'edit' | 'read' | 'web' | 'agent' | 'mcp' | 'other';

/** Tool name to kind. `mcp__<server>__<tool>` is `mcp` (the server's name is shown); any other name is `other` ("Used <tool>"). */
export const TOOL_KINDS: Record<string, ToolKind> = {
  Bash: 'command',
  Edit: 'edit',
  MultiEdit: 'edit',
  Write: 'edit',
  NotebookEdit: 'edit',
  Read: 'read',
  Glob: 'read',
  Grep: 'read',
  WebSearch: 'web',
  WebFetch: 'web',
  Agent: 'agent',
  Task: 'agent',
};

export const kindOfTool = (name: string): ToolKind =>
  TOOL_KINDS[name] ?? (name.startsWith('mcp__') ? 'mcp' : 'other');

/** The MCP server a tool belongs to, as it reads in a summary: Atlassian and Jira servers are "Jira". */
export function mcpServerLabel(toolName: string): string {
  const server = /^mcp__(.+?)__/.exec(toolName)?.[1] ?? toolName;
  if (/atlassian|jira/i.test(server)) return 'Jira';
  return (
    server
      .replace(/^claude_ai_/i, '')
      .replace(/[_-]+/g, ' ')
      .trim() || server
  );
}

// Shipline's own tools (the relay's MCP server) read as what they did, never as their internal names.
const SHIPLINE_TOOL_LABELS: Record<string, string> = {
  mcp__shipline_ui__request_project: 'Asked to create a project',
  mcp__shipline_ui__commit_workflow: 'Asked to commit the workflow',
  mcp__shipline_ui__propose_commands: 'Suggested commands for the project',
  mcp__shipline_ui__request_test_run: 'Asked to approve the test commands',
  mcp__shipline_ui__offer_fresh_chat: 'Offered a fresh chat',
};

const spaced = (s: string) => s.replace(/[_-]+/g, ' ').trim();

/**
 * The label of a tool row: Shipline's own tools read as what they did, any other `mcp__<server>__<tool>` as "<tool>
 * (<server>)" with the underscores turned into spaces, and every other tool by its name.
 */
export function toolLabel(name: string): string {
  const own = SHIPLINE_TOOL_LABELS[name];
  if (own) return own;
  const m = /^mcp__(.+?)__(.+)$/.exec(name);
  return m ? `${spaced(m[2])} (${spaced(m[1])})` : name;
}

/** A group of tool calls. `kinds` keep the order each first appeared in; `flags` list the blocked or denied outcomes. */
export interface ActivityItem {
  kind: 'activity';
  id: string;
  tools: ToolItem[];
  /** Distinct kind keys in order of first appearance (`command`, `edit`, `mcp:Jira`, `other:TodoWrite`, ...). */
  kinds: string[];
  /** The first kind, for the icon. */
  first: ToolKind;
  summary: string;
  flags: ('blocked' | 'denied')[];
  /** A call has no result yet and was not cancelled. */
  running: boolean;
}

const plural = (n: number, one: string, many: string) => (n === 1 ? one : `${n} ${many}`);

/** Longest command a "Ran <command>" phrase names. */
const COMMAND_CHARS = 60;

/** The first line of a finished Bash call's command, cut to 60 characters ("npm test"); '' when it has none or is unfinished. */
function finishedCommand(t: ToolItem): string {
  if (!t.result || !isRec(t.input)) return '';
  const line = (asStr(t.input.command) ?? '').split('\n')[0].trim();
  return line.length > COMMAND_CHARS ? `${line.slice(0, COMMAND_CHARS - 1)}…` : line;
}

const editedPath = (input: unknown): string => {
  if (!isRec(input)) return '';
  return asStr(input.file_path) ?? asStr(input.notebook_path) ?? '';
};

/**
 * "Ran 3 commands, edited 2 files": one phrase per kind in the order they first appear, joined with commas. A single finished
 * command names itself ("Ran npm test") instead of "Ran a command".
 */
export function summarizeTools(tools: ToolItem[]): { kinds: string[]; summary: string } {
  const order: string[] = [];
  const count = new Map<string, number>();
  const files = new Map<string, Set<string>>();
  const names = new Map<string, string>();
  for (const t of tools) {
    const kind = kindOfTool(t.name);
    const key = SHIPLINE_TOOL_LABELS[t.name]
      ? `shipline:${t.name}`
      : kind === 'mcp'
        ? `mcp:${mcpServerLabel(t.name)}`
        : kind === 'other'
          ? `other:${t.name}`
          : kind;
    if (!count.has(key)) order.push(key);
    count.set(key, (count.get(key) ?? 0) + 1);
    names.set(key, key.slice(key.indexOf(':') + 1));
    if (kind === 'edit') {
      const set = files.get(key) ?? new Set<string>();
      set.add(editedPath(t.input) || t.id);
      files.set(key, set);
    }
  }
  const phrases = order.map((key) => {
    const n = count.get(key) ?? 1;
    if (key === 'command') {
      const only =
        n === 1 ? finishedCommand(tools.find((t) => kindOfTool(t.name) === 'command')!) : '';
      return only ? `Ran ${only}` : `Ran ${plural(n, 'a command', 'commands')}`;
    }
    if (key === 'edit') return `Edited ${plural(files.get(key)?.size ?? n, 'a file', 'files')}`;
    if (key === 'read') return `Read ${plural(n, 'a file', 'files')}`;
    if (key === 'web') return 'Searched the web';
    if (key === 'agent') return `Ran ${plural(n, 'an agent', 'agents')}`;
    if (key.startsWith('shipline:')) return SHIPLINE_TOOL_LABELS[key.slice('shipline:'.length)];
    return `Used ${names.get(key)}`;
  });
  const summary = phrases
    .map((p, i) => (i === 0 ? p : p.charAt(0).toLowerCase() + p.slice(1)))
    .join(', ');
  return { kinds: order, summary };
}

function makeActivity(tools: ToolItem[]): ActivityItem {
  const { kinds, summary } = summarizeTools(tools);
  const flags: ActivityItem['flags'] = [];
  if (tools.some((t) => t.outcome === 'blocked')) flags.push('blocked');
  if (tools.some((t) => t.outcome === 'denied')) flags.push('denied');
  return {
    kind: 'activity',
    id: `a:${tools[0].id}`,
    tools,
    kinds,
    first: kindOfTool(tools[0].name),
    summary,
    flags,
    running: tools.some((t) => !t.result && !t.cancelled),
  };
}

/** A question to the developer is a conversation line of its own, never part of a group. */
// A plain boolean, not a type guard: a guard would narrow tool items out of the false branch, where agent calls are handled.
const isGroupable = (it: Item): boolean =>
  it.kind === 'tool' && it.name !== 'AskUserQuestion' && !isAgentTool(it.name);

/**
 * Folds runs of consecutive tool items into activity items. A `worked` placeholder (one per finished turn, from its
 * result) keeps its place only when the turn ran tools, and then lists that turn's groups.
 */
function groupActivity(items: Item[]): Item[] {
  const out: Item[] = [];
  let run: ToolItem[] = [];
  let turnGroups: string[] = [];
  let turnId = 'start';
  let turnAgents: AgentsItem | null = null;
  const flush = () => {
    if (run.length === 0) return;
    const a = makeActivity(run);
    turnGroups.push(a.id);
    out.push(a);
    run = [];
  };
  for (const it of items) {
    if (isGroupable(it)) {
      run.push(it as ToolItem);
      continue;
    }
    flush();
    if (it.kind === 'tool' && isAgentTool(it.name)) {
      // The first agent call of a turn makes the card; later ones in the same turn join it.
      if (turnAgents) {
        turnAgents.toolUseIds.push(it.id);
        turnAgents.calls.push(it);
      } else {
        turnAgents = { kind: 'agents', id: it.id, turnId, toolUseIds: [it.id], calls: [it] };
        out.push(turnAgents);
      }
      continue;
    }
    if (it.kind === 'worked') {
      if (turnGroups.length > 0) out.push({ ...it, groupIds: turnGroups });
      turnGroups = [];
      continue;
    }
    if (it.kind === 'user') {
      turnGroups = [];
      turnId = it.id;
      turnAgents = null;
    }
    out.push(it);
  }
  flush();
  return out;
}

export interface ChatResult {
  costUsd?: number;
  durationMs?: number;
  turns?: number;
  inputTokens?: number;
  outputTokens?: number;
  isError: boolean;
}

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
const asStr = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

/** Epoch ms from a number (ms or s) or a date string. NaN when unreadable. */
export function toMs(v: number | string): number {
  if (typeof v === 'number') return v < 1e11 ? v * 1000 : v;
  return Date.parse(v);
}

/** The cost/usage line source: the last `result` entry. */
export function lastResult(entries: ChatEntry[]): ChatResult | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    if (e.type === 'result') return e.result;
  }
  return null;
}

/**
 * The items for a chat: its log entries folded in pos order (a tool_result joins its tool_use, a tools_cancelled
 * entry marks the calls that never got a result), with the page session's `!` command blocks after the position they were
 * started at. Never dedupes by text: a repeated "yes" is two messages.
 */
export function buildItems(
  entries: ChatEntry[],
  shells: Extract<Item, { kind: 'shell' }>[] = [],
): Item[] {
  const out: Item[] = [];
  const toolAt = new Map<string, number>();
  let s = 0;
  const flushShells = (pos: number) => {
    while (s < shells.length && shells[s].afterPos <= pos) out.push(shells[s++]);
  };
  if (entries.length > 0) flushShells(entries[0].pos - 1);
  for (const e of entries) {
    switch (e.type) {
      case 'user':
        out.push({
          kind: 'user',
          id: `e${e.pos}`,
          text: e.text,
          ...(e.images && e.images.length > 0 ? { images: e.images } : {}),
        });
        break;
      case 'image':
        out.push({ kind: 'image', id: `e${e.pos}`, ref: e.ref, media_type: e.media_type });
        break;
      case 'text':
        if (e.text.trim() || e.streaming)
          out.push({
            kind: 'text',
            id: `e${e.pos}`,
            text: e.text,
            ...(e.streaming && !e.done ? { streaming: true } : {}),
          });
        break;
      case 'tool_use': {
        const at = toolAt.get(e.id);
        const item: ToolItem = { kind: 'tool', id: e.id, name: e.name, input: e.input };
        if (at !== undefined) out[at] = { ...(out[at] as Item), ...item };
        else {
          toolAt.set(e.id, out.length);
          out.push(item);
        }
        break;
      }
      case 'tool_result': {
        const at = toolAt.get(e.toolUseId);
        const tool = at === undefined ? undefined : out[at];
        if (tool && tool.kind === 'tool')
          out[at as number] = {
            ...tool,
            result: { text: e.text, isError: e.isError },
            outcome: e.outcome,
            cancelled: undefined,
          };
        break;
      }
      case 'tools_cancelled':
        for (const id of e.ids) {
          const at = toolAt.get(id);
          const tool = at === undefined ? undefined : out[at];
          if (tool && tool.kind === 'tool' && !tool.result)
            out[at as number] = { ...tool, cancelled: true };
        }
        break;
      case 'notice':
        out.push({
          kind: 'notice',
          id: `e${e.pos}`,
          level: e.level,
          text: e.text,
          resetAt: e.resetAt,
        });
        break;
      case 'compact':
        out.push({ kind: 'compact', id: `e${e.pos}`, text: e.text });
        break;
      case 'result':
        // The end of a turn: groupActivity keeps this only when the turn ran tools.
        if (typeof e.result.durationMs === 'number' && Number.isFinite(e.result.durationMs))
          out.push({
            kind: 'worked',
            id: `e${e.pos}`,
            durationMs: e.result.durationMs,
            groupIds: [],
          });
        break;
      default:
        break; // unknown types: nothing to show here
    }
    flushShells(e.pos);
  }
  while (s < shells.length) out.push(shells[s++]);
  return groupActivity(out);
}

/** The user messages, for the minimap: one tick each, with the first line of the text. */
export function userAnchors(items: Item[]): { id: string; label: string }[] {
  const out: { id: string; label: string }[] = [];
  for (const it of items) {
    if (it.kind !== 'user') continue;
    const first = it.text.split('\n').find((l) => l.trim() !== '') ?? '';
    out.push({ id: it.id, label: first.trim() || 'Image' });
  }
  return out;
}

function clip(s: string, n = 200): string {
  return s.length > n ? `${s.slice(0, n)}...` : s;
}

/** One-line description of a tool call's input. */
export function inputSummary(name: string, input: unknown): string {
  if (typeof input === 'string') return clip(input);
  if (!isRec(input)) return '';
  const pick = (...keys: string[]) => {
    for (const k of keys) {
      const v = asStr(input[k]);
      if (v) return clip(v.split('\n')[0]);
    }
    return '';
  };
  switch (name) {
    case 'Bash':
      return pick('command');
    case 'Read':
    case 'Edit':
    case 'MultiEdit':
    case 'Write':
    case 'NotebookEdit':
      return pick('file_path', 'notebook_path');
    case 'Grep':
    case 'Glob':
      return pick('pattern');
    case 'WebFetch':
      return pick('url');
    case 'WebSearch':
      return pick('query');
    case 'Task':
      return pick('description');
    default:
      return pick('command', 'file_path', 'path', 'pattern', 'description');
  }
}
