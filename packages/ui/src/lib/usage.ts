import type { UsageQuery } from '@/lib/api';
import { agentName } from '@/lib/flow';
import type {
  UsageFilterKey,
  UsageFilters,
  UsageGroup,
  UsageRange,
  UsageRow,
  UsageTotals,
} from '@/lib/types';

/** Every token a group of requests used: input, output, cache reads and cache writes. Thinking is inside output. */
export const totalTokens = (t: UsageTotals): number =>
  t.input + t.output + t.cacheRead + t.cacheWrite5m + t.cacheWrite1h;

/** The "cache write" column: the 5 minute and the 1 hour writes together. */
export const cacheWrite = (t: UsageTotals): number => t.cacheWrite5m + t.cacheWrite1h;

/** 1234 -> "1.2k", 1_234_567 -> "1.2M". */
export function fmtTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${Math.round(n / 1000)}k`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(Math.round(n));
}

/** "$3.40", or an em dash when no request had a price. */
export const fmtCost = (c: number | null): string => (c === null ? '—' : `$${c.toFixed(2)}`);

/** "1.2M tokens · $3.40 API-eq": the line the task panel and the totals use. */
export const usageLine = (t: UsageTotals): string =>
  `${fmtTokens(totalTokens(t))} tokens · ${fmtCost(t.costUsd)} API-eq`;

/** The "excludes N requests with unknown prices" note, or null. */
export const unknownNote = (t: UsageTotals): string | null =>
  t.unknownPriceRequests > 0
    ? `excludes ${t.unknownPriceRequests} request${t.unknownPriceRequests === 1 ? '' : 's'} with unknown prices`
    : null;

export const RANGES: { value: UsageRange; label: string }[] = [
  { value: 'today', label: 'Today' },
  { value: '7d', label: '7 days' },
  { value: '30d', label: '30 days' },
  { value: 'all', label: 'All time' },
];

/** The groupings the Group by switch offers; `target` and `session` are only reached by drilling down. */
export const PICKABLE_GROUPS: UsageGroup[] = ['task', 'project', 'step', 'agent', 'tool'];

/** The name of a grouping: a table's first column head. */
export const GROUP_TITLE: Record<UsageGroup, string> = {
  task: 'Task',
  project: 'Project',
  step: 'Step',
  agent: 'Agent',
  tool: 'Tool',
  target: 'Target',
  session: 'Session',
};

const FILTER_KEYS: UsageFilterKey[] = [
  'repo',
  'task',
  'step',
  'agent',
  'tool',
  'target',
  'session',
];
const GROUPS = Object.keys(GROUP_TITLE) as UsageGroup[];

/** `#/usage?...`'s query string -> the explorer's view. Unknown values fall back to 7 days and task. */
export function parseUsageSearch(search: string): UsageQuery {
  const p = new URLSearchParams(search);
  const range = p.get('range');
  const group = p.get('group');
  const filters: UsageFilters = {};
  for (const k of FILTER_KEYS) {
    const v = p.get(k);
    if (v) filters[k] = v;
  }
  return {
    range: RANGES.some((r) => r.value === range) ? (range as UsageRange) : '7d',
    group: GROUPS.includes(group as UsageGroup) ? (group as UsageGroup) : 'task',
    filters: sanitizeFilters(filters),
  };
}

/** Drops filters that need another one the view doesn't have (the API refuses them): task needs repo, step needs task. */
export function sanitizeFilters(f: UsageFilters): UsageFilters {
  const out = { ...f };
  if (!out.repo) {
    delete out.task;
    delete out.step;
    delete out.session;
  }
  if (!out.task) delete out.step;
  if (out.task !== 'none') delete out.session;
  return out;
}

/** The view after a row was clicked: its filter added, grouped one level down. */
export function drilled(q: UsageQuery, row: UsageRow): UsageQuery {
  if (!row.drill) return q;
  return {
    range: q.range,
    group: row.drill.group,
    filters: sanitizeFilters({ ...q.filters, ...row.drill.filter }),
  };
}

/** The view without one chip: the chips that depend on it go too, and a grouping that needs it goes back to task. */
export function withoutFilter(q: UsageQuery, key: UsageFilterKey): UsageQuery {
  const filters = { ...q.filters };
  delete filters[key];
  const clean = sanitizeFilters(filters);
  const needsTask = q.group === 'session' && clean.task !== 'none';
  return { ...q, group: needsTask ? 'task' : q.group, filters: clean };
}

/** The chip text of a filter: "task: ex-one", "No task", or the project's name. */
export function chipText(key: UsageFilterKey, value: string, projectName?: string): string {
  if (key === 'repo') return `Project: ${projectName ?? value}`;
  if (key === 'task' && value === 'none') return 'No task';
  if (key === 'session') return `Session: ${value.slice(0, 8)}`;
  const name = key === 'tool' ? 'Tool' : key === 'target' ? 'Target' : GROUP_TITLE[key];
  return `${name}: ${key === 'agent' ? agentName(value) : value}`;
}

export { FILTER_KEYS };

/** "Dec 9, 14:03" for an ISO string or a millisecond timestamp. */
export function fmtWhen(at: string | number | null): string {
  if (at === null) return '';
  const d = new Date(at);
  return Number.isNaN(d.getTime())
    ? ''
    : d.toLocaleString(undefined, {
        month: 'short',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
}
