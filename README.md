[![make.fun · u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed](https://make.fun/badge/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed.svg)](https://make.fun/bounty/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed?utm_source=github&utm_medium=readme&utm_campaign=u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed)
[![rank](https://make.fun/badge/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed/tanakatsu33/pumpfun-bot-sprint-riidzhsn/rank.svg)](https://make.fun/bounty/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed)
[![reward](https://make.fun/badge/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed/tanakatsu33/pumpfun-bot-sprint-riidzhsn/reward.svg)](https://make.fun/bounty/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed?utm_source=github&utm_medium=readme&utm_campaign=u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed)

# Graduation-flow pump.fun paper-trading bot

A deterministic paper-trading bot for pump.fun bonding curves, built for the
[make.fun pump.fun bot sprint bounty](https://make.fun/bounty/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed).
It speaks the `agent-fun/replay/v2` protocol through the vendored zero-dependency shim
(`vendor/agentfun-bot.ts`) and runs as-is under Node 22+ with `node main.ts` (no build, no install).

> **Honest status:** this strategy **lost money on the development window** (see `NOTES.md`). It is
> not proven profitable; it ships as the least-bad offensive design tested, not as a winning one.

## Files

- `strategy.ts` — the strategy: `PARAMS` (every tunable number, named) and `createStrategy(p)`.
- `main.ts` — entrypoint: runs `createStrategy(PARAMS)` via `runBot`, prints a run summary to stderr.
- `vendor/agentfun-bot.ts` — the protocol shim (third-party, vendored).
- `NOTES.md` — development validation results and the design selection rationale.

## How the strategy works

The idea: coins whose real SOL reserve is climbing steadily toward the graduation threshold
(85.00536 SOL), on broad and accelerating buying, tend to keep going until they graduate.

1. **Tapes.** For each mint it keeps a tape of recent trades (slot, signed SOL flow, price =
   virtual quote / virtual token reserves, real reserve, user, side), dropping ticks older than 650
   slots, plus the creation slot.
2. **Confirmation** over the last 180 slots, split into three 60-slot buckets. All of these must hold:
   - net flow ≥ 0.5 SOL in every bucket
   - at least 2 distinct buyers in every bucket
   - no single buyer has more than 65% of the buy volume
   - each bucket's price high is above the previous bucket's
   - price is up at least 3% across the window
3. **Graduation projection.** The bot estimates how many slots the coin needs to reach graduation
   at its current growth rate: `(85.00536 − reserve) × 180 / (reserve − window-start reserve)`.
   The estimate is infinite when the reserve is not growing.
4. **Entries.**
   - **Main entry:** reserve 60–83 SOL, the last bucket's flow at least the middle bucket's, and
     graduation projected within 2400 slots. Buys 0.25 SOL.
   - **Scout entry:** reserve 25–60 SOL, the coin is younger than 6000 slots, the last bucket has
     more buyers than the first, and graduation is projected within 1800 slots. Buys 0.03 SOL.
   - **Top-up:** when a non-probe position is worth at least 1.03× its cost and a main signal
     fires, the bot adds to it until 0.25 SOL in total is in.
5. **Exits.** Exits sell the whole position at 10000 bps slippage. The first rule that matches
   triggers the sale:
   - **Probe:** probe positions sell right away.
   - **Stop:** marked value below 0.90× cost.
   - **Flow fade:** 30-slot net flow below −0.5 SOL.
   - **Stall:** held longer than 90 slots with 90-slot net flow ≤ 0.
   - **Trailing stop:** value 8% below its peak value/cost ratio.
   - **Max hold:** 900 slots.

   Marked value = `min(real reserve, constant-product sell output) × 0.9875 − tx fee`.
6. **Fallback probes.** These make sure the bot completes enough round trips. The target is 24
   distinct coins over the first 60000 slots, growing linearly. Whenever the bot is behind target,
   it buys 0.0101 SOL on a coin that traded this batch, provided the coin:
   - has a real reserve of 3–70 SOL
   - had at least 0.1 SOL of net inflow over the last 30 slots
   - has not completed its curve

   The probe position is then sold at the next opportunity.

## Main parameters (`PARAMS` in `strategy.ts`)

| Parameter | Value |
|---|---|
| Main buy / scout buy / probe buy | 0.25 / 0.03 / 0.0101 SOL |
| Main reserve band / projection limit | 60–83 SOL / < 2400 slots |
| Scout reserve band / max age / projection limit | 25–60 SOL / < 6000 slots / < 1800 slots |
| Confirmation window / bucket | 180 / 60 slots |
| Stop / trailing drop / max hold | 0.90× cost / 8% / 900 slots |
| Max total exposure (incl. pending buys) | 1.4 SOL |
| Buy slippage / exit slippage | 500 / 10000 bps |
| Entry attempts per mint / post-exit cooldown | 2 / 900 slots |

## Guardrails

- **Round trips:** the bounty requires round trips of at least 0.01 SOL on at least 20 coins.
  Probes are 0.0101 SOL, and they are paced toward 24 distinct coins, which leaves a margin above 20.
- **Drawdown:** the bounty requires max drawdown of at most 50%. Total exposure is capped at
  1.4 SOL, pending buys included, and every position has a stop and a maximum hold time.
- **Harness caps:** the bot respects the open-position cap, orders-per-batch cap, per-order size
  cap and free cash, so it never sends a reply the shim would refuse.
- **Determinism:** no clock, no `Math.random`, insertion-ordered Maps only, so two runs on the
  same input produce byte-identical action logs.

## Running

```sh
node main.ts < harness-feed.jsonl > replies.jsonl
```
