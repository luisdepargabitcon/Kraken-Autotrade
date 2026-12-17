// P5 — joint validation: P3 intelligent entries + P4 intelligent exits through
// the REAL Engine consumers against disposable PostgreSQL. Entries go through
// performEntryCheck + checkEntry (never direct repo handoff); exits through the
// real dispatchers handleActiveState / handleTrailingState / handleTpArmedState
// — the SIM sell commits via the single transactional port.
// Full cycle per arm: BUY → safety order → protection/TP arm → trailing →
// SMART/protection SELL → PnL/fees/wallet → restart → new cycle.
import { beforeAll, afterAll, describe, expect, it, vi } from "vitest";
import { startP1Database } from "../../__tests__/p1IsolatedPostgres";
import { clearEntrySignalControllersForTest } from "../IdcaEntrySignalState";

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
const LEGACY_ENTRY = { enabled: false, version: "legacy", reboundVariant: "legacy" };
const LEGACY_EXIT = { enabled: false, version: "legacy" };
const V2_ENTRY = { enabled: true, version: "v2_candidate", reboundVariant: "a1c_combined", confluenceEnforcement: "diagnostic" };
// Variant that lets SMART EXIT win the OCO: adaptive trailing off so the only
// armed floors are BE + profit lock; a shallow drop keeps price above them.
const V4_SMART_FIRST = { ...V4_POLICY, adaptiveTrailingEnabled: false };
const ZERO_FEES = { simulationFeePct: "0", executionFeesJson: { exchange: "kraken", makerFeePct: 0, takerFeePct: 0 } } as any;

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
  await repo.updateSimulationWallet({ availableBalanceUsd: "1000", usedBalanceUsd: "0", totalOrdersSimulated: 0, totalCyclesSimulated: 0, realizedPnlUsd: "0" });
}

function flatCandles(close: number) {
  const now = Math.floor(Date.now() / HOUR) * HOUR;
  return Array.from({ length: 300 }, (_, i) => ({ time: now - (300 - i) * HOUR, open: close, high: close * 1.01, low: close * 0.99, close, volume: 10 }));
}

// Choppy bearish tape: oscillating decline — CHOP regime + deteriorating
// structure so the real SmartExitEngine scores an exit.
function choppyBearishCandles() {
  const now = Math.floor(Date.now() / HOUR) * HOUR;
  const closes = [
    ...Array.from({ length: 24 }, (_, i) => 118 - i * 0.4),
    112, 114, 109, 112, 106, 110, 103, 107, 100, 104, 98, 102, 96,
  ];
  // Last candle = newest closed slot. The in-memory wipe before the exit
  // phase clears observation state, so this tape starts a fresh observation.
  return closes.map((c, i) => ({ time: now - (closes.length - i) * HOUR, open: c * 1.002, high: c * 1.008, low: c * 0.992, close: c, volume: 100 }));
}

async function wipeInMemoryExitState(cycleId: number) {
  const { idcaExitManager } = await import("../IdcaExitManager");
  const { resetIdcaCandidateExitState } = await import("../IdcaSmartExitPolicy");
  idcaExitManager.clearExitState(cycleId);
  resetIdcaCandidateExitState();
}

beforeAll(async () => {
  h = await startP1Database();
  await applySchema();
  repo = await import("../IdcaRepository");
  engine = await import("../IdcaEngine");
  await repo.getIdcaConfig();
  await repo.updateIdcaConfig({
    mode: "simulation", enabled: true, allocatedCapitalUsd: "1000",
    maxAssetExposurePct: "20", smartModeEnabled: true,
    simulationInitialBalanceUsd: "1000", simulationFeePct: "0", simulationSlippagePct: "0",
    ...ZERO_FEES,
  } as any);
  await repo.getSimulationWallet();
  for (const pair of ["BTC/USD", "ETH/USD"]) {
    await repo.getAssetConfig(pair);
    await repo.upsertAssetConfig(pair, {
      enabled: true, vwapEnabled: false, breakevenEnabled: true, protectionActivationPct: "1.00", beNetBufferPct: "0.30",
      trailingActivationPct: "3.50", trailingMarginPct: "1.50", takeProfitPct: "15.00",
      safetyOrderEnabled: true, safetyOrdersJson: [{ dipPct: 5, sizeMultiplier: 1 }],
      entryMode: "assisted_entry", requireReboundConfirmation: false, trailingBuyEnabled: false,
      trailingBuyLevel1ConfigJson: { enabled: false },
    } as any);
    const candles = flatCandles(110);
    ports.series.mockResolvedValue({ candles: candles.map(c => ({ ...c, openTime: c.time, closeTime: c.time + HOUR, isClosed: true })), gaps: 0, source: "kraken", origin: "live", quality: { validity: "valid", ageMs: 0, missing: [] } });
    ports.candles.mockResolvedValue(candles);
  }
}, 240000);
afterAll(async () => { if (h) await h.close(); }, 30000);

const pnl = (avg: number, price: number) => ((price - avg) / avg) * 100;

/** Real entry through performEntryCheck + checkEntry (P3 consumer). */
async function realEntry(pair: string, price: number, entryCandles?: any[]) {
  await repo.updateIdcaConfig(ZERO_FEES);
  const cfg = await repo.getIdcaConfig();
  const asset = (await repo.getAssetConfig(pair))!;
  const candles = entryCandles ?? flatCandles(110);
  engine.__setIdcaOhlcCacheForTest(pair, candles);
  ports.candles.mockResolvedValue(candles);
  const check = await engine.performEntryCheckForTest(pair, price, cfg, asset, "simulation");
  expect(check.allowed).toBe(true);
  await engine.checkEntryForTest(pair, price, cfg, asset, "simulation");
  const cycle = await repo.getActiveCycle(pair, "simulation");
  expect(cycle).not.toBeNull();
  return cycle!;
}

/** Real safety order through checkSafetyBuy (durable + wallet debit). */
async function realSafetyBuy(cycle: any, price: number) {
  const cfg = await repo.getIdcaConfig();
  const asset = (await repo.getAssetConfig(cycle.pair))!;
  const before = await repo.getCycleById(cycle.id);
  await engine.checkSafetyBuyForTest(cycle, price, cfg, asset, "simulation");
  const after = await repo.getCycleById(cycle.id);
  return { before, after };
}

interface LifecycleResult { cycle: any; sells: any[]; closeReason: string; pair: string }

/** Full cycle driven exclusively through real Engine consumers. */
async function runLifecycle(pair: string, opts: { smartExitTape?: boolean } = {}): Promise<LifecycleResult> {
  const cfg = await repo.getIdcaConfig();
  const asset = (await repo.getAssetConfig(pair))!;

  // ─── Entry: real checkEntry at a dip (base ~110 → buy at 100) ───
  const cycle = await realEntry(pair, 100);
  // Environment normalization: `started_at` is a naive (no-TZ) column and in
  // this environment the embedded PG/driver pair reads it back ~1h ahead of
  // Date.now(), making SmartExitEngine see a NEGATIVE position age — its
  // fail-safe minPositionAgeSec guard then (correctly) refuses to score.
  // Backdate so the real engine path sees a mature position.
  await h.raw.query("UPDATE institutional_dca_cycles SET started_at = $1 WHERE id = $2", [new Date(Date.now() - 3 * HOUR), cycle.id]);
  const walletAfterBuy = await repo.getSimulationWallet();
  expect(parseFloat(walletAfterBuy.usedBalanceUsd)).toBeGreaterThan(0);

  // ─── Safety order: real checkSafetyBuy below nextBuyPrice ───
  const { before: preSafety, after: postSafety } = await realSafetyBuy(cycle, 94);
  const safetyBought = postSafety && Number(postSafety.buyCount) > Number(preSafety?.buyCount ?? 0);
  let cur: any = safetyBought ? postSafety : cycle;

  // ─── Rise: protection arms (+1%), trailing activates (+3.5%) ───
  const avg = parseFloat(cur.avgEntryPrice);
  const trail = (p: number) => avg * (1 + p / 100);
  await engine.handleActiveStateForTest(cur, trail(1.5), pnl(avg, trail(1.5)), cfg, asset, "simulation");
  await engine.handleActiveStateForTest(cur, trail(4), pnl(avg, trail(4)), cfg, asset, "simulation");
  await engine.handleActiveStateForTest(cur, trail(8), pnl(avg, trail(8)), cfg, asset, "simulation");
  cur = await repo.getCycleById(cycle.id);
  expect(cur.protectionArmedAt).not.toBeNull();
  expect(cur.status).toBe("trailing_active");

  // ─── Restart proof BEFORE the exit: wipe memory, durable state must
  //     re-seed protection (checkpoint durable or cycle fields). ───
  await wipeInMemoryExitState(cycle.id);
  cur = await repo.getCycleById(cycle.id);
  expect(cur.status).toBe("trailing_active");

  // ─── Peak then deterioration — real dispatchers decide the exit. ───
  if (opts.smartExitTape) {
    const tape = choppyBearishCandles();
    engine.__setIdcaOhlcCacheForTest(pair, tape);
    ports.candles.mockResolvedValue(tape);
  }
  await engine.handleTrailingStateForTest(cur, trail(10), cfg, asset, "simulation");
  cur = await repo.getCycleById(cycle.id);
  if (opts.smartExitTape) {
    // Shallow drops above the protective floor — the smart candidate gets a
    // real chance to fire on deteriorating tape before hard protection hits.
    for (const pct of [9.4, 8.6, 7.8]) {
      if (cur.status === "closed") break;
      await engine.handleTrailingStateForTest(cur, trail(pct), cfg, asset, "simulation");
      cur = await repo.getCycleById(cycle.id);
    }
  }
  if (cur.status !== "closed") {
    await engine.handleTrailingStateForTest(cur, trail(7.5), cfg, asset, "simulation");
    cur = await repo.getCycleById(cycle.id);
  }
  if (cur.status !== "closed") {
    await engine.handleTrailingStateForTest(cur, trail(3), cfg, asset, "simulation");
    cur = await repo.getCycleById(cycle.id);
  }
  expect(cur.status).toBe("closed");
  expect(cur.closeReason).toBeTruthy();

  const sells = (await h.raw.query("SELECT * FROM institutional_dca_orders WHERE cycle_id=$1 AND side='sell'", [cycle.id])).rows;
  expect(sells.length).toBe(1);
  expect(parseFloat(sells[0].price)).toBeGreaterThan(0);

  // ─── Restart AFTER the exit: closed cycle must NOT resurrect. ───
  await wipeInMemoryExitState(cycle.id);
  const refetched = await repo.getCycleById(cycle.id);
  await engine.handleTrailingStateForTest(refetched as any, trail(-30), cfg, asset, "simulation");
  const sellsAfter = (await h.raw.query("SELECT count(*)::int AS n FROM institutional_dca_orders WHERE cycle_id=$1 AND side='sell'", [cycle.id])).rows[0].n;
  expect(sellsAfter).toBe(1);

  return { cycle: cur, sells, closeReason: cur.closeReason, pair };
}

async function setPolicies(entryPolicy: any, exitPolicy: any) {
  return repo.updateIdcaConfig({ entryUiJson: { entryPolicy, exitPolicy }, ...ZERO_FEES } as any);
}

describe("P5 joint lifecycle — real Engine + disposable PostgreSQL", () => {
  it("combo legacy/legacy: full BTC cycle through real entry + dispatcher exits", async () => {
    await resetState();
    await setPolicies(LEGACY_ENTRY, LEGACY_EXIT);
    const r = await runLifecycle("BTC/USD");
    expect(r.closeReason).toBeTruthy();
    const orders = (await h.raw.query("SELECT side FROM institutional_dca_orders WHERE cycle_id=$1 ORDER BY id", [r.cycle.id])).rows;
    expect(orders[0].side).toBe("buy");
    expect(orders[orders.length - 1].side).toBe("sell");
    // Accounting invariant on close: zero quantity with zero capital.
    expect(parseFloat(r.cycle.totalQuantity)).toBe(0);
    expect(parseFloat(r.cycle.capitalUsedUsd)).toBe(0);
    expect(ports.send).not.toHaveBeenCalled();
  }, 120000);

  it("combo V2/legacy: V2 entry controller drives the buy, legacy exits close", async () => {
    await resetState();
    clearEntrySignalControllersForTest();
    await setPolicies(V2_ENTRY, LEGACY_EXIT);
    const cfg = await repo.getIdcaConfig();
    await engine.recoverEntrySignals(cfg);
    const r = await runLifecycle("ETH/USD");
    expect(r.closeReason).toBeTruthy();
    expect(r.sells.length).toBe(1);
    // Entry evidence: durable signal id bound to the cycle.
    expect((r.cycle.basePriceMetaJson as any)?.entrySignalId).toBeTruthy();
    expect(ports.send).not.toHaveBeenCalled();
  }, 120000);

  it("combo legacy/V4: SMART EXIT is a REAL sell motive — OCO candidate decides the close", async () => {
    await resetState();
    await setPolicies(LEGACY_ENTRY, V4_SMART_FIRST);
    const r = await runLifecycle("BTC/USD", { smartExitTape: true });
    expect(r.closeReason).toBeTruthy();
    expect(r.closeReason).toBe("smart_exit");
    // Durable protection checkpoint evidence for the candidate arm.
    const cps = (await h.raw.query("SELECT payload_json FROM institutional_dca_events WHERE cycle_id=$1 AND event_type='exit_protection_checkpoint'", [r.cycle.id])).rows;
    expect(cps.length).toBeGreaterThanOrEqual(1);
    expect(ports.send).not.toHaveBeenCalled();
  }, 120000);

  it("combo V2/V4: simultaneous BTC+ETH full cycles on a shared wallet, restart-safe", async () => {
    await resetState();
    clearEntrySignalControllersForTest();
    await setPolicies(V2_ENTRY, V4_POLICY);
    const cfg = await repo.getIdcaConfig();
    await engine.recoverEntrySignals(cfg);
    const [btc, eth] = await Promise.all([
      runLifecycle("BTC/USD", { smartExitTape: true }),
      runLifecycle("ETH/USD"),
    ]);
    for (const r of [btc, eth]) {
      expect(r.sells.length).toBe(1);
      expect(r.closeReason).toBeTruthy();
      expect(parseFloat(r.cycle.capitalUsedUsd)).toBe(0);
    }
    // Shared wallet conservation: available + occupied == initial + realized PnL.
    const wallet = await repo.getSimulationWallet();
    const avail = parseFloat(wallet.availableBalanceUsd);
    const used = parseFloat(wallet.usedBalanceUsd);
    const realized = parseFloat(wallet.realizedPnlUsd ?? "0");
    expect(used).toBe(0);
    expect(avail + used).toBeCloseTo(1000 + realized, 2);
    // New cycle after restart: real entry again on the same pair.
    clearEntrySignalControllersForTest();
    await engine.recoverEntrySignals(await repo.getIdcaConfig());
    const second = await realEntry("BTC/USD", 100);
    expect(second.id).not.toBe(btc.cycle.id);
    expect(parseFloat((await repo.getSimulationWallet()).usedBalanceUsd)).toBeGreaterThan(0);
    expect(ports.send).not.toHaveBeenCalled();
  }, 180000);
});
