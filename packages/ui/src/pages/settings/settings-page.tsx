import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  BotIcon,
  EyeIcon,
  InfoIcon,
  KeyRoundIcon,
  ListChecksIcon,
  SlidersHorizontalIcon,
  Settings2Icon,
  SmartphoneIcon,
  SquareTerminalIcon,
  WorkflowIcon,
  type LucideIcon,
} from 'lucide-react';
import { cn } from '@/lib/cn';
import {
  addSkillTo,
  finalizeIds,
  guidanceChanged,
  hasFlowErrors,
  takeQueuedSkill,
  validateSteps,
} from '@/lib/flow';
import { toast } from 'sonner';
import { AccountsList } from '@/components/accounts-list';
import { DiffView } from '@/components/diff-view';
import { Page, PageHeader } from '@/components/page';
import { SaveBar } from '@/components/save-bar';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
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
import { ApiError, api, getCurrentRepo } from '@/lib/api';
import { desktop } from '@/lib/desktop';
import { pageDetail } from '@/lib/layout';
import { queryKeys } from '@/lib/events';
import { setLeaveGuard } from '@/lib/leave-guard';
import { enableNotifications, useNotifyState } from '@/lib/notifications';
import { isLocalBrowser, useLiveReviewSettings, usePreferences } from '@/lib/queries';
import {
  PROJECT_SUBS,
  SETTINGS_HASH,
  SETTINGS_SECTIONS,
  chatHash,
  parseHash,
  rememberSettingsProject,
  settingsProjectHash,
  settingsSectionHash,
  settingsStepsHash,
  type ProjectSub,
  type SettingsSection,
} from '@/lib/routes';
import type {
  ChatControls,
  ConfigModel,
  EffortLevel,
  MachineAgents,
  MachineSettings,
  MachineSettingsEntry,
  PermissionModeValue,
  PickedControls,
  PreviewResponse,
  Project,
} from '@/lib/types';
import { EFFORT_LEVELS, MODES, findModel, levelsFor } from '@/pages/chat/chat-controls';
import { ProjectSettings } from '@/pages/settings/project-settings';
import { LiveReviewSettingsSection } from '@/pages/review/live-review-settings';
import { AgentsLibrary } from '@/pages/setup/agents-skills';
import { AppearanceCard } from '@/pages/setup/appearance-card';
import { ConfigForm } from '@/pages/setup/config-form';
import { GuardrailsSection } from '@/pages/setup/guardrails-section';
import { AboutDiagnostics } from '@/pages/setup/maintenance-page';
import { PhoneAccess } from '@/pages/setup/phone-access';
import { RulesEditor } from '@/pages/settings/rules-outline';
import { Segmented, SettingsGroup, SettingsRow } from '@/pages/settings/settings-row';
import { StepsEditor } from '@/pages/settings/steps-editor';
import { isError, previewHasErrors } from '@/pages/setup/save-dialog';

/** One section of Settings: its title and description (the page heading), then its groups, in one page width. */
function Section({
  title,
  description,
  action,
  children,
}: {
  title: string;
  description?: string;
  /** A button at the right of the heading. */
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section aria-label={title}>
      <PageHeader title={title} description={description} actions={action} />
      {children}
    </section>
  );
}

/** The app's own version (the bridge's, from the app's package), not the machine setup's. */
function AppVersion() {
  const version = desktop()?.version;
  if (!version) return null;
  return (
    <SettingsRow
      label="Version"
      control={<span className="text-muted-foreground">Shipline {version}</span>}
    />
  );
}

const MODEL_CHOICES = [
  { value: 'default', label: 'Default' },
  { value: 'opus', label: 'Opus' },
  { value: 'sonnet', label: 'Sonnet' },
  { value: 'haiku', label: 'Haiku' },
];
const EFFORT_CHOICES: { value: EffortLevel; label: string }[] = [
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'xhigh', label: 'Extra high' },
  { value: 'max', label: 'Max' },
];

/**
 * "New chats": the model, effort and mode every new chat starts with (also chats without a folder). A change saves at once
 * and only touches chats started afterwards; changing a control inside a chat changes that chat only. The Effort choices the
 * chosen model doesn't support are disabled when a model list is known (it comes from a project's earlier chats).
 */
function NewChatsGroup() {
  const queryClient = useQueryClient();
  const prefs = usePreferences();
  const defaults = prefs.data?.chatDefaults;
  const repoKnown = getCurrentRepo() !== null;
  const controls = useQuery<ChatControls>({
    queryKey: ['chat-controls', 'settings'],
    queryFn: () => api.getControls(null),
    enabled: repoKnown,
    staleTime: 0,
    refetchOnWindowFocus: false,
  });
  const models = controls.data?.models ?? [];
  const model = models.length > 0 ? findModel(models, defaults?.model) : undefined;
  const supported = model ? (model.supportsEffort ? levelsFor(model) : []) : EFFORT_LEVELS;
  const save = useMutation({
    mutationFn: (patch: PickedControls) => api.setPreferences({ chatDefaults: patch }),
    onSuccess: (saved) => queryClient.setQueryData(queryKeys.preferences, saved),
    onError: (e) =>
      toast.error(`Couldn't save that: ${e instanceof Error ? e.message : 'try again'}`),
  });
  if (!defaults) return null;
  return (
    <section className="flex flex-col gap-2" aria-labelledby="new-chats-heading">
      <h3 id="new-chats-heading" className="text-section-title">
        New chats
      </h3>
      <SettingsGroup>
        <SettingsRow
          label="Model"
          htmlFor="new-chat-model"
          description="The model every new chat starts with"
          control={
            <Select
              value={defaults.model}
              onValueChange={(v) => save.mutate({ model: v })}
              disabled={save.isPending}
            >
              <SelectTrigger id="new-chat-model" size="sm" className="min-w-32">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {MODEL_CHOICES.map((m) => (
                  <SelectItem key={m.value} value={m.value}>
                    {m.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        />
        <SettingsRow
          label="Effort"
          description="How hard Claude thinks; higher is slower and uses more of your plan"
          below={
            <Segmented<EffortLevel>
              label="Effort"
              value={defaults.effort}
              options={EFFORT_CHOICES.map((o) => ({
                ...o,
                disabled: !supported.includes(o.value),
              }))}
              onChange={(v) => save.mutate({ effort: v })}
              className="max-w-full flex-wrap"
            />
          }
        />
        <SettingsRow
          label="Mode"
          htmlFor="new-chat-mode"
          description="Auto lets Claude decide which tools are safe to run without asking"
          control={
            <Select
              value={defaults.permissionMode}
              onValueChange={(v) => save.mutate({ permissionMode: v as PermissionModeValue })}
              disabled={save.isPending}
            >
              <SelectTrigger id="new-chat-mode" size="sm" className="min-w-32">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {MODES.map((m) => (
                  <SelectItem key={m.value} value={m.value}>
                    {m.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        />
      </SettingsGroup>
    </section>
  );
}

/** "Open at login": the app's own login item (the app asks macOS through the bridge). */
function OpenAtLogin() {
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    void desktop()
      ?.getLoginItem()
      .then((v) => live && setOn(v))
      .catch(() => live && setOn(false));
    return () => {
      live = false;
    };
  }, []);
  return (
    <SettingsRow
      label="Open Shipline when I log in"
      htmlFor="open-at-login"
      description="Start the app in the background when you sign in to this Mac."
      control={
        <Switch
          id="open-at-login"
          checked={on === true}
          disabled={on === null}
          onCheckedChange={(next) => {
            setOn(next);
            void desktop()
              ?.setLoginItem(next)
              .then((v) => setOn(v))
              .catch(() => {
                setOn(!next);
                toast.error("Couldn't change that. Try again.");
              });
          }}
        />
      }
    />
  );
}

/** The desktop notifications toggle: turning it on asks macOS (through the page), turning it off is done in System Settings. */
function Notifications() {
  const { permission } = useNotifyState();
  const on = permission === 'granted';
  return (
    <SettingsRow
      label="Notify me when a chat needs me"
      htmlFor="notifications"
      description={
        permission === 'denied'
          ? 'Notifications are turned off for Shipline. Allow them in System Settings > Notifications.'
          : on
            ? 'On. To turn them off, use System Settings > Notifications.'
            : 'A desktop notification when a chat is waiting for an answer or an approval.'
      }
      control={
        <Switch
          id="notifications"
          checked={on}
          disabled={permission === 'unsupported' || permission === 'denied' || on}
          onCheckedChange={() => void enableNotifications()}
        />
      }
    />
  );
}

/** A dot on a tab of a file with unsaved changes (the tab's name says so to a screen reader). */
function ChangedDot() {
  return (
    <>
      <span aria-hidden className="size-1.5 rounded-full bg-notice-reminder" />
      <span className="sr-only">(unsaved changes)</span>
    </>
  );
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The config.yml keys the Guardrails tab edits, and the one the Steps tab edits (the Tasks & plans tab edits the rest). */
const GUARDRAIL_KEYS = ['rails', 'rails_commands', 'protected_paths', 'scope_check'];
const STEPS_KEYS = ['steps'];

/** Whether the draft differs from the saved config in the keys of one tab. */
function configChanged(
  draft: ConfigModel | null,
  saved: ConfigModel | null,
  tab: 'config' | 'guardrails' | 'steps',
) {
  if (!draft || !saved) return false;
  const a = draft as Record<string, unknown>;
  const b = saved as Record<string, unknown>;
  const owner = (k: string) =>
    GUARDRAIL_KEYS.includes(k) ? 'guardrails' : STEPS_KEYS.includes(k) ? 'steps' : 'config';
  return [...new Set([...Object.keys(a), ...Object.keys(b)])]
    .filter((k) => owner(k) === tab)
    .some((k) => !same(a[k], b[k]));
}

/** The save bar goes away with the button that was pressed: focus goes to the page, not nowhere. */
const keepFocus = () =>
  requestAnimationFrame(() => {
    if (document.activeElement === document.body) document.getElementById('main-content')?.focus();
  });

type WorkflowTab = 'config' | 'steps' | 'guardrails' | 'rules';

/**
 * Workflow: the one config.yml and rules.md the app applies to every repo, with the Guardrails (the same config.yml) as a third
 * tab. One draft holds all three tabs and one review-diff dialog saves them together. The commands are each project's own
 * (Settings > Project > Commands), so they are not here.
 */
function RulesAndConfig({
  initialTab,
  initialStep,
  onNavigate,
  onDirtyChange,
  saveSlot,
}: {
  /** The tab the address names (`#/settings/workflow/guardrails`, `#/settings/workflow/steps/<id>`). */
  initialTab?: 'guardrails' | 'steps';
  /** The checkpoint of the Steps tab the address names. */
  initialStep?: string;
  /** Moves the address (the chosen checkpoint is in it, so Back works). */
  onNavigate: (hash: string) => void;
  /** Tells the page which tab is open (Steps is drawn full width). */
  onDirtyChange: (dirty: boolean) => void;
  /** Where the save bar goes (the bottom of the section's scroll area). */
  saveSlot: HTMLElement | null;
}) {
  const queryClient = useQueryClient();
  const settings = useQuery<MachineSettings>({
    queryKey: ['machine-settings'],
    queryFn: api.machineSettings,
    staleTime: Infinity,
  });
  const [config, setConfig] = useState<ConfigModel | null>(null);
  const [rules, setRules] = useState('');
  const [file, setFile] = useState<WorkflowTab>(initialTab ?? 'config');
  // The Guardrails fields are uncontrolled (they keep what was typed): a new key makes them start over from the draft.
  const [discarded, setDiscarded] = useState(0);
  useEffect(() => {
    if (initialTab) setFile(initialTab);
  }, [initialTab, initialStep]);
  const [review, setReview] = useState<{
    entries: MachineSettingsEntry[];
    preview: PreviewResponse;
  } | null>(null);

  useEffect(() => {
    const d = settings.data;
    if (!d) return;
    const fresh = d.config.model ? structuredClone(d.config.model) : null;
    // A skill chosen in Agents & skills ("Add to a checkpoint") is added to the draft, unsaved.
    const queued = fresh ? takeQueuedSkill() : null;
    setConfig(
      fresh && queued
        ? { ...fresh, steps: addSkillTo(fresh.steps, queued.worker, queued.name) }
        : fresh,
    );
    setRules(d.rules.raw ?? '');
    if (queued) setFile('steps');
  }, [settings.data, settings.dataUpdatedAt]);

  const entries = useMemo<MachineSettingsEntry[]>(() => {
    const d = settings.data;
    if (!d) return [];
    const out: MachineSettingsEntry[] = [];
    if (config && d.config.model && !same(config, d.config.model))
      out.push({ kind: 'config', model: config, baseHash: d.config.hash ?? null });
    if (rules !== (d.rules.raw ?? ''))
      out.push({ kind: 'rules', text: rules, baseHash: d.rules.hash });
    return out;
  }, [settings.data, config, rules]);

  const dirty = entries.length > 0;
  useEffect(() => {
    onDirtyChange(dirty);
    return () => onDirtyChange(false);
  }, [dirty, onDirtyChange]);

  const ask = useMutation({
    mutationFn: async () => {
      // A new custom step gets its id now, made once from its name; the draft keeps the temporary one until the save.
      const final = config ? { ...config, steps: finalizeIds(config.steps) } : config;
      const files = entries.map((e) => (e.kind === 'config' && final ? { ...e, model: final } : e));
      return { files, preview: await api.previewMachineSettings(files) };
    },
    onSuccess: ({ files, preview }) => setReview({ entries: files, preview }),
    onError: (e) => toast.error(e instanceof Error ? e.message : "Couldn't prepare the changes"),
  });
  const save = useMutation({
    mutationFn: (files: MachineSettingsEntry[]) => api.saveMachineSettings(files),
    onSuccess: async () => {
      setReview(null);
      toast.success('Saved. This applies to every repo opened without installing.');
      await queryClient.invalidateQueries({ queryKey: ['machine-settings'] });
      keepFocus();
    },
  });
  const dismissNotice = useMutation({
    mutationFn: () => api.dismissRulesNotice(),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['machine-settings'] }),
    onError: (e) => toast.error(e instanceof Error ? e.message : "Couldn't dismiss the notice"),
  });
  const reload = async () => {
    save.reset();
    setReview(null);
    await settings.refetch();
  };

  if (settings.error && !settings.data) {
    return (
      <Alert variant="destructive">
        <AlertTitle>Couldn&apos;t load the Shipline settings</AlertTitle>
        <AlertDescription className="flex flex-col items-start gap-2">
          {settings.error.message}
          <Button size="sm" variant="outline" onClick={() => void settings.refetch()}>
            Retry
          </Button>
        </AlertDescription>
      </Alert>
    );
  }
  if (!settings.data) return <p className="text-sm text-muted-foreground">Loading…</p>;
  const conflict = save.error instanceof ApiError && save.error.status === 409;
  const blocked = !review || previewHasErrors(review.preview) || save.isPending;

  const discard = () => {
    keepFocus();
    setConfig(settings.data?.config.model ? structuredClone(settings.data.config.model) : null);
    setRules(settings.data?.rules.raw ?? '');
    setDiscarded((n) => n + 1);
  };
  const savedModel = settings.data.config.model ?? null;
  const configDirty = configChanged(config, savedModel, 'config');
  const guardDirty = configChanged(config, savedModel, 'guardrails');
  const stepsDirty =
    configChanged(config, savedModel, 'steps') ||
    guidanceChanged(settings.data.rules.raw ?? '', rules, savedModel?.steps, config?.steps);
  const stepErrors = validateSteps(config?.steps, rules);
  const stepsBlocked = hasFlowErrors(stepErrors);
  const rulesDirty = rules !== (settings.data.rules.raw ?? '');

  return (
    <div className="flex flex-col gap-4">
      <Segmented<WorkflowTab>
        label="Workflow file"
        value={file}
        onChange={setFile}
        options={[
          {
            value: 'config',
            label: (
              <>
                Tasks &amp; plans
                {configDirty && <ChangedDot />}
              </>
            ),
          },
          {
            value: 'steps',
            label: (
              <>
                Steps
                {stepsDirty && <ChangedDot />}
              </>
            ),
          },
          {
            value: 'guardrails',
            label: (
              <>
                Guardrails
                {guardDirty && <ChangedDot />}
              </>
            ),
          },
          {
            value: 'rules',
            label: (
              <>
                Rules
                {rulesDirty && <ChangedDot />}
              </>
            ),
          },
        ]}
      />
      {file === 'config' && (
        <ConfigForm file={settings.data.config} model={config} onChange={setConfig} globalOnly />
      )}
      {file === 'steps' && (
        <StepsEditor
          model={config}
          rules={rules}
          stepId={initialTab === 'steps' ? (initialStep ?? null) : null}
          onSelectStep={(id) => onNavigate(settingsStepsHash(id ?? undefined))}
          onModelChange={setConfig}
          onRulesChange={setRules}
        />
      )}
      {file === 'guardrails' && (
        <GuardrailsSection
          key={`${settings.dataUpdatedAt}-${discarded}`}
          model={config}
          readOnly={false}
          onChange={setConfig}
        />
      )}
      {file === 'rules' && (
        <div className="flex flex-col gap-2">
          {settings.data.rules.notice && (
            <Alert>
              <AlertDescription className="flex flex-col items-start gap-2">
                Shipline {settings.data.rules.notice.version} merged its new step rules into your
                edited rules. Sections marked (review) need a look.
                <Button
                  size="sm"
                  variant="outline"
                  disabled={dismissNotice.isPending}
                  onClick={() => dismissNotice.mutate()}
                >
                  Dismiss
                </Button>
              </AlertDescription>
            </Alert>
          )}
          <Label htmlFor="machine-rules" className="sr-only">
            Rules
          </Label>
          <p className="text-meta">
            The rules for each step of the standard path. Claude follows them in every repo you open
            here.
          </p>
          <RulesEditor id="machine-rules" value={rules} onChange={setRules} />
        </div>
      )}
      {saveSlot &&
        createPortal(
          <SaveBar
            dirtyCount={entries.length}
            saving={ask.isPending}
            onSave={() => {
              if (stepsBlocked) {
                setFile('steps');
                toast.error('Fix the checkpoints marked on the Steps tab first.');
                return;
              }
              ask.mutate();
            }}
            onDiscard={discard}
          />,
          saveSlot,
        )}

      <Dialog open={review !== null} onOpenChange={(o) => !o && setReview(null)}>
        <DialogContent className="grid-cols-[minmax(0,1fr)] sm:max-w-4xl">
          <DialogHeader>
            <DialogTitle>Review changes</DialogTitle>
            <DialogDescription>
              Nothing is written until you save. This applies to every repo opened without
              installing.
            </DialogDescription>
          </DialogHeader>
          <ScrollArea className="max-h-[60vh] min-w-0">
            <div className="flex flex-col gap-4 pr-3">
              {review?.preview.files.map((f) => (
                <div key={f.kind} className="flex flex-col gap-2">
                  <h3 className="font-mono text-sm">
                    {f.kind === 'config' ? 'config.yml' : 'rules.md'}
                  </h3>
                  {f.errors.filter(isError).map((i, k) => (
                    <p key={k} className="text-sm text-destructive">
                      {i.path && <span className="font-mono">{i.path}: </span>}
                      {i.message}
                    </p>
                  ))}
                  <DiffView hunks={f.diff} className="overflow-auto" />
                </div>
              ))}
              {conflict && (
                <Alert variant="destructive">
                  <AlertTitle>Files changed on disk</AlertTitle>
                  <AlertDescription>
                    A file was changed outside this page, so nothing was written. Reload to see the
                    current files; your edits here will be discarded.
                    <div className="mt-2">
                      <Button size="sm" variant="outline" onClick={() => void reload()}>
                        Reload from disk
                      </Button>
                    </div>
                  </AlertDescription>
                </Alert>
              )}
              {save.error && !conflict && (
                <p role="alert" className="text-sm text-destructive">
                  {save.error.message}
                </p>
              )}
            </div>
          </ScrollArea>
          <DialogFooter>
            <Button variant="outline" onClick={() => setReview(null)}>
              Cancel
            </Button>
            <Button disabled={blocked} onClick={() => review && save.mutate(review.entries)}>
              {save.isPending ? 'Saving…' : 'Save'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

const SECTION_KEY = 'shipline:settings-section';

/** `Settings > Agents & skills`: Shipline's agents and skills (read only), and your own (create, edit, delete). */
function AgentsSection({
  settingsDirty,
  navigate,
}: {
  settingsDirty: boolean;
  navigate: (hash: string) => void;
}) {
  // The list is the app's own, the same for every project: it needs no project open.
  const agents = useQuery<MachineAgents>({
    queryKey: ['machine-agents'],
    queryFn: api.machineAgents,
    staleTime: Infinity,
  });
  const settings = useQuery<MachineSettings>({
    queryKey: ['machine-settings'],
    queryFn: api.machineSettings,
    staleTime: Infinity,
  });
  if (agents.error && !agents.data) {
    return (
      <Alert variant="destructive">
        <AlertTitle>Couldn&apos;t load the agents</AlertTitle>
        <AlertDescription className="flex flex-col items-start gap-2">
          {agents.error.message}
          <Button size="sm" variant="outline" onClick={() => void agents.refetch()}>
            Retry
          </Button>
        </AlertDescription>
      </Alert>
    );
  }
  if (!agents.data) return <p className="text-sm text-muted-foreground">Loading…</p>;
  return (
    <AgentsLibrary
      data={agents.data}
      steps={settings.data?.config.model?.steps ?? null}
      settingsDirty={settingsDirty}
      navigate={navigate}
    />
  );
}

/** `Settings > Live review`: the mode, the daily cap and today's spend. Each change is saved at once. */
function LiveReviewSection() {
  const settings = useLiveReviewSettings();
  if (settings.error && !settings.data) {
    return (
      <Alert variant="destructive">
        <AlertTitle>Couldn&apos;t load the Live review settings</AlertTitle>
        <AlertDescription className="flex flex-col items-start gap-2">
          {settings.error.message}
          <Button size="sm" variant="outline" onClick={() => void settings.refetch()}>
            Retry
          </Button>
        </AlertDescription>
      </Alert>
    );
  }
  if (!settings.data) return <p className="text-sm text-muted-foreground">Loading…</p>;
  return <LiveReviewSettingsSection settings={settings.data} />;
}

/** The skills of a machine project come from the `shipline` plugin, so the command carries its prefix. */
const MACHINE_SETUP_MESSAGE = '/shipline:shipline-setup';

type View = { kind: 'section'; id: SettingsSection } | { kind: 'project'; sub: ProjectSub };

const SECTION_LIST: { id: SettingsSection; label: string; icon: LucideIcon }[] = [
  { id: 'general', label: 'General', icon: Settings2Icon },
  { id: 'accounts', label: 'Accounts & tools', icon: KeyRoundIcon },
  { id: 'workflow', label: 'Workflow', icon: WorkflowIcon },
  { id: 'review', label: 'Live review', icon: EyeIcon },
  { id: 'agents', label: 'Agents & skills', icon: BotIcon },
  { id: 'phone', label: 'Phone access', icon: SmartphoneIcon },
  { id: 'about', label: 'About & diagnostics', icon: InfoIcon },
];

const PROJECT_LIST: { sub: ProjectSub; label: string; icon: LucideIcon }[] = [
  { sub: 'commands', label: 'Commands', icon: SlidersHorizontalIcon },
  { sub: 'allowed', label: 'Allowed commands', icon: ListChecksIcon },
  { sub: 'terminal', label: 'Terminal access', icon: SquareTerminalIcon },
];

/** The view last used in this window's storage (`general`, ..., or `project/<sub>`), or General. */
function lastView(): View {
  try {
    const stored = window.localStorage.getItem(SECTION_KEY);
    // Maintenance was renamed About & diagnostics.
    const v = stored === 'maintenance' ? 'about' : stored;
    const sub = PROJECT_SUBS.find((x) => `project/${x}` === v);
    if (sub) return { kind: 'project', sub };
    return { kind: 'section', id: SETTINGS_SECTIONS.find((x) => x === v) ?? 'general' };
  } catch {
    return { kind: 'section', id: 'general' };
  }
}

const navLinkClass = (selected: boolean) =>
  cn(
    'flex min-h-9 items-center gap-2 rounded-lg px-3 py-1.5 text-sm font-medium whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
    selected
      ? 'bg-muted text-foreground'
      : 'text-foreground/80 hover:bg-muted/60 hover:text-foreground',
  );

/**
 * The desktop app's Settings (Cmd+,): a list of sections on the left (a strip on top in a narrow window) and the open section
 * on the right, one 1040px-wide page scrolling on its own. The app-wide sections come first, then the Project group (only while
 * there are projects): the settings of one project, picked on the right. The view is in the address (`#/settings/accounts`, `#/settings/project/<id>/allowed`); a bare
 * `#/settings` opens the view last used.
 */
export default function SettingsPage({
  section: sectionProp,
  project: projectProp,
  tab,
  step,
  projects,
  projectId,
  navigate,
  onOpenFolder,
  renderState,
}: {
  /** The section the address names, or null for a bare `#/settings` or a project address. */
  section: SettingsSection | null;
  /** The project sub-section the address names. */
  project?: { repoId: string | null; sub: ProjectSub };
  /** The Workflow tab the address names. */
  tab?: 'guardrails' | 'steps';
  /** The checkpoint of the Steps tab the address names. */
  step?: string;
  projects: Project[];
  /** The project the Project group and the project calls use: the address's, the last used, or the first (null: none). */
  projectId: string | null;
  navigate: (hash: string) => void;
  /** The app's native "Open Folder…". */
  onOpenFolder?: () => void;
  /** Why a project that isn't served can't be edited. */
  renderState: (project: Project) => ReactNode;
}) {
  const queryClient = useQueryClient();
  const [storedLast] = useState(lastView);
  // The Project group is hidden while there are no projects: the view last used can't be one of its pages then.
  const hasProjects = projects.some((p) => !p.worktreeOf);
  const last: View =
    storedLast.kind === 'project' && !hasProjects ? { kind: 'section', id: 'general' } : storedLast;
  // The save bar of the open section is drawn here, at the bottom of the scroll area (see the portals in the sections).
  const [saveSlot, setSaveSlot] = useState<HTMLElement | null>(null);
  const view: View = projectProp
    ? { kind: 'project', sub: projectProp.sub }
    : sectionProp
      ? { kind: 'section', id: sectionProp }
      : last;
  const [dirty, setDirty] = useState(false);
  const [asking, setAsking] = useState<string | null>(null);
  const [startingChat, setStartingChat] = useState(false);
  const served = projects.some((p) => p.id === projectId && p.state === 'ok');

  const viewKey = view.kind === 'project' ? `project/${view.sub}` : view.id;
  useEffect(() => {
    try {
      window.localStorage.setItem(SECTION_KEY, viewKey);
    } catch {
      // Blocked storage: the next Cmd+, opens General.
    }
  }, [viewKey]);
  const shownProject = view.kind === 'project' ? projectId : null;
  useEffect(() => {
    if (shownProject) rememberSettingsProject(shownProject);
  }, [shownProject]);

  // Unsaved edits (the Workflow tabs, the project's Commands) are lost when their view closes, so ask first.
  const go = (hash: string) => {
    if (dirty) setAsking(hash);
    else navigate(hash);
  };
  // The same question when Settings is left another way (the app's sidebar, the search, a shortcut, Back). Another address of
  // the same view (a Workflow tab, a checkpoint) keeps the edits, so it needs no question.
  const discarding = useRef(false);
  useEffect(() => {
    if (!dirty) return;
    return setLeaveGuard((next) => {
      if (discarding.current) return true;
      const r = parseHash(next);
      if (r.kind === 'settings') {
        const nextKey = r.project ? `project/${r.project.sub}` : (r.section ?? viewKey);
        const sameProject = !r.project || !r.project.repoId || r.project.repoId === projectId;
        if (nextKey === viewKey && sameProject) return true;
      }
      setAsking(next);
      return false;
    });
  }, [dirty, viewKey, projectId]);
  const projectHash = (sub: ProjectSub) =>
    projectId ? settingsProjectHash(projectId, sub) : `${SETTINGS_HASH}/project//${sub}`;

  // "Tailor with Claude": a chat that interviews you and tailors the workflow, in the project last used.
  const tailor = async () => {
    if (!served) {
      toast.info('Open a folder first: Claude tailors the workflow from inside a project.', {
        action: onOpenFolder ? { label: 'Open Folder…', onClick: onOpenFolder } : undefined,
      });
      return;
    }
    setStartingChat(true);
    try {
      const { id } = await api.createChat(MACHINE_SETUP_MESSAGE);
      void queryClient.invalidateQueries({ queryKey: queryKeys.chats });
      navigate(chatHash(id));
    } catch (e) {
      if (e instanceof ApiError && e.code === 'chat-active') {
        toast.info('Finish or stop the current chat first.');
      } else toast.error(e instanceof ApiError ? e.message : 'Something went wrong.');
    } finally {
      setStartingChat(false);
    }
  };

  const section = view.kind === 'section' ? view.id : null;
  const wide = section === 'workflow' || section === 'agents';

  return (
    <div className="flex min-h-0 flex-1 flex-col md:flex-row">
      <nav
        aria-label="Settings sections"
        className="flex shrink-0 items-center gap-1 overflow-x-auto border-b p-2 md:w-[200px] md:flex-col md:items-stretch md:overflow-visible md:border-r md:border-b-0 md:p-3"
      >
        {SECTION_LIST.map((s) => {
          const selected = s.id === section;
          return (
            <a
              key={s.id}
              href={settingsSectionHash(s.id)}
              aria-current={selected ? 'page' : undefined}
              onClick={(e) => {
                e.preventDefault();
                if (!selected) go(settingsSectionHash(s.id));
              }}
              className={navLinkClass(selected)}
            >
              <s.icon className="size-4 shrink-0" aria-hidden />
              {s.label}
            </a>
          );
        })}
        {hasProjects && (
          <>
            <span aria-hidden className="mx-1 h-5 w-px shrink-0 bg-border md:hidden" />
            <span className="text-meta shrink-0 px-3 pt-4 pb-1 font-medium max-md:sr-only">
              Project
            </span>
            {PROJECT_LIST.map((p) => {
              const selected = view.kind === 'project' && view.sub === p.sub;
              return (
                <a
                  key={p.sub}
                  href={projectHash(p.sub)}
                  aria-current={selected ? 'page' : undefined}
                  onClick={(e) => {
                    e.preventDefault();
                    if (!selected) go(projectHash(p.sub));
                  }}
                  className={navLinkClass(selected)}
                >
                  <p.icon className="size-4 shrink-0" aria-hidden />
                  {p.label}
                </a>
              );
            })}
          </>
        )}
      </nav>
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
        <div className="flex min-h-full flex-col">
          {/* Every page starts at the same left edge, so nothing moves when you switch. Workflow and Agents & skills use the
              whole width, the others up to 1040px; they lay out their own columns by container query. */}
          <Page width="settings" className={cn('flex-1', pageDetail)}>
            <div className={cn('@container', !wide && 'max-w-[1040px]')}>
              {section === 'general' && (
                <Section title="General" description="How Shipline looks and behaves on this Mac.">
                  <div className="flex flex-col gap-6">
                    <AppearanceCard />
                    {/* Behaviour and New chats side by side from 760px of content width, else one column. */}
                    <div className="grid items-start gap-6 @[760px]:grid-cols-2">
                      <section className="flex flex-col gap-2" aria-labelledby="behaviour-heading">
                        <h3 id="behaviour-heading" className="text-section-title">
                          Behaviour
                        </h3>
                        <SettingsGroup>
                          <Notifications />
                          <OpenAtLogin />
                          <AppVersion />
                        </SettingsGroup>
                      </section>
                      <NewChatsGroup />
                    </div>
                  </div>
                </Section>
              )}
              {section === 'accounts' && (
                <Section
                  title="Accounts & tools"
                  description="What Shipline uses on this Mac. Each sign-in stays with its own tool; Shipline never sees your passwords."
                >
                  <AccountsList />
                </Section>
              )}
              {section === 'workflow' && (
                <Section
                  title="Workflow"
                  description="One set of tasks, rules and guardrails for every project you open here. Each project's commands are under Project > Commands."
                  action={
                    <Button
                      variant="soft"
                      size="sm"
                      disabled={startingChat}
                      onClick={() => void tailor()}
                    >
                      Tailor with Claude
                    </Button>
                  }
                >
                  <RulesAndConfig
                    initialTab={tab}
                    initialStep={step}
                    onNavigate={navigate}
                    onDirtyChange={setDirty}
                    saveSlot={saveSlot}
                  />
                </Section>
              )}
              {section === 'review' && (
                <Section
                  title="Live review"
                  description="Ask Claude what happened in a task or chat, or let it review each task by itself within a daily budget."
                >
                  <LiveReviewSection />
                </Section>
              )}
              {section === 'agents' && (
                <Section
                  title="Agents & skills"
                  description={
                    isLocalBrowser()
                      ? "Shipline's agents and skills come with the app and can't be edited: duplicate an agent to make it your own. Your own can be created, edited and deleted here."
                      : 'Where each agent and skill is used. Create, edit and delete your own on your computer.'
                  }
                >
                  <AgentsSection settingsDirty={dirty} navigate={navigate} />
                </Section>
              )}
              {section === 'phone' && (
                <Section
                  title="Phone access"
                  description="Use Shipline from your own phone over Tailscale."
                >
                  <PhoneAccess bare />
                </Section>
              )}
              {section === 'about' && (
                <Section
                  title="About & diagnostics"
                  description="The app's version, housekeeping and what is running on this Mac."
                >
                  <AboutDiagnostics />
                </Section>
              )}
              {view.kind === 'project' && (
                <ProjectSettings
                  projects={projects}
                  projectId={projectId}
                  sub={view.sub}
                  go={go}
                  onOpenFolder={onOpenFolder}
                  onDirtyChange={setDirty}
                  saveSlot={saveSlot}
                  renderState={renderState}
                />
              )}
            </div>
          </Page>
          <div ref={setSaveSlot} className="sticky bottom-0 z-10 empty:hidden" />
        </div>
      </div>

      <Dialog open={asking !== null} onOpenChange={(o) => !o && setAsking(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Discard changes?</DialogTitle>
            <DialogDescription>
              The settings you edited are not saved. Leaving this section throws them away.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setAsking(null)}>
              Keep editing
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                const next = asking;
                setAsking(null);
                if (!next) return;
                discarding.current = true;
                navigate(next);
                discarding.current = false;
              }}
            >
              Discard
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
