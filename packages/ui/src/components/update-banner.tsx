import { useEffect, useState } from 'react';
import { XIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { desktop } from '@/lib/desktop';

const DISMISSED_KEY = 'shipline:update-dismissed';

const dismissedVersion = (): string | null => {
  try {
    return window.localStorage.getItem(DISMISSED_KEY);
  } catch {
    return null;
  }
};

/**
 * "Shipline X.Y.Z is available": the desktop app's update check found a newer release. Download opens the release's .dmg in the
 * browser (an unsigned app can't update itself); Not now hides it for that version.
 */
export function UpdateBanner() {
  const [update, setUpdate] = useState<{ version: string; url: string } | null>(null);
  useEffect(
    () =>
      desktop()?.onUpdateAvailable((u) => {
        if (dismissedVersion() !== u.version) setUpdate(u);
      }),
    [],
  );
  if (!update) return null;
  const hide = () => {
    try {
      window.localStorage.setItem(DISMISSED_KEY, update.version);
    } catch {
      // Blocked storage: it shows again next launch.
    }
    setUpdate(null);
  };
  return (
    <div
      role="status"
      className="flex shrink-0 flex-wrap items-center gap-2 border-b bg-muted/50 px-3 py-2 text-sm"
    >
      <span className="flex-1">Shipline {update.version} is available.</span>
      <Button size="sm" onClick={() => void desktop()?.openExternal(update.url)}>
        Download
      </Button>
      <Button size="sm" variant="ghost" onClick={hide}>
        Not now
      </Button>
      <Button size="icon-sm" variant="ghost" aria-label="Dismiss" onClick={hide}>
        <XIcon aria-hidden />
      </Button>
    </div>
  );
}
