// Chat API handlers (served under /api/repos/:repoId): GET/POST /api/chats, GET /api/chats/<id>, <id>/message, /stop, /interrupt, /kill, /continue,
// <id>/events (catch-up and older entries), <id>/anchors, <id>/agents, <id>/agents/<agentId>, <id>/images/<ref>,
// <id>/attachments/<uploadId>/<name>, <id>/queue (PUT, DELETE), plus POST /api/attachments (an upload),
// /api/chat/commands, /api/chat/controls and /api/trust.
// Node 20+, no dependencies.
import { readFileSync } from 'node:fs';
import {
  MAX_FILE_BYTES,
  checkInlineFile,
  checkInlineTotals,
  classify,
  cleanupPending,
  resolveChatFile,
  savePending,
  takePending,
} from './attachments.mjs';
import { MIN_CLAUDE_VERSION, claudeHealth } from './claude.mjs';
import { listCommands } from './commands.mjs';
import { readDefaults, validateControls } from './controls.mjs';
import * as devServer from './dev-server.mjs';
import { HttpError, MAX_IMAGE_BODY } from './http.mjs';
import { getChat, listChats, liveLock } from './sessions.mjs';
import { startShell, stopRun } from './shell.mjs';
import { chatTasks } from './tasks.mjs';
import { trustRepo } from './trust.mjs';
import { hasUncommitted } from './worktrees.mjs';
import { findAnyProject } from './find-project.mjs';
import { setMachineCommands } from '../machine.mjs';
import { DEFAULT_PAGE } from './chat-log.mjs';
import { readTaskOutput } from './background-tasks.mjs';
import { FRESH_BREAK_MS, FRESH_TOKENS } from './fresh-chat.mjs';
import { readTranscriptImage } from './transcript.mjs';
import { setScratchTitle } from './scratch-chats.mjs';
import { routes as qaLiveRoutes } from './qa-live.mjs';

// What the Address them button sends to the chat.
export const ADDRESS_MESSAGE = 'Address the new PR feedback';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const MAX_IMAGES = 5;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

const badImage = (reason) => new HttpError(400, 'bad-image', reason);

// `images` from a request body -> [{ media_type, data }] (empty when absent). Throws 400 bad-image.
function parseImages(images) {
  if (images === undefined || images === null) return [];
  if (!Array.isArray(images)) throw badImage('images must be a list');
  if (images.length > MAX_IMAGES) throw badImage(`At most ${MAX_IMAGES} images per message`);
  return images.map((img, n) => {
    const at = `Image ${n + 1}`;
    if (!img || typeof img !== 'object') throw badImage(`${at}: not an image`);
    if (!IMAGE_TYPES.has(img.media_type))
      throw badImage(`${at}: only PNG, JPEG, GIF or WebP images are accepted`);
    const data = img.data;
    if (typeof data !== 'string' || !data || data.length % 4 !== 0 || !BASE64.test(data))
      throw badImage(`${at}: data must be base64 with no data: prefix`);
    const pad = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
    if ((data.length / 4) * 3 - pad > MAX_IMAGE_BYTES) throw badImage(`${at}: larger than 5 MB`);
    return { media_type: img.media_type, data };
  });
}

// `files` from a request body (upload ids of unsent files) -> [{ id, name, size, kind, ... }] (empty when absent). Throws 400
// bad-file for an unknown id or one uploaded for another context, and (a chat without a folder, whose files travel inside
// the message) 413 inline-limit when the chat would carry too much. `chatId` is the chat that sends them.
function parseFiles(app, files, chatId) {
  if (files === undefined || files === null) return [];
  const list = takePending(files, [app.id, app.worktreeOf]);
  if (list.length && app.projectMode === 'scratch') {
    const known = chatId ? getChat(app.repo.root, chatId) : null;
    checkInlineTotals(list, known && known.inline_bytes);
  }
  return list;
}

const ids = (list) => list.map((f) => f.id);

// The text of a download's Content-Disposition: an ASCII fallback plus the real name (RFC 5987).
function dispositionOf(name) {
  const ascii = name.replace(/[^\x20-\x7e]|["\\%]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;
}

const PAGE_MAX = 1000;

// ?limit=: a positive integer up to PAGE_MAX, default 200.
function pageLimit(url) {
  const raw = url && url.searchParams.get('limit');
  if (raw === null || raw === undefined) return DEFAULT_PAGE;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1)
    throw new HttpError(400, 'bad-request', 'limit must be a positive integer');
  return Math.min(n, PAGE_MAX);
}

// ?name= as a non-negative integer, or undefined when absent. 400 when it is not one.
function intParam(url, name) {
  const raw = url.searchParams.get(name);
  if (raw === null) return undefined;
  const n = Number(raw);
  if (raw === '' || !Number.isInteger(n) || n < 0)
    throw new HttpError(400, 'bad-request', `${name} must be a non-negative integer`);
  return n;
}

// A chat counts as active only when this server runs it, or another live server's lock names it.
// A lock left by a server that exited without releasing it is ignored, or the chat would show as
// active forever while every message to it fails with chat-ended.
function withStatus(app, chat) {
  if (chat.status !== 'active') return { ...chat, busy: false, busySince: null };
  const lock = liveLock(app.repo.root, app.port);
  const live = app.chats.activeId() === chat.id || (lock && lock.session_id === chat.id);
  if (!live) return { ...chat, status: 'ended', busy: false, busySince: null };
  return { ...chat, ...app.chats.busyInfo(chat.id) };
}

function requireChat(app, id) {
  const chat = UUID.test(id) ? getChat(app.repo.root, id) : null;
  if (!chat) throw new HttpError(404, 'not-found', 'No such chat');
  return chat;
}

// 412 claude-missing / claude-too-old / claude-signed-out, with the matching notice.
async function requireClaude(app) {
  const h = await claudeHealth(MIN_CLAUDE_VERSION, { desktop: app.desktop });
  if (!h.installed) throw new HttpError(412, 'claude-missing', h.guidance);
  if (!h.meetsMinVersion)
    throw new HttpError(412, 'claude-too-old', h.guidance, {
      version: h.version,
      minVersion: h.minVersion,
    });
  if (!h.loggedIn) throw new HttpError(412, 'claude-signed-out', h.guidance);
  return h;
}

// The note put in front of a worktree chat's first message (`--append-system-prompt` is never passed to UI chats).
export function worktreeNote({ root, branch, copied = [], headFallback = false }) {
  const parts = [
    `Shipline: this chat runs in a fresh git worktree at ${root} on branch ${branch}`,
    `you're on ${branch}, so create the task branch from it as usual`,
    headFallback
      ? "it started from the main checkout's HEAD because the default branch could not be found"
      : 'it uses the committed Shipline rules',
  ];
  if (copied.length) parts.push(`copied from the main checkout: ${copied.join(', ')}`);
  parts.push('install dependencies before running commands');
  return `(${parts.join('; ')}.)`;
}

export function routes(app) {
  const root = app.repo.root;
  // `commands.dev` of this project, read now ('' when unset or unreadable): machine.json (machine projects) or the repo's
  // config.yml.
  const devCommand = () => devServer.devCommandOf(app);
  // The Preview tab's view of a chat's dev server: 'none' when nothing runs and no command is configured.
  const devView = (chatId) => {
    const command = devCommand();
    const st = devServer.status(chatId);
    return {
      command,
      ...st,
      state: st.state === 'stopped' && !command ? 'none' : st.state,
    };
  };
  const preflight = async () => {
    app.repo.requireWritable();
    const activeId = app.chats.activeId();
    if (activeId)
      throw new HttpError(409, 'chat-active', 'A chat is already active here.', {
        chatId: activeId,
      });
    return requireClaude(app);
  };

  // Resumes an ended chat (POST /continue, and "Address them" on an ended chat). `sendQueued`: the message queued before the
  // chat ended goes out as soon as claude is running again. The 409s: the chat's worktree was removed, or it belongs to
  // another project; then preflight's (a chat is already active, claude is unavailable).
  async function resumeChat(id, sendQueued) {
    const chat = requireChat(app, id);
    if (chat.worktree_id && chat.worktree_id !== app.id) {
      if (!findAnyProject(chat.worktree_id))
        throw new HttpError(409, 'worktree-removed', "This chat's worktree was removed.");
      throw new HttpError(409, 'wrong-project', 'This chat belongs to a worktree project.');
    }
    const health = await preflight();
    await app.chats.resume({ id, claudeVersion: health.version, sendQueued });
  }

  // A chat is already running in this checkout: the new one gets a worktree of its own (projects.mjs), unless that
  // isn't possible, which is today's 409 chat-active.
  async function startInWorktree(body, images, files, controls) {
    const chatId = app.chats.activeId();
    try {
      return await app.startWorktreeChat({ message: body.message, images, files, controls });
    } catch (e) {
      if (e instanceof HttpError && e.code === 'worktree-unavailable')
        throw new HttpError(409, 'chat-active', 'A chat is already active here.', { chatId });
      if (e instanceof HttpError && e.code === 'worktree-no-shipline')
        throw new HttpError(409, e.code, e.message, { chatId });
      throw e;
    }
  }

  return [
    {
      method: 'GET',
      path: '/api/chats',
      handler: () => ({
        // The session index is shared by a repo's worktrees: a worktree lists its own chats, and the checkout the rest
        // (the chats of a worktree that is gone included).
        chats: listChats(root)
          .filter((c) =>
            app.worktreeOf
              ? c.worktree_id === app.id
              : !c.worktree_id || c.worktree_id === app.id || !findAnyProject(c.worktree_id),
          )
          .map((c) => withStatus(app, c))
          .sort((a, b) => String(b.last_active).localeCompare(String(a.last_active))),
      }),
    },
    {
      method: 'POST',
      path: '/api/chats',
      maxBody: MAX_IMAGE_BODY,
      handler: async ({ body }) => {
        if (!body || typeof body.message !== 'string')
          throw new HttpError(400, 'bad-request', 'message is required');
        const images = parseImages(body.images);
        const files = parseFiles(app, body.files, app.scratchChatId);
        if (!body.message.trim() && images.length === 0 && files.length === 0)
          throw new HttpError(400, 'bad-request', 'message is required');
        // The New chat screen's picks (model, effort, mode); the Settings defaults fill the rest.
        const controls =
          body.controls === undefined || body.controls === null
            ? undefined
            : validateControls(body.controls, readDefaults(root).models);
        app.repo.requireWritable();
        const health = await requireClaude(app);
        // A folderless chat: its first message starts the chat the app already listed, under that id, in its own folder
        // (no worktree, no second chat).
        if (app.projectMode === 'scratch') {
          if (getChat(root, app.scratchChatId))
            throw new HttpError(409, 'chat-exists', 'This chat has already started.');
          const id = await app.chats.start({
            id: app.scratchChatId,
            message: body.message,
            images,
            files: ids(files),
            controls,
            claudeVersion: health.version,
          });
          setScratchTitle(
            app.scratchChatId,
            body.message,
            files.length ? files[0].name : undefined,
          );
          app.changed();
          return { id, repoId: app.id };
        }
        if (app.chats.activeId()) return startInWorktree(body, images, ids(files), controls);
        // The checkout holds another task's uncommitted work: the new chat gets a worktree so the two don't mix.
        // `inCheckout` (Resume on an unfinished task) means the chat is meant to continue that work right here. When a
        // worktree can't be made, the chat starts in the checkout as before.
        // Only for a committed repo: an app repo's new chat goes to a worktree only while another chat runs.
        if (
          app.projectMode !== 'machine' &&
          body.inCheckout !== true &&
          (await hasUncommitted(root))
        ) {
          try {
            return await app.startWorktreeChat({
              message: body.message,
              images,
              files: ids(files),
              controls,
            });
          } catch (e) {
            if (
              !(e instanceof HttpError) ||
              (e.code !== 'worktree-unavailable' && e.code !== 'worktree-no-shipline')
            )
              throw e;
          }
        }
        try {
          const id = await app.chats.start({
            message: body.message,
            images,
            files: ids(files),
            controls,
            claudeVersion: health.version,
          });
          return { id, repoId: app.id };
        } catch (e) {
          // Another request got in first: this one is "a chat started while another is active".
          if (e instanceof HttpError && e.code === 'chat-active' && app.chats.activeId())
            return startInWorktree(body, images, ids(files), controls);
          throw e;
        }
      },
    },
    {
      // What the New chat screen shows: how many chats run in this project and whether the next one gets a worktree.
      method: 'GET',
      path: '/api/chats/new-info',
      handler: () => app.worktreeInfo(),
    },
    {
      method: 'GET',
      path: '/api/chats/:id',
      handler: async ({ params, url }) => {
        const chat = withStatus(app, requireChat(app, params.id));
        app.chats.markSeen(chat.id); // opening a chat counts as seeing its error
        const limit = pageLimit(url);
        const { log, unavailable } = app.chats.log(chat.id);
        const entries = log.slice(undefined, limit);
        const first = entries.length ? entries[0].pos : log.lastPos + 1;
        const tasks = chatTasks(app, chat.task_dirs);
        return {
          // activeMs: the summed duration of the chat's turns (the header's total working time while idle).
          chat: {
            ...chat,
            activeMs: log.activeMs,
            fresh: { tokens: FRESH_TOKENS, breakMs: FRESH_BREAK_MS },
          },
          epoch: log.epoch,
          version: log.version,
          entries,
          // Entries below the in-memory part (or below this page) exist when the first one is not pos 1.
          has_earlier: first > 1,
          queue: app.chats.queue(chat.id),
          ...(unavailable ? { unavailable: true } : {}),
          tasks,
        };
      },
    },
    {
      // ?since=<version>&epoch=<epoch>: what changed after that version, with the chat's busy/ended state and its
      // prompts. 410 gap when the client has to refetch the page. ?before=<pos>&limit=: older entries.
      method: 'GET',
      path: '/api/chats/:id/events',
      handler: ({ params, url }) => {
        const chat = withStatus(app, requireChat(app, params.id));
        const before = intParam(url, 'before');
        const since = intParam(url, 'since');
        if (before !== undefined) return app.chats.earlier(chat.id, before, pageLimit(url));
        if (since === undefined)
          throw new HttpError(400, 'bad-request', 'since or before is required');
        const { log } = app.chats.log(chat.id);
        const entries = url.searchParams.get('epoch') === log.epoch ? log.since(since) : null;
        if (!entries) throw new HttpError(410, 'gap', 'Reload the chat: this log has changed.');
        return {
          entries,
          version: log.version,
          busy: chat.busy === true,
          busySince: chat.busySince ?? null,
          ended: chat.status === 'ended',
          prompts: app.prompts.pendingFor(chat.id),
          queue: app.chats.queue(chat.id),
        };
      },
    },
    {
      // Every message you sent in the chat, loaded or not, for the minimap: { anchors: [{ id, label, at }] }. `id` is
      // the timeline's `data-anchor` (`e<pos>`), `label` the first 3 lines (about 240 characters), `at` an ISO time or null.
      method: 'GET',
      path: '/api/chats/:id/anchors',
      handler: ({ params }) => {
        requireChat(app, params.id);
        return { anchors: app.chats.log(params.id).log.anchors() };
      },
    },
    {
      // The chat's agents (from Claude Code's own files), running ones first: { agents }.
      method: 'GET',
      path: '/api/chats/:id/agents',
      handler: ({ params }) => {
        requireChat(app, params.id);
        app.chats.agents.activity(params.id); // a running agent keeps this list live over SSE from now on
        return { agents: app.chats.agents.list(params.id) };
      },
    },
    {
      // One agent's prompt and steps: the last ?limit= (default 200) before ?before=<step index>, results cut to 20 lines.
      // ?step=<index> answers that one step in full (the "Show all" of a long result).
      method: 'GET',
      path: '/api/chats/:id/agents/:agentId',
      handler: ({ params, url }) => {
        requireChat(app, params.id);
        const step = intParam(url, 'step');
        if (step !== undefined) {
          const one = app.chats.agents.step(params.id, params.agentId, step);
          if (!one) throw new HttpError(404, 'not-found', 'No such step');
          return { step: one };
        }
        return app.chats.agents.steps(params.id, params.agentId, {
          before: intParam(url, 'before'),
          limit: pageLimit(url),
        });
      },
    },
    {
      // The chat's background commands (from its own Claude session file), newest first: { tasks }.
      method: 'GET',
      path: '/api/chats/:id/background',
      handler: ({ params }) => {
        requireChat(app, params.id);
        app.chats.background.activity(params.id); // a running task keeps this list live over SSE from now on
        return { tasks: app.chats.background.list(params.id) };
      },
    },
    {
      // One background task's output, last 256 KB: ?since=<byte offset> asks only for what came after it. The file is the
      // one the chat's own session file named, and only when it is a Claude task output in a temp folder.
      method: 'GET',
      path: '/api/chats/:id/background/:taskId/output',
      handler: ({ params, url }) => {
        requireChat(app, params.id);
        const task = app.chats.background.find(params.id, params.taskId);
        if (!task) throw new HttpError(404, 'not-found', 'No such background task');
        const out = readTaskOutput(task, { since: intParam(url, 'since') ?? 0 });
        if (!out)
          throw new HttpError(
            403,
            'not-a-task-output',
            'That is not a background task output file',
          );
        return out;
      },
    },
    {
      // One image of the chat: `t:<message uuid>:<index>` from the transcript, `l:<pos>:<index>` sent live.
      method: 'GET',
      path: '/api/chats/:id/images/:ref',
      handler: ({ params }) => {
        requireChat(app, params.id);
        const m = /^([tl]):([^:]+):(\d+)$/.exec(params.ref);
        if (!m) throw new HttpError(400, 'bad-request', 'Not an image reference');
        const img =
          m[1] === 't'
            ? readTranscriptImage(root, params.id, m[2], Number(m[3]))
            : app.chats.log(params.id).log.image(params.ref);
        if (!img) throw new HttpError(404, 'not-found', 'Image no longer available');
        return img;
      },
    },
    {
      // An upload (any file Claude can read besides an image): the raw bytes, ?name=<file name>. It waits unsent under the
      // data folder until a message carries its id in `files`. -> { id, name, size, kind: 'pdf' | 'notebook' | 'text' }
      method: 'POST',
      path: '/api/attachments',
      raw: true,
      maxBody: MAX_FILE_BYTES,
      handler: ({ body, url }) => {
        app.repo.requireWritable();
        const name = url.searchParams.get('name');
        if (!name) throw new HttpError(400, 'bad-request', 'name is required');
        const kind = classify(name, body);
        if (app.projectMode === 'scratch') checkInlineFile({ kind, size: body.length });
        cleanupPending();
        return savePending({ context: app.id, name, buf: body, kind });
      },
    },
    {
      // One attached file of the chat, as a download (never shown in the page's own origin).
      method: 'GET',
      path: '/api/chats/:id/attachments/:uploadId/:name',
      handler: ({ params, res }) => {
        requireChat(app, params.id);
        const f = resolveChatFile(params.id, params.uploadId, params.name);
        if (!f) throw new HttpError(404, 'not-found', 'That file is no longer there.');
        const data = readFileSync(f.file);
        res.writeHead(200, {
          'Content-Type': f.type,
          'Content-Length': data.length,
          'Content-Disposition': dispositionOf(f.name),
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'private, no-store',
        });
        res.end(data);
      },
    },
    {
      method: 'PUT',
      path: '/api/chats/:id/queue',
      maxBody: MAX_IMAGE_BODY,
      handler: ({ params, body }) => {
        app.repo.requireWritable();
        requireChat(app, params.id);
        if (!body || typeof body.text !== 'string')
          throw new HttpError(400, 'bad-request', 'text is required');
        if (body.id !== undefined && !Number.isInteger(body.id))
          throw new HttpError(400, 'bad-request', 'id must be an integer');
        const images = parseImages(body.images);
        const files = parseFiles(app, body.files, params.id);
        if (!body.text.trim() && images.length === 0 && files.length === 0)
          throw new HttpError(400, 'bad-request', 'text is required');
        return app.chats.setQueue(
          params.id,
          { text: body.text, images, files: ids(files) },
          body.id,
        );
      },
    },
    {
      method: 'DELETE',
      path: '/api/chats/:id/queue',
      handler: ({ params, url }) => {
        requireChat(app, params.id);
        app.chats.clearQueue(params.id, intParam(url, 'id'));
        return { ok: true };
      },
    },
    {
      method: 'POST',
      path: '/api/chats/:id/message',
      maxBody: MAX_IMAGE_BODY,
      handler: ({ params, body }) => {
        app.repo.requireWritable();
        requireChat(app, params.id);
        if (!body || typeof body.text !== 'string')
          throw new HttpError(400, 'bad-request', 'text is required');
        const images = parseImages(body.images);
        const files = parseFiles(app, body.files, params.id);
        if (!body.text.trim() && images.length === 0 && files.length === 0)
          throw new HttpError(400, 'bad-request', 'text is required');
        app.chats.send(params.id, body.text, images, ids(files));
        return { ok: true };
      },
    },
    {
      method: 'POST',
      path: '/api/chats/:id/shell',
      handler: ({ params, body }) => {
        requireChat(app, params.id);
        if (!body || typeof body.command !== 'string' || !body.command.trim())
          throw new HttpError(400, 'bad-request', 'command is required');
        app.repo.requireWritable();
        if (app.chats.activeId() !== params.id)
          throw new HttpError(409, 'chat-ended', 'This chat has ended.');
        const run = startShell({
          chatId: params.id,
          root,
          command: body.command,
          onEvent: (payload) => app.hub.send('shell', payload),
        });
        return { runId: run.runId };
      },
    },
    {
      method: 'POST',
      path: '/api/chats/:id/shell/:runId/stop',
      handler: ({ params }) => {
        requireChat(app, params.id);
        if (!stopRun(params.id, params.runId))
          throw new HttpError(404, 'not-found', 'No such running command');
        return { stopped: true };
      },
    },
    {
      method: 'GET',
      path: '/api/chats/:id/dev',
      handler: ({ params }) => {
        requireChat(app, params.id);
        return devView(params.id);
      },
    },
    {
      // Runs `commands.dev` in this chat's checkout or worktree. Nothing starts by itself.
      method: 'POST',
      path: '/api/chats/:id/dev',
      handler: async ({ params }) => {
        requireChat(app, params.id);
        app.repo.requireWritable();
        const command = devCommand();
        if (!command)
          throw new HttpError(
            400,
            'no-dev-command',
            'No dev command is set (commands.dev in config.yml).',
          );
        if (devServer.isActive(params.id))
          throw new HttpError(409, 'dev-running', 'The dev server is already running.');
        try {
          await devServer.start({
            chatId: params.id,
            root,
            command,
            onEvent: (payload) => app.hub.send('chat', payload),
          });
        } catch (e) {
          if (devServer.isActive(params.id))
            throw new HttpError(409, 'dev-running', 'The dev server is already running.');
          throw e;
        }
        return devView(params.id);
      },
    },
    {
      // Starts Preview with a command the user confirmed in the "Claude wants to start the dev server" card. With `save`, the
      // command is remembered in machine.json (machine projects).
      // A committed repo in the browser UI saves into config.yml through Setup's own save, which the client does.
      method: 'POST',
      path: '/api/chats/:id/dev/command',
      handler: async ({ params, body }) => {
        requireChat(app, params.id);
        app.repo.requireWritable();
        const command = body && typeof body.command === 'string' ? body.command.trim() : '';
        if (!command) throw new HttpError(400, 'bad-request', 'A command is required.');
        if (devServer.isActive(params.id))
          throw new HttpError(409, 'dev-running', 'The dev server is already running.');
        try {
          await devServer.start({
            chatId: params.id,
            root,
            command,
            auto: true,
            onEvent: (payload) => app.hub.send('chat', payload),
          });
        } catch (e) {
          if (devServer.isActive(params.id))
            throw new HttpError(409, 'dev-running', 'The dev server is already running.');
          throw e;
        }
        if (body.save === true) {
          const target = devServer.saveTargetOf(app);
          if (target === 'machine') {
            setMachineCommands(root, { commands: { dev: command } });
            app.repo.reloadConfig();
          }
        }
        return devView(params.id);
      },
    },
    {
      method: 'GET',
      path: '/api/dev/override',
      // The app-local override is gone (4.1.0): always empty, so an older screen's note finds nothing.
      handler: () => ({ override: '' }),
    },
    {
      // Removes the app-local dev command override (Setup, Commands).
      method: 'DELETE',
      path: '/api/dev/override',
      handler: () => {
        app.repo.requireWritable();
        devServer.writeDevOverride(root, '');
        return { override: '' };
      },
    },
    {
      method: 'DELETE',
      path: '/api/chats/:id/dev',
      handler: async ({ params }) => {
        requireChat(app, params.id);
        await devServer.stop(params.id);
        return devView(params.id);
      },
    },
    {
      // The PR follow-up state of the chat's task, or null: { number, url, state, base, unresolved, failing, conflicting,
      // newCount, lastChecked, ... } (see pr-watch.mjs), or { paused } while gh can't be read.
      method: 'GET',
      path: '/api/chats/:id/pr',
      handler: ({ params }) => {
        const chat = requireChat(app, params.id);
        return chat.task_dir && app.prWatch ? app.prWatch.view(chat.task_dir) : null;
      },
    },
    {
      // Address them: sends "Address the new PR feedback" (queued while Claude works). On a chat that has ended the message is
      // queued and the chat is resumed, like /continue with sendQueued; if the resume fails the message is taken out again.
      method: 'POST',
      path: '/api/chats/:id/pr/address',
      handler: async ({ params }) => {
        app.repo.requireWritable();
        requireChat(app, params.id);
        const result = app.chats.address(params.id, ADDRESS_MESSAGE);
        if (app.chats.activeId() === params.id) return result;
        try {
          await resumeChat(params.id, true);
        } catch (e) {
          try {
            app.chats.clearQueue(params.id, result.queue && result.queue.id);
          } catch {
            // Already sent or cancelled: nothing to take back.
          }
          throw e;
        }
        return { ...result, resumed: true };
      },
    },
    {
      // A closed PR: { finish: true } finishes the task, { finish: false } keeps it open (the notice goes away).
      method: 'POST',
      path: '/api/chats/:id/pr/close',
      handler: ({ params, body }) => {
        app.repo.requireWritable();
        const chat = requireChat(app, params.id);
        if (!body || typeof body.finish !== 'boolean')
          throw new HttpError(400, 'bad-request', 'finish must be true or false');
        const v =
          chat.task_dir && app.prWatch ? app.prWatch.close(chat.task_dir, body.finish) : null;
        if (!v)
          throw new HttpError(
            409,
            'pr-not-closed',
            'This task has no closed or merged PR to finish, or the repo needs a Shipline upgrade to finish it from here.',
          );
        return v;
      },
    },
    {
      method: 'GET',
      path: '/api/chat/commands',
      handler: ({ url }) => {
        const chatId = url && url.searchParams.get('chat');
        const init = chatId ? app.chats.initInfo(chatId) : null;
        return {
          commands: listCommands(root, {
            parseYaml: app.repo.lib.parseYaml,
            initCommands: init ? init.slashCommands : [],
            terminalCommands: init ? init.terminalSlashCommands : [],
          }),
        };
      },
    },
    {
      method: 'GET',
      path: '/api/chat/controls',
      handler: ({ url }) => {
        const chatId = url.searchParams.get('chat');
        if (chatId) requireChat(app, chatId);
        return app.chats.getControls(chatId || null);
      },
    },
    {
      method: 'POST',
      path: '/api/chat/controls',
      handler: ({ body }) => {
        if (!body || typeof body !== 'object' || Array.isArray(body))
          throw new HttpError(400, 'bad-request', 'A JSON object is required');
        const { chat: chatId, ...rest } = body;
        if (chatId !== undefined && chatId !== null) requireChat(app, chatId);
        const patch = validateControls(rest, readDefaults(root).models);
        if (!Object.keys(patch).length)
          throw new HttpError(400, 'bad-control', 'Nothing to change');
        return app.chats.setControls(chatId || null, patch);
      },
    },
    {
      method: 'POST',
      path: '/api/trust',
      handler: ({ body }) => trustRepo(root, body && body.path),
    },
    {
      method: 'POST',
      path: '/api/chats/:id/stop',
      handler: async ({ params, body }) => {
        requireChat(app, params.id);
        await app.chats.stop(params.id);
        if (body && body.removeWorktree === true) {
          const worktree = app.worktreeOf
            ? await app.removeOwnWorktree({ force: body.force === true })
            : { removed: false, reason: 'This chat does not run in a worktree' };
          return { ok: true, worktree };
        }
        return { ok: true };
      },
    },
    {
      // Is the fresh-chat line due for this chat? { offer, tokens, at, limit, breakMs } (fresh-chat.mjs decides; the UI asks when the
      // chat opens, when the window gets focus and once a minute).
      method: 'GET',
      path: '/api/chats/:id/fresh',
      handler: ({ params }) => {
        requireChat(app, params.id);
        return {
          ...app.freshChat.view(params.id),
          limit: FRESH_TOKENS,
          breakMs: FRESH_BREAK_MS,
        };
      },
    },
    {
      // Continue in a fresh chat (the line after a break): ends this chat and starts a new one in the same folder. -> { id, repoId }.
      // 409 for any reason it can't (busy, queued, a card waiting, background work, another chat active, no unfinished task, a
      // second press); nothing is stopped then.
      method: 'POST',
      path: '/api/chats/:id/fresh',
      handler: ({ params }) => {
        requireChat(app, params.id);
        return app.freshChat.switchFromButton(params.id);
      },
    },
    {
      // "Not now" on the line: the offer returns only after a later turn moves its time on.
      method: 'POST',
      path: '/api/chats/:id/fresh/dismiss',
      handler: ({ params }) => {
        requireChat(app, params.id);
        app.freshChat.dismiss(params.id);
        return { ok: true };
      },
    },
    {
      method: 'POST',
      path: '/api/chats/:id/interrupt',
      handler: async ({ params }) => {
        requireChat(app, params.id);
        await app.chats.interrupt(params.id);
        return { ok: true };
      },
    },
    {
      method: 'POST',
      path: '/api/chats/:id/kill',
      handler: ({ params }) => {
        requireChat(app, params.id);
        if (!app.chats.killOrphans(params.id))
          throw new HttpError(404, 'not-found', 'Nothing is left running');
        return { killed: true };
      },
    },
    {
      method: 'POST',
      path: '/api/chats/:id/continue',
      handler: async ({ params, body }) => {
        await resumeChat(params.id, Boolean(body && body.sendQueued === true));
        return { ok: true };
      },
    },
    // The live view of a QA run (laptop only).
    ...qaLiveRoutes(app, requireChat),
  ];
}
