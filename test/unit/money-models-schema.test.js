import { test } from 'node:test';
import assert from 'node:assert/strict';
import { usdToMicros, microsToUsd, formatUsd, formatTokens, formatAmount } from '../../src/shared/money.js';
import { modelMatches, modelAllowed } from '../../src/shared/models.js';
import { validate, parse, ValidationError } from '../../src/shared/schema.js';

test('money: micros are exact integers', () => {
  assert.equal(usdToMicros(0.0013275000000000001), 1328);
  assert.equal(usdToMicros('2.5'), 2_500_000);
  assert.equal(usdToMicros(NaN), 0);
  assert.equal(microsToUsd(1328), 0.001328);
  let sum = 0; for (let i = 0; i < 10; i++) sum += usdToMicros(0.1);
  assert.equal(sum, 1_000_000);
});

test('money: formatting', () => {
  assert.equal(formatUsd(3.2), '$3.20');
  assert.equal(formatUsd(1234.5), '$1,234.50');
  assert.equal(formatUsd(0.004), '$0.004');
  assert.equal(formatUsd(0), '$0.00');
  assert.equal(formatTokens(950), '950');
  assert.equal(formatTokens(12345), '12k');
  assert.equal(formatTokens(1_200_000), '1.2M');
  assert.equal(formatAmount('usd', 3.2), '$3.20');
  assert.equal(formatAmount('tokens', 12345), '12k tokens');
});

test('models: substring and glob matching', () => {
  assert.ok(modelMatches('opus', 'claude-opus-4-7'));
  assert.ok(modelMatches('SONNET', 'claude-sonnet-4-6'));
  assert.ok(modelMatches('claude-*-4-5', 'claude-haiku-4-5'));
  assert.ok(!modelMatches('claude-*-4-5', 'claude-haiku-4-5-20251001'));
  assert.ok(!modelMatches('opus', 'claude-sonnet-4-6'));
  assert.ok(modelAllowed(null, 'anything'));
  assert.ok(modelAllowed(['sonnet'], null), 'unknown model cannot be judged');
  assert.ok(!modelAllowed([], 'claude-sonnet-4-6'));
  assert.ok(!modelAllowed(['sonnet', 'haiku'], 'claude-fable-5'), 'new families are denied by an allow-list (v1 bug)');
});

test('schema: types, ranges, enums, partial', () => {
  const S = { name: { type: 'string', required: true, min: 1, maxLen: 5 }, n: { type: 'int', min: 0, max: 10 }, e: { type: 'string', enum: ['a', 'b'] }, d: { type: 'bool', default: true } };
  assert.deepEqual(parse(S, { name: ' ab ', n: 3 }), { name: 'ab', n: 3, d: true });
  const r = validate(S, { name: 'toolong', n: 1.5, e: 'c' });
  assert.equal(r.ok, false);
  assert.deepEqual(Object.keys(r.errors).sort(), ['e', 'n', 'name']);
  assert.throws(() => parse(S, {}), ValidationError);
  assert.deepEqual(parse(S, { n: 2 }, { partial: true }), { n: 2 });
  assert.equal(validate(S, [1]).ok, false);
  assert.equal(validate(S, null).ok, false);
  const A = { list: { type: 'array', nullable: true, items: { type: 'string', maxLen: 3 } } };
  assert.deepEqual(parse(A, { list: ['ab'] }), { list: ['ab'] });
  assert.equal(validate(A, { list: ['abcd'] }).ok, false);
  assert.deepEqual(parse(A, { list: null }), { list: null });
});
