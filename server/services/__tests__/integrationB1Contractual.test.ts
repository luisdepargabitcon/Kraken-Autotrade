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
function resetVenue() { fakeVenue.state.orders = {}; fakeVenue.state.fills = []; }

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

async function setup(side = 'buy') {
  resetVenue();
  const id = uid('contract');
  const vo = `venue_${id}`;
  await seedOrder(id, vo, { side, reserved: '50', reqPrice: '100' });
  return { id, vo };
}

function observation(id: string, vo: string, patch: any = {}) {
  return {
    clientOrderId: id, venueOrderId: vo, exchange: 'revolutx', pair: 'BTC/USD', side: 'buy',
    fillKind: 'cumulative', fillId: `${vo}-fill`, reportedAmount: 0.3, price: 100,
    fee: 0.12, feeQuality: 'exact', executedAt: new Date('2026-12-14T00:00:00Z'), expectedAmount: 0.5,
    trade: { tradeId: patch.fillId ?? `${vo}-fill`, type: 'buy', price: '100', amount: '0.3', executedAt: new Date('2026-12-14T00:00:00Z') },
    ...patch,
  };
}

async function rejectedWithoutMutation(id: string, params: any) {
  const before = await posRow(id);
  let rejected = false;
  try {
    const r = await storage.applyFillToLegacyOrder(params);
    rejected = !['applied', 'already_applied', 'no_delta'].includes(r.outcome);
  } catch { rejected = true; }
  expect(rejected, 'conflicting evidence must not report applied or replay success').toBe(true);
  expect(await posRow(id)).toEqual(before);
}

async function snap(id: string) {
  return {
    position: await posRow(id), intent: await intentRow(id), ledger: await ledgerRows(id),
    trades: (await sqlText(`SELECT trade_id,order_intent_id,price,amount,engine_owner FROM trades WHERE order_intent_id=(SELECT id FROM order_intents WHERE client_order_id=$1) ORDER BY trade_id`, [id])).rows,
  };
}

describe('B1 contractual A — money, identity, concurrency and adoption', () => {
  it('A1 cumulative money 0.3/30 -> 0.5/54 and variable fees: delta trade is 0.2 @ 120', async () => {
    const { id, vo } = await setup();
    await storage.applyFillToLegacyOrder(observation(id, vo));
    await storage.applyFillToLegacyOrder(observation(id, vo, { reportedAmount: 0.5, price: 108, fee: 0.21 }));
    const row = await posRow(id);
    expect(Number(row.total_amount_base)).toBeCloseTo(0.5, 8);
    expect(Number(row.total_cost_quote)).toBeCloseTo(54, 8);
    expect(Number(row.entry_fee)).toBeCloseTo(0.21, 8);
    const tr = (await sqlText(`SELECT price,amount FROM trades WHERE trade_id LIKE $1 ORDER BY id`, [`${vo}-fill%`])).rows;
    expect(tr).toHaveLength(2);
    expect(Number(tr[1].amount)).toBeCloseTo(0.2, 8);
    expect(Number(tr[1].price)).toBeCloseTo(120, 8);
  });

  it('A2 late fee with unchanged amount adjusts once, including exact zero', async () => {
    const { id, vo } = await setup();
    await storage.applyFillToLegacyOrder(observation(id, vo, { fee: null, feeQuality: 'unknown' }));
    await storage.applyFillToLegacyOrder(observation(id, vo, { fee: 0, feeQuality: 'exact' }));
    expect((await storage.getLegacyOrderFillAggregate(id)).totalFee).toBe(0);
    await storage.applyFillToLegacyOrder(observation(id, vo, { fee: 0.25 }));
    await storage.applyFillToLegacyOrder(observation(id, vo, { fee: 0.25 }));
    const row = await posRow(id);
    expect(Number(row.total_amount_base)).toBeCloseTo(0.3, 8);
    expect(Number(row.entry_fee)).toBeCloseTo(0.25, 8);
    expect(row.fill_count).toBe(1);
  });

  it('A3 first cumulative observations concurrent: no nonexistent-row lock gap', async () => {
    const { id, vo } = await setup();
    await Promise.all(Array.from({ length: 6 }, () => storage.applyFillToLegacyOrder(observation(id, vo))));
    expect(Number((await posRow(id)).total_amount_base)).toBeCloseTo(0.3, 8);
    expect(Number((await posRow(id)).total_cost_quote)).toBeCloseTo(30, 8);
    expect((await posRow(id)).fill_count).toBe(1);
  });

  it.each(['atomic-to-cumulative', 'cumulative-to-atomic'])('A4 %s cannot add overlapping executions without common identity evidence', async (direction) => {
    const { id, vo } = await setup();
    const atomic = observation(id, vo, { fillKind: 'atomic', fillId: `real_${id}` });
    const cumulative = observation(id, vo);
    const [first, second] = direction === 'atomic-to-cumulative' ? [atomic, cumulative] : [cumulative, atomic];
    await storage.applyFillToLegacyOrder(first);
    await rejectedWithoutMutation(id, second);
  });

  it('A5 global venue execution claim cannot be assigned to a second intent', async () => {
    const a = await setup();
    const b = await setup();
    const fillId = `global_${a.id}`;
    await storage.applyFillToLegacyOrder(observation(a.id, a.vo, { fillKind: 'atomic', fillId, trade: null }));
    await rejectedWithoutMutation(b.id, observation(b.id, b.vo, { fillKind: 'atomic', fillId, trade: null }));
  });

  it('A6 same atomic fill ID with changed payload is not a successful replay', async () => {
    const { id, vo } = await setup();
    const p = observation(id, vo, { fillKind: 'atomic', fillId: `payload_${id}` });
    await storage.applyFillToLegacyOrder(p);
    await rejectedWithoutMutation(id, { ...p, price: 120 });
  });

  it('A7 pre-ledger partial position with ambiguous historical provenance blocks consumption and preserves reserve', async () => {
    const { id, vo } = await setup();
    await sqlText(`UPDATE open_positions SET total_amount_base=0.3,total_cost_quote=30,amount=0.3,fill_count=1 WHERE client_order_id=$1`, [id]);
    await rejectedWithoutMutation(id, observation(id, vo, { reportedAmount: 0.5, price: 108 }));
    expect((await ledgerRows(id)).length).toBe(0);
    expect(Number((await sqlText(`SELECT reserved_quote_usd FROM order_intents WHERE client_order_id=$1`, [id])).rows[0].reserved_quote_usd)).toBe(50);
  });

  it('A8 unknown fee in one execution must not be exposed as a known aggregate fee', async () => {
    const { id, vo } = await setup();
    await storage.applyFillToLegacyOrder(observation(id, vo, { fillKind: 'atomic', fillId: `known_${id}`, reportedAmount: 0.1 }));
    await storage.applyFillToLegacyOrder(observation(id, vo, { fillKind: 'atomic', fillId: `unknown_${id}`, reportedAmount: 0.1, fee: null, feeQuality: 'unknown' }));
    expect((await storage.getLegacyOrderFillAggregate(id)).totalFee).toBeNull();
    expect((await snap(id)).trades).toHaveLength(2);
    expect((await posRow(id)).entry_fee).toBeNull();
  });
});

describe('B1 contractual B — persisted identity, atomic bilateral attribution', () => {
  it.each(['exchange', 'pair', 'side', 'venueOrderId'])('B1 %s contradiction in direct writer rolls back every effect', async (field) => {
    const { id, vo } = await setup();
    const values: any = { exchange: 'kraken', pair: 'ETH/USD', side: 'sell', venueOrderId: 'foreign-order' };
    const before = await snap(id);
    await rejectedWithoutMutation(id, observation(id, vo, { [field]: values[field] }));
    expect(await snap(id)).toEqual(before);
  });

  it('B2 foreign duplicate trade rejects and rolls back ledger, position and both links', async () => {
    const { id, vo } = await setup();
    const tradeId = `foreign_${id}`;
    await sqlText(`INSERT INTO trades (trade_id,exchange,pair,type,price,amount,engine_owner) VALUES ($1,'revolutx','BTC/USD','buy',100,0.3,'IDCA')`, [tradeId]);
    const before = await snap(id);
    await rejectedWithoutMutation(id, observation(id, vo, { fillKind: 'atomic', fillId: tradeId, trade: { tradeId, type: 'buy', price: '100', amount: '0.3', executedAt: new Date() } }));
    expect(await snap(id)).toEqual(before);
    expect((await sqlText(`SELECT engine_owner,order_intent_id FROM trades WHERE trade_id=$1`, [tradeId])).rows[0]).toEqual({ engine_owner: 'IDCA', order_intent_id: null });
  });

  it('B3 committed result preserves typed position shape required by real consumers', async () => {
    const { id, vo } = await setup();
    const r = await storage.applyFillToLegacyOrder(observation(id, vo));
    expect(Number(r.position.averageEntryPrice)).toBeCloseTo(100, 8);
    expect(r.position.clientOrderId).toBe(id);
    expect(Number(r.position.totalAmountBase)).toBeCloseTo(0.3, 8);
  });

  it('B4 direct bilateral link without venue evidence must remain neutral', async () => {
    const { id } = await setup();
    const t = (await sqlText(`INSERT INTO trades (trade_id,exchange,pair,type,price,amount) VALUES ($1,'revolutx','BTC/USD','buy',100,0.3) RETURNING id`, [`neutral_${id}`])).rows[0];
    const before = await snap(id);
    expect((await storage.linkTradeToLegacyIntent(id, t.id)).applied).toBe(false);
    expect(await snap(id)).toEqual(before);
  });
});

describe('B1 contractual C — durable sales and FIFO provenance', () => {
  it('C1 committed SELL ingestion already persists trade or a durable resumable finalization state', async () => {
    const { id, vo } = await setup('sell');
    await sqlText(`DELETE FROM open_positions WHERE client_order_id=$1`, [id]);
    await storage.applyFillToLegacyOrder(observation(id, vo, { side: 'sell', fillKind: 'atomic', fillId: `sell_${id}`, reportedAmount: 0.5, trade: null }));
    const trades = (await sqlText(`SELECT id FROM trades WHERE order_intent_id=(SELECT id FROM order_intents WHERE client_order_id=$1)`, [id])).rows;
    const ledger = (await sqlText(`SELECT * FROM legacy_fill_ledger WHERE client_order_id=$1`, [id])).rows;
    expect(trades.length > 0 || ledger.some((r: any) => r.finalization_state === 'pending'), 'a crash at commit must not silently lose SELL finalization').toBe(true);
  });

  it('C2 unauthenticated sell cannot consume any legacy lot', async () => {
    const lot = uid('lot');
    await sqlText(`INSERT INTO open_positions (lot_id,exchange,pair,entry_price,amount,highest_price,status,engine_owner,origin,entry_mode,config_snapshot_json,qty_remaining) VALUES ($1,'revolutx','BTC/USD',90,1,100,'OPEN','LEGACY_NORMAL','engine','SMART_GUARD','{}',1)`, [lot]);
    const { fifoMatcher } = await import('../fifoMatcher');
    try {
      await fifoMatcher.processSellFill({ txid: `unauth_${lot}`, orderId: `foreign_${lot}`, exchange: 'revolutx', pair: 'BTC/USD', type: 'sell', price: '110', amount: '0.5', cost: '55', fee: '0.2', matched: false, executedAt: new Date() } as any);
    } catch {}
    const r = (await sqlText(`SELECT qty_remaining FROM open_positions WHERE lot_id=$1`, [lot])).rows[0];
    expect(Number(r.qty_remaining)).toBe(1);
  });
});

describe('B1 contractual C — crash recovery and late fee', () => {
  async function ownedLot() {
    const buy = await setup();
    await storage.applyFillToLegacyOrder(observation(buy.id, buy.vo, { fillKind: 'atomic', fillId: `buy_${buy.id}`, reportedAmount: 0.5, price: 90, fee: 0.1 }));
    await sqlText(`UPDATE open_positions SET entry_mode='SMART_GUARD',execution_mode='REAL',origin='engine',config_snapshot_json='{"entryFee":0.1}',qty_remaining=0.5,qty_filled=0 WHERE client_order_id=$1`, [buy.id]);
    return buy;
  }

  it('C3 restart after SELL ledger commit finalizes once, including replay after lot deletion and callbacks', async () => {
    const lot = await ownedLot();
    const { id, vo } = await setup('sell');
    await sqlText(`DELETE FROM open_positions WHERE client_order_id=$1`, [id]);
    const p = observation(id, vo, { side: 'sell', fillKind: 'atomic', fillId: `crash_${id}`, reportedAmount: 0.5, price: 110, fee: 0.2, trade: null });
    await storage.applyFillToLegacyOrder(p);
    expect((await sqlText(`SELECT finalization_state FROM legacy_fill_ledger WHERE client_order_id=$1`, [id])).rows[0].finalization_state).toBe('pending');
    let callbacks = 0;
    const cfg = { clientOrderId: id, exchangeOrderId: vo, exchange: 'revolutx', pair: 'BTC/USD', expectedAmount: 0.5, pollIntervalMs: 50, timeoutMs: 500, onSellCompleted: (summary: any) => {
      expect(summary.totalAmount).toBe(0.5);
      expect(summary.feeUsd).toBe(0.2);
      expect(summary.pnlUsd).toBeCloseTo(9.7, 8);
      callbacks++;
    } };
    await watchAndWait(cfg, 150);
    expect(callbacks).toBe(1);
    expect((await sqlText(`SELECT * FROM open_positions WHERE client_order_id=$1`, [lot.id])).rows).toHaveLength(0);
    expect((await sqlText(`SELECT * FROM lot_matches WHERE sell_fill_txid=$1`, [vo])).rows).toHaveLength(1);
    await storage.applyFillToLegacyOrder(p);
    await watchAndWait(cfg, 150);
    expect(callbacks).toBe(1);
    expect((await sqlText(`SELECT * FROM trades WHERE kraken_order_id=$1`, [vo])).rows).toHaveLength(1);
    expect((await sqlText(`SELECT SUM(matched_qty) AS qty FROM lot_matches WHERE sell_fill_txid=$1`, [vo])).rows[0].qty).toBe('0.50000000');
  });

  it('C4 unknown fee prevents finalization; late actual fee and revision change PnL without consuming again', async () => {
    await ownedLot();
    const { id, vo } = await setup('sell');
    await sqlText(`DELETE FROM open_positions WHERE client_order_id=$1`, [id]);
    const p = observation(id, vo, { side: 'sell', reportedAmount: 0.5, price: 110, fee: null, feeQuality: 'unknown', trade: null });
    await storage.applyFillToLegacyOrder(p);
    expect((await storage.finalizeLegacySell(id)).ready).toBe(false);
    await storage.applyFillToLegacyOrder({ ...p, fee: 0.2, feeQuality: 'exact' });
    expect((await storage.finalizeLegacySell(id)).ready).toBe(true);
    await storage.applyFillToLegacyOrder({ ...p, fee: 0.4, feeQuality: 'exact' });
    const revised = await storage.finalizeLegacySell(id);
    expect(revised.ready).toBe(true);
    expect(revised.summary.pnlUsd).toBeCloseTo(9.5, 8);
    expect((await sqlText(`SELECT COUNT(*)::int AS n,SUM(matched_qty) AS qty FROM lot_matches WHERE sell_fill_txid=$1`, [vo])).rows[0]).toEqual({ n: 1, qty: '0.50000000' });
  });
});

describe('B1 contractual D — only authenticated explicit terminal evidence releases reserve', () => {
  it.each(['OPEN', 'ARBITRARY', 'CANCELED-without-amount'])('D1 %s is not authenticated zero-execution terminal proof', async (state) => {
    const { id, vo } = await setup();
    const status = state === 'CANCELED-without-amount' ? 'CANCELED' : state;
    fakeVenue.state.orders[vo] = { id: vo, status, ...(state === 'CANCELED-without-amount' ? {} : { filledSize: 0 }), side: 'buy', symbol: 'BTC/USD' };
    let terminalCallbacks = 0;
    await watchAndWait({ clientOrderId: id, exchangeOrderId: vo, exchange: 'revolutx', pair: 'BTC/USD', expectedAmount: 0.5, pollIntervalMs: 30, timeoutMs: 100, onTimeout: () => { terminalCallbacks++; } }, 350);
    expect(terminalCallbacks).toBe(0);
    expect((await posRow(id)).status).toBe('PENDING_FILL');
  });

  it('D2 99% execution without terminal evidence cannot close the live order', async () => {
    const { id, vo } = await setup();
    const r = await storage.applyFillToLegacyOrder(observation(id, vo, { reportedAmount: 0.495 }));
    expect(r.complete).toBe(false);
    expect((await posRow(id)).status).toBe('PENDING_FILL');
    expect((await intentRow(id)).status).not.toBe('filled');
  });
});



describe('B1 contractual — historical evidence and real exposure consumer', () => {
  it('A9 proven pre-ledger fill is adopted atomically without applying its quantity or cost twice', async () => {
    const {id,vo}=await setup();
    const fillId=`historical_${id}`;
    await sqlText(`UPDATE open_positions SET total_amount_base=0.3,total_cost_quote=30,amount=0.3,entry_fee=0.12,fill_count=1 WHERE client_order_id=$1`,[id]);
    await sqlText(`UPDATE order_intents SET fill_volume=0.3,fill_price=100,fee_usd=0.12 WHERE client_order_id=$1`,[id]);
    await sqlText(`INSERT INTO trades (trade_id,exchange,pair,type,price,amount,status,origin,executed_by_bot,engine_owner,execution_mode,order_intent_id) SELECT $2,'revolutx','BTC/USD','buy',100,0.3,'filled','engine',true,'LEGACY_NORMAL','REAL',id FROM order_intents WHERE client_order_id=$1`,[id,fillId]);
    await sqlText(`INSERT INTO trade_fills (txid,order_id,exchange,pair,type,price,amount,cost,fee,matched,executed_at) VALUES ($1,$2,'revolutx','BTC/USD','buy',100,0.3,30,0.12,false,now())`,[fillId,vo]);
    const p=observation(id,vo,{reportedAmount:0.5,price:108,fee:0.21});
    await storage.applyFillToLegacyOrder(p);
    const before=await snap(id);
    expect(Number(before.position.total_amount_base)).toBe(0.5);
    expect(Number(before.position.total_cost_quote)).toBe(54);
    expect(Number(before.position.entry_fee)).toBe(0.21);
    await storage.applyFillToLegacyOrder(p);
    expect(await snap(id)).toEqual(before);
  });

  it('D3 partial cancellation transfers committed reserve through the real TradingEngine consumer and recovers idempotently', async () => {
    const {id,vo}=await setup();
    await sqlText(`UPDATE open_positions SET execution_mode='REAL',entry_strategy_id='momentum_cycle',entry_signal_tf='cycle',opened_at=now(),config_snapshot_json='{}',entry_mode='SMART_GUARD' WHERE client_order_id=$1`,[id]);
    await storage.applyFillToLegacyOrder(observation(id,vo,{fillKind:'atomic',fillId:`partial_${id}`,reportedAmount:0.3,fee:0.12}));
    const {TradingEngine}=await import('../tradingEngine');
    const engine:any=Object.create(TradingEngine.prototype);
    engine.openPositions=new Map();engine.pendingFillExposure=new Map();engine.pendingFillRecoveryUncertain=new Set();engine.dryRunMode=false;
    engine.addPendingExposure(id,'BTC/USD',50);
    fakeVenue.state.orders[vo]={id:vo,status:'CANCELED',filledSize:0.3,averagePrice:100,executedValue:30,side:'buy',symbol:'BTC/USD'};
    let delivered=0;
    const cfg={clientOrderId:id,exchangeOrderId:vo,exchange:'revolutx',pair:'BTC/USD',expectedAmount:0.5,pollIntervalMs:40,timeoutMs:120,
      onPositionOpen:async(position:any)=>{await engine.settlePendingFillExposure(id,id,position);delivered++;}};
    await watchAndWait(cfg,400);
    expect(delivered).toBe(1);
    expect(engine.pendingFillExposure.size).toBe(0);
    expect(engine.pendingFillRecoveryUncertain.size).toBe(0);
    expect(engine.calculateTotalExposure()).toBe(30);
    expect(engine.openPositions.get(id).amount).toBe(0.3);
    expect(Number((await sqlText(`SELECT reserved_quote_usd FROM order_intents WHERE client_order_id=$1`,[id])).rows[0].reserved_quote_usd)).toBe(0);
    await watchAndWait(cfg,150);
    expect(delivered).toBe(1);
    expect(engine.calculateTotalExposure()).toBe(30);
  });
});


describe('B1 TANGO ciclo contable completo', () => {
  it('TANGO ciclo BUY 1@100 fee1, SELL0.4@120, fee2, restart replay, SELL0.6@130, fee3 after deletion', async () => {
    const buy=uid('tango_buy'), buyVenue=`venue_${buy}`, pair='LTC/USD';
    await seedOrder(buy,buyVenue,{volume:'1',reserved:'100',reqPrice:'100'});
    await sqlText(`UPDATE order_intents SET pair=$2,engine_owner='LEGACY_NORMAL' WHERE client_order_id=$1`,[buy,pair]);
    await sqlText(`UPDATE open_positions SET pair=$2,engine_owner='LEGACY_NORMAL',origin='engine',execution_mode='REAL',entry_mode='SMART_GUARD',entry_strategy_id='momentum_cycle',entry_signal_tf='cycle',config_snapshot_json='{"entryFee":1}',opened_at=now() WHERE client_order_id=$1`,[buy,pair]);
    const purchase=observation(buy,buyVenue,{pair,fillKind:'atomic',fillId:`physical_${buy}`,reportedAmount:1,expectedAmount:1,price:100,fee:1});
    await storage.applyFillToLegacyOrder(purchase);
    const makeEngine=async()=>{
      const {TradingEngine}=await import('../tradingEngine');const e:any=Object.create(TradingEngine.prototype);
      e.openPositions=new Map();e.pendingFillExposure=new Map();e.pendingFillRecoveryUncertain=new Set();e.dryRunMode=false;e.getTradingExchangeType=()=> 'revolutx';return e;
    };
    let engine=await makeEngine();engine.addPendingExposure(buy,pair,100);
    let buyCallbacks=0, firstCallbacks=0, secondCallbacks=0;
    const buyCfg={clientOrderId:buy,exchangeOrderId:buyVenue,exchange:'revolutx',pair,expectedAmount:1,pollIntervalMs:30,timeoutMs:1000,onPositionOpen:async(position:any)=>{await engine.settlePendingFillExposure(buy,buy,position);buyCallbacks++;}};
    await watchAndWait(buyCfg,120);await drainFillWatchers();
    expect(buyCallbacks).toBe(1);
    expect(Number((await sqlText(`SELECT reserved_quote_usd FROM order_intents WHERE client_order_id=$1`,[buy])).rows[0].reserved_quote_usd)).toBe(0);
    const sale=async(quantity:number,price:number,fee:number,onSellCompleted:()=>void)=>{
      const id=uid('tango_sell'),vo=`venue_${id}`;
      await seedOrder(id,vo,{side:'sell',volume:String(quantity),reserved:'0',reqPrice:String(price)});
      await sqlText(`UPDATE order_intents SET pair=$2,engine_owner='LEGACY_NORMAL' WHERE client_order_id=$1`,[id,pair]);
      await sqlText(`DELETE FROM open_positions WHERE client_order_id=$1`,[id]);
      const p=observation(id,vo,{pair,side:'sell',fillKind:'atomic',fillId:`physical_${id}`,reportedAmount:quantity,expectedAmount:quantity,price,fee,trade:null});
      await storage.applyFillToLegacyOrder(p);
      const cfg={clientOrderId:id,exchangeOrderId:vo,exchange:'revolutx',pair,expectedAmount:quantity,pollIntervalMs:30,timeoutMs:1000,onSellCompleted:async()=>{await engine.settleLegacySellExposure(id);onSellCompleted();}};
      await watchAndWait(cfg,120);await drainFillWatchers();
      return {id,vo,p,cfg};
    };
    const pnl=async(vo:string)=>Number((await sqlText(`SELECT realized_pnl_usd FROM trades WHERE kraken_order_id=$1`,[vo])).rows[0]?.realized_pnl_usd);
    const lot=async()=> (await sqlText(`SELECT * FROM open_positions WHERE client_order_id=$1`,[buy])).rows[0];
    const assigned=async()=>Number((await sqlText(`SELECT SUM(buy_fee_allocated) AS fee FROM lot_matches WHERE lot_id=$1`,[buy])).rows[0].fee);
    const deliverCommission=async(fee:number)=>{
      fakeVenue.state.orders[buyVenue]={id:buyVenue,clientOrderId:buy,symbol:pair,side:'buy',status:'FILLED',filledSize:1,averagePrice:100,createdAt:purchase.executedAt};
      fakeVenue.state.fills=[{fill_id:`physical_${buy}`,order_id:buyVenue,symbol:pair.replace('/','-'),side:'buy',price:'100',quantity:'1',fee:String(fee),created_at:purchase.executedAt.toISOString()}];
      await startFillWatcher(buyCfg);const module=await import('../FillWatcher');
      for(let attempt=0;attempt<60&&module.getActiveWatcherCount()>0;attempt++)await new Promise(r=>setTimeout(r,20));
      const remaining=module.getActiveWatcherCount();await drainFillWatchers();
      expect(remaining,'terminal replay must stop without reviving the lot').toBe(0);
    };
    const first=await sale(0.4,120,0.48,()=>{firstCallbacks++;});
    expect(firstCallbacks).toBe(1);expect(await pnl(first.vo)).toBeCloseTo(7.12,8);
    expect.soft(Number((await lot())?.amount)).toBeCloseTo(0.6,8);
    expect.soft(Number((await lot())?.qty_remaining)).toBeCloseTo(0.6,8);
    expect.soft(Number((await lot())?.entry_fee)).toBeCloseTo(0.6,8);
    expect(await assigned()).toBeCloseTo(0.4,8);
    expect(engine.calculatePairExposure(pair)).toBe(60);expect(engine.pendingFillExposure.size).toBe(0);
    await deliverCommission(2);
    expect.soft(Number((await lot())?.amount)).toBeCloseTo(0.6,8);
    expect.soft(Number((await lot())?.entry_fee)).toBeCloseTo(1.2,8);
    expect.soft(await assigned()).toBeCloseTo(0.8,8);
    expect.soft(await pnl(first.vo)).toBeCloseTo(6.72,8);
    expect.soft(Number((await lot())?.amount)*Number((await lot())?.entry_price)).toBeCloseTo(60,8);
    await drainFillWatchers();await (await import('../../db')).pool.end();vi.resetModules();
    storage=(await import('../../storage')).storage;
    const fw=await import('../FillWatcher');startFillWatcher=fw.startFillWatcher;stopAllFillWatchers=fw.stopAllFillWatchers;drainFillWatchers=fw.drainFillWatchers;
    engine=await makeEngine();await engine.loadOpenPositionsFromDB();
    expect(engine.openPositions.get(buy)?.amount).toBe(0.6);expect(engine.calculatePairExposure(pair)).toBe(60);
    await storage.applyFillToLegacyOrder({...purchase,fee:2});
    await watchAndWait(buyCfg,100);await drainFillWatchers();
    await watchAndWait(first.cfg,100);await drainFillWatchers();
    expect(buyCallbacks).toBe(1);expect(firstCallbacks).toBe(1);
    const second=await sale(0.6,130,0.78,()=>{secondCallbacks++;});
    expect(secondCallbacks).toBe(1);expect(await lot()).toBeUndefined();expect(engine.calculatePairExposure(pair)).toBe(0);
    expect.soft(await pnl(second.vo)).toBeCloseTo(16.02,8);
    expect.soft(await pnl(first.vo)+await pnl(second.vo)).toBeCloseTo(22.74,8);
    await deliverCommission(3);
    expect(await lot()).toBeUndefined();
    expect.soft(await assigned()).toBeCloseTo(3,8);
    expect.soft(await pnl(first.vo)).toBeCloseTo(6.32,8);
    expect.soft(await pnl(second.vo)).toBeCloseTo(15.42,8);
    expect.soft(await pnl(first.vo)+await pnl(second.vo)).toBeCloseTo(21.74,8);
    await storage.applyFillToLegacyOrder({...purchase,fee:3});
    await watchAndWait(first.cfg,100);await drainFillWatchers();await watchAndWait(second.cfg,100);await drainFillWatchers();
    expect(firstCallbacks).toBe(1);expect(secondCallbacks).toBe(1);expect(buyCallbacks).toBe(1);
    expect(await lot()).toBeUndefined();
    const canonical=await storage.getLegacyOrderFillAggregate(buy);
    expect(canonical.totalAmount).toBe(1);expect(canonical.totalCost).toBe(100);expect(canonical.totalFee).toBe(3);
    expect((await sqlText(`SELECT COUNT(*)::int AS n,SUM(matched_qty) AS quantity FROM lot_matches WHERE lot_id=$1`,[buy])).rows[0]).toEqual({n:2,quantity:'1.00000000'});
    await sqlText(`UPDATE legacy_fill_ledger SET callback_delivered_at=NULL WHERE client_order_id=$1`,[buy]);
    await sqlText(`UPDATE order_intents SET reserved_quote_usd=100 WHERE client_order_id=$1`,[buy]);
    engine=await makeEngine();await engine.loadOpenPositionsFromDB();await engine.recoverPendingFillPositionsFromDB();
    for(let attempt=0;attempt<250;attempt++){
      const row=(await sqlText(`SELECT reserved_quote_usd FROM order_intents WHERE client_order_id=$1`,[buy])).rows[0];
      if(Number(row.reserved_quote_usd)===0&&!engine.pendingFillExposure.has(buy))break;
      await new Promise(r=>setTimeout(r,20));
    }
    await drainFillWatchers();
    expect(Number((await sqlText(`SELECT reserved_quote_usd FROM order_intents WHERE client_order_id=$1`,[buy])).rows[0].reserved_quote_usd)).toBe(0);
    expect(engine.pendingFillExposure.has(buy)).toBe(false);expect(engine.pendingFillRecoveryUncertain.has(buy)).toBe(false);
    expect(engine.openPositions.has(buy)).toBe(false);expect(engine.calculatePairExposure(pair)).toBe(0);
    const ack=(await sqlText(`SELECT callback_delivered_at FROM legacy_fill_ledger WHERE client_order_id=$1`,[buy])).rows[0].callback_delivered_at;expect(ack).toBeTruthy();
    await engine.recoverPendingFillPositionsFromDB();await new Promise(r=>setTimeout(r,120));await drainFillWatchers();
    expect((await sqlText(`SELECT callback_delivered_at FROM legacy_fill_ledger WHERE client_order_id=$1`,[buy])).rows[0].callback_delivered_at).toEqual(ack);
    expect(await lot()).toBeUndefined();expect(await pnl(first.vo)+await pnl(second.vo)).toBeCloseTo(21.74,8);
  },30000);
});


describe('B1 ciclo — fee desconocida, cero real y concurrencia',()=>{
  it('unknown stays pending, exact zero unblocks, concurrent fee and remaining SELL reconcile without duplicate submission',async()=>{
    const buy=uid('unknown_buy'),venue=`venue_${buy}`,pair='DOGE/USD';
    await seedOrder(buy,venue,{volume:'1'});
    await sqlText(`UPDATE order_intents SET pair=$2 WHERE client_order_id=$1`,[buy,pair]);
    await sqlText(`UPDATE open_positions SET pair=$2,origin='engine',execution_mode='REAL',entry_mode='SMART_GUARD',config_snapshot_json='{"entryFee":0}',opened_at=now() WHERE client_order_id=$1`,[buy,pair]);
    const purchase=observation(buy,venue,{pair,fillKind:'cumulative',fillId:`physical_${buy}`,reportedAmount:1,expectedAmount:1,price:100,fee:null,feeQuality:'unknown'});
    await storage.applyFillToLegacyOrder(purchase);expect((await storage.getLegacyOrderFillAggregate(buy)).totalFee).toBeNull();
    const ids=[uid('submitted_sell'),uid('duplicate_sell')];
    const submitted=await Promise.allSettled(ids.map(id=>storage.createLegacySellOrderIntent({clientOrderId:id,internalIntentId:id,exchange:'revolutx',pair,side:'sell',volume:'0.4',status:'pending',executionMode:'REAL',policyVersion:'LEGACY'})));
    expect(submitted.filter(r=>r.status==='fulfilled')).toHaveLength(1);expect(submitted.filter(r=>r.status==='rejected')).toHaveLength(1);
    const first=(submitted.find(r=>r.status==='fulfilled') as PromiseFulfilledResult<any>).value;
    const sellVenue=`venue_${first.clientOrderId}`;
    await storage.updateOrderIntentStatus(first.clientOrderId,'accepted',sellVenue);
    await storage.applyFillToLegacyOrder(observation(first.clientOrderId,sellVenue,{pair,side:'sell',fillKind:'atomic',fillId:`physical_${first.clientOrderId}`,reportedAmount:0.4,expectedAmount:0.4,price:120,fee:0.48,trade:null}));
    expect((await storage.finalizeLegacySell(first.clientOrderId)).ready).toBe(false);
    expect((await sqlText(`SELECT realized_pnl_usd FROM trades WHERE kraken_order_id=$1`,[sellVenue])).rows[0].realized_pnl_usd).toBeNull();
    fakeVenue.state.orders[venue]={id:venue,clientOrderId:buy,symbol:pair,side:'buy',status:'FILLED',filledSize:1,averagePrice:100,createdAt:purchase.executedAt};
    fakeVenue.state.fills=[{fill_id:`physical_${buy}`,order_id:venue,symbol:pair,side:'buy',price:'100',quantity:'1',fee:'0',created_at:purchase.executedAt.toISOString()}];
    await watchAndWait({clientOrderId:buy,exchangeOrderId:venue,exchange:'revolutx',pair,expectedAmount:1,pollIntervalMs:30,timeoutMs:1000},180);await drainFillWatchers();
    expect((await storage.getLegacyOrderFillAggregate(buy)).fillCount).toBe(1);
    expect((await storage.getLegacyOrderFillAggregate(buy)).fillKind).toBe('cumulative');
    expect((await storage.getLegacyOrderFillAggregate(buy)).totalFee).toBe(0);
    const zero=await storage.finalizeLegacySell(first.clientOrderId);expect(zero.ready).toBe(true);expect(zero.summary.pnlUsd).toBeCloseTo(7.52,8);
    await storage.acknowledgeLegacySellCallback(first.clientOrderId);
    await Promise.all([1,2,3].map(()=>storage.applyFillToLegacyOrder({...purchase,fee:2,feeQuality:'exact'})));
    const secondId=uid('remaining_sell'),secondVenue=`venue_${secondId}`;
    await storage.createLegacySellOrderIntent({clientOrderId:secondId,internalIntentId:secondId,exchange:'revolutx',pair,side:'sell',volume:'0.6',status:'pending',executionMode:'REAL',policyVersion:'LEGACY'});
    await storage.updateOrderIntentStatus(secondId,'accepted',secondVenue);
    await Promise.all([
      storage.applyFillToLegacyOrder({...purchase,fee:3,feeQuality:'exact'}),
      (async()=>{await storage.applyFillToLegacyOrder(observation(secondId,secondVenue,{pair,side:'sell',fillKind:'atomic',fillId:`physical_${secondId}`,reportedAmount:0.6,expectedAmount:0.6,price:130,fee:0.78,trade:null}));expect((await storage.finalizeLegacySell(secondId)).ready).toBe(true);})(),
    ]);
    const pnls=(await sqlText(`SELECT realized_pnl_usd FROM trades WHERE kraken_order_id=ANY($1) ORDER BY price`,[[sellVenue,secondVenue]])).rows.map(r=>Number(r.realized_pnl_usd));
    expect(pnls).toEqual([6.32,15.42]);expect((await sqlText(`SELECT COUNT(*)::int AS n FROM open_positions WHERE client_order_id=$1`,[buy])).rows[0].n).toBe(0);
    expect((await storage.getLegacyOrderFillAggregate(buy)).totalAmount).toBe(1);
  },30000);
});
