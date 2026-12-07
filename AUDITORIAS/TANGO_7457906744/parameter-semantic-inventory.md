# IDCA Semantic Parameter Inventory

Generated: 2026-12-07T00:04:36.901Z

Schema HEAD: 4392aab607b820205da0e42eff45b1806077a290
Schema SHA256: 84cf6b948dd94d2045fda892e0b55bfeb2a8dd5701bef51507f6ae1882fca0eb

## Summary

- Total fields: 91 (global: 60, asset: 31)
- Category A (essential): 18
- Category B (advanced): 49
- Category C (UI/metadata/candidates): 24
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

### trailingBuyEnabled (asset)
- Visible: Trailing Buy Enabled
- Unit: boolean
- Default: true
- Consumer: none found
- Risk: high
- State: no_static_consumer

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

### partialTakeProfitPct (asset)
- Visible: Partial Take Profit Pct
- Unit: %
- Default: "30.00"
- Consumer: none found
- Risk: high
- State: no_static_consumer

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

- **protectPrincipal** (global) — Flag to protect principal capital from losses. [boolean, default true]
- **reinvestMode** (global) — How profits are reinvested (none, partial, full, etc.). [enum/text, default "none"]
- **maxModuleExposurePct** (global) — Maximum exposure of the whole module as % of allocated capital. [%, default "80.00"]
- **maxAssetExposurePct** (global) — Maximum exposure per asset as % of allocated capital. [%, default "50.00"]
- **maxModuleDrawdownPct** (global) — Maximum allowed drawdown for the module before blocking. [%, default "15.00"]
- **maxCombinedBtcExposurePct** (global) — Maximum combined BTC exposure across modules. [%, default "40.00"]
- **maxCombinedEthExposurePct** (global) — Maximum combined ETH exposure across modules. [%, default "30.00"]
- **blockOnBreakdown** (global) — Block new entries when market structure breaks down. [boolean, default true]
- **blockOnHighSpread** (global) — Block new entries when bid-ask spread is too high. [boolean, default true]
- **blockOnSellPressure** (global) — Block new entries when sell pressure is detected. [boolean, default true]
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
- **learningWindowCycles** (global) — Number of cycles used for learning/analytics window. [integer, default 20]
- **learningAutoApply** (global) — Automatically apply learned parameter adjustments. [boolean, default false]
- **minTrailingPctBtc** (global) — Minimum trailing stop percentage for BTC. [decimal, default "0.50"]
- **maxTrailingPctBtc** (global) — Maximum trailing stop percentage for BTC. [decimal, default "2.50"]
- **minTrailingPctEth** (global) — Minimum trailing stop percentage for ETH. [decimal, default "0.80"]
- **maxTrailingPctEth** (global) — Maximum trailing stop percentage for ETH. [decimal, default "3.50"]
- **minTpPctBtc** (global) — Minimum take-profit percentage for BTC. [decimal, default "2.00"]
- **maxTpPctBtc** (global) — Maximum take-profit percentage for BTC. [decimal, default "6.00"]
- **minTpPctEth** (global) — Minimum take-profit percentage for ETH. [decimal, default "2.50"]
- **maxTpPctEth** (global) — Maximum take-profit percentage for ETH. [decimal, default "8.00"]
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
- **eventRetentionDays** (global) — Days to retain event logs. [days, default 90]
- **orderArchiveDays** (global) — Days to retain archived orders. [days, default 180]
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
- **ladderAtrpConfigJson** (asset) — JSON configuration for ladder ATRP. [JSON object, refs=16]
- **trailingBuyLevel1ConfigJson** (asset) — JSON configuration for trailing buy level 1. [JSON object, refs=2]
- **dynamicDistanceConfigJson** (asset) — JSON configuration for dynamic distance. [JSON object, refs=12]
- **dynamicReboundConfigJson** (asset) — JSON configuration for dynamic rebound. [JSON object, refs=3]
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
