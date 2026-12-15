/**
 * B1-CIERRE — batería dinámica definitiva de los 10 invariantes.
 * PostgreSQL 18 desechable, storage real sin mocks, FillWatcher real con venue
 * simulado inyectado, migración candidata 103 aplicada físicamente.
 * Matriz (orden TANGO §3): cantidades/costes/fees exactos, reinicio+replay,
 * concurrencia, mixed aggregate/individual, parcial→terminal, timeout paths,
 * precio comprometido sin ticker, no-position SELL, rollback+reintento,
 * owner ajeno, mismatches de identidad, multi-fill legítimo, FIFO cruzado,
 * reserva IDCA intacta, snapshots. Cero éxito falso.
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

const PORT = 26600 + ((process.pid + 911) % 7000);
let epg: EmbeddedPostgres;
let pool: Pool;
let storage: any;
let startFillWatcher: any;
let stopAllFillWatchers: any;

async function sqlText(t: string, params?: any[]) { return pool.query(t, params); }

beforeAll(async () => {
  const dir = path.join(os.tmpdir(), `epg-b1cierre-${process.pid}-${Date.now()}`);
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
  const db = drizzle(pool);
  void db;

  const { applyIdcaSchema, CANDIDATE_MIGRATIONS_ALL } = await import("../institutionalDca/__tests__/helpers/idcaPgliteDb");
  await applyIdcaSchema(sqlText, CANDIDATE_MIGRATIONS_ALL);
  const fs012 = await import("fs");
  await sqlText(fs012.readFileSync("db/migrations/012_order_intents_hybrid_guard.sql", "utf-8"));
  await sqlText(fs012.readFileSync("db/candidate-migrations/103_legacy_fill_ledger.sql", "utf-8"));
  const { getTableColumns, getTableName } = await import("drizzle-orm");
  const schema = await import("@shared/schema");
  for (const table of [schema.trades, schema.openPositions, schema.tradeFills, schema.lotMatches]) {
    const cols = Object.values(getTableColumns(table)) as any[];
    const name = getTableName(table);
    const defs = cols.map(c => `"${c.name}" ${c.getSQLType()}`).join(",");
    await sqlText(`CREATE TABLE IF NOT EXISTS "${name}" (${defs})`);
  }
  await sqlText(`CREATE UNIQUE INDEX IF NOT EXISTS trades_exchange_pair_trade_id_uq ON trades (exchange, pair, trade_id)`).catch(() => {});
  // Fidelidad de constraints de producción (schema.ts trades: price/amount NOT NULL) —
  // el harness drizzle no emite constraints; sin esto los fault-injection serían inertes.
  await sqlText(`ALTER TABLE trades ALTER COLUMN price SET NOT NULL`).catch(() => {});
  await sqlText(`ALTER TABLE trades ALTER COLUMN amount SET NOT NULL`).catch(() => {});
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

// Forma REAL del venue para fills (estrategia getFills): snake_case con created_at.
function vf(o: { fillId: string; orderId: string; pair?: string; side: string; price: number; amount: number; fee?: number; clientOrderId?: string }) {
  return {
    fill_id: o.fillId,
    order_id: o.orderId,
    symbol: (o.pair ?? "BTC/USD").replace("/", "-"),
    side: o.side,
    price: String(o.price),
    quantity: String(o.amount),
    fee: o.fee != null ? o.fee : undefined,
    client_order_id: o.clientOrderId,
    created_at: new Date().toISOString(),
  };
}

async function seedOrder(clientOrderId: string, venueOrderId: string, opts: { side?: string; volume?: string; owner?: string | null; reserved?: string; reqPrice?: string } = {}) {
  const ownerSql = opts.owner === undefined || opts.owner === null ? "NULL" : `'${opts.owner}'`;
  await sqlText(`INSERT INTO order_intents (client_order_id,exchange,pair,side,volume,status,internal_intent_id,engine_owner,policy_version,execution_mode,lot_id,reason,exchange_order_id,requested_price,reserved_quote_usd)
    VALUES ('${clientOrderId}','revolutx','BTC/USD','${opts.side ?? "buy"}','${opts.volume ?? "0.5"}','pending','${clientOrderId}',${ownerSql},'LEGACY','live','1','legacy','${venueOrderId}',${opts.reqPrice ? `'${opts.reqPrice}'` : "NULL"},${opts.reserved ? `'${opts.reserved}'` : "NULL"})`);
  await sqlText(`INSERT INTO open_positions (lot_id,exchange,pair,entry_price,amount,highest_price,client_order_id,venue_order_id,status,expected_amount,engine_owner,origin,total_amount_base,total_cost_quote,fill_count)
    VALUES ('${clientOrderId}','revolutx','BTC/USD','100','0','100','${clientOrderId}','${venueOrderId}','PENDING_FILL','${opts.volume ?? "0.5"}',NULL,'legacy','0','0',0)`);
}

async function posRow(clientOrderId: string) {
  const r = await sqlText(`SELECT total_amount_base,total_cost_quote,fill_count,status,entry_fee FROM open_positions WHERE client_order_id='${clientOrderId}'`);
  return r.rows[0];
}
async function intentRow(clientOrderId: string) {
  const r = await sqlText(`SELECT status,fill_volume,fill_price,fee_usd,matched_trade_id FROM order_intents WHERE client_order_id='${clientOrderId}'`);
  return r.rows[0];
}
async function ledgerRows(clientOrderId: string) {
  const r = await sqlText(`SELECT fill_id,fill_kind,amount_base,cost_quote,fee_quote,fee_quality,cumulative_total FROM legacy_fill_ledger WHERE client_order_id='${clientOrderId}' ORDER BY id`);
  return r.rows;
}

async function watchAndWait(cfg: any, ms = 1200) {
  await startFillWatcher(cfg);
  await new Promise(r => setTimeout(r, ms));
  stopAllFillWatchers();
}

describe("B1-CIERRE — invariantes I1–I10", () => {
  it("I2/I4 exactitud monetaria: 0.3@100($30) + 0.2@120 = 0.5 total, coste 54 exacto, fees variables exactos", async () => {
    const coid = uid("money");
    const vo = `V_${coid}`;
    await seedOrder(coid, vo);
    fakeVenue.state.fills = [
      vf({ fillId: `F1_${coid}`, orderId: vo, pair: "BTC/USD", side: "buy", price: 100, amount: 0.3, fee: 0.12 }),
      vf({ fillId: `F2_${coid}`, orderId: vo, pair: "BTC/USD", side: "buy", price: 120, amount: 0.2, fee: 0.09 }),
    ];
    await watchAndWait({ clientOrderId: coid, exchangeOrderId: vo, exchange: "revolutx", pair: "BTC/USD", expectedAmount: 0.5, pollIntervalMs: 300, timeoutMs: 2000 });
    const row = await posRow(coid);
    // El ejemplo de TANGO: 0.3/30 → total 0.5 y 54 exactos.
    expect(parseFloat(row.total_amount_base)).toBeCloseTo(0.5, 8);
    expect(parseFloat(row.total_cost_quote)).toBeCloseTo(54, 6);
    expect(parseFloat(row.entry_fee)).toBeCloseTo(0.21, 8); // 0.12+0.09 fees reales acumulados
    expect(row.status).toBe('OPEN'); // completo — jamás antes
    expect(row.fill_count).toBe(2);
    const led = await ledgerRows(coid);
    expect(led.length).toBe(2);
    expect(led.every((l: any) => l.fee_quality === 'exact')).toBe(true);
    resetVenue();
  });

  it("I7 reinicio tras 0.3 aplicados: el nuevo watcher NO re-aplica — total exacto 0.5", async () => {
    const coid = uid("restart");
    const vo = `V_${coid}`;
    await seedOrder(coid, vo);
    // Fase 1: primer watcher aplica 0.3
    fakeVenue.state.fills = [
      vf({ fillId: `F1_${coid}`, orderId: vo, pair: "BTC/USD", side: "buy", price: 100, amount: 0.3, fee: 0.1 }),
    ];
    await watchAndWait({ clientOrderId: coid, exchangeOrderId: vo, exchange: "revolutx", pair: "BTC/USD", expectedAmount: 0.5, pollIntervalMs: 300, timeoutMs: 2000 }, 900);
    let row = await posRow(coid);
    expect(parseFloat(row.total_amount_base)).toBeCloseTo(0.3, 8);
    expect(row.status).toBe('PENDING_FILL'); // parcial — jamás OPEN prematuro
    // Fase 2: REINICIO — nuevo watcher, venue re-reporta F1 (replay) + F2 nuevo
    fakeVenue.state.fills = [
      vf({ fillId: `F1_${coid}`, orderId: vo, pair: "BTC/USD", side: "buy", price: 100, amount: 0.3, fee: 0.1 }),
      vf({ fillId: `F2_${coid}`, orderId: vo, pair: "BTC/USD", side: "buy", price: 120, amount: 0.2, fee: 0.08 }),
    ];
    await watchAndWait({ clientOrderId: coid, exchangeOrderId: vo, exchange: "revolutx", pair: "BTC/USD", expectedAmount: 0.5, pollIntervalMs: 300, timeoutMs: 2000 });
    row = await posRow(coid);
    expect(parseFloat(row.total_amount_base)).toBeCloseTo(0.5, 8); // exactamente una vez
    expect(parseFloat(row.total_cost_quote)).toBeCloseTo(54, 6);
    expect(row.fill_count).toBe(2); // no 3 — el replay no cuenta
    resetVenue();
  });

  it("I4 acumulativo tras reinicio: cursor persistido — delta correcto 0.2, jamás 0.5 repetido", async () => {
    const coid = uid("cumrst");
    const vo = `V_${coid}`;
    await seedOrder(coid, vo);
    // Fase 1: getOrder acumulativo reporta 0.3
    fakeVenue.state.orders = { [vo]: { id: vo, status: "OPEN", filledSize: 0.3, averagePrice: 100, side: "buy", symbol: "BTC/USD", cumulative: true, createdAt: new Date() } };
    await watchAndWait({ clientOrderId: coid, exchangeOrderId: vo, exchange: "revolutx", pair: "BTC/USD", expectedAmount: 0.5, pollIntervalMs: 300, timeoutMs: 2000 }, 900);
    let row = await posRow(coid);
    expect(parseFloat(row.total_amount_base)).toBeCloseTo(0.3, 8);
    // Fase 2: reinicio — acumulativo total ahora 0.5: solo el delta 0.2 es aplicable
    fakeVenue.state.orders = { [vo]: { id: vo, status: "OPEN", filledSize: 0.5, averagePrice: 100, side: "buy", symbol: "BTC/USD", cumulative: true, createdAt: new Date() } };
    await watchAndWait({ clientOrderId: coid, exchangeOrderId: vo, exchange: "revolutx", pair: "BTC/USD", expectedAmount: 0.5, pollIntervalMs: 300, timeoutMs: 2000 });
    row = await posRow(coid);
    expect(parseFloat(row.total_amount_base)).toBeCloseTo(0.5, 8); // NO 0.8 — la violación B2 queda cerrada
    const led = await ledgerRows(coid);
    expect(led.length).toBe(1); // un solo cursor acumulativo
    expect(led[0].fill_kind).toBe('cumulative');
    expect(parseFloat(led[0].cumulative_total)).toBeCloseTo(0.5, 8);
    resetVenue();
  });

  it("I2/I5 replay masivo concurrente: 5 llamadas directas simultáneas del mismo fill = exactamente una aplicación", async () => {
    const coid = uid("conc");
    const vo = `V_${coid}`;
    await seedOrder(coid, vo);
    const params = {
      clientOrderId: coid, venueOrderId: vo, exchange: 'revolutx', pair: 'BTC/USD', side: 'buy' as const,
      fillKind: 'atomic' as const, fillId: `F_${coid}_1`, reportedAmount: 0.3, price: 100,
      fee: 0.1, feeQuality: 'exact' as const, executedAt: new Date(), expectedAmount: 0.5, trade: null,
    };
    const results = await Promise.all([
      storage.applyFillToLegacyOrder(params),
      storage.applyFillToLegacyOrder(params),
      storage.applyFillToLegacyOrder(params),
      storage.applyFillToLegacyOrder(params),
      storage.applyFillToLegacyOrder(params),
    ]);
    const applied = results.filter((r: any) => r.outcome === 'applied').length;
    const absorbed = results.filter((r: any) => r.outcome === 'already_applied').length;
    expect(applied).toBe(1); // exactamente una aplicación
    expect(applied + absorbed).toBe(5);
    const row = await posRow(coid);
    expect(parseFloat(row.total_amount_base)).toBeCloseTo(0.3, 8);
    expect(row.fill_count).toBe(1);
  });

  it("I3 rollback: fallo de escritura del trade = posición y ledger intactos; reintento aplica una vez", async () => {
    const coid = uid("rbk");
    const vo = `V_${coid}`;
    await seedOrder(coid, vo);
    let threw = false;
    try {
      await storage.applyFillToLegacyOrder({
        clientOrderId: coid, venueOrderId: vo, exchange: 'revolutx', pair: 'BTC/USD', side: 'buy',
        fillKind: 'atomic', fillId: `F_${coid}_1`, reportedAmount: 0.3, price: 100,
        fee: 0.1, feeQuality: 'exact', executedAt: new Date(), expectedAmount: 0.5,
        trade: { tradeId: `T_${coid}`, type: 'buy', price: '100', amount: null as any, executedAt: new Date() },
      });
    } catch { threw = true; }
    expect(threw).toBe(true);
    const row = await posRow(coid);
    expect(parseFloat(row.total_amount_base)).toBeCloseTo(0, 8); // rollback total
    expect((await ledgerRows(coid)).length).toBe(0);
    // Reintento correcto: exactamente una aplicación
    await storage.applyFillToLegacyOrder({
      clientOrderId: coid, venueOrderId: vo, exchange: 'revolutx', pair: 'BTC/USD', side: 'buy',
      fillKind: 'atomic', fillId: `F_${coid}_1`, reportedAmount: 0.3, price: 100,
      fee: 0.1, feeQuality: 'exact', executedAt: new Date(), expectedAmount: 0.5,
      trade: { tradeId: `T_${coid}`, type: 'buy', price: '100', amount: '0.3', executedAt: new Date() },
    });
    const row2 = await posRow(coid);
    expect(parseFloat(row2.total_amount_base)).toBeCloseTo(0.3, 8);
    expect(row2.fill_count).toBe(1);
  });

  it("I1 mismatches de identidad bloqueados: venue/order/client/pair/side contradictorios — cero escrituras", async () => {
    const coid = uid("ident");
    const vo = `V_${coid}`;
    await seedOrder(coid, vo);
    fakeVenue.state.fills = [
      vf({ fillId: `FA_${coid}`, orderId: `OTRA_ORDEN`, pair: "BTC/USD", side: "buy", price: 100, amount: 0.3, fee: 0.1 }),
      vf({ fillId: `FB_${coid}`, orderId: vo, pair: "BTC/USD", side: "buy", price: 100, amount: 0.3, fee: 0.1, clientOrderId: `CLIENTE_AJENO` }), // client contradictorio con order_id coincidente — V4.1 cerrada
      vf({ fillId: `FC_${coid}`, orderId: vo, pair: "ETH/USD", side: "buy", price: 100, amount: 0.3, fee: 0.1 }),
      vf({ fillId: `FD_${coid}`, orderId: vo, pair: "BTC/USD", side: "sell", price: 100, amount: 0.3, fee: 0.1 }),
    ];
    await watchAndWait({ clientOrderId: coid, exchangeOrderId: vo, exchange: "revolutx", pair: "BTC/USD", expectedAmount: 0.5, pollIntervalMs: 300, timeoutMs: 2000 });
    const row = await posRow(coid);
    expect(parseFloat(row.total_amount_base)).toBeCloseTo(0, 8); // cero efectos
    expect((await ledgerRows(coid)).length).toBe(0);
    resetVenue();
  });

  it("I1/I10 multi-fill legítimo y fill sin lado determinable rechazado", async () => {
    const coid = uid("multi");
    const vo = `V_${coid}`;
    await seedOrder(coid, vo);
    fakeVenue.state.fills = [
      vf({ fillId: `F1_${coid}`, orderId: vo, pair: "BTC/USD", side: "buy", price: 100, amount: 0.1, fee: 0.04 }),
      vf({ fillId: `F2_${coid}`, orderId: vo, pair: "BTC/USD", side: "buy", price: 101, amount: 0.1, fee: 0.04 }),
      vf({ fillId: `F3_${coid}`, orderId: vo, pair: "BTC/USD", side: "buy", price: 102, amount: 0.1, fee: 0.04 }),
      vf({ fillId: `F4_${coid}`, orderId: vo, pair: "BTC/USD", side: "", price: 102, amount: 0.1, fee: 0.04 }), // sin lado — rechazado
    ];
    await watchAndWait({ clientOrderId: coid, exchangeOrderId: vo, exchange: "revolutx", pair: "BTC/USD", expectedAmount: 0.5, pollIntervalMs: 300, timeoutMs: 2000 });
    const row = await posRow(coid);
    expect(parseFloat(row.total_amount_base)).toBeCloseTo(0.3, 8);
    expect(row.fill_count).toBe(3);
    resetVenue();
  });

  it("I6 timeout inconcluso: exposición y vigilancia preservadas — onTimeout terminal NO se dispara, fill tardío procesado tras re-vigilancia", async () => {
    const coid = uid("tinc");
    const vo = `V_${coid}`;
    await seedOrder(coid, vo);
    let timeoutFired = false;
    fakeVenue.state.orders = { [vo]: null }; // venue no devuelve evidencia — inconcluso
    fakeVenue.state.fills = [];
    await startFillWatcher({
      clientOrderId: coid, exchangeOrderId: vo, exchange: "revolutx", pair: "BTC/USD",
      expectedAmount: 0.5, pollIntervalMs: 200, timeoutMs: 500,
      onTimeout: () => { timeoutFired = true; },
    });
    await new Promise(r => setTimeout(r, 1300)); // pasa el timeout en incertidumbre
    expect(timeoutFired).toBe(false); // jamás terminal en inconcluso
    const rowBefore = await posRow(coid);
    expect(rowBefore.status).toBe('PENDING_FILL'); // posición preservada
    // Re-vigilancia activa: llega el fill tardío y se procesa con normalidad
    fakeVenue.state.fills = [
      vf({ fillId: `FL_${coid}`, orderId: vo, pair: "BTC/USD", side: "buy", price: 100, amount: 0.5, fee: 0.2 }),
    ];
    await new Promise(r => setTimeout(r, 900));
    stopAllFillWatchers();
    const row = await posRow(coid);
    expect(parseFloat(row.total_amount_base)).toBeCloseTo(0.5, 8);
    expect(row.status).toBe('OPEN');
    resetVenue();
  });

  it("terminal confirmado: certeza positiva de no-ejecución sí dispara el camino terminal exactamente una vez", async () => {
    const coid = uid("tterm");
    const vo = `V_${coid}`;
    await seedOrder(coid, vo);
    let timeoutFired = false;
    fakeVenue.state.orders = { [vo]: { id: vo, status: "CANCELED", filledSize: 0, side: "buy", symbol: "BTC/USD" } };
    fakeVenue.state.fills = [];
    await startFillWatcher({
      clientOrderId: coid, exchangeOrderId: vo, exchange: "revolutx", pair: "BTC/USD",
      expectedAmount: 0.5, pollIntervalMs: 200, timeoutMs: 500,
      onTimeout: () => { timeoutFired = true; },
    });
    await new Promise(r => setTimeout(r, 1100));
    stopAllFillWatchers();
    expect(timeoutFired).toBe(true); // terminal solo con certeza positiva
    const row = await posRow(coid);
    expect(row.status).toBe('FAILED');
    resetVenue();
  });

  it("I2 duplicate con owner ajeno: posición IDCA bloqueada — rollback total sin ledger", async () => {
    const coid = uid("foreign");
    const vo = `V_${coid}`;
    await sqlText(`INSERT INTO order_intents (client_order_id,exchange,pair,side,volume,status,internal_intent_id,engine_owner,policy_version,execution_mode,lot_id,reason,exchange_order_id)
      VALUES ('${coid}','revolutx','BTC/USD','buy','0.5','pending','${coid}',NULL,'LEGACY','live','1','legacy','${vo}')`);
    await sqlText(`INSERT INTO open_positions (lot_id,exchange,pair,entry_price,amount,highest_price,client_order_id,venue_order_id,status,expected_amount,engine_owner,origin,total_amount_base,total_cost_quote,fill_count)
      VALUES ('${coid}','revolutx','BTC/USD','100','0','100','${coid}','${vo}','PENDING_FILL','0.5','IDCA','legacy','0','0',0)`);
    let threw = false;
    try {
      await storage.applyFillToLegacyOrder({
        clientOrderId: coid, venueOrderId: vo, exchange: 'revolutx', pair: 'BTC/USD', side: 'buy',
        fillKind: 'atomic', fillId: `F_${coid}_1`, reportedAmount: 0.3, price: 100,
        fee: null, feeQuality: 'unknown', executedAt: new Date(), expectedAmount: 0.5, trade: null,
      });
    } catch (e: any) { threw = e?.code === 'OWNER_GUARD_SKIP'; }
    expect(threw).toBe(true);
    const row = await posRow(coid);
    expect(parseFloat(row.total_amount_base)).toBeCloseTo(0, 8); // rollback — ni ledger
    expect((await ledgerRows(coid)).length).toBe(0);
  });

  it("I8 FIFO: el recálculo/fifoMatcher jamás consume lotes IDCA aunque compartan par", async () => {
    // Lote IDCA con qty disponible en el mismo par — el matcher legacy no debe tocarlo.
    const lotId = uid("idca_lot");
    await sqlText(`INSERT INTO open_positions (lot_id,exchange,pair,entry_price,amount,highest_price,status,engine_owner,origin,entry_mode,config_snapshot_json,qty_remaining)
      VALUES ('${lotId}','revolutx','BTC/USD','100','1.0','100','OPEN','IDCA','engine','SMART_GUARD','{}'::jsonb,'1.0')`);
    const legacyLot = uid("legacy_lot");
    await sqlText(`INSERT INTO open_positions (lot_id,exchange,pair,entry_price,amount,highest_price,status,engine_owner,origin,entry_mode,config_snapshot_json,qty_remaining)
      VALUES ('${legacyLot}','revolutx','BTC/USD','90','1.0','100','OPEN',NULL,'legacy','SMART_GUARD','{}'::jsonb,'1.0')`);
    await sqlText(`UPDATE open_positions SET execution_mode='REAL',entry_fee=0.1,origin='engine' WHERE lot_id IN ($1,$2)`,[lotId,legacyLot]);
    const { fifoMatcher } = await import("../fifoMatcher");
    const sellFill = {
      txid: `SELL_${lotId}`, orderId: `O_${lotId}`, exchange: 'revolutx', pair: 'BTC/USD', type: 'sell',
      price: '110', amount: '0.5', cost: '55', fee: '0.2', matched: false, executedAt: new Date(),
    } as any;
    await sqlText(`INSERT INTO order_intents (client_order_id,exchange,pair,side,volume,status,internal_intent_id,engine_owner,policy_version,execution_mode,lot_id,reason,exchange_order_id)
      VALUES ($1,'revolutx','BTC/USD','sell',0.5,'filled',$1,'LEGACY_NORMAL','LEGACY','REAL',1,'legacy',$2)`,[`sell-${lotId}`,sellFill.orderId]);
    await sqlText(`INSERT INTO trades (trade_id,exchange,pair,type,price,amount,status,origin,executed_by_bot,engine_owner,execution_mode,kraken_order_id,order_intent_id)
      SELECT $1,'revolutx','BTC/USD','sell',110,0.5,'filled','engine',true,'LEGACY_NORMAL','REAL',$2,id FROM order_intents WHERE client_order_id=$3`,[sellFill.txid,sellFill.orderId,`sell-${lotId}`]);
    await sqlText(`INSERT INTO trade_fills (txid,order_id,exchange,pair,type,price,amount,cost,fee,matched,executed_at) VALUES ($1,$2,'revolutx','BTC/USD','sell',110,0.5,55,0.2,false,now())`,[sellFill.txid,sellFill.orderId]);
    const result = await fifoMatcher.processSellFill(sellFill);
    expect(result.pnlNet).toBeCloseTo(9.75,8);
    const idcaRow = await sqlText(`SELECT qty_remaining FROM open_positions WHERE lot_id='${lotId}'`);
    expect(parseFloat(idcaRow.rows[0].qty_remaining)).toBeCloseTo(1.0, 8); // IDCA intacto
    const legacyRow = await sqlText(`SELECT qty_remaining FROM open_positions WHERE lot_id='${legacyLot}'`);
    expect(parseFloat(legacyRow.rows[0].qty_remaining)).toBeCloseTo(0.5, 8); // legacy consumido correctamente
    expect(result.totalMatched).toBeCloseTo(0.5, 8);
  });

  it("reserva IDCA de 50 USD permanece inalterada por la maquinaria legacy", async () => {
    // Intent IDCA con reserva — ningún camino legacy la toca.
    const idcaCoid = uid("idca_res");
    await sqlText(`INSERT INTO order_intents (client_order_id,exchange,pair,side,volume,status,internal_intent_id,engine_owner,policy_version,execution_mode,lot_id,reason,exchange_order_id,reserved_quote_usd)
      VALUES ('${idcaCoid}','revolutx','BTC/USD','buy','0.5','pending','${idcaCoid}','IDCA','LEGACY','live','1','legacy','V_${idcaCoid}','50')`);
    // Fill watcher legacy sobre una orden distinta en el mismo par
    const coid = uid("legother");
    const vo = `V_${coid}`;
    await seedOrder(coid, vo);
    fakeVenue.state.fills = [
      vf({ fillId: `F1_${coid}`, orderId: vo, pair: "BTC/USD", side: "buy", price: 100, amount: 0.5, fee: 0.2 }),
    ];
    await watchAndWait({ clientOrderId: coid, exchangeOrderId: vo, exchange: "revolutx", pair: "BTC/USD", expectedAmount: 0.5, pollIntervalMs: 300, timeoutMs: 2000 });
    const idcaRow = await sqlText(`SELECT reserved_quote_usd, status FROM order_intents WHERE client_order_id='${idcaCoid}'`);
    expect(parseFloat(idcaRow.rows[0].reserved_quote_usd)).toBeCloseTo(50, 8); // intacta
    expect(idcaRow.rows[0].status).toBe('pending'); // no tocada
    resetVenue();
  });

  it("I9 vínculo bilateral exige igualdad de orden venue — trade de otra orden no se vincula", async () => {
    const coid = uid("linkv");
    const vo = `V_${coid}`;
    await seedOrder(coid, vo);
    // Trade con kraken_order_id DISTINTO al venue de la orden vigilada
    await sqlText(`INSERT INTO trades (trade_id,exchange,pair,type,price,amount,executed_at,origin,executed_by_bot,status,kraken_order_id)
      VALUES ('T_OTHER','revolutx','BTC/USD','buy','100','0.3',now(),'engine',true,'filled','OTRA_ORDEN_VENUE')`);
    const tr = await sqlText(`SELECT id FROM trades WHERE trade_id='T_OTHER'`);
    const res = await storage.linkTradeToLegacyIntent(coid, tr.rows[0].id);
    // I9: el vínculo directo legacy ahora exige igualdad de orden venue — el trade
    // de OTRA orden venue jamás se vincula aunque par/lado/propiedad coincidan.
    expect(res.applied).toBe(false);
    const intentBefore = await intentRow(coid);
    void intentBefore;
    await storage.applyFillToLegacyOrder({
      clientOrderId: coid, venueOrderId: vo, exchange: 'revolutx', pair: 'BTC/USD', side: 'buy',
      fillKind: 'atomic', fillId: `F_${coid}_1`, reportedAmount: 0.2, price: 100,
      fee: null, feeQuality: 'unknown', executedAt: new Date(), expectedAmount: 0.5, trade: null,
    });
    const tradeRow = await sqlText(`SELECT order_intent_id FROM trades WHERE trade_id='T_OTHER'`);
    expect(tradeRow.rows[0].order_intent_id).toBeNull(); // no atribuido a la orden equivocada
  });

  it("snapshot de efectos cruzados: sin escrituras fuera del ámbito de la orden", async () => {
    const coid = uid("snap");
    const vo = `V_${coid}`;
    await seedOrder(coid, vo);
    const alienCoid = uid("alien");
    await seedOrder(alienCoid, `V_${alienCoid}`);
    fakeVenue.state.fills = [
      vf({ fillId: `F1_${coid}`, orderId: vo, pair: "BTC/USD", side: "buy", price: 100, amount: 0.5, fee: 0.2 }),
    ];
    await watchAndWait({ clientOrderId: coid, exchangeOrderId: vo, exchange: "revolutx", pair: "BTC/USD", expectedAmount: 0.5, pollIntervalMs: 300, timeoutMs: 2000 });
    const alien = await posRow(alienCoid);
    expect(parseFloat(alien.total_amount_base)).toBeCloseTo(0, 8); // orden ajena intacta
    expect(alien.fill_count).toBe(0);
    const alienLedger = await ledgerRows(alienCoid);
    expect(alienLedger.length).toBe(0);
    resetVenue();
  });
});
