// `stage.mjs pr-feedback` (PR follow-up, 3.1.0): the PR of the task's branch and what is new on it since the last run, read
// through a fake `gh` (test/fixtures/fake-gh.mjs, SHIPLINE_GH_BIN) with fixture JSON and a failing log. Also the pure helpers in
// lib.mjs it is built from, and the follow-up's fixed questions at the followup step. Runs the vendored scripts of a real
// temp repo. Node 18+, so it stays in test:hooks.
import { test, before, after, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { FIXTURES, fakeGhBin, makeRepo, removeDir, stage, storeOf, tmpDir } from './helpers.mjs';
import {
  FIXED_QUESTIONS,
  PR_MAX_ITEMS,
  PR_REPLY_MARKER,
  PR_THREADS_QUERY,
  countNewFeedback,
  describeNewFeedback,
  hasReplyMarker,
  isBotAuthor,
  limitFeedback,
  newPrFeedback,
  normalizePrFeedback,
  normalizeSeen,
  recordSeen,
  trimFailedLog,
} from '../templates/shipline/bin/lib.mjs';

const GH = path.join(FIXTURES, 'gh');
const read = (name) => readFileSync(path.join(GH, name), 'utf8');

let dir;
let tools;
let count;
let n = 0;

const GH_ENV = ['SHIPLINE_GH_BIN', 'FAKE_GH_MODE', 'FAKE_GH_PR', 'FAKE_GH_PR_ERR', 'FAKE_GH_NO_PR', 'FAKE_GH_THREADS', 'FAKE_GH_LOG', 'FAKE_GH_DIR', 'FAKE_GH_COUNT'];

before(() => {
  dir = makeRepo({ commitInit: true });
  tools = tmpDir('shipline-gh-');
  count = path.join(tools, 'count.jsonl');
});
after(() => {
  for (const k of GH_ENV) delete process.env[k];
  removeDir(dir);
  removeDir(tools);
});
beforeEach(() => {
  for (const k of GH_ENV) delete process.env[k];
  process.env.SHIPLINE_GH_BIN = fakeGhBin();
  process.env.FAKE_GH_COUNT = count;
  writeFileSync(count, '');
});

const calls = () => readFileSync(count, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const manifest = (slug) => JSON.parse(readFileSync(path.join(storeOf(dir), 'tasks', slug, 'manifest.json'), 'utf8'));

// A fresh task and session. Returns { session, slug, feedback(...args) } where feedback runs `pr-feedback`.
function startTask() {
  const i = ++n;
  const session = `prf-s${i}`;
  const slug = `export-${i}`;
  const r = stage(dir, ['start', '--title', slug], session);
  assert.equal(r.code, 0, r.stderr);
  return { session, slug, feedback: (...args) => stage(dir, ['pr-feedback', ...args], session) };
}

describe('pr-feedback: what is new', () => {
  test('the first run prints the open items, records the PR and marks what it printed as seen', () => {
    const { slug, feedback } = startTask();
    const r = feedback();
    assert.equal(r.code, 0, r.stderr);
    const out = r.stdout;
    assert.match(out, /PR #12 https:\/\/github\.com\/acme\/app\/pull\/12 \(open, into main, head aaaaaaa\)/);
    assert.match(out, /New since the last run:/);
    // The review that asks for changes, not the approval.
    assert.match(out, /\[review PRR_1\] alice \(human\): Please handle the empty list\./);
    assert.doesNotMatch(out, /PRR_2/);
    // Unresolved threads with file:line, the marker and the comment id to reply to; the resolved one is left out.
    assert.match(out, /\[thread PRRT_1\] src\/export\.js:42 alice \(human\), reply to comment 5001, 1 reply: This loops forever/);
    assert.match(out, /\[thread PRRT_2\] src\/util\.js:7 copilot-pull-request-reviewer \(bot\), reply to comment 5003: Unused import\./);
    assert.doesNotMatch(out, /PRRT_3/);
    // General comments: bots and people alike, and the signed-in user's own (it has no reply marker, so Claude didn't write it).
    assert.match(out, /\[comment IC_1\] dependabot\[bot\] \(bot\)/);
    assert.match(out, /\[comment IC_3\] carol \(human\): Could you add a test/);
    assert.match(out, /\[comment IC_2\] dev \(human\): Thanks, fixed in the next push\./);
    // Failing checks, the log of the failing job only, running ones as pending.
    assert.match(out, /- build \(FAILURE\) https:\/\/github\.com\/acme\/app\/actions\/runs\/9001\/job\/1/);
    assert.match(out, /- ci\/legacy \(FAILURE\)/);
    assert.match(out, /Checks still running \(not failing yet\): e2e/);
    assert.match(out, /Never resolve threads, approve or merge the PR\./);
    assert.match(out, /New items: 6 new comments, 2 failing checks\./);
    assert.doesNotMatch(out, /unrelated lint output/);
    // The manifest records the PR and the seen ids.
    const f = manifest(slug).followup;
    assert.deepEqual(f.pr, { number: 12, url: 'https://github.com/acme/app/pull/12' });
    assert.ok(Date.parse(f.lastChecked) > 0);
    assert.deepEqual(f.seen.threads.sort(), ['PRRT_1', 'PRRT_2']);
    assert.deepEqual(f.seen.comments.sort(), ['IC_1', 'IC_2', 'IC_3']);
    assert.deepEqual(f.seen.reviews, ['PRR_1']);
    assert.deepEqual(f.seen.checks, {
      build: { sha: 'a'.repeat(40), conclusion: 'FAILURE' },
      'ci/legacy': { sha: 'a'.repeat(40), conclusion: 'FAILURE' },
    });
  });

  test('the failing log is trimmed to the last 60 lines of that job', () => {
    const { feedback } = startTask();
    const out = feedback().stdout;
    assert.match(out, /last 60 lines of the failing log:/);
    assert.match(out, /\| Error: expected 3, got 2/);
    assert.match(out, /\| line 80 of the failing build log/);
    assert.match(out, /\| line 22 of the failing build log/);
    assert.doesNotMatch(out, /line 21 of the failing build log/);
  });

  test('a second run prints nothing new; --all prints everything still open again', () => {
    const { slug, feedback } = startTask();
    feedback();
    const before = manifest(slug).followup.seen;
    const again = feedback();
    assert.equal(again.code, 0);
    assert.match(again.stdout, /Nothing new on PR #12/);
    assert.match(again.stdout, /Still open, already shown: 2 unresolved threads, 2 failing checks/);
    assert.doesNotMatch(again.stdout, /\[thread /);
    assert.deepEqual(manifest(slug).followup.seen, before);
    const all = feedback('--all');
    assert.match(all.stdout, /Everything still open \(--all\):/);
    assert.match(all.stdout, /\[thread PRRT_1\]/);
    assert.match(all.stdout, /- build \(FAILURE\)/);
  });

  test('a new push that still fails shows the check again; one that no longer fails is forgotten', () => {
    const { slug, feedback } = startTask();
    feedback();
    process.env.FAKE_GH_PR = 'pr-new-push';
    process.env.FAKE_GH_THREADS = 'threads-empty';
    const r = feedback();
    assert.match(r.stdout, /Failing checks:\n {2}- build \(FAILURE\)/);
    assert.match(r.stdout, /New items: 1 failing check\./);
    assert.deepEqual(manifest(slug).followup.seen.checks, { build: { sha: 'c'.repeat(40), conclusion: 'FAILURE' } }, 'ci/legacy no longer fails');
    // The same push again: nothing new.
    assert.match(feedback().stdout, /Nothing new/);
    // Green now: the seen entry for the check is forgotten, so a later failure shows again.
    process.env.FAKE_GH_PR = 'pr-clean';
    feedback();
    assert.deepEqual(manifest(slug).followup.seen.checks, {});
  });

  test('a conflict is new once per head sha and names the base branch', () => {
    const { slug, feedback } = startTask();
    process.env.FAKE_GH_PR = 'pr-conflict';
    process.env.FAKE_GH_THREADS = 'threads-empty';
    const r = feedback();
    assert.match(r.stdout, /Merge state: CONFLICTING with main\./);
    assert.match(r.stdout, /Merge main into this branch and resolve\?/);
    assert.match(r.stdout, /New items: conflicts with main\./);
    assert.deepEqual(manifest(slug).followup.seen.conflict, { sha: 'b'.repeat(40) });
    const again = feedback();
    assert.match(again.stdout, /Nothing new/);
    assert.match(again.stdout, /a merge conflict/);
    // Resolved: the seen conflict is dropped.
    process.env.FAKE_GH_PR = 'pr-clean';
    feedback();
    assert.equal(manifest(slug).followup.seen.conflict, null);
  });

  test('at most 30 items are printed, the rest is counted and stays unseen', () => {
    const big = tmpDir('shipline-gh-big-');
    try {
      cpSync(GH, big, { recursive: true });
      const pr = JSON.parse(read('pr-clean.json'));
      pr.comments = Array.from({ length: 35 }, (_, i) => ({ id: `IC_${i}`, author: { login: 'carol' }, body: `comment ${i}`, url: '' }));
      writeFileSync(path.join(big, 'pr-clean.json'), JSON.stringify(pr));
      process.env.FAKE_GH_DIR = big;
      process.env.FAKE_GH_PR = 'pr-clean';
      process.env.FAKE_GH_THREADS = 'threads-empty';
      const { slug, feedback } = startTask();
      const r = feedback();
      assert.equal((r.stdout.match(/\[comment IC_/g) || []).length, PR_MAX_ITEMS);
      assert.match(r.stdout, /\+5 more \(run with --all\)/);
      assert.match(r.stdout, /New items: 35 new comments\./);
      assert.equal(manifest(slug).followup.seen.comments.length, PR_MAX_ITEMS);
      assert.match(feedback().stdout, /\[comment IC_30\]/, 'the next run prints the rest');
    } finally {
      removeDir(big);
    }
  });

  test('unreadable review threads are said so, and the rest is still shown', () => {
    process.env.FAKE_GH_THREADS = 'fail';
    const { feedback } = startTask();
    const r = feedback();
    assert.equal(r.code, 0);
    assert.match(r.stdout, /the review threads could not be read/);
    assert.match(r.stdout, /\[comment IC_3\]/);
    assert.doesNotMatch(r.stdout, /\[thread /);
  });
});

describe('pr-feedback: the PR and gh', () => {
  test('the PR is looked up by the task branch the first time, then by the recorded number; only reads are made', () => {
    const { feedback } = startTask();
    feedback();
    feedback();
    const argv = calls();
    assert.deepEqual(argv[0].slice(0, 3), ['pr', 'view', 'feat/export-' + n]);
    assert.equal(argv[0][3], '--json');
    const second = argv.find((a, i) => i > 0 && a[0] === 'pr');
    assert.equal(second[2], '12');
    for (const a of argv) assert.ok(['pr view', 'api graphql', 'run view'].includes(`${a[0]} ${a[1]}`), a.join(' '));
  });

  test('no PR for the branch yet: says so, exits 0, records nothing', () => {
    process.env.FAKE_GH_PR_ERR = 'no pull requests found for branch "feat/x"';
    const { slug, feedback } = startTask();
    const r = feedback();
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, new RegExp(`No PR for feat/${slug} yet\\.`));
    assert.equal(manifest(slug).followup, undefined);
  });

  test('a merged PR is reported with the finish command; a closed one asks', () => {
    process.env.FAKE_GH_PR = 'pr-merged';
    const a = startTask();
    const merged = a.feedback();
    assert.match(merged.stdout, /PR #12 .* was merged\. The task is done: run `node \.shipline\/bin\/stage\.mjs finish`\./);
    assert.deepEqual(manifest(a.slug).followup.pr, { number: 12, url: 'https://github.com/acme/app/pull/12' });
    assert.equal(manifest(a.slug).followup.seen, undefined, 'nothing to see on a merged PR');
    process.env.FAKE_GH_PR = 'pr-closed';
    const b = startTask();
    assert.match(b.feedback().stdout, /was closed without merging\. Ask the developer whether to finish the task/);
  });

  test('gh missing or signed out: says so, suggests gh auth login, exits 1', () => {
    const { slug, feedback } = startTask();
    process.env.SHIPLINE_GH_BIN = path.join(tools, 'no-such-gh');
    let r = feedback();
    assert.equal(r.code, 1);
    assert.match(r.stderr, /gh is not installed/);
    assert.match(r.stderr, /gh auth login/);
    process.env.SHIPLINE_GH_BIN = fakeGhBin();
    process.env.FAKE_GH_MODE = 'signed-out';
    r = feedback();
    assert.equal(r.code, 1);
    assert.match(r.stderr, /gh is not signed in\. Run `gh auth login`/);
    assert.equal(manifest(slug).followup, undefined);
  });

  test('a task with no session is refused like the other commands', () => {
    const r = stage(dir, ['pr-feedback']);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /No task in this session|no session id/i);
  });
});

describe('the follow-up step prints its fixed questions', () => {
  test('at followup: the push mode and the push question, word for word, and the pr-feedback command', () => {
    const { session } = startTask();
    for (const id of ['explore', 'plan', 'build', 'test', 'verify', 'review', 'pr']) assert.equal(stage(dir, ['step', id, '--skip', 'test'], session).code, 0);
    const r = stage(dir, ['step', 'followup'], session);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /Push mode \(ask once, before the first fix of a follow-up\):/);
    assert.ok(r.stdout.includes(`question: ${FIXED_QUESTIONS.push_mode.question}`));
    assert.ok(r.stdout.includes('options: "Push as you go" and "Ask before each push"'));
    assert.ok(r.stdout.includes(`question: ${FIXED_QUESTIONS.push.question}`));
    assert.ok(r.stdout.includes('options: "Yes, push and reply" and "Not yet"'));
    assert.match(r.stdout, /stage\.mjs pr-feedback/);
  });
});

describe('the pure helpers', () => {
  const view = (extra = {}) => ({ ...JSON.parse(read('pr-open.json')), ...extra });
  const threads = () => JSON.parse(read('threads-open.json'));

  test('isBotAuthor: type Bot, a [bot] login, or nothing else', () => {
    assert.equal(isBotAuthor({ login: 'x', type: 'Bot' }), true);
    assert.equal(isBotAuthor({ login: 'x', __typename: 'Bot' }), true);
    assert.equal(isBotAuthor({ login: 'renovate[bot]' }), true);
    assert.equal(isBotAuthor({ login: 'alice', type: 'User' }), false);
    assert.equal(isBotAuthor(null), false);
  });

  test('trimFailedLog keeps the last N lines of one job and drops the job and step prefixes and timestamps', () => {
    const log = read('run-log.txt');
    const build = trimFailedLog(log, 'build', 60);
    assert.equal(build.length, 60);
    assert.equal(build[build.length - 1], 'Error: expected 3, got 2');
    assert.equal(build[0], 'line 22 of the failing build log');
    assert.deepEqual(trimFailedLog(log, 'lint', 60), ['unrelated lint output']);
    // A job the log has no lines for: the whole (trimmed) log. A log with no prefixes at all stays as it is.
    assert.equal(trimFailedLog(log, 'nope', 5).length, 5);
    assert.deepEqual(trimFailedLog('a\nb\nc\n', 'x', 2), ['b', 'c']);
  });

  test('normalizePrFeedback: unresolved threads, changes requested, failing and pending checks, the viewer\'s own unmarked comment', () => {
    const fb = normalizePrFeedback(view(), threads());
    assert.deepEqual(fb.threads.map((t) => t.id), ['PRRT_1', 'PRRT_2']);
    assert.equal(fb.threads[1].line, 7, 'an outdated thread falls back to its original line');
    assert.deepEqual(fb.reviews.map((r) => r.id), ['PRR_1']);
    assert.deepEqual(fb.comments.map((c) => c.id), ['IC_1', 'IC_2', 'IC_3']);
    assert.deepEqual(fb.failing.map((c) => [c.name, c.runId]), [['build', '9001'], ['ci/legacy', null]]);
    assert.deepEqual(fb.pending, ['e2e']);
    assert.equal(fb.conflicting, false);
    assert.throws(() => normalizePrFeedback('{}', null));
    assert.deepEqual(normalizePrFeedback(view(), 'not json').threads, [], 'unreadable thread data counts as none');
  });

  test('newPrFeedback, countNewFeedback and describeNewFeedback follow the seen rules', () => {
    const fb = normalizePrFeedback(view(), threads());
    const all = newPrFeedback(fb, null);
    const counts = countNewFeedback(all);
    assert.deepEqual(counts, { comments: 6, checks: 2, conflict: false, total: 8 });
    assert.equal(describeNewFeedback(counts, 'main'), '6 new comments, 2 failing checks');
    assert.equal(describeNewFeedback({ comments: 1, checks: 1, conflict: true }, 'main'), '1 new comment, 1 failing check, conflicts with main');
    const { shown } = limitFeedback(all);
    const seen = recordSeen(null, fb, shown);
    assert.equal(countNewFeedback(newPrFeedback(fb, seen)).total, 0);
    assert.equal(countNewFeedback(newPrFeedback(fb, seen, { all: true })).total, 8);
    // A different sha or conclusion makes a check new again.
    const moved = { ...fb, sha: 'd'.repeat(40), failing: fb.failing.map((c) => ({ ...c, sha: 'd'.repeat(40) })) };
    assert.deepEqual(newPrFeedback(moved, seen).failing.map((c) => c.name), ['build', 'ci/legacy']);
    assert.deepEqual(normalizeSeen('junk'), { comments: [], threads: [], threadReplies: {}, reviews: [], checks: {}, conflict: null });
  });
});

describe("the developer's own comments and Claude's replies (4.2.0 plan 8)", () => {
  const ME = { login: 'dev' };
  const view = (extra = {}) => JSON.stringify({ number: 1, url: 'u', state: 'OPEN', mergeable: 'MERGEABLE', headRefOid: 'a', baseRefName: 'main', reviews: [], comments: [], statusCheckRollup: [], ...extra });
  const node = (id, login, body) => ({ databaseId: id, body, url: '', author: { login, __typename: 'User' } });
  const threadsOf = (nodes, { head = nodes[0], total = nodes.length } = {}) =>
    JSON.stringify({ data: { viewer: ME, repository: { pullRequest: { reviewThreads: { nodes: [{ id: 'T1', isResolved: false, isOutdated: false, path: 'a.js', line: 1, originalLine: 1, head: { nodes: [head] }, comments: { totalCount: total, nodes } }] } } } } });
  const none = JSON.stringify({ data: { viewer: ME, repository: { pullRequest: { reviewThreads: { nodes: [] } } } } });
  const reply = (id, body = 'Fixed.') => node(id, 'dev', `${body} ${PR_REPLY_MARKER}`);
  const fresh = (threads, seen) => newPrFeedback(normalizePrFeedback(view(), threads), seen);
  const seenAfter = (threads, seen = null) => {
    const fb = normalizePrFeedback(view(), threads);
    return recordSeen(seen, fb, limitFeedback(newPrFeedback(fb, seen)).shown);
  };

  test('the marker counts at the end of the full text, with the backslash some shells add, and is cut from what is shown', () => {
    assert.equal(hasReplyMarker(`Fixed. ${PR_REPLY_MARKER}\n`), true);
    assert.equal(hasReplyMarker('Fixed. <\\!-- shipline:reply -->'), true);
    assert.equal(hasReplyMarker(`${PR_REPLY_MARKER} but then more`), false);
    const fb = normalizePrFeedback(view({ comments: [{ id: 'C', author: { login: 'eve' }, body: `Hi ${PR_REPLY_MARKER}`, url: '' }] }), none);
    assert.deepEqual(fb.comments.map((c) => c.body), ['Hi'], "another person's comment with the marker is still theirs");
  });

  test("the developer's comment and own review are feedback; Claude's marked ones aren't, however long", () => {
    const long = `${'x'.repeat(900)} ${PR_REPLY_MARKER}`;
    const fb = normalizePrFeedback(
      view({
        comments: [{ id: 'C1', author: ME, body: 'Rename this', url: '' }, { id: 'C2', author: ME, body: long, url: '' }],
        reviews: [{ id: 'R1', state: 'COMMENTED', author: ME, body: 'Two things' }, { id: 'R2', state: 'COMMENTED', author: ME, body: '' }, { id: 'R3', state: 'COMMENTED', author: ME, body: `Done ${PR_REPLY_MARKER}` }, { id: 'R4', state: 'COMMENTED', author: { login: 'bob' }, body: 'fyi' }],
      }),
      none,
    );
    assert.deepEqual(fb.comments.map((c) => c.id), ['C1']);
    assert.deepEqual(fb.reviews.map((r) => r.id), ['R1']);
  });

  test("a thread is new again for a reply that isn't Claude's, also when Claude's own follows it; the new comments are listed", () => {
    const first = [node(1, 'alice', 'Loop'), node(2, 'dev', 'Look at this')];
    const a = fresh(threadsOf(first), null);
    assert.deepEqual(a.threads[0].fresh.map((c) => c.id), ['2'], 'the first time: every reply after the first comment');
    const seen = seenAfter(threadsOf(first));
    assert.deepEqual(seen.threadReplies, { T1: '2' });
    assert.equal(fresh(threadsOf(first), seen).threads.length, 0);
    assert.equal(fresh(threadsOf([...first, reply(3)]), seen).threads.length, 0, "Claude's own reply");
    const more = fresh(threadsOf([...first, reply(3), node(4, 'dev', 'Not quite'), reply(5)]), seen);
    assert.deepEqual(more.threads[0].fresh.map((c) => c.id), ['4']);
    // Only the last 20 come back: the first comment is read apart, and the recorded one may be gone.
    const cut = fresh(threadsOf([reply(8), node(9, 'dev', 'Still')], { head: first[0], total: 25 }), seen);
    assert.deepEqual([cut.threads[0].body, cut.threads[0].replyTo, cut.threads[0].fresh.map((c) => c.id)], ['Loop', 1, ['9']]);
    assert.match(PR_THREADS_QUERY, /head:comments\(first:1\).*comments\(last:20\)/);
  });

  test('an older task\'s record makes no noise, and is brought up to date; a thread read that failed loses no record', () => {
    const list = [node(1, 'alice', 'Loop'), node(2, 'bob', 'Yes')];
    const old = { threads: ['T1'], comments: [], reviews: [], checks: {}, conflict: null };
    assert.equal(fresh(threadsOf(list), old).threads.length, 0);
    const now = seenAfter(threadsOf(list), old);
    assert.deepEqual(now.threadReplies, { T1: '2' });
    assert.equal(fresh(threadsOf([...list, node(3, 'dev', 'New')]), now).threads.length, 1);
    assert.deepEqual(seenAfter('not json', now).threadReplies, { T1: '2' });
  });

  test('while the threads can\'t be read nobody knows who is signed in: a marked comment waits, then it is judged', () => {
    const v = view({ comments: [{ id: 'C1', author: { login: 'eve' }, body: `Hi ${PR_REPLY_MARKER}`, url: '' }, { id: 'C2', author: ME, body: 'Plain', url: '' }] });
    assert.deepEqual(normalizePrFeedback(v, null).comments.map((c) => c.id), ['C2']);
    assert.deepEqual(normalizePrFeedback(v, none).comments.map((c) => c.id), ['C1', 'C2']);
  });

  test('pr-feedback tells Claude to end each reply with the marker', () => {
    const out = startTask().feedback().stdout;
    assert.equal(out.split(PR_REPLY_MARKER).length - 1, 2);
    assert.match(out, /Keep the marker at the very end of every reply/);
  });
});

describe('the recorded questions', () => {
  test('the follow-up questions are fixed and the push mode records auto / ask', () => {
    assert.deepEqual(FIXED_QUESTIONS.push_mode.options, ['Push as you go', 'Ask before each push']);
    assert.deepEqual(FIXED_QUESTIONS.push_mode.values, { 'Push as you go': 'auto', 'Ask before each push': 'ask' });
    assert.equal(FIXED_QUESTIONS.push.question, 'Push these fixes and reply to the comments?');
  });
});
