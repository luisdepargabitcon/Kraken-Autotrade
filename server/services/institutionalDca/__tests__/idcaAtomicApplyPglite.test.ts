// PGlite integration tests for the atomic live-fill application and the
// durable reservation insertion. Uses the REAL migration SQL (007/087 for
// order_intents, 019/020/033/038/042 for IDCA tables) so schema drift is
// detected rather than assumed.
import fs from "fs";
import path from "path";
import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import { applyReconciledOutcomeAtomic, resolveDurableSellSettlement } from "../IdcaLiveAtomicApply";
import { sellPermitsClosure } from "../IdcaLiveOrderReconciler";
import { insertIntentWithReservation, computePendingExposure } from "../IdcaLiveReservations";

function mig(name: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), "db/migrations", name), "utf8").split(String.fromCharCode(13)).join("");
}

function strip(sqlText: string, patterns: RegExp[]): string {
  let out = sqlText;
  for (const re of patterns) out = out.replace(re, "");
  return out;
}

async function makeDb() {
  const pg = new PGlite();
  await pg.exec(strip(mig("007_order_intents.sql"), [/ALTER TABLE trades[\s\S]*?;/g, /CREATE INDEX IF NOT EXISTS idx_trades[\s\S]*?;/g, /COMMENT ON COLUMN trades[\s\S]*?;/g, /COMMENT ON TABLE trades[\s\S]*?;/g]));
  await pg.exec(strip(mig("087_spot_order_intents_provenance.sql"), [/ALTER TABLE bot_config[\s\S]*?;/g, /COMMENT ON[\s\S]*?;/g]));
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
  const cycles = extractTable("institutional_dca_cycles");
  const orders = extractTable("institutional_dca_orders");
  const events = extractTable("institutional_dca_events");
  await pg.exec(cycles);
  await pg.exec(orders);
  await pg.exec(events);
  await pg.exec(mig("020_idca_human_messages.sql"));
  await pg.exec(strip(mig("033_idca_exit_instructions.sql"), [/COMMENT ON[\s\S]*?;/g]));
  await pg.exec(strip(mig("038_idca_execution_traceability.sql"), [/UPDATE institutional_dca_orders[\s\S]*?;/g, /CREATE INDEX[\s\S]*?;/g, /COMMENT ON[\s\S]*?;/g]));
  await pg.exec(strip(mig("042_idca_order_fee_tracking.sql"), [/COMMENT ON[\s\S]*?;/g]));
  await pg.exec(mig("098_idca_cycle_trace.sql"));
  await pg.exec(fs.readFileSync(path.resolve(process.cwd(), "db/candidate-migrations", "099_idca_accounting_adjustments.sql"), "utf8").split(String.fromCharCode(13)).join(""));
  await pg.exec(fs.readFileSync(path.resolve(process.cwd(), "db/candidate-migrations", "100_idca_writer_provenance.sql"), "utf8").split(String.fromCharCode(13)).join(""));
  await pg.exec(fs.readFileSync(path.resolve(process.cwd(), "db/candidate-migrations", "101_idca_adjustment_superseded.sql"), "utf8").split(String.fromCharCode(13)).join(""));
  await pg.exec(fs.readFileSync(path.resolve(process.cwd(), "db/candidate-migrations", "102_idca_order_money_scale.sql"), "utf8").split(String.fromCharCode(13)).join(""));
  return { pg, db: drizzle(pg) };
}

async function seedCycle(db: any, overrides: Record<string, unknown> = {}) {
  const res = await db.execute(sql`INSERT INTO institutional_dca_cycles (pair, mode, status, total_quantity, capital_used_usd, total_cost_basis_usd, avg_entry_price, buy_count)
    VALUES ('BTC/USD','live','active','1','100','100','100',1) RETURNING id`);
  const id = res.rows[0].id;
  if (Object.keys(overrides).length) {
    for (const [k, v] of Object.entries(overrides)) {
      await db.execute(sql.raw(`UPDATE institutional_dca_cycles SET ${k}='${v}' WHERE id=${id}`));
    }
  }
  return id as number;
}

async function seedIntent(db: any, clientOrderId: string, cycleId: number, side = "sell", status = "accepted_pending") {
  await db.execute(sql`INSERT INTO order_intents (client_order_id,exchange,pair,side,volume,status,internal_intent_id,engine_owner,policy_version,execution_mode,lot_id,reason)
    VALUES (${clientOrderId},'revolutx','BTC/USD',${side},'1',${status},${clientOrderId},'IDCA','IDCA_WP10','live',${String(cycleId)},'IDCA_META:{"reason":"test"}')`);
}

function sellParams(cycleId: number, clientOrderId: string, over: Record<string, unknown> = {}) {
  return {
    clientOrderId, cycleId, pair: "BTC/USD", exchangeOrderId: "o1", feeSource: "venue",
    newStatus: "filled", mergedFillIds: ["f1"], newFillIds: ["f1"], terminal: true,
    fillPrice: 110, fillVolume: 0.5, feeUsd: 0.05,
    effect: {
      side: "sell" as const, cumulativeFilledQty: 0.5, cumulativeGrossValueUsd: 55, cumulativeFeesUsd: 0.05,
      deltaQty: 0.5, deltaGrossValueUsd: 55, deltaFeesUsd: 0.05, averagePrice: 110,
      closePosition: false, orderType: "take_profit", triggerReason: "take_profit",
    },
    ...over,
  } as any;
}

describe("resultado durable de venta", () => {
  it.each([null, undefined, "", " ", "invalid", "0oops", NaN, Infinity, -1])("rechaza cantidad inválida %s incluso con estado cerrado", quantity => {
    const sellSettlement = resolveDurableSellSettlement(quantity, "closed", 1, false);
    expect(sellSettlement.kind).toBe("indeterminate");
    expect(sellPermitsClosure({ sellSettlement })).toBe(false);
  });

  it.each([["closed", 0.001], ["active", 0]])("rechaza incoherencia estado %s/cantidad %s", (status, quantity) => {
    expect(resolveDurableSellSettlement(quantity, status, 1, false).kind).toBe("indeterminate");
  });

  it("cero sin evidencia de fill aplicado no confirma cierre", () => {
    expect(resolveDurableSellSettlement(0, "closed", 0, false).kind).toBe("indeterminate");
    expect(sellPermitsClosure({})).toBe(false);
  });

  it("confirma cierre aplicado y replay solo con evidencia durable", async () => {
    const { pg, db } = await makeDb();
    try {
      const cycleId = await seedCycle(db);
      await seedIntent(db, "IDCA_durable_close", cycleId);
      const params = sellParams(cycleId, "IDCA_durable_close", {
        effect: { ...sellParams(cycleId, "IDCA_durable_close").effect,
          cumulativeFilledQty: 1, cumulativeGrossValueUsd: 110, cumulativeFeesUsd: 0.1,
          deltaQty: 1, deltaGrossValueUsd: 110, deltaFeesUsd: 0.1 },
      });
      const first = await applyReconciledOutcomeAtomic(params, db);
      const replay = await applyReconciledOutcomeAtomic(params, db);
      expect(first.sellSettlement).toEqual({ kind: "applied", closed: true, residualQty: 0 });
      expect(replay.sellSettlement).toEqual({ kind: "replay", closed: true, residualQty: 0 });
      expect(sellPermitsClosure(first)).toBe(true);
      const orders = await db.execute(sql`SELECT * FROM institutional_dca_orders WHERE cycle_id=${cycleId}`);
      expect(orders.rows).toHaveLength(1);
    } finally { await pg.close(); }
  });

  it("fallo al leer el ciclo revierte la transacción sin contabilizar ni confirmar cierre", async () => {
    const { pg, db } = await makeDb();
    try {
      const cycleId = await seedCycle(db);
      await seedIntent(db, "IDCA_durable_read_failure", cycleId);
      const failingDb = { transaction: (fn: (tx: any) => Promise<unknown>) => db.transaction(async tx => {
        let reads = 0;
        return fn({ execute: (query: any) => {
          if (++reads === 2) throw new Error("cycle_read_failed");
          return tx.execute(query);
        } });
      }) };
      await expect(applyReconciledOutcomeAtomic(sellParams(cycleId, "IDCA_durable_read_failure"), failingDb)).rejects.toThrow("cycle_read_failed");
      const orders = await db.execute(sql`SELECT * FROM institutional_dca_orders WHERE cycle_id=${cycleId}`);
      const cycle = await db.execute(sql`SELECT total_quantity, status FROM institutional_dca_cycles WHERE id=${cycleId}`);
      const intent = await db.execute(sql`SELECT status FROM order_intents WHERE client_order_id='IDCA_durable_read_failure'`);
      expect(orders.rows).toHaveLength(0);
      expect(Number(cycle.rows[0].total_quantity)).toBe(1);
      expect(cycle.rows[0].status).toBe("active");
      expect(intent.rows[0].status).toBe("accepted_pending");
    } finally { await pg.close(); }
  });

  it("DB real: nulo e incoherencias no confirman cierre en replay", async () => {
    const { pg, db } = await makeDb();
    try {
      const cycleId = await seedCycle(db);
      await seedIntent(db, "IDCA_durable_invalid", cycleId);
      const params = sellParams(cycleId, "IDCA_durable_invalid");
      await applyReconciledOutcomeAtomic(params, db);
      await pg.exec("ALTER TABLE institutional_dca_cycles ALTER COLUMN total_quantity DROP NOT NULL");
      for (const [quantity, status] of [[null, "closed"], ["NaN", "closed"], ["0.5", "closed"], ["0", "active"]]) {
        await db.execute(sql`UPDATE institutional_dca_cycles SET total_quantity=${quantity}, status=${status} WHERE id=${cycleId}`);
        const replay = await applyReconciledOutcomeAtomic(params, db);
        expect(replay.sellSettlement?.kind).toBe("indeterminate");
        expect(sellPermitsClosure(replay)).toBe(false);
        expect(replay.quantityApplied).toBe(0);
      }
      const orders = await db.execute(sql`SELECT * FROM institutional_dca_orders WHERE cycle_id=${cycleId}`);
      expect(orders.rows).toHaveLength(1);
    } finally { await pg.close(); }
  });

  it("replay con cantidad negativa no se convierte en cero", async () => {
    const { pg, db } = await makeDb();
    try {
      const cycleId = await seedCycle(db);
      await seedIntent(db, "IDCA_durable_negative", cycleId);
      const params = sellParams(cycleId, "IDCA_durable_negative");
      await applyReconciledOutcomeAtomic(params, db);
      await db.execute(sql`UPDATE institutional_dca_cycles SET total_quantity='-1' WHERE id=${cycleId}`);
      const replay = await applyReconciledOutcomeAtomic(params, db);
      expect(replay.sellSettlement).toEqual({ kind: "indeterminate", reason: "invalid_cycle_quantity" });
      expect(sellPermitsClosure(replay)).toBe(false);
      expect(replay.quantityApplied).toBe(0);
    } finally { await pg.close(); }
  });
});

describe("aplicación atómica PGlite", () => {
  it("aplica fill de venta: orden + ciclo + meta en una transacción", async () => {
    const { db } = await makeDb();
    const cycleId = await seedCycle(db);
    await seedIntent(db, "IDCA_sell_1_t1", cycleId);
    const out = await applyReconciledOutcomeAtomic(sellParams(cycleId, "IDCA_sell_1_t1"), db);
    expect(out.applied).toBe(true);
    expect(out.quantityApplied).toBeCloseTo(0.5, 8);
    const cyc = (await db.execute(sql`SELECT * FROM institutional_dca_cycles WHERE id=${cycleId}`)).rows[0];
    expect(parseFloat(cyc.total_quantity)).toBeCloseTo(0.5, 8);
    expect(parseFloat(cyc.capital_used_usd)).toBeCloseTo(50, 2);
    expect(parseFloat(cyc.realized_pnl_usd)).toBeCloseTo(55 - 0.05 - 50, 2);
    const orders = (await db.execute(sql`SELECT * FROM institutional_dca_orders WHERE cycle_id=${cycleId}`)).rows;
    expect(orders).toHaveLength(1);
    expect(orders[0].side).toBe("sell");
    const intent = (await db.execute(sql`SELECT * FROM order_intents WHERE client_order_id='IDCA_sell_1_t1'`)).rows[0];
    expect(intent.status).toBe("filled");
    expect(intent.reason).toContain('"applied":true');
    expect(intent.reason).toContain("f1");
  });

  it("idempotencia: reaplicar el mismo fill no duplica ni recontabiliza", async () => {
    const { db } = await makeDb();
    const cycleId = await seedCycle(db);
    await seedIntent(db, "IDCA_sell_1_t2", cycleId);
    const first = await applyReconciledOutcomeAtomic(sellParams(cycleId, "IDCA_sell_1_t2"), db);
    expect(first.applied).toBe(true);
    // Segundo proceso/reenvío con los mismos datos: la recomputación CAS dentro
    // de la transacción produce delta=0.
    const second = await applyReconciledOutcomeAtomic(sellParams(cycleId, "IDCA_sell_1_t2"), db);
    expect(second.applied).toBe(false);
    const cyc = (await db.execute(sql`SELECT * FROM institutional_dca_cycles WHERE id=${cycleId}`)).rows[0];
    expect(parseFloat(cyc.total_quantity)).toBeCloseTo(0.5, 8);
    const orders = (await db.execute(sql`SELECT * FROM institutional_dca_orders WHERE cycle_id=${cycleId}`)).rows;
    expect(orders).toHaveLength(1);
  });

  it("failsafe: violación de scope (modo no live) revierte TODO sin aplicar nada", async () => {
    const { db } = await makeDb();
    const cycleId = await seedCycle(db, { mode: "simulation" });
    await seedIntent(db, "IDCA_sell_1_t3", cycleId);
    await expect(applyReconciledOutcomeAtomic(sellParams(cycleId, "IDCA_sell_1_t3"), db)).rejects.toThrow(/MODE_MISMATCH/);
    // Rollback íntegro: ni orden ni ciclo ni meta del intent cambiaron.
    const cyc = (await db.execute(sql`SELECT * FROM institutional_dca_cycles WHERE id=${cycleId}`)).rows[0];
    expect(parseFloat(cyc.total_quantity)).toBeCloseTo(1, 8);
    const orders = (await db.execute(sql`SELECT * FROM institutional_dca_orders WHERE cycle_id=${cycleId}`)).rows;
    expect(orders).toHaveLength(0);
    const intent = (await db.execute(sql`SELECT * FROM order_intents WHERE client_order_id='IDCA_sell_1_t3'`)).rows[0];
    expect(intent.status).toBe("accepted_pending");
    expect(intent.reason).not.toContain('"applied":true');
  });

  it("violación de par discordante revierte la transacción completa", async () => {
    const { db } = await makeDb();
    const cycleId = await seedCycle(db);
    await seedIntent(db, "IDCA_sell_1_t4", cycleId);
    await expect(applyReconciledOutcomeAtomic(sellParams(cycleId, "IDCA_sell_1_t4", { pair: "ETH/USD" }), db)).rejects.toThrow(/PAIR_MISMATCH/);
    const orders = (await db.execute(sql`SELECT * FROM institutional_dca_orders WHERE cycle_id=${cycleId}`)).rows;
    expect(orders).toHaveLength(0);
  });

  it("dos procesos concurrentes serializan y no duplican contabilidad", async () => {
    const { db } = await makeDb();
    const cycleId = await seedCycle(db);
    await seedIntent(db, "IDCA_sell_1_t5", cycleId);
    // PGlite serializa en una conexión, pero el patrón lock+CAS es el que
    // garantiza la corrección en PostgreSQL multi-conexión: ambas llamadas
    // compiten y el resultado final debe ser exactamente una aplicación.
    const [a, b] = await Promise.allSettled([
      applyReconciledOutcomeAtomic(sellParams(cycleId, "IDCA_sell_1_t5"), db),
      applyReconciledOutcomeAtomic(sellParams(cycleId, "IDCA_sell_1_t5"), db),
    ]);
    const applied = [a, b].filter(r => r.status === "fulfilled" && (r as any).value.applied);
    expect(applied.length).toBeLessThanOrEqual(1);
    const orders = (await db.execute(sql`SELECT * FROM institutional_dca_orders WHERE cycle_id=${cycleId}`)).rows;
    expect(orders.length).toBeLessThanOrEqual(1);
    const cyc = (await db.execute(sql`SELECT * FROM institutional_dca_cycles WHERE id=${cycleId}`)).rows[0];
    expect(parseFloat(cyc.total_quantity)).toBeCloseTo(0.5, 8);
  });

  it("venta con cierre de posición cierra el ciclo atómicamente", async () => {
    const { db } = await makeDb();
    const cycleId = await seedCycle(db);
    await seedIntent(db, "IDCA_sell_1_t6", cycleId);
    const p = sellParams(cycleId, "IDCA_sell_1_t6");
    p.effect.cumulativeFilledQty = 1; p.effect.deltaQty = 1;
    p.effect.cumulativeGrossValueUsd = 110; p.effect.deltaGrossValueUsd = 110;
    p.effect.closePosition = true;
    p.fillVolume = 1;
    const out = await applyReconciledOutcomeAtomic(p, db);
    expect(out.closed).toBe(true);
    const cyc = (await db.execute(sql`SELECT * FROM institutional_dca_cycles WHERE id=${cycleId}`)).rows[0];
    expect(cyc.status).toBe("closed");
    expect(parseFloat(cyc.total_quantity)).toBe(0);
  });

  it("compra parcial acumulativa: segundo fill aplica solo el delta", async () => {
    const { db } = await makeDb();
    const cycleId = await seedCycle(db, { total_quantity: "0", capital_used_usd: "0", total_cost_basis_usd: "0" });
    await seedIntent(db, "IDCA_buy_1_t7", cycleId, "buy");
    const buyParams = (fills: string[], cumQty: number, cumGross: number, terminal: boolean) => ({
      clientOrderId: "IDCA_buy_1_t7", cycleId, pair: "BTC/USD", exchangeOrderId: "ob1", feeSource: "venue",
      newStatus: terminal ? "filled" : "partial", mergedFillIds: fills, newFillIds: fills, terminal,
      fillPrice: 100, fillVolume: cumQty, feeUsd: cumGross * 0.001,
      effect: {
        side: "buy" as const, cumulativeFilledQty: cumQty, cumulativeNetFilledQty: cumQty * 0.999,
        cumulativeCostBasisFeeUsd: cumGross * 0.001,
        cumulativeGrossValueUsd: cumGross, cumulativeFeesUsd: cumGross * 0.001,
        deltaQty: cumQty, deltaGrossValueUsd: cumGross, deltaFeesUsd: cumGross * 0.001,
        averagePrice: 100, orderType: "safety_buy", triggerReason: "safety_buy", terminal,
      },
    } as any);
    const first = await applyReconciledOutcomeAtomic(buyParams(["f1"], 0.3, 30, false), db);
    expect(first.quantityApplied).toBeCloseTo(0.3, 6);
    // Segundo fill parcial acumulativo (total 0.7): solo 0.4 nuevo.
    const second = await applyReconciledOutcomeAtomic(buyParams(["f1", "f2"], 0.7, 70, true), db);
    expect(second.quantityApplied).toBeCloseTo(0.4, 6);
    const cyc = (await db.execute(sql`SELECT * FROM institutional_dca_cycles WHERE id=${cycleId}`)).rows[0];
    expect(parseFloat(cyc.total_quantity)).toBeCloseTo(0.7 * 0.999, 5);
    const orders = (await db.execute(sql`SELECT * FROM institutional_dca_orders WHERE cycle_id=${cycleId}`)).rows;
    expect(orders).toHaveLength(2);
    expect(orders.every(o => o.entry_source == null)).toBe(true);
  });

  it("compra base persiste entry_source confirmado", async () => {
    const { db } = await makeDb();
    const cycleId = await seedCycle(db, { total_quantity: "0", capital_used_usd: "0", total_cost_basis_usd: "0" });
    await seedIntent(db, "IDCA_buy_2_t8", cycleId, "buy");
    await applyReconciledOutcomeAtomic({
      clientOrderId: "IDCA_buy_2_t8", cycleId, pair: "BTC/USD", exchangeOrderId: "ob2", feeSource: "venue",
      newStatus: "filled", mergedFillIds: ["f1"], newFillIds: ["f1"], terminal: true,
      fillPrice: 100, fillVolume: 0.5, feeUsd: 0.05,
      effect: {
        side: "buy" as const, cumulativeFilledQty: 0.5, cumulativeNetFilledQty: 0.4995,
        cumulativeCostBasisFeeUsd: 0.05,
        cumulativeGrossValueUsd: 50, cumulativeFeesUsd: 0.05,
        deltaQty: 0.5, deltaGrossValueUsd: 50, deltaFeesUsd: 0.05,
        averagePrice: 100, orderType: "base_buy", triggerReason: "initial_buy", terminal: true,
        entrySource: "trailing_buy",
      },
    } as any, db);
    const order = (await db.execute(sql`SELECT order_type, entry_source FROM institutional_dca_orders WHERE cycle_id=${cycleId}`)).rows[0];
    expect(order.order_type).toBe("base_buy");
    expect(order.entry_source).toBe("trailing_buy");
  });

  it("intención antigua sin metadato de procedencia conserva entry_source NULL", async () => {
    const { db } = await makeDb();
    const cycleId = await seedCycle(db, { total_quantity: "0", capital_used_usd: "0", total_cost_basis_usd: "0" });
    await seedIntent(db, "IDCA_buy_3_t9", cycleId, "buy");
    await applyReconciledOutcomeAtomic({
      clientOrderId: "IDCA_buy_3_t9", cycleId, pair: "BTC/USD", exchangeOrderId: "ob3", feeSource: "venue",
      newStatus: "filled", mergedFillIds: ["f1"], newFillIds: ["f1"], terminal: true,
      fillPrice: 100, fillVolume: 0.5, feeUsd: 0.05,
      effect: {
        side: "buy" as const, cumulativeFilledQty: 0.5, cumulativeNetFilledQty: 0.4995,
        cumulativeCostBasisFeeUsd: 0.05,
        cumulativeGrossValueUsd: 50, cumulativeFeesUsd: 0.05,
        deltaQty: 0.5, deltaGrossValueUsd: 50, deltaFeesUsd: 0.05,
        averagePrice: 100, orderType: "base_buy", triggerReason: "initial_buy", terminal: true,
      },
    } as any, db);
    const order = (await db.execute(sql`SELECT order_type, entry_source FROM institutional_dca_orders WHERE cycle_id=${cycleId}`)).rows[0];
    expect(order.order_type).toBe("base_buy");
    expect(order.entry_source).toBeNull();
  });
});

describe("reservas durables PGlite", () => {
  const baseInsert = {
    clientOrderId: "IDCA_buy_9_r1", pair: "BTC/USD", side: "buy" as const, volume: 0.1,
    reservedQuoteUsd: 100, availableQuoteCapUsd: 500, internalIntentId: "IDCA_buy_9_r1",
    executionMode: "live", lotId: "9", encodedReason: 'IDCA_META:{"reason":"t"}',
  };

  it("inserción con reserva persiste reserved_quote_usd", async () => {
    const { db } = await makeDb();
    const res = await insertIntentWithReservation(baseInsert, db);
    expect(res.inserted).toBe(true);
    const row = (await db.execute(sql`SELECT * FROM order_intents WHERE client_order_id='IDCA_buy_9_r1'`)).rows[0];
    expect(parseFloat(row.reserved_quote_usd)).toBeCloseTo(100, 2);
  });

  it("rechaza segunda compra pendiente del mismo par (carrera cross-ciclo)", async () => {
    const { db } = await makeDb();
    const first = await insertIntentWithReservation(baseInsert, db);
    expect(first.inserted).toBe(true);
    const second = await insertIntentWithReservation({ ...baseInsert, clientOrderId: "IDCA_buy_9_r2", internalIntentId: "IDCA_buy_9_r2", lotId: "10" }, db);
    expect(second.inserted).toBe(false);
    expect(second.violations).toContain("pending_buy_same_pair");
  });

  it("rechaza compra que excede el cap de quote disponible", async () => {
    const { db } = await makeDb();
    const res = await insertIntentWithReservation({ ...baseInsert, reservedQuoteUsd: 600 }, db);
    expect(res.inserted).toBe(false);
    expect(res.violations).toContain("quote_cap_exceeded");
    const rows = (await db.execute(sql`SELECT * FROM order_intents`)).rows;
    expect(rows).toHaveLength(0);
  });

  it("rechaza venta que excede lo mantenido más lo pendiente", async () => {
    const { db } = await makeDb();
    const cycleId = await seedCycle(db); // holds 1 BTC
    void cycleId;
    const res = await insertIntentWithReservation({
      ...baseInsert, clientOrderId: "IDCA_sell_9_r3", internalIntentId: "IDCA_sell_9_r3",
      side: "sell", volume: 1.5, reservedQuoteUsd: 0,
    }, db);
    expect(res.inserted).toBe(false);
    expect(res.violations).toContain("sell_exceeds_held_plus_pending");
  });

  it("permite venta dentro de lo mantenido y acumula exposición pendiente", async () => {
    const { db } = await makeDb();
    await seedCycle(db);
    const first = await insertIntentWithReservation({
      ...baseInsert, clientOrderId: "IDCA_sell_9_r4", internalIntentId: "IDCA_sell_9_r4",
      side: "sell", volume: 0.5, reservedQuoteUsd: 0,
    }, db);
    expect(first.inserted).toBe(true);
    const exposure = await computePendingExposure("BTC/USD", "sell", db);
    expect(exposure.pendingSellQtyAsset).toBeCloseTo(0.5, 8);
    // Otra venta de 0.6 excedería: 0.5 pendiente + 0.6 > 1 mantenido.
    const second = await insertIntentWithReservation({
      ...baseInsert, clientOrderId: "IDCA_sell_9_r5", internalIntentId: "IDCA_sell_9_r5",
      side: "sell", volume: 0.6, reservedQuoteUsd: 0,
    }, db);
    expect(second.inserted).toBe(false);
    expect(second.violations).toContain("sell_exceeds_held_plus_pending");
  });

  it("inserciones concurrentes del mismo par: exactamente una gana", async () => {
    const { db } = await makeDb();
    const [a, b] = await Promise.allSettled([
      insertIntentWithReservation(baseInsert, db),
      insertIntentWithReservation({ ...baseInsert, clientOrderId: "IDCA_buy_9_r6", internalIntentId: "IDCA_buy_9_r6" }, db),
    ]);
    const inserted = [a, b].filter(r => r.status === "fulfilled" && (r as any).value.inserted).length;
    expect(inserted).toBe(1);
    const rows = (await db.execute(sql`SELECT * FROM order_intents`)).rows;
    expect(rows).toHaveLength(1);
  });

  // TANGO-5 §2: coordinación cross-motor — la exposición pendiente de OTROS
  // motores que comparten la cuenta consume el mismo cap.
  it("cross-motor: compra pendiente de SPOT descuenta el cap de IDCA", async () => {
    const { db } = await makeDb();
    // SPOT tiene 400 USD reservados pendientes; cap total 500 → IDCA solo puede 100.
    // TANGO-6 §1: el fixture usa los estados/modo REALES del escritor SPOT:
    // mapRealOrderStateToDbStatus(SUBMITTED)='pending', execution_mode='REAL'.
    await db.execute(sql`INSERT INTO order_intents (client_order_id,exchange,pair,side,volume,status,internal_intent_id,engine_owner,policy_version,execution_mode,lot_id,reason,reserved_quote_usd,reserved_quote_currency)
      VALUES ('SPOT_buy_1_x','revolutx','ETH/USD','buy','1','pending','SPOT_buy_1_x','SPOT_CANONICAL','SPOT_P1','REAL','5','spot','400','USD')`);
    const exposure = await computePendingExposure("BTC/USD", "buy", db);
    expect(exposure.pendingBuyReservedQuoteUsdAllEngines).toBeCloseTo(400, 6);
    expect(exposure.pendingBuyReservedQuoteUsd).toBeCloseTo(0, 6); // IDCA propio: nada
    // IDCA intenta reservar 150 → 400+150=550 > 500 → rechazo cross-motor.
    const res = await insertIntentWithReservation({ ...baseInsert, reservedQuoteUsd: 150 }, db);
    expect(res.inserted).toBe(false);
    expect(res.violations).toContain("quote_cap_exceeded");
    // Con 100 exactos sí cabe (400+100=500 ≤ 500).
    const ok = await insertIntentWithReservation({ ...baseInsert, reservedQuoteUsd: 100 }, db);
    expect(ok.inserted).toBe(true);
  });

  it("cross-motor: la exposición pendiente de IDCA también agrega en el total de cuenta", async () => {
    const { db } = await makeDb();
    const first = await insertIntentWithReservation({ ...baseInsert, reservedQuoteUsd: 300 }, db);
    expect(first.inserted).toBe(true);
    // Segunda compra de OTRO par (ETH) con 250: 300+250=550 > 500 → rechazada por cuenta.
    const second = await insertIntentWithReservation({
      ...baseInsert, clientOrderId: "IDCA_buy_10_eth", internalIntentId: "IDCA_buy_10_eth",
      pair: "ETH/USD", reservedQuoteUsd: 250,
    }, db);
    expect(second.inserted).toBe(false);
    expect(second.violations).toContain("quote_cap_exceeded");
  });

  it("cross-motor: estado SPOT 'accepted' (PENDING_FILL) también descuenta; SHADOW y reserva liberada NO", async () => {
    const { db } = await makeDb();
    // SPOT con orden aceptada pendiente de fill: 300 reservados en estado real 'accepted'.
    await db.execute(sql`INSERT INTO order_intents (client_order_id,exchange,pair,side,volume,status,internal_intent_id,engine_owner,policy_version,execution_mode,lot_id,reason,reserved_quote_usd,reserved_quote_currency)
      VALUES ('SPOT_acc','revolutx','BTC/USD','buy','1','accepted','SPOT_acc','SPOT_CANONICAL','SPOT_P1','REAL','5','spot','300','USD')`);
    // Ruido que NO debe contar: reserva liberada (NULL) y modo SHADOW.
    await db.execute(sql`INSERT INTO order_intents (client_order_id,exchange,pair,side,volume,status,internal_intent_id,engine_owner,policy_version,execution_mode,lot_id,reason,reserved_quote_usd,reserved_quote_currency)
      VALUES ('SPOT_released','revolutx','BTC/USD','buy','1','pending','SPOT_released','SPOT_CANONICAL','SPOT_P1','REAL','5','spot',NULL,NULL)`);
    await db.execute(sql`INSERT INTO order_intents (client_order_id,exchange,pair,side,volume,status,internal_intent_id,engine_owner,policy_version,execution_mode,lot_id,reason,reserved_quote_usd,reserved_quote_currency)
      VALUES ('SPOT_shadow','revolutx','BTC/USD','buy','1','pending','SPOT_shadow','SPOT_CANONICAL','SPOT_P1','SHADOW','5','spot','450','USD')`);
    const exposure = await computePendingExposure("BTC/USD", "buy", db);
    // Solo los 300 REAL con reserva activa cuentan — ni el liberado ni el SHADOW.
    expect(exposure.pendingBuyReservedQuoteUsdAllEngines).toBeCloseTo(300, 6);
    // Cap 500: 300+250=550 → rechazo; 300+200=500 → admisible exacto.
    const tooMuch = await insertIntentWithReservation({ ...baseInsert, clientOrderId: "IDCA_cm1", internalIntentId: "IDCA_cm1", pair: "ETH/USD", reservedQuoteUsd: 250 }, db);
    expect(tooMuch.inserted).toBe(false);
    expect(tooMuch.violations).toContain("quote_cap_exceeded");
    const fits = await insertIntentWithReservation({ ...baseInsert, clientOrderId: "IDCA_cm2", internalIntentId: "IDCA_cm2", pair: "ETH/USD", reservedQuoteUsd: 200 }, db);
    expect(fits.inserted).toBe(true);
  });
});

function buyParams(cycleId: number, clientOrderId: string, over: Record<string, unknown> = {}) {
  return {
    clientOrderId, cycleId, pair: "BTC/USD", exchangeOrderId: "ob1", feeSource: "venue",
    newStatus: "filled", mergedFillIds: ["fb1"], newFillIds: ["fb1"], terminal: true,
    fillPrice: 100, fillVolume: 0.5, feeUsd: 0.5,
    effect: {
      side: "buy" as const, cumulativeFilledQty: 0.5, cumulativeNetFilledQty: 0.5,
      cumulativeGrossValueUsd: 50, cumulativeFeesUsd: 0.5, cumulativeCostBasisFeeUsd: 0.5,
      deltaQty: 0.5, deltaGrossValueUsd: 50, deltaFeesUsd: 0.5, averagePrice: 100,
      terminal: true, orderType: "safety_buy", triggerReason: "safety_buy",
    },
    ...over,
  } as any;
}

describe("S3: recorrido ledger end-to-end — revisión de fee sobre fill ya aplicado", () => {
  it("fee tardía se registra en el ledger durable, los marcadores avanzan y el replay es no-op", async () => {
    const { pg, db } = await makeDb();
    try {
      const cycleId = await seedCycle(db);
      // Order evidence for the pre-existing 1@100 position — without it the
      // canonical rebuild cannot be faithful and the adjustment correctly
      // stays pending_review (tested behavior, not a bypass).
      await db.execute(sql`INSERT INTO institutional_dca_orders (cycle_id, pair, mode, order_type, side, price, quantity, gross_value_usd, fees_usd, net_value_usd, trigger_reason, execution_status, executed_quantity, avg_fill_price, fee_source)
        VALUES (${cycleId},'BTC/USD','live','entry','buy','100','1','100','0','100','seed','filled','1','100','exchange_api')`);
      await seedIntent(db, "IDCA_buy_ledger_e2e", cycleId, "buy");
      const first = await applyReconciledOutcomeAtomic(buyParams(cycleId, "IDCA_buy_ledger_e2e"), db);
      expect(first.applied).toBe(true);
      const capAfterBuy = Number((await db.execute(sql`SELECT capital_used_usd FROM institutional_dca_cycles WHERE id=${cycleId}`)).rows[0].capital_used_usd);

      // Revision: same quantity/gross, quote fee rose 0.5 -> 0.9 (late fee evidence).
      const revised = buyParams(cycleId, "IDCA_buy_ledger_e2e", {
        newFillIds: [],
        effect: {
          side: "buy", cumulativeFilledQty: 0.5, cumulativeNetFilledQty: 0.5,
          cumulativeGrossValueUsd: 50, cumulativeFeesUsd: 0.9, cumulativeCostBasisFeeUsd: 0.9,
          deltaQty: 0, deltaGrossValueUsd: 0, deltaFeesUsd: 0.4, averagePrice: 100,
          terminal: true, orderType: "safety_buy", triggerReason: "safety_buy",
        },
      });
      const second = await applyReconciledOutcomeAtomic(revised, db);
      expect(second.skippedReason).toBe("fee_revision_recorded_in_ledger");

      // Ledger holds exactly one durable adjustment for the quote delta.
      const adjs = (await db.execute(sql`SELECT * FROM institutional_dca_accounting_adjustments WHERE client_order_id='IDCA_buy_ledger_e2e'`)).rows;
      expect(adjs.length).toBe(1);
      expect(adjs[0].adjustment_type).toBe("late_fee");
      expect(Number(adjs[0].amount)).toBeCloseTo(0.4, 8);

      // Applied markers advanced: a byte-identical replay records nothing more.
      const third = await applyReconciledOutcomeAtomic(revised, db);
      expect(third.skippedReason).not.toBe("fee_revision_recorded_in_ledger");
      const adjsAfter = (await db.execute(sql`SELECT * FROM institutional_dca_accounting_adjustments WHERE client_order_id='IDCA_buy_ledger_e2e'`)).rows;
      expect(adjsAfter.length).toBe(1);

      // Canonical rebuild incorporated the late fee into cost — capital increased.
      const capFinal = Number((await db.execute(sql`SELECT capital_used_usd FROM institutional_dca_cycles WHERE id=${cycleId}`)).rows[0].capital_used_usd);
      expect(capFinal).toBeGreaterThan(capAfterBuy);
    } finally { await pg.close(); }
  });

  it("rebate (delta negativo) se registra con signo correcto sin inventar conversión", async () => {
    const { pg, db } = await makeDb();
    try {
      const cycleId = await seedCycle(db);
      // Evidencia de orden durable de la posición preexistente — sin ella el
      // rebuild canónico no es fiel y el ajuste queda pendiente (correcto).
      await db.execute(sql`INSERT INTO institutional_dca_orders (cycle_id, pair, mode, order_type, side, price, quantity, gross_value_usd, fees_usd, net_value_usd, trigger_reason, execution_status, executed_quantity, avg_fill_price, fee_source)
        VALUES (${cycleId},'BTC/USD','live','entry','buy','100','1','100','0','100','seed','filled','1','100','exchange_api')`);
      await seedIntent(db, "IDCA_buy_rebate_e2e", cycleId, "buy");
      await applyReconciledOutcomeAtomic(buyParams(cycleId, "IDCA_buy_rebate_e2e"), db);
      const revised = buyParams(cycleId, "IDCA_buy_rebate_e2e", {
        newFillIds: [],
        effect: {
          side: "buy", cumulativeFilledQty: 0.5, cumulativeNetFilledQty: 0.5,
          cumulativeGrossValueUsd: 50, cumulativeFeesUsd: 0.2, cumulativeCostBasisFeeUsd: 0.2,
          deltaQty: 0, deltaGrossValueUsd: 0, deltaFeesUsd: 0, averagePrice: 100,
          terminal: true, orderType: "safety_buy", triggerReason: "safety_buy",
        },
      });
      const out = await applyReconciledOutcomeAtomic(revised, db);
      expect(out.skippedReason).toBe("fee_revision_recorded_in_ledger");
      const adjs = (await db.execute(sql`SELECT * FROM institutional_dca_accounting_adjustments WHERE client_order_id='IDCA_buy_rebate_e2e'`)).rows;
      expect(adjs.length).toBe(1);
      expect(adjs[0].adjustment_type).toBe("rebate");
      expect(Number(adjs[0].amount)).toBeLessThan(0);
    } finally { await pg.close(); }
  });

  it("contraauditoría B2: ajuste PENDIENTE no avanza marcadores; confirmado + replay los avanza exactos", async () => {
    const { pg, db } = await makeDb();
    try {
      const cycleId = await seedCycle(db);
      // Sin evidencia de orden de la posición preexistente: el rebuild no es
      // fiel y el ajuste nace PENDIENTE (comportamiento correcto verificado).
      await seedIntent(db, "IDCA_buy_pend_e2e", cycleId, "buy");
      await applyReconciledOutcomeAtomic(buyParams(cycleId, "IDCA_buy_pend_e2e"), db);
      const revised = buyParams(cycleId, "IDCA_buy_pend_e2e", {
        newFillIds: [],
        effect: {
          side: "buy", cumulativeFilledQty: 0.5, cumulativeNetFilledQty: 0.5,
          cumulativeGrossValueUsd: 50, cumulativeFeesUsd: 0.9, cumulativeCostBasisFeeUsd: 0.9,
          deltaQty: 0, deltaGrossValueUsd: 0, deltaFeesUsd: 0, averagePrice: 100,
          terminal: true, orderType: "safety_buy", triggerReason: "safety_buy",
        },
      });
      const metaOf = async () => {
        const r = (await db.execute(sql`SELECT reason FROM order_intents WHERE client_order_id='IDCA_buy_pend_e2e'`)).rows[0];
        return JSON.parse(String(r.reason).includes("{") ? String(r.reason).slice(String(r.reason).indexOf("{")) : "{}");
      };
      const out1 = await applyReconciledOutcomeAtomic(revised, db);
      expect(out1.skippedReason).toBe("fee_revision_pending");
      let adj = (await db.execute(sql`SELECT * FROM institutional_dca_accounting_adjustments WHERE client_order_id='IDCA_buy_pend_e2e'`)).rows;
      expect(adj.length).toBe(1);
      expect(adj[0].evidence_status).toBe("pending_review");
      // Marcadores NO avanzan mientras pendiente: separación efectiva.
      let m = await metaOf();
      expect(Number(m.appliedFeesUsd ?? 0)).toBeCloseTo(0.5, 8);
      expect(Number(m.appliedCostBasisFeeUsd ?? 0)).toBeCloseTo(0.5, 8);
      // Replay mientras pendiente: dedup exacto, ni nueva fila ni avance.
      const out2 = await applyReconciledOutcomeAtomic(revised, db);
      expect(out2.skippedReason).toBe("fee_revision_pending");
      expect((await db.execute(sql`SELECT * FROM institutional_dca_accounting_adjustments WHERE client_order_id='IDCA_buy_pend_e2e'`)).rows.length).toBe(1);
      // Se aporta la evidencia de orden que faltaba y se reprocesa: confirmado.
      await db.execute(sql`INSERT INTO institutional_dca_orders (cycle_id, pair, mode, order_type, side, price, quantity, gross_value_usd, fees_usd, net_value_usd, trigger_reason, execution_status, executed_quantity, avg_fill_price, fee_source)
        VALUES (${cycleId},'BTC/USD','live','entry','buy','100','1','100','0','100','seed','filled','1','100','exchange_api')`);
      const { reprocessPendingAdjustments } = await import("../IdcaAccountingAdjustmentLedger");
      const rep = await reprocessPendingAdjustments(cycleId, db);
      expect(rep.confirmed.length).toBe(1);
      // Replay tras confirmación: dedup applied → marcadores avanzan exactos, cero filas nuevas.
      const out3 = await applyReconciledOutcomeAtomic(revised, db);
      expect(out3.skippedReason).toBe("fee_revision_recorded_in_ledger");
      expect((await db.execute(sql`SELECT * FROM institutional_dca_accounting_adjustments WHERE client_order_id='IDCA_buy_pend_e2e'`)).rows.length).toBe(1);
      m = await metaOf();
      expect(Number(m.appliedCostBasisFeeUsd)).toBeCloseTo(0.9, 8);
      expect((m.pendingFeeAdjustmentIds ?? []).length).toBe(0);
      // Agregados corregidos exactamente: capital incluye la fee tardía confirmada.
      const cap = Number((await db.execute(sql`SELECT capital_used_usd FROM institutional_dca_cycles WHERE id=${cycleId}`)).rows[0].capital_used_usd);
      expect(cap).toBeCloseTo(150.9, 2);
      // Un replay más: nada cambia (idempotencia total).
      await applyReconciledOutcomeAtomic(revised, db);
      expect(Number((await db.execute(sql`SELECT capital_used_usd FROM institutional_dca_cycles WHERE id=${cycleId}`)).rows[0].capital_used_usd)).toBeCloseTo(150.9, 2);
    } finally { await pg.close(); }
  });
});
