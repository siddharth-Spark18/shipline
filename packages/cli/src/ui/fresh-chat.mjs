// Continue in a fresh chat: when a chat is large, offer to carry the task over to a new chat (the limits, when the offer is due,
// and the switch itself). Node 20+, no dependencies.
//
// Two offers use one switch: the line above the composer after a long break (the user presses Continue), and the card at the
// start of Verify (the user says yes, Claude writes handover.md, and the switch is made when that turn ends: chat.mjs).
import crypto from 'node:crypto';
import {
  closeSync,
  existsSync,
  fstatSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
} from 'node:fs';
import path from 'node:path';
import { HttpError } from './http.mjs';
import { log } from './log.mjs';
import { getChat, liveLock, updateChat } from './sessions.mjs';
import { storeTaskDir } from './tasks.mjs';
import { findTranscript } from './transcript.mjs';

// A chat is "large" over this many tokens; a "long break" is more than this many milliseconds since its last turn ended.
export const FRESH_TOKENS = 100_000;
export const FRESH_BREAK_MS = 3_600_000;
export const HANDOVER_FILE = 'handover.md';

const TITLE_LIMIT = 60;
const SUFFIX = ' (continued)';
const TAIL_BYTES = 1024 * 1024;
const PICK_KEYS = ['model', 'effort', 'permissionMode'];

// "<title> (continued)" within the title limit: the old title is shortened first so the suffix fits, and the suffix isn't repeated.
export function continuedTitle(title, limit = TITLE_LIMIT) {
  const t = String(title || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (t.endsWith(SUFFIX)) return t.slice(0, limit);
  const room = limit - SUFFIX.length;
  return `${t.length > room ? t.slice(0, room).trimEnd() : t}${SUFFIX}`;
}

// The first message of the fresh chat.
export function freshMessage(slug, hasHandover) {
  return (
    `Resume the Shipline task ${slug}. This is a fresh chat: read the brief, the plan and the task's progress before you go on.` +
    (hasHandover ? ` Read ${HANDOVER_FILE} in the task folder first.` : '')
  );
}

// The size of a chat while a turn runs: the usage of the newest main-chat assistant message in its session file (input, cache read
// and cache write; the messages of sub-agents are left out). null when there is none to read.
export function mainChatTokens(root, chatId) {
  const file = findTranscript(root, chatId);
  if (!file) return null;
  let text;
  try {
    const fd = openSync(file, 'r');
    try {
      const size = fstatSync(fd).size;
      const len = Math.min(size, TAIL_BYTES);
      const buf = Buffer.alloc(len);
      readSync(fd, buf, 0, len, size - len);
      text = buf.toString('utf8');
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
  const lines = text.split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].includes('"usage"')) continue;
    let j;
    try {
      j = JSON.parse(lines[i]);
    } catch {
      continue; // the first line of the tail may be cut
    }
    if (!j || j.type !== 'assistant' || j.isSidechain === true || !j.message || !j.message.usage)
      continue;
    const u = j.message.usage;
    const n = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
    return n(u.input_tokens) + n(u.cache_read_input_tokens) + n(u.cache_creation_input_tokens);
  }
  return null;
}

// Is the offer after a break due? `f` holds the facts: { tokens, at (ms or NaN), dismissedAt (ms or NaN), now, taskUnfinished,
// idle (no turn running), queued, card (a prompt is waiting), background (an agent or command runs), otherActive }.
export function breakOfferDue(f) {
  if (!(f.tokens >= FRESH_TOKENS)) return false;
  if (!Number.isFinite(f.at) || f.now - f.at <= FRESH_BREAK_MS) return false;
  if (Number.isFinite(f.dismissedAt) && f.dismissedAt >= f.at) return false;
  return Boolean(
    f.taskUnfinished && f.idle && !f.queued && !f.card && !f.background && !f.otherActive,
  );
}

const pick = (c) => {
  const out = {};
  for (const k of PICK_KEYS) if (c && typeof c[k] === 'string' && c[k]) out[k] = c[k];
  return out;
};

export function createFreshChat(app) {
  const root = app.repo.root;
  const switching = new Set(); // chat ids being switched: a second press gets 409

  const readManifest = (dir) => {
    try {
      return JSON.parse(readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    } catch {
      return null;
    }
  };
  // The chat's current task folder inside the store, when that task is unfinished; else null.
  function unfinishedTask(entry) {
    const dir = entry && entry.task_dir ? storeTaskDir(root, entry.task_dir) : null;
    const m = dir ? readManifest(dir) : null;
    return m && m.task && Array.isArray(m.steps) && !m.complete && !m.abandoned ? dir : null;
  }
  const running = (list) => Array.isArray(list) && list.some((x) => x && x.state === 'running');
  const backgroundWork = (id) =>
    running(app.chats.agents.list(id)) || running(app.chats.background.list(id));

  // The offer after a break for a chat: { offer, tokens, at } (offer is false for any reason it isn't due).
  function view(id, now = Date.now()) {
    const entry = getChat(root, id);
    const ctx = entry && entry.context && typeof entry.context === 'object' ? entry.context : null;
    const tokens = ctx && typeof ctx.tokens === 'number' ? ctx.tokens : 0;
    const at = ctx && typeof ctx.at === 'string' ? ctx.at : null;
    if (!entry || !at) return { offer: false, tokens, at };
    const info = app.chats.idleInfo(id);
    const active = app.chats.activeId();
    const lock = liveLock(root, app.port);
    const due = breakOfferDue({
      tokens,
      at: Date.parse(at),
      dismissedAt: Date.parse(entry.fresh_dismissed_at),
      now,
      taskUnfinished: Boolean(unfinishedTask(entry)),
      idle: !info || (!info.busy && !info.applying),
      queued: Boolean(app.chats.queue(id)),
      card: app.prompts.pendingFor(id).length > 0,
      background: backgroundWork(id),
      otherActive: Boolean((active && active !== id) || (lock && lock.session_id !== id)),
    });
    return { offer: due, tokens, at };
  }

  // Removes this chat's entry in the task's owner.json when it is the owner, so the new chat's `resume` doesn't warn about
  // "another session".
  function clearOwner(taskDir, chatId) {
    const file = path.join(taskDir, 'owner.json');
    try {
      const o = JSON.parse(readFileSync(file, 'utf8'));
      if (o && o.session === chatId) rmSync(file, { force: true });
    } catch {
      // No owner file: nothing to clear.
    }
  }

  // Ends the chat `oldId` and starts a new one in the same folder with the same model, effort and mode. Throws HttpError with the
  // reason when it can't start (nothing is stopped then); once the old chat is ended it stays ended, whole, when the start fails.
  // `handover`: the turn that wrote the note just ended (the background and card checks of the button don't apply).
  async function switchChat(oldId, { handover = false } = {}) {
    if (switching.has(oldId))
      throw new HttpError(409, 'switching', 'This chat is already continuing in a fresh chat.');
    switching.add(oldId);
    try {
      const entry = getChat(root, oldId);
      if (!entry) throw new HttpError(404, 'not-found', 'No such chat');
      if (entry.worktree_id && entry.worktree_id !== app.id)
        throw new HttpError(409, 'wrong-project', 'This chat belongs to a worktree project.');
      app.repo.requireWritable();
      const taskDir = unfinishedTask(entry);
      if (!taskDir)
        throw new HttpError(409, 'no-task', 'This chat has no unfinished task to continue.');
      // Loaded here: claude.mjs imports prompts.mjs, which imports this file.
      const { MIN_CLAUDE_VERSION, claudeHealth } = await import('./claude.mjs');
      const health = await claudeHealth(MIN_CLAUDE_VERSION, { desktop: app.desktop });
      if (!health.installed) throw new HttpError(412, 'claude-missing', health.guidance);
      if (!health.meetsMinVersion || !health.loggedIn)
        throw new HttpError(
          412,
          health.meetsMinVersion ? 'claude-signed-out' : 'claude-too-old',
          health.guidance,
        );
      const active = app.chats.activeId();
      if (active && active !== oldId)
        throw new HttpError(409, 'chat-active', 'Another chat is active here.', { chatId: active });
      const info = app.chats.idleInfo(oldId);
      if (info && (info.busy || info.applying))
        throw new HttpError(409, 'busy', 'Claude is still answering the last message.');
      if (info && info.queued)
        throw new HttpError(
          409,
          'queued',
          'A message is queued in this chat. Send or cancel it first.',
        );
      if (!handover) {
        if (app.prompts.pendingFor(oldId).length)
          throw new HttpError(
            409,
            'prompt-open',
            'Answer the question waiting in this chat first.',
          );
        if (backgroundWork(oldId))
          throw new HttpError(
            409,
            'background-running',
            'An agent or command is still running in this chat.',
          );
      }
      const controls = info ? info.controls : pick(entry.controls);
      await app.chats.stop(oldId);
      clearOwner(taskDir, oldId);
      const hasHandover = existsSync(path.join(taskDir, HANDOVER_FILE));
      const id = await app.chats.start({
        id: crypto.randomUUID(),
        message: freshMessage(path.basename(taskDir), hasHandover),
        title: continuedTitle(entry.title),
        images: [],
        files: [],
        controls: Object.keys(controls).length ? controls : undefined,
        claudeVersion: health.version,
        continuedFrom: oldId,
      });
      log('fresh-chat', { from: oldId, to: id, handover });
      if (app.changed) app.changed();
      return { id, repoId: app.id };
    } finally {
      switching.delete(oldId);
    }
  }

  return {
    view,
    switchChat,
    continuedTitle,

    // The button on the line after a break.
    async switchFromButton(id) {
      return switchChat(id);
    },

    // "Not now" on the line: no offer until a later turn moves `at` on.
    dismiss(id) {
      if (!getChat(root, id)) throw new HttpError(404, 'not-found', 'No such chat');
      updateChat(root, id, { fresh_dismissed_at: new Date().toISOString() });
    },

    // offer_fresh_chat at Verify: the size and task folder when the card is due, else null. A chat is asked once per task, so a
    // return to Verify after a fix round is not a new visit. Background work means it isn't offered now.
    offerAtVerify(id, taskDirRaw) {
      const entry = getChat(root, id);
      const dir = storeTaskDir(root, taskDirRaw);
      if (!entry || !dir || entry.fresh_asked_task === dir) return null;
      updateChat(root, id, { fresh_asked_task: dir });
      const reading = mainChatTokens(root, id);
      const tokens =
        reading !== null
          ? reading
          : entry.context && typeof entry.context.tokens === 'number'
            ? entry.context.tokens
            : 0;
      if (tokens < FRESH_TOKENS || backgroundWork(id)) return null;
      return { tokens, dir };
    },

    // The user said yes at Verify: the switch follows the turn in which Claude writes the note.
    armHandover(id) {
      app.chats.armFresh(id);
    },

    // The handover turn ended (chat.mjs): switch, and tell the browser which chat to open (or why it couldn't).
    switchAfterHandover(id) {
      switchChat(id, { handover: true }).then(
        (r) =>
          app.hub.send('chat', { chatId: id, kind: 'fresh', newChatId: r.id, repoId: r.repoId }),
        (e) => {
          log('fresh-chat-failed', { chatId: id, message: e && e.message });
          app.hub.send('chat', {
            chatId: id,
            kind: 'fresh',
            error: e instanceof HttpError ? e.message : "Couldn't continue in a fresh chat.",
          });
        },
      );
    },
  };
}
