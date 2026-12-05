# Auditoría IDCA web original — simplificación y adaptación inteligente

**Versión 0.3 — consolidada** (2026-12-05). Orden: #22 comentario 7424500679;
revisiones 7431950061 y 7432271860 integradas. Continúa desde `514a350` sin
reiniciar. Sin cambios de parámetros, operativa, despliegues ni APK. Consultas
de solo lectura a staging; endpoint de performance leído por loopback dentro del
contenedor (las rutas se registran sin middleware de auth — ver §6.5).

## 0. Checklist con evidencia por requisito

| requisito | estado | evidencia |
|---|---|---|
| Último plan auditado con estados por cambio | ✅ | §1 + matriz existente enlazada |
| Inventario exacto por campo (schema/seeds/parsers/UI) | ✅ | §3 (filas por campo) |
| Ramas/flags reales de distancia y traza numérica por camino | ✅ | §4.1–4.2 |
| Legacy safety NO ignorado — evidencia y delta PR23 | ✅ | §4.3 |
| Cinco recorridos con precondiciones/prioridades | ✅ | §5 |
| Semánticas separadas capital/distancia/protección | ✅ | §4.4, §8.3 |
| Compatibilidad con abiertos (real, no supuesta) | ✅ | §8.4 — diseño necesario, no implementado |
| Métricas/score reproducidos con salidas saneadas | ✅ | §6 — performance reproducido |
| Veredicto aprendizaje reformulado | ✅ | §9 |
| Ejemplos derivados de fórmula/perfil, consistencia protección→trailing | ✅ | §11 |
| Reproducción autenticada/loopback de performance | ✅ | §6.3 (45/100 actual) |
| Procedencia del bundle web servido | ⚠️ pendiente | §7 — no hasheado |
| Cobertura trade_metrics por ciclo activo individual | ⚠️ pendiente parcial | §6.4 — agregados por par/modo obtenidos |

## 1. Estados del último plan

Sin cambios respecto a v0.2; matriz completa preexistente en
`deploy/orion/matriz_7350022614.md` (repo orion-dev, PR #25) — no se duplica.
Correspondencia IDCA relevante actualizada: runtime staging = motor 3ae1831
(sha256 `dd135b0d992c…605e`, leído 2026-12-04 por SSH solo lectura);
lector/BFF/098 desplegados (evidencia `deploy/orion/evidencia-staging/`);
escritores portados NO desplegados (plan en PR #25 `e2008ee`); PR #23 `4b983cb`
borrador sin merge; su motor NO corre en staging.

## 2. Corrección de API y notación (bloque 1)

- **Prefijo real: `/api/institutional-dca`** (server/routes/institutionalDca.routes.ts:30).
  En v0.2 se citó `/api/idca` — corregido en todo el documento.
- **Escritura**: `PATCH /api/institutional-dca/config` y
  `PATCH /api/institutional-dca/asset-configs/:pair`. El body usa claves
  **camelCase** que el repositorio mapea a columnas **snake_case**
  (`updateIdcaConfig(req.body)` directo, línea ~131: las claves del body pasan
  tal cual a Drizzle; no hay validación de rango server-side en la ruta).
- Rutas registradas en `server/routes.ts:198-199` **sin middleware de
  autenticación visible** — reproducido: el endpoint responde 200 desde loopback
  dentro del contenedor sin sesión (§6.3). Hecho de despliegue a documentar;
  no se evalúa aquí si producción difiere.

## 3. Matriz exacta de parámetros

Convención: **clave API camelCase** → columna snake_case; default de migración/seed
o de parser; condición bajo la que aplica; consumidor efectivo en runtime 3ae1831;
destino propuesto (C=conservar, F=fusionar, X=calcular en resolvedor, E=eliminar,
O=operación fuera de estrategia).

### 3.1 Capital, exposición y pérdidas (config global)

| clave API → columna | unidad | default | condición | consumidor | destino |
|---|---|---|---|---|---|
| `allocatedCapitalUsd` → allocated_capital_usd | USD | sin default (requerido) | siempre | capitalForCycle = allocatedCapital × maxAssetPct/100 (L2072-74); base de drawdown | C — control 1 panel simple |
| `maxModuleExposurePct` → max_module_exposure_pct | % capital usado/allocated | — | guardia safety (L2931) | checkSafetyBuy: totalCapitalUsed/allocated×100 | C — límite duro módulo |
| `maxAssetExposurePct` → max_asset_exposure_pct | % (DOS bases distintas, ver §4.4) | — | entry + safety | entry: dimensiona capitalReserved del ciclo; safety: totalCapitalUsed/capitalReserved×100 (L2934) | C — pero con semántica unificada (§8.3) |
| `maxModuleDrawdownPct` → max_module_drawdown_pct | % pérdida no realizada/allocated | — | si maxDD>0 | checkModuleDrawdown (L4506-4523): \|min(0,unrealized)\|/allocated×100 | C — restricción de PÉRDIDAS, no redundante |
| `maxCombinedBtcExposurePct`/`maxCombinedEthExposurePct` → snake | % | — | combinado | guardia combinada (consumo no verificado en esta pasada) | F — fusionar en límite por par con agregación documentada |
| `protectPrincipal`/`reinvestMode` → snake | bool/enum | 'none' | contabilidad | reinversión | O |

### 3.2 Entrada — cadena real verificada (bloque 2)

**`minDip` de la entrada inicial procede EXCLUSIVAMENTE de
`resolveIdcaRequiredDistance` con `usedFor:"initial_entry"` (L4143-4159). La
columna `min_dip_pct` NO está en esa cadena**: solo se consume en el umbral del
Trailing Buy nivel 1 (L1641) y como log informativo `legacyMinDipPct` (L4172).

Ramas del resolver (DistanceResolver L44-174):

| rama | activación | cálculo efectivo |
|---|---|---|
| `usedFor` safety_buy/recovery | compras adicionales/recovery | `_resolveSafetyBuyDistance` — regla conservadora específica (rama separada, no la cadena de entrada) |
| entryMode `assisted_entry`/`legacy` (default) | inicial/trailing/reentry | sliders entryUiJson → curva estática por par (`getEffectiveEntryConfig`); smartAdjustment desactivado en Sprint 1a → distancia = sliderBasePct |
| entryMode `dynamic_intelligent_entry` | idem | `computeDynamicDistance` (ATR×multiplicador, agresividad, fee floor, penalizaciones por régimen/presión/exposición/salud de datos, clamps user min/max); **si ddResult.blocked → fallback a sliders** |

**Traza numérica sintética por camino** (valores ilustrativos, no calibrados):
- assisted BTC, patience=50: curva BTC [0→3.0, 50→3.7, 70→4.2, 100→5.2] →
  minDip = 3.7%. Sin más capas efectivas.
- dynamic BTC, ATR 2.1%, atrMultiplier 1.0, agresividad 50, min/max 0.8/20:
  distancia base = 2.1×1.0 = 2.1%, factor agresividad neutro 1.0, fee floor
  max(2.1, ~0.8) = 2.1%, sin penalizaciones → 2.1% clamp [0.8,20] → 2.1%.
  Con penalización de régimen +20% → 2.52%.

| clave API → columna/json | unidad | default | condición | consumidor | destino |
|---|---|---|---|---|---|
| `entryUiJson.entryPatienceLevel` | 0–100 | curvas por par | assisted / fallback dynamic | getEffectiveEntryConfig → effectiveMinDipPct | X — absorbido por perfil |
| `entryUiJson.reboundConfirmationLevel` | 0–100 | curvas | entrada/TB | reboundPct derivado | X |
| `entryUiJson.entryQualityLevel` | 0–100 | — | calidad mínima | max() con patience en derivación | X |
| `entryUiJson.entrySizeAggressiveness` | 0–100 | — | tamaño inicial | sizeProfile (conservative/balanced/aggressive) | X |
| `entryUiJson.smartAdjustmentEnabled` | bool | **false hardcoded en el llamador (L4413)** | — | ver §4.2 | E — el control no tiene efecto (el llamador lo fija a false) |
| `entryMode` → entry_mode | enum | assisted_entry | por par | bifurcación del resolver y perfil de confluencia | C — pero renombrado a perfil de mercado |
| `minDipPct` → min_dip_pct | % | seed BTC 2.0 / ETH 3.0 | **NO en la cadena de entrada inicial** | trailing buy L1 (L1641) + log | F — fusionar como override explícito o documentar su único consumo real |
| `reboundMinPct` → rebound_min_pct | % | 0.30 | requireReboundConfirmation | checkSafetyBuy rebound, entrada | X |
| `requireReboundConfirmation` → snake | bool | — | por par | gate de rebote | C como parte del perfil |
| `trailingBuyEnabled` → trailing_buy_enabled | bool | — | por par | arma TrailingBuyManager | C perfil |
| `trailingBuyLevel1ConfigJson` → snake | json | migración 029: enabled false, triggerMode dip_pct, trailingMode rebound_pct, trailingValue 0.3, maxWaitMinutes 60, cancelOnRecovery true, minVolumeCheck false, confirmWithVwap false | por par | TrailingBuyManager (armOpts) | X/F — integrar en perfil como confirmación |
| `dynamicReboundConfigJson` → snake | json | — | solo si entryMode dynamic_intelligent_entry y enabled | IdcaDynamicReboundResolver vía armOpts (L1525-1531): minReboundPct/maxReboundPct/reboundAtrMultiplier/retention ratios/antiOverextended | X — fusión en confirmación del resolvedor |
| `vwapEnabled`/`vwapDynamicSafetyEnabled` → snake | bool | — | por par | ancla VWAP, safety dinámica | C perfil |
| `dynamicDistanceConfigJson.mode` | manual/dynamic_hybrid | manual | por par | parseDynamicDistanceConfig | X — unificar en resolvedor |
| `…aggressiveness` | 0–100 | 50 | dynamic_hybrid | factor ±20% | X |
| `…atrMultiplier` | × | 1.0 | idem | distancia base ATR | X |
| `…minDistancePct`/`maxDistancePct` | % | 0.3–3 / 3–25 rangos UI | idem | clamps duros | C — clamps del resolvedor |
| `…feeFloorPct` | % | 0.30–2.0 UI | idem | suelo por costes | X |
| `…useCyclePressure/useDataHealthPenalty/useExposurePenalty/useMarketRegime` | bool | — | idem | penalizaciones | X — una sola fórmula |
| `smartModeEnabled` → smart_mode_enabled | bool | — | global | activa evaluación de confluencia (gate) | C/E — decidir: gate de entrada o eliminada (§8.2) |

### 3.3 Ancla dinámica (config global, flags sin UI propia en esta pasada)

| clave | default schema | consumidor | destino |
|---|---|---|---|
| `idcaDynamicAnchorEnabled` → idca_dynamic_anchor_enabled | true | L4094-4097: servicio dinámico decide renovar/mantener/esperar/bloquear ancla | C como parte del resolvedor de referencia |
| `idcaDynamicAnchorFallbackToLegacy` → snake | true | fallback si el servicio no decide | C (seguridad) |
| `idcaDynamicAnchorEmergencyDisable` → snake | false | cae a comportamiento legacy | C (kill switch) |

### 3.4 Compras adicionales — evidencia del bloque 2

**`checkSafetyBuy` (L2874-2948) — ejecución efectiva de safety en runtime**:
- Guardia de máximo: `buyCount >= safetyOrders.length + 1` — **`maxSafetyOrders`
  NO se usa aquí**; el máximo efectivo depende de la longitud del json legacy.
- `safetyOrder = safetyOrders[buyCount - 1]`; **si no existe → return**:
  safety_orders_json es imprescindible para que haya compra aunque el precio
  alcance el nivel. **No es correcto afirmar que legacy queda ignorado al activar
  Ladder ATRP.**
- Pesos de tamaño: `getSizeWeights(sizeProfile, safetyOrders.length + 1)`.
- Precondiciones en orden: no soloSalida/pairDisabled (llamador L2866-2868) →
  no exit pendiente (Lote 4 guard) → cooldown → precio ≤ nextBuyPrice →
  rebote si requerido → exposición módulo/asset.
- **Ladder ATRP** participa en el cálculo de `nextBuyPrice` (self-heal L2510+
  y creación del ciclo), no en el gate de compra. La advertencia de migración
  "legacy IGNORADO" aplica a previews/validación, no a la ejecución efectiva.
- `ladderAtrpConfigJson` keys (migración 029): enabled, profile, sliderIntensity,
  baseMultiplier 0.8, stepMultiplier 0.4, maxMultiplier 4.0, effectiveMultipliers
  [0.8..2.4], sizeDistribution [25,25,20,15,15], minDipPct 0.8, maxDipPct 20,
  maxLevels 5, adaptiveScaling, volatilityScaling, rebalanceOnVwap.
- **Delta PR #23**: el motor candidato reescribe compras con intents y
  reconciliación; no desplegado — el análisis de esta auditoría es del runtime.

| clave | unidad | default seed | destino |
|---|---|---|---|
| `safetyOrdersJson` → safety_orders_json | json [{dipPct, sizePctOfAssetBudget}] | BTC 2/4/6/8% ×25%; ETH 3/5.5/8/10.5% ×25% | **NO eliminar** — efectivo en ejecución; fusionar en resolvedor conservando semántica |
| `maxSafetyOrders` → max_safety_orders | count | 4 | F — usar como única fuente del máximo en el resolvedor (hoy inerte en el guard) |
| `ladderAtrpEnabled`/`ladderAtrpConfigJson` | bool/json | disabled | X — distancias safety calculadas |
| `cooldownMinutesBetweenBuys` → snake | min | — | C perfil |

### 3.5 Salidas y protección — semánticas separadas (bloque 3)

| clave | unidad | efecto | consumidor | destino |
|---|---|---|---|---|
| `take_profit_pct`/`dynamicTakeProfit` | % / flag | objetivo de cierre del ciclo | TP arming | F en "TP objetivo del perfil" |
| `dynamicTpConfigJson` (18 campos: reductionPerExtraBuy Main/Plus, weak/strongRebound, high/lowVolatility Main/Plus, min/maxTpPct BTC/ETH Main/Plus) | % | ajuste del TP por recompras y contexto | TP dinámico | F — una sola curva de TP efectivo |
| `partial_take_profit_pct` | % | **porcentaje de la posición vendido en TP parcial** (semántica distinta: cantidad, no precio) | partial sell | C — documentado como fracción de cantidad |
| `protection_activation_pct` | % pnl | arma protección BE (precondición de trailing, ver §5.5) | handleActiveState | C perfil |
| `be_net_buffer_pct` | % sobre precio medio | stop neto de breakeven | executeBreakevenExit | C perfil |
| `trailing_activation_pct` | % pnl | activa trailing SOLO si protección armada (L2806-2814) | handleActiveState | C perfil — dependencia explícita |
| `trailing_margin_pct` | % caída desde máximo | distancia de trailing; se propaga a ciclos trailing_active al editar (Repo L151-161) | handleTrailingState | C perfil |
| `min/max_trailing_pct_btc/eth` | % | clamps solo si volatilityTrailingEnabled | computeDynamicTrailing | X clamps |
| `volatility_trailing_enabled`/`adaptive_tp_enabled`/`adaptive_position_sizing_enabled`/`btc_market_gate_for_eth_enabled` | bool | activan adaptaciones | varios | X — integradas en el resolvedor |
| `max_cycle_duration_hours`/`exitOverridesJson` | h / json ciclo | TimeStop con override por ciclo | manageCycle | C horizonte (panel simple) |
| `executionFeesJson` | json {exchange, makerPct, takerPct} (+fuente) | costes de ejecución reales | resolveFeePct en ventas/PnL | O/C — configuración de costes, no estrategia |
| `breakeven_enabled` | bool | habilita BE exit | BE | C perfil |

### 3.6 Plus/Recovery, scheduler y operación

Sin cambios respecto a v0.2 (valores/default ya listados); destino: conservar
como perfiles avanzados con límites duros no autoampliables. Scheduler (4
intervalos), bloqueos por ruptura/spread/presión de venta, retención, Telegram:
apartado de operación (O), fuera del resolvedor.

## 4. Correcciones de ejecución integradas (bloques 2 y 3)

### 4.1 No hay cadena universal de cuatro capas

Corregido: `minDip` se asigna desde el resolver (L4159) y las ramas son
alternativas por entryMode, no etapas siempre activas. La columna min_dip_pct
no es primera etapa de la cadena de entrada inicial.

### 4.2 Confluencia = gate, no ajuste de distancia, en el runtime

El llamador fija `smartAdjustmentEnabled: false` hardcoded (L4413).
`evaluateIdcaEntryConfluence` con ese flag en false devuelve
`finalRequiredDistancePct = input.requiredDistancePct` (ConfluenceEngine L426,
L537) → la reasignación de minDip en el motor (L4543+) es rama muerta en la
práctica. Lo que SÍ hace la confluencia cuando `smartModeEnabled ||
entryMode === dynamic_intelligent_entry`: hard blocks (confluence_hard_blocked)
y NO_ENTRY por baja confianza — **bloqueos de entrada, no ajustes**. El switch
`smartAdjustmentEnabled` de la UI no tiene efecto porque el llamador no lo lee.

### 4.3 Legacy safety efectivo (detalle en §3.4)

### 4.4 El «doble porcentaje» de capital — caso real de coherencia

- Entrada (L2072-2074): `capitalForCycle = allocatedCapital × maxAssetPct/100`
  → capitalReserved del ciclo es un porcentaje del capital TOTAL del módulo.
- Safety (L2934): `totalCapitalUsed / capitalReserved × 100 >= maxAssetPct`
  → el mismo maxAssetPct se compara contra el capital RESERVADO DEL CICLO.
- Dos bases distintas para el mismo número: en la entrada limita la reserva;
  en safety limita el uso relativo a esa reserva. No se trata de elevar
  límites (orden ciclo 65 anulada): es un caso de coherencia de unidades del
  inventario. Propuesta en §8.3.

### 4.5 Drawdown ≠ exposición

`checkModuleDrawdown` mide pérdidas no realizadas sobre capital asignado
(restricción de pérdidas), mientras los límites de exposición miden capital
comprometido. Cualquier fusión debe conservar ambas restricciones explícitamente.

## 5. Recorridos completos con precondiciones y prioridades

### 5.1 Compra inicial
1. evaluatePair lee assetConfig **en cada tick** (L1138) → no hay snapshot por ciclo.
2. checkEntry → performEntryCheck: ancla dinámica (si idcaDynamicAnchorEnabled
   y no emergencyDisable; fallback legacy si procede) → precio base →
   resolver de distancia por rama entryMode → evaluación de confluencia
   condicional (gates) → bloqueos (market gates, exposición, BTC gate para ETH).
3. Trailing Buy Manager si vwapEnabled: arma nivel 1 con config json; la compra
   directa ocurre si dip ≥ minDip sin bloqueos.
4. createCycle con capitalReserved = allocatedCapital × maxAssetPct/100,
   sizeProfile derivado de sliders, basePrice persistido; createOrder base_buy.

### 5.2 Compra adicional (safety)
Precondiciones en orden exacto (L2866-2948): no importado+soloSalida ni par
deshabilitado → sin instrucción de salida pendiente → cooldown desde lastBuyAt
→ precio ≤ nextBuyPrice → rebote confirmado si requerido → exposición módulo
< maxModuleExposurePct → exposición asset < maxAssetPct (base capitalReserved)
→ existe safetyOrder[buyCount-1] → peso por perfil de tamaño → compra.
Ladder ATRP fija nextBuyPrice; el gate usa el json legacy.

### 5.3 Plus
checkPlusActivation: main agotado (si requireMainExhausted) → dip extra ≥
activationExtraDipPct desde avg del main → rebote confirmado (si requerido) →
límites (maxPlusCyclesPerMain, maxPlusEntries, maxExposurePctPerAsset,
cooldownMinutesBetweenBuys) → capital ≤ capitalAllocationPct →
executePlusEntry. Cierre: TP/trailing propios o autoCloseIfMainClosed.

### 5.4 Recovery
executeRecoveryEntry: drawdown del main ≥ activationDrawdownPct → score ≥
minMarketScoreForRecovery → cooldowns (afterMainBuy, betweenRecovery) →
límites (maxRecoveryCyclesPerMain, maxTotalCyclesPerPair, maxPairExposurePct,
maxRecoveryEntries) → capital ≤ capitalAllocationPct con tope
maxRecoveryCapitalUsd → duración máx maxRecoveryDurationHours.

### 5.5 Salida — prioridades efectivas
manageCycle enruta por estado del ciclo:
1. **TimeStop** primero (max_duration_hours, salvo override exitOverridesJson
   por ciclo — disable manual registrado).
2. handleActiveState: **protección BE se arma antes que trailing** —
   `effectiveProtectionArmed` es precondición de la activación de trailing
   (L2806-2814): trailing_blocked si protección no armada o pnl <
   trailingActivationPct. Protection stop hit → executeBreakevenExit.
3. tp_armed → handleTpArmedState (TP objetivo alcanzado → executeExit take_profit,
   opcionalmente venta parcial primero).
4. trailing_active → handleTrailingState: caída desde highestPriceAfterTp ≥
   trailingPct efectivo (slider, o computeDynamicTrailing con clamps si
   volatilityTrailingEnabled) → executeTrailingExit.
5. Cierres plus/recovery por sus propios TP/trailing o autoClose con el main.
6. En live, las ventas pasan por executeRealSell (trailing/BE/plus/recovery/
   manual/parcial/emergencia); executeExit gestiona salidas por señal.

## 6. Métricas, score y evidencia reproducible (bloque 5)

### 6.1 Consultas ejecutadas (solo lectura, 2026-12-05, UTC, staging
`krakenbot-staging-db`, PostgreSQL, usuario de solo lectura del contenedor;
salidas saneadas sin credenciales)

```
-- métricas por par/modo con rango temporal
metrics_pair_mode|BTC/USD|IDCA_SIMULATION|127|1 ciclo|2026-11-19..2026-11-20
metrics_pair_mode|BTC/USD|REAL          |3846|8 ciclos|2026-11-20..2026-12-05
metrics_pair_mode|ETH/USD|IDCA_SIMULATION|144|1 ciclo|2026-11-19..2026-11-20
metrics_pair_mode|ETH/USD|REAL          |1494|9 ciclos|2026-11-20..2026-12-05
-- ciclos cerrados live por procedencia
imp_live|f|f|38   imp_live|t|t|8   imp_live|t|f|1
-- filas con realized_pnl_usd=0 en cerrados live: 4
-- rango de cierres live: (consultado; ver §6.3)
```

Corrección de v0.2: las métricas cubren **17 ciclos REAL distintos** (8 BTC +
9 ETH) más 2 SIM — no «19 ciclos» a secas, y en ningún caso «por par». La
ventana de muestreo empieza el 2026-11-19/20 — ciclos cerrados antes no tienen
MFE/MAE; no se reconstruye historia inexistente.

### 6.2 Importados/manuales corregido

9 de **47 cerrados live** (19,1%) son importados o manuales — la cifra correcta
para el modo que el score evalúa por defecto (live). En v0.2 se citó 9/49
mezclando simulación.

### 6.3 Performance reproducido — el 45/100 es ACTUAL

Respuesta real de `GET /api/institutional-dca/performance?mode=live`
(2026-12-05, loopback en el contenedor; la ruta no exige sesión — §2):

```json
{ "totalCycles": 47, "winRate": 85.1, "wins": 40, "losses": 7,
  "profitFactor": 0.31, "expectancy": -21.2942, "strategyScore": 45,
  "strategyStatus": "🟡 Mejorable — optimizar parámetros",
  "strategyRiskLevel": "Alto", "totalPnlUsd": 0, "unrealizedPnlUsd": -45.9,
  "activeCycles": 1 }
```

- **Descomposición exacta**: 50 +15 (winRate≥70) −15 (PF<1) −10 (expectancy<0)
  +5 (≥20 ciclos) = **45**. La fórmula verificada en código es la que corre.
- **totalCycles = 47 = todos los cerrados live**: ninguno fue excluido por
  calidad de PnL en la muestra actual, y wins+losses = 47 → **no hay empates**.
  Mi hipótesis anterior 47−2 queda refutada.
- **Almacenado ≠ canónico**: hay 4 filas con `realized_pnl_usd = 0` en DB y sin
  embargo wins+losses suma 47 sin empates → esas filas tienen PnL canónico
  distinto de cero (el cálculo incluye comisiones y reparto por órdenes).
  Demuestra divergencia almacenado/canónico; no permite tratar la columna como
  verdad del score.
- winRate 85,1% con profitFactor 0,31 y expectancy −21,3 USD: muchas ganancias
  pequeñas y pocas pérdidas grandes — patrón visible en el propio indicador,
  con 1 ciclo activo a −45,9 USD no realizado fuera de la fórmula.

### 6.4 Score como limitación de indicador (sin cambios de fondo)

Los defectos §2.2 de v0.2 se mantienen, con las correcciones de este bloque:
la mezcla de importados/manuales es 9/47 live (19,1%); no hay empates en la
muestra actual (la exclusión de empates sigue siendo propiedad de la fórmula);
la muestra incluye ciclos que no nacieron de la configuración vigente.

### 6.5 Procedencia del acceso

`registerInstitutionalDcaRoutes(app)` se monta sin middleware de autenticación
visible en `server/routes.ts:198-199`; reproducido 200 sin sesión por loopback
dentro del contenedor. No se eludió ningún control: no existe en esa ruta.
Queda documentado como hecho de despliegue de staging; no se afirma nada sobre
producción.

### 6.6 Propuestas

`tuning_proposals` tiene 0 filas en la base actual — alcance temporal correcto:
**no hay propuestas actualmente**; no se afirma que nunca existiera ninguna
(retención/historia no auditados).

## 7. Pendientes declarados (no marcados como completos)

1. Hash/procedencia del bundle web servido en staging — no obtenido.
2. Cobertura de `trade_metrics` por ciclo activo individual (agregados por
   par/modo obtenidos; desglose por ciclo no consultado).
3. Réplica aislada de `calculateIdcaCycleRealizedPnl` ciclo a ciclo para
   cuantificar la divergencia almacenado/canónico (la divergencia está
   demostrada en agregado; la cuantificación individual no se ejecutó).
4. `max_combined_btc/eth_exposure_pct`: consumidor no verificado en código
   durante esta pasada.

## 8. Propuesta revisada

### 8.1 Panel simple (sin cambios de dirección)

Capital máximo; límites con semántica única; perfil
prudente/equilibrado/dinámico con valores efectivos explicados; horizonte y
política de ciclos prolongados. BTC/ETH como estado derivado visible.

### 8.2 Resolvedor único — correcciones de diseño

- Sustituye las ramas de distancia (assisted/dynamic/fallback) por una sola
  fórmula con clamps; la decisión assisted-vs-dinámico desaparece como modo y
  pasa a ser el perfil. Confluencia: se evalúa como **gate de entrada visible**
  o se elimina — decisión motivada con datos (hoy solo bloquea; ver §4.2).
- `min_dip_pct` se documenta como override explícito del nivel de trailing buy
  o se fusiona; no puede seguir pareciendo el control de la distancia de entrada.
- `max_safety_orders` pasa a ser la única fuente del máximo (hoy el guard usa
  la longitud del json).

### 8.3 Contrato de límites que NO se relaja (bloque 3)

Se conservan como restricciones independientes con bases explícitas:
1. **Exposición de módulo**: capital usado total / capital asignado.
2. **Exposición por par**: con UNA sola base — propuesta: capital usado del par
   / capital asignado al módulo (elimina la doble base reserva-vs-módulo de
   §4.4; cambio motivado y documentado, no una relajación).
3. **Pérdida máxima del módulo**: no realizada negativa / capital asignado
   (drawdown) — restricción separada, no redundante.
4. **Reserva por ciclo**: derivada del límite por par, ya no porcentaje directo
   independiente.
5. Agregación Main/Plus/Recovery dentro del uso por par, y compra proyectada
   incluida en la comprobación previa a cada orden.

TP (objetivo de precio), venta parcial (fracción de cantidad) y protección
(activación/buffer) son semánticas distintas y se documentan por separado en la
UI avanzada — no se agrupan como «porcentajes de salida».

### 8.4 Compatibilidad real con ciclos abiertos (bloque 4)

**Lo verificado desmonta la frase «los abiertos conservan su snapshot»**:
- evaluatePair relee assetConfig en cada tick (L1138) → la mayoría de
  parámetros de gestión (distancias safety, protección, TP, trailing) se
  evalúan con la config VIGENTE, no con la del momento de apertura.
- upsertAssetConfig propaga trailingMarginPct a ciclos trailing_active
  (Repo L151-161) — ejemplo de mutación retroactiva existente.
- Lo que sí queda persistido por ciclo: basePrice/basePriceType/meta,
  tpBreakdownJson, capitalReserved, sizeProfile, niveles nextBuy.

**Diseño propuesto (no implementado, no migrado en esta auditoría)**:
1. Versionado de configuración efectiva: cada ciclo nuevo persiste
   `effectiveConfigJson` (valores resueltos en apertura, con versión de perfil).
2. Reglas globales vigentes para todos los ciclos (nunca retroactivas en
   relajación): límites de exposición/pérdida del módulo, kill switches,
   bloqueos de mercado.
3. Reglas de gestión del ciclo: las del snapshot efectivo del ciclo; un cambio
   de perfil solo aplica a ciclos nuevos. Excepción explícita y auditada:
   endurecer protecciones puede optarse por ciclo.
4. Sin reconstrucción de datos históricos inexistentes: ciclos abiertos sin
   effectiveConfigJson siguen con el comportamiento actual (config vigente) y
   se documentan como "generación 0"; no se inventa su configuración original.
5. Persistencia/reinicio: el snapshot viaja en la fila del ciclo; la reversión
   del sistema es restaurar el resolvedor anterior y los valores vigentes no
   cambian para generación 0.

### 8.5 Ejemplos corregidos — dependencia protección → trailing

En runtime, trailing solo se activa si la protección está armada (§5.5.2).
Por tanto `trailing_activation_pct` debe ser ≥ `protection_activation_pct`
para que trailing pueda existir. Los ejemplos de §11 incorporan la
dependencia; el diseño propuesto **conserva** esa dependencia (proteger el
principal antes de perseguir precio) y la hace visible en el perfil.

## 9. Autoajuste — veredicto reformulado

**No hay evidencia suficiente para aprobar autoajuste operativo con los datos
verificados** (17 ciclos REAL con métricas desde 2026-11-20, sin separación por
régimen ni validación fuera de muestra). No se ha realizado —ni se afirma— una
comparación experimental que pruebe ausencia de valor del aprendizaje
estadístico. El resolvedor determinista con perfiles curados es la propuesta
inicial por trazabilidad y auditabilidad, no por inferioridad demostrada de la
alternativa. Objetivo, validación y límites: sin cambios respecto a v0.2 §9,
que se mantiene.

## 10. Tabla eliminar/fusionar/calcular/conservar — revisada

Incorporada en las columnas "destino" de §3. Cambios respecto a v0.2:
- `safety_orders_json`: **NO eliminar** (es efectivo en ejecución); fusionar su
  semántica en el resolvedor.
- `max_safety_orders`: convertir en la única fuente del máximo (hoy inerte en
  el guard de ejecución).
- `entryUiJson.smartAdjustmentEnabled`: el control no tiene efecto (llamador
  hardcodea false) — eliminar el control o conectarlo, decisión motivada.
- Exposiciones: no se fusionan «seis en dos»; se conservan restricciones
  independientes con bases unificadas y documentadas (§8.3).
- `min_dip_pct`: fusionar/documentar su consumo real (TB nivel 1), no presentar
  como control de la distancia de entrada.

## 11. Ejemplos derivados (SINTÉTICOS — no calibrados)

Perfil «Equilibrado» definido como tabla de valores base + regla de ajuste:
distancia = max(feeFloor, ATR%×mult) × factorPerfil, clamps [min,max].

**BTC sintético**: entradas — capital $500, límite par 25% ($125), ATR 2.1%,
mult 1.0, factor 1.0, clamps 0.8/20, feeFloor 0.8.
Salidas calculadas: distancia entrada = max(0.8, 2.1)×1.0 = **2.1%**;
rebote 0.45%; tamaño inicial 40% de la reserva; safety 3 niveles a
+1.2/+2.4/+3.6% adicionales; TP 4.0% −0.3%/compra extra; protección armada a
+1.0% pnl con buffer 0.2%; trailing activación +1.5% (≥ protección, cumple
dependencia) margen 1.2% — activable porque protección (1.0) < trailing (1.5)
y el precio pasó primero por la protección; horizonte 72h → alertar.

**ETH sintético**: ATR 2.8%, mult 1.0 → distancia **2.8%**; protección +1.2%,
trailing +1.8%/1.4%; duración 48h → cerrar (política explícita del control de
horizonte). En mercado ilíquido (penalización régimen +20%): distancia
2.8×1.2 = 3.36%, tamaño reducido un escalón — nunca supera límites duros.

## 12. Plan único revisado (propuesta, NO autorizada)

Fases A–D de v0.2 se mantienen con criterios corregidos:
- **A** honestidad del indicador: casos de aceptación concretos — el score se
  descompone y muestra su fórmula; el no realizado aparece en el objetivo
  conjunto; la procedencia importada/manual se filtra o marca. Pruebas:
  unitarias de la fórmula sobre fixture con los números de §6.3.
- **B** resolvedor en sombra: casos de aceptación — para cada par y régimen de
  un fixture fijo (tendencia alcista/bajista/lateral, volatilidad alta/baja,
  datos faltantes), el resolvedor emite valores efectivos deterministas dentro
  de clamps y el diff contra la config vigente queda explicado campo a campo;
  sin datos de mercado suficientes, fallback documentado al perfil base.
  No se fija una cantidad de ticks como garantía.
- **C** panel simple + avanzado de procedencia: un cambio de perfil produce
  valores efectivos consistentes en UI y API; overrides auditados.
- **D** autoajuste solo si la evidencia futura lo justifica (§9).
Compatibilidad: §8.4 (generación 0 sin snapshot inventado).

## 13. Registro de reproducciones

Ejecutadas: lectura de código baseline (git show HEAD, líneas citadas);
consultas SQL solo lectura §6.1; performance por loopback §6.3.
No ejecutadas: réplica aislada del PnL canónico por ciclo (§7.3); hash del
bundle web (§7.1); ninguna suite de tests por cambio exclusivamente documental.
