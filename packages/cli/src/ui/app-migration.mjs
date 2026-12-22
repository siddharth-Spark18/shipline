// The desktop app's one-time migration (4.1.0): a repo the 4.0.0 app opened with Shipline committed in it lives in the app's own
// registry (<app data>/projects.json); from 4.1.0 every repo in the app is a machine repo, so each entry moves to the machine
// repos list (machine/repos.json), taking its app-local dev command override (<store>/ui/dev-command.json) into
// `commands.dev`. The CLI's registry (~/.shipline/projects.json) is never touched: the app has its own data folder.
// A marker `migrated-4.1.0` in the preferences makes it run once. Node 22+, no dependencies.
import { readRegistry, unregisterProjects } from '../registry.mjs';
import {
  addMachineRepo,
  addMachineWorktree,
  ensureMachineSetup,
  isDirectory,
  refreshMachineData,
  setMachineCommands,
} from '../machine.mjs';
import { readDevOverride } from './dev-server.mjs';
import { isMigrated, markMigrated } from './preferences.mjs';

export const MIGRATION_MARKER = 'migrated-4.1.0';

// -> { moved, dropped, failed } (counts and a flag), or null when it already ran or the registry could not be read. Never throws.
export function migrateAppRepos({ log = () => {} } = {}) {
  try {
    if (isMigrated(MIGRATION_MARKER)) return null;
    const { projects, problem } = readRegistry();
    if (problem) {
      log('migration-skipped', { message: problem });
      return null;
    }
    const gone = [];
    let moved = 0;
    let dropped = 0;
    let failed = false;
    if (projects.length) ensureMachineSetup();
    // Main repos first, so a chat worktree finds the project it belongs to.
    const ordered = [...projects].sort(
      (a, b) => Number(Boolean(a.worktreeOf)) - Number(Boolean(b.worktreeOf)),
    );
    for (const entry of ordered) {
      if (!isDirectory(entry.root)) {
        gone.push(entry.id);
        dropped++;
        continue;
      }
      try {
        if (entry.worktreeOf && entry.chatWorktree) {
          addMachineWorktree(entry.root, entry.worktreeOf, entry.chatWorktree);
        } else {
          // Read before addMachineRepo: marking the root a machine root changes the store key the override is under.
          const override = readDevOverride(entry.root);
          addMachineRepo(entry.root);
          refreshMachineData(entry.root);
          if (override) setMachineCommands(entry.root, { commands: { dev: override } });
        }
        gone.push(entry.id);
        moved++;
      } catch (e) {
        // Left in the registry; the marker is not set, so the next start tries it again.
        failed = true;
        log('migration-entry-failed', { root: entry.root, message: e && e.message });
      }
    }
    if (gone.length) unregisterProjects(gone);
    if (!failed) markMigrated(MIGRATION_MARKER);
    log('migrated', { moved, dropped, failed });
    return { moved, dropped, failed };
  } catch (e) {
    log('migration-failed', { message: e && e.message });
    return null;
  }
}
