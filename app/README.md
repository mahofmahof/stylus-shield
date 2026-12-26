# StylusShield web lab

From `app/` on Node 22:

```sh
npm ci
npm test
npm run dev
npm run build
npm run preview
```

Open `/stylus-shield/` on the Vite server. The static build is written to `dist/`. To deploy from the workflow, set the repository’s **Settings → Pages → Source** to **GitHub Actions**.

- The simulator runs in the browser and uses Web Crypto, which requires HTTPS or localhost. It does not send transactions or run the deployed WASM. Its SHA-256 commitments are for the browser demo, not the vault’s on-chain commitment format.
- The auction chooses the lowest submitted limit that maximizes volume. On the oversubscribed side, it splits volume across all eligible orders pro rata and assigns rounding residuals by largest remainder. The demo tracks ETH and USDG separately at six decimal places and checks conservation for both assets.
- Gas and USDG costs are modeled, not recorded measurements. The MEV comparison applies a scenario-specific hypothetical adverse-execution rate to the matched notional. It is not a live AMM quote.
- The seven displayed Lean theorems concern the formal model; they do not prove bytecode behavior or the browser implementation.

The hero’s **Run 15s Judge Demo** button plays four local stages automatically. Pause or choose any step to read it at your own pace, then simulate a buyer claim. The walkthrough imports the SDK’s Rust-compatible ETH-only clearing model; the full simulator below keeps its separate ETH/USDG ledger. The demo does not execute WASM or submit transactions.
