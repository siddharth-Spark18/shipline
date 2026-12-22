// The setup screen's API: read, preview and save config.yml, and add or remove Shipline's agents.
// Node 20+, no dependencies. Parsing always uses the repo's own vendored parser (repo.lib.parseYaml).
import crypto from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { emitConfig } from '../yaml-emit.mjs';
import { configLayout, validateConfig } from '../setup-schema.mjs';
import { shippedAgents } from '../install.mjs';
import { detectUi } from '../detect-ui.mjs';
import { TEMPLATES, VERSION_FILE } from '../hashes.mjs';
import { machineConfigFile, machineRulesFile } from '../store.mjs';
import { HttpError } from './http.mjs';
import { readAllowRules, removeAllowRule } from './local-settings.mjs';
import { textDiff } from './git.mjs';
import { log } from './log.mjs';

const ID_RE = /^[A-Za-z0-9_-]+$/;
const KINDS = ['config'];

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

// ---------- paths ----------

// The only paths the server ever writes. A client-supplied path is never used.
// A machine project (the desktop app's setup) reads and writes the one global config.yml.
export function targetPath(root, kind, mode = 'repo') {
  if (kind === 'config')
    return mode === 'machine' ? machineConfigFile() : path.join(root, '.shipline', 'config.yml');
  throw new HttpError(400, 'bad-target', `Not a writable target: ${kind}`);
}

function readText(file) {
  try {
    return readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}

function listIds(dir, ext) {
  try {
    return readdirSync(dir)
      .filter((f) => f.endsWith(ext) && ID_RE.test(f.slice(0, -ext.length)))
      .map((f) => f.slice(0, -ext.length))
      .sort();
  } catch {
    return [];
  }
}

function listAgents(root) {
  return listIds(path.join(root, '.claude', 'agents'), '.md');
}

// The repo's own skills: folders in .claude/skills, without Shipline's own shipline-* ones.
function listSkills(root) {
  try {
    return readdirSync(path.join(root, '.claude', 'skills'), { withFileTypes: true })
      .filter((e) => e.isDirectory() && ID_RE.test(e.name) && !e.name.startsWith('shipline-'))
      .map((e) => e.name)
      .sort();
  } catch {
    return [];
  }
}

// ---------- parsing ----------

// Returns { model } or { error }.
function parseModel(app, text) {
  try {
    const model = app.repo.lib.parseYaml(text);
    if (!isObj(model)) return { error: 'must be a map of keys' };
    return { model };
  } catch (e) {
    return { error: e.message };
  }
}

export function loadFile(app, kind) {
  const raw = readText(targetPath(app.repo.root, kind, app.repo.mode));
  if (raw === null) return { kind, raw: null, parseError: 'file not found' };
  const parsed = parseModel(app, raw);
  if (parsed.error !== undefined) return { kind, raw, parseError: parsed.error };
  return { kind, model: parsed.model, raw, hash: sha256(raw) };
}

// ---------- model helpers ----------

// Empty maps become null before emitting: the parser reads `key:` with nothing nested as null.
function normalize(v) {
  if (Array.isArray(v)) return v.map(normalize);
  if (isObj(v)) {
    const keys = Object.keys(v);
    if (keys.length === 0) return null;
    const out = {};
    for (const k of keys) out[k] = normalize(v[k]);
    return out;
  }
  return v;
}

// The path of the first difference, or null when equal.
function firstDiff(a, b, p = '') {
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b)) return p || '(root)';
    if (a.length !== b.length) return p || '(root)';
    for (let i = 0; i < a.length; i++) {
      const d = firstDiff(a[i], b[i], `${p}[${i}]`);
      if (d !== null) return d;
    }
    return null;
  }
  if (isObj(a) || isObj(b)) {
    if (!isObj(a) || !isObj(b)) return p || '(root)';
    for (const k of Object.keys(a)) {
      const here = p ? `${p}.${k}` : k;
      if (!(k in b)) return here;
      const d = firstDiff(a[k], b[k], here);
      if (d !== null) return d;
    }
    for (const k of Object.keys(b)) if (!(k in a)) return p ? `${p}.${k}` : k;
    return null;
  }
  return a === b ? null : p || '(root)';
}

// Comment text (from `#` to the end of the line) of every line, using the parser's quote rules.
function commentsOf(text) {
  const out = [];
  for (const line of text.split(/\r?\n/)) {
    let q = null;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (q) {
        if (c === q) q = null;
        else if (c === '\\' && q === '"') i++;
      } else if ((c === '"' || c === "'") && (i === 0 || /[\s\[,:]/.test(line[i - 1]))) {
        q = c;
      } else if (c === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
        out.push(line.slice(i).trim());
        break;
      }
    }
  }
  return out;
}

// Comments on disk that the new text no longer has (a moved comment doesn't count).
function removedComments(oldText, newText) {
  const kept = new Map();
  for (const c of commentsOf(newText)) kept.set(c, (kept.get(c) || 0) + 1);
  const removed = [];
  for (const c of commentsOf(oldText)) {
    const n = kept.get(c) || 0;
    if (n > 0) kept.set(c, n - 1);
    else removed.push(c);
  }
  return removed;
}

// ---------- the save pipeline ----------

function badRequest(message) {
  return new HttpError(400, 'bad-request', message);
}

// The rules.md the config is validated against (a custom step's name may not collide with its headings): the machine's, or the
// repo's own committed one; null when there is none.
function readRulesText(app) {
  try {
    return readText(
      app.repo.mode === 'machine'
        ? machineRulesFile()
        : path.join(app.repo.root, '.claude', 'skills', 'shipline-workflow', 'rules.md'),
    );
  } catch {
    return null;
  }
}

// Validates one { kind: 'config', model, baseHash } entry and builds its new text. Never writes.
function prepare(app, entry, opts = {}) {
  if (!isObj(entry) || !KINDS.includes(entry.kind))
    throw new HttpError(400, 'bad-target', 'Unknown file kind');
  const { root } = app.repo;
  const file = targetPath(root, entry.kind, app.repo.mode);
  if (entry.baseHash !== null && typeof entry.baseHash !== 'string')
    throw badRequest('baseHash must be a string or null');
  const current = readText(file);
  const out = {
    kind: entry.kind,
    file,
    current,
    baseHash: entry.baseHash,
    errors: [],
    warnings: [],
    notes: [],
    roundTrip: null,
  };

  if (!isObj(entry.model)) {
    out.errors.push({ path: '', message: 'a model is required' });
    out.text = current ?? '';
    out.removedComments = [];
    return out;
  }
  const model = normalize(entry.model) ?? {};
  const disk = current !== null ? parseModel(app, current) : { model: null };

  const issues = validateConfig(model, {
    skills: listSkills(root),
    rulesText: opts.rulesText !== undefined ? opts.rulesText : readRulesText(app),
  });
  out.errors = issues.filter((i) => i.severity !== 'warning');
  if (disk.error !== undefined)
    out.errors.push({
      path: '',
      message: `the file on disk does not parse (${disk.error}); fix it by hand first`,
    });
  out.warnings = issues.filter((i) => i.severity === 'warning');

  let text = current ?? '';
  if (out.errors.length === 0) {
    try {
      text = emitConfig(model, { layout: configLayout(), raw: current ?? '' });
      const parsed = parseModel(app, text);
      if (parsed.error !== undefined) {
        out.roundTrip = { path: '', message: `the written file would not parse: ${parsed.error}` };
      } else {
        const d = firstDiff(model, normalize(parsed.model) ?? {});
        if (d !== null)
          out.roundTrip = { path: d, message: `"${d}" would not read back the same after writing` };
      }
    } catch (e) {
      out.roundTrip = { path: '', message: e.message };
    }
  }
  out.text = text;
  out.removedComments = removedComments(current ?? '', text);
  return out;
}

function entriesOf(body) {
  if (!isObj(body) || !Array.isArray(body.files) || body.files.length === 0)
    throw badRequest('Expected { files: [...] }');
  return body.files;
}

function tagged(p, e) {
  return { kind: p.kind, ...e };
}

// opts.rulesText: the rules.md text being saved together with the config (custom step names are checked against it).
export async function preview(app, body, opts = {}) {
  const files = [];
  const seen = new Set();
  const prepared = entriesOf(body).map((e) => prepare(app, e, opts));
  for (const p of prepared) {
    if (seen.has(p.file)) throw badRequest('The same file appears twice');
    seen.add(p.file);
    const errors = [...p.errors];
    if (p.roundTrip) errors.push(p.roundTrip);
    const out = {
      kind: p.kind,
      text: p.text,
      diff: await textDiff(app.repo.root, p.current ?? '', p.text, app.repo.diffTmp),
      removedComments: p.removedComments,
      errors,
    };
    if (p.warnings.length) out.warnings = p.warnings;
    if (p.notes.length) out.notes = p.notes;
    files.push(out);
  }
  return { files };
}

function writeAtomic(file, text) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    writeFileSync(tmp, text);
    renameSync(tmp, file);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

function writeNew(file, text) {
  mkdirSync(path.dirname(file), { recursive: true });
  try {
    writeFileSync(file, text, { flag: 'wx' });
  } catch (e) {
    if (e.code === 'EEXIST') throw new HttpError(409, 'exists', 'File already exists');
    throw e;
  }
}

// Validates, checks every hash, then writes. Nothing is written unless every entry passes.
function commit(app, prepared) {
  const seen = new Set();
  for (const p of prepared) {
    if (seen.has(p.file)) throw badRequest('The same file appears twice');
    seen.add(p.file);
  }
  const bad = prepared.flatMap((p) => p.errors.map((e) => tagged(p, e)));
  if (bad.length) throw new HttpError(400, 'invalid', 'The files have errors', bad);
  const rt = prepared.find((p) => p.roundTrip);
  if (rt)
    throw new HttpError(400, 'round-trip', `${rt.roundTrip.message}`, tagged(rt, rt.roundTrip));

  // Step 4: every hash, before the first write.
  for (const p of prepared) {
    if (p.baseHash === null) {
      if (p.current !== null)
        throw new HttpError(409, 'exists', 'A file you are creating already exists', tagged(p, {}));
    } else if (p.current === null || sha256(p.current) !== p.baseHash) {
      throw new HttpError(
        409,
        'changed',
        'A file changed on disk since it was loaded',
        tagged(p, {}),
      );
    }
  }

  const written = [];
  let configSaved = false;
  for (const p of prepared) {
    if (p.current !== null && p.text === p.current) continue; // nothing to write
    const hash = sha256(p.text);
    if (p.current === null) writeNew(p.file, p.text);
    else writeAtomic(p.file, p.text);
    log('save', {
      kind: p.kind,
      file: path.relative(app.repo.root, p.file),
      hashBefore: p.current === null ? null : sha256(p.current),
      hashAfter: hash,
    });
    written.push(tagged(p, { hash }));
    if (p.kind === 'config') configSaved = true;
  }
  if (configSaved) app.repo.reloadConfig();
  return { written };
}

export async function save(app, body, opts = {}) {
  app.repo.requireWritable();
  return commit(
    app,
    entriesOf(body).map((e) => prepare(app, e, opts)),
  );
}

// ---------- agents (Shipline's own agent files, tracked in VERSION) ----------

const AGENT_FILE = (name) => `.claude/agents/${name}.md`;

function fileHash(file) {
  try {
    return crypto.createHash('sha256').update(readFileSync(file)).digest('hex');
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}

// { raw, hash, data } of .shipline/bin/VERSION. data is null when the file is missing or not a JSON object.
function readVersionFile(root) {
  const raw = readText(path.join(root, VERSION_FILE));
  let data = null;
  if (raw !== null) {
    try {
      const v = JSON.parse(raw);
      if (isObj(v)) data = v;
    } catch {
      // Reported by the caller.
    }
  }
  return { raw, hash: sha256(raw ?? ''), data };
}

const excludedOf = (v) =>
  Array.isArray(v.excluded) ? v.excluded.filter((p) => typeof p === 'string') : [];

function agentsSetup(root, version, names) {
  const excluded = new Set(version.data ? excludedOf(version.data) : []);
  const own = new Set(names);
  return {
    shipline: names.map((name) => {
      const hash = fileHash(path.join(root, AGENT_FILE(name)));
      return { name, installed: hash !== null, excluded: excluded.has(AGENT_FILE(name)), hash };
    }),
    repo: listAgents(root).filter((n) => !own.has(n)),
  };
}

// Works out what an add/remove request does, without writing. Throws 400 for a bad request.
// Returns { changes: [{ name, path, action: 'write'|'delete', current: string|null, text: string|null }], before, after }.
function planAgents(app, body) {
  const { root } = app.repo;
  if (!isObj(body)) throw badRequest('Expected { add?, remove?, baseVersionHash, baseHashes }');
  const names = shippedAgents();
  const list = (k) => {
    const v = body[k] ?? [];
    if (!Array.isArray(v) || v.some((n) => typeof n !== 'string'))
      throw badRequest(`${k} must be a list of agent names`);
    for (const n of v)
      if (!names.includes(n))
        throw new HttpError(400, 'bad-target', `"${n}" is not one of Shipline's agents`);
    return [...new Set(v)];
  };
  const add = list('add');
  const remove = list('remove');
  if (add.some((n) => remove.includes(n)))
    throw badRequest('An agent cannot be both added and removed');
  if (add.length + remove.length === 0) throw badRequest('Nothing to add or remove');

  const version = readVersionFile(root);
  if (!version.data)
    throw badRequest(
      '.shipline/bin/VERSION is missing or unreadable; choose Update workflow… on All projects',
    );
  const files = isObj(version.data.files) ? { ...version.data.files } : {};
  const excluded = new Set(excludedOf(version.data));
  const changes = [];
  const notes = new Map();

  for (const name of remove) {
    const rel = AGENT_FILE(name);
    const abs = path.join(root, rel);
    const exists = existsSync(abs);
    // In `excluded` with a file on disk: the team's own agent (a "keep yours" clash).
    if (exists && excluded.has(rel))
      throw new HttpError(
        400,
        'not-shipline',
        `${rel} is your own agent, not Shipline's; it is not removed`,
        {
          path: rel,
        },
      );
    excluded.add(rel);
    delete files[rel];
    if (exists) {
      changes.push({
        name,
        path: rel,
        action: 'delete',
        current: readFileSync(abs, 'utf8'),
        text: null,
      });
    }
  }
  for (const name of add) {
    const rel = AGENT_FILE(name);
    const abs = path.join(root, rel);
    const exists = existsSync(abs);
    const ours = readFileSync(path.join(TEMPLATES, 'claude', 'agents', `${name}.md`), 'utf8');
    const wasExcluded = excluded.has(rel);
    if (exists && !wasExcluded) continue; // already Shipline's: nothing to do
    excluded.delete(rel);
    files[rel] = sha256(ours);
    changes.push({
      name,
      path: rel,
      action: 'write',
      current: exists ? readFileSync(abs, 'utf8') : null,
      text: ours,
    });
  }

  const sorted = (o) =>
    Object.fromEntries(
      Object.keys(o)
        .sort()
        .map((k) => [k, o[k]]),
    );
  const after = { ...version.data, files: sorted(files), excluded: [...excluded].sort() };
  const before = { ...version.data, excluded: excludedOf(version.data) };
  return { changes, notes, version, before, after };
}

async function agentsPreview(app, body) {
  const plan = planAgents(app, body);
  const files = [];
  for (const c of plan.changes) {
    const out = {
      kind: 'agent',
      id: c.name,
      text: c.text,
      diff: await textDiff(app.repo.root, c.current ?? '', c.text ?? ''),
      removedComments: [],
      errors: [],
    };
    if (plan.notes.has(c.name)) out.notes = plan.notes.get(c.name);
    files.push(out);
  }
  return { files, version: { before: plan.before, after: plan.after } };
}

async function agentsApply(app, body) {
  const { root } = app.repo;
  const plan = planAgents(app, body);
  const baseHashes = body.baseHashes;
  if (!isObj(baseHashes)) throw badRequest('baseHashes is required');
  if (typeof body.baseVersionHash !== 'string') throw badRequest('baseVersionHash is required');

  // Every hash, before the first write.
  const changed = [];
  if (plan.version.hash !== body.baseVersionHash) changed.push(VERSION_FILE);
  for (const c of plan.changes) {
    if (!(c.path in baseHashes)) throw badRequest(`baseHashes has no entry for ${c.path}`);
    if (fileHash(path.join(root, c.path)) !== baseHashes[c.path]) changed.push(c.path);
  }
  if (changed.length)
    throw new HttpError(409, 'changed', 'A file changed on disk since it was loaded', {
      paths: changed,
    });

  for (const c of plan.changes) {
    const abs = path.join(root, c.path);
    if (c.action === 'delete') rmSync(abs, { force: true });
    else writeAtomic(abs, c.text);
    log('agents', {
      id: c.name,
      action: c.action,
      hashBefore: c.current === null ? null : sha256(c.current),
      hashAfter: c.text === null ? null : sha256(c.text),
    });
  }
  writeAtomic(path.join(root, VERSION_FILE), JSON.stringify(plan.after, null, 2) + '\n'); // last
  return { written: plan.changes.map((c) => ({ kind: 'agent', id: c.name, action: c.action })) };
}

// ---------- GET /api/setup ----------

function setup(app) {
  const { root } = app.repo;
  const { cfg } = app.repo.getConfig();
  if (app.repo.mode === 'machine') {
    // The agents are the shipped plugin: read-only here. The repo's own agents and skills still show.
    return {
      mode: 'machine',
      config: loadFile(app, 'config'),
      agents: {
        shipline: shippedAgents().map((name) => ({
          name,
          installed: true,
          excluded: false,
          hash: null,
        })),
        repo: listAgents(root),
      },
      skills: {
        repo: listSkills(root),
        selected: cfg && Array.isArray(cfg.skills) ? cfg.skills : [],
      },
      versionHash: '',
      uiDetected: detectUi(root).ui,
    };
  }
  const version = readVersionFile(root);
  return {
    config: loadFile(app, 'config'),
    agents: agentsSetup(root, version, shippedAgents()),
    skills: {
      repo: listSkills(root),
      selected: cfg && Array.isArray(cfg.skills) ? cfg.skills : [],
    },
    versionHash: version.hash,
    uiDetected: detectUi(root).ui,
  };
}

export function routes(app) {
  return [
    { method: 'GET', path: '/api/setup', handler: () => setup(app) },
    { method: 'POST', path: '/api/setup/preview', handler: ({ body }) => preview(app, body) },
    { method: 'POST', path: '/api/setup/save', handler: ({ body }) => save(app, body) },
    // The "Always allow in this repo" rules (permissions.allow of .claude/settings.local.json). Git-ignored and not part
    // of the committed setup, so every repo kind may read and remove them.
    {
      method: 'GET',
      path: '/api/setup/allowed',
      handler: () => ({
        rules: readAllowRules(app.repo.root),
        file: '.claude/settings.local.json',
      }),
    },
    {
      method: 'DELETE',
      path: '/api/setup/allowed',
      handler: ({ body }) => {
        const rule = body && typeof body.rule === 'string' ? body.rule : '';
        if (!rule) throw new HttpError(400, 'bad-request', 'rule is required');
        const { removed } = removeAllowRule(app.repo.root, rule);
        return { removed, rules: readAllowRules(app.repo.root) };
      },
    },
    {
      method: 'POST',
      path: '/api/setup/agents',
      handler: async ({ body, url }) => {
        if (app.repo.mode === 'machine')
          throw new HttpError(
            409,
            'machine-read-only',
            "Shipline's agents are part of the machine setup and can't be changed per repo.",
          );
        app.repo.requireWritable();
        return url.searchParams.get('preview') === '1'
          ? agentsPreview(app, body)
          : agentsApply(app, body);
      },
    },
  ];
}
