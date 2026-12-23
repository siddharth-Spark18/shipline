import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';

/**
 * One page width rule for every page: narrow (760px) for forms and New chat, wide (1100px) for lists and dashboards, settings (1040px) for the
 * Settings pages. Centred, with 24px side padding.
 */
export function Page({
  width,
  className,
  children,
}: {
  width: 'narrow' | 'wide' | 'settings';
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        'mx-auto w-full px-6 py-6',
        width === 'narrow' && 'max-w-[calc(760px+3rem)]',
        width === 'wide' && 'max-w-[calc(1100px+3rem)]',
        width === 'settings' && 'max-w-[calc(1040px+3rem)]',
        className,
      )}
    >
      {children}
    </div>
  );
}

/**
 * The page heading (one per page). The app header keeps the title in the window's title row; a page that shows the same text
 * here hides the app-header title.
 */
export function PageHeader({
  title,
  description,
  actions,
  className,
}: {
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('mb-6 flex items-start justify-between gap-4', className)}>
      <div className="min-w-0">
        <h2 className="text-page-title">{title}</h2>
        {description && <p className="mt-1 text-meta">{description}</p>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
  );
}
