// P4 consumer-real test: HTTP PATCH → disposable PostgreSQL → readback → real
// Engine exit path (handleTrailingState → unified manager → executeExit).
// External side effects (exchange/telegram/network) are stubbed; the Engine,
// repository, exit arbitration and accounting writers are the real modules.
import { beforeAll, afterAll, describe, expect, it, vi } from "vitest";
import type { AddressInfo } from "node:net";
import { startP1Database } from "../../__tests__/p1IsolatedPostgres";

const ports = vi.hoisted(() => ({
  series: vi.fn(async () => ({})),
  price: vi.fn(async () => 100),
  candles: vi.fn(async () => [] as any[]),
  send: vi.fn(() => { throw new Error("P4_REAL_ORDER_FORBIDDEN"); }),
}));
vi.mock("../../MarketDataService", () => ({ MarketDataService: { getPrice: ports.price, getCandles: ports.candles, getCandleSeries: ports.series } }));
vi.mock("../../exchanges/ExchangeFactory", () => ({ ExchangeFactory: { getTradingExchange: () => ({ placeOrder: ports.send, createOrder: ports.send }), getDataExchange: () => ({ isInitialized: () => false }), getDataExchangeType: () => "kraken", getTradingExchangeType: () => "kraken" } }));
vi.mock("../IdcaTelegramNotifier", () => new Proxy({}, {
  has: (_t, prop) => typeof prop === "string" && !["then", "catch", "finally"].includes(prop),
  get: (_t, prop) => {
  // Never return a callable for "then" — a thenable module namespace hangs
  // the dynamic import resolution forever.
  if (prop === "then" || prop === "catch" || prop === "finally" || typeof prop === "symbol") return undefined;
  return prop === "getNearZoneThresholdPct" ? () => 1 : vi.fn(async () => {});
} }));

let h: Awaited<ReturnType<typeof startP1Database>>;
let repo: typeof import("../IdcaRepository");
let engine: typeof import("../IdcaEngine");

const EXIT_POLICY = {
  enabled: true, version: "idca_exit_v4_candidate",
  smartExitEnabled: true,
  smartExit: { exitScoreThresholdBase: 2, regimeThresholds: { TREND: 50, CHOP: 2, VOLATILE: 3 }, confirmationCycles: 2, feeBandPct: 0.5, minPositionAgeSec: 0 },
  adaptiveTrailingEnabled: true, trailingAtrMinPct: 0.5, trailingAtrMaxPct: 4,
  profitLockEnabled: true, profitLockStartPct: 4, profitLockLockPct: 60,
};

beforeAll(async () => {
  h = await startP1Database();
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
  repo = await import("../IdcaRepository");
  engine = await import("../IdcaEngine");
  await repo.getIdcaConfig();
  await repo.updateIdcaConfig({ mode: "simulation", enabled: true, allocatedCapitalUsd: "1000", smartModeEnabled: true, simulationInitialBalanceUsd: "1000" });
  await repo.getSimulationWallet();
  await repo.updateSimulationWallet({ availableBalanceUsd: "1000", usedBalanceUsd: "0", totalOrdersSimulated: 0, totalCyclesSimulated: 0 });
  for (const pair of ["BTC/USD", "ETH/USD"]) {
    await repo.getAssetConfig(pair);
    await repo.upsertAssetConfig(pair, { enabled: true, breakevenEnabled: true, protectionActivationPct: "1.00", beNetBufferPct: "0.30", trailingActivationPct: "3.50", trailingMarginPct: "1.50", takeProfitPct: "4.00" } as any);
  }
}, 240000);
afterAll(async () => { if (h) await h.close(); }, 30000);

/** Fixture cycles created directly (not via checkEntry) must still reflect the
 * entry debit in the sim wallet — the sell port releases cost basis from
 * used_balance and fails closed on a negative ledger (no clamp masking). */
async function fundSimCycle(capitalUsd: number) {
  const w = await repo.getSimulationWallet();
  await repo.updateSimulationWallet({
    availableBalanceUsd: (parseFloat(String(w.availableBalanceUsd)) - capitalUsd).toFixed(2),
    usedBalanceUsd: (parseFloat(String(w.usedBalanceUsd)) + capitalUsd).toFixed(2),
    totalOrdersSimulated: Number(w.totalOrdersSimulated) + 1,
    totalCyclesSimulated: Number(w.totalCyclesSimulated) + 1,
  });
}

describe("P4 panel → PostgreSQL → readback → real Engine consumer", () => {
  it("PATCH persists exitPolicy, readback resolves candidate, and a trailing_active cycle exits through the unified manager exactly once", async () => {
    const express = (await import("express")).default;
    const { registerInstitutionalDcaRoutes } = await import("../../../routes/institutionalDca.routes");
    const app = express();
    app.use(express.json());
    registerInstitutionalDcaRoutes(app);
    const server = app.listen(0, "127.0.0.1");
    try {
      if (!server.listening) await new Promise<void>((resolve, reject) => { server.once("listening", resolve); server.once("error", reject); });
      const base = "http://127.0.0.1:" + (server.address() as AddressInfo).port + "/api/institutional-dca";

      // ─── HTTP PATCH: full exitPolicy block, sibling keys must survive ───
      await repo.updateIdcaConfig({ entryUiJson: { entryPatienceLevel: 73, exitPolicy: { enabled: false, version: "legacy" } } } as any);
      const res = await fetch(`${base}/config`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ entryUiJson: { exitPolicy: EXIT_POLICY } }),
      });
      expect(res.status).toBe(200);

      // ─── PostgreSQL readback: policy persisted, untouched keys preserved ───
      const cfg = await repo.getIdcaConfig();
      const ep = (cfg.entryUiJson as any).exitPolicy;
      expect(ep.version).toBe("idca_exit_v4_candidate");
      expect(ep.enabled).toBe(true);
      expect(ep.smartExit.confirmationCycles).toBe(2);
      expect(ep.trailingAtrMaxPct).toBe(4);
      expect((cfg.entryUiJson as any).entryPatienceLevel).toBe(73);
      expect(cfg.mode).toBe("simulation");

      // ─── Real Engine consumer: trailing_active cycle with durable high-water ───
      const cycle = await repo.createCycle({
        pair: "BTC/USD", strategy: "institutional_dca_v1", mode: "simulation", status: "trailing_active",
        capitalReservedUsd: "50", capitalUsedUsd: "50", totalCostBasisUsd: "50",
        totalQuantity: "0.5", avgEntryPrice: "100", currentPrice: "108", buyCount: 1,
        basePrice: "100", basePriceType: "cycle_start_price",
        protectionArmedAt: new Date(Date.now() - 3600_000), protectionStopPrice: "100.30",
        trailingActiveAt: new Date(Date.now() - 1800_000), highestPriceAfterTp: "110", tpArmedAt: new Date(Date.now() - 1900_000),
      } as any);
      await fundSimCycle(50);
      const asset = (await repo.getAssetConfig("BTC/USD"))!;

      // Price 108 is under the consolidated protective floor (adaptive trailing /
      // profit lock on high-water 110) → unified arbitration → single sell.
      await engine.handleTrailingStateForTest(cycle as any, 108, cfg, asset, "simulation");

      const orders = await h.raw.query("SELECT * FROM institutional_dca_orders WHERE cycle_id=$1", [cycle.id]);
      expect(orders.rows).toHaveLength(1);
      expect(orders.rows[0].side).toBe("sell");
      const closed = await h.raw.query("SELECT status, close_reason FROM institutional_dca_cycles WHERE id=$1", [cycle.id]);
      expect(closed.rows[0].status).toBe("closed");

      // ─── Restart/idempotence: cleared manager state + re-invocation must NOT
      //     sell again. The closed status gate blocks re-entry; durable fields
      //     alone never resurrect an exit on a finished cycle. ───
      const { idcaExitManager } = await import("../IdcaExitManager");
      idcaExitManager.clearExitState(cycle.id);
      const refetched = (await h.raw.query("SELECT * FROM institutional_dca_cycles WHERE id=$1", [cycle.id])).rows[0] as any;
      await engine.handleTrailingStateForTest({ ...refetched, id: cycle.id } as any, 107, cfg, asset, "simulation");
      const ordersAfter = await h.raw.query("SELECT count(*)::int AS n FROM institutional_dca_orders WHERE cycle_id=$1", [cycle.id]);
      expect(ordersAfter.rows[0].n).toBe(1);
    } finally {
      server.close();
    }
  }, 90000);

  it("restart: durable protection-floor checkpoint is persisted and restores after cold memory wipe", async () => {
    const cfg = await repo.updateIdcaConfig({ entryUiJson: { exitPolicy: EXIT_POLICY } } as any);
    const cycle = await repo.createCycle({
      pair: "BTC/USD", strategy: "institutional_dca_v1", mode: "simulation", status: "trailing_active",
      capitalReservedUsd: "50", capitalUsedUsd: "50", totalCostBasisUsd: "50",
      totalQuantity: "0.5", avgEntryPrice: "100", currentPrice: "112", buyCount: 1,
      basePrice: "100", basePriceType: "cycle_start_price",
      protectionArmedAt: new Date(Date.now() - 3600_000), protectionStopPrice: "100.30",
      trailingActiveAt: new Date(Date.now() - 1800_000), highestPriceAfterTp: "110", tpArmedAt: new Date(Date.now() - 1900_000),
    } as any);
    await fundSimCycle(50);
    const asset = (await repo.getAssetConfig("BTC/USD"))!;
    // Warm evaluation at a safe price: computes and persists the floor checkpoint.
    await engine.handleTrailingStateForTest(cycle as any, 112, cfg, asset, "simulation");
    const cp = await h.raw.query(
      "SELECT payload_json FROM institutional_dca_events WHERE cycle_id=$1 AND event_type='exit_protection_checkpoint' ORDER BY id DESC LIMIT 1", [cycle.id]);
    expect(cp.rows.length).toBe(1);
    const floor = Number((cp.rows[0].payload_json as any).floor);
    expect(floor).toBeGreaterThan(0);

    // Cold "new process": wipe every in-memory protection state, keep PG intact.
    const { idcaExitManager } = await import("../IdcaExitManager");
    const { resetIdcaCandidateExitState } = await import("../IdcaSmartExitPolicy");
    idcaExitManager.clearExitState(cycle.id);
    resetIdcaCandidateExitState();

    // Price between the durable floor and a weak recomputed floor → the durable
    // checkpoint must restore protection and exit exactly once.
    const refetched = (await h.raw.query("SELECT * FROM institutional_dca_cycles WHERE id=$1", [cycle.id])).rows[0] as any;
    await engine.handleTrailingStateForTest({ ...refetched, id: cycle.id } as any, floor - 0.01, cfg, asset, "simulation");
    const sells = await h.raw.query("SELECT * FROM institutional_dca_orders WHERE cycle_id=$1 AND side='sell'", [cycle.id]);
    expect(sells.rows.length).toBe(1);
  }, 90000);

  it("tp_armed→trailing_active transition evaluates the unified arbitration (no skipped protections)", async () => {
    const cfg = await repo.getIdcaConfig();
    const cycle = await repo.createCycle({
      pair: "ETH/USD", strategy: "institutional_dca_v1", mode: "simulation", status: "tp_armed",
      capitalReservedUsd: "50", capitalUsedUsd: "50", totalCostBasisUsd: "50",
      totalQuantity: "0.5", avgEntryPrice: "100", currentPrice: "105", buyCount: 1,
      basePrice: "100", basePriceType: "cycle_start_price",
      tpArmedAt: new Date(Date.now() - 600_000), highestPriceAfterTp: "110",
      protectionArmedAt: new Date(Date.now() - 3600_000), protectionStopPrice: "100.30",
    } as any);
    await fundSimCycle(50);
    const asset = (await repo.getAssetConfig("ETH/USD"))!;
    // Price under the durable protection stop → transition to trailing_active
    // must still arbitrate and exit through the unified path.
    await engine.handleTpArmedStateForTest(cycle as any, 100.2, cfg, asset, "simulation");
    const row = (await h.raw.query("SELECT status, close_reason FROM institutional_dca_cycles WHERE id=$1", [cycle.id])).rows[0];
    expect(row.status).toBe("closed");
  }, 90000);

  it("concurrent exit invocations never duplicate a sell", async () => {
    const cfg = await repo.getIdcaConfig();
    const cycle = await repo.createCycle({
      pair: "BTC/USD", strategy: "institutional_dca_v1", mode: "simulation", status: "trailing_active",
      capitalReservedUsd: "50", capitalUsedUsd: "50", totalCostBasisUsd: "50",
      totalQuantity: "0.5", avgEntryPrice: "100", currentPrice: "105", buyCount: 1,
      basePrice: "100", basePriceType: "cycle_start_price",
      protectionArmedAt: new Date(Date.now() - 3600_000), protectionStopPrice: "100.30",
      trailingActiveAt: new Date(Date.now() - 1800_000), highestPriceAfterTp: "110",
    } as any);
    await fundSimCycle(50);
    const asset = (await repo.getAssetConfig("BTC/USD"))!;
    await Promise.all([
      engine.handleTrailingStateForTest(cycle as any, 100.1, cfg, asset, "simulation"),
      engine.handleTrailingStateForTest(cycle as any, 100.1, cfg, asset, "simulation"),
    ]);
    const sells = await h.raw.query("SELECT count(*)::int AS n FROM institutional_dca_orders WHERE cycle_id=$1 AND side='sell'", [cycle.id]);
    expect(sells.rows[0].n).toBe(1);
  }, 90000);

  it("legacy policy: durable armed fields do NOT arm protections (pre-P4 isolation)", async () => {
    const cfg = await repo.updateIdcaConfig({ entryUiJson: { exitPolicy: { enabled: false, version: "legacy" } } } as any);
    const cycle = await repo.createCycle({
      pair: "ETH/USD", strategy: "institutional_dca_v1", mode: "simulation", status: "active",
      capitalReservedUsd: "50", capitalUsedUsd: "50", totalCostBasisUsd: "50",
      totalQuantity: "0.5", avgEntryPrice: "100", currentPrice: "104", buyCount: 1,
      basePrice: "100", basePriceType: "cycle_start_price",
      protectionArmedAt: new Date(Date.now() - 3600_000), protectionStopPrice: "100.30",
    } as any);
    await fundSimCycle(50);
    const asset = (await repo.getAssetConfig("ETH/USD"))!;
    const { IdcaExitManager } = await import("../IdcaExitManager");
    const m = new IdcaExitManager();
    const { idcaMarketContextService } = await import("../IdcaMarketContextService");
    vi.spyOn(idcaMarketContextService, "getMarketContext").mockResolvedValue({ currentPrice: 104, pair: "ETH/USD" } as any);
    const sig = await m.evaluateExitSignals(cycle as any, asset, 100.2, cfg as any);
    expect(sig.filter((s: any) => s.exitType === "break_even")).toHaveLength(0);
    vi.restoreAllMocks();
  }, 45000);
});
