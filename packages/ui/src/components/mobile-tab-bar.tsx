import {
  ChartColumnIcon,
  LayoutDashboardIcon,
  MessageSquareIcon,
  MessageSquareTextIcon,
  PlusIcon,
  SettingsIcon,
} from 'lucide-react';
import { cn } from '@/lib/cn';
import { useIsApp } from '@/lib/desktop';
import { useLiveReviewSettings } from '@/lib/queries';

export type MobileTab = 'all' | 'chats' | 'new' | 'setup' | 'usage' | 'review';

const TABS: { tab: MobileTab; label: string; icon: typeof MessageSquareIcon }[] = [
  { tab: 'all', label: 'All', icon: LayoutDashboardIcon },
  { tab: 'chats', label: 'Chats', icon: MessageSquareIcon },
  { tab: 'new', label: 'New', icon: PlusIcon },
  { tab: 'setup', label: 'Setup', icon: SettingsIcon },
  { tab: 'usage', label: 'Usage', icon: ChartColumnIcon },
  { tab: 'review', label: 'Review', icon: MessageSquareTextIcon },
];

/**
 * The phone's navigation: All / Chats / New / Setup (Settings in the app) / Usage / Review, the same items as the laptop's sidebar. All shows how many
 * chats wait for you across projects. Hidden while the on-screen keyboard is open; the
 * bottom padding keeps it clear of the home indicator.
 */
export function MobileTabBar({
  active,
  waitingTotal,
  hidden,
  onSelect,
}: {
  /** The highlighted tab, or null when none applies. */
  active: MobileTab | null;
  /** Chats waiting for you, across all projects. */
  waitingTotal: number;
  hidden: boolean;
  onSelect: (tab: MobileTab) => void;
}) {
  const unseenProblems = useLiveReviewSettings().data?.unseenProblems ?? 0;
  const inApp = useIsApp();
  if (hidden) return null;
  return (
    <nav
      aria-label="Main"
      className="flex shrink-0 border-t bg-background pb-[env(safe-area-inset-bottom)]"
    >
      {TABS.map(({ tab, label, icon: Icon }) => (
        <button
          key={tab}
          type="button"
          aria-current={active === tab ? 'page' : undefined}
          onClick={() => onSelect(tab)}
          className={cn(
            'relative flex h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 text-xs font-medium',
            active === tab ? 'text-primary' : 'text-muted-foreground',
          )}
        >
          <span className="relative">
            <Icon className="size-5" aria-hidden />
            {tab === 'all' && waitingTotal > 0 && (
              <span
                className="absolute -top-1.5 -right-2.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] leading-none font-semibold text-primary-foreground"
                aria-label={`${waitingTotal} waiting for you`}
              >
                {waitingTotal}
              </span>
            )}
            {tab === 'review' && unseenProblems > 0 && (
              <>
                <span
                  aria-hidden
                  className="absolute -top-0.5 -right-1.5 size-2.5 rounded-full bg-destructive"
                />
                <span className="sr-only">
                  {`(${unseenProblems} ${unseenProblems === 1 ? 'problem' : 'problems'} found)`}
                </span>
              </>
            )}
          </span>
          {tab === 'setup' && inApp ? 'Settings' : label}
        </button>
      ))}
    </nav>
  );
}
