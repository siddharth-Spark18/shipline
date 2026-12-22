import { useState } from 'react';
import { ChevronRightIcon, FileIcon, FolderIcon, FolderOpenIcon } from 'lucide-react';
import { cn } from '@/lib/cn';
import { ApiError } from '@/lib/api';
import { useFilesTree } from '@/lib/queries';
import { reviewPanel } from '@/lib/review-panel';
import type { TreeEntry } from '@/lib/types';

const MARK_CLASS: Record<NonNullable<TreeEntry['change']>, string> = {
  M: 'text-change-modified',
  A: 'text-change-added',
  D: 'text-change-deleted',
  R: 'text-change-renamed',
  '?': 'text-change-added',
};
const MARK_WORD: Record<NonNullable<TreeEntry['change']>, string> = {
  M: 'Modified',
  A: 'Added',
  D: 'Deleted',
  R: 'Renamed',
  '?': 'Untracked',
};

/** The children of one folder, read when it is first opened (the root is read at once). */
function Level({ dir, depth }: { dir: string; depth: number }) {
  const q = useFilesTree(dir);
  const pad = { paddingLeft: `${depth * 14 + 8}px` };
  if (q.isPending)
    return (
      <p className="py-1 text-xs text-muted-foreground" style={pad}>
        Loading...
      </p>
    );
  if (q.isError) {
    const notGit = q.error instanceof ApiError && q.error.code === 'not-git';
    return (
      <p className="py-1 text-xs text-muted-foreground" style={pad} role="alert">
        {notGit
          ? 'This folder is not a git checkout, so there is no file list.'
          : "Couldn't list this folder."}
      </p>
    );
  }
  const { entries, more } = q.data;
  if (entries.length === 0 && depth > 0)
    return (
      <p className="py-1 text-xs text-muted-foreground" style={pad}>
        Empty
      </p>
    );
  return (
    <ul role={depth === 0 ? 'tree' : 'group'} className="flex flex-col">
      {entries.map((e) => (
        <Entry key={e.name} entry={e} dir={dir} depth={depth} />
      ))}
      {more ? (
        <li className="py-1 text-xs text-muted-foreground" style={pad}>
          {more} more not shown
        </li>
      ) : null}
    </ul>
  );
}

function Entry({ entry, dir, depth }: { entry: TreeEntry; dir: string; depth: number }) {
  const [open, setOpen] = useState(false);
  const path = dir ? `${dir}/${entry.name}` : entry.name;
  const pad = { paddingLeft: `${depth * 14 + 8}px` };
  const row =
    'flex min-h-7 w-full items-center gap-1.5 rounded-md py-0.5 pr-2 text-left text-[13px] hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none max-md:min-h-11';
  if (entry.kind === 'dir') {
    const Icon = open ? FolderOpenIcon : FolderIcon;
    return (
      <li role="treeitem" aria-expanded={open}>
        <button type="button" className={row} style={pad} onClick={() => setOpen((o) => !o)}>
          <ChevronRightIcon
            className={cn(
              'size-3.5 shrink-0 text-muted-foreground transition-transform',
              open && 'rotate-90',
            )}
            aria-hidden
          />
          <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 flex-1 truncate">{entry.name}</span>
        </button>
        {open && <Level dir={path} depth={depth + 1} />}
      </li>
    );
  }
  return (
    <li role="treeitem" aria-selected={false}>
      <button
        type="button"
        className={row}
        style={{ paddingLeft: `${depth * 14 + 8 + 18}px` }}
        title={path}
        onClick={() => reviewPanel.open({ kind: 'file', path })}
      >
        <FileIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <span className="min-w-0 flex-1 truncate">{entry.name}</span>
        {entry.change && (
          <span
            className={cn('shrink-0 font-mono text-xs font-semibold', MARK_CLASS[entry.change])}
            role="img"
            aria-label={MARK_WORD[entry.change]}
            title={MARK_WORD[entry.change]}
          >
            {entry.change}
          </span>
        )}
      </button>
    </li>
  );
}

/**
 * The Files tab: the tree of the chat's checkout (what git tracks plus untracked files that aren't ignored), folders first.
 * Folders open lazily; changed files carry the same M / A / D marker as Changes. A file opens as a File tab.
 */
export function FilesTree() {
  return (
    <div className="p-2">
      <Level dir="" depth={0} />
    </div>
  );
}
