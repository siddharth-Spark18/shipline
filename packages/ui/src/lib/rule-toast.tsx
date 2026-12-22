import { toast } from 'sonner';
import { settingsTargetFor } from '@/lib/routes';

/** A rule longer than this is cut in the toast; the full text is on the Allowed commands page and in the tooltip. */
export const RULE_TOAST_MAX = 60;

/**
 * The toast after "Always allow in this repo": one line with the rule in a code font (cut at 60 characters, the whole
 * rule as the hover text) and a View button that opens Allowed commands (Setup, or Settings in the desktop app) of the repo the rule was saved for.
 */
export function ruleToast(rule: string, repoId: string | null | undefined) {
  const shown = rule.length > RULE_TOAST_MAX ? `${rule.slice(0, RULE_TOAST_MAX)}…` : rule;
  toast.success('Always allowed in this repo', {
    description: (
      <code title={rule} className="font-mono text-xs">
        {shown}
      </code>
    ),
    action: repoId
      ? {
          label: 'View',
          onClick: () => {
            window.location.hash = settingsTargetFor(repoId, 'allowed');
          },
        }
      : undefined,
  });
}
