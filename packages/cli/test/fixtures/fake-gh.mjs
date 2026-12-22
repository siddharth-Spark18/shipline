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
// The accounts calls (src/ui/accounts.mjs), driven by FAKE_GH_* env vars (state that outlives a call is the file $FAKE_GH_STATE):
//   gh auth status ...                 "Logged in to github.com account <$FAKE_GH_USER|octocat>" when signed in (the state file's
//                                      loggedIn, else $FAKE_GH_SIGNED_IN=1), else the real "You are not logged into any GitHub
//                                      hosts" text on stderr; both exit 0, as gh does
//   gh api user --jq .login            the login
//   gh auth login ... --web            prints the one-time code ($FAKE_GH_CODE, default A3DB-5A7B) and the device URL on stderr,
//                                      waits for Enter on stdin, then signs in and exits 0 ($FAKE_GH_LOGIN=fail: exit 1; hang)
//   gh auth logout ...                 signs out
// The workflow export's calls (src/ui/workflow-export.mjs):
//   gh pr create --head <branch> ...   prints $FAKE_GH_PR_URL (default https://github.com/acme/app/pull/77) and, when $FAKE_GH_PRS names
//                                      a file, records the PR there under its head branch; $FAKE_GH_PR_CREATE_ERR: that text on stderr, exit 1
//   gh pr view <branch> ...            a branch recorded in $FAKE_GH_PRS answers with its PR ({ number, url, state }) before anything else
// $FAKE_GH_MODE: ok (default) | signed-out (every call: "gh auth login" on stderr, exit 4) | hang (never answers).
// $FAKE_GH_COUNT: a file; one JSON line with the argv is appended per call (the tests read what was called).
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const dir = process.env.FAKE_GH_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), 'gh');
if (process.env.FAKE_GH_COUNT) appendFileSync(process.env.FAKE_GH_COUNT, `${JSON.stringify(args)}\n`);

const mode = process.env.FAKE_GH_MODE || 'ok';
const readState = () => {
  try {
    return JSON.parse(readFileSync(process.env.FAKE_GH_STATE, 'utf8'));
  } catch {
    return {};
  }
};
const signedIn = () => readState().loggedIn ?? process.env.FAKE_GH_SIGNED_IN === '1';
const setSignedIn = (loggedIn) => process.env.FAKE_GH_STATE && writeFileSync(process.env.FAKE_GH_STATE, JSON.stringify({ loggedIn }));
const user = process.env.FAKE_GH_USER || 'octocat';
if (mode === 'hang') setInterval(() => {}, 1000);
else if (args[0] === 'auth' && args[1] === 'status') {
  if (signedIn()) process.stdout.write(`github.com\n  ✓ Logged in to github.com account ${user} (keyring)\n`);
  else process.stderr.write('You are not logged into any GitHub hosts. To log in, run: gh auth login\n');
} else if (args[0] === 'api' && args[1] === 'user') process.stdout.write(`${user}\n`);
else if (args[0] === 'auth' && args[1] === 'logout') {
  setSignedIn(false);
  process.stderr.write(`✓ Logged out of github.com account ${user}\n`);
} else if (args[0] === 'auth' && args[1] === 'login') {
  process.stderr.write(`\n! First copy your one-time code: ${process.env.FAKE_GH_CODE || 'A3DB-5A7B'}\nOpen this URL to continue in your web browser: https://github.com/login/device\n`);
  if ((process.env.FAKE_GH_LOGIN || 'ok') === 'hang') setInterval(() => {}, 1000);
  else
    process.stdin.once('data', () => {
      if (process.env.FAKE_GH_LOGIN === 'fail') process.exit(1);
      setSignedIn(true);
      process.exit(0);
    });
} else {
  const fail = (text, code = 1) => {
    process.stderr.write(`${text}\n`);
    process.exit(code);
  };
  const file = (name) => readFileSync(path.join(dir, name), 'utf8');
  const readPrs = () => {
    try {
      return JSON.parse(readFileSync(process.env.FAKE_GH_PRS, 'utf8'));
    } catch {
      return {};
    }
  };
  if (args[0] === '--version') process.stdout.write('gh version 2.50.0 (2026-01-01)\nhttps://github.com/cli/cli/releases/tag/v2.50.0\n');
  else if (mode === 'signed-out') fail('To get started with GitHub CLI, please run:  gh auth login', 4);
  else if (args[0] === 'pr' && args[1] === 'create') {
    if (process.env.FAKE_GH_PR_CREATE_ERR) fail(process.env.FAKE_GH_PR_CREATE_ERR);
    const url = process.env.FAKE_GH_PR_URL || 'https://github.com/acme/app/pull/77';
    const head = args[args.indexOf('--head') + 1];
    if (process.env.FAKE_GH_PRS) {
      const prs = readPrs();
      prs[head] = { number: Number(url.split('/').pop()) || 77, url, state: 'OPEN' };
      writeFileSync(process.env.FAKE_GH_PRS, JSON.stringify(prs));
    }
    process.stdout.write(`${url}\n`);
  } else if (args[0] === 'pr' && args[1] === 'view') {
    const recorded = readPrs()[args[2]];
    if (recorded) process.stdout.write(JSON.stringify(recorded));
    else {
      if (process.env.FAKE_GH_PR_ERR) fail(process.env.FAKE_GH_PR_ERR);
      if ((process.env.FAKE_GH_NO_PR || '').split(',').includes(args[2])) fail(`no pull requests found for branch "${args[2]}"`);
      process.stdout.write(file(`${process.env.FAKE_GH_PR || 'pr-open'}.json`));
    }
  } else if (args[0] === 'api' && args[1] === 'graphql') {
    const name = process.env.FAKE_GH_THREADS || 'threads-open';
    if (name === 'fail') fail('HTTP 502: Bad Gateway');
    process.stdout.write(file(`${name}.json`));
  } else if (args[0] === 'run' && args[1] === 'view') {
    process.stdout.write(file(process.env.FAKE_GH_LOG || 'run-log.txt'));
  } else fail(`fake gh: unexpected call: ${args.join(' ')}`, 2);
}
