#!/usr/bin/env node
// Progress CLI that Claude calls through Bash to record where a task is on the Shipline standard path.
//   node .shipline/bin/stage.mjs start --title "Add export" [--ticket PROJ-12] [--type feat|fix|chore|docs|refactor]
//   node .shipline/bin/stage.mjs step <id>                      (move to a step; the current one becomes done)
//   node .shipline/bin/stage.mjs step <id> --skip "<reason>"     (skip a pending or current step, with a reason)
//   node .shipline/bin/stage.mjs finish                          (the task is complete; steps left over are skipped)
//   node .shipline/bin/stage.mjs resume <task folder name or absolute path>
//   node .shipline/bin/stage.mjs status [--json] [--verbose]    (without a session: the unfinished tasks on this branch)
//   node .shipline/bin/stage.mjs status --all                   (every task in the store, with age and done/abandoned marker)
//   node .shipline/bin/stage.mjs abandon [--reason "..."] [--task <folder>]   (resume undoes it)
//   node .shipline/bin/stage.mjs check
//   node .shipline/bin/stage.mjs cases [--commands]             (validate test-cases.json and write test-cases.md; --commands: print the command lines QA will run and record their hash)
//   node .shipline/bin/stage.mjs pr-feedback [--all]            (at followup: what is new on the task's PR since the last run; --all: everything still open)
//   node .shipline/bin/stage.mjs explain                        (the last denial or question for this session, and the way past it)
// The built-in steps are understand, plan, build, verify, pr and followup (explore, test and review of the older nine-step path
// are part of plan, build and verify now: `step explore` moves to plan and says so); config.yml's `steps:` adds custom steps
// between them and sets PR follow-up and the plan and security reviews to run, ask or off, and `start` copies the result into
// the task's manifest. `start` and `step` print the step's `## <Step>` section of .claude/skills/shipline-workflow/rules.md,
// its agents and skills; the plan, verify and pr steps also print the fixed
// question to ask the developer, whose answer is recorded in the task (the followup step has two more: the push mode
// and the push). Nothing here blocks a step order for the hooks:
// progress is an indicator for the developer. Only the guardrails (guard.mjs) deny or ask.
// `check` runs the test, lint and build commands from config.yml, records the results in the manifest and prints the
// scope of the change (test, lint and CI files it edits, files outside the plan's "Files to touch").
// Session: $SHIPLINE_SESSION (set by the SessionStart hook) or --session <id>. Task override: --task <folder>.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import {
  FIXED_QUESTIONS, DEFAULT_STEP_GUIDANCE, NO_GUIDANCE_TEXT, AGENT_DEFAULTS, CHAT_AGENT, CONTRACT_FILES, MODEL_DEFAULTS, MODEL_VALUES, RETIRED_STEPS, TASK_TYPES, MANIFEST_VERSION,
  claudeConfigDir, effectiveModel, isSkillName, machineDir, resolveFlow, taskStep,
  TEST_CASES_FILE, TEST_CASES_MD, QA_COMMANDS_FILE, QA_COMMANDS_TEXT_MAX, validateTestCases, renderTestCasesMd, commandLinesOf, commandsHashOf,
  PR_LOG_LINES, PR_REPLY_MARKER, PR_THREADS_QUERY, PR_VIEW_FIELDS, countNewFeedback, describeNewFeedback, limitFeedback, newPrFeedback,
  normalizePrFeedback, recordSeen, runGhSync, trimFailedLog,
  findRoot, isMachineMode, loadConfig, readManifest, manifestPath, readSession, statePath, tasksDir, writeJson, slugify,
  fingerprint, scopeOf, scopeText, listOpenTasks, listAllTasks, currentBranch, bindSession, writeOwner,
  activeOtherOwner, ownerWarning, readDecision, isStepManifest, currentStep, moveToStep, skipStep, finishTask, logStepEvent,
  stepRules, taskDocPaths, stepDocument, devServerFor,
} from './lib.mjs';

function die(msg) {
  console.error(`shipline: ${msg}`);
  process.exit(1);
}

function parseArgs(argv) {
  const pos = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[k] = next;
        i++;
      } else flags[k] = true;
    } else pos.push(a);
  }
  return { pos, flags };
}

// A chat the Shipline desktop app starts drives its own copy of the workflow (machine mode), never this committed one.
if (process.env.SHIPLINE_APP_CHAT === '1' && !isMachineMode())
  die("This chat runs in the Shipline app: use the app's workflow commands from your instructions, not .shipline/bin/stage.mjs.");

const { pos, flags } = parseArgs(process.argv.slice(2));
const cmd = pos[0];
const root = findRoot(process.cwd());
if (!root) die(isMachineMode() ? 'this folder is not inside a git repository.' : 'no .shipline/config.yml found. Set the repo up from the Shipline desktop app (Commit workflow to repo), or ask whoever added Shipline to this repo to do it.');

let cfg;
try {
  cfg = loadConfig(root);
} catch (e) {
  die(e.message);
}
let tasksBase;
try {
  tasksBase = tasksDir(root);
} catch (e) {
  die(e.message);
}
const sessionId = typeof flags.session === 'string' ? flags.session : process.env.SHIPLINE_SESSION;
const now = () => new Date().toISOString();

// Appends to the manifest's step log (and session list) for the usage analysis; `step` is the step the task is at.
const logEvent = (manifest, event, step) =>
  logStepEvent(manifest, { step: step ?? (currentStep(manifest) || {}).id ?? null, event, at: now(), session: sessionId, cwd: root });

const NO_TASK = 'No task in this session. Start one with `stage.mjs start --title …` or resume one (`stage.mjs status --all`).';
const LEGACY_TASK = 'This task was started on a workflow from Shipline 2.x; start a new task.';

function fill(pattern, vars) {
  let s = String(pattern);
  s = vars.key ? s.replaceAll('{key}', vars.key) : s.replace(/\{key\}[-_]?/g, '');
  return s.replaceAll('{slug}', vars.slug).replaceAll('{type}', vars.type);
}

// A task is given as a folder name in the store or as an absolute store path; either becomes the absolute path.
function resolveTask(given) {
  const t = String(given).replace(/[\\/]+$/, '');
  return path.isAbsolute(t) ? t : path.join(tasksBase, t);
}

// allowLast: with no binding, fall back to the task this session just finished (`last_task`), and say so.
function activeTaskDir(allowLast = false) {
  if (typeof flags.task === 'string') return resolveTask(flags.task);
  if (!sessionId) die(`${NO_TASK} (There is no session id either: pass --session <id>, it is in the SessionStart context, or set SHIPLINE_SESSION.)`);
  const s = readSession(root, sessionId);
  if (s && !s.task_dir && allowLast && typeof s.last_task === 'string' && s.last_task) {
    console.error(`(task ${s.last_task}, finished in this session)`);
    return s.last_task;
  }
  if (!s || !s.task_dir) die(NO_TASK);
  return s.task_dir;
}

// The ids of the steps of this session's (or --task's) task, for a usage message; null when there is none to read.
function stepIdsHint() {
  try {
    const dir = typeof flags.task === 'string' ? resolveTask(flags.task) : sessionId ? (readSession(root, sessionId) || {}).task_dir : null;
    const m = dir ? readManifest(root, dir) : null;
    return m && Array.isArray(m.steps) ? m.steps.map((x) => x.id).join(', ') : null;
  } catch {
    return null;
  }
}

function load(taskDir) {
  const manifest = readManifest(root, taskDir);
  if (!manifest) die(`no manifest.json in ${taskDir}`);
  if (!isStepManifest(manifest)) die(LEGACY_TASK);
  return manifest;
}

function save(taskDir, manifest) {
  manifest.task.updated = now();
  writeJson(manifestPath(root, taskDir), manifest);
}

// Saves only manifest.checks into the manifest as it is on disk now: `check` runs for minutes, and an answer given meanwhile (the
// test commands' approval) must not be undone by the copy it loaded before.
function saveChecks(taskDir, manifest) {
  const fresh = load(taskDir);
  fresh.checks = manifest.checks;
  save(taskDir, fresh);
}

function bind(taskDir) {
  if (!sessionId) die('no session id. Pass --session <id> or set SHIPLINE_SESSION.');
  bindSession(root, sessionId, taskDir);
  writeOwner(taskDir, sessionId);
}

// Removes this session's binding when it is bound to taskDir. keepLast: the state keeps `last_task` (a finished task),
// so status still finds it.
function unbind(taskDir, keepLast = false) {
  if (!sessionId) return false;
  const st = readSession(root, sessionId);
  if (!st || !st.task_dir || path.resolve(st.task_dir) !== path.resolve(taskDir)) return false;
  if (keepLast) writeJson(statePath(root, sessionId), { session_id: sessionId, last_task: taskDir });
  else rmSync(statePath(root, sessionId), { force: true });
  return true;
}

// The commit the task starts from (`git rev-parse HEAD`), or null outside git or with no commits. The scope check
// compares the working tree against it.
function baseCommit() {
  try {
    const id = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
    return /^[0-9a-f]{40,64}$/.test(id) ? id : null;
  } catch {
    return null;
  }
}

// `--ticket`: a key (PROJ-12), an issue number (123, #123) or a ticket URL (its last path segment). The key names the task
// folder and fills {key} in branch_pattern, so it is reduced to file-name-safe characters.
function ticketKey(raw) {
  let t = String(raw).trim();
  if (/^https?:\/\//i.test(t)) {
    try {
      const segs = new URL(t).pathname.split('/').filter(Boolean);
      t = segs[segs.length - 1] || t;
    } catch {
      // Not a URL after all: used as written.
    }
  }
  const n = /^(?:#|issue-)?(\d+)$/i.exec(t);
  if (n) return `issue-${Number(n[1])}`;
  return t.toUpperCase().replace(/[^A-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
}

// ---------- what each step prints ----------

const UI_CHAT = process.env.SHIPLINE_UI_CHAT === '1';
const TEST_RUN_TOOL = 'mcp__shipline_ui__request_test_run';
const FRESH_CHAT_TOOL = 'mcp__shipline_ui__offer_fresh_chat';
// What an app chat reads instead of the test-commands question: the card first, the question only as a fallback.
const TEST_RUN_LINE = `Test commands (only when a case has command steps): after matching the cases to the code, call \`${TEST_RUN_TOOL}\`. Only if that tool isn't available or is refused, run \`stage.mjs cases --commands\` and ask its question.`;

function questionText(q) {
  const lines = [
    'Ask the developer this with the AskUserQuestion tool, exactly as written (do not change the wording):',
    `  header: ${q.header}`,
    `  question: ${q.question}`,
    `  options: ${q.options.map((o) => `"${o}"`).join(' and ')}`,
  ];
  if (q.question === FIXED_QUESTIONS.qa_commands.question)
    lines.push(`  The description of "${q.options[0]}" is the text that \`stage.mjs cases --commands\` printed between its two lines: the command list, or the sentence that names the file.`);
  return lines.join('\n');
}

// The fixed questions a step asks: [[kind, question]], in order (none for most steps).
const questionsFor = (stepId) => Object.entries(FIXED_QUESTIONS).filter(([, q]) => q.step === stepId);

// What each question is for, in the step's output.
const QUESTION_LABEL = {
  plan: 'Plan approval (skip it for a small change)',
  qa_commands: 'Test commands (only when a case has command steps, after matching the cases to the code: run `stage.mjs cases --commands` first; ask again if the commands change)',
  commit: 'Commit',
  push_mode: 'Push mode (ask once, before the first fix of a follow-up)',
  push: 'Push (ask after the fixes pass `check`; ask again each fix round)',
};

// A step's guidance: its section of rules.md read now (so /shipline-setup tailoring takes effect), else a built-in line
// (a custom step with no section says so).
function guidanceFor(step) {
  return stepRules(root, step) || (step.custom ? NO_GUIDANCE_TEXT : DEFAULT_STEP_GUIDANCE[step.id] || NO_GUIDANCE_TEXT);
}

// ---------- agents, skills, ask mode and the review passes ----------

// An agent value as the model should read it: `shipline:<name>` stays as it is in the app (the plugin's prefix) and is the bare
// name in a committed repo; a bare name is the developer's own agent.
const shownAgent = (v) => (v.startsWith('shipline:') ? (isMachineMode() ? v : v.slice('shipline:'.length)) : v);

// Does Shipline's agent <name> exist here? (the plugin's file in the app, the repo's .claude/agents file when committed)
function shiplineAgentInstalled(name) {
  const file = isMachineMode() ? path.join(machineDir(), 'plugin', 'agents', `${name}.md`) : path.join(root, '.claude', 'agents', `${name}.md`);
  return existsSync(file);
}

// What Shipline's agent <name> is in this checkout: null (not installed), 'shipline' (Shipline's, unedited), 'edited' (Shipline's,
// edited by the team) or 'own' (the repo's own agent that has Shipline's name). The app's plugin files are always Shipline's. In a
// committed repo `.shipline/bin/VERSION` tells them apart: listed in `files`, not in `excluded` and the hash matches: Shipline's;
// listed, not excluded, hash differs: edited; not listed or excluded: the repo's own. A VERSION that is missing, unreadable or has
// no `files` record (an older install) keeps the plain check that the file exists.
function shiplineAgentKind(name) {
  if (!shiplineAgentInstalled(name)) return null;
  if (isMachineMode()) return 'shipline';
  const rel = `.claude/agents/${name}.md`;
  let rec;
  try {
    rec = JSON.parse(readFileSync(path.join(root, '.shipline', 'bin', 'VERSION'), 'utf8'));
  } catch {
    return 'shipline';
  }
  if (!isObjS(rec) || !isObjS(rec.files)) return 'shipline';
  const want = rec.files[rel];
  if (typeof want !== 'string' || (Array.isArray(rec.excluded) && rec.excluded.includes(rel))) return 'own';
  try {
    return createHash('sha256').update(readFileSync(path.join(root, rel))).digest('hex') === want ? 'shipline' : 'edited';
  } catch {
    return 'shipline';
  }
}

// Where the contract of a role is, as the model should read it.
function contractPath(role) {
  const file = CONTRACT_FILES[role];
  if (!file) return null;
  if (isMachineMode()) return path.join(machineDir(), 'plugin', 'skills', 'shipline-workflow', 'contracts', file);
  return ['.claude', 'skills', 'shipline-workflow', 'contracts', file].join('/');
}

// The SKILL.md of skill <name>: the personal one when it exists, else this repo's (the order Claude Code itself uses, so a cloned
// repo can't replace a skill the developer chose). null when neither exists or the name isn't a plain skill name.
function skillFile(name) {
  if (!isSkillName(name)) return null;
  const personal = path.join(claudeConfigDir(), 'skills', name, 'SKILL.md');
  if (existsSync(personal)) return personal;
  const repo = path.join(root, '.claude', 'skills', name, 'SKILL.md');
  return existsSync(repo) ? repo : null;
}

// The full SKILL.md paths of the skills in `names` that are installed (the others are left out), without repeats.
function skillPaths(names) {
  const out = [];
  for (const n of names) {
    const f = skillFile(n);
    if (f && !out.includes(f)) out.push(f);
  }
  return out;
}

// The skills a worker has in this task, as names. `worker`: a SKILL_WORKERS key (`plan` is Claude's interview, `planner` the
// Planner, `build` the Builder) or a custom step's id. A task started before manifest.skills has only its steps' `skills`: they go
// to Claude for Plan, to the Builder for Build, to QA and the reviewer for Verify, to a custom step's agent (Claude when it has
// none) and to Claude for the other steps.
function workerSkills(manifest, worker) {
  const list = (v) => (Array.isArray(v) ? v.filter(isSkillName) : []);
  const entry = (id) => (Array.isArray(manifest.steps) ? manifest.steps.find((x) => isObjS(x) && x.id === id) : null);
  const custom = entry(worker) && entry(worker).custom;
  if (isObjS(manifest.skills)) return list(custom && !manifest.skills[worker] ? entry(worker).skills : manifest.skills[worker]);
  if (worker === 'qa' || worker === 'reviewer') return list(entry('verify') && entry('verify').skills);
  if (['understand', 'plan', 'build', 'pr', 'followup'].includes(worker) || custom) return list(entry(worker) && entry(worker).skills);
  return [];
}

const pathList = (paths) => paths.map((p) => `\`${p}\``).join(', ');
// The two wordings: Claude reads the files itself; an agent is told to in its prompt. Shipline's own text wins over a skill.
const claudeSkillsText = (paths) => `Before you start, read these skill files and follow them: ${pathList(paths)}. Shipline's contract and rules win over a skill.`;
const agentSkillsText = (paths) => `Put this in the agent's prompt: before you start, read these skill files and follow them: ${pathList(paths)}. Shipline's contract and rules win over a skill.`;

// Where an agent value's file is: Shipline's (the plugin in the app, .claude/agents in a committed repo), or yours (the project's
// file when it has one, as Claude Code does for a name in both places, else the personal one). null when there is no such file.
function agentFileOf(v) {
  if (v.startsWith('shipline:')) {
    const name = v.slice('shipline:'.length);
    const f = isMachineMode() ? path.join(machineDir(), 'plugin', 'agents', `${name}.md`) : path.join(root, '.claude', 'agents', `${name}.md`);
    return existsSync(f) ? f : null;
  }
  for (const dir of [path.join(root, '.claude', 'agents'), path.join(claudeConfigDir(), 'agents')]) {
    const f = path.join(dir, `${v}.md`);
    if (existsSync(f)) return f;
  }
  return null;
}

// Can the agent in <file> open files? Its `tools:` front matter line must list Read; no line (or no file we can read) means all tools.
function agentCanRead(file) {
  if (!file) return true;
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return true;
  }
  const fm = text.replace(/\r\n?/g, '\n').match(/^---\n([\s\S]*?)\n---/);
  if (!fm) return true;
  const lines = fm[1].split('\n');
  const at = lines.findIndex((l) => /^tools\s*:/.test(l));
  if (at < 0) return true;
  let value = lines[at].replace(/^tools\s*:/, '');
  for (let i = at + 1; i < lines.length && /^\s*-\s/.test(lines[i]); i++) value += ` ${lines[i].replace(/^\s*-\s*/, '')}`;
  const tools = value.replace(/[\[\]'"]/g, '').split(/[\s,]+/).filter(Boolean);
  return tools.length === 0 || tools.includes('Read') || tools.includes('*');
}

// How the line says which model to pass: the Agent tool's `model` parameter, which overrides the agent file.
function modelText(m) {
  if (m === 'chat') return 'with `model` set to the family this chat runs on';
  if (m) return `with \`model: "${m}"\``;
  return "don't pass a `model`";
}

// One agent line: `label: <agent> ...`. role: the flow's role (for the default agent and the contract); value: the configured
// agent (undefined: Shipline's default); custom: a custom step's agent (no default, no contract, no default model: `model` is its
// own choice); key: the MODEL_KEYS entry of this use (QA has three); models: the task's explicit choices (manifest.models); skills:
// the SKILL.md paths of this worker (installed ones only). `chat` as the agent: Claude does it in the chat (its skills are on the
// Claude line, not here).
function agentLine(role, label, value, { custom = false, key = null, models = null, model = null, skills = [] } = {}) {
  const v = value || (custom ? null : AGENT_DEFAULTS[role]);
  if (!v) return null;
  const contract = custom ? null : contractPath(role);
  if (v === CHAT_AGENT) return `  - ${label}: Claude does this in the chat: do it yourself${contract ? ` (follow \`${contract}\`)` : ''}.`;
  const research = role === 'research';
  // What the line adds for the worker's skills: the agent's prompt gets them when the agent can open files; a missing agent means
  // Claude does the work, so it reads them itself.
  const forAgent = () => (!skills.length ? '' : agentCanRead(agentFileOf(v)) ? ` ${agentSkillsText(skills)}` : " (its skills are left out: this agent can't read files)");
  const forClaude = skills.length ? ` ${claudeSkillsText(skills)}` : '';
  // The researcher can't open files: its contract goes to it as text.
  const give = contract ? (research ? ` Read \`${contract}\` yourself and put its rules in the agent's prompt: the agent can't open files.` : ` Give the agent \`${contract}\`: its output must follow it.`) : '';
  const explicit = custom ? (MODEL_VALUES.includes(model) ? model : null) : isObjS(models) && MODEL_VALUES.includes(models[key]) ? models[key] : null;
  const missing = research
    ? `no agent is installed here for this; don't research it yourself from raw web pages: list the point as an unchecked assumption, or ask the developer.`
    : `no agent is installed here for this; do it yourself${contract ? ` (follow \`${contract}\`)` : ''}.`;
  const ownTools = research ? " Its own tools apply, so it may be able to read the project: the question must hold nothing private." : '';
  if (v.startsWith('shipline:')) {
    const kind = shiplineAgentKind(v.slice('shipline:'.length));
    if (!kind) return `  - ${label}: ${missing}${forClaude}`;
    // A team's edited file or its own agent with Shipline's name: no default model, so a `model:` in the file counts.
    const m = custom ? explicit : effectiveModel(key, v, models, { noDefault: kind !== 'shipline' });
    const what = kind === 'own' ? " (this repo's own agent)" : kind === 'edited' ? ' (edited by this team)' : '';
    return `  - ${label}: the agent \`${shownAgent(v)}\`${what}, ${modelText(m)}.${kind === 'own' ? ownTools : ''}${give}${forAgent()}`;
  }
  let fallback = 'do the step yourself';
  if (!custom) {
    const d = AGENT_DEFAULTS[role];
    fallback = shiplineAgentInstalled(d.slice('shipline:'.length))
      ? `use Shipline's \`${shownAgent(d)}\` instead, ${modelText(explicit || MODEL_DEFAULTS[key])}`
      : research
        ? "list the point as an unchecked assumption, or ask the developer; don't research it yourself from raw web pages"
        : 'do this yourself';
  }
  const m = custom ? explicit : effectiveModel(key, v, models);
  return `  - ${label}: the agent \`${v}\` (your own agent; ${modelText(m)}; if it isn't installed here, ${fallback}).${ownTools}${give}${forAgent()}${skills.length && agentCanRead(agentFileOf(v)) ? ' If you do it yourself instead, read them yourself.' : ''}`;
}

// The agent lines of a step, in order. Each use of an agent has its own model (the task's `models`, else the default).
function agentsBlock(step, manifest) {
  const A = isObjS(manifest.agents) ? manifest.agents : {};
  const P = isObjS(manifest.passes) ? manifest.passes : {};
  const M = isObjS(manifest.models) ? manifest.models : {};
  const on = (id) => isObjS(P[id]) && (P[id].mode === 'run' || P[id].mode === 'ask');
  const lines = [];
  const add = (l) => {
    if (l) lines.push(l);
  };
  // `worker`: whose skills the line carries (a SKILL_WORKERS key; QA's are on all its lines, the roles' names are the workers' except
  // the Planner, whose role is `plan`).
  const line = (role, label, value, key, worker = role) => agentLine(role, label, value, { key, models: M, skills: skillPaths(workerSkills(manifest, worker)) });
  if (step.id === 'plan') {
    add(line('debug', 'Debugging (only for a fix task that is not a small change with an obvious cause; before the plan is drafted)', A.debug, 'debug'));
    add(line('research', "Research (only when the plan depends on an outside fact the repo can't answer; one question per agent)", A.research, 'research'));
    add(line('plan', 'Plan', A.plan, 'plan', 'planner'));
    add(line('wireframes', 'Wireframes (UI-affecting work only)', A.wireframes, 'wireframes'));
    if (on('plan_review')) add(line('plan_review', 'Plan review', P.plan_review.agent, 'plan_review'));
    add(line('qa', 'QA, writing the test cases after the plan is approved', A.qa, 'qa_write'));
  } else if (step.id === 'build') {
    add(line('build', 'Build', A.build, 'build'));
    add(line('docs', 'Docs (only when the change affects something documented: after the builder returns, before Verify)', A.docs, 'docs'));
  } else if (step.id === 'verify') {
    add(line('qa', 'QA, first matching the test cases to the finished code (foreground)', A.qa, 'qa_match'));
    add(line('qa', 'QA, then running the test cases', A.qa, 'qa_run'));
    add(line('reviewer', 'Code review', A.reviewer, 'reviewer'));
    if (on('security_review')) add(line('security_review', 'Security review', P.security_review.agent, 'security_review'));
  } else if (step.custom) add(agentLine('custom', step.name, step.agent, { custom: true, model: step.model, skills: skillPaths(workerSkills(manifest, step.id)) }));
  return lines.length ? ['Agents:', ...lines].join('\n') : null;
}

// The skills Claude itself reads at this step: Understand, Commit & PR and PR follow-up; Plan (the interview, and the plan too when
// the plan is done in the chat); Build when the build is done in the chat; a custom step without an agent. Only installed ones.
function claudeSkillsLine(step, manifest) {
  const A = isObjS(manifest.agents) ? manifest.agents : {};
  let names = [];
  if (['understand', 'pr', 'followup'].includes(step.id)) names = workerSkills(manifest, step.id);
  else if (step.id === 'plan') names = [...workerSkills(manifest, 'plan'), ...(A.plan === CHAT_AGENT ? workerSkills(manifest, 'planner') : [])];
  else if (step.id === 'build') names = A.build === CHAT_AGENT ? workerSkills(manifest, 'build') : [];
  else if (step.custom && !step.agent) names = workerSkills(manifest, step.id);
  const paths = skillPaths(names);
  return paths.length ? claudeSkillsText(paths) : null;
}

// A step set to ask: ask first, and skip on "Skip it". The last step of the task has no next step to hand over to, so it finishes.
function askText(step, manifest) {
  const last = manifest.steps[manifest.steps.length - 1].id === step.id;
  const skip = last ? 'run `node .shipline/bin/stage.mjs finish`' : `run \`node .shipline/bin/stage.mjs step ${step.id} --skip "Skipped by the developer"\``;
  return `This step is set to ask: before doing it, ask the developer with AskUserQuestion: "Do the ${step.name} step now?" (options "Yes" and "Skip it"). On "Skip it", ${skip}.`;
}

// The two review passes, from the task's manifest: the instruction at Plan (before approval) and at Verify.
function passText(stepId, manifest) {
  const P = isObjS(manifest.passes) ? manifest.passes : {};
  const out = [];
  const pass = (id, title, question, run) => {
    const p = P[id];
    if (!isObjS(p) || (p.mode !== 'run' && p.mode !== 'ask')) return;
    out.push(p.mode === 'ask' ? `${title} is set to ask: ask the developer "${question}" (AskUserQuestion, options "Yes" and "Skip it"). On "Skip it" there is no ${title.toLowerCase()}. On "Yes": ${run}` : `${title} is on: ${run}`);
  };
  if (stepId === 'plan')
    pass(
      'plan_review',
      'Plan review',
      'Run a plan review before approval?',
      "before asking for approval, run up to 3 rounds with the plan review agent listed above. Give it only the plan path and the brief path, and the skill files its line names (if none is installed, review the plan yourself in a fresh read and say so). It reads the code the plan touches and returns a table with ids and severities (blocker, major, minor, question), ending in `Verdict: changes needed | minor only | agree`. Show its table in the chat, then fix the plan or push back with evidence; a finding that depends on what the developer wants is asked, not decided. On `changes needed`, send your responses to the same agent with SendMessage (if that isn't possible, start a new one with the previous table and your responses). Stop on `minor only` (fix those yourself) or `agree`, or after round 3, and ask the developer about whatever is still open before the approval question.",
    );
  if (stepId === 'verify')
    pass(
      'security_review',
      'Security review',
      'Run a security review now?',
      "in parallel with QA and the code review, give the security review agent listed above the task folder path, the plan path and the base branch (it reads the diff, the untracked files and the security rules itself). It returns a table ending in `Verdict: pass | fail` (fail: a blocker or major is open). Show its table in the chat; its blockers and majors go into the same fix round as the code review's and QA's, and after each fix round the same agent rechecks its open findings and the files the fix changed (the code reviewer still runs once). It shares the 3-round limit and the question after round 3 with QA. On \"Accept and continue\" with a security blocker or major still open, ask the developer for the reason and write each one (finding, severity, reason) to `accepted-risks.md` in the task folder: never in `verification.md`, a commit or the pull request, unless the developer asks. (If no agent is installed, do the security review yourself and say so.)",
    );
  return out;
}

// How a step's document is named in the output: repo-relative for a plan in the repo, else the task-folder path.
function docLabel(taskDir, manifest, step, short) {
  if (step.id === 'plan') {
    const d = taskDocPaths(root, manifest, taskDir);
    if (d.repo) return d.repo.plan;
  }
  return short ? step.document : path.join(taskDir, step.document);
}

// At Verify: the dev app the developer started from Shipline's Preview tab, when one is running for this checkout. With a QA
// command (commands.qa) QA starts its own copy of the app, so there is no hint to start the dev app.
function devLine(stepId) {
  if (stepId !== 'verify') return null;
  if (cfg.commands && typeof cfg.commands.qa === 'string' && cfg.commands.qa.trim()) {
    return 'QA command set (commands.qa): QA starts its own copy of the app for the run. Do not start the dev app, and do not use the one in Preview, for QA';
  }
  const d = devServerFor(root);
  return d ? `Dev app running at ${d.url} (started from Shipline); check the UI there` : null;
}

function describeCurrent(taskDir, manifest, { enteredStep = false } = {}) {
  const cur = currentStep(manifest);
  if (!cur || manifest.complete) return 'All steps are done. The task is complete.';
  const step = taskStep(manifest, cur.id);
  const n = manifest.steps.findIndex((x) => x.id === cur.id) + 1;
  const lines = [`Current step: ${step.name} [${step.id}] (${n} of ${manifest.steps.length})`];
  if (step.document) lines.push(`Document: ${docLabel(taskDir, manifest, step, false)}`);
  if (step.id === 'plan') {
    const d = taskDocPaths(root, manifest, taskDir);
    lines.push(`Wireframes (UI work): ${d.repo ? d.repo.wireframes : path.join(taskDir, 'wireframes.html')}`);
  }
  const dev = devLine(step.id);
  if (dev) lines.push(dev);
  lines.push('', guidanceFor(step));
  const skills = claudeSkillsLine(step, manifest);
  // At Plan, Claude's skills (the interview) come before the agent lines.
  if (skills && step.id === 'plan') lines.push('', skills);
  const agents = agentsBlock(step, manifest);
  if (agents) lines.push('', agents);
  if (skills && step.id !== 'plan') lines.push('', skills);
  if (Array.isArray(cfg.skills) && cfg.skills.length) lines.push('', `Repo skills you can use: ${cfg.skills.join(', ')}`);
  if (step.mode === 'ask') lines.push('', askText(step, manifest));
  for (const t of passText(step.id, manifest)) lines.push('', t);
  // In an app chat the test commands are approved on a card (or by Auto mode), so the question isn't printed there.
  for (const [kind, q] of questionsFor(step.id)) {
    if (kind === 'qa_commands' && UI_CHAT) lines.push('', TEST_RUN_LINE);
    else lines.push('', `${QUESTION_LABEL[kind]}: ${questionText(q)}`);
  }
  if (step.id === 'verify' && enteredStep && UI_CHAT) lines.push('', `Before anything else at this step, call \`${FRESH_CHAT_TOOL}\` once, if it is available.`);
  if (step.id === 'followup') lines.push('', 'What is new on the PR: `node .shipline/bin/stage.mjs pr-feedback` (`--all` for everything still open).');
  if (step.id === 'pr' && existsSync(path.join(taskDir, 'accepted-risks.md')))
    lines.push('', "Accepted security findings are in accepted-risks.md. Don't mention them in commits or the pull request unless the developer asks.");
  if (step.id === 'pr' && !manifest.steps.some((x) => x.id === 'followup')) lines.push('', 'PR follow-up is off: run `node .shipline/bin/stage.mjs finish` after the PR is open.');
  lines.push('', 'Move on with `node .shipline/bin/stage.mjs step <id>`; skip a step that does not apply with `step <id> --skip "<reason>"`; `finish` ends the task.');
  return lines.join('\n');
}

const MARKS = { done: '[x]', skipped: '[-]', current: '[>]', pending: '[ ]' };

function stepRows(manifest) {
  return manifest.steps.map((s) => {
    const t = taskStep(manifest, s.id);
    return `${MARKS[s.status] || '[ ]'} ${t.name === s.id ? s.id : `${t.name} [${s.id}]`}${s.reason ? ` (${s.reason})` : ''}`;
  });
}

function answerLines(manifest) {
  const a = manifest.answers || {};
  const text = (rec, yes, label) => (rec ? `${rec.answer === yes ? label : 'Not yet'} (${rec.at})` : 'not asked yet');
  const lines = [`Plan approved by you: ${text(a.plan, FIXED_QUESTIONS.plan.options[0], 'yes')}`, `Commit approved: ${text(a.commit, FIXED_QUESTIONS.commit.options[0], 'yes')}`];
  if (a.qa_commands) {
    const yes = a.qa_commands.answer === FIXED_QUESTIONS.qa_commands.options[0];
    lines.push(`Test commands approved: ${yes && a.qa_commands.via === 'auto-mode' ? `not asked (Auto mode) (${a.qa_commands.at})` : text(a.qa_commands, FIXED_QUESTIONS.qa_commands.options[0], 'yes')}`);
  }
  // The follow-up's two answers, once there is one.
  if (a.push_mode) lines.push(`Push mode: ${a.push_mode.answer === 'auto' ? 'push as I go' : 'ask before each push'} (${a.push_mode.at})`);
  if (a.push) lines.push(`Push approved: ${text(a.push, FIXED_QUESTIONS.push.options[0], 'yes')}`);
  return lines;
}

function statusText(taskDir, manifest) {
  return `Task ${taskDir} (${manifest.task.type})\n${stepRows(manifest).join('\n')}\n${answerLines(manifest).join('\n')}\n\n${describeCurrent(taskDir, manifest)}`;
}

// The short status: the step list, the answers, the check results, then the current step and its document.
// --verbose adds the step's guidance and the full store paths (statusText).
function shortStatus(taskDir, manifest) {
  const lines = [`Task ${manifest.task.slug} (${manifest.task.type}) branch: ${manifest.task.branch || 'none'}`, ...stepRows(manifest), '', ...answerLines(manifest)];
  const ch = manifest.checks && Array.isArray(manifest.checks.results) ? manifest.checks : null;
  lines.push(`Checks: ${ch && ch.results.length ? checksLine(ch.results) : 'not run'}`, '');
  const cur = currentStep(manifest);
  if (!cur || manifest.complete) return [...lines, 'All steps are done. The task is complete.'].join('\n');
  const step = taskStep(manifest, cur.id);
  lines.push(`Current step: ${step.name} [${cur.id}]`);
  if (step.document) {
    const file = stepDocument(root, manifest, taskDir, step);
    const label = docLabel(taskDir, manifest, step, true);
    lines.push(`Document: ${label}${existsSync(file) ? '' : step.id === 'plan' && taskDocPaths(root, manifest, taskDir).repo ? ` (plan not found at ${label})` : ' (not written yet)'}`);
  }
  if (step.id === 'plan') {
    const d = taskDocPaths(root, manifest, taskDir);
    if (d.repo) lines.push(`Wireframes (UI work): ${d.repo.wireframes}`);
  }
  const dev = devLine(step.id);
  if (dev) lines.push(dev);
  for (const [kind, q] of questionsFor(cur.id)) {
    if (kind === 'qa_commands' && UI_CHAT) lines.push(TEST_RUN_LINE);
    else lines.push(`Fixed question to ask: "${q.question}" (options: ${q.options.map((o) => `"${o}"`).join(', ')})`);
  }
  lines.push('(--verbose adds the step guidance and full paths)');
  return lines.join('\n');
}

// ---------- checks ----------

// [[name, command]] for the configured, non-empty commands, in the order test, lint, build.
function configuredCommands() {
  const c = cfg.commands && typeof cfg.commands === 'object' ? cfg.commands : {};
  return ['test', 'lint', 'build'].filter((n) => typeof c[n] === 'string' && c[n].trim()).map((n) => [n, c[n].trim()]);
}

// The last 40 lines of the output, at most 4 KB.
function tailOf(text) {
  let t = String(text).replace(/\r\n/g, '\n').replace(/\s+$/, '').split('\n').slice(-40).join('\n');
  const buf = Buffer.from(t, 'utf8');
  if (buf.length > 4096) t = buf.subarray(buf.length - 4096).toString('utf8').replace(/^�+/, '');
  return t;
}

// Runs one command through the system shell in the repo root. exit is null when it did not start (or was killed).
function runCommand(name, command) {
  const t0 = Date.now();
  const r = spawnSync(command, { shell: true, cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, env: process.env });
  const duration_ms = Date.now() - t0;
  const output = `${r.stdout || ''}${r.stderr || ''}`;
  if (r.error) return { name, command, exit: null, duration_ms, tail: tailOf(output || r.error.message) };
  return { name, command, exit: typeof r.status === 'number' ? r.status : null, duration_ms, tail: tailOf(output || (r.signal ? `killed by ${r.signal}` : '')) };
}

function seconds(ms) {
  return `${(ms / 1000).toFixed(1)}s`;
}

// `test ✓ 41.9s · lint ✗ (exit 1) · build ✓ 12.0s`.
function checksLine(results) {
  return results
    .map((r) => (r.exit === 0 ? `${r.name} ✓ ${seconds(r.duration_ms)}` : `${r.name} ✗ (${r.exit === null ? 'did not run' : `exit ${r.exit}`})`))
    .join(' · ');
}

// The code after a check run: { fp, note }. When the commands changed files (coverage reports, tsbuildinfo,
// `eslint --fix`), fp is the post-run fingerprint and note says which files; otherwise fp is the pre-run one.
function afterRun(pre) {
  if (pre === null) return { fp: pre, note: null };
  const post = fingerprint(root);
  if (post === null || post === pre) return { fp: pre, note: null };
  let list = '';
  try {
    const names = execFileSync('git', ['diff-tree', '-r', '--name-only', pre, post], { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .split('\n')
      .filter(Boolean);
    if (names.length) list = `: ${names.slice(0, 10).join(', ')}${names.length > 10 ? `, +${names.length - 10} more` : ''}`;
  } catch {
    // No list; the note is still printed.
  }
  return {
    fp: post,
    note: `Note: the checks changed these files${list}. The result is recorded for the code as it is now. Add generated files to .gitignore to keep them out of the diff.`,
  };
}

// The text of the task's plan (in the repo, or plan.md in the task folder), or null when there is none.
function planText(taskDir, manifest) {
  try {
    return readFileSync(taskDocPaths(root, manifest, taskDir).plan, 'utf8');
  } catch {
    return null;
  }
}

// Computes the scope of the change and stores it in manifest.checks.scope (nothing with scope_check.enabled: false).
function recordScope(taskDir, manifest) {
  if (!cfg.scope_check.enabled) return;
  try {
    manifest.checks.scope = scopeOf(root, manifest, planText(taskDir, manifest), cfg);
  } catch (e) {
    manifest.checks.scope = { changed: null, sensitive: [], outside_plan: null, note: `unknown (${e.message})` };
  }
}

function printScope(taskDir, manifest, sc) {
  if (!sc) return;
  console.log(`Scope: ${scopeText(sc, cfg, planText(taskDir, manifest) !== null)}`);
  if (sc.changed === null) return;
  if (sc.sensitive.length) console.log(`  Test, lint and CI files edited:\n${sc.sensitive.map((f) => `    ${f}`).join('\n')}`);
  if (sc.outside_plan && sc.outside_plan.length) console.log(`  Files outside the plan's "Files to touch":\n${sc.outside_plan.map((f) => `    ${f}`).join('\n')}`);
}

// ---------- PR follow-up ----------

const isObjS = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const firstLine = (t) => String(t || '').trim().split('\n')[0] || 'no details';
const who = (x) => `${x.author}${x.bot ? ' (bot)' : ' (human)'}`;
const oneLine = (t) => String(t).replace(/\s+/g, ' ').trim();

// The text `pr-feedback` prints for what is new: reviews, threads, comments, failing checks (with their trimmed logs), the
// merge state and the checks still running.
function prFeedbackText(fb, shown, more, logs, all) {
  const lines = [`PR #${fb.number} ${fb.url} (open, into ${fb.base || '?'}, head ${fb.sha.slice(0, 7) || '?'})`, all ? 'Everything still open (--all):' : 'New since the last run:'];
  if (shown.conflict) lines.push('', `Merge state: CONFLICTING with ${fb.base || 'the base branch'}. Ask the developer: "PR conflicts with ${fb.base || 'the base branch'}. Merge ${fb.base || 'it'} into this branch and resolve?"`);
  if (shown.reviews.length) lines.push('', 'Reviews requesting changes:', ...shown.reviews.map((r) => `  [review ${r.id}] ${who(r)}: ${oneLine(r.body) || '(no text)'}`));
  if (shown.threads.length) {
    lines.push('', 'Unresolved review threads:');
    for (const t of shown.threads) {
      lines.push(`  [thread ${t.id}] ${t.path}${t.line ? `:${t.line}` : ''} ${who(t)}${t.replyTo !== null ? `, reply to comment ${t.replyTo}` : ''}${t.replies ? `, ${t.replies} ${t.replies === 1 ? 'reply' : 'replies'}` : ''}: ${oneLine(t.body)}`);
      // The comments to read besides the first one: every reply of a thread shown the first time, the new ones of a seen thread.
      for (const c of t.fresh || []) lines.push(`      ${who(c)}${c.claude ? ', your earlier reply' : ''}: ${oneLine(c.body)}`);
    }
  }
  if (shown.comments.length) lines.push('', 'Comments:', ...shown.comments.map((c) => `  [comment ${c.id}] ${who(c)}: ${oneLine(c.body)}`));
  if (shown.failing.length) {
    lines.push('', 'Failing checks:');
    for (const c of shown.failing) {
      lines.push(`  - ${c.name} (${c.conclusion})${c.url ? ` ${c.url}` : ''}`);
      const log = logs.get(c.name);
      if (log && log.length) lines.push(`    last ${log.length} lines of the failing log:`, ...log.map((l) => `    | ${l}`));
      else lines.push(`    (no log available${c.runId ? '' : ': not a GitHub Actions run'})`);
    }
  }
  if (fb.pending.length) lines.push('', `Checks still running (not failing yet): ${fb.pending.join(', ')}`);
  if (more > 0) lines.push('', `+${more} more (run with --all)`);
  if (shown.threads.length || shown.comments.length)
    lines.push(
      '',
      `To reply: a thread with \`gh api repos/{owner}/{repo}/pulls/${fb.number}/comments/<comment id>/replies -f body="<your reply> ${PR_REPLY_MARKER}"\`, a general comment with \`gh api repos/{owner}/{repo}/issues/${fb.number}/comments -f body="<your reply> ${PR_REPLY_MARKER}"\`. Keep the marker at the very end of every reply (GitHub doesn't show it; Shipline uses it to tell your replies from the developer's own comments).`,
      'Never resolve threads, approve or merge the PR.',
    );
  return lines.join('\n');
}

// `pr-feedback [--all]`: the PR of the task's branch, and what is new on it since the last run. Prints it, then records it as
// seen in manifest.followup (with the PR number and url the first time). Reads GitHub only, through `gh`.
function prFeedback(taskDir, manifest) {
  const fu = isObjS(manifest.followup) ? manifest.followup : {};
  const branch = manifest.task.branch || '';
  const target = fu.pr && Number.isInteger(fu.pr.number) ? String(fu.pr.number) : branch;
  if (!target) die('this task has no branch, so there is no PR to look for.');
  const view = runGhSync(['pr', 'view', target, '--json', PR_VIEW_FIELDS], { cwd: root });
  if (view.missing) die('gh is not installed, so the PR cannot be read. Install the GitHub CLI (https://cli.github.com) and run `gh auth login`.');
  if (view.signedOut) die('gh is not signed in. Run `gh auth login`, then try again.');
  if (!view.ok) {
    if (/no pull requests? found/i.test(view.stderr)) {
      console.log(`No PR for ${branch || target} yet.`);
      return;
    }
    die(`gh could not read the PR: ${firstLine(view.stderr)}`);
  }
  let number;
  try {
    number = JSON.parse(view.stdout).number;
  } catch {
    die('gh printed something that is not a pull request.');
  }
  const graphql = runGhSync(['api', 'graphql', '-F', 'owner={owner}', '-F', 'name={repo}', '-F', `number=${number}`, '-f', `query=${PR_THREADS_QUERY}`], { cwd: root });
  if (graphql.signedOut) die('gh is not signed in. Run `gh auth login`, then try again.');
  let fb;
  try {
    fb = normalizePrFeedback(view.stdout, graphql.ok ? graphql.stdout : null);
  } catch {
    die('gh printed something that is not a pull request.');
  }
  const at = now();
  const next = { ...fu, pr: { number: fb.number, url: fb.url }, lastChecked: at };
  if (fb.state !== 'OPEN') {
    manifest.followup = next;
    save(taskDir, manifest);
    console.log(
      fb.state === 'MERGED'
        ? `PR #${fb.number} ${fb.url} was merged. The task is done: run \`node .shipline/bin/stage.mjs finish\`.`
        : `PR #${fb.number} ${fb.url} was closed without merging. Ask the developer whether to finish the task (\`stage.mjs finish\`) or keep it open.`,
    );
    return;
  }
  const all = flags.all === true;
  const fresh = newPrFeedback(fb, fu.seen, { all });
  const { shown, more } = limitFeedback(fresh);
  const counts = countNewFeedback(fresh);
  // The trimmed log of each failing check that is printed, once per run.
  const logs = new Map();
  const runs = new Map();
  for (const c of shown.failing) {
    if (!c.runId) continue;
    if (!runs.has(c.runId)) {
      const r = runGhSync(['run', 'view', c.runId, '--log-failed'], { cwd: root, timeout: 60_000 });
      runs.set(c.runId, r.ok ? r.stdout : null);
    }
    if (runs.get(c.runId)) logs.set(c.name, trimFailedLog(runs.get(c.runId), c.name, PR_LOG_LINES));
  }
  if (!graphql.ok) console.log('Note: the review threads could not be read (gh api graphql failed), so only comments, reviews and checks are shown.');
  if (counts.total === 0) {
    const open = [fb.threads.length ? `${fb.threads.length} unresolved ${fb.threads.length === 1 ? 'thread' : 'threads'}` : '', fb.failing.length ? `${fb.failing.length} failing ${fb.failing.length === 1 ? 'check' : 'checks'}` : '', fb.conflicting ? 'a merge conflict' : ''].filter(Boolean);
    console.log(`Nothing new on PR #${fb.number} ${fb.url}${open.length ? `\nStill open, already shown: ${open.join(', ')}. Run with --all to see them.` : ''}${fb.pending.length ? `\nChecks still running: ${fb.pending.join(', ')}` : ''}`);
  } else console.log(`${prFeedbackText(fb, shown, more, logs, all)}\n\nNew items: ${describeNewFeedback(counts, fb.base)}.`);
  // Printed items are seen from now on (with --all too: it prints what it prints).
  next.seen = recordSeen(fu.seen, fb, shown);
  manifest.followup = next;
  save(taskDir, manifest);
}

// ---------- listings ----------

function ageText(ms) {
  if (!ms) return 'age unknown';
  const d = Math.floor((Date.now() - ms) / 86400000);
  return d < 1 ? 'today' : `${d}d ago`;
}

const typeLabel = (t) => (t.legacy ? '2.x workflow task' : t.type || 'task');

// `status --all`: every task in the store.
function listEverything() {
  let tasks;
  try {
    tasks = listAllTasks(root);
  } catch (e) {
    die(e.message);
  }
  tasks.sort((a, b) => b.newest - a.newest);
  if (flags.json) {
    console.log(JSON.stringify({ tasks: tasks.map((t) => ({ slug: t.slug, type: t.type, step: t.next, branch: t.branch || null, state: t.state, last_activity: t.newest ? new Date(t.newest).toISOString() : null, task_dir: t.dir })) }, null, 2));
    return;
  }
  if (!tasks.length) {
    console.log('No tasks.');
    return;
  }
  for (const t of tasks) {
    console.log(`${t.slug} (${typeLabel(t)}) step: ${t.next || 'none'}, ${ageText(t.newest)}, branch: ${t.branch || 'none'}${t.state === 'open' ? '' : ` [${t.state}]`}`);
  }
}

// `status` with no session: the unfinished tasks whose branch is the current one (all of them outside git).
function listBranchTasks() {
  const branch = currentBranch(root);
  let tasks;
  try {
    tasks = listOpenTasks(root);
  } catch (e) {
    die(e.message);
  }
  if (branch && branch !== 'HEAD') tasks = tasks.filter((t) => t.branch === branch);
  if (flags.json) {
    console.log(JSON.stringify({ branch: branch || null, tasks: tasks.map((t) => ({ slug: t.slug, type: t.type, step: t.next, task_dir: t.dir })) }, null, 2));
    return;
  }
  if (!tasks.length) {
    console.log(branch && branch !== 'HEAD' ? `No unfinished tasks on ${branch}.` : 'No unfinished tasks.');
    return;
  }
  console.log(`Unfinished tasks${branch && branch !== 'HEAD' ? ` on ${branch}` : ''}:`);
  for (const t of tasks) console.log(`  ${t.slug} (${typeLabel(t)}) - current step: ${t.next || 'none'}`);
  console.log('\nTo continue one, start Claude Code in this repo and run: node .shipline/bin/stage.mjs resume <slug>');
}

// `explain`: the last deny or ask this session got, and the way past it.
function explain(d) {
  if (!d) {
    console.log('No Shipline denial recorded for this session.');
    return;
  }
  const lines = [`${d.at}: ${d.decision === 'deny' ? 'denied' : 'asked about'} ${d.tool}${d.target ? ` on ${d.target}` : ''}.`, d.reason];
  if (d.kind === 'rail') {
    const level = cfg.rails && cfg.rails[d.id];
    lines.push('', `Rule: guardrail ${d.id}${level ? ` (currently ${level})` : ''}.`, `The developer can change it with rails.${d.id}: ask|off: in the Shipline app, Settings > Workflow; with the CLI, .shipline/config.yml.`);
  } else if (d.kind === 'protected') {
    lines.push('', `Rule: protected_paths entry ${d.id || '(unknown)'} in .shipline/config.yml.`, 'The developer approves or declines it when asked; remove the entry to stop the question.');
  } else {
    lines.push('', 'Rule: progress and recorded answers change only through stage.mjs and the developer\'s own answers.');
  }
  console.log(lines.join('\n'));
}

// The repo paths a new task writes its plan and wireframes to ({ plan, wireframes }, repo-relative, POSIX), or null with
// plans_dir: false. A name that exists in the checkout, or that another open task already has, gets -2, -3, ... for both.
function newDocs(name) {
  if (cfg.plans_dir === false) return null;
  const taken = new Set();
  for (const t of listOpenTasks(root)) {
    try {
      const m = readManifest(root, t.dir);
      const d = m && m.task && m.task.docs;
      if (d && typeof d.plan === 'string') taken.add(d.plan);
    } catch {
      // An unreadable manifest has no docs to clash with.
    }
  }
  for (let n = 1; ; n++) {
    const base = n === 1 ? name : `${name}-${n}`;
    const plan = `${cfg.plans_dir}/${base}.md`;
    const wireframes = `${cfg.plans_dir}/${base}.wireframes.html`;
    if (!taken.has(plan) && !existsSync(path.join(root, plan)) && !existsSync(path.join(root, wireframes))) return { plan, wireframes };
  }
}

// ---------- commands ----------

switch (cmd) {
  case 'start': {
    let key = '';
    if (typeof flags.ticket === 'string') {
      key = ticketKey(flags.ticket);
      if (!key) die('--ticket needs a ticket key (PROJ-12), an issue number or a ticket URL.');
    }
    const baseSlug = slugify(flags.slug || flags.title);
    if (!flags.slug && !flags.title) die('--title (or --slug) is required.');
    let type = 'feat';
    if (flags.type !== undefined) {
      if (typeof flags.type !== 'string' || !TASK_TYPES.includes(flags.type)) die(`--type must be one of ${TASK_TYPES.join(', ')}.`);
      type = flags.type;
    }
    // A folder that exists (open, done or abandoned) is never reused: -2, -3, ... for the folder and the suggested branch.
    let slug = baseSlug;
    let taskDir = path.join(tasksBase, key ? `${key}-${slug}` : slug);
    for (let n = 2; existsSync(taskDir); n++) {
      slug = `${baseSlug}-${n}`;
      taskDir = path.join(tasksBase, key ? `${key}-${slug}` : slug);
    }
    const docs = newDocs(path.basename(taskDir));
    // The task keeps the flow it starts with: config.yml's `steps:` is resolved now and copied into the manifest.
    const flow = resolveFlow(cfg, now());
    const manifest = {
      version: MANIFEST_VERSION,
      task: {
        slug: path.basename(taskDir),
        title: typeof flags.title === 'string' ? flags.title : slug,
        key: key || null,
        type,
        branch: fill(cfg.branch_pattern, { key, slug, type }),
        created: now(),
        updated: now(),
        base_commit: baseCommit(),
        docs,
      },
      complete: false,
      steps: flow.steps,
      passes: flow.passes,
      ...(Object.keys(flow.agents).length ? { agents: flow.agents } : {}),
      ...(Object.keys(flow.models).length ? { models: flow.models } : {}),
      skills: flow.skills,
      answers: {},
    };
    mkdirSync(taskDir, { recursive: true });
    bind(taskDir);
    logEvent(manifest, 'start');
    save(taskDir, manifest);
    if (docs && docs.plan !== `${cfg.plans_dir}/${path.basename(taskDir)}.md`) console.log(`${cfg.plans_dir}/${path.basename(taskDir)}.md or its wireframes already exist; using ${docs.plan}.`);
    if (slug !== baseSlug) console.log(`A task folder for "${baseSlug}" already exists; using ${path.basename(taskDir)}.`);
    if (Array.isArray(cfg.steps_errors) && cfg.steps_errors.length)
      console.log(`The \`steps:\` in config.yml is not valid, so the default flow is used:\n${cfg.steps_errors.map((e) => `  ${e.path}: ${e.message}`).join('\n')}`);
    console.log(`Started ${type} task in ${taskDir}\nSuggested branch: ${manifest.task.branch}\n\n${describeCurrent(taskDir, manifest)}`);
    break;
  }

  case 'step': {
    let id = pos[1];
    if (!id) die(`usage: step <id> [--skip "<reason>"]. The steps are: ${stepIdsHint() || "the task's own (see `stage.mjs status`)"}.`);
    const taskDir = activeTaskDir();
    const manifest = load(taskDir);
    if (manifest.abandoned) die(`${path.basename(taskDir)} is abandoned. Resume it first: stage.mjs resume ${path.basename(taskDir)}`);
    // An id of the older nine-step path: part of another step now.
    let retiredNote = '';
    if (Object.prototype.hasOwnProperty.call(RETIRED_STEPS, id)) {
      const target = RETIRED_STEPS[id];
      retiredNote = `\`${id}\` is part of \`${target}\` now.`;
      if (flags.skip !== undefined) {
        console.log(`${retiredNote} There is nothing to skip; to skip \`${target}\` itself: stage.mjs step ${target} --skip "<reason>".`);
        break;
      }
      id = target;
      const cur = currentStep(manifest);
      if (cur && cur.id === id) {
        console.log(`${retiredNote} It is the current step.\n\n${describeCurrent(taskDir, manifest)}`);
        break;
      }
    }
    if (flags.skip !== undefined) {
      const r = skipStep(manifest, id, typeof flags.skip === 'string' ? flags.skip : '', now());
      if (!r.ok) die(r.message);
      logEvent(manifest, 'skip');
      save(taskDir, manifest);
      console.log(`Skipped ${id}: ${manifest.steps.find((s) => s.id === id).reason}\n\n${describeCurrent(taskDir, manifest)}`);
      if (manifest.complete && unbind(taskDir, true)) console.log(`\nTask ${path.basename(taskDir)} is complete; this session is no longer tracking a task.`);
      break;
    }
    const r = moveToStep(manifest, id, now());
    if (!r.ok) die(r.message);
    logEvent(manifest, 'step', id);
    save(taskDir, manifest);
    console.log(`${retiredNote ? `${retiredNote} ` : ''}${r.reopened ? 'Reopened the task at' : 'Now at'} ${taskStep(manifest, id).name}.\n\n${describeCurrent(taskDir, manifest, { enteredStep: true })}`);
    break;
  }

  case 'finish': {
    const taskDir = activeTaskDir();
    const manifest = load(taskDir);
    if (manifest.abandoned) die(`${path.basename(taskDir)} is abandoned. Resume it first: stage.mjs resume ${path.basename(taskDir)}`);
    if (manifest.complete) die(`${path.basename(taskDir)} is already complete.`);
    const before = currentStep(manifest);
    finishTask(manifest, now());
    logEvent(manifest, 'finish', before ? before.id : manifest.steps[manifest.steps.length - 1].id);
    save(taskDir, manifest);
    console.log(`Finished ${path.basename(taskDir)}: the current step is done${manifest.steps.some((s) => s.reason === 'Task finished') ? ' and the steps left over are skipped ("Task finished")' : ''}.`);
    if (unbind(taskDir, true)) console.log('This session is no longer tracking a task; the next request is a new task.');
    break;
  }

  case 'resume': {
    if (!pos[1]) die('usage: resume <task folder name or absolute path>');
    const taskDir = resolveTask(pos[1]);
    const manifest = load(taskDir);
    const other = sessionId ? activeOtherOwner(taskDir, sessionId) : null;
    if (manifest.abandoned) delete manifest.abandoned;
    logEvent(manifest, 'resume');
    save(taskDir, manifest);
    bind(taskDir);
    if (other) console.log(ownerWarning(other));
    console.log(`Resumed ${taskDir} (${manifest.task.type}).\nSuggested branch: ${manifest.task.branch}\n\n${statusText(taskDir, manifest)}`);
    break;
  }

  case 'status': {
    if (flags.all) {
      listEverything();
      break;
    }
    // No session and no --task: say which unfinished tasks belong to this branch instead of failing.
    if (typeof flags.task !== 'string' && !sessionId) {
      listBranchTasks();
      break;
    }
    const taskDir = activeTaskDir(true);
    const manifest = load(taskDir);
    if (flags.json) console.log(JSON.stringify({ task_dir: taskDir, ...manifest }, null, 2));
    else console.log(flags.verbose ? statusText(taskDir, manifest) : shortStatus(taskDir, manifest));
    break;
  }

  case 'abandon': {
    const taskDir = activeTaskDir();
    const manifest = load(taskDir);
    if (manifest.abandoned) die(`${path.basename(taskDir)} is already abandoned. Resume it with: stage.mjs resume ${path.basename(taskDir)}`);
    if (manifest.complete) die(`${path.basename(taskDir)} is complete; there is nothing to abandon.`);
    const reason = typeof flags.reason === 'string' ? flags.reason.trim() : '';
    manifest.abandoned = { at: now(), reason };
    logEvent(manifest, 'abandon');
    save(taskDir, manifest);
    unbind(taskDir);
    console.log(`Abandoned ${path.basename(taskDir)}. Resume it any time with stage.mjs resume ${path.basename(taskDir)}.`);
    break;
  }

  case 'pr-feedback': {
    const taskDir = activeTaskDir();
    const manifest = load(taskDir);
    if (manifest.abandoned) die(`${path.basename(taskDir)} is abandoned. Resume it first: stage.mjs resume ${path.basename(taskDir)}`);
    prFeedback(taskDir, manifest);
    break;
  }

  case 'explain': {
    if (!sessionId) die('no session id. Pass --session <id> or set SHIPLINE_SESSION.');
    explain(readDecision(root, sessionId));
    break;
  }

  case 'check': {
    const taskDir = activeTaskDir();
    const manifest = load(taskDir);
    const commands = configuredCommands();
    if (!commands.length) {
      manifest.checks = { fingerprint: fingerprint(root), ran_at: now(), results: [] };
      recordScope(taskDir, manifest);
      saveChecks(taskDir, manifest);
      console.log('No test, lint or build commands are configured in .shipline/config.yml.');
      if (isMachineMode()) console.log('In the Shipline app: call propose_commands (the `mcp__shipline_ui__propose_commands` tool) with the commands that fit this project. The user saves them on a card; do not ask them to type commands into Settings.');
      printScope(taskDir, manifest, manifest.checks.scope);
      break;
    }
    // The fingerprint is taken before the commands run; afterRun() replaces it if they changed any files.
    const fp = fingerprint(root);
    if (fp === null) console.log('Note: this is not a git repository (or git failed), so the checks cannot be tied to a version of the code.');
    const results = commands.map(([name, command]) => {
      console.log(`Running ${name}: ${command}`);
      return runCommand(name, command);
    });
    const post = afterRun(fp);
    manifest.checks = { fingerprint: post.fp, ran_at: now(), results };
    recordScope(taskDir, manifest);
    saveChecks(taskDir, manifest);
    const failed = results.filter((r) => r.exit !== 0);
    console.log(`\n${checksLine(results)}`);
    printScope(taskDir, manifest, manifest.checks.scope);
    for (const r of failed) console.log(`\n--- ${r.name} (${r.exit === null ? 'did not run' : `exit ${r.exit}`}) last output ---\n${r.tail}`);
    if (post.note) console.log(`\n${post.note}`);
    console.log(`\nFingerprint: ${post.fp ? post.fp.slice(0, 12) : 'none'}`);
    if (failed.length) process.exit(1);
    break;
  }

  case 'cases': {
    const taskDir = activeTaskDir();
    const manifest = load(taskDir);
    const file = path.join(taskDir, TEST_CASES_FILE);
    let raw;
    try {
      raw = JSON.parse(readFileSync(file, 'utf8'));
    } catch (e) {
      die(e && e.code === 'ENOENT' ? `no ${TEST_CASES_FILE} in ${taskDir}. The QA agent writes it there from the plan and the acceptance criteria.` : `${TEST_CASES_FILE} is not valid JSON: ${e.message}`);
    }
    const r = validateTestCases(raw, { taskDir });
    if (!r.ok) die(`${TEST_CASES_FILE} is invalid: ${r.error}. ${TEST_CASES_MD} was not rewritten.`);
    if (flags.commands) {
      const lines = commandLinesOf(r.data.cases);
      if (!lines.length) {
        console.log('No case has a command step: there is nothing to approve. Skip the "Run the test commands listed above?" question.');
        break;
      }
      // The option's description holds the list itself, up to QA_COMMANDS_TEXT_MAX characters (a question refuses more). A longer
      // list goes to a file in the task folder and the description names it; record-answer.mjs checks both.
      const shown = { commandsHash: commandsHashOf(lines), at: now() };
      const listText = lines.join('\n');
      const listFile = path.join(taskDir, QA_COMMANDS_FILE);
      let description = listText;
      if (listText.length > QA_COMMANDS_TEXT_MAX) {
        writeFileSync(listFile, `${listText}\n`);
        description = `${lines.length} commands, listed in ${path.resolve(listFile)}`;
        shown.file = QA_COMMANDS_FILE;
        shown.text = description;
      } else rmSync(listFile, { force: true });
      manifest.qa_commands_shown = shown;
      save(taskDir, manifest);
      console.log(
        [
          ...(UI_CHAT ? [`Call \`${TEST_RUN_TOOL}\`. Only if it isn't available or is refused, ask the question below.`, ''] : []),
          `${lines.length} test ${lines.length === 1 ? 'command' : 'commands'} QA will run (each is still checked against the guardrails):`,
          '',
          shown.file ? `--- the commands are in ${path.resolve(listFile)}, one per line: use the line below, exactly, as the description of the option "Yes, run them" ---` : '--- command list: use it, exactly, as the description of the option "Yes, run them" ---',
          description,
          '--- end ---',
          '',
          questionText(FIXED_QUESTIONS.qa_commands),
        ].join('\n'),
      );
      break;
    }
    writeFileSync(path.join(taskDir, TEST_CASES_MD), renderTestCasesMd(r.data));
    const c = r.counts;
    console.log(`${TEST_CASES_FILE} is valid: ${r.data.cases.length} ${r.data.cases.length === 1 ? 'case' : 'cases'} (${c.passed} passed, ${c.failed} failed, ${c.notRun} not run). Wrote ${path.join(taskDir, TEST_CASES_MD)}.`);
    break;
  }

  default:
    console.log('usage: stage.mjs start --title "..." [--ticket KEY] [--type feat|fix|chore|docs|refactor] | step <id> [--skip "<reason>"] | finish | resume <task> | status [--all] | abandon [--reason ...] | check | cases [--commands] | pr-feedback [--all] | explain');
    process.exit(cmd ? 1 : 0);
}
