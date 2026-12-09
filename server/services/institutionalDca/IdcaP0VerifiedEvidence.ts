/**
 * Exact evidence boundary for live IDCA. No estimated/synthetic identities,
 * no extrapolation of monetary totals from a cumulative quantity.
 * Pure module: no exchange, database or order side effects.
 */
export interface VerifiedBuyDelta {
  fillIds: string[];
  grossQty: number;
  netQty: number;
  grossUsd: number;
  feesUsd: number;
  costBasisFeeUsd: number;
  costUsd: number;
  avgPrice: number;
}
export function normalizeVerifiedIds(ids: unknown): string[] {
  if (!Array.isArray(ids) || !ids.length) throw new Error("IDCA_FILL_IDENTITY_REQUIRED");
  const values = ids.map(id => {
    if (typeof id !== "string" || !id.trim() || id !== id.trim() || id.startsWith("manualreg:")) {
      throw new Error("IDCA_FILL_IDENTITY_REQUIRED");
    }
    return id;
  });
  if (new Set(values).size !== values.length) throw new Error("IDCA_FILL_IDENTITY_DUPLICATE");
  return values.sort();
}
export function summarizeVerifiedBuyFills(pair: string, evidence: readonly any[], ids: unknown): VerifiedBuyDelta {
  const fillIds = normalizeVerifiedIds(ids);
  const [base, quote] = pair.toUpperCase().split("/");
  if (!base || quote !== "USD") throw new Error("IDCA_FEE_CONVERSION_EVIDENCE_REQUIRED");
  let grossQty = 0, netQty = 0, grossUsd = 0, feesUsd = 0, costBasisFeeUsd = 0;
  for (const id of fillIds) {
    const matches = evidence.filter(e => e?.id === id);
    if (matches.length !== 1) throw new Error("IDCA_FILL_EVIDENCE_MISSING_OR_DUPLICATE");
    const e = matches[0];
    const valid = (v: any) => typeof v === "number" && Number.isFinite(v);
    if (!valid(e.qty) || e.qty <= 0 || !valid(e.price) || e.price <= 0 ||
        !valid(e.fee) || e.fee < 0 || e.feeEvidence !== "venue_amount") {
      throw new Error("IDCA_FILL_EVIDENCE_UNVERIFIED");
    }
    const asset = String(e.feeAsset ?? "").toUpperCase();
    if (e.fee !== 0 && asset !== base && asset !== quote) throw new Error("IDCA_FEE_CONVERSION_EVIDENCE_REQUIRED");
    const baseFee = asset === base ? e.fee : 0;
    const quoteFee = asset === quote ? e.fee : 0;
    if (baseFee >= e.qty) throw new Error("IDCA_FILL_NET_QUANTITY_INVALID");
    grossQty += e.qty; netQty += e.qty - baseFee; grossUsd += e.qty * e.price;
    feesUsd += quoteFee + baseFee * e.price; costBasisFeeUsd += quoteFee;
  }
  const costUsd = grossUsd + costBasisFeeUsd;
  const avgPrice = grossUsd / grossQty;
  if (![grossQty, netQty, grossUsd, feesUsd, costBasisFeeUsd, costUsd, avgPrice].every(Number.isFinite) ||
      !(grossQty > 0) || !(netQty > 0) || !(costUsd > 0)) throw new Error("IDCA_FILL_AMOUNTS_INVALID");
  return { fillIds, grossQty, netQty, grossUsd, feesUsd, costBasisFeeUsd, costUsd, avgPrice };
}
export function getVerifiedDeferredBuy(input: {
  pair: string; state: string; validationIssues: readonly unknown[];
  defer: boolean; appliedThisPass: boolean; appliedQty: number; priorIds: readonly string[];
  evidence: readonly any[]; ids: readonly string[];
}): VerifiedBuyDelta | undefined {
  // Existing intents are reconciled atomically, not sent back to the engine as
  // new buys. No positive raw quantity can override an uncertain state.
  if (!input.defer || input.appliedThisPass || !["partial", "filled"].includes(input.state) ||
      input.validationIssues.length || input.appliedQty > 1e-12 || input.priorIds.length) return undefined;
  try { return summarizeVerifiedBuyFills(input.pair, input.evidence, input.ids); }
  catch { return undefined; }
}
