# Run 50364764646 — focal [p4] sobre `bffbd649`

- Orden: comment-7850007060 (re-verificación del defecto de economía obsoleta; defecto ya cerrado por residual-3 en `aeccfbea`).
- Commit `bffbd649`: añade `idcaStaleEconomyRepro.test.ts` (REPRO verbatim TANGO, RED en `e9853462` / GREEN en HEAD) y lo registra en targets focales; runtime sin cambios → marker `[p4]` (focal only, sin general per orden).
- Resultado: **environment-and-regression SUCCESS — 16/16 archivos, 271/271 tests, P4_GATE_EXIT=0**; protección `idca_p3_protection` PASS; tsc+build PASS. General 3 brazos skipped (marker sin `[p4-final]`).
