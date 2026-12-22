import type { ReactNode } from 'react';
import { cn } from '@/lib/cn';
import { Label } from '@/components/ui/label';

/** A tinted group of rows: no border, hairline dividers between the rows, one corner radius around them. */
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
    <Tag
      className={cn(
        'divide-y divide-border/60 rounded-xl bg-muted/50 text-card-foreground',
        className,
      )}
    >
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
    <Tag className={cn('flex flex-col gap-3 px-4 py-3 text-sm', className)}>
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

/**
 * A segmented control: one of a few options, the selected one raised on a tinted track. Used for the theme and "Open in", so
 * both have the same selected style.
 */
export function Segmented<T extends string>({
  label,
  value,
  options,
  onChange,
  className,
}: {
  /** The group's accessible name. */
  label: string;
  value: T;
  options: {
    value: T;
    label: ReactNode;
    /** Can't be picked (kept so the track doesn't change). */ disabled?: boolean;
  }[];
  onChange: (value: T) => void;
  className?: string;
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className={cn('inline-flex w-fit gap-0.5 rounded-lg bg-muted p-0.5', className)}
    >
      {options.map((o) => {
        const selected = o.value === value;
        return (
          <button
            key={o.value}
            type="button"
            aria-pressed={selected}
            disabled={o.disabled}
            onClick={() => {
              if (!selected) onChange(o.value);
            }}
            className={cn(
              'inline-flex min-h-7 items-center gap-1.5 rounded-md px-3 text-sm font-medium whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-40 max-md:min-h-11',
              selected
                ? 'bg-background text-foreground shadow-xs'
                : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
