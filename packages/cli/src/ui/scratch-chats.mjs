// Chats without a folder (the desktop app): each one lives in its own empty private folder under
// $SHIPLINE_HOME/chats/<chatId>/, listed in chats.json, and may only talk and use the web. When the work needs files the
// chat becomes a project: a new folder is made, and Claude's session file is copied into it (moveSession).
// This module owns the files (the list, the folders, the claude flags, the session copy) and the name rules; the routes and
// the contexts that serve a scratch chat are in projects.mjs. Node 22+, no dependencies.
import crypto from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { encodePath, peekStore, shiplineHome } from '../store.mjs';
import { findTranscript, projectsDir } from './transcript.mjs';

export const SCRATCH = 'scratch';
export const SCRATCH_PREFIX = 'chat-';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TITLE_LIMIT = 60;
const NAME_LIMIT = 64;
// Folder names the system treats specially (Windows device names) or that would only confuse git.
const RESERVED = new Set([
  'con',
  'prn',
  'aux',
  'nul',
  ...Array.from({ length: 9 }, (_, i) => `com${i + 1}`),
  ...Array.from({ length: 9 }, (_, i) => `lpt${i + 1}`),
  'node_modules',
]);

// What a folderless chat may not use: every tool that reads or changes files or runs commands. Image and file attachments
// travel inside the user message, so they still work. Any other tool (the user's own MCP servers) still asks on a card.
export const DENIED_TOOLS = [
  'Edit',
  'Write',
  'MultiEdit',
  'NotebookEdit',
  'Bash',
  'PowerShell',
  'Read',
  'Glob',
  'Grep',
];
export const REQUEST_PROJECT_TOOL = 'mcp__shipline_ui__request_project';
// Answered `allow` by the relay itself in a folderless chat (prompts.mjs): Claude Code may ignore settings allow rules in a
// folder it hasn't trusted, so nothing depends on the allow list below.
export const AUTO_ALLOWED_TOOLS = ['WebSearch', 'WebFetch', REQUEST_PROJECT_TOOL];

// ---------- paths ----------

export const chatsDir = () => path.join(shiplineHome(), 'chats');
const listFile = () => path.join(chatsDir(), 'chats.json');

export const isChatId = (id) => typeof id === 'string' && UUID.test(id);
export const repoIdOf = (chatId) => `${SCRATCH_PREFIX}${chatId}`;
export const chatIdOf = (repoId) =>
  typeof repoId === 'string' && repoId.startsWith(SCRATCH_PREFIX) && isChatId(repoId.slice(5))
    ? repoId.slice(5)
    : null;

// The real path of a chat's private folder (the form Claude Code names its session directory after), created when it
// doesn't exist yet.
export function chatRoot(chatId) {
  if (!isChatId(chatId)) throw new Error('Not a chat id');
  mkdirSync(chatsDir(), { recursive: true });
  const dir = path.join(realpathSync(chatsDir()), chatId);
  mkdirSync(dir, { recursive: true });
  return dir;
}

// The same path without creating anything (the folder may be gone).
export function chatRootPeek(chatId) {
  let base = chatsDir();
  try {
    base = realpathSync(base);
  } catch {
    // Nothing made yet.
  }
  return path.join(base, chatId);
}

// ---------- the list (chats.json) ----------

function writeAtomic(file, text) {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text);
  renameSync(tmp, file);
}

const isEntry = (c) => c && typeof c === 'object' && isChatId(c.id);

// [{ id, title, createdAt, movedTo }] in file order (oldest first). Unreadable or malformed: empty.
export function listScratchChats() {
  try {
    const data = JSON.parse(readFileSync(listFile(), 'utf8'));
    return data && Array.isArray(data.chats)
      ? data.chats.filter(isEntry).map((c) => ({
          id: c.id,
          title: typeof c.title === 'string' ? c.title : '',
          createdAt: typeof c.createdAt === 'string' ? c.createdAt : null,
          movedTo: c.movedTo && typeof c.movedTo === 'object' ? c.movedTo : null,
        }))
      : [];
  } catch {
    return [];
  }
}

function writeList(chats) {
  writeAtomic(listFile(), JSON.stringify({ version: 1, chats }, null, 2) + '\n');
}

export const getScratchChat = (id) => listScratchChats().find((c) => c.id === id) || null;

// A new, empty chat and its private folder. -> the entry.
export function createScratchChat() {
  const id = crypto.randomUUID();
  chatRoot(id);
  const entry = { id, title: '', createdAt: new Date().toISOString(), movedTo: null };
  writeList([...listScratchChats(), entry]);
  return entry;
}

// The chat's title as a project chat's is made: the first message on one line, at most 60 characters. A message of
// only files or images is titled `fallback` (the first file's name), else "Image".
export const titleOf = (message, fallback) =>
  String(message ?? '')
    .replace(/\r\n|\r|\n/g, ' ')
    .trim()
    .slice(0, TITLE_LIMIT) ||
  String(fallback ?? '').slice(0, TITLE_LIMIT) ||
  'Image';

// Sets the title from the first message (a chat that already has one keeps it). -> the entry, or null when unknown.
export function setScratchTitle(id, message, fallback) {
  let found = null;
  writeList(
    listScratchChats().map((c) => {
      if (c.id !== id) return c;
      found = c.title ? c : { ...c, title: titleOf(message, fallback) };
      return found;
    }),
  );
  return found;
}

// Renames a folderless chat (an explicit title replaces the one made from its first message). -> the entry, or null when
// unknown.
export function renameScratchChat(id, title) {
  let found = null;
  writeList(
    listScratchChats().map((c) => {
      if (c.id !== id) return c;
      found = { ...c, title };
      return found;
    }),
  );
  return found;
}

// Marks the chat as moved into a project: movedTo { repoId, root, chatId, at }.
export function markScratchMoved(id, movedTo) {
  let found = null;
  writeList(
    listScratchChats().map((c) => {
      if (c.id !== id) return c;
      found = { ...c, movedTo };
      return found;
    }),
  );
  return found;
}

// Removes a chat: its entry, its private folder, its store and its Claude session file. The session file is taken at its direct
// path only, never searched for (findTranscript's scan could find the project's copy of a moved chat, which must stay).
export function deleteScratchChat(id) {
  if (!isChatId(id)) return false;
  const root = chatRootPeek(id);
  const store = peekStore(root);
  const claude = path.join(projectsDir(), encodePath(root));
  writeList(listScratchChats().filter((c) => c.id !== id));
  rmSync(path.join(claude, `${id}.jsonl`), { force: true });
  rmSync(path.join(claude, id), { recursive: true, force: true });
  if (store) rmSync(store, { recursive: true, force: true });
  rmSync(root, { recursive: true, force: true });
  return true;
}

// ---------- names ----------

// A folder name made of what the user typed: trimmed, spaces to `-`, only [A-Za-z0-9._-], at most 64 characters, not
// starting with `.`. '' when nothing is left.
export function safeProjectName(raw) {
  return String(raw ?? '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^A-Za-z0-9._-]/g, '')
    .replace(/^\.+/, '')
    .slice(0, NAME_LIMIT);
}

// The name to make the folder with, or null when the request's name is not acceptable: empty, `.` or `..`, with a path
// separator in it, or a reserved name. A name with other odd characters is cleaned as the card does.
export function checkProjectName(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '.' || trimmed === '..' || /[\\/]/.test(trimmed)) return null;
  const name = safeProjectName(trimmed);
  if (!name || name === '.' || name === '..') return null;
  if (RESERVED.has(name.split('.')[0].toLowerCase())) return null;
  return name;
}

// ---------- what a folderless chat is given ----------

const SYSTEM_PROMPT = `# Shipline chat without a project folder

This chat has no project folder. You can talk, search the web (WebSearch) and fetch pages (WebFetch), and you can look at
the images and files the user attaches to a message: they arrive inside the message itself, so there is nothing to open
or read. You cannot read, edit or create files on disk, and you cannot run commands.

When the user wants something built or planned in files (an app, a script, a document set, code changes), call the tool
\`${REQUEST_PROJECT_TOOL}\` with \`{ "name": "<a short folder name for the project>", "reason": "<one sentence on why files are needed>" }\`.
It asks the user to create a project folder, in a place they choose, and returns a result:

- \`created\`: the project exists. Stop here and say nothing more; the conversation continues in the new project.
- \`declined\`: the user would rather keep talking. Keep helping in conversation, without files. Do not call the tool again
  in this chat unless the user later asks you to build something.

Do not try Edit, Write or Bash here: they are denied. Answer questions, think things through and plan in words until
the user wants files.
`;

const PLUGIN_JSON =
  JSON.stringify(
    {
      name: 'shipline-chat',
      version: '1.0.0',
      description: 'An empty plugin: a folderless Shipline chat loads no workflow skills.',
      author: { name: 'Shipline' },
    },
    null,
    2,
  ) + '\n';

function writeIfChanged(file, text) {
  try {
    if (readFileSync(file, 'utf8') === text) return;
  } catch {
    // Missing: written below.
  }
  writeAtomic(file, text);
}

export const scratchPaths = () => {
  const dir = chatsDir();
  return {
    dir,
    settings: path.join(dir, 'settings.json'),
    systemPrompt: path.join(dir, 'system-prompt.md'),
    plugin: path.join(dir, 'plugin'),
  };
};

export function renderScratchSettings() {
  return {
    permissions: {
      allow: AUTO_ALLOWED_TOOLS,
      deny: DENIED_TOOLS,
    },
  };
}

// What a folderless chat is started with, in the shape of machineChatFlags (claude.mjs buildArgs, its `machine` argument):
// { settings, pluginDir, systemPrompt }. The files are rendered once (and again when their text changes).
export function scratchChatFlags() {
  const p = scratchPaths();
  writeIfChanged(p.settings, JSON.stringify(renderScratchSettings(), null, 2) + '\n');
  writeIfChanged(p.systemPrompt, SYSTEM_PROMPT);
  writeIfChanged(path.join(p.plugin, '.claude-plugin', 'plugin.json'), PLUGIN_JSON);
  return { settings: p.settings, pluginDir: p.plugin, systemPrompt: p.systemPrompt };
}

// ---------- moving the session ----------

// Copies Claude's session file for `sessionId` (and its <id>/ folder of sub-agents, when there is one) from the project
// directory of `fromRoot` to that of `toRoot`. The source stays. Throws when there is no session file to copy.
// -> { file } the copy's path.
export function moveSession(fromRoot, toRoot, sessionId) {
  if (!isChatId(sessionId)) throw new Error('Not a session id');
  const source = findTranscript(fromRoot, sessionId);
  if (!source) throw new Error('Claude has no session file for this chat yet');
  const fromDir = path.dirname(source);
  const toDir = path.join(projectsDir(), encodePath(toRoot));
  mkdirSync(toDir, { recursive: true });
  const target = path.join(toDir, `${sessionId}.jsonl`);
  const tmp = `${target}.${process.pid}.tmp`;
  cpSync(source, tmp);
  renameSync(tmp, target);
  const sub = path.join(fromDir, sessionId);
  try {
    if (existsSync(sub) && statSync(sub).isDirectory())
      cpSync(sub, path.join(toDir, sessionId), { recursive: true });
  } catch (e) {
    // The transcript is what resume needs; sub-agent files are a nicety.
    return { file: target, subagentsError: e && e.message };
  }
  return { file: target };
}
