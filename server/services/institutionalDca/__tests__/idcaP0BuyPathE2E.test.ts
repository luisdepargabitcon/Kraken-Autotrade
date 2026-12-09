// TANGO E2E única exigida (contraauditoría 7531516197):
// submitAndReconcile → motor → escritor repo → reconciliación posterior,
// venue SIMULADO + PostgreSQL desechable (PGlite). Cubre: fills parciales,
// reinicio sin reenvío de orden, evidencia incompleta, fees quote+base,
// exactamente una aplicación contable con ids reales y sin orden duplicada.
import fs from "fs";
import path from "path";
import { describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";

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
vi.mock("../IdcaEngine", () => ({}));

import { DrizzleIdcaIntentStore, submitAndReconcile, reconcileIntent } from "../IdcaLiveOrderReconciler";
import { applyBuyFillAccounting } from "../IdcaRepository";

function mig(name: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), "db/migrations", name), "utf8").split(String.fromCharCode(13)).join("");
}
function strip(t: string, patterns: RegExp[]): string {
  let out = t; for (const re of patterns) out = out.replace(re, ""); return out;
}
async function makeDb() {
  const pg = new PGlite();
  await pg.exec(strip(mig("007_order_intents.sql"), [/ALTER TABLE trades[\s\S]*?;/g, /CREATE INDEX IF NOT EXISTS idx_trades[\s\S]*?;/g, /COMMENT ON COLUMN trades[\s\S]*?;/g, /COMMENT ON TABLE trades[\s\S]*?;/g]));
  await pg.exec(strip(mig("087_spot_order_intents_provenance.sql"), [/ALTER TABLE bot_config[\s\S]*?;/g, /COMMENT ON[\s\S]*?;/g]));
  const m019 = mig("019_institutional_dca.sql");
  const extractTable = (name: string): string => {
    const lines = m019.split(String.fromCharCode(10));
    const out: string[] = []; let inside = false;
    for (const line of lines) {
      if (!inside && line.startsWith(`CREATE TABLE IF NOT EXISTS ${name} `)) inside = true;
      if (inside) { out.push(line); if (line.trim() === ");") break; }
    }
    return out.join(String.fromCharCode(10));
  };
  await pg.exec(extractTable("institutional_dca_cycles"));
  await pg.exec(extractTable("institutional_dca_orders"));
  await pg.exec(extractTable("institutional_dca_events"));
  await pg.exec(mig("020_idca_human_messages.sql"));
  await pg.exec(strip(mig("033_idca_exit_instructions.sql"), [/COMMENT ON[\s\S]*?;/g]));
  await pg.exec(strip(mig("038_idca_execution_traceability.sql"), [/UPDATE institutional_dca_orders[\s\S]*?;/g, /CREATE INDEX[\s\S]*?;/g, /COMMENT ON[\s\S]*?;/g]));
  await pg.exec(strip(mig("042_idca_order_fee_tracking.sql"), [/COMMENT ON[\s\S]*?;/g]));
  await pg.exec("ALTER TABLE institutional_dca_orders ADD COLUMN IF NOT EXISTS entry_source text;");
  await pg.exec("ALTER TABLE institutional_dca_orders ADD COLUMN IF NOT EXISTS fill_ids_json text;");
  await pg.exec("ALTER TABLE institutional_dca_orders ADD COLUMN IF NOT EXISTS accounting_writer text;");
  for (const m of ["099_idca_accounting_adjustments.sql", "100_idca_writer_provenance.sql", "101_idca_adjustment_superseded.sql", "102_idca_order_money_scale.sql"]) {
    await pg.exec(fs.readFileSync(path.resolve(process.cwd(), "db/candidate-migrations", m), "utf8").split(String.fromCharCode(13)).join(""));
  }
  const { getTableColumns, getTableName } = await import("drizzle-orm");
  const schema = await import("@shared/schema");
  for (const table of [schema.institutionalDcaCycles, schema.institutionalDcaOrders, schema.institutionalDcaEvents]) {
    for (const c of Object.values(getTableColumns(table)) as any[]) {
      await pg.exec(`ALTER TABLE ${getTableName(table)} ADD COLUMN IF NOT EXISTS "${c.name}" ${c.getSQLType()}`);
    }
  }
  return { pg, db: drizzle(pg) };
}

describe("TANGO E2E: recorrido completo de compra submitAndReconcile→motor→repo→reconciliación posterior", () => {
  it("parcial→reinicio→parcial→terminal con fees quote+base: exactamente una aplicación, ids reales, sin reenvío", async () => {
    const { pg, db } = await makeDb();
    testDatabase.current = db;
    try {
      // Ciclo provisional durable ANTES del venue (WP10e), como hace el motor.
      const cycId = Number((await db.execute(sql`INSERT INTO institutional_dca_cycles
        (pair, mode, status, total_quantity, capital_used_usd, total_cost_basis_usd, avg_entry_price, buy_count)
        VALUES ('BTC/USD','live','provisional','0','0','0','100',0) RETURNING id`)).rows[0].id);
      const store = new DrizzleIdcaIntentStore();
      const fills: any[] = [];
      let orderStatus = "PARTIALLY_FILLED";
      const venue = {
        placeOrder: vi.fn(async () => ({ success: true, orderId: "venue-e2e-1", submissionState: "ACCEPTED" })),
        getOrder: vi.fn(async () => ({ id: "venue-e2e-1", status: orderStatus })),
        getFills: vi.fn(async () => fills),
      };
      // Fill parcial 1: 0.4 @100 — fee quote 0.06 USD en una parte, base 0.0004 BTC en otra.
      fills.push(
        { id: "e2e-f1", order_id: "venue-e2e-1", symbol: "BTC/USD", quantity: 0.25, price: 100, fee: 0.06, fee_asset: "USD", fee_evidence: "venue_amount" },
        { id: "e2e-f1b", order_id: "venue-e2e-1", symbol: "BTC/USD", quantity: 0.15, price: 100, fee: 0.0004, fee_asset: "BTC", fee_evidence: "venue_amount" },
      );
      const params = {
        cycleId: cycId, pair: "BTC/USD", side: "buy" as const, requestedQty: 1, reason: "e2e", intentKey: "e2e-main",
        venue, store: store as any, reservedQuoteUsd: 100, availableQuoteCapUsd: 1000, price: "100",
      };
      const out1 = await submitAndReconcile(params as any);
      expect(out1.state).toBe("partial");
      const clientOrderId = (out1.intent as any).clientOrderId;
      // Envío inicial BUY: deferBuyAccounting — la vía atómica NO aplica; el
      // outcome expone los fills observados pendientes para el escritor del motor.
      expect(out1.newlyAppliedFillIds).toEqual([]);
      expect((out1 as any).observedUnaccountedFillIds?.sort()).toEqual(["e2e-f1", "e2e-f1b"]);
      let cyc = (await db.execute(sql`SELECT * FROM institutional_dca_cycles WHERE id=${cycId}`)).rows[0];
      expect(Number(cyc.total_quantity)).toBe(0);
      expect(venue.placeOrder).toHaveBeenCalledTimes(1);

      // EL MOTOR escribe la contabilidad de ESTA ejecución con los ids venue
      // auténticos observados — promoción provisional→active en la misma tx.
      const qtyDelta = 0.4 - 0.0004; // neto post fee base
      const costDelta = 40 + 0.06;   // gross + fee quote
      const write1 = await applyBuyFillAccounting(cycId, { status: "active" } as any,
        { qtyDelta, costUsdDelta: costDelta, buyCountDelta: 1 },
        { accountingWriter: "IdcaEngine.checkEntry", mode: "live", evidence: "venue-e2e-1",
          fillIds: (out1 as any).observedUnaccountedFillIds, dbInstance: db,
          orderData: { cycleId: cycId, pair: "BTC/USD", mode: "live", orderType: "base_buy", side: "buy", price: "100",
            quantity: "0.4", grossValueUsd: "40", feesUsd: "0.10", netValueUsd: "40.06",
            triggerReason: "e2e", executionStatus: "filled", exchangeOrderId: "venue-e2e-1",
            executedQuantity: "0.4", grossBaseQty: "0.4", netBaseQty: "0.3996", avgFillPrice: "100" } as any });
      expect(write1.replayed).toBe(false);
      cyc = (await db.execute(sql`SELECT * FROM institutional_dca_cycles WHERE id=${cycId}`)).rows[0];
      const qty1 = Number(cyc.total_quantity);
      expect(qty1).toBeCloseTo(0.3996, 6);
      expect(Number(cyc.capital_used_usd)).toBeCloseTo(40.06, 2);
      expect(String(cyc.status)).toBe("active");
      const orders1 = (await db.execute(sql`SELECT * FROM institutional_dca_orders WHERE cycle_id=${cycId}`)).rows;
      expect(orders1).toHaveLength(1);
      expect(JSON.parse(String(orders1[0].fill_ids_json)).sort()).toEqual(["e2e-f1", "e2e-f1b"]);

      // REINICIO: relanzar submitAndReconcile con la misma intentKey — la
      // intención durable existe: NUNCA reenvía la orden. La reconciliación
      // posterior adopta la fila del motor (evidencia exacta) sin recontabilizar.
      const out1b = await submitAndReconcile(params as any);
      expect(venue.placeOrder).toHaveBeenCalledTimes(1); // sin reenvío
      const cycAfterRestart = (await db.execute(sql`SELECT * FROM institutional_dca_cycles WHERE id=${cycId}`)).rows[0];
      expect(Number(cycAfterRestart.total_quantity)).toBeCloseTo(qty1, 8); // sin duplicar
      expect(Number(cycAfterRestart.capital_used_usd)).toBeCloseTo(40.06, 2);
      expect((await db.execute(sql`SELECT count(*)::int AS n FROM institutional_dca_orders WHERE cycle_id=${cycId}`)).rows[0].n).toBe(1);

      // Segundo fill parcial llega después — delta exacto, una sola aplicación.
      fills.push({ id: "e2e-f2", order_id: "venue-e2e-1", symbol: "BTC/USD", quantity: 0.3, price: 100, fee: 0.08, fee_asset: "USD", fee_evidence: "venue_amount" });
      const out2 = await reconcileIntent((await store.get(clientOrderId))!, venue as any, store as any);
      expect(out2.state).toBe("partial");
      expect(out2.newlyAppliedFillIds).toEqual(["e2e-f2"]);
      const orders2 = (await db.execute(sql`SELECT * FROM institutional_dca_orders WHERE cycle_id=${cycId} ORDER BY id`)).rows;
      const atomicRows = orders2.filter((o: any) => o.fill_ids_json != null);
      expect(JSON.parse(String(atomicRows[atomicRows.length - 1].fill_ids_json))).toEqual(["e2e-f2"]);
      const cyc2 = (await db.execute(sql`SELECT * FROM institutional_dca_cycles WHERE id=${cycId}`)).rows[0];
      expect(Number(cyc2.total_quantity)).toBeCloseTo(0.7 - 0.0004, 6);

      // Terminal: fill final completa la orden.
      fills.push({ id: "e2e-f3", order_id: "venue-e2e-1", symbol: "BTC/USD", quantity: 0.3, price: 100, fee: 0.07, fee_asset: "USD", fee_evidence: "venue_amount" });
      orderStatus = "FILLED";
      const out3 = await reconcileIntent((await store.get(clientOrderId))!, venue as any, store as any);
      expect(out3.state).toBe("filled");
      expect(out3.newlyAppliedFillIds).toEqual(["e2e-f3"]);
      const cyc3 = (await db.execute(sql`SELECT * FROM institutional_dca_cycles WHERE id=${cycId}`)).rows[0];
      expect(Number(cyc3.total_quantity)).toBeCloseTo(1 - 0.0004, 6);
      // Capital exacto: gross 100 + fees quote (0.06+0.08+0.07=0.21).
      expect(Number(cyc3.capital_used_usd)).toBeCloseTo(100 + 0.21, 2);

      // Replay terminal posterior: no-op exacto.
      const out4 = await reconcileIntent((await store.get(clientOrderId))!, venue as any, store as any);
      expect(out4.newlyAppliedFillIds).toEqual([]);
      expect(venue.placeOrder).toHaveBeenCalledTimes(1);
    } finally { await pg.close(); testDatabase.current = null; }
  }, 60000);

  it("evidencia incompleta: fills sin evidencia venue verificable → nada se contabiliza aunque delta positivo", async () => {
    const { pg, db } = await makeDb();
    testDatabase.current = db;
    try {
      const cycId = Number((await db.execute(sql`INSERT INTO institutional_dca_cycles
        (pair, mode, status, total_quantity, capital_used_usd, total_cost_basis_usd, avg_entry_price, buy_count)
        VALUES ('ETH/USD','live','provisional','0','0','0','100',0) RETURNING id`)).rows[0].id);
      const store = new DrizzleIdcaIntentStore();
      const venue = {
        placeOrder: vi.fn(async () => ({ success: true, orderId: "venue-e2e-2", submissionState: "ACCEPTED" })),
        getOrder: vi.fn(async () => ({ id: "venue-e2e-2", status: "PARTIALLY_FILLED" })),
        // Evidencia incompleta: sin fee_evidence verificable.
        getFills: vi.fn(async () => [
          { id: "e2e-u1", order_id: "venue-e2e-2", symbol: "ETH/USD", quantity: 0.5, price: 100, fee: 0.05, fee_asset: "USD", fee_evidence: "estimated" },
        ]),
      };
      const out = await submitAndReconcile({
        cycleId: cycId, pair: "ETH/USD", side: "buy", requestedQty: 1, reason: "e2e", intentKey: "e2e-uncertain",
        venue, store: store as any, reservedQuoteUsd: 100, availableQuoteCapUsd: 1000, price: "100",
      } as any);
      expect(out.state).not.toBe("filled");
      const cyc = (await db.execute(sql`SELECT * FROM institutional_dca_cycles WHERE id=${cycId}`)).rows[0];
      expect(Number(cyc.total_quantity)).toBe(0); // nada contabilizado con evidencia no verificable
      expect(Number(cyc.capital_used_usd)).toBe(0);
    } finally { await pg.close(); testDatabase.current = null; }
  }, 60000);
});
