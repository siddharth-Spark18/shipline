import type { ReactNode } from 'react';
import { FolderIcon } from 'lucide-react';
import { EmptyState } from '@/components/empty-state';
import { PageHeader } from '@/components/page';
import { ProjectPicker } from '@/components/project-picker';
import { Button } from '@/components/ui/button';
import { settingsProjectHash, type ProjectSub } from '@/lib/routes';
import type { Project } from '@/lib/types';
import { AllowedCommands } from '@/pages/setup/allowed-commands';
import { MachineCommandsCard, TerminalToggle } from '@/pages/setup/machine-setup';

/**
 * Settings > Project: the settings of one project, picked at the top (the app's projects), then the open sub-section: its
 * Commands, its Allowed commands or its Terminal access. A project that isn't served shows why instead of the sub-section.
 * Picking another project keeps the sub-section.
 */
export function ProjectSettings({
  projects,
  projectId,
  sub,
  go,
  onOpenFolder,
  onDirtyChange,
  saveSlot,
  renderState,
}: {
  projects: Project[];
  /** The project shown (the address's, the last used or the first), or null when the app has none. */
  projectId: string | null;
  sub: ProjectSub;
  /** Go to another address (asks first when the Commands have unsaved edits). */
  go: (hash: string) => void;
  onOpenFolder?: () => void;
  /** The Commands have unsaved edits. */
  onDirtyChange: (dirty: boolean) => void;
  /** Where the Commands' save bar goes (the bottom of the section's scroll area). */
  saveSlot?: HTMLElement | null;
  /** Why a project that isn't served can't be edited (and what to do about it). */
  renderState: (project: Project) => ReactNode;
}) {
  const project = projectId ? projects.find((p) => p.id === projectId) : undefined;
  const heading = {
    commands: {
      title: 'Commands',
      description: 'What the Test step and the Preview tab run in this project.',
    },
    allowed: {
      title: 'Allowed commands',
      description:
        "Commands you chose 'Always allow in this repo' for. Saved in .claude/settings.local.json (not committed).",
    },
    terminal: {
      title: 'Terminal access',
      description: "Claude Code in a terminal in this repo uses the app's workflow.",
    },
  }[sub];
  if (!project) {
    return (
      <EmptyState
        icon={<FolderIcon />}
        title="No projects yet"
        description="Open a folder with your code to see its settings."
        action={onOpenFolder && <Button onClick={onOpenFolder}>Open folder…</Button>}
      />
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <PageHeader className="mb-0" title={heading.title} description={heading.description} />
      <ProjectPicker
        projects={projects}
        value={project.id}
        onOpenFolder={onOpenFolder}
        onChange={(id) => go(settingsProjectHash(id, sub))}
      />
      {project.state !== 'ok' ? (
        renderState(project)
      ) : sub === 'commands' ? (
        <MachineCommandsCard
          key={project.id}
          repoId={project.id}
          onDirtyChange={onDirtyChange}
          saveSlot={saveSlot ?? null}
        />
      ) : sub === 'allowed' ? (
        <AllowedCommands key={project.id} bare />
      ) : (
        <TerminalToggle key={project.id} repoId={project.id} bare />
      )}
    </div>
  );
}
