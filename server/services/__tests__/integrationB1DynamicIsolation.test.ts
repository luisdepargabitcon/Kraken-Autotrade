/**
 * ENTREGA I — subsanación B1 IMPLEMENTADA: guards de ownership legacy.
 * Verificación dinámica contra PostgreSQL 18 desechable con storage REAL
 * (sin mocks de storage) y FillWatcher ejercitado de verdad con venue
 * simulado inyectado (solo RevolutXService.getInstance + infraestructura
 * botLogger/WebSocket — ninguna lógica de escritura).
 *
 * Contrato de propiedad verificado en migraciones/código:
 *  - order_intents: legacy legítimo = engine_owner NULL (087: "Legacy rows
 *    remain NULL — filtered by positive provenance") o 'LEGACY_NORMAL'.
 *  - trades/open_positions: engine_owner con backfill 086 'LEGACY_NORMAL'.
 *  - 'IDCA' y 'SPOT_CANONICAL' son propietarios positivos ajenos.
 *  - GRID no usa order_intents — escenario no aplicable, justificado con evidencia.
 *  - Intents legacy se crean best-effort: intent inexistente es contrato
 *    legítimo (tradingEngine: "order attribution is best-effort").
 *
 * Las aserciones de los repros originales quedan INVERTIDAS: la mutación
 * indebida ya no ocurre. Las pruebas válidas de dedup/namespaces se conservan.
 */
import os from "os";
import path from "path";
import { describe, expect, it, afterAll, beforeAll, vi } from "vitest";
import EmbeddedPostgres from "embedded-postgres";
import { Client, Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";

const fakeVenue = vi.hoisted(() => {
  const state = {
    orders: {} as Record<string, any>,
  };
  return {
    state,
    service: {
      getOrder: vi.fn(async (orderId: string) => state.orders[orderId] ?? null),
      getFills: vi.fn(async () => []),
      getFillsForOrder: vi.fn(async () => []),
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

const PORT = 26500 + (process.pid % 8000);
let epg: EmbeddedPostgres;
let pool: Pool;
let db: any;
let storage: any;
let startFillWatcher: any;
let stopAllFillWatchers: any;
let computePendingExposure: any;

async function sqlText(t: string, params?: any[]) { return pool.query(t, params); }

beforeAll(async () => {
  const dir = path.join(os.tmpdir(), `epg-b1g-${process.pid}-${Date.now()}`);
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

  const { applyIdcaSchema, CANDIDATE_MIGRATIONS_ALL } = await import("../institutionalDca/__tests__/helpers/idcaPgliteDb");
  await applyIdcaSchema(sqlText, CANDIDATE_MIGRATIONS_ALL);
  const fs012 = await import("fs");
  await sqlText(fs012.readFileSync("db/migrations/012_order_intents_hybrid_guard.sql", "utf-8"));
  // B1-CIERRE: la migración candidata 103 forma parte del esquema real bajo prueba —
  // el harness la aplica físicamente igual que el resto de la cadena.
  await sqlText(fs012.readFileSync("db/candidate-migrations/103_legacy_fill_ledger.sql", "utf-8"));

  const { getTableColumns, getTableName } = await import("drizzle-orm");
  const schema = await import("@shared/schema");
  for (const table of [schema.trades, schema.openPositions, schema.tradeFills, schema.lotMatches]) {
    const cols = Object.values(getTableColumns(table)) as any[];
    const name = getTableName(table);
    const defs = cols.map(c => `"${c.name}" ${c.getSQLType()}`).join(",");
    await sqlText(`CREATE TABLE IF NOT EXISTS "${name}" (${defs})`);
  }
  // Fidelidad física migración 005: dedup real de trades — el ON CONFLICT del camino
  // atómico exige la constraint como en producción.
  await sqlText(`CREATE UNIQUE INDEX IF NOT EXISTS trades_exchange_pair_trade_id_uq ON trades (exchange, pair, trade_id)`).catch(() => {});
  // Fidelidad física real (migración 005): dedup por constraint, no por memoria
  await sqlText(`ALTER TABLE trades ADD CONSTRAINT trades_exchange_pair_trade_id_key UNIQUE (exchange, pair, trade_id)`).catch((e: any) => {
    if (!String(e?.message).includes('already exists')) throw e;
  });

  const storageMod = await import("../../storage");
  storage = storageMod.storage;
  const fw = await import("../FillWatcher");
  startFillWatcher = fw.startFillWatcher;
  stopAllFillWatchers = fw.stopAllFillWatchers;
  const resv = await import("../institutionalDca/IdcaLiveReservations");
  computePendingExposure = resv.computePendingExposure;
  await sqlText(`ALTER TABLE trades ALTER COLUMN execution_mode SET DEFAULT 'REAL'`);
  await sqlText(`ALTER TABLE open_positions ALTER COLUMN execution_mode SET DEFAULT 'REAL'`);
  await sqlText(`CREATE UNIQUE INDEX IF NOT EXISTS trades_kraken_order_id_b1_uq ON trades (kraken_order_id)`);
  await sqlText(`CREATE UNIQUE INDEX IF NOT EXISTS trade_fills_txid_b1_uq ON trade_fills (txid)`);
  await sqlText(`CREATE UNIQUE INDEX IF NOT EXISTS lot_matches_sell_lot_b1_uq ON lot_matches (sell_fill_txid,lot_id)`);
}, 240_000);

afterAll(async () => {
  const failures:unknown[]=[];
  try {await(await import('../FillWatcher')).drainFillWatchers();}catch(e){failures.push(e); /* collect */}
  try {await pool.end();}catch(e){failures.push(e); /* collect */}
  try {await(await import('../../db')).pool.end();}catch(e){failures.push(e); /* collect */}
  try {
    const target=new URL(process.env.DATABASE_URL!);
    if(target.hostname!=='127.0.0.1'||Number(target.port)!==PORT)throw new Error('DISPOSABLE_TEARDOWN_TARGET_CHANGED');
    const observer=new Client({connectionString:process.env.DATABASE_URL,connectionTimeoutMillis:5000});
    await observer.connect();
    try {
      const until=Date.now()+5000;let remaining=-1;
      do {
        remaining=Number((await observer.query(`SELECT COUNT(*) AS n FROM pg_stat_activity WHERE datname=current_database() AND usename=current_user AND pid<>pg_backend_pid() AND backend_type='client backend'`)).rows[0].n);
        if(remaining===0)break;
        await new Promise(r=>setTimeout(r,10));
      }while(Date.now()<until);
      console.log('B1_DB_QUIESCENT',{port:PORT,remaining});expect(remaining).toBe(0);
    }finally{await observer.end();}
  }catch(e){failures.push(e);}
  try {await epg.stop();}catch(e){failures.push(e); /* collect */}
  if(failures.length)throw new AggregateError(failures,'B1 teardown failed');
}, 120_000);

let seq = 0;
function cid(prefix: string) { return `${prefix}_${++seq}_${Date.now() % 100000}`; }

async function seedIntent(clientOrderId: string, owner: string | null, opts: { reserved?: string; status?: string; side?: string } = {}) {
  const ownerSql = owner === null ? "NULL" : `'${owner}'`;
  await sqlText(`INSERT INTO order_intents (client_order_id,exchange,pair,side,volume,status,internal_intent_id,engine_owner,policy_version,execution_mode,lot_id,reason,reserved_quote_usd)
    VALUES ('${clientOrderId}','revolutx','BTC/USD','${opts.side ?? "buy"}','0.5','${opts.status ?? "accepted_pending"}','${clientOrderId}',${ownerSql},'${owner===null || owner==="LEGACY_NORMAL" ? "LEGACY" : "IDCA_WP10"}','live','1','${owner===null || owner==="LEGACY_NORMAL" ? "legacy" : ("IDCA_META:"+JSON.stringify({reason:"b1"}))}',${opts.reserved ?? "NULL"})`);
}

describe("GUARD A — escrituras legacy bloqueadas sobre intents ajenos", () => {
  it("updateOrderIntentStatus sobre intent IDCA: BLOQUEADO y la reserva de 50 USD permanece contabilizada", async () => {
    const id = cid("IDCA_buy");
    await seedIntent(id, "IDCA", { reserved: "50" });
    const before = await computePendingExposure("BTC/USD", "buy", db);
    expect(before.pendingBuyReservedQuoteUsdAllEngines, "reserva visible antes").toBe(50);

    const res = await storage.updateOrderIntentStatus(id, "filled");

    // ASERCIÓN INVERTIDA: el guard bloquea — sin éxito falso, evento tipado
    expect(res.applied, "la escritura legacy no se aplicó").toBe(false);
    expect(res.reason).toBe("OWNER_GUARD_SKIP");
    expect(res.owner).toBe("IDCA");
    const row = (await sqlText(`SELECT status FROM order_intents WHERE client_order_id='${id}'`)).rows[0];
    expect(row.status, "estado ajeno intacto").toBe("accepted_pending");
    // Demostración específica exigida: la reserva de 50 USD permanece contabilizada
    const after = await computePendingExposure("BTC/USD", "buy", db);
    expect(after.pendingBuyReservedQuoteUsdAllEngines, "la reserva de 50 USD permanece en el cap").toBe(50);
  });

  it("updateOrderIntentStatus sobre intent SPOT_CANONICAL: BLOQUEADO", async () => {
    const id = cid("SPOT_entry");
    await seedIntent(id, "SPOT_CANONICAL");
    const res = await storage.updateOrderIntentStatus(id, "filled");
    expect(res.applied).toBe(false);
    expect(res.reason).toBe("OWNER_GUARD_SKIP");
    const row = (await sqlText(`SELECT status FROM order_intents WHERE client_order_id='${id}'`)).rows[0];
    expect(row.status).toBe("accepted_pending");
  });

  it("updateOrderIntentStatus sobre propietario DESCONOCIDO: BLOQUEADO", async () => {
    const id = cid("UNKNOWN_x");
    await seedIntent(id, "SOME_FUTURE_ENGINE");
    const res = await storage.updateOrderIntentStatus(id, "failed");
    expect(res.applied).toBe(false);
    expect(res.reason).toBe("OWNER_GUARD_SKIP");
  });

  it("matchOrderIntentToTrade sobre intent IDCA: BLOQUEADO — sin matched_trade_id ni cambio de status", async () => {
    const id = cid("IDCA_buy");
    await seedIntent(id, "IDCA");
    const res = await storage.matchOrderIntentToTrade(id, 999);
    expect(res.applied).toBe(false);
    expect(res.reason).toBe("OWNER_GUARD_SKIP");
    const row = (await sqlText(`SELECT status, matched_trade_id FROM order_intents WHERE client_order_id='${id}'`)).rows[0];
    expect(row.status).toBe("accepted_pending");
    expect(row.matched_trade_id, "matched_trade_id no escrito").toBeNull();
  });

  it("markTradeAsExecutedByBot vinculando trade a intent ajeno: BLOQUEADO — sin linkage", async () => {
    const id = cid("IDCA_buy");
    await seedIntent(id, "IDCA");
    const intentId = (await sqlText(`SELECT id FROM order_intents WHERE client_order_id='${id}'`)).rows[0].id;
    const tr = await sqlText(`INSERT INTO trades (trade_id,exchange,pair,type,price,amount,executed_at,origin,executed_by_bot,status,engine_owner)
      VALUES ('t-alien-link','revolutx','BTC/USD','buy','100','0.5',NOW(),'engine',false,'filled','LEGACY_NORMAL') RETURNING id`);
    const res = await storage.markTradeAsExecutedByBot(tr.rows[0].id, intentId);
    expect(res.applied).toBe(false);
    expect(res.reason).toBe("OWNER_GUARD_SKIP");
    const trade = (await sqlText(`SELECT order_intent_id, executed_by_bot FROM trades WHERE id=${tr.rows[0].id}`)).rows[0];
    expect(trade.order_intent_id, "trade no vinculado al intent ajeno").toBeNull();
  });

  it("la clasificación del reconciliador IDCA real se conserva tras el intento de mutación", async () => {
    const id = cid("IDCA_buy");
    await seedIntent(id, "IDCA", { status: "uncertain" });
    const { DrizzleIdcaIntentStore } = await import("../institutionalDca/IdcaLiveOrderReconciler");
    const store = new (DrizzleIdcaIntentStore as any)();
    await storage.updateOrderIntentStatus(id, "filled");
    const row = (await sqlText(`SELECT status FROM order_intents WHERE client_order_id='${id}'`)).rows[0];
    expect(row.status, "uncertain intacto — reconciliador sigue clasificando correctamente").toBe("uncertain");
    const stillPending = (await store.listPending()).filter((i: any) => i.clientOrderId === id);
    expect(stillPending.length, "sigue pendiente para el reconciliador").toBe(1);
  });

  it("comportamiento legacy legítimo conservado: intent NULL se actualiza con normalidad", async () => {
    const id = cid("legacy_uuid");
    await seedIntent(id, null);
    const res = await storage.updateOrderIntentStatus(id, "filled", `venue-${id}`);
    expect(res.applied, "escritura legacy legítima aplicada").toBe(true);
    // R3: la vinculación exige trade real existente y de propiedad legacy — el fixture lo crea
    const tr = await sqlText(`INSERT INTO trades (trade_id, exchange, pair, type, price, amount, executed_at, origin, executed_by_bot, status)
      VALUES ('tx-legit-${id}', 'revolutx', 'BTC/USD', 'buy', '100', '0.5', now(), 'engine', true, 'filled') RETURNING id`);
    const realTradeId = tr.rows[0].id;
    await sqlText(`UPDATE trades SET kraken_order_id=$1 WHERE id=$2`,[`venue-${id}`,realTradeId]);
    const res2 = await storage.matchOrderIntentToTrade(id, realTradeId);
    expect(res2.applied, "vínculo bilateral con trade real legacy aplicado").toBe(true);
    const row = (await sqlText(`SELECT status, matched_trade_id FROM order_intents WHERE client_order_id='${id}'`)).rows[0];
    expect(row.status).toBe("filled");
    expect(Number(row.matched_trade_id)).toBe(Number(realTradeId));
  });

  it("comportamiento legacy legítimo conservado: intent LEGACY_NORMAL se actualiza con normalidad", async () => {
    const id = cid("legacy_uuid");
    await seedIntent(id, "LEGACY_NORMAL");
    const res = await storage.updateOrderIntentStatus(id, "failed");
    expect(res.applied).toBe(true);
    const row = (await sqlText(`SELECT status FROM order_intents WHERE client_order_id='${id}'`)).rows[0];
    expect(row.status).toBe("failed");
  });

  it("intent inexistente: no-op sin error (contrato legacy best-effort acreditado)", async () => {
    const res = await storage.updateOrderIntentStatus("uuid-inexistente-000", "filled");
    expect(res.applied).toBe(false);
    expect(res.reason, "sin evento de guard — no hay intent ajeno").toBeUndefined();
  });

  it("GRID no usa order_intents: escenario no aplicable al contrato real (evidencia)", async () => {
    const fs = await import("fs");
    const gridFiles: string[] = [];
    const walk = (d: string) => {
      if (!fs.existsSync(d)) return;
      for (const f of fs.readdirSync(d)) {
        const p2 = `${d}/${f}`;
        if (fs.statSync(p2).isDirectory()) walk(p2);
        else if (f.endsWith(".ts") && !f.includes("__tests__")) gridFiles.push(p2);
      }
    };
    walk("server/services/grid");
    const hits = gridFiles.filter(f => /order_intents|orderIntents/.test(fs.readFileSync(f, "utf-8")));
    expect(hits, "ningún writer GRID toca order_intents — escenario no aplicable").toEqual([]);
  });
});

describe("GUARD B — FillWatcher fail-closed con owner ajeno", () => {
  it("watcher despachado con intent IDCA: BLOQUEADO antes de polling — cero trades, cero mutaciones, onError tipado", async () => {
    const id = cid("IDCA_buy");
    await seedIntent(id, "IDCA");
    fakeVenue.state.orders["vo-fw-1"] = { status: "FILLED", filledSize: 0.5, averagePrice: 100, executedValue: 50, symbol: "BTC/USD", side: "buy", createdAt: new Date() };

    const tradesBefore = (await sqlText(`SELECT count(*)::int AS c FROM trades`)).rows[0].c;
    let err: Error | undefined;
    let fillCb = 0;
    await startFillWatcher({
      clientOrderId: id, exchangeOrderId: "vo-fw-1", exchange: "revolutx",
      pair: "BTC/USD", expectedAmount: 0.5, pollIntervalMs: 40, timeoutMs: 3000,
      onError: (e: Error) => { err = e; },
      onFillReceived: () => { fillCb++; },
    });
    await new Promise(r => setTimeout(r, 500));
    stopAllFillWatchers();

    expect(err, "onError tipado invocado").toBeDefined();
    expect(String(err?.message)).toContain("OWNER_GUARD");
    const tradesAfter = (await sqlText(`SELECT count(*)::int AS c FROM trades`)).rows[0].c;
    expect(tradesAfter, "cero trades insertados").toBe(tradesBefore);
    const intent = (await sqlText(`SELECT status, matched_trade_id FROM order_intents WHERE client_order_id='${id}'`)).rows[0];
    expect(intent.status, "estado ajeno intacto").toBe("accepted_pending");
    expect(intent.matched_trade_id, "sin matched_trade_id").toBeNull();
    expect(fillCb, "sin callbacks indirectos de fill").toBe(0);
    const pos = (await sqlText(`SELECT count(*)::int AS c FROM open_positions`)).rows[0].c;
    expect(pos, "cero posiciones creadas").toBe(0);
  }, 30_000);

  it("timeout sobre intent ajeno: el guard pre-polling bloquea antes de cualquier escritura de timeout", async () => {
    const id = cid("IDCA_sell");
    await seedIntent(id, "IDCA", { side: "sell" });
    fakeVenue.state.orders["vo-fw-2"] = { status: "OPEN", filledSize: 0, averagePrice: 0, executedValue: 0, symbol: "BTC/USD", side: "sell", createdAt: new Date() };
    let err: Error | undefined;
    await startFillWatcher({
      clientOrderId: id, exchangeOrderId: "vo-fw-2", exchange: "revolutx",
      pair: "BTC/USD", expectedAmount: 0.5, pollIntervalMs: 40, timeoutMs: 150,
      onError: (e: Error) => { err = e; },
    });
    await new Promise(r => setTimeout(r, 700));
    stopAllFillWatchers();
    expect(err).toBeDefined();
    const intent = (await sqlText(`SELECT status FROM order_intents WHERE client_order_id='${id}'`)).rows[0];
    expect(intent.status, "sin escritura de timeout failed").toBe("accepted_pending");
  }, 30_000);

  it("fill tardío (syntheticFill de verificación de timeout) sobre intent ajeno: bloqueado en origen", async () => {
    const id = cid("IDCA_buy");
    await seedIntent(id, "IDCA");
    fakeVenue.state.orders["vo-fw-3"] = { status: "FILLED", filledSize: 0.5, averagePrice: 100, executedValue: 50, symbol: "BTC/USD", side: "buy", createdAt: new Date() };
    const tradesBefore = (await sqlText(`SELECT count(*)::int AS c FROM trades`)).rows[0].c;
    await startFillWatcher({
      clientOrderId: id, exchangeOrderId: "vo-fw-3", exchange: "revolutx",
      pair: "BTC/USD", expectedAmount: 0.5, pollIntervalMs: 40, timeoutMs: 150,
    });
    await new Promise(r => setTimeout(r, 600));
    stopAllFillWatchers();
    const tradesAfter = (await sqlText(`SELECT count(*)::int AS c FROM trades`)).rows[0].c;
    expect(tradesAfter, "ni siquiera el camino late-fill escribe").toBe(tradesBefore);
  }, 30_000);

  it("dos watchers concurrentes sobre el mismo intent ajeno: ambos bloqueados, cero escrituras", async () => {
    const id = cid("IDCA_buy");
    await seedIntent(id, "IDCA");
    fakeVenue.state.orders["vo-fw-4"] = { status: "FILLED", filledSize: 0.5, averagePrice: 100, executedValue: 50, symbol: "BTC/USD", side: "buy", createdAt: new Date() };
    const tradesBefore = (await sqlText(`SELECT count(*)::int AS c FROM trades`)).rows[0].c;
    const errors: Error[] = [];
    const mk = () => ({ clientOrderId: id, exchangeOrderId: "vo-fw-4", exchange: "revolutx", pair: "BTC/USD", expectedAmount: 0.5, pollIntervalMs: 40, timeoutMs: 2000, onError: (e: Error) => errors.push(e) });
    await Promise.all([startFillWatcher(mk()), startFillWatcher(mk())]);
    await new Promise(r => setTimeout(r, 500));
    stopAllFillWatchers();
    expect(errors.length, "ambos rechazados con onError").toBe(2);
    const tradesAfter = (await sqlText(`SELECT count(*)::int AS c FROM trades`)).rows[0].c;
    expect(tradesAfter).toBe(tradesBefore);
  }, 30_000);

  it("watcher con intent legacy legítimo (NULL): procesa el fill con normalidad — comportamiento conservado", async () => {
    const id = cid("legacy_uuid");
    await seedIntent(id, null);
    await storage.updateOrderIntentStatus(id,"accepted","vo-fw-5");
    fakeVenue.state.orders["vo-fw-5"] = { id: "vo-fw-5", status: "FILLED", filledSize: 0.5, averagePrice: 100, executedValue: 50, symbol: "BTC/USD", side: "buy", createdAt: new Date() };
    const tradesBefore = (await sqlText(`SELECT count(*)::int AS c FROM trades`)).rows[0].c;
    await startFillWatcher({
      clientOrderId: id, exchangeOrderId: "vo-fw-5", exchange: "revolutx",
      pair: "BTC/USD", expectedAmount: 0.5, pollIntervalMs: 40, timeoutMs: 3000,
    });
    await new Promise(r => setTimeout(r, 800));
    stopAllFillWatchers();
    const tradesAfter = (await sqlText(`SELECT count(*)::int AS c FROM trades`)).rows[0].c;
    expect(tradesAfter, "legacy legítimo inserta su trade").toBe(tradesBefore + 1);
    const intent = (await sqlText(`SELECT status FROM order_intents WHERE client_order_id='${id}'`)).rows[0];
    expect(intent.status, "legacy legítimo muta normalmente").toBe("filled");
  }, 30_000);

  it("watcher sin intent con posición legacy NULL (evidencia positiva — contrato best-effort): no bloqueado", async () => {
    const id = cid("legacy_uuid_nointent");
    // R2: la excepción de intent inexistente exige evidencia positiva de propiedad
    // legacy de la posición — el fixture siembra esa posición (engine_owner NULL)
    await sqlText(`INSERT INTO open_positions (lot_id,exchange,pair,entry_price,amount,highest_price,client_order_id,venue_order_id,status,expected_amount,engine_owner,origin)
      VALUES ('lot-${id}','revolutx','BTC/USD','100','0','100','${id}',NULL,'PENDING_FILL','0.5',NULL,'legacy')`);
    fakeVenue.state.orders["vo-fw-6"] = { status: "FILLED", filledSize: 0.5, averagePrice: 100, executedValue: 50, symbol: "BTC/USD", side: "buy", createdAt: new Date() };
    let err: Error | undefined;
    await startFillWatcher({
      clientOrderId: id, exchangeOrderId: "vo-fw-6", exchange: "revolutx",
      pair: "BTC/USD", expectedAmount: 0.5, pollIntervalMs: 40, timeoutMs: 1500,
      onError: (e: Error) => { err = e; },
    });
    await new Promise(r => setTimeout(r, 500));
    stopAllFillWatchers();
    // contrato acreditado: la creación de intents es best-effort en tradingEngine,
    // el watcher opera sobre posiciones legacy aunque no exista intent
    expect(err && String(err.message).includes("OWNER_GUARD"), "no bloqueado por guard de ownership").toBeFalsy();
  }, 30_000);

  it("watcher sin intent y SIN posición alguna (sin evidencia positiva): BLOQUEADO — corrección R2", async () => {
    const id = cid("legacy_uuid_nointent_nopos");
    fakeVenue.state.orders["vo-fw-6b"] = { status: "FILLED", filledSize: 0.5, averagePrice: 100, executedValue: 50, symbol: "BTC/USD", side: "buy", createdAt: new Date() };
    let err: Error | undefined;
    await startFillWatcher({
      clientOrderId: id, exchangeOrderId: "vo-fw-6b", exchange: "revolutx",
      pair: "BTC/USD", expectedAmount: 0.5, pollIntervalMs: 40, timeoutMs: 1500,
      onError: (e: Error) => { err = e; },
    });
    await new Promise(r => setTimeout(r, 300));
    stopAllFillWatchers();
    expect(err, "onError invocado — sin evidencia positiva no hay excepción").toBeDefined();
    expect(String(err?.message)).toContain("OWNER_GUARD");
  }, 30_000);

  it("fallo de lectura de propietario: BLOQUEADO fail-closed (no confundido con inexistencia)", async () => {
    const storageMod = await import("../../storage");
    const original = storageMod.storage.getOrderIntentByClientOrderId;
    storageMod.storage.getOrderIntentByClientOrderId = async () => { throw new Error("simulated read failure"); };
    try {
      let err: Error | undefined;
      await startFillWatcher({
        clientOrderId: "cualquiera", exchangeOrderId: "vo-fw-x", exchange: "revolutx",
        pair: "BTC/USD", expectedAmount: 0.5, pollIntervalMs: 40, timeoutMs: 1000,
        onError: (e: Error) => { err = e; },
      });
      expect(err, "onError invocado").toBeDefined();
      expect(String(err?.message)).toContain("RESOLUTION_ERROR");
    } finally {
      storageMod.storage.getOrderIntentByClientOrderId = original;
    }
  }, 30_000);
});

describe("Conservadas sin inversión — dedup y namespaces", () => {
  it("replay del mismo fill sobre intent legacy: no duplica trade", async () => {
    const id = cid("legacy_uuid");
    await seedIntent(id, null);
    await storage.updateOrderIntentStatus(id,"accepted","vo-fw-7");
    fakeVenue.state.orders["vo-fw-7"] = { id: "vo-fw-7", status: "FILLED", filledSize: 0.5, averagePrice: 100, executedValue: 50, symbol: "BTC/USD", side: "buy", createdAt: new Date() };
    const run = async () => {
      await startFillWatcher({ clientOrderId: id, exchangeOrderId: "vo-fw-7", exchange: "revolutx", pair: "BTC/USD", expectedAmount: 0.5, pollIntervalMs: 40, timeoutMs: 3000 });
      await new Promise(r => setTimeout(r, 700));
      stopAllFillWatchers();
    };
    await run();
    const after1 = (await sqlText(`SELECT count(*)::int AS c FROM trades WHERE trade_id LIKE 'vo-fw-7%'`)).rows[0].c;
    expect(after1).toBe(1);
    await run();
    const after2 = (await sqlText(`SELECT count(*)::int AS c FROM trades WHERE trade_id LIKE 'vo-fw-7%'`)).rows[0].c;
    expect(after2, "dedup preservado").toBe(1);
  }, 30_000);

  it("namespaces disjuntos por construcción — el invariante físico ahora es el guard", async () => {
    const { randomUUID } = await import("crypto");
    for (let i = 0; i < 100; i++) {
      expect(randomUUID().startsWith("IDCA_")).toBe(false);
    }
    // a diferencia del estado anterior, ya no dependemos de la convención:
    // los guards A/B son la barrera física efectiva a nivel SQL y despacho
  });
});
