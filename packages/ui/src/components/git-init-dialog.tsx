import { useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  GitIdentityFields,
  identityFromDetails,
  identityReady,
  type GitIdentity,
} from '@/components/git-identity-fields';
import { ApiError, api } from '@/lib/api';

const folderName = (dir: string) => dir.split(/[\\/]/).filter(Boolean).pop() ?? dir;

/**
 * The desktop app's answer to "that folder is not a git repository": start one here (git init and a first commit), pick another
 * folder, or cancel. When git does not know who you are it asks for a name and email first (saved for all your repos).
 */
/** Why git may not be started in a folder (the server's `initBlocked`): the home folder, a system folder, a folder of repos. */
export interface InitBlocked {
  reason: string;
  message: string;
  /** For a folder of repos: up to three of them, relative to the folder. */
  repos?: string[];
}

export function GitInitDialog({
  dir,
  blocked = null,
  onInitialized,
  onOpened,
  onChooseAnother,
  onCancel,
}: {
  /** The folder that is not a repository, or null while closed. */
  dir: string | null;
  /** Set when git must not be started there: the dialog explains and offers another folder instead. */
  blocked?: InitBlocked | null;
  /** Git was initialized in `dir`: open it again. May answer with the project it opened (null when it did not open). */
  onInitialized: (dir: string) => void | Promise<{ repoId: string } | null>;
  /** Called with the project once `onInitialized` opened it (the first-run flow waits for this to finish). */
  onOpened?: (repoId: string) => void;
  onChooseAnother: () => void;
  onCancel: () => void;
}) {
  const [identity, setIdentity] = useState<GitIdentity | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reset = () => {
    setIdentity(null);
    setError(null);
    setBusy(false);
  };

  const opened = async (folder: string) => {
    const r = await onInitialized(folder);
    if (r) onOpened?.(r.repoId);
  };

  const run = async (given?: { name: string; email: string }) => {
    if (!dir) return;
    setBusy(true);
    setError(null);
    try {
      await api.gitInit(dir, given);
      reset();
      await opened(dir);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'git-identity') {
        setIdentity(identityFromDetails(e.details));
      } else if (e instanceof ApiError && e.code === 'init-not-here') {
        setError(e.message);
      } else if (e instanceof ApiError && e.code === 'already-git') {
        // Someone made it a repository meanwhile: just open it.
        reset();
        await opened(dir);
      } else setError(e instanceof Error ? e.message : "Couldn't set up git here. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    if (identity && identityReady(identity))
      void run({ name: identity.name.trim(), email: identity.email.trim() });
  };

  const close = () => {
    reset();
    onCancel();
  };

  return (
    <Dialog open={dir !== null} onOpenChange={(o) => !o && close()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {blocked
              ? `Pick one project's folder`
              : `${dir ? folderName(dir) : 'This folder'} isn't a git repository yet`}
          </DialogTitle>
          <DialogDescription>
            {blocked ? (
              blocked.message
            ) : (
              <>
                Shipline works inside git repositories. It can start one in this folder: it runs
                <code className="mx-1">git init</code> and saves an empty first commit. Your files
                are not changed.
              </>
            )}
          </DialogDescription>
        </DialogHeader>
        {blocked && dir && blocked.repos && blocked.repos.length > 0 && (
          <ul className="flex flex-col gap-1" aria-label="Repositories in this folder">
            {blocked.repos.map((rel) => (
              <li key={rel}>
                <Button
                  variant="outline"
                  className="w-full justify-start font-mono text-xs"
                  onClick={() => {
                    reset();
                    void opened(`${dir.replace(/[\\/]+$/, '')}/${rel}`);
                  }}
                >
                  Open {rel}
                </Button>
              </li>
            ))}
          </ul>
        )}
        {identity ? (
          <form onSubmit={submit} className="flex flex-col gap-3" id="git-identity-form">
            <GitIdentityFields idPrefix="git" identity={identity} onChange={setIdentity} />
          </form>
        ) : null}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={close} disabled={busy}>
            Cancel
          </Button>
          <Button
            variant={blocked ? 'default' : 'outline'}
            disabled={busy}
            onClick={() => {
              reset();
              onChooseAnother();
            }}
          >
            Choose another folder
          </Button>
          {blocked ? null : identity ? (
            <Button
              type="submit"
              form="git-identity-form"
              disabled={busy || !identityReady(identity)}
            >
              {busy ? 'Setting up…' : 'Save and initialize git'}
            </Button>
          ) : (
            <Button disabled={busy} onClick={() => void run()}>
              {busy ? 'Setting up…' : 'Initialize git here'}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
