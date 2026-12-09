// TANGO cierre acotado — verificación posterior de compras manuales con
// compatibilidad REAL Revolut X (fill_id, order_id exacto, símbolo del par,
// lado buy, terminalidad, evidencia de fees) y agregación delegada a
// IdcaP0VerifiedEvidence (una sola implementación contable):
//  1. sin externalOrderId: pendiente perpetuo, jamás promovido por importes;
//  2. evidencia ausente u orden NO terminal: permanece pendiente;
//  3. evidencia auténtica terminal: promoción exacta una vez — orden y ciclo
//     reflejan las mismas cantidades/costes/fees, registro original preservado;
//  4. coincidencia de importe en OTRA orden / fills de otro par / lado sell /
//     orden aún viva: nunca promueve;
//  5. la promoción no limpia incertidumbre de OTROS registros pendientes;
//  6. la reconstrucción canónica posterior reproduce los mismos agregados;
//  7. ids sintéticos forzados: rechazados por el writer.
import { describe, expect, it, vi, beforeEach } from "vitest";
import { sql } from "drizzle-orm";
import { makeIdcaPgliteDb, CANDIDATE_MIGRATIONS_ALL } from "./helpers/idcaPgliteDb";

const testDatabase = vi.hoisted(() => ({ current: null as any }));
vi.mock("../../../db", () => ({
  db: new Proxy({}, { get: (_t, key) => {
    const v = testDatabase.current[key];
    return typeof v === "function" ? v.bind(testDatabase.current) : v;
  } }),
}));
vi.mock("../../institutionalDca/IdcaRepository", async (importOriginal) => {
  const real = await importOriginal<any>();
  return { ...real, createEvent: vi.fn(async () => ({})), idcaRepo: { createEvent: vi.fn(async () => ({})) } };
});

import { recordUnverifiedManualBuy, promoteVerifiedManualBuy } from "../IdcaRepository";
import { verifyPendingManualBuys } from "../IdcaManualBuyVerification";
import { rebuildCycleAccountingFromOrders } from "../IdcaCanonicalAccounting";

let dbPromise: Promise<{ pg: any; db: any }> | null = null;
function sharedDb() {
  if (!dbPromise) dbPromise = makeIdcaPgliteDb(CANDIDATE_MIGRATIONS_ALL);
  return dbPromise;
}

async function seedCycle(db: any) {
  const res = await db.execute(sql`INSERT INTO institutional_dca_cycles
    (pair, mode, status, total_quantity, capital_used_usd, total_cost_basis_usd, avg_entry_price, buy_count)
    VALUES ('BTC/USD','live','active','1','100000','100000','100000',1) RETURNING id`);
  const id=Number(res.rows[0].id);
  await db.execute(sql`INSERT INTO institutional_dca_orders (cycle_id,pair,mode,order_type,side,price,quantity,gross_value_usd,fees_usd,net_value_usd,trigger_reason,execution_status,gross_base_qty,net_base_qty,fee_source)
    VALUES (${id},'BTC/USD','live','base_buy','buy','100000','1','100000','0','100000','seed','filled','1','1','exchange_api')`);
  return id;
}

function manualOrderData(cycleId: number, qty: number, price: number, externalOrderId?: string) {
  return {
    cycleId, pair: "BTC/USD", mode: "live", orderType: "manual_buy", side: "buy",
    price: price.toFixed(8), quantity: qty.toFixed(8),
    grossValueUsd: (qty * price).toFixed(8), feesUsd: "0", slippageUsd: "0", netValueUsd: (qty * price).toFixed(8),
    triggerReason: "test", humanReason: "test", executionStatus: "filled",
    exchangeOrderId: externalOrderId,
    rawExchangeResponseJson: { manualEntry: true, exchange:"revolut_x" },
  } as any;
}

// Forma REAL de fills Revolut X (ver RevolutXService.getFills strict).
function revolutFill(fid: string, orderId: string, qty: number, price: number, fee: number, feeAsset: string, over: Record<string, any> = {}) {
  return {
    fill_id: fid, order_id: orderId, symbol: "BTC-USD", side: "buy",
    price, quantity: qty, fee, fee_asset: feeAsset, fee_evidence: "venue_amount",
    created_at: new Date().toISOString(), ...over,
  };
}

async function cycleRow(db: any, id: number) {
  const r = await db.execute(sql`SELECT * FROM institutional_dca_cycles WHERE id=${id}`);
  return r.rows[0] as any;
}
async function orderRow(db: any, id: number) {
  const r = await db.execute(sql`SELECT * FROM institutional_dca_orders WHERE id=${id}`);
  return r.rows[0] as any;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("verificación posterior de compras manuales — compatibilidad real Revolut X", () => {
  it("sin externalOrderId: pendiente perpetuo — la coincidencia de importes jamás promueve", async () => {
    const { db } = await sharedDb();
    testDatabase.current = db;
    const cid = await seedCycle(db);
    const reg = await recordUnverifiedManualBuy(cid, manualOrderData(cid, 0.5, 100000), `reg-noext-${cid}-${Date.now()}`, null);
    const venue = {
      getOrder: vi.fn(async () => ({ id: "x", status: "FILLED" })),
      getFills: vi.fn(async () => [revolutFill("vf-x", "some-order", 0.5, 100000, 10, "USD")]),
    };
    const summary = await verifyPendingManualBuys(venue, { cycleId: cid });
    expect(summary.unverifiable).toContain(reg.order.id);
    expect(summary.promoted).toHaveLength(0);
    const cyc = await cycleRow(db, cid);
    expect(Number(cyc.total_quantity)).toBeCloseTo(1, 8);
    expect(venue.getFills).not.toHaveBeenCalled();
  });

  it("orden no terminal en el venue: permanece pendiente aunque haya fills", async () => {
    const { db } = await sharedDb();
    testDatabase.current = db;
    const cid = await seedCycle(db);
    const reg = await recordUnverifiedManualBuy(cid, manualOrderData(cid, 0.5, 100000, "ext-open"), `reg-open-${cid}-${Date.now()}`, null);
    const venue = {
      getOrder: vi.fn(async () => ({ id: "ext-open", status: "OPEN" })),
      getFills: vi.fn(async () => [revolutFill("vf-open-1", "ext-open", 0.5, 100000, 5, "USD")]),
    };
    const summary = await verifyPendingManualBuys(venue, { cycleId: cid });
    expect(summary.promoted).toHaveLength(0);
    expect(summary.stillPending).toContain(reg.order.id);
    const cyc = await cycleRow(db, cid);
    expect(Number(cyc.total_quantity)).toBeCloseTo(1, 8);
  });

  it("evidencia terminal auténtica: orden y ciclo reflejan exactamente las mismas cantidades/costes/fees, registro original preservado, replay no-op", async () => {
    const { db } = await sharedDb();
    testDatabase.current = db;
    const cid = await seedCycle(db);
    const reg = await recordUnverifiedManualBuy(cid, manualOrderData(cid, 0.5, 100000, "ext-real"), `reg-real-${cid}-${Date.now()}`, null);
    const fills = [
      revolutFill("vf-real-1", "ext-real", 0.3, 100000, 3, "USD"),
      revolutFill("vf-real-2", "ext-real", 0.2, 100000, 0.000002, "BTC"),
    ];
    const venue = {
      getOrder: vi.fn(async (id: string) => ({ id, status: "FILLED", symbol:"BTC-USD",side:"buy",filledSize:id==="ext-two"?.25:.5,orderIdEvidence:"venue_id",filledSizeEvidence:"venue_total" })),
      getFills: vi.fn(async (p: any) => String(p.orderId) === "ext-real" ? fills : []),
    };
    const summary = await verifyPendingManualBuys(venue, { cycleId: cid });
    expect(summary.errors).toHaveLength(0);
    expect(summary.promoted).toContain(reg.order.id);
    // Evidencia: grossQty=0.5, baseFee=0.000002 → netQty=0.499998; grossUsd=50000;
    // quoteFees=3 → costUsd=50003; avg=100000; feesUsd=3+0.000002*100000=3.2.
    const orow = await orderRow(db, reg.order.id);
    expect(orow.execution_status).toBe("filled");
    const ids = JSON.parse(orow.fill_ids_json);
    expect([...ids].sort()).toEqual(["vf-real-1", "vf-real-2"]);
    // La ORDEN refleja exactamente la evidencia bajo semántica canónica.
    expect(Number(orow.gross_base_qty)).toBeCloseTo(0.5, 8);
    expect(Number(orow.net_base_qty)).toBeCloseTo(0.499998, 8);
    expect(Number(orow.gross_value_usd)).toBeCloseTo(50000, 2);
    expect(Number(orow.net_value_usd)).toBeCloseTo(50003, 2);
    expect(Number(orow.fees_usd)).toBeCloseTo(3.2, 2);
    expect(Number(orow.executed_quantity)).toBeCloseTo(0.5, 8);
    expect(orow.fee_source).toBe("exchange_api");
    // El registro original declarado por el usuario queda preservado en auditoría.
    const raw = typeof orow.raw_exchange_response_json === "string" ? JSON.parse(orow.raw_exchange_response_json) : orow.raw_exchange_response_json;
    expect(raw.evidenceKind).toBe("venue_verified_manual_buy");
    expect(raw.originalRegistration).toBeTruthy();
    expect(Number(raw.originalRegistration.quantity)).toBeCloseTo(0.5, 8);
    expect(Number(raw.originalRegistration.price)).toBeCloseTo(100000, 2);
    // El CICLO refleja exactamente el mismo delta verificado.
    const cyc = await cycleRow(db, cid);
    expect(Number(cyc.total_quantity)).toBeCloseTo(1 + 0.499998, 6);
    expect(Number(cyc.capital_used_usd)).toBeCloseTo(100000 + 50003, 2);
    expect(Number(cyc.total_cost_basis_usd)).toBeCloseTo(100000 + 50003, 2);
    expect(Number(cyc.buy_count)).toBe(2);
    // Reconstrucción canónica posterior: reproduce los MISMOS agregados — la
    // promoción jamás deja la fila en una forma que el rebuild reinterpreta.
    const allOrders2 = await db.execute(sql`SELECT * FROM institutional_dca_orders WHERE cycle_id=${cid}`);
    const canonical = rebuildCycleAccountingFromOrders(allOrders2.rows as any[], []);
    expect(canonical.blockingIssues).toHaveLength(0);
    expect(canonical.totalQuantity).toBeCloseTo(1 + 0.499998, 6);
    expect(canonical.capitalUsedUsd).toBeCloseTo(100000 + 50003, 2);
    expect(canonical.buyCount).toBe(2);
    expect(canonical.uncertaintyReasons.filter((r: string) => r.includes("fee"))).toHaveLength(0);
    // Replay: segunda pasada no duplica nada.
    const summary2 = await verifyPendingManualBuys(venue, { cycleId: cid });
    expect(summary2.promoted).toHaveLength(0);
    const cyc2 = await cycleRow(db, cid);
    expect(Number(cyc2.buy_count)).toBe(2);
    const count = await db.execute(sql`SELECT COUNT(*)::int n FROM institutional_dca_orders WHERE cycle_id=${cid} AND order_type='manual_buy'`);
    expect(Number(count.rows[0].n)).toBe(1);
  });

  it("fills vinculados a OTRA orden, de otro par o lado sell jamás agregan — coincidencia de importe insuficiente", async () => {
    const { db } = await sharedDb();
    testDatabase.current = db;
    const cid = await seedCycle(db);
    const reg = await recordUnverifiedManualBuy(cid, manualOrderData(cid, 0.5, 100000, "ext-mine"), `reg-mine-${cid}-${Date.now()}`, null);
    // El venue devuelve fills con los MISMOS importes pero contaminadas: otra orden,
    // otro símbolo, lado sell — ninguna puede agregarse aunque los importes coincidan.
    const venue = {
      getOrder: vi.fn(async (id: string) => ({ id, status: "FILLED", symbol:"BTC-USD",side:"buy",filledSize:id==="ext-two"?.25:.5,orderIdEvidence:"venue_id",filledSizeEvidence:"venue_total" })),
      getFills: vi.fn(async () => [
        revolutFill("vf-f1", "ext-foreign", 0.5, 100000, 5, "USD"),
        revolutFill("vf-f2", "ext-mine", 0.5, 100000, 5, "USD", { symbol: "ETH-USD" }),
        revolutFill("vf-f3", "ext-mine", 0.5, 100000, 5, "USD", { side: "sell" }),
      ]),
    };
    const summary = await verifyPendingManualBuys(venue, { cycleId: cid });
    expect(summary.promoted).toHaveLength(0);
    expect(summary.stillPending).toContain(reg.order.id);
    const cyc = await cycleRow(db, cid);
    expect(Number(cyc.total_quantity)).toBeCloseTo(1, 8);
  });

  it("la promoción no limpia la incertidumbre mientras queden otros registros pendientes", async () => {
    const { db } = await sharedDb();
    testDatabase.current = db;
    const cid = await seedCycle(db);
    const reg1 = await recordUnverifiedManualBuy(cid, manualOrderData(cid, 0.5, 100000, "ext-one"), `reg-one-${cid}-${Date.now()}`, null);
    await recordUnverifiedManualBuy(cid, manualOrderData(cid, 0.25, 100000, "ext-two"), `reg-two-${cid}-${Date.now()}`, null);
    const venue = {
      getOrder: vi.fn(async (id: string) => ({ id, status: "FILLED", symbol:"BTC-USD",side:"buy",filledSize:id==="ext-two"?.25:.5,orderIdEvidence:"venue_id",filledSizeEvidence:"venue_total" })),
      getFills: vi.fn(async (p: any) => String(p.orderId) === "ext-one"
        ? [revolutFill("vf-one-1", "ext-one", 0.5, 100000, 5, "USD")]
        : []),
    };
    const summary = await verifyPendingManualBuys(venue, { cycleId: cid });
    expect(summary.promoted).toContain(reg1.order.id);
    // La incertidumbre del ciclo NO se limpió: queda otro registro pendiente.
    const cyc = await cycleRow(db, cid);
    expect(String(cyc.reconciliation_status ?? "")).not.toBe("reconciled");
    // La posición sí aplicó exactamente la promoción verificada.
    expect(Number(cyc.total_quantity)).toBeCloseTo(1 + 0.5, 6);
  });

  it("cantidad venue incoherente con lo registrado: permanece pendiente", async () => {
    const { db } = await sharedDb();
    testDatabase.current = db;
    const cid = await seedCycle(db);
    const reg = await recordUnverifiedManualBuy(cid, manualOrderData(cid, 0.5, 100000, "ext-mism"), `reg-mism-${cid}-${Date.now()}`, null);
    const venue = {
      getOrder: vi.fn(async (id: string) => ({ id, status: "FILLED", symbol:"BTC-USD",side:"buy",filledSize:id==="ext-two"?.25:.5,orderIdEvidence:"venue_id",filledSizeEvidence:"venue_total" })),
      getFills: vi.fn(async () => [revolutFill("vf-mm-1", "ext-mism", 0.2, 100000, 2, "USD")]),
    };
    const summary = await verifyPendingManualBuys(venue, { cycleId: cid });
    expect(summary.promoted).toHaveLength(0);
    expect(summary.stillPending).toContain(reg.order.id);
    const cyc = await cycleRow(db, cid);
    expect(Number(cyc.total_quantity)).toBeCloseTo(1, 8);
  });

  it("el writer rechaza identidades sintéticas aunque el caller las fuerce", async () => {
    const { db } = await sharedDb();
    testDatabase.current = db;
    const cid = await seedCycle(db);
    const reg = await recordUnverifiedManualBuy(cid, manualOrderData(cid, 0.5, 100000, "ext-synth"), `reg-synth-${cid}-${Date.now()}`, null);
    await expect(promoteVerifiedManualBuy(cid, reg.order.id, {
      fillIds: ["manualreg:fake"],
      grossQty: 0.5, netQty: 0.5, grossUsd: 50000, costUsd: 50000, feesUsd: 0, avgPrice: 100000,
      exchangeOrderId: "ext-synth",
    })).rejects.toThrow(/SYNTHETIC/);
    const cyc = await cycleRow(db, cid);
    expect(Number(cyc.total_quantity)).toBeCloseTo(1, 8);
  });
  it("terminal total mismatch, invalid fee, missing getOrder and foreign venue stay pending",async()=>{
    const {db}=await sharedDb();testDatabase.current=db;
    const cid=await seedCycle(db);
    const reg=await recordUnverifiedManualBuy(cid,manualOrderData(cid,.5,100000,"ext-r6"),"r6-invalid-"+cid,null);
    const order={id:"ext-r6",status:"FILLED",symbol:"BTC-USD",side:"buy",filledSize:.5,orderIdEvidence:"venue_id",filledSizeEvidence:"venue_total"};
    const fill=revolutFill("r6-f1","ext-r6",.5,100000,5,"USD");
    for(const venue of [
      {getOrder:vi.fn(async()=>({...order,filledSize:1})),getFills:vi.fn(async()=>[fill])},
      {getOrder:vi.fn(async()=>order),getFills:vi.fn(async()=>[{...fill,fee:null}])},
      {getFills:vi.fn(async()=>[fill])},
    ]){
      expect((await verifyPendingManualBuys(venue as any,{cycleId:cid})).stillPending).toContain(reg.order.id);
      expect(Number((await cycleRow(db,cid)).total_quantity)).toBe(1);
    }
    const other=await seedCycle(db);
    const foreign=await recordUnverifiedManualBuy(other,{...manualOrderData(other,.5,100000,"ext-r6"),rawExchangeResponseJson:{exchange:"kraken"}},"r6-foreign-"+other,null);
    const getOrder=vi.fn(async()=>order);
    expect((await verifyPendingManualBuys({getOrder,getFills:vi.fn(async()=>[fill])},{cycleId:other})).unverifiable).toContain(foreign.order.id);
    expect(getOrder).not.toHaveBeenCalled();
  });

  it("writer enforces scope, full evidence and exact replay; other uncertainty survives final manual",async()=>{
    const {db}=await sharedDb();testDatabase.current=db;
    const cid=await seedCycle(db);
    // Real ledger entry (EUR conversion unavailable), then a manual record.
    const baseId=Number((await db.execute(sql`SELECT id FROM institutional_dca_orders WHERE cycle_id=${cid} AND order_type='base_buy'`)).rows[0].id);
    const {recordAccountingAdjustment}=await import("../IdcaAccountingAdjustmentLedger");
    const adjustment=await recordAccountingAdjustment({cycleId:cid,pair:"BTC/USD",orderId:baseId,evidenceId:"r6-eur-"+cid,adjustmentType:"late_fee",feeAsset:"EUR",amount:2,source:"test_venue"},db);
    expect(adjustment.evidenceStatus).toBe("pending_conversion");
    const reasonBefore=String((await cycleRow(db,cid)).reconciliation_blocked_reason);
    expect(reasonBefore.length).toBeGreaterThan(0);
    const reg=await recordUnverifiedManualBuy(cid,manualOrderData(cid,.5,100000,"ext-r6-scope"),"r6-scope-"+cid,null);
    const order={id:"ext-r6-scope",status:"FILLED",symbol:"BTC-USD",side:"buy",filledSize:.5,orderIdEvidence:"venue_id",filledSizeEvidence:"venue_total"};
    const fill=revolutFill("r6-scope-fill","ext-r6-scope",.5,100000,5,"USD");
    const evidence={order,fills:[fill]};
    const v={fillIds:["r6-scope-fill"],grossQty:.5,netQty:.5,grossUsd:50000,costUsd:50005,feesUsd:5,avgPrice:100000,exchangeOrderId:"ext-r6-scope",venueEvidence:evidence};
    await expect(promoteVerifiedManualBuy(cid,reg.order.id,{...v,exchangeOrderId:"other"})).rejects.toThrow(/SCOPE/);
    await expect(promoteVerifiedManualBuy(cid,reg.order.id,{...v,costUsd:50006})).rejects.toThrow(/AMOUNT_CONFLICT/);
    expect((await promoteVerifiedManualBuy(cid,reg.order.id,v)).promoted).toBe(true);
    expect((await promoteVerifiedManualBuy(cid,reg.order.id,v)).replayed).toBe(true);
    await expect(promoteVerifiedManualBuy(cid,reg.order.id,{...v,feesUsd:6})).rejects.toThrow();
    const c=await cycleRow(db,cid);
    expect(Number(c.total_quantity)).toBeCloseTo(1.5,8);
    expect(Number(c.capital_used_usd)).toBeCloseTo(150005,2);
    expect(c.reconciliation_blocked_reason).toContain(reasonBefore);
    const adj=(await db.execute(sql`SELECT evidence_status FROM institutional_dca_accounting_adjustments WHERE id=${adjustment.adjustmentId}`)).rows[0];
    expect(adj.evidence_status).toBe("pending_conversion");
    expect(c.reconciliation_blocked_reason).not.toContain("manual_registration_unverified:"+reg.order.id);
    await db.execute(sql`UPDATE institutional_dca_cycles SET status='closed' WHERE id=${cid}`);
    await expect(promoteVerifiedManualBuy(cid,reg.order.id,v)).rejects.toThrow(/SCOPE/);
  });

});
