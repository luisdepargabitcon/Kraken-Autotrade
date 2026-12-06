// SIMULACIÓN DE TRASPLANTE — base real 3ae1831 + paquete A+B instalado +
// orion.routes.ts nuevo (PR #25) + orionMarketContext.ts + migración 098
// aplicada a PostgreSQL equivalente (PGlite). Verifica el contrato
// read-only completo: /idca/cycles con executions/reasons/exitContext/
// entrySource/observaciones, /idca/status, /market/context, /market/ticker,
// /market/candles y avisos 503. No prueba nada fuera de este árbol.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";

// La base 3ae1831 no tiene getPricePoint ni getCandleSeries: el mock reproduce
// exactamente la superficie disponible allí (getCandles + getFreshTickerSnapshot).
const TFMS = 3600e3;
const nowMs = Date.now();
const upCandles = Array.from({ length: 60 }, (_, i) => {
  const close = 100 + i * 0.5;
  const openMs = nowMs - (60 - i) * TFMS;
  return { time: Math.floor(openMs / 1000), open: close - 0.1, high: close + 0.2, low: close - 0.2, close, volume: 1 };
});
vi.mock("../../MarketDataService", () => ({
  MarketDataService: {
    getCandles: vi.fn(async (pair: string) => (pair === "BTC/USD" ? upCandles : [])),
    getFreshTickerSnapshot: vi.fn(async (pair: string) => ({
      ticker: { last: pair === "BTC/USD" ? 130 : null },
      source: "KRAKEN_MARKET_DATA", fresh: true, ageMs: 400,
      fetchedAt: new Date(nowMs - 400), cached: false,
    })),
  },
}));

const start = (app: express.Express): Promise<{ server: Server; base: string }> => new Promise(resolve => {
  const server = app.listen(0, "127.0.0.1", () => resolve({ server, base: `http://127.0.0.1:${(server.address() as any).port}` }));
});

describe("trasplante 3ae1831 + A+B + contrato nuevo + 098 (PGlite)", () => {
  let pg: PGlite, srv: { server: Server; base: string };
  const headers = { Authorization: "Bearer test" };
  const device = { deviceId: "00000000-0000-4000-8000-0000000000dd", roles: ["read", "fisco:read"] };

  beforeAll(async () => {
    pg = new PGlite();
    const mig = async (n: string) => (await readFile(path.resolve("db/migrations", n), "utf8")).split("\r").join("");
    const strip = (s: string, pats: RegExp[]) => pats.reduce((o, re) => o.replace(re, ""), s);
    // Misma secuencia que orionReadOnlySetup + 098 real del PR #23.
    for (const name of ["019_institutional_dca.sql", "021_idca_dynamic_tp.sql", "015_fisco_tables.sql"]) {
      await pg.exec(await mig(name));
    }
    try { await pg.exec(await mig("020_idca_human_messages.sql")); } catch { }
    try { await pg.exec(strip(await mig("033_idca_exit_instructions.sql"), [/COMMENT ON[\s\S]*?;/g])); } catch { }
    try { await pg.exec(strip(await mig("038_idca_execution_traceability.sql"), [/UPDATE institutional_dca_orders[\s\S]*?;/g, /CREATE INDEX[\s\S]*?;/g, /COMMENT ON[\s\S]*?;/g])); } catch { }
    try { await pg.exec(strip(await mig("042_idca_order_fee_tracking.sql"), [/COMMENT ON[\s\S]*?;/g])); } catch { }
    await pg.exec(await mig("098_idca_cycle_trace.sql")); // archivo real, tal cual psql

    // Datos mínimos: un ciclo live con compra base (entry_source) y eventos.
    await pg.query(`insert into institutional_dca_cycles (pair, mode, status, buy_count, capital_used_usd, avg_entry_price, total_quantity)
      values ('BTC/USD','live','active',1,100,100,1.0)`);
    await pg.query(`insert into idca_cycle_observations (cycle_id, favorable, adverse, observed_count)
      select id, '{"pnlUsd":5}'::jsonb, '{"pnlUsd":-2}'::jsonb, 3 from institutional_dca_cycles limit 1`);
    await pg.query(`insert into institutional_dca_orders (cycle_id, pair, mode, order_type, side, price, quantity, gross_value_usd, net_value_usd, execution_status, entry_source, trigger_reason, human_reason, executed_at)
      select id, 'BTC/USD','live','base_buy','buy',100,1.0,100,100,'filled','normal','initial_buy','Compra base', now() from institutional_dca_cycles limit 1`);
    await pg.query(`insert into institutional_dca_events (cycle_id, pair, mode, event_type, severity, message, payload_json)
      select id, 'BTC/USD','live','sell_market_context','info','Contexto de mercado al vender',
        '{"exitContext":{"qualityStatus":"ok","dataAsOf":"2026-01-01T00:00:00Z","capturedAt":"2026-01-01T00:05:00Z","vwapZone":"above"}}'::jsonb
      from institutional_dca_cycles limit 1`);

    const db = drizzle(pg);
    const { registerOrionRoutes } = await import("../../../routes/orion.routes");
    const app = express();
    app.use(express.json());
    registerOrionRoutes(app, { db, resolveDevice: async (req: any) => (req.headers.authorization ? device : null) });
    srv = await start(app);
  }, 60000);

  afterAll(async () => {
    if (srv) await new Promise<void>((r, j) => srv.server.close(e => e ? j(e) : r()));
    if (pg) await pg.close();
  });

  it("098 aplicada: tabla y columna existen en el esquema equivalente", async () => {
    const t = await pg.query(`select to_regclass('idca_cycle_observations') as t`);
    expect(t.rows[0].t).toBe("idca_cycle_observations");
    const c = await pg.query(`select column_name from information_schema.columns where table_name='institutional_dca_orders' and column_name='entry_source'`);
    expect(c.rows.length).toBe(1);
  });

  it("GET /api/orion/v1/idca/cycles → ciclo con entrySource, observaciones, executions, reasons, exitContext", async () => {
    const res = await fetch(`${srv.base}/api/orion/v1/idca/cycles`, { headers });
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(Array.isArray(j.cycles)).toBe(true);
    expect(j.cycles.length).toBe(1);
    const c = j.cycles[0];
    expect(c.pair).toBe("BTC/USD");
    expect(c.entrySource).toBe("normal");
    expect(c.favorableObservation).toBeTruthy();
    expect(c.executions.length).toBe(1);
    expect(c.executions[0].entrySource).toBe("normal");
    expect(c.executions[0].executionStatus).toBe("filled");
    expect(c.reasons.some(r => r.eventType === "sell_market_context")).toBe(true);
    expect(c.exitContext?.qualityStatus).toBe("ok");
    expect(j.coverage.openComplete).toBe(true);
    expect(j.coverage.historyTotal).toBe(0);
  });

  it("GET /api/orion/v1/idca/status → contadores reales", async () => {
    const res = await fetch(`${srv.base}/api/orion/v1/idca/status`, { headers });
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j.openPositions).toBe(1);
    expect(j.liveOpenPositions).toBe(1);
  });

  it("GET /api/orion/v1/market/context/BTC/USD → evaluación ok con velas sintéticas", async () => {
    const res = await fetch(`${srv.base}/api/orion/v1/market/context/BTC%2FUSD?timeframe=1h`, { headers });
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j.evaluation.status).toBe("ok");
    expect(j.trend.category).toBe("alza");
    expect(j.zone.segment).toBe("subida_fuerte");
    expect(j.candlesUsed).toBe(60);
  });

  it("GET /api/orion/v1/market/context/ETH/USD → unavailable honesto (sin velas)", async () => {
    const res = await fetch(`${srv.base}/api/orion/v1/market/context/ETH%2FUSD?timeframe=1h`, { headers });
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j.evaluation.status).toBe("unavailable");
    expect(j.evaluation.reason).toBe("insufficient_closed_candles");
    expect(j.trend).toBeNull();
  });

  it("GET /api/orion/v1/market/ticker y candles → contrato previo intacto", async () => {
    const t = await fetch(`${srv.base}/api/orion/v1/market/ticker/BTC%2FUSD`, { headers });
    expect(t.status).toBe(200);
    const tj = await t.json();
    expect(tj.pair).toBe("BTC/USD");
    expect(tj.validity).toBe("valid");
    const c = await fetch(`${srv.base}/api/orion/v1/market/candles/BTC%2FUSD?timeframe=1h`, { headers });
    expect(c.status).toBe(200);
    const cj = await c.json();
    expect(Array.isArray(cj.candles)).toBe(true);
  });

  it("avisos → 503 notifications_unavailable (variante solo lectura intacta)", async () => {
    const res = await fetch(`${srv.base}/api/orion/notifications`, { headers });
    expect(res.status).toBe(503);
  });

  it("sin sesión → 401 en todas las rutas de datos", async () => {
    for (const p of ["/api/orion/v1/idca/cycles", "/api/orion/v1/market/context/BTC%2FUSD", "/api/orion/v1/market/ticker/BTC%2FUSD"]) {
      const res = await fetch(`${srv.base}${p}`);
      expect(res.status).toBe(401);
    }
  });
});
