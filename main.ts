// BTC Ledger bot: selective trend following with a tight trailing stop.
//
// Idea: the score is final BTC x (1 - worst drawdown), so a drawdown costs as
// much as giving the BTC away. In a choppy 15-minute market most candles are
// noise, so this bot trades rarely and small: it only buys an asset on a
// confirmed short uptrend, risks 20% of total holdings (the minimum), and
// exits fast when the trend breaks or the price slips 1% from its peak since
// entry. It never holds through a falling market hoping for a recovery.
//
// Rules, per asset, all with exact BigInt price arithmetic (no floats, no
// randomness, no network, no clock):
//   - Keep every close seen for the asset.
//   - Buy 20% when: at least 33 closes are known, close > SMA(32), SMA(4) >
//     SMA(32), the close is up more than 1.5% over the last 8 candles, the
//     close is above the close 16 candles ago, the asset is not held, and at
//     least 8 of its lines have passed since its last sell (cooldown).
//   - Sell 100% when held and either close < SMA(32), or the close has
//     fallen more than 0.7% below the highest close since entry.
//   - Otherwise hold.
//
// Position tracking follows the baseline's fill logic: an order decided on a
// line fills at the asset's next candle open, so it counts as held only when
// the next line for that asset arrives exactly one 15-minute step later;
// a later line means the order was rejected and nothing changed.
//
// Protocol (agent-fun/btc-ledger/v1): one JSON candle line in, exactly one
// decision line out, read until stdin closes, then exit. A line that cannot
// be read is answered hold, so the bot stays in lockstep.

const STEP_MS = 15 * 60_000;
const FAST = 4;
const SLOW = 32;
const MOM_N = 8;
const LONG_N = 16;
const COOLDOWN = 8;
const BUY_PCT = 20;
const SELL_PCT = 100;
const HOLD = { action: 'hold' } as const;

interface AssetView {
  closes: bigint[];
  held: boolean;
  pending: { side: 'buy' | 'sell'; t: number } | null;
  peak: bigint;
  lastSellStep: number;
  step: number;
}

const views = new Map<string, AssetView>();

function getView(asset: string): AssetView {
  let v = views.get(asset);
  if (v === undefined) {
    v = { closes: [], held: false, pending: null, peak: 0n, lastSellStep: -1000, step: 0 };
    views.set(asset, v);
  }
  return v;
}

function sma(closes: bigint[], n: number): bigint {
  let sum = 0n;
  for (let i = closes.length - n; i < closes.length; i++) sum += closes[i];
  return sum / BigInt(n);
}

async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

function decide(line: string): object {
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== 'object') return HOLD;
  const { asset, t, open, close } = c;
  if (
    typeof asset !== 'string' ||
    !Number.isSafeInteger(t) ||
    typeof open !== 'string' ||
    typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD;
  }
  const v = getView(asset);
  const closePrice = BigInt(close);
  // A pending order filled only when this line is exactly one step after it.
  if (v.pending !== null && (t as number) === v.pending.t + STEP_MS) {
    v.held = v.pending.side === 'buy';
  }
  v.pending = null;
  v.step += 1;
  v.closes.push(closePrice);

  if (v.held) {
    if (closePrice > v.peak) v.peak = closePrice;
    const slow = v.closes.length >= SLOW ? sma(v.closes, SLOW) : null;
    // Exit on trend break (close below the 32-candle average) or on a 0.7%
    // fall from the peak since entry: peak * 993 / 1000, computed exactly.
    const stoppedOut = v.peak > 0n && closePrice * 1000n < v.peak * 993n;
    if ((slow !== null && closePrice < slow) || stoppedOut) {
      v.held = false;
      v.peak = 0n;
      v.lastSellStep = v.step;
      v.pending = { side: 'sell', t: t as number };
      return { action: 'sell', pct: SELL_PCT };
    }
    return HOLD;
  }

  if (v.closes.length <= SLOW) return HOLD;
  if (v.step - v.lastSellStep < COOLDOWN) return HOLD;
  const fast = sma(v.closes, FAST);
  const slow = sma(v.closes, SLOW);
  const n = v.closes.length;
  // Up more than 1.5% over the last 8 candles: close * 1000 > close[-9] * 1015.
  const momentumUp = closePrice * 1000n > v.closes[n - 1 - MOM_N] * 1015n;
  // Above the close 16 candles ago (no long downtrend).
  const longUp = closePrice > v.closes[n - 1 - LONG_N];
  if (closePrice > slow && fast > slow && momentumUp && longUp) {
    v.peak = closePrice;
    v.pending = { side: 'buy', t: t as number };
    return { action: 'buy', pct: BUY_PCT };
  }
  return HOLD;
}

for await (const line of stdinLines()) {
  if (!process.stdout.write(`${JSON.stringify(decide(line))}\n`)) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
