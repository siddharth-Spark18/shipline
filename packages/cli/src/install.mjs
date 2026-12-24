// What `shipline init` and the browser install screen share: what an install writes (no choices: detected commands and
// the default files), the plan for it (which reads files and writes nothing), and the all-or-nothing write.
// Node 22+, no dependencies.
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { detectEol, isInside, parseYaml, toEol } from '../templates/shipline/bin/lib.mjs';
import { INTERFACE } from './interface.mjs';
import {
  CLAUDE_MD_KEY, HOOK_MARK, PACKAGE_VERSION, SETTINGS_KEY, START, VERSION_FILE, TEMPLATES, canonicalSettingsPart,
  claudeMdBlock, claudeMdSection, isShiplineHookEntry, ownedTemplateFiles, sha256, templateFiles, templateSettings,
} from './hashes.mjs';
import { detectCommands } from './detect-commands.mjs';
import { detectUi } from './detect-ui.mjs';
import { configLayout } from './setup-schema.mjs';
import { storeDirFor } from './store.mjs';
import { emitConfig } from './yaml-emit.mjs';

function readIfExists(file) {
  return existsSync(file) ? readFileSync(file, 'utf8') : null;
}

// Parses and checks .claude/settings.json (text may be null or empty).
export function parseSettings(existingText) {
  let settings = {};
  if (existingText !== null && existingText.trim() !== '') {
    try {
      settings = JSON.parse(existingText);
    } catch (e) {
      throw new Error(`.claude/settings.json is not valid JSON (${e.message}). Fix it first; nothing was written.`);
    }
    if (settings === null || typeof settings !== 'object' || Array.isArray(settings)) {
      throw new Error('.claude/settings.json is not a JSON object; nothing was written.');
    }
  }
  if (settings.hooks === undefined) settings.hooks = {};
  if (settings.hooks === null || typeof settings.hooks !== 'object' || Array.isArray(settings.hooks)) {
    throw new Error('.claude/settings.json has a "hooks" value that is not an object; nothing was written.');
  }
  if (settings.permissions !== undefined && (settings.permissions === null || typeof settings.permissions !== 'object' || Array.isArray(settings.permissions))) {
    throw new Error('.claude/settings.json has a "permissions" value that is not an object; nothing was written.');
  }
  if (settings.permissions && settings.permissions.allow !== undefined && !Array.isArray(settings.permissions.allow)) {
    throw new Error('.claude/settings.json permissions.allow is not an array; nothing was written.');
  }
  for (const event of Object.keys(settings.hooks)) {
    if (!Array.isArray(settings.hooks[event])) {
      throw new Error(`.claude/settings.json hooks.${event} is not an array; nothing was written.`);
    }
  }
  return settings;
}

// Adds Shipline's hook entries and allow rules to the parsed settings. With replace: true (upgrade),
// Shipline's existing hook entries are swapped for the template's in place; without it they are appended.
// Other entries and existing allow rules are left alone, and no rule is added twice.
export function mergeSettingsObject(settings, template, { replace = false } = {}) {
  for (const [event, entries] of Object.entries(template.hooks)) {
    const current = settings.hooks[event] === undefined ? [] : settings.hooks[event];
    if (!Array.isArray(current)) {
      throw new Error(`.claude/settings.json hooks.${event} is not an array; nothing was written.`);
    }
    if (replace && current.some(isShiplineHookEntry)) {
      const next = [];
      let placed = false;
      for (const e of current) {
        if (!isShiplineHookEntry(e)) next.push(e);
        else if (!placed) {
          next.push(...entries);
          placed = true;
        }
      }
      settings.hooks[event] = next;
    } else {
      settings.hooks[event] = [...current, ...entries];
    }
  }
  const rules = (template.permissions && template.permissions.allow) || [];
  if (rules.length) {
    if (!settings.permissions) settings.permissions = {};
    const allow = settings.permissions.allow || [];
    settings.permissions.allow = [...allow, ...rules.filter((r) => !allow.includes(r))];
  }
  return settings;
}

function mergeSettings(existingText, template) {
  return JSON.stringify(mergeSettingsObject(parseSettings(existingText), template), null, 2) + '\n';
}

function hasShiplineHooks(settingsText) {
  return settingsText !== null && settingsText.includes(HOOK_MARK);
}

// ---------- what an install writes ----------

const AGENT_PATH = (name) => `.claude/agents/${name}.md`;
const ID_RE = /^[A-Za-z0-9_-]+$/;
const COMMAND_KEYS = ['test', 'lint', 'build'];
// What config.yml's `commands` gets: the check commands plus `dev` (the Preview tab's; `check` never runs it) and `qa` (a separate
// copy of the app for QA; detection never finds it, so it is only filled in from the app's saved commands).
const CONFIG_COMMAND_KEYS = [...COMMAND_KEYS, 'dev', 'qa'];
const pickCommands = (detected) => Object.fromEntries(CONFIG_COMMAND_KEYS.map((k) => [k, (detected && detected[k]) || '']));
// The agent that only makes sense for UI work: installed only when a UI is detected.
export const UI_AGENT = 'wireframe-proposer';

// Names of the *.md files / folders directly under dir (empty when it doesn't exist).
export function listNames(dir, { dirs = false } = {}) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => (dirs ? e.isDirectory() : e.isFile() && e.name.endsWith('.md')))
    .map((e) => (dirs ? e.name : e.name.slice(0, -3)))
    .filter((n) => ID_RE.test(n))
    .sort();
}

// The default order of Shipline's agents (the order of the Steps tab's roles).
const AGENT_ORDER = ['planner', 'researcher', 'debugger', 'wireframe-proposer', 'plan-reviewer', 'qa-bug-hunter', 'builder', 'docs-writer', 'reviewer', 'security-reviewer'];
export function shippedAgents() {
  const names = listNames(path.join(TEMPLATES, 'claude', 'agents'));
  return [...AGENT_ORDER.filter((n) => names.includes(n)), ...names.filter((n) => !AGENT_ORDER.includes(n))];
}

// The `description:` line of a markdown file's front matter ('' when absent or the file can't be read).
export function frontmatterDescription(file) {
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return '';
  }
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  const m = fm && /^description:\s*(.*)$/m.exec(fm[1]);
  return m ? m[1].trim().replace(/^['"]|['"]$/g, '') : '';
}

// The `description:` line of a shipped agent's front matter ('' when absent).
export function agentDescription(name) {
  return frontmatterDescription(path.join(TEMPLATES, 'claude', 'agents', `${name}.md`));
}

// Shipline's shipped skills: the plugin's templates/claude/skills/<name>/SKILL.md, with their descriptions.
export function shippedSkills() {
  return listNames(path.join(TEMPLATES, 'claude', 'skills'), { dirs: true }).map((name) => ({
    name,
    description: frontmatterDescription(path.join(TEMPLATES, 'claude', 'skills', name, 'SKILL.md')),
  }));
}

// What `.shipline/config.yml` (a team file) and the merge targets say about this folder.
// 'installed': config.yml exists. 'partial': no config, but the CLAUDE.md block or Shipline's hooks are there.
// 'clean': none of these. found lists what a partial install has.
export function installState(root) {
  if (existsSync(path.join(root, '.shipline', 'config.yml'))) return { state: 'installed', found: [] };
  const claudeMd = readIfExists(path.join(root, 'CLAUDE.md'));
  const settingsText = readIfExists(path.join(root, '.claude', 'settings.json'));
  const found = [];
  if (claudeMd && claudeMd.includes(START)) found.push('claude-md-block');
  if (hasShiplineHooks(settingsText)) found.push('hooks');
  return { state: found.length ? 'partial' : 'clean', found };
}

// What the repo already has, and what this install would do: the detected commands, whether a UI is detected, the agents
// that would be installed (all of Shipline's, the UI agent only with a UI) and the repo's own agents and skills.
export function installInfo(root) {
  const agents = shippedAgents();
  const uiDetected = detectUi(root).ui;
  const { state, found } = installState(root);
  return {
    agents,
    installAgents: agents.filter((a) => a !== UI_AGENT || uiDetected),
    repoAgents: listNames(path.join(root, '.claude', 'agents')),
    repoSkills: listNames(path.join(root, '.claude', 'skills'), { dirs: true }),
    detected: detectCommands(root),
    uiDetected,
    state,
    found,
  };
}

// A config.yml text with `commands` (test, lint, build, dev, qa) filled in; left as it is when none is set.
export function fillCommands(text, detected) {
  const commands = pickCommands(detected);
  if (!CONFIG_COMMAND_KEYS.some((k) => commands[k])) return text;
  const model = parseYaml(text) || {};
  model.commands = commands;
  return emitConfig(model, { layout: configLayout(), raw: text });
}

// The text of config.yml for an install: the shipped file, with the detected commands filled in.
const configText = (from, detected) => fillCommands(readFileSync(from, 'utf8'), detected);

const RULES_PATH = '.claude/skills/shipline-workflow/rules.md';

// The files to write for an install: [{ to, data (Buffer), hash? }]. A Shipline agent whose name the repo already uses
// stays the team's (it is recorded as excluded); the UI agent is left out without a detected UI.
// source ({ config, rules }, texts): written in place of the shipped config.yml and rules.md (the workflow export writes the
// app's own). rules.md is still recorded in VERSION by the shipped file's hash (`hash`), so a later upgrade sees it as edited.
function planWrites(info, source) {
  const writes = [];
  for (const f of templateFiles()) {
    let m;
    if ((m = /^\.claude\/agents\/([^/]+)\.md$/.exec(f.to))) {
      if (!info.installAgents.includes(m[1]) || info.repoAgents.includes(m[1])) continue;
      writes.push({ to: f.to, data: readFileSync(f.from) });
    } else if (f.to === '.shipline/config.yml') {
      const text = source && typeof source.config === 'string' ? source.config : configText(f.from, info.detected);
      writes.push({ to: f.to, data: Buffer.from(text) });
    } else if (f.to === RULES_PATH && source && typeof source.rules === 'string') {
      writes.push({ to: f.to, data: Buffer.from(source.rules), hash: sha256(readFileSync(f.from)) });
    } else writes.push({ to: f.to, data: readFileSync(f.from) });
  }
  return writes;
}

// "Next step" text, as lines (terminal and UI show the same).
export function nextSteps() {
  return [
    'Next step',
    '  Commit the setup (git add .shipline .claude CLAUDE.md && git commit -m "Add Shipline"), open Claude Code in this folder (`claude`)',
    '  and trust it when asked, so the hooks run, then ask for a change: Shipline guides it along the standard path.',
    '  To tailor the rules to this repo, run /shipline-setup in Claude Code (or Setup in the Shipline app).',
  ];
}

// Shipline's agent files the team doesn't get from us: the UI agent without a UI, and the ones whose name the repo uses.
function excludedPaths(info) {
  return info.agents.filter((a) => !info.installAgents.includes(a) || info.repoAgents.includes(a)).map(AGENT_PATH).sort();
}

// The plan for an install. Reads files, writes nothing.
// -> { writes: [{ to, data }], settings: { before, after }, claudeMd: { before, after }, excluded, collisions, mergeError }.
// before is the current text (null when the file is missing); after is null when mergeError is set
// (.claude/settings.json can't be merged).
export function planInstall(root, info, { source = null } = {}) {
  const settingsFile = path.join(root, '.claude', 'settings.json');
  const claudeMdFile = path.join(root, 'CLAUDE.md');
  const settingsText = readIfExists(settingsFile);
  const claudeMd = readIfExists(claudeMdFile);

  const writes = planWrites(info, source);
  const collisions = [];
  for (const f of [...writes, { to: VERSION_FILE }]) {
    const abs = path.join(root, f.to);
    if (existsSync(abs)) {
      collisions.push(f.to);
      continue;
    }
    // A parent that exists as a file would also make the write fail.
    let p = path.dirname(abs);
    while (isInside(root, p) && p !== root) {
      if (existsSync(p) && !lstatSync(p).isDirectory()) {
        collisions.push(path.relative(root, p));
        break;
      }
      p = path.dirname(p);
    }
  }
  for (const [file, label] of [[settingsFile, '.claude/settings.json'], [claudeMdFile, 'CLAUDE.md']]) {
    if (existsSync(file) && lstatSync(file).isDirectory()) collisions.push(label);
  }

  let newSettings = null;
  let mergeError = null;
  try {
    newSettings = mergeSettings(settingsText, templateSettings());
  } catch (e) {
    mergeError = e.message;
  }
  const section = claudeMdSection();
  const newClaudeMd = claudeMd === null ? section : toEol(claudeMd.replace(/\s*$/, '\n\n') + section, detectEol(claudeMd));

  return {
    writes,
    settings: { before: settingsText, after: newSettings },
    claudeMd: { before: claudeMd, after: newClaudeMd },
    excluded: excludedPaths(info),
    collisions: [...new Set(collisions)],
    mergeError,
  };
}

const codedError = (code, message, details) => Object.assign(new Error(message), { code, details });

const hashOrNull = (text) => (text === null ? null : sha256(text));

// The hashes of the merge targets, for the "did the repo change since Review" check.
export function baseHashes(root) {
  return {
    settings: hashOrNull(readIfExists(path.join(root, '.claude', 'settings.json'))),
    claudeMd: hashOrNull(readIfExists(path.join(root, 'CLAUDE.md'))),
  };
}

// Writes a plan, rolling back on failure so a half-written install never remains. With base ({ settings, claudeMd }
// hashes), first re-checks the repo and throws, writing nothing, an error with code:
//   'installed' (something installed meanwhile), 'changed' (a merge target differs from base), or 'collision'
//   (a path to create now exists). 'store' means the store isn't writable (also nothing written); 'write-failed'
//   means a write failed and everything was rolled back.
// store: false skips the store check (the workflow export writes into a temporary worktree and never makes a task store).
export function applyInstall(root, plan, { base = null, store = true } = {}) {
  if (base) {
    if (installState(root).state !== 'clean') throw codedError('installed', 'Shipline was installed here in the meantime');
    const now = baseHashes(root);
    const changed = [];
    if (now.settings !== base.settings) changed.push('.claude/settings.json');
    if (now.claudeMd !== base.claudeMd) changed.push('CLAUDE.md');
    if (changed.length) throw codedError('changed', 'A file changed since it was reviewed', { paths: changed });
    const taken = [...plan.writes, { to: VERSION_FILE }].filter((f) => existsSync(path.join(root, f.to))).map((f) => f.to);
    if (taken.length) throw codedError('collision', 'These paths already exist', { paths: taken });
  }
  // The store must be writable before anything is installed (SHIPLINE_HOME, or ~/.shipline).
  if (store) {
    try {
      storeDirFor(root, INTERFACE); // VERSION isn't written yet: this install is the current interface
    } catch (e) {
      throw codedError('store', e.message);
    }
  }

  const settingsFile = path.join(root, '.claude', 'settings.json');
  const claudeMdFile = path.join(root, 'CLAUDE.md');
  const created = [];
  const written = {};
  try {
    for (const f of plan.writes) {
      const abs = path.join(root, f.to);
      mkdirSync(path.dirname(abs), { recursive: true });
      writeFileSync(abs, f.data, { flag: 'wx' });
      created.push(abs);
      written[f.to] = f.hash || sha256(f.data);
    }
    mkdirSync(path.dirname(settingsFile), { recursive: true });
    writeFileSync(settingsFile, plan.settings.after);
    writeFileSync(claudeMdFile, plan.claudeMd.after);
    // Last write: if anything above failed, VERSION is never written.
    const versionAbs = path.join(root, VERSION_FILE);
    const owned = new Set(ownedTemplateFiles().map((f) => f.to));
    const fileHashes = Object.fromEntries(Object.entries(written).filter(([to]) => owned.has(to)));
    fileHashes[CLAUDE_MD_KEY] = sha256(claudeMdBlock(plan.claudeMd.after));
    fileHashes[SETTINGS_KEY] = sha256(canonicalSettingsPart(JSON.parse(plan.settings.after)));
    writeFileSync(versionAbs, versionText(fileHashes, plan.excluded), { flag: 'wx' });
    created.push(versionAbs);
  } catch (e) {
    for (const abs of created) rmSync(abs, { force: true });
    if (plan.settings.before === null) rmSync(settingsFile, { force: true });
    else writeFileSync(settingsFile, plan.settings.before);
    if (plan.claudeMd.before === null) rmSync(claudeMdFile, { force: true });
    else writeFileSync(claudeMdFile, plan.claudeMd.before);
    throw codedError('write-failed', e.message);
  }
  return { written: Object.keys(written) };
}

function versionText(fileHashes, excluded) {
  const files = Object.fromEntries(Object.entries(fileHashes).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  return JSON.stringify({ package: PACKAGE_VERSION, interface: INTERFACE, files, excluded: [...excluded].sort() }, null, 2) + '\n';
}

export { pickCommands, COMMAND_KEYS, RULES_PATH };
