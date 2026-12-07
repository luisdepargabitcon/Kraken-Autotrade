import fs from 'node:fs';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { venueFeeSources } from './venue-fee-proposal.mts';

export const rawOriginals = new Map<string, string>();
export const originals = new Map<string, string>();
export const proposals = new Map<string, string>();
for (const file of ['server/services/institutionalDca/IdcaLiveAtomicApply.ts', 'server/services/institutionalDca/IdcaLiveOrderReconciler.ts']) {
  const raw = fs.readFileSync(file, 'utf8');
  const text = raw.replaceAll('\r\n', '\n');
  rawOriginals.set(file, raw); originals.set(file, text); proposals.set(file, text);
}
rawOriginals.set(venueFeeSources.file, venueFeeSources.before);
originals.set(venueFeeSources.file, venueFeeSources.before.replaceAll('\r\n', '\n'));
proposals.set(venueFeeSources.file, venueFeeSources.after);
const atomic = 'server/services/institutionalDca/IdcaLiveAtomicApply.ts';
const reconcile = 'server/services/institutionalDca/IdcaLiveOrderReconciler.ts';
function put(file: string, old: string, next: string) {
  const source = proposals.get(file)!;
  assert.equal(source.split(old).length, 2, `${file}: ${old}`);
  proposals.set(file, source.replace(old, next));
}
put(atomic, 'export interface AtomicBuyInput {\n  side: "buy";', `export interface AtomicBuyInput {
  side: "buy";
  cumulativeCostBasisFeeUsd?: number;
  deltaCostBasisFeeUsd?: number;
  deltaNetQty?: number;`);
put(atomic, '  effect: AtomicSellInput | AtomicBuyInput;', '  effect: AtomicSellInput | AtomicBuyInput;\n  feeEvidence?: any[];\n  validationIssues?: string[];');
put(atomic, '  if (qtyToApply <= 1e-12) return null;', '  if (accountedQty > previouslyAppliedQty + 1e-12) throw new Error("IDCA_LEGACY_ACCOUNTING_EVIDENCE_REQUIRED");\n  if (qtyToApply <= 1e-12) return null;');
put(atomic, '  const positionQtyToApply = qtyToApply * netRatio;', `  const fee = e.deltaCostBasisFeeUsd;
  const netDelta = e.deltaNetQty;
  if (typeof fee !== "number" || !Number.isFinite(fee) || fee < 0
    || typeof netDelta !== "number" || !Number.isFinite(netDelta) || netDelta < 0 || !(e.deltaQty > 0)) {
    throw new Error("IDCA_FEE_COST_BASIS_EVIDENCE_REQUIRED");
  }
  const costBasisFeeUsd = fee * qtyToApply / e.deltaQty;
  const positionQtyToApply = netDelta * qtyToApply / e.deltaQty;`);
put(atomic, '  const newCapital = oldCapital + grossValue;', '  const newCapital = oldCapital + grossValue + costBasisFeeUsd;');
put(atomic, '    total_cost_basis_usd: (oldCostBasis + grossValue).toFixed(2),', '    total_cost_basis_usd: (oldCostBasis + grossValue + costBasisFeeUsd).toFixed(2),');
put(atomic, '    gross_value_usd: Math.max(0, grossValue - feesUsd).toFixed(2),', '    gross_value_usd: grossValue.toFixed(2),');
put(atomic, '    net_value_usd: grossValue.toFixed(2),', '    net_value_usd: (grossValue + costBasisFeeUsd).toFixed(2),');
put(atomic, '    const meta = decodeIntentMeta(intentRow.reason);', `    const meta = decodeIntentMeta(intentRow.reason);
    if (String(intentRow.exchange) !== "revolutx" || String(intentRow.pair) !== params.pair
      || String(intentRow.lot_id) !== String(params.cycleId) || String(intentRow.side) !== params.effect.side
      || !["live", "real"].includes(String(intentRow.execution_mode).toLowerCase())) {
      throw new Error("IDCA_ATOMIC_INTENT_SCOPE_MISMATCH");
    }`);
put(atomic, '    const hasNewFills = unappliedFillIds.length > 0', `    if (effect.side === "buy" && effect.cumulativeFilledQty > 0) {
      const be = effect as AtomicBuyInput;
      const cumulativeFee = be.cumulativeCostBasisFeeUsd;
      if (typeof cumulativeFee !== "number" || !Number.isFinite(cumulativeFee) || cumulativeFee < 0) throw new Error("IDCA_FEE_COST_BASIS_EVIDENCE_REQUIRED");
      if (appliedQtyPrev > 0 && (!Number.isFinite(meta.appliedCostBasisFeeUsd) || !Number.isFinite(meta.appliedNetQty))) throw new Error("IDCA_LEGACY_FEE_EVIDENCE_REQUIRED");
      const deltaQty = be.cumulativeFilledQty - appliedQtyPrev;
      const deltaGross = be.cumulativeGrossValueUsd - num(meta.appliedGrossUsd);
      const deltaFee = be.cumulativeFeesUsd - num(meta.appliedFeesUsd);
      const deltaCostFee = cumulativeFee - num(meta.appliedCostBasisFeeUsd);
      const deltaNet = be.cumulativeNetFilledQty - num(meta.appliedNetQty);
      if ([deltaQty, deltaGross, deltaFee, deltaCostFee, deltaNet].some(v => !Number.isFinite(v) || v < -1e-10)) throw new Error("IDCA_CUMULATIVE_ACCOUNTING_REVISION_REQUIRED");
      if (deltaQty <= 1e-12 && [deltaGross, deltaFee, deltaCostFee, deltaNet].some(v => Math.abs(v) > 1e-10)) throw new Error("IDCA_FEE_ADJUSTMENT_LEDGER_REQUIRED");
      effect = { ...be, deltaQty: Math.max(0, deltaQty), deltaGrossValueUsd: Math.max(0, deltaGross), deltaFeesUsd: Math.max(0, deltaFee),
        deltaCostBasisFeeUsd: Math.max(0, deltaCostFee), deltaNetQty: Math.max(0, deltaNet),
        averagePrice: deltaQty > 1e-12 ? deltaGross / deltaQty : be.averagePrice };
    }
    const hasNewFills = unappliedFillIds.length > 0`);
put(atomic, '      ...(params.terminal ? { applied: true } : {}),', `      applied: params.terminal && !(params.validationIssues?.length)
        && ((["rejected", "expired"].includes(params.newStatus) && !(Number(params.fillVolume) > 0))
          || (Number(params.fillVolume) > 0 && newAppliedQty >= Number(params.fillVolume) - 1e-12)),`);
put(atomic, '      appliedFeesUsd: newAppliedFees,', `      appliedFeesUsd: newAppliedFees,
      appliedCostBasisFeeUsd: appliedNow && effect.side === "buy" ? effect.cumulativeCostBasisFeeUsd : meta.appliedCostBasisFeeUsd,
      appliedNetQty: appliedNow && effect.side === "buy" ? effect.cumulativeNetFilledQty : meta.appliedNetQty,
      observedFeeEvidence: params.feeEvidence ?? [],
      appliedFeeEvidence: appliedNow ? [...(meta.appliedFeeEvidence ?? []), ...(params.feeEvidence ?? []).filter(e => !priorFillIds.has(e.id))] : meta.appliedFeeEvidence ?? [],
      accountingValidationIssues: params.validationIssues ?? [],`);

const currentAggregate = originals.get(reconcile)!.slice(originals.get(reconcile)!.indexOf('function aggregateFills('), originals.get(reconcile)!.indexOf('\nfunction terminalStateFor'));
put(reconcile, currentAggregate, `function aggregateFills(fills: any[], requestedQty: number, pair = "") {
  const seen = new Set<string>();
  let qty = 0, quote = 0, fees = 0, quoteFeesUsd = 0, baseFeesQty = 0;
  const ids: string[] = [], entries: any[] = [], feeIssues: string[] = [];
  const [base, quoteAsset] = pair.replace("-", "/").toUpperCase().split("/");
  for (const f of fills ?? []) {
    const id = String(f.fill_id ?? f.id ?? "");
    if (seen.has(id)) continue;
    seen.add(id); ids.push(id);
    const q = Number(f.quantity ?? f.qty ?? f.size), price = Number(f.price);
    if (!(q > 0)) continue;
    qty += q; quote += q * price;
    const value = f.fee ?? f.commission;
    const fee = ["number", "string"].includes(typeof value) && String(value).trim() ? Number(value) : NaN;
    const asset = typeof f.fee_asset === "string" ? f.fee_asset.toUpperCase() : null;
    if (quoteAsset !== "USD") feeIssues.push("quote_conversion_evidence_required");
    if (f.fee_evidence !== "venue_amount" || !Number.isFinite(fee)) feeIssues.push("fee_amount_evidence_missing");
    else if (fee < 0) feeIssues.push("fee_rebate_requires_durable_adjustment");
    else if (fee === 0) { }
    else if (asset === "USD") { quoteFeesUsd += fee; fees += fee; }
    else if (asset === base && quoteAsset === "USD") { baseFeesQty += fee; fees += fee * price; }
    else feeIssues.push("fee_currency_conversion_evidence_required");
    entries.push({ id, qty: q, price, fee: Number.isFinite(fee) ? fee : null, feeAsset: asset,
      feeEvidence: f.fee_evidence ?? "missing", valuation: asset === base ? "same_fill_price_usd" : asset === "USD" || fee === 0 ? "quote_usd_or_zero" : "unknown" });
  }
  if (baseFeesQty > qty) feeIssues.push("base_fee_exceeds_executed_quantity");
  return { qty, avgPrice: qty > 0 ? quote / qty : 0, grossValueUsd: quote, fees, quoteFeesUsd, baseFeesQty,
    feeSeen: entries.length > 0 && feeIssues.length === 0, feeIssues: [...new Set(feeIssues)], ids, entries };
}
`);
put(reconcile, '  const meta = decodeReason(intent.reason);\n  const orderRef', '  const rawVenueFillCount = (fills ?? []).length;\n  const meta = decodeReason(intent.reason);\n  const orderRef');
put(reconcile, '  const rawFillCount = (fills ?? []).length;\n  const agg = aggregateFills(fills, requestedQty);', '  const rawFillCount = rawVenueFillCount;\n  const agg = aggregateFills(fills, requestedQty, intent.pair);');
put(reconcile, '  if (!feeSource || feeSource === "none") {\n    if (qty > 0) { fees = qty * avg * 0.0009; feeSource = "estimated_preset"; } else feeSource = "none";\n  }', `  for (const code of agg.feeIssues) validationIssues.push({ code, detail: "Fee evidence is incomplete; accounting remains pending" });
  const previousMeta = meta as any;
  if (intent.side === "sell" && agg.baseFeesQty > 0) validationIssues.push({ code: "sell_base_fee_inventory_adjustment_required", detail: "No quote-fee substitution" });
  if (qty > 0 && !(store instanceof DrizzleIdcaIntentStore)) validationIssues.push({ code: "durable_accounting_store_required", detail: "No financial memory fallback" });
  const appliedEvidence = previousMeta.appliedFeeEvidence ?? [];
  for (const old of appliedEvidence) {
    const observed = agg.entries.find(e => e.id === old.id);
    if (observed && ["qty", "price", "fee", "feeAsset"].some(key => observed[key] !== old[key])) {
      validationIssues.push({ code: "applied_fill_revision_requires_durable_adjustment", detail: String(old.id) });
    }
  }
  if ((meta.appliedQty ?? 0) > 0 && (!Number.isFinite(previousMeta.appliedCostBasisFeeUsd) || !Number.isFinite(previousMeta.appliedNetQty))) {
    validationIssues.push({ code: "legacy_fee_evidence_required", detail: "No reconstruction of historical fee basis" });
  }
  if (qty > 0 && qty <= (meta.appliedQty ?? 0) + 1e-12 && Math.abs(fees - (meta.appliedFeesUsd ?? 0)) > 1e-10) {
    validationIssues.push({ code: "late_fee_adjustment_ledger_required", detail: "Quantity unchanged; applied fee markers remain unchanged" });
  }`);
put(reconcile, '  const baseFeeEstimated = intent.side === "buy" && feeSource === "estimated_preset";\n  const netFilledQty = baseFeeEstimated ? qty * (1 - 0.0009) : qty;', '  const netFilledQty = intent.side === "buy" ? Math.max(0, qty - agg.baseFeesQty) : qty;');
put(reconcile, '  } else if (feeSource === "estimated_preset" && deltaFeesUsd <= 0) {\n    deltaFeesUsd = deltaGrossValueUsd * 0.0009;\n  }', '  }');
put(reconcile, '  let atomicResidualQty: number | undefined;', '  let atomicResidualQty: number | undefined;\n  let appliedThisPass = false;');
put(reconcile, '    reason: encodeReason({ ...meta, fillIds: mergedIds, appliedQty: Math.max(appliedQty, qty), appliedGrossUsd: Math.max(appliedGross, cumulativeGrossValueUsd), appliedFeesUsd: Math.max(appliedFees, fees), ...(terminalDustRemainder > 0 ? { dustRemainderQty: terminalDustRemainder } : {}), ...(terminal ? { applied: true } : {}) }),', '    reason: encodeReason({ ...meta, accountingValidationIssues: validationIssues.map(i => i.code) } as any),');
put(reconcile, ': { side: "buy", cumulativeFilledQty: cumQty,', ': { side: "buy", cumulativeCostBasisFeeUsd: accountingWarranted ? agg.quoteFeesUsd : 0, cumulativeFilledQty: cumQty,');
put(reconcile, '        effect: effect as any,', '        effect: effect as any,\n        feeEvidence: agg.entries,\n        validationIssues: validationIssues.map(i => i.code),');
put(reconcile, '      sellSettlement = atomicResult.sellSettlement ?? sellSettlement;', '      appliedThisPass = atomicResult.applied;\n      sellSettlement = atomicResult.sellSettlement ?? sellSettlement;');
put(reconcile, '    intent: updated, newlyAppliedFillIds: newIds, alreadyApplied,', '    intent: atomicStore ? await store.get(intent.clientOrderId) ?? updated : updated, newlyAppliedFillIds: appliedThisPass ? newIds : [], alreadyApplied,');

export function loadIsolated(source: string, bindings: Record<string, any> = {}) {
  const ast = ts.createSourceFile('isolated.ts', source, ts.ScriptTarget.Latest, true);
  const noImports = ast.statements.filter(node => !ts.isImportDeclaration(node)).map(node => node.getFullText(ast)).join('\n');
  const code = ts.transpileModule(noImports, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText;
  const module = { exports: {} as any };
  new Function('module', 'exports', ...Object.keys(bindings), code)(module, module.exports, ...Object.values(bindings));
  return module.exports;
}
