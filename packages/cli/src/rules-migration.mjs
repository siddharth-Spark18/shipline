// Moving a rules.md written for the nine-step path (Shipline 3.0 to 4.1) onto the six-step one (4.2). Used by `upgrade` for
// committed repos and by the machine setup. Node 22+, no dependencies.
//
// mergeRules(userText, oldDefault, newDefault) -> { text, merged }
//   - the user's text is the old default: the new default, merged: false;
//   - otherwise it starts from the new default. A step section the user edited keeps their text, followed by
//     "### New in 4.2.0 (review)" and the new default text; the sections of the retired steps (Explore, Test, Self-review) that
//     they edited are appended to the step that took them over under "### From your old rules (review)"; sections they added
//     are appended at the end as they were. Retired sections left at their default are dropped. merged: true.
// Sections are compared after trimming trailing whitespace and normalizing line endings.
import { detectEol, toEol } from '../templates/shipline/bin/lib.mjs';

export const RETIRED_SECTIONS = { explore: 'Plan', test: 'Build', 'self-review': 'Verify' };
export const NEW_HEADING = 'New in 4.2.0 (review)';
export const OLD_HEADING = 'From your old rules (review)';

const lf = (t) => toEol(String(t), '\n');

// { preamble: text before the first `## ` heading, sections: [{ title, key, body }] }, outside code fences. `body` has no
// heading line and no trailing whitespace.
export function parseSections(text) {
  const lines = lf(text).split('\n');
  const pre = [];
  const sections = [];
  let fence = false;
  let cur = null;
  for (const line of lines) {
    if (/^ {0,3}(```|~~~)/.test(line)) fence = !fence;
    const h = !fence ? /^##[ \t]+(.*?)[ \t]*$/.exec(line) : null;
    if (h) {
      cur = { title: h[1], key: h[1].trim().toLowerCase(), lines: [] };
      sections.push(cur);
    } else if (cur) cur.lines.push(line);
    else pre.push(line);
  }
  return {
    preamble: pre.join('\n').replace(/\s+$/, ''),
    sections: sections.map((s) => ({ title: s.title, key: s.key, body: s.lines.join('\n').replace(/^\n+/, '').replace(/\s+$/, '') })),
  };
}

export function mergeRules(userText, oldDefault, newDefault) {
  const user = lf(userText);
  if (user.replace(/\s+$/, '') === lf(oldDefault).replace(/\s+$/, '')) return { text: newDefault, merged: false };
  const U = parseSections(user);
  const O = parseSections(oldDefault);
  const N = parseSections(newDefault);
  const oldBody = new Map(O.sections.map((s) => [s.key, s.body]));
  const userBody = new Map(U.sections.map((s) => [s.key, s.body]));
  const newKeys = new Set(N.sections.map((s) => s.key));
  const edited = (key) => userBody.has(key) && oldBody.has(key) && userBody.get(key) !== oldBody.get(key);

  const out = [];
  for (const s of N.sections) {
    const parts = [];
    if (edited(s.key)) parts.push(userBody.get(s.key), `### ${NEW_HEADING}\n\n${s.body}`);
    else parts.push(s.body);
    for (const [retired, target] of Object.entries(RETIRED_SECTIONS)) {
      if (target.toLowerCase() === s.key && edited(retired)) parts.push(`### ${OLD_HEADING}\n\n${userBody.get(retired)}`);
    }
    out.push(`## ${s.title}\n\n${parts.join('\n\n')}`);
  }
  // Sections the user added: not in the old default, not in the new one.
  for (const s of U.sections) {
    if (oldBody.has(s.key) || newKeys.has(s.key)) continue;
    out.push(`## ${s.title}\n\n${s.body}`.replace(/\s+$/, ''));
  }
  const text = `${N.preamble}\n\n${out.join('\n\n')}\n`;
  return { text: toEol(text, detectEol(userText)), merged: true };
}
