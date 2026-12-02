// Stocks race 24h: core buy-and-hold + dip-buy sleeves, long only.
//
// Written fresh from RULES.txt and the dev window's own price action. What the
// dev window showed, measured with the kit's local grader:
// - All four xStocks drift up over 24h (NVDAX +0.15%, QQQX +0.51%, SPYX +0.22%,
//   TSLAX +1.33%), so a plain buy-and-hold nets +$1.96 on the dev window.
// - But every 1-minute active baseline loses $31-65: 1-minute EMA crosses are
//   noise, and a ~42 bps round trip (10 fee + 5 slippage + impact each way)
//   bleeds any strategy that trades them. Only NVDAX swings wide enough to
//   trade (up to 531 bps over 4h); QQQX/SPYX barely move 50-100 bps an hour.
// - So: a core that holds the drift, plus a small number of dip-buy sleeves
//   on the names that actually swing, sized so each round trip must clear the
//   42 bps cost with room to spare.
//
// Design:
// - Core: at batch 60, buy each of the four symbols at 20% of equity (80%
//   invested, 20% cash kept for sleeves). Core is never sold; the harness
//   flattens everything at the last close.
// - Sleeve, one per symbol, opened when the close dips 1.8% below its
//   240-bar high (a real wash-out) or 0.8% below its 120-bar mean (a softer
//   dip). Size 5% of equity on a 240-bar-high dip, 2.5% on a mean dip.
// - Top-up: while a big-dip sleeve is open, a further dip to 2.0% below the
//   240-bar high adds another 5% slice, up to 3 adds. The sleeve's cost
//   basis is the position's cost minus the core's cost (both from the
//   harness-reported account), so no fill bookkeeping of our own.
// - Sleeve exit (whole sleeve qty): take-profit +1.5% over its cost, a
//   trailing stop 1.0% below the peak close since entry, or recovery to
//   within 1.0% of the 240-bar high. 2-bar cooldown after an exit.
// - Deterministic: float64 closes (IEEE, same bars give same orders), no
//   clock, no env, no Math.random. max_slippage_bps 100 (1%) caps gap fills.

import { BPS, runBars, type BarsState, type BuyInput, type OrderInput, type SellInput } from './vendor/makefun-bars.ts';

const CORE_SEQ = 60;
const CORE_PCT_BPS = 2000; // 20% of equity per symbol
const BIG_DIP_BPS = 180; // 1.8% below the 240-bar high
const TOPUP_DIP_BPS = 200; // 2.0% below the 240-bar high
const SMA_DIP_BPS = 80; // 0.8% below the 120-bar mean
const BIG_PCT_BPS = 500; // 5% of equity per big-dip buy
const SMALL_PCT_BPS = 250; // 2.5% of equity per mean-dip buy
const MAX_ADDS = 3;
const HI_LEN = 240;
const SMA_LEN = 120;
const TP_BPS = 150; // +1.5% over sleeve cost
const TRAIL_BPS = 100; // 1.0% trailing stop below peak since entry
const REC_BPS = 100; // recovery to within 1.0% of the 240-bar high
const COOLDOWN_BARS = 2;
const MAX_SLIP_BPS = 100;

interface Sleeve {
  peak: number; // highest close since the sleeve opened
  adds: number; // top-up buys decided while open
  big: boolean; // opened on a 240-bar-high dip (eligible for top-ups)
}

const closes = new Map<string, number[]>();
const coreQty = new Map<string, bigint>();
const coreCost = new Map<string, bigint>();
const sleeves = new Map<string, Sleeve>();
const cooldownUntil = new Map<string, number>();

function sma(closesFor: number[], len: number): number | null {
  if (closesFor.length < len) return null;
  let sum = 0;
  for (let i = closesFor.length - len; i < closesFor.length; i++) sum += closesFor[i];
  return sum / len;
}

function hiOf(closesFor: number[], len: number): number {
  let hi = -Infinity;
  const start = Math.max(0, closesFor.length - len);
  for (let i = start; i < closesFor.length; i++) if (closesFor[i] > hi) hi = closesFor[i];
  return hi;
}

await runBars({
  onBatch(state: BarsState, batch) {
    for (const bar of batch.bars) {
      const arr = closes.get(bar.symbol) ?? [];
      arr.push(Number(bar.c));
      closes.set(bar.symbol, arr);
    }
    if (state.warmingUp) return [];
    if (batch.seq < CORE_SEQ) return [];

    const { caps, fees } = state.hello;
    const orders: OrderInput[] = [];

    // Core: one 20% slice per symbol, on the first tradable batch with history.
    if (batch.seq === CORE_SEQ) {
      for (const { symbol } of state.hello.symbols) {
        const slice = (state.equity * BigInt(CORE_PCT_BPS)) / BPS;
        if (slice >= BigInt(fees.min_notional_quote_units)) {
          orders.push({ side: 'buy', symbol, notional_quote_units: slice, max_slippage_bps: MAX_SLIP_BPS } satisfies BuyInput);
        }
      }
      return orders;
    }

    // Record the core quantities/costs once the core buys have filled.
    if (batch.seq === CORE_SEQ + 2) {
      for (const [symbol, p] of state.positions) {
        coreQty.set(symbol, p.qty);
        coreCost.set(symbol, p.cost);
      }
    }

    let cash = state.cash;
    for (const { symbol } of state.hello.symbols) {
      const arr = closes.get(symbol);
      if (arr === undefined || arr.length === 0) continue;
      const now = arr[arr.length - 1];
      const held = state.positions.get(symbol);
      const core = coreQty.get(symbol) ?? 0n;
      const sleeveQty = held !== undefined ? held.qty - core : 0n;
      const st = sleeves.get(symbol);
      const hi = hiOf(arr, HI_LEN);
      const mean120 = sma(arr, SMA_LEN);

      if (sleeveQty > 0n && st !== undefined) {
        if (now > st.peak) st.peak = now;
        const sleeveCost = (held?.cost ?? 0n) - (coreCost.get(symbol) ?? 0n);
        const value = state.value(symbol, sleeveQty);
        const tp = sleeveCost > 0n && value * 10000n >= sleeveCost * BigInt(10000 + TP_BPS);
        const trail = now < st.peak * (1 - TRAIL_BPS / 10000);
        const rec = now >= hi * (1 - REC_BPS / 10000);
        if (tp || trail || rec) {
          orders.push({ side: 'sell', symbol, qty: sleeveQty, max_slippage_bps: MAX_SLIP_BPS } satisfies SellInput);
          sleeves.delete(symbol);
          cooldownUntil.set(symbol, batch.seq + COOLDOWN_BARS);
        } else if (st.big && batch.seq >= (cooldownUntil.get(symbol) ?? -1) && st.adds < MAX_ADDS) {
          if (now <= hi * (1 - TOPUP_DIP_BPS / 10000)) {
            const slice = (state.equity * BigInt(BIG_PCT_BPS)) / BPS;
            if (slice >= BigInt(fees.min_notional_quote_units) && cash >= slice) {
              orders.push({ side: 'buy', symbol, notional_quote_units: slice, max_slippage_bps: MAX_SLIP_BPS } satisfies BuyInput);
              st.adds++;
              cash -= slice;
            }
          }
        }
      } else if (batch.seq >= (cooldownUntil.get(symbol) ?? -1)) {
        const dipHi = now <= hi * (1 - BIG_DIP_BPS / 10000);
        const dipMean = mean120 !== null && now <= mean120 * (1 - SMA_DIP_BPS / 10000);
        if (dipHi || dipMean) {
          const pct = dipHi ? BIG_PCT_BPS : SMALL_PCT_BPS;
          const slice = (state.equity * BigInt(pct)) / BPS;
          if (slice >= BigInt(fees.min_notional_quote_units) && cash >= slice) {
            // Weight cap: never take the position past 50% of equity.
            const room = state.weightRoom(symbol);
            if (slice <= room) {
              orders.push({ side: 'buy', symbol, notional_quote_units: slice, max_slippage_bps: MAX_SLIP_BPS } satisfies BuyInput);
              sleeves.set(symbol, { peak: now, adds: 0, big: dipHi });
              cash -= slice;
            }
          }
        }
      }
    }
    return orders.slice(0, caps.max_orders_per_bar);
  },
});
