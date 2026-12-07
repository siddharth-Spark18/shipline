import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Field, FormCard } from '@/components/field';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import {
  jiraProjectError,
  plansDirError,
  withDevCommand,
  withJiraProject,
  withPlansDir,
  withPlansOutOfRepo,
} from '@/pages/setup/config-edits';
import { OtherFields } from '@/pages/setup/other-fields';
import type { ConfigModel, SetupFile } from '@/lib/types';

// `skills` is edited in the Agents & skills section and the guardrail keys in the Guardrails section, so none of
// them is listed as an "other field" here.
const TOP_KEYS = [
  'branch_pattern',
  'stale_task_days',
  'jira_project',
  'plans_dir',
  'commands',
  'skills',
  'rails',
  'rails_commands',
  'protected_paths',
  'scope_check',
];
const COMMAND_KEYS = ['test', 'lint', 'build'];
const COMMAND_HELP: Record<string, string> = {
  test: 'Runs the tests, for example npm test.',
  lint: 'Runs the linter, for example npm run lint.',
  build: 'Builds the project, for example npm run build.',
};

function patternError(v: string | null | undefined): string | null {
  if (!v) return null;
  if (!v.includes('{slug}')) return 'Must contain {slug}';
  for (const m of v.matchAll(/\{([^}]*)\}/g)) {
    if (!['key', 'slug', 'type'].includes(m[1]))
      return `{${m[1]}} is not allowed; use {key}, {slug} or {type}`;
  }
  return null;
}

function TextField({
  id,
  label,
  value,
  error,
  hint,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  error?: string | null;
  hint?: string;
  disabled?: boolean;
  onChange: (v: string) => void;
}) {
  return (
    <Field id={id} label={label} help={hint} error={error}>
      {(p) => (
        <Input
          {...p}
          className="font-mono"
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </Field>
  );
}

export function ConfigForm({
  file,
  model,
  onChange,
}: {
  file: SetupFile<ConfigModel>;
  model: ConfigModel | null;
  onChange: (model: ConfigModel) => void;
}) {
  if (file.parseError !== undefined || !model) {
    return (
      <div className="flex flex-col gap-3">
        <Alert variant="destructive">
          <AlertTitle>config.yml does not parse</AlertTitle>
          <AlertDescription>
            It is shown read-only. Fix it by hand, then reload.
            <br />
            {file.parseError}
          </AlertDescription>
        </Alert>
        <pre className="overflow-auto rounded-md border bg-muted p-3 font-mono text-xs">
          {file.raw}
        </pre>
      </div>
    );
  }

  // Command values may be empty strings: the shipped config.yml has `test: ""`.
  const setCommand = (key: string, value: string) =>
    onChange({ ...model, commands: { ...(model.commands ?? {}), [key]: value } });
  const setBranchPattern = (value: string) => {
    const next = { ...model };
    if (value === '') delete next.branch_pattern;
    else next.branch_pattern = value;
    onChange(next);
  };
  const setStaleDays = (v: string) => {
    const next = { ...model };
    if (v.trim() === '') delete next.stale_task_days;
    else if (/^\d+$/.test(v.trim())) next.stale_task_days = Number(v.trim());
    else return;
    onChange(next);
  };

  return (
    <div className="flex flex-col gap-4">
      <h2 className="font-mono text-sm">config.yml</h2>

      <FormCard
        title="Commands"
        description={
          <>
            <span className="font-mono">stage.mjs check</span> (the Test step) runs only the
            commands you set here. Shipline detected some when it was installed.
          </>
        }
      >
        <div className="grid gap-4 sm:grid-cols-3">
          {COMMAND_KEYS.map((k) => (
            <TextField
              key={k}
              id={`cfg-cmd-${k}`}
              label={k}
              value={(model.commands?.[k] as string | undefined) ?? ''}
              hint={COMMAND_HELP[k]}
              onChange={(v) => setCommand(k, v)}
            />
          ))}
        </div>
        <TextField
          id="cfg-cmd-dev"
          label="Dev server"
          value={(model.commands?.dev as string | undefined) ?? ''}
          hint="Starts the app from the chat's Preview tab, for example npm run dev. stage.mjs check never runs it."
          onChange={(v) => onChange(withDevCommand(model, v))}
        />
        {model.commands && <OtherFields value={model.commands} known={[...COMMAND_KEYS, 'dev']} />}
      </FormCard>

      <FormCard
        title="Tasks and tickets"
        description="How branches are named and when a task counts as stale."
      >
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            id="cfg-branch-pattern"
            label="Branch pattern"
            value={model.branch_pattern ?? ''}
            error={patternError(model.branch_pattern)}
            hint="{key}, {slug} and {type} (the task type: feat, fix, chore, docs or refactor); {slug} is required."
            onChange={setBranchPattern}
          />
          <TextField
            id="cfg-stale-task-days"
            label="Stale task days"
            value={
              model.stale_task_days === undefined || model.stale_task_days === null
                ? ''
                : String(model.stale_task_days)
            }
            error={
              model.stale_task_days !== undefined &&
              model.stale_task_days !== null &&
              model.stale_task_days < 1
                ? 'Must be 1 or more'
                : null
            }
            hint="Tasks idle longer than this are listed as a count at session start (default 14)."
            onChange={setStaleDays}
          />
          <TextField
            id="cfg-jira-project"
            label="Jira project"
            value={typeof model.jira_project === 'string' ? model.jira_project : ''}
            error={jiraProjectError(model.jira_project)}
            hint="Optional, for example PROJ. The New chat ticket list shows only this project's tickets."
            onChange={(v) => onChange(withJiraProject(model, v))}
          />
        </div>
      </FormCard>

      <FormCard
        title="Plans"
        description="Where a task's plan and wireframes are written. In the repo they are committed with the PR."
      >
        <div className="flex flex-col gap-4">
          <TextField
            id="cfg-plans-dir"
            label="Plans folder"
            value={typeof model.plans_dir === 'string' ? model.plans_dir : ''}
            error={plansDirError(model.plans_dir)}
            disabled={model.plans_dir === false}
            hint="A folder inside the repo, for example docs/plans (the default). Each task writes <task>.md and <task>.wireframes.html there."
            onChange={(v) => onChange(withPlansDir(model, v))}
          />
          <div className="flex items-center gap-3">
            <Switch
              id="cfg-plans-out"
              checked={model.plans_dir === false}
              onCheckedChange={(on) => onChange(withPlansOutOfRepo(model, on))}
            />
            <Label htmlFor="cfg-plans-out">
              Keep plans out of the repo (they stay in the task folder under ~/.shipline)
            </Label>
          </div>
        </div>
      </FormCard>

      <OtherFields value={model} known={TOP_KEYS} />
    </div>
  );
}
