// Graduation-flow strategy: buy curves whose order flow is confirmed and whose real SOL reserve is
// on pace to reach graduation soon; exit on stop, flow fade, stall, trailing stop or max hold.
// Deterministic: no clock, no Math.random, insertion-ordered Maps only.

import { LAMPORTS_PER_SOL } from './vendor/agentfun-bot.ts';
import type { Batch, Bot, BotState, Fill, OrderInput, Pubkey } from './vendor/agentfun-bot.ts';

export interface Params {
  tapeMaxAgeSlots: number;
  confirmWindowSlots: number;
  confirmBucketSlots: number;
  minBucketNetFlowSol: number;
  minBucketBuyers: number;
  maxSingleBuyerShare: number;
  minPriceRise: number;
  graduationReserveSol: number;
  mainMinReserveSol: number;
  mainMaxReserveSol: number;
  mainMaxProjectionSlots: number;
  mainBuySol: number;
  scoutMinReserveSol: number;
  scoutMaxReserveSol: number;
  scoutMaxAgeSlots: number;
  scoutMaxProjectionSlots: number;
  scoutBuySol: number;
  topUpMinValueRatio: number;
  topUpTargetSol: number;
  sellFeeFactor: number;
  exitSlippageBps: number;
  stopValueRatio: number;
  fadeWindowSlots: number;
  fadeNetFlowSol: number;
  stallMinAgeSlots: number;
  stallWindowSlots: number;
  stallMaxNetFlowSol: number;
  trailDrop: number;
  maxHoldSlots: number;
  maxExposureSol: number;
  buySlippageBps: number;
  maxEntryAttemptsPerMint: number;
  cooldownSlots: number;
  probeTargetCoins: number;
  probePaceSlots: number;
  probeBuySol: number;
  probeMinReserveSol: number;
  probeMaxReserveSol: number;
  probeFlowWindowSlots: number;
  probeMinNetInflowSol: number;
}

export const PARAMS: Params = {
  tapeMaxAgeSlots: 650,
  confirmWindowSlots: 180,
  confirmBucketSlots: 60,
  minBucketNetFlowSol: 0.5,
  minBucketBuyers: 2,
  maxSingleBuyerShare: 0.65,
  minPriceRise: 0.03,
  graduationReserveSol: 85.00536,
  mainMinReserveSol: 60,
  mainMaxReserveSol: 83,
  mainMaxProjectionSlots: 2400,
  mainBuySol: 0.25,
  scoutMinReserveSol: 25,
  scoutMaxReserveSol: 60,
  scoutMaxAgeSlots: 6000,
  scoutMaxProjectionSlots: 1800,
  scoutBuySol: 0.03,
  topUpMinValueRatio: 1.03,
  topUpTargetSol: 0.25,
  sellFeeFactor: 0.9875,
  exitSlippageBps: 10000,
  stopValueRatio: 0.9,
  fadeWindowSlots: 30,
  fadeNetFlowSol: -0.5,
  stallMinAgeSlots: 90,
  stallWindowSlots: 90,
  stallMaxNetFlowSol: 0,
  trailDrop: 0.08,
  maxHoldSlots: 900,
  maxExposureSol: 1.4,
  buySlippageBps: 500,
  maxEntryAttemptsPerMint: 2,
  cooldownSlots: 900,
  probeTargetCoins: 24,
  probePaceSlots: 60000,
  probeBuySol: 0.0101,
  probeMinReserveSol: 3,
  probeMaxReserveSol: 70,
  probeFlowWindowSlots: 30,
  probeMinNetInflowSol: 0.1,
};

interface Tick {
  slot: number;
  /** Signed quote amount in SOL: positive for buys. */
  quote: number;
  price: number;
  /** Real SOL reserve after the trade. */
  reserve: number;
  user: Pubkey;
  isBuy: boolean;
}

interface Tape {
  born: number | null;
  ticks: Tick[];
}

interface Leg {
  probe: boolean;
  /** Slot of the first buy fill; null until it fills. */
  entrySlot: number | null;
  peakRatio: number;
}

type Kind = 'main' | 'scout' | 'topup' | 'probe';

interface Signal {
  reserve: number;
  flows: number[];
  buyers: number[];
  projection: number;
}

const SOL = Number(LAMPORTS_PER_SOL);
const toSol = (lamports: bigint): number => Number(lamports) / SOL;
const toLamports = (sol: number): bigint => BigInt(Math.round(sol * SOL));

function netFlow(tape: Tape, now: number, window: number): number {
  let sum = 0;
  for (let i = tape.ticks.length - 1; i >= 0; i--) {
    const t = tape.ticks[i];
    if (t.slot <= now - window) break;
    sum += t.quote;
  }
  return sum;
}

/** The confirmation check over the last window; null when any rule fails. */
function confirm(p: Params, tape: Tape, now: number): Signal | null {
  const nBuckets = Math.floor(p.confirmWindowSlots / p.confirmBucketSlots);
  const start = now - p.confirmWindowSlots + 1;
  const flows = new Array<number>(nBuckets).fill(0);
  const highs = new Array<number>(nBuckets).fill(-Infinity);
  const buyerMaps: Map<Pubkey, true>[] = [];
  for (let b = 0; b < nBuckets; b++) buyerMaps.push(new Map());
  const buyVolume = new Map<Pubkey, number>();
  let totalBuy = 0;
  let first: Tick | null = null;
  let last: Tick | null = null;
  let before: Tick | null = null;
  for (const t of tape.ticks) {
    if (t.slot < start) {
      before = t;
      continue;
    }
    if (t.slot > now) break;
    const b = Math.floor((t.slot - start) / p.confirmBucketSlots);
    flows[b] += t.quote;
    if (t.price > highs[b]) highs[b] = t.price;
    if (t.isBuy) {
      buyerMaps[b].set(t.user, true);
      buyVolume.set(t.user, (buyVolume.get(t.user) ?? 0) + t.quote);
      totalBuy += t.quote;
    }
    if (first === null) first = t;
    last = t;
  }
  if (first === null || last === null || totalBuy <= 0) return null;
  for (let b = 0; b < nBuckets; b++) {
    if (flows[b] < p.minBucketNetFlowSol) return null;
    if (buyerMaps[b].size < p.minBucketBuyers) return null;
    if (b > 0 && !(highs[b] > highs[b - 1])) return null;
  }
  let maxBuy = 0;
  for (const v of buyVolume.values()) if (v > maxBuy) maxBuy = v;
  if (maxBuy / totalBuy > p.maxSingleBuyerShare) return null;
  if (last.price < first.price * (1 + p.minPriceRise)) return null;
  // Window start reserve: the reserve standing when the window opened (last tick before it), else
  // the first in-window tick's.
  const startReserve = (before ?? first).reserve;
  const reserve = last.reserve;
  const growth = reserve - startReserve;
  const projection = growth > 0 ? ((p.graduationReserveSol - reserve) * p.confirmWindowSlots) / growth : Infinity;
  return { reserve, flows, buyers: buyerMaps.map((m) => m.size), projection };
}

export function createStrategy(p: Params): Bot {
  const tapes = new Map<Pubkey, Tape>();
  const legs = new Map<Pubkey, Leg>();
  const attempts = new Map<Pubkey, number>();
  const lastExit = new Map<Pubkey, number>();
  const roundTrips = new Map<Pubkey, true>();
  let firstSlot: number | null = null;
  let lastSweep = -Infinity;

  const tapeOf = (mint: Pubkey): Tape => {
    let t = tapes.get(mint);
    if (t === undefined) {
      t = { born: null, ticks: [] };
      tapes.set(mint, t);
    }
    return t;
  };

  const prune = (tape: Tape, now: number): void => {
    const cutoff = now - p.tapeMaxAgeSlots;
    let i = 0;
    while (i < tape.ticks.length && tape.ticks[i].slot < cutoff) i++;
    if (i > 0) tape.ticks.splice(0, i);
  };

  const markedValueSol = (s: BotState, mint: Pubkey, tokens: bigint): number => {
    const c = s.curves.get(mint);
    if (c === undefined) return 0;
    const out = c.virtual_token_reserves + tokens > 0n ? (tokens * c.virtual_quote_reserves) / (c.virtual_token_reserves + tokens) : 0n;
    const gross = out < c.real_quote_reserves ? out : c.real_quote_reserves;
    return toSol(gross) * p.sellFeeFactor - toSol(s.txFeeLamports());
  };

  const onFill = (s: BotState, f: Fill): void => {
    const leg = legs.get(f.mint);
    if (f.side === 'buy') {
      if (f.status === 'filled') {
        if (leg !== undefined && leg.entrySlot === null) leg.entrySlot = f.slot;
      } else if (leg !== undefined && leg.entrySlot === null && !s.positions.has(f.mint)) {
        legs.delete(f.mint);
      }
      return;
    }
    if (f.status !== 'filled') return;
    roundTrips.set(f.mint, true);
    lastExit.set(f.mint, f.slot);
    if (!s.positions.has(f.mint)) legs.delete(f.mint);
  };

  return {
    onBatch(s: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      if (firstSlot === null) firstSlot = now;
      for (const f of batch.fills) onFill(s, f);

      // Tapes.
      const touched = new Map<Pubkey, true>();
      for (const e of batch.events) {
        if (e.event === 'CreateEvent') {
          tapeOf(e.mint).born = e.slot;
        } else if (e.event === 'TradeEvent') {
          const tape = tapeOf(e.mint);
          const amount = toSol(BigInt(e.sol_amount));
          const vt = Number(BigInt(e.virtual_token_reserves));
          tape.ticks.push({
            slot: e.slot,
            quote: e.is_buy ? amount : -amount,
            price: vt > 0 ? Number(BigInt(e.virtual_quote_reserves)) / vt : 0,
            reserve: toSol(BigInt(e.real_quote_reserves)),
            user: e.user,
            isBuy: e.is_buy,
          });
          prune(tape, now);
          touched.set(e.mint, true);
        }
      }
      if (now - lastSweep >= p.tapeMaxAgeSlots) {
        for (const tape of tapes.values()) prune(tape, now);
        lastSweep = now;
      }

      const orders: OrderInput[] = [];
      const cap = s.hello.caps.max_orders_per_batch;
      const pendingOn = new Map<Pubkey, true>();
      for (const po of s.pending.values()) pendingOn.set(po.order.mint, true);

      // Exits.
      for (const [mint, h] of s.positions) {
        if (orders.length >= cap) break;
        if (pendingOn.has(mint)) continue;
        const curve = s.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        let leg = legs.get(mint);
        if (leg === undefined) {
          leg = { probe: false, entrySlot: now, peakRatio: 0 };
          legs.set(mint, leg);
        }
        if (leg.entrySlot === null) leg.entrySlot = now;
        const cost = toSol(h.cost_lamports);
        const ratio = cost > 0 ? markedValueSol(s, mint, h.token_amount) / cost : 0;
        if (ratio > leg.peakRatio) leg.peakRatio = ratio;
        const age = now - leg.entrySlot;
        const tape = tapeOf(mint);
        const exit =
          leg.probe ||
          ratio < p.stopValueRatio ||
          netFlow(tape, now, p.fadeWindowSlots) < p.fadeNetFlowSol ||
          (age > p.stallMinAgeSlots && netFlow(tape, now, p.stallWindowSlots) <= p.stallMaxNetFlowSol) ||
          ratio < leg.peakRatio * (1 - p.trailDrop) ||
          age >= p.maxHoldSlots;
        if (!exit) continue;
        orders.push({ side: 'sell', mint, token_amount: h.token_amount, max_slippage_bps: p.exitSlippageBps });
        pendingOn.set(mint, true);
      }

      // Budget shared by every buy this batch.
      let exposure = 0n;
      for (const h of s.positions.values()) exposure += h.cost_lamports;
      for (const po of s.pending.values()) if (po.order.side === 'buy') exposure += BigInt(po.order.quote_lamports);
      const maxExposure = toLamports(p.maxExposureSol);
      let freeCash = s.freeCashLamports() - BigInt(orders.length) * s.txFeeLamports();
      let openCount = s.committedPositionCount();

      const tryBuy = (mint: Pubkey, lamports: bigint, kind: Kind, isNew: boolean): boolean => {
        if (orders.length >= cap || lamports <= 0n) return false;
        if (exposure + lamports > maxExposure) return false;
        if (lamports + s.txFeeLamports() > freeCash) return false;
        if (lamports > s.maxBuyLamports(mint)) return false;
        if (isNew && openCount >= s.hello.caps.max_open_positions) return false;
        orders.push({ side: 'buy', mint, quote_lamports: lamports, max_slippage_bps: p.buySlippageBps });
        exposure += lamports;
        freeCash -= lamports + s.txFeeLamports();
        if (isNew) openCount++;
        attempts.set(mint, (attempts.get(mint) ?? 0) + 1);
        pendingOn.set(mint, true);
        if (isNew) legs.set(mint, { probe: kind === 'probe', entrySlot: null, peakRatio: 0 });
        return true;
      };

      const eligible = (mint: Pubkey): boolean => {
        const curve = s.curves.get(mint);
        if (curve === undefined || curve.complete || pendingOn.has(mint)) return false;
        if ((attempts.get(mint) ?? 0) >= p.maxEntryAttemptsPerMint) return false;
        const exitedAt = lastExit.get(mint);
        return exitedAt === undefined || now - exitedAt >= p.cooldownSlots;
      };

      // Signal entries and top-ups.
      for (const mint of touched.keys()) {
        if (orders.length >= cap) break;
        if (!eligible(mint)) continue;
        const tape = tapeOf(mint);
        const sig = confirm(p, tape, now);
        if (sig === null) continue;
        const nb = sig.flows.length;
        const main =
          sig.reserve >= p.mainMinReserveSol &&
          sig.reserve <= p.mainMaxReserveSol &&
          sig.flows[nb - 1] >= sig.flows[nb - 2] &&
          sig.projection < p.mainMaxProjectionSlots;
        const held = s.positions.get(mint);
        if (held !== undefined) {
          const leg = legs.get(mint);
          if (!main || leg === undefined || leg.probe) continue;
          const cost = toSol(held.cost_lamports);
          if (markedValueSol(s, mint, held.token_amount) < cost * p.topUpMinValueRatio) continue;
          tryBuy(mint, toLamports(p.topUpTargetSol) - held.cost_lamports, 'topup', false);
          continue;
        }
        if (main) {
          tryBuy(mint, toLamports(p.mainBuySol), 'main', true);
          continue;
        }
        const born = tape.born ?? s.curves.get(mint)?.created_slot ?? null;
        const scout =
          sig.reserve >= p.scoutMinReserveSol &&
          sig.reserve < p.scoutMaxReserveSol &&
          born !== null &&
          now - born < p.scoutMaxAgeSlots &&
          sig.buyers[nb - 1] > sig.buyers[0] &&
          sig.projection < p.scoutMaxProjectionSlots;
        if (scout) tryBuy(mint, toLamports(p.scoutBuySol), 'scout', true);
      }

      // Fallback probes: pace distinct coins with a completed round trip (open probes count as progress).
      const elapsed = now - firstSlot;
      const target = (p.probeTargetCoins * Math.min(elapsed, p.probePaceSlots)) / p.probePaceSlots;
      let progress = roundTrips.size;
      for (const leg of legs.values()) if (leg.probe) progress++;
      if (progress < target) {
        for (const mint of touched.keys()) {
          if (orders.length >= cap) break;
          if (s.positions.has(mint) || roundTrips.has(mint) || !eligible(mint)) continue;
          const reserve = toSol(s.curves.get(mint)?.real_quote_reserves ?? 0n);
          if (reserve < p.probeMinReserveSol || reserve > p.probeMaxReserveSol) continue;
          if (netFlow(tapeOf(mint), now, p.probeFlowWindowSlots) < p.probeMinNetInflowSol) continue;
          if (tryBuy(mint, toLamports(p.probeBuySol), 'probe', true)) break;
        }
      }

      return orders;
    },
  };
}
