/**
 * TANGO certificación final — verificación posterior de compras manuales
 * pendientes. Reglas inviolables:
 *  - Un registro sin externalOrderId NO es verificable: permanece pendiente
 *    para siempre salvo acción humana; ninguna coincidencia de importes lo promueve.
 *  - La verificación exige evidencia venue auténtica vinculada por el PROPIO
 *    externalOrderId: fills reales de esa orden con ids auténticos, fee con
 *    evidencia venue y cantidades coherentes con lo registrado.
 *  - Jamás se promueve por coincidencia de importe con fills de otra orden.
 *  - La promoción delega en el writer atómico del repositorio, que reclama los
 *    fill ids en el ámbito compartido: duplicación imposible, replay no-op.
 */
import { sql } from "drizzle-orm";
import { db } from "../../db";
import { promoteVerifiedManualBuy } from "./IdcaRepository";

export interface ManualVerificationVenuePort {
  getFills: (params: { orderId: string; symbol?: string; limit?: number; strict?: boolean }) => Promise<any[]>;
}

export interface ManualVerificationSummary {
  scanned: number;
  promoted: number[];
  stillPending: number[];
  unverifiable: number[];
  errors: Array<{ orderId: number; error: string }>;
}

function num(x: unknown): number {
  const n = Number(x);
  return Number.isFinite(n) ? n : 0;
}

/** Tolerancia relativa entre lo registrado por el usuario y la evidencia venue.
 * La evidencia venue es la verdad contable; si difiere más de esto, el registro
 * es incorrecto y permanece pendiente — jamás se corrige solo. */
const QTY_TOLERANCE_REL = 0.001; // 0.1%

export async function verifyPendingManualBuys(
  venue: ManualVerificationVenuePort,
  opts: { cycleId?: number; dbInstance?: any } = {},
): Promise<ManualVerificationSummary> {
  const dbi = opts.dbInstance ?? db;
  const summary: ManualVerificationSummary = { scanned: 0, promoted: [], stillPending: [], unverifiable: [], errors: [] };
  const rows = (await dbi.execute(sql`SELECT id, cycle_id, pair, quantity, price, exchange_order_id, raw_exchange_response_json
    FROM institutional_dca_orders
    WHERE execution_status='execution_unknown_pending_reconciliation'
      AND order_type='manual_buy'
      AND side='buy'
      ${opts.cycleId != null ? sql`AND cycle_id=${opts.cycleId}` : sql``}`)).rows ?? [];
  for (const row of rows as any[]) {
    summary.scanned++;
    const orderId = Number(row.id);
    try {
      const externalOrderId = row.exchange_order_id != null ? String(row.exchange_order_id).trim() : "";
      if (!externalOrderId) {
        // Sin identidad de orden venue no existe nada que verificar — pendiente perpetuo.
        summary.unverifiable.push(orderId);
        continue;
      }
      let fills: any[];
      try {
        fills = await venue.getFills({ orderId: externalOrderId, symbol: row.pair, limit: 100, strict: true });
      } catch {
        fills = [];
      }
      // Evidencia ausente o no verificable — pendiente, jamás promovido por importe.
      const authentic = (fills ?? []).filter((f) => {
        const id = String(f?.id ?? "").trim();
        return id && !id.startsWith("manualreg:") && id === String(f.id).trim();
      });
      if (authentic.length === 0) {
        summary.stillPending.push(orderId);
        continue;
      }
      // Toda fill debe traer evidencia de fee del venue; una sola incierta invalida el conjunto.
      const feeOk = authentic.every((f) => f.fee_evidence === "venue_amount" && Number.isFinite(num(f.fee)));
      if (!feeOk) {
        summary.stillPending.push(orderId);
        continue;
      }
      const grossQty = authentic.reduce((acc, f) => acc + num(f.quantity), 0);
      if (!(grossQty > 0)) {
        summary.stillPending.push(orderId);
        continue;
      }
      // Coherencia con lo registrado: la cantidad venue debe reproducir la cantidad
      // declarada dentro de tolerancia estricta. Una coincidencia de importe SIN
      // esta vinculación nunca es suficiente — la vinculación es el order id.
      const declaredQty = num(row.quantity);
      const qtyDrift = declaredQty > 0 ? Math.abs(grossQty - declaredQty) / declaredQty : 1;
      if (qtyDrift > QTY_TOLERANCE_REL) {
        summary.stillPending.push(orderId);
        continue;
      }
      // Agregado exacto de la evidencia venue (la verdad contable es el venue).
      let costUsd = 0;
      let baseFeeQty = 0;
      let quoteFees = 0;
      let grossQuote = 0;
      for (const f of authentic) {
        const q = num(f.quantity);
        const p = num(f.price);
        grossQuote += q * p;
        if (String(f.fee_asset ?? "").toUpperCase() === String(row.pair).split("/")[0].toUpperCase()) {
          baseFeeQty += num(f.fee);
        } else {
          quoteFees += num(f.fee);
        }
      }
      costUsd = grossQuote + quoteFees;
      const netQty = grossQty - baseFeeQty;
      const avgPrice = grossQty > 0 ? grossQuote / grossQty : 0;
      const fillIds = authentic.map((f) => String(f.id));
      const result = await promoteVerifiedManualBuy(Number(row.cycle_id), orderId, {
        fillIds,
        grossQty,
        netQty,
        costUsd,
        feesUsd: quoteFees,
        avgPrice,
        exchangeOrderId: externalOrderId,
      }, { dbInstance: dbi });
      if (result.promoted) summary.promoted.push(orderId);
      else summary.stillPending.push(orderId);
    } catch (e: any) {
      summary.errors.push({ orderId, error: String(e?.message ?? e) });
    }
  }
  return summary;
}
