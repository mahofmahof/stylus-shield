export const WAD = 10n ** 18n;
export const MAX_UINT128 = (1n << 128n) - 1n;
export const MAX_STYLUS_ORDERS = 256;
const MAX_UINT64 = (1n << 64n) - 1n;

type Hex = `0x${string}`;

/** Raw integer quantity and WAD limit, as in the Stylus ABI. */
export interface IntentOrder {
  readonly isBuy: boolean;
  readonly amount: bigint;
  readonly limitPrice: bigint;
}

export interface CommitmentIntent extends IntentOrder {
  readonly trader: Hex;
  readonly batchId: bigint;
  readonly salt: Hex;
}

export interface ConservationTotals {
  readonly totalEscrowed: bigint;
  readonly totalCleared: bigint;
  readonly totalRefunded: bigint;
}

export interface OrderSettlement {
  readonly filled: bigint;
  readonly refunded: bigint;
}

export interface BatchClearingResult extends ConservationTotals {
  readonly clearingPrice: bigint;
  /** Volume on one side; totalCleared counts both sides. */
  readonly matchedVolume: bigint;
  readonly settlements: readonly OrderSettlement[];
}

function isUint(value: unknown, max: bigint): value is bigint {
  return typeof value === 'bigint' && value >= 0n && value <= max;
}

function isHex(value: unknown, bytes: number): value is Hex {
  return typeof value === 'string' && value.length === 2 + bytes * 2 && /^0x[0-9a-f]+$/i.test(value) && value.startsWith('0x');
}

/** ABI shape check, not a vault admission check (the vault rejects zero deposits). */
export function isIntentOrder(value: unknown): value is IntentOrder {
  if (typeof value !== 'object' || value === null) return false;
  const { isBuy, amount, limitPrice } = value as Partial<IntentOrder>;
  return typeof isBuy === 'boolean' && isUint(amount, MAX_UINT128) && isUint(limitPrice, MAX_UINT128);
}

export function isCommitmentIntent(value: unknown): value is CommitmentIntent {
  if (!isIntentOrder(value)) return false;
  const { trader, batchId, salt } = value as Partial<CommitmentIntent>;
  return isHex(trader, 20) && isUint(batchId, MAX_UINT64) && isHex(salt, 32);
}

/** Canonical Solidity abi.encode preimage. Hash with Ethereum Keccak-256 separately. */
export function formatCommitmentPayload(intent: CommitmentIntent): Hex {
  if (!isCommitmentIntent(intent)) throw new TypeError('Invalid commitment intent');
  const word = (value: bigint) => value.toString(16).padStart(64, '0');
  const { trader, batchId, isBuy, amount, limitPrice, salt } = intent;
  return `0x${trader.slice(2).toLowerCase().padStart(64, '0')}${word(batchId)}${word(isBuy ? 1n : 0n)}${word(amount)}${word(limitPrice)}${salt.slice(2).toLowerCase()}`;
}

/** Check ABI-width totals and cleared + refunded == escrowed. */
export function checkConservation({ totalEscrowed, totalCleared, totalRefunded }: ConservationTotals): boolean {
  return [totalEscrowed, totalCleared, totalRefunded].every((n) => isUint(n, MAX_UINT128))
    && totalCleared + totalRefunded === totalEscrowed;
}

/** Mirrors Rust clear_batch, with the Stylus dispatcher’s 256-order cap. */
export function simulateBatchClearing(orders: readonly IntentOrder[]): BatchClearingResult {
  if (!Array.isArray(orders)) throw new TypeError('Expected an array of intent orders');
  if (orders.length > MAX_STYLUS_ORDERS) throw new RangeError('Stylus supports at most 256 orders');
  let totalEscrowed = 0n, demand = 0n, supply = 0n;
  const sorted: IntentOrder[] = [];
  for (const order of orders) {
    if (!isIntentOrder(order)) throw new TypeError('Invalid intent order');
    totalEscrowed += order.amount;
    if (totalEscrowed > MAX_UINT128) throw new RangeError('Total escrow exceeds uint128');
    if (order.isBuy) demand += order.amount;
    if (order.amount !== 0n) sorted.push(order);
  }
  sorted.sort((a, b) => a.limitPrice < b.limitPrice ? -1 : a.limitPrice > b.limitPrice ? 1 : 0);
  let clearingPrice = 0n, matchedVolume = 0n, bestDemand = 0n, bestSupply = 0n;
  for (let i = 0; i < sorted.length;) {
    const price = sorted[i].limitPrice;
    let buysAtPrice = 0n;
    do {
      const order = sorted[i++];
      if (order.isBuy) buysAtPrice += order.amount;
      else supply += order.amount;
    } while (i < sorted.length && sorted[i].limitPrice === price);
    const volume = demand < supply ? demand : supply;
    if (volume > matchedVolume) {
      [clearingPrice, matchedVolume, bestDemand, bestSupply] = [price, volume, demand, supply];
    }
    demand -= buysAtPrice;
  }

  const fills = orders.map(() => 0n);
  if (matchedVolume !== 0n) {
    let baseLongTotal = 0n;
    const remainders: { index: number; remainder: bigint }[] = [];
    orders.forEach(({ isBuy, amount, limitPrice }, index) => {
      if (amount === 0n || (isBuy ? limitPrice < clearingPrice : limitPrice > clearingPrice)) return;
      const sideTotal = isBuy ? bestDemand : bestSupply;
      if (sideTotal === matchedVolume) {
        fills[index] = amount;
      } else {
        const product = amount * matchedVolume;
        fills[index] = product / sideTotal;
        baseLongTotal += fills[index];
        const remainder = product % sideTotal;
        if (remainder !== 0n) remainders.push({ index, remainder });
      }
    });
    if (bestDemand !== bestSupply) {
      remainders.sort((a, b) => a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1);
      let leftover = matchedVolume - baseLongTotal;
      for (const { index } of remainders) {
        if (leftover === 0n) break;
        fills[index]++;
        leftover--;
      }
    }
  }
  const totalCleared = 2n * matchedVolume;
  return {
    clearingPrice, matchedVolume, totalEscrowed, totalCleared, totalRefunded: totalEscrowed - totalCleared,
    settlements: orders.map(({ amount }, i) => ({ filled: fills[i], refunded: amount - fills[i] })),
  };
}

/** Illustrative compute-only model, not measured gas or an estimate of transaction fees. */
export function estimateComputeGas(orderCount: number): { stylus: number; evm: number; ratio: number; ink: number } {
  if (!Number.isInteger(orderCount) || orderCount < 0 || orderCount > MAX_STYLUS_ORDERS) {
    throw new RangeError('Expected an integer order count from 0 to 256');
  }
  const sorting = orderCount === 0 ? 0 : orderCount * Math.log2(orderCount);
  const stylus = Math.round(450 + 13 * sorting + 110 * orderCount);
  const evm = Math.round(3100 + 330 * sorting + 1280 * orderCount);
  return { stylus, evm, ratio: evm / stylus, ink: stylus * 10_000 };
}
