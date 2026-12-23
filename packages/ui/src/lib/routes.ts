/**
 * Hash routes. The sidebar is one flat chat list across every project, so a chat's address has no repo in it:
 *   #/chat/<chatId>     a chat (the server maps the id to its project)
 *   #/new               the new-chat screen (`#/new/<repoId>` presets its project). In the desktop app a bare `#/new` is the
 *                       screen with No folder; the browser UI presets the last-used project
 *   #/all[?tab=projects|needs&project=<repoId>]   All projects, on its Board (default), Projects or Needs you tab; `project`
 *                       filters the Board. An unknown tab opens Board; an unknown project is checked against the list (app code)
 *   #/chats             the phone's Chats tab (the flat chat list)
 *   #/onboarding        the desktop app's first-run flow (full window)
 *   #/settings          the desktop app's Settings, at the section last used (General the first time)
 *   #/settings/general | /accounts | /workflow | /review | /agents | /phone | /about   one section of Settings (an unknown section
 *                       opens General; the old /shipline opens Workflow and the old /maintenance opens About; /workflow/guardrails
 *                       opens Workflow on its Guardrails tab; /workflow/steps and /workflow/steps/<checkpoint id> open its Steps tab, on
 *                       that checkpoint (an unknown id opens Build; on a phone a bare /steps is the path))
 *   #/settings/project/<repoId>/commands | /allowed | /terminal   the settings of one project (a bare `#/settings/project/<repoId>`
 *                       opens Commands; an unknown project opens the last-used one, see app.tsx)
 *   #/setup/<repoId>    Setup of one project (the CLI's browser UI; the desktop app redirects every Setup address to Settings)
 *   #/setup/<repoId>/guardrails | /agents | /phone | /config | /maintenance | /allowed   the other Setup pages (any other address under a
 *                       project's Setup, such as the removed workflow, stage and CI pages, opens the hub)
 *   #/usage[?range=&group=&repo=&task=&step=&agent=&tool=&target=&session=]   the Usage explorer (its view is the query)
 *   #/usage/task/<repoId>/<slug>        one task's usage: totals, tables and transcript by step
 *   #/usage/session/<repoId>/<sessionId>  one session's usage (the "No task" sessions)
 *   #/review[?repo=&q=]                  the Live review list: every task and task-less chat of every project
 *   #/review/task/<repoId>/<slug>        the Live review of a task (a conversation about what happened in it)
 *   #/review/chat/<repoId>/<chatId>       the Live review of a chat that has no task
 * Old hashes (#chat, #setup, #chats, #/r/<repoId>/..., #/health, #/setup/<repoId>/usage) and an empty one are redirected (see app.tsx).
 */

import { isDesktop } from '@/lib/desktop';
import type { ReviewTarget } from '@/lib/types';

/** Which page of Setup: the hub of summary cards, or one focused page. */
export type SetupSub =
  | { page: 'hub' }
  | { page: 'guardrails' | 'agents' | 'phone' | 'config' | 'maintenance' | 'allowed' };

/** The sections of the desktop app's Settings, in the order of its list (Live review is the app's own mode, cap and spend). */
export const SETTINGS_SECTIONS = [
  'general',
  'accounts',
  'workflow',
  'review',
  'agents',
  'phone',
  'about',
] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

/** The sections of the Project group of Settings: one project's own settings. */
export const PROJECT_SUBS = ['commands', 'allowed', 'terminal'] as const;
export type ProjectSub = (typeof PROJECT_SUBS)[number];

/** The tabs of All projects, as they are in the hash (`tab=projects`, `tab=needs`; the Board is the bare address). */
export const ALL_TABS = ['board', 'projects', 'needs'] as const;
export type AllTab = (typeof ALL_TABS)[number];

export type Route =
  | { kind: 'chat'; chatId: string }
  | { kind: 'new'; repoId: string | null }
  | { kind: 'all'; tab: AllTab; project: string | null }
  /** The phone's Chats tab (the chat list). */
  | { kind: 'chats' }
  /** The desktop app's first-run flow. */
  | { kind: 'onboarding' }
  /**
   * The desktop app's Settings; `section` is null for a bare `#/settings` (the last-used section opens) and for a project
   * address (`project`; its `repoId` is null when the address names none). `tab` opens the Workflow section's Guardrails tab.
   */
  | {
      kind: 'settings';
      section: SettingsSection | null;
      project?: { repoId: string | null; sub: ProjectSub };
      tab?: 'guardrails' | 'steps';
      /** The checkpoint of the Steps tab the address names (`#/settings/workflow/steps/<id>`). */
      step?: string;
    }
  | { kind: 'setup'; repoId: string; sub: SetupSub }
  /** The Usage explorer; `search` is its view as a query string (no `?`). */
  | { kind: 'usage'; search: string }
  | { kind: 'usage-task'; repoId: string; slug: string }
  | { kind: 'usage-session'; repoId: string; sessionId: string }
  /** The Live review list; `search` is its filters as a query string (no `?`). */
  | { kind: 'review-list'; search: string }
  /** The Live review of a task, or of a chat with no task. */
  | { kind: 'review'; target: ReviewTarget }
  /** Anything else, with what an old-style address named: `view` (chat, chats or setup), a repo and a chat. */
  | {
      kind: 'legacy';
      view: 'chat' | 'chats' | 'setup' | null;
      repoId: string | null;
      chatId: string | null;
    };

export const ALL_HASH = '#/all';
export const NEW_HASH = '#/new';
export const USAGE_HASH = '#/usage';
export const REVIEW_HASH = '#/review';
/** All projects on a tab, with the Board's project filter: `#/all?tab=needs`, `#/all?project=<id>`. */
export function allHash(tab: AllTab = 'board', project: string | null = null): string {
  const q = new URLSearchParams();
  if (tab !== 'board') q.set('tab', tab);
  if (project) q.set('project', project);
  const s = q.toString();
  return s ? `${ALL_HASH}?${s}` : ALL_HASH;
}
/** The removed Health page's address: it redirects to Usage (see app.tsx). */
export const OLD_HEALTH_HASH = '#/health';
export const CHATS_HASH = '#/chats';
export const ONBOARDING_HASH = '#/onboarding';
export const SETTINGS_HASH = '#/settings';
export const settingsSectionHash = (section: SettingsSection) => `${SETTINGS_HASH}/${section}`;
/** The Steps tab of Workflow, on one checkpoint (none: the path, which is the first screen on a phone). */
export const settingsStepsHash = (stepId?: string) =>
  `${settingsSectionHash('workflow')}/steps${stepId ? `/${encodeURIComponent(stepId)}` : ''}`;
export const settingsProjectHash = (repoId: string, sub: ProjectSub = 'commands') =>
  `${SETTINGS_HASH}/project/${encodeURIComponent(repoId)}/${sub}`;

/** The explorer with a view: `#/usage?range=7d&group=task&repo=...` (see `usageQueryString` in lib/api.ts). */
export const usageViewHash = (search: string) => (search ? `${USAGE_HASH}?${search}` : USAGE_HASH);
export const usageTaskHash = (repoId: string, slug: string) =>
  `#/usage/task/${encodeURIComponent(repoId)}/${encodeURIComponent(slug)}`;
export const usageSessionHash = (repoId: string, sessionId: string) =>
  `#/usage/session/${encodeURIComponent(repoId)}/${encodeURIComponent(sessionId)}`;

/** The list with filters: `#/review?repo=<id>&q=<text>` (`search` is the query string, no `?`). */
export const reviewListHash = (search: string) =>
  search ? `${REVIEW_HASH}?${search}` : REVIEW_HASH;
export const reviewTaskHash = (repoId: string, slug: string) =>
  `#/review/task/${encodeURIComponent(repoId)}/${encodeURIComponent(slug)}`;
export const reviewChatHash = (repoId: string, chatId: string) =>
  `#/review/chat/${encodeURIComponent(repoId)}/${encodeURIComponent(chatId)}`;

/**
 * Where a chat's "Live review" link goes: the review of its task (the folder name of its current task is the slug) or, with
 * no task, of the chat itself.
 */
export function chatReviewHash(repoId: string, chatId: string, taskDir: string | null | undefined) {
  const slug = taskDir ? taskDir.split(/[\\/]/).filter(Boolean).pop() : null;
  return slug ? reviewTaskHash(repoId, slug) : reviewChatHash(repoId, chatId);
}

export const chatHash = (chatId: string) => `#/chat/${encodeURIComponent(chatId)}`;
export const newHash = (repoId?: string | null) => (repoId ? `#/new/${repoId}` : NEW_HASH);
export const setupHash = (repoId: string) => `#/setup/${repoId}`;
export const setupSubHash = (repoId: string, sub: SetupSub): string => {
  const base = `#/setup/${repoId}`;
  return sub.page === 'hub' ? base : `${base}/${sub.page}`;
};

/**
 * Where a link to a project's Setup page goes. The CLI's browser UI keeps Setup; the desktop app has one Settings, so the same
 * page opens there: the project's Commands (hub, config), its Allowed commands, or the app-wide section that holds the rest.
 */
export function settingsTargetFor(repoId: string, page: SetupSub['page'] = 'hub'): string {
  if (!isDesktop()) return setupSubHash(repoId, { page } as SetupSub);
  switch (page) {
    case 'allowed':
      return settingsProjectHash(repoId, 'allowed');
    case 'guardrails':
      return `${settingsSectionHash('workflow')}/guardrails`;
    case 'agents':
      return settingsSectionHash('agents');
    case 'phone':
      return settingsSectionHash('phone');
    case 'maintenance':
      return settingsSectionHash('about');
    default:
      return settingsProjectHash(repoId, 'commands');
  }
}

const decode = (v: string | undefined): string | null => {
  if (!v) return null;
  try {
    return decodeURIComponent(v);
  } catch {
    return null;
  }
};

export function parseHash(hash: string): Route {
  const h = hash.replace(/^#/, '');
  let m: RegExpExecArray | null;
  if (h === '/all' || h.startsWith('/all?')) {
    const q = new URLSearchParams(h.slice('/all?'.length));
    // Values are matched against the known tabs; anything else is the Board. The project id is matched by the page.
    const tab = ALL_TABS.find((t) => t === q.get('tab')) ?? 'board';
    return { kind: 'all', tab, project: q.get('project') || null };
  }
  if (h === '/usage' || h.startsWith('/usage?'))
    return { kind: 'usage', search: h.slice('/usage'.length + 1) };
  let u = /^\/usage\/task\/([^/?]+)\/([^/?]+)/.exec(h);
  if (u) {
    const repoId = decode(u[1]);
    const slug = decode(u[2]);
    if (repoId && slug) return { kind: 'usage-task', repoId, slug };
  }
  u = /^\/usage\/session\/([^/?]+)\/([^/?]+)/.exec(h);
  if (u) {
    const repoId = decode(u[1]);
    const sessionId = decode(u[2]);
    if (repoId && sessionId) return { kind: 'usage-session', repoId, sessionId };
  }
  if (h === '/review' || h.startsWith('/review?'))
    return { kind: 'review-list', search: h.slice('/review'.length + 1) };
  u = /^\/review\/(task|chat)\/([^/?]+)\/([^/?]+)/.exec(h);
  if (u) {
    const repoId = decode(u[2]);
    const id = decode(u[3]);
    if (repoId && id)
      return {
        kind: 'review',
        target:
          u[1] === 'task'
            ? { kind: 'task', repoId, slug: id }
            : { kind: 'chat', repoId, chatId: id },
      };
  }
  if (h === '/chats') return { kind: 'chats' };
  if (h === '/onboarding') return { kind: 'onboarding' };
  if (h === '/settings') return { kind: 'settings', section: null };
  m = /^\/settings\/project(?:\/([^/?]*))?(?:\/([^/?]*))?/.exec(h);
  if (m) {
    const sub = PROJECT_SUBS.find((x) => x === m![2]);
    return {
      kind: 'settings',
      section: null,
      project: { repoId: decode(m[1]), sub: sub ?? 'commands' },
    };
  }
  m = /^\/settings\/([^/?]*)(?:\/([^/?]*))?(?:\/([^/?]*))?/.exec(h);
  if (m) {
    // The old "Shipline rules & config" section is Workflow now, and Maintenance is About & diagnostics.
    const id = m[1] === 'shipline' ? 'workflow' : m[1] === 'maintenance' ? 'about' : m[1];
    const section = SETTINGS_SECTIONS.find((x) => x === id);
    return {
      kind: 'settings',
      section: section ?? 'general',
      ...(section === 'workflow' && m[2] === 'guardrails' ? { tab: 'guardrails' as const } : {}),
      ...(section === 'workflow' && m[2] === 'steps'
        ? { tab: 'steps' as const, ...(decode(m[3]) ? { step: decode(m[3]) as string } : {}) }
        : {}),
    };
  }
  if (h === '/setup' || h === '/setup/')
    return { kind: 'legacy', view: 'setup', repoId: null, chatId: null };
  // Trailing parts after a valid id are ignored, so a hand-edited address still opens that project.
  m = /^\/chat\/([^/?]+)/.exec(h);
  if (m) {
    const chatId = decode(m[1]);
    if (chatId) return { kind: 'chat', chatId };
  }
  if (h === '/new' || h === '/new/') return { kind: 'new', repoId: null };
  m = /^\/new\/([0-9a-f]+)(?:[/?].*)?$/.exec(h);
  if (m) return { kind: 'new', repoId: m[1] };
  // The removed Setup > Usage page: redirected to the explorer (see app.tsx).
  if (/^\/setup\/[0-9a-f]+\/usage\/?(?:[?].*)?$/.test(h))
    return { kind: 'legacy', view: null, repoId: null, chatId: null };
  m =
    /^\/setup\/([0-9a-f]+)\/(guardrails|agents|phone|config|maintenance|allowed)\/?(?:[?].*)?$/.exec(
      h,
    );
  if (m) {
    return {
      kind: 'setup',
      repoId: m[1],
      sub: { page: m[2] as SetupSub['page'] },
    };
  }
  m = /^\/setup\/([0-9a-f]+)(?:[/?].*)?$/.exec(h);
  if (m) return { kind: 'setup', repoId: m[1], sub: { page: 'hub' } };
  // The first build's addresses: #/r/<repoId>/chat[/<chatId>] | chats | setup.
  m = /^\/r\/([0-9a-f]+)\/(chat|chats|setup)(?:\/([^/]+))?/.exec(h);
  if (m) {
    return {
      kind: 'legacy',
      view: m[2] as 'chat' | 'chats' | 'setup',
      repoId: m[1],
      chatId: m[2] === 'chat' ? decode(m[3]) : null,
    };
  }
  const view = h === 'chat' || h === 'chats' || h === 'setup' ? h : null;
  return { kind: 'legacy', view, repoId: null, chatId: null };
}

const SETTINGS_PROJECT_KEY = 'shipline:settings-project';

/** The project last shown in Settings' Project group, or null. */
export function lastSettingsProject(): string | null {
  try {
    return window.localStorage.getItem(SETTINGS_PROJECT_KEY);
  } catch {
    return null;
  }
}

export function rememberSettingsProject(id: string) {
  try {
    window.localStorage.setItem(SETTINGS_PROJECT_KEY, id);
  } catch {
    // Blocked storage: Settings falls back to the last project used elsewhere.
  }
}

const LAST_REPO_KEY = 'shipline:last-repo';

/** The project last used in this browser (last chat opened, last picked in New chat or Setup), or null. */
export function lastRepo(): string | null {
  try {
    return window.localStorage.getItem(LAST_REPO_KEY);
  } catch {
    return null;
  }
}

export function rememberRepo(id: string) {
  try {
    window.localStorage.setItem(LAST_REPO_KEY, id);
  } catch {
    // Blocked storage: the redirect falls back to the first usable project.
  }
}
