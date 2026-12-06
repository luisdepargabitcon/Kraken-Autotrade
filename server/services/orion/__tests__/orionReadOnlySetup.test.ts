// Variante B (solo lectura): el arranque NO instancia ni importa el servicio de
// avisos, el productor ni el dispatcher; no programa timers; las rutas de datos
// funcionan sin tablas de avisos y las de avisos responden 503 honesto.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";
import os from "node:os";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";

// Si la variante de solo lectura importara cualquiera de estos módulos, la
// factoría lanzaría y el test fallaría.
vi.mock("../OrionNotificationService", () => { throw new Error("OrionNotificationService no debe cargarse en solo lectura"); });
vi.mock("../OrionNotificationProducer", () => { throw new Error("OrionNotificationProducer no debe cargarse en solo lectura"); });
vi.mock("../OrionPushDispatcher", () => { throw new Error("OrionPushDispatcher no debe cargarse en solo lectura"); });
vi.mock("../OrionRuntime", () => { throw new Error("OrionRuntime no debe cargarse en solo lectura"); });
// La base desplegada (3ae1831) no tiene getPricePoint: solo
// getFreshTickerSnapshot. Se simula exactamente esa forma.
vi.mock("../../MarketDataService", () => ({ MarketDataService: {
  getFreshTickerSnapshot: vi.fn(async () => ({ ticker: { last: 95123 }, source: "KRAKEN_MARKET_DATA", fresh: true, ageMs: 500, fetchedAt: new Date("2026-01-02T00:00:00Z"), cached: false })),
  getCandles: vi.fn(async () => []),
} }));

const start = (app: express.Express): Promise<{ server: Server; base: string }> => new Promise(resolve => {
  const server = app.listen(0, "127.0.0.1", () => resolve({ server, base: `http://127.0.0.1:${(server.address() as any).port}` }));
});

describe("ORIÓN variante de solo lectura (sin avisos ni push)", () => {
  let pg: PGlite, db: ReturnType<typeof drizzle>, srv: { server: Server; base: string };
  const device = { deviceId: "00000000-0000-4000-8000-000000000001", roles: ["read", "fisco:read"] };
  const headers = { Authorization: "Bearer test" };

  beforeAll(async () => {
    pg = new PGlite();
    db = drizzle(pg);
    // Solo datos: IDCA + FISCO. Deliberadamente SIN tablas de avisos.
    for (const name of ["019_institutional_dca.sql", "021_idca_dynamic_tp.sql", "015_fisco_tables.sql"]) {
      await pg.exec(await readFile(path.resolve("db/migrations", name), "utf8"));
    }
    // Columnas reales del contrato de trazabilidad (020/038/042 ya desplegadas
    // en la base productiva; 098 llega con el backend PR #23).
    const mig = async (n: string) => (await readFile(path.resolve("db/migrations", n), "utf8")).split("\r").join("");
    const strip = (s: string, pats: RegExp[]) => pats.reduce((o, re) => o.replace(re, ""), s);
    await pg.exec(await mig("020_idca_human_messages.sql")); /* índices auxiliares opcionales */
    await pg.exec(strip(await mig("033_idca_exit_instructions.sql"), [/COMMENT ON[\s\S]*?;/g]));
    await pg.exec(strip(await mig("038_idca_execution_traceability.sql"), [/UPDATE institutional_dca_orders[\s\S]*?;/g, /CREATE INDEX[\s\S]*?;/g, /COMMENT ON[\s\S]*?;/g]));
    await pg.exec(strip(await mig("042_idca_order_fee_tracking.sql"), [/COMMENT ON[\s\S]*?;/g]));
    // Contract prerequisite from PR #23 migration 098 (without loading trading code).
    const traceSql = process.env.TANGO_TRACE_MIGRATION
      ? await readFile(path.resolve(process.env.TANGO_TRACE_MIGRATION), "utf8")
      : `create table if not exists idca_cycle_observations (
          cycle_id integer primary key references institutional_dca_cycles(id),
          favorable jsonb, adverse jsonb, observed_count integer not null default 0,
          updated_at timestamptz not null default now());
          alter table institutional_dca_orders add column if not exists entry_source text;
          alter table institutional_dca_orders add column if not exists execution_status text;`;
    await pg.exec(traceSql);
    await pg.exec(traceSql);
    const intervalSpy = vi.spyOn(globalThis, "setInterval");
    const timeoutSpy = vi.spyOn(globalThis, "setTimeout");
    const { setupOrion } = await import("../orionSetup");
    const app = express();
    app.use(express.json());
    const result = await setupOrion(app, {
      db,
      notificationsEnabled: false,
      resolveDevice: async () => device,
    });
    expect(result.notifications).toBe(false);
    expect(result.producer).toBeUndefined();
    expect(result.dispatcher).toBeUndefined();
    expect(intervalSpy).not.toHaveBeenCalled();
    expect(timeoutSpy).not.toHaveBeenCalled();
    intervalSpy.mockRestore();
    timeoutSpy.mockRestore();
    srv = await start(app);
  }, 30000);

  afterAll(async () => {
    if (srv) await new Promise<void>((r, j) => srv.server.close(e => e ? j(e) : r()));
    if (pg) await pg.close();
  });

  it("rutas de datos responden 200 sin ninguna tabla de avisos", async () => {
    for (const route of ["/api/orion/v1/idca/status", "/api/orion/v1/idca/cycles", "/api/orion/v1/fiscal/summary", "/api/orion/v1/fiscal/lots", "/api/orion/v1/fiscal/reports", "/api/orion/market/snapshot", "/api/orion/health"]) {
      const res = await fetch(srv.base + route, { headers });
      expect(res.status, route).toBe(200);
    }
    // Ticker sobre la base desplegada (sin getPricePoint): snapshot real.
    const ticker = await fetch(srv.base + "/api/orion/v1/market/ticker/BTC%2FUSD", { headers });
    expect(ticker.status).toBe(200);
    const body = await ticker.json();
    expect(body.price).toBe(95123);
    expect(body.providerTs).toBeNull(); // nunca se inventa timestamp del proveedor
  });

  it("velas cerradas únicamente: la vela del intervalo en curso se excluye (TANGO 7343881114-3)", async () => {
    const { MarketDataService } = await import("../../MarketDataService");
    const now = Date.now();
    const H = 3600e3;
    // aperturas: hace 3h (cerrada), hace 2h (cerrada), hace 30min (EN CURSO para 1h)
    vi.mocked(MarketDataService.getCandles).mockResolvedValueOnce([
      { time: Math.floor((now - 3 * H) / 1000), open: 100, high: 101, low: 99, close: 100.5, volume: 1 },
      { time: Math.floor((now - 2 * H) / 1000), open: 100.5, high: 102, low: 100, close: 101.5, volume: 1 },
      { time: Math.floor((now - 30 * 60e3) / 1000), open: 101.5, high: 103, low: 101, close: 102.5, volume: 1 },
    ] as any);
    const res = await fetch(srv.base + "/api/orion/v1/market/candles/BTC%2FUSD?timeframe=1h", { headers });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.candles.length).toBe(2); // la vela en curso jamás sale por el contrato
    const opens = body.candles.map((c: any) => Date.parse(c.t));
    for (const openMs of opens) {
      expect(openMs + H).toBeLessThanOrEqual(now + 1000); // todas realmente cerradas
    }
  });

  it("cobertura: >200 cierres recientes jamás desplazan una posición abierta antigua (TANGO-2)", async () => {
    // 210 cierres recientes + una posición abierta antigua + una bloqueada.
    const vals: string[] = [];
    for (let i = 0; i < 210; i++) {
      vals.push(`('BTC/USD','live','closed',now() - interval '${i + 1} hours',now() - interval '${i + 1} hours')`);
    }
    await pg.exec(`insert into institutional_dca_cycles (pair, mode, status, started_at, closed_at) values ${vals.join(",")}`);
    await pg.exec(`insert into institutional_dca_cycles (pair, mode, status, started_at) values
      ('BTC/USD','live','active',now() - interval '400 days'),
      ('ETH/USD','live','blocked',now() - interval '30 days')`);
    const res = await fetch(srv.base + "/api/orion/v1/idca/cycles", { headers });
    expect(res.status).toBe(200);
    const body = await res.json() as any;
    const ids = (body.cycles as any[]).map(c => c.status);
    // la posición abierta antigua y la bloqueada están presentes pese a los 210 cierres
    expect(ids.filter(s => s === "active").length).toBeGreaterThanOrEqual(1);
    expect(ids.filter(s => s === "blocked").length).toBeGreaterThanOrEqual(1);
    // cobertura declarada: historial paginado con total y hasMore
    expect(body.coverage.openComplete).toBe(true);
    expect(body.coverage.historyTotal).toBeGreaterThanOrEqual(210);
    expect(body.coverage.hasMore).toBe(true);
    expect(body.coverage.historyReturned).toBeLessThanOrEqual(50);
    expect((body.cycles as any[]).find(c => c.status === "active").favorableObservation).toBeNull();
    // segunda página: el offset avanza y no repite ids
    const page1 = (body.cycles as any[]).filter(c => !["active", "blocked", "tp_armed", "trailing_active", "paused"].includes(c.status)).map(c => c.id);
    const res2 = await fetch(srv.base + "/api/orion/v1/idca/cycles?historyOffset=50&historyLimit=50", { headers });
    const body2 = await res2.json() as any;
    const page2 = (body2.cycles as any[]).filter(c => !["active", "blocked", "tp_armed", "trailing_active", "paused"].includes(c.status)).map(c => c.id);
    expect(page2.length).toBe(50);
    expect(page1.some(id => page2.includes(id))).toBe(false);
    // la posición abierta aparece también en la segunda página (las abiertas no se reparten por offset)
    expect((body2.cycles as any[]).some(c => c.status === "active")).toBe(true);
  });

  it("expone extremos y origen confirmados sin reconstruir datos ausentes", async () => {
    await pg.exec(`insert into institutional_dca_cycles (id,pair,mode,status) values (99001,'BTC/USD','live','active');
      insert into idca_cycle_observations (cycle_id,favorable,adverse,observed_count) values
      (99001,'{"pnlUsd":4,"pnlPct":4,"price":104,"quantity":1,"costBasisUsd":100,"observedAt":"2026-12-02T10:00:00Z","basis":"remaining_open_position_gross_estimate"}',
      '{"pnlUsd":-6,"pnlPct":-6,"price":94,"quantity":1,"costBasisUsd":100,"observedAt":"2026-12-02T09:00:00Z","basis":"remaining_open_position_gross_estimate"}',2);
      insert into institutional_dca_orders (cycle_id,pair,mode,order_type,side,price,quantity,gross_value_usd,net_value_usd,execution_status,entry_source)
      values (99001,'BTC/USD','live','base_buy','buy',100,1,100,100,'filled','trailing_buy');
      insert into institutional_dca_events (cycle_id,pair,mode,event_type,message,payload_json)
      values (99001,'BTC/USD','live','cycle_started','opened','{"marketScore":69,"weeklyTrend":"neutral","contextCapturedAt":"2026-12-02T10:00:00Z"}');`);
    const response = await fetch(srv.base + "/api/orion/v1/idca/cycles", { headers });
    expect(response.status).toBe(200);
    const body = await response.json() as any;
    const c = body.cycles.find((row: any) => row.id === 99001);
    expect(c.entrySource).toBe("trailing_buy");
    expect(c.favorableObservation.pnlUsd).toBe(4);
    expect(c.favorableObservation.pnlPct).toBe(4);
    expect(c.adverseObservation.pnlPct).toBe(-6);
    expect(c.entryContext.marketScore).toBe(69);
  });

  it("elige el primer base_buy ejecutado con evidencia y respeta el modo", async () => {
    const fixtures = [
      { id: 99100, mode: "live", state: "partial", qty: 0.2, executed: 0.2, fillPrice: 100, source: "trailing_buy", expected: "trailing_buy" },
      { id: 99101, mode: "live", state: "reconciled", qty: 1, executed: 1, fillPrice: 100, source: "plus", expected: "plus" },
      { id: 99102, mode: "live", state: "legacy", qty: 1, executed: 1, fillPrice: 100, source: "recovery", expected: "recovery" },
      { id: 99103, mode: "live", state: "legacy", qty: 1, executed: null, fillPrice: null, source: "normal", expected: null },
      { id: 99104, mode: "live", state: "pending", qty: 1, executed: null, fillPrice: null, source: "normal", expected: null },
      { id: 99105, mode: "live", state: "uncertain", qty: 1, executed: 1, fillPrice: 100, source: "normal", expected: null },
      { id: 99106, mode: "live", state: "phantom_voided", qty: 1, executed: 1, fillPrice: 100, source: "normal", expected: null },
      { id: 99107, mode: "live", state: "filled", qty: 0, executed: 0, fillPrice: 100, source: "normal", expected: null },
      { id: 99108, mode: "live", state: "simulated", qty: 1, executed: 1, fillPrice: 100, source: "normal", expected: null },
      { id: 99109, mode: "simulation", state: "simulated", qty: 1, executed: 1, fillPrice: 100, source: "normal", expected: "normal" },
    ];
    for (const f of fixtures) {
      await pg.query("insert into institutional_dca_cycles (id,pair,mode,status) values ($1,'BTC/USD',$2,'active')", [f.id, f.mode]);
      await pg.query(`insert into institutional_dca_orders (cycle_id,pair,mode,order_type,side,price,quantity,gross_value_usd,net_value_usd,execution_status,entry_source,executed_quantity,avg_fill_price)
        values ($1,'BTC/USD',$2,'base_buy','buy',100,$3,100,100,$4,$5,$6,$7)`, [f.id, f.mode, f.qty, f.state, f.source, f.executed, f.fillPrice]);
    }
    await pg.query(`insert into institutional_dca_orders (cycle_id,pair,mode,order_type,side,price,quantity,gross_value_usd,net_value_usd,execution_status,entry_source,executed_at)
      values (99104,'BTC/USD','live','base_buy','buy',100,1,100,100,'filled','normal',now()+interval '1 second')`);
    const body = await (await fetch(srv.base + "/api/orion/v1/idca/cycles", { headers })).json();
    for (const f of fixtures) {
      const row = body.cycles.find((c: any) => c.id === f.id);
      expect(row.entrySource, `${f.id} ${f.mode}/${f.state}`).toBe(f.id === 99104 ? "normal" : f.expected);
    }
  });

  it("declara contrato de ciclos no disponible ante esquema ausente sin exponer SQL", async () => {
    const app = express();
    const { setupOrion } = await import("../orionSetup");
    await setupOrion(app, { notificationsEnabled: false, resolveDevice: async () => device,
      db: { execute: async () => { throw Object.assign(new Error("synthetic schema detail"), { cause: { code: "42P01" } }); } } });
    const missing = await start(app);
    try {
      const res = await fetch(missing.base + "/api/orion/v1/idca/cycles", { headers });
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual({ error: "schema_contract_unavailable", contract: "orion.v1.idca.cycles" });
    } finally {
      await new Promise<void>((resolve, reject) => missing.server.close(e => e ? reject(e) : resolve()));
    }
  });

  it("no presenta el último contexto de venta parcial como contexto acreditado de cierre", async () => {
    await pg.exec(`insert into institutional_dca_cycles (id,pair,mode,status,total_quantity,closed_at)
      values (99200,'ETH/USD','live','closed',0,now());
      insert into institutional_dca_events (cycle_id,pair,mode,event_type,message,payload_json)
      values (99200,'ETH/USD','live','sell_market_context','synthetic partial context',
      '{"exitContext":{"qualityStatus":"ok","vwapZone":"support","capturedAt":"2026-01-01T00:00:00Z"},"orderType":"partial_sell"}');`);
    const body = await (await fetch(srv.base + "/api/orion/v1/idca/cycles", { headers })).json();
    const row = body.cycles.find((c: any) => c.id === 99200);
    expect(row.exitContext.qualityStatus).toBe("ok");
    expect(row.exitContextRole).toBe("unverified_last_sell_context");
    expect(row.closingContext).toBeNull();
    expect(row.closingContextReason).toBe("no_durable_execution_reference");
  });

  it("avisos responden 503 notifications_unavailable y push no existe", async () => {
    const list = await fetch(srv.base + "/api/orion/notifications", { headers });
    expect(list.status).toBe(503);
    expect((await list.json()).error).toBe("notifications_unavailable");
    const count = await fetch(srv.base + "/api/orion/notifications/unread-count", { headers });
    expect(count.status).toBe(503);
    // Las rutas de escritura push ni siquiera se registran.
    const sub = await fetch(srv.base + "/api/orion/push/subscribe", { method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: "{}" });
    expect(sub.status).toBe(404);
  });
});
