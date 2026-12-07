# Accounting Integration Proposal — IDCA P0

Generated: 2026-12-07  
Status: **Proposal only — not adopted in operational engine.**

## 1. Proposed Diff

- **Patch file:** `AUDITORIAS/TANGO_7457906744/live-fee-pipeline-proposal.patch`
- **Modified files (in memory only):**
  - `server/services/institutionalDca/IdcaLiveAtomicApply.ts`
  - `server/services/institutionalDca/IdcaLiveOrderReconciler.ts`
  - `server/services/exchanges/RevolutXService.ts` (fee evidence reader)
- **Key changes:**
  - Buy cost basis includes quote-asset fees (`cumulativeCostBasisFeeUsd`, `deltaCostBasisFeeUsd`).
  - Explicit zero fee is preserved; missing/unknown denomination stays pending.
  - Partial fills catch up from locked cumulative values.
  - Stale concurrent reconciliation recomputes from applied metadata.
  - Late fees without quantity delta remain pending for durable adjustment ledger.
  - Deferred terminal buys remain pending until reconciled.

## 2. Evidence

| Engine | Result | Evidence |
|--------|--------|----------|
| PGlite | 13/13 | `live-fee-pipeline-proposal.json` |
| Disposable PostgreSQL (multiconnection) | 13/13 | `live-fee-pipeline-real-pg.json` |
| TypeScript check | pass | `live-fee-pipeline-typecheck.json` |
| Negative control | exit 1 | `pnl-negative.json` |

## 3. Integration Gaps with Existing Writers

The proposal modifies only the atomic apply/reconciler path. The following writers still use independent logic and must be reconciled before adoption:

| Writer | Current Behavior | Required Adaptation |
|--------|------------------|---------------------|
| `IdcaRepository.updateCycleWithEditHistory` | Manual edits can change `totalQuantity`, `capitalUsedUsd`, `avgEntryPrice` directly. | Must either block accounting-field edits or route through atomic recalculation with fee evidence. |
| `IdcaStartupReconciliationService.voidPhantomBuy` | Recalculates cycle from `quantity`/`netValueUsd` of valid orders. | Must align with new cost-basis fee fields; decide whether voided orders retain fee evidence. |
| `IdcaStartupReconciliationService.reconcileBtcCycle24Fills` | Inserts reconciled fills with `feesUsd='0.00'`. | Must populate fee evidence or explicitly mark as estimated/missing. |
| `IdcaHistoricalDuplicateCleanupService` | Deletes duplicate sells and recalculates from all orders. | Must preserve fee/cost-basis consistency after deletion. |
| `IdcaLiveOrderReconciler` deferred path | Defers buy accounting when `deferBuyAccounting` is set. | Proposal already keeps deferred buys pending; verify restart/replay path. |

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

- **Manual edits** can still bypass fee/cost-basis evidence.
- **Startup reconciliation** uses ad-hoc aggregation that may diverge from atomic apply.
- **Historical cleanup** deletes orders; must verify fee evidence is not lost.
- **Venue fee schema** availability in production is unverified.
- **Late fee/rebate adjustments** require a durable ledger not yet implemented.

## 7. Next Steps Before Adoption

1. Extend proposal to cover manual edit path or explicitly block accounting-field edits.
2. Align startup reconciliation aggregation with atomic apply cost-basis logic.
3. Implement durable adjustment ledger for late fees/rebates.
4. Define `phantom_voided` → real fill transition.
5. Run full engine integration tests with simulated adapters (not mocks that hide defects).
6. Obtain separate authorization before applying to operational code or migrations.
