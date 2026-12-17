import { useEffect, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { FolderPlusIcon } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  GitIdentityFields,
  identityFromDetails,
  identityReady,
  type GitIdentity,
} from '@/components/git-identity-fields';
import { ApiError, api } from '@/lib/api';
import { desktop, isDesktop } from '@/lib/desktop';
import { queryKeys } from '@/lib/events';
import { useFolderlessChats } from '@/lib/queries';
import { chatHash } from '@/lib/routes';
import type { PromptEvent } from '@/lib/types';
import { Countdown, useAnswerPrompt } from '@/pages/chat/permission-card';

const NAME_LIMIT = 64;

/**
 * A name as a folder name, the way the server cleans it (scratch-chats.mjs safeProjectName): trimmed, spaces to `-`, only
 * letters, digits, `.`, `_` and `-`, no leading dot, at most 64 characters.
 */
export function folderSafe(raw: string): string {
  return raw
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^A-Za-z0-9._-]/g, '')
    .replace(/^\.+/, '')
    .slice(0, NAME_LIMIT);
}

const joinPath = (parent: string, name: string) => {
  const sep = parent.includes('\\') && !parent.includes('/') ? '\\' : '/';
  return `${parent.replace(/[\\/]+$/, '')}${sep}${name}`;
};

/** What the card's error line says for the server's refusals; null for a code the card handles itself. */
function errorText(e: ApiError): string {
  switch (e.code) {
    case 'exists':
      return 'A folder with that name is already there.';
    case 'bad-name':
      return 'Pick a folder name with letters, digits, - . or _.';
    default:
      return e.message;
  }
}

/**
 * The "Create a project" card of a chat without a folder, shown in the decision dock. Claude raises it (`request_project`,
 * with a reason) or the header's "Make this a project" does. Create makes <location>/<name> with git and moves this same
 * conversation there; Not now keeps the chat as it is. On a phone it only says to finish on the computer.
 */
export function ProjectCard({
  prompt,
  chatTitle,
  counter,
}: {
  prompt: PromptEvent;
  chatTitle: string;
  counter: string | null;
}) {
  const queryClient = useQueryClient();
  const folderless = useFolderlessChats();
  const { answer, pending: declining } = useAnswerPrompt(prompt);
  const input = (prompt.input ?? {}) as { name?: unknown; reason?: unknown };
  const reason = typeof input.reason === 'string' ? input.reason : '';
  const suggestion =
    folderSafe(typeof input.name === 'string' ? input.name : '') ||
    folderSafe(chatTitle === 'New chat' ? '' : chatTitle);
  const canCreate = isDesktop();

  const [name, setName] = useState(suggestion);
  const [location, setLocation] = useState<string | null>(null);
  const [identity, setIdentity] = useState<GitIdentity | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [exists, setExists] = useState<string | null>(null);

  // The card starts at the last location used (or ~/Projects, ~/Documents) until you choose one.
  const startAt = folderless.data?.projectsLocation ?? null;
  const where = location ?? startAt;
  useEffect(() => {
    if (location === null && startAt) setLocation(startAt);
  }, [location, startAt]);

  const safe = folderSafe(name);
  const target = where && safe ? joinPath(where, safe) : null;
  const nameTaken = exists !== null && exists === `${where}\u0000${safe}`;
  const ready =
    canCreate &&
    Boolean(target) &&
    !nameTaken &&
    !creating &&
    (identity === null || identityReady(identity));

  const choose = async () => {
    const dir = await desktop()?.pickFolder();
    if (!dir) return;
    setLocation(dir);
    setError(null);
  };

  const create = async (ev?: FormEvent) => {
    ev?.preventDefault();
    if (!ready || !where) return;
    setCreating(true);
    setError(null);
    try {
      const r = await api.createProject({
        name: safe,
        parent: where,
        promptId: prompt.id,
        ...(identity
          ? { identity: { name: identity.name.trim(), email: identity.email.trim() } }
          : {}),
      });
      // The chat is now in the project: its context, the project list and the chat lists change under this page.
      await Promise.all([
        queryClient.refetchQueries({ queryKey: queryKeys.projects }),
        queryClient.refetchQueries({ queryKey: queryKeys.allChats }),
        queryClient.refetchQueries({ queryKey: queryKeys.folderless }),
        queryClient.invalidateQueries({ queryKey: queryKeys.overview }),
        queryClient.invalidateQueries({ queryKey: queryKeys.preferences }),
      ]);
      if (r.mode === 'brief')
        toast.info('The project is ready. The chat continued with a brief of the conversation.');
      else if (r.mode === 'kept')
        toast.warning(
          "The project is ready, but the conversation couldn't be carried over. The original chat is still under Chats.",
        );
      else toast.success(`Project created at ${r.root}`);
      window.location.hash = chatHash(r.chatId);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'git-identity') {
        setIdentity(identityFromDetails(e.details));
      } else if (e instanceof ApiError && e.code === 'exists') {
        setExists(`${where}\u0000${safe}`);
        setError(errorText(e));
      } else if (e instanceof ApiError && e.code === 'not-found') {
        // The card was answered elsewhere (or timed out): it goes with its prompt.
        setError('This request is no longer open. Use "Make this a project" to start again.');
      } else
        setError(e instanceof ApiError ? errorText(e) : "Couldn't create the project. Try again.");
    } finally {
      setCreating(false);
    }
  };

  return (
    <form
      data-project-card=""
      onSubmit={(ev) => void create(ev)}
      aria-busy={creating}
      className="flex flex-col gap-3"
    >
      <div className="flex items-center gap-2 text-sm font-medium">
        <FolderPlusIcon className="size-4 shrink-0" aria-hidden />
        <span className="min-w-0 flex-1 truncate">Create a project</span>
        {counter && <span className="text-xs font-normal text-muted-foreground">{counter}</span>}
        <Countdown expiresAt={prompt.expiresAt} outcome="Not now automatically" />
      </div>
      <p className="text-sm text-muted-foreground">
        {reason ||
          'This chat has no folder yet. A project is a new folder with git, where Claude can write files and run commands. This conversation carries on there.'}
      </p>

      {canCreate ? (
        <>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`project-name-${prompt.id}`}>Project name</Label>
            <Input
              id={`project-name-${prompt.id}`}
              value={name}
              disabled={creating}
              autoComplete="off"
              spellCheck={false}
              aria-describedby={`project-path-${prompt.id}`}
              onChange={(e) => {
                setName(e.target.value);
                setError(null);
              }}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="text-sm font-medium" id={`project-where-${prompt.id}`}>
              Location
            </span>
            <div className="flex items-center gap-2">
              <code
                className="min-w-0 flex-1 truncate rounded-md border bg-muted/50 px-2 py-1.5 text-xs"
                title={where ?? undefined}
                aria-labelledby={`project-where-${prompt.id}`}
              >
                {where ?? 'Choose a folder'}
              </code>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={creating}
                onClick={() => void choose()}
              >
                Change…
              </Button>
            </div>
          </div>
          <p id={`project-path-${prompt.id}`} className="text-xs text-muted-foreground">
            {target ? (
              <>
                The project will be made at <code className="break-all">{target}</code>
              </>
            ) : (
              'Give the project a name.'
            )}
          </p>
          {nameTaken && (
            <p role="alert" className="text-sm text-destructive">
              A folder with that name is already there
            </p>
          )}
          {identity && (
            <div className="flex flex-col gap-3 rounded-md border p-3">
              <GitIdentityFields
                idPrefix={`project-git-${prompt.id}`}
                identity={identity}
                onChange={setIdentity}
              />
            </div>
          )}
          {error && !nameTaken && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          {creating && (
            <p role="status" className="text-sm text-muted-foreground">
              Creating…
            </p>
          )}
        </>
      ) : (
        <p role="note" className="rounded-md border bg-muted/50 p-3 text-sm">
          Finish this on your computer
        </p>
      )}

      <div className="flex flex-wrap justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          disabled={creating || declining}
          onClick={() => void answer({ decision: 'deny' })}
        >
          Not now
        </Button>
        {canCreate && (
          <Button type="submit" disabled={!ready}>
            {creating ? 'Creating…' : 'Create'}
          </Button>
        )}
      </div>
    </form>
  );
}
