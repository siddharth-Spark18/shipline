export type Level = 'deny' | 'ask' | 'off';

/** The rails, their defaults for new installs, and what each one watches for. */
export const RAILS: { id: string; name: string; description: string; fallback: Level }[] = [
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
    description:
      'Edits to .claude/** (not notes such as .claude/research/*.md), .shipline/**, CLAUDE.md and .mcp.json.',
    fallback: 'ask',
  },
];

/** A guardrail's name as Settings shows it. */
export const railName = (id: string) => RAILS.find((r) => r.id === id)?.name ?? id;
