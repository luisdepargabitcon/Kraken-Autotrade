# P4_REMOTE_RUN — 50204601983 — TANGO residual 3 (economía SIM coherente)

- Run: https://github.com/luisdepargabitcon/Kraken-Autotrade/actions/runs/50204601983
- HEAD: `aeccfbea0319831c6e284c7565f7a29baf92328f` (residual-3 fix `d14027ee` + re-scoped contract-B test)
- Sustituye al run 50203503584 (`d14027ee`), cuyo focal falló en el test de contrato B
  "legacy does NOT reconcile avg/qty/high mid-session" — invariante certificada P4 que
  codificaba la congelación económica SIM ahora invalidada por la orden TANGO.

## Focal (environment-and-regression)

- Resultado: **SUCCESS**
- Tests: **269/269** (numTotalTests 269, numPassedTests 269, 0 failed/pending)
- Protección: `P3_PROTECTION_RESULT.status = passed` (todos los hunks `approved_hunks_not_unchanged`; schema/migraciones sin cambios)
- tsc estricto + build: PASS

## General (3 brazos)

| Brazo | total | passed | failed | pending |
|---|---|---|---|---|
| certifiedP3 | 7893 | 7835 | 42 | 16 |
| **candidate** | **7969** | **7910** | **43** | **16** |
| deliveredP4P5 | 7949 | 7891 | 42 | 16 |

### Comparación multiconjunto (ruta+fullName+status) candidato vs controles

- **Failed nuevos: 1** — `R8 LIFE tests — LIFE_R8_03: anti-overlap with deferred` (subsistema
  spot-AI LIFE, ajeno a IDCA). **Clasificado intermitente sin causa demostrada**: pasa local
  (3/3 en `spotAiLifecycleR8.test.ts`), no apareció como failed en ningún run previo
  (50094154548, 50152778908, 50189671010), y el delta del candidato es exclusivamente
  `IdcaExitManager.evaluateExitSignals` (reconciliación económica SIM) + tests.
- **Pending nuevos: 0** vs ambos controles.
- **Absent (failed/pending en control, no en candidato): 0** vs ambos controles.
- Diferencias (aritmética rectificada por TANGO comment-7834579743): **passed +75** vs
  certifiedP3 (7910-7835), **+19** vs deliveredP4P5 (7910-7891), **+2** vs candidato
  anterior `2b862f02` (7910-7908). **Total +76/+20/+3** respectivamente
  (7969-7893 / 7969-7949 / 7969-7966).

## Evidencia

SHA256 (verificados contra `B1_REPORT_BEGIN:*:<sha>` del propio log para los reportes):

```
4fab2712733d3f4f282657d5ffbb2268b8414aa3c28802f8dc41d5f089dd8559  report-candidate.json
11442f0723ad75bff23ceb9d7a6c80c2c79946abc10050c412cca05343d6c170  report-certifiedP3.json
86387cdb68f5e763366b3f0582fcea9f5be8fee605b50bc714d124d46aa78263  report-deliveredP4P5.json
3063a726dc06bda22b2eb57606f84af76fa5f01bfe270fd4d28779ac3d4c6d50  focal-environment-and-regression.log
1868c9d89240d2436c8d3e549439244316aa7e1e259973a4c75f81ed9e109cc3  general-candidate.log
4dae19a029f9882f9b74cff105db79faca022c3765f9130aeeb81fde0d785172  general-certifiedP3.log
7ff7bfc2b7feff660b948661829d1bb0218f6364e7732fb5d7dee148843e9323  general-deliveredP4P5.log
```

Nota: los `B1_REPORT` gzip del candidato contienen 20 chunks (antes 19/20); extracción por
`_extract.cjs` con verificación SHA contra el hash anunciado en el log.
