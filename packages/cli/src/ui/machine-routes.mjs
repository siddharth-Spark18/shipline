// The routes of the machine setup (the desktop app's "Use without installing"): the global settings, a machine project's
// own commands and terminal toggle. All are server-wide (not under /api/repos/:id) and
// use the normal session auth. Node 22+, no dependencies.
import crypto from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import {
  LOCAL_SETTINGS,
  applyTerminal,
  commandProblem,
  detectedCommands,
  ensureMachineSetup,
  machinePaths,
  planTerminal,
  readMachineData,
  readMachineRepos,
  setMachineCommands,
  terminalApplied,
  writeMachineRules,
} from '../machine.mjs';
import { MODEL_DEFAULTS } from '../../templates/shipline/bin/lib.mjs';
import { agentDescription, shippedAgents, shippedSkills } from '../install.mjs';
import { readRegistry } from '../registry.mjs';
import { canReadFiles, personalLists, projectLists, readTools } from './agents-skills.mjs';
import { TEMPLATES } from '../hashes.mjs';
import { findAnyProject } from './find-project.mjs';
import { textDiff } from './git.mjs';
import { HttpError, laptopOnly } from './http.mjs';
import { loadRepoLib, MACHINE } from './repo.mjs';
import { loadFile, preview as previewConfig, save as saveConfig } from './setup.mjs';

const MAX_RULES_BYTES = 256 * 1024;
const TERMINAL_NOTE =
  'The first time you run `claude` in this folder it may ask you to trust the Shipline marketplace; accept it so the Shipline skills and agents load in the terminal.';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');
const badRequest = (m) => new HttpError(400, 'bad-request', m);

function readText(file) {
  try {
    return readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}

// app: the server (projects, serverLogger).
export function routes(app) {
  // The global config.yml goes through the same read/preview/save code as a repo's Setup page, on a stand-in for a repo whose
  // "root" is the machine folder.
  async function settingsApp() {
    const p = ensureMachineSetup();
    const lib = await loadRepoLib(p.dir, MACHINE);
    return {
      repo: {
        root: p.dir,
        mode: MACHINE,
        lib,
        diffTmp: path.join(p.dir, 'tmp'),
        requireWritable() {},
        reloadConfig: () => app.projects.reloadMachineConfigs(),
      },
    };
  }

  const rulesOf = () => {
    const raw = readText(machinePaths().rules);
    return { kind: 'rules', raw, hash: raw === null ? null : sha256(raw), notice: noticeOf() };
  };

  // Set while rules-notice.json exists: 4.2.0 merged its new step rules into the user's edited rules.md.
  const noticeOf = () => {
    try {
      const n = JSON.parse(readFileSync(machinePaths().rulesNotice, 'utf8'));
      return isObj(n) && typeof n.version === 'string' ? { version: n.version } : null;
    } catch {
      return null;
    }
  };

  // GET /api/machine/settings
  async function getSettings() {
    const sApp = await settingsApp();
    return {
      dir: machinePaths().dir,
      config: loadFile(sApp, 'config'),
      rules: rulesOf(),
    };
  }

  // Checks one { kind: 'rules', text, baseHash } entry. -> { text, current }.
  function prepareRules(entry) {
    if (typeof entry.text !== 'string') throw badRequest('rules needs the new text');
    if (Buffer.byteLength(entry.text) > MAX_RULES_BYTES)
      throw badRequest('The rules file is too large');
    if (entry.baseHash !== null && typeof entry.baseHash !== 'string')
      throw badRequest('baseHash must be a string or null');
    return { text: entry.text, current: readText(machinePaths().rules) };
  }

  function split(body) {
    if (!isObj(body) || !Array.isArray(body.files) || body.files.length === 0)
      throw badRequest('Expected { files: [...] }');
    const rules = body.files.filter((f) => isObj(f) && f.kind === 'rules');
    if (rules.length > 1) throw badRequest('The same file appears twice');
    return {
      rules: rules[0] || null,
      config: body.files.filter((f) => !(isObj(f) && f.kind === 'rules')),
    };
  }

  // POST /api/machine/settings/preview
  async function previewSettings(body) {
    const parts = split(body);
    const files = [];
    if (parts.config.length) {
      const sApp = await settingsApp();
      files.push(
        ...(await previewConfig(sApp, { files: parts.config }, { rulesText: rulesTextFor(parts) }))
          .files,
      );
    }
    if (parts.rules) {
      const r = prepareRules(parts.rules);
      files.push({
        kind: 'rules',
        text: r.text,
        diff: await textDiff(
          machinePaths().dir,
          r.current ?? '',
          r.text,
          path.join(machinePaths().dir, 'tmp'),
        ),
        removedComments: [],
        errors: [],
      });
    }
    return { files };
  }

  // The rules.md the config is validated against: the draft saved with it, else the saved file.
  function rulesTextFor(parts) {
    return parts.rules && typeof parts.rules.text === 'string'
      ? parts.rules.text
      : readText(machinePaths().rules);
  }

  // PUT /api/machine/settings: the hashes are all checked before the first write.
  async function saveSettings(body) {
    // dismissNotice: true removes the rules notice; the other fields are then optional.
    if (isObj(body) && body.dismissNotice === true) {
      rmSync(machinePaths().rulesNotice, { force: true });
      if (!Array.isArray(body.files) || body.files.length === 0) return { written: [] };
    }
    const parts = split(body);
    let rules = null;
    if (parts.rules) {
      rules = prepareRules(parts.rules);
      const base = parts.rules.baseHash;
      if (
        base === null
          ? rules.current !== null
          : rules.current === null || sha256(rules.current) !== base
      )
        throw new HttpError(409, 'changed', 'A file changed on disk since it was loaded', {
          kind: 'rules',
        });
    }
    const written = [];
    if (parts.config.length) {
      const sApp = await settingsApp();
      written.push(
        ...(await saveConfig(sApp, { files: parts.config }, { rulesText: rulesTextFor(parts) }))
          .written,
      );
    }
    if (rules && rules.text !== rules.current) {
      writeMachineRules(rules.text);
      written.push({ kind: 'rules', hash: sha256(rules.text) });
      app.serverLogger.log('save', { kind: 'rules', file: 'machine/rules.md' });
    }
    return { written };
  }

  // GET /api/machine/agents: Shipline's agents and skills, the personal ones (~/.claude) and each registered project's own,
  // for the pickers of Settings > Workflow > Steps, and the default model of each use of Shipline's agents. Names, descriptions,
  // an agent's tool names (null: no `tools:` line) and whether an item is a link; never file text.
  function agentsAndSkills() {
    const shipped = shippedAgents();
    const seen = new Set();
    const projects = [];
    const entries = [...readRegistry().projects, ...readMachineRepos()];
    for (const e of entries) {
      if (!isObj(e) || typeof e.id !== 'string' || typeof e.root !== 'string' || seen.has(e.id))
        continue;
      seen.add(e.id);
      if (e.worktreeOf || e.chatWorktree || !existsSync(e.root)) continue;
      const lists = projectLists(e.root, shipped);
      if (lists.agents.length || lists.skills.length)
        projects.push({ id: e.id, name: path.basename(e.root), ...lists });
    }
    return {
      agents: shipped.map((name) => {
        const tools = readTools(path.join(TEMPLATES, 'claude', 'agents', `${name}.md`));
        return { name, description: agentDescription(name), tools, canRead: canReadFiles(tools) };
      }),
      // The model Shipline's own agent of each use runs on unless Steps says otherwise (the Steps tab keeps no copy).
      modelDefaults: { ...MODEL_DEFAULTS },
      skills: shippedSkills(),
      personal: personalLists(),
      projects,
      // Delete moves to the Trash, which only the desktop app can ask for (server.mjs's `trash` option).
      canDelete: typeof app.trash === 'function',
    };
  }

  // ---------- a machine project ----------

  function machineProject(repoId) {
    const entry = app.projects.lookup(repoId);
    if (!entry) throw new HttpError(404, 'unknown-repo', 'No such project');
    if (entry.mode !== MACHINE)
      throw new HttpError(404, 'not-machine', 'This project uses its own committed setup');
    // Setup opened from a worktree chat's header: the setup is the main checkout's (shared machine.json, and the
    // terminal toggle's settings.local.json lives there), so every change applies to the main project.
    const main = entry.worktreeOf ? findAnyProject(entry.worktreeOf) : null;
    const target = main && main.mode === MACHINE ? main : entry;
    if (!existsSync(target.root)) throw new HttpError(410, 'repo-missing', 'Folder not found');
    return target;
  }

  function machineView(entry) {
    const data = readMachineData(entry.root);
    return {
      commands: data.commands,
      detected: detectedCommands(entry.root),
      commandsEdited: data.commandsEdited,
      terminal: data.terminal,
      terminalApplied: data.terminal ? terminalApplied(entry.root) : false,
    };
  }

  // The loaded project re-reads its config (the commands changed) and its views refresh.
  // The main project's context and every loaded worktree context of it (they share the setup).
  function reloaded(entry) {
    const ids = [
      entry.id,
      ...readMachineRepos()
        .filter((r) => r.worktreeOf === entry.id)
        .map((r) => r.id),
    ];
    for (const id of ids) {
      const ctx = app.projects.peek(id);
      if (ctx && ctx.repo) {
        ctx.repo.reloadConfig();
        if (ctx.watch) ctx.watch.refresh();
      }
    }
  }

  function putCommands(entry, body) {
    if (!isObj(body)) throw badRequest('Expected { commands } or { redetect: true }');
    if (body.redetect === true) setMachineCommands(entry.root, { redetect: true });
    else {
      if (!isObj(body.commands)) throw badRequest('commands must be an object');
      for (const [k, v] of Object.entries(body.commands))
        if (typeof v !== 'string') throw badRequest(`commands.${k} must be a string`);
      // The QA command is the one that must pass the guardrails' check: it runs on its own when QA starts.
      if (typeof body.commands.qa === 'string') {
        const message = commandProblem(entry.root, 'qa', body.commands.qa);
        if (message) throw new HttpError(400, 'bad-command', message, { field: 'qa', message });
      }
      setMachineCommands(entry.root, { commands: body.commands });
    }
    reloaded(entry);
    return machineView(entry);
  }

  async function putTerminal(entry, body) {
    if (!isObj(body) || typeof body.on !== 'boolean') throw badRequest('Expected { on: boolean }');
    let plan;
    try {
      plan = planTerminal(entry.root, body.on);
    } catch (e) {
      throw new HttpError(400, 'bad-settings', e.message);
    }
    if (body.preview === true) {
      return {
        on: body.on,
        file: LOCAL_SETTINGS,
        diff: await textDiff(entry.root, plan.before ?? '', plan.after ?? ''),
        deleted: plan.after === null,
        exclude: plan.exclude ? { file: plan.exclude.file, line: plan.exclude.line } : null,
        note: body.on ? TERMINAL_NOTE : null,
      };
    }
    try {
      applyTerminal(entry.root, body.on);
    } catch (e) {
      throw new HttpError(
        500,
        'terminal-failed',
        `Could not change ${LOCAL_SETTINGS} (${e.message})`,
      );
    }
    app.serverLogger.log('terminal-toggle', { id: entry.id, on: body.on });
    return machineView(entry);
  }

  return [
    { method: 'GET', path: '/api/machine/settings', handler: () => getSettings() },
    // Shipline's agents and skills with their descriptions: the app's plugin, the same for every project (no project needed).
    {
      method: 'GET',
      path: '/api/machine/agents',
      handler: () => agentsAndSkills(),
    },
    {
      method: 'POST',
      path: '/api/machine/settings/preview',
      handler: ({ body }) => previewSettings(body),
    },
    { method: 'PUT', path: '/api/machine/settings', handler: ({ body }) => saveSettings(body) },
    {
      method: 'GET',
      path: '/api/projects/:repoId/machine',
      handler: ({ params }) => machineView(machineProject(params.repoId)),
    },
    {
      method: 'PUT',
      path: '/api/projects/:repoId/machine/commands',
      handler: ({ params, body, who }) => {
        // A saved command runs on this computer: only the person at it may save one.
        laptopOnly(who);
        return putCommands(machineProject(params.repoId), body);
      },
    },
    {
      method: 'PUT',
      path: '/api/projects/:repoId/machine/terminal',
      handler: ({ params, body }) => putTerminal(machineProject(params.repoId), body),
    },
  ];
}
