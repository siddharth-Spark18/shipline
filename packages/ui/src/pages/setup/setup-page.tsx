import { Fragment, useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeftIcon, ChevronRightIcon } from 'lucide-react';
import { toast } from 'sonner';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { DiffView } from '@/components/diff-view';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { AllowedCommands } from '@/pages/setup/allowed-commands';
import { AgentsSkills } from '@/pages/setup/agents-skills';
import { PhoneAccess } from '@/pages/setup/phone-access';
import { ConfigForm } from '@/pages/setup/config-form';
import { buildEntries } from '@/pages/setup/config-edits';
import { MachineBanner } from '@/pages/setup/machine-setup';
import { MaintenancePage } from '@/pages/setup/maintenance-page';
import { GuardrailsSection } from '@/pages/setup/guardrails-section';
import { SaveDialog, fileLabel } from '@/pages/setup/save-dialog';
import { SetupHub, SetupHubSkeleton } from '@/pages/setup/setup-hub';
import { useIsMobile } from '@/hooks/use-mobile';
import { ApiError, api } from '@/lib/api';
import { isDesktop } from '@/lib/desktop';
import { queryKeys } from '@/lib/events';
import { setupHash, type SetupSub } from '@/lib/routes';
import type { ConfigModel, ValidationIssue, VersionState } from '@/lib/types';

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Shown in the desktop app on a repo that has Shipline committed: the app uses that setup and never edits it. */
function ManagedNote() {
  return (
    <Alert>
      <AlertTitle>Managed by the Shipline CLI in this repo</AlertTitle>
      <AlertDescription>
        Shipline is committed in this repo, so chats here use the repo&apos;s own setup. It can be
        looked at here, and changed with the Shipline CLI.
      </AlertDescription>
    </Alert>
  );
}

const SETUP_MESSAGE = '/shipline-setup';
/** A machine project's skills come from the `shipline` plugin, so the command carries its prefix. */
const MACHINE_SETUP_MESSAGE = '/shipline:shipline-setup';

const PAGE_TITLE = {
  guardrails: 'Guardrails',
  agents: 'Agents & skills',
  phone: 'Phone access',
  config: 'Commands',
  maintenance: 'Maintenance',
  allowed: 'Allowed commands',
} as const;

export default function SetupPage({
  repoId,
  sub,
  navigate,
  versionState,
  versionMessage = null,
  managedByCli = false,
  onChatStarted,
}: {
  repoId: string;
  /** Which page of Setup the address names (see lib/routes.ts). */
  sub: SetupSub;
  /** Go to another address (a hash). */
  navigate: (hash: string) => void;
  versionState: VersionState | undefined;
  /** The server's text for a repo that is read-only here. */
  versionMessage?: string | null;
  /** The desktop app, and Shipline is committed in this repo: the CLI owns the setup, so every page is read-only. */
  managedByCli?: boolean;
  /** Called with the id of the chat started by "Tailor with Claude", so the app can show it. */
  onChatStarted: (id: string) => void;
}) {
  const queryClient = useQueryClient();
  const mobile = useIsMobile();
  const readOnly = versionState === 'repo-newer' || versionState === 'pre-1.0' || managedByCli;

  const { data, dataUpdatedAt, error, isPending, refetch } = useQuery({
    queryKey: queryKeys.setup,
    queryFn: api.setup,
    staleTime: Infinity,
  });

  // The edit copy of config.yml. Whenever the file is (re)loaded from disk it starts over from it.
  const [loaded, setLoaded] = useState(false);
  const [config, setConfig] = useState<ConfigModel | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [startingChat, setStartingChat] = useState(false);

  useEffect(() => {
    if (data) {
      setConfig(data.config.model ? structuredClone(data.config.model) : null);
      setLoaded(true);
    }
  }, [data, dataUpdatedAt]);

  const entries = useMemo(
    () => (data && loaded ? buildEntries(data, config) : []),
    [data, loaded, config],
  );
  const entriesJson = JSON.stringify(entries);
  const debouncedJson = useDebounced(entriesJson, 300);

  // Live preview, 300 ms after the last edit. The server runs the whole save pipeline without writing.
  const preview = useQuery({
    queryKey: ['setup-preview', debouncedJson],
    queryFn: () => api.previewSetup({ files: JSON.parse(debouncedJson) }),
    enabled: debouncedJson !== '[]',
    staleTime: 0,
    gcTime: 0,
  });
  const previewPending = entriesJson !== debouncedJson || preview.isFetching;
  const previewData =
    entriesJson === debouncedJson && entries.length > 0 ? preview.data : undefined;

  const save = useMutation({
    mutationFn: () => api.saveSetup({ files: entries }),
    onSuccess: async () => {
      setDialogOpen(false);
      toast.success(
        data?.mode === 'machine'
          ? 'Saved. This applies to every repo opened without installing.'
          : 'Saved. Commit these files so teammates get the change.',
      );
      await queryClient.invalidateQueries({ queryKey: queryKeys.setup });
      await queryClient.invalidateQueries({ queryKey: queryKeys.tasks });
    },
  });

  if (isPending || !loaded) {
    return error ? (
      <Alert variant="destructive">
        <AlertTitle>Could not load the setup files</AlertTitle>
        <AlertDescription className="flex flex-col items-start gap-2">
          {error.message}
          <Button variant="outline" size="sm" onClick={() => void refetch()}>
            Retry
          </Button>
        </AlertDescription>
      </Alert>
    ) : sub.page === 'hub' ? (
      <SetupHubSkeleton />
    ) : (
      <p className="text-sm text-muted-foreground">Loading...</p>
    );
  }
  if (!data) return null;
  const machine = data.mode === 'machine';

  const startSetupChat = async () => {
    setStartingChat(true);
    try {
      const { id } = await api.createChat(machine ? MACHINE_SETUP_MESSAGE : SETUP_MESSAGE);
      void queryClient.invalidateQueries({ queryKey: queryKeys.chats });
      onChatStarted(id);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'chat-active') {
        toast.info('Finish or stop the current chat first.');
      } else toast.error(e instanceof ApiError ? e.message : 'Something went wrong.');
    } finally {
      setStartingChat(false);
    }
  };

  const saveError = save.error;
  const conflict = saveError instanceof ApiError && saveError.status === 409;
  const saveIssues: ValidationIssue[] =
    saveError instanceof ApiError &&
    saveError.code === 'invalid' &&
    Array.isArray(saveError.details)
      ? (saveError.details as ValidationIssue[])
      : [];

  const reload = async () => {
    save.reset();
    setDialogOpen(false);
    await refetch();
  };

  // The breadcrumb: Setup, or Setup > <page>.
  const crumbs: { label: string; to: string | null }[] = [
    { label: 'Setup', to: setupHash(repoId) },
  ];
  if (sub.page !== 'hub') crumbs.push({ label: PAGE_TITLE[sub.page], to: null });

  const renderPage = () => {
    switch (sub.page) {
      case 'hub':
        return (
          <SetupHub
            repoId={repoId}
            data={data}
            config={config}
            readOnly={readOnly}
            readOnlyMessage={versionMessage}
            managedByCli={managedByCli}
            machine={machine}
            startingChat={startingChat}
            onRunSetup={() => void startSetupChat()}
          />
        );
      case 'guardrails':
        return (
          <GuardrailsSection
            key={dataUpdatedAt}
            model={config}
            readOnly={readOnly}
            onChange={setConfig}
          />
        );
      case 'agents':
        return (
          <>
            {machine && (
              <Alert className="mb-4">
                <AlertTitle>Shipline&apos;s agents are part of the machine setup</AlertTitle>
                <AlertDescription>
                  They come with the app as a plugin and can&apos;t be added or removed per repo.
                  Your own agents and skills in the repo still work.
                </AlertDescription>
              </Alert>
            )}
            <AgentsSkills
              data={data}
              config={config}
              onConfigChange={setConfig}
              readOnly={readOnly || machine}
              hasOtherEdits={entries.length > 0}
              onReload={() => void reload()}
            />
          </>
        );
      case 'phone':
        return <PhoneAccess />;
      case 'config':
        return (
          <ConfigForm
            file={data.config}
            model={config}
            onChange={setConfig}
            readOnly={readOnly}
            machineRepoId={machine ? repoId : undefined}
          />
        );
      case 'maintenance':
        return <MaintenancePage machineRepoId={machine ? repoId : undefined} />;
      case 'allowed':
        return <AllowedCommands />;
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        {sub.page !== 'hub' && (
          <Button
            variant="outline"
            size="sm"
            className="max-md:h-11"
            onClick={() => navigate(setupHash(repoId))}
          >
            <ArrowLeftIcon /> Back
          </Button>
        )}
        <nav aria-label="Breadcrumb" className="min-w-0">
          <ol className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">
            {crumbs.map((c, i) => (
              <Fragment key={i}>
                {i > 0 && <ChevronRightIcon className="size-3" aria-hidden />}
                <li className="min-w-0 truncate">
                  {c.to ? (
                    <a className="underline-offset-2 hover:underline" href={c.to}>
                      {c.label}
                    </a>
                  ) : (
                    <b
                      className="text-foreground"
                      aria-current={i === crumbs.length - 1 ? 'page' : undefined}
                    >
                      {c.label}
                    </b>
                  )}
                </li>
              </Fragment>
            ))}
          </ol>
        </nav>
        {entries.length === 0 && (
          <Button variant="ghost" size="sm" className="ml-auto" onClick={() => void reload()}>
            Reload from disk
          </Button>
        )}
      </div>

      {machine && <MachineBanner />}
      {managedByCli && isDesktop() && sub.page !== 'hub' && <ManagedNote />}
      <div className="min-w-0">{renderPage()}</div>

      {sub.page === 'hub' && entries.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              Preview of the files as they will be written
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            {previewPending && !previewData && (
              <p className="text-sm text-muted-foreground">Updating...</p>
            )}
            {preview.error && entriesJson === debouncedJson && (
              <p className="text-sm text-destructive">{preview.error.message}</p>
            )}
            {previewData?.files.map((f) => (
              <Collapsible key={fileLabel(f)} className="rounded-lg border bg-card px-3 py-2">
                <CollapsibleTrigger className="font-mono text-sm">
                  {fileLabel(f)}
                </CollapsibleTrigger>
                <CollapsibleContent>
                  <Tabs defaultValue="diff" className="mt-2">
                    <TabsList>
                      <TabsTrigger value="diff">Diff</TabsTrigger>
                      <TabsTrigger value="file">Full file</TabsTrigger>
                    </TabsList>
                    <TabsContent value="diff">
                      <DiffView hunks={f.diff} className="max-h-96 overflow-auto" />
                    </TabsContent>
                    <TabsContent value="file">
                      <pre className="max-h-96 overflow-auto font-mono text-xs">
                        {f.text ?? '(file removed)'}
                      </pre>
                    </TabsContent>
                  </Tabs>
                </CollapsibleContent>
              </Collapsible>
            ))}
          </CardContent>
        </Card>
      )}

      {entries.length > 0 && (
        // Sticks to the bottom of the scrolling page (above the phone's tab bar) while there is something unsaved.
        <div
          role="region"
          aria-label="Unsaved changes"
          className="sticky bottom-0 z-10 -mx-4 -mb-4 flex items-center gap-2 border-t bg-card px-4 py-2 shadow-[0_-4px_16px_rgb(0_0_0/0.06)]"
        >
          <span className="min-w-0 flex-1 truncate text-sm" role="status">
            <span
              className="mr-2 inline-block size-2 rounded-full bg-enf-warn align-middle"
              aria-hidden
            />
            {entries.length} unsaved {entries.length === 1 ? 'change' : 'changes'}
            <span className="text-muted-foreground"> · {entries.map(fileLabel).join(', ')}</span>
          </span>
          <Button variant="outline" size={mobile ? 'lg' : 'sm'} onClick={() => void reload()}>
            Discard
          </Button>
          <Button
            size={mobile ? 'lg' : 'sm'}
            disabled={readOnly}
            onClick={() => setDialogOpen(true)}
          >
            Save
          </Button>
        </div>
      )}

      <SaveDialog
        open={dialogOpen}
        onOpenChange={(open) => {
          setDialogOpen(open);
          if (!open) save.reset();
        }}
        preview={previewData}
        previewLoading={previewPending}
        previewError={entriesJson === debouncedJson ? preview.error : null}
        readOnly={readOnly}
        saving={save.isPending}
        saveError={saveError}
        saveIssues={saveIssues}
        conflict={conflict}
        onSave={() => save.mutate()}
        onReload={() => void reload()}
      />
    </div>
  );
}
