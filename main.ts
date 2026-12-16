// Kestrel Hourly: core-plus-momentum bot for the 72h Solana hourly bars sprint.
//
// Idea: buy-and-hold holds all seven symbols equally from bar 0, memecoins
// included, through whatever the next three days bring. This bot instead
//   1. opens with a half-invested core in the two deepest, lowest-beta
//      symbols (SOL and WETH, 25% of equity each, the per-symbol cap),
//      keeping the other half in cash while the window's regime is unknown;
//   2. every 12 hours re-reads the tape: if the equal-weight market fell
//      more than 1.5% over the trailing 12 bars it exits to cash; if some
//      symbols are in a clear 12-bar uptrend it rotates into the top three
//      of them at 25% each (75% invested, momentum-concentrated); if
//      nothing is trending up it halves the core and waits. A later check
//      re-enters when the tape turns, so an exit is a pause, not a verdict.
// Cash is the hedge in a falling window, concentration is the engine in a
// rising one, and 12-hour re-reads keep round-trip fees (10 bps + 5 bps
// slippage a side) from eating the edge. The guardrails also require at
// least 8 trades: a book that sat in cash all window takes a small late
// core position at hour 60 (dip-buying the final stretch) rather than
// finish non-compliant. Orders decided on bar k fill at
// bar k+1's open; a sell's proceeds never fund a same-reply buy, so buys
// toward a new target are sent on the batch after its sells. Everything is
// a deterministic function of the bars: no clock, no randomness, no I/O
// beyond the bars-replay protocol on stdin/stdout.

import { BPS, runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const CORE = ['SOL', 'WETH'];
const TARGET_BPS = 2500n; // 25% of equity per symbol: the caps.max_weight_bps ceiling
const LOOKBACK = 12; // trailing bars read at each regime check
const CHECK_EVERY = 12; // re-read the tape every 12 hours (hours 12, 24, 36, 48, 60)
const LAST_CHECK = 60; // the sprint is 72 bars: after hour 60 the book is held to the flatten
const MIN_TRADES = 8; // guardrail: fewer filled trades than this is non-compliant
const EXIT_DROP = -0.015; // equal-weight 12-bar return that sends the bot to cash
const TOP_N = 3; // momentum picks held after a check
const MAX_SLIPPAGE_BPS = 10_000; // fills matter more than guarding a gap the market already made

/** Latest close per symbol for every batch so far (null before its first bar), by seq. */
const history = new Map<string, (number | null)[]>();
/** Target weights (bps of equity) whose buys are queued for the next batch, after sells. */
let pendingBuys: Map<string, bigint> | null = null;
let opened = false;
let filledTrades = 0;

function recordCloses(state: BarsState): void {
  for (const { symbol } of state.hello.symbols) {
    const closes = history.get(symbol) ?? [];
    const close = state.close(symbol);
    const scale = state.symbols.get(symbol)!.price_scale;
    closes.push(close === null ? null : Number(close) / 10 ** scale);
    history.set(symbol, closes);
  }
}

/** Trailing LOOKBACK-bar return ending at the current batch, or null without both ends. */
function trailingReturn(symbol: string): number | null {
  const closes = history.get(symbol)!;
  const now = closes[closes.length - 1];
  const then = closes[closes.length - 1 - LOOKBACK];
  if (now === null || now === undefined || then === null || then === undefined || then <= 0) return null;
  return now / then - 1;
}

/** Orders moving the book toward `target` (symbol -> bps of equity): sells now, buys queued. */
function moveToward(state: BarsState, target: Map<string, bigint>): OrderInput[] {
  const orders: OrderInput[] = [];
  const equity = state.equity;
  for (const [symbol, position] of state.positions) {
    const want = ((target.get(symbol) ?? 0n) * equity) / BPS;
    const have = state.value(symbol, position.qty);
    if (have > want) {
      // Sell the excess fraction of the position (all of it when want is 0).
      const qty = want === 0n ? position.qty : (position.qty * (have - want)) / have;
      if (qty > 0n) orders.push({ side: 'sell', symbol, qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
    }
  }
  pendingBuys = target;
  if (orders.length === 0) return buysToward(state, target);
  return orders;
}

/** Buy orders lifting each target symbol to its weight, capped by cash and the weight cap. */
function buysToward(state: BarsState, target: Map<string, bigint>): OrderInput[] {
  pendingBuys = null;
  const { caps, fees } = state.hello;
  const minNotional = BigInt(fees.min_notional_quote_units);
  const capValue = (BigInt(caps.max_weight_bps) * state.equity) / BPS;
  const wanted: { symbol: string; amount: bigint }[] = [];
  for (const [symbol, bps] of target) {
    if (state.close(symbol) === null) continue;
    const position = state.positions.get(symbol);
    const have = position === undefined ? 0n : state.value(symbol, position.qty);
    let amount = (bps * state.equity) / BPS - have;
    if (amount > capValue - have) amount = capValue - have;
    if (amount >= minNotional) wanted.push({ symbol, amount });
  }
  const total = wanted.reduce((sum, w) => sum + w.amount, 0n);
  if (total === 0n) return [];
  // Scale down proportionally when the sells have not landed yet or cash is short.
  return wanted
    .map((w) => ({
      side: 'buy' as const,
      symbol: w.symbol,
      notional_quote_units: total > state.cash ? (w.amount * state.cash) / total : w.amount,
      max_slippage_bps: MAX_SLIPPAGE_BPS,
    }))
    .filter((o) => o.notional_quote_units >= minNotional)
    .slice(0, caps.max_orders_per_bar);
}

function regimeCheck(state: BarsState): OrderInput[] {
  const returns = new Map<string, number>();
  for (const { symbol } of state.hello.symbols) {
    const r = trailingReturn(symbol);
    if (r !== null) returns.set(symbol, r);
  }
  if (returns.size === 0) return [];
  const market = [...returns.values()].reduce((a, b) => a + b, 0) / returns.size;

  if (market < EXIT_DROP) return moveToward(state, new Map()); // falling window: sit in cash

  const picks = [...returns.entries()]
    .filter(([, r]) => r > 0)
    .sort((a, b) => b[1] - a[1])
    .slice(0, TOP_N)
    .map(([symbol]) => symbol);
  if (picks.length > 0) {
    return moveToward(state, new Map(picks.map((s) => [s, TARGET_BPS])));
  }
  // Nothing trending up but no rout either: halve the core, keep some skin in the game.
  const core = CORE.filter((s) => state.close(s) !== null);
  return moveToward(state, new Map(core.map((s) => [s, TARGET_BPS / 2n])));
}

/** Late-window probe for a book short of the trade guardrail: add 10% in two symbols. */
function lateProbe(state: BarsState): OrderInput[] {
  const target = new Map<string, bigint>();
  for (const [symbol, position] of state.positions) {
    target.set(symbol, (state.value(symbol, position.qty) * BPS) / state.equity);
  }
  const candidates = ['SOL', 'WETH', 'JITOSOL', 'WIF'].filter(
    (s) => state.close(s) !== null && (target.get(s) ?? 0n) <= TARGET_BPS - 1000n,
  );
  for (const symbol of candidates.slice(0, 2)) {
    target.set(symbol, (target.get(symbol) ?? 0n) + 1000n);
  }
  return moveToward(state, target);
}

await runBars({
  onBatch(state, batch) {
    filledTrades += batch.fills.filter((f) => f.status === 'filled').length;
    recordCloses(state);
    if (state.warmingUp) return []; // warm-up bars only build history; orders would be refused
    const hour = state.seq - state.warmupBars; // hours into the scored window
    if (pendingBuys !== null) return buysToward(state, pendingBuys);
    if (!opened) {
      opened = true;
      // With a long warm-up the tape is already readable: go straight to the regime read.
      if (state.warmupBars >= LOOKBACK) return regimeCheck(state);
      const core = CORE.filter((s) => state.close(s) !== null);
      return moveToward(state, new Map(core.map((s) => [s, TARGET_BPS])));
    }
    if (hour === 60 && filledTrades < MIN_TRADES) return lateProbe(state);
    if (hour === 66 && filledTrades < MIN_TRADES) return lateProbe(state);
    if (hour >= CHECK_EVERY && hour <= LAST_CHECK && hour % CHECK_EVERY === 0) return regimeCheck(state);
    return [];
  },
});
