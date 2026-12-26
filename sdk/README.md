# @stylusshield/sdk

MIT-licensed TypeScript utilities for StylusShield with zero runtime dependencies. Node 22+; ESM with bundled TypeScript declarations. This repo builds the package locally and does not assume it is published to npm.

```sh
cd sdk
npm ci
npm run build
node --test
npm pack
```

Install the resulting `stylusshield-sdk-0.1.0.tgz` in a consuming project to use the package import below.

```ts
import { WAD, simulateBatchClearing, checkConservation, estimateComputeGas } from '@stylusshield/sdk';

const orders = [
  { isBuy: true, amount: 3n * WAD, limitPrice: 105n * WAD },
  { isBuy: false, amount: 2n * WAD, limitPrice: 100n * WAD },
];
const batch = simulateBatchClearing(orders);
console.log(batch.clearingPrice / WAD); // 100n
console.log(batch.matchedVolume / WAD);  // 2n, counted once (one side)
console.log(checkConservation(batch));  // true: 4 cleared + 1 refunded = 5 escrowed
console.log(estimateComputeGas(orders.length)); // illustrative compute only
```

- **`isIntentOrder(value)`** validates ABI shape: boolean `isBuy`, bigint `amount` and bigint `limitPrice` in `uint128` range. Amounts are raw quantity units and limits use WAD precision (10¹⁸). Zero size and zero price are supported by the Rust engine; the Solidity vault rejects zero deposits.
- **`isCommitmentIntent(value)`** additionally checks a 20-byte trader address, a bigint `uint64` batch ID and a 32-byte salt (both byte strings are `0x`-prefixed hex).
- **`formatCommitmentPayload(intent)`** returns canonical 192-byte hex for `abi.encode(address,uint64,bool,uint128,uint128,bytes32)`, in the order `trader, batchId, isBuy, amount, limitPrice, salt`. It returns the **preimage**, not a digest. Use Ethereum Keccak-256 in your client or the vault's `commitmentFor`; SHA-256, NIST SHA3-256 and packed ABI encoding are incompatible. Generate a fresh high-entropy salt for each intent, keep it private until reveal, and scope submissions to the intended chain and vault (neither is encoded in the preimage).
- **`simulateBatchClearing(orders)`** mirrors Rust: maximum volume, lowest nonzero-size order limit on ties, then largest-remainder pro-rata allocation with input-order ties. Provide orders in commit order to model the vault. Rows preserve input order. `matchedVolume === 0n` means no cross; a real match can clear at zero. It rejects malformed orders, more than 256 rows (the Stylus ABI limit; the vault has its own 64-order cap), and escrow sums above `uint128`. It models revealed orders only, not unrevealed refunds or the browser lab’s second asset.
- **`checkConservation(totals)`** checks nonnegative `uint128` totals and `totalCleared + totalRefunded === totalEscrowed`. Cleared volume counts both sides. Totals alone do not prove matching correctness or safe claims.
- **`estimateComputeGas(orderCount)`** uses the frontend’s illustrative sorting and pro-rata model (integer counts 0–256). Returns modeled `stylus` and `evm` compute gas, `ratio` (`evm / stylus`), and `ink` assuming 10,000 ink/gas. It does not measure contract execution or include transaction overhead, storage, calldata or L1 fees.
