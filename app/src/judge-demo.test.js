import test from 'node:test';
import assert from 'node:assert/strict';
import { WAD } from '../../sdk/src/index.ts';
import { DEMO_DURATION, STEP_STARTS, sandwichExample, settlementExample } from './judge-demo.js';

test('judge demo has four stages within 15 seconds and exact modeled sandwich loss', () => {
  assert.equal(DEMO_DURATION, 15_000);
  assert.equal(STEP_STARTS.length, 4);
  assert.equal(STEP_STARTS[0], 0);
  assert.ok(STEP_STARTS.every((t, i) => t < DEMO_DURATION && (i === 0 || t > STEP_STARTS[i - 1])));
  assert.deepEqual(sandwichExample(), { victimIn: 2500n, expected: 30n, received: 20n, loss: 10n });
});

test('judge demo follows ETH-only clearing and claim accounting', () => {
  const result = settlementExample();
  assert.equal(result.clearingPrice, 100n * WAD);
  assert.equal(result.matchedVolume, 2n * WAD);
  assert.deepEqual([result.totalCleared, result.totalRefunded, result.totalEscrowed], [4n * WAD, WAD, 5n * WAD]);
  assert.ok(result.conserved);
  assert.deepEqual(result.claimable, [3n * WAD, 2n * WAD]);
});
