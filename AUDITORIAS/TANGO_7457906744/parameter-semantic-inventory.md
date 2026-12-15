# P1 — diferencias verificadas respecto del inventario estático

No nuevo censo91. El inventario histórico inferior conserva su fecha y límites heurísticos. La evidencia P1 prevalece en estas diferencias; ninguna referencia estática sola certifica operación REAL.

Global: `/config` y `/config/effective`; assets: `/asset-configs/:pair`, compartidos entre modos. Shadow/replay no son IdcaMode nuevos. HTTP/PG/hooks/resolver reales + SSR, no campaña de navegador ni órdenes. General49519873601:109/109 del ámbito P1, sin regresiones nuevas; TS/build0. Captions finales de fees se verifican aparte en focal49521068775, sin cambiar comportamiento.

|Grupo|Ámbito|Contrato/unidad|Prueba P1|Consumidor real|Estado/límite|
|---|---|---|---|---|---|
|Capital/riesgo|Global /config|Capital USD; exposiciones y drawdown %|PATCH→GET real; no capital operativo consultado|Engine2662/3641/4728/5570|Persistido, consumidor protegido; no nueva certificación de riesgo|
|Modos/entradas/sliders|Global y asset por par|IdcaMode disabled/simulation/live; entry assisted/dynamic/legacy;4sliders0-100|HTTP18:formas/límites/JSON parcial/GET efectivo; hook real|IdcaDistanceResolver44/80; Engine1897/2232|Efectivo condicionado al modo de entrada; GETderivado no es plan/orden final|
|Smart adjustment|entryUiJson|Boolean persistido, no ajuste adicional|UI dos switches deshabilitados y aviso; SSR5|Engine5382/5457 fuerza false; DistanceResolver83|Diagnóstico/no activo, no activar desde UI|
|Referencia/VWAP|Mercado/lecturas|Ref revisada24h visual; ancla antigua72h separada|MC44 + UI5; fuentes ausentes/fronteras/prioridad|Engine1774/2226 conserva ancla; helper visual|UI verificada, no cambio del ancla ni TTL económico|
|Trailing Buy|Asset JSON /asset-configs/:pair|L1+VWAP; snapshot/pending/expiración|PATCH parcial real+8builders+15canonical|Engine2168/2232→TrailingBuyManager|Configuración persistida; señal memoria, no restauración productiva acreditada|
|Ladder ATRP|Asset ladderAtrpConfigJson|Pesos/distancias existentes; no porcentajes cambiados|Builders8 preservan desconocidas; HTTP JSON/pares; general reutiliza suites existentes|Engine1614/2175/2388/3210|Persistido y consumidor; legacy safetyOrdersJson no manda con ATRP activo|
|Distancia/rebote/confluencia|Asset+global|dynamicDistanceConfigJson/dynamicReboundConfigJson/smartModeEnabled|GETbase+resolvercompartido; suitegeneral, sin evaluación económica nueva|DistanceResolver44; Engine2232/5281/5346|Condicionado por modo/contexto; V2 candidato sigue OFF REAL según guard protegido|
|Break-even|Asset breakevenEnabled|Boolean; protección/buffer canónicos|PATCH asset genérico; suitegeneral, no nuevo trade|ExitManager97/121→Engine3417|Consumido indirectamente: ausencia de nombre en Engine no significa flag muerto|
|Take Profit|Asset takeProfitPct/dynamicTakeProfit + globaladaptive|Porcentaje TP y TP dinámico|Persistencia existente+suitegeneral; no nueva estrategia|ExitManager105/107→Engine3417; Engine2683/3888|Consumido; distinguir adaptive global de dynamicTakeProfit por par|
|Trailing Sell|Asset trailingActivationPct/trailingMarginPct|Umbral y margen %, no trailingPct legado como fuente universal|Ruta PATCH existente+suitegeneral; sin modificar propagación a ciclos|Engine2702/3430/4064; ExitManager102/103|Consumido; ciclo almacenado puede prevalecer al cambiar configuración|
|Volatility trailing|GlobalvolatilityTrailingEnabled/minmax|Boolean y límites canónicos existentes|Lectura de consumidor+suitegeneral reutilizada|Engine2704/3517/4066/7422|Efectivo condicionado a flag/volatilidad; sin tocar fórmula|
|Fees|Global executionFeesJson|Taker % estimación; maker fallback/preview; includeExit PnL estimado|HTTPpartial/readback+SSR+hook; desconocidas preservadas|PnlCalculator49/143; Engine5626|Preset no cambia venue; defaultFeeMode preview, useReal metadata no controla ledger; reales por B1|
|Cooldown|Asset cooldownMinutesBetweenBuys|Minutos1-1440 UI/validación PATCH|HTTP paresBTC30/ETH60 y payload inválido; no afterClose inventado|AvanzadoTab; Engine3609/6894|Persistido y consumido entre compras, ámbito por par|
|Ejecución avanzada|Local EjecucionTab|Simple; child_orders/TWAP/adaptive son preview|UI5+HTTP readback; callbackfakeéxito ya no usado|Panel no tiene mutación avanzada separada|Solo visual/no activo: ni venue/orderType/slippage/retries ni fraccionamiento activados|

Los18 campos sin consumidor del inventario antiguo no se activaron ni se convirtieron por inferencia en controles operativos. Varios ya no se exponen en la página actual. Fail-safe/OCO: distinguir mecanismos programados de controles editables o de órdenes OCO nativas; no habilitados ni reimplementados en P1. Fees reales nunca se sustituyen por las preferencias de estimación.

---
## Instantánea histórica original preservada

# IDCA Semantic Parameter Inventory

Generated: 2026-12-07T00:20:15.606Z

Schema HEAD: 4392aab607b820205da0e42eff45b1806077a290
Schema SHA256: 84cf6b948dd94d2045fda892e0b55bfeb2a8dd5701bef51507f6ae1882fca0eb

## Summary

- Total fields: 91 (global: 60, asset: 31)
- Category A (essential): 16
- Category B (advanced): 34
- Category C (UI/metadata/candidates): 41
- Fields with no static consumer: 18

## Limitations

- Static property references do not prove effective runtime consumption.
- Endpoint paths are inferred from route conventions and require verification.
- Allowed ranges are heuristics; authoritative limits are enforced in engine code.
- REAL/SHADOW applicability depends on runtime mode and is not fully resolved statically.

## Category A — Essential controls

### enabled (global)
- Visible: Enabled
- Unit: boolean
- Default: false
- Consumer: server/services/institutionalDca/IdcaEngine.ts, server/routes/institutionalDca.routes.ts
- Risk: high
- State: active_candidate

### mode (global)
- Visible: Mode
- Unit: enum/text
- Default: "disabled"
- Consumer: server/services/institutionalDca/IdcaEngine.ts, server/services/institutionalDca/IdcaLiveAtomicApply.ts, server/services/institutionalDca/IdcaLiveExecutionGuard.ts, server/services/institutionalDca/IdcaRepository.ts, client/src/components/idca/IdcaCycleExitModal.tsx, server/routes/institutionalDca.routes.ts
- Risk: high
- State: active_candidate

### allocatedCapitalUsd (global)
- Visible: Allocated Capital Usd
- Unit: USD
- Default: "1000.00"
- Consumer: server/services/institutionalDca/IdcaEngine.ts, server/services/institutionalDca/IdcaRepository.ts
- Risk: high
- State: active_candidate

### enabled (asset)
- Visible: Enabled
- Unit: boolean
- Default: true
- Consumer: server/services/institutionalDca/IdcaEngine.ts, server/routes/institutionalDca.routes.ts
- Risk: high
- State: active_candidate

### minDipPct (asset)
- Visible: Min Dip Pct
- Unit: %
- Default: "2.00"
- Consumer: server/services/institutionalDca/IdcaEngine.ts, server/routes/institutionalDca.routes.ts
- Risk: high
- State: active_candidate

### reboundMinPct (asset)
- Visible: Rebound Min Pct
- Unit: %
- Default: "0.30"
- Consumer: server/services/institutionalDca/IdcaEngine.ts, server/routes/institutionalDca.routes.ts
- Risk: high
- State: active_candidate

### vwapEnabled (asset)
- Visible: Vwap Enabled
- Unit: boolean
- Default: false
- Consumer: server/services/institutionalDca/IdcaEngine.ts, server/routes/institutionalDca.routes.ts
- Risk: high
- State: active_candidate

### safetyOrdersJson (asset)
- Visible: Safety Orders Json
- Unit: JSON object
- Default: [
    { dipPct: 2.0, sizePctOfAssetBudget: 25 },
    { dipPct: 4.0, sizePctOfAssetBudget: 25 },
    { dipPct: 6.0, sizePctOfAssetBudget: 25 },
    { dipPct: 8.0, sizePctOfAssetBudget: 25 },
  ]
- Consumer: server/services/institutionalDca/IdcaEngine.ts, server/routes/institutionalDca.routes.ts
- Risk: high
- State: active_candidate

### maxSafetyOrders (asset)
- Visible: Max Safety Orders
- Unit: integer
- Default: 4
- Consumer: server/services/institutionalDca/IdcaEngine.ts
- Risk: high
- State: active_candidate

### ladderAtrpEnabled (asset)
- Visible: Ladder Atrp Enabled
- Unit: boolean
- Default: false
- Consumer: server/services/institutionalDca/IdcaEngine.ts, server/routes/institutionalDca.routes.ts
- Risk: high
- State: active_candidate

### entryMode (asset)
- Visible: Entry Mode
- Unit: enum/text
- Default: "assisted_entry"
- Consumer: server/services/institutionalDca/IdcaEngine.ts, server/routes/institutionalDca.routes.ts
- Risk: high
- State: active_candidate

### takeProfitPct (asset)
- Visible: Take Profit Pct
- Unit: %
- Default: "4.00"
- Consumer: server/services/institutionalDca/IdcaEngine.ts
- Risk: high
- State: active_candidate

### trailingPct (asset)
- Visible: Trailing Pct
- Unit: %
- Default: "1.20"
- Consumer: server/services/institutionalDca/IdcaEngine.ts, server/routes/institutionalDca.routes.ts
- Risk: high
- State: active_candidate

### breakevenEnabled (asset)
- Visible: Breakeven Enabled
- Unit: boolean
- Default: true
- Consumer: static references only; runtime consumer unverified
- Risk: high
- State: active_candidate

### cooldownMinutesBetweenBuys (asset)
- Visible: Cooldown Minutes Between Buys
- Unit: integer
- Default: 180
- Consumer: server/services/institutionalDca/IdcaEngine.ts
- Risk: high
- State: active_candidate

### maxCycleDurationHours (asset)
- Visible: Max Cycle Duration Hours
- Unit: hours
- Default: 720
- Consumer: server/services/institutionalDca/IdcaEngine.ts
- Risk: high
- State: active_candidate

## Category B — Advanced controls

- **maxModuleExposurePct** (global) — Maximum exposure of the whole module as % of allocated capital. [%, default "80.00"]
- **maxAssetExposurePct** (global) — Maximum exposure per asset as % of allocated capital. [%, default "50.00"]
- **maxModuleDrawdownPct** (global) — Maximum allowed drawdown for the module before blocking. [%, default "15.00"]
- **schedulerIntervalSeconds** (global) — Interval between scheduler ticks in seconds. [seconds, default 60]
- **schedulerIdleSeconds** (global) — Scheduler delay when idle in seconds. [seconds, default 900]
- **schedulerActiveSeconds** (global) — Scheduler delay when active in seconds. [seconds, default 300]
- **schedulerProtectedSeconds** (global) — Scheduler delay when protected in seconds. [seconds, default 120]
- **localHighLookbackMinutes** (global) — Lookback window for local high detection in minutes. [minutes, default 1440]
- **smartModeEnabled** (global) — Enable smart/adaptive mode heuristics. [boolean, default true]
- **volatilityTrailingEnabled** (global) — Enable volatility-based trailing stop. [boolean, default true]
- **adaptiveTpEnabled** (global) — Enable adaptive take-profit targets. [boolean, default true]
- **adaptivePositionSizingEnabled** (global) — Enable adaptive position sizing. [boolean, default true]
- **btcMarketGateForEthEnabled** (global) — Use BTC market conditions to gate ETH entries. [boolean, default true]
- **minTrailingPctBtc** (global) — Minimum trailing stop percentage for BTC. [decimal, default "0.50"]
- **maxTrailingPctBtc** (global) — Maximum trailing stop percentage for BTC. [decimal, default "2.50"]
- **minTrailingPctEth** (global) — Minimum trailing stop percentage for ETH. [decimal, default "0.80"]
- **maxTrailingPctEth** (global) — Maximum trailing stop percentage for ETH. [decimal, default "3.50"]
- **marketScoreWeightsJson** (global) — JSON weights for market scoring factors. [JSON object, default {
    ema20_distance: 15, ema50_distance: 10, ema20_slope: 10, ema50_slope: 10,
    rsi: 15, relative_volume: 10, drawdown_from_high: 15, btc_condition: 15,
  }]
- **partialTpMinPct** (global) — Minimum partial take-profit percentage. [%, default "20.00"]
- **partialTpMaxPct** (global) — Maximum partial take-profit percentage. [%, default "50.00"]
- **simulationInitialBalanceUsd** (global) — Initial balance for simulation mode in USD. [USD, default "10000.00"]
- **simulationFeePct** (global) — Simulated trading fee percentage. [%, default "0.400"]
- **simulationSlippagePct** (global) — Simulated slippage percentage. [%, default "0.100"]
- **simulationTelegramEnabled** (global) — Send Telegram notifications for simulation events. [boolean, default false]
- **idcaDynamicAnchorEnabled** (global) — Enable dynamic anchor pricing for IDCA. [boolean, default true]
- **idcaDynamicAnchorFallbackToLegacy** (global) — Fallback to legacy anchor if dynamic anchor fails. [boolean, default true]
- **idcaDynamicAnchorEmergencyDisable** (global) — Emergency disable switch for dynamic anchor. [boolean, default false]
- **dipReference** (asset) — Reference price type for dip calculation. [text, default "hybrid"]
- **vwapDynamicSafetyEnabled** (asset) — Enable dynamic safety with VWAP. [boolean, default false]
- **dynamicTakeProfit** (asset) — Enable dynamic take-profit calculation. [boolean, default true]
- **protectionActivationPct** (asset) — Percentage move to activate protection. [%, default "1.00"]
- **beNetBufferPct** (asset) — Net buffer percentage for breakeven. [%, default "0.30"]
- **trailingActivationPct** (asset) — Percentage move to activate trailing stop. [%, default "3.50"]
- **trailingMarginPct** (asset) — Margin percentage for trailing stop. [%, default "1.50"]

## Category C — UI / metadata / simplification candidates

- **id** (global) — Primary key / row identifier. [identifier, refs=511]
- **protectPrincipal** (global) — Flag to protect principal capital from losses. [boolean, refs=0]
- **reinvestMode** (global) — How profits are reinvested (none, partial, full, etc.). [enum/text, refs=0]
- **maxCombinedBtcExposurePct** (global) — Maximum combined BTC exposure across modules. [%, refs=0]
- **maxCombinedEthExposurePct** (global) — Maximum combined ETH exposure across modules. [%, refs=0]
- **blockOnBreakdown** (global) — Block new entries when market structure breaks down. [boolean, refs=0]
- **blockOnHighSpread** (global) — Block new entries when bid-ask spread is too high. [boolean, refs=0]
- **blockOnSellPressure** (global) — Block new entries when sell pressure is detected. [boolean, refs=0]
- **learningWindowCycles** (global) — Number of cycles used for learning/analytics window. [integer, refs=0]
- **learningAutoApply** (global) — Automatically apply learned parameter adjustments. [boolean, refs=0]
- **minTpPctBtc** (global) — Minimum take-profit percentage for BTC. [decimal, refs=0]
- **maxTpPctBtc** (global) — Maximum take-profit percentage for BTC. [decimal, refs=0]
- **minTpPctEth** (global) — Minimum take-profit percentage for ETH. [decimal, refs=0]
- **maxTpPctEth** (global) — Maximum take-profit percentage for ETH. [decimal, refs=0]
- **eventRetentionDays** (global) — Days to retain event logs. [days, refs=0]
- **orderArchiveDays** (global) — Days to retain archived orders. [days, refs=0]
- **telegramEnabled** (global) — Enable Telegram notifications. [boolean, refs=6]
- **telegramChatId** (global) — Telegram chat/channel ID for notifications. [identifier, refs=17]
- **telegramThreadId** (global) — Telegram forum topic/thread ID. [identifier, refs=43]
- **telegramSummaryMode** (global) — Summary notification mode (off, daily, weekly, etc.). [enum/text, refs=0]
- **telegramCooldownSeconds** (global) — Cooldown between Telegram notifications in seconds. [seconds, refs=2]
- **telegramAlertTogglesJson** (global) — JSON toggles for specific Telegram alerts. [JSON object, refs=5]
- **dynamicTpConfigJson** (global) — JSON configuration for dynamic take-profit. [JSON object, refs=2]
- **plusConfigJson** (global) — JSON configuration for PLUS/advanced features. [JSON object, refs=2]
- **recoveryConfigJson** (global) — JSON configuration for recovery logic. [JSON object, refs=2]
- **entryUiJson** (global) — JSON configuration for entry UI display. [JSON object, refs=7]
- **telegramUiJson** (global) — JSON configuration for Telegram UI display. [JSON object, refs=3]
- **executionFeesJson** (global) — JSON configuration for execution fee assumptions. [JSON object, refs=7]
- **createdAt** (global) — Row creation timestamp. [timestamp, refs=22]
- **updatedAt** (global) — Row last-updated timestamp. [timestamp, refs=7]
- **id** (asset) — Primary key / row identifier. [identifier, refs=511]
- **pair** (asset) — Trading pair identifier (e.g., BTC/USD, ETH/USD). [text, refs=412]
- **requireReboundConfirmation** (asset) — Require price rebound confirmation before entry. [boolean, refs=13]
- **trailingBuyEnabled** (asset) — Enable trailing buy orders. [boolean, refs=0]
- **ladderAtrpConfigJson** (asset) — JSON configuration for ladder ATRP. [JSON object, refs=16]
- **trailingBuyLevel1ConfigJson** (asset) — JSON configuration for trailing buy level 1. [JSON object, refs=2]
- **dynamicDistanceConfigJson** (asset) — JSON configuration for dynamic distance. [JSON object, refs=12]
- **dynamicReboundConfigJson** (asset) — JSON configuration for dynamic rebound. [JSON object, refs=3]
- **partialTakeProfitPct** (asset) — Partial take-profit percentage. [%, refs=0]
- **createdAt** (asset) — Row creation timestamp. [timestamp, refs=22]
- **updatedAt** (asset) — Row last-updated timestamp. [timestamp, refs=7]

## No static consumer found

- protectPrincipal
- reinvestMode
- maxCombinedBtcExposurePct
- maxCombinedEthExposurePct
- blockOnBreakdown
- blockOnHighSpread
- blockOnSellPressure
- learningWindowCycles
- learningAutoApply
- minTpPctBtc
- maxTpPctBtc
- minTpPctEth
- maxTpPctEth
- eventRetentionDays
- orderArchiveDays
- telegramSummaryMode
- trailingBuyEnabled
- partialTakeProfitPct
