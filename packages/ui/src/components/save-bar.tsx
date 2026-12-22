import { Button } from '@/components/ui/button';

/**
 * The one save pattern: a bar that sticks to the bottom of the content and shows only while something is unsaved,
 * "2 unsaved changes · Discard · Save" (Save is the primary). It slides up in 150ms.
 */
export function SaveBar({
  dirtyCount,
  onSave,
  onDiscard,
  saving = false,
}: {
  dirtyCount: number;
  onSave: () => void;
  onDiscard: () => void;
  saving?: boolean;
}) {
  if (dirtyCount <= 0) return null;
  return (
    <div
      role="region"
      aria-label="Unsaved changes"
      className="save-bar-in sticky bottom-0 z-10 flex items-center justify-end gap-3 border-t bg-card px-6 py-3"
    >
      <span className="mr-auto text-body tabular-nums" aria-live="polite">
        {dirtyCount} unsaved {dirtyCount === 1 ? 'change' : 'changes'}
      </span>
      <Button variant="ghost" onClick={onDiscard} disabled={saving}>
        Discard
      </Button>
      <Button onClick={onSave} disabled={saving}>
        {saving ? 'Saving…' : 'Save'}
      </Button>
    </div>
  );
}
