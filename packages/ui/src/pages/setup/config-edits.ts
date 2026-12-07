import type { ConfigModel, SaveEntry, SetupData } from '@/lib/types';

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The edit copy of config.yml differs from the file on disk. */
export function isConfigDirty(data: SetupData, config: ConfigModel | null): boolean {
  return config !== null && !same(config, data.config.model);
}

/** Everything that differs from disk, as the `files` of a preview or save request. */
export function buildEntries(data: SetupData, config: ConfigModel | null): SaveEntry[] {
  if (config && data.config.hash && isConfigDirty(data, config))
    return [{ kind: 'config', model: config, baseHash: data.config.hash }];
  return [];
}

/** A Jira project key: capital letters, digits and `_`, starting with a letter (the server checks the same). */
export const JIRA_PROJECT_RE = /^[A-Z][A-Z0-9_]+$/;

/** Why `value` can't be the `jira_project`, or null when it is fine (empty means "all projects"). */
export function jiraProjectError(value: string | null | undefined): string | null {
  if (!value) return null;
  return JIRA_PROJECT_RE.test(value)
    ? null
    : 'Must be a Jira project key such as PROJ (capital letters, digits and _)';
}

/** The model with `jira_project` set, or removed when the text is empty. */
export function withJiraProject(model: ConfigModel, value: string): ConfigModel {
  const next = { ...model };
  if (value.trim() === '') delete next.jira_project;
  else next.jira_project = value.trim();
  return next;
}

/**
 * Why `value` can't be the `plans_dir`, or null when it is fine (empty means the default, docs/plans). The same rule as
 * the server's: a folder inside the repo, no `..`, and none of .git, .shipline, .ssh or .aws.
 */
export function plansDirError(value: string | false | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const p = value.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  if (p === '') return value.trim() === '' ? null : 'Must be a folder inside the repo';
  if (p.startsWith('/') || /^[A-Za-z]:/.test(p) || p.startsWith('~'))
    return 'Must be a path relative to the repo root';
  const parts = p.split('/');
  if (parts.some((x) => !x || x === '.' || x === '..'))
    return 'Must not contain empty, . or .. parts';
  const bad = parts.find((x) => ['.git', '.shipline', '.ssh', '.aws'].includes(x.toLowerCase()));
  return bad ? `Must not be inside ${bad}/` : null;
}

/** The model with `plans_dir` set to the folder, or removed when the text is empty (the default folder). */
export function withPlansDir(model: ConfigModel, value: string): ConfigModel {
  const next = { ...model };
  if (value.trim() === '') delete next.plans_dir;
  else next.plans_dir = value;
  return next;
}

/** The model with plans kept out of the repo (`plans_dir: false`), or back to the default folder. */
export function withPlansOutOfRepo(model: ConfigModel, out: boolean): ConfigModel {
  const next = { ...model };
  if (out) next.plans_dir = false;
  else delete next.plans_dir;
  return next;
}

/** The model with `commands.dev` (the Preview tab's dev server) set; an empty string keeps the key, as the other commands do. */
export function withDevCommand(model: ConfigModel, value: string): ConfigModel {
  return { ...model, commands: { ...(model.commands ?? {}), dev: value } };
}
