// TANGO P0 — escritores contables sobre PGlite desechable con los caminos reales:
// ledger tardío/rebates, revisión de fee vía reconciliación atómica, recuperación
// phantom vinculada, edición manual segura, guard de updateCycle, propagación de
// incertidumbre, DCA multi-entrada y aislamiento de par/modo.
import { describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";

const holder = vi.hoisted(() => ({ db: null as any }));
vi.mock("../../../db", () => ({ get db() { return holder.db; }, pool: {} }));

import { makeIdcaPgliteDb, CANDIDATE_MIGRATIONS_ALL } from "./helpers/idcaPgliteDb";
import { applyReconciledOutcomeAtomic } from "../IdcaLiveAtomicApply";
import { recordAccountingAdjustment, reprocessPendingAdjustments, confirmAdjustmentConversion } from "../IdcaAccountingAdjustmentLedger";
import { recoverPhantomBuyLinked } from "../IdcaPhantomRecovery";
import { rebuildCycleAccountingFromOrders, resolveCycleAccountingCertainty, applyCanonicalRebuild } from "../IdcaCanonicalAccounting";
import * as repo from "../IdcaRepository";

const PAIR = "BTC/USD";

async function open(withLedger = true) {
  const ctx = await makeIdcaPgliteDb(withLedger ? CANDIDATE_MIGRATIONS_ALL : []);
  holder.db = ctx.db;
  return ctx;
}
async function seedCycle(db: any, over: Record<string, string | number | boolean> = {}) {
  const res = await db.execute(sql`INSERT INTO institutional_dca_cycles (pair, mode, status, total_quantity, capital_used_usd, total_cost_basis_usd, avg_entry_price, buy_count)
    VALUES (${PAIR},'live','active','0','0','0','0',0) RETURNING id`);
  const id = Number(res.rows[0].id);
  for (const [k, v] of Object.entries(over)) await db.execute(sql.raw(`UPDATE institutional_dca_cycles SET ${k}='${v}' WHERE id=${id}`));
  return id;
}
async function seedIntent(db: any, clientOrderId: string, cycleId: number, side: string, pair = PAIR) {
  await db.execute(sql`INSERT INTO order_intents (client_order_id,exchange,pair,side,volume,status,internal_intent_id,engine_owner,policy_version,execution_mode,lot_id,reason)
    VALUES (${clientOrderId},'revolutx',${pair},${side},'1','accepted_pending',${clientOrderId},'IDCA','IDCA_WP10','live',${String(cycleId)},'IDCA_META:{"reason":"test"}')`);
}
function buy(cycleId: number, client: string, exch: string, cumQty: number, price: number, cumFee: number, fills: string[], terminal = true, over: Record<string, unknown> = {}) {
  const gross = cumQty * price;
  return {
    clientOrderId: client, cycleId, pair: PAIR, exchangeOrderId: exch, feeSource: "venue",
    newStatus: terminal ? "filled" : "partially_filled", mergedFillIds: fills, newFillIds: fills, terminal, fillPrice: price, fillVolume: cumQty, feeUsd: cumFee,
    effect: {
      side: "buy" as const, cumulativeFilledQty: cumQty, cumulativeNetFilledQty: cumQty, cumulativeGrossValueUsd: gross, cumulativeFeesUsd: cumFee,
      cumulativeCostBasisFeeUsd: cumFee, deltaQty: cumQty, deltaGrossValueUsd: gross, deltaFeesUsd: cumFee, deltaCostBasisFeeUsd: cumFee, deltaNetQty: cumQty,
      averagePrice: price, orderType: "safety_buy", triggerReason: "safety_buy", terminal, ...over,
    },
  } as any;
}
function sell(cycleId: number, client: string, exch: string, cumQty: number, cumGross: number, cumFee: number, fills: string[], terminal = true) {
  return {
    clientOrderId: client, cycleId, pair: PAIR, exchangeOrderId: exch, feeSource: "venue",
    newStatus: terminal ? "filled" : "partially_filled", mergedFillIds: fills, newFillIds: fills, terminal, fillPrice: cumGross / cumQty, fillVolume: cumQty, feeUsd: cumFee,
    effect: {
      side: "sell" as const, cumulativeFilledQty: cumQty, cumulativeGrossValueUsd: cumGross, cumulativeFeesUsd: cumFee,
      deltaQty: cumQty, deltaGrossValueUsd: cumGross, deltaFeesUsd: cumFee, averagePrice: cumGross / cumQty,
      closePosition: false, orderType: "take_profit", triggerReason: "take_profit",
    },
  } as any;
}
async function cyc(db: any, id: number) {
  const c = (await db.execute(sql`SELECT * FROM institutional_dca_cycles WHERE id=${id}`)).rows[0];
  return { ...c, qty: Number(c.total_quantity), capital: Number(c.capital_used_usd), cost: Number(c.total_cost_basis_usd), avg: Number(c.avg_entry_price),
    pnl: Number(c.realized_pnl_usd ?? 0), realizedCost: Number(c.realized_cost_basis_usd ?? 0), buys: Number(c.buy_count) };
}
const orders = async (db: any, id: number) => (await db.execute(sql`SELECT * FROM institutional_dca_orders WHERE cycle_id=${id} ORDER BY id`)).rows;
const adjustments = async (db: any, id: number) => (await db.execute(sql`SELECT * FROM institutional_dca_accounting_adjustments WHERE cycle_id=${id} ORDER BY id`)).rows;

/** Invariante central: el ciclo persistido coincide con la reconstrucción canónica desde sus órdenes y ajustes. */
async function expectCycleMatchesCanonical(db: any, id: number) {
  const c = await cyc(db, id);
  const adj = (await adjustments(db, id).catch(() => [])).map((a: any) => ({ id: a.id, orderId: a.order_id, side: a.side, evidenceStatus: a.evidence_status,
    quoteAmountUsd: a.quote_amount_usd == null ? null : Number(a.quote_amount_usd), baseQtyDelta: a.base_qty_delta == null ? null : Number(a.base_qty_delta) }));
  const r = rebuildCycleAccountingFromOrders(await orders(db, id), adj);
  expect(r.blockingIssues).toEqual([]);
  expect(c.qty).toBeCloseTo(r.totalQuantity, 8);
  expect(Math.abs(c.capital - r.capitalUsedUsd)).toBeLessThanOrEqual(0.02);
  expect(Math.abs(c.cost - r.totalCostBasisUsd)).toBeLessThanOrEqual(0.02);
  if (r.sellCount > 0) expect(Math.abs(c.pnl - r.realizedPnlUsd)).toBeLessThanOrEqual(0.03);
  return { c, r };
}

describe("DCA multi-entrada y ventas parciales sucesivas", () => {
  it("varias compras, parciales acumulativos, ventas parciales y cierre terminal coinciden siempre con la reconstrucción canónica", async () => {
    const { pg, db } = await open();
    try {
      const id = await seedCycle(db);
      for (const [c, s] of [["b1", "buy"], ["b2", "buy"], ["b3", "buy"], ["s1", "sell"], ["s2", "sell"], ["s3", "sell"]]) await seedIntent(db, c, id, s);
      await applyReconciledOutcomeAtomic(buy(id, "b1", "xb1", 1, 100, 0.1, ["a"]), db);
      await expectCycleMatchesCanonical(db, id);
      await applyReconciledOutcomeAtomic(buy(id, "b2", "xb2", 0.5, 90, 0.045, ["b"], false), db);
      await applyReconciledOutcomeAtomic(buy(id, "b2", "xb2", 2, 90, 0.18, ["b", "c"]), db);
      let s = await expectCycleMatchesCanonical(db, id);
      expect(s.c.qty).toBeCloseTo(3, 8);
      // Exacto: 280.28. Las columnas DECIMAL(18,2) redondean cada parcial: se admite 1 céntimo de deriva.
      expect(Math.abs(s.c.capital - 280.28)).toBeLessThanOrEqual(0.011);
      expect(s.r.buyCount).toBe(2);
      await applyReconciledOutcomeAtomic(sell(id, "s1", "xs1", 0.5, 55, 0.05, ["d"], false), db);
      await applyReconciledOutcomeAtomic(sell(id, "s1", "xs1", 1, 110, 0.1, ["d", "e"]), db);
      s = await expectCycleMatchesCanonical(db, id);
      expect(s.c.qty).toBeCloseTo(2, 8);
      await applyReconciledOutcomeAtomic(buy(id, "b3", "xb3", 1, 80, 0.08, ["f"]), db);
      await applyReconciledOutcomeAtomic(sell(id, "s2", "xs2", 1.5, 150, 0.15, ["g"]), db);
      s = await expectCycleMatchesCanonical(db, id);
      expect(s.c.qty).toBeCloseTo(1.5, 8);
      expect(s.c.status).toBe("active");
      const closed = await applyReconciledOutcomeAtomic(sell(id, "s3", "xs3", 1.5, 165, 0.16, ["h"]), db);
      expect(closed.sellSettlement).toEqual({ kind: "applied", closed: true, residualQty: 0 });
      s = await expectCycleMatchesCanonical(db, id);
      expect(s.c.status).toBe("closed");
      expect(s.c.qty).toBe(0);
      // Coste total adquirido = coste realizado: ninguna comisión descontada dos veces ni perdida.
      expect(Math.abs(s.c.realizedCost - s.c.cost)).toBeLessThanOrEqual(0.03);
      // Reconstrucción repetida: converge y es idempotente — la primera puede
      // normalizar forma canónica (p.ej. avgEntryPrice=capital/qty tras cierre),
      // pero una segunda reconstrucción sobre el estado ya canónico nunca escribe.
      await db.transaction((tx: any) => applyCanonicalRebuild(tx, id, { writer: "test" }));
      const again = await db.transaction((tx: any) => applyCanonicalRebuild(tx, id, { writer: "test" }));
      expect(again.written).toBe(false);
      // y el estado sigue coincidiendo con la reconstrucción canónica
      await expectCycleMatchesCanonical(db, id);
    } finally { await pg.close(); }
  });

  it("una venta nunca incrementa inventario y una venta mayor que el inventario bloquea la reconstrucción", () => {
    const base = { cycle_id: 1, execution_status: "filled", fees_usd: "0" };
    const b = { ...base, id: 1, side: "buy", quantity: "1", net_value_usd: "100", executed_at: "2026-01-01" };
    const s = { ...base, id: 2, side: "sell", quantity: "0.4", net_value_usd: "44", executed_at: "2026-01-02" };
    const ok = rebuildCycleAccountingFromOrders([s, b]); // desordenadas a propósito
    expect(ok.totalQuantity).toBeCloseTo(0.6, 8);
    expect(ok.realizedPnlUsd).toBeCloseTo(4, 2);
    const bad = rebuildCycleAccountingFromOrders([b, s, { ...s, id: 3, quantity: "0.9", executed_at: "2026-01-03" }]);
    expect(bad.blockingIssues).toEqual(["sell_exceeds_inventory:3"]);
  });

  it("cantidades acumuladas no se suman como ejecuciones independientes y un delta sin su hermano se detecta", () => {
    const row = (id: number, q: string, cum: string, status = "filled") => ({ id, side: "buy", quantity: q, executed_quantity: cum, gross_base_qty: q, net_base_qty: q,
      net_value_usd: String(Number(q) * 100), fees_usd: "0", exchange_order_id: "X", execution_status: status, executed_at: `2026-01-0${id}` });
    const r = rebuildCycleAccountingFromOrders([row(1, "0.4", "0.4", "partial"), row(2, "0.6", "1.0")]);
    expect(r.totalQuantity).toBeCloseTo(1.0, 8);
    expect(r.buyCount).toBe(1);
    const broken = rebuildCycleAccountingFromOrders([row(2, "0.6", "1.0")]);
    expect(broken.blockingIssues[0]).toMatch(/^cumulative_delta_mismatch:X/);
  });

  it("normaliza filas camelCase (Drizzle) y snake_case (SQL crudo) con el mismo resultado", () => {
    const snake = [{ id: 1, side: "buy", quantity: "1", net_value_usd: "100.10", fees_usd: "0.10", execution_status: "filled", gross_base_qty: "1", net_base_qty: "0.999", executed_quantity: "1", exchange_order_id: "A", executed_at: "2026-01-01" }];
    const camel = [{ id: 1, side: "buy", quantity: "1", netValueUsd: "100.10", feesUsd: "0.10", executionStatus: "filled", grossBaseQty: "1", netBaseQty: "0.999", executedQuantity: "1", exchangeOrderId: "A", executedAt: "2026-01-01" }];
    expect(rebuildCycleAccountingFromOrders(snake)).toEqual(rebuildCycleAccountingFromOrders(camel));
    expect(rebuildCycleAccountingFromOrders(snake).totalQuantity).toBeCloseTo(0.999, 8); // fee en base: neto, no bruto
  });
});

describe("ledger de comisiones tardías y rebates", () => {
  async function boughtCycle(db: any) {
    const id = await seedCycle(db);
    await seedIntent(db, "b1", id, "buy"); await seedIntent(db, "s1", id, "sell");
    await applyReconciledOutcomeAtomic(buy(id, "b1", "xb1", 1, 100, 0.1, ["a"]), db);
    return id;
  }

  it("fee tardío en quote, rebate, duplicados y fee en base: aplicados exactamente una vez", async () => {
    const { pg, db } = await open();
    try {
      const id = await boughtCycle(db);
      const late = { evidenceId: "venue-fee-1", cycleId: id, pair: PAIR, exchangeOrderId: "xb1", adjustmentType: "late_fee" as const, feeAsset: "USD", amount: 0.05, source: "venue_statement", evidence: { ref: 1 } };
      const r1 = await recordAccountingAdjustment(late, db);
      expect(r1).toMatchObject({ duplicate: false, evidenceStatus: "confirmed", applied: true });
      let c = await cyc(db, id);
      expect(c.capital).toBeCloseTo(100.15, 2); expect(c.cost).toBeCloseTo(100.15, 2); expect(c.qty).toBeCloseTo(1, 8); expect(c.avg).toBeCloseTo(100.15, 2);
      // Evento duplicado: no-op. Contrato contraauditoría 7521061075: un duplicado
      // de ajuste CONFIRMADO reporta applied:true — el ajuste ya está aplicado
      // contablemente y el caller puede avanzar marcadores con exactitud.
      expect(await recordAccountingAdjustment(late, db)).toMatchObject({ duplicate: true, applied: true });
      expect((await cyc(db, id)).capital).toBeCloseTo(100.15, 2);
      // Misma evidencia con otro importe: conflicto, nada cambia.
      await expect(recordAccountingAdjustment({ ...late, amount: 0.09 }, db)).rejects.toThrow(/IDCA_ADJUSTMENT_EVIDENCE_CONFLICT/);
      // Rebate.
      await recordAccountingAdjustment({ ...late, evidenceId: "venue-rebate-1", adjustmentType: "rebate", amount: -0.03 }, db);
      c = await cyc(db, id);
      expect(c.capital).toBeCloseTo(100.12, 2);
      // Fee en activo base: reduce cantidad, no el coste.
      await recordAccountingAdjustment({ ...late, evidenceId: "venue-basefee-1", adjustmentType: "late_fee", feeAsset: "BTC", amount: 0.001 }, db);
      c = await cyc(db, id);
      expect(c.qty).toBeCloseTo(0.999, 8); expect(c.capital).toBeCloseTo(100.12, 2);
      expect(await adjustments(db, id)).toHaveLength(3);
      await expectCycleMatchesCanonical(db, id);
      expect((await orders(db, id))).toHaveLength(1); // la orden original no se reescribe
      expect(Number((await orders(db, id))[0].fees_usd)).toBeCloseTo(0.1, 2);
    } finally { await pg.close(); }
  });

  it("signos inválidos, cero y evidencia sin id se rechazan sin escribir", async () => {
    const { pg, db } = await open();
    try {
      const id = await boughtCycle(db);
      const base = { cycleId: id, pair: PAIR, exchangeOrderId: "xb1", feeAsset: "USD", source: "t" };
      await expect(recordAccountingAdjustment({ ...base, evidenceId: "e", adjustmentType: "late_fee", amount: -1 }, db)).rejects.toThrow(/SIGN_INVALID/);
      await expect(recordAccountingAdjustment({ ...base, evidenceId: "e", adjustmentType: "rebate", amount: 1 }, db)).rejects.toThrow(/SIGN_INVALID/);
      await expect(recordAccountingAdjustment({ ...base, evidenceId: "e", adjustmentType: "late_fee", amount: 0 }, db)).rejects.toThrow(/AMOUNT_INVALID/);
      await expect(recordAccountingAdjustment({ ...base, evidenceId: " ", adjustmentType: "late_fee", amount: 1 }, db)).rejects.toThrow(/EVIDENCE_ID_REQUIRED/);
      await expect(recordAccountingAdjustment({ ...base, pair: "ETH/USD", evidenceId: "e", adjustmentType: "late_fee", amount: 1 }, db)).rejects.toThrow(/PAIR_MISMATCH/);
      expect(await adjustments(db, id)).toHaveLength(0);
      expect((await cyc(db, id)).capital).toBeCloseTo(100.10, 2);
    } finally { await pg.close(); }
  });

  it("fee en activo sin conversión verificada queda pendiente: no se inventa tipo de cambio y el ciclo queda incierto", async () => {
    const { pg, db } = await open();
    try {
      const id = await boughtCycle(db);
      const r = await recordAccountingAdjustment({ evidenceId: "eur-fee", cycleId: id, pair: PAIR, exchangeOrderId: "xb1", adjustmentType: "late_fee", feeAsset: "EUR", amount: 0.04, source: "venue" }, db);
      expect(r).toMatchObject({ evidenceStatus: "pending_conversion", applied: false });
      let c = await cyc(db, id);
      expect(c.capital).toBeCloseTo(100.10, 2); // desconocido != cero aplicado ni estimado
      expect(c.reconciliation_status).toBe("accounting_uncertain");
      const full = (await holderCycle(db, id));
      expect((await repo.getCycleAccountingCertainty(full)).status).toBe("uncertain");
      expect(repo.cycleAccountingFlag(full).status).toBe("uncertain");
      // Conversión verificada aportada explícitamente: se confirma y el ciclo vuelve a certeza.
      await expect(confirmAdjustmentConversion({ adjustmentId: r.adjustmentId, quoteAmountUsd: 0.045, conversionEvidence: null, source: "x" }, db)).rejects.toThrow(/CONVERSION_EVIDENCE_REQUIRED/);
      await confirmAdjustmentConversion({ adjustmentId: r.adjustmentId, quoteAmountUsd: 0.045, conversionEvidence: { statementLine: 7 }, source: "venue_statement" }, db);
      c = await cyc(db, id);
      expect(c.capital).toBeCloseTo(100.145, 1);
      expect(c.reconciliation_status).toBe("reconciled");
      expect((await repo.getCycleAccountingCertainty(await holderCycle(db, id))).status).toBe("confirmed");
    } finally { await pg.close(); }
  });

  it("evento fuera de orden: el fee llega antes que su orden, queda pendiente y se aplica una sola vez al reprocesar", async () => {
    const { pg, db } = await open();
    try {
      const id = await seedCycle(db);
      await seedIntent(db, "b1", id, "buy");
      const early = await recordAccountingAdjustment({ evidenceId: "early-fee", cycleId: id, pair: PAIR, exchangeOrderId: "xb1", adjustmentType: "late_fee", feeAsset: "USD", amount: 0.07, source: "venue" }, db);
      expect(early).toMatchObject({ evidenceStatus: "pending_review", pendingReason: "order_not_found_yet" });
      await applyReconciledOutcomeAtomic(buy(id, "b1", "xb1", 1, 100, 0.1, ["a"]), db);
      expect((await cyc(db, id)).capital).toBeCloseTo(100.10, 2);
      expect(await reprocessPendingAdjustments(id, db)).toEqual({ confirmed: [early.adjustmentId], stillPending: [] });
      expect((await cyc(db, id)).capital).toBeCloseTo(100.17, 2);
      expect(await reprocessPendingAdjustments(id, db)).toEqual({ confirmed: [], stillPending: [] });
      expect((await cyc(db, id)).capital).toBeCloseTo(100.17, 2);
      await expectCycleMatchesCanonical(db, id);
    } finally { await pg.close(); }
  });

  it("ciclo no derivable de sus órdenes (importado/legacy): el ajuste no se aplica a ciegas", async () => {
    const { pg, db } = await open();
    try {
      const id = await boughtCycle(db);
      await db.execute(sql`UPDATE institutional_dca_cycles SET total_quantity='3', capital_used_usd='300' WHERE id=${id}`); // agregados importados sin órdenes
      const r = await recordAccountingAdjustment({ evidenceId: "f", cycleId: id, pair: PAIR, exchangeOrderId: "xb1", adjustmentType: "late_fee", feeAsset: "USD", amount: 0.05, source: "venue" }, db);
      expect(r).toMatchObject({ evidenceStatus: "pending_review", pendingReason: "cycle_not_derivable_from_orders", applied: false });
      const c = await cyc(db, id);
      expect(c.qty).toBe(3); expect(c.capital).toBe(300);
    } finally { await pg.close(); }
  });

  it("revisión de fee de COMPRA observada por la reconciliación atómica: ledger durable, replay sin doble aplicación", async () => {
    const { pg, db } = await open();
    try {
      const id = await boughtCycle(db);
      const revised = buy(id, "b1", "xb1", 1, 100, 0.15, ["a"]);
      const r = await applyReconciledOutcomeAtomic(revised, db);
      expect(r).toMatchObject({ applied: false, skippedReason: "fee_revision_recorded_in_ledger" });
      expect((await cyc(db, id)).capital).toBeCloseTo(100.15, 2);
      const replay = await applyReconciledOutcomeAtomic(revised, db);
      expect(replay.skippedReason).toBe("no_new_fills");
      expect(await adjustments(db, id)).toHaveLength(1);
      // Rebate posterior (acumulado baja): se registra una vez.
      await applyReconciledOutcomeAtomic(buy(id, "b1", "xb1", 1, 100, 0.12, ["a"]), db);
      expect((await cyc(db, id)).capital).toBeCloseTo(100.12, 2);
      // Una NUEVA revisión a valor nunca visto sí se aplica (no ambigua).
      await applyReconciledOutcomeAtomic(buy(id, "b1", "xb1", 1, 100, 0.18, ["a"]), db);
      expect((await cyc(db, id)).capital).toBeCloseTo(100.18, 2);
      const adj = await adjustments(db, id);
      expect(adj.map((a: any) => [a.adjustment_type, Number(a.amount)])).toEqual([["late_fee", 0.05], ["rebate", -0.03], ["late_fee", 0.06]]);
      // Ambigüedad de orden temporal (contraauditoría): volver a un acumulado
      // YA OBSERVADO sin secuencia venue verificable es indistinguible de un
      // replay obsoleto — fallo cerrado, nada cambia.
      await expect(applyReconciledOutcomeAtomic(buy(id, "b1", "xb1", 1, 100, 0.12, ["a"]), db)).rejects.toThrow(/IDCA_FEE_REVISION_STALE_OR_AMBIGUOUS/);
      expect((await cyc(db, id)).capital).toBeCloseTo(100.18, 2);
      expect((await orders(db, id))).toHaveLength(1);
      await expectCycleMatchesCanonical(db, id);
    } finally { await pg.close(); }
  });

  it("revisión de fee de VENTA ya aplicada (incluso con ciclo cerrado) corrige el PnL realizado una sola vez", async () => {
    const { pg, db } = await open();
    try {
      const id = await boughtCycle(db);
      await applyReconciledOutcomeAtomic(sell(id, "s1", "xs1", 1, 110, 0.1, ["z"]), db);
      let c = await cyc(db, id);
      expect(c.status).toBe("closed"); expect(c.pnl).toBeCloseTo(9.80, 2);
      const revised = sell(id, "s1", "xs1", 1, 110, 0.16, ["z"]);
      expect((await applyReconciledOutcomeAtomic(revised, db)).skippedReason).toBe("fee_revision_recorded_in_ledger");
      c = await cyc(db, id);
      expect(c.pnl).toBeCloseTo(9.74, 2); expect(c.status).toBe("closed"); expect(c.qty).toBe(0);
      await applyReconciledOutcomeAtomic(revised, db);
      expect((await cyc(db, id)).pnl).toBeCloseTo(9.74, 2);
      expect(await adjustments(db, id)).toHaveLength(1);
    } finally { await pg.close(); }
  });

  it("sin la tabla del ledger (migración candidata no aplicada) la revisión de fee falla cerrada y no altera nada", async () => {
    const { pg, db } = await open(false);
    try {
      const id = await boughtCycle(db);
      await expect(applyReconciledOutcomeAtomic(buy(id, "b1", "xb1", 1, 100, 0.15, ["a"]), db)).rejects.toThrow(/IDCA_FEE_ADJUSTMENT_LEDGER_REQUIRED/);
      expect((await cyc(db, id)).capital).toBeCloseTo(100.10, 2);
    } finally { await pg.close(); }
  });
});

async function holderCycle(db: any, id: number) {
  const { institutionalDcaCycles } = await import("@shared/schema");
  const { eq } = await import("drizzle-orm");
  return (await db.select().from(institutionalDcaCycles).where(eq(institutionalDcaCycles.id, id)))[0];
}

describe("recuperación phantom vinculada", () => {
  async function phantomCycle(db: any) {
    const id = await seedCycle(db);
    await seedIntent(db, "b1", id, "buy"); await seedIntent(db, "bp", id, "buy");
    await applyReconciledOutcomeAtomic(buy(id, "b1", "xb1", 1, 100, 0.1, ["a"]), db);
    const ph = await db.execute(sql`INSERT INTO institutional_dca_orders (cycle_id,pair,mode,order_type,buy_index,side,price,quantity,gross_value_usd,fees_usd,net_value_usd,trigger_reason,execution_status,voided_reason,voided_at)
      VALUES (${id},${PAIR},'live','safety_buy',2,'buy','90','0.5','45','0','45','safety_buy','phantom_voided','no_exchange_evidence',NOW()) RETURNING id`);
    return { id, phantomId: Number(ph.rows[0].id) };
  }
  const fill = (over: Record<string, unknown> = {}) => ({ id: "pf1", quantity: 0.5, price: 90, feeAsset: "USD", feeAmount: 0.045, feeEvidence: "venue_amount" as const, ...over });

  it("recupera con evidencia real como nueva orden vinculada, conserva la fantasma y es idempotente", async () => {
    const { pg, db } = await open();
    try {
      const { id, phantomId } = await phantomCycle(db);
      const input = { cycleId: id, pair: PAIR, phantomOrderId: phantomId, exchangeOrderId: "x-recovered", clientOrderId: "bp", fills: [fill()], source: "venue_fills_api" };
      const r = await recoverPhantomBuyLinked(input, db);
      expect(r.recovered).toBe(true);
      let c = await cyc(db, id);
      expect(c.qty).toBeCloseTo(1.5, 8); expect(c.capital).toBeCloseTo(145.15, 2); expect(c.cost).toBeCloseTo(145.15, 2); expect(c.buys).toBe(2);
      const rows = await orders(db, id);
      expect(rows).toHaveLength(3);
      const phantom = rows.find((o: any) => Number(o.id) === phantomId);
      expect(phantom.execution_status).toBe("phantom_voided"); // identidad y rastro conservados
      expect(phantom.voided_reason).toBe("no_exchange_evidence");
      const rec = rows.find((o: any) => Number(o.id) === r.recoveredOrderId);
      expect(rec.idempotency_key).toBe(`phantom_recovery:${phantomId}`);
      expect(rec.raw_exchange_response_json.linkedPhantomOrderId).toBe(phantomId);
      // Replay: sin duplicar cantidad, orden ni capital.
      expect(await recoverPhantomBuyLinked(input, db)).toMatchObject({ recovered: false, alreadyRecovered: true, recoveredOrderId: r.recoveredOrderId });
      c = await cyc(db, id);
      expect(c.qty).toBeCloseTo(1.5, 8); expect(await orders(db, id)).toHaveLength(3);
      // La reconciliación normal del mismo intent ya no puede contabilizarlo otra vez.
      const again = await applyReconciledOutcomeAtomic(buy(id, "bp", "x-recovered", 0.5, 90, 0.045, ["pf1"]), db);
      expect(again.applied).toBe(false);
      expect((await cyc(db, id)).qty).toBeCloseTo(1.5, 8);
      await expectCycleMatchesCanonical(db, id);
      const ev = (await db.execute(sql`SELECT payload_json FROM institutional_dca_events WHERE cycle_id=${id} AND event_type='phantom_buy_recovered_linked'`)).rows;
      expect(ev).toHaveLength(1);
      expect(ev[0].payload_json).toMatchObject({ phantomOrderId: phantomId, recoveredOrderId: r.recoveredOrderId, exchangeOrderId: "x-recovered" });
    } finally { await pg.close(); }
  });

  it("no confirma posiciones sin evidencia suficiente ni fuera de alcance; rollback completo", async () => {
    const { pg, db } = await open();
    try {
      const { id, phantomId } = await phantomCycle(db);
      const base = { cycleId: id, pair: PAIR, phantomOrderId: phantomId, exchangeOrderId: "x-recovered", fills: [fill()], source: "venue" };
      const before = await cyc(db, id);
      const cases: Array<[Record<string, unknown>, RegExp]> = [
        [{ exchangeOrderId: "" }, /EVIDENCE_REQUIRED/],
        [{ fills: [] }, /EVIDENCE_REQUIRED/],
        [{ fills: [fill({ feeEvidence: "unknown" })] }, /fee evidence unknown/],
        [{ fills: [fill({ feeAsset: "EUR" })] }, /no verified conversion/],
        [{ fills: [fill({ feeAmount: null })] }, /fee amount/],
        [{ fills: [fill(), fill()] }, /unique fill ids/],
        [{ fills: [fill({ quantity: 0 })] }, /quantity\/price/],
        [{ pair: "ETH/USD" }, /SCOPE_MISMATCH/],
        [{ exchangeOrderId: "xb1" }, /ALREADY_ACCOUNTED/],
        [{ clientOrderId: "b1" }, /ALREADY_ACCOUNTED: intent already applied/],
        [{ clientOrderId: "missing" }, /INTENT_MISSING/],
      ];
      for (const [over, re] of cases) await expect(recoverPhantomBuyLinked({ ...base, ...over } as any, db)).rejects.toThrow(re);
      const live = (await orders(db, id)).find((o: any) => o.execution_status !== "phantom_voided");
      await expect(recoverPhantomBuyLinked({ ...base, phantomOrderId: Number(live.id) }, db)).rejects.toThrow(/NOT_A_VOIDED_BUY/);
      const after = await cyc(db, id);
      expect([after.qty, after.capital, after.cost, after.buys]).toEqual([before.qty, before.capital, before.cost, before.buys]);
      expect(await orders(db, id)).toHaveLength(2);
      // Comisión cero CONFIRMADA sí es evidencia válida.
      await recoverPhantomBuyLinked({ ...base, fills: [fill({ feeEvidence: "venue_zero", feeAsset: null, feeAmount: 0 })] }, db);
      expect((await cyc(db, id)).capital).toBeCloseTo(145.10, 2);
      // Otra evidencia distinta para la misma fantasma: conflicto.
      await expect(recoverPhantomBuyLinked({ ...base, exchangeOrderId: "x-other" }, db)).rejects.toThrow(/CONFLICT/);
    } finally { await pg.close(); }
  });
});

describe("edición manual segura y guard de escritura genérica", () => {
  const entry = (reason = "corrección de precio") => ({ editedAt: new Date().toISOString(), reason, case: "A", changes: {} } as any);
  async function importedCycle(db: any) {
    const id = await seedCycle(db, { is_imported: true, total_quantity: "1", capital_used_usd: "100", total_cost_basis_usd: "100", avg_entry_price: "100", buy_count: 1 });
    return id;
  }

  it("exige revisión, coherencia cantidad/capital/coste y audita antes/después", async () => {
    const { pg, db } = await open();
    try {
      const id = await importedCycle(db);
      const cur = await holderCycle(db, id);
      const patch = { totalQuantity: "2.00000000", capitalUsedUsd: "190.00", avgEntryPrice: "95.00000000" };
      await expect(repo.updateCycleWithEditAudit(id, patch, entry(), {}, db)).rejects.toThrow(/IDCA_EDIT_REVISION_REQUIRED/);
      await expect(repo.updateCycleWithEditAudit(id, { ...patch, capitalUsedUsd: "500.00" }, entry(), { expectedUpdatedAt: cur.updatedAt }, db)).rejects.toThrow(/IDCA_EDIT_INCOHERENT_ACCOUNTING/);
      await expect(repo.updateCycleWithEditAudit(id, { ...patch, totalQuantity: "0" }, entry(), { expectedUpdatedAt: cur.updatedAt }, db)).rejects.toThrow(/IDCA_EDIT_INCOHERENT_ACCOUNTING/);
      await expect(repo.updateCycleWithEditAudit(id, { ...patch, totalQuantity: "-1" }, entry(), { expectedUpdatedAt: cur.updatedAt }, db)).rejects.toThrow(/IDCA_EDIT_INCOHERENT_ACCOUNTING/);
      await expect(repo.updateCycleWithEditAudit(id, { ...patch, status: "closed" }, entry(), { expectedUpdatedAt: cur.updatedAt }, db)).rejects.toThrow(/IDCA_EDIT_FIELD_NOT_ALLOWED/);
      expect((await cyc(db, id)).qty).toBe(1); // nada escrito
      const updated = await repo.updateCycleWithEditAudit(id, patch, entry(), { expectedUpdatedAt: cur.updatedAt }, db);
      expect(Number(updated.totalCostBasisUsd)).toBeCloseTo(190, 2); // coste derivado coherente, no enviado por el cliente
      const hist = (updated.editHistoryJson as any[]).at(-1);
      expect(hist.accountingBefore).toMatchObject({ totalQuantity: "1.00000000", capitalUsedUsd: "100.00" });
      expect(hist.accountingAfter).toMatchObject({ totalQuantity: "2.00000000", capitalUsedUsd: "190.00", totalCostBasisUsd: "190.00" });
      const ev = (await db.execute(sql`SELECT * FROM institutional_dca_events WHERE cycle_id=${id} AND event_type='imported_cycle_accounting_edited'`)).rows;
      expect(ev).toHaveLength(1);
      // Revisión obsoleta: una segunda edición con el updatedAt antiguo se rechaza.
      await expect(repo.updateCycleWithEditAudit(id, { ...patch, totalQuantity: "2.10000000", capitalUsedUsd: "199.50" }, entry(), { expectedUpdatedAt: cur.updatedAt }, db)).rejects.toThrow(/IDCA_EDIT_REVISION_CONFLICT/);
      // Edición no contable (notas) no requiere revisión.
      await repo.updateCycleWithEditAudit(id, { importNotes: "nota" }, entry("nota"), {}, db);
      expect((await cyc(db, id)).qty).toBe(2);
    } finally { await pg.close(); }
  });

  it("rechaza editar contabilidad si hay fills contabilizados, intents en vuelo, ciclo cerrado o no importado", async () => {
    const { pg, db } = await open();
    try {
      const patch = { totalQuantity: "2.00000000", capitalUsedUsd: "190.00", avgEntryPrice: "95.00000000" };
      const withIntent = await importedCycle(db);
      await seedIntent(db, "pending-buy", withIntent, "buy");
      await expect(repo.updateCycleWithEditAudit(withIntent, patch, entry(), { expectedUpdatedAt: (await holderCycle(db, withIntent)).updatedAt }, db)).rejects.toThrow(/IDCA_EDIT_BLOCKED_BY_PENDING_INTENTS: pending-buy/);

      // Un fill real llega entre la carga del formulario y el guardado.
      const stale = (await holderCycle(db, withIntent)).updatedAt;
      await new Promise(r => setTimeout(r, 5));
      await applyReconciledOutcomeAtomic(buy(withIntent, "pending-buy", "xf", 0.5, 90, 0.045, ["f1"], true, { triggerReason: "safety_buy" }), db);
      const afterFill = await cyc(db, withIntent);
      await expect(repo.updateCycleWithEditAudit(withIntent, patch, entry(), { expectedUpdatedAt: stale }, db)).rejects.toThrow(/IDCA_EDIT_REVISION_CONFLICT/);
      await expect(repo.updateCycleWithEditAudit(withIntent, patch, entry(), { expectedUpdatedAt: (await holderCycle(db, withIntent)).updatedAt }, db)).rejects.toThrow(/IDCA_EDIT_BLOCKED_BY_FILLS/);
      const still = await cyc(db, withIntent);
      expect([still.qty, still.capital]).toEqual([afterFill.qty, afterFill.capital]); // el fill no se pierde ni se pisa

      const closed = await importedCycle(db);
      await db.execute(sql`UPDATE institutional_dca_cycles SET status='closed' WHERE id=${closed}`);
      await expect(repo.updateCycleWithEditAudit(closed, patch, entry(), { expectedUpdatedAt: (await holderCycle(db, closed)).updatedAt }, db)).rejects.toThrow(/IDCA_EDIT_BLOCKED_CYCLE_CLOSED/);
      const engineCycle = await seedCycle(db, { total_quantity: "1", capital_used_usd: "100", avg_entry_price: "100" });
      await expect(repo.updateCycleWithEditAudit(engineCycle, patch, entry(), { expectedUpdatedAt: (await holderCycle(db, engineCycle)).updatedAt }, db)).rejects.toThrow(/IDCA_EDIT_BLOCKED_NOT_IMPORTED/);
    } finally { await pg.close(); }
  });

  it("updateCycle genérico no puede escribir campos contables sin declararse escritor contable", async () => {
    const { pg, db } = await open();
    try {
      const id = await seedCycle(db, { total_quantity: "1", capital_used_usd: "100", total_cost_basis_usd: "100", avg_entry_price: "100", buy_count: "1" });
      for (const field of repo.CYCLE_ACCOUNTING_FIELDS) {
        await expect(repo.updateCycle(id, { [field]: "999" } as any)).rejects.toThrow(/IDCA_ACCOUNTING_WRITE_REQUIRES_WRITER/);
      }
      await expect(repo.updateCycle(id, { soloSalida: true, totalQuantity: "5" } as any)).rejects.toThrow(/IDCA_ACCOUNTING_WRITE_REQUIRES_WRITER: totalQuantity/);
      expect((await cyc(db, id)).qty).toBe(1);
      await repo.updateCycle(id, { soloSalida: true } as any); // patch no contable: permitido
      // Counter-audit: una etiqueta no registrada ya no es suficiente — se rechaza antes de tocar la DB.
      await expect(repo.updateCycle(id, { totalQuantity: "1.50000000" } as any, { accountingWriter: "test.writer" })).rejects.toThrow(/IDCA_ACCOUNTING_WRITER_NOT_AUTHORIZED/);
      expect((await cyc(db, id)).qty).toBe(1);
      // Escritor registrado pero sin modo declarado: rechazado.
      await expect(repo.updateCycle(id, { totalQuantity: "1.50000000" } as any, { accountingWriter: "IdcaExitExecutor.updateCycleAfterSell" })).rejects.toThrow(/IDCA_ACCOUNTING_MODE_REQUIRED/);
      // Escritor registrado en modo prohibido (exit writer en live): rechazado.
      await expect(repo.updateCycle(id, { totalQuantity: "1.50000000" } as any, { accountingWriter: "IdcaExitExecutor.updateCycleAfterSell", mode: "live" })).rejects.toThrow(/IDCA_ACCOUNTING_MODE_FORBIDDEN/);
      // Campo fuera del contrato del escritor: rechazado.
      await expect(repo.updateCycle(id, { totalCostBasisUsd: "5" } as any, { accountingWriter: "IdcaEngine.armTakeProfit", mode: "simulation" })).rejects.toThrow(/IDCA_ACCOUNTING_FIELDS_OUTSIDE_CONTRACT/);
      expect((await cyc(db, id)).qty).toBe(1);
      // El modo declarado debe coincidir con el persistido: ciclo live + modo simulation declarado → rechazado.
      await expect(repo.updateCycle(id, { totalQuantity: "1.50000000" } as any, { accountingWriter: "IdcaExitExecutor.updateCycleAfterSell", mode: "simulation" })).rejects.toThrow(/IDCA_ACCOUNTING_MODE_MISMATCH/);
      // Escritura live de posición sin evidencia de fill: rechazada.
      await expect(repo.updateCycle(id, { totalQuantity: "1.50000000" } as any, { accountingWriter: "IdcaEngine.checkSafetyBuy", mode: "live" })).rejects.toThrow(/IDCA_ACCOUNTING_LIVE_REQUIRES_EVIDENCE/);
      // Counter-audit S1: en LIVE ya NO se permite ninguna escritura absoluta de posición por el
      // canal genérico aunque el escritor esté registrado y lleve evidencia — los fills live se
      // escriben exclusivamente como deltas sobre la fila fresca o por la transacción atómica.
      await expect(repo.updateCycle(id, { totalQuantity: "1.50000000", capitalUsedUsd: "100.00", totalCostBasisUsd: "100.00", avgEntryPrice: "66.66666667", buyCount: 1 } as any, { accountingWriter: "IdcaEngine.checkSafetyBuy", mode: "live", evidence: "ex-test-fill-1", fillIds: ["fill-ex-test-fill-1"] })).rejects.toThrow(/IDCA_ACCOUNTING_LIVE_ABSOLUTE_FORBIDDEN/);
      expect((await cyc(db, id)).qty).toBe(1);
      // La escritura live correcta es el delta unificado: se aplica sobre la fila fresca y queda permitida.
      await repo.applyBuyFillAccounting(id, {} as any, { qtyDelta: 0.5, costUsdDelta: 50, buyCountDelta: 1 },
        { accountingWriter: "IdcaEngine.checkSafetyBuy", mode: "live", evidence: "ex-test-fill-1", fillIds: ["fill-ex-test-fill-1"], orderData: { cycleId: id, pair: "BTC/USD", mode: "live", orderType: "safety_buy", side: "buy", price: "100", quantity: "0.5", grossValueUsd: "50", feesUsd: "0", netValueUsd: "50", triggerReason: "t", executionStatus: "filled", exchangeOrderId: "ex-test-fill-1" } as any });
      expect((await cyc(db, id)).qty).toBe(1.5);
      // Invariantes contables: cantidad negativa se rechaza dentro de la transacción sin persistir (simulation).
      await expect(repo.updateCycle(id, { totalQuantity: "-2" } as any, { accountingWriter: "IdcaEngine.checkSafetyBuy", mode: "simulation", evidence: "ex-test-fill-2" })).rejects.toThrow(/IDCA_ACCOUNTING_(INVARIANT_VIOLATION|MODE_MISMATCH)/);
      expect((await cyc(db, id)).qty).toBe(1.5);
    } finally { await pg.close(); }
  });
});

describe("incertidumbre, evidencia histórica insuficiente y aislamiento", () => {
  it("fee desconocido, fee estimado y ejecución desconocida nunca se presentan como confirmados", () => {
    const o = (id: number, over: Record<string, unknown>) => ({ id, side: "buy", quantity: "1", net_value_usd: "100", fees_usd: "0", execution_status: "filled", executed_at: `2026-01-0${id}`, ...over });
    const unknownFee = resolveCycleAccountingCertainty({ status: "active" }, [o(1, { fee_source: "legacy_unknown", needs_verification_reason: "fee_unknown_reconciled_fill" })]);
    expect(unknownFee).toEqual({ status: "uncertain", reasons: ["fee_unknown:1"], structuralReasons: [], monetaryReasons: ["fee_unknown:1"], kind: "monetary" });
    // Counter-audit: una fee estimada en live ya no es evidencia confirmada.
    expect(resolveCycleAccountingCertainty({ status: "active" }, [o(1, { fee_source: "inferred_from_default_pct" })]).reasons).toEqual(["fee_evidence_unknown:1:inferred_from_default_pct"]);
    // En simulation la estimación es el modelo mismo: no es incertidumbre.
    expect(resolveCycleAccountingCertainty({ status: "active" }, [o(1, { fee_source: "inferred_from_default_pct", mode: "simulation" })]).status).toBe("confirmed");
    const pendingExec = rebuildCycleAccountingFromOrders([o(1, { fee_source: "exchange_api" }), o(2, { execution_status: "execution_unknown_pending_reconciliation" })]);
    expect(pendingExec.totalQuantity).toBe(1); // lo incierto no se contabiliza por anticipado
    expect(pendingExec.structuralReasons).toEqual(["execution_pending_evidence:2:execution_unknown_pending_reconciliation"]);
    expect(resolveCycleAccountingCertainty({ status: "needs_reconciliation" }, [o(1, {})]).status).toBe("uncertain");
    expect(resolveCycleAccountingCertainty({ status: "active" }, [o(1, { fee_source: "exchange_api" })])).toEqual({ status: "confirmed", reasons: [], structuralReasons: [], monetaryReasons: [], kind: "none" });
    // Cero confirmado por el venue es certeza; ausencia de datos no.
    expect(rebuildCycleAccountingFromOrders([o(1, { quantity: "0" })]).uncertaintyReasons).toEqual(["fee_evidence_unknown:1:empty", "buy_without_positive_data:1"]);
  });

  it("la reconstrucción con evidencia incierta marca el ciclo y no lo declara reconciliado", async () => {
    const { pg, db } = await open();
    try {
      const id = await seedCycle(db);
      await db.execute(sql`INSERT INTO institutional_dca_orders (cycle_id,pair,mode,order_type,side,price,quantity,gross_value_usd,fees_usd,net_value_usd,execution_status,fee_source,needs_verification_reason)
        VALUES (${id},${PAIR},'live','safety_buy','buy','100','1','100','0','100','filled','legacy_unknown','fee_unknown_reconciled_fill')`);
      const r = await db.transaction((tx: any) => applyCanonicalRebuild(tx, id, { writer: "test" }));
      expect(r.written).toBe(true);
      const c = await cyc(db, id);
      expect(c.qty).toBe(1);
      expect(c.reconciliation_status).toBe("accounting_uncertain");
      expect(c.reconciliation_blocked_reason).toBe("fee_unknown:1");
    } finally { await pg.close(); }
  });

  it("órdenes de otro par o modo dentro del ciclo bloquean la reconstrucción con rollback (sin contaminación REAL/SHADOW ni de pares)", async () => {
    const { pg, db } = await open();
    try {
      const id = await seedCycle(db, { total_quantity: "1", capital_used_usd: "100" });
      await db.execute(sql`INSERT INTO institutional_dca_orders (cycle_id,pair,mode,order_type,side,price,quantity,gross_value_usd,fees_usd,net_value_usd,execution_status)
        VALUES (${id},'ETH/USD','live','safety_buy','buy','10','1','10','0','10','filled'), (${id},${PAIR},'simulation','safety_buy','buy','10','1','10','0','10','filled')`);
      await expect(db.transaction((tx: any) => applyCanonicalRebuild(tx, id, { writer: "test" }))).rejects.toThrow(/IDCA_CANONICAL_REBUILD_BLOCKED: foreign_scope_orders/);
      expect((await cyc(db, id)).qty).toBe(1);
      // Aplicación atómica: intent de otro par o ciclo en modo no-live se rechaza.
      const sim = await seedCycle(db, { mode: "simulation" });
      await seedIntent(db, "sim-buy", sim, "buy");
      await expect(applyReconciledOutcomeAtomic(buy(sim, "sim-buy", "xs", 1, 100, 0.1, ["q"]), db)).rejects.toThrow(/IDCA_CYCLE_MODE_MISMATCH/);
      await seedIntent(db, "eth-buy", id, "buy", "ETH/USD");
      await expect(applyReconciledOutcomeAtomic(buy(id, "eth-buy", "xe", 1, 100, 0.1, ["q"]), db)).rejects.toThrow(/IDCA_INTENT_PAIR_MISMATCH/);
      expect((await orders(db, sim))).toHaveLength(0);
    } finally { await pg.close(); }
  });

  it("fallo intermedio de transacción: el ajuste, la orden y el ciclo se revierten juntos", async () => {
    const { pg, db } = await open();
    try {
      const id = await seedCycle(db);
      await seedIntent(db, "b1", id, "buy");
      await applyReconciledOutcomeAtomic(buy(id, "b1", "xb1", 1, 100, 0.1, ["a"]), db);
      await db.execute(sql`CREATE OR REPLACE FUNCTION fail_event() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'induced_failure'; END; $$ LANGUAGE plpgsql`);
      await db.execute(sql`CREATE TRIGGER t_fail BEFORE INSERT ON institutional_dca_events FOR EACH ROW EXECUTE FUNCTION fail_event()`);
      await expect(recordAccountingAdjustment({ evidenceId: "x", cycleId: id, pair: PAIR, exchangeOrderId: "xb1", adjustmentType: "late_fee", feeAsset: "USD", amount: 0.05, source: "v" }, db)).rejects.toThrow(/induced_failure/);
      expect(await adjustments(db, id)).toHaveLength(0);
      expect((await cyc(db, id)).capital).toBeCloseTo(100.10, 2);
      // "Reinicio": se elimina el fallo y el mismo evento se reintenta con éxito, una sola vez.
      await db.execute(sql`DROP TRIGGER t_fail ON institutional_dca_events`);
      await recordAccountingAdjustment({ evidenceId: "x", cycleId: id, pair: PAIR, exchangeOrderId: "xb1", adjustmentType: "late_fee", feeAsset: "USD", amount: 0.05, source: "v" }, db);
      await recordAccountingAdjustment({ evidenceId: "x", cycleId: id, pair: PAIR, exchangeOrderId: "xb1", adjustmentType: "late_fee", feeAsset: "USD", amount: 0.05, source: "v" }, db);
      expect((await cyc(db, id)).capital).toBeCloseTo(100.15, 2);
      expect(await adjustments(db, id)).toHaveLength(1);
    } finally { await pg.close(); }
  });
});

describe("S4: unicidad phantom cross-cycle", () => {
  it("la misma evidencia de venue no puede recuperarse en dos ciclos distintos", async () => {
    const { pg, db } = await open();
    try {
      const seedPhantom = async () => {
        const res = await db.execute(sql`INSERT INTO institutional_dca_cycles (pair, mode, status, total_quantity, capital_used_usd, total_cost_basis_usd, avg_entry_price, buy_count)
          VALUES ('BTC/USD','live','active','1','100','100','100',1) RETURNING id`);
        const cycleId = res.rows[0].id as number;
        const ph = await db.execute(sql`INSERT INTO institutional_dca_orders (cycle_id, pair, mode, order_type, buy_index, side, price, quantity, gross_value_usd, fees_usd, net_value_usd, trigger_reason, execution_status, voided_reason, voided_at)
          VALUES (${cycleId},'BTC/USD','live','safety_buy',2,'buy','90','0.5','45','0','45','safety_buy','phantom_voided','no_exchange_evidence',NOW()) RETURNING id`);
        return { cycleId, phantomId: Number(ph.rows[0].id) };
      };
      const c1 = await seedPhantom();
      const c2 = await seedPhantom();
      const fills = [{ id: "xf1", quantity: 0.5, price: 90, feeEvidence: "venue_zero" as const }];
      const first = await recoverPhantomBuyLinked({ cycleId: c1.cycleId, pair: "BTC/USD", phantomOrderId: c1.phantomId, exchangeOrderId: "x-shared-evidence", fills, source: "venue_fills_api" }, db);
      expect(first.recovered).toBe(true);
      // Same venue evidence into a DIFFERENT cycle → durable cross-cycle conflict.
      await expect(recoverPhantomBuyLinked({ cycleId: c2.cycleId, pair: "BTC/USD", phantomOrderId: c2.phantomId, exchangeOrderId: "x-shared-evidence", fills, source: "venue_fills_api" }, db))
        .rejects.toThrow(/CROSS_CYCLE_CONFLICT/);
      // No quantity/capital duplicated: cycle 2 remains exactly as seeded.
      const row2 = (await db.execute(sql`SELECT total_quantity, capital_used_usd FROM institutional_dca_cycles WHERE id=${c2.cycleId}`)).rows[0];
      expect(Number(row2.total_quantity)).toBeCloseTo(1, 8);
      expect(Number(row2.capital_used_usd)).toBeCloseTo(100, 2);
    } finally { await pg.close(); }
  });
});

describe("re-reconciliación de compra ya contabilizada por el motor (recorrido operativo real)", () => {
  it("REPRO: motor contabiliza vía escritura unificada, reconciliador posterior NO debe duplicar ni lanzar spam", async () => {
    const { pg, db } = await open();
    try {
      const cycleId = await seedCycle(db, { total_quantity: "1", capital_used_usd: "100", total_cost_basis_usd: "100", avg_entry_price: "100", buy_count: "1" });
      await db.execute(sql`INSERT INTO order_intents (client_order_id,exchange,pair,side,volume,status,internal_intent_id,engine_owner,policy_version,execution_mode,lot_id,reason)
        VALUES ('IDCA_buy_engine_path','revolutx','BTC/USD','buy','0.5','accepted_pending','IDCA_buy_engine_path','IDCA','IDCA_WP10','live',${String(cycleId)},'IDCA_META:{"reason":"safety_buy"}')`);
      // 1. Flujo inmediato del motor: la compra se contabiliza por la escritura
      //    unificada (como hace checkSafetyBuy tras submitAndReconcile con defer).
      await repo.applyBuyFillAccounting(cycleId, { lastBuyAt: new Date() } as any,
        { qtyDelta: 0.5, costUsdDelta: 50.25, buyCountDelta: 1 },
        { accountingWriter: "IdcaEngine.checkSafetyBuy", mode: "live", evidence: "ox1", fillIds: ["fb1"],
          orderData: { cycleId, pair: "BTC/USD", mode: "live", orderType: "safety_buy", side: "buy",
            price: "100", quantity: "0.5", grossValueUsd: "50", feesUsd: "0.25", netValueUsd: "50.25",
            triggerReason: "safety", executionStatus: "filled", executedQuantity: "0.5", avgFillPrice: "100",
            grossBaseQty: "0.5", netBaseQty: "0.5",
            exchangeOrderId: "ox1", feeSource: "exchange_api" } as any,
          dbInstance: db });
      const mid = (await db.execute(sql`SELECT total_quantity, capital_used_usd FROM institutional_dca_cycles WHERE id=${cycleId}`)).rows[0];
      expect(Number(mid.total_quantity)).toBeCloseTo(1.5, 8);

      // 2. Tick posterior: reconcilePendingIntents reprocesa el intent (meta sin
      //    aplicar) con los acumulados reales — no debe duplicar ni explotar.
      const reapply = await applyReconciledOutcomeAtomic({
        clientOrderId: "IDCA_buy_engine_path", cycleId, pair: "BTC/USD", exchangeOrderId: "ox1", feeSource: "venue",
        newStatus: "filled", mergedFillIds: ["fb1"], newFillIds: ["fb1"], terminal: true,
        feeEvidence: [{id:"fb1",qty:0.5,price:100,fee:0.25,feeAsset:"USD",feeEvidence:"venue_amount"}],
        fillPrice: 100, fillVolume: 0.5, feeUsd: 0.25,
        effect: {
          side: "buy", cumulativeFilledQty: 0.5, cumulativeNetFilledQty: 0.5,
          cumulativeGrossValueUsd: 50, cumulativeFeesUsd: 0.25, cumulativeCostBasisFeeUsd: 0.25,
          deltaQty: 0.5, deltaGrossValueUsd: 50, deltaFeesUsd: 0.25, averagePrice: 100,
          terminal: true, orderType: "safety_buy", triggerReason: "safety_buy",
        },
      } as any, db);

      const after = (await db.execute(sql`SELECT total_quantity, capital_used_usd FROM institutional_dca_cycles WHERE id=${cycleId}`)).rows[0];
      // INVARIANTE: la cantidad jamás se duplica.
      expect(Number(after.total_quantity)).toBeCloseTo(1.5, 8);
      expect(Number(mid.capital_used_usd)).toBeCloseTo(Number(after.capital_used_usd), 2);
      // El intent queda marcado como aplicado — sale del conjunto pendiente.
      const intentRow = (await db.execute(sql`SELECT reason FROM order_intents WHERE client_order_id='IDCA_buy_engine_path'`)).rows[0];
      expect(String(intentRow.reason)).toContain('"appliedQty":0.5');
      expect(reapply.alreadyApplied).toBe(true);
    } finally { await pg.close(); }
  });

  const seedAdoptionScenario = async (db: any, rowOverrides: Record<string, string>) => {
    const cycleId = await seedCycle(db, { total_quantity: "1.5", capital_used_usd: "150.25", total_cost_basis_usd: "150.25", avg_entry_price: "100", buy_count: "2" });
    await db.execute(sql`INSERT INTO order_intents (client_order_id,exchange,pair,side,volume,status,internal_intent_id,engine_owner,policy_version,execution_mode,lot_id,reason)
      VALUES ('IDCA_buy_adopt','revolutx','BTC/USD','buy','0.5','accepted_pending','IDCA_buy_adopt','IDCA','IDCA_WP10','live',${String(cycleId)},'IDCA_META:{"reason":"safety_buy"}')`);
    const price = rowOverrides.price ?? "100";
    const net = rowOverrides.net ?? "0.5";
    const side = rowOverrides.side ?? "buy";
    await db.execute(sql`INSERT INTO institutional_dca_orders (cycle_id, pair, mode, order_type, side, price, quantity, gross_value_usd, fees_usd, net_value_usd, trigger_reason, execution_status, executed_quantity, avg_fill_price, gross_base_qty, net_base_qty, exchange_order_id, fee_source)
      VALUES (${cycleId},'BTC/USD','live','safety_buy',${side},${price},'0.5','50','0.25','50.25','safety','filled','0.5',${price},'0.5',${net},'ox1','exchange_api')`);
    return cycleId;
  };
  const reapplyAdopt = (cycleId: number, db: any) => applyReconciledOutcomeAtomic({
    clientOrderId: "IDCA_buy_adopt", cycleId, pair: "BTC/USD", exchangeOrderId: "ox1", feeSource: "venue",
    newStatus: "filled", mergedFillIds: ["fb1"], newFillIds: ["fb1"], terminal: true,
        feeEvidence: [{id:"fb1",qty:0.5,price:100,fee:0.25,feeAsset:"USD",feeEvidence:"venue_amount"}],
    fillPrice: 100, fillVolume: 0.5, feeUsd: 0.25,
    effect: {
      side: "buy", cumulativeFilledQty: 0.5, cumulativeNetFilledQty: 0.5,
      cumulativeGrossValueUsd: 50, cumulativeFeesUsd: 0.25, cumulativeCostBasisFeeUsd: 0.25,
      deltaQty: 0.5, deltaGrossValueUsd: 50, deltaFeesUsd: 0.25, averagePrice: 100,
      terminal: true, orderType: "safety_buy", triggerReason: "safety_buy",
    },
  } as any, db);

  it("adopción verificada: misma cantidad con PRECIO diferente NO se adopta — evidencia contradictoria falla cerrado", async () => {
    const { pg, db } = await open();
    try {
      const cycleId = await seedAdoptionScenario(db, { price: "95" });
      await expect(reapplyAdopt(cycleId, db)).rejects.toThrow(/IDCA_ADOPTION_EVIDENCE_MISMATCH/);
      // Nada quedó adoptado ni duplicado.
      const intentRow = (await db.execute(sql`SELECT reason FROM order_intents WHERE client_order_id='IDCA_buy_adopt'`)).rows[0];
      expect(String(intentRow.reason)).not.toContain("appliedQty");
    } finally { await pg.close(); }
  });

  it("adopción verificada: misma cantidad bruta con NETO/comisiones diferentes NO se adopta", async () => {
    const { pg, db } = await open();
    try {
      const cycleId = await seedAdoptionScenario(db, { net: "0.4" });
      await expect(reapplyAdopt(cycleId, db)).rejects.toThrow(/IDCA_ADOPTION_EVIDENCE_MISMATCH/);
    } finally { await pg.close(); }
  });

  it("adopción verificada: fila de cobertura con lado incorrecto NO se adopta", async () => {
    const { pg, db } = await open();
    try {
      const cycleId = await seedAdoptionScenario(db, { side: "sell" });
      await expect(reapplyAdopt(cycleId, db)).rejects.toThrow(/IDCA_ADOPTION_EVIDENCE_MISMATCH/);
    } finally { await pg.close(); }
  });

  it("adopción verificada: cobertura coherente en cantidad, precio, neto y lado SÍ se adopta (control)", async () => {
    const { pg, db } = await open();
    try {
      const cycleId = await seedAdoptionScenario(db, {});
      const r = await reapplyAdopt(cycleId, db);
      expect(r.alreadyApplied).toBe(true);
      const after = (await db.execute(sql`SELECT total_quantity FROM institutional_dca_cycles WHERE id=${cycleId}`)).rows[0];
      expect(Number(after.total_quantity)).toBeCloseTo(1.5, 8);
    } finally { await pg.close(); }
  });
});

describe("fills parciales mixtos motor+reconciliador — resolución exacta (apartado 4)", () => {
  // Escenario: el motor contabiliza fill1 (0.3 @ 100, fee quote 0.15 + fee base 0.00075) por escritura
  // unificada. El reconciliador observa después fill1+fill2 (acumulado 0.5,
  // gross 50, fees 0.375, neto 0.49875). El residual exacto (0.2, gross 20,
  // fee quote 0.10 + fee base 0.0005) debe aplicarse UNA vez — sin throw, sin doble contabilización.
  const seedMixed = async (db: any, writer: string | null) => {
    const cycleId = await seedCycle(db, { total_quantity: "1.29925", capital_used_usd: "130.15", total_cost_basis_usd: "130.15", avg_entry_price: "100", buy_count: "2" });
    await db.execute(sql`INSERT INTO order_intents (client_order_id,exchange,pair,side,volume,status,internal_intent_id,engine_owner,policy_version,execution_mode,lot_id,reason)
      VALUES ('IDCA_buy_mixed','revolutx','BTC/USD','buy','0.5','accepted_pending','IDCA_buy_mixed','IDCA','IDCA_WP10','live',${String(cycleId)},'IDCA_META:{"reason":"safety_buy"}')`);
    // Fila del motor: cubre fill1 exactamente (0.3 bruto, 0.29925 neto, gross 30, fee USD equivalente 0.225).
    if (writer) {
      await db.execute(sql`INSERT INTO institutional_dca_orders (cycle_id, pair, mode, order_type, side, price, quantity, gross_value_usd, fees_usd, net_value_usd, trigger_reason, execution_status, executed_quantity, avg_fill_price, gross_base_qty, net_base_qty, exchange_order_id, fee_source, accounting_writer, fill_ids_json)
        VALUES (${cycleId},'BTC/USD','live','safety_buy','buy','100','0.3','30','0.225','30.15','safety','filled','0.3','100','0.3','0.29925','oxm','exchange_api',${writer},${JSON.stringify(["f1","f1-base"])})`);
    } else {
      await db.execute(sql`INSERT INTO institutional_dca_orders (cycle_id, pair, mode, order_type, side, price, quantity, gross_value_usd, fees_usd, net_value_usd, trigger_reason, execution_status, executed_quantity, avg_fill_price, gross_base_qty, net_base_qty, exchange_order_id, fee_source)
        VALUES (${cycleId},'BTC/USD','live','safety_buy','buy','100','0.3','30','0.15','30.15','safety','filled','0.3','100','0.3','0.29925','oxm','exchange_api')`);
    }
    return cycleId;
  };
  const reapplyMixed = (cycleId: number, db: any) => applyReconciledOutcomeAtomic({
    clientOrderId: "IDCA_buy_mixed", cycleId, pair: "BTC/USD", exchangeOrderId: "oxm", feeSource: "venue",
    newStatus: "filled", mergedFillIds: ["f1", "f1-base", "f2", "f2-base"], newFillIds: ["f1", "f1-base", "f2", "f2-base"],
    feeEvidence: [
      {id:"f1",qty:0.15,price:100,fee:0.15,feeAsset:"USD",feeEvidence:"venue_amount"},
      {id:"f1-base",qty:0.15,price:100,fee:0.00075,feeAsset:"BTC",feeEvidence:"venue_amount"},
      {id:"f2",qty:0.1,price:100,fee:0.10,feeAsset:"USD",feeEvidence:"venue_amount"},
      {id:"f2-base",qty:0.1,price:100,fee:0.0005,feeAsset:"BTC",feeEvidence:"venue_amount"},
    ], terminal: true,
    fillPrice: 100, fillVolume: 0.5, feeUsd: 0.375,
    effect: {
      side: "buy", cumulativeFilledQty: 0.5, cumulativeNetFilledQty: 0.49875,
      cumulativeGrossValueUsd: 50, cumulativeFeesUsd: 0.375, cumulativeCostBasisFeeUsd: 0.25,
      deltaQty: 0.5, deltaGrossValueUsd: 50, deltaFeesUsd: 0.375, averagePrice: 100,
      terminal: true, orderType: "safety_buy", triggerReason: "safety_buy",
    },
  } as any, db);

  it("fill1 del motor + fill2 del reconciliador: residual exacto aplicado una sola vez, sin reconciliación manual", async () => {
    const { pg, db } = await open();
    try {
      const cycleId = await seedMixed(db, "IdcaEngine.checkSafetyBuy");
      const r = await reapplyMixed(cycleId, db);
      expect(r.quantityApplied).toBeCloseTo(0.2, 8);
      // Posición final: 1.29925 + residual neto (0.49875-0.29925=0.1995) = 1.49875
      const after = (await db.execute(sql`SELECT total_quantity, capital_used_usd FROM institutional_dca_cycles WHERE id=${cycleId}`)).rows[0];
      expect(Number(after.total_quantity)).toBeCloseTo(1.49875, 6);
      // Capital: 130.15 + residual gross 20 + residual fee 0.10 = 150.25
      expect(Number(after.capital_used_usd)).toBeCloseTo(150.25, 2);
      // La fila del reconciliador queda con procedencia y fills vinculados.
      const rows = (await db.execute(sql`SELECT accounting_writer, fill_ids_json, quantity FROM institutional_dca_orders WHERE cycle_id=${cycleId} AND exchange_order_id='oxm' ORDER BY id`)).rows;
      expect(rows.length).toBe(2);
      expect(String(rows[1].accounting_writer)).toBe("IdcaLiveAtomicApply");
      expect(JSON.parse(String(rows[0].fill_ids_json)).sort()).toEqual(["f1","f1-base"]);
      expect(JSON.parse(String(rows[1].fill_ids_json)).sort()).toEqual(["f2","f2-base"]);
      // Replay: no-op exacto, nada se duplica.
      const r2 = await reapplyMixed(cycleId, db);
      expect(r2.quantityApplied).toBe(0);
      const final = (await db.execute(sql`SELECT total_quantity FROM institutional_dca_cycles WHERE id=${cycleId}`)).rows[0];
      expect(Number(final.total_quantity)).toBeCloseTo(1.49875, 6);
    } finally { await pg.close(); }
  });

  it("fila externa SIN procedencia durable: fallo cerrado, nada se aplica", async () => {
    const { pg, db } = await open();
    try {
      const cycleId = await seedMixed(db, null);
      await expect(reapplyMixed(cycleId, db)).rejects.toThrow(/IDCA_LEGACY_ACCOUNTING_EVIDENCE_REQUIRED/);
      const after = (await db.execute(sql`SELECT total_quantity FROM institutional_dca_cycles WHERE id=${cycleId}`)).rows[0];
      expect(Number(after.total_quantity)).toBeCloseTo(1.29925, 6);
    } finally { await pg.close(); }
  });

  it("cobertura externa contradictoria (excede el acumulado venue): fallo cerrado", async () => {
    const { pg, db } = await open();
    try {
      const cycleId = await seedMixed(db, "IdcaEngine.checkSafetyBuy");
      // La fila del motor inflada: cubre 0.6 cuando el venue solo reporta 0.5.
      await db.execute(sql`UPDATE institutional_dca_orders SET executed_quantity='0.6', gross_base_qty='0.6', quantity='0.6' WHERE cycle_id=${cycleId} AND exchange_order_id='oxm'`);
      await expect(reapplyMixed(cycleId, db)).rejects.toThrow();
      const after = (await db.execute(sql`SELECT total_quantity FROM institutional_dca_cycles WHERE id=${cycleId}`)).rows[0];
      expect(Number(after.total_quantity)).toBeCloseTo(1.29925, 6);
    } finally { await pg.close(); }
  });
});

describe("unicidad durable por fill individual (apartado 6)", () => {
  it("un fill ya contabilizado por otro writer no puede reclamarse de nuevo — ni en el mismo ciclo ni en otro", async () => {
    const { pg, db } = await open();
    try {
      const cycleId = await seedCycle(db, { total_quantity: "1", capital_used_usd: "100", total_cost_basis_usd: "100", avg_entry_price: "100", buy_count: "1" });
      // Fila existente que ya reclama el fill 'f-dup' (p.ej. escritura unificada del motor).
      await db.execute(sql`INSERT INTO institutional_dca_orders (cycle_id, pair, mode, order_type, side, price, quantity, gross_value_usd, fees_usd, net_value_usd, trigger_reason, execution_status, executed_quantity, avg_fill_price, gross_base_qty, net_base_qty, exchange_order_id, fill_ids_json, accounting_writer)
        VALUES (${cycleId},'BTC/USD','live','safety_buy','buy','100','0.5','50','0.25','50.25','safety','filled','0.5','100','0.5','0.5','oxA','["f-dup"]','IdcaEngine.checkSafetyBuy')`);
      // Intent nuevo de OTRA orden de compra que observa el mismo fill id.
      await db.execute(sql`INSERT INTO order_intents (client_order_id,exchange,pair,side,volume,status,internal_intent_id,engine_owner,policy_version,execution_mode,lot_id,reason)
        VALUES ('IDCA_buy_dupfill','revolutx','BTC/USD','buy','0.5','accepted_pending','IDCA_buy_dupfill','IDCA','IDCA_WP10','live',${String(cycleId)},'IDCA_META:{"reason":"safety_buy"}')`);
      await expect(applyReconciledOutcomeAtomic({
        clientOrderId: "IDCA_buy_dupfill", cycleId, pair: "BTC/USD", exchangeOrderId: "oxB", feeSource: "venue",
        newStatus: "filled", mergedFillIds: ["f-dup"], newFillIds: ["f-dup"], terminal: true,
        fillPrice: 100, fillVolume: 0.5, feeUsd: 0.25,
        effect: { side: "buy", cumulativeFilledQty: 0.5, cumulativeNetFilledQty: 0.5, cumulativeGrossValueUsd: 50, cumulativeFeesUsd: 0.25, cumulativeCostBasisFeeUsd: 0.25,
          deltaQty: 0.5, deltaGrossValueUsd: 50, deltaFeesUsd: 0.25, averagePrice: 100, terminal: true, orderType: "safety_buy", triggerReason: "safety_buy" },
      } as any, db)).rejects.toThrow(/IDCA_FILL_ID_SCOPE_CONFLICT/);
      // Nada aplicado.
      const after = (await db.execute(sql`SELECT total_quantity FROM institutional_dca_cycles WHERE id=${cycleId}`)).rows[0];
      expect(Number(after.total_quantity)).toBeCloseTo(1, 8);
    } finally { await pg.close(); }
  });

  it("phantom recovery: mismo fill con diferente exchangeOrderId es rechazado (apartado 6 explícito)", async () => {
    const { pg, db } = await open();
    try {
      const seedPhantom = async () => {
        const res = await db.execute(sql`INSERT INTO institutional_dca_cycles (pair, mode, status, total_quantity, capital_used_usd, total_cost_basis_usd, avg_entry_price, buy_count)
          VALUES ('BTC/USD','live','active','1','100','100','100',1) RETURNING id`);
        const cycleId = res.rows[0].id as number;
        const ph = await db.execute(sql`INSERT INTO institutional_dca_orders (cycle_id, pair, mode, order_type, buy_index, side, price, quantity, gross_value_usd, fees_usd, net_value_usd, trigger_reason, execution_status, voided_reason, voided_at)
          VALUES (${cycleId},'BTC/USD','live','safety_buy',2,'buy','90','0.5','45','0','45','safety_buy','phantom_voided','no_exchange_evidence',NOW()) RETURNING id`);
        return { cycleId, phantomId: Number(ph.rows[0].id) };
      };
      const c1 = await seedPhantom();
      const fills = [{ id: "fill-shared", quantity: 0.5, price: 90, feeEvidence: "venue_zero" as const }];
      const first = await recoverPhantomBuyLinked({ cycleId: c1.cycleId, pair: "BTC/USD", phantomOrderId: c1.phantomId, exchangeOrderId: "xo-1", fills, source: "venue_fills_api" }, db);
      expect(first.recovered).toBe(true);
      // Segundo phantom en OTRO ciclo con MISMO fill pero DISTINTO order id.
      const c2 = await seedPhantom();
      await expect(recoverPhantomBuyLinked({ cycleId: c2.cycleId, pair: "BTC/USD", phantomOrderId: c2.phantomId, exchangeOrderId: "xo-2-different", fills, source: "venue_fills_api" }, db))
        .rejects.toThrow(/IDCA_FILL_ID_SCOPE_CONFLICT/);
    } finally { await pg.close(); }
  });
});

