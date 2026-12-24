// The pull request for the repo's current branch, for the chat's top bar: `gh pr view --json number,url,state,baseRefName`
// (GET /api/pr). Read-only, cached for 2 minutes per repo and branch, with a 10 s timeout. It answers null when gh is
// missing or signed out, or finds no PR. Node 20+, no dependencies.
import { execFile } from 'node:child_process';
import { startSpec } from './claude.mjs';
import { gitBranch } from './repo.mjs';

export const PR_TTL_MS = 2 * 60 * 1000;
export const PR_TIMEOUT_MS = 10_000;

// SHIPLINE_GH_BIN (tests only), otherwise the `gh` on PATH.
export const ghBin = () => process.env.SHIPLINE_GH_BIN || 'gh';

// The installed gh's version ("2.50.0", from `gh --version`), or null when gh is missing or answers something else. Same
// execFile and timeout as the PR lookup; for Setup > Maintenance's "This machine".
export function ghVersion(timeoutMs = PR_TIMEOUT_MS) {
  const spec = startSpec(ghBin(), ['--version']);
  return new Promise((resolve) => {
    execFile(
      spec.command,
      spec.args,
      { ...spec.options, timeout: timeoutMs, maxBuffer: 1024 * 1024 },
      (err, stdout) => {
        const m = err ? null : /gh version (\S+)/i.exec(String(stdout));
        resolve(m ? m[1] : null);
      },
    );
  });
}

// { number, url, state, baseRefName? } from `gh pr view --json` output, or null for anything else. baseRefName (the branch
// the PR merges into) is kept only when it looks like a branch name; the panel's Changes use it as the comparison base.
export function parsePr(stdout) {
  try {
    const j = JSON.parse(String(stdout));
    if (!j || typeof j !== 'object' || !Number.isInteger(j.number) || typeof j.url !== 'string')
      return null;
    if (!/^https?:\/\//i.test(j.url)) return null;
    const out = {
      number: j.number,
      url: j.url,
      state: typeof j.state === 'string' ? j.state : 'OPEN',
    };
    if (
      typeof j.baseRefName === 'string' &&
      /^[\w][\w./-]{0,200}$/.test(j.baseRefName) &&
      !j.baseRefName.includes('..')
    )
      out.baseRefName = j.baseRefName;
    return out;
  } catch {
    return null;
  }
}

function runGh(root, timeoutMs) {
  const spec = startSpec(ghBin(), ['pr', 'view', '--json', 'number,url,state,baseRefName']);
  return new Promise((resolve) => {
    execFile(
      spec.command,
      spec.args,
      { ...spec.options, cwd: root, timeout: timeoutMs, maxBuffer: 1024 * 1024 },
      (err, stdout) => resolve(err ? null : parsePr(stdout)),
    );
  });
}

// app: the repo's context. opts (tests): now, timeoutMs. Returns { routes, lookup }.
export function createPr(app, opts = {}) {
  const now = opts.now || Date.now;
  const timeoutMs = opts.timeoutMs || PR_TIMEOUT_MS;
  // `${root}\0${branch}` -> { at, value } (value may be null: "no PR" is cached too), and the lookups in flight.
  const cache = new Map();
  const pending = new Map();

  // `fresh` (GET /api/pr?fresh=1, right after the chat ran `gh pr create`) skips the cached answer, which may be "no PR".
  async function lookup({ fresh = false } = {}) {
    const root = app.repo.root;
    const branch = gitBranch(root);
    if (!branch) return null; // a detached HEAD
    let defaults = ['main', 'master'];
    try {
      const found = app.repo.lib.defaultBranches(root);
      if (Array.isArray(found) && found.length) defaults = found;
    } catch {
      // The default names stand.
    }
    if (defaults.includes(branch)) return null;
    const key = `${root}\0${branch}`;
    const hit = cache.get(key);
    if (!fresh && hit && now() - hit.at < PR_TTL_MS) return hit.value;
    if (!pending.has(key)) {
      pending.set(
        key,
        runGh(root, timeoutMs)
          .then((value) => {
            cache.set(key, { at: now(), value });
            return value;
          })
          .finally(() => pending.delete(key)),
      );
    }
    return pending.get(key);
  }

  // The base branch of the cached PR for the current branch, or null: never runs gh (the task view calls it on every
  // refresh), so it knows only what GET /api/pr has already fetched.
  function cachedBase() {
    const root = app.repo.root;
    const branch = gitBranch(root);
    if (!branch) return null;
    const hit = cache.get(`${root}\0${branch}`);
    const name = hit && hit.value ? hit.value.baseRefName : null;
    return typeof name === 'string' && name ? name : null;
  }

  return {
    lookup,
    cachedBase,
    routes: () => [
      {
        method: 'GET',
        path: '/api/pr',
        handler: ({ url } = {}) =>
          lookup({ fresh: Boolean(url && url.searchParams.get('fresh') === '1') }),
      },
    ],
  };
}
