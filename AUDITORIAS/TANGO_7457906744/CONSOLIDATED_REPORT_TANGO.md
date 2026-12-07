# TANGO 7457906744 — Consolidated Report

Generated: 2026-12-07  
Scope: IDCA web simplification, ORIÓN QA APK, Market Intelligence #26, dependency isolation, accounting P0 review.

## 1. Estado inicial y final

- **Initial state:** checkpoint `4392aab607b820205da0e42eff45b1806077a290` on `feature/nexa-integral-20261127` (PR #23), with uncommitted WIP from prior audit work.
- **Final state (local + remote):** `feature/nexa-integral-20261127` pushed through `12199ff` (PR #23 remains draft); isolated test environment under `AUDITORIAS/TANGO_7457906744/test-env/`; accounting candidate committed and pushed on `candidate/idca-accounting-p0-20261207` (`c250945`) in worktree `nexa-accounting-test`; contra-audit evidence `666fba7` (branch `audit/idca-web-completa-20261207`) incorporated.
- **Not deployed, not merged, not approved.** `gh` CLI remains unauthenticated for API/PR comments; `git` SSH push works and was used to publish commits.

## 2. Ramas y PR

| PR | Branch | HEAD | Status |
|----|--------|------|--------|
| #23 | `feature/nexa-integral-20261127` | `12199ff` | Open, draft, not merged |
| — | `candidate/idca-accounting-p0-20261207` | `c250945` | Candidate only, pushed for review; NOT for merge |
| #25 | `feature/orion-apk-20261128` | `94e2b71` | Open, draft, not merged |
| #22 evidence | `audit/idca-web-completa-20261207` | `666fba7` | Independent contra-audit; incorporated, not transplanted |
| #27 | `codex/idca-cycle-trace-20261202` | `380d72ad2aa2a65da2ab0b65097fbe5810f80be1` | Reference only; not transplanted |
| #28 | `codex/orion-cycle-trace-20261202` | `83cbd9202f1d6d56c677170c6302e82c17700ebd` | Reference only; not transplanted |

## 3. SHA completos

- `feature/nexa-integral-20261127` HEAD (pushed): `12199ff` — docs: accounting proposal update with worktree candidate evidence
- Accounting candidate (pushed, isolated worktree): `c250945` on `candidate/idca-accounting-p0-20261207`
- Contra-audit incorporated: `666fba7bc32fc57d458b3b85d5cdfafe8b07594e` on `audit/idca-web-completa-20261207`
- Prior commits: `31c6837`, `bd009f6`, `bf91f43`, `a6af454`, `756ef84`, `6afe98a`, `8be5c64`, `511d255`, `872cf25`
- Prior checkpoint: `4392aab607b820205da0e42eff45b1806077a290`
- Parent of prior checkpoint: `9030244652531d1e26983b1810f3c59395e120e2`
- ORIÓN checkpoint: `94e2b71a5f47baf35a521395c613b27bb5d963b6`

## 4. Inventario semántico IDCA

- **Tooling:** `AUDITORIAS/TANGO_7457906744/inventory-parameters.mts` → `parameter-inventory.json/.csv`
- **Semantic review:** `AUDITORIAS/TANGO_7457906744/generate-semantic-inventory.mjs` → `parameter-semantic-inventory.json/.md`
- **Coverage:** 91 fields (60 global, 31 asset-scoped), 8 default objects.
- **Categories:**
  - A (essential controls): 16
  - B (advanced controls): 34
  - C (UI/metadata/simplification candidates): 41
- **Fields with no static consumer:** 18 (listed in `parameter-semantic-inventory.json`).
- **Limitations:** Static property references do not prove runtime consumption; endpoint paths are inferred; allowed ranges are heuristics; REAL/SHADOW applicability depends on runtime mode.

## 5. Diseño consolidado IDCA

- **Status:** Partial. Common patterns applied to modals (explicit save, validation, confirmation, loading state, contextual info). Full consolidated redesign of all tabs/screens is **not complete**.
- **Completed in this pass:**
  - `AddManualBuyModal.tsx`: form reset on open/cycle change, mode badge, validation errors, explicit acknowledgment.
  - `EditImportedCycleModal.tsx`: numeric validation, mode badge, validation errors, payload uses actual acknowledgment state.
  - `IdcaCycleExitModal.tsx`: duplicate confirmation removed in prior commit `4392aab`.
- **Pending:** Unified navigation/form/draft architecture across all tabs; verification of pair switching during pending requests, late responses, reloads, cancellations, HTTP errors; controls without data must explain why.

## 6. Modales corregidos

| Modal | Changes | Validation |
|-------|---------|------------|
| `IdcaCycleExitModal.tsx` | Removed duplicate confirmation modal (commit `4392aab`) | Harness 18/18 |
| `AddManualBuyModal.tsx` | Added reset-on-open, mode display, validation errors | TypeScript check passed; not directly covered by harness |
| `EditImportedCycleModal.tsx` | Added numeric validation, mode display, validation errors, corrected acknowledgment payload | TypeScript check passed; not directly covered by harness |

## 7. Inventario de escritores contables

- **Document:** `AUDITORIAS/TANGO_7457906744/accounting-writer-inventory.md`
- **Key writers:**
  - `IdcaRepository.ts`: `createCycle`, `updateCycle`, `deleteCycle`, `createOrder`, `createEvent`, `resetSimulation`, `deleteOrder(s)`, `createImportedCycle`, `updateCycleWithEditHistory`, `recordCycleObservation`.
  - `IdcaLiveAtomicApply.ts`: `applyReconciledOutcomeAtomic` (raw SQL transaction).
  - `IdcaLiveOrderReconciler.ts`: orchestrates atomic apply.
  - `IdcaStartupReconciliationService.ts`: `voidPhantomBuy`, `reconcileBtcCycle24Fills`, `blockCycleForManualReview`, order status markers, cycle recalculation.
  - `IdcaHistoricalDuplicateCleanupService.ts`: duplicate sell cleanup with backup/recalc.
- **Gaps identified:** manual edit path can bypass atomic apply; startup reconciliation uses different aggregation logic; `phantom_voided` transition to real fill not explicitly handled; camelCase/snake_case normalization needed.

## 8. Propuesta contable

- **Status:** Isolated proposal only; **not adopted**.
- **Files:** `live-fee-pipeline-proposal.mts`, `verify-live-fee-pipeline.mts`, `live-fee-pipeline-proposal.patch`.
- **Scope:** Fixes quote-USD fee cost basis (100 USD buy + 1 USD fee → cost 101), explicit zero fee handling, fee evidence durability, partial fill catch-up, stale concurrent reconciliation, late fee pending.
- **Validation:** PGlite 13/13, disposable PostgreSQL 13/13 (see below).
- **Blocking gaps:** Integration with manual edits, startup reconciliation, historical cleanup, and `phantom_voided` transitions remains unverified.

## 9. Resultados PGlite y PostgreSQL

| Engine | Result | Evidence |
|--------|--------|----------|
| PGlite | 13/13 | `live-fee-pipeline-proposal.json` |
| Disposable PostgreSQL (multiconnection) | 13/13 | `live-fee-pipeline-real-pg.json` |
| Real PG crash/replay (prior) | 5/5 | `real-pg-crash-replay.json` |

## 10. Pruebas de integración

| Suite | Result | Evidence |
|-------|--------|----------|
| IDCA Vitest battery | 500 records (5 legacy aggregates + 495 modern) | `idca-current.json`, `legacy-vitest-current.json`, `legacy-cli-results.json` |
| React component harness | 18/18 | `harness-results.json` |
| Forced negative control | exit 1 | `harness-forced-negative.json` |
| Baseline negative (immutable ref) | exit 1, 4 expected defects | `harness-baseline-corrected-assertions.json` |
| PnL proposal | pass | `pnl-proposal.json` |
| PnL negative control | exit 1 | `pnl-negative.json` |
| Live accounting proposal | pass | `live-accounting-proposal.json` |
| Network guard | pass | `network-guard.json` |
| Security | 90/90 | `security-after-guard-fix.json` |
| ORIÓN server | 77/77 | `orion-dev/orion-server-rerun.json` (rerun 2026-12-07) |
| ORIÓN node | 70/70 | `node --test tests/*.test.mjs` from `orion-dev/orion` (rerun 2026-12-07) |
| TypeScript | exit 0 | `npm run check` |
| Build | exit 0 | `npm run build` |
| Root `npm test` | 45 failed / 7437 passed / 36 skipped (pre-existing failures in spot/auth/idca integration suites; unrelated to audit changes) | terminal output 2026-12-07 |

## 11. Estado ORIÓN

- **Branch:** `feature/orion-apk-20261128`
- **Checkpoint:** `94e2b71` — `fix(orion): preserve honest execution and observation traceability`
- **QA APK:** `orion-0.4.11-qa-200553214e1bd215.apk`
  - SHA256: `200553214e1bd21590a1c7c7800eae2f650a4289762bf0836cb081c45385f111`
  - VersionName: `0.4.11-qa`
  - VersionCode: `18`
- **Status:** Built and locally verified; server tests 77/77 and node tests 70/70 rerun on 2026-12-07; **not uploaded, not installed on Pixel 9, not approved**.
- **Pending:** Full contract/tab/notification QA, visual evidence, physical device test.

## 12. Market Intelligence #26

- **Status:** Blocked. Issue #26 and PR comments cannot be read because `gh` CLI is unauthenticated and public GitHub API returns 403.
- **Action required:** User must run `gh auth login`; then re-run issue read and complete authorized work.

## 13. Dependencias justificadas

- **Root manifest restored:** `package.json`/`package-lock.json` now match parent `9030244` for harness-only changes.
- **Isolated test environment:** `AUDITORIAS/TANGO_7457906744/test-env/` contains `@testing-library/react@16.1.0`, `jsdom@25.0.1`, `embedded-postgres@18.1.0-beta.15`, `vitest@4.1.12`, `@testing-library/dom`, `vite`, and type stubs.
- **Justification:** These packages are test-only; they do not belong in the bot runtime manifest. The harness aliases resolve them from `test-env/node_modules` without copying components.
- **Vulnerability report:** `AUDITORIAS/TANGO_7457906744/vulnerability-report.json/.md`
  - Production audit (`npm audit --omit=dev`): 27 vulnerabilities (3 critical, 11 high, 11 moderate, 2 low).
  - Candidate identical to parent: yes.
  - Full audit: 43 vulnerabilities (includes dev-only).

## 14. Archivos modificados (this pass)

- `package.json`, `package-lock.json` — restored to parent state for harness deps.
- `AUDITORIAS/TANGO_7457906744/test-env/package.json`, `test-env/package-lock.json`, `test-env/node_modules/` — new isolated environment.
- `AUDITORIAS/TANGO_7457906744/harness/vitest.config.ts` — aliases for isolated packages.
- `AUDITORIAS/TANGO_7457906744/run-evidence.mts` — uses isolated vitest path.
- `AUDITORIAS/TANGO_7457906744/verify-live-fee-pipeline.mts` — imports `embedded-postgres` from isolated env.
- `client/src/components/idca/AddManualBuyModal.tsx` — reset, mode badge, validation.
- `client/src/components/idca/EditImportedCycleModal.tsx` — validation, mode badge, acknowledgment fix.
- `client/src/components/idca/EntradasTab.tsx` — wired trailing buy advanced controls (maxWaitMinutes, cancelOnRecovery) to draft state and save payload.
- `AUDITORIAS/TANGO_7457906744/generate-vulnerability-report.mjs` — new.
- `AUDITORIAS/TANGO_7457906744/vulnerability-report.json/.md` — new.
- `AUDITORIAS/TANGO_7457906744/generate-semantic-inventory.mjs` — new.
- `AUDITORIAS/TANGO_7457906744/parameter-semantic-inventory.json/.md` — new.
- `AUDITORIAS/TANGO_7457906744/accounting-writer-inventory.md` — new.
- `AUDITORIAS/TANGO_7457906744/audit-candidate-prod.json`, `audit-candidate-all.json` — new.

## 15. Evidencias

- `environment-results.json` — versions and case results.
- `harness-results.json`, `harness-forced-negative.json`, `harness-baseline-corrected-assertions.json`.
- `pnl-proposal.json`, `pnl-negative.json`.
- `live-accounting-proposal.json`.
- `live-fee-pipeline-proposal.json`, `live-fee-pipeline-real-pg.json`.
- `network-guard.json`.
- `vulnerability-report.json/.md`.
- `parameter-semantic-inventory.json/.md`.
- `accounting-writer-inventory.md`.

## 16. Riesgos

- **Accounting adoption risk:** Proposal not integrated with all writers; manual edits and reconciliation paths may bypass fee/cost-basis evidence.
- **phantom_voided risk:** Transition from voided to real fill not explicitly handled in proposal.
- **camelCase/snake_case risk:** Mixed raw SQL/Drizzle paths require consistent normalization.
- **Vulnerability risk:** 27 production vulnerabilities remain; critical/high items (e.g., `drizzle-orm` SQL injection, `ws` DoS, `zod` memory exhaustion, `proxy-addr` IP spoofing, `request` SSRF) require individual assessment before deployment.
- **UX redesign risk:** Full consolidated redesign not complete; current modal fixes are targeted, not architectural.

## 17. Bloqueantes

- **GitHub API/PR comments:** `gh` CLI unauthenticated; cannot read Issue #26 or post PR comments. `git` SSH push works (used for `12199ff` and `c250945`).
- **Full IDCA redesign:** Not complete; requires consolidated architecture across all tabs.
- **Accounting P0 adoption:** Candidate `c250945` covers atomic apply/reconciler/manual-buy fee evidence only; remaining writers (manual edit guard, startup reconciliation, historical cleanup, phantom_voided reopen, late-fee ledger) still open.
- **ORIÓN physical QA:** APK built but not installed/tested on Pixel 9.

## 18. Publicaciones

- **Published (git SSH):** `feature/nexa-integral-20261127` → `12199ff`; `candidate/idca-accounting-p0-20261207` → `c250945` (new branch, review only).
- **Pending:** PR #22 comment with exact results (requires `gh` auth or manual paste); ORIÓN APK upload (requires authorized signature + device test); Market Intelligence #26 work (issue content supplied by owner; no implementation authorized).

## 19. Contra-auditoría #22 (commit `666fba7`, `audit/idca-web-completa-20261207`)

Independent review of `adf3616` with 13 DOM reproductions; findings contrasted against `872cf25`:

**Already fixed at `872cf25` (recognized, not repeated):**
- BTC/ETH cross-pair draft contamination in Adaptive forms (`useIdcaPairDraft`).
- Double save in Adaptive parent callbacks.
- Duplicate close/TimeStop confirmation modals.
- Fee taker `0` coerced to `0.09` in `EjecucionTab` (finite/non-empty/non-negative validation).

**Still vigente at current HEAD (from code comparison, not re-tested):**
- `ConfigTab` hidden error state / stale-props JSON in distance editor.
- Direct `fetch` without authV2 headers in `useIdcaControls`, `useIdcaConfig`, `useIdcaAssetConfigs`, `IdcaHybridPanel`.
- `/config/effective` derives from sliders, not the effective resolver.
- `maxSafetyOrders` slider not consumed by `checkSafetyBuy` guard.
- Overlapping General/Compras controls; `entryUiJson.smartAdjustmentEnabled` not universal authority.
- History truncation (500 orders global) vs per-cycle detail population.
- Score 45/100 is heuristic diagnostic, not optimizer; expectancy camelCase/snake_case replica discrepancy (−21.2942 vs −21.2939).
- Navigation anchors (`idca-config-entry`, `idca-config-advanced`) target missing element IDs.
- Alert center circular navigation IDCA↔Telegram.

**Simplification design (from contra-audit, pending implementation):** four human decisions (capital, risk limits, management profile versioned, exit policy/horizon); merge Assisted/Dynamic/Distance/Confluence into one versioned resolver; single effective buy plan per cycle; single exit policy; remove execution-preview controls until real; effective-config object contract (`schemaVersion`, `policyVersion`, `configRevision`, `reasonCodes`) shared by UI/diagnostics/previews/engine. No auto-learning from score; shadow-only resolver testing before adoption.

## 19. Diferencias respecto a las órdenes anteriores

- Dependency isolation executed as ordered; root manifest restored; isolated env created.
- Vulnerability audit expanded to structured report with parent/candidate comparison.
- Semantic inventory generated with heuristic classification; not yet 100% manually verified.
- Modal improvements applied to remaining modals; full redesign still pending.
- Accounting writer inventory documented; integration proposal remains isolated.
- ORIÓN and Market Intelligence remain blocked or incomplete due to auth/device constraints.
