// Pending permission prompts, the relay endpoint and the per-spawn MCP config. The relay applies no policy:
// hooks run before the permission prompt, so a `block` denial never gets here. Node 20+, no dependencies.
import crypto from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { safeEqual } from './auth.mjs';
import { HttpError, laptopOnly } from './http.mjs';
import { appendAllowRule, ruleFor, splitRule } from './local-settings.mjs';
import { log } from './log.mjs';
import { HANDOVER_FILE } from './fresh-chat.mjs';
import { DENY_MESSAGE } from './tool-stops.mjs';
import { getChat, uiStateDir } from './sessions.mjs';
import { stateDir } from '../store.mjs';
import {
  commandsLib,
  markNewCommands,
  recordCommandsApproval,
  revokeCommandsApproval,
  storeTaskDir,
  taskCommands,
} from './tasks.mjs';
import { AUTO_ALLOWED_TOOLS } from './scratch-chats.mjs';
import { FIXED_QUESTIONS as PACKAGED_FIXED_QUESTIONS } from '../../templates/shipline/bin/lib.mjs';
import {
  COMMAND_MAX_LENGTH,
  commandProblem,
  hasCommittedShipline,
  readMachineData,
  setMachineCommands,
} from '../machine.mjs';

// How long a prompt waits for the developer: 25 minutes.
// Checked in the claude 2.1.331 binary (not with a live 30-minute call): a stdio MCP server's tool call has no
// wall-clock limit but MCP_TOOL_TIMEOUT (default about 28 hours; claude.mjs sets it above this), and the call is also
// cut after a stdio idle timeout of 30 minutes (CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT). The relay sends nothing while it
// waits, so the wait stays well under 30 minutes.
export const PROMPT_TIMEOUT_MS = 1_500_000;

// Claude Code reads `updatedPermissions` in a permission-prompt tool's allow answer (2.1.331: the answer's schema has
// `updatedPermissions: PermissionUpdate[]`, an `addRules` entry with destination `session` lasts for the chat's
// session). Checked in the binary, not with a live call; if a Claude Code ever stops honouring it, set this to false and
// the cards stop offering "Allow for this chat".
export const ALLOW_FOR_CHAT_SUPPORTED = true;

const REASON_LIMIT = 2000;

export { DENY_MESSAGE };
// Verified 2026-11-04 (claude 2.1.317): AskUserQuestion arrives here and is answered through updatedInput.answers.
export const ASK_USER_QUESTION = 'AskUserQuestion';
const MCP_SERVER_NAME = 'shipline_ui';
const RELAY_PATH = fileURLToPath(new URL('./relay.mjs', import.meta.url));

export const timeoutMessage = (ms) =>
  `No answer within ${Number((ms / 60_000).toFixed(2))} minutes`;

const DECISIONS = ['allow', 'allow_chat', 'allow_repo', 'deny'];
// The tool a folderless chat calls to ask for a project folder (relay.mjs), and what a card of that kind is.
export const REQUEST_PROJECT = 'request_project';
// The tool an app repo chat calls to commit the workflow to the repo (relay.mjs), and what a card of that kind is. The card is
// the user's approval, so the permission relay answers the call itself (relayHandler).
export const COMMIT_WORKFLOW = 'commit_workflow';
export const COMMIT_WORKFLOW_TOOL = `mcp__shipline_ui__${COMMIT_WORKFLOW}`;
// The tool an app repo chat calls to propose the project's commands (relay.mjs), and what a card of that kind is ('commands').
// Like commit_workflow, the card is the user's approval, so the permission relay lets the call through itself.
export const PROPOSE_COMMANDS = 'propose_commands';
export const PROPOSE_COMMANDS_TOOL = `mcp__shipline_ui__${PROPOSE_COMMANDS}`;
// The tool an app chat calls to have the developer approve QA's test commands on one card (relay.mjs), and what a card of that
// kind is ('qa-commands'). The card is the approval, so the permission relay lets the call through itself. Nothing is approved
// before the developer presses Run them (or the chat runs in Auto mode: then the server records it, see qaCommandsRequestHandler).
export const REQUEST_TEST_RUN = 'request_test_run';
export const REQUEST_TEST_RUN_TOOL = `mcp__shipline_ui__${REQUEST_TEST_RUN}`;
// The tool an app chat calls at the start of Verify to offer a fresh chat (relay.mjs); its card is of kind 'fresh-chat'.
export const OFFER_FRESH_CHAT = 'offer_fresh_chat';
export const OFFER_FRESH_CHAT_TOOL = `mcp__shipline_ui__${OFFER_FRESH_CHAT}`;
const COMMAND_KEYS = ['test', 'lint', 'build', 'dev', 'qa'];
const NAME_HINT_LIMIT = 200;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// The timeout from SHIPLINE_UI_PROMPT_TIMEOUT_MS (a test override), or the default. The server reads it once when it
// starts, because repo contexts are created lazily, long after the environment it was started in may have changed.
export function promptTimeoutFromEnv() {
  const n = Number(process.env.SHIPLINE_UI_PROMPT_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 ? n : PROMPT_TIMEOUT_MS;
}

export function createPrompts(app) {
  const timeoutMs = app.promptTimeoutMs || promptTimeoutFromEnv();
  const root = app.repo.root;
  const pending = new Map(); // id -> prompt
  const secrets = new Map(); // chatId -> this spawn's secret
  const denied = []; // prompts the developer denied on a card, for the "You denied" notice

  // 'plan' | 'commit' when an AskUserQuestion is one of Shipline's two fixed questions, by exact text, as the repo's own
  // vendored lib.mjs defines them (the packaged copy when it doesn't export them); else null. The UI only reads this.
  function fixedKindOf(p) {
    if (p.tool !== ASK_USER_QUESTION) return null;
    const questions = p.input && p.input.questions;
    const text = Array.isArray(questions) && questions[0] ? questions[0].question : null;
    if (typeof text !== 'string') return null;
    const fixed = (app.repo.lib && app.repo.lib.FIXED_QUESTIONS) || PACKAGED_FIXED_QUESTIONS;
    for (const kind of ['plan', 'commit'])
      if (fixed[kind] && fixed[kind].question === text) return kind;
    return null;
  }

  // `rule` is what "Allow for this chat" and "Always allow in this repo" would remember (null: not offered).
  // A "Create a project" card (a folderless chat) is a prompt of kind 'project': `offer` is true when the header button
  // opened it, so no Claude call waits on it.
  const cardView = (p, kind, offer) => ({
    kind,
    offer,
    fixed: null,
    id: p.id,
    chatId: p.chatId,
    tool: p.tool,
    input: p.input,
    expiresAt: p.expiresAt,
    allowForChat: false,
    rule: null,
  });
  // A "Commit the workflow" card (an app repo chat) is a prompt of kind 'workflow-export'; a "Commands for this project" card
  // is one of kind 'commands'.
  const view = (p) =>
    p.kind === 'workflow-export'
      ? cardView(p, 'workflow-export', false)
      : p.kind === 'commands' || p.kind === 'qa-commands' || p.kind === 'fresh-chat'
        ? cardView(p, p.kind, false)
        : p.kind === 'project'
          ? cardView(p, 'project', p.offer)
          : {
              fixed: fixedKindOf(p),
              id: p.id,
              chatId: p.chatId,
              tool: p.tool,
              input: p.input,
              expiresAt: p.expiresAt,
              allowForChat: ALLOW_FOR_CHAT_SUPPORTED,
              rule: ruleFor(p.tool, p.input),
              askedBy: p.askedBy || null,
            };

  // What a prompt's waiting caller gets when nobody answers it: a permission denial, `declined` for a project, commands or test
  // commands card, `continue` for a fresh-chat card, `cancelled` for a workflow card.
  const refusal = (p, message) =>
    p.kind === 'project' || p.kind === 'commands' || p.kind === 'qa-commands'
      ? { result: 'declined' }
      : p.kind === 'fresh-chat'
        ? { result: 'continue' }
        : p.kind === 'workflow-export'
          ? { result: 'cancelled' }
          : { behavior: 'deny', message };

  // Pending prompts are sent again on every SSE connect, so reloading the tab doesn't lose them.
  app.hub.onConnect((reply) => {
    for (const p of pending.values()) reply('prompt', view(p));
  });

  function settle(p, outcome, answer) {
    if (!pending.delete(p.id)) return;
    clearTimeout(p.timer);
    if (outcome === 'deny' && p.byUser) {
      denied.push({ chatId: p.chatId, toolUseId: p.toolUseId, tool: p.tool, used: false });
      if (denied.length > 200) denied.shift();
    }
    log('prompt-resolved', { id: p.id, chatId: p.chatId, tool: p.tool, outcome });
    p.resolve(answer);
    app.hub.send('prompt-resolved', { id: p.id, outcome });
    if (app.changed) app.changed();
  }

  function chatForSecret(supplied) {
    for (const [chatId, secret] of secrets) if (safeEqual(supplied, secret)) return chatId;
    return null;
  }

  function relayHandler({ req, res, body }) {
    // Defence in depth: auth.check has already refused any Origin.
    if (req.headers.origin !== undefined)
      throw new HttpError(403, 'bad-origin', 'Origin not allowed');
    const supplied = req.headers['x-shipline-relay'];
    const chatId = typeof supplied === 'string' && supplied ? chatForSecret(supplied) : null;
    if (!chatId) throw new HttpError(403, 'bad-secret', 'Wrong relay secret');
    if (!isObject(body) || typeof body.tool_name !== 'string' || !body.tool_name)
      throw new HttpError(400, 'bad-request', 'tool_name is required');
    if (body.input !== undefined && !isObject(body.input))
      throw new HttpError(400, 'bad-request', 'input must be an object');
    if (body.tool_use_id !== undefined && typeof body.tool_use_id !== 'string')
      throw new HttpError(400, 'bad-request', 'tool_use_id must be a string');

    // A folderless chat: its web tools and request_project never raise a card (Claude Code may ignore the allow rules
    // in the settings file when the folder isn't trusted, so the relay answers itself).
    if (app.projectMode === 'scratch' && AUTO_ALLOWED_TOOLS.includes(body.tool_name))
      return { behavior: 'allow', updatedInput: body.input || {} };

    // An app repo chat's commit_workflow call: the card it opens is the approval.
    if (app.projectMode === 'machine' && body.tool_name === COMMIT_WORKFLOW_TOOL)
      return { behavior: 'allow', updatedInput: body.input || {} };

    // Likewise propose_commands: its card is the approval, and nothing is saved before the user presses Save.
    if (app.projectMode === 'machine' && body.tool_name === PROPOSE_COMMANDS_TOOL)
      return { behavior: 'allow', updatedInput: body.input || {} };

    // The two tools of a chat with a project (never a folderless chat): their cards are the approval, so nothing asks first.
    if (
      app.projectMode !== 'scratch' &&
      (body.tool_name === REQUEST_TEST_RUN_TOOL || body.tool_name === OFFER_FRESH_CHAT_TOOL)
    )
      return { behavior: 'allow', updatedInput: body.input || {} };

    return new Promise((resolve) => {
      const p = {
        id: crypto.randomUUID(),
        chatId,
        tool: body.tool_name,
        input: body.input || {},
        toolUseId: body.tool_use_id || null,
        askedBy: guardAsk(chatId, body.tool_use_id),
        expiresAt: Date.now() + timeoutMs,
        byUser: false,
        resolve,
        timer: null,
      };
      p.timer = setTimeout(
        () => settle(p, 'timeout', { behavior: 'deny', message: timeoutMessage(timeoutMs) }),
        timeoutMs,
      );
      pending.set(p.id, p);
      log('prompt', { id: p.id, chatId, tool: p.tool, toolUseId: p.toolUseId });
      if (app.hub.size() === 0)
        console.log(
          `Shipline UI: Claude is waiting for a permission answer (${p.tool}). Open the UI to answer.`,
        );
      app.hub.send('prompt', view(p));
      if (app.changed) app.changed();
      // The relay went away (claude was killed): drop the card.
      res.on('close', () =>
        settle(p, 'deny', { behavior: 'deny', message: 'The request was cancelled' }),
      );
    });
  }

  function answerHandler({ params, body }) {
    const p = pending.get(params.id);
    if (!p) throw new HttpError(404, 'not-found', 'No such prompt, or it is already resolved');
    if (!isObject(body) || !DECISIONS.includes(body.decision))
      throw new HttpError(
        400,
        'bad-request',
        'decision must be "allow", "allow_chat", "allow_repo" or "deny"',
      );
    if (body.answers !== undefined && !isObject(body.answers))
      throw new HttpError(400, 'bad-request', 'answers must be an object');
    if (body.message !== undefined && typeof body.message !== 'string')
      throw new HttpError(400, 'bad-request', 'message must be a string');
    if (p.kind === 'workflow-export') {
      // The card is answered here only with "Cancel"; the export itself is POST /api/workflow-export.
      if (body.decision !== 'deny')
        throw new HttpError(
          400,
          'bad-request',
          'A workflow card is answered with deny or by the export',
        );
      settle(p, 'declined', { result: 'cancelled' });
      return { ok: true };
    }
    if (p.kind === 'commands') {
      // The card is answered here only with "Not now"; Save is POST /api/commands/answer.
      if (body.decision !== 'deny')
        throw new HttpError(400, 'bad-request', 'A commands card is answered with deny or saved');
      settle(p, 'declined', { result: 'declined' });
      return { ok: true };
    }
    if (p.kind === 'qa-commands' || p.kind === 'fresh-chat') {
      // The card is answered here only with "Not yet" / "Not now"; the other button is its own route (the approval re-checks the
      // list, the fresh chat starts a handover).
      if (body.decision !== 'deny')
        throw new HttpError(400, 'bad-request', 'This card is answered on its own buttons');
      settle(p, 'declined', refusal(p));
      return { ok: true };
    }
    if (p.kind === 'project') {
      // The card is answered here only with "Not now"; Create is POST /api/project/create.
      if (body.decision !== 'deny')
        throw new HttpError(400, 'bad-request', 'A project card is answered with deny or created');
      settle(p, 'declined', { result: 'declined' });
      return { ok: true };
    }
    if (body.decision === 'deny') {
      p.byUser = true;
      const reason = (body.message || '').trim().slice(0, REASON_LIMIT);
      settle(p, 'deny', { behavior: 'deny', message: reason || DENY_MESSAGE });
      return { ok: true };
    }
    const updatedInput =
      p.tool === ASK_USER_QUESTION && body.answers
        ? { ...p.input, answers: body.answers }
        : p.input;
    const answer = { behavior: 'allow', updatedInput };
    if (body.decision !== 'allow') {
      const rule = ruleFor(p.tool, p.input);
      if (!rule)
        throw new HttpError(
          400,
          'no-rule',
          'There is no permission rule to remember for this call.',
        );
      if (body.decision === 'allow_chat' && !ALLOW_FOR_CHAT_SUPPORTED)
        throw new HttpError(
          400,
          'not-supported',
          'This Claude Code cannot allow a tool for one chat.',
        );
      // Repo first: when the file can't be written the error goes back and the prompt stays pending.
      if (body.decision === 'allow_repo') appendAllowRule(root, rule);
      if (ALLOW_FOR_CHAT_SUPPORTED)
        answer.updatedPermissions = [
          { type: 'addRules', rules: [splitRule(rule)], behavior: 'allow', destination: 'session' },
        ];
    }
    settle(p, 'allow', answer);
    return { ok: true };
  }

  // ----- the "Create a project" card (folderless chats) -----

  function projectPending(chatId) {
    return [...pending.values()].find((p) => p.kind === 'project' && p.chatId === chatId) || null;
  }

  function openProjectCard({ chatId, name, reason, toolUseId, offer, resolve }) {
    const p = {
      id: crypto.randomUUID(),
      chatId,
      kind: 'project',
      tool: REQUEST_PROJECT,
      input: { name, reason },
      toolUseId: toolUseId || null,
      offer,
      expiresAt: Date.now() + timeoutMs,
      byUser: false,
      resolve,
      timer: null,
    };
    p.timer = setTimeout(() => settle(p, 'timeout', refusal(p)), timeoutMs);
    pending.set(p.id, p);
    log('prompt', { id: p.id, chatId, tool: p.tool, toolUseId: p.toolUseId });
    app.hub.send('prompt', view(p));
    if (app.changed) app.changed();
    return p;
  }

  const textOf = (v, limit = NAME_HINT_LIMIT) =>
    typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, limit) : '';

  // POST /api/project/request (the relay's request_project call): holds a project card until it is answered. A card the
  // header button opened is replaced by this one, which has a call waiting on it.
  function projectRequestHandler({ req, res, body }) {
    if (req.headers.origin !== undefined)
      throw new HttpError(403, 'bad-origin', 'Origin not allowed');
    const supplied = req.headers['x-shipline-relay'];
    const chatId = typeof supplied === 'string' && supplied ? chatForSecret(supplied) : null;
    if (!chatId) throw new HttpError(403, 'bad-secret', 'Wrong relay secret');
    if (app.projectMode !== 'scratch') return { result: 'unavailable' };
    const b = isObject(body) ? body : {};
    return new Promise((resolve) => {
      const old = projectPending(chatId);
      if (old) settle(old, 'replaced', refusal(old));
      const p = openProjectCard({
        chatId,
        name: textOf(b.name),
        reason: textOf(b.reason),
        toolUseId: typeof b.tool_use_id === 'string' ? b.tool_use_id : null,
        offer: false,
        resolve,
      });
      // The relay went away (claude was killed): drop the card.
      res.on('close', () => settle(p, 'declined', refusal(p)));
    });
  }

  // POST /api/project/offer (the header button): opens the card with the chat's title as the name. Nothing waits on it.
  function projectOfferHandler({ body }) {
    const chatId = app.scratchChatId;
    const existing = projectPending(chatId);
    if (existing) return { id: existing.id };
    const b = isObject(body) ? body : {};
    const p = openProjectCard({
      chatId,
      name: textOf(b.name),
      reason: '',
      toolUseId: null,
      offer: true,
      resolve: () => {},
    });
    return { id: p.id };
  }

  // ----- the "Commit the workflow" card (app repo chats) -----

  function workflowPending(chatId) {
    return (
      [...pending.values()].find((p) => p.kind === 'workflow-export' && p.chatId === chatId) || null
    );
  }

  // POST /api/workflow-export/request (the relay's commit_workflow call): holds a card that opens the export dialog until
  // the export ends or the user cancels. The answer is { result: 'created' | 'cancelled' | 'error' | 'unavailable' }.
  function workflowRequestHandler({ req, res }) {
    if (req.headers.origin !== undefined)
      throw new HttpError(403, 'bad-origin', 'Origin not allowed');
    const supplied = req.headers['x-shipline-relay'];
    const chatId = typeof supplied === 'string' && supplied ? chatForSecret(supplied) : null;
    if (!chatId) throw new HttpError(403, 'bad-secret', 'Wrong relay secret');
    if (app.projectMode !== 'machine') return { result: 'unavailable' };
    return new Promise((resolve) => {
      const old = workflowPending(chatId);
      if (old) settle(old, 'replaced', refusal(old));
      const p = {
        id: crypto.randomUUID(),
        chatId,
        kind: 'workflow-export',
        tool: COMMIT_WORKFLOW,
        input: {},
        toolUseId: null,
        expiresAt: Date.now() + timeoutMs,
        byUser: false,
        resolve,
        timer: null,
      };
      p.timer = setTimeout(() => settle(p, 'timeout', refusal(p)), timeoutMs);
      pending.set(p.id, p);
      log('prompt', { id: p.id, chatId, tool: p.tool, toolUseId: null });
      app.hub.send('prompt', view(p));
      if (app.changed) app.changed();
      // The relay went away (claude was killed): drop the card.
      res.on('close', () => settle(p, 'declined', refusal(p)));
    });
  }

  // ----- the "Commands for this project" card (app repo chats) -----

  function commandsPending(chatId) {
    return [...pending.values()].find((p) => p.kind === 'commands' && p.chatId === chatId) || null;
  }

  // The card's own refusal of a value: 400 with the field and the reason in the details.
  const badCommand = (field, message) =>
    new HttpError(400, 'bad-command', message, { field, message });

  // POST /api/commands/request (the relay's propose_commands call): checks the proposal (one line, at most 500 characters,
  // the QA command against the guardrails), then holds a card until it is saved or declined. No card is shown for a bad
  // proposal: Claude gets { result: 'error', message }. Nothing is saved here. The answer is { result: 'saved', commands },
  // { result: 'declined' }, { result: 'error', message } or { result: 'unavailable' }.
  function commandsRequestHandler({ req, res, body }) {
    if (req.headers.origin !== undefined)
      throw new HttpError(403, 'bad-origin', 'Origin not allowed');
    const supplied = req.headers['x-shipline-relay'];
    const chatId = typeof supplied === 'string' && supplied ? chatForSecret(supplied) : null;
    if (!chatId) throw new HttpError(403, 'bad-secret', 'Wrong relay secret');
    if (app.projectMode !== 'machine') return { result: 'unavailable' };
    if (hasCommittedShipline(root))
      return {
        result: 'unavailable',
        message:
          "This project's commands are in its committed .shipline/config.yml and are changed in Setup, not on a card. Say which commands are missing and go on.",
      };
    const b = isObject(body) ? body : {};
    const proposed = {};
    for (const key of COMMAND_KEYS) {
      if (b[key] === undefined || b[key] === null) continue;
      if (typeof b[key] !== 'string')
        return { result: 'error', message: `The ${key} command must be text.` };
      const value = b[key].trim();
      if (!value) continue;
      const problem = commandProblem(root, key, value);
      if (problem)
        return { result: 'error', message: `The ${key} command was refused. ${problem}` };
      proposed[key] = value;
    }
    if (!Object.keys(proposed).length)
      return {
        result: 'error',
        message: `Propose at least one command (one line, at most ${COMMAND_MAX_LENGTH} characters).`,
      };
    const saved = readMachineData(root).commands;
    const current = Object.fromEntries(COMMAND_KEYS.map((k) => [k, saved[k] || '']));
    return new Promise((resolve) => {
      const old = commandsPending(chatId);
      if (old) settle(old, 'replaced', refusal(old));
      const p = {
        id: crypto.randomUUID(),
        chatId,
        kind: 'commands',
        tool: PROPOSE_COMMANDS,
        input: { reason: textOf(b.reason, 400), commands: proposed, current },
        toolUseId: null,
        expiresAt: Date.now() + timeoutMs,
        byUser: false,
        resolve,
        timer: null,
      };
      p.timer = setTimeout(() => settle(p, 'timeout', refusal(p)), timeoutMs);
      pending.set(p.id, p);
      log('prompt', { id: p.id, chatId, tool: p.tool, toolUseId: null });
      app.hub.send('prompt', view(p));
      if (app.changed) app.changed();
      // The relay went away (claude was killed): drop the card.
      res.on('close', () => settle(p, 'declined', refusal(p)));
    });
  }

  // POST /api/commands/answer: { promptId, action: 'save', commands } or { promptId, action: 'decline' }. Save stores what the
  // card's fields hold now (never the original proposal), only from this computer; an emptied field keeps what is saved. A value
  // that is refused answers 400 bad-command and the card stays open. Decline is also allowed from a paired phone.
  function commandsAnswerHandler({ body, who }) {
    if (!isObject(body) || typeof body.promptId !== 'string')
      throw new HttpError(400, 'bad-request', 'promptId is required');
    if (body.action !== 'save' && body.action !== 'decline')
      throw new HttpError(400, 'bad-request', 'action must be "save" or "decline"');
    const p = pending.get(body.promptId);
    if (!p || p.kind !== 'commands')
      throw new HttpError(404, 'not-found', 'No such card, or it is already answered');
    if (body.action === 'decline') {
      settle(p, 'declined', { result: 'declined' });
      return { ok: true };
    }
    laptopOnly(who);
    if (!isObject(body.commands))
      throw new HttpError(400, 'bad-request', 'commands must be an object');
    const first = Object.keys(p.input.commands)[0] || COMMAND_KEYS[0];
    const commands = {};
    for (const [key, raw] of Object.entries(body.commands)) {
      if (!COMMAND_KEYS.includes(key))
        throw badCommand(key, 'This is not a command Shipline knows.');
      if (typeof raw !== 'string') throw badCommand(key, 'It must be text.');
      const value = raw.trim();
      if (!value) continue; // an emptied field keeps what is saved
      const problem = commandProblem(root, key, value);
      if (problem) throw badCommand(key, problem);
      commands[key] = value;
    }
    if (!Object.keys(commands).length) throw badCommand(first, 'Enter at least one command.');
    setMachineCommands(root, { commands });
    if (app.repo.reloadConfig) app.repo.reloadConfig();
    log('commands-saved', { chatId: p.chatId, keys: Object.keys(commands) });
    settle(p, 'saved', { result: 'saved', commands });
    return { ok: true };
  }

  // ----- the "Run these test commands?" card and the fresh-chat offer (chats of a project) -----

  // The chat a relay call comes from: no Origin, and the per-spawn secret. Never the body.
  function chatOfRelay(req) {
    if (req.headers.origin !== undefined)
      throw new HttpError(403, 'bad-origin', 'Origin not allowed');
    const supplied = req.headers['x-shipline-relay'];
    const chatId = typeof supplied === 'string' && supplied ? chatForSecret(supplied) : null;
    if (!chatId) throw new HttpError(403, 'bad-secret', 'Wrong relay secret');
    return chatId;
  }

  // The task folder this chat is on now: its session state (written by stage.mjs), else its entry in sessions.json.
  function chatTaskDir(chatId) {
    try {
      const j = JSON.parse(readFileSync(path.join(stateDir(root), `${chatId}.json`), 'utf8'));
      if (j && typeof j.task_dir === 'string' && j.task_dir) return j.task_dir;
    } catch {
      // No state file: the chat has no task yet.
    }
    const entry = getChat(root, chatId);
    return entry && typeof entry.task_dir === 'string' ? entry.task_dir : null;
  }

  // Why a permission card is there, when a Shipline guardrail asked for it: { kind: 'rail' | 'protected', id }, else null. The guard
  // hook records its last decision per session; only the record of this very call counts.
  function guardAsk(chatId, toolUseId) {
    if (!toolUseId) return null;
    try {
      const d = JSON.parse(
        readFileSync(path.join(stateDir(root), `${chatId}.decision.json`), 'utf8'),
      );
      if (d.toolUseId !== toolUseId || d.decision !== 'ask' || typeof d.id !== 'string')
        return null;
      return d.kind === 'rail' || d.kind === 'protected' ? { kind: d.kind, id: d.id } : null;
    } catch {
      return null; // no record: Claude Code itself asked
    }
  }

  const cardOf = (kind, chatId) =>
    [...pending.values()].find((p) => p.kind === kind && p.chatId === chatId) || null;

  // Opens a card of `kind` for the chat (a card of that kind that is open is settled as replaced) and holds the call until
  // it is answered. `extra` is kept on the prompt for the answer route.
  function holdCard({ chatId, kind, tool, input, extra, res, resolve }) {
    const old = cardOf(kind, chatId);
    if (old) settle(old, 'replaced', refusal(old));
    const p = {
      id: crypto.randomUUID(),
      chatId,
      kind,
      tool,
      input,
      ...extra,
      toolUseId: null,
      expiresAt: Date.now() + timeoutMs,
      byUser: false,
      resolve,
      timer: null,
    };
    p.timer = setTimeout(() => settle(p, 'timeout', refusal(p)), timeoutMs);
    pending.set(p.id, p);
    log('prompt', { id: p.id, chatId, tool: p.tool, toolUseId: null });
    app.hub.send('prompt', view(p));
    if (app.changed) app.changed();
    // The relay went away (claude was killed): drop the card.
    res.on('close', () => settle(p, 'declined', refusal(p)));
    return p;
  }

  // POST /api/qa-commands/request (the relay's request_test_run call, relay secret only). The server finds the chat's task from its
  // session state and reads test-cases.json itself: Claude never supplies the list. Answers { result: 'approved', count } (the user
  // approved exactly this list before, or the chat runs in Auto mode: then the server records it), { result: 'declined' },
  // { result: 'changed' }, { result: 'error', message } or { result: 'unavailable' }. Otherwise any earlier approval is replaced by
  // "Not yet" (so the runner refuses while the card is open) and the card holds the call.
  function qaCommandsRequestHandler({ req, res }) {
    const chatId = chatOfRelay(req);
    if (app.projectMode === 'scratch') return { result: 'unavailable' };
    const c = commandsLib(app);
    if (!c) return { result: 'unavailable' };
    const t = taskCommands(app, chatTaskDir(chatId));
    if (!t.ok) return { result: 'error', message: t.message };
    const count = t.lines.length;
    // Approved by the user for exactly this list (a record Auto mode made doesn't count: the runner is given no session here).
    if (c.lib.commandsApproval(t.manifest, t.cases).ok) return { result: 'approved', count };
    try {
      // Auto mode: Claude may already run these commands there without asking, so the card would only be noise. The mode is what
      // Claude Code reported for this chat, never anything the request says; an unknown mode is not Auto. A repo lib that can't
      // tie the record to the chat gets the card.
      if (c.sessionAware && app.chats && app.chats.observedMode(chatId) === 'auto') {
        const saved = recordCommandsApproval(app, t.dir, {
          lines: t.lines,
          hash: t.hash,
          via: 'auto-mode',
          session: chatId,
        });
        if (!saved)
          return { result: 'error', message: "The task's manifest could not be updated." };
        log('qa-commands-auto', { chatId, count });
        return { result: 'approved', count };
      }
      revokeCommandsApproval(app, t.dir);
    } catch (e) {
      return { result: 'error', message: `The approval could not be saved (${e && e.message}).` };
    }
    const { commands, hasPrevious } = markNewCommands(t.lines, t.manifest);
    return new Promise((resolve) => {
      holdCard({
        chatId,
        kind: 'qa-commands',
        tool: REQUEST_TEST_RUN,
        input: { taskTitle: textOf(t.title, 200), commands, hasPrevious },
        extra: { qa: { dir: t.dir, hash: t.hash } },
        res,
        resolve,
      });
    });
  }

  // POST /api/qa-commands/answer: { promptId, action: 'approve' | 'decline' }, from the browser session or a paired phone (never the
  // relay secret). Approve reads the cases again: when their commands changed while the card was open nothing is recorded and the
  // call gets { result: 'changed' } (the response says so too, for the card's note). A write that fails leaves the card open.
  function qaCommandsAnswerHandler({ body }) {
    if (!isObject(body) || typeof body.promptId !== 'string')
      throw new HttpError(400, 'bad-request', 'promptId is required');
    if (body.action !== 'approve' && body.action !== 'decline')
      throw new HttpError(400, 'bad-request', 'action must be "approve" or "decline"');
    const p = pending.get(body.promptId);
    if (!p || p.kind !== 'qa-commands')
      throw new HttpError(404, 'not-found', 'No such card, or it is already answered');
    if (body.action === 'decline') {
      settle(p, 'declined', { result: 'declined' });
      return { ok: true, result: 'declined' };
    }
    const t = taskCommands(app, p.qa.dir);
    if (!t.ok || t.hash !== p.qa.hash) {
      settle(p, 'changed', { result: 'changed' });
      return { ok: true, result: 'changed' };
    }
    let saved = false;
    try {
      saved = recordCommandsApproval(app, t.dir, {
        lines: t.lines,
        hash: t.hash,
        via: 'app',
        session: p.chatId,
      });
    } catch (e) {
      throw new HttpError(
        500,
        'write-failed',
        `The approval could not be saved (${e && e.message}).`,
      );
    }
    if (!saved)
      throw new HttpError(500, 'write-failed', "The task's manifest could not be updated.");
    log('qa-commands-approved', { chatId: p.chatId, count: t.lines.length });
    settle(p, 'approved', { result: 'approved', count: t.lines.length });
    return { ok: true, result: 'approved', count: t.lines.length };
  }

  // POST /api/fresh-chat/request (the relay's offer_fresh_chat call, relay secret only): { result: 'continue' } at once when no offer
  // is due (fresh-chat.mjs decides), else a card whose answer is { result: 'handover', file } (the user said yes) or
  // { result: 'continue' } (Not now, or the timeout).
  function freshChatRequestHandler({ req, res }) {
    const chatId = chatOfRelay(req);
    if (app.projectMode === 'scratch' || !app.freshChat) return { result: 'continue' };
    const due = app.freshChat.offerAtVerify(chatId, chatTaskDir(chatId));
    if (!due) return { result: 'continue' };
    return new Promise((resolve) => {
      holdCard({
        chatId,
        kind: 'fresh-chat',
        tool: OFFER_FRESH_CHAT,
        input: { tokens: due.tokens, at: 'verify' },
        extra: { fresh: { dir: due.dir } },
        res,
        resolve,
      });
    });
  }

  // POST /api/fresh-chat/answer: { promptId, action: 'accept' | 'decline' }, from the session or a paired phone. Accept tells Claude to
  // write the handover note; the switch itself happens when that turn ends (chat.mjs).
  function freshChatAnswerHandler({ body }) {
    if (!isObject(body) || typeof body.promptId !== 'string')
      throw new HttpError(400, 'bad-request', 'promptId is required');
    if (body.action !== 'accept' && body.action !== 'decline')
      throw new HttpError(400, 'bad-request', 'action must be "accept" or "decline"');
    const p = pending.get(body.promptId);
    if (!p || p.kind !== 'fresh-chat')
      throw new HttpError(404, 'not-found', 'No such card, or it is already answered');
    if (body.action === 'decline') {
      settle(p, 'declined', { result: 'continue' });
      return { ok: true };
    }
    const dir = storeTaskDir(root, p.fresh.dir);
    app.freshChat.armHandover(p.chatId);
    settle(p, 'accepted', {
      result: 'handover',
      file: dir ? path.join(dir, HANDOVER_FILE) : HANDOVER_FILE,
    });
    return { ok: true };
  }

  return {
    timeoutMs,
    pendingCount: () => pending.size,

    // The views of one chat's pending prompts (what a reconnecting tab needs).
    pendingFor: (chatId) => [...pending.values()].filter((p) => p.chatId === chatId).map(view),

    // What waits for the developer, for the project switcher's badge: [{ chatId, reason }] where the reason is
    // 'question' (AskUserQuestion, which also carries the fixed plan and commit questions) or 'permission'.
    waiting: () =>
      [...pending.values()].map((p) => ({
        chatId: p.chatId,
        reason: p.tool === ASK_USER_QUESTION ? 'question' : 'permission',
      })),

    routes: () => [
      // Served at /api/repos/:repoId/relay (the repo id is in the URL the MCP config gives the relay).
      { method: 'POST', path: '/api/relay', handler: relayHandler },
      { method: 'POST', path: '/api/prompts/:id', handler: answerHandler },
      { method: 'POST', path: '/api/project/request', handler: projectRequestHandler },
      ...(app.projectMode !== 'scratch'
        ? [
            { method: 'POST', path: '/api/qa-commands/request', handler: qaCommandsRequestHandler },
            { method: 'POST', path: '/api/qa-commands/answer', handler: qaCommandsAnswerHandler },
            { method: 'POST', path: '/api/fresh-chat/request', handler: freshChatRequestHandler },
            { method: 'POST', path: '/api/fresh-chat/answer', handler: freshChatAnswerHandler },
          ]
        : []),
      ...(app.projectMode === 'machine'
        ? [
            {
              method: 'POST',
              path: '/api/workflow-export/request',
              handler: workflowRequestHandler,
            },
            { method: 'POST', path: '/api/commands/request', handler: commandsRequestHandler },
            { method: 'POST', path: '/api/commands/answer', handler: commandsAnswerHandler },
          ]
        : []),
      ...(app.projectMode === 'scratch'
        ? [{ method: 'POST', path: '/api/project/offer', handler: projectOfferHandler }]
        : []),
    ],

    // The chat's mode is anything but Auto (what Claude Code reported): an approval Auto mode made for this chat's session, in any
    // task folder the chat worked on, is replaced by "Not yet" at once. A run that has already started finishes.
    revokeAutoApprovals(chatId, taskDirs) {
      // The session's own task first: a task just started may not be in the chat's list yet.
      const dirs = new Set([chatTaskDir(chatId), ...(taskDirs || [])].filter(Boolean));
      for (const dir of dirs) {
        const real = storeTaskDir(root, dir);
        if (!real) continue;
        try {
          if (
            revokeCommandsApproval(app, real, (a) => a.via === 'auto-mode' && a.session === chatId)
          )
            log('qa-commands-auto-revoked', { chatId });
        } catch (e) {
          log('qa-commands-revoke-failed', { chatId, message: e && e.message });
        }
      }
    },

    // The project card of a chat that is waiting, or null.
    projectCardOf: (chatId) => {
      const p = projectPending(chatId);
      return p ? view(p) : null;
    },

    // Create worked: answers the card (and the request_project call waiting on it, with `root`). `promptId` is the card the UI
    // answered, when it knows it; a waiting request_project card is settled whatever its id (it may have replaced an offer
    // card the UI still shows), an offer card only with its own id. -> true when a Claude call was waiting on the card.
    projectCreated(chatId, root, promptId) {
      const p = projectPending(chatId);
      if (!p || (p.offer && promptId && p.id !== promptId)) return false;
      const waiting = !p.offer;
      settle(p, 'created', { result: 'created', root });
      return waiting;
    },

    // The export ended (or stopped for good): answers the "Commit the workflow" card `promptId` and the commit_workflow call
    // waiting on it. `answer` is { result: 'created', prUrl? | message? } or { result: 'error', message }. -> true when it was open.
    workflowExportDone(promptId, answer) {
      const p = pending.get(promptId);
      if (!p || p.kind !== 'workflow-export') return false;
      settle(p, answer.result === 'created' ? 'created' : 'declined', answer);
      return true;
    },

    // Makes a new secret for this spawn and writes <state>/ui/mcp-<uuid>.json (mode 0600). The secret is only
    // in that file's env, which goes to the relay process, not in claude's own environment.
    writeMcpConfig(sessionId, port) {
      const mcpJson = path.join(root, '.mcp.json');
      if (existsSync(mcpJson)) {
        let defined = false;
        try {
          const j = JSON.parse(readFileSync(mcpJson, 'utf8'));
          defined = !!(j && j.mcpServers && MCP_SERVER_NAME in j.mcpServers);
        } catch {
          // An unreadable .mcp.json can't collide.
        }
        if (defined)
          throw new HttpError(
            409,
            'mcp-name-collision',
            `This repo's .mcp.json already defines an MCP server named "${MCP_SERVER_NAME}". Rename it, then start the chat again.`,
          );
      }
      const secret = crypto.randomBytes(32).toString('hex');
      const file = path.join(uiStateDir(root), `mcp-${sessionId}.json`);
      mkdirSync(path.dirname(file), { recursive: true });
      const config = {
        mcpServers: {
          [MCP_SERVER_NAME]: {
            command: process.execPath,
            args: [RELAY_PATH],
            env: {
              SHIPLINE_UI_RELAY_URL: `http://127.0.0.1:${port}/api/repos/${app.id}/relay`,
              SHIPLINE_UI_RELAY_SECRET: secret,
              // A folderless chat also lists request_project, which has its own route (relay.mjs).
              ...(app.projectMode === 'scratch'
                ? {
                    SHIPLINE_UI_RELAY_TOOLS: 'approve,request_project',
                    SHIPLINE_UI_PROJECT_URL: `http://127.0.0.1:${port}/api/repos/${app.id}/project/request`,
                  }
                : {}),
              // A chat with a project (a committed repo or an app repo) also lists request_test_run and offer_fresh_chat.
              ...(app.projectMode !== 'scratch'
                ? {
                    SHIPLINE_UI_RELAY_TOOLS: `approve,${REQUEST_TEST_RUN},${OFFER_FRESH_CHAT}`,
                    SHIPLINE_UI_QA_COMMANDS_URL: `http://127.0.0.1:${port}/api/repos/${app.id}/qa-commands/request`,
                    SHIPLINE_UI_FRESH_CHAT_URL: `http://127.0.0.1:${port}/api/repos/${app.id}/fresh-chat/request`,
                  }
                : {}),
              // An app repo chat lists commit_workflow and propose_commands, which have their own routes too.
              ...(app.projectMode === 'machine'
                ? {
                    SHIPLINE_UI_RELAY_TOOLS: `approve,${COMMIT_WORKFLOW},${PROPOSE_COMMANDS},${REQUEST_TEST_RUN},${OFFER_FRESH_CHAT}`,
                    SHIPLINE_UI_WORKFLOW_URL: `http://127.0.0.1:${port}/api/repos/${app.id}/workflow-export/request`,
                    SHIPLINE_UI_COMMANDS_URL: `http://127.0.0.1:${port}/api/repos/${app.id}/commands/request`,
                  }
                : {}),
              // In the desktop app, process.execPath is the app's own binary: without this it would start the app,
              // not run the relay script, and claude would exit for want of the permission tool.
              ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
            },
          },
        },
      };
      writeFileSync(file, JSON.stringify(config, null, 2) + '\n', { mode: 0o600 });
      chmodSync(file, 0o600);
      secrets.set(sessionId, secret);
      return file;
    },

    // Forgets the secret and deletes the config file (it holds the secret).
    removeMcpConfig(sessionId) {
      secrets.delete(sessionId);
      try {
        unlinkSync(path.join(uiStateDir(root), `mcp-${sessionId}.json`));
      } catch {
        // Already gone.
      }
    },

    // stop() calls this: every pending prompt of the chat is denied.
    denyAll(chatId) {
      for (const p of [...pending.values()]) {
        if (p.chatId === chatId)
          settle(
            p,
            p.kind === 'project' ||
              p.kind === 'workflow-export' ||
              p.kind === 'commands' ||
              p.kind === 'qa-commands' ||
              p.kind === 'fresh-chat'
              ? 'declined'
              : 'deny',
            refusal(p, 'The chat was stopped'),
          );
      }
    },

    // A tool result for a call the developer denied on a card: matched by tool_use_id, or, when the prompt had
    // none, to the most recent denied prompt for the same tool name. Each denial matches once.
    takeDenied(chatId, toolUseId, toolName) {
      let hit = denied.find(
        (d) => !d.used && d.chatId === chatId && d.toolUseId && d.toolUseId === toolUseId,
      );
      if (!hit && toolName) {
        for (let i = denied.length - 1; i >= 0; i--) {
          const d = denied[i];
          if (!d.used && d.chatId === chatId && !d.toolUseId && d.tool === toolName) {
            hit = d;
            break;
          }
        }
      }
      if (hit) hit.used = true;
      return !!hit;
    },
  };
}
