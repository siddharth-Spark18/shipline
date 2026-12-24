// Shared helpers for the Shipline hook and stage scripts. Node 18+, no dependencies.
// Vendored into .shipline/bin/ by `shipline init`; teams may edit it.
import { copyFileSync, existsSync, lstatSync, readFileSync, writeFileSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync, statSync, utimesSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

// ---------- Node version check ----------
// The hooks need Node 18+. On an older Node a hook prints one warning (SessionStart) or exits quietly (the
// others), so Claude is never blocked. stage.mjs is not a hook and is left alone.
const NODE_TOO_OLD_MESSAGE = "Shipline needs Node.js 18 or newer on this machine; its workflow hooks are off until it's installed.";
if (Number(process.versions.node.split('.')[0]) < 18) {
  const script = path.basename(String(process.argv[1] || ''));
  if (script === 'session-start.mjs') {
    process.stdout.write(JSON.stringify({ systemMessage: NODE_TOO_OLD_MESSAGE }));
    process.exit(0);
  }
  if (['guard.mjs', 'prompt-submit.mjs', 'record-answer.mjs'].includes(script)) process.exit(0);
}

// ---------- tiny YAML subset parser ----------
// Supported: nested maps (2-space or deeper indent), lists of scalars or maps ("- key: v"), inline
// lists [a, b], single/double quoted strings, # comments, true/false/null/numbers.
// Not supported: anchors, multi-line scalars, flow maps, lists at the same indent as their key.

function stripComment(line) {
  let q = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === q) q = null;
      else if (c === '\\' && q === '"') i++;
    } else if ((c === '"' || c === "'") && (i === 0 || /[\s\[,:]/.test(line[i - 1]))) {
      q = c;
    } else if (c === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i);
    }
  }
  return line;
}

function splitInline(s) {
  const out = [];
  let cur = '';
  let q = null;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      cur += c;
      if (c === q) q = null;
    } else if (c === '"' || c === "'") {
      q = c;
      cur += c;
    } else if (c === ',') {
      out.push(cur);
      cur = '';
    } else cur += c;
  }
  if (cur.trim() !== '') out.push(cur);
  return out;
}

function scalar(raw) {
  const s = raw.trim();
  if (s === '') return null;
  if (s[0] === '"' && s.endsWith('"') && s.length >= 2) return JSON.parse(s);
  if (s[0] === "'" && s.endsWith("'") && s.length >= 2) return s.slice(1, -1).replace(/''/g, "'");
  if (s[0] === '[' && s.endsWith(']')) return splitInline(s.slice(1, -1)).map(scalar);
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (s === 'null' || s === '~') return null;
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  return s;
}

const KEY_RE = /^([A-Za-z0-9_.-]+):(?:\s+(.*))?$/;

export function parseYaml(text) {
  const lines = [];
  text.split(/\r?\n/).forEach((l, n) => {
    const body = stripComment(l).replace(/\s+$/, '');
    if (body.trim() === '') return;
    if (/\t/.test(body.match(/^\s*/)[0])) throw new Error(`line ${n + 1}: tabs are not allowed for indentation`);
    lines.push({ indent: body.match(/^ */)[0].length, text: body.trim(), n: n + 1 });
  });
  let i = 0;

  function block(indent) {
    if (i >= lines.length) return null;
    return lines[i].text.startsWith('- ') || lines[i].text === '-' ? list(indent) : map(indent);
  }

  function map(indent) {
    const obj = {};
    while (i < lines.length && lines[i].indent === indent && !lines[i].text.startsWith('- ')) {
      const ln = lines[i];
      const m = KEY_RE.exec(ln.text);
      if (!m) throw new Error(`line ${ln.n}: expected "key: value", got "${ln.text}"`);
      i++;
      if (m[2] !== undefined && m[2] !== '') {
        obj[m[1]] = scalar(m[2]);
      } else if (i < lines.length && lines[i].indent > indent) {
        obj[m[1]] = block(lines[i].indent);
      } else {
        obj[m[1]] = null;
      }
    }
    if (i < lines.length && lines[i].indent > indent) {
      throw new Error(`line ${lines[i].n}: unexpected indentation`);
    }
    return obj;
  }

  function list(indent) {
    const arr = [];
    while (i < lines.length && lines[i].indent === indent && (lines[i].text.startsWith('- ') || lines[i].text === '-')) {
      const ln = lines[i];
      const rest = ln.text.slice(1).trimStart();
      if (rest !== '' && KEY_RE.test(rest)) {
        // "- key: value": re-read the remainder as a map entry at the item's inner indent.
        const inner = indent + (ln.text.length - rest.length);
        lines[i] = { indent: inner, text: rest, n: ln.n };
        arr.push(map(inner));
      } else {
        i++;
        arr.push(rest === '' ? null : scalar(rest));
      }
    }
    return arr;
  }

  if (lines.length === 0) return {};
  const result = block(lines[0].indent);
  if (i < lines.length) throw new Error(`line ${lines[i].n}: unexpected content`);
  return result;
}

// ---------- repo and config ----------

// The repo root: the git toplevel of `start` (the call's cwd) when it holds .shipline/config.yml (so a worktree is its own
// root), else the walk up from CLAUDE_PROJECT_DIR (or `start`). The git call is skipped when `start` is CLAUDE_PROJECT_DIR.
// The root keeps the spelling of `start` (a symlinked cwd stays symlinked), so paths under it still compare.
function cwdToplevel(start) {
  const cwd = path.resolve(start);
  const proj = process.env.CLAUDE_PROJECT_DIR;
  if (proj && path.resolve(proj) === cwd) return null;
  const top = gitOut(cwd, ['rev-parse', '--show-toplevel']);
  if (!top) return null;
  let realTop;
  let realCwd;
  try {
    // .native: on Windows it expands 8.3 short names (C:\Users\RUNNER~1\...), which git never prints.
    realTop = realpathSync.native(top);
    realCwd = realpathSync.native(cwd);
  } catch {
    return null;
  }
  const rel = path.relative(realTop, realCwd);
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  let dir = cwd;
  for (let n = rel ? rel.split(path.sep).length : 0; n > 0; n--) dir = path.dirname(dir);
  return existsSync(path.join(dir, '.shipline', 'config.yml')) ? dir : null;
}

export function findRoot(start) {
  if (isMachineMode()) return machineRoot(start);
  if (start) {
    try {
      const top = cwdToplevel(start);
      if (top) return top;
    } catch {
      // Fall back to the walk below.
    }
  }
  let dir = path.resolve(process.env.CLAUDE_PROJECT_DIR || start || process.cwd());
  for (;;) {
    if (existsSync(path.join(dir, '.shipline', 'config.yml'))) return dir;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

// ---------- machine mode ----------
// The desktop app's setup lives once on the machine ($SHIPLINE_HOME/machine/), not in the repo. Its hook and stage
// wrappers set SHIPLINE_MACHINE=1; without it nothing in this file changes. In machine mode the root is the git toplevel
// of the call's cwd (or CLAUDE_PROJECT_DIR), the config is the machine config.yml with `commands` from the repo's
// machine.json in its store, and the step rules are the machine rules.md.
export const isMachineMode = () => process.env.SHIPLINE_MACHINE === '1';
export const machineDir = () => path.join(shiplineHome(), 'machine');
export const machineConfigFile = () => path.join(machineDir(), 'config.yml');
export const machineRulesFile = () => path.join(machineDir(), 'rules.md');

// The git toplevel of `dir`, spelled as `dir` is (the cdup way up), or null outside git.
function gitTop(dir) {
  const up = gitOut(dir, ['rev-parse', '--show-cdup']);
  if (up === '' && !gitOut(dir, ['rev-parse', '--git-dir'])) return null;
  return path.resolve(dir, up);
}

export function machineRoot(start) {
  const proj = process.env.CLAUDE_PROJECT_DIR;
  for (const dir of [start, proj, start ? null : process.cwd()]) {
    if (!dir) continue;
    const top = gitTop(path.resolve(dir));
    if (top) return top;
  }
  return null;
}

// <store>/machine.json: { version, commands, commandsEdited, terminal }. null when missing or unreadable.
export function machineRepoFile(root) {
  return path.join(storeDir(root), 'machine.json');
}

export function readMachineRepo(root) {
  try {
    const v = JSON.parse(readFileSync(machineRepoFile(root), 'utf8'));
    return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

// The machine config for a repo: the global config.yml, with `commands` taken from the repo's machine.json.
export function loadMachineConfig(root) {
  const raw = readYamlFile(machineConfigFile()) || {};
  const mine = readMachineRepo(root);
  const commands = {};
  if (mine && isObj(mine.commands)) {
    for (const [k, v] of Object.entries(mine.commands)) if (typeof v === 'string' && v.trim()) commands[k] = v.trim();
  }
  return normalizeConfig({ ...raw, commands });
}

export const DEFAULT_PLANS_DIR = 'docs/plans';

const DEFAULT_CONFIG = {
  branch_pattern: '{type}/{key}-{slug}',
  commands: {},
  skills: [],
};

// Guardrails (config.yml `rails`, `rails_commands`, `protected_paths`, `scope_check`). A rail is deny | ask | off.
export const RAIL_IDS = ['force_push_default', 'push_default', 'pipe_to_shell', 'print_credentials', 'read_credentials', 'deploy', 'migrate', 'install_packages', 'agent_config'];
export const RAIL_LEVELS = ['deny', 'ask', 'off'];
export const RAIL_DEFAULTS = {
  force_push_default: 'deny',
  push_default: 'ask',
  pipe_to_shell: 'deny',
  print_credentials: 'deny',
  read_credentials: 'ask',
  deploy: 'ask',
  migrate: 'ask',
  install_packages: 'ask',
  agent_config: 'ask',
};
// The protected_paths the shipped config.yml lists (keep the two identical; a test checks). Used as-is when config.yml
// can't be read; a readable config.yml that leaves the key out protects nothing.
export const DEFAULT_PROTECTED_PATHS = [
  'migrations/**', 'db/migrate/**', 'prisma/migrations/**', 'alembic/versions/**', 'infra/**', 'terraform/**', '**/*.tf', 'k8s/**',
  'helm/**', '**/Dockerfile*', '**/docker-compose*', '.github/workflows/**', '.gitlab-ci.yml', '.circleci/**', 'Jenkinsfile',
  'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lock', 'bun.lockb', 'poetry.lock', 'uv.lock', 'Pipfile.lock',
  'Cargo.lock', 'go.sum', 'Gemfile.lock', 'composer.lock',
];

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const strList = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()) : []);

export function readYamlFile(file) {
  try {
    return parseYaml(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`${file}: ${e.message}`);
  }
}

export function loadConfig(root) {
  if (isMachineMode()) return loadMachineConfig(root);
  return normalizeConfig(readYamlFile(path.join(root, '.shipline', 'config.yml')) || {});
}

// The built-in defaults: what the rails use when config.yml can't be read (the default rail levels and the shipped
// protected_paths).
export function defaultConfig() {
  return normalizeConfig({ protected_paths: [...DEFAULT_PROTECTED_PATHS] });
}

// plans_dir: a folder inside the repo (POSIX separators, no trailing slash) or false (plan and wireframes stay in the
// task folder). A relative path with no `..`, and no folder the UI's file reader refuses (.git, .shipline, .ssh, .aws;
// keep this the same rule as `plans_dir` in setup-schema.mjs). Anything else is null (the caller uses the default).
export function cleanPlansDir(v) {
  if (typeof v !== 'string') return null;
  const p = v.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (!p || p.includes('\0') || /[\u0000-\u001f\u007f]/.test(p)) return null;
  if (p.startsWith('/') || /^[A-Za-z]:/.test(p) || p.startsWith('~')) return null;
  const parts = p.split('/');
  if (parts.some((x) => !x || x === '.' || x === '..')) return null;
  if (parts.some((x) => ['.git', '.shipline', '.ssh', '.aws'].includes(x.toLowerCase()))) return null;
  return parts.join('/');
}

function normalizeConfig(raw) {
  const cfg = { ...DEFAULT_CONFIG, ...raw };
  // plans_dir: false keeps the plan and wireframes in the task folder; a valid folder is used; anything else is the default.
  cfg.plans_dir = cfg.plans_dir === false ? false : cleanPlansDir(cfg.plans_dir) || DEFAULT_PLANS_DIR;
  // skills: names of the repo's own .claude/skills/<name>; anything that is not a list of names is ignored.
  cfg.skills = Array.isArray(cfg.skills) ? cfg.skills.filter((n) => typeof n === 'string' && n) : [];
  // Guardrails: a missing or unknown rail or value uses its default (`setup-schema` warns about those).
  const rails = isObj(cfg.rails) ? cfg.rails : {};
  cfg.rails = Object.fromEntries(RAIL_IDS.map((id) => [id, RAIL_LEVELS.includes(rails[id]) ? rails[id] : RAIL_DEFAULTS[id]]));
  const rc = isObj(cfg.rails_commands) ? cfg.rails_commands : {};
  cfg.rails_commands = { deploy: strList(rc.deploy), migrate: strList(rc.migrate), install_packages: strList(rc.install_packages) };
  cfg.protected_paths = strList(cfg.protected_paths);
  // stale_task_days: session start lists tasks idle longer than this as a count only.
  cfg.stale_task_days = Number.isInteger(cfg.stale_task_days) && cfg.stale_task_days >= 1 ? cfg.stale_task_days : 14;
  const sc = isObj(cfg.scope_check) ? cfg.scope_check : {};
  cfg.scope_check = { enabled: sc.enabled !== false, sensitive_extra: strList(sc.sensitive_extra) };
  // steps: the customizable flow. A `steps:` that doesn't validate is replaced by the default flow (stage.mjs start prints
  // `steps_errors`; setup-schema refuses to save it).
  const flow = validateFlow(cfg.steps);
  cfg.steps = flow.flow;
  cfg.steps_errors = flow.errors;
  return cfg;
}

// ---------- task store (outside the repo) ----------
// $SHIPLINE_HOME (default ~/.shipline)/projects/<key>/{repo.json, tasks/, state/, ui/}; see the store keys below.

// Same encoding Claude Code uses for ~/.claude/projects: every non-alphanumeric character becomes "-".
export function encodePath(p) {
  return String(p).replace(/[^a-zA-Z0-9]/g, '-');
}

export function shiplineHome() {
  return process.env.SHIPLINE_HOME || path.join(os.homedir(), '.shipline');
}

// True when two repo roots are the same folder. On Windows paths are case-insensitive (and drive letters
// differ in case), so compare lowercased; elsewhere an exact match. `platform` is injectable for tests.
export function sameRoot(a, b, platform = process.platform) {
  if (platform === 'win32') return path.win32.resolve(a).toLowerCase() === path.win32.resolve(b).toLowerCase();
  return a === b;
}

// True when `child` is `parent` or inside it. Windows paths are compared case-insensitively. `platform` is
// injectable so the Windows rules can be tested on any OS.
export function isInside(parent, child, platform = process.platform) {
  const win = platform === 'win32';
  const p = win ? path.win32 : path.posix;
  const norm = (x) => (win ? String(x).toLowerCase() : String(x));
  const rel = p.relative(norm(parent), norm(child));
  return rel === '' || (!rel.startsWith('..') && !p.isAbsolute(rel));
}

// The line ending of a text: '\r\n' when its first line break is CRLF, otherwise '\n' (also when it has none).
export function detectEol(text) {
  const m = /\r?\n/.exec(String(text));
  return m && m[0] === '\r\n' ? '\r\n' : '\n';
}

// Rewrites every line break in `text` (CRLF or LF) as `eol`.
export function toEol(text, eol) {
  const lf = String(text).replace(/\r\n/g, '\n');
  return eol === '\r\n' ? lf.replace(/\n/g, '\r\n') : lf;
}

function realRoot(root) {
  try {
    return realpathSync(root);
  } catch {
    return path.resolve(root);
  }
}

function nativeReal(p) {
  try {
    return realpathSync.native(p);
  } catch {
    return p;
  }
}

// ---- store keys (interface 2) ----
// The 2.1 key was encodePath(realpath), which collides ("my-app" vs "my/app") and can outgrow a file name. Interface 2
// names the store <last 80 characters of the encoded main checkout path>-<10 hex of sha256 of that path>, and the main
// checkout (not each worktree) is the key, so every worktree of one repo shares one store.

const KEY_READABLE_MAX = 80;
const MAIN_ROOTS = new Map(); // real root -> main checkout root (one git call per process)
const NEW_SCHEME_ROOTS = new Set(); // real roots known to have interface >= 2 (that never goes back)
const MIGRATION_DONE = new Set(); // `${home}\0${real root}` whose old-scheme store was already looked for

// The store folder name for a main checkout path.
export function storeKey(main) {
  // On Windows the drive letter's case varies by caller (C:\ vs c:\) but names the same folder: one spelling for the key.
  const real = process.platform === 'win32' ? String(main).replace(/^[a-z]:/, (d) => d.toUpperCase()) : String(main);
  const hash = createHash('sha256').update(process.platform === 'win32' ? real.toLowerCase() : real).digest('hex').slice(0, 10);
  return `${encodePath(real).slice(-KEY_READABLE_MAX)}-${hash}`;
}

// The checkout that names the store: for a git repo the main checkout (also when `root` is a linked worktree), else
// the real path of `root`. A subfolder install, a submodule, a bare repo or a --separate-git-dir layout (common dir
// not named .git, or root not the top of its work tree) keeps its own real path. Always the native real path: on
// Windows that expands 8.3 short names, so it matches what git prints and the store key doesn't depend on the spelling.
export function mainRoot(root) {
  const real = realRoot(root);
  const cached = MAIN_ROOTS.get(real);
  if (cached) return cached;
  let main = nativeReal(real);
  try {
    const out = execFileSync('git', ['rev-parse', '--show-toplevel', '--git-common-dir'], { cwd: real, stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .split(/\r?\n/);
    const top = realpathSync.native(path.resolve(real, out[0].trim()));
    const common = path.resolve(real, out[1].trim());
    if (sameRoot(top, main) && path.basename(common) === '.git') main = realpathSync.native(path.dirname(common));
  } catch {
    // Not a git repo, bare, or git is missing: the checkout is its own main root.
  }
  MAIN_ROOTS.set(real, main);
  return main;
}

// A machine-mode repo has no VERSION in the repo and always uses the current store key: the UI server (which does not set
// SHIPLINE_MACHINE) marks each such root with this.
export function markMachineRoot(root) {
  NEW_SCHEME_ROOTS.add(realRoot(root));
}

// 2 when this checkout's .shipline/bin/VERSION names interface >= 2 (the vendored hooks of an upgraded checkout), else 1
// (missing, unreadable or 1.x: the old key, no migration). Read per call until it is 2, then remembered.
export function storeScheme(root) {
  const real = realRoot(root);
  if (isMachineMode() || NEW_SCHEME_ROOTS.has(real)) return 2;
  try {
    const v = JSON.parse(readFileSync(path.join(real, '.shipline', 'bin', 'VERSION'), 'utf8'));
    if (v && Number.isInteger(v.interface) && v.interface >= 2) {
      NEW_SCHEME_ROOTS.add(real);
      return 2;
    }
  } catch {
    // Missing or unreadable VERSION: a 1.x layout.
  }
  return 1;
}

function readJsonQuiet(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

// Creates the store directory when needed and checks repo.json: a store whose repo.json names another root
// (a hash collision or a hand-copied folder) throws instead of sharing the store.
function ensureStore(dir, owner, extra) {
  const meta = path.join(dir, 'repo.json');
  try {
    mkdirSync(dir, { recursive: true });
    const existing = readJsonQuiet(meta);
    if (existing && typeof existing.root === 'string') {
      if (!sameRoot(existing.root, owner)) {
        throw Object.assign(
          new Error(`Shipline store collision at ${dir}: it belongs to ${existing.root}, but this repo is ${owner}. Nothing was shared.`),
          { code: 'STORE_COLLISION' },
        );
      }
    } else {
      writeFileSync(meta, JSON.stringify({ root: owner, ...extra, created: new Date().toISOString() }, null, 2) + '\n');
    }
  } catch (e) {
    if (e.code === 'STORE_COLLISION') throw e;
    throw new Error(`Shipline can't write its task store at ${dir} (${e.message})`);
  }
  return dir;
}

const today = () => new Date().toISOString().slice(0, 10);
const SUFFIX_DIRS = new Set(['tasks', 'state']); // merged entry by entry; a clash gets -2, -3, ...
const MERGE_DIRS = new Set(['approvals', 'drafts', 'drafts-tmp']); // merged entry by entry; a clash stays in the old folder

function tryRename(from, to) {
  try {
    renameSync(from, to);
    return true;
  } catch {
    return false; // gone (another process moved it) or the target appeared
  }
}

// Moves `from` into `toDir` as `name`, or `name-2`, `name-3`... when that is taken. Nothing is overwritten.
function moveUnique(from, toDir, name, isFile) {
  const ext = isFile ? path.extname(name) : '';
  const stem = name.slice(0, name.length - ext.length);
  for (let n = 1; n < 1000; n++) {
    const target = path.join(toDir, n === 1 ? name : `${stem}-${n}${ext}`);
    if (existsSync(target)) continue;
    if (tryRename(from, target)) return;
    if (!existsSync(from)) return; // moved by someone else
  }
}

// Merges the old-scheme store `oldDir` into `newDir`, then renames the (possibly not empty) old folder to
// `<old>.migrated-<date>`. Task data is never deleted: what can't be moved stays in the renamed folder.
function mergeStore(oldDir, newDir) {
  mkdirSync(newDir, { recursive: true });
  let entries = [];
  try {
    entries = readdirSync(oldDir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (e.name === 'repo.json') continue;
    const from = path.join(oldDir, e.name);
    const to = path.join(newDir, e.name);
    if (e.isDirectory() && (SUFFIX_DIRS.has(e.name) || MERGE_DIRS.has(e.name))) {
      mkdirSync(to, { recursive: true });
      let kids = [];
      try {
        kids = readdirSync(from, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const k of kids) {
        if (SUFFIX_DIRS.has(e.name)) moveUnique(path.join(from, k.name), to, k.name, !k.isDirectory());
        else if (!existsSync(path.join(to, k.name))) tryRename(path.join(from, k.name), path.join(to, k.name));
      }
    } else if (!existsSync(to)) tryRename(from, to);
  }
  for (let n = 1; n < 1000; n++) {
    const target = `${oldDir}.migrated-${today()}${n === 1 ? '' : `-${n}`}`;
    if (existsSync(target)) continue;
    if (tryRename(oldDir, target) || !existsSync(oldDir)) return;
  }
}

// Brings this checkout's 2.1 store (encodePath(real root), when its repo.json names this checkout) into the new key.
function migrateOldStore(real, main, newDir) {
  const projects = path.dirname(newDir);
  const oldDir = path.join(projects, encodePath(real));
  if (oldDir === newDir) return;
  const meta = readJsonQuiet(path.join(oldDir, 'repo.json'));
  if (!meta || typeof meta.root !== 'string' || !sameRoot(meta.root, real)) return;
  if (!existsSync(newDir)) {
    if (tryRename(oldDir, newDir)) {
      try {
        writeFileSync(path.join(newDir, 'repo.json'), JSON.stringify({ ...meta, root: main, main_root: main, key_version: 2 }, null, 2) + '\n');
      } catch {
        // ensureStore rewrites a missing or unreadable repo.json.
      }
      return;
    }
  }
  mergeStore(oldDir, newDir);
}

// The store of `root` under a given scheme: 1 is the 2.1 key (encodePath of the real path, the checkout's own store),
// 2 the collision-proof key shared by every worktree (after a one-time, never-destructive migration of this
// checkout's old store). The CLI uses it where a repo's interface isn't installed yet (init); everything else calls
// storeDir, which picks the scheme from the checkout's installed interface.
export function storeDirFor(root, scheme) {
  const real = realRoot(root);
  const projects = path.join(shiplineHome(), 'projects');
  if (scheme < 2) return ensureStore(path.join(projects, encodePath(real)), real, {});
  const main = mainRoot(real);
  const dir = path.join(projects, storeKey(main));
  const done = `${shiplineHome()}\0${real}`;
  if (!MIGRATION_DONE.has(done)) {
    try {
      migrateOldStore(real, main, dir);
    } catch {
      // A migration that can't finish must not stop the hooks; the old folder is untouched or already renamed.
    }
    MIGRATION_DONE.add(done);
  }
  return ensureStore(dir, main, { main_root: main, key_version: 2 });
}

// Creates the store directory when needed (see storeDirFor). Single argument: the scheme comes from the checkout's
// installed interface (storeScheme), so every caller (hooks, stage.mjs, the CLI, the UI) agrees.
export function storeDir(root) {
  return storeDirFor(root, storeScheme(root));
}

export function tasksDir(root) {
  return path.join(storeDir(root), 'tasks');
}

export function stateDir(root) {
  return path.join(storeDir(root), 'state');
}

// The dev server the UI started for this checkout (Preview tab): { url, pid, chat, started }, or null. The UI keeps a map
// of checkout root (realpath) -> entry in <store>/ui/dev-servers.json. An entry whose process is gone (the UI crashed) is
// ignored, so a stale file never tells Claude about an app that isn't running.
export function devServerFor(root) {
  try {
    const map = JSON.parse(readFileSync(path.join(storeDir(root), 'ui', 'dev-servers.json'), 'utf8'));
    const e = map && typeof map === 'object' ? map[nativeReal(root)] : null;
    if (!e || typeof e.url !== 'string' || !e.url || !Number.isInteger(e.pid) || e.pid <= 0) return null;
    process.kill(e.pid, 0);
    return e;
  } catch {
    return null; // no file, unreadable, or the process is gone
  }
}

// ---------- local URLs in a program's output ----------

const ANSI = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\-_])/g;
export const stripAnsi = (s) => String(s).replace(ANSI, '');

const LOCAL_URL_RE = /https?:\/\/(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):\d+[^\s"'<>`)\]]*/i;

// The first local URL in `text` (ANSI already stripped), with 0.0.0.0 shown as localhost; null when there is none.
export function findLocalUrl(text) {
  const m = LOCAL_URL_RE.exec(text);
  if (!m) return null;
  const url = m[0].replace(/[.,;:!?]+$/, '').replace(/^(https?:\/\/)0\.0\.0\.0/i, '$1localhost');
  try {
    new URL(url);
    return url;
  } catch {
    return null;
  }
}

// The folder the QA runner and the server share for the live view of one task's run (outside the task folder, so a frame
// never wakes the task watcher): <store>/ui/qa-live/<task folder name>.
export const qaLiveDir = (root, taskDir) => path.join(storeDir(root), 'ui', 'qa-live', path.basename(taskDir));

// ---------- dev-server commands ----------
// Whether a Bash command starts the repo's dev server (the guard, and the UI server's autoDev, share these rules).

// Matches the command a known dev server is started with (program names are case-sensitive).
const DEV_COMMANDS = [
  /^npm run dev(?:\s|$)/,
  /^pnpm (?:run )?dev(?:\s|$)/,
  /^yarn dev(?:\s|$)/,
  /^bun (?:run )?dev(?:\s|$)/,
  /^(?:npx )?vite(?: (?:dev|serve))?(?:\s+-.*)?$/,
  /^(?:npx )?(?:next|nuxt|astro|remix) dev(?:\s|$)/,
  /^(?:npx )?ng serve(?:\s|$)/,
  /^python3? manage\.py runserver(?:\s|$)/,
  /^(?:python3? -m )?flask\b.*\brun(?:\s|$)/,
  /^(?:python3? -m )?uvicorn\b.*--reload(?:\s|$)/,
  /^(?:bundle exec )?rails (?:s|server)(?:\s|$)/,
  /^(?:\.\/)?bin\/dev(?:\s|$)/,
];

// The `start` forms: they count only when the folder's package.json `start` script runs a dev server.
const START_COMMAND = /^(?:npm (?:run )?|pnpm (?:run )?|yarn |bun (?:run )?)start(?:\s|$)/;
const DEV_SERVER_START =
  /(?:^|[^\w-])(?:vite|next|nuxt|astro|remix|react-scripts|webpack serve|webpack-dev-server|ng serve|parcel|gatsby develop|svelte-kit dev|expo start|nodemon|http-server|serve|live-server|browser-sync)(?![\w-])/;

// True when the `start` script of <dir>/package.json is a dev server. Missing or unreadable file, no script: false.
function startScriptIsDevServer(dir) {
  try {
    const pkg = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
    const script = pkg && pkg.scripts && pkg.scripts.start;
    return typeof script === 'string' && DEV_SERVER_START.test(script);
  } catch {
    return false;
  }
}

// The port a framework listens on when none is given, by the command that starts it.
const DEV_DEFAULT_PORTS = [
  [/\bvite\b/, [5173]],
  [/\bnext\b/, [3000]],
  [/\bnuxt\b/, [3000]],
  [/\bremix\b/, [3000]],
  [/\bastro\b/, [4321]],
  [/\bng serve\b/, [4200]],
  [/\b(?:runserver|uvicorn)\b/, [8000]],
  [/\bflask\b/, [5000]],
  [/\brails\b/, [3000]],
  [/\bbin\/dev\b/, [3000]],
  [/^(?:npm|pnpm|yarn|bun)\b/, [5173, 3000]],
];

// Removes `--port N`, `--port=N` and `-p N` (a `PORT=N` prefix is kept apart by devCommandCore) so two spellings of one command compare equal.
function withoutPort(text) {
  return text
    .replace(/\s(?:--port|-p)(?:=|\s+)\d+(?=\s|$)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// The part of a Bash command that runs the server: leading `cd <dir> &&` segments, `nohup`, env assignments, a trailing `&`
// and redirections are taken off. `{ rest, env, outside, dir }` (env: the leading assignments): outside is true when a `cd`
// leaves the checkout (`root`, when given; relative paths resolve from `cwd`); dir is the folder the command runs in (with
// `root` given; else null).
function devCommandCore(command, { root, cwd } = {}) {
  let rest = String(command || '').trim();
  let outside = false;
  let at = root ? path.resolve(cwd || root) : null;
  for (;;) {
    const m = /^cd\s+("[^"]*"|'[^']*'|[^\s&;|]+)\s*(?:&&|;)\s*/.exec(rest);
    if (!m) break;
    rest = rest.slice(m[0].length);
    if (root) {
      let dir = m[1].replace(/^["']|["']$/g, '');
      if (dir === '~' || dir.startsWith('~/')) dir = path.join(os.homedir(), dir.slice(1));
      const target = path.resolve(at, dir);
      if (!isInside(nativeReal(root), nativeReal(target)) && !isInside(path.resolve(root), target)) outside = true;
      at = target;
    }
  }
  rest = rest
    .replace(/\s+(?:\d*>>?\s*\S+|2>&1)(?=\s|$)/g, '')
    .replace(/\s*&\s*$/, '')
    .replace(/^nohup\s+/, '');
  let env = '';
  for (let m; (m = /^[A-Za-z_][A-Za-z0-9_]*=\S*\s+/.exec(rest)); ) {
    env += m[0];
    rest = rest.slice(m[0].length);
  }
  return { rest: rest.replace(/\s+/g, ' ').trim(), env: env.trim(), outside, dir: at };
}

const sameDir = (a, b) => a === b || path.resolve(a) === path.resolve(b) || nativeReal(a) === nativeReal(b);

// True when `command` starts the dev server: it matches the repo's `commands.dev` (ignoring port flags) run in the same
// folder, or a known dev command run at the checkout's root. A `cd` out of the checkout means no (that is another service),
// and a known dev command in a subfolder is another app of a monorepo (`commands.dev` starts the root's). `opts`: { root, cwd }.
export function isDevCommand(command, devCommand, opts = {}) {
  if (typeof command !== 'string' || !command.trim()) return false;
  const { rest, outside, dir } = devCommandCore(command, opts);
  if (outside || !rest) return false;
  if (typeof devCommand === 'string' && devCommand.trim()) {
    const want = devCommandCore(devCommand, opts.root ? { root: opts.root, cwd: opts.root } : {});
    const wantRest = withoutPort(want.rest);
    if (wantRest && withoutPort(rest) === wantRest && (!opts.root || sameDir(dir, want.dir))) return true;
  }
  if (opts.root && !sameDir(dir, opts.root)) return false;
  if (START_COMMAND.test(rest)) return Boolean(opts.root) && startScriptIsDevServer(dir);
  return DEV_COMMANDS.some((re) => re.test(rest));
}

// The ports a dev server started with `command` is likely to listen on: the port named in the command, else the one in
// `commands.dev`, else the framework's default. Numbers, possibly empty.
export function devPortCandidates(command, devCommand) {
  const named = (text) => {
    const m = /(?:--port(?:=|\s+)|\s-p\s+|(?:^|\s)PORT=)(\d{2,5})(?=\s|$)/.exec(` ${text} `);
    return m ? Number(m[1]) : null;
  };
  const texts = [command, devCommand]
    .map((c) => devCommandCore(c))
    .map((c) => `${c.env} ${c.rest}`.trim())
    .filter(Boolean);
  for (const t of texts) {
    const p = named(t);
    if (p) return [p];
  }
  for (const t of texts) {
    for (const [re, ports] of DEV_DEFAULT_PORTS) if (re.test(t)) return [...ports];
  }
  return [];
}

// ---------- state ----------

export function safeId(id) {
  return String(id || '').replace(/[^A-Za-z0-9_-]/g, '_');
}

export function statePath(root, sessionId) {
  return path.join(stateDir(root), `${safeId(sessionId)}.json`);
}

export function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw new Error(`${file}: ${e.message}`);
  }
}

export function writeJson(file, data) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
  renameSync(tmp, file); // last write wins if two sessions touch one task
}

export function readSession(root, sessionId) {
  return sessionId ? readJson(statePath(root, sessionId)) : null;
}

// ---------- the standard path: steps, task types and the recorded questions ----------

// The six steps every task goes through, in order. `document` is the file the step leaves in the task folder (null: none;
// the Plan step's lives in the repo for a task with task.docs: see stepDocument).
export const STEPS = [
  { id: 'understand', name: 'Understand', document: 'brief.md' },
  { id: 'plan', name: 'Plan', document: 'plan.md' },
  { id: 'build', name: 'Build', document: null },
  { id: 'verify', name: 'Verify', document: 'verification.md' },
  { id: 'pr', name: 'Commit & PR', document: null },
  { id: 'followup', name: 'PR follow-up', document: null },
];
// The ids of the nine-step path (4.1.0 and older) that are part of another step now. `stage.mjs step <retired id>` moves to the
// mapped step and says so.
export const RETIRED_STEPS = { explore: 'plan', test: 'build', review: 'verify' };
export const STEP_IDS = STEPS.map((s) => s.id);
// The customizable flow (config.yml `steps:`): custom steps go after one of these built-in steps (the gaps before Commit & PR).
export const STEP_MODES = ['run', 'ask', 'off'];
export const FLOW_GAPS = ['understand', 'plan', 'build', 'verify'];
// Ids a custom step can't take: the built-in steps, the ids of the nine-step path, and the agent roles and passes.
export const RESERVED_STEP_IDS = ['understand', 'plan', 'build', 'verify', 'pr', 'followup', 'explore', 'test', 'review', 'plan_review', 'security_review', 'qa', 'reviewer', 'planner', 'research', 'debug', 'docs', 'wireframes'];
// The agent roles of the flow and the agent each uses unless config.yml says otherwise (`shipline:<name>` is Shipline's agent).
export const AGENT_ROLES = ['plan', 'build', 'qa', 'reviewer', 'plan_review', 'security_review', 'research', 'debug', 'docs', 'wireframes'];
// `chat` instead of an agent: Claude does the work in the chat. Only these two roles can use it.
export const CHAT_AGENT = 'chat';
export const CHAT_ROLES = ['plan', 'build'];
// The workers that can have skills (steps.skills): Claude at Understand, Plan (`plan`: its interview), Commit & PR and PR follow-up, and
// the agents. `planner` is the Planner, `build` the Builder. `verify` is the key of an unreleased 4.2.0 build: read, never written (its
// skills go to `qa` and `reviewer` when those are absent). The researcher can't open files, so it has no skills.
export const SKILL_WORKERS = ['understand', 'plan', 'planner', 'build', 'qa', 'reviewer', 'plan_review', 'security_review', 'debug', 'docs', 'wireframes', 'pr', 'followup'];
export const LEGACY_SKILL_KEY = 'verify';
export const AGENT_DEFAULTS = {
  plan: 'shipline:planner',
  build: 'shipline:builder',
  qa: 'shipline:qa-bug-hunter',
  reviewer: 'shipline:reviewer',
  plan_review: 'shipline:plan-reviewer',
  security_review: 'shipline:security-reviewer',
  research: 'shipline:researcher',
  debug: 'shipline:debugger',
  docs: 'shipline:docs-writer',
  wireframes: 'shipline:wireframe-proposer',
};
// The names a `shipline:` agent value may take: the agents Shipline ships. (The docs agent is called docs-writer, not docs: `docs` is also a
// task type and a commit prefix, and the app's text rewriting turns every backticked agent name into a prefixed one.)
export const SHIPLINE_AGENTS = ['planner', 'builder', 'reviewer', 'qa-bug-hunter', 'wireframe-proposer', 'plan-reviewer', 'security-reviewer', 'researcher', 'debugger', 'docs-writer'];
// The contract (what the step needs from its agent) of each role, in skills/shipline-workflow/contracts/<file>. Wireframes have none.
export const CONTRACT_FILES = {
  plan: 'plan.md',
  qa: 'qa.md',
  reviewer: 'review.md',
  plan_review: 'plan-review.md',
  security_review: 'security-review.md',
  research: 'research.md',
  debug: 'debug.md',
  docs: 'docs.md',
};
// The model of each use of an agent (steps.models in config.yml): the key, the agent role it belongs to (QA has three: writing
// cases is `qa_write`, matching them to the code `qa_match`, running them `qa_run`) and the default Shipline passes for
// Shipline's own agent. Family names only, so they follow new versions. `chat`: the family the chat runs on.
export const MODEL_ROLES = {
  plan: 'plan',
  research: 'research',
  debug: 'debug',
  wireframes: 'wireframes',
  plan_review: 'plan_review',
  qa_write: 'qa',
  qa_match: 'qa',
  build: 'build',
  docs: 'docs',
  qa_run: 'qa',
  reviewer: 'reviewer',
  security_review: 'security_review',
};
export const MODEL_KEYS = Object.keys(MODEL_ROLES);
export const MODEL_CHOICES = ['opus', 'sonnet', 'haiku'];
export const MODEL_VALUES = [...MODEL_CHOICES, 'chat'];
export const MODEL_DEFAULTS = {
  plan: 'opus',
  research: 'sonnet',
  debug: 'sonnet',
  wireframes: 'sonnet',
  plan_review: 'opus',
  qa_write: 'opus',
  qa_match: 'sonnet',
  build: 'sonnet',
  docs: 'sonnet',
  qa_run: 'haiku',
  reviewer: 'opus',
  security_review: 'opus',
};
// Claude's own config folder: CLAUDE_CONFIG_DIR when set, else ~/.claude (the personal skills and agents live under it).
export const claudeConfigDir = () => process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
// What a custom step prints when rules.md has no `## <name>` section for it.
export const NO_GUIDANCE_TEXT = 'No guidance written for this step yet: ask the developer what it should do.';
export const CUSTOM_ID_RE = /^[a-z0-9-]{2,32}$/;
export const SKILL_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const AGENT_VALUE_RE = /^(?:shipline:)?[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;
const normName = (n) => String(n).trim().toLowerCase();
export const STEP_STATUSES = ['pending', 'current', 'done', 'skipped'];
// The conventional types a task has: the `{type}` of branch_pattern and the commit prefix. Not a gate.
export const TASK_TYPES = ['feat', 'fix', 'chore', 'docs', 'refactor'];
export const MANIFEST_VERSION = 3;

// The fixed AskUserQuestion texts. stage.mjs prints them word for word and record-answer.mjs matches them exactly.
// `answers` is the manifest key the answer is recorded under: the kind itself. `values` (optional) maps an option to the
// value recorded instead of its label (the push mode is recorded as "auto" or "ask").
export const FIXED_QUESTIONS = {
  plan: { header: 'Shipline', question: 'Approve this plan and start building?', options: ['Approve', 'Not yet'], step: 'plan' },
  commit: { header: 'Shipline', question: 'Ready to commit and raise the PR?', options: ['Yes, commit and raise the PR', 'Not yet'], step: 'pr' },
  push_mode: {
    header: 'Shipline',
    question: 'Push fixes to the PR as I make them, or ask you before each push?',
    options: ['Push as you go', 'Ask before each push'],
    values: { 'Push as you go': 'auto', 'Ask before each push': 'ask' },
    step: 'followup',
  },
  push: { header: 'Shipline', question: 'Push these fixes and reply to the comments?', options: ['Yes, push and reply', 'Not yet'], step: 'followup' },
  // Asked at Verify when a test case has command steps. The "Yes, run them" option's description is the command list (the
  // text `stage.mjs cases --commands` printed); record-answer.mjs records the answer with the hash of that list.
  qa_commands: { header: 'Shipline', question: 'Run the test commands listed above?', options: ['Yes, run them', 'Not yet'], step: 'verify' },
};

// The fixed question whose text is `text`: { kind, ...question }, or null.
export function fixedQuestionByText(text) {
  for (const [kind, q] of Object.entries(FIXED_QUESTIONS)) if (q.question === text) return { kind, ...q };
  return null;
}

export const stepById = (id) => STEPS.find((s) => s.id === id) || null;

// A task's step `id`: the manifest entry with the name and document of the built-in step filled in. null when the task has
// no such step.
export function taskStep(manifest, id) {
  const entry = manifest && Array.isArray(manifest.steps) ? manifest.steps.find((s) => s && s.id === id) : null;
  if (!entry) return null;
  const def = stepById(id);
  return {
    ...entry,
    name: typeof entry.name === 'string' && entry.name ? entry.name : def ? def.name : id,
    document: Object.prototype.hasOwnProperty.call(entry, 'document') ? entry.document : def ? def.document : null,
    mode: STEP_MODES.includes(entry.mode) ? entry.mode : 'run',
  };
}

// The step ids of a task, in its own order.
export const taskStepIds = (manifest) => manifest.steps.map((s) => s.id);

// A fresh step list: the first step is current, the rest pending.
export function newSteps(at) {
  return STEPS.map((s, i) => ({ id: s.id, name: s.name, status: i === 0 ? 'current' : 'pending', updated: at, mode: 'run' }));
}

// ---------- the customizable flow (config.yml `steps:`) ----------

// The flow with nothing customized: both reviews off, PR follow-up on, Shipline's agents.
export function defaultFlow() {
  return { plan_review: 'off', security_review: 'off', followup: 'run', agents: {}, models: {}, skills: {}, custom: [] };
}

// The model a use of an agent runs on, as stage.mjs passes it to the Agent tool: 'opus' | 'sonnet' | 'haiku' | 'chat', or null
// (pass none: the agent's own file decides). `key` is a MODEL_KEYS entry, `value` the configured agent of its role (undefined:
// Shipline's), `models` the task's explicit choices (manifest.models). An explicit choice wins; else a built-in role that uses
// any `shipline:` agent gets the ROLE's default (a `build` role set to `shipline:planner` gets the build default); else none: a
// user's own agent, and every custom step. `noDefault`: the agent is a team's edited or own file, so no default is passed.
export function effectiveModel(key, value, models, { noDefault = false } = {}) {
  const explicit = isObj(models) ? models[key] : undefined;
  if (MODEL_VALUES.includes(explicit)) return explicit;
  if (noDefault) return null;
  const v = value || AGENT_DEFAULTS[MODEL_ROLES[key]];
  return typeof v === 'string' && v.startsWith('shipline:') ? MODEL_DEFAULTS[key] : null;
}

const flowErr = (p, message) => ({ path: p, message });

// A skill name or an agent value from config.yml: a plain identifier (never a path); agents may carry `shipline:`.
export const isSkillName = (v) => typeof v === 'string' && SKILL_NAME_RE.test(v);
export const isAgentValue = (v) => typeof v === 'string' && AGENT_VALUE_RE.test(v) && (!v.startsWith('shipline:') || SHIPLINE_AGENTS.includes(v.slice(9)));

// Checks config.yml's `steps:` value. -> { flow, errors }: `flow` is the normalized flow ({ plan_review, security_review, followup,
// agents, models, skills, custom }, defaults filled in), or the default flow when there are errors; `errors` is [{ path, message }].
// opts.rulesText: the text of rules.md; a custom step's name may not be the title or a `###`-or-deeper heading in it (a `##`
// heading with the name is the step's own section).
export function validateFlow(raw, { rulesText = null } = {}) {
  const errors = [];
  const flow = defaultFlow();
  if (raw === undefined || raw === null) return { flow, errors };
  if (!isObj(raw)) return { flow, errors: [flowErr('steps', 'must be a map')] };
  const mode = (key) => {
    const v = raw[key];
    if (v === undefined || v === null) return;
    if (!STEP_MODES.includes(v)) errors.push(flowErr(`steps.${key}`, `must be ${STEP_MODES.join(', ')}`));
    else flow[key] = v;
  };
  mode('plan_review');
  mode('security_review');
  mode('followup');

  const agents = raw.agents;
  if (agents !== undefined && agents !== null) {
    if (!isObj(agents)) errors.push(flowErr('steps.agents', 'must be a map of role to agent'));
    else {
      for (const [role, v] of Object.entries(agents)) {
        if (!AGENT_ROLES.includes(role)) errors.push(flowErr(`steps.agents.${role}`, `not an agent role (${AGENT_ROLES.join(', ')})`));
        else if (v === null || v === undefined || v === '') continue;
        else if (v === CHAT_AGENT) {
          if (CHAT_ROLES.includes(role)) flow.agents[role] = v;
          else errors.push(flowErr(`steps.agents.${role}`, `only ${CHAT_ROLES.join(' and ')} can be done by Claude (chat)`));
        } else if (!isAgentValue(v)) errors.push(flowErr(`steps.agents.${role}`, "must be an agent name (shipline:<name> for one of Shipline's)"));
        else flow.agents[role] = v;
      }
    }
  }

  const models = raw.models;
  if (models !== undefined && models !== null) {
    if (!isObj(models)) errors.push(flowErr('steps.models', 'must be a map of model key to opus, sonnet, haiku or chat'));
    else {
      for (const [key, v] of Object.entries(models)) {
        if (!MODEL_KEYS.includes(key)) errors.push(flowErr(`steps.models.${key}`, `not a model key (${MODEL_KEYS.join(', ')})`));
        else if (v === null || v === undefined || v === '') continue;
        else if (!MODEL_VALUES.includes(v)) errors.push(flowErr(`steps.models.${key}`, `must be ${MODEL_VALUES.join(', ')}`));
        else flow.models[key] = v;
      }
    }
  }

  const custom = raw.custom;
  const names = new Map();
  for (const st of STEPS) names.set(normName(st.name), st.name);
  names.set('shipline rules', 'the rules title');
  const heads = typeof rulesText === 'string' ? headingsOf(rulesText.split(/\r?\n/)) : [];
  if (custom !== undefined && custom !== null) {
    if (!Array.isArray(custom)) errors.push(flowErr('steps.custom', 'must be a list of steps'));
    else {
      const ids = new Set();
      custom.forEach((c, i) => {
        const at = `steps.custom[${i}]`;
        if (!isObj(c)) return void errors.push(flowErr(at, 'must be a step (id, name, after, mode)'));
        const entry = { id: c.id, name: c.name, after: c.after, mode: c.mode === undefined || c.mode === null ? 'run' : c.mode, agent: null };
        let ok = true;
        const bad = (p, m) => {
          ok = false;
          errors.push(flowErr(`${at}.${p}`, m));
        };
        if (typeof c.id !== 'string' || !CUSTOM_ID_RE.test(c.id)) bad('id', 'must be 2 to 32 letters (a-z), digits or -');
        else if (RESERVED_STEP_IDS.includes(c.id)) bad('id', `"${c.id}" is reserved; pick another id`);
        else if (ids.has(c.id)) bad('id', `"${c.id}" is used by another custom step`);
        else ids.add(c.id);
        if (typeof c.name !== 'string' || !c.name.trim() || c.name.trim().length > 40) bad('name', 'must be 1 to 40 characters');
        else if (/[\u0000-\u001f\u007f]/.test(c.name)) bad('name', 'line breaks are not allowed here');
        else {
          entry.name = c.name.trim();
          const key = normName(entry.name);
          if (names.has(key)) bad('name', `"${entry.name}" is already a step name or the rules title; pick another name`);
          else if (heads.some((h) => h.level !== 2 && normHeading(h.title) === key)) bad('name', `"${entry.name}" is a heading in rules.md that is not a step section; pick another name`);
          else names.set(key, entry.name);
        }
        if (!FLOW_GAPS.includes(c.after)) bad('after', `must be one of ${FLOW_GAPS.join(', ')}`);
        if (!STEP_MODES.includes(entry.mode)) bad('mode', `must be ${STEP_MODES.join(', ')}`);
        if (c.agent !== undefined && c.agent !== null && c.agent !== '') {
          if (c.agent === CHAT_AGENT) bad('agent', 'leave the agent out for Claude to do the step');
          else if (!isAgentValue(c.agent)) bad('agent', "must be an agent name (shipline:<name> for one of Shipline's)");
          else entry.agent = c.agent;
        }
        if (c.model !== undefined && c.model !== null && c.model !== '') {
          if (!MODEL_VALUES.includes(c.model)) bad('model', `must be ${MODEL_VALUES.join(', ')}`);
          else if (!entry.agent) bad('model', 'a model can only be set together with an agent');
          else entry.model = c.model;
        }
        if (ok) flow.custom.push(entry);
      });
    }
  }

  const skills = raw.skills;
  if (skills !== undefined && skills !== null) {
    if (!isObj(skills)) errors.push(flowErr('steps.skills', 'must be a map of worker to skill names'));
    else {
      const known = new Set([...SKILL_WORKERS, LEGACY_SKILL_KEY, ...flow.custom.map((c) => c.id)]);
      for (const [id, list] of Object.entries(skills)) {
        const at = `steps.skills.${id}`;
        if (id === 'research') errors.push(flowErr(at, "The researcher can't open files"));
        else if (!known.has(id)) errors.push(flowErr(at, `"${id}" is not a worker or a step`));
        else if (list === null || list === undefined) continue;
        else if (!Array.isArray(list)) errors.push(flowErr(at, 'must be a list of skill names'));
        else {
          const good = [];
          list.forEach((n, i) => {
            if (!isSkillName(n)) errors.push(flowErr(`${at}[${i}]`, 'must be a skill name (letters, digits, - _ .), not a path'));
            else if (!good.includes(n)) good.push(n);
          });
          if (good.length) flow.skills[id] = good;
        }
      }
    }
  }
  return errors.length ? { flow: defaultFlow(), errors } : { flow, errors };
}

// The steps a new task gets, from cfg.steps (the normalized flow): the built-in steps in order with the custom steps after
// their gap's step, `off` custom steps and an `off` PR follow-up left out. -> { steps, passes, agents, models, skills }:
//   steps:  [{ id, name, status, updated, mode, custom?, agent?, model?, skills?, document? }] (the first is current; only a
//           custom step keeps its `skills` on its entry)
//   passes: { plan_review: { mode, agent? }, security_review: { mode, agent? } }
//   agents: the agents config.yml names for the other roles (plan, build, qa, reviewer, research, debug, docs, wireframes); a
//           missing one is Shipline's
//   models: the explicit model choices of config.yml (a missing key uses the default; empty when none is set)
//   skills: { <worker or custom step id>: [names] } (manifest.skills; `verify` of an unreleased build is copied to qa and reviewer)
export function resolveFlow(cfg, at) {
  const flow = cfg && isObj(cfg.steps) && Array.isArray(cfg.steps.custom) ? cfg.steps : defaultFlow();
  const steps = [];
  const listOf = (key) => {
    const list = flow.skills && flow.skills[key];
    return Array.isArray(list) && list.length ? [...list] : null;
  };
  const withSkills = (entry) => {
    const list = listOf(entry.id);
    if (list) entry.skills = list;
    return entry;
  };
  for (const def of STEPS) {
    if (def.id === 'followup' && flow.followup === 'off') continue;
    steps.push({ id: def.id, name: def.name, status: 'pending', updated: at, mode: def.id === 'followup' ? flow.followup : 'run' });
    for (const c of flow.custom) {
      if (c.after !== def.id || c.mode === 'off') continue;
      const entry = withSkills({ id: c.id, name: c.name, status: 'pending', updated: at, custom: true, mode: c.mode, document: null });
      if (c.agent) entry.agent = c.agent;
      if (c.agent && c.model) entry.model = c.model;
      steps.push(entry);
    }
  }
  steps[0].status = 'current';
  const passes = {};
  for (const id of ['plan_review', 'security_review']) {
    passes[id] = { mode: flow[id] };
    if (flow.agents && flow.agents[id]) passes[id].agent = flow.agents[id];
  }
  const agents = {};
  for (const role of AGENT_ROLES) if (!(role in passes) && flow.agents && flow.agents[role]) agents[role] = flow.agents[role];
  const models = {};
  for (const key of MODEL_KEYS) if (flow.models && MODEL_VALUES.includes(flow.models[key])) models[key] = flow.models[key];
  const skills = {};
  for (const key of [...SKILL_WORKERS, ...flow.custom.map((c) => c.id)]) {
    const list = listOf(key);
    if (list) skills[key] = list;
  }
  const legacy = listOf(LEGACY_SKILL_KEY);
  if (legacy) for (const key of ['qa', 'reviewer']) if (!skills[key]) skills[key] = [...legacy];
  return { steps, passes, agents, models, skills };
}

// Is this a manifest of the current shape? (A version 1 manifest, from Shipline 2.x, has `stages` instead of `steps`.)
export function isStepManifest(m) {
  return Boolean(m) && typeof m === 'object' && m.version === MANIFEST_VERSION && Array.isArray(m.steps) && isObj(m.task);
}

export const currentStep = (manifest) => manifest.steps.find((s) => s.status === 'current') || null;

// Turns a version 2 manifest (the nine-step path of 3.0 to 4.1) into version 3 (six steps), in memory; anything else is
// returned as it is. Explore, Test and Self-review are part of Plan, Build and Verify now: a merged step is current when the
// task was in one of its parts (or had not got past it), and carries the old status otherwise. answers, followup, checks,
// task, abandoned, complete and the step log are carried over unchanged.
export function migrateManifest(m) {
  if (isObj(m) && m.version === MANIFEST_VERSION && Array.isArray(m.steps)) return withStepNames(m);
  if (!isObj(m) || m.version !== 2 || !Array.isArray(m.steps)) return m;
  const old = {};
  for (const s of m.steps) if (isObj(s) && typeof s.id === 'string') old[s.id] = s;
  const get = (id) => old[id] || { id, status: 'pending' };
  const done = (st) => st === 'done' || st === 'skipped';
  const latest = (...list) => list.map((s) => s.updated).filter((u) => typeof u === 'string').sort().pop();
  const make = (id, status, from, ...also) => {
    const out = { id, name: stepById(id).name, status };
    if (status === 'skipped' && from.status === 'skipped' && typeof from.reason === 'string' && from.reason) out.reason = from.reason;
    const updated = latest(from, ...also);
    if (updated) out.updated = updated;
    out.mode = 'run';
    return out;
  };
  const merged = (target, part) => {
    const t = get(target);
    const p = get(part);
    if (done(p.status)) return t.status;
    return t.status === 'pending' ? 'pending' : 'current';
  };
  const plan = get('plan');
  const explore = get('explore');
  let planStatus = plan.status;
  if (explore.status === 'current') planStatus = 'current';
  else if (plan.status === 'pending' && explore.status === 'done') planStatus = 'current';
  const steps = [
    make('understand', get('understand').status, get('understand')),
    make('plan', planStatus, plan, explore),
    make('build', merged('build', 'test'), get('build'), get('test')),
    make('verify', merged('verify', 'review'), get('verify'), get('review')),
    make('pr', get('pr').status, get('pr')),
    make('followup', get('followup').status, get('followup')),
  ];
  let seen = false;
  for (const s of steps) {
    if (s.status !== 'current') continue;
    if (seen) s.status = 'pending';
    seen = true;
  }
  if (!seen && !m.complete && !m.abandoned) {
    const next = steps.find((s) => !done(s.status));
    if (next) next.status = 'current';
  }
  for (const s of steps) if (s.status !== 'skipped') delete s.reason;
  return { ...m, version: MANIFEST_VERSION, steps };
}

// A version 3 manifest written before steps carried their names (plan 2's build): the names and modes come from the
// built-in steps. Returned as it is when every step has them.
function withStepNames(m) {
  if (m.steps.every((s) => isObj(s) && typeof s.name === 'string' && s.name && STEP_MODES.includes(s.mode))) return m;
  return {
    ...m,
    steps: m.steps.map((s) => {
      if (!isObj(s)) return s;
      const def = stepById(s.id);
      return { ...s, name: typeof s.name === 'string' && s.name ? s.name : def ? def.name : s.id, mode: STEP_MODES.includes(s.mode) ? s.mode : 'run' };
    }),
  };
}

// The 2.x manifest of a task the 3.0 upgrade (or this version, finding it) closes.
export const LEGACY_CLOSED_REASON = 'Closed by the 3.0 upgrade';

// Moves a task to step `id`. `manifest` is changed in place. -> { ok: true, note } or { ok: false, message }.
// The current step becomes done; a step moved back to becomes current and the step that was current goes back to
// pending. Pending steps in between must be skipped first.
export function moveToStep(manifest, id, at) {
  const steps = manifest.steps;
  const idx = steps.findIndex((s) => s.id === id);
  if (idx < 0) return { ok: false, message: `unknown step "${id}". The steps are: ${taskStepIds(manifest).join(', ')}.` };
  const curIdx = steps.findIndex((s) => s.status === 'current');
  if (curIdx === idx) return { ok: false, message: `"${id}" is already the current step.` };
  const reopened = curIdx < 0;
  if (curIdx >= 0 && idx > curIdx) {
    const between = steps.slice(curIdx + 1, idx).filter((s) => s.status === 'pending').map((s) => s.id);
    if (between.length) {
      return {
        ok: false,
        message: `can't go to "${id}" yet: ${between.join(', ')} ${between.length === 1 ? 'is' : 'are'} still pending. Do ${between.length === 1 ? 'it' : 'them'} first, or skip with a reason: ${between.map((b) => `stage.mjs step ${b} --skip "<reason>"`).join(' ; ')}`,
      };
    }
  }
  if (curIdx >= 0) {
    const cur = steps[curIdx];
    cur.status = idx > curIdx ? 'done' : 'pending';
    cur.updated = at;
  }
  const target = steps[idx];
  target.status = 'current';
  delete target.reason;
  target.updated = at;
  manifest.complete = false;
  return { ok: true, reopened };
}

// Marks a pending or current step skipped. -> { ok: true } or { ok: false, message }.
// A skipped current step hands over to the next pending step (after it, else the first pending one); with none left
// the task is complete.
export function skipStep(manifest, id, reason, at) {
  const idx = manifest.steps.findIndex((s) => s.id === id);
  if (idx < 0) return { ok: false, message: `unknown step "${id}". The steps are: ${taskStepIds(manifest).join(', ')}.` };
  if (typeof reason !== 'string' || !reason.trim()) return { ok: false, message: `skipping needs a reason: stage.mjs step ${id} --skip "<reason>"` };
  const steps = manifest.steps;
  const st = steps[idx];
  if (id === 'understand') return { ok: false, message: 'understand always runs; it can\'t be skipped.' };
  if (id === 'pr' && manifest.answers && manifest.answers.commit && manifest.answers.commit.answer === FIXED_QUESTIONS.commit.options[0]) {
    return { ok: false, message: 'the developer already approved the commit, so "pr" is not skippable.' };
  }
  if (st.status !== 'pending' && st.status !== 'current') return { ok: false, message: `"${id}" is already ${st.status}; only a pending or current step can be skipped.` };
  const wasCurrent = st.status === 'current';
  st.status = 'skipped';
  st.reason = reason.trim();
  st.updated = at;
  if (wasCurrent) {
    const next = steps.slice(idx + 1).find((s) => s.status === 'pending') || steps.find((s) => s.status === 'pending');
    if (next) {
      next.status = 'current';
      next.updated = at;
    } else manifest.complete = true;
  }
  return { ok: true };
}

// Marks the current step done, every pending step skipped ("Task finished") and the task complete.
export function finishTask(manifest, at) {
  for (const s of manifest.steps) {
    if (s.status === 'current') s.status = 'done';
    else if (s.status === 'pending') {
      s.status = 'skipped';
      s.reason = 'Task finished';
    } else continue;
    s.updated = at;
  }
  manifest.complete = true;
}

// The step log and session list the usage analysis reads (new optional manifest fields; an older task has neither).
//   step_log: [{ step, at, session, cwd, event: start | step | skip | resume | finish | abandon, via? }]
//   sessions: [session id, ...]
// `session` is null only for a finish done by the UI server (via: "ui"). Changes `manifest` in place; the caller saves.
export const STEP_EVENTS = ['start', 'step', 'skip', 'resume', 'finish', 'abandon'];
export function logStepEvent(manifest, { step, event, at, session = null, cwd = null, via } = {}) {
  if (!isObj(manifest) || !STEP_EVENTS.includes(event)) return;
  if (!Array.isArray(manifest.step_log)) manifest.step_log = [];
  if (!Array.isArray(manifest.sessions)) manifest.sessions = [];
  const sid = typeof session === 'string' && session ? session : null;
  const entry = { step: typeof step === 'string' ? step : null, at, session: sid, cwd: typeof cwd === 'string' ? cwd : null, event };
  if (via) entry.via = via;
  manifest.step_log.push(entry);
  if (sid && !manifest.sessions.includes(sid)) manifest.sessions.push(sid);
}

// ---------- PR follow-up: gh calls, parsing, what is new since the last run ----------
// `stage.mjs pr-feedback` (sync) and the UI's PR watcher (async, src/ui/pr-watch.mjs, which imports these from the
// packaged copy of this file) read the same data the same way. Reads only: nothing here writes to GitHub.

export const PR_MAX_ITEMS = 30; // new items printed per run
export const PR_LOG_LINES = 60; // lines of a failing job's log
export const PR_VIEW_FIELDS = 'number,url,state,mergeable,headRefOid,baseRefName,reviews,comments,statusCheckRollup';
// The signed-in user, and review threads with their resolved flag: the first comment (`head`) and the last 20 (`comments`), so a
// reply made after the thread was shown is found.
const THREAD_COMMENT = 'databaseId body url author{login __typename}';
export const PR_THREADS_QUERY =
  'query($owner:String!,$name:String!,$number:Int!){viewer{login} repository(owner:$owner,name:$name){pullRequest(number:$number){' +
  `reviewThreads(first:100){nodes{id isResolved isOutdated path line originalLine head:comments(first:1){nodes{${THREAD_COMMENT}}} comments(last:20){totalCount nodes{${THREAD_COMMENT}}}}}}}}`;
// The hidden mark Claude ends each of its PR replies with. GitHub doesn't display it; it tells Claude's replies from the user's
// own comments, which are made from the same account.
export const PR_REPLY_MARKER = '<!-- shipline:reply -->';
const FAILED_CONCLUSIONS = ['FAILURE', 'TIMED_OUT', 'STARTUP_FAILURE', 'ACTION_REQUIRED'];

// SHIPLINE_GH_BIN (tests only), otherwise the `gh` on PATH.
export const ghBin = () => process.env.SHIPLINE_GH_BIN || 'gh';

// What gh says on stderr when it is not signed in.
export const GH_SIGNED_OUT = /gh auth login|not logged in|authentication required|GH_TOKEN/i;

// How to start gh with `args`: a Windows .cmd/.bat shim only runs through a shell, so it is quoted by hand.
export function ghSpec(args, bin = ghBin(), platform = process.platform) {
  if (platform === 'win32' && /\.(cmd|bat)$/i.test(bin)) {
    const q = (x) => `"${String(x).replace(/"/g, '""')}"`;
    return { command: q(bin), args: args.map(q), options: { shell: true, windowsHide: true } };
  }
  return { command: bin, args, options: {} };
}

// Runs gh in `cwd`. -> { ok, stdout, stderr, missing, signedOut }.
export function runGhSync(args, { cwd, timeout = 30_000 } = {}) {
  const spec = ghSpec(args);
  const r = spawnSync(spec.command, spec.args, { ...spec.options, cwd, encoding: 'utf8', timeout, maxBuffer: 32 * 1024 * 1024 });
  const stderr = String(r.stderr || '');
  const missing = Boolean(r.error && r.error.code === 'ENOENT');
  return { ok: !r.error && r.status === 0, stdout: String(r.stdout || ''), stderr, missing, signedOut: !missing && GH_SIGNED_OUT.test(stderr) };
}

// A bot is an author whose type is `Bot` or whose login ends in `[bot]`. People and bots are otherwise treated the same.
export function isBotAuthor(author) {
  if (!author || typeof author !== 'object') return false;
  return author.type === 'Bot' || author.__typename === 'Bot' || author.is_bot === true || /\[bot\]$/i.test(String(author.login || ''));
}

// The last `max` lines of a failing job's log from `gh run view <run> --log-failed` (lines are `job<TAB>step<TAB>text`).
// With `job`, only that job's lines when the log has any for it. Job and step prefixes and timestamps are dropped.
export function trimFailedLog(text, job, max = PR_LOG_LINES) {
  const lines = String(text).replace(/\r\n/g, '\n').replace(/\s+$/, '').split('\n').filter((l) => l !== '');
  const parsed = lines.map((l) => {
    const parts = l.split('\t');
    return parts.length >= 3 ? { job: parts[0], text: parts.slice(2).join('\t').replace(/^\d{4}-\d\d-\d\dT[\d:.]+Z\s?/, '') } : { job: null, text: l };
  });
  const own = job ? parsed.filter((p) => p.job === job) : [];
  return (own.length ? own : parsed).slice(-max).map((p) => p.text);
}

const isObjPr = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const loginOf = (a) => (isObjPr(a) && typeof a.login === 'string' ? a.login : 'unknown');
const MARKER_RE = /<\\?!--\s*shipline:reply\s*-->\s*$/;
const MARKER_CUT = /\s*<\\?!--\s*shipline:reply\s*-->\s*$/;

// Does the full text of a comment end with Claude's reply marker? (`<\!--` too: some shells put a backslash before the `!`.)
export const hasReplyMarker = (body) => MARKER_RE.test(String(body || ''));

// The Actions run id in a check's details URL (.../actions/runs/<id>/job/<id>), or null.
function runIdOf(url) {
  const m = /\/actions\/runs\/(\d+)/.exec(String(url || ''));
  return m ? m[1] : null;
}

// `gh pr view --json PR_VIEW_FIELDS` output and `gh api graphql PR_THREADS_QUERY` output -> what is open on the PR now:
// { number, url, state, base, sha, conflicting, threads, comments, reviews, failing, pending }.
//   threads: unresolved review threads { id, path, line, author, bot, body, url, replyTo (the comment id to reply to), replies,
//     comments (the last 20, oldest first: { id, author, bot, body, url, claude }), lastId (the newest of them, '' if none) }
//   comments: general (issue) comments { id, author, bot, body, url } except Claude's own (the signed-in user's, ending in the reply marker)
//   reviews: reviews that request changes, and the signed-in user's own reviews with text { id, author, bot, body }
// Claude's own comment is one by the signed-in user that ends in the marker. When the signed-in user is unknown (the threads
// couldn't be read) a comment with the marker is left out altogether: it is judged at the next good read.
//   failing: failing checks { name, conclusion, sha, url, runId }; pending: names of checks still running
// Throws on JSON that is not a PR. Unreadable thread data counts as no threads.
export function normalizePrFeedback(viewJson, threadsJson) {
  const v = typeof viewJson === 'string' ? JSON.parse(viewJson) : viewJson;
  if (!isObjPr(v) || !Number.isInteger(v.number)) throw new Error('not a pull request');
  let g = null;
  try {
    g = typeof threadsJson === 'string' ? JSON.parse(threadsJson) : threadsJson;
  } catch {
    g = null;
  }
  const data = isObjPr(g) && isObjPr(g.data) ? g.data : {};
  const viewer = isObjPr(data.viewer) && typeof data.viewer.login === 'string' ? data.viewer.login : null;
  const mine = (a) => viewer !== null && loginOf(a) === viewer;
  // Claude's own: by the signed-in user and marked. The marker is looked for in the full text, before it is cut.
  const claudes = (x) => mine(x.author) && hasReplyMarker(x.body);
  // Marked but nobody can tell whose it is yet.
  const undecided = (x) => viewer === null && hasReplyMarker(x.body);
  const text = (t, n = 600) => {
    const x = String(t || '').replace(MARKER_CUT, '').trim();
    return x.length > n ? `${x.slice(0, n)}...` : x;
  };
  const commentOf = (c) => ({
    id: Number.isInteger(c.databaseId) ? String(c.databaseId) : '',
    author: loginOf(c.author),
    bot: isBotAuthor(c.author),
    body: text(c.body),
    url: typeof c.url === 'string' ? c.url : '',
    claude: claudes(c),
  });
  const hasId = (x) => typeof x.id === 'string' || Number.isInteger(x.id);
  const rawThreads = data.repository && data.repository.pullRequest && data.repository.pullRequest.reviewThreads;
  const threads = (rawThreads && Array.isArray(rawThreads.nodes) ? rawThreads.nodes : [])
    .filter((t) => isObjPr(t) && !t.isResolved && typeof t.id === 'string')
    .map((t) => {
      const raw = t.comments && Array.isArray(t.comments.nodes) ? t.comments.nodes.filter(isObjPr) : [];
      const head = t.head && Array.isArray(t.head.nodes) ? t.head.nodes.find(isObjPr) : null;
      const list = raw.filter((c) => !undecided(c));
      const first = head || raw[0] || {};
      const total = t.comments && Number.isInteger(t.comments.totalCount) ? t.comments.totalCount : list.length;
      return {
        id: t.id,
        path: typeof t.path === 'string' ? t.path : '',
        line: Number.isInteger(t.line) ? t.line : Number.isInteger(t.originalLine) ? t.originalLine : null,
        author: loginOf(first.author),
        bot: isBotAuthor(first.author),
        body: text(first.body),
        url: typeof first.url === 'string' ? first.url : '',
        replyTo: Number.isInteger(first.databaseId) ? first.databaseId : null,
        replies: Math.max(0, total - 1),
        comments: list.map(commentOf),
        lastId: list.length ? commentOf(list[list.length - 1]).id : '',
      };
    });
  const comments = (Array.isArray(v.comments) ? v.comments : [])
    .filter((c) => isObjPr(c) && hasId(c) && !claudes(c) && !undecided(c))
    .map((c) => ({ id: String(c.id), author: loginOf(c.author), bot: isBotAuthor(c.author), body: text(c.body), url: typeof c.url === 'string' ? c.url : '' }));
  const reviews = (Array.isArray(v.reviews) ? v.reviews : [])
    .filter((r) => isObjPr(r) && hasId(r) && !claudes(r) && !undecided(r) && (r.state === 'CHANGES_REQUESTED' || (r.state === 'COMMENTED' && mine(r.author) && text(r.body) !== '')))
    .map((r) => ({ id: String(r.id), author: loginOf(r.author), bot: isBotAuthor(r.author), body: text(r.body) }));
  const sha = typeof v.headRefOid === 'string' ? v.headRefOid : '';
  const failing = [];
  const pending = [];
  for (const c of Array.isArray(v.statusCheckRollup) ? v.statusCheckRollup : []) {
    if (!isObjPr(c)) continue;
    const name = String(c.name || c.context || '');
    if (!name) continue;
    if (c.__typename === 'StatusContext') {
      if (c.state === 'FAILURE' || c.state === 'ERROR') failing.push({ name, conclusion: c.state, sha, url: String(c.targetUrl || ''), runId: runIdOf(c.targetUrl) });
      else if (c.state === 'PENDING' || c.state === 'EXPECTED') pending.push(name);
    } else if (c.status && c.status !== 'COMPLETED') pending.push(name);
    else if (FAILED_CONCLUSIONS.includes(c.conclusion)) failing.push({ name, conclusion: c.conclusion, sha, url: String(c.detailsUrl || ''), runId: runIdOf(c.detailsUrl) });
  }
  return {
    number: v.number,
    url: typeof v.url === 'string' ? v.url : '',
    state: v.state === 'MERGED' || v.state === 'CLOSED' ? v.state : 'OPEN',
    base: typeof v.baseRefName === 'string' ? v.baseRefName : '',
    sha,
    conflicting: v.mergeable === 'CONFLICTING',
    threads,
    comments,
    reviews,
    failing,
    pending,
  };
}

// followup.seen as { comments, threads, threadReplies, reviews, checks, conflict } with every field well-formed.
// threadReplies: thread id -> the id of the newest comment of that thread when it was last printed.
export function normalizeSeen(seen) {
  const s = isObjPr(seen) ? seen : {};
  const ids = (a) => (Array.isArray(a) ? a.filter((x) => typeof x === 'string') : []);
  const checks = {};
  if (isObjPr(s.checks)) for (const [k, r] of Object.entries(s.checks)) if (isObjPr(r)) checks[k] = { sha: String(r.sha || ''), conclusion: String(r.conclusion || '') };
  const threadReplies = {};
  if (isObjPr(s.threadReplies)) for (const [k, v] of Object.entries(s.threadReplies)) if (typeof v === 'string') threadReplies[k] = v;
  return { comments: ids(s.comments), threads: ids(s.threads), threadReplies, reviews: ids(s.reviews), checks, conflict: isObjPr(s.conflict) && typeof s.conflict.sha === 'string' ? { sha: s.conflict.sha } : null };
}

// What is new: the part of `fb` (normalizePrFeedback) that `seen` doesn't cover. A failing check is new when its name has no
// entry in seen.checks or its sha or conclusion differs; a conflict when the PR conflicts at a head sha that isn't
// seen.conflict.sha; comments and reviews when their id isn't in the seen lists. A thread when it was never shown, or when a comment
// after the one recorded in seen.threadReplies isn't Claude's (a recorded comment that is gone: any of the last 20 that isn't
// Claude's); a seen thread with no recorded comment (an older task) counts as seen. `all`: everything open, seen or not.
// A thread comes back as { ...thread, fresh: [the comments to print besides its first one] }.
export function newPrFeedback(fb, seen, { all = false } = {}) {
  const s = normalizeSeen(seen);
  const fresh = (list, ids) => (all ? list : list.filter((x) => !ids.includes(x.id)));
  const rest = (t) => t.comments.filter((c, i) => !(i === 0 && c.id === t.replyTo + ''));
  const threads = [];
  for (const t of fb.threads) {
    if (all || !s.threads.includes(t.id)) {
      threads.push({ ...t, fresh: rest(t) });
      continue;
    }
    if (!Object.hasOwn(s.threadReplies, t.id)) continue;
    const at = t.comments.findIndex((c) => c.id === s.threadReplies[t.id]);
    const added = t.comments.slice(at + 1).filter((c) => !c.claude);
    if (added.length) threads.push({ ...t, fresh: added });
  }
  return {
    reviews: fresh(fb.reviews, s.reviews),
    threads,
    comments: fresh(fb.comments, s.comments),
    failing: all ? fb.failing : fb.failing.filter((c) => !s.checks[c.name] || s.checks[c.name].sha !== c.sha || s.checks[c.name].conclusion !== c.conclusion),
    conflict: fb.conflicting && (all || !s.conflict || s.conflict.sha !== fb.sha),
  };
}

// The counts the UI shows: { comments (threads, comments and reviews together), checks, conflict (bool), total }.
export function countNewFeedback(fresh) {
  const comments = fresh.threads.length + fresh.comments.length + fresh.reviews.length;
  return { comments, checks: fresh.failing.length, conflict: fresh.conflict, total: comments + fresh.failing.length + (fresh.conflict ? 1 : 0) };
}

// "3 new comments, 1 failing check, conflicts with main" (the empty string when nothing is new).
export function describeNewFeedback(counts, base) {
  const parts = [];
  if (counts.comments) parts.push(`${counts.comments} new ${counts.comments === 1 ? 'comment' : 'comments'}`);
  if (counts.checks) parts.push(`${counts.checks} failing ${counts.checks === 1 ? 'check' : 'checks'}`);
  if (counts.conflict) parts.push(`conflicts with ${base || 'the base branch'}`);
  return parts.join(', ');
}

// At most `max` items of `fresh`: reviews first, then threads, comments and failing checks. -> { shown, more }.
export function limitFeedback(fresh, max = PR_MAX_ITEMS) {
  let room = max;
  const take = (list) => {
    const got = list.slice(0, Math.max(0, room));
    room -= got.length;
    return got;
  };
  const shown = { reviews: take(fresh.reviews), threads: take(fresh.threads), comments: take(fresh.comments), failing: take(fresh.failing), conflict: fresh.conflict };
  const total = fresh.reviews.length + fresh.threads.length + fresh.comments.length + fresh.failing.length;
  return { shown, more: total - (max - room) };
}

// `seen` after `shown` was printed: its ids are added; a check that no longer fails is forgotten (so it shows again if it
// fails again), and so is a conflict that is gone. Each printed thread records its newest comment, and so does a seen thread that
// had none yet (an older task). Old thread records are never dropped, so a failed thread read loses nothing. Returns the new
// followup.seen.
export function recordSeen(seen, fb, shown) {
  const s = normalizeSeen(seen);
  const threadReplies = { ...s.threadReplies };
  for (const t of fb.threads) if (s.threads.includes(t.id) && !Object.hasOwn(threadReplies, t.id) && t.lastId) threadReplies[t.id] = t.lastId;
  for (const t of shown.threads) if (t.lastId) threadReplies[t.id] = t.lastId;
  const add = (list, items) => [...new Set([...list, ...items.map((x) => x.id)])];
  const checks = {};
  for (const c of fb.failing) if (s.checks[c.name]) checks[c.name] = s.checks[c.name];
  for (const c of shown.failing) checks[c.name] = { sha: c.sha, conclusion: c.conclusion };
  return {
    comments: add(s.comments, shown.comments),
    threads: add(s.threads, shown.threads),
    threadReplies,
    reviews: add(s.reviews, shown.reviews),
    checks,
    conflict: fb.conflicting ? (shown.conflict ? { sha: fb.sha } : s.conflict) : null,
  };
}

// A step's section of the repo's rules file: the text under its `## <Step name>` heading in
// .claude/skills/shipline-workflow/rules.md, or null when the file or the section is missing or empty. `step` is a built-in
// step id, or { id, name, custom } (a custom step's section is a level-2 heading with its name only).
export function stepRules(root, step) {
  const def = typeof step === 'string' ? stepById(step) : isObj(step) ? step : null;
  const name = def && typeof def.name === 'string' && def.name ? def.name : isObj(step) && stepById(step.id) ? stepById(step.id).name : null;
  if (!name) return null;
  try {
    const rules = isMachineMode() ? machineRulesFile() : path.join(root, '.claude', 'skills', 'shipline-workflow', 'rules.md');
    const text = readFileSync(rules, 'utf8');
    const sec = isObj(step) && step.custom ? findLevel2Section(text, name) : findSection(text, name);
    return sec.found && sec.text ? sec.text : null;
  } catch {
    return null;
  }
}

// What a step prints when rules.md has no section for it.
export const DEFAULT_STEP_GUIDANCE = {
  understand: 'Read the request. If it names a ticket, fetch it with whatever is connected, or ask the developer to paste it. Check the acceptance criteria and ask open questions in chat. For a bug, reproduce it. Write brief.md.',
  plan: 'Read the code the task touches, interview the developer about every open design choice, then write the plan (stakes, scope, files to touch, edge cases, alternatives, assumptions, and a Security section for a sensitive task; for a bug, name the root cause; for UI work, add wireframes). Ask the developer to approve it, except for a small change, where a one-line plan is enough. After approval, start the QA agent listed below in the background to write the test cases, then build.',
  build: 'Implement the plan (with the agent listed below when it is installed). For a bug in a repo with tests, write a failing test first. Add or update tests. End with `node .shipline/bin/stage.mjs check` and fix what fails.',
  verify: 'QA runs the test cases it wrote (`node .shipline/bin/qa-run.mjs --all`) and the reviewer reads the diff, in parallel, each with the agent listed below. Fix what fails through Build, then rerun the affected cases. Write verification.md with the results and a manual test plan. When `commands.qa` is set, QA starts its own copy of the app: do not start the dev app for QA.',
  pr: 'Ask the developer "Ready to commit and raise the PR?". Then commit with a clear message and open the PR with a description.',
  followup: 'On request: run `node .shipline/bin/stage.mjs pr-feedback` (what is new on the PR: review comments, failing checks, conflicts), address it, and push and reply as the developer decides. The task stays open until the PR is merged; then run `stage.mjs finish`.',
};

// Where a task's plan and wireframes are: { plan, wireframes } absolute paths, and `repo` ({ plan, wireframes },
// repo-relative) when they live in the repo (manifest task.docs) or null for the task folder (plans_dir: false, or a
// task started before task.docs). A recorded path that is absolute or leaves the repo is ignored (task folder).
export function taskDocPaths(root, manifest, taskDir) {
  const d = manifest && manifest.task && isObj(manifest.task.docs) ? manifest.task.docs : null;
  const ok = (x) => typeof x === 'string' && x && !path.isAbsolute(x) && !x.split(/[\\/]/).includes('..');
  if (d && ok(d.plan) && ok(d.wireframes)) {
    return { plan: path.resolve(root, d.plan), wireframes: path.resolve(root, d.wireframes), repo: { plan: d.plan, wireframes: d.wireframes } };
  }
  return { plan: path.join(taskDir, 'plan.md'), wireframes: path.join(taskDir, 'wireframes.html'), repo: null };
}

// The absolute path of the file a step leaves (null: none). The Plan step's follows taskDocPaths.
export function stepDocument(root, manifest, taskDir, step) {
  if (!step || !step.document) return null;
  if (step.id === 'plan') return taskDocPaths(root, manifest, taskDir).plan;
  return path.join(taskDir, step.document);
}

// taskDir is an absolute store path (a repo-relative path still resolves, for state files not yet migrated).
export function manifestPath(root, taskDir) {
  return path.resolve(root, taskDir, 'manifest.json');
}

// The task's manifest, a version 2 one (nine steps) migrated to version 3 in memory (stage.mjs writes it back as version 3).
export function readManifest(root, taskDir) {
  return migrateManifest(readJson(manifestPath(root, taskDir)));
}

export function isDone(status) {
  return status === 'done' || status === 'skipped';
}

// ---------- tasks and git ----------

// Every task folder in the store, open, done or abandoned: { dir, slug, type, branch, done (ids of done steps), next (the
// current step's id, or null), state ('open' | 'done' | 'abandoned'), abandoned ({ at, reason } or null), legacy (a 2.x
// manifest, closed), newest (ms of the latest step update, task update or owner heartbeat; 0 when unknown), owner }.
// A version 1 manifest (Shipline 2.x, a workflow task) is listed as abandoned and nothing else.
export function listAllTasks(root) {
  const all = [];
  const base = tasksDir(root);
  if (!existsSync(base)) return all;
  for (const d of readdirSync(base, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    let m;
    const dir = path.join(base, d.name);
    try {
      m = readManifest(root, dir);
    } catch {
      continue; // unreadable manifest: skip, stage.mjs status will report it
    }
    if (!m || !isObj(m.task)) continue;
    const owner = readOwner(dir);
    if (!isStepManifest(m)) {
      if (!Array.isArray(m.stages)) continue;
      const times = [...m.stages.map((s) => Date.parse(s && s.updated)), Date.parse(m.task.updated)].filter((n) => Number.isFinite(n));
      all.push({
        dir,
        slug: d.name,
        type: null,
        workflow: m.task.workflow || null,
        branch: m.task.branch,
        done: m.stages.filter((s) => s && s.status === 'done').map((s) => s.id),
        next: null,
        nextName: null,
        state: 'abandoned',
        abandoned: isObj(m.abandoned) ? m.abandoned : { at: null, reason: LEGACY_CLOSED_REASON },
        legacy: true,
        newest: times.length ? Math.max(...times) : 0,
        owner,
      });
      continue;
    }
    const cur = currentStep(m);
    const times = [...m.steps.map((s) => Date.parse(s && s.updated)), Date.parse(m.task.updated), owner ? Date.parse(owner.last_seen) : NaN].filter((n) => Number.isFinite(n));
    const abandoned = isObj(m.abandoned) ? m.abandoned : null;
    all.push({
      dir,
      slug: d.name,
      type: m.task.type || null,
      branch: m.task.branch,
      done: m.steps.filter((s) => s.status === 'done').map((s) => s.id),
      next: cur ? cur.id : null,
      nextName: cur ? (typeof cur.name === 'string' && cur.name ? cur.name : cur.id) : null,
      state: abandoned ? 'abandoned' : cur && !m.complete ? 'open' : 'done',
      abandoned,
      legacy: false,
      newest: times.length ? Math.max(...times) : 0,
      owner,
    });
  }
  return all;
}

// Every task folder in the store that isn't complete and isn't abandoned.
export function listOpenTasks(root) {
  return listAllTasks(root).filter((t) => t.state === 'open');
}

// ---------- ownership, decisions, binding ----------

export const OWNER_ACTIVE_MS = 10 * 60 * 1000;
export const OWNER_THROTTLE_MS = 60 * 1000;

// tasks/<dir>/owner.json: { session, last_seen }. Missing or unreadable means no owner.
export function readOwner(taskDir) {
  try {
    const o = JSON.parse(readFileSync(path.join(taskDir, 'owner.json'), 'utf8'));
    return isObj(o) && typeof o.session === 'string' ? o : null;
  } catch {
    return null;
  }
}

export function writeOwner(taskDir, sessionId) {
  writeJson(path.join(taskDir, 'owner.json'), { session: safeId(sessionId), last_seen: new Date().toISOString() });
}

// The recorded owner when it is another session that was seen in the last 10 minutes: { session, minutes }, else null.
export function activeOtherOwner(taskDir, sessionId) {
  const o = readOwner(taskDir);
  if (!o || o.session === safeId(sessionId)) return null;
  const age = Date.now() - Date.parse(o.last_seen);
  return Number.isFinite(age) && age < OWNER_ACTIVE_MS ? { session: o.session, minutes: Math.max(0, Math.round(age / 60000)) } : null;
}

export function ownerWarning(other) {
  return `Another Claude session (${other.session.slice(0, 8)}) was working on this task ${other.minutes} min ago. Both sessions now see it; avoid editing the same files.`;
}

// Writes the heartbeat only when the recorded one is older than 60 s (or absent). Never throws.
export function touchOwner(taskDir, sessionId) {
  try {
    const o = readOwner(taskDir);
    if (o && Date.now() - Date.parse(o.last_seen) < OWNER_THROTTLE_MS) return;
    writeOwner(taskDir, sessionId);
  } catch {
    // A heartbeat never blocks a call.
  }
}

// Binds a session to a task: the state file `stage.mjs start` and `resume` write.
export function bindSession(root, sessionId, taskDir) {
  writeJson(statePath(root, sessionId), { session_id: sessionId, task_dir: taskDir, started: new Date().toISOString() });
}

export function decisionPath(root, sessionId) {
  return path.join(stateDir(root), `${safeId(sessionId)}.decision.json`);
}

// The last guard deny/ask of a session, or null (missing or corrupt).
export function readDecision(root, sessionId) {
  try {
    const d = JSON.parse(readFileSync(decisionPath(root, sessionId), 'utf8'));
    return isObj(d) ? d : null;
  } catch {
    return null;
  }
}

// The current git branch, or '' when this isn't a git repo, has no commits yet, or git fails.
export function currentBranch(root) {
  try {
    return execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch {
    return '';
  }
}

// ---------- code fingerprint ----------

// The git tree id of the working tree (uncommitted and untracked files included, ignored files left out), computed
// with a temporary index so the real index is never touched. After a commit of exactly this code,
// `git rev-parse HEAD^{tree}` gives the same id. Returns null when this isn't a git repo or git fails.
export function fingerprint(root) {
  let dir = null;
  try {
    dir = mkdtempSync(path.join(os.tmpdir(), 'shipline-idx-'));
    const tmpIndex = path.join(dir, 'index');
    const opts = { cwd: root, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 };
    // Start from a copy of the real index: its stat cache lets `git add -A` rehash only the files that
    // changed, instead of every file in the repo. The real index itself is never written.
    try {
      const real = path.resolve(root, execFileSync('git', ['rev-parse', '--git-path', 'index'], opts).toString().trim());
      if (existsSync(real)) {
        copyFileSync(real, tmpIndex);
        // Keep the real index's mtime on the copy. Git re-reads "racily clean" entries (a file whose mtime is not
        // older than the index) instead of trusting their stat cache; a copy with a fresh mtime would make git trust
        // them and miss a same-size edit made in the same second as the last index write.
        const st = statSync(real);
        utimesSync(tmpIndex, st.atime, st.mtime);
      }
    } catch {
      // No real index (fresh repo): start empty; the result is the same tree.
    }
    const env = { ...process.env, GIT_INDEX_FILE: tmpIndex };
    const run = (args) => execFileSync('git', args, { ...opts, env }).toString().trim();
    run(['add', '-A', '--', ':/']);
    const id = run(['write-tree']);
    return /^[0-9a-f]{40,64}$/.test(id) ? id : null;
  } catch {
    return null;
  } finally {
    if (dir) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // A leftover temp folder is harmless.
      }
    }
  }
}

// ---------- markdown sections ----------

const normHeading = (t) => String(t).trim().replace(/\s*:+\s*$/, '').trim().toLowerCase();

// Markdown headings outside fenced code blocks: [{ line, level, title }].
function headingsOf(lines) {
  const out = [];
  let fence = null;
  lines.forEach((l, i) => {
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(l);
    if (f) {
      if (!fence) fence = f[1][0];
      else if (f[1][0] === fence) fence = null;
      return;
    }
    if (fence) return;
    const m = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/.exec(l);
    if (m) out.push({ line: i, level: m[1].length, title: m[2] });
  });
  return out;
}

// The first heading that matches (case-insensitive, trailing ":" ignored) and the text under it, up to the next
// heading of the same or a higher level. -> { found, text }
export function findSection(markdown, heading) {
  const lines = String(markdown).split(/\r?\n/);
  const heads = headingsOf(lines);
  const want = normHeading(heading);
  const idx = heads.findIndex((h) => normHeading(h.title) === want);
  if (idx < 0) return { found: false, text: '' };
  const end = heads.slice(idx + 1).find((h) => h.level <= heads[idx].level);
  return { found: true, text: lines.slice(heads[idx].line + 1, end ? end.line : lines.length).join('\n').trim() };
}

// Like findSection, but only a level-2 heading (`## Name`) counts: a custom step's section of rules.md. The text runs to the next
// heading of level 2 or higher (so `###` headings stay inside it).
export function findLevel2Section(markdown, heading) {
  const lines = String(markdown).split(/\r?\n/);
  const heads = headingsOf(lines);
  const want = normHeading(heading);
  const idx = heads.findIndex((h) => h.level === 2 && normHeading(h.title) === want);
  if (idx < 0) return { found: false, text: '' };
  const end = heads.slice(idx + 1).find((h) => h.level <= 2);
  return { found: true, text: lines.slice(heads[idx].line + 1, end ? end.line : lines.length).join('\n').trim() };
}

// ---------- guardrails: command parsing ----------
// parseCommand(text) turns a Bash command into simple commands the guard can match on, so `git -c x commit`,
// `cd sub && git commit` and `FOO=1 sudo git commit` are all seen as a commit. Best effort, never throws:
// variables are not expanded, and aliases, shell functions and `eval` are not followed.

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);
const RESERVED = new Set(['{', '}', '!', 'if', 'then', 'else', 'elif', 'fi', 'do', 'done', 'while', 'until']);
const ASSIGN_RE = /^[A-Za-z_][A-Za-z0-9_]*=/;
// A word that starts with a command substitution of a download: $(curl ...) or `wget ...`.
const NET_SUBST = /^\s*(?:\$\(|`)\s*(?:curl|wget)\b/;

const baseName = (w) => path.posix.basename(String(w).replace(/\\/g, '/')).replace(/\.(exe|cmd|bat)$/i, '');

// Splits text into { t: 'w', v } words, { t: 'sep', pipe } separators and { t: 'redir', v } redirections.
// Throws on an unterminated quote (parseCommand catches it).
function tokenize(text) {
  const toks = [];
  const heredocs = [];
  const n = text.length;
  let cur = '';
  let has = false;
  let i = 0;
  const flush = () => {
    if (has) toks.push({ t: 'w', v: cur });
    cur = '';
    has = false;
  };
  const dropFd = () => {
    if (has && /^\d+$/.test(cur)) {
      cur = '';
      has = false;
    } else flush();
  };
  const sep = (pipe = false) => {
    flush();
    toks.push({ t: 'sep', pipe });
  };
  while (i < n) {
    const c = text[i];
    if (c === "'") {
      const j = text.indexOf("'", i + 1);
      if (j < 0) throw new Error('unterminated quote');
      cur += text.slice(i + 1, j);
      has = true;
      i = j + 1;
    } else if (c === '"') {
      i++;
      for (;;) {
        if (i >= n) throw new Error('unterminated quote');
        const d = text[i];
        if (d === '"') {
          i++;
          break;
        }
        if (d === '\\' && i + 1 < n && '"\\$`\n'.includes(text[i + 1])) {
          if (text[i + 1] !== '\n') cur += text[i + 1];
          i += 2;
          continue;
        }
        cur += d;
        i++;
      }
      has = true;
    } else if (c === '\\') {
      if (i + 1 < n && text[i + 1] !== '\n') {
        cur += text[i + 1];
        has = true;
      }
      i += 2;
    } else if (c === '#' && !has) {
      while (i < n && text[i] !== '\n') i++;
    } else if (c === ' ' || c === '\t' || c === '\r') {
      flush();
      i++;
    } else if (c === '\n') {
      sep();
      i++;
      for (const delim of heredocs.splice(0)) {
        for (;;) {
          if (i >= n) break;
          const eol = text.indexOf('\n', i);
          const line = text.slice(i, eol < 0 ? n : eol);
          i = eol < 0 ? n : eol + 1;
          if (line.trim() === delim) break;
        }
      }
    } else if (c === ';' || c === '(' || c === ')' || c === '`') {
      sep();
      i++;
    } else if (c === '&') {
      if (text[i + 1] === '>') {
        flush();
        i += text[i + 2] === '>' ? 3 : 2;
        toks.push({ t: 'redir', v: '>' });
      } else {
        sep();
        i += text[i + 1] === '&' ? 2 : 1;
      }
    } else if (c === '|') {
      const dbl = text[i + 1] === '|';
      sep(!dbl);
      i += dbl || text[i + 1] === '&' ? 2 : 1;
    } else if (c === '>') {
      dropFd();
      let op = '>';
      i++;
      if (text[i] === '>') {
        op = '>>';
        i++;
      } else if (text[i] === '|') i++;
      if (text[i] === '&') {
        i++; // `2>&1`: a descriptor copy, not a file
        while (i < n && /[0-9-]/.test(text[i])) i++;
        continue;
      }
      toks.push({ t: 'redir', v: op });
    } else if (c === '<') {
      dropFd();
      if (text[i + 1] === '<' && text[i + 2] === '<') {
        i += 3;
        toks.push({ t: 'redir', v: '<<<' });
      } else if (text[i + 1] === '<') {
        i += 2;
        if (text[i] === '-') i++;
        while (i < n && (text[i] === ' ' || text[i] === '\t')) i++;
        let delim = '';
        if (text[i] === "'" || text[i] === '"') {
          const q = text[i];
          const j = text.indexOf(q, i + 1);
          if (j < 0) throw new Error('unterminated quote');
          delim = text.slice(i + 1, j);
          i = j + 1;
        } else {
          while (i < n && !/[\s;&|<>()`]/.test(text[i])) delim += text[i++];
        }
        if (delim) heredocs.push(delim);
      } else if (text[i + 1] === '(') {
        i++; // process substitution: marked, and the `(` becomes a separator
        toks.push({ t: 'psub' });
      } else {
        i++;
        toks.push({ t: 'redir', v: '<' });
      }
    } else {
      cur += c;
      has = true;
      i++;
    }
  }
  flush();
  return toks;
}

// Looks through wrappers: reserved words, VAR=value, env, sudo, command, nohup, time, exec, nice, and sh -c '<text>'.
// -> { argv, inner } where inner is the text after `sh -c` (or null).
function unwrap(argv) {
  const a = argv.slice();
  let sawEnv = false;
  for (let guard = 0; guard < 30 && a.length; guard++) {
    const w = a[0];
    const b = baseName(w);
    if (RESERVED.has(w) || ASSIGN_RE.test(w)) {
      a.shift();
    } else if (b === 'env') {
      a.shift();
      sawEnv = true;
      while (a.length) {
        if (['-u', '-C', '-S', '--unset', '--chdir'].includes(a[0])) a.splice(0, 2);
        else if (a[0] === '--') {
          a.shift();
          break;
        } else if (a[0].startsWith('-') || ASSIGN_RE.test(a[0])) a.shift();
        else break;
      }
    } else if (b === 'sudo' || b === 'doas') {
      a.shift();
      while (a.length) {
        if (['-u', '-g', '-h', '-p', '-C', '-D', '-R', '-T', '-U'].includes(a[0])) a.splice(0, 2);
        else if (a[0] === '--') {
          a.shift();
          break;
        } else if (a[0].startsWith('-')) a.shift();
        else break;
      }
    } else if (b === 'command' || b === 'builtin') {
      a.shift();
      if (a[0] === '-v' || a[0] === '-V') return { argv: [], inner: null }; // a lookup, not a run
      while (a.length && a[0].startsWith('-')) a.shift();
    } else if (b === 'nohup' || b === 'exec' || b === 'time' || b === 'setsid') {
      a.shift();
      while (a.length && a[0].startsWith('-')) a.shift();
    } else if (b === 'nice') {
      a.shift();
      if (a[0] === '-n') a.splice(0, 2);
      else if (a.length && a[0].startsWith('-')) a.shift();
    } else if (SHELLS.has(b)) {
      for (let k = 1; k < a.length; k++) {
        if (/^-[a-zA-Z]*c[a-zA-Z]*$/.test(a[k])) return typeof a[k + 1] === 'string' ? { argv: a, inner: a[k + 1] } : { argv: a, inner: null };
        if (a[k] === '-o' || a[k] === '+o') k++;
        else if (!/^[-+]/.test(a[k])) break;
      }
      return { argv: a, inner: null };
    } else break;
  }
  if (!a.length && sawEnv) return { argv: ['env'], inner: null };
  return { argv: a, inner: null };
}

function normGit(part) {
  const a = part.argv;
  let i = 1;
  while (i < a.length) {
    const w = a[i];
    if (['-c', '-C', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env', '--exec-path'].includes(w)) i += 2;
    else if (w.startsWith('-')) i += 1;
    else break;
  }
  part.sub = a[i] || '';
  part.args = a.slice(i + 1);
}

function composeCd(prev, x) {
  if (!prev || x.startsWith('/') || x === '~' || x.startsWith('~/') || /^[A-Za-z]:[\\/]/.test(x)) return x;
  return path.posix.join(prev, x);
}

function makeParts(argv, redirects, pipedFrom, depth, cd) {
  const u = unwrap(argv);
  if (u.inner !== null && depth < 1) {
    const inner = parseInner(u.inner, depth + 1, cd);
    if (inner.length) {
      if (!inner[0].pipedFrom) inner[0].pipedFrom = pipedFrom;
      inner[inner.length - 1].redirects.push(...redirects);
      // `sh -c "$(curl ...)"` runs what it downloads: keep the shell as a part of its own for pipe_to_shell.
      if (NET_SUBST.test(u.inner)) return [{ argv: u.argv, tool: baseName(u.argv[0]), args: u.argv.slice(1), redirects: [], pipedFrom, cd, netSubst: true }, ...inner];
      return inner;
    }
  }
  const a = u.argv;
  if (!a.length) return redirects.length ? [{ argv: [], tool: '', args: [], redirects, pipedFrom, cd }] : [];
  const part = { argv: a, tool: baseName(a[0]), args: a.slice(1), redirects, pipedFrom, cd };
  if (part.tool === 'git') normGit(part);
  return [part];
}

function parseInner(text, depth, cd0) {
  const toks = tokenize(text);
  const parts = [];
  let argv = [];
  let redirects = [];
  let pending = null;
  let piped = null;
  let cd = cd0;
  let afterPsub = false; // the last token was `<(`
  let psubShell = null; // the part that has a `<(...)` argument whose first command comes next
  const finish = (pipe) => {
    const made = argv.length || redirects.length ? makeParts(argv, redirects, piped, depth, cd) : [];
    if (afterPsub) {
      psubShell = made.length ? made[made.length - 1] : null;
      afterPsub = false;
    } else if (psubShell && made.length) {
      psubShell.psubFrom = made[0];
      psubShell = null;
    }
    if (piped && made.length) piped.pipedTo = made[0];
    for (const p of made) {
      if (p.tool === 'cd' && p.args[0] && !p.args[0].startsWith('-')) cd = composeCd(cd, p.args[0]);
      parts.push(p);
    }
    piped = pipe && made.length ? made[made.length - 1] : null;
    argv = [];
    redirects = [];
    pending = null;
  };
  for (const tk of toks) {
    if (tk.t === 'sep') finish(tk.pipe);
    else if (tk.t === 'psub') afterPsub = true;
    else if (tk.t === 'redir') pending = tk.v;
    else if (pending) {
      if (pending !== '<<<') redirects.push({ op: pending, target: tk.v });
      pending = null;
    } else argv.push(tk.v);
  }
  finish(false);
  return parts;
}

// -> an array of { argv, tool, args, sub? (git), redirects: [{ op: '>' | '>>' | '<', target }], pipedFrom, cd }.
// On text it can't read (an unterminated quote) it parses again with the quote characters removed and sets
// `fallback: true` on the array. It never throws.
export function parseCommand(text) {
  const s = String(text === undefined || text === null ? '' : text);
  try {
    return parseInner(s, 0, null);
  } catch {
    try {
      const parts = parseInner(s.replace(/['"]/g, ''), 0, null);
      parts.fallback = true;
      return parts;
    } catch {
      const parts = [];
      parts.fallback = true;
      return parts;
    }
  }
}

// ---------- guardrails: matching ----------

// Words that aren't options (and aren't the values of the options named in valueOpts).
function positionals(args, valueOpts = []) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') {
      out.push(...args.slice(i + 1));
      break;
    }
    if (a.startsWith('-') && a.length > 1) {
      if (valueOpts.includes(a)) i++;
      continue;
    }
    out.push(a);
  }
  return out;
}

const homeOf = () => os.homedir();

function expandHome(t) {
  let x = String(t).replace(/^\$\{?HOME\}?(?=[\\/]|$)/, homeOf());
  if (x === '~' || x.startsWith('~/')) x = path.join(homeOf(), x.slice(1));
  return x;
}

// The absolute path of `target` as written in a command or tool call: against the `cd` in effect for the part,
// else the hook's cwd, else the repo root.
export function resolveTarget(ctx, part, target) {
  const cwd = ctx.cwd || ctx.root;
  const base = part && part.cd ? path.resolve(cwd, expandHome(part.cd)) : cwd;
  return path.resolve(base, expandHome(target));
}

// The path relative to the repo root with forward slashes, or null when it is outside the repo.
export function repoRelative(root, abs) {
  const rel = path.relative(root, abs);
  if (rel === '') return '.';
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).join('/');
}

// Credential files, matched without regard to case: .env, .envrc, keys, certificate bundles, ssh/aws/docker/gcloud/kube
// config, and the token files .netrc, .git-credentials, .pgpass, .npmrc, .pypirc and credentials.json. A name ending in
// .example, .sample, .template or .dist is a sample, never a credential. An argument inside ~/.ssh, ~/.aws or ~/.docker,
// or the folder itself, counts.
// credentialTier: 'deny' for a credential path, 'ask' for a `.env.<name>` file that is probably not a real secret
// (not local, prod or production), null for anything else.
const SAMPLE_SUFFIX = /\.(example|sample|template|dist)$/;
export function credentialTier(file, ctx, part) {
  if (typeof file !== 'string' || !file) return null;
  const abs = resolveTarget(ctx, part || null, file).replace(/\\/g, '/').toLowerCase();
  const name = path.posix.basename(abs);
  if (!SAMPLE_SUFFIX.test(name)) {
    if (/^\.env(\..+)?$/.test(name)) return name === '.env' || /local|prod/.test(name.slice(5)) ? 'deny' : 'ask';
    if (/\.(pem|key)$/.test(name) || /^id_(rsa|ed25519)/.test(name)) return /\.pub$/.test(name) ? null : 'deny';
    if (/\.(p12|pfx)$/.test(name)) return 'deny';
    if (['.envrc', '.netrc', '.git-credentials', '.pgpass', '.npmrc', '.pypirc', 'credentials.json'].includes(name)) return 'deny';
    if (abs.endsWith('/.docker/config.json')) return 'deny';
  }
  const home = homeOf().replace(/\\/g, '/').replace(/\/$/, '').toLowerCase();
  const inHome = (sub) => abs === `${home}/${sub}` || abs.startsWith(`${home}/${sub}/`);
  return inHome('.ssh') || inHome('.aws') || inHome('.docker') || inHome('.config/gcloud') || abs === `${home}/.kube/config` ? 'deny' : null;
}

export function isCredentialPath(file, ctx, part) {
  return credentialTier(file, ctx, part) !== null;
}

// Does a glob (a Grep tool's `glob`) match a credential file name, in the folder it names or any below it?
const CREDENTIAL_SAMPLES = ['.env', '.env.local', '.env.production', 'id_rsa', 'id_ed25519', 'key.pem', 'server.key', 'cert.p12', 'cert.pfx', '.envrc', '.netrc', '.git-credentials', '.pgpass', '.npmrc', '.pypirc', 'credentials.json', '.docker/config.json'];
export function globMatchesCredential(glob) {
  if (typeof glob !== 'string' || !glob) return false;
  return CREDENTIAL_SAMPLES.some((name) => ['', 'a/', 'a/b/'].some((prefix) => globMatches(glob, prefix + name)));
}

// Does a Grep glob itself name a credential pattern (`.env*`, `*.pem`, `*credentials*`, `id_rsa*`, ...)? True when the
// glob text contains a name stem of CREDENTIAL_SAMPLES (or its extension). A broad wildcard such as `**/*` does not.
const CREDENTIAL_STEMS = (() => {
  const stems = new Set(CREDENTIAL_SAMPLES.map((n) => n.toLowerCase()));
  for (const n of CREDENTIAL_SAMPLES) {
    const m = /(\.(?:pem|key|p12|pfx))$/.exec(n);
    if (m) stems.add(m[1]);
    if (n.startsWith('credentials')) stems.add('credentials');
  }
  return [...stems];
})();
export function globNamesCredential(glob) {
  if (typeof glob !== 'string' || !glob) return false;
  const g = glob.toLowerCase();
  if (SAMPLE_SUFFIX.test(g)) return false;
  return CREDENTIAL_STEMS.some((stem) => g.includes(stem));
}

const globCache = new Map();
export function globMatches(glob, rel) {
  let re = globCache.get(glob);
  if (!re) {
    re = new RegExp(globToRegExp(String(glob)).source, 'i'); // paths match without regard to case
    globCache.set(glob, re);
  }
  return re.test(rel);
}

// ---- default branch ----

const DEFAULT_BRANCH_TTL_MS = 10 * 60 * 1000;

function gitOut(root, args) {
  try {
    return execFileSync('git', args, { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch {
    return '';
  }
}

// The repo's default branch names: [name] when found (origin/HEAD, else main, else master), else ['main', 'master'].
// A found name is cached in <store>/state/default-branch.json for 10 minutes; a cache that can't be read or
// written is ignored and git is asked directly.
export function defaultBranches(root) {
  let file = null;
  try {
    file = path.join(stateDir(root), 'default-branch.json');
    const c = JSON.parse(readFileSync(file, 'utf8'));
    if (c && typeof c.branch === 'string' && c.branch && Date.now() - Date.parse(c.checked_at) < DEFAULT_BRANCH_TTL_MS) return [c.branch];
  } catch {
    // No usable cache.
  }
  let branch = gitOut(root, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']).replace(/^origin\//, '');
  if (!branch) {
    for (const b of ['main', 'master']) {
      if (gitOut(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${b}`])) {
        branch = b;
        break;
      }
    }
  }
  if (!branch) return ['main', 'master'];
  if (file) {
    try {
      writeJson(file, { branch, checked_at: new Date().toISOString() });
    } catch {
      // Not cached; git is asked again next time.
    }
  }
  return [branch];
}

// True when the git dir of `dir` holds a marker of an unfinished merge, cherry-pick, revert, rebase or am.
function gitOpInProgress(dir) {
  const gd = gitOut(dir, ['rev-parse', '--git-dir']);
  if (!gd) return false;
  const base = path.resolve(dir, gd);
  return ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply'].some((n) => existsSync(path.join(base, n)));
}

// The context the matchers share. Git is only asked (and package.json only read) when a command needs it.
export function makeMatchCtx(root, cwd, cfg) {
  let branches = null;
  let branch = null;
  let inProgress = null;
  const pkgs = new Map();
  const deps = new Map();
  const bins = new Map();
  const ctx = {
    root,
    cwd: cwd || root,
    cfg: cfg || {},
    defaultBranches() {
      if (!branches) branches = defaultBranches(root);
      return branches;
    },
    branch() {
      if (branch === null) branch = currentBranch(root);
      return branch;
    },
    // Is a conflicted merge, cherry-pick, revert, rebase or am in progress? The markers live in this worktree's git dir.
    opInProgress() {
      if (inProgress === null) inProgress = gitOpInProgress(cwd || root);
      return inProgress;
    },
    // The body of package.json script `name`, from the nearest package.json at or above the part's folder.
    scriptBody(part, name) {
      let dir = resolveTarget(ctx, part, '.');
      if (repoRelative(root, dir) === null) dir = root;
      for (;;) {
        const file = path.join(dir, 'package.json');
        if (!pkgs.has(file)) {
          let scripts = null;
          if (existsSync(file)) {
            try {
              const j = JSON.parse(readFileSync(file, 'utf8'));
              scripts = isObj(j) && isObj(j.scripts) ? j.scripts : {};
            } catch {
              scripts = {};
            }
          }
          pkgs.set(file, scripts);
        }
        const scripts = pkgs.get(file);
        if (scripts) return typeof scripts[name] === 'string' ? scripts[name] : null;
        const up = path.dirname(dir);
        if (up === dir || dir === root) return null;
        dir = up;
      }
    },
    // Is the node package `name` a dependency (dependencies, devDependencies or optionalDependencies) of a package.json
    // from `dir` up to the repo root, or does one of those folders have node_modules/.bin/<its bin name>? Cached.
    isListedNodePackage(dir, name) {
      const bare = String(name).replace(/^@[^/]+\//, '');
      let d = path.resolve(dir || root);
      if (repoRelative(root, d) === null) d = root;
      for (;;) {
        const file = path.join(d, 'package.json');
        if (!deps.has(file)) {
          const set = new Set();
          if (existsSync(file)) {
            try {
              const j = JSON.parse(readFileSync(file, 'utf8'));
              if (isObj(j)) for (const k of ['dependencies', 'devDependencies', 'optionalDependencies']) if (isObj(j[k])) for (const n of Object.keys(j[k])) set.add(n);
            } catch {
              // An unreadable package.json lists nothing.
            }
          }
          deps.set(file, set);
        }
        if (deps.get(file).has(name)) return true;
        const bin = path.join(d, 'node_modules', '.bin', bare);
        if (!bins.has(bin)) bins.set(bin, existsSync(bin));
        if (bins.get(bin)) return true;
        const up = path.dirname(d);
        if (up === d || d === root) return false;
        d = up;
      }
    },
  };
  return ctx;
}

// ---- tools behind other tools: npx prisma ..., pnpm exec, bundle exec rails ..., python -m alembic,
// uv run / poetry run / pipenv run / hatch run / pdm run / rye run ... ----

const PY_RUNNERS = new Set(['uv', 'poetry', 'pipenv', 'hatch', 'pdm', 'rye']);
// Options of `<runner> run` that take a value (so the value isn't read as the tool).
const PY_RUN_VALUE_OPTS = new Set(['--with', '--with-requirements', '--with-editable', '--python', '-p', '--env-file', '--project', '--directory', '--extra', '--group', '--package', '--index', '--index-url', '-C', '--config', '-e', '--env']);

function effective(p) {
  let tool = p.tool;
  let args = p.args;
  for (let k = 0; k < 3; k++) {
    if (tool === 'npx' || tool === 'bunx') {
      let i = 0;
      while (i < args.length && args[i].startsWith('-')) i += args[i] === '-p' || args[i] === '--package' ? 2 : 1;
      if (i >= args.length) break;
      tool = baseName(args[i]);
      args = args.slice(i + 1);
    } else if ((tool === 'pnpm' || tool === 'yarn') && (args[0] === 'dlx' || (tool === 'pnpm' && args[0] === 'exec'))) {
      if (!args[1]) break;
      tool = baseName(args[1]);
      args = args.slice(2);
    } else if (tool === 'bundle' && args[0] === 'exec' && args[1]) {
      tool = baseName(args[1]);
      args = args.slice(2);
    } else if (/^python[\d.]*$/.test(tool) && args[0] === '-m' && args[1]) {
      tool = baseName(args[1]);
      args = args.slice(2);
    } else if (PY_RUNNERS.has(tool) && args[0] === 'run') {
      let i = 1;
      while (i < args.length && args[i].startsWith('-') && args[i] !== '--') i += PY_RUN_VALUE_OPTS.has(args[i]) ? 2 : 1;
      if (args[i] === '--') i++;
      if (i >= args.length) break;
      tool = baseName(args[i]);
      args = args.slice(i + 1);
    } else if ((tool === 'npm' && args[0] === 'exec') || (tool === 'yarn' && args[0] === 'exec') || (tool === 'bun' && args[0] === 'x')) {
      let i = 1;
      while (i < args.length && args[i].startsWith('-') && args[i] !== '--') i += args[i] === '-p' || args[i] === '--package' ? 2 : 1;
      if (args[i] === '--') i++;
      if (i >= args.length) break;
      tool = baseName(args[i]);
      args = args.slice(i + 1);
    } else break;
  }
  return { tool, args };
}

const VALUE_OPTS = ['-n', '--namespace', '--context', '--kube-context', '--kubeconfig', '-s', '--server', '--cluster', '--user', '-C', '--region', '--profile', '--project', '-a', '--app', '-r', '--remote', '-path', '-database', '-source'];

function deployPattern(e) {
  const { tool, args } = e;
  const pos = positionals(args, VALUE_OPTS);
  switch (tool) {
    case 'kubectl':
      return ['apply', 'create', 'delete', 'rollout'].includes(pos[0]);
    case 'helm':
      return ['install', 'upgrade', 'uninstall'].includes(pos[0]);
    case 'terraform':
      return ['apply', 'destroy'].includes(pos[0]);
    case 'pulumi':
      return ['up', 'destroy'].includes(pos[0]);
    case 'vercel':
      return (args.includes('--prod') || args.includes('--production')) && (pos.length === 0 || pos[0] === 'deploy' || /[\\/.]/.test(pos[0]));
    case 'netlify':
      return pos[0] === 'deploy' && args.some((a) => a === '--prod' || a === '--prod-if-unlocked' || a === '-p');
    case 'fly':
    case 'flyctl':
    case 'serverless':
    case 'sls':
    case 'cdk':
      return pos[0] === 'deploy';
    case 'heroku':
      return /^releases:/.test(pos[0] || '') || pos[0] === 'container:release';
    case 'gcloud':
      return pos.includes('deploy');
    case 'aws':
      return pos.slice(0, 3).includes('deploy');
    case 'wrangler':
      return pos[0] === 'deploy' || pos[0] === 'publish' || (['pages', 'versions'].includes(pos[0]) && pos[1] === 'deploy');
    case 'firebase':
    case 'eb':
    case 'sam':
      return pos[0] === 'deploy';
    case 'kamal':
      return ['deploy', 'redeploy', 'rollback', 'setup'].includes(pos[0]);
    case 'railway':
      return ['up', 'redeploy'].includes(pos[0]);
    case 'cap':
      return pos.slice(0, 2).includes('deploy');
    case 'az':
      return pos.includes('deploy') || (pos[0] === 'deployment' && pos.includes('create'));
    default:
      return false;
  }
}

function migratePattern(e) {
  const { tool, args } = e;
  const pos = positionals(args, VALUE_OPTS);
  if (/^python[\d.]*$/.test(tool)) return args[0] !== undefined && baseName(args[0]) === 'manage.py' && args[1] === 'migrate';
  if (tool === 'php') return args[0] !== undefined && baseName(args[0]) === 'artisan' && /^migrate(:|$)/.test(args[1] || '');
  switch (tool) {
    case 'artisan':
      return /^migrate(:|$)/.test(pos[0] || '');
    case 'mix':
      return /^ecto\.(migrate|rollback|reset|drop)$/.test(pos[0] || '');
    case 'dotnet':
      return pos[0] === 'ef' && pos[1] === 'database' && ['update', 'drop'].includes(pos[2]);
    case 'sqlx':
      return (pos[0] === 'migrate' && ['run', 'revert'].includes(pos[1])) || (pos[0] === 'database' && ['reset', 'drop'].includes(pos[1]));
    case 'diesel':
      return (pos[0] === 'migration' && ['run', 'revert', 'redo'].includes(pos[1])) || (pos[0] === 'database' && pos[1] === 'reset');
    case 'supabase':
      return pos[0] === 'db' && (pos[1] === 'push' || (pos[1] === 'reset' && args.includes('--linked')));
    case 'liquibase':
      return /^(update|rollback|drop-?all)/i.test(pos[0] || '');
    case 'atlas':
      return (pos[0] === 'migrate' && ['apply', 'down'].includes(pos[1])) || (pos[0] === 'schema' && pos[1] === 'apply');
    case 'dbmate':
      return ['up', 'down', 'rollback', 'migrate', 'drop'].includes(pos[0]);
    case 'prisma':
      return (pos[0] === 'migrate' && ['deploy', 'reset'].includes(pos[1])) || (pos[0] === 'db' && pos[1] === 'push');
    case 'rails':
      return /^db:(migrate|rollback|drop)/.test(pos[0] || '');
    case 'rake':
      return /^db:/.test(pos[0] || '');
    case 'alembic':
      return ['upgrade', 'downgrade'].includes(pos[0]);
    case 'manage.py':
    case 'django-admin':
      return pos[0] === 'migrate';
    case 'knex':
      return /^migrate:/.test(pos[0] || '');
    case 'sequelize':
    case 'sequelize-cli':
      return /^db:migrate/.test(pos[0] || '');
    case 'typeorm':
      return ['migration:run', 'migration:revert'].includes(pos[0]);
    case 'drizzle-kit':
      return ['push', 'migrate'].includes(pos[0]);
    case 'flyway':
      return ['migrate', 'clean'].includes(pos[0]);
    case 'goose':
      return pos.slice(0, 3).some((x) => x === 'up' || x === 'down');
    case 'migrate':
      return pos.some((x) => x === 'up' || x === 'down');
    default:
      return false;
  }
}

function extraCommand(part, list) {
  return (list || []).some((prefix) => {
    const want = String(prefix).trim().split(/\s+/);
    return want.length > 0 && want.every((w, i) => part.argv[i] === w);
  });
}

// The package script a part runs (`npm run x`, `pnpm x`, `yarn x`, `bun run x`), or null.
function scriptNameOf(p) {
  const pos = positionals(p.args, ['--prefix', '-C', '--dir', '--filter', '-F', '--workspace', '--cwd']);
  const run = pos[0] === 'run' || pos[0] === 'run-script';
  if (p.tool === 'npm') return run ? pos[1] || null : null;
  if (p.tool === 'bun') return pos[0] === 'run' ? pos[1] || null : null;
  if (p.tool === 'pnpm' || p.tool === 'yarn') return (run ? pos[1] : pos[0]) || null;
  return null;
}

const SCRIPT_NAME = { deploy: /^(deploy|release)/i, release: /^(release|publish)/i, migrate: /^(migrate|db:)/i };

// The one list of git commands that create a commit: commit, merge --commit, cherry-pick <rev>, revert <rev>, am.
// A plain `git merge <x>` is not one. The --continue/--abort/--quit/--skip forms never are. While a conflicted
// operation is in progress (merge, rebase, cherry-pick, revert, am), any `git commit` concludes it and is allowed.
const CONCLUDING = ['--continue', '--abort', '--quit', '--skip', '--resolved', '-r', '--show-current-patch'];
const COMMIT_CREATING = (p, ctx) => {
  if (p.tool !== 'git') return false;
  if (p.args.some((a) => CONCLUDING.includes(a))) return false;
  switch (p.sub) {
    case 'commit':
      return !(typeof ctx.opInProgress === 'function' && ctx.opInProgress());
    case 'merge':
      return p.args.includes('--commit');
    case 'cherry-pick':
    case 'revert':
      return !p.args.some((a) => a === '--no-commit' || a === '-n');
    case 'am':
      return true;
    default:
      return false;
  }
};

function directAction(p, action, ctx) {
  const git = p.tool === 'git';
  const pos = positionals(p.args, ['-R', '--repo']);
  switch (action) {
    case 'commit':
      if (!git) return false;
      return COMMIT_CREATING(p, ctx);
    case 'push':
      return git && p.sub === 'push';
    case 'pr':
      return (
        (p.tool === 'gh' && pos[0] === 'pr' && (pos[1] === 'create' || pos[1] === 'merge')) ||
        (p.tool === 'hub' && pos[0] === 'pull-request') ||
        (p.tool === 'glab' && pos[0] === 'mr' && pos[1] === 'create')
      );
    case 'merge':
      if (p.tool === 'gh') return pos[0] === 'pr' && pos[1] === 'merge';
      if (p.tool === 'glab') return pos[0] === 'mr' && pos[1] === 'merge';
      if (git && p.sub === 'merge') {
        if (p.args.some((a) => a === '--abort' || a === '--continue' || a === '--quit')) return false;
        return ctx.defaultBranches().includes(ctx.branch());
      }
      return false;
    case 'release': {
      if (p.tool === 'gh') return pos[0] === 'release' && pos[1] === 'create';
      if (p.tool === 'npm' || p.tool === 'pnpm') return pos[0] === 'publish';
      if (p.tool === 'yarn') return pos[0] === 'npm' && pos[1] === 'publish';
      if (p.tool === 'cargo') return pos[0] === 'publish';
      if (p.tool === 'twine') return pos[0] === 'upload';
      if (['uv', 'poetry', 'hatch', 'pdm', 'flit', 'bun'].includes(p.tool)) return pos[0] === 'publish';
      if (p.tool === 'gem') return pos[0] === 'push';
      if (p.tool === 'mvn' || p.tool === 'mvnw') return pos.includes('deploy');
      if (p.tool === 'gradle' || p.tool === 'gradlew') return pos.some((t) => /(^|:)publish/.test(t));
      if (p.tool === 'dotnet') return pos[0] === 'nuget' && pos[1] === 'push';
      if (git && p.sub === 'tag') {
        if (p.args.some((a) => a === '-d' || a === '--delete' || a === '-l' || a === '--list')) return false;
        if (p.args.some((a) => /^-[a-zA-Z]*[asu][a-zA-Z]*$/.test(a))) return true;
        return positionals(p.args, ['-m', '-F', '-u', '--message', '--file', '--local-user']).some((n) => /^v?\d+(\.\d+)+/.test(n));
      }
      return false;
    }
    case 'deploy': {
      const e = effective(p);
      return deployPattern(e) || extraCommand(p, ctx.cfg.rails_commands && ctx.cfg.rails_commands.deploy);
    }
    case 'migrate': {
      const e = effective(p);
      return migratePattern(e) || extraCommand(p, ctx.cfg.rails_commands && ctx.cfg.rails_commands.migrate);
    }
    default:
      return false;
  }
}

// Does this simple command (from parseCommand) perform the named action? A package script counts when its name
// or its body (parsed once more, one level deep) does.
export function matchAction(part, action, ctx, depth = 0) {
  if (!part || !part.tool) return false;
  if (directAction(part, action, ctx)) return true;
  if (depth >= 1) return false;
  const name = scriptNameOf(part);
  if (!name) return false;
  if (SCRIPT_NAME[action] && SCRIPT_NAME[action].test(name)) return true;
  const body = ctx.scriptBody(part, name);
  return Boolean(body) && parseCommand(body).some((p) => matchAction(p, action, ctx, depth + 1));
}


// ---- install_packages: commands that fetch packages ----

// Options that take a value, per tool family (so the value isn't read as a package name).
const NODE_OPTS = ['--prefix', '-C', '--dir', '--cwd', '--registry', '--workspace', '-w', '--filter', '-F', '--tag', '--cache', '--cache-dir', '--userconfig', '--location', '--omit', '--include', '--install-strategy', '--loglevel', '--config'];
const PIP_OPTS = ['-r', '-c', '-e', '-i', '-t', '-f', '-C', '--requirement', '--constraint', '--editable', '--index-url', '--extra-index-url', '--find-links', '--target', '--root', '--prefix', '--python', '--platform', '--abi', '--implementation', '--python-version', '--src', '--proxy', '--cert', '--cache-dir', '--no-binary', '--only-binary', '--progress-bar', '--upgrade-strategy', '--config-settings'];
const UV_OPTS = [...PIP_OPTS, '--requirements', '--constraints', '--index', '--default-index', '--group', '--extra', '--optional', '--package', '--project', '--directory', '--rev', '--branch', '--tag', '--marker', '-m', '-p'];
const PYPM_OPTS = ['--group', '-G', '--source', '--python', '-e', '--extras', '-E', '--platform', '--markers', '-r', '--categories', '--pypi-mirror', '--index', '-c'];
const CARGO_OPTS = ['--path', '--git', '--branch', '--tag', '--rev', '--registry', '-p', '--package', '--manifest-path', '--features', '-F', '--rename', '--target', '--root', '--version', '--vers', '--bin', '--example', '--index', '--profile', '-j', '--jobs'];
const GEM_OPTS = ['-v', '--version', '-i', '--install-dir', '-n', '--bindir', '--source', '-s', '--platform', '-g', '--group', '-r', '--require'];
const DOTNET_OPTS = ['-v', '--version', '-s', '--source', '-f', '--framework', '--package-directory', '-n', '--tool-path', '--add-source'];
const SYS_OPTS = ['-o', '-t', '--target-release', '--enablerepo', '--disablerepo', '--releasever', '-c', '--config', '--version', '-s', '--source', '-v'];
const RUNNER_OPTS = ['-p', '--package', '--from', '--with', '--python'];

const URL_SPEC = /^(?:git\+[a-z]+:|git:|https?:|ssh:|git@|github:|gitlab:|bitbucket:)/i;
const LOCAL_FILE = /\.(?:tgz|tar\.gz|tar|zip|whl|gem|deb|rpm|nupkg)$/i;

// A word that names a package to fetch: not a path, workspace ref or local archive. Git and HTTP URLs count.
function isPackageSpec(x) {
  const t = String(x);
  if (!t || t === '-') return false;
  if (URL_SPEC.test(t)) return true;
  if (/^[.~/\\]/.test(t) || /^[A-Za-z]:[\\/]/.test(t) || /^(?:file|workspace|link|portal):/i.test(t)) return false;
  if (LOCAL_FILE.test(t)) return false;
  if (t.includes('/')) return /^@[^/]+\/[^/]+$/.test(t) || /^[\w.-]+\/[\w.-]+$/.test(t); // @scope/name, owner/repo
  return true;
}

// `pkg@1.2.3` and `@scope/pkg@next` -> the package name.
const nodeName = (spec) => String(spec).replace(/^(@?[^@]+)@.*$/, '$1');
function optValue(args, names) {
  for (let i = 0; i < args.length; i++) {
    for (const n of names) {
      if (args[i] === n) return args[i + 1];
      if (args[i].startsWith(`${n}=`)) return args[i].slice(n.length + 1);
    }
  }
  return undefined;
}
const hasFlag = (args, ...flags) => args.some((a) => flags.includes(a));

// What a simple command fetches: { label, pkgs, extra?, unlisted?, global? } or null. Unwraps uv run, python -m, ...
function installFindings(p, ctx) {
  if (extraCommand(p, ctx.cfg.rails_commands && ctx.cfg.rails_commands.install_packages)) {
    return { label: '', pkgs: [], extra: p.argv.slice(0, 5).join(' ').slice(0, 80) };
  }
  const a = p.args;

  // One-off runners: always a package fetch.
  const oneOff = (args, label) => {
    const pkg = optValue(args, ['--package', '-p', '--from']) || positionals(args, RUNNER_OPTS)[0];
    return pkg ? { label, pkgs: [pkg], unlisted: true } : null;
  };
  if ((p.tool === 'pnpm' || p.tool === 'yarn') && a[0] === 'dlx') return oneOff(a.slice(1), p.tool);
  if (p.tool === 'uvx') return oneOff(a, 'uvx');
  if (p.tool === 'pipx' && a[0] === 'run') return oneOff(a.slice(1), 'pipx');

  // npx and friends: a prompt only when the package isn't a dependency (or its bin isn't installed).
  const runnerArgs =
    p.tool === 'npx' || p.tool === 'bunx'
      ? a
      : (p.tool === 'pnpm' || p.tool === 'npm' || p.tool === 'yarn') && a[0] === 'exec'
        ? a.slice(1)
        : p.tool === 'bun' && a[0] === 'x'
          ? a.slice(1)
          : null;
  if (runnerArgs) {
    const label = p.tool === 'bun' ? 'bun x' : a[0] === 'exec' ? `${p.tool} exec` : p.tool;
    const given = [];
    let first = null;
    for (let i = 0; i < runnerArgs.length; i++) {
      const w = runnerArgs[i];
      if (w === '--') {
        first = runnerArgs[i + 1];
        break;
      }
      if (w === '-p' || w === '--package') {
        if (runnerArgs[i + 1]) given.push(runnerArgs[i + 1]);
        i++;
      } else if (w.startsWith('--package=')) given.push(w.slice('--package='.length));
      else if (!w.startsWith('-')) {
        first = w;
        break;
      }
    }
    const dir = resolveTarget(ctx, p, '.');
    const unlisted = (given.length ? given : first ? [first] : []).filter((n) => isPackageSpec(n) && !ctx.isListedNodePackage(dir, nodeName(n)));
    return unlisted.length ? { label, pkgs: unlisted, unlisted: true } : null;
  }

  const { tool, args } = effective(p);
  const global = hasFlag(args, '-g', '--global') || optValue(args, ['--location']) === 'global';
  const found = (label, list, isGlobal = false, filter = isPackageSpec) => {
    const pkgs = list.filter(filter);
    return pkgs.length ? { label, pkgs, global: isGlobal } : null;
  };
  const withOpts = (opts) => {
    const pos = positionals(args, opts);
    return { sub: pos[0], rest: pos.slice(1) };
  };
  let m;
  switch (tool) {
    case 'npm':
    case 'pnpm':
    case 'bun':
      m = withOpts(NODE_OPTS);
      return (tool === 'npm' ? ['install', 'i', 'add'] : ['add', 'install', 'i', 'a']).includes(m.sub) ? found(tool, m.rest, global) : null;
    case 'yarn':
      m = withOpts(NODE_OPTS);
      if (m.sub === 'global' && m.rest[0] === 'add') return found('yarn', m.rest.slice(1), true);
      return m.sub === 'add' ? found('yarn', m.rest, global) : null;
    case 'uv':
      m = withOpts(UV_OPTS);
      if (m.sub === 'add') return found('uv', m.rest);
      if (m.sub === 'pip' && m.rest[0] === 'install') return found('uv', m.rest.slice(1));
      return m.sub === 'tool' && m.rest[0] === 'install' ? found('uv', m.rest.slice(1), true) : null;
    case 'poetry':
    case 'pdm':
    case 'rye':
      m = withOpts(PYPM_OPTS);
      return m.sub === 'add' ? found(tool, m.rest) : null;
    case 'pipenv':
      m = withOpts(PYPM_OPTS);
      return m.sub === 'install' ? found('pipenv', m.rest) : null;
    case 'pipx':
      m = withOpts(['--python', '--pip-args', '--suffix', '-f', '--index-url']);
      return m.sub === 'install' ? found('pipx', m.rest, true) : null;
    case 'cargo':
      m = withOpts(CARGO_OPTS);
      if (m.sub === 'add') return found('cargo', m.rest);
      return m.sub === 'install' ? found('cargo', m.rest, true) : null;
    case 'go':
      m = withOpts([]);
      if (m.sub === 'get') return found('go', m.rest, false, (x) => !x.startsWith('.') && !x.startsWith('/'));
      return m.sub === 'install' ? found('go', m.rest, false, (x) => x.includes('@') && !x.startsWith('.')) : null;
    case 'gem':
      m = withOpts(GEM_OPTS);
      return m.sub === 'install' ? found('gem', m.rest) : null;
    case 'bundle':
      m = withOpts(GEM_OPTS);
      return m.sub === 'add' ? found('bundle', m.rest) : null;
    case 'composer':
      m = withOpts(['-d', '--working-dir']);
      if (m.sub === 'global' && m.rest[0] === 'require') return found('composer', m.rest.slice(1), true);
      return m.sub === 'require' ? found('composer', m.rest) : null;
    case 'dotnet': {
      m = withOpts(DOTNET_OPTS);
      if (m.sub === 'add') {
        const i = m.rest.indexOf('package');
        return i >= 0 ? found('dotnet', m.rest.slice(i + 1, i + 2)) : null;
      }
      return m.sub === 'tool' && m.rest[0] === 'install' ? found('dotnet', m.rest.slice(1), true) : null;
    }
    case 'brew':
    case 'apt':
    case 'apt-get':
    case 'dnf':
    case 'yum':
    case 'choco':
      m = withOpts(SYS_OPTS);
      return m.sub === 'install' ? found(tool === 'apt-get' ? 'apt' : tool, m.rest, true) : null;
    case 'winget': {
      m = withOpts(['--id', '--name', '-q', '--version', '-v', '--source', '-s', '--scope', '--location', '-l', '--override', '--locale']);
      if (m.sub !== 'install') return null;
      const id = optValue(args, ['--id', '--name', '-q']);
      return found('winget', id ? [id] : m.rest, true);
    }
    default:
      break;
  }
  if (/^pip[\d.]*$/.test(tool)) {
    m = withOpts(PIP_OPTS);
    return m.sub === 'install' ? found('pip', m.rest) : null;
  }
  return null;
}

// The prompt text for what one or more commands fetch (findings from installFindings), with no closing period:
// railReason adds the hint that follows.
export function installWhat(findings) {
  const list = findings.filter(Boolean);
  if (!list.length) return null;
  // Grouped by tool, in order of first appearance: "a, b (npm), c (pip)".
  const fmt = (fs) => {
    const byLabel = new Map();
    for (const f of fs) {
      const pkgs = byLabel.get(f.label) || new Set();
      for (const p of f.pkgs) pkgs.add(p);
      byLabel.set(f.label, pkgs);
    }
    return [...byLabel].map(([label, pkgs]) => `${[...pkgs].join(', ')} (${label})`).join(', ');
  };
  const bits = [];
  for (const f of list.filter((x) => x.extra)) bits.push(`Runs \`${f.extra}\`, listed as an install command in config.yml`);
  const fetched = list.filter((x) => !x.extra);
  const runs = fetched.filter((f) => f.unlisted);
  const adds = fetched.filter((f) => !f.unlisted);
  if (runs.length) bits.push(`Runs a package that isn't a dependency of this repo: ${fmt(runs)}`);
  if (adds.length) bits.push(`Installs packages${adds.every((f) => f.global) ? ' globally' : ''}: ${fmt(adds)}`);
  return bits.join('. ');
}

// ---- rails ----

const brief = (p) => p.argv.slice(0, 5).join(' ').slice(0, 80);

// What a `git push` would do: { forced, deleting, targets: [branch names], all }, or null for any other command.
function pushInfo(p, ctx) {
  if (p.tool !== 'git' || p.sub !== 'push') return null;
  const pos = positionals(p.args, ['-o', '--push-option', '--repo', '--receive-pack', '--exec']);
  let forced = p.args.some((a) => a === '--force' || a === '-f' || a === '--force-if-includes' || /^--force-with-lease(=|$)/.test(a) || (/^-[a-zA-Z]+$/.test(a) && a.includes('f')));
  let deleting = p.args.includes('--delete') || p.args.includes('-d');
  const refspecs = pos.slice(1);
  const targets = [];
  for (const spec of refspecs) {
    let s = spec;
    if (s.startsWith('+')) {
      forced = true;
      s = s.slice(1);
    }
    if (s.startsWith(':')) deleting = true;
    let dst = s.includes(':') ? s.slice(s.lastIndexOf(':') + 1) : s;
    if (dst === 'HEAD') dst = ctx.branch();
    targets.push(dst.replace(/^refs\/heads\//, ''));
  }
  if (!refspecs.length && !p.args.includes('--tags')) {
    const b = ctx.branch();
    if (b) targets.push(b);
  }
  return { forced, deleting, targets, all: p.args.includes('--all') || p.args.includes('--mirror') };
}

const hitsDefault = (info, ctx) => info.all || info.targets.some((t) => ctx.defaultBranches().includes(t));

// Commands that name a path without printing what is in it. `cp` and `mv` are safe unless the destination prints.
// (`cd` and `tee` are here too: one only moves, the other only writes its input.)
const NON_PRINTING = new Set(['ls', 'stat', 'test', '[', 'touch', 'rm', 'mv', 'cp', 'chmod', 'chown', 'file', 'wc', 'du', 'cd', 'tee']);
const PRINTING_DESTINATIONS = new Set(['/dev/stdout', '/dev/stderr', '/dev/tty', '-']);
// git subcommands that print file contents; the rest (add, rm, mv, status, check-ignore, ...) never do.
const GIT_PRINTING = new Set(['diff', 'show', 'blame', 'annotate', 'grep', 'cat-file', 'difftool']);
const SECRET_VAR = /\$\{?(?:AWS_SECRET_ACCESS_KEY|GITHUB_TOKEN|[A-Za-z0-9_]*_(?:TOKEN|SECRET|KEY|PASSWORD))\b/;
const INTERPRETER = /^(sh|bash|zsh|dash|python[\d.]*|node|perl|ruby)$/;

// Does this simple command trip rail `rail`? -> a short description of what it does, or null. Covers the rails
// that read a command's words; read_credentials and agent_config look at paths (isCredentialPath, bashWriteTargets).
export function matchRail(part, rail, ctx) {
  const r = matchRailInner(part, rail, ctx);
  return r && typeof r === 'object' ? r.what : r;
}

// Like matchRail, but { what, ask } (ask: true when the finding is one of the softer tiers that always asks, even for a
// rail set to deny: env consumers and `.env.<name>` reads), or null.
export function matchRailTier(part, rail, ctx) {
  const r = matchRailInner(part, rail, ctx);
  return r && typeof r === 'object' ? r : r ? { what: r, ask: false } : null;
}

// Names (or grep patterns) that suggest a secret: printenv/env of anything else is fine.
const SECRETISH = /KEY|TOKEN|SECRET|PASS|PWD|CREDENTIAL|AUTH|PRIVATE|SESSION|COOKIE/i;
const GREPS = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack']);

// The patterns a grep part searches for: its -e values, else its first non-option word.
function grepPatterns(g) {
  const pats = [];
  for (let i = 0; i < g.args.length; i++) if ((g.args[i] === '-e' || g.args[i] === '--regexp') && g.args[i + 1]) pats.push(g.args[++i]);
  if (pats.length) return pats;
  const pos = positionals(g.args, ['-A', '-B', '-C', '-m', '-f']);
  return pos.length ? [pos[0]] : [];
}

// `printenv NAME...` or `env | grep NAME` / `printenv | grep NAME` for non-secret names: safe to print.
function harmlessEnvDump(part) {
  if (part.tool === 'printenv' && part.args.some((a) => !a.startsWith('-'))) {
    const names = positionals(part.args);
    return names.length > 0 && !names.some((n) => SECRETISH.test(n));
  }
  const g = part.pipedTo;
  if (g && GREPS.has(g.tool)) {
    const pats = grepPatterns(g);
    return pats.length > 0 && !pats.some((x) => SECRETISH.test(x));
  }
  return false;
}

// A credential file this command loads into the environment, or null: `source f`, `. f`, `--env-file f`, `--env-file=f`,
// `dotenv -e f`, and (from the command text) the file of `export $(cat f ...)` / `env $(cat f ...)`.
function envConsumerFile(part, ctx) {
  const cred = (f) => typeof f === 'string' && isCredentialPath(f, ctx, part);
  if (part.tool === 'source' || part.tool === '.') {
    const f = positionals(part.args)[0];
    if (cred(f)) return f;
  }
  for (let i = 0; i < part.args.length; i++) {
    const a = part.args[i];
    if (a === '--env-file' && cred(part.args[i + 1])) return part.args[i + 1];
    if (a.startsWith('--env-file=') && cred(a.slice(11))) return a.slice(11);
    if (part.tool === 'dotenv' && a === '-e' && cred(part.args[i + 1])) return part.args[i + 1];
  }
  return null;
}

// Files named by `export $(cat f)`-style substitutions in the whole command text.
function substitutedEnvFiles(text) {
  const files = new Set();
  if (typeof text !== 'string') return files;
  for (const m of text.matchAll(/\b(?:export|env|set\s+-a)\b[^;&|\n]*?(?:\$\(|`)\s*cat\s+(?:--\s+)?["']?([^\s"')`|;&]+)/g)) files.add(m[1]);
  return files;
}

function matchRailInner(part, rail, ctx) {
  if (!part || !part.tool) return null;
  switch (rail) {
    case 'force_push_default':
    case 'push_default': {
      const info = pushInfo(part, ctx);
      if (info) {
        if (!hitsDefault(info, ctx)) return null;
        if (rail === 'force_push_default') {
          if (info.deleting) return `deleting the default branch with ${brief(part)}`;
          return info.forced ? `force-pushing to the default branch with ${brief(part)}` : null;
        }
        return `pushing to the default branch with ${brief(part)}`;
      }
      if (rail === 'force_push_default' && part.tool === 'git' && part.sub === 'branch') {
        const del = part.args.includes('-D') || ((part.args.includes('-d') || part.args.includes('--delete')) && (part.args.includes('-f') || part.args.includes('--force')));
        if (del && positionals(part.args).some((b) => ctx.defaultBranches().includes(b))) return `deleting the default branch with ${brief(part)}`;
      }
      return null;
    }
    case 'pipe_to_shell': {
      // bash <(curl ...), source <(wget ...), . <(...): a download run through process substitution.
      if (part.psubFrom && /^(sh|bash|zsh|dash|ksh|source|\.)$/.test(part.tool) && /^(curl|wget)$/.test(part.psubFrom.tool)) {
        return `running a download through process substitution with ${part.tool}`;
      }
      // sh -c "$(curl ...)", eval "$(wget ...)": a download run through command substitution.
      if (part.netSubst || ((INTERPRETER.test(part.tool) || part.tool === 'eval') && part.args.some((a) => NET_SUBST.test(a)))) {
        return `running a downloaded script with ${part.tool}`;
      }
      if (!INTERPRETER.test(part.tool)) return null;
      let from = part.pipedFrom;
      let net = false;
      while (from && !net) {
        net = from.tool === 'curl' || from.tool === 'wget';
        from = from.pipedFrom;
      }
      if (!net) return null;
      const pos = positionals(part.args);
      if (pos.length && !pos.every((x) => x === '-') && !part.args.includes('-s')) return null;
      return `piping a download into ${part.tool}`;
    }
    case 'print_credentials': {
      const t = part.tool;
      const loaded = envConsumerFile(part, ctx);
      if (loaded) return { what: `loads ${loaded} into the environment`, ask: true };
      if (t === 'printenv' || (t === 'env' && part.argv.length === 1)) {
        return harmlessEnvDump(part) ? null : 'printing the environment (it may hold secrets)';
      }
      if ((t === 'echo' || t === 'printf') && part.args.some((a) => SECRET_VAR.test(a))) return `printing a secret variable with ${brief(part)}`;
      if (t === 'sed' && part.args.some((a) => a === '--in-place' || /^-[a-zA-Z]*i/.test(a))) return null; // a write: the write rules apply
      if (t === 'cp' || t === 'mv') {
        // Safe unless the destination prints (/dev/stdout, /dev/stderr, /dev/tty or -); then the sources are printed.
        if (part.args.some((a) => a === '-t' || a === '--target-directory')) return null;
        const args = positionals(part.args, ['-S', '--suffix']);
        const dest = args[args.length - 1];
        if (!PRINTING_DESTINATIONS.has(dest)) return null;
        const hit = args.slice(0, -1).find((f) => isCredentialPath(f, ctx, part));
        return hit ? `copying ${hit} to ${dest} with ${t}` : null;
      }
      if (NON_PRINTING.has(t)) return null;
      if (t === 'git' && !GIT_PRINTING.has(part.sub) && !(part.sub === 'log' && part.args.some((a) => a === '-p' || a === '--patch' || a === '-u'))) return null;
      // Every non-flag argument (and each `< file` redirection) may be a file whose contents get printed.
      let files = positionals(part.args, t === 'grep' ? ['-A', '-B', '-C', '-m', '-e', '-f'] : t === 'head' || t === 'tail' ? ['-n', '-c'] : []);
      const scriptGiven = part.args.some((a) => a === '-e' || a === '-f' || a === '--regexp' || a === '--file');
      if (/^(grep|egrep|fgrep|rg|ag|ack|awk|sed)$/.test(t) && !scriptGiven) files = files.slice(1); // the pattern or script, not a file
      if (t === 'git') files = files.map((f) => (f.includes(':') ? f.slice(f.lastIndexOf(':') + 1) : f)); // git show HEAD:.env
      const reads = part.redirects.filter((r) => r.op === '<').map((r) => r.target);
      const hit = [...files, ...reads].find((f) => isCredentialPath(f, ctx, part));
      if (!hit) return null;
      const what = `reading ${hit} with ${t === 'git' ? `git ${part.sub}` : t}`;
      if (t === 'cat' && substitutedEnvFiles(ctx.commandText).has(hit)) return { what: `loads ${hit} into the environment`, ask: true };
      return credentialTier(hit, ctx, part) === 'ask' ? { what, ask: true } : what;
    }
    case 'deploy':
      return matchAction(part, 'deploy', ctx) ? `running a deploy command (${brief(part)})` : null;
    case 'migrate':
      return matchAction(part, 'migrate', ctx) ? `running a database migration (${brief(part)})` : null;
    case 'install_packages':
      return installWhat([installFindings(part, ctx)]);
    default:
      return null;
  }
}

// What every simple command of a parsed command fetches, as one text (so a chain lists every package), or null.
export function matchInstallPackages(parts, ctx) {
  return installWhat(parts.map((p) => (p && p.tool ? installFindings(p, ctx) : null)));
}

const RAIL_HOW = {
  force_push_default: 'Push a branch and open a PR instead, or ask the developer to run it themselves.',
  push_default: 'Push a branch and open a PR instead, unless the developer wants this push.',
  pipe_to_shell: 'Download the script, read it, then run it, or ask the developer to run it.',
  print_credentials: 'Never print credentials; ask the developer for what you need.',
  read_credentials: 'Only read credential files when the developer asked for it.',
  deploy: 'Deploys are the developer\'s call; check with them first.',
  migrate: 'Migrations change real data; check with the developer first.',
  install_packages: 'Check each name is the one you meant and exists on the official registry before allowing.',
  agent_config: 'Changes to Claude Code and Shipline settings need the developer\'s approval.',
};

// The decision text for a rail: `Shipline rail <id>: <what>. <how>`.
export function railReason(id, what, level) {
  const change = `To change this rail: rails.${id}: in the Shipline app, Settings > Workflow; with the CLI, .shipline/config.yml.`;
  return level === 'deny'
    ? `Shipline rail ${id}: ${what}. ${RAIL_HOW[id]} Do not work around this. ${change}`
    : `Shipline rail ${id}: ${what}. ${RAIL_HOW[id]} ${change}`;
}

// The paths a parsed command writes: > and >> targets, tee arguments, sed -i files, and the arguments of mv, cp
// and rm. Each is repo-relative (forward slashes), or absolute when it is outside the repo.
export function bashWriteTargets(parts, ctx) {
  const out = [];
  const add = (part, t) => {
    if (typeof t !== 'string' || !t || t.startsWith('/dev/')) return;
    const abs = resolveTarget(ctx, part, t);
    const rel = repoRelative(ctx.root, abs);
    out.push(rel === null ? abs : rel);
  };
  for (const p of parts) {
    for (const r of p.redirects || []) if (r.op === '>' || r.op === '>>') add(p, r.target);
    const t = p.tool;
    if (t === 'tee') for (const f of positionals(p.args)) add(p, f);
    else if (t === 'sed' && p.args.some((a) => a === '--in-place' || /^-[a-zA-Z]*i/.test(a))) {
      const scriptGiven = p.args.some((a) => a === '-e' || a === '-f');
      const files = positionals(p.args, ['-e', '-f']);
      for (const f of scriptGiven ? files : files.slice(1)) add(p, f);
    } else if (t === 'mv' || t === 'rm') for (const f of positionals(p.args, ['-t', '--target-directory', '-S', '--suffix'])) add(p, f);
    else if (t === 'cp') {
      const ti = p.args.findIndex((a) => a === '-t' || a === '--target-directory');
      if (ti >= 0 && p.args[ti + 1]) add(p, p.args[ti + 1]);
      else {
        const files = positionals(p.args, ['-S', '--suffix']);
        if (files.length) add(p, files[files.length - 1]);
      }
    }
  }
  return out;
}

// ---------- test cases (test-cases.json, written by the QA agent, run by qa-run.mjs) ----------
// The task folder's test-cases.json holds the cases: their definitions (written by the QA agent) and their results (written
// only by qa-run.mjs). `validateTestCases` checks the shape, `renderTestCasesMd` writes the readable test-cases.md from it,
// and the server's task view reads it with the same validator. A case's steps are a closed set: nothing here is code.

export const CASE_TYPES = ['ui', 'api', 'cli', 'unit'];
export const CASE_STATUSES = ['not-run', 'running', 'passed', 'failed'];
export const TEST_CASES_FILE = 'test-cases.json';
export const TEST_CASES_MD = 'test-cases.md';
export const MAX_CASES = 200;
export const MAX_STEPS = 50;
export const OUTPUT_KEEP = 4000;
export const COMMAND_MAX_TIMEOUT = 600;
export const COMMAND_DEFAULT_TIMEOUT = 120;
export const WAIT_MAX_MS = 10_000;
const CASE_KEYS = ['id', 'title', 'criterion', 'type', 'area', 'expected', 'run', 'status', 'reason', 'round', 'evidence'];
const TOP_KEYS = ['version', 'rounds', 'cases', 'adjusted', 'note', 'lastRun'];
const TARGET_KEYS = ['role', 'name', 'label', 'text', 'testId'];

const isStr = (v, max = 2000) => typeof v === 'string' && v.length > 0 && v.length <= max;
const isInt = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
// A path under the dev app's URL: "/", "/items?x=1". Not "//host" or a full URL.
const isAppPath = (v) => isStr(v, 500) && v.startsWith('/') && !v.startsWith('//') && !/[\s\\]/.test(v);
const isTarget = (t) => {
  if (!isObj(t)) return false;
  const keys = Object.keys(t);
  if (!keys.length || keys.some((k) => !TARGET_KEYS.includes(k))) return false;
  if ('role' in t) return keys.every((k) => k === 'role' || k === 'name') && isStr(t.role, 50) && (!('name' in t) || isStr(t.name, 500));
  return keys.length === 1 && isStr(t[keys[0]], 500);
};
const isOneLine = (v) => isStr(v, 2000) && !/[\r\n]/.test(v);
const isRegexText = (v) => isStr(v, 500);

// The closed set of steps. For each: its fields, [required, optional], and the check of each field.
const FIELD_CHECK = {
  path: isAppPath,
  target: isTarget,
  value: (v) => typeof v === 'string' && v.length <= 2000,
  key: (v) => isStr(v, 50),
  text: (v) => isStr(v, 2000),
  ms: (v) => isInt(v, 0, WAIT_MAX_MS),
  caption: (v) => isStr(v, 300),
  command: isOneLine,
  expectExit: (v) => isInt(v, 0, 255),
  expectOutput: isRegexText,
  timeout: (v) => typeof v === 'number' && v > 0 && v <= COMMAND_MAX_TIMEOUT,
};
export const STEP_SPECS = {
  goto: [['path'], []],
  click: [['target'], []],
  fill: [['target', 'value'], []],
  press: [['key'], []],
  select: [['target', 'value'], []],
  expectText: [['text'], ['target']],
  expectVisible: [['target'], []],
  expectHidden: [['target'], []],
  expectUrl: [['path'], []],
  wait: [['ms'], []],
  shot: [['caption'], []],
  command: [['command'], ['expectExit', 'expectOutput', 'timeout']],
};

// An error text for one step, or null when it is valid.
function stepError(step, type) {
  if (!isObj(step)) return 'is not an object';
  const spec = STEP_SPECS[step.step];
  if (!spec) return `has an unknown step ${JSON.stringify(step.step)} (the steps are ${Object.keys(STEP_SPECS).join(', ')})`;
  if (type === 'ui' ? step.step === 'command' : step.step !== 'command') return `is a ${step.step} step, which a ${type} case can't have`;
  const [required, optional] = spec;
  for (const k of Object.keys(step)) if (k !== 'step' && !required.includes(k) && !optional.includes(k)) return `has an unknown field "${k}" for ${step.step}`;
  for (const k of required) if (!(k in step)) return `is missing "${k}" for ${step.step}`;
  for (const k of [...required, ...optional]) if (k in step && !FIELD_CHECK[k](step[k])) return `has an invalid "${k}" for ${step.step}`;
  return null;
}

// A path in the task folder: relative, forward slashes, not leaving the folder.
function insideTaskPath(p) {
  if (!isStr(p, 500) || p.includes('\0') || p.includes('\\') || path.posix.isAbsolute(p)) return false;
  const n = path.posix.normalize(p);
  return n !== '.' && n !== '..' && !n.startsWith('../');
}

function evidenceError(ev) {
  if (!isObj(ev)) return 'is not an object';
  const allowed = { screenshot: ['kind', 'path', 'caption'], output: ['kind', 'command', 'exit', 'output'], step: ['kind', 'text', 'ok', 'error'] }[ev.kind];
  if (!allowed) return `has an unknown kind ${JSON.stringify(ev.kind)}`;
  for (const k of Object.keys(ev)) if (!allowed.includes(k)) return `has an unknown field "${k}"`;
  if (ev.kind === 'screenshot') {
    if (!insideTaskPath(ev.path)) return 'has a path that is not inside the task folder';
    if (ev.caption !== undefined && typeof ev.caption !== 'string') return 'has an invalid caption';
  } else if (ev.kind === 'output') {
    if (typeof ev.command !== 'string' || typeof ev.output !== 'string') return 'needs a command and an output';
    if (ev.exit !== null && !Number.isInteger(ev.exit)) return 'has an invalid exit';
  } else {
    if (typeof ev.text !== 'string' || typeof ev.ok !== 'boolean') return 'needs text and ok';
    if (ev.error !== undefined && typeof ev.error !== 'string') return 'has an invalid error';
  }
  return null;
}

// The runner's own record of its last run: { total, done, current, passed, failed, notRun, ended }. `ended` is null while it
// goes and "finished" at its normal end. -> the cleaned object, or null when the shape is wrong.
export function cleanLastRun(v) {
  if (!isObj(v)) return null;
  const counts = ['total', 'done', 'passed', 'failed', 'notRun'];
  if (Object.keys(v).some((k) => ![...counts, 'current', 'ended'].includes(k))) return null;
  if (!counts.every((k) => isInt(v[k], 0, 100000))) return null;
  if (v.current !== null && !(typeof v.current === 'string' && /^TC-[0-9]{1,6}$/.test(v.current))) return null;
  if (v.ended !== null && v.ended !== 'finished') return null;
  return { total: v.total, done: v.done, current: v.current, passed: v.passed, failed: v.failed, notRun: v.notRun, ended: v.ended };
}

// Checks a parsed test-cases.json. -> { ok: true, data, counts: { passed, failed, notRun } } with defaults filled in (status
// "not-run", round 0, evidence []; a screenshot whose file is missing in `taskDir` gets `missing: true`), or
// { ok: false, error } with the first problem found.
export function validateTestCases(raw, { taskDir = null } = {}) {
  const bad = (error) => ({ ok: false, error });
  if (!isObj(raw)) return bad('the file must hold one JSON object');
  for (const k of Object.keys(raw)) if (!TOP_KEYS.includes(k)) return bad(`unknown key "${k}"`);
  if (raw.version !== 1) return bad('"version" must be 1');
  if (raw.rounds !== undefined && !isInt(raw.rounds, 0, 1000)) return bad('"rounds" must be a whole number');
  if (raw.note !== undefined && typeof raw.note !== 'string') return bad('"note" must be text');
  const lastRun = raw.lastRun === undefined ? null : cleanLastRun(raw.lastRun);
  if (raw.lastRun !== undefined && !lastRun) return bad('"lastRun" must be { total, done, current, passed, failed, notRun, ended }');
  if (!Array.isArray(raw.cases)) return bad('"cases" must be a list');
  if (raw.cases.length > MAX_CASES) return bad(`at most ${MAX_CASES} cases`);
  const adjusted = raw.adjusted === undefined ? [] : raw.adjusted;
  if (!Array.isArray(adjusted)) return bad('"adjusted" must be a list');
  for (const [i, a] of adjusted.entries()) {
    if (!isObj(a) || Object.keys(a).some((k) => !['id', 'field', 'from', 'to'].includes(k)) || !['id', 'field', 'from', 'to'].every((k) => typeof a[k] === 'string')) return bad(`adjusted[${i}] must be { id, field, from, to } as text`);
  }
  const ids = new Set();
  const cases = [];
  for (const [i, c] of raw.cases.entries()) {
    const at = `cases[${i}]`;
    if (!isObj(c)) return bad(`${at} is not an object`);
    for (const k of Object.keys(c)) if (!CASE_KEYS.includes(k)) return bad(`${at} has an unknown key "${k}"`);
    if (typeof c.id !== 'string' || !/^TC-[0-9]{1,6}$/.test(c.id)) return bad(`${at}: "id" must look like TC-1`);
    if (ids.has(c.id)) return bad(`${c.id} appears twice`);
    ids.add(c.id);
    const here = c.id;
    if (!isStr(c.title, 300)) return bad(`${here}: "title" is required`);
    if (!isStr(c.criterion, 2000)) return bad(`${here}: "criterion" is required`);
    if (!CASE_TYPES.includes(c.type)) return bad(`${here}: "type" must be one of ${CASE_TYPES.join(', ')}`);
    if (c.area !== undefined && !(Array.isArray(c.area) && c.area.length <= 50 && c.area.every((g) => isStr(g, 300)))) return bad(`${here}: "area" must be a list of repo globs`);
    if (!isStr(c.expected, 2000)) return bad(`${here}: "expected" is required`);
    if (!Array.isArray(c.run)) return bad(`${here}: "run" must be a list of steps`);
    if (c.run.length > MAX_STEPS) return bad(`${here}: at most ${MAX_STEPS} steps`);
    for (const [j, st] of c.run.entries()) {
      const e = stepError(st, c.type === 'ui' ? 'ui' : c.type);
      if (e) return bad(`${here}.run[${j}] ${e}`);
    }
    if (c.type === 'ui' && c.run.length && c.run[0].step !== 'goto') return bad(`${here}: a ui case starts with a goto step`);
    if (c.status !== undefined && !CASE_STATUSES.includes(c.status)) return bad(`${here}: "status" must be one of ${CASE_STATUSES.join(', ')}`);
    if (c.reason !== undefined && typeof c.reason !== 'string') return bad(`${here}: "reason" must be text`);
    if (c.round !== undefined && !isInt(c.round, 0, 1000)) return bad(`${here}: "round" must be a whole number`);
    if (c.evidence !== undefined && !Array.isArray(c.evidence)) return bad(`${here}: "evidence" must be a list`);
    const evidence = [];
    for (const [j, ev] of (c.evidence || []).entries()) {
      const e = evidenceError(ev);
      if (e) return bad(`${here}.evidence[${j}] ${e}`);
      if (ev.kind === 'screenshot' && taskDir && !existsSync(path.join(taskDir, ...ev.path.split('/')))) evidence.push({ ...ev, missing: true });
      else evidence.push(ev);
    }
    cases.push({ ...c, area: c.area || [], status: c.status || 'not-run', round: c.round || 0, evidence });
  }
  const counts = {
    passed: cases.filter((c) => c.status === 'passed').length,
    failed: cases.filter((c) => c.status === 'failed').length,
    notRun: cases.filter((c) => c.status === 'not-run' || c.status === 'running').length,
  };
  return { ok: true, data: { version: 1, rounds: raw.rounds || 0, note: raw.note || '', cases, adjusted, lastRun }, counts };
}

const targetText = (t) => (t.role ? `${t.role}${t.name ? ` "${t.name}"` : ''}` : t.label ? `field "${t.label}"` : t.text ? `text "${t.text}"` : `test id "${t.testId}"`);

// A step in words, for test-cases.md and the app.
export function stepText(s) {
  switch (s.step) {
    case 'goto': return `go to ${s.path}`;
    case 'click': return `click ${targetText(s.target)}`;
    case 'fill': return `type "${s.value}" into ${targetText(s.target)}`;
    case 'press': return `press ${s.key}`;
    case 'select': return `choose "${s.value}" in ${targetText(s.target)}`;
    case 'expectText': return `expect the text "${s.text}"${s.target ? ` in ${targetText(s.target)}` : ''}`;
    case 'expectVisible': return `expect ${targetText(s.target)} to be visible`;
    case 'expectHidden': return `expect ${targetText(s.target)} to be hidden`;
    case 'expectUrl': return `expect the page to be at ${s.path}`;
    case 'wait': return `wait ${s.ms} ms`;
    case 'shot': return `take a screenshot: ${s.caption}`;
    case 'command': return `run \`${s.command}\`${s.expectExit ? ` (expect exit ${s.expectExit})` : ''}${s.expectOutput ? ` (expect output ${s.expectOutput})` : ''}`;
    default: return String(s.step);
  }
}

// test-cases.md from a validated file's `data`: a summary line, then one section per case.
export function renderTestCasesMd(data) {
  const n = (st) => data.cases.filter((c) => c.status === st).length;
  const notRun = n('not-run') + n('running');
  const lines = [
    '# Test cases',
    '',
    `${data.cases.length} ${data.cases.length === 1 ? 'case' : 'cases'}: ${n('passed')} passed, ${n('failed')} failed, ${notRun} not run${data.rounds ? ` (fix round ${data.rounds})` : ''}.`,
  ];
  if (data.note) lines.push('', data.note);
  for (const c of data.cases) {
    lines.push('', `### ${c.id}: ${c.title}`, '', `- Status: ${c.status === 'running' ? 'not run' : c.status}${c.reason ? ` (${c.reason})` : ''}`, `- Type: ${c.type}`, `- Covers: ${c.criterion}`, `- Expected: ${c.expected}`);
    if (c.area.length) lines.push(`- Area: ${c.area.join(', ')}`);
    if (c.run.length) lines.push('- Steps:', ...c.run.map((s, i) => `  ${i + 1}. ${stepText(s)}`));
    for (const ev of c.evidence) {
      if (ev.kind === 'screenshot') lines.push('', ev.missing ? `Evidence missing: ${ev.path}` : `![${(ev.caption || ev.path).replace(/[\[\]]/g, '')}](${ev.path})`);
      else if (ev.kind === 'output') lines.push('', `Output of \`${ev.command}\` (exit ${ev.exit === null ? 'none' : ev.exit}):`, '', '```', ev.output.replace(/```/g, "'''"), '```');
    }
  }
  if (data.adjusted.length) {
    lines.push('', '## Adjusted after the code was written', '');
    for (const a of data.adjusted) lines.push(`- ${a.id}: ${a.field} changed from \`${a.from}\` to \`${a.to}\``);
  }
  return lines.join('\n') + '\n';
}

// The distinct command lines of every command step, sorted: what the developer approves once before the first run.
export function commandLinesOf(cases) {
  const set = new Set();
  for (const c of cases) for (const s of c.run || []) if (s && s.step === 'command' && typeof s.command === 'string') set.add(s.command.trim());
  return [...set].filter(Boolean).sort();
}

// The hash of a list of command lines (sorted, distinct, trimmed).
export function commandsHashOf(lines) {
  const list = [...new Set(lines.map((l) => String(l).trim()).filter(Boolean))].sort();
  return createHash('sha256').update(list.join('\n')).digest('hex');
}

// The file `stage.mjs cases --commands` writes when the list is too long for a question's option text, and the longest list (in
// characters) that still goes into the option text.
export const QA_COMMANDS_FILE = 'qa-commands.txt';
export const QA_COMMANDS_TEXT_MAX = 1500;

// The record `answers.qa_commands` says "Yes, run them" and the hash of the cases' commands matches, so the developer approved
// exactly these commands. -> { ok: true } or { ok: false, reason }.
// A record made by Auto mode (`via: 'auto-mode'`, with the chat's `session`) counts only in the app chat of that same session:
// pass `{ session, uiChat }` (the runner does); without them such a record is refused. A record by the developer (the card, or the
// question: no `via`) counts everywhere, for exactly that list.
export function commandsApproval(manifest, cases, { session = null, uiChat = false } = {}) {
  const a = manifest && manifest.answers && manifest.answers.qa_commands;
  const now = commandsHashOf(commandLinesOf(cases));
  const yes = a && a.answer === FIXED_QUESTIONS.qa_commands.options[0] && typeof a.commandsHash === 'string' && a.commandsHash === now;
  if (yes && a.via === 'auto-mode') {
    if (uiChat && typeof session === 'string' && session && a.session === session) return { ok: true };
    return { ok: false, reason: "These test commands were allowed by Auto mode in another chat or mode: ask again (`mcp__shipline_ui__request_test_run`)" };
  }
  if (yes) return { ok: true };
  return { ok: false, reason: "The test commands changed or weren't approved: ask again" };
}

// ---------- security rule files and stack detection ----------

export const SECURITY_STACKS = {
  nextjs: 'Next.js',
  express: 'Express',
  supabase: 'Supabase',
  firebase: 'Firebase',
  'aws-s3': 'AWS S3',
  fastapi: 'FastAPI',
  llm: 'LLM features',
  spa: 'a browser SPA',
};

function depsOf(dir) {
  const names = new Set();
  try {
    const j = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8'));
    if (isObj(j)) for (const k of ['dependencies', 'devDependencies']) if (isObj(j[k])) for (const n of Object.keys(j[k])) names.add(n);
  } catch {
    // No package.json, or an unreadable one: no dependencies.
  }
  return names;
}

function pythonText(dir) {
  let text = '';
  for (const f of ['pyproject.toml', 'requirements.txt']) {
    try {
      text += `\n${readFileSync(path.join(dir, f), 'utf8')}`;
    } catch {
      // Not there.
    }
  }
  return text.toLowerCase();
}

// The stacks a repo uses, from the package.json files of the root and of the folders one level under packages/, apps/ and
// services/, the Python dependency files, and a few config files: [{ id, name }] in a fixed order (the ids of SECURITY_STACKS).
export function detectStacks(root) {
  const dirs = [root];
  for (const group of ['packages', 'apps', 'services']) {
    try {
      for (const e of readdirSync(path.join(root, group), { withFileTypes: true })) if (e.isDirectory() && !e.name.startsWith('.')) dirs.push(path.join(root, group, e.name));
    } catch {
      // No such folder.
    }
  }
  const deps = new Set();
  let py = '';
  for (const d of dirs) {
    for (const n of depsOf(d)) deps.add(n);
    py += pythonText(d);
  }
  const has = (...names) => names.some((n) => deps.has(n));
  const hasPrefix = (prefix) => [...deps].some((n) => n.startsWith(prefix));
  const pyHas = (name) => new RegExp(`(^|[^a-z0-9_-])${name}([^a-z0-9_-]|$)`).test(py);
  const found = new Set();
  if (has('next')) found.add('nextjs');
  if (has('express')) found.add('express');
  if (hasPrefix('@supabase/') || existsSync(path.join(root, 'supabase'))) found.add('supabase');
  if (has('firebase', 'firebase-admin') || existsSync(path.join(root, 'firebase.json'))) found.add('firebase');
  if (has('aws-sdk') || deps.has('@aws-sdk/client-s3')) found.add('aws-s3');
  if (pyHas('fastapi')) found.add('fastapi');
  if (has('openai', '@anthropic-ai/sdk', 'anthropic', 'ai', 'langchain') || hasPrefix('@langchain/') || pyHas('openai') || pyHas('anthropic') || pyHas('langchain')) found.add('llm');
  if (!deps.has('next') && has('react', 'vue', 'svelte', 'vite')) found.add('spa');
  return Object.keys(SECURITY_STACKS).filter((id) => found.has(id)).map((id) => ({ id, name: SECURITY_STACKS[id] }));
}

// ---------- the guardrails' tool checks (the guard hook, and the QA runner's command steps) ----------

export const FILE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

export const STORE_DENY = 'Shipline: progress and approvals can only change through `stage.mjs` and your answers to its questions.';

// Does this Bash command text reach the store's progress files (manifest.json, qa-commands.txt), the repo's machine.json (its
// saved commands) or run the recorder?
export function bashReachesProgress(command, store) {
  if (/record-answer\.mjs/.test(command)) return true;
  const flat = command.replace(/\\/g, '/');
  const storeFwd = store.replace(/\\/g, '/');
  const mentionsStore = [command, flat].some(
    (c) =>
      c.includes(store) ||
      c.includes(storeFwd) ||
      c.includes(shiplineHome().replace(/\\/g, '/')) ||
      c.includes('~/.shipline') ||
      c.includes('$HOME/.shipline') ||
      c.includes('${HOME}/.shipline') ||
      c.includes('$SHIPLINE_HOME') ||
      c.includes('${SHIPLINE_HOME}') ||
      c.includes('%SHIPLINE_HOME%'),
  );
  return mentionsStore && (/approvals/.test(command) || /manifest\.json/.test(command) || /machine\.json/.test(command) || /qa-commands\.txt/.test(command) || /\/state\//.test(flat));
}

// Paths the agent's own configuration lives in: .claude/**, .shipline/**, CLAUDE.md, .mcp.json (repo-relative, any case).
// Claude Code's own worktrees (.claude/worktrees/**) hold ordinary repo files, not configuration.
// Notes agents write under .claude/ (a research note, a plan, a report) steer nothing, so the rail leaves them alone. Only a Markdown
// file in one of these folders counts, never a name Claude Code or an agent loads as instructions, and never one that a symlink
// takes elsewhere.
const NOTE_FOLDERS = ['research', 'research-reports', 'plans', 'reviews', 'design-reviews', 'audits', 'wireframes', 'reports', 'test-reports', 'qa-reports', 'qa-cases', 'notes'];
const NOTE_PATH = new RegExp(`^\\.claude/(${NOTE_FOLDERS.join('|')})/([\\w .-]+/)*[\\w .-]+\\.md$`, 'i');
const INSTRUCTION_NAME = /(^|\/)(claude|claude\.local|agents|skill|gemini)\.md$/i;
const isNote = (rel) => NOTE_PATH.test(rel) && !INSTRUCTION_NAME.test(rel);
function isAgentNote(root, rel) {
  if (!isNote(rel)) return false;
  try {
    const base = realpathSync(root);
    let head = path.join(root, rel);
    const tail = [];
    while (!existsSync(head)) {
      if (lstatSync(head, { throwIfNoEntry: false })) return false; // a link to nothing: a write would create its target
      tail.unshift(path.basename(head));
      head = path.dirname(head);
    }
    const real = repoRelative(base, path.join(realpathSync(head), ...tail));
    return real !== null && isNote(real);
  } catch {
    return false;
  }
}

const isAgentConfigPath = (rel) =>
  (/^(\.claude|\.shipline)(\/|$)/i.test(rel) && !/^\.claude\/worktrees(\/|$)/i.test(rel)) || /^(CLAUDE\.md|\.mcp\.json)$/i.test(rel);

// The guardrails for one tool call: { deny, ask } (the first reason of each, or null), each { text, kind, id }. A rail set to
// `off` is skipped.
export function railDecisions(input, root, cfg) {
  const tool = String(input.tool_name || '');
  const ti = input.tool_input || {};
  const ctx = makeMatchCtx(root, input.cwd || root, cfg);
  ctx.commandText = tool === 'Bash' ? ti.command : '';
  const denies = [];
  const asks = [];
  // soft: a finding that always asks, even for a rail set to deny (env consumers, `.env.<name>` reads).
  const raise = (id, what, soft = false) => (cfg.rails[id] === 'deny' && !soft ? denies : asks).push({ text: railReason(id, what, soft ? 'ask' : cfg.rails[id]), kind: 'rail', id });
  const on = (id) => cfg.rails[id] !== 'off';
  const protectedPath = (rel) => {
    if (isAgentConfigPath(rel)) {
      if (on('agent_config') && !isAgentNote(root, rel)) raise('agent_config', `${rel} is Claude Code or Shipline configuration`);
    } else if (cfg.protected_paths.some((g) => globMatches(g, rel) || globMatches(g, `${rel}/`))) {
      const g = cfg.protected_paths.find((x) => globMatches(x, rel) || globMatches(x, `${rel}/`));
      asks.push({ text: `Shipline: ${rel} is protected in this repo (protected_paths in .shipline/config.yml)`, kind: 'protected', id: g });
    }
  };

  if (FILE_TOOLS.has(tool)) {
    const p = ti.file_path || ti.notebook_path;
    if (typeof p === 'string' && p) {
      const rel = repoRelative(root, resolveTarget(ctx, null, p));
      if (rel !== null) protectedPath(rel);
    }
  } else if (tool === 'Read') {
    const p = ti.file_path;
    const tier = typeof p === 'string' && p ? credentialTier(p, ctx, null) : null;
    if (on('read_credentials') && tier) raise('read_credentials', `${p} holds credentials`, tier === 'ask');
  } else if (tool === 'Grep') {
    // Searching a credential file prints its lines: Grep goes through the same rail as Read.
    if (on('read_credentials')) {
      const tier = typeof ti.path === 'string' && ti.path ? credentialTier(ti.path, ctx, null) : null;
      if (tier) raise('read_credentials', `${ti.path} holds credentials`, tier === 'ask');
      else if (typeof ti.glob === 'string' && globNamesCredential(ti.glob)) raise('read_credentials', `the glob ${ti.glob} names credential files`, true);
    }
  } else if (tool === 'Bash' && typeof ti.command === 'string') {
    const parts = parseCommand(ti.command);
    for (const id of RAIL_IDS) {
      if (!on(id)) continue;
      if (id === 'install_packages') {
        // One reason for the whole command, listing every package a chain fetches.
        const what = matchInstallPackages(parts, ctx);
        if (what) raise(id, what);
        continue;
      }
      for (const part of parts) {
        const hit = matchRailTier(part, id, ctx);
        if (hit) {
          raise(id, hit.what, hit.ask);
          break;
        }
      }
    }
    for (const t of bashWriteTargets(parts, ctx)) if (!path.isAbsolute(t)) protectedPath(t);
  }
  return { deny: denies[0] || null, ask: asks[0] || null };
}

// What the guardrails say about one Bash command: { decision: 'allow' | 'deny' | 'ask', reason, kind, id }. `ctx` is the
// context makeMatchCtx(root, cwd, cfg) builds. The store's progress files and the recorder are denied; then the rails
// and protected paths (a rail set to deny is `deny`, an ask is `ask`).
export function bashDecision(command, ctx) {
  if (bashReachesProgress(command, storeDir(ctx.root))) return { decision: 'deny', reason: STORE_DENY, kind: 'store', id: 'store' };
  const d = railDecisions({ tool_name: 'Bash', tool_input: { command }, cwd: ctx.cwd }, ctx.root, ctx.cfg);
  if (d.deny) return { decision: 'deny', reason: d.deny.text, kind: d.deny.kind, id: d.deny.id };
  if (d.ask) return { decision: 'ask', reason: d.ask.text, kind: d.ask.kind, id: d.ask.id };
  return { decision: 'allow', reason: '', kind: null, id: null };
}

// ---------- scope check (`stage.mjs check`) ----------

// Test-file globs: the scope check's "test" kind.
export const TEST_GLOBS = [
  '**/test/**', '**/tests/**', '**/Tests/**', '**/__tests__/**', '**/spec/**', '**/*.test.*', '**/*.spec.*', '**/*_test.go', '**/test_*.py',
  '**/*_test.py', '**/*_spec.rb', '**/*_test.rb', '**/*_test.exs', '**/*Test.java', '**/*Test.kt', '**/*Tests.cs', '**/*Test.cs',
  '**/*.Tests/**', '**/*Test.php', '**/*Tests.swift',
];
export const isTestPath = (file) => TEST_GLOBS.some((g) => globMatches(g, file));
const LINT_GLOBS = [
  '**/.eslintrc*', '**/eslint.config.*', '**/.prettierrc*', '**/prettier.config.*', '**/.stylelintrc*', '**/ruff.toml', '**/.ruff.toml',
  '**/.flake8', '**/setup.cfg', '**/.golangci*', '**/.rubocop*', '**/biome.json*', '**/.editorconfig', '**/.pylintrc', '**/pylintrc',
  '**/mypy.ini', '**/.mypy.ini', '**/pyrightconfig.json', '**/rustfmt.toml', '**/.rustfmt.toml', '**/clippy.toml', '**/.clippy.toml',
  '**/.swiftlint.yml', '**/.swiftformat', '**/phpcs.xml*', '**/.php-cs-fixer*', '**/phpstan.neon*', '**/checkstyle*.xml', '**/detekt*.yml',
  '**/.credo.exs', '**/.formatter.exs', '**/.clang-format', '**/.clang-tidy',
];
const CI_GLOBS = ['.github/workflows/**', '.gitlab-ci.yml', '.circleci/**', 'Jenkinsfile'];
const LOCKFILES = new Set(['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'poetry.lock', 'Cargo.lock', 'go.sum', 'Gemfile.lock', 'composer.lock', 'bun.lock', 'bun.lockb', 'uv.lock', 'Pipfile.lock']);

// 'test' | 'lint' | 'CI' | 'other' (a scope_check.sensitive_extra glob) | null when the file isn't sensitive.
export function sensitiveKind(file, cfg) {
  if (isTestPath(file)) return 'test';
  if (LINT_GLOBS.some((g) => globMatches(g, file))) return 'lint';
  if (CI_GLOBS.some((g) => globMatches(g, file))) return 'CI';
  const extra = cfg && cfg.scope_check ? cfg.scope_check.sensitive_extra : [];
  if (extra.some((g) => globMatches(g, file))) return 'other';
  return null;
}

// The paths a plan's "Files to touch" section lists: a backticked path, or a path at the start of a bullet
// (before " (", " —" or ":"). null when the plan has no such section or it lists nothing.
function plannedPaths(planText) {
  if (typeof planText !== 'string') return null;
  const sec = findSection(planText, 'Files to touch');
  if (!sec.found) return null;
  const found = new Set();
  const plausible = (x) => x && !/\s/.test(x) && /[/.*]/.test(x);
  for (const line of sec.text.split(/\r?\n/)) {
    for (const m of line.matchAll(/`([^`]+)`/g)) if (plausible(m[1].trim())) found.add(m[1].trim());
    const b = /^\s*(?:[-*+]|\d+\.)\s+(?!`)(.*)$/.exec(line);
    if (b) {
      const x = b[1].split(/ \(| —|:/)[0].trim().replace(/^\*\*|\*\*$/g, '');
      if (plausible(x)) found.add(x);
    }
  }
  return found.size ? [...found].map((x) => x.replace(/^\.\//, '')) : null;
}

const inPlan = (file, planned) =>
  planned.some((g) => (g.endsWith('/') ? file.startsWith(g) : /[*?]/.test(g) ? globMatches(g, file) : file === g || file.startsWith(`${g}/`)));

const COMMIT_ID = /^[0-9a-f]{40,64}$/;

// The commit the scope diff starts from: the merge-base with the default branch when the current branch isn't a default
// branch and one resolves (origin/<name> and <name> are both tried for each name from defaultBranches; the most recent
// merge-base wins), else the task's base_commit. -> { commit, label } (label is set for a merge-base).
function scopeBase(root, baseCommit) {
  const branch = currentBranch(root);
  const names = defaultBranches(root);
  if (branch && branch !== 'HEAD' && !names.includes(branch)) {
    for (const n of names) {
      let best = null;
      for (const ref of [`origin/${n}`, n]) {
        const mb = gitOut(root, ['merge-base', 'HEAD', ref]);
        if (!COMMIT_ID.test(mb)) continue;
        if (!best) best = mb;
        else if (mb !== best && gitOut(root, ['rev-parse', '--verify', '--quiet', mb]) && isAncestor(root, best, mb)) best = mb;
      }
      if (best) return { commit: best, label: `merge-base with ${n} ${best.slice(0, 7)}` };
    }
  }
  return { commit: baseCommit, label: null };
}

function isAncestor(root, a, b) {
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', a, b], { cwd: root, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

// What changed since the task started (or since the merge-base with the default branch) and what that touches:
// { changed, sensitive, outside_plan, base?, note? }. A test file that was added (or is untracked) is not sensitive.
// changed is null when it can't be told (not git, no base commit, a task from before 0.13.0); outside_plan is null
// when it is unknown (no plan, or no "Files to touch" in it).
export function scopeOf(root, manifest, planText, cfg) {
  const taskBase = manifest && manifest.task ? manifest.task.base_commit : undefined;
  if (taskBase === undefined) return { changed: null, sensitive: [], outside_plan: null, note: 'unknown (task started before 0.13.0)' };
  if (!taskBase) return { changed: null, sensitive: [], outside_plan: null, note: 'unknown (not a git repository, or it had no commits when the task started)' };
  const opts = { cwd: root, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 };
  const { commit: base, label } = scopeBase(root, taskBase);
  let changed;
  const added = new Set();
  try {
    const run = (args) => execFileSync('git', args, opts).toString().split('\0').filter(Boolean);
    const st = run(['diff', '--name-status', '--no-renames', '--relative', '-z', base]);
    const names = [];
    for (let i = 0; i + 1 < st.length; i += 2) {
      names.push(st[i + 1]);
      if (st[i] === 'A') added.add(st[i + 1]);
    }
    const untracked = run(['ls-files', '--others', '--exclude-standard', '-z']);
    for (const f of untracked) added.add(f);
    changed = [...new Set([...names, ...untracked])].sort();
  } catch {
    return { changed: null, sensitive: [], outside_plan: null, note: 'unknown (git could not list the changes)' };
  }
  const sensitive = changed.filter((f) => {
    const kind = sensitiveKind(f, cfg);
    return kind && !(kind === 'test' && added.has(f));
  });
  const planned = plannedPaths(planText);
  // The task's own plan and wireframes in the repo are always in scope.
  const own = taskDocPaths(root, manifest, '').repo;
  const ownDocs = own ? new Set([own.plan, own.wireframes]) : new Set();
  const ignored = (f) => LOCKFILES.has(path.posix.basename(f)) || f.startsWith('.shipline/') || f.startsWith('.claude/') || ownDocs.has(f);
  const outside_plan = planned ? changed.filter((f) => !ignored(f) && !inPlan(f, planned)) : null;
  return { changed, sensitive, outside_plan, ...(label ? { base: label } : {}) };
}

// "2 test files, 1 file outside the plan", or a note when there is nothing to report. hasPlan false (the task has no
// plan.md) leaves the plan out of the text.
export function scopeText(scope, cfg, hasPlan = true) {
  const t = scopeTextBody(scope, cfg, hasPlan);
  return scope && scope.changed !== null && scope.base ? `${t} (since ${scope.base})` : t;
}

function scopeTextBody(scope, cfg, hasPlan) {
  if (!scope || scope.changed === null) return (scope && scope.note) || 'unknown';
  const kinds = {};
  for (const f of scope.sensitive) {
    const k = sensitiveKind(f, cfg) || 'other';
    kinds[k] = (kinds[k] || 0) + 1;
  }
  const label = { test: 'test', lint: 'lint config', CI: 'CI config', other: 'sensitive' };
  const bits = Object.entries(kinds).map(([k, n]) => `${n} ${label[k]} file${n === 1 ? '' : 's'}`);
  if (scope.outside_plan && scope.outside_plan.length) bits.push(`${scope.outside_plan.length} file${scope.outside_plan.length === 1 ? '' : 's'} outside the plan`);
  if (!bits.length && !hasPlan) return 'no test, lint or CI files touched';
  if (!bits.length) return scope.outside_plan === null ? 'no test, lint or CI files touched (the plan lists no files, so changes outside it are not checked)' : 'no test, lint or CI files touched, nothing outside the plan';
  return bits.join(', ');
}

// ---------- misc ----------

export function slugify(s) {
  return (
    String(s || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'task'
  );
}

export function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        if (glob[i + 2] === '/') {
          re += '(?:.*/)?';
          i += 2;
        } else {
          re += '.*';
          i += 1;
        }
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

export async function readStdinJson() {
  if (process.stdin.isTTY) return {};
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

export function out(obj) {
  process.stdout.write(JSON.stringify(obj));
}

// A broken Shipline config must never brick Claude: warn visibly and let everything through.
export function failOpen(err) {
  out({ systemMessage: `Shipline: ignoring a problem and continuing without enforcement. ${err && err.message ? err.message : err}` });
  process.exit(0);
}
