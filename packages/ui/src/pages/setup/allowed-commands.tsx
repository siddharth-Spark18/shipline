import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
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
import { Skeleton } from '@/components/ui/skeleton';
import { api } from '@/lib/api';
import { queryKeys } from '@/lib/events';
import { useAllowedRules } from '@/lib/queries';

/**
 * Setup > Allowed commands: the rules "Always allow in this repo" saved in the repo's .claude/settings.local.json, each
 * in full with a Remove. Only that file's permissions.allow is read or changed. The list is re-read on open and after
 * each Remove.
 */
export function AllowedCommands({ bare = false }: { bare?: boolean } = {}) {
  const queryClient = useQueryClient();
  const allowed = useAllowedRules();
  const [target, setTarget] = useState<string | null>(null);

  const remove = useMutation({
    mutationFn: (rule: string) => api.removeAllowedRule(rule),
    onSuccess: () => {
      setTarget(null);
      void queryClient.invalidateQueries({ queryKey: queryKeys.allowed });
    },
    onError: (e) => {
      setTarget(null);
      toast.error(e instanceof Error ? e.message : "Couldn't remove this rule.");
      void queryClient.invalidateQueries({ queryKey: queryKeys.allowed });
    },
  });

  const rules = allowed.data?.rules ?? [];
  return (
    <section
      className="flex max-w-4xl flex-col gap-3"
      aria-labelledby={bare ? undefined : 'allowed-title'}
      aria-label={bare ? 'Allowed commands' : undefined}
    >
      {!bare && (
        <div className="flex flex-col gap-1">
          <h2 id="allowed-title" className="text-base font-semibold">
            Allowed commands
          </h2>
          <p className="text-sm text-muted-foreground">
            Commands you chose &lsquo;Always allow in this repo&rsquo; for. Saved in{' '}
            <code className="font-mono text-xs">.claude/settings.local.json</code> (not committed).
          </p>
        </div>
      )}
      {allowed.isPending ? (
        allowed.error ? null : (
          <Skeleton className="h-16 rounded-lg" aria-busy="true" aria-label="Loading rules" />
        )
      ) : null}
      {allowed.error && (
        <Alert variant="destructive">
          <AlertTitle>Could not read the allowed commands</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-2 break-words">
            {allowed.error.message}
            <Button variant="outline" size="sm" onClick={() => void allowed.refetch()}>
              Retry
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {allowed.data && rules.length === 0 && (
        <p className="rounded-lg border bg-card p-3 text-sm text-muted-foreground">
          No commands are always allowed in this repo yet.
        </p>
      )}
      {rules.length > 0 && (
        <ul className="flex flex-col divide-y rounded-lg border bg-card">
          {rules.map((rule) => (
            <li key={rule} className="flex items-start gap-3 p-3">
              <code className="min-w-0 flex-1 font-mono text-xs break-words whitespace-pre-wrap [overflow-wrap:anywhere]">
                {rule}
              </code>
              <Button
                variant="outline"
                size="sm"
                className="shrink-0 max-md:h-11"
                aria-label={`Remove rule ${rule}`}
                onClick={() => setTarget(rule)}
              >
                Remove
              </Button>
            </li>
          ))}
        </ul>
      )}
      <Dialog open={target !== null} onOpenChange={(open) => !open && setTarget(null)}>
        <DialogContent showCloseButton={false}>
          <DialogHeader>
            <DialogTitle>Remove this rule?</DialogTitle>
            <DialogDescription>
              Claude will ask again next time.{' '}
              <code className="font-mono text-xs break-words [overflow-wrap:anywhere]">
                {target}
              </code>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setTarget(null)}>
              Keep it
            </Button>
            <Button
              variant="destructive"
              disabled={remove.isPending}
              onClick={() => target && remove.mutate(target)}
            >
              Remove
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
