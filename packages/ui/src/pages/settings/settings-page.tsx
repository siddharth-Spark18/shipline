import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRoundIcon, ScrollTextIcon, Settings2Icon, type LucideIcon } from 'lucide-react';
import { cn } from 'cn';
import { toast } from 'sonner';
import { AccountsList } from '@/components/accounts-list';
import { DiffView } from '@/components/diff-view';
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
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { ApiError, api } from '@/lib/api';
import { desktop } from '@/lib/desktop';
import { enableNotifications, useNotifyState } from '@/lib/notifications';
import { SETTINGS_SECTIONS, settingsSectionHash, type SettingsSection } from '@/lib/routes';
import type {
  ConfigModel,
  MachineSettings,
  MachineSettingsEntry,
  PreviewResponse,
} from '@/lib/types';
import { AppearanceCard } from '@/pages/setup/appearance-card';
import { ConfigForm } from '@/pages/setup/config-form';
import { SettingsGroup, SettingsRow } from '@/pages/settings/settings-row';
import { isError, previewHasErrors } from '@/pages/setup/save-dialog';

function Section({
  id,
  title,
  description,
  children,
}: {
  id: string;
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-4" aria-labelledby={id}>
      <div className="flex flex-col gap-1">
        <h2 id={id} className="text-lg font-semibold">
          {title}
        </h2>
        {description && <p className="text-sm text-muted-foreground">{description}</p>}
      </div>
      {children}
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

/**
 * Shipline rules & config: the one config.yml and rules.md the app applies to every repo opened without installing. The commands
 * are each repo's own (its Setup page), so they are not here. Saving shows the diff first, like Setup.
 */
function RulesAndConfig({ onDirtyChange }: { onDirtyChange: (dirty: boolean) => void }) {
  const queryClient = useQueryClient();
  const settings = useQuery<MachineSettings>({
    queryKey: ['machine-settings'],
    queryFn: api.machineSettings,
    staleTime: Infinity,
  });
  const [config, setConfig] = useState<ConfigModel | null>(null);
  const [rules, setRules] = useState('');
  const [file, setFile] = useState<'config' | 'rules'>('config');
  const [review, setReview] = useState<{
    entries: MachineSettingsEntry[];
    preview: PreviewResponse;
  } | null>(null);

  useEffect(() => {
    const d = settings.data;
    if (!d) return;
    setConfig(d.config.model ? structuredClone(d.config.model) : null);
    setRules(d.rules.raw ?? '');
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
    mutationFn: () => api.previewMachineSettings(entries),
    onSuccess: (preview) => setReview({ entries, preview }),
    onError: (e) => toast.error(e instanceof Error ? e.message : "Couldn't prepare the changes"),
  });
  const save = useMutation({
    mutationFn: (files: MachineSettingsEntry[]) => api.saveMachineSettings(files),
    onSuccess: async () => {
      setReview(null);
      toast.success('Saved. This applies to every repo opened without installing.');
      await queryClient.invalidateQueries({ queryKey: ['machine-settings'] });
    },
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

  return (
    <div className="flex flex-col gap-4">
      <Tabs value={file} onValueChange={(v) => setFile(v as 'config' | 'rules')}>
        <TabsList>
          <TabsTrigger value="config" className="font-mono text-foreground/75">
            config.yml
            {config && !same(config, settings.data.config.model) && <ChangedDot />}
          </TabsTrigger>
          <TabsTrigger value="rules" className="font-mono text-foreground/75">
            rules.md
            {rules !== (settings.data.rules.raw ?? '') && <ChangedDot />}
          </TabsTrigger>
        </TabsList>
        <TabsContent value="config" className="mt-2">
          <ConfigForm file={settings.data.config} model={config} onChange={setConfig} globalOnly />
        </TabsContent>
        <TabsContent value="rules" className="mt-2 flex flex-1 flex-col gap-2">
          <Label htmlFor="machine-rules" className="font-mono text-sm">
            rules.md
          </Label>
          <p className="text-xs text-muted-foreground">
            The rules for each step of the standard path. Claude follows them in every repo you open
            here.
          </p>
          <Textarea
            id="machine-rules"
            className="min-h-[calc(100vh-3rem-160px)] font-mono text-xs"
            value={rules}
            onChange={(e) => setRules(e.target.value)}
          />
        </TabsContent>
      </Tabs>
      <div className="sticky bottom-0 z-10 -mx-4 -mb-6 flex flex-wrap gap-2 border-t bg-background px-4 py-3 md:-mx-8 md:px-8">
        <Button disabled={entries.length === 0 || ask.isPending} onClick={() => ask.mutate()}>
          {ask.isPending ? 'Preparing…' : 'Review changes'}
        </Button>
        <Button
          variant="outline"
          disabled={entries.length === 0}
          onClick={() => {
            setConfig(
              settings.data?.config.model ? structuredClone(settings.data.config.model) : null,
            );
            setRules(settings.data?.rules.raw ?? '');
          }}
        >
          Discard changes
        </Button>
      </div>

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

const SECTION_LIST: { id: SettingsSection; label: string; icon: LucideIcon }[] = [
  { id: 'general', label: 'General', icon: Settings2Icon },
  { id: 'accounts', label: 'Accounts & tools', icon: KeyRoundIcon },
  { id: 'shipline', label: 'Shipline rules & config', icon: ScrollTextIcon },
];

/** The section last used in this window's storage, or General. */
function lastSection(): SettingsSection {
  try {
    const v = window.localStorage.getItem(SECTION_KEY);
    return SETTINGS_SECTIONS.find((x) => x === v) ?? 'general';
  } catch {
    return 'general';
  }
}

/**
 * The desktop app's Settings (Cmd+,): a list of sections on the left (a segmented control on top in a narrow window) and the
 * open section on the right, scrolling on its own. The section is in the address (`#/settings/accounts`); a bare `#/settings`
 * opens the section last used.
 */
export default function SettingsPage({
  section: sectionProp,
  navigate,
}: {
  /** The section the address names, or null for a bare `#/settings`. */
  section: SettingsSection | null;
  navigate: (hash: string) => void;
}) {
  const [last] = useState(lastSection);
  const section = sectionProp ?? last;
  const [dirty, setDirty] = useState(false);
  const [asking, setAsking] = useState<SettingsSection | null>(null);

  useEffect(() => {
    try {
      window.localStorage.setItem(SECTION_KEY, section);
    } catch {
      // Blocked storage: the next Cmd+, opens General.
    }
  }, [section]);

  const goTo = (next: SettingsSection) => {
    if (next === section) return;
    // Unsaved edits in the rules & config editor are lost when it closes, so ask first.
    if (dirty && section === 'shipline') setAsking(next);
    else navigate(settingsSectionHash(next));
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col md:flex-row">
      <nav
        aria-label="Settings sections"
        className="flex shrink-0 gap-1 overflow-x-auto border-b p-2 md:w-[220px] md:flex-col md:overflow-visible md:border-r md:border-b-0 md:p-3"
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
                goTo(s.id);
              }}
              className={cn(
                'flex min-h-9 items-center gap-2 rounded-md px-3 py-1.5 text-sm font-medium whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-ring/50',
                selected
                  ? 'bg-accent text-accent-foreground'
                  : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground',
              )}
            >
              <s.icon className="size-4 shrink-0" aria-hidden />
              {s.label}
            </a>
          );
        })}
      </nav>
      <div className="min-h-0 min-w-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[880px] px-4 py-6 md:px-8">
          {section === 'general' && (
            <Section id="settings-general" title="General">
              <AppearanceCard />
              <SettingsGroup>
                <Notifications />
                <OpenAtLogin />
              </SettingsGroup>
            </Section>
          )}
          {section === 'accounts' && (
            <Section
              id="settings-accounts"
              title="Accounts & tools"
              description="What Shipline uses on this Mac. Each sign-in stays with its own tool; Shipline never sees your passwords."
            >
              <AccountsList />
            </Section>
          )}
          {section === 'shipline' && (
            <Section
              id="settings-rules"
              title="Shipline rules & config"
              description="One config and one set of rules for every repo you open here. Each repo's commands are on its own Setup page."
            >
              <RulesAndConfig onDirtyChange={setDirty} />
            </Section>
          )}
        </div>
      </div>

      <Dialog open={asking !== null} onOpenChange={(o) => !o && setAsking(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Discard changes?</DialogTitle>
            <DialogDescription>
              The rules & config you edited are not saved. Leaving this section throws them away.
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
                if (next) navigate(settingsSectionHash(next));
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
