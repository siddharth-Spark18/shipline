// Server-wide UI preferences: $SHIPLINE_HOME/ui-preferences.json ({ version: 1, palette, editor }), shared by every project
// and every browser or paired phone. GET/POST /api/preferences; a change is broadcast as the SSE event `preferences`.
// Node 20+, no dependencies.
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { shiplineHome } from '../store.mjs';
import { HttpError } from './http.mjs';

export const PALETTES = ['classic', 'graphite', 'ink', 'sage', 'mocha'];
export const DEFAULT_PALETTE = 'mocha';
// The editor the chat's top-bar "Open in" button opens the repo in, as its URL scheme (<scheme>://file/<repo root>).
export const EDITORS = ['vscode', 'cursor', 'windsurf', 'vscode-insiders'];
export const DEFAULT_EDITOR = 'vscode';

export const preferencesFile = () => path.join(shiplineHome(), 'ui-preferences.json');

// The whole file as an object ({} when it is missing, unreadable or not an object). Never throws, never writes.
function readFile() {
  try {
    const data = JSON.parse(readFileSync(preferencesFile(), 'utf8'));
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch {
    return {};
  }
}

// { palette, editor }: an unknown or missing value reads as its default.
export function readPreferences() {
  const { palette, editor } = readFile();
  return {
    palette: PALETTES.includes(palette) ? palette : DEFAULT_PALETTE,
    editor: EDITORS.includes(editor) ? editor : DEFAULT_EDITOR,
  };
}

// Merges `patch` into the file (other keys are kept, except `usage`: 3.1.0 builds stored usage settings there, which are not
// preferences anymore and are dropped here) and writes it atomically, mode 0600. Throws when it can't write.
export function writePreferences(patch) {
  const file = preferencesFile();
  const kept = readFile();
  delete kept.usage;
  const next = { ...kept, version: 1, ...patch };
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
  renameSync(tmp, file);
  return next;
}

export function routes(app) {
  return [
    { method: 'GET', path: '/api/preferences', handler: () => readPreferences() },
    {
      method: 'POST',
      path: '/api/preferences',
      handler: ({ body }) => {
        const b = body && typeof body === 'object' ? body : {};
        const patch = {};
        if (b.usage !== undefined)
          throw new HttpError(400, 'bad-request', 'usage is not a preference anymore');
        if (b.editor !== undefined) {
          if (typeof b.editor !== 'string' || !EDITORS.includes(b.editor))
            throw new HttpError(400, 'bad-request', `editor must be one of ${EDITORS.join(', ')}`);
          patch.editor = b.editor;
        }
        // A body with neither key is refused with the palette message, as before the editor existed.
        if (b.palette !== undefined || patch.editor === undefined) {
          if (typeof b.palette !== 'string' || !PALETTES.includes(b.palette))
            throw new HttpError(
              400,
              'bad-request',
              `palette must be one of ${PALETTES.join(', ')}`,
            );
          patch.palette = b.palette;
        }
        try {
          writePreferences(patch);
        } catch (e) {
          throw new HttpError(
            500,
            'preferences-write-failed',
            `Could not save the preferences (${e && e.message})`,
          );
        }
        const saved = readPreferences();
        app.hub.send('preferences', saved);
        return saved;
      },
    },
  ];
}
