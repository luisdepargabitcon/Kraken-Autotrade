# Plan de servidor — migración 098 (IDCA cycle trace) + revisión separada 097

Estado: BORRADOR para revisión. Nada ejecutado en VPS ni DB real.
Fecha: 2026-12-02. Origen: contraauditoría comentario 7358442299 (P4b/P4c).

## 1. Qué introduce 098

`migrations/098_idca_cycle_trace.sql` (repo backend, PR #23):

- `CREATE TABLE IF NOT EXISTS idca_cycle_observations` (extremos de posición observados por ciclo).
- `ALTER TABLE institutional_dca_orders ADD COLUMN IF NOT EXISTS entry_source text` (nullable).
- Todo aditivo: tabla nueva + columna nullable. Sin cambios destructivos ni reescritura de datos.

El contrato de lectura ORIÓN (`/api/orion/cycles` con `executions`, `reasons`, `exitContext` — PR #25/`2e49f0f`) depende de esta migración: **098 debe aplicarse antes de desplegar el backend que la usa y antes de que ORIÓN lea esas tablas/columnas**.

## 2. Orden de aplicación (por entorno)

Aplicar en cada entorno donde corra el backend con este código y donde ORIÓN lea el contrato:

1. **Backup verificado** — `pg_dump` de la DB del bot + verificación de integridad del dump (tamaño/checksum) antes de tocar nada.
2. **Prechecks** — ver lista de migraciones aplicadas; confirmar que 098 no está ya aplicada; confirmar que no hay ventana de mantenimiento activa ni reconciliaciones en curso (la migración es aditiva y no bloquea, pero la disciplina es no mezclar con otra operación).
3. **Aplicar 098** — vía el mecanismo de migraciones del proyecto (script de migración / psql con el SQL de `098_idca_cycle_trace.sql`), registrándola en el ledger como el resto.
4. **Postchecks read-only** — `idca_cycle_observations` existe; `institutional_dca_orders.entry_source` existe; una `SELECT` de prueba sobre ambas; health del servicio.
5. **Deploy del código** — backend PR #23; después ORIÓN/gateway según `orion/PLAN_SERVIDOR.md` (etapas A→B→C).

## 3. Rollback

- **Código**: volver a la imagen/commit anterior del backend — el esquema aditivo es compatible con versiones previas (columna nullable ignorada, tabla nueva sin lectores).
- **Esquema**: NO es necesario borrar nada para hacer rollback del código. Si se decidiera revertir el esquema, hacerlo solo con backup restaurable y como paso separado y autorizado (`DROP TABLE idca_cycle_observations`, `ALTER TABLE … DROP COLUMN entry_source`), nunca como parte del rollback rápido.

## 4. Revisión separada — triggers de 097 (NO incluidos en esta autorización)

`migrations/097_*` crea triggers que insertan en `orion_domain_events` (outbox de notificaciones ORIÓN) sobre tablas calientes (`institutional_dca_orders`, ciclos, `fisco_operations`). Puntos que exige la contraauditoría antes de autorizar la etapa C:

- **Atomicidad**: el trigger escribe en la misma transacción del negocio. Si el INSERT al outbox falla (tabla ausente, disco, permisos), **aborta la escritura de la orden/ciclo**. Verificar `EXCEPTION WHEN OTHERS` o aceptación explícita de ese acoplamiento.
- **Amplificación de escritura**: una fila extra por cada INSERT/UPDATE en tablas calientes — medir impacto en reconciliación y cierre de ciclo.
- **Rollback real**: borrar tablas no revierte triggers/funciones — el plan de reversión debe incluir `DROP TRIGGER`/`DROP FUNCTION` y verificar que el outbox quedó consistente.
- **Dependencia de esquema**: el trigger asume que `orion_domain_events` existe en la DB destino; confirmar orden de migraciones.

Acción: revisión dedicada del SQL de 097 antes de pedir autorización de la etapa C; no forma parte del paquete 098.

## 5. Baseline homogéneo y gate de fallos (P4b)

Baseline documentado (BITACORA): suite completa en esta máquina, mismas condiciones → **43 fallos preexistentes** (spot/grid/telegram/marketMetrics/authV2/…), verdes en aislado o ajenos al cambio.

Estado actual tras los cambios de esta entrega (números de la corrida limpia secuencial):

- Backend (PR #23, `nexa-integral`): **7429 pass / 45 fail / 36 skip** de 7510. Los 45 = 43 preexistentes idénticos + 2 timeouts PGlite bajo carga paralela (`idcaAtomicApplyPglite` «confirma cierre aplicado…», `idcaP0TangoIntegration` «incierto->valido…»), ambos **verdes en ejecución aislada** tras el cambio (34/34 y 12/12).
- ORIÓN (PR #25, `orion-dev`): **7473 pass / 49 fail / 36 skip**. Además del set preexistente compartido, 2 fallos de `idcaExecutionScopeFlow` (mock sin `sellSettlement`, archivo no tocado por esta entrega — preexistente en la rama) + timeouts PGlite equivalentes.

**Gate propuesto para la matriz**: un fallo cuenta como regresión solo si es nuevo respecto al baseline y no es timeout PGlite reproducible en aislado. Con ese criterio: **0 regresiones**; los fallos restantes están enumerados y clasificados (preexistentes o ambientales).
