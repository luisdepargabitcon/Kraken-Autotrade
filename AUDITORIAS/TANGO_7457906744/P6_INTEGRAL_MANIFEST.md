# P6 — MANIFEST INTEGRAL CANDIDATO IDCA — 2026-12-17

**Orden:** Issue #29 comment-7808172609. **Rama exclusiva:** `integration/idca-p0-r6-20261210`.
**HEAD protegido:** `8f0ce1e941f3f6212ed31b67067ad9449cf38fe3` (runtime funcional previo `34ee815c`, revisión de gates `cf86d878`).
**HEAD candidato P6:** `41853663` — residuos 1+2+3 sobre HEAD protegido (runtime `1448aff6`+`7a444642`; docs/evidencia este mismo commit).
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
| Recuperación | Restart en memoria (wipe Maps) y **proceso Node nuevo sobre la misma PG** | Probado | P3 child, P6 child pre/post-commit |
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
| 102 | `idca_order_money_scale` | candidata |
| 103 | `legacy_fill_ledger` | candidata — **no aplicada en producción** |

- **Orden verificado** (sin ejecutar en producción): cadena autorizada `007 → 019 → 020 → 033 → 038 → 042 → 087 → 095 → 096 → 098 → 099 → 100 → 101 → 102` sobre PostgreSQL desechable, verificación física por paso + SHA-256 de SQL (`idcaIntegrationMigrationOrder.test.ts` 2/2). 103 se aplica al final, después de la cadena IDCA.
- **Compatibilidad:** aditivas (tablas/columnas nuevas); ninguna muta filas legacy ni escritores certificados; no hay down-migrations — reversión por restauración de respaldo (§7), nunca por drop manual.
- **Rollback de migraciones:** si una migración candidata falla a mitad, la transacción de la propia migración revierte; si ya aplicada, reversión = restaurar respaldo previo (§7.3). No se autoriza `DROP` destructivo ni ejecución sin respaldo verificado.

## 5. Clasificación de fallos históricos (candidato 7958/7900/42/16 — run final `50094154548` en `41853663`; multiconjunto idéntico al clasificado en `50017732880`/`50092576651`)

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

**Flake P0 de control:** `P0RealPgWriters` test B — falla en ambos controles (certifiedP3 43, deliveredP4 43) y **pasó** en el candidato; intermitente de timing de teardown PG embebido. **No demuestra solución** — clasificado flake pendiente de causa; no se alteró ni la prueba ni el writer P0.

## 6. Equivalencia de test renombrado (registro explícito old→new)

| Identidad anterior | Identidad actual | Equivalencia |
|---|---|---|
| `idcaExecutionScopeFlow.test.ts` → "executeExit **simulation válida no contacta el venue y escribe contabilidad simulada**" | `idcaExecutionScopeFlow.test.ts` L226 → "simulation válida no contacta el venue y **cierra vía el puerto transaccional SIM**" | Mismo caso: `executeExit` SIM no contacta venue; la escritura se verifica ahora vía el puerto transaccional (evidencia PG nueva acredita contabilidad). No duplicado; normalización justificada. |

Con esta equivalencia: comparación literal candidato vs controles = **0 identidades ausentes realmente nuevas**, 0 failed/pending/archivos nuevos; +56 assertions netas vs P3 histórico, todas passed.

## 7. Plan definitivo de integración y promoción (NO ejecutado)

### 7.1 Bloqueantes de promoción + mitigación

| Bloqueante | Mitigación |
|---|---|
| Certificación TANGO pendiente | única acción habilitante; este manifest es la evidencia |
| Migraciones 099–103 sin aplicar en producción | plan §7.3 con respaldo previo verificado |
| Flake P0 control sin causa demostrada | clasificado pendiente; no bloquea (en controles, no candidato) |
| Deuda histórica 42/16/24 (SPOT/GRID/TELEGRAM/AMA/FISCO) | fuera de alcance; clasificada por dominio/impacto; no exonera sin evidencia |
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
7. **Reversión/recuperación:** restaurar respaldo §7.3.2 + revert al SHA previo de producción; las migraciones candidatas son aditivas → revert de código es seguro; restauración de datos por respaldo, nunca por DDL destructivo.

## 8. Residuos cerrados en P6

1. **Puerto SIM endurecido:** fee sobre cantidad real bajo lock (`expectedQuantity`), `expectedStatus`/identidad de transición en TP parcial, guards `needs_reconciliation`/`accounting_uncertain`, `cycleExtraPatch` whitelist + validación de fila final; rollback inyectado en 3 fronteras (after_cycle_update, after_wallet_update, after_order_insert) + ACK perdido post-commit = no-op durable.
2. **Escenario P5 V2+V4 BTC+ETH real:** Trailing Buy L1 arm→track→confirm→compra real; safety obligatorio (buyCount+1, orden, cartera) en ambos; **proceso Node nuevo** sobre la misma PG: pre-commit lee checkpoint durable con economicKey exacto; post-commit **el propio hijo comitea las dos ventas** restaurando protección desde filas durables (0 llamadas IO reales); conservación `avail+used == initial+realized` por paso con fees 1% entrada+salida; fallos de lectura y de escritura durables suprimen decisión discrecional sin bloquear protección dura.
3. **Este manifest** + clasificación 42/16/24 + equivalencia renombrado + plan §7.

### Validación remota final (evidencia `P4_REMOTE_RUNS/50094154548/`)

- **Focal `environment-and-regression`: SUCCESS — 15/15 archivos, 258/258 tests, exit 0**; `idca_p3_protection` PASS; tsc+build PASS.
- **General 3 brazos:** certifiedP3 `b943f32b` 7893/7834/43/16 · deliveredP4P5 `8f0ce1e9` 7949/7891/42/16 · **candidate `41853663` 7958/7900/42/16**.
- Comparación multiconjunto ruta+fullName+status (con normalización del renombrado §6): **0 nuevos failed, 0 nuevos pending, 0 archivos fallidos nuevos** vs ambos controles; las 9 identidades ausentes vs deliveredP4P5 son las nuevas pruebas P6 (todas passed); el +1 failed de certifiedP3 es el flake P0 de control.
- Run intermedio `50092576651` (runtime idéntico `1448aff6`): mismo resultado general; el focal solo falló por errores de tipos estrictos en las suites nuevas, corregidos en `7a444642` y re-validados en `41853663`.

## 9. Límites de la certificación

- Sin runtime real/Shadow continuo: todo el alcance probado es harness SIM aislado + PG desechable.
- Cierre técnico probado ≠ aprobación operativa/económica: queda certificación independiente TANGO.
- Migraciones descritas, no ejecutadas. PR23/PR27 mapeados, no re-portados. PR28/ORIÓN no tocados.
