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

const PORT = 26000 + ((process.pid + 127) % 7000);
let epg: EmbeddedPostgres;
let pool: Pool;
let storage: any;
let startFillWatcher: any;
let stopAllFillWatchers: any;
let drainFillWatchers: any;

async function sqlText(t: string, params?: any[]) { return pool.query(t, params); }

beforeAll(async () => {
  const dir = path.join(os.tmpdir(), `epg-b1contract-${process.pid}-${Date.now()}`);
  epg = new EmbeddedPostgres({ databaseDir: dir, user: "b1cierre", password: "b1cierre", port: PORT, persistent: false, initdbFlags: ["--encoding=UTF8", "--locale=C"] });
  for (let attempt = 1; ; attempt++) {
    try { await epg.initialise(); break; } catch (e) {
      if (attempt >= 5) throw e;
      await new Promise(r => setTimeout(r, 1500 * attempt));
    }
  }
  await epg.start();
  process.env.DATABASE_URL = `postgresql://b1cierre:b1cierre@127.0.0.1:${PORT}/postgres`;
  pool = new Pool({ host: "127.0.0.1", port: PORT, user: "b1cierre", password: "b1cierre", database: "postgres", max: 6 });
  const version = await pool.query("SHOW server_version_num");
  if (Number(version.rows[0].server_version_num) < 180000) throw new Error("PG18_REQUIRED");
  if (!process.env.DATABASE_URL.includes("127.0.0.1:") || !dir.includes("epg-b1contract-")) throw new Error("DISPOSABLE_TARGET_REQUIRED");
  const db = drizzle(pool);
  void db;

  const { applyIdcaSchema, CANDIDATE_MIGRATIONS_ALL } = await import("../institutionalDca/__tests__/helpers/idcaPgliteDb");
  await applyIdcaSchema(sqlText, CANDIDATE_MIGRATIONS_ALL);
  const fs012 = await import("fs");
  await sqlText(fs012.readFileSync("db/migrations/012_order_intents_hybrid_guard.sql", "utf-8"));
  await sqlText(fs012.readFileSync("db/candidate-migrations/103_legacy_fill_ledger.sql", "utf-8"));
  const { getTableColumns, getTableName } = await import("drizzle-orm");
  const schema = await import("@shared/schema");
  for (const table of [schema.trades, schema.openPositions, schema.tradeFills, schema.lotMatches, schema.botConfig]) {
    const cols = Object.values(getTableColumns(table)) as any[];
    const name = getTableName(table);
    const defs = cols.map(c => `"${c.name}" ${c.getSQLType()}`).join(",");
    await sqlText(`CREATE TABLE IF NOT EXISTS "${name}" (${defs})`);
  }
  await sqlText(`CREATE UNIQUE INDEX IF NOT EXISTS trades_exchange_pair_trade_id_uq ON trades (exchange, pair, trade_id)`).catch(() => {});
  await sqlText(`ALTER TABLE trades ALTER COLUMN price SET NOT NULL`).catch(() => {});
  await sqlText(`ALTER TABLE trades ALTER COLUMN amount SET NOT NULL`).catch(() => {});
  await sqlText(`CREATE UNIQUE INDEX IF NOT EXISTS lot_matches_sell_lot_uq ON lot_matches (sell_fill_txid,lot_id)`);
  await sqlText(`CREATE UNIQUE INDEX IF NOT EXISTS trade_fills_txid_uq ON trade_fills (txid)`);
  const storageMod = await import("../../storage");
  storage = storageMod.storage;
  const fw = await import("../FillWatcher");
  startFillWatcher = fw.startFillWatcher;
  stopAllFillWatchers = fw.stopAllFillWatchers;
  drainFillWatchers = fw.drainFillWatchers;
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

async function seedPosition(clientOrderId: string, opts: { amountBase?: string; costQuote?: string; fillCount?: number; venueOrderId?: string; status?: string } = {}) {
  await sqlText(`INSERT INTO open_positions (lot_id,exchange,pair,entry_price,amount,highest_price,client_order_id,venue_order_id,status,expected_amount,engine_owner,origin,total_amount_base,total_cost_quote,fill_count)
    VALUES ('${clientOrderId}','revolutx','BTC/USD','100','${opts.amountBase ?? "0"}','100','${clientOrderId}',${opts.venueOrderId ? `'${opts.venueOrderId}'` : "NULL"},'${opts.status ?? "PENDING_FILL"}','0.5',NULL,'legacy','${opts.amountBase ?? "0"}','${opts.costQuote ?? "0"}',${opts.fillCount ?? 0})`);
  await sqlText(`UPDATE open_positions SET execution_mode='REAL',qty_remaining=amount WHERE client_order_id=$1`,[clientOrderId]);
}

async function posRow(clientOrderId: string) {
  const r = await sqlText(`SELECT total_amount_base,total_cost_quote,fill_count,status,last_fill_id FROM open_positions WHERE client_order_id='${clientOrderId}'`);
  return r.rows[0];
}
// ACTIVE — original pre-port preservado en AUDITORIAS/TANGO_7457906744.
// Equivalentes por mismo fullName y assertions, usando productores actuales.
// Reinicio cierra pools y vacía módulos conservando PostgreSQL real.
// Histórico0.3 exige trade y trade_fill inequívocos antes de adopción.
// INV-C3 fuerza fallo SQL DESPUÉS de escribir ledger y posición.
// Fuente histórica no ejecutable preservada, no se acepta corrupción.

async function apply(coid:string,fill:any,kind:'atomic'|'cumulative'='atomic') {
  await sqlText(`INSERT INTO order_intents(client_order_id,exchange,pair,side,volume,status,internal_intent_id,engine_owner,policy_version,execution_mode,lot_id,reason,exchange_order_id)
    VALUES($1,'revolutx','BTC/USD','buy','0.5','pending',$1,NULL,'LEGACY','REAL',1,'legacy',$2) ON CONFLICT DO NOTHING`,[coid,`V_${coid}`]);
  return storage.applyFillToLegacyOrder({clientOrderId:coid,venueOrderId:`V_${coid}`,exchange:'revolutx',pair:'BTC/USD',side:'buy',fillKind:kind,
    fillId:fill.fillId,reportedAmount:fill.amount,price:fill.price,fee:fill.fee??null,feeQuality:fill.fee==null?'unknown':'exact',expectedAmount:0.5,executedAt:fill.executedAt??new Date()});
}
async function restart() {
  await drainFillWatchers();await(await import('../../db')).pool.end();vi.resetModules();
  storage=(await import('../../storage')).storage;const fw=await import('../FillWatcher');
  startFillWatcher=fw.startFillWatcher;stopAllFillWatchers=fw.stopAllFillWatchers;drainFillWatchers=fw.drainFillWatchers;
}
async function historical(coid:string,venue:string,kind:'atomic'|'cumulative') {
  const fillId=`F_${coid}_pre`;
  await sqlText(`INSERT INTO trades(trade_id,exchange,pair,type,price,amount,status,origin,executed_by_bot,engine_owner,execution_mode,order_intent_id,fee_quality,lot_id)
    SELECT $2,'revolutx','BTC/USD','buy',100,0.3,'filled','engine',true,'LEGACY_NORMAL','REAL',id,'exact',$1 FROM order_intents WHERE client_order_id=$1`,[coid,fillId]);
  await sqlText(`INSERT INTO trade_fills(txid,order_id,exchange,pair,type,price,amount,cost,fee,matched,executed_at) VALUES($1,$2,'revolutx','BTC/USD','buy',100,0.3,30,0.1,false,now())`,[fillId,venue]);
  await apply(coid,{fillId,amount:0.3,price:100,fee:0.1},kind);await restart();
}

describe("DIAGNÓSTICO INVARIANTES — violaciones residuales", () => {
  it("INV-C1: el mismo fillId aplicado dos veces no debe doble-contabilizar la posición", async () => {
    const coid = uid("invc1");
    await seedPosition(coid, { venueOrderId: `V_${coid}` });
    const fill = { fillId: `F_${coid}_1`, price: 100, amount: 0.3, executedAt: new Date() };
    await apply(coid, fill);
    // Replay del mismo fill (tras reinicio el dedup en memoria se pierde).
    await apply(coid, fill);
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
      apply(coid, fill),
      apply(coid, fill),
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
    await historical(coid,venueOrderId,'atomic');
    // El venue reporta fills individuales incluyendo el YA aplicado pre-reinicio.
    fakeVenue.state.fills = [
      { fill_id: `F_${coid}_pre`, order_id: venueOrderId, symbol: "BTC-USD", side: "buy", price: "100", quantity: "0.3", fee: "0.1", created_at: new Date().toISOString() },
      { fill_id: `F_${coid}_post`, order_id: venueOrderId, symbol: "BTC-USD", side: "buy", price: "100", quantity: "0.2", fee: "0.07", created_at: new Date().toISOString() },
    ];
    fakeVenue.state.orders = {};
    // Nuevo watcher = reinicio: acumuladores en memoria vacíos.
    await startFillWatcher({
      clientOrderId: coid, exchangeOrderId: venueOrderId, exchange: "revolutx", pair: "BTC/USD",
      expectedAmount: 0.5, pollIntervalMs: 400, timeoutMs: 2500,
    });
    await new Promise(r => setTimeout(r, 1200));
    await drainFillWatchers();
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
    await historical(coid,venueOrderId,'cumulative');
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
    await drainFillWatchers();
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
    // Fallo SQL de INSERT trade posterior a ledger y posición.
    await sqlText(`CREATE FUNCTION invdiag_reject() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'INJECTED_TRADE_WRITE';END$$`);
    await sqlText(`CREATE TRIGGER invdiag_reject BEFORE INSERT ON trades FOR EACH ROW EXECUTE FUNCTION invdiag_reject()`);
    try {
      let failure:any;
      try {await apply(coid,{fillId:`F_${coid}_1`,price:100,amount:0.3,fee:0.1});}catch(e){failure=e;}
      expect(failure).toBeDefined();const messages:string[]=[];for(let e=failure;e;e=e.cause)messages.push(e.message);
      expect(messages.join()).toContain('INJECTED_TRADE_WRITE');
      const row=await posRow(coid);
      // Correcto: sin persistencia atómica completa no hay mutación parcial.
      // Violación histórica: la posición mutaba sin persistir el trade.
      expect(parseFloat(row.total_amount_base)).toBeCloseTo(0,8);
      expect((await sqlText(`SELECT COUNT(*)::int AS n FROM legacy_fill_ledger WHERE client_order_id=$1`,[coid])).rows[0].n).toBe(0);
    }finally{await sqlText(`DROP TRIGGER invdiag_reject ON trades`);await sqlText(`DROP FUNCTION invdiag_reject()`);}

  });
});
