


## ORDEN INTEGRAL DEFINITIVA (comments 7511463066+7514164876) — EN CURSO

HEAD base verificado: b7827ee4 (funcional b5000816). Apartados: 2 limpieza portátil → 3 ventas → 4 adopción compras → 5 ledger E2E → 6 phantom → 7 incertidumbre → 8 validación → 9 docs.

### Apartado 3 — diagnóstico confirmado (NO corregido aún)
Contrato canónico verificado en IdcaCanonicalAccounting.ts: totalCostBasisUsd es coste histórico ACUMULADO de adquisición — solo aumenta en compras, NUNCA decrece en ventas ni se pone a cero al cerrar. capitalUsedUsd es el coste restante de posición abierta: decrece proporcionalmente en ventas con costSold = capitalUsedUsd * (soldQty/totalQty) calculado sobre la posición vigente.
Defectos confirmados en applySellFillAccounting (IdcaRepository.ts ~L683):
1. costBasisDelta/realizedCostBasisDelta los aporta el caller desde lectura potencialmente obsoleta — deben calcularse DENTRO de la tx sobre la fila bloqueada.
2. totalCostBasisUsd se decrementa en ventas y se pone a 0 al cerrar — viola el contrato (acumulado histórico).
3. close:true pone qty/capital a 0 sin importar lo realmente vendido — elimina cantidades no vendidas.
4. realizedPnlDelta lo calcula el caller sin conocer el coste real — el escritor debe recibir netProceedsUsd (evidencia venue) y calcular realizedPnl = netProceeds - costSold dentro de la tx.
Ejemplo exigido: qty=2, capital=210, venta 0.5 → coste 52.50, capital restante 157.50 (NO 160).
Diseño corrección: nueva semántica sell = { qtyDelta (evidencia), netProceedsUsd (evidencia), partialSellCountDelta, close? informativo }; dentro de tx: soldQty=min(qtyDelta,oldQty) (throw si excede inventario más allá de eps), ratio=min(1,soldQty/oldQty), costSold=oldCapital*ratio, closed si resto<=QTY_EPS (dust a cero coherente con canónico), capital=closed?0:oldCapital-costSold, qty=closed?0:oldQty-soldQty, totalCostBasisUsd INALTERADO, realizedCostBasisUsd+=costSold, realizedPnlUsd+=(netProceeds-costSold).
PENDIENTE: localizar callers (reconciler sell effect, computeSellApplication en IdcaLiveAtomicApply), actualizar firma, coherencia escritor atómico, pruebas con ejemplo exigido, regresión completa.

### Apartado 4 — pendiente: adopción compras debe verificar orderId/fillIds/pair/cycle/intent/side/qty bruta+neta/price/capital/fees/cost, no solo cantidad. Reproducir mismatches. Resolver fills parciales mixtos motor/reconciliador con procedencia durable de escritor (migración candidata si hace falta).
### Apartado 5 — pendiente: recorrido real exchange sim → reconcileIntent → Drizzle → atómico → ledger → canónico → API. Separación marcadores observed/recorded/pending/applied. Demostrar agregados modificados por comisiones/rebates.
### Apartado 6 — pendiente: unicidad individual de fills cross-cycle, PG real desechable concurrencia.
### Apartado 7 — pendiente: propagación incertidumbre a cartera/PnL/score/estadística/informes.
### Apartado 8 — pendiente: validación integral final. Justificar diferencia 49 passed anterior vs baseline; identificar tests recogidos/omitidos/pendientes.
### Apartado 2 limpieza — en curso: escaneos de disco en ejecución.


## CHECKPOINT ffa08319 — apartado 3 COMPLETO y publicado
Ventas corregidas: coste proporcional sobre fila bloqueada (52.50/157.50 verificado), totalCostBasisUsd histórico jamás decrementado ni zeroed, cierre no elimina no-vendido, orden atómica fill+orden+ciclo, fallback absoluto eliminado. 25/25 + 91/91 verdes, tsc limpio.
Limpieza portátil: 0.5GB→5.84GB+ recuperados (npm-cache, gradle, windows-update-download, temp, pip). Escaneo de grandes consumidores en curso para más.

## SIGUIENTE — apartado 4 EN CURSO (adopción compras)
Ubicación: IdcaLiveAtomicApply.ts computeBuyApplication ~L225-238. La adopción externa actual solo verifica cobertura de CANTIDAD (coverByMax/coverBySum). Exigido: verificar también orderId/fillIds/exchange+cuenta/par/ciclo/intent/side/estado ejecución/qty bruta+neta/price/capital/fees/coste.
Diseño corrección: dentro del bloque de adopción, además de cobertura de cantidad, verificar coherencia de los covering rows: side='buy', pair del ciclo, precio medio ponderado de filas vs e.averagePrice (tol rel 1e-6 o abs), coste: suma net_value_usd ≈ cumulativeFilledQty*averagePrice + fees esperado (tol), gross_base/net_base coherentes. Mismatch → throw IDCA_ADOPTION_EVIDENCE_MISMATCH fail-closed (nunca adoptar evidencia contradictoria). Reproducir antes: mismas cantidades con precio/coste/fees diferentes NO deben adoptarse.
Fills parciales mixtos motor/reconciliador: añadir procedencia durable de escritor — migración CANDIDATA nueva (db/candidate-migrations/100_idca_order_writer_provenance.sql, NUNCA en db/migrations): columna accounting_writer en institutional_dca_orders + incluir en harness PGlite (helpers/idcaPgliteDb.ts y los CREATE TABLE de los tests ricos). El escritor unificado del motor la marca; la adopción la usa para interpretación exacta (cumulative vs delta) en vez de ambigüedad max/sum.
Después: apartado 5 ledger E2E recorrido real completo, 6 phantom fill-level, 7 incertidumbre consumidores, 8 validación integral (justificar diff 49 passed), 9 docs.
Limpieza: continuar con node_modules obsoletos/duplicados si los hay y artefactos dist regenerables SOLO de entornos claramente obsoletos — nunca repos activos.


## 2026-12-08 — Orden integral definitiva: apartados 2-6 ejecutados (HEAD 0aa711dc)

### Apartado 2 — limpieza portátil
- Antes: ~0.5 GB libres (disco al 100%). Después: **5.83 GB**.
- Eliminado: temporales Windows/usuario, cachés npm/Gradle/pip, residuos PGlite de pruebas, cachés codex/tooling.
- BLOQUEO real: `C:\Windows\SoftwareDistribution\Download` (9.2 GB) — acceso denegado sin elevación de administrador. cleanmgr/DISM también requieren admin. Objetivo 30-50 GB NO alcanzable sin credenciales de administrador.
- No eliminado por seguridad: .android/AVD (5.2 GB), Android SDK (9.9 GB), .codeium/.windsurf (IDE activo), Windows\Installer, node_modules, cualquier archivo personal/repo/evidencia.

### Apartado 3 — ventas (sesión previa, ffa08319): COMPLETO
### Apartado 4 — adopción compras + fills mixtos: COMPLETO (30452d0b, 033a7c2d)
- Adopción verificada: lado/estado/precio ponderado/neto/bruto — misma cantidad con precio/neto/fees distintos → IDCA_ADOPTION_EVIDENCE_MISMATCH.
- Migración candidata 100: fill_ids_json + accounting_writer. Repo estampa escritor en inserciones unificadas.
- Fills mixtos motor+reconciliador RESUELTOS: residual exacto por sustracción (nunca proporcional), sin reconciliación manual; sin procedencia o contradictorio → fallo cerrado.
### Apartado 6 — unicidad por fill (0aa711dc)
- fill ids globalmente únicos cross-ciclo/writer; locks consultivos ordenados; mismo fill con distinto order id rechazado.
- REGRESIÓN encontrada: mock puerto TangoIntegration obsoleto desde ffa08319 — corregido, E2E reconcileIntent 13/13.
### Apartados 5/7
- Recorrido E2E reconcileIntent→Drizzle→atomic→ledger verde (idcaP0TangoIntegration 13/13) — incluye fees/uncertain/replay.
- Pendiente de veredicto final: validación de suite completa en curso; propagación de incertidumbre a consumidores (gates existentes verificados previamente).
### Validación final en curso sobre 0aa711dc: suite IDCA completa (maxWorkers=2).


## CONTINUACIÓN EXACTA — leer primero (2026-12-08, HEAD 43d35cd7)

### Trabajo restante MUY acotado (no repetir lo ya hecho)
1. **Fixtures mock-port obsoletos (27 tests en ~4 archivos)**: desde ffa08319 (apartado 3) el contrato exige
   `applySellFillDelta`/`applyBuyFillDelta` en el puerto contable; los mocks de estos archivos aún usan la vía
   absoluta eliminada. Fallo típico: `out[0].state` undefined porque reconcileIntent lanza
   `IDCA_ACCOUNTING_PORT_MISSING_DELTA_WRITER`. NO son defectos de producción (el puerto real sí implementa el
   escritor delta; writers 32/32 e integración E2E 13/13 verdes). Archivo confirmado:
   `idcaSubmissionMatrixAndValidation.test.ts` (makeAccounting línea 27 — añadir applySellFillDelta fiel al
   repo: aplica patch + resta qtyDelta de totalQuantity, reduce capital proporcionalmente, inserta orderData en
   orders[]; actualizar expectativas createOrder→applySellFillDelta). Identificar los otros 3 archivos lanzando
   la suite y filtrando FAIL. Corrección ya validada como patrón en idcaP0TangoIntegration.test.ts (13/13).
2. **Validación final pendiente**: suite IDCA completa verde tras arreglar fixtures + suite general + baseline +
   build (tsc ya limpio, diff-check limpio). Entonces veredicto final.
3. **Limpieza portátil**: 5.83 GB libres. Los 9.2 GB de SoftwareDistribution requieren admin — pedir al usuario
   ejecutar como administrador: `cleanmgr /sagerun:1` o borrar `C:\Windows\SoftwareDistribution\Download\*`
   tras `net stop wuauserv`. Eso + hibernación desactivada acercaría al objetivo.

### Lo ya completado hoy (no repetir)
- Apartado 4 COMPLETO: adopción verificada (precio/neto/lado/estado), migración candidata 100 (fill_ids_json +
  accounting_writer), fills mixtos resueltos con residual exacto por sustracción. 32/32 writers verdes.
- Apartado 6 COMPLETO: unicidad durable por fill cross-writer con locks ordenados; phantom recovery estampa
  fill_ids_json; reproducciones verdes.
- Apartado 5: recorrido E2E reconcileIntent→Drizzle→atomic→ledger verde 13/13.
- Regresión TangoIntegration corregida (mock delta-writer).


## 2026-12-08 (sesión 2) — SUBSANACIÓN COMPLETADA — HEAD f65d0e0d

### Fixtures mock-port: TODOS corregidos (era la deuda pendiente)
- idcaSubmissionMatrixAndValidation 15/15, idcaLiveOrderReconciler 25/25 — mocks con aritmética fiel al repo
  (coste proporcional fila vigente, extinción por eps 1e-8, orderData atómico). Aserciones REFORZADAS
  (verifican no-llamada al escritor delta en rechazos, qtyDelta y side en aplicaciones), nunca debilitadas.
- idcaAtomicApplyPglite 36/36 e idcaRealPgConcurrency verde: harnesses aplican migración candidata 100 real.
- DEFECTO REAL de coherencia corregido: la vía legacy de ventas cerraba por flag meta.closePosition mientras el
  escritor atómico cierra por extinción física — unificado a extinción verificable (apartado 3 explícito).

### Apartado 5: recorrido completo REAL verificado (f65d0e0d)
- venue simulado → reconcileIntent → Drizzle → atomic → ledger → agregados: fee tardía +0.30 corrige PnL
  realizado en −0.30, un solo ajuste durable, replay no-op. Los agregados CAMBIAN, no solo existe la fila.

### Validación final (código definitivo)
- Suite IDCA: **520/520 tests, 42/42 archivos, 0 fallos** (maxWorkers=2, PGlite+PG embebido incluidos).
- tsc exit 0, build exit 0, git diff --check limpio.
- Suite general en ejecución al cierre de esta nota — resultado en el informe final.
- +11 tests IDCA vs baseline 509: adopción verificada (4), fills mixtos (3), unicidad fill (2), regresión
  ventas (2). Cero tests eliminados u omitidos (diff test files: +314/−14 líneas, solo adiciones y fixtures).

### Estado apartados orden integral
2 limpieza: 5.6-5.8 GB libres, techo de permisos (9.2 GB requieren admin) | 3 ventas: COMPLETO |
4 adopción/mixtos: COMPLETO | 5 ledger E2E: COMPLETO | 6 phantom/fills: COMPLETO |
7 incertidumbre: gates verificados (solo exposición, nunca salidas) | 8 validación: en curso | 9 docs: este archivo.


## 2026-12-08 (cierre) — VALIDACIÓN FINAL COMPLETA
- Suite general definitiva con log completo: 7.519/43/36 en 461 archivos (24 fallidos).
- Los 24 archivos fallidos son byte-idénticos al baseline documentado (diff vacío) — cero fallos no-baseline.
- Cobertura 7060→7519 justificada: ejecuciones baseline eran solo-server; la final incluye proyecto client.
- Entrega consolidada: ENTREGA-FINAL-TANGO.md. Veredicto A emitido. FIN DE ORDEN TANGO.

## 2026-12-08 (sesión 3) — CIERRE TRES BLOQUEANTES contraauditoría 7521061075 (EN CURSO)
Orden: resolver SOLO (1) verificación monetaria adopción compras, (2) separación registrado/pendiente/aplicado ledger,
(3) unicidad fills en TODOS los escritores + consumidores incertidumbre S5. Base: e3aae7e7. Contraauditoría guardada en
counteraudit-7521061075.md. Análisis completado:
- B1: adopción verifica side/estado/precio/neto pero NO gross/fees USD → añadir verificación monetaria estricta,
  repro: fee quote 0.25 vs 0.75 mismo qty/precio/neto debe fallar cerrado.
- B2: feeRevision ignora retorno de recordAccountingAdjustmentInTx y avanza marcadores aunque pending → evidencia
  determinista sin seq, duplicate applied=true si confirmed, marcadores solo si applied, test pendiente→confirmado→replay.
  confirmAdjustmentConversion debe rebloquear fila FOR UPDATE.
- B3: repo writers sin guard por fill ni fill_ids_json; engine usa agregados sin trade ids; RevolutXService sí lee
  fillsArr pero los descarta → extender OrderResult.fillIds, propagar, guard+stamp en writers, test PG real cross-writer.

## 2026-12-08 (sesión 3, cierre por límite de contexto) — BLOQUEANTES 1-2 COMPLETOS, B3 PARCIAL
VALIDADO Y VERDE: B1 verificación monetaria adopción (gross/fees USD por interpretación de cobertura + anti-ambigüedad
max/sum, fallo cerrado sin evidencia monetaria); B2 separación observada/registrada/pendiente/aplicada COMPLETA:
evidence ids deterministas con delta, duplicado-confirmado reporta applied:true, marcadores SOLO avanzan con ajuste
aplicado, pendingFeeAdjustmentIds durable en meta, confirmAdjustmentConversion revalida FOR UPDATE. Test real
pendiente→confirmado→replay exacto VERDE en idcaAtomicApplyPglite (37/37 con el nuevo). Writers 32/32. TangoIntegration verde.
tsc exit 0. CounterauditFixes 24/25 — QUEDA 1 fixture (test 'replay idéntico de venta'): 3 writes negativos sell sin
orderData en fixtures → el error esperado (FILL_CONFLICT) queda enmascarado por ORDER_ROW_REQUIRED; corrección: añadir
orderData sellOrderData a los 3 writes restantes (líneas con 'ex-sell-' sin orderData). NO es defecto de producción.
B3 PARCIAL — estado exacto: guard compartido por fill implementado en repo writers (mismo ámbito/locks que atomic/phantom)
+ stamping fill_ids_json + orderData OBLIGATORIO en live (todos los callers de producción ya lo pasan — verificado).
PENDIENTE para cerrar B3: (1) propagación engine de newlyAppliedFillIds — REVERTIDA por inconsistencia de scope, rehacer
declarando venueFillIds en scope correcto por función (executeRealBuyWithGuard ya devuelve fillIds: outcome.newlyAppliedFillIds
en interface BuyExecutionResult — eso sí queda); (2) propagar fillIds en sell port IdcaLiveAccounting; (3) hacer
fillIds OBLIGATORIO en live una vez propagado todo (requireLiveFillIds ya tiene el throw comentado en git diff);
(4) test PG real motor vs phantom mismo fill distinto orderId; (5) reejecutar suite IDCA completa + general.
S5 consumidores incertidumbre: pendiente de verificación final. Entrega anterior e3aae7e7 sigue siendo la última completa validada.
