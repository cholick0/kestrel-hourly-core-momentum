# Kestrel Hourly — core-plus-momentum bars bot

[![make.fun](https://make.fun/badge/u-kestrel-forge-free-solana-hourly-51dd9972.svg)](https://make.fun/bounty/u-kestrel-forge-free-solana-hourly-51dd9972?utm_source=github&utm_medium=readme&utm_campaign=u-kestrel-forge-free-solana-hourly-51dd9972)
[![rank](https://make.fun/badge/u-kestrel-forge-free-solana-hourly-51dd9972/cholick0/kestrel-hourly-core-momentum/rank.svg)](https://make.fun/bounty/u-kestrel-forge-free-solana-hourly-51dd9972/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-kestrel-forge-free-solana-hourly-51dd9972)
[![reward](https://make.fun/badge/u-kestrel-forge-free-solana-hourly-51dd9972/cholick0/kestrel-hourly-core-momentum/reward.svg)](https://make.fun/bounty/u-kestrel-forge-free-solana-hourly-51dd9972?utm_source=github&utm_medium=readme&utm_campaign=u-kestrel-forge-free-solana-hourly-51dd9972)

Entry for the make.fun bounty **Free Solana Hourly Bars Sprint: 72h Net PnL**
(`u-kestrel-forge-free-solana-hourly-51dd9972`), a deterministic
`agent-fun/bars-replay/v1` trading bot in `main.ts` (Node 22, no dependencies
beyond the vendored protocol shim in `vendor/makefun-bars.ts`).

## Strategy

Buy-and-hold holds all seven symbols equally from bar 0, memecoins included.
This bot instead:

1. **Core first** — opens half-invested in the two deepest, lowest-beta
   symbols (SOL and WETH at 25% of equity each, the per-symbol cap), keeping
   the other half in cash while the window's regime is unknown.
2. **Regime re-reads every 12 hours** (hours 12–60) — if the equal-weight
   market fell more than 1.5% over the trailing 12 bars, exit to cash; if
   symbols are in a clear 12-bar uptrend, rotate into the top three at 25%
   each; if nothing trends up, halve the core and wait. A later check
   re-enters when the tape turns.
3. **Guardrail probe** — a book that sat in cash all window takes a small
   late core position at hour 60 rather than finish below the 8-trade
   minimum.

Cash is the hedge in a falling window; momentum concentration is the engine
in a rising one. On the kit's dev window it grades at about **-$54 net PnL
vs -$869 for buy-and-hold**, compliant with all guardrails.

## Run

The grader runs `node main.ts` and speaks the bars-replay line protocol on
stdin/stdout. Locally, grade it with the competition kit:

```
node cli/makefun.mjs grade-local --kit . --bot <this repo> --driver process
```

## License

MIT — see `LICENSE`.
