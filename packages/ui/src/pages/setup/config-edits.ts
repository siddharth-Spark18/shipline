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
