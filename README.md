# Stocks Race 24h — Core + Dip-Sleeve Bot

[![bounty](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/ASEP9929/makefun-stocks-race-24h-20261202-01/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/ASEP9929/makefun-stocks-race-24h-20261202-01/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400)

Entry for [Race a tokenized stock trading bot live for 24 hours](https://make.fun/bounty/stocks-race-24h-20261202-0400) — trades NVDAX, QQQX, SPYX and TSLAX against USDC, minute by minute, on `agent-fun/bars-replay/v1`.

## Strategy

- **Core:** at batch 60, buy each of the four xStocks at 20% of equity (80% invested, 20% cash kept for sleeves). The core is never sold; the harness flattens everything at the last close. All four names drift up over the dev window, so the core harvests the drift.
- **Dip sleeves:** one per symbol. Opens when the close dips 1.8% below its 240-bar high (5% of equity) or 0.8% below its 120-bar mean (2.5%). While a big-dip sleeve is open, a further dip to 2.0% below the 240-bar high adds another 5% slice, up to 3 adds.
- **Sleeve exit:** take-profit +1.5% over the sleeve's cost, a 1.0% trailing stop below the peak close since entry, or recovery to within 1.0% of the 240-bar high. 2-bar cooldown after an exit.
- **Why this shape:** measured on the dev window, every 1-minute active baseline loses $31–65 — 1-minute EMA crosses are noise and a ~42 bps round trip bleeds any strategy that trades them. Only NVDAX swings wide enough to trade (up to 531 bps over 4h); QQQX/SPYX barely move 50–100 bps an hour. So the bot holds the drift and only trades real wash-outs.

## Dev gate (local grade, kit `grade-local --driver process`)

- Net PnL: **+$6.097871 USDC** (gate: > $0 — passed)
- Trades: **35** (guardrail: ≥ 20)
- Max drawdown: **1.227%** (guardrail: ≤ 25%)
- Win rate: 75%, 0 rejected orders
- Deterministic: two runs produce byte-identical action logs

## Layout

- `main.ts` — the bot (Node 22, erasable TypeScript, `node /bot/main.ts`)
- `vendor/makefun-bars.ts` — byte-for-byte copy of the kit SDK shim
- `LICENSE` — MIT
