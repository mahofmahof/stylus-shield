# StylusShield

[![Live Demo](https://img.shields.io/badge/Live_Demo-Run_the_15s_walkthrough-1686cf)](https://mahofmahof.github.io/stylus-shield/)

**Seal trades first. Clear the batch at one shared price.** StylusShield combines a Solidity commit–reveal escrow vault with a Rust/WASM matching engine for Arbitrum Stylus. It is designed to reduce order-information leakage and prevent price stepping within a batch.

Built for the **Arbitrum Open House São Paulo: Online Buildathon**.

## Judge Guide (60 seconds)

1. **0–15s:** Open the [live demo](https://mahofmahof.github.io/stylus-shield/) and click **Run 15s Judge Demo**. See a modeled public swap receive **20 ETH instead of 30 ETH**, then follow salted commitments, uniform clearing, and the vault's **4 ETH cleared + 1 ETH refunded = 5 ETH escrowed** check. Click **Simulate buyer claim** to finish.
2. **15–40s:** In the **Batch Clearing Simulator**, try **Buy Side Pro-Rata** → **Seal Batch** → **Reveal & Run Clearing**. Check the per-order fills and both asset ledgers. This browser-only lab adds a quote asset; the vault itself is ETH-only.
3. **40–60s:** Open **Architecture & Verification** for the proof inventory, then adjust the **Gas & Compute Benchmark** slider. Gas figures are a model, not measured network results. No wallet or transactions are required.

## Architecture

```
┌────────────────────────────────────────────────────────────────────────────┐
│                           Arbitrum One / Sepolia                           │
├─────────────────────────────────┬──────────────────────────────────────────┤
│  Solidity Escrow & Bridge Vault │  Arbitrum Stylus Rust Clearing Engine    │
│  contracts/src/                 │  stylus/src/lib.rs (WASM / no_std core)  │
│  ├─ StylusShieldVault.sol       │  ├─ Pure-Rust Ethereum Keccak-256        │
│  └─ IStylusClearingEngine.sol   │  ├─ 256-bit overflow-free mul_div_down   │
│                                 │  ├─ Uniform clearing price discovery     │
│  • Commit-reveal phase machine  │  ├─ Deterministic pro-rata allocation    │
│  • Native ETH escrow + refunds  │  └─ Solidity ABI-compatible entrypoints  │
│  • On-chain conservation guard  │                                          │
│    totalCleared + totalRefunded │  O(N log N) sorting and full-width       │
│      == totalEscrowed           │  integer pro-rata arithmetic             │
│  • Automatic Solidity fallback  │                                          │
├─────────────────────────────────┴──────────────────────────────────────────┤
│  Lean 4 Formal Verification — formal/StylusShieldProof.lean (0 sorry)      │
│  Proves conservation, pro-rata bounds, demand/supply monotonicity,         │
│  zero double-claim, and cancel-after-expiry safety using standard axioms.  │
└────────────────────────────────────────────────────────────────────────────┘
```

### Repository Layout

| Directory | Purpose | Verification |
|---|---|---|
| `stylus/` | Pure-Rust, zero-dependency, `no_std`-friendly Arbitrum Stylus batch clearing engine (`clear_batch`, `verify_commitment`, `compute_settlement`, Keccak-256, 256-bit fixed-point math) | `cargo test` (**18 tests**) + `wasm32v1-none` release build |
| `contracts/` | Solidity 0.8.24 commit–reveal escrow vault, `IStylusClearingEngine` bridge & adapter, on-chain conservation invariant & fallback clearing | `forge test -vv` (30 tests, including 3 fuzz tests × 256 runs) |
| `formal/` | Pure Lean 4 formal specification and proofs (no Mathlib, zero `sorry`, standard axioms only) | `lean formal/StylusShieldProof.lean` (**8 theorems verified**) |
| `app/` | Interactive Vite + React MEV-shielded batch clearing simulator, Stylus vs EVM gas benchmark, and verification inspector (`base: '/stylus-shield/'`) | `npm run build` + `npm test` (**8 tests**) |
| `sdk/` | `@stylusshield/sdk`: zero-runtime-dependency TypeScript utilities for Rust-compatible simulation and commitment formatting | `npm test` (**8 tests**, including build) |
| `.github/workflows/` | Continuous Integration (`ci.yml`) and GitHub Pages deployment (`pages.yml`) | Automated on push to `main` |

---

## Why Arbitrum Stylus?

The Rust engine sorts revealed limit prices and sweeps cumulative buy demand and sell supply in $O(N \log N)$, then applies exact pro-rata arithmetic with 256-bit intermediate products. Orders, prices, and aggregate escrow are `uint128` in the ABI. Stylus lets this code target WASM while the Solidity vault handles custody and calls the engine through an ABI adapter. The gas chart and SDK estimator are illustrative compute models; they do not measure end-to-end vault execution or include storage and L1 fees.

## SDK Quickstart

Build and pack locally with `cd sdk && npm ci && npm test && npm pack`, then install the resulting tarball in your consuming project. The example assumes a local install, not publication to npm. See [SDK documentation](sdk/README.md) for validation, commitment payloads, and the gas model.

```ts
import { WAD, simulateBatchClearing, checkConservation } from '@stylusshield/sdk';

const result = simulateBatchClearing([
  { isBuy: true, amount: 3n * WAD, limitPrice: 105n * WAD },
  { isBuy: false, amount: 2n * WAD, limitPrice: 100n * WAD },
]);
console.log(result.clearingPrice / WAD); // 100n
console.log(checkConservation(result)); // true: 4 cleared + 1 refunded = 5 escrowed
```

## Security Model, Assumptions & Limitations

- **Commit–reveal:** A fresh high-entropy salt conceals the side and limit before reveal. Trader addresses, deposit amounts and timing are public. The preimage binds trader and batch, but not chain ID or vault address. Reveal is public; censorship, sequencer ordering, selective non-reveal, cross-batch MEV and manipulation elsewhere are outside the protection claim. Uniform pricing prevents price stepping **within** a settled batch, not all sandwich or MEV strategies.
- **Escrow and trust:** The current vault is ETH-only and caps batches at 64 orders (the standalone Stylus ABI allows 256). Price determines matches, not an exchange rate for a second asset. Settling checks aggregate and per-order accounting; a claim withdraws fill plus refund once. Unrevealed or expired intents have cancellation paths. The owner creates batches and configures the engine; vault response checks do not independently prove an engine chose the optimal price and allocation. Risk remains from misconfiguration, unavailable settlement and unexpected gas costs.
- **What is verified:** Lean 4 proves stated properties of a natural-number model (conservation, bounded pro-rata allocation, monotone curves, claim replay and expiry); it does not prove equivalence to Rust, Solidity or deployed bytecode. Foundry tests the vault, mock engine and adapter, with fuzz cases for conservation, the lifecycle and pro-rata bounds. Rust tests exercise matching, overflow, ABI and conservation against fixtures and a brute-force oracle; producing a WASM build is not proof of an activated Arbitrum deployment.
- **Before production:** Deploy and activate on Arbitrum Sepolia and verify the adapter, fallback and claim flow end to end. Measure gas and failure behavior under live Arbitrum conditions, and require independent contract/engine audit and mainnet deployment verification before handling real funds. Neither the Pages demo nor these local checks establish an audited mainnet deployment.

## Verification & Quickstart

### 1. Arbitrum Stylus Rust Engine
```bash
cd stylus
cargo test
```
Test coverage (18 tests):
- Standard Ethereum Keccak-256 vectors (`""`, `"abc"`, rate boundaries)
- Solidity-compatible commitment hashing & field binding
- Uniform clearing price discovery & exact crossing
- Deterministic pro-rata partial fills (largest-remainder + input-order tie-breaking)
- Full-width 256-bit `mul_div_down` / `mul_div_up` overflow safety
- Conservation invariant across 50 pseudo-random batches vs brute-force oracle
- Canonical ABI encoding/decoding round-trip and malformed input rejection

### 2. Solidity Vault & Foundry Fuzz Suite
```bash
cd contracts
forge test -vv
```
Verified test coverage (30 tests across 5 suites):
- Commit–reveal phase boundaries, duplicate commitment rejection, zero-deposit rejection
- Stylus bridge delegation (`MockStylusClearingEngine`), adapter verification, and automatic fallback when the Stylus engine is unset, reverts, or returns empty data
- Strict rejection of forged/mismatched engine totals, duplicate rows, or redistributed payouts
- Zero double-claim and reentrancy protection on `claimSettlement`
- Cancel-after-expiry refunds for unrevealed and expired intents
- Fuzz suites (256 runs each): `testFuzz_Conservation`, `testFuzz_CommitRevealSettleClaim`, `testFuzz_ProRataBounds`

### 3. Lean 4 Formal Proofs
```bash
lean formal/StylusShieldProof.lean
```
Verified theorems (**0 `sorry`**, standard axioms `[propext, Quot.sound]` only):
1. `StylusShield.batch_conservation` — `cleared + refunded = escrowed`
2. `StylusShield.pro_rata_bounded` — `floor(amount * available / total_demand) <= amount`
3. `StylusShield.pro_rata_sum_conservation` — total pro-rata allocations never exceed available liquidity
4. `StylusShield.uniform_price_demand_antitone` — higher clearing price never increases eligible buy demand
5. `StylusShield.uniform_price_supply_monotone` — higher clearing price never decreases eligible sell supply
6. `StylusShield.zero_double_claim` — claiming once prevents any second payout
7. `StylusShield.claim_replay` — replay attempts after claim yield zero transfer
8. `StylusShield.cancel_after_expiry_safe` — expired intent cancellation refunds exact escrow and preserves vault conservation

### 4. Interactive Frontend
```bash
cd app
npm ci
npm test
npm run build
```

---

## Roadmap for Arbitrum One

1. **Arbitrum Sepolia Stylus Activation:** Deploy the compiled Rust WASM clearing engine via `cargo stylus deploy` and wire `StylusShieldVault.setStylusEngine(...)` through `StylusClearingEngineAdapter`.
2. **Multi-Asset ERC-20 & USDG Settlement:** Extend the native-ETH escrow accounting to arbitrary ERC-20 pairs (e.g., WETH/USDG, ARB/USDG) with Permit2 single-transaction commits.
3. **Timeboost & Encrypted Mempool Integration:** Pair commit–reveal batches with Arbitrum Timeboost express-lane auctions and threshold-encrypted intent relays to explore reveal latency and ordering risks.
4. **Formal Extraction Audit:** Bridge the Lean 4 conservation proofs directly to bytecode-level equivalence checks for the Arbitrum One mainnet launch.

---

## Live Robinhood Chain Testnet (Chain ID `46630`) Deployment

| Step | Details | Explorer |
|---|---|---|
| **Contract** | `StylusShieldVault` | [`0x75894cf9Ea7dd1e511B392664623E06a921B3F9d`](https://explorer.testnet.chain.robinhood.com/address/0x75894cf9Ea7dd1e511B392664623E06a921B3F9d) |
| **Deploy TX** | Solidity `0.8.24` (`--optimize-runs 200`) | [`0x0aa2fae0...1b25c59`](https://explorer.testnet.chain.robinhood.com/tx/0x0aa2fae0839c0a55e4df2717a32916f8d49d092bb60d38e8915e0244d1b25c59) |
| **`createBatch` TX** | Batch `#1` (7d commit / 1d reveal), block `169371367` | [`0x2967e640...1ee7986`](https://explorer.testnet.chain.robinhood.com/tx/0x2967e640080fbf5bff3fc852791a3933b9a68a41c4cf39e39c46ab33b1ee7986) |
| **`commitIntent` TX** | `0.0005 ETH` sealed intent, block `169371385` | [`0xfbcc2122...5574f3`](https://explorer.testnet.chain.robinhood.com/tx/0xfbcc212290aa95b898e0205e70153ed1750fc4bc8416ad9656d73c30ff5574f3) |

Full deployment metadata lives in [`deployments/robinhood-testnet-46630.json`](deployments/robinhood-testnet-46630.json).
