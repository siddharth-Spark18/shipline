// A task's, a session's or a subagent run's transcript for the usage pages, read from Claude's own session files when
// requested (the index never keeps message text). Entries: user, text, thinking, tool_use, tool_result, request (the token
// badge of one request), subagent (a collapsed block placed at the Agent call that started the run; it carries its session's id,
// which the subagent route needs, as a task's section can span several sessions) and note.
// A task's transcript covers only the turns attributed to that task: every entry gets its task and step from the same
// attribute() the token numbers use, so numbers and transcript always agree. Node 20+, no dependencies.
import { existsSync } from 'node:fs';
import { capText } from '../chat-log.mjs';
import { toolResultText } from '../stream.mjs';
import { stopKindOf } from '../tool-stops.mjs';
import { fileLines, summarize } from '../transcript.mjs';
import { sourcesOf } from './index.mjs';
import { NO_STEP, newTotals } from './report.mjs';
import { branchAt } from './attribute.mjs';

export const SECTION_CAP = 2000;
export const NO_FILE_NOTE = "This session's file is no longer on disk.";
export const OTHER_THINGS_NOTE = 'This session also worked on other things';

const tsOf = (v) => {
  const n = typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(n) ? n : null;
};

// The characters of a tool result's text blocks (what the index counts, divided by 4, as `z`).
function resultChars(content) {
  if (typeof content === 'string') return content.length;
  if (!Array.isArray(content)) return 0;
  let n = 0;
  for (const b of content)
    if (b && b.type === 'text' && typeof b.text === 'string') n += b.text.length;
  return n;
}

const textOf = (content) =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content
          .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
          .map((b) => b.text)
          .join('\n')
      : '';

// The totals and tool-call count of an agent run and the runs nested in it.
function agentBlockTotals(session, agentId) {
  const ids = new Set([agentId]);
  const toolAgent = new Map(session.tools.map((t) => [t.id, t.a]));
  for (let grew = true; grew;) {
    grew = false;
    for (const ag of session.agents.values()) {
      if (ids.has(ag.id) || !ag.toolUseId) continue;
      if (ids.has(toolAgent.get(ag.toolUseId))) {
        ids.add(ag.id);
        grew = true;
      }
    }
  }
  const t = newTotals();
  for (const r of session.rows) {
    if (!ids.has(r.a)) continue;
    t.input += r.i;
    t.output += r.o;
    if (r.th !== null && r.th !== undefined) t.thinking = (t.thinking || 0) + r.th;
    t.cacheRead += r.cr;
    t.cacheWrite5m += r.c5;
    t.cacheWrite1h += r.c1;
    t.requests += 1;
    if (r.cost === null) t.unknownPriceRequests += 1;
    else t.costUsd = (t.costUsd || 0) + r.cost;
  }
  return { totals: t, toolCalls: session.tools.filter((x) => ids.has(x.a)).length };
}

// One session's files, read into entries. `want(att)` says whether a main-file entry is in the section (null: all of it);
// `agentId` is the subagent run being read (null for the session's own files).
function readSessionEntries(prep, session, { agentId = null, want = null }) {
  const { requests } = prep;
  const attribute = prep.attributors.get(session.repoId);
  const out = [];
  let other = false;
  const badged = new Set();
  const placed = new Set();
  const byTool = new Map(); // Agent tool call id -> the runs it started
  for (const ag of session.agents.values()) {
    if (!ag.toolUseId) continue;
    if (!byTool.has(ag.toolUseId)) byTool.set(ag.toolUseId, []);
    byTool.get(ag.toolUseId).push(ag);
  }
  const files = sourcesOf(session.rec).filter((s) =>
    agentId === null ? !s.agent : s.agent && s.agent.id === agentId,
  );
  if (!files.length || !files.some((f) => existsSync(f.file))) {
    out.push({ type: 'note', text: NO_FILE_NOTE });
    return { entries: out, other, placed };
  }
  let lastTs = null;
  for (const f of files) {
    if (!existsSync(f.file)) continue;
    for (const line of fileLines(f.file)) {
      if (!line.trim()) continue;
      let obj;
      try {
        obj = JSON.parse(line);
      } catch {
        continue;
      }
      if (!obj || typeof obj !== 'object') continue;
      const ts = tsOf(obj.timestamp) ?? lastTs;
      if (ts !== null) lastTs = ts;
      if (agentId === null && obj.isSidechain === true) continue; // a subagent's line: it has its own file
      const msg = obj.message && typeof obj.message === 'object' ? obj.message : null;
      if (!msg || obj.isMeta === true) continue;
      const entries = [];
      let row = null;
      if (obj.type === 'assistant' && Array.isArray(msg.content)) {
        const id =
          typeof obj.requestId === 'string' && obj.requestId
            ? obj.requestId
            : typeof msg.id === 'string'
              ? msg.id
              : null;
        row = id ? requests.get(id) || null : null;
        if (row && !badged.has(id) && row.a === (agentId ?? 'main')) {
          badged.add(id);
          entries.push({
            type: 'request',
            requestId: id,
            model: row.m,
            input: row.i,
            output: row.o,
            cacheRead: row.cr,
            cacheWrite: row.c5 + row.c1,
            costUsd: row.cost,
          });
        }
        for (const b of msg.content) {
          if (!b) continue;
          if (b.type === 'text' && typeof b.text === 'string' && b.text.trim())
            entries.push({ type: 'text', text: capText(b.text) });
          else if (b.type === 'thinking') {
            const text = typeof b.thinking === 'string' && b.thinking.trim() ? b.thinking : null;
            entries.push({
              type: 'thinking',
              text: text === null ? null : capText(text),
              tokens: text !== null ? Math.ceil(text.length / 4) : row && row.th ? row.th : 0,
            });
          } else if (b.type === 'tool_use') {
            entries.push({
              type: 'tool_use',
              id: b.id,
              name: b.name,
              input: summarize(b.name, b.input),
            });
            for (const ag of byTool.get(b.id) || []) {
              placed.add(ag.id);
              const sum = agentBlockTotals(session, ag.id);
              entries.push({
                type: 'subagent',
                sessionId: session.sessionId,
                agentId: ag.id,
                agentType: ag.type,
                description: ag.description,
                totals: sum.totals,
                toolCalls: sum.toolCalls,
              });
            }
          }
        }
      } else if (obj.type === 'user') {
        if (obj.isCompactSummary === true) {
          entries.push({ type: 'note', text: 'The conversation was compacted here' });
        } else {
          if (Array.isArray(msg.content))
            for (const b of msg.content)
              if (b && b.type === 'tool_result')
                entries.push({
                  type: 'tool_result',
                  toolUseId: b.tool_use_id,
                  text: capText(toolResultText(b)),
                  isError: b.is_error === true,
                  // Why a failed call failed: 'error', or a stop (guardrail, unanswered, declined, interrupted).
                  ...(b.is_error === true ? { kind: stopKindOf(toolResultText(b)) } : {}),
                  estTokens: Math.ceil(resultChars(b.content) / 4),
                });
          const text = textOf(msg.content).trim();
          if (text) entries.push({ type: 'user', text: capText(text) });
        }
      }
      if (!entries.length) continue;
      if (want && agentId === null) {
        const att =
          row && row.a === 'main'
            ? row.att
            : ts === null
              ? null
              : attribute(session.sessionId, ts, branchAt(session.branches, ts));
        if (!want(att)) {
          other = true;
          continue;
        }
      }
      out.push(...entries);
    }
  }
  return { entries: out, other, placed };
}

// Runs with no Agent call to sit under (no meta, or its call isn't in this session): they go at the end of their section.
function orphanBlocks(session, placed, wantAgent) {
  const toolAgent = new Map(session.tools.map((t) => [t.id, t.a]));
  const out = [];
  for (const ag of session.agents.values()) {
    if (placed.has(ag.id)) continue;
    const parentAgent = ag.toolUseId ? toolAgent.get(ag.toolUseId) : undefined;
    if (parentAgent !== undefined && parentAgent !== 'main') continue; // placed inside its parent run
    if (wantAgent && !wantAgent(ag.id)) continue;
    const sum = agentBlockTotals(session, ag.id);
    if (!sum.totals.requests && !sum.toolCalls) continue;
    out.push({
      type: 'subagent',
      sessionId: session.sessionId,
      agentId: ag.id,
      agentType: ag.type,
      description: ag.description,
      totals: sum.totals,
      toolCalls: sum.toolCalls,
    });
  }
  return out;
}

const capEntries = (entries) => {
  if (entries.length <= SECTION_CAP) return { entries, truncated: 0 };
  const truncated = entries.length - SECTION_CAP;
  return {
    entries: [
      ...entries.slice(0, SECTION_CAP),
      { type: 'note', text: `${truncated} more entries not shown.` },
    ],
    truncated,
  };
};

// One step's section of a task's transcript ('—' is the section of requests with no step). { entries, truncated }.
export function taskStepEntries(prep, repoId, slug, step) {
  const all = [];
  const sessions = prep.sessions.filter(
    (s) =>
      s.repoId === repoId &&
      (s.rows.some((r) => r.att && r.att.slug === slug) ||
        s.tools.some((t) => t.att && t.att.slug === slug)),
  );
  const inSection = (att) =>
    Boolean(att) && att.slug === slug && (step === NO_STEP ? !att.step : att.step === step);
  for (const s of sessions) {
    const { entries, other, placed } = readSessionEntries(prep, s, { want: inSection });
    const attOfAgent = (id) => {
      const x = s.rows.find((r) => r.a === id) || s.tools.find((t) => t.a === id);
      return x ? x.att : null;
    };
    const orphans = orphanBlocks(s, placed, (id) => inSection(attOfAgent(id)));
    const mine = [...entries, ...orphans];
    if (!mine.length) continue;
    all.push(...(other ? [{ type: 'note', text: OTHER_THINGS_NOTE }] : []), ...mine);
  }
  return capEntries(all);
}

// A whole session as one section.
export function sessionEntries(prep, repoId, sessionId) {
  const s = prep.sessionById.get(sessionId);
  if (!s || s.repoId !== repoId) return null;
  const { entries, placed } = readSessionEntries(prep, s, {});
  return capEntries([...entries, ...orphanBlocks(s, placed, null)]);
}

// One subagent run's own entries (runs nested in it appear as blocks to open). null for an unknown run.
export function subagentEntries(prep, repoId, sessionId, agentId) {
  const s = prep.sessionById.get(sessionId);
  if (!s || s.repoId !== repoId || !s.agents.has(agentId)) return null;
  return capEntries(readSessionEntries(prep, s, { agentId }).entries);
}
