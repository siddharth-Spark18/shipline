// Whether Shipline may offer to start a git repository in a folder (the desktop app's "Initialize git here").
// Never for the filesystem root, the home folder, its standard top-level folders (Desktop, Documents, Downloads …),
// system folders, or a folder that already holds git repositories one or two levels down: a `git init` there would
// swallow everything below it, nested repos included.
// parentBlocked is the looser check for the parent of a new project folder (the new-project card).
// Node 22+, no dependencies. No HTTP here: projects.mjs and accounts.mjs use it.
import { existsSync, readdirSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOME_STANDARD = [
  'Desktop',
  'Documents',
  'Downloads',
  'Library',
  'Movies',
  'Music',
  'Pictures',
  'Public',
  'Applications',
];
// Blocked with everything inside them.
const SYSTEM_TREES = ['/System', '/Library', '/Applications', '/usr', '/bin', '/sbin', '/etc'];
// Blocked only as themselves: the temp folder (and so a scratch folder) lives under /var and /private on macOS.
const SYSTEM_EXACT = ['/private', '/var', '/tmp', '/opt', '/Volumes', '/Users'];
const SKIP = new Set(['node_modules', '.git', 'Library', '.Trash']);
const MAX_SCANNED = 400; // folders looked at, at most
const MAX_NAMED = 3; // repos named in the message

const inside = (parent, child) => {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
};

const real = (p) => {
  try {
    return realpathSync.native(p);
  } catch {
    return p;
  }
};

// The folder as given and, when it differs, with symlinks resolved (a path that doesn't exist yet is only checked as given).
const forms = (dir) => {
  const given = path.resolve(dir);
  const resolved = real(given);
  return resolved === given ? [given] : [given, resolved];
};

const subdirs = (dir) => {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !SKIP.has(e.name))
      .map((e) => path.join(dir, e.name));
  } catch {
    return [];
  }
};

// Git repositories one or two levels below `dir` (their paths relative to it), at most MAX_NAMED of them, plus whether
// there were more.
export function reposInside(dir) {
  const found = [];
  let scanned = 0;
  let more = false;
  const isRepo = (d) => existsSync(path.join(d, '.git'));
  for (const child of subdirs(dir)) {
    if (++scanned > MAX_SCANNED) break;
    if (isRepo(child)) {
      if (found.length < MAX_NAMED) found.push(path.relative(dir, child));
      else more = true;
      continue;
    }
    for (const grand of subdirs(child)) {
      if (++scanned > MAX_SCANNED) break;
      if (!isRepo(grand)) continue;
      if (found.length < MAX_NAMED) found.push(path.relative(dir, grand));
      else more = true;
    }
  }
  return { repos: found, more };
}

const uniq = (list) => [...new Set(list)];

// The system folders as listed and with symlinks resolved (on macOS /etc is /private/etc).
const systemTrees = () => uniq([...SYSTEM_TREES, ...SYSTEM_TREES.map(real)]);
const systemExact = () => uniq([...SYSTEM_EXACT, ...SYSTEM_EXACT.map(real)]);
const homesOf = (home) => (home ? uniq([path.resolve(home), real(path.resolve(home))]) : []);

const SYSTEM_BLOCK = (what) => ({
  reason: 'system',
  message: `This is a system folder. Pick ${what} instead.`,
});

// The home and system checks of initBlocked for one form of the path.
function initBlockedAt(d, homes) {
  if (d === path.parse(d).root)
    return {
      reason: 'root',
      message: 'This is the top of the disk. Pick the folder of one project instead.',
    };
  for (const home of homes) {
    if (d === home)
      return {
        reason: 'home',
        message: 'This is your home folder. Pick the folder of one project instead.',
      };
    if (HOME_STANDARD.some((n) => d === path.join(home, n)))
      return {
        reason: 'standard',
        message: `This is your ${path.basename(d)} folder, which holds many things. Pick the folder of one project instead.`,
      };
    if (inside(path.join(home, 'Library'), d)) return SYSTEM_BLOCK('the folder of one project');
  }
  if (
    process.platform !== 'win32' &&
    (systemExact().includes(d) || systemTrees().some((s) => inside(s, d)))
  )
    return SYSTEM_BLOCK('the folder of one project');
  return null;
}

// null when a repository may be started in `dir` (absolute); else { reason, message, repos? }. `home` is for tests.
// The folder is checked as given and with symlinks resolved; either one blocking blocks it.
export function initBlocked(dir, { home = os.homedir() } = {}) {
  const homes = homesOf(home);
  for (const d of forms(dir)) {
    const blocked = initBlockedAt(d, homes);
    if (blocked) return blocked;
  }
  const { repos, more } = reposInside(path.resolve(dir));
  if (repos.length > 0)
    return {
      reason: 'has-repos',
      repos,
      message: `This folder already holds git repositories (${repos.join(', ')}${more ? ', and more' : ''}). Open one of them instead.`,
    };
  return null;
}

function parentBlockedAt(d, homes) {
  if (d === path.parse(d).root)
    return {
      reason: 'root',
      message: 'This is the top of the disk. Pick a folder for your projects instead.',
    };
  if (homes.some((home) => inside(path.join(home, 'Library'), d)))
    return SYSTEM_BLOCK('a folder for your projects');
  if (
    process.platform !== 'win32' &&
    (systemExact().includes(d) || systemTrees().some((s) => inside(s, d)))
  )
    return SYSTEM_BLOCK('a folder for your projects');
  return null;
}

// null when a new project folder may be made inside `dir` (absolute); else { reason, message }. The new-project card makes
// `<dir>/<name>` and starts git in that new, empty folder, so, unlike initBlocked, home and its standard folders
// (Documents, Desktop …) are fine as the parent. Blocked: the disk's root, system folders and ~/Library. `home` is for tests.
// Checked as given and with symlinks resolved, like initBlocked.
export function parentBlocked(dir, { home = os.homedir() } = {}) {
  const homes = homesOf(home);
  for (const d of forms(dir)) {
    const blocked = parentBlockedAt(d, homes);
    if (blocked) return blocked;
  }
  return null;
}
