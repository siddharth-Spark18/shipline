import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { cn } from 'cn';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';

/**
 * The compact choice rows both the permission card and the question card use (replacing the tall filled buttons):
 * a number key hint on the left, the label with a muted one-line description, and the rule text (`Bash(npm test)`) on
 * the right in mono. Hover and the selected row are highlighted.
 */
export interface ChoiceOption {
  value: string;
  label: string;
  description?: string;
  /** The rule this choice would remember, in mono at the row's right. */
  rule?: string;
  recommended?: boolean;
  /** The number key that chooses this row (default: its place in the list). */
  hint?: number;
  /** Shown in a side panel while the row is hovered or focused. */
  preview?: string;
  disabled?: boolean;
}

const ROW =
  'flex w-full min-h-8 items-start gap-3 rounded-md px-2.5 py-1.5 text-left text-sm outline-none transition-colors hover:bg-accent/70 focus-visible:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 motion-reduce:transition-none';

function Hint({ n }: { n: number }) {
  return (
    <kbd
      aria-hidden
      className="mt-px flex size-5 shrink-0 items-center justify-center rounded border bg-background font-mono text-[11px] font-normal text-muted-foreground"
    >
      {n}
    </kbd>
  );
}

function RowText({ option }: { option: ChoiceOption }) {
  return (
    <>
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="flex flex-wrap items-center gap-x-2 font-medium">
          {option.label}
          {option.recommended && (
            <span className="rounded-full bg-primary/10 px-1.5 text-[11px] font-medium text-primary">
              Recommended
            </span>
          )}
        </span>
        {option.description && (
          <span className="truncate text-xs text-muted-foreground" title={option.description}>
            {option.description}
          </span>
        )}
      </span>
      {option.rule && (
        <code
          className="ml-auto max-w-[45%] shrink-0 truncate font-mono text-xs text-muted-foreground"
          title={option.rule}
        >
          {option.rule}
        </code>
      )}
    </>
  );
}

/** A "(Recommended)" suffix on a question option's label becomes the Recommended mark. */
export function splitRecommended(label: string): { label: string; recommended: boolean } {
  const m = /^(.*?)\s*\((?:recommended)\)\s*$/i.exec(label);
  return m ? { label: m[1] || label, recommended: true } : { label, recommended: false };
}

/**
 * A radio group: arrow keys move between the rows (and wrap), Home and End jump, Enter, Space, a click or the row's
 * number (1-9) chooses it, and Esc is passed to `onEscape` with the focused row so the caller can decide what it means
 * (the permission card denies only when its Deny row is focused). One row is in the tab order (roving tabindex).
 * `value` marks the chosen row; a prompt that answers on choosing has none.
 */
export function ChoiceRows({
  options,
  value = null,
  onChoose,
  onEscape,
  onActive,
  label,
  numberKeys = true,
  big = false,
  className,
}: {
  options: ChoiceOption[];
  value?: string | null;
  onChoose: (value: string) => void;
  onEscape?: (value: string) => boolean | void;
  /** The row that is hovered or focused (for a preview panel), or null. */
  onActive?: (value: string | null) => void;
  label: string;
  /** Pressing 1-9 chooses (off where the parent card already handles the digits). */
  numberKeys?: boolean;
  /** Larger rows for a phone. */
  big?: boolean;
  className?: string;
}) {
  const selected = options.findIndex((o) => o.value === value);
  const [at, setAt] = useState(Math.max(0, selected));
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const enabled = options.map((o, i) => (o.disabled ? -1 : i)).filter((i) => i >= 0);

  const move = (to: number) => {
    const i = Math.max(0, Math.min(options.length - 1, to));
    setAt(i);
    refs.current[i]?.focus();
  };
  const step = (from: number, d: number) => {
    const pos = enabled.indexOf(from);
    const next = enabled[(pos + d + enabled.length) % enabled.length];
    move(next);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
    const i = refs.current.findIndex((r) => r === document.activeElement);
    const here = i >= 0 ? i : at;
    if (e.key === 'ArrowDown' || e.key === 'ArrowRight') step(here, 1);
    else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') step(here, -1);
    else if (e.key === 'Home') move(enabled[0]);
    else if (e.key === 'End') move(enabled[enabled.length - 1]);
    else if (e.key === 'Escape') {
      const o = options[here];
      // Not handled (false): the key goes on to whoever else wants Esc.
      if (!o || !onEscape || onEscape(o.value) === false) return;
    } else if (numberKeys && /^[1-9]$/.test(e.key)) {
      const o = options.find((x, n) => (x.hint ?? n + 1) === Number(e.key));
      if (!o || o.disabled) return;
      onChoose(o.value);
    } else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div
      role="radiogroup"
      aria-label={label}
      onKeyDown={onKeyDown}
      onMouseLeave={() => onActive?.(null)}
      className={cn('flex flex-col gap-0.5', className)}
    >
      {options.map((o, i) => (
        <button
          key={o.value}
          ref={(el) => {
            refs.current[i] = el;
          }}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          disabled={o.disabled}
          tabIndex={i === at ? 0 : -1}
          className={cn(
            ROW,
            big && 'min-h-12 items-center py-2 text-base',
            o.value === value && 'bg-accent',
          )}
          onFocus={() => {
            setAt(i);
            onActive?.(o.value);
          }}
          onMouseEnter={() => onActive?.(o.value)}
          onClick={() => onChoose(o.value)}
        >
          {(o.hint ?? i + 1) < 10 && <Hint n={o.hint ?? i + 1} />}
          <RowText option={o} />
        </button>
      ))}
    </div>
  );
}

/**
 * A multi-select list with real checkboxes (each row is a label for its checkbox). The Submit button is the caller's.
 */
export function ChoiceChecks({
  options,
  values,
  onToggle,
  label,
  big = false,
  className,
}: {
  options: ChoiceOption[];
  values: string[];
  onToggle: (value: string, on: boolean) => void;
  label: string;
  big?: boolean;
  className?: string;
}) {
  const base = useId();
  return (
    <div role="group" aria-label={label} className={cn('flex flex-col gap-0.5', className)}>
      {options.map((o, i) => {
        const id = `${base}-${i}`;
        return (
          <label
            key={o.value}
            htmlFor={id}
            className={cn(
              ROW,
              'cursor-pointer',
              big && 'min-h-12 items-center py-2 text-base',
              values.includes(o.value) && 'bg-accent/60',
            )}
          >
            <Checkbox
              id={id}
              className="mt-0.5"
              checked={values.includes(o.value)}
              disabled={o.disabled}
              onCheckedChange={(on) => onToggle(o.value, on === true)}
            />
            <RowText option={o} />
          </label>
        );
      })}
    </div>
  );
}

/**
 * The last row of a question: an inline text field. Typing selects it (the parent drops the other choices) and Enter
 * submits.
 */
export function OtherRow({
  value,
  onChange,
  onSubmit,
  label,
  number,
  big = false,
}: {
  value: string;
  onChange: (v: string) => void;
  onSubmit: () => void;
  /** The accessible name: which question this answers. */
  label: string;
  /** The row's place in the list (shows its key hint, with a plain number key picking nothing: it is a field). */
  number?: number;
  big?: boolean;
}) {
  const active = value.trim() !== '';
  return (
    <div
      className={cn(
        'flex items-center gap-3 rounded-md px-2.5 py-1',
        active && 'bg-accent',
        big && 'min-h-12',
      )}
    >
      {number !== undefined && number < 10 && <Hint n={number} />}
      <Input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e: KeyboardEvent<HTMLInputElement>) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault();
            e.stopPropagation();
            if (active) onSubmit();
          }
        }}
        placeholder="Other (type your own answer)"
        aria-label={label}
        className={cn('h-8 flex-1', big && 'h-11')}
      />
    </div>
  );
}

/** The question's side panel: the preview of the option under the pointer or focus, beside the rows. */
export function PreviewLayout({
  preview,
  children,
}: {
  preview: string | null;
  children: ReactNode;
}) {
  if (preview === null) return <>{children}</>;
  return (
    <div className="grid gap-2 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <div>{children}</div>
      <pre
        aria-label="Preview of the highlighted option"
        className="max-h-48 overflow-auto rounded-md border bg-muted p-2 font-mono text-xs whitespace-pre-wrap"
      >
        {preview}
      </pre>
    </div>
  );
}
