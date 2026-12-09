// IDCA atomic live-fill application.
//
// Applies, inside ONE database transaction: intent-row lock (idempotency/CAS),
// cycle-row lock, accounting order insert, cycle update and intent meta update
// (fill ids + applied marks). A crash at any point rolls the whole transaction
// back, so no partial application state can exist; recovery re-reconciles from
// venue fills. Two concurrent processes serialize on the intent row lock: the
// second re-reads the committed meta and detects the fills as already applied.
//
// The accounting math is ported from IdcaLiveAccounting into pure functions so
// the computation happens inside the transaction over rows locked FOR UPDATE.
import { db as defaultDb } from "../../db";
import { sql } from "drizzle-orm";
import { recordAccountingAdjustmentInTx, ledgerTableExists } from "./IdcaAccountingAdjustmentLedger";
import { normalizeVerifiedIds, summarizeVerifiedBuyFills, type VerifiedBuyDelta } from "./IdcaP0VerifiedEvidence";
import { applyCanonicalRebuild } from "./IdcaCanonicalAccounting";
import { partitionBuyCoverage, assertBuyRowMatchesEvidence } from "./IdcaP0FillCoverage";

export interface AtomicSellInput {
  side: "sell";
  // Cumulative venue-truth values; deltas are recomputed INSIDE the
  // transaction against the locked intent meta (CAS). The precomputed delta
  // fields remain for order-row detail but never drive the applied amounts.
  cumulativeFilledQty: number;
  cumulativeGrossValueUsd: number;
  cumulativeFeesUsd: number;
  deltaQty: number;
  deltaGrossValueUsd: number;
  deltaFeesUsd: number;
  averagePrice: number;
  closePosition: boolean;
  orderType: string;
  triggerReason: string;
  closeReason?: string;
}

export interface AtomicBuyInput {
  side: "buy";
  cumulativeCostBasisFeeUsd?: number;
  deltaCostBasisFeeUsd?: number;
  deltaNetQty?: number;
  cumulativeFilledQty: number;
  cumulativeNetFilledQty: number;
  cumulativeGrossValueUsd: number;
  cumulativeFeesUsd: number;
  deltaQty: number;
  deltaGrossValueUsd: number;
  deltaFeesUsd: number;
  averagePrice: number;
  orderType: string;
  triggerReason: string;
  terminal: boolean;
  entrySource?: string | null;
}

export interface AtomicApplyParams {
  clientOrderId: string;
  cycleId: number;
  pair: string;
  exchangeOrderId: string | null;
  feeSource: string;
  newStatus: string;
  mergedFillIds: string[];
  newFillIds: string[];
  terminal: boolean;
  fillPrice: number | null;
  fillVolume: number | null;
  feeUsd: number | null;
  dustRemainderQty?: number;
  effect: AtomicSellInput | AtomicBuyInput;
  feeEvidence?: any[];
  validationIssues?: string[];
}

export type DurableSellSettlement =
  | { kind: "indeterminate"; reason: string }
  | { kind: "applied" | "replay"; closed: boolean; residualQty: number };

export function resolveDurableSellSettlement(quantity: unknown, status: unknown, appliedQty: unknown, applied: boolean): DurableSellSettlement {
  const validNumber = (value: unknown): number | null => {
    if (typeof value !== "number" && typeof value !== "string") return null;
    if (typeof value === "string" && !value.trim()) return null;
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? n : null;
  };
  const residualQty = validNumber(quantity);
  const evidence = validNumber(appliedQty);
  if (residualQty === null) return { kind: "indeterminate", reason: "invalid_cycle_quantity" };
  if (evidence === null || evidence <= 0) return { kind: "indeterminate", reason: "no_applied_fill_evidence" };
  const closed = status === "closed";
  if ((closed && residualQty !== 0) || (!closed && residualQty === 0)) {
    return { kind: "indeterminate", reason: "inconsistent_cycle_state" };
  }
  return { kind: applied ? "applied" : "replay", closed, residualQty };
}

export interface AtomicApplyResult {
  applied: boolean;
  alreadyApplied: boolean;
  skippedReason?: string;
  quantityApplied: number;
  sellSettlement?: DurableSellSettlement;
  closed?: boolean;
  residualQty?: number;
}

function num(v: unknown): number {
  const n = parseFloat(String(v ?? "0"));
  return Number.isFinite(n) ? n : 0;
}

export function decodeIntentMeta(raw: string | null | undefined): Record<string, any> {
  if (!raw?.startsWith("IDCA_META:")) return { reason: raw ?? "" };
  try { return { reason: "", ...JSON.parse(raw.slice(10)) }; } catch { return { reason: raw ?? "" } };
}
export function encodeIntentMeta(meta: Record<string, any>): string {
  return `IDCA_META:${JSON.stringify(meta)}`;
}

// ── Pure accounting math (ported from IdcaLiveAccounting; no I/O) ──

export interface SellComputation {
  cyclePatch: Record<string, unknown>;
  orderRow: Record<string, unknown>;
  quantitySold: number;
  closed: boolean;
  residualQty: number;
}

export function computeSellApplication(cycle: any, e: AtomicSellInput): SellComputation | null {
  if (!(e.deltaQty > 0)) return null;
  if (!cycle || cycle.status === "closed") return null;
  const rawQty = cycle.total_quantity !== undefined ? cycle.total_quantity : cycle.totalQuantity;
  const oldQty = (typeof rawQty === "string" && rawQty.trim()) || typeof rawQty === "number" ? Number(rawQty) : NaN;
  if (!Number.isFinite(oldQty) || oldQty < 0) throw new Error("IDCA_INVALID_CYCLE_QUANTITY");
  const oldCapitalUsed = num(cycle.capital_used_usd ?? cycle.capitalUsedUsd);
  if (!(oldQty > 0)) return null;

  const quantitySold = Math.min(e.deltaQty, oldQty);
  // Dust policy explicita y conservadora: el coste se consume SIEMPRE en
  // proporcion a la cantidad realmente vendida. El ciclo solo se cierra
  // cuando el remanente es cero efectivo (<= epsilon de redondeo); un fill
  // terminal parcial NUNCA cierra con activo residual — el ciclo permanece
  // activo con su cantidad y coste proporcionales y el residual queda
  // expuesto para reapertura o cierre explicito.
  const SELL_CLOSE_EPSILON = 1e-8;
  const remainingQty = Math.max(0, oldQty - quantitySold);
  const closed = remainingQty <= SELL_CLOSE_EPSILON;
  const sellRatio = closed ? 1 : Math.min(1, quantitySold / oldQty);
  const costBasisSold = oldCapitalUsed * sellRatio;
  const remainingCost = Math.max(0, oldCapitalUsed - costBasisSold);
  const grossValue = e.deltaGrossValueUsd > 0 ? e.deltaGrossValueUsd : quantitySold * e.averagePrice;
  const netValue = grossValue - e.deltaFeesUsd;
  const realizedPnlIncrement = netValue - costBasisSold;

  const prevRealizedPnl = num(cycle.realized_pnl_usd ?? cycle.realizedPnlUsd);
  const prevRealizedCostBasis = num(cycle.realized_cost_basis_usd ?? cycle.realizedCostBasisUsd);
  const partialSellCount = Number(cycle.partial_sell_count ?? cycle.partialSellCount ?? 0);

  const cyclePatch: Record<string, unknown> = closed ? {
    status: "closed",
    close_reason: e.closeReason ?? e.triggerReason,
    total_quantity: "0",
    capital_used_usd: "0",
    realized_cost_basis_usd: (prevRealizedCostBasis + costBasisSold).toFixed(2),
    realized_pnl_usd: (prevRealizedPnl + realizedPnlIncrement).toFixed(2),
    unrealized_pnl_usd: "0",
    unrealized_pnl_pct: "0",
    current_price: e.averagePrice.toFixed(8),
    closed_at: new Date(),
  } : {
    total_quantity: remainingQty.toFixed(8),
    capital_used_usd: remainingCost.toFixed(2),
    realized_cost_basis_usd: (prevRealizedCostBasis + costBasisSold).toFixed(2),
    realized_pnl_usd: (prevRealizedPnl + realizedPnlIncrement).toFixed(2),
    partial_sell_count: partialSellCount + 1,
    last_partial_sell_at: new Date(),
    current_price: e.averagePrice.toFixed(8),
  };

  const orderRow: Record<string, unknown> = {
    order_type: e.orderType,
    side: "sell",
    price: e.averagePrice.toFixed(8),
    quantity: quantitySold.toFixed(8),
    gross_value_usd: grossValue.toFixed(2),
    fees_usd: e.deltaFeesUsd.toFixed(4),
    slippage_usd: "0",
    net_value_usd: netValue.toFixed(2),
    trigger_reason: e.triggerReason,
    human_reason: "Venta live reconciliada atómica",
  };
  return { cyclePatch, orderRow, quantitySold, closed, residualQty: remainingQty };
}

export interface BuyComputation {
  cyclePatch: Record<string, unknown>;
  orderRow: Record<string, unknown>;
  qtyToApply: number;
  coveringRows?: any[];
  externallyConsumed?: boolean;
}

export interface BuyMetaAmounts {
  appliedGrossUsd: number;
  appliedFeesUsd: number;
  appliedCostBasisFeeUsd: number;
  appliedNetQty: number;
}

export function computeBuyApplication(cycle: any, cycleOrders: any[], e: AtomicBuyInput, previouslyAppliedQty: number, orderKey: string, metaAmounts?: BuyMetaAmounts, exactDelta?: VerifiedBuyDelta, orderAlreadyCounted = false): BuyComputation | null {
  if (!(e.cumulativeFilledQty > 0) || !(e.averagePrice > 0)) return null;
  if (!cycle || cycle.status === "closed") throw new Error(`IDCA_BUY_CYCLE_UNAVAILABLE`);

  const matching = (cycleOrders ?? []).filter(o => String(o?.exchange_order_id ?? o?.exchangeOrderId ?? "") === String(orderKey));
  const externallyAccountedQty = matching.reduce((max, o) => {
    const executed = num(o?.executed_quantity ?? o?.executedQuantity ?? o?.quantity);
    return Math.max(max, executed);
  }, 0);

  const isInitialLike = ["initial_buy", "plus_buy", "recovery_buy"].includes(e.triggerReason);
  const cycleQty = num(cycle.total_quantity ?? cycle.totalQuantity);
  const netRatio = e.cumulativeFilledQty > 0
    ? Math.min(1, Math.max(0, e.cumulativeNetFilledQty / e.cumulativeFilledQty))
    : 1;
  const initialFloor = !exactDelta && isInitialLike && externallyAccountedQty <= 0
    ? Math.min(e.cumulativeFilledQty, Math.max(0, cycleQty) / Math.max(netRatio, 1e-12))
    : 0;
  const accountedQty = Math.max(previouslyAppliedQty, externallyAccountedQty, initialFloor);
  const qtyToApply = exactDelta?.grossQty ?? Math.max(0, e.cumulativeFilledQty - accountedQty);
  let coveringRows: any[] = [];
  if(exactDelta) e={...e,deltaQty:exactDelta.grossQty,deltaGrossValueUsd:exactDelta.grossUsd,
    deltaFeesUsd:exactDelta.feesUsd,deltaCostBasisFeeUsd:exactDelta.costBasisFeeUsd,deltaNetQty:exactDelta.netQty,
    averagePrice:exactDelta.avgPrice};
  // Counter-audit: the engine's unified writer (applyBuyFillAccounting) accounts
  // live buys OUTSIDE this transaction and never touches the intent meta. When
  // the reconciler later revisits the intent, the order rows are verifiable
  // evidence: if the externally accounted quantity covers EXACTLY the cumulative
  // venue evidence — under either the cumulative-row interpretation (max, atomic
  // writer style) or the per-fill-delta interpretation (sum, engine writer
  // style) — the fill is already faithfully accounted and the caller must ADOPT
  // the markers instead of throwing or re-applying. Anything short of an exact
  // cover is unverifiable legacy accounting: fail closed as before.
  if (!exactDelta && previouslyAppliedQty <= 1e-12 && externallyAccountedQty > 0 && qtyToApply <= 1e-12) {
    const tolQ = Math.max(1e-8, e.cumulativeFilledQty * 1e-6);
    const extSum = matching.reduce((acc, o) => acc + num(o?.executed_quantity ?? o?.executedQuantity ?? o?.quantity), 0);
    const coverByMax = Math.abs(externallyAccountedQty - e.cumulativeFilledQty) <= tolQ;
    const coverBySum = Math.abs(extSum - e.cumulativeFilledQty) <= tolQ;
    if (coverByMax || coverBySum) {
      // Counter-audit (orden integral S4): quantity coverage alone NEVER proves
      // faithful accounting. The covering rows must also cohere with the venue
      // evidence on side, execution state, weighted average price, gross/net
      // quantities and cost — the same cumulative quantity at a different
      // price, cost or fee basis is contradictory evidence and must fail
      // closed, never be silently adopted.
      const rows = matching.filter((o) => num(o?.executed_quantity ?? o?.executedQuantity ?? o?.quantity) > 0);
      const bad = (why: string): never => {
        throw new Error(`IDCA_ADOPTION_EVIDENCE_MISMATCH: ${why} (orderKey=${orderKey}, cycle inconsistent with venue evidence — manual reconciliation required)`);
      };
      for (const o of rows) {
        const side = String(o?.side ?? "").toLowerCase();
        if (side !== "buy") bad(`covering row side='${side}'`);
        const st = String(o?.execution_status ?? o?.executionStatus ?? "").toLowerCase();
        if (st && !["filled", "partial"].includes(st)) bad(`covering row execution_status='${st}'`);
      }
      // Contraauditoría 7527495272/evidencia ChatGPT — adopción ESTRICTA: se
      // selecciona UNA fila acumulativa coherente o las filas delta exactas, y
      // cada dimensión (qty/precio/neto/gross/fees/coste) se verifica con
      // evidencia numérica finita. num() jamás convierte ausencia o NaN en
      // cero aceptable. El coste se contrasta contra gross+fee-de-coste del
      // venue vía net_value_usd — mismas qty/precio/neto con distinta comisión
      // quote o coste NO son la misma contabilidad. Cobertura ambigua o
      // máximos independientes de filas distintas → fallo cerrado.
      if (coverByMax && coverBySum && rows.length > 1) {
        bad(`ambiguous coverage: max and sum interpretations both match with ${rows.length} rows`);
      }
      const strict = (v: unknown): number => {
        if ((typeof v !== "number" && typeof v !== "string") ||
            (typeof v === "string" && !v.trim())) bad("missing numeric evidence");
        const n = Number(v);
        if (!Number.isFinite(n)) bad("non-finite numeric evidence");
        return n;
      };
      const qOf = (o: any) => strict(o?.executed_quantity ?? o?.executedQuantity ?? o?.quantity);
      const selected = coverBySum ? rows : rows.filter((o) => Math.abs(qOf(o) - e.cumulativeFilledQty) <= tolQ);
      if (selected.length === 0 || (!coverBySum && selected.length !== 1)) bad("ambiguous covering snapshot");
      let q = 0, weighted = 0, net = 0, gross = 0, fees = 0, cost = 0;
      for (const o of selected) {
        const oq = qOf(o);
        const price = strict(o?.avg_fill_price ?? o?.avgFillPrice ?? o?.price);
        const onet = strict(o?.net_base_qty ?? o?.netBaseQty);
        const ogross = strict(o?.gross_value_usd ?? o?.grossValueUsd);
        const ofees = strict(o?.fees_usd ?? o?.feesUsd);
        const ocost = strict(o?.net_value_usd ?? o?.netValueUsd);
        if (oq <= 0 || price <= 0 || onet < 0 || onet > oq + tolQ || ogross < 0 || ocost < 0) bad("invalid covering row");
        q += oq; weighted += oq * price; net += onet; gross += ogross; fees += ofees; cost += ocost;
      }
      const targetQty = strict(e.cumulativeFilledQty);
      const targetNet = strict(e.cumulativeNetFilledQty);
      const targetPrice = strict(e.averagePrice);
      const targetGross = strict(e.cumulativeGrossValueUsd);
      const targetFees = strict(e.cumulativeFeesUsd);
      const targetCostFee = strict(e.cumulativeCostBasisFeeUsd);
      const targetCost = targetGross + targetCostFee;
      if (targetCostFee < 0 || targetNet < 0 || targetNet > targetQty + tolQ || !Number.isFinite(targetCost)) bad("invalid cumulative evidence");
      if (Math.abs(q - targetQty) > tolQ ||
          Math.abs(weighted / q - targetPrice) > Math.max(1e-8, targetPrice * 1e-4) ||
          Math.abs(net - targetNet) > Math.max(1e-8, targetNet * 1e-6) ||
          Math.abs(gross - targetGross) > Math.max(0.011, targetGross * 1e-6) ||
          Math.abs(fees - targetFees) > Math.max(0.011, Math.abs(targetFees) * 1e-6) ||
          Math.abs(cost - targetCost) > Math.max(0.011, targetCost * 1e-6)) {
        bad(`covering snapshot does not match venue quantity/price/net/gross/fees/cost (rows qty=${q.toFixed(8)} net=${net.toFixed(8)} gross=${gross.toFixed(2)} fees=${fees.toFixed(4)} cost=${cost.toFixed(2)} vs venue qty=${targetQty.toFixed(8)} net=${targetNet.toFixed(8)} gross=${targetGross.toFixed(2)} fees=${targetFees.toFixed(4)} cost=${targetCost.toFixed(2)})`);
      }
      return { externallyConsumed: true, coveringRows: selected } as any;
    }
  }
  if (!exactDelta && accountedQty > previouslyAppliedQty + 1e-12) {
    // TANGO orden integral apartado 4: mixed partial fills (engine unified write
    // covering fill1, reconciler observing fill1+fill2) must be resolved EXACTLY,
    // never delegated to manual reconciliation when the evidence is verifiable.
    // Safety contract — resolution is only possible when:
    //   · exactly ONE external-writer row covers this order (writer provenance
    //     durable, not 'IdcaLiveAtomicApply' whose rows overlap the intent meta);
    //   · the row is coherent (buy side, valid execution state, gross≈executed,
    //     positive net, finite amounts);
    //   · every residual (qty, gross, fees, cost-basis fee, net) is exactly the
    //     venue cumulative minus what the intent meta applied minus what the
    //     external row accounts — subtraction arithmetic, never proportional
    //     estimation — and no residual is negative.
    // Rows without writer provenance (legacy/pre-provenance) or contradictory
    // amounts fail closed exactly as before: nothing is applied, nothing adopted.
    if (!metaAmounts) throw new Error("IDCA_LEGACY_ACCOUNTING_EVIDENCE_REQUIRED");
    const tolM = Math.max(1e-8, e.cumulativeFilledQty * 1e-6);
    const rows = matching.filter((o) => num(o?.executed_quantity ?? o?.executedQuantity ?? o?.quantity) > 0);
    const externalRows = rows.filter((o) => {
      const w = String(o?.accounting_writer ?? o?.accountingWriter ?? "");
      return w.length > 0 && w !== "IdcaLiveAtomicApply";
    });
    const unprovenanced = rows.filter((o) => !String(o?.accounting_writer ?? o?.accountingWriter ?? ""));
    if (unprovenanced.length > 0 || externalRows.length !== 1) {
      throw new Error("IDCA_LEGACY_ACCOUNTING_EVIDENCE_REQUIRED");
    }
    const x = externalRows[0];
    coveringRows = [x];
    if (String(x?.side ?? "").toLowerCase() !== "buy") throw new Error("IDCA_LEGACY_ACCOUNTING_EVIDENCE_REQUIRED");
    const xst = String(x?.execution_status ?? x?.executionStatus ?? "").toLowerCase();
    if (xst && !["filled", "partial"].includes(xst)) throw new Error("IDCA_LEGACY_ACCOUNTING_EVIDENCE_REQUIRED");
    const xGrossQty = num(x?.gross_base_qty ?? x?.grossBaseQty) || num(x?.executed_quantity ?? x?.executedQuantity ?? x?.quantity);
    const xExecQty = num(x?.executed_quantity ?? x?.executedQuantity ?? x?.quantity);
    if (Math.abs(xGrossQty - xExecQty) > tolM) throw new Error("IDCA_LEGACY_ACCOUNTING_EVIDENCE_REQUIRED");
    const xNetQty = num(x?.net_base_qty ?? x?.netBaseQty);
    const xGrossUsd = num(x?.gross_value_usd ?? x?.grossValueUsd);
    const xFeesUsd = num(x?.fees_usd ?? x?.feesUsd);
    if (!(xNetQty > 0) || !(xGrossUsd >= 0) || !(xFeesUsd >= 0)) throw new Error("IDCA_LEGACY_ACCOUNTING_EVIDENCE_REQUIRED");
    // Exact residuals by subtraction — the residual IS the aggregate of the
    // fills not yet accounted by anyone, so applying it once is exact.
    const residQty = e.cumulativeFilledQty - previouslyAppliedQty - xGrossQty;
    const residGross = e.cumulativeGrossValueUsd - metaAmounts.appliedGrossUsd - xGrossUsd;
    const residFees = e.cumulativeFeesUsd - metaAmounts.appliedFeesUsd - xFeesUsd;
    // Coste de adquisición de la fila externa: canónicamente net_value_usd =
    // gross + fee-de-coste (la fee en base reduce neto, no coste). Restar
    // xFeesUsd total asumiría que TODAS las fees son de coste — incorrecto con
    // fee en base o mixta. Sin net_value finito la cobertura es inverificable.
    const xNetValueUsd = num(x?.net_value_usd ?? x?.netValueUsd);
    if (!Number.isFinite(xNetValueUsd) || xNetValueUsd < 0) throw new Error("IDCA_LEGACY_ACCOUNTING_EVIDENCE_REQUIRED");
    const xCostFeeUsd = xNetValueUsd - xGrossUsd;
    if (xCostFeeUsd < -tolM) throw new Error("IDCA_LEGACY_ACCOUNTING_EVIDENCE_REQUIRED");
    const residCostFee = num(e.cumulativeCostBasisFeeUsd) - metaAmounts.appliedCostBasisFeeUsd - Math.max(0, xCostFeeUsd);
    const residNet = e.cumulativeNetFilledQty - metaAmounts.appliedNetQty - xNetQty;
    const resids = [residQty, residGross, residFees, residCostFee, residNet];
    if (resids.some((v) => !Number.isFinite(v) || v < -tolM)) throw new Error("IDCA_LEGACY_ACCOUNTING_EVIDENCE_REQUIRED");
    if (!(residQty > 1e-12) || !(residGross >= 0) || !(residNet >= 0)) throw new Error("IDCA_LEGACY_ACCOUNTING_EVIDENCE_REQUIRED");
    const residPrice = residGross / residQty;
    if (!Number.isFinite(residPrice) || residPrice <= 0) throw new Error("IDCA_LEGACY_ACCOUNTING_EVIDENCE_REQUIRED");
    // The residual must be consistent with the coverage gap implied by the rows.
    if (Math.abs(residQty - qtyToApply) > tolM) throw new Error("IDCA_LEGACY_ACCOUNTING_EVIDENCE_REQUIRED");
    // Verified: apply the exact residual. deltaQty is set to the residual itself
    // so the downstream scaling factor (qtyToApply / deltaQty) is exactly 1.
    e = { ...e, deltaQty: residQty, deltaGrossValueUsd: Math.max(0, residGross), deltaFeesUsd: Math.max(0, residFees),
      deltaCostBasisFeeUsd: Math.max(0, residCostFee), deltaNetQty: Math.max(0, residNet),
      averagePrice: residPrice };
  }
  if (qtyToApply <= 1e-12) return null;

  const grossValue = e.deltaQty > 0
    ? e.deltaGrossValueUsd * (qtyToApply / e.deltaQty)
    : qtyToApply * e.averagePrice;
  const feesUsd = e.deltaQty > 0 ? e.deltaFeesUsd * (qtyToApply / e.deltaQty) : 0;

  const fee = e.deltaCostBasisFeeUsd;
  const netDelta = e.deltaNetQty;
  if (typeof fee !== "number" || !Number.isFinite(fee) || fee < 0
    || typeof netDelta !== "number" || !Number.isFinite(netDelta) || netDelta < 0 || !(e.deltaQty > 0)) {
    throw new Error("IDCA_FEE_COST_BASIS_EVIDENCE_REQUIRED");
  }
  const costBasisFeeUsd = fee * qtyToApply / e.deltaQty;
  const positionQtyToApply = netDelta * qtyToApply / e.deltaQty;
  const oldQty = Math.max(0, cycleQty);
  const oldCapital = Math.max(0, num(cycle.capital_used_usd ?? cycle.capitalUsedUsd));
  const oldCostBasis = Math.max(0, num(cycle.total_cost_basis_usd ?? cycle.totalCostBasisUsd ?? cycle.capital_used_usd ?? cycle.capitalUsedUsd));
  const newQty = oldQty + positionQtyToApply;
  const newCapital = oldCapital + grossValue + costBasisFeeUsd;
  const newAvg = newQty > 0 ? newCapital / newQty : 0;
  const isBaseBuy = isInitialLike;
  // One buy count per venue order, not one count per residual fill.
  const shouldIncrementBuyCount = exactDelta ? !orderAlreadyCounted
    : isBaseBuy ? Number(cycle.buy_count ?? cycle.buyCount ?? 0) === 0
    : coveringRows.length === 0 && previouslyAppliedQty <= 1e-12;
  const newBuyCount = shouldIncrementBuyCount ? Number(cycle.buy_count ?? cycle.buyCount ?? 0) + 1 : Number(cycle.buy_count ?? cycle.buyCount ?? 0);

  const cyclePatch: Record<string, unknown> = {
    total_quantity: newQty.toFixed(8),
    capital_used_usd: newCapital.toFixed(2),
    total_cost_basis_usd: (oldCostBasis + grossValue + costBasisFeeUsd).toFixed(2),
    avg_entry_price: newAvg.toFixed(8),
    buy_count: newBuyCount,
    last_buy_at: new Date(),
    current_price: e.averagePrice.toFixed(8),
  };

  const orderRow: Record<string, unknown> = {
    order_type: isBaseBuy ? "base_buy" : "safety_buy",
    buy_index: isBaseBuy ? 1 : Math.max(1, newBuyCount),
    side: "buy",
    price: e.averagePrice.toFixed(8),
    quantity: qtyToApply.toFixed(8),
    gross_value_usd: grossValue.toFixed(2),
    fees_usd: feesUsd.toFixed(4),
    slippage_usd: "0",
    net_value_usd: (grossValue + costBasisFeeUsd).toFixed(2),
    trigger_reason: e.triggerReason,
    entry_source: isBaseBuy
      ? e.entrySource ?? (e.triggerReason === "plus_buy" ? "plus" : e.triggerReason === "recovery_buy" ? "recovery" : null)
      : null,
    human_reason: "Compra live reconciliada atómica",
    execution_status: e.terminal ? "filled" : "partial",
    executed_quantity: e.cumulativeFilledQty.toFixed(8),
    gross_base_qty: qtyToApply.toFixed(8),
    net_base_qty: positionQtyToApply.toFixed(8),
    avg_fill_price: e.averagePrice.toFixed(8),
  };
  return { cyclePatch, orderRow, qtyToApply, coveringRows };
}

/**
 * TANGO orden integral apartado 6: durable per-fill uniqueness BEYOND the
 * exchangeOrderId. A venue fill id may only ever be accounted once across ALL
 * cycles and ALL writers (atomic reconciler, engine unified write, phantom
 * recovery). Rows carry fill_ids_json (candidate migration 100); any fill
 * already claimed by another row is a scope conflict — fail closed, never
 * double-count. Rows without provenance cannot claim fills, so legacy data
 * never false-positives here.
 */
export async function assertFillIdsUniqueInTx(tx: any, fillIds: string[], context: string): Promise<void> {
  // Advisory locks in SORTED order (deadlock-free across writers): two
  // concurrent writers claiming the same fill in different transactions
  // serialize here — after lock-wait the committed row is visible and the
  // uniqueness check rejects the second claimant.
  for (const fid of [...fillIds].sort()) {
    if (!fid) continue;
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${"idca_fill:" + fid}))`);
  }
  for (const fid of fillIds) {
    if (!fid) continue;
    const rows = await tx.execute(sql`SELECT id, cycle_id FROM institutional_dca_orders WHERE fill_ids_json IS NOT NULL AND jsonb_exists(fill_ids_json::jsonb, ${fid}) LIMIT 1`);
    const hit = rows.rows?.[0];
    if (hit) throw new Error(`IDCA_FILL_ID_SCOPE_CONFLICT: fill '${fid}' already accounted in order ${hit.id} cycle ${hit.cycle_id} (${context})`);
  }
}

// ── Atomic application ──

const SKIP_TERMINAL_NOFILL = new Set(["rejected", "expired"]);

/**
 * Applies one reconciled outcome atomically. Returns applied=false with
 * alreadyApplied=true when every fill was already accounted (idempotent).
 * Throws on scope violations — callers must treat them as critical.
 */
export async function applyReconciledOutcomeAtomic(
  params: AtomicApplyParams,
  dbInstance: any = defaultDb,
): Promise<AtomicApplyResult> {
  return dbInstance.transaction(async (tx: any) => {
    // 1. Lock the intent row: serializes concurrent reconcilers of this intent.
    const intentRes = await tx.execute(sql`SELECT * FROM order_intents WHERE client_order_id=${params.clientOrderId} AND engine_owner='IDCA' FOR UPDATE`);
    const intentRow = intentRes.rows?.[0];
    if (!intentRow) throw new Error(`IDCA_INTENT_MISSING_IN_TX: ${params.clientOrderId}`);
    const meta = decodeIntentMeta(intentRow.reason);
    if (String(intentRow.pair) !== params.pair) {
      throw new Error(`IDCA_INTENT_PAIR_MISMATCH: intent=${params.clientOrderId}`);
    }
    if (String(intentRow.exchange) !== "revolutx"
      || String(intentRow.lot_id) !== String(params.cycleId) || String(intentRow.side) !== params.effect.side
      || !["live", "real"].includes(String(intentRow.execution_mode).toLowerCase())) {
      throw new Error("IDCA_ATOMIC_INTENT_SCOPE_MISMATCH");
    }
    if (intentRow.exchange_order_id != null && params.exchangeOrderId != null &&
        String(intentRow.exchange_order_id) !== String(params.exchangeOrderId)) throw new Error("IDCA_ATOMIC_INTENT_ORDER_MISMATCH");
    const priorFillIds = new Set<string>(meta.fillIds ?? []);
    let unappliedFillIds = params.newFillIds.filter(id => !priorFillIds.has(id));
    const appliedQtyPrev = Math.max(0, num(meta.appliedQty));

    // 2. Lock the cycle row: serializes accounting against other intents of the cycle.
    const cycleRes = await tx.execute(sql`SELECT * FROM institutional_dca_cycles WHERE id=${params.cycleId} FOR UPDATE`);
    const cycle = cycleRes.rows?.[0];
    if (!cycle) throw new Error(`IDCA_CYCLE_MISSING_IN_TX: cycle=${params.cycleId}`);
    // Scope validation inside the transaction: never mutate a foreign/non-live cycle.
    if (String(cycle.pair) !== params.pair) throw new Error(`IDCA_CYCLE_PAIR_MISMATCH: cycle=${params.cycleId}`);
    if (String(cycle.mode) !== "live") throw new Error(`IDCA_CYCLE_MODE_MISMATCH: cycle=${params.cycleId} mode=${cycle.mode}`);

    let quantityApplied = 0;
    let closed: boolean | undefined;
    let residualQty: number | undefined;
    let skipped: string | undefined;

    // Recompute deltas INSIDE the transaction against the locked meta so two
    // processes can never double-apply: the second one reads the committed
    // appliedQty/appliedGross/appliedFees and computes delta=0.
    let effect = params.effect;
    let feeRevision: { quoteDelta: number; baseDelta: number; fees: number; costBasisFee?: number; netQty?: number } | null = null;
    let feeRevisionFullyApplied = false;
    let feeRevisionEvidenceIds: number[] = [];
    type FeeTarget = {fees:number; costBasisFee?:number; netQty?:number};
    type PendingComponent = {id:number; kind:"quote"|"base"};
    type PendingRevision = {target:FeeTarget; refs:PendingComponent[]};
    const keyOf = (t: FeeTarget) => JSON.stringify([t.fees.toFixed(8),t.costBasisFee?.toFixed(8) ?? null,t.netQty?.toFixed(8) ?? null]);
    let pendingRevision: PendingRevision | null = meta.pendingFeeRevision ?? null;
    let settledPriorRevision = false;
    const history: string[] = Array.isArray(meta.feeRevisionHistory) ? [...meta.feeRevisionHistory] : [];
    // Import each externally confirmed component exactly once from durable rows.
    // The intent and cycle locks are already held. Missing/foreign metadata is
    // uncertainty, never grounds for guessing a new fee delta.
    if (!pendingRevision && Array.isArray(meta.pendingFeeAdjustmentIds) && meta.pendingFeeAdjustmentIds.length) {
      throw new Error("IDCA_LEGACY_PENDING_FEE_REVISION_REQUIRES_RECONCILIATION");
    }
    const advanceComponent = (kind:"quote"|"base", target:FeeTarget) => {
      if (kind === "quote") {
        if (effect.side === "buy") meta.appliedCostBasisFeeUsd = target.costBasisFee;
        else meta.appliedFeesUsd = target.fees;
      } else meta.appliedNetQty = target.netQty;
    };
    if (pendingRevision) {
      const remaining: PendingComponent[] = [];
      for (const ref of pendingRevision.refs) {
        const row = (await tx.execute(sql`SELECT * FROM institutional_dca_accounting_adjustments
          WHERE id=${ref.id} AND cycle_id=${params.cycleId} AND client_order_id=${params.clientOrderId} FOR UPDATE`)).rows?.[0];
        if (!row || String(row.exchange_order_id) !== String(params.exchangeOrderId ?? params.clientOrderId)) throw new Error("IDCA_PENDING_FEE_SCOPE_CONFLICT");
        if (row.evidence_status === "confirmed") advanceComponent(ref.kind,pendingRevision.target);
        else if (["pending_review","pending_conversion"].includes(row.evidence_status)) remaining.push(ref);
        else throw new Error("IDCA_PENDING_FEE_REVISION_STATE_CONFLICT");
      }
      if (!remaining.length) {
        meta.appliedFeesUsd = pendingRevision.target.fees;
        pendingRevision = null; settledPriorRevision = true;
      } else pendingRevision = {...pendingRevision,refs:remaining};
      meta.pendingFeeRevision = pendingRevision;
      meta.pendingFeeAdjustmentIds = pendingRevision?.refs.map(x=>x.id) ?? [];
    }
    // Never mix a new position delta with an unresolved fee adjustment.
    // The durable intent remains recoverable and is not resubmitted.
    if (pendingRevision && params.effect.cumulativeFilledQty > appliedQtyPrev + 1e-12) {
      throw new Error("IDCA_FEE_REVISION_PENDING_BEFORE_NEW_FILL");
    }
    if (params.effect.side === "sell") {
      const se = params.effect as AtomicSellInput;
      const deltaQty = Math.max(0, se.cumulativeFilledQty - appliedQtyPrev);
      const deltaGross = Math.max(0, se.cumulativeGrossValueUsd - num(meta.appliedGrossUsd));
      const deltaFees = Math.max(0, se.cumulativeFeesUsd - num(meta.appliedFeesUsd));
      effect = { ...se, deltaQty, deltaGrossValueUsd: deltaGross, deltaFeesUsd: deltaFees, averagePrice: deltaQty > 1e-12 && deltaGross > 0 ? deltaGross / deltaQty : se.averagePrice };
      const rawFeeDelta = se.cumulativeFeesUsd - num(meta.appliedFeesUsd);
      // Late fee correction / rebate on an already-applied sell: no quantity
      // moved, only the fee changed. It goes to the durable ledger, never lost.
      if (appliedQtyPrev > 0 && Math.abs(se.cumulativeFilledQty - appliedQtyPrev) <= 1e-12
        && Math.abs(se.cumulativeGrossValueUsd - num(meta.appliedGrossUsd)) <= 1e-10 && (Math.abs(rawFeeDelta) > 1e-10 || pendingRevision != null)) {
        feeRevision = { quoteDelta: rawFeeDelta, baseDelta: 0, fees: se.cumulativeFeesUsd };
      }
    }
    if (effect.side === "buy" && effect.cumulativeFilledQty > 0) {
      const be = effect as AtomicBuyInput;
      const cumulativeFee = be.cumulativeCostBasisFeeUsd;
      if (typeof cumulativeFee !== "number" || !Number.isFinite(cumulativeFee) || cumulativeFee < 0) throw new Error("IDCA_FEE_COST_BASIS_EVIDENCE_REQUIRED");
      if (appliedQtyPrev > 0 && (!Number.isFinite(meta.appliedCostBasisFeeUsd) || !Number.isFinite(meta.appliedNetQty))) throw new Error("IDCA_LEGACY_FEE_EVIDENCE_REQUIRED");
      const deltaQty = be.cumulativeFilledQty - appliedQtyPrev;
      const deltaGross = be.cumulativeGrossValueUsd - num(meta.appliedGrossUsd);
      const deltaFee = be.cumulativeFeesUsd - num(meta.appliedFeesUsd);
      const deltaCostFee = cumulativeFee - num(meta.appliedCostBasisFeeUsd);
      const deltaNet = be.cumulativeNetFilledQty - num(meta.appliedNetQty);
      if ([deltaQty, deltaGross, deltaFee, deltaCostFee, deltaNet].some(v => !Number.isFinite(v))) throw new Error("IDCA_CUMULATIVE_ACCOUNTING_REVISION_REQUIRED");
      const feeOnly = Math.abs(deltaQty) <= 1e-12 && Math.abs(deltaGross) <= 1e-10
        && ([deltaFee, deltaCostFee, deltaNet].some(v => Math.abs(v) > 1e-10) || pendingRevision != null);
      if (feeOnly) {
        // Late fee / rebate on already-applied quantity: durable ledger adjustment.
        feeRevision = { quoteDelta: deltaCostFee, baseDelta: deltaNet, fees: be.cumulativeFeesUsd, costBasisFee: cumulativeFee, netQty: be.cumulativeNetFilledQty };
      } else {
        if ([deltaQty, deltaGross, deltaFee, deltaCostFee, deltaNet].some(v => v < -1e-10)) throw new Error("IDCA_CUMULATIVE_ACCOUNTING_REVISION_REQUIRED");
        if (deltaQty <= 1e-12 && Math.abs(deltaGross) > 1e-10) throw new Error("IDCA_FEE_ADJUSTMENT_LEDGER_REQUIRED");
      }
      effect = { ...be, deltaQty: Math.max(0, deltaQty), deltaGrossValueUsd: Math.max(0, deltaGross), deltaFeesUsd: Math.max(0, deltaFee),
        deltaCostBasisFeeUsd: Math.max(0, deltaCostFee), deltaNetQty: Math.max(0, deltaNet),
        averagePrice: deltaQty > 1e-12 ? deltaGross / deltaQty : be.averagePrice };
    }
    const hasNewFills = unappliedFillIds.length > 0 && (effect.side === "sell" ? effect.deltaQty > 1e-12 : true);

    // A positive newly accounted quantity needs real individual identities.
    // Fee-only revisions do not introduce new fills.
    if (!feeRevision && effect.deltaQty > 1e-12 && ["partial","filled"].includes(params.newStatus) &&
        !(params.validationIssues?.length) && effect.cumulativeFilledQty > appliedQtyPrev + 1e-12) {
      unappliedFillIds = normalizeVerifiedIds(unappliedFillIds);
    }
    if (feeRevision) {
      // Without the ledger table the revision cannot be recorded: fail closed.
      if (!(await ledgerTableExists(tx))) throw new Error("IDCA_FEE_ADJUSTMENT_LEDGER_REQUIRED");
      const [baseAsset, quoteAsset] = params.pair.toUpperCase().split("/");
      const orderKey = params.exchangeOrderId ?? params.clientOrderId;
      // The intent row is locked and the applied marks advance in this same
      // transaction, so a replay computes a zero delta and never reaches here:
      // the sequence number only has to make each real revision unique.
      // Contraauditoría 7521061075 B2 — evidence id DETERMINISTA (sin contador):
      // el replay mientras el ajuste sigue pendiente deduplica sobre la misma
      // fila en lugar de insertar duplicados. El acumulado en el id distingue
      // revisiones distintas; mismo id con importe distinto es evidencia
      // contradictoria y el propio ledger falla cerrado.
      const target: FeeTarget = {fees:feeRevision.fees,costBasisFee:feeRevision.costBasisFee,netQty:feeRevision.netQty};
      const snapshotKey = keyOf(target);
      // A repeated historical snapshot is not a newer venue revision.
      // Without a verified venue sequence we cannot distinguish it from a
      // genuine return to that amount (rebate): fail closed on ambiguity.
      if (meta.lastFeeRevisionKey && snapshotKey !== meta.lastFeeRevisionKey && history.includes(snapshotKey)) {
        throw new Error("IDCA_FEE_REVISION_STALE_OR_AMBIGUOUS");
      }
      if (!history.includes(snapshotKey)) history.push(snapshotKey);
      meta.lastFeeRevisionKey = snapshotKey;
      const common = { cycleId: params.cycleId, pair: params.pair, exchangeOrderId: orderKey, clientOrderId: params.clientOrderId,
        source: "reconciler_cumulative_fee_revision", evidence: { feeEvidence: params.feeEvidence ?? [], fillIds: params.mergedFillIds } };
      let quoteAdj: { applied: boolean; evidenceStatus: string; adjustmentId: number } | null = null;
      let baseAdj: { applied: boolean; evidenceStatus: string; adjustmentId: number } | null = null;
      if (Math.abs(feeRevision.quoteDelta) > 1e-10) {
        quoteAdj = await recordAccountingAdjustmentInTx(tx, { ...common, evidenceId: `feerev:${params.clientOrderId}:quote:${(feeRevision.costBasisFee ?? feeRevision.fees).toFixed(8)}:${feeRevision.quoteDelta.toFixed(8)}`,
          adjustmentType: feeRevision.quoteDelta > 0 ? "late_fee" : "rebate", feeAsset: quoteAsset, amount: feeRevision.quoteDelta });
      }
      if (Math.abs(feeRevision.baseDelta) > 1e-10) {
        baseAdj = await recordAccountingAdjustmentInTx(tx, { ...common, evidenceId: `feerev:${params.clientOrderId}:base:${(feeRevision.netQty ?? 0).toFixed(8)}:${feeRevision.baseDelta.toFixed(8)}`,
          adjustmentType: "fee_correction", feeAsset: baseAsset, amount: -feeRevision.baseDelta });
      }
      // Separación efectiva observada/registrada/pendiente/aplicada: los
      // marcadores de contabilidad aplicada SOLO avanzan cuando TODOS los
      // ajustes registrados están aplicados contablemente. Un ajuste pendiente
      // (review/conversion) queda durable en el ledger, la marca no avanza y el
      // siguiente reconcile lo reintenta: dedup no-op hasta que se confirme, y
      // entonces (duplicate con applied=true) los marcadores avanzan exactos.
      const refs: PendingComponent[] = [];
      let cancelledPending = false;
      for (const [kind, result] of [["quote",quoteAdj],["base",baseAdj]] as const) {
        if (result?.evidenceStatus === "superseded") throw new Error("IDCA_FEE_REVISION_STALE_OR_AMBIGUOUS");
        if (result?.applied) advanceComponent(kind,target);
        else if (result) refs.push({id:result.adjustmentId,kind});
        else {
          // A newer verified cumulative snapshot can cancel a pending
          // component by returning it to its currently applied value.
          // There is no nonzero adjustment to insert in this case.
          for (const old of pendingRevision?.refs.filter(x=>x.kind===kind) ?? []) {
            cancelledPending = true;
            await tx.execute(sql`UPDATE institutional_dca_accounting_adjustments SET evidence_status='superseded',
              pending_reason='superseded_by_zero_delta_revision'
              WHERE id=${old.id} AND cycle_id=${params.cycleId} AND client_order_id=${params.clientOrderId}
              AND evidence_status IN ('pending_review','pending_conversion') AND applied_at IS NULL`);
          }
        }
      }
      feeRevisionFullyApplied = refs.length === 0;
      feeRevisionEvidenceIds = refs.map(x=>x.id);
      pendingRevision = refs.length ? {target,refs} : null;
      meta.pendingFeeRevision = pendingRevision;
      // Cancellation is a ledger transition too. Recompute persisted flags
      // from current evidence, never keep uncertainty solely from history.
      if(cancelledPending && feeRevisionFullyApplied) await applyCanonicalRebuild(tx,params.cycleId,{
        writer:"accounting_adjustment_ledger",extra:{cancelledPendingRevision:true}
      });
      skipped = feeRevisionFullyApplied ? "fee_revision_recorded_in_ledger" : "fee_revision_pending";
    } else if (!hasNewFills && !(effect.side === "buy" && num((effect as AtomicBuyInput).cumulativeFilledQty) > appliedQtyPrev)) {
      skipped = settledPriorRevision ? "fee_revision_recorded_in_ledger" : "no_new_fills";
    } else if (effect.side === "sell" && cycle.status === "closed") {
      skipped = "cycle_already_closed";
    } else {
      const orderKey = params.exchangeOrderId ?? params.clientOrderId;
      let computation: SellComputation | BuyComputation | null = null;
      if (effect.side === "sell") {
        computation = computeSellApplication(cycle, effect as AtomicSellInput);
      } else {
        const ordersRes = await tx.execute(sql`SELECT * FROM institutional_dca_orders WHERE cycle_id=${params.cycleId}`);
        const rows=ordersRes.rows ?? [];
        // Production reconcileIntent supplies the complete individual venue
        // evidence. Use the durable disjoint union rather than max(orderQty),
        // which cannot describe engine+atomic partials across several rows.
        if (effect.cumulativeFilledQty > appliedQtyPrev + 1e-12 && params.feeEvidence?.length) {
          const total=summarizeVerifiedBuyFills(params.pair,params.feeEvidence,params.mergedFillIds);
          const be=effect as AtomicBuyInput;
          const same=(a:number,b:number|undefined,t:number)=>typeof b==="number"&&Number.isFinite(b)&&Math.abs(a-b)<=Math.max(t,Math.abs(a)*1e-8);
          if (!same(total.grossQty,be.cumulativeFilledQty,1e-8)||!same(total.netQty,be.cumulativeNetFilledQty,1e-8)
            ||!same(total.grossUsd,be.cumulativeGrossValueUsd,.011)||!same(total.feesUsd,be.cumulativeFeesUsd,.00011)
            ||!same(total.costBasisFeeUsd,be.cumulativeCostBasisFeeUsd,.011)) throw new Error("IDCA_ADOPTION_EVIDENCE_MISMATCH: cumulative fill evidence");
          const matching=rows.filter((o:any)=>String(o.exchange_order_id ?? "")===orderKey && ["filled","partial"].includes(String(o.execution_status)));
          // No unidentified legacy partial can claim a subset by arithmetic.
          if (matching.some((o:any)=>o.fill_ids_json==null)) {
            const fullSingle=matching.length===1 && same(Number(matching[0].gross_base_qty ?? matching[0].quantity),total.grossQty,1e-8);
            if(!fullSingle) throw new Error("IDCA_ADOPTION_EVIDENCE_MISMATCH: IDCA_LEGACY_ACCOUNTING_EVIDENCE_REQUIRED");
          }
          let partition: ReturnType<typeof partitionBuyCoverage>;
          try {partition=partitionBuyCoverage(params.pair,matching,params.feeEvidence,params.mergedFillIds,[...priorFillIds],true);}
          catch(e:any){throw new Error("IDCA_ADOPTION_EVIDENCE_MISMATCH: "+String(e.message));}
          if (appliedQtyPrev>1e-12) {
            if(!priorFillIds.size)throw new Error("IDCA_LEGACY_ACCOUNTING_EVIDENCE_REQUIRED");
            const prior=summarizeVerifiedBuyFills(params.pair,params.feeEvidence,[...priorFillIds]);
            if(!same(prior.grossQty,appliedQtyPrev,1e-8)||!same(prior.grossUsd,Number(meta.appliedGrossUsd),.011)
              ||!same(prior.netQty,Number(meta.appliedNetQty),1e-8)||!same(prior.costBasisFeeUsd,Number(meta.appliedCostBasisFeeUsd),.011)) {
              throw new Error("IDCA_FILL_CONFLICT: prior markers contradict venue evidence");
            }
          }
          if(!partition.remainingIds.length){
            computation={externallyConsumed:true,coveringRows:matching} as BuyComputation;
          }else{
            const delta=summarizeVerifiedBuyFills(params.pair,params.feeEvidence,partition.remainingIds);
            unappliedFillIds=delta.fillIds;
            computation=computeBuyApplication(cycle,[],be,0,orderKey,undefined,delta,matching.length>0);
            if(computation) (computation as BuyComputation).coveringRows=matching;
          }
        } else {
          computation = computeBuyApplication(cycle, rows, effect as AtomicBuyInput, appliedQtyPrev, orderKey,
            { appliedGrossUsd: num(meta.appliedGrossUsd), appliedFeesUsd: num(meta.appliedFeesUsd),
              appliedCostBasisFeeUsd: num(meta.appliedCostBasisFeeUsd), appliedNetQty: num(meta.appliedNetQty) });
        }
      }

      let externallyConsumed = false;
      const isAdoption = effect.side === "buy" && (computation as BuyComputation | null)?.externallyConsumed === true;
      const covering = effect.side === "buy" ? (computation as BuyComputation | null)?.coveringRows ?? [] : [];
      if (covering.length) {
        if (!params.exchangeOrderId || !params.feeEvidence?.length) throw new Error("IDCA_LEGACY_ACCOUNTING_EVIDENCE_REQUIRED: individual venue evidence absent");
        // Selected covering rows only. Include previous atomic rows to prove
        // earlier intent markers, not merely a scope match.
        const scopeRows = (await tx.execute(sql`SELECT * FROM institutional_dca_orders
          WHERE cycle_id=${params.cycleId} AND exchange_order_id=${params.exchangeOrderId}
            AND side='buy' AND execution_status IN ('filled','partial')`)).rows ?? [];
        const selected = isAdoption ? covering : scopeRows;
        // Ambiguous additional accounting rows cannot receive the same ids.
        if (isAdoption && selected.length !== scopeRows.length) throw new Error("IDCA_ADOPTION_EVIDENCE_MISMATCH: unselected covering rows");
        const part = partitionBuyCoverage(params.pair, selected, params.feeEvidence,
          params.mergedFillIds, [...priorFillIds], isAdoption);
        const all = normalizeVerifiedIds(params.mergedFillIds);
        for (const fid of all) await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${"idca_fill:" + fid}))`);
        for (const assignment of part.assignments) {
          for (const fid of assignment.ids) {
            const hits = (await tx.execute(sql`SELECT id,cycle_id,exchange_order_id FROM institutional_dca_orders
              WHERE fill_ids_json IS NOT NULL AND jsonb_exists(fill_ids_json::jsonb,${fid})`)).rows ?? [];
            if (hits.some((hit: any) => Number(hit.id) !== assignment.rowId ||
                Number(hit.cycle_id) !== params.cycleId || String(hit.exchange_order_id) !== params.exchangeOrderId)) {
              throw new Error(`IDCA_FILL_ID_SCOPE_CONFLICT: adoption ${fid}`);
            }
          }
          if (assignment.needsStamp) {
            await tx.execute(sql`UPDATE institutional_dca_orders SET fill_ids_json=${JSON.stringify(assignment.ids)}
              WHERE id=${assignment.rowId} AND cycle_id=${params.cycleId} AND fill_ids_json IS NULL`);
          }
        }
        if (isAdoption && part.remainingIds.length) throw new Error("IDCA_ADOPTION_EVIDENCE_MISMATCH: incomplete fill coverage");
        if (!isAdoption) {
          unappliedFillIds = normalizeVerifiedIds(part.remainingIds);
          const d = summarizeVerifiedBuyFills(params.pair,params.feeEvidence,unappliedFillIds);
          assertBuyRowMatchesEvidence((computation as BuyComputation).orderRow,d);
        }
      }
      if (isAdoption) {
        if (!covering.length) throw new Error("IDCA_ADOPTION_EVIDENCE_MISMATCH: no covering rows");
        externallyConsumed = true;
        computation = null;
        skipped = "externally_consumed_adopted";
      }
      if (computation) {
        // 3. Insert the accounting order row — but first enforce durable
        // per-fill uniqueness: the fills this row will claim must be unclaimed
        // everywhere. Replay never reaches here (unappliedFillIds empty).
        unappliedFillIds = normalizeVerifiedIds(unappliedFillIds);
        if (effect.side === "buy" && params.feeEvidence?.length) {
          assertBuyRowMatchesEvidence(computation.orderRow,
            summarizeVerifiedBuyFills(params.pair, params.feeEvidence, unappliedFillIds));
        }
        await assertFillIdsUniqueInTx(tx, unappliedFillIds, `atomic_apply ${params.clientOrderId}`);
        const o = computation.orderRow;
        await tx.execute(sql`INSERT INTO institutional_dca_orders
          (cycle_id, pair, mode, order_type, buy_index, side, price, quantity, gross_value_usd, fees_usd, slippage_usd, net_value_usd, trigger_reason, entry_source, exchange_order_id, human_reason, execution_status, executed_quantity, gross_base_qty, net_base_qty, avg_fill_price, fee_source, fill_ids_json, accounting_writer)
          VALUES (${params.cycleId}, ${params.pair}, 'live', ${o.order_type ?? effect.orderType}, ${o.buy_index ?? null}, ${o.side}, ${o.price}, ${o.quantity}, ${o.gross_value_usd}, ${o.fees_usd}, ${o.slippage_usd ?? "0"}, ${o.net_value_usd}, ${o.trigger_reason}, ${o.entry_source ?? null}, ${params.exchangeOrderId}, ${o.human_reason ?? null}, ${o.execution_status ?? "filled"}, ${o.executed_quantity ?? null}, ${o.gross_base_qty ?? null}, ${o.net_base_qty ?? null}, ${o.avg_fill_price ?? null}, ${params.feeSource === "venue" ? "exchange_api" : params.feeSource === "estimated_preset" ? "inferred_from_default_pct" : null}, ${JSON.stringify(unappliedFillIds)}, 'IdcaLiveAtomicApply')`);

        // 4. Update the cycle with the computed patch.
        const p = computation.cyclePatch;
        await tx.execute(sql`UPDATE institutional_dca_cycles SET
          status = COALESCE(${p.status ?? null}, status),
          close_reason = COALESCE(${p.close_reason ?? null}, close_reason),
          total_quantity = ${p.total_quantity},
          capital_used_usd = ${p.capital_used_usd},
          total_cost_basis_usd = COALESCE(${p.total_cost_basis_usd ?? null}, total_cost_basis_usd),
          avg_entry_price = COALESCE(${p.avg_entry_price ?? null}, avg_entry_price),
          buy_count = COALESCE(${p.buy_count ?? null}, buy_count),
          last_buy_at = COALESCE(${p.last_buy_at ?? null}, last_buy_at),
          realized_cost_basis_usd = COALESCE(${p.realized_cost_basis_usd ?? null}, realized_cost_basis_usd),
          realized_pnl_usd = COALESCE(${p.realized_pnl_usd ?? null}, realized_pnl_usd),
          unrealized_pnl_usd = COALESCE(${p.unrealized_pnl_usd ?? null}, unrealized_pnl_usd),
          unrealized_pnl_pct = COALESCE(${p.unrealized_pnl_pct ?? null}, unrealized_pnl_pct),
          partial_sell_count = COALESCE(${p.partial_sell_count ?? null}, partial_sell_count),
          last_partial_sell_at = COALESCE(${p.last_partial_sell_at ?? null}, last_partial_sell_at),
          current_price = COALESCE(${p.current_price ?? null}, current_price),
          closed_at = COALESCE(${p.closed_at ?? null}, closed_at),
          updated_at = NOW()
          WHERE id=${params.cycleId}`);
        quantityApplied = effect.side === "sell" ? (computation as SellComputation).quantitySold : (computation as BuyComputation).qtyToApply;
        closed = effect.side === "sell" ? (computation as SellComputation).closed : undefined;
        residualQty = effect.side === "sell" ? (computation as SellComputation).residualQty : undefined;
      } else if (!externallyConsumed) {
        skipped = "nothing_to_apply";
      }
    }

    // TANGO-6 §3: resultado durable EXPLÍCITO incluso en replay. Cuando no hay
    // fills nuevos que aplicar, closed/residualQty NO quedan indefinidos: se
    // derivan de la fila de ciclo bloqueada dentro de esta transacción. Una
    // re-conciliación de venta parcial terminal jamás se interpreta como cierre.
    if (effect.side === "sell" && closed === undefined) {
      const settlement = resolveDurableSellSettlement(cycle.total_quantity, cycle.status, appliedQtyPrev, false);
      if (settlement.kind !== "indeterminate") {
        closed = settlement.closed;
        residualQty = settlement.residualQty;
      }
    }

    // 5. Update intent meta in the SAME transaction. INVARIANTE CRITICA:
    // fillIds/appliedQty solo avanzan cuando hubo aplicacion contable real en
    // ESTA transaccion. Los fills observados pero no aplicados (validacion
    // fallida, estado incierto, nada que aplicar) NO se marcan: en la proxima
    // reconciliacion vuelven a ser "nuevos" y se contabilizan exactamente una
    // vez cuando la evidencia sea valida. Jamas se pierde un fill ni se
    // contabiliza dos veces.
    // externallyConsumed is scoped per-invocation of the buy branch above.
    const externallyConsumedBuy = skipped === "externally_consumed_adopted" && effect.side === "buy";
    const appliedNow = quantityApplied > 0 || externallyConsumedBuy;
    let newAppliedQty = appliedQtyPrev;
    let newAppliedGross = num(meta.appliedGrossUsd);
    let newAppliedFees = num(meta.appliedFeesUsd);
    if (appliedNow) {
      if (effect.side === "buy") {
        // La compra se aplica siempre con catch-up completo al acumulado.
        newAppliedQty = Math.max(appliedQtyPrev, num((effect as AtomicBuyInput).cumulativeFilledQty));
        newAppliedGross = Math.max(newAppliedGross, num((effect as AtomicBuyInput).cumulativeGrossValueUsd));
        newAppliedFees = Math.max(newAppliedFees, num((effect as AtomicBuyInput).cumulativeFeesUsd));
      } else {
        // Venta: avance por lo efectivamente aplicado; si la aplicacion fue
        // parcial (cap de tenencia del ciclo), gross/fees avanzan en la
        // misma proporcion para no inflar los acumulados.
        const se = effect as AtomicSellInput;
        const frac = se.deltaQty > 1e-12 ? Math.min(1, quantityApplied / se.deltaQty) : 1;
        newAppliedQty = appliedQtyPrev + quantityApplied;
        newAppliedGross = newAppliedGross + se.deltaGrossValueUsd * frac;
        newAppliedFees = newAppliedFees + se.deltaFeesUsd * frac;
      }
    }
    // The ledger now durably holds the fee delta: advance the applied marks so
    // the same revision is never recorded or applied twice — pero SOLO cuando
    // el ajuste está APLICADO contablemente. Pendiente → marcadores quietos.
    const feeMarksAdvance = feeRevision != null && feeRevisionFullyApplied;
    if (feeMarksAdvance) newAppliedFees = feeRevision!.fees;
    if (appliedNow) {
      const initialKey=keyOf(effect.side === "buy" ? {
        fees:effect.cumulativeFeesUsd,costBasisFee:effect.cumulativeCostBasisFeeUsd,netQty:effect.cumulativeNetFilledQty
      } : {fees:effect.cumulativeFeesUsd});
      if (!history.includes(initialKey)) history.push(initialKey);
      meta.lastFeeRevisionKey=initialKey;
    }
    const newMeta = {
      ...meta,
      feeRevisionHistory:history,
      pendingFeeRevision:pendingRevision,
      fillIds: appliedNow ? params.mergedFillIds : [...priorFillIds],
      appliedQty: newAppliedQty,
      appliedGrossUsd: newAppliedGross,
      appliedFeesUsd: newAppliedFees,
      appliedCostBasisFeeUsd: feeMarksAdvance && feeRevision?.costBasisFee != null ? feeRevision.costBasisFee : (appliedNow && effect.side === "buy" ? effect.cumulativeCostBasisFeeUsd : meta.appliedCostBasisFeeUsd),
      appliedNetQty: feeMarksAdvance && feeRevision?.netQty != null ? feeRevision.netQty : (appliedNow && effect.side === "buy" ? effect.cumulativeNetFilledQty : meta.appliedNetQty),
      // Evidencia pendiente durable y explícita: ajustes registrados aún no
      // aplicados. Se limpia cuando la revisión queda confirmada y aplicada.
      ...(feeRevision && !feeRevisionFullyApplied ? { pendingFeeAdjustmentIds: feeRevisionEvidenceIds } : {}),
      ...(feeRevisionFullyApplied ? { pendingFeeAdjustmentIds: [] } : {}),
      observedFeeEvidence: params.feeEvidence ?? [],
      appliedFeeEvidence: appliedNow ? [...(meta.appliedFeeEvidence ?? []), ...(params.feeEvidence ?? []).filter(e => !priorFillIds.has(e.id))] : meta.appliedFeeEvidence ?? [],
      accountingValidationIssues: params.validationIssues ?? [],
      ...(params.dustRemainderQty != null && params.dustRemainderQty > 0 ? { dustRemainderQty: params.dustRemainderQty } : {}),
      applied: params.terminal && !pendingRevision && !(params.validationIssues?.length)
        && ((["rejected", "expired"].includes(params.newStatus) && !(Number(params.fillVolume) > 0))
          || (Number(params.fillVolume) > 0 && newAppliedQty >= Number(params.fillVolume) - 1e-12)),
    };
    await tx.execute(sql`UPDATE order_intents SET status=${params.newStatus}, exchange_order_id=COALESCE(${params.exchangeOrderId}, exchange_order_id), reason=${encodeIntentMeta(newMeta)}, fill_price=${params.fillPrice}, fill_volume=${params.fillVolume}, fee_usd=${params.feeUsd}, updated_at=NOW() WHERE client_order_id=${params.clientOrderId} AND engine_owner='IDCA'`);

    return {
      applied: quantityApplied > 0,
      alreadyApplied: skipped === "no_new_fills" || skipped === "nothing_to_apply" || skipped === "fee_revision_recorded_in_ledger" || skipped === "externally_consumed_adopted",
      skippedReason: skipped,
      quantityApplied,
      sellSettlement: effect.side === "sell"
        ? resolveDurableSellSettlement(quantityApplied > 0 ? residualQty : cycle.total_quantity,
            quantityApplied > 0 ? (closed ? "closed" : cycle.status) : cycle.status,
            newAppliedQty, quantityApplied > 0)
        : undefined,
      closed,
      residualQty,
    };
  });
}
