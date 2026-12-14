// `shipline usage`: refreshes the usage index and prints the same rows and numbers as the UI's Usage explorer for a range and a
// grouping (project, task, step, agent or tool). It calls explore(), the function the UI's route calls, and never computes
// rows itself. It never runs a review. Node 22+.
import { PRICES_AS_OF } from './ui/usage/prices.mjs';
import { createUsageIndex, listRepos, loadAll, matchRepo } from './ui/usage/index.mjs';
import { PICKABLE_GROUPS, RANGES, explore, prepare, totalTokens } from './ui/usage/report.mjs';

const RANGE_LABEL = { today: 'today', '7d': 'the last 7 days', '30d': 'the last 30 days', all: 'all time' };

export function fmtTokens(n) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 10_000) return `${Math.round(n / 1000)}k`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}
export const fmtCost = (c) => (c === null || c === undefined ? '—' : `$${c.toFixed(2)}`);

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// opts: range ('today' | '7d' | '30d' | 'all'), repo (a path), group ('project' | 'task' | 'step' | 'agent' | 'tool'),
// json (boolean), out (default console.log), err (console.error). -> the exit code.
export async function runUsage({ range = '7d', repo, group = 'task', json = false, out = console.log, err = console.error } = {}) {
  if (!RANGES.includes(range)) {
    err(`shipline: --range must be one of ${RANGES.join(', ')}`);
    return 2;
  }
  if (!PICKABLE_GROUPS.includes(group)) {
    err(`shipline: --group must be one of ${PICKABLE_GROUPS.join(', ')}`);
    return 2;
  }
  const repos = listRepos();
  let limit = null;
  if (repo) {
    limit = matchRepo(repos, repo);
    if (!limit) {
      err(`shipline: ${repo} is not in a project registered with Shipline (run \`shipline ui\` or \`shipline init\` there first)`);
      return 1;
    }
  }
  await createUsageIndex().refresh();
  const prep = prepare({ repos, sessions: loadAll() });
  const report = explore(prep, { range, group, filters: limit ? { repo: limit.repoId } : {} });
  if (json) {
    out(JSON.stringify({ ...report, pricesAsOf: PRICES_AS_OF }, null, 2));
    return 0;
  }
  const t = report.totals;
  if (t.requests === 0) {
    out('No Claude usage in this range.');
    return 0;
  }
  const lines = [
    `Usage for ${RANGE_LABEL[range]}, by ${group} (cost is API-equivalent, prices as of ${PRICES_AS_OF || 'unknown'})`,
    `Total: ${fmtTokens(totalTokens(t))} tokens (input ${fmtTokens(t.input)}, output ${fmtTokens(t.output)}, cache read ${fmtTokens(t.cacheRead)}, cache write ${fmtTokens(t.cacheWrite5m + t.cacheWrite1h)}) · ${fmtCost(t.costUsd)} API-eq · ${t.requests} requests`,
  ];
  if (t.unknownPriceRequests) lines.push(`  (excludes ${plural(t.unknownPriceRequests, 'request')} with unknown prices)`);
  lines.push('', `By ${group}`);
  for (const r of report.rows) {
    const x = r.totals;
    const more = [
      `${plural(r.toolCalls, 'tool call')}`,
      `${plural(r.requests, 'request')}`,
      ...(r.runs !== undefined ? [plural(r.runs, 'run')] : []),
      ...(r.errors !== undefined ? [plural(r.errors, 'error'), `~${fmtTokens(r.estResultTokens)} est. result tokens`] : []),
    ];
    lines.push(
      `  ${r.label}${r.context ? ` (${r.context})` : ''}: ${fmtTokens(totalTokens(x))} tokens (input ${fmtTokens(x.input)}, output ${fmtTokens(x.output)}, cache read ${fmtTokens(x.cacheRead)}, cache write ${fmtTokens(x.cacheWrite5m + x.cacheWrite1h)}), ${fmtCost(x.costUsd)}, ${more.join(', ')}`,
    );
  }
  out(lines.join('\n'));
  return 0;
}
