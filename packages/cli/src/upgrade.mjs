// `shipline upgrade`: brings a repo that already has Shipline up to this version: refreshes the files Shipline
// owns that the team has not edited, and the shared CLAUDE.md block and settings entries. From 2.x it also migrates to the
// standard path (3.0): removes the workflows and the files that only served them, carries edited rules into rules.md,
// drops the removed config keys and closes the open 2.x tasks. Never commits.
// Node 22+, no dependencies.
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline/promises';
import { detectEol, toEol } from '../templates/shipline/bin/lib.mjs';
import {
  CI_WORKFLOW, CLAUDE_MD_KEY, END, PACKAGE_VERSION, SETTINGS_KEY, START, VERSION_FILE,
  canonicalSettingsPart, claudeMdBlock, claudeMdSection, isShiplineHookEntry, ownedTemplateFiles, sha256, templateSettings,
} from './hashes.mjs';
import { INTERFACE, compareInterface, isPreOne, preOneMessage, readRepoVersion, semverGt } from './interface.mjs';
import { mergeSettingsObject, parseSettings } from './init.mjs';
import { KNOWN_STUB_RULES } from './known-stub-rules.mjs';
import { mergeRules } from './rules-migration.mjs';
import { listProjects, probeStateOf, registerQuietly } from './registry.mjs';
import { DROPPED_CONFIG_KEYS } from './setup-schema.mjs';
import { isInside, peekStore, storeDir } from './store.mjs';

const require = createRequire(import.meta.url);
const KNOWN = require('./known-hashes.json');

const readText = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : null);

// The released rules.md texts: the default the repo's file started from is the one whose hash VERSION recorded.
const RELEASED_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'released');
const RULES_PATH = '.claude/skills/shipline-workflow/rules.md';
// A rules.md written for the nine-step path still has one of these headings (a merged or new one doesn't).
const OLD_STEP_HEADINGS = /^##[ \t]+(Explore|Test|Self-review)[ \t]*$/m;
function oldRulesDefault(record) {
  const texts = ['3.0.0', '3.1.0'].map((v) => readFileSync(path.join(RELEASED_DIR, `rules-${v}.md`), 'utf8'));
  const recorded = record && record[RULES_PATH];
  return texts.find((t) => sha256(Buffer.from(t)) === recorded) || texts[texts.length - 1];
}

// ---------- small helpers ----------

// Line diff (LCS) of two texts, printed with 2 lines of context. Returns indented lines.
export function lineDiff(a, b) {
  let x = a.split('\n');
  let y = b.split('\n');
  // Lines both texts share at the start and end are context only: trim them so a few edits in a long file still diff.
  let head = 0;
  while (head < x.length && head < y.length && x[head] === y[head]) head++;
  let tail = 0;
  while (tail < x.length - head && tail < y.length - head && x[x.length - 1 - tail] === y[y.length - 1 - tail]) tail++;
  const pre = x.slice(Math.max(0, head - 2), head);
  const post = x.slice(x.length - tail, x.length - tail + 2);
  x = x.slice(head, x.length - tail);
  y = y.slice(head, y.length - tail);
  if (x.length * y.length > 4_000_000) return ['    (diff too large to show)'];
  const w = y.length + 1;
  const dp = new Uint32Array((x.length + 1) * w);
  for (let i = x.length - 1; i >= 0; i--) {
    for (let j = y.length - 1; j >= 0; j--) {
      dp[i * w + j] = x[i] === y[j] ? dp[(i + 1) * w + j + 1] + 1 : Math.max(dp[(i + 1) * w + j], dp[i * w + j + 1]);
    }
  }
  const ops = pre.map((l) => [' ', l]);
  let i = 0;
  let j = 0;
  while (i < x.length && j < y.length) {
    if (x[i] === y[j]) ops.push([' ', x[i++]]), j++;
    else if (dp[(i + 1) * w + j] >= dp[i * w + j + 1]) ops.push(['-', x[i++]]);
    else ops.push(['+', y[j++]]);
  }
  while (i < x.length) ops.push(['-', x[i++]]);
  while (j < y.length) ops.push(['+', y[j++]]);
  for (const l of post) ops.push([' ', l]);
  const show = new Array(ops.length).fill(false);
  ops.forEach(([t], k) => {
    if (t === ' ') return;
    for (let d = -2; d <= 2; d++) if (k + d >= 0 && k + d < ops.length) show[k + d] = true;
  });
  const out = [];
  let gap = false;
  ops.forEach(([t, s], k) => {
    if (!show[k]) {
      gap = true;
      return;
    }
    if (gap && out.length) out.push('    ...');
    gap = false;
    out.push(`    ${t} ${s}`);
  });
  return out;
}

// ---------- planning ----------

export function isUnedited(cur, to, record) {
  const recorded = record && record[to];
  if (recorded) return cur === recorded;
  return Object.prototype.hasOwnProperty.call(KNOWN[to] || {}, cur);
}

// source ({ <path>: Buffer }): files written with this content in place of the shipped one, replacing the repo's copy whatever
// it holds (they are recorded by the shipped file's hash, so a later upgrade sees them as edited). keep ([path]): files the
// repo already has that are left as they are. Both are for the workflow export.
function planFiles(root, version, force, { source = null, keep = [] } = {}) {
  const record = version.files || null;
  const plan = { add: [], replace: [], remove: [], skip: [], same: [], merged: [], hashes: {} };
  const owned = ownedTemplateFiles();
  const ownedPaths = new Set(owned.map((f) => f.to));
  const excluded = new Set(version.excluded || []);

  for (const f of owned) {
    if (excluded.has(f.to)) continue; // the team's own (or deliberately absent): never added or replaced
    const shipped = readFileSync(f.from);
    const over = source && source[f.to];
    const data = over || shipped;
    const newHash = sha256(data);
    const recordHash = sha256(shipped);
    const abs = path.join(root, f.to);
    if (!existsSync(abs)) {
      plan.add.push({ to: f.to, data });
      plan.hashes[f.to] = recordHash;
      continue;
    }
    if (keep.includes(f.to)) {
      if (record && record[f.to]) plan.hashes[f.to] = record[f.to];
      continue;
    }
    const current = readFileSync(abs);
    const curHash = sha256(current);
    if (curHash === newHash) {
      plan.same.push(f.to);
      plan.hashes[f.to] = recordHash;
    } else if (isUnedited(curHash, f.to, record) || force || over) {
      plan.replace.push({ to: f.to, data, forced: !isUnedited(curHash, f.to, record) });
      plan.hashes[f.to] = recordHash;
    } else if (f.to === RULES_PATH && !over && (record && record[f.to] ? record[f.to] !== recordHash : OLD_STEP_HEADINGS.test(current.toString('utf8')))) {
      // An edited rules.md written for the nine-step path: merged into the new one, its edits marked "(review)". It is recorded
      // by the shipped file's hash, so a later upgrade still sees it as edited.
      const r = mergeRules(current.toString('utf8'), oldRulesDefault(record), shipped.toString('utf8'));
      plan.replace.push({ to: f.to, data: Buffer.from(r.text), forced: false, merged: r.merged });
      if (r.merged) plan.merged.push(f.to);
      plan.hashes[f.to] = recordHash;
    } else {
      plan.skip.push({ to: f.to, data, newHash, diff: lineDiff(current.toString('utf8'), data.toString('utf8')) });
      if (record && record[f.to]) plan.hashes[f.to] = record[f.to];
    }
  }

  // Shipline files that this version no longer ships: removed only when unedited.
  const candidates = new Set(record ? Object.keys(record) : Object.keys(KNOWN));
  for (const to of candidates) {
    if (ownedPaths.has(to) || excluded.has(to) || to === CLAUDE_MD_KEY || to === SETTINGS_KEY || to === CI_WORKFLOW || isMigrated(to)) continue;
    const abs = path.join(root, to);
    if (!existsSync(abs) || !lstatSync(abs).isFile()) continue;
    const curHash = sha256(readFileSync(abs));
    if (isUnedited(curHash, to, record) || force) plan.remove.push({ to });
    else {
      plan.skip.push({ to, removed: true, diff: [] });
      if (record && record[to]) plan.hashes[to] = record[to];
    }
  }
  return plan;
}

function planShared(root, version, force) {
  const record = version.files || null;
  const shared = { claude: null, settings: null, hashes: {} };

  // CLAUDE.md block
  const mdFile = path.join(root, 'CLAUDE.md');
  const mdText = readText(mdFile);
  const section = claudeMdSection();
  const newBlockHash = sha256(claudeMdBlock(section));
  const curBlock = mdText === null ? null : claudeMdBlock(mdText);
  if (curBlock === null) {
    const text = mdText === null ? section : toEol(mdText.replace(/\s*$/, '\n\n') + section, detectEol(mdText));
    shared.claude = { action: 'add', text };
    shared.hashes[CLAUDE_MD_KEY] = newBlockHash;
  } else if (sha256(curBlock) === newBlockHash) {
    shared.claude = { action: 'same' };
    shared.hashes[CLAUDE_MD_KEY] = newBlockHash;
  } else if (isUnedited(sha256(curBlock), CLAUDE_MD_KEY, record) || force) {
    const a = mdText.indexOf(START);
    const b = mdText.indexOf(END, a + START.length) + END.length;
    shared.claude = {
      action: 'replace',
      text: toEol(mdText.slice(0, a) + section.trimEnd() + mdText.slice(b), detectEol(mdText)),
    };
    shared.hashes[CLAUDE_MD_KEY] = newBlockHash;
  } else {
    shared.claude = { action: 'skip', diff: lineDiff(curBlock, claudeMdBlock(section)) };
    if (record && record[CLAUDE_MD_KEY]) shared.hashes[CLAUDE_MD_KEY] = record[CLAUDE_MD_KEY];
  }

  // settings.json hook entries and allow rules
  const setFile = path.join(root, '.claude', 'settings.json');
  const setText = readText(setFile);
  const settings = parseSettings(setText);
  const tpl = templateSettings();
  const newPart = canonicalSettingsPart(tpl);
  const curPart = canonicalSettingsPart(settings);
  const pretty = (part) => JSON.stringify(JSON.parse(part), null, 2);
  const merged = () => JSON.stringify(mergeSettingsObject(settings, tpl, { replace: true }), null, 2) + '\n';
  const parsedPart = JSON.parse(curPart);
  const hasShipline = Object.keys(parsedPart.hooks).length > 0 || parsedPart.allow.length > 0;
  if (curPart === newPart) {
    shared.settings = { action: 'same' };
    shared.hashes[SETTINGS_KEY] = sha256(newPart);
  } else if (isUnedited(sha256(curPart), SETTINGS_KEY, record) || force || !hasShipline) {
    shared.settings = { action: setText === null ? 'add' : 'replace', text: merged() };
    shared.hashes[SETTINGS_KEY] = sha256(newPart);
  } else {
    shared.settings = { action: 'skip', diff: lineDiff(pretty(curPart), pretty(newPart)) };
    if (record && record[SETTINGS_KEY]) shared.hashes[SETTINGS_KEY] = record[SETTINGS_KEY];
    // The read_credentials rail needs the PreToolUse matcher to include Read and Grep.
    const pre = settings && settings.hooks && Array.isArray(settings.hooks.PreToolUse) ? settings.hooks.PreToolUse.filter(isShiplineHookEntry) : [];
    // Hook entries the team edited that still run the scripts directly get no crash warnings from run-hook.mjs.
    shared.noRunHook = pre.some((e) => !JSON.stringify(e).includes('run-hook.mjs'));
    shared.readNotGuarded = !pre.some((e) => e && typeof e.matcher === 'string' && ['Read', 'Grep'].every((t) => e.matcher.split('|').includes(t)));
  }
  return shared;
}

// ---------- the 2.x -> 3.0 migration ----------

// What 3.0 no longer ships under .shipline/: the workflows and everything that only served them. Removed whole.
const MIGRATED_DIRS = ['.shipline/workflows', '.shipline/bin/shipped', '.shipline/rules'];
const MIGRATED_FILES = ['.shipline/bin/ci-check.mjs', '.shipline/bin/workflow-check.mjs'];
const isMigrated = (to) => MIGRATED_FILES.includes(to) || MIGRATED_DIRS.some((d) => to === d || to.startsWith(`${d}/`));

export const RULES_FILE = '.claude/skills/shipline-workflow/rules.md';
export const OLD_RULES_HEADING = 'From your old rules (review)';
const OTHER_RULES_HEADING = 'Other old rules (review)';
const CLOSED_REASON = 'Closed by the 3.0 upgrade';

// Which section(s) of rules.md each old rules file moves to.
export const RULE_SECTIONS = {
  ticket: ['Understand'], questions: ['Understand'], question: ['Understand'], reproduce: ['Understand'],
  feasibility: ['Plan'], research: ['Plan'],
  plan: ['Plan'], refactor_plan: ['Plan'], root_cause: ['Plan'], wireframes: ['Plan'], outline: ['Plan'], assess: ['Plan'],
  implement: ['Build'], fix: ['Build'], write: ['Build'], upgrade: ['Build'], prepare: ['Build'],
  verify: ['Build', 'Verify'], review: ['Verify'], pr: ['Commit & PR'], publish: ['Commit & PR'],
};

const normalizeLf = (text) => toEol(text, '\n');
const isStubRule = (file, text) => (KNOWN_STUB_RULES[file] || []).includes(sha256(normalizeLf(text)));

function listFilesUnder(root, rel) {
  const abs = path.join(root, rel);
  if (!existsSync(abs) || !lstatSync(abs).isDirectory()) return [];
  const out = [];
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else out.push(path.relative(root, full).split(path.sep).join('/'));
    }
  };
  walk(abs);
  return out.sort();
}

// An old rules file as it goes into rules.md: its title and HTML comment dropped, its headings turned into bold text (a
// heading would end the step's section), outside code fences.
function cleanRule(text) {
  const lines = normalizeLf(text).split('\n');
  const out = [];
  let fence = false;
  let sawTitle = false;
  for (const l of lines) {
    if (/^ {0,3}(```|~~~)/.test(l)) fence = !fence;
    if (!fence) {
      if (/^\s*<!--.*-->\s*$/.test(l)) continue;
      const h = /^ {0,3}#{1,6}[ \t]+(.*?)[ \t]*#*[ \t]*$/.exec(l);
      if (h) {
        if (!sawTitle && out.every((x) => x.trim() === '') && /^ {0,3}#[ \t]/.test(l)) {
          sawTitle = true;
          continue;
        }
        sawTitle = true;
        out.push(`**${h[1]}**`);
        continue;
      }
    }
    if (l.trim() !== '') sawTitle = true;
    out.push(l);
  }
  return out.join('\n').trim();
}

// Appends each item ({ section, file, text }) to the end of its `## <section>` of `markdown`, under a
// `### From your old rules (review)` subsection (a missing section is added at the end of the file). Keeps the file's line ending.
export function appendOldRules(markdown, items) {
  const eol = detectEol(markdown);
  const lines = normalizeLf(markdown).replace(/\n+$/, '').split('\n');
  const bySection = new Map();
  for (const it of items) bySection.set(it.section, [...(bySection.get(it.section) || []), it]);
  const titleOf = (l) => {
    const m = /^##[ \t]+(.*?)[ \t]*$/.exec(l);
    return m ? m[1].trim().toLowerCase() : null;
  };
  const block = (list, heading) => [
    '',
    `### ${heading}`,
    '',
    ...list.flatMap((it, i) => [...(i ? [''] : []), `**${it.file}** (from your old \`.shipline/rules/\`):`, '', ...it.text.split('\n')]),
  ];
  for (const [section, list] of bySection) {
    const heading = section === OTHER_RULES_HEADING ? OTHER_RULES_HEADING : OLD_RULES_HEADING;
    const start = lines.findIndex((l) => titleOf(l) === section.toLowerCase());
    if (start < 0) {
      lines.push('', `## ${section}`, ...block(list, heading));
      continue;
    }
    let end = lines.length;
    for (let i = start + 1; i < lines.length; i++) {
      if (/^##[ \t]/.test(lines[i])) {
        end = i;
        break;
      }
    }
    while (end > start + 1 && lines[end - 1].trim() === '') end--;
    lines.splice(end, 0, ...block(list, heading));
  }
  return toEol(lines.join('\n') + '\n', eol);
}

// The 2.x rules files the team edited, as [{ section, file, text }]: the edited ones only (an untouched stub is dropped).
function oldRulesCarryOver(root) {
  const dir = path.join(root, '.shipline', 'rules');
  const items = [];
  const dropped = [];
  if (!existsSync(dir) || !lstatSync(dir).isDirectory()) return { items, dropped };
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.md')).sort()) {
    const abs = path.join(dir, f);
    if (!lstatSync(abs).isFile()) continue;
    const cur = readFileSync(abs, 'utf8');
    if (isStubRule(f, cur)) {
      dropped.push(f);
      continue;
    }
    const text = cleanRule(cur);
    if (!text) {
      dropped.push(f);
      continue;
    }
    for (const section of RULE_SECTIONS[f.slice(0, -3)] || [OTHER_RULES_HEADING]) items.push({ section, file: f, text });
  }
  return { items, dropped };
}

// Removes the top-level keys `keys` (with their nested lines, the comment block directly above and one blank line above that)
// from a config.yml text, leaving every other byte as it is. -> { text, removed: [keys found] }
export function removeConfigKeys(text, keys) {
  const lines = text.split(/(?<=\n)/);
  const body = (l) => l.replace(/\r?\n$/, '');
  const drop = new Set();
  const removed = [];
  const dropRange = (i, end) => {
    let start = i;
    while (start > 0 && /^#/.test(body(lines[start - 1])) && !drop.has(start - 1)) start--;
    if (start > 0 && body(lines[start - 1]).trim() === '' && !drop.has(start - 1)) start--;
    for (let k = start; k < end; k++) drop.add(k);
  };
  for (let i = 0; i < lines.length; i++) {
    const m = /^([A-Za-z0-9_.-]+):/.exec(lines[i]);
    if (!m || !keys.includes(m[1])) continue;
    removed.push(m[1]);
    let end = i + 1;
    while (end < lines.length && /^[ \t]+\S/.test(body(lines[end]))) end++;
    dropRange(i, end);
  }
  // 2.x's shipped config ended with a comment about `setup: done`; with the key gone it describes nothing.
  if (keys.includes('setup')) {
    const at = lines.findIndex((l, i) => !drop.has(i) && /^# Set to `done` by \/shipline-setup/.test(l));
    if (at >= 0) {
      let end = at + 1;
      while (end < lines.length && /^#/.test(body(lines[end]))) end++;
      dropRange(at + 1, at + 1);
      for (let k = at; k < end; k++) drop.add(k);
    }
  }
  return { text: lines.filter((_, i) => !drop.has(i)).join(''), removed };
}

// Open 2.x tasks (a version 1 manifest with a stage left, not abandoned) in the repo's store: [{ slug, dir, file }].
function openLegacyTasks(root) {
  const store = peekStore(root);
  const base = store ? path.join(store, 'tasks') : null;
  const out = [];
  if (!base || !existsSync(base)) return out;
  for (const d of readdirSync(base, { withFileTypes: true })) {
    if (!d.isDirectory()) continue;
    const file = path.join(base, d.name, 'manifest.json');
    try {
      const m = JSON.parse(readFileSync(file, 'utf8'));
      if (!m || m.version === 2 || !Array.isArray(m.stages) || m.abandoned) continue;
      if (m.stages.every((st) => st && (st.status === 'done' || st.status === 'skipped'))) continue;
      out.push({ slug: d.name, dir: path.join(base, d.name), file });
    } catch {
      // Not a readable manifest: left alone.
    }
  }
  return out;
}

// Everything the 3.0 migration would do to this repo (reads files, writes nothing).
// -> { remove: [{ to }] (files under the dropped folders, plus ci-check and workflow-check), dirs: [folder], workflowNotes,
//      ci: { action: 'remove' | 'keep' } | null, carry: { items, dropped } , rulesText: new text of rules.md or null,
//      config: { text, removed } | null, tasks: [...] }
export function planMigration(root, version, force, files) {
  const mig = { remove: [], dirs: [], workflowNotes: [], ci: null, carry: { items: [], dropped: [] }, rulesText: null, config: null, tasks: [] };
  for (const d of MIGRATED_DIRS) {
    const list = listFilesUnder(root, d);
    if (!list.length && !existsSync(path.join(root, d))) continue;
    mig.dirs.push(d);
    for (const to of list) mig.remove.push({ to });
  }
  for (const to of MIGRATED_FILES) if (existsSync(path.join(root, to)) && lstatSync(path.join(root, to)).isFile()) mig.remove.push({ to });

  // A workflow the team changed no longer exists: say so, since its content can't be applied any more.
  for (const to of listFilesUnder(root, '.shipline/workflows').filter((f) => f.endsWith('.yml'))) {
    const id = path.posix.basename(to, '.yml');
    const h = sha256(readFileSync(path.join(root, to)));
    if (!Object.prototype.hasOwnProperty.call(KNOWN[`.shipline/bin/shipped/${id}.yml`] || {}, h)) mig.workflowNotes.push(to);
  }

  // The 2.x pull-request check: removed only when it is still what Shipline wrote.
  const ciAbs = path.join(root, CI_WORKFLOW);
  if (existsSync(ciAbs) && lstatSync(ciAbs).isFile()) {
    const record = version.files || null;
    const h = sha256(readFileSync(ciAbs));
    const known = Object.prototype.hasOwnProperty.call(KNOWN[CI_WORKFLOW] || {}, h);
    const ours = known || Boolean(record && record[CI_WORKFLOW]);
    if (ours) mig.ci = { action: known || (record && record[CI_WORKFLOW] === h) || force ? 'remove' : 'keep' };
  }

  mig.carry = oldRulesCarryOver(root);
  if (mig.carry.items.length) {
    const target = path.join(root, RULES_FILE);
    const pending = [...files.add, ...files.replace].find((f) => f.to === RULES_FILE);
    const base = pending ? pending.data.toString('utf8') : readText(target);
    if (base !== null && base !== undefined) mig.rulesText = appendOldRules(base, mig.carry.items);
  }

  const cfgFile = path.join(root, '.shipline', 'config.yml');
  const cfgText = readText(cfgFile);
  if (cfgText !== null) {
    const r = removeConfigKeys(cfgText, DROPPED_CONFIG_KEYS);
    if (r.removed.length) mig.config = r;
  }
  if (version.interface < INTERFACE) mig.tasks = openLegacyTasks(root);
  return mig;
}

const migrationEmpty = (m) =>
  !m.remove.length && !m.dirs.length && !m.ci && !m.carry.items.length && !m.carry.dropped.length && !m.config && !m.tasks.length;

// Closes the open 2.x tasks: marked abandoned (resume refuses them), and the sessions bound to them are unbound.
function closeLegacyTasks(root, tasks) {
  const closed = [];
  for (const t of tasks) {
    try {
      const m = JSON.parse(readFileSync(t.file, 'utf8'));
      m.abandoned = { at: new Date().toISOString(), reason: CLOSED_REASON };
      writeFileSync(t.file, JSON.stringify(m, null, 2) + '\n');
      closed.push(t.dir);
    } catch {
      // A manifest that can't be rewritten stays as it is; the UI and hooks list any 2.x manifest as closed anyway.
    }
  }
  if (!closed.length) return;
  const store = peekStore(root);
  const stateDir = store ? path.join(store, 'state') : null;
  if (!stateDir || !existsSync(stateDir)) return;
  for (const f of readdirSync(stateDir)) {
    if (!f.endsWith('.json') || f.endsWith('.decision.json')) continue;
    try {
      const st = JSON.parse(readFileSync(path.join(stateDir, f), 'utf8'));
      if (st && typeof st.task_dir === 'string' && closed.some((d) => path.resolve(d) === path.resolve(st.task_dir))) rmSync(path.join(stateDir, f), { force: true });
    } catch {
      // Unreadable state: left alone.
    }
  }
}

// The preview lines of what the migration would do (also what `--dry-run` shows).
function migrationPreview(m) {
  const lines = [];
  for (const d of m.dirs) {
    const n = m.remove.filter((f) => f.to.startsWith(`${d}/`)).length;
    lines.push(`  - remove   ${d}/ (${n} file${n === 1 ? '' : 's'})${d === '.shipline/workflows' ? ': workflows no longer exist, the standard path replaces them' : ''}`);
  }
  for (const f of m.remove.filter((r) => MIGRATED_FILES.includes(r.to))) lines.push(`  - remove   ${f.to}`);
  for (const n of m.workflowNotes) lines.push(`  ! ${n} was edited. Workflows no longer exist, so its content is gone with the file; move anything you still need into .claude/skills/shipline-workflow/rules.md by hand.`);
  if (m.ci) {
    lines.push(
      m.ci.action === 'remove'
        ? `  - remove   ${CI_WORKFLOW} (unedited: the CI check no longer exists)`
        : `  = keep     ${CI_WORKFLOW} (you edited it; it no longer does anything and can be deleted)`,
    );
  }
  if (m.carry.items.length || m.carry.dropped.length) {
    for (const it of m.carry.items) lines.push(`  ~ carry    .shipline/rules/${it.file} -> "${it.section}" in rules.md, under "${it.section === OTHER_RULES_HEADING ? OTHER_RULES_HEADING : OLD_RULES_HEADING}"`);
    if (m.carry.dropped.length) lines.push(`  - drop     unedited rules: ${m.carry.dropped.join(', ')}`);
  }
  if (m.config) for (const k of m.config.removed) lines.push(`  - config   remove the \`${k}:\` key from .shipline/config.yml (no longer used)`);
  for (const t of m.tasks) lines.push(`  x close    task ${t.slug} (started on a workflow from Shipline 2.x; marked abandoned: "${CLOSED_REASON}")`);
  return lines;
}

// ---------- applying ----------

// What an edited file's new version is written as when the team keeps its own (never loaded by Claude Code or GitHub).
const SIDE_SUFFIX = '.shipline-new';

// The 'k'/'r'/'n'/'d' answers to the per-file question, by their first letter or whole word.
const FILE_CHOICES = { k: 'keep', keep: 'keep', r: 'replace', replace: 'replace', n: 'new', new: 'new', w: 'new' };
const REMOVED_CHOICES = { k: 'keep', keep: 'keep', d: 'delete', delete: 'delete' };

async function defaultAsk(question) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return (await rl.question(question)).trim().toLowerCase();
  } finally {
    rl.close();
  }
}

const diffCounts = (diff) => ({
  added: diff.filter((l) => /^ {4}\+ /.test(l)).length,
  removed: diff.filter((l) => /^ {4}- /.test(l)).length,
});

// Asks, for each edited file, what to do with it (keep mine / replace / write .shipline-new / show the diff; a file no
// longer shipped: keep / delete). Sets `choice` on every entry. Nothing is written here.
async function askConflicts(conflicts, ask) {
  for (const c of conflicts) {
    if (c.removed) {
      for (;;) {
        const a = await ask(`\n${c.to} is no longer shipped, and your team edited it.\n  [k]eep it / [d]elete it: `);
        if (REMOVED_CHOICES[a]) {
          c.choice = REMOVED_CHOICES[a];
          break;
        }
      }
      continue;
    }
    const n = diffCounts(c.diff);
    console.log(`\n${c.to}: edited by your team (the new version adds ${n.added} and removes ${n.removed} line${n.added + n.removed === 1 ? '' : 's'} against yours)`);
    for (;;) {
      const a = await ask('  [k]eep mine / [r]eplace with new / write [n]ew as .shipline-new / show [d]iff: ');
      if (a === 'd' || a === 'diff') {
        console.log(c.diff.join('\n'));
      } else if (FILE_CHOICES[a]) {
        c.choice = FILE_CHOICES[a];
        break;
      }
    }
  }
}

class StepError extends Error {
  constructor(step, cause, extra = '') {
    super(`${step}: ${cause && cause.message ? cause.message : cause}${extra}`);
    this.step = step;
  }
}

function apply(root, ctx) {
  const { files, shared, migration } = ctx;
  let step = 'writing files';
  try {
    for (const f of [...files.add, ...files.replace]) {
      const abs = path.join(root, f.to);
      mkdirSync(path.dirname(abs), { recursive: true });
      writeFileSync(abs, f.data);
    }
    for (const f of files.remove) rmSync(path.join(root, f.to), { force: true });
    for (const d of migration.dirs) rmSync(path.join(root, d), { recursive: true, force: true });
    for (const f of migration.remove) rmSync(path.join(root, f.to), { force: true });
    if (migration.ci && migration.ci.action === 'remove') rmSync(path.join(root, CI_WORKFLOW), { force: true });
    if (migration.rulesText !== null) {
      mkdirSync(path.dirname(path.join(root, RULES_FILE)), { recursive: true });
      writeFileSync(path.join(root, RULES_FILE), migration.rulesText);
    }
    if (migration.config) writeFileSync(path.join(root, '.shipline', 'config.yml'), migration.config.text);
    // Folders the removals left empty (the designer skill's, .github/workflows/ when the CI file was all it held).
    for (const to of [...files.remove, ...migration.remove, ...(migration.ci && migration.ci.action === 'remove' ? [{ to: CI_WORKFLOW }] : [])].map((f) => f.to)) {
      for (let d = path.dirname(path.join(root, to)); d !== root && isInside(root, d); d = path.dirname(d)) {
        try {
          rmdirSync(d); // only succeeds when empty
        } catch {
          break;
        }
      }
    }
    for (const c of ctx.conflicts || []) {
      const abs = path.join(root, c.to);
      if (c.choice === 'replace') writeFileSync(abs, c.data);
      else if (c.choice === 'new') writeFileSync(`${abs}${SIDE_SUFFIX}`, c.data);
      else if (c.choice === 'delete') rmSync(abs, { force: true });
    }
    if (shared.claude.text !== undefined && shared.claude.action !== 'skip') writeFileSync(path.join(root, 'CLAUDE.md'), shared.claude.text);
    if (shared.settings.text !== undefined) {
      mkdirSync(path.join(root, '.claude'), { recursive: true });
      writeFileSync(path.join(root, '.claude', 'settings.json'), shared.settings.text);
    }

    step = 'writing .shipline/bin/VERSION';
    const newVersion = { package: PACKAGE_VERSION, interface: INTERFACE, files: sortKeys({ ...files.hashes, ...shared.hashes }), excluded: ctx.excluded };
    writeFileSync(path.join(root, VERSION_FILE), JSON.stringify(newVersion, null, 2) + '\n');
  } catch (e) {
    throw new StepError(`upgrade failed while ${step}`, e, '\n.shipline/bin/VERSION was not rewritten, so the repo still reports its old version.');
  }
}

function sortKeys(o) {
  return Object.fromEntries(Object.keys(o).sort().map((k) => [k, o[k]]));
}

// ---------- for the workflow export ----------

// The plan to bring a repo's committed Shipline up to this version, as `runUpgrade` would make it, for the workflow export (which
// applies it in a temporary worktree and commits it). Reads files, writes nothing, asks nothing: an edited file is kept.
// -> { version, files, shared, migration, excluded, nothingToDo }; the caller checks the repo's version first.
export function planUpgrade(root, { force = false, source = null, keep = [] } = {}) {
  const version = readRepoVersion(root);
  const files = planFiles(root, version, force, { source, keep });
  const shared = planShared(root, version, force);
  const migration = planMigration(root, version, force, files);
  migration.tasks = []; // closing 2.x tasks is the store's business, and the export never touches it
  const excluded = [...(version.excluded || [])];
  const newVersion = { package: PACKAGE_VERSION, interface: INTERFACE, files: sortKeys({ ...files.hashes, ...shared.hashes }), excluded };
  const oldVersion = { package: version.package, interface: version.interface, files: version.files ? sortKeys(version.files) : null, excluded };
  const sharedActions = [shared.claude, shared.settings].filter((s) => s.action !== 'same' && s.action !== 'skip');
  const nothingToDo =
    !files.add.length && !files.replace.length && !files.remove.length && !sharedActions.length && migrationEmpty(migration) &&
    JSON.stringify(newVersion) === JSON.stringify(oldVersion);
  return { version, files, shared, migration, excluded, nothingToDo };
}

// Writes a plan from planUpgrade (VERSION last). Throws a StepError when a write fails.
export function applyUpgrade(root, plan) {
  apply(root, { files: plan.files, shared: plan.shared, migration: plan.migration, excluded: plan.excluded, conflicts: [] });
}

// ---------- entry point ----------

// Returns a process exit code. `report` (optional) gets `outcome` for `upgrade --all`: 'upgraded', 'current',
// 'dry-run', 'declined' or 'failed'.
export async function runUpgrade({ target, yes = false, dryRun = false, force = false, perFile = true, ask = defaultAsk, report = {} } = {}) {
  const root = path.resolve(target || process.cwd());
  report.outcome = 'failed';
  if (!existsSync(root) || !lstatSync(root).isDirectory()) {
    console.error(`shipline: ${root} is not a directory.`);
    return 1;
  }
  if (!existsSync(path.join(root, '.shipline', 'config.yml'))) {
    console.error('shipline: no .shipline/ found here. Set the repo up first (Commit workflow to repo in the Shipline app).');
    return 1;
  }
  // The repo has Shipline: it belongs in the machine-wide project list (a dry run changes nothing).
  if (!dryRun) registerQuietly(root);

  const version = readRepoVersion(root);
  // 1.0 is the first version with an upgrade path. Older repos (including ones with no VERSION file) start over.
  if (isPreOne(version)) {
    console.error(`shipline: ${preOneMessage(version)} Nothing was changed.`);
    return 1;
  }
  const rel = compareInterface(version, INTERFACE);
  if (rel === 'repo-newer' || (rel === 'same' && semverGt(version.package, PACKAGE_VERSION))) {
    const v = version.package || `interface ${version.interface}`;
    console.error(`shipline: this repo was set up with Shipline ${v}, which is newer than this version (${PACKAGE_VERSION}). Update the Shipline app. Nothing was changed.`);
    return 1;
  }

  let files;
  let shared;
  let migration;
  try {
    files = planFiles(root, version, force);
    shared = planShared(root, version, force);
    migration = planMigration(root, version, force, files);
  } catch (e) {
    console.error(`shipline: ${e.message}`);
    return 1;
  }

  // The scripts in .shipline/bin/ must all be the same version (new ones may need new exports from lib.mjs), so an
  // edited one stops the whole upgrade before anything is written, unless --force replaces them all.
  const editedBin = force ? [] : files.skip.filter((f) => !f.removed && /^\.shipline\/bin\/[^/]+$/.test(f.to) && f.to !== VERSION_FILE);
  if (editedBin.length) {
    const lines = [
      `shipline: .shipline/bin/ has local edits (${editedBin.map((f) => f.to.replace('.shipline/bin/', '')).join(', ')}). Its scripts must all be the same version, so upgrade won't replace only some of them. Save your edits, run \`node packages/cli/scripts/dev-cli.mjs upgrade --force\`, then re-apply them. Nothing was changed.`,
    ];
    for (const f of editedBin) lines.push('', `  ${f.to}: changes it would get`, ...f.diff);
    console.error(lines.join('\n'));
    return 1;
  }

  const excluded = [...(version.excluded || [])];
  const newVersion = { package: PACKAGE_VERSION, interface: INTERFACE, files: sortKeys({ ...files.hashes, ...shared.hashes }), excluded };
  const oldVersion = { package: version.package, interface: version.interface, files: version.files ? sortKeys(version.files) : null, excluded };
  const versionChanged = JSON.stringify(newVersion) !== JSON.stringify(oldVersion);

  const sharedActions = [shared.claude, shared.settings].filter((s) => s.action !== 'same' && s.action !== 'skip');
  const skipped = [...files.skip, ...(shared.claude.action === 'skip' ? [{ to: 'CLAUDE.md (Shipline block)', diff: shared.claude.diff }] : []), ...(shared.settings.action === 'skip' ? [{ to: '.claude/settings.json (Shipline hook entries and allow rules)', diff: shared.settings.diff }] : [])];
  const nothingToDo = !files.add.length && !files.replace.length && !files.remove.length && !sharedActions.length && migrationEmpty(migration) && !versionChanged;

  if (nothingToDo) {
    console.log('Already up to date.');
    if (skipped.length) console.log(`Skipped (edited by your team; use --force to replace): ${skipped.map((s) => s.to).join(', ')}`);
    report.outcome = 'current';
    return 0;
  }

  // ---- preview ----
  const out = [];
  out.push(`Shipline upgrade for ${root}`);
  out.push(`  repo: ${version.package || 'unknown'} (interface ${version.interface}) -> ${PACKAGE_VERSION} (interface ${INTERFACE})`);
  out.push('', 'Files');
  for (const f of files.add) out.push(`  + add      ${f.to}`);
  for (const f of files.replace) out.push(`  ~ replace  ${f.to}${f.forced ? ' (edited, --force)' : f.merged ? ': merged with your edits; look for (review)' : ''}`);
  for (const f of files.remove) out.push(`  - remove   ${f.to}`);
  if (![...files.add, ...files.replace, ...files.remove].length) out.push('  (no file changes)');
  for (const s of skipped) {
    out.push(`  ! skip     ${s.to}: edited by your team${s.removed ? ' (no longer shipped)' : ''}; use --force to replace. Changes it would get:`);
    out.push(...s.diff);
  }
  out.push('', 'Shared files');
  out.push(`  CLAUDE.md block: ${shared.claude.action}`);
  out.push(`  .claude/settings.json (hook entries, allow rules for ~/.shipline): ${shared.settings.action}`);
  const migrationLines = migrationPreview(migration);
  if (migrationLines.length) out.push('', 'Standard path (3.0) migration', ...migrationLines);

  const warnings = [];
  if (shared.readNotGuarded) {
    warnings.push('Your Shipline hook entries in .claude/settings.json were edited, so reading credential files (the Read and Grep tools) is not guarded. Add Read and Grep to the PreToolUse matcher to enable it.');
  }
  if (shared.noRunHook) {
    warnings.push('Your Shipline hook entries in .claude/settings.json were edited and still run the hook scripts directly, so a crashing hook turns its checks off without a warning. Change them to run `node "$CLAUDE_PROJECT_DIR/.shipline/bin/run-hook.mjs" <guard|session-start|prompt-submit|record-answer>`.');
  }
  if (warnings.length) out.push('', 'Warnings', ...warnings.map((w) => `  ! ${w}`));
  console.log(out.join('\n'));

  // Edited Shipline files (outside .shipline/bin/, which stays all or nothing, see above): asked about one by one in a
  // terminal; with --yes (and for `upgrade --all`) the new version is written next to the file as <file>.shipline-new.
  const conflicts = files.skip.filter((f) => !/^\.shipline\/bin\/[^/]+$/.test(f.to) || f.removed);
  const interactive = !yes && perFile;
  for (const c of conflicts) c.choice = c.removed ? 'keep' : 'new';
  if (conflicts.length) {
    const lines = ['', 'Edited files'];
    for (const c of conflicts) {
      if (dryRun && interactive) lines.push(`  ? ${c.to}: you would be asked: ${c.removed ? 'keep or delete' : 'keep mine, replace, write .shipline-new, or show the diff'}`);
      else if (c.removed) lines.push(`  = keep     ${c.to} (no longer shipped; your edit stays)`);
      else lines.push(`  + new      ${c.to}${SIDE_SUFFIX}${interactive ? ' (unless you choose otherwise)' : ''}`);
    }
    console.log(lines.join('\n'));
  }

  if (dryRun) {
    console.log('\nDry run, nothing written.');
    report.outcome = 'dry-run';
    return 0;
  }

  if (!yes) {
    if (!process.stdin.isTTY) {
      console.error('\nshipline: not a terminal, so there is nobody to confirm. Re-run with --yes to apply, or --dry-run to preview.');
      return 1;
    }
    if (interactive && conflicts.length) await askConflicts(conflicts, ask);
    const answer = await ask('\nApply these changes? [y/N] ');
    if (answer !== 'y' && answer !== 'yes') {
      console.log('Cancelled, nothing was changed.');
      report.outcome = 'declined';
      return 1;
    }
  }

  for (const c of conflicts) if (c.choice === 'replace') files.hashes[c.to] = c.newHash;
  for (const c of conflicts) if (c.choice === 'delete') delete files.hashes[c.to];
  try {
    apply(root, { files, shared, migration, excluded, conflicts });
  } catch (e) {
    console.error(`shipline: ${e.message}`);
    return 1;
  }

  // The new interface may use a different store folder: bring this checkout's tasks over now, not on the first hook run.
  try {
    storeDir(root);
  } catch (e) {
    console.warn(`shipline: ${e.message}`);
  }
  // The tasks are listed after that move, so the ones that came over from an older store folder are closed too.
  if (version.interface < INTERFACE) closeLegacyTasks(root, openLegacyTasks(root));
  const sideFiles = conflicts.filter((c) => c.choice === 'new').map((c) => `${c.to}${SIDE_SUFFIX}`);
  if (sideFiles.length) console.log(`\nYour edited files were kept. Merge these by hand, then delete the ${SIDE_SUFFIX} files:\n${sideFiles.map((f) => `  ${f}`).join('\n')}`);

  console.log(`\nUpgraded to ${PACKAGE_VERSION} (interface ${INTERFACE}).

Next:
  - review and commit the changes;${files.merged.length ? '\n  - rules.md: merged with your edits; look for (review) in .claude/skills/shipline-workflow/rules.md;' : ''}${migration.carry.items.length ? '\n  - review "From your old rules (review)" in .claude/skills/shipline-workflow/rules.md (/shipline-setup helps fold it in);' : ''}
  - restart any running Claude Code sessions so they pick up the new hooks.`);
  report.outcome = 'upgraded';
  return 0;
}

// `upgrade --all`: runUpgrade once per registered repo (sorted by path, skipping the ones whose folder is gone), each
// with its own preview and confirmation (or --yes / --dry-run). One repo failing is reported and the run goes on.
// Prints a summary; returns 1 when any repo failed.
export async function runUpgradeAll({ yes = false, dryRun = false, force = false } = {}) {
  const projects = listProjects()
    .filter((p) => typeof p.root === 'string')
    .sort((a, b) => a.root.localeCompare(b.root));
  if (projects.length === 0) {
    console.log('No registered repos. `init`, `ui` or `upgrade` in a repo adds it to the list.');
    return 0;
  }
  const tally = { upgraded: [], current: [], dryRun: [], declined: [], missing: [], failed: [] };
  for (const p of projects) {
    if (probeStateOf(p.root) === 'missing') {
      tally.missing.push(p.root);
      continue;
    }
    console.log(`\n=== ${p.root} ===`);
    const report = {};
    try {
      await runUpgrade({ target: p.root, yes, dryRun, force, perFile: false, report });
    } catch (e) {
      console.error(`shipline: ${e && e.message ? e.message : e}`);
      report.outcome = 'failed';
    }
    const key = { upgraded: 'upgraded', current: 'current', 'dry-run': 'dryRun', declined: 'declined' }[report.outcome] || 'failed';
    tally[key].push(p.root);
  }
  const line = (label, list) => (list.length ? `  ${label}: ${list.length}\n${list.map((r) => `    ${r}`).join('\n')}` : `  ${label}: 0`);
  console.log(`\nSummary (${projects.length} repo${projects.length === 1 ? '' : 's'})`);
  console.log(
    [
      dryRun ? line('previewed (dry run)', tally.dryRun) : line('upgraded', tally.upgraded),
      line('already current', tally.current),
      line('declined', tally.declined),
      line('skipped (folder not found)', tally.missing),
      line('failed', tally.failed),
    ].join('\n'),
  );
  return tally.failed.length > 0 ? 1 : 0;
}
