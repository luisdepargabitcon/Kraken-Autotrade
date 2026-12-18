// TANGO comment-7850007060 REPRO — decisión obsoleta en memoria del decisor.
// Escenario verbatim: política legacy (globalConfig {}), contexto neutro ATR=1,
// fila SIM avg=100 qty=.5 cost=50 buyCount=1 a precio 84 → fail_safe legítimo.
// Drift de fila a avg=80 qty=1 cost=80 buyCount=2 → el MISMO manager debe
// rederivar con la economía vigente: ya no fail_safe (precio 84 > nuevo
// trigger), nunca una venta autorizada por AVG viejo.
import { describe, expect, it, vi } from "vitest";

vi.mock("../IdcaMarketContextService", () => ({
  idcaMarketContextService: {
    getMarketContext: vi.fn(async () => ({ atrPct: 1, pair: "BTC/USD", currentPrice: 84 })),
  },
}));

import { IdcaExitManager } from "../IdcaExitManager";

const ASSET: any = {
  takeProfitPct: "15", trailingActivationPct: "3.5", trailingMarginPct: "1.5",
  dynamicTakeProfit: false, breakevenEnabled: true,
};

const row = (over: Record<string, unknown>): any => ({
  id: 1, pair: "BTC/USD", mode: "simulation", status: "active",
  avgEntryPrice: "100", totalQuantity: "0.5", capitalUsedUsd: "50", buyCount: 1,
  protectionArmedAt: null, protectionStopPrice: null, highestPriceAfterTp: null,
  trailingActiveAt: null, tpArmedAt: null,
  ...over,
});

describe("TANGO repro 7850007060 — misma instancia, economía vigente tras drift", () => {
  it("señal inicial fail_safe válida a 84 con avg=100; tras drift a 80 la misma instancia NO repite fail_safe", async () => {
    const m = new IdcaExitManager();
    const before = row({});
    const sigBefore = await m.evaluateExitSignals(before, ASSET, 84, {} as any);
    expect(sigBefore.some(s => s.exitType === "fail_safe")).toBe(true);

    // Drift coherente: la DB y wallet cambian antes del puerto (TANGO: 80/1/80/2).
    const after = row({ avgEntryPrice: "80", totalQuantity: "1", capitalUsedUsd: "80", buyCount: 2 });
    const sigAfter = await m.evaluateExitSignals(after, ASSET, 84, {} as any);
    // La autoridad ordinaria rederiva con la economía vigente: precio 84 > nuevo
    // trigger (80×0.88=70.4) y no hay pérdida → cero fail_safe con AVG viejo.
    expect(sigAfter.some(s => s.exitType === "fail_safe")).toBe(false);
  });

  it("manager nuevo sobre la fila tras drift tampoco emite fail_safe (equivalencia de decisión)", async () => {
    const m = new IdcaExitManager();
    const after = row({ avgEntryPrice: "80", totalQuantity: "1", capitalUsedUsd: "80", buyCount: 2 });
    const sig = await m.evaluateExitSignals(after, ASSET, 84, {} as any);
    expect(sig.some(s => s.exitType === "fail_safe")).toBe(false);
  });
});
