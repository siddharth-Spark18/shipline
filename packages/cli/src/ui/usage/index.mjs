// The usage index: one compact file per Claude session under $SHIPLINE_HOME/usage/index/, built incrementally from
// Claude Code's own session files (<CLAUDE_CONFIG_DIR or ~/.claude>/projects/*/<sessionId>.jsonl and the subagent files
// in <sessionId>/subagents/). Shared by the UI server and `shipline usage`. Node 20+, no dependencies.
//
// What an index file keeps (never message text or tool output bodies):
//   rows        one per request (deduplicated by requestId, falling back to message.id):
//               { r: requestId, t: ms, m: model, i: input, o: output, cr: cache read, c5, c1: cache writes (5 m, 1 h),
//                 th: thinking tokens (part of o) or null, s: 1 for a subagent, f: source file }
//   tools       one per tool call: { id, q: requestId, t, n: name, g: target (file path or Bash command), z: result size in
//               estimated tokens (characters / 4) or null, e: false, or why the call failed ('error', 'guardrail',
//               'unanswered', 'declined', 'interrupted': tool-stops.mjs; never the text), s, f }
//   compactions { at, uuid, f } from compact_boundary and isCompactSummary lines
//   prompts     { t, o: byte offset of the user's line, f }: the text is read back only when a transcript needs it
//   files       per source file { size, mtime, offset, f, agent }: the next read starts at `offset` (complete lines only);
//               `agent` is null for a session file and { id, type, description, toolUseId } for a subagent file (from its
//               sibling agent-<id>.meta.json: toolUseId is the id of the Agent tool call, in the parent, that started the run)
// Rows and tools also carry `a`: 'main' or the id of the subagent file they came from. Format version 3.
import {
  closeSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { open } from 'node:fs/promises';
import path from 'node:path';
import { isInside } from '../../../templates/shipline/bin/lib.mjs';
import { groupNameOf, readRegistry, realRootOf } from '../../registry.mjs';
import { readMachineRepos } from '../../machine.mjs';
import { shiplineHome } from '../../store.mjs';
import { log } from '../log.mjs';
import { listChats } from '../sessions.mjs';
import { stopKindOf } from '../tool-stops.mjs';
import { projectsDir } from '../transcript.mjs';
import { readTasks } from './attribute.mjs';

const CHUNK = 1024 * 1024;
const PEEK_BYTES = 128 * 1024;
const SAFE_ID = /^[A-Za-z0-9._-]+$/;
const TARGET_CAP = 500;
export const INDEX_VERSION = 3;

export const usageDir = () => path.join(shiplineHome(), 'usage');
export const indexDir = () => path.join(usageDir(), 'index');
const unmatchedFile = () => path.join(usageDir(), 'unmatched.json');
export const stateFile = () => path.join(usageDir(), 'state.json');

function writeAtomic(file, data) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
  writeFileSync(tmp, typeof data === 'string' ? data : JSON.stringify(data));
  renameSync(tmp, file);
}

const readJson = (file) => {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};

// state.json: { lastRefresh } (3.1.0 builds also kept lastDaily and reviewed here; they are left alone and not read).
export const readState = () => {
  const s = readJson(stateFile());
  return s && typeof s === 'object' && !Array.isArray(s) ? s : {};
};
export const writeState = (patch) => {
  const next = { ...readState(), ...patch };
  writeAtomic(stateFile(), JSON.stringify(next, null, 2) + '\n');
  return next;
};

// ---------- registered repos ----------

const realCache = new Map();
const realOf = (p) => {
  let r = realCache.get(p);
  if (r === undefined) {
    r = realRootOf(p);
    realCache.set(p, r);
    if (realCache.size > 5000) realCache.clear();
  }
  return r;
};

// The registered repos (a main project and its chat worktrees count as one repo) as
// { repoId, name, root, paths (real paths that belong to the repo), tasks, sessionIds }. A path is the repo's root, one of its
// registered worktrees, or a cwd recorded in a task's step log (so a removed worktree still matches). `sessionIds` are the
// ids in the repo's sessions.json: a chat that began in a folderless chat and moved into the repo has its first lines in
// another folder, and is matched by its id (matchSession).
// Every project the server knows: the registry's, plus the machine repos opened in the desktop app (repos.json) that the
// registry does not have. The registry entry wins when both list an id. [{ id, root, group?, worktreeOf? }]
export function knownProjects() {
  const { projects } = readRegistry();
  const seen = new Set(projects.map((p) => p.id));
  const out = [...projects];
  for (const m of readMachineRepos()) {
    if (seen.has(m.id)) continue;
    seen.add(m.id);
    out.push({
      id: m.id,
      root: m.root,
      group: m.group,
      ...(m.worktreeOf ? { worktreeOf: m.worktreeOf } : {}),
    });
  }
  return out;
}

export function listRepos() {
  const projects = knownProjects();
  const repos = new Map();
  for (const p of projects) {
    if (p.worktreeOf) continue;
    repos.set(p.id, {
      repoId: p.id,
      name: (p.group && groupNameOf(p.group)) || path.basename(p.root),
      root: p.root,
      paths: [realOf(p.root)],
      tasks: [],
      sessionIds: new Set(),
    });
  }
  for (const p of projects) {
    const owner = p.worktreeOf ? repos.get(p.worktreeOf) : null;
    if (owner) owner.paths.push(realOf(p.root));
  }
  for (const repo of repos.values()) {
    try {
      repo.tasks = readTasks(repo.root);
    } catch {
      repo.tasks = [];
    }
    for (const t of repo.tasks) for (const c of t.cwds) repo.paths.push(realOf(c));
    repo.paths = [...new Set(repo.paths)];
    try {
      for (const c of listChats(repo.root)) repo.sessionIds.add(c.id);
    } catch {
      // No session index: nothing to match by id.
    }
  }
  return [...repos.values()];
}

// The repo a session's cwd belongs to (the longest matching path), or null.
export function matchRepo(repos, cwd) {
  if (typeof cwd !== 'string' || !cwd) return null;
  const real = realOf(cwd);
  let best = null;
  for (const repo of repos)
    for (const p of repo.paths)
      if (isInside(p, real) && (!best || p.length > best.len)) best = { repo, len: p.length };
  return best ? best.repo : null;
}

// The repo whose sessions.json holds `sessionId`, or null: where a session whose cwd matches no repo belongs (a chat that
// moved from a folderless chat into a project keeps its first lines in the private folder).
export function matchSession(repos, sessionId) {
  for (const repo of repos) if (repo.sessionIds && repo.sessionIds.has(sessionId)) return repo;
  return null;
}

// ---------- reading session files ----------

// agent-<id>.jsonl -> <id> (only letters, digits, - and _), or null.
const agentIdOf = (name) => {
  const id = name.replace(/\.jsonl$/, '').replace(/^agent-/, '');
  return /^[A-Za-z0-9_-]+$/.test(id) ? id : null;
};

// The agent of a subagent file from its sibling agent-<id>.meta.json: { id, type, description, toolUseId }. A file with no
// or an unreadable meta file is the type `subagent`. null for a session file or a file name with no agent id.
export function readAgent(src) {
  if (!src.sub || !src.agentId) return null;
  const m = readJson(src.file.replace(/\.jsonl$/, '.meta.json'));
  const o = m && typeof m === 'object' && !Array.isArray(m) ? m : {};
  return {
    id: src.agentId,
    type: typeof o.agentType === 'string' && o.agentType.trim() ? o.agentType.trim() : 'subagent',
    description: typeof o.description === 'string' ? o.description : '',
    toolUseId: typeof o.toolUseId === 'string' && o.toolUseId ? o.toolUseId : null,
  };
}

// Every session file and subagent file under the Claude projects dir: [{ file, rel, sessionId, sub, agentId }].
export function discoverFiles() {
  const out = [];
  let dirs = [];
  try {
    dirs = readdirSync(projectsDir(), { withFileTypes: true }).filter((d) => d.isDirectory());
  } catch {
    return out;
  }
  for (const d of dirs) {
    const dir = path.join(projectsDir(), d.name);
    let entries = [];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (e.isFile() && e.name.endsWith('.jsonl')) {
        const sessionId = e.name.slice(0, -'.jsonl'.length);
        if (SAFE_ID.test(sessionId))
          out.push({
            file: path.join(dir, e.name),
            rel: `${d.name}/${e.name}`,
            sessionId,
            sub: false,
            agentId: null,
          });
      } else if (e.isDirectory() && SAFE_ID.test(e.name)) {
        const subDir = path.join(dir, e.name, 'subagents');
        let subs = [];
        try {
          subs = readdirSync(subDir);
        } catch {
          continue;
        }
        for (const f of subs)
          if (f.endsWith('.jsonl') && agentIdOf(f))
            out.push({
              file: path.join(subDir, f),
              rel: `${d.name}/${e.name}/subagents/${f}`,
              sessionId: e.name,
              sub: true,
              agentId: agentIdOf(f),
            });
      }
    }
  }
  return out;
}

// The cwd of the first line that has one, read from the start of a file only.
function peekCwd(file) {
  let fd;
  try {
    fd = openSync(file, 'r');
    const buf = Buffer.alloc(PEEK_BYTES);
    const n = readSync(fd, buf, 0, PEEK_BYTES, 0);
    for (const line of buf.toString('utf8', 0, n).split('\n')) {
      if (!line.includes('"cwd"')) continue;
      try {
        const o = JSON.parse(line);
        if (o && typeof o.cwd === 'string' && o.cwd) return o.cwd;
      } catch {
        // A cut-off last line.
      }
    }
  } catch {
    // Unreadable: no cwd.
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  return null;
}

// Streams the complete lines of `file` from byte `start` in 1 MB chunks (a session file can be hundreds of MB), calling
// onLine(text, byteOffsetOfTheLine). Returns the offset after the last complete line: a last line without a newline is
// left for the next read.
async function readLines(file, start, onLine) {
  const fh = await open(file, 'r');
  try {
    const buf = Buffer.allocUnsafe(CHUNK);
    let pos = start; // where the next read starts
    let carry = Buffer.alloc(0);
    let carryAt = start; // file offset of carry[0]
    for (;;) {
      const { bytesRead } = await fh.read(buf, 0, CHUNK, pos);
      if (bytesRead === 0) break;
      pos += bytesRead;
      const chunk = carry.length
        ? Buffer.concat([carry, buf.subarray(0, bytesRead)])
        : Buffer.from(buf.subarray(0, bytesRead));
      let s = 0;
      for (let nl = chunk.indexOf(10, s); nl >= 0; nl = chunk.indexOf(10, s)) {
        onLine(chunk.toString('utf8', s, nl), carryAt + s);
        s = nl + 1;
      }
      carry = chunk.subarray(s);
      carryAt += s;
    }
    return carryAt;
  } finally {
    await fh.close();
  }
}

const tsOf = (v) => {
  const n = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(n) ? n : null;
};
const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

// usage -> { i, o, cr, c5, c1, th }, or null when there is nothing to count.
export function usageRow(u) {
  if (!u || typeof u !== 'object') return null;
  const cc = u.cache_creation && typeof u.cache_creation === 'object' ? u.cache_creation : {};
  let c5 = num(cc.ephemeral_5m_input_tokens);
  const c1 = num(cc.ephemeral_1h_input_tokens);
  const total = num(u.cache_creation_input_tokens);
  if (total > c5 + c1) c5 += total - c5 - c1; // writes the split doesn't account for count as 5 m
  const d =
    u.output_tokens_details && typeof u.output_tokens_details === 'object'
      ? u.output_tokens_details
      : null;
  const th =
    d && typeof d.thinking_tokens === 'number' && Number.isFinite(d.thinking_tokens)
      ? Math.max(0, d.thinking_tokens)
      : null;
  const row = {
    i: num(u.input_tokens),
    o: num(u.output_tokens),
    cr: num(u.cache_read_input_tokens),
    c5,
    c1,
    th,
  };
  return row.i + row.o + row.cr + row.c5 + row.c1 === 0 ? null : row;
}

// A tool call's target: the file path for the file tools, the command for Bash, else nothing.
function targetOf(name, input) {
  const i = input && typeof input === 'object' ? input : {};
  const v = name === 'Bash' ? i.command : (i.file_path ?? i.notebook_path ?? i.path);
  return typeof v === 'string' && v ? v.trim().slice(0, TARGET_CAP) : null;
}

// The characters of a tool result's text (images and other blocks count as 0).
function resultChars(content) {
  if (typeof content === 'string') return content.length;
  if (!Array.isArray(content)) return 0;
  let n = 0;
  for (const b of content)
    if (b && b.type === 'text' && typeof b.text === 'string') n += b.text.length;
  return n;
}

// The text of a tool result (the text blocks joined), only to tell why a failed call failed: it is never stored.
function resultText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((b) => (b && b.type === 'text' && typeof b.text === 'string' ? b.text : ''))
    .join('\n');
}

const newRec = (sessionId, repoId) => ({
  version: INDEX_VERSION,
  sessionId,
  repoId,
  cwd: null,
  first: null,
  last: null,
  branches: [],
  srcs: [],
  files: {},
  malformed: 0,
  rows: [],
  tools: [],
  compactions: [],
  prompts: [],
});

// Reads one source file into `rec` from its stored offset. Returns { offset, malformed }.
async function ingest(rec, src, st) {
  let entry = rec.files[src.rel];
  let fidx = rec.srcs.indexOf(src.rel);
  if (fidx < 0) fidx = rec.srcs.push(src.rel) - 1;
  let start = entry ? entry.offset : 0;
  if (entry && st.size < entry.size) {
    // The file shrank (rewritten): what it contributed is dropped and it is read again from the start.
    for (const k of ['rows', 'tools', 'compactions', 'prompts'])
      rec[k] = rec[k].filter((x) => x.f !== fidx);
    start = 0;
  }
  const rowsById = new Map(rec.rows.map((r) => [r.r, r]));
  const toolsById = new Map(rec.tools.map((t) => [t.id, t]));
  const compactIds = new Set(rec.compactions.map((c) => c.uuid));
  let malformed = 0;

  const handle = (obj, off) => {
    const t = tsOf(obj.timestamp);
    if (t !== null) {
      if (rec.first === null || t < rec.first) rec.first = t;
      if (rec.last === null || t > rec.last) rec.last = t;
    }
    if (typeof obj.cwd === 'string' && obj.cwd && !rec.cwd) rec.cwd = obj.cwd;
    if (typeof obj.gitBranch === 'string' && obj.gitBranch && !src.sub) {
      const last = rec.branches[rec.branches.length - 1];
      if (!last || last.b !== obj.gitBranch)
        rec.branches.push({ t: t ?? rec.last ?? 0, b: obj.gitBranch });
    }
    const sub = src.sub || obj.isSidechain === true ? 1 : 0;
    const agent = src.sub ? src.agentId : 'main'; // a sidechain line in a session file stays with the main conversation
    if (
      (obj.type === 'system' && obj.subtype === 'compact_boundary') ||
      obj.isCompactSummary === true
    ) {
      const uuid = typeof obj.uuid === 'string' ? obj.uuid : `${fidx}:${off}`;
      if (!compactIds.has(uuid) && t !== null) {
        compactIds.add(uuid);
        rec.compactions.push({ at: t, uuid, f: fidx });
      }
      return;
    }
    const msg = obj.message && typeof obj.message === 'object' ? obj.message : null;
    if (!msg) return;
    if (obj.type === 'assistant') {
      const id =
        typeof obj.requestId === 'string' && obj.requestId
          ? obj.requestId
          : typeof msg.id === 'string'
            ? msg.id
            : null;
      const u = msg.model === '<synthetic>' ? null : usageRow(msg.usage);
      if (id && u && t !== null) {
        const old = rowsById.get(id);
        if (!old) {
          const row = {
            r: id,
            t,
            m: typeof msg.model === 'string' ? msg.model : '',
            ...u,
            s: sub,
            a: agent,
            f: fidx,
          };
          rowsById.set(id, row);
          rec.rows.push(row);
        } else {
          if (u.o > old.o) Object.assign(old, u); // an earlier block of the same request carried a partial count
          if (!sub) {
            old.s = 0; // the main conversation's line wins over a subagent file repeating it
            old.a = 'main';
          }
        }
      }
      if (Array.isArray(msg.content))
        for (const b of msg.content) {
          if (!b || b.type !== 'tool_use' || typeof b.id !== 'string' || toolsById.has(b.id))
            continue;
          const tool = {
            id: b.id,
            q: id,
            t: t ?? 0,
            n: typeof b.name === 'string' ? b.name : '?',
            g: targetOf(b.name, b.input),
            z: null,
            e: false,
            s: sub,
            a: agent,
            f: fidx,
          };
          toolsById.set(b.id, tool);
          rec.tools.push(tool);
        }
      return;
    }
    if (obj.type === 'user' && Array.isArray(msg.content)) {
      let text = false;
      for (const b of msg.content) {
        if (!b) continue;
        if (b.type === 'tool_result') {
          const tool = toolsById.get(b.tool_use_id);
          if (tool) {
            tool.z = Math.ceil(resultChars(b.content) / 4);
            tool.e = b.is_error === true ? stopKindOf(resultText(b.content)) : false;
          }
        } else if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) text = true;
      }
      if (text && !sub && obj.isMeta !== true && t !== null)
        rec.prompts.push({ t, o: off, f: fidx });
    } else if (
      obj.type === 'user' &&
      typeof msg.content === 'string' &&
      msg.content.trim() &&
      !sub &&
      obj.isMeta !== true &&
      t !== null
    )
      rec.prompts.push({ t, o: off, f: fidx });
  };

  const offset = await readLines(src.file, start, (line, off) => {
    if (!line.trim()) return;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      malformed++;
      return;
    }
    if (obj && typeof obj === 'object') handle(obj, off);
  });
  rec.files[src.rel] = {
    size: st.size,
    mtime: st.mtimeMs,
    offset,
    f: fidx,
    agent: readAgent(src),
    ...(entry && entry.warned ? { warned: true } : {}),
  };
  rec.malformed = (rec.malformed || 0) + malformed;
  if (malformed && !rec.files[src.rel].warned) {
    rec.files[src.rel].warned = true;
    log('usage-malformed-lines', { file: src.rel, count: malformed });
  }
  rec.rows.sort((a, b) => a.t - b.t);
}

// ---------- the index ----------

const indexPath = (sessionId) => path.join(indexDir(), `${sessionId}.json`);

// A record of this format (an older one is left alone until the next refresh rebuilds it).
const isCurrent = (r) =>
  r && typeof r === 'object' && r.version === INDEX_VERSION && Array.isArray(r.rows);

// An index file for each session, the way it is on disk now (memoized by size and mtime).
const loadCache = new Map(); // file -> { size, mtimeMs, rec }
export function loadAll() {
  let names = [];
  try {
    names = readdirSync(indexDir()).filter((n) => n.endsWith('.json'));
  } catch {
    return [];
  }
  const out = [];
  for (const n of names) {
    const file = path.join(indexDir(), n);
    try {
      const st = statSync(file);
      const hit = loadCache.get(file);
      if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs) {
        out.push(hit.rec);
        continue;
      }
      const rec = JSON.parse(readFileSync(file, 'utf8'));
      if (!isCurrent(rec)) continue;
      loadCache.set(file, { size: st.size, mtimeMs: st.mtimeMs, rec });
      out.push(rec);
    } catch {
      // A half-written or foreign file.
    }
  }
  return out;
}

// The files a session record was read from: [{ rel, file, agent }] (agent is null for a session file, else
// { id, type, description, toolUseId }). Used to read a transcript back; a path that is not inside the projects dir is dropped.
export function sourcesOf(rec) {
  const base = projectsDir();
  const out = [];
  for (const rel of rec.srcs || []) {
    const file = path.resolve(base, rel);
    if (!isInside(base, file)) continue;
    const e = rec.files && rec.files[rel];
    out.push({ rel, file, agent: e && e.agent ? e.agent : null });
  }
  return out;
}

// session record -> Map(agent id -> { rel, file, agent }) of its subagent files.
export function subagentFiles(rec) {
  return new Map(
    sourcesOf(rec)
      .filter((s) => s.agent)
      .map((s) => [s.agent.id, s]),
  );
}

// opts: onChange(progress) after each file (throttled) and at the end, only when a file was read; now() for tests.
export function createUsageIndex(opts = {}) {
  let inflight = null;
  let progress = null; // { done, total } while a refresh runs
  let lastRefresh = readState().lastRefresh || null;
  const knownMissing = new Set();

  async function run() {
    const repos = listRepos();
    const files = discoverFiles();
    const unmatched = readJson(unmatchedFile()) || {};
    const nextUnmatched = {};
    const recs = new Map();
    const getRec = (sid) => {
      if (!recs.has(sid)) {
        const r = readJson(indexPath(sid));
        recs.set(sid, isCurrent(r) ? r : null); // a version-1 file is rebuilt from the session files
      }
      return recs.get(sid);
    };
    const work = [];
    const seenSessions = new Set();
    for (const src of files) {
      seenSessions.add(src.sessionId);
      let st;
      try {
        st = statSync(src.file);
      } catch {
        continue;
      }
      const rec = getRec(src.sessionId);
      if (rec) {
        const e = rec.files[src.rel];
        // A subagent file is read again when its meta file changed (it can appear after the run's first lines).
        const metaChanged =
          src.sub && e && JSON.stringify(e.agent ?? null) !== JSON.stringify(readAgent(src));
        if (!e || e.size !== st.size || e.mtime !== st.mtimeMs || metaChanged)
          work.push({ src, st, repoId: rec.repoId });
        continue;
      }
      const u = unmatched[src.file];
      const cwd = u && u.cwd ? u.cwd : peekCwd(src.file);
      const repo = matchRepo(repos, cwd) || matchSession(repos, src.sessionId);
      if (repo) work.push({ src, st, repoId: repo.repoId });
      else nextUnmatched[src.file] = { size: st.size, mtime: st.mtimeMs, cwd };
    }
    try {
      writeAtomic(unmatchedFile(), nextUnmatched);
    } catch {
      // Not saved: the next refresh looks again.
    }
    // A session whose files Claude Code removed keeps its history, with a marker.
    try {
      for (const n of readdirSync(indexDir())) {
        const sid = n.replace(/\.json$/, '');
        if (!n.endsWith('.json') || seenSessions.has(sid) || knownMissing.has(sid)) continue;
        knownMissing.add(sid);
        const r = readJson(indexPath(sid));
        if (isCurrent(r) && !r.missing)
          writeAtomic(indexPath(sid), JSON.stringify({ ...r, missing: true }));
      }
    } catch {
      // No index yet.
    }

    progress = work.length ? { done: 0, total: work.length } : null;
    let lastEmit = 0;
    for (const item of work) {
      const { src, st } = item;
      let rec = getRec(src.sessionId);
      if (!rec) {
        rec = newRec(src.sessionId, item.repoId);
        recs.set(src.sessionId, rec);
      }
      if (rec.missing) delete rec.missing;
      knownMissing.delete(src.sessionId);
      try {
        await ingest(rec, src, st);
        writeAtomic(indexPath(src.sessionId), JSON.stringify(rec));
      } catch (e) {
        log('usage-index-error', { file: src.rel, message: e && e.message });
      }
      progress.done++;
      if (opts.onChange && Date.now() - lastEmit > 1000) {
        lastEmit = Date.now();
        opts.onChange(progress);
      }
    }
    progress = null;
    lastRefresh = new Date().toISOString();
    try {
      writeState({ lastRefresh });
    } catch {
      // The marker is cosmetic.
    }
    // Nothing new, nothing said: a client refetches on this event, and its request refreshes the index again.
    if (opts.onChange && work.length) opts.onChange(null);
    return { files: work.length };
  }

  return {
    // One refresh at a time: callers while one runs share it.
    refresh() {
      if (!inflight) inflight = run().finally(() => (inflight = null));
      return inflight;
    },
    progress: () => progress,
    lastRefresh: () => lastRefresh,
    running: () => inflight !== null,
  };
}
