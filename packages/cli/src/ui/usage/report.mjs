// Turns the index into what the Usage explorer, the task and session pages, the CSV and `shipline usage` show: rows for any
// grouping, totals and a daily trend. Attribution (task, step) and the agent of every request and tool call are worked out
// here, at query time, from the index and the task manifests. Node 20+, no dependencies.
import { RETIRED_STEPS, STEPS, STEP_IDS } from '../../../templates/shipline/bin/lib.mjs';
import { branchAt, makeAttributor } from './attribute.mjs';
import { costOf } from './prices.mjs';

export const RANGES = ['today', '7d', '30d', 'all'];
const DAYS = { today: 1, '7d': 7, '30d': 30 };
export const NO_STEP = '—';
export const NO_TASK = 'none';
// The groupings the API takes. The UI and the CLI offer the first five; `target` and `session` are reached by drilling.
export const GROUPS = ['task', 'project', 'step', 'agent', 'tool', 'target', 'session'];
export const PICKABLE_GROUPS = GROUPS.slice(0, 5);
export const FILTER_KEYS = ['repo', 'task', 'step', 'agent', 'tool', 'target', 'session'];

export const newTotals = () => ({
  input: 0,
  output: 0,
  thinking: null,
  cacheRead: 0,
  cacheWrite5m: 0,
  cacheWrite1h: 0,
  requests: 0,
  costUsd: null,
  unknownPriceRequests: 0,
});

// Adds a request's usage, scaled by `w` (1 for a request; 1/k for one of its k tool calls).
function addRow(t, r, cost, w = 1) {
  t.input += r.i * w;
  t.output += r.o * w;
  if (r.th !== null && r.th !== undefined) t.thinking = (t.thinking || 0) + r.th * w;
  t.cacheRead += r.cr * w;
  t.cacheWrite5m += r.c5 * w;
  t.cacheWrite1h += r.c1 * w;
  if (cost !== null) t.costUsd = (t.costUsd || 0) + cost * w;
}

export const totalTokens = (t) =>
  t.input + t.output + t.cacheRead + t.cacheWrite5m + t.cacheWrite1h;

const pad = (n) => String(n).padStart(2, '0');
export const dateKey = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

// The first millisecond of the range: local midnight, `days - 1` days back (0 for `all`).
export function rangeStart(range, now) {
  if (range === 'all') return 0;
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() - ((DAYS[range] || 7) - 1));
  return d.getTime();
}

// ---------- preparing the index ----------

// prepare(): the index sessions of the registered repos, deduplicated by request id across files. Every request (`rows`) and
// tool call (`tools`) gets:
//   att        { slug, title, step } | null: its task and step (the last step-log entry at or before it)
//   agentType  'main', the subagent's type (plan-reviewer, Explore...) or 'subagent' when its meta file is missing
//   repoId, sessionId
// A tool call takes the attribution of the request that made it (`q`). A whole subagent run takes the attribution of the Agent
// call that started it (found through the run's meta `toolUseId`, up through nested runs), so a run is never split across
// steps or tasks; a run nothing links to is attributed at its own first timestamp.
// repos: listRepos(); sessions: loadAll().
export function prepare({ repos, sessions }) {
  const byRepo = new Map(repos.map((r) => [r.repoId, r]));
  const attributors = new Map(repos.map((r) => [r.repoId, makeAttributor(r.tasks)]));
  const seenRequests = new Set();
  const seenTools = new Set();
  const requests = new Map(); // request id -> prepared row
  const out = [];
  for (const rec of [...sessions]
    .filter((s) => byRepo.has(s.repoId))
    .sort((a, b) => (a.first ?? 0) - (b.first ?? 0))) {
    const attribute = attributors.get(rec.repoId);
    const attributeAt = (t) => attribute(rec.sessionId, t, branchAt(rec.branches, t));
    const agents = new Map(); // agent id -> { id, type, description, toolUseId, rel }
    for (const [rel, e] of Object.entries(rec.files || {}))
      if (e && e.agent && typeof e.agent.id === 'string')
        agents.set(e.agent.id, { ...e.agent, rel });
    const typeOf = (a) => (a === 'main' ? 'main' : (agents.get(a) || {}).type || 'subagent');
    const rawTools = new Map((rec.tools || []).map((t) => [t.id, t]));
    const firstAt = new Map(); // agent id -> its earliest timestamp
    for (const x of [...rec.rows, ...(rec.tools || [])]) {
      const a = x.a || 'main';
      if (a !== 'main' && !(firstAt.get(a) <= x.t)) firstAt.set(a, x.t);
    }
    // The moment a run is attributed at: the main-session Agent call that (through any nesting) started it.
    const startAt = (a, depth = 0) => {
      const ag = agents.get(a);
      const parent = ag && ag.toolUseId ? rawTools.get(ag.toolUseId) : null;
      if (parent && depth < 8)
        return (parent.a || 'main') === 'main' ? parent.t : startAt(parent.a, depth + 1);
      return firstAt.get(a) ?? 0;
    };
    const attCache = new Map();
    const attOfAgent = (a) => {
      if (!attCache.has(a)) attCache.set(a, attributeAt(startAt(a)));
      return attCache.get(a);
    };
    const attOf = (x) => ((x.a || 'main') === 'main' ? attributeAt(x.t) : attOfAgent(x.a));

    const rows = [];
    const byId = new Map();
    for (const r of rec.rows) {
      if (seenRequests.has(r.r)) continue;
      seenRequests.add(r.r);
      const row = {
        ...r,
        a: r.a || 'main',
        cost: costOf(r),
        att: attOf(r),
        agentType: typeOf(r.a || 'main'),
        repoId: rec.repoId,
        sessionId: rec.sessionId,
        k: 0,
      };
      rows.push(row);
      byId.set(row.r, row);
      requests.set(row.r, row);
    }
    const tools = [];
    for (const t of rec.tools || []) {
      if (seenTools.has(t.id)) continue;
      seenTools.add(t.id);
      const req = byId.get(t.q) || null;
      if (req) req.k += 1;
      tools.push({
        ...t,
        a: t.a || 'main',
        att: req ? req.att : attOf(t),
        agentType: typeOf(t.a || 'main'),
        repoId: rec.repoId,
        sessionId: rec.sessionId,
        req,
      });
    }
    const prompts = (rec.prompts || []).map((p) => ({
      ...p,
      att: attributeAt(p.t),
      repoId: rec.repoId,
      sessionId: rec.sessionId,
    }));
    out.push({
      sessionId: rec.sessionId,
      repoId: rec.repoId,
      first: rec.first ?? null,
      last: rec.last ?? null,
      rows,
      tools,
      prompts,
      compactions: rec.compactions || [],
      srcs: rec.srcs || [],
      agents,
      branches: rec.branches || [],
      rec,
      missing: rec.missing === true,
    });
  }
  return {
    repos: byRepo,
    attributors,
    sessions: out,
    sessionById: new Map(out.map((s) => [s.sessionId, s])),
    requests,
  };
}

// ---------- selecting and grouping ----------

// A filters object with only the known keys that carry a non-empty string.
export function cleanFilters(f) {
  const out = {};
  for (const k of FILTER_KEYS) if (f && typeof f[k] === 'string' && f[k]) out[k] = f[k];
  return out;
}

// The first thing wrong with a filter set (what the API answers 400 for), or null.
export function filterError(f) {
  if (f.task && !f.repo) return 'task needs repo: task slugs are unique only within a project';
  if (f.step && !f.task) return 'step needs task';
  if (f.session && f.task !== NO_TASK) return 'session needs task=none';
  return null;
}

const taskMatches = (att, task) => (task === NO_TASK ? !att : Boolean(att) && att.slug === task);
const stepMatches = (att, step) =>
  Boolean(att) && (step === NO_STEP ? !att.step : att.step === step);

// One request or tool call against the filters (`tool` and `target` only apply to tool calls).
function passes(x, f) {
  if (f.repo && x.repoId !== f.repo) return false;
  if (f.task && !taskMatches(x.att, f.task)) return false;
  if (f.step && !stepMatches(x.att, f.step)) return false;
  if (f.agent && x.agentType !== f.agent) return false;
  if (f.session && x.sessionId !== f.session) return false;
  return true;
}

// The requests and tool calls in the range that match the filters. `toolMode` (a tool or target grouping or filter) means the
// unit is a tool call; a tool call is in the range at the moment of the request that made it. `from` and `until` replace the
// range's own bounds (the start of the range, `now`): the "vs previous" window uses them.
export function selectFacts(
  prep,
  { range = '7d', now = Date.now(), filters = {}, from, until } = {},
) {
  const f = cleanFilters(filters);
  const since = from ?? rangeStart(range, now);
  const end = until ?? now;
  const inRange = (t) => t >= since && t <= end;
  const rows = [];
  const tools = [];
  for (const s of prep.sessions) {
    if (f.repo && s.repoId !== f.repo) continue;
    for (const r of s.rows) if (inRange(r.t) && passes(r, f) && !f.tool && !f.target) rows.push(r);
    for (const t of s.tools) {
      if (!inRange(t.req ? t.req.t : t.t) || !passes(t, f)) continue;
      if (f.tool && t.n !== f.tool) continue;
      if (f.target && t.g !== f.target) continue;
      tools.push(t);
    }
  }
  return { rows, tools, filters: f };
}

const newAcc = () => ({
  totals: newTotals(),
  toolCalls: 0,
  reqs: new Set(),
  unknown: new Set(),
  runs: new Set(),
  errors: 0,
  stops: { guardrail: 0, unanswered: 0, declined: 0, interrupted: 0 },
  est: 0,
  description: '',
  tool: null,
});

function addRequest(acc, r) {
  addRow(acc.totals, r, r.cost);
  acc.reqs.add(r.r);
  if (r.cost === null) acc.unknown.add(r.r);
  acc.toolCalls += r.k;
}

// A failed tool call (`e` holds why: tool-stops.mjs): an error, or a stop of one of the other kinds, counted apart.
function countFailure(acc, t) {
  if (!t.e) return;
  if (Object.hasOwn(acc.stops, t.e)) acc.stops[t.e] += 1;
  else acc.errors += 1;
}

function addToolCall(acc, t) {
  acc.toolCalls += 1;
  countFailure(acc, t);
  acc.est += t.z || 0;
  const r = t.req;
  if (!r) return;
  addRow(acc.totals, r, r.cost, 1 / r.k);
  acc.reqs.add(r.r);
  if (r.cost === null) acc.unknown.add(r.r);
}

const TOKEN_KEYS = ['input', 'output', 'cacheRead', 'cacheWrite5m', 'cacheWrite1h'];
function finishTotals(acc) {
  const t = { ...acc.totals };
  for (const k of TOKEN_KEYS) t[k] = Math.round(t[k]);
  if (t.thinking !== null) t.thinking = Math.round(t.thinking);
  t.requests = acc.reqs.size;
  t.unknownPriceRequests = acc.unknown.size;
  return t;
}

// The group a fact falls in: { key, label, context?, repoId?, slug?, sessionId? }.
function groupOf(group, x, prep) {
  const repo = prep.repos.get(x.repoId);
  switch (group) {
    case 'project':
      return { key: x.repoId, label: repo ? repo.name : x.repoId, repoId: x.repoId };
    case 'task':
      return x.att
        ? {
            key: `${x.repoId}/${x.att.slug}`,
            label: x.att.title,
            context: repo && repo.name,
            repoId: x.repoId,
            slug: x.att.slug,
          }
        : {
            key: `${x.repoId}/${NO_TASK}`,
            label: 'No task',
            context: repo && repo.name,
            repoId: x.repoId,
          };
    case 'step': {
      const key = x.att ? x.att.step || NO_STEP : 'No task';
      return { key, label: key };
    }
    case 'agent':
      return { key: x.agentType, label: x.agentType };
    case 'tool':
      return { key: x.n, label: x.n };
    case 'target': {
      const key = x.g ?? '';
      return { key, label: key || '(no target)', context: x.n };
    }
    default:
      return {
        key: x.sessionId,
        label: x.sessionId.slice(0, 8),
        repoId: x.repoId,
        sessionId: x.sessionId,
      };
  }
}

// What a click on a row does: group more finely, with this row as a filter. Null when there is nowhere further to go.
function drillOf(group, g, filters) {
  switch (group) {
    case 'project':
      return { group: 'task', filter: { repo: g.repoId } };
    case 'task':
      return g.slug
        ? { group: 'step', filter: { repo: g.repoId, task: g.slug } }
        : { group: 'session', filter: { repo: g.repoId, task: NO_TASK } };
    case 'step':
      return filters.repo && filters.task && g.key !== 'No task'
        ? { group: 'tool', filter: { repo: filters.repo, task: filters.task, step: g.key } }
        : null;
    case 'agent':
      return { group: 'tool', filter: { agent: g.key } };
    case 'tool':
      return { group: 'target', filter: { tool: g.key } };
    default:
      return null;
  }
}

function openOf(group, g) {
  if (group === 'task' && g.slug) return { kind: 'task', repoId: g.repoId, slug: g.slug };
  if (group === 'session') return { kind: 'session', repoId: g.repoId, sessionId: g.sessionId };
  return null;
}

const costOrder = (a, b) => {
  const ca = a.totals.costUsd;
  const cb = b.totals.costUsd;
  if (ca === null && cb !== null) return 1;
  if (cb === null && ca !== null) return -1;
  if (ca !== cb) return cb - ca;
  return totalTokens(b.totals) - totalTokens(a.totals);
};

// The window just before the range, of the same elapsed span: the range's start and `now`, each moved back by the range's
// length in calendar days (Today at 10am -> yesterday 00:00-10:00). null for `all`.
export function previousWindow(range, now) {
  if (!DAYS[range]) return null;
  const back = (t) => {
    const d = new Date(t);
    d.setDate(d.getDate() - DAYS[range]);
    return d.getTime();
  };
  return { from: back(rangeStart(range, now)), until: back(now) };
}

// explore(prep, { range, group, filters, now }) -> { range, group, filters, totals, previous, trend, rows }.
//   rows    one per group, most expensive first: { key, label, context?, repoId?, slug?, sessionId?, totals, toolCalls,
//           requests, runs? (agent), errors?, stops? ({ guardrail, unanswered, declined, interrupted }: failed calls that
//           aren't errors) and estResultTokens? (tool, target), drill, open }
//   previous the totals of the window just before the range (previousWindow), over the same filters and unit; null for `all`
//   trend   [{ date, ...totals }] for every day of the range (for `all`, from the first day with usage)
// Grouping by tool or target (or filtering by either) counts tool calls: a request that made k calls gives each 1/k of its
// tokens and cost. Everything else counts requests. `totals` is over the same facts as the rows, so nothing is counted twice.
export function explore(
  prep,
  { range = '7d', group = 'task', filters = {}, now = Date.now() } = {},
) {
  const r = RANGES.includes(range) ? range : '7d';
  const g = GROUPS.includes(group) ? group : 'task';
  const { rows, tools, filters: f } = selectFacts(prep, { range: r, now, filters });
  const toolMode = g === 'tool' || g === 'target' || Boolean(f.tool || f.target);
  const facts = toolMode ? tools : rows;
  const add = toolMode ? addToolCall : addRequest;
  const timeOf = (x) => (toolMode && x.req ? x.req.t : x.t);

  const all = newAcc();
  const groups = new Map();
  const days = new Map();
  for (const x of facts) {
    add(all, x);
    const info = groupOf(g, x, prep);
    let slot = groups.get(info.key);
    if (!slot) groups.set(info.key, (slot = { info, acc: newAcc() }));
    add(slot.acc, x);
    if (g === 'agent') {
      slot.acc.runs.add(x.a === 'main' ? `session:${x.sessionId}` : x.a);
      if (!slot.acc.description && x.a !== 'main') {
        const s = prep.sessionById.get(x.sessionId);
        const ag = s && s.agents.get(x.a);
        if (ag && ag.description) slot.acc.description = ag.description;
      }
    }
    if (g === 'target' && !slot.acc.tool) slot.acc.tool = x.n;
    const day = dateKey(timeOf(x));
    if (!days.has(day)) days.set(day, newAcc());
    add(days.get(day), x);
  }
  // Step rows count requests, so their failed tool calls are counted here, from the tool calls of the same selection.
  if (g === 'step' && !toolMode)
    for (const t of tools) {
      if (!t.e) continue;
      const slot = groups.get(groupOf(g, t, prep).key);
      if (slot) countFailure(slot.acc, t);
    }

  const out = [...groups.values()].map(({ info, acc }) => {
    const totals = finishTotals(acc);
    const row = {
      key: info.key,
      label: info.label,
      ...(g === 'agent' && acc.description ? { context: acc.description } : {}),
      ...(g !== 'agent' && info.context ? { context: info.context } : {}),
      ...(info.repoId ? { repoId: info.repoId } : {}),
      ...(info.slug ? { slug: info.slug } : {}),
      ...(info.sessionId ? { sessionId: info.sessionId } : {}),
      totals,
      toolCalls: acc.toolCalls,
      requests: totals.requests,
      ...(g === 'agent' ? { runs: acc.runs.size } : {}),
      ...(g === 'tool' || g === 'target'
        ? { errors: acc.errors, stops: { ...acc.stops }, estResultTokens: acc.est }
        : {}),
      ...(g === 'step' ? { errors: acc.errors, stops: { ...acc.stops } } : {}),
      drill: drillOf(g, info, f),
      open: openOf(g, info),
    };
    return row;
  });
  out.sort(costOrder);

  const trend = [];
  const first = r === 'all' ? [...days.keys()].sort()[0] : null;
  if (r === 'all') {
    if (first) pushDays(trend, days, new Date(`${first}T12:00:00`).getTime(), now);
  } else pushDays(trend, days, rangeStart(r, now), now);

  let previous = null;
  const win = previousWindow(r, now);
  if (win) {
    const before = selectFacts(prep, { range: r, now, filters: f, ...win });
    const acc = newAcc();
    for (const x of toolMode ? before.tools : before.rows) add(acc, x);
    previous = finishTotals(acc);
  }

  return { range: r, group: g, filters: f, totals: finishTotals(all), previous, trend, rows: out };
}

// Every day from `from`'s to `to`'s, compared by date: `from` may be a day's noon (the all range starts there to step clear
// of DST changes), and before noon today would otherwise be left out.
function pushDays(trend, days, from, to) {
  const last = dateKey(to);
  for (let t = from; dateKey(t) <= last;) {
    const key = dateKey(t);
    const acc = days.get(key);
    trend.push({ date: key, ...(acc ? finishTotals(acc) : newTotals()) });
    const d = new Date(t);
    d.setDate(d.getDate() + 1);
    t = d.getTime();
  }
}

// ---------- the task and session pages ----------

// A step's rank in the task's own order (its manifest's steps, custom ones included). A retired step id (explore, test,
// review) ranks as the step that took it over; an id the task doesn't have ranks after its steps.
const stepRank = (s, order = STEP_IDS) => {
  if (s === NO_STEP) return 1e6;
  const id = Object.prototype.hasOwnProperty.call(RETIRED_STEPS, s) ? RETIRED_STEPS[s] : s;
  return order.includes(id) ? order.indexOf(id) : 1000;
};

// The name to show for a step id: the task's own name for it (a custom step), else the built-in step's name, else the id.
const stepName = (task, id) => {
  const own = task && task.stepNames && task.stepNames[id];
  if (own) return own;
  const mapped = Object.prototype.hasOwnProperty.call(RETIRED_STEPS, id) ? RETIRED_STEPS[id] : id;
  const def = STEPS.find((d) => d.id === mapped);
  return def ? def.name : id;
};

// The GET /api/usage/task body (without `indexing`): the task's header, its totals over all time, the three
// tables and the step sections. null when the repo has no such task.
export function taskSummary(prep, repoId, slug, { chatIdOf } = {}) {
  const repo = prep.repos.get(repoId);
  const task = repo && repo.tasks.find((t) => t.slug === slug);
  if (!task) return null;
  const filters = { repo: repoId, task: slug };
  const table = (group) => explore(prep, { range: 'all', group, filters });
  const steps = table('step');
  return {
    task: {
      slug,
      title: task.title,
      type: task.type,
      status: task.abandoned ? 'abandoned' : task.complete ? 'done' : 'open',
      chatId: (chatIdOf && chatIdOf(repoId, slug)) || null,
    },
    totals: steps.totals,
    byStep: steps.rows.map((r) => ({ ...r, label: stepName(task, r.key) })),
    byAgent: table('agent').rows,
    byTool: table('tool').rows,
    steps: steps.rows
      .map((r) => ({
        step: r.key,
        name: stepName(task, r.key),
        totals: r.totals,
        entryCount: r.requests + r.toolCalls,
        errors: r.errors,
        stops: r.stops,
      }))
      .sort((a, b) => stepRank(a.step, task.stepOrder) - stepRank(b.step, task.stepOrder)),
  };
}

// The GET /api/usage/session body (without `indexing`), or null for an unknown session of the repo.
export function sessionSummary(prep, repoId, sessionId) {
  const s = prep.sessionById.get(sessionId);
  if (!s || s.repoId !== repoId) return null;
  const filters = { repo: repoId, session: sessionId };
  const table = (group) => explore(prep, { range: 'all', group, filters });
  const agent = table('agent');
  return {
    session: {
      sessionId,
      repoId,
      project: prep.repos.get(repoId).name,
      first: s.first,
      last: s.last,
    },
    totals: agent.totals,
    byAgent: agent.rows,
    byTool: table('tool').rows,
  };
}

// ---------- CSV ----------

const csvCell = (v) => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s) && Number.isNaN(Number(s))) s = `'${s}`; // a spreadsheet must not read a name as a formula
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

const stopTotal = (stops) => Object.values(stops || {}).reduce((n, v) => n + (Number(v) || 0), 0);

// The CSV of one view: exactly its rows and columns (the grouping, the range, the filters). `report` is explore()'s result.
export function csvOf(report) {
  const g = report.group;
  const extra =
    g === 'agent'
      ? ['runs']
      : g === 'tool' || g === 'target'
        ? ['errors', 'est_result_tokens', 'stops']
        : [];
  const lines = [
    [
      g,
      'context',
      'input',
      'output',
      'thinking',
      'cache_read',
      'cache_write_5m',
      'cache_write_1h',
      'cost_usd',
      'tool_calls',
      'requests',
      ...extra,
    ].join(','),
  ];
  for (const r of report.rows) {
    const t = r.totals;
    lines.push(
      [
        r.label,
        r.context ?? '',
        t.input,
        t.output,
        t.thinking ?? '',
        t.cacheRead,
        t.cacheWrite5m,
        t.cacheWrite1h,
        t.costUsd === null ? '' : t.costUsd.toFixed(6),
        r.toolCalls,
        r.requests,
        ...(g === 'agent'
          ? [r.runs]
          : g === 'tool' || g === 'target'
            ? [r.errors, r.estResultTokens, stopTotal(r.stops)]
            : []),
      ]
        .map(csvCell)
        .join(','),
    );
  }
  return lines.join('\n') + '\n';
}
