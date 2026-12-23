import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import express, { Express } from "express";
import http from "http";

// Rutas GET bajo perfil qa_readonly (orden 7995319023 §1):
//  - GET /api/grid-isolated/config con tabla vacía → 200 config efímera
//    (_ephemeral, id "") SIN INSERT/secuencias; con fila → 200 normal.
//  - GET /api/institutional-dca/market-context/preview[/:pair] con fuente de
//    mercado aislada → 503 market_data_isolated degradado (sin venue, sin
//    stack), jamás intento de conexión externa.

const DB_ROWS = new Map<string, any[]>();
function setRows(table: string, rows: any[]) { DB_ROWS.set(table, rows); }

vi.mock("../../services/exchanges/RevolutXService", () => ({
  revolutXService: {
    isInitialized: vi.fn().mockReturnValue(false),
    placeOrder: vi.fn(),
    cancelOrder: vi.fn(),
    getBalance: vi.fn().mockResolvedValue({ USD: 0, BTC: 0 }),
    postOnlySupported: true,
    resolveGridPairConstraints: vi.fn().mockResolvedValue({ pair: "BTC/USD" }),
  },
}));

const dataExchangeInitialized = { value: false };
vi.mock("../../services/exchanges/ExchangeFactory", () => ({
  ExchangeFactory: {
    getDataExchange: vi.fn(() => ({ isInitialized: () => dataExchangeInitialized.value })),
    getDataExchangeType: vi.fn(() => "kraken"),
    getTradingExchange: vi.fn(() => { throw new Error("VENUE_UNAVAILABLE:not_initialized"); }),
    getTradingExchangeFees: vi.fn(() => { throw new Error("VENUE_UNAVAILABLE:not_initialized"); }),
  },
}));

vi.mock("../../services/botLogger", () => ({
  botLogger: {
    info: vi.fn().mockResolvedValue(undefined),
    warn: vi.fn().mockResolvedValue(undefined),
    error: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock("../../services/MarketDataService", () => ({
  MarketDataService: {
    getTicker: vi.fn().mockResolvedValue(null),
    getPrice: vi.fn().mockResolvedValue(0),
    getCandles: vi.fn().mockResolvedValue([]),
    getATR: vi.fn().mockResolvedValue(null),
    getCandlesFromDb: vi.fn().mockResolvedValue(null),
    putPrice: vi.fn(),
    putCandles: vi.fn(),
  },
}));

vi.mock("../../db", () => {
  const chainable: any = {
    _table: null,
    from(t: any) { this._table = t; return this; },
    where() { return this; },
    orderBy() { return this; },
    limit() { return Promise.resolve(DB_ROWS.get(this._table?.__name) ?? []); },
    then(resolve: any) { return Promise.resolve(DB_ROWS.get(this._table?.__name) ?? []).then(resolve); },
  };
  const insertValues = vi.fn(() => ({ returning: vi.fn().mockResolvedValue([{ id: 1 }]) }));
  const db = {
    select: vi.fn(() => chainable),
    insert: vi.fn(() => ({ values: insertValues })),
    update: vi.fn(() => ({ set: vi.fn(() => ({ where: vi.fn().mockResolvedValue([]) })) })),
    delete: vi.fn(() => ({ where: vi.fn().mockResolvedValue([]) })),
    execute: vi.fn(async () => ({ rows: [] })),
    transaction: vi.fn(async (fn: any) => fn(this)),
    __insertValues: insertValues,
  };
  return { db };
});

vi.mock("@shared/schema", () => ({
  gridIsolatedEvents: { __name: "grid_isolated_events", createdAt: "created_at" },
  gridIsolatedLevels: { __name: "grid_isolated_levels" },
  gridIsolatedCycles: { __name: "grid_isolated_cycles" },
  gridRangeVersions: { __name: "grid_range_versions" },
  gridIsolatedConfigs: { __name: "grid_isolated_configs" },
  exchangeBalanceSnapshots: { __name: "exchange_balance_snapshots" },
  strategyCapitalReservations: { __name: "strategy_capital_reservations" },
  gridIsolatedMetricsSnapshots: { __name: "grid_isolated_metrics_snapshots" },
  gridIsolatedBacktests: { __name: "grid_isolated_backtests" },
  INSTITUTIONAL_DCA_ALLOWED_PAIRS: ["BTC/USD", "ETH/USD"],
}));

vi.mock("drizzle-orm", () => ({
  eq: vi.fn(),
  desc: vi.fn(),
  asc: vi.fn(),
  and: vi.fn(),
  or: vi.fn(),
  ne: vi.fn(),
  lt: vi.fn(),
  gt: vi.fn(),
  gte: vi.fn(),
  lte: vi.fn(),
  inArray: vi.fn(),
  isNull: vi.fn(),
  notInArray: vi.fn(),
  sql: vi.fn((strings: TemplateStringsArray, ...vals: any[]) => ({ sql: strings.join("?"), params: vals })),
}));

// Módulos pesados de institutionalDca.routes — no ejercidos por estas rutas.
vi.mock("../../services/institutionalDca/IdcaRepository", () => ({ getVwapAnchor: vi.fn().mockResolvedValue(null) }));
vi.mock("../../services/institutionalDca/IdcaEngine", () => ({}));
vi.mock("../../services/institutionalDca/IdcaTelegramNotifier", () => ({}));
vi.mock("../../services/institutionalDca/IdcaExitInstructionRepository", () => ({}));
vi.mock("../../services/institutionalDca/IdcaExitExecutor", () => ({
  sendInstructionCreatedTelegram: vi.fn(), sendInstructionCancelledTelegram: vi.fn(), executeExitInstruction: vi.fn(),
}));
vi.mock("../../services/institutionalDca/IdcaEntryPolicy", () => ({ describeIdcaEntryPolicy: vi.fn() }));
vi.mock("../../services/institutionalDca/IdcaSmartExitPolicy", () => ({ resolveIdcaExitPolicy: vi.fn(), getIdcaCandidateLastDiagnostics: vi.fn() }));
vi.mock("../../services/institutionalDca/IdcaMarketContextService", () => ({
  idcaMarketContextService: {
    getPreviewContext: vi.fn().mockRejectedValue(new Error("No current price available for BTC/USD")),
    getMultipleContexts: vi.fn().mockRejectedValue(new Error("No current price available for BTC/USD")),
  },
}));
vi.mock("../../services/institutionalDca/IdcaSliderConfig", () => ({ getEffectiveEntryConfig: vi.fn(), ENTRY_SLIDER_DEFAULTS: {} }));
vi.mock("../../services/institutionalDca/IdcaMarketDataHealthService", () => ({ checkMarketDataHealth: vi.fn(), computeEntryDataHealth: vi.fn() }));
vi.mock("../../services/institutionalDca/IdcaDynamicDistanceService", () => ({ parseDynamicDistanceConfig: vi.fn() }));
vi.mock("../../services/institutionalDca/IdcaSmartLayer", () => ({ computeATRPct: vi.fn() }));
vi.mock("../../services/institutionalDca/IdcaDynamicReboundResolver", () => ({ resolveIdcaDynamicRebound: vi.fn(), getDefaultDynamicReboundConfig: vi.fn() }));
vi.mock("../../services/institutionalDca/TrailingBuyManager", () => ({ TrailingBuyManager: class {} }));
vi.mock("../../services/marketMetrics/marketMetricsAdvisory", () => ({ evaluateMarketMetricsAdvisory: vi.fn() }));
vi.mock("../../services/serverLogsService", () => ({ serverLogsService: { getLines: vi.fn(() => []), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("../../services/institutionalDca/idcaLogParser", () => ({ isIdcaLine: vi.fn(), parseIdcaLog: vi.fn() }));

import { registerGridIsolatedRoutes } from "../gridIsolated.routes";
import { registerInstitutionalDcaRoutes } from "../institutionalDca.routes";
import { gridIsolatedEngine } from "../../services/gridIsolated/gridIsolatedEngine";
import { db } from "../../db";

const SAFE_ENV = "qa_readonly";

function createApp(): Express {
  const app = express();
  app.use(express.json());
  registerGridIsolatedRoutes(app);
  registerInstitutionalDcaRoutes(app);
  return app;
}

async function simulateGet(app: Express, path: string): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    server.listen(0, () => {
      const port = (server.address() as any).port;
      http.get(`http://localhost:${port}${path}`, (res) => {
        let data = "";
        res.on("data", (chunk) => { data += chunk; });
        res.on("end", () => {
          server.close();
          try { resolve({ status: res.statusCode || 200, body: JSON.parse(data) }); }
          catch { resolve({ status: res.statusCode || 200, body: data }); }
        });
      }).on("error", (err) => { server.close(); reject(err); });
    });
  });
}

const GRID_ROW = {
  id: 7, pair: "BTC/USD", mode: "OFF", capitalProfile: "balanced", executionPolicy: "MAKER_ONLY",
  defaultExitPolicyVersion: "FIRST_PROFITABLE_HIGHER_RUNG_V2", trailingEnabled: false, stopLossEnabled: false,
  trailingMode: "adaptive_atr", trailingAtrMultiplier: "0.75", trailingMinPct: "0.25", trailingMaxPct: "1.20",
  trailingAtrSmoothingAlpha: "0.25", buyFeePct: "0.09", sellFeePct: "0.09", netProfitTargetPct: "0.8",
  bandPeriod: 20, bandStdDevMultiplier: "2", atrPeriod: 14, atrTimeframe: "1h",
  gridStepAtrMultiplier: "0.5", gridStepMinPct: "0.3", gridStepMaxPct: "2.5",
  geometricRatioMin: "0.95", geometricRatioMax: "1.05",
  trailingActivationPct: "1.5", trailingStopPct: "0.4",
  stopLossSoftPct: "3", stopLossHardPct: "6", stopLossEmergencyPct: "10",
  hodlRecoveryEnabled: true,
  pumpGuardDeviationPct: "5", pumpGuardVolumeSpikeRatio: "3", pumpGuardCooldownMinutes: 30,
  dumpGuardDeviationPct: "5", dumpGuardVolumeSpikeRatio: "3", dumpGuardCooldownMinutes: 30,
  maxOpenCycles: 10, maxDailyOrders: 40, fiscalStatus: "ok", isActive: false,
  createdAt: new Date("2026-01-01"), updatedAt: new Date("2026-01-02"),
};

describe("GETs de solo lectura bajo perfil qa_readonly", () => {
  let app: Express;
  let savedProfile: string | undefined;

  beforeEach(() => {
    savedProfile = process.env.NEXA_SAFE_PROFILE;
    process.env.NEXA_SAFE_PROFILE = SAFE_ENV;
    DB_ROWS.clear();
    vi.clearAllMocks();
    (gridIsolatedEngine as any).config = null;
    (gridIsolatedEngine as any).levels = [];
    (gridIsolatedEngine as any).cycles = [];
    (gridIsolatedEngine as any).activeRangeVersion = null;
    dataExchangeInitialized.value = false;
    app = createApp();
  });
  afterEach(() => {
    if (savedProfile === undefined) delete process.env.NEXA_SAFE_PROFILE;
    else process.env.NEXA_SAFE_PROFILE = savedProfile;
  });

  it("grid config: tabla vacía + safe → 200 efímero SIN INSERT ni secuencias", async () => {
    setRows("grid_isolated_configs", []);
    const res = await simulateGet(app, "/api/grid-isolated/config");
    expect(res.status).toBe(200);
    expect(res.body._ephemeral).toBe(true);
    expect(res.body.id).toBe("");
    expect(res.body.pair).toBe("BTC/USD");
    expect(res.body.mode).toBe("OFF");
    expect(res.body).toHaveProperty("effectiveTakerFeePct");
    // Ningún INSERT: saveConfig jamás se ejecuta bajo perfil seguro.
    expect((db as any).insert).not.toHaveBeenCalled();
  });

  it("grid config: con fila + safe → 200 normal sin _ephemeral", async () => {
    setRows("grid_isolated_configs", [GRID_ROW]);
    const res = await simulateGet(app, "/api/grid-isolated/config");
    expect(res.status).toBe(200);
    expect(res.body.id).toBe("7");
    expect(res.body._ephemeral).toBeUndefined();
    expect(res.body.mode).toBe("OFF");
    expect((db as any).insert).not.toHaveBeenCalled();
  });

  it("grid config: tabla vacía SIN perfil seguro → INSERT default (comportamiento intacto)", async () => {
    delete process.env.NEXA_SAFE_PROFILE;
    (gridIsolatedEngine as any).config = null;
    setRows("grid_isolated_configs", []);
    const res = await simulateGet(app, "/api/grid-isolated/config");
    expect(res.status).toBe(200);
    expect((db as any).insert).toHaveBeenCalled();
    expect(res.body._ephemeral).toBeUndefined();
  });

  it("market-context preview: safe + fuente aislada → 503 market_data_isolated", async () => {
    const res = await simulateGet(app, "/api/institutional-dca/market-context/preview");
    expect(res.status).toBe(503);
    expect(res.body.error).toBe("market_data_isolated");
    expect(res.body.degraded).toBe(true);
    expect(res.body.profile).toBe("qa_readonly");
    expect(res.body.reason).toBe("source_isolated");
  });

  it("market-context preview/:pair: safe + fuente aislada → 503 market_data_isolated", async () => {
    const res = await simulateGet(app, "/api/institutional-dca/market-context/preview/BTC%2FUSD");
    expect(res.status).toBe(503);
    expect(res.body.error).toBe("market_data_isolated");
    expect(res.body.reason).toBe("source_isolated");
    // Nunca se invoca el servicio (ni el exchange): fuente aislada → no se intenta.
    const svc = (await import("../../services/institutionalDca/IdcaMarketContextService")).idcaMarketContextService;
    expect(svc.getPreviewContext).not.toHaveBeenCalled();
  });

  it("market-context preview: safe + fuente inicializada pero fallo → 503 source_unavailable", async () => {
    dataExchangeInitialized.value = true;
    const res = await simulateGet(app, "/api/institutional-dca/market-context/preview/BTC%2FUSD");
    expect(res.status).toBe(503);
    expect(res.body.error).toBe("market_data_isolated");
    expect(res.body.reason).toBe("source_unavailable");
    expect(JSON.stringify(res.body)).not.toContain("No current price"); // sanitizado, sin mensaje interno
  });

  it("market-context preview: SIN perfil seguro → 500 clásico (comportamiento intacto)", async () => {
    delete process.env.NEXA_SAFE_PROFILE;
    const res = await simulateGet(app, "/api/institutional-dca/market-context/preview/BTC%2FUSD");
    expect(res.status).toBe(500);
  });
});
