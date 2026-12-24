import { CheckIcon } from 'lucide-react';
import { useTheme } from 'next-themes';
import { cn } from '@/lib/cn';
import { THEMES } from '@/components/app-sidebar';
import { Segmented, SettingsGroup, SettingsRow } from '@/pages/settings/settings-row';
import { useIsApp } from '@/lib/desktop';
import { PALETTES, usePalette, useSetPalette, type PaletteInfo } from '@/lib/palette';
import { useEditor, useSetEditor } from '@/lib/queries';
import type { EditorId } from '@/lib/types';

const EDITORS: { id: EditorId; name: string }[] = [
  { id: 'vscode', name: 'VS Code' },
  { id: 'cursor', name: 'Cursor' },
  { id: 'windsurf', name: 'Windsurf' },
  { id: 'vscode-insiders', name: 'VS Code Insiders' },
];

/** A small preview of one palette in one mode: page, sidebar strip and the accent. */
function Chip({ colours }: { colours: PaletteInfo['light'] }) {
  return (
    <span
      aria-hidden
      className="relative flex h-8 flex-1 overflow-hidden rounded-md border border-black/10"
      style={{ background: colours.background }}
    >
      <span className="w-1/4" style={{ background: colours.sidebar }} />
      <span
        className="absolute right-1.5 bottom-1.5 h-2 w-6 rounded-full"
        style={{ background: colours.primary }}
      />
    </span>
  );
}

/**
 * The Appearance card: the palette (saved on this machine, for every project and paired phone), light, dark or
 * system (saved in this browser), and the editor the chat's "Open in" button uses (saved on this machine).
 */
export function AppearanceCard() {
  const current = usePalette();
  const setPalette = useSetPalette();
  const { theme = 'system', setTheme } = useTheme();
  const editor = useEditor();
  const setEditor = useSetEditor();
  const inApp = useIsApp();
  return (
    <section className="flex flex-col gap-2" aria-labelledby="appearance-heading">
      <h3 id="appearance-heading" className="text-section-title">
        Appearance
      </h3>
      <SettingsGroup>
        <div className="flex flex-col gap-3 px-4 py-3">
          <div
            role="group"
            aria-label="Palette"
            className="grid grid-cols-[repeat(auto-fit,minmax(7.5rem,1fr))] gap-2"
          >
            {PALETTES.map((p) => {
              const selected = current === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  aria-pressed={selected}
                  className={cn(
                    'flex min-h-11 flex-col gap-1.5 rounded-lg border-[1.5px] bg-background p-2 text-left text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
                    selected
                      ? 'border-primary ring-1 ring-primary'
                      : 'border-input hover:bg-accent/50',
                  )}
                  onClick={() => {
                    if (!selected) setPalette.mutate(p.id);
                  }}
                >
                  <span className="flex gap-1">
                    <Chip colours={p.light} />
                    <Chip colours={p.dark} />
                  </span>
                  <span className="flex items-center gap-1 font-medium">
                    {p.name}
                    {selected && <CheckIcon className="size-3.5 text-primary" aria-hidden />}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </SettingsGroup>
      {/* Two cards side by side when the page is wide (container query: the narrow Setup pages stay one column). */}
      <div className="grid items-start gap-2 @[760px]:grid-cols-2">
        <SettingsGroup>
          <SettingsRow
            label="Theme"
            below={
              <Segmented
                label="Theme"
                value={theme}
                options={THEMES.map((t) => ({
                  value: t.value,
                  label: (
                    <>
                      <t.icon className="size-3.5" aria-hidden />
                      {t.label}
                    </>
                  ),
                }))}
                onChange={setTheme}
              />
            }
          />
        </SettingsGroup>
        <SettingsGroup>
          <SettingsRow
            label="Open in"
            description="The editor the chat's code button opens the repo in."
            below={
              <Segmented
                label="Open in"
                value={editor}
                options={EDITORS.map((e) => ({ value: e.id, label: e.name }))}
                onChange={(id) => setEditor.mutate(id)}
                className="max-w-full flex-wrap"
              />
            }
          />
        </SettingsGroup>
      </div>
      <p className="text-meta">
        {inApp
          ? 'Palette, theme and editor apply to every project in the app.'
          : 'Palette and editor apply to every project on this machine. Light/dark is saved in this browser.'}
      </p>
    </section>
  );
}
