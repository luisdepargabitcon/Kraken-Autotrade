# CANDIDATO INTEGRAL AISLADO — IDCA + SPOT + GRID + ORIÓN

**Orden:** Issue #29 comment-7836324254 (PROTOCOLO 1, ensayo integral aislado).
**Plan maestro:** comment-7836001461 (incorporado por referencia).
**Rama de ensayo:** `integration/bot-integral-20261218` (worktree `C:\Users\JSLUI\nexa-bot-integral`).
**Base "C":** `5a63e398` — candidato IDCA P6 congelado (validado `aeccfbea`, aceptado comment-7827651865).
**Certificaciones heredadas intactas:** IDCA P0–P6 (`aeccfbea`); nada del material certificado se revirtió.

**Estado:** CANDIDATO INTEGRAL AISLADO — PENDIENTE DE TANGO.

## Alcance ejecutado

| Fase | Resultado | Evidencia |
|---|---|---|
| A1 SPOT MAX1 | Portado de `d97a3ead` + adaptado a C | commit `338ab649` |
| A2 SPOT R14–R16 | **Diferido** (evidencia abajo) | §A2 |
| A3 GRID | Verificado: origen por detrás de C en las 6 rutas | §A3 |
| A4 Gate deuda | 3 fallos SPOT = deuda histórica idéntica en base C | §A4 |
| B ORIÓN lectura | Integrado: routes+setup+marketContext+authV2+BFF | §B |
| C ORIÓN avisos | Productor causal ya corregido + app + tests 70/70 | §C |
| D Migraciones ensayo | 11/11 aplicadas en PG desechable | `trial_migrations.json` |
| E Entrega | Este manifest + BITACORA/CONTINUATION + #29 | §E |

## A1 — SPOT MAX1 (commit `338ab649`)

Portado de `fix/spot-single-lot-per-pair` (`f2df97f3`+`d97a3ead`), **adaptado** a la frontera durable de C:

- `spotRiskManager.ts`: mutex FIFO por par `acquirePairEntryLock` + `maxLotsPerPair: 1`.
- `spotEngine.ts`: guard de 1 lote/par en `executeEntry` (bajo mutex); revalidación durable de intents en vuelo + lotes abiertos **dentro** de `persistAndReserveRealEntryIntentAtomic` bajo advisory lock `account_live_buy_reservation`, fail-closed (`IN_FLIGHT_INTENTS_QUERY_FAILED_FAIL_CLOSED`).
- Tests: `spotMax1SingleLot.test.ts` 23/23 (adaptado a semántica C); `spotMax1DurableBoundary.test.ts` 3/3 — PG embebido real + 2 procesos hijo concurrentes → exactamente 1 CREATED + 1 bloqueo MAX1.

## A2 — SPOT R14–R16: decisión de DIFERIR (evidencia)

Todo el conjunto R14–R16 está **ausente de C** y es indivisible: exige migraciones nuevas 091 (`spot_ai_scan_regime_index`) + 092 (`spot_ai_regime_physical_columns`, columnas físicas + backfill), runner de 726 líneas (`spot-ai-migrate-092.ts`), backfill de columnas régimen, endpoints nuevos en `spotAi.routes.ts` (+222 líneas vs C) y `spotAiTypes` cliente. La orden permite diferir lo que "exija migración adicional, backfill o política nueva" — este bloque exige los tres. Incorporarlo parcialmente dejaría tests sin esquema ni runner coherente.

**Punta verificada:** `c5de7ed6` (R16). Registrado como diferido con evidencia, no descartado.

## A3 — GRID: verificado sin cambios

Comparación de las 6 rutas divergentes (`0eac548f` → C `5a63e398`):

- `gridIsolated.routes.ts`: origen carece de `requireAdminForRealGridMode` + campos protective-taker → **C más reciente, preservar**.
- `gridIsolatedEngine.ts`: origen carece del echo de config protective-taker V3.2 y del arg `{mode, shadowReferenceCapitalUsd}` al allocator → C adelantada.
- `gridCapitalAllocator.ts`: origen = versión antigua sin balance SHADOW cacheado, sin valoración BTC con freshness, sin `valuationStatus` → C estrictamente superior.
- `gridPlanningContextResolver.ts`: origen sin `preferPublicPairConstraints` (SHADOW usa rutas autenticadas) → C adelantada.
- `routes.ts`/`shared/schema.ts`/`migrate.ts`/BITACORA: registros 093/094 solo en C.

**Conclusión:** las 6 rutas divergentes son regresiones si se toma el origen — ningún defecto aislado verificado que adoptar. `gridAdaptiveTrailing`/`feeResolver`/`riskManager`/UI conservados sin tocar.

## A4 — Gate de deuda (convergencia)

| Fallo | Clasificación | Evidencia |
|---|---|---|
| `spotB15Comprehensive`, `spotEngine.integration` (2) — `ctx.tf5m`/`tf1h` undefined | **Deuda histórica** — idénticos 3 fallos reproducidos en base `5a63e398` sin cambios | ejecución local ambas ramas |
| `LIFE_R8_03` anti-overlap | Pendiente integración SPOT — 80/80 verde en aislamiento (control y candidato); no atribuible a IDCA | `R8_LIFE_R8_03/` (run anterior) |
| GRID históricos | Inventario de plan §2A; archivos GRID no modificados en esta rama | diff §A3 |

Ningún fallo nuevo introducido por A1/B/C en las suites de ownership/aislamiento (103/103 verdes en el checkpoint A1).

## B — ORIÓN lectura (deny-by-default)

Desde PR#25 (`94e2b71a`, rama `orion-read-only-reader`):

- `server/services/orion/`: `orionSetup.ts` (variante solo lectura: cero productor/scan/dispatcher/escrituras con `ORION_NOTIFICATIONS` ausente), `orionMarketContext.ts` (cálculo determinista sobre velas OHLC), `OrionRuntime.ts` (**idéntico a C** — el stub productor ya existía).
- `server/routes/orion.routes.ts` (40KB): solo lecturas GET sobre tablas existentes (`idca_*`, `fisco_*`); rutas POST de avisos/push → 503 `notifications_unavailable` en modo lectura.
- authV2: `authV2GatewayAuthority.ts` nuevo; `authV2Enforcement` delega `/api/orion/*` al gateway (solo GET/HEAD); `authV2Service.redeemPermanentPersonalCode` (código permanente del propietario, hash, jamás registrado); `authV2Policy` +3 entradas (`/api/orion` read, `/api/orion/v1/fiscal` fisco:read, POST push authenticated); `authV2.routes` guard `X-Orion-Contract`.
- `routes.ts`: wiring gateway authority + bloque `setupOrion` (idéntico al de PR25).
- BFF: `nexa-v2/bff/read-only-server.mjs` + `deploy/orion/read-only-server.orion-readonly.mjs` (necesarios por los tests de flujo real).

**Suites:** `server/services/orion/__tests__/` 7 archivos + `server/services/authV2/__tests__/` 8 archivos = **121/121 verdes** (incl. gateway HTTP real persistido → candidato, fiscal real, desvinculación persistente).

## C — ORIÓN avisos durables + app

- `OrionNotificationProducer.scan`: ya es la variante **post-corrección TANGO** — watermark causal durable sobre `orion_domain_events` (orden de commit), no sobre IDs de orden; dedup por `event_key`; siembra inicial sin lluvia; separación live/sim; evidencia fill + residual válido. Defecto "commit-inverso" ausente en esta revisión (verificado leyendo `consumeDomainEvent`/triggers 097).
- `OrionNotificationService`/`OrionPushDispatcher`: dedup durable, entrega por dispositivo, poda 410, preferencias por tipo.
- **Sin cambios en escritores financieros** (la orden lo exige); `emitOrionOpportunity` ya existía cableado en `IdcaEngine` C (`OrionRuntime` idéntico).
- `ORION_NOTIFICATIONS` ausente → modo lectura; `ORION_NOTIFICATIONS=1` opt-in.
- Migración `migrations/add_orion_notifications.sql` + `db/migrations/097_...sql` extraídas (ensayo, no registradas en `MIGRATIONS` del auto-runner).
- App `orion/**` completa (99 archivos) + `nexa-v2/` BFF/APK scaffolding.
- **Suites:** `orionNotifications.pglite` 30/30 (PGlite real, esquema real); `orion/tests/*.test.mjs` **70/70 verdes** (cliente, pairing, render, seguridad nativa).
- **APK QA:** `gradlew assembleDebug` **BUILD SUCCESSFUL** (154 tasks, 2m13s) tras `npm ci` + `npx cap sync android` → `orion-integral-qa-debug.apk` (7 834 181 B), SHA256 `e19a3c102175790c71a33e85dc1212727fbd5bd55c12f90d1b6becd352cace39` en `apk_sha256.txt`.

## D — Migraciones de ensayo (PG desechable embebido)

`scripts/orion_trial_migrations.cjs` — cadena completa sobre PG embebido identificable (no producción), rollback por archivo, SHA256 por SQL:

- Precondiciones (esquema bot): 015/019/021/033/038/042 — 6/6 OK.
- Ensayo: 095 (auth_v2), 096 (idempotency), `add_orion_notifications`, 097 (outbox causal + 3 triggers verificados: `orion_order_filled_outbox`, `orion_cycle_closed_outbox`, `orion_fisco_persisted_outbox`), 098 (idca_cycle_trace) — **5/5 OK, 0 errores**.
- Orden documentado: `add_orion_notifications` precede a 097 (097 referencia `orion_notifications`/`orion_push_subscriptions`); 097 exige 038 (`execution_status`).
- 091/092 (R16) no aplicadas: bloque A2 diferido.
- 099–103: no presentes en el material aportado (SHAs del plan sin archivos en refs) — registrado.
- Nada registrado en `MIGRATIONS` del auto-runner; aplicación real queda condicionada a despliegue autorizado.

Evidencia: `INTEGRAL_TRIAL/trial_migrations.json` (SHA256 por archivo + inventario de tablas/triggers/columnas).

## Prohibiciones respetadas

Sin VPS/NAS/staging/prod, sin merge, sin órdenes reales, sin activación REAL, sin cambios en LIVE IDCA, sin NEXA APK, sin #26/#30/AMA, sin replays masivos, sin P7. PG desechable embebido; `ORION_NOTIFICATIONS` OFF por defecto.

## Pendiente conocido

- R14–R16 (A2) diferido con evidencia.
- (Resuelto en subsanación: comparación general CI ejecutada — ver §7.IV.)

## 7. SUBSANACIÓN 7850007060 (bloques I–IV)

- **I:** retirada `deploy/orion/` (84 rutas); BFF activo `nexa-v2/bff`; idempotencia previa a gates (resolveExistingIntentRowTx); NOT EXISTS canónico (pair+policy); test durable corregido. Commit 12082c1f.
- **II:** `db/migrations/104_orion_domain_events_claim.sql` (claim/ack/lease); productor por claim — commit inverso cubierto; residual canónico por fills; `revokeOpportunity` + revive-upsert; lease token + stillDeliverable. Test `orionCommitInverse.test.ts` 6/6 PG real 2 conexiones.
- **III:** `trial_migrations_v2.json` — 27/27 aplicadas, 0 errores; 099–103 blobs = SHAs de la orden.
- **IV:** guard de rama en `b1-contractual-isolated.yml` extendido a rama H (commit `d02d3e7c`). Run CI `50376765397`:
  - **Focal SUCCESS**: 15/15 archivos, 269/269 tests, `P4_GATE_EXIT=0`, protección P3 PASS, tsc+build PASS.
  - **General** (suite completa `--maxWorkers=1`, JSON verificado por SHA256 en `CI_50376765397/report_*.json`):
    - candidate (H): **8080 / 8022 / 42 / 16** (total/pass/fail/pending)
    - certifiedP3: 7893/7835/42/16 · deliveredP4P5: 7949/7891/42/16 (controles idénticos a runs previos)
    - Comparación multiconjunto (path+fullName+status): **0 nuevos failed, 0 nuevos pending** vs ambos controles; vs baseline C (50204601983): **0 nuevos, 0 missing, +1 fixed** (`LIFE_R8_03` flake conocido, verde).
    - Nota: 1er intento abortó por fallos transitorios de red en checkout (curl 56/7, exit 128); `rerun-failed-jobs` lo resolvió.
  - **APK QA**: release GitHub `orion-qa-integral-20261218` (id 488405803) → `orion-integral-qa-debug.apk` sha256 `e19a3c102175790c71a33e85dc1212727fbd5bd55c12f90d1b6becd352cace39` (7 834 181 B), appId `com.orion.autotrade.qa`, versionCode 18 / `0.4.11-qa`, cert debug SHA-256 `153ecd2f…`.

## 8. CIERRE DEL ENSAYO Y EXPEDIENTE DE PROMOCIÓN (PROTOCOLO 1)

- `EXPEDIENTE_PROMOCION_VPS.md` — documento consolidado: evidencias MAX1/ORIÓN/27 migraciones/CI, clasificación de la deuda (42 failed + 16 pending → 0 introducidos por el candidato; bloqueantes reales: ninguno para SHADOW; grupos SPOT/GRID a auditar antes de REAL), procedencia APK (build, firma, versionCode, compatibilidad `.qa` paralela) y procedimiento VPS preparado sin ejecutar (auditoría read-only, orden de migraciones, protección de datos, backups verificables, ventana sin escritores, despliegue/validación/rollback, GO/NO-GO).
- `general_candidate_failures.txt` — lista exacta de los 42 failed + 16 pending del reporte `report_candidate.json` (run 50376765397).
- Sin repetición de pruebas masivas; sin certificación propia — pendiente TANGO + autorización específica de auditoría VPS.
