# Accounting Integration Proposal — IDCA P0

Generated: 2026-12-07  
Updated: 2026-12-07 (candidate worktree `nexa-accounting-test`)  
Status: **Candidate diff in isolated worktree — NOT adopted in operational engine.**

## 1. Candidate Diff (worktree `C:\Users\JSLUI\nexa-accounting-test`, detached at `872cf25`)

- **Modified files (uncommitted candidate, to be committed on a candidate branch):**
  - `server/services/exchanges/RevolutXService.ts` — strict fill fee reader (`readStrictFillFee`): returns `fee`, `fee_asset`, `fee_evidence` (`venue_amount`/`missing`/`invalid`); `getFills`/`getOrderFills` honor `params.strict`; synthetic fill forbidden in strict mode.
  - `server/services/institutionalDca/IdcaLiveAtomicApply.ts` — buy cost basis includes quote-asset fees (`cumulativeCostBasisFeeUsd`, `deltaCostBasisFeeUsd`, `deltaNetQty`); explicit zero fee preserved; missing/unknown stays pending; partial fills catch up from locked cumulative meta; stale concurrent reconciliation recomputes inside tx; fee-only revisions without quantity delta rejected (`IDCA_FEE_ADJUSTMENT_LEDGER_REQUIRED`); intent scope validation (exchange/pair/lot/side/execution_mode) inside tx; legacy accounting evidence guard (`IDCA_LEGACY_ACCOUNTING_EVIDENCE_REQUIRED`, `IDCA_LEGACY_FEE_EVIDENCE_REQUIRED`); `applied` flag requires terminal + full fillVolume coverage + no validation issues.
  - `server/services/institutionalDca/IdcaLiveOrderReconciler.ts` — strict fee aggregation only on the atomic (Drizzle) path; legacy in-memory path unchanged; fee evidence issues, base-fee-on-sell, applied-fill revision, legacy fee evidence and late-fee adjustment become validation issues → state `uncertain` (fail-closed, nothing accounted); estimated-preset fee fallback retained ONLY for the non-atomic test path; atomic buy effect carries `cumulativeCostBasisFeeUsd`/`cumulativeNetFilledQty`; `newlyAppliedFillIds` reflects actual atomic application.
  - `server/services/institutionalDca/IdcaManualBuyService.ts` — manual buy order rows now persist fee evidence fields (`grossBaseQty`, `netBaseQty`, `feeAsset="USD"`, `feeAmount`, `feeSource="manual"`).
  - `server/services/institutionalDca/__tests__/idcaAtomicApplyPglite.test.ts` — buy fixtures updated with required `cumulativeCostBasisFeeUsd`.

## 2. Evidence (candidate worktree)

| Suite | Result | Notes |
|-------|--------|-------|
| `idcaAtomicApplyPglite.test.ts` | 34/34 | PGlite, real migration SQL |
| `idcaRealPgConcurrency.test.ts` | 5/5 | embedded-postgres 18.1.0-beta.15, multiconnection pool |
| `idcaLiveOrderReconciler.test.ts` | 25/25 | legacy in-memory path preserved |
| `idcaP0TangoIntegration` + `idcaSubmissionMatrixAndValidation` + `idcaStartupReconciliationIdempotence` + `IdcaPhantomBuyReconciliation` | 26/26 | |
| `IdcaFillReconciliation` + `idcaCycleTracePglite` + `idcaSellReconciliationMatcher` + `idcaUnifiedSellPaths` | 43/43 | |
| `tsc --noEmit` | pass | |
| Full `institutionalDca/__tests__` dir | 440 pass / 1 infra flake | Parallel run: one PGlite test hit 5s timeout under load and embedded-postgres initdb raced; both suites pass standalone. Not a code regression. |

Earlier isolated evidence (pre-worktree): PGlite 13/13, disposable PG 13/13 in `live-fee-pipeline-*.json`.

## 2. Evidence

| Engine | Result | Evidence |
|--------|--------|----------|
| PGlite | 13/13 | `live-fee-pipeline-proposal.json` |
| Disposable PostgreSQL (multiconnection) | 13/13 | `live-fee-pipeline-real-pg.json` |
| TypeScript check | pass | `live-fee-pipeline-typecheck.json` |
| Negative control | exit 1 | `pnl-negative.json` |

## 3. Integration Gaps with Existing Writers

The candidate modifies the atomic apply/reconciler path plus fee-evidence fields on manual buys. The following writers still use independent logic and must be reconciled before adoption:

| Writer | Current Behavior | Required Adaptation |
|--------|------------------|---------------------|
| `IdcaRepository.updateCycle` / `updateCycleWithEditHistory` | Manual edits can change `totalQuantity`, `capitalUsedUsd`, `avgEntryPrice`, `totalCostBasisUsd` directly. | Must either block accounting-field edits or route through atomic recalculation with fee evidence. **Still open.** |
| `IdcaStartupReconciliationService.voidPhantomBuy` / `recalculateCycleExcludingOrder` | Recalculates cycle from `quantity`/`netValueUsd` of valid orders (camelCase Drizzle path). | Must align with cost-basis fee fields; decide whether voided orders retain fee evidence. **Still open.** |
| `IdcaStartupReconciliationService.reconcileBtcCycle24Fills` | Inserts reconciled fills with `feesUsd='0.00'`. | Must populate fee evidence or explicitly mark as estimated/missing. **Still open.** |
| `IdcaHistoricalDuplicateCleanupService` | Deletes duplicate sells and recalculates from all orders. | Must preserve fee/cost-basis consistency after deletion. **Still open.** |
| `IdcaManualBuyService.addManualBuyToCycle` | Recomputes cycle aggregates directly; order row now carries fee evidence fields (`feeSource="manual"`, `feeAsset="USD"`, `feeAmount`, `grossBaseQty`/`netBaseQty`). | Fee is user-declared, not venue-verified; recalc paths that sum orders must treat `feeSource="manual"` as declared evidence, not venue truth. **Partially adapted.** |
| `IdcaLiveOrderReconciler` deferred path | Defers buy accounting when `deferBuyAccounting` is set. | Candidate keeps deferred buys pending; restart/replay covered by atomic meta CAS. **Covered in candidate.** |

## 4. `phantom_voided` Handling

- `phantom_voided` orders are excluded from cycle recalculation in startup reconciliation.
- The atomic apply proposal does not currently read `institutional_dca_orders.executionStatus`; it works from exchange fills and intent metadata.
- **Required:** Define transition when a `phantom_voided` order later receives a real fill. Options:
  1. Keep order voided and create a new reconciled order for the real fill.
  2. Reopen the order and apply delta accounting.
- **Recommendation:** Option 1 preserves audit trail and avoids retroactive mutation.

## 5. camelCase / snake_case Normalization

- Drizzle ORM returns camelCase fields; raw SQL in `IdcaLiveAtomicApply` uses snake_case columns.
- Proposal already includes fallback reads (`cycle.total_quantity ?? cycle.totalQuantity`).
- **Required:** Audit all writer paths to ensure consistent normalization before arithmetic.

## 6. Residual Risks

- **Manual edits** (`updateCycle`, `updateCycleWithEditHistory`) can still bypass fee/cost-basis evidence — highest remaining risk.
- **Startup reconciliation** uses ad-hoc aggregation (`quantity`/`netValueUsd`) that diverges from atomic apply cost-basis logic.
- **Historical cleanup** deletes orders; must verify fee evidence is not lost.
- **Venue fee schema** availability in production is unverified; strict mode fails closed (uncertain) if the venue omits fee fields.
- **Late fee/rebate adjustments** require a durable ledger not yet implemented (candidate rejects fee-only revisions).
- **Manual buys** declare fees user-side; they are evidence of intent, not venue truth.

## 7. Next Steps Before Adoption

1. Extend candidate to cover manual edit path or explicitly block accounting-field edits.
2. Align startup reconciliation aggregation with atomic apply cost-basis logic.
3. Implement durable adjustment ledger for late fees/rebates (candidate migration + disposable-DB tests only).
4. Implement `phantom_voided` → real fill transition (recommended: new reconciled order linked to original; preserves audit trail).
5. Run full engine integration tests with simulated venue adapters over the atomic path.
6. Commit candidate on a dedicated branch in `nexa-accounting-test`; obtain separate authorization before applying to operational code or migrations.
