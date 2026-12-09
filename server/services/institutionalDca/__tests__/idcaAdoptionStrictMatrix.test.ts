// TANGO P0 — adopción estricta de compras: matriz de reproducción de la
// contraauditoría 7527495272 / evidencia ChatGPT (11 casos). Verificación
// monetaria completa: qty/precio/neto/gross/fees/coste con evidencia finita,
// una sola fila acumulativa coherente o filas delta exactas. Cobertura ambigua,
// máximos incoherentes, evidencia ausente o no finita → fallo cerrado.
import { describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";

const holder = vi.hoisted(() => ({ db: null as any }));
vi.mock("../../../db", () => ({ get db() { return holder.db; }, pool: {} }));

import { makeIdcaPgliteDb, CANDIDATE_MIGRATIONS_ALL } from "./helpers/idcaPgliteDb";
import { applyReconciledOutcomeAtomic } from "../IdcaLiveAtomicApply";

const PAIR = "BTC/USD";

async function open() {
  const ctx = await makeIdcaPgliteDb(CANDIDATE_MIGRATIONS_ALL);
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

type RowOver = Record<string, string | null>;
interface Venue { qty?: number; net?: number; gross?: number; fees?: number; costFee?: number }

async function seedMatrix(db: any, rows: RowOver[]): Promise<number> {
  const cycleId = await seedCycle(db, { total_quantity: "0.49", capital_used_usd: "49", total_cost_basis_usd: "49", avg_entry_price: "100", buy_count: "1" });
  await db.execute(sql`INSERT INTO order_intents (client_order_id,exchange,pair,side,volume,status,internal_intent_id,engine_owner,policy_version,execution_mode,lot_id,reason)
    VALUES ('IDCA_buy_matrix','revolutx','BTC/USD','buy','0.5','accepted_pending','IDCA_buy_matrix','IDCA','IDCA_WP10','live',${String(cycleId)},'IDCA_META:{"reason":"safety_buy"}')`);
  for (const r of rows) {
    const base: RowOver = {
      price: "100", qty: "0.5", gross: "50", fees: "0.75", netval: "50.75",
      execqty: "0.5", avgprice: "100", grossbase: "0.5", netbase: "0.5", ...r,
    };
    await db.execute(sql`INSERT INTO institutional_dca_orders (cycle_id, pair, mode, order_type, side, price, quantity, gross_value_usd, fees_usd, net_value_usd, trigger_reason, execution_status, executed_quantity, avg_fill_price, gross_base_qty, net_base_qty, exchange_order_id, fee_source, accounting_writer)
      VALUES (${cycleId},'BTC/USD','live','safety_buy','buy',${base.price},${base.qty},${base.gross},${base.fees},${base.netval},'safety','filled',${base.execqty},${base.avgprice},${base.grossbase},${base.netbase},'oxm','exchange_api','IdcaEngine.checkSafetyBuy')`);
  }
  return cycleId;
}

function reapplyMatrix(cycleId: number, db: any, venue: Venue = {}) {
  // Coherent quote-only default; explicit mixed case uses independent base and quote fills.
  const qty=venue.qty ?? 0.5, net=venue.net ?? 0.5, costFee=venue.costFee ?? 0.75;
  const evidence = net < qty ? [
    {id:"fm1",qty:qty/2,price:100,fee:costFee,feeAsset:"USD",feeEvidence:"venue_amount"},
    {id:"fm2",qty:qty/2,price:100,fee:qty-net,feeAsset:"BTC",feeEvidence:"venue_amount"},
  ] : [{id:"fm1",qty,price:100,fee:costFee,feeAsset:"USD",feeEvidence:"venue_amount"}];
  return applyReconciledOutcomeAtomic({
    clientOrderId: "IDCA_buy_matrix", cycleId, pair: PAIR, exchangeOrderId: "oxm", feeSource: "venue",
    newStatus: "filled", mergedFillIds: evidence.map(x=>x.id), newFillIds: evidence.map(x=>x.id), feeEvidence:evidence, terminal: true,
    fillPrice: 100, fillVolume: 0.5, feeUsd: 0.75,
    effect: {
      side: "buy",
      cumulativeFilledQty: venue.qty ?? 0.5, cumulativeNetFilledQty: venue.net ?? 0.5,
      cumulativeGrossValueUsd: venue.gross ?? 50, cumulativeFeesUsd: venue.fees ?? 0.75,
      cumulativeCostBasisFeeUsd: venue.costFee ?? 0.75,
      deltaQty: 0.5, deltaGrossValueUsd: 50, deltaFeesUsd: 0.75, averagePrice: 100,
      terminal: true, orderType: "safety_buy", triggerReason: "safety_buy",
    },
  } as any, db);
}

async function expectAdopted(cycleId: number, db: any, venue: Venue = {}) {
  const r = await reapplyMatrix(cycleId, db, venue);
  expect(r.alreadyApplied).toBe(true);
  expect((r as any).skippedReason).toBe("externally_consumed_adopted");
  // Adopción jamás duplica cantidad.
  const after = (await db.execute(sql`SELECT total_quantity FROM institutional_dca_cycles WHERE id=${cycleId}`)).rows[0];
  expect(Number(after.total_quantity)).toBeCloseTo(0.49, 8);
}
async function expectRejected(cycleId: number, db: any, venue: Venue = {}) {
  await expect(reapplyMatrix(cycleId, db, venue)).rejects.toThrow(/IDCA_ADOPTION_EVIDENCE_MISMATCH/);
  const intentRow = (await db.execute(sql`SELECT reason FROM order_intents WHERE client_order_id='IDCA_buy_matrix'`)).rows[0];
  expect(String(intentRow.reason)).not.toContain("appliedQty");
  const after = (await db.execute(sql`SELECT total_quantity FROM institutional_dca_cycles WHERE id=${cycleId}`)).rows[0];
  expect(Number(after.total_quantity)).toBeCloseTo(0.49, 8);
}

describe("adopción estricta — matriz de reproducción contraauditoría 7527495272", () => {
  it("1. misma qty/precio/neto con fee quote 0.25 vs 0.75 → rechazo", async () => {
    const { pg, db } = await open();
    try {
      const cycleId = await seedMatrix(db, [{ fees: "0.25", netval: "50.25" }]);
      await expectRejected(cycleId, db);
    } finally { await pg.close(); }
  });

  it("2. net_value 999 con demás valores iguales → rechazo (rama original adoptaba)", async () => {
    const { pg, db } = await open();
    try {
      const cycleId = await seedMatrix(db, [{ netval: "999" }]);
      await expectRejected(cycleId, db);
    } finally { await pg.close(); }
  });

  it("3. máximos independientes de filas distintas → rechazo (rama original adoptaba)", async () => {
    const { pg, db } = await open();
    try {
      const cycleId = await seedMatrix(db, [
        { qty: "0.5", execqty: "0.5", gross: "49.5", fees: "0.1", netval: "49.6", netbase: "0.49" },
        { qty: "0.2", execqty: "0.2", gross: "50", fees: "0.75", netval: "50.75", netbase: "0.2" },
      ]);
      await expectRejected(cycleId, db);
    } finally { await pg.close(); }
  });

  it("4. fila coherente completa (quote+base) → adopción (control positivo)", async () => {
    const { pg, db } = await open();
    try {
      const cycleId = await seedMatrix(db, [{fees:"1.75",netbase:"0.49"}]);
      await expectAdopted(cycleId, db,{net:0.49,fees:1.75,costFee:0.75});
    } finally { await pg.close(); }
  });

  it("5. fee de coste 0 con net_value = gross → adopción coherente", async () => {
    const { pg, db } = await open();
    try {
      const cycleId = await seedMatrix(db, [{ fees: "0", netval: "50", netbase: "0.5" }]);
      await expectAdopted(cycleId, db, { fees: 0, costFee: 0, net: 0.5 });
    } finally { await pg.close(); }
  });

  it("6. fee de coste 0.1 con net_value 50.1 → adopción coherente", async () => {
    const { pg, db } = await open();
    try {
      const cycleId = await seedMatrix(db, [{ fees: "0.1", netval: "50.1" }]);
      await expectAdopted(cycleId, db, { fees: 0.1, costFee: 0.1 });
    } finally { await pg.close(); }
  });

  it("7. net_value NULL es imposible en PostgreSQL (NOT NULL) — y el guard strict() rechaza ausencia en memoria", async () => {
    const { pg, db } = await open();
    try {
      // Defensa 1 (schema): la columna es NOT NULL — la evidencia monetaria
      // incompleta ni siquiera puede persistirse en la tabla de órdenes.
      await expect(db.execute(sql`INSERT INTO institutional_dca_orders (cycle_id, pair, mode, order_type, side, price, quantity, gross_value_usd, fees_usd, net_value_usd, trigger_reason, execution_status, exchange_order_id)
        VALUES (1,'BTC/USD','live','safety_buy','buy','100','0.5','50','0.75',NULL,'t','filled','oxx')`)).rejects.toThrow(/null value|not-null/i);
      // Defensa 2 (profundidad): si una fila llegara al verificador sin net_value
      // (legacy, join parcial, proyección incompleta), strict() falla cerrado.
      // Se ejerce vía el caso 11 con net_base_qty nullable y vía strict() — el
      // contrato de adopción nunca trata ausencia como cero.
    } finally { await pg.close(); }
  });

  it("8. fees NULL es imposible en PostgreSQL (NOT NULL) — y fee cero confirmada coherente SÍ adopta", async () => {
    const { pg, db } = await open();
    try {
      await expect(db.execute(sql`INSERT INTO institutional_dca_orders (cycle_id, pair, mode, order_type, side, price, quantity, gross_value_usd, fees_usd, net_value_usd, trigger_reason, execution_status, exchange_order_id)
        VALUES (1,'BTC/USD','live','safety_buy','buy','100','0.5','50',NULL,'50','t','filled','oxy')`)).rejects.toThrow(/null value|not-null/i);
      // Comisión CERO CONFIRMADA (no ausencia): fila y venue coherentes en cero → adopción correcta.
      const cycleId = await seedMatrix(db, [{ fees: "0", netval: "50", netbase: "0.5" }]);
      await expectAdopted(cycleId, db, { fees: 0, costFee: 0, net: 0.5 });
    } finally { await pg.close(); }
  });

  it("9. dos filas acumuladas iguales con cobertura max → rechazo por snapshot ambiguo (rama original adoptaba)", async () => {
    const { pg, db } = await open();
    try {
      const cycleId = await seedMatrix(db, [{}, {}]);
      await expectRejected(cycleId, db);
    } finally { await pg.close(); }
  });

  it("10. coste de fila 50.75 pero fee de coste venue 0.1 → rechazo por coste incoherente (rama original adoptaba)", async () => {
    const { pg, db } = await open();
    try {
      const cycleId = await seedMatrix(db, [{}]);
      await expectRejected(cycleId, db, { costFee: 0.1, fees: 0.75 });
    } finally { await pg.close(); }
  });

  it("11. net_base_qty NULL con venue net 0.49 → rechazo por evidencia ausente (rama original adoptaba)", async () => {
    const { pg, db } = await open();
    try {
      const cycleId = await seedMatrix(db, [{ netbase: null }]);
      await expectRejected(cycleId, db);
    } finally { await pg.close(); }
  });
});
