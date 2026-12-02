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
