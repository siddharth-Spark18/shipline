import { useId, useMemo, useState, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { BotIcon, CopyIcon, PencilIcon, PlusIcon, SparklesIcon, Trash2Icon } from 'lucide-react';
import { toast } from 'sonner';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { ChangesView } from '@/components/changes-view';
import {
  CreateItemDialog,
  DeleteItemDialog,
  EditItemDialog,
  useDialogHost,
} from '@/pages/settings/library-editor';
import { findAgent } from '@/pages/settings/worker-pickers';
import { FileNotes, isError, previewChanges } from '@/pages/setup/save-dialog';
import { ApiError, api } from '@/lib/api';
import { queryKeys } from '@/lib/events';
import {
  CHAT_AGENT,
  agentName,
  agentUses,
  queueSkill,
  skillSlots,
  skillUses,
  slotAgent,
  slotSkills,
  type Slot,
} from '@/lib/flow';
import { isLocalBrowser } from '@/lib/queries';
import { settingsStepsHash } from '@/lib/routes';
import type {
  AgentsChange,
  ConfigModel,
  LibraryKind,
  MachineAgents,
  SetupData,
  StepsModel,
} from '@/lib/types';

const agentPath = (name: string) => `.claude/agents/${name}.md`;

/**
 * Setup > Agents & skills. Shipline's agents are added or removed through their own
 * preview-and-confirm save (POST /api/setup/agents); the repo's skills go into the config.yml
 * draft and are saved with the page's usual "Review and save".
 */
export function AgentsSkills({
  data,
  config,
  onConfigChange,
  readOnly,
  hasOtherEdits,
  onReload,
}: {
  data: SetupData;
  config: ConfigModel | null;
  onConfigChange: (model: ConfigModel) => void;
  readOnly: boolean;
  /** The page has unsaved edits that a reload after saving agents would discard. */
  hasOtherEdits: boolean;
  onReload: () => void;
}) {
  const queryClient = useQueryClient();
  // Desired state per Shipline agent, only where it differs from what is on disk.
  const [want, setWant] = useState<Record<string, boolean>>({});
  const [open, setOpen] = useState(false);

  const agents = data.agents.shipline;
  const isOn = (a: SetupData['agents']['shipline'][number]) => a.installed && !a.excluded;
  const own = (a: SetupData['agents']['shipline'][number]) => a.installed && a.excluded;

  const change = useMemo<AgentsChange | null>(() => {
    const add: string[] = [];
    const remove: string[] = [];
    for (const a of agents) {
      const w = want[a.name];
      if (w === undefined || w === isOn(a)) continue;
      (w ? add : remove).push(a.name);
    }
    if (add.length === 0 && remove.length === 0) return null;
    const baseHashes: Record<string, string | null> = {};
    for (const a of agents) {
      if (add.includes(a.name) || remove.includes(a.name)) baseHashes[agentPath(a.name)] = a.hash;
    }
    return {
      ...(add.length ? { add } : {}),
      ...(remove.length ? { remove } : {}),
      baseVersionHash: data.versionHash,
      baseHashes,
    };
  }, [agents, want, data.versionHash]);

  const preview = useMutation({
    mutationFn: (req: AgentsChange) => api.agentsPreview(req),
    onSuccess: () => setOpen(true),
  });
  const apply = useMutation({
    mutationFn: (req: AgentsChange) => api.agentsApply(req),
    onSuccess: async () => {
      setOpen(false);
      setWant({});
      toast.success('Saved. Commit these files so teammates get the change.');
      await queryClient.invalidateQueries({ queryKey: queryKeys.setup });
      await queryClient.invalidateQueries({ queryKey: queryKeys.tasks });
    },
  });

  const setAgent = (name: string, on: boolean, current: boolean) =>
    setWant((w) => {
      const next = { ...w };
      if (on === current) delete next[name];
      else next[name] = on;
      return next;
    });

  // --- skills ---
  const selected = config?.skills ?? [];
  const missing = selected.filter((s) => !data.skills.repo.includes(s));
  const setSkills = (names: string[]) => {
    if (!config) return;
    const next = { ...config };
    if (names.length === 0) delete next.skills;
    else next.skills = names;
    onConfigChange(next);
  };

  const previewData = preview.data;
  const applyError = apply.error;
  const conflict = applyError instanceof ApiError && applyError.status === 409;
  const previewHasErrors = !!previewData?.files.some((f) => f.errors.some(isError));

  return (
    <div className="flex flex-col gap-6">
      <h2 className="text-sm font-medium">Agents &amp; skills</h2>

      <section className="flex flex-col gap-3" aria-labelledby="agents-heading">
        <div>
          <h3 id="agents-heading" className="text-sm font-medium">
            Shipline agents
          </h3>
          <p className="text-xs text-muted-foreground">
            Installed into .claude/agents. Removing one keeps it out of this repo, including after
            an upgrade.
          </p>
        </div>
        <ul className="flex flex-col divide-y rounded-lg border bg-card">
          {agents.map((a) => {
            const w = want[a.name];
            const current = isOn(a);
            const checked = w ?? current;
            const id = `agent-${a.name}`;
            return (
              <li key={a.name} className="flex flex-wrap items-center gap-3 px-3 py-2">
                {own(a) ? (
                  <>
                    <span className="font-mono text-sm">{a.name}</span>
                    {w ? (
                      <Badge variant="secondary">Will be replaced by Shipline's</Badge>
                    ) : (
                      <Badge variant="outline">Your own agent</Badge>
                    )}
                    <Button
                      variant="outline"
                      size="xs"
                      className="ml-auto"
                      disabled={readOnly}
                      onClick={() => setAgent(a.name, !w, false)}
                    >
                      {w ? 'Keep yours' : "Use Shipline's version"}
                    </Button>
                  </>
                ) : (
                  <>
                    <Switch
                      id={id}
                      checked={checked}
                      disabled={readOnly}
                      onCheckedChange={(on) => setAgent(a.name, on, current)}
                    />
                    <Label htmlFor={id} className="font-mono">
                      {a.name}
                    </Label>
                    <span className="ml-auto text-xs text-muted-foreground">
                      {w === undefined
                        ? current
                          ? 'Installed'
                          : 'Not installed'
                        : checked
                          ? 'Will be added'
                          : 'Will be removed'}
                    </span>
                  </>
                )}
              </li>
            );
          })}
        </ul>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            size="sm"
            disabled={!change || readOnly || preview.isPending}
            onClick={() => change && preview.mutate(change)}
          >
            {preview.isPending ? 'Preparing preview...' : 'Review and save agents'}
          </Button>
          {change && (
            <Button variant="outline" size="sm" onClick={() => setWant({})}>
              Undo
            </Button>
          )}
          {change && hasOtherEdits && (
            <span className="text-xs text-muted-foreground">
              Saving agents reloads the files from disk and discards your other unsaved edits on
              this page.
            </span>
          )}
        </div>
        {preview.error && !open && (
          <p className="text-sm text-destructive">{preview.error.message}</p>
        )}
      </section>

      <section className="flex flex-col gap-3" aria-labelledby="skills-heading">
        <div>
          <h3 id="skills-heading" className="text-sm font-medium">
            Your skills
          </h3>
          <p className="text-xs text-muted-foreground">
            Skills from this repo's .claude/skills. The ones you tick are listed at every step, so
            Claude knows it can use them. Saved in config.yml with Review and save at the top.
          </p>
        </div>
        {!config ? (
          <p className="text-sm text-muted-foreground">
            config.yml does not parse, so skills can't be edited here.
          </p>
        ) : data.skills.repo.length === 0 && missing.length === 0 ? (
          <p className="text-sm text-muted-foreground">This repo has no skills of its own.</p>
        ) : (
          <ul className="flex flex-col divide-y rounded-lg border bg-card">
            {[...data.skills.repo, ...missing].map((name) => {
              const isMissing = missing.includes(name);
              const id = `skill-${name}`;
              return (
                <li key={name} className="flex items-center gap-3 px-3 py-2">
                  <Checkbox
                    id={id}
                    checked={selected.includes(name)}
                    disabled={readOnly}
                    onCheckedChange={(on) =>
                      setSkills(on ? [...selected, name] : selected.filter((s) => s !== name))
                    }
                  />
                  <Label htmlFor={id} className="font-mono">
                    {name}
                  </Label>
                  {isMissing && (
                    <span className="text-xs text-enf-warn">
                      No .claude/skills/{name} folder in this repo
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <Dialog
        open={open}
        onOpenChange={(o) => {
          setOpen(o);
          if (!o) {
            apply.reset();
            preview.reset();
          }
        }}
      >
        <DialogContent className="sm:max-w-4xl">
          <DialogHeader>
            <DialogTitle>Review agent changes</DialogTitle>
            <DialogDescription>
              Nothing is written until you save. Shipline never commits for you.
            </DialogDescription>
          </DialogHeader>
          <ScrollArea className="max-h-[60vh]">
            <div className="flex flex-col gap-4 pr-3">
              {previewData && <FileNotes files={previewData.files} />}
              {previewData && (
                <ChangesView changes={previewChanges(previewData.files)} defaultExpanded />
              )}
              {previewData && (
                <details className="text-xs">
                  <summary className="cursor-pointer text-muted-foreground">
                    VERSION file after saving
                  </summary>
                  <pre className="mt-1 overflow-auto rounded-md border bg-muted p-2 font-mono">
                    {JSON.stringify(previewData.version.after, null, 2)}
                  </pre>
                </details>
              )}
              {conflict && (
                <Alert variant="destructive">
                  <AlertTitle>Files changed on disk</AlertTitle>
                  <AlertDescription>
                    An agent file or VERSION was changed outside this page, so nothing was written.
                    Reload to see the current files; your edits on this page will be discarded.
                    <div className="mt-2">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setOpen(false);
                          apply.reset();
                          setWant({});
                          onReload();
                        }}
                      >
                        Reload from disk
                      </Button>
                    </div>
                  </AlertDescription>
                </Alert>
              )}
              {applyError && !conflict && (
                <Alert variant="destructive">
                  <AlertTitle>Save failed</AlertTitle>
                  <AlertDescription>{applyError.message}</AlertDescription>
                </Alert>
              )}
            </div>
          </ScrollArea>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={!change || !previewData || previewHasErrors || apply.isPending || readOnly}
              onClick={() => change && apply.mutate(change)}
            >
              {apply.isPending ? 'Saving...' : 'Save'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ---------- Settings > Agents & skills: the library ----------

type LibDlg =
  | { kind: 'create'; what: LibraryKind }
  | { kind: 'duplicate'; name: string }
  | {
      kind: 'edit';
      what: LibraryKind;
      scope: string;
      scopeName: string | null;
      name: string;
      usedWithSkills: boolean;
    }
  | { kind: 'delete'; what: LibraryKind; scope: string; name: string; inUse: boolean }
  | { kind: 'add'; skill: string };

/** One card of the grid: a name, where it comes from, what it does, where it is used, and its actions. */
function LibraryCard({
  name,
  badge,
  description,
  usage,
  actions,
  icon,
}: {
  name: string;
  badge: string;
  description: string;
  usage: ReactNode;
  actions?: ReactNode;
  icon: ReactNode;
}) {
  return (
    <li className="flex min-w-0 flex-col gap-3 rounded-2xl bg-muted/50 p-4 text-sm">
      <div className="flex items-center gap-2">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-background text-muted-foreground ring-1 ring-foreground/5">
          {icon}
        </span>
        <span className="min-w-0 flex-1 font-mono font-medium wrap-anywhere">{name}</span>
        <Badge variant="outline" className="max-w-[40%] shrink-0 font-normal">
          <span className="truncate">{badge}</span>
        </Badge>
      </div>
      {description ? (
        <p className="line-clamp-3 text-xs text-muted-foreground" title={description}>
          {description}
        </p>
      ) : (
        <p className="text-xs text-muted-foreground">No description.</p>
      )}
      <div className="flex flex-1 flex-col gap-0.5 text-xs">{usage}</div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </li>
  );
}

/** The "Add to a checkpoint" dialog: which worker, then the Steps tab opens with the skill added and unsaved. */
function AddToCheckpointDialog({
  skill,
  steps,
  data,
  onPick,
  onClose,
  onCloseAutoFocus,
}: {
  skill: string;
  steps: StepsModel | null;
  data: MachineAgents;
  onPick: (slot: Slot) => void;
  onClose: () => void;
  onCloseAutoFocus: (e: Event) => void;
}) {
  const options = skillSlots(steps);
  const [key, setKey] = useState(options.find((s) => s.key === 'build')?.key ?? options[0].key);
  const id = useId();
  const label = (s: Slot) => {
    const v = slotAgent(steps, s);
    const who = agentName(v);
    const place =
      s.title === s.checkpointName || !s.role
        ? s.checkpointName
        : `${s.title} at ${s.checkpointName}`;
    const noRead = v && v !== CHAT_AGENT && !findAgent(data, v).canRead;
    return `${who} at ${place}${noRead ? " (can't read files)" : ''}`;
  };
  const chosen = options.find((s) => s.key === key) ?? options[0];
  const already = slotSkills(steps, chosen.key).includes(skill);
  const v = slotAgent(steps, chosen);
  const noRead = !!v && v !== CHAT_AGENT && !findAgent(data, v).canRead;
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent onCloseAutoFocus={onCloseAutoFocus}>
        <DialogHeader>
          <DialogTitle>
            Add <span className="font-mono">{skill}</span> to a checkpoint
          </DialogTitle>
          <DialogDescription>
            Which worker should use it? The Steps tab opens with it added; nothing is saved until
            you press Save there.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={id}>Worker</Label>
          <Select value={key} onValueChange={setKey}>
            <SelectTrigger id={id} className="w-full max-md:h-11">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {options.map((s) => (
                <SelectItem key={s.key} value={s.key}>
                  {label(s)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {already && <p className="text-xs text-muted-foreground">It is already there.</p>}
          {noRead && (
            <p className="text-xs text-muted-foreground">
              This agent can&apos;t read files, so it would not use the skill.
            </p>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" className="max-md:h-11" onClick={onClose}>
            Cancel
          </Button>
          <Button className="max-md:h-11" disabled={noRead} onClick={() => onPick(chosen)}>
            Open Steps
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Settings > Agents & skills: the library. Each agent says where it works and which skills it has there; each skill says who
 * uses it and where, or "Not used yet" with "Add to a checkpoint". Shipline's own are read only (duplicate one to make it yours);
 * your own can be created, edited and deleted. A paired phone sees the lists and can add a skill to a checkpoint, nothing else.
 * "Used at" comes from the saved settings.
 */
export function AgentsLibrary({
  data,
  steps,
  settingsDirty,
  navigate,
}: {
  data: MachineAgents;
  /** The saved `steps:` (null: none or unreadable). */
  steps: StepsModel | null;
  /** The Steps form has unsaved changes: Delete is off. */
  settingsDirty: boolean;
  navigate: (hash: string) => void;
}) {
  const host = useDialogHost<LibDlg>();
  const [tab, setTab] = useState<'agents' | 'skills'>('agents');
  const canWrite = isLocalBrowser();
  const canDelete = canWrite && data.canDelete === true;

  type Entry = {
    name: string;
    description: string;
    badge: string;
    /** `shipline`, `personal` or a project id. */
    scope: string;
    scopeName: string | null;
  };
  const projectEntries = (kind: 'agents' | 'skills'): Entry[] =>
    data.projects.flatMap((p) =>
      p[kind].map((i) => ({
        name: i.name,
        description: i.description,
        badge: `Project: ${p.name}`,
        scope: p.id,
        scopeName: p.name,
      })),
    );
  const agents: Entry[] = [
    ...data.agents.map((a) => ({
      name: a.name,
      description: a.description,
      badge: "Shipline's",
      scope: 'shipline',
      scopeName: null,
    })),
    ...data.personal.agents.map((a) => ({
      name: a.name,
      description: a.description,
      badge: 'Yours',
      scope: 'personal',
      scopeName: null,
    })),
    ...projectEntries('agents'),
  ];
  const skills: Entry[] = [
    ...data.skills.map((a) => ({
      name: a.name,
      description: a.description,
      badge: "Shipline's",
      scope: 'shipline',
      scopeName: null,
    })),
    ...data.personal.skills.map((a) => ({
      name: a.name,
      description: a.description,
      badge: 'Yours',
      scope: 'personal',
      scopeName: null,
    })),
    ...projectEntries('skills'),
  ];
  const ownSkills = skills.filter((s) => s.scope !== 'shipline');

  const agentCard = (a: Entry) => {
    const shipline = a.scope === 'shipline';
    const uses = agentUses(steps, a.name, shipline);
    const skillsHere = Array.from(new Set(uses.flatMap((u) => u.skills)));
    return (
      <LibraryCard
        key={`${a.scope}:${a.name}`}
        name={a.name}
        badge={a.badge}
        description={a.description}
        icon={<BotIcon className="size-4" aria-hidden />}
        usage={
          uses.length === 0 ? (
            <>
              <span className="text-muted-foreground">Works at</span>
              <span>Not used yet</span>
            </>
          ) : (
            <>
              <span className="text-muted-foreground">Works at</span>
              {uses.map((u) => (
                <span key={u.worker}>
                  {u.checkpoint}, as {u.title === u.checkpoint ? u.as : u.title}
                </span>
              ))}
              <span className="text-muted-foreground">
                {skillsHere.length ? `Skills there: ${skillsHere.join(', ')}` : 'No skills there'}
              </span>
            </>
          )
        }
        actions={
          !canWrite ? undefined : shipline ? (
            <Button
              variant="outline"
              size="sm"
              className="max-md:h-11"
              aria-label={`Duplicate as your own: ${a.name}`}
              onClick={() => host.open({ kind: 'duplicate', name: a.name })}
            >
              <CopyIcon aria-hidden />
              Duplicate as your own
            </Button>
          ) : (
            <>
              <Button
                variant="outline"
                size="sm"
                className="max-md:h-11"
                aria-label={`Edit ${a.name}`}
                onClick={() =>
                  host.open({
                    kind: 'edit',
                    what: 'agent',
                    scope: a.scope,
                    scopeName: a.scopeName,
                    name: a.name,
                    usedWithSkills: skillsHere.length > 0,
                  })
                }
              >
                <PencilIcon aria-hidden />
                Edit
              </Button>
              {canDelete && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-destructive max-md:h-11"
                  aria-label={`Delete ${a.name}`}
                  onClick={() =>
                    host.open({
                      kind: 'delete',
                      what: 'agent',
                      scope: a.scope,
                      name: a.name,
                      inUse: uses.length > 0,
                    })
                  }
                >
                  <Trash2Icon aria-hidden />
                  Delete
                </Button>
              )}
            </>
          )
        }
      />
    );
  };

  const skillCard = (s: Entry) => {
    const shipline = s.scope === 'shipline';
    const uses = shipline ? [] : skillUses(steps, s.name);
    // The personal skill is the one used: a project's copy with its name is never read.
    const shadowed =
      s.scopeName !== null && data.personal.skills.some((mine) => mine.name === s.name);
    return (
      <LibraryCard
        key={`${s.scope}:${s.name}`}
        name={s.name}
        badge={s.badge}
        description={s.description}
        icon={<SparklesIcon className="size-4" aria-hidden />}
        usage={
          shipline ? (
            <span className="text-muted-foreground">Part of Shipline&apos;s workflow.</span>
          ) : shadowed ? (
            <>
              <span className="text-muted-foreground">Used by</span>
              <span>Not used: your own skill with this name is used.</span>
            </>
          ) : uses.length === 0 ? (
            <>
              <span className="text-muted-foreground">Used by</span>
              <span>Not used yet</span>
            </>
          ) : (
            <>
              <span className="text-muted-foreground">Used by</span>
              {uses.map((u) => (
                <span key={u.worker}>
                  {u.as} at {u.checkpoint}
                  {u.title !== u.checkpoint && u.title !== u.as ? ` (${u.title})` : ''}
                </span>
              ))}
            </>
          )
        }
        actions={
          shipline ? undefined : (
            <>
              {uses.length === 0 && !shadowed && (
                <Button
                  variant="outline"
                  size="sm"
                  className="max-md:h-11"
                  aria-label={`Add to a checkpoint: ${s.name}`}
                  onClick={() => host.open({ kind: 'add', skill: s.name })}
                >
                  <PlusIcon aria-hidden />
                  Add to a checkpoint
                </Button>
              )}
              {canWrite && (
                <Button
                  variant="outline"
                  size="sm"
                  className="max-md:h-11"
                  aria-label={`Edit ${s.name}`}
                  onClick={() =>
                    host.open({
                      kind: 'edit',
                      what: 'skill',
                      scope: s.scope,
                      scopeName: s.scopeName,
                      name: s.name,
                      usedWithSkills: false,
                    })
                  }
                >
                  <PencilIcon aria-hidden />
                  Edit
                </Button>
              )}
              {canDelete && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="text-destructive max-md:h-11"
                  aria-label={`Delete ${s.name}`}
                  onClick={() =>
                    host.open({
                      kind: 'delete',
                      what: 'skill',
                      scope: s.scope,
                      name: s.name,
                      inUse: uses.length > 0,
                    })
                  }
                >
                  <Trash2Icon aria-hidden />
                  Delete
                </Button>
              )}
            </>
          )
        }
      />
    );
  };

  const dlg = host.dlg;
  return (
    <div className="flex flex-col gap-4">
      <Tabs value={tab} onValueChange={(v) => setTab(v as 'agents' | 'skills')}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <TabsList aria-label="Agents or skills" className="max-md:h-11">
            <TabsTrigger value="agents" className="text-foreground/75 max-md:h-10">
              Agents
            </TabsTrigger>
            <TabsTrigger value="skills" className="text-foreground/75 max-md:h-10">
              Skills
            </TabsTrigger>
          </TabsList>
          {canWrite && (
            <div className="flex gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => host.open({ kind: 'create', what: 'skill' })}
              >
                <PlusIcon aria-hidden />
                New skill
              </Button>
              <Button size="sm" onClick={() => host.open({ kind: 'create', what: 'agent' })}>
                <PlusIcon aria-hidden />
                New agent
              </Button>
            </div>
          )}
        </div>
        <TabsContent value="agents" className="mt-3">
          <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{agents.map(agentCard)}</ul>
        </TabsContent>
        <TabsContent value="skills" className="mt-3 flex flex-col gap-3">
          {ownSkills.length === 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-muted/50 p-4 text-sm">
              <p className="text-muted-foreground">You have no skills of your own yet.</p>
              {canWrite && (
                <Button size="sm" onClick={() => host.open({ kind: 'create', what: 'skill' })}>
                  <PlusIcon aria-hidden />
                  New skill
                </Button>
              )}
            </div>
          )}
          <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{skills.map(skillCard)}</ul>
        </TabsContent>
      </Tabs>

      {canWrite && dlg?.kind === 'create' && (
        <CreateItemDialog
          kind={dlg.what}
          data={data}
          onClose={host.close}
          onCloseAutoFocus={host.onCloseAutoFocus}
          onCreated={() => host.close()}
        />
      )}
      {canWrite && dlg?.kind === 'duplicate' && (
        <CreateItemDialog
          kind="agent"
          data={data}
          duplicateOf={dlg.name}
          onClose={host.close}
          onCloseAutoFocus={host.onCloseAutoFocus}
          onCreated={() => host.close()}
        />
      )}
      {canWrite && dlg?.kind === 'edit' && (
        <EditItemDialog
          kind={dlg.what}
          scope={dlg.scope}
          scopeName={dlg.scopeName}
          name={dlg.name}
          usedWithSkills={dlg.usedWithSkills}
          onClose={host.close}
          onCloseAutoFocus={host.onCloseAutoFocus}
        />
      )}
      {canDelete && dlg?.kind === 'delete' && (
        <DeleteItemDialog
          kind={dlg.what}
          scope={dlg.scope}
          name={dlg.name}
          inUse={dlg.inUse}
          settingsDirty={settingsDirty}
          onClose={host.close}
          onCloseAutoFocus={host.onCloseAutoFocus}
        />
      )}
      {dlg?.kind === 'add' && (
        <AddToCheckpointDialog
          skill={dlg.skill}
          steps={steps}
          data={data}
          onClose={host.close}
          onCloseAutoFocus={host.onCloseAutoFocus}
          onPick={(slot) => {
            queueSkill(slot.key, (dlg as { skill: string }).skill);
            host.close();
            navigate(settingsStepsHash(slot.checkpoint));
          }}
        />
      )}
    </div>
  );
}
