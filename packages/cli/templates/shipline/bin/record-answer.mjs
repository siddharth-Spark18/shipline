// PostToolUse hook (matcher AskUserQuestion): records the developer's own answer to one of the fixed questions stage.mjs
// prints ("Approve this plan and start building?" at the plan step, "Ready to commit and raise the PR?" at the pr step,
// and at followup the push mode and "Push these fixes and reply to the comments?") in the manifest of the task this session
// is bound to: answers.plan / commit / push_mode / push = { answer, at }. The push mode's answer is "auto" or "ask".
// Only those exact question texts and their fixed options are recorded (the newest answer replaces an earlier one);
// every other question is ignored. Nothing is blocked by an answer. Fails open with a visible message. Node 18+, no dependencies.
import { FIXED_QUESTIONS, fixedQuestionByText, findRoot, isStepManifest, manifestPath, out, readManifest, readSession, readStdinJson, writeJson } from './lib.mjs';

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
  manifest.answers = { ...(isObj(manifest.answers) ? manifest.answers : {}), [ours.kind]: { answer: recorded, at } };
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
