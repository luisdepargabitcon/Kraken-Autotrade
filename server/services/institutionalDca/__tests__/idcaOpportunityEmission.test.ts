/**
 * TANGO 7338566611-1 — aviso de oportunidad SOLO tras los controles finales.
 * Camino real del motor: checkEntry (live) → executeRealBuyWithGuard.
 * - guard rechaza  → ningún aviso, ninguna orden;
 * - guard acepta   → aviso único, declarado como evaluación (no orden ni fill);
 * - reinicio/replay → identidad durable estable: el productor deduplica.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const repoMock = vi.hoisted(() => ({
  createEvent: vi.fn(async () => ({})),
  createOrder: vi.fn(async (order: any) => order),
  createCycle: vi.fn(async (cycle: any) => {
    const stored = { id: 900, ...cycle };
    repoMock.getCycleById.mockImplementation(async id => (id === 900 ? stored : null));
    return stored;
  }),
  updateCycle: vi.fn(async (id: any, values: any) => ({ id, ...values })),
  applyBuyFillAccounting: vi.fn(async (id: any, patch: any, _fill: any, opts: any) => ({ cycle: await (repoMock.updateCycle as any)(id, patch, opts), order: null, replayed: false })),
  getCycleById: vi.fn(async () => null),
  getActiveBotCycle: vi.fn(async () => null),
  getAllActiveBotCycles: vi.fn(async () => []),
  getSimulationWallet: vi.fn(async () => ({ availableBalanceUsd: "1000", usedBalanceUsd: "0" })),
  updateSimulationWallet: vi.fn(async () => undefined),
  getClosedPlusCyclesCount: vi.fn(async () => 0),
  getClosedRecoveryCyclesCount: vi.fn(async () => 0),
  getActiveRecoveryCycles: vi.fn(async () => []),
  getTotalBotPairExposureUsd: vi.fn(async () => 0),
  getTotalPairExposureUsd: vi.fn(async () => 0),
  getAllActiveBotCyclesForPair: vi.fn(async () => []),
  getLastClosedRecoveryCycle: vi.fn(async () => null),
}));

const exitRepoMock = vi.hoisted(() => ({
  hasPendingExitInstruction: vi.fn(async () => false),
}));

const liveGuardMock = vi.hoisted(() => ({
  validateLiveBuyIntention: vi.fn(async () => ({ allowed: true, reduced: false })),
  validateSellQuantity: vi.fn(async () => ({ allowed: true })),
}));

const reconcilerMock = vi.hoisted(() => ({
  submitAndReconcile: vi.fn(async () => ({
    state: "filled",
    filledQty: 0.01,
    netFilledQty: 0.0099,
    avgPrice: 102000,
    feesUsd: 1,
    feeSource: "quote",
    sellSettlement: null,
    intent: { exchangeOrderId: "O-TEST-1", clientOrderId: "C-TEST-1" },
  })),
  reconcilePendingIntents: vi.fn(async () => []),
  sellPermitsClosure: vi.fn(() => ({ permitted: true })),
  sellBlocksClosure: vi.fn(() => ({ blocked: false })),
}));

const confluenceMock = vi.hoisted(() => ({
  evaluateIdcaEntryConfluence: vi.fn(),
  logIdcaConfluence: vi.fn(),
}));

const orionSpy = vi.hoisted(() => ({
  emitOrionOpportunity: vi.fn(),
}));

vi.mock("../IdcaRepository", () => repoMock);
vi.mock("../IdcaExitInstructionRepository", () => exitRepoMock);
vi.mock("../IdcaLiveExecutionGuard", () => liveGuardMock);
vi.mock("../IdcaLiveOrderReconciler", () => reconcilerMock);
vi.mock("../IdcaConfluenceEngine", () => confluenceMock);
const marketContextMock = vi.hoisted(() => ({
  getMarketContext: vi.fn(),
}));
vi.mock("../IdcaMarketContextService", () => ({
  idcaMarketContextService: { getMarketContext: marketContextMock.getMarketContext },
}));
vi.mock("../../orion/OrionRuntime", () => orionSpy);
vi.mock("../IdcaTelegramNotifier", () => ({
  alertBuyBlocked: vi.fn(async () => undefined),
  alertApproachingBuy: vi.fn(async () => undefined),
  alertOrderFailed: vi.fn(async () => undefined),
  alertSafetyBuy: vi.fn(async () => undefined),
  alertCycleStarted: vi.fn(async () => undefined),
  alertBuyExecuted: vi.fn(async () => undefined),
  getNearZoneThresholdPct: vi.fn(() => 1),
}));
vi.mock("../../MarketDataService", () => ({
  MarketDataService: {
    getCandleSeries: vi.fn(),
    getPrice: vi.fn(async () => 0),
    getCandles: vi.fn(async () => []),
  },
}));
vi.mock("../../exchanges/ExchangeFactory", () => ({
  ExchangeFactory: {
    getTradingExchange: vi.fn(() => ({ placeOrder: vi.fn(), createOrder: vi.fn() })),
    getDataExchange: vi.fn(() => ({ isInitialized: () => false })),
    getDataExchangeType: vi.fn(() => "kraken"),
  },
}));

import {
  __clearIdcaOhlcCacheForTest,
  __setIdcaOhlcCacheForTest,
  checkEntryForTest,
} from "../IdcaEngine";
import { MarketDataService } from "../../MarketDataService";
import { TrailingBuyManager } from "../TrailingBuyManager";

const HOUR_MS = 3_600_000;
const NOW = 1_699_999_200_000;

function makeCandles() {
  const start = NOW - 120 * HOUR_MS;
  const candles = Array.from({ length: 120 }, (_, i) => ({
    time: start + i * HOUR_MS,
    open: 110, high: 111, low: 109, close: 110, volume: 10,
  }));
  Object.assign(candles[117], { open: 100, high: 100.2, low: 99.8, close: 100 });
  Object.assign(candles[118], { open: 100.5, high: 101.2, low: 99.8, close: 101 });
  Object.assign(candles[119], { open: 100, high: 103, low: 98.5, close: 102 });
  return candles;
}

function mockHealthySeries(candles: ReturnType<typeof makeCandles>) {
  const healthCandles = candles.map(candle => ({
    openTime: candle.time,
    closeTime: candle.time + HOUR_MS,
    isClosed: candle.time + HOUR_MS <= NOW,
    open: candle.open, high: candle.high, low: candle.low, close: candle.close, volume: candle.volume,
  })).filter(candle => candle.isClosed);
  vi.mocked(MarketDataService.getCandleSeries).mockResolvedValue({
    candles: healthCandles,
    gaps: 0,
    source: "kraken",
    origin: "live",
    quality: { validity: "valid", ageMs: 0, missing: [] },
  } as any);
}

function baseConfig(): any {
  return {
    allocatedCapitalUsd: "1000",
    maxModuleExposurePct: "90",
    maxAssetExposurePct: "90",
    localHighLookbackMinutes: 720,
    smartModeEnabled: true,
    adaptivePositionSizingEnabled: false,
    marketScoreWeightsJson: {
      ema20_distance: 15, ema50_distance: 10, ema20_slope: 10, ema50_slope: 10,
      rsi: 15, relative_volume: 10, drawdown_from_high: 20, btc_condition: 10,
    },
    idcaDynamicAnchorEnabled: false,
    btcMarketGateForEthEnabled: false,
    adaptiveTpEnabled: false,
    volatilityTrailingEnabled: false,
    simulationFeePct: "0.1",
    simulationSlippagePct: "0",
    entryUiJson: { entryPolicy: { version: "v2_candidate", confluenceEnforcement: "enforced" } },
  };
}

function assetConfig(): any {
  return {
    enabled: true,
    dipReference: "hybrid",
    vwapEnabled: false,
    minDipPct: "1",
    entryMode: "assisted_entry",
    requireReboundConfirmation: false,
    reboundMinPct: "0.30",
    dynamicDistanceConfigJson: null,
    takeProfitPct: "2",
    trailingMarginPct: "1",
  };
}

function confluencePass(): any {
  return {
    decisionClass: "NORMAL_ENTRY",
    confidenceScore: 65,
    confidenceGrade: "C",
    marketRegime: "neutral_range",
    hardBlocked: false,
    hardBlockers: [],
    degradingBlockers: [],
    canArmTrailingBuy: true,
    finalRequiredDistancePct: 0.5,
    smartAdjustmentPct: 0,
  };
}

async function runLiveEntry(): Promise<void> {
  const candles = makeCandles();
  __setIdcaOhlcCacheForTest("BTC/USD", candles);
  mockHealthySeries(candles);
  confluenceMock.evaluateIdcaEntryConfluence.mockReturnValue(confluencePass());
  await checkEntryForTest("BTC/USD", 102, baseConfig(), assetConfig(), "live");
  // la emisión es best-effort fire-and-forget (import dinámico): drenar microtareas
  for (let i = 0; i < 30; i++) { await Promise.resolve(); }
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useRealTimers();
  TrailingBuyManager.clearAll();
  __clearIdcaOhlcCacheForTest();
  marketContextMock.getMarketContext.mockResolvedValue({
    pair: "BTC/USD",
    anchorPrice: 100,
    currentPrice: 95,
    atrPct: 2,
    vwapZone: "between_bands",
  });
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

describe("aviso de oportunidad tras controles finales (TANGO-1)", () => {
  it("guard rechazado → ningún aviso y ninguna orden", async () => {
    liveGuardMock.validateLiveBuyIntention.mockResolvedValueOnce({
      allowed: false, reason: "insufficient_balance",
    } as any);
    await runLiveEntry();
    expect(orionSpy.emitOrionOpportunity).not.toHaveBeenCalled();
    expect(reconcilerMock.submitAndReconcile).not.toHaveBeenCalled();
  });

  it("guard aceptado → aviso único declarado como evaluación, sin implicar orden ni fill", async () => {
    await runLiveEntry();
    expect(orionSpy.emitOrionOpportunity).toHaveBeenCalledTimes(1);
    const payload = orionSpy.emitOrionOpportunity.mock.calls[0][0];
    expect(payload.pair).toBe("BTC/USD");
    expect(payload.level).toBe(1);
    expect(payload.mode).toBe("live");
    expect(payload.reason).toContain("capital reservado");
    expect(payload.reason).toContain("no confirma orden ejecutada ni fill");
    expect(reconcilerMock.submitAndReconcile).toHaveBeenCalledTimes(1);
  });

  it("guard válido + reserva rechazada por la carrera del cap → ningún aviso (TANGO 7343881114-5)", async () => {
    reconcilerMock.submitAndReconcile.mockRejectedValueOnce(new Error("IDCA_RESERVATION_REJECTED: cap_exceeded pair=BTC/USD side=buy"));
    await runLiveEntry();
    expect(orionSpy.emitOrionOpportunity).not.toHaveBeenCalled();
  });

  it("reinicio/replay: la identidad durable es estable — el productor deduplica por ella", async () => {
    await runLiveEntry();
    const first = orionSpy.emitOrionOpportunity.mock.calls[0][0];
    orionSpy.emitOrionOpportunity.mockClear();
    await runLiveEntry();
    const second = orionSpy.emitOrionOpportunity.mock.calls[0][0];
    expect(second.evaluationId).toBe(first.evaluationId);
    expect(second.pair).toBe(first.pair);
    expect(second.level).toBe(first.level);
    expect(second.mode).toBe(first.mode);
  });
});

