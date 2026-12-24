// Types for the UI server API (see "API surface" in .claude/plans/shipline-local-ui.md).
// Keep in step with the table there; the server is implemented against the same table.

// --- Errors ---

export interface ApiErrorEnvelope {
  error: { code: string; message: string; details?: unknown };
}

// --- Status ---

/** 'pre-1.0': set up with a Shipline before 1.0 (uninstall, then init); the others compare interfaces. */
export type VersionState = 'same' | 'repo-older' | 'repo-newer' | 'pre-1.0';

/** Shape of `readRepoVersion` in packages/cli/src/interface.mjs. */
export interface VersionInfo {
  package?: string | null;
  interface: number;
  legacy?: boolean;
}

export interface Status {
  /** 'install' while no repo is installed (only `root`, `state` and `uiVersion` are then present). */
  mode?: 'repo' | 'install';
  /** Install mode only. */
  state?: InstallState;
  uiVersion: string | VersionInfo;
  repoVersion: VersionInfo;
  versionState: VersionState;
  root: string;
  /** The task store for this repo, outside the repo (under ~/.shipline). */
  storeDir: string;
  /** For a pre-1.0 repo, the guidance `upgrade` also gives (uninstall, then init); null otherwise. */
  versionMessage: string | null;
}

// --- Projects (one server, every repo on the machine) ---

/**
 * What the server does with a project: `ok` is served; `pre-1.0` and `repo-newer` are listed with a card and answer
 * 409; `missing` is a folder or `.shipline/config.yml` that is gone; `install` is a folder without Shipline ("Not set up").
 */
export type ProjectState = 'ok' | 'pre-1.0' | 'repo-newer' | 'missing' | 'install';

/** How a project is set up: Shipline committed in the repo, or the desktop app's one setup on this machine (nothing in the repo). */
export type ProjectMode = 'repo' | 'machine' | 'scratch';

/** One entry of GET /api/projects (also the SSE `projects` event's data). */
export interface Project {
  id: string;
  /**
   * 'machine': opened in the desktop app without installing. 'scratch': a chat without a folder, built by the app from its
   * entry (never in the server's project list). Absent from older servers (a repo).
   */
  mode?: ProjectMode;
  root: string;
  /** The folder as a card shows it: `~/…` under the home folder (the server knows the home folder, the page doesn't). */
  displayRoot?: string;
  /** The folder name. */
  name: string;
  /** The git common dir: worktrees of one repo share it. null outside git. */
  group: string | null;
  /** The main worktree's folder name. */
  groupName: string | null;
  branch: string | null;
  state: ProjectState;
  version: { package: string | null; interface: number } | null;
  /** True once the server has opened this repo (a chat could be running). */
  loaded: boolean;
  /** Chats waiting for you: an unanswered prompt, question or confirmation, or an error you haven't looked at. */
  waiting: number;
  chatRunning: boolean;
  /** The card text for a state other than `ok`. */
  message: string | null;
  /** A hint for a project that is served, e.g. a worktree whose hooks are older than the shared task store. */
  note?: string | null;
  /** The main project's id when this project is the git worktree of a parallel chat (hidden from pickers and cards). */
  worktreeOf?: string | null;
  /** CLI-only, no longer set: 4.0.0's desktop app marked repos with Shipline committed this way. Every app repo uses the machine setup now. */
  managedByCli?: boolean;
  /** The desktop app only: the Shipline committed in this repo is older than 4.1.0, so its hooks still run next to the app's. */
  committedOlder?: boolean;
}

export type WaitingReason = 'permission' | 'question' | 'error' | 'pr';

export type HealthDot = 'green' | 'amber' | 'red';

/** One entry of the flat chat list (GET /api/chats, and the SSE `chats` event): every chat of every project. */
export interface ChatListItem {
  id: string;
  repoId: string;
  title: string;
  updatedAt: string | null;
  /** The task the chat is bound to: its type, the current step id and every step (none for a task from Shipline 2.x). */
  task: {
    type: string | null;
    step: string | null;
    steps: { id: string; name: string; status: StepStatus }[];
  } | null;
  waiting: WaitingReason | null;
  /** Claude is working a turn in this chat now (the sidebar's accent dot). */
  busy?: boolean;
  /** Ended (recorded as ended, or active with nothing running it): the sidebar's muted hollow dot. */
  ended?: boolean;
  /** The project the chat counts toward: `repoId` for a chat in the checkout, the main project for a worktree chat. */
  mainRepoId?: string;
  /** A chat that runs in its own git worktree: the folder and its branch. */
  worktree?: { path: string; branch: string | null };
  /** The chat's worktree was removed: it is listed as ended and can't be resumed. */
  worktreeRemoved?: boolean;
}

/** GET /api/chats/new-info: what the new-chat screen says about worktrees. */
export interface NewChatInfo {
  /** Chats running in this project (the checkout and its worktrees). */
  activeChats: number;
  /** No chat runs here, but the checkout has uncommitted changes (another task's work in progress). */
  checkoutDirty: boolean;
  /** A chat is active in this checkout, or it has uncommitted changes, so the next one gets its own worktree. */
  worktreeWillBeCreated: boolean;
  /** Why a worktree can't be made: no Shipline on the base branch, a bare repo, or no git. */
  blocked?: 'no-shipline' | 'bare' | 'no-git' | null;
  /** The ref a worktree would start from (origin/main). */
  base: string;
  /** Names of the untracked .env files that would be copied. */
  copies: string[];
}

/** One row of GET /api/worktrees (Setup > Maintenance). */
export interface WorktreeRow {
  repoId: string;
  mainRepoId: string | null;
  path: string;
  branch: string | null;
  chatId: string | null;
  chatStatus: 'active' | 'ended';
  diskBytes: number;
  safe: boolean;
  reason?: string;
}

/** The stop and remove answers: whether the worktree went, and why not (or what was kept). */
export interface WorktreeResult {
  removed: boolean;
  reason?: string;
}

/** GET /api/overview: the All projects view. Every item carries the repo it belongs to. */
export interface Overview {
  needsYou: {
    repoId: string;
    repoName: string;
    chatId: string;
    title: string;
    reason: WaitingReason;
    /** The unfinished task the chat is on (the main project's id); null without one. Missing from an older server. */
    task?: { repoId: string; slug: string; stepName: string } | null;
  }[];
  /** One card per project: the Project fields plus its health dot. */
  projects: (Project & {
    uiVersion: string;
    upgradeAvailable: boolean;
    dot: HealthDot;
    /** Unfinished tasks. */
    unfinished: number;
  })[];
  tasks: {
    repoId: string;
    repoName: string;
    dir: string;
    slug: string;
    title: string;
    type: string | null;
    branch: string | null;
    /** The ticket key; missing from an older server. */
    ticket?: string | null;
    /** The most recently active chat bound to the task; missing from an older server. */
    chatId?: string | null;
    steps: { id: string; name: string; status: StepStatus; custom?: boolean }[];
  }[];
  /** Projects whose health dot isn't green. */
  attention: number;
}

/** GET /api/health: the machine, and one row per project. */
export interface HealthData {
  machine: {
    uiVersion: string;
    cliVersion: string;
    claude: {
      path: string | null;
      installed: boolean;
      version: string | null;
      signedIn: boolean;
      meetsMinVersion: boolean;
      minVersion: string;
      error?: string;
    };
    /** The installed GitHub CLI's version, or null when `gh` is missing. */
    gh: string | null;
    node: string;
    port: number;
    phone: {
      enabled: boolean;
      url: string | null;
      tailscale: { state: string; message: string };
    } | null;
    logTail: string[];
  };
  projects: ProjectHealthRow[];
}

export interface ProjectHealthRow {
  id: string;
  state: ProjectState;
  configError: string | null;
  lock: { pid: number | null; port: number | null } | null;
  warnings: number;
  message: string | null;
  version: { package: string | null; interface: number } | null;
  upgradeAvailable: boolean;
  dot: HealthDot;
}

// --- Diff ---

export interface DiffLine {
  type: 'add' | 'del' | 'ctx';
  text: string;
  oldNo: number | null;
  newNo: number | null;
  /** Set on removed lines whose trimmed text starts with `#` (textDiff, item 25). */
  comment?: boolean;
}

export interface DiffHunk {
  header: string;
  lines: DiffLine[];
}

// --- Setup ---

export type SetupKind = 'config';

export interface ConfigModel {
  branch_pattern?: string | null;
  /** Session start lists tasks idle longer than this many days as a count only (default 14). */
  stale_task_days?: number | null;
  /** Optional Jira project key (PROJ): the New chat ticket list shows only that project. */
  jira_project?: string | null;
  /** Folder in the repo for a task's plan and wireframes (default `docs/plans`); `false` keeps them in the task folder. */
  plans_dir?: string | false | null;
  commands?: {
    test?: string | null;
    lint?: string | null;
    build?: string | null;
    /** Starts the app from the chat's Preview tab; `stage.mjs check` never runs it. */
    dev?: string | null;
    [key: string]: unknown;
  } | null;
  /** Names of the repo's own `.claude/skills/<name>`; edited in the Agents & skills section. */
  skills?: string[] | null;
  /** Always-on guardrails, rail id to deny | ask | off; edited in the Guardrails section. */
  rails?: { [rail: string]: string | null | undefined } | null;
  /** Extra commands that count as a deploy, a migration or a package install (plain prefixes). */
  rails_commands?: {
    deploy?: string[] | null;
    migrate?: string[] | null;
    install_packages?: string[] | null;
    [key: string]: unknown;
  } | null;
  /** Globs (relative to the repo root) that need a permission prompt to change. */
  protected_paths?: string[] | null;
  /** `stage.mjs check`'s scope check: test, lint and CI files edited and files outside the plan. */
  scope_check?: {
    enabled?: boolean | null;
    sensitive_extra?: string[] | null;
    [key: string]: unknown;
  } | null;
  /** The customizable flow: PR follow-up and the two reviews, agents and skills per step, custom steps (Settings > Workflow > Steps). */
  steps?: StepsModel | null;
  [key: string]: unknown;
}

/** run: always done; ask: Claude asks the developer when the task reaches it; off: not in new tasks. */
export type StepMode = 'run' | 'ask' | 'off';

/** A model choice of Settings > Workflow > Steps: a family, or `chat` (the family the chat runs on). */
export type ModelChoice = 'opus' | 'sonnet' | 'haiku' | 'chat';

/** The uses of an agent that have a model of their own (`steps.models` in config.yml). QA has three: writing, matching and running cases. */
export type ModelKey =
  | 'plan'
  | 'research'
  | 'debug'
  | 'wireframes'
  | 'plan_review'
  | 'qa_write'
  | 'qa_match'
  | 'build'
  | 'docs'
  | 'qa_run'
  | 'reviewer'
  | 'security_review';

/** A custom step of `steps.custom` in config.yml: it goes after one of the four built-in steps before Commit & PR. */
export interface CustomStep {
  /** Made once, when the step is first saved; never changed. A temporary id while unsaved. */
  id: string;
  name: string;
  after: 'understand' | 'plan' | 'build' | 'verify';
  mode: StepMode;
  agent?: string | null;
  /** Only with an agent; a missing one leaves it to the agent's own file. */
  model?: ModelChoice | null;
}

/** config.yml's `steps:`. */
export interface StepsModel {
  plan_review?: StepMode | null;
  security_review?: StepMode | null;
  followup?: StepMode | null;
  /**
   * Role (plan, build, qa, reviewer, plan_review, security_review, research, debug, docs, wireframes) to agent: `shipline:<name>` is
   * Shipline's, a bare name is the developer's own. `chat` (Plan and Build only): Claude does it in the chat.
   */
  agents?: { [role: string]: string | null | undefined } | null;
  /** Model key to model; a key left out uses Shipline's default (or, for your own agent, the model in its file). */
  models?: { [key: string]: ModelChoice | null | undefined } | null;
  /**
   * Worker to the names of the skills it uses: `understand`, `plan` (Claude's interview), `planner`, `build`, `qa`, `reviewer`,
   * `plan_review`, `security_review`, `debug`, `docs`, `wireframes`, `pr`, `followup` or a custom step's id. The unreleased key `verify` is
   * read by the server and never written here.
   */
  skills?: { [step: string]: string[] | null | undefined } | null;
  custom?: CustomStep[] | null;
  [key: string]: unknown;
}

export type SetupModel = ConfigModel;

export interface SetupFileOk<M = SetupModel> {
  kind: SetupKind;
  model?: M;
  raw: string;
  hash: string;
  parseError?: undefined;
}

export interface SetupFileBroken {
  kind: SetupKind;
  raw: string;
  parseError: string;
  model?: undefined;
  hash?: undefined;
}

export type SetupFile<M = SetupModel> = SetupFileOk<M> | SetupFileBroken;

/** One of Shipline's own agents. `excluded` + `installed` means the team's own file is kept instead. */
export interface ShiplineAgent {
  name: string;
  installed: boolean;
  excluded: boolean;
  /** SHA-256 of the installed `.claude/agents/<name>.md`, or null when the file is absent. */
  hash: string | null;
}

export interface SetupAgents {
  shipline: ShiplineAgent[];
  /** Names of the repo's own agents. */
  repo: string[];
}

export interface SetupSkills {
  repo: string[];
  selected: string[];
}

/** GET /api/setup/allowed (and the answer of DELETE): the "Always allow in this repo" rules. */
export interface AllowedRules {
  rules: string[];
  /** The file they live in, relative to the repo. */
  file: string;
}

/** GET /api/machine/agents: Shipline's agents and skills (the app's plugin) with a one-line description each. */
export interface MachineAgents {
  /** Shipline's own agents; `canRead`: it has the Read tool (an agent without it is not given skill files). */
  agents: { name: string; description: string; tools?: string[] | null; canRead?: boolean }[];
  /** The model Shipline's own agent of each use runs on when Steps picks none (`opus`, `sonnet` or `haiku`). */
  modelDefaults: Record<ModelKey, Exclude<ModelChoice, 'chat'>>;
  skills: { name: string; description: string }[];
  /** The developer's own, from `~/.claude/agents` and `~/.claude/skills`. */
  personal: { agents: AgentOrSkill[]; skills: AgentOrSkill[] };
  /** Each registered project's own `.claude/agents` and `.claude/skills` (Shipline's own left out). */
  projects: { id: string; name: string; agents: AgentOrSkill[]; skills: AgentOrSkill[] }[];
  /** False outside the desktop app (no Trash): Delete is hidden. */
  canDelete?: boolean;
}

export interface AgentOrSkill {
  name: string;
  description: string;
  /** An agent's tool names (null: no `tools:` line, so all tools). */
  tools?: string[] | null;
  /** An agent: it has the Read tool, so it can open skill files. */
  canRead?: boolean;
  /** The file, or the folder it is in, is a link. */
  link?: boolean;
}

/** The kind of an item of the library (`library.mjs`). */
export type LibraryKind = 'agent' | 'skill';
/** The groups of the agent form: read = Read, Glob, Grep; edit = Edit, Write; run = Bash; web = WebSearch, WebFetch. */
export type ToolGroup = 'read' | 'edit' | 'run' | 'web';

/** GET /api/machine/library/item (`scope: shipline` reads Shipline's own agent, for Duplicate). */
export interface LibraryItem {
  kind: LibraryKind;
  description: string;
  text: string;
  /** An agent: `editable` false means the tools are set in the file (shown as `text`, left alone). */
  tools: { editable: boolean; groups: ToolGroup[]; text: string | null } | null;
  /** An agent: `editable` false means the model is set in the file (shown as `text`, left alone). */
  model: {
    editable: boolean;
    value: 'opus' | 'sonnet' | 'haiku' | null;
    text: string | null;
  } | null;
  file: string | null;
  realFile: string | null;
  link: boolean;
  itemLink: boolean;
  folderLink: boolean;
  hash: string;
}

/** POST /api/machine/library/draft; `errors` are per field (the draft is shown anyway). */
export interface LibraryDraft {
  name: string;
  description: string;
  text: string;
  errors?: { name?: string; description?: string; text?: string };
}

/** PUT /api/machine/library/item (`baseHash: null` creates). `tools` and `model` are left out when the file sets them. */
export interface LibrarySaveBody {
  kind: LibraryKind;
  scope: string;
  name: string;
  description: string;
  text: string;
  tools?: ToolGroup[];
  model?: 'opus' | 'sonnet' | 'haiku' | null;
  baseHash: string | null;
}

/** DELETE /api/machine/library/item with `dryRun: true`: what a delete would do. */
export interface LibraryDeletePlan {
  removedFrom: string[];
  blocked: string[];
  link: boolean;
  itemLink: boolean;
  movesOriginal: boolean;
  realFile: string | null;
}

export interface SetupData {
  /** 'machine': this project uses the global machine setup (its config is shared, its agents read-only). */
  mode?: ProjectMode;
  config: SetupFile<ConfigModel>;
  agents: SetupAgents;
  skills: SetupSkills;
  /** SHA-256 of the raw `.shipline/bin/VERSION` text. */
  versionHash: string;
  /** Whether the repo looks like it has a UI. */
  uiDetected: boolean;
}

/** POST /api/setup/agents. `baseHashes` is keyed by `.claude/agents/<name>.md`; null = must not exist. */
export interface AgentsChange {
  add?: string[];
  remove?: string[];
  baseVersionHash: string;
  baseHashes: Record<string, string | null>;
}

export interface AgentsPreviewResponse {
  files: PreviewFile[];
  version: { before: unknown; after: unknown };
}

export interface SaveEntry {
  kind: SetupKind;
  model: SetupModel;
  /** SHA-256 of the file when loaded. */
  baseHash: string | null;
}

export interface SaveRequest {
  files: SaveEntry[];
}

/** Warnings carry `severity: 'warning'` (see setup-schema.mjs); everything else is an error. */
export interface ValidationIssue {
  path: string;
  message: string;
  severity?: 'warning';
}

export interface PreviewFile {
  kind: SetupKind | 'agent';
  id?: string;
  /** Null for a removed agent file. */
  text: string | null;
  diff: DiffHunk[];
  removedComments: string[];
  errors: ValidationIssue[];
}

export interface PreviewResponse {
  files: PreviewFile[];
}

export interface SaveResponse {
  written: { kind: SetupKind; hash: string }[];
}

// --- Tasks ---

/** One of the nine steps of the standard path: where a task is. */
export type StepStatus = 'pending' | 'current' | 'done' | 'skipped';

export interface TaskStep {
  /** One of the six built-in ids, or a custom step's id. */
  id: string;
  /** The name the task was started with (a custom step's own name). */
  name: string;
  status: StepStatus;
  /** A step the team added. */
  custom?: boolean;
  /** Present for a step set to ask. */
  mode?: 'ask';
  /** The agent a custom step uses (a bare name is the developer's own, `shipline:<name>` is Shipline's). */
  agent?: string;
  /** The model picked for a custom step's agent, when one was. */
  model?: ModelChoice;
  /** The skills picked for the step. */
  skills?: string[];
  /**
   * A built-in step's workers that have skills, in the step's order: `worker` is the settings key, `name` the worker's name ("Claude"
   * for the chat, else the agent's label or its own name).
   */
  workers?: { worker: string; name: string; skills: string[] }[];
  /** The skip reason, for a skipped step. */
  reason?: string;
  /** The document the step leaves in the task folder (brief.md, plan.md, verification.md), or null. */
  document?: string | null;
}

/** The developer's recorded answer to one of the two fixed questions (plan approval, commit). */
export interface TaskAnswer {
  /** The option chosen: "Approve" or "Not yet" for the plan, "Yes, commit and raise the PR" or "Not yet" for the commit. */
  answer: string;
  at: string | null;
}

export interface TaskAnswers {
  plan?: TaskAnswer;
  commit?: TaskAnswer;
  /** The PR follow-up's push mode, asked once before the first fix: `answer` is "auto" (push as you go) or "ask". */
  push_mode?: TaskAnswer;
  /** "Push these fixes and reply to the comments?": "Yes, push and reply" or "Not yet". */
  push?: TaskAnswer;
}

export interface TaskFile {
  name: string;
  size: number;
  mtime: number | string;
  /** Repo-relative path, for a plan or wireframes kept in the repo (`name` is then `plan.md` or `wireframes.html`). */
  repoPath?: string;
}

/** One command of the latest `stage.mjs check` run. `exit` is null when the command didn't start. */
export interface TaskCheckResult {
  name: string;
  command: string;
  exit: number | null;
  duration_ms: number;
  /** The last lines of the output (at most 40 lines or 4 KB). */
  tail: string;
}

/** The latest check run recorded in the task, or null before the first run. */
export interface TaskChecks {
  ran_at: string | null;
  /** True when the code changed since the run. */
  stale: boolean;
  results: TaskCheckResult[];
  /** What the change touches (recorded by `stage.mjs check` when scope_check is on). */
  scope?: {
    changed: string[] | null;
    sensitive: string[];
    /** Null when unknown (the plan lists no files). */
    outside_plan: string[] | null;
  } | null;
}

/** `running`: the case QA is on now (only while the run is alive; it counts as not run). */
export type TestCaseStatus = 'passed' | 'failed' | 'not-run' | 'running';

/** This run's own progress (`lastRun` of test-cases.json): `interrupted` is a run that was killed before it ended. */
export interface TestRun {
  state: 'running' | 'finished' | 'interrupted';
  total: number;
  done: number;
  /** The id of the case QA is on, or null. */
  current: string | null;
  passed: number;
  failed: number;
  notRun: number;
}

/** GET .../chats/:id/qa-live/:task: the run, and what the runner last wrote for the live view (null: nothing yet). */
export interface QaLiveState {
  run: TestRun | null;
  live: {
    /** `starting`: the QA copy of the app is starting. */
    phase: 'starting' | 'case';
    caseId: string | null;
    title: string | null;
    type: string | null;
    stepIndex: number;
    steps: { text: string; ok: boolean | null }[];
    command: string | null;
    output: string;
    /** Grows with each picture; 0: none yet. */
    frame: number;
  } | null;
}

/** One piece of evidence of a test case, recorded by the QA runner. A screenshot's `path` is absolute, inside the task folder. */
export type TestCaseEvidence =
  | { kind: 'screenshot'; path: string; caption: string; missing: boolean }
  | { kind: 'output'; command: string; exit: number | null; output: string }
  | { kind: 'step'; text: string; ok: boolean; error?: string };

export interface TestCase {
  id: string;
  title: string;
  /** The acceptance criterion or edge case it covers, as written. */
  criterion: string;
  type: 'ui' | 'api' | 'cli' | 'unit';
  expected: string;
  status: TestCaseStatus;
  /** Why it failed or didn't run. */
  reason: string;
  /** The steps in words. */
  steps: string[];
  evidence: TestCaseEvidence[];
}

/** The task's test-cases.json (QA's cases and the runner's results), `{ error }` when it can't be read, null when there is none. */
export type TaskTestCases =
  | {
      rounds: number;
      note: string;
      counts: { passed: number; failed: number; notRun: number };
      /** The run in progress or the last one; null (or absent in an older workflow) when there is none. */
      run?: TestRun | null;
      adjusted: { id: string; field: string; from: string; to: string }[];
      cases: TestCase[];
    }
  | { error: string };

export interface Task {
  /** Task folder: the absolute path of its store folder. Treat it as an opaque id. */
  dir: string;
  slug: string;
  title: string;
  /** The ticket key (PROJ-12) the task was started from, or null. */
  key?: string | null;
  /** feat, fix, chore, docs or refactor; null for a task from Shipline 2.x. */
  type: string | null;
  branch: string;
  /** The task's own steps in order (the six built-in ones plus custom ones); empty for a task from Shipline 2.x. */
  steps: TaskStep[];
  /** The plan and security reviews the task started with; null for a task started before they existed. */
  passes?: {
    plan_review?: { mode: StepMode; agent?: string };
    security_review?: { mode: StepMode; agent?: string };
  } | null;
  /** The model each use of an agent runs on in this task (null: the agent's own file decides); null for a task from Shipline 2.x. */
  models?: Record<ModelKey, ModelChoice | null> | null;
  answers: TaskAnswers;
  files: TaskFile[];
  checks: TaskChecks | null;
  testCases?: TaskTestCases | null;
  /** Set when the task was abandoned (`stage.mjs abandon`) or closed by the 3.0 upgrade; `resume` clears the former. */
  abandoned?: { at: string | null; reason: string } | null;
  /** A task from Shipline 2.x (a workflow task): its old stage list, read-only. */
  legacy?: { workflow: string | null; stages: { id: string; status: string; reason?: string }[] };
  /** From the task's owner.json; `active` means seen in the last 10 minutes. */
  owner?: { session: string; last_seen: string; active: boolean } | null;
  /** Lines added and removed from the task's base commit to the working tree (commits included); null when unknown. */
  diffStat?: DiffStat | null;
  /** The PR `stage.mjs pr-feedback` found for the task, and when it last looked; null before the first run. */
  followup?: { pr: { number: number; url: string } | null; lastChecked: string | null } | null;
}

/** Lines added and removed. */
export interface DiffStat {
  additions: number;
  deletions: number;
}

export type ChangeStatus = 'added' | 'modified' | 'deleted' | 'renamed';

export interface Change {
  path: string;
  oldPath?: string;
  /** Untracked files count as `added`. */
  status: ChangeStatus;
  /** Line counts; null for binary files. */
  additions: number | null;
  deletions: number | null;
}

/** Everything since the branch left its base, committed and uncommitted together; the Changes view's "All changes". */
export interface BranchChanges {
  /** The branch it is compared with (the open pull request's base, else the default branch). */
  base: string;
  changes: Change[];
  diffStat: DiffStat;
}

export interface TasksData {
  tasks: Task[];
  /** The uncommitted changes. */
  changes: Change[];
  /** The whole branch against its base; null on the base branch, a detached HEAD, a repo with no commits or no merge-base. */
  branchChanges?: BranchChanges | null;
  /** The repo's checked-out branch (null on a detached HEAD). */
  branch?: string | null;
  /** The uncommitted totals against HEAD. */
  diffStat?: DiffStat | null;
  configError?: string;
}

// --- Jira tickets and the pull request (the top bar and the New chat picker) ---

export type TicketStatusCategory = 'todo' | 'in-progress' | 'done';

export interface Ticket {
  key: string;
  title: string;
  status: string;
  statusCategory: TicketStatusCategory | null;
  priority: string | null;
  updated: string | null;
  url: string | null;
}

/** GET /api/repos/<id>/tickets (also the SSE `tickets` event's data, with `repoId`). */
export interface TicketsData {
  status: 'connected' | 'needs-auth' | 'missing' | 'failed' | 'unknown';
  /** The `jira_project` filter from config.yml, or null (all projects). */
  project: string | null;
  /** The Jira site URL, when the fetch reported one. */
  site: string | null;
  fetchedAt: string | null;
  refreshing: boolean;
  error: string | null;
  tickets: Ticket[];
}

/** GET /api/repos/<id>/pr: the pull request of the current branch, or null. */
export interface PullRequest {
  number: number;
  url: string;
  state: string;
}

/**
 * GET /api/repos/<id>/chats/<chatId>/pr: the PR follow-up state of the chat's task (also the SSE `pr` event, with `chatId`).
 * Null when the task isn't at the follow-up step or has no PR; `{ paused }` alone while `gh` can't be read.
 */
export interface PrFollowup {
  number?: number;
  url?: string;
  /** open, merged or closed. */
  state?: 'open' | 'merged' | 'closed';
  base?: string;
  /** Unresolved review threads. */
  unresolved?: number;
  /** Failing checks. */
  failing?: number;
  /** Checks still running. */
  pending?: number;
  conflicting?: boolean;
  /** New since `stage.mjs pr-feedback` last ran: comments, threads and reviews, failing checks and a conflict together. */
  newCount?: number;
  newComments?: number;
  newChecks?: number;
  newConflict?: boolean;
  /** "3 new comments, 1 failing check, conflicts with main". */
  summary?: string;
  lastChecked?: string | null;
  /** The task was finished because the PR merged (or Finish task was chosen). */
  finished?: boolean;
  /** A closed PR the developer chose to keep open. */
  kept?: boolean;
  /** False when the repo's Shipline templates are too old to finish a task from here. */
  canFinish?: boolean;
  /** "PR checks paused: gh not signed in" while gh can't be read. */
  paused?: string | null;
}

export type FileMode = 'content' | 'diff';

/** What a diff compares with: HEAD (the uncommitted changes) or the branch's merge-base with its base branch. */
export type DiffAgainst = 'head' | 'base';

export type FileResponse =
  | { path: string; content: string }
  | { path: string; hunks: DiffHunk[]; /** Cut at 3000 lines. */ truncated?: boolean }
  | { path: string; binary: true };

// --- SSE events ---

export type BannerKind = 'version' | 'fail-open' | 'lost-task' | 'usage-limit' | 'watch' | 'trust';

/** Every event a repo sends over SSE carries the id of the repo it is about (see "One server" in the CLI docs). */
export interface RepoTagged {
  repoId: string;
}

/** GET /api/app-info and the `app-info` event: whether the server runs inside the desktop app, and the app-wide usage limit. */
export interface AppInfo {
  app: boolean;
  /** ISO time the latest usage limit of any chat resets, or null when none is active. */
  usageLimitUntil: string | null;
}

export interface BannerEvent extends Partial<RepoTagged> {
  id: string;
  kind: BannerKind;
  text: string;
  /** kind 'usage-limit' (id `usage-limit:<chatId>`): the chat it happened in, when it resets (ISO, or null) and when it was hit. */
  chatId?: string;
  resetAt?: string | null;
  at?: string;
  /** Sent with only the id: the banner is gone (e.g. a chat's lost-task banner once it tracks a task). */
  removed?: boolean;
  /** kind 'trust': the repo path Claude Code reported, exactly as it keys it in ~/.claude.json. */
  path?: string;
}

export interface ChatEvent extends Partial<RepoTagged> {
  chatId: string;
  kind:
    | 'event'
    | 'fatal'
    | 'ended'
    | 'task'
    | 'orphans'
    | 'orphans-cleared'
    | 'controls'
    | 'context'
    | 'busy'
    | 'user'
    | 'queue'
    | 'tools_cancelled'
    | 'dev'
    | 'dev-log'
    | 'dev-auto'
    | 'dev-command-needed'
    | 'fresh';
  event?: unknown;
  /** kind 'fresh': the chat that continues this one (open it), or `error` says why it couldn't. */
  newChatId?: string;
  /** The log's epoch and the entries this event created or changed (kinds `event`, `user`, `tools_cancelled`). */
  epoch?: string;
  entries?: ChatEntry[];
  /** kind 'tools_cancelled': the tool calls that never got a result. */
  ids?: string[];
  /** kind 'queue': the queued message after the change (null: none). */
  queue?: QueuedMessage | null;
  /** kind 'event' of a result: the chat's total working time in ms, this turn included. */
  activeMs?: number;
  /** kind 'busy': a turn started or ended, and when the running one started. */
  busy?: boolean;
  busySince?: string | null;
  /** kind 'controls': the chat's current values, the model list, changes waiting for the turn to end, and an error to toast. */
  controls?: PickedControls;
  models?: ModelOption[];
  pending?: PickedControls | null;
  /** kind 'controls': the line about a mode or effort the chat did not start with (null: none). */
  note?: string | null;
  error?: string;
  /** kind 'context': the latest reading. */
  context?: ContextUsage;
  /** kind 'dev': the dev server's state; 'dev-log': the lines printed since the last batch. */
  state?: DevState;
  url?: string | null;
  embeddable?: boolean;
  exitCode?: number | null;
  lines?: string[];
  /** kind 'dev' and 'dev-auto': a server Shipline didn't start (adopted), and one Claude's own attempt started. */
  adopted?: boolean;
  auto?: boolean;
  /** kind 'dev-command-needed': the guessed command, the Bash call that asked, and where "remember" saves it. */
  guess?: string;
  toolUseId?: string;
  saveTarget?: DevSaveTarget;
  /** kind 'orphans': the process group that still has members after Stop. */
  pgid?: number;
  /** kind 'task': the task folder this chat's session got bound to. */
  taskDir?: string;
  reason?: 'parse' | 'exit' | 'resume-failed';
  code?: number | null;
  stderrTail?: string;
  resumeCommand?: string;
}

/**
 * One entry of a chat's server-ordered log (GET /api/chats/<id>, `entries` of a chat event). `pos` is its place in the
 * chat, `ver` the log version it was last created or changed at. A streaming text growth arrives as
 * `{ pos, ver, type: 'text', delta }`.
 */
export type ChatEntry = { pos: number; ver: number } & (
  | { type: 'user'; text: string; images?: string[]; from?: 'composer' | 'queue' }
  | { type: 'image'; ref: string | null; media_type: string }
  | {
      type: 'text';
      text: string;
      streaming?: boolean;
      done?: boolean;
      msgId?: string;
      delta?: string;
    }
  | { type: 'tool_use'; id: string; name: string; input: unknown }
  | {
      type: 'tool_result';
      toolUseId: string;
      text: string;
      isError: boolean;
      outcome?: 'blocked' | 'denied';
    }
  | {
      type: 'notice';
      level: NoticeLevel;
      text: string;
      /** level 'usage-limit': when it resets (ISO), or null. */ resetAt?: string | null;
    }
  | { type: 'compact'; text: string }
  | {
      type: 'result';
      result: {
        costUsd?: number;
        durationMs?: number;
        turns?: number;
        inputTokens?: number;
        outputTokens?: number;
        isError: boolean;
      };
    }
  | { type: 'tools_cancelled'; ids: string[] }
);

export type NoticeLevel = 'blocked' | 'reminder' | 'notice' | 'denied' | 'usage-limit' | 'info';

/** The one message typed ahead while Claude works (`images` is how many it carries, `files` the attached files). */
export interface QueuedMessage {
  id: number;
  text: string;
  images: number;
  files?: UploadedFile[];
}

/** What a file's kind is, judged by the server from its content. */
export type FileKind = 'pdf' | 'notebook' | 'text';

/** POST /api/attachments: a file saved on the server and waiting for the message that carries its id. */
export interface UploadedFile {
  id: string;
  name: string;
  size: number;
  kind: FileKind;
}

/** An image on the wire: base64 with no `data:` prefix. */
export interface ImageData {
  media_type: string;
  data: string;
}

export type EffortLevel = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
/** `manual` is what Claude Code calls `default`. */
export type PermissionModeValue = 'manual' | 'acceptEdits' | 'plan' | 'auto';

/** What is chosen so far; a key is missing when it was never picked (Claude's own settings apply). */
export interface PickedControls {
  model?: string;
  effort?: EffortLevel;
  permissionMode?: PermissionModeValue;
}

/** One model from Claude's `initialize` response (only these fields are kept by the server). */
export interface ModelOption {
  value: string;
  resolvedModel: string | null;
  displayName: string;
  description: string;
  supportsEffort: boolean;
  supportedEffortLevels: EffortLevel[];
  supportsAutoMode: boolean;
}

export interface ContextUsage {
  totalTokens: number;
  maxTokens: number;
  autoCompactThreshold: number;
  isAutoCompactEnabled: boolean;
  percentage: number;
  categories: { name: string; tokens: number }[];
}

/** GET /api/chat/controls. `models` is empty until a chat in this repo has run. */
export interface ChatControls extends PickedControls {
  models: ModelOption[];
  context: ContextUsage | null;
  pending: PickedControls | null;
  /** A line for the composer when the chat did not start as asked (no Auto on this model, an effort it lacks). */
  note?: string | null;
}

export interface SetControlsResponse {
  controls: PickedControls;
  applied: 'now' | 'after-turn' | 'next-start';
}

/** One entry of GET /api/chat/commands. */
export interface ChatCommand {
  name: string;
  description: string;
  source: 'repo' | 'user' | 'builtin';
  kind: 'command' | 'skill';
}

/** SSE `shell` event: one step of a `!` command run. */
export interface ShellEvent extends Partial<RepoTagged> {
  chatId: string;
  runId: string;
  kind: 'start' | 'output' | 'truncated' | 'exit';
  command?: string;
  startedAt?: number | string;
  stream?: 'stdout' | 'stderr';
  data?: string;
  code?: number | null;
  signal?: string | null;
  durationMs?: number;
}

/** The Preview tab's dev server of one chat (GET, POST and DELETE /api/chats/<id>/dev). */
export type DevState = 'none' | 'stopped' | 'starting' | 'running' | 'no-url' | 'crashed';

/** Where a confirmed dev command is remembered: machine.json, this app's override, or the committed config.yml (Setup's save). */
export type DevSaveTarget = 'machine' | 'app' | 'config';

export interface DevServer {
  /** `commands.dev` of the chat's checkout ('' when none is set). */
  command: string;
  /** The app-local dev command (desktop app, committed repos), '' when none. */
  override?: string;
  /** A server that was already running: Shipline shows it but didn't start it and never stops it (no log). */
  adopted?: boolean;
  /** Started because Claude tried to start the dev server. */
  auto?: boolean;
  state: DevState;
  url: string | null;
  /** False when the app sends headers that stop a browser from framing it (no point in the embed). */
  embeddable: boolean;
  exitCode: number | null;
  startedAt: string | null;
  /** The last lines of its output. */
  log: string[];
}

/** What the chat store keeps of a dev server: the state and its log lines (SSE `dev` and `dev-log`, or a fetch). */
export type DevLive = Omit<DevServer, 'command' | 'override'>;

/** Claude tried to start the dev server and no command is set: the card asks (SSE `dev-command-needed`). */
export interface DevCommandNeeded {
  guess: string;
  toolUseId?: string;
  saveTarget: DevSaveTarget;
}

// --- Chat (Phase 2) ---

/** An entry of sessions.json, as returned by GET /api/chats. */
export interface ChatSummary {
  id: string;
  title: string;
  created: number | string;
  last_active: number | string;
  /** When the last turn started or ended (the session-time chip stops here); chats from before 4.1.0 have none. */
  last_turn_at?: number | string;
  /** The chat's current task (the last one it bound to). */
  task_dir: string | null;
  /** Every task folder the chat has worked on, oldest first. */
  task_dirs?: string[];
  status: 'active' | 'ended';
  /** True while a turn is running (lets a reload keep the composer disabled). */
  busy?: boolean;
  /** ISO time the running turn started; null when no turn runs. */
  busySince?: string | null;
  /** The summed duration of the chat's turns in ms (GET /api/chats/<id> only): the header's total working time. */
  activeMs?: number;
  /** The project id of the git worktree this chat runs in (set for worktree chats). */
  worktree_id?: string;
  /** This chat's worktree was removed. */
  worktreeRemoved?: boolean;
  /** Its size after the last turn and when that turn ended (ISO). */
  context?: { tokens: number; at: string };
  /** The chat this one continues in a fresh chat. */
  continued_from?: string;
  /** GET /api/chats/<id> only: the limits of the fresh-chat offer. */
  fresh?: { tokens: number; breakMs: number };
}

export interface ChatsResponse {
  chats: ChatSummary[];
}

/**
 * GET /api/chats/<id>?limit=200: the chat, the last page of its log, and what the page needs around it. `entries` is
 * the last `limit` entries by pos; `has_earlier` says there are older ones (GET .../events?before=<pos>).
 */
export interface ChatDetail {
  chat: ChatSummary;
  epoch: string;
  version: number;
  entries: ChatEntry[];
  has_earlier: boolean;
  queue: QueuedMessage | null;
  /** Claude's session file could not be read: the log starts empty, the chat can still be continued. */
  unavailable?: boolean;
  /** The chat's tasks, oldest first, finished ones included. */
  tasks?: Task[];
}

/** GET .../chats/<id>/anchors: one per message you sent, loaded or not. `id` is the timeline's `data-anchor`. */
export interface ChatAnchor {
  id: string;
  /** The first 3 lines of the message (about 240 characters at most), or "Image". */
  label: string;
  /** ISO time it was sent; null when the transcript has none. */
  at: string | null;
}

export type AgentState = 'running' | 'finished' | 'failed' | 'stopped';

/** One agent of a chat, read from Claude Code's own files (GET .../chats/<id>/agents; the `agents` SSE event carries the list). */
export interface ChatAgent {
  agentId: string;
  /** The Task/Agent tool call that started it: the timeline item it belongs to. */
  toolUseId: string | null;
  type: string;
  description: string;
  background: boolean;
  model: string | null;
  finished: boolean;
  startedAt: string | null;
  lastActivityAt: string | null;
  steps: number;
  /** Its latest tool call. */
  current: { tool: string; summary: string } | null;
  state: AgentState;
}

/** SSE `agents`: a chat's agent list after a change. */
export interface ChatAgentsEvent extends Partial<RepoTagged> {
  chatId: string;
  agents: ChatAgent[];
}

export type BackgroundState = 'running' | 'completed' | 'failed' | 'killed' | 'unknown';

/** One background command of a chat (GET .../chats/<id>/background; the `background` SSE event carries the list). */
export interface BackgroundTask {
  taskId: string;
  toolUseId: string;
  command: string;
  description: string;
  startedAt: string | null;
  outputFile: string | null;
  state: BackgroundState;
  exitCode: number | null;
  endedAt: string | null;
  summary: string | null;
}

/** SSE `background`: a chat's background task list after a change. */
export interface ChatBackgroundEvent extends Partial<RepoTagged> {
  chatId: string;
  tasks: BackgroundTask[];
}

/** GET .../chats/<id>/background/<taskId>/output: the text from `from` to the end (the last 256 KB at most). */
export interface BackgroundOutput {
  text: string;
  size: number;
  from: number;
  /** Earlier output was skipped (the file is longer than what is sent). */
  truncated: boolean;
  /** The output file is gone. */
  missing: boolean;
}

/** One entry of GET /api/files/tree. */
export interface TreeEntry {
  name: string;
  kind: 'dir' | 'file';
  change?: 'M' | 'A' | 'D' | 'R' | '?';
}

export interface FilesTree {
  entries: TreeEntry[];
  /** Entries past the first 2000 that are not listed. */
  more?: number;
}

/** One step of an agent: a tool call with its input and (cut) result, or its own text. */
export type AgentStep =
  | {
      kind: 'tool';
      index: number;
      tool: string;
      input: unknown;
      /** Cut to 20 lines when `truncated`; `lineCount` is the full length. */
      result?: string;
      truncated?: boolean;
      lineCount?: number;
      isError: boolean;
      at?: string;
    }
  | { kind: 'text'; index: number; text: string; at?: string };

/** GET .../chats/<id>/agents/<agentId>: the agent's prompt and a page of its steps. */
export interface AgentSteps {
  prompt: string | null;
  steps: AgentStep[];
  total: number;
  hasEarlier: boolean;
  /** False when the agent has no transcript file ("Steps unavailable"). */
  available: boolean;
}

/** GET .../chats/<id>/events?since=<version>&epoch=<epoch> (410 `gap` when the client has to refetch the page). */
export interface ChatCatchUp {
  entries: ChatEntry[];
  version: number;
  busy: boolean;
  busySince: string | null;
  ended: boolean;
  prompts: PromptEvent[];
  queue: QueuedMessage | null;
}

/** GET .../chats/<id>/events?before=<pos>&limit=200. */
export interface ChatEarlier {
  entries: ChatEntry[];
  hasEarlier: boolean;
}

/** PUT .../chats/<id>/queue. `sent`: the chat was idle, so the message went out at once. */
export interface QueueResponse {
  queued: boolean;
  sent: boolean;
  queue: QueuedMessage | null;
}

export interface PromptAnswer {
  /** allow once, allow for this chat, always allow in this repo (settings.local.json), or deny. */
  decision: 'allow' | 'allow_chat' | 'allow_repo' | 'deny';
  /** AskUserQuestion: { [question text]: label }, multi-select labels joined by ", ". */
  answers?: Record<string, string>;
  /** decision `deny`: what to tell Claude. */
  message?: string;
}

export interface PromptEvent extends Partial<RepoTagged> {
  id: string;
  chatId: string;
  tool: string;
  input: unknown;
  expiresAt: number | string;
  /** Whether "Allow for this chat" can be offered with this Claude Code. */
  allowForChat?: boolean;
  /** What options 2 and 3 would remember (`Bash(git status:*)`, `Edit`); null when there is nothing to remember. */
  rule?: string | null;
  /** The Shipline guardrail (or protected path) that made this call ask; null when Claude Code itself asked. */
  askedBy?: { kind: 'rail' | 'protected'; id: string } | null;
  /** 'plan' or 'commit' when this is one of Shipline's two fixed questions (the server compares the text). */
  fixed?: 'plan' | 'commit' | null;
  /**
   * 'project': a "Create a project" card of a folderless chat (`input` is { name, reason }). `offer` is true when the header
   * button opened it, so no Claude call waits on it. 'workflow-export': a "Commit the workflow" card of an app repo chat (Claude
   * called `commit_workflow`; its dialog is the preview). 'commands': a "Commands for this project" card (Claude called
   * `propose_commands`; `input` is { reason, commands, current }). 'qa-commands': a "Run these test commands?" card (Claude called
   * `request_test_run`; `input` is a QaCommandsInput). 'fresh-chat': the offer of a fresh chat at Verify (Claude called
   * `offer_fresh_chat`; `input` is { tokens }). Absent on a permission or question prompt.
   */
  kind?: 'project' | 'workflow-export' | 'commands' | 'qa-commands' | 'fresh-chat';
  offer?: boolean;
}

export interface PromptResolvedEvent extends Partial<RepoTagged> {
  id: string;
  outcome:
    | 'allow'
    | 'deny'
    | 'timeout'
    | 'created'
    | 'declined'
    | 'replaced'
    | 'approved'
    | 'changed'
    | 'accepted';
}

/** The input of a 'qa-commands' prompt: every command of the task, new ones first. */
export interface QaCommandsInput {
  taskTitle: string;
  commands: { command: string; isNew: boolean }[];
  /** An earlier list was approved, so "New" marks mean something. */
  hasPrevious: boolean;
}

/** The answer of POST /api/qa-commands/answer. `changed`: the commands changed while the card was open; nothing was recorded. */
export interface QaCommandsAnswerResult {
  ok: true;
  result: 'approved' | 'declined' | 'changed';
  count?: number;
}

/** GET /api/chats/<id>/fresh: is the fresh-chat line due? */
export interface FreshChatView {
  offer: boolean;
  tokens: number;
  at: string | null;
  limit: number;
  breakMs: number;
}

// --- Commit the workflow to the repo (the desktop app) ---

export interface WorkflowExportFile {
  path: string;
  action: 'create' | 'update' | 'remove';
  /** A text diff (lines starting with `+`, `-` or a space) for settings.json, CLAUDE.md, config.yml and rules.md. */
  diff?: string;
}

/** Why the export won't go ahead; shown in place of the file list. */
export interface WorkflowExportRefusal {
  reason: string;
  message: string;
  paths?: string[];
  /** 'branch-exists': the open pull request of that branch. */
  prUrl?: string;
}

/** GET /api/workflow-export: what the export would do. */
export interface WorkflowExportPlan {
  /** null when the default branch can't be found: `needsBase` and `branches` ask for one. */
  base: string | null;
  branch: string;
  hasRemote: boolean;
  mode: 'install' | 'update';
  files: WorkflowExportFile[];
  notes: string[];
  refused?: WorkflowExportRefusal;
  needsBase?: boolean;
  branches?: string[];
}

/** POST /api/workflow-export (and /pr): `done` the PR is open, `local` no remote (the branch has the commit), `pr` pushed but no PR. */
export interface WorkflowExportResult {
  prUrl?: string;
  branch: string;
  base: string;
  pushed: boolean;
  stage: 'done' | 'local' | 'pr';
  /** stage `pr`: gh is missing or signed out. */
  signIn?: boolean;
  message: string;
}

export type WorkflowExportStage = 'fetching' | 'preparing' | 'committing' | 'pushing' | 'opening';

// --- Chats without a folder (the desktop app) ---

/** One entry of GET /api/chats-folderless. */
export interface FolderlessChat {
  id: string;
  /** The context id of the chat: `chat-<id>`. */
  repoId: string;
  /** '' until the first message. */
  title: string;
  createdAt: string | null;
  /** The session's last activity (an ISO time); null before the first message. The list is ordered by it. */
  lastActive?: string | null;
  running: boolean;
  waiting: number;
  /** Set once the chat became a project: where it continues. */
  movedTo: { repoId: string; root: string; chatId: string; at: string; name: string } | null;
}

export interface FolderlessList {
  chats: FolderlessChat[];
  /** Where the "Create a project" card starts: the last location used, else ~/Projects or ~/Documents. */
  projectsLocation: string;
}

/** POST /api/repos/chat-<id>/project/create. */
export interface CreateProjectBody {
  name: string;
  parent: string;
  identity?: { name: string; email: string };
  /** The card being answered (a Claude call waiting on it is answered `created`). */
  promptId?: string;
}

export interface CreateProjectResult {
  repoId: string;
  chatId: string;
  root: string;
  /**
   * 'resume': the same chat continues in the project; 'brief': a new chat there starts from a brief; 'kept': nothing could be
   * carried over, so the new chat starts empty and the folderless chat stays under Chats (`chatId` is then the folderless chat's
   * own id when not even an empty chat could start in the project).
   */
  mode: 'resume' | 'brief' | 'kept';
}

// --- Install screen ---

export type InstallState = 'clean' | 'partial' | 'installed';

export interface InstallAgent {
  name: string;
  description: string;
}

/** One file an install writes: `merge` for the two shared files that already exist (settings.json, CLAUDE.md). */
export interface InstallFile {
  path: string;
  action: 'create' | 'merge';
}

export interface InstallBase {
  settings: string | null;
  claudeMd: string | null;
}

/** GET /api/install/info: the one summary the install screen shows. There is nothing to choose. */
export interface InstallInfo {
  root: string;
  isGit: boolean;
  state: InstallState;
  found: ('claude-md-block' | 'hooks')[];
  detected: { test: string; lint: string; build: string; sources: Record<string, string> };
  uiDetected: boolean;
  /** The Shipline agents an install writes (the UI agent only with a UI). */
  agents: InstallAgent[];
  /** The repo's own agents, which are kept. */
  repoAgents: string[];
  files: InstallFile[];
  /** Shipline agent files an install leaves out. */
  excluded: string[];
  /** Paths an install would write that already exist: the install is refused until they are moved. */
  collisions: string[];
  /** Hashes of the shared files, sent back with Install so a change in between is noticed. */
  base: InstallBase;
}

export type TailscaleState =
  'ok' | 'missing' | 'logged-out' | 'no-https' | 'no-free-port' | 'error';

export interface RemoteDevice {
  id: string;
  name: string;
  pairedAt: string;
  lastSeenAt: string;
  /** True for the device that made this request. */
  current: boolean;
}

/** GET /api/remote. */
export interface RemoteInfo {
  enabled: boolean;
  /** The address of the UI over Tailscale, while phone access is on. */
  url: string | null;
  httpsPort: number | null;
  tailscale: { state: TailscaleState; message: string };
  devices: RemoteDevice[];
  /** `cancelled`: too many wrong short codes cancelled the open pairings; cleared by the next "Pair a phone". */
  pairing: { cancelled: boolean };
}

/** POST /api/remote/pair: one pairing, a single-use link and a short code (XXXX-XXXX), both valid for 5 minutes. */
export interface PairResponse {
  url: string;
  shortCode: string;
  expiresAt: string;
}

/** POST /api/remote/claim: the QR link's code, or the short code a person typed; plus the device's name. */
export type ClaimBody = { code: string; name: string } | { shortCode: string; name: string };

/** The last SSE event on a device's stream: its access was cut. */
export interface AccessEndedEvent {
  reason: 'revoked' | 'remote-off';
}

/** Why a phone cannot use the UI right now. */
export type AccessIssue = 'not-paired' | 'remote-off' | 'wrong-tailscale-user' | 'revoked';

/** The palettes the UI offers (see lib/palette.ts and index.css). */
export type PaletteId = 'classic' | 'graphite' | 'ink' | 'sage' | 'mocha';

/** GET /api/preferences: settings shared by every project and device on this machine. */
export interface Preferences {
  palette: PaletteId;
  /** The editor the chat's "Open in" button uses. */
  editor: EditorId;
  /** What every new chat starts with (Settings > General > New chats). */
  chatDefaults: Required<PickedControls>;
  /** The desktop app's first-run flow was completed (only present once it is). */
  onboardingCompleted?: boolean;
  /** The folder the last new project was made in (only present while it is set and still exists). */
  projectsLocation?: string;
  /** The repos whose "older committed Shipline" chat notice was dismissed (only present once there is one). */
  dismissedCommittedNotice?: string[];
}

export type UsageRange = 'today' | '7d' | '30d' | 'all';
/** How the explorer groups its rows. `target` and `session` are only reached by drilling down. */
export type UsageGroup = 'task' | 'project' | 'step' | 'agent' | 'tool' | 'target' | 'session';
export type UsageFilterKey = 'repo' | 'task' | 'step' | 'agent' | 'tool' | 'target' | 'session';
/** The explorer's filters (its chips): a project id, a task slug (or `none`), a step, an agent type, a tool, a target, a session. */
export type UsageFilters = Partial<Record<UsageFilterKey, string>>;

/** Token counts and API-equivalent cost of a group of requests. Thinking tokens are part of `output`. */
export interface UsageTotals {
  input: number;
  output: number;
  /** Part of `output`; null when no request reported it (older files). */
  thinking: number | null;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  requests: number;
  /** null when every request is unpriced. */
  costUsd: number | null;
  unknownPriceRequests: number;
}

/** One day of the explorer's trend: the totals of that day. */
export interface UsageTrendDay extends UsageTotals {
  date: string;
}

/** Why a tool call was stopped on purpose: a guardrail or hook, a card nobody answered, the user's decline, a shutdown. */
export type UsageStopKind = 'guardrail' | 'unanswered' | 'declined' | 'interrupted';
export type UsageStops = Record<UsageStopKind, number>;

/** One row of the explorer, or of a table on the task and session pages. */
export interface UsageRow {
  key: string;
  label: string;
  /** The project of a task row, the step of a target... whatever helps tell rows apart. */
  context?: string;
  repoId?: string;
  slug?: string;
  sessionId?: string;
  totals: UsageTotals;
  toolCalls: number;
  requests: number;
  /** Agent rows: how many runs. */
  runs?: number;
  /** Tool, target and step rows: failed calls, and the estimated tokens of their results (characters / 4). */
  errors?: number;
  /** Failed calls that were stopped on purpose, counted apart from `errors`. */
  stops?: UsageStops;
  estResultTokens?: number;
  /** What a click does: regroup by `group`, with `filter` added. Null when there is nowhere further to go. */
  drill: { group: UsageGroup; filter: UsageFilters } | null;
  open:
    | { kind: 'task'; repoId: string; slug: string }
    | { kind: 'session'; repoId: string; sessionId: string }
    | null;
}

export interface UsageIndexing {
  done: number;
  total: number;
}

/** GET /api/usage?range=&group=&repo=&task=&step=&agent=&tool=&target=&session= */
export interface UsageReport {
  range: UsageRange;
  group: UsageGroup;
  filters: UsageFilters;
  totals: UsageTotals;
  /** The totals of the window just before the range (the same elapsed span, filters and unit); null for All. */
  previous: UsageTotals | null;
  trend: UsageTrendDay[];
  rows: UsageRow[];
  pricesAsOf: string | null;
  indexing: UsageIndexing | null;
  refreshedAt: string | null;
}

/** GET /api/usage/task?repoId=&slug= */
export interface UsageTaskDetail {
  task: {
    slug: string;
    title: string;
    type: string | null;
    status: 'open' | 'done' | 'abandoned';
    chatId: string | null;
  };
  totals: UsageTotals;
  byStep: UsageRow[];
  byAgent: UsageRow[];
  byTool: UsageRow[];
  /** The step sections, in step order; `entryCount` is its requests plus its tool calls. */
  steps: {
    step: string;
    name?: string;
    totals: UsageTotals;
    entryCount: number;
    errors: number;
    stops?: UsageStops;
  }[];
  indexing: UsageIndexing | null;
}

/** GET /api/usage/session?repoId=&sessionId= */
export interface UsageSessionDetail {
  session: {
    sessionId: string;
    repoId: string;
    project: string;
    first: number | null;
    last: number | null;
  };
  totals: UsageTotals;
  byAgent: UsageRow[];
  byTool: UsageRow[];
  indexing: UsageIndexing | null;
}

/** One entry of a transcript (task step, session or subagent run). */
export type UsageEntry =
  | { type: 'user'; text: string }
  | { type: 'text'; text: string }
  /** `text` is null when the file doesn't carry the thinking; `tokens` is then its size. */
  | { type: 'thinking'; text: string | null; tokens: number }
  | { type: 'tool_use'; id: string; name: string; input: string }
  | {
      type: 'tool_result';
      toolUseId: string;
      text: string;
      isError: boolean;
      /** Why a failed call failed: an error, or a stop of one kind. */
      kind?: 'error' | UsageStopKind;
      estTokens: number;
    }
  | {
      type: 'request';
      requestId: string;
      model: string;
      input: number;
      output: number;
      cacheRead: number;
      cacheWrite: number;
      costUsd: number | null;
    }
  | {
      type: 'subagent';
      /** The session the run belongs to (a task's section can span several). */
      sessionId: string;
      agentId: string;
      agentType: string;
      description: string;
      totals: UsageTotals;
      toolCalls: number;
    }
  | { type: 'note'; text: string };

/** The transcript routes' body; `truncated` is how many entries were cut (0 when complete). */
export interface UsageTranscript {
  entries: UsageEntry[];
  truncated: number;
}

export type ReviewModel = 'haiku' | 'sonnet' | 'opus';

/** What a Live review is about: a task, or a chat that has no task. */
export type ReviewTarget =
  { kind: 'task'; repoId: string; slug: string } | { kind: 'chat'; repoId: string; chatId: string };

/** A review row's status: a task is running, open, finished or abandoned; a chat is running or ended. */
export type LiveReviewStatus = 'running' | 'open' | 'finished' | 'abandoned' | 'ended';

/** GET /api/live-review?repoId=&slug= (or &chatId=) */
export interface LiveReviewData {
  /** `task~<repoId>~<slug>` or `chat~<repoId>~<chatId>`: the key of its SSE events. */
  key: string;
  target: ReviewTarget;
  header: {
    kind: 'task' | 'chat';
    title: string;
    project: string;
    step: string | null;
    /** The current step's name from the task; falls back to the id. */
    stepName?: string | null;
    running: boolean;
    /** The same values as the list's; missing from an older server. */
    status?: LiveReviewStatus;
    /** A task's steps in order, custom ones included; [] for a chat. Missing from an older server. */
    steps?: { id: string; name: string; status: StepStatus; custom?: boolean }[];
    chatId: string | null;
  };
  /** The last Auto review's verdict (the opening of the page marks a problem seen); null when none ran. */
  auto?: LiveReviewAuto | null;
  /** What the reviewer may read, one line each. */
  readable: { label: string; path: string }[];
  /** The target's usage totals; null when the index has nothing yet. */
  usage: UsageTotals | null;
  review: {
    sessionId: string | null;
    model: ReviewModel;
    costUsd: number | null;
    busy: boolean;
    epoch: string;
    version: number;
    entries: ChatEntry[];
  };
}

/** One row of GET /api/live-review/list: a task, or a chat that has no task, of any project. */
export interface LiveReviewListItem {
  kind: 'task' | 'chat';
  repoId: string;
  project: string;
  /** Set on a task row. */
  slug?: string;
  /** Set on a chat row. */
  chatId?: string;
  title: string;
  /** A task: running, open, finished or abandoned. A chat: running or ended. */
  status: LiveReviewStatus;
  /** A task's current step id; null for a chat and for a finished or abandoned task. */
  step: string | null;
  /** That step's name (a custom step has one of its own). */
  stepName?: string | null;
  /** ISO time; null when nothing is known. */
  lastActivity: string | null;
  usage: { tokens: number; costUsd: number | null } | null;
  /** null when no review exists yet. */
  review: { updated: string; costUsd: number | null } | null;
  /** The last Auto review's verdict; null when none ran. */
  auto: LiveReviewAuto | null;
}

/** An Auto review's verdict, kept in the review's record. `unseen` stays true until the review is opened. */
export interface LiveReviewAuto {
  at: string;
  verdict: 'ok' | 'problem';
  /** The problem in one line; null for ok. */
  summary: string | null;
  unseen: boolean;
}

/** GET and PUT /api/live-review/settings, and the body of SSE `live-review-auto`. */
export interface LiveReviewSettings {
  mode: 'on-demand' | 'auto';
  dailyCapUsd: number;
  spentTodayUsd: number;
  /** Auto is on and today's cap is reached. */
  paused: boolean;
  /** Reviews whose Auto verdict is a problem nobody has opened yet. */
  unseenProblems: number;
}

/** SSE `live-review`: the entries a question's answer created or changed; `busy: false` once when the run ends. */
export interface LiveReviewEvent {
  key: string;
  epoch: string;
  entries: ChatEntry[];
  busy: boolean;
  costUsd?: number | null;
}

/** The editors the "Open in" button knows, as their URL scheme. */
export type EditorId = 'vscode' | 'cursor' | 'windsurf' | 'vscode-insiders';

/** POST /api/projects/open: the folder is open, or needs the install wizard's choice. */
export type OpenFolderResult =
  | { repoId: string; mode: ProjectMode; root: string }
  | { install: true; root: string; repoId: string };

/** A tool's state on this machine (the desktop app's accounts & tools). */
export type ClaudeState = 'ok' | 'missing' | 'too-old' | 'signed-out';

/** GET /api/accounts (desktop app only): what is installed and signed in, and the job in progress. */
export interface AccountsStatus {
  claude: {
    state: ClaudeState;
    version: string | null;
    minVersion: string;
    account: string | null;
  };
  git: { state: 'ok' | 'missing'; version: string | null };
  gh: {
    state: 'ok' | 'missing' | 'signed-out';
    version: string | null;
    user: string | null;
    /** `app`: downloaded by Shipline (it can sign out); `system`: the user's own gh. */
    source: 'system' | 'app' | null;
  };
  jira: {
    state: 'ok' | 'missing' | 'needs-auth' | 'failed';
    /** The Claude Code server it is connected through (for example `claude.ai Atlassian`). */
    via: string | null;
    /** Shipline added it (so Shipline may remove it). */
    ownedByApp: boolean;
  };
  job: { tool: AccountTool; action: string; phase: 'running'; startedAt: string } | null;
}

export type AccountTool = 'claude' | 'git' | 'gh' | 'jira';
export type AccountAction = 'install' | 'login' | 'update' | 'logout' | 'connect' | 'disconnect';

/** The SSE event `accounts`: a job's progress. `log` (the last output lines) comes only with `failed`. */
export interface AccountsEvent {
  tool: AccountTool;
  action: AccountAction;
  phase: 'running' | 'done' | 'failed' | 'cancelled';
  message: string;
  /** While running: GitHub's one-time code. With `failed`: a short reason code (`offline`, `checksum`, ...). */
  code?: string;
  /** A page to open: the browser sign-in, or GitHub's device page. */
  url?: string;
  log?: string;
}

/** GET /api/machine/settings: the one config.yml and rules.md the desktop app applies to every repo opened without installing. */
export interface MachineSettings {
  /** The machine folder. */
  dir: string;
  config: SetupFile<ConfigModel>;
  /** `raw` and `hash` are null when the file is missing. */
  rules: {
    kind: 'rules';
    raw: string | null;
    hash: string | null;
    /** Set while the 4.2.0 merge of the new step rules into edited rules is unacknowledged. */
    notice?: { version: string } | null;
  };
}

/** One file of a machine-settings save or preview: the config model, or the whole rules text. */
export type MachineSettingsEntry =
  | { kind: 'config'; model: ConfigModel; baseHash: string | null }
  | { kind: 'rules'; text: string; baseHash: string | null };

/** The commands of a machine project (a subset of config.yml's `commands`). */
export type MachineCommands = Record<'test' | 'lint' | 'build' | 'dev' | 'qa', string>;

/** The commands card's `input`: what Claude proposed, and what is saved now (all five keys). */
export interface CommandsProposal {
  reason: string;
  commands: Partial<MachineCommands>;
  current: MachineCommands;
}

/** GET /api/projects/:repoId/machine. */
export interface MachineRepo {
  commands: MachineCommands;
  /** What detection finds now. */
  detected: MachineCommands;
  commandsEdited: boolean;
  terminal: boolean;
  /** The terminal toggle is on but .claude/settings.local.json no longer has it. */
  terminalApplied: boolean;
}

/** PUT /api/projects/:repoId/machine/terminal with `preview: true`. */
export interface TerminalPreview {
  on: boolean;
  file: string;
  diff: DiffHunk[];
  deleted: boolean;
  exclude: { file: string; line: string } | null;
  note: string | null;
}
