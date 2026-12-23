// The user's own agents and skills, for the pickers of Settings > Workflow > Steps: names and descriptions of
// <folder>/agents/*.md and <folder>/skills/*/SKILL.md, where the folder is the personal one (CLAUDE_CONFIG_DIR or ~/.claude)
// or a project's .claude. Reads names and the front matter's `description:` only; a file over 256 KB or unreadable is skipped.
// A project's folders are scanned without following a symlink out of them (the realpath of each entry must stay inside).
// Node 22+, no dependencies.
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SKILL_NAME_RE, isInside } from '../../templates/shipline/bin/lib.mjs';

export const MAX_FILE_BYTES = 256 * 1024;
export const MAX_DESCRIPTION = 200;

// The personal folder: CLAUDE_CONFIG_DIR when set, else ~/.claude (read on every call so tests can change it).
export const personalDir = () =>
  process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');

// The `description:` of a markdown file's front matter, cut to MAX_DESCRIPTION; null when the file is too large or unreadable
// (the caller skips it), '' when it has none. A block scalar (`description: >`) is joined into one line.
export function readDescription(file) {
  let text;
  try {
    if (statSync(file).size > MAX_FILE_BYTES) return null;
    text = readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  if (!fm) return '';
  const lines = fm[1].split(/\r?\n/);
  const at = lines.findIndex((l) => /^description:/.test(l));
  if (at < 0) return '';
  let value = lines[at].replace(/^description:\s*/, '').trim();
  if (/^[>|][+-]?$/.test(value)) {
    const body = [];
    for (const l of lines.slice(at + 1)) {
      if (/^\s+\S/.test(l)) body.push(l.trim());
      else if (l.trim() === '' && body.length) body.push('');
      else break;
    }
    value = body.join(' ').replace(/\s+/g, ' ').trim();
  }
  value = value.replace(/^['"]|['"]$/g, '');
  return value.length > MAX_DESCRIPTION ? value.slice(0, MAX_DESCRIPTION) : value;
}

// The tools an agent file lists in its `tools:` front matter line (a comma list, a [list] or a `- item` block): an array of names, or
// null when the file has no such line or can't be read (all tools). Same reading as stage.mjs's agentCanRead.
export function readTools(file) {
  let text;
  try {
    if (statSync(file).size > MAX_FILE_BYTES) return null;
    text = readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const fm = text.replace(/\r\n?/g, '\n').match(/^---\n([\s\S]*?)\n---/);
  if (!fm) return null;
  const lines = fm[1].split('\n');
  const at = lines.findIndex((l) => /^tools\s*:/.test(l));
  if (at < 0) return null;
  let value = lines[at].replace(/^tools\s*:/, '');
  for (let i = at + 1; i < lines.length && /^\s*-\s/.test(lines[i]); i++)
    value += ` ${lines[i].replace(/^\s*-\s*/, '')}`;
  return value
    .replace(/[\[\]'"]/g, '')
    .split(/[\s,]+/)
    .filter(Boolean);
}

// Can an agent with these tools (readTools) open files? No line, an empty one, Read or * all say yes.
export const canReadFiles = (tools) =>
  tools === null || tools.length === 0 || tools.includes('Read') || tools.includes('*');

const isLinkFile = (file) => {
  try {
    return lstatSync(file).isSymbolicLink();
  } catch {
    return false;
  }
};

// Is the folder itself (agents/ or skills/) a link, so that everything in it really lives elsewhere?
function folderLinked(dir) {
  try {
    return realpathSync(dir) !== path.join(realpathSync(path.dirname(dir)), path.basename(dir));
  } catch {
    return false;
  }
}

// The real path of `file` when it is inside `base` (a real path), else null.
function contained(base, file) {
  try {
    const real = realpathSync(file);
    return real === base || isInside(base, real) ? real : null;
  } catch {
    return null;
  }
}

function entries(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

// [{ name, description, tools, canRead, link }] of <dir>/*.md, sorted by name. contain: skip an entry that resolves outside <dir>.
// tools: the names on its `tools:` line, or null (no line: all tools). link: the file, or the folder it is in, is a link.
export function scanAgents(dir, { contain = false, exclude = [] } = {}) {
  let base = null;
  if (contain) {
    try {
      base = realpathSync(dir);
    } catch {
      return [];
    }
  }
  const out = [];
  const dirIsLink = folderLinked(dir);
  for (const e of entries(dir)) {
    if (!e.name.endsWith('.md')) continue;
    const name = e.name.slice(0, -3);
    if (!SKILL_NAME_RE.test(name) || exclude.includes(name)) continue;
    const file = path.join(dir, e.name);
    const real = base ? contained(base, file) : file;
    if (!real) continue;
    let isFile = false;
    try {
      isFile = statSync(real).isFile();
    } catch {
      isFile = false;
    }
    if (!isFile) continue;
    const description = readDescription(real);
    if (description === null) continue;
    const tools = readTools(real);
    out.push({
      name,
      description,
      tools,
      canRead: canReadFiles(tools),
      link: dirIsLink || e.isSymbolicLink(),
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

// [{ name, description, link }] of <dir>/<name>/SKILL.md, sorted by name.
export function scanSkills(dir, { contain = false, exclude = (n) => false } = {}) {
  let base = null;
  if (contain) {
    try {
      base = realpathSync(dir);
    } catch {
      return [];
    }
  }
  const out = [];
  const dirIsLink = folderLinked(dir);
  for (const e of entries(dir)) {
    const name = e.name;
    if (!SKILL_NAME_RE.test(name) || exclude(name)) continue;
    const file = path.join(dir, name, 'SKILL.md');
    if (!existsSync(file)) continue;
    const real = base ? contained(base, file) : file;
    if (!real) continue;
    const description = readDescription(real);
    if (description === null) continue;
    out.push({
      name,
      description,
      link: dirIsLink || e.isSymbolicLink() || isLinkFile(file),
    });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export const personalLists = () => ({
  agents: scanAgents(path.join(personalDir(), 'agents')),
  skills: scanSkills(path.join(personalDir(), 'skills')),
});

// One project's own agents and skills; Shipline's own (its agent files, the shipline-* skills) are left out.
export function projectLists(root, shippedNames) {
  return {
    agents: scanAgents(path.join(root, '.claude', 'agents'), {
      contain: true,
      exclude: shippedNames,
    }),
    skills: scanSkills(path.join(root, '.claude', 'skills'), {
      contain: true,
      exclude: (n) => n.startsWith('shipline-'),
    }),
  };
}
