// The price table (src/ui/usage/prices.mjs): the current models have a price, a dated or suffixed id finds its entry, and a
// version with no entry stays unknown instead of taking an older version's price. Node 20+.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { costOf, priceFor } from '../../src/ui/usage/prices.mjs';

test('the current models have a price', () => {
  for (const m of ['claude-fable-5-2', 'claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5']) assert.ok(priceFor(m), m);
});

test('Opus 5.6: a request is priced from its own entry, also with a suffix', () => {
  const row = { i: 1_000_000, o: 1_000_000, cr: 1_000_000, c5: 1_000_000, c1: 1_000_000 };
  assert.equal(costOf({ ...row, m: 'claude-opus-5-6' }).toFixed(2), '37.20');
  assert.equal(priceFor('claude-opus-5-6[1m]'), priceFor('claude-opus-5-6'));
});

test('a version with no entry has no price', () => {
  assert.equal(priceFor('claude-opus-5-99'), null);
  assert.equal(costOf({ m: 'claude-opus-5-99', i: 10, o: 10 }), null);
});
