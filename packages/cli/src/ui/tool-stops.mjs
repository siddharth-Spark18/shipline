// Why a tool call failed: a guardrail or another hook stopped it, nobody answered, the user declined it, Claude Code shut down
// under it, or it simply errored. One function classifies the result text, for the usage index and for Live review's transcript.
// Node 20+, no dependencies.

// What a denial on a card says when the user typed no reason (prompts.mjs sends it).
export const DENY_MESSAGE = 'Denied by the developer in Shipline UI';

export const STOP_KINDS = ['guardrail', 'unanswered', 'declined', 'interrupted'];

// The words of each kind in a failed call's result. They come from Claude Code and the app and can change: a text that matches
// none of them is an error, as before. The first three are matched at the start of the text, the shutdown text anywhere.
const GUARDRAIL = /^PreToolUse:\S+ hook error/;
const UNANSWERED = 'No answer within';
const SHUTDOWN = 'killed while Claude Code was shutting down';

// 'guardrail' (Shipline's guardrails and the user's own blocking hooks), 'unanswered' (a card nobody answered), 'declined' (the
// app's fixed deny text; a denial with the user's own typed reason has none, so it is an error), 'interrupted', or 'error'.
export function stopKindOf(text) {
  const t = String(text ?? '').trimStart();
  if (GUARDRAIL.test(t)) return 'guardrail';
  if (t.startsWith(UNANSWERED)) return 'unanswered';
  if (t.startsWith(DENY_MESSAGE)) return 'declined';
  if (t.includes(SHUTDOWN)) return 'interrupted';
  return 'error';
}

// The words Live review's transcript and the screens use for a failed call: `STOPPED (guardrail)`, or `ERROR`.
export const stopWord = (kind) => (STOP_KINDS.includes(kind) ? `STOPPED (${kind})` : 'ERROR');
