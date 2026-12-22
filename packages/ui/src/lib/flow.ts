import type { CustomStep, ModelChoice, ModelKey, StepMode, StepsModel } from '@/lib/types';

/**
 * The flow's rules for the Steps tab (inline errors only: the server's `validateFlow` is the authority), and the edits the
 * tab makes to rules.md: a custom step's guidance is its `## <Name>` section.
 */

export const BUILTIN_STEPS = [
  { id: 'understand', name: 'Understand' },
  { id: 'plan', name: 'Plan' },
  { id: 'build', name: 'Build' },
  { id: 'verify', name: 'Verify' },
  { id: 'pr', name: 'Commit & PR' },
  { id: 'followup', name: 'PR follow-up' },
] as const;

/** The built-in steps a custom step can follow (the gaps before Commit & PR). */
export const GAPS = ['understand', 'plan', 'build', 'verify'] as const;
export type Gap = (typeof GAPS)[number];

export const STEP_MODES: StepMode[] = ['run', 'ask', 'off'];

export const RESERVED_IDS = [
  'understand',
  'plan',
  'build',
  'verify',
  'pr',
  'followup',
  'explore',
  'test',
  'review',
  'plan_review',
  'security_review',
  'qa',
  'reviewer',
  'research',
  'debug',
  'docs',
  'wireframes',
];

/** The agent roles of `steps.agents`, and the model keys of `steps.models`. */
export const AGENT_ROLES = [
  'plan',
  'build',
  'qa',
  'reviewer',
  'plan_review',
  'security_review',
  'research',
  'debug',
  'docs',
  'wireframes',
] as const;
export const MODEL_KEYS: ModelKey[] = [
  'plan',
  'research',
  'debug',
  'wireframes',
  'plan_review',
  'qa_write',
  'build',
  'docs',
  'qa_run',
  'reviewer',
  'security_review',
];
/** The agent role each model key belongs to (QA has two keys). */
export const MODEL_ROLES: Record<ModelKey, (typeof AGENT_ROLES)[number]> = {
  plan: 'plan',
  research: 'research',
  debug: 'debug',
  wireframes: 'wireframes',
  plan_review: 'plan_review',
  qa_write: 'qa',
  build: 'build',
  docs: 'docs',
  qa_run: 'qa',
  reviewer: 'reviewer',
  security_review: 'security_review',
};
export const MODEL_CHOICES: { value: ModelChoice; label: string }[] = [
  { value: 'opus', label: 'Opus' },
  { value: 'sonnet', label: 'Sonnet' },
  { value: 'haiku', label: 'Haiku' },
  { value: 'chat', label: 'Same as chat' },
];

export const NEW_STEP_NAME = 'New step';
const TEMP_PREFIX = 'tmp-';
const ID_RE = /^[a-z0-9-]{2,32}$/;

const norm = (t: string) =>
  t
    .trim()
    .replace(/\s*:+\s*$/, '')
    .trim()
    .toLowerCase();

/** A step that has not been saved yet: it still has a temporary id. */
export const isTempId = (id: string) => id.startsWith(TEMP_PREFIX);

let counter = 0;
/** A fresh unsaved custom step in the gap after `after`. */
export function newCustomStep(after: Gap): CustomStep {
  counter += 1;
  return {
    id: `${TEMP_PREFIX}${Date.now().toString(36)}${counter}`,
    name: NEW_STEP_NAME,
    after,
    mode: 'run',
    agent: null,
    model: null,
  };
}

/** The slug of a name: "Design review" -> `design-review` (2 to 32 characters, [a-z0-9-]). */
export function slugOf(name: string): string {
  let s = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28)
    .replace(/-+$/g, '');
  if (s.length < 2) s = `step${s ? `-${s}` : ''}`;
  return s;
}

/**
 * Gives every unsaved custom step its id, made once from its name ("Design review" -> `design-review`, then `-2`, `-3`
 * when taken or reserved), and renames its key in `skills`. Steps that already have a saved id keep it.
 */
export function finalizeIds(steps: StepsModel | null | undefined): StepsModel | null | undefined {
  const custom = steps?.custom;
  if (!steps || !custom || !custom.some((c) => isTempId(c.id))) return steps;
  const taken = new Set([
    ...RESERVED_IDS,
    ...custom.filter((c) => !isTempId(c.id)).map((c) => c.id),
  ]);
  const rename = new Map<string, string>();
  const next = custom.map((c) => {
    if (!isTempId(c.id)) return c;
    const base = slugOf(c.name);
    let id = base;
    for (let n = 2; taken.has(id); n++) id = `${base.slice(0, 28)}-${n}`;
    taken.add(id);
    rename.set(c.id, id);
    return { ...c, id };
  });
  let skills = steps.skills;
  if (skills) {
    skills = Object.fromEntries(Object.entries(skills).map(([k, v]) => [rename.get(k) ?? k, v]));
  }
  return { ...steps, custom: next, ...(skills ? { skills } : {}) };
}

// ---------- validation ----------

export interface FlowErrors {
  /** Errors of one custom step, by its (possibly temporary) id. */
  byStep: Record<string, string[]>;
  /** Errors that belong to no single step. */
  general: string[];
}

interface Heading {
  line: number;
  level: number;
  title: string;
}

/** Markdown headings outside fenced code blocks. */
function headingsOf(lines: string[]): Heading[] {
  const out: Heading[] = [];
  let fence: string | null = null;
  lines.forEach((l, i) => {
    const f = /^ {0,3}(`{3,}|~{3,})/.exec(l);
    if (f) {
      if (!fence) fence = f[1][0];
      else if (f[1][0] === fence) fence = null;
      return;
    }
    if (fence) return;
    const m = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/.exec(l);
    if (m) out.push({ line: i, level: m[1].length, title: m[2] });
  });
  return out;
}

const splitLines = (t: string) => t.split(/\r?\n/);
const eolOf = (t: string) => (t.includes('\r\n') ? '\r\n' : '\n');

/** The names of the headings in rules.md that a custom step may not take: the title and every `###` or deeper heading. */
function blockedHeadings(rules: string): Set<string> {
  const out = new Set<string>();
  for (const h of headingsOf(splitLines(rules))) if (h.level !== 2) out.add(norm(h.title));
  return out;
}

/** Checks the custom steps like the server does (names, `after`, mode, ids), plus the UI-only "name the step first". */
export function validateSteps(steps: StepsModel | null | undefined, rules: string): FlowErrors {
  const out: FlowErrors = { byStep: {}, general: [] };
  const custom = steps?.custom ?? [];
  const taken = new Map<string, string>();
  for (const b of BUILTIN_STEPS) taken.set(norm(b.name), b.name);
  taken.set('shipline rules', 'the rules title');
  const blocked = blockedHeadings(rules);
  const ids = new Set<string>();
  for (const c of custom) {
    const errs: string[] = [];
    const name = (c.name ?? '').trim();
    if (!name) errs.push('Give the step a name.');
    else if (name === NEW_STEP_NAME) errs.push('Name the step first.');
    else if (name.length > 40) errs.push('The name can be 40 characters at most.');
    else {
      const key = norm(name);
      if (taken.has(key)) errs.push(`"${name}" is already a step name; pick another name.`);
      else if (blocked.has(key))
        errs.push(
          `"${name}" is a heading in the rules that is not a step section; pick another name.`,
        );
      else taken.set(key, name);
    }
    if (c.model && !c.agent) errs.push('A model can only be set together with an agent.');
    if (!isTempId(c.id)) {
      if (!ID_RE.test(c.id) || RESERVED_IDS.includes(c.id))
        errs.push(`The id "${c.id}" is not allowed.`);
      else if (ids.has(c.id)) errs.push(`The id "${c.id}" is used twice.`);
      ids.add(c.id);
    }
    if (errs.length) out.byStep[c.id] = errs;
  }
  return out;
}

export const hasFlowErrors = (e: FlowErrors) =>
  e.general.length > 0 || Object.keys(e.byStep).length > 0;

// ---------- rules.md: a custom step's `## <Name>` section ----------

/** The line range of the level-2 section named `name`: its heading line, and the line the section ends before. */
function sectionRange(lines: string[], name: string): { start: number; end: number } | null {
  const heads = headingsOf(lines);
  const want = norm(name);
  const idx = heads.findIndex((h) => h.level === 2 && norm(h.title) === want);
  if (idx < 0) return null;
  const next = heads.slice(idx + 1).find((h) => h.level <= 2);
  return { start: heads[idx].line, end: next ? next.line : lines.length };
}

/** The text under `## <name>`, trimmed; '' when there is no such section. */
export function sectionText(rules: string, name: string): string {
  const lines = splitLines(rules);
  const r = sectionRange(lines, name);
  return r
    ? lines
        .slice(r.start + 1, r.end)
        .join('\n')
        .trim()
    : '';
}

export const hasSection = (rules: string, name: string) =>
  sectionRange(splitLines(rules), name) !== null;

/** Writes `body` under `## <name>`, adding the section at the end when it is missing; an empty body leaves the heading only. */
export function setSection(rules: string, name: string, body: string): string {
  const eol = eolOf(rules);
  const lines = splitLines(rules);
  const text = body.replace(/\s+$/, '');
  const r = sectionRange(lines, name);
  if (!r) {
    const head = rules.replace(/\s+$/, '');
    return `${head}${head ? `${eol}${eol}` : ''}## ${name.trim()}${eol}${text ? `${eol}${text.split('\n').join(eol)}` : ''}${eol}`;
  }
  const block = text ? ['', ...text.split('\n'), ''] : [''];
  return [...lines.slice(0, r.start + 1), ...block, ...lines.slice(r.end)].join(eol);
}

/** Renames the `## <from>` section to `## <to>`; unchanged when there is no such section. */
export function renameSection(rules: string, from: string, to: string): string {
  const lines = splitLines(rules);
  const r = sectionRange(lines, from);
  if (!r || norm(from) === norm(to)) return rules;
  lines[r.start] = `## ${to.trim()}`;
  return lines.join(eolOf(rules));
}

/** Removes the `## <name>` section with its text and one blank line before it. */
export function removeSection(rules: string, name: string): string {
  const lines = splitLines(rules);
  const r = sectionRange(lines, name);
  if (!r) return rules;
  let start = r.start;
  if (start > 0 && lines[start - 1].trim() === '') start -= 1;
  const kept = [...lines.slice(0, start), ...lines.slice(r.end)];
  return kept.join(eolOf(rules));
}

/** Whether the custom steps' guidance differs between two versions of rules.md (the saved one and the draft). */
export function guidanceChanged(
  saved: string,
  draft: string,
  savedSteps: StepsModel | null | undefined,
  draftSteps: StepsModel | null | undefined,
): boolean {
  if (saved === draft) return false;
  const names = new Set<string>();
  for (const c of [...(savedSteps?.custom ?? []), ...(draftSteps?.custom ?? [])]) names.add(c.name);
  for (const n of names) {
    if (
      hasSection(saved, n) !== hasSection(draft, n) ||
      sectionText(saved, n) !== sectionText(draft, n)
    )
      return true;
  }
  return false;
}

// ---------- reading the model ----------

export const modeOf = (v: unknown, fallback: StepMode): StepMode =>
  v === 'run' || v === 'ask' || v === 'off' ? v : fallback;

/** The custom steps that follow `after`, in list order. */
export const customAfter = (steps: StepsModel | null | undefined, after: Gap): CustomStep[] =>
  (steps?.custom ?? []).filter((c) => c.after === after);

/**
 * Moves the custom step `id` to position `to` among the steps of its gap (the other steps keep their places in the list).
 */
export function moveInGap(custom: CustomStep[], id: string, to: number): CustomStep[] {
  const step = custom.find((c) => c.id === id);
  if (!step) return custom;
  const inGap = custom.filter((c) => c.after === step.after);
  const from = inGap.findIndex((c) => c.id === id);
  const target = Math.max(0, Math.min(inGap.length - 1, to));
  if (from < 0 || from === target) return custom;
  const moved = [...inGap];
  moved.splice(from, 1);
  moved.splice(target, 0, step);
  let k = 0;
  return custom.map((c) => (c.after === step.after ? moved[k++] : c));
}
