import { normalizeVerifiedIds, summarizeVerifiedBuyFills, type VerifiedBuyDelta } from "./IdcaP0VerifiedEvidence";

function col(row: any, snake: string, camel: string): any { return row?.[snake] ?? row?.[camel]; }
function finite(v: any): number {
  if ((typeof v !== "number" && typeof v !== "string") || !String(v).trim() || !Number.isFinite(Number(v))) {
    throw new Error("IDCA_ADOPTION_EVIDENCE_MISMATCH: missing or non-finite row amount");
  }
  return Number(v);
}
export function readDurableFillIds(row: any): string[] | null {
  const raw = col(row,"fill_ids_json","fillIdsJson");
  if (raw == null) return null;
  let ids: unknown;
  try { ids = typeof raw === "string" ? JSON.parse(raw) : raw; } catch { throw new Error("IDCA_FILL_CONFLICT: invalid durable JSON"); }
  return normalizeVerifiedIds(ids);
}
export function assertBuyRowMatchesEvidence(row: any, d: VerifiedBuyDelta): void {
  if (String(row.side).toLowerCase() !== "buy") throw new Error("IDCA_ADOPTION_EVIDENCE_MISMATCH: side");
  const checks: [number, number, number][] = [
    [finite(col(row,"gross_base_qty","grossBaseQty") ?? row.quantity),d.grossQty,1e-8],
    [finite(col(row,"net_base_qty","netBaseQty")),d.netQty,1e-8],
    [finite(col(row,"gross_value_usd","grossValueUsd")),d.grossUsd,0.011],
    [finite(col(row,"fees_usd","feesUsd")),d.feesUsd,0.00011],
    [finite(col(row,"net_value_usd","netValueUsd")),d.costUsd,0.011],
    [finite(col(row,"avg_fill_price","avgFillPrice") ?? row.price),d.avgPrice,1e-8],
  ];
  if (checks.some(([actual, expected, tolerance]) => Math.abs(actual-expected)>Math.max(tolerance, Math.abs(expected)*1e-8))) {
    throw new Error("IDCA_ADOPTION_EVIDENCE_MISMATCH: row amounts contradict exact fill set");
  }
}
/** Partition identities only using individual venue evidence. Never assign
 * one set to several rows. A sole legacy row can adopt the entire verified
 * order; a legacy partial/multiple row without individual identities cannot. */
export function partitionBuyCoverage(pair: string, rows: readonly any[], evidence: readonly any[],
    merged: unknown, prior: readonly string[], allowWholeLegacy: boolean) {
  const all = normalizeVerifiedIds(merged);
  const known = new Set(all);
  const covered = new Set<string>();
  const assignments: {rowId:number; ids:string[]; needsStamp:boolean}[] = [];
  for (const row of rows) {
    const rowId = finite(row.id);
    let ids = readDurableFillIds(row);
    const needsStamp = ids == null;
    if (!ids) {
      if (!allowWholeLegacy || rows.length !== 1 || prior.length) throw new Error("IDCA_LEGACY_ACCOUNTING_EVIDENCE_REQUIRED: exact fill identity missing");
      ids = all;
    }
    for (const id of ids) {
      if (!known.has(id) || covered.has(id)) throw new Error("IDCA_FILL_CONFLICT: wrong or overlapping covering identities");
      covered.add(id);
    }
    assertBuyRowMatchesEvidence(row, summarizeVerifiedBuyFills(pair,evidence,ids));
    assignments.push({rowId, ids, needsStamp});
  }
  if (prior.some(id => !covered.has(id))) throw new Error("IDCA_FILL_CONFLICT: applied marker without durable covering order");
  return {assignments, coveredIds:[...covered].sort(), remainingIds:all.filter(id=>!covered.has(id))};
}
