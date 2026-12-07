# Auditoría IDCA web original — simplificación y adaptación inteligente

**Versión 1.0 — consolidada** (2026-12-05). Orden: #22 comentario 7424500679;
revisiones 7431950061, 7432271860, contraauditoría 7440000038 y corrección
TANGO 7442712561 integradas. Este documento **sustituye** a v0.1–v0.4, que
permanecen en el historial git (última: `4bad37e`); las afirmaciones corregidas
de versiones anteriores no son válidas aunque no se repita aquí su refutación.
Sin cambios de parámetros, estrategia, DB, despliegues ni operativa. Evidencias
en `AUDITORIAS/evidencia-tango-7442712561/` y `evidencia-contrauditoria-2026-12-05/`.

## 0. Checklist con evidencia

| requisito | estado | evidencia |
|---|---|---|
| Reproducciones aisladas con propagación de fallos y control negativo | ✅ | §3 — 9 aserciones PASS, control negativo exit=1 |
| Réplica canónica por ciclo sobre órdenes completas reales | ✅ | §4 — 47/47 filas, expectancy réplica −21.2940 vs endpoint −21.2942 |
| SQL ejecutable completo + conjunto saneado | ✅ | §4 y ficheros JSON de evidencia |
| Causa de la divergencia almacenado/canónico demostrada | ✅ | §4.3 — descompuesta ciclo a ciclo |
| Recorrido visual de pestañas principales en lectura | ✅ parcial declarado | §5 — 7/7 pestañas principales; subpestañas de Config verificadas estáticamente, no todas recorridas visualmente |
| Exposición externa verificada | ✅ | §2 — GET externo anónimo 200 con config completa; UI operativa renderizada |
| Inventario campo a campo consolidado | ✅ alcance declarado | §7 — campos de configuración del motor y JSON principales; claves internas de JSON adaptativos heredados catalogadas por grupo, no una fila por clave |
| Procedencia del bundle | ✅ cadena declarada | §6 — SHA-256 completo, tamaño, mtime; build reproducible NO verificado (declarado) |
| Reproducciones React/DOM (P1-03, P1-05, P2-07) | ⚠️ no ejecutadas | §8 — verificación estática integrada; impedimento declarado con capacidad exacta que falta |
| Diseño único con ejemplos, migración y generación 0 | ✅ | §9 |

## 1. Alcance, bases y método

- Código base examinado: `3ae18319b8c0b68c9374241db65f8ef9bdd39a57` (motor que
  corre en staging, verificado byte-idéntico por sha256 en servidor el 2026-12-04).
- Candidato PR #23 (`4bad37e` en el momento de esta entrega): su motor NO corre
  en staging; nada de lo observado en el runtime se atribuye al candidato.
- Datos reales exportados read-only de staging el 2026-12-05 (~19:30 CET):
  `idca-cycles.json` (26.301 B), `idca-orders.json` (26.995 B),
  `idca-metrics.json` (2.672 B) — cohorte fijada: los 47 ciclos cerrados live
  existentes en ese instante. Sin secretos: solo importes, cantidades, fechas,
  estados y motivos; excluidos `raw_exchange_response_json` y notas libres.
- Reproducciones: funciones verbatim extraídas del baseline por `git show`
  (sha256 en evidencia), Node 24.12.0, sin DB ni exchange.

## 2. Seguridad — exposición externa probada (P0)

**Verificado 2026-12-05 ~19:30 CET desde origen externo autorizado (esta
máquina), lectura mínima no sensible, ninguna escritura:**

```
GET http://5.250.184.18:3020/api/institutional-dca/config
→ HTTP 200 en 53 ms, cuerpo JSON con la configuración completa:
{"id":1,"enabled":true,"mode":"live","allocatedCapitalUsd":"2000.00",...}
```

Y la UI operativa completa (`/dca`) se renderiza en navegador externo sin
ninguna autenticación: modo LIVE, capital asignado 2.000 USD, estado de entrada
por par en tiempo real (tick #164), y controles operativos visibles — DISABLED/
SIMULATION/LIVE, Pausar Global, EMERGENCY CLOSE, toggles por par.

Base estática: la cadena `auth` no aparece ni una vez en
`server/routes/institutionalDca.routes.ts` del baseline; no existe middleware de
sesión en `server/`; el comentario de arranque "before DB-auth check" se refiere
a credenciales de base de datos, no a autenticación de usuario (confirmado). El
contenedor publica `0.0.0.0:3020->5000/tcp`. El sondeo externo demuestra que no
hay firewall/proveedor que lo impida: **cualquier origen de Internet puede leer
la configuración y el estado operativo, y — por la misma ausencia de auth en
PATCH y endpoints de control — potencialmente operar el bot**. Las escrituras no
se han probado ni se probarán fuera de harness aislado; no hace falta probarlas
para calificar el riesgo, porque la misma cadena de código sirve ambas.

**Remediación concreta propuesta (no autorizada su implantación):** middleware
de sesión en el registro de rutas IDCA y validación en harness aislado de que
GET/PATCH sin sesión devuelven 401 y con sesión mantienen contrato; alternativa
o complemento de red: bind a loopback + proxy con auth. Antes de implantar,
contrastar las protecciones que ya pudiera incluir el candidato PR #23 para no
crear una solución paralela. Validación: harness con repositorio/motor
sustituidos + repetición del sondeo externo tras el cambio desplegado.

## 3. Reproducciones aisladas — con propagación real de fallos

`repro-runner.mts` (evidencia). Aserciones con `node:assert/strict`: cualquier
fallo termina el proceso con exit≠0. **Control negativo ejecutado:**
`node repro-runner.mts --negative-control` → **exit=1** (aserción
deliberadamente errónea propaga). Camino normal → **exit=0, 9 PASS**:

| aserción | resultado |
|---|---|
| pnl-completo-BTC/USD | PASS — realizedNet=40, source=orders |
| pnl-truncado-defecto-BTC/USD | PASS diagnóstico — 140 + warning dust (defecto, no resultado correcto del producto) |
| pnl-completo-ETH/USD | PASS |
| pnl-truncado-defecto-ETH/USD | PASS diagnóstico |
| confluencia-full-ajusta-flagfalse | PASS — 1.75 con smartAdjustmentEnabled=false |
| confluencia-assisted-no-ajusta-flagfalse | PASS — 2.10 |
| distancia-aditiva-score50/30/70 | PASS ×3 — raw y **appliedDistancePct** 2.6/3.1/2.1, todos los valores finales finitos (proposed/effectiveNextBuyPrice incluidos) |

Diferencias con la entrega anterior, corregidas: configuración completa vía
`parseDynamicDistanceConfig` real con `aggressiveness:50` (el fixture anterior
sin aggressiveness producía NaN en valores finales — defecto del fixture, no del
motor); verificación de valores finales finitos, no solo `components.raw`;
separado el ensayo de confluencia de la distancia; conteo real: **9 aserciones,
no 9/9 de 10 con un fallo oculto**. Los scripts antiguos con el defecto
(repro-pnl/repro-conf-dist/repro-dist2) quedan en
`evidencia-contrauditoria-2026-12-05/` solo como histórico; el runner vigente es
el de `evidencia-tango-7442712561/`.

**Defecto P1-01 confirmado como diagnóstico:** el calculador acepta venta mayor
que compras disponibles como "dust" y el recorte de 500 órdenes infla el
beneficio de 40 a 140. El futuro test de regresión del producto debe exigir 40
o error de calidad explícito, nunca aceptar 140.

## 4. Reconciliación PnL por ciclo — COMPLETA

### 4.1 Método y SQL ejecutable

Exportación read-only 2026-12-05 (psql en `krakenbot-staging-db`, base
`krakenbot_staging`):

```sql
-- ciclos (cohorte fijada por IDs en el JSON exportado):
SELECT c.id, c.pair, c.mode, c.status, c.capital_used_usd, c.capital_reserved_usd,
       c.total_quantity, c.avg_entry_price, c.realized_pnl_usd, c.close_reason,
       c.is_imported, c.is_manual_cycle, c.managed_by, c.source_type, c.base_price,
       c.base_price_type, c.import_snapshot_json, c.total_cost_basis_usd,
       c.estimated_fee_usd, c.closed_at
FROM institutional_dca_cycles c WHERE c.status='closed' AND c.mode='live' ORDER BY c.id;
-- ordenes completas de esos ciclos (sin recorte de 500):
SELECT o.cycle_id, o.side, o.order_type, o.price, o.quantity, o.gross_value_usd,
       o.net_value_usd, o.fees_usd, o.execution_status, o.voided_reason, o.executed_at
FROM institutional_dca_orders o
WHERE o.cycle_id IN (SELECT id FROM institutional_dca_cycles WHERE status='closed' AND mode='live')
ORDER BY o.cycle_id, o.executed_at;
-- cobertura de metricas:
SELECT source_trade_id AS cycle_id, count(*) AS n,
       count(*) FILTER (WHERE mfe_pct IS NOT NULL) AS n_mfe,
       count(*) FILTER (WHERE mae_pct IS NOT NULL) AS n_mae
FROM trade_metrics WHERE strategy_type='IDCA' GROUP BY source_trade_id;
```

`reconcile-cycles.mts` replica exactamente la lógica del endpoint
(routes L1200-1241: mismo mapeo de entrada, misma exclusión
cost_basis_missing/insufficient, misma acumulación) con aserciones que propagan
fallo. Resultado: `ASSERTS-OK`, exit=0.

### 4.2 Agregados reconciliados con el endpoint

| magnitud | réplica aislada | endpoint (publicado antes) | estado |
|---|---|---|---|
| cohorte | 47 cerrados live, 47 incluidos, 0 excluidos | 47 | coincide |
| expectancy | **−21.2940** | −21.2942 | coincide (redondeo de medias ±0.01) |
| winRate | 85.1 (40W/7L) | 85.1 | coincide |
| Σ canónico | **−1000.82** | ≈−1000.83 (expectancy×47) | coincide — y queda demostrado que expectancy×47 **es** la suma canónica, no una aproximación distinta |
| Σ almacenado | **+1870.27** | — | misma captura |
| delta | **−2871.09** | — | descompuesto en §4.3 |
| profit factor | 0.3104 | — | nuevo |

La réplica reproduce el endpoint: el pipeline de cálculo queda verificado de
extremo a extremo sobre datos reales. Las dos cifras NO son de poblaciones
distintas: son la misma cohorte con dos métodos — el almacenado es lo que el
sistema persistió en su momento; el canónico es el recálculo desde órdenes
completas. La divergencia tiene causa demostrada por ciclo:

### 4.3 Causa de la divergencia, descompuesta (delta total −2871.09)

| ciclo | stored | canónico | delta | causa demostrada |
|---|---|---|---|---|
| 15 (importado) | +1198.41 | +44.37 | −1154.04 | stored = **ingresos brutos de venta, no beneficio neto** (artefacto legacy pre-bee8391 documentado en la cabecera del propio calculador) |
| 18 (NO importado — corrección a v0.4) | +1128.01 | +85.01 | −1043.00 | mismo artefacto legacy en ciclo orgánico antiguo: el stored persiste proceeds; el canónico neto correcto es 85.01. Confirma que el artefacto no es exclusivo de importados |
| 52 (importado) | 0.00 | −256.83 | −256.83 | stored 0 observado en fail_safe; causa histórica pendiente |
| 53 (importado) | 0.00 | −309.57 | −309.57 | igual |
| 65 | 0.00 | −120.38 | −120.38 | igual — fail_safe orgánico |
| 68 | 0.00 | −2.48 | −2.48 | igual |
| 22 | −0.71 | +15.62 | +16.33 | stored calculado con costes/cantidades distintos en su momento |
| 24 | +0.65 | −0.46 | −1.11 | menor |
| resto (39 ciclos) | — | — | ≈0.00 | stored == canónico al céntimo |

Suma de la columna delta: −1154.04−1043.00−256.83−309.57−120.38−2.48+16.33−1.11
= **−2871.08** ≈ delta total −2871.09 (redondeo de céntimos). **La divergencia
está completamente explicada**: dos artefactos legacy de proceeds-not-profit
(15 y 18) concentran −2197.04, y cuatro cierres con stored 0 observado aportan −689.26 (tres fail_safe: 52/53/65; el ciclo 68 tiene close_reason `trailing`, no fail_safe — corregido; «stored nunca escrito» no está acreditado: la redacción correcta es «stored 0 observado; causa histórica de persistencia pendiente»). Correcciones a v0.4 integradas: el ciclo 18 tiene
`is_imported=false` (mi ejemplo anterior era erróneo en la etiqueta, no en la
cifra); importados y manual_close son dimensiones solapables — el ciclo 17 es
ambas cosas; los conteos correctos de la cohorte son: 9 con `is_imported=true`,
1 con close_reason `manual_close` (que es el propio 17, también importado),
38 orgánicos ni importados ni manuales.

### 4.4 Tabla por ciclo completa

Las 47 filas (id, pair, imported, manual, close_reason, stored, canónico sin
redondeo prematuro, delta, pnlSource, warnings, nOrders, nMetrics, incluido)
están en `evidencia-tango-7442712561/reconciliacion-por-ciclo.json` generado por
el propio script, más la salida de consola en `reconciliacion-output.txt`.
Hechos adicionales de la tabla: pnlSource `orders` en 44 ciclos,
`imported_persisted_pnl` en 2 (17 y 26 — ambos con delta 0, persistido fiable),
`orders_cycle_capital` en 1 (21), `orders` con warnings en varios; presencia de métricas nula en ciclos ≤51; los ciclos 52 y 53 tienen una única muestra cada uno (n_mfe=1, n_mae=1 — presencia, no cobertura del recorrido); cobertura real solo desde el 54 (nMetrics 19-1631):
**la muestra MFE/MAE cubre solo 16 de 47 ciclos cerrados live** y ninguno de los
antiguos — las métricas empezaron a registrarse tarde. Ningún ciclo excluido en
esta cohorte; si la cohorte cambia (nuevos cierres), las consultas de §4.1 con
IDs/timestamp fijados la distinguen.

## 5. Recorrido visual en lectura — matriz de superficies

Recorrido visual ejecutado 2026-12-05 ~19:32 CET en navegador externo contra el
servidor real, **solo lectura**: navegación por pestañas y observación; ningún
control mutable tocado (los sliders guardan durante el arrastre — no se
arrastró ninguno). Capturas en la conversación de la sesión; descripción y
estado abajo. La interacción mutable queda para montaje aislado (§8).

| # | superficie | visual | evidencia observada |
|---|---|---|---|
| 1 | Barra común | ✅ recorrida | IDCA ON activo; DISABLED/SIMULATION/LIVE con LIVE seleccionado; Pausar Global y EMERGENCY CLOSE visibles y presumiblemente operativos sin auth; BTC/USD y ETH/USD «Activo»; tick #164 en vivo |
| 2 | Panel | ✅ recorrida | capital asignado 2.000 USD, capital usado 550.18, estado de entrada por par: BTC 43.597 confianza 69(C) rango neutro ATR 3.28% caída 3.89% requerido 3.39% «Vigilar rebote»; ETH 1.326,21 caída 18.30% requerido 3.45%; V/C/R/D/M visibles; avisos high volatility warn + falta confirmación de rebote |
| 3 | Ciclos abiertos | ✅ recorrida | filtros Todos/Activos/Cerrados/Todos modos visibles y operativos en la barra |
| 4 | Configuración | ✅ recorrida (pestaña principal) | aviso Sprint 2C: «La Entrada Dinámica Inteligente solo manda si se activa explícitamente por par desde Resumen/Modo» — coherente con la bifurcación del resolver; subpestañas verificadas estáticamente (abajo), no todas recorridas visualmente — declarado |
| 5 | Hybrid/Grid | ✅ recorrida | «Módulo desactivado. El bot IDCA funciona exactamente como siempre. Activa Observador…» — el panel distingue off/observer en UI |
| 6 | Historial | ✅ recorrida | subpestañas Ciclos/Órdenes y botón CSV visible a nivel superior con independencia de la subvista — consistente con P2-09 (CSV siempre exporta orders) |
| 7 | Alertas | ✅ recorrida | pestaña accesible y renderiza |
| 8 | Ayuda | ✅ recorrida | subpestañas Guía de uso / Leyenda visibles |

Estados estáticos integrados de la revisión anterior (sin reclamar reproducción
visual): errores de fetch renderizados como estado normal en varias superficies
(P2-10); doble modal de cierre y TimeStop (P2-07, duplicación de overlay
demostrada estáticamente en CycleDetailRow L4100/L4228 y L4173/L4301); preview
de salida con fee fijo 0.0009 (P2-08); `parseFloat(feeTakerPct)||0.09`
convierte 0 válido en 0.09 (P2-08, aritmética trivialmente verificable);
TelegramIdcaTab consulta `/api/idca/config`, prefijo inexistente (P2-11);
estado de formulario no resincronizado por par + doble PATCH (P1-03, flujo de
código confirmado en SalidasTab/AvanzadoTab/EntradasTab); escritura de JSON
completos sin versión (P1-05); Trailing Buy oculta el blocker en inactive
(P2-06); Hybrid selecciona una sola fila sin identificar par/instante y el
preset escribe config (P2-12); `/config/effective` no resuelve el modo dinámico
real (P1-04).

## 6. Procedencia del bundle servido

- **SHA-256 completo**: `7a68b445ae4a85d89aced5a786dc72bd8bb4fe731b8a53aa5b6c23ffaab74f8d`
- Ruta en contenedor: `/app/dist/public/assets/index-VE1S09VX.js`, 2.394.963 B,
  mtime `2026-12-04 20:30` (coincide con la ventana del rebuild de la
  intervención de staging autorizada ese día, evidencia en
  `deploy/orion/evidencia-staging/` del repo orion-dev).
- `index.html` referencia exactamente ese asset y `index-BT6c5hPY.css`.
- El contenedor no contiene fichero de commit git ni metadatos de build.
- **Declarado honestamente**: el build no es reproducible-verificado (no se
  reconstruyó localmente para comparar hashes; vite no garantiza builds
  bit-reproducibles entre entornos de todas formas). La cadena de procedencia
  es: intervención autorizada documentada + mtime coherente + ausencia de
  cambios posteriores en el árbol de dist. No se afirma igualdad con ninguna
  fuente concreta más allá de esa cadena.

## 7. Hechos del motor corregidos e inventario consolidado

### 7.1 Hechos verificados del motor (baseline)

1. **Distancia de entrada**: `resolveIdcaRequiredDistance` bifurca por modo —
   assisted → sliders; dynamic_intelligent_entry → distancia dinámica computada
   con sliders como fallback si `ddResult.blocked`; safety/recovery tienen rama
   propia. `minDipPct` **no** gobierna la distancia inicial: su consumo real es
   el Trailing Buy nivel 1 y un log.
2. **Confluencia full SÍ ajusta distancia aunque `smartAdjustmentEnabled=false`**
   (reproducido §3): el flag solo desactiva el ajuste asistido; la rama full
   llama `computeDynamicWithConfidence` independientemente y el motor la escoge
   para dynamic_intelligent_entry reasignando la distancia. La confluencia no es
   «solo un gate».
3. **Fórmula de distancia dinámica aditiva** (reproducida §3):
   `raw = max(feeFloor, atr×mult + régimen{+1.0 si score<40, +0.5 si <60} +
   presiónCiclo{+0.6/+0.3} + exposición{+1.0/+0.5} + saludDatos{+0.5})`; el
   ±20% pertenece al factor de agresividad, no al régimen.
4. **Legacy safety NO ignorado**: `checkSafetyBuy` depende de `safetyOrdersJson`
   para máximo (`safetyOrders.length+1`), existencia de nivel y pesos;
   `maxSafetyOrders` no gobierna ese guard. No eliminar el JSON como inerte.
5. **Drawdown**: el guard es `maxModuleDrawdownPct` (IdcaEngine L4507,
   schema L1109) — corrección a v0.4, que lo atribuyó erróneamente a
   `maxTotalLossPct`.
6. **Capital**: `capitalForCycle = allocatedCapital × maxAssetExposurePct/100`
   (L2072-2074). Config real en staging: allocated=2000, maxAsset=80 →
   capitalForCycle=1600.
7. **Protección→trailing**: dependencia de estado (el trailing puede retrasarse
   hasta que la protección se arme), no imposibilidad. La regla trailing≥protección
   es propuesta de diseño, no descripción del runtime.
8. **Propagación retroactiva**: `upsertAssetConfig` propaga trailingMarginPct a
   ciclos trailing_active; `evaluatePair` relee la config cada tick — los ciclos
   abiertos NO conservan un snapshot completo de apertura.

### 7.2 Inventario consolidado (schema defaults / consumidor server / destino)

Defaults de `shared/schema.ts` baseline; consumidor verificado por grep sobre
`server/` en baseline prístino.

| campo | default schema | consumidor server | destino propuesto |
|---|---|---|---|
| allocatedCapitalUsd | 1000.00 | capitalForCycle + drawdown | conservar (panel simple: capital) |
| protectPrincipal | true | **ninguno** | retirar o implementar con semántica definida — hoy es config sin efecto |
| reinvestMode | 'none' | **ninguno** | igual — sin efecto en motor |
| maxModuleExposurePct | 80.00 | guards de exposición de módulo | conservar con semántica única explicada |
| maxAssetExposurePct | 50.00 | capitalForCycle | conservar; migración §9.3 |
| maxModuleDrawdownPct | 15.00 | checkModuleDrawdown | conservar — límite independiente de exposición |
| maxCombinedBtcExposurePct / EthExposurePct | 40.00 / 30.00 | **ninguno** | implementar o retirar — hoy sin efecto |
| minDipPct | — | TB-L1 + log (no distancia inicial) | renombrar/re-etiquetar en UI como parámetro de trailing buy, no «mínimo de compra» |
| maxSafetyOrders | — | no gobierna checkSafetyBuy | alinear UI con el guard real o eliminar el control visible |
| safetyOrdersJson | — | checkSafetyBuy (máximo, niveles, pesos) | conservar — efectivo |
| executionFeesJson (makerFeePct/takerFeePct) | null | resolveFeePct L900-901/L4565 | conservar; corregir `parseFloat||0.09` que convierte 0 en 0.09 |
| dynamicTpConfigJson | objeto completo (L1106-1120) | cálculo de TP | derivar en avanzado lectura; overrides auditados |
| plusConfigJson / recoveryConfigJson | objetos completos, enabled:false | ramas plus/recovery del motor | conservar agrupados; máximo safety interno sin efecto documentado |
| dynamicReboundConfigJson | — | solo modo dynamic_intelligent_entry | derivado visible en su contexto |
| entryUiJson / sliders | — | resolver rama assisted / fallback | perfil determinista los deriva (§9) |
| learningV2Json / learning_auto_apply | enabled:false, minSamples:300 | sin consumidor efectivo en motor (autoapply no implementado) | etiquetar como infraestructura inerte o retirar; NO conectar al 45/100 |
| idcaDynamicAnchorEnabled / FallbackToLegacy / EmergencyDisable | true/true/false | anchors dinámicos | conservar flags con semántica visible |

Campos JSON adaptativos heredados (Entradas/Salidas/Ejecución/Avanzado):
catalogados por grupo en la revisión de superficies; su destino común es
avanzado de solo lectura salvo override expreso. No se les asigna consumidor
inventado; los que no tienen consumidor demostrado se marcan como sin efecto.

## 8. Reproducciones React/DOM — impedimento declarado con precisión

No ejecutadas en esta entrega. Lo que falta exactamente: un harness de montaje
React con jsdom + testing-library (no instalado en el árbol de auditoría;
instalar toolchain nuevo para montar componentes de 6.000 líneas con sus
dependencias de contexto/query es una tarea de preparación de entorno de
testing que excede esta pasada). No es un problema de permisos: es capacidad de
la entrega. Verificación estática integrada en §5 con líneas exactas. Lo que sí
se ejecutó: la aritmética de P2-08 y la duplicación estática de P2-07 están
verificadas en código; P1-03/P1-05 quedan como flujo de código confirmado sin
reproducción funcional — declarado, no oculto.

## 9. Diseño único de simplificación

### 9.1 Navegación y superficies

Cinco destinos: **Panel, Posiciones, Historial, Configuración, Diagnóstico**.
Alertas con acceso directo al subapartado correcto (se corrige `/api/idca/config`
inexistente); Ayuda reescrita contra la UI real; Hybrid/Grid dentro de
Diagnóstico identificado por par e instante; legacy Simulación/Eventos: acceso
explícito o retirada, no huérfanos. Distancia dinámica editable en un único
lugar. Errores de datos nunca renderizados como estado normal: carga/vacío/
error/permiso/stale distinguibles en cada superficie.

### 9.2 Contrato de configuración efectiva

Endpoint backend que resuelve por par y modo lo que el motor aplicaría: rama del
resolver, distancia efectiva con desglose aditivo de penalizaciones, clamps,
procedencia de cada valor. El frontend muestra; no recalcula. Requisito previo:
autenticación (§2).

### 9.3 Migración conservadora de capital — tabla antes/después con la config real

Config real staging: allocated=2000, maxAssetExposure=80 → capitalForCycle=
1600 por par. Guard antiguo: uso comparado contra 80% de la reserva del ciclo;
la equivalencia no es automática (ejemplo verificado: allocated=1000/maxAsset=80
→ umbral efectivo 640 en el guard antiguo vs 800 si se aplica 80% directo del
módulo). Regla de migración: para cada par, reproducir el umbral efectivo
actual o el más restrictivo; nunca elevarlo; documentar diferencias. Tabla
concreta a generar en la implementación con los ciclos abiertos de ese momento.

### 9.4 Calidad de datos antes que adaptación

Pipeline único de PnL por ciclo con órdenes completas (sin recorte de 500);
dust solo si sellQty ≤ buyQty + tolerancia; el fixture 40-vs-140 como test de
regresión que exige 40 o error de calidad. Tabla por ciclo visible con stored/
canónico/fuente/inclusión — la de §4 es el primer ejemplar real. Poblaciones
separadas: REAL/SIM, importado/manual/orgánico. Score y expectancy no alimentan
autoajuste hasta cobertura MFE/MAE suficiente (hoy 16/47). El artefacto legacy
proceeds-not-profit (ciclos 15, 18) se corrige en datos o se excluye
etiquetado — no se mezcla en agregados.

### 9.5 Escritura de configuración

Operación única versionada por campo; validación server de rango/unidad/tipo y
reglas cruzadas (trailing ≥ protección como regla nueva); sin guardado en
arrastre; payload contractual por campo; estado de formulario por par con
protección de formulario sucio; alcance explícito nuevos/abiertos/global con la
propagación retroactiva visible al usuario; prohibido `parseFloat(x)||default`
donde 0 es válido.

### 9.6 Ejemplos sintéticos BTC/ETH (ilustrativos, no datos de mercado)

Escenario sintético BTC: allocated 2000, maxAsset 80 → presupuesto par 1600 — el guard compara uso contra 80% de la reserva de 1600, umbral 1280 en ese guard, no 1600 ni capacidad total ejecutable;
perfil equilibrado → distancia base 2.1% (ilustrativa); score 50 → penalización +0.5 →
distancia efectiva 2.6% mostrada con desglose «base 2.1 + régimen 0.5»; el
usuario ve qué compra espera el bot y por qué. ETH: mismo presupuesto; perfil
dinámico → rama full con confianza, distancia resultante mostrada con
procedencia «dinámico/full» y fallback declarado si datos insuficientes. Los
ejemplos operativos concretos se generan con el contrato de §9.2 en sombra.

### 9.7 Adaptación inteligente y generación 0

Perfil determinista versionado en sombra primero (misma entrada, ambas salidas
registradas, cero efecto); promoción con cohortes comparables y reversión.
Autoaprendizaje estadístico descartado en el horizonte del rediseño (muestra
heterogénea demostrada en §4). Generación 0: los abiertos conviven con el motor
actual hasta cerrar, sin inventar configuración histórica; controles de riesgo
de abiertos operativos durante la convivencia, con modal único por acción.

## 10. Pendientes declarados (referenciados)

| pendiente | referencia |
|---|---|
| Reproducción funcional React de P1-03/P1-05/P2-07 | §8 — impedimento: harness de montaje no preparado; verificación estática en §5 |
| Recorrido visual de subpestañas de Configuración | §5 fila 4 — principal recorrida; subpestañas verificadas estáticamente |
| Build reproducible del bundle | §6 — cadena de procedencia documentada; igualdad bit a bit no verificable por naturaleza de vite |
| Contraste de protecciones candidatas de PR #23 para la remediación de auth | §2 — requerido antes de implantar |
| Tabla antes/después con ciclos abiertos del momento de implementar | §9.3 — pertenece a la implementación, no a esta auditoría |

Nada de lo anterior se declara cerrado. La auditoría cubre lo ordenado con los
límites explícitos de esta tabla.

---

## 11. Actualización v1.1 — TANGO 7445186145 integrada (2026-12-05)

### 11.1 Réplica exacta del endpoint vs corrección contable — distinción cerrada

`repro-contrato-camel.mts` (verbatim de la reproducción preparada por la revisión,
ejecutada sobre los JSON publicados; exit=0, ASSERTS-OK) demuestra la diferencia
de contrato: el endpoint recibe objetos Drizzle en **camelCase** y el calculador
no reconoce `grossValueUsd/netValueUsd` — solo las variantes snake y
`valueUsd/value_usd` — así que reconstruye importes por precio×cantidad. Mi
réplica anterior alimentaba snake_case: reproducía el calculador pero no el
contrato exacto del endpoint.

| variante | Σ PnL | expectancy (fórmula exacta endpoint, avgWin/avgLoss redondeados a 4 y ponderados) | W/L | ciclo 24 |
|---|---:|---:|---|---:|
| snake_case (réplica anterior) | −1000.8167301679858 | −21.2939 | 40/7 | −0.4642 |
| **camelCase (endpoint real)** | **−1000.8249069511497** | **−21.2942 — coincidencia exacta** | 40/7 | **−0.4626** |
| camelCase sin phantom_voided (**diagnóstico, no corrección certificada**) | −999.7102835560003 | −21.2704 | 41/6 | **+0.6520** |

La expectativa −21.2942 del endpoint queda reproducida **exactamente** con el
mapeo real de campos y la fórmula de redondeo del endpoint (routes L1241-1257);
la diferencia anterior no era «redondeo de medias» genérico sino contrato de
campos, como demostró la revisión.

### 11.2 Hallazgo P1 confirmado — compra anulada incluida en el cálculo

Ciclo 24: orden de compra de 834.40 USD / 0.01085742 BTC con
`execution_status=phantom_voided` (no ejecutada por saldo insuficiente) presente
en la exportación. El baseline `getOrdersByCycle` devuelve todas las filas; el
calculador normaliza perdiendo el estado y el filtro `!o.status ||
o.status==="filled"` nunca excluye la anulada. Efecto medido: ciclo 24 pasa de
−0.4626 (con la anulada) a +0.6520 (sin ella) — **cambia de pérdida a ganancia**
y el agregado de 40W/7L a 41W/6L. Consecuencia exacta: reproducir el endpoint
demuestra su comportamiento, **no la corrección contable**; el −999.71 del
diagnóstico no es un PnL definitivo alternativo (falta validar calidad del resto
de ejecuciones, lotes y costes). El defecto permanece también en el candidato
b4f998e. Política de elegibilidad diseñada en §11.5.

### 11.3 Contraste de autenticación candidata — incorporado de la revisión

PR #23 ya incorpora enforcement authV2: `createAuthV2Enforcement` registrado
antes de las rutas IDCA (server/routes.ts L108 vs L208), sesión Bearer con 401
sin sesión, CSRF en escrituras, política GET config=`idca:control`,
PATCH=admin. Cuatro comprobaciones aisladas de la revisión: PASS. El 200 externo
documentado en §2 corresponde al **motor antiguo desplegado**, no al candidato.
La remediación debe reutilizar ese diseño (dependencias, clientes web/BFF,
store/bootstrap/roles, reversión), no implantar otro middleware paralelo.

### 11.4 Harness React/DOM — preparado y operativo, con reproducción DOM del patrón P1-03

Harness aislado preparado: `@testing-library/react@16.1.0` + `jsdom@25.0.1`
instalados con `--no-save` (package.json intacto), `vitest.harness.config.ts`
propio en la evidencia, **red bloqueada** (fetch lanza). Ejecución:
**3/3 PASS exit=0** (`smoke.test.jsx`):
1. montaje y estado local;
2. **P1-03 reproducido en DOM real**: el patrón `useState(props)` sin key por
   par NO resincroniza al cambiar la config BTC→ETH y el guardado envía el valor
   del par anterior (4.0 de BTC estando en el formulario ETH de 5.5);
3. bloqueo de red verificado.

Precisión honesta: el componente montado es un componente mínimo que sigue
**exactamente el patrón** de `SalidasTab`/`AvanzadoTab` (useState inicializado
desde assetConfig sin resincronizar), no el componente real — montar
`SalidasTab` real exige sustituir su cadena de hooks `useIdca*`/query-client;
la cadena de evidencia es: patrón reproducido en DOM + uso del patrón verificado
estáticamente en los componentes reales con líneas exactas. Pendiente declarado:
montaje de los componentes reales con hooks sustituidos, concurrencia con
latencias controladas y doble modal en DOM.

### 11.5 Diseño — política de elegibilidad de órdenes y rectificaciones

**Elegibilidad por estado con evidencia de ejecución** (diseño, no implantado):
`phantom_voided` y cualquier anulada/voided fuera del cálculo;
pendientes/inciertas (`needs_verification`, sin `executed_at`) no equivalen a
fills — excluidas con etiqueta; filas legacy sin execution_status requieren
tratamiento explícito por evidencia de ejecución (exchange_order_id,
reconciled_at), no un filtro simplista «solo filled» que borre
reconciliadas/legacy válidas. La tabla por ciclo debe mostrar el conteo de
órdenes excluidas y motivo.

Rectificaciones aplicadas al cuerpo del informe: defaults schema correctos
maxModuleExposurePct **80** / maxAssetExposurePct **50** / maxModuleDrawdownPct
**15** (distinguidos de seeds/parsers y de la configuración efectiva del
usuario: allocated 2000, maxAsset 80 en staging); fuentes 44+2+1=47; ciclo 68
close_reason `trailing`; «stored 0 observado, causa pendiente» en vez de
«nunca escrito»; ciclos 52/53 con una muestra cada uno (presencia ≠ cobertura);
ejemplo BTC 2.1+0.5=**2.6**; umbral del guard **1280** para la reserva 1600.

### 11.6 Navegación complementaria ejecutada

Segunda pasada visual read-only (2026-12-05 ~21:59 CET, tick #180): Config →
General renderiza sliders Min Dip BTC 2.5% / ETH 2.5% con el texto «Porcentaje
mínimo que debe caer BTC antes de que el sistema estudie una compra» —
**confirmado visualmente P1-04**: se presenta como regla general de compra pese
a no gobernar la distancia inicial. Config → Compras accesible con subsección
Safety Buys presente. ETH pasó a «No entrar» confianza 43 en vivo — el panel
muestra decisión por par en tiempo real. Resto de subpestañas (Plus/Recovery,
Distancia Dinámica, Ancla/VWAP) y superficies legacy: verificadas estáticamente;
su recorrido visual queda declarado pendiente, no oculto.

### 11.7 Pendientes actualizados

| pendiente | estado |
|---|---|
| Montaje de componentes reales (SalidasTab/AvanzadoTab/EntradasTab) con hooks sustituidos | harness preparado; montaje real pendiente — patrón ya reproducido en DOM |
| Concurrencia con latencias controladas (P1-05) y doble modal en DOM (P2-07) | pendiente en harness ya operativo |
| Recorrido visual de subpestañas Plus/Recovery/Distancia/Ancla y legacy | pendiente declarado |
| Correspondencia bundle↔fuente por manifest/log de build o comparación controlada | pendiente; vite no la hace imposible — aceptado el reproche, sin afirmar verificación no hecha |
| Tabla de migración con los abiertos del momento | pertenece a implementación; fórmula y ejemplo numérico ya en §9.3 |
