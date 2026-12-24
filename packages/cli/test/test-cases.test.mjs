// test-cases.json: the validator, `stage.mjs cases` (counts, test-cases.md, `--commands` and its hash), the answer to "Run the test
// commands listed above?" recorded by record-answer.mjs with that hash, and the server's `testCases` in the task view.
import { test, before, after, describe } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { hook, makeRepo, removeDir, stage, storeOf } from './helpers.mjs';
import { api, startUi } from './ui/helpers.mjs';
import { FIXED_QUESTIONS, commandLinesOf, commandsApproval, commandsHashOf, renderTestCasesMd, validateTestCases } from '../templates/shipline/bin/lib.mjs';

const uiCase = (extra = {}) => ({
  id: 'TC-1',
  title: 'Export a list',
  criterion: 'The user can export the list as CSV',
  type: 'ui',
  expected: 'A CSV download starts',
  run: [{ step: 'goto', path: '/' }, { step: 'click', target: { role: 'button', name: 'Export' } }, { step: 'shot', caption: 'After export' }],
  ...extra,
});
const cmdCase = (extra = {}) => ({
  id: 'TC-2',
  title: 'The API lists items',
  criterion: 'GET /items returns 200',
  type: 'api',
  expected: 'Exit 0',
  run: [{ step: 'command', command: 'curl -sS localhost:3000/items', expectOutput: '/items/' }],
  ...extra,
});
const file = (cases, extra = {}) => ({ version: 1, rounds: 0, cases, ...extra });

describe('validateTestCases', () => {
  test('a valid file: defaults filled in, counts by status', () => {
    const r = validateTestCases(file([uiCase(), cmdCase({ status: 'passed' }), uiCase({ id: 'TC-3', status: 'failed', reason: 'x' }), uiCase({ id: 'TC-4', status: 'running' })]));
    assert.equal(r.ok, true, r.error);
    assert.deepEqual(r.counts, { passed: 1, failed: 1, notRun: 2 });
    assert.equal(r.data.cases[0].status, 'not-run');
    assert.equal(r.data.cases[0].round, 0);
    assert.deepEqual(r.data.cases[0].evidence, []);
    assert.deepEqual(r.data.adjusted, []);
  });

  test('rejects, with the first problem named: unknown keys, steps and fields, wrong step for the type, ids, size limits', () => {
    const bad = (raw, re) => {
      const r = validateTestCases(raw);
      assert.equal(r.ok, false, JSON.stringify(raw).slice(0, 80));
      assert.match(r.error, re);
    };
    bad(null, /one JSON object/);
    bad({ ...file([]), extra: 1 }, /unknown key "extra"/);
    bad({ version: 2, cases: [] }, /"version" must be 1/);
    bad(file([uiCase({ script: 'x' })]), /unknown key "script"/);
    bad(file([uiCase({ id: 'one' })]), /must look like TC-1/);
    bad(file([uiCase(), uiCase()]), /TC-1 appears twice/);
    bad(file([uiCase({ type: 'perf' })]), /"type" must be one of/);
    bad(file([uiCase({ run: [{ step: 'goto', path: '/' }, { step: 'eval', code: 'x' }] })]), /unknown step "eval"/);
    bad(file([uiCase({ run: [{ step: 'goto', path: '/', extra: 1 }] })]), /unknown field "extra"/);
    bad(file([uiCase({ run: [{ step: 'goto', path: 'https://evil.test/' }] })]), /invalid "path"/);
    bad(file([uiCase({ run: [{ step: 'goto', path: '//evil.test/' }] })]), /invalid "path"/);
    bad(file([uiCase({ run: [{ step: 'click', target: { css: '.x' } }] })]), /a ui case starts with a goto|invalid "target"/);
    bad(file([uiCase({ run: [{ step: 'goto', path: '/' }, { step: 'click', target: { css: '.x' } }] })]), /invalid "target"/);
    bad(file([uiCase({ run: [{ step: 'goto', path: '/' }, { step: 'wait', ms: 60000 }] })]), /invalid "ms"/);
    bad(file([uiCase({ run: [{ step: 'click', target: { text: 'a' } }] })]), /a ui case starts with a goto step/);
    bad(file([uiCase({ run: [{ step: 'goto', path: '/' }, { step: 'command', command: 'ls' }] })]), /command step, which a ui case can't have/);
    bad(file([cmdCase({ run: [{ step: 'goto', path: '/' }] })]), /goto step, which a api case can't have/);
    bad(file([cmdCase({ run: [{ step: 'command', command: 'ls\nrm -rf x' }] })]), /invalid "command"/);
    bad(file([cmdCase({ run: [{ step: 'command', command: 'ls', timeout: 9999 }] })]), /invalid "timeout"/);
    bad(file(Array.from({ length: 201 }, (_, i) => uiCase({ id: `TC-${i + 1}` }))), /at most 200 cases/);
    bad(file([cmdCase({ run: Array.from({ length: 51 }, () => ({ step: 'command', command: 'ls' })) })]), /at most 50 steps/);
  });

  test('evidence paths must be relative and inside the task folder; a missing screenshot file is flagged, not invalid', () => {
    const ev = (path_) => file([uiCase({ evidence: [{ kind: 'screenshot', path: path_, caption: 'c' }] })]);
    for (const p of ['/etc/passwd', '../x.png', 'evidence/../../x.png', 'a\\b.png', '.']) assert.equal(validateTestCases(ev(p)).ok, false, p);
    const dir = makeRepo({ init: false });
    try {
      const r = validateTestCases(ev('evidence/TC-1-1.png'), { taskDir: dir });
      assert.equal(r.ok, true, r.error);
      assert.equal(r.data.cases[0].evidence[0].missing, true);
      mkdirSync(path.join(dir, 'evidence'));
      writeFileSync(path.join(dir, 'evidence', 'TC-1-1.png'), 'x');
      assert.equal(validateTestCases(ev('evidence/TC-1-1.png'), { taskDir: dir }).data.cases[0].evidence[0].missing, undefined);
    } finally {
      removeDir(dir);
    }
  });

  test('test-cases.md: a summary line, a section per case with its steps, the evidence and the adjusted list', () => {
    const r = validateTestCases(
      file(
        [
          uiCase({ status: 'passed', evidence: [{ kind: 'screenshot', path: 'evidence/TC-1-1.png', caption: 'After export' }] }),
          cmdCase({ status: 'failed', reason: 'Exit 7, expected 0', evidence: [{ kind: 'output', command: 'curl x', exit: 7, output: 'boom' }] }),
        ],
        { rounds: 1, adjusted: [{ id: 'TC-1', field: 'target', from: 'Save', to: 'Export' }], note: 'No acceptance criteria: written from the plan.' },
      ),
    );
    const md = renderTestCasesMd(r.data);
    assert.match(md, /^2 cases: 1 passed, 1 failed, 0 not run \(fix round 1\)\.$/m);
    assert.match(md, /### TC-1: Export a list/);
    assert.match(md, /1\. go to \//);
    assert.match(md, /2\. click button "Export"/);
    assert.match(md, /!\[After export\]\(evidence\/TC-1-1\.png\)/);
    assert.match(md, /- Status: failed \(Exit 7, expected 0\)/);
    assert.match(md, /Output of `curl x` \(exit 7\)/);
    assert.match(md, /TC-1: target changed from `Save` to `Export`/);
    assert.match(md, /No acceptance criteria/);
  });

  test('commandLinesOf and commandsHashOf: distinct, sorted, trimmed; the hash ignores order and duplicates', () => {
    const cases = [cmdCase(), cmdCase({ id: 'TC-3', run: [{ step: 'command', command: ' a ' }, { step: 'command', command: 'curl -sS localhost:3000/items' }] }), uiCase()];
    assert.deepEqual(commandLinesOf(cases), ['a', 'curl -sS localhost:3000/items']);
    assert.equal(commandsHashOf(['b', 'a', 'a']), commandsHashOf(['a', 'b']));
    assert.notEqual(commandsHashOf(['a']), commandsHashOf(['a', 'b']));
  });

  test('commandsApproval: needs "Yes, run them" with the hash of the commands the cases have now', () => {
    const cases = [cmdCase()];
    const hash = commandsHashOf(commandLinesOf(cases));
    const yes = FIXED_QUESTIONS.qa_commands.options[0];
    assert.equal(commandsApproval({ answers: {} }, cases).ok, false);
    assert.equal(commandsApproval({ answers: { qa_commands: { answer: 'Not yet', commandsHash: hash } } }, cases).ok, false);
    assert.equal(commandsApproval({ answers: { qa_commands: { answer: yes, commandsHash: 'other' } } }, cases).ok, false);
    assert.equal(commandsApproval({ answers: { qa_commands: { answer: yes, commandsHash: hash } } }, cases).ok, true);
    // A command that changed after the approval.
    const changed = [cmdCase({ run: [{ step: 'command', command: 'curl -sS localhost:3000/other' }] })];
    const r = commandsApproval({ answers: { qa_commands: { answer: yes, commandsHash: hash } } }, changed);
    assert.equal(r.ok, false);
    assert.match(r.reason, /changed or weren't approved: ask again/);
  });
});

let dir;
let n = 0;
let ui = null;
const manifestOf = (slug) => JSON.parse(readFileSync(path.join(storeOf(dir), 'tasks', slug, 'manifest.json'), 'utf8'));
const folder = (slug) => path.join(storeOf(dir), 'tasks', slug);
function task() {
  const i = ++n;
  const s = `tc-s${i}`;
  const slug = `tc-task-${i}`;
  assert.equal(stage(dir, ['start', '--title', slug], s).code, 0);
  return { s, slug };
}
const cases = (slug, list, extra) => writeFileSync(path.join(folder(slug), 'test-cases.json'), JSON.stringify(file(list, extra), null, 2));

function ask(session, label, description) {
  const q = FIXED_QUESTIONS.qa_commands.question;
  const r = hook(dir, 'record-answer.mjs', {
    session_id: session,
    cwd: dir,
    hook_event_name: 'PostToolUse',
    tool_name: 'AskUserQuestion',
    tool_input: { questions: [{ question: q, header: 'Shipline', options: [{ label: 'Yes, run them', description }, { label: 'Not yet' }], multiSelect: false }] },
    tool_response: { answers: { [q]: label } },
  });
  assert.equal(r.code, 0, r.stderr);
  return r;
}

before(() => {
  dir = makeRepo({ commitInit: true });
});
after(async () => {
  if (ui) await ui.close();
  removeDir(dir);
});

describe('stage.mjs cases', () => {
  test('validates, prints the counts and writes test-cases.md; an invalid file is reported and the md is not rewritten', () => {
    const { s, slug } = task();
    const none = stage(dir, ['cases'], s);
    assert.equal(none.code, 1);
    assert.match(none.stderr, /no test-cases\.json in /);
    cases(slug, [uiCase(), cmdCase()]);
    const r = stage(dir, ['cases'], s);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /test-cases\.json is valid: 2 cases \(0 passed, 0 failed, 2 not run\)/);
    const md = readFileSync(path.join(folder(slug), 'test-cases.md'), 'utf8');
    assert.match(md, /^2 cases: 0 passed, 0 failed, 2 not run\.$/m);
    cases(slug, [uiCase({ run: [{ step: 'goto', path: '/' }, { step: 'eval' }] })]);
    const bad = stage(dir, ['cases'], s);
    assert.equal(bad.code, 1);
    assert.match(bad.stderr, /test-cases\.json is invalid: TC-1\.run\[1\] has an unknown step "eval"/);
    assert.equal(readFileSync(path.join(folder(slug), 'test-cases.md'), 'utf8'), md, 'not rewritten');
    writeFileSync(path.join(folder(slug), 'test-cases.json'), '{ nope');
    assert.match(stage(dir, ['cases'], s).stderr, /is not valid JSON/);
  });

  test('--commands prints the distinct command lines and records the hash of exactly that list', () => {
    const { s, slug } = task();
    cases(slug, [cmdCase(), cmdCase({ id: 'TC-3', run: [{ step: 'command', command: 'pnpm test -- -t "export"' }] }), uiCase()]);
    const r = stage(dir, ['cases', '--commands'], s);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stdout, /--- command list: use it, exactly, as the description of the option "Yes, run them" ---\ncurl -sS localhost:3000\/items\npnpm test -- -t "export"\n--- end ---/);
    assert.ok(r.stdout.includes('  question: Run the test commands listed above?\n'));
    assert.equal(manifestOf(slug).qa_commands_shown.commandsHash, commandsHashOf(['curl -sS localhost:3000/items', 'pnpm test -- -t "export"']));
    cases(slug, [uiCase()]);
    assert.match(stage(dir, ['cases', '--commands'], s).stdout, /No case has a command step/);
  });
});

describe('the "Run the test commands listed above?" answer', () => {
  test('recorded with the hash of the list on the option, only when it is the list `cases --commands` printed', () => {
    const { s, slug } = task();
    cases(slug, [cmdCase()]);
    assert.equal(stage(dir, ['cases', '--commands'], s).code, 0);
    const shown = manifestOf(slug).qa_commands_shown.commandsHash;
    // The card showed a different list: nothing is recorded, and the developer and Claude are told.
    const mismatch = ask(s, 'Yes, run them', 'curl -sS localhost:3000/items\nrm -rf /');
    assert.equal(manifestOf(slug).answers.qa_commands, undefined);
    assert.match(mismatch.json.systemMessage, /doesn't match the cases/);
    assert.match(mismatch.json.hookSpecificOutput.additionalContext, /cases --commands/);
    // No description at all.
    ask(s, 'Yes, run them', undefined);
    assert.equal(manifestOf(slug).answers.qa_commands, undefined);
    // The list as printed.
    ask(s, 'Yes, run them', 'curl -sS localhost:3000/items');
    const a = manifestOf(slug).answers.qa_commands;
    assert.equal(a.answer, 'Yes, run them');
    assert.equal(a.commandsHash, shown);
    // "Not yet" is recorded as it is.
    ask(s, 'Not yet', 'whatever');
    assert.equal(manifestOf(slug).answers.qa_commands.answer, 'Not yet');
    // Approved once, then a command changes: the approval no longer fits.
    ask(s, 'Yes, run them', 'curl -sS localhost:3000/items');
    const m = manifestOf(slug);
    assert.equal(commandsApproval(m, [cmdCase()]).ok, true);
    assert.equal(commandsApproval(m, [cmdCase({ run: [{ step: 'command', command: 'curl -sS localhost:3000/changed' }] })]).ok, false);
  });
});

describe('a command list too long for the question (over 1,500 characters)', () => {
  const long = () => Array.from({ length: 40 }, (_, i) => cmdCase({ id: `TC-${i + 1}`, run: [{ step: 'command', command: `echo ${i} ${'y'.repeat(50)}` }] }));
  const listFile = (slug) => path.join(folder(slug), 'qa-commands.txt');
  const print = (s) => {
    const r = stage(dir, ['cases', '--commands'], s);
    assert.equal(r.code, 0, r.stderr);
    return r.stdout;
  };

  test('the list goes to qa-commands.txt and the option names it; the answer is recorded with the hash of the list', () => {
    const { s, slug } = task();
    cases(slug, long());
    const out = print(s);
    const lines = commandLinesOf(long());
    assert.equal(readFileSync(listFile(slug), 'utf8'), `${lines.join('\n')}\n`);
    const text = manifestOf(slug).qa_commands_shown.text;
    assert.match(text, /^40 commands, listed in .*qa-commands\.txt$/);
    assert.ok(text.length < 1500 && out.includes(`\n${text}\n--- end ---`));
    // Another sentence, or a file that was changed after it was shown: not recorded.
    ask(s, 'Yes, run them', `${text}.`);
    assert.equal(manifestOf(slug).answers.qa_commands, undefined);
    writeFileSync(listFile(slug), `${lines.join('\n')}\nrm -rf /\n`);
    assert.match(ask(s, 'Yes, run them', text).json.systemMessage, /doesn't match the cases/);
    assert.equal(manifestOf(slug).answers.qa_commands, undefined);
    writeFileSync(listFile(slug), `${lines.join('\n')}\n`);
    ask(s, 'Yes, run them', text);
    assert.equal(manifestOf(slug).answers.qa_commands.commandsHash, commandsHashOf(lines));
    assert.equal(commandsApproval(manifestOf(slug), long()).ok, true);
    // Short again: the list is on the option and the file is gone.
    cases(slug, [cmdCase()]);
    assert.match(print(s), /---\ncurl -sS localhost:3000\/items\n--- end ---/);
    assert.equal(existsSync(listFile(slug)), false);
  });

  test('the guard refuses edits of qa-commands.txt, by a file tool and by Bash', () => {
    const { s, slug } = task();
    for (const [tool_name, tool_input] of [
      ['Write', { file_path: listFile(slug), content: 'x' }],
      ['Edit', { file_path: listFile(slug), old_string: 'a', new_string: 'b' }],
      ['Bash', { command: `echo x > "${listFile(slug)}"` }],
    ])
      assert.match(hook(dir, 'guard.mjs', { hook_event_name: 'PreToolUse', session_id: s, cwd: dir, tool_name, tool_input }).stdout, /"deny"/, tool_name);
  });
});

describe('the task view', () => {
  test('testCases: null with no file; counts, cases and absolute screenshot paths; { error } when invalid', async () => {
    ui = await startUi(dir);
    const { s, slug } = task();
    const find = async () => (await api(ui, 'GET', '/api/tasks')).json.tasks.find((t) => t.slug === slug);
    assert.equal((await find()).testCases, null);
    mkdirSync(path.join(folder(slug), 'evidence'));
    writeFileSync(path.join(folder(slug), 'evidence', 'TC-1-1.png'), 'png');
    cases(slug, [
      uiCase({ status: 'passed', round: 1, evidence: [{ kind: 'step', text: 'go to /', ok: true }, { kind: 'screenshot', path: 'evidence/TC-1-1.png', caption: 'After export' }, { kind: 'screenshot', path: 'evidence/gone.png', caption: 'gone' }] }),
      cmdCase({ status: 'failed', reason: 'Exit 7, expected 0', evidence: [{ kind: 'output', command: 'curl x', exit: 7, output: 'boom' }] }),
      uiCase({ id: 'TC-3', status: 'running' }),
    ], { rounds: 1 });
    const tc = (await find()).testCases;
    assert.equal(tc.rounds, 1);
    assert.deepEqual(tc.counts, { passed: 1, failed: 1, notRun: 1 });
    assert.deepEqual(tc.cases.map((c) => [c.id, c.status]), [['TC-1', 'passed'], ['TC-2', 'failed'], ['TC-3', 'not-run']]);
    const shots = tc.cases[0].evidence.filter((e) => e.kind === 'screenshot');
    assert.equal(shots[0].path, path.join(folder(slug), 'evidence', 'TC-1-1.png'));
    assert.equal(shots[0].missing, false);
    assert.equal(shots[1].missing, true);
    assert.equal(tc.cases[0].steps.length, 3);
    // The screenshot is served by the existing file route.
    const png = await api(ui, 'GET', `/api/file?path=${encodeURIComponent(shots[0].path)}&raw=1`);
    assert.equal(png.status, 200);
    // An invalid file: the error, not a failed request.
    writeFileSync(path.join(folder(slug), 'test-cases.json'), JSON.stringify({ version: 1, cases: [{ id: 'x' }] }));
    assert.match((await find()).testCases.error, /must look like TC-1/);
    writeFileSync(path.join(folder(slug), 'test-cases.json'), '{ nope');
    assert.match((await find()).testCases.error, /not valid JSON/);
    assert.ok(existsSync(path.join(folder(slug), 'manifest.json')));
    assert.ok(s);
  });
});
