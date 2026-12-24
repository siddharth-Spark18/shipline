import { useMemo } from 'react';
import {
  StatusDot,
  rowFromChat,
  rowFromFolderless,
  type ChatRowData,
} from '@/components/sidebar-chat-row';
import { useAllChats, useFolderlessChats } from '@/lib/queries';
import { chatHash } from '@/lib/routes';
import { relativeTime } from '@/lib/time';

const stamp = (r: ChatRowData) => (r.updatedAt ? Date.parse(r.updatedAt) || 0 : 0);

/** The project's 3 most recent chats (worktree chats count toward their main project). */
export function useRecentProjectChats(projectId: string | null): ChatRowData[] {
  const all = useAllChats().data;
  return useMemo(
    () =>
      projectId && all
        ? all
            .filter((c) => (c.mainRepoId ?? c.repoId) === projectId)
            .map(rowFromChat)
            .sort((a, b) => stamp(b) - stamp(a))
            .slice(0, 3)
        : [],
    [all, projectId],
  );
}

/** The 3 latest chats without a folder (the ones that became a project are in their project's list). */
export function useRecentFolderlessChats(): ChatRowData[] {
  const list = useFolderlessChats().data?.chats;
  return useMemo(
    () =>
      (list ?? [])
        .filter((c) => !c.movedTo)
        .map(rowFromFolderless)
        .sort((a, b) => stamp(b) - stamp(a))
        .slice(0, 3),
    [list],
  );
}

/**
 * "Recent in <project>" under the New chat screen's chips: up to 3 rows, each with a status dot, the title and how long ago,
 * opening the chat. Nothing when there are none.
 */
export function RecentChats({ title, rows }: { title: string; rows: ChatRowData[] }) {
  if (rows.length === 0) return null;
  return (
    <section aria-label={title} className="mt-6 flex flex-col">
      <h3 className="text-section-title mb-1 px-1">{title}</h3>
      <ul className="flex flex-col">
        {rows.map((r) => (
          <li key={r.id} className="border-b last:border-b-0">
            <a
              href={chatHash(r.target)}
              className="flex h-9 items-center gap-2.5 rounded-md px-1 text-body hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
            >
              <StatusDot state={r.state} waiting={r.waiting} />
              <span className="min-w-0 flex-1 truncate">{r.title}</span>
              <span className="shrink-0 text-meta tabular-nums">{relativeTime(r.updatedAt)}</span>
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}
