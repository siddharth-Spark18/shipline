import type { ReactNode } from 'react';
import { cn } from 'cn';
import { Label } from '@/components/ui/label';

/** A card of rows: dividers between them, one corner radius around them. */
export function SettingsGroup({
  as: Tag = 'div',
  className,
  children,
}: {
  as?: 'div' | 'ul';
  className?: string;
  children: ReactNode;
}) {
  return (
    <Tag className={cn('divide-y rounded-lg border bg-card text-card-foreground', className)}>
      {children}
    </Tag>
  );
}

/**
 * One row of Settings: the label (medium) and its description (muted, wrapping) on the left, the control right-aligned
 * on the right. Every row has the same paddings (16px vertical, 20px horizontal). `below` is a full-width area under the
 * row (a running job's progress, a failure's details).
 */
export function SettingsRow({
  as: Tag = 'div',
  label,
  htmlFor,
  description,
  leading,
  control,
  below,
  className,
}: {
  as?: 'div' | 'li';
  label: ReactNode;
  /** The id of the control the label names, when the control is one input. */
  htmlFor?: string;
  description?: ReactNode;
  /** An icon tile before the label. */
  leading?: ReactNode;
  control?: ReactNode;
  below?: ReactNode;
  className?: string;
}) {
  return (
    <Tag className={cn('flex flex-col gap-3 px-5 py-4 text-sm', className)}>
      <div className="flex items-center gap-4">
        {leading}
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          {htmlFor ? (
            <Label htmlFor={htmlFor} className="font-medium">
              {label}
            </Label>
          ) : (
            <span className="flex items-center gap-2 font-medium">{label}</span>
          )}
          {description && (
            <span className="text-xs text-pretty text-muted-foreground">{description}</span>
          )}
        </div>
        {control && <div className="flex shrink-0 items-center justify-end gap-1">{control}</div>}
      </div>
      {below}
    </Tag>
  );
}
