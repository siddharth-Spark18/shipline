#!/usr/bin/env node
// For tests and local development only. Not a product: the npm CLI is retired, and this file is neither a package
// `bin` nor in the package's `files`, so it never ships in the desktop app. It runs init, upgrade and ui in a child
// process the way the old `shipline` command did, so the tests (and the accessibility check) can drive them.
//   node packages/cli/scripts/dev-cli.mjs <init|upgrade|ui> [--dir <path>] [options]
import { readFileSync } from 'node:fs';
import { runInit } from '../src/init.mjs';
import { runUpgrade } from '../src/upgrade.mjs';

const major = Number(process.versions.node.split('.')[0]);
if (major < 22) {
  console.error(`dev-cli requires Node 22 or newer (found ${process.versions.node}).`);
  process.exit(1);
}

const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const ME = 'node packages/cli/scripts/dev-cli.mjs';

const HELP = `dev-cli - test and development entry for Shipline's workflow code (not a product)

Usage:
  ${ME} <command> [options]

Commands:
  init        Write .shipline/, .claude/ files, hooks and a CLAUDE.md section into a repo
  upgrade     Update a repo's Shipline files to this version
  ui          The local server, on its own (the desktop app runs the same server)

Options:
  -h, --help      Show help (also per command: ${ME} <command> --help)
  -v, --version   Print the version

The target folder is the current directory, or the one given with --dir <path>.`;

const DIR = '  --dir <path>   Target folder (default: the current directory)';
const COMMANDS = {
  init: {
    flags: { '--yes': 'yes', '-y': 'yes', '--dry-run': 'dryRun' },
    help: `Usage: ${ME} init [--dir <path>] [--dry-run]

Writes .shipline/, .claude/ files, hooks and a CLAUDE.md section into a repo. It asks nothing: it detects the
test, lint and build commands, installs the defaults (the wireframe-proposer agent only when a UI is detected),
prints what it wrote and the next step. It aborts with nothing written if any file name collides.

Options:
${DIR}
  --dry-run      Show what would be created, without writing anything
  -y, --yes      Accepted and does nothing (init never asks; kept for scripts)
  -h, --help     Show this help`,
  },
  upgrade: {
    flags: { '--yes': 'yes', '-y': 'yes', '--dry-run': 'dryRun', '--force': 'force' },
    help: `Usage: ${ME} upgrade [--dir <path>] [--yes] [--dry-run] [--force]

Updates a repo's Shipline files to this version. It shows a preview first. For each file your team edited it asks
what to do (keep yours, replace it, or write the new version next to it as <file>.shipline-new, or show the diff);
with --yes it writes the .shipline-new files. Edited scripts in .shipline/bin/ stop the upgrade unless --force, and
so do edits to the CLAUDE.md block and the settings.json hook entries (those are left as they are).

Options:
${DIR}
  -y, --yes      Apply without asking (edited files get .shipline-new side files)
  --dry-run      Show the preview and stop
  --force        Replace every edited file (including .shipline/bin/ scripts), without asking
  -h, --help     Show this help`,
  },
  ui: {
    flags: {},
    help: `Usage: ${ME} ui [--dir <path>] [--port <n>] [--no-open] [--remote]

The local server, on its own. One server serves every repo on this machine: when one is already running,
this opens the folder in it instead of starting another.

Options:
${DIR}
  --port <n>     Port to listen on (default: a free one; ignored when a server is already running)
  --no-open      Don't open the browser
  --remote       Also serve the UI to your paired phone over Tailscale (turns it on in a running server too)
  -h, --help     Show this help`,
  },
};

const usageError = (message) => {
  console.error(`shipline: ${message}`);
  process.exit(2);
};

// Parses init and upgrade arguments: only the command's own flags and `--dir <path>`.
function parseArgs(cmd, args) {
  const spec = COMMANDS[cmd].flags;
  const out = { target: process.cwd() };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--dir' || a.startsWith('--dir=')) {
      const value = a === '--dir' ? args[++i] : a.slice('--dir='.length);
      if (!value) usageError(`--dir needs a path (see ${cmd} --help)`);
      out.target = value;
    } else if (Object.prototype.hasOwnProperty.call(spec, a)) out[spec[a]] = true;
    else if (a.startsWith('-')) usageError(`unknown option ${a} (see ${cmd} --help)`);
    else usageError(`unexpected argument ${a} (use --dir)`);
  }
  return out;
}

const [cmd, ...rest] = process.argv.slice(2);
const known = cmd !== undefined && Object.prototype.hasOwnProperty.call(COMMANDS, cmd);
const wants = (...flags) => process.argv.slice(2).some((a) => flags.includes(a));
const fullHelp = () => [HELP, ...Object.keys(COMMANDS).map((c) => `\n----- ${ME} ${c} -----\n${COMMANDS[c].help}`)].join('\n');

if (wants('-h', '--help') && (known || cmd === undefined || cmd.startsWith('-'))) {
  console.log(known ? COMMANDS[cmd].help : fullHelp());
} else if (wants('-v', '--version') && (known || cmd === undefined || cmd.startsWith('-'))) {
  console.log(VERSION);
} else if (cmd === 'ui') {
  // Loaded only here, so init and upgrade never load the UI server.
  // A running server takes the folder over (see launchUi); otherwise this process becomes the server.
  const { parseUiArgs } = await import('../src/ui/server.mjs');
  const { launchUi } = await import('../src/ui/server-record.mjs');
  await launchUi(parseUiArgs(rest), VERSION);
} else if (known) {
  const o = parseArgs(cmd, rest);
  if (cmd === 'init') process.exitCode = await runInit({ target: o.target, dryRun: Boolean(o.dryRun) });
  else process.exitCode = await runUpgrade({ target: o.target, yes: Boolean(o.yes), dryRun: Boolean(o.dryRun), force: Boolean(o.force) });
} else if (cmd === undefined) {
  console.log(fullHelp());
} else if (cmd.startsWith('-')) {
  usageError(`unknown option ${cmd} (see --help)`);
} else {
  console.error(`shipline: unknown command ${cmd}\n`);
  console.log(HELP);
  process.exitCode = 2;
}
