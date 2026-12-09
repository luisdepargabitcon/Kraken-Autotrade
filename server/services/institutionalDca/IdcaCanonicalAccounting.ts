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

// Counter-audit: admission by closed allowlist, never by exclusion.
//  - COUNTED: the row is accountably valid evidence.
//  - COUNTED_UNCERTAIN: legacy/verification-pending rows count but mark uncertainty.
//  - EXCLUDED_DEFINITIVE: hard-terminal states, legitimately absent from accounting.
//  - EXCLUDED_PENDING: evidence may still arrive — exclusion is itself uncertain.
// Anything outside these lists is NOT counted and marks structural uncertainty.
export const CANONICAL_COUNTED_STATUSES = new Set(["filled", "partial", "partially_filled", "reconciled", "verified", "simulated"]);
export const CANONICAL_COUNTED_UNCERTAIN_STATUSES = new Set(["needs_verification", "legacy_unverified", "legacy_pre_hotfix"]);
export const CANONICAL_EXCLUDED_DEFINITIVE_STATUSES = new Set([
  "phantom_voided", "voided", "rejected", "canceled", "cancelled", "failed", "expired", "no_fill_confirmed",
]);
export const CANONICAL_EXCLUDED_PENDING_STATUSES = new Set([
  "execution_unknown_pending_reconciliation", "pending", "no_fill",
]);
// Backwards-compatible export (union of both exclusion kinds).
export const CANONICAL_EXCLUDED_STATUSES = new Set([...CANONICAL_EXCLUDED_DEFINITIVE_STATUSES, ...CANONICAL_EXCLUDED_PENDING_STATUSES]);

// Counter-audit: closed fee-evidence contract. Everything else — including an
// empty or missing feeSource — is uncertainty, never silent zero.
export const CANONICAL_CONFIRMED_FEE_SOURCES_LIVE = new Set(["exchange_api", "venue", "manual"]);
export const CANONICAL_CONFIRMED_FEE_SOURCES_SIM = new Set(["exchange_api", "venue", "manual", "estimated_preset", "inferred_from_default_pct"]);
export const CANONICAL_ZERO_CONFIRMED_SOURCES = new Set(["none", "zero_confirmed"]);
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
  /** Structural evidence gaps: reconstruction itself is impossible — the
   * previous valid accounting must be preserved, never overwritten. */
  structuralReasons: string[];
  /** Sells that did not close the position (for partialSellCount coherence). */
  partialSellCount: number;
}

export function rebuildCycleAccountingFromOrders(orders: any[], adjustments: CanonicalAdjustment[] = []): CanonicalAccounting {
  const r: CanonicalAccounting = {
    totalQuantity: 0, capitalUsedUsd: 0, totalCostBasisUsd: 0, avgEntryPrice: 0, buyCount: 0,
    realizedCostBasisUsd: 0, realizedPnlUsd: 0, sellCount: 0, closedByReplay: false,
    buyFeesUsd: 0, sellFeesUsd: 0, includedOrderIds: [], excludedOrderIds: [], blockingIssues: [], uncertaintyReasons: [],
    structuralReasons: [], partialSellCount: 0,
  };
  const time = (o: any) => { const t = new Date(col(o, "executedAt") ?? 0).getTime(); return Number.isFinite(t) ? t : 0; };
  const sorted = [...(orders ?? [])].sort((a, b) => time(a) - time(b) || Number(col(a, "id") ?? 0) - Number(col(b, "id") ?? 0));

  const adjByOrder = new Map<number, CanonicalAdjustment[]>();
  const cycleOrderIds = new Set((orders ?? []).map((o: any) => Number(col(o, "id"))));
  for (const a of adjustments) {
    // Superseded evidence was never applied and is a terminal audit record.
    if (a.evidenceStatus === "superseded") continue;
    if (a.evidenceStatus !== "confirmed") { r.uncertaintyReasons.push(`adjustment_${a.evidenceStatus}:${a.id}`); continue; }
    if (a.orderId == null) { r.blockingIssues.push(`adjustment_without_order:${a.id}`); continue; }
    // Counter-audit: an adjustment must correspond to a valid order OF THIS
    // cycle — an orphan can never be silently dropped from the rebuild.
    if (!cycleOrderIds.has(Number(a.orderId))) { r.blockingIssues.push(`adjustment_orphan:${a.id}:order=${a.orderId}`); continue; }
    adjByOrder.set(a.orderId, [...(adjByOrder.get(a.orderId) ?? []), a]);
  }

  const buyGroups = new Set<string>();
  const cumulative = new Map<string, { sum: number; max: number }>();
  const legacyCumulative = new Map<string, { qtyMax: number; costMax: number }>();
  for (const o of sorted) {
    const id = Number(col(o, "id"));
    const side = String(col(o, "side") ?? "").toLowerCase();
    const status = String(col(o, "executionStatus") ?? "").trim().toLowerCase();
    if (CANONICAL_EXCLUDED_DEFINITIVE_STATUSES.has(status)) {
      r.excludedOrderIds.push(id);
      if (adjByOrder.has(id)) r.blockingIssues.push(`adjustment_on_excluded_order:${id}`);
      continue;
    }
    if (CANONICAL_EXCLUDED_PENDING_STATUSES.has(status)) {
      r.excludedOrderIds.push(id);
      // Evidence may still arrive: excluding this row is itself structural
      // uncertainty — the position might be larger than the rebuild shows.
      r.structuralReasons.push(`execution_pending_evidence:${id}:${status}`);
      if (adjByOrder.has(id)) r.blockingIssues.push(`adjustment_on_excluded_order:${id}`);
      continue;
    }
    if (!CANONICAL_COUNTED_STATUSES.has(status) && !CANONICAL_COUNTED_UNCERTAIN_STATUSES.has(status)) {
      // Counter-audit: unknown/empty execution states are NOT admitted. They
      // are structural uncertainty — never silently counted, never silently
      // dropped either (the previous valid accounting must be preserved).
      r.excludedOrderIds.push(id);
      r.structuralReasons.push(`execution_status_unknown:${id}:${status || "empty"}`);
      if (adjByOrder.has(id)) r.blockingIssues.push(`adjustment_on_excluded_order:${id}`);
      continue;
    }
    if (CANONICAL_COUNTED_UNCERTAIN_STATUSES.has(status)) r.uncertaintyReasons.push(`execution_unverified:${id}:${status}`);
    const quantity = numOrNull(col(o, "quantity"));
    const netValue = numOrNull(col(o, "netValueUsd"));
    const fees = numOrNull(col(o, "feesUsd"));
    const feeSource = String(col(o, "feeSource") ?? "");
    const verify = String(col(o, "needsVerificationReason") ?? "");
    const rowMode = String(col(o, "mode") ?? "").toLowerCase();
    const confirmedFeeSources = rowMode === "simulation" ? CANONICAL_CONFIRMED_FEE_SOURCES_SIM : CANONICAL_CONFIRMED_FEE_SOURCES_LIVE;
    const zeroConfirmed = CANONICAL_ZERO_CONFIRMED_SOURCES.has(feeSource) && (fees === null || fees === 0);
    if (verify.startsWith("fee_unknown")) r.uncertaintyReasons.push(`fee_unknown:${id}`);
    else if (zeroConfirmed) { /* confirmed zero — no uncertainty */ }
    else if (!confirmedFeeSources.has(feeSource)) {
      // Empty, missing or unrecognized feeSource on a counted row: the fee
      // evidence is unknown — NEVER converted into a silent zero.
      r.uncertaintyReasons.push(`fee_evidence_unknown:${id}:${feeSource || "empty"}`);
    } else if (fees === null) {
      // A confirmed source without an amount cannot prove zero either.
      r.uncertaintyReasons.push(`fee_amount_missing:${id}`);
    }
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
        // Counter-audit: executedQuantity/executedUsd are CUMULATIVE per
        // exchange order — summing them per row re-adds the same fill.
        // Legacy rows without gross/net split contribute only the increment
        // over the running cumulative maximum already accounted for that
        // exchange order (one row per order: the increment is the whole fill;
        // repeated partial rows: only the marginal increment counts).
        const key = String(col(o, "exchangeOrderId") ?? "");
        if (key && executedQty !== null && executedQty > 0) {
          const g = legacyCumulative.get(key) ?? { qtyMax: 0, costMax: 0 };
          const qtyDelta = Math.max(0, executedQty - g.qtyMax);
          const costDelta = executedUsd !== null && executedUsd > 0 ? Math.max(0, executedUsd - g.costMax) : null;
          legacyCumulative.set(key, { qtyMax: Math.max(g.qtyMax, executedQty), costMax: Math.max(g.costMax, executedUsd ?? 0) });
          if (qtyDelta <= QTY_EPS) {
            // Entirely already-counted cumulative row: a no-op duplicate —
            // neither an independent fill nor evidence uncertainty. Excluded
            // explicitly so the rebuild never double-counts it.
            r.excludedOrderIds.push(id);
            continue;
          } else {
            position = qtyDelta;
            cost = costDelta !== null && costDelta > 0 ? costDelta : netValue;
          }
        } else {
          position = quantity;
          cost = executedUsd !== null && executedUsd > 0 ? executedUsd : netValue;
        }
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
      if (!closed) r.partialSellCount++;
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
  const beforeQtyEarly = Number(cycle.total_quantity ?? 0);
  const noOrderEvidenceEarly = (ordersRes.rows ?? []).length === 0 && beforeQtyEarly > QTY_EPS;
  if (noOrderEvidenceEarly && !accounting.structuralReasons.includes("no_order_evidence")) {
    accounting.structuralReasons.push("no_order_evidence");
  }
  const uncertain = accounting.uncertaintyReasons.length > 0;
  const structural = accounting.structuralReasons.length > 0;
  const allReasons = [...accounting.structuralReasons, ...accounting.uncertaintyReasons];
  const reconciliationStatus = uncertain || structural ? "accounting_uncertain"
    : cycle.reconciliation_status === "accounting_uncertain" ? "reconciled" : cycle.reconciliation_status;

  // Counter-audit: a structurally-uncertain rebuild can never overwrite the
  // last valid accounting — reconstruction itself is impossible, so the
  // previous aggregates are preserved verbatim and only the uncertainty is
  // marked (incompatible actions stay blocked until evidence arrives).
  // Fee-level uncertainty alone still writes provisional numerics, because
  // quantities/costs do not depend on fee precision — but they are marked.
  // And a rebuild can NEVER turn an incompletely-evidenced cycle into a
  // zero-quantity position.
  const beforeQty = beforeQtyEarly;
  const noOrderEvidence = noOrderEvidenceEarly;
  const zeroOutProtection = beforeQty > QTY_EPS && accounting.totalQuantity <= QTY_EPS
    && (structural || accounting.excludedOrderIds.length > 0);
  const structuralFinal = structural || noOrderEvidence;
  const preserveNumerics = structuralFinal || zeroOutProtection;
  const after = preserveNumerics ? {
    totalQuantity: cycle.total_quantity, capitalUsedUsd: cycle.capital_used_usd,
    totalCostBasisUsd: cycle.total_cost_basis_usd, avgEntryPrice: cycle.avg_entry_price, buyCount: cycle.buy_count,
    realizedCostBasisUsd: cycle.realized_cost_basis_usd,
    realizedPnlUsd: cycle.realized_pnl_usd,
    reconciliationStatus,
  } : {
    totalQuantity: accounting.totalQuantity.toFixed(8), capitalUsedUsd: accounting.capitalUsedUsd.toFixed(2),
    totalCostBasisUsd: accounting.totalCostBasisUsd.toFixed(2), avgEntryPrice: accounting.avgEntryPrice.toFixed(8), buyCount: accounting.buyCount,
    realizedCostBasisUsd: accounting.sellCount > 0 ? accounting.realizedCostBasisUsd.toFixed(2) : cycle.realized_cost_basis_usd,
    realizedPnlUsd: accounting.sellCount > 0 ? accounting.realizedPnlUsd.toFixed(2) : cycle.realized_pnl_usd,
    reconciliationStatus,
  };
  const blockedReason = uncertain || structural || noOrderEvidence ? allReasons.join("; ").slice(0, 900) : null;
  const same = (a: unknown, b: unknown, eps: number) => Math.abs(Number(a ?? 0) - Number(b ?? 0)) <= eps;
  // Counter-audit: the comparison must include avgEntryPrice and the blocked
  // reason text itself — otherwise uncertainty reasons go stale when the
  // numerics happen not to change.
  const unchanged = same(before.totalQuantity, after.totalQuantity, 1e-8) && same(before.capitalUsedUsd, after.capitalUsedUsd, 0.011)
    && same(before.totalCostBasisUsd, after.totalCostBasisUsd, 0.011) && same(before.avgEntryPrice, after.avgEntryPrice, 1e-8)
    && same(before.buyCount, after.buyCount, 0)
    && same(before.realizedCostBasisUsd, after.realizedCostBasisUsd, 0.011) && same(before.realizedPnlUsd, after.realizedPnlUsd, 0.011)
    && (before.reconciliationStatus ?? null) === (after.reconciliationStatus ?? null)
    && (String(cycle.reconciliation_blocked_reason ?? "") || null) === (blockedReason ?? null);
  if (unchanged) return { written: false, before, after: before, accounting };

  await trx.execute(sql`UPDATE institutional_dca_cycles SET
    total_quantity=${after.totalQuantity}, capital_used_usd=${after.capitalUsedUsd}, total_cost_basis_usd=${after.totalCostBasisUsd},
    avg_entry_price=${after.avgEntryPrice}, buy_count=${after.buyCount},
    realized_cost_basis_usd=${after.realizedCostBasisUsd}, realized_pnl_usd=${after.realizedPnlUsd},
    partial_sell_count=${preserveNumerics ? Number((cycle as any).partial_sell_count ?? 0) : accounting.partialSellCount},
    reconciliation_status=${after.reconciliationStatus ?? null},
    reconciliation_blocked_reason=${blockedReason},
    updated_at=NOW() WHERE id=${cycleId}`);
  const payload = JSON.stringify({ writer: opts.writer, before, after, includedOrderIds: accounting.includedOrderIds,
    excludedOrderIds: accounting.excludedOrderIds, uncertaintyReasons: accounting.uncertaintyReasons,
    structuralReasons: accounting.structuralReasons, preserveNumerics, zeroOutProtection,
    buyFeesUsd: accounting.buyFeesUsd, sellFeesUsd: accounting.sellFeesUsd, ...(opts.extra ?? {}) });
  await trx.execute(sql`INSERT INTO institutional_dca_events (cycle_id, pair, mode, event_type, severity, message, payload_json)
    VALUES (${cycleId}, ${cycle.pair}, ${cycle.mode}, 'canonical_accounting_rebuild', ${uncertain ? "warning" : "info"},
      ${`Contabilidad reconstruida por ${opts.writer}`}, ${payload}::jsonb)`);
  return { written: true, before, after, accounting };
}

/** Counter-audit S5: cheap persisted-marker gate for EXPOSURE-INCREASING
 * actions only. Returns the blocking reason when the cycle carries unresolved
 * accounting uncertainty (structural or monetary), null when exposure may
 * grow. Exit/risk-reducing paths must NEVER consult this gate — uncertainty
 * never blocks reducing exposure. Structural uncertainty additionally forces
 * status needs_reconciliation, which the engine already skips entirely. */
export function exposureIncreaseBlockReason(cycle: any): string | null {
  const reason = col(cycle, "reconciliationBlockedReason");
  if (reason) return String(reason).slice(0, 300);
  const recon = col(cycle, "reconciliationStatus");
  if (recon === "accounting_uncertain") return "accounting_uncertain";
  return null;
}

export type AccountingCertainty = {
  status: "confirmed" | "uncertain";
  reasons: string[];
  /** Orden integral S5: la incertidumbre ESTRUCTURAL (cantidades o ejecuciones
   * sin evidencia suficiente) se distingue durablemente de la exclusivamente
   * MONETARIA (fees/conversiones pendientes). La estructural bloquea exposición
   * y ventas de cantidad no acreditable; la monetaria solo impide presentar
   * agregados monetarios como definitivos. */
  structuralReasons: string[];
  monetaryReasons: string[];
  kind: "none" | "structural" | "monetary" | "mixed";
};

/** Single read contract for every consumer (engine, API, reports, FISCO/ORION feeds). */
export function resolveCycleAccountingCertainty(cycle: any, orders: any[], adjustments: CanonicalAdjustment[] = []): AccountingCertainty {
  const a = rebuildCycleAccountingFromOrders(orders, adjustments);
  // S5: clasificación por naturaleza real — las razones que afectan a la
  // EXISTENCIA/PROVENIENCIA de cantidades son estructurales (execution_unverified,
  // buy_without_positive_data); las exclusivamente monetarias son fees y
  // conversiones de ajustes (adjustment_*, fee_*).
  const isMonetaryOnly = (r: string) => r.startsWith("adjustment_") || r.startsWith("fee_unknown") || r.startsWith("fee_evidence_unknown") || r.startsWith("fee_amount_missing");
  const structural = [...a.blockingIssues.map(i => `blocking:${i}`), ...a.structuralReasons, ...a.uncertaintyReasons.filter(r => !isMonetaryOnly(r))];
  const monetary = a.uncertaintyReasons.filter(isMonetaryOnly);
  const status = String(col(cycle, "status") ?? "");
  const recon = String(col(cycle, "reconciliationStatus") ?? "");
  if (status === "needs_reconciliation") structural.push("cycle_needs_reconciliation");
  if (!(orders ?? []).length && Number(col(cycle, "totalQuantity") ?? 0) > QTY_EPS) structural.push("no_order_evidence");
  const blocked = String(col(cycle, "reconciliationBlockedReason") ?? "").trim();
  if (blocked) {
    for (const reason of blocked.split("; ").filter(Boolean)) {
      (isMonetaryOnly(reason) ? monetary : structural).push(reason);
    }
  }
  if (recon === "accounting_uncertain" && !structural.length && !monetary.length) structural.push("cycle_marked_accounting_uncertain");
  const reasons = [...structural, ...monetary];
  const uniq = (xs: string[]) => [...new Set(xs)];
  const su = uniq(structural), mu = uniq(monetary.filter(m => !su.includes(m)));
  const kind = su.length ? (mu.length ? "mixed" : "structural") : (mu.length ? "monetary" : "none");
  return { status: reasons.length ? "uncertain" : "confirmed", reasons: uniq(reasons), structuralReasons: su, monetaryReasons: mu, kind: kind as AccountingCertainty["kind"] };
}
