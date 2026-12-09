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

## Candidate review 7480725733 — capture 2026-12-07

This section supersedes the historical proposal status below for the isolated candidate only. Source: `240631051b7bc5518e7856415e0cafcb939a08ea`, parent `e179c0992adaf31e2d83e99ad2409c3349a911a9`. No operational adoption.

- Reconciler: buy evidence requires applied net quantity and cost-basis fees; sale evidence requires applied gross proceeds and fees, not buy-only markers.
- Real-path regression: simulated venue → `DrizzleIdcaIntentStore` → `applyReconciledOutcomeAtomic` → disposable PGlite; two partials, terminal, replay with quote fee and confirmed zero fee. Legacy incomplete evidence on either side remains uncertain without cycle/order writes.
- Final IDCA directory run: **455 passed / 0 failed / 0 pending**; TypeScript exit 0. The original guard fails the regression (exit 1). Intermediate 70-pass run overlaps final results and must not be added to them. Commands, environment, source SHA and named cases: `review-7480725733-execution.json` and linked raw JSON reports.
- **P0 NOT COMPLETE:** cleanup still mixes sells into inventory/capital/average; startup still mixes cumulative executed quantity and row deltas and may restore base fees as inventory. Both require one accounting recalculation with eligibility/evidence and transactional tests.
- **P0 NOT COMPLETE:** edit whitelist alone does not preserve cost basis or concurrency. Generic `updateCycle` remains a writer requiring review.
- **P0 NOT COMPLETE:** unknown-fee propagation, persistent late-fee/rebate ledger, linked phantom recovery and remaining engine writers are not resolved by this commit.
- No UX work initiated. No PR state changed. No GitHub comment posted (`gh` unauthenticated); evidence is published in the candidate branch only.

## 4. Integration Proposal Status (historical, before candidate iterations)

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

## DEFINITIVE WRITER INVENTORY — P0 candidate 2026-12-07 (supersedes sections above for the candidate branch)

Classification legend: state = CORRECTED (protected + tested on disposable DB) / GUARDED (writes through a tagged, evidence-checked path) / RESTRICTED (non-accounting or sandboxed).

### A. Writers of `institutional_dca_cycles`

| # | File / function | Fields | Why | Tx protection | Idempotent | Evidence required | Concurrency risk | Tests | State |
|---|---|---|---|---|---|---|---|---|---|
| 1 | `IdcaLiveAtomicApply.applyReconciledOutcomeAtomic` | totalQuantity, capitalUsedUsd, totalCostBasisUsd, avgEntryPrice, buyCount, realizedPnlUsd, status, closedAt, execution metadata | Canonical live fill application (buy/sell) | Single DB transaction; row lock; scope/mode/pair guards; rollback on any failure | Yes — replay of same fill is a no-op (verified) | Reconciled fill evidence per side (buy: net qty + cost-basis fee; sell: gross proceeds + fee); delta validation rejects negative/non-finite deltas and zero-qty-with-amounts | Low — serialized per cycle | idcaAtomicApplyPglite, idcaCanonicalAccountingJourney, idcaP0AccountingWriters, idcaRealPgConcurrency, idcaP0RealPgWriters | CORRECTED |
| 2 | `IdcaStartupReconciliationService.voidPhantomBuyAndRecalculateCycle` / `reconcileBtc24MissingFillsMay23` / `recalculateCycleExcludingOrder` | same accounting set | Startup rebuild after phantom voiding / legacy fill recovery / exclusion | Transactional rebuild via canonical engine `applyCanonicalRebuild` | Yes — repeated startup is stable (journey steps 4/6) | Per-order side-aware evidence; unknown fee marked `legacy_unknown`, never zero-implied | Low — startup mutex | idcaCanonicalAccountingJourney (steps 4,6,9), idcaP0AccountingWriters | CORRECTED |
| 3 | `IdcaHistoricalDuplicateCleanupService` | same accounting set | Cleanup of duplicated historical orders | Canonical rebuild after deletions, same transaction | Yes — repeated cleanup stable (journey steps 5/7) | Same canonical evidence rules | Low | idcaCanonicalAccountingJourney (steps 5,7) | CORRECTED |
| 4 | `IdcaRepository.updateCycle` (generic) | any patch field | Low-level primitive | Now REFUSES accounting fields unless caller passes `accountingWriter` tag; non-accounting fields unrestricted | n/a | n/a | Guard eliminates silent bypass | idcaP0AccountingWriters (guard tests), idcaBuyRouteGuards | GUARDED |
| 5 | Tagged engine writers: `IdcaEngine.checkEntry/checkSafetyBuy/armTakeProfit/executeTrailingExit/executeBreakevenExit/checkPlusSafetyBuy/closePlusCycle/checkRecoverySafetyBuy/closeRecoveryCycle/manualCloseCycle`, `IdcaExitExecutor.updateCycleAfterSell`, `IdcaLiveAccounting.legacyPort`, `IdcaManualBuyService.addManualBuyToCycle` | accounting subset per path | Engine state transitions | Each call site tagged; values derive from canonical state or fill evidence | Partially — event-driven | Fill evidence where money moves | Medium — serialized by engine loop; residual risk documented in risk report | idcaBuyRouteGuards, idcaUnifiedSellPaths, engine suites | GUARDED |
| 6 | `IdcaRepository.updateCycleWithEditAudit` (manual edit) | whitelist of 23 operator fields incl. coherent qty/capital/cost trio | Manual operator correction | Single transaction: row lock `FOR UPDATE`, revision check (`expectedUpdatedAt`), coherence validation (qty/capital/cost consistency), before/after audit row, full rollback on error; REJECTED while fills in flight or pending intents exist | Yes — revision token | Operator input validated; incompatible edits rejected | Serialized against fills via lock + in-flight check | idcaEditImportedPatchGuard (5), idcaP0AccountingWriters (edit coherence/concurrency) | CORRECTED |

### B. Writers of `institutional_dca_orders`

| # | File / function | Fields | Why | Tx | Idempotent | Evidence | Conc. | Tests | State |
|---|---|---|---|---|---|---|---|---|---|
| 7 | `IdcaLiveAtomicApply` (order insert/update) | executionStatus, executedQuantity, executedUsd, feesUsd, feeSource, netQuantity, needsVerificationReason | Persist fill rows inside the same atomic tx | Same tx as cycle write | Yes — replay stable | Same as #1 | Low | same as #1 | CORRECTED |
| 8 | `IdcaStartupReconciliationService` (legacy fill insert) | fill rows with `feeSource='legacy_unknown'`, `needsVerificationReason='fee_unknown_reconciled_fill'` | Recover missing historical fills | In rebuild tx | Yes | Unknown fee NEVER written as confirmed zero | Low | journey + writers tests | CORRECTED |
| 9 | `IdcaPhantomRecovery` | linked recovery order rows (`recovered_from_order_id`, intent linkage) | phantom_voided -> real fill recovery | Single tx; original phantom row preserved for traceability | Yes — second recovery is a no-op returning existing link | Real fill evidence mandatory; insufficient evidence keeps position unconfirmed | Low | idcaP0AccountingWriters (phantom recovery incl. idempotency + no duplication of qty/orders/capital) | CORRECTED |
| 10 | `IdcaAccountingAdjustmentLedger` (candidate migration `db/candidate-migrations/099_idca_accounting_adjustments.sql`, disposable-DB only) | adjustment rows: late fees (base/quote), rebates, corrections | Durable traceable late adjustments | Insert-or-skip by natural key (cycle, order, kind, source ref) | Yes — duplicates and out-of-order events coalesce | Adjustment evidence; unknown never coerced to zero | Low | idcaP0AccountingWriters (late fee, rebate, duplicate, out-of-order) | CORRECTED |
| 11 | delete paths `deleteOrder/deleteOrdersByCycle/deleteAllOrders` | rows removed | cleanup/simulation reset | Guarded by cleanup canonical rebuild; simulation reset restricted to mode='simulation' | n/a | n/a | Medium — documented residual risk | cleanup tests | RESTRICTED |

### C. Intents / reserves / reconciliation metadata

| # | Writer | Protection | State |
|---|---|---|---|
| 12 | `DrizzleIdcaIntentStore` reserve/release/commit | cap reservation atomic; concurrency proven on real embedded Postgres 18: two concurrent buyers same cap -> exactly one reservation; cross-engine SPOT/GRID exposure respected | CORRECTED (idcaRealPgConcurrency, idcaP0RealPgWriters 5/5) |
| 13 | Reconciliation metadata writers (needsVerificationReason, feeSource) | written only inside canonical tx; uncertainty propagated to API (`accountingCertainty` on cycle detail + list flag) | CORRECTED |
| 14 | Edit-audit rows | append-only, inside edit tx | CORRECTED |

### D. Uncertainty propagation consumers (section 8 of the order)

- Engine/position management/close/PnL: read canonical cycle fields written only inside evidence-checked transactions; `accountingCertainty='uncertain'` blocks confirmation paths that require evidence (no silent confirm).
- API/history: cycle detail and list expose `accountingCertainty` + verification reasons; an uncertain result is never rendered as confirmed.
- FISCO / ORIÓN contracts: DOCUMENTED, not modified — both consume cycle/order exports; the contract is that rows carrying `needsVerificationReason` or `feeSource='legacy_unknown'` must be treated as uncertain inputs. No code change in FISCO/ORIÓN scope per the order; adaptation note recorded in the risk report.

### E. Residual risks (honest)

- Engine tagged writers (#5) are event-driven; they are guarded but not yet unified under the canonical rebuild for every partial-exit branch. Residual medium risk, documented for counter-audit.
- embedded-postgres initdb can flake under heavy parallel boot (infrastructure, not logic); bootstrap retry added, assertions untouched.
- No writer critical left unclassified; no silent generic-update bypass remains.

## F. Counter-audit subsanación — writer contract (2026-12-07, second intervention)

Supersedes the guard-level classification for the candidate. The closed registry lives in `IdcaAccountingWriterContract.ts` — any writer absent from it cannot write accounting fields at all.

| Writer | Fields allowed | Modes | Live evidence | Write mechanics | State |
|---|---|---|---|---|---|
| `IdcaEngine.checkEntry` | qty, capital, costBasis, avg, buyCount | live+sim | required | `applyBuyFillAccounting` delta over fresh locked row; invariants; canonical avg | CORRECTED |
| `IdcaEngine.checkSafetyBuy` / `checkPlusSafetyBuy` / `checkRecoverySafetyBuy` | same | live+sim | required | same delta mechanism — intervening atomic fills can never be overwritten or double-counted (proven in `idcaCounterauditFixes`) | CORRECTED |
| `IdcaEngine.armTakeProfit` | qty, realizedPnl | simulation only | n/a | live accounting belongs exclusively to the atomic transaction (TANGO-5 verified); attempting a live accounting write throws MODE_FORBIDDEN | CORRECTED |
| `IdcaEngine.executeTrailingExit` / `executeBreakevenExit` / `closePlusCycle` / `closeRecoveryCycle` / `manualCloseCycle` | exit set | simulation only | n/a | same separation | CORRECTED |
| `IdcaExitExecutor.updateCycleAfterSell` | exit set | simulation only | n/a | live path already applied once by reconciler; verified in code | CORRECTED |
| `IdcaManualBuyService.addManualBuyToCycle` | buy set | live+sim | required | delta write + optimistic revision: operator conflict rejects safely | CORRECTED |
| `IdcaLiveAccounting.legacyPort` (recovery reconciliation) | buy+exit sets | live+sim | required | mode+evidence+`expectedUpdatedAt` of the read row propagated; conflict rejects, reconciler retries | CORRECTED |
| `IdcaLiveAtomicApply` | canonical live writer | live | per-side evidence | unchanged — already atomic/transactional; delta validation preserved | CORRECTED (prior) |
| canonical rebuild writers (startup/cleanup/ledger/phantom) | aggregates | any | order evidence | structurally-uncertain rebuild no longer overwrites numerics; zero-out protection; orphan adjustments block | CORRECTED |

Residual risks honestly documented: engine buy deltas commute with fills, but strategy (non-accounting) fields in the same patch are still absolute values — they are motor state, not fill accounting; `editHistoryJson` merge in manual buy is protected by the optimistic revision rejection. Simulation-mode read-modify-write in exit paths remains protected by invariants+lock; simulation has no atomic filler concurrency.

## ADDENDUM G — counter-audit 7496816170 writer status (commits 0c9256a, 2b3d855, 76c8641)

### Unified idempotent write path (NEW)
`IdcaRepository.applyBuyFillAccounting` is now the single LIVE buy-write path:
fill delta + order row + cycle patch commit in ONE transaction under row lock.
Consumed-fill durable key = venue exchangeOrderId. Identical replay = no-op;
contradictory qty = IDCA_FILL_CONFLICT (fail-closed); key accounted in another
cycle = IDCA_FILL_SCOPE_CONFLICT; evidence must match the order row; strict
positive deltas; invariants (avg finite/positive, no significant qty without
capital, coherence capital/cost/avg within 2%). consumedFillCheck "external"
exists ONLY for the reconciler's cumulative-partial semantics (increment-level
idempotency is already guaranteed there by cumulative executedQuantity
accounting); cross-cycle scope check applies in both modes.

### Writer reclassification after rewiring
| writer | status |
|---|---|
| IdcaEngine.checkEntry (live) | UNIFIED — order inserted inside fill tx |
| IdcaEngine.checkSafetyBuy (live) | UNIFIED — idem |
| IdcaEngine.checkPlusSafetyBuy (live) | UNIFIED — idem |
| IdcaEngine.checkRecoverySafetyBuy (live) | UNIFIED — idem |
| IdcaManualBuyService.addManualBuyToCycle (live) | UNIFIED — unique evidence key per registration; externalOrderId replay is a no-op |
| IdcaLiveAccounting.legacyPort (buy effect) | DELTA-WRITE converted — fresh-row increment, no more absolute overwrite |
| IdcaLiveAccounting.legacyPort (sell effect) | PENDING — still absolute read-modify-write (subtractive semantics need a dedicated sell-delta writer) |
| simulation paths | unchanged direct createOrder — crash-consistency irrelevant for synthetic fills |

### Known residual risks (honest, for the next iteration)
1. applyReconciledSellEffect: absolute write — an intervening atomic fill
   between read and write could theoretically be overwritten. Mitigations in
   place: expectedUpdatedAt optimistic revision (conflict throws instead of
   corrupting). Proper fix: applySellFillAccounting delta writer.
2. manageCycle skips ALL automation for needs_reconciliation cycles including
   risk-reducing exits — counter-audit wants exits preserved. Not yet changed.
3. Monetary-only uncertainty (unknown fees) does not gate exposure-increasing
   buys yet; structural uncertainty does (needs_reconciliation status).
4. updateCycle generic still permits absolute position writes in live with
   evidence — the delta paths exist but the absolute ones are not yet prohibited.

## Ronda certificación final (SHA a9870dc1) — writers de registro manual

| Writer | Campos contables | Modo | Identidad fill | Transaccionalidad/invariantes | Estado |
|---|---|---|---|---|---|
| `IdcaRepository.recordUnverifiedManualBuy` | NINGUNO — no altera posición ni coste | live | n/a (sin evidencia aún) | Una transacción: orden pendiente + flag incertidumbre ciclo + evento; scope/for-update; dedupe por registrationId y por exchangeOrderId | CORRECTO |
| `IdcaRepository.promoteVerifiedManualBuy` | totalQuantity, capitalUsedUsd, totalCostBasisUsd, avgEntryPrice, buyCount | live | ids venue auténticos obligatorios; manualreg: rechazado; ámbito compartido locks; orden/ciclo exactamente coherentes; registro original preservado en auditoría; incertidumbre ajena preservada (ronda 5) | Una transacción: lock ciclo+orden, reclamación fills, update misma fila (nunca segunda), delta exacto, invariantes, replay no-op, ids distintos conflicto | CORRECTO |
| `IdcaManualBuyVerification.verifyPendingManualBuys` | (orquestador — no escribe) | live | vinculación exigida por externalOrderId propio | Sin evidencia/orderId/cantidad incoherente → pendiente; coincidencia de importe ajena jamás promueve | CORRECTO |

Cobertura: idcaP0ManualBuyVerification.test.ts 6/6 (pendiente perpetuo, evidencia ausente, promoción exacta única + replay no-op + fila única, coincidencia ajena, cantidad incoherente, rechazo sintético forzado).

