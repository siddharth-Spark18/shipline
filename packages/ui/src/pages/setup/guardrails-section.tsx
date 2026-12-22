import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Field, FormCard } from '@/components/field';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { useIsApp } from '@/lib/desktop';
import type { ConfigModel } from '@/lib/types';

const README_URL = 'https://github.com/siddharth-Spark18/shipline/blob/main/docs/guardrails.md';

type Level = 'deny' | 'ask' | 'off';
const LEVELS: { value: Level; label: string }[] = [
  { value: 'deny', label: 'Deny' },
  { value: 'ask', label: 'Ask' },
  { value: 'off', label: 'Off' },
];

/** The rails, their defaults for new installs, and what each one watches for. */
const RAILS: { id: string; name: string; description: string; fallback: Level }[] = [
  {
    id: 'force_push_default',
    name: 'Force-push to the default branch',
    description: 'git push --force (or +branch, --delete) on main, and git branch -D on it.',
    fallback: 'deny',
  },
  {
    id: 'push_default',
    name: 'Push to the default branch',
    description: 'Any git push whose target is the default branch.',
    fallback: 'ask',
  },
  {
    id: 'pipe_to_shell',
    name: 'Pipe a download into a shell',
    description: 'curl or wget piped into sh, bash, python, node and the like.',
    fallback: 'deny',
  },
  {
    id: 'print_credentials',
    name: 'Print credentials',
    description: 'cat, grep or printenv on .env, keys, ~/.ssh or ~/.aws, or echoing a token.',
    fallback: 'deny',
  },
  {
    id: 'read_credentials',
    name: 'Read credential files',
    description: 'The Read tool on those same files.',
    fallback: 'ask',
  },
  {
    id: 'deploy',
    name: 'Deploy commands',
    description: 'kubectl apply, terraform apply, fly deploy, npm run deploy and the like.',
    fallback: 'ask',
  },
  {
    id: 'migrate',
    name: 'Database migrations',
    description: 'prisma migrate deploy, rails db:migrate, alembic upgrade and the like.',
    fallback: 'ask',
  },
  {
    id: 'install_packages',
    name: 'Install packages',
    description:
      'npm/pip/cargo add of a named package, npx of a package that is not a dependency, global installs. The prompt names the packages.',
    fallback: 'ask',
  },
  {
    id: 'agent_config',
    name: 'Agent configuration',
    description: 'Edits to .claude/**, .shipline/**, CLAUDE.md and .mcp.json.',
    fallback: 'ask',
  },
];

const isLevel = (v: unknown): v is Level => v === 'deny' || v === 'ask' || v === 'off';

/** How many rails are on deny and on ask, with each rail's default for the ones the config doesn't set. */
export function railCounts(model: ConfigModel | null): { deny: number; ask: number } {
  const counts = { deny: 0, ask: 0 };
  for (const r of RAILS) {
    const raw = model?.rails?.[r.id];
    const value: Level = isLevel(raw) ? raw : r.fallback;
    if (value === 'deny') counts.deny++;
    else if (value === 'ask') counts.ask++;
  }
  return counts;
}

/** One value per line. Uncontrolled, so a trailing newline survives while typing. */
function LinesField({
  id,
  label,
  hint,
  value,
  placeholder,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  hint?: string;
  value: string[];
  placeholder?: string;
  disabled?: boolean;
  onChange: (lines: string[]) => void;
}) {
  return (
    <Field id={id} label={label} help={hint}>
      {(p) => (
        <Textarea
          {...p}
          className="min-h-20 font-mono text-xs"
          defaultValue={value.join('\n')}
          placeholder={placeholder}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value.split('\n').filter((l) => l.trim() !== ''))}
        />
      )}
    </Field>
  );
}

/**
 * The Guardrails section: each rail's deny / ask / off, the protected paths, the extra deploy, migrate and
 * install commands and the scope check. All of it lives in config.yml and saves with the rest of the config.
 */
export function GuardrailsSection({
  model,
  readOnly,
  onChange,
}: {
  model: ConfigModel | null;
  readOnly: boolean;
  onChange: (model: ConfigModel) => void;
}) {
  const inApp = useIsApp();
  if (!model) {
    return (
      <Alert variant="destructive">
        <AlertTitle>config.yml does not parse</AlertTitle>
        <AlertDescription>Fix it by hand, then reload, to edit the guardrails.</AlertDescription>
      </Alert>
    );
  }

  const setRail = (id: string, value: Level) =>
    onChange({ ...model, rails: { ...(model.rails ?? {}), [id]: value } });
  const setCommands = (key: 'deploy' | 'migrate' | 'install_packages', lines: string[]) =>
    onChange({ ...model, rails_commands: { ...(model.rails_commands ?? {}), [key]: lines } });
  const setScope = (patch: NonNullable<ConfigModel['scope_check']>) =>
    onChange({ ...model, scope_check: { ...(model.scope_check ?? {}), ...patch } });

  const scopeOn = model.scope_check?.enabled !== false;

  return (
    <div className="@container flex flex-col gap-4">
      {/* In the app the Workflow tab says it. */}
      {!inApp && <h2 className="text-base font-semibold">Guardrails</h2>}
      <Alert>
        <AlertTitle>Defence in depth</AlertTitle>
        <AlertDescription>
          These run inside Claude Code&apos;s hooks: they stop mistakes, not a determined user. For
          hard limits use Claude Code&apos;s sandbox and managed settings.{' '}
          <a
            className="underline underline-offset-2"
            href={README_URL}
            target="_blank"
            rel="noreferrer"
          >
            Read more in the docs
          </a>
          .
        </AlertDescription>
      </Alert>

      <FormCard
        title="Rails"
        description="Deny refuses the call. Ask shows Claude Code's own permission prompt. Off turns the rail off. They apply in every step, with or without a task."
      >
        <ul
          className={
            inApp
              ? 'divide-y divide-border/60 rounded-lg bg-background'
              : 'divide-y rounded-md border'
          }
        >
          {RAILS.map((r) => {
            const raw = model.rails?.[r.id];
            const value: Level = isLevel(raw) ? raw : r.fallback;
            return (
              <li key={r.id} className="flex flex-wrap items-center gap-3 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <span className="text-sm leading-none font-medium">{r.name}</span>
                  <p className="text-xs text-muted-foreground">{r.description}</p>
                </div>
                <div
                  role="group"
                  aria-label={`${r.name}: deny, ask or off`}
                  className="flex shrink-0 gap-1"
                >
                  {LEVELS.map((l) => (
                    <Button
                      key={l.value}
                      size="sm"
                      variant={value === l.value ? 'default' : 'outline'}
                      className="min-w-12 max-md:h-11"
                      aria-pressed={value === l.value}
                      disabled={readOnly}
                      onClick={() => setRail(r.id, l.value)}
                    >
                      {l.label}
                    </Button>
                  ))}
                </div>
              </li>
            );
          })}
        </ul>
      </FormCard>

      {/* Two independent groups: side by side when the page is wide. */}
      <div className="grid items-start gap-4 @[860px]:grid-cols-2">
        <FormCard title="Protected paths and extra commands">
          <LinesField
            id="gr-protected"
            label="Protected paths (globs, one per line)"
            hint="Editing these asks first, in any step. Relative to the repo root."
            value={model.protected_paths ?? []}
            placeholder="migrations/**"
            disabled={readOnly}
            onChange={(lines) => onChange({ ...model, protected_paths: lines })}
          />

          <div className="grid gap-4 sm:grid-cols-2 @[860px]:grid-cols-1">
            <LinesField
              id="gr-deploy"
              label="Extra deploy commands"
              hint="Plain prefixes, one per line, for example make ship."
              value={model.rails_commands?.deploy ?? []}
              disabled={readOnly}
              onChange={(lines) => setCommands('deploy', lines)}
            />
            <LinesField
              id="gr-migrate"
              label="Extra migration commands"
              hint="Plain prefixes, one per line."
              value={model.rails_commands?.migrate ?? []}
              disabled={readOnly}
              onChange={(lines) => setCommands('migrate', lines)}
            />
            <LinesField
              id="gr-install"
              label="Extra install commands"
              hint="Plain prefixes, one per line, for example make deps."
              value={model.rails_commands?.install_packages ?? []}
              disabled={readOnly}
              onChange={(lines) => setCommands('install_packages', lines)}
            />
          </div>
        </FormCard>

        <FormCard
          title="Scope check"
          description="Lists what a change touches when Claude runs the checks."
        >
          <div className="flex items-center gap-3">
            <Switch
              id="gr-scope"
              checked={scopeOn}
              disabled={readOnly}
              onCheckedChange={(on) => setScope({ enabled: on })}
            />
            <Label htmlFor="gr-scope">
              List the tests, lint and CI config the change edits, and the files outside the plan,
              when Claude runs the checks
            </Label>
          </div>
          <LinesField
            id="gr-scope-extra"
            label="More sensitive files (globs, one per line)"
            hint="Treated like test, lint and CI files."
            value={model.scope_check?.sensitive_extra ?? []}
            disabled={readOnly || !scopeOn}
            onChange={(lines) => setScope({ sensitive_extra: lines })}
          />
        </FormCard>
      </div>
    </div>
  );
}
