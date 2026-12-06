# Convergencia diferencial de candidatos — TANGO 7457906744

## Referencias verificadas (2026-12-06, API pública GitHub y objetos Git locales)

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
