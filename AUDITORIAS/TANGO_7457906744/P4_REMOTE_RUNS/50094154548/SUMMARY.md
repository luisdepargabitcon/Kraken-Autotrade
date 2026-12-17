# P6 — Única validación general final — run 50094154548

- **HEAD candidato:** `41853663` (branch `integration/idca-p0-r6-20261210`), HEAD protegido `8f0ce1e9`.
- **Workflow:** `b1-contractual-isolated.yml` — `[p4]` focal + `[p4-final]` general 3 brazos.
- **Run previo `50092576651`** (sobre `1448aff6`, runtime idéntico — solo fix de tipos estrictos en tests): general 3 brazos ya comparado, candidato `7958/7900/42/16`, 0 nuevos failed/pending; focal falló solo por errores de tipos TS en las suites nuevas (corregidos en `7a444642`).

## Focal (environment-and-regression, `41853663`)

- **SUCCESS — 15/15 archivos, 258/258 tests, success:true, exit 0.**
- Protección por función `idca_p3_protection.ts` → `status:"passed"` vs base `ac0b0f22`.
- tsc `tsconfig.p4-impact.json` + build PASS.

## General — 3 brazos

| Brazo | Revision | total/passed/failed/pending |
|---|---|---|
| certifiedP3 | `b943f32b` | 7893 / 7834 / 43 / 16 |
| deliveredP4P5 | `8f0ce1e9` | 7949 / 7891 / 42 / 16 |
| **candidate** | `41853663` | **7958 / 7900 / 42 / 16** |

- **0 nuevos failed, 0 nuevos pending, 0 archivos fallidos nuevos** vs ambos controles (multiconjunto ruta+fullName+status).
- +9 tests vs deliveredP4P5 y +65 vs certifiedP3 — **todos passed**: nuevo escenario P5 (Trailing Buy L1 real, proceso Node nuevo pre/post-commit, BTC+ETH, fees 1%) + 8 pruebas de residuo-1 del puerto.
- +1 failed en certifiedP3 = flake `idcaP0RealPgWriters` conocido en controles, ausente del candidato (sin causa demostrada — clasificado pendiente en el manifest §5).
- Equivalencia registrada (manifest §6): `executeExit simulation válida no contacta el venue y escribe contabilidad simulada` → `simulation válida no contacta el venue y cierra vía el puerto transaccional SIM` — normalizada antes de la comparación.

## Archivos

Ver `SHA256.txt`. Reportes crudos decodificados de los bloques B1_REPORT gzip+base64 de cada job.
