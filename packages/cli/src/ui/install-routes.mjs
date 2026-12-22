// The install screen's API, served at /api/repos/:repoId while that project is "not set up" (an install context). It is one
// summary (what was detected and the files an install writes) and one Install button: there is nothing to choose. Nothing
// here writes to the repo or to the store until POST /api/install succeeds. Node 20+, no dependencies.
import { VERSION_FILE } from '../hashes.mjs';
import {
  agentDescription,
  applyInstall,
  baseHashes,
  installInfo,
  installState,
  nextSteps,
  planInstall,
} from '../install.mjs';
import { registerQuietly } from '../registry.mjs';
import { HttpError } from './http.mjs';

// Every other /api route while in install mode.
export function notInstalled() {
  throw new HttpError(409, 'not-installed', 'Shipline is not installed in this repo yet');
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function cleanInfo(app) {
  const info = installInfo(app.install.root);
  if (info.state !== 'clean') {
    throw new HttpError(409, 'installed', 'Shipline is already (partly) installed here', {
      state: info.state,
      found: info.found,
    });
  }
  return info;
}

// What the install screen shows: the detected commands, the agents that would be installed and the file list, with the
// hashes of the two shared files (so the install can tell the repo changed since the summary was read).
function infoBody(app) {
  const root = app.install.root;
  const info = installInfo(root);
  const body = {
    root,
    isGit: app.install.isGit,
    state: info.state,
    found: info.found,
    detected: info.detected,
    uiDetected: info.uiDetected,
    agents: info.installAgents
      .filter((name) => !info.repoAgents.includes(name))
      .map((name) => ({ name, description: agentDescription(name) })),
    repoAgents: info.repoAgents,
    files: [],
    excluded: [],
    collisions: [],
    base: baseHashes(root),
  };
  if (info.state !== 'clean') return body;
  const plan = planInstall(root, info);
  if (plan.mergeError) throw new HttpError(400, 'bad-settings', plan.mergeError);
  body.files = [
    ...plan.writes.map((f) => ({ path: f.to, action: 'create' })),
    { path: VERSION_FILE, action: 'create' },
    { path: '.claude/settings.json', action: plan.settings.before === null ? 'create' : 'merge' },
    { path: 'CLAUDE.md', action: plan.claudeMd.before === null ? 'create' : 'merge' },
  ];
  body.excluded = plan.excluded;
  body.collisions = plan.collisions;
  return body;
}

function checkBase(base) {
  const ok = (v) => v === null || (typeof v === 'string' && v !== '');
  if (
    !isObj(base) ||
    !ok(base.settings) ||
    !ok(base.claudeMd) ||
    base.settings === undefined ||
    base.claudeMd === undefined
  ) {
    throw new HttpError(400, 'invalid', 'Expected { base: { settings, claudeMd } }');
  }
}

async function install(app, body) {
  const root = app.install.root;
  if (!isObj(body)) throw new HttpError(400, 'invalid', 'Expected { base }');
  checkBase(body.base);
  const info = cleanInfo(app);
  const plan = planInstall(root, info);
  if (plan.mergeError) throw new HttpError(400, 'bad-settings', plan.mergeError);
  if (plan.collisions.length)
    throw new HttpError(409, 'collision', 'These paths already exist', { paths: plan.collisions });

  try {
    applyInstall(root, plan, { base: body.base });
  } catch (e) {
    if (e.code === 'changed' || e.code === 'collision' || e.code === 'installed') {
      throw new HttpError(409, e.code, e.message, e.details);
    }
    console.error(`shipline: install failed (${e.message})`);
    throw new HttpError(500, 'install-failed', e.message);
  }
  try {
    await app.switchToRepo();
  } catch (e) {
    console.error(`shipline: installed, but the UI could not switch (${e.message})`);
    throw new HttpError(
      500,
      'install-failed',
      `Installed, but the UI could not open the repo (${e.message}). Stop this command and run \`npx @forgeyard/shipline ui\` again.`,
    );
  }
  // The folder joins the machine-wide project list; the switcher shows it as a normal repo from now on.
  registerQuietly(root, (m) => console.error(m));
  if (app.changed) app.changed();
  app.log('installed', { root, ui: info.uiDetected });
  return { installed: true, nextSteps: nextSteps() };
}

// The desktop app has no install wizard: its repos always use the machine setup.
function notInApp() {
  throw new HttpError(404, 'not-in-app', 'This is not available in the app');
}

export function routes(app) {
  const table = [
    {
      method: 'GET',
      path: '/api/status',
      handler: () => ({
        mode: 'install',
        root: app.install.root,
        state: installState(app.install.root).state,
        uiVersion: app.uiVersion,
      }),
    },
    { method: 'GET', path: '/api/install/info', handler: () => infoBody(app) },
    { method: 'POST', path: '/api/install', handler: ({ body }) => install(app, body) },
  ];
  return app.desktop
    ? table.map((r) => (r.path.startsWith('/api/install') ? { ...r, handler: notInApp } : r))
    : table;
}

// The install routes once the repo is installed (a second tab, or a reload racing the switch): 409 installed,
// on which the screen reloads into the normal UI.
export function installedRoutes(app) {
  const installed = () => {
    if (app && app.desktop) return notInApp();
    throw new HttpError(409, 'installed', 'Shipline is installed here');
  };
  return [
    { method: 'GET', path: '/api/install/info', handler: installed },
    { method: 'POST', path: '/api/install', handler: installed },
  ];
}
