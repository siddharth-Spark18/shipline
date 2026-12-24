// The chat process manager: one `claude` child per active chat, its lock, stream and stop path.
// Node 20+, no dependencies.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { createAgents } from './agents.mjs';
import {
  attachedBlock,
  chatAttachmentsDir,
  describePending,
  ensureChatDir,
  inlineDocuments,
  inlineTotals,
  markQueued,
  moveToChat,
  readPending,
} from './attachments.mjs';
import { createBackgroundTasks } from './background-tasks.mjs';
import { createChatLog, createFolder, DEFAULT_PAGE } from './chat-log.mjs';
import { MCP_TOOL_TIMEOUT_ENV, buildArgs, findClaude, startSpec } from './claude.mjs';
import {
  EFFORT_LEVELS,
  controlRequest,
  modeFromControl,
  parseControlResponse,
  pickContext,
  pickEffort,
  pickModels,
  readDefaults,
  requests,
  writeDefaults,
} from './controls.mjs';
import { HttpError } from './http.mjs';
import { readChatDefaults } from './preferences.mjs';
import { removeChatSettings } from '../machine.mjs';
import { stateDir } from '../store.mjs';
import { log } from './log.mjs';
import { autoDev, autoDevResult, stop as stopDevServer } from './dev-server.mjs';
import { stopAll as stopShells } from './shell.mjs';
import {
  acquireLock,
  addChat,
  addTaskDir,
  getChat,
  lockHeldMessage,
  releaseLock,
  updateChat,
} from './sessions.mjs';
import {
  KNOWN_TYPES,
  classifyHookMessage,
  guardDenial,
  hookSystemMessage,
  isInit,
  isResult,
  isUsageLimit,
  parseLine,
  parseUsageLimit,
  userMessage,
} from './stream.mjs';
import { readEntries, transcriptSignature } from './transcript.mjs';
import { watchState } from './watch.mjs';

const STDERR_TAIL_BYTES = 4096;
const KILL_AFTER_MS = 5000;
const EXIT_GRACE_MS = 1000;
const TITLE_LIMIT = 60;
const lostTaskBannerId = (chatId) => `lost-task:${chatId}`;
const ORPHAN_CHECK_MS = 400; // after claude exits: lets processes that handle SIGTERM finish dying
const ORPHAN_POLL_MS = 2000; // while the notice is shown: has the group emptied by itself?
const CONTROL_TIMEOUT_MS = 10_000; // a control_request that gets no control_response
const INTERRUPT_RESULT_MS = 10_000; // after an accepted interrupt: no result by then, so the turn is ended here
const TRUST_MESSAGE = /this workspace has not been trusted/;
const TRUST_PATH = /projects\["([^"]+)"\]/;
const CONTROL_LABEL = { model: 'model', effort: 'effort', permissionMode: 'mode' };
const CONTROL_KEYS = Object.keys(CONTROL_LABEL);
const ASK_TIMEOUT_MS = 120_000; // `ask`: Claude's answer to a message sent by the server itself
const MAX_LOGS = 12; // chat logs kept in memory; the one of a running chat is never dropped

const pickKeys = (o) => {
  const out = {};
  for (const k of CONTROL_KEYS) if (o && o[k]) out[k] = o[k];
  return out;
};

// Shown above the composer when a chat could not start in the mode that was asked for.
const AUTO_UNAVAILABLE_NOTE =
  "Auto isn't available for this account or model, so this chat asks before using tools.";
// Added to a failed start that was asked to run in Auto (the account may not have it).
const AUTO_START_HINT =
  "If your account doesn't support Auto, set the default mode to Manual in Settings > General > New chats.";
const EFFORT_NAME = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' };

// Fits the picks to what the cached model list says the model can do: Auto on a model without it starts in Manual, and
// an effort the model doesn't support is lowered to the highest one it does (left out when it takes none). With no cached
// entry (the first chat ever) the picks pass as they are. -> { picks, note } (note is a line for the UI, or null).
export function fitPicks(picks, models) {
  const out = { ...picks };
  const notes = [];
  const m = out.model ? (models || []).find((x) => x && x.value === out.model) : null;
  if (m) {
    const name = m.displayName || m.value;
    if (out.permissionMode === 'auto' && m.supportsAutoMode === false) {
      out.permissionMode = 'manual';
      notes.push(`${name} doesn't support Auto, so this chat asks before using tools.`);
    }
    if (out.effort) {
      if (m.supportsEffort === false) {
        delete out.effort;
        notes.push(`${name} doesn't take an effort level, so none is set.`);
      } else if (m.supportedEffortLevels.length && !m.supportedEffortLevels.includes(out.effort)) {
        const want = EFFORT_LEVELS.indexOf(out.effort);
        const lower = EFFORT_LEVELS.filter(
          (l, i) => i <= want && m.supportedEffortLevels.includes(l),
        );
        const fit = lower.length ? lower[lower.length - 1] : m.supportedEffortLevels[0];
        notes.push(
          `${name} doesn't support ${EFFORT_NAME[out.effort]} effort, so this chat starts at ${EFFORT_NAME[fit]}.`,
        );
        out.effort = fit;
      }
    }
  }
  return { picks: out, note: notes.length ? notes.join(' ') : null };
}

// Signals a process group (POSIX, the child leads its own group) or tree (Windows). `child` is the fallback handle.
export function killProcessTree(pid, signal, child) {
  if (!pid) return;
  if (process.platform === 'win32') {
    // No process groups on Windows: taskkill /T takes down the whole tree (the shell and the claude under it).
    // The polite stop often needs /F for console-less processes, so a stop usually takes the full 5 s.
    try {
      const args = ['/PID', String(pid), '/T'];
      if (signal === 'SIGKILL') args.push('/F');
      const tk = spawn('taskkill', args, { stdio: 'ignore', windowsHide: true });
      tk.on('error', () => {});
      tk.unref();
    } catch {
      // Already gone.
    }
    return;
  }
  try {
    process.kill(-pid, signal);
  } catch {
    try {
      if (child) child.kill(signal);
    } catch {
      // Already gone.
    }
  }
}

// The text of a tool_result block (a string, or a list of { type: 'text', text } blocks).
const toolResultText = (b) =>
  typeof b.content === 'string'
    ? b.content
    : Array.isArray(b.content)
      ? b.content.map((x) => (x && typeof x.text === 'string' ? x.text : '')).join('\n')
      : '';

export const resumeCommand = (id) => `claude --resume ${id}`;

// POSIX: does the process group still have members? (EPERM means it has, owned by someone else.)
function groupAlive(pgid) {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (e) {
    return Boolean(e && e.code === 'EPERM');
  }
}

// The attachment folders (that still exist) of the chats a chat continues, nearest first, following `continued_from`.
function earlierChatDirs(rootDir, from) {
  const dirs = [];
  const seen = new Set();
  let id = from;
  while (id && !seen.has(id) && seen.size < 10) {
    seen.add(id);
    const dir = chatAttachmentsDir(id);
    if (existsSync(dir)) dirs.push(dir);
    const entry = getChat(rootDir, id);
    id = entry && entry.continued_from;
  }
  return dirs;
}

export function createChats(app) {
  const root = app.repo.root;
  let active = null;
  const emit = (payload) => app.hub.send('chat', payload);
  // Chats that stopped with an error nobody has looked at yet (in memory, so a restart clears it): they count as
  // "waiting for you". Set when a chat ends with a fatal event, cleared when the chat is opened (markSeen).
  const errorUnseen = new Set();
  const changed = () => {
    if (app.changed) app.changed();
  };
  // chatId -> { pgid, poll }: processes left running in a stopped chat's group (POSIX), until killed or gone.
  const orphans = new Map();
  // chatId -> { mcpServers, slashCommands, terminalSlashCommands } from the chat's last system/init. Kept after the
  // chat ends (until the server stops) so the Jira notice and the command list still work.
  const inits = new Map();
  // { at, mcpServers } of the most recent system/init of any chat, for the Jira ticket picker's detection.
  let latestInit = null;
  // chatId -> { log, folder, sig, live }: the ordered log of each chat opened or run since the server started. A chat that is
  // not running keeps its log only while its transcript file is unchanged (sig), so a terminal session in between
  // shows up on the next open.
  const logs = new Map();
  // chatId -> { id, text, images, files }: the one message typed ahead while the chat works. In memory; it outlives the
  // chat's process (an ended chat shows it as "not sent"), not the server.
  const queues = new Map();
  let queueSeq = 0;
  // chatId -> { resolve, reject, timer }: an `ask` waiting for the end of its turn (the brief a folderless chat writes).
  const asks = new Map();

  const state = (id) => (active && active.id === id ? active : null);

  // The agents (sub-agents) of each chat, read from Claude Code's files (agents.mjs). A chat's list is re-read while one of
  // its agents runs and a tab is connected; `agents` events carry it. The process is alive while the chat is not
  // stopping or done: an agent still unfinished after that is "stopped".
  const agents = createAgents({
    root,
    send: (payload) => app.hub.send('agents', payload),
    open: () => app.hub.size() > 0,
    alive: (chatId) => {
      const c = state(chatId);
      return Boolean(c && !c.done && !c.stopping);
    },
  });

  // The background commands of each chat, read from the chat's own session file (background-tasks.mjs). annotate() calls
  // `background.activity(id)` for a background Bash call, its result and a task notification; `background` events carry
  // the list when it changed.
  const background = createBackgroundTasks({
    root,
    send: (payload) => app.hub.send('background', payload),
    open: () => app.hub.size() > 0,
    alive: (chatId) => {
      const c = state(chatId);
      return Boolean(c && !c.done && !c.stopping);
    },
  });

  function buildLog(id, { running, busy }) {
    const t = readEntries(root, id, { running, busy, withTimes: true });
    const known = getChat(root, id);
    const log = createChatLog({
      history: t.unavailable ? [] : t.entries,
      usageLimit: known && known.usageLimit ? known.usageLimit : null,
    });
    return {
      log,
      folder: createFolder(log, { onAgentActivity: () => agents.activity(id) }),
      sig: transcriptSignature(root, id),
      live: running,
      unavailable: Boolean(t.unavailable),
    };
  }

  function rememberLog(id, entry) {
    logs.delete(id);
    logs.set(id, entry);
    for (const [other, e] of logs) {
      if (logs.size <= MAX_LOGS) break;
      if (!e.live && other !== id) logs.delete(other);
    }
  }

  // The log of a chat: the running one's, or one built from its transcript (reused while the file is unchanged).
  function logFor(id) {
    const cached = logs.get(id);
    if (cached && (cached.live || cached.sig === transcriptSignature(root, id))) {
      rememberLog(id, cached);
      return cached;
    }
    const fresh = buildLog(id, { running: false, busy: false });
    rememberLog(id, fresh);
    return fresh;
  }

  // Sends a `chat` event; `changes` are the log entries it created or changed (the tab folds them in by pos).
  function emitChat(chat, payload, changes) {
    const entry = logs.get(chat.id);
    if (changes && changes.length && entry) {
      payload.epoch = entry.log.epoch;
      payload.entries = changes;
      app.hub.send('chat', payload, `${app.id}:${chat.id}:${entry.log.epoch}:${entry.log.version}`);
    } else emit(payload);
  }

  // Tool calls that never got a result are marked cancelled: the turn ended, was interrupted, or the chat stopped.
  function cancelOpenTools(chat) {
    const entry = logs.get(chat.id);
    if (!entry) return;
    const changes = entry.folder.cancelOpen();
    if (changes.length)
      emitChat(chat, { chatId: chat.id, kind: 'tools_cancelled', ids: changes[0].ids }, changes);
  }

  const queueView = (q) =>
    q
      ? { id: q.id, text: q.text, images: q.images.length, files: describePending(q.files || []) }
      : null;
  const emitQueue = (chatId) =>
    emit({ chatId, kind: 'queue', queue: queueView(queues.get(chatId)) });

  function clearOrphans(chatId, announce) {
    const o = orphans.get(chatId);
    if (!o) return;
    clearInterval(o.poll);
    clearTimeout(o.first);
    orphans.delete(chatId);
    if (announce) emit({ chatId, kind: 'orphans-cleared' });
  }

  // After a Stop: once claude is gone, tell the UI if anything it started still runs in its process group.
  function watchOrphans(chatId, pgid) {
    clearOrphans(chatId, false);
    const o = { pgid, poll: null, first: null };
    orphans.set(chatId, o);
    o.first = setTimeout(() => {
      if (orphans.get(chatId) !== o) return;
      if (!groupAlive(pgid)) {
        orphans.delete(chatId);
        return;
      }
      emit({ chatId, kind: 'orphans', pgid });
      o.poll = setInterval(() => {
        if (!groupAlive(pgid)) clearOrphans(chatId, true);
      }, ORPHAN_POLL_MS);
      o.poll.unref();
    }, ORPHAN_CHECK_MS);
    o.first.unref();
  }

  // Sets busy and busySince together and tells the UI (SSE `busy`) when busy changed.
  function setBusy(chat, busy) {
    clearTimeout(chat.interruptTimer);
    const was = chat.busy;
    chat.busy = busy;
    chat.busySince = busy ? new Date().toISOString() : null;
    if (was !== busy) emit({ chatId: chat.id, kind: 'busy', busy, busySince: chat.busySince });
  }

  // Reads <store>/state/<id>.json (written by stage.mjs start or resume) and stores its task_dir as the chat's current
  // task, adding it to task_dirs when the chat hasn't worked on it yet.
  function bindTask(chat) {
    let taskDir = null;
    try {
      const j = JSON.parse(readFileSync(path.join(stateDir(root), `${chat.id}.json`), 'utf8'));
      if (j && typeof j.task_dir === 'string') taskDir = j.task_dir;
    } catch {
      return;
    }
    if (!taskDir || taskDir === chat.taskDir) return;
    chat.taskDir = taskDir;
    addTaskDir(root, chat.id, taskDir);
    updateChat(root, chat.id, { task_dir: taskDir });
    emit({ chatId: chat.id, kind: 'task', taskDir });
    // The session is tracking a task now: "Task not tracked" no longer applies.
    app.removeBanner(lostTaskBannerId(chat.id));
  }

  // Turns one stream event into the SSE payload, adding `notices` for what the UI labels.
  function annotate(chat, event) {
    const notices = [];
    if (event.type === 'assistant' && event.message && Array.isArray(event.message.content)) {
      for (const b of event.message.content)
        if (b && b.type === 'tool_use' && b.id) {
          chat.toolNames.set(b.id, b.name);
          // Claude starting the dev server: Preview starts (or adopts) it. Never blocks or throws.
          if (b.name === 'Bash') void autoDev({ app, onEvent: emit }, chat, b);
          if (b.name === 'Bash' && b.input && b.input.run_in_background === true)
            background.activity(chat.id);
        }
    }
    if (event.type === 'user' && event.message && Array.isArray(event.message.content)) {
      for (const b of event.message.content) {
        if (!b || b.type !== 'tool_result') continue;
        void autoDevResult({ app, onEvent: emit }, chat, b.tool_use_id, toolResultText(b));
        if (chat.toolNames.get(b.tool_use_id) === 'Bash' && /background/i.test(toolResultText(b)))
          background.activity(chat.id);
        const text = guardDenial(b);
        if (text) notices.push({ kind: 'shipline-block', toolUseId: b.tool_use_id, text });
        else if (app.prompts.takeDenied(chat.id, b.tool_use_id, chat.toolNames.get(b.tool_use_id)))
          notices.push({ kind: 'you-denied', toolUseId: b.tool_use_id });
      }
    }
    // A background command ended: its notification comes as a stream event (a user or system message).
    if (
      (event.type === 'user' || event.type === 'system') &&
      JSON.stringify(event).includes('<task-notification>')
    )
      background.activity(chat.id);
    const hook = hookSystemMessage(event);
    if (hook) {
      const c = classifyHookMessage(hook);
      notices.push({ kind: c.kind, text: hook });
      // The lost-task banner is per chat, so binding one chat's task takes away only that chat's banner.
      if (c.banner)
        app.addBanner({
          id: c.banner === 'lost-task' ? lostTaskBannerId(chat.id) : c.banner,
          kind: c.banner,
          text: hook,
        });
    }
    if (isResult(event) && isUsageLimit(event)) {
      // Saved on the chat (the transcript never holds it) so a rebuilt log and a restart still show it; resetAt is
      // worked out once, here, from the time the result arrived.
      const at = new Date().toISOString();
      const parsed = parseUsageLimit(String(event.result), Date.parse(at));
      const record = { at, text: parsed.text, resetAt: parsed.resetAt };
      updateChat(root, chat.id, { usageLimit: record });
      if (app.noteUsageLimit) app.noteUsageLimit(chat.id, record);
      notices.push({ kind: 'usage-limit', text: record.text, resetAt: record.resetAt });
    }
    return notices;
  }

  function onLine(chat, line) {
    if (chat.stopping || chat.done) return;
    const r = parseLine(line);
    if (r.skip) return;
    if (!r.ok) {
      // Not valid stream-json: stop, and show how to continue in a terminal.
      log('stream-parse-error', { chatId: chat.id, error: r.error });
      chat.fatal = { kind: 'fatal', reason: 'parse', resumeCommand: resumeCommand(chat.id) };
      stopChat(chat);
      return;
    }
    const event = r.event;
    // Control responses answer our own control_requests: never forwarded, never "unknown".
    if (event.type === 'control_response') {
      onControlResponse(chat, event);
      return;
    }
    if (isInit(event)) {
      chat.sawInit = true;
      // Verified 2026-11-05 (claude 2.1.317): system/init reports the session id the UI chose.
      if (event.session_id && event.session_id !== chat.id)
        log('session-id-mismatch', { chatId: chat.id, reported: event.session_id });
      onInit(chat, event);
    }
    if (event.type === 'system' && event.subtype === 'status') onStatus(chat, event);
    if (isResult(event)) {
      setBusy(chat, false);
      // A failed turn is an Auto review checkpoint (a usage limit is not: the review would hit the same limit).
      if (event.is_error === true && !isUsageLimit(event) && app.onChatError) app.onChatError(chat);
      const now = new Date().toISOString();
      chat.turnEndedAt = now;
      updateChat(root, chat.id, { last_active: now, last_turn_at: now });
    }
    if (!KNOWN_TYPES.has(event.type)) {
      log('unknown-event-type', { chatId: chat.id, type: event.type });
      return;
    }
    const notices = annotate(chat, event);
    const payload = { chatId: chat.id, kind: 'event', event };
    if (notices.length) payload.notices = notices;
    const entry = logs.get(chat.id);
    const changes = entry ? entry.folder.ingest(event, notices) : [];
    // The chat's total working time, now including this turn (the header shows it while idle).
    if (isResult(event) && entry) payload.activeMs = entry.log.activeMs;
    emitChat(chat, payload, changes);
    if (isResult(event)) {
      settleAsk(chat.id, event);
      afterTurn(chat, event.is_error === true);
    }
  }

  // The turn of an `ask` ended: its answer is the result's text.
  function settleAsk(chatId, event) {
    const a = asks.get(chatId);
    if (!a) return;
    asks.delete(chatId);
    clearTimeout(a.timer);
    if (event.is_error === true) a.reject(new Error('Claude could not answer'));
    else a.resolve(typeof event.result === 'string' ? event.result : '');
  }

  // ---------- chat controls: control_request / control_response ----------

  // Writes one control_request and returns a promise for its control_response's `response` object. Rejects with an
  // Error on an error response, after CONTROL_TIMEOUT_MS, or when the chat has ended.
  function sendControl(chat, request) {
    return new Promise((resolve, reject) => {
      if (chat.done || chat.stopping) return reject(new Error('The chat has ended'));
      const requestId = `shipline-${++chat.controlSeq}`;
      const timer = setTimeout(() => {
        chat.waiters.delete(requestId);
        reject(new Error('No answer from Claude within 10 seconds'));
      }, CONTROL_TIMEOUT_MS);
      timer.unref();
      chat.waiters.set(requestId, { resolve, reject, timer });
      try {
        chat.child.stdin.write(controlRequest(requestId, request));
      } catch (e) {
        clearTimeout(timer);
        chat.waiters.delete(requestId);
        reject(e);
      }
    });
  }

  function onControlResponse(chat, event) {
    const r = parseControlResponse(event);
    const w = r && chat.waiters.get(r.requestId);
    if (!w) return;
    chat.waiters.delete(r.requestId);
    clearTimeout(w.timer);
    if (r.ok) w.resolve(r.response);
    else w.reject(new Error(r.error));
  }

  function failWaiters(chat) {
    for (const w of chat.waiters.values()) {
      clearTimeout(w.timer);
      w.reject(new Error('The chat has ended'));
    }
    chat.waiters.clear();
  }

  const pendingOrNull = (chat) => (Object.keys(chat.pending).length ? { ...chat.pending } : null);

  function emitControls(chat, error) {
    const payload = {
      chatId: chat.id,
      kind: 'controls',
      controls: { ...chat.controls },
      models: chat.models,
      pending: pendingOrNull(chat),
      note: chat.note || null,
    };
    if (error) payload.error = error;
    emit(payload);
  }

  // What this chat passes to claude on the next start or continue, and the pending changes, on its sessions.json entry.
  function persistControls(chat) {
    const pending = pendingOrNull(chat);
    updateChat(root, chat.id, { controls: { ...chat.picked, ...(pending ? { pending } : {}) } });
  }

  // The picker value for a resolved model id (init and get_settings report ids, the picker uses aliases).
  // Several aliases can resolve to the same id (`default` and `opus`), so the chat's current value wins when it fits.
  function modelValue(chat, reported) {
    const fits = (x) => x.value === reported || x.resolvedModel === reported;
    const current = chat.models.find((x) => x.value === chat.controls.model);
    if (current && fits(current)) return current.value;
    const m = chat.models.find(fits);
    return m ? m.value : reported;
  }

  function setObserved(chat, patch) {
    let changed = false;
    for (const [k, v] of Object.entries(patch)) {
      if (v && chat.controls[k] !== v) {
        chat.controls[k] = v;
        changed = true;
      }
    }
    if (changed) emitControls(chat);
  }

  // The mode Claude Code itself reported (init, status) or accepted (a change the user made): never the pick the chat started
  // with. Auto mode's approval of QA's commands holds only while this is `auto`, so any other mode takes it back at once.
  function observeMode(chat, mode) {
    if (typeof mode !== 'string' || !mode) return;
    chat.observedMode = mode;
    if (mode !== 'auto') revokeAutoApproval(chat);
  }

  // Replaces an Auto mode approval of this chat's session, in the task it works on and any it worked on, by "Not yet".
  function revokeAutoApproval(chat) {
    const entry = getChat(root, chat.id);
    const dirs = [...(entry ? entry.task_dirs : []), chat.taskDir].filter(Boolean);
    app.prompts.revokeAutoApprovals(chat.id, dirs);
  }

  function onInit(chat, event) {
    if (Array.isArray(event.mcp_servers))
      latestInit = { at: Date.now(), mcpServers: event.mcp_servers };
    inits.set(chat.id, {
      mcpServers: Array.isArray(event.mcp_servers) ? event.mcp_servers : [],
      slashCommands: Array.isArray(event.slash_commands) ? event.slash_commands : [],
      terminalSlashCommands: Array.isArray(event.terminal_slash_commands)
        ? event.terminal_slash_commands
        : [],
    });
    // Auto was asked for and claude started in another mode: the chat keeps that mode and says so.
    if (chat.picked.permissionMode === 'auto' && typeof event.permissionMode === 'string') {
      const reported = modeFromControl(event.permissionMode);
      if (reported !== 'auto') {
        chat.picked.permissionMode = reported;
        chat.note = AUTO_UNAVAILABLE_NOTE;
        persistControls(chat);
      }
    }
    if (typeof event.permissionMode === 'string')
      observeMode(chat, modeFromControl(event.permissionMode));
    setObserved(chat, {
      model: typeof event.model === 'string' ? modelValue(chat, event.model) : null,
      permissionMode:
        typeof event.permissionMode === 'string' ? modeFromControl(event.permissionMode) : null,
    });
    if (!chat.busy) refreshContext(chat);
  }

  function onStatus(chat, event) {
    if (typeof event.permissionMode === 'string') {
      // Newer than the initialize answer, which can be handled after it when both arrive in one chunk.
      chat.sawStatusMode = true;
      observeMode(chat, modeFromControl(event.permissionMode));
      setObserved(chat, { permissionMode: modeFromControl(event.permissionMode) });
    }
  }

  // The chat's size after its last turn on its sessions.json entry: { tokens, at }, so it survives a restart and is right after
  // /compact. `at` is when the turn ended, not when this reading came (the offer after a break counts from it).
  function saveContext(chat) {
    const entry = getChat(root, chat.id);
    const at =
      chat.turnEndedAt ||
      (entry && entry.context && entry.context.at) ||
      (entry && entry.last_turn_at) ||
      new Date().toISOString();
    updateChat(root, chat.id, { context: { tokens: chat.context.totalTokens, at } });
  }

  // get_context_usage -> SSE `context`. Never while a turn runs; the next result asks again.
  async function refreshContext(chat) {
    if (chat.busy || chat.done || chat.stopping) return;
    try {
      chat.context = pickContext(await sendControl(chat, requests.getContextUsage()));
      emit({ chatId: chat.id, kind: 'context', context: chat.context });
      saveContext(chat);
    } catch (e) {
      log('control-failed', {
        chatId: chat.id,
        what: 'get_context_usage',
        message: e && e.message,
      });
    }
  }

  // At start: the model list and the effort in force. Sent before the first user message of a new chat, never
  // during a turn. Only models[], current_permission_mode, applied.effort and applied.model are kept.
  async function startupControls(chat) {
    const init = sendControl(chat, requests.initialize());
    const settings = sendControl(chat, requests.getSettings());
    const [i, s] = await Promise.allSettled([init, settings]);
    if (i.status === 'fulfilled') {
      const { models, permissionMode } = pickModels(i.value);
      if (models.length) {
        chat.models = models;
        try {
          writeDefaults(root, { models });
        } catch (e) {
          log('controls-write-failed', { message: e && e.message });
        }
      }
      // This answer repeats the mode asked for. Once init, a status or a change reported one, that is the real mode and this,
      // handled late, must not replace it: an account without Auto would pass as Auto (and QA's commands go without a card).
      if (!chat.sawStatusMode && chat.observedMode === null) {
        observeMode(chat, permissionMode);
        setObserved(chat, { permissionMode });
      }
    } else
      log('control-failed', {
        chatId: chat.id,
        what: 'initialize',
        message: i.reason && i.reason.message,
      });
    if (s.status === 'fulfilled') {
      const { effort, model } = pickEffort(s.value);
      setObserved(chat, { effort, model: model ? modelValue(chat, model) : null });
    } else
      log('control-failed', {
        chatId: chat.id,
        what: 'get_settings',
        message: s.reason && s.reason.message,
      });
    emitControls(chat);
    if (chat.resume && !chat.busy) refreshContext(chat);
  }

  const request = {
    model: (v) => requests.setModel(v),
    effort: (v) => requests.setEffort(v),
    permissionMode: (v) => requests.setPermissionMode(v),
  };

  // Sends one change. On success it becomes the chat's value; on failure the old value stays and the UI gets the error.
  async function applyControl(chat, key, value) {
    try {
      await sendControl(chat, request[key](value));
      if (key === 'permissionMode') observeMode(chat, value);
      chat.controls[key] = value;
      chat.picked[key] = value;
      chat.note = null; // a change the user made answers the note
      return true;
    } catch (e) {
      log('control-failed', { chatId: chat.id, what: key, message: e && e.message });
      emitControls(chat, `Couldn't change ${CONTROL_LABEL[key]}: ${e && e.message}`);
      return false;
    }
  }

  // Sends changes one after the other while the chat is idle, then refreshes the context reading.
  async function applyChanges(chat, changes) {
    chat.applying++;
    try {
      let modelChanged = false;
      for (const [key, value] of Object.entries(changes)) {
        const ok = await applyControl(chat, key, value);
        if (ok && key === 'model') modelChanged = true;
      }
      persistControls(chat);
      emitControls(chat);
      return modelChanged;
    } finally {
      chat.applying--;
    }
  }

  // After a turn's result: send what was picked during the turn, then read the context.
  async function afterTurn(chat, failed = false) {
    if (chat.done || chat.stopping) return;
    const changes = chat.pending;
    chat.pending = {};
    if (Object.keys(changes).length) {
      persistControls(chat); // pending is empty now; applyChanges stores what stuck
      await applyChanges(chat, changes);
    }
    sendQueued(chat);
    refreshContext(chat); // returns at once when the queued message started a turn
    // The handover turn the user asked for at Verify has ended: continue in a fresh chat. A message queued meanwhile has started a
    // turn here first (the switch waits for that one); a turn that failed cancels it.
    if (chat.freshPending) {
      if (failed) chat.freshPending = false;
      else if (!chat.busy && !queues.has(chat.id)) {
        chat.freshPending = false;
        app.freshChat.switchAfterHandover(chat.id);
      }
    }
  }

  // The message typed ahead goes out when the turn is over (also after an interrupt), unless the chat is mid-change
  // or a prompt is waiting. The queue is taken before it is written, so an edit that arrives later sees a new turn.
  function sendQueued(chat) {
    const q = queues.get(chat.id);
    if (!q || chat.done || chat.stopping || chat.busy || chat.applying > 0) return false;
    if (app.prompts.pendingFor(chat.id).length > 0) return false;
    queues.delete(chat.id);
    emitQueue(chat.id);
    writeUser(chat, q.text, q.images, 'queue', q.files);
    return true;
  }

  // Runs once per chat, when the child is gone: cleanup first, then the final SSE event.
  function finish(chat, code, signal, spawnError) {
    if (chat.done) return;
    if (chat.buf.trim()) {
      const tail = chat.buf; // a last line with no newline still counts
      chat.buf = '';
      onLine(chat, tail);
    }
    chat.done = true;
    clearTimeout(chat.exitTimer);
    clearTimeout(chat.killTimer);
    let stderrTail = chat.stderr.toString('utf8');
    log('chat-exit', { chatId: chat.id, code, signal, stopping: chat.stopping, stderrTail });
    failWaiters(chat);
    const pendingAsk = asks.get(chat.id);
    if (pendingAsk) {
      asks.delete(chat.id);
      clearTimeout(pendingAsk.timer);
      pendingAsk.reject(new Error('The chat has ended'));
    }
    cancelOpenTools(chat);
    const entry = logs.get(chat.id);
    if (entry) {
      entry.live = false;
      entry.sig = transcriptSignature(root, chat.id);
    }
    if (chat.stateWatch) chat.stateWatch.close();
    stopDevServer(chat.id).catch(() => {}); // before the shells: it is told it is being stopped
    stopShells(chat.id).catch(() => {});
    bindTask(chat);
    app.prompts.denyAll(chat.id);
    app.prompts.removeMcpConfig(chat.id);
    removeChatSettings(chat.id);
    updateChat(root, chat.id, { status: 'ended', last_active: new Date().toISOString() });
    releaseLock(root, app.port);
    if (active === chat) active = null;
    setBusy(chat, false);

    const failed = Boolean(spawnError) || (code !== null && code !== 0) || Boolean(signal);
    if (!chat.stopping && (chat.fatal || failed || (chat.resume && !chat.sawInit))) {
      errorUnseen.add(chat.id);
      if (app.onChatError) app.onChatError(chat); // an Auto review checkpoint
    }
    changed();
    agents.activity(chat.id); // an agent that never finished is "stopped" now
    background.activity(chat.id); // a command with no end notice is "unknown" now
    // A start that failed before init while Auto was asked for: the account may not have it.
    if (!chat.sawInit && !chat.stopping && chat.picked.permissionMode === 'auto')
      stderrTail = `${stderrTail.trimEnd()}\n${AUTO_START_HINT}`.trimStart();
    if (chat.fatal) emit({ chatId: chat.id, ...chat.fatal });
    else if (chat.stopping) emit({ chatId: chat.id, kind: 'ended' });
    else if (chat.resume && !chat.sawInit)
      emit({
        chatId: chat.id,
        kind: 'fatal',
        reason: 'resume-failed',
        code,
        stderrTail: spawnError || stderrTail,
      });
    else
      emit({
        chatId: chat.id,
        kind: 'fatal',
        reason: 'exit',
        code,
        stderrTail: spawnError || stderrTail,
        resumeCommand: resumeCommand(chat.id),
      });
    if (chat.stopping && process.platform !== 'win32' && chat.child && chat.child.pid)
      watchOrphans(chat.id, chat.child.pid);
    chat.resolveExited();
  }

  function killGroup(chat, signal) {
    if (!chat.child || !chat.child.pid) return;
    killProcessTree(chat.child.pid, signal, chat.child);
  }

  // Closes stdin, SIGTERM to the process group, SIGKILL after 5 s, then (in finish) denies pending prompts and
  // releases the lock. The promise always settles; errors are logged, not thrown.
  async function stopChat(chat) {
    if (chat.done) return;
    chat.stopping = true;
    stopDevServer(chat.id).catch(() => {}); // the Preview tab's dev server ends with its chat too
    stopShells(chat.id).catch(() => {}); // `!` commands end with their chat
    try {
      try {
        chat.child.stdin.end();
      } catch {
        // stdin already closed.
      }
      killGroup(chat, 'SIGTERM');
      chat.killTimer = setTimeout(() => killGroup(chat, 'SIGKILL'), KILL_AFTER_MS);
      let cap;
      await Promise.race([
        chat.exited,
        new Promise((resolve) => (cap = setTimeout(resolve, KILL_AFTER_MS + 2000))),
      ]);
      clearTimeout(cap);
      if (!chat.done) finish(chat, null, null); // never leave the lock behind
    } catch (e) {
      log('stop-error', { chatId: chat.id, message: e && e.message });
    }
  }

  // Takes the lock and spawns claude. `message` (and `images`) is the first user message for a new chat.
  // `claudeVersion` is only for the log.
  async function begin({
    id,
    resume,
    message,
    title,
    images,
    files = [],
    controls: startControls,
    claudeVersion,
    sendQueued: withQueue,
    continuedFrom = null,
  }) {
    if (active)
      throw new HttpError(409, 'chat-active', 'A chat is already active here.', {
        chatId: active.id,
      });
    const lock = acquireLock(root, { sessionId: id, port: app.port });
    if (!lock.acquired) {
      if (lock.heldBy === 'self')
        throw new HttpError(409, 'chat-active', 'A chat is already active here.', {
          chatId: lock.sessionId,
        });
      throw new HttpError(409, 'lock-held', lockHeldMessage(lock.heldBy), {
        heldBy: lock.heldBy,
      });
    }
    let child;
    const chat = {
      id,
      resume,
      child: null,
      busy: false,
      busySince: null,
      interruptTimer: null,
      sawInit: false,
      stopping: false,
      done: false,
      fatal: null,
      buf: '',
      stderr: Buffer.alloc(0),
      toolNames: new Map(),
      controlSeq: 0,
      waiters: new Map(), // request_id -> { resolve, reject, timer }
      applying: 0,
      note: null, // a line for the UI when the chat didn't start as asked (no Auto, an effort the model lacks)
      controls: {}, // what the UI shows: picks plus what claude reported
      picked: {}, // what was chosen: passed as flags on the next start or continue
      pending: {}, // picked during a turn, sent after its result
      models: [],
      context: null,
      observedMode: null, // the mode Claude Code reported; null until it did
      turnEndedAt: null,
      freshPending: false, // the user accepted a fresh chat at Verify: switch when the handover turn ends
      trustSent: false,
      taskDir: null,
      stateWatch: null,
      exitTimer: null,
      killTimer: null,
    };
    chat.exited = new Promise((resolve) => (chat.resolveExited = resolve));
    try {
      const bin = findClaude();
      if (!bin)
        throw new HttpError(412, 'claude-missing', 'Install Claude Code and sign in, then reload.');
      const defaults = readDefaults(root);
      const entry = resume ? getChat(root, id) : null;
      // A new chat starts with the Settings defaults (and the picks of the New chat screen); a continued one uses its own
      // entry (pending changes included), the Settings defaults filling what it never saved.
      const settings = readChatDefaults();
      const fitted = fitPicks(
        resume
          ? {
              ...settings,
              ...pickKeys(entry && entry.controls),
              ...pickKeys(entry && entry.controls && entry.controls.pending),
            }
          : { ...settings, ...pickKeys(startControls) },
        defaults.models,
      );
      chat.picked = fitted.picks;
      chat.note = fitted.note;
      chat.controls = { ...chat.picked };
      chat.models = defaults.models;
      const mcpConfig = app.prompts.writeMcpConfig(id, app.port);
      const argv = buildArgs({
        sessionId: id,
        resume,
        mcpConfig,
        controls: chat.picked,
        machine: app.machineFlags ? app.machineFlags(id) : null,
        // The chat's attachments folder, made now so a file added later to a running chat can be read.
        // The folders of the chats this one continues, so their attachments stay readable.
        addDirs: [
          ensureChatDir(id),
          ...earlierChatDirs(root, resume ? entry && entry.continued_from : continuedFrom),
        ],
      });
      // SHIPLINE_UI_CHAT: the session-start hook doesn't bind a UI chat to the branch's open task on its own; the chat
      // gets a task when it starts or resumes one (the Resume button asks for that).
      const env = { ...process.env, SHIPLINE_SESSION: id, SHIPLINE_UI_CHAT: '1' };
      // SHIPLINE_APP_CHAT: hooks committed in the repo step aside in the app, which runs its own (run-hook.mjs, stage.mjs).
      if (app.desktop) env.SHIPLINE_APP_CHAT = '1';
      // Verified 2026-11-05 (claude 2.1.317): Bash sees SHIPLINE_SESSION with the UI's value under -p.
      if (MCP_TOOL_TIMEOUT_ENV) env.MCP_TOOL_TIMEOUT = MCP_TOOL_TIMEOUT_ENV;
      log('spawn', { argv, claudeVersion, sessionId: id, resume });
      const spec = startSpec(bin, argv);
      child = spawn(spec.command, spec.args, {
        cwd: root,
        env,
        detached: process.platform !== 'win32', // POSIX: its own process group, stopped with kill(-pid)
        stdio: ['pipe', 'pipe', 'pipe'],
        ...spec.options,
      });
    } catch (e) {
      app.prompts.removeMcpConfig(id);
      removeChatSettings(id);
      releaseLock(root, app.port);
      throw e;
    }
    chat.child = child;
    active = chat;
    // A new chat starts with an empty log; a continued one with its transcript (rebuilt, so the epoch changes and an
    // open tab refetches).
    rememberLog(id, buildLog(id, { running: true, busy: false }));
    errorUnseen.delete(id);
    changed();

    const now = new Date().toISOString();
    if (resume)
      updateChat(root, id, {
        status: 'active',
        last_active: now,
        ...(Object.keys(chat.picked).length ? { controls: { ...chat.picked } } : {}),
      });
    else
      addChat(root, {
        id,
        // A message of only files or images is titled by its first file name, else "Image".
        title: (
          (title ?? message).replace(/\r\n|\r|\n/g, ' ').trim() ||
          (files.length && readPending(files[0]) ? readPending(files[0]).name : '') ||
          'Image'
        ).slice(0, TITLE_LIMIT),
        created: now,
        last_active: now,
        task_dir: null,
        task_dirs: [],
        status: 'active',
        // Set when this context is a chat worktree: the shared session list tells its chats apart by it.
        ...(app.worktreeOf ? { worktree_id: app.id } : {}),
        // Set when this chat continues another in a fresh chat (fresh-chat.mjs).
        ...(continuedFrom ? { continued_from: continuedFrom } : {}),
        ...(Object.keys(chat.picked).length ? { controls: { ...chat.picked } } : {}),
      });
    const known = getChat(root, id);
    if (known && known.task_dir) chat.taskDir = known.task_dir;
    // Auto mode's approval is the chat's, for as long as Claude Code reports Auto: one that starts or continues in another mode
    // holds none (a chat that starts in Auto reports it at init).
    if (chat.picked.permissionMode !== 'auto') revokeAutoApproval(chat);

    child.stdin.on('error', (e) => log('stdin-error', { chatId: id, message: e && e.message }));
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (data) => {
      chat.buf += data;
      let i;
      while ((i = chat.buf.indexOf('\n')) >= 0) {
        const line = chat.buf.slice(0, i);
        chat.buf = chat.buf.slice(i + 1);
        onLine(chat, line);
      }
    });
    child.stderr.on('data', (data) => {
      chat.stderr = Buffer.concat([chat.stderr, data]);
      if (chat.stderr.length > STDERR_TAIL_BYTES)
        chat.stderr = chat.stderr.subarray(-STDERR_TAIL_BYTES);
      checkTrust(chat);
    });
    child.on('error', (e) => finish(chat, null, null, e && e.message));
    child.on('exit', (code, signal) => {
      // 'close' follows once the pipes drain; don't wait forever if a grandchild holds them open.
      chat.exitTimer = setTimeout(() => finish(chat, code, signal), EXIT_GRACE_MS);
    });
    child.on('close', (code, signal) => finish(chat, code, signal));

    chat.stateWatch = watchState(root, id, () => bindTask(chat));
    startupControls(chat).catch((e) =>
      log('control-failed', { chatId: id, what: 'startup', message: e && e.message }),
    );
    if (!resume) {
      try {
        writeUser(chat, message, images, 'composer', files);
      } catch (e) {
        // The files were gone after all (they were checked a moment ago): nothing was written, so the new chat ends again.
        void stopChat(chat);
        throw e;
      }
    } else if (withQueue) sendQueued(chat);
    return id;
  }

  // Claude Code ignores permissions.allow in a repo that was never trusted and says so on stderr. One banner per chat.
  function checkTrust(chat) {
    if (chat.trustSent) return;
    const text = chat.stderr.toString('utf8');
    if (!TRUST_MESSAGE.test(text)) return;
    chat.trustSent = true;
    const m = TRUST_PATH.exec(text);
    const trustPath = m ? m[1] : root;
    log('trust-needed', { chatId: chat.id, path: trustPath });
    app.addBanner({
      id: 'trust',
      kind: 'trust',
      path: trustPath,
      text: "Claude Code ignores this repo's Shipline permission rules until the repo is trusted, so writing task files asks for permission.",
    });
  }

  // Writes one user message to claude and tells every tab (stream-json never echoes it). `fileIds` are unsent uploads: they
  // move into the chat's attachments folder here (after every check of the callers passed) and a block of their paths is
  // added to the end of the text. A folderless chat can't read by path (Read is denied there), so the files go inside the
  // message as `document` blocks too.
  function writeUser(chat, text, images, from = 'composer', fileIds = []) {
    let sent = text;
    let documents = [];
    let inlineUsed = null;
    if (fileIds.length) {
      const moved = moveToChat(chat.id, fileIds, [app.id, app.worktreeOf]);
      const inline = app.projectMode === 'scratch';
      if (inline) {
        documents = inlineDocuments(moved);
        const known = getChat(root, chat.id);
        inlineUsed = inlineTotals(moved, known && known.inline_bytes);
      }
      sent = `${text ? `${text}\n\n` : ''}${attachedBlock(moved, { inline })}`;
    }
    setBusy(chat, true);
    chat.child.stdin.write(userMessage(sent, images, documents));
    updateChat(root, chat.id, {
      last_turn_at: new Date().toISOString(),
      ...(inlineUsed ? { inline_bytes: inlineUsed } : {}),
    });
    const entry = logs.get(chat.id);
    if (entry)
      emitChat(
        chat,
        { chatId: chat.id, kind: 'user', from },
        entry.folder.echo(sent, images, from),
      );
  }

  return {
    activeId: () => (active ? active.id : null),

    // [{ chatId, reason: 'error' }]: chats that stopped with an error that hasn't been looked at since.
    unseenErrors: () => [...errorUnseen].map((chatId) => ({ chatId, reason: 'error' })),

    // The chat was opened (GET /api/repos/:repoId/chats/:id): its error, if any, has been seen.
    markSeen(id) {
      if (errorUnseen.delete(id)) changed();
    },

    // The permission mode Claude Code reported for the running chat ('auto', 'manual', ...), or null when it hasn't (or the chat
    // isn't running here). Never the pick the chat started with.
    observedMode(id) {
      const chat = state(id);
      return chat && !chat.done && !chat.stopping ? chat.observedMode : null;
    },

    // The user said yes to a fresh chat at Verify: the switch is made when the running turn (Claude writing the handover note)
    // ends. false when the chat isn't running.
    armFresh(id) {
      const chat = state(id);
      if (!chat || chat.done || chat.stopping) return false;
      chat.freshPending = true;
      return true;
    },

    // What fresh-chat.mjs needs to know of a chat before it switches: { busy, applying, queued, controls } or null when the chat
    // isn't running here.
    idleInfo(id) {
      const chat = state(id);
      if (!chat || chat.done || chat.stopping) return null;
      return {
        busy: chat.busy,
        applying: chat.applying > 0,
        queued: queues.has(id),
        controls: pickKeys(chat.controls),
      };
    },

    // { mcpServers, slashCommands, terminalSlashCommands } from the chat's last system/init, or null.
    initInfo: (id) => inits.get(id) || null,

    // { at, mcpServers } from the most recent system/init of any chat in this repo, or null.
    latestInit: () => latestInit,

    // GET /api/chat/controls: the chat's values (running, or from its sessions.json entry), else the Settings defaults
    // (New chats), fitted to the cached model list. `note` is the line to show when the chat started as it was not asked to.
    getControls(id) {
      const defaults = readDefaults(root);
      const chat = id ? state(id) : null;
      if (chat)
        return {
          models: chat.models,
          ...pickKeys(chat.controls),
          context: chat.context,
          pending: pendingOrNull(chat),
          note: chat.note || null,
        };
      const entry = id ? getChat(root, id) : null;
      if (entry) {
        const c = entry.controls || {};
        const pending = pickKeys(c.pending);
        return {
          models: defaults.models,
          ...fitPicks({ ...readChatDefaults(), ...pickKeys(c) }, defaults.models).picks,
          context: null,
          pending: Object.keys(pending).length ? pending : null,
          note: null,
        };
      }
      const fitted = fitPicks(readChatDefaults(), defaults.models);
      return {
        models: defaults.models,
        ...fitted.picks,
        context: null,
        pending: null,
        note: fitted.note,
      };
    },

    // POST /api/chat/controls. `patch` is already validated. It applies to this chat only (the next chat starts with the
    // Settings defaults). Returns { controls, applied: 'now' | 'after-turn' | 'next-start' }.
    setControls(id, patch) {
      const chat = id ? state(id) : null;
      const usable = chat && !chat.stopping && !chat.done;
      if (usable && !chat.busy && chat.applying === 0) {
        applyChanges(chat, patch).then((modelChanged) => {
          if (modelChanged) refreshContext(chat);
        });
        return { controls: { ...chat.controls, ...patch }, applied: 'now' };
      }
      if (usable) {
        chat.pending = { ...chat.pending, ...patch }; // only the last value of each control is sent
        persistControls(chat);
        emitControls(chat);
        return { controls: { ...chat.controls }, applied: 'after-turn' };
      }
      if (id) {
        const entry = getChat(root, id);
        if (!entry) throw new HttpError(404, 'not-found', 'No such chat');
        const { pending, ...picks } = entry.controls || {};
        const rest = { ...pickKeys(pending) };
        for (const k of Object.keys(patch)) delete rest[k]; // the new pick wins over an older pending one
        updateChat(root, id, {
          controls: { ...picks, ...patch, ...(Object.keys(rest).length ? { pending: rest } : {}) },
        });
        return {
          controls: { ...readChatDefaults(), ...pickKeys(picks), ...patch },
          applied: 'next-start',
        };
      }
      return { controls: { ...readChatDefaults(), ...patch }, applied: 'next-start' };
    },

    // New chat; the UI makes the session uuid.
    // `id` (a uuid) and `title` are given for a worktree chat, whose message starts with a note.
    // `files` are upload ids (checked by the route), `controls` the picks of the New chat screen (validated by the route).
    start({ message, images, files, controls, claudeVersion, id, title, continuedFrom }) {
      return begin({
        id: id || crypto.randomUUID(),
        resume: false,
        message,
        title,
        images,
        files,
        controls,
        claudeVersion,
        continuedFrom,
      });
    },

    // Existing chat, same uuid, --resume.
    resume({ id, claudeVersion, sendQueued }) {
      return begin({ id, resume: true, claudeVersion, sendQueued });
    },

    send(id, text, images, files) {
      const chat = state(id);
      if (!chat) {
        if (getChat(root, id)) throw new HttpError(409, 'chat-ended', 'This chat has ended.');
        throw new HttpError(404, 'not-found', 'No such chat');
      }
      if (chat.stopping || chat.done)
        throw new HttpError(409, 'chat-ended', 'This chat has ended.');
      if (chat.busy || chat.applying > 0)
        throw new HttpError(409, 'busy', 'Claude is still answering the last message.');
      writeUser(chat, text, images, 'composer', files);
    },

    // Sends one message to an idle running chat and resolves with Claude's answer text when the turn ends (the folderless
    // chat's brief, Detailed design 12). Rejects when the chat is busy or ends, or after `timeoutMs`.
    ask(id, text, timeoutMs = ASK_TIMEOUT_MS) {
      const chat = state(id);
      if (!chat || chat.stopping || chat.done)
        return Promise.reject(new HttpError(409, 'chat-ended', 'This chat has ended.'));
      if (chat.busy || chat.applying > 0 || asks.has(id))
        return Promise.reject(
          new HttpError(409, 'busy', 'Claude is still answering the last message.'),
        );
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          asks.delete(id);
          reject(new Error('No answer from Claude in time'));
        }, timeoutMs);
        timer.unref();
        asks.set(id, { resolve, reject, timer });
        try {
          writeUser(chat, text, []);
        } catch (e) {
          asks.delete(id);
          clearTimeout(timer);
          reject(e);
        }
      });
    },

    // After a resume: true once claude has reported its init (it came up), false when it exited first, true again when
    // `ms` pass with it still starting (slow, not failed).
    async waitStarted(id, ms) {
      const deadline = Date.now() + ms;
      for (;;) {
        if (inits.has(id)) return true;
        const chat = state(id);
        if (!chat || chat.done) return false;
        if (Date.now() >= deadline) return true;
        await new Promise((r) => setTimeout(r, 50));
      }
    },

    // Resolves true when the chat is idle (no turn running, or it has ended), false when `ms` pass first.
    async waitIdle(id, ms) {
      const deadline = Date.now() + ms;
      for (;;) {
        const chat = state(id);
        if (!chat || chat.done || !chat.busy) return true;
        if (Date.now() >= deadline) return false;
        await new Promise((r) => setTimeout(r, 100));
      }
    },

    // The chat's ordered log, built from its transcript when it has none yet: { log, unavailable }.
    log: (id) => logFor(id),

    // The chat's agents: list(id), steps(id, agentId, { before, limit }) and step(id, agentId, index).
    agents,
    // The chat's background commands: list(id) and find(id, taskId).
    background,

    // Entries before `pos` (the last `limit` of them), from memory and, below it, from the transcript again.
    // { entries, hasEarlier }
    earlier(id, before, limit = DEFAULT_PAGE) {
      const { log } = logFor(id);
      const mem = log.slice(before, limit);
      let entries = mem;
      const lowest = mem.length ? mem[0].pos : Math.min(before ?? log.lastPos + 1, log.firstPos);
      const want = limit - mem.length;
      if (want > 0 && lowest > 1) {
        // Positions below the live part are the transcript's own; live entries that left memory are gone.
        const upTo = Math.min(lowest - 1, log.historyCount);
        const t = upTo >= 1 ? readEntries(root, id, {}) : null;
        if (t && !t.unavailable) {
          const from = Math.max(0, upTo - want);
          const older = t.entries
            .slice(from, upTo)
            .map(({ key, ...e }, i) => ({ ...e, pos: from + i + 1, ver: from + i + 1 }));
          entries = [...older, ...mem];
        }
      }
      return { entries, hasEarlier: entries.length > 0 ? entries[0].pos > 1 : lowest > 1 };
    },

    // The queued message of a chat (running or ended) for the UI: { id, text, images } or null.
    queue: (id) => queueView(queues.get(id)),

    // PUT queue: stores (or replaces) the one queued message while the chat works. `expect` is the id of the queued
    // message being edited; when it was already sent (or cancelled) this is 409 queue-sent. When the turn has just
    // ended the message is sent at once. Returns { queued, sent, queue }.
    setQueue(id, { text, images, files = [] }, expect) {
      const chat = state(id);
      if (!chat || chat.stopping || chat.done)
        throw new HttpError(409, 'chat-ended', 'This chat has ended.');
      const cur = queues.get(id);
      if (expect !== undefined && (!cur || cur.id !== expect))
        throw new HttpError(409, 'queue-sent', 'The queued message was already sent.');
      if (!cur && !chat.busy && chat.applying === 0) {
        writeUser(chat, text, images, 'composer', files);
        return { queued: false, sent: true, queue: null };
      }
      const q = { id: ++queueSeq, text, images, files };
      markQueued(files); // the uploads of a queued message are kept for a week
      queues.set(id, q);
      emitQueue(id);
      return { queued: true, sent: false, queue: queueView(q) };
    },

    // "Address them" on a PR notice: `text` goes out at once, or waits in the queue behind the running turn. A message the
    // developer already queued is never replaced (409 queue-full). Returns what setQueue does. On a chat that has ended the
    // message waits in the queue for the resume that follows (resume with sendQueued sends it).
    address(id, text) {
      if (queues.has(id))
        throw new HttpError(
          409,
          'queue-full',
          'A message is already queued. Send or cancel it first.',
        );
      if (!state(id) && getChat(root, id)) {
        const q = { id: ++queueSeq, text, images: [], files: [] };
        queues.set(id, q);
        emitQueue(id);
        return { queued: true, sent: false, queue: queueView(q) };
      }
      return this.setQueue(id, { text, images: [] });
    },

    // DELETE queue: drops the queued message (also an ended chat's). Same 409 as setQueue for an edit that came too late.
    clearQueue(id, expect) {
      const cur = queues.get(id);
      if (expect !== undefined && (!cur || cur.id !== expect))
        throw new HttpError(409, 'queue-sent', 'The queued message was already sent.');
      if (!cur) return;
      queues.delete(id);
      emitQueue(id);
    },

    // { busy, busySince } for a live chat; false and null otherwise.
    busyInfo(id) {
      const chat = state(id);
      return chat && chat.busy && !chat.done && !chat.stopping
        ? { busy: true, busySince: chat.busySince }
        : { busy: false, busySince: null };
    },

    // Ends the current turn without ending the chat. Waiting prompts are denied first. If no result follows within
    // INTERRUPT_RESULT_MS of claude accepting the interrupt, the turn is marked finished here.
    async interrupt(id) {
      const chat = state(id);
      if (!chat || chat.stopping || chat.done || !chat.busy)
        throw new HttpError(409, 'not-busy', 'Claude is not working on a turn.');
      app.prompts.denyAll(chat.id);
      chat.freshPending = false; // an interrupted handover turn doesn't switch chats
      try {
        await sendControl(chat, requests.interrupt());
      } catch (e) {
        throw new HttpError(502, 'interrupt-failed', (e && e.message) || 'Interrupt failed');
      }
      if (!chat.busy || chat.done) return;
      clearTimeout(chat.interruptTimer);
      chat.interruptTimer = setTimeout(() => {
        if (!chat.busy || chat.done) return;
        cancelOpenTools(chat);
        setBusy(chat, false);
        sendQueued(chat);
      }, INTERRUPT_RESULT_MS);
      chat.interruptTimer.unref();
    },

    async stop(id) {
      const chat = state(id);
      if (!chat) {
        if (getChat(root, id)) return;
        throw new HttpError(404, 'not-found', 'No such chat');
      }
      await stopChat(chat);
    },

    // SIGKILLs what a stopped chat left running (POSIX). false when nothing is left; the notice is cleared either way.
    killOrphans(chatId) {
      const o = orphans.get(chatId);
      if (!o) return false;
      const alive = groupAlive(o.pgid);
      if (alive) killProcessTree(o.pgid, 'SIGKILL');
      clearOrphans(chatId, true);
      return alive;
    },

    // Shutdown: stop the claude process group and release the lock.
    async close() {
      for (const id of [...orphans.keys()]) clearOrphans(id, false); // left running: the developer decides
      if (active) await stopChat(active);
      agents.close();
      background.close();
      releaseLock(root, app.port);
    },
  };
}
