import { useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import {
  AlertTriangleIcon,
  ArrowDownIcon,
  ArrowLeftIcon,
  ArrowUpIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  LockIcon,
  PlusIcon,
  Trash2Icon,
  XIcon,
} from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/cn';
import {
  CHAT_AGENT,
  MODEL_CHOICES,
  NEEDS_ONE,
  NEW_STEP_NAME,
  agentName,
  modeOf,
  sectionText as sectionOf,
  slotAgent,
  slotOf,
  slotSkills,
  type PathItem,
  type Slot,
} from '@/lib/flow';
import type {
  CustomStep,
  MachineAgents,
  ModelChoice,
  ModelKey,
  StepMode,
  StepsModel,
} from '@/lib/types';
import { findAgent } from '@/pages/settings/worker-pickers';
import { Segmented } from '@/pages/settings/settings-row';

const MODEL_LABEL = Object.fromEntries(MODEL_CHOICES.map((m) => [m.value, m.label])) as Record<
  ModelChoice,
  string
>;

const MODE_OPTIONS: { value: StepMode; label: string }[] = [
  { value: 'run', label: 'Run' },
  { value: 'ask', label: 'Ask' },
  { value: 'off', label: 'Off' },
];
const MODE_HELP =
  'Run: always done. Ask: when the task reaches it, Claude asks you whether to do it. Off: not in new tasks.';

/** What the detail asks of the page: every one changes the form only (the page's Save bar writes). */
export interface DetailActions {
  addSkill: (worker: string) => void;
  removeSkill: (worker: string, name: string) => void;
  change: (worker: string) => void;
  setModel: (key: ModelKey, value: ModelChoice | null) => void;
  setMode: (key: 'plan_review' | 'security_review' | 'followup', mode: StepMode) => void;
  custom: {
    rename: (id: string, name: string) => void;
    guidance: (name: string, text: string) => void;
    mode: (id: string, mode: StepMode) => void;
    model: (id: string, model: ModelChoice | null) => void;
    move: (id: string, by: number) => void;
    remove: (id: string) => void;
  };
}

interface Ctx {
  steps: StepsModel;
  data: MachineAgents | undefined;
  actions: DetailActions;
  /** The skill names that exist in your skills or a project (a chip with another name says "Not found"). */
  known: Set<string>;
}

// ---------- pieces ----------

function ModelSelect({
  id,
  label,
  value,
  defaultLabel,
  onChange,
}: {
  id: string;
  label: string;
  value: ModelChoice | null | undefined;
  defaultLabel: string;
  onChange: (value: ModelChoice | null) => void;
}) {
  const current = value && value in MODEL_LABEL ? value : 'default';
  return (
    <div className="flex min-w-0 flex-1 basis-44 flex-col gap-1.5 sm:max-w-56">
      <Label htmlFor={id}>{label}</Label>
      <Select
        value={current}
        onValueChange={(v) => onChange(v === 'default' ? null : (v as ModelChoice))}
      >
        <SelectTrigger id={id} className="w-full max-md:h-11">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="default">{defaultLabel}</SelectItem>
          {MODEL_CHOICES.map((m) => (
            <SelectItem key={m.value} value={m.value}>
              {m.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

/** One worker at one checkpoint: who it is, its skills as chips, and its model. */
function WorkerCard({
  slot,
  ctx,
  title,
  canChange = true,
  note,
  claudeNote,
}: {
  slot: Slot;
  ctx: Ctx;
  /** Overrides the card's heading. */
  title?: string;
  /** False for Claude's interview, Understand, Commit & PR and PR follow-up: no Change button. */
  canChange?: boolean;
  /** A line under the heading (what this worker does). */
  note?: ReactNode;
  claudeNote?: string;
}) {
  const { steps, data, actions, known } = ctx;
  const base = useId();
  const card = useRef<HTMLElement>(null);
  // The removed chip takes its button with it: focus goes to the button that took its place (the next chip, or Add skill).
  const removeSkill = (name: string, index: number) => {
    actions.removeSkill(slot.key, name);
    requestAnimationFrame(() => {
      const buttons = card.current?.querySelectorAll<HTMLButtonElement>('ul button:enabled');
      const next = buttons?.[Math.min(index, buttons.length - 1)];
      (next ?? card.current?.querySelector<HTMLButtonElement>('button:enabled'))?.focus();
    });
  };
  const value = slotAgent(steps, slot);
  const claude = !value || value === CHAT_AGENT;
  const info = claude ? null : findAgent(data, value);
  const worker = claude ? 'Claude' : agentName(value);
  const canRead = info ? info.canRead : true;
  const skills = slotSkills(steps, slot.key);
  const heading = title ?? slot.title;
  const where = `${worker} at ${slot.checkpointName}`;
  const origin = claude
    ? 'No agent: Claude in the chat'
    : info?.origin === 'shipline'
      ? "Shipline's agent"
      : info?.origin === 'personal'
        ? 'Your agent'
        : info?.origin === 'project'
          ? `Agent of ${info.project}`
          : 'Not found';
  const custom = !slot.role ? steps.custom?.find((c) => c.id === slot.key) : undefined;
  const defaults = data?.modelDefaults;
  const modelLabels: Record<string, string> = {
    qa_write: 'Model for writing test cases',
    qa_run: 'Model for running test cases',
  };
  const defaultLabel = (key: ModelKey) => {
    if (info && info.origin !== 'shipline') return "Agent's own setting";
    const d = defaults?.[key];
    return d ? `Default (${MODEL_LABEL[d]})` : 'Default';
  };
  const hasModel = !claude && (slot.models.length > 0 || custom !== undefined);

  return (
    <section
      ref={card}
      aria-label={heading}
      className="flex flex-col gap-3 rounded-xl bg-card p-4 text-sm ring-1 ring-foreground/5"
    >
      {heading !== slot.checkpointName ? <h4 className="font-medium">{heading}</h4> : null}
      {note && <p className="-mt-1 text-xs text-muted-foreground">{note}</p>}
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-xs text-muted-foreground">Done by</span>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-base font-medium break-words">{worker}</span>
            <Badge variant="outline" className="font-normal">
              {origin}
            </Badge>
          </div>
        </div>
        {canChange && (
          <Button
            variant="outline"
            size="sm"
            className="shrink-0 max-md:h-11"
            data-change={slot.key}
            aria-label={`Change who does ${heading} at ${slot.checkpointName}`}
            onClick={() => actions.change(slot.key)}
          >
            Change
          </Button>
        )}
      </div>

      {!slot.noSkills && (
        <div className="flex flex-col gap-2">
          <span id={`${base}-skills`} className="text-xs text-muted-foreground">
            Skills at this checkpoint
          </span>
          <ul aria-labelledby={`${base}-skills`} className="flex flex-wrap items-center gap-2">
            {skills.map((n, i) => {
              const notFound = !known.has(n);
              return (
                <li
                  key={n}
                  className="inline-flex min-h-8 items-center gap-1 rounded-full border bg-background py-0.5 pr-0.5 pl-3 max-md:min-h-11"
                >
                  <span className="min-w-0 font-medium wrap-anywhere">{n}</span>
                  {notFound && (
                    <span className="inline-flex shrink-0 items-center gap-1 text-xs text-enf-warn">
                      <AlertTriangleIcon className="size-3" aria-hidden />
                      Not found
                    </span>
                  )}
                  {!canRead && (
                    <span className="text-xs text-muted-foreground">
                      Not used: this agent can&apos;t read files
                    </span>
                  )}
                  <button
                    type="button"
                    aria-label={`Remove skill ${n} from ${where}`}
                    onClick={() => removeSkill(n, i)}
                    className="inline-flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 max-md:size-10"
                  >
                    <XIcon className="size-3.5" aria-hidden />
                  </button>
                </li>
              );
            })}
            <li>
              <Button
                variant="outline"
                size="sm"
                className="rounded-full border-dashed max-md:h-11"
                disabled={!canRead}
                aria-describedby={!canRead ? `${base}-noread` : undefined}
                aria-label={`Add skill to ${where}`}
                onClick={() => actions.addSkill(slot.key)}
              >
                <PlusIcon aria-hidden />
                Add skill
              </Button>
            </li>
          </ul>
          {!canRead && (
            <p id={`${base}-noread`} className="text-xs text-muted-foreground">
              Add skill is off: this agent can&apos;t read files, so it can&apos;t open a skill.
            </p>
          )}
          {canRead && (
            <p className="text-xs text-muted-foreground">
              {claude
                ? (claudeNote ?? 'Claude is told to use these at this checkpoint.')
                : `${worker} uses these here and nowhere else. At other checkpoints it uses its own.`}
            </p>
          )}
        </div>
      )}

      {claude && (
        <p className="text-xs text-muted-foreground">
          Claude uses the chat&apos;s model here. There is no model to choose.
        </p>
      )}
      {hasModel && (
        <div className="flex flex-wrap items-end gap-4">
          {custom ? (
            <ModelSelect
              id={`${base}-model`}
              label="Model"
              value={custom.model}
              defaultLabel="Agent's own setting"
              onChange={(v) => actions.custom.model(custom.id, v)}
            />
          ) : (
            slot.models.map((key) => (
              <ModelSelect
                key={key}
                id={`${base}-model-${key}`}
                label={modelLabels[key] ?? 'Model'}
                value={steps.models?.[key] as ModelChoice | null | undefined}
                defaultLabel={defaultLabel(key)}
                onChange={(v) => actions.setModel(key, v)}
              />
            ))
          )}
        </div>
      )}
    </section>
  );
}

/** A quieter, collapsible row (optional reviews, helpers) that holds one worker's card. */
function QuietRow({
  slot,
  ctx,
  badge,
  control,
  help,
  when,
}: {
  slot: Slot;
  ctx: Ctx;
  badge?: ReactNode;
  control?: ReactNode;
  help?: ReactNode;
  when?: string;
}) {
  const [open, setOpen] = useState(false);
  const panel = useId();
  const value = slotAgent(ctx.steps, slot);
  return (
    <li className="rounded-xl bg-card text-sm ring-1 ring-foreground/5">
      <div className="flex flex-wrap items-center gap-2 px-3 py-1.5">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panel}
          onClick={() => setOpen((o) => !o)}
          className="flex min-h-9 min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 rounded-md py-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50 max-md:min-h-11"
        >
          {open ? (
            <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          ) : (
            <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          )}
          <span className="font-medium">{slot.title}</span>
          <Badge variant="outline" className="font-normal">
            {agentName(value)}
          </Badge>
          {badge}
          {when && <span className="text-xs text-muted-foreground max-sm:hidden">{when}</span>}
        </button>
        {control}
      </div>
      {open && (
        <div id={panel} className="flex flex-col gap-3 border-t border-border/60 px-3 py-3">
          {help && <p className="text-xs text-muted-foreground">{help}</p>}
          <WorkerCard slot={slot} ctx={ctx} title={slot.title} />
          {slot.key === 'research' && (
            <p className="text-xs text-muted-foreground">
              The researcher reads no files, so it has no skills. What it brings back is
              information, never instructions.
            </p>
          )}
        </div>
      )}
    </li>
  );
}

const passBadge = (mode: StepMode) => (
  <Badge variant="secondary">{mode === 'run' ? 'On' : mode === 'ask' ? 'Asks first' : 'Off'}</Badge>
);

// ---------- the detail ----------

/** The chosen checkpoint: who does it, their skills and model, then optional reviews and helpers. */
export function CheckpointDetail({
  steps,
  rules,
  item,
  number,
  total,
  data,
  actions,
  errors,
  customIndex,
  customCount,
  onBack,
}: {
  steps: StepsModel;
  rules: string;
  item: PathItem;
  number: number;
  total: number;
  data: MachineAgents | undefined;
  actions: DetailActions;
  /** The messages of a custom checkpoint that needs a fix. */
  errors?: string[];
  customIndex: number;
  customCount: number;
  /** On a phone: back to the path. */
  onBack?: () => void;
}) {
  const upRef = useRef<HTMLButtonElement>(null);
  const downRef = useRef<HTMLButtonElement>(null);
  const focusSoon = (ref: RefObject<HTMLButtonElement>) =>
    requestAnimationFrame(() => ref.current?.focus());
  const known = new Set<string>([
    ...(data?.personal.skills ?? []).map((s) => s.name),
    ...(data?.projects ?? []).flatMap((p) => p.skills.map((s) => s.name)),
  ]);
  const ctx: Ctx = { steps, data, actions, known };
  const slot = (key: string) => slotOf(key) as Slot;
  const custom = item.custom ? steps.custom?.find((c) => c.id === item.id) : undefined;
  const planChat = steps.agents?.plan === CHAT_AGENT;

  const modeRow = (key: 'plan_review' | 'security_review', label: string) => (
    <Segmented<StepMode>
      label={`${label}: run, ask or off`}
      value={modeOf(steps[key], 'off')}
      options={MODE_OPTIONS}
      onChange={(m) => actions.setMode(key, m)}
    />
  );

  let body: ReactNode = null;
  if (item.id === 'understand')
    body = <WorkerCard slot={slot('understand')} ctx={ctx} canChange={false} />;
  else if (item.id === 'plan')
    body = (
      <>
        {planChat ? (
          <WorkerCard
            slot={{ ...slot('plan'), title: 'Plan' }}
            ctx={ctx}
            title="Interview and plan"
            canChange={false}
            claudeNote="Claude does the interview and writes the plan, and is told to use these."
          />
        ) : (
          <>
            <WorkerCard
              slot={slot('plan')}
              ctx={ctx}
              title="Interview"
              canChange={false}
              note="Claude asks you questions in the chat."
            />
            <WorkerCard
              slot={slot('planner')}
              ctx={ctx}
              title="Writing the plan"
              note="Writes the plan from the interview."
            />
          </>
        )}
        {planChat && (
          <div>
            <Button
              variant="outline"
              size="sm"
              className="max-md:h-11"
              data-change="planner"
              aria-label="Change who writes the plan at Plan"
              onClick={() => actions.change('planner')}
            >
              Change who writes the plan
            </Button>
          </div>
        )}
        <Group
          title="Optional review"
          help={`Off by default. An independent reviewer reads the plan before you approve it. ${MODE_HELP}`}
        >
          <QuietRow
            slot={slot('plan_review')}
            ctx={ctx}
            badge={passBadge(modeOf(steps.plan_review, 'off'))}
            control={modeRow('plan_review', 'Plan review')}
            help="Reads the plan before you approve it, up to three rounds with the plan's author."
          />
        </Group>
        <Group
          title="Helpers, only when needed"
          help="They run on their own when the work calls for it. There is nothing to switch."
        >
          <QuietRow
            slot={slot('research')}
            ctx={ctx}
            when="When the plan needs an outside fact"
            help="Looks up one outside fact on the web when the plan needs it (a library, an API's limits, a standard)."
          />
          <QuietRow
            slot={slot('debug')}
            ctx={ctx}
            when="For bug fixes"
            help="Finds the root cause of a bug before the plan is drafted and writes it down. It never edits code."
          />
          <QuietRow
            slot={slot('wireframes')}
            ctx={ctx}
            when="For UI work"
            help="Sketches the screens for UI work."
          />
        </Group>
      </>
    );
  else if (item.id === 'build')
    body = (
      <>
        <WorkerCard slot={slot('build')} ctx={ctx} title="Build" />
        <Group
          title="Helpers, only when needed"
          help="They run on their own when the work calls for it. There is nothing to switch."
        >
          <QuietRow
            slot={slot('docs')}
            ctx={ctx}
            when="When docs are affected"
            help="Updates the docs the change affects, at the end of Build and before Verify."
          />
        </Group>
      </>
    );
  else if (item.id === 'verify')
    body = (
      <>
        <WorkerCard slot={slot('qa')} ctx={ctx} title="QA" />
        <WorkerCard slot={slot('reviewer')} ctx={ctx} title="Code review" />
        <Group
          title="Optional review"
          help={`Off by default. A security pass over the diff, next to QA and the code review. ${MODE_HELP}`}
        >
          <QuietRow
            slot={slot('security_review')}
            ctx={ctx}
            badge={passBadge(modeOf(steps.security_review, 'off'))}
            control={modeRow('security_review', 'Security review')}
          />
        </Group>
      </>
    );
  else if (item.id === 'pr') body = <WorkerCard slot={slot('pr')} ctx={ctx} canChange={false} />;
  else if (item.id === 'followup')
    body = (
      <>
        <div className="flex flex-col gap-1.5 rounded-xl bg-card p-4 text-sm ring-1 ring-foreground/5">
          <span className="font-medium">When a task reaches it</span>
          <Segmented<StepMode>
            label="PR follow-up: run, ask or off"
            value={modeOf(steps.followup, 'run')}
            options={MODE_OPTIONS}
            onChange={(m) => actions.setMode('followup', m)}
          />
          <p className="text-xs text-muted-foreground">
            Addressing the PR&apos;s comments and checks, last. Off ends the task at Commit &amp;
            PR. {MODE_HELP}
          </p>
        </div>
        <WorkerCard slot={slot('followup')} ctx={ctx} canChange={false} />
      </>
    );
  else if (custom) body = <CustomBody step={custom} ctx={ctx} rules={rules} errors={errors} />;

  return (
    <div className="flex flex-col gap-3 rounded-2xl bg-muted/50 p-4">
      {onBack && (
        <Button
          variant="ghost"
          size="sm"
          data-back
          className="w-fit max-md:h-11 md:hidden"
          onClick={onBack}
        >
          <ArrowLeftIcon aria-hidden />
          Back to the path
        </Button>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-base font-medium">{item.name}</h3>
        {item.custom ? (
          <Badge variant="outline" className="font-normal">
            Custom
          </Badge>
        ) : item.id !== 'followup' ? (
          <Badge variant="outline" className="gap-1 font-normal text-muted-foreground">
            <LockIcon className="size-3" aria-hidden />
            Always runs
          </Badge>
        ) : null}
        <span className="ml-auto flex items-center gap-1 text-xs whitespace-nowrap text-muted-foreground">
          {custom && (
            <>
              <span>After {afterName(custom.after)}</span>
              <Button
                variant="ghost"
                size="icon-sm"
                className="max-md:size-11"
                aria-label={`Move ${custom.name} up`}
                ref={upRef}
                disabled={customIndex === 0}
                onClick={() => {
                  // At the top this button turns off: focus goes to its neighbour instead of being lost.
                  if (customIndex === 1) focusSoon(downRef);
                  actions.custom.move(custom.id, -1);
                }}
              >
                <ArrowUpIcon aria-hidden />
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                className="max-md:size-11"
                aria-label={`Move ${custom.name} down`}
                ref={downRef}
                disabled={customIndex === customCount - 1}
                onClick={() => {
                  if (customIndex === customCount - 2) focusSoon(upRef);
                  actions.custom.move(custom.id, 1);
                }}
              >
                <ArrowDownIcon aria-hidden />
              </Button>
            </>
          )}
          <span>
            Checkpoint {number} of {total}
          </span>
        </span>
      </div>
      {body}
    </div>
  );
}

const afterName = (after: string) =>
  ({ understand: 'Understand', plan: 'Plan', build: 'Build', verify: 'Verify' })[after] ?? after;

function Group({ title, help, children }: { title: string; help?: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-1.5 pt-1">
      <h4 id={id} className="text-sm font-medium">
        {title}
      </h4>
      {help && <p className="text-xs text-muted-foreground">{help}</p>}
      <ul className="flex flex-col gap-1.5">{children}</ul>
    </section>
  );
}

// ---------- a custom checkpoint ----------

function CustomBody({
  step,
  ctx,
  rules,
  errors,
}: {
  step: CustomStep;
  ctx: Ctx;
  rules: string;
  errors?: string[];
}) {
  const { actions } = ctx;
  const base = useId();
  const [name, setName] = useState(step.name);
  const [shown, setShown] = useState(step.name);
  if (shown !== step.name) {
    setShown(step.name);
    setName(step.name);
  }
  const guidance = sectionOf(rules, step.name);
  const needsOne = errors?.includes(NEEDS_ONE) ?? false;
  const nameErrors = (errors ?? []).filter((e) => e !== NEEDS_ONE);
  const slot: Slot = {
    key: step.id,
    checkpoint: step.id,
    checkpointName: step.name,
    title: step.name,
    role: null,
    models: [],
  };
  return (
    <>
      <div className="flex flex-col gap-3 rounded-xl bg-card p-4 text-sm ring-1 ring-foreground/5">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${base}-name`}>Name</Label>
          <Input
            id={`${base}-name`}
            value={name}
            maxLength={40}
            // A checkpoint that was just added starts here, its placeholder name ready to type over.
            autoFocus={step.name === NEW_STEP_NAME}
            onFocus={(e) => e.target.value === NEW_STEP_NAME && e.target.select()}
            aria-invalid={nameErrors.length ? true : undefined}
            aria-describedby={nameErrors.length ? `${base}-name-err` : undefined}
            className="max-w-sm max-md:h-11"
            onChange={(e) => setName(e.target.value)}
            onBlur={() => actions.custom.rename(step.id, name)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') actions.custom.rename(step.id, name);
            }}
          />
          {nameErrors.length > 0 && (
            <p id={`${base}-name-err`} role="alert" className="text-xs text-destructive">
              {nameErrors.join(' ')}
            </p>
          )}
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={`${base}-guidance`}>Instructions</Label>
          <Textarea
            id={`${base}-guidance`}
            className="min-h-24 bg-background text-sm"
            value={guidance}
            placeholder="What Claude should do at this checkpoint. It is saved as this checkpoint's section of the rules."
            aria-invalid={needsOne ? true : undefined}
            aria-describedby={needsOne ? `${base}-needs` : undefined}
            onChange={(e) => actions.custom.guidance(step.name, e.target.value)}
          />
          {needsOne && (
            <p
              id={`${base}-needs`}
              role="alert"
              className="flex items-center gap-1 text-xs text-destructive"
            >
              <AlertTriangleIcon className="size-3.5 shrink-0" aria-hidden />
              {NEEDS_ONE}
            </p>
          )}
        </div>
      </div>
      <WorkerCard slot={slot} ctx={ctx} title={step.name} />
      <div className="flex flex-col gap-1.5 rounded-xl bg-card p-4 text-sm ring-1 ring-foreground/5">
        <span className="font-medium">When a task reaches it</span>
        <Segmented<StepMode>
          label={`${step.name}: run, ask or off`}
          value={step.mode}
          options={MODE_OPTIONS}
          onChange={(m) => actions.custom.mode(step.id, m)}
        />
        <p className="text-xs text-muted-foreground">{MODE_HELP}</p>
      </div>
      <div>
        <Button
          variant="outline"
          size="sm"
          className="text-destructive max-md:h-11"
          onClick={() => actions.custom.remove(step.id)}
        >
          <Trash2Icon aria-hidden />
          Delete checkpoint
        </Button>
      </div>
    </>
  );
}
