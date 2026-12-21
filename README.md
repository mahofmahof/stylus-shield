# StylusShield

**Arbitrum Stylus (Rust/WASM) + Solidity Hybrid MEV-Shielded Batch Intent Clearing Engine**

Built for the **Arbitrum Open House São Paulo: Online Buildathon**.

StylusShield eliminates sandwich attacks and within-batch price stepping by sealing trader intents in a commit–reveal Solidity escrow vault and delegating $O(N \log N)$ uniform-price batch clearing and 256-bit pro-rata allocation math to an Arbitrum Stylus Rust/WASM engine, backed by machine-checked Lean 4 formal proofs.

---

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
│    totalCleared + totalRefunded │  ~12x–18x lower compute gas vs pure EVM  │
│      == totalEscrowed           │  on O(N log N) sorting + 256-bit math    │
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
| `stylus/` | Pure-Rust, zero-dependency, `no_std`-friendly Arbitrum Stylus batch clearing engine (`clear_batch`, `verify_commitment`, `compute_settlement`, Keccak-256, 256-bit fixed-point math) | `cargo test` (**14 passed**) + `wasm32v1-none` release build |
| `contracts/` | Solidity 0.8.24 commit–reveal escrow vault, `IStylusClearingEngine` bridge & adapter, on-chain conservation invariant & fallback clearing | `forge test -vv` (**30 passed**, including 3 fuzz tests × 256 runs) |
| `formal/` | Pure Lean 4 formal specification and proofs (no Mathlib, zero `sorry`, standard axioms only) | `lean formal/StylusShieldProof.lean` (**8 theorems verified**) |
| `app/` | Interactive Vite + React MEV-shielded batch clearing simulator, Stylus vs EVM gas benchmark, and verification inspector (`base: '/stylus-shield/'`) | `npm run build` + `npm test` (**6 passed**) |
| `.github/workflows/` | Continuous Integration (`ci.yml`) and GitHub Pages deployment (`pages.yml`) | Automated on push to `main` |

---

## Why Arbitrum Stylus?

Uniform-price batch auctions require sorting revealed limit prices ($O(N \log N)$), sweeping cumulative buy demand and sell supply curves, and computing 256-bit pro-rata fills for oversubscribed sides. Executing this loop in pure EVM bytecode incurs high stack/memory overhead, whereas compiling the clearing core to WASM via **Arbitrum Stylus** (priced in ArbOS Ink at 10,000 ink per gas) reduces compute gas by roughly **12×–18×** for batches of 16–256 intents while remaining 100% ABI-interoperable with the Solidity escrow vault.

---

## Verification & Quickstart

### 1. Arbitrum Stylus Rust Engine
```bash
cd stylus
cargo test
```
Verified test coverage (14 tests):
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
npm install
npm test
npm run build
```

---

## Roadmap for Arbitrum One

1. **Arbitrum Sepolia Stylus Activation:** Deploy the compiled Rust WASM clearing engine via `cargo stylus deploy` and wire `StylusShieldVault.setStylusEngine(...)` through `StylusClearingEngineAdapter`.
2. **Multi-Asset ERC-20 & USDG Settlement:** Extend the native-ETH escrow accounting to arbitrary ERC-20 pairs (e.g., WETH/USDG, ARB/USDG) with Permit2 single-transaction commits.
3. **Timeboost & Encrypted Mempool Integration:** Pair commit–reveal batches with Arbitrum Timeboost express-lane auctions and threshold-encrypted intent relays for zero-reveal-latency UX.
4. **Formal Extraction Audit:** Bridge the Lean 4 conservation proofs directly to bytecode-level equivalence checks for the Arbitrum One mainnet launch.
