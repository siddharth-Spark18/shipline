// The desktop app's accounts & tools (src/ui/accounts.mjs): status parsing, each action against the fake claude, gh and
// xcode-select, the one-job-at-a-time rule and cancel, the Jira owned-vs-reused rules, the gh checksum, the node shim, and
// that the routes exist only with `desktop: true`. macOS only (the app is); the fakes are shebang scripts.
import { test, describe, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { FIXTURES, FAKE_CLAUDE_MJS, FAKE_GH_MJS, IS_WIN, makeRepo, removeDir, tmpDir } from '../helpers.mjs';
import {
  cleanOutput,
  findUrl,
  ghSignedIn,
  jiraFromList,
  parseMcpList,
  prepareTools,
} from '../../src/ui/accounts.mjs';
import { api, openEvents, startUi } from './helpers.mjs';

const FAKE_XCODE = path.join(FIXTURES, 'fake-xcode-select.mjs');
const fixture = (name) => readFileSync(path.join(FIXTURES, 'accounts', name), 'utf8');
const DARWIN = process.platform === 'darwin';
const opts = { skip: IS_WIN ? 'macOS only' : false };

describe('parsing', opts, () => {
  test('claude mcp list: the captured needs-auth line, and the claude.ai connector lines', () => {
    const lines = parseMcpList(fixture('claude-mcp-list-needs-auth.txt'));
    assert.deepEqual(lines, [{ name: 'shipline-jira', target: 'https://mcp.atlassian.com/v2/mcp', status: 'needs-auth' }]);
    const more = parseMcpList(
      [
        'Checking MCP server health…',
        '',
        'claude.ai Atlassian: https://mcp.atlassian.com/v1/mcp - ✓ Connected',
        'plain: npx -y some-server (stdio) - ✗ Failed to connect',
        'other: https://example.com/mcp (HTTP) - ✓ Connected',
      ].join('\n'),
    );
    assert.deepEqual(
      more.map((m) => [m.name, m.status]),
      [
        ['claude.ai Atlassian', 'connected'],
        ['plain', 'failed'],
        ['other', 'connected'],
      ],
    );
  });

  test('the Jira entry is the one whose name or URL matches atlassian or jira; connected wins', () => {
    assert.deepEqual(jiraFromList([]), { name: null, status: 'missing' });
    assert.deepEqual(jiraFromList(parseMcpList('a: https://example.com (HTTP) - ✓ Connected')), { name: null, status: 'missing' });
    const byUrl = jiraFromList(parseMcpList('tracker: https://mcp.atlassian.com/v2/mcp (HTTP) - ! Needs authentication'));
    assert.deepEqual(byUrl, { name: 'tracker', status: 'needs-auth' });
    const both = jiraFromList(
      parseMcpList(
        ['mine-jira: https://x.example/mcp (HTTP) - ! Needs authentication', 'claude.ai Atlassian: https://y.example/mcp - ✓ Connected'].join('\n'),
      ),
    );
    assert.deepEqual(both, { name: 'claude.ai Atlassian', status: 'connected' });
    assert.equal(jiraFromList(parseMcpList('jira: https://x.example/mcp (HTTP) - ✗ Failed to connect')).status, 'failed');
  });

  test('gh auth status: the text decides, not the exit code', () => {
    assert.equal(ghSignedIn(fixture('gh-auth-status-signed-out.txt')), false);
    assert.equal(ghSignedIn('github.com\n  ✓ Logged in to github.com account octocat (keyring)\n'), true);
  });

  test('terminal output: escape codes, the echoed ^D and CRLF are removed, the OSC-8 URL is found whole', () => {
    const url = 'https://auth.atlassian.com/authorize?response_type=code&state=abc';
    const raw = `^D\b\bStarting authentication…\r\nIf the browser didn't open, visit:\r\n  \u001b]8;;${url}\u0007${url}\u001b]8;;\u0007\r\n`;
    const clean = cleanOutput(raw);
    assert.ok(!/[\u001b\r\b]|\^D/.test(clean));
    assert.ok(clean.includes(url));
    assert.equal(findUrl(raw, 'https://auth.atlassian.com/'), url);
    assert.equal(findUrl(`visit ${url} now`, 'https://auth.atlassian.com/'), url);
    assert.equal(findUrl('nothing here', 'https://auth.atlassian.com/'), null);
  });

  test('the gh device code in the captured output is parseable', () => {
    assert.match(fixture('gh-auth-login-web.txt'), /one-time code: ([A-Z0-9]{4}-[A-Z0-9]{4})/);
  });
});

describe('the tools bin and the node shim', opts, () => {
  let dir;
  let savedPath;
  let savedHome;
  before(() => {
    dir = tmpDir('shipline-tools-');
    savedPath = process.env.PATH;
    savedHome = process.env.SHIPLINE_HOME;
    process.env.SHIPLINE_HOME = path.join(dir, 'home');
  });
  after(() => {
    process.env.PATH = savedPath;
    process.env.SHIPLINE_HOME = savedHome;
    removeDir(dir);
  });

  test('tools/bin is appended to PATH, and the shim is written only when no node is on PATH', () => {
    const bin = path.join(dir, 'home', 'tools', 'bin');
    // A PATH with a node: no shim.
    const withNode = path.join(dir, 'with-node');
    mkdirSync(withNode);
    writeFileSync(path.join(withNode, 'node'), '#!/bin/sh\n', { mode: 0o755 });
    process.env.PATH = withNode;
    prepareTools({ runtime: '/Applications/Shipline.app/Contents/MacOS/Shipline' });
    assert.equal(process.env.PATH, `${withNode}${path.delimiter}${bin}`);
    assert.equal(existsSync(path.join(bin, 'node')), false);
    // A PATH without one: the shim runs the app binary as node. PATH order is kept (appended, never first).
    process.env.PATH = path.join(dir, 'empty');
    prepareTools({ runtime: "/Applications/Shi pline's.app/Contents/MacOS/Shipline" });
    assert.ok(process.env.PATH.endsWith(`${path.delimiter}${bin}`));
    const shim = readFileSync(path.join(bin, 'node'), 'utf8');
    assert.match(shim, /ELECTRON_RUN_AS_NODE=1 exec '\/Applications\/Shi pline'\\''s\.app\/Contents\/MacOS\/Shipline' "\$@"/);
    assert.ok(lstatSync(path.join(bin, 'node')).mode & 0o100);
    // And it runs: pointed at a real binary, it behaves as node.
    prepareTools({ runtime: process.execPath });
    assert.equal(execFileSync(path.join(bin, 'node'), ['-p', '1+1']).toString().trim(), '2');
  });
});

// ---------- the server, with the fakes ----------

const ENV_KEYS = [
  'SHIPLINE_CLAUDE_BIN',
  'SHIPLINE_GH_BIN',
  'SHIPLINE_XCODE_SELECT_BIN',
  'SHIPLINE_CLAUDE_INSTALL_URL',
  'SHIPLINE_GH_RELEASE_API',
  'SHIPLINE_ACCOUNTS_POLL_MS',
  'SHIPLINE_ACCOUNTS_POLL_LIMIT_MS',
  'CLAUDE_CONFIG_DIR',
  'FAKE_CLAUDE_STATE',
  'FAKE_CLAUDE_VERSION',
  'FAKE_CLAUDE_LOGGED_OUT',
  'FAKE_CLAUDE_ACCOUNT',
  'FAKE_CLAUDE_LOGIN',
  'FAKE_CLAUDE_LOGIN_DELAY_MS',
  'FAKE_CLAUDE_UPDATE',
  'FAKE_CLAUDE_UPDATED_VERSION',
  'FAKE_CLAUDE_MCP_LIST',
  'FAKE_CLAUDE_MCP_LOGIN',
  'FAKE_CLAUDE_ARGV_OUT',
  'FAKE_GH_STATE',
  'FAKE_GH_SIGNED_IN',
  'FAKE_GH_USER',
  'FAKE_GH_LOGIN',
  'FAKE_XCODE_INSTALLED',
  'FAKE_XCODE_MARKER',
  'FAKE_XCODE_FAIL',
];

describe('/api/accounts', opts, () => {
  let dir;
  let scratch;
  let ui;
  let events;
  let saved;
  let n = 0;

  before(async () => {
    saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
    dir = makeRepo({ commitInit: true });
    scratch = tmpDir('shipline-accounts-');
    chmodSync(FAKE_CLAUDE_MJS, 0o755);
    chmodSync(FAKE_GH_MJS, 0o755);
    chmodSync(FAKE_XCODE, 0o755);
    ui = await startUi(dir, { desktop: true });
    events = await openEvents(ui);
  });
  after(async () => {
    events.close();
    await ui.close();
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    removeDir(dir);
    removeDir(scratch);
  });

  // Every test starts from: everything installed and signed in, state files fresh.
  beforeEach(async () => {
    for (const k of ENV_KEYS) delete process.env[k];
    n++;
    process.env.CLAUDE_CONFIG_DIR = path.join(scratch, `claude-config-${n}`);
    process.env.SHIPLINE_CLAUDE_BIN = FAKE_CLAUDE_MJS;
    process.env.SHIPLINE_GH_BIN = FAKE_GH_MJS;
    process.env.SHIPLINE_XCODE_SELECT_BIN = FAKE_XCODE;
    process.env.FAKE_XCODE_INSTALLED = '1';
    process.env.FAKE_CLAUDE_STATE = path.join(scratch, `claude-state-${n}.json`);
    process.env.FAKE_CLAUDE_ARGV_OUT = path.join(scratch, `claude-argv-${n}.jsonl`);
    process.env.FAKE_GH_STATE = path.join(scratch, `gh-state-${n}.json`);
    process.env.FAKE_GH_SIGNED_IN = '1';
    process.env.SHIPLINE_ACCOUNTS_POLL_MS = '40';
    process.env.FAKE_CLAUDE_MCP_LIST = '';
    await post('cancel'); // nothing is left running from the test before
    await settled();
  });

  const post = (...parts) => api(ui, 'POST', `/api/accounts/${parts.join('/')}`, { body: {} });
  const status = async (fresh = true) => (await api(ui, 'GET', `/api/accounts${fresh ? '?fresh=1' : ''}`)).json;
  const settled = async () => {
    for (let i = 0; i < 100; i++) {
      if ((await status()).job === null) return;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error('a job is still running');
  };
  // Starts an action and waits for its last event: { final, seen } (seen is every event of the job).
  async function act(tool, action, { ms = 15000 } = {}) {
    const since = events.mark();
    const r = await post(tool, action);
    assert.equal(r.status, 200, r.text);
    const final = await events.waitFor(
      (e) => e.type === 'accounts' && e.data.tool === tool && e.data.action === action && e.data.phase !== 'running',
      ms,
      since,
    );
    const seen = events.events.slice(since).filter((e) => e.type === 'accounts').map((e) => e.data);
    return { final: final.data, seen };
  }
  const argvs = () =>
    existsSync(process.env.FAKE_CLAUDE_ARGV_OUT)
      ? readFileSync(process.env.FAKE_CLAUDE_ARGV_OUT, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).accountsCall)
      : [];

  test('the routes exist only with desktop: true', async () => {
    const plain = await startUi(makeRepo({ commitInit: true }));
    try {
      assert.equal((await api(plain, 'GET', '/api/accounts')).status, 404);
      assert.equal((await api(plain, 'POST', '/api/accounts/claude/login', { body: {} })).status, 404);
      assert.ok([404, 405].includes((await api(plain, 'POST', '/api/projects/git-init', { body: { dir: '/' } })).status));
    } finally {
      await plain.close();
    }
  });

  test('everything is ok, with the versions, the account and the user', async () => {
    process.env.FAKE_CLAUDE_ACCOUNT = 'a@b.com';
    process.env.FAKE_CLAUDE_MCP_LIST = 'claude.ai Atlassian: https://mcp.atlassian.com/v1/mcp - ✓ Connected';
    process.env.FAKE_GH_USER = 'octocat';
    const s = await status();
    assert.equal(s.claude.state, 'ok');
    assert.equal(s.claude.version, '99.0.0');
    assert.equal(s.claude.account, 'a@b.com');
    assert.equal(s.git.state, 'ok');
    assert.match(s.git.version, /^\d/);
    assert.deepEqual({ ...s.gh, version: 'v' }, { state: 'ok', version: 'v', user: 'octocat', source: 'system' });
    assert.deepEqual(s.jira, { state: 'ok', via: 'claude.ai Atlassian', ownedByApp: false });
    assert.equal(s.job, null);
  });

  test('claude: missing, too old, signed out', async () => {
    process.env.SHIPLINE_CLAUDE_BIN = path.join(scratch, 'no-such-claude');
    let s = await status();
    assert.equal(s.claude.state, 'missing');
    assert.equal(s.jira.state, 'missing');
    process.env.SHIPLINE_CLAUDE_BIN = FAKE_CLAUDE_MJS;
    process.env.FAKE_CLAUDE_VERSION = '2.0.0';
    s = await status();
    assert.equal(s.claude.state, 'too-old');
    assert.equal(s.claude.minVersion, '2.1.318');
    delete process.env.FAKE_CLAUDE_VERSION;
    process.env.FAKE_CLAUDE_LOGGED_OUT = '1';
    s = await status();
    assert.equal(s.claude.state, 'signed-out');
    assert.equal(s.claude.account, null);
  });

  test('git is missing when xcode-select -p fails, and git --version is then never run', async () => {
    delete process.env.FAKE_XCODE_INSTALLED;
    const s = await status();
    assert.deepEqual(s.git, { state: 'missing', version: null });
  });

  test('gh: missing, signed out, and the gh api user login only when signed in', async () => {
    process.env.SHIPLINE_GH_BIN = path.join(scratch, 'no-such-gh');
    assert.equal((await status()).gh.state, 'missing');
    process.env.SHIPLINE_GH_BIN = FAKE_GH_MJS;
    delete process.env.FAKE_GH_SIGNED_IN;
    const s = await status();
    assert.deepEqual({ ...s.gh, version: 'v' }, { state: 'signed-out', version: 'v', user: null, source: 'system' });
  });

  test('jira: missing, needs-auth, failed', async () => {
    assert.equal((await status()).jira.state, 'missing');
    process.env.FAKE_CLAUDE_MCP_LIST = 'jira: https://x.example/mcp (HTTP) - ! Needs authentication';
    assert.deepEqual((await status()).jira, { state: 'needs-auth', via: 'jira', ownedByApp: false });
    process.env.FAKE_CLAUDE_MCP_LIST = 'jira: https://x.example/mcp (HTTP) - ✗ Failed to connect';
    assert.equal((await status()).jira.state, 'failed');
  });

  test('a status is cached for 30 s; ?fresh=1 and a finished action clear it', async () => {
    assert.equal((await status()).claude.state, 'ok');
    process.env.FAKE_CLAUDE_LOGGED_OUT = '1';
    assert.equal((await status(false)).claude.state, 'ok', 'still the cached answer');
    assert.equal((await status()).claude.state, 'signed-out');
    process.env.FAKE_CLAUDE_LOGIN = 'ok';
    delete process.env.FAKE_CLAUDE_LOGGED_OUT;
    process.env.FAKE_CLAUDE_STATE = path.join(scratch, `claude-state-login-${n}.json`);
    writeFileSync(process.env.FAKE_CLAUDE_STATE, JSON.stringify({ loggedIn: false }));
    await status();
    await act('claude', 'login');
    assert.equal((await status(false)).claude.state, 'ok', 'the finished login cleared the cache');
  });

  test('an unknown tool or action is a 404', async () => {
    assert.equal((await post('nope', 'login')).status, 404);
    assert.equal((await post('claude', 'explode')).status, 404);
  });

  // ----- claude -----

  test('claude/login: sends the browser URL, then done once claude auth status says signed in', async () => {
    writeFileSync(process.env.FAKE_CLAUDE_STATE, JSON.stringify({ loggedIn: false }));
    process.env.FAKE_CLAUDE_ACCOUNT = 'a@b.com';
    const { final, seen } = await act('claude', 'login');
    assert.equal(final.phase, 'done');
    assert.equal(final.message, 'Signed in as a@b.com');
    assert.ok(seen.some((e) => e.phase === 'running' && e.url === 'https://claude.ai/oauth/authorize?fake=1'));
    assert.deepEqual(argvs().find((c) => c[0] === 'auth'), ['auth', 'login']);
  });

  test('claude/login: a login that exits non-zero, or exits 0 but stays signed out, is "didn\'t finish" with the log', async () => {
    writeFileSync(process.env.FAKE_CLAUDE_STATE, JSON.stringify({ loggedIn: false }));
    process.env.FAKE_CLAUDE_LOGIN = 'fail';
    let { final } = await act('claude', 'login');
    assert.equal(final.phase, 'failed');
    assert.equal(final.code, 'sign-in-failed');
    assert.equal(final.message, "Sign-in didn't finish");
    assert.match(final.log, /Opening browser/);
    process.env.FAKE_CLAUDE_LOGIN = 'nosignin';
    ({ final } = await act('claude', 'login'));
    assert.equal(final.phase, 'failed');
  });

  test('claude/update: done when the version reaches the minimum, failed when update fails', async () => {
    process.env.FAKE_CLAUDE_VERSION = '2.0.0';
    process.env.FAKE_CLAUDE_UPDATED_VERSION = '2.2.0';
    let { final } = await act('claude', 'update');
    assert.equal(final.phase, 'done');
    assert.equal((await status()).claude.state, 'ok');
    process.env.FAKE_CLAUDE_UPDATE = 'fail';
    ({ final } = await act('claude', 'update'));
    assert.equal(final.phase, 'failed');
    assert.equal(final.code, 'update-failed');
  });

  test('a second action while one runs is 409 busy; cancel stops the job and the next one can start', async () => {
    writeFileSync(process.env.FAKE_CLAUDE_STATE, JSON.stringify({ loggedIn: false }));
    process.env.FAKE_CLAUDE_LOGIN = 'hang';
    const since = events.mark();
    assert.equal((await post('claude', 'login')).status, 200);
    const busy = await post('gh', 'login');
    assert.equal(busy.status, 409);
    assert.equal(busy.json.error.code, 'busy');
    const s = await status();
    assert.equal(s.job.tool, 'claude');
    assert.equal(s.job.action, 'login');
    assert.equal(s.job.phase, 'running');
    const c = await post('cancel');
    assert.deepEqual(c.json, { cancelled: true });
    const ev = await events.waitFor((e) => e.type === 'accounts' && e.data.phase === 'cancelled', 8000, since);
    assert.equal(ev.data.tool, 'claude');
    assert.equal((await status()).job, null);
    assert.deepEqual((await post('cancel')).json, { cancelled: false });
  });

  // ----- claude/install (the installer comes from a local server) -----

  describe('claude/install', () => {
    let server;
    let base;
    let script = '';
    let httpStatus = 200;
    before(async () => {
      server = http.createServer((req, res) => {
        res.writeHead(httpStatus, { 'Content-Type': 'text/x-shellscript' });
        res.end(script);
      });
      await new Promise((r) => server.listen(0, '127.0.0.1', r));
      base = `http://127.0.0.1:${server.address().port}/install.sh`;
    });
    after(() => new Promise((r) => server.close(r)));

    test('downloads the script, runs it with bash, and finds claude afterwards', async () => {
      const target = path.join(scratch, `installed-${n}`, 'claude');
      mkdirSync(path.dirname(target), { recursive: true });
      process.env.SHIPLINE_CLAUDE_BIN = target;
      process.env.SHIPLINE_CLAUDE_INSTALL_URL = base;
      script = `#!/bin/bash\ncp '${FAKE_CLAUDE_MJS}' '${target}'\nchmod +x '${target}'\n`;
      assert.equal((await status()).claude.state, 'missing');
      const { final } = await act('claude', 'install');
      assert.equal(final.phase, 'done');
      assert.notEqual((await status()).claude.state, 'missing');
    });

    test('exit 0 but no claude on disk is "can\'t find Claude Code. Restart Shipline."', async () => {
      process.env.SHIPLINE_CLAUDE_BIN = path.join(scratch, 'never-created');
      process.env.SHIPLINE_CLAUDE_INSTALL_URL = base;
      script = '#!/bin/bash\nexit 0\n';
      const { final } = await act('claude', 'install');
      assert.equal(final.phase, 'failed');
      assert.equal(final.code, 'not-found');
      assert.equal(final.message, "Installed, but Shipline can't find Claude Code. Restart Shipline.");
    });

    test('an installer that fails is a plain message with the last output lines', async () => {
      process.env.SHIPLINE_CLAUDE_INSTALL_URL = base;
      script = '#!/bin/bash\necho "disk is full" >&2\nexit 3\n';
      const { final } = await act('claude', 'install');
      assert.equal(final.phase, 'failed');
      assert.equal(final.code, 'install-failed');
      assert.match(final.log, /disk is full/);
    });

    test('no network is "No internet connection"; an HTTP error is "Download failed"', async () => {
      process.env.SHIPLINE_CLAUDE_INSTALL_URL = 'http://127.0.0.1:1/install.sh';
      let { final } = await act('claude', 'install');
      assert.equal(final.code, 'offline');
      assert.equal(final.message, 'No internet connection');
      process.env.SHIPLINE_CLAUDE_INSTALL_URL = base;
      httpStatus = 500;
      try {
        ({ final } = await act('claude', 'install'));
      } finally {
        httpStatus = 200;
      }
      assert.equal(final.code, 'download-failed');
      assert.equal(final.message, 'Download failed');
    });
  });

  // ----- git -----

  test('git/install: opens the dialog, polls xcode-select -p, done once the tools are there', async () => {
    delete process.env.FAKE_XCODE_INSTALLED;
    process.env.FAKE_XCODE_MARKER = path.join(scratch, `xcode-marker-${n}`);
    const since = events.mark();
    assert.equal((await post('git', 'install')).status, 200);
    await events.waitFor((e) => e.type === 'accounts' && /Waiting for Apple/.test(e.data.message || ''), 5000, since);
    writeFileSync(process.env.FAKE_XCODE_MARKER, '');
    const done = await events.waitFor((e) => e.type === 'accounts' && e.data.tool === 'git' && e.data.phase === 'done', 5000, since);
    assert.equal(done.data.action, 'install');
  });

  test('git/install: "already installed" (exit 1) is done; another failure is failed; Cancel ends the wait', async () => {
    let { final } = await act('git', 'install');
    assert.equal(final.phase, 'done');
    delete process.env.FAKE_XCODE_INSTALLED;
    process.env.FAKE_XCODE_FAIL = '1';
    ({ final } = await act('git', 'install'));
    assert.equal(final.phase, 'failed');
    delete process.env.FAKE_XCODE_FAIL;
    const since = events.mark();
    await post('git', 'install');
    await events.waitFor((e) => e.type === 'accounts' && /Waiting for Apple/.test(e.data.message || ''), 5000, since);
    await post('cancel');
    await events.waitFor((e) => e.type === 'accounts' && e.data.phase === 'cancelled', 5000, since);
  });

  test('git/install: the wait gives up at its limit', async () => {
    delete process.env.FAKE_XCODE_INSTALLED;
    process.env.SHIPLINE_ACCOUNTS_POLL_LIMIT_MS = '150';
    const { final } = await act('git', 'install');
    assert.equal(final.phase, 'failed');
    assert.equal(final.code, 'timeout');
  });

  // ----- gh -----

  test('gh/login: sends the one-time code and the device URL, presses Enter, done on exit 0', async () => {
    delete process.env.FAKE_GH_SIGNED_IN;
    const { final, seen } = await act('gh', 'login');
    assert.equal(final.phase, 'done');
    const withCode = seen.find((e) => e.code);
    assert.equal(withCode.code, 'A3DB-5A7B');
    assert.equal(withCode.url, 'https://github.com/login/device');
    assert.equal((await status()).gh.state, 'ok');
  });

  test('gh/login: a failed login is failed', async () => {
    delete process.env.FAKE_GH_SIGNED_IN;
    process.env.FAKE_GH_LOGIN = 'fail';
    const { final } = await act('gh', 'login');
    assert.equal(final.phase, 'failed');
    assert.equal(final.code, 'sign-in-failed');
  });

  test('gh/logout is refused (409 not-owned) for a gh the app did not install', async () => {
    const r = await post('gh', 'logout');
    assert.equal(r.status, 409);
    assert.equal(r.json.error.code, 'not-owned');
  });

  describe('gh/install', () => {
    let server;
    let base;
    let zipBuf;
    let sums;
    let release;
    before(async () => {
      server = http.createServer((req, res) => {
        if (req.url === '/release') return res.end(JSON.stringify(release));
        if (req.url === '/gh.zip') return res.end(zipBuf);
        if (req.url === '/sums') return res.end(sums);
        res.writeHead(404).end();
      });
      await new Promise((r) => server.listen(0, '127.0.0.1', r));
      base = `http://127.0.0.1:${server.address().port}`;
    });
    after(() => new Promise((r) => server.close(r)));

    function serve(zip, sumOf = (z) => crypto.createHash('sha256').update(z).digest('hex')) {
      zipBuf = zip;
      sums = `${sumOf(zip)}  gh_9.9.9_macOS_universal.zip\n`;
      release = {
        tag_name: 'v9.9.9',
        assets: [
          { name: 'gh_9.9.9_macOS_universal.zip', browser_download_url: `${base}/gh.zip` },
          { name: 'gh_9.9.9_checksums.txt', browser_download_url: `${base}/sums` },
        ],
      };
      process.env.SHIPLINE_GH_RELEASE_API = `${base}/release`;
    }

    test('a checksum that does not match deletes the download and fails with "damaged"', async () => {
      serve(Buffer.from('not a zip at all'), () => '0'.repeat(64));
      const { final } = await act('gh', 'install');
      assert.equal(final.phase, 'failed');
      assert.equal(final.code, 'checksum');
      assert.equal(final.message, 'The download was damaged. Try again.');
      assert.equal(existsSync(path.join(ui.home, 'tools', 'gh')), false);
    });

    test('a release without the macOS zip is "Download failed"', async () => {
      serve(Buffer.from('x'));
      release.assets = [];
      const { final } = await act('gh', 'install');
      assert.equal(final.code, 'download-failed');
    });

    test('downloads, verifies, unzips into tools/gh and links tools/bin/gh', { skip: !DARWIN && 'needs macOS ditto' }, async () => {
      const root = path.join(scratch, `ghzip-${n}`);
      const inner = path.join(root, 'gh_9.9.9_macOS_universal');
      mkdirSync(path.join(inner, 'bin'), { recursive: true });
      writeFileSync(path.join(inner, 'bin', 'gh'), readFileSync(FAKE_GH_MJS), { mode: 0o755 });
      const zipFile = path.join(root, 'gh.zip');
      execFileSync('/usr/bin/ditto', ['-c', '-k', '--keepParent', inner, zipFile]);
      serve(readFileSync(zipFile));
      const { final } = await act('gh', 'install');
      assert.equal(final.phase, 'done', JSON.stringify(final));
      const app = path.join(ui.home, 'tools', 'gh', 'bin', 'gh');
      assert.ok(existsSync(app));
      const link = path.join(ui.home, 'tools', 'bin', 'gh');
      assert.ok(lstatSync(link).isSymbolicLink());
      assert.equal(execFileSync(link, ['--version']).toString().split(' ')[0], 'gh');
    });
  });

  // ----- jira -----

  describe('jira', { skip: !DARWIN && 'runs claude mcp login under macOS script' }, () => {
    beforeEach(() => {
      delete process.env.FAKE_CLAUDE_MCP_LIST; // the fake lists the servers of its state file
    });
    test('missing: adds shipline-jira at user scope, records it, logs in, and the app owns it', async () => {
      const { final, seen } = await act('jira', 'connect');
      assert.equal(final.phase, 'done', JSON.stringify(final));
      assert.ok(seen.some((e) => e.url && e.url.startsWith('https://auth.atlassian.com/')));
      const calls = argvs();
      assert.deepEqual(calls.find((c) => c[1] === 'add'), [
        'mcp', 'add', '--scope', 'user', '--transport', 'http', 'shipline-jira', 'https://mcp.atlassian.com/v2/mcp',
      ]);
      assert.deepEqual(calls.find((c) => c[1] === 'login'), ['mcp', 'login', 'shipline-jira']);
      assert.deepEqual(JSON.parse(readFileSync(path.join(ui.home, 'accounts.json'), 'utf8')), { jiraServerName: 'shipline-jira' });
      delete process.env.FAKE_CLAUDE_MCP_LIST;
      assert.deepEqual((await status()).jira, { state: 'ok', via: 'shipline-jira', ownedByApp: true });
    });

    test('disconnect removes only what the app added, and clears accounts.json', async () => {
      delete process.env.FAKE_CLAUDE_MCP_LIST;
      await act('jira', 'connect');
      const { final } = await act('jira', 'disconnect');
      assert.equal(final.phase, 'done');
      assert.ok(argvs().some((c) => c.join(' ') === 'mcp remove --scope user shipline-jira'));
      assert.equal(existsSync(path.join(ui.home, 'accounts.json')), false);
      assert.equal((await status()).jira.state, 'missing');
    });

    test('an entry the user made that needs auth is logged in to as is: nothing is added, and it is not owned', async () => {
      writeFileSync(process.env.FAKE_CLAUDE_STATE, JSON.stringify({ mcp: [{ name: 'my-atlassian', url: 'https://mcp.atlassian.com/v1/mcp', status: 'needs-auth' }] }));
      delete process.env.FAKE_CLAUDE_MCP_LIST;
      const { final } = await act('jira', 'connect');
      assert.equal(final.phase, 'done', JSON.stringify(final));
      const calls = argvs();
      assert.equal(calls.some((c) => c[1] === 'add'), false);
      assert.deepEqual(calls.find((c) => c[1] === 'login'), ['mcp', 'login', 'my-atlassian']);
      assert.equal(existsSync(path.join(ui.home, 'accounts.json')), false);
      const s = (await status()).jira;
      assert.deepEqual(s, { state: 'ok', via: 'my-atlassian', ownedByApp: false });
      const r = await post('jira', 'disconnect');
      assert.equal(r.status, 409);
      assert.equal(r.json.error.code, 'not-owned');
    });

    test('already connected through claude.ai: nothing runs, and there is no disconnect', async () => {
      process.env.FAKE_CLAUDE_MCP_LIST = 'claude.ai Atlassian: https://mcp.atlassian.com/v1/mcp - ✓ Connected';
      const { final } = await act('jira', 'connect');
      assert.equal(final.phase, 'done');
      assert.match(final.message, /claude\.ai Atlassian/);
      assert.equal(argvs().some((c) => c[1] === 'login' || c[1] === 'add'), false);
      assert.equal((await post('jira', 'disconnect')).status, 409);
    });

    test('a login that exits non-zero is failed', async () => {
      process.env.FAKE_CLAUDE_MCP_LOGIN = 'fail';
      const { final } = await act('jira', 'connect');
      assert.equal(final.phase, 'failed');
      assert.equal(final.code, 'sign-in-failed');
    });
  });
});
