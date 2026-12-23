// Commit the workflow to a repo (the desktop app): an export for teammates. The app keeps using the machine setup; this writes
// the same workflow into the repo (hooks, skills, agents, rules, config) on a branch, and opens a pull request for it.
//
//   planExport(ctx, { base, replaceConfig })   what would be written and why it may be refused. Reads only (it makes a scratch
//                                              copy of a few files of the base branch in the system temp folder).
//   runExport(ctx, { base, replaceConfig })    fetch, a temporary worktree, the files, a commit, a push and the PR.
//   retryPr(ctx, { base })                     step 5 only, after the branch was pushed but `gh` could not open the PR.
//
// The user's checkout, branch and working tree are never touched, no task store is made and the repo is not registered: all the
// work happens in a temporary worktree (the system temp folder) that is removed at the end. Node 22+, no dependencies.
import { execFile } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  INTERFACE,
  compareInterface,
  isPreOne,
  preOneMessage,
  readRepoVersion,
  semverGt,
} from '../interface.mjs';
import {
  HOOK_MARK,
  PACKAGE_VERSION,
  START,
  TEMPLATES,
  VERSION_FILE,
  ownedTemplateFiles,
  sha256,
} from '../hashes.mjs';
import {
  RULES_PATH,
  UI_AGENT,
  applyInstall,
  fillCommands,
  listNames,
  parseSettings,
  planInstall,
  shippedAgents,
} from '../install.mjs';
import { applyUpgrade, isUnedited, lineDiff, planUpgrade } from '../upgrade.mjs';
import { detectUi } from '../detect-ui.mjs';
import { homeForModel, machinePaths, readMachineData, renderMachineText } from '../machine.mjs';
import { startSpec } from './claude.mjs';
import { HttpError, laptopOnly } from './http.mjs';
import { ghBin, parsePr } from './pr.mjs';

export const BRANCH = 'shipline/workflow';
const CONFIG_PATH = '.shipline/config.yml';
const SETTINGS_PATH = '.claude/settings.json';
const CLAUDE_MD = 'CLAUDE.md';
const DIFF_FILES = new Set([SETTINGS_PATH, CLAUDE_MD, CONFIG_PATH, RULES_PATH]);
const DIFF_LINE_LIMIT = 400;
const GIT_TIMEOUT_MS = 300_000;
const GH_TIMEOUT_MS = 60_000;
const PR_LOOKUP_TIMEOUT_MS = 10_000;
// The stages a run goes through, for the dialog's progress line.
export const STAGES = ['fetching', 'preparing', 'committing', 'pushing', 'opening'];

const running = new Map(); // root -> { stage }: one run per repo at a time
const lastRuns = new Map(); // root -> { base, title, body }: what "Open pull request" (retry) needs

// ---------- git and gh ----------

function exec(command, args, { cwd, timeout = GIT_TIMEOUT_MS, encoding = 'utf8', input } = {}) {
  const spec = startSpec(command, args);
  return new Promise((resolve) => {
    const child = execFile(
      spec.command,
      spec.args,
      {
        ...spec.options,
        cwd,
        timeout,
        encoding,
        maxBuffer: 64 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      },
      (err, stdout, stderr) =>
        resolve({
          ok: !err,
          code: err ? (typeof err.code === 'number' ? err.code : -1) : 0,
          missing: Boolean(err && err.code === 'ENOENT'),
          stdout: encoding === 'buffer' ? stdout : String(stdout),
          stderr: String(stderr),
        }),
    );
    if (input !== undefined) child.stdin.end(input);
  });
}
const git = (cwd, args, opts) => exec('git', args, { ...opts, cwd });
const text = (r) =>
  (r.stderr.trim() || r.stdout.trim() || 'git failed').split('\n').slice(-6).join('\n');

// ---------- where to branch from ----------

// { hasRemote, base, branches }: the repo's default branch (origin/HEAD, else main or master), or null with the branches to
// pick from. `wanted` (the user's pick) wins when it is one of the branches. Without a remote the base is a local branch.
async function locate(root, wanted) {
  const hasRemote = (await git(root, ['remote', 'get-url', 'origin'])).ok;
  const list = await git(root, [
    'for-each-ref',
    '--format=%(refname:short)',
    hasRemote ? 'refs/remotes/origin' : 'refs/heads',
  ]);
  const branches = list.stdout
    .split('\n')
    .map((n) => n.trim())
    .filter(Boolean)
    .map((n) => (hasRemote ? n.replace(/^origin\//, '') : n))
    .filter((n) => n && n !== 'HEAD' && n !== 'origin' && (hasRemote || n !== BRANCH));
  if (typeof wanted === 'string' && wanted) {
    return { hasRemote, base: branches.includes(wanted) ? wanted : null, branches };
  }
  let base = null;
  if (hasRemote) {
    const head = await git(root, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
    const name = head.ok ? head.stdout.trim().replace(/^origin\//, '') : '';
    if (name && branches.includes(name)) base = name;
  }
  if (!base) base = ['main', 'master'].find((n) => branches.includes(n)) || null;
  if (!base && !hasRemote) {
    const cur = await git(root, ['symbolic-ref', '--short', 'HEAD']);
    base = cur.ok && cur.stdout.trim() && cur.stdout.trim() !== BRANCH ? cur.stdout.trim() : null;
  }
  return { hasRemote, base, branches };
}

const refOf = (loc) => (loc.hasRemote ? `origin/${loc.base}` : loc.base);

// Copies the few files of `ref` that decide what the export does (.shipline/, CLAUDE.md, the settings, Shipline's own skills and
// the agents) into `dir`, so the plan reads the base branch and not whatever the user's checkout holds.
async function materialize(root, ref, dir) {
  const tree = await git(root, ['ls-tree', '-r', '-z', '--full-tree', ref], { encoding: 'buffer' });
  if (!tree.ok) throw new Error(text(tree));
  for (const entry of tree.stdout.toString('utf8').split('\0')) {
    const m = /^(\d+) (\w+) ([0-9a-f]+)\t(.*)$/s.exec(entry);
    if (!m || m[2] !== 'blob' || (m[1] !== '100644' && m[1] !== '100755')) continue;
    const p = m[4];
    const wanted =
      p === CLAUDE_MD ||
      p === '.shipline' ||
      p === '.claude' ||
      p.startsWith('.shipline/') ||
      p === SETTINGS_PATH ||
      /^\.claude\/agents\/[^/]+\.md$/.test(p) ||
      /^\.claude\/skills\/shipline-[^/]+\//.test(p) ||
      p === '.github/workflows/shipline.yml';
    if (!wanted) continue;
    const blob = await git(root, ['cat-file', 'blob', m[3]], { encoding: 'buffer' });
    if (!blob.ok) throw new Error(text(blob));
    const abs = path.join(dir, p);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, blob.stdout);
  }
}

// ---------- the app's own config.yml and rules.md, as the committed form ----------

const shQuote = (p) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(p) ? p : `'${p.replace(/'/g, `'\\''`)}'`);
const MACHINE_HEADER = /^# Shipline machine config:.*\n# `commands` below is not used:.*\n/;

// config.yml: the machine one (Workflow settings) with this repo's commands (test, lint, build, dev, qa) filled in.
function exportConfig(root) {
  let t = readFileSync(machinePaths().config, 'utf8').replace(
    MACHINE_HEADER,
    '# Shipline config. Edit by hand or run /shipline-setup in Claude Code.\n',
  );
  t = fillCommands(t, readMachineData(root).commands);
  // `steps.agents` and a custom step's `agent` name Shipline's agents as `shipline:<name>`; in a committed repo they are the
  // repo's own `.claude/agents` files, named bare.
  return t.replace(
    /^([ \t]*(?:-[ \t]+)?(?:agent|plan|build|qa|reviewer|plan_review|security_review|research|debug|docs|wireframes):[ \t]+)(["']?)shipline:([A-Za-z0-9][A-Za-z0-9_.-]*)\2([ \t]+#.*)?$/gm,
    '$1$3$4',
  );
}

// rules.md: the machine one, with the machine's paths and the plugin's names turned back into the committed form
// (`node .shipline/bin/stage.mjs`, `shipline-workflow`, the agent names). The unedited file is exactly the shipped one.
function exportRules() {
  const p = machinePaths();
  const shipped = readFileSync(
    path.join(TEMPLATES, 'claude', 'skills', 'shipline-workflow', 'rules.md'),
    'utf8',
  );
  const mine = readFileSync(p.rules, 'utf8');
  if (mine === renderMachineText(shipped)) return shipped;
  let t = mine;
  const swap = (from, to) => {
    if (from) t = t.split(from).join(to);
  };
  swap(shQuote(p.stage), 'node .shipline/bin/stage.mjs');
  swap(p.stage, 'node .shipline/bin/stage.mjs');
  swap(shQuote(p.qaRun), 'node .shipline/bin/qa-run.mjs');
  swap(p.qaRun, 'node .shipline/bin/qa-run.mjs');
  swap(`${p.security}/`, '.claude/skills/shipline-workflow/security/');
  swap(`${p.contracts}/`, '.claude/skills/shipline-workflow/contracts/');
  swap(p.rules, RULES_PATH);
  swap(p.config, CONFIG_PATH);
  swap(`${p.bin}/`, '.shipline/bin/');
  swap(p.bin, '.shipline/bin');
  if (homeForModel() !== '~/.shipline') swap(homeForModel(), '~/.shipline');
  return t
    .replace(/shipline:(shipline-(?:workflow|setup))/g, '$1')
    .replace(new RegExp(`shipline:(${shippedAgents().join('|')})(?![\\w-])`, 'g'), '$1');
}

// ---------- planning one tree ----------

const refuse = (reason, message, paths) => ({
  reason,
  message,
  ...(paths && paths.length ? { paths } : {}),
});

function diffText(before, after) {
  if (before === after) return undefined;
  const lines =
    before === null
      ? after
          .replace(/\n$/, '')
          .split('\n')
          .map((l) => `+ ${l}`)
      : lineDiff(before, after).map((l) => l.slice(4));
  return (
    lines.length > DIFF_LINE_LIMIT ? [...lines.slice(0, DIFF_LINE_LIMIT), '...'] : lines
  ).join('\n');
}

const readOrNull = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : null);

// What the export does to the tree in `dir` (the base branch's files, or the worktree): the view for the dialog, the refusal
// (if any), and `apply()` which writes it. Reads only; apply() is the one place that writes.
function planTree(dir, { uiDetected, replaceConfig, config, rules }) {
  const out = { mode: 'install', files: [], notes: [], refused: null, apply: null };
  const settingsText = readOrNull(path.join(dir, SETTINGS_PATH));
  try {
    parseSettings(settingsText);
  } catch (e) {
    out.refused = refuse(
      'bad-settings',
      /not valid JSON/.test(e.message)
        ? "`.claude/settings.json` isn't valid JSON; fix it first."
        : e.message.replace(/; nothing was written\.$/, '.'),
    );
    return out;
  }
  const claudeMd = readOrNull(path.join(dir, CLAUDE_MD));
  const hasVersion = existsSync(path.join(dir, VERSION_FILE));
  const hasConfig = existsSync(path.join(dir, CONFIG_PATH));

  // A pre-1.0 install (no VERSION, or one that names a package below 1.0.0) is updated by path: Shipline's files are
  // replaced, the team's agent files, config and rules are kept.
  if (hasConfig && isPreOne(readRepoVersion(dir)))
    return planLegacyUpdate(dir, out, { replaceConfig, config, rules, settingsText, claudeMd });
  if (hasVersion && hasConfig)
    return planUpdate(dir, out, { replaceConfig, config, rules, settingsText, claudeMd });

  const found = [];
  if (hasVersion) found.push(VERSION_FILE);
  if (hasConfig) found.push(CONFIG_PATH);
  if (claudeMd && claudeMd.includes(START)) found.push(CLAUDE_MD);
  if (settingsText && settingsText.includes(HOOK_MARK)) found.push(SETTINGS_PATH);
  if (found.length) {
    out.refused = refuse(
      'partial',
      'This repo has part of a Shipline setup; remove these files first.',
      found,
    );
    return out;
  }

  const agents = shippedAgents();
  const info = {
    agents,
    installAgents: agents.filter((a) => a !== UI_AGENT || uiDetected),
    repoAgents: listNames(path.join(dir, '.claude', 'agents')),
    detected: {},
  };
  const plan = planInstall(dir, info, { source: { config, rules } });
  if (plan.mergeError) {
    out.refused = refuse('bad-settings', plan.mergeError.replace(/; nothing was written\.$/, '.'));
    return out;
  }
  if (plan.collisions.length) {
    out.refused = refuse(
      'collision',
      "These files already exist and are not Shipline's; move them first.",
      plan.collisions,
    );
    return out;
  }
  for (const f of plan.writes) {
    const t = f.data.toString('utf8');
    out.files.push({
      path: f.to,
      action: 'create',
      ...(DIFF_FILES.has(f.to) ? { diff: diffText(null, t) } : {}),
    });
  }
  out.files.push({ path: VERSION_FILE, action: 'create' });
  out.files.push({
    path: SETTINGS_PATH,
    action: plan.settings.before === null ? 'create' : 'update',
    diff: diffText(plan.settings.before, plan.settings.after),
  });
  out.files.push({
    path: CLAUDE_MD,
    action: plan.claudeMd.before === null ? 'create' : 'update',
    diff: diffText(plan.claudeMd.before, plan.claudeMd.after),
  });
  for (const p of plan.excluded) {
    if (info.repoAgents.includes(path.posix.basename(p, '.md')))
      out.notes.push(`${p} already exists, so the repo's own agent is kept.`);
  }
  out.apply = () => applyInstall(dir, plan, { store: false });
  return out;
}

function planUpdate(dir, out, { replaceConfig, config, rules, settingsText, claudeMd }) {
  out.mode = 'update';
  const version = readRepoVersion(dir);
  if (isPreOne(version)) {
    out.refused = refuse('too-old', preOneMessage(version));
    return out;
  }
  const rel = compareInterface(version, INTERFACE);
  if (rel === 'repo-newer' || (rel === 'same' && semverGt(version.package, PACKAGE_VERSION))) {
    out.refused = refuse(
      'repo-newer',
      `This repo's committed Shipline (${version.package || `interface ${version.interface}`}) is newer than this app's (${PACKAGE_VERSION}). Update the app first.`,
    );
    return out;
  }
  const plan = planUpgrade(dir, {
    source: replaceConfig ? { [RULES_PATH]: Buffer.from(rules) } : null,
    keep: replaceConfig ? [] : [RULES_PATH],
  });
  const editedBin = plan.files.skip.filter(
    (f) => !f.removed && /^\.shipline\/bin\/[^/]+$/.test(f.to) && f.to !== VERSION_FILE,
  );
  if (editedBin.length) {
    out.refused = refuse(
      'edited-bin',
      "The scripts in .shipline/bin/ have local edits, and they must all be the same version, so the export can't update them. Save your edits, remove the changes, then try again.",
      editedBin.map((f) => f.to),
    );
    return out;
  }

  return describeUpdate(dir, out, plan, { replaceConfig, config, settingsText, claudeMd });
}

const AGENT_FILE = /^\.claude\/agents\/[^/]+\.md$/;

// A pre-1.0 install (F1-1): Shipline's files are identified by path, not by hash. The scripts in .shipline/bin/, the hook
// entries in settings.json, the shipline-* skills and the CLAUDE.md block are replaced, the 2.x -> 3.0 migration is applied
// as `upgrade` does, and the scripts that are no longer shipped go. config.yml, rules.md and every agent file are kept
// (edits can't be detected), except the agent files a 0.7-style VERSION record shows to be unedited. VERSION is written
// with a `files` record and an `excluded` list naming the agent files that were kept, so later updates can tell edits apart.
function planLegacyUpdate(dir, out, { replaceConfig, config, rules, settingsText, claudeMd }) {
  out.mode = 'update';
  const version = readRepoVersion(dir);
  const keptAgents = [];
  for (const f of ownedTemplateFiles()) {
    if (!AGENT_FILE.test(f.to)) continue;
    const abs = path.join(dir, f.to);
    if (!existsSync(abs)) continue;
    if (!isUnedited(sha256(readFileSync(abs)), f.to, version.files)) keptAgents.push(f.to);
  }
  const plan = planUpgrade(dir, {
    force: true,
    source: replaceConfig ? { [RULES_PATH]: Buffer.from(rules) } : null,
    keep: [...(replaceConfig ? [] : [RULES_PATH]), ...keptAgents],
  });
  // Scripts of an older Shipline that this one no longer ships.
  const shipped = new Set(ownedTemplateFiles().map((f) => f.to));
  const binDir = path.join(dir, '.shipline', 'bin');
  const dropped = new Set(plan.files.remove.map((f) => f.to));
  if (existsSync(binDir))
    for (const name of readdirSync(binDir).sort()) {
      const to = `.shipline/bin/${name}`;
      if (!name.endsWith('.mjs') || shipped.has(to) || dropped.has(to)) continue;
      if (!plan.migration.remove.some((f) => f.to === to)) plan.files.remove.push({ to });
    }
  plan.excluded = [...new Set([...plan.excluded, ...keptAgents])].sort();
  plan.nothingToDo = false; // VERSION is written
  describeUpdate(dir, out, plan, { replaceConfig, config, settingsText, claudeMd });
  for (const p of keptAgents)
    out.notes.push(`${p} is kept as it is; it may reference old commands, so review it.`);
  const ci = '.github/workflows/shipline.yml';
  if (
    existsSync(path.join(dir, ci)) &&
    !(plan.migration.ci && plan.migration.ci.action === 'remove')
  )
    out.notes.push(`${ci} is kept: it isn't a file this Shipline can tell is its own.`);
  return out;
}

// The dialog's view of an upgrade plan (files, diffs, notes), and `apply()` for it.
function describeUpdate(dir, out, plan, { replaceConfig, config, settingsText, claudeMd }) {
  const { files, shared, migration } = plan;
  const view = (p, action, diff) =>
    out.files.push({ path: p, action, ...(diff !== undefined ? { diff } : {}) });
  const current = (p) => readOrNull(path.join(dir, p));
  for (const f of files.add)
    view(
      f.to,
      'create',
      DIFF_FILES.has(f.to) ? diffText(null, f.data.toString('utf8')) : undefined,
    );
  for (const f of files.replace)
    view(
      f.to,
      'update',
      DIFF_FILES.has(f.to) ? diffText(current(f.to), f.data.toString('utf8')) : undefined,
    );
  for (const f of files.remove) view(f.to, 'remove');
  if (replaceConfig) {
    const before = current(CONFIG_PATH);
    if (before !== config) {
      files.replace.push({ to: CONFIG_PATH, data: Buffer.from(config), forced: true });
      view(CONFIG_PATH, 'update', diffText(before, config));
    }
    migration.config = null; // the app's config has no removed keys
  } else {
    out.notes.push('config.yml and rules.md are kept as the repo has them.');
    if (migration.config)
      view(CONFIG_PATH, 'update', diffText(current(CONFIG_PATH), migration.config.text));
  }
  for (const f of migration.remove) view(f.to, 'remove');
  if (migration.ci && migration.ci.action === 'remove')
    view('.github/workflows/shipline.yml', 'remove');
  if (
    migration.rulesText !== null &&
    !files.replace.some((f) => f.to === RULES_PATH) &&
    !files.add.some((f) => f.to === RULES_PATH)
  )
    view(RULES_PATH, 'update', diffText(current(RULES_PATH), migration.rulesText));
  if (shared.settings.action !== 'same' && shared.settings.action !== 'skip')
    view(
      SETTINGS_PATH,
      settingsText === null ? 'create' : 'update',
      diffText(settingsText, shared.settings.text),
    );
  if (shared.claude.action === 'add' || shared.claude.action === 'replace')
    view(
      CLAUDE_MD,
      claudeMd === null ? 'create' : 'update',
      diffText(claudeMd, shared.claude.text),
    );
  for (const s of files.skip) {
    out.notes.push(
      s.removed
        ? `${s.to} was edited and is no longer shipped; it is kept.`
        : `${s.to} was edited by your team; it is kept as it is.`,
    );
  }
  if (shared.claude.action === 'skip')
    out.notes.push('The Shipline block in CLAUDE.md was edited by your team; it is kept as it is.');
  if (shared.settings.action === 'skip')
    out.notes.push(
      "Shipline's entries in .claude/settings.json were edited by your team; they are kept as they are.",
    );
  const extras = replaceConfig && files.replace.some((f) => f.to === CONFIG_PATH);
  view(VERSION_FILE, existsSync(path.join(dir, VERSION_FILE)) ? 'update' : 'create');
  if (plan.nothingToDo && !extras) {
    out.files = [];
    out.notes = [];
    out.refused = refuse('up-to-date', "The repo's committed workflow is already up to date.");
    return out;
  }
  out.apply = () => applyUpgrade(dir, plan);
  return out;
}

// ---------- the plan for the dialog ----------

// The open PR of the local branch `shipline/workflow`, or null (gh missing, signed out or no PR all answer null).
async function openPrOfBranch(root) {
  const r = await exec(ghBin(), ['pr', 'view', BRANCH, '--json', 'number,url,state'], {
    cwd: root,
    timeout: PR_LOOKUP_TIMEOUT_MS,
  });
  const pr = r.ok ? parsePr(r.stdout) : null;
  return pr && pr.state === 'OPEN' ? pr : null;
}

async function branchExists(root) {
  return (await git(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${BRANCH}`])).ok;
}

async function branchRefusal(root) {
  const pr = await openPrOfBranch(root);
  return {
    ...refuse('branch-exists', 'A shipline/workflow branch already exists.'),
    ...(pr ? { prUrl: pr.url } : {}),
  };
}

const machineSources = (ctx) => ({ config: exportConfig(ctx.root), rules: exportRules() });

// What the export would do, for the preview. { base, branch, hasRemote, mode, files, notes, refused?, needsBase?, branches? }.
export async function planExport(ctx, { base: wanted = null, replaceConfig = false } = {}) {
  const loc = await locate(ctx.root, wanted);
  const view = {
    base: loc.base,
    branch: BRANCH,
    hasRemote: loc.hasRemote,
    mode: 'install',
    files: [],
    notes: [],
  };
  if (!loc.base) return { ...view, needsBase: true, branches: loc.branches };
  if (await branchExists(ctx.root)) return { ...view, refused: await branchRefusal(ctx.root) };
  const ref = refOf(loc);
  if (!(await git(ctx.root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])).ok) {
    return {
      ...view,
      refused: refuse('no-base', `Couldn't find ${ref}. Fetch the remote in a terminal first.`),
    };
  }
  const scratch = mkdtempSync(path.join(os.tmpdir(), 'shipline-export-plan-'));
  try {
    await materialize(ctx.root, ref, scratch);
    const plan = planTree(scratch, {
      uiDetected: detectUi(ctx.root).ui,
      replaceConfig,
      ...machineSources(ctx),
    });
    const { apply: _apply, ...rest } = plan;
    if (!rest.refused) delete rest.refused;
    return { ...view, ...rest };
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

// ---------- the run ----------

const PR_BODY = (update) =>
  [
    update
      ? 'This updates the Shipline workflow committed in this repo.'
      : 'This adds the Shipline workflow to this repo: a guided path for changes with Claude Code (plan, build, test, review and a pull request), with guardrails.',
    '',
    'How to use it: open this repo in a terminal and run `claude`. Trust the folder when asked, and the hooks, skills and agents in `.claude/` and `.shipline/` load. Ask for a change and Shipline guides it.',
    '',
    'The Shipline app is optional. The app keeps its own copy of the workflow and does not run these hooks.',
  ].join('\n');

async function removeWorktree(root, tmpRoot, wt, { dropBranch = false } = {}) {
  await git(root, ['worktree', 'remove', '--force', wt]);
  rmSync(tmpRoot, { recursive: true, force: true });
  await git(root, ['worktree', 'prune']);
  if (dropBranch) await git(root, ['branch', '-D', BRANCH]);
}

// The `gh pr create` call: { url } or { failed: { signIn, message } }.
async function openPr(root, { base, title, body }) {
  const r = await exec(
    ghBin(),
    ['pr', 'create', '--base', base, '--head', BRANCH, '--title', title, '--body', body],
    {
      cwd: root,
      timeout: GH_TIMEOUT_MS,
    },
  );
  const url = (s) => (/https?:\/\/\S+/.exec(s) || [])[0] || null;
  if (r.ok && url(r.stdout)) return { url: url(r.stdout) };
  const err = `${r.stderr}\n${r.stdout}`;
  // A PR for the branch already exists: gh names it.
  if (/already exists/i.test(err) && url(err)) return { url: url(err) };
  const signedOut =
    r.missing ||
    r.code === 4 ||
    /gh auth login|not logged in|authentication required|GH_TOKEN/i.test(err);
  if (signedOut)
    return { failed: { signIn: true, message: 'Sign in to GitHub to open the pull request.' } };
  if (
    /none of the git remotes|no github|not a github|could not resolve to a repository/i.test(err)
  ) {
    return {
      failed: {
        signIn: false,
        message:
          "This repo's remote isn't on GitHub, so the pull request wasn't opened. The branch is pushed.",
      },
    };
  }
  return {
    failed: {
      signIn: false,
      message: `The pull request wasn't opened: ${err.trim().split('\n').slice(-3).join(' ') || 'gh failed'}`,
    },
  };
}

const prFailure = (failed, base) => ({
  branch: BRANCH,
  base,
  pushed: true,
  stage: 'pr',
  signIn: failed.signIn,
  message: failed.message,
});

// Runs the export. -> { prUrl?, branch, base, pushed, stage: 'done' | 'local' | 'pr', signIn?, message }. Throws an HttpError
// (a 'code' the dialog words) when it stops; nothing is left behind except what the message says.
export async function runExport(ctx, { base: wanted = null, replaceConfig = false } = {}) {
  const root = ctx.root;
  if (running.has(root))
    throw new HttpError(409, 'export-running', 'The workflow is already being committed.');
  const state = { stage: STAGES[0] };
  running.set(root, state);
  const stage = (s) => {
    state.stage = s;
  };
  let tmpRoot = null;
  let wt = null;
  let createdBranch = false;
  let pushed = false;
  try {
    const loc = await locate(root, wanted);
    if (!loc.base) {
      throw new HttpError(
        409,
        'no-base',
        "Couldn't tell the repo's default branch. Pick the branch to start from.",
        {
          branches: loc.branches,
        },
      );
    }
    if (await branchExists(root)) {
      const r = await branchRefusal(root);
      throw new HttpError(409, r.reason, r.message, r.prUrl ? { prUrl: r.prUrl } : undefined);
    }
    const sources = machineSources(ctx);
    const uiDetected = detectUi(root).ui;

    stage('fetching');
    if (loc.hasRemote) {
      const f = await git(root, ['fetch', 'origin', loc.base]);
      if (!f.ok)
        throw new HttpError(502, 'fetch-failed', "Couldn't reach the remote", { detail: text(f) });
    }

    stage('preparing');
    tmpRoot = mkdtempSync(path.join(os.tmpdir(), 'shipline-export-'));
    wt = path.join(tmpRoot, 'wt');
    const add = await git(root, ['worktree', 'add', '--no-track', '-b', BRANCH, wt, refOf(loc)]);
    if (!add.ok)
      throw new HttpError(500, 'worktree-failed', `Couldn't prepare a worktree: ${text(add)}`);
    createdBranch = true;
    const plan = planTree(wt, { uiDetected, replaceConfig, ...sources });
    if (plan.refused)
      throw new HttpError(
        409,
        plan.refused.reason,
        plan.refused.message,
        plan.refused.paths ? { paths: plan.refused.paths } : undefined,
      );
    try {
      plan.apply();
    } catch (e) {
      throw new HttpError(500, 'write-failed', `Couldn't write the files: ${e.message}`);
    }

    stage('committing');
    const title =
      plan.mode === 'update' ? 'Update the Shipline workflow' : 'Add the Shipline workflow';
    const paths = [];
    for (const p of ['.shipline', '.claude', CLAUDE_MD, '.github']) {
      if (existsSync(path.join(wt, p)) || (await git(wt, ['ls-files', '--', p])).stdout.trim())
        paths.push(p);
    }
    const staged = await git(wt, ['add', '-f', '-A', '--', ...paths]);
    if (!staged.ok)
      throw new HttpError(500, 'commit-failed', `Couldn't stage the files: ${text(staged)}`);
    if ((await git(wt, ['diff', '--cached', '--quiet'])).ok)
      throw new HttpError(409, 'up-to-date', 'There is nothing to commit.');
    const commit = await git(wt, ['commit', '-q', '-m', title]);
    if (!commit.ok) {
      const t = text(commit);
      throw new HttpError(
        500,
        /who you are|empty ident|unable to auto-detect/i.test(t) ? 'git-identity' : 'commit-failed',
        /who you are|empty ident|unable to auto-detect/i.test(t)
          ? 'Git needs your name and email to commit. Set them with `git config --global user.name` and `user.email`, then try again.'
          : `Couldn't commit: ${t}`,
      );
    }

    if (!loc.hasRemote) {
      await removeWorktree(root, tmpRoot, wt);
      tmpRoot = null;
      return {
        branch: BRANCH,
        base: loc.base,
        pushed: false,
        stage: 'local',
        message:
          'The branch shipline/workflow has the commit. This repo has no remote, so no pull request was opened.',
      };
    }

    stage('pushing');
    const push = await git(wt, ['push', '-u', 'origin', BRANCH]);
    if (!push.ok) throw new HttpError(409, 'push-refused', `The push was refused: ${text(push)}`);
    pushed = true;

    stage('opening');
    const body = PR_BODY(plan.mode === 'update');
    lastRuns.set(root, { base: loc.base, title, body });
    const pr = await openPr(root, { base: loc.base, title, body });
    await removeWorktree(root, tmpRoot, wt);
    tmpRoot = null;
    if (pr.failed) return prFailure(pr.failed, loc.base);
    return {
      prUrl: pr.url,
      branch: BRANCH,
      base: loc.base,
      pushed: true,
      stage: 'done',
      message: 'Pull request opened',
    };
  } catch (e) {
    // Before the push nothing is kept: the worktree and the branch this run made go away. After it, the branch stays.
    if (tmpRoot) {
      try {
        await removeWorktree(root, tmpRoot, wt, { dropBranch: createdBranch && !pushed });
      } catch {
        // Left in the system temp folder.
      }
    } else if (createdBranch && !pushed) {
      await git(root, ['branch', '-D', BRANCH]);
    }
    throw e;
  } finally {
    running.delete(root);
  }
}

// "Open pull request" after the branch was pushed but gh could not open the PR: step 5 only.
export async function retryPr(ctx, { base: wanted = null } = {}) {
  const root = ctx.root;
  if (running.has(root))
    throw new HttpError(409, 'export-running', 'The workflow is already being committed.');
  running.set(root, { stage: 'opening' });
  try {
    const last = lastRuns.get(root);
    let base = last && last.base;
    if (!base) base = (await locate(root, wanted)).base;
    if (!base) throw new HttpError(409, 'no-base', "Couldn't tell the repo's default branch.");
    const title = (last && last.title) || 'Add the Shipline workflow';
    const pr = await openPr(root, { base, title, body: (last && last.body) || PR_BODY(false) });
    if (pr.failed) return prFailure(pr.failed, base);
    return {
      prUrl: pr.url,
      branch: BRANCH,
      base,
      pushed: true,
      stage: 'done',
      message: 'Pull request opened',
    };
  } finally {
    running.delete(root);
  }
}

// ---------- routes ----------

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const baseOf = (v) => (typeof v === 'string' && v ? v : null);

// Repo-scoped routes of an app (machine) repo, laptop-only. A run that ends (or stops for good) also answers the "Commit the
// workflow" card Claude raised, when the dialog says which one (`promptId`).
export function routes(ctx) {
  const settle = (promptId, answer) => {
    if (ctx.prompts && typeof promptId === 'string')
      ctx.prompts.workflowExportDone(promptId, answer);
  };
  const guarded = async (body, who, fn) => {
    laptopOnly(who);
    if (body !== undefined && !isObject(body))
      throw new HttpError(400, 'bad-request', 'A JSON object is required');
    const b = body || {};
    let result;
    try {
      result = await fn(b);
    } catch (e) {
      // Errors the user can fix and run again (no network, a branch to pick, a run in progress) leave the card open.
      if (e instanceof HttpError && !['fetch-failed', 'export-running', 'no-base'].includes(e.code))
        settle(b.promptId, { result: 'error', message: e.message });
      throw e;
    }
    if (result.stage === 'done') settle(b.promptId, { result: 'created', prUrl: result.prUrl });
    else if (result.stage === 'local')
      settle(b.promptId, { result: 'created', message: result.message });
    return result;
  };
  return [
    {
      method: 'GET',
      path: '/api/workflow-export',
      handler: ({ url, who }) => {
        laptopOnly(who);
        return planExport(ctx, {
          base: baseOf(url && url.searchParams.get('base')),
          replaceConfig: Boolean(url && url.searchParams.get('replaceConfig') === '1'),
        });
      },
    },
    {
      method: 'GET',
      path: '/api/workflow-export/progress',
      handler: ({ who }) => {
        laptopOnly(who);
        const state = running.get(ctx.root);
        return { running: Boolean(state), stage: state ? state.stage : null };
      },
    },
    {
      method: 'POST',
      path: '/api/workflow-export',
      handler: ({ body, who }) =>
        guarded(body, who, (b) =>
          runExport(ctx, { base: baseOf(b.base), replaceConfig: b.replaceConfig === true }),
        ),
    },
    {
      method: 'POST',
      path: '/api/workflow-export/pr',
      handler: ({ body, who }) => guarded(body, who, (b) => retryPr(ctx, { base: baseOf(b.base) })),
    },
  ];
}
