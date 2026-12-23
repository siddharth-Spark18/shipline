// The user's own installed `claude`: where it is, whether it is usable, and the one place that owns its
// argv. Node 20+, no dependencies. claudeHealth follows the v1 hub (removed).
import { execFile } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import path from 'node:path';
import { controlArgs } from './controls.mjs';
import { PROMPT_TIMEOUT_MS } from './prompts.mjs';
import { meetsMinVersion, parseVersion } from './versions.mjs';

// Verified 2026-11-05: the chat controls (--model, --effort, --permission-mode, control_request messages) were
// checked on claude 2.1.318; everything else on 2.1.317.
export const MIN_CLAUDE_VERSION = '2.1.318';

// MCP_TOOL_TIMEOUT for the spawned claude: a permission-prompt call may wait PROMPT_TIMEOUT_MS for the developer,
// so no shorter limit from the user's own environment (some people set 30 s) may cut it. A minute more than the
// prompt wait, so Shipline's own timeout always answers first. (claude 2.1.331 reads MCP_TOOL_TIMEOUT as milliseconds.)
export const MCP_TOOL_TIMEOUT_ENV = String(PROMPT_TIMEOUT_MS + 60_000);

export const PERMISSION_TOOL = 'mcp__shipline_ui__approve';

// Flags the UI must never pass to a chat: the user's committed settings, hooks, agents and MCP servers apply as in
// the terminal.
//
// The one documented exception is --allowedTools on the Shipline-internal Jira ticket fetch (fetchArgs below, run by
// tickets.mjs): it lists only the Jira read/search tools and it never reaches a chat. buildArgs, the chat's argv,
// still refuses it. The Live review (reviewArgs below) restricts its tools with --tools and adds its own system
// prompt; neither reaches a chat either.
//
// The second documented exception is the machine setup (the desktop app's "Use without installing"): for a project
// that has no Shipline in its repo, buildArgs itself adds --settings, --plugin-dir and --append-system-prompt-file from
// its `machine` argument, which only projects.mjs sets (never anything the user typed or picked). They are added after
// the check below, so a picker control can still never smuggle one in. Committed repos get none of them.
export const FORBIDDEN_FLAGS = [
  '--bare',
  '--settings',
  '--plugin-dir',
  '--allowedTools',
  '--append-system-prompt',
  '--strict-mcp-config',
];

// SHIPLINE_CLAUDE_BIN (tests only), otherwise the first `claude` on PATH, or null.
export function findClaude() {
  if (process.env.SHIPLINE_CLAUDE_BIN) return process.env.SHIPLINE_CLAUDE_BIN;
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat'] : [''];
  for (const dir of String(process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const file = path.join(dir, `claude${ext}`);
      try {
        if (!statSync(file).isFile()) continue;
        accessSync(file, constants.X_OK);
        return file;
      } catch {
        // Not here.
      }
    }
  }
  return null;
}

const quoteWin = (s) => `"${String(s).replace(/"/g, '""')}"`;

// How to start `bin` with `args`. On Windows a `.cmd`/`.bat` (an npm install of Claude Code, or the test shim)
// can only run through a shell (Node refuses with EINVAL otherwise), so the command and every argument are
// double-quoted by hand (`"` inside is doubled). Anything else is started directly.
export function startSpec(bin, args, platform = process.platform) {
  if (platform === 'win32' && /\.(cmd|bat)$/i.test(bin)) {
    return {
      command: quoteWin(bin),
      args: args.map(quoteWin),
      options: { shell: true, windowsHide: true },
    };
  }
  return { command: bin, args, options: {} };
}

function run(bin, args, timeoutMs = 15_000) {
  const spec = startSpec(bin, args);
  return new Promise((resolve) => {
    execFile(
      spec.command,
      spec.args,
      { ...spec.options, timeout: timeoutMs, maxBuffer: 1024 * 1024 },
      (err, stdout, stderr) => {
        resolve({ ok: !err, stdout: String(stdout), stderr: String(stderr) });
      },
    );
  });
}

const INSTALL_GUIDE =
  'Install Claude Code and sign in, then reload. See https://docs.claude.com/en/docs/claude-code/setup.';
const LOGIN_GUIDE =
  'Claude Code is not signed in. Run `claude` in a terminal and complete its login (Shipline never sees your Claude credentials).';

// { installed, bin, version, loggedIn, meetsMinVersion, minVersion, guidance }
const APP_LOGIN_GUIDE = 'Sign in to Claude in Settings > Accounts & tools.';

// `desktop`: the app's server words the sign-in guidance for the app's own screen.
export async function claudeHealth(minVersion = MIN_CLAUDE_VERSION, { desktop = false } = {}) {
  const bin = findClaude();
  if (!bin) {
    return {
      installed: false,
      bin: null,
      version: null,
      loggedIn: false,
      meetsMinVersion: false,
      minVersion,
      account: null,
      guidance: INSTALL_GUIDE,
    };
  }
  const v = await run(bin, ['--version']);
  if (!v.ok) {
    return {
      installed: false,
      bin,
      version: null,
      loggedIn: false,
      meetsMinVersion: false,
      minVersion,
      account: null,
      guidance: INSTALL_GUIDE,
    };
  }
  const parsed = parseVersion(v.stdout);
  const version = parsed ? parsed.join('.') : v.stdout.trim();

  const auth = await run(bin, ['auth', 'status']);
  let loggedIn = auth.ok;
  let account = null;
  try {
    const json = JSON.parse(auth.stdout);
    if (typeof json.loggedIn === 'boolean') loggedIn = json.loggedIn;
    // The signed-in shape is unconfirmed (a signed-out status has no email): take the first email-looking field.
    const email = json.email ?? json.emailAddress ?? (json.account && json.account.email);
    if (loggedIn && typeof email === 'string' && email) account = email;
  } catch {
    if (/not (logged|signed) in/i.test(auth.stdout + auth.stderr)) loggedIn = false;
  }

  const meets = meetsMinVersion(version, minVersion);
  const guidance = !meets
    ? `Claude Code ${version} is older than the required ${minVersion}. Update it with \`claude update\`.`
    : !loggedIn
      ? desktop
        ? APP_LOGIN_GUIDE
        : LOGIN_GUIDE
      : null;
  return {
    installed: true,
    bin,
    version,
    loggedIn,
    meetsMinVersion: meets,
    minVersion,
    account,
    guidance,
  };
}

// The exact argv from the plan. A new chat passes --session-id, a continued one --resume (never
// --fork-session). Throws if a forbidden flag is ever included.
// `machine` ({ settings, pluginDir, systemPrompt }, settings may be null) is the machine setup of a project that has none
// in its repo, else null. `addDirs` are extra folders Claude may use (the chat's attachments folder).
export function buildArgs({
  sessionId,
  resume = false,
  mcpConfig,
  controls,
  machine = null,
  addDirs = [],
}) {
  const argv = [
    '-p',
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--verbose',
    '--include-partial-messages',
    // Verified 2026-11-05 (claude 2.1.317): the same id across --session-id and --resume; system/init reports it.
    resume ? '--resume' : '--session-id',
    sessionId,
    '--mcp-config',
    mcpConfig,
    // Verified 2026-11-04/05 (claude 2.1.317): AskUserQuestion goes through --permission-prompt-tool under -p and
    // the relay's updatedInput.answers reaches Claude.
    '--permission-prompt-tool',
    PERMISSION_TOOL,
    ...controlArgs(controls),
  ];
  // The chat's attachments folder (and only that): Claude Code reads (and can write) files in it without asking.
  for (const dir of addDirs) argv.push('--add-dir', dir);
  for (const a of argv) {
    if (FORBIDDEN_FLAGS.includes(a) || a === '--fork-session')
      throw new Error(`Refusing to pass ${a} to claude`);
  }
  if (machine) {
    if (machine.settings) argv.push('--settings', machine.settings);
    argv.push(
      '--plugin-dir',
      machine.pluginDir,
      '--append-system-prompt-file',
      machine.systemPrompt,
    );
  }
  return argv;
}

// The MCP tool prefix Claude Code gives a server: every character other than a letter, digit, _ or - becomes _.
export const mcpToolPrefix = (serverName) =>
  `mcp__${String(serverName).replace(/[^A-Za-z0-9_-]/g, '_')}__`;

// The read-only Jira search tools allowed on the ticket fetch: the Atlassian MCP's two and the self-hosted server's one.
// A name the connected server doesn't have is simply never used.
export function jiraSearchTools(serverName) {
  const prefix = mcpToolPrefix(serverName);
  return [
    `${prefix}searchJiraIssuesUsingJql`,
    `${prefix}getAccessibleAtlassianResources`,
    `${prefix}jira_search`,
  ];
}

// The argv of the internal Jira ticket fetch: one cheap, session-less run that prints a single JSON envelope. The
// prompt goes in on stdin (--allowedTools takes a list, so a positional prompt after it would be swallowed). This is
// the only place --allowedTools is passed, and only with jiraSearchTools(serverName).
export function fetchArgs({ serverName }) {
  return [
    '-p',
    '--model',
    'haiku',
    '--output-format',
    'json',
    '--no-session-persistence',
    '--allowedTools',
    jiraSearchTools(serverName).join(','),
  ];
}

// The argv of the one run that drafts an agent or a skill from a description (library.mjs): Sonnet, no tools at all
// (--tools ""), no MCP servers (--strict-mcp-config without --mcp-config), no saved session, nothing from the user's setup
// (--safe-mode keeps out hooks, plugins and CLAUDE.md) and no slash commands (--disable-slash-commands, so a description that
// starts with `/` is never run). The prompt goes in on stdin; nothing the user typed is ever an argument.
export function draftArgs() {
  return [
    '-p',
    '--model',
    'sonnet',
    '--output-format',
    'json',
    '--no-session-persistence',
    '--tools',
    '',
    '--strict-mcp-config',
    '--safe-mode',
    '--disable-slash-commands',
  ];
}

// The review models the Live review offers.
export const REVIEW_MODELS = ['haiku', 'sonnet', 'opus'];

// The argv of one Live review answer (live-review.mjs): a read-only stream-json run. The first question passes
// --session-id, later ones --resume (never --fork-session). Only Read, Grep and Glob, and only inside the added
// directories (a read outside them is refused by Claude Code); no MCP servers (--strict-mcp-config without --mcp-config) and no permission prompt tool.
export function reviewArgs({ sessionId, resume = false, model, addDirs = [], systemPromptFile }) {
  if (!REVIEW_MODELS.includes(model)) throw new Error(`Unknown review model ${model}`);
  const argv = [
    '-p',
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--verbose',
    '--include-partial-messages',
    resume ? '--resume' : '--session-id',
    sessionId,
    '--model',
    model,
    '--tools',
    'Read,Grep,Glob',
    '--permission-mode',
    'default',
    '--strict-mcp-config', // with no --mcp-config: no MCP server loads
  ];
  for (const dir of addDirs) argv.push('--add-dir', dir);
  // A file, not the text: on Windows claude is a .cmd run through cmd.exe, which cuts an argument at its first newline.
  argv.push('--append-system-prompt-file', systemPromptFile);
  return argv;
}

// The argv of the MCP probe: a stream-json run that is killed as soon as its system/init event arrives, before any
// model turn. The prompt goes in on stdin and is never answered. The model request can already be on its way when
// init arrives, so the probe runs on haiku to keep a leaked turn cheap.
export function probeArgs() {
  return [
    '-p',
    '--model',
    'haiku',
    '--output-format',
    'stream-json',
    '--verbose',
    '--no-session-persistence',
  ];
}
