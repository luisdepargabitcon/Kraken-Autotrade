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
import { applyIdcaSchema, CANDIDATE_MIGRATIONS_ALL } from "./helpers/idcaPgliteDb";
import { applyReconciledOutcomeAtomic } from "../IdcaLiveAtomicApply";
import { recordAccountingAdjustment, confirmAdjustmentConversion } from "../IdcaAccountingAdjustmentLedger";
import { recoverPhantomBuyLinked } from "../IdcaPhantomRecovery";
import { applyCanonicalRebuild, rebuildCycleAccountingFromOrders } from "../IdcaCanonicalAccounting";
import { updateCycleWithEditAudit, applyBuyFillAccounting, applySellFillAccounting } from "../IdcaRepository";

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
  await applyIdcaSchema((t) => pool.query(t), CANDIDATE_MIGRATIONS_ALL);
}, 240_000);

afterAll(async () => {
  if(pool){
    const {Client}=await import('pg');const observer=new Client(pool.options);await observer.connect();
    try{
      await pool.end();let remaining=-1;
      for(let attempt=0;attempt<250;attempt++){
        const r=await observer.query('SELECT COUNT(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()');
        remaining=Number(r.rows[0].n);if(remaining===0)break;
        await new Promise(resolve=>setTimeout(resolve,20));
      }
      if(remaining!==0)throw new Error(`P0_DB_NOT_QUIESCENT:${PORT}:${remaining}`);
      console.log('B1_P0_DB_QUIESCENT',JSON.stringify({port:PORT,remaining}));
    }catch(error){ /* Surface teardown failures. */ throw error; }
    finally{await observer.end();}
  }
  try { await epg?.stop(); } catch(error) { /* Surface shutdown failures. */ throw error; }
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
    // Contrato B2 corregido: exactamente UNA inserción no-duplicada aplica el
    // delta; los duplicados de un ajuste ya CONFIRMADO reportan applied:true —
    // es la semántica exacta que permite al replay avanzar marcadores sin
    // recontabilizar (el efecto en agregados ocurre una sola vez).
    expect(res.filter(r => !r.value.duplicate).length).toBe(1);
    expect(res.filter(r => r.value.duplicate).length).toBe(5);
    expect(res.filter(r => r.value.duplicate && !r.value.applied).length).toBe(0);
    expect((await db.execute(sql`SELECT count(*)::int AS n FROM institutional_dca_accounting_adjustments WHERE cycle_id=${id}`)).rows[0].n).toBe(1);
    // Invariante contable real: el ajuste modificó los agregados EXACTAMENTE una vez.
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

  it("F) B3 cross-writer: el escritor repo nunca reclama un fill ya contabilizado por el atomic (distinto orderId)", async () => {
    const id = await seedCycle(); await seedIntent("f-b1", id, "buy");
    await applyReconciledOutcomeAtomic(buy(id, "f-b1", "f-x-atomic", 1, 100, 0.1, ["shared-fill-f"]), db);
    const qtyBefore = (await cyc(id)).qty;
    // Mismo fill id, DISTINTO order id y distinto escritor: evidencia contradictoria — fallo cerrado.
    await expect(applyBuyFillAccounting(id, {} as any, { qtyDelta: 0.5, costUsdDelta: 50, buyCountDelta: 1 },
      { accountingWriter: "IdcaEngine.checkSafetyBuy", mode: "live", evidence: "f-x-repo", fillIds: ["shared-fill-f"],
        orderData: { cycleId: id, pair: PAIR, mode: "live", orderType: "safety_buy", side: "buy", price: "100", quantity: "0.5", grossValueUsd: "50", feesUsd: "0", netValueUsd: "50", triggerReason: "t", executionStatus: "filled", exchangeOrderId: "f-x-repo" } as any, dbInstance: drizzle(pool) })).rejects.toThrow(/IDCA_FILL_ID_SCOPE_CONFLICT/);
    // Nada se aplicó: ni cantidad ni orden nueva.
    expect((await cyc(id)).qty).toBeCloseTo(qtyBefore, 8);
    expect((await db.execute(sql`SELECT count(*)::int AS n FROM institutional_dca_orders WHERE cycle_id=${id} AND exchange_order_id='f-x-repo'`)).rows[0].n).toBe(0);
    // Y el camino inverso: el atomic tampoco reclama un fill ya contabilizado por el escritor repo.
    const id2 = await seedCycle();
    await applyBuyFillAccounting(id2, {} as any, { qtyDelta: 0.5, costUsdDelta: 50, buyCountDelta: 1 },
      { accountingWriter: "IdcaEngine.checkSafetyBuy", mode: "live", evidence: "f-x-repo2", fillIds: ["shared-fill-g"],
        orderData: { cycleId: id2, pair: PAIR, mode: "live", orderType: "safety_buy", side: "buy", price: "100", quantity: "0.5", grossValueUsd: "50", feesUsd: "0", netValueUsd: "50", triggerReason: "t", executionStatus: "filled", exchangeOrderId: "f-x-repo2" } as any, dbInstance: drizzle(pool) });
    await seedIntent("f-b2", id2, "buy");
    const res2 = await applyReconciledOutcomeAtomic(buy(id2, "f-b2", "f-x-atomic2", 0.5, 100, 0.05, ["shared-fill-g"]), drizzle(pool)).then(() => "applied" as const).catch((e: any) => String(e?.message));
    expect(typeof res2).toBe("string");
    expect(String(res2)).toMatch(/IDCA_FILL_ID_SCOPE_CONFLICT/);
  });

  it("G) B3 cross-writer concurrente: repo writer y atomic reclaman el mismo fill a la vez — exactamente uno gana", async () => {
    for (let round = 0; round < 4; round++) {
      const id = await seedCycle(); await seedIntent(`g-b${round}`, id, "buy");
      const repoWrite = applyBuyFillAccounting(id, {} as any, { qtyDelta: 0.5, costUsdDelta: 50, buyCountDelta: 1 },
        { accountingWriter: "IdcaEngine.checkSafetyBuy", mode: "live", evidence: `g-x-repo${round}`, fillIds: [`shared-fill-g${round}`],
          orderData: { cycleId: id, pair: PAIR, mode: "live", orderType: "safety_buy", side: "buy", price: "100", quantity: "0.5", grossValueUsd: "50", feesUsd: "0", netValueUsd: "50", triggerReason: "t", executionStatus: "filled", exchangeOrderId: `g-x-repo${round}` } as any, dbInstance: drizzle(pool) }).then(() => ({ ok: true })).catch((e: any) => ({ ok: false, error: String(e?.message) }));
      const atomicWrite = applyReconciledOutcomeAtomic(buy(id, `g-b${round}`, `g-x-atomic${round}`, 0.5, 100, 0.05, [`shared-fill-g${round}`]), drizzle(pool))
        .then((r: any) => ({ ok: true, applied: r.applied })).catch((e: any) => ({ ok: false, error: String(e?.message) }));
      const [r1, r2] = await Promise.all([repoWrite, atomicWrite]);
      const winners = [r1, r2].filter(r => r.ok && (r as any).applied !== false).length;
      const conflicts = [r1, r2].filter(r => !r.ok && /IDCA_FILL_ID_SCOPE_CONFLICT/.test((r as any).error)).length;
      // Exactamente un escritor gana; el otro falla cerrado con conflicto de scope
      // (o el atomic detecta el fill ya consumido como replay/conflicto interno).
      expect(winners).toBe(1);
      expect(conflicts + (r1.ok && r2.ok ? 1 : 0)).toBeGreaterThanOrEqual(1);
      // Contabilidad exacta: el fill se aplicó UNA sola vez pese a la carrera.
      const c = await cyc(id);
      expect(c.qty).toBeCloseTo(0.5, 8);
    }
  });

  it("H) B3 cross-writer: phantom recovery nunca reclama un fill ya contabilizado por el escritor repo ni viceversa", async () => {
    const id = await seedCycle();
    await applyBuyFillAccounting(id, {} as any, { qtyDelta: 0.5, costUsdDelta: 50, buyCountDelta: 1 },
      { accountingWriter: "IdcaEngine.checkSafetyBuy", mode: "live", evidence: "h-x-repo", fillIds: ["shared-fill-h"],
        orderData: { cycleId: id, pair: PAIR, mode: "live", orderType: "safety_buy", side: "buy", price: "100", quantity: "0.5", grossValueUsd: "50", feesUsd: "0", netValueUsd: "50", triggerReason: "t", executionStatus: "filled", exchangeOrderId: "h-x-repo" } as any, dbInstance: drizzle(pool) });
    const ph = await db.execute(sql`INSERT INTO institutional_dca_orders (cycle_id,pair,mode,order_type,buy_index,side,price,quantity,gross_value_usd,fees_usd,net_value_usd,trigger_reason,execution_status)
      VALUES (${id},${PAIR},'live','safety_buy',2,'buy','90','0.5','45','0','45','safety_buy','phantom_voided') RETURNING id`);
    // Phantom con distinto orderId pero el MISMO fill id: evidencia contradictoria.
    await expect(recoverPhantomBuyLinked({ cycleId: id, pair: PAIR, phantomOrderId: Number(ph.rows[0].id), exchangeOrderId: "h-recovered", source: "venue",
      fills: [{ id: "shared-fill-h", quantity: 0.5, price: 90, feeAsset: "USD", feeAmount: 0.045, feeEvidence: "venue_amount" as const }] }, drizzle(pool)))
      .rejects.toThrow(/IDCA_FILL_ID_SCOPE_CONFLICT/);
    // Inverso: phantom primero, escritor repo después con el mismo fill.
    const id2 = await seedCycle();
    const ph2 = await db.execute(sql`INSERT INTO institutional_dca_orders (cycle_id,pair,mode,order_type,buy_index,side,price,quantity,gross_value_usd,fees_usd,net_value_usd,trigger_reason,execution_status)
      VALUES (${id2},${PAIR},'live','safety_buy',1,'buy','90','0.5','45','0','45','safety_buy','phantom_voided') RETURNING id`);
    await recoverPhantomBuyLinked({ cycleId: id2, pair: PAIR, phantomOrderId: Number(ph2.rows[0].id), exchangeOrderId: "h-recovered2", source: "venue",
      fills: [{ id: "shared-fill-h2", quantity: 0.5, price: 90, feeAsset: "USD", feeAmount: 0.045, feeEvidence: "venue_amount" as const }] }, drizzle(pool));
    await expect(applyBuyFillAccounting(id2, {} as any, { qtyDelta: 0.5, costUsdDelta: 50, buyCountDelta: 1 },
      { accountingWriter: "IdcaEngine.checkSafetyBuy", mode: "live", evidence: "h-x-repo2", fillIds: ["shared-fill-h2"],
        orderData: { cycleId: id2, pair: PAIR, mode: "live", orderType: "safety_buy", side: "buy", price: "100", quantity: "0.5", grossValueUsd: "50", feesUsd: "0", netValueUsd: "50", triggerReason: "t", executionStatus: "filled", exchangeOrderId: "h-x-repo2" } as any, dbInstance: drizzle(pool) })).rejects.toThrow(/IDCA_FILL_ID_SCOPE_CONFLICT/);
  });

  it("I) B3: el escritor live sin fillIds falla cerrado — la identidad ausente nunca significa contabilidad confirmada", async () => {
    const id = await seedCycle();
    await expect(applyBuyFillAccounting(id, {} as any, { qtyDelta: 0.5, costUsdDelta: 50, buyCountDelta: 1 },
      { accountingWriter: "IdcaEngine.checkSafetyBuy", mode: "live", evidence: "i-x-noids",
        orderData: { cycleId: id, pair: PAIR, mode: "live", orderType: "safety_buy", side: "buy", price: "100", quantity: "0.5", grossValueUsd: "50", feesUsd: "0", netValueUsd: "50", triggerReason: "t", executionStatus: "filled", exchangeOrderId: "i-x-noids" } as any, dbInstance: drizzle(pool) })).rejects.toThrow(/IDCA_FILL_IDENTITY_REQUIRED/);
    // Ni siquiera un caller que declare simulation sobre un ciclo live: el modo EFECTIVO manda.
    await expect(applyBuyFillAccounting(id, {} as any, { qtyDelta: 0.5, costUsdDelta: 50, buyCountDelta: 1 },
      { accountingWriter: "IdcaEngine.checkSafetyBuy", mode: "simulation", evidence: "i-x-noids2", fillIds: [],
        orderData: { cycleId: id, pair: PAIR, mode: "simulation", orderType: "safety_buy", side: "buy", price: "100", quantity: "0.5", grossValueUsd: "50", feesUsd: "0", netValueUsd: "50", triggerReason: "t", executionStatus: "filled", exchangeOrderId: "i-x-noids2" } as any, dbInstance: drizzle(pool) })).rejects.toThrow(/IDCA_ACCOUNTING_MODE_MISMATCH|IDCA_FILL_IDENTITY_REQUIRED/);
    expect((await cyc(id)).qty).toBeCloseTo(0, 8);
  });

  it("J) B2 revisiones solapadas: la revisión acumulativa se aplica una vez; el duplicado fuera de orden no recontabiliza; la contradictoria falla cerrado", async () => {
    const id = await seedCycle(); await seedIntent("j-b1", id, "buy");
    await applyReconciledOutcomeAtomic(buy(id, "j-b1", "j-x1", 1, 100, 0.1, ["j1"]), db);
    // Revisión 1: fees acumuladas venue 0.5 (delta +0.4 sobre las 0.1 del fill).
    const rev1 = { evidenceId: "feerev:j-b1:quote:0.50000000:0.40000000", cycleId: id, pair: PAIR, exchangeOrderId: "j-x1", adjustmentType: "late_fee" as const, feeAsset: "USD", amount: 0.4, source: "reconciler_cumulative_fee_revision" };
    const r1 = await recordAccountingAdjustment(rev1, drizzle(pool));
    expect(r1.applied).toBe(true);
    const cap1 = (await cyc(id)).capital;
    expect(cap1).toBeCloseTo(100.10 + 0.4, 2);
    // Revisión 2 SOLAPADA: el venue reporta ahora acumulado 0.75 — el delta exacto
    // +0.25 se aplica como ajuste independiente (nunca el acumulado entero).
    const rev2 = { evidenceId: "feerev:j-b1:quote:0.75000000:0.25000000", cycleId: id, pair: PAIR, exchangeOrderId: "j-x1", adjustmentType: "late_fee" as const, feeAsset: "USD", amount: 0.25, source: "reconciler_cumulative_fee_revision" };
    const r2 = await recordAccountingAdjustment(rev2, drizzle(pool));
    expect(r2.applied).toBe(true);
    expect((await cyc(id)).capital).toBeCloseTo(100.10 + 0.4 + 0.25, 2);
    // Duplicado fuera de orden de la revisión 1 (llega tarde repetida): dedupe exacto,
    // ni fila nueva ni recontabilización. Reporta applied porque ya está confirmada —
    // el replay puede avanzar marcadores con exactitud sin efecto doble.
    const dup = await recordAccountingAdjustment(rev1, drizzle(pool));
    expect(dup.duplicate).toBe(true);
    expect(dup.applied).toBe(true);
    expect((await cyc(id)).capital).toBeCloseTo(100.10 + 0.65, 2);
    expect((await db.execute(sql`SELECT count(*)::int AS n FROM institutional_dca_accounting_adjustments WHERE cycle_id=${id}`)).rows[0].n).toBe(2);
    // Evidencia contradictoria: mismo evidenceId con importe distinto → fallo cerrado, nada cambia.
    await expect(recordAccountingAdjustment({ ...rev1, amount: 0.41 }, drizzle(pool))).rejects.toThrow(/IDCA_ADJUSTMENT_EVIDENCE_CONFLICT/);
    expect((await cyc(id)).capital).toBeCloseTo(100.10 + 0.65, 2);
    expect((await db.execute(sql`SELECT count(*)::int AS n FROM institutional_dca_accounting_adjustments WHERE cycle_id=${id}`)).rows[0].n).toBe(2);
  });

  it("K) B2 confirmación concurrente: 5 conexiones confirman la misma conversión pendiente — exactamente una aplica, el agregado se mueve una vez", async () => {
    const id = await seedCycle(); await seedIntent("k-b1", id, "buy");
    await applyReconciledOutcomeAtomic(buy(id, "k-b1", "k-x1", 1, 100, 0.1, ["k1"]), db);
    // Fee en asset distinto del quote/base sin conversión verificada → pending_conversion.
    const pend = await recordAccountingAdjustment({ evidenceId: "k-fee-eur", cycleId: id, pair: PAIR, exchangeOrderId: "k-x1", adjustmentType: "late_fee" as const, feeAsset: "EUR", amount: 0.3, source: "venue" }, drizzle(pool));
    expect(pend.evidenceStatus).toBe("pending_conversion");
    expect(pend.applied).toBe(false);
    const capBefore = (await cyc(id)).capital;
    // 5 confirmaciones concurrentes con la MISMA conversión verificada.
    const res = await settled(Array.from({ length: 5 }, () => confirmAdjustmentConversion({ adjustmentId: pend.adjustmentId, quoteAmountUsd: 0.33, conversionEvidence: { statementLine: 11 }, source: "venue_statement" }, drizzle(pool))));
    expect(res.every(r => r.ok)).toBe(true);
    expect(res.filter(r => r.value.applied).length).toBe(1);
    expect(res.filter(r => r.value.duplicate).length).toBe(4);
    // El ajuste se aplicó EXACTAMENTE una vez pese a la carrera.
    expect((await cyc(id)).capital).toBeCloseTo(capBefore + 0.33, 2);
    expect((await db.execute(sql`SELECT count(*)::int AS n FROM institutional_dca_accounting_adjustments WHERE cycle_id=${id}`)).rows[0].n).toBe(1);
    // Confirmación repetida posterior: duplicado sin efecto.
    const again = await confirmAdjustmentConversion({ adjustmentId: pend.adjustmentId, quoteAmountUsd: 0.33, conversionEvidence: { statementLine: 11 }, source: "venue_statement" }, drizzle(pool));
    expect(again.duplicate).toBe(true);
    expect((await cyc(id)).capital).toBeCloseTo(capBefore + 0.33, 2);
  });

  it("L) B2 contraauditoría 7531516197: revisión acumulativa con ajuste previo PENDIENTE — la pendiente queda superseded, el incremento total es exactamente el delta auténtico", async () => {
    const id = await seedCycle(); await seedIntent("l-b1", id, "buy");
    // Fill base: 1 unidad a 100 con fee venue acumulada 0.25.
    await applyReconciledOutcomeAtomic(buy(id, "l-b1", "l-x1", 1, 100, 0.25, ["l1"]), db);
    const capBase = (await cyc(id)).capital;
    // Primera revisión acumulativa 0.25→0.90 (delta +0.65) en asset sin conversión → PENDIENTE.
    const rev1 = { evidenceId: "feerev:l-b1:quote:0.90000000:0.65000000", cycleId: id, pair: PAIR, exchangeOrderId: "l-x1", adjustmentType: "late_fee" as const, feeAsset: "EUR", amount: 0.65, source: "reconciler_cumulative_fee_revision" };
    const r1 = await recordAccountingAdjustment(rev1, drizzle(pool));
    expect(r1.applied).toBe(false);
    expect(r1.evidenceStatus).toBe("pending_conversion");
    const capPending = (await cyc(id)).capital;
    expect(capPending).toBeCloseTo(capBase, 2); // pendiente: agregados intactos
    // Segunda revisión acumulativa llega ANTES de resolver la primera: acumulado venue 1.00,
    // delta auténtico contra lo aplicado (0.25) = +0.75 — NO +0.65+0.75=1.40.
    // Mismo asset que la primera (la verdad de fee es UNA por asset): la segunda
    // también queda pendiente de conversión, pero SUPERSEDE la primera.
    const rev2 = { evidenceId: "feerev:l-b1:quote:1.00000000:0.75000000", cycleId: id, pair: PAIR, exchangeOrderId: "l-x1", adjustmentType: "late_fee" as const, feeAsset: "EUR", amount: 0.75, source: "reconciler_cumulative_fee_revision" };
    const r2 = await recordAccountingAdjustment(rev2, drizzle(pool));
    expect(r2.applied).toBe(false);
    // La pendiente anterior quedó SUPERSEDED — jamás se aplicará.
    const st1 = (await db.execute(sql`SELECT evidence_status FROM institutional_dca_accounting_adjustments WHERE evidence_id=${rev1.evidenceId}`)).rows[0].evidence_status;
    expect(st1).toBe("superseded");
    // A replay of the old revision must not supersede the current pending one.
    const stale = await recordAccountingAdjustment(rev1, drizzle(pool));
    expect(stale.duplicate).toBe(true);
    expect(stale.evidenceStatus).toBe("superseded");
    const st2 = (await db.execute(sql`SELECT evidence_status FROM institutional_dca_accounting_adjustments WHERE evidence_id=${rev2.evidenceId}`)).rows[0].evidence_status;
    expect(st2).toBe("pending_conversion");
    expect((await cyc(id)).capital).toBeCloseTo(capBase, 2);
    // La confirmación tardía de la pendiente superseded no puede aplicar nada.
    await expect(confirmAdjustmentConversion({ adjustmentId: r1.adjustmentId, quoteAmountUsd: 0.7, conversionEvidence: {}, source: "venue_statement" }, drizzle(pool))).rejects.toThrow();
    expect((await cyc(id)).capital).toBeCloseTo(capBase, 2);
    // Al confirmar la conversión de la revisión vigente, el incremento total es
    // exactamente 0.75 — nunca 0.65+0.75=1.40.
    const conf = await confirmAdjustmentConversion({ adjustmentId: r2.adjustmentId, quoteAmountUsd: 0.75, conversionEvidence: { statementLine: 22 }, source: "venue_statement" }, drizzle(pool));
    expect(conf.applied).toBe(true);
    expect((await cyc(id)).capital).toBeCloseTo(capBase + 0.75, 2);
    // Replay de la revisión 2: dedupe exacto, sin efecto.
    const dup = await recordAccountingAdjustment(rev2, drizzle(pool));
    expect(dup.duplicate).toBe(true);
    expect((await cyc(id)).capital).toBeCloseTo(capBase + 0.75, 2);
    await expectCanonical(id);
  });

  it("M) PG real: mixed motor f1 + reconciler f2 claims exact disjoint ids and cost", async () => {
    const id=await seedCycle(); await seedIntent("m-b1",id,"buy");
    await applyBuyFillAccounting(id,{} as any,{qtyDelta:0.3,costUsdDelta:30.15,buyCountDelta:1},{
      accountingWriter:"IdcaEngine.checkSafetyBuy",mode:"live",evidence:"m-ox",fillIds:["m-f1"],
      orderData:{cycleId:id,pair:PAIR,mode:"live",orderType:"safety_buy",side:"buy",price:"100",quantity:"0.3",grossBaseQty:"0.3",netBaseQty:"0.3",grossValueUsd:"30",feesUsd:"0.15",netValueUsd:"30.15",triggerReason:"test",executionStatus:"partial",executedQuantity:"0.3",avgFillPrice:"100",exchangeOrderId:"m-ox",feeSource:"exchange_api"} as any,dbInstance:drizzle(pool)
    });
    const input={...buy(id,"m-b1","m-ox",0.5,100,0.25,["m-f1","m-f2"]),feeEvidence:[
      {id:"m-f1",qty:0.3,price:100,fee:0.15,feeAsset:"USD",feeEvidence:"venue_amount"},
      {id:"m-f2",qty:0.2,price:100,fee:0.10,feeAsset:"USD",feeEvidence:"venue_amount"}
    ]};
    expect((await applyReconciledOutcomeAtomic(input,drizzle(pool))).quantityApplied).toBeCloseTo(0.2,8);
    const rows=(await db.execute(sql`SELECT fill_ids_json FROM institutional_dca_orders WHERE cycle_id=${id} ORDER BY id`)).rows;
    expect(rows.map((r:any)=>JSON.parse(r.fill_ids_json))).toEqual([["m-f1"],["m-f2"]]);
    const c=await expectCanonical(id);expect(c.qty).toBeCloseTo(0.5,8);expect(c.capital).toBeCloseTo(50.25,2);
    expect((await applyReconciledOutcomeAtomic(input,drizzle(pool))).quantityApplied).toBe(0);
  });

  it("N) PG real: concurrent cross-cycle repo vs atomic for same fill has one durable winner", async()=>{
    const a=await seedCycle(), b=await seedCycle();await seedIntent("n-b1",b,"buy");
    const results=await settled([
      applyBuyFillAccounting(a,{} as any,{qtyDelta:0.5,costUsdDelta:50.25,buyCountDelta:1},{
        accountingWriter:"IdcaEngine.checkSafetyBuy",mode:"live",evidence:"n-repo",fillIds:["n-fill"],
        orderData:{cycleId:a,pair:PAIR,mode:"live",orderType:"safety_buy",side:"buy",price:"100",quantity:"0.5",grossBaseQty:"0.5",netBaseQty:"0.5",grossValueUsd:"50",feesUsd:"0.25",netValueUsd:"50.25",triggerReason:"test",executionStatus:"filled",exchangeOrderId:"n-repo",feeSource:"exchange_api"} as any,dbInstance:drizzle(pool)
      }),
      applyReconciledOutcomeAtomic(buy(b,"n-b1","n-atomic",0.5,100,0.25,["n-fill"]),drizzle(pool))
    ]);
    expect(results.filter(x=>x.ok)).toHaveLength(1);
    expect(results.filter(x=>!x.ok && /IDCA_FILL_ID_SCOPE_CONFLICT/.test((x as any).error))).toHaveLength(1);
    const c1=await cyc(a),c2=await cyc(b);
    expect(c1.qty+c2.qty).toBeCloseTo(0.5,8);expect(c1.capital+c2.capital).toBeCloseTo(50.25,2);
    expect(c1.cost+c2.cost).toBeCloseTo(50.25,2);expect(c1.pnl+c2.pnl).toBe(0);
    const count=(await db.execute(sql`SELECT count(*)::int AS n FROM institutional_dca_orders WHERE cycle_id IN (${a},${b})`)).rows[0].n;
    expect(count).toBe(1);
  });

  it("O) PG real: pending cumulative revisions run through atomic, old replay cannot cancel new",async()=>{
    const id=await seedCycle({total_quantity:"1",capital_used_usd:"100",total_cost_basis_usd:"100",avg_entry_price:"100",buy_count:"1"});
    await seedIntent("o-b1",id,"buy");
    const initial=buy(id,"o-b1","o-ox",0.5,100,0.25,["o-f1"]);
    await applyReconciledOutcomeAtomic(initial,drizzle(pool));
    const revision=(fee:number)=>({...buy(id,"o-b1","o-ox",0.5,100,fee,["o-f1"]),newFillIds:[]});
    const meta=async()=>JSON.parse(String((await db.execute(sql`SELECT reason FROM order_intents WHERE client_order_id='o-b1'`)).rows[0].reason).slice(10));
    expect((await applyReconciledOutcomeAtomic(revision(.90),drizzle(pool))).skippedReason).toBe("fee_revision_pending");
    expect((await applyReconciledOutcomeAtomic(revision(1.00),drizzle(pool))).skippedReason).toBe("fee_revision_pending");
    await expect(applyReconciledOutcomeAtomic(revision(.90),drizzle(pool))).rejects.toThrow(/IDCA_FEE_REVISION_STALE_OR_AMBIGUOUS/);
    const rows=(await db.execute(sql`SELECT evidence_status,amount FROM institutional_dca_accounting_adjustments WHERE cycle_id=${id} ORDER BY id`)).rows;
    expect(rows.map((r:any)=>r.evidence_status)).toEqual(["superseded","pending_review"]);
    expect(Number(rows[1].amount)).toBeCloseTo(.75,8);
    expect((await meta()).appliedCostBasisFeeUsd).toBeCloseTo(.25,8);
    await db.execute(sql`INSERT INTO institutional_dca_orders (cycle_id,pair,mode,order_type,side,price,quantity,gross_value_usd,fees_usd,net_value_usd,trigger_reason,execution_status,executed_quantity,avg_fill_price,fee_source)
      VALUES (${id},${PAIR},'live','base_buy','buy','100','1','100','0','100','seed','filled','1','100','exchange_api')`);
    const {reprocessPendingAdjustments}=await import("../IdcaAccountingAdjustmentLedger");
    expect((await reprocessPendingAdjustments(id,drizzle(pool))).confirmed).toHaveLength(1);
    await applyReconciledOutcomeAtomic(revision(1.00),drizzle(pool));
    expect((await cyc(id)).capital).toBeCloseTo(151,2);
    expect((await meta()).appliedCostBasisFeeUsd).toBeCloseTo(1,8);
    expect((await meta()).pendingFeeAdjustmentIds).toEqual([]);
    await expect(applyReconciledOutcomeAtomic(revision(.90),drizzle(pool))).rejects.toThrow(/IDCA_FEE_REVISION_STALE_OR_AMBIGUOUS/);
    expect((await cyc(id)).capital).toBeCloseTo(151,2);
  });

  it("P) PG real: quote component applied while base fee is pending cannot be applied twice",async()=>{
    const id=await seedCycle();await seedIntent("p-b1",id,"buy");await seedIntent("p-s1",id,"sell");
    await applyReconciledOutcomeAtomic(buy(id,"p-b1","p-ox",1,100,.25,["p-f1"]),drizzle(pool));
    await applyReconciledOutcomeAtomic(sell(id,"p-s1","p-sx",1,110,.1,["p-sfill"]),drizzle(pool));
    const revise=(quote:number,net:number)=>{const a=buy(id,"p-b1","p-ox",1,100,quote+(1-net)*100,["p-f1"]);
      return {...a,newFillIds:[],effect:{...a.effect,cumulativeCostBasisFeeUsd:quote,cumulativeNetFilledQty:net}};};
    const meta=async()=>JSON.parse(String((await db.execute(sql`SELECT reason FROM order_intents WHERE client_order_id='p-b1'`)).rows[0].reason).slice(10));
    await applyReconciledOutcomeAtomic(revise(.50,.99),drizzle(pool));
    expect((await meta()).appliedCostBasisFeeUsd).toBeCloseTo(.50,8);
    expect((await meta()).pendingFeeAdjustmentIds).toHaveLength(1);
    await applyReconciledOutcomeAtomic(revise(.60,.99),drizzle(pool));
    expect((await meta()).appliedCostBasisFeeUsd).toBeCloseTo(.60,8);
    const quoteRows=(await db.execute(sql`SELECT amount FROM institutional_dca_accounting_adjustments WHERE cycle_id=${id} AND fee_asset='USD' AND evidence_status='confirmed'`)).rows;
    expect(quoteRows.reduce((n:number,r:any)=>n+Number(r.amount),0)).toBeCloseTo(.35,8);
    expect((await cyc(id)).pnl).toBeCloseTo(9.30,2);
    // New cumulative snapshot cancels the un-applied base correction.
    await applyReconciledOutcomeAtomic(revise(.60,1),drizzle(pool));
    expect((await meta()).pendingFeeAdjustmentIds).toEqual([]);
    expect((await cyc(id)).pnl).toBeCloseTo(9.30,2);
  });

  it("Q) PG real: concurrent phantom and repo across cycles claim one fill only",async()=>{
    for(let round=0;round<2;round++){
      const a=await seedCycle(), b=await seedCycle();
      const ph=await db.execute(sql`INSERT INTO institutional_dca_orders (cycle_id,pair,mode,order_type,buy_index,side,price,quantity,gross_value_usd,fees_usd,net_value_usd,trigger_reason,execution_status)
        VALUES (${b},${PAIR},'live','safety_buy',1,'buy','100','0.5','50','0.25','50.25','test','phantom_voided') RETURNING id`);
      const fid="q-fill-"+round;
      const rw=()=>applyBuyFillAccounting(a,{} as any,{qtyDelta:.5,costUsdDelta:50.25,buyCountDelta:1},{
        accountingWriter:"IdcaEngine.checkSafetyBuy",mode:"live",evidence:"q-repo-"+round,fillIds:[fid],
        orderData:{cycleId:a,pair:PAIR,mode:"live",orderType:"safety_buy",side:"buy",price:"100",quantity:".5",grossBaseQty:".5",netBaseQty:".5",grossValueUsd:"50",feesUsd:".25",netValueUsd:"50.25",triggerReason:"test",executionStatus:"filled",exchangeOrderId:"q-repo-"+round,feeSource:"exchange_api"} as any,dbInstance:drizzle(pool)
      });
      const pw=()=>recoverPhantomBuyLinked({cycleId:b,pair:PAIR,phantomOrderId:Number(ph.rows[0].id),exchangeOrderId:"q-phantom-"+round,source:"venue",
        fills:[{id:fid,quantity:.5,price:100,feeAsset:"USD",feeAmount:.25,feeEvidence:"venue_amount"}]},drizzle(pool));
      const out=await settled(round===0?[rw(),pw()]:[pw(),rw()]);
      expect(out.filter(x=>x.ok)).toHaveLength(1);
      expect(out.filter(x=>!x.ok && /IDCA_FILL_ID_SCOPE_CONFLICT/.test((x as any).error))).toHaveLength(1);
      const c1=await cyc(a),c2=await cyc(b);
      expect(c1.qty+c2.qty).toBeCloseTo(.5,8);expect(c1.capital+c2.capital).toBeCloseTo(50.25,2);
      expect(c1.cost+c2.cost).toBeCloseTo(50.25,2);expect(c1.pnl+c2.pnl).toBe(0);
      const claimed=(await db.execute(sql`SELECT count(*)::int AS n FROM institutional_dca_orders WHERE fill_ids_json IS NOT NULL AND jsonb_exists(fill_ids_json::jsonb,${fid})`)).rows[0].n;
      expect(claimed).toBe(1);
    }
  });
});
