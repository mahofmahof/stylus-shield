import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  WAD, MAX_UINT128 as MAX, isIntentOrder, isCommitmentIntent, formatCommitmentPayload,
  simulateBatchClearing as clear, checkConservation, estimateComputeGas,
} from '../dist/index.js';

const buy = (amount, limitPrice) => ({ isBuy: true, amount, limitPrice });
const sell = (amount, limitPrice) => ({ isBuy: false, amount, limitPrice });
const sum = (items) => items.reduce((a, b) => a + b, 0n);

function checkRows(orders, result) {
  assert.ok(checkConservation(result));
  assert.equal(result.totalEscrowed, sum(orders.map((order) => order.amount)));
  assert.equal(result.totalRefunded, sum(result.settlements.map((row) => row.refunded)));
  for (const side of [true, false]) {
    assert.equal(sum(result.settlements.filter((_, i) => orders[i].isBuy === side).map((row) => row.filled)), result.matchedVolume);
  }
  result.settlements.forEach(({ filled, refunded }, i) => {
    assert.ok(filled >= 0n && refunded >= 0n);
    assert.equal(filled + refunded, orders[i].amount);
  });
}

test('validates ABI types and widths without coercion', () => {
  assert.ok(isIntentOrder(buy(0n, MAX)));
  for (const bad of [null, {}, buy(1, 1n), buy(-1n, 0n), buy(1n, MAX + 1n), { ...buy(1n, 0n), isBuy: 1 }]) {
    assert.equal(isIntentOrder(bad), false);
    assert.throws(() => clear([bad]), TypeError);
  }
  assert.throws(() => clear(Array(1)), TypeError);
});

test('formats the Solidity/Rust commitment fixture as six static ABI words', () => {
  const intent = { ...buy(WAD, 5n * WAD / 2n), trader: `0x${'11'.repeat(20)}`, batchId: 42n, salt: `0x${'22'.repeat(32)}` };
  const expected = '0x' + [
    '0000000000000000000000001111111111111111111111111111111111111111',
    '000000000000000000000000000000000000000000000000000000000000002a',
    '0000000000000000000000000000000000000000000000000000000000000001',
    '0000000000000000000000000000000000000000000000000de0b6b3a7640000',
    '00000000000000000000000000000000000000000000000022b1c8c1227a0000',
    '22'.repeat(32),
  ].join('');
  assert.ok(isCommitmentIntent(intent));
  assert.equal(formatCommitmentPayload(intent), expected);
  assert.equal(formatCommitmentPayload({ ...intent, salt: `0x${'AB'.repeat(32)}` }).slice(-64), 'ab'.repeat(32));
  assert.equal(formatCommitmentPayload({ ...intent, isBuy: false }).slice(130, 194), '0'.repeat(64));
  for (const patch of [{ batchId: 1n << 64n }, { trader: '0x1234' }, { salt: `0x${'a'.repeat(63)}\n` }]) {
    assert.equal(isCommitmentIntent({ ...intent, ...patch }), false);
    assert.throws(() => formatCommitmentPayload({ ...intent, ...patch }), TypeError);
  }
});

test('empty, one-sided and uncrossed batches refund everything', () => {
  for (const orders of [[], [sell(2n, 5n)], [buy(1n, 4n), sell(2n, 5n)]]) {
    const result = clear(orders);
    assert.equal(result.clearingPrice, 0n);
    assert.equal(result.matchedVolume, 0n);
    assert.deepEqual(result.settlements, orders.map(({ amount }) => ({ filled: 0n, refunded: amount })));
    checkRows(orders, result);
  }
});

test('lowest maximum-volume limit wins, ignoring zero-size orders; zero-price trades work', () => {
  const orders = [buy(4n, 9n), buy(0n, 6n), sell(4n, 7n), sell(1n, 10n)];
  const result = clear(orders);
  assert.equal(result.clearingPrice, 7n);
  assert.equal(result.matchedVolume, 4n);
  checkRows(orders, result);
  const zero = clear([buy(4n, 0n), sell(4n, 0n)]);
  assert.equal(zero.clearingPrice, 0n);
  assert.equal(zero.matchedVolume, 4n);
});

test('largest remainder wins first, with ties by input order rather than price priority', () => {
  const orders = [sell(2n, 5n), sell(2n, 3n), sell(3n, 2n), buy(3n, 9n)];
  const result = clear(orders);
  assert.equal(result.clearingPrice, 2n); // Already fully matched; higher limits cannot improve it.
  assert.deepEqual(result.settlements.map((o) => o.filled), [0n, 0n, 3n, 3n]);
  const oversubscribed = [buy(2n, 5n), buy(2n, 6n), buy(3n, 7n), sell(2n, 4n)];
  const partial = clear(oversubscribed);
  assert.deepEqual(partial.settlements.map((o) => o.filled), [1n, 0n, 1n, 2n]);
  checkRows(oversubscribed, partial);
  checkRows(orders, result);
});

test('matches the Rust full-width fixture and rejects sum or ABI capacity overflow', () => {
  const n = MAX / 3n;
  const orders = [buy(n, MAX), buy(n, MAX), sell(n, MAX)];
  const result = clear(orders);
  assert.equal(result.clearingPrice, MAX);
  assert.deepEqual(result.settlements.map((o) => o.filled), [n / 2n + 1n, n / 2n, n]);
  checkRows(orders, result);
  assert.throws(() => clear([buy(MAX, MAX), sell(1n, MAX)]), /escrow/);
  assert.equal(clear(Array(256).fill(buy(0n, 0n))).settlements.length, 256);
  assert.throws(() => clear(Array(257).fill(buy(0n, 0n))), /256/);
});

test('rejects mismatched, negative and non-ABI conservation totals', () => {
  for (const [totalEscrowed, totalCleared, totalRefunded] of [[5n, 4n, 0n], [0n, 1n, -1n], [5, 4, 1], [MAX + 1n, MAX, 1n]]) {
    assert.equal(checkConservation({ totalEscrowed, totalCleared, totalRefunded }), false);
  }
});

test('gas estimates match the demo model and handle zero and invalid counts', () => {
  assert.deepEqual(estimateComputeGas(64), { stylus: 12482, evm: 211740, ratio: 211740 / 12482, ink: 124820000 });
  assert.equal(estimateComputeGas(0).stylus, 450);
  assert.ok(estimateComputeGas(256).evm > estimateComputeGas(64).evm);
  for (const count of [-1, 2.5, 257, Infinity, NaN]) assert.throws(() => estimateComputeGas(count), RangeError);
});
