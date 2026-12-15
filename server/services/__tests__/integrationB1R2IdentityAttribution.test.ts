/**
 * B1-R2 — reproducción dinámica RED de los hallazgos R1/R2/R3 y validación R4.
 * PostgreSQL 18 desechable, storage REAL sin mocks de lógica, FillWatcher real
 * con venue simulado inyectado (solo RevolutXService.getInstance + botLogger/WS).
 *
 * Metodología: cada caso documenta el comportamiento REAL del código. Los casos
 * de reproducción se escriben primero en RED (fallan sobre el código inseguro)
 * y quedan en GREEN tras la corrección — la evidencia RED se conserva en los
 * logs de la primera ejecución. Snapshots completos de filas antes/después,
 * no solo ausencia de error ni counts generales.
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
    fills: [] as any[],
  };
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

const PORT = 25600 + (process.pid % 8000);
let epg: EmbeddedPostgres;
let pool: Pool;
let db: any;
let storage: any;
let startFillWatcher: any;
let stopAllFillWatchers: any;

async function sqlText(t: string, params?: any[]) { return pool.query(t, params); }

beforeAll(async () => {
  const dir = path.join(os.tmpdir(), `epg-b1r2-${process.pid}-${Date.now()}`);
  epg = new EmbeddedPostgres({ databaseDir: dir, user: "b1r2", password: "b1r2", port: PORT, persistent: false, initdbFlags: ["--encoding=UTF8", "--locale=C"] });
  for (let attempt = 1; ; attempt++) {
    try { await epg.initialise(); break; } catch (e) {
      if (attempt >= 5) throw e;
      await new Promise(r => setTimeout(r, 1500 * attempt));
    }
  }
  await epg.start();
  process.env.DATABASE_URL = `postgresql://b1r2:b1r2@127.0.0.1:${PORT}/postgres`;
  pool = new Pool({ host: "127.0.0.1", port: PORT, user: "b1r2", password: "b1r2", database: "postgres", max: 6 });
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

  const storageMod = await import("../../storage");
  storage = storageMod.storage;
  const fw = await import("../FillWatcher");
  startFillWatcher = fw.startFillWatcher;
  stopAllFillWatchers = fw.stopAllFillWatchers;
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
function uid(p: string) { return `${p}_${++seq}_${Date.now() % 100000}`; }

async function seedIntent(clientOrderId: string, owner: string | null, opts: { status?: string; side?: string; exchangeOrderId?: string } = {}) {
  const ownerSql = owner === null ? "NULL" : `'${owner}'`;
  const exoSql = opts.exchangeOrderId ? `'${opts.exchangeOrderId}'` : "NULL";
  await sqlText(`INSERT INTO order_intents (client_order_id,exchange,pair,side,volume,status,internal_intent_id,engine_owner,policy_version,execution_mode,lot_id,reason,exchange_order_id)
    VALUES ('${clientOrderId}','revolutx','BTC/USD','${opts.side ?? "buy"}','0.5','${opts.status ?? "pending"}','${clientOrderId}',${ownerSql},'LEGACY','live','1','legacy',${exoSql})`);
}

async function seedPosition(clientOrderId: string, owner: string | null, opts: { status?: string; venueOrderId?: string; amount?: string } = {}) {
  const ownerSql = owner === null ? "NULL" : `'${owner}'`;
  const venueSql = opts.venueOrderId ? `'${opts.venueOrderId}'` : "NULL";
  await sqlText(`INSERT INTO open_positions (lot_id,exchange,pair,entry_price,amount,highest_price,client_order_id,venue_order_id,status,expected_amount,engine_owner,origin)
    VALUES ('lot-${clientOrderId}','revolutx','BTC/USD','100','0','100','${clientOrderId}',${venueSql},'${opts.status ?? "PENDING_FILL"}','${opts.amount ?? "0.5"}',${ownerSql},'legacy')`);
}

async function snapshot(clientOrderId: string) {
  return {
    intent: (await sqlText(`SELECT * FROM order_intents WHERE client_order_id=$1`, [clientOrderId])).rows[0] ?? null,
    position: (await sqlText(`SELECT * FROM open_positions WHERE client_order_id=$1`, [clientOrderId])).rows[0] ?? null,
    trades: (await sqlText(`SELECT * FROM trades ORDER BY id`)).rows,
  };
}

function seedVenueOrderOpen(orderId: string) {
  fakeVenue.state.orders[orderId] = { status: "OPEN", filledSize: 0, averagePrice: 0, executedValue: 0, symbol: "BTC/USD", side: "buy", createdAt: new Date() };
}

describe("R1 RED — identidad del fill: fallback sin prueba de orden", () => {
  it("R1.1 fallback devuelve fill con order_id DISTINTO (fill IDCA del mismo par/lado): el watcher legacy NO debe consumirlo", async () => {
    const id = uid("legacy_r1");
    await seedIntent(id, null, { exchangeOrderId: "ord-propia-1" });
    await seedPosition(id, null, { venueOrderId: "ord-propia-1" });
    seedVenueOrderOpen("ord-propia-1");
    // fill ajeno: orden distinta, mismo par/lado, reciente — simula fill IDCA/SPOT
    fakeVenue.state.fills = [{
      fill_id: "fill-ajeno-idca-1", order_id: "ord-IDCA-ajena", symbol: "BTC/USD",
      side: "buy", price: "100", quantity: "0.5", fee: 0.1, created_at: new Date().toISOString(),
    }];
    const before = await snapshot(id);
    await startFillWatcher({ clientOrderId: id, exchangeOrderId: "ord-propia-1", exchange: "revolutx", pair: "BTC/USD", expectedAmount: 0.5, pollIntervalMs: 40, timeoutMs: 1500 });
    await new Promise(r => setTimeout(r, 700));
    stopAllFillWatchers();
    const after = await snapshot(id);
    const nuevosTrades = after.trades.filter((t: any) => t.trade_id === "fill-ajeno-idca-1");
    expect(nuevosTrades.length, "cero trades del fill ajeno").toBe(0);
    expect(after.position?.amount, "posición sin mutación por fill ajeno").toBe(before.position?.amount ?? "0");
    expect(after.position?.status, "posición no reclamada por fill ajeno").toBe("PENDING_FILL");
  }, 30_000);

  it("R1.2 fallback devuelve fill SIN order_id: no se fabrica identidad con el exchangeOrderId del watcher", async () => {
    const id = uid("legacy_r1");
    await seedIntent(id, null, { exchangeOrderId: "ord-propia-2" });
    await seedPosition(id, null, { venueOrderId: "ord-propia-2" });
    seedVenueOrderOpen("ord-propia-2");
    fakeVenue.state.fills = [{
      fill_id: "fill-sin-orderid", order_id: null, symbol: "BTC/USD",
      side: "buy", price: "100", quantity: "0.5", fee: 0.1, created_at: new Date().toISOString(),
    }];
    await startFillWatcher({ clientOrderId: id, exchangeOrderId: "ord-propia-2", exchange: "revolutx", pair: "BTC/USD", expectedAmount: 0.5, pollIntervalMs: 40, timeoutMs: 1500 });
    await new Promise(r => setTimeout(r, 700));
    stopAllFillWatchers();
    const after = await snapshot(id);
    const nuevosTrades = after.trades.filter((t: any) => t.trade_id === "fill-sin-orderid");
    expect(nuevosTrades.length, "sin order_id no hay prueba de identidad — no consumible").toBe(0);
  }, 30_000);

  it("R1.3 control positivo: fill con order_id EXACTO de la orden propia sí se procesa, una sola vez", async () => {
    const id = uid("legacy_r1");
    await seedIntent(id, null, { exchangeOrderId: "ord-propia-3" });
    await seedPosition(id, null, { venueOrderId: "ord-propia-3" });
    seedVenueOrderOpen("ord-propia-3");
    fakeVenue.state.fills = [
      { fill_id: "fill-ajeno-mezcla", order_id: "ord-IDCA-ajena", symbol: "BTC/USD", side: "buy", price: "99", quantity: "0.5", fee: 0, created_at: new Date().toISOString() },
      { fill_id: "fill-propio-3", order_id: "ord-propia-3", symbol: "BTC/USD", side: "buy", price: "100", quantity: "0.5", fee: 0.1, created_at: new Date().toISOString() },
    ];
    await startFillWatcher({ clientOrderId: id, exchangeOrderId: "ord-propia-3", exchange: "revolutx", pair: "BTC/USD", expectedAmount: 0.5, pollIntervalMs: 40, timeoutMs: 2000 });
    await new Promise(r => setTimeout(r, 900));
    stopAllFillWatchers();
    const after = await snapshot(id);
    expect(after.trades.filter((t: any) => t.trade_id === "fill-propio-3").length, "fill propio procesado").toBe(1);
    expect(after.trades.filter((t: any) => t.trade_id === "fill-ajeno-mezcla").length, "fill ajeno de la mezcla NO consumido").toBe(0);
  }, 30_000);
});

describe("R2 RED — posición ajena sin intent / sin prueba positiva", () => {
  it("R2.1 posición SPOT_CANONICAL sin intent: el watcher no debe rehidratar, actualizar ni marcar nada", async () => {
    const id = uid("spotpos_r2");
    await seedPosition(id, "SPOT_CANONICAL", { venueOrderId: "ord-spot-1" });
    seedVenueOrderOpen("ord-spot-1");
    fakeVenue.state.fills = [{
      fill_id: "fill-spot-1", order_id: "ord-spot-1", symbol: "BTC/USD",
      side: "buy", price: "100", quantity: "0.5", fee: 0, created_at: new Date().toISOString(),
    }];
    const before = await snapshot(id);
    let err: Error | undefined;
    await startFillWatcher({ clientOrderId: id, exchangeOrderId: "ord-spot-1", exchange: "revolutx", pair: "BTC/USD", expectedAmount: 0.5, pollIntervalMs: 40, timeoutMs: 1500, onError: (e: Error) => { err = e; } });
    await new Promise(r => setTimeout(r, 700));
    stopAllFillWatchers();
    const after = await snapshot(id);
    expect(err, "rechazo tipado — sin evidencia positiva legacy").toBeDefined();
    expect(after.position?.amount, "posición ajena intacta").toBe(before.position?.amount);
    expect(after.position?.status, "status ajeno intacto").toBe(before.position?.status);
  }, 30_000);

  it("R2.2 posición con owner DESCONOCIDO sin intent: bloqueado igualmente", async () => {
    const id = uid("unkpos_r2");
    await seedPosition(id, "FUTURE_ENGINE_X", { venueOrderId: "ord-unk-1" });
    seedVenueOrderOpen("ord-unk-1");
    let err: Error | undefined;
    await startFillWatcher({ clientOrderId: id, exchangeOrderId: "ord-unk-1", exchange: "revolutx", pair: "BTC/USD", expectedAmount: 0.5, pollIntervalMs: 40, timeoutMs: 1000, onError: (e: Error) => { err = e; } });
    await new Promise(r => setTimeout(r, 400));
    stopAllFillWatchers();
    expect(err).toBeDefined();
  }, 30_000);

  it("R2.3 posición legacy NULL legítima sin intent: evidencia positiva de propiedad — comportamiento preservado", async () => {
    const id = uid("legacypos_r2");
    await seedPosition(id, null, { venueOrderId: "ord-leg-1" });
    fakeVenue.state.orders["ord-leg-1"] = { status: "FILLED", filledSize: 0.5, averagePrice: 100, executedValue: 50, symbol: "BTC/USD", side: "buy", createdAt: new Date() };
    fakeVenue.state.fills = [];
    await startFillWatcher({ clientOrderId: id, exchangeOrderId: "ord-leg-1", exchange: "revolutx", pair: "BTC/USD", expectedAmount: 0.5, pollIntervalMs: 40, timeoutMs: 2000 });
    await new Promise(r => setTimeout(r, 800));
    stopAllFillWatchers();
    const after = await snapshot(id);
    expect(parseFloat(after.position?.amount ?? "0"), "posición legacy legítima se actualiza").toBeGreaterThan(0);
  }, 30_000);

  it("R2.4 updatePositionWithFill directo sobre posición ajena: escritura SQL bloqueada", async () => {
    const id = uid("spotpos_r2direct");
    await seedPosition(id, "SPOT_CANONICAL", { status: "PENDING_FILL" });
    const before = await snapshot(id);
    // B1-R3: el rechazo sobre posición EXISTENTE ajena se distingue de la ausencia
    // con error tipado OWNER_GUARD_SKIP — jamás retorno ambiguo interpretable como
    // "sin posición" (contrato corregido exigido por TANGO comment-7597207008).
    let thrown: any;
    try {
      await storage.updatePositionWithFill(id, { fillId: "f-x", price: 100, amount: 0.5, executedAt: new Date() });
    } catch (e: any) { thrown = e; }
    expect(thrown?.code, "rechazo tipado — no ausencia ambigua").toBe("OWNER_GUARD_SKIP");
    const after = await snapshot(id);
    expect(after.position?.amount, "sin mutación de posición ajena").toBe(before.position?.amount);
    expect(String(thrown?.message).includes('SPOT_CANONICAL') || thrown?.owner === 'SPOT_CANONICAL', "sin exito falso — el rechazo tipado es la unica senal").toBe(true);
  });

  it("R2.5 markPositionFailed directo sobre posición ajena: escritura SQL bloqueada", async () => {
    const id = uid("idcapos_r2direct");
    await seedPosition(id, "IDCA", { status: "PENDING_FILL" });
    await storage.markPositionFailed(id, "test");
    const after = await snapshot(id);
    expect(after.position?.status, "posición IDCA no marcada FAILED por legacy").toBe("PENDING_FILL");
  });
});

describe("R3 RED — vinculación bilateral incompleta", () => {
  it("R3.1 matchOrderIntentToTrade con trade INEXISTENTE: no debe aplicar", async () => {
    const id = uid("legacy_r3");
    await seedIntent(id, null);
    const res = await storage.matchOrderIntentToTrade(id, 999999);
    expect(res.applied, "trade inexistente — sin vínculo").toBe(false);
    const row = (await sqlText(`SELECT status, matched_trade_id FROM order_intents WHERE client_order_id=$1`, [id])).rows[0];
    expect(row.status).toBe("pending");
    expect(row.matched_trade_id).toBeNull();
  });

  it("R3.2 matchOrderIntentToTrade con trade AJENO (engine_owner IDCA): no debe aplicar", async () => {
    const id = uid("legacy_r3");
    await seedIntent(id, null);
    const tr = await sqlText(`INSERT INTO trades (trade_id,exchange,pair,type,price,amount,executed_at,origin,executed_by_bot,status,engine_owner)
      VALUES ('t-ajeno-r3','revolutx','BTC/USD','buy','100','0.5',NOW(),'engine',true,'filled','IDCA') RETURNING id`);
    const res = await storage.matchOrderIntentToTrade(id, tr.rows[0].id);
    expect(res.applied, "trade ajeno — no reatribuible").toBe(false);
    const row = (await sqlText(`SELECT matched_trade_id FROM order_intents WHERE client_order_id=$1`, [id])).rows[0];
    expect(row.matched_trade_id).toBeNull();
  });

  it("R3.3 markTradeAsExecutedByBot con intent INEXISTENTE: no debe aplicar", async () => {
    const tr = await sqlText(`INSERT INTO trades (trade_id,exchange,pair,type,price,amount,executed_at,origin,executed_by_bot,status,engine_owner)
      VALUES ('t-legacy-r3','revolutx','BTC/USD','buy','100','0.5',NOW(),'sync',false,'filled',NULL) RETURNING id`);
    const res = await storage.markTradeAsExecutedByBot(tr.rows[0].id, 999999);
    expect(res.applied, "intent inexistente — vínculo inválido").toBe(false);
    const trade = (await sqlText(`SELECT order_intent_id, executed_by_bot FROM trades WHERE id=$1`, [tr.rows[0].id])).rows[0];
    expect(trade.order_intent_id).toBeNull();
  });

  it("R3.4 markTradeAsExecutedByBot sobre trade ya vinculado a intent ajeno: no reatribuye", async () => {
    const alien = uid("IDCA_r3");
    await seedIntent(alien, "IDCA");
    const alienId = (await sqlText(`SELECT id FROM order_intents WHERE client_order_id=$1`, [alien])).rows[0].id;
    const tr = await sqlText(`INSERT INTO trades (trade_id,exchange,pair,type,price,amount,executed_at,origin,executed_by_bot,status,engine_owner,order_intent_id)
      VALUES ('t-vinculado-r3','revolutx','BTC/USD','buy','100','0.5',NOW(),'engine',true,'filled','IDCA',$1) RETURNING id`, [alienId]);
    const legado = uid("legacy_r3");
    await seedIntent(legado, null);
    const legadoId = (await sqlText(`SELECT id FROM order_intents WHERE client_order_id=$1`, [legado])).rows[0].id;
    const res = await storage.markTradeAsExecutedByBot(tr.rows[0].id, legadoId);
    expect(res.applied, "trade ya vinculado a ajeno — no reatribuible").toBe(false);
    const trade = (await sqlText(`SELECT order_intent_id FROM trades WHERE id=$1`, [tr.rows[0].id])).rows[0];
    expect(Number(trade.order_intent_id), "vínculo ajeno intacto").toBe(alienId);
  });

  it("R3.5 control positivo: vínculo bilateral legacy válido sí aplica; replay idempotente", async () => {
    const id = uid("legacy_r3ok");
    await seedIntent(id, null);
    const intentId = (await sqlText(`SELECT id FROM order_intents WHERE client_order_id=$1`, [id])).rows[0].id;
    const tr = await sqlText(`INSERT INTO trades (trade_id,exchange,pair,type,price,amount,executed_at,origin,executed_by_bot,status,engine_owner)
      VALUES ('t-ok-r3','revolutx','BTC/USD','buy','100','0.5',NOW(),'engine',false,'filled','LEGACY_NORMAL') RETURNING id`);
    await storage.updateOrderIntentStatus(id,'pending',`venue-${id}`);
    await sqlText(`UPDATE trades SET kraken_order_id=$1 WHERE id=$2`,[`venue-${id}`,tr.rows[0].id]);
    const r1 = await storage.matchOrderIntentToTrade(id, tr.rows[0].id);
    expect(r1.applied, "vínculo válido aplicado").toBe(true);
    const r2 = await storage.markTradeAsExecutedByBot(tr.rows[0].id, intentId);
    expect(r2.applied, "marca bilateral válida").toBe(true);
    const trade = (await sqlText(`SELECT order_intent_id, executed_by_bot FROM trades WHERE id=$1`, [tr.rows[0].id])).rows[0];
    expect(Number(trade.order_intent_id)).toBe(intentId);
    expect(trade.executed_by_bot).toBe(true);
  });
});

describe("R4 — inventario GRID real no vacío", () => {
  it("los directorios GRID reales existen, no están vacíos y ninguno escribe order_intents", async () => {
    const fs = await import("fs");
    const candidates = ["server/services/grid", "server/services/gridIsolated"];
    const existing = candidates.filter(d => fs.existsSync(d));
    expect(existing.length, "al menos un directorio GRID real debe existir").toBeGreaterThan(0);
    const gridFiles: string[] = [];
    const walk = (d: string) => {
      for (const f of fs.readdirSync(d)) {
        const p2 = `${d}/${f}`;
        if (fs.statSync(p2).isDirectory()) walk(p2);
        else if (f.endsWith(".ts") && !f.includes("__tests__")) gridFiles.push(p2);
      }
    };
    for (const d of existing) walk(d);
    expect(gridFiles.length, "inventario GRID no vacío — evidencia real").toBeGreaterThan(0);
    const hits = gridFiles.filter(f => /order_intents|orderIntents/.test(fs.readFileSync(f, "utf-8")));
    expect(hits, `writers GRID que tocan order_intents: ${hits.join(",")}`).toEqual([]);
  });
});
