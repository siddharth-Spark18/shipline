import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { DiffView } from '@/components/diff-view';
import { Field, FormCard } from '@/components/field';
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
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { ApiError, api } from '@/lib/api';
import { cn } from '@/lib/cn';
import { useIsApp } from '@/lib/desktop';
import { queryKeys } from '@/lib/events';
import { useMachineRepo } from '@/lib/queries';
import type { MachineCommands, TerminalPreview } from '@/lib/types';

/** Above every Setup page of a machine project: the config shown is shared by all of them. */
export function MachineBanner() {
  return (
    <Alert>
      <AlertTitle>This is your machine setup</AlertTitle>
      <AlertDescription>
        Changes apply to every repo opened without installing. Nothing here is written to a repo.
      </AlertDescription>
    </Alert>
  );
}

/** The QA field's help text (Settings and the committed-repo form say the same). */
export const QA_HELP =
  'Starts a separate copy of the app for QA, for example with test data. Empty: QA uses the app in Preview. It isolates the app QA opens, not the other command cases.';

const COMMANDS = [
  { key: 'test', label: 'test', help: 'Runs the tests, for example npm test.' },
  { key: 'lint', label: 'lint', help: 'Runs the linter, for example npm run lint.' },
  { key: 'build', label: 'build', help: 'Builds the project, for example npm run build.' },
  {
    key: 'dev',
    label: 'Dev server',
    help: "Starts the app from the chat's Preview tab, for example npm run dev.",
  },
  {
    key: 'qa',
    label: 'QA',
    help: QA_HELP,
  },
] as const;

/**
 * "Commands for this repo" (a machine project): what detection found, editable. The commands belong to this repo alone (they
 * are kept in its task data, not in the repo); the rest of the config is shared. Re-detect puts the detected ones back and
 * keeps them current at every open.
 */
export function MachineCommandsCard({
  repoId,
  onDirtyChange,
  saveSlot,
}: {
  repoId: string;
  /** Settings: told whether the commands have unsaved edits (it asks before leaving them). */
  onDirtyChange?: (dirty: boolean) => void;
  /** Settings: where the save bar goes (the bottom of the section's scroll area). Without it the bar follows the card. */
  saveSlot?: HTMLElement | null;
}) {
  const queryClient = useQueryClient();
  const repo = useMachineRepo(repoId);
  const [draft, setDraft] = useState<MachineCommands | null>(null);
  /** A refused command (400 `bad-command`): shown at its field until the field is edited or the next save. */
  const [problem, setProblem] = useState<{ field: string; message: string } | null>(null);

  useEffect(() => {
    // An older server has no `qa`: the field starts empty.
    if (repo.data) setDraft({ ...repo.data.commands, qa: repo.data.commands.qa ?? '' });
  }, [repo.data]);

  const changed =
    !!repo.data &&
    !!draft &&
    COMMANDS.some((c) => draft[c.key] !== (repo.data.commands[c.key] ?? ''));
  useEffect(() => {
    onDirtyChange?.(changed);
    return () => onDirtyChange?.(false);
  }, [changed, onDirtyChange]);

  const saved = (data: unknown) => {
    queryClient.setQueryData(['machine-repo', repoId], data);
    void queryClient.invalidateQueries({ queryKey: queryKeys.setup });
  };
  const save = useMutation({
    mutationFn: () => {
      setProblem(null);
      return api.setMachineCommands(repoId, { commands: draft ?? {} });
    },
    onSuccess: (data) => {
      saved(data);
      toast.success('Commands saved for this repo.');
    },
    onError: (e) => {
      if (e instanceof ApiError && e.code === 'bad-command') {
        const d = (e.details ?? {}) as { field?: unknown; message?: unknown };
        setProblem({
          field: typeof d.field === 'string' ? d.field : '',
          message: typeof d.message === 'string' ? d.message : e.message,
        });
        return;
      }
      toast.error(e instanceof Error ? e.message : "Couldn't save the commands");
    },
  });
  const redetect = useMutation({
    mutationFn: () => api.setMachineCommands(repoId, { redetect: true }),
    onSuccess: (data) => {
      saved(data);
      toast.success('Commands detected again.');
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Couldn't detect the commands"),
  });

  if (repo.error) {
    return (
      <p className="text-sm text-destructive" role="alert">
        {repo.error.message}
      </p>
    );
  }
  if (!repo.data || !draft) return <p className="text-sm text-muted-foreground">Loading...</p>;
  const dirtyCount = COMMANDS.filter(
    (c) => draft[c.key] !== (repo.data.commands[c.key] ?? ''),
  ).length;
  const edit = (key: keyof MachineCommands, value: string) => {
    setDraft({ ...draft, [key]: value });
    if (problem?.field === key) setProblem(null);
  };
  const errorOf = (key: string) => (problem?.field === key ? problem.message : null);
  const saveBar = (
    <SaveBar
      dirtyCount={dirtyCount}
      saving={save.isPending}
      onSave={() => save.mutate()}
      onDiscard={() => {
        setDraft({ ...repo.data.commands, qa: repo.data.commands.qa ?? '' });
        setProblem(null);
      }}
    />
  );

  return (
    <>
      <FormCard
        title="Commands for this repo"
        description={
          <>
            The Test step runs these.{' '}
            {repo.data.commandsEdited
              ? 'You edited them, so they are not detected again.'
              : 'They are detected from the repo each time you open it.'}
          </>
        }
      >
        <div className="grid gap-4 sm:grid-cols-3">
          {COMMANDS.filter((c) => c.key !== 'dev' && c.key !== 'qa').map((c) => (
            <Field
              key={c.key}
              id={`machine-cmd-${c.key}`}
              label={c.label}
              help={c.help}
              error={errorOf(c.key)}
            >
              {(p) => (
                <Input
                  {...p}
                  className="font-mono"
                  value={draft[c.key]}
                  onChange={(e) => edit(c.key, e.target.value)}
                />
              )}
            </Field>
          ))}
        </div>
        <Field
          id="machine-cmd-dev"
          label="Dev server"
          help={COMMANDS[3].help}
          error={errorOf('dev')}
        >
          {(p) => (
            <Input
              {...p}
              className="font-mono"
              value={draft.dev}
              onChange={(e) => edit('dev', e.target.value)}
            />
          )}
        </Field>
        <Field id="machine-cmd-qa" label="QA" help={QA_HELP} error={errorOf('qa')}>
          {(p) => (
            <Input
              {...p}
              className="font-mono"
              value={draft.qa}
              onChange={(e) => edit('qa', e.target.value)}
            />
          )}
        </Field>
        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={redetect.isPending}
            onClick={() => redetect.mutate()}
          >
            Re-detect
          </Button>
        </div>
      </FormCard>
      {saveSlot === undefined ? saveBar : saveSlot ? createPortal(saveBar, saveSlot) : null}
    </>
  );
}

/**
 * Setup > Maintenance, for a machine project: the terminal toggle. Off by default. On, plain `claude` in a terminal in this
 * repo is guarded the same way, through .claude/settings.local.json (git-ignored). Every change shows what will be written first.
 */
export function TerminalToggle({
  repoId,
  bare = false,
}: {
  repoId: string;
  /** Without its own "Terminal" heading (Settings > Project > Terminal access has the section title). */
  bare?: boolean;
}) {
  const queryClient = useQueryClient();
  const repo = useMachineRepo(repoId);
  const [target, setTarget] = useState<{ on: boolean; preview: TerminalPreview } | null>(null);

  const ask = useMutation({
    mutationFn: (on: boolean) => api.previewMachineTerminal(repoId, on),
    onSuccess: (preview, on) => setTarget({ on, preview }),
    onError: (e) => toast.error(e instanceof Error ? e.message : "Couldn't prepare the change"),
  });
  const apply = useMutation({
    mutationFn: (on: boolean) => api.setMachineTerminal(repoId, on),
    onSuccess: (data, on) => {
      queryClient.setQueryData(['machine-repo', repoId], data);
      setTarget(null);
      toast.success(
        on ? 'Terminal sessions in this repo now use Shipline.' : 'Terminal setting removed.',
      );
    },
  });

  const inApp = useIsApp();
  const data = repo.data;
  const on = data?.terminal ?? false;
  const notApplied = on && data && !data.terminalApplied;
  return (
    <section className="flex flex-col gap-2">
      {!bare && <h2 className="text-sm font-semibold">Terminal</h2>}
      <div
        className={cn(
          'flex flex-col gap-3 text-sm',
          inApp ? 'rounded-xl bg-muted/50 p-4' : 'rounded-lg border bg-card p-3',
        )}
      >
        <div className="flex items-center gap-3">
          <Switch
            id="machine-terminal"
            checked={on}
            disabled={!data || ask.isPending || apply.isPending}
            onCheckedChange={(next) => ask.mutate(next)}
          />
          <Label htmlFor="machine-terminal">Use Shipline in a terminal in this repo too</Label>
        </div>
        <p className="text-xs text-muted-foreground">
          Plain <code>claude</code> in a terminal here gets the same guardrails and workflow. It
          adds the hooks to <code>.claude/settings.local.json</code> in the repo, a file git
          ignores; nothing else in the repo changes.
        </p>
        {notApplied && (
          <Alert>
            <AlertTitle>Not applied</AlertTitle>
            <AlertDescription className="flex flex-wrap items-center gap-2">
              The setting is on, but <code>.claude/settings.local.json</code> no longer has it.
              <Button
                size="sm"
                variant="outline"
                disabled={ask.isPending}
                onClick={() => ask.mutate(true)}
              >
                Re-apply
              </Button>
            </AlertDescription>
          </Alert>
        )}
      </div>

      <Dialog open={target !== null} onOpenChange={(open) => !open && setTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {target?.on
                ? 'Turn on Shipline in the terminal?'
                : 'Turn off Shipline in the terminal?'}
            </DialogTitle>
            <DialogDescription>
              This changes a file in the repo folder: <code>{target?.preview.file}</code>
              {target?.preview.deleted ? ' (it is removed, nothing else was in it)' : ''}.
              {target?.preview.exclude
                ? ` ${target.preview.exclude.line} is also added to .git/info/exclude, so git ignores it.`
                : ''}
            </DialogDescription>
          </DialogHeader>
          {target && <DiffView hunks={target.preview.diff} className="max-h-72 overflow-auto" />}
          {target?.preview.note && (
            <p className="text-xs text-muted-foreground">{target.preview.note}</p>
          )}
          {apply.error && (
            <p className="text-sm text-destructive" role="alert">
              {apply.error instanceof ApiError ? apply.error.message : 'Could not save the change.'}
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setTarget(null)}>
              Cancel
            </Button>
            <Button disabled={apply.isPending} onClick={() => target && apply.mutate(target.on)}>
              {apply.isPending ? 'Saving...' : 'Write the change'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
