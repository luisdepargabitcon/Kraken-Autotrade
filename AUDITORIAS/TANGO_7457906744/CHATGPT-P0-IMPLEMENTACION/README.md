# Paquete de implementación P0 — ChatGPT / TANGO

Base funcional fija: `bdc7f651f8b31bf416f6c570b5b507ba7be58d3b`. Rama exclusiva: `candidate/idca-accounting-p0-20261207`.

Los cuatro JSON contienen código real: 102 grupos de sustitución exacta, 14 archivos existentes y 5 archivos TypeScript nuevos. No son instrucciones para rediseñar. El instalador compone los cuatro bloques en orden y verifica los blobs de origen, los anclajes y el checkout completo antes de escribir. No realiza commit, push ni despliegue.

## Aplicación

En un checkout aislado limpio de la rama candidata, sin descartar trabajo ajeno:

```sh
git switch candidate/idca-accounting-p0-20261207
git pull --ff-only
node AUDITORIAS/TANGO_7457906744/CHATGPT-P0-IMPLEMENTACION/apply-p0.mjs --check
node AUDITORIAS/TANGO_7457906744/CHATGPT-P0-IMPLEMENTACION/apply-p0.mjs --apply
git diff --check
git status --short
```

Si falla el preflight, detenerse y documentar el motivo; no forzar anclajes, resetear trabajo ni cambiar a main. Revisar el diff, incluyendo los cinco archivos nuevos. No aplicar los bloques a mano por separado.

## Alcance del código

- 01: evidencia de compra diferida, delta verificable, separación de comisiones base/quote, protección de replay, revisiones y certeza contable.
- 02: identidad y cobertura exactas, exclusión de fills ya contabilizados, registro manual no verificado sin incremento de posición, regresiones.
- 03: componentes de comisión y revisiones sucesivas, recuperación de ciclos PLUS/RECOVERY con ciclo provisional persistido antes de enviar, estado de métricas y regresiones PostgreSQL.
- 04: unión exacta de evidencias, claims phantom, cancelaciones de revisión de delta cero y prueba HTTP real sobre base efímera.

## Validación obligatoria por Cascade

Usar exclusivamente venue simulado, PGlite o PostgreSQL de pruebas desechable y HTTP loopback. Nunca cargar credenciales reales ni conectar a la DB operativa.

```sh
npx vitest run server/services/institutionalDca/__tests__/idcaP0VerifiedEvidence.test.ts server/services/institutionalDca/__tests__/idcaP0FillCoverage.test.ts server/services/institutionalDca/__tests__/idcaP0RealPgWriters.test.ts server/services/institutionalDca/__tests__/idcaP0S5Http.test.ts server/services/institutionalDca/__tests__/idcaP0AccountingWriters.test.ts server/services/institutionalDca/__tests__/idcaAdoptionStrictMatrix.test.ts server/services/institutionalDca/__tests__/idcaBuyRouteGuards.test.ts --maxWorkers=3
npm run check
npm run build
```

Después ejecutar TODA la suite IDCA y la suite general con la misma configuración y alcance del baseline. Comparar las 43 aserciones fallidas históricas individualmente; ninguna regresión nueva aceptable. Verificar PG real, rutas, migraciones candidatas 099/100/101, diff-check y manifiesto de resultados ligados al SHA funcional definitivo. No ocultar fallos.

Completar la integración end-to-end única submitAndReconcile → motor → repo → reconciliación posterior (incluyendo reinicio y evidencia incierta), las pruebas HTTP de informes/score y los escenarios de verificación posterior de registro manual. El registro no corroborado debe permanecer pendiente; no promoverlo por coincidencia de cantidad/importe ni liberar exposición. Verificar revisiones mixtas y replays, incluida la ambigüedad de orden temporal si el venue no ofrece una secuencia verificable. Corregir cualquier defecto concreto detectado en el paquete antes de certificar.

## Evidencia de preparación ChatGPT

Se contrastaron los cuatro planes contra los blobs reales del SHA base y se compusieron exitosamente los 102 grupos en memoria. Se ejecutaron 8 casos aislados del helper de evidencia (JavaScript equivalente), 8/8 correctos. No se ha ejecutado TypeScript del proyecto, Vitest, PostgreSQL, build ni el instalador en un checkout local completo. Son propuestas de código pendientes de integración y validación, no cierre P0 aprobado.

## Entrega

Commit funcional y push exclusivamente en la rama candidata después de validar. Actualizar CONTINUATION-STATE.md, matriz, informe, inventario de escritores y evidencias. Si existe un bloqueo real, conservar cambios y comunicar el defecto concreto y la prueba que falla. No reiniciar auditoría ni sustituir este código por otro plan genérico.

Prohibido: VPS/NAS/staging/producción/DB operativa/órdenes reales/main/merge/deploy/cambios PR #23/#27/#28/estrategia/parámetros/UX/APK. TANGO independiente posterior. No declarar aprobado.
