import {
  CheckIcon,
  ChevronDownIcon,
  FolderIcon,
  FolderOpenIcon,
  MessageSquareIcon,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { lastRepo } from '@/lib/routes';
import type { Project } from '@/lib/types';

/** How many projects the chip's menu lists. */
const MAX_PROJECTS = 8;

/** The projects the chip offers: served ones (no worktrees), the last-used first, then the list's own order. */
export function chipProjects(projects: Project[]): Project[] {
  const ok = projects.filter((p) => p.state === 'ok' && !p.worktreeOf);
  const last = lastRepo();
  const first = ok.find((p) => p.id === last);
  return (first ? [first, ...ok.filter((p) => p !== first)] : ok).slice(0, MAX_PROJECTS);
}

/**
 * The new-chat screen's folder chip, just above the message box (as in Claude Code): the project the chat starts in, or "No
 * folder". Its menu lists projects, offers Open folder… and No folder (chat only). The caller turns a choice into a route.
 */
export function FolderChip({
  projects,
  value,
  onChange,
  onOpenFolder,
  disabled = false,
}: {
  projects: Project[];
  /** The selected project's id, or null for no folder. */
  value: string | null;
  onChange: (repoId: string | null) => void;
  onOpenFolder?: () => void;
  disabled?: boolean;
}) {
  const list = chipProjects(projects);
  const current = value ? projects.find((p) => p.id === value) : undefined;
  const name = value ? (current?.name ?? 'Folder') : 'No folder';
  return (
    <div className="flex">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="xs"
            disabled={disabled}
            aria-label={`Folder: ${name}`}
            className="h-7 max-w-full gap-1.5 rounded-full bg-muted px-2.5 text-xs font-normal text-foreground hover:bg-muted/70"
          >
            {value ? (
              <FolderIcon className="text-muted-foreground" />
            ) : (
              <MessageSquareIcon className="text-muted-foreground" />
            )}
            <span className="truncate">{name}</span>
            <ChevronDownIcon className="text-muted-foreground" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" side="top" className="w-72">
          {list.length > 0 && <DropdownMenuLabel>Projects</DropdownMenuLabel>}
          {list.map((p) => (
            <DropdownMenuItem key={p.id} onSelect={() => onChange(p.id)}>
              <div className="flex min-w-0 flex-1 flex-col">
                <span className="truncate">{p.name}</span>
                <span className="truncate text-xs text-muted-foreground">{p.root}</span>
              </div>
              {p.id === value && <CheckIcon />}
            </DropdownMenuItem>
          ))}
          {list.length > 0 && <DropdownMenuSeparator />}
          {onOpenFolder && (
            <DropdownMenuItem onSelect={() => onOpenFolder()}>
              <FolderOpenIcon />
              Open folder…
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onSelect={() => onChange(null)}>
            <MessageSquareIcon />
            No folder (chat only)
            {value === null && <CheckIcon className="ml-auto" />}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
