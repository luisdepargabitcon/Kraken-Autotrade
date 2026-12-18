# P6 — MANIFEST INTEGRAL CANDIDATO IDCA — 2026-12-17

**Orden:** Issue #29 comment-7808172609. **Rama exclusiva:** `integration/idca-p0-r6-20261210`.
**HEAD protegido:** `8f0ce1e941f3f6212ed31b67067ad9449cf38fe3` (runtime funcional previo `34ee815c`, revisión de gates `cf86d878`).
**HEAD candidato P6:** `41853663` — residuos 1+2+3 sobre HEAD protegido (runtime `1448aff6`+`7a444642`; docs/evidencia este mismo commit).
**HEAD subsanación residual:** `6100e64d` — contraauditoría comment-7818807949 (vigencia económica bajo lock, harness TZ=UTC + concurrencia real + spies invocados, manifest rectificado).
**HEAD subsanación residual 2:** `2b862f02` — contraauditoría comment-7825234935 (eliminados los reintentos directos de las 4 rutas SIM que reutilizaban la autorización económica obsoleta; `identity_stale` retorna sin efecto y la evaluación ordinaria rederiva sobre la fila actual).
**HEAD subsanación residual 3:** `aeccfbea` — contraauditoría comment-7826841858 (coherencia decisor/puerto: `IdcaExitManager.evaluateExitSignals` reconcilia la economía cacheada con la fila vigente en TODA evaluación SIM bajo cualquier política — antes el AVG en memoria autorizaba ventas que la fila actual jamás derivaría).
**Estado:** candidato integral cerrado técnicamente — **PENDIENTE DE CERTIFICACIÓN TANGO**. Sin merge a main, sin despliegue, sin autorización operativa/económica.

---

## 1. Inventario definitivo de funcionalidades (ámbito IDCA)

| Dominio | Funcionalidad | Estado | Evidencia principal |
|---|---|---|---|
| Entradas | checkEntry asistido (dip + referencia híbrida) | Funcional+probado (SIM) | P5 lifecycle, P3 consumer |
| Entradas | Política V2 (`v2_candidate`, confluencia a1c_combined, enforcement diagnostic/enforced) | Funcional+probado (SIM) | idcaEntryPolicy, confluenceEnforcement, P5 V2 arms |
| Entradas | Trailing Buy L1 (`trailingBuyLevel1ConfigJson`: arm → track low → confirm rebound → compra real) | Funcional+probado (SIM) | P3 arm/restore; P6 escenario arm→confirm→buy real |
| Entradas | VWAP-anchor route + trailingBuyEnabled clásico | Funcional+probado (SIM, P3) | P3 vwap_anchor test |
| Entradas | Ladder ATRP (`ladderAtrpConfigJson`) | Funcional+probado (SIM, P3) | P3 L1 ladder trigger test |
| Entradas | Señal de entrada durable P3 (controller, pending-handoff, reconcile `filled`, recovery cross-process) | Funcional+probado | P3 suite, child-process restore |
| Ciclo | Safety orders legacy (`safetyOrdersJson` dipPct/sizeMultiplier) con cooldown y exposición | Funcional+probado (SIM) | P6 escenario: buyCount+1, orden, cartera |
| Ciclo | Importación de posición manual / imported cycles | Funcional | P0/P1 certificados |
| Salidas | Take-profit parcial + arm (`tp_armed` → `trailing_active`) | Funcional+probado (SIM, puerto) | P4 contracts, P6 expectedStatus |
| Salidas | Break-even exit + net buffer | Funcional+probado (SIM) | port suite, P5 |
| Salidas | Trailing exit (margen fijo + adaptativo ATR v4) | Funcional+probado (SIM) | P5, P6 child-commit |
| Salidas | SMART EXIT (SmartExitEngine real: régimen, score, confirmaciones, fee band, min age) | Funcional+probado como motivo real de venta | P5 legacy/V4 `smart_exit`, EMA+MACD score 3/3 |
| Salidas | Protección durable `exit_protection_checkpoint` (CAS monotónico, economicKey+fingerprint, supervivencia a purga, fail-closed) | Funcional+probado | port+consumer suites, P6 child restore |
| Salidas | OCO lógico (un solo motivo, una sola venta) | Funcional+probado | P5 all combos — 1 sell/cycle |
| Contabilidad | Puerto de entrada SIM `createSimulatedEntryHandoff` (P3) | Funcional+certificado | P3 suite |
| Contabilidad | Puerto de salida SIM `recordSimulatedExitHandoff` (tx única, FOR UPDATE ciclo+cartera, advisory lock por signalId, replay durable, guards fail-closed) | Funcional+probado | P5SimClosePort 14/14, P6 residual-1 |
| Contabilidad | Liberación por coste (no bruto), fees/PnL persistentes, underflow atómico | Funcional+probado (ejemplo numérico TANGO) | port suite 954.45/50/4.45 etc. |
| Recuperación | Wipe de mapas en memoria (proceso) + **proceso Node nuevo sobre la misma PG** (restauración desde filas durables). **No se afirma reinicio completo del scheduler** — no probado | Probado | P3 child, P6 child pre/post-commit |
| Config | `/config/effective` readback (exitPolicy solicitado/efectivo/razones + diagnósticos) | Funcional+probado | idcaEffectiveConfigEndpoint |
| UI | SalidasTab/EntradasTab contract (PATCH conserva campos no editados) | Funcional+probado | entradasPatch 8/8, SalidasTab focal |
| Live | `executeExit`/`executeTrailingExit`/`executeBreakevenExit` LIVE | **Intactos** — nunca ejercidos en estas pruebas; sin órdenes reales | gate por función/símbolo |
| Live | IdcaExitExecutor, LiveAccounting, AtomicApply, Reconciler, FIFO/ledger, TradingEngine, otros motores | **Intactos** | gate protección PASS |

## 2. Matriz de estrategias

| Estrategia | Clasificación | Controles efectivos | Límites declarados |
|---|---|---|---|
| IDCA SIM legacy (entrada directa) | Funcional + probada | dispatcher + writers certificados | solo simulación; sin runtime real probado |
| IDCA SIM V2 (confluencia, rebound variants, ATRP ladder, TB L1, VWAP anchor) | Funcional + probada (4 combos) | señal durable, enforcement, exposure guards | enforcement real en live sin acreditar (P3 diag) |
| IDCA SIM V4 (smart exit, adaptive trailing, profit lock, BE net) | Funcional + probada (4 combos + SMART como motivo) | checkpoint CAS, fail-closed durable, OCO | tape sintético; sin históricos privados |
| IDCA LIVE (manual/imported/emergencia) | Funcional (preservada) | writers P0 certificados byte a byte | **NO ejercida** — sin autorización real |
| SPOT canonical/forward-twin/AMA/FISCO/GRID | **Fuera de alcance** / en deuda histórica | ownership fail-closed (P0 gates) | ver §5 — fallos pre-existentes no reparados |
| Order flow (ejecución real venue) | **No disponible** | `ports.send`/`P5_REAL_ORDER_FORBIDDEN`, deny-IO en hijo | prohibido por orden; REAL permanece en legacy |
| TWAP/adaptive/child orders | No activadas | sin configuración en candidato | prohibido por orden P6 |
| Economía proxy P2 (comparativas) | **No concluyente** | declarada por TANGO | sin backtests nuevos; sin elegir ganador |

## 3. Protección por blob/símbolo/hunk (incl. delta SIM autorizado)

- **Gate:** `scripts/idca_p3_protection.ts` → `status:"passed"` (local, HEAD P6). Compara contra base `ac0b0f22` por función: hunks nuevos/delegados en símbolos financieros deben estar registrados; funciones certificadas bit a bit.
- **Escopo de símbolos:** `AUDITORIAS/TANGO_7457906744/P3_SYMBOL_SCOPE_BASELINE.json` + `permittedEngineSymbols` (carve-outs documentados, patrón `purgeOldEvents`).
- **Delta SIM autorizado (órdenes 7799179285 / 7808172609):**
  - `IdcaRepository.recordSimulatedExitHandoff` — puerto exclusivo SIM; writer tag `IdcaEngine.simulatedExitAtomic` registrado en `IdcaAccountingWriterContract` (contrato anterior conservado, tag nuevo justificado).
  - Call sites `IdcaEngine.ts`: `executeExit` (rama SIM), `executeTrailingExit`, `executeBreakevenExit`, `armTakeProfit` — mismas fronteras de escritura, strips documentados por statement.
  - `IdcaExitManager.clearExitState` — wipe del mapa de política (contrato B), aprobado en `scripts/idca_replay_ports.ts` (replay P2 32/32).
  - Residuo P6-1: `expectedQuantity`/`expectedStatus`/`cycleExtraPatch` whitelist `SIM_EXIT_EXTRA_PATCH_ALLOWED_FIELDS` + guards `needs_reconciliation`/`accounting_uncertain`.
- **Intactos:** writers P0/live, schema, migraciones, `checkEntry` comparación íntegra, EntrySignalState/TrailingBuyManager, SmartExitEngine, FIFO/ledger, TradingEngine, RevolutXService strict.

## 4. Migraciones candidatas 099–103 (`db/candidate-migrations/`)

| Migración | Contenido | Estado |
|---|---|---|
| 099 | `idca_accounting_adjustments` | candidata, aplicable en cadena |
| 100 | `idca_writer_provenance` | candidata |
| 101 | `idca_adjustment_superseded` | candidata |
| 102 | `idca_order_money_scale` | candidata — **widening, no aditiva estricta** (ver DDL revisado abajo) |
| 103 | `legacy_fill_ledger` | candidata — **no aplicada en producción** |

**Estado real de 095/096/098** (corrección de contraauditoría): existen en `db/migrations/` pero **no están registradas en el array `MIGRATIONS` del `AutoMigrationRunner`** (que llega hasta 094; 086/087/088/093/094 sí registradas). 096 lo declara en su propia cabecera ("NOT registered in MIGRATIONS — applied only with authorized deployment"); 095 y 098 siguen el mismo patrón operativo. Por tanto su aplicación en producción no es automática: requiere despliegue autorizado explícito. La cadena de test las aplica físicamente en orden sobre PG desechable, lo que acredita compatibilidad, no su estado productivo.

- **Orden verificado** (sobre PostgreSQL desechable, no producción): cadena autorizada `007 → 019 → 020 → 033 → 038 → 042 → 087 → 095 → 096 → 098 → 099 → 100 → 101 → 102`, verificación física por paso + SHA-256 de SQL (`idcaIntegrationMigrationOrder.test.ts` 2/2). 103 se aplica al final, después de la cadena IDCA.
- **Compatibilidad (DDL revisado, no presumido):**
  - 099/100/101: **aditivas** — solo `CREATE TABLE`/`ADD COLUMN`/índices nuevos; ninguna muta filas ni columnas legacy.
  - 102: **`ALTER TABLE institutional_dca_orders ALTER COLUMN ... TYPE numeric(24,8)`** sobre 5 columnas monetarias existentes. En PostgreSQL el widening numérico es sin pérdida de datos, pero **no es aditiva estricta**: toma lock `ACCESS EXCLUSIVE` y puede reescribir la tabla; requiere ventana con la tabla sin escritura concurrente. Ninguna columna pierde escala ni se trunca.
  - No hay down-migrations — reversión por restauración de respaldo (§7), nunca por drop manual.
- **Rollback de migraciones:** si una migración candidata falla a mitad, la transacción de la propia migración revierte; si ya aplicada, reversión = restaurar respaldo previo (§7.3). No se autoriza `DROP` destructivo ni ejecución sin respaldo verificado.

## 5. Clasificación de fallos históricos (candidato `aeccfbea` 7969/7910/43/16 — run `50204601983`; +1 failed vs controles = `LIFE_R8_03` spot-AI LIFE, intermitente sin causa demostrada [pasa local, ausente de runs previos]; anterior `2b862f02` 7966/7908/42/16 en `50189671010`, mismo multiconjunto que `6100e64d` 7963/7905/42/16, `41853663` 7958/7900/42/16)

**42 failed, todos pre-existentes y ajenos a IDCA-P0..P6** (idénticos en controles P3/P4; 0 nuevos):

| Dominio | Archivo | Fallos | Impacto |
|---|---|---|---|
| SPOT | spotHistoryContract | 8 | contrato DTO histórico |
| SPOT | spotCanonicalStrategy | 7 | señales macro/régimen legacy |
| SPOT | spotForwardTwin | 3 | replay snapshots |
| SPOT | spotEngine.integration / spotB15 / spotAiProvenanceR7 / spotAiQualityR6 / spotReplayEngine | 6 | engine+schema SPOT |
| GRID | gridRiskExecution / gridShadowPolicy | 7 | stop-loss y selección shadow |
| TELEGRAM | templates | 9 | placeholders/branding templates |
| AMA | amaStagingMigrationGate | 1 | gate de staging AMA |
| FISCO | fiscoAutoSync | 1 | retry timing |
| **Total** | **13 archivos** | **42** | ninguno toca IDCA |

**16 pendientes:** en 11 archivos cuyo suite falla a nivel de archivo (alertBuilder, antiCrestaWatch, entryDecisionContext, executeTrade, exitPipeline, momentumExpansionDetector, spotDryrunCleanup, spreadFilter, strategies, timeStopDeferred, fiscoRebuild) — assertions sin ejecutar por fallo de suite, dominios ajenos.

**24 archivos fallidos** (con ≥1 test fallido, o suite rota): los 13 anteriores + 11 de suite-rota = dominios SPOT/GRID/TELEGRAM/AMA/FISCO/misc — deuda histórica, fuera de alcance P6 ("no reparar otros dominios por arrastre").

**Flake P0 de control:** `P0RealPgWriters` test B — falla en ambos controles (certifiedP3 43, deliveredP4 43) y **pasó** en el candidato. Clasificado flake intermitente **sin causa raíz demostrada** (hipótesis no probada: timing de teardown del PG embebido; no se afirma como hecho). No demuestra defecto ni solución; no se alteró ni la prueba ni el writer P0.

**Conteos rectificados (cifras de la contraauditoría):** P6 `7958` vs deliveredP4P5 `7949` = **+9 assertions totales** (las 9 nuevas identidades P6, todas passed); P6 vs certifiedP3 `7893` = **+65 assertions totales**.

## 6. Equivalencia de test renombrado (registro explícito old→new)

| Identidad anterior | Identidad actual | Equivalencia |
|---|---|---|
| `idcaExecutionScopeFlow.test.ts` → "executeExit **simulation válida no contacta el venue y escribe contabilidad simulada**" | `idcaExecutionScopeFlow.test.ts` L226 → "simulation válida no contacta el venue y **cierra vía el puerto transaccional SIM**" | Mismo caso: `executeExit` SIM no contacta venue; la escritura se verifica ahora vía el puerto transaccional (evidencia PG nueva acredita contabilidad). No duplicado; normalización justificada. |

Con esta equivalencia: comparación literal candidato vs controles = **0 identidades ausentes realmente nuevas**, 0 failed/pending/archivos nuevos; **+9 assertions vs deliveredP4P5 y +65 assertions vs certifiedP3** (conteos rectificados de la contraauditoría), todas passed.

## 7. Plan definitivo de integración y promoción (NO ejecutado)

### 7.1 Bloqueantes de promoción + mitigación

| Bloqueante | Mitigación |
|---|---|
| Certificación TANGO pendiente | única acción habilitante; este manifest es la evidencia |
| Migraciones 099–103 sin aplicar en producción | plan §7.3 con respaldo previo verificado |
| Flake P0 control sin causa demostrada | clasificado pendiente; no bloquea (en controles, no candidato) |
| Deuda histórica 42/16/24 (SPOT/GRID/TELEGRAM/AMA/FISCO) | fuera de alcance; clasificada por dominio/impacto; **no exonera la promoción** — requiere criterio explícito de aceptación o plan de reparación separado |
| Economía P2 proxy no concluyente | sin backtests nuevos; promoción técnica ≠ decisión económica |
| Limitación PATCH concurrente (P1 registrada) | PATCH config serializado por UI; documentado en parameter-semantic-inventory |
| REAL/live | permanece **legacy** — candidato no activa ni reconfigura REAL |

### 7.2 Contratos UI/config verificados por impacto

- `GET /config/effective` → exitPolicy solicitado/efectivo/razones + diagnósticos (endpoint test en focal).
- PATCH de config preserva campos JSON no editados (entradasPatch 8/8); límites de PATCH concurrente registrados P1 — sin nueva UX.

### 7.3 Procedimiento (propuesto, no ejecutado)

1. **Autorización separada:** certificación TANGO + autorización explícita de producción — nada en este manifest ejecuta.
2. **Respaldo:** `pg_dump` íntegro de la DB productiva + snapshot de volúmenes; verificar restaurabilidad en entorno desechable antes de tocar producción.
3. **Orden de migraciones:** aplicar 099→100→101→102→103 en ese orden, cada una en su transacción; verificación física de objetos por paso (misma rutina que `idcaIntegrationMigrationOrder.test.ts`).
4. **Verificación previa:** diff de HEAD desplegado vs candidato; gate `idca_p3_protection` PASS; tsc+build; focales P0/P1/P3/P4/P5.
5. **Despliegue (fuera de este alcance):** merge a main solo tras autorización; despliegue VPS solo tras verificación.
6. **Verificación posterior:** gate de protección por símbolo sobre código desplegado; reconciliación de ciclos abiertos; wallet sim sin drift; eventos `exit_protection_checkpoint` coherentes.
7. **Reversión/recuperación (condicionada a compatibilidad):**
   - **Revert de código** al SHA previo de producción es seguro **solo si** el esquema aplicado sigue siendo compatible con ese código: con 099–103 aplicadas, las tablas/columnas nuevas son inertes para el código anterior y `numeric(24,8)` es superset de `numeric(*,2)` (102 widening) → el código previo sigue funcionando. Si en el futuro se añadiera una migración no compatible hacia atrás, el revert de código dejaría de ser seguro y requeriría plan específico — la compatibilidad debe verificarse en el momento del revert, no presumirse.
   - **Restauración de respaldo:** NO es automática. Antes de restaurar un respaldo §7.3.2 hay que verificar que **no existen movimientos posteriores** al punto de respaldo (órdenes/ciclos/fills/escrituras de cartera). Si hubo movimientos reales posteriores, restaurar el respaldo antiguo **destruiría datos legítimos** — en ese caso la recuperación es reconciliación manual autorizada (o respaldo más reciente), nunca restauración automática del backup previo.
   - Restauración de datos siempre por respaldo verificado, nunca por DDL destructivo.

## 8. Residuos cerrados en P6

1. **Puerto SIM endurecido:** fee sobre cantidad real bajo lock (`expectedQuantity`), `expectedStatus`/identidad de transición en TP parcial, guards `needs_reconciliation`/`accounting_uncertain`, `cycleExtraPatch` whitelist + validación de fila final; rollback inyectado en 3 fronteras (after_cycle_update, after_wallet_update, after_order_insert) + ACK perdido post-commit = no-op durable.
2. **Escenario P5 V2+V4 BTC+ETH real:** Trailing Buy L1 arm→track→confirm→compra real; safety obligatorio (buyCount+1, orden, cartera) en ambos; **proceso Node nuevo** sobre la misma PG: pre-commit lee checkpoint durable con economicKey exacto; post-commit **el propio hijo comitea las dos ventas** restaurando protección desde filas durables (0 llamadas IO reales); conservación `avail+used == initial+realized` por paso con fees 1% entrada+salida; fallos de lectura y de escritura durables suprimen decisión discrecional sin bloquear protección dura.
3. **Este manifest** + clasificación 42/16/24 + equivalencia renombrado + plan §7.

## 8b. Residuos de contraauditoría cerrados (orden comment-7818807949)

1. **Vigencia económica de la señal bajo lock** (`IdcaRepository.recordSimulatedExitHandoff` + 4 call sites): `expectedEconomics { quantity, capitalUsedUsd, buyCount }` transmitido desde el snapshot de decisión y revalidado bajo `FOR UPDATE` junto a `expectedStatus`; divergencia → `blocked:"identity_stale"` **sin efecto** (sin orden, sin crédito, sin transición, OCO no consumido) y **las 4 rutas retornan**: la evaluación ordinaria rederiva la autorización sobre la fila actual — sin reintento directo ni reutilización de la autorización obsoleta (corrección comment-7825234935; protección dura nunca bloqueada indefinidamente). Telemetría SIM (`tp_armed`, `trailing_exit`, `breakeven_exit`, `exit_executed`, `emitIdcaSnapshot`) publica cantidades/PnL **realmente comprometidos** (`committedQty/Net/releasedCost` del handoff), no el snapshot previo. Cobertura: drift de qty, drift de coste a misma qty, señal invalidada (TP/BE), parcial obsoleta, evaluación legítima autorizada, replay sin duplicado.
2. **Harness P5 corregido, no sorteado:** el defecto era del harness — el PG embebido heredaba la TZ del SO (`Europe/Paris`), almacenando `started_at`/`last_buy_at` ~+1h en el futuro → cooldown/edad bloqueaban legítimamente. `p1IsolatedPostgres` arranca ahora con `timezone=UTC` (convención que el driver asume); **eliminado todo el SQL manual de fechas** en `idcaP5JointLifecycle` (cooldown explicitado en config). Concurrencia efectiva: **dos consumidores SIM en procesos hijo distintos** comitiendo ventas sobre la misma cartera → exactamente 1 venta por ciclo. Spies verificados realmente invocados (`toHaveBeenCalled`) con el write-fail forzado en un pico nuevo (trail 11) que exige escritura durable real; diagnósticos `durableWrite:"failed"`/`durable_state_uncertain` comprobados.
3. **Manifest rectificado** (este documento): conteos +9/+65, flake sin causa demostrada, secuencial vs concurrente (abajo), DDL de la 102 revisado (widening), estado real de 095/096/098, rollback condicionado a compatibilidad, respaldo no automático con movimientos posteriores.

## 8c. Residual de contraauditoría cerrado (orden comment-7826841858)

**Coherencia entre la economía del decisor SIM y la identidad que autoriza el puerto** — reproducción TANGO: misma instancia `IdcaExitManager` con `fail_safe` decidido a AVG=100 seguía devolviendo la señal tras drift a AVG=80/qty=1 (decisión obsoleta en memoria; el puerto autorizaba la fila fresca y vendía a +5% real). Causa raíz: la reconciliación económica de `evaluateExitSignals` solo corría bajo política candidata; bajo legacy el estado quedaba congelado en los valores de siembra.

Corrección mínima en `IdcaExitManager.evaluateExitSignals` (nada de fórmulas/política/LIVE):

- **Reconciliación económica bajo `candidateActive || cycle.mode === "simulation"`**: al evaluar, `avgEntryPrice`, `totalQuantity` y los umbrales dependientes de la economía (`failSafeTriggerPrice`, `breakEvenPrice` estimado no armado, `tpTargetPrice` con la misma fórmula estática/ATRP de la siembra) se recalculan desde la fila vigente. Se preservan pisos, altas, flags armados y estado OCO; no se limpian mapas.
- **Aislamiento pre-P4 intacto**: la adopción de campos durables armados (`protectionArmedAt`, `trailingActiveAt`, `tpArmedAt`, high-water) permanece SOLO bajo política candidata — legacy no arma protecciones desde campos durables (test de aislamiento P4 verde).
- Legacy LIVE: sin cambios, byte-equivalente a P3.

Pruebas en consumidor real (`handleActiveStateForTest` → `evaluateExitSignals` → `executeExit` → puerto real, sin señales inventadas ni ejecutores repetidos como sustituto de la autoridad):

1. Economía 100/.5/50 → `fail_safe` legítimo a 84 (-16%, sin protección previa); spy sobre `recordSimulatedExitHandoff` induce drift consistente fila+cartera (80/1/80/2, wallet 920/80) ANTES del `FOR UPDATE` del puerto REAL → `identity_stale`, cero orden/crédito/transición. Siguiente evaluación ordinaria a 84: el decisor ahora ve AVG=80 (+5%) → **no vende** (RED sin el fix: vendía a +5%). Observación vigente a 60 (-25%) → exactamente una venta, qty=1, fee=0.60, neto=59.40, `used` 80→0.
2. Protección dura armada durablemente por la autoridad ordinaria sigue vendiendo tras el rechazo, por dispatcher, **sin perder piso** (`protectionStopPrice` preservado): primera evaluación rechazada por drift, la siguiente comitea una sola venta en el piso.

**Límite documentado de cobertura por ruta:** `armTakeProfit` no tiene caller ordinario localizado en `IdcaEngine` (solo definición + `armTakeProfitForTest`); su rechazo por `identity_stale` está acreditado a nivel de ejecutor (ForTest), NO por evaluación ordinaria — no se crean call sites nuevos. Las otras tres rutas (`executeExit`, `executeTrailingExit`, `executeBreakevenExit`) sí tienen dispatcher ordinario: `handleActiveState` (señales `evaluateExitSignals`) + fallback de protección.

**Test certificado re-alcanceado (equivalencia §6):** `idcaP4SmartExit` contract B — la aserción "legacy does NOT reconcile avg/qty/high mid-session" codificaba la congelación legacy completa que TANGO identificó como el defecto reproducido (decisión obsoleta en memoria a la que el puerto autorizaba la fila fresca). La orden comment-7826841858 redefine la semántica SIM: la economía se reconcilia bajo cualquier política. El test se actualizó a la nueva invariante: legacy SIM reconcilia **economía** pero **nunca** campos durables armados (`breakEvenArmed` permanece falso pese a `protectionArmedAt` en fila); la alternancia de política re-siembra igual; y la congelación legacy completa sobrevive **scoped a LIVE** — nuevo test dedicado `legacy LIVE stays frozen at seed-time economics (byte-equivalent to P3)`. La parte certificada que se mantiene: la no-adopción de campos armados durables bajo legacy y el aislamiento de política por re-siembra.

### Evidencia: pruebas secuenciales vs concurrentes

| Clase | Qué acredita | Dónde |
|---|---|---|
| **Secuenciales** (un proceso, pasos ordenados) | contabilidad exacta, guards, rollback inyectado, identidad económica, lifecycle por combos, arm→confirm→compra, proceso hijo único pre/post-commit | `idcaP5SimClosePort` 24 tests, `idcaP5JointLifecycle` 5 tests (pasos secuenciales dentro de cada `it`) |
| **Concurrentes reales** (múltiples procesos / promesas simultáneas) | 2 consumidores SIM en hijos distintos sobre cartera compartida → 1 venta; escritores CAS concurrentes en checkpoint; replay port concurrente | hijo-consumidor ×2 (`Promise.all`) en el escenario V2+V4; `idcaCheckpointConcurrency` writers; `idca_replay_ports` 32/32 |

**Separación de evidencia de recuperación** (sin afirmar reinicio completo del scheduler): (a) *proceso frío* — hijo Node nuevo sobre la misma PG restaura protección desde filas durables y comitea la venta; (b) *rechazo por autorización obsoleta* — `identity_stale` retorna sin efecto y la siguiente evaluación ordinaria decide sobre la fila actual; (c) *nueva entrada* — `checkEntry` real en el hijo/padre. **No se afirma reinicio del scheduler en producción** — solo wipe de mapas en memoria en proceso + proceso hijo nuevo, probados.

### Validación remota final — run `50204601983` sobre HEAD `aeccfbea` (evidencia `P4_REMOTE_RUNS/50204601983/`)

- **Focal `environment-and-regression`: SUCCESS — 15/15 archivos, 269/269 tests, exit 0**; `idca_p3_protection` PASS (todos los hunks `approved_hunks_not_unchanged`); tsc+build PASS.
- **General 3 brazos:** certifiedP3 `b943f32b` 7893/7835/42/16 · deliveredP4P5 `8f0ce1e9` 7949/7891/42/16 · **candidate `aeccfbea` 7969/7910/43/16**.
- Comparación multiconjunto ruta+fullName+status (con normalización del renombrado §6): **0 nuevos pending, 0 ausentes** vs ambos controles. **1 failed nuevo vs ambos controles:** `R8 LIFE tests — LIFE_R8_03: anti-overlap with deferred` (subsistema spot-AI LIFE, ajeno a IDCA; timeout 5000 ms, no fallo de aserción; blobs del test y del store byte-idénticos en las 4 revisiones). **Registrado por TANGO (comment-7834579743) como pendiente de integración general SPOT, NO atribuible a IDCA**: aislamiento comparativo 40/40 verde en ambas revisiones (evidencia `R8_LIFE_R8_03/ISOLATION_REPORT.md`); hipótesis starvación del event loop bajo contención del runner CI, sin causa demostrada. +19 passed vs deliveredP4P5 (7910-7891), +75 vs certifiedP3 (7910-7835), +2 vs candidato anterior `2b862f02` (7910-7908); totales +76/+20/+3. *(Aritmética rectificada por TANGO comment-7834579743.)*
- Run intermedio `50203503584` sobre `d14027ee`: focal rojo por el test de contrato B (§8c) que codificaba la congelación SIM; re-alcanceado y revalidado en `50204601983`. General no extraído (HEAD intermediado).
- Validaciones anteriores (referencia): `50189671010` sobre `2b862f02` — focal 266/266, general `7966/7908/42/16`, multiconjunto limpio; `50152778908` sobre `6100e64d` — focal 263/263, `7963/7905/42/16`; `50094154548` sobre `41853663` — focal 258/258, `7958/7900/42/16`.

## 9. Límites de la certificación

- Sin runtime real/Shadow continuo: todo el alcance probado es harness SIM aislado + PG desechable.
- Cierre técnico probado ≠ aprobación operativa/económica: queda certificación independiente TANGO.
- Migraciones descritas, no ejecutadas. PR23/PR27 mapeados, no re-portados. PR28/ORIÓN no tocados.

## 8d. Cierre de la orden comment-7850007060 (aceptación residual-2 + re-verificación del defecto de economía obsoleta)

La orden acepta el delta de las 4 rutas (`2b862f02`) y exige cerrar el defecto de economía obsoleta en la reevaluación (mismo requisito de reautorización de comment-7825234935). **El defecto ya estaba corregido en HEAD** por la subsanación residual 3 (`d14027ee`/`aeccfbea`, §8c): la reconciliación económica de `evaluateExitSignals` corre bajo `candidateActive || cycle.mode === "simulation"`.

Verificación contra la reproducción literal de la orden (nuevo `idcaStaleEconomyRepro.test.ts`, añadido a los targets focales del workflow):

- Mismo manager, misma parametrización TANGO (ATR=1, política legacy `{}`, asset TP15/TR3.5/M1.5, fila SIM avg=100/qty=.5/cost=50, precio 84) → `fail_safe` legítimo; drift a 80/1/80/2 → **misma instancia ya no emite `fail_safe`** (trigger recalculado 70.4 < 84). RED verificado en worktree `e9853462` (falla: repite `fail_safe` con AVG=100 cacheado), GREEN en `5a63e398`.
- Manager nuevo sobre la fila tras drift → `[]` (equivalencia de decisión, ya existente).

Pruebas exigidas por la orden ya entregadas en §8c y re-verificadas en HEAD `5a63e398`: port suite **24/24** (identity_stale ×4, 4 rutas cero-efecto, dispatcher real, eval a 84 no vende, una venta válida, hard stop armado vende tras rechazo sin perder piso); suites focales hermanas verdes (consumer/smart/residual-caller **56/56**); protección PASS (`approved_hunks_not_unchanged`); tsc limpio.

**Runtime sin cambios desde `aeccfbea`** → no corresponde comparación general nueva (orden: solo si cambia runtime). Baseline vigente: run `50204601983` → candidato 7969/7910/43/16, 0 nuevos pending/ausentes vs controles, único failed nuevo `LIFE_R8_03` (pendiente integración SPOT, no atribuible a IDCA).

**Validación remota focal — run `50364764646` sobre `bffbd649` (evidencia `P4_REMOTE_RUNS/50364764646/`):** focal SUCCESS **16/16 archivos, 271/271 tests** (269+2 del REPRO verbatim), protección PASS, tsc+build PASS; general skipped (marker `[p4]`, runtime sin cambios).
