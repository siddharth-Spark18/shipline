// PostToolUse hook (matcher AskUserQuestion): records the developer's own answer to one of the fixed questions stage.mjs
// prints ("Approve this plan and start building?" at the plan step, "Run the test commands listed above?" at verify,
// "Ready to commit and raise the PR?" at the pr step, and at followup the push mode and "Push these fixes and reply to the
// comments?") in the manifest of the task this session is bound to: answers.plan / qa_commands / commit / push_mode / push
// = { answer, at }. The push mode's answer is "auto" or "ask". The test commands answer also carries `commandsHash`: the hash of
// the command list on the "Yes, run them" option's description (what the question card showed), recorded only when it is
// the list `stage.mjs cases --commands` printed (manifest.qa_commands_shown). A list too long for the option text is in
// qa-commands.txt in the task folder: then the description must be the one `stage.mjs` printed (qa_commands_shown.text) and the
// file's lines must still hash to the shown hash.
// Only those exact question texts and their fixed options are recorded (the newest answer replaces an earlier one);
// every other question is ignored. Nothing is blocked by an answer. Fails open with a visible message. Node 18+, no dependencies.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  FIXED_QUESTIONS, QA_COMMANDS_FILE, commandsHashOf, fixedQuestionByText, findRoot, isStepManifest, manifestPath, out, readManifest, readSession, readStdinJson, writeJson,
} from './lib.mjs';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

try {
  const input = await readStdinJson();
  if (input.tool_name && input.tool_name !== 'AskUserQuestion') process.exit(0);
  const root = findRoot(input.cwd);
  if (!root || !input.session_id) process.exit(0);

  const state = readSession(root, input.session_id);
  if (!state || typeof state.task_dir !== 'string' || !state.task_dir) process.exit(0);

  const ti = isObj(input.tool_input) ? input.tool_input : {};
  const tr = isObj(input.tool_response) ? input.tool_response : {};

  // Which of the questions asked is one of ours?
  const asked = [ti.questions, tr.questions]
    .filter(Array.isArray)
    .flat()
    .map((q) => (isObj(q) ? q.question : null))
    .filter((q) => typeof q === 'string');
  const answerMap = isObj(tr.answers) ? tr.answers : isObj(ti.answers) ? ti.answers : null;
  const candidates = [...new Set([...asked, ...(answerMap ? Object.keys(answerMap) : [])])];
  const ours = candidates.map(fixedQuestionByText).find(Boolean);
  if (!ours) process.exit(0);

  // tool_response.answers first, tool_input.answers as the fallback: both map question text -> chosen label.
  if (!answerMap) {
    out({ systemMessage: "Shipline couldn't read your answer; it isn't recorded in the task." });
    process.exit(0);
  }
  const answer = answerMap[ours.question];
  if (!FIXED_QUESTIONS[ours.kind].options.includes(answer)) process.exit(0); // free text or no answer: nothing to record

  const manifest = readManifest(root, state.task_dir);
  if (!isStepManifest(manifest)) process.exit(0);
  const at = new Date().toISOString();
  const recorded = FIXED_QUESTIONS[ours.kind].values ? FIXED_QUESTIONS[ours.kind].values[answer] : answer;
  const record = { answer: recorded, at };
  if (ours.kind === 'qa_commands' && answer === FIXED_QUESTIONS.qa_commands.options[0]) {
    // The list the card showed: the description of the "Yes, run them" option, in the question the call carried.
    const q = [ti.questions, tr.questions].filter(Array.isArray).flat().find((x) => isObj(x) && x.question === ours.question);
    const opt = q && Array.isArray(q.options) ? q.options.find((o) => isObj(o) && o.label === answer) : null;
    const description = opt && typeof opt.description === 'string' ? opt.description : '';
    const info = isObj(manifest.qa_commands_shown) ? manifest.qa_commands_shown : {};
    let lines = description.split(/\r?\n/);
    let fileOk = true;
    if (info.file) {
      // The long form: the description is a fixed sentence, the commands are in the file, which must be unchanged.
      fileOk = false;
      try {
        if (info.file === QA_COMMANDS_FILE && typeof info.text === 'string' && description === info.text) {
          lines = readFileSync(path.resolve(root, state.task_dir, QA_COMMANDS_FILE), 'utf8').split(/\r?\n/);
          fileOk = true;
        }
      } catch {
        fileOk = false;
      }
    }
    const hash = commandsHashOf(lines);
    const shown = info.commandsHash || null;
    if (!fileOk || !lines.some((l) => l.trim()) || hash !== shown) {
      out({ systemMessage: "Shipline: the command list on the question doesn't match the cases, so your answer isn't recorded.", hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: "The command list on the question doesn't match the cases: run `stage.mjs cases --commands` again and ask with the list it prints." } });
      process.exit(0);
    }
    record.commandsHash = hash;
  }
  manifest.answers = { ...(isObj(manifest.answers) ? manifest.answers : {}), [ours.kind]: record };
  manifest.task.updated = at;
  try {
    writeJson(manifestPath(root, state.task_dir), manifest);
  } catch (e) {
    out({ systemMessage: `Shipline couldn't record your answer (${e.message}).` });
  }
  process.exit(0);
} catch (e) {
  out({ systemMessage: `Shipline couldn't record your answer (${e && e.message ? e.message : e}).` });
  process.exit(0);
}
