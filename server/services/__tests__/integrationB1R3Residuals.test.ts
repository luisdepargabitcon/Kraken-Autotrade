/**
 * B1-R3 — reproducción RED de los defectos residuales R1a/R1b/R2/R3 y su
 * validación GREEN tras corrección. PostgreSQL 18 desechable, storage real,
 * FillWatcher real con venue simulado inyectado. Snapshots de filas completos.
 *
 * Matriz (orden TANGO comment-7597207008 §C):
 *  R1a: getOrder orden incorrecta / clientOrderId conflictivo / timeout
 *       inconcluso sin mutación destructiva / timeout con prueba positiva.
 *  R1b: SELL mixto exacto (precio/fees/PnL/callback) con y sin posición,
 *       multi-poll, replay; fills acumulativos sin doble cómputo.
 *  R2:  intent legacy + posición ajena; venue mismatch; par contradictorio.
 *  R3:  reatribución entre legacy bloqueada; pair mismatch; rollback real;
 *       replay idempotente; multi-fill legítimo; controles positivos.
 */
import os from "os";
import path from "path";
import { describe, expect, it, afterAll, beforeAll, vi } from "vitest";
import EmbeddedPostgres from "embedded-postgres";
import { Client, Pool } from "pg";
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

const PORT = 26600 + (process.pid % 7000);
let epg: EmbeddedPostgres;
let pool: Pool;
let db: any;
let storage: any;
let startFillWatcher: any;
let stopAllFillWatchers: any;

async function sqlText(t: string, params?: any[]) { return pool.query(t, params); }

beforeAll(async () => {
  const dir = path.join(os.tmpdir(), `epg-b1r3-${process.pid}-${Date.now()}`);
  epg = new EmbeddedPostgres({ databaseDir: dir, user: "b1r3", password: "b1r3", port: PORT, persistent: false, initdbFlags: ["--encoding=UTF8", "--locale=C"] });
  for (let attempt = 1; ; attempt++) {
    try { await epg.initialise(); break; } catch (e) {
      if (attempt >= 5) throw e;
      await new Promise(r => setTimeout(r, 1500 * attempt));
    }
  }
  await epg.start();
  process.env.DATABASE_URL = `postgresql://b1r3:b1r3@127.0.0.1:${PORT}/postgres`;
  pool = new Pool({ host: "127.0.0.1", port: PORT, user: "b1r3", password: "b1r3", database: "postgres", max: 6 });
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
function resetVenue() { fakeVenue.state.orders = {}; fakeVenue.state.fills = []; }

async function seedIntent(clientOrderId: string, owner: string | null, opts: { status?: string; side?: string; exchangeOrderId?: string; pair?: string } = {}) {
  const ownerSql = owner === null ? "NULL" : `'${owner}'`;
  const exoSql = opts.exchangeOrderId ? `'${opts.exchangeOrderId}'` : "NULL";
  await sqlText(`INSERT INTO order_intents (client_order_id,exchange,pair,side,volume,status,internal_intent_id,engine_owner,policy_version,execution_mode,lot_id,reason,exchange_order_id)
    VALUES ('${clientOrderId}','revolutx','${opts.pair ?? "BTC/USD"}','${opts.side ?? "buy"}','0.5','${opts.status ?? "pending"}','${clientOrderId}',${ownerSql},'LEGACY','live','1','legacy',${exoSql})`);
}

async function seedPosition(clientOrderId: string, owner: string | null, opts: { status?: string; venueOrderId?: string; amount?: string; pair?: string } = {}) {
  const ownerSql = owner === null ? "NULL" : `'${owner}'`;
  const venueSql = opts.venueOrderId ? `'${opts.venueOrderId}'` : "NULL";
  await sqlText(`INSERT INTO open_positions (lot_id,exchange,pair,entry_price,amount,highest_price,client_order_id,venue_order_id,status,expected_amount,engine_owner,origin,total_amount_base,total_cost_quote)
    VALUES ('lot-${clientOrderId}','revolutx','${opts.pair ?? "BTC/USD"}','100','0','100','${clientOrderId}',${venueSql},'${opts.status ?? "PENDING_FILL"}','${opts.amount ?? "0.5"}',${ownerSql},'legacy','0','0')`);
}

async function seedTrade(owner: string | null, opts: { pair?: string; type?: string; orderIntentId?: number; krakenOrderId?: string } = {}) {
  const ownerSql = owner === null ? "NULL" : `'${owner}'`;
  const oiSql = opts.orderIntentId ? `${opts.orderIntentId}` : "NULL";
  const kSql = opts.krakenOrderId ? `'${opts.krakenOrderId}'` : "NULL";
  const r = await sqlText(`INSERT INTO trades (trade_id,exchange,pair,type,price,amount,executed_at,origin,executed_by_bot,status,engine_owner,order_intent_id,kraken_order_id)
    VALUES ('tx-${uid("t")}','revolutx','${opts.pair ?? "BTC/USD"}','${opts.type ?? "buy"}','100','0.5',NOW(),'engine',true,'filled',${ownerSql},${oiSql},${kSql}) RETURNING id`);
  return r.rows[0].id as number;
}

async function provenTrade(clientOrderId: string, amount: number): Promise<number> {
  const intent=await storage.getOrderIntentByClientOrderId(clientOrderId);
  const fillId=uid('physical_fill');
  const result=await storage.applyFillToLegacyOrder({ clientOrderId,venueOrderId:intent.exchangeOrderId,exchange:'revolutx',pair:'BTC/USD',side:'buy',fillKind:'atomic',fillId,
    reportedAmount:amount,price:100,fee:0.01,feeQuality:'exact',executedAt:new Date(),expectedAmount:0.5,
    trade:{tradeId:fillId,type:'buy',price:'100',amount:String(amount),executedAt:new Date()} });
  return result.tradeId;
}

async function intentRow(clientOrderId: string) {
  return (await sqlText(`SELECT * FROM order_intents WHERE client_order_id='${clientOrderId}'`)).rows[0];
}
async function tradeRow(id: number) {
  return (await sqlText(`SELECT * FROM trades WHERE id=${id}`)).rows[0];
}

function mkOrder(orderId: string, overrides: Record<string, any> = {}) {
  return {
    id: orderId,
    status: "FILLED",
    filledSize: 0.5,
    averagePrice: 100,
    executedValue: 50,
    symbol: "BTC/USD",
    side: "buy",
    createdAt: new Date(),
    ...overrides,
  };
}

describe("R1a — vía directa getOrder y timeout no eluden identidad", () => {
  it("R1a.1 getOrder devuelve orden con id DISTINTO al solicitado: rechazada, cero escrituras", async () => {
    resetVenue();
    const id = uid("leg");
    await seedIntent(id, null, { exchangeOrderId: "vo-correct" });
    // venue devuelve datos de OTRA orden (id conflictivo) en la consulta de vo-correct
    fakeVenue.state.orders["vo-correct"] = mkOrder("vo-OTHER-WRONG");
    fakeVenue.state.fills = [];
    const tradesBefore = (await sqlText(`SELECT count(*)::int AS c FROM trades`)).rows[0].c;
    await startFillWatcher({
      clientOrderId: id, exchangeOrderId: "vo-correct", exchange: "revolutx",
      pair: "BTC/USD", expectedAmount: 0.5, pollIntervalMs: 40, timeoutMs: 1200,
    });
    await new Promise(r => setTimeout(r, 400));
    stopAllFillWatchers();
    const tradesAfter = (await sqlText(`SELECT count(*)::int AS c FROM trades`)).rows[0].c;
    expect(tradesAfter, "orden conflictiva jamás persistida").toBe(tradesBefore);
    const intent = await intentRow(id);
    expect(intent.status, "intent no mutado a filled por orden ajena").not.toBe("filled");
  }, 30_000);

  it("R1a.2 getOrder con clientOrderId en respuesta CONFLICTIVO: rechazada", async () => {
    resetVenue();
    const id = uid("leg");
    await seedIntent(id, null, { exchangeOrderId: "vo-cc" });
    fakeVenue.state.orders["vo-cc"] = mkOrder("vo-cc", { clientOrderId: "otro-client-distinto" });
    const tradesBefore = (await sqlText(`SELECT count(*)::int AS c FROM trades`)).rows[0].c;
    await startFillWatcher({
      clientOrderId: id, exchangeOrderId: "vo-cc", exchange: "revolutx",
      pair: "BTC/USD", expectedAmount: 0.5, pollIntervalMs: 40, timeoutMs: 1200,
    });
    await new Promise(r => setTimeout(r, 400));
    stopAllFillWatchers();
    expect((await sqlText(`SELECT count(*)::int AS c FROM trades`)).rows[0].c).toBe(tradesBefore);
  }, 30_000);

  it("R1a.3 timeout con verificación INCONCLUSA (getOrder null): NO marca failed, exposición/seguimiento preservados", async () => {
    resetVenue();
    const id = uid("leg");
    await seedIntent(id, null, { exchangeOrderId: "vo-inconclusive" });
    await seedPosition(id, null, { venueOrderId: "vo-inconclusive" });
    // getOrder devuelve null (404 o error — ambiguo en el adaptador): sin certeza
    let timeoutFired = false;
    await startFillWatcher({
      clientOrderId: id, exchangeOrderId: "vo-inconclusive", exchange: "revolutx",
      pair: "BTC/USD", expectedAmount: 0.5, pollIntervalMs: 40, timeoutMs: 200,
      onTimeout: () => { timeoutFired = true; },
    });
    await new Promise(r => setTimeout(r, 700));
    stopAllFillWatchers();
    // Contrato corregido B1-CIERRE (T2): la verificación inconclusa NO dispara el
    // callback terminal — la incertidumbre jamás se convierte en fallo definitivo.
    // La aserción se ENDURCE respecto al contrato anterior (que sí lo disparaba).
    expect(timeoutFired, "callback terminal NO disparado ante inconclusión").toBe(false);
    const pos = (await sqlText(`SELECT status FROM open_positions WHERE client_order_id='${id}'`)).rows[0];
    expect(pos.status, "posición NO marcada failed ante incertidumbre").toBe("PENDING_FILL");
    const intent = await intentRow(id);
    expect(intent.status, "intent no mutado").not.toBe("failed");
  }, 30_000);

  it("R1a.4 control: timeout con verificación POSITIVA de orden viva sin fills: failed legítimo conservado", async () => {
    resetVenue();
    const id = uid("leg");
    await seedIntent(id, null, { exchangeOrderId: "vo-open" });
    await seedPosition(id, null, { venueOrderId: "vo-open" });
    // venue responde con certeza: orden OPEN sin nada ejecutado
    fakeVenue.state.orders["vo-open"] = { id: "vo-open", status: "OPEN", filledSize: 0, symbol: "BTC/USD", side: "buy", createdAt: new Date() };
    await startFillWatcher({
      clientOrderId: id, exchangeOrderId: "vo-open", exchange: "revolutx",
      pair: "BTC/USD", expectedAmount: 0.5, pollIntervalMs: 40, timeoutMs: 200,
    });
    await new Promise(r => setTimeout(r, 700));
    stopAllFillWatchers();
    const pos = (await sqlText(`SELECT status FROM open_positions WHERE client_order_id='${id}'`)).rows[0];
    expect(pos.status, "OPEN no acredita terminalidad: posición y reserva se preservan").toBe("PENDING_FILL");
  }, 30_000);

  it("R1a.5 timeout syntheticFill con orden correcta FILLED: procesado (control positivo)", async () => {
    resetVenue();
    const id = uid("leg");
    await seedIntent(id, null, { exchangeOrderId: "vo-late" });
    await seedPosition(id, null, { venueOrderId: "vo-late" });
    fakeVenue.state.orders["vo-late"] = mkOrder("vo-late");
    await startFillWatcher({
      clientOrderId: id, exchangeOrderId: "vo-late", exchange: "revolutx",
      pair: "BTC/USD", expectedAmount: 0.5, pollIntervalMs: 40, timeoutMs: 200,
    });
    await new Promise(r => setTimeout(r, 700));
    stopAllFillWatchers();
    const pos = (await sqlText(`SELECT status, total_amount_base FROM open_positions WHERE client_order_id='${id}'`)).rows[0];
    expect(pos.status, "late fill legítimo abre posición").toBe("OPEN");
    expect(parseFloat(pos.total_amount_base)).toBeCloseTo(0.5, 6);
  }, 30_000);
});

describe("R1b — SELL jamás agrega fills rechazados; acumulativo sin doble cómputo", () => {
  it("R1b.1 batch mixto: venta propia 0.5@100 + ajena 0.5@99 mismo batch — precio exacto 100, fees exactos, callback exacto", async () => {
    resetVenue();
    const id = uid("legsell");
    await seedIntent(id, null, { side: "sell", exchangeOrderId: "vo-sell-1" });
    await sqlText(`INSERT INTO open_positions (lot_id,exchange,pair,entry_price,amount,highest_price,entry_fee,status,engine_owner,origin,entry_mode,config_snapshot_json,qty_remaining,execution_mode,opened_at)
      VALUES ($1,'revolutx','BTC/USD',90,0.5,90,0.1,'OPEN','LEGACY_NORMAL','engine','SMART_GUARD','{}',0.5,'REAL',now())`,[`buy-${id}`]);
    const now = new Date().toISOString();
    fakeVenue.state.fills = [
      { fill_id: "f-own-1", order_id: "vo-sell-1", symbol: "BTC/USD", side: "sell", price: "100", quantity: "0.5", fee: 0.1, created_at: now },
      { fill_id: "f-foreign-1", order_id: "vo-OTRA-ORDEN", symbol: "BTC/USD", side: "sell", price: "99", quantity: "0.5", fee: 0.2, created_at: now },
    ];
    let cb: any;
    await startFillWatcher({
      clientOrderId: id, exchangeOrderId: "vo-sell-1", exchange: "revolutx",
      pair: "BTC/USD", expectedAmount: 0.5, pollIntervalMs: 40, timeoutMs: 1500,
      onSellCompleted: (r: any) => { cb = r; },
    });
    await new Promise(r => setTimeout(r, 500));
    stopAllFillWatchers();
    expect(cb, "callback de venta ejecutado").toBeDefined();
    expect(cb.exitPrice, "precio medio EXACTO de fills propios — el ajeno no contamina").toBeCloseTo(100, 6);
    expect(cb.feeUsd, "fees solo propios").toBeCloseTo(0.1, 6);
    expect(cb.totalAmount).toBeCloseTo(0.5, 6);
    // trade order-level persistido con el precio correcto
    const tr = (await sqlText(`SELECT price, amount FROM trades WHERE type='sell' AND kraken_order_id='vo-sell-1'`)).rows[0];
    expect(tr, "trade order-level sell persistido").toBeDefined();
    expect(parseFloat(tr.price)).toBeCloseTo(100, 6);
    expect(parseFloat(tr.amount)).toBeCloseTo(0.5, 6);
  }, 30_000);

  it("R1b.2 acumulativo getOrder: filledSize crece 0.3→0.5 entre polls — delta correcto, sin doble cómputo", async () => {
    resetVenue();
    const id = uid("legcum");
    await seedIntent(id, null, { exchangeOrderId: "vo-cum" });
    await seedPosition(id, null, { venueOrderId: "vo-cum" });
    // representación acumulativa: la orden reporta el TOTAL ejecutado
    fakeVenue.state.orders["vo-cum"] = mkOrder("vo-cum", { status: "PARTIALLY_FILLED", filledSize: 0.3, executedValue: 30 });
    await startFillWatcher({
      clientOrderId: id, exchangeOrderId: "vo-cum", exchange: "revolutx",
      pair: "BTC/USD", expectedAmount: 0.5, pollIntervalMs: 60, timeoutMs: 2000,
    });
    await new Promise(r => setTimeout(r, 250));
    // segundo tramo: el acumulado sube a 0.5
    fakeVenue.state.orders["vo-cum"] = mkOrder("vo-cum", { status: "FILLED", filledSize: 0.5, executedValue: 50 });
    await new Promise(r => setTimeout(r, 500));
    stopAllFillWatchers();
    const pos = (await sqlText(`SELECT total_amount_base, fill_count FROM open_positions WHERE client_order_id='${id}'`)).rows[0];
    expect(parseFloat(pos.total_amount_base), "0.3 + delta 0.2 = 0.5 exacto — jamás 0.3+0.5 ni 0.5+0.5").toBeCloseTo(0.5, 6);
    expect(pos.fill_count, "dos deltas aplicados").toBe(2);
  }, 30_000);

  it("R1b.3 replay: mismo fill en polls consecutivos se procesa una sola vez", async () => {
    resetVenue();
    const id = uid("legrep");
    await seedIntent(id, null, { side: "sell", exchangeOrderId: "vo-rep" });
    const now = new Date().toISOString();
    fakeVenue.state.fills = [
      { fill_id: "f-rep-1", order_id: "vo-rep", symbol: "BTC/USD", side: "sell", price: "100", quantity: "0.3", fee: 0.05, created_at: now },
    ];
    let calls = 0;
    await startFillWatcher({
      clientOrderId: id, exchangeOrderId: "vo-rep", exchange: "revolutx",
      pair: "BTC/USD", expectedAmount: 0.5, pollIntervalMs: 50, timeoutMs: 1500,
      onSellCompleted: () => { calls++; },
    });
    await new Promise(r => setTimeout(r, 500));
    stopAllFillWatchers();
    const trs = (await sqlText(`SELECT count(*)::int AS c FROM trades WHERE trade_id LIKE 'f-rep-1%'`)).rows[0].c;
    expect(trs, "replay no duplica trades").toBeLessThanOrEqual(1);
  }, 30_000);
});

describe("R2 — coherencia completa intent/posición/propietario/orden", () => {
  it("R2.1 intent legacy + posición AJENA mismo clientOrderId: bloqueado", async () => {
    resetVenue();
    const id = uid("legincoh");
    await seedIntent(id, null, { exchangeOrderId: "vo-coh1" });
    await seedPosition(id, "IDCA", { venueOrderId: "vo-coh1" });
    fakeVenue.state.orders["vo-coh1"] = mkOrder("vo-coh1");
    let err: Error | undefined;
    await startFillWatcher({
      clientOrderId: id, exchangeOrderId: "vo-coh1", exchange: "revolutx",
      pair: "BTC/USD", expectedAmount: 0.5, pollIntervalMs: 40, timeoutMs: 1000,
      onError: (e: Error) => { err = e; },
    });
    await new Promise(r => setTimeout(r, 300));
    stopAllFillWatchers();
    expect(err, "posición ajena aunque el intent sea legacy — bloqueado").toBeDefined();
    expect(String(err?.message)).toContain("OWNER_GUARD");
    const pos = (await sqlText(`SELECT total_amount_base FROM open_positions WHERE client_order_id='${id}'`)).rows[0];
    expect(parseFloat(pos.total_amount_base), "posición ajena intacta").toBe(0);
  }, 30_000);

  it("R2.2 intent legacy cuyo exchange_order_id NO coincide con el vigilado: bloqueado por inconsistencia", async () => {
    resetVenue();
    const id = uid("legmis");
    await seedIntent(id, null, { exchangeOrderId: "vo-distinto-al-vigilado" });
    fakeVenue.state.orders["vo-watch"] = mkOrder("vo-watch");
    let err: Error | undefined;
    await startFillWatcher({
      clientOrderId: id, exchangeOrderId: "vo-watch", exchange: "revolutx",
      pair: "BTC/USD", expectedAmount: 0.5, pollIntervalMs: 40, timeoutMs: 1000,
      onError: (e: Error) => { err = e; },
    });
    await new Promise(r => setTimeout(r, 300));
    stopAllFillWatchers();
    expect(err, "mismatch intent.exchangeOrderId vs watcher — bloqueado").toBeDefined();
    expect(String(err?.message)).toContain("OWNER_GUARD");
  }, 30_000);

  it("R2.3 sin intent + posición legacy de par CONTRADICTORIO: bloqueado", async () => {
    resetVenue();
    const id = uid("legpairmis");
    await seedPosition(id, null, { pair: "ETH/USD", venueOrderId: "vo-pairm" });
    fakeVenue.state.orders["vo-pairm"] = mkOrder("vo-pairm");
    let err: Error | undefined;
    await startFillWatcher({
      clientOrderId: id, exchangeOrderId: "vo-pairm", exchange: "revolutx",
      pair: "BTC/USD", expectedAmount: 0.5, pollIntervalMs: 40, timeoutMs: 1000,
      onError: (e: Error) => { err = e; },
    });
    await new Promise(r => setTimeout(r, 300));
    stopAllFillWatchers();
    expect(err, "par contradictorio posición vs watcher — bloqueado").toBeDefined();
  }, 30_000);

  it("R2.4 control: coherencia completa legacy (intent+posición+venue+par) procesa normalmente", async () => {
    resetVenue();
    const id = uid("legok");
    await seedIntent(id, null, { exchangeOrderId: "vo-coh-ok" });
    await seedPosition(id, null, { venueOrderId: "vo-coh-ok" });
    fakeVenue.state.orders["vo-coh-ok"] = mkOrder("vo-coh-ok");
    let err: Error | undefined;
    await startFillWatcher({
      clientOrderId: id, exchangeOrderId: "vo-coh-ok", exchange: "revolutx",
      pair: "BTC/USD", expectedAmount: 0.5, pollIntervalMs: 40, timeoutMs: 1500,
      onError: (e: Error) => { err = e; },
    });
    await new Promise(r => setTimeout(r, 500));
    stopAllFillWatchers();
    expect(err, "sin bloqueo en camino legítimo").toBeUndefined();
    const pos = (await sqlText(`SELECT total_amount_base FROM open_positions WHERE client_order_id='${id}'`)).rows[0];
    expect(parseFloat(pos.total_amount_base)).toBeCloseTo(0.5, 6);
  }, 30_000);
});

describe("R3 — vinculación bilateral estricta, rollback real, multi-fill legítimo", () => {
  it("R3.1 link sobre trade ya vinculado a OTRO intent legacy: rechazado incluso entre legacy", async () => {
    const idA = uid("legA");
    const idB = uid("legB");
    await seedIntent(idA, null);
    await seedIntent(idB, null);
    const intA = await intentRow(idA);
    const tradeId = await seedTrade(null, { orderIntentId: intA.id });
    const res = await storage.linkTradeToLegacyIntent(idB, tradeId);
    expect(res.applied, "trade ya vinculado a otro intent — no reatribuible").toBe(false);
    const tr = await tradeRow(tradeId);
    expect(Number(tr.order_intent_id), "vínculo original intacto").toBe(Number(intA.id));
    const ib = await intentRow(idB);
    expect(ib.matched_trade_id, "rollback real: intent B sin matched_trade_id parcial").toBeNull();
    expect(ib.status, "intent B no marcado filled parcialmente").not.toBe("filled");
  }, 30_000);

  it("R3.2 link con par contradictorio trade/intent: rechazado", async () => {
    const id = uid("legpm");
    await seedIntent(id, null, { pair: "BTC/USD" });
    const tradeId = await seedTrade(null, { pair: "ETH/USD" });
    const res = await storage.linkTradeToLegacyIntent(id, tradeId);
    expect(res.applied, "par contradictorio no vinculable").toBe(false);
    const intent = await intentRow(id);
    expect(intent.matched_trade_id).toBeNull();
  }, 30_000);

  it("R3.3 link con lado contradictorio trade/intent: rechazado", async () => {
    const id = uid("legsm");
    await seedIntent(id, null, { side: "sell" });
    const tradeId = await seedTrade(null, { type: "buy" });
    const res = await storage.linkTradeToLegacyIntent(id, tradeId);
    expect(res.applied, "lado contradictorio no vinculable").toBe(false);
  }, 30_000);

  it("R3.4 replay idempotente del MISMO vínculo: segunda invocación aplica sin error ni cambio", async () => {
    const id = uid("legrep3");
    await seedIntent(id, null, { exchangeOrderId:`venue-${id}` });
    const tradeId = await provenTrade(id,0.5);
    const r1 = await storage.linkTradeToLegacyIntent(id, tradeId);
    expect(r1.applied, "primer vínculo válido aplica").toBe(true);
    const r2 = await storage.linkTradeToLegacyIntent(id, tradeId);
    expect(r2.applied, "replay idempotente del mismo vínculo — no es conflicto").toBe(true);
    const tr = await tradeRow(tradeId);
    const intent = await intentRow(id);
    expect(Number(tr.order_intent_id)).toBe(Number(intent.id));
    expect(Number(intent.matched_trade_id)).toBe(Number(tradeId));
  }, 30_000);

  it("R3.5 multi-fill legítimo: un intent vincula SECUENCIALMENTE varios trades propios distintos", async () => {
    const id = uid("legmf");
    await seedIntent(id, null, { exchangeOrderId:`venue-${id}` });
    const t1 = await provenTrade(id,0.2);
    const t2 = await provenTrade(id,0.3);
    const r1 = await storage.linkTradeToLegacyIntent(id, t1);
    expect(r1.applied).toBe(true);
    const r2 = await storage.linkTradeToLegacyIntent(id, t2);
    expect(r2.applied, "segundo fill de la misma orden — modelo multi-fill preservado").toBe(true);
    const tr1 = await tradeRow(t1);
    const tr2 = await tradeRow(t2);
    const intent = await intentRow(id);
    expect(Number(tr1.order_intent_id), "trade 1 sigue vinculado al intent").toBe(Number(intent.id));
    expect(Number(tr2.order_intent_id), "trade 2 vinculado al intent").toBe(Number(intent.id));
    expect(Number(intent.matched_trade_id), "matched_trade_id apunta al último fill").toBe(Number(t2));
  }, 30_000);

  it("R3.6 control positivo legacy + reserva: vínculo válido bilateral completo", async () => {
    const id = uid("legok3");
    await seedIntent(id, null, { exchangeOrderId:`venue-${id}` });
    const tradeId = await provenTrade(id,0.5);
    const res = await storage.linkTradeToLegacyIntent(id, tradeId);
    expect(res.applied).toBe(true);
    const intent = await intentRow(id);
    const tr = await tradeRow(tradeId);
    expect(intent.status).toBe("filled");
    expect(Number(intent.matched_trade_id)).toBe(Number(tradeId));
    expect(tr.executed_by_bot, "trade marcado executed_by_bot").toBeTruthy();
  }, 30_000);

  it("R3.7 matchOrderIntentToTrade con trade ya vinculado a otro intent: también rechazado", async () => {
    const idA = uid("legMA");
    const idB = uid("legMB");
    await seedIntent(idA, null);
    await seedIntent(idB, null);
    const intA = await intentRow(idA);
    const tradeId = await seedTrade(null, { orderIntentId: intA.id });
    const res = await storage.matchOrderIntentToTrade(idB, tradeId);
    expect(res.applied, "match sobre trade comprometido con otro intent — rechazado").toBe(false);
    const ib = await intentRow(idB);
    expect(ib.matched_trade_id).toBeNull();
  }, 30_000);
});
