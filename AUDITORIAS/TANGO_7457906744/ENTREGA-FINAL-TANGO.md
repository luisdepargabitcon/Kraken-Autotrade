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


---

## Entrega contractual vigente — evidencia49444311110

Fuente: https://github.com/luisdepargabitcon/Kraken-Autotrade/issues/29#issuecomment-7721207550

# B1-CIERRE CONTRACTUAL SUBSANADO — PENDIENTE DE CERTIFICACIÓN TANGO.

**Implementado, validado y publicado exclusivamente en `integration/idca-p0-r6-20261210`. No desplegado ni certificado para producción.**

- Runtime final: `df67043c9696ea5cff12d36a316ac81b862889d9`.
- Evidencia final íntegra: `0c0e547e15b91743360b3f6a061ab49ab1986b5d`.
- Punto de partida aceptado: HEAD61205b38 / runtime7da2eca2 y94pruebas, preservados con todos los checkpoints.

## 1. Ciclo contractual probado con productor y consumidores reales

**BUY → SELL parcial → comisión tardía → reinicio → replay → SELL restante → comisión después de borrar el lote.** Solo el venue está simulado; almacenamiento PostgreSQL18, FillWatcher, FIFO y consumidores de TradingEngine son reales.

| Magnitud | Resultado verificado |
|---|---:|
| Primera SELL, PnL |7.12 → 6.72 → 6.32|
| Segunda SELL, PnL |16.02 → 15.42|
| PnL final |**21.74**|
| Inventario después de SELL0.4 |0.6|
| Exposición después de SELL0.4 |60|
| Inventario / exposición finales |lote eliminado / 0|
| BUY canónico final, cantidad/coste/fee |1 /100 /3|
| FIFO durable |2matches, cantidad total1|

Fee2 yfee3 entran por `getFills` del watcher, con `getOrder FILLED` presente y timestamp físico histórico conservado. No se rejuveneció el fill para superar el filtro temporal. Replay no añade cantidad, coste, fee, matches ni inventario.

C5 también simula pérdida del ACK tras el efecto, recupera reserva100 con el lote ya borrado y ejecuta **load/recovery reales dos veces**: reserva0, exposición0, ningún lote reaparece, ACK estable y PnL21.74. Esto detectó y corrigió la confusión entre la PK de posición guardada en intent.lotId y el LOTID de negocio; no se relajaron guardas ni aserciones.

## 2. Cierre conjunto de A–D

- **A:** deltas monetarios contra ledger persistido, serialización antes de calcular, replays durables, cursor acumulativo sin sumar otra representación, adopción histórica solo con evidencia inequívoca; ambigüedad conserva reserva y bloquea consumo.
- **B:** escritura atómica ledger/posición/trade/vínculos/intent, identidad bilateral y payload/procedencia comprobados, rechazo o rollback de contradicciones; forma de datos compatible con consumidores reales.
- **C:** finalización SELL durable y reanudable, incluso sin posición; FIFO/PnL con aislamiento de owner/venue/modo/par/LOT; comisión desconocida distinta de cero real. C7 observa **unknown→cero exacto desde SDK** sobre cursor cumulative y prueba concurrencia posterior sin duplicación. Metadatos durables de BUY y matches permiten repartir fee tardía después de borrar el lote.
- **D:** OPEN/estado ambiguo no libera capital; terminalidad/residual y presupuesto comprometido se verifican; recuperación cubre intents y finalizaciones pendientes. `onBuyConsumed` es un consumidor separado, basado en prueba durable de inventario totalmente vendido: no fabrica una posición ni simula otra apertura. ACK solo después del consumidor idempotente y con orden de locks FIFO→orden.

## 3. Validación final y siete fallos señalados por TANGO

[Run final49444311110](https://github.com/luisdepargabitcon/Kraken-Autotrade/actions/runs/49444311110), runtime idéntico en focal y general:

- **28/28 contractuales +68/68 B1 anteriores +5/5 diagnósticos activos +24/24 adyacentes =125/125, exit0.**
- **TypeScript exit0 y build exit0.**
- **Cero errores no gestionados.** No hay filtros para ocultarlos.
- **99/99 aserciones de archivos idcaP0* en la suite completa**, no solo aisladas.

| Regresiones de la contraauditoría | Resultado dentro del general final |
|---|---:|
| idcaCanonicalAccountingJourney |1/1 PASS|
| idcaP0AccountingWriters, incluida multi-entrada |32/32 PASS|
| idcaP0S5Http |1/1 PASS|
| Cuatro fallos diagnosticInvariantViolations |5/5 escenarios activos equivalentes PASS, fuente anterior conservada|

El error PG57P01 se corrigió en el **afterAll del harness sintético**, esperando consultas/watchers/pools y quiescencia PostgreSQL antes de apagar. Ese mismo afterAll se aplicó a los tres roles; se verificó por hash que imports y aserciones propias de cada SHA permanecieran intactos. Ningún escritor P0 fue cambiado.

## 4. Comparación completa, sin repetir baselines válidos

Referencias del [run49443765763](https://github.com/luisdepargabitcon/Kraken-Autotrade/actions/runs/49443765763): mismo OSubuntu24.04, Node22.16, PostgreSQL18, historia Git completa y un worker. El candidato intermedio de ese run se conserva como evidencia roja, **no como entrega**. Se reutilizan solo sus dos referencias válidas.

| Rol |Total|Pass|Fail|Pending|
|---|---:|---:|---:|---:|
|8f591713 |7756|7676|45|35|
|3d791b60 |7670|7590|45|35|
|Final df67043c |7805|7725|45|35|

Multiconjunto `(ruta relativa, fullName, estado)`, manteniendo multiplicidad; ausentes por ruta+fullName y suites vacías comparadas aparte:

**Frente a ambas referencias: 0nuevos failed, 0nuevos pendientes/skips, 0ausentes y 0nuevas suites fallidas.** Cero Unhandled en los tres roles; TypeScript/build correctos en ambos baselines y candidato.

**La suite general NO está toda verde:** conserva **45 aserciones fallidas,35 pendientes y9suites fallidas sin aserciones**, compartidas con ambas referencias. Por eso el job general y el workflow global terminan FAIL; el job focal sí termina SUCCESS. El listado completo está en comparison.json. No se atribuyen a P0 errores ambientales ni se usa aislamiento para justificar regresiones.

## 5. Evidencias y protección

Bajo `AUDITORIAS/TANGO_7457906744/B1_REMOTE_RUNS/`:

- `49437724356/`: RED del productor SDK.
- `49441145236/`: primer SDK GREEN125/125.
- `49443765763/`: referencias equivalentes y candidato intermedio, con manifest.
- `49444311110/`: focal final y general final, logs completos, JSON gzip sin pérdidas, SHA256 originales, final-manifest.json y comparison.json.
- `p0-protection-final-manifest.json`: **64 blobs productivos/P0/migraciones idénticos al protegido61205b38**, incluidas099–102; SHA256 fuera del afterAll del test P0: `10b174584b545baa757fd0670a67349244a4a2ddb5b47acceef2b6ffbc6990d4`.

Los JSON se validaron contra los checksums emitidos por el propio runner. No se sobrescribieron con descargas locales incompletas. Ledger103 y checkpoints históricos preservados; no fue necesaria otra migración para este último cierre.

## 6. Límites y estado operativo

- Revisiones de comisión se procesan ante observación auténtica/replay de la orden; no se añadió escáner masivo permanente de órdenes cerradas.
- Permanecen los fallos históricos generales declarados. No se afirma certificación global del repositorio ni de producción.
- Sin VPS, producción, staging, NAS operativo, ORIÓN, merge, despliegue, órdenes reales, datos/DB reales ni gastos nuevos autorizables. Sin ampliación de estrategia ni escritores P0/migraciones099–102.
- **NEXT_ACTION: certificación independiente TANGO.** Ninguna promoción, activación REAL, merge o despliegue está autorizada por esta entrega.

**VEREDICTO: B1-CIERRE CONTRACTUAL SUBSANADO — PENDIENTE DE CERTIFICACIÓN TANGO.**
