# Development notes

## Validation on the development window

Every result below comes from the same development replay window. The first three rows were
measured with a reference implementation of each design. The last row is this repository's own
`strategy.ts` / `main.ts`.

| Design | Net PnL (SOL) | Max drawdown | Fills | Coins | Round trips |
|---|---|---|---|---|---|
| Graduation flow, full size (main 0.45 SOL), reference | −0.2350 | 2.47% | 144 | 64 | — |
| Confirmed-momentum entries, reference | −0.3817 | 3.93% | 186 | 80 | — |
| Graduation flow, clean-sized (main 0.25 SOL), reference | −0.1524 | 1.60% | 143 | 64 | — |
| **This repository's implementation** (clean-sized graduation flow) | **−0.128462857** | **1.3719058%** | **149** | **67** | **74** |

This repository's run met the guardrails: round trips of at least 0.01 SOL on at least 20 coins,
and max drawdown no more than 50%.

**The strategy lost money on the dev window. It is not proven profitable.**

## Selection rationale

- Both offensive entry types lost money on the dev window: graduation flow and confirmed momentum.
- Graduation flow lost less than confirmed momentum. Cutting the main entry from 0.45 to 0.25 SOL
  shrank the loss further, from −0.2350 to −0.1524 SOL in the reference runs. So the clean-sized
  graduation design ships as the less-bad offensive option.
- A probe-only defensive design was considered and rejected. It would pass the guardrails, but it
  has no path to a positive score.

## Final parameters (`PARAMS` in `strategy.ts`)

- **Confirmation:**
  - 180-slot window split into 3 × 60-slot buckets
  - net flow ≥ 0.5 SOL and ≥ 2 distinct buyers in every bucket
  - top buyer ≤ 65% of buy volume
  - bucket price highs strictly rising
  - price up ≥ 3% across the window
  - tape keeps 650 slots of trades
- **Graduation reference:** 85.00536 SOL real reserve. Projected slots to graduation =
  `(85.00536 − reserve) × 180 / (reserve − window-start reserve)`.
- **Main entry:** reserve 60–83 SOL, last-bucket flow ≥ middle-bucket flow, projection < 2400
  slots. Buys 0.25 SOL.
- **Scout entry:** reserve 25–60 SOL, age < 6000 slots, more buyers in the last bucket than the
  first, projection < 1800 slots. Buys 0.03 SOL.
- **Top-up:** on a main signal, when the position is worth ≥ 1.03× cost, add until 0.25 SOL in total.
- **Exits:** sell the whole position at 10000 bps slippage when any of these holds:
  - it is a probe (sold at once)
  - value < 0.90× cost
  - 30-slot net flow < −0.5 SOL
  - held > 90 slots and 90-slot net flow ≤ 0
  - value 8% below its peak value/cost ratio
  - held 900 slots
- **Risk limits:**
  - total exposure ≤ 1.4 SOL, pending buys included
  - buy slippage 500 bps
  - ≤ 2 entry attempts per mint
  - 900-slot cooldown after an exit
  - harness open-position and orders-per-batch caps respected
- **Fallback probes:**
  - pace: 24 distinct round-trip coins over the first 60000 slots, target growing linearly
  - size: 0.0101 SOL
  - coin filter: real reserve 3–70 SOL, 30-slot net inflow ≥ 0.1 SOL, curve not complete,
    attempts < 2
