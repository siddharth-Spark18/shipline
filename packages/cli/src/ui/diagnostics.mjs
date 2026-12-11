// GET /api/status (repo mode; the banners use it). Node 20+, no dependencies.
import { storeDir } from '../store.mjs';

export function routes(app) {
  const status = () => ({
    mode: 'repo',
    uiVersion: app.uiVersion,
    repoVersion: app.repo.version,
    versionState: app.repo.state,
    root: app.repo.root,
    storeDir: storeDir(app.repo.root),
    versionMessage: app.repo.versionMessage,
  });

  return [{ method: 'GET', path: '/api/status', handler: () => status() }];
}
