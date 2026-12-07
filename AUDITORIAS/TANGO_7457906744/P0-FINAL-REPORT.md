# TANGO — IDCA P0 CONTABLE DEFINITIVO — FINAL EXECUTION REPORT

Date: 2026-12-07. Branch: `candidate/idca-accounting-p0-20261207`. Execution base: `505cbec0d856adef0909b6b8933fe9459ce22401` (verified remote HEAD) + prior functional fix `240631051b7bc5518e7856415e0cafcb939a08ea` (preserved, not modified).

This report covers the integral P0 intervention. It does NOT declare the engine approved or the candidate operative; final approval belongs to the user after independent counter-audit on GitHub.

## 1. Canonical accounting engine (order section 3)

New module `server/services/institutionalDca/IdcaCanonicalAccounting.ts` — single rebuild mechanism used by startup reconciliation, historical cleanup and position recalculation. It distinguishes:

- buys vs sells (a sell never increments inventory, never rebuilds as a buy);
- cumulative quantities vs deltas (`IdcaLiveAtomicApply` now validates deltas: rejects negative/non-finite deltas and qty<=1e-12 with nonzero amounts);
- gross vs net quantity; base-asset vs quote-asset fees;
- capital invested, pending cost, average price, realized/unrealized PnL, reserves, unknown evidence.

Unknown evidence is never coerced to zero; rows carry `feeSource='legacy_unknown'` + `needsVerificationReason`.

Rewired consumers: `IdcaStartupReconciliationService` (3 recalc sites incl. `voidPhantomBuyAndRecalculateCycle`, `recalculateCycleExcludingOrder`), `IdcaHistoricalDuplicateCleanupService`.

## 2. Mandatory reproduction (section 4) — before/after

`__tests__/idcaCanonicalAccountingJourney.test.ts` — disposable PGlite, Drizzle, real repo paths, 9 steps: partial buy cumulative 0.4 -> terminal cumulative 1.0 -> partial sell -> startup reconciliation -> cleanup -> repeated startup -> repeated cleanup -> terminal sell -> full replay. Inventory, capital, cost, average price, PnL, fees and order counts asserted after every step.

- BEFORE the fix: FAILED (qty 1 vs expected 0.7 after sell — cleanup/startup summed sell rows as inventory). Evidence: `p0-journey-before-fix.json`.
- AFTER: PASSES, included in final suite.

## 3. Fees and late ledger (section 5)

- Candidate migration `db/candidate-migrations/099_idca_accounting_adjustments.sql` — disposable DB ONLY, never applied to any operational DB.
- `IdcaAccountingAdjustmentLedger.ts` — durable, idempotent adjustments: late fees (base/quote), rebates, corrections; duplicate and out-of-order events coalesce by natural key; full traceability.
- Zero-confirmed vs unknown-fee distinguished everywhere; no invented FX rates; no reconstructed evidence.

## 4. Safe manual editing (section 6)

`updateCycleWithEditAudit`: closed whitelist (23 fields), qty/capital/cost coherence validation, concurrent revision control (`expectedUpdatedAt`), transactional row locking, serialization against new fills (edit rejected while fills in flight / pending intents), before/after audit rows, full rollback on error, rejection of incompatible modifications. Client modal + hook + routes pass the revision token.

`repo.updateCycle` now REFUSES accounting fields without an explicit `accountingWriter` tag — no route can bypass accounting protection through a generic update. All engine call sites tagged (see inventory).

## 5. Phantom recovery (section 7)

`IdcaPhantomRecovery.ts` — full path from phantom position to linked recovery on real evidence: unambiguous cycle+intent linkage, no duplication of quantities/orders/capital, idempotent recovery, preserved traceability (original phantom row retained), confirmation forbidden on insufficient evidence.

## 6. Uncertainty propagation (section 8)

`accountingCertainty` exposed on cycle detail and list API; uncertain results never rendered as confirmed. FISCO/ORION contracts documented in the writer inventory section D — not modified, per the order.

## 7. Test matrix (section 10)

| Scenario | Where | Result |
|---|---|---|
| cumulative partial buy / successive buys / multi-entry DCA | journey + `idcaP0AccountingWriters` | PASS |
| successive partial sells / terminal close | journey + writers | PASS |
| restart during reconciliation / replay after restart | journey steps 4-9, real-PG crash replay | PASS |
| repeated cleanup | journey steps 5/7 | PASS |
| late fees / rebates / duplicate / out-of-order events | writers (ledger) | PASS |
| phantom recovery | writers | PASS |
| concurrent edit with fills | writers (edit coherence/concurrency) | PASS |
| two concurrent reconcilers / concurrent buyers same cap | real embedded Postgres 18 (`idcaP0RealPgWriters`, `idcaRealPgConcurrency`) — exactly one reservation | PASS |
| mid-transaction failure | PGlite induced-failure rollback | PASS |
| insufficient historical evidence | journey legacy-evidence guard | PASS |
| pair/mode isolation / double-accounting protection | atomic-apply scope failsafes | PASS |

## 8. Validation results (section 12)

- IDCA suite (server/services/institutionalDca): **482 passed / 0 failed / 0 pending — 139/139 suites** (`p0-definitive-idca-suite.json`, success=true). Earlier reference was 455; the delta is new P0 tests. This is evidence, not proof of closure.
- TypeScript `tsc --noEmit`: see `p0-validation-final.json`.
- Build: see `p0-validation-final.json`.
- General suite: 7559 tests — 7459 passed / 43 failed / 36 pending (`p0-general-suite.json`). Baseline comparison executed on the pre-P0 commit `505cbec` (`p0-baseline-505cbec-failing-suites.json`): the SAME 24 files produce the SAME 43 failed tests before the P0 intervention. **Zero new failures introduced.** The failures are pre-existing baseline defects in spot/grid/telegram/portfolio areas untouched by the candidate diff, plus time-dependent assertions and suite-collection infrastructure errors; their individual reconciliation is a separate tracked CASCADE task outside P0 scope. No test weakened, skipped or modified to obtain green results. The only test expectation updated was `idcaBuyRouteGuards` for the legitimate new `updateCycle` third argument (writer tag) — a signature change, not a weakening.
- `git diff --check`: clean.
- Infrastructure note: embedded-postgres `initdb` can collide under parallel disposable-cluster boot; a bootstrap-only retry was added to two test setups. Assertions untouched.

## 9. Branch divergence and integration plan (section 11)

Verified via git refs on 2026-12-07:

- Candidate vs `origin/main`: **213 ahead / 43 behind** (unchanged since verification — main received no new commits during execution).
- The 43 main-only commits are **docs-only** (`docs/auditorias` catalog 2026-11-17..20, README, work orders). Zero code files. **Zero conflict risk on code.**
- PR #23 `feature/nexa-integral-20261127`: 4 ahead / 4 behind candidate. The 4 unique commits: 3 audit-doc commits (append-only files under `AUDITORIAS/TANGO_7457906744/`) + `2dc33cf` trailing-buy/ladder JSON preservation fix in `EntradasTab.tsx`. **Conflict point: `client/src/components/idca/EntradasTab.tsx`** — both branches modified it (candidate: edit-coherence modal/revision token; PR23: JSON preservation). Resolution path: merge both changesets — they touch different logic blocks (PATCH reconstruction vs edit submission); expected low difficulty but must be manual. Audit docs are append-only, trivially resolvable.
- PRs #27/#28: `gh` CLI remains unauthenticated; branch mapping cannot be verified from refs alone. Plausible related refs exist (`audit/idca-web-completa-20261207`, `feature/idca-entry-optimization-v1`, `audit/market-data-sources-20261127`) — **documented as unverified**, no assumption made.
- Integration plan (NOT executed): (1) merge `origin/main` first — trivial, docs-only; (2) then reconcile PR23's 4 commits — manual resolution of EntradasTab.tsx, keeping both the JSON-preservation spread and the edit-coherence revision token; (3) re-run full IDCA suite + tsc on the merge result in a disposable worktree before any further step. No merge/rebase/cherry-pick executed per the order.

## 10. Defects corrected (review 7480725733 blockers)

1. Side-evidence guard — DONE previously in `2406310`, preserved and covered.
2. Startup/cleanup recalculations duplicating cumulative quantities and mixing sells into inventory — CORRECTED via canonical engine (journey-proven).
3. Manual edit coherence/concurrency — CORRECTED (transactional, revision-controlled, coherence-validated).
4. Uncertainty propagation — CORRECTED for engine/API consumers; FISCO/ORION contracts documented unmodified.
5. Late fee/rebate ledger + phantom recovery — CORRECTED (durable idempotent ledger + linked recovery).

## 11. Pending defects / residual risks (honest)

- Engine tagged writers are guarded but not every partial-exit branch is yet unified under the canonical rebuild — residual medium risk flagged for counter-audit (inventory section E).
- PRs #27/#28 branch mapping unverified (gh unauthenticated).
- GitHub issue #22 comment not posted — `gh` unauthenticated; all evidence published in-branch via Git SSH instead.

## 12. Prohibitions respected

No VPS, no operational/real DB, no production/staging, no real orders, no merge, no deploy, no PR state changes, no push to main, no Grid/SPOT/Telegram changes, no UX redesign, no APK work, no prior fixes deleted, no test weakened. Commits/pushes only to `candidate/idca-accounting-p0-20261207` via Git SSH, paths-only `git add`.

## 13. ADDENDUM — SUBSANACIÓN DE CONTRAAUDITORÍA INDEPENDIENTE (2026-12-07, segunda intervención)

La contraauditoría del commit `0321136` detectó cinco grupos de defectos. Subsanación implementada y probada en DB desechable:

### Grupo 1 — Escritores contables (contrato cerrado)

- Nuevo módulo `IdcaAccountingWriterContract.ts`: registro CERRADO de escritores autorizados. Una etiqueta no vacía ya no es suficiente: etiqueta desconocida → `IDCA_ACCOUNTING_WRITER_NOT_AUTHORIZED`; campo fuera del contrato del escritor → `IDCA_ACCOUNTING_FIELDS_OUTSIDE_CONTRACT`; modo no declarado → `IDCA_ACCOUNTING_MODE_REQUIRED`; modo prohibido → `IDCA_ACCOUNTING_MODE_FORBIDDEN`; escritura live de posición sin evidencia → `IDCA_ACCOUNTING_LIVE_REQUIRES_EVIDENCE`; modo declarado discordante con el persistido → `IDCA_ACCOUNTING_MODE_MISMATCH`.
- Toda escritura contable corre en una transacción con `SELECT ... FOR UPDATE`, validación de invariantes de la fila fusionada (cantidades finitas no negativas, cero-cantidad sin capital, coste base ≥ capital, coherencia avg=capital/qty al 2%, buyCount entero coherente) y concurrencia optimista opcional (`expectedUpdatedAt` → `IDCA_ACCOUNTING_REVISION_CONFLICT`). Cualquier violación revierte todo.
- Separación LIVE/SIMULATION explícita por escritor: los escritores de salida del motor (`executeTrailingExit`, `executeBreakevenExit`, `closePlusCycle`, `closeRecoveryCycle`, `manualCloseCycle`, `armTakeProfit`, `IdcaExitExecutor`) tienen prohibido escribir contabilidad en live — en live la aplica exclusivamente la transacción atómica del reconciler (TANGO-5 verificado en el código).
- **Demostración clave exigida**: las compras live del motor ya no recomputan ni sobrescriben cantidades contabilizadas por fills. `applyBuyFillAccounting` aplica qty/coste como DELTA sobre la fila FRESCA bloqueada — los incrementos conmutan con fills concurrentes (prueba: fill intermedio aplicado directamente en la fila + delta del motor calculado sobre datos obsoletos → resultado exacto, sin pérdida ni duplicación). `avgEntryPrice` usa la definición canónica capital/qty, coherente con el motor canónico y el escritor atómico.
- Sitios convertidos a delta-write: `checkEntry` (promoción del provisional), `checkSafetyBuy`, `checkPlusSafetyBuy`, `checkRecoverySafetyBuy`, `IdcaManualBuyService` (además con revisión optimista — el operario reintenta en conflicto). `IdcaLiveAccounting.legacyPort` pasa modo+evidencia+revisión del ciclo leído.
- Auditoría de los 12 escritores listados: todos clasificados en el inventario (sección F del inventory).

### Grupo 2 — Motor canónico

- `fees ?? 0` ya no puede ser cero silencioso: contrato cerrado de fee-evidence. Fuentes confirmadas live (`exchange_api`, `venue`, `manual`), simulación (+`estimated_preset`/`inferred`), cero confirmado solo con fuente `none`/`zero_confirmed` y fee 0/nula. Vacío, desconocido, estimado-en-live o amount ausente → incertidumbre explícita (`fee_evidence_unknown`, `fee_amount_missing`).
- Estados de ejecución admitidos por ALLOWLIST cerrada (`filled`, `partial`, `partially_filled`, `reconciled`, `verified`, `simulated` + legacy inciertos) — lo desconocido no se cuenta NI se descarta en silencio: incertidumbre estructural.
- La comparación `unchanged` incluye ahora `avgEntryPrice` y el propio texto de motivos bloqueados (no quedan desactualizados).
- Datos legacy acumulativos: solo el incremento sobre el máximo acumulado por exchange order — una fila nunca re-suma `executedQuantity` acumulada (prueba con 0.4→1.0 y duplicados exactos).
- Rebuild incierto estructural: NO sobrescribe agregados — conserva la última contabilidad válida, marca `accounting_uncertain` con motivos y mantiene el bloqueo. Incertidumbre solo-de-fees escribe numéricos provisionales marcados. Protección cero automático: inventario previo jamás se anula con filas excluidas pendientes. Ciclo importado sin órdenes: `no_order_evidence` + preservación total.
- Ajustes huérfanos (orden inexistente en el ciclo) bloquean el rebuild (`adjustment_orphan`); ajustes pendientes solo marcan incertidumbre.
- `partialSellCount` reconstruido coherentemente (solo ventas no cerradas). Redondeos: los dicta el schema (numeric(18,2) USD, numeric(18,8) qty) — documentado, sin doble redondeo.

### Grupo 3 — Ledger tardío/rebates y reconciler (auditoría conjunta)

Verificado: el reconciler detecta variación de fee con cantidad inalterada (`late_fee_adjustment_ledger_required`); el atomic apply la enruta al ledger durable (`recordAccountingAdjustmentInTx`, tipos `late_fee`/`rebate`, idempotente por `evidence_id`, fail-closed si falta la tabla). Ajustes con orden no resuelta quedan `pending_review` — nunca confirmados en silencio — y el rebuild canónico los incorpora solo cuando son confirmed y no huérfanos. Sin conversión inventada: `quote_amount_usd` NULL permanece pendiente.

### Pruebas nuevas (PGlite desechable, caminos reales)

`idcaCounterauditFixes.test.ts` — 12 pruebas: legacy acumulativo incremental, allowlist de estados, contrato de fees, huérfanos, importado sin órdenes, estructural-no-sobrescribe, protección-cero, fee-level provisional, partialSellCount, delta-write conmutativo con fill intermedio, rechazos live sin evidencia/delta inválido/modo discordante, concurrencia optimista. `idcaP0AccountingWriters` ampliado: rechazo de etiqueta no registrada, modo requerido/prohibido/discordante, campo fuera de contrato, invariante violado sin persistir.

### Estado de validación

Ver `p0-counteraudit-validation.json`. La intervención toca exclusivamente `server/services/institutionalDca/**` y sus tests — la comparación baseline de la suite general del P0 anterior sigue siendo la referencia válida para áreas no-IDCA (spot/grid/telegram/portfolio), pues ningún archivo de esas áreas cambió.
