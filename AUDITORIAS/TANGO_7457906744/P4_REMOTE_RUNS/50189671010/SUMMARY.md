# Run 50189671010 — P6 subsanación residual 2 (contraauditoría comment-7825234935)

- **HEAD:** `2b862f02732f6ab1985f388887081874dacf959d` (rama `integration/idca-p0-r6-20261210`)
- **Trigger:** commit `[p4][p4-final]` → focal `environment-and-regression` + general 3 brazos.
- **Cambio validado:** eliminados los reintentos directos de las 4 rutas de salida SIM que reutilizaban la autorización económica obsoleta tras `identity_stale`; ahora retornan sin efecto y la evaluación ordinaria rederiva la autorización sobre la fila actual (OCO no consumido, protección dura intacta).

## Focal — SUCCESS

- 15/15 archivos, **266/266 tests**, `numFailedTests:0`, `numPendingTests:0`, `success:true`.
- `idca_p3_protection` → `status:"passed"` (carve-outs actualizados: sin `identityRetried`).
- tsc + build PASS.

## General — 3 brazos (rojo por deuda histórica, como controles)

| Brazo | Revisión | Total | Passed | Failed | Pending |
|---|---|---|---|---|---|
| certifiedP3 | `b943f32b` | 7893 | 7835 | 42 | 16 |
| deliveredP4P5 | `8f0ce1e9` | 7949 | 7891 | 42 | 16 |
| **candidate** | `2b862f02` | **7966** | **7908** | **42** | **16** |

## Comparación multiconjunto (ruta + fullName + status)

- vs deliveredP4P5: **+17 passed, 0 nuevos failed/pending, 0 ausentes.** Las 17 altas = 9 pruebas P6 + 5 de la primera subsanación + 3 de esta (consumidor real por rutas).
- vs certifiedP3: **+73 assertions, 0 nuevos failed/pending** (con normalización del renombrado documentado §6 del manifest).
- El flake P0 de control pasó en los 3 brazos — confirma intermitencia sin causa demostrada; clasificación "flake" se mantiene.

## SHA-256 de la evidencia

| Archivo | SHA-256 |
|---|---|
| focal-environment-and-regression.log | `d59ef8763b7a17f42df2776bd198dedb524bfbed7709f6df91e68ec8ca50e5b9` |
| general-candidate.log | `e6483a14138c2eee1781aa72102abc24070972e72db359319f397d76304a9e06` |
| general-certifiedP3.log | `33a0c233898cae6af8c39b6cf378a3d678567f978a8324b18bb3013860b7ee04` |
| general-deliveredP4P5.log | `621f4e1acf235ca11a99bc5b72d2b396f0606048308896cac49b64f7574295d8` |
| report-candidate.json | `ddf466046d227e37dc20be7c24777936396a42242553fc3bc472d54319cb2cc2` |
| report-certifiedP3.json | `e7bdd28022c219aef8d72736d1cef5a116ad11a8de8e413b32eb44e7bb5625dd` |
| report-deliveredP4P5.json | `854570ea5d35dfcb61b43192a9482270c2607b943cfdc139db349f6296d95e6d` |
