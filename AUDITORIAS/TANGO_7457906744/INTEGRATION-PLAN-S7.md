# S7 — Plan de integración candidata P0 contable (sin ejecutar)

## Divergencia verificada (f9f43a9)
- Candidata vs origin/main: **225 commits adelante / 43 detrás**.
- Los 43 de main son exclusivamente documentación de auditorías (verificado en iteraciones previas: cero conflicto de código).
- Diff IDCA: 64 archivos, +13.616/−754 — todo confinado a `server/services/institutionalDca/**` salvo `EntradasTab.tsx` y migraciones candidatas.

## Divergencia actualizada (8348fe25)
- Candidata vs origin/main: **237 commits adelante / 43 detrás** (los 43 siguen siendo documentación de auditorías).
- Nuevo desde f9f43a9: apartados 3/4/6 de la orden integral — coste proporcional de ventas sobre fila bloqueada,
  adopción verificada de compras, procedencia durable de escritores, resolución exacta de fills mixtos,
  unicidad durable por fill individual, coherencia de cierre por extinción física.

## Migraciones candidatas (NO aplicadas a ninguna DB operativa)
- `db/candidate-migrations/099_idca_accounting_adjustments.sql` — ledger durable de fees tardías/rebates. Idempotente (`evidence_id` UNIQUE), con índices por ciclo/orden. Auditada: signos por tipo enforced a nivel CHECK de aplicación, nunca inventa conversión (pending_conversion), requiere evidencia.
- `db/candidate-migrations/100_idca_writer_provenance.sql` — procedencia durable de escritores (`accounting_writer`) y vinculación de fills (`fill_ids_json`) en órdenes IDCA. Validada en PGlite y PostgreSQL embebido desechables (idcaAtomicApplyPglite 36/36, idcaRealPgConcurrency verde). Idempotente (`IF NOT EXISTS`).
- Requisito previo de integración: aplicar 099 y 100 ANTES de activar el reconciliador atómico en producción; sin ellas el sistema falla cerrado (seguro) pero no opera. La resolución de fills mixtos y la unicidad por fill dependen de 100.

## Orden de integración propuesto
1. Merge de main en candidata (o rebase interactivo en rama de integración desechable) — los 43 commits docs no deberían conflictuar.
2. Aplicar migración 099 en staging desechable y ejecutar suite completa contra PostgreSQL real.
3. PR #23 (UX IDCA): único conflicto real conocido `EntradasTab.tsx` — resoluble, dominios distintos (UX vs contabilidad). Integrar DESPUÉS del P0 contable.
4. PRs #27/#28: mapeo no verificable sin gh autenticado — verificar solapamiento en `institutionalDca/**` antes de integrar; regla: cualquier escritor nuevo de cycles/orders debe pasar por el contrato cerrado de escritores.
5. Contrauditoría independiente posterior al merge, antes de cualquier despliegue.

## Riesgos de integración
- Escritores de estrategia (campos no contables) siguen siendo absolutos en patches — documentado, no contable.
- Cualquier PR que añada writes directos a `institutional_dca_cycles/orders` será RECHAZADO por el contrato cerrado en runtime live — los tests de integración deben ejecutarse tras cada merge.
- `pg_advisory_xact_lock` requiere PostgreSQL real para garantías cross-proceso; PGlite es single-connection (suficiente para tests, no para producción multi-proceso sin verificar).
