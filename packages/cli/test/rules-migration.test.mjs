// mergeRules: an unedited rules.md becomes the new one; an edited step section keeps its text with the new one after it;
// edited retired sections move into the step that took them over; added sections stay; and the released texts are what
// known-hashes.json says they are.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mergeRules, parseSections } from '../src/rules-migration.mjs';
import { renderMachineText } from '../src/machine.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const released = (v) => readFileSync(path.join(root, 'src', 'released', `rules-${v}.md`), 'utf8');
const shipped = readFileSync(path.join(root, 'templates', 'claude', 'skills', 'shipline-workflow', 'rules.md'), 'utf8');
const sha = (t) => createHash('sha256').update(t).digest('hex');
const known = JSON.parse(readFileSync(path.join(root, 'src', 'known-hashes.json'), 'utf8'));
const section = (text, title) => parseSections(text).sections.find((s) => s.title === title);
const titles = (text) => parseSections(text).sections.map((s) => s.title);

const OLD = released('3.1.0');
const edit = (text, title, add) => text.replace(new RegExp(`(## ${title.replace(/[&]/g, '\\$&')}\\n\\n)`), `$1${add}\n`);

describe('the released rules texts', () => {
  test('are the 3.0.0 and 3.1.0 files byte for byte: their hashes are the ones known-hashes.json records', () => {
    const file = known['.claude/skills/shipline-workflow/rules.md'];
    assert.equal(file[sha(released('3.0.0'))], '3.0.0');
    assert.equal(file[sha(released('3.1.0'))], '3.1.0');
  });

  test('both have the nine step sections', () => {
    for (const v of ['3.0.0', '3.1.0']) assert.deepEqual(titles(released(v)), ['Understand', 'Explore', 'Plan', 'Build', 'Test', 'Verify', 'Self-review', 'Commit & PR', 'PR follow-up']);
  });

  test('the shipped rules.md has the six', () => {
    assert.deepEqual(titles(shipped), ['Understand', 'Plan', 'Build', 'Verify', 'Commit & PR', 'PR follow-up']);
  });
});

describe('the docs agent is docs-writer (4.2.0 plan 4)', () => {
  // `docs` is a task type and a commit prefix, and renderMachineText turns every backticked agent name into `shipline:<name>`:
  // an agent called `docs` would have rewritten the list of types in the app's text.
  const TYPES = '`feat`, `fix`, `chore`, `docs` or `refactor`';
  const skill = readFileSync(path.join(root, 'templates', 'claude', 'skills', 'shipline-workflow', 'SKILL.md'), 'utf8');
  const builder = readFileSync(path.join(root, 'templates', 'claude', 'agents', 'builder.md'), 'utf8');

  test('the rendered templates still list the task types as feat, fix, chore, docs, refactor', () => {
    // builder.md no longer lists them (4.2.0 plan 5): Claude commits, and reads the types in rules.md and SKILL.md.
    for (const [name, text] of [['rules.md', shipped], ['builder.md', builder], ['SKILL.md', skill], ['rules 3.1.0', OLD]]) {
      if (name !== 'builder.md') assert.ok(text.includes(TYPES), `${name} lists the types`);
      const rendered = renderMachineText(text);
      assert.ok(!rendered.includes('shipline:docs'), `${name}: no agent prefix on the docs type`);
      assert.ok(!/`shipline:(feat|fix|chore|refactor)`/.test(rendered), name);
    }
    assert.ok(renderMachineText(shipped).includes(TYPES));
    assert.ok(renderMachineText(skill).includes(TYPES));
  });

  test('an unedited 4.1.0 (3.1.0) machine rules.md is still the old default after rendering: replaced by the new one, not merged, so no notice', () => {
    const r = mergeRules(renderMachineText(OLD), renderMachineText(OLD), renderMachineText(shipped));
    assert.equal(r.merged, false);
    assert.equal(r.text, renderMachineText(shipped));
  });
});

describe('mergeRules', () => {
  test('a rules.md equal to the old default (any line ending, trailing blank lines) becomes the new one, not merged', () => {
    for (const user of [OLD, OLD.replace(/\n/g, '\r\n'), `${OLD}\n\n`]) {
      const r = mergeRules(user, OLD, shipped);
      assert.equal(r.merged, false);
      assert.equal(r.text, shipped);
    }
  });

  test('an edited step section keeps the developer\'s text, then "New in 4.2.0 (review)" and the new text; unedited ones are the new text', () => {
    const user = edit(OLD, 'Build', '- TEAM RULE: run the linter first.');
    const r = mergeRules(user, OLD, shipped);
    assert.equal(r.merged, true);
    assert.deepEqual(titles(r.text), ['Understand', 'Plan', 'Build', 'Verify', 'Commit & PR', 'PR follow-up']);
    const build = section(r.text, 'Build').body;
    assert.ok(build.startsWith('- TEAM RULE: run the linter first.\n'), build);
    assert.ok(build.includes('### New in 4.2.0 (review)\n\n'));
    assert.ok(build.endsWith(section(shipped, 'Build').body));
    assert.ok(section(r.text, 'Build').body.indexOf('TEAM RULE') < section(r.text, 'Build').body.indexOf('New in 4.2.0'));
    assert.equal(section(r.text, 'Plan').body, section(shipped, 'Plan').body);
    assert.equal(section(r.text, 'Understand').body, section(shipped, 'Understand').body);
  });

  test('an edited retired section is appended to the step that took it over, under "From your old rules (review)"; an unedited one is dropped', () => {
    let user = edit(OLD, 'Explore', '- TEAM RULE: read the ADRs.');
    user = edit(user, 'Self-review', '- TEAM RULE: check the changelog.');
    const r = mergeRules(user, OLD, shipped);
    const plan = section(r.text, 'Plan').body;
    assert.ok(plan.includes('### From your old rules (review)\n\n- TEAM RULE: read the ADRs.'), plan);
    const verify = section(r.text, 'Verify').body;
    assert.ok(verify.includes('### From your old rules (review)\n\n- TEAM RULE: check the changelog.'));
    assert.ok(!r.text.includes('## Explore') && !r.text.includes('## Self-review') && !r.text.includes('## Test'));
    // Test was left at its default: its text is not carried.
    assert.ok(!section(r.text, 'Build').body.includes('From your old rules'));
  });

  test('a step edited together with its retired section gets both, the new text between them', () => {
    let user = edit(OLD, 'Plan', '- PLAN EDIT');
    user = edit(user, 'Explore', '- EXPLORE EDIT');
    const plan = section(mergeRules(user, OLD, shipped).text, 'Plan').body;
    const at = (s) => plan.indexOf(s);
    assert.ok(at('PLAN EDIT') >= 0 && at('PLAN EDIT') < at('### New in 4.2.0 (review)') && at('### New in 4.2.0 (review)') < at('### From your old rules (review)') && at('### From your old rules (review)') < at('EXPLORE EDIT'));
  });

  test('a section the developer added is appended at the end as it was; a deleted step section is the new default', () => {
    const user = `${OLD.trimEnd()}\n\n## Release notes\n\n- Add a line to CHANGELOG.md.\n`.replace(/## Verify[\s\S]*?(?=## Self-review)/, '');
    const r = mergeRules(user, OLD, shipped);
    assert.equal(titles(r.text).at(-1), 'Release notes');
    assert.equal(section(r.text, 'Release notes').body, '- Add a line to CHANGELOG.md.');
    assert.equal(section(r.text, 'Verify').body, section(shipped, 'Verify').body, 'deleted: the new default');
  });

  test('comparison ignores trailing whitespace and line endings: a CRLF file with one edited section merges only that section; the output keeps CRLF', () => {
    const user = edit(OLD, 'Commit & PR', '- COMMIT EDIT').replace(/\n/g, '\r\n');
    const r = mergeRules(user, OLD, shipped);
    assert.equal(r.merged, true);
    assert.ok(r.text.includes('\r\n') && !/[^\r]\n/.test(r.text));
    const lf = r.text.replace(/\r\n/g, '\n');
    assert.ok(section(lf, 'Commit & PR').body.startsWith('- COMMIT EDIT'));
    assert.equal(section(lf, 'Build').body, section(shipped, 'Build').body);
  });

  test('3.0.0 as the old default: a file equal to it is replaced; an edit is found against it', () => {
    assert.equal(mergeRules(released('3.0.0'), released('3.0.0'), shipped).merged, false);
    const user = edit(released('3.0.0'), 'Verify', '- V3.0 EDIT');
    assert.ok(section(mergeRules(user, released('3.0.0'), shipped).text, 'Verify').body.startsWith('- V3.0 EDIT'));
  });
});
