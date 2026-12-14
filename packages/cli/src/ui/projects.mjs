// The projects one `shipline ui` server serves: a lazily created context per repo, the install contexts for folders
// that have no Shipline yet, and the server-wide routes that list them (/api/projects, /api/overview, the CLI
// handoff). Node 20+, no dependencies.
import crypto from 'node:crypto';
import { existsSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { INTERFACE, semverGt } from '../interface.mjs';
import {
  findProject,
  groupNameOf,
  projectId,
  readRegistry,
  registerQuietly,
  unregisterProject,
} from '../registry.mjs';
import { mainRoot, storeDir, uiDir } from '../store.mjs';
import { routes as diagnosticsRoutes } from './diagnostics.mjs';
import { createChats } from './chat.mjs';
import { stopForRoot as stopDevServersIn } from './dev-server.mjs';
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
import { HttpError } from './http.mjs';
import { installedRoutes, routes as installRoutes } from './install-routes.mjs';
import { createLogger, withLogger } from './log.mjs';
import { createPrompts, promptTimeoutFromEnv } from './prompts.mjs';
import {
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
import { MIN_CLAUDE_VERSION, claudeHealth } from './claude.mjs';
import { redact } from './log.mjs';
import { listChats, liveLock } from './sessions.mjs';
import { routes as preferencesRoutes } from './preferences.mjs';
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

const CLAUDE_HEALTH_TTL_MS = 60_000;
const LOG_TAIL_LINES = 50;

const configFile = (root) => path.join(root, '.shipline', 'config.yml');

// app: the server (hub, port, auth, remote, uiVersion, serverKey, serverLogger). Returns the project manager.
export function createProjects(app) {
  const contexts = new Map(); // id -> ProjectContext ({ mode: 'repo' | 'install' })
  const creating = new Map(); // id -> Promise<ProjectContext>: concurrent first requests share one creation
  const configCache = new Map(); // config path -> { mtimeMs, info }, for repos that aren't loaded
  // Repos this server was pointed at (start folder, handoff) that the registry could not record (an unwritable home):
  // they are still served and listed, for this run.
  const adopted = new Map(); // id -> root
  const promptTimeoutMs = promptTimeoutFromEnv(); // read at server start (contexts are created later)
  let scheduled = false;
  let stopped = false;
  const usage = createUsage(app);
  usage.start();
  const liveReview = createLiveReview(app, { refresh: usage.refreshed });
  const auto = createAutoReview({ liveReview, hub: app.hub });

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
      install: null,
      repo: null,
      group: null,
      // The main project's id when this context serves a chat worktree (see worktrees.mjs), else null.
      worktreeOf: null,
      uiVersion: app.uiVersion,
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
      // Takes a banner away (by id), here and in every open page (a `banner` event with `removed`). A no-op when it isn't there.
      removeBanner(id) {
        if (!banners.delete(id)) return;
        ctx.hub.send('banner', { id, removed: true });
      },
      // { at, mcpServers } of the most recent chat's system/init in any repo, or null when no chat has started since
      // the server did (the Jira ticket picker's detection).
      latestMcpInit() {
        let best = null;
        for (const c of contexts.values()) {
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
    ctx.root = repo.root;
    ctx.group = ctx.group || gitCommonDir(repo.root);
    await withLogger(ctx.logger, async () => {
      ctx.log('start', { root: repo.root, uiVersion: app.uiVersion, node: process.version });
      ctx.log('version', { repo: repo.version, ui: INTERFACE, state: repo.state });
      ctx.prompts = createPrompts(ctx);
      ctx.chats = createChats(ctx);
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
        ...setupRoutes(ctx),
        ...taskRoutes(ctx),
        ...ctx.tickets.routes(),
        ...ctx.pr.routes(),
        ...installedRoutes(),
      ];
    });
    ctx.mode = 'repo'; // last: until now the install routes answer
  }

  async function createRepoContext(id, root, entry) {
    let repo;
    try {
      repo = await resolveRepo(root);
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

  // The context for a request to /api/repos/:repoId/..., created on first use. Throws 404 unknown-repo, 410
  // repo-missing, 409 repo-too-old or repo-newer.
  async function contextFor(id) {
    const loaded = contexts.get(id);
    if (loaded) {
      if (loaded.mode === 'repo' && !existsSync(configFile(loaded.repo.root)))
        throw new HttpError(410, 'repo-missing', 'Folder not found');
      return loaded;
    }
    let p = creating.get(id);
    if (!p) {
      const entry =
        findProject(id) || (adopted.has(id) ? { id, root: adopted.get(id), group: null } : null);
      if (!entry) throw new HttpError(404, 'unknown-repo', 'No such project');
      const probe = probeRepo(entry.root);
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

  // ---------- SSE ----------

  // Pending prompts and banners are sent again on every SSE connect, tagged with their repo.
  app.hub.onConnect((reply) => {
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
        })
        .catch((e) => app.serverLogger.log('projects-error', { message: e && e.message }));
    });
  }

  // ---------- listing (no contexts are created) ----------

  // { configError }: from the loaded repo, or (cached by the file's mtime) from its own lib.
  async function configInfoOf(entry, ctx, state) {
    if (ctx && ctx.mode === 'repo') {
      const { error } = ctx.repo.getConfig();
      return { configError: error || null };
    }
    if (state === 'missing') return { configError: null };
    const file = configFile(entry.root);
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
      const lib = await loadRepoLib(entry.root);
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

  async function describe(entry) {
    const ctx = contexts.get(entry.id);
    const probe = probeRepo(entry.root);
    const w = ctx && ctx.mode === 'repo' ? ctx.waitingInfo() : { count: 0, chatRunning: false };
    return {
      id: entry.id,
      root: entry.root,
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
    };
  }

  function describeInstall(ctx) {
    return {
      id: ctx.id,
      root: ctx.install.root,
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
    // A chat worktree whose folder was deleted by hand is dropped from git and the registry.
    if (projects.some((p) => p.chatWorktree && !existsSync(p.root))) {
      await pruneMissing(projects);
      projects = readRegistry().projects;
    }
    const out = [];
    const listed = new Set();
    for (const entry of projects) {
      listed.add(entry.id);
      out.push(await describe(entry));
    }
    for (const [id, root] of adopted) {
      if (listed.has(id)) continue;
      listed.add(id);
      out.push(await describe({ id, root, group: null }));
    }
    for (const ctx of contexts.values()) {
      if (listed.has(ctx.id)) continue;
      if (ctx.mode === 'install') out.push(describeInstall(ctx));
      // Serving, but the registry couldn't be written: still listed.
      else out.push(await describe({ id: ctx.id, root: ctx.repo.root, group: ctx.group }));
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
          steps: v.steps.map((s) => ({ id: s.id, name: s.name, status: s.status })),
        };
      });
    } catch {
      return [];
    }
  }

  // ---------- chats (the flat list), health ----------

  // Every repo this server can serve, as { id, root, worktreeOf? }: the registry, the adopted ones and any loaded repo.
  // No probing.
  function repoEntries() {
    const out = [];
    const seen = new Set();
    const add = (id, root, worktreeOf) => {
      if (seen.has(id)) return;
      seen.add(id);
      out.push({ id, root, ...(worktreeOf ? { worktreeOf } : {}) });
    };
    for (const e of readRegistry().projects) add(e.id, e.root, e.worktreeOf);
    for (const [id, root] of adopted) add(id, root);
    for (const ctx of contexts.values()) if (ctx.mode === 'repo') add(ctx.id, ctx.repo.root);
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
      if (probeRepo(entry.root).state !== 'ok') continue;
      const ctx = contexts.get(entry.id);
      const loaded = ctx && ctx.mode === 'repo';
      const sessions = sessionsOf(entry, known);
      const view = sessions.some((c) => c.task_dir)
        ? makeTaskView({ repo: { root: entry.root } })
        : null;
      const waiting = new Map();
      if (loaded) for (const w of ctx.waitingInfo().items) waiting.set(w.chatId, w.reason);
      const branch = entry.worktreeOf ? gitBranch(entry.root) : null;
      for (const c of sessions) {
        out.push({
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
      if (probeRepo(entry.root).state !== 'ok') continue;
      if (sessionsOf(entry, known).some((c) => c.id === chatId)) return { repoId: entry.id };
    }
    throw new HttpError(404, 'unknown-chat', 'No such chat');
  }

  let claudeCache = null; // { at, value }
  async function claudeInfo() {
    if (claudeCache && Date.now() - claudeCache.at < CLAUDE_HEALTH_TTL_MS) return claudeCache.value;
    let value;
    try {
      const h = await claudeHealth(MIN_CLAUDE_VERSION);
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
        configError = (await configInfoOf({ root: p.root }, ctx, p.state)).configError;
        if (p.state !== 'missing') {
          const l = liveLock(p.root, app.port);
          if (l) lock = { pid: l.pid ?? null, port: l.port ?? null };
        }
      }
      const warnings = ctx && ctx.mode === 'repo' ? ctx.banners.size : configError ? 1 : 0;
      const row = {
        id: p.id,
        state: p.state,
        configError,
        lock,
        warnings,
        message: p.message,
        version: p.version,
        upgradeAvailable: Boolean(
          p.state === 'ok' &&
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
      const titles = new Map(listChats(w.root).map((c) => [c.id, c.title]));
      for (const x of ctx.waitingInfo().items)
        needsYou.push({
          repoId: w.id,
          repoName: main.name,
          chatId: x.chatId,
          title: titles.get(x.chatId) ?? 'Chat',
          reason: x.reason,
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
      const titles = new Map();
      try {
        for (const c of listChats(p.root)) titles.set(c.id, c.title);
      } catch {
        // No chats.
      }
      if (ctx && ctx.mode === 'repo') {
        for (const w of ctx.waitingInfo().items) {
          needsYou.push({
            repoId: p.id,
            repoName: p.name,
            chatId: w.chatId,
            title: titles.get(w.chatId) ?? 'Chat',
            reason: w.reason,
          });
        }
      }
      if (p.state === 'ok') {
        const open = await openTasksOf({ root: p.root }, ctx);
        card.unfinished = open.length;
        for (const t of open) tasks.push({ repoId: p.id, repoName: p.name, ...t });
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
    const entry = findProject(id);
    if (!entry && !ctx) throw new HttpError(404, 'unknown-repo', 'No such project');
    const root = entry ? entry.root : ctx.repo.root;
    const lock = liveLock(root, app.port);
    if ((ctx && ctx.chats && ctx.chats.activeId()) || lock)
      throw new HttpError(409, 'chat-running', 'A chat is running in this project. Stop it first.');
    if (ctx) await dispose(ctx);
    try {
      unregisterProject(id);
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
    const entry = ctx.worktreeOf ? findProject(ctx.worktreeOf) : null;
    return entry ? { id: entry.id, root: entry.root } : { id: ctx.id, root: ctx.repo.root };
  }

  // POST /api/chats while a chat is active in `ctx`: a worktree, a repo context for it, and the chat started there
  // (the same code path as a normal start, with the worktree note in front of the first message).
  // -> { id, repoId }. A failure after the folder was made removes the worktree again.
  async function startWorktreeChat(ctx, { message, images }) {
    const main = mainOf(ctx);
    const chatId = crypto.randomUUID();
    const wt = await createChatWorktree({ root: main.root, mainId: main.id, chatId });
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
          claudeVersion: (await claudeInfo()).version,
        });
      });
      return { id: chatId, repoId: wt.id };
    } catch (e) {
      const entry = findProject(wt.id);
      if (wtCtx) await dispose(wtCtx).catch(() => {});
      if (entry) await removeChatWorktree(entry, main.root, { force: true }).catch(() => {});
      scheduleChange();
      throw e;
    }
  }

  // GET /api/chats/new-info
  async function worktreeInfo(ctx) {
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
    const check = await canCreate(main.root);
    const chatRunning = Boolean(ctx.chats.activeId());
    const checkoutDirty = !chatRunning && (await hasUncommitted(ctx.repo.root));
    return {
      activeChats,
      checkoutDirty,
      worktreeWillBeCreated: (chatRunning || checkoutDirty) && check.ok,
      blocked: check.ok ? null : check.reason,
      base: check.base ? check.base.ref : '',
      copies: check.ok ? await envFilesOf(main.root) : [],
    };
  }

  // GET /api/worktrees
  async function listWorktrees() {
    let { projects } = readRegistry();
    await pruneMissing(projects);
    projects = readRegistry().projects;
    return listChatWorktrees(projects, (e) => {
      const ctx = contexts.get(e.id);
      if (ctx && ctx.chats && ctx.chats.activeId()) return 'active';
      return liveLock(e.root, app.port) ? 'active' : 'ended';
    });
  }

  // DELETE /api/worktrees/:repoId, and ending a chat with "also remove its worktree". Refused while a chat is active.
  async function removeWorktree(repoId, { force = false } = {}) {
    const entry = findProject(repoId);
    if (!entry || !entry.chatWorktree)
      throw new HttpError(404, 'unknown-worktree', 'No such chat worktree');
    const ctx = contexts.get(repoId);
    const active = ctx && ctx.chats ? ctx.chats.activeId() : null;
    if (active || liveLock(entry.root, app.port))
      throw new HttpError(409, 'chat-active', 'End the chat first.', { chatId: active });
    const main = findProject(entry.worktreeOf);
    const mainRootPath = main ? main.root : path.dirname(entry.group || entry.root);
    await stopDevServersIn(entry.root).catch(() => {}); // a dev server running in it would hold the folder
    const result = await removeChatWorktree(entry, mainRootPath, { force });
    if (result.removed) {
      if (ctx) await dispose(ctx);
      app.serverLogger.log('worktree-removed', { id: repoId, root: entry.root, force });
      scheduleChange();
    }
    return result;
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
    if (repoRoot) {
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
      if (!repoRoot && readRegistry().projects.length === 0) {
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
    const url = `http://127.0.0.1:${app.port}/?t=${app.auth.mintLoginToken()}#/${repoRoot ? 'new' : 'setup'}/${id}`;
    return { url, id, root, installRoot, version: app.uiVersion, ...(phone ? { phone } : {}) };
  }

  return {
    contextFor,
    openInstall,
    list,
    overview,
    remove,
    handoff,
    listWorktrees,
    removeWorktree,
    // Serves a repo the registry could not record (see `adopted`).
    adopt: (id, root) => adopted.set(id, root),
    // The context for an id if it is loaded (no creation), for the audit log.
    peek: (id) => contexts.get(id) || null,
    // After a start folder was registered or changed.
    changed: scheduleChange,

    // The server-wide routes.
    routes: () => [
      { method: 'GET', path: '/api/projects', handler: () => list() },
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
      { method: 'GET', path: '/api/health', handler: () => health() },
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
