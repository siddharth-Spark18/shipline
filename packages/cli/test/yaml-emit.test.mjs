// The YAML writer (src/yaml-emit.mjs) against the vendored parser (templates/shipline/bin/lib.mjs): config.yml through
// the shipped layout, and the generic value quoting (checked through the same emitter with an empty layout).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { emitConfig, rawScalars } from '../src/yaml-emit.mjs';
import { configLayout, validateConfig } from '../src/setup-schema.mjs';
import { parseYaml } from '../templates/shipline/bin/lib.mjs';
import { FIXTURES, TEMPLATES } from './helpers.mjs';

const YAML_FIXTURES = path.join(FIXTURES, 'yaml');

// {} -> null everywhere: the parser reads `key:` with nothing nested as null.
function norm(v) {
  if (Array.isArray(v)) return v.map(norm);
  if (v !== null && typeof v === 'object') {
    const keys = Object.keys(v);
    if (keys.length === 0) return null;
    const out = {};
    for (const k of keys) out[k] = norm(v[k]);
    return out;
  }
  return v;
}

// A generic model written with no layout: every key is an "unknown top-level key", so this exercises the value rules.
const emitGeneric = (model, opts = {}) => emitConfig(model, { layout: '', raw: opts.raw || '' }).replace(/^\n+/, '');

// Emits a file's own model with its own text as `raw`, the way a no-edit save does.
const reEmit = (text) => emitConfig(parseYaml(text), { layout: configLayout(), raw: text });

const templateFile = path.join(TEMPLATES, 'config.yml');
const fixtureFiles = readdirSync(YAML_FIXTURES)
  .filter((f) => f.endsWith('.yml'))
  .map((f) => path.join(YAML_FIXTURES, f));

describe('round trip: parse, emit with raw, parse again', () => {
  for (const file of [templateFile, ...fixtureFiles]) {
    test(path.relative(path.dirname(path.dirname(file)), file), () => {
      const text = readFileSync(file, 'utf8');
      assert.deepEqual(norm(parseYaml(reEmit(text))), norm(parseYaml(text)));
    });
  }
});

describe('the template is unchanged: a no-edit emit gives the exact bytes on disk', () => {
  test('config.yml', () => {
    const text = readFileSync(templateFile, 'utf8');
    assert.equal(reEmit(text), text);
  });

  test('an edit elsewhere keeps the original quoting of unchanged values', () => {
    const text = readFileSync(templateFile, 'utf8');
    const model = parseYaml(text);
    model.stale_task_days = 30;
    const out = emitConfig(model, { layout: configLayout(), raw: text });
    assert.equal(out, text.replace('stale_task_days: 14', 'stale_task_days: 30'));
  });

  test('rawScalars keys lists by index', () => {
    const raw = rawScalars(readFileSync(templateFile, 'utf8'));
    assert.equal(raw.get('branch_pattern'), '"{type}/{key}-{slug}"');
    assert.equal(raw.get('rails.push_default'), 'ask');
    assert.equal(raw.get('protected_paths[0]'), 'migrations/**');
  });
});

describe('fixtures', () => {
  const fx = (name) => readFileSync(path.join(YAML_FIXTURES, name), 'utf8');
  const expected = (name) => readFileSync(path.join(YAML_FIXTURES, 'expected', name), 'utf8');

  for (const name of readdirSync(path.join(YAML_FIXTURES, 'expected'))) {
    test(`${name} is written in the layout as expected`, () => {
      assert.equal(reEmit(fx(name)), expected(name));
    });
  }

  test('config-unknown-key.yml keeps unknown keys, quoting intact, and the removed 2.x keys are not special any more', () => {
    const out = reEmit(fx('config-unknown-key.yml'));
    assert.match(out, /^artifact_root: docs\/shipline$/m);
    assert.match(out, /^folder_pattern: "\{key\}-\{slug\}"$/m);
    assert.equal(parseYaml(out).artifact_root, 'docs/shipline');
    assert.equal(parseYaml(out).tracker, 'jira', 'a leftover tracker key survives as an unknown key');
  });

  test('a team comment in config.yml is not written back', () => {
    const out = reEmit(fx('config-team-comment.yml'));
    assert.doesNotMatch(out, /Team note/);
    assert.doesNotMatch(out, /cloud instance/);
  });

  test('an empty commands map {} is written as a bare `commands:`', () => {
    const model = parseYaml(readFileSync(templateFile, 'utf8'));
    model.commands = {};
    const out = emitConfig(model, { layout: configLayout() });
    assert.match(out, /\ncommands:\n\n# Where a task's plan[^]*?\n# plans_dir: docs\/plans\n\n# Optional[^\n]*\nskills: \[\]\n\n# The flow of a task[^]*?\nsteps:\n[^]*?\n {2}custom: \[\]\n\n# Guardrails:[^]*\nrails:\n[^]*\nscope_check:\n {2}enabled: true\n {2}sensitive_extra: \[\]\n\n# Session start[^\n]*\nstale_task_days: 14\n\n# Optional\. Show only[^\n]*\n# jira_project: PROJ\n$/);
    assert.equal(parseYaml(out).commands, null);
  });
});

function emitValue(value) {
  const text = emitGeneric({ id: 'x', name: value });
  const line = text.split('\n').find((l) => l.startsWith('name'));
  return { text, line, back: parseYaml(text).name };
}

describe('quoting of new values', () => {
  const cases = [
    ['', 'name: ""'],
    ['true', 'name: "true"'],
    ['false', 'name: "false"'],
    ['null', 'name: "null"'],
    ['~', 'name: "~"'],
    ['12', 'name: "12"'],
    ['-3.5', 'name: "-3.5"'],
    ['a: b', 'name: "a: b"'],
    ['x #y', 'name: "x #y"'],
    ['-x', 'name: "-x"'],
    ['#x', 'name: "#x"'],
    ['[x', 'name: "[x"'],
    ['"q', 'name: "\\"q"'],
    ["'q", 'name: "\'q"'],
    [' lead', 'name: " lead"'],
    ['trail ', 'name: "trail "'],
    ['\\bgit\\s+commit\\b', "name: '\\bgit\\s+commit\\b'"],
    ["a|it's", "name: 'a|it''s'"],
    ["it's #x|y", 'name: "it\'s #x|y"'],
    ['plain words', 'name: plain words'],
    ['a:b', 'name: a:b'],
    ["it's", "name: it's"],
  ];
  for (const [value, line] of cases) {
    test(JSON.stringify(value), () => {
      const r = emitValue(value);
      assert.equal(r.line, line);
      assert.equal(r.back, value);
    });
  }

  test('numbers and booleans are written bare', () => {
    const text = emitGeneric({ id: 'x', n: 12, neg: -3, f: 1.5, t: true, no: false, nothing: null, empty: [], map: {} });
    assert.equal(text, 'id: x\nn: 12\nneg: -3\nf: 1.5\nt: true\nno: false\nnothing:\nempty: []\nmap:\n');
    assert.deepEqual(parseYaml(text), { id: 'x', n: 12, neg: -3, f: 1.5, t: true, no: false, nothing: null, empty: [], map: null });
  });
});

function emitList(list) {
  const text = emitGeneric({ id: 'x', items: list });
  return { text, back: parseYaml(text).items };
}

describe('quoting of inline-list items', () => {
  const cases = [
    [['a', 'b'], 'items: [a, b]'],
    [['a', 'b,c'], 'items: [a, "b,c"]'],
    [['x]'], 'items: ["x]"]'],
    [['[x'], 'items: ["[x"]'],
    [["it's"], 'items: ["it\'s"]'],
    [['say "hi"'], 'items: [\'say "hi"\']'],
    [['true', '12', ''], 'items: ["true", "12", ""]'],
    [['{artifact_root}/**'], 'items: ["{artifact_root}/**"]'],
  ];
  for (const [list, line] of cases) {
    test(JSON.stringify(list), () => {
      const r = emitList(list);
      assert.equal(r.text.split('\n')[1], line);
      assert.deepEqual(r.back, list);
    });
  }

  test('an item with both " and , is written as a block list', () => {
    const r = emitList(['plain', 'a "b", c']);
    assert.match(r.text, /^items:\n  - plain\n  - /m);
    assert.deepEqual(r.back, ['plain', 'a "b", c']);
  });

  test("an item with both ' and ' #' is written as a block list", () => {
    const r = emitList(["it's #x|y"]);
    assert.match(r.text, /^items:\n  - "it's #x\|y"$/m);
    assert.deepEqual(r.back, ["it's #x|y"]);
  });
});

describe('rejected values', () => {
  test('a string with a newline is rejected by the schema, not emitted', () => {
    assert.deepEqual(validateConfig({ commands: { test: 'a\nb' } }), [{ path: 'commands.test', message: 'line breaks are not allowed here' }]);
    assert.throws(() => emitGeneric({ name: 'two\nlines' }), /line breaks are not allowed here/);
    assert.throws(() => emitGeneric({ items: ['tab\there'] }), /line breaks are not allowed here/);
  });
});

// ---------- generated input ----------

// Deterministic PRNG (mulberry32) so a failure reproduces.
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TABLE_STRINGS = ['', 'true', '12', 'a: b', 'x #y', '-lead', ' spaced ', 'trail ', '\\bgit\\s+commit\\b|it\'s', 'a,b', 'x]', '[y', '"quoted"', "it's", 'say "hi"', "it's #x|y", 'a "b", c', 'plain', 'docs/**', '{slug}'];

function generator(seed) {
  const r = rng(seed);
  const pick = (arr) => arr[Math.floor(r() * arr.length)];
  const key = () => {
    const n = 1 + Math.floor(r() * 8);
    let s = '';
    for (let i = 0; i < n; i++) s += pick('abcdefghijklmnopqrstuvwxyz_');
    return s;
  };
  const scalar = () => {
    const k = r();
    if (k < 0.6) return pick(TABLE_STRINGS);
    if (k < 0.75) return r() < 0.5;
    return Math.floor(r() * 2000) - 1000;
  };
  const map = (depth) => {
    const out = {};
    const n = 1 + Math.floor(r() * 4);
    for (let i = 0; i < n; i++) out[key()] = value(depth + 1);
    return out;
  };
  const value = (depth) => {
    const k = r();
    if (depth >= 3 || k < 0.5) return scalar();
    if (k < 0.65) return map(depth);
    if (k < 0.85) return Array.from({ length: 1 + Math.floor(r() * 4) }, scalar);
    return Array.from({ length: 1 + Math.floor(r() * 3) }, () => map(depth + 1));
  };
  return () => map(0);
}

test('500 generated models round-trip (and re-emitting with raw is stable)', () => {
  const next = generator(20261104);
  for (let i = 0; i < 500; i++) {
    const model = next();
    let text;
    try {
      text = emitGeneric(model);
    } catch (e) {
      assert.fail(`model #${i} could not be emitted: ${e.message}\n${JSON.stringify(model)}`);
    }
    let back;
    try {
      back = parseYaml(text);
    } catch (e) {
      assert.fail(`model #${i} emitted text that does not parse: ${e.message}\n${text}`);
    }
    assert.deepEqual(norm(back), norm(model), `model #${i}\n${text}`);
    assert.equal(emitGeneric(back, { raw: text }), text, `model #${i} re-emit with raw differs`);
  }
});

// Teams Phase 3: the shipped config.yml has its first block list (protected_paths). The layout reader skips list
// items (their values come from the model), so configs without the guardrail keys are written as before.
// Teams Phase 3: the shipped config.yml has its first block list (protected_paths). The layout reader skips list
// items (their values come from the model), so configs without the guardrail keys are written as before.
describe('the config layout with a block list (Teams Phase 3)', () => {
  const layout = configLayout();
  // The layout without the guardrail keys: everything from "# Guardrails:" up to "# Session start" removed.
  const oldLayout = layout.replace(/\n# Guardrails:[\s\S]*?\n(?=# Session start)/, '\n');
  const fixtureConfigs = readdirSync(YAML_FIXTURES).filter((f) => f.endsWith('.yml'));

  test('the old layout really is the shipped one minus the guardrail keys', () => {
    assert.notEqual(oldLayout, layout);
    assert.ok(!/^(rails|rails_commands|protected_paths|scope_check):/m.test(oldLayout));
    assert.ok(!/^ *- /m.test(oldLayout));
  });

  test('every config fixture (no guardrail keys) is written byte for byte as with the old layout', () => {
    assert.ok(fixtureConfigs.length >= 5);
    for (const f of fixtureConfigs) {
      const text = readFileSync(path.join(YAML_FIXTURES, f), 'utf8');
      const model = parseYaml(text);
      assert.equal(emitConfig(model, { layout, raw: text }), emitConfig(model, { layout: oldLayout, raw: text }), f);
      // And an edit, too.
      const edited = { ...model, tracker: 'github' };
      assert.equal(emitConfig(edited, { layout, raw: text }), emitConfig(edited, { layout: oldLayout, raw: text }), f);
    }
  });

  test('list items in the layout never reach the output: with no protected_paths the default list is not written', () => {
    const model = parseYaml(readFileSync(path.join(TEMPLATES, 'config.yml'), 'utf8'));
    delete model.protected_paths;
    const out = emitConfig(model, { layout });
    assert.ok(!/^ *- /m.test(out), out);
    assert.ok(!out.includes('migrations/**'));
    assert.ok(!out.includes('# Files that need a permission prompt'), 'the comment above a missing key goes with it');
    assert.deepEqual(norm(parseYaml(out)), norm(model));
  });

  test('protected_paths: a block list on disk stays a block list; a new list is written inline and reads back', () => {
    const text = readFileSync(path.join(TEMPLATES, 'config.yml'), 'utf8');
    const model = parseYaml(text);
    model.protected_paths = ['infra/**', '**/*.tf'];
    const out = emitConfig(model, { layout, raw: text });
    assert.match(out, /\nprotected_paths:\n {2}- infra\/\*\*\n {2}- "\*\*\/\*\.tf"\n\n/);
    assert.deepEqual(parseYaml(out).protected_paths, ['infra/**', '**/*.tf']);
    const fresh = emitConfig(model, { layout });
    assert.match(fresh, /^protected_paths: \[infra\/\*\*, "\*\*\/\*\.tf"\]$/m, 'a glob starting with * is quoted (YAML would read an alias)');
    assert.deepEqual(parseYaml(fresh).protected_paths, ['infra/**', '**/*.tf']);
  });
});
