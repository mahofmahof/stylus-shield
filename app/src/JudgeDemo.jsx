import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Check, Pause, RotateCcw } from 'lucide-react';
import { WAD } from '../../sdk/src/index.ts';
import { makeIntent, verifyIntents } from './engine.js';
import { DEMO_DURATION, STEP_STARTS, demoIntents, sandwichExample, settlementExample } from './judge-demo.js';

const titles = ['Public mempool sandwich', 'Seal and reveal', 'One clearing price', 'Check and claim'];
const units = (n) => (n / WAD).toString(); // All displayed values in this fixture are whole units.
const sandwich = sandwichExample();
const settlement = settlementExample();

export default function JudgeDemo({ onReplay }) {
  const [step, setStep] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [seal, setSeal] = useState(null);
  const [claimed, setClaimed] = useState(false);
  const heading = useRef(null);

  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    heading.current?.closest('section')?.scrollIntoView({ block: 'start', behavior: 'instant' });
  }, []);
  useEffect(() => {
    if (!playing) return;
    const timers = STEP_STARTS.slice(1).map((time, i) => setTimeout(() => setStep(i + 1), time));
    timers.push(setTimeout(() => setPlaying(false), DEMO_DURATION));
    return () => timers.forEach(clearTimeout);
  }, [playing]);
  useEffect(() => {
    let active = true;
    Promise.all(demoIntents.map((order, i) => makeIntent([
      i === 0 ? 'Buyer' : 'Seller', order.isBuy ? 'Buy' : 'Sell', units(order.amount), units(order.limitPrice),
    ], i + 1))).then(async (orders) => {
      const verified = await verifyIntents(orders);
      if (active) setSeal(verified ? orders[0].hash : '');
    }).catch(() => { if (active) setSeal(''); });
    return () => { active = false; };
  }, []);

  function show(index) { setPlaying(false); setStep(index); }
  return <section id="judge-demo" className="card judge-demo" aria-labelledby="judge-demo-title">
    <div className="judge-header"><h2 id="judge-demo-title" tabIndex={-1} ref={heading}>Interactive batch walkthrough</h2><span className="tag">BROWSER SIMULATION</span></div>
    <ol className="judge-steps" aria-label="Walkthrough steps">
      {titles.map((title, i) => <li key={title}><button type="button" onClick={() => show(i)} aria-current={step === i ? 'step' : undefined}>{i + 1}. {title}</button></li>)}
    </ol>
    <div className="judge-stage" aria-live="polite">
      <h3>{titles[step]}</h3>
      {step === 0 && <><div className="judge-result loss">−{sandwich.loss.toString()} ETH slippage loss</div>
        <p>Your public {sandwich.victimIn.toLocaleString('en-US')} USDG swap was quoted <strong>{sandwich.expected.toString()} ETH</strong> but receives <strong>{sandwich.received.toString()} ETH</strong>. The attacker buys just before you to move the price, then sells right after. This is a fee-free AMM example.</p></>}
      {step === 1 && <><div className="judge-result"><code>{seal === null ? 'Sealing…' : seal ? `${seal.slice(0, 14)}…${seal.slice(-4)}` : 'Salted commitment'}</code></div>
        <p>Commit a salted hash before exposing your side and limit. After commits close, reveal the terms and salt so the vault can check the hash. The ETH deposit is public. The browser uses SHA-256 for the preview; the vault uses Keccak-256.</p></>}
      {step === 2 && <><div className="judge-result">Price {units(settlement.clearingPrice)} · {units(settlement.matchedVolume)} ETH matched per side</div>
        <p>Arbitrum Stylus (Rust/WASM) picks the lowest limit that maximizes matched volume. All fills use that one price. Here the SDK models the engine; the ETH-only vault uses the price to match, not to convert assets.</p></>}
      {step === 3 && <><div className="judge-result">{units(settlement.totalCleared)} ETH cleared + {units(settlement.totalRefunded)} ETH refunded = {units(settlement.totalEscrowed)} ETH escrowed</div>
        <p>The vault enforces <code>totalCleared + totalRefunded == totalEscrowed</code> before recording a settled batch. Local check: <strong>{settlement.conserved ? 'passed' : 'failed'}</strong>.</p>
        <p>{claimed ? `Buyer claimed ${units(settlement.claimable[0])} ETH (fill + refund); seller can claim ${units(settlement.claimable[1])} ETH. The vault blocks repeat withdrawals.` : `Buyer can claim ${units(settlement.claimable[0])} ETH (fill + refund); seller can claim ${units(settlement.claimable[1])} ETH.`}</p></>}
    </div>
    <div className="judge-controls">
      <button type="button" className="secondary" onClick={onReplay}><RotateCcw size={15}/> Replay</button>
      {playing && <button type="button" className="secondary" onClick={() => setPlaying(false)}><Pause size={15}/> Pause</button>}
      {step < 3 && <button type="button" className="secondary" onClick={() => show(step + 1)}>Next <ArrowRight size={15}/></button>}
      {step === 3 && <button type="button" className="primary" aria-disabled={claimed || !settlement.conserved} onClick={() => {
        if (!claimed && settlement.conserved) { setPlaying(false); setClaimed(true); }
      }}><Check size={15}/> {claimed ? 'Buyer claimed' : 'Simulate buyer claim'}</button>}
      <a href="#simulator">Explore the full simulator <ArrowRight size={14}/></a>
    </div>
  </section>;
}
