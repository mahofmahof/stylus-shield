import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Activity, ArrowDownLeft, ArrowDownUp, ArrowRight, ArrowUpRight, BarChart3, BookOpen, Check, ChevronRight, CircuitBoard, Code2, Cpu, FlaskConical, Gauge, Layers3, LockKeyhole, Plus, RotateCcw, Scale as ScaleIcon, ShieldCheck, Terminal, UnlockKeyhole, Zap } from 'lucide-react';
import '@fontsource-variable/inter';
import '@fontsource-variable/jetbrains-mono';
import { benchmark, clearBatch, display, makeIntent, scenarios, verifyIntents } from './engine';
import JudgeDemo from './JudgeDemo.jsx';
import './style.css';

const nf = new Intl.NumberFormat('en-US');
const format = (n) => nf.format(n);
const trimHash = (hash) => `${hash.slice(0, 10)}…${hash.slice(-4)}`;
const phases = [ ['Commit Intents', 'Seal the batch', LockKeyhole], ['Reveal & Clear', 'Run uniform clearing', UnlockKeyhole], ['Inspect Settlement', 'Review fills & refunds', Check] ];
const theorems = ['batch_conservation', 'pro_rata_bounded', 'pro_rata_sum_conservation', 'uniform_price_demand_antitone', 'uniform_price_supply_monotone', 'zero_double_claim', 'cancel_after_expiry_safe'];
const nav = [['simulator', 'Simulator'], ['benchmark', 'Benchmark'], ['architecture', 'Architecture']];

function Brand() {
  return <a className="brand" href="#top"><img src={`${import.meta.env.BASE_URL}shield.svg`} alt="" width="34" height="34" /><span>Stylus<span>Shield</span></span></a>;
}

function ShieldArt() {
  return <svg className="shield-art" viewBox="0 0 500 300" aria-hidden="true">
    <defs>
      <radialGradient id="wash"><stop stopColor="#1e91df" stopOpacity=".24"/><stop offset="1" stopColor="#1463a0" stopOpacity="0"/></radialGradient>
      <linearGradient id="stroke" x2=".85" y2="1" gradientUnits="objectBoundingBox"><stop stopColor="#83d5ff"/><stop offset=".5" stopColor="#29a7ff"/><stop offset="1" stopColor="#205170"/></linearGradient>
      <linearGradient id="glass" x2=".7" y2="1" gradientUnits="objectBoundingBox"><stop stopColor="#164b75" stopOpacity=".62"/><stop offset="1" stopColor="#0a192a" stopOpacity=".75"/></linearGradient>
      <pattern id="grid" width="24" height="24" patternUnits="userSpaceOnUse"><path d="M24 0H0V24" fill="none" stroke="#55b5f4" strokeOpacity=".23"/></pattern>
      <radialGradient id="fade"><stop offset=".1" stopColor="white"/><stop offset="1" stopColor="black"/></radialGradient>
      <mask id="grid-fade"><ellipse cx="289" cy="147" rx="245" ry="152" fill="url(#fade)"/></mask>
      <filter id="glow" x="-60%" y="-60%" width="220%" height="220%"><feGaussianBlur stdDeviation="5" result="light"/><feMerge><feMergeNode in="light"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
    </defs>
    <ellipse cx="286" cy="150" rx="224" ry="141" fill="url(#wash)"/>
    <rect width="500" height="300" fill="url(#grid)" mask="url(#grid-fade)"/>
    <g fill="none" stroke="#438fc8" strokeWidth="1"><circle cx="289" cy="150" r="117" opacity=".22"/><circle cx="289" cy="150" r="99" strokeDasharray="3 6" opacity=".34"/><path opacity=".38" d="M289 25v34m0 182v35M155 150h42m182 0h40m-214-67h-28l-26 26H99m273-4h34l19-19h32M216 209h-38l-27 27h-32m242-34h25l24 24h39"/></g>
    <g fill="#43b5ff"><circle cx="99" cy="109" r="2.5"/><circle cx="457" cy="86" r="2.5"/><circle cx="119" cy="236" r="2"/><circle cx="449" cy="226" r="2.5"/><circle cx="289" cy="33" r="2"/><circle cx="289" cy="267" r="2"/></g>
    <g fill="none" stroke="#285676" opacity=".52"><path d="M115 63h20m-10-10v20m278 170h20m-10-10v20m-11-187h12m-6-6v12m-264 98h12m-6-6v12"/></g>
    <path d="m289 60 73 29v51c0 44-27 75-73 98-46-23-73-54-73-98V89z" fill="url(#glass)" stroke="url(#stroke)" strokeWidth="2" filter="url(#glow)"/>
    <path d="m289 72 62 25v43c0 38-23 66-62 87-39-21-62-49-62-87V97z" fill="none" stroke="#58baff" strokeOpacity=".28"/>
    <path d="m295 105-35 48h25l-6 34 37-48h-25z" fill="#39acff" stroke="#88d5ff" strokeWidth="1.1" strokeLinejoin="round" filter="url(#glow)"/>
  </svg>;
}

function SectionHeader({ number, icon: Icon, name, text, badge }) {
  return <div className="section-header"><div className="section-icon"><Icon size={20}/></div><div><div className="eyebrow section-index">{number} <span>/</span> {badge}</div><h2>{name}</h2><p>{text}</p></div></div>;
}

function Simulator() {
  const [preset, setPreset] = useState(0), [orders, setOrders] = useState([]), [phase, setPhase] = useState(0), [result, setResult] = useState(null);
  const [side, setSide] = useState('Buy'), [busy, setBusy] = useState(true), [error, setError] = useState('');
  const [selectedOrder, setSelectedOrder] = useState(null);
  const nextId = useRef(1), formRef = useRef(null);
  async function load(index) {
    setBusy(true); setError(''); setOrders([]); setPhase(0); setResult(null); setSelectedOrder(null); setPreset(index); setSide('Buy'); formRef.current?.reset();
    try {
      const seeded = await Promise.all(scenarios[index].rows.map((row, i) => makeIntent(row, i + 1)));
      nextId.current = seeded.length + 1;
      setOrders(seeded);
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  }
  useEffect(() => { load(0); }, []);
  async function add(event) {
    event.preventDefault();
    const form = event.currentTarget, data = new FormData(form);
    setError(''); setBusy(true);
    try {
      const order = await makeIntent([data.get('alias'), side, data.get('amount'), data.get('price')], nextId.current);
      nextId.current++;
      setOrders((current) => [...current, order]);
      form.reset();
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  }
  async function advance() {
    if (!phase) { setPhase(1); setSelectedOrder(null); return; }
    setBusy(true); setError('');
    try {
      if (!await verifyIntents(orders)) throw new Error('Commitment verification failed. Reset this batch to retry.');
      setResult(clearBatch(orders)); setPhase(2);
    } catch (err) { setError(err.message); } finally { setBusy(false); }
  }
  const [buyCount, sellCount] = [orders.filter((o) => o.side === 'Buy').length, orders.filter((o) => o.side === 'Sell').length];
  return <section id="simulator" className="section">
    <SectionHeader number="01" icon={ArrowDownUp} name="Batch Clearing Simulator" text="Seal, reveal, and settle an ETH/USDG batch at one uniform price." badge="INTERACTIVE LAB"/>
    <div className="presets"><span className="eyebrow"><Layers3 size={15}/> SCENARIOS</span><div className="preset-buttons">{scenarios.map(({ name, short }, i) => <button key={name} disabled={busy} title={name} aria-pressed={preset === i} onClick={() => load(i)}>{i === 0 ? <Layers3 size={14}/> : i === 1 ? <BarChart3 size={14}/> : <Zap size={14}/>} {short}</button>)}</div><button className="reset" type="button" onClick={() => load(preset)} disabled={busy}><RotateCcw size={14}/> Reset batch</button></div>
    <ol className="stepper" aria-label="Batch phases">{phases.map(([name, subtitle, Icon], i) => <li key={name} className={phase === i ? 'current' : phase > i ? 'done' : ''} aria-current={phase === i ? 'step' : undefined}><span className="step-icon">{phase > i ? <Check size={17}/> : <Icon size={17}/>}</span><div><span className="step-title"><small>0{i + 1}</small> {name}</span><span className="step-desc">{subtitle}</span></div>{i < 2 && <ChevronRight className="step-arrow" size={17}/>}</li>)}</ol>
    {error && <p className="error" role="alert">{error}</p>}
    {phase < 2 ? <div className="sim-grid">
      <article className="card book">
        <div className="card-header"><div><h3><BookOpen size={17}/> {phase === 1 ? 'Sealed Commitments' : 'Intent Order Book'}</h3><p>{phase === 1 ? 'Only commitment hashes are shown until reveal.' : 'Local preview of intents queued for this batch.'}</p></div><span className="tag mono">ETH / USDG</span></div>
        <div className="scroll"><table><thead><tr><th scope="col">{phase ? 'Order' : 'Trader'}</th><th scope="col">Side</th><th scope="col">Amount (ETH)</th><th scope="col">Limit (USDG)</th><th scope="col">Commitment</th></tr></thead><tbody>
          {orders.map((o) => <tr key={o.id}><td>{phase ? `Intent ${String(o.id).padStart(2, '0')}` : <span className="trader"><span className="avatar" aria-hidden="true">{o.alias[0].toUpperCase()}</span><span>{o.alias}</span></span>}</td><td>{phase ? '—' : <span className={`side ${o.side.toLowerCase()}`}>{o.side === 'Buy' ? <ArrowUpRight size={12}/> : <ArrowDownLeft size={12}/>} {o.side}</span>}</td><td className="mono">{phase ? '—' : display(o.amount, 2)}</td><td className="mono">{phase ? '—' : `$${display(o.price, 2)}`}</td><td className="mono">{phase ? <span className="hash" title={o.hash}>{trimHash(o.hash)}</span> : <button className="hash hash-button" title="Inspect full commitment and salt" onClick={() => setSelectedOrder(selectedOrder?.id === o.id ? null : o)} aria-expanded={selectedOrder?.id === o.id}>{trimHash(o.hash)}</button>}</td></tr>)}
          {!orders.length && <tr><td colSpan="5">{busy ? 'Generating commitments…' : 'No intents queued.'}</td></tr>}
        </tbody></table></div>
        {selectedOrder && <div className="hash-details"><strong>{selectedOrder.alias} · Local commitment details</strong><div><span>Hash</span><code>{selectedOrder.hash}</code></div><div><span>Salt</span><code>{selectedOrder.salt}</code></div></div>}
        <div className="card-footer"><span><i className="dot"/> <b>{orders.length}</b> {phase ? 'sealed intents' : 'intents queued'}{!phase && <span className="counts"> · {buyCount} buy / {sellCount} sell</span>}</span><button className="primary" disabled={busy || !orders.length} onClick={advance}>{phase ? <UnlockKeyhole size={15}/> : <LockKeyhole size={15}/>} {phase ? 'Reveal & Run Clearing' : 'Seal Batch'} <ArrowRight size={15}/></button></div>
      </article>
      <article className="card entry"><div className="card-header"><div><h3>{phase ? <LockKeyhole size={17}/> : <Plus size={18}/>} {phase ? 'Batch Locked' : 'Add Sealed Intent'}</h3><p>{phase ? 'Intents are fixed for this clearing round.' : 'Create a private order for this batch.'}</p></div></div>
        {phase ? <div className="sealed-note"><LockKeyhole size={30}/><h4>Ready to reveal</h4><p>The preview now shows hashes only. Reveal checks each order against its commitment before calculating a uniform price.</p></div> : <form ref={formRef} onSubmit={add}>
          <label>Trader alias<input name="alias" placeholder="e.g. Satoshi" required maxLength={24}/></label>
          <fieldset><legend>Side</legend><div className="side-picker"><button type="button" className={side === 'Buy' ? 'picked-buy' : ''} aria-pressed={side === 'Buy'} onClick={() => setSide('Buy')}><ArrowUpRight size={15}/> Buy</button><button type="button" className={side === 'Sell' ? 'picked-sell' : ''} aria-pressed={side === 'Sell'} onClick={() => setSide('Sell')}><ArrowDownLeft size={15}/> Sell</button></div></fieldset>
          <div className="field-row"><label>Amount <span>ETH</span><input name="amount" inputMode="decimal" placeholder="0.00" required /></label><label>Limit price <span>USDG</span><input name="price" inputMode="decimal" placeholder="3420.00" required /></label></div>
          <button type="submit" className="add" disabled={busy || orders.length >= 256}><Plus size={16}/> Add Intent</button>
          <p className="form-note"><LockKeyhole size={12}/> {orders.length >= 256 ? 'Maximum 256 intents per batch.' : 'Salt & commitment generated locally.'}</p>
        </form>}
      </article>
    </div> : <Settlement result={result} stress={scenarios[preset].stress}/>}
    <div className="sim-note"><ShieldCheck size={16}/><span><strong>Commit–reveal model.</strong> Hashes hide order terms before reveal, and a shared price prevents within-batch price stepping. This local demo uses browser commitments and a separate quote ledger. It does not submit transactions or guarantee protection from all MEV.</span></div>
  </section>;
}

function Settlement({ result, stress }) {
  const { price, volume, quote, rows, totals, conserved } = result;
  const impact = quote * BigInt(stress) / 10_000n;
  return <div aria-live="polite" className="settlement">
    <div className="metric-grid">
      <Metric title="Uniform clearing price" value={volume ? `$${display(price, 2)}` : 'No cross'} detail="USDG per ETH"/>
      <Metric title="Matched volume" value={`${display(volume, 2)} ETH`} detail={`${display(quote, 2)} USDG settled`}/>
      <Metric title="Escrow conservation" value={conserved ? 'Passed' : 'Failed'} detail="Checked separately for ETH and USDG" tone={conserved ? 'green' : ''}/>
      <Metric title="Modeled MEV savings" value={`$${display(impact, 2)}`} detail={`${stress} bps hypothetical AMM sandwich impact`}/>
    </div>
    <article className="card"><div className="card-header"><div><h3><ScaleIcon size={17}/> Per-order settlements</h3><p>The lowest limit that maximizes volume sets the price. All eligible orders on the oversubscribed side fill pro rata.</p></div><span className="tag green"><Check size={14}/> REVEALED</span></div>
      <div className="scroll"><table><thead><tr>{['Trader', 'Side', 'Fill / Order (ETH)', 'USDG paid / received', 'Escrowed', 'Refund'].map((label) => <th key={label} scope="col">{label}</th>)}</tr></thead><tbody>{rows.map((o) => {
        const asset = o.side === 'Buy' ? 'USDG' : 'ETH';
        return <tr key={o.id}><td>{o.alias}</td><td><span className={`side ${o.side.toLowerCase()}`}>{o.side}</span></td><td className="mono">{display(o.filled, 2)} / {display(o.amount, 2)}</td><td className="mono">{display(o.paid, 2)}</td><td className="mono">{display(o.escrow)} {asset}</td><td className="mono">{display(o.refund)} {asset}</td></tr>;
      })}</tbody></table></div>
      <div className="conservation"><code>totalCleared + totalRefunded === totalEscrowed</code>{Object.entries(totals).map(([asset, t]) => <div key={asset}><span>{asset}</span> <b>{display(t.cleared)} + {display(t.refunded)} = {display(t.escrowed)}</b></div>)}</div>
    </article>
  </div>;
}

function Metric({ title, value, detail, tone }) {
  return <div className="card metric"><span>{title}</span><strong className={tone}>{value}</strong><small>{detail}</small></div>;
}

function ComputeChart({ n }) {
  const x = (size) => 67 + (size - 8) / 248 * 620, y = (gas) => 242 - gas / 1_100_000 * 204;
  const sizes = [...Array.from({length: 31}, (_, i) => 8 + i * 8), 256];
  const line = (key) => sizes.map((size, i) => `${i ? 'L' : 'M'}${x(size)},${y(benchmark(size)[key])}`).join(' ');
  const now = benchmark(n);
  return <svg viewBox="0 0 718 284" className="chart" role="img" aria-label={`At ${n} intents: Stylus ${format(now.stylus)} gas and Solidity EVM ${format(now.evm)} gas`}>
    <defs><linearGradient id="chart-fill" x2="0" y2="1"><stop stopColor="#6590d4" stopOpacity=".17"/><stop offset="1" stopColor="#6590d4" stopOpacity="0"/></linearGradient></defs>
    {[0, 250000, 500000, 750000, 1000000].map((tick) => <g key={tick}><line x1="67" x2="687" y1={y(tick)} y2={y(tick)} stroke="#2a2b31" strokeDasharray={tick ? '4 5' : undefined}/><text x="55" y={y(tick) + 4} textAnchor="end">{tick === 1e6 ? '1M' : tick ? `${tick / 1000}k` : 0}</text></g>)}
    {[8, 64, 128, 192, 256].map((tick) => <text key={tick} x={x(tick)} y="266" textAnchor="middle">{tick}</text>)}
    <path d={`${line('evm')} L687,242 L67,242 Z`} fill="url(#chart-fill)"/>
    <path d={line('evm')} fill="none" stroke="#9b9bab" strokeWidth="2"/>
    <path d={line('stylus')} fill="none" stroke="#28a0f0" strokeWidth="2.5"/>
    <line x1={x(n)} x2={x(n)} y1="28" y2="242" stroke="#4b8fbf" strokeDasharray="5 4"/>
    <circle cx={x(n)} cy={y(now.evm)} r="5" fill="#a3a3b5" stroke="#131318" strokeWidth="2"/>
    <circle cx={x(n)} cy={y(now.stylus)} r="5" fill="#28a0f0" stroke="#131318" strokeWidth="2"/>
  </svg>;
}

function Benchmark() {
  const [n, setN] = useState(64);
  const { stylus, evm, ratio, ink } = benchmark(n);
  const gasPrice = 0.02, ethPrice = 3420;
  const cost = (gas) => `$${(gas * gasPrice * 1e-9 * ethPrice).toFixed(4)}`;
  return <section id="benchmark" className="section">
    <SectionHeader number="02" icon={Activity} name="Gas & Compute Benchmark" text="Compare estimated compute for Stylus Rust / WASM and Solidity / EVM." badge="PERFORMANCE MODEL"/>
    <div className="card slider-card"><div><label htmlFor="batch-size"><Gauge size={17}/> Batch size</label><p>O(N log N) sorting + 256-bit pro-rata clearing</p></div><div className="slider"><div><span>8</span><input id="batch-size" type="range" min="8" max="256" value={n} onChange={(e) => setN(Number(e.target.value))}/><span>256</span></div><output htmlFor="batch-size">{n} <span>intents</span></output></div></div>
    <div className="benchmark-grid">
      <article className="card"><div className="card-header"><div><h3><Activity size={17}/> Compute gas by batch size</h3><p>Execution gas only · excludes storage and L1 data fees</p></div><span className="tag">MODELED</span></div><div className="legend"><span><i/> Stylus (WASM)</span><span><i/> Solidity (EVM)</span></div><ComputeChart n={n}/></article>
      <article className="card compare"><div className="card-header"><div><h3><Zap size={17}/> Runtime comparison</h3><p>Estimated at {n} intents</p></div></div><div className="compare-body"><strong>{ratio.toFixed(1)}×</strong><p>less compute gas with Stylus</p><div className="bars" aria-hidden="true"><span style={{width: `${100 / ratio}%`}}/><span /></div><div className="scroll"><table><thead><tr><th scope="col">Metric</th><th scope="col">Stylus</th><th scope="col">EVM</th></tr></thead><tbody><tr><td>Compute gas</td><td>{format(stylus)}</td><td>{format(evm)}</td></tr><tr><td>ArbOS ink</td><td>{format(ink)}</td><td>—</td></tr><tr><td>Cost (USDG)</td><td>{cost(stylus)}</td><td>{cost(evm)}</td></tr></tbody></table></div></div></article>
    </div><p className="fine-print">Illustrative estimates, not measured results or live network fees. Cost assumes {gasPrice} gwei on Arbitrum One L2, {format(ethPrice)} USDG/ETH and 10,000 ink per gas.</p>
  </section>;
}

const layers = [
  { title: 'Stylus Rust Core', icon: Cpu, label: '01 / EXECUTION', file: 'stylus/src/lib.rs', detail: 'Sorts revealed limits, finds the uniform clearing price, and apportions fills using integer arithmetic.' },
  { title: 'Solidity Commit–Reveal Vault', icon: LockKeyhole, label: '02 / ESCROW', file: 'contracts/src/StylusShieldVault.sol', detail: 'Holds escrow, checks commitments at reveal, and tracks settlements, refunds, and expiry.' },
  { title: 'Lean 4 Theorem Suite', icon: Terminal, label: '03 / VERIFICATION', file: 'formal/StylusShieldProof.lean', detail: 'Proves conservation, bounded fills, monotone order curves, and claim and cancellation safety in a natural-number model.' },
];
const theoremDetails = ['Cleared and refunded escrow add up to the original escrow.', 'An order’s pro-rata fill never exceeds its requested amount.', 'Floor-rounded pro-rata allocations cannot exceed the available volume in total.', 'Eligible buy demand cannot increase when the clearing price rises.', 'Eligible sell supply cannot decrease when the clearing price rises.', 'An already claimed settlement cannot be claimed again.', 'Expired orders can be canceled without violating settlement safety.'];

function Architecture() {
  return <section id="architecture" className="section">
    <SectionHeader number="03" icon={CircuitBoard} name="Architecture & Verification" text="Explore the execution, escrow, and formal verification layers." badge="SYSTEM INSPECTOR"/>
    <div className="layer-grid">{layers.map(({title, icon: Icon, label, file, detail}) => <article key={file} className="card layer"><div className="layer-top"><div className="section-icon"><Icon size={18}/></div><span className="eyebrow">{label}</span></div><h3>{title}</h3><p>{detail}</p><code><Code2 size={15}/> {file}</code></article>)}</div>
    <article className="card theorem-list"><div className="card-header"><div><h3><BookOpen size={17}/> Theorem inventory</h3><p>Seven selected proofs about the Lean model, not a proof of the deployed contracts or browser simulator.</p></div><span className="tag">7 PROOFS</span></div><div className="theorems">{theorems.map((name, i) => <details key={name}><summary><span className="mono index">0{i + 1}</span><code>{name}</code><ChevronRight size={15}/></summary><p>{theoremDetails[i]}</p></details>)}</div></article>
  </section>;
}

function App() {
  const [demoRun, setDemoRun] = useState(0);
  const startDemo = () => setDemoRun((run) => run + 1);
  return <div id="top"><header className="topbar"><div className="wide nav-inner"><Brand/><nav aria-label="Main navigation">{nav.map(([id, name]) => <a key={id} href={`#${id}`}>{name}</a>)}</nav><div className="network"><i className="dot"/> Arbitrum One <span>· SIMULATED</span></div></div></header>
    <main className="wide">
      <section className="hero" aria-labelledby="hero-title"><ShieldArt/><div className="hero-content"><div className="hero-label eyebrow"><FlaskConical size={14}/> ARBITRUM STYLUS <span></span> INTERACTIVE LAB</div><h1 id="hero-title">Stylus<span>Shield</span></h1><p className="hero-copy">Protect trades from sandwiching: seal order terms, then clear the whole batch at one shared price on Arbitrum Stylus.</p><div className="hero-actions"><button type="button" className="primary" onClick={startDemo} aria-expanded={demoRun > 0}><Zap size={16}/> Run Interactive Walkthrough <ArrowRight size={16}/></button><a className="secondary" href="#simulator">Open Simulator <ArrowDownUp size={15}/></a></div></div><div className="hero-coordinate eyebrow" aria-hidden="true">FIG. 01 <span> / </span> INTENT SHIELD</div></section>
      {demoRun > 0 && <JudgeDemo key={demoRun} onReplay={startDemo}/>}
      <div className="status-grid" aria-label="Architecture and verification status">
        <Status icon={Cpu} title="Arbitrum Stylus" detail="Rust engine · native & WASM" verified/>
        <Status icon={FlaskConical} title="Foundry Fuzzing" detail="Vault tests · 256-run fuzz" verified/>
        <Status icon={Terminal} title="Lean 4 Formal Proofs" detail="8 theorems · 0 sorry" verified/>
        <Status icon={ShieldCheck} title="Uniform-Price" detail="MEV protection model" verified/>
      </div>
      <Simulator/><Benchmark/><Architecture/>
    </main>
    <footer><div className="wide footer-inner"><Brand/><span>Batch intent clearing lab · No wallet or transactions required.</span><a href="#top">Back to top ↑</a></div></footer>
  </div>;
}
function Status({ icon: Icon, title, detail, verified }) {
  return <div className={`status card${verified ? ' verified' : ''}`}><div className="status-icon"><Icon size={17}/></div><div><strong>{title}</strong><span>{detail}</span></div></div>;
}

createRoot(document.getElementById('root')).render(<App/>);
