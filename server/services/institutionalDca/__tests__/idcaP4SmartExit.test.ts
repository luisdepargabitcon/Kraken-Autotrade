// P4 — IDCA candidate exit policy (SMART EXIT + intelligent exits) tests.
// Pure-policy tests use no DB/network; manager tests mock MarketContextService.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { evaluateIdcaCandidateExit, resolveIdcaExitPolicy, assessCandidateCandles, resetIdcaCandidateExitState } from "../IdcaSmartExitPolicy";
import type { TimestampedCandle } from "../IdcaSmartLayer";

const HOUR = 3_600_000;
const NOW = 1_760_000_000_000; // fixed clock
function candles(closes: number[], opts: { highs?: number[]; vols?: number[] } = {}, endMs = NOW): TimestampedCandle[] {
  return closes.map((c, i) => ({
    time: endMs - (closes.length - i) * HOUR,
    open: c, high: opts.highs?.[i] ?? c * 1.005, low: c * 0.995, close: c, volume: opts.vols?.[i] ?? 100,
  }));
}
function cycle(over: any = {}): any {
  return {
    id: 77, pair: "BTC/USD", mode: "simulation", status: "active",
    avgEntryPrice: "100.00000000", currentPrice: "104.00000000",
    totalQuantity: "0.5", capitalUsedUsd: "50",
    unrealizedPnlPct: "4.0", buyCount: 1,
    startedAt: new Date(NOW - 72 * HOUR),
    ...over,
  };
}
const ASSET: any = {
  breakevenEnabled: true, protectionActivationPct: "1.00", beNetBufferPct: "0.30",
  takeProfitPct: "4.00", dynamicTakeProfit: true,
  trailingActivationPct: "3.50", trailingMarginPct: "1.50",
};
const CTX: any = { currentPrice: 104, atrPct: 2.0, dataQuality: "good", pair: "BTC/USD" };
function gcfg(exitPolicy: any): any {
  return { entryUiJson: { exitPolicy } };
}
// Fully-parameterized candidate policy — every executable variant declares its
// explicit economic contract (no invented defaults).
const SMART_CFG = {
  exitScoreThresholdBase: 2, regimeThresholds: { TREND: 3, CHOP: 2, VOLATILE: 3 },
  confirmationCycles: 2, feeBandPct: 0.5, minPositionAgeSec: 0,
};
const CAND = {
  enabled: true, version: "idca_exit_v4_candidate",
  smartExitEnabled: true, smartExit: SMART_CFG,
  adaptiveTrailingEnabled: true, trailingAtrMinPct: 0.5, trailingAtrMaxPct: 4,
  chandelierEnabled: true, chandelierLookback: 14, chandelierAtrMult: 3,
  profitLockEnabled: true, profitLockStartPct: 4, profitLockLockPct: 60,
  momentumExitEnabled: true, momentumLookback: 5,
  marketStructureExitEnabled: true, structureLookback: 20,
};
// Bearish reversal candles: sustained rise then sharp drop → ema10<ema20 and
// MACD bearish → score ≥3 via the real engine across all regimes below.
const BEARISH = [...Array.from({ length: 30 }, (_, i) => 100 + i), 126, 122, 118, 113, 108];
const UID = { n: 900 };
function freshCycle(over: any = {}): any { return cycle({ id: ++UID.n, ...over }); }

describe("resolveIdcaExitPolicy", () => {
  it("defaults to legacy when nothing configured", () => {
    const r = resolveIdcaExitPolicy({ entryUiJson: null } as any, "simulation");
    expect(r.effective).toBe("legacy");
    expect(r.version).toBe("legacy");
  });
  it("candidate only when explicitly enabled AND simulation", () => {
    expect(resolveIdcaExitPolicy(gcfg(CAND), "simulation").effective).toBe("candidate");
  });
  it("live stays legacy even when candidate requested (REAL isolation)", () => {
    for (const m of ["live", "disabled", "bogus"]) {
      const r = resolveIdcaExitPolicy(gcfg(CAND), m);
      expect(r.effective).toBe("legacy");
      expect(r.reasons).toContain("candidate_only_simulation");
    }
  });
  it("enabled=true but missing/legacy version stays legacy", () => {
    expect(resolveIdcaExitPolicy(gcfg({ enabled: true, version: "legacy" }), "simulation").effective).toBe("legacy");
    expect(resolveIdcaExitPolicy(gcfg({ enabled: true }), "simulation").effective).toBe("legacy");
  });
  it("orderFlow requested is flagged unavailable (no invented data)", () => {
    const r = resolveIdcaExitPolicy(gcfg({ ...CAND, orderFlowExitEnabled: true }), "simulation");
    expect(r.reasons).toContain("order_flow_reliable_source_unavailable");
  });
});

describe("assessCandidateCandles — data quality", () => {
  it("drops invalid OHLC, duplicates and open candles; reports counts", () => {
    const cd = candles(Array.from({ length: 40 }, (_, i) => 100 + i * 0.1));
    cd[0] = { ...cd[0], high: cd[0].low - 1 }; // invalid OHLC at series start (no gap)
    cd.push({ ...cd[10] }); // duplicate timestamp
    cd.push({ time: NOW - 1000, open: 200, high: 200, low: 200, close: 200, volume: 1 }); // open
    const { candles: out, quality } = assessCandidateCandles(cd, NOW);
    expect(quality.droppedInvalid).toBe(1);
    expect(quality.duplicateDropped).toBe(1);
    expect(quality.count).toBe(39);
    expect(quality.sufficient).toBe(true);
    expect(out.every((c, i) => i === 0 || c.time > out[i - 1].time)).toBe(true);
  });
  it("flags stale and gapped series as insufficient for discretionary decisions", () => {
    const stale = assessCandidateCandles(candles(BEARISH, {}, NOW - 5 * HOUR), NOW).quality;
    expect(stale.sufficient).toBe(false);
    expect(stale.reason).toBe("stale_candles");
    const gapped = candles(BEARISH); gapped[20] = { ...gapped[20], time: gapped[20].time + 10 * HOUR };
    const g = assessCandidateCandles(gapped, NOW + 10 * HOUR).quality;
    expect(g.gapCount).toBeGreaterThan(0);
    expect(g.sufficient).toBe(false);
  });
});

describe("evaluateIdcaCandidateExit — guards & policy contract", () => {
  it("returns null in legacy and in live mode", () => {
    expect(evaluateIdcaCandidateExit({ cycle: cycle(), assetConfig: ASSET, globalConfig: gcfg(null), currentPrice: 104, context: CTX })).toBeNull();
    expect(evaluateIdcaCandidateExit({ cycle: cycle({ mode: "live" }), assetConfig: ASSET, globalConfig: gcfg(CAND), currentPrice: 104, context: CTX })).toBeNull();
  });
  it("candidate enabled: benign price → advisory shouldExit=false", () => {
    const d = evaluateIdcaCandidateExit({ cycle: freshCycle(), assetConfig: ASSET, globalConfig: gcfg(CAND), currentPrice: 104, context: CTX, nowMs: NOW });
    expect(d).not.toBeNull();
    expect(d!.shouldExit).toBe(false);
    expect(d!.diagnostics.effectivePolicy).toBe("candidate");
  });
  it("discretionary variants without explicit params stay advisory (no invented economics)", () => {
    const pol = { enabled: true, version: "idca_exit_v4_candidate", adaptiveTrailingEnabled: true, chandelierEnabled: true, profitLockEnabled: true };
    const c = freshCycle({ highestPriceAfterTp: "112.00000000", trailingActiveAt: new Date(NOW - HOUR) });
    const d = evaluateIdcaCandidateExit({ cycle: c, assetConfig: ASSET, globalConfig: gcfg(pol), currentPrice: 108, context: { ...CTX, currentPrice: 108 }, candles: candles(BEARISH), nowMs: NOW });
    expect(d!.shouldExit).toBe(false);
    const notes = d!.diagnostics.advisory as string[];
    expect(notes).toContain("adaptive_trailing_missing_params");
    expect(notes).toContain("chandelier_missing_params");
    expect(notes).toContain("profit_lock_missing_params");
  });
  it("break-even floor is NOT computed when breakevenEnabled=false", () => {
    const d = evaluateIdcaCandidateExit({
      cycle: freshCycle({ protectionArmedAt: new Date(NOW - HOUR), protectionStopPrice: "100.30000000" }),
      assetConfig: { ...ASSET, breakevenEnabled: false }, globalConfig: gcfg(CAND),
      currentPrice: 100.2, context: { ...CTX, currentPrice: 100.2 }, nowMs: NOW,
    });
    const floors = d!.diagnostics.activeFloors as { name: string }[];
    expect(floors.some(f => f.name === "candidate_net_break_even")).toBe(false);
  });
});

describe("evaluateIdcaCandidateExit — consolidated protective floor", () => {
  const PROT = { enabled: true, version: "idca_exit_v4_candidate", adaptiveTrailingEnabled: true, trailingAtrMinPct: 0.5, trailingAtrMaxPct: 4, chandelierEnabled: true, chandelierLookback: 14, chandelierAtrMult: 3, profitLockEnabled: true, profitLockStartPct: 4, profitLockLockPct: 60 };
  it("net break-even: armed cycle, price returns to durable stop → break_even", () => {
    const c = freshCycle({ protectionArmedAt: new Date(NOW - 3600e3), protectionStopPrice: "100.30000000" });
    const d = evaluateIdcaCandidateExit({ cycle: c, assetConfig: ASSET, globalConfig: gcfg(PROT), currentPrice: 100.2, context: { ...CTX, currentPrice: 100.2 }, nowMs: NOW });
    expect(d!.shouldExit).toBe(true);
    expect(d!.exitType).toBe("break_even");
    expect(d!.triggeredBy).toBe("candidate_net_break_even");
  });
  it("unarmed cycle at same low price → floor does NOT fire", () => {
    const d = evaluateIdcaCandidateExit({ cycle: freshCycle(), assetConfig: ASSET, globalConfig: gcfg(PROT), currentPrice: 100.2, context: { ...CTX, currentPrice: 100.2 }, nowMs: NOW });
    expect(d!.shouldExit).toBe(false);
  });
  it("adaptive trailing: armed high-water, price below adaptive stop → trailing", () => {
    const c = freshCycle({ highestPriceAfterTp: "110.00000000" }); // peak +10% ≥ activation
    const adaptiveOnly = { ...PROT, chandelierEnabled: false, profitLockEnabled: false };
    const d = evaluateIdcaCandidateExit({
      cycle: c, assetConfig: ASSET, globalConfig: gcfg(adaptiveOnly),
      currentPrice: 108.0, context: { ...CTX, currentPrice: 108, atrPct: 3.0 },
      candles: candles(BEARISH), nowMs: NOW,
    });
    expect(d!.shouldExit).toBe(true);
    expect(d!.exitType).toBe("trailing");
    expect(d!.triggeredBy).toBe("candidate_adaptive_trailing");
  });
  it("chandelier: dominant floor is named when chandelier exceeds adaptive stop", () => {
    // Rising highs; current price pulls under chandelier but above adaptive stop.
    const cl = Array.from({ length: 40 }, (_, i) => 95 + i * 0.5);
    const highs = cl.map(c => c * 1.03); // high ATR → chandelier far below
    const pol = { ...PROT, trailingAtrMinPct: 1.5, trailingAtrMaxPct: 1.5, chandelierAtrMult: 0.6 };
    const c = freshCycle({ highestPriceAfterTp: "114.00000000" });
    const d = evaluateIdcaCandidateExit({
      cycle: c, assetConfig: ASSET, globalConfig: gcfg(pol),
      currentPrice: 113.0, context: { ...CTX, currentPrice: 113 },
      candles: candles(cl, { highs }), nowMs: NOW,
    });
    expect(d!.diagnostics.chandelierStop).not.toBeNull();
    expect(d!.shouldExit).toBe(true);
    expect(d!.triggeredBy).toBe("candidate_chandelier_exit");
  });
  it("profit lock: peak ≥ start, price under lock floor", () => {
    const c = freshCycle({ highestPriceAfterTp: "110.00000000" }); // peak +10% → lock 6% → floor 106
    const d = evaluateIdcaCandidateExit({
      cycle: c, assetConfig: ASSET, globalConfig: gcfg({ ...PROT, adaptiveTrailingEnabled: false, chandelierEnabled: false }),
      currentPrice: 105.0, context: { ...CTX, currentPrice: 105 }, nowMs: NOW,
    });
    expect(d!.shouldExit).toBe(true);
    expect(d!.triggeredBy).toBe("candidate_profit_lock");
  });
  it("protective floor is monotonic for the same cost basis; resets on new buys", () => {
    const c = freshCycle({ highestPriceAfterTp: "110.00000000" });
    const cd = candles(BEARISH);
    const first = evaluateIdcaCandidateExit({ cycle: c, assetConfig: ASSET, globalConfig: gcfg(PROT), currentPrice: 112, context: { ...CTX, atrPct: 4.0 }, candles: cd, nowMs: NOW });
    const floor1 = first!.diagnostics.effectiveProtectiveFloor as number;
    // Lower ATR context → computed floor would drop, but memory keeps it.
    const second = evaluateIdcaCandidateExit({ cycle: c, assetConfig: ASSET, globalConfig: gcfg(PROT), currentPrice: 112.5, context: { ...CTX, atrPct: 0.5 }, candles: cd, nowMs: NOW });
    expect(second!.diagnostics.effectiveProtectiveFloor as number).toBeGreaterThanOrEqual(floor1);
    // New buy changes cost basis → economic state resets.
    const third = evaluateIdcaCandidateExit({ cycle: { ...c, avgEntryPrice: "108.00000000" }, assetConfig: ASSET, globalConfig: gcfg(PROT), currentPrice: 112.5, context: { ...CTX, atrPct: 0.5 }, candles: cd, nowMs: NOW });
    expect(third!.diagnostics.avgEntryPrice).toBe(108);
  });
});

describe("evaluateIdcaCandidateExit — SMART EXIT via real SmartExitEngine", () => {
  const SMART_ONLY = { enabled: true, version: "idca_exit_v4_candidate", smartExitEnabled: true, smartExit: SMART_CFG };
  it("fires after configured confirmations on distinct observations (score + regime + threshold)", () => {
    const c = freshCycle();
    const cd = candles(BEARISH);
    const first = evaluateIdcaCandidateExit({ cycle: c, assetConfig: ASSET, globalConfig: gcfg(SMART_ONLY), currentPrice: 106, context: { ...CTX, currentPrice: 106 }, candles: cd, nowMs: NOW });
    expect(first!.shouldExit).toBe(false); // confirmation 1/2
    const sx = first!.diagnostics.smartExit as any;
    expect(sx.score).toBeGreaterThan(0);
    expect(sx.confirmationProgress).toBe(1);
    expect(sx.contributions.length).toBeGreaterThan(0);
    // Same tick / same last candle → no double confirmation.
    const same = evaluateIdcaCandidateExit({ cycle: c, assetConfig: ASSET, globalConfig: gcfg(SMART_ONLY), currentPrice: 106, context: { ...CTX, currentPrice: 106 }, candles: cd, nowMs: NOW + 60_000 });
    expect(same!.diagnostics.smartExitStatus).toBe("no_new_observation");
    // New closed candle → second confirmation → exit.
    const cd2 = candles(BEARISH, {}, NOW + 60 * 60_000 + 60_000);
    const second = evaluateIdcaCandidateExit({ cycle: c, assetConfig: ASSET, globalConfig: gcfg(SMART_ONLY), currentPrice: 105, context: { ...CTX, currentPrice: 105 }, candles: cd2, nowMs: NOW + 60 * 60_000 + 60_000 });
    expect(second!.shouldExit).toBe(true);
    expect(second!.exitType).toBe("smart_exit");
    expect(second!.triggeredBy).toBe("candidate_smart_exit");
    const sx2 = second!.diagnostics.smartExit as any;
    expect(sx2.confirmationProgress).toBeGreaterThanOrEqual(2);
    expect(["TREND", "CHOP", "VOLATILE"]).toContain(sx2.regime);
  });
  it("confirmation resets when the signal disappears", () => {
    const c = freshCycle();
    evaluateIdcaCandidateExit({ cycle: c, assetConfig: ASSET, globalConfig: gcfg(SMART_ONLY), currentPrice: 106, context: { ...CTX, currentPrice: 106 }, candles: candles(BEARISH), nowMs: NOW });
    // Bullish observation → score drops below threshold → reset.
    const bull = candles(Array.from({ length: 41 }, (_, i) => 95 + i), {}, NOW + HOUR);
    const d = evaluateIdcaCandidateExit({ cycle: c, assetConfig: ASSET, globalConfig: gcfg(SMART_ONLY), currentPrice: 140, context: { ...CTX, currentPrice: 140 }, candles: bull, nowMs: NOW + HOUR });
    const sx = d!.diagnostics.smartExit as any;
    expect(sx.confirmationProgress).toBeLessThan(2);
  });
  it("fee-band suppression: flat pnl inside band requires stronger score", () => {
    // pnl ≈ -0.19% inside 0.5% band → effective = base(2)+loss(1)=3, fee band → 4.
    // Bearish candles give score 3 (EMA 2 + MACD 1) → below fee-band → suppressed.
    const cfg = { ...SMART_CFG, regimeThresholds: { TREND: 2, CHOP: 2, VOLATILE: 2 }, stagnationMinPnlPct: 0.1 };
    const c = freshCycle({ avgEntryPrice: "106.00000000" });
    const d = evaluateIdcaCandidateExit({ cycle: c, assetConfig: ASSET, globalConfig: gcfg({ ...SMART_ONLY, smartExit: cfg }), currentPrice: 105.8, context: { ...CTX, currentPrice: 105.8 }, candles: candles(BEARISH), nowMs: NOW });
    expect(d!.shouldExit).toBe(false);
    const sx = d!.diagnostics.smartExit as any;
    expect(sx.suppressedByFeeBand).toBe(true);
    expect(sx.threshold).toBeGreaterThan(sx.score);
    expect(d!.diagnostics.smartExitStatus).toBe("suppressed_by_fee_band");
  });
  it("smartExitEnabled without explicit engine config → advisory, never exit", () => {
    const pol = { enabled: true, version: "idca_exit_v4_candidate", smartExitEnabled: true };
    const d = evaluateIdcaCandidateExit({ cycle: freshCycle(), assetConfig: ASSET, globalConfig: gcfg(pol), currentPrice: 104, context: CTX, candles: candles(BEARISH), nowMs: NOW });
    expect(d!.shouldExit).toBe(false);
    expect(d!.diagnostics.smartExitStatus).toBe("config_incomplete");
  });
  it("insufficient candle quality never blocks the protective floor", () => {
    const pol = { ...SMART_ONLY, adaptiveTrailingEnabled: true, trailingAtrMinPct: 0.5, trailingAtrMaxPct: 4 };
    const c = freshCycle({ highestPriceAfterTp: "110.00000000" });
    const stale = candles(BEARISH, {}, NOW - 5 * HOUR);
    const d = evaluateIdcaCandidateExit({ cycle: c, assetConfig: ASSET, globalConfig: gcfg(pol), currentPrice: 108.0, context: { ...CTX, currentPrice: 108, atrPct: 3.0 }, candles: stale, nowMs: NOW });
    // Price is under the adaptive protective floor → exit fires despite degraded
    // discretionary data. Protection is never gated on indicator quality.
    expect(d!.shouldExit).toBe(true);
    expect(d!.exitType).toBe("trailing");
    expect((d!.diagnostics.dataQuality as any).sufficient).toBe(false);
  });
  it("momentum/structure evidence stays advisory — never bypasses score", () => {
    const pol = { enabled: true, version: "idca_exit_v4_candidate", momentumExitEnabled: true, momentumLookback: 5, marketStructureExitEnabled: true, structureLookback: 20 };
    const cl = [...Array.from({ length: 30 }, (_, i) => 100 + i), 128, 100.5];
    const d = evaluateIdcaCandidateExit({ cycle: freshCycle(), assetConfig: ASSET, globalConfig: gcfg(pol), currentPrice: 101, context: { ...CTX, currentPrice: 101 }, candles: candles(cl), nowMs: NOW });
    expect(d!.shouldExit).toBe(false);
    expect(d!.triggeredBy).toBe("candidate_advisory");
    expect(d!.diagnostics.structureExit).toBe(true);
  });
});

describe("IdcaExitManager integration (OCO arbitration)", () => {
  beforeEach(() => vi.resetModules());
  async function mkManager(ctx: any, repoOverrides: any = {}) {
    vi.doMock("../IdcaMarketContextService", () => ({
      idcaMarketContextService: { getMarketContext: vi.fn(async () => ctx) },
    }));
    // Unit env has no real DB: healthy storage = checkpoint read returns
    // cleanly (undefined), writes persist; overrides simulate storage faults.
    vi.doMock("../IdcaRepository", () => ({
      getLatestExitProtectionCheckpoint: vi.fn(async () => undefined),
      recordExitProtectionCheckpoint: vi.fn(async () => ({ created: true })),
      ...repoOverrides,
    }));
    return await import("../IdcaExitManager");
  }
  it("legacy: durable armed fields are NOT seeded (pre-P4 semantics restored)", async () => {
    const { IdcaExitManager } = await mkManager(CTX) as any;
    const m = new IdcaExitManager();
    const c = cycle({ protectionArmedAt: new Date(NOW - 7200e3), protectionStopPrice: "100.50000000", avgEntryPrice: "100.00000000" });
    const sig = await m.evaluateExitSignals(c, ASSET, 100.4); // no globalConfig → legacy
    expect(sig.filter((s: any) => s.exitType === "break_even")).toHaveLength(0);
    const st = m.getExitState(c.id);
    expect(st.breakEvenArmed).toBe(false);
    expect(st.trailingArmed).toBe(false);
    expect(st.tpArmed).toBe(false);
  });
  it("candidate: durable protection seeds the state and fires on touch", async () => {
    const { IdcaExitManager } = await mkManager(CTX) as any;
    const m = new IdcaExitManager();
    const c = freshCycle({ protectionArmedAt: new Date(NOW - 7200e3), protectionStopPrice: "100.50000000", avgEntryPrice: "100.00000000" });
    const sig = await m.evaluateExitSignals(c, ASSET, 100.4, gcfg(CAND));
    expect(sig.length).toBe(1);
    expect(sig[0].exitType).toBe("break_even");
  });
  it("candidate state reconciles avg cost basis after a new safety buy", async () => {
    const { IdcaExitManager } = await mkManager(CTX) as any;
    const m = new IdcaExitManager();
    const c = freshCycle({ protectionArmedAt: new Date(NOW - 7200e3), protectionStopPrice: "100.50000000" });
    await m.evaluateExitSignals(c, ASSET, 104, gcfg(CAND));
    // New buy at lower price → avg drops to 98; durable stop stays authoritative.
    const c2 = { ...c, avgEntryPrice: "98.00000000", totalQuantity: "1.02" };
    await m.evaluateExitSignals(c2, ASSET, 103, gcfg(CAND));
    const st = m.getExitState(c.id);
    expect(st.avgEntryPrice).toBe(98);
    expect(st.totalQuantity).toBe(1.02);
    expect(st.breakEvenPrice).toBe(100.5); // durable protectionStopPrice wins
  });
  it("fail_safe critical beats simultaneous armed smart_exit", async () => {
    const { IdcaExitManager } = await mkManager(CTX) as any;
    const m = new IdcaExitManager();
    const c = freshCycle({ avgEntryPrice: "100.00000000" });
    const now = Date.now();
    // Arm smart: two distinct bearish observations through the real engine.
    await m.evaluateExitSignals(c, ASSET, 106, gcfg(CAND), candles(BEARISH, {}, now - 3 * HOUR));
    await m.evaluateExitSignals(c, ASSET, 105, gcfg(CAND), candles(BEARISH, {}, now - 2 * HOUR));
    // Now -20% → fail-safe must outrank any simultaneous smart signal.
    const sig = await m.evaluateExitSignals(c, ASSET, 80, gcfg(CAND), candles(BEARISH, {}, now - HOUR));
    expect(sig[0].exitType).toBe("fail_safe");
    expect(sig[0].urgency).toBe("critical");
    expect(sig.length).toBe(1);
  });
  it("smart_exit joins OCO arbitration as a single medium-urgency signal", async () => {
    const { IdcaExitManager } = await mkManager(CTX) as any;
    const m = new IdcaExitManager();
    const c = freshCycle();
    const now = Date.now();
    const pol = { enabled: true, version: "idca_exit_v4_candidate", smartExitEnabled: true, smartExit: SMART_CFG };
    // Prices ~1%: below TP arm (4%) and trailing activation (3.5%) → only the
    // smart signal can fire → OCO returns exactly the candidate decision.
    // A distinct observation requires a NEW closed 1h candle; advancing the
    // clock 2h makes the next hourly candle actually close (last candle time =
    // endMs - HOUR, freshness ≤ 2 intervals).
    await m.evaluateExitSignals(c, ASSET, 101, gcfg(pol), candles(BEARISH, {}, now - 45 * 60_000));
    vi.useFakeTimers();
    try {
      vi.setSystemTime(now + 2 * HOUR);
      const sig = await m.evaluateExitSignals(c, ASSET, 100.8, gcfg(pol), candles(BEARISH, {}, now + 2 * HOUR - 45 * 60_000));
      expect(sig.length).toBe(1);
      expect(sig[0].exitType).toBe("smart_exit");
      expect(sig[0].triggeredBy === "candidate_smart_exit" || sig[0].metadata.triggeredBy === "candidate_smart_exit").toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("contract A — durable protection floor (restart retention)", () => {
  beforeEach(() => resetIdcaCandidateExitState());
  const PROT = { enabled: true, version: "idca_exit_v4_candidate", adaptiveTrailingEnabled: true, trailingAtrMinPct: 0.5, trailingAtrMaxPct: 4 };
  it("persists floor via floorCheckpoint and restores it after a cold reset (price between floors exits with durable reason)", () => {
    const c = freshCycle({ highestPriceAfterTp: "110.00000000" });
    // Observation 1: low ATR → tight trailing → high raw floor.
    const d1 = evaluateIdcaCandidateExit({ cycle: c, assetConfig: ASSET, globalConfig: gcfg(PROT), currentPrice: 112, context: { ...CTX, atrPct: 0.5 }, candles: candles(BEARISH), nowMs: NOW });
    const cp1 = d1!.diagnostics.floorCheckpoint as any;
    expect(cp1.floor).toBeGreaterThan(0);
    // Cold restart: all in-memory state gone (new process equivalent).
    resetIdcaCandidateExitState();
    // Observation 2: high ATR → wide trailing → raw floor BELOW the durable one;
    // price between them must still exit via the restored durable floor.
    const d2 = evaluateIdcaCandidateExit({
      cycle: c, assetConfig: ASSET, globalConfig: gcfg(PROT),
      currentPrice: cp1.floor - 0.01, context: { ...CTX, atrPct: 4.0 },
      candles: candles(BEARISH), nowMs: NOW, durableFloor: { floor: cp1.floor, economicKey: cp1.economicKey, configFingerprint: cp1.configFingerprint },
    });
    expect(d2!.shouldExit).toBe(true);
    expect(d2!.diagnostics.durableFloor).toMatchObject({ applied: true, reason: "applied_durable_max" });
    expect(d2!.triggeredBy).toBe("durable_protection_floor");
  });
  it("ignores stale checkpoints on economic-state or config change (no dragged floor)", () => {
    const c = freshCycle({ highestPriceAfterTp: "110.00000000" });
    const d1 = evaluateIdcaCandidateExit({ cycle: c, assetConfig: ASSET, globalConfig: gcfg(PROT), currentPrice: 112, context: { ...CTX, atrPct: 0.5 }, candles: candles(BEARISH), nowMs: NOW });
    const cp1 = d1!.diagnostics.floorCheckpoint as any;
    resetIdcaCandidateExitState();
    // New safety buy → different economic key → checkpoint must NOT apply.
    const c2 = { ...c, avgEntryPrice: "98.00000000", totalQuantity: "1.02", buyCount: 2 };
    const d2 = evaluateIdcaCandidateExit({ cycle: c2, assetConfig: ASSET, globalConfig: gcfg(PROT), currentPrice: 90, context: { ...CTX, atrPct: 4.0 }, candles: candles(BEARISH), nowMs: NOW, durableFloor: { floor: cp1.floor, economicKey: cp1.economicKey, configFingerprint: cp1.configFingerprint } });
    expect((d2!.diagnostics.durableFloor as any).reason).toBe("economic_state_changed");
    // Variant retired → fingerprint changes → no dragged floor either.
    const d3 = evaluateIdcaCandidateExit({ cycle: c, assetConfig: ASSET, globalConfig: gcfg({ ...PROT, adaptiveTrailingEnabled: false }), currentPrice: 90, context: { ...CTX, atrPct: 4.0 }, candles: candles(BEARISH), nowMs: NOW, durableFloor: { floor: cp1.floor, economicKey: cp1.economicKey, configFingerprint: cp1.configFingerprint } });
    expect((d3!.diagnostics.durableFloor as any).reason).toBe("config_changed");
    expect(d3!.shouldExit).toBe(false);
  });
});

describe("contract B — candidate/legacy isolation and single authority", () => {
  beforeEach(() => vi.resetModules());
  async function mkManager2(ctx: any) {
    vi.doMock("../IdcaMarketContextService", () => ({
      idcaMarketContextService: { getMarketContext: vi.fn(async () => ctx) },
    }));
    vi.doMock("../IdcaRepository", () => ({
      getLatestExitProtectionCheckpoint: vi.fn(async () => undefined),
      recordExitProtectionCheckpoint: vi.fn(async () => ({ created: true })),
    }));
    return await import("../IdcaExitManager");
  }
  it("legacy SIM reconciles ECONOMY (never durable-armed fields) mid-session; legacy LIVE stays frozen; candidate does (same cycle, selector alternation)", async () => {
    const { IdcaExitManager } = await mkManager2(CTX) as any;
    const m = new IdcaExitManager();
    const c = freshCycle({ protectionArmedAt: new Date(NOW - 7200e3), protectionStopPrice: "100.50000000" });
    // Legacy evaluation first (no globalConfig → legacy).
    await m.evaluateExitSignals(c, ASSET, 104);
    const c2 = { ...c, avgEntryPrice: "98.00000000", totalQuantity: "1.02" };
    await m.evaluateExitSignals(c2, ASSET, 103);
    let st = m.getExitState(c.id);
    // SIM boundary (TANGO comment-7826841858): the decision economy must equal
    // the row the SIM port authorizes — avg/qty reconcile under ANY policy.
    expect(st.avgEntryPrice).toBe(98);
    expect(st.totalQuantity).toBe(1.02);
    // …but durable armed fields are still NOT adopted under legacy (pre-P4 isolation).
    expect(st.breakEvenArmed).toBe(false);
    // Alternation: same manager now evaluates the SAME cycle under candidate.
    await m.evaluateExitSignals(c2, ASSET, 103, gcfg(CAND));
    st = m.getExitState(c.id);
    expect(st.avgEntryPrice).toBe(98);
    expect(st.totalQuantity).toBe(1.02);
    // Back to legacy: the policy toggle re-seeds — the cached candidate-armed
    // state is discarded and legacy starts cold from durable cycle values.
    const c3 = { ...c2, avgEntryPrice: "97.00000000" };
    await m.evaluateExitSignals(c3, ASSET, 103);
    st = m.getExitState(c.id);
    expect(st.avgEntryPrice).toBe(97);
    // …and a second legacy SIM eval reconciles the economy further (97→96).
    const c4 = { ...c3, avgEntryPrice: "96.00000000" };
    await m.evaluateExitSignals(c4, ASSET, 103);
    expect(m.getExitState(c.id).avgEntryPrice).toBe(96);
  });
  it("legacy LIVE stays frozen at seed-time economics (byte-equivalent to P3)", async () => {
    const { IdcaExitManager } = await mkManager2(CTX) as any;
    const m = new IdcaExitManager();
    const c = freshCycle({ mode: "live" });
    await m.evaluateExitSignals(c, ASSET, 104);
    await m.evaluateExitSignals({ ...c, avgEntryPrice: "98.00000000", totalQuantity: "1.02" }, ASSET, 103);
    const st = m.getExitState(c.id);
    expect(st.avgEntryPrice).toBe(100);
    expect(st.totalQuantity).toBe(0.5);
  });
  it("candidate: legacy BE/trailing evaluators are skipped inside OCO (single authority)", async () => {
    const { IdcaExitManager } = await mkManager2(CTX) as any;
    const m = new IdcaExitManager();
    // Armed durable BE stop; price below it → candidate floor fires exactly once.
    const c = freshCycle({ protectionArmedAt: new Date(NOW - 7200e3), protectionStopPrice: "100.50000000", avgEntryPrice: "100.00000000" });
    const sig = await m.evaluateExitSignals(c, ASSET, 100.4, gcfg(CAND));
    expect(sig.filter((s: any) => s.exitType === "break_even").length).toBe(1);
    expect(sig.length).toBe(1);
  });
});

describe("contract C — confirmations, observation causality and config contract", () => {
  beforeEach(() => resetIdcaCandidateExitState());
  const SMART_ONLY = { enabled: true, version: "idca_exit_v4_candidate", smartExitEnabled: true, smartExit: SMART_CFG };
  it("rejects a REGRESSED (older) observation — strictly increasing chain", () => {
    const c = freshCycle();
    evaluateIdcaCandidateExit({ cycle: c, assetConfig: ASSET, globalConfig: gcfg(SMART_ONLY), currentPrice: 106, context: { ...CTX, currentPrice: 106 }, candles: candles(BEARISH), nowMs: NOW });
    const older = candles(BEARISH, {}, NOW - 30 * 60_000); // last candle NOW-90min: older than previous (NOW-60min) but still fresh
    const d = evaluateIdcaCandidateExit({ cycle: c, assetConfig: ASSET, globalConfig: gcfg(SMART_ONLY), currentPrice: 105, context: { ...CTX, currentPrice: 105 }, candles: older, nowMs: NOW + 45 * 60_000 });
    expect(d!.diagnostics.smartExitStatus).toBe("stale_observation_rejected");
    expect((d!.diagnostics.smartExitConfirmation as number)).toBe(1); // not advanced, not lost
  });
  it("invalid config mid-sequence resets confirmations (safe, non-enabling)", () => {
    const c = freshCycle();
    evaluateIdcaCandidateExit({ cycle: c, assetConfig: ASSET, globalConfig: gcfg(SMART_ONLY), currentPrice: 106, context: { ...CTX, currentPrice: 106 }, candles: candles(BEARISH), nowMs: NOW });
    // Config breaks: missing minPositionAgeSec → advisory + confirmation reset.
    const broken = { ...SMART_ONLY, smartExit: { ...SMART_CFG, minPositionAgeSec: undefined } };
    const d1 = evaluateIdcaCandidateExit({ cycle: c, assetConfig: ASSET, globalConfig: gcfg(broken), currentPrice: 105, context: { ...CTX, currentPrice: 105 }, candles: candles(BEARISH, {}, NOW + HOUR), nowMs: NOW + HOUR });
    expect(d1!.diagnostics.smartExitStatus).toBe("config_incomplete");
    // Restored config with a NEW observation must restart at 1, not continue at 2.
    const d2 = evaluateIdcaCandidateExit({ cycle: c, assetConfig: ASSET, globalConfig: gcfg(SMART_ONLY), currentPrice: 104, context: { ...CTX, currentPrice: 104 }, candles: candles(BEARISH, {}, NOW + 2 * HOUR), nowMs: NOW + 2 * HOUR });
    expect((d2!.diagnostics.smartExit as any).confirmationProgress).toBe(1);
    expect(d2!.shouldExit).toBe(false);
  });
  it("degraded data mid-sequence resets confirmations", () => {
    const c = freshCycle();
    evaluateIdcaCandidateExit({ cycle: c, assetConfig: ASSET, globalConfig: gcfg(SMART_ONLY), currentPrice: 106, context: { ...CTX, currentPrice: 106 }, candles: candles(BEARISH), nowMs: NOW });
    const stale = candles(BEARISH, {}, NOW - 5 * HOUR);
    const d1 = evaluateIdcaCandidateExit({ cycle: c, assetConfig: ASSET, globalConfig: gcfg(SMART_ONLY), currentPrice: 105, context: { ...CTX, currentPrice: 105 }, candles: stale, nowMs: NOW + HOUR });
    expect(String(d1!.diagnostics.smartExitStatus)).toContain("insufficient_candle_quality");
    const d2 = evaluateIdcaCandidateExit({ cycle: c, assetConfig: ASSET, globalConfig: gcfg(SMART_ONLY), currentPrice: 104, context: { ...CTX, currentPrice: 104 }, candles: candles(BEARISH, {}, NOW + HOUR), nowMs: NOW + HOUR });
    expect((d2!.diagnostics.smartExit as any).confirmationProgress).toBe(1);
  });
  it("economic-base change (safety buy) resets confirmations", () => {
    const c = freshCycle();
    evaluateIdcaCandidateExit({ cycle: c, assetConfig: ASSET, globalConfig: gcfg(SMART_ONLY), currentPrice: 106, context: { ...CTX, currentPrice: 106 }, candles: candles(BEARISH), nowMs: NOW });
    const c2 = { ...c, avgEntryPrice: "98.00000000", totalQuantity: "1.02", buyCount: 2 };
    const d = evaluateIdcaCandidateExit({ cycle: c2, assetConfig: ASSET, globalConfig: gcfg(SMART_ONLY), currentPrice: 104, context: { ...CTX, currentPrice: 104 }, candles: candles(BEARISH, {}, NOW + HOUR), nowMs: NOW + HOUR });
    expect((d!.diagnostics.smartExit as any).confirmationProgress).toBe(1);
  });
  it("policy OFF→ON starts confirmations from zero (no inherited progress)", () => {
    const c = freshCycle();
    evaluateIdcaCandidateExit({ cycle: c, assetConfig: ASSET, globalConfig: gcfg(SMART_ONLY), currentPrice: 106, context: { ...CTX, currentPrice: 106 }, candles: candles(BEARISH), nowMs: NOW });
    const off = evaluateIdcaCandidateExit({ cycle: c, assetConfig: ASSET, globalConfig: gcfg({ ...SMART_ONLY, enabled: false }), currentPrice: 105, context: { ...CTX, currentPrice: 105 }, candles: candles(BEARISH, {}, NOW + HOUR), nowMs: NOW + HOUR });
    expect(off).toBeNull(); // policy off → legacy, no candidate decision
    const d = evaluateIdcaCandidateExit({ cycle: c, assetConfig: ASSET, globalConfig: gcfg(SMART_ONLY), currentPrice: 104, context: { ...CTX, currentPrice: 104 }, candles: candles(BEARISH, {}, NOW + HOUR), nowMs: NOW + HOUR });
    expect((d!.diagnostics.smartExit as any).confirmationProgress).toBe(1);
  });
  it("explicit full contract required: threshold 0 or missing params → advisory, never exit", () => {
    const c = freshCycle();
    for (const bad of [
      { ...SMART_CFG, exitScoreThresholdBase: 0 },
      { ...SMART_CFG, minPositionAgeSec: undefined },
      { ...SMART_CFG, regimeThresholds: { TREND: 3, CHOP: 2 } },
    ]) {
      const d = evaluateIdcaCandidateExit({ cycle: c, assetConfig: ASSET, globalConfig: gcfg({ ...SMART_ONLY, smartExit: bad }), currentPrice: 106, context: { ...CTX, currentPrice: 106 }, candles: candles(BEARISH), nowMs: NOW });
      expect(d!.shouldExit).toBe(false);
      expect(d!.diagnostics.smartExitStatus).toBe("config_incomplete");
    }
  });
});

// Panel→PATCH→runtime path: exitPolicy JSON must survive merge-preserving patch
import { parseIdcaConfigPatch, preserveIdcaJsonPatch } from "../../../routes/idcaConfigPatch";

describe("config patch: exitPolicy persistence", () => {
  it("accepts full exitPolicy block incl. smartExit engine config and preserves untouched keys", () => {
    const patch = parseIdcaConfigPatch(
      { entryUiJson: { exitPolicy: { ...CAND, orderFlowExitEnabled: false } } },
      "global",
    );
    const current = { entryUiJson: { entryPatienceLevel: 70, entryPolicy: { enabled: false, version: "legacy" } } };
    const merged = preserveIdcaJsonPatch(current, patch as any, "global") as any;
    expect(merged.entryUiJson.exitPolicy.version).toBe("idca_exit_v4_candidate");
    expect(merged.entryUiJson.exitPolicy.smartExit.confirmationCycles).toBe(2);
    expect(merged.entryUiJson.exitPolicy.trailingAtrMaxPct).toBe(4);
    expect(merged.entryUiJson.entryPatienceLevel).toBe(70);
    expect(merged.entryUiJson.entryPolicy.version).toBe("legacy");
  });
  it("rejects malformed exitPolicy types and out-of-range engine params", () => {
    expect(() => parseIdcaConfigPatch(
      { entryUiJson: { exitPolicy: { version: "evil_version" } } }, "global")).toThrow();
    expect(() => parseIdcaConfigPatch(
      { entryUiJson: { exitPolicy: { profitLockLockPct: 999 } } }, "global")).toThrow();
    expect(() => parseIdcaConfigPatch(
      { entryUiJson: { exitPolicy: { smartExit: { confirmationCycles: 0 } } } }, "global")).toThrow();
    expect(() => parseIdcaConfigPatch(
      { entryUiJson: { exitPolicy: { smartExit: { feeBandPct: 99 } } } }, "global")).toThrow();
    expect(() => parseIdcaConfigPatch(
      { entryUiJson: { exitPolicy: { chandelierAtrMult: 0 } } }, "global")).toThrow();
  });
  it("partial exitPolicy edit merges without wiping siblings", () => {
    const patch = parseIdcaConfigPatch(
      { entryUiJson: { exitPolicy: { smartExitEnabled: false } } }, "global");
    const current = { entryUiJson: { exitPolicy: { enabled: true, version: "idca_exit_v4_candidate", smartExitEnabled: true, profitLockLockPct: 60 } } };
    const merged = preserveIdcaJsonPatch(current, patch as any, "global") as any;
    expect(merged.entryUiJson.exitPolicy.smartExitEnabled).toBe(false);
    expect(merged.entryUiJson.exitPolicy.version).toBe("idca_exit_v4_candidate");
    expect(merged.entryUiJson.exitPolicy.profitLockLockPct).toBe(60);
  });
});
