// IDCA canonical accounting rebuild.
//
// ONE mechanism to reconstruct a cycle's accounting from its durable order
// rows (+ confirmed ledger adjustments). Used by startup reconciliation,
// historical cleanup, the late fee/rebate ledger and the linked phantom
// recovery, so no path re-derives positions with its own ad-hoc sums.
//
// Row semantics (same as IdcaLiveAtomicApply):
//  - `quantity` is the DELTA applied by that row; `executed_quantity` is the
//    CUMULATIVE fill of the exchange order and is never summed.
//  - buy position = net_base_qty when present (base-asset fee already removed);
//    buy cost = net_value_usd (gross + quote-denominated fee).
//  - a sell consumes cost proportionally and can never add inventory.
//  - unknown evidence is reported, never replaced by zero.
import { sql } from "drizzle-orm";

export const CANONICAL_EXCLUDED_STATUSES = new Set([
  "phantom_voided", "voided", "rejected", "canceled", "cancelled", "failed", "expired",
  "no_fill", "no_fill_confirmed", "execution_unknown_pending_reconciliation",
]);
const QTY_EPS = 1e-8;

/** Reads a column from a Drizzle (camelCase) or raw SQL (snake_case) row. */
export function col(row: any, camel: string): any {
  if (row == null) return undefined;
  if (row[camel] !== undefined) return row[camel];
  return row[camel.replace(/[A-Z]/g, m => `_${m.toLowerCase()}`)];
}
function numOrNull(v: unknown): number | null {
  if (v === null || v === undefined || (typeof v === "string" && !v.trim())) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export interface CanonicalAdjustment {
  id: number | string;
  orderId: number | null;
  side: string;
  evidenceStatus: string; // confirmed | pending_conversion | pending_review
  quoteAmountUsd: number | null; // signed: fee > 0, rebate < 0
  baseQtyDelta: number | null;   // signed delta of held base (base fee < 0)
}

export interface CanonicalAccounting {
  totalQuantity: number;
  capitalUsedUsd: number;
  totalCostBasisUsd: number;
  avgEntryPrice: number;
  buyCount: number;
  realizedCostBasisUsd: number;
  realizedPnlUsd: number;
  sellCount: number;
  closedByReplay: boolean;
  buyFeesUsd: number;
  sellFeesUsd: number;
  includedOrderIds: number[];
  excludedOrderIds: number[];
  /** Structural contradictions: the rebuild must NOT be written. */
  blockingIssues: string[];
  /** Evidence gaps: aggregates are provisional, never "confirmed". */
  uncertaintyReasons: string[];
}

export function rebuildCycleAccountingFromOrders(orders: any[], adjustments: CanonicalAdjustment[] = []): CanonicalAccounting {
  const r: CanonicalAccounting = {
    totalQuantity: 0, capitalUsedUsd: 0, totalCostBasisUsd: 0, avgEntryPrice: 0, buyCount: 0,
    realizedCostBasisUsd: 0, realizedPnlUsd: 0, sellCount: 0, closedByReplay: false,
    buyFeesUsd: 0, sellFeesUsd: 0, includedOrderIds: [], excludedOrderIds: [], blockingIssues: [], uncertaintyReasons: [],
  };
  const time = (o: any) => { const t = new Date(col(o, "executedAt") ?? 0).getTime(); return Number.isFinite(t) ? t : 0; };
  const sorted = [...(orders ?? [])].sort((a, b) => time(a) - time(b) || Number(col(a, "id") ?? 0) - Number(col(b, "id") ?? 0));

  const adjByOrder = new Map<number, CanonicalAdjustment[]>();
  for (const a of adjustments) {
    if (a.evidenceStatus !== "confirmed") { r.uncertaintyReasons.push(`adjustment_${a.evidenceStatus}:${a.id}`); continue; }
    if (a.orderId == null) { r.blockingIssues.push(`adjustment_without_order:${a.id}`); continue; }
    adjByOrder.set(a.orderId, [...(adjByOrder.get(a.orderId) ?? []), a]);
  }

  const buyGroups = new Set<string>();
  const cumulative = new Map<string, { sum: number; max: number }>();
  for (const o of sorted) {
    const id = Number(col(o, "id"));
    const side = String(col(o, "side") ?? "").toLowerCase();
    const status = String(col(o, "executionStatus") ?? "").trim().toLowerCase();
    if (CANONICAL_EXCLUDED_STATUSES.has(status)) {
      r.excludedOrderIds.push(id);
      if (status === "execution_unknown_pending_reconciliation") r.uncertaintyReasons.push(`execution_unknown:${id}`);
      if (adjByOrder.has(id)) r.blockingIssues.push(`adjustment_on_excluded_order:${id}`);
      continue;
    }
    const quantity = numOrNull(col(o, "quantity"));
    const netValue = numOrNull(col(o, "netValueUsd"));
    const fees = numOrNull(col(o, "feesUsd"));
    const feeSource = String(col(o, "feeSource") ?? "");
    const verify = String(col(o, "needsVerificationReason") ?? "");
    if (feeSource === "legacy_unknown" || verify.startsWith("fee_unknown")) r.uncertaintyReasons.push(`fee_unknown:${id}`);
    else if (feeSource === "inferred_from_default_pct") r.uncertaintyReasons.push(`fee_estimated:${id}`);
    const adj = adjByOrder.get(id) ?? [];
    const adjUsd = adj.reduce((s, a) => s + (a.quoteAmountUsd ?? 0), 0);
    const adjBase = adj.reduce((s, a) => s + (a.baseQtyDelta ?? 0), 0);

    if (side === "buy") {
      const grossBase = numOrNull(col(o, "grossBaseQty"));
      const netBase = numOrNull(col(o, "netBaseQty"));
      const atomicRow = grossBase !== null && netBase !== null;
      const executedQty = numOrNull(col(o, "executedQuantity"));
      const executedUsd = numOrNull(col(o, "executedUsd"));
      let position: number | null; let cost: number | null;
      if (atomicRow) {
        position = netBase; cost = netValue;
        const key = String(col(o, "exchangeOrderId") ?? "");
        if (key && executedQty !== null && quantity !== null) {
          const g = cumulative.get(key) ?? { sum: 0, max: 0 };
          cumulative.set(key, { sum: g.sum + quantity, max: Math.max(g.max, executedQty) });
        }
      } else {
        position = executedQty !== null && executedQty > 0 ? executedQty : quantity;
        cost = executedUsd !== null && executedUsd > 0 ? executedUsd : netValue;
      }
      if (position === null || cost === null || !(position > 0) || !(cost > 0)) { r.excludedOrderIds.push(id); r.uncertaintyReasons.push(`buy_without_positive_data:${id}`); continue; }
      position += adjBase; cost += adjUsd;
      if (position < -QTY_EPS || cost < 0) { r.blockingIssues.push(`adjustment_exceeds_order:${id}`); continue; }
      r.totalQuantity += position;
      r.capitalUsedUsd += cost;
      r.totalCostBasisUsd += cost;
      r.buyFeesUsd += (fees ?? 0) + adjUsd;
      r.closedByReplay = false;
      buyGroups.add(String(col(o, "exchangeOrderId") || `row:${id}`));
      r.includedOrderIds.push(id);
    } else if (side === "sell") {
      if (quantity === null || netValue === null || !(quantity > 0)) { r.blockingIssues.push(`sell_without_valid_data:${id}`); continue; }
      if (quantity > r.totalQuantity + QTY_EPS) { r.blockingIssues.push(`sell_exceeds_inventory:${id}`); continue; }
      const sold = Math.min(quantity, r.totalQuantity);
      const remaining = Math.max(0, r.totalQuantity - sold);
      const closed = remaining <= QTY_EPS;
      const ratio = closed ? 1 : sold / r.totalQuantity;
      const costSold = r.capitalUsedUsd * ratio;
      r.realizedCostBasisUsd += costSold;
      r.realizedPnlUsd += (netValue - adjUsd) - costSold;
      r.capitalUsedUsd = closed ? 0 : Math.max(0, r.capitalUsedUsd - costSold);
      r.totalQuantity = closed ? 0 : remaining;
      r.sellFeesUsd += (fees ?? 0) + adjUsd;
      r.sellCount++;
      r.closedByReplay = closed;
      r.includedOrderIds.push(id);
    } else {
      r.blockingIssues.push(`unknown_side:${id}`);
    }
  }
  for (const [key, g] of cumulative) {
    if (Math.abs(g.sum - g.max) > QTY_EPS * 10) r.blockingIssues.push(`cumulative_delta_mismatch:${key}:sum=${g.sum.toFixed(8)}:cumulative=${g.max.toFixed(8)}`);
  }
  r.buyCount = buyGroups.size;
  r.avgEntryPrice = r.totalQuantity > QTY_EPS ? r.capitalUsedUsd / r.totalQuantity : 0;
  return r;
}

export interface CanonicalRebuildResult {
  written: boolean;
  before: Record<string, string | number | null>;
  after: Record<string, string | number | null>;
  accounting: CanonicalAccounting;
}

export async function loadCanonicalAdjustments(trx: any, cycleId: number): Promise<CanonicalAdjustment[]> {
  const exists = await trx.execute(sql`SELECT to_regclass('institutional_dca_accounting_adjustments') AS t`);
  if (!exists.rows?.[0]?.t) return [];
  const res = await trx.execute(sql`SELECT * FROM institutional_dca_accounting_adjustments WHERE cycle_id=${cycleId} ORDER BY id`);
  return (res.rows ?? []).map((a: any) => ({
    id: a.id, orderId: a.order_id == null ? null : Number(a.order_id), side: String(a.side), evidenceStatus: String(a.evidence_status),
    quoteAmountUsd: numOrNull(a.quote_amount_usd), baseQtyDelta: numOrNull(a.base_qty_delta),
  }));
}

/**
 * Rebuilds and persists the cycle aggregates inside the caller's transaction.
 * Locks the cycle row (serializes with atomic fills, edits and other
 * reconcilers). Throws IDCA_CANONICAL_REBUILD_BLOCKED on structural
 * contradictions so the whole transaction rolls back untouched.
 */
export async function applyCanonicalRebuild(trx: any, cycleId: number, opts: { writer: string; extra?: Record<string, unknown> }): Promise<CanonicalRebuildResult> {
  const cycleRes = await trx.execute(sql`SELECT * FROM institutional_dca_cycles WHERE id=${cycleId} FOR UPDATE`);
  const cycle = cycleRes.rows?.[0];
  if (!cycle) throw new Error(`IDCA_CANONICAL_CYCLE_MISSING: ${cycleId}`);
  const ordersRes = await trx.execute(sql`SELECT * FROM institutional_dca_orders WHERE cycle_id=${cycleId} ORDER BY executed_at, id`);
  const foreign = (ordersRes.rows ?? []).filter((o: any) => String(o.pair) !== String(cycle.pair) || String(o.mode) !== String(cycle.mode));
  if (foreign.length) throw new Error(`IDCA_CANONICAL_REBUILD_BLOCKED: foreign_scope_orders=${foreign.map((o: any) => o.id).join(",")}`);
  const accounting = rebuildCycleAccountingFromOrders(ordersRes.rows ?? [], await loadCanonicalAdjustments(trx, cycleId));
  if (accounting.blockingIssues.length) throw new Error(`IDCA_CANONICAL_REBUILD_BLOCKED: ${accounting.blockingIssues.join("; ")}`);

  const before = {
    totalQuantity: cycle.total_quantity, capitalUsedUsd: cycle.capital_used_usd, totalCostBasisUsd: cycle.total_cost_basis_usd,
    avgEntryPrice: cycle.avg_entry_price, buyCount: cycle.buy_count, realizedCostBasisUsd: cycle.realized_cost_basis_usd,
    realizedPnlUsd: cycle.realized_pnl_usd, reconciliationStatus: cycle.reconciliation_status,
  };
  const uncertain = accounting.uncertaintyReasons.length > 0;
  const reconciliationStatus = uncertain ? "accounting_uncertain"
    : cycle.reconciliation_status === "accounting_uncertain" ? "reconciled" : cycle.reconciliation_status;
  const after = {
    totalQuantity: accounting.totalQuantity.toFixed(8), capitalUsedUsd: accounting.capitalUsedUsd.toFixed(2),
    totalCostBasisUsd: accounting.totalCostBasisUsd.toFixed(2), avgEntryPrice: accounting.avgEntryPrice.toFixed(8), buyCount: accounting.buyCount,
    realizedCostBasisUsd: accounting.sellCount > 0 ? accounting.realizedCostBasisUsd.toFixed(2) : cycle.realized_cost_basis_usd,
    realizedPnlUsd: accounting.sellCount > 0 ? accounting.realizedPnlUsd.toFixed(2) : cycle.realized_pnl_usd,
    reconciliationStatus,
  };
  const same = (a: unknown, b: unknown, eps: number) => Math.abs(Number(a ?? 0) - Number(b ?? 0)) <= eps;
  const unchanged = same(before.totalQuantity, after.totalQuantity, 1e-8) && same(before.capitalUsedUsd, after.capitalUsedUsd, 0.011)
    && same(before.totalCostBasisUsd, after.totalCostBasisUsd, 0.011) && same(before.buyCount, after.buyCount, 0)
    && same(before.realizedCostBasisUsd, after.realizedCostBasisUsd, 0.011) && same(before.realizedPnlUsd, after.realizedPnlUsd, 0.011)
    && (before.reconciliationStatus ?? null) === (after.reconciliationStatus ?? null);
  if (unchanged) return { written: false, before, after: before, accounting };

  await trx.execute(sql`UPDATE institutional_dca_cycles SET
    total_quantity=${after.totalQuantity}, capital_used_usd=${after.capitalUsedUsd}, total_cost_basis_usd=${after.totalCostBasisUsd},
    avg_entry_price=${after.avgEntryPrice}, buy_count=${after.buyCount},
    realized_cost_basis_usd=${after.realizedCostBasisUsd}, realized_pnl_usd=${after.realizedPnlUsd},
    reconciliation_status=${after.reconciliationStatus ?? null},
    reconciliation_blocked_reason=${uncertain ? accounting.uncertaintyReasons.join("; ").slice(0, 900) : null},
    updated_at=NOW() WHERE id=${cycleId}`);
  const payload = JSON.stringify({ writer: opts.writer, before, after, includedOrderIds: accounting.includedOrderIds,
    excludedOrderIds: accounting.excludedOrderIds, uncertaintyReasons: accounting.uncertaintyReasons,
    buyFeesUsd: accounting.buyFeesUsd, sellFeesUsd: accounting.sellFeesUsd, ...(opts.extra ?? {}) });
  await trx.execute(sql`INSERT INTO institutional_dca_events (cycle_id, pair, mode, event_type, severity, message, payload_json)
    VALUES (${cycleId}, ${cycle.pair}, ${cycle.mode}, 'canonical_accounting_rebuild', ${uncertain ? "warning" : "info"},
      ${`Contabilidad reconstruida por ${opts.writer}`}, ${payload}::jsonb)`);
  return { written: true, before, after, accounting };
}

export type AccountingCertainty = { status: "confirmed" | "uncertain"; reasons: string[] };

/** Single read contract for every consumer (engine, API, reports, FISCO/ORION feeds). */
export function resolveCycleAccountingCertainty(cycle: any, orders: any[], adjustments: CanonicalAdjustment[] = []): AccountingCertainty {
  const a = rebuildCycleAccountingFromOrders(orders, adjustments);
  const reasons = [...a.blockingIssues.map(i => `blocking:${i}`), ...a.uncertaintyReasons];
  const status = String(col(cycle, "status") ?? "");
  const recon = String(col(cycle, "reconciliationStatus") ?? "");
  if (status === "needs_reconciliation") reasons.push("cycle_needs_reconciliation");
  if (recon === "accounting_uncertain" && !reasons.length) reasons.push("cycle_marked_accounting_uncertain");
  return { status: reasons.length ? "uncertain" : "confirmed", reasons: [...new Set(reasons)] };
}
