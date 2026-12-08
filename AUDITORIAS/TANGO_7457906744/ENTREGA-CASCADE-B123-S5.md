# ENTREGA CASCADE — CIERRE DE LOS TRES BLOQUEANTES CONTABLES + S5
## Orden: issue #22 comment-7527495272 + evidencias comment-7527952864
## Rama: candidate/idca-accounting-p0-20261207

**HEAD remoto verificado: `9261f610`** (documental). SHA funcional: `01b0f88b` (S5 route-contract) sobre `37a348a4` (núcleo B3/B2/S5) y B1 en `096f01b2` + refinamiento.

---

## B1 — VERIFICACIÓN MONETARIA COMPLETA DE ADOPCIÓN: COMPLETO

**Defecto contraauditado**: la adopción comparaba precio/neto pero NO gross_value_usd ni fees_usd — misma qty/precio/neto con fee quote 0.25 vs 0.75 se adoptaba incorrectamente.

**Corrección** (`IdcaLiveAtomicApply.ts`, commit `096f01b2` + refinamiento):
- La adopción estricta exige que las filas reconstruyan el gross y las fees acumuladas del venue bajo la MISMA interpretación de cobertura.
- Cobertura ambigua (max y sum coinciden con más de una fila) → fallo cerrado.
- Evidencia monetaria ausente → fallo cerrado (estructuralmente imposible en el esquema: net_value_usd es NOT NULL — verificado honestamente en la matriz).
- Residual de fills mixtos: residCostFee corregido por sustracción exacta (ya no resta xFeesUsd incorrectamente).

**Reproducción negativa → corrección → prueba positiva**: matriz `idcaAdoptionStrictMatrix.test.ts` **11/11 verde** — caso 1 reproduce exactamente el defecto de la contraauditoría (0.25 vs 0.75 → rechazo); caso 4 control positivo (fila coherente completa sí adopta).

## B2 — SEPARACIÓN REGISTRADO/PENDIENTE/APLICADO: COMPLETO

**Defecto contraauditado**: los marcadores appliedFees/appliedCostBasisFeeUsd/appliedNetQty avanzaban aunque el ajuste quedara pendiente (pending_review/pending_conversion).

**Corrección** (`096f01b2`):
- Marcadores solo avanzan cuando `recordAccountingAdjustmentInTx` retorna applied:true.
- Skip reasons distintos: fee_revision_pending vs fee_revision_recorded_in_ledger.
- Evidence ids con delta — revisiones distintas con igual acumulado final no colisionan; replay dedupe exacto.
- Duplicado de ajuste confirmado reporta applied:true (semántica exacta de avance de marcadores).
- confirmAdjustmentConversion revalida bajo FOR UPDATE.

**Pruebas NUEVAS en PostgreSQL real desechable multiconexión** (esta ronda):
- **Test J — revisiones solapadas**: acumulativo 0.5 → 0.75 se aplica como deltas exactos independientes una única vez; duplicado fuera de orden dedupe sin recontabilizar (applied:true para avance exacto); mismo evidenceId con importe distinto → IDCA_ADJUSTMENT_EVIDENCE_CONFLICT sin tocar nada. VERDE.
- **Test K — confirmación concurrente**: 5 conexiones confirman la misma conversión pendiente — exactamente 1 aplica, 4 duplicados, el agregado se mueve exactamente una vez (+0.33, no +1.65). VERDE.
- Test A actualizado al contrato corregido (duplicados confirmados reportan applied) reforzando el invariante real: una sola fila durable, un solo efecto en agregados.

## B3 — UNICIDAD INDIVIDUAL DE FILLS COMPARTIDA POR TODOS LOS ESCRITORES: COMPLETO

**Defecto contraauditado**: los writers del repositorio solo protegían por exchangeOrderId; requireLiveFillIds era omisible; el replay de ventas no verificaba net/ids; caminos iniciales plus/recovery separados; puerto de ventas sin fillIds.

**Correcciones** (commit `37a348a4`):
1. **Exigencia sobre modo EFECTIVO**: requireLiveFillIds/assertLiveFillIdentity se aplica dentro de la transacción sobre el modo persistido en la fila bloqueada — un caller no puede declarar simulation sobre un ciclo live ni omitir fillIds (IDCA_FILL_IDENTITY_REQUIRED). Eliminado el never-cast del helper.
2. **Sell replay endurecido**: verifica ratio de net proceeds y conjunto exacto de fill ids — divergencia → IDCA_FILL_CONFLICT.
3. **createCycleWithInitialFill atómico**: ciclo+orden+claim de fills en UNA transacción para las entradas iniciales plus/recovery (antes dos writes separados sin identidad).
4. **Puerto legacy de compras unificado**: orderData viaja en la tx del escritor delta — la orden ya no se inserta en transacción separada en el camino real.
5. **Propagación completa**: engine 6 sitios buy con venueFillIds de execResult; reconciler propaga newIds exactos del delta a ambos efectos; manual buy usa su evidencia de registro como fill id sintético.
6. **Verificación de alcanzabilidad**: los efectos legacy applyReconciledBuy/SellEffect NO son alcanzables en producción live (resolveStore es fail-closed sin Drizzle → atomicStore siempre true) — documentado; aun así quedan corregidos y endurecidos.

**Reproducción negativa → corrección → prueba positiva en PostgreSQL REAL multiconexión** (tests F/G/H/I, todos verdes):
- F: repo writer nunca reclama fill ya contabilizado por atomic (distinto orderId) — y viceversa. IDCA_FILL_ID_SCOPE_CONFLICT sin persistir nada.
- G: carrera concurrente repo-vs-atomic por el mismo fill (4 rondas) — exactamente un ganador, contabilidad exacta de una sola aplicación.
- H: phantom recovery vs repo writer en ambas direcciones — conflicto fail-closed.
- I: live sin fillIds falla cerrado; declarar simulation sobre ciclo live no elude la exigencia (modo efectivo).

## S5 — CONSUMIDORES DE INCERTIDUMBRE: COMPLETO

**Corrección**: el contrato AccountingCertainty colapsaba la distinción exigida. Extendido con `structuralReasons`/`monetaryReasons`/`kind` (none|structural|monetary|mixed) — clasificación por naturaleza real:
- Estructural: execution_unverified, buy_without_positive_data, blocking, needs_reconciliation (cantidad/proveniencia no acreditable).
- Monetaria: adjustment_*, fee_unknown, fee_evidence_unknown, fee_amount_missing (solo valores monetarios).

**Consumidores verificados** (`idcaS5UncertaintyConsumers.test.ts` **11/11**):
- Contrato de lectura único (engine/API/informes/feeds) expone la distinción.
- Lista: cycleAccountingFlag (enrichCyclesWithAnchor) propaga el flag durable con kind.
- Detalle: GET /cycles/:id incluye accountingCertainty completo — verificado en contrato de ruta.
- Puerta de exposición bloquea con incertidumbre; salidas reductoras preservadas con cantidad verificable (totalQuantity computada aunque la fee sea incierta).
- Beneficios provisionales jamás definitivos: rebuild con incertidumbre no confirma agregados.
- FISCO/ORION: el contrato único del que dependen expone la distinción (sin cambios en esos módulos — fuera de alcance).

## VALIDACIÓN INTEGRAL (código definitivo)

| Verificación | Resultado |
|---|---|
| Suite IDCA completa | **549/549 tests, 44/44 archivos, 0 fallos** |
| PG real embebido multiconexión | 11/11 cross-writer + 5/5 phantom/crash/caps |
| TypeScript | exit 0 |
| Build | exit 0 (dist/index.cjs 4.9mb) |
| git diff --check | limpio en código (whitespace solo en logs históricos de evidencia) |
| Suite general | 7548 passed / 43 failed / 36 skipped — ver comparación baseline |
| Migraciones candidatas | 099/100 validadas en PGlite y PG embebido desechables |

**Nota de infraestructura**: con paralelismo alto el portátil agota el timeout de 5s de PGlite/embebido (timeouts, no defectos — todos pasan aislados). La validación definitiva usa maxWorkers=3. Cero tests eliminados/omitidos/debilitados; los fixtures se reforzaron.

## PRs #23/#27/#28
Identificados independientemente en la contraauditoría (documentados, sin integración ni cambios de estado — prohibición absoluta respetada). Sin acceso gh autenticado en este entorno para refrescar su estado; no solapan los archivos modificados en esta ronda salvo el conflicto ya conocido de #23 en EntradasTab.tsx (no tocado en esta ronda).

## Riesgos residuales
- PGlite es monoconexión (limitación de harness, no de código) — la concurrencia real se valida en PostgreSQL embebido.
- Migración 099 debe preceder al reconciliador atómico en producción.
- Limpieza de disco en su techo de permisos (9.2GB Windows Update requieren admin).

## Prohibiciones cumplidas
Sin VPS, NAS, producción, staging, DB operativa, órdenes reales, main, merge, deploy, cambios de PR, UX/APK. Sin tests eliminados ni debilitados.
