# ChatGPT — cierre acotado TANGO R6

Base funcional fija: f9dc72a3318444088627d4905ccdb4a15369c55e. Rama exclusiva: candidate/idca-accounting-p0-20261207.
Paquete: 01-cierre.json (22 grupos), 02-tests.json (10 grupos), apply-r6.mjs, verify-r6.mjs.
32 sustituciones exactas, 6 archivos existentes, 2 nuevos. El instalador comprueba blobs, anclajes, rama y árbol limpio antes de escribir; no realiza commit, push ni deploy.

## PRIORIDAD 0: DISCO
Cascade comunicó ~300 MB libres en C:. No ejecutar npm ci, builds, suites ni crear worktrees grandes hasta que el propietario haya liberado suficiente espacio (recomendación conservadora: al menos 15–20 GB disponibles en volumen de trabajo y temporal). No borrar datos ajenos, junctions, dependencias compartidas ni instalaciones. No recurrir a VPS/NAS. Si falta espacio, conservar el paquete y registrar bloqueo. El preflight es de lectura, no necesita instalar dependencias.

## Aplicación exacta
En checkout limpio de la rama exclusiva, sin descartar trabajo ajeno:
```sh
git switch candidate/idca-accounting-p0-20261207
git pull --ff-only
node AUDITORIAS/TANGO_7457906744/CHATGPT-P0-CIERRE-R6/apply-r6.mjs --check
node AUDITORIAS/TANGO_7457906744/CHATGPT-P0-CIERRE-R6/apply-r6.mjs --apply
git diff --check
git status --short
```
Preflight: 32 grupos, 6 modificados, 2 nuevos. Revisar diff y cinco campos monetarios ya validados sin alterarlos. Si algún anclaje falla, parar sin forzar.

## Qué implementa
- A: comprobación obligatoria de orden terminal, ID auténtico, par, lado, filledSize explícito (no derivado), suma completa de fills propios y comisión válida; no transforma null/NaN en cero; registros de otro exchange o sin identidad quedan pendientes. Reutiliza el agregador de evidencia existente.
- B: adaptador strict sin fallback sintético; identifica explícitamente total e identidad de orden retornados por venue, conserva comportamiento legacy no-strict. Pruebas sobre adaptador real con signedFetch simulado.
- C: verificación nuevamente bajo locks del writer; no permite agregado arbitrario, scope incorrecto, ciclo cerrado ni replay con importes distintos. Mantiene otras razones y consulta órdenes+ledger después de promover. Preserva gestión manual elegida por el usuario y recalcula TP/next buy con porcentajes existentes. Conserva auditoría original y evidencia. Caso PG de ajuste EUR pendiente + manual, replay y scope.
- D: corrige fixtures HTTP y motor negativo para afirmar contacto del venue e intención incierta. Verificador de manifests impide declarar suite general completa si faltan archivos del cliente.

## Validación exacta (sólo después de resolver el disco)
Aislado, venue simulado, DB desechable local, sin credenciales reales, sin junction. En checkout con npm ci --no-audit --no-fund reproducible y lockfile intacto:
```sh
npx vitest run server/services/institutionalDca/__tests__/idcaP0ManualEvidence.test.ts server/services/institutionalDca/__tests__/idcaP0ManualBuyVerification.test.ts server/services/institutionalDca/__tests__/idcaP0ManualVerifyHttp.test.ts server/services/institutionalDca/__tests__/idcaP0RealEngineBuyPathE2E.test.ts --maxWorkers=2
npm run check
npm run build
npx vitest run server/services/institutionalDca --maxWorkers=2 --reporter=json --outputFile=AUDITORIAS/TANGO_7457906744/idca-suite-ronda6.json
npx vitest run --maxWorkers=4 --reporter=json --outputFile=AUDITORIAS/TANGO_7457906744/general-suite-ronda6.json
node AUDITORIAS/TANGO_7457906744/CHATGPT-P0-CIERRE-R6/verify-r6.mjs AUDITORIAS/TANGO_7457906744/general-suite-ronda6.json AUDITORIAS/TANGO_7457906744/idca-suite-ronda6.json
```
La suite general puede devolver exit no cero por las 43 aserciones históricas: ejecutar comparador de todos modos, no ocultar el exit. No usar filtro server para la general. La prueba IDCA tiene que incluir PG real (23 mínimo) y todas las anteriores; si el filtro de directorio usado anteriormente tiene una configuración particular, conservar el mismo manifiesto de ronda 5 y ampliarlo con nuevos tests. Verificar no sólo contadores sino ausencia de archivos omitidos. Capturar JSON completos, tsc/build y códigos de salida con SHA funcional, resultados de npm ci y espacio. Registrar cualquier fallo real y corregir exclusivamente lo detectado, sin debilitar tests. No ejecutar comandos de borrado fuera de DB efímera creada por tests.

## Evidencia ChatGPT y límites
Composición contra blobs originales: 32 grupos en 6 archivos + 2 nuevos comprobados; 24 casos aislados de la lógica pura ejecutados en JavaScript equivalente (24/24). No equivale a TypeScript/Vitest/PostgreSQL/build. Pruebas de adapter HTTP, ledger y E2E añadidas pero aún no ejecutadas aquí. Código es candidato, no certificado. Los registros sin exchange identificado quedan pendientes por diseño; no inferirlo. Si el venue no expone un total independiente, dejar pendiente (no inventar). La protección automática del ciclo cuando el usuario pide gestión manual se aplica al registro y se mantiene al verificar; no activar gestión automáticamente.

## Entrega
Commit funcional y push exclusivamente en rama candidata después de validar. Publicar SHA, JSON, logs sanitizados, matriz y CONTINUATION-STATE. No volver a diseñar B1/B2/B3/S5 ni repetir migración 102. No declarar aprobado. Prohibido VPS/NAS/staging/producción/DB operativa/órdenes reales/main/merge/deploy/cambios PR/estrategia/parámetros/UX/APK.
