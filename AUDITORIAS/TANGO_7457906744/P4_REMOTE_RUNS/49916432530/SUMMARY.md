# GENERAL FINAL TRES BRAZOS — run 49916432530 (commit 09563d12)

## B1_GENERAL_STATS
| Brazo | total | pass | fail | pending |
| --- | --- | --- | --- | --- |
| certifiedP3 (b943f32b) | 7893 | 7835 | 42 | 16 |
| deliveredP4 (fc7cc390) | 7926 | 7867 | 43 | 16 |
| candidate (09563d12) | 7942 | 7884 | 42 | 16 |

## Comparación candidato vs ambos controles
- Nuevos failed: **0** (vs P3 y vs P4-entregado)
- Ausentes: **0** | Nuevos pending/skipped: **0** | Nuevos archivos fallidos: **0**
- Assertions nuevas candidato: **49, todas passed**
- deliveredP4 muestra 43 failed: +1 en `idcaP0RealPgWriters` (concurrencia real, PostgreSQL desechable multiconexión) — flaky en el brazo control, ausente del candidato.

## SHA256
- candidate_report.json  5f6b66c23b0361ecd5e8cf48f26243bf43fee1b3b435912966e400a36b40f5bd
- certifiedP3_report.json fb3d4c498500865be470b0078b6faa1d50e4101af02e151df7674fda5205c60b
- deliveredP4_report.json d0d660f1912a04f6011e44b11bb95667b4213cffd4384b85bcfa62ed14a9eb45
- job_153843265682.log (certifiedP3) 664fa7d2a43ff494361954f69182615362ac33f403409156cc7d1842eddcf8fe
- job_153843265697.log (candidate)   76f950b4557d8147636c27d3bf836f1c05d48474c33a27e181dc4664a7a67735
- job_153843266084.log (deliveredP4) de18d37118fe36096a059d33b7d615571f3fdaa3e5e8750c2acca1de1beaa064
