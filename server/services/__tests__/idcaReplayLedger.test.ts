import { describe, expect, it } from "vitest";
import { CycleReplayLedger } from "../../../scripts/idca_cycle_replay";
import { HOUR } from "../../../scripts/idca_replay_data";

const start = 1_700_002_800_000;
const c = (i: number, open: number, high = open, low = open, close = open) => ({ time: start + i * HOUR, open, high, low, close, volume: 100 });
const bars = [c(0, 100), c(1, 100, 101, 89, 90), c(2, 80, 81, 75, 78), c(3, 76, 77, 70, 72)];
const cfg = { entryDipPct: 3, referenceWindowCandles: 1, safetyDipStepsPct: [], sizeWeightsPct: [100], capitalPerCycleUsd: 100, takeProfitPct: 40, trailingPct: 1, feePct: 0, maxLevels: 1 };
const signal = { "BTC/USD": [false, true, false, false] };
const options = { signals: signal, scopeId: "synthetic-test" };
const data = { "BTC/USD": bars };

describe("P2 offline ledger financial invariants", () => {
  it("retains risk for a partial BUY rather than pretending full execution", () => {
    const b = new CycleReplayLedger(cfg, ["BTC/USD"], { ...options, fillFraction: 0.5, stopAfterBar: 2 });
    const r = b.run(data);
    expect(r.summary.costExposureAtEndUsd).toBe(50);
    expect(r.summary.reservedAtEndUsd).toBe(50);
    expect(r.cycles[0].qty).toBeCloseTo(50 / 80);
  });
  it("known rejection releases exact reservation and creates no inventory", () => {
    const r = new CycleReplayLedger(cfg, ["BTC/USD"], { ...options, rejectBuyOrders: [1] }).run(data);
    expect(r.summary.fillCount).toBe(0);
    expect(r.summary.reservedAtEndUsd).toBe(0);
    expect(r.summary.openCyclesAtEnd).toBe(0);
    expect(r.summary.cashAtEndUsd).toBe(100);
  });
  it("unknown fee is held, not treated as confirmed zero", () => {
    const r = new CycleReplayLedger(cfg, ["BTC/USD"], { ...options, feesKnown: false }).run(data);
    expect(r.summary.reservedAtEndUsd).toBe(100);
    expect(r.summary.fillCount).toBe(0);
    expect(r.summary.totalPnlUsd).toBeNull();
    expect(r.summary.feesQuality).toContain("UNKNOWN");
  });
  it("fee-inclusive budget and estimated liquidation fee reconcile independently", () => {
    const flat = { "BTC/USD": [0, 1, 2, 3].map(i => c(i, 100)) };
    const r = new CycleReplayLedger({ ...cfg, feePct: 1 }, ["BTC/USD"], options).run(flat);
    expect(r.cycles[0].qty).toBeCloseTo(100 / 1.01 / 100, 10);
    expect(r.summary.feesPaidUsd).toBeCloseTo(100 - 100 / 1.01, 10);
    expect(r.summary.unrealizedPnlUsd).toBeCloseTo(100 / 1.01 * 0.99 - 100, 10);
    expect(r.summary.realizedPnlUsd).toBe(0);
  });
  it("gaps freeze unresolved remaining without invented fills or releasing cash", () => {
    const gap = bars.map((b, i) => i < 3 ? b : { ...b, time: b.time + HOUR });
    const r = new CycleReplayLedger(cfg, ["BTC/USD"], { ...options, fillFraction: 0.5 }).run({ "BTC/USD": gap });
    expect(r.summary.fillCount).toBe(1);
    expect(r.summary.reservedAtEndUsd).toBe(50);
    expect(r.summary.censoredPairs).toEqual(["BTC/USD"]);
  });
  it("replay of processed events cannot spend or realize twice", () => {
    const b = new CycleReplayLedger(cfg, ["BTC/USD"], options);
    const a = b.run(data), again = b.run(data);
    expect(again.stateHash).toBe(a.stateHash);
    expect(again.events).toEqual(a.events);
  });
  it("restart serializes inventory, reservations, source-policy state and cursor", () => {
    const full = new CycleReplayLedger(cfg, ["BTC/USD"], options).run(data);
    const prefix = new CycleReplayLedger(cfg, ["BTC/USD"], { ...options, stopAfterBar: 2 }); prefix.run(data);
    const restored = new CycleReplayLedger(cfg, ["BTC/USD"], options).restore(prefix.snapshot()).run(data);
    expect(restored.stateHash).toBe(full.stateHash);
    expect(restored.events).toEqual(full.events);
    expect(() => new CycleReplayLedger(cfg, ["BTC/USD"], { ...options, scopeId: "wrong" }).restore(prefix.snapshot())).toThrow("scope_or_config");
  });
  it("module and pair limits include simultaneous BTC/ETH reservations", () => {
    const conf = { ...cfg, maxLevels: 3, safetyDipStepsPct: [3, 3], sizeWeightsPct: [50, 30, 20] };
    const b = new CycleReplayLedger(conf, ["BTC/USD", "ETH/USD"], { initialCashUsd: 100, moduleLimitUsd: 100, perPairLimitUsd: 75, signals: { ...signal, "ETH/USD": signal["BTC/USD"] } });
    b.run({ ...data, "ETH/USD": bars });
    expect(b.used() + b.reserved()).toBeLessThanOrEqual(100);
    for (const p of b.pairs) expect(b.used(p) + b.reserved(p)).toBeLessThanOrEqual(75);
    expect(b.cash - b.reserved()).toBeGreaterThanOrEqual(0);
  });
  it("adverse slippage reduces net equity at identical assumed liquidity", () => {
    const a = new CycleReplayLedger(cfg, ["BTC/USD"], options).run(data);
    const b = new CycleReplayLedger(cfg, ["BTC/USD"], { ...options, slippageBps: 10 }).run(data);
    expect(b.summary.totalPnlUsd!).toBeLessThan(a.summary.totalPnlUsd!);
  });
  it("HL versus LH cannot retrospectively assign the favorable drawdown", () => {
    const d = { "BTC/USD": [c(0, 100), c(1, 100, 101, 89, 90), c(2, 100, 110, 90, 100)] };
    const conf = { ...cfg, takeProfitPct: 4 };
    const a = new CycleReplayLedger(conf, ["BTC/USD"], { ...options, path: "low_high" }).run(d);
    const b = new CycleReplayLedger(conf, ["BTC/USD"], { ...options, path: "high_low" }).run(d);
    expect(a.cycles[0].maePct).toBeLessThan(b.cycles[0].maePct);
  });
  it("gap through previously armed protection sells at open, never old stop", () => {
    const d = { "BTC/USD": [c(0, 100), c(1, 100, 101, 89, 90), c(2, 100, 103.8, 100, 103.5), c(3, 80, 82, 79, 80)] };
    const r = new CycleReplayLedger({ ...cfg, takeProfitPct: 10 }, ["BTC/USD"], { ...options, trailingActivationPct: 3 }).run(d);
    expect(r.events.find(e => e.type === "fill" && e.side === "SELL").price).toBe(80);
  });
  it("partial SELL consumes actual FIFO lot costs and reconciles final cash", () => {
    const conf = { ...cfg, maxLevels: 3, sizeWeightsPct: [50, 30, 20], safetyDipStepsPct: [3, 3] };
    const d = { "BTC/USD": [c(0, 100), c(1, 100, 101, 89, 90), c(2, 100, 101, 95, 99), c(3, 100)] };
    const b = new CycleReplayLedger(conf, ["BTC/USD"], { ...options, stopAfterBar: 2 });
    b.run(d); b.sell("BTC/USD", "fixture_fifo"); b.options.fillFraction = 0.5; delete b.options.stopAfterBar;
    const r = b.run(d), sales = r.events.filter(e => e.type === "fill" && e.side === "SELL");
    expect(sales).toHaveLength(2);
    expect(sales[0].cost).toBeCloseTo(sales[0].qty * 100, 10);
    expect(sales.reduce((s, f) => s + f.cost, 0)).toBeCloseTo(80, 10);
    expect(r.summary.costExposureAtEndUsd).toBe(0);
    expect(r.summary.cashAtEndUsd - 100).toBeCloseTo(r.summary.realizedPnlUsd, 10);
  });
  it("future prices cannot alter an earlier execution/reservation prefix", () => {
    const a = { "BTC/USD": [...bars, c(4, 90, 110, 85, 100)] };
    const b = { "BTC/USD": [...bars, c(4, 180, 220, 170, 200)] };
    const left = new CycleReplayLedger(cfg, ["BTC/USD"], options).run(a);
    const right = new CycleReplayLedger(cfg, ["BTC/USD"], options).run(b);
    expect(left.events.filter(e => e.sequence < 16)).toEqual(right.events.filter(e => e.sequence < 16));
  });
  it("an old protective gap stop wins before completing an unfinished BUY", () => {
    const d = { "BTC/USD": [c(0, 100), c(1, 100, 101, 89, 90), c(2, 100), c(3, 80)] };
    const r = new CycleReplayLedger(cfg, ["BTC/USD"], { ...options, fillFraction: 0.5 }).run(d);
    expect(r.events.filter(e => e.type === "fill" && e.side === "BUY")).toHaveLength(1);
    expect(r.summary.openCyclesAtEnd).toBe(0);
    expect(r.summary.reservedAtEndUsd).toBe(0);
    expect(r.summary.cashAtEndUsd).toBe(90);
  });
  it("partial safety remains one triggered venue order and replay cannot duplicate it", () => {
    const conf = { ...cfg, maxLevels: 3, sizeWeightsPct: [50, 30, 20], safetyDipStepsPct: [3, 3] };
    const d = { "BTC/USD": [c(0, 100), c(1, 100, 101, 89, 90), c(2, 100, 101, 98, 100), c(3, 96, 100, 95, 99)] };
    const b = new CycleReplayLedger(conf, ["BTC/USD"], { ...options, stopAfterBar: 2 }); b.run(d);
    b.options.fillFraction = 0.5; delete b.options.stopAfterBar;
    const result = b.run(d);
    const order = result.orders.find((o: { side: string; level: number }) => o.side === "BUY" && o.level === 1);
    expect(result.events.filter(e => e.type === "fill" && e.orderId === order.id)).toHaveLength(2);
    expect(order.remaining).toBe(0);
    expect(result.summary.costExposureAtEndUsd).toBe(80);
    expect(result.summary.reservedAtEndUsd).toBe(20);
    expect(b.run(d).stateHash).toBe(result.stateHash);
  });
});
