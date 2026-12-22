import { existsSync, lstatSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { toolOnPath } from './detect-commands.mjs';
import { VERSION_FILE } from './hashes.mjs';
import { COMMAND_KEYS, UI_AGENT, applyInstall, installInfo, nextSteps, planInstall } from './install.mjs';
import { readRepoVersion } from './interface.mjs';
import { registerQuietly } from './registry.mjs';
import { sameRoot } from './store.mjs';

// Other modules (upgrade, uninstall) still import these from here.
export { mergeSettingsObject, parseSettings, shippedAgents } from './install.mjs';

export const NO_COMMANDS_NOTE = 'No test/lint/build commands found; add them in Setup or config.yml';

function commandsSummary(detected) {
  const rows = COMMAND_KEYS.filter((k) => detected[k]).map((k) => `  ${k}: ${detected[k]}${detected.sources[k] ? ` (from ${detected.sources[k]})` : ''}`);
  return rows.length ? `Commands that \`stage.mjs check\` runs (the Test step):\n${rows.join('\n')}` : `${NO_COMMANDS_NOTE}.`;
}

// The file list `--dry-run` prints: `+` create, `~` merge, `=` not installed.
function fileLines(plan) {
  const lines = plan.writes.map((f) => `  + ${f.to}`);
  lines.push(`  + ${VERSION_FILE}`);
  lines.push(`  ${plan.settings.before === null ? '+' : '~'} .claude/settings.json (hooks and allow rules merged)`);
  lines.push(`  ${plan.claudeMd.before === null ? '+' : '~'} CLAUDE.md (marked block ${plan.claudeMd.before === null ? 'created' : 'appended'})`);
  for (const p of plan.excluded) lines.push(`  = ${p} (not installed; recorded as excluded)`);
  return lines;
}

const insideGit = (root) => {
  try {
    return execFileSync('git', ['rev-parse', '--is-inside-work-tree'], { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim() === 'true';
  } catch {
    return false;
  }
};

// The git work tree root when `root` is a real subfolder of it (a monorepo package), else null.
function enclosingRepo(root) {
  try {
    const top = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    if (!top) return null;
    // .native on both sides: on Windows it expands 8.3 short names (C:\Users\RUNNER~1\...), which git never prints, so
    // the plain realpathSync would see a repo root as a subfolder of itself.
    const realTop = realpathSync.native(path.resolve(root, top));
    return sameRoot(realTop, realpathSync.native(root)) ? null : realTop;
  } catch {
    return null;
  }
}

// Warnings printed after the summary; they never block. Each detected command's first word is checked against PATH
// (plain program names only: a path like ./gradlew or an assignment is left alone).
function warnings(root, detected) {
  const out = [];
  if (!insideGit(root)) out.push('Not a git repository: scope checks and pushes need git. Run `git init` first.');
  for (const key of COMMAND_KEYS) {
    if (!detected[key]) continue;
    const first = String(detected[key]).trim().split(/\s+/)[0];
    if (!first || !/^[A-Za-z0-9._+][A-Za-z0-9._+-]*$/.test(first)) continue;
    if (!toolOnPath(first)) out.push(`Detected \`${first}\` for ${key}, but \`${first}\` isn't installed here.`);
  }
  return out;
}

// Returns a process exit code. Asks nothing: it detects the commands, installs the defaults (the UI agent only when a UI
// is detected), prints what it wrote and the next step. Preflights everything, then writes. `yes` is accepted and does
// nothing (kept for scripts that pass --yes). --dry-run previews.
export async function runInit({ target, dryRun = false } = {}) {
  const root = path.resolve(target);
  if (!existsSync(root) || !lstatSync(root).isDirectory()) {
    console.error(`shipline: ${root} is not a directory.`);
    return 1;
  }

  // What the repo already has, and what Shipline installs.
  const info = installInfo(root);

  // Already initialized?
  if (info.state !== 'clean') {
    const v = readRepoVersion(root);
    console.log(`Shipline is already set up in ${root}${v.package ? ` (version ${v.package})` : ''}. Nothing was written.
To update it, use the Shipline desktop app (All projects, the repo's ⋯ menu, Update workflow…).
  - Change which agents and skills are installed: the Shipline app, Setup, Agents & skills.
  - Start over: remove the files Shipline wrote (docs/troubleshooting.md lists them), then set up again.`);
    return 0;
  }

  // A subfolder of a git repo (a monorepo package): the hooks only load when Claude Code starts in this folder.
  const outer = enclosingRepo(root);
  if (outer) {
    console.log(`Note: this folder is inside the git repo at ${outer}. Shipline's hooks only load when Claude Code starts in ${root}; most teams install at the repo root.\n`);
  }

  // Preflight: nothing is written until every check passes.
  const plan = planInstall(root, info);
  if (plan.collisions.length) {
    console.error('shipline: init aborted, nothing was written. These paths already exist:\n' + plan.collisions.map((c) => `  - ${c}`).join('\n'));
    console.error('\nRename or move them, then run init again.');
    return 1;
  }
  if (plan.mergeError) {
    console.error(`shipline: init aborted. ${plan.mergeError}`);
    return 1;
  }

  if (dryRun) {
    console.log('Dry run, nothing written. Would create:');
    for (const line of fileLines(plan)) console.log(line);
    console.log(`\n${commandsSummary(info.detected)}`);
    return 0;
  }

  try {
    applyInstall(root, plan);
  } catch (e) {
    if (e.code === 'store') console.error(`shipline: ${e.message}`);
    else console.error(`shipline: init failed while writing (${e.message}); changes were rolled back.`);
    return 1;
  }

  registerQuietly(root);

  const kept = info.agents.filter((a) => info.installAgents.includes(a) && info.repoAgents.includes(a));
  console.log(`Shipline initialized in ${root}

  created ${plan.writes.length + 1} files under .shipline/ and .claude/
  ${plan.settings.before === null ? 'created' : 'merged hooks and allow rules into'} .claude/settings.json
  ${plan.claudeMd.before === null ? 'created' : 'appended a marked block to'} CLAUDE.md
${kept.length ? `\nKept your own agents (Shipline's were not installed): ${kept.join(', ')}.\n` : ''}${info.uiDetected ? '' : `\nNo UI detected, so the ${UI_AGENT} agent was not installed (add it in the Shipline app: Setup, Agents & skills).\n`}
${commandsSummary(info.detected)}

${nextSteps().join('\n')}`);
  const warns = warnings(root, info.detected);
  if (warns.length) console.log(`\nWarnings\n${warns.map((w) => `  ! ${w}`).join('\n')}`);
  return 0;
}
