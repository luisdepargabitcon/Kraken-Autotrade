// TANGO — certificación final: recorrido REAL del motor para compras live.
// A diferencia de idcaP0BuyPathE2E.test.ts (que ejercita reconciliador+repo con
// la escritura manual del writer), esta prueba usa el motor real mediante sus
// funciones exportadas para prueba (checkEntryForTest → executeRealBuyWithGuard
// → submitAndReconcile → writer atómico repo) sobre PostgreSQL desechable
// (PGlite) con venue simulado. Solo se simulan periferia no contable: mercado,
// confluencia, telegram, orion y el venue (exigido: exchange simulado).
// Cubre: (1) compra real con fills parciales quote+base — escritura exacta una
// sola vez con ids auténticos; (2) rechazo de evidencia incierta con cantidad
// positiva — ninguna escritura contable.
import fs from "fs";
import path from "path";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";

const testDatabase = vi.hoisted(() => ({ current: null as any }));
vi.mock("../../../db", () => ({
  db: new Proxy({}, { get: (_t, key) => {
    const v = testDatabase.current[key];
    return typeof v === "function" ? v.bind(testDatabase.current) : v;
  } }),
}));

// Repo REAL salvo periferia de simulación/exposición ajena a la contabilidad live.
const repoOverrides = vi.hoisted(() => ({
  getSimulationWallet: vi.fn(async () => ({ availableBalanceUsd: "100000", usedBalanceUsd: "0" })),
  updateSimulationWallet: vi.fn(async () => undefined),
  getTotalBotPairExposureUsd: vi.fn(async () => 0),
  getTotalPairExposureUsd: vi.fn(async () => 0),
  getActiveBotCycle: vi.fn(async () => null),
  getAllActiveBotCycles: vi.fn(async () => []),
  getAllActiveBotCyclesForPair: vi.fn(async () => []),
  getActiveImportedCycles: vi.fn(async () => []),
  hasActiveBotCycleForPair: vi.fn(async () => false),
  getClosedPlusCyclesCount: vi.fn(async () => 0),
  getClosedRecoveryCyclesCount: vi.fn(async () => 0),
  getActiveRecoveryCycles: vi.fn(async () => []),
  getLastClosedRecoveryCycle: vi.fn(async () => null),
}));
vi.mock("../IdcaRepository", async (importOriginal) => {
  const real = await importOriginal<any>();
  return { ...real, ...repoOverrides };
});

const exitRepoMock = vi.hoisted(() => ({ hasPendingExitInstruction: vi.fn(async () => false) }));
vi.mock("../IdcaExitInstructionRepository", () => exitRepoMock);

const confluenceMock = vi.hoisted(() => ({
  evaluateIdcaEntryConfluence: vi.fn(),
  logIdcaConfluence: vi.fn(),
}));
vi.mock("../IdcaConfluenceEngine", () => confluenceMock);

const orionSpy = vi.hoisted(() => ({ emitOrionOpportunity: vi.fn() }));
vi.mock("../../orion/OrionRuntime", () => orionSpy);

const marketContextMock = vi.hoisted(() => ({ getMarketContext: vi.fn() }));
vi.mock("../IdcaMarketContextService", () => ({
  idcaMarketContextService: { getMarketContext: marketContextMock.getMarketContext },
}));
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

// Venue simulado: controlado por el propio test mediante el estado hoisted.
const venueState = vi.hoisted(() => ({
  fills: [] as any[],
  orderStatus: "FILLED",
  placeOrderCalls: 0,
  getFillsCalls: 0,
  failFills: false,
}));
vi.mock("../../exchanges/ExchangeFactory", () => ({
  ExchangeFactory: {
    getExecutionVenue: vi.fn(() => ({
      placeOrder: vi.fn(async () => { venueState.placeOrderCalls++; return { success: true, orderId: "venue-real-eng-1", submissionState: "ACCEPTED" }; }),
      getOrder: vi.fn(async () => ({ id: "venue-real-eng-1", status: venueState.orderStatus })),
      getFills: vi.fn(async () => { venueState.getFillsCalls++; if (venueState.failFills) throw new Error("venue fills unavailable"); return venueState.fills; }),
      getBalance: vi.fn(async () => ({ USD: { available: "100000" }, BTC: { available: "10" } })),
      isInitialized: vi.fn(() => true),
    })),
    getTradingExchange: vi.fn(() => ({
      getBalance: vi.fn(async () => ({ USD: { available: "100000" }, BTC: { available: "10" } })),
      isInitialized: vi.fn(() => true),
      placeOrder: vi.fn(), createOrder: vi.fn(),
    })),
    getDataExchange: vi.fn(() => ({ isInitialized: () => false })),
    getDataExchangeType: vi.fn(() => "kraken"),
  },
}));

import { checkEntryForTest, __setIdcaOhlcCacheForTest, __clearIdcaOhlcCacheForTest } from "../IdcaEngine";
import { MarketDataService } from "../../MarketDataService";
import { TrailingBuyManager } from "../TrailingBuyManager";
import { DrizzleIdcaIntentStore } from "../IdcaLiveOrderReconciler";

function mig(name: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), "db/migrations", name), "utf8").split(String.fromCharCode(13)).join("");
}
function strip(t: string, patterns: RegExp[]): string {
  let out = t; for (const re of patterns) out = out.replace(re, ""); return out;
}
async function makeDb() {
  const pg = new PGlite();
  await pg.exec(strip(mig("007_order_intents.sql"), [/ALTER TABLE trades[\s\S]*?;/g, /CREATE INDEX IF NOT EXISTS idx_trades[\s\S]*?;/g, /COMMENT ON COLUMN trades[\s\S]*?;/g, /COMMENT ON TABLE trades[\s\S]*?;/g]));
  await pg.exec(strip(mig("087_spot_order_intents_provenance.sql"), [/ALTER TABLE bot_config[\s\S]*?;/g, /COMMENT ON[\s\S]*?;/g]));
  const m019 = mig("019_institutional_dca.sql");
  const extractTable = (name: string): string => {
    const lines = m019.split(String.fromCharCode(10));
    const out: string[] = []; let inside = false;
    for (const line of lines) {
      if (!inside && line.startsWith(`CREATE TABLE IF NOT EXISTS ${name} `)) inside = true;
      if (inside) { out.push(line); if (line.trim() === ");") break; }
    }
    return out.join(String.fromCharCode(10));
  };
  await pg.exec(extractTable("institutional_dca_cycles"));
  await pg.exec(extractTable("institutional_dca_orders"));
  await pg.exec(extractTable("institutional_dca_events"));
  await pg.exec(mig("020_idca_human_messages.sql"));
  await pg.exec(strip(mig("033_idca_exit_instructions.sql"), [/COMMENT ON[\s\S]*?;/g]));
  await pg.exec(strip(mig("038_idca_execution_traceability.sql"), [/UPDATE institutional_dca_orders[\s\S]*?;/g, /CREATE INDEX[\s\S]*?;/g, /COMMENT ON[\s\S]*?;/g]));
  await pg.exec(strip(mig("042_idca_order_fee_tracking.sql"), [/COMMENT ON[\s\S]*?;/g]));
  const { getTableColumns, getTableName } = await import("drizzle-orm");
  const schema = await import("@shared/schema");
  for (const table of [schema.institutionalDcaCycles, schema.institutionalDcaOrders, schema.institutionalDcaEvents]) {
    for (const c of Object.values(getTableColumns(table)) as any[]) {
      await pg.exec(`ALTER TABLE ${getTableName(table)} ADD COLUMN IF NOT EXISTS "${c.name}" ${c.getSQLType()}`);
    }
  }
  for (const m of ["099_idca_accounting_adjustments.sql", "100_idca_writer_provenance.sql", "101_idca_adjustment_superseded.sql", "102_idca_order_money_scale.sql"]) {
    await pg.exec(fs.readFileSync(path.resolve(process.cwd(), "db/candidate-migrations", m), "utf8").split(String.fromCharCode(13)).join(""));
  }
  return { pg, db: drizzle(pg) };
}
let sharedDbPromise: Promise<{ pg: any; db: any }> | null = null;
function sharedDb() {
  if (!sharedDbPromise) sharedDbPromise = makeDb();
  return sharedDbPromise;
}

const HOUR_MS = 3_600_000;
const NOW = 1_699_999_200_000;
function makeCandles(now: number) {
  const start = now - 120 * HOUR_MS;
  const candles = Array.from({ length: 120 }, (_, i) => ({
    time: start + i * HOUR_MS,
    open: 110, high: 111, low: 109, close: 110, volume: 10,
  }));
  Object.assign(candles[117], { open: 100, high: 100.2, low: 99.8, close: 100 });
  Object.assign(candles[118], { open: 100.5, high: 101.2, low: 99.8, close: 101 });
  Object.assign(candles[119], { open: 100, high: 103, low: 98.5, close: 102 });
  return candles;
}
function mockHealthySeries(candles: any[], now: number) {
  const healthCandles = candles.map(candle => ({
    openTime: candle.time, closeTime: candle.time + HOUR_MS,
    isClosed: candle.time + HOUR_MS <= now,
    open: candle.open, high: candle.high, low: candle.low, close: candle.close, volume: candle.volume,
  })).filter(candle => candle.isClosed);
  vi.mocked(MarketDataService.getCandleSeries).mockResolvedValue({
    candles: healthCandles, gaps: 0, source: "kraken", origin: "live",
    quality: { validity: "valid", ageMs: 0, missing: [] },
  } as any);
}
function baseConfig(): any {
  return {
    allocatedCapitalUsd: "1000", maxModuleExposurePct: "90", maxAssetExposurePct: "90",
    localHighLookbackMinutes: 720, smartModeEnabled: true, adaptivePositionSizingEnabled: false,
    marketScoreWeightsJson: {
      ema20_distance: 15, ema50_distance: 10, ema20_slope: 10, ema50_slope: 10,
      rsi: 15, relative_volume: 10, drawdown_from_high: 20, btc_condition: 10,
    },
    idcaDynamicAnchorEnabled: false, btcMarketGateForEthEnabled: false, adaptiveTpEnabled: false,
    volatilityTrailingEnabled: false, simulationFeePct: "0.1", simulationSlippagePct: "0",
    entryUiJson: { entryPolicy: { version: "v2_candidate", confluenceEnforcement: "enforced" } },
  };
}
function assetConfig(): any {
  return {
    enabled: true, dipReference: "hybrid", vwapEnabled: false, minDipPct: "1",
    entryMode: "assisted_entry", requireReboundConfirmation: false, reboundMinPct: "0.30",
    dynamicDistanceConfigJson: null, takeProfitPct: "2", trailingMarginPct: "1",
  };
}
function confluencePass(): any {
  return {
    decisionClass: "NORMAL_ENTRY", confidenceScore: 65, confidenceGrade: "C",
    marketRegime: "neutral_range", hardBlocked: false, hardBlockers: [], degradingBlockers: [],
    canArmTrailingBuy: true, finalRequiredDistancePct: 0.5, smartAdjustmentPct: 0,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  TrailingBuyManager.clearAll();
  __clearIdcaOhlcCacheForTest();
  venueState.fills = [];
  venueState.orderStatus = "FILLED";
  venueState.placeOrderCalls = 0;
  venueState.getFillsCalls = 0;
  venueState.failFills = false;
  marketContextMock.getMarketContext.mockResolvedValue({
    pair: "BTC/USD", anchorPrice: 100, currentPrice: 95, atrPct: 2, vwapZone: "between_bands",
  });
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

describe("TANGO E2E motor real: checkEntry → executeRealBuyWithGuard → reconciliador real → writer repo real", () => {
  it("compra con fills parciales quote+base: escritura exacta una sola vez con ids auténticos, cero duplicados en reconciliación posterior", async () => {
    const { db } = await sharedDb();
    testDatabase.current = db;
    const now = NOW;
    const candles = makeCandles(now);
    __setIdcaOhlcCacheForTest("BTC/USD", candles);
    mockHealthySeries(candles, now);
    confluenceMock.evaluateIdcaEntryConfluence.mockReturnValue(confluencePass());
    // Venue: orden llenada con dos fills parciales — fee quote en uno, fee base en otro.
    // Escala realista: el motor dimensiona ~225 USD a precio 102 (~2.2 BTC).
    // Fees proporcionales reales tipo Revolut X: quote 0.09% en un fill, base 0.09% en otro.
    venueState.fills = [
      { id: "reng-f1", order_id: "venue-real-eng-1", symbol: "BTC/USD", quantity: 1.1, price: 102, fee: 0.10098, fee_asset: "USD", fee_evidence: "venue_amount" },
      { id: "reng-f2", order_id: "venue-real-eng-1", symbol: "BTC/USD", quantity: 1.1, price: 102, fee: 0.00099, fee_asset: "BTC", fee_evidence: "venue_amount" },
    ];
    await checkEntryForTest("BTC/USD", 102, baseConfig(), assetConfig(), "live");
    for (let i = 0; i < 30; i++) { await Promise.resolve(); }
    // El venue fue contactado exactamente una vez para colocar la orden.
    expect(venueState.placeOrderCalls).toBe(1);
    // Contabilidad real en la base de datos: exactamente una orden de compra con ids auténticos.
    const orders = await db.execute(sql`SELECT * FROM institutional_dca_orders WHERE side='buy' ORDER BY id`);
    expect(orders.rows.length).toBe(1);
    const row: any = orders.rows[0];
    const ids = JSON.parse(row.fill_ids_json ?? "[]");
    expect([...ids].sort()).toEqual(["reng-f1", "reng-f2"]);
    expect(row.execution_status).toBe("filled");
    // Cantidades exactas del venue, jamás planificadas.
    expect(Math.abs(Number(row.gross_base_qty) - 2.2)).toBeLessThan(1e-9);
    // El ciclo refleja la compra exactamente una vez.
    const cycle = await db.execute(sql`SELECT * FROM institutional_dca_cycles WHERE id=${row.cycle_id}`);
    const cyc: any = cycle.rows[0];
    expect(Number(cyc.buy_count)).toBe(1);
    expect(Math.abs(Number(cyc.total_quantity) - Number(row.net_base_qty))).toBeLessThan(1e-9);
    // La intención durable existe una sola vez — la reconciliación posterior no reenvía.
    const intents = await db.execute(sql`SELECT client_order_id FROM order_intents WHERE engine_owner='IDCA'`);
    expect(intents.rows.length).toBe(1);
    expect(venueState.placeOrderCalls).toBe(1);
  }, 120_000);

  it("evidencia incierta con cantidad positiva: el motor NO escribe contabilidad", async () => {
    const { db } = await sharedDb();
    testDatabase.current = db;
    const now = NOW;
    const candles = makeCandles(now);
    __setIdcaOhlcCacheForTest("BTC/USD", candles);
    mockHealthySeries(candles, now);
    confluenceMock.evaluateIdcaEntryConfluence.mockReturnValue(confluencePass());
    // Venue: fills con cantidad positiva pero evidencia de fee AUSENTE — incierto.
    venueState.fills = [
      { id: "runc-f1", order_id: "venue-real-eng-1", symbol: "BTC/USD", quantity: 2.2, price: 102, fee: null, fee_asset: null, fee_evidence: "missing" },
    ];
    // Isolate from the preceding positive scenario; an early scope/cap guard
    // must not make this negative test pass without contacting the fake venue.
    // These are exclusively the disposable PGlite tables created by makeDb.
    await db.execute(sql`DELETE FROM order_intents WHERE engine_owner='IDCA'`);
    await db.execute(sql`DELETE FROM institutional_dca_orders`);
    await db.execute(sql`DELETE FROM institutional_dca_events`);
    await db.execute(sql`DELETE FROM institutional_dca_cycles`);
    const ordersBefore = await db.execute(sql`SELECT COUNT(*)::int n FROM institutional_dca_orders`);
    const n0 = Number(ordersBefore.rows[0].n);
    const dirtyBefore = await db.execute(sql`SELECT COUNT(*)::int n FROM institutional_dca_cycles WHERE CAST(total_quantity AS numeric) > 0 AND pair='BTC/USD'`);
    const d0 = Number(dirtyBefore.rows[0].n);
    await checkEntryForTest("BTC/USD", 102, baseConfig(), assetConfig(), "live");
    for (let i = 0; i < 30; i++) { await Promise.resolve(); }
    expect(venueState.placeOrderCalls).toBe(1);
    expect(venueState.getFillsCalls).toBeGreaterThan(0);
    const intents=await db.execute(sql`SELECT status,reason FROM order_intents WHERE engine_owner='IDCA'`);
    expect(intents.rows).toHaveLength(1);
    expect(intents.rows[0].status).toBe("uncertain");
    // La evidencia incierta jamás se contabiliza: ninguna orden nueva en la base de datos.
    const ordersAfter = await db.execute(sql`SELECT COUNT(*)::int n FROM institutional_dca_orders`);
    expect(Number(ordersAfter.rows[0].n)).toBe(n0);
    // Ningún ciclo quedó con cantidad de esta evidencia incierta.
    const dirty = await db.execute(sql`SELECT COUNT(*)::int n FROM institutional_dca_cycles WHERE CAST(total_quantity AS numeric) > 0 AND pair='BTC/USD'`);
    expect(Number(dirty.rows[0].n)).toBe(d0);
  }, 120_000);
});
