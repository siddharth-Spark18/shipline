import { STATE_LABEL } from '@/components/banners';
import { projectLabel } from '@/components/chat-row';
import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { FolderOpenIcon } from 'lucide-react';
import { useIsApp } from '@/lib/desktop';
import type { Project } from '@/lib/types';

/**
 * The project dropdown at the top of the new-chat screen and of Setup. With `onlyOk` (new chat) the projects that
 * aren't served are listed but disabled, with their state.
 */
export function ProjectPicker({
  projects,
  value,
  onChange,
  onlyOk = false,
  label = 'Project',
  onOpenFolder,
}: {
  projects: Project[];
  value: string | null;
  onChange: (id: string) => void;
  onlyOk?: boolean;
  label?: string;
  /** The desktop app's native "Open Folder…" (absent in a browser). */
  onOpenFolder?: () => void;
}) {
  const inApp = useIsApp();
  // A parallel chat's git worktree is a project of its own, but not one to pick (its chats count toward the main one).
  const sorted = projects
    .filter((p) => !p.worktreeOf || p.id === value)
    .sort((a, b) => projectLabel(a).localeCompare(projectLabel(b)));
  return (
    <div className="flex min-w-0 items-center gap-2">
      <span className="shrink-0 text-sm text-muted-foreground">{label}</span>
      <Select value={value ?? undefined} onValueChange={onChange}>
        <SelectTrigger className="min-w-0 max-w-full" aria-label={label}>
          <SelectValue placeholder="Pick a project" />
        </SelectTrigger>
        <SelectContent>
          {sorted.map((p) => {
            const state = STATE_LABEL[p.state];
            return (
              <SelectItem key={p.id} value={p.id} disabled={onlyOk && p.state !== 'ok'}>
                {projectLabel(p)}
                {p.branch ? ` · ${p.branch}` : ''}
                {p.mode === 'machine' && !inApp ? ' · machine' : ''}
                {state ? ` (${state})` : ''}
              </SelectItem>
            );
          })}
        </SelectContent>
      </Select>
      {onOpenFolder && (
        <Button variant="outline" size="sm" className="shrink-0" onClick={onOpenFolder}>
          <FolderOpenIcon /> Open Folder…
        </Button>
      )}
    </div>
  );
}
