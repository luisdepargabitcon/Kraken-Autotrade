// P4/P5 — SIM close accounting via the exclusive transactional port
// recordSimulatedExitHandoff, driven through the real Engine sell routes
// (executeTrailingExit / executeBreakevenExit / armTakeProfit). Exact numeric
// example mandated by TANGO + write-boundary / interruption / concurrency /
// durable-checkpoint proofs on disposable PostgreSQL.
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
const r2 = (v: number) => Math.round(v * 100) / 100;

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
    executionFeesJson: { exchange: "kraken", makerFeePct: 0, takerFeePct: 0 },
    entryUiJson: { entryPolicy: { version: "legacy", reboundVariant: "legacy", enabled: false }, exitPolicy: { enabled: false } },
  } as any);
  await repo.getSimulationWallet();
  for (const pair of ["BTC/USD", "ETH/USD"]) {
    await repo.getAssetConfig(pair);
    await repo.upsertAssetConfig(pair, {
      enabled: true, vwapEnabled: false, breakevenEnabled: true, protectionActivationPct: "1.00", beNetBufferPct: "0.30",
      trailingActivationPct: "3.50", trailingMarginPct: "1.50", takeProfitPct: "15.00",
      safetyOrderEnabled: false, entryMode: "assisted_entry", requireReboundConfirmation: false, trailingBuyEnabled: false,
      trailingBuyLevel1ConfigJson: { enabled: false },
    } as any);
    const candles = flatCandles(110);
    engine.__setIdcaOhlcCacheForTest(pair, candles);
    ports.series.mockResolvedValue({ candles: candles.map(c => ({ ...c, openTime: c.time, closeTime: c.time + HOUR, isClosed: true })), gaps: 0, source: "kraken", origin: "live", quality: { validity: "valid", ageMs: 0, missing: [] } });
    ports.candles.mockResolvedValue(candles);
  }
}, 240000);
afterAll(async () => { if (h) await h.close(); }, 30000);

async function realEntry(pair: string, price: number) {
  // Entries are always fee-free so capital numbers stay exact (TANGO example).
  await repo.updateIdcaConfig({ simulationFeePct: "0", executionFeesJson: { exchange: "kraken", makerFeePct: 0, takerFeePct: 0 } } as any);
  const config = await repo.getIdcaConfig();
  const asset = (await repo.getAssetConfig(pair))!;
  const check = await engine.performEntryCheckForTest(pair, price, config, asset, "simulation");
  expect(check.allowed).toBe(true);
  await engine.checkEntryForTest(pair, price, config, asset, "simulation");
  const cycle = await repo.getActiveCycle(pair, "simulation");
  expect(cycle).not.toBeNull();
  return cycle!;
}

const sellOrders = async (cycleId: number) =>
  (await h.raw.query("SELECT * FROM institutional_dca_orders WHERE cycle_id=$1 AND side='sell' ORDER BY id", [cycleId])).rows as any[];

describe("SIM close accounting port — TANGO exact numeric example", () => {
  it("two $50 cycles: sell one at $55 gross -> used drops by cost (50), fees+PnL persist, final state exact", async () => {
    await resetState();
    // Entries through the real checkEntry consumer: base 110 -> buy at 100.
    const btc = await realEntry("BTC/USD", 100);
    const eth = await realEntry("ETH/USD", 100);
    expect(parseFloat(btc.capitalUsedUsd)).toBe(50);
    expect(parseFloat(eth.capitalUsedUsd)).toBe(50);
    expect(parseFloat(btc.totalQuantity)).toBeCloseTo(0.5, 6);
    let wallet = await repo.getSimulationWallet();
    expect(wallet.availableBalanceUsd).toBe("900.00");
    expect(wallet.usedBalanceUsd).toBe("100.00");

    // Sell phase: 1% fee, 0 slippage.
    await repo.updateIdcaConfig({ simulationFeePct: "1.00", executionFeesJson: { exchange: "kraken", makerFeePct: 0, takerFeePct: 1 } } as any);
    const cfg = await repo.getIdcaConfig();
    const asset = (await repo.getAssetConfig("BTC/USD"))!;

    // BTC wins: sold at 110 -> gross 55, fee 0.55, net 54.45, PnL +4.45.
    await engine.executeTrailingExitForTest(btc, 110, cfg, "simulation");
    const btcClosed = (await repo.getCycleById(btc.id))!;
    expect(btcClosed.status).toBe("closed");
    expect(btcClosed.closeReason).toBe("trailing_exit");
    expect(parseFloat(btcClosed.totalQuantity)).toBe(0);
    expect(parseFloat(btcClosed.capitalUsedUsd)).toBe(0);
    expect(parseFloat(btcClosed.realizedPnlUsd!)).toBeCloseTo(4.45, 2);
    const btcSell = (await sellOrders(btc.id))[0];
    expect(parseFloat(btcSell.gross_value_usd)).toBeCloseTo(55, 2);
    expect(parseFloat(btcSell.fees_usd)).toBeCloseTo(0.55, 2);
    expect(parseFloat(btcSell.net_value_usd)).toBeCloseTo(54.45, 2);
    expect(btcSell.raw_exchange_response_json.simulationWalletHandoff.releasedCostUsd).toBeCloseTo(50, 2);
    wallet = await repo.getSimulationWallet();
    // THE contract: used drops by cost released (50), NOT by gross/net.
    expect(wallet.usedBalanceUsd).toBe("50.00");
    expect(wallet.availableBalanceUsd).toBe("954.45");
    expect(parseFloat(wallet.realizedPnlUsd!)).toBeCloseTo(4.45, 2);

    // ETH loses: sold at 90 -> gross 45, fee 0.45, net 44.55, PnL -5.45.
    await engine.executeBreakevenExitForTest(eth, 90, cfg, "simulation");
    const ethClosed = (await repo.getCycleById(eth.id))!;
    expect(ethClosed.status).toBe("closed");
    expect(parseFloat(ethClosed.realizedPnlUsd!)).toBeCloseTo(-5.45, 2);
    const ethSell = (await sellOrders(eth.id))[0];
    expect(parseFloat(ethSell.gross_value_usd)).toBeCloseTo(45, 2);
    expect(parseFloat(ethSell.fees_usd)).toBeCloseTo(0.45, 2);
    expect(parseFloat(ethSell.net_value_usd)).toBeCloseTo(44.55, 2);

    wallet = await repo.getSimulationWallet();
    // Exact TANGO totals: available 999.00, used 0, realized -1.00.
    expect(wallet.availableBalanceUsd).toBe("999.00");
    expect(wallet.usedBalanceUsd).toBe("0.00");
    expect(parseFloat(wallet.realizedPnlUsd!)).toBeCloseTo(-1.0, 2);
    expect(ports.send).not.toHaveBeenCalled();
  }, 60000);

  it("partial TP releases proportional cost; remainder closes at the same price -> identical totals", async () => {
    await resetState();
    const btc = await realEntry("BTC/USD", 100);
    await repo.updateIdcaConfig({ simulationFeePct: "1.00" } as any);
    const cfg = await repo.getIdcaConfig();
    const asset = (await repo.getAssetConfig("BTC/USD"))!;
    await repo.updateIdcaConfig({ simulationFeePct: "1.00", executionFeesJson: { exchange: "kraken", makerFeePct: 0, takerFeePct: 1 }, partialTpMinPct: "40", partialTpMaxPct: "40" } as any);
    const cfg2 = await repo.getIdcaConfig();
    await engine.armTakeProfitForTest(btc, 110, cfg2, asset, "simulation");
    let cur = (await repo.getCycleById(btc.id))!;
    expect(cur.status).not.toBe("closed");
    expect(parseFloat(cur.totalQuantity)).toBeCloseTo(0.3, 6);
    expect(parseFloat(cur.capitalUsedUsd)).toBeCloseTo(30, 2);
    expect(cur.partialSellCount).toBe(1);
    let wallet = await repo.getSimulationWallet();
    // 0.2 BTC @110 = 22 gross, fee 0.22 -> net 21.78; released cost 20.
    expect(wallet.availableBalanceUsd).toBe("971.78");
    expect(wallet.usedBalanceUsd).toBe("30.00");

    await engine.executeTrailingExitForTest(cur, 110, cfg2, "simulation");
    cur = (await repo.getCycleById(btc.id))!;
    expect(cur.status).toBe("closed");
    expect(parseFloat(cur.totalQuantity)).toBe(0);
    expect(parseFloat(cur.capitalUsedUsd)).toBe(0);
    wallet = await repo.getSimulationWallet();
    expect(wallet.availableBalanceUsd).toBe("1004.45");
    expect(wallet.usedBalanceUsd).toBe("0.00");
    expect(parseFloat(wallet.realizedPnlUsd!)).toBeCloseTo(4.45, 2);
    expect((await sellOrders(btc.id))).toHaveLength(2);
  }, 60000);
});

describe("SIM close accounting port — write boundary, interruption and concurrency", () => {
  it("wallet underflow aborts the whole transaction — no order, cycle untouched", async () => {
    await resetState();
    const btc = await realEntry("BTC/USD", 100);
    const cfg = await repo.getIdcaConfig();
    const asset = (await repo.getAssetConfig("BTC/USD"))!;
    // Corrupt the durable wallet: occupied 25 but the cycle needs 50 released.
    await repo.updateSimulationWallet({ usedBalanceUsd: "25" });
    const before = { cycle: await repo.getCycleById(btc.id), wallet: await repo.getSimulationWallet() };
    await expect(engine.executeBreakevenExitForTest(btc, 110, cfg, "simulation"))
      .rejects.toThrow("IDCA_SIM_EXIT_WALLET_UNDERFLOW");
    expect(await repo.getCycleById(btc.id)).toEqual(before.cycle);
    expect(await repo.getSimulationWallet()).toEqual(before.wallet);
    expect(await sellOrders(btc.id)).toHaveLength(0);
  }, 60000);

  it("two competing routes on the same cycle sell exactly once", async () => {
    await resetState();
    const btc = await realEntry("BTC/USD", 100);
    await repo.updateIdcaConfig({ simulationFeePct: "1.00", executionFeesJson: { exchange: "kraken", makerFeePct: 0, takerFeePct: 1 } } as any);
    const cfg = await repo.getIdcaConfig();
    const asset = (await repo.getAssetConfig("BTC/USD"))!;
    await Promise.all([
      engine.executeTrailingExitForTest(btc, 110, cfg, "simulation"),
      engine.executeBreakevenExitForTest(btc, 110, cfg, "simulation"),
    ]);
    const sells = await sellOrders(btc.id);
    expect(sells).toHaveLength(1);
    const cur = (await repo.getCycleById(btc.id))!;
    expect(cur.status).toBe("closed");
    expect(parseFloat(cur.capitalUsedUsd)).toBe(0);
    const wallet = await repo.getSimulationWallet();
    expect(wallet.usedBalanceUsd).toBe("0.00");
    expect(wallet.availableBalanceUsd).toBe("1004.45");
  }, 60000);

  it("retry after close is a durable no-op — replay detected by persisted sell, not memory", async () => {
    await resetState();
    const btc = await realEntry("BTC/USD", 100);
    const cfg = await repo.getIdcaConfig();
    const asset = (await repo.getAssetConfig("BTC/USD"))!;
    await engine.executeBreakevenExitForTest(btc, 110, cfg, "simulation");
    const snapshot = { cycle: await repo.getCycleById(btc.id), wallet: await repo.getSimulationWallet(), orders: await sellOrders(btc.id) };
    // Engine-route retry (post-commit crash semantics): already closed.
    await engine.executeBreakevenExitForTest(btc, 110, cfg, "simulation");
    await engine.executeTrailingExitForTest(btc, 110, cfg, "simulation");
    // Port-level replay with a fresh signal id still resolves by durable sells.
    // Port-level retry with a fresh signal id resolves by the durable closed
    // state — no order, no credit, no-op.
    const replay = await repo.recordSimulatedExitHandoff({
      cycleId: btc.id, pair: "BTC/USD", orderType: "breakeven_sell",
      price: 110, feesUsd: 0.55, slippageUsd: 0,
      triggerReason: "breakeven_protection", humanReason: "breakeven",
      closeReason: "breakeven_exit",
      exitSignalId: "fresh-signal-after-crash", accountingWriter: "IdcaEngine.simulatedExitAtomic",
    } as any);
    expect(replay.applied).toBe(false);
    expect(replay.alreadyClosed).toBe(true);
    expect(await repo.getCycleById(btc.id)).toEqual(snapshot.cycle);
    expect(await repo.getSimulationWallet()).toEqual(snapshot.wallet);
    expect(await sellOrders(btc.id)).toEqual(snapshot.orders);
  }, 60000);
});

describe("SIM close port — P6 residuals: locked economics, transition identity, real-boundary rollback", () => {
  const mkCycle = (over: Record<string, any> = {}) => repo.createCycle({
    pair: "BTC/USD", strategy: "institutional_dca_v1", mode: "simulation", status: "active",
    capitalReservedUsd: "50", capitalUsedUsd: "50", totalCostBasisUsd: "50",
    totalQuantity: "0.5", avgEntryPrice: "100", currentPrice: "100", buyCount: 1, ...over,
  } as any);
  const sellInput = (cycleId: number, exitSignalId: string, over: Record<string, any> = {}) => ({
    cycleId, pair: "BTC/USD", orderType: "final_sell" as const,
    exitSignalId, accountingWriter: "IdcaEngine.simulatedExitAtomic",
    price: 110, expectedQuantity: 0.5, feesUsd: 0.55, slippageUsd: 0,
    triggerReason: "trailing_exit", humanReason: "trailing", closeReason: "trailing_exit",
    ...over,
  });

  it("snapshot→lock drift, decision RE-AUTHORIZED on the fresh row: costs recomputed on the ACTUAL authorized quantity", async () => {
    await resetState();
    const btc = await mkCycle();
    // Concurrent safety fills before the port's row lock: 0.5 → 0.7 BTC, 50 → 70 cost.
    await repo.updateCycle(btc.id, { totalQuantity: "0.7", capitalUsedUsd: "70", totalCostBasisUsd: "70", buyCount: 2 } as any,
      { accountingWriter: "IdcaEngine.checkSafetyBuy", mode: "simulation" });
    // Its wallet debit commits too.
    await repo.updateSimulationWallet({ availableBalanceUsd: "930", usedBalanceUsd: "70" });
    // Caller computed fee on the stale 0.5 snapshot: 1% × 0.5 × 110 = 0.55 —
    // but the decision was re-authorized by the existing authority on the
    // fresh row: the expected identity matches the durable economics.
    const res = await repo.recordSimulatedExitHandoff(sellInput(btc.id, "p6-drift-close", {
      expectedStatus: "active",
      expectedEconomics: { quantity: 0.7, capitalUsedUsd: 70, buyCount: 2 },
    }));
    expect(res.applied).toBe(true);
    expect(res.soldQty).toBeCloseTo(0.7, 8);
    const sells = await sellOrders(btc.id);
    expect(sells).toHaveLength(1);
    // Exact recomputation on the real liquidated qty: 1% × 0.7 × 110 = 0.77.
    expect(Number(sells[0].fees_usd)).toBe(0.77);
    expect(Number(sells[0].gross_value_usd)).toBe(77);
    expect(Number(sells[0].net_value_usd)).toBe(76.23);
    const cur = (await repo.getCycleById(btc.id))!;
    expect(cur.status).toBe("closed");
    expect(parseFloat(String(cur.capitalUsedUsd))).toBe(0);
    expect(parseFloat(String(cur.realizedPnlUsd))).toBeCloseTo(76.23 - 70, 2);
    const w = await repo.getSimulationWallet();
    expect(w.usedBalanceUsd).toBe("0.00");
    expect(w.availableBalanceUsd).toBe("1006.23"); // 930 + 76.23
    expect(w.realizedPnlUsd).toBe("6.23");
  }, 60000);

  it("expectedStatus: repeated TP arming on a post-transition row is refused — no sell", async () => {
    await resetState();
    const btc = await mkCycle({ status: "trailing_active", highestPriceAfterTp: "112", trailingActiveAt: new Date() });
    await repo.updateSimulationWallet({ availableBalanceUsd: "950", usedBalanceUsd: "50" });
    const res = await repo.recordSimulatedExitHandoff(sellInput(btc.id, "p6-stale-tp", {
      orderType: "partial_sell", price: 112, intendedQuantity: 0.15, expectedStatus: "active",
      feesUsd: 0.17, triggerReason: "tp_partial",
      cycleExtraPatch: { status: "trailing_active", tpArmedAt: new Date(), trailingActiveAt: new Date(), highestPriceAfterTp: "112", trailingPct: "1.5" },
    }));
    expect(res.applied).toBe(false);
    expect(res.blocked).toBe("status_mismatch");
    expect(await sellOrders(btc.id)).toHaveLength(0);
    const cur = (await repo.getCycleById(btc.id))!;
    expect(cur.status).toBe("trailing_active");
    expect(parseFloat(cur.totalQuantity)).toBeCloseTo(0.5, 8);
    expect((await repo.getSimulationWallet()).usedBalanceUsd).toBe("50.00");

    // BE signal invalidated the same way: decided on "active", the row moved
    // to "trailing_active" before the port lock — refused, never re-priced.
    const btc2 = await mkCycle({ status: "trailing_active", highestPriceAfterTp: "112", trailingActiveAt: new Date() });
    const be = await repo.recordSimulatedExitHandoff(sellInput(btc2.id, "p6-stale-be", {
      orderType: "breakeven_sell", price: 101, expectedStatus: "active",
      expectedEconomics: { quantity: 0.5, capitalUsedUsd: 50, buyCount: 1 },
      feesUsd: 0.51, triggerReason: "breakeven_protection", closeReason: "breakeven_exit",
    }));
    expect(be.applied).toBe(false);
    expect(be.blocked).toBe("status_mismatch");
    expect(await sellOrders(btc2.id)).toHaveLength(0);
    expect(parseFloat((await repo.getCycleById(btc2.id))!.totalQuantity)).toBeCloseTo(0.5, 8);
  }, 60000);

  it("needs_reconciliation / accounting_uncertain cycles cannot be liquidated by the port", async () => {
    await resetState();
    const a = await mkCycle({ status: "needs_reconciliation" });
    const b = await mkCycle({ reconciliationStatus: "accounting_uncertain" });
    await repo.updateSimulationWallet({ availableBalanceUsd: "900", usedBalanceUsd: "100" });
    for (const c of [a, b]) {
      const res = await repo.recordSimulatedExitHandoff(sellInput(c.id, `p6-blocked-${c.id}`));
      expect(res.applied).toBe(false);
      expect(res.blocked).toBe("reconciliation_required");
      expect(await sellOrders(c.id)).toHaveLength(0);
      expect(parseFloat((await repo.getCycleById(c.id))!.totalQuantity)).toBeCloseTo(0.5, 8);
    }
    expect((await repo.getSimulationWallet()).usedBalanceUsd).toBe("100.00");
  }, 60000);

  it("cycleExtraPatch cannot override accounting/identity — rejected before any write", async () => {
    await resetState();
    const btc = await mkCycle();
    await repo.updateSimulationWallet({ availableBalanceUsd: "950", usedBalanceUsd: "50" });
    await expect(repo.recordSimulatedExitHandoff(sellInput(btc.id, "p6-bad-patch", {
      cycleExtraPatch: { capitalUsedUsd: "0", realizedPnlUsd: "999" },
    }))).rejects.toThrow("IDCA_SIM_EXIT_EXTRA_PATCH_INVALID");
    const cur = (await repo.getCycleById(btc.id))!;
    expect(parseFloat(cur.totalQuantity)).toBeCloseTo(0.5, 8);
    expect(cur.status).toBe("active");
    expect(await sellOrders(btc.id)).toHaveLength(0);
    expect((await repo.getSimulationWallet()).usedBalanceUsd).toBe("50.00");
  }, 60000);

  for (const faultAt of ["after_cycle_update", "after_wallet_update", "after_order_insert"] as const) {
    it(`injected fault ${faultAt}: the whole transaction rolls back — no partial state`, async () => {
      await resetState();
      const btc = await mkCycle();
      await repo.updateSimulationWallet({ availableBalanceUsd: "950", usedBalanceUsd: "50" });
      const before = { cycle: await repo.getCycleById(btc.id), wallet: await repo.getSimulationWallet() };
      await expect(repo.recordSimulatedExitHandoff(sellInput(btc.id, `p6-fault-${faultAt}`, { __testFaultAt: faultAt })))
        .rejects.toThrow("IDCA_TEST_FAULT");
      expect(await repo.getCycleById(btc.id)).toEqual(before.cycle);
      expect(await repo.getSimulationWallet()).toEqual(before.wallet);
      expect(await sellOrders(btc.id)).toHaveLength(0);
      // The aborted attempt leaves no durable residue: retry applies once.
      const retry = await repo.recordSimulatedExitHandoff(sellInput(btc.id, `p6-fault-${faultAt}`));
      expect(retry.applied).toBe(true);
      expect(await sellOrders(btc.id)).toHaveLength(1);
    }, 60000);
  }

  it("identity_stale — quantity drift: stale decision rejected with zero effect; fresh re-evaluation sells the real row once", async () => {
    await resetState();
    const btc = await mkCycle();
    // Safety buy lands after the decision snapshot: 0.5→0.7, 50→70, buyCount 1→2.
    await repo.updateCycle(btc.id, { totalQuantity: "0.7", capitalUsedUsd: "70", totalCostBasisUsd: "70", buyCount: 2 } as any,
      { accountingWriter: "IdcaEngine.checkSafetyBuy", mode: "simulation" });
    await repo.updateSimulationWallet({ availableBalanceUsd: "930", usedBalanceUsd: "70" });
    // Stale decision: authorized on the 0.5/50/1 row.
    const stale = await repo.recordSimulatedExitHandoff(sellInput(btc.id, "p6-stale-qty", {
      expectedStatus: "active",
      expectedEconomics: { quantity: 0.5, capitalUsedUsd: 50, buyCount: 1 },
    }));
    expect(stale.applied).toBe(false);
    expect(stale.blocked).toBe("identity_stale");
    // Zero effect: no order, no wallet touch, row untouched.
    expect(await sellOrders(btc.id)).toHaveLength(0);
    expect(parseFloat((await repo.getCycleById(btc.id))!.totalQuantity)).toBeCloseTo(0.7, 8);
    expect((await repo.getSimulationWallet()).usedBalanceUsd).toBe("70.00");
    // The authority re-evaluates on the fresh row → legitimate sell of 0.7.
    const fresh = await repo.recordSimulatedExitHandoff(sellInput(btc.id, "p6-stale-qty", {
      expectedStatus: "active",
      expectedEconomics: { quantity: 0.7, capitalUsedUsd: 70, buyCount: 2 },
    }));
    expect(fresh.applied).toBe(true);
    expect(fresh.soldQty).toBeCloseTo(0.7, 8);
    const sells = await sellOrders(btc.id);
    expect(sells).toHaveLength(1); // exactly one order — the rejected one left none
    expect(Number(sells[0].fees_usd)).toBe(0.77); // 1% scaled to the real qty
    const w = await repo.getSimulationWallet();
    expect(w.availableBalanceUsd).toBe("1006.23");
    expect(w.usedBalanceUsd).toBe("0.00");
  }, 60000);

  it("identity_stale — cost drift with SAME quantity and buyCount is rejected (vigencia económica, not just qty)", async () => {
    await resetState();
    const btc = await mkCycle();
    // Cost correction landed: same 0.5 qty, capital 50 → 55 (avg 110 keeps the
    // writer invariant coherent: implied cost basis == avg × qty).
    await repo.updateCycle(btc.id, { capitalUsedUsd: "55", totalCostBasisUsd: "55", avgEntryPrice: "110" } as any,
      { accountingWriter: "IdcaEngine.checkSafetyBuy", mode: "simulation" });
    await repo.updateSimulationWallet({ availableBalanceUsd: "945", usedBalanceUsd: "55" });
    const stale = await repo.recordSimulatedExitHandoff(sellInput(btc.id, "p6-stale-cost", {
      expectedStatus: "active",
      expectedEconomics: { quantity: 0.5, capitalUsedUsd: 50, buyCount: 1 },
    }));
    expect(stale.applied).toBe(false);
    expect(stale.blocked).toBe("identity_stale");
    expect(await sellOrders(btc.id)).toHaveLength(0);
    // Re-authorized decision on the corrected cost applies and releases 55.
    const fresh = await repo.recordSimulatedExitHandoff(sellInput(btc.id, "p6-stale-cost", {
      expectedStatus: "active",
      expectedEconomics: { quantity: 0.5, capitalUsedUsd: 55, buyCount: 1 },
    }));
    expect(fresh.applied).toBe(true);
    expect(fresh.releasedCostUsd).toBeCloseTo(55, 2);
    const w = await repo.getSimulationWallet();
    expect(w.usedBalanceUsd).toBe("0.00");
    expect(w.availableBalanceUsd).toBe("999.45"); // 945 + 54.45
  }, 60000);

  it("identity_stale — buyCount drift alone invalidates the decision", async () => {
    await resetState();
    const btc = await mkCycle();
    await repo.updateCycle(btc.id, { buyCount: 2 } as any,
      { accountingWriter: "IdcaEngine.checkSafetyBuy", mode: "simulation" });
    await repo.updateSimulationWallet({ availableBalanceUsd: "950", usedBalanceUsd: "50" });
    const stale = await repo.recordSimulatedExitHandoff(sellInput(btc.id, "p6-stale-buys", {
      expectedStatus: "active",
      expectedEconomics: { quantity: 0.5, capitalUsedUsd: 50, buyCount: 1 },
    }));
    expect(stale.applied).toBe(false);
    expect(stale.blocked).toBe("identity_stale");
    expect(await sellOrders(btc.id)).toHaveLength(0);
    expect((await repo.getSimulationWallet()).usedBalanceUsd).toBe("50.00");
  }, 60000);

  it("identity_stale — stale partial sell: obsolete proportion refused, no partial state committed", async () => {
    await resetState();
    const btc = await mkCycle();
    // A first partial landed concurrently: 0.5→0.35 qty, 50→35 cost.
    await repo.updateCycle(btc.id, { totalQuantity: "0.35", capitalUsedUsd: "35", partialSellCount: 1 } as any,
      { accountingWriter: "IdcaEngine.simulatedExitAtomic", mode: "simulation" });
    await repo.updateSimulationWallet({ availableBalanceUsd: "965", usedBalanceUsd: "35" });
    // Stale decision computed 30% of the OLD 0.5 base.
    const stale = await repo.recordSimulatedExitHandoff(sellInput(btc.id, "p6-stale-partial", {
      orderType: "partial_sell", price: 112, intendedQuantity: 0.15,
      expectedStatus: "active",
      expectedEconomics: { quantity: 0.5, capitalUsedUsd: 50, buyCount: 1 },
      feesUsd: 0.17, triggerReason: "tp_partial",
      cycleExtraPatch: { status: "trailing_active", tpArmedAt: new Date(), trailingActiveAt: new Date(), highestPriceAfterTp: "112", trailingPct: "1.5" },
    }));
    expect(stale.applied).toBe(false);
    expect(stale.blocked).toBe("identity_stale");
    // No partial state committed: row keeps status/qty, wallet untouched, no order.
    const cur = (await repo.getCycleById(btc.id))!;
    expect(cur.status).toBe("active");
    expect(parseFloat(cur.totalQuantity)).toBeCloseTo(0.35, 8);
    expect(await sellOrders(btc.id)).toHaveLength(0);
    expect((await repo.getSimulationWallet()).usedBalanceUsd).toBe("35.00");
  }, 60000);

  // La fila durable deriva tras el snapshot del dispatcher (un safety aterrizó):
  // 0.5/50/1 → 0.7/70/2. La autorización previa queda obsoleta.
  const driftDurableRow = async (cycleId: number) => {
    await repo.updateCycle(cycleId, { totalQuantity: "0.7", capitalUsedUsd: "70", totalCostBasisUsd: "70", buyCount: 2 } as any,
      { accountingWriter: "IdcaEngine.checkSafetyBuy", mode: "simulation" });
    await repo.updateSimulationWallet({ availableBalanceUsd: "930", usedBalanceUsd: "70" });
  };
  const setFee1 = () => repo.updateIdcaConfig({ simulationFeePct: "1.00", executionFeesJson: { exchange: "kraken", makerFeePct: 0, takerFeePct: 1 } } as any);

  it("consumer trailing_exit: stale authorization has ZERO effect — OCO intact; next ordinary evaluation sells exactly once", async () => {
    await resetState();
    const btc = await realEntry("BTC/USD", 100);
    await setFee1();
    const cfg = await repo.getIdcaConfig();
    await driftDurableRow(btc.id);
    const walletBefore = await repo.getSimulationWallet();
    // Snapshot obsoleto conducido por la ruta real del consumidor.
    await engine.executeTrailingExitForTest(btc, 110, cfg, "simulation");
    // CERO efecto: sin venta, sin abono, sin transición; el OCO no se consume.
    let cur = (await repo.getCycleById(btc.id))!;
    expect(cur.status).not.toBe("closed");
    expect(await sellOrders(btc.id)).toHaveLength(0);
    expect(await repo.getSimulationWallet()).toEqual(walletBefore);
    // Evaluación ordinaria siguiente sobre la fila vigente → una sola venta.
    await engine.executeTrailingExitForTest(cur, 110, cfg, "simulation");
    cur = (await repo.getCycleById(btc.id))!;
    expect(cur.status).toBe("closed");
    const sells = await sellOrders(btc.id);
    expect(sells).toHaveLength(1);
    expect(Number(sells[0].executed_quantity)).toBeCloseTo(0.7, 8);
    expect(Number(sells[0].fees_usd)).toBe(0.77);
    expect(Number(sells[0].net_value_usd)).toBe(76.23);
    const ev = (await h.raw.query(
      "SELECT message, technical_summary FROM institutional_dca_events WHERE event_type='trailing_exit' AND cycle_id=$1 ORDER BY id DESC LIMIT 1", [btc.id])).rows[0];
    expect(ev).toBeTruthy();
    expect(ev.message).toContain("0.700000");
    expect(ev.technical_summary).toContain("Resultado=$6.23");
    const w = await repo.getSimulationWallet();
    expect(w.availableBalanceUsd).toBe("1006.23");
    expect(w.usedBalanceUsd).toBe("0.00");
  }, 60000);

  it("consumer breakeven_exit: stale authorization has ZERO effect — OCO intact; next ordinary evaluation sells exactly once", async () => {
    await resetState();
    const eth = await realEntry("ETH/USD", 100);
    await setFee1();
    const cfg = await repo.getIdcaConfig();
    await driftDurableRow(eth.id);
    const walletBefore = await repo.getSimulationWallet();
    await engine.executeBreakevenExitForTest(eth, 110, cfg, "simulation");
    let cur = (await repo.getCycleById(eth.id))!;
    expect(cur.status).not.toBe("closed");
    expect(await sellOrders(eth.id)).toHaveLength(0);
    expect(await repo.getSimulationWallet()).toEqual(walletBefore);
    await engine.executeBreakevenExitForTest(cur, 110, cfg, "simulation");
    cur = (await repo.getCycleById(eth.id))!;
    expect(cur.status).toBe("closed");
    const sells = await sellOrders(eth.id);
    expect(sells).toHaveLength(1);
    expect(Number(sells[0].executed_quantity)).toBeCloseTo(0.7, 8);
    expect(Number(sells[0].net_value_usd)).toBe(76.23);
    const w = await repo.getSimulationWallet();
    expect(w.availableBalanceUsd).toBe("1006.23");
    expect(w.usedBalanceUsd).toBe("0.00");
  }, 60000);

  it("consumer executeExit signal route: stale authorization has ZERO effect — OCO intact; next ordinary evaluation sells exactly once", async () => {
    await resetState();
    const btc = await realEntry("BTC/USD", 100);
    await setFee1();
    const cfg = await repo.getIdcaConfig();
    const asset = (await repo.getAssetConfig("BTC/USD"))!;
    await driftDurableRow(btc.id);
    const walletBefore = await repo.getSimulationWallet();
    const signal = { exitType: "trailing_exit", exitPrice: 110, exitReason: "oco_hard_protection", urgency: "now", metadata: { currentState: { unrealizedPnlPct: 10 } } };
    await engine.executeExit(btc, signal, cfg, asset, "simulation");
    let cur = (await repo.getCycleById(btc.id))!;
    expect(cur.status).not.toBe("closed");
    expect(await sellOrders(btc.id)).toHaveLength(0);
    expect(await repo.getSimulationWallet()).toEqual(walletBefore);
    await engine.executeExit(cur, signal, cfg, asset, "simulation");
    cur = (await repo.getCycleById(btc.id))!;
    expect(cur.status).toBe("closed");
    const sells = await sellOrders(btc.id);
    expect(sells).toHaveLength(1);
    expect(Number(sells[0].executed_quantity)).toBeCloseTo(0.7, 8);
  }, 60000);

  it("consumer armTakeProfit: obsolete partial NEVER arms — zero sell/transition; valid re-evaluation arms exactly once", async () => {
    await resetState();
    const btc = await realEntry("BTC/USD", 100);
    await repo.updateIdcaConfig({ simulationFeePct: "1.00", executionFeesJson: { exchange: "kraken", makerFeePct: 0, takerFeePct: 1 }, partialTpMinPct: "40", partialTpMaxPct: "40" } as any);
    const cfg = await repo.getIdcaConfig();
    const asset = (await repo.getAssetConfig("BTC/USD"))!;
    await driftDurableRow(btc.id);
    const walletBefore = await repo.getSimulationWallet();
    // Proporción parcial calculada sobre el snapshot obsoleto → no arma.
    await engine.armTakeProfitForTest(btc, 110, cfg, asset, "simulation");
    let cur = (await repo.getCycleById(btc.id))!;
    expect(cur.partialSellCount ?? 0).toBe(0);
    expect(cur.status).not.toBe("closed");
    expect(await sellOrders(btc.id)).toHaveLength(0);
    expect(await repo.getSimulationWallet()).toEqual(walletBefore);
    // Evaluación ordinaria sobre la fila vigente → arma exactamente una vez:
    // 40% de 0.7 = 0.28 vendido; coste liberado 28; neto 30.49.
    await engine.armTakeProfitForTest(cur, 110, cfg, asset, "simulation");
    cur = (await repo.getCycleById(btc.id))!;
    expect(cur.partialSellCount).toBe(1);
    expect(parseFloat(cur.totalQuantity)).toBeCloseTo(0.42, 6);
    expect(parseFloat(cur.capitalUsedUsd)).toBeCloseTo(42, 2);
    const sells = await sellOrders(btc.id);
    expect(sells).toHaveLength(1);
    expect(Number(sells[0].executed_quantity)).toBeCloseTo(0.28, 8);
    const w = await repo.getSimulationWallet();
    expect(Number(w.availableBalanceUsd)).toBeCloseTo(930 + 30.49, 2);
    expect(Number(w.usedBalanceUsd)).toBeCloseTo(42, 2);
  }, 60000);

  // TANGO comment-7826841858 — coherencia decisor/puerto: la autoridad
  // ORDINARIA (handleActiveState → evaluateExitSignals → executeExit) debe
  // decidir sobre la economía de la fila vigente. El drift se induce DENTRO
  // del spy que llama al puerto REAL — el rechazo lo produce el puerto real
  // sobre la fila bloqueada, no un mock de resultado.
  it("ordinary authority: stale-economy fail_safe rejected; next ordinary evaluation decides on CURRENT economy — no sale until a valid observation", async () => {
    await resetState();
    const btc = await realEntry("BTC/USD", 100); // avg=100 qty=.5 cost=50 buyCount=1
    await setFee1();
    const cfg = await repo.getIdcaConfig();
    const asset = (await repo.getAssetConfig("BTC/USD"))!;
    const pnl = (avg: number, p: number) => ((p - avg) / avg) * 100;
    // Drift consistente fila+cartera ANTES del FOR UPDATE del puerto real:
    // avg 100→80, qty .5→1, cost 50→80, buyCount 1→2 (repro TANGO exacta).
    let drifted = false;
    const realHandoff = repo.recordSimulatedExitHandoff.bind(repo);
    const spy = vi.spyOn(repo, "recordSimulatedExitHandoff").mockImplementation(async (input: any) => {
      if (!drifted) {
        drifted = true;
        await repo.updateCycle(btc.id, { avgEntryPrice: "80", totalQuantity: "1", capitalUsedUsd: "80", totalCostBasisUsd: "80", buyCount: 2 } as any,
          { accountingWriter: "IdcaEngine.checkSafetyBuy", mode: "simulation" });
        await repo.updateSimulationWallet({ availableBalanceUsd: "920", usedBalanceUsd: "80" });
      }
      return realHandoff(input);
    });
    try {
      // Evaluación ordinaria 1: fail_safe legítimo a -16% (avg 100, precio 84).
      await engine.handleActiveStateForTest(btc, 84, pnl(100, 84), cfg, asset, "simulation");
      expect(spy).toHaveBeenCalled();
      // Rechazo del puerto real: cero orden, cero crédito, cero transición.
      let cur = (await repo.getCycleById(btc.id))!;
      expect(cur.status).not.toBe("closed");
      expect(await sellOrders(btc.id)).toHaveLength(0);
      const walletAfterDrift = await repo.getSimulationWallet();
      expect(walletAfterDrift.availableBalanceUsd).toBe("920.00");
      expect(walletAfterDrift.usedBalanceUsd).toBe("80.00");
      // Evaluación ordinaria 2 sobre la fila vigente: avg=80 → +5% → NO vender
      // (protección nueva armable legítimamente, pero ninguna venta).
      await engine.handleActiveStateForTest(cur, 84, pnl(80, 84), cfg, asset, "simulation");
      cur = (await repo.getCycleById(btc.id))!;
      expect(cur.status).not.toBe("closed");
      expect(await sellOrders(btc.id)).toHaveLength(0);
      expect(await repo.getSimulationWallet()).toEqual(walletAfterDrift);
      // Observación vigente que sí autoriza salida: -25% vs avg 80.
      await engine.handleActiveStateForTest(cur, 60, pnl(80, 60), cfg, asset, "simulation");
      cur = (await repo.getCycleById(btc.id))!;
      expect(cur.status).toBe("closed");
      const sells = await sellOrders(btc.id);
      expect(sells).toHaveLength(1);
      expect(Number(sells[0].executed_quantity)).toBeCloseTo(1, 8);
      expect(Number(sells[0].fees_usd)).toBeCloseTo(0.6, 6);
      expect(Number(sells[0].net_value_usd)).toBeCloseTo(59.4, 6);
      const w = await repo.getSimulationWallet();
      expect(w.availableBalanceUsd).toBe("979.40");
      expect(w.usedBalanceUsd).toBe("0.00");
    } finally { spy.mockRestore(); }
  }, 60000);

  it("ordinary authority: armed hard protection survives identity_stale — dispatcher sells at the preserved durable floor exactly once", async () => {
    await resetState();
    const btc = await realEntry("BTC/USD", 100);
    await setFee1();
    const cfg = await repo.getIdcaConfig();
    const asset = (await repo.getAssetConfig("BTC/USD"))!;
    const pnl = (avg: number, p: number) => ((p - avg) / avg) * 100;
    // Protección dura armada durablemente por la autoridad ordinaria (+10%).
    await engine.handleActiveStateForTest(btc, 110, pnl(100, 110), cfg, asset, "simulation");
    let cur = (await repo.getCycleById(btc.id))!;
    expect(cur.protectionArmedAt).toBeTruthy();
    const floor = parseFloat(String(cur.protectionStopPrice));
    expect(floor).toBeGreaterThan(0);
    const hitPrice = floor - 0.1;
    let drifted = false;
    const realHandoff = repo.recordSimulatedExitHandoff.bind(repo);
    const spy = vi.spyOn(repo, "recordSimulatedExitHandoff").mockImplementation(async (input: any) => {
      if (!drifted) {
        drifted = true;
        await driftDurableRow(btc.id); // qty .5→.7, cost 50→70, buyCount 1→2 (mismo avg)
        // La protección durable queda intacta: no se invalida ni se toca el piso.
      }
      return realHandoff(input);
    });
    try {
      // El piso dispara por dispatcher → rechazo del puerto real por drift.
      await engine.handleActiveStateForTest(cur, hitPrice, pnl(100, hitPrice), cfg, asset, "simulation");
      expect(spy).toHaveBeenCalled();
      cur = (await repo.getCycleById(btc.id))!;
      expect(cur.status).not.toBe("closed");
      expect(await sellOrders(btc.id)).toHaveLength(0);
      expect(cur.protectionArmedAt).toBeTruthy();                       // piso no perdido
      expect(parseFloat(String(cur.protectionStopPrice))).toBe(floor);
      // Siguiente evaluación ordinaria: la protección vigente vende una sola vez.
      await engine.handleActiveStateForTest(cur, hitPrice, pnl(100, hitPrice), cfg, asset, "simulation");
      cur = (await repo.getCycleById(btc.id))!;
      expect(cur.status).toBe("closed");
      const sells = await sellOrders(btc.id);
      expect(sells).toHaveLength(1);
      expect(Number(sells[0].executed_quantity)).toBeCloseTo(0.7, 8);
      expect(Number(sells[0].net_value_usd)).toBeCloseTo(0.7 * hitPrice * 0.99, 2);
      const w = await repo.getSimulationWallet();
      expect(w.usedBalanceUsd).toBe("0.00");
    } finally { spy.mockRestore(); }
  }, 60000);

  it("lost ACK after commit: retried application is a durable no-op — one order, one credit", async () => {
    await resetState();
    const btc = await mkCycle();
    await repo.updateSimulationWallet({ availableBalanceUsd: "950", usedBalanceUsd: "50" });
    const input = sellInput(btc.id, "p6-lost-ack");
    const first = await repo.recordSimulatedExitHandoff(input);
    expect(first.applied).toBe(true);
    expect(first.closed).toBe(true);
    const w1 = await repo.getSimulationWallet();
    // Caller crashed before receiving the commit ACK → retries the same intent.
    const second = await repo.recordSimulatedExitHandoff(input);
    expect(second.replayed).toBe(true);
    expect(second.applied).toBe(false);
    expect(await sellOrders(btc.id)).toHaveLength(1);
    expect(await repo.getSimulationWallet()).toEqual(w1);
    // Exact wallet: 950 + net 54.45 (55.00 gross − 0.55 fee), used released 50→0, pnl +4.45.
    expect(w1.availableBalanceUsd).toBe("1004.45");
    expect(w1.usedBalanceUsd).toBe("0.00");
    expect(w1.realizedPnlUsd).toBe("4.45");
  }, 60000);
});

describe("durable exit-protection checkpoint — monotonic CAS and isolation", () => {
  it("accepts only rising floors for the same economics; resets on econ change; isolates pair/mode; survives the purge", async () => {
    const btc = await repo.createCycle({
      pair: "BTC/USD", strategy: "institutional_dca_v1", mode: "simulation", status: "active",
      capitalReservedUsd: "50", capitalUsedUsd: "50", totalCostBasisUsd: "50",
      totalQuantity: "0.5", avgEntryPrice: "100", currentPrice: "100", buyCount: 1,
    } as any);
    const cp = (floor: number, dominant: string, economicKey = "econ:100x0.5", configFingerprint = "cfg:1") =>
      repo.recordExitProtectionCheckpoint({ cycleId: btc.id, pair: "BTC/USD", mode: "simulation", floor, economicKey, configFingerprint, dominant });
    expect((await cp(110, "chandelier")).created).toBe(true);
    // Same economics + lower floor -> CAS rejects; durable floor stays 110.
    expect((await cp(105, "breakeven_net")).created).toBe(false);
    let rec = await repo.getLatestExitProtectionCheckpoint(btc.id, "BTC/USD", "simulation");
    expect(rec!.floor).toBe(110);
    // Same economics + higher floor wins.
    expect((await cp(112, "profit_lock")).created).toBe(true);
    rec = await repo.getLatestExitProtectionCheckpoint(btc.id, "BTC/USD", "simulation");
    expect(rec!.floor).toBe(112);
    // Economics change (rebuy) -> reset accepted with a lower floor.
    expect((await cp(95, "chandelier", "econ:96x0.7")).created).toBe(true);
    rec = await repo.getLatestExitProtectionCheckpoint(btc.id, "BTC/USD", "simulation");
    expect(rec!.floor).toBe(95);
    // Concurrent writers on the same economics serialize under the advisory
    // lock — the higher floor always wins regardless of arrival order.
    await Promise.all([cp(97, "a", "econ:96x0.7"), cp(99, "b", "econ:96x0.7")]);
    rec = await repo.getLatestExitProtectionCheckpoint(btc.id, "BTC/USD", "simulation");
    // CAS serializes the writers — whatever the arrival order the durable
    // floor converges to the maximum accepted value, never regresses.
    expect(rec!.floor).toBe(99);
    await Promise.all([cp(96, "a", "econ:96x0.7"), cp(98, "b", "econ:96x0.7")]);
    rec = await repo.getLatestExitProtectionCheckpoint(btc.id, "BTC/USD", "simulation");
    expect(rec!.floor).toBe(99);
    // Isolation: different pair / mode never collides.
    expect(await repo.getLatestExitProtectionCheckpoint(btc.id, "ETH/USD", "simulation")).toBeUndefined();
    expect(await repo.getLatestExitProtectionCheckpoint(btc.id, "BTC/USD", "live")).toBeUndefined();
    // Survives the retention purge (checkpoint type excluded).
    await repo.purgeOldEvents(0);
    rec = await repo.getLatestExitProtectionCheckpoint(btc.id, "BTC/USD", "simulation");
    expect(rec!.floor).toBe(99);
    await h.raw.query("DELETE FROM institutional_dca_cycles WHERE id=$1", [btc.id]);
    await h.raw.query("DELETE FROM institutional_dca_events WHERE cycle_id=$1", [btc.id]);
  }, 30000);
});
