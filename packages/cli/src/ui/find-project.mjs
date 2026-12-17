// One way to find a project (or a chat worktree) by id: the CLI's registry first, then the desktop app's own list
// (machine/repos.json). Kept apart so registry.mjs and machine.mjs don't import each other. Node 20+.
import { findProject } from '../registry.mjs';
import { findMachineRepo } from '../machine.mjs';
import { MACHINE } from './repo.mjs';

// -> { ...entry, mode: 'repo' | 'machine' }, or null.
export function findAnyProject(id) {
  const reg = findProject(id);
  if (reg) return { ...reg, mode: 'repo' };
  const machine = findMachineRepo(id);
  return machine ? { ...machine, mode: MACHINE } : null;
}
