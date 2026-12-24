// UserPromptSubmit hook: reminds Claude of the Shipline standard path for a new request (and names the active task's
// current step). Fails open with a visible warning.
import { findRoot, readSession, readManifest, isStepManifest, currentStep, taskStep, readStdinJson, out, failOpen } from './lib.mjs';

const REMINDER = 'If this is a task, follow the Shipline standard path (the shipline-workflow skill). Quick questions and chatter are not tasks.';

try {
  const input = await readStdinJson();
  const root = findRoot(input.cwd);
  if (!root) process.exit(0);
  const prompt = String(input.prompt || '').trim();
  if (prompt.startsWith('/')) process.exit(0); // slash commands are not task requests

  let active = '';
  const session = readSession(root, input.session_id);
  if (session && session.task_dir) {
    const m = readManifest(root, session.task_dir);
    const cur = isStepManifest(m) && !m.complete ? currentStep(m) : null;
    if (cur) {
      const name = taskStep(m, cur.id).name;
      active = `Shipline: active task ${m.task.slug} (${m.task.type}), current step ${name === cur.id ? `"${cur.id}"` : `"${name}" (\`${cur.id}\`)`}. `;
    }
  }
  out({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: active + REMINDER } });
  process.exit(0);
} catch (e) {
  failOpen(e);
}
