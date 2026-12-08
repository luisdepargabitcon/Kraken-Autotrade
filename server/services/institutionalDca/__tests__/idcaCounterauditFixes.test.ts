// TANGO P0 — subsanación de contrauditoría independiente. Pruebas de los
// defectos concretos señalados: escritura live por deltas que conmuta con
// fills concurrentes, legacy acumulativo sin re-suma, rebuild incierto que
// conserva la última contabilidad válida, protección contra cero automático,
// ajustes huérfanos, ciclos importados sin órdenes, contrato cerrado de fees
// y estados de ejecución admitidos por allowlist.
import { describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";

const holder = vi.hoisted(() => ({ db: null as any }));
vi.mock("../../../db", () => ({ get db() { return holder.db; }, pool: {} }));

import { makeIdcaPgliteDb, CANDIDATE_LEDGER_MIGRATION, CANDIDATE_PROVENANCE_MIGRATION, CANDIDATE_SUPERSEDE_MIGRATION } from "./helpers/idcaPgliteDb";
import { rebuildCycleAccountingFromOrders, applyCanonicalRebuild, resolveCycleAccountingCertainty } from "../IdcaCanonicalAccounting";
import * as repo from "../IdcaRepository";

const PAIR = "BTC/USD";

async function open() {
  const ctx = await makeIdcaPgliteDb([CANDIDATE_LEDGER_MIGRATION, CANDIDATE_PROVENANCE_MIGRATION, CANDIDATE_SUPERSEDE_MIGRATION]);
  holder.db = ctx.db;
  return ctx;
}
async function seedCycle(db: any, over: Record<string, string | number> = {}) {
  const res = await db.execute(sql`INSERT INTO institutional_dca_cycles (pair, mode, status, total_quantity, capital_used_usd, total_cost_basis_usd, avg_entry_price, buy_count)
    VALUES (${PAIR},'live','active','0','0','0','0',0) RETURNING id`);
  const id = Number(res.rows[0].id);
  for (const [k, v] of Object.entries(over)) await db.execute(sql.raw(`UPDATE institutional_dca_cycles SET ${k}='${v}' WHERE id=${id}`));
  return id;
}
const cyc = async (db: any, id: number) => (await db.execute(sql`SELECT * FROM institutional_dca_cycles WHERE id=${id}`)).rows[0];

describe("contrauditoría — motor canónico", () => {
  it("legacy acumulativo: varias filas del mismo exchange order solo aportan el incremento", () => {
    const row = (id: number, cumQ: string, cumU: string) => ({
      id, side: "buy", quantity: null, executed_quantity: cumQ, executed_usd: cumU,
      net_value_usd: null, fees_usd: "0", fee_source: "exchange_api", exchange_order_id: "X",
      execution_status: "filled", executed_at: `2026-01-0${id}`, mode: "live",
    });
    // Dos filas parciales legacy acumulativas 0.4→1.0: el inventario es 1.0, no 1.4 ni 0.6+1.0.
    const r = rebuildCycleAccountingFromOrders([row(1, "0.4", "40"), row(2, "1.0", "100")]);
    expect(r.totalQuantity).toBeCloseTo(1.0, 8);
    expect(r.capitalUsedUsd).toBeCloseTo(100, 2);
    // Una sola fila final (replay ya consolidado): el total sigue siendo 1.0.
    const solo = rebuildCycleAccountingFromOrders([row(2, "1.0", "100")]);
    expect(solo.totalQuantity).toBeCloseTo(1.0, 8);
    // Fila duplicada exacta: no-op explícito, nunca doble.
    const dup = rebuildCycleAccountingFromOrders([row(1, "0.4", "40"), row(2, "1.0", "100"), { ...row(2, "1.0", "100"), id: 3 }]);
    expect(dup.totalQuantity).toBeCloseTo(1.0, 8);
    expect(dup.includedOrderIds).toHaveLength(2);
  });

  it("estados de ejecución se admiten por allowlist: lo desconocido no se cuenta ni se descarta en silencio", () => {
    const row = (id: number, status: string) => ({
      id, side: "buy", quantity: "1", net_value_usd: "100", fees_usd: "0", fee_source: "exchange_api",
      execution_status: status, executed_at: `2026-01-0${id}`, mode: "live",
    });
    const r = rebuildCycleAccountingFromOrders([row(1, "filled"), row(2, "partial"), row(3, "mystery_state"), row(4, "")]);
    expect(r.totalQuantity).toBeCloseTo(2, 8); // solo los estados contablemente válidos
    expect(r.structuralReasons).toEqual(["execution_status_unknown:3:mystery_state", "execution_status_unknown:4:empty"]);
    expect(r.excludedOrderIds).toEqual([3, 4]);
  });

  it("fee ausente o feeSource vacío marcan incertidumbre y jamás se confirman como cero", () => {
    const base = { id: 1, side: "buy", quantity: "1", net_value_usd: "100", execution_status: "filled", executed_at: "2026-01-01", mode: "live" };
    expect(rebuildCycleAccountingFromOrders([{ ...base, fees_usd: null, fee_source: "" }]).uncertaintyReasons)
      .toEqual(["fee_evidence_unknown:1:empty"]);
    expect(rebuildCycleAccountingFromOrders([{ ...base, fees_usd: null, fee_source: "exchange_api" }]).uncertaintyReasons)
      .toEqual(["fee_amount_missing:1"]);
    // cero confirmado explícito: sin incertidumbre
    expect(rebuildCycleAccountingFromOrders([{ ...base, fees_usd: null, fee_source: "zero_confirmed" }]).uncertaintyReasons).toEqual([]);
    expect(rebuildCycleAccountingFromOrders([{ ...base, fees_usd: "0", fee_source: "exchange_api" }]).uncertaintyReasons).toEqual([]);
    // cero con fee positivo y fuente "none": contradictorio → incierto
    expect(rebuildCycleAccountingFromOrders([{ ...base, fees_usd: "0.5", fee_source: "none" }]).uncertaintyReasons)
      .toEqual(["fee_evidence_unknown:1:none"]);
  });

  it("un ajuste confirmado huérfano bloquea el rebuild; uno pendiente solo marca incertidumbre", async () => {
    const { pg, db } = await open();
    try {
      const id = await seedCycle(db);
      await db.execute(sql`INSERT INTO institutional_dca_orders (cycle_id,pair,mode,order_type,side,price,quantity,gross_value_usd,fees_usd,net_value_usd,execution_status,fee_source)
        VALUES (${id},${PAIR},'live','safety_buy','buy','100','1','100','0','100','filled','exchange_api')`);
      await db.execute(sql`INSERT INTO institutional_dca_accounting_adjustments (cycle_id,pair,mode,exchange_order_id,order_id,adjustment_type,fee_asset,amount,side,evidence_status,evidence_id,source)
        VALUES (${id},${PAIR},'live','x','999999','late_fee','USD','0.5','buy','confirmed','orphan-test','test')`);
      await expect(db.transaction((tx: any) => applyCanonicalRebuild(tx, id, { writer: "test" })))
        .rejects.toThrow(/adjustment_orphan/);
      expect(Number((await cyc(db, id)).total_quantity)).toBe(0);
    } finally { await pg.close(); }
  });

  it("ciclo importado sin órdenes: conserva la última contabilidad válida y queda marcado, nunca se convierte en cantidad cero", async () => {
    const { pg, db } = await open();
    try {
      const id = await seedCycle(db, { total_quantity: "2.5", capital_used_usd: "250.00", total_cost_basis_usd: "250.00", avg_entry_price: "100", buy_count: "1" });
      const r = await db.transaction((tx: any) => applyCanonicalRebuild(tx, id, { writer: "test" }));
      expect(r.written).toBe(true);
      const c = await cyc(db, id);
      expect(Number(c.total_quantity)).toBeCloseTo(2.5, 8); // preservado
      expect(Number(c.capital_used_usd)).toBeCloseTo(250, 2);
      expect(Number(c.buy_count)).toBe(1);
      expect(c.reconciliation_status).toBe("accounting_uncertain");
      expect(String(c.reconciliation_blocked_reason)).toContain("no_order_evidence");
    } finally { await pg.close(); }
  });

  it("rebuild con incertidumbre estructural no sobrescribe agregados aunque el recálculo difiera", async () => {
    const { pg, db } = await open();
    try {
      const id = await seedCycle(db, { total_quantity: "1.5", capital_used_usd: "150.00", total_cost_basis_usd: "150.00", avg_entry_price: "100", buy_count: "1" });
      // Una compra confirmada reconstruible + una ejecución pendiente de evidencia (estructural).
      await db.execute(sql`INSERT INTO institutional_dca_orders (cycle_id,pair,mode,order_type,side,price,quantity,gross_value_usd,fees_usd,net_value_usd,execution_status,fee_source)
        VALUES (${id},${PAIR},'live','safety_buy','buy','100','1','100','0','100','filled','exchange_api'),
               (${id},${PAIR},'live','safety_buy','buy','100','0.5','50','0','50','execution_unknown_pending_reconciliation','exchange_api')`);
      await db.transaction((tx: any) => applyCanonicalRebuild(tx, id, { writer: "test" }));
      const c = await cyc(db, id);
      // El rebuild calculable daría 1.0 — pero el estado estructural conserva los 1.5 válidos previos.
      expect(Number(c.total_quantity)).toBeCloseTo(1.5, 8);
      expect(Number(c.capital_used_usd)).toBeCloseTo(150, 2);
      expect(c.reconciliation_status).toBe("accounting_uncertain");
      expect(String(c.reconciliation_blocked_reason)).toContain("execution_pending_evidence");
    } finally { await pg.close(); }
  });

  it("protección cero automático: inventario previo nunca se anula cuando hay filas excluidas pendientes", async () => {
    const { pg, db } = await open();
    try {
      const id = await seedCycle(db, { total_quantity: "1.5", capital_used_usd: "150.00", total_cost_basis_usd: "150.00", avg_entry_price: "100", buy_count: "1" });
      await db.execute(sql`INSERT INTO institutional_dca_orders (cycle_id,pair,mode,order_type,side,price,quantity,gross_value_usd,fees_usd,net_value_usd,execution_status,fee_source)
        VALUES (${id},${PAIR},'live','safety_buy','buy','100','1.5','150','0','150','pending','exchange_api')`);
      await db.transaction((tx: any) => applyCanonicalRebuild(tx, id, { writer: "test" }));
      const c = await cyc(db, id);
      expect(Number(c.total_quantity)).toBeCloseTo(1.5, 8);
      expect(Number(c.capital_used_usd)).toBeCloseTo(150, 2);
      expect(c.reconciliation_status).toBe("accounting_uncertain");
    } finally { await pg.close(); }
  });

  it("incertidumbre solo de fees: escribe numéricos provisionales pero jamás los declara confirmados", async () => {
    const { pg, db } = await open();
    try {
      const id = await seedCycle(db);
      await db.execute(sql`INSERT INTO institutional_dca_orders (cycle_id,pair,mode,order_type,side,price,quantity,gross_value_usd,fees_usd,net_value_usd,execution_status,fee_source,needs_verification_reason)
        VALUES (${id},${PAIR},'live','safety_buy','buy','100','1','100','0','100','filled','legacy_unknown','fee_unknown_reconciled_fill')`);
      await db.transaction((tx: any) => applyCanonicalRebuild(tx, id, { writer: "test" }));
      const c = await cyc(db, id);
      expect(Number(c.total_quantity)).toBeCloseTo(1, 8);
      expect(c.reconciliation_status).toBe("accounting_uncertain");
      const certain = resolveCycleAccountingCertainty(c, (await db.execute(sql`SELECT * FROM institutional_dca_orders WHERE cycle_id=${id}`)).rows);
      expect(certain.status).toBe("uncertain");
    } finally { await pg.close(); }
  });

  it("partialSellCount se reconstruye coherentemente: solo ventas que no cierran", async () => {
    const { pg, db } = await open();
    try {
      const id = await seedCycle(db);
      const mk = (oid: number, side: string, qty: string, net: string, status = "filled") =>
        `(${id},${PAIR}','live','x','${side}','100','${qty}','${net}','0','${net}','${status}','exchange_api')`;
      await db.execute(sql.raw(`INSERT INTO institutional_dca_orders (cycle_id,pair,mode,order_type,side,price,quantity,gross_value_usd,fees_usd,net_value_usd,execution_status,fee_source) VALUES
        (${id},'${PAIR}','live','b','buy','100','2','200','0','200','filled','exchange_api'),
        (${id},'${PAIR}','live','s1','sell','110','0.5','55','0','55','filled','exchange_api'),
        (${id},'${PAIR}','live','s2','sell','110','0.5','55','0','55','filled','exchange_api')`));
      await db.transaction((tx: any) => applyCanonicalRebuild(tx, id, { writer: "test" }));
      const c = await cyc(db, id);
      expect(Number(c.partial_sell_count)).toBe(2);
      expect(Number(c.total_quantity)).toBeCloseTo(1, 8);
    } finally { await pg.close(); }
  });
});

describe("contrauditoría — escritura live por deltas (ramas operativas no sobrescriben fills)", () => {
  it("applyBuyFillAccounting aplica el delta sobre la fila fresca: un fill intermedio nunca se pierde ni se duplica", async () => {
    const { pg, db } = await open();
    try {
      const id = await seedCycle(db, { total_quantity: "1", capital_used_usd: "100.00", total_cost_basis_usd: "100.00", avg_entry_price: "100", buy_count: "1" });
      // Primer delta (compra safety 0.5 @100 → +0.5 qty, +50 coste)
      await repo.applyBuyFillAccounting(id, {} as any, { qtyDelta: 0.5, costUsdDelta: 50, buyCountDelta: 1 },
        { accountingWriter: "IdcaEngine.checkSafetyBuy", mode: "live", evidence: "ex-fill-a", fillIds: ["fill-ex-fill-a"], orderData: { cycleId: id, pair: "BTC/USD", mode: "live", orderType: "safety_buy", side: "buy", price: "100", quantity: "0.5", grossValueUsd: "50", feesUsd: "0", netValueUsd: "50", triggerReason: "t", executionStatus: "filled", exchangeOrderId: "ex-fill-a" } as any });
      // Simulación de un fill atómico intermedio aplicado directamente en la fila
      await db.execute(sql`UPDATE institutional_dca_cycles SET total_quantity='1.4', capital_used_usd='140.00', total_cost_basis_usd='190.00' WHERE id=${id}`);
      // Segundo delta del motor calculado sobre datos obsoletos — pero se aplica sobre la fila FRESCA:
      // qty final = 1.4 + 0.5 = 1.9, capital = 140 + 50 = 190. Nunca sobrescribe los 1.4 intermedios.
      await repo.applyBuyFillAccounting(id, {} as any, { qtyDelta: 0.5, costUsdDelta: 50, buyCountDelta: 1 },
        { accountingWriter: "IdcaEngine.checkSafetyBuy", mode: "live", evidence: "ex-fill-b", fillIds: ["fill-ex-fill-b"], orderData: { cycleId: id, pair: "BTC/USD", mode: "live", orderType: "safety_buy", side: "buy", price: "100", quantity: "0.5", grossValueUsd: "50", feesUsd: "0", netValueUsd: "50", triggerReason: "t", executionStatus: "filled", exchangeOrderId: "ex-fill-b" } as any });
      const c = await cyc(db, id);
      expect(Number(c.total_quantity)).toBeCloseTo(1.9, 8);
      expect(Number(c.capital_used_usd)).toBeCloseTo(190, 2);
      expect(Number(c.buy_count)).toBe(3);
      expect(Number(c.avg_entry_price)).toBeCloseTo(100, 6); // capital/cantidad canónico
    } finally { await pg.close(); }
  });

  it("applyBuyFillAccounting rechaza live sin evidencia, deltas inválidos y modo discordante", async () => {
    const { pg, db } = await open();
    try {
      const id = await seedCycle(db, { total_quantity: "1", capital_used_usd: "100.00", total_cost_basis_usd: "100.00", avg_entry_price: "100", buy_count: "1" });
      await expect(repo.applyBuyFillAccounting(id, { totalQuantity: "2" } as any, { qtyDelta: 1, costUsdDelta: 100, buyCountDelta: 1 },
        { accountingWriter: "IdcaEngine.checkSafetyBuy", mode: "live" })).rejects.toThrow(/IDCA_ACCOUNTING_LIVE_REQUIRES_EVIDENCE/);
      await expect(repo.applyBuyFillAccounting(id, { totalQuantity: "2" } as any, { qtyDelta: 0, costUsdDelta: 100, buyCountDelta: 1 },
        { accountingWriter: "IdcaEngine.checkSafetyBuy", mode: "live", evidence: "x" })).rejects.toThrow(/IDCA_ACCOUNTING_INVALID_FILL_DELTA/);
      await expect(repo.applyBuyFillAccounting(id, { totalQuantity: "2" } as any, { qtyDelta: 1, costUsdDelta: 100, buyCountDelta: 1 },
        { accountingWriter: "IdcaEngine.checkSafetyBuy", mode: "simulation", evidence: "x" })).rejects.toThrow(/IDCA_ACCOUNTING_MODE_MISMATCH/);
      expect(Number((await cyc(db, id)).total_quantity)).toBe(1);
    } finally { await pg.close(); }
  });

  it("dos escrituras concurrentes se serializan y la revisión optimista rechaza la obsoleta", async () => {
    const { pg, db } = await open();
    try {
      const id = await seedCycle(db, { total_quantity: "1", capital_used_usd: "100.00", total_cost_basis_usd: "100.00", avg_entry_price: "100", buy_count: "1" });
      const before = (await cyc(db, id)).updated_at;
      await repo.applyBuyFillAccounting(id, {} as any, { qtyDelta: 0.5, costUsdDelta: 50, buyCountDelta: 1 },
        { accountingWriter: "IdcaEngine.checkSafetyBuy", mode: "live", evidence: "ex-fill-c", fillIds: ["fill-ex-fill-c"], orderData: { ...{ cycleId: id, pair: "BTC/USD", mode: "live", orderType: "safety_buy", side: "buy", price: "100", quantity: "0.5", grossValueUsd: "50", feesUsd: "0", netValueUsd: "50", triggerReason: "t", executionStatus: "filled" }, exchangeOrderId: "ex-fill-c" } as any });
      // Un segundo escritor que leyó la revisión ANTES del primer write: conflicto, no corrupción.
      await expect(repo.applyBuyFillAccounting(id, {} as any, { qtyDelta: 0.5, costUsdDelta: 50, buyCountDelta: 1 },
        { accountingWriter: "IdcaEngine.checkSafetyBuy", mode: "live", evidence: "ex-fill-stale", fillIds: ["fill-ex-fill-stale"], expectedUpdatedAt: before, fillIds: ["fill-ex-fill-stale"], orderData: { ...{ cycleId: id, pair: "BTC/USD", mode: "live", orderType: "safety_buy", side: "buy", price: "100", quantity: "0.5", grossValueUsd: "50", feesUsd: "0", netValueUsd: "50", triggerReason: "t", executionStatus: "filled" }, exchangeOrderId: "ex-fill-stale" } as any }))
        .rejects.toThrow(/IDCA_ACCOUNTING_REVISION_CONFLICT/);
      // La cantidad no cambió: el write en conflicto nunca persistió.
      expect(Number((await cyc(db, id)).total_quantity)).toBeCloseTo(1.5, 8);
    } finally { await pg.close(); }
  });
});

describe("contrauditoría S1 — idempotencia durable de fills LIVE unificada", () => {
  const ORDER_COLS = "cycle_id,pair,mode,order_type,side,price,quantity,gross_value_usd,fees_usd,net_value_usd,execution_status,fee_source,exchange_order_id";
  const orderDataFor = (cid: number, exId: string, qty = "0.5", cost = "50") => ({
    cycleId: cid, pair: PAIR, mode: "live", orderType: "safety_buy", side: "buy",
    price: "100", quantity: qty, grossValueUsd: cost, feesUsd: "0", netValueUsd: cost,
    executionStatus: "filled", feeSource: "exchange_api", exchangeOrderId: exId,
  });
  const ordersOf = async (db: any, id: number) =>
    (await db.execute(sql`SELECT * FROM institutional_dca_orders WHERE cycle_id=${id}`)).rows;

  it("escritura unificada: fill + orden + ciclo en una transacción — la evidencia durable existe siempre con su contabilidad", async () => {
    const { pg, db } = await open();
    try {
      const id = await seedCycle(db, { total_quantity: "1", capital_used_usd: "100.00", total_cost_basis_usd: "100.00", avg_entry_price: "100", buy_count: "1" });
      const res = await repo.applyBuyFillAccounting(id, {} as any, { qtyDelta: 0.5, costUsdDelta: 50, buyCountDelta: 1 },
        { accountingWriter: "IdcaEngine.checkSafetyBuy", mode: "live", evidence: "ex-unified-1", fillIds: ["fill-ex-unified-1"], orderData: orderDataFor(id, "ex-unified-1") as any });
      expect(res.replayed).toBe(false);
      expect(res.order).toBeTruthy();
      const c = await cyc(db, id);
      expect(Number(c.total_quantity)).toBeCloseTo(1.5, 8);
      const orders = await ordersOf(db, id);
      expect(orders).toHaveLength(1);
      expect(orders[0].exchange_order_id).toBe("ex-unified-1");
    } finally { await pg.close(); }
  });

  it("replay idéntico del mismo fill: no-op exacto — ni doble suma ni orden duplicada ni pérdida", async () => {
    const { pg, db } = await open();
    try {
      const id = await seedCycle(db, { total_quantity: "1", capital_used_usd: "100.00", total_cost_basis_usd: "100.00", avg_entry_price: "100", buy_count: "1" });
      const args = (): [any, any, any, any] => [id, {} as any, { qtyDelta: 0.5, costUsdDelta: 50, buyCountDelta: 1 },
        { accountingWriter: "IdcaEngine.checkSafetyBuy", mode: "live", evidence: "ex-replay-1", fillIds: ["fill-ex-replay-1"], orderData: orderDataFor(id, "ex-replay-1") as any }];
      const first = await repo.applyBuyFillAccounting(...args());
      expect(first.replayed).toBe(false);
      // Replay tras "reinicio": mismo fill, mismo delta — exactamente la misma contabilidad.
      const replay = await repo.applyBuyFillAccounting(...args());
      expect(replay.replayed).toBe(true);
      const c = await cyc(db, id);
      expect(Number(c.total_quantity)).toBeCloseTo(1.5, 8); // NO 2.0
      expect(Number(c.capital_used_usd)).toBeCloseTo(150, 2); // NO 200
      expect(Number(c.buy_count)).toBe(2); // NO 3
      expect(await ordersOf(db, id)).toHaveLength(1); // NO duplicada
      // Tercer replay: sigue sin efecto.
      await repo.applyBuyFillAccounting(...args());
      expect(Number((await cyc(db, id)).total_quantity)).toBeCloseTo(1.5, 8);
      expect(await ordersOf(db, id)).toHaveLength(1);
    } finally { await pg.close(); }
  });

  it("mismo orderId con delta distinto: evidencia contradictoria — falla cerrado sin persistir nada", async () => {
    const { pg, db } = await open();
    try {
      const id = await seedCycle(db, { total_quantity: "1", capital_used_usd: "100.00", total_cost_basis_usd: "100.00", avg_entry_price: "100", buy_count: "1" });
      await repo.applyBuyFillAccounting(id, {} as any, { qtyDelta: 0.5, costUsdDelta: 50, buyCountDelta: 1 },
        { accountingWriter: "IdcaEngine.checkSafetyBuy", mode: "live", evidence: "ex-conflict-1", fillIds: ["fill-ex-conflict-1"], orderData: orderDataFor(id, "ex-conflict-1") as any });
      await expect(repo.applyBuyFillAccounting(id, {} as any, { qtyDelta: 0.7, costUsdDelta: 70, buyCountDelta: 1 },
        { accountingWriter: "IdcaEngine.checkSafetyBuy", mode: "live", evidence: "ex-conflict-1", fillIds: ["fill-ex-conflict-1"], orderData: orderDataFor(id, "ex-conflict-1", "0.7", "70") as any }))
        .rejects.toThrow(/IDCA_FILL_CONFLICT/);
      // Nada cambió: ni la cantidad del fill contradictorio ni una segunda orden.
      expect(Number((await cyc(db, id)).total_quantity)).toBeCloseTo(1.5, 8);
      expect(await ordersOf(db, id)).toHaveLength(1);
    } finally { await pg.close(); }
  });

  it("un fill ya contabilizado en OTRO ciclo nunca puede vincularse aquí: conflicto de alcance", async () => {
    const { pg, db } = await open();
    try {
      const idA = await seedCycle(db, { total_quantity: "1", capital_used_usd: "100.00", total_cost_basis_usd: "100.00", avg_entry_price: "100", buy_count: "1" });
      const idB = await seedCycle(db, { total_quantity: "2", capital_used_usd: "200.00", total_cost_basis_usd: "200.00", avg_entry_price: "100", buy_count: "1" });
      await repo.applyBuyFillAccounting(idA, {} as any, { qtyDelta: 0.5, costUsdDelta: 50, buyCountDelta: 1 },
        { accountingWriter: "IdcaEngine.checkSafetyBuy", mode: "live", evidence: "ex-shared-1", fillIds: ["fill-ex-shared-1"], orderData: orderDataFor(idA, "ex-shared-1") as any });
      await expect(repo.applyBuyFillAccounting(idB, {} as any, { qtyDelta: 0.5, costUsdDelta: 50, buyCountDelta: 1 },
        { accountingWriter: "IdcaEngine.checkSafetyBuy", mode: "live", evidence: "ex-shared-1", fillIds: ["fill-ex-shared-1"], orderData: orderDataFor(idB, "ex-shared-1") as any }))
        .rejects.toThrow(/IDCA_FILL_SCOPE_CONFLICT/);
      expect(Number((await cyc(db, idB)).total_quantity)).toBeCloseTo(2, 8);
      expect(await ordersOf(db, idB)).toHaveLength(0);
    } finally { await pg.close(); }
  });

  it("evidencia que no coincide con la orden registrada se rechaza antes de tocar la DB", async () => {
    const { pg, db } = await open();
    try {
      const id = await seedCycle(db, { total_quantity: "1", capital_used_usd: "100.00", total_cost_basis_usd: "100.00", avg_entry_price: "100", buy_count: "1" });
      await expect(repo.applyBuyFillAccounting(id, {} as any, { qtyDelta: 0.5, costUsdDelta: 50, buyCountDelta: 1 },
        { accountingWriter: "IdcaEngine.checkSafetyBuy", mode: "live", evidence: "ex-real-1", fillIds: ["fill-ex-real-1"], orderData: orderDataFor(id, "ex-distinto") as any }))
        .rejects.toThrow(/IDCA_ACCOUNTING_EVIDENCE_MISMATCH/);
      expect(Number((await cyc(db, id)).total_quantity)).toBeCloseTo(1, 8);
      expect(await ordersOf(db, id)).toHaveLength(0);
    } finally { await pg.close(); }
  });

  it("fallo intermedio en la inserción de la orden: el delta contable se revierte con ella (atomicidad fill+orden+ciclo)", async () => {
    const { pg, db } = await open();
    try {
      const id = await seedCycle(db, { total_quantity: "1", capital_used_usd: "100.00", total_cost_basis_usd: "100.00", avg_entry_price: "100", buy_count: "1" });
      // Orden inválida (pair nulo viola NOT NULL) → toda la transacción revierte.
      const bad = { ...orderDataFor(id, "ex-rollback-1"), pair: null };
      await expect(repo.applyBuyFillAccounting(id, {} as any, { qtyDelta: 0.5, costUsdDelta: 50, buyCountDelta: 1 },
        { accountingWriter: "IdcaEngine.checkSafetyBuy", mode: "live", evidence: "ex-rollback-1", fillIds: ["fill-ex-rollback-1"], orderData: bad as any }))
        .rejects.toThrow();
      expect(Number((await cyc(db, id)).total_quantity)).toBeCloseTo(1, 8); // delta revertido
      expect(Number((await cyc(db, id)).buy_count)).toBe(1);
      expect(await ordersOf(db, id)).toHaveLength(0);
    } finally { await pg.close(); }
  });
});

describe("contrauditoría S1 — escritor delta de ventas y prohibición de absolutos LIVE", () => {
  const sellOrderData = (cid: number, exId: string, qty = "0.5", price = "110") => ({
    cycleId: cid, pair: PAIR, mode: "live", orderType: "final_sell", side: "sell",
    price, quantity: qty, grossValueUsd: (Number(qty) * Number(price)).toFixed(2), feesUsd: "0",
    netValueUsd: (Number(qty) * Number(price)).toFixed(2),
    executionStatus: "filled", feeSource: "exchange_api", exchangeOrderId: exId,
  });

  it("REGRESIÓN EXIGIDA: el coste proporcional se calcula sobre la fila FRESCA bloqueada — inventario 2, capital 210, venta 0.5 → coste 52.50, capital restante 157.50", async () => {
    const { pg, db } = await open();
    try {
      const id = await seedCycle(db, { total_quantity: "2", capital_used_usd: "210.00", total_cost_basis_usd: "210.00", avg_entry_price: "105", buy_count: "2" });
      const r = await repo.applySellFillAccounting(id, {} as any, { qtyDelta: 0.5, netProceedsUsd: 55, partialSellCountDelta: 1 },
        { accountingWriter: "IdcaLiveAccounting.legacyPort", mode: "live", evidence: "ex-sell-mand", fillIds: ["fill-ex-sell-mand"], orderData: sellOrderData(id, "ex-sell-mand") as any });
      const c = await cyc(db, id);
      // costSold = 210 * (0.5/2) = 52.50 — nunca un valor aportado por el caller.
      expect(r.computed?.costBasisSold).toBeCloseTo(52.5, 2);
      expect(Number(c.capital_used_usd)).toBeCloseTo(157.5, 2);
      expect(Number(c.total_quantity)).toBeCloseTo(1.5, 8);
      expect(Number(c.realized_pnl_usd)).toBeCloseTo(55 - 52.5, 2);
      expect(Number(c.realized_cost_basis_usd)).toBeCloseTo(52.5, 2);
      // totalCostBasisUsd es coste histórico acumulado de adquisición: INALTERADO.
      expect(Number(c.total_cost_basis_usd)).toBeCloseTo(210, 2);
    } finally { await pg.close(); }
  });

  it("applySellFillAccounting resta sobre la fila fresca: un fill intermedio nunca se sobrescribe ni se doble-descuenta", async () => {
    const { pg, db } = await open();
    try {
      const id = await seedCycle(db, { total_quantity: "2", capital_used_usd: "200.00", total_cost_basis_usd: "200.00", avg_entry_price: "100", buy_count: "2" });
      await repo.applySellFillAccounting(id, {} as any, { qtyDelta: 0.5, netProceedsUsd: 55, partialSellCountDelta: 1 },
        { accountingWriter: "IdcaLiveAccounting.legacyPort", mode: "live", evidence: "ex-sell-1", fillIds: ["fill-ex-sell-1"], orderData: sellOrderData(id, "ex-sell-1") as any });
      // Fill de compra intermedio aplicado directamente (simula el escritor atómico)
      await db.execute(sql`UPDATE institutional_dca_cycles SET total_quantity='2.0', capital_used_usd='210.00', total_cost_basis_usd='210.00' WHERE id=${id}`);
      // Segunda venta: la proporción se calcula sobre la fila FRESCA bloqueada:
      // qty = 2.0 - 0.5 = 1.5 (nunca pisa el fill intermedio); coste = 210*(0.5/2) = 52.50;
      // capital = 210 - 52.50 = 157.50 — el resultado defectuoso de 160 queda rechazado.
      await repo.applySellFillAccounting(id, {} as any, { qtyDelta: 0.5, netProceedsUsd: 55, partialSellCountDelta: 1 },
        { accountingWriter: "IdcaLiveAccounting.legacyPort", mode: "live", evidence: "ex-sell-2", fillIds: ["fill-ex-sell-2"], orderData: sellOrderData(id, "ex-sell-2") as any });
      const c = await cyc(db, id);
      expect(Number(c.total_quantity)).toBeCloseTo(1.5, 8);
      expect(Number(c.capital_used_usd)).toBeCloseTo(157.5, 2);
      expect(Number(c.realized_pnl_usd)).toBeCloseTo((55 - 50) + (55 - 52.5), 2);
      expect(Number(c.partial_sell_count)).toBe(2);
      // Acumulado histórico intacto pese a dos ventas.
      expect(Number(c.total_cost_basis_usd)).toBeCloseTo(210, 2);
    } finally { await pg.close(); }
  });

  it("una orden de cierre NO elimina cantidades no vendidas: fill parcial terminal deja residuo proporcional", async () => {
    const { pg, db } = await open();
    try {
      const id = await seedCycle(db, { total_quantity: "2", capital_used_usd: "210.00", total_cost_basis_usd: "210.00", avg_entry_price: "105", buy_count: "2" });
      // El venue solo ejecutó 1.0 de las 2 — el ciclo NO puede quedar a cero.
      await repo.applySellFillAccounting(id, {} as any, { qtyDelta: 1.0, netProceedsUsd: 110, partialSellCountDelta: 0 },
        { accountingWriter: "IdcaLiveAccounting.legacyPort", mode: "live", evidence: "ex-sell-partialclose", fillIds: ["fill-ex-sell-partialclose"], orderData: sellOrderData(id, "ex-sell-partialclose", "1") as any });
      const c = await cyc(db, id);
      expect(Number(c.total_quantity)).toBeCloseTo(1.0, 8);
      expect(Number(c.capital_used_usd)).toBeCloseTo(105, 2);
      // Evidencia de venta superior al inventario: fallo cerrado, nunca inventar.
      await expect(repo.applySellFillAccounting(id, {} as any, { qtyDelta: 5, netProceedsUsd: 500, partialSellCountDelta: 0 },
        { accountingWriter: "IdcaLiveAccounting.legacyPort", mode: "live", evidence: "ex-sell-excess", fillIds: ["fill-ex-sell-excess"], orderData: sellOrderData(id, "ex-sell-excess", "5", "100") as any })).rejects.toThrow(/IDCA_SELL_EXCEEDS_INVENTORY/);
      // Venta sin inventario: evidencia contradictoria.
      const empty = await seedCycle(db, { total_quantity: "0", capital_used_usd: "0", total_cost_basis_usd: "100.00", avg_entry_price: "0", buy_count: "1" });
      await expect(repo.applySellFillAccounting(empty, {} as any, { qtyDelta: 0.5, netProceedsUsd: 50, partialSellCountDelta: 0 },
        { accountingWriter: "IdcaLiveAccounting.legacyPort", mode: "live", evidence: "ex-sell-empty", fillIds: ["fill-ex-sell-empty"], orderData: sellOrderData(empty, "ex-sell-empty", "0.5", "100") as any })).rejects.toThrow(/IDCA_SELL_WITHOUT_INVENTORY/);
    } finally { await pg.close(); }
  });

  it("replay idéntico de venta: no-op exacto; cierre terminal idempotente; misma clave distinta cantidad falla cerrado", async () => {
    const { pg, db } = await open();
    try {
      const id = await seedCycle(db, { total_quantity: "1", capital_used_usd: "100.00", total_cost_basis_usd: "100.00", avg_entry_price: "100", buy_count: "1" });
      const args = (): [any, any, any, any] => [id, {} as any, { qtyDelta: 1, netProceedsUsd: 110, partialSellCountDelta: 0 },
        { accountingWriter: "IdcaLiveAccounting.legacyPort", mode: "live", evidence: "ex-close-1", fillIds: ["fill-ex-close-1"], orderData: sellOrderData(id, "ex-close-1", "1") as any }];
      const first = await repo.applySellFillAccounting(...args());
      expect(first.replayed).toBe(false);
      expect(Number(first.cycle.totalQuantity)).toBeCloseTo(0, 8);
      expect(Number(first.cycle.capitalUsedUsd)).toBeCloseTo(0, 2);
      expect(Number(first.cycle.realizedPnlUsd)).toBeCloseTo(10, 2);
      // El cierre NO pone a cero el coste histórico acumulado de adquisición.
      expect(Number(first.cycle.totalCostBasisUsd)).toBeCloseTo(100, 2);
      // Replay tras reinicio: no-op — no vuelve a restar ni duplica la orden.
      const replay = await repo.applySellFillAccounting(...args());
      expect(replay.replayed).toBe(true);
      const orders = (await db.execute(sql`SELECT * FROM institutional_dca_orders WHERE cycle_id=${id}`)).rows;
      expect(orders).toHaveLength(1);
      // Conflicto: misma clave con cantidad distinta.
      await expect(repo.applySellFillAccounting(id, {} as any, { qtyDelta: 0.5, netProceedsUsd: 55, partialSellCountDelta: 1 },
        { accountingWriter: "IdcaLiveAccounting.legacyPort", mode: "live", evidence: "ex-close-1", fillIds: ["fill-ex-close-1b"], orderData: sellOrderData(id, "ex-close-1", "0.5", "110") as any })).rejects.toThrow(/IDCA_FILL_CONFLICT/);
      // totalCostBasisUsd no se puede escribir en una venta.
      await expect(repo.applySellFillAccounting(id, { totalCostBasisUsd: "0" } as any, { qtyDelta: 0.5, netProceedsUsd: 55, partialSellCountDelta: 1 },
        { accountingWriter: "IdcaLiveAccounting.legacyPort", mode: "live", evidence: "ex-close-x", fillIds: ["fill-ex-close-x"], orderData: sellOrderData(id, "ex-close-x", "0.5", "110") as any })).rejects.toThrow(/IDCA_ACCOUNTING_COST_BASIS_WRITE_FORBIDDEN/);
    } finally { await pg.close(); }
  });

  it("prohibición de absolutos LIVE: updateCycle genérico no puede escribir posición ni PnL en live aunque haya evidencia", async () => {
    const { pg, db } = await open();
    try {
      const id = await seedCycle(db, { total_quantity: "1", capital_used_usd: "100.00", total_cost_basis_usd: "100.00", avg_entry_price: "100", buy_count: "1" });
      await expect(repo.updateCycle(id, { totalQuantity: "2" } as any,
        { accountingWriter: "IdcaEngine.checkSafetyBuy", mode: "live", evidence: "ex-abs-1" })).rejects.toThrow(/IDCA_ACCOUNTING_LIVE_ABSOLUTE_FORBIDDEN/);
      await expect(repo.updateCycle(id, { realizedPnlUsd: "50" } as any,
        { accountingWriter: "IdcaLiveAccounting.legacyPort", mode: "live", evidence: "ex-abs-2" })).rejects.toThrow(/IDCA_ACCOUNTING_LIVE_ABSOLUTE_FORBIDDEN/);
      // Nada cambió.
      expect(Number((await cyc(db, id)).total_quantity)).toBeCloseTo(1, 8);
      // Los campos no contables siguen permitidos en live.
      await repo.updateCycle(id, { currentPrice: "101" } as any);
      expect(Number((await cyc(db, id)).current_price)).toBeCloseTo(101, 2);
    } finally { await pg.close(); }
  });
});

describe("S5: propagación de incertidumbre a gates de exposición", () => {
  it("exposureIncreaseBlockReason bloquea con marcadores persistentes y permite cuando están limpios", async () => {
    const { exposureIncreaseBlockReason } = await import("../IdcaCanonicalAccounting");
    // Monetary/structural uncertainty persisted as blocked reason → blocked
    expect(exposureIncreaseBlockReason({ reconciliation_blocked_reason: "fee_unknown" })).toContain("fee_unknown");
    expect(exposureIncreaseBlockReason({ reconciliationBlockedReason: "no_order_evidence" })).toContain("no_order_evidence");
    // Marked uncertain without textual reason → still blocked
    expect(exposureIncreaseBlockReason({ reconciliation_status: "accounting_uncertain" })).toBe("accounting_uncertain");
    // Clean cycle → exposure may increase
    expect(exposureIncreaseBlockReason({ reconciliation_blocked_reason: null, reconciliation_status: "reconciled" })).toBeNull();
    expect(exposureIncreaseBlockReason({})).toBeNull();
  });

  it("la incertidumbre monetaria NO altera el estado operativo del ciclo (salidas preservadas)", async () => {
    // Canonical rebuild with fee-level uncertainty keeps cycle status untouched:
    // only reconciliation markers change — exits keep flowing through manageCycle.
    const { rebuildCycleAccountingFromOrders } = await import("../IdcaCanonicalAccounting");
    const orders = [{
      id: 1, cycle_id: 1, pair: "XXBTZUSD", mode: "live", side: "buy",
      executed_quantity: "1", executed_price: "100", executed_usd: "100",
      fee_usd: null, fee_source: null, execution_status: "filled", exchange_order_id: "o1",
    }];
    const r = rebuildCycleAccountingFromOrders(orders, []);
    expect(r.uncertaintyReasons.length).toBeGreaterThan(0);
    expect(r.structuralReasons.length).toBe(0);
    // Quantities/costs remain computable — position is NOT zeroed nor structurally blocked
    expect(r.totalQuantity).toBeCloseTo(1, 8);
    expect(r.capitalUsedUsd).toBeCloseTo(100, 2);
  });
});

