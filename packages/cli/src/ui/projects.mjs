// The projects one `shipline ui` server serves: a lazily created context per repo, the install contexts for folders
// that have no Shipline yet, and the server-wide routes that list them (/api/projects, /api/overview, the CLI
// handoff). Node 20+, no dependencies.
import crypto from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, realpathSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { INTERFACE, semverGt } from '../interface.mjs';
import { parseYaml } from '../../templates/shipline/bin/lib.mjs';
import {
  findProject,
  groupNameOf,
  projectId,
  readRegistry,
  realRootOf,
  registerQuietly,
  registryFile,
  unregisterProject,
} from '../registry.mjs';
import { mainRoot, markMachineRoot, peekStore, storeDir, uiDir } from '../store.mjs';
import {
  addMachineRepo,
  committedOlder,
  ensureMachineSetup,
  findMachineRepo,
  isDirectory,
  machineChatFlags,
  chatSettings,
  machinePaths,
  readMachineRepos,
  refreshMachineData,
  removeMachineRepo,
  touchMachineRepo,
} from '../machine.mjs';
import { routes as diagnosticsRoutes } from './diagnostics.mjs';
import { findAnyProject } from './find-project.mjs';
import { createChats } from './chat.mjs';
import { createFreshChat } from './fresh-chat.mjs';
import { stop as stopDevServer, stopForRoot as stopDevServersIn } from './dev-server.mjs';
import { routes as chatRoutes, worktreeNote } from './chat-routes.mjs';
import {
  canCreate,
  createChatWorktree,
  envFilesOf,
  hasUncommitted,
  listChatWorktrees,
  pruneMissing,
  removeChatWorktree,
} from './worktrees.mjs';
import { initRepo, resolveGitIdentity } from './accounts.mjs';
import { HttpError, laptopOnly } from './http.mjs';
import { installedRoutes, routes as installRoutes } from './install-routes.mjs';
import { createLogger, withLogger } from './log.mjs';
import { createPrompts, promptTimeoutFromEnv } from './prompts.mjs';
import {
  MACHINE,
  configFileOf,
  findRepoRoot,
  gitBranch,
  gitCommonDir,
  gitRootOf,
  installRootFor,
  loadRepoLib,
  probeRepo,
  resolveRepo,
} from './repo.mjs';
import { safeEqual } from './auth.mjs';
import { deleteTranscript } from './transcript.mjs';
import { MIN_CLAUDE_VERSION, claudeHealth } from './claude.mjs';
import { removeChatFiles } from './attachments.mjs';
import { redact } from './log.mjs';
import { addChat, getChat, listChats, liveLock, removeChat, renameChat } from './sessions.mjs';
import {
  defaultProjectsLocation,
  routes as preferencesRoutes,
  readPreferences,
  writePreferences,
} from './preferences.mjs';
import {
  SCRATCH,
  checkProjectName,
  chatIdOf,
  chatRoot,
  createScratchChat,
  deleteScratchChat,
  getScratchChat,
  isChatId,
  listScratchChats,
  markScratchMoved,
  moveSession,
  chatRootPeek,
  renameScratchChat,
  repoIdOf,
  scratchChatFlags,
} from './scratch-chats.mjs';
import { createPr, ghVersion } from './pr.mjs';
import { createPrWatch } from './pr-watch.mjs';
import { createTickets } from './tickets.mjs';
import { routes as setupRoutes } from './setup.mjs';
import { makeTaskView, readOpenTasks, readTask, routes as taskRoutes } from './tasks.mjs';
import { createLiveReview } from './live-review.mjs';
import { createAutoReview } from './live-review-auto.mjs';
import { liveReviewRoutes } from './live-review-routes.mjs';
import { createUsage } from './usage/routes.mjs';
import { startTaskWatch } from './watch.mjs';
import { initBlocked, parentBlocked } from './git-init-safety.mjs';
import { migrateAppRepos } from './app-migration.mjs';
import { routes as workflowExportRoutes } from './workflow-export.mjs';

const CLAUDE_HEALTH_TTL_MS = 60_000;
// Create waits this long for a folderless chat's turn to end before it interrupts it (Detailed design 11).
const TURN_END_WAIT_MS = 60_000;
const INTERRUPT_END_WAIT_MS = 12_000;
const RESUME_START_WAIT_MS = 20_000;
const CONTINUE_LINE = (root) => `The project folder is ready at ${root}; continue.`;
const BRIEF_REQUEST =
  'Write a short brief of this conversation so that it can be continued in a new project: what the user wants to build, what was decided, and what is still open. Reply with the brief only.';
// The chat routes a folderless chat serves (chat-routes.mjs keeps its one table; Detailed design 1), as "METHOD path".
const SCRATCH_CHAT_ROUTES = new Set([
  'GET /api/chats',
  'POST /api/chats',
  'GET /api/chats/:id',
  'GET /api/chats/:id/events',
  'POST /api/chats/:id/message',
  'PUT /api/chats/:id/queue',
  'DELETE /api/chats/:id/queue',
  'POST /api/chats/:id/interrupt',
  'POST /api/chats/:id/stop',
  'POST /api/chats/:id/kill',
  'POST /api/chats/:id/continue',
  'GET /api/chats/:id/images/:ref',
  'GET /api/chats/:id/attachments/:uploadId/:name',
  'POST /api/attachments',
  'GET /api/chats/:id/agents',
  'GET /api/chats/:id/agents/:agentId',
  'GET /api/chats/:id/anchors',
  'GET /api/chat/commands',
  'GET /api/chat/controls',
  'POST /api/chat/controls',
]);
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const LOG_TAIL_LINES = 50;

// What `shipline ui` opened: the NOT_GIT guidance the open route answers with.
const NOT_GIT_MESSAGE = 'Shipline needs a git repository. Run `git init` in this folder first.';

// app: the server (hub, port, auth, remote, uiVersion, serverKey, serverLogger). Returns the project manager.
export function createProjects(app) {
  const contexts = new Map(); // id -> ProjectContext ({ mode: 'repo' | 'install' })
  const creating = new Map(); // id -> Promise<ProjectContext>: concurrent first requests share one creation
  const configCache = new Map(); // config path -> { mtimeMs, info }, for repos that aren't loaded
  // Repos this server was pointed at (start folder, handoff) that the registry could not record (an unwritable home):
  // they are still served and listed, for this run.
  const adopted = new Map(); // id -> root
  const moving = new Set(); // folderless chat ids whose Create is running
  const promptTimeoutMs = promptTimeoutFromEnv(); // read at server start (contexts are created later)
  let scheduled = false;
  let stopped = false;
  // The latest future reset time of any chat's usage-limit hit (ISO), or null. `limitEnds` holds each chat's reset time
  // (ms) while it is in the future; `limitTimers` clears it, and the chat's banner, when the time comes.
  let usageLimitUntil = null;
  const limitEnds = new Map(); // `${repoId}:${chatId}` -> ms
  const limitTimers = new Map(); // same key -> timeout
  // The desktop app: repos it opened with Shipline committed (4.0.0) become machine repos, once (app-migration.mjs).
  if (app.desktop) migrateAppRepos({ log: (event, data) => app.serverLogger.log(event, data) });
  const usage = createUsage(app);
  usage.start();
  const liveReview = createLiveReview(app, { refresh: usage.refreshed });
  const auto = createAutoReview({ liveReview, hub: app.hub });

  // ---------- usage limits (GET /api/app-info, the `app-info` event) ----------

  const usageBannerId = (chatId) => `usage-limit:${chatId}`;
  const appInfo = () => ({ app: Boolean(app.desktop), usageLimitUntil });

  function recomputeUsageLimit() {
    const now = Date.now();
    let latest = 0;
    for (const [key, ms] of limitEnds) {
      if (ms <= now) limitEnds.delete(key);
      else latest = Math.max(latest, ms);
    }
    const next = latest ? new Date(latest).toISOString() : null;
    if (next === usageLimitUntil) return;
    usageLimitUntil = next;
    if (!stopped) app.hub.send('app-info', appInfo());
  }

  function untrackUsageLimit(key) {
    clearTimeout(limitTimers.get(key));
    limitTimers.delete(key);
    limitEnds.delete(key);
    recomputeUsageLimit();
  }

  // Counts `resetAt` (ISO or null) toward `usageLimitUntil` while it is in the future; `onExpire` runs at that time.
  function trackUsageLimit(key, resetAt, onExpire) {
    clearTimeout(limitTimers.get(key));
    limitTimers.delete(key);
    const ms = resetAt ? Date.parse(resetAt) : NaN;
    if (Number.isFinite(ms) && ms > Date.now()) {
      limitEnds.set(key, ms);
      // setTimeout caps at about 24.8 days: a later reset is checked again when this fires.
      const timer = setTimeout(
        function fire() {
          if (stopped) return;
          const left = ms - Date.now();
          if (left > 1000) {
            const again = setTimeout(fire, Math.min(left, 2 ** 31 - 1));
            again.unref();
            limitTimers.set(key, again);
            return;
          }
          limitTimers.delete(key);
          limitEnds.delete(key);
          if (onExpire) onExpire();
          recomputeUsageLimit();
        },
        Math.min(ms - Date.now(), 2 ** 31 - 1),
      );
      timer.unref();
      limitTimers.set(key, timer);
    } else limitEnds.delete(key);
    recomputeUsageLimit();
  }

  // After a start: the chats' saved usage-limit records with a future reset time count again (their notices come back with
  // the logs; the banners were only ever live).
  function rebuildUsageLimits() {
    const note = (repoId, chats) => {
      for (const c of chats)
        if (c.usageLimit && c.usageLimit.resetAt)
          trackUsageLimit(`${repoId}:${c.id}`, c.usageLimit.resetAt, null);
    };
    try {
      // Only once a project list exists: reading a missing one writes it (registry.mjs readRegistry), and a start must not
      // register anything (an install-mode start writes nothing).
      const entries = existsSync(registryFile())
        ? repoEntries()
        : app.desktop
          ? readMachineRepos().map((e) => ({ id: e.id, root: e.root, mode: MACHINE }))
          : [];
      for (const entry of entries) {
        if (probeRepo(entry.root, entry.mode).state !== 'ok') continue;
        note(entry.id, listChats(entry.root));
      }
      if (app.desktop)
        for (const c of listScratchChats()) {
          const root = chatRootPeek(c.id);
          if (peekStore(root)) note(repoIdOf(c.id), listChats(root));
        }
    } catch (e) {
      app.serverLogger.log('usage-limit-rebuild-failed', { message: e && e.message });
    }
  }

  // ---------- contexts ----------

  // What the per-repo modules get instead of the single `app`: the same shape (repo, hub, port, prompts, chats,
  // ...), with events tagged by repoId and a logger of its own.
  function baseContext(id, root) {
    const connectFns = [];
    const banners = new Map();
    const ctx = {
      id,
      root,
      mode: 'repo',
      // 'repo' (Shipline committed in the repo), 'machine' (the desktop app's setup; nothing in the repo) or 'scratch' (a chat
      // without a folder).
      projectMode: 'repo',
      // The machine setup a chat is started with (claude.mjs buildArgs), or null for a committed repo. `chatId`: for a machine
      // project, the chat's own settings file when it has personal skills to read (machine.mjs chatSettings), else the shared one.
      machineFlags: (chatId) => {
        if (ctx.projectMode === SCRATCH) return scratchChatFlags();
        if (ctx.projectMode !== MACHINE) return null;
        // A worktree has no .claude/settings.local.json (untracked, so it stays in the main checkout): the hooks
        // always come from --settings here, whatever the terminal toggle says.
        const flags = ctx.worktreeOf
          ? { ...machineChatFlags(ctx.root), settings: machinePaths().settings }
          : machineChatFlags(ctx.root);
        const own = chatSettings(ctx.root, chatId, { full: Boolean(ctx.worktreeOf) });
        return own ? { ...flags, settings: own } : flags;
      },
      install: null,
      repo: null,
      group: null,
      // The main project's id when this context serves a chat worktree (see worktrees.mjs), else null.
      worktreeOf: null,
      uiVersion: app.uiVersion,
      // The desktop app's server (chat.mjs sets the app marker, install-routes.mjs and claude.mjs word things for the app).
      desktop: app.desktop,
      promptTimeoutMs,
      get port() {
        return app.port;
      },
      logger: app.serverLogger,
      log: (event, data) => ctx.logger.log(event, data),
      // A chat turn ended with an error (chat.mjs): an Auto review checkpoint.
      onChatError: (chat) => auto.onChatError(ctx.worktreeOf || id, root, chat),
      prompts: null,
      chats: null,
      watch: null,
      prWatch: null,
      table: [],
      banners,
      connectFns,
      hub: {
        send: (type, data, eventId) => {
          app.hub.send(type, { ...data, repoId: id }, eventId);
          // A task's steps changed: the flat chat list carries them, and the PR counts follow what `pr-feedback` marked seen.
          if (type === 'tasks') {
            scheduleChange();
            if (ctx.prWatch) ctx.prWatch.recompute();
            // Auto review: a step that just ended, or a task that just left the list, is a checkpoint.
            auto.onTasks(ctx.worktreeOf || id, root, data && data.tasks);
          }
        },
        size: () => app.hub.size(),
        onConnect: (fn) => connectFns.push(fn),
      },
      addBanner(banner) {
        banners.set(banner.id, banner);
        ctx.hub.send('banner', banner);
      },
      // Takes a banner away (by id), here and in every open page (a `banner` event with `removed`, and its `kind`). A no-op
      // when it isn't there.
      removeBanner(id) {
        const banner = banners.get(id);
        if (!banner) return;
        banners.delete(id);
        ctx.hub.send('banner', { id, kind: banner.kind, removed: true });
      },
      // A chat hit its usage limit (chat.mjs): `{ at, text, resetAt }`. A banner of its own (the CLI's browser UI shows it),
      // and the app-wide `usageLimitUntil` until the reset time, when both go away again.
      noteUsageLimit(chatId, record) {
        const bannerId = usageBannerId(chatId);
        // A reset time that has already passed leaves nothing to show.
        if (record.resetAt && Date.parse(record.resetAt) <= Date.now())
          return ctx.forgetUsageLimit(chatId);
        ctx.addBanner({
          id: bannerId,
          kind: 'usage-limit',
          chatId,
          text: record.text,
          resetAt: record.resetAt,
          at: record.at,
        });
        trackUsageLimit(`${id}:${chatId}`, record.resetAt, () => ctx.removeBanner(bannerId));
      },
      // The chat is gone: nothing of its usage limit is left to show.
      forgetUsageLimit(chatId) {
        untrackUsageLimit(`${id}:${chatId}`);
        ctx.removeBanner(usageBannerId(chatId));
      },
      // { at, mcpServers } of the most recent chat's system/init in any repo, or null when no chat has started since
      // the server did (the Jira ticket picker's detection).
      latestMcpInit() {
        let best = null;
        for (const c of contexts.values()) {
          if (c.mode === SCRATCH) continue;
          const init = c.chats && c.chats.latestInit();
          if (init && (!best || init.at > best.at)) best = init;
        }
        return best;
      },
      // POST /api/chats while a chat is active here: makes a worktree, starts the chat in its own context.
      startWorktreeChat: (body) => startWorktreeChat(ctx, body),
      // What the New chat screen shows (GET /api/chats/new-info).
      worktreeInfo: () => worktreeInfo(ctx),
      // Ending this worktree chat with "also remove its worktree".
      removeOwnWorktree: (opts) => removeWorktree(ctx.id, opts),
      // The `projects` event: registration, state, waiting or chatRunning changed.
      changed: () => scheduleChange(),
      // { count, items: [{ chatId, reason }], chatRunning }
      waitingInfo() {
        const items = [];
        const seen = new Set();
        const add = (list) => {
          for (const w of list) {
            if (seen.has(w.chatId)) continue;
            seen.add(w.chatId);
            items.push(w);
          }
        };
        if (ctx.prompts) add(ctx.prompts.waiting());
        if (ctx.chats) add(ctx.chats.unseenErrors());
        // New PR feedback, or a closed PR waiting for a decision.
        if (ctx.prWatch) add(ctx.prWatch.waiting());
        return {
          count: items.length,
          items,
          chatRunning: Boolean(ctx.chats && ctx.chats.activeId()),
        };
      },
      // After a successful install: the same context, now with the repo's full routes. Requests that arrive
      // meanwhile share the one switch; a failed switch can be tried again.
      switching: null,
      async switchToRepo() {
        if (ctx.mode === 'repo') return;
        ctx.switching ||= resolveRepo(ctx.install.root)
          .then((repo) => enterRepoMode(ctx, repo))
          .catch((e) => {
            ctx.switching = null;
            throw e;
          });
        await ctx.switching;
      },
    };
    return ctx;
  }

  // Builds what a repo needs (log, store, prompts, chats, watch) on `ctx` and its route table.
  async function enterRepoMode(ctx, repo) {
    storeDir(repo.root);
    ctx.logger = createLogger(path.join(uiDir(repo.root), 'ui.log'));
    ctx.repo = repo;
    ctx.projectMode = repo.mode;
    ctx.root = repo.root;
    ctx.group = ctx.group || gitCommonDir(repo.root);
    await withLogger(ctx.logger, async () => {
      ctx.log('start', { root: repo.root, uiVersion: app.uiVersion, node: process.version });
      ctx.log('version', { repo: repo.version, ui: INTERFACE, state: repo.state });
      ctx.prompts = createPrompts(ctx);
      ctx.chats = createChats(ctx);
      ctx.freshChat = createFreshChat(ctx);
      ctx.tickets = createTickets(ctx);
      ctx.pr = createPr(ctx);
      ctx.prWatch = createPrWatch(ctx);
      try {
        ctx.watch = await startTaskWatch(ctx);
      } catch (e) {
        await ctx.chats.close();
        throw e;
      }
      ctx.prWatch.start();
      ctx.table = [
        ...diagnosticsRoutes(ctx),
        ...ctx.prompts.routes(),
        ...chatRoutes(ctx),
        ...chatManageRoutes(ctx),
        ...setupRoutes(ctx),
        ...taskRoutes(ctx),
        ...ctx.tickets.routes(),
        ...ctx.pr.routes(),
        ...installedRoutes(ctx),
        // Commit the workflow to the repo (the app's repos only).
        ...(ctx.projectMode === MACHINE ? workflowExportRoutes(ctx) : []),
      ];
    });
    ctx.mode = 'repo'; // last: until now the install routes answer
  }

  async function createRepoContext(id, root, entry) {
    let repo;
    try {
      if (entry && entry.mode === MACHINE) ensureMachineSetup();
      repo = await resolveRepo(root, entry && entry.mode);
    } catch (e) {
      throw new HttpError(
        500,
        'repo-load-failed',
        `Could not load the repo's .shipline/bin/lib.mjs: ${e.message}`,
      );
    }
    const ctx = baseContext(id, repo.root);
    ctx.worktreeOf = (entry && entry.worktreeOf) || null;
    try {
      await enterRepoMode(ctx, repo);
    } catch (e) {
      app.serverLogger.log('context-error', { id, root, message: e && e.message });
      throw new HttpError(
        500,
        'repo-load-failed',
        e && e.message ? e.message : 'Could not open this repo',
      );
    }
    contexts.set(id, ctx);
    scheduleChange();
    return ctx;
  }

  // A project this server can serve, as { id, root, group, mode, ... }: the registry, a machine-mode repo, or an adopted one.
  function lookup(id) {
    // The app reads its own (machine) repos first: every repo there uses the machine setup, committed Shipline or not.
    if (app.desktop) {
      const first = findMachineRepo(id);
      if (first) return { ...first, mode: MACHINE };
    }
    const reg = findProject(id);
    if (reg) return { ...reg, mode: 'repo' };
    const machine = findMachineRepo(id);
    if (machine) return { ...machine, mode: MACHINE };
    return adopted.has(id) ? { id, root: adopted.get(id), group: null, mode: 'repo' } : null;
  }

  // The context for a request to /api/repos/:repoId/..., created on first use. Throws 404 unknown-repo, 410
  // repo-missing, 409 repo-too-old or repo-newer.
  async function contextFor(id) {
    if (app.desktop && chatIdOf(id)) return scratchContextFor(id);
    const loaded = contexts.get(id);
    if (loaded) {
      if (
        loaded.mode === 'repo' &&
        !existsSync(configFileOf(loaded.repo.root, loaded.projectMode)) // a machine project: its config is the global one
      )
        throw new HttpError(410, 'repo-missing', 'Folder not found');
      if (
        loaded.mode === 'repo' &&
        loaded.projectMode === MACHINE &&
        !isDirectory(loaded.repo.root)
      )
        throw new HttpError(410, 'repo-missing', 'Folder not found');
      return loaded;
    }
    let p = creating.get(id);
    if (!p) {
      const entry = lookup(id);
      if (!entry) throw new HttpError(404, 'unknown-repo', 'No such project');
      const probe = probeRepo(entry.root, entry.mode);
      if (probe.state === 'missing') throw new HttpError(410, 'repo-missing', probe.message);
      if (probe.state === 'pre-1.0') throw new HttpError(409, 'repo-too-old', probe.message);
      if (probe.state === 'repo-newer') throw new HttpError(409, 'repo-newer', probe.message);
      p = createRepoContext(id, entry.root, entry).finally(() => creating.delete(id));
      creating.set(id, p);
    }
    return p;
  }

  // An install context for a folder without Shipline: in memory only, "Not set up" until Install succeeds or it is
  // dismissed. Its id is the registry id of the install root, so the URL stays the same after Install; a repeat
  // handoff for the same folder reuses it.
  function openInstall(dir) {
    const root = installRootFor(dir);
    const id = projectId(root);
    const existing = contexts.get(id);
    if (existing) return existing;
    const ctx = baseContext(id, root);
    ctx.mode = 'install';
    ctx.install = { root, isGit: gitRootOf(dir) !== null };
    ctx.group = gitCommonDir(root);
    ctx.table = installRoutes(ctx);
    contexts.set(id, ctx);
    scheduleChange();
    return ctx;
  }

  // Stops a loaded repo's file watch and chats, releases its lock and drops it. A chat that runs is the caller's
  // check (409 chat-running).
  async function dispose(ctx) {
    contexts.delete(ctx.id);
    if (ctx.watch) await ctx.watch.close();
    if (ctx.prWatch) ctx.prWatch.stop();
    if (ctx.tickets) ctx.tickets.close();
    if (ctx.chats) await ctx.chats.close();
    ctx.connectFns.length = 0;
  }

  // ---------- chats without a folder (the desktop app; scratch-chats.mjs) ----------

  // The context of one folderless chat, created on its first request. It reuses the chat machinery (prompts, chats, relay,
  // stream) on the chat's private folder and mounts only the routes a plain conversation needs. It is never written to the
  // registry or machine/repos.json, and list() skips it.
  async function scratchContextFor(id) {
    const loaded = contexts.get(id);
    if (loaded) return loaded;
    let p = creating.get(id);
    if (!p) {
      const chatId = chatIdOf(id);
      const entry = chatId ? getScratchChat(chatId) : null;
      if (!entry) throw new HttpError(404, 'unknown-repo', 'No such project');
      if (entry.movedTo)
        throw new HttpError(410, 'chat-moved', 'This chat moved to a project.', entry.movedTo);
      p = createScratchContext(id, entry).finally(() => creating.delete(id));
      creating.set(id, p);
    }
    return p;
  }

  async function createScratchContext(id, entry) {
    const root = chatRoot(entry.id);
    markMachineRoot(root); // the store key of the current scheme, as for a machine project
    const ctx = baseContext(id, root);
    ctx.mode = SCRATCH;
    ctx.projectMode = SCRATCH;
    ctx.scratchChatId = entry.id;
    ctx.onChatError = () => {}; // no Auto review checkpoint for a conversation
    storeDir(root);
    ctx.logger = createLogger(path.join(uiDir(root), 'ui.log'));
    // What the chat modules read of a repo: no config, no setup, always writable (Detailed design 9).
    ctx.repo = {
      root,
      mode: SCRATCH,
      lib: { parseYaml },
      version: null,
      state: 'ok',
      versionMessage: null,
      getConfig: () => ({ cfg: null }),
      reloadConfig() {},
      requireWritable() {},
    };
    try {
      await withLogger(ctx.logger, async () => {
        ctx.log('start', { root, uiVersion: app.uiVersion, node: process.version, scratch: true });
        ctx.prompts = createPrompts(ctx);
        ctx.chats = createChats(ctx);
        ctx.table = [
          ...diagnosticsRoutes(ctx),
          ...ctx.prompts.routes(),
          ...chatRoutes(ctx).filter((r) => SCRATCH_CHAT_ROUTES.has(`${r.method} ${r.path}`)),
          {
            method: 'PATCH',
            path: '/api/chats/:id',
            handler: ({ params, body }) => renameChatRoute(ctx, params.id, body),
          },
          {
            method: 'POST',
            path: '/api/project/create',
            handler: ({ body, who }) => createProject(ctx, body, who),
          },
        ];
      });
    } catch (e) {
      app.serverLogger.log('context-error', { id, root, message: e && e.message });
      throw new HttpError(
        500,
        'repo-load-failed',
        e && e.message ? e.message : 'Could not open this chat',
      );
    }
    contexts.set(id, ctx);
    return ctx;
  }

  // GET /api/chats-folderless: [{ id, repoId, title, createdAt, lastActive, running, waiting, movedTo }] by latest activity
  // (`lastActive` is the session's last_active; null before the first message), and where the new project card starts.
  function folderlessList() {
    const chats = listScratchChats()
      .map((c) => {
        const ctx = contexts.get(repoIdOf(c.id));
        let lastActive = null;
        try {
          const s = listChats(chatRootPeek(c.id)).find((x) => x.id === c.id);
          lastActive = (s && (s.last_active || s.created)) || null;
        } catch {
          // No session yet.
        }
        const w =
          ctx && ctx.mode === SCRATCH ? ctx.waitingInfo() : { count: 0, chatRunning: false };
        return {
          id: c.id,
          repoId: repoIdOf(c.id),
          title: c.title,
          createdAt: c.createdAt,
          lastActive,
          running: w.chatRunning,
          waiting: w.count,
          movedTo: c.movedTo ? { ...c.movedTo, name: path.basename(c.movedTo.root || '') } : null,
        };
      })
      .sort((a, b) =>
        String(b.lastActive || b.createdAt).localeCompare(String(a.lastActive || a.createdAt)),
      );
    return { chats, projectsLocation: defaultProjectsLocation() };
  }

  // POST /api/chats-folderless
  function newFolderless() {
    const entry = createScratchChat();
    scheduleChange();
    return { id: entry.id, repoId: repoIdOf(entry.id) };
  }

  // DELETE /api/chats-folderless/:id: stops the chat when it runs, removes its folder, store and session file (never the copy
  // in a project it moved to) and its entry.
  async function deleteFolderless(chatId, who) {
    laptopOnly(who);
    if (!isChatId(chatId) || !getScratchChat(chatId))
      throw new HttpError(404, 'unknown-chat', 'No such chat');
    if (moving.has(chatId)) throw new HttpError(409, 'busy', 'This chat is becoming a project.');
    const entry = getScratchChat(chatId);
    const ctx = contexts.get(repoIdOf(chatId));
    if (ctx) {
      await withLogger(ctx.logger, () => ctx.chats.stop(chatId)).catch(() => {});
      await dispose(ctx);
    }
    untrackUsageLimit(`${repoIdOf(chatId)}:${chatId}`);
    deleteScratchChat(chatId);
    // The attached files go with the chat, except when the chat kept its id in a project (a resume move): the project chat
    // owns them now. A move by brief started another chat, so the old id's folder is no one's.
    if (!entry.movedTo || entry.movedTo.chatId !== chatId) removeChatFiles(chatId);
    app.serverLogger.log('folderless-deleted', { chatId });
    scheduleChange();
    return { ok: true };
  }

  // The folder was made here and holds nothing but .git (or nothing): a failed Create takes it away again.
  function removeIfEmpty(dir) {
    try {
      const left = readdirSync(dir).filter((n) => n !== '.git');
      if (left.length === 0) rmSync(dir, { recursive: true, force: true });
    } catch {
      // Already gone.
    }
  }

  // POST /api/repos/chat-<id>/project/create { name, parent, identity?, promptId? }: makes <parent>/<name> with git and the
  // machine setup, then moves the conversation into it (Detailed design 4, 6, 11, 12).
  // -> { repoId, chatId, root, mode: 'resume' | 'brief' | 'kept' } ('kept': nothing carried over, the folderless chat stays)
  async function createProject(ctx, body, who) {
    laptopOnly(who);
    const chatId = ctx.scratchChatId;
    if (!isObject(body)) throw new HttpError(400, 'bad-request', 'A JSON object is required');
    if (moving.has(chatId))
      throw new HttpError(409, 'busy', 'This chat is already becoming a project.');
    const scratchEntry = getScratchChat(chatId);
    if (!scratchEntry || scratchEntry.movedTo)
      throw new HttpError(409, 'chat-moved', 'This chat already moved to a project.');

    // 1-5 of Detailed design 6, before anything is made.
    if (typeof body.parent !== 'string' || !path.isAbsolute(body.parent))
      throw new HttpError(400, 'bad-dir', 'The location must be an absolute path.');
    const parent = path.resolve(body.parent);
    if (!isDirectory(parent)) throw new HttpError(400, 'bad-dir', `${parent} is not a folder.`);
    const blocked = parentBlocked(parent);
    if (blocked) throw new HttpError(409, 'init-not-here', blocked.message, blocked);
    if (gitRootOf(parent))
      throw new HttpError(
        409,
        'already-git',
        'This location is inside a git repository, so a project here would be nested in it.',
      );
    const name = checkProjectName(body.name);
    if (!name)
      throw new HttpError(400, 'bad-name', 'Pick a folder name with letters, digits, - . or _.');
    const target = path.join(parent, name);
    if (existsSync(target))
      throw new HttpError(409, 'exists', 'A folder with that name is already there.');
    const identity = isObject(body.identity) ? body.identity : {};
    await resolveGitIdentity(parent, identity);

    // The chat must have started (a session file to move) and, without a waiting request_project call, be idle.
    if (!getChat(ctx.root, chatId))
      throw new HttpError(409, 'chat-empty', 'Say something in this chat first.');
    const card = ctx.prompts.projectCardOf(chatId);
    const callWaiting = Boolean(card && !card.offer);
    if (!callWaiting && ctx.chats.busyInfo(chatId).busy)
      throw new HttpError(409, 'chat-busy', 'Wait for Claude to finish answering, then try again.');

    moving.add(chatId);
    try {
      mkdirSync(target);
      let entry;
      try {
        await initRepo(target, identity);
        try {
          ensureMachineSetup();
          entry = addMachineRepo(target);
          refreshMachineData(entry.root);
        } catch (e) {
          throw new HttpError(500, 'machine-failed', `Could not set up this repo (${e.message})`);
        }
      } catch (e) {
        removeIfEmpty(target);
        throw e;
      }
      app.serverLogger.log('project-created', { id: entry.id, root: entry.root, chatId });
      try {
        writePreferences({ projectsLocation: parent });
        app.hub.send('preferences', readPreferences());
      } catch {
        // The location is only a convenience for next time.
      }
      scheduleChange();
      const result = await moveChat(ctx, scratchEntry, entry, callWaiting, body.promptId);
      return result;
    } finally {
      moving.delete(chatId);
    }
  }

  // After the project exists: answers the request_project call, ends the folderless chat's process, moves the session and
  // continues in the project (or hands a brief over). Never throws once the project exists.
  async function moveChat(ctx, scratchEntry, project, callWaiting, promptId) {
    const chatId = scratchEntry.id;
    const chats = ctx.chats;
    // Detailed design 11: answer the call, let the turn end (or interrupt it), stop the process.
    ctx.prompts.projectCreated(chatId, project.root, promptId);
    try {
      if (callWaiting && !(await chats.waitIdle(chatId, TURN_END_WAIT_MS))) {
        await chats.interrupt(chatId).catch(() => {});
        await chats.waitIdle(chatId, INTERRUPT_END_WAIT_MS);
      }
      await withLogger(ctx.logger, () => chats.stop(chatId));
    } catch (e) {
      app.serverLogger.log('move-stop-failed', { chatId, message: e && e.message });
    }

    let mode = 'resume';
    let newChatId = chatId;
    let newCtx = null;
    try {
      newCtx = await contextFor(project.id);
      if (!(await continueInProject(ctx, newCtx, scratchEntry, project)))
        throw new Error('The chat did not resume in the new project');
    } catch (e) {
      app.serverLogger.log('move-resume-failed', { chatId, message: e && e.message });
      // Detailed design 12: with no brief either, the folderless chat is kept (not marked moved), so nothing is lost.
      try {
        const fallback = await startFromBrief(ctx, newCtx, scratchEntry, project);
        newChatId = fallback.chatId;
        mode = fallback.carried ? 'brief' : 'kept';
      } catch (e2) {
        // Not even an empty chat could start in the project: the answer points at the folderless chat, which is kept.
        app.serverLogger.log('move-brief-chat-failed', { chatId, message: e2 && e2.message });
        newChatId = chatId;
        mode = 'kept';
      }
    }
    if (mode !== 'kept')
      markScratchMoved(chatId, {
        repoId: project.id,
        root: project.root,
        chatId: newChatId,
        at: new Date().toISOString(),
      });
    await dispose(ctx);
    scheduleChange();
    return { repoId: project.id, chatId: newChatId, root: project.root, mode };
  }

  // The same chat, in the new project: its session file copied, then resumed with the "folder is ready" line. true when claude
  // came up; false (with the half-made entry taken out again) when it did not.
  async function continueInProject(ctx, newCtx, scratchEntry, project) {
    const chatId = scratchEntry.id;
    try {
      moveSession(ctx.root, project.root, chatId);
    } catch (e) {
      app.serverLogger.log('move-session-failed', { chatId, message: e && e.message });
      return false;
    }
    const now = new Date().toISOString();
    const known = getChat(ctx.root, chatId);
    addChat(project.root, {
      id: chatId,
      title: scratchEntry.title || 'Chat',
      created: scratchEntry.createdAt || now,
      last_active: now,
      task_dir: null,
      task_dirs: [],
      status: 'ended',
      // The picks carry over, so the project chat resumes as it was.
      ...(known && known.controls ? { controls: known.controls } : {}),
    });
    try {
      const health = await claudeInfo();
      await withLogger(newCtx.logger, async () => {
        await newCtx.chats.resume({ id: chatId, claudeVersion: health.version });
        newCtx.chats.send(chatId, CONTINUE_LINE(project.root));
      });
      if (await newCtx.chats.waitStarted(chatId, RESUME_START_WAIT_MS)) return true;
    } catch (e) {
      app.serverLogger.log('move-resume-error', { chatId, message: e && e.message });
    }
    await withLogger(newCtx.logger, () => newCtx.chats.stop(chatId)).catch(() => {});
    removeChat(project.root, chatId);
    return false;
  }

  // The fallback: a brief written by the folderless chat (resumed in its own folder), then a new chat in the project that
  // starts from it. When even that fails the new chat says the conversation could not be carried over.
  // -> { chatId: the new chat's id, carried: whether a brief was obtained }
  async function startFromBrief(ctx, newCtx, scratchEntry, project) {
    let brief = '';
    try {
      const health = await claudeInfo();
      await withLogger(ctx.logger, async () => {
        await ctx.chats.resume({ id: scratchEntry.id, claudeVersion: health.version });
        brief = (await ctx.chats.ask(scratchEntry.id, BRIEF_REQUEST)).trim();
      });
    } catch (e) {
      app.serverLogger.log('move-brief-failed', {
        chatId: scratchEntry.id,
        message: e && e.message,
      });
    }
    await withLogger(ctx.logger, () => ctx.chats.stop(scratchEntry.id)).catch(() => {});
    const message = brief
      ? `Continuing from an earlier conversation: ${brief}`
      : "The earlier conversation couldn't be carried over.";
    const ctxOfProject = newCtx || (await contextFor(project.id));
    const health = await claudeInfo();
    const newChatId = await withLogger(ctxOfProject.logger, () =>
      ctxOfProject.chats.start({
        message,
        title: scratchEntry.title || undefined,
        claudeVersion: health.version,
      }),
    );
    return { chatId: newChatId, carried: Boolean(brief) };
  }

  // ---------- SSE ----------

  // Pending prompts and banners are sent again on every SSE connect, tagged with their repo.
  app.hub.onConnect((reply) => {
    reply('app-info', appInfo());
    for (const ctx of contexts.values()) {
      const tagged = (type, data) => reply(type, { ...data, repoId: ctx.id });
      for (const b of ctx.banners.values()) tagged('banner', b);
      for (const fn of ctx.connectFns) {
        try {
          fn(tagged);
        } catch {
          // One module's failure must not stop the stream.
        }
      }
    }
  });

  function scheduleChange() {
    if (scheduled || stopped) return;
    scheduled = true;
    setImmediate(() => {
      scheduled = false;
      if (stopped || app.hub.size() === 0) return;
      // Both lists first, then `chats` before `projects`: a chat that moved to another project (its worktree was removed)
      // must already have its new project in the chat list when the old project leaves the project list.
      Promise.all([list(), chatsList()])
        .then(([projects, chats]) => {
          app.hub.send('chats', chats);
          app.hub.send('projects', projects);
          if (app.desktop) app.hub.send('chats-folderless', folderlessList());
        })
        .catch((e) => app.serverLogger.log('projects-error', { message: e && e.message }));
    });
  }

  // ---------- listing (no contexts are created) ----------

  // { configError }: from the loaded repo, or (cached by the file's mtime) from its own lib.
  async function configInfoOf(entry, ctx, state) {
    const projectMode = entry.mode || 'repo';
    if (ctx && ctx.mode === 'repo') {
      const { error } = ctx.repo.getConfig();
      return { configError: error || null };
    }
    if (state === 'missing') return { configError: null };
    const file = configFileOf(entry.root, projectMode);
    let mtimeMs = 0;
    try {
      mtimeMs = statSync(file).mtimeMs;
    } catch {
      return { configError: null };
    }
    const hit = configCache.get(file);
    if (hit && hit.mtimeMs === mtimeMs) return hit.info;
    let info = { configError: null };
    try {
      const lib = await loadRepoLib(entry.root, projectMode);
      lib.loadConfig(entry.root);
    } catch (e) {
      // An unreadable config or lib.
      info = { configError: (e && e.message) || 'The config could not be read' };
    }
    configCache.set(file, { mtimeMs, info });
    return info;
  }

  const versionOf = (v) => (v ? { package: v.package ?? null, interface: v.interface } : null);

  // A worktree whose branch still carries pre-2.2 hooks keeps its own task store (they don't know the shared one).
  function sharedStoreNote(root, probe) {
    if (probe.state !== 'ok' || !probe.version || probe.version.interface >= 2) return null;
    try {
      return mainRoot(root) !== realpathSync(root)
        ? "Older Shipline hooks: tasks aren't shared with other worktrees until this branch is upgraded."
        : null;
    } catch {
      return null;
    }
  }

  // The folder as the cards show it: `~/…` under the home folder, so the page never has to know the home folder.
  function displayRootOf(root) {
    const home = os.homedir();
    if (root === home) return '~';
    return root.startsWith(home + path.sep) ? `~${root.slice(home.length)}` : root;
  }

  async function describe(entry) {
    const ctx = contexts.get(entry.id);
    const probe = probeRepo(entry.root, entry.mode);
    const w = ctx && ctx.mode === 'repo' ? ctx.waitingInfo() : { count: 0, chatRunning: false };
    return {
      id: entry.id,
      mode: entry.mode || 'repo',
      root: entry.root,
      displayRoot: displayRootOf(entry.root),
      name: path.basename(entry.root),
      group: entry.group ?? null,
      groupName: groupNameOf(entry.group),
      branch: gitBranch(entry.root),
      worktreeOf: entry.worktreeOf ?? null,
      state: probe.state,
      version: versionOf(probe.version),
      loaded: Boolean(ctx && ctx.mode === 'repo'),
      waiting: w.count,
      chatRunning: w.chatRunning,
      message: probe.message,
      note: sharedStoreNote(entry.root, probe),
      // The app only: the repo's committed Shipline is older than 4.1.0, so its hooks still run next to the app's.
      ...(app.desktop && entry.mode === MACHINE && committedOlder(entry.root)
        ? { committedOlder: true }
        : {}),
    };
  }

  function describeInstall(ctx) {
    return {
      id: ctx.id,
      mode: 'repo',
      root: ctx.install.root,
      displayRoot: displayRootOf(ctx.install.root),
      name: path.basename(ctx.install.root),
      group: ctx.group,
      groupName: groupNameOf(ctx.group),
      branch: gitBranch(ctx.install.root),
      worktreeOf: null,
      state: 'install',
      version: null,
      loaded: true,
      waiting: 0,
      chatRunning: false,
      message: 'Not set up',
    };
  }

  // GET /api/projects: the registry (sorted by path) plus the install contexts.
  async function list() {
    let { projects } = readRegistry();
    const machineRepos = app.desktop ? readMachineRepos() : [];
    const machineIds = new Set(machineRepos.map((m) => m.id));
    // A chat worktree whose folder was deleted by hand is dropped from git and from the list it was recorded in (the
    // registry, or the app's own repos.json).
    if (allEntries().some((p) => p.chatWorktree && !existsSync(p.root))) {
      await pruneMissing(allEntries());
      projects = readRegistry().projects;
    }
    const out = [];
    const listed = new Set();
    // In the app a registry entry whose root is also a machine repo is that machine repo (listed below).
    for (const entry of projects) {
      if (machineIds.has(entry.id)) continue;
      listed.add(entry.id);
      out.push(await describe(entry));
    }
    // Repos the desktop app uses with the machine setup: their own list, so an older CLI never sees them.
    for (const entry of readMachineRepos()) {
      if (listed.has(entry.id)) continue;
      listed.add(entry.id);
      out.push(await describe({ ...entry, mode: MACHINE }));
    }
    for (const [id, root] of adopted) {
      if (listed.has(id)) continue;
      listed.add(id);
      out.push(await describe({ id, root, group: null }));
    }
    for (const ctx of contexts.values()) {
      if (listed.has(ctx.id) || ctx.mode === SCRATCH) continue; // a folderless chat is not a project
      if (ctx.mode === 'install') out.push(describeInstall(ctx));
      // Serving, but the registry couldn't be written: still listed.
      else
        out.push(
          await describe({
            id: ctx.id,
            root: ctx.repo.root,
            group: ctx.group,
            mode: ctx.projectMode,
          }),
        );
    }
    // Chats in a worktree count toward the main project.
    for (const p of out) {
      if (!p.worktreeOf) continue;
      const main = out.find((m) => m.id === p.worktreeOf);
      if (!main) continue;
      main.waiting += p.waiting;
      main.chatRunning = main.chatRunning || p.chatRunning;
    }
    return out;
  }

  // Every entry of both lists, the registry's and the app's own (marked mode: 'machine'): what the worktree code
  // (pruning, Maintenance) reads, so a worktree finds its main project in either list.
  function allEntries() {
    const machine = readMachineRepos().map((r) => ({ ...r, mode: MACHINE }));
    // In the app a registry entry whose root is also a machine repo is skipped: the machine repo is the project.
    const ids = new Set(app.desktop ? machine.map((r) => r.id) : []);
    const registry = readRegistry().projects.filter((p) => !ids.has(p.id));
    return app.desktop ? [...machine, ...registry] : [...registry, ...machine];
  }

  // The unfinished tasks of one repo for the combined view, without a context. Files and checks are left out.
  async function openTasksOf(entry, ctx) {
    try {
      const root = ctx && ctx.mode === 'repo' ? ctx.repo.root : entry.root;
      const view = makeTaskView({ repo: { root } });
      return readOpenTasks(root).map((t) => {
        const v = view(t);
        return {
          dir: v.dir,
          slug: v.slug,
          title: v.title,
          type: v.type,
          branch: v.branch,
          ticket: v.key ?? null,
          steps: v.steps.map((s) => ({
            id: s.id,
            name: s.name,
            status: s.status,
            ...(s.custom ? { custom: true } : {}),
          })),
        };
      });
    } catch {
      return [];
    }
  }

  // The most recently active chat bound to a task: `chats` are the project's sessions (one store shared by its
  // worktrees), so a worktree chat counts and a chat of a removed worktree does not. Null when none.
  function latestChatOf(chats, known, dir) {
    let best = null;
    for (const c of chats) {
      if (c.task_dir !== dir) continue;
      if (c.worktree_id && !known.has(c.worktree_id)) continue;
      const at = String(c.last_active || c.created || '');
      if (!best || at > best.at) best = { id: c.id, at };
    }
    return best ? best.id : null;
  }

  // The unfinished task a waiting chat is on, as { repoId, slug, stepName }, from the chat's current task_dir.
  // `repoId` is the main project's. Null for a chat without a task, a finished, abandoned or missing task.
  function waitingTaskOf(root, mainId, chat) {
    if (!chat || !chat.task_dir) return null;
    try {
      const t = readTask(root, chat.task_dir);
      if (!t || t.legacy || t.manifest.complete || t.manifest.abandoned) return null;
      const v = makeTaskView({ repo: { root } })(t);
      const cur = v.steps.find((s) => s.status === 'current');
      if (!cur) return null;
      return { repoId: mainId, slug: v.slug, stepName: cur.name };
    } catch {
      return null;
    }
  }

  // ---------- chats (the flat list), health ----------

  // Every repo this server can serve, as { id, root, worktreeOf? }: the registry, the adopted ones and any loaded repo.
  // No probing.
  function repoEntries() {
    const out = [];
    const seen = new Set();
    const add = (id, root, worktreeOf, mode) => {
      if (seen.has(id)) return;
      seen.add(id);
      out.push({
        id,
        root,
        ...(worktreeOf ? { worktreeOf } : {}),
        ...(mode === MACHINE ? { mode } : {}),
      });
    };
    // The app reads its machine repos first (a registry entry for the same root is skipped by `seen`).
    if (app.desktop) for (const e of readMachineRepos()) add(e.id, e.root, e.worktreeOf, MACHINE);
    for (const e of readRegistry().projects) add(e.id, e.root, e.worktreeOf);
    for (const e of readMachineRepos()) add(e.id, e.root, e.worktreeOf, MACHINE);
    for (const [id, root] of adopted) add(id, root);
    for (const ctx of contexts.values())
      if (ctx.mode === 'repo') add(ctx.id, ctx.repo.root, null, ctx.projectMode);
    return out;
  }

  // The task a chat is bound to, as { type, step, steps }, read from the task files (no context). `step` is the id of the
  // current step, else the first pending one, else the last (null for a task from Shipline 2.x, which has no steps).
  function chatTaskOf(entry, chat, view) {
    if (!chat.task_dir) return null;
    try {
      const t = readTask(entry.root, chat.task_dir);
      if (!t) return null;
      const v = view(t);
      const steps = v.steps.map((s) => ({ id: s.id, name: s.name, status: s.status }));
      const current =
        steps.find((s) => s.status === 'current') ||
        steps.find((s) => s.status === 'pending') ||
        steps[steps.length - 1];
      return { type: v.type, step: current ? current.id : null, steps };
    } catch {
      return null;
    }
  }

  // GET /api/chats: every chat of every `ok` project, newest activity first. Built from sessions.json and the task
  // files; `waiting` only for loaded repos (only they can have a prompt or an unseen error).
  async function chatsList() {
    const out = [];
    const entries = repoEntries();
    const known = new Set(entries.map((e) => e.id));
    for (const entry of entries) {
      if (probeRepo(entry.root, entry.mode).state !== 'ok') continue;
      const ctx = contexts.get(entry.id);
      const loaded = ctx && ctx.mode === 'repo';
      const sessions = sessionsOf(entry, known);
      const view = sessions.some((c) => c.task_dir)
        ? makeTaskView({ repo: { root: entry.root } })
        : null;
      const waiting = new Map();
      if (loaded) for (const w of ctx.waitingInfo().items) waiting.set(w.chatId, w.reason);
      const branch = entry.worktreeOf ? gitBranch(entry.root) : null;
      const lock = sessions.some((c) => c.status === 'active')
        ? liveLock(entry.root, app.port)
        : null;
      for (const c of sessions) {
        // Ended the way chat-routes.mjs withStatus reads it: recorded as ended, or active with nothing running it.
        const running =
          (loaded && ctx.chats && ctx.chats.activeId() === c.id) ||
          Boolean(lock && lock.session_id === c.id);
        out.push({
          busy: Boolean(loaded && ctx.chats && ctx.chats.busyInfo(c.id).busy),
          ended: c.status !== 'active' || !running,
          id: c.id,
          repoId: entry.id,
          mainRepoId: entry.worktreeOf || entry.id,
          title: c.title,
          updatedAt: c.last_active || c.created || null,
          task: view && c.task_dir ? chatTaskOf(entry, c, view) : null,
          waiting: waiting.get(c.id) ?? null,
          ...(entry.worktreeOf ? { worktree: { path: entry.root, branch } } : {}),
          ...(c.worktree_id && !known.has(c.worktree_id) ? { worktreeRemoved: true } : {}),
        });
      }
    }
    out.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
    return out;
  }

  // The sessions one project lists. The session index is shared by a repo's worktrees (one store), so a chat that
  // ran in a worktree belongs to that worktree's project, and to the main project only once the worktree is gone.
  function sessionsOf(entry, known) {
    const all = listChats(entry.root);
    if (entry.worktreeOf) return all.filter((c) => c.worktree_id === entry.id);
    return all.filter((c) => !c.worktree_id || !known.has(c.worktree_id));
  }

  // GET /api/chats/:chatId/repo
  function chatRepo(chatId) {
    const entries = repoEntries();
    const known = new Set(entries.map((e) => e.id));
    for (const entry of entries) {
      if (probeRepo(entry.root, entry.mode).state !== 'ok') continue;
      if (sessionsOf(entry, known).some((c) => c.id === chatId)) return { repoId: entry.id };
    }
    // No project has it: a folderless chat that has not moved (a moved one is in its project, found above).
    if (app.desktop && isChatId(chatId)) {
      const scratch = getScratchChat(chatId);
      if (scratch && !scratch.movedTo) return { repoId: repoIdOf(chatId), scratch: true };
    }
    throw new HttpError(404, 'unknown-chat', 'No such chat');
  }

  let claudeCache = null; // { at, value }
  async function claudeInfo() {
    if (claudeCache && Date.now() - claudeCache.at < CLAUDE_HEALTH_TTL_MS) return claudeCache.value;
    let value;
    try {
      const h = await claudeHealth(MIN_CLAUDE_VERSION, { desktop: app.desktop });
      value = {
        path: h.bin,
        installed: h.installed,
        version: h.version,
        signedIn: h.loggedIn,
        meetsMinVersion: h.meetsMinVersion,
        minVersion: h.minVersion,
      };
    } catch (e) {
      value = {
        path: null,
        installed: false,
        version: null,
        signedIn: false,
        meetsMinVersion: false,
        minVersion: MIN_CLAUDE_VERSION,
        error: e && e.message,
      };
    }
    claudeCache = { at: Date.now(), value };
    return value;
  }

  // The installed gh's version, or null when gh is missing (asked at most once a minute).
  let ghCache = null; // { at, value }
  async function ghInfo() {
    if (ghCache && Date.now() - ghCache.at < CLAUDE_HEALTH_TTL_MS) return ghCache.value;
    const value = await ghVersion();
    ghCache = { at: Date.now(), value };
    return value;
  }

  // red: Claude missing or not signed in, repo-newer / pre-1.0, a config parse error. amber: missing, other warnings.
  // green otherwise.
  function dotOf({ state, configError, warnings }, claude) {
    if (!claude.installed || !claude.signedIn) return 'red';
    if (state === 'repo-newer' || state === 'pre-1.0' || configError) return 'red';
    if (state === 'missing' || state === 'install') return 'amber';
    if (warnings > 0) return 'amber';
    return 'green';
  }

  // Per-project health rows, without loading contexts (warnings come from loaded ones; for the rest, what files say).
  async function projectHealth(claude, projects) {
    const rows = [];
    for (const p of projects || (await list())) {
      const ctx = contexts.get(p.id);
      let configError = null;
      let lock = null;
      if (p.state !== 'install') {
        configError = (await configInfoOf({ root: p.root, mode: p.mode }, ctx, p.state))
          .configError;
        if (p.state !== 'missing') {
          const l = liveLock(p.root, app.port);
          if (l) lock = { pid: l.pid ?? null, port: l.port ?? null };
        }
      }
      const warnings =
        ctx && ctx.mode === 'repo'
          ? [...ctx.banners.keys()].filter((b) => !b.startsWith('usage-limit:')).length
          : configError
            ? 1
            : 0;
      const row = {
        id: p.id,
        state: p.state,
        configError,
        lock,
        warnings,
        message: p.message,
        version: p.version,
        // A machine project always runs the app's own setup: there is nothing to upgrade.
        upgradeAvailable: Boolean(
          p.state === 'ok' &&
          p.mode !== MACHINE &&
          p.version &&
          p.version.package &&
          semverGt(app.uiVersion, p.version.package),
        ),
      };
      row.dot = dotOf(row, claude);
      rows.push(row);
    }
    return rows;
  }

  // GET /api/health
  async function health() {
    const claude = await claudeInfo();
    const projects = await projectHealth(
      claude,
      (await list()).filter((p) => !p.worktreeOf),
    );
    return {
      machine: {
        uiVersion: app.uiVersion,
        cliVersion: app.uiVersion,
        claude,
        gh: await ghInfo(),
        node: process.version,
        port: app.port,
        phone: app.remote ? app.remote.snapshot() : null,
        logTail: redact(app.serverLogger.tail(LOG_TAIL_LINES)),
      },
      projects,
    };
  }

  // GET /api/overview: waiting chats (loaded repos only: only they can have running chats), the project cards and
  // unfinished tasks, each item carrying its repoId; `attention` counts the projects whose health dot isn't green.
  async function overview() {
    const all = await list();
    const list0 = all.filter((p) => !p.worktreeOf); // chat worktrees count toward their main project
    const claude = await claudeInfo();
    const healthRows = await projectHealth(claude, list0);
    const needsYou = [];
    const tasks = [];
    const projects = [];
    for (const w of all) {
      const ctx = contexts.get(w.id);
      const main = w.worktreeOf && all.find((m) => m.id === w.worktreeOf);
      if (!main || !ctx || ctx.mode !== 'repo') continue;
      const chatsOf = new Map(listChats(w.root).map((c) => [c.id, c]));
      for (const x of ctx.waitingInfo().items)
        needsYou.push({
          repoId: w.id,
          repoName: main.name,
          chatId: x.chatId,
          title: chatsOf.get(x.chatId)?.title ?? 'Chat',
          reason: x.reason,
          task: waitingTaskOf(w.root, main.id, chatsOf.get(x.chatId)),
        });
    }
    for (const p of list0) {
      const ctx = contexts.get(p.id);
      const h = healthRows.find((r) => r.id === p.id);
      const card = {
        ...p,
        uiVersion: app.uiVersion,
        dot: h.dot,
        upgradeAvailable: h.upgradeAvailable,
        unfinished: 0,
      };
      projects.push(card);
      if (p.state === 'install' || p.state === 'missing') continue;
      let chats = [];
      try {
        chats = listChats(p.root);
      } catch {
        // No chats.
      }
      const chatsOf = new Map(chats.map((c) => [c.id, c]));
      if (ctx && ctx.mode === 'repo') {
        for (const w of ctx.waitingInfo().items) {
          needsYou.push({
            repoId: p.id,
            repoName: p.name,
            chatId: w.chatId,
            title: chatsOf.get(w.chatId)?.title ?? 'Chat',
            reason: w.reason,
            task: waitingTaskOf(p.root, p.id, chatsOf.get(w.chatId)),
          });
        }
      }
      if (p.state === 'ok') {
        const open = await openTasksOf({ root: p.root }, ctx);
        const known = new Set(all.map((e) => e.id));
        card.unfinished = open.length;
        for (const t of open)
          tasks.push({
            repoId: p.id,
            repoName: p.name,
            ...t,
            chatId: latestChatOf(chats, known, t.dir),
          });
      }
    }
    return {
      needsYou,
      projects,
      tasks,
      attention: healthRows.filter((r) => r.dot !== 'green').length,
    };
  }

  // DELETE /api/projects/:repoId: unregisters only. The store and files are untouched.
  async function remove(id) {
    const ctx = contexts.get(id);
    if (ctx && ctx.mode === 'install') {
      contexts.delete(id);
      scheduleChange();
      return { ok: true };
    }
    const entry = lookup(id);
    if (!entry && !ctx) throw new HttpError(404, 'unknown-repo', 'No such project');
    const root = entry ? entry.root : ctx.repo.root;
    const lock = liveLock(root, app.port);
    if ((ctx && ctx.chats && ctx.chats.activeId()) || lock)
      throw new HttpError(409, 'chat-running', 'A chat is running in this project. Stop it first.');
    if (ctx) await dispose(ctx);
    try {
      // A machine project leaves repos.json only; its store and machine.json stay.
      if (entry && entry.mode === MACHINE) removeMachineRepo(id);
      else unregisterProject(id);
    } catch (e) {
      throw new HttpError(
        500,
        'registry-failed',
        `Could not update the project list (${e.message})`,
      );
    }
    app.serverLogger.log('unregistered', { id, root });
    scheduleChange();
    return { ok: true };
  }

  // ---------- worktrees (parallel chats) ----------

  // The main checkout a context's worktree chats come from: its own, or (for a worktree context) the one it was made from.
  function mainOf(ctx) {
    const entry = ctx.worktreeOf ? findAnyProject(ctx.worktreeOf) : null;
    return entry ? { id: entry.id, root: entry.root } : { id: ctx.id, root: ctx.repo.root };
  }

  // POST /api/chats while a chat is active in `ctx`: a worktree, a repo context for it, and the chat started there
  // (the same code path as a normal start, with the worktree note in front of the first message).
  // -> { id, repoId }. A failure after the folder was made removes the worktree again.
  async function startWorktreeChat(ctx, { message, images, files, controls }) {
    const main = mainOf(ctx);
    const machine = ctx.projectMode === MACHINE;
    const chatId = crypto.randomUUID();
    const wt = await createChatWorktree({ root: main.root, mainId: main.id, chatId, machine });
    let wtCtx = null;
    try {
      wtCtx = await contextFor(wt.id);
      wtCtx.repo.requireWritable();
      const note = worktreeNote(wt);
      await withLogger(wtCtx.logger, async () => {
        wtCtx.log('worktree-chat', { root: wt.root, branch: wt.branch, ref: wt.ref });
        await wtCtx.chats.start({
          id: chatId,
          message: message.trim() ? `${note}\n\n${message}` : note,
          title: message,
          images,
          files,
          controls,
          claudeVersion: (await claudeInfo()).version,
        });
      });
      return { id: chatId, repoId: wt.id };
    } catch (e) {
      const entry = findAnyProject(wt.id);
      if (wtCtx) await dispose(wtCtx).catch(() => {});
      if (entry)
        await removeChatWorktree(entry, main.root, {
          force: true,
          unregister: unregisterOf(entry),
        }).catch(() => {});
      scheduleChange();
      throw e;
    }
  }

  // The unregister function for a worktree entry: the app's list for an app repo's worktree, else the registry.
  const unregisterOf = (entry) => (entry.mode === MACHINE ? removeMachineRepo : unregisterProject);

  // GET /api/chats/new-info
  async function worktreeInfo(ctx) {
    const machine = ctx.projectMode === MACHINE;
    const main = mainOf(ctx);
    let activeChats = 0;
    for (const c of contexts.values())
      if (
        c.mode === 'repo' &&
        c.chats &&
        (c.id === main.id || c.worktreeOf === main.id) &&
        c.chats.activeId()
      )
        activeChats++;
    const check = await canCreate(main.root, { machine });
    const chatRunning = Boolean(ctx.chats.activeId());
    const checkoutDirty = !chatRunning && (await hasUncommitted(ctx.repo.root));
    return {
      activeChats,
      checkoutDirty,
      // An app repo's new chat goes to a worktree only while another chat runs; the dirty-checkout rule is for
      // committed repos.
      worktreeWillBeCreated: (machine ? chatRunning : chatRunning || checkoutDirty) && check.ok,
      blocked: check.ok ? null : check.reason,
      base: check.base ? check.base.ref : '',
      copies: check.ok ? await envFilesOf(main.root) : [],
    };
  }

  // GET /api/worktrees
  async function listWorktrees() {
    await pruneMissing(allEntries());
    return listChatWorktrees(allEntries(), (e) => {
      const ctx = contexts.get(e.id);
      if (ctx && ctx.chats && ctx.chats.activeId()) return 'active';
      return liveLock(e.root, app.port) ? 'active' : 'ended';
    });
  }

  // DELETE /api/worktrees/:repoId, and ending a chat with "also remove its worktree". Refused while a chat is active.
  async function removeWorktree(repoId, { force = false } = {}) {
    const entry = findAnyProject(repoId);
    if (!entry || !entry.chatWorktree)
      throw new HttpError(404, 'unknown-worktree', 'No such chat worktree');
    const ctx = contexts.get(repoId);
    const active = ctx && ctx.chats ? ctx.chats.activeId() : null;
    if (active || liveLock(entry.root, app.port))
      throw new HttpError(409, 'chat-active', 'End the chat first.', { chatId: active });
    const main = findAnyProject(entry.worktreeOf);
    const mainRootPath = main ? main.root : path.dirname(entry.group || entry.root);
    await stopDevServersIn(entry.root).catch(() => {}); // a dev server running in it would hold the folder
    const result = await removeChatWorktree(entry, mainRootPath, {
      force,
      unregister: unregisterOf(entry),
    });
    if (result.removed) {
      if (ctx) await dispose(ctx);
      app.serverLogger.log('worktree-removed', { id: repoId, root: entry.root, force });
      scheduleChange();
    }
    return result;
  }

  // ---------- renaming and deleting a chat ----------

  const TITLE_MAX = 120;
  // The title of a PATCH body: trimmed, 1-120 characters.
  function titleOfBody(body) {
    const title = isObject(body) && typeof body.title === 'string' ? body.title.trim() : '';
    if (!title || title.length > TITLE_MAX)
      throw new HttpError(400, 'bad-title', `A title of 1 to ${TITLE_MAX} characters is required.`);
    return title;
  }

  // PATCH /api/chats/:id { title }: the chat's title in sessions.json (a folderless chat's in chats.json), and the `chats` event.
  function renameChatRoute(ctx, chatId, body) {
    const title = titleOfBody(body);
    if (ctx.mode === SCRATCH) {
      if (!ctx.scratchChatId || ctx.scratchChatId !== chatId || !renameScratchChat(chatId, title))
        throw new HttpError(404, 'not-found', 'No such chat');
    } else if (!isChatId(chatId) || !renameChat(ctx.root, chatId, title)) {
      throw new HttpError(404, 'not-found', 'No such chat');
    }
    scheduleChange();
    return { ok: true, title };
  }

  // The chat routes of a repo context that live here because they need the project manager: rename, and delete.
  function chatManageRoutes(ctx) {
    return [
      {
        method: 'PATCH',
        path: '/api/chats/:id',
        handler: ({ params, body }) => renameChatRoute(ctx, params.id, body),
      },
      {
        method: 'DELETE',
        path: '/api/chats/:id',
        handler: ({ params, who }) => deleteChat(ctx, params.id, who),
      },
    ];
  }

  // DELETE /api/chats/:id: stops the chat when it runs, takes it out of sessions.json and deletes Claude's session file for
  // it (the direct path only) with its <id>/ folder. A worktree chat's worktree goes too when it is clean; a dirty one is
  // kept. -> { ok, worktree?: 'removed' | 'kept', reason? }
  async function deleteChat(ctx, chatId, who) {
    laptopOnly(who);
    const chat = isChatId(chatId) ? getChat(ctx.root, chatId) : null;
    // A chat belongs to the project its session list entry names: a worktree's own, else the main checkout's.
    const owned =
      chat &&
      (ctx.worktreeOf
        ? chat.worktree_id === ctx.id
        : !chat.worktree_id || !lookup(chat.worktree_id));
    if (!owned) throw new HttpError(404, 'not-found', 'No such chat');
    const sessionRoot = ctx.root;
    const main = mainOf(ctx);
    await withLogger(ctx.logger, () => ctx.chats.stop(chatId)).catch(() => {});
    let result = { ok: true };
    if (ctx.worktreeOf) {
      // The existing remove-worktree sequence (it stops the worktree's dev servers); it keeps a worktree with changes.
      const r = await removeWorktree(ctx.id);
      result = r.removed
        ? { ok: true, worktree: 'removed' }
        : { ok: true, worktree: 'kept', reason: r.reason };
    } else {
      await stopDevServer(chatId).catch(() => {});
    }
    removeChat(main.root, chatId);
    // An imported session (4.3.0) belongs to Claude Code, not to Shipline: it stays, also when a later version made the entry.
    if (!chat.imported) deleteTranscript(sessionRoot, chatId);
    removeChatFiles(chatId);
    ctx.forgetUsageLimit(chatId);
    ctx.removeBanner(`lost-task:${chatId}`);
    app.serverLogger.log('chat-deleted', { chatId, repoId: ctx.id, worktree: result.worktree });
    scheduleChange();
    return result;
  }

  // ---------- opening a folder (the desktop app, and the install wizard's "Use without installing") ----------

  // POST /api/projects/open { dir, mode? } -> { repoId, mode, root } when it is open, or { install: true, root, repoId }
  // when the folder has no Shipline yet and the wizard must choose (committed install or the machine setup). A folder with
  // committed Shipline is opened as that repo's own project (mode 'machine' on it is 409); a folder outside git is 400.
  // In the desktop app every git folder opens as a machine project, committed Shipline or not, and `install` is never
  // answered. This is the only place a machine project is registered.
  async function openFolder(body) {
    if (!body || typeof body.dir !== 'string' || !body.dir)
      throw new HttpError(400, 'bad-request', 'dir is required');
    if (!path.isAbsolute(body.dir))
      throw new HttpError(400, 'bad-dir', 'dir must be an absolute path.');
    if (body.mode !== undefined && body.mode !== MACHINE)
      throw new HttpError(400, 'bad-request', "mode can only be 'machine'");
    const dir = path.resolve(body.dir);
    if (!isDirectory(dir)) throw new HttpError(400, 'bad-dir', `${dir} is not a directory.`);

    const repoRoot = app.desktop ? null : findRepoRoot(dir);
    if (repoRoot) {
      if (body.mode === MACHINE)
        throw new HttpError(
          409,
          'committed-setup',
          "This repo has Shipline committed; it uses the repo's own setup.",
        );
      const id = projectId(repoRoot);
      if (
        !registerQuietly(repoRoot, (m) => app.serverLogger.log('registry-warning', { message: m }))
      )
        adopted.set(id, repoRoot);
      scheduleChange();
      return { repoId: id, mode: 'repo', root: repoRoot };
    }
    const gitRoot = gitRootOf(dir);
    if (!gitRoot) {
      // initBlocked: the desktop app offers "Initialize git here" only when it is null (git-init-safety.mjs).
      const blocked = initBlocked(dir);
      throw new HttpError(400, 'not-git', NOT_GIT_MESSAGE, { dir, initBlocked: blocked });
    }

    const real = realRootOf(gitRoot);
    const id = projectId(real);
    const known = findMachineRepo(id);
    if (app.desktop || known || body.mode === MACHINE) {
      try {
        ensureMachineSetup();
        // Re-adding refreshes lastOpenedAt; the commands are detected again while they were never edited.
        if (known) touchMachineRepo(id);
        else addMachineRepo(real);
        refreshMachineData(real);
      } catch (e) {
        throw new HttpError(500, 'machine-failed', `Could not set up this repo (${e.message})`);
      }
      // The install wizard's context for this folder gives way to the project (they share one id).
      const wizard = contexts.get(id);
      if (wizard && wizard.mode === 'install') contexts.delete(id);
      app.serverLogger.log('opened', { id, root: real, mode: MACHINE });
      scheduleChange();
      return { repoId: id, mode: MACHINE, root: real };
    }
    const ctx = openInstall(real);
    return { install: true, root: ctx.install.root, repoId: ctx.id };
  }

  // ---------- handoff ----------

  function requireKey(req) {
    const supplied = req.headers['x-shipline-key'];
    if (typeof supplied !== 'string' || !supplied || !safeEqual(supplied, app.serverKey))
      throw new HttpError(403, 'bad-key', 'Wrong server key');
  }

  // POST /api/handoff { dir, remote }: registers the folder's repo (or opens an install context for it), turns on
  // phone access when asked, and returns a one-time login link that opens it.
  async function handoff(body) {
    if (!body || typeof body.dir !== 'string' || !body.dir)
      throw new HttpError(400, 'bad-request', 'dir is required');
    if (!path.isAbsolute(body.dir))
      throw new HttpError(400, 'bad-dir', 'dir must be an absolute path.');
    const dir = path.resolve(body.dir);
    let isDir = false;
    try {
      isDir = statSync(dir).isDirectory();
    } catch {
      isDir = false;
    }
    if (!isDir) throw new HttpError(400, 'bad-dir', `${dir} is not a directory.`);

    const repoRoot = findRepoRoot(dir);
    let id;
    let root = null;
    let installRoot = null;
    const gitTop = repoRoot ? null : gitRootOf(dir);
    const machineEntry = gitTop ? findMachineRepo(projectId(gitTop)) : null;
    if (machineEntry) {
      // Opened from the desktop app before: the same project, not the install wizard.
      id = machineEntry.id;
      root = machineEntry.root;
      touchMachineRepo(id);
    } else if (repoRoot) {
      root = repoRoot;
      id = projectId(repoRoot);
      if (
        !registerQuietly(repoRoot, (m) => app.serverLogger.log('registry-warning', { message: m }))
      )
        adopted.set(id, repoRoot);
    } else {
      const ctx = openInstall(dir);
      id = ctx.id;
      installRoot = ctx.install ? ctx.install.root : ctx.repo.root;
    }

    let phone;
    if (body.remote === true) {
      if (!repoRoot && !machineEntry && readRegistry().projects.length === 0) {
        phone = {
          enabled: false,
          url: null,
          message:
            'Phone access needs an installed repo, so it is off. Install Shipline here first.',
        };
      } else {
        const status = await app.remote.start();
        phone = {
          enabled: status.enabled,
          url: status.url,
          message: status.enabled ? '' : status.tailscale.message,
        };
      }
    }
    app.serverLogger.log('handoff', {
      id,
      root: root || installRoot,
      remote: body.remote === true,
    });
    scheduleChange();
    const url = `http://127.0.0.1:${app.port}/?t=${app.auth.mintLoginToken()}#/${repoRoot || machineEntry ? 'new' : 'setup'}/${id}`;
    return { url, id, root, installRoot, version: app.uiVersion, ...(phone ? { phone } : {}) };
  }

  rebuildUsageLimits();

  return {
    contextFor,
    openInstall,
    list,
    overview,
    remove,
    handoff,
    openFolder,
    lookup,
    listWorktrees,
    removeWorktree,
    // Serves a repo the registry could not record (see `adopted`).
    adopt: (id, root) => adopted.set(id, root),
    // The global config changed (saved in the machine settings): every loaded machine project reads it again.
    reloadMachineConfigs() {
      for (const ctx of contexts.values())
        if (ctx.mode === 'repo' && ctx.projectMode === MACHINE && ctx.repo) {
          ctx.repo.reloadConfig();
          if (ctx.watch) ctx.watch.refresh();
        }
    },
    // The context for an id if it is loaded (no creation), for the audit log.
    peek: (id) => contexts.get(id) || null,
    // After a start folder was registered or changed.
    changed: scheduleChange,

    // The server-wide routes.
    routes: () => [
      { method: 'GET', path: '/api/projects', handler: () => list() },
      { method: 'POST', path: '/api/projects/open', handler: ({ body }) => openFolder(body) },
      {
        method: 'DELETE',
        path: '/api/projects/:repoId',
        handler: ({ params }) => remove(params.repoId),
      },
      ...preferencesRoutes(app),
      { method: 'GET', path: '/api/overview', handler: () => overview() },
      { method: 'GET', path: '/api/chats', handler: () => chatsList() },
      {
        method: 'GET',
        path: '/api/chats/:chatId/repo',
        handler: ({ params }) => chatRepo(params.chatId),
      },
      ...(app.desktop
        ? [
            { method: 'GET', path: '/api/chats-folderless', handler: () => folderlessList() },
            { method: 'POST', path: '/api/chats-folderless', handler: () => newFolderless() },
            {
              method: 'DELETE',
              path: '/api/chats-folderless/:id',
              handler: ({ params, who }) => deleteFolderless(params.id, who),
            },
          ]
        : []),
      { method: 'GET', path: '/api/health', handler: () => health() },
      { method: 'GET', path: '/api/app-info', handler: () => appInfo() },
      ...usage.routes(),
      ...liveReviewRoutes(liveReview, auto),
      {
        method: 'GET',
        path: '/api/handoff/ping',
        handler: ({ req }) => {
          requireKey(req);
          return { ok: true, version: app.uiVersion };
        },
      },
      {
        method: 'POST',
        path: '/api/handoff',
        handler: ({ req, body }) => {
          requireKey(req);
          return handoff(body);
        },
      },
    ],

    // Shutdown, in two steps like the single-repo server had: stop the file watches, then (after http is closed) every
    // chat and its lock.
    async closeWatches() {
      stopped = true;
      for (const t of limitTimers.values()) clearTimeout(t);
      limitTimers.clear();
      usage.stop();
      auto.clearQueues();
      liveReview.stopAll();
      await Promise.all(
        [...contexts.values()].map((ctx) => {
          if (ctx.prWatch) ctx.prWatch.stop();
          return ctx.watch && ctx.watch.close();
        }),
      );
    },
    async closeChats() {
      for (const ctx of contexts.values()) {
        if (ctx.tickets) ctx.tickets.close();
        if (ctx.chats) {
          try {
            await withLogger(ctx.logger, () => ctx.chats.close());
          } catch (e) {
            app.serverLogger.log('close-error', {
              name: `chats:${ctx.id}`,
              message: e && e.message,
            });
          }
        }
      }
    },
  };
}
