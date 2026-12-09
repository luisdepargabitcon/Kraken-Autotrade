/**
 * TANGO — verificación posterior de compras manuales pendientes, compatible
 * con la evidencia REAL de Revolut X. Reglas inviolables:
 *  - Un registro sin externalOrderId NO es verificable: permanece pendiente
 *    salvo acción humana; ninguna coincidencia de importes lo promueve.
 *  - La verificación exige evidencia venue auténtica vinculada por el PROPIO
 *    externalOrderId: la orden debe ser TERMINAL en el venue y cada fill debe
 *    pertenecer a esa orden (order_id exacto), al par registrado (symbol
 *    normalizado BTC-USD/BTC/USD) y al lado buy, con fill_id auténtico y fee
 *    con evidencia venue_amount.
 *  - La agregación contable se delega a IdcaP0VerifiedEvidence — UNA sola
 *    implementación de la verdad contable, compartida con el reconciliador.
 *  - Jamás se promueve por coincidencia de importe con fills de otra orden.
 *  - La promoción delega en el writer atómico del repositorio, que reclama los
 *    fill ids en el ámbito compartido: duplicación imposible, replay no-op.
 */
import { sql } from "drizzle-orm";
import { db } from "../../db";
import { promoteVerifiedManualBuy } from "./IdcaRepository";
import { summarizeVerifiedBuyFills } from "./IdcaP0VerifiedEvidence";

export interface ManualVerificationVenuePort {
  getFills: (params: { orderId: string; symbol?: string; limit?: number; strict?: boolean }) => Promise<any[]>;
  getOrder?: (id: string) => Promise<any>;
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

/** Estados de orden terminal en el venue: solo una orden cerrada es evidencia
 * completa. Una orden aún viva puede recibir más fills — verificarla ahora
 * contabilizaría una evidencia incompleta. */
const TERMINAL_ORDER_STATUSES = new Set(["FILLED", "CANCELED", "CANCELLED", "EXPIRED", "REJECTED"]);

function normalizeSymbol(s: unknown): string {
  return String(s ?? "").toUpperCase().replace("-", "/");
}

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
      // ── Terminalidad: la orden venue debe estar cerrada. Una orden viva aún
      // puede ejecutarse más — la evidencia sería incompleta por construcción.
      if (venue.getOrder) {
        let order: any = null;
        try { order = await venue.getOrder(externalOrderId); } catch { order = null; }
        if (!order) {
          summary.stillPending.push(orderId);
          continue;
        }
        const status = String(order.status ?? "").toUpperCase();
        if (!TERMINAL_ORDER_STATUSES.has(status)) {
          summary.stillPending.push(orderId);
          continue;
        }
      }
      let fills: any[];
      try {
        fills = await venue.getFills({ orderId: externalOrderId, symbol: row.pair, limit: 100, strict: true });
      } catch {
        fills = [];
      }
      const pairNorm = normalizeSymbol(row.pair);
      // ── Compatibilidad real Revolut X: fill_id (no id), order_id exacto,
      // símbolo del par y lado buy exigidos en CADA fill. Las fills que no
      // vinculan con esta orden/par/lado jamás se agregan.
      const linked = (fills ?? []).filter((f) => {
        const fid = String(f?.fill_id ?? "").trim();
        if (!fid || fid.startsWith("manualreg:")) return false;
        if (String(f?.order_id ?? "") !== externalOrderId) return false;
        if (normalizeSymbol(f?.symbol) !== pairNorm) return false;
        if (String(f?.side ?? "").toLowerCase() !== "buy") return false;
        return true;
      });
      if (linked.length === 0) {
        summary.stillPending.push(orderId);
        continue;
      }
      // ── Normalización a la forma de evidencia pura compartida. Una sola fill
      // sin evidencia de fee invalida el conjunto completo.
      const entries = linked.map((f) => ({
        id: String(f.fill_id).trim(),
        qty: num(f.quantity),
        price: num(f.price),
        fee: Number.isFinite(num(f.fee)) ? num(f.fee) : NaN,
        feeAsset: typeof f.fee_asset === "string" ? f.fee_asset.toUpperCase() : undefined,
        feeEvidence: f.fee_evidence ?? "missing",
      }));
      let delta;
      try {
        delta = summarizeVerifiedBuyFills(pairNorm, entries, entries.map((e) => e.id));
      } catch {
        // Evidencia incompleta/incoherente según el contrato puro — pendiente.
        summary.stillPending.push(orderId);
        continue;
      }
      // ── Coherencia con lo registrado: la cantidad bruta venue debe reproducir
      // la cantidad declarada dentro de tolerancia estricta. La vinculación es
      // el order id — una coincidencia de importe sin ella nunca es suficiente.
      const declaredQty = num(row.quantity);
      const qtyDrift = declaredQty > 0 ? Math.abs(delta.grossQty - declaredQty) / declaredQty : 1;
      if (qtyDrift > QTY_TOLERANCE_REL) {
        summary.stillPending.push(orderId);
        continue;
      }
      const result = await promoteVerifiedManualBuy(Number(row.cycle_id), orderId, {
        fillIds: delta.fillIds,
        grossQty: delta.grossQty,
        netQty: delta.netQty,
        grossUsd: delta.grossUsd,
        costUsd: delta.costUsd,
        feesUsd: delta.feesUsd,
        avgPrice: delta.avgPrice,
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
