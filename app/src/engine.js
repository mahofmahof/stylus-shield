export const SCALE = 1_000_000n;

export const scenarios = [
  { name: 'Balanced Batch', short: 'Balanced Batch', stress: 45, rows: [
    ['Atlas', 'Buy', '4.5', '3450'], ['Nova', 'Buy', '3.25', '3435'], ['Cypher', 'Buy', '2', '3420'],
    ['Orion', 'Sell', '3.5', '3390'], ['Vega', 'Sell', '4.25', '3410'], ['Echo', 'Sell', '2', '3420'],
  ] },
  { name: 'Oversubscribed Buy Side (Pro-Rata)', short: 'Buy Side Pro-Rata', stress: 85, rows: [
    ['Atlas', 'Buy', '8', '3440'], ['Nova', 'Buy', '6', '3440'], ['Cypher', 'Buy', '4', '3440'],
    ['Orion', 'Sell', '2', '3395'], ['Vega', 'Sell', '3', '3410'], ['Echo', 'Sell', '2', '3420'],
  ] },
  { name: 'High-Volatility MEV Attack Shielded', short: 'MEV Stress Test', stress: 240, rows: [
    ['Atlas', 'Buy', '12.5', '3560'], ['Nova', 'Buy', '8', '3500'], ['Cypher', 'Buy', '4', '3425'],
    ['Orion', 'Sell', '8', '3340'], ['Vega', 'Sell', '10', '3400'], ['Echo', 'Sell', '6.5', '3425'],
  ] },
];

export function fixed(input) {
  const text = String(input).trim();
  if (!/^\d{1,7}(\.\d{1,6})?$/.test(text)) throw new Error('Use a positive number with up to 7 whole and 6 decimal digits.');
  const [whole, fraction = ''] = text.split('.');
  const units = BigInt(whole) * SCALE + BigInt(fraction.padEnd(6, '0'));
  if (units === 0n) throw new Error('Amount and limit price must be greater than zero.');
  return units;
}

export function display(units, minimum = 0) {
  const whole = (units / SCALE).toLocaleString('en-US');
  const fraction = (units % SCALE).toString().padStart(6, '0').replace(/0+$/, '').padEnd(minimum, '0');
  return fraction ? `${whole}.${fraction}` : whole;
}

const sum = (items, get) => items.reduce((a, item) => a + get(item), 0n);
const min = (a, b) => a < b ? a : b;
const ceil = (n, d) => (n + d - 1n) / d;
const desc = (a, b) => a === b ? 0 : a > b ? -1 : 1;
const hex = (bytes) => Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

async function hashIntent(order) {
  const payload = JSON.stringify(['StylusShield demo v1', order.alias, order.side, order.amount.toString(), order.price.toString(), order.salt]);
  return `0x${hex(new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(payload))))}`;
}

export async function makeIntent([alias, side, amount, price], id) {
  if (!globalThis.crypto?.subtle) throw new Error('Commitments require HTTPS or localhost.');
  if (!alias.trim() || alias.trim().length > 24 || !['Buy', 'Sell'].includes(side)) throw new Error('Enter a valid trader alias and side.');
  const order = { id, alias: alias.trim(), side, amount: fixed(amount), price: fixed(price), salt: `0x${hex(globalThis.crypto.getRandomValues(new Uint8Array(32)))}` };
  return { ...order, hash: await hashIntent(order) };
}

export async function verifyIntents(orders) {
  return (await Promise.all(orders.map(async (order) => order.hash === await hashIntent(order)))).every(Boolean);
}

// Assign residual micro-units to the largest remainders, then use arrival order for ties.
function apportion(items, divisor, numerator, total) {
  const shares = items.map((order) => {
    const raw = numerator(order);
    return { order, share: raw / divisor, remainder: raw % divisor };
  });
  let left = total - sum(shares, (part) => part.share);
  shares.sort((a, b) => desc(a.remainder, b.remainder) || a.order.id - b.order.id);
  for (const part of shares) {
    if (left === 0n || part.remainder === 0n) break;
    part.share += 1n;
    left -= 1n;
  }
  return new Map(shares.map(({ order, share }) => [order.id, share]));
}

export function clearBatch(orders) {
  const buys = orders.filter((o) => o.side === 'Buy');
  const sells = orders.filter((o) => o.side === 'Sell');
  const sorted = [...orders].sort((a, b) => desc(b.price, a.price));
  let demand = sum(buys, (o) => o.amount), supply = 0n;
  let best = { price: 0n, volume: 0n, demand: 0n, supply: 0n };
  // Match the Rust engine's price discovery: maximum volume, lowest limit on ties.
  for (let i = 0; i < sorted.length;) {
    const price = sorted[i].price;
    let buysAtPrice = 0n;
    while (i < sorted.length && sorted[i].price === price) {
      const order = sorted[i++];
      if (order.side === 'Buy') buysAtPrice += order.amount;
      else supply += order.amount;
    }
    const volume = min(demand, supply);
    if (volume > best.volume) best = { price, volume, demand, supply };
    demand -= buysAtPrice;
  }
  const { price, volume } = best;
  const buyFills = volume ? apportion(buys.filter((o) => o.price >= price), best.demand, (o) => o.amount * volume, volume) : new Map();
  const sellFills = volume ? apportion(sells.filter((o) => o.price <= price), best.supply, (o) => o.amount * volume, volume) : new Map();
  // The demo additionally models a separate USDG quote ledger with 6 decimal places.
  const quote = volume * price / SCALE;
  const buyerDebits = apportion(buys, SCALE, (o) => (buyFills.get(o.id) ?? 0n) * price, quote);
  const sellerCredits = apportion(sells, SCALE, (o) => (sellFills.get(o.id) ?? 0n) * price, quote);
  const rows = orders.map((o) => {
    const buy = o.side === 'Buy';
    const filled = (buy ? buyFills : sellFills).get(o.id) ?? 0n;
    const paid = (buy ? buyerDebits : sellerCredits).get(o.id) ?? 0n;
    const escrow = buy ? ceil(o.amount * o.price, SCALE) : o.amount;
    return { ...o, filled, paid, escrow, refund: escrow - (buy ? paid : filled) };
  });
  const totals = Object.fromEntries(['ETH', 'USDG'].map((asset) => {
    const isETH = asset === 'ETH';
    const funded = rows.filter((o) => o.side === (isETH ? 'Sell' : 'Buy'));
    const recipients = rows.filter((o) => o.side === (isETH ? 'Buy' : 'Sell'));
    return [asset, {
      escrowed: sum(funded, (o) => o.escrow), refunded: sum(funded, (o) => o.refund),
      cleared: sum(recipients, (o) => isETH ? o.filled : o.paid),
    }];
  }));
  const conserved = Object.values(totals).every(({ escrowed, cleared, refunded }) => cleared + refunded === escrowed)
    && rows.every((o) => o.refund >= 0n && o.filled <= o.amount);
  return { price, volume, quote, rows, totals, conserved };
}

export function benchmark(n) {
  const sorting = n * Math.log2(n);
  const stylus = Math.round(450 + 13 * sorting + 110 * n);
  const evm = Math.round(3100 + 330 * sorting + 1280 * n);
  return { stylus, evm, ratio: evm / stylus, ink: stylus * 10_000 };
}
