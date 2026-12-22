#!/usr/bin/env node
// Plan item 57: a stand-in for the user's `claude` binary, so the chat tests run with no Claude credentials.
// The UI server starts it through SHIPLINE_CLAUDE_BIN. Node 20+, no dependencies. Never calls the real claude.
//
// Probes (claude.mjs claudeHealth):
//   --version     prints "$FAKE_CLAUDE_VERSION (Claude Code)" (default 99.0.0).
//   auth status   prints {"loggedIn":true}, or {"loggedIn":false} with exit 1 when FAKE_CLAUDE_LOGGED_OUT=1.
//                 With FAKE_CLAUDE_DELETE_SELF=1 it deletes its own file after answering, so the spawn that
//                 follows fails with ENOENT.
//
// The accounts commands (src/ui/accounts.mjs), driven by FAKE_CLAUDE_* env vars; state that outlives one call (signed in after a
// login, the version after an update, the MCP servers) lives in the JSON file $FAKE_CLAUDE_STATE when it is set:
//   auth status   {"loggedIn", "email"?}: the state file's loggedIn, else FAKE_CLAUDE_LOGGED_OUT; the email is $FAKE_CLAUDE_ACCOUNT
//   auth login    prints the browser URL (OSC-8 linked, as claude does) and "Paste code here if prompted >". $FAKE_CLAUDE_LOGIN:
//                 ok (default: signs in, exit 0) | fail (exit 1) | nosignin (exit 0 but stays signed out) | hang;
//                 $FAKE_CLAUDE_LOGIN_DELAY_MS waits first
//   update        $FAKE_CLAUDE_UPDATE: ok (default; the version becomes $FAKE_CLAUDE_UPDATED_VERSION, default 99.0.0) | fail
//   mcp list      "Checking MCP server health…", then $FAKE_CLAUDE_MCP_LIST (raw lines) when set, else the state file's servers
//   mcp add       `mcp add --scope user --transport http <name> <url>`: adds the server at needs-auth
//   mcp login     exits 1 with claude's "isn't an interactive terminal" message unless stdout is a terminal (run it under
//                 `script`); else prints the Atlassian URL, waits for $FAKE_CLAUDE_MCP_LOGIN_DELAY_MS, and with
//                 $FAKE_CLAUDE_MCP_LOGIN=ok (default) marks the server connected (fail: exit 1; hang)
//   mcp remove    `mcp remove --scope user <name>`
//
// Chat mode (any other argv):
//   Records { argv, pid, pgid?, cwd, shiplineEnv, envKeys, mcpConfig, secretInEnv } as JSON to
//   $FAKE_CLAUDE_ARGV_OUT (one JSON line appended per run).
//   Replays test/fixtures/streams/$FAKE_CLAUDE_SCRIPT.jsonl line by line (when the file $FAKE_CLAUDE_SCRIPT_FILE exists, the script
//   name in it wins: a run that can't change its environment, like the packaged-app smoke check, switches scripts through it). Template values in emitted lines:
//   {{SESSION_ID}} (the --session-id / --resume value), {{OTHER_SESSION_ID}} (a fixed different uuid),
//   {{RESET_AT}} (now + 2 hours, in epoch seconds) and {{PAST_AT}} (now - 1 hour), for a usage-limit result's `|epoch`,
//   {{CWD}}, {{REPLY}} ($FAKE_CLAUDE_REPLY, default "Done.": the text of a reply, e.g. a Live review verdict line).
//   Lines starting with '#' are comments. Lines starting with '@' are directives:
//     @wait-user               wait until the next stream-json user message arrives on stdin
//     @raw <text>              write <text> verbatim (used for an invalid line)
//     @stderr <text>           write <text> to stderr
//     @sleep <ms>              pause
//     @wait-release            wait until the file $FAKE_CLAUDE_RELEASE exists
//     @exit <code>             exit now with <code>
//     @hang                    never continue (stays alive until killed)
//     @ignore-sigterm          from now on SIGTERM is ignored (the server must SIGKILL)
//     @spawn-child             start a long-lived grandchild in this process group; its pid is recorded in
//                              $FAKE_CLAUDE_ARGV_OUT as a {"child": pid} line
//     @spawn-stubborn-child    the same, but the grandchild ignores SIGTERM (it outlives a Stop: the Trust plan's
//                              leftover processes); it waits until the grandchild's handler is installed
//     @stage-start <title>     run the repo's .shipline/bin/stage.mjs start --workflow feature --title <title>
//                              (stage.mjs reads SHIPLINE_SESSION from this process's environment)
//     @approve <json>          start the MCP server named in --mcp-config (once; with its env), do initialize /
//                              notifications/initialized / tools/list, then tools/call approve with <json> as the
//                              arguments. The parsed answer is appended to $FAKE_CLAUDE_RELAY_OUT and a stream-json
//                              tool_result for arguments.tool_use_id is emitted (is_error for a deny).
//     @request-project <json>  the same handshake, then tools/call request_project (the folderless chat's tool) with <json>
//                              ({ name, reason, tool_use_id? }). The parsed answer ({ result, root? }) is appended to
//                              $FAKE_CLAUDE_RELAY_OUT and a tool_result for tool_use_id is emitted (is_error unless created).
//     @bg-start <json>         a background Bash call ({ toolUseId, taskId, command, description? }): appends the tool_use and
//                              the "Command running in background" tool_result to the chat's session file (as claude 2.1.351
//                              writes them), creates <tmpdir>/fake-claude-bg/<session>/tasks/<taskId>.output with "working",
//                              and emits both as stream events.
//     @bg-end <json>           the end of one ({ toolUseId, taskId, exitCode?, status? }): appends "done" and the
//                              "[exited with code N]" line to the output file, writes the <task-notification> (a queued_command
//                              attachment line) to the session file and emits it as a user stream event.
//   An `interrupt` control_request (chat reliability, C1.5) is answered with success; the fake then writes the
//   `[Request interrupted by user]` user event and an error_during_execution result, ends the turn at once (a
//   @wait-release stops waiting) and skips the rest of the script up to the next @wait-user.
//   {{UUID}} in a stream line becomes a fresh uuid (the live events a real claude writes carry one).
//   {{MCP_SERVERS}} in a stream line becomes $FAKE_CLAUDE_MCP_SERVERS (raw JSON), or the 2026-11-05 capture's list
//   (the claude.ai Atlassian connector at needs-auth) when unset. {{MODEL}} is the resolved --model (or set_model)
//   value, default claude-opus-5-5; {{PERMISSION_MODE}} is the current mode in control terms (manual -> default).
//   After the script, every further user message gets a short default turn (assistant text + result).
//   With $FAKE_CLAUDE_STDIN_OUT set, every stream-json user message read from stdin is appended there as one
//   JSON line, exactly as received (the image tests check the content blocks).
//   Control messages (chat controls, docs/plans/shipline-chat-reliability.md): every stdin
//   {"type":"control_request","request_id","request":{subtype,…}} line gets a control_response in the shape
//   captured on 2026-11-05 (claude 2.1.317/2.1.318), written straight away (even mid-script):
//     initialize           { models[], current_permission_mode, account, … } (account must never reach the UI)
//     get_settings         { effective: {…the user's whole merged settings…}, applied: { effort, model? } }
//     get_context_usage    { totalTokens, maxTokens, autoCompactThreshold, isAutoCompactEnabled, percentage, model,
//                            categories[], … }; totalTokens grows by 1000 per result emitted, so a fresh reading
//                            can be told from an old one
//     set_model            { model: <resolved id> }, then a replayed <local-command-stdout> user event
//                          (isReplay: true) and a fresh system/init with the new model
//     set_permission_mode  { mode }, then system/status { permissionMode }
//     apply_flag_settings  {} (settings.effortLevel becomes get_settings.applied.effort)
//     anything else        subtype error "Unsupported control request subtype"
//   $FAKE_CLAUDE_CONTROL_FAIL (comma-separated subtypes) answers those with an error instead;
//   $FAKE_CLAUDE_CONTROL_SILENT (comma-separated subtypes) never answers them (the server's 10 s timeout).
//   With $FAKE_CLAUDE_CONTROL_OUT set, each control_request is appended there as
//   { request_id, request, results } (results = how many result events had been emitted when it arrived).
//   Exits 0 when stdin closes.
//
// The Jira ticket picker's internal runs (src/ui/tickets.mjs), recognised by --output-format:
//   probe  (--output-format stream-json without --input-format): writes a system/init with {{MCP_SERVERS}} and then
//          waits to be killed. FAKE_CLAUDE_PROBE=silent writes nothing (the trust prompt: the server's timeout).
//   fetch  (--output-format json): reads the prompt from stdin (recorded to $FAKE_CLAUDE_ARGV_OUT as {"prompt": text})
//          and prints one -p JSON envelope. $FAKE_CLAUDE_FETCH picks the answer: ok (default, a canned ticket list),
//          fenced (the same inside a ```json fence), prose (text around the JSON), partial (cut off), shape (wrong
//          shape), envelope-error (is_error: true), exit1 (exit code 1), hang (never answers).
//          $FAKE_CLAUDE_FETCH_RESULT replaces the canned `result` text; $FAKE_CLAUDE_FETCH_DELAY_MS delays the answer;
//          the envelope carries total_cost_usd ($FAKE_CLAUDE_FETCH_COST, default 0.002).
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const OTHER_SESSION_ID = '00000000-0000-4000-8000-0000000000ff';
// system/init.mcp_servers as captured on 2026-11-05 with the claude.ai Atlassian connector added but not authenticated.
const CAPTURED_MCP_SERVERS = JSON.stringify([
  { name: 'shipline_ui', status: 'connected' },
  { name: 'claude.ai Atlassian', status: 'needs-auth', source: 'claudeai' },
]);

const readState = () => {
  try {
    return JSON.parse(readFileSync(process.env.FAKE_CLAUDE_STATE, 'utf8'));
  } catch {
    return {};
  }
};
const writeState = (patch) => {
  if (process.env.FAKE_CLAUDE_STATE) writeFileSync(process.env.FAKE_CLAUDE_STATE, JSON.stringify({ ...readState(), ...patch }));
};
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const recordCall = () => {
  if (process.env.FAKE_CLAUDE_ARGV_OUT) appendFileSync(process.env.FAKE_CLAUDE_ARGV_OUT, JSON.stringify({ accountsCall: argv }) + '\n');
};

if (argv[0] === '--version') {
  process.stdout.write(`${readState().version || process.env.FAKE_CLAUDE_VERSION || '99.0.0'} (Claude Code)\n`);
  process.exit(0);
}
if (argv[0] === 'auth' && argv[1] === 'login') {
  recordCall();
  const url = 'https://claude.ai/oauth/authorize?fake=1';
  process.stdout.write(`Opening browser to sign in…\nIf the browser didn't open, visit:\n\u001b]8;;${url}\u001b\\${url}\u001b]8;;\u001b\\\nPaste code here if prompted > `);
  const mode = process.env.FAKE_CLAUDE_LOGIN || 'ok';
  if (mode === 'hang') setInterval(() => {}, 1000);
  else {
    await pause(Number(process.env.FAKE_CLAUDE_LOGIN_DELAY_MS) || 0);
    if (mode === 'fail') process.exit(1);
    if (mode === 'ok') writeState({ loggedIn: true });
    process.exit(0);
  }
  await new Promise(() => {});
}
if (argv[0] === 'update') {
  recordCall();
  if ((process.env.FAKE_CLAUDE_UPDATE || 'ok') === 'fail') {
    process.stderr.write('update failed\n');
    process.exit(1);
  }
  writeState({ version: process.env.FAKE_CLAUDE_UPDATED_VERSION || '99.0.0' });
  process.stdout.write('Updated\n');
  process.exit(0);
}
if (argv[0] === 'mcp') {
  recordCall();
  const state = readState();
  const servers = state.mcp || [];
  if (argv[1] === 'list') {
    process.stdout.write('Checking MCP server health…\n\n');
    if (process.env.FAKE_CLAUDE_MCP_LIST !== undefined) process.stdout.write(`${process.env.FAKE_CLAUDE_MCP_LIST}\n`);
    else
      for (const m of servers)
        process.stdout.write(`${m.name}: ${m.url} (HTTP) - ${m.status === 'connected' ? '✓ Connected' : '! Needs authentication'}\n`);
    process.exit(0);
  }
  if (argv[1] === 'add') {
    const rest = argv.slice(2).filter((a, i, all) => !(a === '--scope' || a === '--transport' || all[i - 1] === '--scope' || all[i - 1] === '--transport'));
    writeState({ mcp: [...servers.filter((m) => m.name !== rest[0]), { name: rest[0], url: rest[1], status: 'needs-auth' }] });
    process.stdout.write(`Added HTTP MCP server ${rest[0]} with URL: ${rest[1]} to user config\n`);
    process.exit(0);
  }
  if (argv[1] === 'remove') {
    const name = argv[argv.length - 1];
    writeState({ mcp: servers.filter((m) => m.name !== name) });
    process.exit(0);
  }
  if (argv[1] === 'login') {
    const name = argv[argv.length - 1];
    if (!process.stdout.isTTY) {
      process.stdout.write(`Starting authentication for "${name}"…\n`);
      process.stderr.write(`Couldn't complete authentication for "${name}": this isn't an interactive terminal. Re-run in one — e.g. \`ssh -t\` — and paste the redirect URL when prompted.\n`);
      process.exit(1);
    }
    const url = 'https://auth.atlassian.com/authorize?response_type=code&fake=1';
    process.stdout.write(`Starting authentication for "${name}"…\nIf the browser didn't open, visit:\n  \u001b]8;;${url}\u0007${url}\u001b]8;;\u0007\n`);
    const mode = process.env.FAKE_CLAUDE_MCP_LOGIN || 'ok';
    if (mode === 'hang') await new Promise(() => {});
    await pause(Number(process.env.FAKE_CLAUDE_MCP_LOGIN_DELAY_MS) || 0);
    if (mode === 'fail') process.exit(1);
    writeState({ mcp: servers.map((m) => (m.name === name ? { ...m, status: 'connected' } : m)) });
    process.exit(0);
  }
}
if (argv[0] === 'auth' && argv[1] === 'status') {
  const loggedIn = readState().loggedIn ?? process.env.FAKE_CLAUDE_LOGGED_OUT !== '1';
  process.stdout.write(
    JSON.stringify({ loggedIn, authMethod: 'fake', ...(loggedIn && process.env.FAKE_CLAUDE_ACCOUNT ? { email: process.env.FAKE_CLAUDE_ACCOUNT } : {}) }) + '\n',
  );
  if (process.env.FAKE_CLAUDE_DELETE_SELF === '1') {
    try {
      unlinkSync(process.argv[1]);
    } catch {
      // Already gone.
    }
  }
  process.exit(loggedIn ? 0 : 1);
}

const flag = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const sessionId = flag('--session-id') || flag('--resume') || '';
const mcpConfigPath = flag('--mcp-config');

let mcpConfig = null;
try {
  mcpConfig = JSON.parse(readFileSync(mcpConfigPath, 'utf8'));
} catch {
  // No config: @approve will fail loudly.
}
const record = (obj) => {
  if (process.env.FAKE_CLAUDE_ARGV_OUT) appendFileSync(process.env.FAKE_CLAUDE_ARGV_OUT, JSON.stringify(obj) + '\n');
};
{
  const secrets = [];
  for (const s of Object.values((mcpConfig && mcpConfig.mcpServers) || {}))
    for (const v of Object.values((s && s.env) || {})) if (typeof v === 'string' && v.length >= 32) secrets.push(v);
  const values = Object.values(process.env).map(String);
  record({
    argv,
    pid: process.pid,
    cwd: process.cwd(),
    shiplineEnv: Object.fromEntries(Object.entries(process.env).filter(([k]) => /^SHIPLINE_|^MCP_/.test(k))),
    envKeys: Object.keys(process.env),
    mcpConfig,
    secretInEnv: secrets.some((s) => values.some((v) => v.includes(s))),
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// With $FAKE_CLAUDE_WRITE_SESSION=1 a chat leaves the session file a real claude writes, at
// <CLAUDE_CONFIG_DIR or ~/.claude>/projects/<cwd with every non-alphanumeric character as "-">/<session id>.jsonl (one user
// line, only when there is none yet): a folderless chat's session can then be copied into its new project and resumed.
if (process.env.FAKE_CLAUDE_WRITE_SESSION === '1' && sessionId) {
  try {
    const dir = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects', realpathSync(process.cwd()).replace(/[^a-zA-Z0-9]/g, '-'));
    const file = path.join(dir, `${sessionId}.jsonl`);
    if (!existsSync(file)) {
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        file,
        JSON.stringify({ type: 'user', uuid: randomUUID(), sessionId, cwd: realpathSync(process.cwd()), timestamp: new Date().toISOString(), message: { role: 'user', content: 'fake session' } }) + '\n',
      );
    }
  } catch {
    // No session file: the app falls back to a brief.
  }
}

// ---------- the Jira ticket picker's probe and fetch ----------
{
  const format = flag('--output-format');
  if (format === 'stream-json' && !argv.includes('--input-format')) {
    if (process.env.FAKE_CLAUDE_PROBE !== 'silent') {
      process.stdout.write(
        JSON.stringify({ type: 'system', subtype: 'init', session_id: sessionId, mcp_servers: JSON.parse(process.env.FAKE_CLAUDE_MCP_SERVERS || CAPTURED_MCP_SERVERS) }) + '\n',
      );
    }
    setInterval(() => {}, 1000); // stay alive until the server kills this process
    await new Promise(() => {});
  }
  if (format === 'json') {
    let prompt = '';
    process.stdin.setEncoding('utf8');
    for await (const chunk of process.stdin) prompt += chunk;
    record({ prompt });
    const delay = Number(process.env.FAKE_CLAUDE_FETCH_DELAY_MS || 0);
    if (delay) await sleep(delay);
    const mode = process.env.FAKE_CLAUDE_FETCH || 'ok';
    const canned = JSON.stringify({
      site: 'https://acme.atlassian.net',
      tickets: [
        { key: 'PROJ-12', title: 'Add a todo list', status: 'In Progress', statusCategory: 'in-progress', priority: 'High', updated: '2026-11-28T10:00:00.000Z', url: 'https://acme.atlassian.net/browse/PROJ-12', extra: 'dropped' },
        { key: 'PROJ-7', title: 'Fix the login redirect', status: 'To Do', statusCategory: 'todo', priority: null, updated: '2026-11-20T09:30:00.000Z', url: null },
        { title: 'No key, skipped' },
      ],
    });
    const result = process.env.FAKE_CLAUDE_FETCH_RESULT ?? { ok: canned, fenced: '```json\n' + canned + '\n```', prose: 'Here are your tickets: ' + canned, partial: canned.slice(0, 40), shape: '{"tickets":"none"}', 'envelope-error': canned, exit1: canned, hang: canned }[mode] ?? canned;
    if (mode === 'hang') {
      setInterval(() => {}, 1000);
      await new Promise(() => {});
    }
    if (mode === 'exit1') process.exit(1);
    process.stdout.write(JSON.stringify({ type: 'result', subtype: 'success', is_error: mode === 'envelope-error', result, total_cost_usd: Number(process.env.FAKE_CLAUDE_FETCH_COST ?? 0.002) }) + '\n');
    process.exit(0);
  }
}

let resultsEmitted = 0;
let interrupted = false; // an interrupt was answered: the turn is over, the script skips to the next @wait-user
let lastInit = null; // the last system/init written, re-sent (with the new model) after set_model
const out = (obj) => {
  let line = typeof obj === 'string' ? obj : JSON.stringify(obj);
  try {
    const parsed = typeof obj === 'string' ? JSON.parse(obj) : obj;
    if (parsed && parsed.type === 'result') resultsEmitted++;
    // Like the real claude, a scripted init reports the mode it was started with (--permission-mode), not the mode the
    // capture was recorded in. $FAKE_CLAUDE_KEEP_INIT_MODE=1 keeps the scripted value (an account without Auto).
    if (
      parsed &&
      parsed.type === 'system' &&
      parsed.subtype === 'init' &&
      'permissionMode' in parsed &&
      flag('--permission-mode') &&
      !process.env.FAKE_CLAUDE_KEEP_INIT_MODE
    ) {
      const m = flag('--permission-mode');
      parsed.permissionMode = m === 'manual' ? 'default' : m;
      line = JSON.stringify(parsed);
    }
    if (parsed && parsed.type === 'system' && parsed.subtype === 'init') lastInit = parsed;
  } catch {
    // An @raw invalid line.
  }
  process.stdout.write(line + '\n');
};
// Stream lines are JSON, so there {{CWD}} is JSON-escaped (a Windows path has backslashes); directive
// arguments are plain text and get the raw path.
const fill = (s, json = false) =>
  s
    .replaceAll('{{UUID}}', () => randomUUID())
    .replaceAll('{{SESSION_ID}}', sessionId)
    .replaceAll('{{RESET_AT}}', () => String(Math.floor(Date.now() / 1000) + 2 * 3600))
    .replaceAll('{{PAST_AT}}', () => String(Math.floor(Date.now() / 1000) - 3600))
    .replaceAll('{{OTHER_SESSION_ID}}', OTHER_SESSION_ID)
    .replaceAll('{{MCP_SERVERS}}', process.env.FAKE_CLAUDE_MCP_SERVERS || CAPTURED_MCP_SERVERS)
    .replaceAll('{{MODEL}}', current.model || 'claude-opus-5-5')
    .replaceAll('{{REPLY}}', () => {
      const reply = process.env.FAKE_CLAUDE_REPLY ?? 'Done.';
      return json ? JSON.stringify(reply).slice(1, -1) : reply;
    })
    .replaceAll('{{PERMISSION_MODE}}', current.mode)
    .replaceAll('{{CWD}}', json ? JSON.stringify(process.cwd()).slice(1, -1) : process.cwd());

// stdin: stream-json user messages.
const userQueue = [];
let userWaiter = null;
let stdinClosed = false;
let scriptDone = false;
const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (!line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch {
    return;
  }
  if (msg.type === 'control_request') return control(msg);
  if (msg.type !== 'user') return;
  if (process.env.FAKE_CLAUDE_STDIN_OUT) appendFileSync(process.env.FAKE_CLAUDE_STDIN_OUT, JSON.stringify(msg) + '\n');
  if (userWaiter) {
    const w = userWaiter;
    userWaiter = null;
    w(msg);
  } else if (scriptDone) defaultTurn(msg);
  else userQueue.push(msg);
});
rl.on('close', () => {
  stdinClosed = true;
  if (scriptDone) finish(0);
});
const nextUser = () => (userQueue.length ? Promise.resolve(userQueue.shift()) : new Promise((r) => (userWaiter = r)));

function defaultTurn(msg) {
  const text = msg.message && Array.isArray(msg.message.content) ? msg.message.content.map((b) => b.text).join('') : '';
  out({ type: 'assistant', uuid: randomUUID(), session_id: sessionId, message: { role: 'assistant', content: [{ type: 'text', text: `echo: ${text}` }] } });
  out({ type: 'result', subtype: 'success', is_error: false, session_id: sessionId, result: `echo: ${text}`, total_cost_usd: 0.001 });
}

// ---------- control_request / control_response (shapes from the 2026-11-05 captures) ----------

// initialize's models[] as captured (2.1.318), trimmed to a few entries; extra fields the server must drop included.
const MODELS = [
  { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (recommended)', description: 'Opus 5.5', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'], supportsAutoMode: true, isDefault: true },
  { value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus', description: 'Opus 5.5 for complex work', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'], supportsAutoMode: true },
  { value: 'sonnet', resolvedModel: 'claude-sonnet-5', displayName: 'Sonnet', description: 'Sonnet 5 for everyday tasks', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high'], supportsAutoMode: true },
  { value: 'haiku', resolvedModel: 'claude-haiku-4-5', displayName: 'Haiku', description: 'Haiku 4.5 for quick answers', supportsEffort: false, supportedEffortLevels: [], supportsAutoMode: false },
];
const resolveModel = (m) => {
  const hit = MODELS.find((x) => x.value === m);
  return hit ? hit.resolvedModel : m;
};
const listEnv = (name) => (process.env[name] || '').split(',').map((x) => x.trim()).filter(Boolean);
const toControlMode = (m) => (m === 'manual' ? 'default' : m);
const current = {
  model: flag('--model') ? resolveModel(flag('--model')) : null,
  effort: flag('--effort') || null,
  mode: toControlMode(flag('--permission-mode') || 'default'),
};

function controlAnswer(request) {
  switch (request.subtype) {
    case 'initialize':
      return {
        commands: [{ name: 'context', description: 'Show context usage', argumentHint: '' }],
        output_style: 'default',
        available_output_styles: ['default', 'Explanatory', 'Learning'],
        models: MODELS,
        current_permission_mode: current.mode,
        account: { email: 'dev@example.com', organization: 'Example Org', subscriptionType: 'max' },
        pid: process.pid,
      };
    case 'get_settings':
      return {
        effective: { env: { SECRET_TOKEN: 'do-not-forward' }, permissions: { allow: ['Bash(ls:*)'] }, theme: 'dark' },
        sources: [{ source: 'userSettings', path: '/home/dev/.claude/settings.json' }],
        applied: { effort: current.effort || 'high', ...(current.model ? { model: current.model } : {}) },
      };
    case 'get_context_usage': {
      const totalTokens = 19614 + 1000 * resultsEmitted;
      return {
        totalTokens,
        maxTokens: 1000000,
        rawMaxTokens: 1000000,
        autoCompactThreshold: 967000,
        isAutoCompactEnabled: true,
        percentage: Math.round((totalTokens / 1000000) * 100),
        model: current.model || 'claude-opus-5-5',
        memoryFiles: [{ path: '/home/dev/.claude/CLAUDE.md', tokens: 900 }],
        categories: [
          { name: 'System prompt', tokens: 3100, color: 'promptBorder' },
          { name: 'System tools', tokens: 11800, color: 'inactive' },
          { name: 'MCP tools', tokens: 1200, color: 'cyan_FOR_SUBAGENTS_ONLY' },
          { name: 'Memory files', tokens: 900, color: 'claude' },
          { name: 'Skills', tokens: 600, color: 'warning' },
          { name: 'Messages', tokens: 2014 + 1000 * resultsEmitted, color: 'purple_FOR_SUBAGENTS_ONLY' },
          { name: 'Free space', tokens: 0, color: 'promptBorder', isDeferred: true },
        ],
      };
    }
    case 'interrupt':
      return {};
    case 'set_model':
      current.model = resolveModel(request.model);
      return { model: current.model };
    case 'set_permission_mode':
      current.mode = request.mode;
      return { mode: request.mode };
    case 'apply_flag_settings':
      if (request.settings && request.settings.effortLevel) current.effort = request.settings.effortLevel;
      return {};
    default:
      return null;
  }
}

function control(msg) {
  const request = (msg && msg.request) || {};
  if (process.env.FAKE_CLAUDE_CONTROL_OUT)
    appendFileSync(process.env.FAKE_CLAUDE_CONTROL_OUT, JSON.stringify({ request_id: msg.request_id, request, results: resultsEmitted }) + '\n');
  if (listEnv('FAKE_CLAUDE_CONTROL_SILENT').includes(request.subtype)) return;
  const fail = listEnv('FAKE_CLAUDE_CONTROL_FAIL').includes(request.subtype);
  const answer = fail ? null : controlAnswer(request);
  if (!answer) {
    out({
      type: 'control_response',
      response: { subtype: 'error', request_id: msg.request_id, error: fail ? `Fake failure for ${request.subtype}` : 'Unsupported control request subtype' },
    });
    return;
  }
  out({ type: 'control_response', response: { subtype: 'success', request_id: msg.request_id, response: answer } });
  if (request.subtype === 'interrupt') {
    interrupted = true;
    out({ type: 'user', uuid: randomUUID(), session_id: sessionId, message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } });
    out({ type: 'result', subtype: 'error_during_execution', is_error: true, session_id: sessionId, duration_ms: 10, num_turns: 1, total_cost_usd: 0 });
  }
  if (request.subtype === 'set_model') {
    out({
      type: 'user',
      session_id: sessionId,
      isReplay: true,
      message: { role: 'user', content: `<local-command-stdout>Set model to ${current.model}</local-command-stdout>` },
    });
    if (lastInit) out({ ...lastInit, model: current.model, permissionMode: current.mode });
  }
  if (request.subtype === 'set_permission_mode')
    out({ type: 'system', subtype: 'status', session_id: sessionId, status: null, permissionMode: current.mode });
}

// The MCP server from --mcp-config, started on first @approve, as claude would start it.
let mcp = null;
function startMcp() {
  const [name, server] = Object.entries(mcpConfig.mcpServers)[0];
  const child = spawn(server.command, server.args || [], { env: { ...process.env, ...(server.env || {}) }, stdio: ['pipe', 'pipe', 'inherit'] });
  const pending = new Map();
  let nextId = 1;
  createInterface({ input: child.stdout }).on('line', (line) => {
    const msg = JSON.parse(line);
    const p = pending.get(msg.id);
    if (p) {
      pending.delete(msg.id);
      p(msg);
    }
  });
  const call = (method, params) =>
    new Promise((resolve) => {
      const id = nextId++;
      pending.set(id, resolve);
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    });
  const notify = (method) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method }) + '\n');
  mcp = { name, child, call, notify, ready: null };
  mcp.ready = (async () => {
    const init = await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fake-claude', version: '0' } });
    notify('notifications/initialized');
    const list = await call('tools/list', {});
    return { init, list };
  })();
  return mcp;
}

async function approve(args) {
  if (!mcp) startMcp();
  const handshake = await mcp.ready;
  const res = await mcp.call('tools/call', { name: 'approve', arguments: args });
  let answer = null;
  try {
    answer = JSON.parse(res.result.content[0].text);
  } catch {
    // Recorded as null.
  }
  if (process.env.FAKE_CLAUDE_RELAY_OUT)
    appendFileSync(process.env.FAKE_CLAUDE_RELAY_OUT, JSON.stringify({ args, answer, response: res, handshake }) + '\n');
  const deny = !answer || answer.behavior !== 'allow';
  out({
    type: 'user',
    session_id: sessionId,
    message: {
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: args.tool_use_id,
          is_error: deny,
          content: deny ? (answer && answer.message) || 'denied' : 'ok',
        },
      ],
    },
  });
}

async function requestProject(args) {
  if (!mcp) startMcp();
  const handshake = await mcp.ready;
  const res = await mcp.call('tools/call', { name: 'request_project', arguments: args });
  let answer = null;
  try {
    answer = JSON.parse(res.result.content[0].text);
  } catch {
    // Recorded as null.
  }
  if (process.env.FAKE_CLAUDE_RELAY_OUT)
    appendFileSync(process.env.FAKE_CLAUDE_RELAY_OUT, JSON.stringify({ args, answer, response: res, handshake }) + '\n');
  out({
    type: 'user',
    session_id: sessionId,
    message: {
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: args.tool_use_id, is_error: !answer || answer.result !== 'created', content: JSON.stringify(answer) }],
    },
  });
}

// ---------- background Bash (the side panel's Background tasks) ----------

const bgSessionFile = () => {
  const dir = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects', realpathSync(process.cwd()).replace(/[^a-zA-Z0-9]/g, '-'));
  mkdirSync(dir, { recursive: true });
  return path.join(dir, `${sessionId}.jsonl`);
};
const bgOutputFile = (taskId) => {
  const dir = path.join(realpathSync(os.tmpdir()), 'fake-claude-bg', sessionId, 'tasks');
  mkdirSync(dir, { recursive: true });
  return path.join(dir, `${taskId}.output`);
};
const bgAppend = (obj) => appendFileSync(bgSessionFile(), JSON.stringify({ sessionId, timestamp: new Date().toISOString(), ...obj }) + '\n');

// What a task was called when it started: real Claude's end notification names the task by its description (or its command).
const bgNames = new Map();

function bgStart({ toolUseId, taskId, command, description }) {
  bgNames.set(taskId, description || command || taskId);
  const outputFile = bgOutputFile(taskId);
  writeFileSync(outputFile, 'working\n');
  const input = { command, ...(description ? { description } : {}), run_in_background: true };
  const text = `Command running in background with ID: ${taskId}. Output is being written to: ${outputFile}. You will be notified when it completes. To check interim output, use Read on that file path.`;
  const assistant = { role: 'assistant', content: [{ type: 'tool_use', id: toolUseId, name: 'Bash', input }] };
  const user = { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content: text }] };
  bgAppend({ type: 'assistant', message: assistant });
  bgAppend({ type: 'user', message: user, toolUseResult: { stdout: '', stderr: '', interrupted: false, backgroundTaskId: taskId, backgroundOutputPath: outputFile } });
  out({ type: 'assistant', session_id: sessionId, message: { id: `msg_${toolUseId}`, ...assistant } });
  out({ type: 'user', session_id: sessionId, message: user });
}

function bgEnd({ toolUseId, taskId, exitCode = 0, status }) {
  const outputFile = bgOutputFile(taskId);
  appendFileSync(outputFile, `done\n\n[exited with code ${exitCode}]\n`);
  const st = status ?? (exitCode === 0 ? 'completed' : 'failed');
  const name = bgNames.get(taskId) || taskId;
  const summary = st === 'completed' ? `Background command "${name}" completed (exit code ${exitCode})` : `Background command "${name}" failed with exit code ${exitCode}`;
  const note = `<task-notification>\n<task-id>${taskId}</task-id>\n<tool-use-id>${toolUseId}</tool-use-id>\n<output-file>${outputFile}</output-file>\n<status>${st}</status>\n<summary>${summary}</summary>\n</task-notification>`;
  bgAppend({ type: 'attachment', attachment: { type: 'queued_command', prompt: note, commandMode: 'task-notification' } });
  out({ type: 'user', session_id: sessionId, message: { role: 'user', content: note } });
}

function finish(code) {
  if (mcp) mcp.child.stdin.end();
  process.exit(code);
}

async function main() {
  let scriptName = process.env.FAKE_CLAUDE_SCRIPT || 'normal-turn';
  try {
    const named = process.env.FAKE_CLAUDE_SCRIPT_FILE ? readFileSync(process.env.FAKE_CLAUDE_SCRIPT_FILE, 'utf8').trim() : '';
    if (named) scriptName = named;
  } catch {
    // No such file: the environment's script stands.
  }
  const file = path.join(HERE, 'streams', `${scriptName}.jsonl`);
  const lines = readFileSync(file, 'utf8').split('\n');
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const isUserWait = line === '@wait-user';
    if (interrupted && !isUserWait) continue;
    if (!line.startsWith('@')) {
      out(fill(line, true));
      continue;
    }
    const sp = line.indexOf(' ');
    const cmd = sp < 0 ? line : line.slice(0, sp);
    const rest = sp < 0 ? '' : fill(line.slice(sp + 1));
    switch (cmd) {
      case '@wait-user':
        interrupted = false;
        await nextUser();
        break;
      case '@raw':
        out(rest);
        break;
      case '@stderr':
        process.stderr.write(rest + '\n');
        break;
      case '@sleep':
        await sleep(Number(rest));
        break;
      case '@wait-release':
        while (!interrupted && !existsSync(process.env.FAKE_CLAUDE_RELEASE)) await sleep(20);
        break;
      case '@exit':
        // Let stdout/stderr drain first.
        process.stdout.write('', () => process.stderr.write('', () => process.exit(Number(rest))));
        await new Promise(() => {});
        break;
      case '@hang':
        setInterval(() => {}, 60_000);
        await new Promise(() => {});
        break;
      case '@ignore-sigterm':
        process.on('SIGTERM', () => {});
        break;
      case '@spawn-child': {
        const c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 60000)'], { stdio: 'ignore' });
        record({ child: c.pid });
        break;
      }
      case '@spawn-stubborn-child': {
        // A grandchild that ignores SIGTERM (only SIGKILL ends it), so it outlives a Stop. Waits until the
        // handler is installed, so a Stop right after this can't beat it.
        const c = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); process.stdout.write('ready\\n'); setInterval(() => {}, 60000)"], {
          stdio: ['ignore', 'pipe', 'ignore'],
        });
        await new Promise((resolve) => c.stdout.once('data', resolve));
        c.stdout.destroy();
        c.unref();
        record({ child: c.pid });
        break;
      }
      case '@stage-start': {
        const r = await new Promise((resolve) => {
          const c = spawn(process.env.SHIPLINE_TEST_HOOK_NODE || process.execPath, [path.join(process.cwd(), '.shipline', 'bin', 'stage.mjs'), 'start', '--workflow', 'feature', '--title', rest], {
            stdio: ['ignore', 'pipe', 'pipe'],
          });
          let err = '';
          c.stderr.on('data', (d) => (err += d));
          c.on('close', (code) => resolve({ code, err }));
        });
        if (r.code !== 0) process.stderr.write(`stage start failed: ${r.err}\n`);
        break;
      }
      case '@bg-start':
        bgStart(JSON.parse(rest));
        break;
      case '@bg-end':
        bgEnd(JSON.parse(rest));
        break;
      case '@approve':
        await approve(JSON.parse(rest));
        break;
      case '@request-project':
        await requestProject(JSON.parse(rest));
        break;
      default:
        throw new Error(`fake-claude: unknown directive ${cmd}`);
    }
  }
  scriptDone = true;
  for (const m of userQueue.splice(0)) defaultTurn(m);
  if (stdinClosed) finish(0);
}

main().catch((e) => {
  process.stderr.write(`fake-claude: ${e && e.stack}\n`);
  process.exit(70);
});
