# Auditoría IDCA web original — simplificación y adaptación inteligente

**Versión 0.2** (2026-12-04). Orden: #22 comentario 7424500679, revisión 7431950061
integrada. Continúa desde el checkpoint `378b5a0` sin rehacer lo verificado.
Sin cambios de parámetros, operativa, despliegues ni APK. Solo lectura de código y
consultas de solo lectura a la base de staging.

## 0. Checklist de la orden

| requisito | estado |
|---|---|
| Último plan auditado con estados por cambio | ✅ §1 |
| Inventario UI→API→persistencia→decisión para todos los parámetros | ✅ §3 (matriz) |
| Duplicados / sin efecto / solapados / overrides con evidencia | ✅ §4 |
| Trazas compra inicial/adicional/plus/recovery/salida del runtime | ✅ §5 |
| Corrección: MFE/MAE histórico — trazar trackers, no concluir por tabla vacía | ✅ §6.1 |
| Corrección: autoapply — auditar consumidores, no solo el endpoint | ✅ §6.2 |
| Corrección: seis servicios — grafo de llamadas y precedencia, no contar archivos | ✅ §6.3 |
| Corrección: evidencias fechadas para UI servida / fórmula / hash | ✅ §1, §7 |
| Corrección: sesgo de cerrados como limitación del indicador | ✅ §2.3 |
| Propuesta: límites humanos + un solo cálculo adaptativo | ✅ §8 |
| Autoajuste: objetivo, validación, límites, reversión | ✅ §9 |
| Tabla eliminar/fusionar/calcular/conservar + plan único + pruebas | ✅ §10 |
| Ejemplos BTC/ETH sintéticos identificados | ✅ §11 |

## 1. Estados del último plan (corregido: evidencias fechadas)

| cambio | estado | evidencia fechada |
|---|---|---|
| Motor IDCA en staging | **runtime = motor antiguo 3ae1831** | sha256 `dd135b0d992c…605e` leído en `/opt/krakenbot-staging` por SSH solo lectura el 2026-12-04; byte-idéntico al baseline de simulación |
| Lector ORIÓN selectivo + BFF + migración 098 | **desplegado y verificado** (intervención autorizada) | `deploy/orion/evidencia-staging/`, comentarios 7423628622/7423629298 |
| Escritores IDCA (observaciones, entry_source, contexto de venta) | **port construido, NO desplegado**; plan publicado pendiente de autorización | `deploy/orion/escritores-idca/PLAN_ESCRITORES_IDCA.md`, commit `e2008ee` (PR #25) |
| PR #23 completo (motor nuevo WP8–WP22) | **publicado en borrador, NO desplegado** | HEAD `4b983cb`; `git log` local/remoto coinciden |
| UI web original | servida por la app de staging; el bundle web NO fue hasheado — la igualdad de fórmula UI/runtime se acredita por lectura de código del mismo árbol 3ae1831, no por hash del bundle | lectura del árbol 2026-12-04 |

**Aclaración de la revisión**: la lectura histórica del hash del motor prueba la
identidad del motor, no del bundle web servido. La fórmula del score se verificó
en el candidato PR #23; en el runtime 3ae1831 la misma lógica existe (el lector y
el motor no fueron tocados por el delta desplegado), pero no se reprodujo contra la
respuesta autenticada del endpoint — queda como pendiente de reproducción (§7).

## 2. Metrics V2, score y autoafinación (corregido)

### 2.1 Trackers de métricas — verificado en el motor BASE 3ae1831

El motor antiguo **ya define** `emitIdcaMetric` → `tradeMetricsTracker.onIdcaSample`
(IdcaEngine.ts ~99–110) y `emitIdcaSnapshot` → `tradeSnapshotService.onIdcaEvent`
(~57–97). No es código muerto: `manageCycle` llama a `emitIdcaMetric` en cada tick
(~2510) y el scheduler de `TradeMetricsTracker` arranca en `server/routes.ts:1966`.

**Cobertura efectiva medida en staging (solo lectura, 2026-12-04)**:

| tabla | filas | detalle |
|---|---|---|
| `trade_metrics` (strategy_type='IDCA') | **5570** | REAL 5299 / SIMULATION 271; **19 ciclos distintos** con muestras |
| `trade_snapshots` | 135 | eventos de ciclo |
| `idca_cycle_observations` | **0** | escritor no desplegado (correcto) |

- Cobertura parcial: 19 ciclos con muestras frente a 47 cerrados live + 1 activo —
  el tracker muestrea cada tick de `manageCycle`, así que la cobertura refleja
  desde cuándo corre el scheduler y qué ciclos estuvieron activos.
- **Comparabilidad**: `onIdcaSample` recibe `entryPrice = avgEntryPrice` del ciclo.
  Tras una recomprac, el promedio cambia pero `highPriceSeen`/`lowPriceSeen` del
  estado persisten → `mfePct = (highPriceSeen − entryPrice)/entryPrice` mezcla
  bases temporales distintas. Métrica útil como tendencia, **no comparable entre
  ciclos con distinto número de recompras** sin revisar esa definición.
- No se afirma que existan registros solo porque existe código: los números de
  arriba son la consulta real a la base.

### 2.2 Score del panel (verificado textualmente, candidato y runtime)

Fórmula en `server/routes/institutionalDca.routes.ts` ~1267–1284: base 50;
winRate ≥70 +15 / ≥55 +8 / <40 −12; profitFactor ≥2 +15 / ≥1.5 +10 / ≥1 +4 / <1 −15;
expectancy >$2 +10 / >0 +5 / <0 −10; totalCycles <5 −10 / ≥20 +5; acotado 0–100.
`strategyStatus` son bandas fijas; `strategyRiskLevel` se deriva del mismo score.

**Defectos sustentados (como limitaciones del indicador, no como prueba de
comportamiento del bot)**:
1. Expectancy en USD sin normalizar por capital asignado.
2. El no realizado se calcula y se muestra pero no entra en el score → el
   indicador premia cerrar ganadores y puede ocultar perdedores abiertos.
   Es una limitación del indicador, no evidencia de que el bot retenga pérdidas.
3. `totalCycles = wins + losses`: los empates (PnL=0) no cuentan en el
   denominador. En staging hay **6 ciclos cerrados con realized_pnl_usd=0**.
4. Importados/manuales se mezclan si el PnL es calculable: en staging,
   **9 de 49 ciclos cerrados** son importados o manuales (8 imported+manual,
   1 imported no manual) — ~18% de la muestra no nació de la configuración.
5. «Muestra estadística suficiente» se anuncia con ≥20 ciclos.
6. El score no descompone por parámetro: no dice qué slider mejorar.

### 2.3 Los «45 ciclos / 45 puntos» del runtime

Datos reales (2026-12-04): **47 ciclos cerrados live** (BTC 24 + ETH 23), 2 cerrados
sim, 1 activo live. Hipótesis plausible: 47 − 2 no calculables = 45. **No
reproducido** contra el endpoint autenticado; el «45/100» histórico puede
corresponder a un snapshot temporal anterior. Se distingue reproducción
histórica de cálculo actual; la reproducción queda como validación pendiente
con sesión autenticada.

### 2.4 Autoafinación — infraestructura presente, NO efectiva ni conectada

Corregido tras la revisión: no basta el endpoint `/autoapply`. Auditoría de
consumidores:

- `learning_auto_apply` y `learning_window_cycles` (columnas de
  `institutional_dca_config`): **ningún consumidor en el motor** — solo
  schema + storage. Infraestructura presente, no conectada.
- `strategy_profiles`: **2 filas** en staging; `tuning_proposals`: **0 filas** —
  nadie ha creado nunca una propuesta.
- `autotuning.routes.ts` está montado (`server/routes.ts:1919-1920`) con CRUD de
  perfiles/propuestas/aprobación/rollback, pero **aprobar solo cambia el estado
  de la propuesta** y rollback solo el de un perfil: **ningún código aplica una
  propuesta a la configuración IDCA**. No hay job, ni conexión al motor, ni
  escritor efectivo.
- `GET /autoapply` devuelve constantes `enabled:false, minSamples:300`.

Conclusión: existe infraestructura CRUD completa y **cero autooptimización
operativa**. El 300 no está justificado para IDCA.

## 3. Matriz de parámetros (UI → API → persistencia → consumidor)

Escritura: `PATCH /api/idca/config` (config global) y
`PATCH /api/idca/asset-configs/:pair` (por par), ambos sin validación de rango
server-side visible en las rutas (los sliders imponen rango en cliente).

### 3.1 Capital y exposición (config global)

| control UI | clave | unidad | rango UI | consumidor |
|---|---|---|---|---|
| Capital máximo | `allocated_capital_usd` | USD | input | `checkEntry` (capitalForCycle), límites de exposición |
| Exposición máx. módulo | `max_module_exposure_pct` | % | slider | guardia de exposición en entrada |
| Exposición máx. por asset | `max_asset_exposure_pct` | % | slider | idem por par |
| Drawdown máx. módulo | `max_module_drawdown_pct` | % | slider | `block_on_breakdown` |
| (sin control visible en esta pasada) | `max_combined_btc/eth_exposure_pct` | % | — | guardia combinada BTC/ETH |
| (sin control visible) | `protect_principal`, `reinvest_mode` | bool/enum | — | contabilidad |

### 3.2 Entrada (por par + sliders globales)

| control UI | clave | unidad | rango/default | consumidor |
|---|---|---|---|---|
| Min Dip BTC/ETH | `min_dip_pct` | % | slider | `performEntryCheck` (minDip base) |
| Rebote mín. BTC/ETH | `rebound_min_pct` | % | slider, def 0.30 | confirmación de rebote |
| Entrada (modo) | `entry_mode` | enum | assisted/dynamic_intelligent_entry | perfil de confluencia |
| Patience/Rebound/Quality/Size | `entryUiJson.*` | 0–100 | sliders | `getEffectiveEntryConfig` → minDipPct/reboundPct/overshoot/tamaño |
| smartAdjustment | `entryUiJson.smartAdjustmentEnabled` | bool | switch | **Sprint 1b: default false, diagnóstico** |
| Modo dinámico distancia | `dynamic_distance_config_json.mode` | manual/dynamic_hybrid | select | `parseDynamicDistanceConfig` → `resolveIdcaRequiredDistance` |
| Agresividad/ATR/min/max dist/fee floor | `dynamic_distance_config_json.*` | %, ×, % | 0–100 / 0.2–3 / 0.3–3 / 3–25 / 0.30–2.0 | clamps de distancia dinámica |
| Flags presión/regimen | `useCyclePressure/useDataHealthPenalty/useExposurePenalty/useMarketRegime` | bool | switches | ajustes del resolver dinámico |
| Trailing Buy L1 | `trailing_buy_level_1_config_json` | json | — | `TrailingBuyManager` (rebote, umbrales) |
| VWAP | `vwap_enabled`, `vwap_dynamic_safety_enabled` | bool | switches | ancla y seguridad dinámica |

### 3.3 Compras adicionales (safety)

| control UI | clave | unidad | default | consumidor |
|---|---|---|---|---|
| Max Safety Orders BTC/ETH | `max_safety_orders` | count | slider | `manageCycle` → checkSafetyOrders |
| (json) | `safety_orders_json` | json | — | escalera legacy (ignorada si Ladder ATRP activo) |
| (json) | `ladder_atrp_enabled` + `ladder_atrp_config_json` | bool/json | — | `IdcaLadderAtrpService` (distancias ATRP) |

### 3.4 Plus y Recovery (json de config global)

Plus (`plusConfigJson`, ~12 controles visibles): `activationExtraDipPct` (def 4.0%),
`maxPlusEntries` (3), `capitalAllocationPct` (15%), `maxPlusCyclesPerMain` (2),
`cooldownMinutesBetweenBuys` (60), `maxExposurePctPerAsset` (20%),
`baseTpPctBtc/Eth` (4.0/4.5%), `trailingPctBtc/Eth` (1.0/1.2%),
`entryDipSteps`, `entrySizingMode`, `requireMainExhausted`, `requireReboundConfirmation`.

Recovery (`recoveryConfigJson`, ~12 controles): `activationDrawdownPct` (25%),
`minMarketScoreForRecovery` (40), `cooldownMinutesAfterMainBuy` (120),
`cooldownMinutesBetweenRecovery` (360), `capitalAllocationPct` (10%),
`maxRecoveryCapitalUsd` (500), `maxRecoveryCyclesPerMain` (1),
`maxTotalCyclesPerPair` (3), `maxPairExposurePct` (40%), `maxRecoveryEntries` (2),
`recoveryTpPctBtc/Eth` (2.5/3.0%), `recoveryTrailingPctBtc/Eth` (0.8/1.0%),
`maxRecoveryDurationHours` (168).

### 3.5 Salidas y protección (por par)

| control UI | clave | unidad | consumidor |
|---|---|---|---|
| Activación protección | `protection_activation_pct` | % | activación BE/trailing |
| Buffer neto BE | `be_net_buffer_pct` | % | `executeBreakevenExit` |
| Activación trailing | `trailing_activation_pct` | % | `handleTrailingState` |
| Margen trailing | `trailing_margin_pct` | % | trailing exit |
| TP fijo | `take_profit_pct` / `dynamic_take_profit` | % / flag | `handleTpArmedState` |
| TP parcial | `partial_take_profit_pct` | % | venta parcial |
| BE | `breakeven_enabled` | bool | breakeven exit |
| Reducción TP por compra Main/Plus | `dynamicTpConfigJson.reductionPerExtraBuy*` | % | TP dinámico |
| Rebote débil/fuerte, alta/baja vol Main/Plus | `dynamicTpConfigJson.*` (8) | % | ajustes TP dinámico |
| TP min/max BTC/ETH Main y Plus | `dynamicTpConfigJson.*TpPct*` (8) | % | clamps TP dinámico |
| Min/Max trailing BTC/ETH | `min/max_trailing_pct_btc/eth` (4, global) | % | clamps trailing |
| Min/Max TP BTC/ETH | `min/max_tp_pct_btc/eth` (4, global) | % | clamps TP |

### 3.6 Motores adaptativos (flags globales)

`smart_mode_enabled` (confluencia), `volatility_trailing_enabled`,
`adaptive_tp_enabled`, `adaptive_position_sizing_enabled`,
`btc_market_gate_for_eth_enabled` — 5 interruptores que activan capas
complementarias sobre las mismas decisiones.

### 3.7 Scheduler y operación

`scheduler_interval_seconds` + idle/active/protected (4 intervalos, inputs UI),
`local_high_lookback_minutes`, `cooldown_minutes_between_buys`,
`max_cycle_duration_hours`, bloqueos (`block_on_breakdown/high_spread/sell_pressure`),
retención, Telegram (enabled, chat/thread, resumen, cooldown, toggles).

**Total: ~50 columnas globales + ~30 por par + entryUiJson(5) + 3 json de
perfiles + sliders de distancia dinámica — del orden de 90–110 parámetros
superficiales para 2 pares.**

## 4. Duplicados, solapamientos y overrides (con evidencia)

1. **Cuatro capas sobre la misma distancia de entrada (%)** — el caso del
   «doble porcentaje» es en realidad un caso de **coherencia de unidades**:
   `min_dip_pct` (columna por par) → `getEffectiveEntryConfig` (sliders 0–100 →
   curva BTC/ETH/generic, IdcaSliderConfig.ts ~100–182) →
   `resolveIdcaRequiredDistance` con clamps de `dynamic_distance_config_json`
   (0.3–3 / 3–25 %) → `evaluateIdcaEntryConfluence` puede **reescribir
   `minDip`** vía `finalRequiredDistancePct` cuando `smartModeEnabled ||
   entry_mode === "dynamic_intelligent_entry"` (IdcaEngine ~4484–4544).
   Cuatro porcentajes con bases distintas (columna, curva de slider, clamp
   dinámico, ajuste de confluencia) deciden la misma compra sin una única
   semántica visible. **Override silencioso acreditado**: la confluencia puede
   subir minDip y re-evaluar `insufficient_dip` sin que la UI lo muestre.
2. **Seis límites de exposición superpuestos**: `max_module_exposure_pct`,
   `max_asset_exposure_pct`, `max_combined_btc/eth_exposure_pct`,
   `plusConfigJson.maxExposurePctPerAsset`, `recoveryConfigJson.maxPairExposurePct`,
   `max_module_drawdown_pct` — sin documentación de cuál manda ni orden de
   evaluación en la UI.
3. **TP con hasta 5 fuentes**: `take_profit_pct`, `dynamic_take_profit`,
   `partial_take_profit_pct`, `dynamicTpConfigJson` (18 campos),
   `min/max_tp_pct_*` globales — solapamiento entre fijo, dinámico y clamps.
4. **Trailing con 5 fuentes**: `trailing_pct`, `trailing_activation_pct`,
   `trailing_margin_pct`, `min/max_trailing_pct_*`, `volatility_trailing_enabled`.
5. **Escalera legacy vs Ladder ATRP**: `safety_orders_json` se ignora cuando
   `ladder_atrp_enabled` — control en DB sin efecto visible en UI (override
   silencioso por flag).
6. **Aprendizaje inerte**: `learning_auto_apply`, `learning_window_cycles`,
   toda la infra autotuning — sin consumidor (§2.4).

## 5. Trazas de decisión del runtime 3ae1831

### 5.1 Compra inicial
`checkEntry` → `performEntryCheck`: ancla dinámica (`resolveDynamicAnchor`,
solo si `dynamicAnchorEnabled`) → precio base → minDip (capas §4.1) → confluencia
(gate condicional) → `TrailingBuyManager` (si VWAP/trailing) → compra si
`entryDipPct ≥ minDip` y sin bloqueos → `createCycle` + `createOrder base_buy`.

### 5.2 Compra adicional (safety)
`manageCycle` (ciclos activos) → estado por distancia al siguiente nivel →
`checkSafetyOrders`: Ladder ATRP (`IdcaLadderAtrpService`) o `safety_orders_json`
legacy → distancias vía `resolveIdcaRequiredDistance` + `dynamicDistanceConfig`
(líneas ~2631–2691) → `safety_buy` si se cumple nivel y cooldown.

### 5.3 Plus
`checkPlusActivation`: main agotado (opcional) → dip extra ≥
`activationExtraDipPct` → rebote confirmado (opcional) → capital ≤
`capitalAllocationPct` → `executePlusEntry` (createCycle cycleType='plus' +
base_buy). Límites: maxPlusCyclesPerMain, maxPlusEntries, maxExposurePctPerAsset,
cooldowns.

### 5.4 Recovery
`executeRecoveryEntry`: drawdown del main ≥ `activationDrawdownPct` → score ≥
`minMarketScoreForRecovery` → cooldowns → capital ≤ `capitalAllocationPct` con
tope `maxRecoveryCapitalUsd` → createCycle cycleType='recovery'. Límites:
maxRecoveryCyclesPerMain, maxTotalCyclesPerPair, maxPairExposurePct,
maxRecoveryEntries.

### 5.5 Salida
`manageCycle` enruta por estado: `handleActiveState` / `handleTpArmedState` /
`handleTrailingState` → señales de `idcaExitManager` (TP, breakeven, trailing,
protección, max_duration con override `exitOverridesJson`) →
`executeExit` (señales), `executeTrailingExit`, `executeBreakevenExit`;
en live, `executeRealSell` para trailing/BE/plus/recovery/manual/parcial/
emergencia. TimeStop con override por ciclo (`exitOverridesJson`).

**Diferencia candidata PR #23**: el motor nuevo unifica ventas en un solo
camino con reconciliación P0; el runtime mantiene caminos separados por tipo
de salida. No desplegado.

## 6. Correcciones de la revisión integradas

1. **MFE/MAE**: ya existía (§2.1) — 5570 muestras en 19 ciclos; no se concluye
   ausencia. Comparabilidad limitada por cambio de promedio tras recompras.
2. **Autoapply**: endpoint constante + **cero consumidores** de
   learning_auto_apply, 0 propuestas, 2 perfiles inertes (§2.4).
3. **Seis servicios**: grafo real — `getEffectiveEntryConfig` (2 sitios, trailing
   buy), `resolveIdcaRequiredDistance`+`parseDynamicDistanceConfig` (4+ sitios:
   trailing L1/L2 y safety), `evaluateIdcaEntryConfluence` (1 sitio, gate
   condicional, puede reescribir minDip), `resolveDynamicAnchor` (1 sitio,
   condicional), `DynamicReboundResolver` (vía `armOpts` a TrailingBuyManager),
   `IdcaSmartLayer` (VWAP/ATRP base). No son seis decisiones paralelas: son
   **cuatro capas secuenciales sobre minDip** más ancla y rebounds.
4. **Evidencias fechadas**: hash del motor 2026-12-04; bundle web no hasheado
   (§1); fórmula verificada en código, no reproducida vía API (§2.3).
5. **Sesgo de cerrados**: reformulado como limitación del indicador (§2.2.2).

## 7. Validaciones pendientes (declaradas, no ejecutadas)

- Reproducción autenticada de `/api/idca/performance?mode=live` para confirmar
  el «45/100» actual (requiere sesión; no ejecutada en esta pasada).
- Confirmación de que el bundle web servido en staging coincide con el
  cliente del árbol 3ae1831 (hash del bundle no obtenido).
- Cobertura de `trade_metrics` por par/modo/ciclo activo (solo agregados
  consultados).

## 8. Propuesta: límites humanos + un solo cálculo adaptativo

### 8.1 Panel simple (4 controles estables)

1. **Capital máximo** (`allocated_capital_usd`) — único control de dinero.
2. **Límites de exposición y reserva** — una semántica única: «máximo total
   comprometido por par» y «reserva mínima libre», fusionando las 6 exposiciones
   actuales en 2 con orden de evaluación documentado.
3. **Perfil**: Prudente / Equilibrado / Dinámico — cada uno es un **conjunto
   curado de valores efectivos** (distancia, confirmación, tamaño, protección)
   explicado en la UI con los números resultantes, sin promesas de rentabilidad.
4. **Horizonte y ciclos prolongados**: duración máxima y política explícita
   (cerrar / solo salida / alertar), con consecuencias visibles antes de aplicar.

BTC/ETH visibles como estado derivado (qué valores efectivos resultan por par),
no como dobles configuraciones. Modo operativo (sim/live) visible y separado.

### 8.2 Un único resolvedor de configuración efectiva

Por par y ciclo: `resolver(perfil, mercado, volatilidad, liquidez, calidad) →
{distanciaEntrada, confirmaciónRebote, tamaño, distanciasSafety, TP, trailing,
protección}`. Reutiliza `MarketDataService`/caché OHLC existente; **no añade
otro motor ni peticiones externas**. Los límites de capital, exposición, modos
y permisos **no son autoampliables** por el resolvedor.

Cadena propuesta (sustituye las 4 capas de §4.1):
`perfil → base por par → ajuste de mercado (vol/ATR, una sola fórmula) →
clamps duros → decisión`. La confluencia se reduce a **gate de entrada**
(bloqueo sí/no con razón visible) o se elimina si el perfil ya incorpora la
misma señal — decisión a tomar con datos, no por apariencia.

### 8.3 Avanzado (consulta/override controlado)

Pestaña avanzada de solo lectura por defecto: valores efectivos resueltos,
procedencia de cada número (qué capa lo fijó), y override manual **explícito y
auditado** (quién, cuándo, valor anterior, motivo) — nunca un segundo
configurador paralelo.

## 9. Autoajuste: evaluación y diseño propuesto

**Objetivo conjunto** (no win rate ni nota): neto tras costes, drawdown de
patrimonio incluyendo abiertos, tiempo/capital inmovilizados, frecuencia y
exposición. El score actual no cumple esto (ver §2.2).

**Qué puede aprender**: solo de observaciones con cobertura suficiente
(`trade_metrics` 19 ciclos hoy — insuficiente; `idca_cycle_observations` tras
desplegar el escritor). Separar BTC/ETH, modos, versiones de parámetros y
régimen de mercado; muestras por calidad y cobertura.

**Validación exigida antes de cualquier propuesta**: temporal fuera de muestra /
walk-forward sin filtración futura; comparación contra configuración actual y
referencia sencilla; pruebas de costes, huecos, mercados adversos y sensibilidad;
justificación de suficiencia de muestra sin convertir 45 o 300 en garantía.

**Aplicación**: observación → recomendación explicada (qué cambia, por qué,
datos/versiones, resultado fuera de muestra, incertidumbre, rollback) →
aplicación acotada tras validación y autorización del alcance. Límites de
cambio, cooldown, histéresis, reversión. **Solo ciclos nuevos** salvo contrato
explícito: no mover retroactivamente referencias, protecciones ni reservas de
ciclos abiertos. Si no hay evidencia suficiente: mantener configuración y
explicar la causa concreta.

**Veredicto sobre aprendizaje estadístico**: con ~19–47 ciclos por par y
múltiples parámetros, el aprendizaje estadístico **no aporta valor hoy**; un
resolvedor determinista con perfiles curados es preferible. Re-evaluar cuando
`idca_cycle_observations` acumule cobertura por régimen.

## 10. Tabla eliminar / fusionar / calcular / conservar

| grupo | destino | criterio |
|---|---|---|
| `allocated_capital_usd`, 2 límites de exposición únicos | **conservar** (panel simple) | límites duros no autoampliables |
| 6 exposiciones/drawdown solapadas | **fusionar** en 2 con semántica única y orden documentado | §4.2 |
| `min_dip_pct` + curvas slider + clamps dinámicos + ajuste confluencia | **calcular** en el resolvedor único; confluencia → gate o eliminada | §4.1, §8.2 |
| `entryUiJson` 4 sliders 0–100 | **eliminar** como control; su semántica se absorbe en el perfil | valores efectivos visibles |
| `dynamic_distance_config_json` (6 campos + 4 flags) | **fusionar** en el resolvedor (una fórmula de distancia) | una sola base de % |
| `safety_orders_json` legacy | **eliminar** (ya ignorada con Ladder ATRP) | §4.5 |
| `ladder_atrp_*` | **calcular/conservar** como implementación del resolvedor para distancias safety | es el sistema activo |
| TP: fijo + dinámico + parcial + 18 campos json + 4 clamps globales | **fusionar** en: TP objetivo (perfil) + ajuste por compras + clamps | §4.3 |
| Trailing: 5 fuentes | **fusionar** en: activación + margen (perfil) + clamps | §4.4 |
| Plus/Recovery configs (~24 campos) | **conservar como perfiles avanzados** con valores efectivos; límites duros no autoampliables | complejidad justificada por riesgo |
| `learning_*`, autotuning CRUD | **conservar infraestructura, marcar NO OPERATIVO** en UI hasta que exista consumidor y validación | §2.4, §9 |
| Scheduler 4 intervalos, bloqueos, retención, Telegram | **conservar** (operación, no estrategia) | fuera del resolvedor |
| Score actual | **reemplazar** por indicador honesto: neto tras costes, drawdown con abiertos, capital inmovilizado; o retirarlo hasta tener muestra suficiente | §2.2, §9 |

## 11. Ejemplos sintéticos BTC/ETH (IDENTIFICADOS COMO SINTÉTICOS)

**Ejemplo BTC — perfil Equilibrado (sintético)**: capital $500; exposición máx.
par 25% ($125); reserva mínima $50. Resolvedor con mercado neutro produce:
distancia entrada 4.2%, rebote 0.45%, tamaño inicial 40% del capital del ciclo,
safety en 3 niveles ATRP 1.5×, TP 4.0% con −0.3% por compra adicional, trailing
activación 1.2% margen 0.8%, BE activación 1.5% buffer 0.2%, duración máx. 72h →
alertar. Cada número lleva procedencia (perfil + ajuste de mercado + clamp).

**Ejemplo ETH — perfil Dinámico (sintético)**: capital $500; mismos límites duros;
mercado volátil produce: distancia 5.5%, rebote 0.65%, tamaño 50%, safety 4
niveles, TP 5.0%, trailing 1.5%/1.0%, duración 48h → cerrar. Si el mercado se
vuelve ilíquido, el resolvedor sube distancia y baja tamaño — nunca supera los
límites duros.

## 12. Plan único de implementación (propuesta, NO autorizada)

**Fase A — honestidad del indicador** (sin cambiar estrategia):
score reemplazado por métricas netas con abiertos; marcar autotuning como
no operativo; mostrar procedencia de valores efectivos. Criterio: tests de
fórmula + snapshot de respuesta. Pruebas: unitarias de la fórmula nueva.

**Fase B — resolvedor único en modo sombra**: implementar el resolvedor
leyendo la config actual y publicando valores efectivos comparados con los
actuales (sin aplicar). Criterio: diff explicado por par/régimen en N ticks.
Pruebas: fixtures de mercado, determinismo, clamps.

**Fase C — panel simple**: 4 controles; avanzado de solo lectura con
procedencia. Criterio: un usuario cambia perfil y ve valores efectivos
consistentes; overrides auditados. Pruebas: E2E UI→API→resolvedor.

**Fase D — autoajuste solo si hay evidencia**: tras cobertura suficiente de
observaciones y validación walk-forward. Criterio: propuesta con
justificación completa y rollback probado. Pruebas: backtest fuera de muestra.

**Compatibilidad con ciclos abiertos**: el resolvedor aplica a ciclos nuevos;
ciclos abiertos conservan su snapshot de configuración (basePrice,
tpBreakdown, protecciones ya fijadas) salvo contrato explícito de migración.
Límites de capital/exposición nunca se relajan retroactivamente.

## 13. Lo que esta auditoría NO hizo

No modificó parámetros, operativa, despliegues ni APK; no ejecutó órdenes de
trading; no reprodujo el endpoint autenticado de performance; no hasheó el
bundle web servido. Las órdenes 7424309144/7424313283 permanecen anuladas.
