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
  'planner',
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
  'qa_match',
  'build',
  'docs',
  'qa_run',
  'reviewer',
  'security_review',
];
/** The agent role each model key belongs to (QA has three keys). */
export const MODEL_ROLES: Record<ModelKey, (typeof AGENT_ROLES)[number]> = {
  plan: 'plan',
  research: 'research',
  debug: 'debug',
  wireframes: 'wireframes',
  plan_review: 'plan_review',
  qa_write: 'qa',
  qa_match: 'qa',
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
/** Shown at a custom step's Instructions field when it has no worker, no skill and no instructions. */
export const NEEDS_ONE =
  'Give this step a worker, a skill or instructions. It needs at least one of them.';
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
          `"${name}" is a heading in the rules that is not a step's section; pick another name.`,
        );
      else taken.set(key, name);
    }
    if (c.model && !c.agent) errs.push('A model can only be set together with an agent.');
    if (
      name &&
      name !== NEW_STEP_NAME &&
      !c.agent &&
      !(steps?.skills?.[c.id]?.length ?? 0) &&
      !sectionText(rules, name)
    )
      errs.push(NEEDS_ONE);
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

// ---------- steps, workers and skills (Settings > Workflow > Steps) ----------

/** `chat` in `steps.agents.plan` or `.build`: Claude does the work in the chat. */
export const CHAT_AGENT = 'chat';
export const CHAT_ROLES = ['plan', 'build'];

/** What the app calls each of Shipline's agents (only labels change, never file names). */
export const AGENT_LABELS: Record<string, string> = {
  planner: 'Planner',
  builder: 'Builder',
  'qa-bug-hunter': 'QA tester',
  reviewer: 'Reviewer',
  'plan-reviewer': 'Plan reviewer',
  'security-reviewer': 'Security reviewer',
  researcher: 'Researcher',
  debugger: 'Debugger',
  'wireframe-proposer': 'Wireframes',
  'docs-writer': 'Docs writer',
};

/** The agent each role uses unless config.yml names another (the bare name of Shipline's agent). */
export const ROLE_DEFAULT: Record<string, string> = {
  plan: 'planner',
  build: 'builder',
  qa: 'qa-bug-hunter',
  reviewer: 'reviewer',
  plan_review: 'plan-reviewer',
  security_review: 'security-reviewer',
  research: 'researcher',
  debug: 'debugger',
  docs: 'docs-writer',
  wireframes: 'wireframe-proposer',
};

/** The agent value of a role: `shipline:<name>`, a bare name, or `chat`. */
export const roleAgentValue = (steps: StepsModel | null | undefined, role: string): string =>
  steps?.agents?.[role] || `shipline:${ROLE_DEFAULT[role]}`;

/**
 * The name shown for an agent value or a usage agent type: Shipline's labels, your own agent's own name, "Claude" for `chat` or
 * none, "Main chat" for the main conversation (`main`). A bare name is your own agent and stays as it is.
 */
export function agentName(value: string | null | undefined): string {
  if (value === 'main') return 'Main chat';
  if (!value || value === CHAT_AGENT) return 'Claude';
  if (value.startsWith('shipline:')) return AGENT_LABELS[value.slice(9)] ?? value.slice(9);
  return value;
}

/**
 * A place in the path where one worker does one piece of work: its step, the key of its skills in `steps.skills`, the agent
 * role (null: Claude, or a custom step's own agent), the model keys it has, and its card title.
 */
export interface Slot {
  /** The settings key of this worker's skills. */
  key: string;
  /** The step of the path it belongs to (`understand`, `plan`, ..., or a custom step's id). */
  checkpoint: string;
  checkpointName: string;
  /** What the card is called ("QA", "Interview"). */
  title: string;
  /** The agent role, or null when only Claude does it (a custom step keeps its agent on the step). */
  role: string | null;
  models: ModelKey[];
  /** The researcher has no skills (it can't open files). */
  noSkills?: boolean;
}

const slot = (
  key: string,
  checkpoint: string,
  checkpointName: string,
  title: string,
  role: string | null,
  models: ModelKey[],
  noSkills = false,
): Slot => ({
  key,
  checkpoint,
  checkpointName,
  title,
  role,
  models,
  ...(noSkills ? { noSkills } : {}),
});

export const SLOTS: Slot[] = [
  slot('understand', 'understand', 'Understand', 'Understand', null, []),
  slot('plan', 'plan', 'Plan', 'Interview', null, []),
  slot('planner', 'plan', 'Plan', 'Writing the plan', 'plan', ['plan']),
  slot('plan_review', 'plan', 'Plan', 'Plan review', 'plan_review', ['plan_review']),
  slot('research', 'plan', 'Plan', 'Research', 'research', ['research'], true),
  slot('debug', 'plan', 'Plan', 'Debugging', 'debug', ['debug']),
  slot('wireframes', 'plan', 'Plan', 'Wireframes', 'wireframes', ['wireframes']),
  slot('build', 'build', 'Build', 'Build', 'build', ['build']),
  slot('docs', 'build', 'Build', 'Docs', 'docs', ['docs']),
  slot('qa', 'verify', 'Verify', 'QA', 'qa', ['qa_write', 'qa_match', 'qa_run']),
  slot('reviewer', 'verify', 'Verify', 'Code review', 'reviewer', ['reviewer']),
  slot('security_review', 'verify', 'Verify', 'Security review', 'security_review', [
    'security_review',
  ]),
  slot('pr', 'pr', 'Commit & PR', 'Commit & PR', null, []),
  slot('followup', 'followup', 'PR follow-up', 'PR follow-up', null, []),
];

export const slotOf = (key: string) => SLOTS.find((s) => s.key === key);

/** The slots for the settings: the fixed ones, then one per custom step. */
export function allSlots(steps: StepsModel | null | undefined): Slot[] {
  return [
    ...SLOTS,
    ...(steps?.custom ?? []).map((c) => slot(c.id, c.id, c.name, c.name, null, [])),
  ];
}

/**
 * The slots that can be given a skill: not the researcher's, and with Claude doing all of Plan only the one block the Steps tab
 * shows (its list holds the skills of both).
 */
export const skillSlots = (steps: StepsModel | null | undefined): Slot[] =>
  allSlots(steps).filter(
    (s) => !s.noSkills && !(s.key === 'planner' && steps?.agents?.plan === CHAT_AGENT),
  );

/** The agent value of a slot: null for Claude with no agent, `chat` for Claude in the chat, else an agent value. */
export function slotAgent(steps: StepsModel | null | undefined, s: Slot): string | null {
  if (!s.role) {
    const c = steps?.custom?.find((x) => x.id === s.key);
    return c?.agent || null;
  }
  const v = steps?.agents?.[s.role];
  if (v === CHAT_AGENT) return CHAT_AGENT;
  return roleAgentValue(steps, s.role);
}

/** The skills of a slot. With Claude doing both halves of Plan, `plan` shows the skills of both. */
export function slotSkills(steps: StepsModel | null | undefined, key: string): string[] {
  const own = steps?.skills?.[key] ?? [];
  if (key === 'plan' && steps?.agents?.plan === CHAT_AGENT) {
    const more = (steps.skills?.planner ?? []).filter((n) => !own.includes(n));
    return [...own, ...more];
  }
  return own;
}

/** Adds a skill to a worker's list (nothing when it is there). */
export function addSkillTo(
  steps: StepsModel | null | undefined,
  key: string,
  name: string,
): StepsModel {
  const s = steps ?? {};
  if (slotSkills(s, key).includes(name)) return s;
  const list = s.skills?.[key] ?? [];
  return { ...s, skills: { ...(s.skills ?? {}), [key]: [...list, name] } };
}

/** Takes a skill off a worker (and, with Claude doing all of Plan, off both of its lists). */
export function removeSkillFrom(
  steps: StepsModel | null | undefined,
  key: string,
  name: string,
): StepsModel {
  const s = steps ?? {};
  const next = { ...(s.skills ?? {}) };
  const keys = key === 'plan' && s.agents?.plan === CHAT_AGENT ? ['plan', 'planner'] : [key];
  for (const k of keys) {
    const rest = (next[k] ?? []).filter((n) => n !== name);
    if (rest.length) next[k] = rest;
    else delete next[k];
  }
  return { ...s, skills: Object.keys(next).length ? next : null };
}

/**
 * Changes who does a role. The skills stay; the model goes back to the new worker's default, so every model key of the role is
 * removed (a role Claude does has none). `null` is Shipline's agent made for the job.
 */
export function setRoleWorker(
  steps: StepsModel | null | undefined,
  role: string,
  value: string | null,
): StepsModel {
  const s = steps ?? {};
  const agents = { ...(s.agents ?? {}) };
  if (value) agents[role] = value;
  else delete agents[role];
  const models = { ...(s.models ?? {}) };
  for (const key of Object.keys(models))
    if (MODEL_ROLES[key as ModelKey] === role) delete models[key];
  return {
    ...s,
    agents: Object.keys(agents).length ? agents : null,
    models: Object.keys(models).length ? models : null,
  };
}

/** One step of the path. */
export interface PathItem {
  id: string;
  name: string;
  custom: boolean;
}

/** The steps in order: the six built-in ones, with each gap's custom steps after its step. */
export function pathItems(steps: StepsModel | null | undefined): PathItem[] {
  const out: PathItem[] = [];
  for (const b of BUILTIN_STEPS) {
    out.push({ id: b.id, name: b.name, custom: false });
    if ((GAPS as readonly string[]).includes(b.id))
      for (const c of customAfter(steps, b.id as Gap))
        out.push({ id: c.id, name: c.name, custom: true });
  }
  return out;
}

/** One place an agent or a skill is used, worked out from the saved settings. */
export interface Use {
  /** The step ("Plan", "Release note"). */
  checkpoint: string;
  /** The step's id in the path (the Steps tab opens on it). */
  checkpointId: string;
  /** The worker's key (where a skill is added). */
  worker: string;
  /** The worker's card title there ("Writing the plan", "QA"). */
  title: string;
  /** What the worker is called there ("Planner", "Claude", "QA tester"). */
  as: string;
  /** The skills it has there. */
  skills: string[];
}

/** The steps an agent works at, with the skills it has there. `shipline`: a Shipline agent (by its file name). */
export function agentUses(
  steps: StepsModel | null | undefined,
  agent: string,
  shipline: boolean,
): Use[] {
  const want = shipline ? `shipline:${agent}` : agent;
  const out: Use[] = [];
  for (const s of allSlots(steps)) {
    if (slotAgent(steps, s) !== want) continue;
    out.push({
      checkpoint: s.checkpointName,
      checkpointId: s.checkpoint,
      worker: s.key,
      title: s.title,
      as: agentName(want),
      skills: s.noSkills ? [] : slotSkills(steps, s.key),
    });
  }
  return out;
}

/** Who uses a skill and where: Claude's interview, an agent, a custom step's worker. */
export function skillUses(steps: StepsModel | null | undefined, name: string): Use[] {
  const out: Use[] = [];
  for (const s of skillSlots(steps)) {
    if (!slotSkills(steps, s.key).includes(name)) continue;
    out.push({
      checkpoint: s.checkpointName,
      checkpointId: s.checkpoint,
      worker: s.key,
      title: s.title,
      as: agentName(slotAgent(steps, s)),
      skills: [name],
    });
  }
  return out;
}

/** A skill chosen in the library page, waiting for the Steps tab to add it to the draft ("Add to a step"). */
let queuedSkill: { worker: string; name: string } | null = null;
export const queueSkill = (worker: string, name: string) => {
  queuedSkill = { worker, name };
};
export function takeQueuedSkill() {
  const q = queuedSkill;
  queuedSkill = null;
  return q;
}
