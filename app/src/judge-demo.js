import { WAD, checkConservation, simulateBatchClearing } from '../../sdk/src/index.ts';

export const DEMO_DURATION = 15_000;
export const STEP_STARTS = [0, 4_000, 7_500, 11_000];

// Constant-product AMM, no fees, deliberately chosen reserves with exact outputs.
function swap(baseReserve, quoteReserve, quoteIn) {
  return baseReserve * quoteIn / (quoteReserve + quoteIn);
}

export function sandwichExample() {
  const base = 150n, quote = 10_000n, victimIn = 2_500n, attackerIn = 2_500n;
  const expected = swap(base, quote, victimIn);
  const frontRunOut = swap(base, quote, attackerIn);
  const received = swap(base - frontRunOut, quote + attackerIn, victimIn);
  return { victimIn, expected, received, loss: expected - received };
}

// Native-ETH accounting, not the separate ETH/USDG quote ledger in the lab.
export const demoIntents = [
  { isBuy: true, amount: 3n * WAD, limitPrice: 105n * WAD },
  { isBuy: false, amount: 2n * WAD, limitPrice: 100n * WAD },
];

export function settlementExample() {
  const clearing = simulateBatchClearing(demoIntents);
  return {
    ...clearing,
    conserved: checkConservation(clearing),
    // The current ETH-only vault records payout == filled, not a token swap.
    claimable: clearing.settlements.map(({ filled, refunded }) => filled + refunded),
  };
}
