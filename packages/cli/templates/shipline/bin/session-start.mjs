// SessionStart hook: injects a resume summary of unfinished tasks and exposes the session id to
// Bash (so stage.mjs knows which session it belongs to), and names the security rule files for the repo's detected stacks
// (the builder and the reviewer read them). A session with no task that starts on the branch of exactly one
// open task is bound to it (so /clear, a new session or a second terminal keep the progress). Tasks idle longer than
// stale_task_days are listed as a count. Fails open with a visible warning.
import { appendFileSync } from 'node:fs';
import {
  findRoot, loadConfig, listOpenTasks, currentBranch, readSession, readStdinJson, safeId, out, failOpen,
  bindSession, activeOtherOwner, ownerWarning, writeOwner, detectStacks,
} from './lib.mjs';

// "Design review" (`design-review`): the step's name, then the id Claude passes to `stage.mjs step`.
const stepLabel = (t) => (t.nextName && t.nextName !== t.next ? `"${t.nextName}" (\`${t.next}\`)` : `"${t.next}"`);

try {
  const input = await readStdinJson();
  const root = findRoot(input.cwd);
  if (!root) process.exit(0);
  const sid = input.session_id;

  if (sid && process.env.CLAUDE_ENV_FILE) {
    try {
      appendFileSync(process.env.CLAUDE_ENV_FILE, `export SHIPLINE_SESSION=${safeId(sid)}\n`);
    } catch {
      // Not fatal: stage.mjs also accepts --session.
    }
  }

  const cfg = loadConfig(root); // a broken config surfaces as the visible fail-open warning
  const branch = currentBranch(root);
  const open = listOpenTasks(root).map((t) => ({ ...t, onBranch: !!branch && t.branch === branch }));

  const lines = [];
  lines.push(`Shipline is installed. Session id: ${safeId(sid)} (stage commands read $SHIPLINE_SESSION, or pass --session ${safeId(sid)}).`);
  // The security rule files: core always, plus the stack files for what the repo uses. The machine setup words this folder for itself.
  try {
    const dir = '.claude/skills/shipline-workflow/security/';
    const stacks = detectStacks(root);
    lines.push(
      `Security rules: \`${dir}core.md\`${stacks.length ? `, plus ${stacks.map((x) => `\`${dir}stack-${x.id}.md\``).join(', ')} (detected: ${stacks.map((x) => x.name).join(', ')})` : ''}. The builder and the reviewer read them.`,
    );
  } catch {
    // Detection never blocks the session start.
  }
  const active = readSession(root, sid);
  if (active && active.task_dir) {
    lines.push(`This session is already working on task ${active.task_dir}. Run: node .shipline/bin/stage.mjs status`);
  } else {
    // Detached HEAD (mid-rebase, a checked-out tag) or no git: no auto-bind. Tasks without a branch never match.
    // A chat started in the Shipline UI (SHIPLINE_UI_CHAT) isn't bound either: it may be about another ticket, and the
    // UI shows a chat's task as its own. It gets one when it runs `stage.mjs start` or `resume`.
    const onBranch = open.filter((t) => t.onBranch && branch !== 'HEAD');
    const uiChat = process.env.SHIPLINE_UI_CHAT === '1';
    let bound = null;
    if (sid && !uiChat && onBranch.length === 1) {
      const t = onBranch[0];
      try {
        const other = activeOtherOwner(t.dir, sid);
        bindSession(root, sid, t.dir);
        writeOwner(t.dir, sid);
        bound = t;
        lines.push(`Shipline: continuing task ${t.slug} (${t.type || 'task'}), current step ${stepLabel(t)}. Run: node .shipline/bin/stage.mjs status`);
        if (other) lines.push(ownerWarning(other));
      } catch {
        // The task can't be bound (unwritable store): it is listed below instead.
      }
    }
    if (!bound && open.length) {
      const days = cfg.stale_task_days;
      const age = (t) => (t.newest ? Math.max(0, Math.floor((Date.now() - t.newest) / 86400000)) : null);
      const shown = open.filter((t) => t.onBranch || age(t) === null || age(t) <= days);
      const hidden = open.length - shown.length;
      if (shown.length) {
        lines.push('Unfinished Shipline tasks (offer to resume; if several, list them and ask which):');
        for (const t of shown) {
          const a = age(t);
          lines.push(
            `- ${t.slug} [${t.type || 'task'}]: ${t.done.length ? `${t.done.join(', ')} done` : 'nothing done yet'}, current step: ${t.nextName && t.nextName !== t.next ? `${t.nextName} (${t.next})` : t.next}${a === null ? '' : ` (${a}d ago)`}${t.onBranch ? ' (matches the current git branch, likely this one)' : ''}`,
          );
        }
        lines.push('To resume: node .shipline/bin/stage.mjs resume <task folder>');
      }
      if (hidden) lines.push(`+${hidden} older tasks (idle over ${days} days): node .shipline/bin/stage.mjs status --all`);
    }
  }
  out({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: lines.join('\n') } });
  process.exit(0);
} catch (e) {
  failOpen(e);
}
