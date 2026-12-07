// TANGO P0 — concurrencia REAL entre escritores contables distintos.
// PostgreSQL 18 desechable (embedded-postgres), conexiones independientes del
// pool compitiendo de verdad por los bloqueos de fila. PGlite ejecuta en serie
// y no puede demostrar bloqueos ni aislamiento; por eso estas pruebas existen.
import os from "os";
import path from "path";
import { describe, expect, it, afterAll, beforeAll } from "vitest";
import EmbeddedPostgres from "embedded-postgres";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { sql, eq } from "drizzle-orm";
import { institutionalDcaCycles } from "@shared/schema";
import { applyIdcaSchema, CANDIDATE_LEDGER_MIGRATION } from "./helpers/idcaPgliteDb";
import { applyReconciledOutcomeAtomic } from "../IdcaLiveAtomicApply";
import { recordAccountingAdjustment } from "../IdcaAccountingAdjustmentLedger";
import { recoverPhantomBuyLinked } from "../IdcaPhantomRecovery";
import { applyCanonicalRebuild, rebuildCycleAccountingFromOrders } from "../IdcaCanonicalAccounting";
import { updateCycleWithEditAudit } from "../IdcaRepository";

const PAIR = "BTC/USD";
let epg: EmbeddedPostgres;
let pool: Pool;
let db: any;
const PORT = 21000 + (process.pid % 18000);

beforeAll(async () => {
  const dir = path.join(os.tmpdir(), `epg-tango-p0-${process.pid}-${Date.now()}`);
  epg = new EmbeddedPostgres({ databaseDir: dir, user: "tangop0", password: "tangop0", port: PORT, persistent: false, initdbFlags: ["--encoding=UTF8", "--locale=C"] });
  // embedded-postgres initdb can collide when several disposable clusters boot
  // at once (infrastructure only): retry the bootstrap, never the assertions.
  for (let attempt = 1; ; attempt++) {
    try { await epg.initialise(); break; } catch (e) {
      if (attempt >= 5) throw e;
      await new Promise(r => setTimeout(r, 1500 * attempt));
    }
  }
  await epg.start();
  pool = new Pool({ host: "127.0.0.1", port: PORT, user: "tangop0", password: "tangop0", database: "postgres", max: 10 });
  db = drizzle(pool);
  await applyIdcaSchema((t) => pool.query(t), [CANDIDATE_LEDGER_MIGRATION]);
}, 240_000);

afterAll(async () => {
  try { await pool.end(); } catch { /* noop */ }
  try { await epg.stop(); } catch { /* noop */ }
}, 120_000);

async function seedCycle(over: Record<string, string | number | boolean> = {}) {
  const res = await db.execute(sql`INSERT INTO institutional_dca_cycles (pair, mode, status, total_quantity, capital_used_usd, total_cost_basis_usd, avg_entry_price, buy_count)
    VALUES (${PAIR},'live','active','0','0','0','0',0) RETURNING id`);
  const id = Number(res.rows[0].id);
  for (const [k, v] of Object.entries(over)) await db.execute(sql.raw(`UPDATE institutional_dca_cycles SET ${k}='${v}' WHERE id=${id}`));
  return id;
}
async function seedIntent(client: string, cycleId: number, side: string) {
  await db.execute(sql`INSERT INTO order_intents (client_order_id,exchange,pair,side,volume,status,internal_intent_id,engine_owner,policy_version,execution_mode,lot_id,reason)
    VALUES (${client},'revolutx',${PAIR},${side},'1','accepted_pending',${client},'IDCA','IDCA_WP10','live',${String(cycleId)},'IDCA_META:{"reason":"test"}')`);
}
function buy(cycleId: number, client: string, exch: string, cumQty: number, price: number, cumFee: number, fills: string[]) {
  const gross = cumQty * price;
  return { clientOrderId: client, cycleId, pair: PAIR, exchangeOrderId: exch, feeSource: "venue", newStatus: "filled", mergedFillIds: fills, newFillIds: fills, terminal: true,
    fillPrice: price, fillVolume: cumQty, feeUsd: cumFee,
    effect: { side: "buy" as const, cumulativeFilledQty: cumQty, cumulativeNetFilledQty: cumQty, cumulativeGrossValueUsd: gross, cumulativeFeesUsd: cumFee, cumulativeCostBasisFeeUsd: cumFee,
      deltaQty: cumQty, deltaGrossValueUsd: gross, deltaFeesUsd: cumFee, deltaCostBasisFeeUsd: cumFee, deltaNetQty: cumQty, averagePrice: price, orderType: "safety_buy", triggerReason: "safety_buy", terminal: true } } as any;
}
function sell(cycleId: number, client: string, exch: string, qty: number, gross: number, fee: number, fills: string[]) {
  return { clientOrderId: client, cycleId, pair: PAIR, exchangeOrderId: exch, feeSource: "venue", newStatus: "filled", mergedFillIds: fills, newFillIds: fills, terminal: true,
    fillPrice: gross / qty, fillVolume: qty, feeUsd: fee,
    effect: { side: "sell" as const, cumulativeFilledQty: qty, cumulativeGrossValueUsd: gross, cumulativeFeesUsd: fee, deltaQty: qty, deltaGrossValueUsd: gross, deltaFeesUsd: fee,
      averagePrice: gross / qty, closePosition: false, orderType: "take_profit", triggerReason: "take_profit" } } as any;
}
async function cyc(id: number) {
  const c = (await db.execute(sql`SELECT * FROM institutional_dca_cycles WHERE id=${id}`)).rows[0];
  return { ...c, qty: Number(c.total_quantity), capital: Number(c.capital_used_usd), cost: Number(c.total_cost_basis_usd), pnl: Number(c.realized_pnl_usd ?? 0) };
}
async function expectCanonical(id: number) {
  const c = await cyc(id);
  const ords = (await db.execute(sql`SELECT * FROM institutional_dca_orders WHERE cycle_id=${id}`)).rows;
  const adj = (await db.execute(sql`SELECT * FROM institutional_dca_accounting_adjustments WHERE cycle_id=${id}`)).rows.map((a: any) => ({ id: a.id, orderId: a.order_id, side: a.side,
    evidenceStatus: a.evidence_status, quoteAmountUsd: a.quote_amount_usd == null ? null : Number(a.quote_amount_usd), baseQtyDelta: a.base_qty_delta == null ? null : Number(a.base_qty_delta) }));
  const r = rebuildCycleAccountingFromOrders(ords, adj);
  expect(r.blockingIssues).toEqual([]);
  expect(c.qty).toBeCloseTo(r.totalQuantity, 8);
  expect(Math.abs(c.capital - r.capitalUsedUsd)).toBeLessThanOrEqual(0.03);
  expect(Math.abs(c.cost - r.totalCostBasisUsd)).toBeLessThanOrEqual(0.03);
  return c;
}
const settled = async (ps: Promise<unknown>[]) => (await Promise.allSettled(ps)).map(r => r.status === "fulfilled" ? { ok: true, value: (r as any).value } : { ok: false, error: String((r as any).reason?.message) });

describe("TANGO P0: concurrencia real entre escritores contables (PostgreSQL desechable, multiconexión)", () => {
  it("A) el mismo ajuste tardío enviado por 6 conexiones a la vez se aplica exactamente una vez", async () => {
    const id = await seedCycle(); await seedIntent("a-b1", id, "buy");
    await applyReconciledOutcomeAtomic(buy(id, "a-b1", "a-x1", 1, 100, 0.1, ["a1"]), db);
    const input = { evidenceId: "a-late-fee", cycleId: id, pair: PAIR, exchangeOrderId: "a-x1", adjustmentType: "late_fee" as const, feeAsset: "USD", amount: 0.05, source: "venue" };
    const res = await settled(Array.from({ length: 6 }, () => recordAccountingAdjustment(input, drizzle(pool))));
    expect(res.every(r => r.ok)).toBe(true);
    expect(res.filter(r => r.value.applied).length).toBe(1);
    expect(res.filter(r => r.value.duplicate).length).toBe(5);
    expect((await db.execute(sql`SELECT count(*)::int AS n FROM institutional_dca_accounting_adjustments WHERE cycle_id=${id}`)).rows[0].n).toBe(1);
    expect((await cyc(id)).capital).toBeCloseTo(100.15, 2);
  });

  it("B) dos reconciliadores concurrentes del mismo fill + ajustes + reconstrucciones: sin doble contabilización", async () => {
    const id = await seedCycle();
    for (const c of ["b-b1", "b-b2"]) await seedIntent(c, id, "buy");
    await seedIntent("b-s1", id, "sell");
    await applyReconciledOutcomeAtomic(buy(id, "b-b1", "b-x1", 1, 100, 0.1, ["b1"]), db);
    const b2 = buy(id, "b-b2", "b-x2", 2, 90, 0.18, ["b2"]);
    const s1 = sell(id, "b-s1", "b-xs1", 1, 110, 0.1, ["b3"]);
    const adj = (n: number) => recordAccountingAdjustment({ evidenceId: `b-fee-${n}`, cycleId: id, pair: PAIR, exchangeOrderId: "b-x1", adjustmentType: "late_fee", feeAsset: "USD", amount: 0.01, source: "venue" }, drizzle(pool));
    const rebuild = () => drizzle(pool).transaction((tx: any) => applyCanonicalRebuild(tx, id, { writer: "concurrent_test" }));
    const res = await settled([
      applyReconciledOutcomeAtomic(b2, drizzle(pool)), applyReconciledOutcomeAtomic(b2, drizzle(pool)), applyReconciledOutcomeAtomic(b2, drizzle(pool)),
      applyReconciledOutcomeAtomic(s1, drizzle(pool)), applyReconciledOutcomeAtomic(s1, drizzle(pool)),
      adj(1), adj(2), adj(1), rebuild(), rebuild(),
    ]);
    expect(res.filter(r => !r.ok)).toEqual([]);
    expect(res.slice(0, 3).filter(r => r.value.applied).length).toBe(1);
    expect(res.slice(3, 5).filter(r => r.value.applied).length).toBe(1);
    const c = await expectCanonical(id);
    expect(c.qty).toBeCloseTo(2, 8); // 1 + 2 - 1
    expect((await db.execute(sql`SELECT count(*)::int AS n FROM institutional_dca_orders WHERE cycle_id=${id}`)).rows[0].n).toBe(3);
    expect((await db.execute(sql`SELECT count(*)::int AS n FROM institutional_dca_accounting_adjustments WHERE cycle_id=${id}`)).rows[0].n).toBe(2);
    expect(Math.abs(c.cost - (100.10 + 180.18 + 0.02))).toBeLessThanOrEqual(0.03);
  });

  it("C) edición manual concurrente con un fill nuevo: se serializan; nunca se pierde el fill ni se pisa con datos obsoletos", async () => {
    for (let round = 0; round < 4; round++) {
      const id = await seedCycle({ is_imported: true, total_quantity: "1", capital_used_usd: "100", total_cost_basis_usd: "100", avg_entry_price: "100", buy_count: 1 });
      await seedIntent(`c-b${round}`, id, "buy");
      await db.execute(sql`UPDATE order_intents SET status='filled' WHERE client_order_id=${`c-b${round}`}`); // el intent ya no está "en vuelo" para la edición
      const seen = (await db.select().from(institutionalDcaCycles).where(eq(institutionalDcaCycles.id, id)))[0].updatedAt;
      const patch = { totalQuantity: "2.00000000", capitalUsedUsd: "190.00", avgEntryPrice: "95.00000000" };
      const [edit, fill] = await settled([
        updateCycleWithEditAudit(id, patch, { editedAt: new Date().toISOString(), reason: "concurrente", case: "A", changes: {} } as any, { expectedUpdatedAt: seen }, drizzle(pool)),
        applyReconciledOutcomeAtomic(buy(id, `c-b${round}`, `c-x${round}`, 0.5, 90, 0.045, [`c${round}`]), drizzle(pool)),
      ]);
      expect(fill.ok).toBe(true);
      expect(fill.value.applied).toBe(true);
      const c = await cyc(id);
      if (edit.ok) {
        // La edición ganó el bloqueo: el fill se aplicó DESPUÉS sobre el estado editado.
        expect(c.qty).toBeCloseTo(2.5, 8);
        expect(c.capital).toBeCloseTo(190 + 45.045, 1);
      } else {
        // El fill ganó: la edición ve revisión obsoleta o fills contabilizados y se rechaza entera.
        expect(edit.error).toMatch(/IDCA_EDIT_(REVISION_CONFLICT|BLOCKED_BY_FILLS)/);
        expect(c.qty).toBeCloseTo(1.5, 8);
        expect(c.capital).toBeCloseTo(100 + 45.045, 1);
      }
      // En ambos órdenes, una segunda edición con la revisión antigua queda rechazada.
      await expect(updateCycleWithEditAudit(id, patch, { editedAt: "x", reason: "obsoleta", case: "A", changes: {} } as any, { expectedUpdatedAt: seen }, drizzle(pool))).rejects.toThrow(/IDCA_EDIT_(REVISION_CONFLICT|BLOCKED_BY_FILLS)/);
    }
  });

  it("D) recuperación phantom concurrente desde 5 conexiones: una sola orden vinculada, sin duplicar cantidad ni capital", async () => {
    const id = await seedCycle(); await seedIntent("d-b1", id, "buy");
    await applyReconciledOutcomeAtomic(buy(id, "d-b1", "d-x1", 1, 100, 0.1, ["d1"]), db);
    const ph = await db.execute(sql`INSERT INTO institutional_dca_orders (cycle_id,pair,mode,order_type,buy_index,side,price,quantity,gross_value_usd,fees_usd,net_value_usd,trigger_reason,execution_status)
      VALUES (${id},${PAIR},'live','safety_buy',2,'buy','90','0.5','45','0','45','safety_buy','phantom_voided') RETURNING id`);
    const input = { cycleId: id, pair: PAIR, phantomOrderId: Number(ph.rows[0].id), exchangeOrderId: "d-recovered", source: "venue",
      fills: [{ id: "dp1", quantity: 0.5, price: 90, feeAsset: "USD", feeAmount: 0.045, feeEvidence: "venue_amount" as const }] };
    const res = await settled(Array.from({ length: 5 }, () => recoverPhantomBuyLinked(input, drizzle(pool))));
    expect(res.every(r => r.ok)).toBe(true);
    expect(res.filter(r => r.value.recovered).length).toBe(1);
    expect(res.filter(r => r.value.alreadyRecovered).length).toBe(4);
    const c = await expectCanonical(id);
    expect(c.qty).toBeCloseTo(1.5, 8);
    expect((await db.execute(sql`SELECT count(*)::int AS n FROM institutional_dca_orders WHERE cycle_id=${id}`)).rows[0].n).toBe(3);
  });

  it("E) conexión abortada a mitad de transacción (crash): nada queda aplicado y el reintento contabiliza una vez", async () => {
    const id = await seedCycle(); await seedIntent("e-b1", id, "buy");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`SELECT * FROM institutional_dca_cycles WHERE id=${id} FOR UPDATE`);
      await client.query(`UPDATE institutional_dca_cycles SET total_quantity='9', capital_used_usd='900' WHERE id=${id}`);
      // Otro escritor espera el bloqueo mientras el primero "muere".
      const waiting = applyReconciledOutcomeAtomic(buy(id, "e-b1", "e-x1", 1, 100, 0.1, ["e1"]), drizzle(pool));
      await new Promise(r => setTimeout(r, 150));
      await client.query("ROLLBACK");
      expect((await waiting).applied).toBe(true);
    } finally { client.release(); }
    const c = await expectCanonical(id);
    expect(c.qty).toBeCloseTo(1, 8);
    expect(c.capital).toBeCloseTo(100.10, 2);
    expect((await applyReconciledOutcomeAtomic(buy(id, "e-b1", "e-x1", 1, 100, 0.1, ["e1"]), drizzle(pool))).applied).toBe(false);
  });
});
