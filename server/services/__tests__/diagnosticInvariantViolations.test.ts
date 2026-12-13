/**
 * DIAGNÓSTICO DE INVARIANTES B1 — fase de contraauditoría (runtime congelado).
 * Reproducciones dinámicas en PostgreSQL 18 desechable, storage real, sin tocar
 * código de producción. Cada test aserta el comportamiento CORRECTO exigido por
 * el invariante; el fallo demuestra la violación residual documentada por TANGO.
 *
 * Matriz:
 *  INV-B1: replay tras reinicio doble-contabiliza fills (acumuladores en memoria).
 *  INV-B2: delta acumulativo tras reinicio aplica el TOTAL como delta.
 *  INV-C1: updatePositionWithFill no deduplica por fillId en la operación SQL.
 *  INV-C2: aplicación concurrente (read-modify-write) pierde actualizaciones.
 *  INV-C3: mutación de posición no transaccional con persistencia de trade.
 */
import os from "os";
import path from "path";
import { describe, expect, it, afterAll, beforeAll, vi } from "vitest";
import EmbeddedPostgres from "embedded-postgres";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";

const fakeVenue = vi.hoisted(() => {
  const state = { orders: {} as Record<string, any>, fills: [] as any[] };
  return {
    state,
    service: {
      getOrder: vi.fn(async (orderId: string) => state.orders[orderId] ?? null),
      getFills: vi.fn(async (_q?: any) => state.fills),
      getFillsForOrder: vi.fn(async () => []),
      normalizePairFromExchange: (s: string) => s,
    },
  };
});

vi.mock("../exchanges/RevolutXService", () => ({
  RevolutXService: { getInstance: () => fakeVenue.service },
}));
vi.mock("../botLogger", () => ({
  botLogger: { info: vi.fn(async () => {}), warn: vi.fn(async () => {}), error: vi.fn(async () => {}), critical: vi.fn(async () => {}) },
}));
vi.mock("../positionsWebSocket", () => ({
  positionsWs: { broadcastPositionUpdate: vi.fn(), broadcast: vi.fn(), emitFillReceived: vi.fn(), emitPositionUpdated: vi.fn() },
}));

const PORT = 26600 + ((process.pid + 137) % 7000);
let epg: EmbeddedPostgres;
let pool: Pool;
let storage: any;
let startFillWatcher: any;
let stopAllFillWatchers: any;

async function sqlText(t: string, params?: any[]) { return pool.query(t, params); }

beforeAll(async () => {
  const dir = path.join(os.tmpdir(), `epg-invdiag-${process.pid}-${Date.now()}`);
  epg = new EmbeddedPostgres({ databaseDir: dir, user: "invdiag", password: "invdiag", port: PORT, persistent: false, initdbFlags: ["--encoding=UTF8", "--locale=C"] });
  for (let attempt = 1; ; attempt++) {
    try { await epg.initialise(); break; } catch (e) {
      if (attempt >= 5) throw e;
      await new Promise(r => setTimeout(r, 1500 * attempt));
    }
  }
  await epg.start();
  process.env.DATABASE_URL = `postgresql://invdiag:invdiag@127.0.0.1:${PORT}/postgres`;
  pool = new Pool({ host: "127.0.0.1", port: PORT, user: "invdiag", password: "invdiag", database: "postgres", max: 6 });
  const db = drizzle(pool);
  void db;

  const { applyIdcaSchema, CANDIDATE_MIGRATIONS_ALL } = await import("../institutionalDca/__tests__/helpers/idcaPgliteDb");
  await applyIdcaSchema(sqlText, CANDIDATE_MIGRATIONS_ALL);
  const fs012 = await import("fs");
  await sqlText(fs012.readFileSync("db/migrations/012_order_intents_hybrid_guard.sql", "utf-8"));
  const { getTableColumns, getTableName } = await import("drizzle-orm");
  const schema = await import("@shared/schema");
  for (const table of [schema.trades, schema.openPositions]) {
    const cols = Object.values(getTableColumns(table)) as any[];
    const name = getTableName(table);
    const defs = cols.map(c => `"${c.name}" ${c.getSQLType()}`).join(",");
    await sqlText(`CREATE TABLE IF NOT EXISTS "${name}" (${defs})`);
  }
  const storageMod = await import("../../storage");
  storage = storageMod.storage;
  const fw = await import("../FillWatcher");
  startFillWatcher = fw.startFillWatcher;
  stopAllFillWatchers = fw.stopAllFillWatchers;
}, 240_000);

afterAll(async () => {
  try { stopAllFillWatchers?.(); } catch { /* noop */ }
  try { await pool.end(); } catch { /* noop */ }
  try { const dbmod = await import("../../db"); await (dbmod as any).pool.end(); } catch { /* noop */ }
  try { await epg.stop(); } catch { /* noop */ }
}, 120_000);

let seq = 0;
function uid(p: string) { return `${p}_${++seq}_${Date.now() % 100000}`; }

async function seedPosition(clientOrderId: string, opts: { amountBase?: string; costQuote?: string; fillCount?: number; venueOrderId?: string; status?: string } = {}) {
  await sqlText(`INSERT INTO open_positions (lot_id,exchange,pair,entry_price,amount,highest_price,client_order_id,venue_order_id,status,expected_amount,engine_owner,origin,total_amount_base,total_cost_quote,fill_count)
    VALUES ('${clientOrderId}','revolutx','BTC/USD','100','${opts.amountBase ?? "0"}','100','${clientOrderId}',${opts.venueOrderId ? `'${opts.venueOrderId}'` : "NULL"},'${opts.status ?? "PENDING_FILL"}','0.5',NULL,'legacy','${opts.amountBase ?? "0"}','${opts.costQuote ?? "0"}',${opts.fillCount ?? 0})`);
}

async function posRow(clientOrderId: string) {
  const r = await sqlText(`SELECT total_amount_base,total_cost_quote,fill_count,status,last_fill_id FROM open_positions WHERE client_order_id='${clientOrderId}'`);
  return r.rows[0];
}
// SUPERSEDED — evidencia diagnóstica del baseline (FASE 1, comment-7601096888).
// Estos tests ejercitan updatePositionWithFill — método legacy NO atómico que tras
// B1-CIERRE ya no tiene callers de producción (FillWatcher enruta todo por
// applyFillToLegacyOrder). Los mismos invariantes quedan verificados dinámicamente
// contra el contrato corregido en integrationB1CierreInvariantes.test.ts (14/14)
// e invC3AtomicityRepro.test.ts. Se conservan como evidencia histórica del diagnóstico.

describe.skip("DIAGNÓSTICO INVARIANTES — violaciones residuales", () => {
  it("INV-C1: el mismo fillId aplicado dos veces no debe doble-contabilizar la posición", async () => {
    const coid = uid("invc1");
    await seedPosition(coid, { venueOrderId: `V_${coid}` });
    const fill = { fillId: `F_${coid}_1`, price: 100, amount: 0.3, executedAt: new Date() };
    await storage.updatePositionWithFill(coid, fill);
    // Replay del mismo fill (tras reinicio el dedup en memoria se pierde).
    await storage.updatePositionWithFill(coid, fill);
    const row = await posRow(coid);
    expect(parseFloat(row.total_amount_base)).toBeCloseTo(0.3, 8);
    expect(parseFloat(row.total_cost_quote)).toBeCloseTo(30, 6);
    expect(row.fill_count).toBe(1);
  });

  it("INV-C2: aplicaciones concurrentes del mismo fill no deben perder ni duplicar contabilidad", async () => {
    const coid = uid("invc2");
    await seedPosition(coid, { venueOrderId: `V_${coid}` });
    const fill = { fillId: `F_${coid}_1`, price: 100, amount: 0.2, executedAt: new Date() };
    // Dos polls solapados (setInterval sin mutex) procesan el mismo fill a la vez.
    await Promise.all([
      storage.updatePositionWithFill(coid, fill),
      storage.updatePositionWithFill(coid, fill),
    ]);
    const row = await posRow(coid);
    expect(parseFloat(row.total_amount_base)).toBeCloseTo(0.2, 8);
    expect(row.fill_count).toBe(1);
  });

  it("INV-B1: tras reinicio, un fill ya aplicado antes del reinicio no debe re-aplicarse", async () => {
    const coid = uid("invb1");
    const venueOrderId = `V_${coid}`;
    // Estado pre-reinicio: 0.3 ya aplicados y persistidos.
    await seedPosition(coid, { amountBase: "0.3", costQuote: "30", fillCount: 1, venueOrderId });
    await sqlText(`INSERT INTO order_intents (client_order_id,exchange,pair,side,volume,status,internal_intent_id,engine_owner,policy_version,execution_mode,lot_id,reason,exchange_order_id)
      VALUES ('${coid}','revolutx','BTC/USD','buy','0.5','pending','${coid}',NULL,'LEGACY','live','1','legacy','${venueOrderId}')`);
    // El venue reporta fills individuales incluyendo el YA aplicado pre-reinicio.
    fakeVenue.state.fills = [
      { fillId: `F_${coid}_pre`, orderId: venueOrderId, pair: "BTC/USD", side: "buy", price: 100, amount: 0.3, cost: 30, fee: 0.1, executedAt: new Date() },
      { fillId: `F_${coid}_post`, orderId: venueOrderId, pair: "BTC/USD", side: "buy", price: 100, amount: 0.2, cost: 20, fee: 0.07, executedAt: new Date() },
    ];
    fakeVenue.state.orders = {};
    // Nuevo watcher = reinicio: acumuladores en memoria vacíos.
    await startFillWatcher({
      clientOrderId: coid, exchangeOrderId: venueOrderId, exchange: "revolutx", pair: "BTC/USD",
      expectedAmount: 0.5, pollIntervalMs: 400, timeoutMs: 2500,
    });
    await new Promise(r => setTimeout(r, 1200));
    stopAllFillWatchers();
    const row = await posRow(coid);
    // Correcto: 0.3 (pre) + 0.2 (post) = 0.5. Violación: 0.3+0.3+0.2=0.8.
    expect(parseFloat(row.total_amount_base)).toBeCloseTo(0.5, 8);
    expect(parseFloat(row.total_cost_quote)).toBeCloseTo(50, 6);
    fakeVenue.state.fills = [];
  });

  it("INV-B2: representación acumulativa getOrder tras reinicio aplica solo el delta real", async () => {
    const coid = uid("invb2");
    const venueOrderId = `V_${coid}`;
    // Pre-reinicio: 0.3 aplicados de una orden de 0.5 (estado acumulado venue).
    await seedPosition(coid, { amountBase: "0.3", costQuote: "30", fillCount: 1, venueOrderId });
    await sqlText(`INSERT INTO order_intents (client_order_id,exchange,pair,side,volume,status,internal_intent_id,engine_owner,policy_version,execution_mode,lot_id,reason,exchange_order_id)
      VALUES ('${coid}','revolutx','BTC/USD','buy','0.5','pending','${coid}',NULL,'LEGACY','live','1','legacy','${venueOrderId}')`);
    // getOrder devuelve representación acumulativa TOTAL 0.5 tras reinicio.
    fakeVenue.state.orders = {
      [venueOrderId]: {
        id: venueOrderId, status: "OPEN", filledSize: 0.5, averagePrice: 100,
        side: "buy", symbol: "BTC/USD", cumulative: true, createdAt: new Date(),
      },
    };
    fakeVenue.state.fills = [];
    await startFillWatcher({
      clientOrderId: coid, exchangeOrderId: venueOrderId, exchange: "revolutx", pair: "BTC/USD",
      expectedAmount: 0.5, pollIntervalMs: 400, timeoutMs: 2500,
    });
    await new Promise(r => setTimeout(r, 1200));
    stopAllFillWatchers();
    const row = await posRow(coid);
    // Correcto: delta real respecto a lo persistido = 0.2 → total 0.5.
    // Violación: el watcher nuevo no conoce lo aplicado pre-reinicio → aplica 0.5 → total 0.8.
    expect(parseFloat(row.total_amount_base)).toBeCloseTo(0.5, 8);
    fakeVenue.state.orders = {};
  });

  it("INV-C3: la posición no debe mutar si la persistencia del trade asociado fracasa", async () => {
    const coid = uid("invc3");
    const venueOrderId = `V_${coid}`;
    await seedPosition(coid, { venueOrderId });
    await sqlText(`INSERT INTO order_intents (client_order_id,exchange,pair,side,volume,status,internal_intent_id,engine_owner,policy_version,execution_mode,lot_id,reason,exchange_order_id)
      VALUES ('${coid}','revolutx','BTC/USD','buy','0.5','pending','${coid}',NULL,'LEGACY','live','1','legacy','${venueOrderId}')`);
    // Romper la tabla trades para forzar fallo de inserción.
    await sqlText(`ALTER TABLE trades RENAME TO trades_broken`);
    fakeVenue.state.fills = [
      { fillId: `F_${coid}_1`, orderId: venueOrderId, pair: "BTC/USD", side: "buy", price: 100, amount: 0.3, cost: 30, fee: 0.1, executedAt: new Date() },
    ];
    try {
      await startFillWatcher({
        clientOrderId: coid, exchangeOrderId: venueOrderId, exchange: "revolutx", pair: "BTC/USD",
        expectedAmount: 0.5, pollIntervalMs: 400, timeoutMs: 2500,
      });
      await new Promise(r => setTimeout(r, 1200));
      stopAllFillWatchers();
      const row = await posRow(coid);
      // Correcto: sin persistencia atómica completa no hay mutación parcial.
      // Violación: la posición muta aunque el trade jamás se persistió.
      expect(parseFloat(row.total_amount_base)).toBeCloseTo(0, 8);
    } finally {
      await sqlText(`ALTER TABLE trades_broken RENAME TO trades`);
      fakeVenue.state.fills = [];
      stopAllFillWatchers();
    }
  });
});
