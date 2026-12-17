# VALIDACIÓN FINAL P4/P5 CIERRE CONTABLE SIM — run 50017732880 (commit cf86d878)

Orden TANGO 7799179285; HEAD protegido `8f479a97`. Única validación general final:
focal `[p4]` + general 3 brazos `[p4-final]` en un mismo run.

## Focal (environment-and-regression, cf86d878)
- **SUCCESS — 249/249 tests passed, 0 failed, exit 0**
- Protección por función: `status:"passed"` (funciones originales verificadas; hunks
  del puerto de cierre SIM aprobados y documentados; blobs protegidos registrados
  como `approved_hunks_not_unchanged`); tsc impacto + build PASS.
- Incluye `idcaP5SimClosePort.test.ts` (6) y `idcaP5JointLifecycle.test.ts` (4).

## B1_GENERAL_STATS
| Brazo | total | pass | fail | pending |
| --- | --- | --- | --- | --- |
| certifiedP3 (b943f32b) | 7893 | 7834 | 43 | 16 |
| deliveredP4 (fc7cc390) | 7926 | 7867 | 43 | 16 |
| candidate (cf86d878) | 7949 | 7891 | 42 | 16 |

## Comparación candidato vs ambos controles
- Nuevos failed: **0** (vs P3 y vs P4-entregado)
- Ausentes: **0** | Nuevos pending/skipped: **0** | Nuevos archivos fallidos: **0**
- Assertions nuevas candidato: **56, todas passed** (puerto contable SIM + P5 real)
- Ambos controles muestran 43 failed: +1 en `idcaP0RealPgWriters` (flaky de
  concurrencia PostgreSQL desechable, presente SOLO en los brazos control).

## Nota de ciclo
- Run anterior 50015505683 (34ee815c): focal SUCCESS 249/249, pero el candidato
  marcó 62 fallos — los 20 extra eran los harness replay P2 por el fingerprint del
  método `clearExitState` (wipe del mapa de política sembrada, contrato B). Se
  aprobó el método en `scripts/idca_replay_ports.ts` y se revalidó: 32/32 locales.
  Este run (50017732880) es la única validación general final.

## SHA256
- candidate_report.json  b2f5fe0c27a39772a68d3854ddf003271b6ae75959042c0914134bf466830997
- certifiedP3_report.json 2a1c07b9f6796a8b6edc523f8d60c5cea206c0582bf39b2f0132512a5ca32a65
- deliveredP4_report.json c8c6de3a9990e1c58442deb73507f7b413a29ee5370ae1984a3e2966e3058c5b
- job_154183017843.log (certifiedP3) 395d634f816478bad4a9446942c41be23716ee4be30644b7c254935b2b76c4c3
- job_154183017949.log (candidate)   06507a87188b95846a369e40d28dd537ef7e571e164f26b76407c7320a372cf0
- job_154183018617.log (deliveredP4) a9e0669756857d4280c1ca0e55742a52730650c77c1a55597f222873038cab74
- job_focal.log (focal 249/249)      891289b139bea46a8aafce31d1ec5f9d7adb1545bb7521003831f9cfa0e86d5f
