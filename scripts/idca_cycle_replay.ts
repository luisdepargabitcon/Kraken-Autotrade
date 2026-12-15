// Harness causal de replay de CICLOS IDCA (no solo señales).
//
// A diferencia de idca_signal_replay.ts (que mide forward returns de señales),
// este harness simula la máquina de estados completa del ciclo DCA: entrada,
// compras de seguridad escalonadas, take-profit con trailing y cierre, todo de
// forma CAUSAL — en cada vela cerrada solo se usa información del pasado.
//
// LÍMITES DECLARADOS (no es el motor productivo):
//  - no reproduce hybrid/confluencia/BE adaptativo/ATRP dinámico del motor;
//  - la referencia de entrada es el máximo rodante de N velas (proxy del anchor);
//  - fees/slippage paramétricos y trayectoria OHLC hipotética; una posición por par;
//  - datos públicos Bitstamp 1h como proxy de mercado (no el venue real).
// Por tanto sus números NO son evidencia de rentabilidad del bot: son un
// instrumento de comparación CAUSAL entre variantes de parámetros, y siguen
// sin activar ninguna variante.
import fs from "fs";
import path from "path";
import crypto from "crypto";
import { gzipSync, gunzipSync } from "node:zlib";
import { buildReplayFrames, buildReplayRegimeFrames, P2_ARMS } from "./idca_signal_replay";
import { auditP1Inputs, HOUR, digest, validateCandles } from "./idca_replay_data";
import { createReplayExitPort, offlineReplay } from "./idca_replay_ports";

interface Candle { time: number; open: number; high: number; low: number; close: number; volume: number }

export interface CycleReplayConfig {
  entryDipPct: number;          // dip desde máximo rodante para entrar
  referenceWindowCandles: number;
  safetyDipStepsPct: number[];  // dips adicionales desde entrada para cada safety
  sizeWeightsPct: number[];     // peso de capital por nivel (base + safeties)
  capitalPerCycleUsd: number;
  takeProfitPct: number;        // sobre precio medio
  trailingPct: number;          // trailing desde el pico tras armar TP
  feePct: number;
  maxLevels: number;
}

export interface CycleResult {
  entryTime: number;
  exitTime: number | null;
  levelsUsed: number;
  investedUsd: number;
  exitValueUsd: number | null;
  pnlUsd: number | null;
  pnlPct: number | null;
  holdingHours: number | null;
  exitReason: string | null;
  maxDrawdownPct: number;
}

export interface ReplaySummary {
  config: CycleReplayConfig;
  cycles: number;
  closedCycles: number;
  winRate: number | null;
  totalPnlUsd: number;
  avgPnlPct: number | null;
  maxDrawdownPct: number;
  exposurePct: number;
  openCyclesAtEnd: number;
}

export type ReplayOptions = { initialCashUsd?: number; perPairLimitUsd?: number; moduleLimitUsd?: number; slippageBps?: number; path?: "low_high" | "high_low"; fillFraction?: number; feesKnown?: boolean; rejectBuyOrders?: number[]; cooldownHours?: number; warmup?: number; trailingActivationPct?: number; scopeId?: string; signals?: Record<string, boolean[]>; stopAfterBar?: number };
const EPS = 1e-8;
export class CycleReplayLedger {
  cash: number; initial: number; cursor = -1; sequence = -1; clock = 0; nextOrder = 1; nextCycle = 1;
  positions: Record<string, any> = {}; orders: any[] = []; cycles: any[] = []; events: any[] = []; equity: any[] = [];
  prices: Record<string, number> = {}; seen: Record<string, number> = {}; lastBuy: Record<string, number> = {}; censored: Record<string, boolean> = {};
  applied = new Set<string>(); port = createReplayExitPort(); peak: number; maxDd = 0; ddWitness: any = null; blocked: Record<string, number> = {};
  constructor(public cfg: CycleReplayConfig, public pairs: string[], public options: ReplayOptions = {}) {
    this.initial = options.initialCashUsd ?? cfg.capitalPerCycleUsd * pairs.length;
    this.cash = this.peak = this.initial;
    if (![cfg.capitalPerCycleUsd, cfg.entryDipPct, cfg.takeProfitPct, cfg.trailingPct, cfg.referenceWindowCandles].every(Number.isFinite) || !(cfg.capitalPerCycleUsd > 0) || cfg.referenceWindowCandles < 1 || cfg.safetyDipStepsPct.length < cfg.maxLevels - 1 || cfg.safetyDipStepsPct.reduce((a, b) => a + b, 0) >= 100) throw new Error("invalid_replay_policy");
    if (!(this.initial > 0) || !Number.isFinite(this.initial) || cfg.maxLevels < 1 || cfg.sizeWeightsPct.length < cfg.maxLevels || Math.abs(cfg.sizeWeightsPct.reduce((a, b) => a + b, 0) - 100) > EPS || cfg.sizeWeightsPct.some(v => !Number.isFinite(v) || v < 0) || cfg.safetyDipStepsPct.some(v => !Number.isFinite(v) || v < 0)) throw new Error("invalid_replay_config");
    if (!(cfg.feePct >= 0 && cfg.feePct < 100) || (options.fillFraction != null && (options.fillFraction < 0 || options.fillFraction > 1))) throw new Error("invalid_execution_assumption");
  }
  active(o: any) { return o.status === "pending" || o.status === "unknown"; }
  reserved(pair?: string) { return this.orders.filter(o => this.active(o) && o.side === "BUY" && (!pair || o.pair === pair)).reduce((s, o) => s + o.remaining, 0); }
  used(pair?: string) { return Object.values(this.positions).filter(p => !pair || p.pair === pair).reduce((s, p) => s + p.cost, 0); }
  note(reason: string) { this.blocked[reason] = (this.blocked[reason] ?? 0) + 1; }
  feeRate() { return this.cfg.feePct / 100; }
  asset() { return { dynamicTakeProfit: false, takeProfitPct: String(this.cfg.takeProfitPct), breakevenEnabled: true, protectionActivationPct: "1", trailingActivationPct: String(this.options.trailingActivationPct ?? this.cfg.takeProfitPct), trailingMarginPct: String(this.cfg.trailingPct) }; }
  buy(pair: string, level: number, bar: number, trigger?: number) {
    const budget = this.cfg.capitalPerCycleUsd * (this.cfg.sizeWeightsPct[level] ?? 0) / 100;
    const pairLimit = this.options.perPairLimitUsd ?? this.cfg.capitalPerCycleUsd;
    const moduleLimit = this.options.moduleLimitUsd ?? this.initial;
    if (budget <= EPS) { this.note("zero_weight"); return; }
    if (this.cash - this.reserved() + EPS < budget || this.used(pair) + this.reserved(pair) + budget > pairLimit + EPS || this.used() + this.reserved() + budget > moduleLimit + EPS) { this.note("cash_or_risk_limit"); return; }
    const order = { id: this.nextOrder++, cycleId: this.positions[pair]?.id ?? this.nextCycle++, pair, side: "BUY", level, amount: budget, remaining: budget, trigger, createdBar: bar, createdSeq: this.sequence, earliestBar: trigger == null ? bar + 1 : bar, status: "pending" };
    this.orders.push(order);
    this.events.push({ type: "reserved", orderId: order.id, pair, amount: budget, bar, sequence: this.sequence });
  }
  sell(pair: string, reason: string, immediate = false, price?: number) {
    const p = this.positions[pair];
    if (!p || this.orders.some(o => o.pair === pair && o.side === "SELL" && this.active(o))) return;
    for (const o of this.orders.filter(o => o.pair === pair && o.side === "BUY" && this.active(o))) o.status = "cancelled_confirmed_proxy";
    const order = { id: this.nextOrder++, cycleId: p.id, pair, side: "SELL", amount: p.qty, remaining: p.qty, reason, createdSeq: this.sequence, status: "pending" };
    this.orders.push(order);
    if (immediate && price != null) this.fill(order, price);
  }
  safety(p: any, bar: number) {
    if (this.orders.some(o => o.pair === p.pair && this.active(o))) return;
    let level = p.levelIndex + 1;
    while (level < this.cfg.maxLevels && this.cfg.sizeWeightsPct[level] === 0) level++;
    if (level >= this.cfg.maxLevels) return;
    const dip = this.cfg.safetyDipStepsPct.slice(0, level).reduce((a, b) => a + b, 0);
    this.buy(p.pair, level, bar, p.basePrice * (1 - dip / 100));
  }
  fill(o: any, referencePrice: number) {
    if (!this.active(o)) return;
    const fillId = o.id + ":" + this.sequence;
    if (this.applied.has(fillId)) return;
    if (this.options.feesKnown === false) { o.status = "unknown"; this.note("unknown_fee_held"); return; }
    if (o.side === "BUY" && this.options.rejectBuyOrders?.includes(o.id)) { o.status = "rejected_confirmed_proxy"; this.note("venue_rejected"); return; }
    const fraction = this.options.fillFraction ?? 1;
    const amount = Math.min(o.remaining, o.amount * fraction);
    if (!(amount > 0)) return;
    const price = referencePrice * (1 + (o.side === "BUY" ? 1 : -1) * (this.options.slippageBps ?? 0) / 10000);
    const rate = this.feeRate();
    this.applied.add(fillId);
    let qty: number, fee: number, cost: number;
    if (o.side === "BUY") {
      cost = amount;
      const notional = amount / (1 + rate);
      fee = amount - notional;
      qty = notional / price;
      this.cash -= amount;
      let p = this.positions[o.pair];
      if (!p) {
        p = { id: o.cycleId, pair: o.pair, createdSeq: this.sequence, entryTime: this.clock, exitTime: null, levelsUsed: 0, levelIndex: 0, investedUsd: 0, exitValueUsd: null, pnlUsd: null, pnlPct: null, holdingHours: null, exitReason: null, maxDrawdownPct: 0, qty: 0, boughtQty: 0, cost: 0, realized: 0, fees: 0, lots: [], basePrice: price, maePct: 0, mfePct: 0 };
        this.positions[o.pair] = p; this.cycles.push(p);
      }
      p.qty += qty; p.boughtQty += qty; p.cost += cost; p.investedUsd += cost; p.fees += fee;
      p.lots.push({ fillId, qty, cost }); p.levelIndex = o.level; p.levelsUsed = Math.max(p.levelsUsed, o.level + 1);
      this.lastBuy[o.pair] = this.clock;
      o.remaining -= amount;
      if (o.remaining <= 0) o.status = "filled";
      else if (o.trigger != null) o.triggered = true;
      this.port.evaluate(this.cycleInput(p, referencePrice), this.asset(), referencePrice, this.clock);
      if (o.status === "filled") this.safety(p, this.bar);
    } else {
      const p = this.positions[o.pair];
      if (!p || amount > p.qty + EPS) throw new Error("sell_without_inventory");
      qty = amount;
      let remaining = qty; cost = 0;
      for (const lot of p.lots) {
        if (remaining <= 0) break;
        const used = Math.min(lot.qty, remaining);
        const basis = used === lot.qty ? lot.cost : lot.cost * used / lot.qty;
        cost += basis; remaining -= used; lot.qty -= used; lot.cost -= basis;
      }
      if (remaining > EPS) throw new Error("fifo_quantity_mismatch");
      const gross = qty * price; fee = gross * rate;
      const net = gross - fee; this.cash += net;
      p.qty -= qty; p.cost = p.lots.reduce((n: number, lot: any) => n + lot.cost, 0);
      p.realized += net - cost; p.fees += fee; p.exitValueUsd = (p.exitValueUsd ?? 0) + net;
      o.remaining -= amount;
      if (o.remaining <= 0) {
        o.status = "filled"; p.qty = 0; p.cost = 0; p.exitTime = this.clock; p.exitReason = o.reason;
        p.pnlUsd = p.realized; p.pnlPct = p.realized / p.investedUsd * 100; p.holdingHours = (p.exitTime - p.entryTime) / HOUR;
        delete this.positions[o.pair]; this.port.clear(p.id);
      }
    }
    this.events.push({ type: "fill", fillId, orderId: o.id, cycleId: o.cycleId, pair: o.pair, side: o.side, qty, price, fee, feeCurrency: "USD", feeQuality: "explicit_proxy_assumption", cost, bar: this.bar, time: this.clock, sequence: this.sequence, reason: o.reason ?? "entry_or_safety", remaining: o.remaining });
    this.invariant();
  }
  cycleInput(p: any, price: number) { return { id: p.id, pair: p.pair, mode: "simulation", avgEntryPrice: String(p.cost / p.qty), currentPrice: String(price), totalQuantity: String(p.qty), unrealizedPnlPct: "0" }; }
  stop(p: any) {
    const state = this.port.state(p.id);
    const config = this.port.manager.createExitConfig(this.asset());
    const stops = [{ price: p.cost / p.qty * (1 - config.failSafeMaxLossPct / 100), reason: "fail_safe" }];
    if (state?.trailingArmed && state.trailingStopPrice) stops.push({ price: state.trailingStopPrice, reason: "trailing" });
    if (state?.breakEvenArmed && state.breakEvenPrice) stops.push({ price: state.breakEvenPrice, reason: "break_even" });
    return stops.sort((a, b) => b.price - a.price)[0];
  }
  invariant() {
    if (!Number.isFinite(this.cash) || this.cash < -EPS || this.reserved() > this.cash + EPS || this.used() + this.reserved() > (this.options.moduleLimitUsd ?? this.initial) + EPS) throw new Error("cash_reservation_module_invariant");
    for (const pair of this.pairs) {
      const p = this.positions[pair];
      if ((p && (!Number.isFinite(p.qty) || p.qty < 0 || p.cost < -EPS)) || this.used(pair) + this.reserved(pair) > (this.options.perPairLimitUsd ?? this.cfg.capitalPerCycleUsd) + EPS) throw new Error("pair_inventory_invariant");
    }
  }
  tick(pair: string, c: Candle, phase: string) {
    const price = c[phase as "open" | "high" | "low" | "close"];
    const previous = this.prices[pair] ?? price;
    this.prices[pair] = price; this.clock = phase === "open" ? c.time : c.time + HOUR;
    if (this.censored[pair]) return;
    const held = this.positions[pair];
    if (phase === "open" && held && held.createdSeq < this.sequence && !this.orders.some(o => o.pair === pair && o.side === "SELL" && this.active(o))) {
      const protection = this.stop(held);
      if (price <= protection.price) this.sell(pair, protection.reason, true, price);
    }
    for (const o of this.orders.filter(o => o.pair === pair && this.active(o) && o.createdSeq < this.sequence)) {
      if (o.side === "SELL" || o.triggered || (o.trigger == null && phase === "open" && this.bar >= o.earliestBar)) this.fill(o, price);
    }
    let p = this.positions[pair];
    if (p && !this.orders.some(o => o.pair === pair && o.side === "SELL" && this.active(o))) {
      const stop = p.createdSeq < this.sequence ? this.stop(p) : null;
      const safety = this.orders.find(o => o.pair === pair && o.side === "BUY" && o.trigger != null && this.active(o) && o.createdSeq < this.sequence);
      const stopHit = stop && price <= stop.price && (phase === "open" || previous >= stop.price);
      const buyHit = safety && price <= safety.trigger && (phase === "open" || previous >= safety.trigger);
      if (stopHit && (phase === "open" || !buyHit || stop.price >= safety.trigger)) this.sell(pair, stop.reason, true, phase === "open" ? price : stop.price);
      else {
        if (buyHit) this.fill(safety, phase === "open" ? price : safety.trigger);
        if (stopHit && this.positions[pair]) this.sell(pair, stop.reason, true, stop.price);
      }
      p = this.positions[pair];
      if (p && !this.orders.some(o => o.pair === pair && o.side === "SELL" && this.active(o))) {
        const signals = this.port.evaluate(this.cycleInput(p, price), this.asset(), price, this.clock);
        if (!Array.isArray(signals)) throw new Error("offline_exit_port_not_synchronous");
        const signal = signals.find(s => s.shouldExit);
        if (signal) this.sell(pair, signal.exitType);
      }
    }
    this.invariant();
  }
  mark() {
    let unrealized = 0, markValue = 0;
    for (const p of Object.values(this.positions)) {
      const value = p.qty * this.prices[p.pair];
      const net = value * (1 - this.feeRate());
      markValue += value; unrealized += net - p.cost;
      const pct = (p.realized + net - p.cost) / p.investedUsd * 100;
      p.maePct = Math.min(p.maePct, pct); p.mfePct = Math.max(p.mfePct, pct);
      p.maxDrawdownPct = Math.max(p.maxDrawdownPct, -pct);
    }
    const realized = this.cycles.reduce((s, p) => s + p.realized, 0);
    const equity = this.cash + markValue * (1 - this.feeRate());
    if (Math.abs(equity - this.initial - realized - unrealized) > 1e-6) throw new Error("pnl_equity_reconciliation");
    if (equity > this.peak) this.peak = equity;
    const dd = (this.peak - equity) / this.peak * 100;
    if (dd > this.maxDd) { this.maxDd = dd; this.ddWitness = { peakEquity: this.peak, troughEquity: equity, time: this.clock, sequence: this.sequence }; }
    return { time: this.clock, bar: this.bar, equity, realized, unrealized, cash: this.cash, reserved: this.reserved(), costExposure: this.used(), markExposure: markValue, feesPaid: this.events.filter(e => e.type === "fill").reduce((s, f) => s + f.fee, 0), maxDrawdownPct: this.maxDd };
  }
  bar = 0;
  run(data: Record<string, Candle[]>) {
    const length = data[this.pairs[0]].length;
    for (const pair of this.pairs) validateCandles(data[pair], Number.MAX_SAFE_INTEGER);
    const phases = this.options.path === "high_low" ? ["open", "high", "low", "close"] : ["open", "low", "high", "close"];
    for (let i = 0; i < length && i <= (this.options.stopAfterBar ?? Infinity); i++) {
      const endSequence = (i + 1) * phases.length * this.pairs.length - 1;
      if (endSequence <= this.cursor) continue;
      this.bar = i;
      for (const pair of this.pairs) {
        const c = data[pair][i];
        if (!c || c.time !== data[this.pairs[0]][i].time) throw new Error("unaligned_pair_timeline");
        if (this.seen[pair] != null && c.time !== this.seen[pair] + HOUR) { this.censored[pair] = true; this.note("gap_orders_held"); }
      }
      for (let j = 0; j < phases.length; j++) for (let k = 0; k < this.pairs.length; k++) {
        this.sequence = i * phases.length * this.pairs.length + j * this.pairs.length + k;
        if (this.sequence <= this.cursor) continue;
        this.tick(this.pairs[k], data[this.pairs[k]][i], phases[j]);
        this.mark(); this.cursor = this.sequence;
      }
      for (const pair of this.pairs) {
        const c = data[pair][i];
        this.seen[pair] = c.time;
        const warmup = this.options.warmup ?? this.cfg.referenceWindowCandles;
        if (i < warmup || this.censored[pair]) continue;
        const reference = Math.max(...data[pair].slice(i - this.cfg.referenceWindowCandles, i).map(c => c.high));
        const signal = this.options.signals ? this.options.signals[pair]?.[i] : (reference - c.close) / reference * 100 >= this.cfg.entryDipPct;
        if (!signal) continue;
        if (this.positions[pair] || this.orders.some(o => o.pair === pair && this.active(o))) { this.note("active_cycle_or_order"); continue; }
        if (this.clock - (this.lastBuy[pair] ?? -Infinity) < (this.options.cooldownHours ?? 0) * HOUR) { this.note("cooldown"); continue; }
        this.events.push({ type: "signal", pair, time: c.time + HOUR, bar: i, sequence: this.sequence });
        this.buy(pair, 0, i);
      }
      this.equity.push(this.mark());
    }
    return this.result();
  }
  fingerprint() { return digest(JSON.stringify({ cfg: this.cfg, pairs: this.pairs, options: { ...this.options, signals: undefined, stopAfterBar: undefined } })); }
  snapshot() {
    return JSON.parse(JSON.stringify({ fingerprint: this.fingerprint(), cash: this.cash, cursor: this.cursor, sequence: this.sequence, clock: this.clock, bar: this.bar, nextOrder: this.nextOrder, nextCycle: this.nextCycle, orders: this.orders, cycles: this.cycles, positions: Object.fromEntries(Object.entries(this.positions).map(([pair, p]) => [pair, p.id])), events: this.events, equity: this.equity, prices: this.prices, seen: this.seen, lastBuy: this.lastBuy, censored: this.censored, peak: this.peak, maxDd: this.maxDd, ddWitness: this.ddWitness, blocked: this.blocked, applied: [...this.applied], exitStates: this.port.snapshot() }));
  }
  restore(s: any) {
    if (s.fingerprint !== this.fingerprint()) throw new Error("replay_snapshot_scope_or_config_mismatch");
    for (const key of ["cash", "cursor", "sequence", "clock", "bar", "nextOrder", "nextCycle", "orders", "cycles", "events", "equity", "prices", "seen", "lastBuy", "censored", "peak", "maxDd", "ddWitness", "blocked"]) (this as any)[key] = s[key];
    this.positions = Object.fromEntries(Object.entries(s.positions).map(([pair, id]) => [pair, this.cycles.find(c => c.id === id)]));
    this.applied = new Set(s.applied); this.port.restore(s.exitStates); this.invariant(); return this;
  }
  result() {
    const mark = this.mark(), closed = this.cycles.filter(c => c.exitTime != null);
    const rows = this.equity.filter(r => r.bar >= (this.options.warmup ?? this.cfg.referenceWindowCandles));
    const avg = (values: number[]) => values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
    const fills = this.events.filter(e => e.type === "fill");
    const total = mark.equity - this.initial;
    const best = closed.map(c => c.realized).filter(v => v > 0).sort((a, b) => b - a);
    const summary = {
      config: this.cfg, cycles: this.cycles.length, closedCycles: closed.length, openCyclesAtEnd: Object.keys(this.positions).length,
      winRate: closed.length ? closed.filter(c => c.realized > 0).length / closed.length : null,
      totalPnlUsd: this.options.feesKnown === false ? null : total, realizedPnlUsd: mark.realized, unrealizedPnlUsd: mark.unrealized,
      avgPnlPct: avg(closed.map(c => c.pnlPct)), maxDrawdownPct: this.maxDd, drawdownWitness: this.ddWitness,
      equityAtEndUsd: mark.equity, cashAtEndUsd: this.cash, reservedAtEndUsd: this.reserved(), costExposureAtEndUsd: this.used(), markExposureAtEndUsd: mark.markExposure,
      feesPaidUsd: mark.feesPaid, estimatedOpenExitFeesUsd: mark.markExposure * this.feeRate(), turnoverUsd: fills.reduce((s, f) => s + f.qty * f.price, 0), fillCount: fills.length,
      exposurePct: rows.length ? rows.filter(r => r.costExposure > EPS).length / rows.length * 100 : 0,
      avgCostExposureUsd: avg(rows.map(r => r.costExposure)), avgCapitalImmobilizedUsd: avg(rows.map(r => r.costExposure + r.reserved)),
      avgHoldingHours: avg(this.cycles.map(c => ((c.exitTime ?? this.clock) - c.entryTime) / HOUR)), meanMaePct: avg(this.cycles.map(c => c.maePct)), meanMfePct: avg(this.cycles.map(c => c.mfePct)),
      netWithoutBestClosed1Usd: total - best.slice(0, 1).reduce((a, b) => a + b, 0), netWithoutBestClosed3Usd: total - best.slice(0, 3).reduce((a, b) => a + b, 0),
      pendingOrders: this.orders.filter(o => this.active(o)).length, blocked: this.blocked, censoredPairs: Object.keys(this.censored),
      feesQuality: this.options.feesKnown === false ? "UNKNOWN_HELD_NOT_ZERO" : "PUBLIC_PROXY_ASSUMED_QUOTE_FEE", intrabarTiming: "hypothetical ordered vertices; timestamps are open or conservative bar-close bounds, not observed ticks",
    };
    return { summary, cycles: JSON.parse(JSON.stringify(this.cycles)), events: this.events.slice(), orders: JSON.parse(JSON.stringify(this.orders)), equity: this.equity.slice(), stateHash: digest(JSON.stringify(this.snapshot())) };
  }
}

export function replayCycles(candles: Candle[], cfg: CycleReplayConfig, options: ReplayOptions = {}) {
    // CAUSAL: la referencia usa solo velas [i-N, i-1], nunca la actual ni futuras.
    // Safety buys: escalón causal sobre el precio de entrada BASE (dip
    // acumulado de los escalones), nunca sobre información futura.
          // Precio medio correcto: coste total / cantidad total.
    // Drawdown causal del ciclo abierto.
    // TP + trailing causal.
  return offlineReplay(() => new CycleReplayLedger(cfg, ["BTC/USD"], options).run({ "BTC/USD": candles }));
}

export const VARIANTS: Record<string, CycleReplayConfig> = {
  // A0: parámetros estilo legacy (dip 3%, ladder 3 niveles, TP 2%, trailing 1%)
  A0_legacy: {
    entryDipPct: 3, referenceWindowCandles: 72, safetyDipStepsPct: [3, 3],
    sizeWeightsPct: [50, 30, 20], capitalPerCycleUsd: 100, takeProfitPct: 2,
    trailingPct: 1, feePct: 0.09, maxLevels: 3,
  },
  // A2: dip más profundo y TP más amplio (estilo candidato conservador)
  A2_candidate_deep: {
    entryDipPct: 4, referenceWindowCandles: 72, safetyDipStepsPct: [4, 4],
    sizeWeightsPct: [40, 30, 30], capitalPerCycleUsd: 100, takeProfitPct: 2.5,
    trailingPct: 1.2, feePct: 0.09, maxLevels: 3,
  },
  // A3: sin safeties (control de ablación)
  A3_no_safety: {
    entryDipPct: 3, referenceWindowCandles: 72, safetyDipStepsPct: [],
    sizeWeightsPct: [100], capitalPerCycleUsd: 100, takeProfitPct: 2,
    trailingPct: 1, feePct: 0.09, maxLevels: 1,
  },
};

function loadCandles(file: string): Candle[] {
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  return raw.candles as Candle[];
}

function sha256(s: string): string {
  return crypto.createHash("sha256").update(s).digest("hex");
}

function economicWindows(rows: any[], initial: number, start: number) {
  const selected = rows.filter(r => r.bar >= start);
  const cuts = [0, Math.floor(selected.length * 0.6), Math.floor(selected.length * 0.8), selected.length];
  return ["calibration", "validation", "final_holdout"].map((label, i) => {
    const slice = selected.slice(cuts[i], cuts[i + 1]);
    const before = cuts[i] ? selected[cuts[i] - 1] : rows.find(r => r.bar === start - 1);
    const capital = before?.equity ?? initial;
    let peak = capital, dd = 0;
    for (const row of slice) { peak = Math.max(peak, row.equity); dd = Math.max(dd, (peak - row.equity) / peak * 100); }
    const last = slice.at(-1);
    return { label, bars: slice.length, from: slice[0]?.time, through: last?.time, startingEquityUsd: capital, endingEquityUsd: last?.equity ?? capital, netPnlUsd: (last?.equity ?? capital) - capital, closeMarkDrawdownPct: dd, feesPaidUsd: (last?.feesPaid ?? 0) - (before?.feesPaid ?? 0), endingUnrealizedUsd: last?.unrealized ?? 0, carryPositions: true, optimization: "NONE" };
  });
}

function reconstructClosedCurve(run: any, candles: Record<string, Candle[]>) {
  const capital = 100 * run.pairs.length, rate = run.cost.feePct / 100;
  let cash = capital, cost = 0, reserved = 0, fees = 0, realized = 0;
  const qty: Record<string, number> = Object.fromEntries(run.pairs.map((p: string) => [p, 0]));
  const byBar = new Map<number, any[]>();
  for (const e of run.fillsAndDecisions) { const list = byBar.get(e.bar) ?? []; list.push(e); byBar.set(e.bar, list); }
  const cancellations = new Map<number, number>();
  for (const order of run.orders.filter((o: any) => o.side === "BUY" && o.status === "cancelled_confirmed_proxy")) {
    const exit = run.orders.find((o: any) => o.side === "SELL" && o.cycleId === order.cycleId);
    if (!exit) throw new Error("cancel_without_exit_intent");
    const bar = Math.floor(exit.createdSeq / (4 * run.pairs.length));
    cancellations.set(bar, (cancellations.get(bar) ?? 0) + order.remaining);
  }
  const rows: number[][] = [];
  for (let i = 0; i < candles[run.pairs[0]].length; i++) {
    for (const e of byBar.get(i) ?? []) {
      if (e.type === "reserved") reserved += e.amount;
      if (e.type !== "fill") continue;
      fees += e.fee;
      if (e.side === "BUY") { cash -= e.cost; qty[e.pair] += e.qty; cost += e.cost; reserved -= e.cost; }
      else { cash += e.qty * e.price - e.fee; realized += e.qty * e.price - e.fee - e.cost; qty[e.pair] -= e.qty; cost -= e.cost; if (Math.abs(qty[e.pair]) < 1e-12) qty[e.pair] = 0; }
    }
    reserved -= cancellations.get(i) ?? 0;
    const netMark = run.pairs.reduce((sum: number, pair: string) => sum + qty[pair] * candles[pair][i].close * (1 - rate), 0);
    rows.push([candles[run.pairs[0]][i].time + HOUR, cash + netMark, cash, reserved, cost, realized, netMark - cost, fees]);
  }
  const last = rows.at(-1)!;
  for (const [actual, expected] of [[last[1], run.summary.equityAtEndUsd], [last[2], run.summary.cashAtEndUsd], [last[3], run.summary.reservedAtEndUsd], [last[4], run.summary.costExposureAtEndUsd], [last[7], run.summary.feesPaidUsd], [last[5], run.summary.realizedPnlUsd], [last[6], run.summary.unrealizedPnlUsd]]) if (Math.abs(actual - expected) > 1e-6) throw new Error("independent_ledger_curve_mismatch");
  if (run.equity) for (let i = 0; i < rows.length; i++) for (const k of [1, 2, 3, 4, 5, 6, 7]) if (Math.abs(rows[i][k] - run.equity[i][k]) > 1e-6) throw new Error("independent_primary_curve_mismatch");
  return rows;
}

function runPublicAttribution() {
  const bytes = fs.readFileSync("AUDITORIAS/TANGO_7457906744/P2_REMOTE_RUNS/49540563305/public-proxy-report.json.gz");
  if (digest(bytes) !== "414c8cbdba4ccccdacbedb2d7b0fe22e04f2ea760807a163e82fa0bafc107114") throw new Error("frozen_result_digest_mismatch");
  const report = JSON.parse(gunzipSync(bytes).toString("utf8"));
  const inputs = auditP1Inputs();
  const groups: any[] = [], provenance: any[] = [];
  offlineReplay(() => {
    for (const dataset of report.datasets) {
      const btc = inputs.find(d => d.metadata.source === dataset.source && d.metadata.asset === "BTC")!;
      const eth = inputs.find(d => d.metadata.source === dataset.source && d.metadata.asset === "ETH")!;
      const emap = new Map(eth.closed.map(c => [c.time, c]));
      const B = btc.closed.filter(c => emap.has(c.time)), E = B.map(c => emap.get(c.time)!);
      const candles: Record<string, Candle[]> = { "BTC/USD": B, "ETH/USD": E };
      const labels = Object.fromEntries(Object.entries(candles).map(([pair, c]) => [pair, buildReplayRegimeFrames(pair, c)]));
      const frames = Object.fromEntries(Object.entries(candles).map(([pair, c]) => [pair, buildReplayFrames(pair, c, B)]));
      provenance.push({ source: dataset.source, classifierBlob: "568eec86395e938de14a34dbad4984ba30db6ee1", labelsHash: digest(JSON.stringify(labels)), counts: Object.fromEntries(Object.entries(labels).map(([pair, list]) => [pair, list.reduce((counts: Record<string, number>, l) => { counts[l.regime] = (counts[l.regime] ?? 0) + 1; return counts; }, {})])), note: "previous200closed, VWAP24h and ATR14 real helpers; reconstructed public context, not saved operational state" });
      for (const run of report.results.filter((r: any) => r.sourceId === dataset.sourceId)) {
        const curve = reconstructClosedCurve(run, candles);
        const marketPair = run.pairs.length === 1 ? run.pairs[0] : "BTC/USD";
        const buckets: Record<string, any> = {};
        let previous = 100 * run.pairs.length, previousFees = 0, previousLabel = "", peak = previous;
        for (let i = 0; i < curve.length; i++) {
          const row = curve[i], label = labels[marketPair][i].regime;
          if (i >= 200) {
            const b = buckets[label] ??= { bars: 0, pnlUsd: 0, feesUsd: 0, costSum: 0, immobilizedSum: 0, exposedBars: 0, contiguousBlocks: 0, maxContiguousCloseDrawdownPct: 0 };
            if (label !== previousLabel) { peak = previous; b.contiguousBlocks++; }
            peak = Math.max(peak, row[1]);
            b.maxContiguousCloseDrawdownPct = Math.max(b.maxContiguousCloseDrawdownPct, (peak - row[1]) / peak * 100);
            b.bars++; b.pnlUsd += row[1] - previous; b.feesUsd += row[7] - previousFees; b.costSum += row[4]; b.immobilizedSum += row[4] + row[3]; b.exposedBars += row[4] > EPS ? 1 : 0;
          }
          previous = row[1]; previousFees = row[7]; previousLabel = label;
        }
        const sum = Object.values(buckets).reduce((s, b) => s + b.pnlUsd, 0);
        if (Math.abs(sum - run.summary.totalPnlUsd) > 1e-6) throw new Error("regime_equity_attribution_mismatch");
        for (const b of Object.values(buckets)) { b.avgCostUsd = b.costSum / b.bars; b.avgImmobilizedUsd = b.immobilizedSum / b.bars; b.exposurePct = b.exposedBars / b.bars * 100; delete b.costSum; delete b.immobilizedSum; }
        const baseline = report.results.find((r: any) => r.sourceId === run.sourceId && r.cost.name === run.cost.name && r.path === run.path && JSON.stringify(r.pairs) === JSON.stringify(run.pairs) && r.arm === "A0_PROXY");
        const avoided = { closedWins: 0, closedLosses: 0, open: 0, baselineNetOutcomeUsd: 0 };
        for (const cycle of baseline.cycles) {
          const order = baseline.orders.find((o: any) => o.cycleId === cycle.id && o.side === "BUY" && o.level === 0);
          if (!order || frames[cycle.pair][order.createdBar]?.pass[run.arm as typeof P2_ARMS[number]]) continue;
          const outcome = cycle.exitTime != null ? cycle.realized : cycle.realized + cycle.qty * candles[cycle.pair].at(-1)!.close * (1 - run.cost.feePct / 100) - cycle.cost;
          if (cycle.exitTime == null) avoided.open++; else if (outcome > 0) avoided.closedWins++; else avoided.closedLosses++;
          avoided.baselineNetOutcomeUsd += outcome;
        }
        groups.push({ source: dataset.source, arm: run.arm, pairs: run.pairs, path: run.path, cost: run.cost, independentCurveSha256: digest(JSON.stringify(curve)), marketLabelFrom: marketPair, regimes: buckets, avoidedExecutedBaselineCohorts: avoided, cohortLimit: "baseline-wallet counterfactual diagnostic, not guaranteed candidate opportunity", executionTraceEqualToA0: digest(JSON.stringify(run.fillsAndDecisions)) === digest(JSON.stringify(baseline.fillsAndDecisions)), signals: run.signalComparison });
      }
    }
  });
  const analysis = JSON.stringify({ kind: "P2_EXISTING_IDCA_REGIME_ATTRIBUTION_NO_BACKTEST_RERUN", economicReportSha256: "158d6208657b277ab821daf82115921f113058b424904d563bb704d430728baa", provenance, groups, limits: ["all288 close curves independently reconciled from existing fills; primary72 checked bar-by-bar against preserved curves, no signal/execution rerun", "contiguous close-mark DD, not synthetic stitching", "inferred existing classifier, not actual persisted historical context"] });
  console.log("P2_ANALYSIS_SHA256=" + digest(analysis));
  const encoded = gzipSync(analysis, { level: 9 }).toString("base64");
  for (let i = 0; i < encoded.length; i += 16000) console.log("P2_ANALYSIS_CHUNK=" + i / 16000 + ":" + encoded.slice(i, i + 16000));
}

function main() {
  if (process.argv.includes("--p2-attribute")) return runPublicAttribution();
  if (!process.argv.includes("--p2-frozen")) throw new Error("explicit_p2_frozen_required_old_confounded_variant_cli_disabled");
  const protocolPath = "AUDITORIAS/NEXA_INTEGRAL_2026-11-27/REPLAY_CAUSAL_MANIFEST_P2.json";
  const protocolBytes = fs.readFileSync(protocolPath);
  const protocol = JSON.parse(protocolBytes.toString("utf8"));
  const inputs = auditP1Inputs();
  for (const input of inputs) {
    const frozen = protocol.inputs.find((i: any) => i.path === input.metadata.path);
    if (frozen?.sha256 !== input.metadata.byteSha256) throw new Error("frozen_public_input_changed");
  }
  if (JSON.stringify(protocol.arms) !== JSON.stringify(P2_ARMS)) throw new Error("frozen_arm_catalog_changed");
  const results: any[] = [], datasets: any[] = [];
  offlineReplay(() => {
    for (const source of ["bitstamp", "kraken"]) {
      const btc = inputs.find(d => d.metadata.source === source && d.metadata.asset === "BTC")!;
      const eth = inputs.find(d => d.metadata.source === source && d.metadata.asset === "ETH")!;
      const ethMap = new Map(eth.closed.map(c => [c.time, c]));
      const B = btc.closed.filter(c => ethMap.has(c.time));
      const E = B.map(c => ethMap.get(c.time)!);
      if (B.length <= 200) throw new Error("insufficient_common_warmup");
      const prices: Record<string, Candle[]> = { "BTC/USD": B, "ETH/USD": E };
      const frames = { "BTC/USD": buildReplayFrames("BTC/USD", B, B), "ETH/USD": buildReplayFrames("ETH/USD", E, B) };
      const sourceId = digest(JSON.stringify({ btc: btc.metadata.closedCandleSha256, eth: eth.metadata.closedCandleSha256, commonTimes: B.map(c => c.time) }));
      const monthly = [];
      for (let i = 200; i < B.length; i += 720) {
        const end = Math.min(i + 719, B.length - 1);
        monthly.push({ from: B[i].time, through: B[end].time + HOUR, bars: end - i + 1, btcReturnPct: (B[end].close / B[i].open - 1) * 100, ethReturnPct: (E[end].close / E[i].open - 1) * 100, kind: "DESCRIPTIVE_RETURN_WINDOW_NOT_FORMAL_REGIME_DETECTOR" });
      }
      datasets.push({ source, sourceId, inputs: [btc.metadata, eth.metadata], commonClosedBars: B.length, droppedUnaligned: btc.closed.length + eth.closed.length - 2 * B.length, warmup: 200, windows: monthly, regimeLimit: "Observed returns only; no invented historical market-context state or certified bull/bear/sideways classification" });
      for (const cost of protocol.scenarios) for (const path of ["low_high", "high_low"] as const) for (const arm of P2_ARMS) for (const pairs of [["BTC/USD"], ["ETH/USD"], ["BTC/USD", "ETH/USD"]]) {
        const cfg = { ...VARIANTS.A0_legacy, takeProfitPct: 4, trailingPct: 1.5, feePct: cost.feePct };
        const signals = Object.fromEntries(pairs.map(pair => [pair, frames[pair as keyof typeof frames].map(f => f?.pass[arm] ?? false)]));
        const scope = { sourceId, protocol: digest(protocolBytes), cost, path, arm, pairs };
        const initial = 100 * pairs.length;
        const options = { scopeId: digest(JSON.stringify(scope)), signals, initialCashUsd: initial, perPairLimitUsd: 100, moduleLimitUsd: initial, slippageBps: cost.slippageBps, path, cooldownHours: 24, warmup: 200, trailingActivationPct: 3.5 };
        const replay = new CycleReplayLedger(cfg, pairs, options).run(Object.fromEntries(pairs.map(pair => [pair, prices[pair]])));
        const signalComparison = Object.fromEntries(pairs.map(pair => {
          const rows = frames[pair as keyof typeof frames].filter(f => f != null);
          return [pair, { rawBaseline: rows.filter(f => f.pass.A0_PROXY).length, rawCandidate: rows.filter(f => f.pass[arm]).length, avoided: rows.filter(f => f.pass.A0_PROXY && !f.pass[arm]).length, added: rows.filter(f => !f.pass.A0_PROXY && f.pass[arm]).length, kind: "raw_signal_sets_before_capital_cycle_cooldown_gates" }];
        }));
        results.push({ ...scope, summary: replay.summary, chronological: economicWindows(replay.equity, initial, 200), signalComparison, cycles: replay.cycles, fillsAndDecisions: replay.events, orders: replay.orders, equitySha256: digest(JSON.stringify(replay.equity)), equity: cost.name === "old_cost_optimistic" ? replay.equity.map(r => [r.time, r.equity, r.cash, r.reserved, r.costExposure, r.realized, r.unrealized, r.feesPaid]) : undefined, stateHash: replay.stateHash });
      }
    }
  });
  const report = { kind: "P2_PUBLIC_REFERENCE_FULL_PAPER_CYCLE_PROXY_NOT_REAL_PROFITABILITY", protocolSha256: digest(protocolBytes), A0_REAL: "BLOQUEADO_DATOS", initialPositions: "flat synthetic; no operational snapshot", clocks: "deterministic event ordinal, bar-bound timestamps", seed: 12345, randomness: "NONE", optimization: "NONE", datasets, results, limits: protocol.coverageLimits };
  const text = JSON.stringify(report);
  const zipped = gzipSync(text, { level: 9 });
  const encoded = zipped.toString("base64");
  console.log("P2_REPORT_SHA256=" + digest(text));
  console.log("P2_GZIP_SHA256=" + digest(zipped));
  console.log("P2_REPORT_RUNS=" + results.length);
  for (let i = 0; i < encoded.length; i += 16000) console.log("P2_REPORT_CHUNK=" + i / 16000 + ":" + encoded.slice(i, i + 16000));
}

if (process.argv[1] && process.argv[1].includes("idca_cycle_replay")) main();
