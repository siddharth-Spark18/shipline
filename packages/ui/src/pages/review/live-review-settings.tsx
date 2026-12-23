import { useEffect, useState } from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { useSaveLiveReviewSettings } from '@/lib/queries';
import type { LiveReviewSettings } from '@/lib/types';
import { fmtCost } from '@/lib/usage';
import { Segmented, SettingsGroup, SettingsRow } from '@/pages/settings/settings-row';

const CAP_MIN = 0.1;
const CAP_MAX = 100;

/** A daily cap as the input shows it: dollars, no trailing zeros. */
const capText = (usd: number) => String(usd);

/** The cap as a number from 0.1 to 100, or null when the text is not one. */
const parseCap = (text: string) => {
  const n = Number(text);
  return text.trim() !== '' && Number.isFinite(n) && n >= CAP_MIN && n <= CAP_MAX ? n : null;
};

/** The daily cap as the text field edits it: the draft, its error and the commit on blur or Enter. */
function useCapDraft(settings: LiveReviewSettings) {
  const save = useSaveLiveReviewSettings();
  const [cap, setCap] = useState(capText(settings.dailyCapUsd));
  const [capError, setCapError] = useState<string | null>(null);
  // The server's value wins when it changes (another tab, a saved edit).
  useEffect(() => {
    setCap(capText(settings.dailyCapUsd));
    setCapError(null);
  }, [settings.dailyCapUsd]);

  const commitCap = () => {
    const n = parseCap(cap);
    if (n === null) {
      setCapError(`Enter an amount from $${CAP_MIN} to $${CAP_MAX}.`);
      return;
    }
    setCapError(null);
    if (n !== settings.dailyCapUsd) save.mutate({ dailyCapUsd: n });
  };
  return { save, cap, setCap, capError, commitCap };
}

/**
 * The mode switch of the CLI's browser UI (the Live review list): On demand (the default) or Auto, which reviews each task by
 * itself at a few checkpoints. With Auto on it shows the daily cap (saved on blur or Enter), today's spend and, at the cap, that
 * Auto is paused. The desktop app has the same controls in Settings > Live review (`LiveReviewSettingsSection`).
 */
export function AutoControls({ settings }: { settings: LiveReviewSettings }) {
  const { save, cap, setCap, capError, commitCap } = useCapDraft(settings);
  const auto = settings.mode === 'auto';
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span id="live-review-mode" className="text-sm font-medium">
          Live review mode
        </span>
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          spacing={0}
          value={settings.mode}
          onValueChange={(v) => {
            if (v === 'on-demand' || v === 'auto') save.mutate({ mode: v });
          }}
          aria-labelledby="live-review-mode"
        >
          <ToggleGroupItem value="on-demand" className="max-md:h-11">
            On demand
          </ToggleGroupItem>
          <ToggleGroupItem value="auto" className="max-md:h-11">
            Auto
          </ToggleGroupItem>
        </ToggleGroup>
        {auto && (
          <>
            <div className="flex items-center gap-2">
              <Label htmlFor="live-review-cap" className="text-sm">
                Daily cap $
              </Label>
              <Input
                id="live-review-cap"
                type="number"
                inputMode="decimal"
                step={0.5}
                min={CAP_MIN}
                max={CAP_MAX}
                value={cap}
                onChange={(e) => setCap(e.target.value)}
                onBlur={commitCap}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') commitCap();
                }}
                aria-invalid={capError ? true : undefined}
                aria-describedby={capError ? 'live-review-cap-error' : undefined}
                className="w-24 max-md:h-11"
              />
            </div>
            <span className="text-sm text-muted-foreground">
              {`Spent today ${fmtCost(settings.spentTodayUsd)} of ${fmtCost(settings.dailyCapUsd)}`}
            </span>
          </>
        )}
      </div>
      {auto && capError && (
        <p id="live-review-cap-error" role="alert" className="text-sm text-destructive">
          {capError}
        </p>
      )}
      {auto && settings.paused && (
        <p role="status" className="text-sm text-muted-foreground">
          Auto paused: daily cap reached. Starts again at midnight.
        </p>
      )}
      {auto && (
        <p className="text-sm text-muted-foreground">
          Reviews each task when a step ends, when it finishes, and when a chat hits an error. Uses
          Haiku.
        </p>
      )}
    </div>
  );
}

/**
 * Settings > Live review (the desktop app): the same mode, daily cap and spend as `AutoControls`, in tinted groups. Every
 * change is saved at once through PUT /api/live-review/settings; the section is outside the Workflow's save bar.
 */
export function LiveReviewSettingsSection({ settings }: { settings: LiveReviewSettings }) {
  const { save, cap, setCap, capError, commitCap } = useCapDraft(settings);
  const auto = settings.mode === 'auto';
  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <SettingsGroup>
        <SettingsRow
          label="Mode"
          description="On demand: Claude reviews a task or chat when you ask. Auto: it reviews each task by itself."
          control={
            <Segmented
              label="Live review mode"
              value={settings.mode}
              options={[
                { value: 'on-demand', label: 'On demand' },
                { value: 'auto', label: 'Auto' },
              ]}
              onChange={(mode) => save.mutate({ mode })}
            />
          }
        />
        {auto && (
          <SettingsRow
            label="Daily cap"
            htmlFor="live-review-cap"
            description={`Spent today ${fmtCost(settings.spentTodayUsd)} of ${fmtCost(settings.dailyCapUsd)}`}
            control={
              <div className="flex items-center gap-1.5">
                <span aria-hidden className="text-muted-foreground">
                  $
                </span>
                <Input
                  id="live-review-cap"
                  type="number"
                  inputMode="decimal"
                  step={0.5}
                  min={CAP_MIN}
                  max={CAP_MAX}
                  value={cap}
                  onChange={(e) => setCap(e.target.value)}
                  onBlur={commitCap}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') commitCap();
                  }}
                  aria-invalid={capError ? true : undefined}
                  aria-describedby={capError ? 'live-review-cap-error' : undefined}
                  className="w-24 bg-background"
                />
              </div>
            }
            below={
              capError ? (
                <p id="live-review-cap-error" role="alert" className="text-sm text-destructive">
                  {capError}
                </p>
              ) : undefined
            }
          />
        )}
      </SettingsGroup>
      {auto && settings.paused && (
        <p role="status" className="rounded-lg bg-warning-bg px-4 py-3 text-sm text-warning">
          Auto paused: daily cap reached. Starts again at midnight.
        </p>
      )}
      {auto && (
        <p className="text-meta">
          Reviews each task when a step ends, when it finishes, and when a chat hits an error. Uses
          Haiku.
        </p>
      )}
    </div>
  );
}
