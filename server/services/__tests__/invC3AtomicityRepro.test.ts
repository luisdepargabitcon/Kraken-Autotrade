/**
 * INV-C3 REFINADO — orden TANGO B1-CIERRE §3: "fallo de segunda escritura tras
 * primera efectivamente ejecutada dentro de tx".
 *
 * RED (baseline 8f591713): el camino legacy aplica la mutación de posición y la
 * persistencia del trade como escrituras INDEPENDIENTES sin transacción. Si la
 * segunda falla tras ejecutarse la primera, queda estado parcial: posición
 * contabilizada sin trade ni evidencia completa. Este test reproduce esa secuencia
 * exacta con los métodos públicos del baseline y aserta el comportamiento correcto
 * (atomicidad: o todo o nada) — en baseline DEBE FALLAR demostrando la violación.
 *
 * GREEN (post-implementación): applyFillToLegacyOrder ejecuta todo en una tx —
 * el fallo de la escritura del trade produce rollback total y la posición queda
 * intacta; el reintento posterior aplica exactamente una vez.
 */
import os from "os";
import path from "path";
import { describe, expect, it, afterAll, beforeAll, vi } from "vitest";
import EmbeddedPostgres from "embedded-postgres";
import { Client, Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";

vi.mock("../botLogger", () => ({
  botLogger: { info: vi.fn(async () => {}), warn: vi.fn(async () => {}), error: vi.fn(async () => {}, ), critical: vi.fn(async () => {}) },
}));
vi.mock("../positionsWebSocket", () => ({
  positionsWs: { broadcastPositionUpdate: vi.fn(), broadcast: vi.fn(), emitFillReceived: vi.fn(), emitPositionUpdated: vi.fn() },
}));

const PORT = 26600 + ((process.pid + 551) % 7000);
let epg: EmbeddedPostgres;
let pool: Pool;
let storage: any;

async function sqlText(t: string, params?: any[]) { return pool.query(t, params); }

beforeAll(async () => {
  const dir = path.join(os.tmpdir(), `epg-invc3-${process.pid}-${Date.now()}`);
  epg = new EmbeddedPostgres({ databaseDir: dir, user: "invc3", password: "invc3", port: PORT, persistent: false, initdbFlags: ["--encoding=UTF8", "--locale=C"] });
  for (let attempt = 1; ; attempt++) {
    try { await epg.initialise(); break; } catch (e) {
      if (attempt >= 5) throw e;
      await new Promise(r => setTimeout(r, 1500 * attempt));
    }
  }
  await epg.start();
  process.env.DATABASE_URL = `postgresql://invc3:invc3@127.0.0.1:${PORT}/postgres`;
  pool = new Pool({ host: "127.0.0.1", port: PORT, user: "invc3", password: "invc3", database: "postgres", max: 6 });
  const db = drizzle(pool);
  void db;
  const { applyIdcaSchema, CANDIDATE_MIGRATIONS_ALL } = await import("../institutionalDca/__tests__/helpers/idcaPgliteDb");
  await applyIdcaSchema(sqlText, CANDIDATE_MIGRATIONS_ALL);
  const fs012 = await import("fs");
  await sqlText(fs012.readFileSync("db/migrations/012_order_intents_hybrid_guard.sql", "utf-8"));
  // Migración candidata 103 si existe en el árbol (post-implementación); en baseline no existe — tolerado.
  try {
    await sqlText(fs012.readFileSync("db/candidate-migrations/103_legacy_fill_ledger.sql", "utf-8"));
  } catch { /* baseline sin candidata — el GREEN la requiere */ }
  const { getTableColumns, getTableName } = await import("drizzle-orm");
  const schema = await import("@shared/schema");
  for (const table of [schema.trades, schema.openPositions, schema.tradeFills, schema.lotMatches]) {
    const cols = Object.values(getTableColumns(table)) as any[];
    const name = getTableName(table);
    const defs = cols.map(c => `"${c.name}" ${c.getSQLType()}`).join(",");
    await sqlText(`CREATE TABLE IF NOT EXISTS "${name}" (${defs})`);
  }
  // Restricción real de dedup de trades (migración 005) — fidelidad física.
  await sqlText(`CREATE UNIQUE INDEX IF NOT EXISTS trades_exchange_pair_trade_id_uq ON trades (exchange, pair, trade_id)`).catch(() => {});
  // Fidelidad de constraints de producción (schema.ts trades: price/amount NOT NULL) —
  // el harness drizzle no emite constraints; sin esto los fault-injection serían inertes.
  await sqlText(`ALTER TABLE trades ALTER COLUMN price SET NOT NULL`).catch(() => {});
  await sqlText(`ALTER TABLE trades ALTER COLUMN amount SET NOT NULL`).catch(() => {});
  const storageMod = await import("../../storage");
  storage = storageMod.storage;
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
  try {await epg.stop();}catch(e){failures.push(e);}
  if(failures.length)throw new AggregateError(failures,'B1 teardown failed');
}, 120_000);

let seq = 0;
function uid(p: string) { return `${p}_${++seq}_${Date.now() % 100000}`; }

async function seedOrder(clientOrderId: string, venueOrderId: string) {
  await sqlText(`INSERT INTO order_intents (client_order_id,exchange,pair,side,volume,status,internal_intent_id,engine_owner,policy_version,execution_mode,lot_id,reason,exchange_order_id)
    VALUES ('${clientOrderId}','revolutx','BTC/USD','buy','0.5','pending','${clientOrderId}',NULL,'LEGACY','live','1','legacy','${venueOrderId}')`);
  await sqlText(`INSERT INTO open_positions (lot_id,exchange,pair,entry_price,amount,highest_price,client_order_id,venue_order_id,status,expected_amount,engine_owner,origin,total_amount_base,total_cost_quote,fill_count)
    VALUES ('${clientOrderId}','revolutx','BTC/USD','100','0','100','${clientOrderId}','${venueOrderId}','PENDING_FILL','0.5',NULL,'legacy','0','0',0)`);
}

async function posRow(clientOrderId: string) {
  const r = await sqlText(`SELECT total_amount_base,total_cost_quote,fill_count,status FROM open_positions WHERE client_order_id='${clientOrderId}'`);
  return r.rows[0];
}

describe("INV-C3 refinado — atomicidad de la persistencia de fills", () => {
  it("fallo de la escritura del trade tras mutar la posición NO debe dejar estado parcial", async () => {
    const coid = uid("invc3r");
    const venueOrderId = `V_${coid}`;
    await seedOrder(coid, venueOrderId);

    if (typeof storage.applyFillToLegacyOrder === 'function') {
      // ══ GREEN post-implementación: todo en una tx — la segunda escritura falla,
      // rollback total. Simulamos el fallo rompiendo la tabla trades DENTRO del
      // camino: renombrar físicamente entre el cálculo y el commit no es inyectable
      // desde fuera, así que forzamos el fallo con un trade que viola NOT NULL
      // (type nulo vía casteo imposible) — la tx entera debe revertirse.
      let threw = false;
      try {
        await storage.applyFillToLegacyOrder({
          clientOrderId: coid,
          venueOrderId,
          exchange: 'revolutx',
          pair: 'BTC/USD',
          side: 'buy',
          fillKind: 'atomic',
          fillId: `F_${coid}_1`,
          reportedAmount: 0.3,
          price: 100,
          fee: 0.1,
          feeQuality: 'exact',
          executedAt: new Date(),
          expectedAmount: 0.5,
          // Trade defectuoso: amount NULL viola NOT NULL en la inserción — segunda
          // escritura falla tras la mutación de posición dentro de la misma tx.
          trade: { tradeId: `T_${coid}`, type: 'buy', price: '100', amount: null as any, executedAt: new Date() },
        });
      } catch { threw = true; }
      expect(threw).toBe(true);
      const row = await posRow(coid);
      // Invariante I3: rollback TOTAL — la posición no contabilizó nada.
      expect(parseFloat(row.total_amount_base)).toBeCloseTo(0, 8);
      expect(row.fill_count ?? 0).toBe(0);
      // El ledger tampoco registró el fill (rollback incluye la marca de aplicación).
      const led = await sqlText(`SELECT COUNT(*) AS c FROM legacy_fill_ledger WHERE client_order_id='${coid}'`).catch(() => ({ rows: [{ c: '0' }] }));
      expect(parseInt(led.rows[0].c, 10)).toBe(0);

      // Reintento con trade correcto: se aplica exactamente una vez.
      await storage.applyFillToLegacyOrder({
        clientOrderId: coid,
        venueOrderId,
        exchange: 'revolutx',
        pair: 'BTC/USD',
        side: 'buy',
        fillKind: 'atomic',
        fillId: `F_${coid}_1`,
        reportedAmount: 0.3,
        price: 100,
        fee: 0.1,
        feeQuality: 'exact',
        executedAt: new Date(),
        expectedAmount: 0.5,
        trade: { tradeId: `T_${coid}`, type: 'buy', price: '100', amount: '0.3', executedAt: new Date() },
      });
      const row2 = await posRow(coid);
      expect(parseFloat(row2.total_amount_base)).toBeCloseTo(0.3, 8);
      expect(row2.fill_count).toBe(1);
    } else {
      // ══ RED baseline: simular la secuencia exacta del watcher con los métodos
      // públicos del baseline: (1) mutación de posición — primera escritura efectiva;
      // (2) inserción del trade — segunda escritura que falla. Sin transacción,
      // la posición queda contabilizada sin trade: ESTADO PARCIAL.
      await storage.updatePositionWithFill(coid, {
        fillId: `F_${coid}_1`, price: 100, amount: 0.3, executedAt: new Date(),
      });
      // Segunda escritura falla (trades inaccesible). insertTradeIgnoreDuplicate
      // traga el error internamente (best-effort) — el fallo se detecta por EFECTO:
      // el trade jamás quedó persistido.
      await sqlText(`ALTER TABLE trades RENAME TO trades_broken`);
      try {
        await storage.insertTradeIgnoreDuplicate({
          tradeId: `F_${coid}_1`, exchange: 'revolutx', pair: 'BTC/USD', type: 'buy',
          price: '100', amount: '0.3', executedAt: new Date(), origin: 'engine',
          executedByBot: true, status: 'filled',
        } as any);
      } catch { /* trago igual que el watcher */ } finally {
        await sqlText(`ALTER TABLE trades_broken RENAME TO trades`);
      }
      const tradeRows = await sqlText(`SELECT COUNT(*) AS c FROM trades WHERE trade_id='F_${coid}_1'`);
      const tradePersisted = parseInt(tradeRows.rows[0].c, 10) > 0;
      expect(tradePersisted).toBe(false); // la segunda escritura efectivamente falló
      const row = await posRow(coid);
      // El invariante correcto exige ausencia de estado parcial — en baseline la
      // posición YA mutó (0.3 contabilizados) sin trade persistido: VIOLACIÓN DEMOSTRADA.
      expect(parseFloat(row.total_amount_base)).toBeCloseTo(0, 8);
    }
  });
});
