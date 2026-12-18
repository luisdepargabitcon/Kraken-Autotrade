# EXPEDIENTE CONSOLIDADO — CIERRE DEL ENSAYO INTEGRAL Y PROMOCIÓN VPS

Orden: PROTOCOLO 1 — cierre del ensayo integral (continúa Plan Maestro 7836001461, órdenes 7836324254, 7850007060, 7851024366).
Rama: `integration/bot-integral-20261218` · HEAD documental `2416a405` · base certificada IDCA `5a63e398`.
Este documento **no certifica** nada por cuenta propia: consolida evidencias existentes y propone el procedimiento; la certificación corresponde a TANGO y la autorización de auditoría/despliegue al propietario.

---

## 1. Evidencias consolidadas

### 1.1 SPOT MAX1 (bloque I, commits `338ab649` / `12082c1f`)

- Mutex FIFO por par + `maxLotsPerPair:1` + revalidación durable dentro de la transacción bajo advisory lock compartido (fail-closed).
- Defecto real hallado y corregido: los gates MAX1/capital corrían antes del dedup `INSERT … ON CONFLICT` → replay con presupuesto agotado por su propia reserva lanzaba en vez de `EXISTING_ACTIVE`. Reestructurado: resolución idempotente primero; `NOT EXISTS` alineado al conjunto canónico de `countOpenLotsForPair` (`policy_version = SPOT_POLICY_VERSION`, `engine_owner = 'SPOT_CANONICAL'`).
- Evidencia: `spotMax1DurableBoundary.test.ts` 5/5 sobre PG real embebido (ganador observado, replay presupuesto agotado, fixture de coherencia NOT EXISTS); `spotMax1SingleLot.test.ts` 23/23; suites de ownership/aislamiento 103/103.

### 1.2 ORIÓN (bloques II + lectura/avisos)

- Lectura integrada: `orion.routes` GET-only, `orionSetup`, `orionMarketContext`, `authV2GatewayAuthority`, policy; BFF activo `nexa-v2/bff/read-only-server.mjs` (19/19 tests tras repunteo desde `deploy/orion` retirado).
- Commit-inverso resuelto: migración `db/migrations/104_orion_domain_events_claim.sql` (claim/ack/lease por evento); productor sin cursor numérico; residual canónico por fills; `revokeOpportunity` + revive-upsert; lease token + `stillDeliverable` en dispatcher.
- Evidencia: `orionCommitInverse.test.ts` 6/6 (PG real, 2 conexiones, commit inverso reproducido); `orionNotifications.pglite` 30/30; total ORIÓN 83/83; app `orion/tests/*.test.mjs` 70/70.
- `ORION_NOTIFICATIONS` permanece OFF por defecto (opt-in explícito).

### 1.3 Migraciones de ensayo (bloque III)

- Cadena completa sobre PG embebido desechable: **27/27 aplicadas, 0 errores** (`trial_migrations_v2.json`, SHA256 por archivo):
  - Precondiciones: 002, 007 (backups + order_intents), 015, 019, 020, 021, 033, 038, 042, 063, 086, 087, 088, 093, 094.
  - Candidata: 095, 096, 098, congeladas 099–103 (blobs = SHAs de la orden), `add_orion_notifications`, 097 (outbox causal, 3 triggers verificados), 104 (delta aditivo).
  - 091/092 (R14–R16) excluidas por diferimiento autorizado. 034 histórica NUNCA se ejecuta (destrucción).
- Nota operativa: `add_orion_notifications` y `104` **no están registradas** en el auto-runner de migraciones del bot; su aplicación real requiere incorporación al registro o ejecución manual controlada (ver §3.3).

### 1.4 CI general (bloque IV)

- Run `50376765397` (H `d02d3e7c`): focal `[p4]` **SUCCESS** — 15/15 archivos, 269/269 tests, `P4_GATE_EXIT=0`, `P3_PROTECTION` PASS, tsc+build PASS.
- General `[p4-final]` (suite completa `--maxWorkers=1`):

  | brazo | total | pass | fail | pending |
  |---|---|---|---|---|
  | candidate (H) | 8080 | 8022 | 42 | 16 |
  | certifiedP3 | 7893 | 7835 | 42 | 16 |
  | deliveredP4P5 | 7949 | 7891 | 42 | 16 |

- Multiconjunto (path+fullName+status): **0 nuevos failed/pending** vs ambos controles; vs baseline C (run 50204601983): **0 nuevos, 0 missing, +1 fixed** (`LIFE_R8_03`, flake intermitente ya registrado).
- Reportes JSON íntegros en `CI_50376765397/report_{candidate,certifiedP3,deliveredP4P5}.json`, SHA256 verificado contra `B1_REPORT_BEGIN`.
- El job general concluye `failure` por exit≠0 de vitest sobre deuda histórica — el gate objetivo es la comparación multiconjunto, no el exit code.

### 1.5 APK ORIÓN QA — procedencia y compatibilidad

- Fuente: árbol `orion/` del candidato (rama H); `npm ci` + `npx cap sync android` + `gradlew assembleDebug` → BUILD SUCCESSFUL (154 tasks).
- Artefacto publicado: release `orion-qa-integral-20261218` → `orion-integral-qa-debug.apk`.
- Identidad verificada por `aapt`/keytool:
  - `applicationId = com.orion.autotrade.qa` (base `com.orion.autotrade` + sufijo `.qa` de `build.gradle` L72).
  - `versionCode 18`, `versionName 0.4.11-qa`.
  - `minSdk 24`, `targetSdk 36`.
  - Firma: certificado **debug** Android, SHA-256 `153ecd2fd275eb0ccf8d2dd473afeeceae906136702c2f0cc3ee36dbf55e240e`.
  - SHA256 del APK: `e19a3c102175790c71a33e85dc1212727fbd5bd55c12f90d1b6becd352cace39` (7 834 181 B).
- Compatibilidad de actualización:
  - Es un paquete paralelo (`.qa`): **no actualiza** una instalación `com.orion.autotrade` existente; convive con ella.
  - Entre builds QA sucesivos: actualizable solo si se firma con el mismo keystore debug (mismo fingerprint) y `versionCode` estrictamente creciente (actual = 18).
  - Una APK de producción requeriría firma release, pipeline de firma y decisión propietaria — fuera de alcance.

---

## 2. Clasificación de la deuda histórica (42 failed + 16 pending)

Todos los fallos son **idénticos en los tres brazos** (0 nuevos vs certifiedP3 y deliveredP4P5) → no introducidos por el candidato; son deuda preexistente compartida con la base certificada. Clasificación por impacto:

### 2.1 Impacto financiero/operativo directo — revisar antes de activar REAL en esos subsistemas (diferibles para promoción SHADOW)

| Grupo | n | Naturaleza | Criterio |
|---|---|---|---|
| `spotCanonicalStrategy.test.ts` | 7 | Bloqueos macro/régimen (BEARISH/TRANSITION/RANGE) y pipeline canónico divergen de la implementación evolucionada | Tests vs implementación divergentes; la estrategia real corre en SHADOW. Requiere auditoría de semántica, no bloquea promoción ni ordenes reales actuales |
| `gridShadowPolicy.test.ts` | 4 | Selección de ciclo SHADOW para venta (más antiguo rentable, mismo rango) | Lógica de emparejamiento SHADOW GRID; divergencia test/impl heredada |
| `gridRiskExecution.test.ts` | 3 | Triggers stop-loss 2/5/10 % | Umbrales de riesgo GRID; verificar comportamiento real en ventana de observación SHADOW post-promoción |
| `spotEngine.integration.test.ts` | 2 | `evaluateSpotCanonical` + ciclo de vida SHADOW completo | Integración E2E; depende de los mismos fixtures divergentes |
| `spotForwardTwin.test.ts` | 3 | Shapes de snapshot supervisor/replay V3 | Herramienta de replay, no ruta operativa |
| `spotAiProvenanceR7` / `spotAiQualityR6` | 2 | Esquemas de snapshot fail-closed (v3 mismatches) | Validación de esquemas AI; fail-closed es la dirección segura |
| `spotB15Comprehensive` / `spotReplayEngine` | 2 | Señal con contexto válido; replay sin velas | Cobertura del motor SPOT, mismo origen divergente |

### 2.2 Impacto contrato API / UI — diferible con vigilancia

| Grupo | n | Naturaleza | Criterio |
|---|---|---|---|
| `spotHistoryContract.test.ts` | 8 | DTO de historial exige `entryPrice`/`exitPrice`/`netPnl`/`grossPnl` camelCase + fixture staging | Contrato consumido por la UI/fisco; si el endpoint real omite campos afecta a visualización/reporting, no a ejecución. Verificar endpoint real en validación post-despliegue (§3.7) |

### 2.3 Impacto presentación/reporting — diferible

| Grupo | n | Naturaleza | Criterio |
|---|---|---|---|
| `telegram/templates.test.ts` | 9 | Snapshots de plantillas de notificación (branding, placeholders) | Solo formato de mensajes; sin efecto financiero |
| `fiscoAutoSync.test.ts` | 1 | `calculateNextRetry` por intento | Tiempos de reintento del sincronizador fiscal; función no transaccional |
| `spotDryrunCleanup.test.ts` (pending) | 10 | Suite completa de limpieza dry-run pendiente (skip) | Herramienta administrativa; tests marcados skip |
| `fiscoRebuild.test.ts` (pending) | 5 | `commitToOfficial` manejo FK (skip) | Rebuild fiscal manual; pendiente |
| `SpotErrorBoundary.test.tsx` (pending) | 1 | Fallback UI en español (skip) | UI defensiva |

### 2.4 Seguridad de proceso — vigilar

| Grupo | n | Naturaleza | Criterio |
|---|---|---|---|
| `amaStagingMigrationGate.test.ts` | 1 | Gate que no debe imprimir `DATABASE_URL`/passwords | El gate AMA es herramienta de staging; no afecta al bot en producción, pero el hallazgo sugiere revisar el script si se usa durante la promoción — **no usar el gate AMA** en el procedimiento §3 |

### 2.5 Veredicto de bloqueo

- **Ninguno de los 58 ítems es introducido por el candidato** (idénticos en ambos controles y en la base C).
- **Bloqueantes reales de promoción:** ninguno detectado para despliegue en modo SHADOW/observación — **condicionado al modo efectivo verificado en Fase 0** (Bloque B del runbook): no se asume SHADOW global. Si el inventario muestra algún módulo SPOT/GRID en modo activo/REAL, la deuda del grupo 2.1 correspondiente pasa a ser **bloqueante específica de ese módulo** hasta su auditoría. No se acepta riesgo por ser histórico: la clasificación se fija sobre los modos efectivos observados, no sobre el estado deseado.
- **Condiciones previas a cualquier futura activación REAL en SPOT/GRID:** los grupos 2.1 deberán auditarse (los tests codifican semántica de bloqueos y stops — su divergencia debe resolverse o documentarse antes de operar con dinero real en esos subsistemas).
- `spotHistoryContract` (2.2) merece verificación manual del endpoint tras despliegue — riesgo de UI incompleta, no de órdenes.

### 1.6 Incidencia observada — rechazo del código permanente en la APK (7855533654)

- Incidencia reportada: la APK rechaza el código permanente del propietario en el servidor configurado. Diagnóstico read-only completo en `FASE0_INVENTARIO_READONLY.md` Bloque G.
- Hipótesis ordenadas (a verificar en Fase 0, sin probar códigos ni crear sesiones):
  1. `ORION_PERSONAL_CODE` ausente en el entorno del servidor (→ `invalid_or_expired_code` estructural).
  2. Build desplegado anterior al candidato sin `redeemPermanentPersonalCode` (rechazo estructural 403).
  3. Valor configurado con espacios/comillas/newline laterales (se compara el hash del valor crudo; el presentado sí se trimmea).
  4. `AUTHV2_MAX_DEVICES` (20) alcanzado, o `device_key_conflict` (409) por re-clave con mismo `deviceId`.
  5. Rate limit (429), fallo de store (503), o proxy que no enruta `/api/v2/*` (404/405).
- Ninguna resolución implica cambios de código ni de config en esta fase — solo diagnóstico.

---

## 3. Expediente de actualización del VPS (preparado, NO ejecutado)

### 3.1 Fase 0 — Auditoría de solo lectura (pendiente autorización específica)

Obtener **sin escribir nada**:
- Versión instalada: `git -C <repo> rev-parse HEAD`, `git status --porcelain`, imagen/contenedor en ejecución (`docker ps`, `docker inspect`), `systemctl status` de servicios.
- Configuración efectiva: variables de entorno del servicio (sin volcar secretos — solo nombres y presencia), `MODE`/`SHADOW`/flags (`ORION_NOTIFICATIONS`, `REAL`, `DRY_RUN`), puertos, timers/cron.
- Esquema PostgreSQL: lista de migraciones aplicadas (tabla registro del auto-runner o historial), `\d` de tablas críticas (`order_intents`, `open_positions`, `idca_cycles`, `grid_cycles`, `orion_*`, `fisco_*`), constraints/índices/triggers existentes, versión de PostgreSQL.
- Estado de datos: conteos de `idca_cycles` abiertos, `open_positions` SPOT, `grid_cycles` activos, saldos HOLD, órdenes pendientes en exchange, `order_intents` en estados activos, reservas (`reserved_usd`), últimas filas de contabilidad/fisco.
- Salud: últimos logs (errores), espacio en disco, backups existentes y su última restauración verificada.

### 3.2 Diferencias esperadas vs candidato (a confirmar en Fase 0)

- Rama de despliegue actual (probablemente `main` o rama IDCA P0–P6) vs `integration/bot-integral-20261218 @ 2416a405`.
- Migraciones pendientes: las que el esquema VPS aún no tenga de la cadena §1.3 (determinar con la auditoría qué prefijo ya está aplicado; aplicar SOLO el sufijo pendiente en orden).
- `deploy/orion/` retirado en el candidato — si el VPS tiene algún servicio BFF apuntando a esas rutas, redirigir a `nexa-v2/bff/read-only-server.mjs` (superset de API; ver §3.6).
- Archivos `nexa-v2/`, `orion/` nuevos; cambios en `server/services/spot/spotEngine.ts` + `spotRiskManager.ts` (MAX1), `orion/OrionNotification*`, `OrionPushDispatcher`.

### 3.3 Orden exacto de migraciones y precondiciones

Orden ensayado (27/27 OK en PG desechable). **El sufijo pendiente no se asume contiguo**: la Fase 0 (Bloque C de `FASE0_INVENTARIO_READONLY.md`) verifica cada objeto/dependencia y el registro migración a migración; pueden existir aplicaciones parciales u objetos huérfanos. Aplicar solo lo que falte, en el orden ensayado:

1. Precondiciones (verificar ya aplicadas o aplicar en orden): `002`, `007_master_backups`, `007_order_intents`, `015`, `019`, `020`, `021`, `033`, `038`, `042`, `063`, `086`, `087`, `088`, `093`, `094`.
2. Cadena candidata: `095` → `096` → `098` → `099` → `100` → `101` → `102` → `103` → `add_orion_notifications` → `097` → `104`.
3. Comprobaciones por archivo (idénticas al ensayo): SHA256 del SQL contra `trial_migrations_v2.json` antes de ejecutar; tras cada paso, `\d` de la tabla creada/alterada; tras 097, verificar los 3 triggers outbox; tras 104, las 3 columnas `claimed_*`/`consumed_at`.
4. `104` y `add_orion_notifications` no están en el auto-runner: decidir (a) registrarlas en `MIGRATIONS` antes del despliegue, o (b) aplicarlas manualmente en la ventana. Registrar la decisión en el acta de despliegue.
5. **Nunca** ejecutar `034` (destrucción histórica). Nunca 091/092 (R16 diferido).

### 3.4 Protección de datos operativos

Antes de cualquier migración, capturar y verificar:
- Inventario transaccional: `idca_cycles` abiertos (id, pair, estado, anchor), `open_positions` SPOT (lot_id, pair, qty, reserved), `grid_cycles` activos por rango, saldos HOLD, `order_intents` en `PENDING/RESERVED/EXECUTING`, reservas `reserved_usd`, últimas entries de accounting/fisco.
- Hash de conteos + sumas de control (COUNT, SUM(qty), SUM(reserved)) exportados a archivo fechado; se comparan tras cada fase y al final.
- Órdenes pendientes en el exchange (read API) — listar para reconciliación post.
- Ninguna migración de la cadena toca filas de ciclos/posiciones/reservas (097/104 son aditivas sobre `orion_domain_events`; 099–103 son aditivas/contables nuevas) — pero la protección se verifica igualmente.

### 3.5 Copias de seguridad y restauración comprobable (corregido por 7855533654)

- Secuencia correcta: **primero quiescencia de escritores** (§3.6.1: scheduler/bot detenido, cero conexiones INSERT/UPDATE activas) y **después** el backup definitivo — el dump se toma sobre el sistema ya parado, no antes, para que sea consistente con la marca de corte.
- Durante la parada (antes del dump): **reconciliar exchange y fills** — comparar órdenes abiertas/fills del exchange contra `order_intents`/posiciones/contabilidad; cualquier divergencia queda anotada en el acta y condiciona el GO.
- `pg_dump` completo (custom) + `--schema-only` + CSV de tablas críticas, SHA256 por artefacto.
- Restauración comprobable: restaurar el dump en una instancia PG temporal y repetir conteos — documentado antes de proceder.
- **Rollback condicionado**: solo sobre el punto de corte del dump. Si entre el dump y el fallo se produjo alguna operación nueva (imposible si los escritores siguen parados — por eso la ventana es obligatoria), **nunca restaurar ciegamente sobre datos posteriores**: rollback = restaurar dump + **reconciliación explícita** de operaciones posteriores con el exchange, o declaración de NO-GO y parada segura.
- Snapshot de volumen/VM si la infraestructura lo permite; artefactos fuera del VPS en destino autorizado.

### 3.6 Despliegue, validación y recuperación

1. **Ventana sin escritores**: detener el scheduler/bot (y cualquier worker) antes de las migraciones; confirmar cero conexiones `INSERT/UPDATE` activas (`pg_stat_activity`).
2. Migraciones en orden §3.3 con verificación por paso.
3. Desplegar binario/imagen del candidato; mantener `MODE=SHADOW`, `REAL` off, `ORION_NOTIFICATIONS` off.
4. Arranque y smoke: health endpoint, `GET /api/grid-isolated/monitor/audit`, `GET /api/spot/history` (verifica §2.2), rutas ORIÓN GET, ausencia de errores de esquema en logs (10–15 min).
5. Reconciliación: repetir conteos/sumas de §3.4 → deben ser idénticos; órdenes exchange reconciliadas.
6. BFF: verificar que `nexa-v2/bff/read-only-server.mjs` sirve los endpoints consumidos por la APK (misma API que el retirado `deploy/orion`); probar con la APK QA en dispositivo de prueba (solo lectura).
7. Rollback: si cualquier comprobación falla → detener, restaurar dump §3.5 en la instancia original, redeploy de la imagen anterior, verificación de conteos. Las migraciones aditivas permiten rollback por restauración de dump (no por down-migrations — la cadena no los define).
8. Compatibilidad backend/web/APK: web SPA del mismo despliegue; APK `.qa` es paralela y solo requiere que el BFF responda la API leída — sin acoplamiento de versión estricto (QA). Documentar en acta cualquier desviación observada.

### 3.7 Criterios GO/NO-GO objetivos

**GO** solo si se cumplen todos:
- Fase 0 completada y documentada; ninguna discrepancia inexplicada.
- Backup restaurado con conteos verificados en instancia temporal.
- Migraciones aplicadas en orden, 0 errores, objetos verificados (tablas/triggers/columnas).
- Conteos y sumas de control idénticos pre/post.
- Servicio arriba, smoke verde, logs limpios, `MODE=SHADOW`.
- APK QA conecta al BFF y lee sin errores.

**NO-GO** si:
- Cualquier migración falla o los objetos esperados difieren.
- Conteos/sumas difieren sin explicación documentada.
- Logs muestran errores de esquema, de `order_intents` o de outbox.
- El BFF no responde la API de la APK.
- Falta autorización expresa del propietario para cada paso.

---

## 4. Restricciones respetadas en esta entrega

Sin acceso ni modificación a VPS/NAS/staging/prod; sin migraciones operativas; sin merge/despliegue/reinicio; sin REAL ni `ORION_NOTIFICATIONS`; sin reabrir IDCA P0–P6, sin P7, sin R14–R16, sin repetir replays; sin tocar ramas certificadas; sin declaración propia de certificación TANGO.
