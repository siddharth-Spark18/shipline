// Server-wide UI preferences: $SHIPLINE_HOME/ui-preferences.json ({ version: 1, palette, editor }), shared by every project
// and every browser or paired phone. GET/POST /api/preferences; a change is broadcast as the SSE event `preferences`.
// Node 20+, no dependencies.
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { shiplineHome } from '../store.mjs';
import { EFFORT_LEVELS, FALLBACK_MODELS, PERMISSION_MODES } from './controls.mjs';
import { HttpError, laptopOnly } from './http.mjs';

export const PALETTES = ['classic', 'graphite', 'ink', 'sage', 'mocha'];
export const DEFAULT_PALETTE = 'mocha';
// The editor the chat's top-bar "Open in" button opens the repo in, as its URL scheme (<scheme>://file/<repo root>).
export const EDITORS = ['vscode', 'cursor', 'windsurf', 'vscode-insiders'];
export const DEFAULT_EDITOR = 'vscode';

// What every new chat starts with (Settings > General > New chats); changing a control inside a chat changes only that chat.
export const DEFAULT_CHAT_DEFAULTS = { model: 'opus', effort: 'high', permissionMode: 'auto' };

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

const isDirectory = (p) => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

// A saved projects location is an absolute path to a folder that exists; anything else is ignored.
const usableLocation = (v) => typeof v === 'string' && path.isAbsolute(v) && isDirectory(v);

// Where the new-project card starts: the last-used location, else ~/Projects when it exists, else ~/Documents, else home.
export function defaultProjectsLocation() {
  const { projectsLocation } = readFile();
  if (usableLocation(projectsLocation)) return projectsLocation;
  const home = os.homedir();
  for (const name of ['Projects', 'Documents'])
    if (existsSync(path.join(home, name)) && isDirectory(path.join(home, name)))
      return path.join(home, name);
  return home;
}

// { model, effort, permissionMode } from the file: a missing or invalid value reads as its default.
export function readChatDefaults() {
  const raw = readFile().chatDefaults;
  const c = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {
    model: FALLBACK_MODELS.includes(c.model) ? c.model : DEFAULT_CHAT_DEFAULTS.model,
    effort: EFFORT_LEVELS.includes(c.effort) ? c.effort : DEFAULT_CHAT_DEFAULTS.effort,
    permissionMode: PERMISSION_MODES.includes(c.permissionMode)
      ? c.permissionMode
      : DEFAULT_CHAT_DEFAULTS.permissionMode,
  };
}

// One-time migrations (app-migration.mjs) leave a marker key in the file, such as `migrated-4.1.0`.
export const isMigrated = (marker) => readFile()[marker] === true;
export const markMigrated = (marker) => writePreferences({ [marker]: true });

// The repos whose "older committed Shipline" chat notice was dismissed (4.1.0): ids, in the order they were dismissed.
const dismissedIds = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []);

// { palette, editor, chatDefaults, onboardingCompleted?, projectsLocation?, dismissedCommittedNotice? }: an unknown or missing value reads as its default.
// `onboardingCompleted` (the desktop app's first-run flow) is only present once it is true; `projectsLocation` (the folder
// the last new project was made in) only while it is set and still exists.
export function readPreferences() {
  const { palette, editor, onboardingCompleted, projectsLocation, dismissedCommittedNotice } =
    readFile();
  const dismissed = dismissedIds(dismissedCommittedNotice);
  return {
    palette: PALETTES.includes(palette) ? palette : DEFAULT_PALETTE,
    editor: EDITORS.includes(editor) ? editor : DEFAULT_EDITOR,
    chatDefaults: readChatDefaults(),
    ...(onboardingCompleted === true ? { onboardingCompleted: true } : {}),
    ...(usableLocation(projectsLocation) ? { projectsLocation } : {}),
    ...(dismissed.length ? { dismissedCommittedNotice: dismissed } : {}),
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
      handler: ({ body, who }) => {
        const b = body && typeof body === 'object' ? body : {};
        const patch = {};
        if (b.usage !== undefined)
          throw new HttpError(400, 'bad-request', 'usage is not a preference anymore');
        if (b.editor !== undefined) {
          if (typeof b.editor !== 'string' || !EDITORS.includes(b.editor))
            throw new HttpError(400, 'bad-request', `editor must be one of ${EDITORS.join(', ')}`);
          patch.editor = b.editor;
        }
        if (b.chatDefaults !== undefined) {
          laptopOnly(who);
          const c = b.chatDefaults;
          if (!c || typeof c !== 'object' || Array.isArray(c))
            throw new HttpError(400, 'bad-request', 'chatDefaults must be an object');
          const next = { ...readChatDefaults() };
          if (c.model !== undefined) {
            if (!FALLBACK_MODELS.includes(c.model))
              throw new HttpError(
                400,
                'bad-request',
                `model must be one of ${FALLBACK_MODELS.join(', ')}`,
              );
            next.model = c.model;
          }
          if (c.effort !== undefined) {
            if (!EFFORT_LEVELS.includes(c.effort))
              throw new HttpError(
                400,
                'bad-request',
                `effort must be one of ${EFFORT_LEVELS.join(', ')}`,
              );
            next.effort = c.effort;
          }
          if (c.permissionMode !== undefined) {
            if (!PERMISSION_MODES.includes(c.permissionMode))
              throw new HttpError(
                400,
                'bad-request',
                `permissionMode must be one of ${PERMISSION_MODES.join(', ')}`,
              );
            next.permissionMode = c.permissionMode;
          }
          patch.chatDefaults = next;
        }
        if (b.onboardingCompleted !== undefined) {
          if (typeof b.onboardingCompleted !== 'boolean')
            throw new HttpError(400, 'bad-request', 'onboardingCompleted must be a boolean');
          patch.onboardingCompleted = b.onboardingCompleted;
        }
        if (b.projectsLocation !== undefined) {
          laptopOnly(who);
          if (!usableLocation(b.projectsLocation))
            throw new HttpError(
              400,
              'bad-dir',
              'projectsLocation must be an absolute path to an existing folder',
            );
          patch.projectsLocation = b.projectsLocation;
        }
        if (b.dismissCommittedNotice !== undefined) {
          if (
            typeof b.dismissCommittedNotice !== 'string' ||
            !/^[0-9a-f]{12}$/.test(b.dismissCommittedNotice)
          )
            throw new HttpError(400, 'bad-request', 'dismissCommittedNotice must be a repo id');
          const have = dismissedIds(readFile().dismissedCommittedNotice);
          patch.dismissedCommittedNotice = have.includes(b.dismissCommittedNotice)
            ? have
            : [...have, b.dismissCommittedNotice];
        }
        // A body with neither key is refused with the palette message, as before the editor existed.
        if (
          b.palette !== undefined ||
          (patch.editor === undefined &&
            patch.chatDefaults === undefined &&
            patch.onboardingCompleted === undefined &&
            patch.projectsLocation === undefined &&
            patch.dismissedCommittedNotice === undefined)
        ) {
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
