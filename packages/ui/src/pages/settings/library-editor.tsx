import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangleIcon, Loader2Icon, SparklesIcon } from 'lucide-react';
import { toast } from 'sonner';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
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
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { Field } from '@/components/field';
import { ApiError, api } from '@/lib/api';
import { cn } from '@/lib/cn';
import type {
  LibraryDeletePlan,
  LibraryItem,
  LibraryKind,
  LibrarySaveBody,
  MachineAgents,
  ToolGroup,
} from '@/lib/types';

// Create, edit and delete one agent or skill of your own (Settings > Workflow > Steps pickers and Settings > Agents & skills).
// Every call here is laptop only: the pages never show these dialogs on a paired phone. Text from a file or from Claude is only
// ever rendered as text.

type ModelValue = 'opus' | 'sonnet' | 'haiku';
const MODELS: { value: ModelValue; label: string }[] = [
  { value: 'opus', label: 'Opus' },
  { value: 'sonnet', label: 'Sonnet' },
  { value: 'haiku', label: 'Haiku' },
];
const DEFAULT_MODEL = 'default';

const TOOL_BOXES: { id: ToolGroup; label: string; note?: string }[] = [
  { id: 'read', label: 'Can read files' },
  { id: 'edit', label: 'Can edit files' },
  {
    id: 'run',
    label: 'Can run commands',
    note: 'It can do what Claude can do in that chat.',
  },
  { id: 'web', label: 'Can use the web' },
];

const DRAFT_MIN = 10;
const DRAFT_MAX = 2000;

const noun = (kind: LibraryKind) => (kind === 'agent' ? 'agent' : 'skill');

/** Where a new or edited item lives, in words: `scope` is `personal` or a project's name. */
const folderOf = (kind: LibraryKind, projectName: string | null) =>
  projectName
    ? `${projectName}'s .claude/${kind === 'agent' ? 'agents' : 'skills'}`
    : `~/.claude/${kind === 'agent' ? 'agents' : 'skills'}`;

// ---------- keeping focus ----------

/**
 * One dialog open at a time, with focus going back to what opened the first one. A dialog that is swapped for another (a picker
 * for the create dialog) keeps the same opener. Give each dialog `onCloseAutoFocus` from here.
 */
export function useDialogHost<T>() {
  const [dlg, setDlg] = useState<T | null>(null);
  const current = useRef<T | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    current.current = dlg;
  }, [dlg]);
  const open = useCallback((next: T) => {
    if (current.current === null) {
      const el = document.activeElement;
      opener.current = el instanceof HTMLElement && el !== document.body ? el : null;
    }
    current.current = next;
    setDlg(next);
  }, []);
  const close = useCallback(() => {
    current.current = null;
    setDlg(null);
  }, []);
  const onCloseAutoFocus = useCallback((e: Event) => {
    e.preventDefault();
    if (current.current !== null) return;
    const el = opener.current;
    opener.current = null;
    // What opened it may be gone (a deleted item, another page): the page itself, never nowhere.
    if (el && el.isConnected) el.focus();
    else document.getElementById('main-content')?.focus();
  }, []);
  return { dlg, open, close, onCloseAutoFocus };
}

/** A dialog that opens while it loads: focus starts on the dialog, not on its Close button. */
const focusDialog = (e: Event) => {
  e.preventDefault();
  if (e.currentTarget instanceof HTMLElement) e.currentTarget.focus();
};

// ---------- shared form parts ----------

/** The four "What can it do?" boxes. */
function AbilityBoxes({
  value,
  onChange,
  error,
}: {
  value: ToolGroup[];
  onChange: (v: ToolGroup[]) => void;
  error?: string;
}) {
  const base = useId();
  return (
    <fieldset className="flex flex-col gap-2" aria-describedby={error ? `${base}-err` : undefined}>
      <legend className="mb-1 text-sm leading-none font-medium">What can it do?</legend>
      <div className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
        {TOOL_BOXES.map((t) => (
          <div key={t.id} className="flex flex-col gap-0.5">
            <div className="flex min-h-9 items-center gap-2 max-md:min-h-11">
              <Checkbox
                id={`${base}-${t.id}`}
                checked={value.includes(t.id)}
                onCheckedChange={(c) =>
                  onChange(c === true ? [...value, t.id] : value.filter((x) => x !== t.id))
                }
              />
              <Label htmlFor={`${base}-${t.id}`} className="font-normal">
                {t.label}
              </Label>
            </div>
            {t.note && <p className="pl-6 text-xs text-muted-foreground">{t.note}</p>}
          </div>
        ))}
      </div>
      {error && (
        <p id={`${base}-err`} role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </fieldset>
  );
}

/** The model of an agent's file: a family, or none (the chat's). */
function ModelField({
  value,
  onChange,
}: {
  value: ModelValue | null;
  onChange: (v: ModelValue | null) => void;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>Model</Label>
      <Select
        value={value ?? DEFAULT_MODEL}
        onValueChange={(v) => onChange(v === DEFAULT_MODEL ? null : (v as ModelValue))}
      >
        <SelectTrigger id={id} className="w-full max-w-56">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={DEFAULT_MODEL}>Not set (the chat&apos;s model)</SelectItem>
          {MODELS.map((m) => (
            <SelectItem key={m.value} value={m.value}>
              {m.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

/** What the server's error says, for a field it names (`details.field`). */
function fieldOf(e: unknown): string | null {
  if (!(e instanceof ApiError)) return null;
  const d = e.details as { field?: unknown } | undefined;
  return d && typeof d.field === 'string' ? d.field : null;
}

const draftMessage = (e: unknown): string => {
  if (!(e instanceof ApiError)) return 'Something went wrong. Try again.';
  switch (e.code) {
    case 'claude-missing':
      return "Claude isn't available on this Mac.";
    case 'draft-signed-out':
    case 'claude-signed-out':
      return 'Claude is signed out. Sign in, then try again.';
    case 'draft-limit':
      return 'Your Claude usage limit is reached. Try again later, or write it yourself.';
    case 'draft-timeout':
      return 'Claude took too long.';
    case 'draft-unreadable':
      return "Claude's answer could not be read.";
    case 'draft-busy':
      return 'A draft is already being written.';
    default:
      // Shown before another sentence; the server's messages have no full stop.
      return /[.!?]$/.test(e.message) ? e.message : `${e.message}.`;
  }
};

/** One note under the instructions: where the file goes, or that it is a link. */
function WhereNote({
  link,
  realFile,
  project,
  editing = false,
}: {
  link?: boolean;
  realFile?: string | null;
  project: boolean;
  editing?: boolean;
}) {
  return (
    <>
      {link && realFile && (
        <p className="text-xs text-muted-foreground">
          This is a link to <span className="font-mono break-all">{realFile}</span>. Saving changes
          the original.
        </p>
      )}
      {project && (
        <p className="text-xs text-muted-foreground">
          {editing
            ? 'This changes a file in the project, for you to commit.'
            : 'This adds a file to the project, for you to commit.'}
        </p>
      )}
    </>
  );
}

// ---------- create ----------

type Stage = 'loading' | 'describe' | 'drafting' | 'review';

interface FormState {
  name: string;
  description: string;
  text: string;
  tools: ToolGroup[];
  model: ModelValue | null;
}

/**
 * New skill or agent: describe it, Claude drafts it (or you write it yourself), then review and save. Nothing is written before
 * Save. `duplicateOf` opens the review form filled in from one of Shipline's agents (saved for all projects only).
 */
export function CreateItemDialog({
  kind,
  data,
  useFor,
  duplicateOf,
  onClose,
  onCloseAutoFocus,
  onCreated,
}: {
  kind: LibraryKind;
  data: MachineAgents | undefined;
  /** The worker this item is made for: a box offers to use it there ("Code review at Verify"). */
  useFor?: string;
  duplicateOf?: string;
  onClose: () => void;
  onCloseAutoFocus: (e: Event) => void;
  onCreated: (made: { kind: LibraryKind; name: string; use: boolean }) => void;
}) {
  const queryClient = useQueryClient();
  const [stage, setStage] = useState<Stage>(duplicateOf ? 'loading' : 'describe');
  const [description, setDescription] = useState('');
  const [where, setWhere] = useState<'personal' | 'project'>('personal');
  const projects = (data?.projects ?? []).filter((p) => p.id);
  const [projectId, setProjectId] = useState(projects[0]?.id ?? '');
  const [drafted, setDrafted] = useState(false);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [form, setForm] = useState<FormState>({
    name: '',
    description: '',
    text: '',
    tools: ['read'],
    model: null,
  });
  const [errors, setErrors] = useState<Partial<Record<keyof FormState | 'form', string>>>({});
  const [use, setUse] = useState(true);
  const abort = useRef<AbortController | null>(null);
  const baseId = useId();

  useEffect(() => () => abort.current?.abort(), []);

  // Duplicate: Shipline's agent, filled in; the name is `<name>-copy`.
  useEffect(() => {
    if (!duplicateOf) return;
    let live = true;
    api
      .libraryItem('agent', 'shipline', duplicateOf)
      .then((item) => {
        if (!live) return;
        setForm({
          name: `${duplicateOf}-copy`,
          description: item.description,
          text: item.text,
          tools: item.tools?.editable && item.tools.groups.length ? item.tools.groups : ['read'],
          model: item.model?.editable ? item.model.value : null,
        });
        setStage('review');
      })
      .catch((e) => {
        if (!live) return;
        setDraftError(e instanceof ApiError ? e.message : "Couldn't open that agent.");
        setStage('describe');
      });
    return () => {
      live = false;
    };
  }, [duplicateOf]);

  const scopeId = duplicateOf ? 'personal' : where === 'personal' ? 'personal' : projectId;
  const projectName =
    scopeId === 'personal' ? null : (projects.find((p) => p.id === scopeId)?.name ?? null);

  const draft = async () => {
    const ctl = new AbortController();
    abort.current = ctl;
    setDraftError(null);
    setStage('drafting');
    try {
      const d = await api.libraryDraft(kind, description.trim(), ctl.signal);
      if (ctl.signal.aborted) return;
      setForm((f) => ({ ...f, name: d.name, description: d.description, text: d.text }));
      setErrors({ ...d.errors });
      setDrafted(true);
      setStage('review');
    } catch (e) {
      if (ctl.signal.aborted) return;
      setDraftError(draftMessage(e));
      setStage('describe');
    } finally {
      if (abort.current === ctl) abort.current = null;
    }
  };
  const cancelDraft = () => {
    abort.current?.abort();
    abort.current = null;
    setStage('describe');
  };
  const writeMyself = () => {
    abort.current?.abort();
    setDraftError(null);
    setErrors({});
    setDrafted(false);
    setStage('review');
  };

  const save = useMutation({
    mutationFn: () => {
      const body: LibrarySaveBody = {
        kind,
        scope: scopeId,
        name: form.name.trim(),
        description: form.description.trim(),
        text: form.text,
        baseHash: null,
        ...(kind === 'agent' ? { tools: form.tools, model: form.model } : {}),
      };
      return api.librarySave(body);
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['machine-agents'] });
      toast.success(`Saved ${form.name.trim()}.`);
      onCreated({ kind, name: form.name.trim(), use: !!useFor && use });
    },
    onError: (e) => {
      const field = fieldOf(e);
      const msg = e instanceof Error ? e.message : "Couldn't save it.";
      if (field === 'name' || field === 'description' || field === 'text' || field === 'tools')
        setErrors((o) => ({ ...o, [field]: msg }));
      else if (e instanceof ApiError && e.code === 'exists')
        setErrors((o) => ({ ...o, name: msg }));
      else setErrors((o) => ({ ...o, form: msg }));
    },
  });

  const set = <K extends keyof FormState>(k: K, v: FormState[K]) => {
    setForm((f) => ({ ...f, [k]: v }));
    setErrors((o) => ({ ...o, [k]: undefined }));
  };

  const title = duplicateOf ? `Duplicate ${duplicateOf}` : `New ${noun(kind)}`;
  const descLen = description.trim().length;
  const descOk = descLen >= DRAFT_MIN && description.length <= DRAFT_MAX;
  const reviewOk =
    form.name.trim() !== '' &&
    form.description.trim() !== '' &&
    form.text.trim() !== '' &&
    (kind === 'skill' || form.tools.length > 0);
  const saving = save.isPending;

  return (
    <Dialog open onOpenChange={(o) => !o && !saving && onClose()}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] grid-cols-[minmax(0,1fr)] overflow-y-auto sm:max-w-xl"
        onCloseAutoFocus={onCloseAutoFocus}
        onOpenAutoFocus={duplicateOf ? focusDialog : undefined}
        onInteractOutside={(e) => stage === 'drafting' && e.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {!duplicateOf && (
            <DialogDescription className="flex items-center gap-2">
              <span
                className={cn(stage !== 'review' && 'font-medium text-foreground')}
                aria-current={stage !== 'review' ? 'step' : undefined}
              >
                1 Describe
              </span>
              <span aria-hidden>&rsaquo;</span>
              <span
                className={cn(stage === 'review' && 'font-medium text-foreground')}
                aria-current={stage === 'review' ? 'step' : undefined}
              >
                2 Review and save
              </span>
            </DialogDescription>
          )}
          {duplicateOf && (
            <DialogDescription>
              A copy of Shipline&apos;s agent, saved for all your projects. Change what you like,
              then save.
            </DialogDescription>
          )}
        </DialogHeader>

        {stage === 'loading' && (
          <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
            <Loader2Icon className="size-4 animate-spin motion-reduce:animate-none" aria-hidden />
            Opening it…
          </p>
        )}

        {stage === 'describe' && (
          <>
            <div className="flex flex-col gap-4">
              {draftError && (
                <Alert variant="destructive">
                  <AlertTriangleIcon aria-hidden />
                  <AlertTitle>Couldn&apos;t write the draft</AlertTitle>
                  <AlertDescription>
                    {draftError} Your description is kept: try again, or write it yourself.
                  </AlertDescription>
                </Alert>
              )}
              <Field
                label={`What should this ${noun(kind)} do?`}
                help={`For example: ${
                  kind === 'skill'
                    ? 'how to write a release note for this project.'
                    : 'checks that the docs still match the code. It only reads.'
                } Your description goes to Claude to write the draft; no project files are read.`}
              >
                {(p) => (
                  <>
                    <Textarea
                      {...p}
                      autoFocus
                      className="min-h-24 bg-background"
                      value={description}
                      maxLength={DRAFT_MAX}
                      onChange={(e) => setDescription(e.target.value)}
                    />
                    <p className="text-right text-xs text-muted-foreground tabular-nums">
                      {description.length.toLocaleString('en-US')} /{' '}
                      {DRAFT_MAX.toLocaleString('en-US')}
                      {descLen < DRAFT_MIN && ` (at least ${DRAFT_MIN})`}
                    </p>
                  </>
                )}
              </Field>
              <fieldset className="flex flex-col gap-2">
                <legend className="mb-1 text-sm leading-none font-medium">
                  Where should it be saved?
                </legend>
                <RadioGroup
                  value={where}
                  onValueChange={(v) => setWhere(v as 'personal' | 'project')}
                  aria-label="Where should it be saved?"
                >
                  <div className="flex items-start gap-3 rounded-lg p-2 has-data-checked:bg-muted/60 max-md:min-h-11">
                    <RadioGroupItem value="personal" id={`${baseId}-personal`} className="mt-0.5" />
                    <Label
                      htmlFor={`${baseId}-personal`}
                      className="flex flex-col items-start gap-0"
                    >
                      <span>All your projects</span>
                      <span className="text-xs font-normal text-muted-foreground">
                        Saved in {folderOf(kind, null)}. Every project can use it.
                      </span>
                    </Label>
                  </div>
                  <div className="flex flex-wrap items-start gap-3 rounded-lg p-2 has-data-checked:bg-muted/60 max-md:min-h-11">
                    <RadioGroupItem
                      value="project"
                      id={`${baseId}-project`}
                      className="mt-0.5"
                      disabled={projects.length === 0}
                    />
                    <Label
                      htmlFor={`${baseId}-project`}
                      className="flex flex-1 flex-col items-start gap-0"
                    >
                      <span>One project</span>
                      <span className="text-xs font-normal text-muted-foreground">
                        {projects.length === 0
                          ? 'No project is open yet.'
                          : "Saved in that project's .claude folder. Only that project can use it, and the file is added to it for you to commit."}
                      </span>
                    </Label>
                    {projects.length > 0 && (
                      <Select
                        value={projectId}
                        onValueChange={(v) => {
                          setProjectId(v);
                          setWhere('project');
                        }}
                      >
                        <SelectTrigger size="sm" className="min-w-32" aria-label="Project">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {projects.map((p) => (
                            <SelectItem key={p.id} value={p.id}>
                              {p.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                  </div>
                </RadioGroup>
              </fieldset>
            </div>
            <DialogFooter>
              <Button variant="ghost" className="max-md:h-11" onClick={writeMyself}>
                Write it myself
              </Button>
              <Button variant="outline" className="max-md:h-11" onClick={onClose}>
                Cancel
              </Button>
              <Button className="max-md:h-11" disabled={!descOk} onClick={() => void draft()}>
                <SparklesIcon aria-hidden />
                {draftError ? 'Try again' : 'Draft with Claude'}
              </Button>
            </DialogFooter>
          </>
        )}

        {stage === 'drafting' && (
          <>
            <div
              role="status"
              className="flex flex-col items-center gap-3 rounded-lg bg-muted/50 px-4 py-8 text-center text-sm"
            >
              <Loader2Icon
                className="size-6 animate-spin text-muted-foreground motion-reduce:animate-none"
                aria-hidden
              />
              <p className="font-medium">Claude is writing a draft…</p>
              <p className="text-xs text-muted-foreground">
                This can take up to a minute and a half. Nothing is saved.
              </p>
            </div>
            <DialogFooter>
              <Button variant="outline" className="max-md:h-11" autoFocus onClick={cancelDraft}>
                Cancel
              </Button>
            </DialogFooter>
          </>
        )}

        {stage === 'review' && (
          <>
            <div className="flex flex-col gap-4">
              {drafted ? (
                <div className="rounded-lg bg-muted/60 px-4 py-3 text-sm">
                  <p className="font-medium">Claude drafted this from your description.</p>
                  <p className="text-muted-foreground">
                    Read it, change anything you like, then save. Nothing is saved until you press
                    Save {noun(kind)}.
                  </p>
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">
                  Nothing is saved until you press Save {noun(kind)}.
                </p>
              )}
              <Field label="Name" help="Lowercase letters, digits and hyphens." error={errors.name}>
                {(p) => (
                  <Input
                    {...p}
                    autoFocus
                    className="font-mono"
                    value={form.name}
                    maxLength={64}
                    spellCheck={false}
                    autoCapitalize="none"
                    onChange={(e) => set('name', e.target.value)}
                  />
                )}
              </Field>
              <Field
                label="Description"
                help="One line: what it does and when it is used."
                error={errors.description}
              >
                {(p) => (
                  <Input
                    {...p}
                    value={form.description}
                    onChange={(e) => set('description', e.target.value)}
                  />
                )}
              </Field>
              {kind === 'agent' && (
                <>
                  <AbilityBoxes
                    value={form.tools}
                    onChange={(v) => set('tools', v)}
                    error={errors.tools}
                  />
                  <ModelField value={form.model} onChange={(v) => set('model', v)} />
                </>
              )}
              <Field
                label={kind === 'agent' ? 'Instructions' : 'Instructions for Claude'}
                error={errors.text}
              >
                {(p) => (
                  <Textarea
                    {...p}
                    className="min-h-40 bg-background font-mono text-xs"
                    value={form.text}
                    onChange={(e) => set('text', e.target.value)}
                  />
                )}
              </Field>
              {useFor && (
                <div className="flex min-h-9 items-center gap-2 max-md:min-h-11">
                  <Checkbox
                    id={`${baseId}-use`}
                    checked={use}
                    onCheckedChange={(c) => setUse(c === true)}
                  />
                  <Label htmlFor={`${baseId}-use`} className="font-normal">
                    {kind === 'agent'
                      ? `Also make it the worker for ${useFor}`
                      : `Also add it to ${useFor}`}
                  </Label>
                </div>
              )}
              <WhereNote project={projectName !== null} />
              {errors.form && (
                <p role="alert" className="text-sm text-destructive">
                  {errors.form}
                </p>
              )}
            </div>
            <DialogFooter className="sm:items-center sm:justify-between">
              <p className="min-w-0 text-xs break-all text-muted-foreground">
                Saves to {folderOf(kind, projectName)}/{form.name.trim() || '…'}
                {kind === 'agent' ? '.md' : ''}
              </p>
              <div className="flex flex-col-reverse gap-2 sm:flex-row">
                {!duplicateOf && (
                  <Button
                    variant="ghost"
                    className="max-md:h-11"
                    disabled={saving}
                    onClick={() => setStage('describe')}
                  >
                    Back
                  </Button>
                )}
                <Button
                  variant="outline"
                  className="max-md:h-11"
                  disabled={saving}
                  onClick={onClose}
                >
                  Cancel
                </Button>
                <Button
                  className="max-md:h-11"
                  disabled={!reviewOk || saving}
                  onClick={() => save.mutate()}
                >
                  {saving ? 'Saving…' : `Save ${noun(kind)}`}
                </Button>
              </div>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ---------- edit ----------

/** Edit one agent or skill of your own. `usedWithSkills`: an agent that has skills at some checkpoint. */
export function EditItemDialog({
  kind,
  scope,
  scopeName,
  name,
  usedWithSkills,
  onClose,
  onCloseAutoFocus,
}: {
  kind: LibraryKind;
  scope: string;
  /** The project's name, or null for your own folder. */
  scopeName: string | null;
  name: string;
  usedWithSkills: boolean;
  onClose: () => void;
  onCloseAutoFocus: (e: Event) => void;
}) {
  const item = useQuery<LibraryItem>({
    queryKey: ['library-item', kind, scope, name],
    queryFn: () => api.libraryItem(kind, scope, name),
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] grid-cols-[minmax(0,1fr)] overflow-y-auto sm:max-w-xl"
        onOpenAutoFocus={focusDialog}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <DialogHeader>
          <DialogTitle>
            Edit {noun(kind)} <span className="font-mono">{name}</span>
          </DialogTitle>
          <DialogDescription>
            {scopeName ? `In ${scopeName}.` : 'In your own folder, for all projects.'} Nothing is
            written until you save.
          </DialogDescription>
        </DialogHeader>
        {item.isPending && (
          <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
            <Loader2Icon className="size-4 animate-spin motion-reduce:animate-none" aria-hidden />
            Opening it…
          </p>
        )}
        {item.error && (
          <Alert variant="destructive">
            <AlertTitle>Couldn&apos;t open it</AlertTitle>
            <AlertDescription className="flex flex-col items-start gap-2">
              {item.error.message}
              <Button size="sm" variant="outline" onClick={() => void item.refetch()}>
                Retry
              </Button>
            </AlertDescription>
          </Alert>
        )}
        {item.data && (
          <EditForm
            key={item.data.hash}
            kind={kind}
            scope={scope}
            scopeName={scopeName}
            name={name}
            item={item.data}
            usedWithSkills={usedWithSkills}
            onReload={() => void item.refetch()}
            onClose={onClose}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function EditForm({
  kind,
  scope,
  scopeName,
  name,
  item,
  usedWithSkills,
  onReload,
  onClose,
}: {
  kind: LibraryKind;
  scope: string;
  scopeName: string | null;
  name: string;
  item: LibraryItem;
  usedWithSkills: boolean;
  onReload: () => void;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [description, setDescription] = useState(item.description);
  const [text, setText] = useState(item.text);
  const [tools, setTools] = useState<ToolGroup[]>(item.tools?.groups ?? []);
  const [model, setModel] = useState<ModelValue | null>(item.model?.value ?? null);
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});
  const [changed, setChanged] = useState(false);
  const toolsEditable = item.tools?.editable === true;
  const modelEditable = item.model?.editable === true;
  const dirty =
    description !== item.description ||
    text !== item.text ||
    (toolsEditable && tools.join() !== (item.tools?.groups ?? []).join()) ||
    (modelEditable && model !== (item.model?.value ?? null));
  const dropsRead =
    kind === 'agent' &&
    toolsEditable &&
    item.tools?.groups.includes('read') === true &&
    !tools.includes('read') &&
    usedWithSkills;

  const save = useMutation({
    mutationFn: () => {
      const body: LibrarySaveBody = {
        kind,
        scope,
        name,
        description,
        text,
        baseHash: item.hash,
        // A tool list or model set in the file is left out: the server leaves it alone.
        ...(kind === 'agent' && toolsEditable ? { tools } : {}),
        ...(kind === 'agent' && modelEditable ? { model } : {}),
      };
      return api.librarySave(body);
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['machine-agents'] });
      toast.success(`Saved ${name}.`);
      onClose();
    },
    onError: (e) => {
      if (e instanceof ApiError && e.status === 409 && e.code === 'changed') {
        setChanged(true);
        return;
      }
      const field = fieldOf(e);
      const msg = e instanceof Error ? e.message : "Couldn't save it.";
      setErrors({ [field ?? 'form']: msg });
    },
  });
  const clear = (k: string) => setErrors((o) => ({ ...o, [k]: undefined, form: undefined }));

  return (
    <>
      <div className="flex flex-col gap-4">
        {changed && (
          <Alert variant="destructive">
            <AlertTriangleIcon aria-hidden />
            <AlertTitle>It changed on disk since you opened it</AlertTitle>
            <AlertDescription className="flex flex-col items-start gap-2">
              Nothing was written, and what you typed is still here. Reload to see the file as it is
              now; what you typed here is then replaced.
              <Button size="sm" variant="outline" onClick={onReload}>
                Reload from disk
              </Button>
            </AlertDescription>
          </Alert>
        )}
        <Field
          label="Description"
          help="One line: what it does and when it is used."
          error={errors.description}
        >
          {(p) => (
            <Input
              {...p}
              autoFocus
              value={description}
              onChange={(e) => {
                setDescription(e.target.value);
                clear('description');
              }}
            />
          )}
        </Field>
        {kind === 'agent' &&
          (toolsEditable ? (
            <>
              <AbilityBoxes
                value={tools}
                onChange={(v) => {
                  setTools(v);
                  clear('tools');
                }}
                error={errors.tools}
              />
              {dropsRead && (
                <p role="status" className="flex items-start gap-1.5 text-xs text-enf-warn">
                  <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                  This agent has skills at a checkpoint. Without &quot;Can read files&quot; it
                  can&apos;t open them, so they are not used. You can still save.
                </p>
              )}
            </>
          ) : (
            <div className="flex flex-col gap-1">
              <span className="text-sm leading-none font-medium">What can it do?</span>
              <p className="text-sm text-muted-foreground">
                Set in the file:{' '}
                <span className="font-mono">{item.tools?.text ?? 'no tools line (all tools)'}</span>
                . It is left as it is.
              </p>
            </div>
          ))}
        {kind === 'agent' &&
          (modelEditable ? (
            <ModelField value={model} onChange={setModel} />
          ) : (
            <div className="flex flex-col gap-1">
              <span className="text-sm leading-none font-medium">Model</span>
              <p className="text-sm text-muted-foreground">
                Set in the file: <span className="font-mono">{item.model?.text}</span>. It is left
                as it is.
              </p>
            </div>
          ))}
        <Field label="Instructions" error={errors.text}>
          {(p) => (
            <Textarea
              {...p}
              className="min-h-48 bg-background font-mono text-xs"
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                clear('text');
              }}
            />
          )}
        </Field>
        <WhereNote link={item.link} realFile={item.realFile} project={scopeName !== null} editing />
        {errors.form && (
          <p role="alert" className="text-sm text-destructive">
            {errors.form}
          </p>
        )}
      </div>
      <DialogFooter>
        <Button
          variant="outline"
          className="max-md:h-11"
          disabled={save.isPending}
          onClick={onClose}
        >
          Cancel
        </Button>
        <Button
          className="max-md:h-11"
          disabled={!dirty || save.isPending}
          onClick={() => save.mutate()}
        >
          {save.isPending ? 'Saving…' : `Save ${noun(kind)}`}
        </Button>
      </DialogFooter>
    </>
  );
}

// ---------- delete ----------

/**
 * Delete one item of your own: opens by asking the server what it would do (nothing moves), says which checkpoints use it and what
 * happens to a link, then moves it to the Trash.
 */
export function DeleteItemDialog({
  kind,
  scope,
  name,
  inUse,
  settingsDirty,
  onClose,
  onCloseAutoFocus,
}: {
  kind: LibraryKind;
  scope: string;
  name: string;
  /** A checkpoint names it (when another item has the same name, the clean-up leaves the checkpoints alone). */
  inUse: boolean;
  /** The Steps form has unsaved changes: Delete is off. */
  settingsDirty: boolean;
  onClose: () => void;
  onCloseAutoFocus: (e: Event) => void;
}) {
  const queryClient = useQueryClient();
  const plan = useQuery<{ hash: string; plan: LibraryDeletePlan }>({
    queryKey: ['library-delete-plan', kind, scope, name],
    queryFn: async () => {
      const item = await api.libraryItem(kind, scope, name);
      return { hash: item.hash, plan: await api.libraryDeletePlan(kind, scope, name, item.hash) };
    },
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
    retry: false,
  });
  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ['machine-agents'] });
    await queryClient.invalidateQueries({ queryKey: ['machine-settings'] });
  };
  const del = useMutation({
    mutationFn: () => api.libraryDelete(kind, scope, name, plan.data?.hash ?? ''),
    onSuccess: async () => {
      await refresh();
      toast.success(`${name} is in the Trash.`);
      onClose();
    },
    onError: async (e) => {
      // The file is in the Trash even when the clean-up failed: the lists and settings are read again.
      if (e instanceof ApiError && e.code === 'cleanup-failed') await refresh();
    },
  });
  const p = plan.data?.plan;
  const err = del.error;
  const stillNamed =
    err instanceof ApiError && err.code === 'cleanup-failed'
      ? ((err.details as { stillNamed?: unknown } | undefined)?.stillNamed as string[] | undefined)
      : undefined;
  const failedAfterTrash = Array.isArray(stillNamed);
  const used = p?.removedFrom ?? [];
  const blocked = p?.blocked ?? [];
  const disabled =
    !plan.data || blocked.length > 0 || settingsDirty || del.isPending || failedAfterTrash;

  return (
    <Dialog open onOpenChange={(o) => !o && !del.isPending && onClose()}>
      <DialogContent
        onCloseAutoFocus={onCloseAutoFocus}
        className="max-h-[calc(100dvh-2rem)] grid-cols-[minmax(0,1fr)] overflow-y-auto"
        onOpenAutoFocus={focusDialog}
      >
        <DialogHeader>
          <DialogTitle>
            Delete {noun(kind)} <span className="font-mono">{name}</span>?
          </DialogTitle>
          <DialogDescription>
            It goes to the Trash. You can put it back from there.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3 text-sm">
          {plan.isPending && (
            <p className="flex items-center gap-2 text-muted-foreground" role="status">
              <Loader2Icon className="size-4 animate-spin motion-reduce:animate-none" aria-hidden />
              Checking where it is used…
            </p>
          )}
          {plan.error && (
            <Alert variant="destructive">
              <AlertTitle>Can&apos;t delete it now</AlertTitle>
              <AlertDescription>{plan.error.message}</AlertDescription>
            </Alert>
          )}
          {p && (
            <>
              {used.length > 0 ? (
                <p>
                  {kind === 'agent'
                    ? 'These checkpoints use it: '
                    : 'These checkpoints have it as a skill: '}
                  <strong className="font-medium">{used.join(', ')}</strong>.{' '}
                  {kind === 'agent'
                    ? "They go back to Shipline's agent (a custom checkpoint goes back to Claude), with the model cleared."
                    : 'It is taken out of them.'}
                </p>
              ) : inUse ? (
                <p>
                  Another {noun(kind)} called <span className="font-mono">{name}</span> stays, so
                  the checkpoints that use this name are left as they are.
                </p>
              ) : (
                <p className="text-muted-foreground">No checkpoint uses it.</p>
              )}
              {p.link && p.itemLink && (
                <p>
                  This is a link. Only the link goes to the Trash; the original
                  {p.realFile && (
                    <>
                      {' '}
                      at <span className="font-mono break-all">{p.realFile}</span>
                    </>
                  )}{' '}
                  stays where it is.
                </p>
              )}
              {p.movesOriginal && (
                <p>
                  It is in a linked folder, so the real file
                  {p.realFile && (
                    <>
                      {' '}
                      at <span className="font-mono break-all">{p.realFile}</span>
                    </>
                  )}{' '}
                  goes to the Trash.
                </p>
              )}
              {blocked.length > 0 && (
                <Alert variant="destructive">
                  <AlertTriangleIcon aria-hidden />
                  <AlertTitle>Give the checkpoint something else first</AlertTitle>
                  <AlertDescription>
                    {blocked.join(', ')} would be left with no worker, skill or instructions.
                  </AlertDescription>
                </Alert>
              )}
            </>
          )}
          {settingsDirty && (
            <p role="status" className="text-enf-warn">
              Save or discard your changes first.
            </p>
          )}
          {err && !failedAfterTrash && (
            <p role="alert" className="text-destructive">
              {err instanceof ApiError && err.code === 'no-trash'
                ? 'Deleting needs the Shipline app, which moves it to the Trash. Nothing was deleted.'
                : err.message}
            </p>
          )}
          {failedAfterTrash && (
            <Alert variant="destructive">
              <AlertTriangleIcon aria-hidden />
              <AlertTitle>It is in the Trash, but the checkpoints still name it</AlertTitle>
              <AlertDescription>
                Still named at: {stillNamed.join(', ')}. Remove it from them in Steps.
              </AlertDescription>
            </Alert>
          )}
        </div>
        <DialogFooter>
          <Button
            variant="outline"
            className="max-md:h-11"
            disabled={del.isPending}
            onClick={onClose}
          >
            {failedAfterTrash ? 'Close' : 'Cancel'}
          </Button>
          {!failedAfterTrash && (
            <Button
              variant="destructive"
              className="max-md:h-11"
              disabled={disabled}
              onClick={() => del.mutate()}
            >
              {del.isPending ? 'Moving to the Trash…' : 'Move to the Trash'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
