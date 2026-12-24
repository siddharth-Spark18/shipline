// Checks for the file the setup screen edits (config.yml), plus the shipped layout the writer keeps.
// Node 22+, no dependencies.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CHAT_AGENT, CHAT_ROLES, MODEL_ROLES, validateFlow } from '../templates/shipline/bin/lib.mjs';

const TEMPLATES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'templates', 'shipline');
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

export const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
export const err = (p, message) => ({ path: p, message });
export const warn = (p, message) => ({ path: p, message, severity: 'warning' });

// Every string, anywhere in the model, must be representable on one line.
export function lineBreakErrors(value, p, out) {
  if (typeof value === 'string') {
    if (CONTROL_RE.test(value)) out.push(err(p, 'line breaks are not allowed here'));
  } else if (Array.isArray(value)) {
    value.forEach((v, i) => lineBreakErrors(v, `${p}[${i}]`, out));
  } else if (isObj(value)) {
    for (const [k, v] of Object.entries(value)) lineBreakErrors(v, p ? `${p}.${k}` : k, out);
  }
}

// Keys the form edits. Anything else in a file is shown as "other fields (kept)".
export const KNOWN_FIELDS = {
  config: {
    top: ['branch_pattern', 'commands', 'skills', 'rails', 'rails_commands', 'protected_paths', 'scope_check', 'stale_task_days', 'jira_project', 'plans_dir', 'steps'],
    commands: ['test', 'lint', 'build', 'dev', 'qa'],
    rails: ['force_push_default', 'push_default', 'pipe_to_shell', 'print_credentials', 'read_credentials', 'deploy', 'migrate', 'install_packages', 'agent_config'],
    rails_commands: ['deploy', 'migrate', 'install_packages'],
    scope_check: ['enabled', 'sensitive_extra'],
  },
};

// Keys Shipline 2.x wrote that 3.0 no longer reads: `upgrade` removes them from config.yml.
export const DROPPED_CONFIG_KEYS = ['tracker', 'confirmations', 'fail_first', 'ci', 'setup', 'non_interactive'];

const ID_RE = /^[A-Za-z0-9_-]+$/;
export const JIRA_PROJECT_RE = /^[A-Z][A-Z0-9_]+$/;
const PATTERN_VARS = new Set(['key', 'slug', 'type']);
export const RAIL_IDS = KNOWN_FIELDS.config.rails;
export const RAIL_LEVELS = ['deny', 'ask', 'off'];

function checkPattern(model, key, out) {
  const v = model[key];
  if (v === undefined || v === null) return;
  if (typeof v !== 'string') return void out.push(err(key, 'must be text'));
  if (!v.includes('{slug}')) out.push(err(key, 'must contain {slug}'));
  for (const m of v.matchAll(/\{([^}]*)\}/g)) {
    if (!PATTERN_VARS.has(m[1])) out.push(err(key, `{${m[1]}} is not allowed here; use {key}, {slug} or {type}`));
  }
}

// The first error message for a plans_dir value, or null when it is fine (false, or a folder inside the repo). Keep the
// rule the same as cleanPlansDir in templates/shipline/bin/lib.mjs (the hooks fall back to docs/plans on an invalid one):
// relative, no `..`, and no .git, .shipline, .ssh or .aws folder (the files the UI's reader refuses, see isSecretFile).
export function plansDirError(value) {
  if (value === undefined || value === null || value === '' || value === false) return null;
  if (typeof value !== 'string') return 'must be a folder in the repo, or false';
  const p = value.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (!p || CONTROL_RE.test(p)) return 'must be a folder in the repo, or false';
  if (p.startsWith('/') || /^[A-Za-z]:/.test(p) || p.startsWith('~')) return 'must be a path relative to the repo root';
  const parts = p.split('/');
  if (parts.some((x) => !x || x === '.' || x === '..')) return 'must not contain empty, . or .. parts';
  const bad = parts.find((x) => ['.git', '.shipline', '.ssh', '.aws'].includes(x.toLowerCase()));
  if (bad) return `must not be inside ${bad}/`;
  return null;
}

// The first error message for a branch pattern, or null when it is fine (text with {slug}; only {key}, {slug} and {type}).
export function branchPatternError(value) {
  const out = [];
  checkPattern({ branch_pattern: value }, 'branch_pattern', out);
  return out.length ? out[0].message : null;
}

// opts.skills: names of the folders in .claude/skills (omit to skip the missing-folder warning).
// opts.rulesText: the rules.md text (omit to skip the check of custom step names against its headings).
// Returns [{ path, message }]. Warnings carry severity: 'warning'; everything else is an error.
export function validateConfig(model, { skills = null, rulesText = null } = {}) {
  const out = [];
  if (!isObj(model)) return [err('', 'config must be a map')];

  checkPattern(model, 'branch_pattern', out);
  if (model.commands !== undefined && model.commands !== null && !isObj(model.commands)) {
    out.push(err('commands', 'must be a map of commands'));
  } else if (isObj(model.commands)) {
    const dev = model.commands.dev;
    if (dev !== undefined && dev !== null && typeof dev !== 'string') out.push(err('commands.dev', 'must be a command (text)'));
    const qa = model.commands.qa;
    if (qa !== undefined && qa !== null && typeof qa !== 'string') out.push(err('commands.qa', 'must be a command (text)'));
  }
  if (model.stale_task_days !== undefined && model.stale_task_days !== null && model.stale_task_days !== '' && !(Number.isInteger(model.stale_task_days) && model.stale_task_days >= 1)) {
    out.push(err('stale_task_days', 'must be a whole number, 1 or more'));
  }
  const jp = model.jira_project;
  if (jp !== undefined && jp !== null && jp !== '' && !(typeof jp === 'string' && JIRA_PROJECT_RE.test(jp))) {
    out.push(err('jira_project', 'must be a Jira project key such as PROJ (capital letters, digits and _)'));
  }
  const pd = plansDirError(model.plans_dir);
  if (pd) out.push(err('plans_dir', pd));
  const sk = model.skills;
  if (sk !== undefined && sk !== null) {
    if (!Array.isArray(sk)) out.push(err('skills', 'must be a list of skill names'));
    else {
      sk.forEach((n, i) => {
        const p = `skills[${i}]`;
        if (typeof n !== 'string' || !ID_RE.test(n)) out.push(err(p, 'may only contain letters, digits, - and _'));
        else if (skills && !skills.includes(n)) out.push(warn(p, `no skill folder .claude/skills/${n}/ found`));
      });
    }
  }
  for (const e of validateFlow(model.steps, { rulesText }).errors) out.push(err(e.path, e.message));
  // A role Claude does in the chat has no model of its own: the chat's model is used (stage.mjs ignores one in a hand-edited file).
  const st = model.steps;
  if (isObj(st) && isObj(st.agents) && isObj(st.models)) {
    for (const [key, role] of Object.entries(MODEL_ROLES)) {
      const m = st.models[key];
      if (CHAT_ROLES.includes(role) && st.agents[role] === CHAT_AGENT && m !== undefined && m !== null && m !== '') out.push(err(`steps.models.${key}`, "Claude uses the chat's model here: remove the model"));
    }
  }
  validateGuardrails(model, out);
  lineBreakErrors(model, '', out);
  return out;
}

// rails, rails_commands, protected_paths and scope_check. An unknown rail id or value is a warning (the default is used).
function validateGuardrails(model, out) {
  const stringList = (v, p) => {
    if (v === undefined || v === null) return;
    if (!Array.isArray(v)) return void out.push(err(p, 'must be a list'));
    v.forEach((x, i) => {
      if (typeof x !== 'string' || x.trim() === '') out.push(err(`${p}[${i}]`, 'must be non-empty text'));
    });
  };
  const rails = model.rails;
  if (rails !== undefined && rails !== null) {
    if (!isObj(rails)) out.push(err('rails', 'must be a map of rail to deny, ask or off'));
    else {
      for (const [id, v] of Object.entries(rails)) {
        if (!RAIL_IDS.includes(id)) out.push(warn(`rails.${id}`, 'not a known rail; it is ignored'));
        else if (v !== undefined && v !== null && !RAIL_LEVELS.includes(v)) out.push(warn(`rails.${id}`, `must be one of ${RAIL_LEVELS.join(', ')}; the default is used`));
      }
    }
  }
  const rc = model.rails_commands;
  if (rc !== undefined && rc !== null) {
    if (!isObj(rc)) out.push(err('rails_commands', 'must be a map with deploy, migrate and install_packages lists'));
    else {
      for (const k of Object.keys(rc)) if (!KNOWN_FIELDS.config.rails_commands.includes(k)) out.push(warn(`rails_commands.${k}`, 'not a known key; it is ignored'));
      stringList(rc.deploy, 'rails_commands.deploy');
      stringList(rc.migrate, 'rails_commands.migrate');
      stringList(rc.install_packages, 'rails_commands.install_packages');
    }
  }
  stringList(model.protected_paths, 'protected_paths');
  const sc = model.scope_check;
  if (sc !== undefined && sc !== null) {
    if (!isObj(sc)) out.push(err('scope_check', 'must be a map'));
    else {
      if (sc.enabled !== undefined && sc.enabled !== null && typeof sc.enabled !== 'boolean') out.push(err('scope_check.enabled', 'must be true or false'));
      stringList(sc.sensitive_extra, 'scope_check.sensitive_extra');
    }
  }
}

// The text of the shipped config.yml, which fixes the layout `emitConfig` writes.
export function configLayout() {
  return readFileSync(path.join(TEMPLATES, 'config.yml'), 'utf8');
}
