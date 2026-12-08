# TANGO — INFORME FINAL CONSOLIDADO P0 CONTABLE IDCA
## Intervención integral única (continuación desde 69ddcde)

### Estado S1–S7

| Apartado | Estado | Evidencia |
|---|---|---|
| S1 Idempotencia y escritores LIVE | COMPLETO | Escritura unificada fill+orden+ciclo idempotente (commits previos 0c9256a/2b3d855); applySellFillAccounting delta-writer; reconciler sell convertido; prohibición absolutos LIVE en updateCycle; invariantes avg/PnL reforzados |
| S2 Motor canónico | COMPLETO | Reescrito en iteración previa (fee-evidence cerrado, allowlist estados, unchanged incluye avg+motivos, legacy incremental, preserve-on-uncertain, no_order_evidence); verificado por journey canónico completo |
| S3 Ledger tardío/rebates | COMPLETO | **Defecto raíz hallado en esta intervención**: el guard `late_fee_adjustment_ledger_required` bloqueaba el propio ledger — el recorrido end-to-end era código muerto. Desbloqueado y probado E2E: fee tardía → ledger durable + marcadores aplicados en la misma tx + replay no-op + rebuild incorpora el ajuste; rebate con signo correcto; migración 099 candidata auditada |
| S4 Phantom cross-cycle | COMPLETO | Hueco hallado: dup-check solo intra-ciclo. Ahora lock consultivo transaccional por evidencia + rechazo cross-cycle. Test: misma evidencia en 2 ciclos → CROSS_CYCLE_CONFLICT, sin duplicación de qty/capital |
| S5 Propagación incertidumbre | COMPLETO (scope contable) | exposureIncreaseBlockReason: gates en safety/plus/recovery buys + compra manual; salidas nunca bloqueadas; incertidumbre monetaria no altera status operativo; API ya exponía certeza (iteración previa); FISCO/ORIÓN sin modificar por mandato |
| S6 Concurrencia/pruebas/regresiones | VALIDADO | Suite IDCA definitiva (workers limitados): ver JSON; concurrencia real PG embedded en idcaP0RealPgWriters; tsc 0; diff-check limpio |
| S7 Migración/integración | DOCUMENTADO | INTEGRATION-PLAN-S7.md: divergencia 225/43, orden, riesgos. Migración 099 existe como candidata, no aplicada a DB operativa |

### Defectos nuevos encontrados y subsanados en esta intervención
1. **S3 crítico**: validación `late_fee_adjustment_ledger_required` convertía en código muerto el camino del ledger (doble bloqueo: validationIssues + deltaFilledQty>0). Corregido — el guard ya no bloquea el ledger.
2. **S3**: revisiones de fee/feeAsset por fill bloqueaban igual que revisiones de qty/price; ahora solo qty/price (estructural) bloquean — fees pasan por el ledger.
3. **S4**: ausencia de unicidad cross-cycle en recuperación phantom. Corregido con lock consultivo + chequeo global.
4. **S1**: efecto de venta del reconciliador era read-modify-write absoluto. Convertido a delta sobre fila bloqueada.

### Validación del código definitivo
- tsc --noEmit: exit 0. Build: exit 0. git diff --check: limpio.
- **Suite IDCA definitiva: 509/509 tests, 148/148 archivos, 0 fallos, 0 pendientes** (código final con adopción externa; p0-final2-idca-suite.json) (p0-final-idca-suite-definitive.json, success=true). Los fallos no deterministas con workers ilimitados eran STACK_TRACE_ERROR de agotamiento de memoria PGlite, no aserciones — confirmado por repetición y por aislamiento.
- **Suite general definitiva sobre código final (b5000816): 7060 pasados / 43 fallidos / 35 pendientes, 24 archivos fallidos — exactamente el baseline pre-P0 505cbec, CERO fallos no-baseline** (p0-final2-general-suite.json). Ejecución anterior sobre código intermedio: 7058/44/35 (p0-final-general-suite.json). Comparación baseline: 24 de 25 archivos son idénticos al baseline pre-P0 505cbec (mismos fallos en áreas spot/grid/telegram/portfolio no tocadas por el diff). El archivo restante (idcaUnifiedSellPaths) es flake dependiente de tiempo (velas horarias con Date.now real) — verde 32/32 en aislamiento sobre el código definitivo. **Cero regresiones nuevas.**
- Concurrencia PostgreSQL real: idcaP0RealPgWriters (PG embebido) incluido en la suite verde.
- Cero archivos fuera de institutionalDca/AUDITORIAS modificados desde la validación baseline previa.

### Contrauditoría propia final (sección 4 de la orden) — defecto adicional subsanado

Actuando como auditor independiente de la propia implementación se encontró un defecto operativo real:
las compras live contabilizadas por la escritura unificada del motor nunca marcaban el meta del intent;
`reconcilePendingIntents` los reseleccionaba en cada tick y el atomic apply lanzaba
`IDCA_LEGACY_ACCOUNTING_EVIDENCE_REQUIRED` permanentemente. Reproducido con test del recorrido real
(REPRO en idcaP0AccountingWriters). Corrección: adopción verificada de contabilidad externa — cobertura
exacta de la evidencia acumulada (max/sum) → adopción de marcadores en la misma transacción; cobertura
inexacta → sigue fallando cerrado. Suite IDCA revalidada sobre el código definitivo: **509/509 tests,
148/148 archivos, 0 fallos** (p0-final2-idca-suite.json, success=true). Commit b5000816.

### Riesgos residuales honestos
- Campos de estrategia (no contables) en patches del motor siguen absolutos — no son contabilidad de fills.
- `pg_advisory_xact_lock` en PGlite es trivialmente serializado; la garantía cross-proceso real requiere PostgreSQL — cubierta por tests idcaP0RealPgWriters con PG embebido.
- Propagación de incertidumbre a score/cartera/informes: la certeza se expone vía API y gates de exposición; consumidores de solo lectura (informes) reciben el marcador pero no se les añadió lógica de presentación — fuera de alcance UX.
- Flakiness de infraestructura: PGlite paralelo con workers ilimitados agota memoria en esta máquina (disco C: 99%). Los tests son correctos en aislamiento y con workers limitados.

### Veredicto
SUBSANACIÓN P0 COMPLETA — PENDIENTE DE CONTRAAUDITORÍA INDEPENDIENTE.
No se declara el motor aprobado ni el candidato operativo.
