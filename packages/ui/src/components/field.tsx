import { useId, type ReactNode } from 'react';
import { Label } from '@/components/ui/label';
import { useIsApp } from '@/lib/desktop';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

/** What a control inside a `Field` is given: its id, and the links to the field's help and error text. */
export interface FieldControlProps {
  id: string;
  'aria-describedby': string | undefined;
  'aria-invalid': true | undefined;
}

/**
 * The one layout of every Setup field: the label, the control, one line of help text, and an inline error under the
 * control. The error is linked to the control (`aria-describedby`, `aria-invalid`) and announced when it appears.
 * Pass the control as a function so it gets those props: `<Field label="Branch pattern" help="...">{(p) => <Input {...p} />}</Field>`.
 */
export function Field({
  label,
  help,
  error,
  id,
  className,
  children,
}: {
  label: ReactNode;
  help?: ReactNode;
  error?: string | null;
  id?: string;
  className?: string;
  children: (props: FieldControlProps) => ReactNode;
}) {
  const auto = useId();
  const base = id ?? auto;
  const helpId = help ? `${base}-help` : undefined;
  const errorId = error ? `${base}-error` : undefined;
  const describedBy = [errorId, helpId].filter(Boolean).join(' ') || undefined;
  return (
    <div className={className ? `flex flex-col gap-1.5 ${className}` : 'flex flex-col gap-1.5'}>
      <Label htmlFor={base}>{label}</Label>
      {children({
        id: base,
        'aria-describedby': describedBy,
        'aria-invalid': error ? true : undefined,
      })}
      {error && (
        <p id={errorId} role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
      {help && (
        <p id={helpId} className="text-xs text-muted-foreground">
          {help}
        </p>
      )}
    </div>
  );
}

/**
 * A Setup section: a card with its heading (and one line saying what it is for). In the desktop app's Settings it is a tinted
 * group instead (a section title above, no border), the same look as the Settings rows.
 */
export function FormCard({
  title,
  description,
  children,
}: {
  title: ReactNode;
  description?: ReactNode;
  children: ReactNode;
}) {
  const inApp = useIsApp();
  if (inApp) {
    return (
      <section className="flex flex-col gap-2">
        <div className="flex flex-col gap-0.5">
          <h3 className="text-section-title">{title}</h3>
          {description && <p className="text-meta">{description}</p>}
        </div>
        <div className="flex flex-col gap-4 rounded-xl bg-muted/50 p-4">{children}</div>
      </section>
    );
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-sm">
          <h3>{title}</h3>
        </CardTitle>
        {description && <CardDescription className="text-xs">{description}</CardDescription>}
      </CardHeader>
      <CardContent className="flex flex-col gap-4">{children}</CardContent>
    </Card>
  );
}
