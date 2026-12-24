// git helpers and diff parsing. Ported from the v1 hub (removed), plus
// parseUnifiedDiff, also from the v1 hub. Node 20+, no dependencies.
import { execFile } from 'node:child_process';
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
// git's own name for "no file" in --no-index mode; it works on every platform, including Windows
// (Node's os.devNull is \\.\nul there, which git does not recognise).
const GIT_NULL = '/dev/null';
import path from 'node:path';
import { uiDir } from '../store.mjs';

const MAX_PATCH_LINES = 3000;

// The app reads the repo while Claude or the user works in it: `git status` must not take index.lock to save its refreshed index,
// or a `git add` or commit at that moment fails. Locks a command really needs are taken as always.
export const gitEnv = () => ({ ...process.env, GIT_OPTIONAL_LOCKS: '0' });

// Runs the user's own `git`. Resolves with the exit code instead of rejecting for codes in `okCodes`
// (for example `git diff --no-index` exits 1 when files differ).
export function gitRun(cwd, args, okCodes = [0]) {
  return new Promise((resolve, reject) => {
    execFile(
      'git',
      args,
      { cwd, timeout: 120_000, maxBuffer: 64 * 1024 * 1024, env: gitEnv() },
      (err, stdout, stderr) => {
        if (!err) return resolve({ stdout: String(stdout), code: 0 });
        const code = typeof err.code === 'number' ? err.code : -1;
        if (okCodes.includes(code)) return resolve({ stdout: String(stdout), code });
        reject(new Error(String(stderr).trim() || err.message));
      },
    );
  });
}

// stdout of a git command, trimmed.
export async function git(cwd, args) {
  return (await gitRun(cwd, args)).stdout.trim();
}

export async function gitOk(cwd, args) {
  try {
    await gitRun(cwd, args);
    return true;
  } catch {
    return false;
  }
}

export function looksBinary(buf) {
  return buf.subarray(0, 8000).includes(0);
}

// Pure parser for the body of `git diff` output of ONE file (everything from the first `@@`).
// Lines before the first hunk (headers) are ignored.
export function parseUnifiedDiff(patch) {
  const hunks = [];
  let current = null;
  let oldNo = 0;
  let newNo = 0;
  for (const raw of patch.split('\n')) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (header) {
      current = { header: raw, lines: [] };
      hunks.push(current);
      oldNo = Number(header[1]);
      newNo = Number(header[2]);
      continue;
    }
    if (!current) continue;
    if (raw.startsWith('\\')) continue; // "\ No newline at end of file"
    if (raw.startsWith('+'))
      current.lines.push({ type: 'add', text: raw.slice(1), oldNo: null, newNo: newNo++ });
    else if (raw.startsWith('-'))
      current.lines.push({ type: 'del', text: raw.slice(1), oldNo: oldNo++, newNo: null });
    else if (raw.startsWith(' '))
      current.lines.push({ type: 'ctx', text: raw.slice(1), oldNo: oldNo++, newNo: newNo++ });
  }
  return hunks;
}

function headBytes(file) {
  const fd = openSync(file, 'r');
  try {
    const buf = Buffer.alloc(8000);
    return buf.subarray(0, readSync(fd, buf, 0, 8000, 0));
  } finally {
    closeSync(fd);
  }
}

// The diff of one `git status` entry ({ path, oldPath?, index, worktree }): { hunks, truncated? } or
// { binary: true }. `absPath` is the resolved real path of an untracked file (read only to detect binary).
// With `base` (a merge-base commit the server worked out itself) it is the diff from that commit to the working tree,
// and the entry is { path, oldPath?, untracked? }.
export async function fileDiff(root, change, absPath, base = null) {
  const untracked = base
    ? Boolean(change.untracked)
    : change.index === '?' && change.worktree === '?';
  let patch;
  if (untracked) {
    if (absPath && looksBinary(headBytes(absPath))) return { binary: true };
    patch = (
      await gitRun(root, ['diff', '--no-color', '--no-index', '--', GIT_NULL, change.path], [0, 1])
    ).stdout;
  } else if (base) {
    const pathspec = change.oldPath ? [change.oldPath, change.path] : [change.path];
    patch = (await gitRun(root, ['diff', '--no-color', '-M', base, '--', ...pathspec])).stdout;
  } else {
    const pathspec = change.oldPath ? [change.oldPath, change.path] : [change.path];
    const hasCommits = await gitOk(root, ['rev-parse', '--verify', '--quiet', 'HEAD']);
    const args = hasCommits
      ? ['diff', '--no-color', '-M', 'HEAD', '--', ...pathspec]
      : ['diff', '--no-color', '--cached', '--', ...pathspec];
    patch = (await gitRun(root, args)).stdout;
  }
  if (/^Binary files .* differ$/m.test(patch) || /^GIT binary patch$/m.test(patch))
    return { binary: true };
  const lines = patch.split('\n');
  const truncated = lines.length > MAX_PATCH_LINES;
  const hunks = parseUnifiedDiff(truncated ? lines.slice(0, MAX_PATCH_LINES).join('\n') : patch);
  return truncated ? { hunks, truncated: true } : { hunks };
}

// Diffs two strings through two temporary files in <store>/ui/tmp/. Removed lines whose
// trimmed text starts with `#` are marked `comment: true`.
// `tmpBase` puts the temporary files elsewhere than the repo's store (the machine settings have no repo).
export async function textDiff(root, a, b, tmpBase = null) {
  const base = tmpBase || path.join(uiDir(root), 'tmp');
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(path.join(base, 'diff-'));
  try {
    const fa = path.join(dir, 'a');
    const fb = path.join(dir, 'b');
    writeFileSync(fa, a);
    writeFileSync(fb, b);
    const { stdout } = await gitRun(
      root,
      ['diff', '--no-index', '--no-color', '-U3', '--', fa, fb],
      [0, 1],
    );
    const hunks = parseUnifiedDiff(stdout);
    for (const h of hunks) {
      for (const l of h.lines)
        if (l.type === 'del' && l.text.trim().startsWith('#')) l.comment = true;
    }
    return hunks;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// A branch or ref name that is safe to hand to git as an argument (never an option, no range or revision syntax).
const SAFE_REF = /^[A-Za-z0-9_][A-Za-z0-9_./-]{0,200}$/;
const isAncestor = (root, a, b) => gitOk(root, ['merge-base', '--is-ancestor', a, b]);

// merge-base results per root, valid while HEAD and the candidate refs' commits are the same.
const mergeBases = new Map();
export const clearMergeBaseCache = () => mergeBases.clear();

// Where the current branch left its base: { name, commit } for the first of `names` (the open PR's base, then the
// default branches) that resolves, or null (a detached HEAD, no commits, no merge-base). origin/<name> and <name> are both
// tried and the most recent merge-base wins. The request never supplies a name.
export async function mergeBase(root, names) {
  const safe = [
    ...new Set(names.filter((n) => typeof n === 'string' && SAFE_REF.test(n) && !n.includes('..'))),
  ];
  if (safe.length === 0) return null;
  let head;
  try {
    head = (await gitRun(root, ['rev-parse', '--verify', '--quiet', 'HEAD'])).stdout.trim();
  } catch {
    return null;
  }
  if (!head) return null;
  let ids = '';
  try {
    ids = (
      await gitRun(root, [
        'for-each-ref',
        '--format=%(refname) %(objectname)',
        ...safe.flatMap((n) => [`refs/remotes/origin/${n}`, `refs/heads/${n}`]),
      ])
    ).stdout;
  } catch {
    return null;
  }
  const key = `${head}\0${safe.join('\n')}\0${ids}`;
  const hit = mergeBases.get(root);
  if (hit && hit.key === key) return hit.value;
  let value = null;
  for (const name of safe) {
    let best = null;
    for (const ref of [`origin/${name}`, name]) {
      let mb = '';
      try {
        mb = (await gitRun(root, ['merge-base', 'HEAD', ref])).stdout.trim();
      } catch {
        continue;
      }
      if (!/^[0-9a-f]{40,64}$/.test(mb)) continue;
      if (!best || (mb !== best && (await isAncestor(root, best, mb)))) best = mb;
    }
    if (best) {
      value = { name, commit: best };
      break;
    }
  }
  if (mergeBases.size >= 20) mergeBases.delete(mergeBases.keys().next().value);
  mergeBases.set(root, { key, value });
  return value;
}
