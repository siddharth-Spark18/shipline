#!/usr/bin/env node
// A stand-in for macOS's `xcode-select`, so the accounts tests never open Apple's dialog. The code under test starts it through
// SHIPLINE_XCODE_SELECT_BIN (src/ui/accounts.mjs). Node 18+, no dependencies.
//   xcode-select -p          prints /Library/Developer/CommandLineTools and exits 0 when the tools are "installed", else exits 2 with
//                            "xcode-select: error: unable to get active developer directory..."
//   xcode-select --install   with the tools installed: the real "already installed" note, exit 1. Otherwise it "opens the dialog"
//                            (exit 0); the tools then count as installed once the file $FAKE_XCODE_INSTALLED_AFTER names exists
//                            ($FAKE_XCODE_FAIL=1: exit 1 with another message).
// Installed means: $FAKE_XCODE_INSTALLED=1, or the file $FAKE_XCODE_MARKER exists.
import { appendFileSync, existsSync } from 'node:fs';

const args = process.argv.slice(2);
if (process.env.FAKE_XCODE_LOG) appendFileSync(process.env.FAKE_XCODE_LOG, `${JSON.stringify(args)}\n`);
const installed = process.env.FAKE_XCODE_INSTALLED === '1' || (process.env.FAKE_XCODE_MARKER && existsSync(process.env.FAKE_XCODE_MARKER));

if (args[0] === '-p') {
  if (installed) {
    process.stdout.write('/Library/Developer/CommandLineTools\n');
    process.exit(0);
  }
  process.stderr.write('xcode-select: error: unable to get active developer directory, use `sudo xcode-select --switch path/to/Xcode.app` to set one (or see `man xcode-select`)\n');
  process.exit(2);
}
if (args[0] === '--install') {
  if (installed) {
    process.stderr.write('xcode-select: note: Command line tools are already installed. Use "Software Update" in System Settings or the softwareupdate command line interface to install updates\n');
    process.exit(1);
  }
  if (process.env.FAKE_XCODE_FAIL === '1') {
    process.stderr.write('xcode-select: error: could not start the installer\n');
    process.exit(1);
  }
  process.stderr.write('xcode-select: note: install requested for command line developer tools\n');
  process.exit(0);
}
process.stderr.write(`fake xcode-select: unexpected call: ${args.join(' ')}\n`);
process.exit(2);
