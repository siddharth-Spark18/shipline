// The bundled price table (prices.json, from Anthropic's public pricing page) and the API-equivalent cost of a request.
// Node 20+, no dependencies.
import { readFileSync } from 'node:fs';

const TABLE = JSON.parse(readFileSync(new URL('./prices.json', import.meta.url), 'utf8'));

export const PRICES_AS_OF = typeof TABLE.asOf === 'string' ? TABLE.asOf : null;

const PREFIXES = Object.keys(TABLE.models).sort((a, b) => b.length - a.length);

// What may follow a prefix in a model id: nothing, a date (`-20260101`) or a suffix such as `[1m]`, but not another
// version number (`claude-opus-5` must not price a later `claude-opus-5-x` that has no entry yet).
const VERSION_TAIL = /^-\d{1,3}(?!\d)/;

// The entry for a model id: the longest prefix that matches, or null. A model with no entry is "price unknown".
export function priceFor(model) {
  if (typeof model !== 'string' || !model) return null;
  for (const prefix of PREFIXES) {
    if (!model.startsWith(prefix)) continue;
    const rest = model.slice(prefix.length);
    if (VERSION_TAIL.test(rest)) continue;
    const entry = TABLE.models[prefix];
    if (entry.input === null || entry.input === undefined) return null;
    return entry;
  }
  return null;
}

// USD for one request row ({ i, o, cr, c5, c1 }), or null when the model has no price. Thinking tokens are part of
// `o` already and are never added.
export function costOf(row) {
  const p = priceFor(row.m);
  if (!p) return null;
  const prompt = (row.i || 0) + (row.cr || 0) + (row.c5 || 0) + (row.c1 || 0);
  const t = p.longPrompt && prompt > p.longPrompt.over ? p.longPrompt : p;
  return (
    ((row.i || 0) * t.input +
      (row.o || 0) * t.output +
      (row.cr || 0) * t.cacheRead +
      (row.c5 || 0) * t.cacheWrite5m +
      (row.c1 || 0) * t.cacheWrite1h) /
    1_000_000
  );
}
