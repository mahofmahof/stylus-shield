import test from 'node:test';
import assert from 'node:assert/strict';
import { benchmark, clearBatch, fixed, makeIntent, scenarios, verifyIntents } from './engine.js';

const ordersFrom = (rows) => rows.map(([alias, side, amount, price], i) => ({ id: i + 1, alias, side, amount: fixed(amount), price: fixed(price) }));

test('balanced batch clears at 3,420 with exact ETH and USDG conservation', () => {
  const batch = clearBatch(ordersFrom(scenarios[0].rows));
  assert.equal(batch.price, fixed('3420'));
  assert.equal(batch.volume, fixed('9.75'));
  assert.equal(batch.quote, fixed('33345'));
  assert.equal(batch.conserved, true);
});

test('the lowest limit wins equal-volume ties; eligible orders fill pro rata regardless of limit', () => {
  const batch = clearBatch(ordersFrom([['A', 'Buy', '8', '3440'], ['B', 'Buy', '6', '3450'], ['C', 'Buy', '4', '3460'], ['D', 'Sell', '7', '3420']]));
  assert.equal(batch.price, fixed('3420'));
  assert.deepEqual(batch.rows.map((o) => o.filled), [3_111_111n, 2_333_333n, 1_555_556n, 7_000_000n]);
  assert.equal(batch.conserved, true);
});

test('no cross or one-sided batch refunds all escrow', () => {
  const orders = ordersFrom([['A', 'Buy', '1', '3390'], ['B', 'Sell', '2', '3400']]);
  for (const input of [[], orders.slice(0, 1), orders]) {
    const batch = clearBatch(input);
    assert.equal(batch.volume, 0n);
    assert.equal(batch.conserved, true);
    assert.ok(batch.rows.every((o) => o.escrow === o.refund));
  }
});

test('quote remainder allocation conserves the ledger at fractional prices', () => {
  const batch = clearBatch(ordersFrom([['A', 'Buy', '0.000001', '1.5'], ['B', 'Buy', '0.000001', '1.5'], ['C', 'Sell', '0.000002', '1.5']]));
  assert.equal(batch.quote, 3n);
  assert.deepEqual(batch.rows.map((o) => o.paid), [2n, 1n, 3n]);
  assert.equal(batch.conserved, true);
});

test('salts are randomized and reveal rejects modified intent data', async () => {
  const input = scenarios[0].rows[0];
  const a = await makeIntent(input, 1), b = await makeIntent(input, 2);
  assert.match(a.hash, /^0x[0-9a-f]{64}$/);
  assert.match(a.salt, /^0x[0-9a-f]{64}$/);
  assert.notEqual(a.salt, b.salt);
  assert.notEqual(a.hash, b.hash);
  assert.equal(await verifyIntents([a, b]), true);
  assert.equal(await verifyIntents([{ ...a, price: a.price + 1n }]), false);
});

test('decimal input is positive and bounded; benchmark responds across slider range', () => {
  for (const value of ['0', '-1', 'NaN', '12.1234567', '1e2', '10000000']) assert.throws(() => fixed(value));
  assert.equal(fixed('12.123456'), 12_123_456n);
  assert.ok(benchmark(8).ratio >= 12);
  assert.ok(benchmark(256).ratio > benchmark(8).ratio);
  assert.equal(benchmark(64).ink, benchmark(64).stylus * 10_000);
});
