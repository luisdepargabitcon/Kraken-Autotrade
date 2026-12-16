// TANGO-5 — pruebas de rutas efectivas de venta unificadas: trailing, breakeven,
// PLUS, recovery y emergency. Verifican con venue mock que en modo live:
//  - nunca hay escrituras contables paralelas (createOrder/updateCycle contable);
//  - un fill parcial terminal (residual) NO comunica cierre y preserva protección;
//  - un fill total no duplica orden ni cierre (la tx atómica ya los escribió).
import { describe, expect, it, vi, beforeEach } from "vitest";
import { cancelActiveExitInstructionForCycle } from "../IdcaExitInstructionRepository";

const events: any[] = [];
const telegramMessages: string[] = [];
const cycleUpdates: any[] = [];
const createdOrders: any[] = [];

vi.mock("../../institutionalDca/IdcaRepository", async (importOriginal) => {
  const actual = await importOriginal() as any;
  const dbFree = {
    createEvent: vi.fn(async (e: any) => { events.push(e); return e; }),
    updateCycle: vi.fn(async (id: number, patch: any) => { cycleUpdates.push({ id, patch }); return {}; }),
    createOrder: vi.fn(async (o: any) => { createdOrders.push(o); return o; }),
    getIdcaConfig: vi.fn(async () => ({ executionFeesJson: null, simulationFeePct: null, simulationSlippagePct: "0", mode: "live" })),
    getAllActiveCycles: vi.fn(async () => activeCyclesFixture),
    getCycleById2: vi.fn(async () => null),
    getOrdersByCycle: vi.fn(async () => []),
    getCycleById: vi.fn(async (id: number) => ({ id, pair: "BTC/USD", mode: "live", status: "closed", totalQuantity: "0", capitalUsedUsd: "0", avgEntryPrice: "100", realizedPnlUsd: "9.95", buyCount: 1 })),
    getCycleByIdUnfiltered: vi.fn(async () => null),
    getSimulationWallet: vi.fn(async () => ({ availableBalanceUsd: "1000", usedBalanceUsd: "0", realizedPnlUsd: "0" })),
    updateSimulationWallet: vi.fn(async () => {}),
  };
  return {
    ...actual,
    ...dbFree,
    createHumanEvent: vi.fn(async (e: any) => { events.push(e); return e; }),
    idcaRepo: { ...(actual.idcaRepo ?? {}), ...dbFree },
    repo: { ...(actual.repo ?? {}), ...dbFree },
  };
});
vi.mock("../../institutionalDca/IdcaTelegramNotifier", async (importOriginal) => {
  const actual = await importOriginal() as any;
  return {
    ...actual,
    sendRawMessage: vi.fn(async (m: string) => { telegramMessages.push(m); return true; }),
    alertFailSafeTriggered: vi.fn(async () => {}),
    alertTakeProfitReached: vi.fn(async () => {}),
    alertTrailingStopTriggered: vi.fn(async () => {}),
    alertBreakEvenTriggered: vi.fn(async () => {}),
    alertTrailingExit: vi.fn(async () => {}),
    alertBuyBlocked: vi.fn(async () => {}),
  };
});
vi.mock("../../institutionalDca/IdcaExitManager", () => ({
  idcaExitManager: {
    clearExitState: vi.fn(),
    getExitState: vi.fn(() => null),
  },
}));

const activeCyclesFixture: any[] = [];
vi.mock("../../institutionalDca/IdcaExitInstructionRepository", () => ({
  getActiveExitInstruction: vi.fn(async () => null),
  cancelActiveExitInstructionForCycle: vi.fn(async () => {}),
  hasPendingExitInstruction: vi.fn(async () => false),
}));
vi.mock("../../MarketDataService", () => ({
  MarketDataService: { getPrice: vi.fn(async () => 110) },
  default: { getPrice: vi.fn(async () => 110) },
}));

const submitMock = vi.fn();
vi.mock("../../institutionalDca/IdcaLiveOrderReconciler", async (orig) => {
  const actual = await orig() as any;
  return { ...actual, submitAndReconcile: (...args: any[]) => submitMock(...args) };
});

vi.mock("../../exchanges/ExchangeFactory", () => ({
  ExchangeFactory: {
    getTradingExchange: () => ({
      isInitialized: () => true,
      getBalance: vi.fn(async () => ({ BTC: { available: "2" }, USD: { available: "1000" } })),
    }),
    getExecutionVenue: () => ({}),
  },
}));

import {
  armTakeProfitForTest,
  executeTrailingExitForTest,
  executeBreakevenExitForTest,
  closePlusCycleForTest,
  closeRecoveryCycleForTest,
  manualCloseCycle,
  emergencyCloseAll,
  assessExitCandles,
} from "../IdcaEngine";

function makeCycle(qty = "1") {
  return {
    id: 88, pair: "BTC/USD", mode: "live", status: "trailing_active",
    totalQuantity: qty, capitalUsedUsd: "100", avgEntryPrice: "100",
    buyCount: 1, realizedPnlUsd: "0", unrealizedPnlPct: "5",
    trailingPct: "1", highestPriceAfterTp: "110",
  } as any;
}
const config = {
  executionFeesJson: null, simulationFeePct: null, simulationSlippagePct: "0",
  volatilityTrailingEnabled: false,
} as any;

function outcomeFilled(residualQty: number, filledQty: number) {
  return {
    state: "filled", filledQty, grossFilledQty: filledQty, netFilledQty: filledQty,
    avgPrice: 110, feesUsd: 0.05, feeSource: "venue", remainingQty: 0, terminal: true,
    residualQty,
    sellSettlement: { kind: "applied", closed: residualQty === 0, residualQty },
    intent: { clientOrderId: "IDCA_sell_88_x", exchangeOrderId: "o1" },
    newlyAppliedFillIds: ["f1"], alreadyApplied: false,
    deltaFilledQty: filledQty, deltaGrossValueUsd: filledQty * 110, deltaFeesUsd: 0.05,
  };
}

beforeEach(() => {
  events.length = 0; telegramMessages.length = 0; cycleUpdates.length = 0; createdOrders.length = 0;
  activeCyclesFixture.length = 0;
  vi.mocked(cancelActiveExitInstructionForCycle).mockClear();
  submitMock.mockReset();
});

describe("TANGO contrato durable — rutas de venta", () => {
  it.each(["trailing", "breakeven", "plus", "recovery", "partial"])("%s no contabiliza ni cierra con resultado indeterminado", async route => {
    submitMock.mockResolvedValue({ ...outcomeFilled(0, 1), sellSettlement: { kind: "indeterminate", reason: "invalid_cycle_quantity" } });
    const cycle = makeCycle();
    const run = route === "trailing" ? () => executeTrailingExitForTest(cycle, 110, config, "live")
      : route === "breakeven" ? () => executeBreakevenExitForTest(cycle, 110, config, "live")
      : route === "plus" ? () => closePlusCycleForTest(cycle, 110, config, "live", "trailing_exit")
      : route === "recovery" ? () => closeRecoveryCycleForTest(cycle, 110, config, "live", "recovery_close")
      : () => armTakeProfitForTest(cycle, 110, { ...config, partialTpMinPct: "50", partialTpMaxPct: "50" }, { trailingMarginPct: "1" } as any, "live");
    await run().catch(() => {});
    expect(submitMock).toHaveBeenCalledOnce();
    expect(createdOrders).toHaveLength(0);
    expect(cycleUpdates).toHaveLength(0);
    expect(events.map(e => e.eventType)).not.toContain("exit_executed");
    expect(events.map(e => e.eventType)).not.toContain("manual_close");
  });

  it.each([null, "NaN", "-1", "0", "0oops"])("emergencia live con cantidad %s no cae en cierre simulado", async quantity => {
    activeCyclesFixture.push({ ...makeCycle(), totalQuantity: quantity });
    expect(await emergencyCloseAll()).toBe(0);
    expect(submitMock).not.toHaveBeenCalled();
    expect(cycleUpdates).toHaveLength(0);
    expect(createdOrders).toHaveLength(0);
  });

  it("emergencia no cuenta un cierre indeterminado", async () => {
    activeCyclesFixture.push(makeCycle());
    submitMock.mockResolvedValue({ ...outcomeFilled(0, 1), sellSettlement: { kind: "indeterminate", reason: "read_failed" } });
    expect(await emergencyCloseAll()).toBe(0);
    expect(cycleUpdates).toHaveLength(0);
    expect(cancelActiveExitInstructionForCycle).not.toHaveBeenCalled();
  });

  it("TP parcial en replay no vuelve a actualizar el ciclo", async () => {
    submitMock.mockResolvedValue({ ...outcomeFilled(0.5, 0.5), deltaFilledQty: 0,
      sellSettlement: { kind: "replay", closed: false, residualQty: 0.5 } });
    await armTakeProfitForTest(makeCycle(), 110, { ...config, partialTpMinPct: "50", partialTpMaxPct: "50" }, { trailingMarginPct: "1" } as any, "live");
    expect(cycleUpdates).toHaveLength(0);
    expect(events).toHaveLength(0);
    expect(telegramMessages).toHaveLength(0);
  });
});

describe("TANGO-5 sistema único de ventas — trailing exit", () => {
  it("fill parcial terminal con residual: NO cierre, NO orden paralela, evento exit_partial_executed", async () => {
    submitMock.mockResolvedValue(outcomeFilled(0.001, 0.999));
    await executeTrailingExitForTest(makeCycle("1"), 110, config, "live");
    const types = events.map(e => e.eventType);
    expect(types).toContain("exit_partial_executed");
    expect(types).not.toContain("trailing_exit");
    expect(createdOrders).toHaveLength(0);
    expect(cycleUpdates).toHaveLength(0);
  });

  it("fill total sin residual: sin orden ni updateCycle contable duplicados en live", async () => {
    submitMock.mockResolvedValue(outcomeFilled(0, 1));
    await executeTrailingExitForTest(makeCycle("1"), 110, config, "live");
    expect(createdOrders).toHaveLength(0);
    const accountingWrites = cycleUpdates.filter(u => u.patch.status === "closed" || u.patch.totalQuantity !== undefined || u.patch.realizedPnlUsd !== undefined);
    expect(accountingWrites).toHaveLength(0);
    const types = events.map(e => e.eventType);
    expect(types).not.toContain("exit_partial_executed");
  });
});

describe("TANGO-5 sistema único de ventas — breakeven exit", () => {
  it("fill parcial terminal con residual: NO cierre, sin escrituras paralelas", async () => {
    submitMock.mockResolvedValue(outcomeFilled(0.002, 0.998));
    await executeBreakevenExitForTest(makeCycle("1"), 110, config, "live");
    const types = events.map(e => e.eventType);
    expect(types).toContain("exit_partial_executed");
    expect(createdOrders).toHaveLength(0);
    expect(cycleUpdates).toHaveLength(0);
  });

  it("fill total: sin duplicidad contable en live", async () => {
    submitMock.mockResolvedValue(outcomeFilled(0, 1));
    await executeBreakevenExitForTest(makeCycle("1"), 110, config, "live");
    expect(createdOrders).toHaveLength(0);
    const accountingWrites = cycleUpdates.filter(u => u.patch.status === "closed" || u.patch.totalQuantity !== undefined);
    expect(accountingWrites).toHaveLength(0);
  });
});

describe("TANGO-5 sistema único de ventas — PLUS cycle close", () => {
  it("nunca precontabiliza: residual → sin cierre comunicado ni escrituras", async () => {
    submitMock.mockResolvedValue(outcomeFilled(0.001, 0.999));
    await closePlusCycleForTest(makeCycle("1"), 110, config, "live", "trailing_exit");
    const types = events.map(e => e.eventType);
    expect(types).toContain("exit_partial_executed");
    expect(createdOrders).toHaveLength(0);
    expect(cycleUpdates).toHaveLength(0);
  });

  it("fill total: sin escrituras contables paralelas", async () => {
    submitMock.mockResolvedValue(outcomeFilled(0, 1));
    await closePlusCycleForTest(makeCycle("1"), 110, config, "live", "trailing_exit");
    expect(createdOrders).toHaveLength(0);
    const accountingWrites = cycleUpdates.filter(u => u.patch.status === "closed" || u.patch.realizedPnlUsd !== undefined);
    expect(accountingWrites).toHaveLength(0);
  });

  it("rechazo del venue: propagación sin escritura alguna (no precontabilización)", async () => {
    submitMock.mockRejectedValue(new Error("venue_rejected"));
    await expect(closePlusCycleForTest(makeCycle("1"), 110, config, "live", "trailing_exit")).rejects.toThrow("venue_rejected");
    expect(createdOrders).toHaveLength(0);
    expect(cycleUpdates).toHaveLength(0);
  });
});

describe("TANGO-5 sistema único de ventas — recovery close", () => {
  it("residual: sin cierre, sin escrituras paralelas", async () => {
    submitMock.mockResolvedValue(outcomeFilled(0.001, 0.999));
    await closeRecoveryCycleForTest(makeCycle("1"), 110, config, "live", "recovery_close");
    const types = events.map(e => e.eventType);
    expect(types).toContain("exit_partial_executed");
    expect(createdOrders).toHaveLength(0);
    expect(cycleUpdates).toHaveLength(0);
  });

  it("fill total: sin duplicidad contable en live", async () => {
    submitMock.mockResolvedValue(outcomeFilled(0, 1));
    await closeRecoveryCycleForTest(makeCycle("1"), 110, config, "live", "recovery_close");
    expect(createdOrders).toHaveLength(0);
    const accountingWrites = cycleUpdates.filter(u => u.patch.status === "closed" || u.patch.totalQuantity !== undefined);
    expect(accountingWrites).toHaveLength(0);
  });
});

describe("TANGO-5 sistema único de ventas — cierre manual", () => {
  it("fill parcial con residual: PnL proporcional, nunca coste íntegro; evento parcial no cierre", async () => {
    submitMock.mockResolvedValue(outcomeFilled(0.001, 0.999));
    const repoMod = await import("../../institutionalDca/IdcaRepository") as any;
    repoMod.getCycleById.mockReset?.();
    // manualCloseCycle usa repo.getCycleById: primera lectura = ciclo activo, segunda = estado final.
    const active = makeCycle("1");
    let calls = 0;
    repoMod.getCycleById.mockImplementation(async () => (++calls === 1 ? active : { ...active, status: "active" }));
    // nota: el mock del repo se inyectó via vi.mock — getCycleById está en el objeto dbFree.
    const res = await manualCloseCycle(88).catch((e: any) => ({ error: e.message }));
    if ((res as any).error) throw new Error((res as any).error);
    // coste proporcional: vendido 0.999/1 → coste consumido 99.9 no 100.
    // netValue = 0.999*110 - 0.05 = 109.84; incremento = 109.84 - 99.9 = 9.94
    expect((res as any).realizedPnlUsd).toBeCloseTo(9.94, 1);
    const types = events.map(e => e.eventType);
    expect(types).toContain("exit_partial_executed");
    expect(types).not.toContain("manual_close");
  });

  it("fill total: evento manual_close con PnL sobre coste completo", async () => {
    submitMock.mockResolvedValue(outcomeFilled(0, 1));
    const repoMod = await import("../../institutionalDca/IdcaRepository") as any;
    const active = makeCycle("1");
    let calls = 0;
    repoMod.getCycleById.mockImplementation(async () => (++calls === 1 ? active : { ...active, status: "closed" }));
    const res = await manualCloseCycle(88).catch((e: any) => ({ error: e.message }));
    if ((res as any).error) throw new Error((res as any).error);
    // vendido 1 @110 - 0.05 fee = 109.95 neto; coste 100 → PnL 9.95
    expect((res as any).realizedPnlUsd).toBeCloseTo(9.95, 2);
    const types = events.map(e => e.eventType);
    expect(types).toContain("manual_close");
  });
});

describe("TANGO-5 sistema único de ventas — emergency close all", () => {
  it("fill con residual NO cuenta como cerrado; fill total sí", async () => {
    // Dos ciclos: uno cierra total, otro queda con residual.
    activeCyclesFixture.push(makeCycle("1"), { ...makeCycle("1"), id: 89 });
    submitMock
      .mockResolvedValueOnce(outcomeFilled(0, 1))
      .mockResolvedValueOnce({ ...outcomeFilled(0.001, 0.999), intent: { clientOrderId: "IDCA_sell_89_x", exchangeOrderId: "o2" } });
    const closedCount = await emergencyCloseAll();
    expect(closedCount).toBe(1);
    expect(cancelActiveExitInstructionForCycle).toHaveBeenCalledExactlyOnceWith(88, "emergency_close_all");
    const types = events.map(e => e.eventType);
    expect(types).toContain("exit_partial_executed");
    // En live ningún ciclo se cierra por escritura paralela del caller.
    const closingWrites = cycleUpdates.filter(u => u.patch.status === "closed");
    expect(closingWrites).toHaveLength(0);
  });
});

describe("TANGO-6 §3 resultado durable — replay idempotente", () => {
  it("replay de parcial terminal (deltaFilledQty=0): NO reemite eventos ni confirma cierre", async () => {
    // Replay: el resultado durable tiene residual pero delta cero.
    submitMock.mockResolvedValue({ ...outcomeFilled(0.001, 0.999), deltaFilledQty: 0, alreadyApplied: true,
      sellSettlement: { kind: "replay", closed: false, residualQty: 0.001 } });
    await executeTrailingExitForTest(makeCycle("1"), 110, config, "live");
    // Ni evento parcial repetido, ni cierre, ni telegram, ni escrituras.
    expect(events).toHaveLength(0);
    expect(telegramMessages).toHaveLength(0);
    expect(createdOrders).toHaveLength(0);
    expect(cycleUpdates).toHaveLength(0);
  });

  it("replay en breakeven/PLUS/recovery: silencio exactamente-una-vez", async () => {
    submitMock.mockResolvedValue({ ...outcomeFilled(0.001, 0.999), deltaFilledQty: 0, alreadyApplied: true,
      sellSettlement: { kind: "replay", closed: false, residualQty: 0.001 } });
    await executeBreakevenExitForTest(makeCycle("1"), 110, config, "live");
    await closePlusCycleForTest(makeCycle("1"), 110, config, "live", "trailing_exit");
    await closeRecoveryCycleForTest(makeCycle("1"), 110, config, "live", "recovery_close");
    expect(events).toHaveLength(0);
    expect(cycleUpdates).toHaveLength(0);
    expect(createdOrders).toHaveLength(0);
  });

  it("primera aplicación de parcial terminal SÍ comunica (control)", async () => {
    submitMock.mockResolvedValue(outcomeFilled(0.001, 0.999));
    await executeTrailingExitForTest(makeCycle("1"), 110, config, "live");
    const types = events.map(e => e.eventType);
    expect(types).toContain("exit_partial_executed");
  });
});

describe("contexto de venta — frescura verificable de velas", () => {
  const H1 = 60 * 60 * 1000;
  const candle = (openTime: number) => ({ open: 100, high: 101, low: 99, close: 100, volume: 1, time: openTime });
  const series = (lastOpen: number, n = 30) => Array.from({ length: n }, (_, i) => candle(lastOpen - (n - 1 - i) * H1));

  it("velas 1h cerradas y recientes → fresh con dataAsOf del último cierre", () => {
    const now = Date.now();
    const lastOpen = Math.floor(now / H1) * H1 - H1; // última vela ya cerrada
    const r = assessExitCandles(series(lastOpen), now);
    expect(r.fresh).toBe(true);
    expect(r.dataAsOf).toBe(new Date(lastOpen + H1).toISOString());
    expect(r.intervalMs).toBe(H1);
  });

  it("última vela aún sin cerrar → candle_not_closed", () => {
    const now = Math.floor(Date.now() / H1) * H1 + H1 / 2;
    const lastOpen = Math.floor(now / H1) * H1; // vela en formación
    const r = assessExitCandles(series(lastOpen), now);
    expect(r.fresh).toBe(false);
    expect(r.reason).toBe("candle_not_closed");
  });

  it("velas viejas (>2 intervalos desde el último cierre) → stale_candles", () => {
    const now = Date.now();
    const lastOpen = Math.floor(now / H1) * H1 - 4 * H1;
    const r = assessExitCandles(series(lastOpen), now);
    expect(r.fresh).toBe(false);
    expect(r.reason).toBe("stale_candles");
    expect(r.dataAsOf).toBeTruthy();
  });

  it("intervalo no horario → unexpected_interval", () => {
    const now = Date.now();
    const base = Math.floor(now / (15 * 60 * 1000)) * (15 * 60 * 1000) - 15 * 60 * 1000;
    const r = assessExitCandles(series(base, 30).map((c, i) => ({ ...c, time: base - (29 - i) * 15 * 60 * 1000 })), now);
    expect(r.fresh).toBe(false);
    expect(r.reason).toBe("unexpected_interval");
  });

  it("menos de 20 velas → insufficient_candles", () => {
    const now = Date.now();
    const lastOpen = Math.floor(now / H1) * H1 - H1;
    const r = assessExitCandles(series(lastOpen, 10), now);
    expect(r.fresh).toBe(false);
    expect(r.reason).toBe("insufficient_candles");
  });
  it.each([60_001,60_000,59_999])("margen existente de cierre preservado con %i ms restantes", remainingMs => {
    const lastOpen = Date.UTC(2026,0,1,12);
    const result = assessExitCandles(series(lastOpen),lastOpen+H1-remainingMs);
    expect(result.fresh).toBe(remainingMs<=60_000);
    expect(result.reason).toBe(remainingMs>60_000?"candle_not_closed":undefined);
  });
});
