import type { UsageStopKind, UsageStops } from '@/lib/types';

export const STOP_KINDS: UsageStopKind[] = ['guardrail', 'unanswered', 'declined', 'interrupted'];

/** What one failed call that was stopped on purpose is called: "Stopped by a guardrail", "Not answered", ... */
export const STOP_LABEL: Record<UsageStopKind, string> = {
  guardrail: 'Stopped by a guardrail',
  unanswered: 'Not answered',
  declined: 'Declined',
  interrupted: 'Interrupted',
};

/** How many calls were stopped on purpose, of every kind together. */
export const stopTotal = (stops: UsageStops | undefined): number =>
  stops ? STOP_KINDS.reduce((n, k) => n + (stops[k] ?? 0), 0) : 0;

/** "3 guardrail stops · 1 unanswered": the kinds that happened, a zero isn't shown. Empty when none. */
export function stopsText(stops: UsageStops | undefined): string {
  if (!stops) return '';
  const n = (k: UsageStopKind) => stops[k] ?? 0;
  const parts: string[] = [];
  if (n('guardrail'))
    parts.push(`${n('guardrail')} guardrail ${n('guardrail') === 1 ? 'stop' : 'stops'}`);
  if (n('unanswered')) parts.push(`${n('unanswered')} unanswered`);
  if (n('declined')) parts.push(`${n('declined')} declined`);
  if (n('interrupted')) parts.push(`${n('interrupted')} interrupted`);
  return parts.join(' · ');
}

/** The stops of several rows added together. */
export function sumStops(list: (UsageStops | undefined)[]): UsageStops {
  const out: UsageStops = { guardrail: 0, unanswered: 0, declined: 0, interrupted: 0 };
  for (const s of list) if (s) for (const k of STOP_KINDS) out[k] += s[k] ?? 0;
  return out;
}

/** The stop kind of a failed tool result in a transcript, or null for an error (and for a call that didn't fail). */
export function stopKind(entry: { isError: boolean; kind?: string }): UsageStopKind | null {
  return entry.isError && STOP_KINDS.includes(entry.kind as UsageStopKind)
    ? (entry.kind as UsageStopKind)
    : null;
}
