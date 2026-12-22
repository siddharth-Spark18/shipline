// The permission relay: a standalone MCP stdio server that `claude` starts (--mcp-config). It exposes one
// tool, `approve`, and passes each call to the UI server and the developer's answer back. It applies no
// policy: it reads no task progress or config. A folderless chat (the desktop app) also lists `request_project`
// (SHIPLINE_UI_RELAY_TOOLS names it), which goes to its own URL (SHIPLINE_UI_PROJECT_URL) and answers with
// { result: 'created' | 'declined' | 'unavailable' }. A chat in an app repo lists `commit_workflow` instead (it goes to
// SHIPLINE_UI_WORKFLOW_URL; the user sees the files and confirms) and gets back "created PR <url>", "cancelled" or the error.
// Node 20+, no dependencies.
//
// The wait uses node:http with no timeout, because the built-in global request API stops waiting for response
// headers after 300 s and a developer may take longer than that to answer.
import { readFileSync, realpathSync } from 'node:fs';
import http from 'node:http';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

const FALLBACK_PROTOCOL = '2025-06-18';
const UNREACHABLE = { behavior: 'deny', message: 'Shipline UI is not reachable' };

const APPROVE_TOOL = {
  name: 'approve',
  description: 'Asks the developer in the Shipline UI whether a tool call may run.',
  inputSchema: {
    type: 'object',
    properties: {
      tool_name: { type: 'string' },
      input: { type: 'object' },
      tool_use_id: { type: 'string' },
    },
    required: ['tool_name', 'input'],
  },
};

const REQUEST_PROJECT_TOOL = {
  name: 'request_project',
  description:
    'Asks the user to create a project folder for this conversation, in a place they choose, when the work needs files or code. Returns { result: "created" | "declined" | "unavailable" }.',
  inputSchema: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'A short folder name for the project' },
      reason: { type: 'string', description: 'One sentence on why the work needs files' },
    },
    required: ['name', 'reason'],
  },
};

const COMMIT_WORKFLOW_TOOL = {
  name: 'commit_workflow',
  description:
    'Asks the user to commit the Shipline workflow to this repo, so teammates who use Claude Code in a terminal get it too. The user sees the files first and confirms; the workflow goes on a branch and a pull request. Returns "created PR <url>", "cancelled", or the error.',
  inputSchema: { type: 'object', properties: {} },
};

const UNAVAILABLE = { result: 'unavailable' };

// The tools this relay lists: `approve` always, `request_project` or `commit_workflow` when SHIPLINE_UI_RELAY_TOOLS names it.
const toolNames = (env = process.env) =>
  String(env.SHIPLINE_UI_RELAY_TOOLS || 'approve')
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);

function packageVersion() {
  try {
    return JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version;
  } catch {
    return '0.0.0';
  }
}

// node:http options for the POST to the UI: the secret header, no Origin header, no timeout. Exported so a
// test can inspect them.
export function relayRequestOptions(url, secret, contentLength) {
  const u = new URL(url);
  const headers = { 'Content-Type': 'application/json', 'X-Shipline-Relay': secret };
  if (contentLength !== undefined) headers['Content-Length'] = contentLength;
  return {
    method: 'POST',
    hostname: u.hostname,
    port: u.port,
    path: u.pathname + u.search,
    headers,
    timeout: 0,
  };
}

// POSTs the approve arguments; resolves with the answer, or a deny when the UI can't be reached.
export function askUi(
  args,
  url = process.env.SHIPLINE_UI_RELAY_URL,
  secret = process.env.SHIPLINE_UI_RELAY_SECRET,
) {
  return new Promise((resolve) => {
    if (!url || !secret) return resolve(UNREACHABLE);
    let body;
    let options;
    try {
      body = JSON.stringify(args);
      options = relayRequestOptions(url, secret, Buffer.byteLength(body));
    } catch {
      return resolve(UNREACHABLE);
    }
    const req = http.request(options, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        try {
          const answer = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (res.statusCode === 200 && answer && typeof answer.behavior === 'string')
            return resolve(answer);
        } catch {
          // Falls through to the deny below.
        }
        resolve({
          behavior: 'deny',
          message: `Shipline UI refused the request (HTTP ${res.statusCode})`,
        });
      });
      res.on('error', () => resolve(UNREACHABLE));
    });
    req.setTimeout(0);
    req.on('error', () => resolve(UNREACHABLE));
    req.end(body);
  });
}

// POSTs the request_project arguments; resolves with { result }, 'unavailable' when the UI can't be reached.
export function askProject(
  args,
  url = process.env.SHIPLINE_UI_PROJECT_URL,
  secret = process.env.SHIPLINE_UI_RELAY_SECRET,
) {
  return new Promise((resolve) => {
    if (!url || !secret) return resolve(UNAVAILABLE);
    let body;
    let options;
    try {
      body = JSON.stringify(args);
      options = relayRequestOptions(url, secret, Buffer.byteLength(body));
    } catch {
      return resolve(UNAVAILABLE);
    }
    const req = http.request(options, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        try {
          const answer = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          if (res.statusCode === 200 && answer && typeof answer.result === 'string')
            return resolve(answer);
        } catch {
          // Falls through to unavailable below.
        }
        resolve(UNAVAILABLE);
      });
      res.on('error', () => resolve(UNAVAILABLE));
    });
    req.setTimeout(0);
    req.on('error', () => resolve(UNAVAILABLE));
    req.end(body);
  });
}

// POSTs the commit_workflow call; resolves with { result, prUrl?, message? }, 'unavailable' when the UI can't be reached.
export function askWorkflow(
  args,
  url = process.env.SHIPLINE_UI_WORKFLOW_URL,
  secret = process.env.SHIPLINE_UI_RELAY_SECRET,
) {
  return askProject(args, url, secret);
}

// What the commit_workflow tool answers Claude with.
export function workflowText(answer) {
  const a = answer && typeof answer === 'object' ? answer : {};
  if (a.result === 'created') return a.prUrl ? `created PR ${a.prUrl}` : a.message || 'created';
  if (a.result === 'cancelled') return 'cancelled';
  return a.message || 'The workflow could not be committed from here.';
}

const reply = (id, result) => ({ jsonrpc: '2.0', id, result });
const failure = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });

// One JSON-RPC message in, the response out (null for a notification).
export async function handleMessage(
  msg,
  ask = askUi,
  askAboutProject = askProject,
  askAboutWorkflow = askWorkflow,
) {
  if (!msg || typeof msg !== 'object' || Array.isArray(msg))
    return failure(null, -32600, 'Invalid Request');
  const hasId = msg.id !== undefined && msg.id !== null;
  switch (msg.method) {
    case 'initialize':
      return reply(msg.id, {
        protocolVersion: (msg.params && msg.params.protocolVersion) || FALLBACK_PROTOCOL,
        capabilities: { tools: {} },
        serverInfo: { name: 'shipline_ui', version: packageVersion() },
      });
    case 'notifications/initialized':
      return null;
    case 'ping':
      return hasId ? reply(msg.id, {}) : null;
    case 'tools/list':
      return reply(msg.id, {
        tools: [
          APPROVE_TOOL,
          ...(toolNames().includes('request_project') ? [REQUEST_PROJECT_TOOL] : []),
          ...(toolNames().includes('commit_workflow') ? [COMMIT_WORKFLOW_TOOL] : []),
        ],
      });
    case 'tools/call': {
      const p = msg.params || {};
      if (p.name === 'request_project' && toolNames().includes('request_project')) {
        const answer = await askAboutProject(p.arguments || {});
        return reply(msg.id, { content: [{ type: 'text', text: JSON.stringify(answer) }] });
      }
      if (p.name === 'commit_workflow' && toolNames().includes('commit_workflow')) {
        const answer = await askAboutWorkflow(p.arguments || {});
        const fine = answer && (answer.result === 'created' || answer.result === 'cancelled');
        return reply(msg.id, {
          content: [{ type: 'text', text: workflowText(answer) }],
          ...(fine ? {} : { isError: true }),
        });
      }
      if (p.name !== 'approve') return failure(msg.id, -32602, `Unknown tool: ${p.name}`);
      const answer = await ask(p.arguments || {});
      return reply(msg.id, { content: [{ type: 'text', text: JSON.stringify(answer) }] });
    }
    default:
      return hasId ? failure(msg.id, -32601, `Method not found: ${msg.method}`) : null;
  }
}

function main() {
  const write = (m) => process.stdout.write(JSON.stringify(m) + '\n');
  const rl = createInterface({ input: process.stdin });
  rl.on('line', (line) => {
    if (!line.trim()) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      return write(failure(null, -32700, 'Parse error'));
    }
    handleMessage(msg).then(
      (res) => res && write(res),
      () => write(failure(msg && msg.id !== undefined ? msg.id : null, -32603, 'Internal error')),
    );
  });
  rl.on('close', () => process.exit(0));
}

// Run as a server only when started directly, so a test can import relayRequestOptions.
try {
  if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href)
    main();
} catch {
  // Not started directly.
}
