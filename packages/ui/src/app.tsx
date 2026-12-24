import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTheme } from 'next-themes';
import { toast } from 'sonner';
import { cn } from '@/lib/cn';
import { AppSidebar, type NavItem } from '@/components/app-sidebar';
import { Banners, HealthCard, useBanners } from '@/components/banners';
import { MobileChatList } from '@/components/mobile-chat-list';
import { MobileTabBar, type MobileTab } from '@/components/mobile-tab-bar';
import { ClaudeSheet } from '@/components/claude-sheet';
import { GitInitDialog, type InitBlocked } from '@/components/git-init-dialog';
import { ProjectPicker } from '@/components/project-picker';
import { Separator } from '@/components/ui/separator';
import { SidebarInset, SidebarProvider, SidebarTrigger } from '@/components/ui/sidebar';
import { UpdateBanner } from '@/components/update-banner';
import { useIsMobile } from '@/hooks/use-mobile';
import { useVisualViewport } from '@/hooks/use-visual-viewport';
import { ApiError, api, isScratchRepo, setCurrentRepo } from '@/lib/api';
import { startChatSync } from '@/lib/chat-sync';
import { desktop, isDesktop, registerOpenFolder, useIsApp } from '@/lib/desktop';
import { connectEvents, queryKeys } from '@/lib/events';
import { useChatNotifications, useTitleBadge } from '@/lib/notifications';
import { usePalette } from '@/lib/palette';
import {
  useAccessIssue,
  useAccounts,
  useAllChats,
  useAppInfo,
  useFolderlessChats,
  useMediaQuery,
  usePreferences,
  useProjects,
} from '@/lib/queries';
import {
  ALL_HASH,
  allHash,
  CHATS_HASH,
  NEW_HASH,
  OLD_HEALTH_HASH,
  REVIEW_HASH,
  ONBOARDING_HASH,
  SETTINGS_HASH,
  USAGE_HASH,
  chatHash,
  lastRepo,
  lastSettingsProject,
  newHash,
  parseHash,
  rememberRepo,
  settingsProjectHash,
  settingsTargetFor,
  setupHash,
  type Route,
  type SetupSub,
} from '@/lib/routes';
import { pageForm } from '@/lib/layout';
import { useReviewPanel } from '@/lib/review-panel';
import type { ChatListItem, FolderlessChat, Project } from '@/lib/types';
import { useChatRepo } from '@/lib/use-chat-selection';
import SetupPage from '@/pages/setup/setup-page';
import ChatPage from '@/pages/chat/chat-page';
import { FolderChip } from '@/pages/chat/folder-chip';
import { NoFolderNewChat } from '@/pages/chat/no-folder-new-chat';
import { InstallWizard } from '@/pages/install/install-wizard';
import { OverviewPage } from '@/pages/overview/overview-page';
import NotPaired from '@/pages/pair/not-paired';
import PairPage from '@/pages/pair/pair-page';
import { LiveReviewListPage } from '@/pages/review/live-review-list-page';
import { LiveReviewPage } from '@/pages/review/live-review-page';
import { UsageDetailPage } from '@/pages/usage/usage-detail-page';
import { UsagePage } from '@/pages/usage/usage-page';
import { OnboardingPage } from '@/pages/onboarding/onboarding-page';
import { mayLeave } from '@/lib/leave-guard';
import SettingsPage from '@/pages/settings/settings-page';

/** /pair is the phone's pairing screen (it has no cookie yet); everything else is the app. */
export default function App() {
  if (window.location.pathname === '/pair') return <PairPage />;
  return (
    <>
      <SkipLink />
      <MainApp />
    </>
  );
}

/** "Skip to chat": the first thing a Tab reaches, a way past the sidebar. A button, because the address bar holds the route. */
function SkipLink() {
  return (
    <button
      type="button"
      className="sr-only focus-visible:not-sr-only focus-visible:fixed focus-visible:top-2 focus-visible:left-2 focus-visible:z-50 focus-visible:rounded-md focus-visible:bg-primary focus-visible:px-3 focus-visible:py-2 focus-visible:text-sm focus-visible:font-medium focus-visible:text-primary-foreground"
      onClick={() => document.getElementById(MAIN_ID)?.focus()}
    >
      Skip to chat
    </button>
  );
}

/** The main landmark's id (the skip link moves focus to it). */
const MAIN_ID = 'main-content';

/** The header title of a Setup page. */
const SETUP_TITLES: Record<SetupSub['page'], string> = {
  hub: 'Setup',
  guardrails: 'Setup: Guardrails',
  agents: 'Setup: Agents & skills',
  phone: 'Setup: Phone access',
  allowed: 'Setup: Allowed commands',
  config: 'Setup: Commands',
  maintenance: 'Setup: Maintenance',
};

const TITLES: Record<Route['kind'], string> = {
  chat: 'Chat',
  chats: 'Chats',
  onboarding: 'Welcome',
  settings: 'Settings',
  new: 'New chat',
  all: 'All projects',
  setup: 'Setup',
  usage: 'Usage',
  'usage-task': 'Usage: task',
  'usage-session': 'Usage: session',
  'review-list': 'Live review',
  review: 'Live review',
  legacy: 'Shipline',
};

interface Redirect {
  to: string;
  /** Said once after the redirect: the address named something that doesn't exist. */
  message?: string;
}

/**
 * Where an address that names nothing usable goes. Old hashes (#chat, #setup, #chats, #/r/<id>/...) go to the chat
 * (`#/chat/<id>`), to Setup (`#/setup/<id>`) or to All projects; an empty hash lands on the new-chat screen on a laptop
 * and on All projects on a phone; an unknown project goes to All projects with a toast.
 */
function redirectFor(
  route: Route,
  rawHash: string,
  projects: Project[],
  mobile: boolean,
  /** In the desktop app: whether the first-run flow was completed. null in a browser. */
  desk: { onboarded: boolean } | null,
): Redirect | null {
  // The first-run flow is a gate: until it is done every address leads to it, and once it is done it is not an address any more.
  // The onboarding and Settings screens exist only in the desktop app.
  if (desk && !desk.onboarded && route.kind !== 'onboarding') return { to: ONBOARDING_HASH };
  if (!desk && (route.kind === 'onboarding' || route.kind === 'settings')) return { to: ALL_HASH };
  if (desk && desk.onboarded && route.kind === 'onboarding') return { to: ALL_HASH };
  const known = (id: string | null) => (id && projects.some((p) => p.id === id) ? id : null);
  const stateOf = (id: string) => projects.find((p) => p.id === id)?.state;
  switch (route.kind) {
    case 'legacy': {
      // The old Health page and the removed Setup > Usage page are the Usage explorer now.
      if (rawHash === OLD_HEALTH_HASH || /^#\/setup\/[0-9a-f]+\/usage\/?(?:[?].*)?$/.test(rawHash))
        return { to: USAGE_HASH };
      if (route.view === 'chat' && route.chatId) return { to: chatHash(route.chatId) };
      if (route.view === 'setup') {
        const id = known(route.repoId) ?? known(lastRepo());
        return { to: id ? settingsTargetFor(id) : ALL_HASH };
      }
      if (route.view === null && route.repoId === null && rawHash.replace(/^#\/?/, '') === '') {
        // The desktop app opens on the overview (the first-run flow gate above handled a first launch).
        if (desk) return { to: ALL_HASH };
        return { to: mobile ? ALL_HASH : NEW_HASH };
      }
      return { to: ALL_HASH };
    }
    case 'setup':
      if (!known(route.repoId))
        return { to: ALL_HASH, message: 'That project is not in the list.' };
      // The desktop app has one Settings: every Setup address opens the matching Settings section.
      return desk ? { to: settingsTargetFor(route.repoId, route.sub.page) } : null;
    case 'settings': {
      // A project address that names no project we have opens the last-used one (the first one if none), on the same section.
      const p = route.project;
      if (!desk || !p || known(p.repoId)) return null;
      const list = projects.filter((x) => !x.worktreeOf);
      const id =
        known(lastSettingsProject()) ??
        known(lastRepo()) ??
        (list.find((x) => x.state === 'ok') ?? list[0])?.id;
      return id ? { to: settingsProjectHash(id, p.sub) } : null;
    }
    case 'new':
      if (!route.repoId) return null;
      if (!known(route.repoId))
        return { to: ALL_HASH, message: 'That project is not in the list.' };
      // A project that can't be served has nothing to chat in: its Setup page says why.
      return stateOf(route.repoId) === 'ok' ? null : { to: settingsTargetFor(route.repoId) };
    default:
      return null;
  }
}

/**
 * The project a chat without a folder is shown under: built from its entry (the server never lists it as a project). Its
 * name is the chat's title.
 */
function scratchProject(c: FolderlessChat): Project {
  return {
    id: c.repoId,
    mode: 'scratch',
    root: '',
    name: c.title || 'New chat',
    group: null,
    groupName: null,
    branch: null,
    state: 'ok',
    version: null,
    loaded: true,
    waiting: c.waiting,
    chatRunning: c.running,
    message: null,
  };
}

/**
 * Where New chat goes in the desktop app: the last-used project's new-chat screen when it is still served, else the screen with
 * "No folder" (`#/new`). A worktree stands for its main project.
 */
function appNewHash(projects: Project[]): string {
  const last = lastRepo();
  const p = last ? projects.find((x) => x.id === last && x.state === 'ok') : undefined;
  return p ? newHash(p.worktreeOf ?? p.id) : NEW_HASH;
}

/** Everything the views share. */
interface Nav {
  projects: Project[];
  navigate: (hash: string) => void;
  /** After a project was removed from the list: leave it if it was on screen. */
  removed: (id: string) => void;
}

const SIDEBAR_OPEN_KEY = 'shipline.sidebar.open';

/**
 * The sidebar's open state, controlled here. `userOpen` is the user's own choice (kept in localStorage, open by default) and
 * changes only through the sidebar trigger, its rail and its shortcut. In the app, when the window is under 1100px and the
 * chat panel is expanded (or full), the sidebar collapses to icons by itself (`autoCollapsed`, never stored); it returns when
 * the window widens or the panel shrinks, unless the user closed it. A manual toggle while it is auto-collapsed wins until the
 * window or the panel changes again.
 */
function useSidebarState(onChatPage: boolean) {
  const inApp = useIsApp();
  const narrow = useMediaQuery('(max-width: 1099px)');
  const panel = useReviewPanel();
  const [userOpen, setUserOpen] = useState(() => {
    try {
      return window.localStorage.getItem(SIDEBAR_OPEN_KEY) !== '0';
    } catch {
      return true;
    }
  });
  const wantsCollapse = inApp && narrow && onChatPage && panel.size !== 'compact';
  // The user opened it by hand while it was auto-collapsed: it stays open until the window or the panel changes again.
  const [overridden, setOverridden] = useState(false);
  useEffect(() => setOverridden(false), [wantsCollapse]);
  const autoCollapsed = wantsCollapse && !overridden;
  const setOpen = useCallback(
    (next: boolean) => {
      setUserOpen(next);
      if (autoCollapsed) setOverridden(true);
      try {
        window.localStorage.setItem(SIDEBAR_OPEN_KEY, next ? '1' : '0');
      } catch {
        // Blocked storage: the choice lasts until the window closes.
      }
    },
    [autoCollapsed],
  );
  return { open: userOpen && !autoCollapsed, setOpen };
}

function MainApp() {
  const queryClient = useQueryClient();
  const issue = useAccessIssue();
  const isMobile = useIsMobile();
  const projectsQuery = useProjects();
  const allChats = useAllChats();
  const inDesktop = isDesktop();
  // Chats without a folder: the desktop app's, and a phone paired with it (a browser on a CLI server gets a 404, ignored).
  const folderlessQuery = useFolderlessChats(inDesktop || isMobile);
  const folderless = folderlessQuery.data?.chats;
  const prefs = usePreferences(inDesktop && !issue);
  const accounts = useAccounts(inDesktop && !issue);
  usePalette(!issue);
  // Whether this server is the desktop app's (a phone paired to it has no bridge), and the app-wide usage limit.
  useAppInfo();
  const [hash, setHash] = useState(() => window.location.hash);
  // The address of the view on screen (a view with unsaved changes may keep it, see lib/leave-guard.ts).
  const shownHash = useRef(hash);
  const sidebar = useSidebarState(hash.startsWith('#/chat/'));
  // A folder that is not a git repository: the dialog offers to start one (the desktop app).
  const [gitInitDir, setGitInitDir] = useState<string | null>(null);
  // Set when git must not be started in that folder (home, a system folder, a folder of repos).
  const [gitInitBlocked, setGitInitBlocked] = useState<InitBlocked | null>(null);
  // Projects seen "Not set up" in this session keep showing the wizard after Install (its last step), until a reload.
  const installSeen = useRef(new Set<string>());

  // One SSE connection for the whole app, for every repo; events land in the query cache by their repoId.
  useEffect(() => (issue ? undefined : connectEvents(queryClient)), [queryClient, issue]);
  // Chat logs catch up by version after a missed stretch (an SSE reconnect, a skipped version).
  useEffect(() => (issue ? undefined : startChatSync(queryClient)), [queryClient, issue]);
  // What needs you: browser notifications, and the tab title's `(n)` while chats wait.
  useChatNotifications(!issue);
  useTitleBadge(allChats.data?.filter((c) => c.waiting).length ?? 0);

  // The desktop app: the class that turns on the drag regions and the title-bar padding (index.css), and the menu's Settings…
  useEffect(() => {
    if (!inDesktop) return;
    document.documentElement.classList.add('desktop');
    return desktop()?.onNavigate((to) => {
      window.location.hash = to;
    });
  }, [inDesktop]);

  // The Mac app's window is a vibrancy material: the `desktop-vibrancy` class makes the page transparent around the sidebar
  // (index.css). Not in the first-run window, which stays opaque. The window's material follows the app's theme setting.
  const { theme } = useTheme();
  const vibrancy = desktop()?.platform === 'darwin' && !hash.startsWith('#/onboarding');
  useEffect(() => {
    if (!vibrancy) return;
    document.documentElement.classList.add('desktop-vibrancy');
    return () => document.documentElement.classList.remove('desktop-vibrancy');
  }, [vibrancy]);
  useEffect(() => {
    if (theme === 'light' || theme === 'dark' || theme === 'system')
      desktop()?.setNativeTheme(theme);
  }, [theme]);

  useEffect(() => {
    const onHash = () => {
      const next = window.location.hash;
      if (next === shownHash.current) return;
      if (!mayLeave(next)) {
        // The view on screen has unsaved changes and is asking about them: the address goes back to it, as a new entry, so
        // the page that Back pointed at stays in the history.
        window.history.pushState(null, '', shownHash.current || '#');
        return;
      }
      shownHash.current = next;
      setHash(next);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  // The desktop app's "Open Folder": the native picker (the button) and the app's menus (Open Recent, the menu-bar icon) both
  // end here, so there is one flow. The server decides: the folder opens as a project, or the install wizard is shown.
  // It answers the project it opened, or null (cancelled, failed with a toast, or the git-init dialog is up). `navigate: false`
  // leaves the address alone (the first-run flow finishes through the app instead).
  const openDir = useCallback(
    async (dir: string, { navigate = true } = {}): Promise<{ repoId: string } | null> => {
      try {
        const r = await api.openFolder(dir);
        await Promise.all([
          queryClient.refetchQueries({ queryKey: queryKeys.projects }),
          queryClient.invalidateQueries({ queryKey: queryKeys.overview }),
          queryClient.invalidateQueries({ queryKey: queryKeys.allChats }),
        ]);
        // Every git folder opens as an app repo in the app, so an `install` answer is not expected; Settings is the safe place.
        if ('install' in r) {
          if (navigate) window.location.hash = settingsTargetFor(r.repoId);
          return null;
        }
        if (navigate) window.location.hash = newHash(r.repoId);
        return { repoId: r.repoId };
      } catch (e) {
        if (e instanceof ApiError && e.code === 'not-git') {
          // Not "Run git init": the app offers to do it (the dialog), or to pick another folder.
          const d = (e.details ?? {}) as { dir?: string; initBlocked?: InitBlocked | null };
          setGitInitBlocked(d.initBlocked ?? null);
          setGitInitDir(d.dir ?? dir);
        } else toast.error(e instanceof ApiError ? e.message : "Couldn't open that folder");
        return null;
      }
    },
    [queryClient],
  );
  useEffect(() => desktop()?.onOpenDir((dir) => void openDir(dir)), [openDir]);

  // A chat without a folder: made on the server, then opened (the phone's Chats tab). The app's New chat opens `#/new` instead.
  const newFolderless = useCallback(async () => {
    try {
      const r = await api.newFolderlessChat();
      await queryClient.refetchQueries({ queryKey: queryKeys.folderless });
      window.location.hash = chatHash(r.id);
    } catch (e) {
      toast.error(e instanceof ApiError ? e.message : "Couldn't start a chat");
    }
  }, [queryClient]);
  // The app menu's New Chat (Cmd+N): the new-chat screen of the last project, or with No folder.
  const projectList = projectsQuery.data;
  useEffect(
    () =>
      desktop()?.onNewChat(() => {
        window.location.hash = appNewHash(projectList ?? []);
      }),
    [projectList],
  );
  const pickFolderWith = async (opts?: { navigate?: boolean }) => {
    const dir = await desktop()?.pickFolder();
    return dir ? openDir(dir, opts) : null;
  };
  // The git-init dialog reports a folder it initialized and opened here, for the first-run flow that is waiting on it.
  const gitInitOpened = useRef<((repoId: string) => void) | null>(null);
  const pickFolder = inDesktop ? () => void pickFolderWith() : undefined;
  useEffect(() => (pickFolder ? registerOpenFolder(pickFolderWith) : undefined));

  const projects = projectsQuery.data ?? [];
  const route = parseHash(hash);
  const chatRepo = useChatRepo(route.kind === 'chat' ? route.chatId : null);
  // A chat without a folder is gone from the list (deleted elsewhere), or the list has not arrived yet.
  const scratchGone =
    isScratchRepo(chatRepo.repoId) &&
    folderless !== undefined &&
    !folderless.some((c) => c.repoId === chatRepo.repoId && !c.movedTo);

  // A failed preferences read counts as "done": the first-run flow is not worth locking anyone out for.
  const desk = inDesktop
    ? { onboarded: prefs.data?.onboardingCompleted === true || Boolean(prefs.error) }
    : null;
  let redirect =
    projectsQuery.data && (!inDesktop || !prefs.isPending)
      ? redirectFor(route, hash, projects, isMobile, desk)
      : null;
  // A chat no project has, or one of a project that is gone.
  if (
    !redirect &&
    route.kind === 'chat' &&
    projectsQuery.data &&
    (chatRepo.unknown ||
      (chatRepo.repoId &&
        (isScratchRepo(chatRepo.repoId)
          ? scratchGone
          : !projects.some((p) => p.id === chatRepo.repoId))))
  )
    redirect = { to: ALL_HASH, message: 'That chat was not found.' };
  const redirectTo = redirect?.to ?? null;
  const redirectMessage = redirect?.message;

  useEffect(() => {
    if (!redirectTo) return;
    if (redirectMessage) toast.error(redirectMessage);
    window.location.replace(redirectTo);
  }, [redirectTo, redirectMessage]);

  // The project of the view on screen: per-repo API calls and query keys follow it (see lib/api.ts).
  const okProjects = projects.filter((p) => p.state === 'ok');
  const preset = (explicit: string | null): string | null => {
    if (explicit && okProjects.some((p) => p.id === explicit)) return explicit;
    const last = lastRepo();
    if (last && okProjects.some((p) => p.id === last)) return last;
    return okProjects[0]?.id ?? null;
  };
  let repoId: string | null = null;
  if (route.kind === 'chat') repoId = chatRepo.repoId;
  else if (route.kind === 'new')
    // The app's #/new (no project in the address) is the screen with No folder; the browser UI presets a project.
    repoId = inDesktop
      ? route.repoId && okProjects.some((p) => p.id === route.repoId)
        ? route.repoId
        : null
      : preset(route.repoId);
  else if (route.kind === 'setup') repoId = route.repoId;
  else if (route.kind === 'settings') {
    // Settings' Project group (and Agents & skills) call the API of one project: the one named, the last used, or the first.
    const named = route.project?.repoId;
    const usable = (id: string | null) => (id && okProjects.some((p) => p.id === id) ? id : null);
    repoId =
      (named && projects.some((p) => p.id === named) ? named : null) ??
      usable(lastSettingsProject()) ??
      usable(lastRepo()) ??
      okProjects.find((p) => !p.worktreeOf)?.id ??
      null;
  }
  const scratchEntry =
    repoId && isScratchRepo(repoId) ? folderless?.find((c) => c.repoId === repoId) : undefined;
  const current = repoId
    ? isScratchRepo(repoId)
      ? scratchEntry
        ? scratchProject(scratchEntry)
        : null
      : (projects.find((p) => p.id === repoId) ?? null)
    : null;
  // A worktree chat's project is named after its main project ("todo2", not the worktree folder "chat-ab12cd").
  const shown =
    current && current.worktreeOf
      ? {
          ...current,
          name: projects.find((p) => p.id === current.worktreeOf)?.name ?? current.name,
        }
      : current;
  // Only a served project (or one being set up) has routes to call: a missing, repo-newer or pre-1.0 one answers 410 or
  // 409, so nothing is requested for it.
  setCurrentRepo(
    current && (current.state === 'ok' || current.state === 'install') ? current.id : null,
  );

  const currentId = current?.id ?? null;
  // Settings' fallback project (nothing picked there) isn't a choice: only a picked project counts as the last used.
  const rememberable = route.kind !== 'settings' || Boolean(route.project);
  useEffect(() => {
    // The last project used: the chat last opened, or the project picked in New chat, Setup or Settings. (Not a chat without a folder.)
    if (currentId && rememberable && !isScratchRepo(currentId)) rememberRepo(currentId);
  }, [currentId, rememberable]);

  // A phone the server refuses (not paired, phone access off, wrong Tailscale user, revoked).
  if (issue) return <NotPaired reason={issue} />;
  if (projectsQuery.isPending || (inDesktop && prefs.isPending)) return null;
  if (projectsQuery.error) {
    return <p className="p-4 text-sm text-destructive">{projectsQuery.error.message}</p>;
  }
  if (redirectTo) return null;

  const navigate = (next: string) => {
    if (next !== shownHash.current && !mayLeave(next)) return;
    shownHash.current = next;
    if (window.location.hash !== next) window.location.hash = next;
    setHash(next);
  };
  const nav: Nav = {
    projects,
    navigate,
    removed: (id) => {
      if (id === currentId) navigate(ALL_HASH);
    },
  };

  const chats: ChatListItem[] = allChats.data ?? [];
  // The Chats section: open a chat (one that moved opens in its project), and delete one.
  const openFolderless = (c: FolderlessChat) => navigate(chatHash(c.movedTo?.chatId ?? c.id));
  const deleteFolderless = (c: FolderlessChat) => {
    api
      .deleteFolderlessChat(c.id)
      .then(async () => {
        await queryClient.refetchQueries({ queryKey: queryKeys.folderless });
        if (selectedChatId === c.id) navigate(ALL_HASH);
      })
      .catch((e) => toast.error(e instanceof ApiError ? e.message : "Couldn't delete that chat"));
  };
  // The sidebar's Chats section has no + (New chat covers starting one); the phone's Chats tab keeps its button.
  const sidebarFolderless = folderless
    ? { folderless, onOpenFolderless: openFolderless, onDeleteFolderless: deleteFolderless }
    : {};
  const folderlessProps = folderless
    ? { ...sidebarFolderless, onNewFolderless: () => void newFolderless() }
    : {};
  const waitingTotal = chats.filter((c) => c.waiting).length;
  // Setup's target: the last project used, else any project.
  const setupTarget = () => {
    const last = lastRepo();
    const id =
      (last && projects.some((p) => p.id === last) ? last : null) ?? currentId ?? projects[0]?.id;
    return id ? setupHash(id) : ALL_HASH;
  };
  const newTarget = () => (inDesktop ? appNewHash(projects) : newHash(preset(null)));

  const sidebarActive: NavItem =
    route.kind === 'chat' ||
    route.kind === 'new' ||
    route.kind === 'all' ||
    route.kind === 'setup' ||
    route.kind === 'settings'
      ? route.kind
      : route.kind === 'usage' || route.kind === 'usage-task' || route.kind === 'usage-session'
        ? 'usage'
        : route.kind === 'review' || route.kind === 'review-list'
          ? 'review'
          : 'all';
  const selectedChatId = route.kind === 'chat' ? route.chatId : null;

  let content: ReactNode;
  switch (route.kind) {
    case 'all':
      content = (
        <Scroll>
          <OverviewPage
            tab={route.tab}
            project={route.project}
            onTab={(tab, project) => navigate(allHash(tab, project))}
            onOpenFolder={pickFolder}
            onOpenChat={(id) => navigate(chatHash(id))}
            onNewChat={(id) => navigate(newHash(id))}
            onSetup={(id) => navigate(settingsTargetFor(id))}
          />
        </Scroll>
      );
      break;
    case 'usage':
      content = (
        <Scroll>
          <UsagePage search={route.search} />
        </Scroll>
      );
      break;
    case 'usage-task':
    case 'usage-session':
      content = (
        <Scroll>
          <UsageDetailPage
            target={
              route.kind === 'usage-task'
                ? { kind: 'task', repoId: route.repoId, slug: route.slug }
                : { kind: 'session', repoId: route.repoId, sessionId: route.sessionId }
            }
          />
        </Scroll>
      );
      break;
    case 'review-list':
      content = (
        <Scroll>
          <LiveReviewListPage search={route.search} />
        </Scroll>
      );
      break;
    case 'review':
      content = <LiveReviewPage key={hash} target={route.target} />;
      break;
    case 'settings':
      content = (
        <div className="flex min-h-0 flex-1 flex-col">
          <SettingsPage
            section={route.section}
            project={route.project}
            tab={route.tab}
            step={route.step}
            projects={projects}
            projectId={currentId}
            navigate={navigate}
            onOpenFolder={pickFolder}
            renderState={(p) => <StateCard project={p} nav={nav} />}
          />
        </div>
      );
      break;
    case 'chats':
      content = (
        <MobileChatList
          chats={chats}
          projects={projects}
          selectedId={null}
          onSelectChat={(id) => navigate(chatHash(id))}
          onNewChat={() => navigate(newTarget())}
          {...folderlessProps}
        />
      );
      break;
    case 'setup': {
      if (!current) {
        content = null;
        break;
      }
      if (current.state === 'install') installSeen.current.add(current.id);
      content = (
        <Scroll>
          <div className={cn('mx-auto flex flex-col gap-4 p-4', pageForm)}>
            <ProjectPicker
              projects={projects}
              value={current.id}
              onOpenFolder={pickFolder}
              onChange={(id) => {
                rememberRepo(id);
                navigate(setupHash(id));
              }}
            />
            {installSeen.current.has(current.id) ? (
              <InstallWizard key={current.id} />
            ) : current.state === 'ok' ? (
              <RepoScope key={current.id} nav={nav} withBanners>
                {(status) => (
                  <SetupPage
                    repoId={current.id}
                    sub={route.kind === 'setup' ? route.sub : { page: 'hub' }}
                    navigate={navigate}
                    versionState={status?.versionState}
                    versionMessage={status?.versionMessage ?? null}
                    onChatStarted={(id) => navigate(chatHash(id))}
                  />
                )}
              </RepoScope>
            ) : (
              <StateCard project={current} nav={nav} />
            )}
          </div>
        </Scroll>
      );
      break;
    }
    case 'new':
    case 'chat': {
      if (route.kind === 'chat' && !current) {
        content = null; // The chat's project is being looked up.
        break;
      }
      if (!current && inDesktop) {
        // The app's #/new: no project, so the chip says No folder and sending starts a chat without one.
        content = (
          <NoFolderNewChat
            projects={projects}
            onPickProject={(id) => {
              rememberRepo(id);
              navigate(newHash(id));
            }}
            onOpenFolder={pickFolder}
            onStarted={(chatId) => navigate(chatHash(chatId))}
          />
        );
        break;
      }
      if (!current) {
        content = (
          <Scroll>
            <p className="p-4 text-sm text-muted-foreground">
              No project is set up for chats yet. Open Setup to set one up, or All projects to see
              them.
            </p>
          </Scroll>
        );
        break;
      }
      if (current.state !== 'ok') {
        content = (
          <Scroll>
            <StateCard project={current} nav={nav} />
          </Scroll>
        );
        break;
      }
      content = (
        <RepoScope key={current.id} nav={nav} withBanners hideVersion={current.mode === 'scratch'}>
          {(status, chatsQuery) => (
            <ChatPage
              versionState={status?.versionState}
              versionMessage={status?.versionMessage ?? null}
              chats={chatsQuery}
              selectedId={route.kind === 'chat' ? route.chatId : null}
              onSelect={(id) =>
                id
                  ? navigate(chatHash(id))
                  : current.mode === 'scratch'
                    ? inDesktop
                      ? navigate(NEW_HASH) // the new-chat screen with No folder
                      : void newFolderless()
                    : navigate(newHash(current.id))
              }
              onBack={() => navigate(CHATS_HASH)}
              project={shown}
              onOpenProject={(id) => navigate(settingsTargetFor(id))}
              composerTop={
                route.kind === 'new' && inDesktop ? (
                  <FolderChip
                    projects={projects}
                    value={current.id}
                    onOpenFolder={pickFolder}
                    onChange={(id) => {
                      if (id) rememberRepo(id);
                      navigate(newHash(id));
                    }}
                  />
                ) : undefined
              }
              newChatTop={
                route.kind === 'new' && !inDesktop ? (
                  <ProjectPicker
                    projects={projects}
                    value={current.id}
                    onlyOk
                    onOpenFolder={pickFolder}
                    onChange={(id) => {
                      rememberRepo(id);
                      navigate(newHash(id));
                    }}
                  />
                ) : undefined
              }
            />
          )}
        </RepoScope>
      );
      break;
    }
    default:
      content = null;
  }

  // The desktop app's overlays: the Claude sign-in sheet (any 412 `claude-*`) and the "initialize git" dialog.
  const overlays = inDesktop ? (
    <>
      <ClaudeSheet />
      <GitInitDialog
        dir={gitInitDir}
        blocked={gitInitBlocked}
        onInitialized={(dir) => {
          setGitInitDir(null);
          // In the first-run flow the address stays: the flow finishes through the app once the folder is open.
          return openDir(dir, { navigate: route.kind !== 'onboarding' });
        }}
        onOpened={(repoId) => gitInitOpened.current?.(repoId)}
        onChooseAnother={() => {
          setGitInitDir(null);
          void pickFolderWith({ navigate: route.kind !== 'onboarding' }).then(
            (r) => r && gitInitOpened.current?.(r.repoId),
          );
        }}
        onCancel={() => setGitInitDir(null)}
      />
    </>
  ) : null;
  // The first-run flow is the whole window. After it, the same "Get ready" step returns alone when Claude Code (missing or too old)
  // or git is gone; it leaves as soon as the check is ok. A signed-out Claude is not blocking: the sheet handles it at the chat.
  const claudeState = accounts.data?.claude.state;
  const blocked =
    desk?.onboarded === true &&
    accounts.data !== undefined &&
    (claudeState === 'missing' ||
      claudeState === 'too-old' ||
      accounts.data.git.state === 'missing');
  if (inDesktop && (route.kind === 'onboarding' || blocked)) {
    return (
      <>
        <OnboardingPage
          blocked={route.kind !== 'onboarding'}
          onOpenFolder={() => pickFolderWith({ navigate: false })}
          gitInitOpened={gitInitOpened}
        />
        {overlays}
      </>
    );
  }

  if (isMobile) {
    const tab: MobileTab | null =
      route.kind === 'all'
        ? 'all'
        : route.kind === 'chats' || route.kind === 'chat'
          ? 'chats'
          : route.kind === 'new'
            ? 'new'
            : route.kind === 'setup'
              ? 'setup'
              : route.kind === 'usage' ||
                  route.kind === 'usage-task' ||
                  route.kind === 'usage-session'
                ? 'usage'
                : route.kind === 'review' || route.kind === 'review-list'
                  ? 'review'
                  : null;
    return (
      <>
        <MobileShell
          tab={tab}
          waitingTotal={waitingTotal}
          onSelect={(t) =>
            navigate(
              t === 'all'
                ? ALL_HASH
                : t === 'chats'
                  ? CHATS_HASH
                  : t === 'new'
                    ? newTarget()
                    : t === 'setup'
                      ? setupTarget()
                      : t === 'review'
                        ? REVIEW_HASH
                        : USAGE_HASH,
            )
          }
        >
          {content}
        </MobileShell>
        {overlays}
      </>
    );
  }

  const ownHeading = route.kind === 'usage' || route.kind === 'all' || route.kind === 'review-list';
  return (
    <SidebarProvider className="h-svh" open={sidebar.open} onOpenChange={sidebar.setOpen}>
      <AppSidebar
        onOpenFolder={pickFolder}
        active={sidebarActive}
        chats={chats}
        projects={projects}
        selectedChatId={selectedChatId}
        waitingTotal={waitingTotal}
        {...sidebarFolderless}
        onNavigate={(t) =>
          navigate(
            typeof t === 'object'
              ? chatHash(t.chat)
              : t === 'new'
                ? newTarget()
                : t === 'all'
                  ? ALL_HASH
                  : t === 'setup'
                    ? setupTarget()
                    : t === 'settings'
                      ? SETTINGS_HASH
                      : t === 'review'
                        ? REVIEW_HASH
                        : USAGE_HASH,
          )
        }
      />
      <SidebarInset
        id={MAIN_ID}
        tabIndex={-1}
        className="h-svh min-w-0 overflow-hidden outline-none"
      >
        <UpdateBanner />
        {/* A chat has its own slim top bar (title, ticket, step, branch, and the sidebar toggle at its right end). */}
        {!(route.kind === 'chat' && current?.state === 'ok') && (
          <header className="desktop-drag flex h-12 shrink-0 items-center gap-2 border-b px-3">
            <SidebarTrigger />
            {/* Usage, All projects and Live review show their own page heading: the title stays for screen readers only. */}
            {!ownHeading && <Separator orientation="vertical" className="h-4" />}
            <h1 className={cn('text-sm font-semibold', ownHeading && 'sr-only')}>
              {route.kind === 'setup' ? SETUP_TITLES[route.sub.page] : TITLES[route.kind]}
            </h1>
          </header>
        )}
        {content}
      </SidebarInset>
      {overlays}
    </SidebarProvider>
  );
}

/** A page that scrolls inside the shell. */
function Scroll({ children }: { children: ReactNode }) {
  return <div className="min-h-0 flex-1 overflow-y-auto">{children}</div>;
}

/** The phone's layout: the view above, the tab bar below, both above the on-screen keyboard (see useVisualViewport). */
function MobileShell({
  tab,
  waitingTotal,
  onSelect,
  children,
}: {
  tab: MobileTab | null;
  waitingTotal: number;
  onSelect: (tab: MobileTab) => void;
  children: ReactNode;
}) {
  const viewport = useVisualViewport();
  return (
    <div
      className="fixed inset-x-0 flex flex-col bg-background pt-[env(safe-area-inset-top)]"
      style={
        viewport.height === null
          ? { top: 0, bottom: 0 }
          : { top: viewport.offsetTop, height: viewport.height }
      }
    >
      {/* The Mac app zoomed in far enough gets this layout too: a strip to drag, with room for the window's buttons. */}
      {desktop() && <div className="desktop-drag h-12 shrink-0 border-b" aria-hidden />}
      <main id={MAIN_ID} tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none">
        {children}
      </main>
      <MobileTabBar
        active={tab}
        waitingTotal={waitingTotal}
        hidden={viewport.keyboardOpen}
        onSelect={onSelect}
      />
    </div>
  );
}

/**
 * One served project's data: its status, banners and chat list. Keyed by the project, so a switch starts clean. The
 * banners sit above the page.
 */
function RepoScope({
  nav,
  withBanners,
  hideVersion = false,
  children,
}: {
  nav: Nav;
  withBanners?: boolean;
  /** No version, upgrade or reinstall banners (a chat without a folder has no repo setup to check). */
  hideVersion?: boolean;
  children: (
    status: Awaited<ReturnType<typeof api.status>> | undefined,
    chats: ReturnType<typeof useRepoChats>,
  ) => ReactNode;
}) {
  const status = useQuery({ queryKey: queryKeys.status, queryFn: api.status });
  const banners = useBanners(status.data, hideVersion);
  const chats = useRepoChats();
  return (
    <>
      {withBanners && (
        <Banners
          banners={banners.visible}
          isDestructive={banners.isDestructive}
          onDismiss={banners.dismiss}
        />
      )}
      {children(status.data, chats)}
    </>
  );
}

/** The project on screen's own chat list (history, status), which the chat page reads beside the flat list. */
function useRepoChats() {
  return useQuery({ queryKey: queryKeys.chats, queryFn: api.chats });
}

/** A project that isn't served (needs reinstall, newer Shipline, folder gone): why, and what to do. */
function StateCard({ project, nav }: { project: Project; nav: Nav }) {
  const queryClient = useQueryClient();
  const remove = useMutation({
    mutationFn: () => api.removeProject(project.id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.projects });
      void queryClient.invalidateQueries({ queryKey: queryKeys.overview });
      void queryClient.invalidateQueries({ queryKey: queryKeys.allChats });
      void queryClient.invalidateQueries({ queryKey: queryKeys.health });
      nav.removed(project.id);
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Couldn't remove this project"),
  });
  return (
    <div className="mx-auto max-w-xl">
      <HealthCard
        health={{
          repoId: project.id,
          name: project.name,
          root: project.root,
          state: project.state,
          version: project.version,
          uiVersion: '',
          upgradeAvailable: false,
          message: project.message,
        }}
        onRemove={() => remove.mutate()}
      />
    </div>
  );
}
