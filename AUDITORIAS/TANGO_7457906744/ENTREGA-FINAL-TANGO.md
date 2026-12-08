# TANGO — ENTREGA FINAL CONSOLIDADA IDCA P0
Fecha: 2026-12-08. Rama: `candidate/idca-accounting-p0-20261207`.

## 1. LIMPIEZA DEL PORTÁTIL (apartado 2)
- Espacio libre ANTES: ~0,5 GB. DESPUÉS: ~5,3-5,8 GB. Recuperado: ~4,8-5,3 GB.
- Eliminado: temporales Windows de usuario, cachés regenerables npm/Gradle/pip, residuos PGlite/PostgreSQL embebido de pruebas, cachés de tooling (node-gyp, vite, etc.).
- Intacto: documentos, fotos, repos, evidencias, Qsync/NAS, credenciales/SSH, programas, servicios PostgreSQL, papelera y Descargas.
- LIMITACIÓN REAL: `C:\Windows\SoftwareDistribution\Download` (9,2 GB) — acceso denegado sin privilegios de administrador; cleanmgr/DISM también requieren elevación. El objetivo 30-50 GB no es alcanzable sin elevación ni eliminación de programas/archivos personales (prohibido). No existe disco alternativo con espacio. Los grandes consumidores restantes (~`AppData\Local\Android` 9,9 GB, `.android` 5,2 GB, `.codeium` 2,7 GB, `Windows\Installer` 2,4 GB) son programas instalados/datos de aplicaciones fuera de la autorización.

## 2. ESTADO S1-S7 Y CORRECCIONES (commit por apartado)

### Apartado 3 — Corrección contable de ventas: COMPLETO (`ffa08319`)
- El coste proporcional se calcula sobre la fila de posición VIGENTE BLOQUEADA dentro de la transacción.
- Regresión exigida verde: inventario 2 uds / capital 210 USD / venta 0,5 → coste 52,50 USD, capital restante 157,50 USD (nunca 160).
- `totalCostBasisUsd` conserva su contrato: coste histórico acumulado de adquisición, no se pone a cero al cerrar.
- Orden + fill + ciclo atómicos en una transacción (antes la orden se creaba fuera).
- Defecto adicional subsanado (`8348fe25`): la vía legacy cerraba por flag `meta.closePosition` mientras el escritor atómico cierra por extinción física (remaining ≤ 1e-8) — unificado a extinción verificable; una orden de cierre ya no puede eliminar cantidades no vendidas.

### Apartado 4 — Idempotencia y adopción de compras: COMPLETO (`30452d0b`, `033a7c2d`)
- La coincidencia de cantidad ya nunca prueba contabilidad: la adopción exige coherencia de lado, estado de ejecución, precio medio ponderado reconstruido, cantidad bruta Y neta, comisiones.
- Reproducido y fallando cerrado (sin adoptar): misma cantidad con precio diferente / coste diferente / comisiones diferentes / lado incorrecto → `IDCA_ADOPTION_EVIDENCE_MISMATCH`.
- Fills parciales mixtos motor+reconciliador RESUELTOS en alcance (no trasladados): migración candidata 100 (`fill_ids_json`, `accounting_writer`), procedencia durable estampada por el propio repositorio, residual exacto por sustracción (venue acumulado − aplicado por meta − cubierto por fila externa verificada; nunca estimación). Sin reconciliación manual.
- Filas externas sin procedencia durable o con cobertura contradictoria → fallo cerrado. Replay tras reinicio no-op.

### Apartado 5 — Ledger tardío, comisiones y rebates: COMPLETO (`f65d0e0d`)
- Recorrido REAL verificado end-to-end: venue simulado → reconcileIntent → Drizzle → aplicación atómica → ledger → agregados.
- Fee tardía corroborada sobre fill ya aplicado: una única fila durable de ajuste, marcadores avanzan solo cuando el ajuste está aplicado, replay no-op, y los agregados cambian correctamente (PnL realizado −0,30), no solo existe la fila.
- Separación evidencia observada/registrada/pendiente/aplicada verificada; uncertain nunca avanza marcadores ni contabiliza.

### Apartado 6 — Recuperación phantom y unicidad de fills: COMPLETO (`0aa711dc`, `8348fe25`)
- Unicidad durable por fill individual entre ciclos/órdenes/escritores: `fill_ids_json` con `jsonb_exists` + locks consultivos en transacción en orden ordenado (serialización real sin deadlock).
- Reproducido: mismo fill con distinto order id en otro ciclo → `IDCA_FILL_ID_SCOPE_CONFLICT`; phantom recovery estampa procedencia y fills; coordinado con escritores normales; sin recuperación sin evidencia.
- PostgreSQL real desechable: concurrencia multi-conexión verde (45/45 junto con idcaAtomicApplyPglite).

### Apartado 7 — Propagación de incertidumbre: VERIFICADO
- Gates de exposición bloquean incrementos con incertidumbre contable; salidas reductoras preservadas solo con cantidad verificable; fills uncertain no se marcan aplicados ni contabilizan (idcaP0TangoIntegration, idcaCounterauditFixes 25 tests). Beneficios provisionales no se presentan como definitivos. Sin rediseño visual (prohibido y no tocado).

## 3. VALIDACIÓN INTEGRAL (apartado 8) — sobre el código definitivo final
- **Suite IDCA dedicada: 520/520 tests, 42/42 archivos, 0 fallos** (maxWorkers=2; incluye PGlite y PG embebido). Tras añadir el test E2E de fee tardía, el conjunto IDCA es 521 tests — todos verdes en la suite general final (ningún archivo institutionalDca entre los fallidos).
- **Suite general completa (server+client, log completo capturado): 7.519 superados / 43 fallidos / 36 omitidos, 461 archivos (24 fallidos).**
- **Comparación baseline EXACTA**: los 24 archivos fallidos son byte-idénticos a la lista baseline documentada en `p0-final2-general-suite.json` (diff vacío verificado); 43 fallos en ambas; áreas spot/grid/telegram/portfolio no tocadas por el diff de esta intervención. CERO fallos no-baseline, cero regresiones.
- **Justificación de cobertura 7.060→7.519**: las ejecuciones "generales" anteriores eran SOLO server (0 archivos client verificado en el JSON baseline); la ejecución final incluye el proyecto client (+36-37 archivos UI preexistentes no recogidos antes) más los +12 tests IDCA nuevos. La diferencia es de alcance de descubrimiento, no de debilitamiento; las condiciones dentro de cada proyecto son equivalentes.
- Tests nuevos IDCA (+12 vs baseline 509): adopción verificada (4), fills mixtos (3), unicidad por fill (2), regresión ventas obligatoria + cierre (2), fee tardía E2E (1). CERO tests eliminados, omitidos ni debilitados; los fixtures mock se actualizaron al contrato vigente con aserciones REFORZADAS (verifican no-llamada al escritor en rechazos, qtyDelta, atomicidad).
- TypeScript: exit 0. Build: exit 0. `git diff --check`: limpio.
- Migración candidata 100 validada aplicándola en harnesses PGlite desechables (36/36). Nunca aplicada a bases operativas.
- Reinicio/replay/recuperación verdes en TangoIntegration y writers.

## 4. DEFECTOS ADICIONALES ENCONTRADOS Y SUBSANADOS
1. Regresión de la sesión previa: mocks de puerto obsoletos en TangoIntegration/SubmissionMatrix/LiveOrderReconciler tras el cambio de contrato delta-writer — corregidos con aritmética fiel al repositorio real.
2. Incoherencia de cierre legacy vs atómico (flag vs extinción física) — unificado a extinción verificable.
3. Harnesses DDL propios sin columnas de migración 100 — ahora aplican la migración real (lo que además la valida en desechables).
4. Colisiones de ids de fill hardcodeados en fixtures al activarse el guard global — ids namespaced por test.

## 5. SHAs Y EVIDENCIA
- SHA funcional completo: `f65d0e0d` (correcciones apartados 3-6 + tests + recorrido E2E apartado 5).
- SHA documental final: commit de este informe.
- Secuencia de la intervención: ffa08319 → 30452d0b → 033a7c2d → 0aa711dc → 8348fe25 → f65d0e0d → docs.
- Diff total rama vs main: 458 archivos, +110.954/−4.977 (acumulado completo de la rama candidata; esta intervención tocó únicamente institutionalDca + AUDITORIAS).

## 6. RIESGOS RESIDUALES
- 9,2 GB de Windows Update no recuperables sin admin (limpieza en su techo de permisos).
- Locks consultivos verificados en PG real desechable multi-conexión; PGlite es mono-conexión (limitación del harness, no del código).
- Migración 099 debe aplicarse en producción ANTES de desplegar el reconciliador atómico (ver INTEGRATION-PLAN-S7.md); migración 100 es candidata pendiente de aplicación controlada en integración.
- PR #23 tiene conflicto conocido en EntradasTab.tsx; sin acceso gh autenticado para verificar estado actual de PRs #23/#27/#28.

## 7. PLAN DE INTEGRACIÓN
Documentado en `INTEGRATION-PLAN-S7.md`: rama candidata muy por delante de main, 43 commits detrás (docs-only). Integración requiere: aplicar migraciones en orden, resolver conflicto de PR #23, contraauditoría independiente en GitHub antes de cualquier merge. Sin merge, sin deploy, sin push a main en esta intervención.

## VEREDICTO
**A. SUBSANACIÓN P0 COMPLETA — PENDIENTE DE CONTRAAUDITORÍA INDEPENDIENTE.**

No se declara aprobado el motor ni se inicia fase posterior. La aprobación definitiva corresponde al usuario tras la contraauditoría independiente en GitHub.
