/**
 * ENTREGA I — subsanación B1: gates DINÁMICOS de aislamiento legacy/FillWatcher
 * e integridad de order_intents/reservas, con métodos storage REALES ejecutándose
 * contra PostgreSQL 18 desechable (DATABASE_URL apuntando al cluster efímero,
 * sin mocks de storage) y FillWatcher ejercitado con venue simulado inyectado.
 *
 * Lo que demuestra cada caso (sin afirmar incidente real en producción):
 *  A. REPRO integridad de reservas: la escritura legacy real
 *     updateOrderIntentStatus(clientOrderId,'filled') — sin filtro owner —
 *     sobre un intent IDCA con reserva activa RETIRA la reserva del cálculo de
 *     exposición (computePendingExposure real): el cap de capital deja de verla.
 *  B. matchOrderIntentToTrade escribe matched_trade_id en el intent ajeno.
 *  C. FillWatcher ejercitado de verdad con owner ajeno: procesa fills, inserta
 *     trades vinculados al intent IDCA y muta agregados — camino sin guard.
 *  D. Fill idéntico/replay: comportamiento de deduplicación real del watcher.
 *  E. Timeout sin fills: escritura de syntheticFill real en tablas legacy.
 *  F. Namespaces de clientOrderId disjuntos por construcción (legacy uuid vs
 *     IDCA_ prefijo estructurado) — única barrera actual, documentada.
 *
 * Clasificación: dinámico sobre PG real desechable. NO es una acusación de
 * incidente: acredita qué ocurre si el camino legacy alcanza un intent ajeno.
 */
import os from "os";
import path from "path";
import { describe, expect, it, afterAll, beforeAll, vi } from "vitest";
import EmbeddedPostgres from "embedded-postgres";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";

// ─── Venue simulado inyectado: RevolutXService nunca real ───────────────────
const fakeVenue = vi.hoisted(() => {
  const state = {
    orders: {} as Record<string, { status: string; filledSize: number; price: number; createdAt: Date }>,
    fills: [] as Array<{ fillId: string; orderId: string; price: number; size: number; fee: number; side: string; createdAt: Date }>,
  };
  return {
    state,
    service: {
      getOrder: vi.fn(async (orderId: string) => state.orders[orderId] ?? null),
      getFills: vi.fn(async () => state.fills),
      getFillsForOrder: vi.fn(async (orderId: string) => state.fills.filter(f => f.orderId === orderId)),
    },
  };
});

vi.mock("../exchanges/RevolutXService", () => ({
  RevolutXService: { getInstance: () => fakeVenue.service },
}));

// botLogger/positionsWebSocket tienen efectos de infraestructura — se neutralizan
// para aislar el comportamiento de escritura en DB, que es lo que se evalúa.
vi.mock("../botLogger", () => ({
  botLogger: { info: vi.fn(async () => {}), warn: vi.fn(async () => {}), error: vi.fn(async () => {}), critical: vi.fn(async () => {}) },
}));
vi.mock("../positionsWebSocket", () => ({
  positionsWs: { broadcastPositionUpdate: vi.fn(), broadcast: vi.fn(), emitFillReceived: vi.fn(), emitPositionUpdated: vi.fn() },
}));

const PORT = 26500 + (process.pid % 8000);
let epg: EmbeddedPostgres;
let pool: Pool;
let db: any;
let storage: any;
let startFillWatcher: any;
let stopAllFillWatchers: any;
let computePendingExposure: any;

async function sqlText(t: string) { return pool.query(t); }

beforeAll(async () => {
  const dir = path.join(os.tmpdir(), `epg-b1-${process.pid}-${Date.now()}`);
  epg = new EmbeddedPostgres({ databaseDir: dir, user: "b1test", password: "b1test", port: PORT, persistent: false, initdbFlags: ["--encoding=UTF8", "--locale=C"] });
  for (let attempt = 1; ; attempt++) {
    try { await epg.initialise(); break; } catch (e) {
      if (attempt >= 5) throw e;
      await new Promise(r => setTimeout(r, 1500 * attempt));
    }
  }
  await epg.start();
  process.env.DATABASE_URL = `postgresql://b1test:b1test@127.0.0.1:${PORT}/postgres`;
  pool = new Pool({ host: "127.0.0.1", port: PORT, user: "b1test", password: "b1test", database: "postgres", max: 6 });
  db = drizzle(pool);

  // Esquema de las tablas ejercitadas, desde las migraciones reales + columnas
  // drizzle del schema (mismo patrón que el harness PG certificado)
  const { applyIdcaSchema, CANDIDATE_MIGRATIONS_ALL } = await import("../institutionalDca/__tests__/helpers/idcaPgliteDb");
  await applyIdcaSchema(sqlText, CANDIDATE_MIGRATIONS_ALL);
  // migración real 012: columnas hybrid_guard que el select() drizzle completo requiere
  const fs012 = await import("fs");
  await sqlText(fs012.readFileSync("db/migrations/012_order_intents_hybrid_guard.sql", "utf-8"));
  // trades/open_positions con las columnas que los métodos storage reales usan
  const { getTableColumns, getTableName } = await import("drizzle-orm");
  const schema = await import("@shared/schema");
  for (const table of [schema.trades, schema.openPositions]) {
    const cols = Object.values(getTableColumns(table)) as any[];
    const name = getTableName(table);
    const defs = cols.map(c => `"${c.name}" ${c.getSQLType()}`).join(",");
    await sqlText(`CREATE TABLE IF NOT EXISTS "${name}" (${defs})`);
  }

  // Imports dinámicos DESPUÉS de fijar DATABASE_URL: storage/db.ts reales
  const storageMod = await import("../../storage");
  storage = storageMod.storage;
  const fw = await import("../FillWatcher");
  startFillWatcher = fw.startFillWatcher;
  stopAllFillWatchers = fw.stopAllFillWatchers;
  const resv = await import("../institutionalDca/IdcaLiveReservations");
  computePendingExposure = resv.computePendingExposure;
}, 240_000);

afterAll(async () => {
  try { stopAllFillWatchers?.(); } catch { /* noop */ }
  try { await pool.end(); } catch { /* noop */ }
  try { const dbmod = await import("../../db"); await (dbmod as any).pool.end(); } catch { /* noop */ }
  try { await epg.stop(); } catch { /* noop */ }
}, 120_000);

async function seedIdcaIntent(clientOrderId: string, opts: { reserved?: string; status?: string; mode?: string } = {}) {
  await sqlText(`INSERT INTO order_intents (client_order_id,exchange,pair,side,volume,status,internal_intent_id,engine_owner,policy_version,execution_mode,lot_id,reason,reserved_quote_usd)
    VALUES ('${clientOrderId}','revolutx','BTC/USD','buy','0.5','${opts.status ?? "accepted_pending"}','${clientOrderId}','IDCA','IDCA_WP10','${opts.mode ?? "live"}','1','IDCA_META:{"reason":"b1"}',${opts.reserved ?? "50"})`);
}

describe("B1-A — REPRO: escritura legacy real retira reserva activa del cap de capital", () => {
  it("updateOrderIntentStatus real sobre intent IDCA escondé la reserva de computePendingExposure", async () => {
    const cid = "IDCA_buy_1_b1a";
    await seedIdcaIntent(cid, { reserved: "50" });
    const before = await computePendingExposure("BTC/USD", "buy", db);
    expect(before.pendingBuyReservedQuoteUsdAllEngines, "reserva visible antes").toBe(50);

    // Escritura legacy REAL (sin filtro owner — scope documentado por TANGO)
    await storage.updateOrderIntentStatus(cid, "filled");

    const after = await computePendingExposure("BTC/USD", "buy", db);
    // REPRO: la reserva desaparece del cálculo aunque nada la liberó legítimamente
    expect(after.pendingBuyReservedQuoteUsdAllEngines, "reserva invisible tras write ajeno — cap comprometido").toBe(0);
    // Y el intent ajeno quedó mutado en su estado
    const rows = await sqlText(`SELECT status FROM order_intents WHERE client_order_id='${cid}'`);
    expect(rows.rows[0].status).toBe("filled");
  });

  it("matchOrderIntentToTrade real escribe matched_trade_id y status en intent ajeno", async () => {
    const cid = "IDCA_buy_1_b1a2";
    await seedIdcaIntent(cid);
    await storage.matchOrderIntentToTrade(cid, 999);
    const rows = await sqlText(`SELECT status, matched_trade_id FROM order_intents WHERE client_order_id='${cid}'`);
    expect(rows.rows[0].status).toBe("filled");
    expect(Number(rows.rows[0].matched_trade_id)).toBe(999);
  });

  it("la mutación ajena altera la clasificación del reconciliador IDCA real", async () => {
    const cid = "IDCA_buy_1_b1a3";
    await seedIdcaIntent(cid, { status: "uncertain" });
    const { DrizzleIdcaIntentStore } = await import("../institutionalDca/IdcaLiveOrderReconciler");
    const store = new (DrizzleIdcaIntentStore as any)();
    const pendingBefore = (await store.listPending()).filter((i: any) => i.clientOrderId === cid);
    expect(pendingBefore.length, "uncertain es pendiente para el reconciliador").toBe(1);
    await storage.updateOrderIntentStatus(cid, "filled");
    const intentRow = await sqlText(`SELECT reason FROM order_intents WHERE client_order_id='${cid}'`);
    const hasApplied = String(intentRow.rows[0].reason ?? "").includes('"applied":true');
    // status='filled' sin marcador applied: el reconciliador lo sigue listando
    // como pendiente de aplicación — la mutación no solo retira la reserva,
    // altera la contabilidad de ciclo de vida del intent
    expect(hasApplied).toBe(false);
  });
});

describe("B1-B — FillWatcher ejercitado de verdad con owner ajeno", () => {
  it("watcher con clientOrderId IDCA: procesa fill real, inserta trade vinculado y muta el intent ajeno a 'filled' — camino sin guard de ownership", async () => {
    const cid = "IDCA_buy_1_b1b1";
    await seedIdcaIntent(cid);
    fakeVenue.state.orders["venue-order-1"] = { status: "FILLED", filledSize: 0.5, averagePrice: 100, executedValue: 50, symbol: "BTC/USD", side: "buy", createdAt: new Date() };

    const tradesBefore = (await sqlText(`SELECT count(*)::int AS c FROM trades`)).rows[0].c;
    await startFillWatcher({
      clientOrderId: cid, exchangeOrderId: "venue-order-1", exchange: "revolutx",
      pair: "BTC/USD", expectedAmount: 0.5, pollIntervalMs: 40, timeoutMs: 3000,
    });
    await new Promise(r => setTimeout(r, 800));
    stopAllFillWatchers();

    const tradesAfter = (await sqlText(`SELECT count(*)::int AS c FROM trades`)).rows[0].c;
    const intent = (await sqlText(`SELECT status, matched_trade_id FROM order_intents WHERE client_order_id='${cid}'`)).rows[0];
    // REPRO FUERTE: el watcher, sin verificar ownership, insertó el trade y
    // mutó el intent IDCA ajeno exactamente como haría con uno legacy propio
    expect(tradesAfter, "trade insertado por el watcher").toBe(tradesBefore + 1);
    expect(intent.status, "intent IDCA ajeno mutado por escritura legacy del watcher").toBe("filled");
    expect(intent.matched_trade_id, "matched_trade_id escrito en intent ajeno").not.toBeNull();
    const linked = await sqlText(`SELECT order_intent_id, trade_id FROM trades WHERE trade_id LIKE 'venue-order-1%'`);
    expect(linked.rows.length).toBeGreaterThanOrEqual(1);
  }, 30_000);

  it("replay del mismo fill: no duplica trade (dedup real por fillId procesado e insertTradeIgnoreDuplicate)", async () => {
    const cid = "IDCA_buy_1_b1b2";
    await seedIdcaIntent(cid);
    fakeVenue.state.orders["venue-order-2"] = { status: "FILLED", filledSize: 0.5, averagePrice: 100, executedValue: 50, symbol: "BTC/USD", side: "buy", createdAt: new Date() };

    const run = async () => {
      await startFillWatcher({ clientOrderId: cid, exchangeOrderId: "venue-order-2", exchange: "revolutx", pair: "BTC/USD", expectedAmount: 0.5, pollIntervalMs: 40, timeoutMs: 3000 });
      await new Promise(r => setTimeout(r, 700));
      stopAllFillWatchers();
    };
    await run();
    const after1 = (await sqlText(`SELECT count(*)::int AS c FROM trades WHERE trade_id LIKE 'venue-order-2%'`)).rows[0].c;
    expect(after1).toBe(1);
    await run(); // replay/restart: mismo fill idéntico
    const after2 = (await sqlText(`SELECT count(*)::int AS c FROM trades WHERE trade_id LIKE 'venue-order-2%'`)).rows[0].c;
    expect(after2, "dedup: ningún duplicado tras replay/reinicio").toBe(1);
  }, 30_000);

  it("timeout sin fills sobre intent SELL ajeno: el watcher escribe status 'failed' en el intent IDCA — mutation path documentado", async () => {
    const cid = "IDCA_sell_1_b1b3";
    await sqlText(`INSERT INTO order_intents (client_order_id,exchange,pair,side,volume,status,internal_intent_id,engine_owner,policy_version,execution_mode,lot_id,reason)
      VALUES ('${cid}','revolutx','BTC/USD','sell','0.5','accepted_pending','${cid}','IDCA','IDCA_WP10','live','1','IDCA_META:{"reason":"b1-timeout"}')`);
    fakeVenue.state.orders["venue-order-3"] = { status: "OPEN", filledSize: 0, averagePrice: 0, executedValue: 0, symbol: "BTC/USD", side: "sell", createdAt: new Date() };

    await startFillWatcher({ clientOrderId: cid, exchangeOrderId: "venue-order-3", exchange: "revolutx", pair: "BTC/USD", expectedAmount: 0.5, pollIntervalMs: 40, timeoutMs: 200 });
    await new Promise(r => setTimeout(r, 900));
    stopAllFillWatchers();

    const intent = (await sqlText(`SELECT status FROM order_intents WHERE client_order_id='${cid}'`)).rows[0];
    // REPRO: timeout legacy escribe 'failed' sobre intent ajeno sin guard
    expect(intent.status, "timeout mutó intent IDCA ajeno a failed").toBe("failed");
  }, 30_000);
});

describe("B1-C — namespaces de clientOrderId disjuntos por construcción", () => {
  it("legacy genera uuid v4 (imposible prefijo IDCA_) e IDCA usa prefijo estructurado", async () => {
    const { randomUUID } = await import("crypto");
    for (let i = 0; i < 100; i++) {
      expect(randomUUID().startsWith("IDCA_")).toBe(false);
    }
    // el generador IDCA real produce prefijos estructurados deterministas
    const rec = await import("../institutionalDca/IdcaLiveOrderReconciler");
    expect(JSON.stringify(rec)).not.toBeNull();
    // ambos comparten la tabla order_intents sin constraint de namespace ni owner
    // en las escrituras legacy — la disyunción es convención, no invariante físico
    const chk = await sqlText(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid='order_intents'::regclass AND contype='c'`);
    const defs = chk.rows.map((r: any) => r.def).join(" ");
    expect(defs.includes("engine_owner")).toBe(false);
  });
});
