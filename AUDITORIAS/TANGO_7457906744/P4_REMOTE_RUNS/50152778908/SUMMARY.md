# Run 50152778908 — P6 subsanación residual (contraauditoría comment-7818807949)

- **HEAD:** `6100e64dd50333691c570436b7d5f7f5c6df7278` (rama `integration/idca-p0-r6-20261210`)
- **Trigger:** commit `[p4][p4-final]` → focal `environment-and-regression` + general 3 brazos.

## Focal — SUCCESS

- 15/15 archivos, **263/263 tests**, `numFailedTests:0`, `numPendingTests:0`, `success:true`.
- `idca_p3_protection` → `status:"passed"` (carve-outs P6-residual documentados en el propio script).
- tsc + build PASS.

## General — 3 brazos (rojo por deuda histórica, como controles)

| Brazo | Revisión | Total | Passed | Failed | Pending |
|---|---|---|---|---|---|
| certifiedP3 | `b943f32b` | 7893 | 7835 | 42 | 16 |
| deliveredP4P5 | `8f0ce1e9` | 7949 | 7891 | 42 | 16 |
| **candidate** | `6100e64d` | **7963** | **7905** | **42** | **16** |

## Comparación multiconjunto (ruta + fullName + status)

- vs deliveredP4P5: **+14 passed, 0 nuevos failed/pending, 0 ausentes.** Las 14 altas = las 9 pruebas P6 previas + 5 nuevas de esta subsanación (identity_stale ×4 + consumidor real re-eval).
- vs certifiedP3: **+70 assertions, 0 nuevos failed/pending** (con normalización del renombrado documentado §6 del manifest).
- El flake P0 de control (`P0RealPgWriters` test B) **pasó en los 3 brazos** de este run — confirma intermitencia sin causa demostrada; clasificación "flake" se mantiene.

## SHA-256 de la evidencia

| Archivo | SHA-256 |
|---|---|
| focal-environment-and-regression.log | `2f381e5eb20cc05ee0f6d8c335c9eea0ca65111d9b4552a59f28c779edd25e20` |
| general-candidate.log | `2d2e269e1366bc67d9f69534e1d74e544310b1f9193d088b7ed4fec977021e7d` |
| general-certifiedP3.log | `81f856b6fb2192980dc6308edc5ab76c5d2f328c9bd5fbd1c4d9d0b111c6a676` |
| general-deliveredP4P5.log | `318e3b1c65f76cdc327b4dce049bde224bdf982743ce0e07ef9c803ca836fcd0` |
| report-candidate.json | `49ce11d55d2216715f20b43e7f9bc25f5fba929847d79f7b3cdd4c92223bd57d` |
| report-certifiedP3.json | `15cf6d65805fb291d9a9f81b8aab0fca75b1cfbaf5a3a42fe103fc6b0dfc6836` |
| report-deliveredP4P5.json | `2f680095ae8eb2d6408fd55b2009024d53feb754a2e3bda783ed9d4145727416` |
