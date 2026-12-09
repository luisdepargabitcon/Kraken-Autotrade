// IDCA late fee / rebate ledger (TANGO P0 candidate).
//
// Durable and idempotent: one row per venue evidence id. An adjustment never
// rewrites an order row; it is attached to the accounting order it corrects
// and the cycle is rebuilt by the single canonical mechanism in the same
// transaction. Unknown data is never replaced by zero and no exchange rate is
// ever invented: an amount that cannot be expressed in the pair's base or
// quote asset stays `pending_conversion` and the cycle is marked uncertain.
import { db as defaultDb } from "../../db";
import { sql } from "drizzle-orm";
import {
  applyCanonicalRebuild, loadCanonicalAdjustments, rebuildCycleAccountingFromOrders,
  CANONICAL_EXCLUDED_STATUSES, type CanonicalAdjustment,
} from "./IdcaCanonicalAccounting";

export type AdjustmentType = "late_fee" | "fee_correction" | "rebate";

export interface AccountingAdjustmentInput {
  /** Venue-unique id of the fee/rebate event. Idempotency key. */
  evidenceId: string;
  cycleId: number;
  pair: string;
  /** Accounting order row, or the exchange order id it belongs to. */
  orderId?: number | null;
  exchangeOrderId?: string | null;
  clientOrderId?: string | null;
  adjustmentType: AdjustmentType;
  feeAsset: string;
  /** Signed amount in feeAsset: additional fee > 0, refund/rebate < 0. */
  amount: number;
  source: string;
  observedAt?: Date | null;
  evidence?: unknown;
}

export interface AccountingAdjustmentResult {
  adjustmentId: number;
  duplicate: boolean;
  evidenceStatus: "confirmed" | "pending_conversion" | "pending_review" | "superseded";
  pendingReason?: string;
  applied: boolean;
}

export async function ledgerTableExists(tx: any): Promise<boolean> {
  const r = await tx.execute(sql`SELECT to_regclass('institutional_dca_accounting_adjustments') AS t`);
  return Boolean(r.rows?.[0]?.t);
}

function sameAmount(a: unknown, b: number): boolean {
  return Math.abs(Number(a) - b) <= 1e-9;
}

async function markUncertain(tx: any, cycle: any, reason: string, payload: unknown): Promise<void> {
  await tx.execute(sql`UPDATE institutional_dca_cycles SET reconciliation_status='accounting_uncertain',
    reconciliation_blocked_reason=${reason.slice(0, 900)}, updated_at=NOW() WHERE id=${cycle.id}`);
  await tx.execute(sql`INSERT INTO institutional_dca_events (cycle_id, pair, mode, event_type, severity, message, payload_json)
    VALUES (${cycle.id}, ${cycle.pair}, ${cycle.mode}, 'accounting_adjustment_pending', 'warning',
      ${`Ajuste contable pendiente: ${reason}`.slice(0, 500)}, ${JSON.stringify(payload)}::jsonb)`);
}

/** Records one adjustment inside the caller's transaction (cycle row gets locked). */
export async function recordAccountingAdjustmentInTx(tx: any, input: AccountingAdjustmentInput): Promise<AccountingAdjustmentResult> {
  if (!input.evidenceId?.trim()) throw new Error("IDCA_ADJUSTMENT_EVIDENCE_ID_REQUIRED");
  if (typeof input.amount !== "number" || !Number.isFinite(input.amount) || input.amount === 0) throw new Error("IDCA_ADJUSTMENT_AMOUNT_INVALID");
  if (input.adjustmentType === "late_fee" && input.amount < 0) throw new Error("IDCA_ADJUSTMENT_SIGN_INVALID: late_fee must be > 0");
  if (input.adjustmentType === "rebate" && input.amount > 0) throw new Error("IDCA_ADJUSTMENT_SIGN_INVALID: rebate must be < 0");
  const feeAsset = String(input.feeAsset ?? "").trim().toUpperCase();
  if (!feeAsset) throw new Error("IDCA_ADJUSTMENT_FEE_ASSET_REQUIRED");
  if (!(await ledgerTableExists(tx))) throw new Error("IDCA_FEE_ADJUSTMENT_LEDGER_REQUIRED");

  const cycle = (await tx.execute(sql`SELECT * FROM institutional_dca_cycles WHERE id=${input.cycleId} FOR UPDATE`)).rows?.[0];
  if (!cycle) throw new Error(`IDCA_ADJUSTMENT_CYCLE_MISSING: ${input.cycleId}`);
  if (String(cycle.pair) !== input.pair) throw new Error("IDCA_ADJUSTMENT_PAIR_MISMATCH");
  if (String(cycle.mode) !== "live") throw new Error("IDCA_ADJUSTMENT_MODE_MISMATCH");

  // Idempotency: the same venue evidence is recorded exactly once.
  // Contraauditoría 7531516197 B2: una revisión ACUMULATIVA nueva reemplaza la
  // verdad de fee de revisiones anteriores del mismo order+asset+source. Si una
  // revisión previa quedó PENDIENTE (nunca aplicada) y llega evidencia acumulativa
  // más reciente, la pendiente queda SUPERSEDED: jamás se aplicará, porque el
  // delta nuevo se calcula contra los marcadores aplicados y ya incluye el
  // incremento total correcto. Sin esto, 0.25→0.90 pendiente + llegada de 1.00
  // aplicaría 0.65+0.75=1.40 cuando el incremento auténtico es 0.75.

  const prior = (await tx.execute(sql`SELECT * FROM institutional_dca_accounting_adjustments WHERE evidence_id=${input.evidenceId}`)).rows?.[0];
  if (prior) {
    if (Number(prior.cycle_id) !== input.cycleId || String(prior.fee_asset) !== feeAsset || !sameAmount(prior.amount, input.amount)
        || String(prior.pair) !== input.pair || String(prior.source) !== input.source
        || String(prior.adjustment_type) !== input.adjustmentType
        || (input.exchangeOrderId != null && String(prior.exchange_order_id ?? "") !== input.exchangeOrderId)
        || (input.clientOrderId != null && String(prior.client_order_id ?? "") !== input.clientOrderId)) {
      throw new Error(`IDCA_ADJUSTMENT_EVIDENCE_CONFLICT: ${input.evidenceId}`);
    }
    // Contraauditoría 7521061075 B2: un duplicado ya CONFIRMADO sí está aplicado
    // contablemente — el caller puede avanzar sus marcadores de forma exacta.
    return { adjustmentId: Number(prior.id), duplicate: true, evidenceStatus: prior.evidence_status, pendingReason: prior.pending_reason ?? undefined, applied: prior.evidence_status === "confirmed" };
  }

  // A replay of an old evidenceId must be returned above BEFORE superseding.
  // Scope includes the cycle and the durable intent; do not touch another owner.
  if (input.exchangeOrderId && input.source === "reconciler_cumulative_fee_revision") {
    await tx.execute(sql`UPDATE institutional_dca_accounting_adjustments SET evidence_status='superseded',
      pending_reason=COALESCE(pending_reason,'') || ' superseded_by_newer_cumulative_revision'
      WHERE cycle_id=${input.cycleId} AND pair=${input.pair}
        AND exchange_order_id=${input.exchangeOrderId} AND fee_asset=${feeAsset}
        AND client_order_id IS NOT DISTINCT FROM ${input.clientOrderId ?? null}
        AND source='reconciler_cumulative_fee_revision' AND evidence_status IN ('pending_review','pending_conversion')
        AND applied_at IS NULL AND evidence_id != ${input.evidenceId}`);
  }
  const orders = (await tx.execute(sql`SELECT * FROM institutional_dca_orders WHERE cycle_id=${input.cycleId} ORDER BY executed_at, id`)).rows ?? [];
  const live = orders.filter((o: any) => !CANONICAL_EXCLUDED_STATUSES.has(String(o.execution_status ?? "").trim().toLowerCase()));
  const matches = input.orderId != null
    ? live.filter((o: any) => Number(o.id) === Number(input.orderId))
    : input.exchangeOrderId ? live.filter((o: any) => String(o.exchange_order_id ?? "") === String(input.exchangeOrderId)) : [];
  const sides = new Set(matches.map((o: any) => String(o.side)));
  // Cumulative deltas of one exchange order share the id: attach to the latest row.
  const target = sides.size === 1 ? matches[matches.length - 1] : null;

  const [base, quote] = input.pair.toUpperCase().split("/");
  let quoteAmountUsd: number | null = null;
  let baseQtyDelta: number | null = null;
  let status: AccountingAdjustmentResult["evidenceStatus"] = "confirmed";
  let pendingReason: string | undefined;
  if (!target) {
    status = "pending_review";
    pendingReason = sides.size > 1 ? "ambiguous_order_side" : "order_not_found_yet";
  } else if (feeAsset === quote) {
    quoteAmountUsd = input.amount;
  } else if (feeAsset === base && target.side === "buy") {
    baseQtyDelta = -input.amount;
  } else {
    status = "pending_conversion";
    pendingReason = `no_verified_conversion:${feeAsset}->${quote}`;
  }

  const existing = await loadCanonicalAdjustments(tx, input.cycleId);
  if (status === "confirmed") {
    // The cycle must already be faithful to its orders, and still coherent with the new adjustment.
    const current = rebuildCycleAccountingFromOrders(orders, existing);
    const faithful = !current.blockingIssues.length
      && Math.abs(current.totalQuantity - Number(cycle.total_quantity ?? 0)) <= 1e-8
      && Math.abs(current.capitalUsedUsd - Number(cycle.capital_used_usd ?? 0)) <= 0.011;
    const candidate: CanonicalAdjustment = { id: "new", orderId: Number(target.id), side: String(target.side), evidenceStatus: "confirmed", quoteAmountUsd, baseQtyDelta };
    const next = rebuildCycleAccountingFromOrders(orders, [...existing, candidate]);
    if (!faithful) { status = "pending_review"; pendingReason = "cycle_not_derivable_from_orders"; }
    else if (next.blockingIssues.length) { status = "pending_review"; pendingReason = `would_break_accounting:${next.blockingIssues.join(",")}`.slice(0, 300); }
  }

  const inserted = await tx.execute(sql`INSERT INTO institutional_dca_accounting_adjustments
    (evidence_id, cycle_id, order_id, exchange_order_id, client_order_id, pair, mode, side, adjustment_type, fee_asset, amount,
     quote_amount_usd, base_qty_delta, evidence_status, pending_reason, source, evidence_json, observed_at, applied_at)
    VALUES (${input.evidenceId}, ${input.cycleId}, ${target ? Number(target.id) : null}, ${input.exchangeOrderId ?? target?.exchange_order_id ?? null},
      ${input.clientOrderId ?? null}, ${input.pair}, ${cycle.mode}, ${target ? String(target.side) : (matches[0]?.side ?? "buy")}, ${input.adjustmentType},
      ${feeAsset}, ${String(input.amount)}, ${status === "confirmed" && quoteAmountUsd !== null ? String(quoteAmountUsd) : null},
      ${status === "confirmed" && baseQtyDelta !== null ? String(baseQtyDelta) : null}, ${status}, ${pendingReason ?? null}, ${input.source},
      ${JSON.stringify(input.evidence ?? null)}::jsonb, ${input.observedAt ? input.observedAt.toISOString() : null}::timestamp,
      ${status === "confirmed" ? new Date().toISOString() : null}::timestamp)
    RETURNING id`);
  const adjustmentId = Number(inserted.rows[0].id);

  if (status !== "confirmed") {
    await markUncertain(tx, cycle, `adjustment_${status}:${adjustmentId}:${pendingReason}`, { adjustmentId, evidenceId: input.evidenceId, status, pendingReason });
    return { adjustmentId, duplicate: false, evidenceStatus: status, pendingReason, applied: false };
  }
  await applyCanonicalRebuild(tx, input.cycleId, { writer: "accounting_adjustment_ledger", extra: { adjustmentId, evidenceId: input.evidenceId, adjustmentType: input.adjustmentType } });
  return { adjustmentId, duplicate: false, evidenceStatus: "confirmed", applied: true };
}

export async function recordAccountingAdjustment(input: AccountingAdjustmentInput, dbInstance: any = defaultDb): Promise<AccountingAdjustmentResult> {
  return dbInstance.transaction((tx: any) => recordAccountingAdjustmentInTx(tx, input));
}

/**
 * Re-evaluates `pending_review` adjustments (e.g. the fee event arrived before
 * its order was accounted). `pending_conversion` rows are never auto-resolved:
 * they need a verified conversion supplied through `confirmAdjustmentConversion`.
 */
export async function reprocessPendingAdjustments(cycleId: number, dbInstance: any = defaultDb): Promise<{ confirmed: number[]; stillPending: number[] }> {
  return dbInstance.transaction(async (tx: any) => {
    const cycle = (await tx.execute(sql`SELECT * FROM institutional_dca_cycles WHERE id=${cycleId} FOR UPDATE`)).rows?.[0];
    if (!cycle) throw new Error(`IDCA_ADJUSTMENT_CYCLE_MISSING: ${cycleId}`);
    const pending = (await tx.execute(sql`SELECT * FROM institutional_dca_accounting_adjustments WHERE cycle_id=${cycleId} AND evidence_status='pending_review' ORDER BY id`)).rows ?? [];
    const confirmed: number[] = []; const stillPending: number[] = [];
    const [base, quote] = String(cycle.pair).toUpperCase().split("/");
    for (const p of pending) {
      const orders = (await tx.execute(sql`SELECT * FROM institutional_dca_orders WHERE cycle_id=${cycleId} ORDER BY executed_at, id`)).rows ?? [];
      const live = orders.filter((o: any) => !CANONICAL_EXCLUDED_STATUSES.has(String(o.execution_status ?? "").trim().toLowerCase()));
      const matches = p.order_id != null ? live.filter((o: any) => Number(o.id) === Number(p.order_id))
        : p.exchange_order_id ? live.filter((o: any) => String(o.exchange_order_id ?? "") === String(p.exchange_order_id)) : [];
      const target = new Set(matches.map((o: any) => String(o.side))).size === 1 ? matches[matches.length - 1] : null;
      const amount = Number(p.amount);
      const quoteAmountUsd = target && String(p.fee_asset) === quote ? amount : null;
      const baseQtyDelta = target && String(p.fee_asset) === base && target.side === "buy" ? -amount : null;
      if (!target || (quoteAmountUsd === null && baseQtyDelta === null)) { stillPending.push(Number(p.id)); continue; }
      const existing = (await loadCanonicalAdjustments(tx, cycleId)).filter(a => a.evidenceStatus === "confirmed");
      const current = rebuildCycleAccountingFromOrders(orders, existing);
      const next = rebuildCycleAccountingFromOrders(orders, [...existing, { id: p.id, orderId: Number(target.id), side: String(target.side), evidenceStatus: "confirmed", quoteAmountUsd, baseQtyDelta }]);
      const faithful = !current.blockingIssues.length && Math.abs(current.totalQuantity - Number(cycle.total_quantity ?? 0)) <= 1e-8
        && Math.abs(current.capitalUsedUsd - Number(cycle.capital_used_usd ?? 0)) <= 0.011;
      if (!faithful || next.blockingIssues.length) { stillPending.push(Number(p.id)); continue; }
      await tx.execute(sql`UPDATE institutional_dca_accounting_adjustments SET evidence_status='confirmed', pending_reason=NULL, order_id=${Number(target.id)},
        side=${String(target.side)}, quote_amount_usd=${quoteAmountUsd === null ? null : String(quoteAmountUsd)}, base_qty_delta=${baseQtyDelta === null ? null : String(baseQtyDelta)},
        applied_at=NOW() WHERE id=${p.id}`);
      const rebuilt = await applyCanonicalRebuild(tx, cycleId, { writer: "accounting_adjustment_ledger_reprocess", extra: { adjustmentId: Number(p.id) } });
      cycle.total_quantity = rebuilt.after.totalQuantity; cycle.capital_used_usd = rebuilt.after.capitalUsedUsd;
      confirmed.push(Number(p.id));
    }
    return { confirmed, stillPending };
  });
}

/** Resolves a `pending_conversion` adjustment with an externally VERIFIED quote amount (never estimated here). */
export async function confirmAdjustmentConversion(params: { adjustmentId: number; quoteAmountUsd: number; conversionEvidence: unknown; source: string }, dbInstance: any = defaultDb): Promise<AccountingAdjustmentResult> {
  if (!Number.isFinite(params.quoteAmountUsd) || params.quoteAmountUsd === 0) throw new Error("IDCA_ADJUSTMENT_AMOUNT_INVALID");
  if (params.conversionEvidence == null || !params.source?.trim()) throw new Error("IDCA_ADJUSTMENT_CONVERSION_EVIDENCE_REQUIRED");
  return dbInstance.transaction(async (tx: any) => {
    const adj0 = (await tx.execute(sql`SELECT * FROM institutional_dca_accounting_adjustments WHERE id=${params.adjustmentId}`)).rows?.[0];
    if (!adj0) throw new Error("IDCA_ADJUSTMENT_NOT_FOUND");
    const cycle = (await tx.execute(sql`SELECT * FROM institutional_dca_cycles WHERE id=${adj0.cycle_id} FOR UPDATE`)).rows?.[0];
    // Contraauditoría 7521061075 B2: revalidar el ajuste BAJO LOCK — dos
    // confirmaciones concurrentes no pueden pasar ambas la comprobación de
    // estado leída fuera del bloqueo.
    const adj = (await tx.execute(sql`SELECT * FROM institutional_dca_accounting_adjustments WHERE id=${params.adjustmentId} FOR UPDATE`)).rows?.[0];
    if (!adj) throw new Error("IDCA_ADJUSTMENT_NOT_FOUND");
    if (adj.evidence_status === "confirmed") return { adjustmentId: Number(adj.id), duplicate: true, evidenceStatus: "confirmed", applied: false };
    if (adj.evidence_status !== "pending_conversion" || adj.order_id == null) throw new Error("IDCA_ADJUSTMENT_NOT_PENDING_CONVERSION");
    if (Math.sign(params.quoteAmountUsd) !== Math.sign(Number(adj.amount))) throw new Error("IDCA_ADJUSTMENT_SIGN_INVALID");
    const merged = JSON.stringify({ original: adj.evidence_json ?? null, conversion: { source: params.source, evidence: params.conversionEvidence } });
    await tx.execute(sql`UPDATE institutional_dca_accounting_adjustments SET evidence_status='confirmed', pending_reason=NULL,
      quote_amount_usd=${String(params.quoteAmountUsd)}, evidence_json=${merged}::jsonb, applied_at=NOW() WHERE id=${adj.id}`);
    await applyCanonicalRebuild(tx, Number(cycle.id), { writer: "accounting_adjustment_conversion_confirmed", extra: { adjustmentId: Number(adj.id) } });
    return { adjustmentId: Number(adj.id), duplicate: false, evidenceStatus: "confirmed", applied: true };
  });
}
