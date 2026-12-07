// TANGO P0 — recorrido contable real sobre PGlite desechable:
// compra acumulada 0.4 -> 1.0, venta parcial, reconciliación de arranque,
// cleanup, repetición de ambos, venta terminal y replay de todos los eventos.
// Los caminos contables y transaccionales son los reales del repositorio
// (aplicación atómica, startup reconciliation, cleanup); solo se sustituye la
// conexión de infraestructura por PGlite.
import { describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";

const holder = vi.hoisted(() => ({ db: null as any }));
vi.mock("../../../db", () => ({ get db() { return holder.db; }, pool: {} }));

import { makeIdcaPgliteDb } from "./helpers/idcaPgliteDb";
import { applyReconciledOutcomeAtomic } from "../IdcaLiveAtomicApply";
import { voidPhantomBuyAndRecalculateCycle } from "../IdcaStartupReconciliationService";
import { applyCleanup } from "../IdcaHistoricalDuplicateCleanupService";

const PAIR = "BTC/USD";

async function seed(db: any) {
  const res = await db.execute(sql`INSERT INTO institutional_dca_cycles (pair, mode, status, total_quantity, capital_used_usd, total_cost_basis_usd, avg_entry_price, buy_count)
    VALUES (${PAIR},'live','active','0','0','0','0',0) RETURNING id`);
  const cycleId = Number(res.rows[0].id);
  for (const [id, side] of [["IDCA_buy_1", "buy"], ["IDCA_sell_1", "sell"], ["IDCA_sell_2", "sell"]]) {
    await db.execute(sql`INSERT INTO order_intents (client_order_id,exchange,pair,side,volume,status,internal_intent_id,engine_owner,policy_version,execution_mode,lot_id,reason)
      VALUES (${id},'revolutx',${PAIR},${side},'1','accepted_pending',${id},'IDCA','IDCA_WP10','live',${String(cycleId)},'IDCA_META:{"reason":"test"}')`);
  }
  return cycleId;
}

function buyEvent(cycleId: number, cumQty: number, cumGross: number, cumFee: number, fills: string[], terminal: boolean) {
  return {
    clientOrderId: "IDCA_buy_1", cycleId, pair: PAIR, exchangeOrderId: "ex-buy-1", feeSource: "venue",
    newStatus: terminal ? "filled" : "partially_filled", mergedFillIds: fills, newFillIds: fills, terminal,
    fillPrice: 100, fillVolume: cumQty, feeUsd: cumFee,
    effect: {
      side: "buy" as const, cumulativeFilledQty: cumQty, cumulativeNetFilledQty: cumQty, cumulativeGrossValueUsd: cumGross,
      cumulativeFeesUsd: cumFee, cumulativeCostBasisFeeUsd: cumFee, deltaQty: cumQty, deltaGrossValueUsd: cumGross, deltaFeesUsd: cumFee,
      deltaCostBasisFeeUsd: cumFee, deltaNetQty: cumQty, averagePrice: 100, orderType: "safety_buy", triggerReason: "safety_buy", terminal,
    },
  } as any;
}

function sellEvent(cycleId: number, clientOrderId: string, exch: string, qty: number, gross: number, fee: number, fill: string) {
  return {
    clientOrderId, cycleId, pair: PAIR, exchangeOrderId: exch, feeSource: "venue",
    newStatus: "filled", mergedFillIds: [fill], newFillIds: [fill], terminal: true, fillPrice: gross / qty, fillVolume: qty, feeUsd: fee,
    effect: {
      side: "sell" as const, cumulativeFilledQty: qty, cumulativeGrossValueUsd: gross, cumulativeFeesUsd: fee,
      deltaQty: qty, deltaGrossValueUsd: gross, deltaFeesUsd: fee, averagePrice: gross / qty,
      closePosition: false, orderType: "take_profit", triggerReason: "take_profit",
    },
  } as any;
}

async function state(db: any, cycleId: number) {
  const c = (await db.execute(sql`SELECT * FROM institutional_dca_cycles WHERE id=${cycleId}`)).rows[0];
  const orders = (await db.execute(sql`SELECT * FROM institutional_dca_orders WHERE cycle_id=${cycleId} ORDER BY id`)).rows;
  const live = orders.filter((o: any) => o.execution_status !== "phantom_voided");
  return {
    status: c.status, qty: Number(c.total_quantity), capital: Number(c.capital_used_usd), costBasis: Number(c.total_cost_basis_usd),
    avg: Number(c.avg_entry_price), buyCount: Number(c.buy_count), realizedPnl: Number(c.realized_pnl_usd ?? 0),
    realizedCost: Number(c.realized_cost_basis_usd ?? 0),
    orders: orders.length,
    buyFees: live.filter((o: any) => o.side === "buy").reduce((s: number, o: any) => s + Number(o.fees_usd), 0),
    sellFees: live.filter((o: any) => o.side === "sell").reduce((s: number, o: any) => s + Number(o.fees_usd), 0),
  };
}

function expectState(s: any, e: Record<string, number | string>) {
  for (const [k, v] of Object.entries(e)) {
    if (typeof v === "number") expect(s[k], k).toBeCloseTo(v, k === "qty" ? 8 : 2);
    else expect(s[k], k).toBe(v);
  }
}

describe("recorrido contable canónico: compra acumulada, venta parcial, arranque, cleanup, venta terminal y replay", () => {
  it("mantiene inventario, capital, coste, precio medio, PnL, comisiones y número de órdenes en cada paso", async () => {
    const { pg, db } = await makeIdcaPgliteDb();
    holder.db = db;
    try {
      const cycleId = await seed(db);
      const AFTER_SELL_1 = { status: "active", qty: 0.7, capital: 70.07, costBasis: 100.10, avg: 100.10, buyCount: 1, realizedPnl: 2.94, realizedCost: 30.03 };

      // 1. Compra parcial acumulada 0.4
      const b1 = buyEvent(cycleId, 0.4, 40, 0.04, ["bf1"], false);
      expect((await applyReconciledOutcomeAtomic(b1, db)).quantityApplied).toBeCloseTo(0.4, 8);
      expectState(await state(db, cycleId), { qty: 0.4, capital: 40.04, costBasis: 40.04, avg: 100.10, orders: 1, buyFees: 0.04 });

      // 2. Compra terminal acumulada 1.0 (delta 0.6, nunca 1.4)
      const b2 = buyEvent(cycleId, 1.0, 100, 0.10, ["bf1", "bf2"], true);
      expect((await applyReconciledOutcomeAtomic(b2, db)).quantityApplied).toBeCloseTo(0.6, 8);
      expectState(await state(db, cycleId), { qty: 1.0, capital: 100.10, costBasis: 100.10, avg: 100.10, buyCount: 1, orders: 2, buyFees: 0.10 });

      // 3. Venta parcial 0.3 @110 (fee quote 0.03)
      const s1 = sellEvent(cycleId, "IDCA_sell_1", "ex-sell-1", 0.3, 33, 0.03, "sf1");
      expect((await applyReconciledOutcomeAtomic(s1, db)).closed).toBe(false);
      expectState(await state(db, cycleId), { ...AFTER_SELL_1, orders: 3, sellFees: 0.03 });

      // Un escritor legacy contabilizó una compra fantasma (sin fill real).
      await db.execute(sql`INSERT INTO institutional_dca_orders (cycle_id,pair,mode,order_type,buy_index,side,price,quantity,gross_value_usd,fees_usd,net_value_usd,trigger_reason,execution_status)
        VALUES (${cycleId},${PAIR},'live','safety_buy',2,'buy','90','0.5','45','0','45','safety_buy','filled')`);
      await db.execute(sql`UPDATE institutional_dca_cycles SET total_quantity='1.2', capital_used_usd='115.07', total_cost_basis_usd='145.10', buy_count=2 WHERE id=${cycleId}`);

      // 4. Reconciliación de arranque: anula la fantasma y reconstruye.
      const voided = await voidPhantomBuyAndRecalculateCycle({ cycleId, pair: PAIR, targetPrice: 90, targetQuantity: 0.5, targetUsd: 45, reason: "test_phantom" });
      expect(voided.voided).toBe(true);
      expectState(await state(db, cycleId), { ...AFTER_SELL_1, orders: 4 });

      // Un escritor legacy duplicó la venta parcial dos veces.
      const realSell = (await db.execute(sql`SELECT id FROM institutional_dca_orders WHERE cycle_id=${cycleId} AND side='sell'`)).rows[0];
      const dupIds: number[] = [];
      for (let i = 0; i < 2; i++) {
        const r = await db.execute(sql`INSERT INTO institutional_dca_orders (cycle_id,pair,mode,order_type,side,price,quantity,gross_value_usd,fees_usd,net_value_usd,trigger_reason,execution_status)
          VALUES (${cycleId},${PAIR},'live','final_sell','sell','110','0.3','33','0.03','32.97','trailing_final','filled') RETURNING id`);
        dupIds.push(Number(r.rows[0].id));
      }
      const candidate = { cycleId, pair: PAIR, totalBoughtQty: 1, totalSoldQtyRaw: 0.9, totalSoldQtyAfterCleanup: 0.3, dustTolerance: 0.005,
        keepOrderId: Number(realSell.id), duplicateOrderIds: dupIds, applyBlocked: false, applyBlockedReason: null };

      // 5. Cleanup: elimina duplicados y reconstruye; una venta jamás suma inventario.
      await applyCleanup(candidate);
      expectState(await state(db, cycleId), { ...AFTER_SELL_1, orders: 4 });

      // 6. Repetición del arranque: idempotente.
      const again = await voidPhantomBuyAndRecalculateCycle({ cycleId, pair: PAIR, targetPrice: 90, targetQuantity: 0.5, targetUsd: 45, reason: "test_phantom" });
      expect(again.reason).toBe("ALREADY_VOIDED_IDEMPOTENT");
      expectState(await state(db, cycleId), { ...AFTER_SELL_1, orders: 4 });

      // 7. Repetición del cleanup: los duplicados ya no existen -> rollback completo, estado intacto.
      await expect(applyCleanup(candidate)).rejects.toThrow(/Backup count mismatch/);
      expectState(await state(db, cycleId), { ...AFTER_SELL_1, orders: 4 });

      // 8. Venta terminal 0.7 @120 (fee 0.08): cierre total sin remanente.
      const s2 = sellEvent(cycleId, "IDCA_sell_2", "ex-sell-2", 0.7, 84, 0.08, "sf2");
      const closed = await applyReconciledOutcomeAtomic(s2, db);
      expect(closed.sellSettlement).toEqual({ kind: "applied", closed: true, residualQty: 0 });
      const FINAL = { status: "closed", qty: 0, capital: 0, costBasis: 100.10, realizedPnl: 16.79, realizedCost: 100.10, orders: 5, buyFees: 0.10, sellFees: 0.11 };
      expectState(await state(db, cycleId), FINAL);

      // 9. Replay de todos los eventos: nada se contabiliza dos veces.
      for (const ev of [b1, b2, s1, s2]) {
        if (ev.effect.side === "buy") {
          // El ciclo está cerrado: una compra repetida no puede reabrirlo ni aplicarse.
          const r = await applyReconciledOutcomeAtomic(ev, db).catch((e: Error) => ({ applied: false, error: e.message }));
          expect((r as any).applied).toBe(false);
        } else {
          expect((await applyReconciledOutcomeAtomic(ev, db)).applied).toBe(false);
        }
      }
      expectState(await state(db, cycleId), FINAL);
    } finally { await pg.close(); }
  });
});
