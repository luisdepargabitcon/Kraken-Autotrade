# FASE3 — Acta breve (orden 8013600848) — preparación de acceso estable y transición

Rama `integration/bot-integral-20261218`. Sin VPS, sin ventana nueva, sin REAL/producción/main. NO-GO operativo mantenido.

## Runtime y CI
| Elemento | Valor |
|---|---|
| SHA de código/launcher | `2f7d5561` (sobre `c569ce72` y `fd1ff9c1`) |
| Runtime certificado de referencia | `645442a2` / CI 51370588981 y 51374413481, 51376553289 (dictamen 8013600848) |
| Delta de runtime en esta orden | **focal y justificado**: `server/services/environment.ts` — `NEXA_ENV_LABEL` opcional, honrada solo bajo `qa_readonly` y con lista blanca (`LOCAL/QA`, `VPS/STG`); sin la variable no cambia nada. `EnvironmentBadge.tsx` (tipo/color). Motivo: la vista local mostraba `NAS/PROD`, engañoso |
| Corrección de script de operación | `staging_barrier_apply.sh`: el salto de **la misma interfaz** a otra cadena NEXA ya no es ignorable (solo lo son saltos de OTRA interfaz); defecto hallado por la prueba focal |
| CI barreras pares | run **51511931206** (`c569ce72`) SUCCESS: 12× `PEER_TEST_PASS` (v4+v6; no ignorables: misma iface, genérico sin `-i`, destino no-NEXA; aislamiento por hash de la cadena par) |
| CI gate completo sobre `2f7d5561` | run **51512769365** (workflow_dispatch) SUCCESS 18/18 (incl. paso de barreras pares) |

## Entregables
1. **Vista local reproducible**: `scripts/qa_local_view.cmd|cjs` (`start|stop|status|renew`). Mismo `dist/index.cjs`, PG16 embebido desechable, copia **sintética**, rol RO, `qa_readonly`, bind 127.0.0.1, netblock (0 egress), puerto 3020 o siguiente libre sin tocar ocupantes, sesión `read` renovada automáticamente, SHA en `/api/health.build`. Evidencia `fase3_local_view_evidence.json` + capturas sanitizadas.
2. **Runbook definitivo** `FASE3_RUNBOOK_STAGING_ESTABLE.md` (consolida D1–D8; digest/hashes; inventario sin colisiones; aislamiento fail-closed; DB sintética; auth/expiración; acceso A/B; backup/rollback; aborto).
3. **Transición** `FASE3_TRANSICION_LECTURA_SIMULACION.md`: (a) QA estable, (b) adaptador público separado con allowlist, (c) simulación sobre DB y venue simulados; flags/roles/controles, contratos, flujo, aceptación y reversión. Nada activado.
4. **Solicitud al propietario** `FASE3_SOLICITUD_PROPIETARIO.md` (7 días propuestos, no indefinido; qué sí/qué no; casillas de decisión).

## Precondiciones: acreditadas vs pendientes
**Acreditadas**: runtime en CI; guard 14/14; cutoff + revocación; diff canónico sin escrituras del candidato; barreras pares focales en CI; vista local verificada en entorno Cascade.
**Pendientes**: autorización del propietario; expiración natural en VPS; fencing del watchdog sobre candidato vivo en VPS; script de arranque del supervisor tras reboot (`staging_supervisor_boot.sh`, a implementar tras autorización); validación visual del usuario (separada, no bloqueante).

## Inventario de pendientes diferidos (no bloquean; no son órdenes de reparación)
| # | Pendiente | Estado / criterio |
|---|---|---|
| 1 | Incidencia 038 (backfill en cada boot; 7 órdenes, ciclos 24/76) | Evidencia conservada; propuesta `FASE2_INCIDENCIA_038_PROPUESTA.md` sin implementar; requiere autorización expresa; no se repara dato |
| 2 | Reconciliación 18852/878 | No mutadora, sin inferir identidad; fuera de esta orden |
| 3 | P-1 pairing / lectura mínima `devices.json` | Solo con autorización específica; no tocado |
| 4 | ORIÓN: APK existente + API | Sin UI web propia; prueba física pendiente; no se inventa UI |
| 5 | Capturas benignas / sanitización previa | Destino pendiente de decisión del propietario; las capturas de FASE2/FASE3 no contienen tokens (grep) |
| 6 | Doble expiración/fencing en VPS | ver Pendientes |

## Qué se afirma y qué no
La vista local y la matriz son **prueba de navegación** (13 rutas, banner, recargas, mutaciones 403, endpoints no-OK esperados), no certificación de saldos, mercado, todos los controles, Android ni de la revisión del usuario. No se afirma instalación ni validación en el PC de Luis: se verificó en este entorno Windows.
