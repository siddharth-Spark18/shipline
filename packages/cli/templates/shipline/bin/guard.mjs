// PreToolUse hook: the guardrails, and nothing else. It never reads a task's progress to allow or deny anything.
// First, for every session (with or without a task): denies edits to the store's progress and answer files
// (state, approvals and each task's manifest.json) and Bash commands that reach them or run record-answer.mjs.
// Next, also for every session: the guardrails. Rails (force-push or push to the default branch, curl | sh, printing
// or reading credentials, deploys, migrations, package installs, edits to agent config) and protected_paths, from
// config.yml. A rail set to `deny` stops the call; `ask` (and protected paths) shows Claude Code's own permission prompt.
// Without an active task it warns once per session when the current git branch belongs to an unfinished task this
// session isn't tracking. The strictest decision wins: deny over ask.
// Every deny/ask is also written to state/<session>.decision.json (for `stage.mjs explain`). With
// SHIPLINE_NONINTERACTIVE=1 an ask is returned as a deny (nobody is there to answer).
// A config.yml that can't be read => the rails use their built-in defaults, and every call says so.
// In a chat started from the Shipline UI or app (SHIPLINE_UI_CHAT=1), a Bash command that starts the dev server is denied:
// the UI starts it in its Preview tab (or adopts a running one), and the deny tells Claude the URL. It waits up to 30 s
// (SHIPLINE_DEV_WAIT_MS shortens it) for the UI's entry in <store>/ui/dev-servers.json. A terminal session is unchanged.
// Any other unexpected error => fails open with a visible warning.
import { existsSync, mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  findRoot, loadConfig, readSession, readStdinJson, stateDir, storeDir, isInside, listOpenTasks,
  currentBranch, safeId, out, failOpen, defaultConfig, touchOwner, writeJson,
  decisionPath, isDevCommand, devServerFor, FILE_TOOLS, STORE_DENY, bashReachesProgress, railDecisions,
} from './lib.mjs';

const DEV_WAIT_MS = () => {
  const n = Number(process.env.SHIPLINE_DEV_WAIT_MS);
  return Number.isFinite(n) && n >= 0 && process.env.SHIPLINE_DEV_WAIT_MS !== undefined && process.env.SHIPLINE_DEV_WAIT_MS !== '' ? n : 30_000;
};

// Waits (every 500 ms, up to DEV_WAIT_MS) for the UI's dev server entry for this checkout; the entry, or null.
async function waitForDevServer(root) {
  const deadline = Date.now() + DEV_WAIT_MS();
  for (;;) {
    const e = devServerFor(root);
    if (e) return e;
    const left = deadline - Date.now();
    if (left <= 0) return null;
    await new Promise((resolve) => setTimeout(resolve, Math.min(500, left)));
  }
}

// Set when config.yml can't be read: added as the system message to everything this hook prints.
let configWarning = null;
let emitted = false;
function emit(obj) {
  emitted = true;
  out(configWarning ? { ...obj, systemMessage: obj.systemMessage ? `${configWarning} ${obj.systemMessage}` : configWarning } : obj);
}
// Ends the hook; a call with nothing else to say still carries the config warning.
function quit() {
  if (configWarning && !emitted) emit({});
  process.exit(0);
}

// Where decisions are recorded, and what the call was about (set once the input is read).
const rec = { root: null, sessionId: null, tool: '', target: '', toolUseId: null };
const NON_INTERACTIVE = () => process.env.SHIPLINE_NONINTERACTIVE === '1';

// meta: { kind: 'rail' | 'protected' | 'store', id }. Never throws.
function recordDecision(decision, reason, meta) {
  try {
    if (!rec.root || !rec.sessionId || !meta) return;
    writeJson(decisionPath(rec.root, rec.sessionId), {
      at: new Date().toISOString(), tool: rec.tool, target: rec.target, toolUseId: rec.toolUseId, kind: meta.kind, id: meta.id, decision, reason,
    });
  } catch {
    // Recording never blocks a call.
  }
}

const deny = (reason, meta) => {
  recordDecision('deny', reason, meta);
  emit({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: reason } });
};

// The real path of p, resolving symlinks in the part that exists (the file itself may not exist yet).
function realish(p) {
  let head = path.resolve(p);
  const tail = [];
  for (;;) {
    try {
      return path.join(realpathSync(head), ...tail.reverse());
    } catch {
      const up = path.dirname(head);
      if (up === head) return path.resolve(p);
      tail.push(path.basename(head));
      head = up;
    }
  }
}

// True when a file tool's path is one of the store's progress files: state/, approvals/, tasks/<slug>/manifest.json
// (a task's steps and recorded answers) or tasks/<slug>/qa-commands.txt (the command list an answer is checked against), or machine.json (the commands the user saved; only the app's card and Settings change them).
function isProtectedStorePath(store, file) {
  const bases = [path.resolve(store), realish(store)];
  const files = [path.resolve(file), realish(file)];
  for (const base of bases) {
    for (const f of files) {
      if (!isInside(base, f)) continue;
      const seg = path.relative(base, f).split(/[\\/]/).map((x) => x.toLowerCase());
      if (seg[0] === 'state' || seg[0] === 'approvals') return true;
      if (seg.length === 1 && seg[0] === 'machine.json') return true;
      if (seg[0] === 'tasks' && seg.length === 3 && (seg[2] === 'manifest.json' || seg[2] === 'qa-commands.txt')) return true;
    }
  }
  return false;
}

const ask = (reason, meta) => {
  if (NON_INTERACTIVE()) {
    deny(`${reason} (non-interactive run: this needs a developer's approval)`, meta);
    return;
  }
  recordDecision('ask', reason, meta);
  emit({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: reason } });
};

// A session with no task: warn once if the branch belongs to an unfinished task. Only for an edit: a read, the
// workflow Skill or `stage.mjs start` itself comes before the session has had a chance to track the task. Never
// denies, and any error here ends the hook quietly (exit 0).
const LOST_TASK_TOOLS = new Set(['Edit', 'Write', 'NotebookEdit']);
function warnIfLostTask(root, sessionId, tool) {
  try {
    if (!LOST_TASK_TOOLS.has(tool)) return;
    const marker = path.join(stateDir(root), `${safeId(sessionId)}.lost-warned`);
    if (existsSync(marker)) return;
    const branch = currentBranch(root);
    if (!branch) return;
    const task = listOpenTasks(root).find((t) => t.branch === branch);
    if (!task) return;
    mkdirSync(path.dirname(marker), { recursive: true });
    writeFileSync(marker, '');
    emit({
      systemMessage:
        `Shipline: branch ${branch} belongs to unfinished task ${task.dir}, but this session isn't tracking it, ` +
        `so its progress isn't shown. Run: node .shipline/bin/stage.mjs resume ${task.dir}`,
    });
  } catch {
    // Swallow: the lost-task warning must never block a call.
  }
}

// A rail's ask, kept until the whole decision is made. Outside the try, so an error after the rails decided
// (for example a store that can't be read for the session) still shows it.
let pendingAsk = null; // { text, kind, id }
try {
  const input = await readStdinJson();
  const root = findRoot(input.cwd);
  rec.root = root;
  rec.sessionId = input.session_id || null;
  rec.tool = String(input.tool_name || '');
  rec.toolUseId = typeof input.tool_use_id === 'string' ? input.tool_use_id : null; // the app's card finds its reason by it
  {
    const ti = input.tool_input || {};
    rec.target = String(ti.file_path || ti.notebook_path || ti.path || ti.command || ti.pattern || '').slice(0, 200);
  }

  // A config.yml that can't be read does not turn the guardrails off: they use the built-in defaults.
  let cfg0 = null;
  if (root) {
    try {
      cfg0 = loadConfig(root);
    } catch (e) {
      cfg0 = defaultConfig();
      configWarning = `Shipline: .shipline/config.yml can't be read (${e && e.message ? e.message : e}); guardrails are using their defaults.`;
    }
  }

  // Protecting the store comes first: it applies whether or not this session has a task. An error in this step
  // only skips it; the guardrails below still run.
  if (root) {
    try {
      const tool0 = String(input.tool_name || '');
      const ti0 = input.tool_input || {};
      if (FILE_TOOLS.has(tool0)) {
        let p = ti0.file_path || ti0.notebook_path;
        if (typeof p === 'string' && p) {
          if (p === '~' || p.startsWith('~/')) p = path.join(os.homedir(), p.slice(1));
          if (isProtectedStorePath(storeDir(root), path.resolve(input.cwd || root, p))) {
            deny(STORE_DENY, { kind: 'store', id: 'store' });
            process.exit(0);
          }
        }
      } else if (tool0 === 'Bash' && typeof ti0.command === 'string' && bashReachesProgress(ti0.command, storeDir(root))) {
        deny(STORE_DENY, { kind: 'store', id: 'store' });
        process.exit(0);
      }
    } catch {
      // Store protection is skipped for this call.
    }
  }

  // The guardrails come next, for every session: a deny ends the call here; an ask is shown once the rest is done.
  if (root && cfg0) {
    const d = railDecisions(input, root, cfg0);
    if (d.deny) {
      deny(d.deny.text, d.deny);
      process.exit(0);
    }
    pendingAsk = d.ask;
  }

  // The dev server belongs to the UI's Preview tab (UI chats only): deny Claude's own copy and say where it is.
  if (root && cfg0 && process.env.SHIPLINE_UI_CHAT === '1' && String(input.tool_name || '') === 'Bash') {
    const ti1 = input.tool_input || {};
    let isDev = false;
    try {
      isDev = typeof ti1.command === 'string' && isDevCommand(ti1.command, cfg0.commands && cfg0.commands.dev, { root, cwd: input.cwd || root });
    } catch {
      // A matching problem never blocks the call.
    }
    if (isDev) {
      const found = await waitForDevServer(root);
      const file = path.join(storeDir(root), 'ui', 'dev-servers.json');
      deny(
        found
          ? `Shipline started the dev server in its Preview: ${found.url}. It's already running; use that URL and don't start another copy. Its output is in the Preview tab.`
          : `Shipline is starting the dev server in its Preview; it isn't up yet. Wait, then check ${file} or ask the user for the URL.`,
      ); // no decision record: `stage.mjs explain` has no rule to name for this one
      process.exit(0);
    }
  }
  const finishAsk = () => {
    if (pendingAsk) ask(pendingAsk.text, pendingAsk);
    quit();
  };

  const session = root && readSession(root, input.session_id);
  if (!session || !session.task_dir) {
    if (pendingAsk) finishAsk();
    if (root && input.session_id) warnIfLostTask(root, input.session_id, String(input.tool_name || ''));
    quit();
  }
  touchOwner(session.task_dir, input.session_id);
  finishAsk();
} catch (e) {
  if (pendingAsk) {
    const note = `Shipline: ignoring a problem and continuing without enforcement. ${e && e.message ? e.message : e}`;
    if (NON_INTERACTIVE()) {
      emit({ systemMessage: note, hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: `${pendingAsk.text} (non-interactive run: this needs a developer's approval)` } });
    } else {
      emit({ systemMessage: note, hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: pendingAsk.text } });
    }
    process.exit(0);
  }
  failOpen(e);
}
