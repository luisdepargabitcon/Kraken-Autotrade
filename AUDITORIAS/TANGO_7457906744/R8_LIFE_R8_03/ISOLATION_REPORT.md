# LIFE_R8_03 — Aislamiento comparativo (orden TANGO comment-7834579743)

**Fecha:** 2026-12-18. Rama `integration/idca-p0-r6-20261210`.
**Alcance P6 IDCA: aceptado y congelado** por TANGO en `aeccfbea` (HEAD remoto `db5fc887`,
delta docs-only — `git diff --stat` adjunto en SUMMARY del run 50204601983).

## Defecto aislado

`server/services/__tests__/spotAiLifecycleR8.test.ts` → `R8 LIFE tests — stop during active
await → LIFE_R8_03: anti-overlap with deferred — second run omitted` — **único** cambio
pass→fail del candidato vs ambos controles en el run 50204601983, con **timeout de 5000 ms**
(no fallo de aserción). Subsistema spot-AI LIFE, ajeno a IDCA.

## Identidad de código (verificada por hash de blob git)

| Archivo | e9853462 (control) | aeccfbea (candidato) |
|---|---|---|
| spotAiLifecycleR8.test.ts | `7bc04c6d1490397035572388e06ddbbc56041350` | `7bc04c6d1490397035572388e06ddbbc56041350` |
| spotAiDurableTrainingStore.ts | `ea183614657a4ffba854ee937dbdd859875dd09a` | `ea183614657a4ffba854ee937dbdd859875dd09a` |

Byte-idénticos en ambas revisiones. Deps (`package.json`/`package-lock.json`) y config vitest
idénticas (`git diff` vacío entre ambos SHAs). Candidato ejecutado en el worktree principal a
`7380567a` (= `aeccfbea` + commits docs-only); control en worktree separado `nexa-r8-control`
a `e9853462` con `node_modules` por junction — **mismo entorno (Node v24.12.0), mismas deps**.

## Ejecuciones (repeticiones acotadas comparables)

- **Archivo completo** ×20 por revisión + **focal `-t LIFE_R8_03`** ×20 por revisión.
- **Control `e9853462`: 40/40 exitosos (rc=0).**
- **Candidato `aeccfbea` (= código de `7380567a`+docs): 40/40 exitosos (rc=0).**
- Duración por ejecución del archivo: ~95–110 ms de tests (muy por debajo del timeout de 5000 ms);
  ~0.8–2.2 s de duración total del runner.
- Logs completos: `control_e9853462.log`, `candidate_aeccfbea.log` en este directorio.

## Resultado

**No reproducido**: 0 fallos en 80 ejecuciones comparables. El test es puro JS en proceso con
`vi.useFakeTimers()` y promesas diferidas — sin PG, sin red, sin fs. El timeout de 5000 ms del
run 50204601983 es compatible con **starvación del event loop bajo contención del runner de CI**
(ejecución en paralelo de ~8k tests), **hipótesis no demostrada** — sin causa raíz establecida.

## Conclusión del gate

- **Registrado como pendiente de integración general SPOT.** NO atribuible a IDCA: los blobs
  del test y del store son idénticos en las cuatro revisiones del brazo y el delta del
  candidato es exclusivamente `IdcaExitManager` (SIM) + tests — ningún código compartido.
- No se sube el timeout (ocultaría el síntoma), no se elimina/omite la prueba, no se modifica
  lógica SPOT ni IDCA.
- Si TANGO considera que requiere cambio de runtime (p.ej. aislamiento del timeout o
  serialización), se propone **por separado, sin implementar**.
