// Git worktrees for parallel chats: the first chat in a project uses the checkout, every chat started while another is
// active gets a worktree of its own (a new branch chat/<6 hex> in <repo>.worktrees/chat-<6 hex>), registered as a
// project so the existing per-root context serves it. This module holds the git and registry work; the lifecycle
// (contexts, chats) is projects.mjs. `git` always runs through execFile with an argument array. Node 20+.
import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  rmdirSync,
} from 'node:fs';
import path from 'node:path';
import { projectId, registerWorktree, unregisterProject } from '../registry.mjs';
import { addMachineWorktree, removeMachineRepo } from '../machine.mjs';
import { gitEnv } from './git.mjs';
import { HttpError } from './http.mjs';
import { MACHINE, loadRepoLib } from './repo.mjs';

const FETCH_TIMEOUT_MS = 10_000;
const DISK_TTL_MS = 60_000;
const CHAT_BRANCH = /^chat\/[0-9a-f]{6}$/;
const ENV_FILE = /^\.env(\..+)?$/;

// Runs git, never rejecting: { ok, out, err }.
function tryGit(cwd, args, timeout = 60_000) {
  return new Promise((resolve) => {
    execFile(
      'git',
      args,
      { cwd, timeout, maxBuffer: 16 * 1024 * 1024, windowsHide: true, env: gitEnv() },
      (err, stdout, stderr) =>
        resolve({
          ok: !err,
          out: String(stdout).trim(),
          err: String(stderr).trim() || (err ? err.message : ''),
        }),
    );
  });
}

// git's message for a failed command, first line only.
const firstLine = (s) =>
  String(s || '')
    .split(/\r?\n/)
    .find((l) => l.trim()) || 'git failed';

async function defaultNames(root, machine = false) {
  try {
    const lib = await loadRepoLib(root, machine ? MACHINE : undefined);
    const names = lib.defaultBranches(root);
    if (Array.isArray(names) && names.length) return names;
  } catch {
    // The repo's own lib is unreadable or too old: the usual names.
  }
  return ['main', 'master'];
}

// The ref a new worktree starts from: origin/<default> when it exists, else the local <default>, else the checkout's
// HEAD. { ref, name, remote, headFallback }. `fetch` runs `git fetch origin <default>` first (10 s, best effort).
export async function baseRef(root, { fetch = false, machine = false } = {}) {
  const names = await defaultNames(root, machine);
  const hasRemote = (await tryGit(root, ['remote', 'get-url', 'origin'])).ok;
  if (fetch && hasRemote) await tryGit(root, ['fetch', 'origin', names[0]], FETCH_TIMEOUT_MS);
  for (const name of names) {
    if (
      hasRemote &&
      (await tryGit(root, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${name}`])).ok
    )
      return { ref: `origin/${name}`, name, remote: true, headFallback: false };
    if ((await tryGit(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`])).ok)
      return { ref: name, name, remote: false, headFallback: false };
  }
  return { ref: 'HEAD', name: null, remote: false, headFallback: true };
}

// Untracked .env, .env.local and .env.* files in the checkout's root: only their names are ever returned.
export async function envFilesOf(root) {
  let names = [];
  try {
    names = readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isFile() && ENV_FILE.test(d.name))
      .map((d) => d.name);
  } catch {
    return [];
  }
  if (!names.length) return [];
  const tracked = new Set((await tryGit(root, ['ls-files', '--', ...names])).out.split(/\r?\n/));
  return names.filter((n) => !tracked.has(n)).sort();
}

// Whether the checkout has uncommitted work (tracked changes or untracked files that aren't ignored). A new chat there
// would start on top of another task's changes, so it gets a worktree of its own instead. Untracked .env files in the
// root don't count: they are settings, not work, and a worktree chat gets a copy of them. Nor does an untracked
// .claude/settings.local.json (Claude Code's own per-person settings, e.g. a rule added with "Allow for this repo").
export async function hasUncommitted(root) {
  const r = await tryGit(root, ['status', '--porcelain']);
  if (!r.ok) return false;
  return r.out
    .split(/\r?\n/)
    .filter(Boolean)
    .some((line) => {
      if (!line.startsWith('?? ')) return true;
      const file = line.slice(3).replace(/^"|"$/g, '');
      return !(ENV_FILE.test(file) || file === '.claude/settings.local.json');
    });
}

// Whether a worktree can be made from `root`: { ok, reason: 'no-git' | 'bare' | 'no-shipline', base }. Shipline's
// config must be committed on the very ref the worktree is created from, or the chat would run without its hooks. An
// app repo (`machine`) needs nothing committed: the app's setup reaches the worktree through --settings.
export async function canCreate(root, { fetch = false, machine = false } = {}) {
  const bare = await tryGit(root, ['rev-parse', '--is-bare-repository']);
  if (!bare.ok) return { ok: false, reason: 'no-git', base: null };
  if (bare.out === 'true') return { ok: false, reason: 'bare', base: null };
  const base = await baseRef(root, { fetch, machine });
  if (machine) return { ok: true, reason: null, base };
  const has = await tryGit(root, ['cat-file', '-e', `${base.ref}:.shipline/config.yml`]);
  return has.ok ? { ok: true, reason: null, base } : { ok: false, reason: 'no-shipline', base };
}

const newHex = () => crypto.randomBytes(3).toString('hex');

// Makes the worktree and registers it. `root` is the main checkout, `mainId` its project id. Returns
// { root, id, branch, ref, copied, headFallback }. 409 worktree-no-shipline, 409 worktree-unavailable (no git, bare
// repo), 500 worktree-failed (anything else; the half-made worktree is removed again).
export async function createChatWorktree({ root, mainId, chatId, machine = false }) {
  const check = await canCreate(root, { fetch: true, machine });
  if (!check.ok) {
    if (check.reason === 'no-shipline')
      throw new HttpError(
        409,
        'worktree-no-shipline',
        'Commit Shipline to main first so worktree chats get its hooks.',
      );
    throw new HttpError(409, 'worktree-unavailable', 'A worktree cannot be made in this folder.');
  }
  const { ref } = check.base;
  const container = path.join(path.dirname(root), `${path.basename(root)}.worktrees`);
  let hex = newHex();
  if (existsSync(path.join(container, `chat-${hex}`))) hex = newHex(); // a collision retries once with a new id
  const wtRoot = path.join(container, `chat-${hex}`);
  const branch = `chat/${hex}`;
  const madeContainer = !existsSync(container);
  let added = false;
  try {
    if (existsSync(wtRoot)) throw new Error(`${wtRoot} already exists`);
    mkdirSync(container, { recursive: true });
    const start = await tryGit(root, ['rev-parse', '--verify', `${ref}^{commit}`]);
    const add = await tryGit(root, ['worktree', 'add', '-b', branch, wtRoot, ref]);
    if (!add.ok) throw new Error(firstLine(add.err));
    added = true;
    const copied = [];
    for (const name of await envFilesOf(root)) {
      const dest = path.join(wtRoot, name);
      if (existsSync(dest)) continue; // a tracked file of the same name is already there
      copyFileSync(path.join(root, name), dest);
      try {
        chmodSync(dest, 0o600); // best effort on Windows
      } catch {
        // Not supported here.
      }
      copied.push(name);
    }
    const register = machine ? addMachineWorktree : registerWorktree;
    const entry = register(wtRoot, mainId, {
      chatId,
      branch,
      createdAt: new Date().toISOString(),
      start: start.ok ? start.out : null,
      copied,
    });
    return {
      root: entry.root,
      id: entry.id,
      branch,
      ref,
      copied,
      headFallback: check.base.headFallback,
    };
  } catch (e) {
    await rollback({ root, wtRoot, branch, added, container, madeContainer, machine });
    if (e instanceof HttpError) throw e;
    throw new HttpError(
      500,
      'worktree-failed',
      (e && e.message) || 'Could not create the worktree',
    );
  }
}

// Undoes a half-made worktree: removed, then the branch (only with -d, which keeps an unmerged one), then the folders
// this attempt created.
async function rollback({ root, wtRoot, branch, added, container, madeContainer, machine }) {
  try {
    if (machine) removeMachineRepo(projectId(wtRoot));
    else unregisterProject(wtRoot);
  } catch {
    // Not registered.
  }
  if (added) {
    await tryGit(root, ['worktree', 'remove', '--force', wtRoot]);
    await tryGit(root, ['branch', '-d', branch]);
  }
  if (madeContainer) removeIfEmpty(container);
}

function removeIfEmpty(dir) {
  try {
    if (readdirSync(dir).length === 0) rmdirSync(dir);
  } catch {
    // Not empty, or already gone.
  }
}

// ---------- the safety check ----------

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

// Whether the worktree's work is safe to throw away, from whatever its HEAD has checked out:
//   clean (`git status --porcelain` prints nothing; the .env files this server copied don't count) and one of
//   merged (HEAD is an ancestor of origin/<default>, else of the local <default>), pushed (HEAD has an upstream and
//   `rev-list @{u}..HEAD` is empty), or no commits beyond the start point.
// -> { safe, reason?, dirty, copiedOnly }
export async function safetyOf(entry, mainRootPath) {
  const wt = entry.chatWorktree || {};
  const copied = new Set(wt.copied || []);
  const status = await tryGit(entry.root, ['status', '--porcelain']);
  if (!status.ok)
    return { safe: false, reason: firstLine(status.err), dirty: 0, copiedOnly: false };
  const lines = status.out ? status.out.split(/\r?\n/).filter(Boolean) : [];
  const own = lines.filter((l) => !(l.startsWith('?? ') && copied.has(l.slice(3).trim())));
  const copiedOnly = own.length === 0 && lines.length > 0;
  if (own.length)
    return {
      safe: false,
      reason: `${plural(own.length, 'uncommitted file', 'uncommitted files')}`,
      dirty: own.length,
      copiedOnly: false,
    };

  const head = await tryGit(entry.root, ['rev-parse', '--verify', 'HEAD']);
  if (head.ok && wt.start && head.out === wt.start) return { safe: true, dirty: 0, copiedOnly };

  const base = await baseRef(mainRootPath, { machine: entry.mode === MACHINE });
  let ahead = null;
  if (!base.headFallback) {
    const merged = await tryGit(entry.root, ['merge-base', '--is-ancestor', 'HEAD', base.ref]);
    if (merged.ok) return { safe: true, dirty: 0, copiedOnly };
    const n = await tryGit(entry.root, ['rev-list', '--count', `${base.ref}..HEAD`]);
    if (n.ok) ahead = Number(n.out);
  }
  const upstream = await tryGit(entry.root, [
    'rev-parse',
    '--abbrev-ref',
    '--symbolic-full-name',
    '@{u}',
  ]);
  if (upstream.ok) {
    const unpushed = await tryGit(entry.root, ['rev-list', '@{u}..HEAD']);
    if (unpushed.ok && unpushed.out === '') return { safe: true, dirty: 0, copiedOnly };
    const count = unpushed.ok ? unpushed.out.split(/\r?\n/).filter(Boolean).length : 1;
    return {
      safe: false,
      reason: `${plural(count, 'commit', 'commits')} not pushed`,
      dirty: 0,
      copiedOnly,
    };
  }
  const n = ahead || 1;
  return {
    safe: false,
    reason: `${plural(n, 'commit', 'commits')} not merged or pushed`,
    dirty: 0,
    copiedOnly,
  };
}

// ---------- removal ----------

// Removes one chat worktree: the safety check (unless `force`), `git worktree remove`, the chat/<id> branch with -d
// when no other worktree has it, the list entry and the empty .worktrees folder. Only a registered chat worktree is
// ever touched. `unregister(id)` drops the entry from the list it came from (`removeMachineRepo` for an app repo's
// worktree, else `unregisterProject`). -> { removed, reason? }: `reason` explains a refusal, or (removed) a branch that
// was kept.
export async function removeChatWorktree(
  entry,
  mainRootPath,
  { force = false, unregister = unregisterProject } = {},
) {
  const wt = entry && entry.chatWorktree;
  if (!wt) throw new HttpError(400, 'not-a-worktree', 'This project is not a chat worktree');
  const container = path.dirname(entry.root);
  if (!existsSync(entry.root)) {
    await tryGit(mainRootPath, ['worktree', 'prune']);
  } else {
    const safety = await safetyOf(entry, mainRootPath);
    if (!safety.safe && !force) return { removed: false, reason: safety.reason };
    const args = ['worktree', 'remove'];
    if (force || safety.copiedOnly) args.push('--force');
    args.push(entry.root);
    const r = await tryGit(mainRootPath, args);
    if (!r.ok) return { removed: false, reason: firstLine(r.err) };
  }
  let reason;
  if (CHAT_BRANCH.test(wt.branch || '')) {
    const others = await tryGit(mainRootPath, ['worktree', 'list', '--porcelain']);
    const inUse = others.out.split(/\r?\n/).includes(`branch refs/heads/${wt.branch}`);
    if (!inUse) {
      const del = await tryGit(mainRootPath, ['branch', '-d', wt.branch]);
      if (!del.ok) reason = `${wt.branch} was kept: ${firstLine(del.err)}`;
    }
  }
  try {
    unregister(entry.id);
  } catch (e) {
    throw new HttpError(500, 'registry-failed', `Could not update the project list (${e.message})`);
  }
  if (path.basename(container).endsWith('.worktrees')) removeIfEmpty(container);
  return reason ? { removed: true, reason } : { removed: true };
}

// ---------- listing ----------

const diskCache = new Map(); // root -> { at, bytes }

function walkSize(dir) {
  let total = 0;
  const stack = [dir];
  while (stack.length) {
    const d = stack.pop();
    let names;
    try {
      names = readdirSync(d, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const n of names) {
      const p = path.join(d, n.name);
      try {
        if (n.isDirectory()) stack.push(p);
        else total += lstatSync(p).size;
      } catch {
        // Gone meanwhile.
      }
    }
  }
  return total;
}

// Disk use of a folder in bytes (cached for 60 s): `du` where it exists, else a walk.
export async function diskBytes(root) {
  const hit = diskCache.get(root);
  if (hit && Date.now() - hit.at < DISK_TTL_MS) return hit.bytes;
  let bytes = null;
  if (process.platform !== 'win32') {
    const r = await new Promise((resolve) =>
      execFile('du', ['-sk', root], { timeout: 30_000 }, (err, stdout) =>
        resolve(err ? null : Number(String(stdout).split(/\s+/)[0]) * 1024),
      ),
    );
    if (Number.isFinite(r)) bytes = r;
  }
  if (bytes === null) bytes = walkSize(root);
  diskCache.set(root, { at: Date.now(), bytes });
  return bytes;
}

// The registered chat worktrees whose folder was deleted by hand are pruned from git and from the list they came from.
// `entries` is the registry's list plus the app's worktree entries (marked mode: 'machine'); returns the ids pruned.
export async function pruneMissing(entries) {
  const pruned = [];
  for (const e of entries) {
    if (!e.chatWorktree || existsSync(e.root)) continue;
    const main = entries.find((m) => m.id === e.worktreeOf);
    if (main && existsSync(main.root)) await tryGit(main.root, ['worktree', 'prune']);
    try {
      if (e.mode === MACHINE) removeMachineRepo(e.id);
      else unregisterProject(e.id);
      pruned.push(e.id);
    } catch {
      // Registry not writable: tried again on the next listing.
    }
  }
  return pruned;
}

// Setup > Maintenance's rows: [{ repoId, mainRepoId, path, branch, chatId, chatStatus, diskBytes, safe, reason? }].
// `chatStatusOf(entry)` gives the chat's state ('active' | 'ended' | 'unknown').
export async function listChatWorktrees(entries, chatStatusOf) {
  const rows = [];
  for (const e of entries) {
    if (!e.chatWorktree) continue;
    const main = entries.find((m) => m.id === e.worktreeOf);
    const mainRootPath = main ? main.root : e.root;
    const safety = await safetyOf(e, mainRootPath);
    rows.push({
      repoId: e.id,
      mainRepoId: e.worktreeOf || null,
      path: e.root,
      branch: e.chatWorktree.branch || null,
      chatId: e.chatWorktree.chatId || null,
      chatStatus: chatStatusOf(e),
      diskBytes: await diskBytes(e.root),
      safe: safety.safe,
      ...(safety.reason ? { reason: safety.reason } : {}),
    });
  }
  return rows;
}

// The server-wide routes (Maintenance's Worktrees section). `app.projects` does the work that needs contexts.
export function routes(app) {
  return [
    { method: 'GET', path: '/api/worktrees', handler: () => app.projects.listWorktrees() },
    {
      method: 'DELETE',
      path: '/api/worktrees/:repoId',
      handler: ({ params, body }) =>
        app.projects.removeWorktree(params.repoId, { force: Boolean(body && body.force === true) }),
    },
  ];
}
