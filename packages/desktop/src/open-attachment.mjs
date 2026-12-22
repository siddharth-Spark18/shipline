// What the app does with an attached file when its chip is clicked (desktop:open-attachment). Kept apart from main.mjs
// (which needs Electron) so the decision can be tested. Node 22+, no dependencies.
import { existsSync, realpathSync } from 'node:fs';
import path from 'node:path';

// Types whose default app only shows the file: these are opened. Every other type (and a file with no extension) is shown in
// Finder, never opened, because the default app of a script or page type can be Terminal or a browser, and a few types
// (.command, .tool, .terminal, .webloc, .fileloc, .inetloc, .app, .pkg) act when they are opened.
export const OPEN_EXTENSIONS = new Set([
  // documents
  'pdf',
  'txt',
  'md',
  'csv',
  'tsv',
  'json',
  'jsonl',
  'log',
  'yaml',
  'yml',
  'toml',
  'xml',
  'ipynb',
  // code (no sh, zsh or html)
  'js',
  'mjs',
  'cjs',
  'ts',
  'tsx',
  'jsx',
  'py',
  'rb',
  'go',
  'rs',
  'java',
  'kt',
  'swift',
  'c',
  'h',
  'cpp',
  'hpp',
  'cs',
  'php',
  'sql',
  'css',
  'scss',
  'vue',
  'svelte',
  'env.example',
  'ini',
  'conf',
]);

function extensionOf(file) {
  const name = path.basename(file).toLowerCase();
  if (name === '.env.example' || name.endsWith('.env.example')) return 'env.example';
  const ext = path.extname(name);
  return ext.startsWith('.') ? ext.slice(1) : '';
}

// -> { action: 'open' | 'reveal', file } (file is the real path), or { action: 'refuse' } for a path that is not a string, not
// absolute, gone, or not inside <home>/attachments/.
export function attachmentAction(file, home) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || typeof home !== 'string' || !home)
    return { action: 'refuse' };
  if (!existsSync(file)) return { action: 'refuse' };
  let real;
  let base;
  try {
    real = realpathSync(file);
    base = realpathSync(path.join(home, 'attachments'));
  } catch {
    return { action: 'refuse' };
  }
  const inside = path.relative(base, real);
  if (!inside || inside.startsWith('..') || path.isAbsolute(inside)) return { action: 'refuse' };
  return { action: OPEN_EXTENSIONS.has(extensionOf(real)) ? 'open' : 'reveal', file: real };
}
