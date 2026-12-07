# TANGO continuity checkpoint — 4392aab dependency review

Observed on 2026-12-06. This checkpoint does NOT approve the candidate or authorize adoption, deploy or REAL operation. Local tracked audit changes and untracked evidence are preserved. No staging is pending.

## Git identity and dependency origins

- Repository: `C:/Users/JSLUI/nexa-integral`.
- Branch: `feature/nexa-integral-20261127`.
- HEAD: `4392aab607b820205da0e42eff45b1806077a290`.
- Direct parent: `9030244652531d1e26983b1810f3c59395e120e2`.
- Earlier verified upstream `origin/feature/nexa-integral-20261127`: `adf36161e0c8455568c3136b84df7cdd7be1e64d`.
- PR #23 uses this branch and retains the public draft status verified in the existing CONVERGENCIA record.
- PR #25 uses `feature/orion-apk-20261128` in separate worktree `C:/Users/JSLUI/orion-dev`, HEAD `94e2b71` and its separately verified public draft status; it does not consume the NEXA root package changes.
- PR #27, `codex/idca-cycle-trace-20261202`, and PR #28, `codex/orion-cycle-trace-20261202`, remain separate draft branches with no merge, rebase or transplant. Local heads were not freshly queried in this checkpoint.
- Remote publication of this checkpoint is pending; `gh auth status` returned exit 1 (no GitHub host session). Do not infer remote equality of the current HEAD from the previous push. No token, credential or repository authentication configuration was read or changed.

## Dependency-by-dependency justification and proposed disposition

The command `git diff 9034652531d1e26983b1810f3c59395e120e2 4392aab607b820205da0e42eff45b1806077a290 -- package.json` was executed against the actual parent. It added exactly three direct devDependencies and changed one version. No dependency was added to runtime dependencies. `npm ls jsdom @testing-library/react embedded-postgres --all --json` returned only these three as direct roots; Vitest depends on jsdom and the DOM library explicitly declares `@testing-library/dom` as its own peer. This disproves a need to add Vitest DOM support or testing-library/dom as another direct root.

| Added package / version | Purpose and evidence | Requirement | Proposed disposition |
|---|---|---|---|
| `@testing-library/react@16.1.0` | Harness components.test.tsx imports fireEvent/render/screen/waitFor; setup.ts imports cleanup. Required by the existing harness for actual mounted components/hooks, not merely callbacks. npm metadata MIT license; React 18/19 peer compatible. | Permanent if DOM component tests become part of the repo; otherwise audit-only. Does not justify changing runtime dependencies. | Prefer audit-only now, with exact test-only package manifest/lock and root dependency isolation. No deletion or version downgrade of assertions. |
| `jsdom@25.0.1` | harness/vitest.config.ts sets environment jsdom; setup.ts provides DOM stubs. Needed to execute browser component interactions and event handling. | Permanent only with the same DOM harness decision. Vitest also declares jsdom peer `*`. | Audit-only unless DOM tests are adopted; no runtime usage or new UI runtime dependency. |
| `embedded-postgres@18.1.0-beta.15` | Disposable real PostgreSQL test runner used by idcaRealPgConcurrency.test.ts and live-fee-pipeline-real-pg.json evidence. Does not contact real DB; binary packages and pg transport are dependencies. npm metadata MIT license; engines node>=16. | Permanent only if real PG concurrency tests are retained as an executable suite. Current package change is not required for already available PGlite checks. | Audit-only / test infrastructure, not a bot dependency. Its beta version must remain explicit if adopted; no upgrade/removal of tests inferred. |
| `vitest` `^4.0.17` to exact `4.1.12` | Existing project test runner, not an added package. The recorded React harness and root checks ran 4.1.12; 4.1.12 is MIT and Node ^20/^22/>=24. New version should not be represented as the previously frozen 4.0.17 environment. | Existing project dependency; test-only, never bot runtime. | Restore the previous root specifier/lock until test infrastructure is deliberately adopted; record the actual installed executable separately and preserve identical assertions. |

`npm audit --omit=dev --json` exited 1 and reports **27 vulnerable packages**: low 2, moderate 11, high 11, critical 3 (including dependencies). The prior whole-audit report reported 41 (3 low, 16 moderate, 18 high, 4 critical). These counts are not a vulnerability differential attributable solely to the three packages: the audit tree and report scope changed. No remediation or safe assignment of newly introduced vulnerabilities was performed. Production impact has not been validated. The raw audit output was temporary terminal evidence, not a retained evidence artifact.

Important reproducibility finding: `npm ls jsdom @testing-library/react embedded-postgres --all --json` reports jsdom 25.0.1 as a dependency of vitest in the installed tree. Restoring the root `vitest` specifier alone may not restore its previously installed 4.0.17 executable. A test-only install is required before declaring that isolation complete. No install has yet been performed in this checkpoint.

## Proposed next checkpoint, not yet implemented

1. Keep the existing source corrections and historical 4392aab checkpoint untouched; do not rewrite/rebase/force push.
2. Prepare a separate test-only package manifest/lock and script under AUDITORIAS, resolve with `npm install --prefix ... --package-lock-only` or an equivalent non-runtime package root, then install only that fixture root if needed. Record resolved versions, lock hash, actual executables and changed source/test hashes.
3. Re-run **the same harness cases and same assertions**, including candidate positive tests, independent forced negative control, immutable baseline and network guard. If older vitest/jsdom is incompatible with existing JSX/config, report the incompatibility rather than weakening tests or silently upgrading.
4. Once proven, restore root package.json/package-lock.json to their exact parent dependency declarations by reviewed edit; never use broad dependency upgrade/audit fix. This does not erase the historical 4392aab checkpoint or authorize rewriting history.
5. Distinguish historical evidence generated under 4392aab from the new isolated-environment evidence. Preserve necessary exact result JSON; temporary captures/residue require content comparison before removal. No files were deleted in this checkpoint.

## Artifact disposition and inventory

Versioned reports preserve original commands, expected/actual status and some source hashes; they do not prove every raw stdout was retained. Root results and per-case JSON contain results/error text rather than consistently complete raw streams. `sourceHashes` is a selected-file list, not a hash of all sources or dependencies. Do not claim full byte-level reproducibility from these files alone. Keep source scripts/configs, sanitized machine-readable outcomes and selected raw captures needed for independent reproduction; avoid duplicate redacted logs with secrets. Residue review remains pending; no deletion performed.

`inventory-parameters.mts` supports `--audit`, regenerating parameter-semantic-review.json from parameter-inventory.json without database/network access. Execution exited 0 with **91 fields (60 global / 31 asset), 8 default objects**, and explicit `semanticColumnsComplete:false`. This is static discovery metadata and a pending-column ledger, NOT the requested complete semantic inventory/design. The raw references remain in parameter-inventory.json/CSV; generated schema-fixtures.json contains schema defaults, never current bot parameters.

## Preserved state and exact continuation

- CONVERGENCIA.md and idcaRealPgConcurrency.test.ts have local tracked changes; no stage/commit.
- Existing untracked audit scripts/results, ORION worktree artifacts and unrelated regr-out.txt/tsc-out.txt are preserved.
- Current local changes include parameter-semantic-review.json and edited inventory script; these are audit-only.
- Market Intelligence #26, full semantic/design completion, complete modal/pass coverage, real-engine accounting integration, ORION complete validation/package and consolidated validations remain pending, not approved or closed.
- GitHub comments/API remain inaccessible because gh has no session; no bypass attempted. Pending publications: this dependency checkpoint and later consolidated delivery. Existing public comments/attachments are not refreshed here.
- Public Issue #26 reading/addenda, PR local heads and fresh remote publication cannot be completed without restored gh authentication. Preserve state and continue independent local analysis rather than repeat already accepted audits.

## Evidence checked in this checkpoint

- `git show --stat --oneline --summary 4392aab` and `git show --stat --oneline 94e2b71`: exact scope.
- `git log -1 --format=%H%n%P`, `git status --short --branch`: local identity/dirty state.
- `git diff 9030244652531d1e26983b1810f3c59395e120e2 4392aab607b820205da0e42eff45b1806077a290 -- package.json AUDITORIAS/TANGO_7457906744/environment-results.json`: package delta and recorded versions.
- package.json/lock, environment-results.json, run-evidence.mts, harness config/setup/test imports and earlier audit config read.
- `npm ls jsdom @testing-library/react embedded-postgres --all --json` (exit 0), npm metadata queries (exit 0), `npm audit --omit=dev --json` (exit 1), `node AUDITORIAS/TANGO_7457906744/inventory-parameters.mts` (exit 0), `node AUDITORIAS/TANGO_7457906744/inventory-parameters.mts --audit` (exit 0).
- No tests/build, runtime/configuration changes, real DB/network service access, source mutation outside audit files, delete, commit or push in this checkpoint.
