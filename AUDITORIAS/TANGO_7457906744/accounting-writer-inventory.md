# Accounting Writer Inventory — IDCA

Generated: 2026-12-07  
Scope: Server-side code paths that can modify `institutional_dca_cycles`, `institutional_dca_orders`, `institutional_dca_events`, quantities, fees, balances, or accounting results.

## 1. Writer Inventory

| File | Function / Path | Tables Modified | Operation | Accounting Impact | Notes |
|------|-----------------|-----------------|-----------|-------------------|-------|
| `server/services/institutionalDca/IdcaRepository.ts` | `updateAssetConfig` | `institutional_dca_asset_configs`, `institutional_dca_cycles` | UPDATE | Cascades `trailingMarginPct` changes to active trailing cycles (`trailingPct`). | Config change can retroactively alter active cycle trailing stop. |
| `server/services/institutionalDca/IdcaRepository.ts` | `createCycle` | `institutional_dca_cycles` | INSERT | Creates new cycle with initial quantities/cost. | Used by engine and import flows. |
| `server/services/institutionalDca/IdcaRepository.ts` | `updateCycle` | `institutional_dca_cycles` | UPDATE | Generic patch update; can modify any cycle field. | Must be audited for callers passing accounting fields. |
| `server/services/institutionalDca/IdcaRepository.ts` | `deleteCycle` | `institutional_dca_cycles`, `institutional_dca_orders`, `institutional_dca_events` | DELETE / UPDATE (archive) | Hard-deletes or archives cycles and dependent rows. | Soft-delete path sets `status='archived'`; hard-delete removes orders/events first. |
| `server/services/institutionalDca/IdcaRepository.ts` | `createOrder` | `institutional_dca_orders` | INSERT | Records buy/sell order with price, quantity, fees, values. | Primary order writer outside atomic apply. |
| `server/services/institutionalDca/IdcaRepository.ts` | `createEvent` | `institutional_dca_events` | INSERT | Audit/event log; not direct accounting but used for traceability. | |
| `server/services/institutionalDca/IdcaRepository.ts` | `resetSimulation` | `institutional_dca_cycles`, `institutional_dca_orders`, `institutional_dca_events`, simulation wallet | DELETE + UPDATE | Deletes all simulation cycles/orders/events and resets wallet balances. | Simulation-only; must not affect live/real. |
| `server/services/institutionalDca/IdcaRepository.ts` | `deleteOrder`, `deleteOrdersByCycle`, `deleteAllOrders` | `institutional_dca_orders` | DELETE | Removes order rows. | Dangerous if used on live cycles; requires caller audit. |
| `server/services/institutionalDca/IdcaRepository.ts` | `createImportedCycle` | `institutional_dca_cycles` | INSERT | Creates cycle from imported historical data. | Import path; must preserve original accounting. |
| `server/services/institutionalDca/IdcaRepository.ts` | `updateCycleWithEditHistory` | `institutional_dca_cycles` | UPDATE | Manual edit path with audit trail (`editHistoryJson`). | User-initiated; must validate accounting fields. |
| `server/services/institutionalDca/IdcaRepository.ts` | `recordCycleObservation` | observation table (via `recordObservation`) | UPSERT | Stores open-position P&L estimates; not final accounting. | Explicitly documented as estimate, not exchange fill. |
| `server/services/institutionalDca/IdcaLiveAtomicApply.ts` | `applyReconciledOutcomeAtomic` | `institutional_dca_cycles`, `institutional_dca_orders` | INSERT + UPDATE (raw SQL, transaction) | Applies reconciled buy/sell effects atomically: updates cycle aggregates and inserts order rows. | Core live accounting path. Uses snake_case columns in raw SQL with camelCase fallbacks. |
| `server/services/institutionalDca/IdcaLiveOrderReconciler.ts` | `reconcileIntent` | calls `applyReconciledOutcomeAtomic`, `idcaRepo.createEvent` | indirect | Orchestrates fill aggregation and atomic application. | Defers buy accounting when `deferBuyAccounting` is set. |
| `server/services/institutionalDca/IdcaStartupReconciliationService.ts` | `voidPhantomBuy` / manual reconciliation entry | `institutional_dca_orders`, `institutional_dca_cycles`, `institutional_dca_events` | UPDATE + INSERT (transaction) | Marks order `phantom_voided`, recalculates cycle aggregates from valid orders, inserts audit event. | Idempotent; excludes `phantom_voided` from totals. |
| `server/services/institutionalDca/IdcaStartupReconciliationService.ts` | `reconcileBtcCycle24Fills` (BTC #24 fill import) | `institutional_dca_orders`, `institutional_dca_cycles`, `institutional_dca_events` | INSERT + UPDATE (transaction) | Inserts reconciled fills from exchange history, recalculates cycle, inserts audit event. | Hardcoded to BTC cycle #24; live mode only. |
| `server/services/institutionalDca/IdcaStartupReconciliationService.ts` | `blockCycleForManualReview` | `institutional_dca_cycles`, `institutional_dca_events` | UPDATE + INSERT | Sets cycle `status='needs_reconciliation'`, `reconciliationStatus='manual_review_required'`. | Blocks automatic buys/sells until resolved. |
| `server/services/institutionalDca/IdcaStartupReconciliationService.ts` | `markOrderVerified`, `markOrderLegacyUnverified`, `markOrderNeedsVerification` | `institutional_dca_orders` | UPDATE | Updates `executionStatus` on orders. | Affects whether orders are included in future recalculations. |
| `server/services/institutionalDca/IdcaStartupReconciliationService.ts` | `recalculateCycleExcludingOrder` | `institutional_dca_cycles` | UPDATE | Recomputes `totalQuantity`, `capitalUsedUsd`, `avgEntryPrice`, `buyCount` excluding a voided order. | Uses camelCase Drizzle fields; sums `quantity`/`netValueUsd`. |
| `server/services/institutionalDca/IdcaHistoricalDuplicateCleanupService.ts` | duplicate final sell cleanup | `institutional_dca_orders`, `institutional_dca_cycles`, `institutional_dca_events` | DELETE + UPDATE + INSERT (transaction) | Backs up duplicates, deletes duplicate sell orders, recalculates cycle, logs completion. | One-off cleanup; requires `CLEANUP_KEY` guard. |

## 2. `phantom_voided` Handling

- `phantom_voided` is an `executionStatus` value on `institutional_dca_orders`.
- It is set by `IdcaStartupReconciliationService` when a buy order is determined to be a phantom (no matching exchange fill).
- The void operation is idempotent: if the order is already `phantom_voided`, it returns `ALREADY_VOIDED_IDEMPOTENT` without recalculating.
- Cycle recalculation excludes orders with `executionStatus = 'phantom_voided'`.
- Tests in `IdcaPhantomBuyReconciliation.test.ts` and `IdcaFillReconciliation.test.ts` verify that UI totals and cycle aggregates do not include voided orders.
- **Gap:** `IdcaLiveAtomicApply` and `IdcaLiveOrderReconciler` operate on exchange fills and intent metadata, not directly on `institutional_dca_orders.executionStatus`. If a phantom order later receives a real fill, the reconciler must be able to distinguish it. The current proposal does not explicitly handle this transition.

## 3. camelCase / snake_case Discrepancies

- Drizzle schema (`shared/schema.ts`) exposes camelCase property names (e.g., `totalQuantity`, `capitalUsedUsd`, `avgEntryPrice`, `buyCount`) mapped to snake_case columns (`total_quantity`, `capital_used_usd`, `avg_entry_price`, `buy_count`).
- `IdcaLiveAtomicApply.ts` uses raw SQL with snake_case column names but reads cycle fields with fallback logic: `cycle.total_quantity ?? cycle.totalQuantity`.
- `IdcaStartupReconciliationService.ts` and `IdcaRepository.ts` use Drizzle ORM (camelCase) for most writes.
- **Risk:** Any code path that mixes raw SQL results (snake_case) with Drizzle results (camelCase) must normalize consistently. The atomic apply path already contains fallback logic, but other writers (e.g., startup reconciliation) assume Drizzle-returned objects.
- **Recommendation:** Standardize on Drizzle ORM for all writes, or add a single normalization layer for raw SQL results before accounting calculations.

## 4. Integration Proposal Status

- The isolated proposal (`live-fee-pipeline-proposal.mts` / `verify-live-fee-pipeline.mts`) modifies `IdcaLiveAtomicApply.ts` and `IdcaLiveOrderReconciler.ts` in memory only.
- It has **not** been applied to the operational engine.
- PGlite and disposable PostgreSQL runs pass 13/13, but this does not validate integration with all writers listed above.
- **Blocking gaps for adoption:**
  - Manual edit path (`updateCycleWithEditHistory`) can change accounting fields without going through atomic apply.
  - Startup reconciliation recalculates cycles using different aggregation logic (sums `quantity`/`netValueUsd`) than atomic apply (uses `executedQuantity`/`executedUsd` with fee evidence).
  - Historical cleanup deletes orders and recalculates cycles; must be reconciled with any new fee/cost-basis fields.
  - `phantom_voided` transition to real fill is not explicitly handled.

## 5. Risks and Pending Work

- **High risk:** `updateCycle` and `updateCycleWithEditHistory` allow arbitrary patch updates; must verify UI/API callers cannot set inconsistent accounting fields.
- **High risk:** `deleteOrder`/`deleteOrdersByCycle`/`deleteAllOrders` can remove accounting records; require authorization and audit checks.
- **Medium risk:** `resetSimulation` must remain isolated to `mode='simulation'`.
- **Medium risk:** Startup reconciliation and historical cleanup use ad-hoc recalculation logic that may diverge from the atomic apply proposal.
- **Pending:** Full call-graph analysis to confirm which engine paths call each writer; runtime verification that no writer bypasses fee/cost-basis evidence requirements.

## 6. Candidate Progress (branch `candidate/idca-accounting-p0-20261207`)

- `c250945` — strict fee evidence in `RevolutXService`/`IdcaLiveAtomicApply`/`IdcaLiveOrderReconciler`/`IdcaManualBuyService`; atomic-path-only strict aggregation.
- `e179c09` — writer guards and cost-basis recalc:
  - `updateCycleWithEditAudit` now enforces a closed field whitelist (`IDCA_EDIT_FIELD_NOT_ALLOWED`); lifecycle/order-derived fields cannot be written via manual edit.
  - `IdcaStartupReconciliationService` recalcs (`voidPhantomBuyAndRecalculateCycle`, `reconcileBtc24MissingFillsMay23`, `recalculateCycleExcludingOrder`) now keep `totalCostBasisUsd` consistent with recalculated buy cost.
  - `reconcileBtc24MissingFillsMay23` marks reconciled fills `feeSource='legacy_unknown'` + `needsVerificationReason='fee_unknown_reconciled_fill'` instead of implying confirmed zero fee.
  - `IdcaHistoricalDuplicateCleanupService` recomputes `totalCostBasisUsd` from buy orders only.
  - New test `idcaEditImportedPatchGuard.test.ts` (5 tests). Full `institutionalDca/__tests__`: 451/451 pass; `tsc --noEmit` clean.

### Still open in candidate

- `phantom_voided` → real-fill transition (recommended: new linked reconciled order, no reopen) — not implemented.
- Late-fee/rebate adjustment ledger — migration candidate + disposable-DB tests not implemented.
- `IdcaExecutionManager`/`IdcaExitManager`/`IdcaExitExecutor` writer review — partially covered via `updateCycle` call sites; dedicated accounting-field audit pending.
- camelCase/snake_case normalization layer — documented risk, not implemented.
- Manual-edit recalc still uses user-declared aggregates (audited via `editHistoryJson`); fee evidence for edited economics remains `estimatedFeePct`-based.
