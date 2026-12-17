import { useState, type ReactNode } from 'react';
import { cn } from 'cn';
import {
  ArrowLeftIcon,
  BellIcon,
  CodeIcon,
  FolderPlusIcon,
  GitBranchIcon,
  GitPullRequestIcon,
  MessagesSquareIcon,
  MoreHorizontalIcon,
  PanelLeftIcon,
  PanelRightCloseIcon,
  PanelRightOpenIcon,
  SquareIcon,
  TicketIcon,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { useSidebar } from '@/components/ui/sidebar';
import { editorUrl, isLocalBrowser } from '@/lib/queries';
import type { EditorId, Project, PullRequest, Task } from '@/lib/types';
import { NotificationMenuItems } from '@/pages/chat/notification-settings';

/** "Plan · 3/9": the current step and its place on the path; "Done · 9/9" once every step is behind the task. */
export function stepLabel(task: Task | undefined): string | null {
  if (!task || task.steps.length === 0) return null;
  const total = task.steps.length;
  const at = task.steps.findIndex((s) => s.status === 'current');
  if (at >= 0) return `${task.steps[at].name} · ${at + 1}/${total}`;
  const pending = task.steps.findIndex((s) => s.status === 'pending');
  if (pending >= 0) return `${task.steps[pending].name} · ${pending + 1}/${total}`;
  return `Done · ${total}/${total}`;
}

const EDITOR_NAMES: Record<EditorId, string> = {
  vscode: 'VS Code',
  cursor: 'Cursor',
  windsurf: 'Windsurf',
  'vscode-insiders': 'VS Code Insiders',
};

const CHIP =
  'inline-flex h-6 shrink-0 items-center gap-1.5 rounded-md border bg-card px-2 text-xs whitespace-nowrap';

/** The phone's chat header: back to the Chats tab, a title with an optional second line, and the actions. */
export function MobileHeader({
  onBack,
  title,
  subtitle,
  projectLine,
  onProject,
  onTitle,
  trail,
  children,
}: {
  onBack?: () => void;
  title: string;
  /** Makes the title a button (the chat's details sheet). */
  onTitle?: () => void;
  subtitle?: string;
  /** The chat's project and branch; tapping it opens that project's Setup. */
  projectLine?: string;
  onProject?: () => void;
  trail?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex shrink-0 items-center gap-1 border-b px-1 py-1">
      <Button
        variant="ghost"
        size="icon"
        className="size-11 shrink-0"
        aria-label="Back to chats"
        onClick={onBack}
      >
        <ArrowLeftIcon />
      </Button>
      <div className="min-w-0 flex-1 leading-tight">
        <h2 className="truncate text-sm font-semibold">
          {onTitle ? (
            <button
              type="button"
              className="block max-w-full truncate text-left"
              aria-haspopup="dialog"
              onClick={onTitle}
            >
              {title}
            </button>
          ) : (
            title
          )}
        </h2>
        {(subtitle || projectLine) && (
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            {projectLine && (
              <button
                type="button"
                className="min-w-0 shrink truncate underline-offset-2 active:underline"
                onClick={onProject}
              >
                {projectLine}
              </button>
            )}
            {subtitle && <span className="truncate">{subtitle}</span>}
            {trail}
          </div>
        )}
      </div>
      {children}
    </div>
  );
}

interface TopBarProps {
  title: string;
  ended: boolean;
  project: Project | null;
  onOpenProject?: (repoId: string) => void;
  /** The chat's current task, for the ticket and step chips. */
  task: Task | undefined;
  /** The repo's current branch. */
  branch: string | null;
  pr: PullRequest | null | undefined;
  /** The Jira site URL when a ticket fetch reported it: the ticket chip links to <site>/browse/<key>. */
  jiraSite: string | null;
  editor: EditorId;
  cardOpen: boolean;
  onToggleCard: () => void;
  /** The step chip: opens the right card on the Task tab. */
  onOpenTask: () => void;
  onEndChat: () => void;
  /** The Live review of the chat's task, or of the chat when it has no task. */
  reviewHref: string | null;
  /**
   * The session's details (running time, cost, tokens, agents): `row` is the header's second row, `list` the phone's
   * sheet; `onDone` runs after an action in the sheet (it closes it).
   */
  details?: (o: { layout: 'row' | 'list'; onDone?: () => void }) => ReactNode;
  /** Phone only. */
  onBack?: () => void;
  /**
   * A chat without a folder: no project, branch, editor, task card or review; "Make this a project" takes their place.
   * `onMakeProject` opens the "Create a project" card; it is disabled while Claude works or the chat has not started.
   */
  scratch?: boolean;
  onMakeProject?: () => void;
  makeProjectDisabled?: boolean;
}

/** The header's "Make this a project" button (a chat without a folder). */
function MakeProjectButton({
  onClick,
  disabled,
  mobile,
}: {
  onClick?: () => void;
  disabled?: boolean;
  mobile?: boolean;
}) {
  return mobile ? (
    <Button
      variant="ghost"
      size="icon"
      className="size-11 shrink-0"
      aria-label="Make this a project"
      title="Make this a project"
      disabled={disabled}
      onClick={onClick}
    >
      <FolderPlusIcon />
    </Button>
  ) : (
    <Button
      variant="outline"
      size="sm"
      title={disabled ? 'Available when Claude is not working' : 'Make this a project'}
      disabled={disabled}
      onClick={onClick}
    >
      <FolderPlusIcon />
      Make this a project
    </Button>
  );
}

/** The … menu: Live review (on a phone, where the top bar has no room for it), End chat and the notification settings. */
function MoreMenu({
  ended,
  onEndChat,
  reviewHref,
  mobile,
}: Pick<TopBarProps, 'ended' | 'onEndChat' | 'reviewHref'> & { mobile?: boolean }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          className={mobile ? 'size-11 shrink-0' : undefined}
          aria-label="More"
          title="More"
        >
          <MoreHorizontalIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-60">
        {mobile && reviewHref && (
          <DropdownMenuItem asChild>
            <a href={reviewHref}>
              <MessagesSquareIcon />
              Live review
            </a>
          </DropdownMenuItem>
        )}
        {!ended && (
          <DropdownMenuItem onSelect={onEndChat}>
            <SquareIcon />
            End chat
          </DropdownMenuItem>
        )}
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>
            <BellIcon />
            Notification settings
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent className="w-72">
            <NotificationMenuItems />
          </DropdownMenuSubContent>
        </DropdownMenuSub>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function CardToggle({
  open,
  onToggle,
  mobile,
}: {
  open: boolean;
  onToggle: () => void;
  mobile?: boolean;
}) {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      className={cn(mobile && 'size-11 shrink-0', open && 'bg-accent text-accent-foreground')}
      aria-label={open ? 'Close the task card' : 'Open the task card'}
      aria-pressed={open}
      title={open ? 'Close the task card' : 'Open the task card'}
      onClick={onToggle}
    >
      {open ? <PanelRightCloseIcon /> : <PanelRightOpenIcon />}
    </Button>
  );
}

/**
 * The phone's chat header: the title with the project line, the step chip (it opens the card), "Ended", and the
 * … menu and card toggle. The ticket, branch and pull request are left out; End chat and the notification settings are
 * in the … menu.
 */
export function ChatTopBarMobile(props: TopBarProps) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const label = stepLabel(props.task);
  const projectLine =
    props.project && !props.scratch
      ? props.project.branch
        ? `${props.project.name} · ${props.project.branch}`
        : props.project.name
      : undefined;
  return (
    <>
      <MobileHeader
        onBack={props.onBack}
        title={props.title || 'Chat'}
        onTitle={props.details ? () => setDetailsOpen(true) : undefined}
        projectLine={projectLine}
        onProject={
          props.project && !props.scratch
            ? () => props.onOpenProject?.(props.project!.id)
            : undefined
        }
      >
        {label && (
          <button
            type="button"
            className="inline-flex h-7 shrink-0 items-center rounded-md bg-accent px-2 text-xs text-accent-foreground"
            onClick={props.onOpenTask}
          >
            {label}
          </button>
        )}
        {props.ended && <span className="shrink-0 text-xs text-muted-foreground">Ended</span>}
        <MoreMenu
          ended={props.ended}
          onEndChat={props.onEndChat}
          reviewHref={props.reviewHref}
          mobile
        />
        {props.scratch ? (
          <MakeProjectButton
            mobile
            onClick={props.onMakeProject}
            disabled={props.makeProjectDisabled}
          />
        ) : (
          <CardToggle open={props.cardOpen} onToggle={props.onToggleCard} mobile />
        )}
      </MobileHeader>
      {props.details && (
        <Sheet open={detailsOpen} onOpenChange={setDetailsOpen}>
          <SheetContent side="bottom" className="gap-0">
            <SheetHeader>
              <SheetTitle>Session details</SheetTitle>
              <SheetDescription>{props.title || 'Chat'}</SheetDescription>
            </SheetHeader>
            <div className="px-4 pb-4">
              {props.details({ layout: 'list', onDone: () => setDetailsOpen(false) })}
            </div>
          </SheetContent>
        </Sheet>
      )}
    </>
  );
}

/**
 * The chat's slim top bar: one row, then a second, smaller row with the session's details (running time, cost, tokens,
 * agents; absent until there is something to show). Left, read as one heading: the title, the ticket chip (links to Jira when the
 * site is known), the step chip, "Ended" and the project link. Right: the branch, the pull request, "Open in editor"
 * (not on a paired phone), the … menu, the card toggle and the sidebar toggle.
 */
export function ChatTopBar(props: TopBarProps) {
  const { toggleSidebar } = useSidebar();
  const { task, project } = props;
  const label = stepLabel(task);
  const key = task?.key ?? null;
  const ticket = key ? (
    props.jiraSite ? (
      <a
        href={`${props.jiraSite.replace(/\/+$/, '')}/browse/${encodeURIComponent(key)}`}
        target="_blank"
        rel="noreferrer"
        className={cn(CHIP, 'font-mono hover:bg-muted')}
        title={`Open ${key} in Jira`}
      >
        <TicketIcon className="size-3 text-muted-foreground" aria-hidden />
        {key}
      </a>
    ) : (
      <span className={cn(CHIP, 'font-mono')}>
        <TicketIcon className="size-3 text-muted-foreground" aria-hidden />
        {key}
      </span>
    )
  ) : null;
  const projectLine = project?.name;
  const scratch = Boolean(props.scratch);
  const row2 = props.details?.({ layout: 'row' });
  return (
    <header className="desktop-drag shrink-0 border-b">
      <div className="flex h-12 items-center gap-2 px-3">
        <div className="flex min-w-0 shrink items-center gap-2">
          <h2 className="min-w-0 truncate text-sm font-semibold" title={props.title}>
            {props.title || 'Chat'}
          </h2>
          {ticket}
          {label && (
            <button
              type="button"
              className={cn(
                CHIP,
                'border-transparent bg-accent text-accent-foreground hover:bg-accent/80',
              )}
              title="Show the task"
              onClick={props.onOpenTask}
            >
              {label}
            </button>
          )}
          {props.ended && <span className="shrink-0 text-xs text-muted-foreground">Ended</span>}
          {project && !scratch && (
            <button
              type="button"
              className="min-w-0 shrink-[2] truncate text-xs text-muted-foreground underline-offset-2 hover:underline"
              title={`Open Setup for ${project.name}`}
              onClick={() => props.onOpenProject?.(project.id)}
            >
              {projectLine}
            </button>
          )}
        </div>
        <span className="flex-1" />
        {props.branch && (
          <span className={cn(CHIP, 'max-w-44')} title={props.branch}>
            <GitBranchIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden />
            <span className="min-w-0 truncate">{props.branch}</span>
          </span>
        )}
        {props.pr && (
          <a
            href={props.pr.url}
            target="_blank"
            rel="noreferrer"
            className={cn(CHIP, 'hover:bg-muted')}
            title="Open the pull request"
          >
            <GitPullRequestIcon className="size-3 text-muted-foreground" aria-hidden />
            PR #{props.pr.number}
          </a>
        )}
        {project && !scratch && isLocalBrowser() && (
          <Button variant="ghost" size="icon-sm" asChild>
            <a
              href={editorUrl(props.editor, project.root)}
              aria-label={`Open in ${EDITOR_NAMES[props.editor]}`}
              title={`Open in ${EDITOR_NAMES[props.editor]}`}
            >
              <CodeIcon />
            </a>
          </Button>
        )}
        {props.reviewHref && (
          <a
            href={props.reviewHref}
            className={cn(CHIP, 'hover:bg-muted')}
            title="Ask Claude what happened in this task or chat"
          >
            <MessagesSquareIcon className="size-3 text-muted-foreground" aria-hidden />
            Live review
          </a>
        )}
        <MoreMenu ended={props.ended} onEndChat={props.onEndChat} reviewHref={props.reviewHref} />
        {scratch ? (
          <MakeProjectButton onClick={props.onMakeProject} disabled={props.makeProjectDisabled} />
        ) : (
          <CardToggle open={props.cardOpen} onToggle={props.onToggleCard} />
        )}
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Toggle the sidebar"
          title="Toggle the sidebar"
          onClick={toggleSidebar}
        >
          <PanelLeftIcon />
        </Button>
      </div>
      {row2}
    </header>
  );
}
