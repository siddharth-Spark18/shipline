import { useId, useState, type HTMLAttributes, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  GripVerticalIcon,
  LockIcon,
  PlusIcon,
  Trash2Icon,
} from 'lucide-react';
import { cn } from '@/lib/cn';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/lib/api';
import {
  BUILTIN_STEPS,
  GAPS,
  customAfter,
  hasFlowErrors,
  modeOf,
  moveInGap,
  newCustomStep,
  removeSection,
  renameSection,
  sectionText,
  setSection,
  validateSteps,
  type Gap,
} from '@/lib/flow';
import type {
  AgentOrSkill,
  ConfigModel,
  CustomStep,
  MachineAgents,
  StepMode,
  StepsModel,
} from '@/lib/types';
import { Segmented } from '@/pages/settings/settings-row';

/** The agent each role uses unless config.yml names another (the bare name of Shipline's agent). */
const ROLE_DEFAULT: Record<string, string> = {
  plan: 'planner',
  build: 'builder',
  qa: 'qa-bug-hunter',
  reviewer: 'reviewer',
  plan_review: 'plan-reviewer',
  security_review: 'security-reviewer',
};

const MODE_OPTIONS: { value: StepMode; label: string }[] = [
  { value: 'run', label: 'Run' },
  { value: 'ask', label: 'Ask' },
  { value: 'off', label: 'Off' },
];

const MODE_HELP =
  'Run: always done. Ask: when the task reaches it, Claude asks you whether to do it. Off: not in new tasks.';

// ---------- agent and skill pickers ----------

/**
 * One agent: Shipline's default for the role first, then your own agents (~/.claude/agents), then each project's. A value is
 * `default`, `s:<shipline name>`, `p:<name>` (personal), `r:<project id>:<name>` or `x:<name>` (named in config.yml, not found).
 */
function AgentSelect({
  id,
  label,
  value,
  defaultLabel,
  data,
  shiplineChoices = false,
  onChange,
}: {
  id: string;
  label: string;
  /** The config.yml value: a bare name (yours), `shipline:<name>`, or empty. */
  value: string | null | undefined;
  /** What the first choice says: "Shipline's planner", or "No agent". */
  defaultLabel: string;
  data: MachineAgents | undefined;
  /** List Shipline's own agents as choices (a custom step). */
  shiplineChoices?: boolean;
  onChange: (value: string | null) => void;
}) {
  const personal = data?.personal.agents ?? [];
  const projects = data?.projects ?? [];
  const toUi = (v: string | null | undefined): string => {
    if (!v) return 'default';
    if (v.startsWith('shipline:')) return `s:${v.slice(9)}`;
    if (personal.some((a) => a.name === v)) return `p:${v}`;
    const proj = projects.find((p) => p.agents.some((a) => a.name === v));
    return proj ? `r:${proj.id}:${v}` : `x:${v}`;
  };
  const toConfig = (ui: string): string | null => {
    if (ui === 'default') return null;
    if (ui.startsWith('s:')) return `shipline:${ui.slice(2)}`;
    if (ui.startsWith('p:')) return ui.slice(2);
    if (ui.startsWith('x:')) return ui.slice(2);
    const m = /^r:[^:]*:(.*)$/.exec(ui);
    return m ? m[1] : null;
  };
  const current = toUi(value);
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Select value={current} onValueChange={(v) => onChange(toConfig(v))}>
        <SelectTrigger id={id} className="w-full max-w-sm">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="default">{defaultLabel}</SelectItem>
          {current.startsWith('x:') && (
            <SelectItem value={current}>{current.slice(2)} (not found)</SelectItem>
          )}
          {current.startsWith('s:') && !shiplineChoices && (
            <SelectItem value={current}>Shipline&apos;s {current.slice(2)}</SelectItem>
          )}
          {shiplineChoices && data && data.agents.length > 0 && (
            <SelectGroup>
              <SelectLabel>Shipline&apos;s agents</SelectLabel>
              {data.agents.map((a) => (
                <SelectItem key={a.name} value={`s:${a.name}`}>
                  Shipline&apos;s {a.name}
                </SelectItem>
              ))}
            </SelectGroup>
          )}
          {personal.length > 0 && (
            <SelectGroup>
              <SelectLabel>Your agents</SelectLabel>
              {personal.map((a) => (
                <SelectItem key={a.name} value={`p:${a.name}`}>
                  {a.name}
                </SelectItem>
              ))}
            </SelectGroup>
          )}
          {projects
            .filter((p) => p.agents.length > 0)
            .map((p) => (
              <SelectGroup key={p.id}>
                <SelectLabel>{p.name}</SelectLabel>
                {p.agents.map((a) => (
                  <SelectItem key={a.name} value={`r:${p.id}:${a.name}`}>
                    {a.name}
                  </SelectItem>
                ))}
              </SelectGroup>
            ))}
        </SelectContent>
      </Select>
    </div>
  );
}

/** "Skills used here": a checklist of your skills and each project's, with their descriptions. */
function SkillsPicker({
  idBase,
  selected,
  data,
  onChange,
}: {
  idBase: string;
  selected: string[];
  data: MachineAgents | undefined;
  onChange: (names: string[]) => void;
}) {
  const groups: { key: string; title: string; skills: AgentOrSkill[] }[] = [];
  if (data?.personal.skills.length)
    groups.push({ key: 'personal', title: 'Your skills', skills: data.personal.skills });
  for (const p of data?.projects ?? [])
    if (p.skills.length) groups.push({ key: p.id, title: p.name, skills: p.skills });
  const known = new Set(groups.flatMap((g) => g.skills.map((s) => s.name)));
  const other = selected.filter((n) => !known.has(n));
  if (other.length)
    groups.push({
      key: 'other',
      title: 'Named in config.yml',
      skills: other.map((name) => ({
        name,
        description: 'Not found in your skills or a project.',
      })),
    });
  const toggle = (name: string, on: boolean) =>
    onChange(on ? [...selected, name] : selected.filter((n) => n !== name));
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="text-sm leading-none font-medium">Skills used here</legend>
      <p className="text-xs text-muted-foreground">
        Claude is told to use these at this step. A project&apos;s skill is mentioned only in a repo
        that has it.
      </p>
      {groups.length === 0 && (
        <p className="text-xs text-muted-foreground">
          No skills found in ~/.claude/skills or in your projects.
        </p>
      )}
      {groups.map((g) => (
        <div key={g.key} className="flex flex-col gap-1.5">
          <span className="text-xs font-medium text-muted-foreground">{g.title}</span>
          <ul className="flex flex-col gap-1.5">
            {g.skills.map((s) => {
              const cid = `${idBase}-${g.key}-${s.name}`;
              return (
                <li key={s.name} className="flex items-start gap-2">
                  <Checkbox
                    id={cid}
                    checked={selected.includes(s.name)}
                    onCheckedChange={(c) => toggle(s.name, c === true)}
                    className="mt-0.5"
                  />
                  <Label htmlFor={cid} className="flex flex-col items-start gap-0 font-normal">
                    <span className="font-medium">{s.name}</span>
                    {s.description && (
                      <span className="text-xs text-muted-foreground">{s.description}</span>
                    )}
                  </Label>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </fieldset>
  );
}

// ---------- rows ----------

/** A row of the list: a header button that expands its details, and (outside the button) its quick control. */
function Row({
  title,
  badges,
  control,
  open,
  onToggle,
  children,
  sub = false,
  draggable,
  dragHandle,
}: {
  title: ReactNode;
  badges?: ReactNode;
  control?: ReactNode;
  open: boolean;
  onToggle: () => void;
  children?: ReactNode;
  sub?: boolean;
  draggable?: HTMLAttributes<HTMLLIElement>;
  dragHandle?: ReactNode;
}) {
  const panelId = useId();
  return (
    <li {...draggable} className={cn('rounded-xl bg-muted/50 text-sm', sub && 'ml-6 bg-muted/30')}>
      <div className="flex flex-wrap items-center gap-2 px-3 py-1.5">
        {dragHandle}
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={onToggle}
          className="flex min-h-9 min-w-0 flex-1 items-center gap-2 rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50 max-md:min-h-11"
        >
          {open ? (
            <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          ) : (
            <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          )}
          <span className="font-medium">{title}</span>
          {badges}
        </button>
        {control}
      </div>
      {open && (
        <div id={panelId} className="flex flex-col gap-4 border-t border-border/60 px-4 py-3">
          {children}
        </div>
      )}
    </li>
  );
}

const Locked = ({ text = 'Always runs' }: { text?: string }) => (
  <Badge variant="outline" className="gap-1 font-normal text-muted-foreground">
    <LockIcon className="size-3" aria-hidden />
    {text}
  </Badge>
);

/** The Steps tab: the flow of a new task as a vertical list, edited in place (config.yml `steps:` and rules.md). */
export function StepsEditor({
  model,
  rules,
  onModelChange,
  onRulesChange,
}: {
  model: ConfigModel | null;
  rules: string;
  onModelChange: (model: ConfigModel) => void;
  onRulesChange: (rules: string) => void;
}) {
  const agents = useQuery<MachineAgents>({
    queryKey: ['machine-agents'],
    queryFn: api.machineAgents,
    staleTime: Infinity,
  });
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [dragId, setDragId] = useState<string | null>(null);
  const toggle = (key: string) => setOpen((o) => ({ ...o, [key]: !o[key] }));

  if (!model) {
    return (
      <Alert variant="destructive">
        <AlertTitle>config.yml does not parse</AlertTitle>
        <AlertDescription>Fix it by hand, then reload, to edit the steps.</AlertDescription>
      </Alert>
    );
  }
  const steps: StepsModel = model.steps ?? {};
  const custom = steps.custom ?? [];
  const errors = validateSteps(steps, rules);
  const edit = (patch: (s: StepsModel) => StepsModel) =>
    onModelChange({ ...model, steps: patch(steps) });

  const setMode = (key: 'plan_review' | 'security_review' | 'followup', mode: StepMode) =>
    edit((s) => ({ ...s, [key]: mode }));
  const roleAgent = (role: string) => steps.agents?.[role] ?? null;
  const setRoleAgent = (role: string, value: string | null) =>
    edit((s) => {
      const next = { ...(s.agents ?? {}) };
      if (value) next[role] = value;
      else delete next[role];
      return { ...s, agents: Object.keys(next).length ? next : null };
    });
  const skillsOf = (id: string) => steps.skills?.[id] ?? [];
  const setSkills = (id: string, names: string[]) =>
    edit((s) => {
      const next = { ...(s.skills ?? {}) };
      if (names.length) next[id] = names;
      else delete next[id];
      return { ...s, skills: Object.keys(next).length ? next : null };
    });
  const setCustom = (list: CustomStep[]) => edit((s) => ({ ...s, custom: list }));
  const patchCustom = (id: string, patch: Partial<CustomStep>) =>
    setCustom(custom.map((c) => (c.id === id ? { ...c, ...patch } : c)));

  const addStep = (after: Gap) => {
    const step = newCustomStep(after);
    // A new step goes after the last step of its gap.
    const inGap = customAfter(steps, after);
    const lastInGap = inGap[inGap.length - 1];
    const at = lastInGap ? custom.indexOf(lastInGap) + 1 : custom.length;
    setCustom([...custom.slice(0, at), step, ...custom.slice(at)]);
    setOpen((o) => ({ ...o, [step.id]: true }));
  };
  const renameStep = (step: CustomStep, name: string) => {
    const trimmed = name.trim();
    if (!trimmed || trimmed === step.name) return;
    onRulesChange(renameSection(rules, step.name, trimmed));
    patchCustom(step.id, { name: trimmed });
  };
  const deleteStep = (step: CustomStep) => {
    onRulesChange(removeSection(rules, step.name));
    edit((s) => {
      const skills = { ...(s.skills ?? {}) };
      delete skills[step.id];
      return {
        ...s,
        custom: custom.filter((c) => c.id !== step.id),
        skills: Object.keys(skills).length ? skills : null,
      };
    });
  };

  const defaultLabel = (role: string) => `Shipline's ${ROLE_DEFAULT[role]}`;
  const agentPicker = (role: string, label = 'Agent') => (
    <AgentSelect
      id={`agent-${role}`}
      label={label}
      value={roleAgent(role)}
      defaultLabel={defaultLabel(role)}
      data={agents.data}
      onChange={(v) => setRoleAgent(role, v)}
    />
  );
  const skillsPicker = (id: string) => (
    <SkillsPicker
      idBase={`skills-${id}`}
      selected={skillsOf(id)}
      data={agents.data}
      onChange={(names) => setSkills(id, names)}
    />
  );
  const modeControl = (key: 'plan_review' | 'security_review' | 'followup', label: string) => (
    <Segmented<StepMode>
      label={`${label}: run, ask or off`}
      value={modeOf(steps[key], key === 'followup' ? 'run' : 'off')}
      options={MODE_OPTIONS}
      onChange={(m) => setMode(key, m)}
    />
  );
  const passBadge = (key: 'plan_review' | 'security_review') => {
    const m = modeOf(steps[key], 'off');
    return (
      <Badge variant="secondary">{m === 'run' ? 'On' : m === 'ask' ? 'Asks first' : 'Off'}</Badge>
    );
  };

  const customRows = (after: Gap) => {
    const list = customAfter(steps, after);
    return list.map((c, i) => {
      const errs = errors.byStep[c.id];
      return (
        <CustomRow
          key={c.id}
          step={c}
          index={i}
          count={list.length}
          open={!!open[c.id]}
          onToggle={() => toggle(c.id)}
          errors={errs}
          guidance={sectionText(rules, c.name)}
          data={agents.data}
          skills={skillsOf(c.id)}
          dragging={dragId === c.id}
          onDragStart={() => setDragId(c.id)}
          onDragEnd={() => setDragId(null)}
          onDropOn={() => {
            const dragged = custom.find((x) => x.id === dragId);
            if (dragged && dragged.after === c.after && dragged.id !== c.id)
              setCustom(moveInGap(custom, dragged.id, i));
            setDragId(null);
          }}
          onMove={(by) => setCustom(moveInGap(custom, c.id, i + by))}
          onRename={(name) => renameStep(c, name)}
          onGuidance={(text) => onRulesChange(setSection(rules, c.name, text))}
          onMode={(mode) => patchCustom(c.id, { mode })}
          onAgent={(agent) => patchCustom(c.id, { agent })}
          onSkills={(names) => setSkills(c.id, names)}
          onDelete={() => deleteStep(c)}
        />
      );
    });
  };

  const gap = (after: Gap) => (
    <li
      key={`gap-${after}`}
      className="ml-6 flex flex-col gap-1.5"
      aria-label={`After ${BUILTIN_STEPS.find((b) => b.id === after)?.name}`}
    >
      {customAfter(steps, after).length > 0 && (
        <ul className="flex flex-col gap-1.5">{customRows(after)}</ul>
      )}
      <Button
        variant="ghost"
        size="sm"
        className="w-fit text-muted-foreground max-md:h-11"
        onClick={() => addStep(after)}
      >
        <PlusIcon aria-hidden />
        Add step
      </Button>
    </li>
  );

  return (
    <div className="flex flex-col gap-3">
      <p className="text-meta">
        The steps new tasks follow. Understand, Plan, Build, Verify and Commit &amp; PR always run,
        in this order; add your own steps in the gaps, and choose the agent and skills each step
        uses. Tasks already started keep the flow they began with.
      </p>
      {hasFlowErrors(errors) && (
        <p role="alert" className="text-sm text-destructive">
          Fix the steps marked below before saving.
        </p>
      )}
      <ol className="flex flex-col gap-1.5" aria-label="Steps of a task">
        <Row
          title="Understand"
          badges={<Locked />}
          open={!!open.understand}
          onToggle={() => toggle('understand')}
        >
          {skillsPicker('understand')}
        </Row>
        {gap('understand')}

        <Row title="Plan" badges={<Locked />} open={!!open.plan} onToggle={() => toggle('plan')}>
          {agentPicker('plan', 'Agent that drafts the plan')}
          {skillsPicker('plan')}
        </Row>
        <Row
          sub
          title="Plan review"
          badges={passBadge('plan_review')}
          control={modeControl('plan_review', 'Plan review')}
          open={!!open.plan_review}
          onToggle={() => toggle('plan_review')}
        >
          <p className="text-xs text-muted-foreground">
            An independent reviewer reads the plan before you approve it. {MODE_HELP}
          </p>
          {agentPicker('plan_review', 'Reviewer')}
        </Row>
        {gap('plan')}

        <Row title="Build" badges={<Locked />} open={!!open.build} onToggle={() => toggle('build')}>
          {agentPicker('build', 'Agent that builds')}
          {skillsPicker('build')}
        </Row>
        {gap('build')}

        <Row
          title="Verify"
          badges={<Locked />}
          open={!!open.verify}
          onToggle={() => toggle('verify')}
        >
          {skillsPicker('verify')}
        </Row>
        <Row sub title="QA" badges={<Locked />} open={!!open.qa} onToggle={() => toggle('qa')}>
          {agentPicker('qa', 'QA agent')}
        </Row>
        <Row
          sub
          title="Code review"
          badges={<Locked />}
          open={!!open.reviewer}
          onToggle={() => toggle('reviewer')}
        >
          {agentPicker('reviewer', 'Reviewer')}
        </Row>
        <Row
          sub
          title="Security review"
          badges={passBadge('security_review')}
          control={modeControl('security_review', 'Security review')}
          open={!!open.security_review}
          onToggle={() => toggle('security_review')}
        >
          <p className="text-xs text-muted-foreground">
            A security pass over the diff, next to QA and the code review. {MODE_HELP}
          </p>
          {agentPicker('security_review', 'Reviewer')}
        </Row>
        {gap('verify')}

        <Row title="Commit & PR" badges={<Locked />} open={!!open.pr} onToggle={() => toggle('pr')}>
          {skillsPicker('pr')}
        </Row>
        <Row
          title="PR follow-up"
          badges={
            <Badge variant="secondary">
              {modeOf(steps.followup, 'run') === 'run'
                ? 'On'
                : modeOf(steps.followup, 'run') === 'ask'
                  ? 'Asks first'
                  : 'Off'}
            </Badge>
          }
          control={modeControl('followup', 'PR follow-up')}
          open={!!open.followup}
          onToggle={() => toggle('followup')}
        >
          <p className="text-xs text-muted-foreground">
            Addressing the PR&apos;s comments and checks, last. Off ends the task at Commit &amp;
            PR. {MODE_HELP}
          </p>
          {skillsPicker('followup')}
        </Row>
      </ol>
    </div>
  );
}

// ---------- a custom step ----------

function CustomRow({
  step,
  index,
  count,
  open,
  onToggle,
  errors,
  guidance,
  data,
  skills,
  dragging,
  onDragStart,
  onDragEnd,
  onDropOn,
  onMove,
  onRename,
  onGuidance,
  onMode,
  onAgent,
  onSkills,
  onDelete,
}: {
  step: CustomStep;
  index: number;
  count: number;
  open: boolean;
  onToggle: () => void;
  errors?: string[];
  guidance: string;
  data: MachineAgents | undefined;
  skills: string[];
  dragging: boolean;
  onDragStart: () => void;
  onDragEnd: () => void;
  onDropOn: () => void;
  onMove: (by: number) => void;
  onRename: (name: string) => void;
  onGuidance: (text: string) => void;
  onMode: (mode: StepMode) => void;
  onAgent: (agent: string | null) => void;
  onSkills: (names: string[]) => void;
  onDelete: () => void;
}) {
  const base = useId();
  // The name is typed freely and applied (with its rules.md heading) when the field is left.
  const [name, setName] = useState(step.name);
  const [shownName, setShownName] = useState(step.name);
  if (shownName !== step.name) {
    setShownName(step.name);
    setName(step.name);
  }
  const moveButtons = (
    <span className="flex shrink-0 items-center">
      <Button
        variant="ghost"
        size="icon-sm"
        className="max-md:size-11"
        aria-label={`Move ${step.name} up`}
        disabled={index === 0}
        onClick={() => onMove(-1)}
      >
        <ArrowUpIcon aria-hidden />
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        className="max-md:size-11"
        aria-label={`Move ${step.name} down`}
        disabled={index === count - 1}
        onClick={() => onMove(1)}
      >
        <ArrowDownIcon aria-hidden />
      </Button>
    </span>
  );
  return (
    <Row
      title={step.name}
      badges={
        <>
          <Badge variant="outline" className="font-normal">
            Custom
          </Badge>
          {step.mode !== 'run' && (
            <Badge variant="secondary">{step.mode === 'ask' ? 'Asks first' : 'Off'}</Badge>
          )}
          {errors && (
            <Badge variant="outline" className="text-destructive">
              Needs a fix
            </Badge>
          )}
        </>
      }
      control={moveButtons}
      open={open}
      onToggle={onToggle}
      draggable={{
        draggable: true,
        onDragStart: (e) => {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', step.id);
          onDragStart();
        },
        onDragEnd,
        onDragOver: (e) => e.preventDefault(),
        onDrop: (e) => {
          e.preventDefault();
          onDropOn();
        },
        style: dragging ? { opacity: 0.5 } : undefined,
      }}
      dragHandle={
        <GripVerticalIcon
          className="size-4 shrink-0 cursor-grab text-muted-foreground"
          aria-hidden
        />
      }
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${base}-name`}>Name</Label>
        <Input
          id={`${base}-name`}
          value={name}
          maxLength={40}
          aria-invalid={errors ? true : undefined}
          aria-describedby={errors ? `${base}-errors` : undefined}
          className="max-w-sm"
          onChange={(e) => setName(e.target.value)}
          onBlur={() => onRename(name)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') onRename(name);
          }}
        />
        {errors && (
          <p id={`${base}-errors`} role="alert" className="text-xs text-destructive">
            {errors.join(' ')}
          </p>
        )}
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${base}-guidance`}>Guidance</Label>
        <Textarea
          id={`${base}-guidance`}
          className="min-h-24 bg-background text-sm"
          value={guidance}
          placeholder="What Claude should do at this step. It is saved as this step's section of the rules."
          onChange={(e) => onGuidance(e.target.value)}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <span className="text-sm leading-none font-medium">When a task reaches it</span>
        <Segmented<StepMode>
          label={`${step.name}: run, ask or off`}
          value={step.mode}
          options={MODE_OPTIONS}
          onChange={onMode}
        />
        <p className="text-xs text-muted-foreground">{MODE_HELP}</p>
      </div>
      <AgentSelect
        id={`${base}-agent`}
        label="Agent"
        value={step.agent}
        defaultLabel="No agent: Claude does it"
        data={data}
        shiplineChoices
        onChange={onAgent}
      />
      <SkillsPicker idBase={`${base}-skills`} selected={skills} data={data} onChange={onSkills} />
      <div>
        <Button
          variant="outline"
          size="sm"
          className="text-destructive max-md:h-11"
          onClick={onDelete}
        >
          <Trash2Icon aria-hidden />
          Delete step
        </Button>
      </div>
    </Row>
  );
}
