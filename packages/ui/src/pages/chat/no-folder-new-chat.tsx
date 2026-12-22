import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';
import { ApiError, api, claudeIssueStore, setCurrentRepo } from '@/lib/api';
import { queryKeys } from '@/lib/events';
import type { ImageData, Project } from '@/lib/types';
import { clearNewChatDraft, Composer, type SendExtra } from '@/pages/chat/composer';
import { FolderChip } from '@/pages/chat/folder-chip';
import { UsageLimitLine } from '@/pages/chat/notices';
import { RecentChats, useRecentFolderlessChats } from '@/pages/chat/recent-chats';

/**
 * The desktop app's new-chat screen with "No folder" in the chip (`#/new`). It has no project, so it is not a ChatPage and sits
 * outside RepoScope. Sending makes a chat without a folder and starts it with the typed message; picking a project in the chip
 * (or opening a folder) moves to that project's new-chat screen.
 */
export function NoFolderNewChat({
  projects,
  onPickProject,
  onOpenFolder,
  onStarted,
}: {
  projects: Project[];
  /** The chip chose a project: go to its new-chat screen. */
  onPickProject: (repoId: string) => void;
  onOpenFolder?: () => void;
  /** The chat started: open it. */
  onStarted: (chatId: string) => void;
}) {
  const queryClient = useQueryClient();
  const [creating, setCreating] = useState(false);
  const recent = useRecentFolderlessChats();
  // An empty chat kept after a `claude-*` failure (Claude Code missing or signed out): the sign-in sheet retries into it, and a
  // later Send reuses it. Switching the chip or leaving deletes it, since it is still empty.
  const pending = useRef<string | null>(null);
  useEffect(
    () => () => {
      const id = pending.current;
      if (!id) return;
      pending.current = null;
      claudeIssueStore.setRetry(null);
      void api.deleteFolderlessChat(id).catch(() => {});
    },
    [],
  );

  // The chat that will hold the message, made as soon as a file is attached (an upload belongs to a chat's context). The same
  // empty chat is the one the first message starts. -> its project id.
  const prepareUpload = async (): Promise<string> => {
    if (!pending.current) pending.current = (await api.newFolderlessChat()).id;
    return `chat-${pending.current}`;
  };

  // Starts the message in the chat `id`. The repo is set and the call made with nothing awaited between, so a re-render can't
  // reset the current repo first. Resolves true when the chat started.
  const startIn = async (
    id: string,
    text: string,
    images: ImageData[],
    extra: SendExtra,
  ): Promise<boolean> => {
    try {
      // The picks of the model, effort and mode chips go with the first message (the Settings defaults fill the rest).
      setCurrentRepo(`chat-${id}`);
      await api.createChat(text, images, extra);
    } catch (e) {
      if (e instanceof ApiError && e.code.startsWith('claude-')) {
        pending.current = id;
        claudeIssueStore.setRetry(() => void retry(id, text, images, extra));
        return false;
      }
      pending.current = null;
      setCurrentRepo(null);
      await api.deleteFolderlessChat(id).catch(() => {});
      toast.error(e instanceof ApiError ? e.message : "Couldn't start the chat");
      return false;
    }
    pending.current = null;
    // The list must have the chat before the page opens it, or it would say "That chat was not found."
    await queryClient.refetchQueries({ queryKey: queryKeys.folderless });
    onStarted(id);
    return true;
  };

  // "Start chat again" on the sign-in sheet.
  const retry = async (id: string, text: string, images: ImageData[], extra: SendExtra) => {
    setCreating(true);
    try {
      if (await startIn(id, text, images, extra)) clearNewChatDraft();
    } finally {
      setCreating(false);
    }
  };

  const send = async (
    text: string,
    images: ImageData[],
    extra: SendExtra = {},
  ): Promise<boolean> => {
    setCreating(true);
    try {
      let id = pending.current;
      if (!id) id = (await api.newFolderlessChat()).id;
      return await startIn(id, text, images, extra);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Couldn't start a chat");
      return false;
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-[calc(760px+3rem)] flex-col gap-3 px-6 pt-[15vh] pb-8">
          <div className="mb-2 text-center">
            <h2 className="text-page-title">What do you want to build?</h2>
            <p className="mt-1 text-meta">Chat now, open a folder when you want files.</p>
          </div>
          <UsageLimitLine />
          <Composer
            disabled={false}
            chatId={null}
            prepareUpload={prepareUpload}
            sharedDraft
            hint={creating ? 'Starting the chat…' : undefined}
            below={
              <>
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <FolderChip
                    projects={projects}
                    value={null}
                    disabled={creating}
                    onChange={(id) => id && onPickProject(id)}
                    onOpenFolder={onOpenFolder}
                  />
                </div>
                <p className="px-1 text-meta">Open a folder to work on code</p>
              </>
            }
            onSend={send}
          />
          <RecentChats title="Recent chats" rows={recent} />
        </div>
      </div>
    </div>
  );
}
