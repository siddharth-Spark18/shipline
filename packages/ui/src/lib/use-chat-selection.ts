import { useQuery } from '@tanstack/react-query';
import { api, ApiError } from '@/lib/api';
import { isDesktop } from '@/lib/desktop';
import { useIsMobile } from '@/hooks/use-mobile';
import { useAllChats, useFolderlessChats } from '@/lib/queries';

/**
 * The project of the chat an address names (#/chat/<chatId>). The flat chat list has it; a chat without a folder is in the
 * folderless list (or, once it moved into a project, its entry says where); a chat that is in neither yet (just started,
 * or the lists haven't arrived) is asked of the server. `unknown` is a chat no project has.
 */
export function useChatRepo(chatId: string | null) {
  const all = useAllChats();
  // The desktop app, and a phone paired with it (a browser on a CLI server just gets a 404 here, which is ignored).
  const mobile = useIsMobile();
  const folderless = useFolderlessChats(isDesktop() || mobile);
  const scratch = chatId ? folderless.data?.chats.find((c) => c.id === chatId) : undefined;
  const known =
    (chatId ? all.data?.find((c) => c.id === chatId)?.repoId : undefined) ??
    (scratch ? (scratch.movedTo?.repoId ?? scratch.repoId) : undefined);
  const lookup = useQuery({
    queryKey: ['chat-repo', chatId],
    queryFn: () => api.chatRepo(chatId ?? ''),
    enabled: Boolean(chatId) && !known && !all.isPending,
    retry: false,
    staleTime: Infinity,
  });
  const repoId = known ?? lookup.data?.repoId ?? null;
  const unknown =
    !repoId && lookup.error instanceof ApiError && lookup.error.code === 'unknown-chat';
  return { repoId, unknown, pending: !repoId && !unknown };
}
