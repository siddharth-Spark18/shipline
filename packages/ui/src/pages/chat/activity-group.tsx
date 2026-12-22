import { useState } from 'react';
import { cn } from '@/lib/cn';
import {
  BotIcon,
  ChevronRightIcon,
  FileTextIcon,
  GlobeIcon,
  PencilIcon,
  PlugIcon,
  TerminalIcon,
  WrenchIcon,
} from 'lucide-react';
import type { ComponentType } from 'react';
import { Badge } from '@/components/ui/badge';
import { ToolCall } from '@/pages/chat/tool-call';
import type { ActivityItem, ToolKind } from '@/pages/chat/timeline';
import { describeTool, runningTool } from '@/pages/chat/working-indicator';

const ICONS: Record<ToolKind, ComponentType<{ className?: string }>> = {
  command: TerminalIcon,
  edit: PencilIcon,
  read: FileTextIcon,
  web: GlobeIcon,
  agent: BotIcon,
  mcp: PlugIcon,
  other: WrenchIcon,
};

/**
 * A run of tool calls as one quiet line: an icon and "Ran 3 commands, edited 2 files". The line is a button; opened, it
 * lists the calls (the same rows as before, borderless). A group with a blocked or denied call shows that badge on the
 * line and starts open. While a call runs, the line shows what it is doing. `forceOpen` is the turn's "Worked for" line
 * opening every group of its turn.
 */
export function ActivityGroup({ item, forceOpen }: { item: ActivityItem; forceOpen: boolean }) {
  const [own, setOwn] = useState(item.flags.length > 0);
  const open = own || forceOpen;
  const Icon = ICONS[item.first];
  const live = item.running ? runningTool(item.tools) : undefined;
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        className="flex max-w-full min-w-0 items-center gap-2 rounded-md py-0.5 text-[13px] text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
        onClick={() => setOwn(!open)}
      >
        <ChevronRightIcon
          className={cn(
            'size-3.5 shrink-0 transition-transform motion-reduce:transition-none',
            open && 'rotate-90',
          )}
          aria-hidden
        />
        <Icon className="size-3.5 shrink-0" aria-hidden />
        <span className={cn('min-w-0 truncate', live && 'shimmer')}>
          {live ? `${describeTool(live)}…` : item.summary}
        </span>
        {item.flags.includes('denied') && (
          <Badge variant="outline" className="border-notice-denied/40 text-notice-denied">
            Denied
          </Badge>
        )}
        {item.flags.includes('blocked') && (
          <Badge variant="outline" className="border-notice-blocked/40 text-notice-blocked">
            Blocked
          </Badge>
        )}
      </button>
      {open && (
        <div className="mt-1 ml-1.5 flex flex-col gap-0.5 border-l-2 pl-3">
          {item.tools.map((t) => (
            <ToolCall key={t.id} item={t} />
          ))}
        </div>
      )}
    </div>
  );
}
