// TANGO certificación final — verificación posterior de compras manuales:
//  1. sin externalOrderId: pendiente perpetuo, jamás promovido por importes;
//  2. evidencia venue ausente: permanece pendiente;
//  3. evidencia auténtica vinculada por order id: promoción exacta una sola vez
//     con ids reales, replay no-op, cero duplicación;
//  4. coincidencia de importe en OTRA orden: nunca promueve;
//  5. cantidad venue incoherente con lo registrado: permanece pendiente.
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

let dbPromise: Promise<{ pg: any; db: any }> | null = null;
function sharedDb() {
  if (!dbPromise) dbPromise = makeIdcaPgliteDb(CANDIDATE_MIGRATIONS_ALL);
  return dbPromise;
}

async function seedCycle(db: any, tag: string) {
  const res = await db.execute(sql`INSERT INTO institutional_dca_cycles
    (pair, mode, status, total_quantity, capital_used_usd, total_cost_basis_usd, avg_entry_price, buy_count)
    VALUES ('BTC/USD','live','active','1','100000','100000','100000',1) RETURNING id`);
  return Number(res.rows[0].id);
}

function manualOrderData(cycleId: number, qty: number, price: number, externalOrderId?: string) {
  return {
    cycleId, pair: "BTC/USD", mode: "live", orderType: "manual_buy", side: "buy",
    price: price.toFixed(8), quantity: qty.toFixed(8),
    grossValueUsd: (qty * price).toFixed(8), feesUsd: "0", slippageUsd: "0", netValueUsd: (qty * price).toFixed(8),
    triggerReason: "test", humanReason: "test", executionStatus: "filled",
    exchangeOrderId: externalOrderId,
    rawExchangeResponseJson: { manualEntry: true },
  } as any;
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

describe("verificación posterior de compras manuales pendientes", () => {
  it("sin externalOrderId: pendiente perpetuo — la coincidencia de importes jamás promueve", async () => {
    const { db } = await sharedDb();
    testDatabase.current = db;
    const cid = await seedCycle(db, "a");
    const reg = await recordUnverifiedManualBuy(cid, manualOrderData(cid, 0.5, 100000), `reg-noext-${cid}-${Date.now()}`, null);
    // El venue TIENE fills con exactamente los mismos importes — pero el registro
    // no aporta order id: no existe vínculo verificable.
    const venue = { getFills: vi.fn(async () => [{ id: "venue-other-1", order_id: "some-other-order", quantity: 0.5, price: 100000, fee: 10, fee_asset: "USD", fee_evidence: "venue_amount" }]) };
    const summary = await verifyPendingManualBuys(venue, { cycleId: cid });
    expect(summary.unverifiable).toContain(reg.order.id);
    expect(summary.promoted).toHaveLength(0);
    // La posición no cambió: sigue exactamente como antes del registro.
    const cyc = await cycleRow(db, cid);
    expect(Number(cyc.total_quantity)).toBeCloseTo(1, 8);
    expect(Number(cyc.buy_count)).toBe(1);
    // Ni siquiera se consultó el venue — no hay nada que verificar.
    expect(venue.getFills).not.toHaveBeenCalled();
    const orow = await orderRow(db, reg.order.id);
    expect(orow.execution_status).toBe("execution_unknown_pending_reconciliation");
  });

  it("evidencia venue ausente: permanece pendiente sin tocar la posición", async () => {
    const { db } = await sharedDb();
    testDatabase.current = db;
    const cid = await seedCycle(db, "b");
    const reg = await recordUnverifiedManualBuy(cid, manualOrderData(cid, 0.5, 100000, "ext-order-empty"), `reg-empty-${cid}-${Date.now()}`, null);
    const venue = { getFills: vi.fn(async () => []) };
    const summary = await verifyPendingManualBuys(venue, { cycleId: cid });
    expect(summary.stillPending).toContain(reg.order.id);
    expect(summary.promoted).toHaveLength(0);
    const cyc = await cycleRow(db, cid);
    expect(Number(cyc.total_quantity)).toBeCloseTo(1, 8);
  });

  it("evidencia auténtica vinculada por order id: promoción exacta una vez con ids reales, replay no-op", async () => {
    const { db } = await sharedDb();
    testDatabase.current = db;
    const cid = await seedCycle(db, "c");
    const reg = await recordUnverifiedManualBuy(cid, manualOrderData(cid, 0.5, 100000, "ext-order-real"), `reg-real-${cid}-${Date.now()}`, null);
    const fills = [
      { id: "vf-manual-1", order_id: "ext-order-real", symbol: "BTC/USD", quantity: 0.3, price: 100000, fee: 3, fee_asset: "USD", fee_evidence: "venue_amount" },
      { id: "vf-manual-2", order_id: "ext-order-real", symbol: "BTC/USD", quantity: 0.2, price: 100000, fee: 0.000002, fee_asset: "BTC", fee_evidence: "venue_amount" },
    ];
    const venue = { getFills: vi.fn(async (p: any) => String(p.orderId) === "ext-order-real" ? fills : []) };
    const summary = await verifyPendingManualBuys(venue, { cycleId: cid });
    expect(summary.errors).toHaveLength(0);
    expect(summary.promoted).toContain(reg.order.id);
    // La orden quedó promovida con ids venue auténticos — nunca sintéticos.
    const orow = await orderRow(db, reg.order.id);
    expect(orow.execution_status).toBe("filled");
    const ids = JSON.parse(orow.fill_ids_json);
    expect([...ids].sort()).toEqual(["vf-manual-1", "vf-manual-2"]);
    expect(ids.every((x: string) => !x.startsWith("manualreg:"))).toBe(true);
    // Contabilidad exacta: qty = 1 + (0.5 - 0.000002), capital += gross+quoteFees.
    const cyc = await cycleRow(db, cid);
    expect(Number(cyc.total_quantity)).toBeCloseTo(1 + 0.5 - 0.000002, 6);
    expect(Number(cyc.capital_used_usd)).toBeCloseTo(100000 + 50000 + 3, 2);
    expect(Number(cyc.buy_count)).toBe(2);
    // La incertidumbre del ciclo quedó resuelta (era exclusivamente este registro).
    expect(cyc.reconciliation_blocked_reason ?? null).toBeNull();
    // Replay: segunda pasada no duplica — exactamente cero cambios adicionales.
    const summary2 = await verifyPendingManualBuys(venue, { cycleId: cid });
    expect(summary2.promoted).toHaveLength(0);
    const cyc2 = await cycleRow(db, cid);
    expect(Number(cyc2.total_quantity)).toBeCloseTo(1 + 0.5 - 0.000002, 6);
    expect(Number(cyc2.buy_count)).toBe(2);
    const count = await db.execute(sql`SELECT COUNT(*)::int n FROM institutional_dca_orders WHERE cycle_id=${cid} AND order_type='manual_buy'`);
    expect(Number(count.rows[0].n)).toBe(1); // la misma fila, jamás una segunda
  });

  it("coincidencia de importe en OTRA orden: nunca promueve", async () => {
    const { db } = await sharedDb();
    testDatabase.current = db;
    const cid = await seedCycle(db, "d");
    const reg = await recordUnverifiedManualBuy(cid, manualOrderData(cid, 0.5, 100000, "ext-order-mine"), `reg-mine-${cid}-${Date.now()}`, null);
    // El venue solo tiene fills — con EXACTAMENTE los mismos importes — bajo OTRO order id.
    const venue = { getFills: vi.fn(async (p: any) => String(p.orderId) === "ext-order-foreign"
      ? [{ id: "vf-foreign-1", order_id: "ext-order-foreign", quantity: 0.5, price: 100000, fee: 5, fee_asset: "USD", fee_evidence: "venue_amount" }]
      : []) };
    const summary = await verifyPendingManualBuys(venue, { cycleId: cid });
    expect(summary.promoted).toHaveLength(0);
    expect(summary.stillPending).toContain(reg.order.id);
    const cyc = await cycleRow(db, cid);
    expect(Number(cyc.total_quantity)).toBeCloseTo(1, 8);
    expect(Number(cyc.buy_count)).toBe(1);
  });

  it("cantidad venue incoherente con lo registrado: permanece pendiente", async () => {
    const { db } = await sharedDb();
    testDatabase.current = db;
    const cid = await seedCycle(db, "e");
    const reg = await recordUnverifiedManualBuy(cid, manualOrderData(cid, 0.5, 100000, "ext-order-mismatch"), `reg-mism-${cid}-${Date.now()}`, null);
    // El venue confirma la orden pero con cantidad MUY distinta de la registrada.
    const venue = { getFills: vi.fn(async () => [{ id: "vf-mism-1", order_id: "ext-order-mismatch", quantity: 0.2, price: 100000, fee: 2, fee_asset: "USD", fee_evidence: "venue_amount" }]) };
    const summary = await verifyPendingManualBuys(venue, { cycleId: cid });
    expect(summary.promoted).toHaveLength(0);
    expect(summary.stillPending).toContain(reg.order.id);
    const cyc = await cycleRow(db, cid);
    expect(Number(cyc.total_quantity)).toBeCloseTo(1, 8);
  });

  it("el writer rechaza identidades sintéticas aunque el caller las fuerce", async () => {
    const { db } = await sharedDb();
    testDatabase.current = db;
    const cid = await seedCycle(db, "f");
    const reg = await recordUnverifiedManualBuy(cid, manualOrderData(cid, 0.5, 100000, "ext-order-synth"), `reg-synth-${cid}-${Date.now()}`, null);
    await expect(promoteVerifiedManualBuy(cid, reg.order.id, {
      fillIds: ["manualreg:fake"],
      grossQty: 0.5, netQty: 0.5, costUsd: 50000, feesUsd: 0, avgPrice: 100000,
      exchangeOrderId: "ext-order-synth",
    })).rejects.toThrow(/SYNTHETIC/);
    const cyc = await cycleRow(db, cid);
    expect(Number(cyc.total_quantity)).toBeCloseTo(1, 8);
  });
});
