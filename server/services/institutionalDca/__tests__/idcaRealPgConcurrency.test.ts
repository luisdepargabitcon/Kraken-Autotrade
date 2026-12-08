// TANGO-5 (7338566611): PGlite serializa todo en UNA conexión — no puede
// reproducir la concurrencia real SPOT↔GRID↔IDCA sobre el capital de la cuenta.
// Este test levanta un PostgreSQL 18 REAL desechable (embedded-postgres, binario
// nativo, datos en directorio temporal eliminado al terminar) y compite desde
// VARIAS conexiones simultáneas:
//   A) dos compras IDCA concurrentes por el mismo cap → exactamente una reserva;
//   B) exposición cross-motor: reservas SPOT/GRID pendientes reducen el cap IDCA;
//   C) aplicación atómica del mismo fill desde dos conexiones → no duplica.
// Usa el SQL REAL de las migraciones (007/087/019/020/033/038/042).
import fs from "fs";
import path from "path";
import os from "os";
import { describe, expect, it, afterAll, beforeAll } from "vitest";
import EmbeddedPostgres from "embedded-postgres";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { applyReconciledOutcomeAtomic } from "../IdcaLiveAtomicApply";
import { insertIntentWithReservation, computePendingExposure } from "../IdcaLiveReservations";
import { recordCycleObservation } from "../IdcaCycleTrace";

function mig(name: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), "db/migrations", name), "utf8").split(String.fromCharCode(13)).join("");
}

function strip(sqlText: string, patterns: RegExp[]): string {
  let out = sqlText;
  for (const re of patterns) out = out.replace(re, "");
  return out;
}

let epg: EmbeddedPostgres;
let pool: Pool;
let db: any;
const PORT = 20000 + (process.pid % 20000);

async function execSchema(dbInstance: any) {
  await dbInstance.execute(sql.raw(strip(mig("007_order_intents.sql"), [/ALTER TABLE trades[\s\S]*?;/g, /CREATE INDEX IF NOT EXISTS idx_trades[\s\S]*?;/g, /COMMENT ON COLUMN trades[\s\S]*?;/g, /COMMENT ON TABLE trades[\s\S]*?;/g])));
  await dbInstance.execute(sql.raw(strip(mig("087_spot_order_intents_provenance.sql"), [/ALTER TABLE bot_config[\s\S]*?;/g, /COMMENT ON[\s\S]*?;/g])));
  const m019 = mig("019_institutional_dca.sql");
  const extractTable = (name: string): string => {
    const lines = m019.split(String.fromCharCode(10));
    const out: string[] = [];
    let inside = false;
    for (const line of lines) {
      if (!inside && line.startsWith(`CREATE TABLE IF NOT EXISTS ${name} `)) inside = true;
      if (inside) {
        out.push(line);
        if (line.trim() === ");") break;
      }
    }
    if (out.length === 0) throw new Error(`table ${name} not found in migration 019`);
    return out.join(String.fromCharCode(10));
  };
  for (const t of ["institutional_dca_cycles", "institutional_dca_orders", "institutional_dca_events"]) {
    await dbInstance.execute(sql.raw(extractTable(t)));
  }
  await dbInstance.execute(sql.raw(mig("020_idca_human_messages.sql")));
  await dbInstance.execute(sql.raw(strip(mig("033_idca_exit_instructions.sql"), [/COMMENT ON[\s\S]*?;/g])));
  await dbInstance.execute(sql.raw(strip(mig("038_idca_execution_traceability.sql"), [/UPDATE institutional_dca_orders[\s\S]*?;/g, /CREATE INDEX[\s\S]*?;/g, /COMMENT ON[\s\S]*?;/g])));
  await dbInstance.execute(sql.raw(strip(mig("042_idca_order_fee_tracking.sql"), [/COMMENT ON[\s\S]*?;/g])));
  await dbInstance.execute(sql.raw(mig("098_idca_cycle_trace.sql")));
  await dbInstance.execute(sql.raw(fs.readFileSync(path.resolve(process.cwd(), "db/candidate-migrations", "100_idca_writer_provenance.sql"), "utf8").split(String.fromCharCode(13)).join("")));
}

beforeAll(async () => {
  const dir = path.join(os.tmpdir(), `epg-tango5-${process.pid}-${Date.now()}`);
  epg = new EmbeddedPostgres({
    databaseDir: dir,
    user: "tango5", password: "tango5", port: PORT, persistent: false,
    initdbFlags: ["--encoding=UTF8", "--locale=C"],
  });
  // embedded-postgres initdb can collide when several disposable clusters boot
  // at once (infrastructure only): retry the bootstrap, never the assertions.
  for (let attempt = 1; ; attempt++) {
    try { await epg.initialise(); break; } catch (e) {
      if (attempt >= 5) throw e;
      await new Promise(r => setTimeout(r, 1500 * attempt));
    }
  }
  await epg.start();
  const boot = epg.getPgClient("postgres", "127.0.0.1");
  await boot.connect();
  await boot.end();
  pool = new Pool({ host: "127.0.0.1", port: PORT, user: "tango5", password: "tango5", database: "postgres", max: 8 });
  db = drizzle(pool);
  await execSchema(db);
}, 240_000);

afterAll(async () => {
  try { await pool.end(); } catch { /* noop */ }
  try { await epg.stop(); } catch { /* noop */ }
}, 120_000);

function buyParams(clientOrderId: string, reserved: number, cap: number) {
  return {
    clientOrderId,
    internalIntentId: clientOrderId,
    pair: "BTC/USD",
    side: "buy" as const,
    volume: 0.01,
    executionMode: "live",
    lotId: "900",
    encodedReason: 'IDCA_META:{"reason":"tango5"}',
    reservedQuoteUsd: reserved,
    availableQuoteCapUsd: cap,
  };
}

describe("TANGO-5: concurrencia real multiconexión en PostgreSQL desechable", () => {
  it("A) dos compras IDCA concurrentes por el mismo cap: exactamente una reserva, sin sobreasignación", async () => {
    // cap 1000 USD; cada compra intenta reservar 800 — ambas no caben (1600 > 1000).
    // PGlite ejecuta esto en serie en una conexión y no prueba nada; aquí compiten
    // de verdad en conexiones separadas del pool.
    const [r1, r2] = await Promise.all([
      insertIntentWithReservation(buyParams("cc-a1", 800, 1000), db),
      insertIntentWithReservation(buyParams("cc-a2", 800, 1000), db),
    ]);
    const insertedCount = [r1, r2].filter(r => r.inserted).length;
    expect(insertedCount).toBe(1);
    const exposure = await computePendingExposure("BTC/USD", "buy", db);
    expect(exposure.pendingBuyReservedQuoteUsdAllEngines).toBeLessThanOrEqual(1000);
    expect(exposure.pendingBuyReservedQuoteUsdAllEngines).toBe(800);
  });

  it("B) reservas SPOT/GRID pendientes reducen el cap disponible de IDCA (exposición cross-motor)", async () => {
    // SPOT y GRID tienen compras reales pendientes con reserva no liberada.
    await db.execute(sql`INSERT INTO order_intents (client_order_id,exchange,pair,side,volume,status,internal_intent_id,engine_owner,policy_version,execution_mode,lot_id,reason,reserved_quote_usd,reserved_quote_currency)
      VALUES ('spot-pend-1','revolutx','BTC/USD','buy','0.01','pending','spot-pend-1','SPOT','SPOT_V1','REAL',null,'spot test','500','USD')`);
    await db.execute(sql`INSERT INTO order_intents (client_order_id,exchange,pair,side,volume,status,internal_intent_id,engine_owner,policy_version,execution_mode,lot_id,reason,reserved_quote_usd,reserved_quote_currency)
      VALUES ('grid-pend-1','revolutx','BTC/USD','buy','0.01','accepted','grid-pend-1','GRID','GRID_V1','REAL',null,'grid test','400','USD')`);
    const exposure = await computePendingExposure("BTC/USD", "buy", db);
    // 800 (IDCA test A) + 500 (SPOT) + 400 (GRID) = 1700 de exposición de cuenta
    expect(exposure.pendingBuyReservedQuoteUsdAllEngines).toBe(1700);
    // IDCA intenta reservar 300 con cap de cuenta 2000: 1700 + 300 = 2000 → cabe justo;
    // con cap 1999 debe rechazarse SIN insertar — el motor nunca sobreasigna la cuenta.
    const ethFit = { ...buyParams("cc-b1", 299, 2000), pair: "ETH/USD" };
    const okFit = await insertIntentWithReservation(ethFit, db);
    expect(okFit.inserted).toBe(true);
    const ethTooMuch = { ...buyParams("cc-b2", 300, 1999), pair: "ETH/USD" };
    const tooMuch = await insertIntentWithReservation(ethTooMuch, db);
    expect(tooMuch.inserted).toBe(false);
    expect(tooMuch.violations.length).toBeGreaterThan(0);
  });

  it("C) el mismo fill aplicado desde dos conexiones concurrentes no duplica contabilidad", async () => {
    const cyc = await db.execute(sql`INSERT INTO institutional_dca_cycles (pair, mode, status, total_quantity, capital_used_usd, total_cost_basis_usd, avg_entry_price, buy_count)
      VALUES ('BTC/USD','live','active','1','100','100','100',1) RETURNING id`);
    const cycleId = cyc.rows[0].id as number;
    await recordCycleObservation(db, cycleId, 140, 1, 100, new Date("2026-01-01T00:00:00Z"));
    await db.execute(sql`INSERT INTO order_intents (client_order_id,exchange,pair,side,volume,status,internal_intent_id,engine_owner,policy_version,execution_mode,lot_id,reason)
      VALUES ('sell-cc-1','revolutx','BTC/USD','sell','1','accepted_pending','sell-cc-1','IDCA','IDCA_WP10','live',${String(cycleId)},'IDCA_META:{"reason":"tango5"}')`);
    const params = {
      clientOrderId: "sell-cc-1", cycleId, pair: "BTC/USD", exchangeOrderId: "o1", feeSource: "venue",
      newStatus: "filled", mergedFillIds: ["f1"], newFillIds: ["f1"], terminal: true,
      fillPrice: 110, fillVolume: 0.5, feeUsd: 0.05,
      effect: {
        side: "sell" as const, cumulativeFilledQty: 0.5, cumulativeGrossValueUsd: 55, cumulativeFeesUsd: 0.05,
        deltaQty: 0.5, deltaGrossValueUsd: 55, deltaFeesUsd: 0.05, averagePrice: 110,
        closePosition: false, orderType: "take_profit", triggerReason: "take_profit",
      },
    } as any;
    const results = await Promise.all([
      applyReconciledOutcomeAtomic(params, db),
      applyReconciledOutcomeAtomic(params, db),
    ]);
    // como máximo una aplicación puede tener éxito; la contabilidad no se duplica
    const applied = results.filter(r => r.applied).length;
    expect(applied).toBe(1);
    const check = await db.execute(sql`SELECT total_quantity::text AS q, capital_used_usd::text AS c FROM institutional_dca_cycles WHERE id=${cycleId}`);
    // 1 - 0.5 = 0.5 exactamente una vez: nunca 0 ni valores duplicados
    expect(parseFloat(check.rows[0].q)).toBeCloseTo(0.5, 8);
    expect(parseFloat(check.rows[0].c)).toBeCloseTo(50, 8);
    const fills = await db.execute(sql`SELECT execution_status, quantity FROM institutional_dca_orders WHERE cycle_id=${cycleId}`);
    expect(fills.rows).toHaveLength(1);
    expect(Number(fills.rows[0].quantity)).toBeCloseTo(0.5, 8);
    const replay = await applyReconciledOutcomeAtomic(params, drizzle(pool));
    expect(replay.applied).toBe(false);
    await recordCycleObservation(db, cycleId, 150, Number(check.rows[0].q), Number(check.rows[0].c), new Date("2026-01-01T00:01:00Z"));
    const observation = await db.execute(sql`SELECT favorable FROM idca_cycle_observations WHERE cycle_id=${cycleId}`);
    expect(observation.rows[0].favorable.quantity).toBe(0.5);
    expect(observation.rows[0].favorable.costBasisUsd).toBe(50);
    expect(observation.rows[0].favorable.pnlPct).toBe(50);
    expect(observation.rows[0].favorable.pnlUsd).toBe(25);
  });

  it("D) muestras concurrentes en conexiones distintas conservan ambos extremos de 098", async () => {
    await db.execute(sql.raw(mig("098_idca_cycle_trace.sql")));
    const constraints = await db.execute(sql`SELECT contype FROM pg_constraint WHERE conrelid='idca_cycle_observations'::regclass`);
    expect(constraints.rows.map((r: any) => r.contype)).toEqual(expect.arrayContaining(["p", "f"]));
    const cycle = await db.execute(sql`INSERT INTO institutional_dca_cycles (pair,mode,status,total_quantity,capital_used_usd) VALUES ('ETH/USD','simulation','active','1','100') RETURNING id`);
    const id = Number(cycle.rows[0].id);
    const clients = await Promise.all([pool.connect(), pool.connect()]);
    try {
      const pids = await Promise.all(clients.map(c => c.query("select pg_backend_pid() as pid")));
      expect(pids[0].rows[0].pid).not.toBe(pids[1].rows[0].pid);
      await Promise.all([
        recordCycleObservation(drizzle(clients[0]), id, 120, 1, 100, new Date("2026-01-01T00:00:00Z")),
        recordCycleObservation(drizzle(clients[1]), id, 80, 1, 100, new Date("2026-01-01T00:01:00Z")),
      ]);
      const result = await db.execute(sql`SELECT favorable, adverse FROM idca_cycle_observations WHERE cycle_id=${id}`);
      expect(result.rows).toHaveLength(1);
      expect(result.rows[0].favorable.pnlUsd).toBe(20);
      expect(result.rows[0].adverse.pnlUsd).toBe(-20);
      expect(result.rows[0].favorable.source).toBe("engine_price_sample");
      expect(result.rows[0].adverse.basis).toBe("remaining_open_position_gross_estimate");
      await recordCycleObservation(db, id, 120, 1, 100, new Date("2025-12-31T00:00:00Z"));
      const replay = await db.execute(sql`SELECT favorable, adverse, observed_count FROM idca_cycle_observations WHERE cycle_id=${id}`);
      expect(replay.rows[0].observed_count).toBe(3);
      expect(replay.rows[0].favorable).toEqual(result.rows[0].favorable);
      expect(replay.rows[0].adverse).toEqual(result.rows[0].adverse);
    } finally {
      clients.forEach(c => c.release());
    }
  });

  it("E) interrupción después de insertar orden revierte toda la transacción y permite un único replay", async () => {
    const cycle = await db.execute(sql`INSERT INTO institutional_dca_cycles (pair,mode,status,total_quantity,capital_used_usd,total_cost_basis_usd,avg_entry_price,buy_count)
      VALUES ('ETH/USD','live','active','1','100','100','100',1) RETURNING id`);
    const cycleId = Number(cycle.rows[0].id);
    const key = "sell-crash-replay";
    await db.execute(sql`INSERT INTO order_intents (client_order_id,exchange,pair,side,volume,status,internal_intent_id,engine_owner,policy_version,execution_mode,lot_id,reason)
      VALUES (${key},'revolutx','ETH/USD','sell','1','accepted_pending',${key},'IDCA','IDCA_WP10','live',${String(cycleId)},'IDCA_META:{}')`);
    const params = { clientOrderId: key, cycleId, pair: "ETH/USD", exchangeOrderId: "synthetic-crash-order", feeSource: "venue",
      newStatus: "filled", mergedFillIds: ["crash-fill"], newFillIds: ["crash-fill"], terminal: true,
      fillPrice: 110, fillVolume: 1, feeUsd: 0,
      effect: { side: "sell", cumulativeFilledQty: 1, cumulativeGrossValueUsd: 110, cumulativeFeesUsd: 0,
        deltaQty: 1, deltaGrossValueUsd: 110, deltaFeesUsd: 0, averagePrice: 110, closePosition: true,
        orderType: "take_profit", triggerReason: "take_profit" } } as any;
    const dialect = new PgDialect();
    const interrupted = { transaction: (work: any) => db.transaction((tx: any) => work({
      execute: async (query: any) => {
        const result = await tx.execute(query);
        if (/INSERT INTO institutional_dca_orders/.test(dialect.sqlToQuery(query).sql)) throw new Error("SYNTHETIC_INTERRUPTION_AFTER_ORDER_INSERT");
        return result;
      },
    })) };
    await expect(applyReconciledOutcomeAtomic(params, interrupted)).rejects.toThrow("SYNTHETIC_INTERRUPTION_AFTER_ORDER_INSERT");
    const untouched = await db.execute(sql`SELECT total_quantity,capital_used_usd,status FROM institutional_dca_cycles WHERE id=${cycleId}`);
    expect(Number(untouched.rows[0].total_quantity)).toBe(1);
    expect(Number(untouched.rows[0].capital_used_usd)).toBe(100);
    expect(untouched.rows[0].status).toBe("active");
    expect((await db.execute(sql`SELECT id FROM institutional_dca_orders WHERE cycle_id=${cycleId}`)).rows).toHaveLength(0);
    const intent = await db.execute(sql`SELECT status,reason FROM order_intents WHERE client_order_id=${key}`);
    expect(intent.rows[0].status).toBe("accepted_pending");
    expect(intent.rows[0].reason).toBe("IDCA_META:{}");
    const recovered = await applyReconciledOutcomeAtomic(params, drizzle(pool));
    expect(recovered.applied).toBe(true);
    expect(recovered.closed).toBe(true);
    expect((await applyReconciledOutcomeAtomic(params, drizzle(pool))).applied).toBe(false);
    expect((await db.execute(sql`SELECT id FROM institutional_dca_orders WHERE cycle_id=${cycleId}`)).rows).toHaveLength(1);
  });
});
