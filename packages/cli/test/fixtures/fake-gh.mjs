#!/usr/bin/env node
// A stand-in for the `gh` CLI, so the PR follow-up tests run with no GitHub account. The code under test starts it through
// SHIPLINE_GH_BIN (stage.mjs pr-feedback, the UI's PR watcher and GET /api/pr). Node 18+, no dependencies.
//
// It answers only the calls the follow-up makes, from the JSON and log files in test/fixtures/gh/ (or $FAKE_GH_DIR):
//   gh --version                       "gh version 2.50.0 (2026-01-01)"
//   gh pr view <branch|number> ...     <dir>/$FAKE_GH_PR.json (default pr-open); with $FAKE_GH_PR_ERR set, that text on stderr, exit 1;
//                                      a branch listed in $FAKE_GH_NO_PR (comma separated) has no PR ("no pull requests found")
//   gh api graphql ...                 <dir>/$FAKE_GH_THREADS.json (default threads-open); exit 1 when it is "fail"
//   gh run view <id> --log-failed      <dir>/$FAKE_GH_LOG (default run-log.txt)
// $FAKE_GH_MODE: ok (default) | signed-out (every call: "gh auth login" on stderr, exit 4) | hang (never answers).
// $FAKE_GH_COUNT: a file; one JSON line with the argv is appended per call (the tests read what was called).
import { appendFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const dir = process.env.FAKE_GH_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), 'gh');
if (process.env.FAKE_GH_COUNT) appendFileSync(process.env.FAKE_GH_COUNT, `${JSON.stringify(args)}\n`);

const mode = process.env.FAKE_GH_MODE || 'ok';
if (mode === 'hang') setInterval(() => {}, 1000);
else {
  const fail = (text, code = 1) => {
    process.stderr.write(`${text}\n`);
    process.exit(code);
  };
  const file = (name) => readFileSync(path.join(dir, name), 'utf8');
  if (args[0] === '--version') process.stdout.write('gh version 2.50.0 (2026-01-01)\nhttps://github.com/cli/cli/releases/tag/v2.50.0\n');
  else if (mode === 'signed-out') fail('To get started with GitHub CLI, please run:  gh auth login', 4);
  else if (args[0] === 'pr' && args[1] === 'view') {
    if (process.env.FAKE_GH_PR_ERR) fail(process.env.FAKE_GH_PR_ERR);
    if ((process.env.FAKE_GH_NO_PR || '').split(',').includes(args[2])) fail(`no pull requests found for branch "${args[2]}"`);
    process.stdout.write(file(`${process.env.FAKE_GH_PR || 'pr-open'}.json`));
  } else if (args[0] === 'api' && args[1] === 'graphql') {
    const name = process.env.FAKE_GH_THREADS || 'threads-open';
    if (name === 'fail') fail('HTTP 502: Bad Gateway');
    process.stdout.write(file(`${name}.json`));
  } else if (args[0] === 'run' && args[1] === 'view') {
    process.stdout.write(file(process.env.FAKE_GH_LOG || 'run-log.txt'));
  } else fail(`fake gh: unexpected call: ${args.join(' ')}`, 2);
}
