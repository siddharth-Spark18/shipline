// The machine setup: one Shipline setup per machine ($SHIPLINE_HOME/machine/) that the desktop app applies to every repo
// it opens, with nothing written to the repo. This module writes that folder (materializeMachineSetup), keeps the list of
// repos using it (repos.json) and each repo's own machine data (machine.json in its store), and plans the optional
// terminal toggle. Node 22+, no dependencies.
//
//   <machine>/config.yml, rules.md       the one global config and project rules (yours: kept across launches; an edited rules.md
//                                        written for the nine-step path is merged into the new one once, with rules-notice.json)
//   <machine>/security/                  the security rule files (core, stacks, appsec checklist, requirements): replaced on a
//                                        launch while unedited, kept once edited
//   <machine>/bin/                       the hook scripts (rendered copies of templates/shipline/bin) and the sh wrappers
//   <machine>/plugin/                    the Claude Code plugin `shipline` (agents and skills)
//   <machine>/.claude-plugin/            the local marketplace that lists plugin/ (for the terminal toggle)
//   <machine>/settings.json              the hooks and allow rule, passed to chats the app starts
//   <machine>/chat-settings/<chat>.json  one chat's own settings while it runs: the read rules for its personal skills (chatSettings)
//   <machine>/system-prompt.md           what the CLAUDE.md block says in a repo
//   <machine>/repos.json, version
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  appendFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PACKAGE_VERSION, TEMPLATES, claudeMdSection, sha256, templateSettings } from './hashes.mjs';
import { mergeRules } from './rules-migration.mjs';
import { detectCommands } from './detect-commands.mjs';
import { readRepoVersion, semverGt } from './interface.mjs';
import { gitCommonDir, gitRootOf } from './ui/repo.mjs';
import { log } from './ui/log.mjs';
import { readOpenTasks } from './ui/tasks.mjs';
import {
  bashDecision,
  claudeConfigDir,
  defaultConfig,
  isSkillName,
  makeMatchCtx,
} from '../templates/shipline/bin/lib.mjs';
import { pickCommands, shippedAgents } from './install.mjs';
import { projectId, realRootOf } from './registry.mjs';
import {
  machineConfigFile,
  machineDir,
  machineRepoFile,
  machineRulesFile,
  loadMachineConfig,
  markMachineRoot,
  shiplineHome,
} from './store.mjs';

export const MARKETPLACE_NAME = 'shipline-machine';
export const PLUGIN_ID = `shipline@${MARKETPLACE_NAME}`;
export const LOCAL_SETTINGS = '.claude/settings.local.json';

// ---------- paths ----------

export function machinePaths() {
  const dir = machineDir();
  return {
    dir,
    config: machineConfigFile(),
    rules: machineRulesFile(),
    bin: path.join(dir, 'bin'),
    runHook: path.join(dir, 'bin', 'run-hook'),
    stage: path.join(dir, 'bin', 'stage'),
    qaRun: path.join(dir, 'bin', 'qa-run'),
    security: path.join(dir, 'security'),
    rulesNotice: path.join(dir, 'rules-notice.json'),
    plugin: path.join(dir, 'plugin'),
    contracts: path.join(dir, 'plugin', 'skills', 'shipline-workflow', 'contracts'),
    marketplace: dir,
    marketplaceFile: path.join(dir, '.claude-plugin', 'marketplace.json'),
    settings: path.join(dir, 'settings.json'),
    chatSettings: path.join(dir, 'chat-settings'),
    systemPrompt: path.join(dir, 'system-prompt.md'),
    systemPromptCommitted: path.join(dir, 'system-prompt-committed.md'),
    repos: path.join(dir, 'repos.json'),
    version: path.join(dir, 'version'),
  };
}

// ---------- rendering ----------

// A path as a shell word: left alone when it is plain, else single-quoted.
const shQuote = (p) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(p) ? p : `'${p.replace(/'/g, `'\\''`)}'`);
// The data folder ($SHIPLINE_HOME) as the model should read it: `~/...` when it is under the home folder, else the absolute path.
// (The default, ~/.shipline, stays as it is; the desktop app's is ~/Library/Application Support/Shipline.)
export function homeForModel() {
  const home = shiplineHome();
  const rel = path.relative(os.homedir(), home);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? `~/${rel.split(path.sep).join('/')}` : home;
}
// The same as the path in a permission rule: `~/...`, or `//abs/path` for an absolute path (a single `/` would be the project).
function homeForRule() {
  const m = homeForModel();
  return m.startsWith('~/') ? m : `/${m}`;
}
// A text as it can sit inside a JS string or template literal of any quote style.
const jsEscape = (t) => t.replace(/[\\'"`$]/g, (c) => `\\${c}`);

// Shipline's agents, read from the agent files the templates ship (so plan 4's agents join when their files exist).
const AGENTS = shippedAgents();

// The committed-repo wording of the templates' hook messages (run-hook.mjs, stage.mjs), which the app words for itself.
const UPDATE_HINT =
  "Update the workflow from the Shipline desktop app \\(All projects, the repo's ⋯ menu, Update workflow…\\), or ask whoever added Shipline to this repo to update it";
const UPDATE_RE_CRASH = new RegExp(`${UPDATE_HINT}, or fix \\.shipline/bin\\.`, 'g');
const UPDATE_RE = new RegExp(UPDATE_HINT, 'g');
const SETUP_RE =
  /Set the repo up from the Shipline desktop app \(Commit workflow to repo\), or ask whoever added Shipline to this repo to do it/g;
// Rewrites text written for a committed repo (the templates) for the machine setup. The replacement table, in order:
//   0. the hook messages' committed-repo wording ("Update the workflow from the Shipline desktop app...") -> app-side wording
//   1. `node .shipline/bin/stage.mjs`                  -> the stage wrapper (a command the model can run); `qa-run.mjs` likewise
//      `.claude/skills/shipline-workflow/security/`    -> <machine>/security/
//      `.claude/skills/shipline-workflow/contracts/`   -> <machine>/plugin/skills/shipline-workflow/contracts/ (the agents' contracts)
//   2. `.claude/skills/shipline-workflow/rules.md`     -> <machine>/rules.md
//   3. `.shipline/config.yml`                          -> <machine>/config.yml
//   4. `.shipline/bin/` (and a bare `.shipline/bin`)    -> <machine>/bin/
//   5. `Config lives in .shipline/ (config.yml)`       -> the machine folder (the CLAUDE.md block's wording)
//   6. the skills and agents Claude Code loads from a plugin are named with the plugin's prefix: `shipline-workflow` ->
//      `shipline:shipline-workflow`, `/shipline-setup` -> `/shipline:shipline-setup`, `the builder agent` ->
//      `the shipline:builder agent` (verified against claude 2.1.346: plugin skills and agents are listed that way).
// `code: true` is for the hook scripts: the inserted paths are escaped for a JS string.
export function renderMachineText(text, { code = false } = {}) {
  const p = machinePaths();
  const fit = (s) => (code ? jsEscape(s) : s);
  let out = String(text);
  const rep = (re, to) => {
    out = out.replace(re, typeof to === 'function' ? to : () => to);
  };
  // The store lives under this app's own data folder, not under ~/.shipline (the hook scripts keep their own literal).
  if (!code) rep(/~\/\.shipline(?![\w-])/g, homeForModel());
  // The committed-repo wording becomes the app-side wording; before the path rewrites below.
  rep(UPDATE_RE_CRASH, 'Open the Shipline app once to repair the setup.');
  rep(UPDATE_RE, 'Update the Shipline app');
  rep(SETUP_RE, 'Open the Shipline app once to repair the setup');
  rep(/node \.shipline\/bin\/stage\.mjs/g, fit(shQuote(p.stage)));
  rep(/node \.shipline\/bin\/qa-run\.mjs/g, fit(shQuote(p.qaRun)));
  rep(/\.claude\/skills\/shipline-workflow\/security\//g, fit(`${p.security}/`));
  rep(/\.claude\/skills\/shipline-workflow\/contracts\//g, fit(`${p.contracts}/`));
  rep(/\.claude\/skills\/shipline-workflow\/rules\.md/g, fit(p.rules));
  rep(/\.shipline\/config\.yml/g, fit(p.config));
  rep(/\.shipline\/bin\//g, fit(`${p.bin}/`));
  rep(/\.shipline\/bin(?![\w/])/g, fit(p.bin));
  rep(/Config lives in `\.shipline\/` \(config\.yml\)/g, fit(`Config lives in \`${p.dir}/\` (config.yml)`));
  rep(
    /(?<!^name: )(?<![\w:./'"-])(\/?)shipline-(workflow|setup)(?![\w-])/gm,
    (_m, slash, name) => `${slash}shipline:shipline-${name}`,
  );
  rep(
    new RegExp(`\\bthe (${AGENTS.join('|')}) agent`, 'g'),
    (_m, name) => `the shipline:${name} agent`,
  );
  rep(/\(qa-bug-hunter\)/g, '(shipline:qa-bug-hunter)');
  rep(new RegExp('`(' + AGENTS.join('|') + ')`', 'g'), (_m, name) => `\`shipline:${name}\``);
  return out;
}

// "a, b and c".
const listOf = (items) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);

// The CLAUDE.md block's text as a system prompt for chats: the block without its markers, worded for the machine setup.
export function renderSystemPrompt() {
  let text = claudeMdSection()
    .replace(/<!-- shipline:(start|end) -->\n?/g, '')
    .replace('This repo uses Shipline:', 'Shipline is set up on this machine (nothing is installed in this repo):')
    .replace(" or the Shipline desktop app's Settings", ' or the Shipline app (Setup)')
    .replace(' The hooks need Node 18+.', '');
  text = renderMachineText(text);
  return (
    text.trimEnd() +
    '\n- Shipline\'s agents and skills come from the `shipline` plugin, so they are named with its prefix: the skill is `shipline:shipline-workflow`; the agents are ' +
      listOf(AGENTS.map((a) => `\`shipline:${a}\``)) +
      '.\n' +
    '- If the user wants teammates to get this workflow, call commit_workflow (the `mcp__shipline_ui__commit_workflow` tool): the app shows the files, and on confirmation opens a pull request that adds the workflow to this repo.\n' +
    "- If this project's test, lint, build, dev or QA command is missing or can't work, call propose_commands (the `mcp__shipline_ui__propose_commands` tool) with the commands that fit it: the app shows them on a card, the user edits and saves them, and you carry on. Never ask the user to type commands into Settings, and never edit the project's saved commands yourself.\n" +
    '- At Verify, QA\'s test commands are approved with request_test_run and a large chat may be offered a fresh one with offer_fresh_chat (the `mcp__shipline_ui__request_test_run` and `mcp__shipline_ui__offer_fresh_chat` tools, no arguments): the workflow tells you when to call each.\n'
  );
}

// The settings passed to chats (and merged into .claude/settings.local.json by the terminal toggle): the template's hooks,
// each calling the run-hook wrapper, and the allow rule for the stage wrapper.
export function renderSettings() {
  const p = machinePaths();
  const t = templateSettings();
  const hooks = {};
  for (const [event, entries] of Object.entries(t.hooks)) {
    hooks[event] = entries.map((entry) => ({
      ...entry,
      hooks: entry.hooks.map((h) => {
        const m = /run-hook\.mjs" ([a-z-]+);/.exec(h.command);
        if (!m) throw new Error(`Unexpected hook command in settings-hooks.json: ${h.command}`);
        return { ...h, command: `${shQuote(p.runHook)} ${m[1]}` };
      }),
    }));
  }
  const allow = t.permissions.allow.map((r) =>
    r === 'Bash(node .shipline/bin/stage.mjs:*)'
      ? `Bash(${shQuote(p.stage)}:*)`
      : r === 'Bash(node .shipline/bin/qa-run.mjs:*)'
        ? `Bash(${shQuote(p.qaRun)}:*)`
        : r.replace(/^(Read|Edit)\(~\/\.shipline\/\*\*\)$/, (_m, tool) => `${tool}(${homeForRule()}/**)`),
  );
  return { permissions: { allow }, hooks };
}

// True for a hook entry that the machine settings added (it calls the run-hook wrapper).
const isMachineHookEntry = (entry) => JSON.stringify(entry).includes(machinePaths().runHook);

// ---------- rules.md and the security files: written once, then kept or moved on ----------

const SECURITY_SRC = path.join(TEMPLATES, 'claude', 'skills', 'shipline-workflow', 'security');
const RELEASED = path.join(path.dirname(fileURLToPath(import.meta.url)), 'released');
const OLD_RULES_HEADINGS = /^##[ \t]+(Explore|Test|Self-review)[ \t]*$/m;

const readText = (file) => {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
};

const securityFileNames = () => (existsSync(SECURITY_SRC) ? readdirSync(SECURITY_SRC).filter((n) => n.endsWith('.md')).sort() : []);

// rules.md: written when missing. A file written for the nine-step path (4.0.0 and 4.1.0 wrote the 3.1.0 text) becomes the new
// one when it is unedited; when it was edited, its edits are merged into the new one (marked "(review)") and
// rules-notice.json tells Settings to show a notice until it is dismissed. Anything else is the user's and stays.
function syncMachineRules(p) {
  const shipped = renderMachineText(
    readFileSync(path.join(TEMPLATES, 'claude', 'skills', 'shipline-workflow', 'rules.md'), 'utf8'),
  );
  const cur = readText(p.rules);
  if (cur === null) {
    writeIfMissing(p.rules, shipped);
    return;
  }
  if (cur === shipped) return;
  const previous = (readText(p.version) || '').trim();
  const oldVersion = previous !== '' && semverGt('4.2.0', previous);
  if (!oldVersion && !OLD_RULES_HEADINGS.test(cur)) return;
  const old = renderMachineText(readFileSync(path.join(RELEASED, 'rules-3.1.0.md'), 'utf8'));
  const r = mergeRules(cur, old, shipped);
  writeIfChanged(p.rules, r.text);
  if (r.merged) writeIfChanged(p.rulesNotice, JSON.stringify({ version: '4.2.0', at: new Date().toISOString() }) + '\n');
}

// <machine>/security/*.md: the shipped files worded for the machine. Written when missing; on a later launch replaced when
// the file is still what was written last time (.shipped.json holds the hash), kept when edited.
function syncSecurityFiles(p) {
  const recordFile = path.join(p.security, '.shipped.json');
  let record = {};
  try {
    record = JSON.parse(readFileSync(recordFile, 'utf8')) || {};
  } catch {
    record = {};
  }
  const next = {};
  for (const name of securityFileNames()) {
    const target = path.join(p.security, name);
    const shipped = renderMachineText(readFileSync(path.join(SECURITY_SRC, name), 'utf8'));
    const cur = readText(target);
    if (cur === null) writeIfMissing(target, shipped);
    else if (cur !== shipped && record[name] && sha256(cur) === record[name]) writeIfChanged(target, shipped);
    const now = readText(target);
    // Unedited (the shipped text, or the text written last time): remember it. Edited: forget, so it stays the user's.
    if (now === shipped || (record[name] && sha256(now) === record[name])) next[name] = sha256(now);
  }
  if (Object.keys(next).length || existsSync(recordFile)) writeIfChanged(recordFile, JSON.stringify(next, null, 2) + '\n');
}

// ---------- writing ----------

function writeIfChanged(file, data, mode) {
  let same = false;
  try {
    same = readFileSync(file).equals(Buffer.from(data));
  } catch {
    same = false;
  }
  if (!same) {
    mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, data, mode === undefined ? undefined : { mode });
    renameSync(tmp, file);
  }
  if (mode !== undefined) chmodSync(file, mode);
}

function writeIfMissing(file, data) {
  if (existsSync(file)) return false;
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, data, { flag: 'wx' });
  return true;
}

function walk(dir, base = dir) {
  const out = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(full, base));
    else out.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return out;
}

// Makes `dir` hold exactly `files` ({ relative path: text }): writes what changed, removes the rest.
function syncDir(dir, files) {
  for (const [rel, text] of Object.entries(files)) writeIfChanged(path.join(dir, rel), text);
  if (!existsSync(dir)) return;
  for (const rel of walk(dir)) if (!(rel in files)) rmSync(path.join(dir, rel), { force: true });
}

const sh = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

function wrapper({ runtime, script, missing }) {
  return `#!/bin/sh
# Written by Shipline (the Shipline app) on every launch. Do not edit.
APP=${sh(runtime)}
if [ ! -x "$APP" ]; then
${missing}
fi
# SHIPLINE_HOME: the hooks use the store of the app that wrote this wrapper.
ELECTRON_RUN_AS_NODE=1 SHIPLINE_MACHINE=1 SHIPLINE_HOME=${sh(shiplineHome())} exec "$APP" ${sh(script)} "$@"
`;
}

const HOOK_MISSING = `  printf '%s' '{"systemMessage":"Shipline'"'"'s app is missing; open it once to repair the setup."}'
  exit 0`;
const STAGE_MISSING = `  echo "Shipline's app is missing; open it once to repair the setup." >&2
  exit 1`;

// The machine config.yml a first launch writes: the shipped one, worded for the machine. plans_dir is false, so a task's plan
// stays in the task folder under ~/.shipline and nothing is written to the repo's working tree (set a folder to change that).
function machineConfigText() {
  return readFileSync(path.join(TEMPLATES, 'shipline', 'config.yml'), 'utf8')
    .replace(
      '# Shipline config. Edit by hand or run /shipline-setup in Claude Code.',
      '# Shipline machine config: applies to every repo opened in the Shipline app without installing. Edit it by hand or in the app (Setup).\n# `commands` below is not used: each repo has its own commands, set in the app (Setup, Commands).',
    )
    .replace('# plans_dir: docs/plans', 'plans_dir: false');
}

// Writes the machine folder. Run by the app's main process on every launch, before the server starts, so the folder always
// matches the bundled version and where the app is now. config.yml, rules.md and repos.json are the user's and are kept.
// `runtime` is the binary that runs the hooks (the app's own executable; `node` in tests).
export function materializeMachineSetup({ runtime }) {
  if (!runtime) throw new Error('materializeMachineSetup needs the runtime binary');
  const p = machinePaths();
  mkdirSync(p.dir, { recursive: true });
  clearChatSettings(); // leftovers of chats that were running when the app last stopped

  // The user's files.
  writeIfMissing(p.config, machineConfigText());
  syncMachineRules(p);
  syncSecurityFiles(p);

  // bin/: the hook scripts and the wrappers.
  const binSrc = path.join(TEMPLATES, 'shipline', 'bin');
  const bin = {};
  for (const name of readdirSync(binSrc)) {
    if (!name.endsWith('.mjs')) continue;
    bin[name] = renderMachineText(readFileSync(path.join(binSrc, name), 'utf8'), { code: true });
  }
  for (const [name, text] of Object.entries(bin)) writeIfChanged(path.join(p.bin, name), text);
  for (const name of readdirSync(p.bin)) if (!(name in bin) && name.endsWith('.mjs')) rmSync(path.join(p.bin, name), { force: true });
  writeIfChanged(
    p.runHook,
    wrapper({ runtime, script: path.join(p.bin, 'run-hook.mjs'), missing: HOOK_MISSING }),
    0o755,
  );
  writeIfChanged(
    p.stage,
    wrapper({ runtime, script: path.join(p.bin, 'stage.mjs'), missing: STAGE_MISSING }),
    0o755,
  );
  writeIfChanged(
    p.qaRun,
    wrapper({ runtime, script: path.join(p.bin, 'qa-run.mjs'), missing: STAGE_MISSING }),
    0o755,
  );

  // plugin/: Shipline's agents and skills.
  const plugin = {
    '.claude-plugin/plugin.json':
      JSON.stringify(
        {
          name: 'shipline',
          version: PACKAGE_VERSION,
          description: "Shipline's standard path: agents and skills (machine setup).",
          author: { name: 'Shipline' },
        },
        null,
        2,
      ) + '\n',
  };
  const claude = path.join(TEMPLATES, 'claude');
  for (const rel of walk(claude)) {
    plugin[rel] = renderMachineText(readFileSync(path.join(claude, rel), 'utf8'));
  }
  plugin['skills/shipline-workflow/rules.md'] = readFileSync(p.rules, 'utf8');
  // The security files are the machine's own copies (edited or not), like rules.md.
  for (const name of securityFileNames()) {
    const mine = readText(path.join(p.security, name));
    if (mine !== null) plugin[`skills/shipline-workflow/security/${name}`] = mine;
  }
  syncDir(p.plugin, plugin);

  writeIfChanged(
    p.marketplaceFile,
    JSON.stringify(
      {
        name: MARKETPLACE_NAME,
        description: "Shipline's machine setup, for the terminal toggle.",
        owner: { name: 'Shipline' },
        plugins: [
          {
            name: 'shipline',
            source: './plugin',
            description: "Shipline's standard path: agents and skills.",
          },
        ],
      },
      null,
      2,
    ) + '\n',
  );
  writeIfChanged(p.settings, JSON.stringify(renderSettings(), null, 2) + '\n');
  writeIfChanged(p.systemPrompt, renderSystemPrompt());
  writeIfChanged(p.systemPromptCommitted, renderCommittedSystemPrompt());
  writeIfChanged(p.version, `${PACKAGE_VERSION}\n`);
  return p;
}

// The server needs the machine folder before it opens a machine project. The app writes it at launch; a dev-cli `ui` that
// is asked to open one without the app having run writes it here (hooks then run with this process's own binary).
export function ensureMachineSetup() {
  const p = machinePaths();
  if (existsSync(path.join(p.bin, 'lib.mjs')) && existsSync(p.settings)) return p;
  return materializeMachineSetup({ runtime: process.execPath });
}

// Rewrites rules.md and its copy in the plugin (the user saved it in Setup).
export function writeMachineRules(text) {
  const p = machinePaths();
  writeIfChanged(p.rules, text);
  if (existsSync(p.plugin)) writeIfChanged(path.join(p.plugin, 'skills', 'shipline-workflow', 'rules.md'), text);
}

// ---------- the list of repos using the machine setup ----------

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function writeJson(file, value) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n');
  renameSync(tmp, file);
}

// The system prompt for a repo that also has Shipline committed (for terminal use): the same text and one paragraph that
// keeps Claude on the app's workflow.
export function renderCommittedSystemPrompt() {
  return (
    renderSystemPrompt().trimEnd() +
    "\n- This repo also has Shipline committed for terminal use. In this app, follow the app's workflow (the `shipline:` plugin skills and agents), not the Shipline block in the repo's CLAUDE.md, `.claude/skills/shipline-*` or `.shipline/bin`.\n"
  );
}

const isRepoEntry = (r) => r && typeof r === 'object' && typeof r.id === 'string' && typeof r.root === 'string';

// [{ id, root, group, addedAt, lastOpenedAt, worktreeOf?, chatWorktree? }] from repos.json (empty when it is missing or unreadable). Every root is
// marked as a machine root, so the task store is found under the current key.
export function readMachineRepos() {
  const data = readJson(machinePaths().repos);
  const repos = data && Array.isArray(data.repos) ? data.repos.filter(isRepoEntry) : [];
  for (const r of repos) markMachineRoot(r.root);
  return repos;
}

export const findMachineRepo = (id) => readMachineRepos().find((r) => r.id === id) || null;

function updateRepos(change) {
  const next = change(readMachineRepos());
  writeJson(machinePaths().repos, { version: 1, repos: next });
  return next;
}

// Adds the repo (or refreshes it) and stamps lastOpenedAt. -> the entry.
export function addMachineRepo(root) {
  const real = realRootOf(root);
  const now = new Date().toISOString();
  let entry = null;
  updateRepos((repos) => {
    const id = projectId(real);
    const old = repos.find((r) => r.id === id);
    entry = {
      id,
      root: real,
      group: gitCommonDir(real),
      addedAt: (old && old.addedAt) || now,
      lastOpenedAt: now,
    };
    return [...repos.filter((r) => r.id !== id), entry].sort((a, b) => a.root.localeCompare(b.root));
  });
  markMachineRoot(real);
  return entry;
}

// Adds a chat worktree of the app repo `mainId` to the app's own list (never the CLI's registry). `chatWorktree` is
// { chatId, branch, createdAt, start, copied }. -> the entry.
export function addMachineWorktree(root, mainId, chatWorktree) {
  const real = realRootOf(root);
  const now = new Date().toISOString();
  let entry = null;
  updateRepos((repos) => {
    const id = projectId(real);
    const old = repos.find((r) => r.id === id);
    entry = {
      id,
      root: real,
      group: gitCommonDir(real),
      addedAt: (old && old.addedAt) || now,
      lastOpenedAt: now,
      worktreeOf: mainId,
      chatWorktree,
    };
    return [...repos.filter((r) => r.id !== id), entry].sort((a, b) => a.root.localeCompare(b.root));
  });
  markMachineRoot(real);
  return entry;
}

export function touchMachineRepo(id) {
  let found = null;
  updateRepos((repos) =>
    repos.map((r) => {
      if (r.id !== id) return r;
      found = { ...r, lastOpenedAt: new Date().toISOString() };
      return found;
    }),
  );
  return found;
}

// Removes the repo from the list only (its store and its machine.json stay).
export function removeMachineRepo(id) {
  let removed = false;
  updateRepos((repos) => {
    removed = repos.some((r) => r.id === id);
    return repos.filter((r) => r.id !== id);
  });
  return removed;
}

// ---------- a repo's machine data (<store>/machine.json) ----------

const COMMAND_KEYS = ['test', 'lint', 'build', 'dev', 'qa'];
// The keys detection can find. `qa` is only ever set by hand (or by the card), so detection never touches it.
const DETECTED_KEYS = ['test', 'lint', 'build', 'dev'];
export const COMMAND_MAX_LENGTH = 500;

// { version: 1, commands, commandsEdited, terminal }; the defaults when the file is missing.
export function readMachineData(root) {
  markMachineRoot(root);
  const v = readJson(machineRepoFile(root));
  const commands = {};
  for (const k of COMMAND_KEYS) commands[k] = v && v.commands && typeof v.commands[k] === 'string' ? v.commands[k] : '';
  return {
    version: 1,
    commands,
    commandsEdited: Boolean(v && v.commandsEdited),
    terminal: Boolean(v && v.terminal),
  };
}

export function writeMachineData(root, data) {
  markMachineRoot(root);
  const commands = {};
  for (const k of COMMAND_KEYS) commands[k] = typeof data.commands[k] === 'string' ? data.commands[k].trim() : '';
  writeJson(machineRepoFile(root), {
    version: 1,
    commands,
    commandsEdited: Boolean(data.commandsEdited),
    terminal: Boolean(data.terminal),
  });
}

export const detectedCommands = (root) => ({ ...pickCommands(detectCommands(root)), qa: '' });

// The commands of data with what detection finds now, except `qa`: the QA command is never found, so it is carried over.
const detectedKeepingQa = (root, data) => ({ ...detectedCommands(root), qa: data.commands.qa });

// First open, and every later one while the commands were never edited: the commands are what detection finds now (the QA command stays).
export function refreshMachineData(root) {
  const data = readMachineData(root);
  if (!data.commandsEdited) data.commands = detectedKeepingQa(root, data);
  writeMachineData(root, data);
  return data;
}

// Sets the commands by hand (commandsEdited goes on when a command detection can find changes; saving only `qa` leaves detection on),
// or back to what is detected (`redetect`; the QA command stays).
export function setMachineCommands(root, { commands, redetect = false }) {
  const data = readMachineData(root);
  if (redetect) {
    data.commands = detectedKeepingQa(root, data);
    data.commandsEdited = false;
  } else {
    for (const k of COMMAND_KEYS) {
      if (typeof commands[k] !== 'string') continue;
      const v = commands[k].trim();
      if (DETECTED_KEYS.includes(k) && v !== data.commands[k]) data.commandsEdited = true;
      data.commands[k] = v;
    }
  }
  writeMachineData(root, data);
  return data;
}

// The guardrails' reason for a person at a form field: its first sentence, without the rail's name and how to change the rail.
function shortReason(reason) {
  const text = String(reason || '').replace(/\s+/g, ' ').trim().replace(/^Shipline rail \w+: /, '');
  const first = /^.*?\.(?= |$)/.exec(text);
  return first ? first[0] : `${text || 'it needs your OK'}.`;
}

// Why a command can't be saved, or null. One line, at most 500 characters, no control characters; the QA command must also pass
// the guardrails' Bash check (what qa-run.mjs does before it starts it), so a saved command is no surprise at run time.
export function commandProblem(root, key, value) {
  if (typeof value !== 'string') return 'It must be text.';
  const v = value.trim();
  if (!v) return null;
  if (v.length > COMMAND_MAX_LENGTH) return `It is longer than ${COMMAND_MAX_LENGTH} characters.`;
  if (/[\u0000-\u001f\u007f]/.test(v)) return 'It must be one line, with no control characters.';
  if (key === 'qa') {
    try {
      let cfg;
      try {
        cfg = loadMachineConfig(root);
      } catch {
        cfg = defaultConfig();
      }
      const d = bashDecision(v, makeMatchCtx(root, root, cfg));
      if (d.decision !== 'allow')
        return `The guardrails would stop QA from starting it: ${shortReason(d.reason)}`;
    } catch {
      // A check that can't be made does not block the save: qa-run.mjs checks again before it starts the command.
    }
  }
  return null;
}

// What a chat the app starts is given for a machine project: { settings, pluginDir, systemPrompt }. With the terminal toggle on,
// the hooks already come from the repo's .claude/settings.local.json, so `settings` is null (every hook would run twice).
export function machineChatFlags(root) {
  const p = machinePaths();
  return {
    settings: readMachineData(root).terminal ? null : p.settings,
    pluginDir: p.plugin,
    systemPrompt: hasCommittedShipline(root) ? p.systemPromptCommitted : p.systemPrompt,
  };
}

// ---------- the read rules of the skills a chat's agents are given ----------

// A character that means something inside a permission rule: a folder holding one gets no rule (Claude Code asks instead).
const RULE_SPECIAL = /[*?[\](){}!]/;
// Names that can't be turned into a rule path: more than this many are dropped (a task store is writable by a chat).
const MAX_SKILL_NAMES = 200;

// The personal skills the current settings and the project's unfinished tasks name: steps.skills of the machine config and
// manifest.skills (and, for a task from before it, the skills of its steps). Only names that pass isSkillName count.
function chosenSkillNames(root) {
  const names = new Set();
  const take = (list) => {
    if (!Array.isArray(list)) return;
    for (const n of list) if (names.size < MAX_SKILL_NAMES && isSkillName(n)) names.add(n);
  };
  const takeMap = (map) => {
    if (map && typeof map === 'object' && !Array.isArray(map)) for (const list of Object.values(map)) take(list);
  };
  try {
    const flow = loadMachineConfig(root).steps;
    takeMap(flow && flow.skills);
  } catch {
    // An unreadable config names no skills.
  }
  try {
    for (const t of readOpenTasks(root)) {
      const m = t.manifest;
      if (!m || typeof m !== 'object') continue;
      takeMap(m.skills);
      if (Array.isArray(m.steps)) for (const st of m.steps) if (st && typeof st === 'object') take(st.skills);
    }
  } catch {
    // Tasks that can't be read name no skills.
  }
  return [...names];
}

// The Read rules for the personal skills in `names`: one per skill folder, and one for its real path when that is different (a
// linked skill). A skill is dropped when its folder isn't directly under the personal skills folder, has no SKILL.md, or when the
// folder or its real path holds a rule character or is the home folder or a parent of it. -> [rule].
function skillReadRules(names) {
  const skillsDir = path.join(claudeConfigDir(), 'skills');
  // The home folder as named and as resolved: HOME can itself be a link.
  const homes = [os.homedir()];
  try {
    homes.push(realpathSync(homes[0]));
  } catch {
    // Only the named one.
  }
  const rules = [];
  const add = (dir) => {
    if (RULE_SPECIAL.test(dir) || !path.isAbsolute(dir)) return false;
    if (homes.some((h) => dir === h || h.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep))) return false;
    const rule = `Read(/${dir}/**)`;
    if (!rules.includes(rule)) rules.push(rule);
    return true;
  };
  for (const name of names) {
    if (!isSkillName(name)) continue;
    const dir = path.join(skillsDir, name);
    if (path.dirname(dir) !== skillsDir || !existsSync(path.join(dir, 'SKILL.md'))) continue;
    let real;
    try {
      real = realpathSync(dir);
    } catch {
      continue;
    }
    const before = rules.length;
    if (!add(dir)) continue;
    if (real !== dir && !add(real)) rules.length = before; // keep both or neither
  }
  return rules;
}

// The settings file one chat is started with, when it has personal skills to read: `Read(/<skill folder>/**)` for each personal
// skill named in the current steps.skills or in an unfinished task of the project (worked out at every chat start, so a setting
// changed by hand or by /shipline-setup, and a task started before a change, are covered). The file is the machine settings plus
// those rules; with the project's terminal toggle on it holds only the rules (the hooks already come from the project's
// settings.local.json), unless `full` (a chat worktree has no such file). -> the file's path, or null when there is nothing to
// allow or it can't be written (the chat then starts as it always did, and Claude Code asks). Remove it with removeChatSettings.
export function chatSettings(root, chatId, { full = false } = {}) {
  if (typeof chatId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(chatId)) return null;
  try {
    const rules = skillReadRules(chosenSkillNames(root));
    if (!rules.length) return null;
    const p = machinePaths();
    const own = full || !readMachineData(root).terminal;
    const base = own ? readJson(p.settings) : null;
    const settings = base && typeof base === 'object' && !Array.isArray(base) ? base : {};
    const perms = settings.permissions && typeof settings.permissions === 'object' && !Array.isArray(settings.permissions) ? settings.permissions : {};
    settings.permissions = { ...perms, allow: [...(Array.isArray(perms.allow) ? perms.allow : []), ...rules] };
    const file = path.join(p.chatSettings, `${chatId}.json`);
    mkdirSync(p.chatSettings, { recursive: true });
    writeIfChanged(file, JSON.stringify(settings, null, 2) + '\n', 0o600);
    return file;
  } catch (e) {
    log('chat-settings-failed', { chatId, message: e && e.message });
    return null;
  }
}

// Removes one chat's settings file (when its process ended). Never throws.
export function removeChatSettings(chatId) {
  if (typeof chatId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(chatId)) return;
  try {
    rmSync(path.join(machinePaths().chatSettings, `${chatId}.json`), { force: true });
  } catch {
    // Already gone, or not ours to remove.
  }
}

// Removes the settings files no chat uses: run when the app starts, before any chat does.
export function clearChatSettings() {
  try {
    rmSync(machinePaths().chatSettings, { recursive: true, force: true });
  } catch {
    // Nothing to remove.
  }
}

// True when the repo has Shipline committed (a CLI install): its .shipline/config.yml exists.
export const hasCommittedShipline = (root) => existsSync(path.join(root, '.shipline', 'config.yml'));

// True when that committed Shipline is older than 4.1.0 (or legacy), so its hooks don't step aside in the app's chats.
export function committedOlder(root) {
  if (!hasCommittedShipline(root)) return false;
  const v = readRepoVersion(root);
  return Boolean(v.legacy) || !v.package || semverGt('4.1.0', v.package);
}

// ---------- the terminal toggle ----------

function parseLocalSettings(text) {
  if (text === null || text.trim() === '') return {};
  let v;
  try {
    v = JSON.parse(text);
  } catch (e) {
    throw new Error(`${LOCAL_SETTINGS} is not valid JSON (${e.message}). Fix it first; nothing was written.`);
  }
  if (v === null || typeof v !== 'object' || Array.isArray(v))
    throw new Error(`${LOCAL_SETTINGS} is not a JSON object; nothing was written.`);
  return v;
}

const asObj = (v) => (v !== null && typeof v === 'object' && !Array.isArray(v) ? v : null);

// Adds the machine hooks, allow rule, marketplace and plugin to a parsed settings object; other keys are kept.
export function addMachineToSettings(settings) {
  const mine = renderSettings();
  const hooks = asObj(settings.hooks) || {};
  for (const [event, entries] of Object.entries(mine.hooks)) {
    const current = Array.isArray(hooks[event]) ? hooks[event] : [];
    const have = new Set(current.map((e) => JSON.stringify(e)));
    hooks[event] = [...current, ...entries.filter((e) => !have.has(JSON.stringify(e)))];
  }
  settings.hooks = hooks;
  const perms = asObj(settings.permissions) || {};
  const allow = Array.isArray(perms.allow) ? perms.allow : [];
  perms.allow = [...allow, ...mine.permissions.allow.filter((r) => !allow.includes(r))];
  settings.permissions = perms;
  settings.extraKnownMarketplaces = {
    ...(asObj(settings.extraKnownMarketplaces) || {}),
    [MARKETPLACE_NAME]: { source: { source: 'directory', path: machinePaths().marketplace } },
  };
  settings.enabledPlugins = { ...(asObj(settings.enabledPlugins) || {}), [PLUGIN_ID]: true };
  return settings;
}

// Removes exactly what addMachineToSettings added, then the containers that are left empty.
export function removeMachineFromSettings(settings) {
  const mine = renderSettings();
  const hooks = asObj(settings.hooks);
  if (hooks) {
    for (const event of Object.keys(hooks)) {
      if (!Array.isArray(hooks[event])) continue;
      const kept = hooks[event].filter((e) => !isMachineHookEntry(e));
      if (kept.length) hooks[event] = kept;
      else delete hooks[event];
    }
    if (Object.keys(hooks).length === 0) delete settings.hooks;
  }
  const perms = asObj(settings.permissions);
  if (perms && Array.isArray(perms.allow)) {
    const drop = new Set(mine.permissions.allow);
    const kept = perms.allow.filter((r) => !drop.has(r));
    if (kept.length) perms.allow = kept;
    else delete perms.allow;
    if (Object.keys(perms).length === 0) delete settings.permissions;
  }
  for (const [key, name] of [
    ['extraKnownMarketplaces', MARKETPLACE_NAME],
    ['enabledPlugins', PLUGIN_ID],
  ]) {
    const o = asObj(settings[key]);
    if (!o) continue;
    delete o[name];
    if (Object.keys(o).length === 0) delete settings[key];
  }
  return settings;
}

const readIfExists = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : null);

function gitOut(root, args) {
  try {
    return execFileSync('git', args, { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
  } catch {
    return null;
  }
}

// Is .claude/settings.local.json already ignored by git (`git check-ignore`)?
function localSettingsIgnored(root) {
  try {
    execFileSync('git', ['check-ignore', '-q', LOCAL_SETTINGS], { cwd: root, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

// The repo's .git/info/exclude (the shared one, also for a linked worktree), or null outside git.
function excludeFile(root) {
  const out = gitOut(root, ['rev-parse', '--git-path', 'info/exclude']);
  return out ? path.resolve(root, out) : null;
}

// The toggle's plan, reading files and writing nothing:
// { file, before, after (null = the file is deleted), exclude: { file, line } | null, unchanged }.
export function planTerminal(root, on) {
  const file = path.join(root, LOCAL_SETTINGS);
  const before = readIfExists(file);
  const settings = parseLocalSettings(before);
  const next = on ? addMachineToSettings(settings) : removeMachineFromSettings(settings);
  let after;
  if (!on && Object.keys(next).length === 0) after = null;
  else after = JSON.stringify(next, null, 2) + '\n';
  const exclude = on && !localSettingsIgnored(root) ? { file: excludeFile(root), line: LOCAL_SETTINGS } : null;
  return {
    file,
    before,
    after,
    exclude: exclude && exclude.file ? exclude : null,
    unchanged: after === before || (after === null && before === null),
  };
}

export function applyTerminal(root, on) {
  const plan = planTerminal(root, on);
  if (plan.after === null) rmSync(plan.file, { force: true });
  else if (plan.after !== plan.before) {
    mkdirSync(path.dirname(plan.file), { recursive: true });
    writeFileSync(plan.file, plan.after);
  }
  if (plan.exclude) {
    const text = readIfExists(plan.exclude.file) ?? '';
    if (!text.split(/\r?\n/).includes(plan.exclude.line)) {
      mkdirSync(path.dirname(plan.exclude.file), { recursive: true });
      appendFileSync(plan.exclude.file, `${text === '' || text.endsWith('\n') ? '' : '\n'}${plan.exclude.line}\n`);
    }
  }
  const data = readMachineData(root);
  data.terminal = on;
  writeMachineData(root, data);
  return plan;
}

// Is the toggle's work still in the repo? False when the toggle is on but the settings file lost it (deleted by hand).
export function terminalApplied(root) {
  try {
    const s = parseLocalSettings(readIfExists(path.join(root, LOCAL_SETTINGS)));
    const plugins = asObj(s.enabledPlugins);
    const hooks = asObj(s.hooks);
    return Boolean(
      plugins &&
        plugins[PLUGIN_ID] === true &&
        hooks &&
        Object.values(hooks).some((list) => Array.isArray(list) && list.some(isMachineHookEntry)),
    );
  } catch {
    return false;
  }
}

// ---------- opening a folder ----------

// The git root of a folder (a machine project is always a whole repo), or null.
export const machineRootFor = (dir) => {
  const top = gitRootOf(dir);
  return top ? realRootOf(top) : null;
};

export function isDirectory(dir) {
  try {
    return statSync(dir).isDirectory();
  } catch {
    return false;
  }
}
