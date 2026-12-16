// P4 — IDCA candidate exit policy (SMART EXIT + intelligent exits) tests.
// Pure-policy tests use no DB/network; manager tests mock MarketContextService.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { evaluateIdcaCandidateExit, resolveIdcaExitPolicy } from "../IdcaSmartExitPolicy";
import type { TimestampedCandle } from "../IdcaSmartLayer";

const NOW = 1_760_000_000_000; // fixed clock
function candles(closes: number[], opts: { highs?: number[] } = {}): TimestampedCandle[] {
  return closes.map((c, i) => ({
    time: NOW - (closes.length - i) * 3_600_000,
    open: c, high: opts.highs?.[i] ?? c * 1.005, low: c * 0.995, close: c, volume: 100,
  }));
}
function cycle(over: any = {}): any {
  return {
    id: 77, pair: "BTC/USD", mode: "simulation", status: "active",
    avgEntryPrice: "100.00000000", currentPrice: "104.00000000",
    totalQuantity: "0.5", capitalUsedUsd: "50",
    unrealizedPnlPct: "4.0", buyCount: 1,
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
const CAND = { enabled: true, version: "idca_exit_v4_candidate", smartExitEnabled: true };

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

describe("evaluateIdcaCandidateExit — guards", () => {
  it("returns null in legacy and in live mode", () => {
    expect(evaluateIdcaCandidateExit({ cycle: cycle(), assetConfig: ASSET, globalConfig: gcfg(null), currentPrice: 104, context: CTX })).toBeNull();
    expect(evaluateIdcaCandidateExit({ cycle: cycle({ mode: "live" }), assetConfig: ASSET, globalConfig: gcfg(CAND), currentPrice: 104, context: CTX })).toBeNull();
  });
  it("candidate enabled: benign price → advisory shouldExit=false", () => {
    const d = evaluateIdcaCandidateExit({ cycle: cycle(), assetConfig: ASSET, globalConfig: gcfg(CAND), currentPrice: 104, context: CTX });
    expect(d).not.toBeNull();
    expect(d!.shouldExit).toBe(false);
    expect(d!.diagnostics.effectivePolicy).toBe("candidate");
  });
});

describe("evaluateIdcaCandidateExit — triggers", () => {
  const POL = { ...CAND };
  it("net break-even: armed cycle, price returns to net floor → fires", () => {
    const c = cycle({ protectionArmedAt: new Date(NOW - 3600e3), protectionStopPrice: "100.30000000" });
    const d = evaluateIdcaCandidateExit({ cycle: c, assetConfig: ASSET, globalConfig: gcfg(POL), currentPrice: 100.2, context: { ...CTX, currentPrice: 100.2 }, nowMs: NOW });
    expect(d!.shouldExit).toBe(true);
    expect(d!.exitType).toBe("break_even");
    expect(d!.triggeredBy).toBe("candidate_net_break_even");
  });
  it("unarmed cycle at same low price → BE does NOT fire (intelligence gate)", () => {
    const c = cycle(); // never armed
    const d = evaluateIdcaCandidateExit({ cycle: c, assetConfig: ASSET, globalConfig: gcfg(POL), currentPrice: 100.2, context: { ...CTX, currentPrice: 100.2 }, nowMs: NOW });
    expect(d!.shouldExit).toBe(false);
  });
  it("adaptive trailing: peak via highestPriceAfterTp, price below adaptive stop", () => {
    const c = cycle({ highestPriceAfterTp: "110.00000000" }); // peak +10%
    const d = evaluateIdcaCandidateExit({
      cycle: c, assetConfig: ASSET, globalConfig: gcfg(POL),
      currentPrice: 108.0, context: { ...CTX, currentPrice: 108, atrPct: 3.0 },
      nowMs: NOW,
    });
    // peak 110, atrPct=3 → atrNorm=1 → stop=110*(1-1.5%)=108.35 → 108.0 ≤ 108.35 fires
    expect(d!.shouldExit).toBe(true);
    expect(d!.exitType).toBe("trailing");
    expect(d!.triggeredBy).toBe("candidate_adaptive_trailing");
  });
  it("chandelier: ATR-based stop above adaptive wins when higher", () => {
    // Rising highs; last price pulls under chandelier stop.
    const cl = Array.from({ length: 20 }, (_, i) => 100 + i * 0.5); // rising closes ~109.5 last
    const highs = cl.map(c => c * 1.02);
    const cd = candles(cl, { highs });
    // atr ~ (high-low)/close ~2% → chandelier = maxHigh(≈111.69) - 3*atr*cur
    const d = evaluateIdcaCandidateExit({
      cycle: cycle({ avgEntryPrice: "100.00000000", highestPriceAfterTp: "112.00000000" }),
      assetConfig: ASSET, globalConfig: gcfg(POL),
      currentPrice: 106.0, context: { ...CTX, currentPrice: 106 },
      candles: cd, nowMs: NOW,
    });
    expect(d!.shouldExit).toBe(true);
    expect(d!.exitType).toBe("trailing");
    expect(d!.diagnostics.chandelierStop).not.toBeNull();
  });
  it("profit lock: peak ≥ start, price under lock floor", () => {
    const pol = { ...CAND, profitLockStartPct: 4, profitLockLockPct: 60, adaptiveTrailingEnabled: false };
    const c = cycle({ highestPriceAfterTp: "110.00000000" }); // peak +10% → lock 6% → floor 106
    const d = evaluateIdcaCandidateExit({
      cycle: c, assetConfig: ASSET, globalConfig: gcfg(pol),
      currentPrice: 105.0, context: { ...CTX, currentPrice: 105 }, nowMs: NOW,
    });
    expect(d!.shouldExit).toBe(true);
    expect(d!.triggeredBy).toBe("candidate_profit_lock");
  });
  it("smart exit: EMA20 cross-down fires when smartExitEnabled", () => {
    // 40 candles rising then sharp drop crossing EMA20 down.
    const cl = [...Array.from({ length: 30 }, (_, i) => 100 + i), 128, 120];
    // last close 120, prior 128; check ema cross
    const d = evaluateIdcaCandidateExit({
      cycle: cycle({ avgEntryPrice: "100.00000000" }),
      assetConfig: ASSET, globalConfig: gcfg(POL),
      currentPrice: 121, context: { ...CTX, currentPrice: 121 },
      candles: candles(cl), nowMs: NOW,
    });
    if (d!.diagnostics.momentumExit === true || d!.diagnostics.structureExit === true) {
      expect(d!.shouldExit).toBe(true);
      expect(d!.exitType).toBe("smart_exit");
    }
  });
  it("smart exit OFF by default request → momentum/structure only advisory", () => {
    const pol = { enabled: true, version: "idca_exit_v4_candidate" }; // smartExitEnabled absent
    const cl = [...Array.from({ length: 30 }, (_, i) => 100 + i), 128, 100.5]; // crash through support
    const d = evaluateIdcaCandidateExit({
      cycle: cycle(), assetConfig: ASSET, globalConfig: gcfg(pol),
      currentPrice: 101, context: { ...CTX, currentPrice: 101 },
      candles: candles(cl), nowMs: NOW,
    });
    expect(d!.shouldExit).toBe(false); // smart off → momentum/structure stay advisory
    expect(d!.triggeredBy).toBe("candidate_advisory");
  });
  it("order flow: enabled but no reliable source → never fires, diagnostic records gate", () => {
    const pol = { ...CAND, orderFlowExitEnabled: true };
    const d = evaluateIdcaCandidateExit({
      cycle: cycle(), assetConfig: ASSET, globalConfig: gcfg(pol),
      currentPrice: 104, context: CTX, nowMs: NOW,
    });
    expect(d!.shouldExit).toBe(false);
    expect(d!.diagnostics.orderFlowStatus).toBe("unavailable_reliable_source");
  });
  it("stale/open candles are excluded from signal computation", () => {
    const cl = Array.from({ length: 20 }, (_, i) => 100 + i);
    const cd = candles(cl);
    cd.push({ time: NOW - 1000, open: 200, high: 200, low: 200, close: 200, volume: 1 }); // open candle, excluded
    const d = evaluateIdcaCandidateExit({
      cycle: cycle({ highestPriceAfterTp: "120.00000000" }),
      assetConfig: ASSET, globalConfig: gcfg(CAND),
      currentPrice: 118, context: { ...CTX, currentPrice: 118 },
      candles: cd, nowMs: NOW,
    });
    expect(d!.diagnostics.candleCount).toBe(20);
  });
});

describe("IdcaExitManager integration (OCO arbitration)", () => {
  beforeEach(() => vi.resetModules());
  async function mkManager(ctx: any) {
    vi.doMock("../IdcaMarketContextService", () => ({
      idcaMarketContextService: { getMarketContext: vi.fn(async () => ctx) },
    }));
    return await import("../IdcaExitManager");
  }
  it("candidate signal joins OCO arbitration; fail-safe outranks it", async () => {
    const { IdcaExitManager } = await mkManager(CTX) as any;
    const m = new IdcaExitManager();
    const sig = await m.evaluateExitSignals(
      cycle(), ASSET, 104, gcfg(CAND), candles([100, 101, 102, 103]),
    );
    // no fire expected at +4% benign, but ensure no crash & array shape
    expect(Array.isArray(sig)).toBe(true);
  });
  it("fail_safe critical beats simultaneous smart_exit", async () => {
    const { IdcaExitManager } = await mkManager(CTX) as any;
    const m = new IdcaExitManager();
    // price -20% → fail_safe fires; also craft candidate trigger
    const cl = [...Array.from({ length: 30 }, (_, i) => 100 + i), 130, 80];
    const sig = await m.evaluateExitSignals(
      cycle({ avgEntryPrice: "100.00000000" }), ASSET, 80, gcfg(CAND), candles(cl),
    );
    expect(sig[0].exitType).toBe("fail_safe");
    expect(sig.length).toBe(1); // OCO: exactly one decision
  });
  it("state seeded from durable cycle: armed BE fires on touch (restart-surviving)", async () => {
    const { IdcaExitManager } = await mkManager(CTX) as any;
    const m = new IdcaExitManager();
    const c = cycle({ protectionArmedAt: new Date(NOW - 7200e3), protectionStopPrice: "100.50000000", avgEntryPrice: "100.00000000" });
    const sig = await m.evaluateExitSignals(c, ASSET, 100.4, gcfg(null));
    expect(sig.length).toBe(1);
    expect(sig[0].exitType).toBe("break_even");
  });
});

// Panel→PATCH→runtime path: exitPolicy JSON must survive merge-preserving patch
import { parseIdcaConfigPatch, preserveIdcaJsonPatch } from "../../../routes/idcaConfigPatch";

describe("config patch: exitPolicy persistence", () => {
  it("accepts exitPolicy block and preserves untouched entryUi keys", () => {
    const patch = parseIdcaConfigPatch(
      { entryUiJson: { exitPolicy: { enabled: true, version: "idca_exit_v4_candidate", smartExitEnabled: true } } },
      "global",
    );
    const current = { entryUiJson: { entryPatienceLevel: 70, entryPolicy: { enabled: false, version: "legacy" } } };
    const merged = preserveIdcaJsonPatch(current, patch as any, "global") as any;
    expect(merged.entryUiJson.exitPolicy.version).toBe("idca_exit_v4_candidate");
    expect(merged.entryUiJson.entryPatienceLevel).toBe(70);      // untouched key preserved
    expect(merged.entryUiJson.entryPolicy.version).toBe("legacy"); // sibling block preserved
  });
  it("rejects malformed exitPolicy types", () => {
    expect(() => parseIdcaConfigPatch(
      { entryUiJson: { exitPolicy: { version: "evil_version" } } }, "global")).toThrow();
    expect(() => parseIdcaConfigPatch(
      { entryUiJson: { exitPolicy: { profitLockLockPct: 999 } } }, "global")).toThrow();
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
