import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { api } from '@/lib/api';
import {
  CHAT_ROLES,
  addSkillTo,
  agentName,
  allSlots,
  customAfter,
  hasFlowErrors,
  isTempId,
  moveInGap,
  newCustomStep,
  pathItems,
  removeSection,
  removeSkillFrom,
  renameSection,
  setRoleWorker,
  setSection,
  slotAgent,
  slotSkills,
  validateSteps,
  type Gap,
  type Slot,
} from '@/lib/flow';
import { isLocalBrowser } from '@/lib/queries';
import { cn } from '@/lib/cn';
import type {
  ConfigModel,
  CustomStep,
  LibraryKind,
  MachineAgents,
  ModelChoice,
  ModelKey,
  StepMode,
  StepsModel,
} from '@/lib/types';
import { CheckpointDetail, type DetailActions } from '@/pages/settings/checkpoint-detail';
import { CheckpointPath } from '@/pages/settings/checkpoint-path';
import { CreateItemDialog, useDialogHost } from '@/pages/settings/library-editor';
import { AddSkillDialog, ChangeWorkerDialog } from '@/pages/settings/worker-pickers';

type Dlg =
  | { kind: 'addskill'; worker: string }
  | { kind: 'change'; worker: string }
  | { kind: 'create'; what: LibraryKind; worker: string };

/** "Builder at Build", "Claude at Plan": who, and where. */
function workerLabel(steps: StepsModel, slot: Slot) {
  const who = agentName(slotAgent(steps, slot));
  return slot.title === slot.checkpointName || !slot.role
    ? `${who} at ${slot.checkpointName}`
    : `${who} (${slot.title}) at ${slot.checkpointName}`;
}

/** "Code review at Verify": the checkpoint's piece of work (for "Also make it the worker for ..."). */
const placeLabel = (slot: Slot) =>
  slot.title === slot.checkpointName
    ? slot.checkpointName
    : `${slot.title} at ${slot.checkpointName}`;

/**
 * The Steps tab (4C): the path of checkpoints on the left, each with who does it, and the chosen checkpoint on the right: its
 * workers, their skills and models, optional reviews and helpers. Everything edits the page's draft (config.yml `steps:` and
 * rules.md); the page's Save bar writes. The chosen checkpoint is in the address (`stepId`), except an unsaved one.
 */
export function StepsEditor({
  model,
  rules,
  stepId,
  onSelectStep,
  onModelChange,
  onRulesChange,
}: {
  model: ConfigModel | null;
  rules: string;
  /** The checkpoint the address names, or null (the path, which is the first screen on a phone). */
  stepId: string | null;
  onSelectStep: (id: string | null) => void;
  onModelChange: (model: ConfigModel) => void;
  onRulesChange: (rules: string) => void;
}) {
  const agents = useQuery<MachineAgents>({
    queryKey: ['machine-agents'],
    queryFn: api.machineAgents,
    staleTime: Infinity,
  });
  // A paired phone chooses workers and skills but writes no files: no create.
  const canWrite = isLocalBrowser();
  const host = useDialogHost<Dlg>();
  const [tempSel, setTempSel] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const tempName = useRef('');
  const list = model?.steps?.custom ?? [];
  const temp = tempSel === null ? undefined : list.find((c) => c.id === tempSel);
  useEffect(() => {
    if (tempSel === null) return;
    if (temp) {
      tempName.current = temp.name;
      return;
    }
    // The new checkpoint was saved (it has its own id now: stay on it) or discarded.
    setTempSel(null);
    const saved = list.find((c) => c.name === tempName.current);
    if (saved) onSelectStep(saved.id);
  });
  // The button just pressed is gone (the path and a checkpoint are two screens on a phone; a deleted checkpoint): focus goes to
  // the same place on the screen that took over.
  const focusOn = (selector: string) =>
    requestAnimationFrame(() => {
      const el = root.current?.querySelector<HTMLElement>(selector);
      if (el && el.offsetParent !== null) el.focus();
    });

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

  const items = pathItems(steps);
  const urlKnown = stepId !== null && items.some((i) => i.id === stepId);
  const tempKnown = tempSel !== null && items.some((i) => i.id === tempSel);
  const selectedId = tempKnown ? (tempSel as string) : urlKnown ? (stepId as string) : 'build';
  const selectedIndex = Math.max(
    0,
    items.findIndex((i) => i.id === selectedId),
  );
  const selected = items[selectedIndex];
  // On a phone the path is one screen and a checkpoint opens as a second.
  const showDetail = tempKnown || stepId !== null;

  const select = (id: string) => {
    focusOn('[data-back]');
    if (isTempId(id)) setTempSel(id);
    else {
      setTempSel(null);
      onSelectStep(id);
    }
  };
  const back = () => {
    focusOn(`[data-checkpoint="${selected.id}"]`);
    setTempSel(null);
    onSelectStep(null);
  };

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
    setTempSel(step.id);
  };
  const deleteStep = (id: string) => {
    const step = custom.find((c) => c.id === id);
    if (!step) return;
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
    setTempSel(null);
    onSelectStep(null);
    focusOn('[data-checkpoint="build"]');
  };
  const renameStep = (id: string, name: string) => {
    const step = custom.find((c) => c.id === id);
    const trimmed = name.trim();
    if (!step || !trimmed || trimmed === step.name) return;
    onRulesChange(renameSection(rules, step.name, trimmed));
    patchCustom(id, { name: trimmed });
  };

  // Giving Plan to Claude (or back) redraws its blocks, with another Change button: focus goes to that one.
  const onCloseAutoFocus = (e: Event) => {
    const worker = dlg?.worker;
    host.onCloseAutoFocus(e);
    if (worker && !root.current?.contains(document.activeElement))
      root.current?.querySelector<HTMLElement>(`[data-change="${worker}"]`)?.focus();
  };

  const slots = allSlots(steps);
  const slotOfKey = (key: string) => slots.find((s) => s.key === key);

  /** Who does a slot now: sets the role's agent (or the custom checkpoint's), putting the model back to the default. */
  const applyWorker = (slot: Slot, value: string | null) => {
    if (slot.role) edit((s) => setRoleWorker(s, slot.role as string, value));
    else patchCustom(slot.key, { agent: value, model: null });
  };

  const actions: DetailActions = {
    addSkill: (worker) => host.open({ kind: 'addskill', worker }),
    removeSkill: (worker, name) => edit((s) => removeSkillFrom(s, worker, name)),
    change: (worker) => host.open({ kind: 'change', worker }),
    setModel: (key: ModelKey, value: ModelChoice | null) =>
      edit((s) => {
        const next = { ...(s.models ?? {}) };
        if (value) next[key] = value;
        else delete next[key];
        return { ...s, models: Object.keys(next).length ? next : null };
      }),
    setMode: (key, mode: StepMode) => edit((s) => ({ ...s, [key]: mode })),
    custom: {
      rename: renameStep,
      guidance: (name, text) => onRulesChange(setSection(rules, name, text)),
      mode: (id, mode) => patchCustom(id, { mode }),
      model: (id, m) => patchCustom(id, { model: m }),
      move: (id, by) => {
        const step = custom.find((c) => c.id === id);
        if (!step) return;
        const idx = customAfter(steps, step.after).findIndex((c) => c.id === id);
        setCustom(moveInGap(custom, id, idx + by));
      },
      remove: deleteStep,
    },
  };

  const dlg = host.dlg;
  const dlgSlot = dlg ? slotOfKey(dlg.worker) : undefined;
  const inGap = selected.custom
    ? customAfter(steps, custom.find((c) => c.id === selected.id)?.after as Gap)
    : [];
  const errorIds = new Set(Object.keys(errors.byStep));

  return (
    <div ref={root} className="flex flex-col gap-3">
      <p className={cn('text-meta', showDetail && 'max-md:hidden')}>
        The checkpoints a new task goes through, and who gets it to each one. Understand, Plan,
        Build, Verify and Commit &amp; PR always run, in this order; add your own checkpoints in the
        gaps. Tasks already started keep the flow they began with.
      </p>
      {hasFlowErrors(errors) && (
        <p role="alert" className="text-sm text-destructive">
          Fix the checkpoints marked below before saving.
        </p>
      )}
      <div className="@container">
        <div className="grid items-start gap-4 md:grid-cols-[12rem_minmax(0,1fr)] md:@[44rem]:grid-cols-[17rem_minmax(0,1fr)]">
          <div className={cn('rounded-2xl bg-muted/40 p-3', showDetail && 'max-md:hidden')}>
            <CheckpointPath
              steps={steps}
              selected={selected.id}
              errorIds={errorIds}
              onSelect={select}
              onAdd={addStep}
            />
          </div>
          <div className={cn('min-w-0', !showDetail && 'max-md:hidden')}>
            <CheckpointDetail
              key={selected.id}
              steps={steps}
              rules={rules}
              item={selected}
              number={selectedIndex + 1}
              total={items.length}
              data={agents.data}
              actions={actions}
              errors={errors.byStep[selected.id]}
              customIndex={Math.max(
                0,
                inGap.findIndex((c) => c.id === selected.id),
              )}
              customCount={inGap.length}
              onBack={back}
            />
          </div>
        </div>
      </div>

      {dlg?.kind === 'addskill' && dlgSlot && (
        <AddSkillDialog
          worker={workerLabel(steps, dlgSlot)}
          selected={slotSkills(steps, dlg.worker)}
          data={agents.data}
          canCreate={canWrite}
          onAdd={(name) => edit((s) => addSkillTo(s, dlg.worker, name))}
          onCreate={() => host.open({ kind: 'create', what: 'skill', worker: dlg.worker })}
          onClose={host.close}
          onCloseAutoFocus={onCloseAutoFocus}
        />
      )}
      {dlg?.kind === 'change' && dlgSlot && (
        <ChangeWorkerDialog
          title={`Change who does ${dlgSlot.role ? dlgSlot.title : dlgSlot.checkpointName}${
            dlgSlot.role && dlgSlot.title !== dlgSlot.checkpointName
              ? ` at ${dlgSlot.checkpointName}`
              : ''
          }`}
          role={dlgSlot.role}
          current={slotAgent(steps, dlgSlot)}
          allowClaude={!dlgSlot.role || CHAT_ROLES.includes(dlgSlot.role)}
          includeResearcher={!dlgSlot.role || dlgSlot.role === 'research'}
          data={agents.data}
          skillCount={slotSkills(steps, dlg.worker).length}
          canCreate={canWrite}
          onConfirm={(value) => {
            applyWorker(dlgSlot, value);
            host.close();
          }}
          onCreate={() => host.open({ kind: 'create', what: 'agent', worker: dlg.worker })}
          onClose={host.close}
          onCloseAutoFocus={onCloseAutoFocus}
        />
      )}
      {dlg?.kind === 'create' && canWrite && (
        <CreateItemDialog
          kind={dlg.what}
          data={agents.data}
          useFor={dlgSlot ? placeLabel(dlgSlot) : undefined}
          onClose={host.close}
          onCloseAutoFocus={onCloseAutoFocus}
          onCreated={({ kind, name, use }) => {
            if (use && dlgSlot) {
              if (kind === 'skill') edit((s) => addSkillTo(s, dlg.worker, name));
              else applyWorker(dlgSlot, name);
            }
            host.close();
          }}
        />
      )}
    </div>
  );
}
