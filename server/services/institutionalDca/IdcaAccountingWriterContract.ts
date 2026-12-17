// IDCA accounting writer contract — closed registry.
//
// Counter-audit subsanación: a non-empty tag is NOT accounting protection.
// Every writer of cycle accounting fields must be registered here with:
//  - the exact accounting fields it may write (closed allowlist),
//  - the modes it may write them in (LIVE / SIMULATION separation),
//  - whether live writes require fill evidence.
// Unknown tags, out-of-contract fields or forbidden modes throw BEFORE any
// database write. The write itself runs inside a transaction that locks the
// cycle row, optionally enforces optimistic concurrency and validates the
// accounting invariants of the merged row, so a concurrent modification or
// an incoherent patch can never persist.

export type IdcaAccountingMode = "live" | "simulation";

/** Accounting fields whose writing is contract-controlled (superset of the
 * generic guard — partialSellCount and unrealized/realized PnL included). */
export const CONTRACT_ACCOUNTING_FIELDS = new Set<string>([
  "totalQuantity", "capitalUsedUsd", "totalCostBasisUsd", "avgEntryPrice", "buyCount",
  "realizedPnlUsd", "realizedCostBasisUsd", "partialSellCount",
]);

export interface WriterContractEntry {
  /** Accounting fields this writer may touch. */
  fields: ReadonlySet<string>;
  /** Modes in which this writer may touch accounting fields. */
  modes: ReadonlySet<IdcaAccountingMode>;
  /** Live writes that change position/cost must carry fill evidence. */
  liveRequiresEvidence: boolean;
  /** Why this writer legitimately writes accounting (audit trail). */
  reason: string;
}

const BUY_FIELDS = new Set(["totalQuantity", "capitalUsedUsd", "totalCostBasisUsd", "avgEntryPrice", "buyCount"]);
const EXIT_FIELDS = new Set(["totalQuantity", "capitalUsedUsd", "realizedPnlUsd", "realizedCostBasisUsd", "partialSellCount"]);
const BOTH = new Set<IdcaAccountingMode>(["live", "simulation"]);
const SIM_ONLY = new Set<IdcaAccountingMode>(["simulation"]);

/**
 * THE closed registry. A writer absent from this map cannot write accounting
 * fields at all. Entries are derived from the exhaustive writer audit — see
 * AUDITORIAS/TANGO_7457906744/accounting-writer-inventory.md.
 */
export const ACCOUNTING_WRITER_REGISTRY: Readonly<Record<string, WriterContractEntry>> = {
  // ── Engine synchronous fills. In live, the engine itself executes the
  // venue order and the order row is created pre-marked `filled` (never
  // re-applied by the reconciler), so this IS the primary accounting write.
  // It must carry exchange fill evidence. ──────────────────────────────────
  "IdcaEngine.checkEntry": {
    fields: BUY_FIELDS, modes: BOTH, liveRequiresEvidence: true,
    reason: "promotes the provisional cycle with the executed initial-fill values",
  },
  "IdcaEngine.checkPlusEntry": {
    fields: BUY_FIELDS, modes: BOTH, liveRequiresEvidence: true,
    reason: "promotes the durable provisional PLUS cycle with its verified initial delta",
  },
  "IdcaEngine.checkRecoveryEntry": {
    fields: BUY_FIELDS, modes: BOTH, liveRequiresEvidence: true,
    reason: "promotes the durable provisional RECOVERY cycle with its verified initial delta",
  },
  "IdcaEngine.checkSafetyBuy": {
    fields: BUY_FIELDS, modes: BOTH, liveRequiresEvidence: true,
    reason: "applies the executed safety-fill values (order row pre-marked filled)",
  },
  "IdcaEngine.checkPlusSafetyBuy": {
    fields: BUY_FIELDS, modes: BOTH, liveRequiresEvidence: true,
    reason: "applies the executed plus-cycle safety-fill values",
  },
  "IdcaEngine.checkRecoverySafetyBuy": {
    fields: BUY_FIELDS, modes: BOTH, liveRequiresEvidence: true,
    reason: "applies the executed recovery-cycle safety-fill values",
  },
  // ── Engine state transitions that may carry accounting only in simulation.
  // In live the atomic fill transaction already applied qty/cost/PnL (TANGO-5). ──
  "IdcaEngine.armTakeProfit": {
    fields: new Set(["totalQuantity", "realizedPnlUsd"]), modes: SIM_ONLY, liveRequiresEvidence: false,
    reason: "simulation partial-sell at tp arm; live accounting belongs to the atomic transaction",
  },
  "IdcaEngine.executeTrailingExit": {
    fields: EXIT_FIELDS, modes: SIM_ONLY, liveRequiresEvidence: false,
    reason: "simulation close accounting; live close is applied by the atomic transaction",
  },
  "IdcaEngine.executeBreakevenExit": {
    fields: EXIT_FIELDS, modes: SIM_ONLY, liveRequiresEvidence: false,
    reason: "simulation close accounting; live close is applied by the atomic transaction",
  },
  "IdcaEngine.closePlusCycle": {
    fields: EXIT_FIELDS, modes: SIM_ONLY, liveRequiresEvidence: false,
    reason: "simulation plus-cycle close; live close is applied by the atomic transaction",
  },
  "IdcaEngine.closeRecoveryCycle": {
    fields: EXIT_FIELDS, modes: SIM_ONLY, liveRequiresEvidence: false,
    reason: "simulation recovery close; live close is applied by the atomic transaction",
  },
  "IdcaEngine.manualCloseCycle": {
    fields: EXIT_FIELDS, modes: SIM_ONLY, liveRequiresEvidence: false,
    reason: "simulation manual close; live manual close goes through submitAndReconcile",
  },
  "IdcaExitExecutor.updateCycleAfterSell": {
    fields: EXIT_FIELDS, modes: SIM_ONLY, liveRequiresEvidence: false,
    reason: "simulation exit-instruction accounting; live is applied once by the reconciler",
  },
  "IdcaEngine.simulatedExitAtomic": {
    fields: EXIT_FIELDS, modes: SIM_ONLY, liveRequiresEvidence: false,
    reason: "single transactional SIM sell port (IdcaRepository.recordSimulatedExitHandoff): order+cycle+wallet commit together; live paths untouched",
  },
  // ── Operator / legacy paths ─────────────────────────────────────────────
  "IdcaManualBuyService.addManualBuyToCycle": {
    fields: BUY_FIELDS, modes: BOTH, liveRequiresEvidence: true,
    reason: "operator-registered real buy folded into the open cycle with documented evidence",
  },
  "IdcaLiveAccounting.legacyPort": {
    fields: new Set([...BUY_FIELDS, ...EXIT_FIELDS]), modes: BOTH, liveRequiresEvidence: true,
    reason: "legacy accounting port — supersets are tightened per call site by invariant validation",
  },
};

export interface AccountingWriteOptions {
  accountingWriter?: string;
  /** Mode of the cycle being written — required whenever accounting fields are touched. */
  mode?: string;
  /** Fill evidence reference (exchange order id / fill id) — mandatory for live position writes. */
  evidence?: string;
  /** Exact per-fill venue ids of THIS delta (not cumulative). Mandatory in live:
   *  they are claimed durably under advisory locks shared with every writer. */
  fillIds?: string[];
  /** optimistic concurrency token: updatedAt of the row the caller read. */
  expectedUpdatedAt?: Date | string | null;
}

/** Validates the writer contract before any DB access. Throws on violation. */
export function assertWriterContract(
  patch: Record<string, any>,
  opts: AccountingWriteOptions,
): { touched: string[]; entry: WriterContractEntry } | null {
  const touched = Object.keys(patch || {}).filter((k) => CONTRACT_ACCOUNTING_FIELDS.has(k));
  if (!touched.length) return null;
  const tag = opts.accountingWriter?.trim() ?? "";
  if (!tag) throw new Error(`IDCA_ACCOUNTING_WRITE_REQUIRES_WRITER: ${touched.join(", ")}`);
  const entry = ACCOUNTING_WRITER_REGISTRY[tag];
  if (!entry) {
    throw new Error(`IDCA_ACCOUNTING_WRITER_NOT_AUTHORIZED: '${tag}' is not in the closed writer registry (${touched.join(", ")})`);
  }
  const outside = touched.filter((f) => !entry.fields.has(f));
  if (outside.length) {
    throw new Error(`IDCA_ACCOUNTING_FIELDS_OUTSIDE_CONTRACT: writer '${tag}' may not write ${outside.join(", ")}`);
  }
  const mode = String(opts.mode ?? "").toLowerCase();
  if (mode !== "live" && mode !== "simulation") {
    throw new Error(`IDCA_ACCOUNTING_MODE_REQUIRED: writer '${tag}' must declare the cycle mode (got '${opts.mode ?? ""}')`);
  }
  if (!entry.modes.has(mode as IdcaAccountingMode)) {
    throw new Error(
      `IDCA_ACCOUNTING_MODE_FORBIDDEN: writer '${tag}' may not write accounting in mode '${mode}' ` +
      `(live fills are applied exclusively by the atomic reconciler transaction)`,
    );
  }
  const touchesPosition = touched.some((f) => f === "totalQuantity" || f === "capitalUsedUsd" || f === "totalCostBasisUsd" || f === "buyCount");
  if (mode === "live" && entry.liveRequiresEvidence && touchesPosition && !opts.evidence?.trim()) {
    throw new Error(`IDCA_ACCOUNTING_LIVE_REQUIRES_EVIDENCE: writer '${tag}' must carry fill evidence for live position writes`);
  }
  return { touched, entry };
}

const EPS_QTY = 1e-8;
const DUST_QTY_FOR_CAPITAL_CHECK = 1e-6;
const EPS_USD = 0.011;

/**
 * Accounting invariants of the merged row, validated inside the write
 * transaction. A violation aborts the whole transaction — nothing persists.
 * `avgEntryPrice` tolerance is 2% because engine writers store the pure fill
 * price while capital includes quote fees (documented semantic divergence;
 * the canonical rebuild uses capital/quantity exactly).
 */
export function assertAccountingInvariants(row: Record<string, any>, writer: string): void {
  const qty = Number(row.totalQuantity ?? row.total_quantity ?? 0);
  const capital = Number(row.capitalUsedUsd ?? row.capital_used_usd ?? 0);
  const costBasis = Number(row.totalCostBasisUsd ?? row.total_cost_basis_usd ?? 0);
  const avg = Number(row.avgEntryPrice ?? row.avg_entry_price ?? 0);
  const buyCount = Number(row.buyCount ?? row.buy_count ?? 0);
  const bad: string[] = [];
  for (const [name, v] of [["totalQuantity", qty], ["capitalUsedUsd", capital], ["totalCostBasisUsd", costBasis]] as const) {
    if (!Number.isFinite(v)) bad.push(`${name}_not_finite`);
  }
  if (qty < -EPS_QTY) bad.push(`totalQuantity_negative:${qty}`);
  if (capital < -EPS_USD) bad.push(`capitalUsedUsd_negative:${capital}`);
  if (costBasis < -EPS_USD) bad.push(`totalCostBasisUsd_negative:${costBasis}`);
  if (qty <= EPS_QTY && capital > EPS_USD) bad.push(`zero_quantity_with_capital:${capital}`);
  if (qty > EPS_QTY && capital > EPS_USD && costBasis + EPS_USD < capital - EPS_USD) bad.push(`cost_basis_below_capital:${costBasis}<${capital}`);
  if (qty > EPS_QTY && capital > EPS_USD && buyCount < 1) bad.push(`position_without_buy_count`);
  if (!Number.isInteger(buyCount) || buyCount < 0) bad.push(`buy_count_invalid:${buyCount}`);
  if (!Number.isFinite(avg)) bad.push(`avg_entry_price_not_finite`);
  // Counter-audit: a significant position with zero capital is incoherent (free
  // inventory). Dust residuals below the dust threshold after full cost recovery
  // remain legitimate and are not flagged here.
  if (qty > DUST_QTY_FOR_CAPITAL_CHECK && capital <= EPS_USD) bad.push(`positive_quantity_without_capital:qty=${qty}`);
  if (qty > EPS_QTY && capital > EPS_USD && Number.isFinite(avg) && !(avg > 0)) bad.push(`avg_entry_price_not_positive:${avg}`);
  if (qty > EPS_QTY && capital > EPS_USD && avg > 0) {
    const implied = capital / qty;
    const drift = Math.abs(implied - avg) / Math.max(implied, 1e-12);
    if (drift > 0.02) bad.push(`avg_price_incoherent:avg=${avg}:implied=${implied.toFixed(8)}:drift=${(drift * 100).toFixed(2)}pct`);
  }
  if (bad.length) throw new Error(`IDCA_ACCOUNTING_INVARIANT_VIOLATION [${writer}]: ${bad.join("; ")}`);
}
