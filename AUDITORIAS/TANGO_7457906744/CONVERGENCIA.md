# Convergencia diferencial de candidatos — TANGO 7457906744

## Referencias congeladas al inicio (2026-12-06, API pública GitHub y objetos Git locales)

Esta tabla identifica el punto de partida, no los HEAD posteriores. Los avances
locales y commits posteriores se distinguen al final de este documento.

| PR | rama candidata | HEAD | estado |
|---|---|---|---|
| 23 | feature/nexa-integral-20261127 | adf36161e0c8455568c3136b84df7cdd7be1e64d | abierto, draft, no merged |
| 25 | feature/orion-apk-20261128 | e2008ee78fda0049019b73c2bce23fe662ed8881 | abierto, draft, no merged |
| 27 | codex/idca-cycle-trace-20261202 | 380d72ad2aa2a65da2ab0b65097fbe5810f80be1 | abierto, draft, no merged |
| 28 | codex/orion-cycle-trace-20261202 | 83cbd9202f1d6d56c677170c6302e82c17700ebd | abierto, draft, no merged |

`git fetch` público refrescó los cuatro objetos; HEADs coinciden con la orden.
`git status --short` inicial: sin WIP tracked en las dos ramas; untracked ajenos
preservados. `git diff --check` inicial: exit 0 en ambas. No checkout sobre WIP,
reset, clean, stash, merge, cambio de base o cherry-pick.

Ancestros y divergencias reproducidos con `merge-base` y `rev-list --left-right
--count`: #27 frente #23: `f488089a663eba80eb75dcf6433285e3fd7cc9b3`, 1/10;
#28 frente #25: `73cacd1ddf5d23e6c8a2255af511958e85a2be03`, 1/26.

## Matriz por hunk y prueba

`convergence.py` inspecciona íntegramente los 7+5 archivos originales y genera
`convergence.json`: blob Git y SHA-256 de cada versión, cabecera de **cada hunk**,
cada línea añadida y todas sus ubicaciones exactas en el HEAD canónico. Las
líneas no idénticas se enumeran sin inferir equivalencia automáticamente.

| origen | archivo / hunks | relación con canónico | prueba / residual |
|---|---|---|---|
| #27 | db/migrations/098_idca_cycle_trace.sql / 1 | byte-idéntico, blob f6e03a5d39206b048bc29d1417bf34ac25d0e896 | PGlite aplica SQL real dos veces: 1/1 actual; concurrencia multiconexión aún por validar |
| #27 | script/migrate.ts / 1 | byte-idéntico, blob 29d5c6a0ae4d5d8257b8d34e4857e300ec72e88c | registro 098 preservado; no ejecutar runner de migración en servidor |
| #27 | IdcaCycleTrace.ts / 1 | byte-idéntico, blob 13a30b42fe8d5dccd865a4b1e58db15167d05823 | 1/1 PGlite, no prueba aún unicidad de muestras ni timestamp de cotización |
| #27 | IdcaEngine.ts / 7 | todas las líneas añadidas originales siguen presentes; motor ampliado, no reemplazable por #27 | confirmar comportamiento/duplicidad de los dos call sites y todos los caminos live en fase P0 |
| #27 | IdcaRepository.ts / 2 | byte-idéntico, blob 59d28ca612bdec287f0f62815b4cc5f23b4038f0 | wrapper del escritor presente |
| #27 | idcaCycleTracePglite.test.ts / 1 | byte-idéntico, blob 0b5ded434b61b54d11ca41375945743491a44010 | test real ejecutado 1/1 exit 0; no equivalente a PostgreSQL multiconexión |
| #27 | shared/schema.ts / 1 | byte-idéntico, blob e10723d233a5c819f35c9ef12dc61d699f8b84c6 | entrySource ya registrado |
| #28 | orion/tests/ux-render.test.mjs / 4 | todas las adiciones presentes; ampliado con recorridos Mercado/Fiscal posteriores | Node: cliente+render 29/29 actual con corrección de validación en preparación |
| #28 | orion/web/js/app.js / 3 | inserciones renderCycleTrace en abiertos/cerrados preservadas; función ampliada | dos líneas superadas semánticamente, detalladas abajo |
| #28 | orion/web/js/data.js / 2 | todas las adiciones presentes; exitContext/executions/reasons añadidos posteriormente | normalizador original requiere rechazar evidencia incoherente; corrección de lectura en preparación en #25 |
| #28 | server/routes/orion.routes.ts / 4 | todas las adiciones presentes; contrato ampliado | ruta ya devuelve observaciones, origen, contexto y ejecuciones; no reemplazar por versión antigua |
| #28 | orionReadOnlySetup.test.ts / 3 | cobertura original preservada; tres líneas DDL reemplazadas por IF NOT EXISTS | versión canónica ejecutada exit 0; fixture favorable corregido de 8 a 4 y aserción de pnlUsd añadida en preparación |

Las rutas completas y ubicaciones por hunk están en el JSON (la tabla abrevia
solo los prefijos comunes `server/services/institutionalDca/` y `__tests__/`).

### Cinco líneas no idénticas: revisión semántica

1. `app.js`: «Contexto al cerrar / No registrado por el contrato actual» pasa a
   utilizar `exitText` calculado desde `exitContext`; para abiertos se etiqueta
   «Último contexto de venta». No se debe recuperar el placeholder de #28.
2. `app.js`: el texto de limitaciones de extremos se amplía para distinguir
   ejecuciones persistidas frente a fills y eventos frente a razones verificadas.
3–5. El DDL del test sustituye CREATE TABLE y dos ADD COLUMN por variantes
   idempotentes IF NOT EXISTS. El contrato no se elimina. La migración real
   098 se prueba en la rama #23; el esquema sintético del test ORIÓN no se
   presenta como ejecución de esa migración.

## Relación con correcciones ya existentes

- `059ffe4`: incorporación canónica de observaciones/origen. Los hunks de #27
  están cubiertos textualmente en #23; no es necesario importarlos.
- `148cad5`: propaga entry_source en compras confirmadas y contexto de venta a
  IdcaLiveAccounting/AtomicApply/Reconciler; estos caminos no se encuentran en
  el motor antiguo de #27 ni en el runtime histórico.
- `4b983cb`: origen honesto y frescura del contexto de salida. No se debe
  reemplazar por los hunks más antiguos de #27.
- `deploy/orion/escritores-idca/PLAN_ESCRITORES_IDCA.md` en #25 es un port
  observacional separado de cuatro archivos sobre el motor antiguo. No equivale
  al reconciliador atómico candidato ni autoriza 097/098 nuevas en servidor.

## Decisión

**No trasplantar #27/#28.** La cobertura estructural está demostrada; la
corrección funcional completa depende de las pruebas P0/trazabilidad que siguen
en ejecución. No se recomienda todavía cerrar administrativamente PR alguno.
No se cambian estados ni bases. Esta matriz no declara el trabajo completo,
desplegado ni aprobado.

## Checkpoint posterior, todavía sin entrega consolidada ni aprobación

- `9030244` comprometido y subido a #23: únicamente cinco puentes Vitest para
  runners legacy. Se conservaron sus aserciones y la salida CLI. Batería IDCA
  anterior a la ampliación final PostgreSQL: 500 registros Vitest correctos,
  incluidos cinco agregados; CLI legacy: 168 aserciones. No sumar ambas cifras.
  Control negativo de esos agregados: exit 1, no falsa suite verde.
- `real-pg-crash-replay.json`: 5/5 en PostgreSQL nativo desechable. Reservas
  concurrentes, exposición SPOT/GRID, una sola aplicación y una sola fila
  contable del fill, extremos concurrentes con PID de conexión diferente,
  interrupción inyectada después del INSERT y rollback total seguido de replay.
  098 real se reaplica y se verifican PK/FK. Tras vender media posición, el
  snapshot conserva cantidad 0,5 y coste 50: favorable 50%/25 USD puede sustituir
  al anterior 40%/40 USD; no es un máximo USD absoluto. El replay de observación
  incrementa observed_count: cuenta escrituras, no muestras únicas.
- `security-after-guard-fix.json`: 90/90. El guard de sockets tenía una carrera
  con listen(0) síncrono: reproducida con exit 1, corregida sin abrir red ajena;
  se verifican bloqueo exterior, rechazo de PostgreSQL local no-fixture,
  apertura/cierre de fixture y conexión inmediata propia. No cambió auth real.
- Propuestas contables no adoptadas: `pnl-proposal.mts` 18/18 y
  `live-accounting-proposal.mts` 10/10; código canónico sin modificar. Sus patches
  no son corrección desplegada ni autorización de adopción: siguen declaradas
  las dependencias de completitud, moneda de fee y adaptación de consumidores.
- UX candidata local en #23, aún sin comprometer: borradores por par/revisión,
  conflicto visible, una mutación en Salidas/Avanzado, perfil/intensidad
  hidratados y fee explícito cero. `harness-expanded.json`: 13/13 con componentes
  y hooks reales, transporte fixture; añade conflicto sucio, latencia controlada,
  doble clic, cambio de par durante guardado y preview sin PATCH. Ampliación:
  `harness-navigation-after-fixture.json`, 14/14; las cinco secciones de Config
  y las siete de Compras se comprueban por contenido visible, no solo botones.
  El fallo inicial ColorSlider.toFixed fue fixture incompleto: se generó
  `schema-fixtures.json` desde defaults AST, sin leer parámetros del bot.
  TypeScript de
  la corrección UX: exit 0. El baseline inmutable 1c8561f reproduce cuatro fallos
  reales y el control negativo deliberado falla una aserción. Se corrigió antes
  un selector de botón equivocado que invalidaba el diagnóstico DOM de fee.
- Inventario reproducible: `inventory-parameters.mts` produce JSON/CSV de 91
  columnas (60 globales, 31 por activo), 86 claves de defaults JSON de schema y
  ocho objetos DEFAULT de servicios, escaneando 78 fuentes. Las referencias AST
  no se presentan como prueba de consumidor efectivo ni de prioridad/unidad.
- Lector #25 local, sin comprometer: elegibilidad de origen por modo y evidencia
  parcial/reconciliada; 503 versionado ante esquema ausente; conserva el último
  contexto de venta pero no lo atribuye a cierre final sin referencia durable.
  `orion-server-current.json`: 77/77, con SQL 098 del worktree canónico aplicado
  dos veces en PGlite mediante TANGO_TRACE_MIGRATION. Ninguna DB real.
- Node ORIÓN: primera invocación desde raíz dio 69/70; el único fallo fue cwd
  incorrecto de la prueba de manifiesto. La prueba afectada pasa desde orion/,
  que es el cwd del script npm test. Repetición completa desde ese cwd:
  `orion-node-correct-cwd.tap`, 70/70, exit 0, sin skips. TypeScript completo
  repetido después del test PostgreSQL ampliado: exit 0. No se modificó ese test.
  El cambio UX
  distingue extremos porcentuales, cantidad registrada y cierre no acreditado.

Pendiente de esta orden: completar trazabilidad y propuestas de integración,
recorrido completo de subpestañas/legacy/modales, inventario semántico y diseño
consolidado, contratos/pairing/avisos y artefactos ORIÓN, plan de escritores,
propuesta #26, validaciones globales afectadas y saneado/publicación de evidencia.
No se declara resuelto un cierre final que el escritor actual no permite vincular.
`run-evidence.mts` se actualizó para separar baseline, candidato y control negativo;
queda por ejecutarlo de nuevo tras las ampliaciones y sanear rutas locales antes
de publicar JSON. No hay APK nuevo, deploy, merge, acceso VPS ni cambio operativo.
`gh auth status` continúa sin autenticación; el push Git por SSH sí funciona.
La publicación del comentario consolidado y releases requiere login del propietario.

Avance siguiente (local, no publicado aún): `harness-with-legacy.json` 16/16,
con apertura/cierre del modal desde CycleDetailRow real y salto de Take Profit a
las cuatro pestañas adaptativas legacy. Una colisión del selector BTC/USD se
corrigió apuntando al span de la tarjeta, no al encabezado de precios. Se añadieron
al package/lock raíz solo dependencias dev exactas ya usadas (testing-library
16.1.0, jsdom 25.0.1, embedded-postgres 18.1.0-beta.15), con --package-lock-only:
node_modules no cambia. npm informa 43 vulnerabilidades; falta clasificar baseline
vs nuevas y alcance runtime/dev. No se ejecutó audit fix ni se relajó política.

ORIÓN: se preparó 0.4.11-qa, versionCode 18 y package com.orion.autotrade.qa.
Gradle offline con JDK 21 compila. Primer build -PhostDebugSign tenía certificado
153ecd...240e, rechazado al compararlo con la QA anterior. Rebuild sin ese flag usa
la firma QA existente febafa0befd83052cfa6efca5b67b8e780ecffe92d37325996cb4ccf3cd3b13a.
APK resultante (antes del último ajuste de texto del pie):
322abb1bc3787c729b64b155d6d16f005951c3f77987a039e1e64a020e4dd795, 14/14 archivos web
idénticos en APK, firma verificada, compatible en paquete/firma/version con la
QA 0.4.5 local. No se acreditó contra la 0.4.10: artefacto no disponible aquí;
la API pública GitHub devolvió 403. No se usaron ni leyeron claves privadas.
El app-debug anterior era realmente 0.4.5/versionCode12 y quedó preservado en
release/baseline-app-debug-5b40d7790bbc042a.apk antes de recompilar. La 0.4.7
local usa otro applicationId: no es baseline intercambiable por su nombre.

Pendiente inmediato: terminar verify-artifact.py (--source-ref, comparación Git
con EOL explícitos), commit selectivo de fuente #25 validada, sincronizar/recompilar
APK de nuevo tras corregir el pie que aún decía «cantidad acumulada», verificar
manifiesto/firma/14 hashes contra ese commit y conservar filename con hash para no
sobrescribir el APK local anterior. Prueba afectada terminada: shell 1f541c,
orion-ux-0.4.11.tap (ux-render + build-consistency), 22/22, exit 0; dos pruebas de build de la
subida de versión ya salieron 0. No subir todavía un manifest/APK que quedó
anterior al ajuste de ese pie. Faltan checkpoints nuevos de fuente web y #25;
checkpoint anterior: 9030244. Nuevo checkpoint de fuente #25: 94e2b71, subido por
SSH (e2008ee..94e2b71). Ocho archivos, sin fixture de timestamps ni APK antiguo.
La fuente incluye ya el pie sin atribución acumulada uniforme. El build final
correspondiente está en shell 7afd33; falta ejecutar verify-artifact.py con
--source-ref 94e2b71 y --copy-to release/orion-0.4.11-qa-{sha256}.apk, después de
que termine. El verificador actual compara también blobs Git y explicita EOL.
No se cambió ningún estado PR, ni hubo merge, deploy o acceso VPS.

Build APK final posterior al pie terminado, exit 0. Verificador final exit 0:
`orion-artifact-final-0.4.11.json`, source-ref 94e2b71, 14/14 archivos web del APK
idénticos a la fuente de trabajo, y comparación contra blobs Git con normalización
EOL explícita. APK seleccionado: orion/release/orion-0.4.11-qa-200553214e1bd215.apk,
SHA256 200553214e1bd21590a1c7c7800eae2f650a4289762bf0836cb081c45385f111,
7.868.320 bytes, com.orion.autotrade.qa, 18 / 0.4.11-qa, certificado QA febafa...3b13a.
No está subido aún (ni el verificador ni el manifest ni el APK), solo fuente #25
94e2b71 está comprometida/subida. No publicar los APK intermedios ni manifests
anteriores como finales. Preservados como diagnósticos locales. Npm audit iniciado
en shell 918f28, falta leer su JSON/clasificar; no actualizó paquetes ni corrigió
nada. Próximo: checkpoint QA artefactos selectivo, terminar modales/inventario y
semántica web, propuestas P0 y Market Intelligence #26; publicación consolidada
por gh todavía pendiente de login. No marcar el trabajo global como completo.

Nuevo ensayo aislado `venue-fee-proposal.mts`: 18/18, exit 0, transpila y ejecuta
el método getFills REAL extraído por AST con transporte fixture (nunca constructor,
ExchangeFactory ni red). Original confirmado: fee ausente → 0; fee explícita 0
con commission 5 → 5 en /fills; denominación USD se pierde. Diff no aplicado
`venue-fee-proposal.patch` conserva ausencia/0/activo de fee/signo de rebate en
ambas ramas (/fills y private trades), y strict rechaza fill sintético desde
estado de orden. Non-strict conserva comportamiento legacy. No resuelve por sí
solo el flujo agregado→meta bloqueada→contabilidad ni ajustes tardíos; éstos
siguen como gate de adopción, no como end-to-end validado. Source hash sin cambio.
`venue-fee-proposed-source.txt` es salida local de la primera versión del ensayo,
no incluirla en el checkpoint; el entregable seleccionado es patch+script+JSON.

Ampliación P0 aislada: `live-fee-pipeline-proposal.mts` genera overlay de 3 archivos
(adapter, Reconciler, AtomicApply), sin escribir fuentes. `verify-live-fee-pipeline.mts`
valida método getFills real→reconcileIntent real→atomic real→SQL efímero. 13/13 PGlite
(shell 268a8e), typecheck GLOBAL con overlay virtual 0 errores (ea9e8e), control
negativo semántico 101≠102 sale 1 (9e61a7). Native PG también 13/13 (a313c7), dos
PIDs backend distintos en carrera; esa pasada es previa a quitar una rama de
estimación inalcanzable que causaba TS2367. Falta repetir solo esa variante nativa
final y registrar hashes propuestos nuevos (PGlite final ya los incluye).
Los reports nuevos: live-fee-pipeline-proposal.json, live-fee-pipeline-real-pg.json,
live-fee-pipeline-typecheck.json y patch. Original reproduce una compra terminal
DIFERIDA con 0 órdenes pero applied:true: propuesta evita perderla de listPending.
Fee base/quote/0, ausencia, tercera moneda sin conversión, rebate y fee tardía quedan
con evidencia durable honesta; ajustes tardíos/rebates/base-fee-sell quedan PENDIENTES
para ledger específico, no se contabilizan ni cambian histórico. SourceUnchanged
se verifica ahora byte por byte con rawOriginals. No está adoptado ni listo para
runtime: Engine sigue con escritores manuales/diferidos. No afirmar end-to-end
Engine ni estrategia validada. Source Engine 6087+ compra llama submitAndReconcile,
que difiere compras en cuatro returns; 6139+ trata filledQty>0 como éxito incluso
si state uncertain. Compras main/safety/plus/recovery siguen escribiendo ciclo y
orden por caminos legacy. Cualquier integración debe evitar doble contabilización
al activar el atomic path y preservar semántica de buyCount/TP. No se tocó Engine.

Hallazgo siguiente UX: nuevos dos tests en components.test.tsx para unicidad de
confirmación Cerrar posición y Desactivar duración. Corrida `harness-close-before-fix.json`
exit 1, 2 fallos / 16 skipped (18 total). Falta leer los dos failureMessages con
un parser JSON corto para distinguir selector/fixture vs duplicación. Fuente muestra
duplicados reales de ambos modales en InstitutionalDca.tsx: manual close 4100+ y
4228+, TimeStop 4173+ y 4301+. No se han eliminado aún. Siguiente acción exacta:
verificar fallo, quitar SOLO los JSXExpression duplicados conservando TODOS los
comentarios existentes (instrucción developer), dejar un modal funcional de cada,
repetir 2 afectados y después suite harness18. Preservar reporte rojo. Ningún click
de confirmación real: todo fixture en simulation; cancelar debe registrar 0 writes.
Root UI aún sin commit; fuente #25 94e2b71 sí subida; artefacto APK final aún local.
Fuentes públicas Revolut: búsqueda oficial SDK indica total_fee/fee_currency en
getOrder y GET /orders/fills/{id}; webfetch directo 403. No se considera validado
contrato real por los fixtures inventados, ni se consultó API privada. GetOrder
actual adapter no transporta esos campos: pendiente de contrato en propuesta.

Estado posterior verificado: los dos fallos de confirmación eran duplicaciones
DOM reales (2 headings en lugar de 1), no errores de selector/fixture. Eliminados
solo los JSXExpression repetidos, conservando los comentarios y el manejador
restante. Pruebas afectadas 2/2, harness completo 18/18; control negativo separado
exit 1. npm run check exit 0. Checkpoint selectivo 4392aab comprometido y subido
(9030244..4392aab) a feature/nexa-integral-20261127. No incluye propuestas P0,
este documento ni el resto del WIP. Vitest fijado a la versión ya ejecutada
4.1.12 (publicada 2026-10-15), sin actualización general; npm informa ahora 41
vulnerabilidades (3 low, 16 moderate, 18 high, 4 critical), no audit fix.
run-evidence.mts admite selección de casos, guarda de sockets y saneado de rutas;
esos cambios siguen locales. Última ejecución seleccionada: React exit 0 y
control negativo exit 1, environment-results.json con versiones y hashes.
La variante nativa FINAL del pipeline contable volvió a pasar 13/13 en shell
74a960, después de la limpieza de la rama inalcanzable, con hashes propuestos
en live-fee-pipeline-real-pg.json. Sigue NO adoptada y sin validar Engine completo.
Autenticación: gh auth status exit 1; petición pública al comentario 7457906744
HTTP 403. Se ha solicitado al usuario gh auth login; no intentar otras vías de
acceso ni recuperar credenciales. Comentario consolidado/adjuntos GitHub pendientes.
Quedan también pendientes locales reales: inventario semántico/diseño consolidado,
resto de modales, integración de escritores como propuesta, QA artefactos ORIÓN y
Market Intelligence #26. El fallo de auth no convierte esos trabajos en completos.
No se modificó servidor, DB operativa, parámetros ni estrategia. Conservar todos los untracked
ajenos, especialmente .sim-3ae1831 y artefactos anteriores.
