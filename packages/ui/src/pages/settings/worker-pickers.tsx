import { useId, useMemo, useState } from 'react';
import { CheckIcon, PlusIcon, SearchIcon } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { cn } from '@/lib/cn';
import { AGENT_LABELS, CHAT_AGENT, ROLE_DEFAULT } from '@/lib/flow';
import type { AgentOrSkill, MachineAgents } from '@/lib/types';

// The two pickers of the Steps tab: Add skill and Change (who does this checkpoint). Both change the page's form only; the page's
// Save bar writes.

/** Where an agent value of config.yml comes from, and what we know of it. */
export interface AgentInfo {
  /** The bare name (`planner`, or your own agent's name). */
  name: string;
  origin: 'shipline' | 'personal' | 'project' | 'missing';
  /** The project's name for a project agent. */
  project?: string;
  description: string;
  /** Can it open files (the Read tool)? An agent we can't find counts as able. */
  canRead: boolean;
}

/** Finds an agent value (`shipline:<name>`, or a bare name: yours first, then a project's) in the lists. */
export function findAgent(data: MachineAgents | undefined, value: string): AgentInfo {
  if (value.startsWith('shipline:')) {
    const name = value.slice(9);
    const a = data?.agents.find((x) => x.name === name);
    return {
      name,
      origin: 'shipline',
      description: a?.description ?? '',
      canRead: a?.canRead !== false,
    };
  }
  const mine = data?.personal.agents.find((x) => x.name === value);
  if (mine)
    return {
      name: value,
      origin: 'personal',
      description: mine.description,
      canRead: mine.canRead !== false,
    };
  for (const p of data?.projects ?? []) {
    const a = p.agents.find((x) => x.name === value);
    if (a)
      return {
        name: value,
        origin: 'project',
        project: p.name,
        description: a.description,
        canRead: a.canRead !== false,
      };
  }
  return { name: value, origin: 'missing', description: '', canRead: true };
}

// ---------- Add skill ----------

/** Search, your skills, then each project's. A project skill with the name of one of yours is off: yours is the one used. */
export function AddSkillDialog({
  worker,
  selected,
  data,
  canCreate,
  onAdd,
  onCreate,
  onClose,
  onCloseAutoFocus,
}: {
  /** Whose skills these are: "Builder at Build". */
  worker: string;
  selected: string[];
  data: MachineAgents | undefined;
  /** False on a phone: no Create new skill. */
  canCreate: boolean;
  onAdd: (name: string) => void;
  onCreate: () => void;
  onClose: () => void;
  onCloseAutoFocus: (e: Event) => void;
}) {
  const [query, setQuery] = useState('');
  const searchId = useId();
  const q = query.trim().toLowerCase();
  const mine = data?.personal.skills ?? [];
  const mineNames = useMemo(() => new Set(mine.map((s) => s.name)), [mine]);
  const match = (s: AgentOrSkill) =>
    !q || s.name.toLowerCase().includes(q) || s.description.toLowerCase().includes(q);
  const groups = [
    {
      key: 'personal',
      title: 'Your skills',
      hint: 'from ~/.claude/skills',
      project: null as string | null,
      skills: mine.filter(match),
    },
    ...(data?.projects ?? []).map((p) => ({
      key: p.id,
      title: p.name,
      hint: "this project's skills",
      project: p.name as string | null,
      skills: p.skills.filter(match),
    })),
  ].filter((g) => g.skills.length > 0);
  const none =
    (data?.personal.skills.length ?? 0) +
      (data?.projects.reduce((n, p) => n + p.skills.length, 0) ?? 0) ===
    0;

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] grid-rows-[auto_auto_minmax(0,1fr)_auto] sm:max-w-4xl"
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeader>
          <DialogTitle>Add a skill</DialogTitle>
          <DialogDescription>
            For {worker}. A skill belongs to this worker at this checkpoint only.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={searchId}>Search skills</Label>
          <div className="relative">
            <SearchIcon
              className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden
            />
            <Input
              id={searchId}
              autoFocus
              className="pl-8"
              placeholder="Name or what it does"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        </div>
        <div className="-mx-2 flex min-h-0 flex-col gap-4 overflow-y-auto px-2">
          {groups.length === 0 && (
            <p className="text-sm text-muted-foreground">
              {none
                ? 'No skills found in ~/.claude/skills or in your projects.'
                : 'No skill matches that.'}
            </p>
          )}
          {groups.map((g) => (
            <section key={g.key} aria-label={g.title} className="flex flex-col gap-1">
              <h3 className="text-xs font-medium text-muted-foreground">
                <span className="text-foreground">{g.title}</span> {g.hint}
              </h3>
              <ul className="grid gap-x-4 sm:grid-cols-2">
                {g.skills.map((s) => {
                  const added = selected.includes(s.name);
                  const shadowed = g.project !== null && mineNames.has(s.name);
                  return (
                    <li
                      key={s.name}
                      tabIndex={-1}
                      className="flex items-start gap-3 rounded-lg px-2 py-2 outline-none odd:bg-transparent data-[added=true]:bg-muted/60"
                      data-added={added}
                    >
                      <div className="flex min-w-0 flex-1 flex-col">
                        <span className="text-sm font-medium break-words">{s.name}</span>
                        {s.description && (
                          <span className="line-clamp-2 text-xs text-muted-foreground">
                            {s.description}
                          </span>
                        )}
                        {g.project !== null && !shadowed && (
                          <span className="text-xs text-muted-foreground">
                            Only applies in {g.project}.
                          </span>
                        )}
                        {shadowed && (
                          <span className="text-xs text-muted-foreground">
                            Your own skill with this name is used.
                          </span>
                        )}
                      </div>
                      {added ? (
                        <Badge variant="secondary" className="mt-0.5 gap-1">
                          <CheckIcon className="size-3" aria-hidden />
                          Added
                        </Badge>
                      ) : (
                        <Button
                          variant="outline"
                          size="sm"
                          className="max-md:h-11"
                          disabled={shadowed}
                          aria-label={`Add ${s.name} to ${worker}`}
                          onClick={(e) => {
                            // "Added" replaces the button: focus stays on the row, so Tab goes on from here.
                            e.currentTarget.closest('li')?.focus();
                            onAdd(s.name);
                          }}
                        >
                          Add
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
        <DialogFooter className="sm:items-center sm:justify-between">
          {canCreate ? (
            <Button variant="ghost" className="max-md:h-11" onClick={onCreate}>
              <PlusIcon aria-hidden />
              Create new skill
            </Button>
          ) : (
            <span />
          )}
          <Button className="max-md:h-11" onClick={onClose}>
            Done
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ---------- Change ----------

interface Option {
  /** The radio's value. */
  id: string;
  /** The config.yml value it writes (`null`: Shipline's agent of the role, or Claude with no agent at a custom checkpoint). */
  value: string | null;
  label: string;
  code?: string;
  description: string;
  canRead: boolean;
  canEdit: boolean;
  claude: boolean;
}

/** Whether these tools can change files (null or none: every tool). */
const canEditFiles = (tools: string[] | null | undefined) =>
  !tools?.length || tools.some((t) => ['Edit', 'Write', '*'].includes(t));

/**
 * Who does a checkpoint's piece of work. Claude only where it can do it (Plan, Build, a custom checkpoint). Choosing another
 * worker keeps the skills and puts the model back to the new worker's default: the dialog says so before Done.
 */
export function ChangeWorkerDialog({
  title,
  role,
  current,
  allowClaude,
  includeResearcher,
  data,
  skillCount,
  canCreate,
  onConfirm,
  onCreate,
  onClose,
  onCloseAutoFocus,
}: {
  /** "Change who does Build". */
  title: string;
  /** The agent role, or null for a custom checkpoint. */
  role: string | null;
  /** The agent value now: `chat`, `shipline:<name>`, your agent's name, or null (Claude at a custom checkpoint). */
  current: string | null;
  allowClaude: boolean;
  /** Research and custom checkpoints may use the researcher. */
  includeResearcher: boolean;
  data: MachineAgents | undefined;
  skillCount: number;
  canCreate: boolean;
  /** The value to write: `chat`, `shipline:<name>`, a bare name, or null. */
  onConfirm: (value: string | null) => void;
  onCreate: () => void;
  onClose: () => void;
  onCloseAutoFocus: (e: Event) => void;
}) {
  const base = useId();
  const jobDefault = role
    ? (data?.agents.find((a) => a.name === ROLE_DEFAULT[role])?.name ?? ROLE_DEFAULT[role])
    : null;
  const claudeValue = role ? CHAT_AGENT : null;

  const ship = (a: MachineAgents['agents'][number]): Option => ({
    id: `s:${a.name}`,
    value: role && a.name === jobDefault ? null : `shipline:${a.name}`,
    label: AGENT_LABELS[a.name] ?? a.name,
    code: a.name,
    description: a.description,
    canRead: a.canRead !== false,
    canEdit: canEditFiles(a.tools),
    claude: false,
  });
  const own = (a: AgentOrSkill): Option => ({
    id: `a:${a.name}`,
    value: a.name,
    label: a.name,
    description: a.description,
    canRead: a.canRead !== false,
    canEdit: canEditFiles(a.tools),
    claude: false,
  });
  const shipAgents = data?.agents ?? [];
  const visibleShip = shipAgents.filter(
    (a) => includeResearcher || a.name !== 'researcher' || a.name === jobDefault,
  );
  const jobAgent = role ? visibleShip.find((a) => a.name === jobDefault) : undefined;
  const otherShip = visibleShip.filter((a) => a !== jobAgent);

  const claude: Option = {
    id: 'claude',
    value: claudeValue,
    label: 'Claude',
    description: "Does this itself in the chat, with the chat's model.",
    canRead: true,
    canEdit: true,
    claude: true,
  };
  const sections: { key: string; title: string; options: Option[] }[] = [];
  if (allowClaude) sections.push({ key: 'claude', title: 'No agent', options: [claude] });
  if (jobAgent)
    sections.push({
      key: 'job',
      title: 'Made for this job',
      options: [ship(jobAgent)],
    });
  if ((data?.personal.agents.length ?? 0) > 0)
    sections.push({ key: 'mine', title: 'Your agents', options: data!.personal.agents.map(own) });
  for (const p of data?.projects ?? [])
    if (p.agents.length)
      sections.push({ key: `p-${p.id}`, title: p.name, options: p.agents.map(own) });
  if (otherShip.length)
    sections.push({
      key: 'other',
      title: role ? 'Other agents' : "Shipline's agents",
      options: otherShip.map(ship),
    });
  // An agent named in config.yml that no list has.
  const all = sections.flatMap((s) => s.options);
  const currentId = useMemo(() => {
    if (current === null || current === CHAT_AGENT) return allowClaude ? 'claude' : '';
    if (current.startsWith('shipline:')) return `s:${current.slice(9)}`;
    return `a:${current}`;
  }, [current, allowClaude]);
  if (currentId.startsWith('a:') && !all.some((o) => o.id === currentId))
    sections.push({
      key: 'missing',
      title: 'Named in config.yml',
      options: [
        {
          id: currentId,
          value: currentId.slice(2),
          label: `${currentId.slice(2)} (not found)`,
          description: 'No agent with this name in your agents or a project.',
          canRead: true,
          canEdit: true,
          claude: false,
        },
      ],
    });

  const [picked, setPicked] = useState(currentId);
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();
  const shown = sections
    .map((s) => ({
      ...s,
      options: s.options.filter(
        (o) =>
          !q || [o.label, o.code ?? '', o.description].some((t) => t.toLowerCase().includes(q)),
      ),
    }))
    .filter((s) => s.options.length > 0);
  const option = sections.flatMap((s) => s.options).find((o) => o.id === picked);
  const changed = picked !== currentId;
  const skillText =
    skillCount === 0
      ? null
      : skillCount === 1
        ? 'The skill here stays with the checkpoint.'
        : `The ${skillCount} skills here stay with the checkpoint.`;

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] grid-rows-[auto_auto_minmax(0,1fr)_auto_auto] sm:max-w-4xl"
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>Nothing is saved until you press Save on the page.</DialogDescription>
        </DialogHeader>
        <div className="relative">
          <SearchIcon
            className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <Input
            aria-label="Search agents"
            className="pl-8"
            placeholder="Search agents"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
        <div className="-mx-2 min-h-0 sm:h-[23rem] overflow-y-auto px-2">
          {shown.length === 0 && (
            <p className="text-sm text-muted-foreground">No agent matches that.</p>
          )}
          <RadioGroup
            value={picked}
            onValueChange={setPicked}
            aria-label={title}
            className="gap-x-4 gap-y-3 sm:grid-cols-2"
          >
            {shown.map((s) => (
              // Claude and the agent made for the job share the first row; the other groups are two columns each.
              <section
                key={s.key}
                aria-label={s.title}
                className={cn(
                  'grid content-start gap-x-4 gap-y-1',
                  !(allowClaude && jobAgent && ['claude', 'job'].includes(s.key)) &&
                    'sm:col-span-2 sm:grid-cols-2',
                )}
              >
                <h3 className="col-span-full text-xs font-medium text-muted-foreground">
                  {s.title}
                </h3>
                {s.options.map((o) => {
                  const id = `${base}-${o.id}`;
                  return (
                    <div
                      key={o.id}
                      className="flex min-w-0 items-start gap-3 rounded-lg px-2 py-1.5 has-data-checked:bg-muted/60 max-md:min-h-11"
                    >
                      <RadioGroupItem value={o.id} id={id} className="mt-0.5" />
                      <Label
                        htmlFor={id}
                        className="flex min-w-0 flex-1 flex-col items-start gap-0.5"
                      >
                        <span className="flex w-full flex-wrap items-center gap-x-2">
                          <span>{o.label}</span>
                          {o.code && (
                            <span className="font-mono text-xs font-normal text-muted-foreground">
                              {o.code}
                            </span>
                          )}
                          {role === 'build' && !o.canEdit && (
                            <span className="text-xs font-normal text-enf-warn">
                              Can&apos;t edit files
                            </span>
                          )}
                          {o.id === currentId && (
                            <Badge variant="outline" className="ml-auto font-normal">
                              Current
                            </Badge>
                          )}
                        </span>
                        {o.description && (
                          <span
                            className="block w-full truncate text-xs font-normal text-muted-foreground"
                            title={o.description}
                          >
                            {o.description}
                          </span>
                        )}
                        {!o.canRead && (
                          <span className="text-xs font-normal text-muted-foreground">
                            Can&apos;t read files, so it is not given skills.
                          </span>
                        )}
                      </Label>
                    </div>
                  );
                })}
              </section>
            ))}
          </RadioGroup>
        </div>
        <div className="text-xs text-muted-foreground">
          <p>
            {option?.claude
              ? "Claude uses the chat's model here; there is nothing to choose."
              : "Changing the agent puts the model back to the new one's default."}
            {skillText && ` ${skillText}`}
          </p>
          {changed && option && !option.canRead && skillCount > 0 && (
            <p role="status" className="mt-1 font-medium text-enf-warn">
              This agent can&apos;t read files, so its skills are not used. You can still save.
            </p>
          )}
        </div>
        <DialogFooter className="sm:items-center sm:justify-between">
          {canCreate ? (
            <Button variant="ghost" className="max-md:h-11" onClick={onCreate}>
              <PlusIcon aria-hidden />
              Create new agent
            </Button>
          ) : (
            <span />
          )}
          <div className="flex flex-col-reverse gap-2 sm:flex-row">
            <Button variant="outline" className="max-md:h-11" onClick={onClose}>
              Cancel
            </Button>
            <Button
              className="max-md:h-11"
              onClick={() => (changed && option ? onConfirm(option.value) : onClose())}
            >
              Done
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
