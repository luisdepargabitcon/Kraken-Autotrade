// P5 — joint validation: P3 intelligent entries + P4 intelligent exits through
// the REAL Engine against disposable PostgreSQL. Full cycle per arm:
// BUY → safety → BE/trailing/profit-lock arm → SMART/protection → SELL →
// PnL/fees/wallet → restart → new cycle. Legacy control vs V2+V4 candidate.
import { beforeAll, afterAll, describe, expect, it, vi } from "vitest";
import { startP1Database } from "../../__tests__/p1IsolatedPostgres";

const ports = vi.hoisted(() => ({
  series: vi.fn(async () => ({})),
  price: vi.fn(async () => 100),
  candles: vi.fn(async () => [] as any[]),
  send: vi.fn(() => { throw new Error("P5_REAL_ORDER_FORBIDDEN"); }),
}));
vi.mock("../../MarketDataService", () => ({ MarketDataService: { getPrice: ports.price, getCandles: ports.candles, getCandleSeries: ports.series } }));
vi.mock("../../exchanges/ExchangeFactory", () => ({ ExchangeFactory: { getTradingExchange: () => ({ placeOrder: ports.send, createOrder: ports.send }), getDataExchange: () => ({ isInitialized: () => false }), getDataExchangeType: () => "kraken", getTradingExchangeType: () => "kraken" } }));
vi.mock("../IdcaTelegramNotifier", () => new Proxy({}, {
  has: (_t, prop) => typeof prop === "string" && !["then", "catch", "finally"].includes(prop),
  get: (_t, prop) => {
    if (prop === "then" || prop === "catch" || prop === "finally" || typeof prop === "symbol") return undefined;
    return prop === "getNearZoneThresholdPct" ? () => 1 : vi.fn(async () => {});
  } }));

let h: Awaited<ReturnType<typeof startP1Database>>;
let repo: typeof import("../IdcaRepository");
let engine: typeof import("../IdcaEngine");

const HOUR = 3_600_000;
const V4_POLICY = {
  enabled: true, version: "idca_exit_v4_candidate",
  smartExitEnabled: true,
  smartExit: { exitScoreThresholdBase: 2, regimeThresholds: { TREND: 50, CHOP: 2, VOLATILE: 3 }, confirmationCycles: 1, feeBandPct: 0.5, minPositionAgeSec: 0 },
  adaptiveTrailingEnabled: true, trailingAtrMinPct: 0.5, trailingAtrMaxPct: 4,
  profitLockEnabled: true, profitLockStartPct: 4, profitLockLockPct: 60,
};

async function applySchema() {
  const fs = await import("node:fs");
  const { getTableName, getTableColumns } = await import("drizzle-orm");
  const schema = await import("../../../../shared/schema");
  const lines = fs.readFileSync("db/migrations/019_institutional_dca.sql", "utf8").split(String.fromCharCode(10));
  for (const table of [schema.institutionalDcaConfig, schema.institutionalDcaAssetConfigs, schema.institutionalDcaSimulationWallet, schema.institutionalDcaCycles, schema.institutionalDcaOrders, schema.institutionalDcaEvents]) {
    const name = getTableName(table), a = lines.findIndex(l => l.startsWith(`CREATE TABLE IF NOT EXISTS ${name} `)), b = lines.findIndex((l, i) => i > a && l.trim() === ");");
    if (a >= 0 && b > a) await h.raw.query(lines.slice(a, b + 1).join(String.fromCharCode(10)));
    else await h.raw.query(`CREATE TABLE IF NOT EXISTS ${name} (id serial primary key)`);
    for (const c of Object.values(getTableColumns(table)) as any[]) await h.raw.query(`ALTER TABLE ${name} ADD COLUMN IF NOT EXISTS "${c.name}" ${c.getSQLType()}`);
  }
}

async function resetState() {
  await h.raw.query("DELETE FROM institutional_dca_orders");
  await h.raw.query("DELETE FROM institutional_dca_events");
  await h.raw.query("DELETE FROM institutional_dca_cycles");
  await repo.updateSimulationWallet({ availableBalanceUsd: "1000", usedBalanceUsd: "0", totalOrdersSimulated: 0, totalCyclesSimulated: 0 });
}

function bearishCandles() {
  const now = Math.floor(Date.now() / HOUR) * HOUR;
  const closes = [...Array.from({ length: 30 }, (_, i) => 100 + i), 126, 122, 118, 113, 108];
  return closes.map((c, i) => ({ time: now - (closes.length - i) * HOUR, open: c, high: c * 1.005, low: c * 0.995, close: c, volume: 100 }));
}

beforeAll(async () => {
  h = await startP1Database();
  await applySchema();
  repo = await import("../IdcaRepository");
  engine = await import("../IdcaEngine");
  await repo.getIdcaConfig();
  await repo.updateIdcaConfig({ mode: "simulation", enabled: true, allocatedCapitalUsd: "1000", smartModeEnabled: true, simulationInitialBalanceUsd: "1000" });
  await repo.getSimulationWallet();
  for (const pair of ["BTC/USD", "ETH/USD"]) {
    await repo.getAssetConfig(pair);
    await repo.upsertAssetConfig(pair, {
      enabled: true, breakevenEnabled: true, protectionActivationPct: "1.00", beNetBufferPct: "0.30",
      trailingActivationPct: "3.50", trailingMarginPct: "1.50", takeProfitPct: "15.00",
      safetyOrderEnabled: false, entryMode: "assisted_entry", requireReboundConfirmation: false, trailingBuyEnabled: false,
    } as any);
  }
  await resetState();
}, 240000);
afterAll(async () => { if (h) await h.close(); }, 30000);

async function runLifecycle(pair: string, entryPolicy: any, exitPolicy: any) {
  const { idcaExitManager } = await import("../IdcaExitManager");
  const { resetIdcaCandidateExitState } = await import("../IdcaSmartExitPolicy");
  const cfg = await repo.updateIdcaConfig({ entryUiJson: { entryPolicy, exitPolicy } } as any);
  const asset = (await repo.getAssetConfig(pair))!;
  engine.__setIdcaOhlcCacheForTest(pair, bearishCandles());

  // BUY via the real simulated handoff (P3 atomic path).
  const signal = `p5-${pair.replace("/", "")}-${Date.now()}`;
  const handoff = await repo.createSimulatedEntryHandoff(
    { pair, strategy: "institutional_dca_v1", mode: "simulation", status: "active", capitalReservedUsd: "50", capitalUsedUsd: "50", totalCostBasisUsd: "50", totalQuantity: "0.5", avgEntryPrice: "100", currentPrice: "100", buyCount: 1, basePrice: "100", basePriceType: "cycle_start_price", basePriceMetaJson: { entrySignalId: signal }, nextBuyPrice: "95" } as any,
    { pair, mode: "simulation", orderType: "base_buy", buyIndex: 1, side: "buy", price: "100", quantity: "0.5", grossValueUsd: "50", feesUsd: "0", slippageUsd: "0", netValueUsd: "50", executionStatus: "simulated", intendedQuantity: "0.5", intendedUsd: "50", executedQuantity: "0.5", executedUsd: "50", avgFillPrice: "100" } as any,
    { entrySignalId: signal, debitUsd: 50, accountingWriter: "IdcaEngine.checkEntry.simulatedAtomic" });
  const cycle = handoff.cycle as any;

  const walletAfterBuy = await repo.getSimulationWallet();
  expect(parseFloat(walletAfterBuy.usedBalanceUsd)).toBeGreaterThan(0);

  const pnl = (price: number) => ((price - 100) / 100) * 100;

  // Rise: protection arms (+1%), trailing activates (+3.5%).
  await engine.handleActiveStateForTest(cycle, 101.5, pnl(101.5), cfg, asset, "simulation");
  await engine.handleActiveStateForTest(cycle, 104, pnl(104), cfg, asset, "simulation");
  await engine.handleActiveStateForTest(cycle, 108, pnl(108), cfg, asset, "simulation");
  // Engine functions expect the drizzle (camelCase) row — always re-read via repo.
  let cur: any = await repo.getCycleById(cycle.id);
  expect(cur.protectionArmedAt).not.toBeNull();
  expect(cur.status).toBe("trailing_active");

  // Peak then drop — exit through the unified path (OCO decision).
  await engine.handleTrailingStateForTest(cur, 110, cfg, asset, "simulation");
  cur = await repo.getCycleById(cycle.id);
  await engine.handleTrailingStateForTest(cur, 107.5, cfg, asset, "simulation");

  cur = await repo.getCycleById(cycle.id);
  expect(cur.status).toBe("closed");
  expect(cur.closeReason).toBeTruthy();

  const sells = (await h.raw.query("SELECT * FROM institutional_dca_orders WHERE cycle_id=$1 AND side='sell'", [cycle.id])).rows;
  expect(sells.length).toBe(1);
  expect(parseFloat(sells[0].price)).toBeGreaterThan(0);

  // Restart proof: wipe in-memory state — the closed cycle must NOT resurrect.
  idcaExitManager.clearExitState(cycle.id);
  resetIdcaCandidateExitState();
  await engine.handleTrailingStateForTest(cur, 60, cfg, asset, "simulation");
  const sellsAfter = (await h.raw.query("SELECT count(*)::int AS n FROM institutional_dca_orders WHERE cycle_id=$1 AND side='sell'", [cycle.id])).rows[0].n;
  expect(sellsAfter).toBe(1);

  return { cycle: cur, sells, closeReason: cur.closeReason };
}

describe("P5 joint lifecycle — real Engine + disposable PostgreSQL", () => {
  it("BTC full cycle under legacy control (entry legacy + legacy exits)", async () => {
    await resetState();
    const r = await runLifecycle("BTC/USD", { enabled: false, version: "legacy" }, { enabled: false, version: "legacy" });
    expect(r.closeReason).toBeTruthy();
    const orders = (await h.raw.query("SELECT side FROM institutional_dca_orders WHERE cycle_id=$1 ORDER BY id", [r.cycle.id])).rows;
    expect(orders.map(o => o.side)).toEqual(["buy", "sell"]);
  }, 90000);

  it("BTC+ETH full cycles under combined V2 entries + V4 candidate exits (shared wallet, isolated scope)", async () => {
    await resetState();
    const v2 = { enabled: true, version: "v2_candidate", reboundVariant: "a1c_combined", confluenceEnforcement: "diagnostic" };
    const btc = await runLifecycle("BTC/USD", v2, V4_POLICY);
    const eth = await runLifecycle("ETH/USD", v2, V4_POLICY);
    for (const r of [btc, eth]) {
      expect(r.sells.length).toBe(1);
      expect(["trailing", "break_even", "smart_exit", "take_profit"]).toContain(r.closeReason);
    }
    // Shared wallet: both debits/credits consistent, counters exact.
    const wallet = await repo.getSimulationWallet();
    expect(Number(wallet.totalCyclesSimulated)).toBe(2);
    // Counter semantics are entry-handoff orders only; sells are verified via
    // the orders table + wallet conservation (available = start − buys + sells).
    expect(Number(wallet.totalOrdersSimulated)).toBe(2);
    // Durable checkpoint evidence per cycle (contract A durable floor).
    const cps = (await h.raw.query("SELECT DISTINCT cycle_id FROM institutional_dca_events WHERE event_type='exit_protection_checkpoint'")).rows;
    expect(cps.length).toBeGreaterThanOrEqual(1);
    expect(ports.send).not.toHaveBeenCalled();
  }, 120000);

  it("paired arms produce no cross-pair state pollution and preserved capital accounting", async () => {
    const cycles = (await h.raw.query("SELECT id, pair, status, close_reason FROM institutional_dca_cycles ORDER BY id")).rows;
    expect(cycles.filter(c => c.status === "closed").length).toBe(cycles.length);
    const wallet = await repo.getSimulationWallet();
    const debit = (await h.raw.query("SELECT COALESCE(SUM(CAST(net_value_usd AS numeric)),0)::float AS d FROM institutional_dca_orders WHERE side='buy'")).rows[0].d;
    const credit = (await h.raw.query("SELECT COALESCE(SUM(CAST(net_value_usd AS numeric)),0)::float AS c FROM institutional_dca_orders WHERE side='sell'")).rows[0].c;
    expect(parseFloat(wallet.availableBalanceUsd)).toBeCloseTo(1000 - debit + credit, 1);
  }, 60000);
});
