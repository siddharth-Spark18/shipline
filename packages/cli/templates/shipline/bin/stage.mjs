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
// The steps are understand, plan, build, verify, pr and followup (explore, test and review of the older nine-step path are
// part of plan, build and verify now: `step explore` moves to plan and says so). `start` and `step` print the
// step's `## <Step>` section of .claude/skills/shipline-workflow/rules.md; the plan, verify and pr steps also print the fixed
// question to ask the developer, whose answer is recorded in the task (the followup step has two more: the push mode
// and the push). Nothing here blocks a step order for the hooks:
// progress is an indicator for the developer. Only the guardrails (guard.mjs) deny or ask.
// `check` runs the test, lint and build commands from config.yml, records the results in the manifest and prints the
// scope of the change (test, lint and CI files it edits, files outside the plan's "Files to touch").
// Session: $SHIPLINE_SESSION (set by the SessionStart hook) or --session <id>. Task override: --task <folder>.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import {
  FIXED_QUESTIONS, DEFAULT_STEP_GUIDANCE, STEPS, RETIRED_STEPS, TASK_TYPES, MANIFEST_VERSION,
  TEST_CASES_FILE, TEST_CASES_MD, validateTestCases, renderTestCasesMd, commandLinesOf, commandsHashOf,
  PR_LOG_LINES, PR_THREADS_QUERY, PR_VIEW_FIELDS, countNewFeedback, describeNewFeedback, limitFeedback, newPrFeedback,
  normalizePrFeedback, recordSeen, runGhSync, trimFailedLog,
  findRoot, isMachineMode, loadConfig, readManifest, manifestPath, readSession, statePath, tasksDir, writeJson, slugify,
  fingerprint, scopeOf, scopeText, listOpenTasks, listAllTasks, currentBranch, bindSession, writeOwner,
  activeOtherOwner, ownerWarning, readDecision, isStepManifest, currentStep, newSteps, moveToStep, skipStep, finishTask, logStepEvent,
  stepById, stepRules, taskDocPaths, stepDocument, devServerFor,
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

function questionText(q) {
  const lines = [
    'Ask the developer this with the AskUserQuestion tool, exactly as written (do not change the wording):',
    `  header: ${q.header}`,
    `  question: ${q.question}`,
    `  options: ${q.options.map((o) => `"${o}"`).join(' and ')}`,
  ];
  if (q.question === FIXED_QUESTIONS.qa_commands.question)
    lines.push(`  The description of "${q.options[0]}" is the command list that \`stage.mjs cases --commands\` printed, exactly, one command per line.`);
  return lines.join('\n');
}

// The fixed questions a step asks: [[kind, question]], in order (none for most steps).
const questionsFor = (stepId) => Object.entries(FIXED_QUESTIONS).filter(([, q]) => q.step === stepId);

// What each question is for, in the step's output.
const QUESTION_LABEL = {
  plan: 'Plan approval (skip it for a small change)',
  qa_commands: 'Test commands (only when a case has command steps: run `stage.mjs cases --commands` first; ask again if the commands change)',
  commit: 'Commit',
  push_mode: 'Push mode (ask once, before the first fix of a follow-up)',
  push: 'Push (ask after the fixes pass `check`; ask again each fix round)',
};

// A step's guidance: its section of rules.md read now (so /shipline-setup tailoring takes effect), else a built-in line.
function guidanceFor(stepId) {
  return stepRules(root, stepId) || DEFAULT_STEP_GUIDANCE[stepId];
}

// How a step's document is named in the output: repo-relative for a plan in the repo, else the task-folder path.
function docLabel(taskDir, manifest, step, short) {
  if (step.id === 'plan') {
    const d = taskDocPaths(root, manifest, taskDir);
    if (d.repo) return d.repo.plan;
  }
  return short ? step.document : path.join(taskDir, step.document);
}

// At Verify: the dev app the developer started from Shipline's Preview tab, when one is running for this checkout.
function devLine(stepId) {
  if (stepId !== 'verify') return null;
  const d = devServerFor(root);
  return d ? `Dev app running at ${d.url} (started from Shipline); check the UI there` : null;
}

function describeCurrent(taskDir, manifest) {
  const cur = currentStep(manifest);
  if (!cur || manifest.complete) return 'All steps are done. The task is complete.';
  const step = stepById(cur.id);
  const n = STEPS.findIndex((s) => s.id === cur.id) + 1;
  const lines = [`Current step: ${step.name} [${step.id}] (${n} of ${STEPS.length})`];
  if (step.document) lines.push(`Document: ${docLabel(taskDir, manifest, step, false)}`);
  if (step.id === 'plan') {
    const d = taskDocPaths(root, manifest, taskDir);
    lines.push(`Wireframes (UI work): ${d.repo ? d.repo.wireframes : path.join(taskDir, 'wireframes.html')}`);
  }
  const dev = devLine(step.id);
  if (dev) lines.push(dev);
  lines.push('', guidanceFor(step.id));
  if (Array.isArray(cfg.skills) && cfg.skills.length) lines.push('', `Repo skills you can use: ${cfg.skills.join(', ')}`);
  for (const [kind, q] of questionsFor(step.id)) lines.push('', `${QUESTION_LABEL[kind]}: ${questionText(q)}`);
  if (step.id === 'followup') lines.push('', 'What is new on the PR: `node .shipline/bin/stage.mjs pr-feedback` (`--all` for everything still open).');
  lines.push('', 'Move on with `node .shipline/bin/stage.mjs step <id>`; skip a step that does not apply with `step <id> --skip "<reason>"`; `finish` ends the task.');
  return lines.join('\n');
}

const MARKS = { done: '[x]', skipped: '[-]', current: '[>]', pending: '[ ]' };

function stepRows(manifest) {
  return manifest.steps.map((s) => `${MARKS[s.status] || '[ ]'} ${s.id}${s.reason ? ` (${s.reason})` : ''}`);
}

function answerLines(manifest) {
  const a = manifest.answers || {};
  const text = (rec, yes, label) => (rec ? `${rec.answer === yes ? label : 'Not yet'} (${rec.at})` : 'not asked yet');
  const lines = [`Plan approved by you: ${text(a.plan, FIXED_QUESTIONS.plan.options[0], 'yes')}`, `Commit approved: ${text(a.commit, FIXED_QUESTIONS.commit.options[0], 'yes')}`];
  if (a.qa_commands) lines.push(`Test commands approved: ${text(a.qa_commands, FIXED_QUESTIONS.qa_commands.options[0], 'yes')}`);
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
  const step = stepById(cur.id);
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
  for (const [, q] of questionsFor(cur.id)) lines.push(`Fixed question to ask: "${q.question}" (options: ${q.options.map((o) => `"${o}"`).join(', ')})`);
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
    for (const t of shown.threads)
      lines.push(`  [thread ${t.id}] ${t.path}${t.line ? `:${t.line}` : ''} ${who(t)}${t.replyTo !== null ? `, reply to comment ${t.replyTo}` : ''}${t.replies ? `, ${t.replies} ${t.replies === 1 ? 'reply' : 'replies'}` : ''}: ${oneLine(t.body)}`);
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
      'To reply: a thread with `gh api repos/{owner}/{repo}/pulls/' + fb.number + '/comments/<comment id>/replies -f body="..."`, a general comment with `gh api repos/{owner}/{repo}/issues/' + fb.number + '/comments -f body="..."`.',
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
      steps: newSteps(now()),
      answers: {},
    };
    mkdirSync(taskDir, { recursive: true });
    bind(taskDir);
    logEvent(manifest, 'start');
    save(taskDir, manifest);
    if (docs && docs.plan !== `${cfg.plans_dir}/${path.basename(taskDir)}.md`) console.log(`${cfg.plans_dir}/${path.basename(taskDir)}.md or its wireframes already exist; using ${docs.plan}.`);
    if (slug !== baseSlug) console.log(`A task folder for "${baseSlug}" already exists; using ${path.basename(taskDir)}.`);
    console.log(`Started ${type} task in ${taskDir}\nSuggested branch: ${manifest.task.branch}\n\n${describeCurrent(taskDir, manifest)}`);
    break;
  }

  case 'step': {
    let id = pos[1];
    if (!id) die(`usage: step <id> [--skip "<reason>"]. The steps are: ${STEPS.map((s) => s.id).join(', ')}.`);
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
    console.log(`${retiredNote ? `${retiredNote} ` : ''}${r.reopened ? 'Reopened the task at' : 'Now at'} ${stepById(id).name}.\n\n${describeCurrent(taskDir, manifest)}`);
    break;
  }

  case 'finish': {
    const taskDir = activeTaskDir();
    const manifest = load(taskDir);
    if (manifest.abandoned) die(`${path.basename(taskDir)} is abandoned. Resume it first: stage.mjs resume ${path.basename(taskDir)}`);
    if (manifest.complete) die(`${path.basename(taskDir)} is already complete.`);
    const before = currentStep(manifest);
    finishTask(manifest, now());
    logEvent(manifest, 'finish', before ? before.id : 'followup');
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
      save(taskDir, manifest);
      console.log('No test, lint or build commands are configured in .shipline/config.yml.');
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
    save(taskDir, manifest);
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
      manifest.qa_commands_shown = { commandsHash: commandsHashOf(lines), at: now() };
      save(taskDir, manifest);
      console.log(
        [
          `${lines.length} test ${lines.length === 1 ? 'command' : 'commands'} QA will run (each is still checked against the guardrails):`,
          '',
          '--- command list: use it, exactly, as the description of the option "Yes, run them" ---',
          ...lines,
          '--- end of the command list ---',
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
