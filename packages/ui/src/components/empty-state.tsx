import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

/**
 * The one empty state, in place of dashed boxes: centred, a 48px muted icon or a small line illustration, a title, an optional
 * description and an optional action. Give `icon` an element with no size of its own (`<InboxIcon />`); it is sized here.
 */
export function EmptyState({
  icon,
  illustration,
  title,
  description,
  action,
  className,
}: {
  icon?: ReactNode;
  illustration?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn('flex flex-col items-center gap-2 px-6 py-10 text-center', className)}
      data-slot="empty-state"
    >
      {illustration ? (
        <div className="text-muted-foreground" aria-hidden="true">
          {illustration}
        </div>
      ) : icon ? (
        <div
          className="mb-1 flex size-12 items-center justify-center text-muted-foreground [&_svg]:size-12 [&_svg]:stroke-[1.25]"
          aria-hidden="true"
        >
          {icon}
        </div>
      ) : null}
      <p className="text-body font-medium">{title}</p>
      {description && <p className="max-w-sm text-meta">{description}</p>}
      {action && <div className="mt-2 flex items-center gap-2">{action}</div>}
    </div>
  );
}
