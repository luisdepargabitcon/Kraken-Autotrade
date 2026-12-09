import { normalizeVerifiedIds, summarizeVerifiedBuyFills, type VerifiedBuyDelta } from "./IdcaP0VerifiedEvidence";

export function strictEvidenceNumber(value: unknown): number {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return NaN;
  const n = Number(value);
  return Number.isFinite(n) ? n : NaN;
}
export function normalizeManualPair(value: unknown): string {
  return typeof value === "string" ? value.toUpperCase().replace("-", "/") : "";
}
export function isManualRevolutRegistration(value: unknown): boolean {
  return typeof value === "string" && ["revolut_x","revolutx"].includes(value.toLowerCase());
}
const terminal = new Set(["FILLED","CANCELED","CANCELLED","EXPIRED","REJECTED"]);
export const MANUAL_QTY_DECLARATION_TOLERANCE = 0.001;
export type ManualVenueEvidence = { order: any; fills: readonly any[] };
/** Recompute from the original authenticated read-port response; the writer
 * calls this again under cycle/order locks. No aggregate-only authorization. */
export function verifyManualVenueEvidence(pair: string, externalId: string, declaredQty: unknown,
    evidence: ManualVenueEvidence): VerifiedBuyDelta {
  const order = evidence?.order;
  const norm = normalizeManualPair(pair);
  const total = strictEvidenceNumber(order?.filledSize);
  if (typeof externalId !== "string" || !externalId || externalId !== externalId.trim() ||
      order?.id !== externalId || order?.orderIdEvidence !== "venue_id" ||
      order?.filledSizeEvidence !== "venue_total" ||
      normalizeManualPair(order?.symbol) !== norm ||
      String(order?.side ?? "").toLowerCase() !== "buy" ||
      !terminal.has(String(order?.status ?? "").toUpperCase()) || !(total > 0) || !Number.isFinite(total)) {
    throw new Error("IDCA_MANUAL_ORDER_EVIDENCE_INCOMPLETE");
  }
  if (!Array.isArray(evidence.fills)) throw new Error("IDCA_MANUAL_FILL_EVIDENCE_INCOMPLETE");
  const linked = evidence.fills.filter(f => f?.order_id === externalId);
  if (!linked.length) throw new Error("IDCA_MANUAL_FILL_EVIDENCE_INCOMPLETE");
  const entries = linked.map(f => {
    if (normalizeManualPair(f.symbol) !== norm || String(f.side ?? "").toLowerCase() !== "buy")
      throw new Error("IDCA_MANUAL_FILL_SCOPE_CONFLICT");
    return { id:f.fill_id, qty:strictEvidenceNumber(f.quantity), price:strictEvidenceNumber(f.price),
      fee:strictEvidenceNumber(f.fee), feeAsset:f.fee_asset, feeEvidence:f.fee_evidence };
  });
  const ids = normalizeVerifiedIds(entries.map(f => f.id));
  const delta = summarizeVerifiedBuyFills(norm, entries, ids);
  if (Math.abs(delta.grossQty-total) > Math.max(5e-9, Number.EPSILON*Math.abs(total)*8))
    throw new Error("IDCA_MANUAL_FILL_TOTAL_MISMATCH");
  const declared = strictEvidenceNumber(declaredQty);
  if (!(declared > 0) || Math.abs(delta.grossQty-declared)/declared > MANUAL_QTY_DECLARATION_TOLERANCE)
    throw new Error("IDCA_MANUAL_DECLARATION_MISMATCH");
  return delta;
}
export function assertManualDeltaMatches(actual: VerifiedBuyDelta, supplied: any): void {
  const ids = normalizeVerifiedIds(supplied.fillIds);
  if (JSON.stringify(ids) !== JSON.stringify(actual.fillIds)) throw new Error("IDCA_MANUAL_DELTA_ID_CONFLICT");
  for (const k of ["grossQty","netQty","grossUsd","costUsd","feesUsd","avgPrice"] as const) {
    const n = supplied[k];
    if (typeof n !== "number" || !Number.isFinite(n) || n !== actual[k])
      throw new Error("IDCA_MANUAL_DELTA_AMOUNT_CONFLICT:"+k);
  }
}
export function mergeManualReasons(existing: unknown, status: unknown, added: string): string {
  const prior = String(existing ?? "").split("; ").filter(Boolean);
  if (!prior.length && status === "accounting_uncertain") prior.push("cycle_marked_accounting_uncertain");
  return [...new Set([...prior,added])].join("; ");
}
