import { KrakenService } from "./kraken";
import { TelegramService } from "./telegram";
import { krakenRateLimiter } from "../utils/krakenRateLimiter";
import { botLogger } from "./botLogger";
import { storage } from "../storage";
import { log } from "../utils/logger";
import { aiService, AiFeatures } from "./aiService";
import { environment } from "./environment";
import { fifoMatcher } from "./fifoMatcher";
import { toConfidencePct, toConfidenceUnit } from "../utils/confidence";
import { type InsertTrade, type Trade, dryRunTrades } from "@shared/schema";
import { db } from "../db";
import { eq, and, desc, lt } from "drizzle-orm";
import { buildTradeId } from "../utils/tradeId";
import { classifyExitReason } from "../utils/exitReasonClassifier";
import { ExchangeFactory, type ExchangeType } from "./exchanges/ExchangeFactory";
import type { IExchangeService, OHLC } from "./exchanges/IExchangeService";
import { MarketDataService, type Timeframe } from "./MarketDataService";
import { configService } from "./ConfigService";
import type { TradingConfig } from "@shared/config-schema";
import { defaultFeatureFlags, type FeatureFlags } from "@shared/config-schema";
import { signalAccumulator, ACCUMULATOR_THRESHOLD, type AccumulatedSignal } from "./signalAccumulator";
import { errorAlertService, ErrorAlertService } from "./ErrorAlertService";
import { markupTracker } from "./MarkupTracker";
import { ExitManager, type IExitManagerHost, type OpenPosition as ExitOpenPosition, type ConfigSnapshot as ExitConfigSnapshot, type ExitReason as ExitExitReason, type FeeGatingResult as ExitFeeGatingResult } from "./exitManager";
import { smartExitEngine, type SmartExitConfig, type SmartExitMarketData, type SmartExitPosition, type SmartExitDecision, type EntryContext } from "./SmartExitEngine";
import { smartExitStateManager, type StateTransition } from "./SmartExitStateManager";
import { checkCapitalEfficiencyGate, type CapitalEfficiencyGateInput } from "./capitalEfficiencyGate";
import {
  calculateEMA as _calculateEMA,
  calculateRSI as _calculateRSI,
  calculateVolatility as _calculateVolatility,
  calculateMACD as _calculateMACD,
  calculateBollingerBands as _calculateBollingerBands,
  calculateATR as _calculateATR,
  calculateATRPercent as _calculateATRPercent,
  detectAbnormalVolume as _detectAbnormalVolume,
  wilderSmooth as _wilderSmooth,
  calculateADX as _calculateADX,
  type PriceData,
  type OHLCCandle,
} from "./indicators";
import {
  detectMarketRegime as _detectMarketRegime,
  getRegimeAdjustedParams as _getRegimeAdjustedParams,
  calculateAtrBasedExits as _calculateAtrBasedExits,
  shouldPauseEntriesDueToRegime as _shouldPauseEntriesDueToRegime,
  REGIME_PRESETS,
  REGIME_CONFIG,
  type MarketRegime,
  type RegimeAnalysis,
  type RegimePreset,
} from "./regimeDetection";
import { RegimeManager, type IRegimeManagerHost } from "./regimeManager";
import { SpreadFilter, type ISpreadFilterHost } from "./spreadFilter";
import {
  MtfAnalyzer,
  analyzeTimeframeTrend as _analyzeTimeframeTrend,
  analyzeMultiTimeframe as _analyzeMultiTimeframe,
  type MultiTimeframeData,
  type TrendAnalysis,
} from "./mtfAnalysis";
import {
  momentumStrategy as _momentumStrategy,
  meanReversionStrategy as _meanReversionStrategy,
  scalpingStrategy as _scalpingStrategy,
  gridStrategy as _gridStrategy,
  momentumCandlesStrategy as _momentumCandlesStrategy,
  meanReversionSimpleStrategy as _meanReversionSimpleStrategy,
  applyMTFFilter as _applyMTFFilter,
  type TradeSignal,
} from "./strategies";
import {
  evaluateMomentumExpansion,
  type MomentumExpansionContext,
  type MomentumExpansionResult,
} from "./MomentumExpansionDetector";
import {
  buildEntryDecisionContext,
  validateEntryMetrics,
  evaluateHardGuards,
  runUnifiedEntryGate,
  type EntryDecisionContext,
  type UnifiedEntryGateResult,
} from "./EntryDecisionContext";
import {
  buildTimeStopAlertMessage as _buildTimeStopAlertMessage,
  sendTimeStopAlert as _sendTimeStopAlert,
  checkExpiredTimeStopPositions as _checkExpiredTimeStopPositions,
  forceTimeStopAlerts as _forceTimeStopAlerts,
  type IAlertBuilderHost,
  type AlertExitConfig,
} from "./alertBuilder";
import { marketMetricsService, marketMetricsEngine } from "./marketMetrics";
import { buildEffectiveDecisionContext } from "./ai/EffectiveDecisionContextBuilder";

// TradeSignal imported from ./strategies

interface RiskConfig {
  maxTradeUSD: number;
}

const RISK_LEVELS: Record<string, RiskConfig> = {
  low: {
    maxTradeUSD: 20,
  },
  medium: {
    maxTradeUSD: 50,
  },
  high: {
    maxTradeUSD: 100,
  },
};

const DUST_THRESHOLD_USD = 5; // Minimum USD value to attempt selling

const SMALL_ACCOUNT_FACTOR = 0.95;

// Fee structure (taker fees for market orders)
// NOTA: Bot es MARKET-only = 100% taker
// Kraken Pro tier base: 0.40% taker
// Revolut X: 0.09% taker
const KRAKEN_FEE_PCT = 0.40; // Fallback/default - use getTakerFeePct() for dynamic value
const SLIPPAGE_BUFFER_PCT = 0.20; // Buffer adicional para slippage en market orders
const MIN_PROFIT_MULTIPLIER = 2; // Take-profit debe ser al menos 2x las fees

// Dynamic fee helper - gets fee from active trading exchange
function getTakerFeePct(): number {
  try {
    const fees = ExchangeFactory.getTradingExchangeFees();
    return fees.takerFeePct;
  } catch {
    return KRAKEN_FEE_PCT; // Fallback to Kraken fees
  }
}
function getRoundTripFeePct(): number {
  return getTakerFeePct() * 2;
}

function getRoundTripWithBufferPct(): number {
  return getRoundTripFeePct() + SLIPPAGE_BUFFER_PCT;
}

// Defensive improvements
// MAX_SPREAD_PCT removed — spread threshold now comes from bot config (dynamicSpread)
const TRADING_HOURS_START = 8; // UTC - inicio de horario de trading
const TRADING_HOURS_END = 22; // UTC - fin de horario de trading
const POST_STOPLOSS_COOLDOWN_MS = 30 * 60 * 1000; // 30 min cooldown tras stop-loss
const CONFIDENCE_SIZING_THRESHOLDS = {
  high: { min: 0.8, factor: 1.0 },    // 100% del monto
  medium: { min: 0.7, factor: 0.75 }, // 75% del monto
  low: { min: 0.6, factor: 0.5 },     // 50% del monto
};

// SMART_GUARD: umbral absoluto mínimo para evitar comisiones absurdas
const SG_ABSOLUTE_MIN_USD = 20;

// === VALIDACIÓN CENTRALIZADA DE MÍNIMOS (fuente única de verdad) ===
// Reason codes para SMART_GUARD sizing
type SmartGuardReasonCode = 
  | "SMART_GUARD_BLOCKED_BELOW_EXCHANGE_MIN"   // saldo < floorUsd (hard block)
  | "SMART_GUARD_BLOCKED_AFTER_FEE_CUSHION"    // availableAfterCushion < floorUsd
  | "SMART_GUARD_ENTRY_USING_CONFIG_MIN"       // saldo >= sgMinEntryUsd, usando sgMinEntryUsd
  | "SMART_GUARD_ENTRY_FALLBACK_TO_AVAILABLE"; // saldo < sgMinEntryUsd, usando saldo disponible

// === PAIR_DECISION_TRACE: Enum y contexto para diagnóstico ===
type BlockReasonCode = 
  | "NO_SIGNAL"               // No hay señal de la estrategia
  | "COOLDOWN"                // Par en cooldown
  | "STOPLOSS_COOLDOWN"       // Cooldown post stop-loss
  | "MAX_LOTS_PER_PAIR"       // Máximo lotes por par alcanzado
  | "REGIME_PAUSE"            // Régimen TRANSITION - pausa entradas
  | "MIN_ORDER_USD"           // Order < minOrderUsd configurado
  | "MIN_ORDER_ABSOLUTE"      // Order < mínimo absoluto ($20)
  | "EXPOSURE_LIMIT"          // Límite de exposición alcanzado
  | "SPREAD_TOO_HIGH"         // Spread > máximo permitido
  | "TRADING_HOURS"           // Fuera de horario de trading
  | "SIGNALS_THRESHOLD"       // No alcanza minSignals requerido
  | "CONFIDENCE_LOW"          // Confianza < umbral mínimo
  | "REGIME_ERROR"            // Error detectando régimen
  | "DAILY_LIMIT"             // Límite de pérdida diaria alcanzado
  | "TRADING_DISABLED"         // Kill-switch por env
  | "POSITIONS_INCONSISTENT"   // Fail-closed: trades bot recientes pero sin open positions
  | "SELL_BLOCKED"            // SELL bloqueado por SMART_GUARD
  | "RSI_OVERBOUGHT"          // BUY bloqueado por RSI >= 70
  | "RSI_OVERSOLD"            // SELL bloqueado por RSI <= 30
  | "NO_POSITION"             // Sin posición para vender
  | "STALE_CANDLE_BLOCK"      // Vela obsoleta (timing gate)
  | "CHASE_BLOCK"             // Precio se alejó del cierre de vela (chase gate)
  | "AI_FILTER_BLOCK"         // Bloqueado por filtro ML predictivo
  | "HARD_GUARD"              // Bloqueado por unified entry gate (runUnifiedEntryGate)
  | "ENTRY_COOLDOWN"          // Anti-burst cooldown between entries
  | "TOO_CLOSE_TO_EXISTING"   // Price too close to nearest open lot
  | "SAME_CANDLE_DEDUP"       // Same candle already used for entry
  | "SMART_GUARD_MAX_LOTS_REACHED" // Max open lots per pair (SMART_GUARD)
  | "SINGLE_MODE_POSITION_EXISTS"  // Single mode, position already open
  | "ALLOWED";                // Señal permitida (no bloqueada)

type SmartGuardDecision = "ALLOW" | "BLOCK" | "SKIP" | "NOOP";

interface DecisionTraceContext {
  scanId: string;
  scanTime: string;
  pair: string;
  regime: string | null;
  regimeReason: string | null;
  selectedStrategy: string | null;
  rawSignal: "BUY" | "SELL" | "NONE";
  rawReason: string | null;
  signalsCount: number | null;
  minSignalsRequired: number | null;
  exposureAvailableUsd: number;
  computedOrderUsd: number;
  minOrderUsd: number;
  allowSmallerEntries: boolean;
  openLotsThisPair: number;
  maxLotsPerPair: number;
  smartGuardDecision: SmartGuardDecision;
  blockReasonCode: BlockReasonCode;
  blockDetails: Record<string, any> | null;
  finalSignal: "BUY" | "SELL" | "NONE";
  finalReason: string;
  // Campos de diagnóstico para ciclos intermedios
  isIntermediateCycle?: boolean;
  lastCandleClosedAt?: string | null;
  lastFullEvaluationAt?: string | null;
  lastRegimeUpdateAt?: string | null;
  // Campos de observabilidad Router FASE 1
  regimeRouterEnabled?: boolean | null;
  feeCushionEffectivePct?: number | null;
  // Campos de diagnóstico D2/MINI-B (enriquecidos en emitPairDecisionTrace)
  spreadDiag?: { markupSource: string; markupPct: number; markupSamples: number; markupEma: number } | null;
  timingDiag?: { candleAgeSec: number; lastCandleCloseIso: string | null } | null;
  // FASE 9: Adaptive Momentum Engine diagnostics
  signalScore?: number | null;                 // Weighted indicator score (FASE 5)
  signalVolumeRatio?: number | null;           // lastCandle.vol / avg10Vol (FASE 7)
  priceAcceleration?: number | null;           // Price momentum acceleration (FASE 8)
  accumBuyScore?: number | null;               // Running buy accumulator score (FASE 3)
  accumSellScore?: number | null;              // Running sell accumulator score (FASE 3)
  regimeCandidate?: string | null;             // Pending candidate regime (FASE 4)
  regimeCandidateCount?: number | null;        // Consecutive confirmations of candidate (FASE 4)
  atrPct?: number | null;                      // ATR% used for MTF dynamic calibration (FASE 6)
  volumeOverrideTriggered?: boolean | null;    // FASE 7: MTF skipped due to volume spike
  priceAccelBlocked?: boolean | null;          // FASE 8: Trade blocked by price acceleration filter
  volumeBreakoutOverride?: boolean | null;     // FASE 9: MTF rejection overridden by extreme volume breakout
  featureFlagsActive?: string[] | null;        // List of currently enabled feature flags
}

// Cache para datos del último análisis completo por par (sin llamadas API extra)
interface LastFullAnalysisCache {
  regime: string;
  regimeReason: string;
  selectedStrategy: string;
  signalsCount: number;
  minSignalsRequired: number;
  rawSignal: "BUY" | "SELL" | "NONE";
  rawReason: string;
  confidence: number;
  lastCandle: OHLCCandle | null;
  candleClosedAt: string;
  evaluatedAt: string;
  regimeUpdatedAt: string;
  regimeRouterEnabled?: boolean;
  feeCushionEffectivePct?: number | null;
}

interface MinimumValidationParams {
  positionMode: string;
  orderUsdFinal: number;
  orderUsdProposed: number;
  usdDisponible: number;
  exposureAvailable: number;
  pair: string;
  sgMinEntryUsd?: number;
  sgAllowUnderMin?: boolean; // DEPRECATED - se ignora (siempre auto fallback)
  dryRun?: boolean;
  env?: string;
  floorUsd?: number;
  availableAfterCushion?: number;
}

interface MinimumValidationResult {
  valid: boolean;
  skipReason?: SmartGuardReasonCode | "MIN_ORDER_ABSOLUTE" | "MIN_ORDER_USD";
  reasonCode?: SmartGuardReasonCode;
  message?: string;
  meta?: Record<string, any>;
}

function validateMinimumsOrSkip(params: MinimumValidationParams): MinimumValidationResult {
  const {
    positionMode,
    orderUsdFinal,
    orderUsdProposed,
    usdDisponible,
    exposureAvailable,
    pair,
    sgMinEntryUsd = 100,
    sgAllowUnderMin = true, // DEPRECATED - ignorado
    dryRun = false,
    env = "UNKNOWN",
    floorUsd,
    availableAfterCushion,
  } = params;

  const effectiveFloor = floorUsd ?? SG_ABSOLUTE_MIN_USD;

  const meta = {
    pair,
    usdDisponible,
    orderUsdProposed,
    orderUsdFinal,
    sgMinEntryUsd,
    sgAllowUnderMin_DEPRECATED: sgAllowUnderMin,
    exposureAvailable,
    env,
    dryRun,
    absoluteMinUsd: SG_ABSOLUTE_MIN_USD,
    floorUsd: effectiveFloor,
    availableAfterCushion,
  };

  // REGLA 0: Capital efficiency — sgAllowUnderMin=false means block if < sgMinEntryUsd
  if (positionMode === "SMART_GUARD" && !sgAllowUnderMin && orderUsdFinal < sgMinEntryUsd) {
    return {
      valid: false,
      skipReason: "MIN_ORDER_USD",
      reasonCode: "SMART_GUARD_BLOCKED_BELOW_EXCHANGE_MIN",
      message: `Compra bloqueada: tamaño $${orderUsdFinal.toFixed(2)} inferior al mínimo configurado $${sgMinEntryUsd.toFixed(2)}. No merece ocupar un lote.`,
      meta,
    };
  }

  // REGLA 1: Hard block - si orderUsdFinal < floorUsd (exchange min + absoluto)
  if (orderUsdFinal < effectiveFloor) {
    return {
      valid: false,
      skipReason: "SMART_GUARD_BLOCKED_BELOW_EXCHANGE_MIN",
      reasonCode: "SMART_GUARD_BLOCKED_BELOW_EXCHANGE_MIN",
      message: `Trade bloqueado: orderUsdFinal $${orderUsdFinal.toFixed(2)} < floorUsd $${effectiveFloor.toFixed(2)} (mín exchange + absoluto)`,
      meta,
    };
  }

  // REGLA 2: Hard block - si availableAfterCushion < floorUsd (fee cushion applied)
  if (availableAfterCushion !== undefined && availableAfterCushion < effectiveFloor) {
    return {
      valid: false,
      skipReason: "SMART_GUARD_BLOCKED_AFTER_FEE_CUSHION",
      reasonCode: "SMART_GUARD_BLOCKED_AFTER_FEE_CUSHION",
      message: `Trade bloqueado: availableAfterCushion $${availableAfterCushion.toFixed(2)} < floorUsd $${effectiveFloor.toFixed(2)}`,
      meta,
    };
  }

  // Fallback para modos no-SMART_GUARD
  if (orderUsdFinal < SG_ABSOLUTE_MIN_USD) {
    return {
      valid: false,
      skipReason: "MIN_ORDER_ABSOLUTE",
      message: `Trade bloqueado: orderUsdFinal $${orderUsdFinal.toFixed(2)} < mínimo absoluto $${SG_ABSOLUTE_MIN_USD}`,
      meta,
    };
  }

  return { valid: true };
}

interface ConfigSnapshot {
  stopLossPercent: number;
  takeProfitPercent: number;
  trailingStopEnabled: boolean;
  trailingStopPercent: number;
  positionMode: string;
  // SMART_GUARD specific fields (only populated when positionMode === "SMART_GUARD")
  sgMinEntryUsd?: number;
  sgAllowUnderMin?: boolean;
  sgBeAtPct?: number;
  sgFeeCushionPct?: number;
  sgFeeCushionAuto?: boolean;
  sgTrailStartPct?: number;
  sgTrailDistancePct?: number;
  sgTrailStepPct?: number;
  sgTpFixedEnabled?: boolean;
  sgTpFixedPct?: number;
  sgScaleOutEnabled?: boolean;
  sgScaleOutPct?: number;
  sgMinPartUsd?: number;
  sgScaleOutThreshold?: number;
}

interface OpenPosition {
  venueOrderId?: string;
  lotId: string; // Unique identifier for this lot (multi-lot support)
  pair: string; // Pair for this position
  amount: number;
  entryPrice: number;
  entryFee: number; // Fee paid at entry for accurate P&L (two legs)
  highestPrice: number;
  openedAt: number;
  entryStrategyId: string;
  entrySignalTf: string;
  signalConfidence?: number;
  signalReason?: string;
  aiSampleId?: number;
  entryMode?: string;
  configSnapshot?: ConfigSnapshot;
  // SMART_GUARD dynamic state
  sgBreakEvenActivated?: boolean;
  sgCurrentStopPrice?: number;
  sgTrailingActivated?: boolean;
  sgScaleOutDone?: boolean;
  // Adaptive Exit Engine state per lot
  timeStopDisabled?: boolean;
  timeStopExpiredAt?: number; // Timestamp when time-stop expired (for UI/alerts)
  beProgressiveLevel?: number; // Break-even progressive level (0, 1, 2, 3)
  // Smart Exit Engine: entry context snapshot
  entryContext?: EntryContext;
  // R9: Immutable per-position provenance — "REAL" or "DRY_RUN"
  // Set at construction, never changed by global mode toggles.
  executionProvenance?: "REAL" | "DRY_RUN";
}

// === ADAPTIVE EXIT ENGINE TYPES ===
type ExitReason = 
  | "STOP_LOSS"           // Risk exit - always allowed
  | "EMERGENCY_SL"        // Risk exit - always allowed
  | "DAILY_LOSS_LIMIT"    // Risk exit - always allowed
  | "TIME_STOP_HARD"      // Risk exit - always allowed
  | "TAKE_PROFIT"         // Profit exit - subject to fee-gating
  | "TRAILING_STOP"       // Profit exit - subject to fee-gating
  | "BREAK_EVEN"          // Profit exit - subject to fee-gating
  | "TIME_STOP_SOFT"      // Profit exit - subject to fee-gating
  | "SCALE_OUT";          // Profit exit - subject to fee-gating

interface FeeGatingResult {
  allowed: boolean;
  grossPnlPct: number;
  minCloseNetPct: number;
  estimatedNetPct: number;
  reason: string;
}

function generateLotId(pair: string): string {
  const timestamp = Date.now();
  const random = Math.random().toString(36).substring(2, 8);
  return `LOT-${pair.replace("/", "")}-${timestamp}-${random}`;
}

interface CandleTrackingState {
  lastEvaluatedCandleTs: number;
  lastEvaluatedPair: string;
}


export class TradingEngine {
  private krakenService: KrakenService;
  private telegramService: TelegramService;
  private isRunning: boolean = false;
  private intervalId: NodeJS.Timeout | null = null;
  private priceHistory: Map<string, PriceData[]> = new Map();
  private lastTradeTime: Map<string, number> = new Map();
  private openPositions: Map<string, OpenPosition> = new Map(); // Key is lotId for multi-lot support
  private currentUsdBalance: number = 0;
  private mtfAnalyzer!: MtfAnalyzer;
  private readonly PRICE_HISTORY_LENGTH = 50;
  private readonly MIN_TRADE_INTERVAL_MS = 60000;
  
  private dailyPnL: number = 0;
  private dailyStartBalance: number = 0;
  private lastDayReset: string = "";
  private isDailyLimitReached: boolean = false;
  
  private pairCooldowns: Map<string, number> = new Map();
  private lastExposureAlert: Map<string, number> = new Map();
  private stopLossCooldowns: Map<string, number> = new Map();
  // Throttle Telegram DRY_RUN: key="pair:type" → last sent timestamp (evitar spam)
  private dryRunTelegramThrottle: Map<string, number> = new Map();
  
  // Track PENDING_FILL exposure to prevent over-allocation
  // Key: lotId, Value: { pair, expectedUsd }
  private pendingFillExposure: Map<string, { pair: string; expectedUsd: number }> = new Map();
  private pendingFillRecoveryUncertain = new Set<string>();
  private readonly COOLDOWN_DURATION_MS = 15 * 60 * 1000;
  private readonly EXPOSURE_ALERT_INTERVAL_MS = 30 * 60 * 1000;
  
  // Tracking para Momentum (Velas) - última vela evaluada por par+timeframe
  private lastEvaluatedCandle: Map<string, number> = new Map();
  // Backoff por rate-limit en fetch de vela (pair:tf → retry-after timestamp)
  private candleFetchBackoff: Map<string, number> = new Map();
  private readonly CANDLE_FETCH_BACKOFF_MS = 60_000; // 60s backoff tras rate-limit
  // FASE 2: Catch-up cooldown — evitar polling en cada tick cuando hay desfase
  private catchUpLastFiredMs: Map<string, number> = new Map();
  private readonly CATCH_UP_COOLDOWN_MS = 30_000;       // 30s entre catch-up polls por par
  private readonly CATCH_UP_MAX_LAG_INTERVALS = 4;      // Máx 4 intervalos de desfase → DESYNC_TOO_LARGE
  // FASE 4: Estado de degradación de market data (bloquea entradas nuevas, no salidas)
  private marketDataDegraded = false;
  private marketDataDegradedGoodTicks = 0;
  private readonly MD_DEGRADED_GOOD_STREAK_TO_RECOVER = 3; // 3 ticks limpios para salir de degraded
  private marketDataDegradedSince: number | null = null; // timestamp para calcular duración degradado
  // Dedup para alerta de compra bloqueada por degradación (clave: pair, valor: timestamp último envío)
  private entryBlockedDegradedAlertTs: Map<string, number> = new Map();
  private readonly ENTRY_BLOCKED_DEGRADED_COOLDOWN_MS = 10 * 60 * 1000; // 10 min cooldown por par
  // FASE 6: Throttle Telegram para SELL_BLOCKED por señal (evitar spam por tick)
  private sellBlockedTelegramThrottle: Map<string, number> = new Map();
  private readonly SELL_BLOCKED_TELEGRAM_COOLDOWN_MS = 15 * 60 * 1000; // 15 min
  // Contexto único de decisión de entrada — fuente de verdad para métricas e indicadores
  private lastEntryContext: Map<string, EntryDecisionContext> = new Map();
  
  // Fallback minimums (only used if Kraken API fails)
  private readonly FALLBACK_MINIMUMS: Record<string, number> = {
    "BTC/USD": 0.0001,
    "ETH/USD": 0.01,
    "SOL/USD": 0.02,
    "XRP/USD": 1.65,
    "TON/USD": 1,
    "ETH/BTC": 0.01,
  };

  private normalizeVolume(pair: string, volume: number): number {
    const stepSize = this.getTradingExchange().getStepSize(pair);
    if (stepSize === null) {
      log(`[WARNING] No step size for ${pair}, using 8 decimal fallback`, "trading");
      const fallbackDecimals = 8;
      return Math.floor(volume * Math.pow(10, fallbackDecimals)) / Math.pow(10, fallbackDecimals);
    }
    const decimals = Math.abs(Math.log10(stepSize));
    return Math.floor(volume * Math.pow(10, decimals)) / Math.pow(10, decimals);
  }

  private getOrderMin(pair: string): number {
    const orderMin = this.getTradingExchange().getOrderMin(pair);
    if (orderMin === null) {
      log(`[WARNING] No orderMin for ${pair}, using fallback`, "trading");
      return this.FALLBACK_MINIMUMS[pair] || 0.01;
    }
    return orderMin;
  }

  private hasPairMetadata(pair: string): boolean {
    return this.getTradingExchange().hasMetadata(pair);
  }
  
  // Timeframe en segundos para calcular cierre de vela
  private readonly TIMEFRAME_SECONDS: Record<string, number> = {
    "5m": 5 * 60,
    "15m": 15 * 60,
    "1h": 60 * 60,
  };

  // Engine tick tracking (heartbeat cada 60s)
  private tickIntervalId: NodeJS.Timeout | null = null;
  private lastTickTime: number = 0;
  private lastScanTime: number = 0;
  private readonly TICK_INTERVAL_MS = 60 * 1000; // 60 seconds
  private lastScanResults: Map<string, { signal: string; reason: string; cooldownSec?: number; exposureAvailable?: number }> = new Map();
  // Snapshot de resultados del último scan completado (para MARKET_SCAN_SUMMARY)
  private lastEmittedResults: Map<string, { signal: string; reason: string; cooldownSec?: number; exposureAvailable?: number }> = new Map();
  private lastEmittedScanId: string = "";
  private lastEmittedScanTime: number = 0;
  
  // PAIR_DECISION_TRACE: Contexto de decisión por par para diagnóstico
  private pairDecisionTrace: Map<string, DecisionTraceContext> = new Map();

  // FASE 2 — Dedup de PAIR_DECISION_TRACE: evita emitir trazas idénticas cada scan (p.ej. TRADING_HOURS fuera de horario).
  // Se mantiene un heartbeat mínimo para no perder visibilidad total.
  private lastEmittedTraceHash: Map<string, { hash: string; ts: number }> = new Map();
  private readonly TRACE_HEARTBEAT_MS = 5 * 60 * 1000; // Emitir al menos 1 traza cada 5 min por par aunque no cambie

  // FASE 2 — Cache de balance USD para evitar getBalance() cada ciclo fuera de horario
  private lastBalanceFetchedAt: number = 0;
  private cachedBalances: any = null;
  private readonly BALANCE_CACHE_MS = 30 * 1000; // 30s TTL

  // Scan state tracking (for MARKET_SCAN_SUMMARY guard)
  private scanInProgress: boolean = false;
  private currentScanId: string = "";
  private lastScanStartTime: number = 0;
  private lastExpectedPairs: string[] = [];
  
  // DRY_RUN mode: audit without sending real orders
  private dryRunMode: boolean = false;
  private readonly isReplitEnvironment: boolean = !!process.env.REPLIT_DEPLOYMENT || !!process.env.REPL_ID;

  // Market Regime Detection (delegated to RegimeManager)
  private regimeManager!: RegimeManager;
  // Spread Filter (delegated to SpreadFilter)
  private spreadFilter!: SpreadFilter;
  
  // Cache para último análisis completo por par (evita null en ciclos intermedios)
  private lastFullAnalysisCache: Map<string, LastFullAnalysisCache> = new Map();
  
  // Rate-limit para ejecución intermedia: evitar re-intentar cada 5s cuando ya se intentó
  private lastIntermediateExecAttempt: Map<string, number> = new Map();
  private readonly INTERMEDIATE_EXEC_COOLDOWN_SEC = 120; // Mín 120s entre intentos intermedios

  // ── Anti-burst multi-lot guards ────────────────────────────────
  // Minimum seconds between BUY entries for the SAME pair (anti-burst)
  private readonly SG_MIN_SECONDS_BETWEEN_ENTRIES = 600; // 10 min
  // Fallback price distance (%) when ATR is unavailable
  private readonly SG_ENTRY_DISTANCE_FALLBACK_PCT = 1.5;
  // Dynamic distance config: global defaults (per-pair overrides via asset class)
  private readonly SG_DISTANCE_MULTIPLIER = 1.00;
  private readonly SG_DISTANCE_MIN_CLAMP_PCT = 0.75;
  private readonly SG_DISTANCE_MAX_CLAMP_PCT = 4.00;
  // ATR cache for entry distance (avoids extra Kraken calls)
  private atrPctCache: Map<string, { value: number; fetchedAt: number }> = new Map();
  private readonly ATR_CACHE_TTL_MS = 5 * 60 * 1000; // 5 min
  // Track the candle timestamp used for last entry per pair (signal dedup)
  private lastEntryCandleTs: Map<string, number> = new Map();
  // Cached effective max lots per pair (updated at scan start from bot_config canonical source)
  private cachedEffectiveMaxLots: number = 1;
  private cachedPositionMode: string = "SINGLE";
  
  // Throttle para logs INTERMEDIATE_DIAG: evitar spam cada 5s
  private lastIntermediateDiagLog: Map<string, number> = new Map();
  private readonly INTERMEDIATE_DIAG_LOG_INTERVAL_SEC = 60; // Máx 1 log por par cada 60s

  // Cache de ATR% por par (actualizado cada ciclo de análisis, usado por ExitManager para trailing dinámico)
  private atrPercentCache: Map<string, number> = new Map();

  // Dynamic configuration from ConfigService
  private dynamicConfig: TradingConfig | null = null;
  private lastHybridWatchExpireRunMs: number = 0;

  private getHybridGuardConfig(): any {
    return (this.dynamicConfig as any)?.global?.hybridGuard;
  }

  // FASE 0: Feature Flags — lee desde dynamicConfig (TradingConfig JSONB), defaults=false
  private getFeatureFlags(): FeatureFlags {
    return (this.dynamicConfig as any)?.global?.featureFlags ?? { ...defaultFeatureFlags };
  }

  private normalizeHybridReason(reason: string): "ANTI_CRESTA" | "MTF_STRICT" | null {
    const r = String(reason || '').toUpperCase();
    if (r === 'ANTI_CREST') return 'ANTI_CRESTA';
    if (r === 'ANTI_CRESTA') return 'ANTI_CRESTA';
    if (r === 'MTF_STRICT') return 'MTF_STRICT';
    return null;
  }

  /**
   * Determines whether an active ANTI_CRESTA watch should be released to allow a BUY.
   * Requires ALL of:
   *   1. priceVsEma20Pct <= maxAbs (price pulled back close to EMA20)
   *   2. No upper-wick exhaustion (upperWickRatio <= 0.35)
   *   3. Volume not falling (volumeRatio >= 1.0)
   *   4. MomentumExpansionDetector confirms expansion (isExpansion = true, score >= 5)
   */
  private shouldReleaseAntiCrestaWatch(params: {
    pair: string;
    priceVsEma20Pct: number;
    volumeRatio: number;
    lastClosedCandle: OHLCCandle;
    hybridCfg: any;
    expansionResult: MomentumExpansionResult | null;
  }): { released: boolean; reason: string } {
    const { priceVsEma20Pct, volumeRatio, lastClosedCandle, hybridCfg, expansionResult } = params;

    const maxAbs = Number(hybridCfg?.antiCresta?.reentryMaxAbsPriceVsEma20Pct ?? 0.003);
    const absPct = Math.abs(priceVsEma20Pct);

    if (!Number.isFinite(absPct) || absPct > maxAbs) {
      return { released: false, reason: `priceVsEma20Pct=${priceVsEma20Pct.toFixed(4)} > maxAbs=${maxAbs}` };
    }

    const range = Math.max(lastClosedCandle.high - lastClosedCandle.low, 1e-9);
    const upperWickRatio = (lastClosedCandle.high - Math.max(lastClosedCandle.open, lastClosedCandle.close)) / range;
    if (upperWickRatio > 0.35) {
      return { released: false, reason: `upperWickRatio=${upperWickRatio.toFixed(2)} > 0.35 (exhaustion candle)` };
    }

    if (volumeRatio < 1.0) {
      return { released: false, reason: `volumeRatio=${volumeRatio.toFixed(2)} < 1.0 (volume falling)` };
    }

    if (!expansionResult || !expansionResult.isExpansion) {
      const score = expansionResult?.score ?? 0;
      return { released: false, reason: `expansion.score=${score} < 5 (no momentum expansion)` };
    }

    return { released: true, reason: `expansion.score=${expansionResult.score} reasons=[${expansionResult.reasons.join(',')}]` };
  }

  private async expireHybridWatchesIfNeeded(): Promise<void> {
    const cfg = this.getHybridGuardConfig();
    if (!cfg?.enabled) return;
    const now = Date.now();
    if (now - this.lastHybridWatchExpireRunMs < 60_000) return;
    this.lastHybridWatchExpireRunMs = now;
    try {
      await storage.expireHybridReentryWatches({ now: new Date() });
    } catch (e: any) {
      log(`[HYBRID_GUARD] expireHybridReentryWatches error: ${e?.message ?? String(e)}`, 'trading');
    }
  }

  private async maybeCreateHybridReentryWatch(params: {
    pair: string;
    timeframe: string;
    strategyId: string;
    reason: string;
    regime?: string | null;
    rawSignal?: string;
    rejectPrice?: number;
    ema20?: number;
    priceVsEma20Pct?: number;
    volumeRatio?: number;
    mtfAlignment?: number;
    signalsCount?: number;
    minSignalsRequired?: number;
    rejectionReasonText?: string;
  }): Promise<void> {
    const cfg = this.getHybridGuardConfig();
    if (!cfg?.enabled) return;

    const normalizedReason = this.normalizeHybridReason(params.reason);
    if (!normalizedReason) return;

    if (normalizedReason === 'ANTI_CRESTA' && cfg?.antiCresta?.enabled === false) return;
    if (normalizedReason === 'MTF_STRICT' && cfg?.mtfStrict?.enabled === false) return;

    await this.expireHybridWatchesIfNeeded();

    const exchange = (this.getTradingExchangeType() ?? "none");
    const ttlMinutes = Number(cfg?.ttlMinutes ?? 120);
    const cooldownMinutes = Number(cfg?.cooldownMinutes ?? 0);
    const maxActiveWatchesPerPair = Number(cfg?.maxActiveWatchesPerPair ?? 1);

    try {
      if (Number.isFinite(maxActiveWatchesPerPair) && maxActiveWatchesPerPair > 0) {
        const activeWatches = await storage.countActiveHybridReentryWatchesForPair({
          exchange,
          pair: params.pair,
        });
        if (activeWatches >= maxActiveWatchesPerPair) return;
      }

      const existingActive = await storage.getActiveHybridReentryWatch({
        exchange,
        pair: params.pair,
        strategy: params.strategyId,
        reason: normalizedReason,
      });
      if (existingActive) return;

      if (cooldownMinutes > 0) {
        const recent = await storage.recentlyCreatedHybridReentryWatch({
          exchange,
          pair: params.pair,
          withinMinutes: cooldownMinutes,
          strategy: params.strategyId,
          reason: normalizedReason,
        });
        if (recent) return;
      }

      const now = new Date();
      const expiresAt = new Date(now.getTime() + ttlMinutes * 60 * 1000);
      const created = await storage.insertHybridReentryWatch({
        exchange,
        pair: params.pair,
        strategy: params.strategyId,
        reason: normalizedReason,
        status: 'active',
        createdAt: now,
        expiresAt,
        regime: params.regime ?? null,
        rawSignal: params.rawSignal ?? null,
        rejectPrice: params.rejectPrice != null ? params.rejectPrice.toString() : null,
        ema20: params.ema20 != null ? params.ema20.toString() : null,
        priceVsEma20Pct: params.priceVsEma20Pct != null ? params.priceVsEma20Pct.toString() : null,
        volumeRatio: params.volumeRatio != null ? params.volumeRatio.toString() : null,
        mtfAlignment: params.mtfAlignment != null ? params.mtfAlignment.toString() : null,
        signalsCount: params.signalsCount ?? null,
        minSignalsRequired: params.minSignalsRequired ?? null,
        meta: {
          timeframe: params.timeframe,
          rejectionReasonText: params.rejectionReasonText,
        },
      } as any);

      if (this.telegramService.isInitialized()) {
        const alerts = cfg?.alerts;
        if (alerts?.enabled !== false && alerts?.watchCreated !== false) {
          this.telegramService.sendHybridGuardWatchCreated({
            pair: params.pair,
            exchange,
            reason: normalizedReason,
            ttlMinutes,
            watchId: created.id,
          }).catch((e: any) => log(`[ALERT_ERR] sendHybridGuardWatchCreated: ${e?.message ?? String(e)}`, 'trading'));
        }
      }
    } catch (e: any) {
      log(`[HYBRID_GUARD] create watch error: ${e?.message ?? String(e)}`, 'trading');
    }
  }

  // Exit management delegated to ExitManager
  private exitManager: ExitManager;

  constructor(krakenService: KrakenService, telegramService: TelegramService) {
    this.krakenService = krakenService;
    this.telegramService = telegramService;
    
    // Initialize ExitManager with host adapter
    this.exitManager = new ExitManager(this.createExitHost());
    
    // Initialize RegimeManager with host adapter (via MarketDataService cache)
    this.regimeManager = new RegimeManager({
      getOHLC: (pair, interval) => this.getCachedOHLC(pair, interval),
      sendAlertWithSubtype: (msg, cat, sub) => this.telegramService.sendAlertWithSubtype(msg, cat, sub),
    });
    
    // Initialize MtfAnalyzer with host adapter (via MarketDataService cache)
    this.mtfAnalyzer = new MtfAnalyzer({
      getOHLC: (pair, interval) => this.getCachedOHLC(pair, interval),
    });
    
    // Initialize SpreadFilter with host adapter
    this.spreadFilter = new SpreadFilter({
      getTradingExchangeType: () => (this.getTradingExchangeType() ?? "none"),
      getDataExchangeType: () => ExchangeFactory.getDataExchangeType(),
      sendAlertWithSubtype: (msg, cat, sub) => this.telegramService.sendAlertWithSubtype(msg, cat, sub),
      isTelegramInitialized: () => this.telegramService.isInitialized(),
    });
    
    // Auto-enable dry run on Replit to prevent accidental real trades
    if (this.isReplitEnvironment) {
      this.dryRunMode = true;
      log("[SAFETY] Entorno Replit detectado - DRY_RUN activado automáticamente", "trading");
    }
    
    // Setup configuration change listener for hot-reload
    this.setupConfigListener();
    
    // Log regime parameters at startup
    log(`[REGIME_PARAMS] enter=${REGIME_CONFIG.ADX_TREND_ENTRY} exit=${REGIME_CONFIG.ADX_TREND_EXIT} hardExit=${REGIME_CONFIG.ADX_HARD_EXIT} confirm=${REGIME_CONFIG.CONFIRM_SCANS_REQUIRED} minHold=${REGIME_CONFIG.MIN_HOLD_MINUTES} cooldown=${REGIME_CONFIG.NOTIFY_COOLDOWN_MS / 60000}min`, "trading");
    
    // Log exchange configuration
    log(`[EXCHANGE] Trading: ${(ExchangeFactory.getTradingExchangeType() ?? "none")}, Data: ${ExchangeFactory.getDataExchangeType()}`, "trading");
  }

  private createExitHost(): IExitManagerHost {
    return {
      getOpenPositions: () => this.openPositions as Map<string, ExitOpenPosition>,
      setPosition: (lotId, position) => { this.openPositions.set(lotId, position as any); },
      deletePosition: (lotId) => { this.openPositions.delete(lotId); },
      savePositionToDB: (pair, position) => this.savePositionToDB(pair, position as any),
      deletePositionFromDBByLotId: (lotId) => this.deletePositionFromDBByLotId(lotId),
      updatePositionHighestPriceByLotId: (lotId, price) => this.updatePositionHighestPriceByLotId(lotId, price),
      getTradingExchange: () => this.getTradingExchange(),
      getDataExchange: () => this.getDataExchange(),
      getTradingExchangeType: () => (this.getTradingExchangeType() ?? "none"),
      getTradingFees: () => this.getTradingFees(),
      getOrderMin: (pair) => this.getOrderMin(pair),
      getAssetBalance: (pair, balances) => this.getAssetBalance(pair, balances),
      formatKrakenPair: (pair) => this.formatKrakenPair(pair),
      getPositionsByPair: (pair) => this.getPositionsByPair(pair) as ExitOpenPosition[],
      executeTrade: (pair, type, volume, price, reason, adj?, strat?, exec?, sell?) =>
        this.executeTrade(pair, type, volume, price, reason, adj, strat, exec, sell),
      setStopLossCooldown: (pair) => this.setStopLossCooldown(pair),
      setPairCooldown: (pair) => this.setPairCooldown(pair),
      setLastTradeTime: (pair, time) => { this.lastTradeTime.set(pair, time); },
      clearStopLossCooldown: (pair) => { this.stopLossCooldowns.delete(pair); },
      clearExposureAlert: (pair) => { this.lastExposureAlert.delete(pair); },
      setCurrentUsdBalance: (balance) => { this.currentUsdBalance = balance; },
      getTelegramService: () => this.telegramService,
      getMarketRegime: async (pair: string) => {
        try {
          const analysis = await this.getMarketRegimeWithCache(pair);
          return analysis.regime as any;
        } catch {
          return "TRANSITION" as any;
        }
      },
      getATRPercent: (pair: string) => {
        return this.atrPercentCache.get(pair) ?? 0;
      },
      isDryRunMode: () => this.dryRunMode,
    };
  }

  private createAlertHost(): IAlertBuilderHost {
    return {
      isTelegramInitialized: () => this.telegramService.isInitialized(),
      sendTelegramAlert: (msg, cat, sub) => this.telegramService.sendAlertWithSubtype(msg, cat as any, sub as any),
      getCurrentPrice: async (pair) => {
        const krakenPair = this.formatKrakenPair(pair);
        // Direct call justified: exit decisions need the freshest possible price, not cached
        const ticker = await this.getDataExchange().getTicker(krakenPair);
        return Number((ticker as any)?.last ?? 0) || null;
      },
      calculateMinCloseNetPct: (e, x, b) => this.calculateMinCloseNetPct(e, x, b),
      getAdaptiveExitConfig: () => this.getAdaptiveExitConfig() as Promise<AlertExitConfig>,
      getOpenPositions: () => this.openPositions as any,
      setPosition: (lotId, pos) => { this.openPositions.set(lotId, pos as any); },
      savePositionToDB: (pair, pos) => this.savePositionToDB(pair, pos as any),
    };
  }

  private getTradingExchange(): IExchangeService {
    return ExchangeFactory.getTradingExchange();
  }

  private getDataExchange(): IExchangeService {
    return ExchangeFactory.getDataExchange();
  }

  /**
   * Get cached spot price via MarketDataService with exchange fallback.
   * Shared pairs (BTC/USD, ETH/USD) benefit from IDCA's cached data.
   */
  private async getCachedPrice(pair: string): Promise<number> {
    try {
      const price = await MarketDataService.getPrice(pair);
      if (price > 0) return price;
    } catch { /* fallback below */ }
    // Fallback to direct exchange call
    try {
      const krakenPair = this.formatKrakenPair(pair);
      const ticker = await this.getDataExchange().getTicker(krakenPair);
      return Number((ticker as any)?.last ?? 0) || 0;
    } catch { return 0; }
  }

  /**
   * Get cached OHLC candles via MarketDataService with exchange fallback.
   */
  private async getCachedOHLC(pair: string, intervalMinutes: number): Promise<OHLCCandle[]> {
    // Map interval minutes to Timeframe string
    const tfMap: Record<number, Timeframe> = {
      1: "1m", 5: "5m", 15: "15m", 30: "30m",
      60: "1h", 240: "4h", 1440: "1d", 10080: "1w",
    };
    const tf = tfMap[intervalMinutes];
    if (tf) {
      try {
        const candles = await MarketDataService.getCandles(pair, tf);
        if (candles && candles.length > 0) return candles as unknown as OHLCCandle[];
      } catch { /* fallback below */ }
    }
    // Fallback to direct exchange call
    try {
      return await this.getDataExchange().getOHLC(pair, intervalMinutes) ?? [];
    } catch { return []; }
  }

  private getTradingExchangeType(): ExchangeType | null {
    return ExchangeFactory.getTradingExchangeType();
  }

  private getTradingFees(): { takerFeePct: number; makerFeePct: number } {
    return ExchangeFactory.getTradingExchangeFees();
  }

  // === ADAPTIVE EXIT ENGINE: FEE-GATING ===
  // NOTA: El bot usa exclusivamente órdenes MARKET (100% taker fees).
  // Por tanto, entryFeePct = exitFeePct = takerFeePct.
  // El campo makerFeePct está reservado para futura implementación de órdenes límite.
  // minCloseNetPct = (takerFeePct * 2) + profitBufferPct
  
  // === EXIT HELPERS (delegated to ExitManager) ===
  private isRiskExit(reason: ExitReason): boolean {
    return this.exitManager.isRiskExit(reason);
  }

  private async getAdaptiveExitConfig() {
    return this.exitManager.getAdaptiveExitConfig();
  }

  private calculateMinCloseNetPct(entryFeePct: number, exitFeePct: number, profitBufferPct: number): number {
    return this.exitManager.calculateMinCloseNetPct(entryFeePct, exitFeePct, profitBufferPct);
  }

  private checkFeeGating(grossPnlPct: number, exitReason: ExitReason, entryFeePct: number, exitFeePct: number, profitBufferPct: number): FeeGatingResult {
    return this.exitManager.checkFeeGating(grossPnlPct, exitReason, entryFeePct, exitFeePct, profitBufferPct);
  }

  // === TIME-STOP + PROGRESSIVE BE (delegated to ExitManager) ===

  private async checkTimeStop(
    position: OpenPosition,
    currentPrice: number,
    exitConfig: { enabled: boolean; takerFeePct: number; profitBufferPct: number; timeStopHours: number; timeStopMode: "soft" | "hard" }
  ) {
    return this.exitManager.checkTimeStop(position as any, currentPrice, exitConfig);
  }

  private calculateProgressiveBEStop(
    position: OpenPosition, currentPrice: number, grossPnlPct: number, roundTripFeePct: number, profitBufferPct: number
  ) {
    return this.exitManager.calculateProgressiveBEStop(position as any, currentPrice, grossPnlPct, roundTripFeePct, profitBufferPct);
  }

  // === MULTI-LOT HELPERS ===
  private getPositionsByPair(pair: string): OpenPosition[] {
    const positions: OpenPosition[] = [];
    this.openPositions.forEach((position) => {
      if (position.pair === pair) {
        positions.push(position);
      }
    });
    return positions;
  }

  private getFirstPositionByPair(pair: string): OpenPosition | undefined {
    for (const position of this.openPositions.values()) {
      if (position.pair === pair) {
        return position;
      }
    }
    return undefined;
  }

  private countLotsForPair(pair: string): number {
    let count = 0;
    this.openPositions.forEach((position) => {
      if (position.pair === pair) {
        count++;
      }
    });
    return count;
  }

  /**
   * Fuente de verdad de slots ocupados por par — paridad LIVE vs DRY_RUN.
   * LIVE:    openPositionsTable + orderIntentsTable (BD real)
   * DRY_RUN: openPositions Map en memoria (posiciones simuladas; ejecución instantánea)
   * La lógica de decisión (comparar con maxLotsForMode) usa este valor en ambos modos.
   */
  private async getOccupiedLotsForGate(exchange: string, pair: string): Promise<{
    occupiedSlots: { openPositions: number; pendingFillPositions: number; pendingIntents: number; acceptedIntents: number; total: number };
    currentOpenLots: number;
  }> {
    if (this.dryRunMode) {
      const dryLots = this.countLotsForPair(pair);
      return {
        occupiedSlots: { openPositions: dryLots, pendingFillPositions: 0, pendingIntents: 0, acceptedIntents: 0, total: dryLots },
        currentOpenLots: dryLots,
      };
    }
    const occupiedSlots = await storage.countOccupiedSlotsForPair(exchange, pair);
    return { occupiedSlots, currentOpenLots: occupiedSlots.total };
  }

  /**
   * Último tiempo de entrada por par — paridad LIVE vs DRY_RUN.
   * LIVE:    orderIntentsTable (BD real — intent creado antes de enviar la orden)
   * DRY_RUN: lastTradeTime Map en memoria (actualizado en if(success) post-executeTrade)
   * Equivalente semántico porque en DRY_RUN la ejecución es instantánea (sin latencia de exchange).
   */
  private async getLastEntryTimeForGate(exchange: string, pair: string): Promise<Date | null> {
    if (this.dryRunMode) {
      const lastTs = this.lastTradeTime.get(pair);
      return lastTs ? new Date(lastTs) : null;
    }
    return storage.getLastOrderTimeForPair(exchange, pair);
  }

  /**
   * Get ATR% for a pair, using a short-lived cache to avoid hammering MarketDataService.
   * Falls back to 0 if candles are insufficient or unavailable.
   */
  private async getAtrPctForEntryGate(pair: string): Promise<number> {
    const cached = this.atrPctCache.get(pair);
    if (cached && Date.now() - cached.fetchedAt < this.ATR_CACHE_TTL_MS) {
      return cached.value;
    }
    try {
      const candles = await MarketDataService.getCandles(pair, "1h" as Timeframe);
      if (!candles || candles.length < 15) return 0;
      // Compute ATR(14) / lastClose * 100 inline to avoid IDCA dependency
      const trValues: number[] = [];
      for (let i = 1; i < candles.length; i++) {
        const c = candles[i];
        const pc = candles[i - 1].close;
        const tr = Math.max(c.high - c.low, Math.abs(c.high - pc), Math.abs(c.low - pc));
        trValues.push(tr);
      }
      const slice = trValues.slice(-14);
      const atr = slice.reduce((a, b) => a + b, 0) / slice.length;
      const lastClose = candles[candles.length - 1].close;
      const atrPct = lastClose > 0 ? (atr / lastClose) * 100 : 0;
      this.atrPctCache.set(pair, { value: atrPct, fetchedAt: Date.now() });
      return atrPct;
    } catch (e: any) {
      log(`[ENTRY_GATE_ATR_ERR] ${pair}: ${e?.message ?? String(e)} → fallback=0`, "trading");
      return 0;
    }
  }

  /**
   * Compute the dynamic minimum entry distance (%) for a pair based on ATR volatility.
   *
   * Formula: clamp(atrPct * multiplier * aggressionFactor, minClamp, maxClamp)
   *
   * aggressionFactor is derived from a 0-100 aggressiveness scale:
   *   0 (low)  → 1.15 (wider distance, more conservative)
   *   50 (mid) → 1.00 (neutral)
   *   100 (hi) → 0.85 (tighter distance, more aggressive — but clamped)
   *
   * Falls back to SG_ENTRY_DISTANCE_FALLBACK_PCT if ATR is unavailable.
   */
  private async getSmartGuardMinEntryDistancePct(
    pair: string,
    currentPrice: number,
    aggressivenessLevel: number = 50,
  ): Promise<{ requiredPct: number; atrPct: number; source: "dynamic_atr" | "fallback" }> {
    const atrPct = await this.getAtrPctForEntryGate(pair);
    if (atrPct <= 0) {
      return { requiredPct: this.SG_ENTRY_DISTANCE_FALLBACK_PCT, atrPct: 0, source: "fallback" };
    }

    // Aggression factor: 0→1.15, 50→1.00, 100→0.85
    const aggressionFactor = 1.0 + (50 - Math.max(0, Math.min(100, aggressivenessLevel))) / (100 / 0.30);

    const raw = atrPct * this.SG_DISTANCE_MULTIPLIER * aggressionFactor;
    const clamped = Math.max(this.SG_DISTANCE_MIN_CLAMP_PCT, Math.min(this.SG_DISTANCE_MAX_CLAMP_PCT, raw));

    return { requiredPct: clamped, atrPct, source: "dynamic_atr" };
  }

  /**
   * Shared multi-lot entry gate.  Returns { allowed, reason } after checking:
   *   1. Max lots per pair
   *   2. Anti-burst cooldown (SG_MIN_SECONDS_BETWEEN_ENTRIES)
   *   3. Minimum price distance from nearest open lot
   *   4. Per-candle signal dedup (same candle can't open >1 lot)
   * Both analyzePairAndTrade (cycle) and analyzePairAndTradeWithCandles (candles)
   * must call this ONCE to avoid duplicated logic.
   */
  private async checkMultiLotEntryGate(pair: string, currentPrice: number, candleTs?: number): Promise<{
    allowed: boolean;
    reason: string;
    currentOpenLots: number;
    maxLotsForMode: number;
    positionMode: string;
  }> {
    const botConfigCheck = await storage.getBotConfig();
    const positionMode = botConfigCheck?.positionMode || "SINGLE";
    const sgMaxLotsPerPair = botConfigCheck?.sgMaxOpenLotsPerPair ?? 1;
    const exchangeForGate = (this.getTradingExchangeType() ?? "none");
    const maxLotsForMode = positionMode === "SMART_GUARD" ? sgMaxLotsPerPair : 1;

    const { occupiedSlots, currentOpenLots } = await this.getOccupiedLotsForGate(exchangeForGate, pair);

    // Gate 1: Max lots reached
    if (currentOpenLots >= maxLotsForMode) {
      const code = positionMode === "SMART_GUARD" ? "SMART_GUARD_MAX_LOTS_REACHED" : "SINGLE_MODE_POSITION_EXISTS";
      log(`[ENTRY_BLOCKED_SLOTS] ${pair}: slots=${currentOpenLots}/${maxLotsForMode} (OPEN=${occupiedSlots.openPositions}, PENDING=${occupiedSlots.pendingFillPositions}, intents=${occupiedSlots.pendingIntents})`, "trading");
      return { allowed: false, reason: code, currentOpenLots, maxLotsForMode, positionMode };
    }

    // Gate 2: Anti-burst cooldown
    const lastOrderTime = await this.getLastEntryTimeForGate(exchangeForGate, pair);
    if (lastOrderTime) {
      const secSince = (Date.now() - lastOrderTime.getTime()) / 1000;
      if (secSince < this.SG_MIN_SECONDS_BETWEEN_ENTRIES) {
        const remaining = Math.ceil(this.SG_MIN_SECONDS_BETWEEN_ENTRIES - secSince);
        log(`[ENTRY_BLOCKED_COOLDOWN] ${pair}: anti-burst cooldown=${remaining}s (min=${this.SG_MIN_SECONDS_BETWEEN_ENTRIES}s)`, "trading");
        return { allowed: false, reason: `ENTRY_COOLDOWN:${remaining}s`, currentOpenLots, maxLotsForMode, positionMode };
      }
    }

    // Gate 3: Dynamic price distance from nearest open lot (only when already ≥1 lot open)
    if (currentOpenLots > 0 && currentPrice > 0) {
      const existingPositions = this.getPositionsByPair(pair);
      let minDistancePct = Infinity;
      let nearestEntryPrice = 0;
      for (const pos of existingPositions) {
        const entryPx = pos.entryPrice || 0;
        if (entryPx > 0) {
          const dist = Math.abs((currentPrice - entryPx) / entryPx) * 100;
          if (dist < minDistancePct) {
            minDistancePct = dist;
            nearestEntryPrice = entryPx;
          }
        }
      }
      // Dynamic ATR-based required distance
      const dynDist = await this.getSmartGuardMinEntryDistancePct(pair, currentPrice);
      if (minDistancePct < dynDist.requiredPct) {
        log(`[ENTRY_BLOCKED_TOO_CLOSE] ${pair}: distancePct=${minDistancePct.toFixed(2)}% < requiredPct=${dynDist.requiredPct.toFixed(2)}% (atrPct=${dynDist.atrPct.toFixed(2)}%, source=${dynDist.source}) nearestEntry=$${nearestEntryPrice.toFixed(2)} currentPrice=$${currentPrice.toFixed(2)}`, "trading");
        return { allowed: false, reason: `TOO_CLOSE_TO_EXISTING:${minDistancePct.toFixed(2)}%`, currentOpenLots, maxLotsForMode, positionMode };
      }
    }

    // Gate 4: Per-candle signal dedup (candles mode only)
    if (candleTs && candleTs > 0) {
      const lastCandleUsed = this.lastEntryCandleTs.get(pair) || 0;
      if (lastCandleUsed === candleTs) {
        log(`[ENTRY_BLOCKED_SAME_CANDLE] ${pair}: candle=${new Date(candleTs * 1000).toISOString()} already used for entry`, "trading");
        return { allowed: false, reason: "SAME_CANDLE_DEDUP", currentOpenLots, maxLotsForMode, positionMode };
      }
    }

    if (currentOpenLots > 0) {
      const dynDistLog = await this.getSmartGuardMinEntryDistancePct(pair, currentPrice);
      log(`[ENTRY_ALLOWED_ADDITIONAL_LOT] ${pair}: activeLots=${currentOpenLots} maxLots=${maxLotsForMode} cooldownOk=true distanceOk=true requiredDistancePct=${dynDistLog.requiredPct.toFixed(2)}% atrPct=${dynDistLog.atrPct.toFixed(2)}% source=${dynDistLog.source}`, "trading");
    }
    return { allowed: true, reason: "ALLOWED", currentOpenLots, maxLotsForMode, positionMode };
  }

  /**
   * Record that a successful entry used a particular candle timestamp.
   * Called after executeTrade succeeds.
   */
  private recordEntryCandle(pair: string, candleTs?: number): void {
    if (candleTs && candleTs > 0) {
      this.lastEntryCandleTs.set(pair, candleTs);
    }
  }

  private async emitOrderTrackingAlert(
    alertType: "TRADE_PERSIST_FAIL" | "POSITION_APPLY_FAIL" | "ORDER_FILLED_BUT_UNTRACKED",
    context: { pair: string; tradeId: string; exchange: string; type: string; error?: string }
  ): Promise<void> {
    const envInfo = environment.getInfo();
    await botLogger.error("TRADE_FAILED", `Critical order tracking issue: ${alertType}`, {
      alertType,
      ...context,
      env: envInfo.env,
      instanceId: envInfo.instanceId,
      timestamp: new Date().toISOString(),
    });

    if (this.telegramService.isInitialized()) {
      // Use new visual error alert
      await this.telegramService.sendCriticalError({
        errorType: alertType,
        pair: context.pair,
        exchange: context.exchange,
        message: `Error en ${context.type}: ${context.error || 'Error desconocido'}`,
        context: {
          tradeId: context.tradeId,
          type: context.type,
          error: context.error,
          alertType,
        },
        timestamp: new Date(),
      });
    }
  }

  private async recoverPendingFillPositionsFromDB() {
    try {
      const exchange = (this.getTradingExchangeType() ?? "none");
      const pendingPositions: any[] = await storage.getPendingFillPositions(exchange);
      const pendingIntents = await storage.getLegacyOrdersForFillRecovery(exchange);
      for (const intent of pendingIntents) {
        if(pendingPositions.some(p=>p.clientOrderId===intent.clientOrderId))continue;
        let lotId=intent.side==='buy'?intent.clientOrderId:intent.lotId??intent.clientOrderId;
        if(intent.side==='buy'){
          try{
            const completion=await storage.getLegacyBuyCompletion(intent.clientOrderId);
            if(completion.ready)lotId=(completion.consumed?completion.lotId:completion.position?.lotId)??intent.clientOrderId;
          }catch(error:any){
            this.pendingFillRecoveryUncertain.add(intent.clientOrderId);
            log(`[PENDING_FILL_RECOVERY] BUY identity not yet reconciled (${intent.clientOrderId}): ${error.message}`,"trading");
          }
        }
        pendingPositions.push({
          clientOrderId: intent.clientOrderId, venueOrderId: intent.exchangeOrderId, pair: intent.pair, exchange: intent.exchange,
          expectedAmount: intent.volume, lotId, engineOwner: intent.engineOwner, side: intent.side,
        });
      }
      if (pendingPositions.length === 0) return;

      log(`[PENDING_FILL_RECOVERY] Found ${pendingPositions.length} pending fill positions to recover`, "trading");

      const { startFillWatcher } = await import('./FillWatcher');

      this.pendingFillRecoveryUncertain.delete('legacy-pending-read-error');
      for (const pos of pendingPositions) {
        const recoveryOwner = pos.engineOwner ?? null;
        if (recoveryOwner !== null && recoveryOwner !== 'LEGACY_NORMAL') continue;
        this.pendingFillRecoveryUncertain.add(pos.clientOrderId ?? `unattributed:${pos.id}`);
        const clientOrderId = pos.clientOrderId;
        const venueOrderId = pos.venueOrderId;
        const pair = pos.pair;
        const lotId = pos.lotId || `PENDING-${pos.id}`;
        const expectedAmount = parseFloat(pos.expectedAmount ?? '0');

        if (!clientOrderId || !pair) {
          log(`[PENDING_FILL_RECOVERY] Skipped invalid pending position (missing clientOrderId/pair): id=${pos.id}`, "trading");
          continue;
        }
        if (!venueOrderId) {
          log(`[PENDING_FILL_RECOVERY] Skipped pending position without venueOrderId (cannot query exchange): ${pair} clientOrderId=${clientOrderId}`, "trading");
          continue;
        }
        if (!Number.isFinite(expectedAmount) || expectedAmount <= 0) {
          log(`[PENDING_FILL_RECOVERY] Skipped pending position with invalid expectedAmount=${pos.expectedAmount} for ${pair} (clientOrderId=${clientOrderId})`, "trading");
          continue;
        }
        // R2 OWNER GUARD: la recuperación legacy solo admite posiciones de
        // propiedad legacy (NULL/LEGACY_NORMAL). Una posición ajena no se
        // rehidrata en exposición legacy ni reinicia watcher — se registra y omite.
        const posOwner = (pos as any).engineOwner ?? null;
        if (posOwner !== null && posOwner !== 'LEGACY_NORMAL') {
          log(JSON.stringify({ event: 'OWNER_GUARD_SKIP', method: 'recoverPendingFillPositionsFromDB', key: clientOrderId, owner: posOwner, at: new Date().toISOString() }), "trading");
          continue;
        }
        // R2 (B1-R3): coherencia completa antes de rehidratar exposición — un intent
        // contradictorio (ajeno o con orden venue distinta de la posición) invalida
        // la recuperación igual que una posición ajena.
        let intentReadFailed = false;
        let intent: any;
        try {
          try {
            intent = await storage.getOrderIntentByClientOrderId(clientOrderId);
          } catch {
            intentReadFailed = true;
          }
          if (intentReadFailed) {
            log(JSON.stringify({ event: 'OWNER_GUARD_SKIP', method: 'recoverPendingFillPositionsFromDB', key: clientOrderId, owner: null, detail: 'error de lectura de intent — fail-closed', at: new Date().toISOString() }), "trading");
            continue;
          }
          if (intent) {
            const normalizePair = (v: string) => v.replace(/[^a-z0-9]/gi, '').toUpperCase();
            if (intent.exchange !== exchange || pos.exchange !== exchange || normalizePair(intent.pair ?? '') !== normalizePair(pair) ||
                Number(intent.volume) !== expectedAmount) {
              this.pendingFillRecoveryUncertain.add(clientOrderId);
              continue;
            }
            const iOwner = (intent as any).engineOwner ?? null;
            if (iOwner !== null && iOwner !== 'LEGACY_NORMAL') {
              log(JSON.stringify({ event: 'OWNER_GUARD_SKIP', method: 'recoverPendingFillPositionsFromDB', key: clientOrderId, owner: iOwner, detail: 'intent contradictorio ajeno', at: new Date().toISOString() }), "trading");
              continue;
            }
            const posVenue = (pos as any).venueOrderId ?? null;
            if (intent.exchangeOrderId && posVenue && intent.exchangeOrderId !== posVenue) {
              log(JSON.stringify({ event: 'OWNER_GUARD_SKIP', method: 'recoverPendingFillPositionsFromDB', key: clientOrderId, owner: iOwner, detail: `venue intent=${intent.exchangeOrderId} posicion=${posVenue}`, at: new Date().toISOString() }), "trading");
              continue;
            }
          }
        } catch { /* best-effort: sin evidencia contradictoria no bloquea el camino legacy */ }

        // I6 (B1-CIERRE): la exposición se rehidrata desde la reserva COMPROMETIDA
        // persistida (intent reserved_quote_usd / requested_price), nunca desde el
        // ticker actual — un movimiento de mercado no corrompe el capital reservado
        // y la recuperación no depende de la red. Fallback: precio de entrada
        // comprometido en la propia posición pending.
        try {
          let committedUsd: number | null = null;
          const reservedRaw = (intent as any)?.reservedQuoteUsd ?? (intent as any)?.reserved_quote_usd;
          if (reservedRaw != null && Number.isFinite(parseFloat(String(reservedRaw))) && parseFloat(String(reservedRaw)) > 0) {
            committedUsd = parseFloat(String(reservedRaw));
          } else {
            const committedPrice = parseFloat(String((intent as any)?.requestedPrice ?? (intent as any)?.requested_price ?? '0'));
            if (Number.isFinite(committedPrice) && committedPrice > 0) {
              committedUsd = expectedAmount * committedPrice;
            }
          }
          if (intent?.side === 'sell') {
            this.pendingFillRecoveryUncertain.add(clientOrderId);
          } else if (committedUsd != null && committedUsd > 0) {
            this.addPendingExposure(lotId, pair, committedUsd);
            this.pendingFillRecoveryUncertain.delete(clientOrderId);
          } else {
            this.pendingFillRecoveryUncertain.add(clientOrderId);
            log(`[PENDING_FILL_RECOVERY] No committed budget for ${pair} — new exposure blocked pending reconciliation`, "trading");
          }
        } catch (e: any) {
          log(`[PENDING_FILL_RECOVERY] Warning: could not rehydrate pending exposure for ${pair}: ${e.message}`, "trading");
        }

        log(`[PENDING_FILL_RECOVERY] Restarting FillWatcher for ${pair} (lotId=${lotId}, clientOrderId=${clientOrderId}, venueOrderId=${venueOrderId}, expectedAmount=${expectedAmount})`, "trading");

        // Restart FillWatcher: it will use getOrder (now parses average_fill_price) to open the position
        startFillWatcher({
          clientOrderId,
          exchangeOrderId: venueOrderId,
          exchange,
          pair,
          expectedAmount,
          pollIntervalMs: 3000,
          timeoutMs: 120000,
          onBuyConsumed: async () => {await this.settleConsumedLegacyBuy(lotId,clientOrderId);},
          onPositionOpen: async (position) => {
            await this.settlePendingFillExposure(lotId, clientOrderId, position);
          },
          onSellCompleted: async () => {await this.settleLegacySellExposure(clientOrderId);},
          onTimeout: () => {
            this.removePendingExposure(lotId);
            this.pendingFillRecoveryUncertain.delete(clientOrderId);
          },
        }).catch((err: any) => {
          log(`[PENDING_FILL_RECOVERY] Failed to start FillWatcher for ${pair} (${clientOrderId}): ${err.message}`, "trading");
        });
      }
    } catch (error: any) {
      this.pendingFillRecoveryUncertain.add('legacy-pending-read-error');
      log(`[PENDING_FILL_RECOVERY] Error recovering pending fill positions: ${error.message}`, "trading");
    }
  }

  async manualBuyForTest(
    pair: string,
    usdAmount: number,
    reason: string
  ): Promise<{ success: boolean; lotId?: string; requestedVolume?: number; netAdded?: number; price?: number; error?: string }> {
    try {
      const tradingEnabled = String(process.env.TRADING_ENABLED ?? 'true').toLowerCase() === 'true';
      if (!tradingEnabled) {
        return { success: false, error: 'TRADING_DISABLED' };
      }

      // Fail-closed safety: if in-memory positions are empty but we have recent bot trades,
      // block manual buys until positions are rebuilt.
      if (this.openPositions.size === 0) {
        const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
        const recentBotTrades = await storage.getRecentBotTradesCount({ since });
        if (recentBotTrades > 0) {
          return { success: false, error: 'POSITIONS_INCONSISTENT_RECENT_TRADES' };
        }
      }

      log(`[MANUAL_BUY] Iniciando compra manual: ${pair}, $${usdAmount}`, "trading");
      
      const prePositions = this.getPositionsByPair(pair);
      const preAmount = prePositions.reduce((sum, p) => sum + (p.amount || 0), 0);
      const preLotId = prePositions[0]?.lotId;

      // Usar data exchange (Kraken) para precio, igual que el bot automático
      // RevolutX no tiene endpoint de ticker funcional
      const krakenPair = this.formatKrakenPair(pair);
      log(`[MANUAL_BUY] Obteniendo precio de Kraken para ${krakenPair}`, "trading");
      const ticker = await this.getDataExchange().getTicker(krakenPair);
      const currentPrice = Number((ticker as any)?.last ?? 0);
      if (!Number.isFinite(currentPrice) || currentPrice <= 0) {
        log(`[MANUAL_BUY] ERROR: Precio no válido para ${pair}: ${currentPrice}`, "trading");
        return { success: false, error: `Precio no válido para ${pair}: ${currentPrice}` };
      }
      log(`[MANUAL_BUY] Precio obtenido: $${currentPrice.toFixed(4)}`, "trading");

      const requestedVolume = usdAmount / currentPrice;
      const normalizedVolume = this.normalizeVolume(pair, requestedVolume);
      if (!Number.isFinite(normalizedVolume) || normalizedVolume <= 0) {
        log(`[MANUAL_BUY] ERROR: Volumen no válido para ${pair}: ${normalizedVolume}`, "trading");
        return { success: false, error: `Volumen no válido para ${pair}: ${normalizedVolume}` };
      }

      const quote = pair.split('/')[1] || 'USD';
      try {
        const balances = await this.getTradingExchange().getBalance();
        const availableQuote = Number((balances as any)?.[quote] ?? 0);
        const bufferPct = getTakerFeePct() + SLIPPAGE_BUFFER_PCT;
        const requiredQuote = usdAmount * (1 + bufferPct / 100);
        if (!Number.isFinite(availableQuote) || availableQuote < requiredQuote) {
          const availTxt = Number.isFinite(availableQuote) ? availableQuote.toFixed(2) : '0.00';
          const reqTxt = requiredQuote.toFixed(2);
          log(`[MANUAL_BUY] BLOQUEADO: balance insuficiente ${quote}. available=${availTxt} required≈${reqTxt} (usdAmount=${usdAmount}, bufferPct=${bufferPct}%)`, "trading");
          return {
            success: false,
            error: `Saldo insuficiente de ${quote}: disponible ${availTxt}, requerido ≈ ${reqTxt} (incluye buffer ${bufferPct}%)`,
          };
        }
      } catch (balErr: any) {
        log(`[MANUAL_BUY] WARNING: No se pudo verificar balance previo: ${balErr.message}`, "trading");
      }

      log(`[MANUAL_BUY] Ejecutando BUY: ${normalizedVolume.toFixed(8)} ${pair} @ $${currentPrice.toFixed(2)}`, "trading");

      const ok = await this.executeTrade(
        pair,
        "buy",
        normalizedVolume.toFixed(8),
        currentPrice,
        reason,
        undefined,
        { strategyId: "manual_test", timeframe: "manual", confidence: 1 },
        undefined
      );

      if (!ok) {
        log(`[MANUAL_BUY] ERROR: executeTrade devolvió false`, "trading");
        return { success: false, error: "executeTrade falló (ver logs para detalles)" };
      }

      const postPositions = this.getPositionsByPair(pair);
      const postAmount = postPositions.reduce((sum, p) => sum + (p.amount || 0), 0);
      const netAdded = postAmount - preAmount;

      let lotId = postPositions[0]?.lotId;
      if (preLotId && postPositions.some((p) => p.lotId === preLotId)) {
        lotId = preLotId;
      }

      log(`[MANUAL_BUY] BUY exitoso: lotId=${lotId}, netAdded=${netAdded.toFixed(8)}`, "trading");

      return {
        success: true,
        lotId,
        requestedVolume: normalizedVolume,
        netAdded,
        price: currentPrice,
      };
    } catch (error: any) {
      log(`[MANUAL_BUY] EXCEPTION: ${error.message}`, "trading");
      return { success: false, error: error.message || String(error) };
    }
  }

  private getUniquePairs(): string[] {
    const pairs = new Set<string>();
    this.openPositions.forEach((position) => {
      pairs.add(position.pair);
    });
    return Array.from(pairs);
  }

  private calculatePairExposure(pair: string): number {
    let total = 0;
    // Include OPEN positions
    this.openPositions.forEach((position) => {
      if (position.pair === pair) {
        total += position.amount * position.entryPrice;
      }
    });
    // Include PENDING_FILL positions (not yet filled but order sent)
    this.pendingFillExposure.forEach((pending) => {
      if (pending.pair === pair) {
        total += pending.expectedUsd;
      }
    });
    return total;
  }

  private calculateTotalExposure(): number {
    let total = 0;
    // Include OPEN positions
    this.openPositions.forEach((position) => {
      total += position.amount * position.entryPrice;
    });
    // Include PENDING_FILL positions
    this.pendingFillExposure.forEach((pending) => {
      total += pending.expectedUsd;
    });
    return total;
  }
  
  // Track pending exposure when order is sent
  private async settleConsumedLegacyBuy(lotId:string,clientOrderId:string):Promise<void>{
    const result=await storage.getLegacyBuyCompletion(clientOrderId);
    if(!result.ready||!result.consumed||result.executionMode!=='REAL'||result.exchange!==this.getTradingExchangeType()||(lotId!==result.lotId&&lotId!==clientOrderId))throw new Error('BUY_CONSUMED_SCOPE');
    const cached=this.openPositions.get(result.lotId);
    if(cached&&(cached.executionProvenance!=='REAL'||cached.venueOrderId!==result.venueOrderId||cached.pair.toUpperCase().replace(/[^A-Z0-9]/g,'')!==result.pair.toUpperCase().replace(/[^A-Z0-9]/g,'')))throw new Error('BUY_CONSUMED_CACHE_SCOPE');
    if(cached)this.openPositions.delete(result.lotId);
    this.removePendingExposure(lotId);this.pendingFillRecoveryUncertain.delete(clientOrderId);
  }

  private async settlePendingFillExposure(lotId: string, clientOrderId: string, confirmed: any): Promise<void> {
    this.pendingFillRecoveryUncertain.add(clientOrderId);
    const pos = await storage.getPositionByClientOrderId(clientOrderId);
    const mode = (v: string | null | undefined) => ['live','real'].includes((v ?? '').toLowerCase()) ? 'REAL' : (v ?? '').toUpperCase();
    if (!pos || pos.status !== 'OPEN' || pos.clientOrderId !== clientOrderId || pos.lotId !== lotId ||
        (pos.engineOwner != null && pos.engineOwner !== 'LEGACY_NORMAL') || pos.exchange !== confirmed.exchange ||
        pos.pair !== confirmed.pair || pos.venueOrderId !== confirmed.venueOrderId || mode(pos.executionMode) !== 'REAL' || this.dryRunMode ||
        pos.entryFee == null || !pos.entryStrategyId || !pos.entrySignalTf || !pos.openedAt ||
        Math.abs(Number(pos.totalAmountBase)-Number(confirmed.totalAmountBase))>0.000000005 ||
        Math.abs(Number(pos.totalCostQuote)-Number(confirmed.totalCostQuote))>0.000000005) throw new Error('PENDING_EXPOSURE_TRANSFER_UNPROVEN');
    this.trackLegacyInventory(pos);
    this.removePendingExposure(lotId);
    this.pendingFillRecoveryUncertain.delete(clientOrderId);
  }

  private trackLegacyInventory(pos: any): void {
    const lotId=pos.lotId;
    const previous = this.openPositions.get(lotId);
    this.openPositions.set(lotId, {
      ...previous, lotId, pair:pos.pair, amount:Number(pos.qtyRemaining??pos.amount), entryPrice:Number(pos.averageEntryPrice ?? pos.entryPrice),
      entryFee:Number(pos.entryFee), highestPrice:Number(pos.highestPrice), openedAt:new Date(pos.openedAt).getTime(),
      entryStrategyId:pos.entryStrategyId, entrySignalTf:pos.entrySignalTf, entryMode:pos.entryMode ?? undefined,
      configSnapshot:pos.configSnapshotJson as ConfigSnapshot ?? undefined,
      sgBreakEvenActivated:pos.sgBreakEvenActivated ?? false, sgCurrentStopPrice:pos.sgCurrentStopPrice != null ? Number(pos.sgCurrentStopPrice) : undefined,
      sgTrailingActivated:pos.sgTrailingActivated ?? false, sgScaleOutDone:pos.sgScaleOutDone ?? false, executionProvenance:'REAL',
    });
  }

  private async settleLegacySellExposure(clientOrderId: string): Promise<void> {
    this.pendingFillRecoveryUncertain.add(clientOrderId);
    const intent=await storage.getOrderIntentByClientOrderId(clientOrderId);
    if (!intent||intent.side!=='sell'||intent.exchange!==this.getTradingExchangeType()||!intent.exchangeOrderId||
        (intent.engineOwner!=null&&intent.engineOwner!=='LEGACY_NORMAL')||!['real','live'].includes((intent.executionMode??'').toLowerCase())) throw new Error('SELL_EXPOSURE_SCOPE');
    const completion=await storage.finalizeLegacySell(clientOrderId);
    if (!completion.ready) throw new Error('SELL_EXPOSURE_UNCONFIRMED');
    const matches=await storage.getLotMatchesBySellFillTxid(intent.exchangeOrderId);
    for (const lotId of new Set(matches.map(m=>m.lotId))) {
      const pos=await storage.getOpenPositionByLotId(lotId);
      if (!pos) {this.openPositions.delete(lotId);continue;}
      const mode=['real','live'].includes((pos.executionMode??'').toLowerCase())?'REAL':pos.executionMode;
      if ((pos.engineOwner!=null&&pos.engineOwner!=='LEGACY_NORMAL')||pos.exchange!==intent.exchange||pos.pair!==intent.pair||
          mode!=='REAL'||pos.status!=='OPEN'||pos.entryFee==null||Number(pos.qtyRemaining??pos.amount)<=0) throw new Error('SELL_INVENTORY_UNPROVEN');
      this.trackLegacyInventory(pos);
    }
    this.pendingFillRecoveryUncertain.delete(clientOrderId);
  }

  private addPendingExposure(lotId: string, pair: string, expectedUsd: number): void {
    this.pendingFillExposure.set(lotId, { pair, expectedUsd });
    log(`[PENDING_EXPOSURE] Added: ${pair} $${expectedUsd.toFixed(2)} (lotId=${lotId}, total pending=${this.pendingFillExposure.size})`, "trading");
  }
  
  // Remove pending exposure when position becomes OPEN or is cancelled
  private removePendingExposure(lotId: string): void {
    const removed = this.pendingFillExposure.delete(lotId);
    if (removed) {
      log(`[PENDING_EXPOSURE] Removed: lotId=${lotId} (remaining=${this.pendingFillExposure.size})`, "trading");
    }
  }
  
  // Clear stale pending exposure (e.g., on startup or after timeout)
  private clearAllPendingExposure(): void {
    const count = this.pendingFillExposure.size;
    this.pendingFillExposure.clear();
    if (count > 0) {
      log(`[PENDING_EXPOSURE] Cleared ${count} stale entries`, "trading");
    }
  }
  
  // === TIME-STOP ALERTS (delegated to alertBuilder.ts) ===
  private buildTimeStopAlertMessage(pair: string, ageHours: number, timeStopHours: number, timeStopMode: "soft" | "hard", priceChange: number, minCloseNetPct: number): string {
    return _buildTimeStopAlertMessage(pair, ageHours, timeStopHours, timeStopMode, priceChange, minCloseNetPct);
  }

  private async sendTimeStopAlert(position: OpenPosition, exitConfig: { takerFeePct: number; profitBufferPct: number; timeStopHours: number; timeStopMode: "soft" | "hard" }): Promise<{ success: boolean; error?: string }> {
    return _sendTimeStopAlert(this.createAlertHost(), position as any, exitConfig);
  }

  private async checkExpiredTimeStopPositions(): Promise<{ checked: number; alerted: number; errors: number }> {
    return _checkExpiredTimeStopPositions(this.createAlertHost());
  }

  public async forceTimeStopAlerts(): Promise<{ checked: number; alerted: number; errors: number; skipped: number }> {
    return _forceTimeStopAlerts(this.createAlertHost());
  }

  private getAvailableExposure(pair: string, config: any, freshUsdBalance?: number): { 
    maxPairAvailable: number; 
    maxTotalAvailable: number; 
    maxAllowed: number;
    exposureBaseUsed: string;
    baseValueUsd: number;
  } {
    const maxPairExposurePct = parseFloat(config.maxPairExposurePct?.toString() || "25");
    const maxTotalExposurePct = parseFloat(config.maxTotalExposurePct?.toString() || "60");
    const exposureBase = config.exposureBase || "cash";

    const currentPairExposure = this.calculatePairExposure(pair);
    const currentTotalExposure = this.calculateTotalExposure();

    const usdBalance = freshUsdBalance ?? this.currentUsdBalance;
    if (this.pendingFillRecoveryUncertain.size > 0) {
      return { maxPairAvailable: 0, maxTotalAvailable: 0, maxAllowed: 0, exposureBaseUsed: 'pending_reconciliation', baseValueUsd: usdBalance };
    }
    
    // Calculate base value depending on exposureBase setting
    // "cash" = solo USD disponible, "portfolio" = cash + posiciones abiertas
    const baseValueUsd = exposureBase === "portfolio" 
      ? usdBalance + currentTotalExposure 
      : usdBalance;
    
    const maxPairExposureUsd = baseValueUsd * (maxPairExposurePct / 100);
    const maxTotalExposureUsd = baseValueUsd * (maxTotalExposurePct / 100);

    const maxPairAvailable = Math.max(0, maxPairExposureUsd - currentPairExposure);
    const maxTotalAvailable = Math.max(0, maxTotalExposureUsd - currentTotalExposure);
    const maxAllowed = Math.min(maxPairAvailable, maxTotalAvailable);
    
    // Instrumentación: log detallado cuando maxAllowed = 0
    if (maxAllowed === 0) {
      log(`[EXPOSURE] ${pair}: EXPOSURE_LIMIT_REACHED | exposureBase=${exposureBase} baseValueUsd=$${baseValueUsd.toFixed(2)} usdBalance=$${usdBalance.toFixed(2)} | pairExp=$${currentPairExposure.toFixed(2)} totalExp=$${currentTotalExposure.toFixed(2)} | maxPairPct=${maxPairExposurePct}% maxTotalPct=${maxTotalExposurePct}% | maxPairUsd=$${maxPairExposureUsd.toFixed(2)} maxTotalUsd=$${maxTotalExposureUsd.toFixed(2)} | maxPairAvail=$${maxPairAvailable.toFixed(2)} maxTotalAvail=$${maxTotalAvailable.toFixed(2)} maxAllowed=$${maxAllowed.toFixed(2)}`, "trading");
    }
    
    return {
      maxPairAvailable,
      maxTotalAvailable,
      maxAllowed,
      exposureBaseUsed: exposureBase,
      baseValueUsd,
    };
  }

  // === SMART_GUARD: Obtener parámetros con overrides por par ===
  private getSmartGuardParams(pair: string, config: any): {
    sgMinEntryUsd: number;
    sgAllowUnderMin: boolean;
    sgBeAtPct: number;
    sgFeeCushionPct: number;
    sgFeeCushionAuto: boolean;
    sgTrailStartPct: number;
    sgTrailDistancePct: number;
    sgTrailStepPct: number;
    sgTpFixedEnabled: boolean;
    sgTpFixedPct: number;
    sgScaleOutEnabled: boolean;
    sgScaleOutPct: number;
    sgMinPartUsd: number;
    sgScaleOutThreshold: number;
  } {
    // Valores base de config global
    const base = {
      sgMinEntryUsd: parseFloat(config?.sgMinEntryUsd?.toString() || "100"),
      sgAllowUnderMin: config?.sgAllowUnderMin ?? true,
      sgBeAtPct: parseFloat(config?.sgBeAtPct?.toString() || "1.5"),
      sgFeeCushionPct: parseFloat(config?.sgFeeCushionPct?.toString() || "0.45"),
      sgFeeCushionAuto: config?.sgFeeCushionAuto ?? true,
      sgTrailStartPct: parseFloat(config?.sgTrailStartPct?.toString() || "2"),
      sgTrailDistancePct: parseFloat(config?.sgTrailDistancePct?.toString() || "0.85"),
      sgTrailStepPct: parseFloat(config?.sgTrailStepPct?.toString() || "0.25"),
      sgTpFixedEnabled: config?.sgTpFixedEnabled ?? false,
      sgTpFixedPct: parseFloat(config?.sgTpFixedPct?.toString() || "10"),
      sgScaleOutEnabled: config?.sgScaleOutEnabled ?? true,
      sgScaleOutPct: parseFloat(config?.sgScaleOutPct?.toString() || "35"),
      sgMinPartUsd: parseFloat(config?.sgMinPartUsd?.toString() || "50"),
      sgScaleOutThreshold: parseFloat(config?.sgScaleOutThreshold?.toString() || "80"),
    };

    // Aplicar overrides por par si existen
    const overrides = config?.sgPairOverrides?.[pair];
    if (overrides) {
      const merged = { ...base };
      // Floats
      if (overrides.sgMinEntryUsd !== undefined) merged.sgMinEntryUsd = parseFloat(overrides.sgMinEntryUsd.toString());
      if (overrides.sgBeAtPct !== undefined) merged.sgBeAtPct = parseFloat(overrides.sgBeAtPct.toString());
      if (overrides.sgFeeCushionPct !== undefined) merged.sgFeeCushionPct = parseFloat(overrides.sgFeeCushionPct.toString());
      if (overrides.sgTrailStartPct !== undefined) merged.sgTrailStartPct = parseFloat(overrides.sgTrailStartPct.toString());
      if (overrides.sgTrailDistancePct !== undefined) merged.sgTrailDistancePct = parseFloat(overrides.sgTrailDistancePct.toString());
      if (overrides.sgTrailStepPct !== undefined) merged.sgTrailStepPct = parseFloat(overrides.sgTrailStepPct.toString());
      if (overrides.sgTpFixedPct !== undefined) merged.sgTpFixedPct = parseFloat(overrides.sgTpFixedPct.toString());
      if (overrides.sgMinPartUsd !== undefined) merged.sgMinPartUsd = parseFloat(overrides.sgMinPartUsd.toString());
      if (overrides.sgScaleOutPct !== undefined) merged.sgScaleOutPct = parseFloat(overrides.sgScaleOutPct.toString());
      if (overrides.sgScaleOutThreshold !== undefined) merged.sgScaleOutThreshold = parseFloat(overrides.sgScaleOutThreshold.toString());
      // Booleans
      if (overrides.sgAllowUnderMin !== undefined) merged.sgAllowUnderMin = !!overrides.sgAllowUnderMin;
      if (overrides.sgFeeCushionAuto !== undefined) merged.sgFeeCushionAuto = !!overrides.sgFeeCushionAuto;
      if (overrides.sgTpFixedEnabled !== undefined) merged.sgTpFixedEnabled = !!overrides.sgTpFixedEnabled;
      if (overrides.sgScaleOutEnabled !== undefined) merged.sgScaleOutEnabled = !!overrides.sgScaleOutEnabled;
      return merged;
    }

    return base;
  }

  private isPairInCooldown(pair: string): boolean {
    const cooldownUntil = this.pairCooldowns.get(pair);
    if (!cooldownUntil) return false;
    
    if (Date.now() >= cooldownUntil) {
      this.pairCooldowns.delete(pair);
      return false;
    }
    return true;
  }

  private setPairCooldown(pair: string): void {
    const cooldownUntil = Date.now() + this.COOLDOWN_DURATION_MS;
    this.pairCooldowns.set(pair, cooldownUntil);
    log(`${pair} en cooldown por ${this.COOLDOWN_DURATION_MS / 60000} minutos`, "trading");
  }

  private shouldSendExposureAlert(pair: string): boolean {
    const lastAlert = this.lastExposureAlert.get(pair) || 0;
    if (Date.now() - lastAlert < this.EXPOSURE_ALERT_INTERVAL_MS) {
      return false;
    }
    this.lastExposureAlert.set(pair, Date.now());
    return true;
  }

  // === SPREAD FILTER (delegated to SpreadFilter) ===
  private async checkSpreadForBuy(pair: string, ticker: { bid: number; ask: number; last: number }, regime: string | null, config: any) {
    return this.spreadFilter.checkSpreadForBuy(pair, ticker, regime, config);
  }

  // === MEJORA 2: Horarios de Trading ===
  private isWithinTradingHours(config: any): { withinHours: boolean; hourUTC: number; start: number; end: number } {
    const tradingHoursEnabled = config.tradingHoursEnabled ?? true;
    const start = parseInt(config.tradingHoursStart?.toString() || "8");
    const end = parseInt(config.tradingHoursEnd?.toString() || "22");
    
    if (!tradingHoursEnabled) {
      return { withinHours: true, hourUTC: new Date().getUTCHours(), start, end };
    }
    
    const now = new Date();
    const hourUTC = now.getUTCHours();
    
    return { withinHours: hourUTC >= start && hourUTC < end, hourUTC, start, end };
  }

  // === MEJORA 3: Position Sizing Dinámico ===
  private getConfidenceSizingFactor(confidence: number): number {
    if (confidence >= CONFIDENCE_SIZING_THRESHOLDS.high.min) {
      return CONFIDENCE_SIZING_THRESHOLDS.high.factor;
    } else if (confidence >= CONFIDENCE_SIZING_THRESHOLDS.medium.min) {
      return CONFIDENCE_SIZING_THRESHOLDS.medium.factor;
    } else if (confidence >= CONFIDENCE_SIZING_THRESHOLDS.low.min) {
      return CONFIDENCE_SIZING_THRESHOLDS.low.factor;
    }
    return 0; // No trade if confidence < 0.6
  }

  // === ENGINE TICK: Heartbeat cada 60s ===
  private async emitEngineTick(): Promise<void> {
    if (!this.isRunning) return;

    try {
      const config = await storage.getBotConfig();
      const now = Date.now();
      const lastCompletedScanTime = this.lastEmittedScanTime;
      const timeSinceLastScanMs = lastCompletedScanTime > 0 ? now - lastCompletedScanTime : 0;
      
      const openPositionsPairs = Array.from(this.openPositions.keys());
      
      await botLogger.info("ENGINE_TICK", "Motor activo - escaneo en curso", {
        activePairs: config?.activePairs || [],
        openPositionsCount: this.openPositions.size,
        openPositionsPairs,
        lastScanAt: lastCompletedScanTime > 0 ? new Date(lastCompletedScanTime).toISOString() : null,
        lastScanId: this.lastEmittedScanId || null,
        timeSinceLastScanMs,
        balanceUsd: this.currentUsdBalance,
        isDailyLimitReached: this.isDailyLimitReached,
        dailyPnL: this.dailyPnL,
      });

      this.lastTickTime = now;

      // Emitir MARKET_SCAN_SUMMARY usando lastEmittedResults (snapshot del último scan completo)
      if (this.lastEmittedResults.size > 0) {
        const regimeDetectionEnabled = config?.regimeDetectionEnabled ?? false;
        
        // Usar el snapshot de resultados del último scan completado
        const scanResultsSnapshot = new Map(this.lastEmittedResults);
        const sourcePairs = Array.from(scanResultsSnapshot.keys());
        const scanId = this.lastEmittedScanId;
        const scanTime = this.lastEmittedScanTime;
        
        log(`[SCAN_SUMMARY_COUNT] scanId=${scanId} expected=${sourcePairs.length} got=${sourcePairs.length} missing=[]`, "trading");
        
        const scanSummary: Record<string, any> = {};
        
        for (const [pair, result] of scanResultsSnapshot) {
          try {
            const pairData: Record<string, any> = { ...result };
            
            if (regimeDetectionEnabled) {
              try {
                const regimeAnalysis = await this.getMarketRegimeWithCache(pair);
                pairData.regime = regimeAnalysis.regime;
                pairData.regimeReason = regimeAnalysis.reason;
              } catch (regimeErr) {
                pairData.regime = "ERROR";
                pairData.regimeReason = "Error obteniendo régimen";
              }
            }
            
            scanSummary[pair] = pairData;
          } catch (loopErr: any) {
            log(`[SCAN_SUMMARY_PAIR_ERR] scanId=${scanId} pair=${pair} error=${loopErr.message}`, "trading");
            scanSummary[pair] = { ...result, regime: "ERROR", regimeReason: "Build error" };
          }
        }

        // Post-build validation
        const builtPairs = Object.keys(scanSummary);
        log(`[SCAN_SUMMARY_BUILD] scanId=${scanId} source=${sourcePairs.length} built=${builtPairs.length}`, "trading");
        if (builtPairs.length !== sourcePairs.length) {
          log(`[SCAN_SUMMARY_MISMATCH] scanId=${scanId} source=[${sourcePairs.join(",")}] built=[${builtPairs.join(",")}]`, "trading");
        }

        await botLogger.info("MARKET_SCAN_SUMMARY", "Resumen de escaneo de mercado", {
          pairs: scanSummary,
          scanTime: scanTime > 0 ? new Date(scanTime).toISOString() : null,
          regimeDetectionEnabled,
          _meta: { sourceCount: sourcePairs.length, builtCount: builtPairs.length, scanId },
        });
      }
    } catch (error: any) {
      log(`Error emitiendo ENGINE_TICK: ${error.message}`, "trading");
    }
  }

  // Helper to get cooldown remaining seconds
  private getCooldownRemainingSec(pair: string): number | undefined {
    const cooldownUntil = this.pairCooldowns.get(pair);
    if (!cooldownUntil) return undefined;
    const remaining = Math.max(0, Math.floor((cooldownUntil - Date.now()) / 1000));
    return remaining > 0 ? remaining : undefined;
  }

  private getStopLossCooldownRemainingSec(pair: string): number | undefined {
    const cooldownUntil = this.stopLossCooldowns.get(pair);
    if (!cooldownUntil) return undefined;
    const remaining = Math.max(0, Math.floor((cooldownUntil - Date.now()) / 1000));
    return remaining > 0 ? remaining : undefined;
  }

  // === MEJORA 4: Cooldown Post Stop-Loss ===
  private isPairInStopLossCooldown(pair: string): boolean {
    const cooldownUntil = this.stopLossCooldowns.get(pair);
    if (!cooldownUntil) return false;
    
    if (Date.now() >= cooldownUntil) {
      this.stopLossCooldowns.delete(pair);
      return false;
    }
    return true;
  }

  private setStopLossCooldown(pair: string): void {
    const cooldownUntil = Date.now() + POST_STOPLOSS_COOLDOWN_MS;
    this.stopLossCooldowns.set(pair, cooldownUntil);
    log(`${pair} en cooldown post-SL por ${POST_STOPLOSS_COOLDOWN_MS / 60000} minutos`, "trading");
  }

  private isProfitableAfterFees(takeProfitPct: number): { 
    isProfitable: boolean; 
    minProfitRequired: number; 
    roundTripFees: number;
    netExpectedProfit: number;
  } {
    const roundTripFees = getRoundTripFeePct();
    const minProfitRequired = roundTripFees * MIN_PROFIT_MULTIPLIER;
    const netExpectedProfit = takeProfitPct - roundTripFees;
    
    return {
      isProfitable: takeProfitPct >= minProfitRequired,
      minProfitRequired,
      roundTripFees,
      netExpectedProfit,
    };
  }

  // === MOMENTUM (VELAS) - Helpers ===
  private getTimeframeIntervalMinutes(timeframe: string): number {
    switch (timeframe) {
      case "5m": return 5;
      case "15m": return 15;
      case "1h": return 60;
      default: return 5;
    }
  }

  private async getLastClosedCandle(pair: string, timeframe: string): Promise<OHLCCandle | null> {
    const key = `${pair}:${timeframe}`;
    const backoffUntil = this.candleFetchBackoff.get(key) || 0;
    if (Date.now() < backoffUntil) {
      return null; // silencioso durante backoff, evita loop de rate-limit
    }
    try {
      const intervalMinutes = this.getTimeframeIntervalMinutes(timeframe);
      const candles = await this.getCachedOHLC(pair, intervalMinutes);
      if (!candles || candles.length < 2) return null;
      this.candleFetchBackoff.delete(key); // limpiar backoff al tener éxito
      return candles[candles.length - 2];
    } catch (error: any) {
      const isRateLimit = error.message?.includes('Too many requests') ||
        error.message?.includes('EAPI:Rate limit') ||
        error.message?.includes('Rate limit exceed');
      if (isRateLimit) {
        this.candleFetchBackoff.set(key, Date.now() + this.CANDLE_FETCH_BACKOFF_MS);
        log(`[CANDLE_RATE_LIMIT] ${pair}/${timeframe}: rate limit → backoff ${this.CANDLE_FETCH_BACKOFF_MS / 1000}s`, "trading");
        return null;
      }
      log(`Error obteniendo vela cerrada ${pair}/${timeframe}: ${error.message}`, "trading");
      return null;
    }
  }

  private isNewCandleClosed(pair: string, timeframe: string, candleTime: number): boolean {
    const key = `${pair}:${timeframe}`;
    const lastTs = this.lastEvaluatedCandle.get(key) || 0;
    if (candleTime > lastTs) {
      this.lastEvaluatedCandle.set(key, candleTime);
      return true;
    }
    return false;
  }

  /**
   * FASE 1 Rate-limit guard: solo llama a la API de Kraken cuando es probable
   * que haya una vela nueva cerrada, evitando "Too many requests" con polling 5s.
   * 
   * Lógica basada en última vela procesada (no en reloj actual):
   *  - lastTs = openTime de la última vela procesada
   *  - lastTs + intervalSec = closeTime de esa vela = openTime de la siguiente
   *  - lastTs + 2*intervalSec = closeTime de la siguiente (la que queremos detectar)
   *  - Si estamos pasados del cierre esperado + 10s → catch-up inmediato
   *  - Solo consulta API dentro de ventana [-30s, +10s] del cierre esperado
   * 
   * Resultado: ~3-8 API calls/min en vez de ~60/min
   */
  private shouldPollForNewCandle(pair: string, timeframe: string): boolean {
    const key = `${pair}:${timeframe}`;
    const lastTs = this.lastEvaluatedCandle.get(key) || 0;
    if (lastTs === 0) return true; // Primera ejecución, siempre consultar

    const intervalSec = this.getTimeframeIntervalMinutes(timeframe) * 60;
    const nowSec = Math.floor(Date.now() / 1000);
    const nextUnprocessedClose = lastTs + 2 * intervalSec;

    // FASE 2 — DESYNC_TOO_LARGE: desfase mayor que N intervalos → no intentar catch-up
    const lagSec = nowSec - nextUnprocessedClose;
    if (lagSec > this.CATCH_UP_MAX_LAG_INTERVALS * intervalSec) {
      const lagIntervals = (lagSec / intervalSec).toFixed(1);
      log(`[CANDLE_POLL] ${pair}/${timeframe} DESYNC_TOO_LARGE: lag=${lagSec}s (${lagIntervals}x interval=${intervalSec}s) > max=${this.CATCH_UP_MAX_LAG_INTERVALS} — resetting state, waiting for next natural close`, "trading");
      this.lastEvaluatedCandle.delete(key);
      this.catchUpLastFiredMs.delete(key);
      return false;
    }

    // FASE 2 — Catch-up con cooldown: solo 1 poll cada CATCH_UP_COOLDOWN_MS por par
    if (nowSec > nextUnprocessedClose + 10) {
      const lastCatchUp = this.catchUpLastFiredMs.get(key) || 0;
      const msSinceLastCatchUp = Date.now() - lastCatchUp;
      if (msSinceLastCatchUp < this.CATCH_UP_COOLDOWN_MS) {
        return false; // Cooldown activo, skip
      }
      this.catchUpLastFiredMs.set(key, Date.now());
      log(`[CANDLE_POLL] ${pair}/${timeframe} CATCH-UP: missed window, now=${new Date(nowSec * 1000).toISOString().slice(11,19)} expectedClose=${new Date(nextUnprocessedClose * 1000).toISOString().slice(11,19)} lastProcessed=${new Date(lastTs * 1000).toISOString().slice(11,19)} → polling`, "trading");
      return true;
    }

    // Todavía no es momento: la siguiente vela no ha cerrado aún
    if (nowSec < nextUnprocessedClose - 30) return false;

    // Dentro de ventana de polling [-30s, +10s] del próximo cierre no procesado
    return true;
  }

  private async analyzeWithCandleStrategy(
    pair: string,
    timeframe: string,
    candle: OHLCCandle,
    adjustedMinSignals?: number,
    regime?: MarketRegime | string | null,
    adx?: number
  ): Promise<TradeSignal> {
    const intervalMinutes = this.getTimeframeIntervalMinutes(timeframe);
    const candles = await this.getCachedOHLC(pair, intervalMinutes);
    if (!candles || candles.length < 20) {
      return { action: "hold", pair, confidence: 0, reason: "Datos insuficientes para análisis de velas", signalsCount: 0, minSignalsRequired: 4 };
    }
    
    const closedCandles = candles.slice(0, -1);

    // Cache ATR% for ExitManager dynamic trailing
    if (closedCandles.length >= 15) {
      const atrInput = closedCandles.slice(-15).map(c => ({ price: c.close, timestamp: c.time, high: c.high, low: c.low, volume: c.volume }));
      const atrPct = _calculateATRPercent(atrInput, 14);
      if (atrPct > 0) this.atrPercentCache.set(pair, atrPct);
    }
    
    // B1: Aplicar filtro MTF a Momentum Velas (igual que en ciclos)
    const mtfData = await this.getMultiTimeframeData(pair);
    const mtfAnalysis = mtfData ? this.analyzeMultiTimeframe(mtfData) : null;
    
    let signal = this.momentumCandlesStrategy(pair, closedCandles, candle.close, adjustedMinSignals);

    // Feature flags — una sola lectura para toda la función
    const flags = this.getFeatureFlags();

    // FASE 8: Price Acceleration Filter — bloquear si la aceleración de precio es negativa
    if (flags.priceAccelerationFilterEnabled && signal.action === "buy" && signal.priceAcceleration !== undefined) {
      const ACCEL_THRESHOLD = -0.5; // Bloquear si la última vela aceleró <-50% vs la anterior
      if (signal.priceAcceleration < ACCEL_THRESHOLD) {
        log(`[PRICE_ACCEL] ${pair}: BUY bloqueado por deceleración (accel=${signal.priceAcceleration.toFixed(2)} < ${ACCEL_THRESHOLD})`, "trading");
        signal = {
          ...signal,
          action: "hold",
          reason: `Price Acceleration Filter: momentum decelerando (${signal.priceAcceleration.toFixed(2)} < ${ACCEL_THRESHOLD}) | ${signal.reason}`,
          confidence: 0.3,
        };
      }
    }

    const hybridCfg = this.getHybridGuardConfig();
    let activeHybridWatch: any | null = null;
    if (hybridCfg?.enabled) {
      try {
        await this.expireHybridWatchesIfNeeded();
        activeHybridWatch = await storage.getActiveHybridReentryWatch({
          exchange: (this.getTradingExchangeType() ?? "none"),
          pair,
          strategy: `momentum_candles_${timeframe}`,
        });
      } catch (e: any) {
        activeHybridWatch = null;
      }
    }
    
    // === ENTRY DECISION CONTEXT — fuente única de verdad para todos los indicadores ===
    // Construido UNA sola vez por ciclo/par. Todos los guardias y detectores leen de aquí.
    const entryCtx = buildEntryDecisionContext(
      pair,
      `momentum_candles_${timeframe}`,
      timeframe,
      regime?.toString() ?? null,
      closedCandles,
      candle.close,
      mtfAnalysis?.alignment ?? null
    );
    this.lastEntryContext.set(pair, entryCtx);
    log(`[ENTRY_CONTEXT_BUILT] ${pair}: ema10=${entryCtx.ema10?.toFixed(4) ?? 'N/A'} ema20=${entryCtx.ema20?.toFixed(4) ?? 'N/A'} volRatio=${entryCtx.volumeRatio?.toFixed(2) ?? 'N/A'}x macdSlope=${entryCtx.macdHistSlope?.toFixed(6) ?? 'N/A'} complete=${entryCtx.dataComplete} id=${entryCtx.decisionId}`, "trading");

    // Expansion detector — usa valores del contexto (sin recalcular)
    let expansionResult: MomentumExpansionResult | null = null;
    if (signal.action === "buy" &&
        closedCandles.length >= 27 &&
        entryCtx.ema10 !== null && entryCtx.ema20 !== null &&
        entryCtx.macdHist !== null && entryCtx.prevMacdHist !== null &&
        entryCtx.avgVolume20 !== null) {
      const _currSpread = entryCtx.ema20 > 0 ? (entryCtx.ema10 - entryCtx.ema20) / entryCtx.ema20 : 0;
      const _prevSpread = (entryCtx.prevEma20 && entryCtx.prevEma20 > 0 && entryCtx.prevEma10 !== null)
        ? (entryCtx.prevEma10 - entryCtx.prevEma20) / entryCtx.prevEma20 : 0;
      const expansionCtxObj: MomentumExpansionContext = {
        open:   entryCtx.lastCandle!.open,
        high:   entryCtx.lastCandle!.high,
        low:    entryCtx.lastCandle!.low,
        close:  entryCtx.lastCandle!.close,
        volume: entryCtx.lastCandle!.volume,
        avgVolume20: entryCtx.avgVolume20,
        ema10: entryCtx.ema10,
        ema20: entryCtx.ema20,
        emaSpreadPctDelta: _currSpread - _prevSpread,
        prevHigh: entryCtx.prevCandle?.high ?? 0,
        macdHist: entryCtx.macdHist,
        prevMacdHist: entryCtx.prevMacdHist,
      };
      expansionResult = evaluateMomentumExpansion(expansionCtxObj);
      entryCtx.expansionResult = expansionResult;
      signal.momentumExpansion = expansionResult;
      log(`[MED_EXPANSION] ${pair}: score=${expansionResult.score} isExpansion=${expansionResult.isExpansion} confidence=${expansionResult.confidence} reasons=[${expansionResult.reasons.join(',')}]`, "trading");
    }

    // Hard guards estructurales — deben evaluarse antes del anti-cresta
    if (signal.action === "buy") {
      log(`[ENTRY_PIPELINE] ${pair}: pipeline=candle strategy=momentum_candles_${timeframe} regime=${regime ?? "N/A"} confidence=${(signal.confidence * 100).toFixed(0)}% signals=${signal.signalsCount ?? "?"}/${adjustedMinSignals ?? signal.minSignalsRequired}`, "trading");
      validateEntryMetrics(entryCtx);
      log(`[ENTRY_DATA_VALIDATION] ${pair}: complete=${entryCtx.dataComplete} missing=[${entryCtx.missingMetrics.join(",")}] id=${entryCtx.decisionId}`, "trading");
      const guardResult = evaluateHardGuards(entryCtx);
      if (guardResult.blocked) {
        log(`[ENTRY_HARD_GUARD_BLOCK] ${pair}: decisionId=${entryCtx.decisionId} blockers=[${guardResult.blockers.join(' | ')}]`, "trading");
        this.telegramService.sendSignalRejectionAlert(
          pair,
          `Hard Guard: ${guardResult.blockers[0]}`,
          "HARD_GUARD",
          {
            regime: regime?.toString(),
            mtfAlignment: entryCtx.mtfAlignment ?? undefined,
            signalsCount: signal.signalsCount,
            minSignalsRequired: adjustedMinSignals ?? signal.minSignalsRequired,
            volumeRatio: entryCtx.volumeRatio ?? undefined,
            priceVsEma20Pct: entryCtx.priceVsEma20Pct ?? undefined,
            selectedStrategy: `momentum_candles_${timeframe}`,
            rawSignal: "BUY",
            currentPrice: candle.close,
            ema20: entryCtx.ema20 ?? undefined,
          }
        ).catch((e: any) => log(`[ALERT_ERR] sendSignalRejectionAlert HARD_GUARD: ${e?.message}`, "trading"));
        return {
          action: "hold", pair, confidence: 0.2,
          reason: `[ENTRY_GUARD_BLOCK] ${guardResult.blockers[0]}`,
          signalsCount: signal.signalsCount,
          minSignalsRequired: adjustedMinSignals ?? signal.minSignalsRequired,
        };
      }
      if (guardResult.warnings.length > 0) {
        log(`[ENTRY_HARD_GUARD_WARN] ${pair}: decisionId=${entryCtx.decisionId} warnings=[${guardResult.warnings.join(' | ')}]`, "trading");
      }
      log(`[ENTRY_GUARDS_PASSED] ${pair}: pipeline=candle regime=${regime ?? "N/A"} conf=${(signal.confidence * 100).toFixed(0)}% decisionId=${entryCtx.decisionId}`, "trading");
    }

    // === FILTRO ANTI-CRESTA (Fase 2.4) ===
    // Bloquea compras cuando: volumen > 1.5x promedio Y precio > 1% sobre EMA20
    // Esto evita compras tardías en momentum agotado
    if (signal.action === "buy" && closedCandles.length >= 20) {
      // Usar valores del contexto (fuente única de verdad)
      const ema20           = entryCtx.ema20 ?? 0;
      const currentPrice    = candle.close;
      const priceVsEma20Pct = entryCtx.priceVsEma20Pct ?? 0;
      const volumeRatio     = entryCtx.volumeRatio ?? 1;
      const lastClosedCandle = closedCandles[closedCandles.length - 1];

      const watchReason = activeHybridWatch ? this.normalizeHybridReason(activeHybridWatch.reason) : null;
      if (
        activeHybridWatch &&
        signal.action === 'buy' &&
        watchReason === 'ANTI_CRESTA' &&
        hybridCfg?.antiCresta?.enabled !== false
      ) {
        // FIX: use full shouldReleaseAntiCrestaWatch (priceVsEma20 + wick + vol + detector)
        const releaseCheck = this.shouldReleaseAntiCrestaWatch({
          pair, priceVsEma20Pct, volumeRatio,
          lastClosedCandle, hybridCfg, expansionResult,
        });
        log(`[ANTI_CRESTA_RELEASE_CHECK] ${pair}: watchId=${activeHybridWatch.id} released=${releaseCheck.released} reason=${releaseCheck.reason}`, "trading");
        if (releaseCheck.released) {
          signal.hybridGuard = { watchId: activeHybridWatch.id, reason: 'ANTI_CRESTA' };
          signal.reason = `${signal.reason} | HYBRID_REENTRY(ANTI_CRESTA)`;
        } else {
          // HARD BLOCK: watch active and release conditions NOT met
          log(`[ANTI_CRESTA_WATCH_ACTIVE] ${pair}: watchId=${activeHybridWatch.id} blocking buy | ${releaseCheck.reason}`, "trading");
          log(`[ENTRY_BLOCKED_ANTI_CRESTA] ${pair}: WATCH_ACTIVE watchId=${activeHybridWatch.id}`, "trading");
          return {
            action: "hold", pair, confidence: 0.3,
            reason: `[ANTI_CRESTA_WATCH_ACTIVE] watchId=${activeHybridWatch.id} | ${releaseCheck.reason}`,
            signalsCount: signal.signalsCount,
            minSignalsRequired: adjustedMinSignals ?? signal.minSignalsRequired,
          };
        }
      }

      // === PARTE E — Late Entry Safety Rules ===
      // Block obvious late entries even when no active watch
      if (!signal.hybridGuard) {
        const range = Math.max(lastClosedCandle.high - lastClosedCandle.low, 1e-9);
        const upperWickRatio = (lastClosedCandle.high - Math.max(lastClosedCandle.open, lastClosedCandle.close)) / range;
        const closeLocation  = (lastClosedCandle.close - lastClosedCandle.low) / range;

        let lateEntryReason: string | null = null;
        if (priceVsEma20Pct > 0.012) {
          lateEntryReason = `LATE_ENTRY_EXTENDED pct=${(priceVsEma20Pct * 100).toFixed(2)}% > 1.2%`;
        } else if (upperWickRatio > 0.35) {
          lateEntryReason = `LATE_ENTRY_WICK ratio=${upperWickRatio.toFixed(2)} > 0.35`;
        } else if (volumeRatio < 1.0 && priceVsEma20Pct > 0.005) {
          lateEntryReason = `LATE_ENTRY_LOW_VOL vol=${volumeRatio.toFixed(2)}x < 1.0 with extended price`;
        } else if (closeLocation < 0.6 && priceVsEma20Pct > 0.005) {
          lateEntryReason = `LATE_ENTRY_CLOSE_LOW loc=${closeLocation.toFixed(2)} < 0.6`;
        }

        if (lateEntryReason) {
          log(`[ENTRY_BLOCKED_LATE_ENTRY] ${pair}: ${lateEntryReason}`, "trading");
          return {
            action: "hold", pair, confidence: 0.3,
            reason: `[LATE_ENTRY_BLOCK] ${lateEntryReason}`,
            signalsCount: signal.signalsCount,
            minSignalsRequired: adjustedMinSignals ?? signal.minSignalsRequired,
          };
        }
      }

      // Anti-cresta: volumen alto + sobrecompra respecto a EMA20
      if (volumeRatio > 1.5 && priceVsEma20Pct > 0.01) {
        const rejectionReason = `Anti-Cresta: Volumen ${volumeRatio.toFixed(1)}x + Precio ${(priceVsEma20Pct * 100).toFixed(2)}% sobre EMA20`;
        log(`[ENTRY_BLOCKED_ANTI_CRESTA] ${pair}: vol=${volumeRatio.toFixed(2)}x pct=${(priceVsEma20Pct * 100).toFixed(2)}%`, "trading");
        log(`[ANTI_CRESTA_BLOCK] ${pair}: reason=${rejectionReason} ttl=${this.getHybridGuardConfig()?.ttlMinutes ?? 120}m`, "trading");

        await this.maybeCreateHybridReentryWatch({
          pair,
          timeframe,
          strategyId: `momentum_candles_${timeframe}`,
          reason: 'ANTI_CRESTA',
          regime: regime?.toString(),
          rawSignal: signal.action.toUpperCase(),
          rejectPrice: currentPrice,
          ema20,
          priceVsEma20Pct,
          volumeRatio,
          mtfAlignment: mtfAnalysis?.alignment,
          signalsCount: signal.signalsCount,
          minSignalsRequired: adjustedMinSignals ?? signal.minSignalsRequired,
          rejectionReasonText: rejectionReason,
        });
        
        this.telegramService.sendSignalRejectionAlert(
          pair,
          rejectionReason,
          "ANTI_CRESTA",
          {
            regime: regime?.toString(),
            mtfAlignment: mtfAnalysis?.alignment,
            signalsCount: signal.signalsCount,
            minSignalsRequired: adjustedMinSignals ?? signal.minSignalsRequired,
            volumeRatio,
            priceVsEma20Pct,
            selectedStrategy: `momentum_candles_${timeframe}`,
            rawSignal: signal.action.toUpperCase(),
            currentPrice,
            ema20,
          }
        ).catch(err => log(`[ALERT_ERR] sendSignalRejectionAlert ANTI_CRESTA: ${err.message}`, "trading"));
        
        return { 
          action: "hold", 
          pair, 
          confidence: 0.3, 
          reason: `Señal filtrada: ${rejectionReason}`,
          signalsCount: signal.signalsCount,
          minSignalsRequired: adjustedMinSignals ?? signal.minSignalsRequired,
        };
      }
    }
    
    // FASE 7: Volume Override — relajar MTF check cuando volumeRatio >= 2.5 (breakout de volumen extremo)
    if (flags.volumeOverrideEnabled && signal.action === "buy" && (signal.volumeRatio ?? 0) >= 2.5) {
      const vol = (signal.volumeRatio ?? 0).toFixed(1);
      log(`[VOLUME_OVERRIDE] ${pair}: volumeRatio=${vol}x >= 2.5 → bypass MTF_STRICT check`, "trading");
      signal = { ...signal, reason: `${signal.reason} | VOLUME_OVERRIDE(${vol}x)` };
    }

    // FASE 6: ATR% para MTF dinámico — usa EntryDecisionContext (sin recalcular)
    const atrPctForMtf: number | undefined = entryCtx.atrPct ?? undefined;

    // Aplicar filtro MTF si hay señal activa (ahora con régimen para umbrales estrictos)
    const skipMtfForVolumeOverride = flags.volumeOverrideEnabled && signal.action === "buy" && (signal.volumeRatio ?? 0) >= 2.5;
    if (mtfAnalysis && signal.action !== "hold" && !skipMtfForVolumeOverride) {
      const mtfBoost = this.applyMTFFilter(signal, mtfAnalysis, regime, adx, atrPctForMtf);
      if (mtfBoost.filtered) {
        // FASE 9: Volume Breakout Override — permitir entrada si volumen extremo + condiciones de seguridad
        const volumeBreakoutOverride =
          flags.volumeBreakoutOverrideEnabled &&
          signal.action === "buy" &&
          (signal.volumeRatio ?? 0) >= 2.5 &&
          (adx ?? 0) >= 20 &&
          mtfAnalysis.alignment > -0.40 &&
          regime !== "RANGE";

        if (volumeBreakoutOverride) {
          log(`[MTF_BREAKOUT_OVERRIDE] ${pair} vol=${(signal.volumeRatio ?? 0).toFixed(2)} mtf=${mtfAnalysis.alignment.toFixed(2)} ADX=${(adx ?? 0).toFixed(0)} regime=${regime}`, "trading");
          signal.reason += ` | BREAKOUT_OVERRIDE(vol=${(signal.volumeRatio ?? 0).toFixed(2)}, mtf=${mtfAnalysis.alignment.toFixed(2)})`;
          signal.confidence = Math.min(0.85, signal.confidence * 0.9);
          this.updatePairTrace(pair, { volumeBreakoutOverride: true });
        } else {
          // Si es filtro MTF_STRICT, crear watch y enviar alerta de rechazo
          if (mtfBoost.filterType === "MTF_STRICT" && signal.action === "buy") {
            await this.maybeCreateHybridReentryWatch({
              pair,
              timeframe,
              strategyId: `momentum_candles_${timeframe}`,
              reason: 'MTF_STRICT',
              regime: regime?.toString(),
              rawSignal: signal.action.toUpperCase(),
              rejectPrice: entryCtx.currentPrice || undefined,
              ema20: entryCtx.ema20 || undefined,
              priceVsEma20Pct: entryCtx.priceVsEma20Pct ?? 0,
              volumeRatio: entryCtx.volumeRatio ?? 1,
              mtfAlignment: mtfAnalysis?.alignment,
              signalsCount: signal.signalsCount,
              minSignalsRequired: adjustedMinSignals ?? signal.minSignalsRequired,
              rejectionReasonText: mtfBoost.reason,
            });
            this.telegramService.sendSignalRejectionAlert(
              pair,
              mtfBoost.reason,
              "MTF_STRICT",
              {
                regime: regime?.toString(),
                mtfAlignment: mtfAnalysis.alignment,
                signalsCount: signal.signalsCount,
                minSignalsRequired: adjustedMinSignals ?? signal.minSignalsRequired,
                selectedStrategy: `momentum_candles_${timeframe}`,
                rawSignal: signal.action.toUpperCase(),
                currentPrice: entryCtx.currentPrice || undefined,
                ema20: entryCtx.ema20 || undefined,
                volumeRatio: entryCtx.volumeRatio ?? 1,
                priceVsEma20Pct: entryCtx.priceVsEma20Pct ?? 0,
              }
            ).catch(err => log(`[ALERT_ERR] sendSignalRejectionAlert: ${err.message}`, "trading"));
          }
          log(`[ENTRY_BLOCKED_MTF] ${pair}: ${mtfBoost.reason}`, "trading");
          return { 
            action: "hold", 
            pair, 
            confidence: 0.3, 
            reason: `Señal filtrada por MTF: ${mtfBoost.reason}`,
            signalsCount: signal.signalsCount,
            minSignalsRequired: adjustedMinSignals ?? signal.minSignalsRequired,
          };
        } // close else (no breakout override)
      } // close if (mtfBoost.filtered)
      signal.confidence = Math.min(0.95, signal.confidence + mtfBoost.confidenceBoost);
      if (mtfBoost.confidenceBoost > 0) {
        signal.reason += ` | ${mtfBoost.reason}`;
      }

      const watchReason = activeHybridWatch ? this.normalizeHybridReason(activeHybridWatch.reason) : null;
      if (
        activeHybridWatch &&
        signal.action === 'buy' &&
        watchReason === 'MTF_STRICT' &&
        hybridCfg?.mtfStrict?.enabled !== false
      ) {
        const minAlign = Number(hybridCfg?.mtfStrict?.reentryMinAlignment ?? 0.2);
        const currentAlign = Number(mtfAnalysis?.alignment);
        if (Number.isFinite(currentAlign) && currentAlign >= minAlign) {
          signal.hybridGuard = { watchId: activeHybridWatch.id, reason: 'MTF_STRICT' };
          signal.reason = `${signal.reason} | HYBRID_REENTRY(MTF_STRICT)`;
        } else {
          // HARD BLOCK: MTF_STRICT watch active and alignment NOT met
          const alignStr = Number.isFinite(currentAlign) ? currentAlign.toFixed(3) : 'N/A';
          log(`[MTF_STRICT_WATCH_ACTIVE] ${pair}: watchId=${activeHybridWatch.id} blocking buy | alignment=${alignStr} < minAlign=${minAlign}`, "trading");
          return {
            action: "hold", pair, confidence: 0.3,
            reason: `[MTF_STRICT_WATCH_ACTIVE] watchId=${activeHybridWatch.id} | alignment=${alignStr} < ${minAlign}`,
            signalsCount: signal.signalsCount,
            minSignalsRequired: adjustedMinSignals ?? signal.minSignalsRequired,
          };
        }
      }
    }

    // FASE 2: Early Momentum Entry — evaluar vela en progreso si signal=HOLD y flag activo
    // ⚠️ Riesgo: vela abierta tiene datos incompletos. Usar solo bajo condiciones muy estrictas.
    if (flags.earlyMomentumEnabled && signal.action === "hold") {
      const currentCandle = candles[candles.length - 1]; // vela en progreso (última = abierta)
      if (currentCandle && closedCandles.length >= 14) {
        const emBody = Math.abs(currentCandle.close - currentCandle.open);
        const emRange = currentCandle.high - currentCandle.low;
        const emBodyRatio = emRange > 0 ? emBody / emRange : 0;
        const emVolumeAvg = (closedCandles as any[]).slice(-10).reduce((s: number, c: any) => s + (c.volume || 0), 0) / 10;
        const emVolumeRatio = emVolumeAvg > 0 ? ((currentCandle as any).volume || 0) / emVolumeAvg : 1;
        const isBullishEM = currentCandle.close > currentCandle.open;

        // Calcular ATR% sobre velas cerradas
        const emSlice = (closedCandles as any[]).slice(-15);
        const emTrValues: number[] = emSlice.length >= 2
          ? emSlice.slice(1).map((c: any, i: number) => {
              const p = emSlice[i];
              return Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close));
            })
          : [0];
        const emAtr = emTrValues.reduce((a, b) => a + b, 0) / emTrValues.length;
        const emAtrPct = emSlice.length > 0 ? (emAtr / (emSlice[emSlice.length - 1]?.close || 1)) * 100 : 0;

        // FIX 6: Early Momentum debe respetar filtros de seguridad mínimos
        // Bloquear si MTF 4h+1h son bearish o si RSI > 70 (anti-cresta)
        const emRsi = closedCandles.length >= 14
          ? this.calculateRSI((closedCandles as any[]).slice(-14).map((c: any) => c.close))
          : 50;
        const mtfSafe = !mtfAnalysis || !(mtfAnalysis.longTerm === "bearish" && mtfAnalysis.mediumTerm === "bearish");
        const rsiSafe = emRsi < 70;

        const earlyConditions = isBullishEM && emBodyRatio >= 0.70 && emVolumeRatio >= 1.8 && emAtrPct >= 1.0 && mtfSafe && rsiSafe;

        if (earlyConditions) {
          log(`[EARLY_MOMENTUM] ${pair}: bodyRatio=${emBodyRatio.toFixed(2)} vol=${emVolumeRatio.toFixed(1)}x atr=${emAtrPct.toFixed(2)}% → early BUY`, "trading");
          const emSignal = {
            action: "buy" as const,
            pair,
            confidence: 0.62,
            reason: `Early Momentum: bodyRatio=${emBodyRatio.toFixed(2)} vol=${emVolumeRatio.toFixed(1)}x ATR=${emAtrPct.toFixed(2)}% (vela en progreso)`,
            signalsCount: 1,
            minSignalsRequired: 1,
            volumeRatio: emVolumeRatio,
          };
          // Apply hard guards to Early Momentum BUY — context already built above
          validateEntryMetrics(entryCtx);
          const emGuardResult = evaluateHardGuards(entryCtx);
          if (emGuardResult.blocked) {
            log(`[EARLY_MOMENTUM_GUARD_BLOCK] ${pair}: decisionId=${entryCtx.decisionId} blockers=[${emGuardResult.blockers.join(' | ')}]`, "trading");
            signal = { action: "hold", pair, confidence: 0.2, reason: `[EARLY_MOMENTUM_GUARD_BLOCK] ${emGuardResult.blockers[0]}`, signalsCount: 1, minSignalsRequired: 1 };
          } else {
            signal = emSignal;
          }
        }
      }
    }

    return signal;
  }

  // === CANDLE-MODE STRATEGIES (delegated to strategies.ts) ===
  private momentumCandlesStrategy(pair: string, candles: OHLCCandle[], currentPrice: number, adjustedMinSignals?: number): TradeSignal {
    const flags = this.getFeatureFlags();
    return _momentumCandlesStrategy(pair, candles, currentPrice, adjustedMinSignals, flags.signalScoringEnabled);
  }

  private meanReversionSimpleStrategy(pair: string, candles: OHLCCandle[], currentPrice: number): TradeSignal {
    return _meanReversionSimpleStrategy(pair, candles, currentPrice);
  }

  private async buildAiFeatures(pair: string, timeframe: string, confidence: number, spreadPct: number): Promise<AiFeatures> {
    try {
      const intervalMinutes = this.getTimeframeIntervalMinutes(timeframe);
      const candles = await this.getCachedOHLC(pair, intervalMinutes);
      if (!candles || candles.length < 27) {
        return aiService.extractFeatures({ confidence: confidence * 100, spreadPct });
      }
      const closed = candles.slice(0, -1);
      const closes = closed.map(c => c.close);
      const rsi = _calculateRSI(closes.slice(-14));
      const macd = _calculateMACD(closes);
      const bb = _calculateBollingerBands(closes);
      const atrInput = closed.slice(-15).map(c => ({ price: c.close, timestamp: c.time, high: c.high, low: c.low, volume: c.volume }));
      const atr = _calculateATR(atrInput);
      const ema12 = _calculateEMA(closes.slice(-12), 12);
      const ema26 = _calculateEMA(closes.slice(-26), 26);
      const last = closed[closed.length - 1].close;
      const p1h  = closed.length >= 12  ? ((last - closed[closed.length - 12].close)  / closed[closed.length - 12].close)  * 100 : 0;
      const p4h  = closed.length >= 48  ? ((last - closed[closed.length - 48].close)  / closed[closed.length - 48].close)  * 100 : 0;
      const p24h = closed.length >= 100 ? ((last - closed[closed.length - 100].close) / closed[closed.length - 100].close) * 100 : 0;
      const recentVol = closed.slice(-5).reduce((s, c) => s + c.volume, 0) / 5;
      const prevVol   = closed.slice(-10, -5).reduce((s, c) => s + c.volume, 0) / 5;
      const volChange = prevVol > 0 ? ((recentVol - prevVol) / prevVol) * 100 : 0;
      return aiService.extractFeatures({
        rsi,
        macd: { line: macd.macd, signal: macd.signal, histogram: macd.histogram },
        bollinger: { upper: bb.upper, middle: bb.middle, lower: bb.lower },
        atr, ema12, ema26,
        volume24hChange: volChange,
        priceChange1h: p1h, priceChange4h: p4h, priceChange24h: p24h,
        spreadPct, confidence: confidence * 100,
      });
    } catch {
      return aiService.extractFeatures({ confidence: confidence * 100, spreadPct });
    }
  }

  async start() {
    if (this.isRunning) return;
    
    const config = await storage.getBotConfig();
    if (!config?.isActive) {
      log("Bot no está activo, no se inicia el motor de trading", "trading");
      return;
    }

    let tradingExchange: IExchangeService;
    try {
      tradingExchange = this.getTradingExchange();
    } catch (error: any) {
      log(`Execution venue unavailable (${error?.message || error}); trading engine not started`, "trading");
      return;
    }
    if (!tradingExchange.isInitialized()) {
      log(`${ExchangeFactory.getTradingExchangeType() ?? "none"} no está configurado, no se puede iniciar el trading`, "trading");
      return;
    }

    // Load dynamic pair metadata from exchange API (step sizes, order minimums)
    const activePairs = config.activePairs || ["BTC/USD", "ETH/USD", "SOL/USD", "XRP/USD"];
    try {
      await tradingExchange.loadPairMetadata(activePairs);
      // Verify all active pairs have metadata
      const missingPairs = activePairs.filter(p => !tradingExchange.hasMetadata(p));
      if (missingPairs.length > 0) {
        log(`[CRITICAL] Missing metadata for pairs: ${missingPairs.join(", ")}. Using fallback values.`, "trading");
      }
      // Start metadata refresh timer (Kraken-specific, falls back gracefully if not available)
      if (this.krakenService.startMetadataRefresh) {
        this.krakenService.startMetadataRefresh(activePairs);
      }
    } catch (error: any) {
      log(`[CRITICAL] Failed to load pair metadata: ${error.message}. Trading will use fallback values.`, "trading");
      // Continue with fallbacks - don't block trading entirely for API failures
    }

    if (!this.telegramService.isInitialized()) {
      log("Telegram no está configurado, continuando sin notificaciones", "trading");
    }
    
    // Load dynamic configuration from ConfigService
    await this.loadDynamicConfig();
    
    // Load dryRunMode from config (Replit always forces dry run regardless of DB setting)
    const dbDryRun = (config as any).dryRunMode ?? false;
    if (this.isReplitEnvironment) {
      this.dryRunMode = true;
      log("[SAFETY] Modo DRY_RUN forzado en Replit - no se enviarán órdenes reales", "trading");
    } else {
      this.dryRunMode = dbDryRun;
      if (this.dryRunMode) {
        log("[INFO] Modo DRY_RUN activado desde configuración", "trading");
      }
    }

    try {
      const balances = await this.getTradingExchange().getBalance();
      this.currentUsdBalance = parseFloat(String(balances?.ZUSD || balances?.USD || "0"));
      log(`Balance inicial USD: $${this.currentUsdBalance.toFixed(2)}`, "trading");
    } catch (error: any) {
      log(`Error obteniendo balance inicial: ${error.message}`, "trading");
      return;
    }

    this.isRunning = true;
    log("Motor de trading iniciado", "trading");
    
    // Clear any stale pending exposure from previous runs
    this.clearAllPendingExposure();
    
    await this.loadOpenPositionsFromDB();

    // Recovery: restart FillWatcher for any PENDING_FILL positions so they don't get stuck after a restart
    await this.recoverPendingFillPositionsFromDB();
    
    // Check for expired Time-Stop positions that weren't notified
    await this.checkExpiredTimeStopPositions();
    
    const modeLabel = this.dryRunMode ? "DRY_RUN (simulación)" : "LIVE (órdenes reales)";
    
    await botLogger.info("BOT_STARTED", "Motor de trading iniciado", {
      strategy: config.strategy,
      riskLevel: config.riskLevel,
      activePairs: config.activePairs,
      balanceUsd: this.currentUsdBalance,
      openPositions: this.openPositions.size,
      dryRunMode: this.dryRunMode,
      isReplitEnvironment: this.isReplitEnvironment,
    });
    
    if (this.telegramService.isInitialized()) {
      const modeText = this.dryRunMode ? "DRY_RUN (simulación)" : "LIVE";
      const routerStatus = config.regimeRouterEnabled ? "ACTIVO" : "INACTIVO";
      await this.telegramService.sendAlertWithSubtype(`🤖 <b>KRAKEN BOT</b> 🇪🇸
━━━━━━━━━━━━━━━━━━━
✅ <b>Bot Iniciado</b>

📊 <b>Configuración:</b>
   • Estrategia: <code>${config.strategy}</code>
   • Riesgo: <code>${config.riskLevel}</code>
   • Pares: <code>${config.activePairs.join(", ")}</code>
   • Router: <code>${routerStatus}</code>

💰 <b>Estado:</b>
   • Balance: <code>$${this.currentUsdBalance.toFixed(2)}</code>
   • Posiciones: <code>${this.openPositions.size}</code>

⚙️ <b>Modo:</b> <code>${modeText}</code>
━━━━━━━━━━━━━━━━━━━`, "system", "system_bot_started");
    }
    
    const intervalMs = this.getIntervalForStrategy(config.strategy, config.signalTimeframe);
    this.intervalId = setInterval(() => this.runTradingCycle(), intervalMs);
    
    // Iniciar tick interval para ENGINE_TICK cada 60s
    this.tickIntervalId = setInterval(() => this.emitEngineTick(), this.TICK_INTERVAL_MS);
    
    this.runTradingCycle();
  }

  async stop() {
    if (!this.isRunning) return;
    
    this.isRunning = false;
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
    if (this.tickIntervalId) {
      clearInterval(this.tickIntervalId);
      this.tickIntervalId = null;
    }
    
    log("Motor de trading detenido", "trading");
    
    await botLogger.info("BOT_STOPPED", "Motor de trading detenido");
    
    if (this.telegramService.isInitialized()) {
      await this.telegramService.sendAlertWithSubtype(`🤖 <b>KRAKEN BOT</b> 🇪🇸
━━━━━━━━━━━━━━━━━━━
🛑 <b>Bot Detenido</b>

El motor de trading ha sido desactivado.
━━━━━━━━━━━━━━━━━━━`, "system", "system_bot_paused");
    }
  }

  private getIntervalForStrategy(strategy: string, signalTimeframe?: string): number {
    // FASE 1: CandleClose Trigger — scan cada 5s en modo vela para detectar cierres rápidamente
    const flags = this.getFeatureFlags();
    const isCandleMode = !!signalTimeframe && signalTimeframe !== "cycle" && strategy === "momentum";
    if (isCandleMode && flags.candleCloseTriggerEnabled) {
      log(`[FEATURE_FLAG] candleCloseTriggerEnabled=true → intervalo 5s (modo vela ${signalTimeframe})`, "trading");
      return 5000;
    }
    switch (strategy) {
      case "scalping": return 10000;
      case "grid": return 15000;
      case "momentum": return 30000;
      case "mean_reversion": return 30000;
      default: return 30000;
    }
  }

  private async loadOpenPositionsFromDB() {
    try {
      if (this.dryRunMode) {
        await this.loadDryRunPositionsFromDB();
        return;
      }
      const positions = (await storage.getOpenPositions()).filter(p=>(p.engineOwner==null || p.engineOwner==='LEGACY_NORMAL') && p.status==='OPEN');
      const currentConfig = await storage.getBotConfig();
      this.openPositions.clear();
      
      for (const pos of positions) {
        const hasSnapshot = pos.configSnapshotJson && pos.entryMode;
        let configSnapshot = hasSnapshot ? (pos.configSnapshotJson as ConfigSnapshot) : undefined;
        let entryMode = pos.entryMode || undefined;
        let needsBackfill = false;
        
        // BACKFILL: If position lacks snapshot, create one from current config (SMART_GUARD by default)
        if (!configSnapshot && currentConfig) {
          needsBackfill = true;
          entryMode = currentConfig.positionMode || "SMART_GUARD";
          
          configSnapshot = {
            stopLossPercent: parseFloat(currentConfig?.stopLossPercent?.toString() || "5"),
            takeProfitPercent: parseFloat(currentConfig?.takeProfitPercent?.toString() || "7"),
            trailingStopEnabled: currentConfig?.trailingStopEnabled ?? false,
            trailingStopPercent: parseFloat(currentConfig?.trailingStopPercent?.toString() || "2"),
            positionMode: entryMode,
          };
          
          if (entryMode === "SMART_GUARD") {
            const sgParams = this.getSmartGuardParams(pos.pair, currentConfig);
            configSnapshot.sgMinEntryUsd = sgParams.sgMinEntryUsd;
            configSnapshot.sgAllowUnderMin = sgParams.sgAllowUnderMin;
            configSnapshot.sgBeAtPct = sgParams.sgBeAtPct;
            configSnapshot.sgFeeCushionPct = sgParams.sgFeeCushionPct;
            configSnapshot.sgFeeCushionAuto = sgParams.sgFeeCushionAuto;
            configSnapshot.sgTrailStartPct = sgParams.sgTrailStartPct;
            configSnapshot.sgTrailDistancePct = sgParams.sgTrailDistancePct;
            configSnapshot.sgTrailStepPct = sgParams.sgTrailStepPct;
            configSnapshot.sgTpFixedEnabled = sgParams.sgTpFixedEnabled;
            configSnapshot.sgTpFixedPct = sgParams.sgTpFixedPct;
            configSnapshot.sgScaleOutEnabled = sgParams.sgScaleOutEnabled;
            configSnapshot.sgScaleOutPct = sgParams.sgScaleOutPct;
            configSnapshot.sgMinPartUsd = sgParams.sgMinPartUsd;
            configSnapshot.sgScaleOutThreshold = sgParams.sgScaleOutThreshold;
          }
        }
        
        // Use existing lotId or generate one for legacy positions
        const lotId = pos.lotId || generateLotId(pos.pair);
        
        // Calculate entryFee for legacy positions that don't have it stored
        const storedEntryFee = (pos as any).entryFee ? parseFloat((pos as any).entryFee) : 0;
        if (pos.entryFee==null) { this.pendingFillRecoveryUncertain.add(pos.clientOrderId ?? lotId); continue; }
        const calculatedEntryFee = storedEntryFee;
        
        const openPosition: OpenPosition = {
          lotId,
          pair: pos.pair,
          amount: parseFloat(pos.amount),
          entryPrice: parseFloat(pos.entryPrice),
          entryFee: calculatedEntryFee,
          highestPrice: parseFloat(pos.highestPrice),
          openedAt: new Date(pos.openedAt).getTime(),
          entryStrategyId: pos.entryStrategyId || "momentum_cycle",
          entrySignalTf: pos.entrySignalTf || "cycle",
          signalConfidence: pos.signalConfidence ? toConfidenceUnit(pos.signalConfidence) : undefined,
          signalReason: pos.signalReason || undefined,
          entryMode,
          configSnapshot,
          // SMART_GUARD state
          sgBreakEvenActivated: pos.sgBreakEvenActivated ?? false,
          sgCurrentStopPrice: pos.sgCurrentStopPrice ? parseFloat(pos.sgCurrentStopPrice) : undefined,
          sgTrailingActivated: pos.sgTrailingActivated ?? false,
          sgScaleOutDone: pos.sgScaleOutDone ?? false,
          // Smart Exit Engine entry context (restored from DB)
          entryContext: (pos as any).entryContextJson ?? undefined,
          executionProvenance: "REAL",
        };
        
        this.openPositions.set(lotId, openPosition);
        
        // Clean up any pending exposure for this position (now it's OPEN)
        if (pos.clientOrderId) {
          const completion = await storage.getLegacyBuyCompletion(pos.clientOrderId);
          if (completion.ready && completion.callbackDelivered) this.removePendingExposure(lotId);
        }
        
        // If position lacked lotId or snapshot, update DB
        if (!pos.lotId || needsBackfill) {
          if (!pos.lotId) {
            await storage.updateOpenPositionLotId(pos.id, lotId);
          }
          if (needsBackfill) {
            // Persist the backfilled snapshot to DB
            await this.savePositionToDB(pos.pair, openPosition);
            log(`[BACKFILL] ${pos.pair} (${lotId}): snapshot creado desde config actual (mode=${entryMode})`, "trading");
            await botLogger.info("SG_SNAPSHOT_BACKFILLED", `Snapshot backfilled for position ${pos.pair}`, {
              pair: pos.pair,
              lotId,
              entryMode,
              sgBeAtPct: configSnapshot?.sgBeAtPct,
              sgTrailStartPct: configSnapshot?.sgTrailStartPct,
              sgTrailDistancePct: configSnapshot?.sgTrailDistancePct,
              source: "loadOpenPositionsFromDB",
            });
          }
        }
        
        const snapshotInfo = hasSnapshot ? `[snapshot: ${pos.entryMode}]` : needsBackfill ? `[BACKFILLED: ${entryMode}]` : "[legacy: uses current config]";
        log(`Posición recuperada: ${pos.pair} (${lotId}) - ${pos.amount} @ $${pos.entryPrice} (${pos.entryStrategyId}/${pos.entrySignalTf}) ${snapshotInfo}`, "trading");
      }
      
      if (positions.length > 0) {
        log(`${positions.length} posiciones abiertas (${this.openPositions.size} lotes) cargadas desde la base de datos`, "trading");
        if (this.telegramService.isInitialized()) {
          const positionsList = positions.map(p => {
            const hasSnap = p.configSnapshotJson && p.entryMode;
            const snapEmoji = hasSnap ? "📸" : "⚙️";
            return `   ${snapEmoji} ${p.pair}: <code>${p.amount} @ $${parseFloat(p.entryPrice).toFixed(2)}</code>`;
          }).join("\n");
          await this.telegramService.sendAlertWithSubtype(`🤖 <b>KRAKEN BOT</b> 🇪🇸
━━━━━━━━━━━━━━━━━━━
📂 <b>Posiciones Abiertas</b>

${positionsList}
━━━━━━━━━━━━━━━━━━━`, "balance", "balance_exposure");
        }
      }
    } catch (error: any) {
      log(`Error cargando posiciones: ${error.message}`, "trading");
    }
  }

  private async loadDryRunPositionsFromDB() {
    // Expire stale open buys older than 7 days to avoid mass-exit cascade on startup
    try {
      const sevenDaysAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
      const expired = await db.update(dryRunTrades)
        .set({ status: "closed", closedAt: new Date(), reason: "Posición expirada al arrancar (>7 días)" })
        .where(and(eq(dryRunTrades.type, "buy"), eq(dryRunTrades.status, "open"), lt(dryRunTrades.createdAt, sevenDaysAgo)))
        .returning({ id: dryRunTrades.id });
      if (expired.length > 0) {
        log(`[DRY_RUN] ${expired.length} posición(es) DRY_RUN expiradas al arrancar (>7 días)`, "trading");
      }
    } catch (expErr: any) {
      log(`[DRY_RUN] Error expirando posiciones antiguas: ${expErr?.message}`, "trading");
    }

    const openBuys = await db
      .select()
      .from(dryRunTrades)
      .where(and(eq(dryRunTrades.type, "buy"), eq(dryRunTrades.status, "open")));

    this.openPositions.clear();

    if (openBuys.length === 0) {
      log("[DRY_RUN] No hay posiciones DRY_RUN abiertas para recuperar", "trading");
      return;
    }

    const currentConfig = await storage.getBotConfig();
    const entryMode = "SMART_GUARD";

    for (const trade of openBuys) {
      const configSnapshot: ConfigSnapshot = {
        stopLossPercent: parseFloat(currentConfig?.stopLossPercent?.toString() || "5"),
        takeProfitPercent: parseFloat(currentConfig?.takeProfitPercent?.toString() || "7"),
        trailingStopEnabled: currentConfig?.trailingStopEnabled ?? false,
        trailingStopPercent: parseFloat(currentConfig?.trailingStopPercent?.toString() || "2"),
        positionMode: entryMode,
      };
      if (currentConfig) {
        const sgP = this.getSmartGuardParams(trade.pair, currentConfig);
        configSnapshot.sgMinEntryUsd = sgP.sgMinEntryUsd;
        configSnapshot.sgAllowUnderMin = sgP.sgAllowUnderMin;
        configSnapshot.sgBeAtPct = sgP.sgBeAtPct;
        configSnapshot.sgFeeCushionPct = sgP.sgFeeCushionPct;
        configSnapshot.sgFeeCushionAuto = sgP.sgFeeCushionAuto;
        configSnapshot.sgTrailStartPct = sgP.sgTrailStartPct;
        configSnapshot.sgTrailDistancePct = sgP.sgTrailDistancePct;
        configSnapshot.sgTrailStepPct = sgP.sgTrailStepPct;
        configSnapshot.sgTpFixedEnabled = sgP.sgTpFixedEnabled;
        configSnapshot.sgTpFixedPct = sgP.sgTpFixedPct;
        configSnapshot.sgScaleOutEnabled = sgP.sgScaleOutEnabled;
        configSnapshot.sgScaleOutPct = sgP.sgScaleOutPct;
        configSnapshot.sgMinPartUsd = sgP.sgMinPartUsd;
        configSnapshot.sgScaleOutThreshold = sgP.sgScaleOutThreshold;
      }
      const priceNum = parseFloat(trade.price);
      const amountNum = parseFloat(trade.amount);
      const position: OpenPosition = {
        lotId: trade.simTxid,
        pair: trade.pair,
        amount: amountNum,
        entryPrice: priceNum,
        entryFee: amountNum * priceNum * (getTakerFeePct() / 100),
        highestPrice: priceNum,
        openedAt: trade.createdAt ? new Date(trade.createdAt as any).getTime() : Date.now(),
        entryStrategyId: trade.strategyId || "momentum_cycle",
        entrySignalTf: "cycle",
        signalConfidence: trade.confidence ? parseFloat(trade.confidence) : undefined,
        signalReason: trade.reason || undefined,
        entryMode,
        configSnapshot,
        sgBreakEvenActivated: false,
        sgTrailingActivated: false,
        sgScaleOutDone: false,
        executionProvenance: "DRY_RUN",
      };
      this.openPositions.set(trade.simTxid, position);
      log(`[DRY_RUN] Posición recuperada: ${trade.pair} (${trade.simTxid}) — ${amountNum.toFixed(8)} @ $${priceNum.toFixed(2)}`, "trading");
    }

    log(`[DRY_RUN] ${openBuys.length} posición(es) DRY_RUN cargadas desde BD`, "trading");
  }

  /** Reset all in-memory DRY_RUN positions (called after DB clear from API) */
  public resetDryRunPositions(): void {
    if (!this.dryRunMode) return;
    const count = this.openPositions.size;
    this.openPositions.clear();
    log(`[DRY_RUN] resetDryRunPositions: ${count} posición(es) eliminadas de memoria`, "trading");
  }

  private async savePositionToDB(pair: string, position: OpenPosition) {
    if (this.dryRunMode) return;
    try {
      await storage.saveOpenPositionByLotId({
        lotId: position.lotId,
        exchange: (this.getTradingExchangeType() ?? "none"),
        pair,
        entryPrice: position.entryPrice.toString(),
        amount: position.amount.toString(),
        entryFee: position.entryFee.toString(),
        highestPrice: position.highestPrice.toString(),
        entryStrategyId: position.entryStrategyId,
        entrySignalTf: position.entrySignalTf,
        signalConfidence: position.signalConfidence?.toString(),
        signalReason: position.signalReason,
        entryMode: position.entryMode,
        configSnapshotJson: position.configSnapshot,
        // SMART_GUARD state
        sgBreakEvenActivated: position.sgBreakEvenActivated,
        sgCurrentStopPrice: position.sgCurrentStopPrice?.toString(),
        sgTrailingActivated: position.sgTrailingActivated,
        sgScaleOutDone: position.sgScaleOutDone,
        // Smart Exit Engine entry context
        entryContextJson: position.entryContext ?? null,
      });
    } catch (error: any) {
      log(`Error guardando posición ${pair} (${position.lotId}): ${error.message}`, "trading");
    }
  }

  // Refresh SmartGuard params in configSnapshot for ALL open SMART_GUARD positions
  // Used when config changes and user wants new values to apply to existing positions
  public async refreshSmartGuardSnapshots(): Promise<{ updated: number; skipped: number; details: string[] }> {
    const currentConfig = await storage.getBotConfig();
    if (!currentConfig) {
      return { updated: 0, skipped: 0, details: ["No config found"] };
    }

    let updated = 0;
    let skipped = 0;
    const details: string[] = [];

    for (const [lotId, position] of this.openPositions.entries()) {
      if (position.entryMode !== "SMART_GUARD" || !position.configSnapshot) {
        skipped++;
        details.push(`${position.pair} (${lotId}): skipped (mode=${position.entryMode || 'unknown'})`);
        continue;
      }

      const sgParams = this.getSmartGuardParams(position.pair, currentConfig);
      const oldTrailDist = position.configSnapshot.sgTrailDistancePct;
      const oldScaleOut = position.configSnapshot.sgScaleOutEnabled;

      // Update SG fields in the snapshot
      position.configSnapshot.sgBeAtPct = sgParams.sgBeAtPct;
      position.configSnapshot.sgFeeCushionPct = sgParams.sgFeeCushionPct;
      position.configSnapshot.sgFeeCushionAuto = sgParams.sgFeeCushionAuto;
      position.configSnapshot.sgTrailStartPct = sgParams.sgTrailStartPct;
      position.configSnapshot.sgTrailDistancePct = sgParams.sgTrailDistancePct;
      position.configSnapshot.sgTrailStepPct = sgParams.sgTrailStepPct;
      position.configSnapshot.sgTpFixedEnabled = sgParams.sgTpFixedEnabled;
      position.configSnapshot.sgTpFixedPct = sgParams.sgTpFixedPct;
      position.configSnapshot.sgScaleOutEnabled = sgParams.sgScaleOutEnabled;
      position.configSnapshot.sgScaleOutPct = sgParams.sgScaleOutPct;
      position.configSnapshot.sgMinPartUsd = sgParams.sgMinPartUsd;
      position.configSnapshot.sgScaleOutThreshold = sgParams.sgScaleOutThreshold;

      // Persist to DB
      await this.savePositionToDB(position.pair, position);

      const info = `${position.pair} (${lotId}): trailDist ${oldTrailDist}→${sgParams.sgTrailDistancePct}, scaleOut ${oldScaleOut}→${sgParams.sgScaleOutEnabled}`;
      details.push(info);
      log(`[SNAPSHOT_REFRESH] ${info}`, "trading");
      updated++;
    }

    await botLogger.info("SG_SNAPSHOT_REFRESH", `SmartGuard snapshots refreshed: ${updated} updated, ${skipped} skipped`, {
      updated, skipped,
    });

    return { updated, skipped, details };
  }

  private async deletePositionFromDBByLotId(lotId: string) {
    if (this.dryRunMode) return;
    try {
      await storage.deleteOpenPositionByLotId(lotId);
    } catch (error: any) {
      log(`Error eliminando posición ${lotId}: ${error.message}`, "trading");
    }
  }

  private async updatePositionHighestPriceByLotId(lotId: string, highestPrice: number) {
    if (this.dryRunMode) return;
    try {
      await storage.updateOpenPositionByLotId(lotId, {
        highestPrice: highestPrice.toString(),
      });
    } catch (error: any) {
      log(`Error actualizando highestPrice ${lotId}: ${error.message}`, "trading");
    }
  }

  // Smart Exit decisions cache — exposed for diagnostics and UI
  private smartExitDecisions: Map<string, SmartExitDecision> = new Map();

  getSmartExitDecisions(): Map<string, SmartExitDecision> {
    return this.smartExitDecisions;
  }

  private async evaluateOpenPositionsWithSmartExit(config: any, balances: any) {
    if (this.openPositions.size === 0) return;

    const seConfig = smartExitEngine.getConfig(config.smartExitConfig);
    if (!seConfig.enabled) return;

    const signalTimeframe = config.signalTimeframe || "cycle";
    const intervalMinutes = signalTimeframe !== "cycle"
      ? this.getTimeframeIntervalMinutes(signalTimeframe)
      : 5; // default 5m for candle data

    // Snapshot entries to avoid mutation-during-iteration when deleting closed positions
    const positionEntries = Array.from(this.openPositions.entries());

    // Per-pair cache to avoid duplicate API calls for multiple lots of the same pair
    const pairCandleCache = new Map<string, OHLCCandle[] | undefined>();
    const pairPriceCache = new Map<string, number>();
    const pairMtfCache = new Map<string, string | null>();
    const pairVolumeRatioCache = new Map<string, number | undefined>();

    for (const [lotId, position] of positionEntries) {
      try {
        // Skip if position was already removed (e.g. by SL/TP earlier in cycle)
        if (!this.openPositions.has(lotId)) continue;
        // Skip if position is already being closed
        if ((position as any).isClosing) continue;

        const pair = position.pair;

        // Get current price (cached per pair via MarketDataService)
        let currentPrice = pairPriceCache.get(pair);
        if (currentPrice === undefined) {
          try {
            currentPrice = await this.getCachedPrice(pair);
          } catch { currentPrice = 0; }
          pairPriceCache.set(pair, currentPrice!);
        }
        if (!currentPrice || currentPrice <= 0) continue;

        // Calculate PnL
        const pnlPct = ((currentPrice - position.entryPrice) / position.entryPrice) * 100;
        const pnlUsd = (currentPrice - position.entryPrice) * position.amount;

        // Get candles for technical analysis (cached per pair via MarketDataService)
        let candles = pairCandleCache.get(pair);
        if (candles === undefined && !pairCandleCache.has(pair)) {
          try {
            const rawCandles = await this.getCachedOHLC(pair, intervalMinutes);
            candles = rawCandles.length > 0 ? rawCandles.slice(0, -1) : undefined;
          } catch { candles = undefined; }
          pairCandleCache.set(pair, candles);
        }

        // Get MTF trend (cached per pair)
        let mtfTrend = pairMtfCache.get(pair);
        let mtfValid = true;
        if (mtfTrend === undefined && !pairMtfCache.has(pair)) {
          try {
            const mtfData = await this.mtfAnalyzer.getMultiTimeframeData(pair);
            if (mtfData) {
              const mtfAnalysis = _analyzeMultiTimeframe(mtfData);
              mtfTrend = mtfAnalysis.shortTerm;
              mtfValid = mtfData.isValid;
            } else {
              mtfTrend = null;
              mtfValid = false;
            }
          } catch { mtfTrend = null; mtfValid = false; }
          pairMtfCache.set(pair, mtfTrend!);
        }

        // Volume ratio (cached per pair)
        let volumeRatio = pairVolumeRatioCache.get(pair);
        if (volumeRatio === undefined && !pairVolumeRatioCache.has(pair)) {
          if (candles && candles.length >= 10) {
            const avgVol = candles.slice(-10).reduce((s, c) => s + c.volume, 0) / 10;
            const lastVol = candles[candles.length - 1]?.volume ?? 0;
            volumeRatio = avgVol > 0 ? lastVol / avgVol : 1;
          }
          pairVolumeRatioCache.set(pair, volumeRatio);
        }

        const marketData: SmartExitMarketData = {
          pair: position.pair,
          currentPrice,
          priceHistory: this.priceHistory.get(position.pair) || [],
          candles,
          mtfTrend,
          mtfValid,
          volumeRatio,
          orderbookBias: null,
          exchangeNetflow: null,
        };

        // Backfill entryContext for positions opened before Smart Exit Engine was deployed.
        // Uses current market data as proxy — not perfect but enables ENTRY_SIGNAL_DETERIORATION
        // to work for all existing positions from the first evaluation cycle onward.
        if (!position.entryContext && candles && candles.length >= 20) {
          try {
            const signalCountMatch = position.signalReason?.match(/Señales:\s*(\d+)/);
            const backfillSignalsCount = signalCountMatch ? parseInt(signalCountMatch[1], 10) : 3; // assume avg entry quality
            const builtCtx = smartExitEngine.buildEntryContext(
              backfillSignalsCount,
              candles,
              mtfTrend ?? undefined,
              undefined,
              volumeRatio,
            );
            position.entryContext = builtCtx;
            // Persist so this only runs once per position
            await storage.updateOpenPositionByLotId(lotId, { entryContextJson: builtCtx } as any);
            log(`[SMART_EXIT] entryContext backfilled for existing position ${pair} (${lotId})`, "trading");
          } catch { /* backfill is optional */ }
        }

        const sePosition: SmartExitPosition = {
          lotId,
          pair: position.pair,
          entryPrice: position.entryPrice,
          amount: position.amount,
          openedAt: position.openedAt,
          entryMode: position.entryMode,
          pnlPct,
          pnlUsd,
          entryContext: position.entryContext,
        };

        const decision = smartExitEngine.evaluate(sePosition, marketData, seConfig);
        this.smartExitDecisions.set(lotId, decision);

        // Fee-band suppression: position is flat, exit would cost more than gain
        if (decision.suppressedByFeeBand) {
          log(`[SMART_EXIT_FEE_BAND_SUPPRESS] ${position.pair} (${lotId}): score=${decision.score} feeBandThreshold=${decision.threshold} pnl=${pnlPct.toFixed(2)}% reasons=[${decision.reasons.join(',')}] — exit suppressed, flat position would be net loss after fees`, "trading");

          // Use state manager to determine if we should notify
          const transition = await smartExitStateManager.evaluateTransition({
            pair: position.pair,
            positionId: lotId,
            decision: {
              shouldExit: decision.shouldExit,
              suppressedByFeeBand: decision.suppressedByFeeBand,
              score: decision.score,
              threshold: decision.threshold,
              regime: decision.regime,
              confirmationProgress: decision.confirmationProgress,
              confirmationRequired: decision.confirmationRequired,
              reasons: decision.reasons,
              pnlPct: decision.pnlPct,
            },
            isPositionOpen: true,
          });

          if (transition.shouldNotify && transition.notifyMessage && this.telegramService.isInitialized()) {
            this.telegramService.sendAlertWithSubtype(transition.notifyMessage, "trades", "smart_exit_suppressed")
              .catch((e: any) => log(`[ALERT_ERR] smart_exit_suppressed: ${e?.message ?? String(e)}`, 'trading'));
            log(`[SMART_EXIT_TELEGRAM] State transition notified: ${transition.previousState} → ${transition.newState} for ${position.pair} (${lotId})`, "trading");
          } else {
            log(`[SMART_EXIT_STATE] No notification: ${transition.previousState} → ${transition.newState} for ${position.pair} (${lotId})`, "trading");
          }
        }

        // Log evaluation
        if (decision.score > 0) {
          log(`[SMART_EXIT] ${position.pair} (${lotId}) regime=${decision.regime} score=${decision.score} threshold=${decision.threshold} confirm=${decision.confirmationProgress}/${decision.confirmationRequired} pnl=${pnlPct.toFixed(2)}%`, "trading");
          if (decision.contributions.length > 0) {
            const sigDetails = decision.contributions.map(c => `${c.signal}(+${c.score})`).join(" ");
            log(`[SMART_EXIT] ${position.pair} signals: ${sigDetails}`, "trading");
          }
        }

        // Telegram: threshold hit notification
        if (smartExitEngine.shouldNotifyThresholdHit(lotId, decision, seConfig)) {
          smartExitEngine.markThresholdHitNotified(lotId);
          if (this.telegramService.isInitialized()) {
            const msg = smartExitEngine.buildTelegramSnapshot(decision, sePosition, "THRESHOLD_HIT");
            await this.telegramService.sendAlertWithSubtype(msg, "trades", "smart_exit_threshold");
            log(`[SMART_EXIT_TELEGRAM] threshold hit sent ${position.pair} lotId=${lotId}`, "trading");
          }
          await botLogger.info("SMART_EXIT_THRESHOLD_HIT", `Smart Exit threshold hit for ${position.pair}`, {
            pair: position.pair, lotId, score: decision.score, threshold: decision.threshold,
            regime: decision.regime, reasons: decision.reasons, pnlPct,
          });
        }

        // Telegram: regime change notification
        if (smartExitEngine.shouldNotifyRegimeChange(lotId, decision, seConfig)) {
          smartExitEngine.markRegimeChangeNotified(lotId);
          if (this.telegramService.isInitialized()) {
            const msg = smartExitEngine.buildTelegramSnapshot(decision, sePosition, "REGIME_CHANGE");
            await this.telegramService.sendAlertWithSubtype(msg, "trades", "smart_exit_regime");
            log(`[SMART_EXIT_TELEGRAM] regime change sent ${position.pair} lotId=${lotId}`, "trading");
          }
        }

        // Execute exit if confirmed
        if (decision.shouldExit) {
          // FASE 0 HOTFIX: Check exit lock from ExitManager before SmartExit sell
          if (this.exitManager.isExitLocked(lotId)) {
            log(`[SMART_EXIT] ${position.pair} (${lotId}) EXIT BLOCKED — position locked by another exit path`, "trading");
            continue;
          }
          if (!this.exitManager.checkCircuitBreaker(lotId)) {
            log(`[SMART_EXIT] ${position.pair} (${lotId}) EXIT BLOCKED — circuit breaker tripped`, "trading");
            continue;
          }

          log(`[SMART_EXIT] ${position.pair} (${lotId}) EXIT TRIGGERED score=${decision.score} threshold=${decision.threshold} reasons=${decision.reasons.join(",")}`, "trading");

          await botLogger.info("SMART_EXIT_EXECUTED", `Smart Exit executed for ${position.pair}`, {
            pair: position.pair, lotId, score: decision.score, threshold: decision.threshold,
            regime: decision.regime, reasons: decision.reasons, pnlPct, pnlUsd,
            confirmationCycles: decision.confirmationProgress,
          });

          // Telegram: executed exit
          if (seConfig.notifications.enabled && seConfig.notifications.notifyOnExecutedExit && this.telegramService.isInitialized()) {
            const msg = smartExitEngine.buildTelegramSnapshot(decision, sePosition, "EXECUTED");
            await this.telegramService.sendAlertWithSubtype(msg, "trades", "smart_exit_executed");
          }

          // FASE 0 HOTFIX: Use ONLY position.amount, NOT assetBalance from exchange
          const sellAmount = position.amount;
          const sellVolume = this.normalizeVolume(position.pair, sellAmount);
          const minVolume = this.getOrderMin(position.pair);

          if (sellVolume >= minVolume) {
            // Acquire exit lock
            if (!this.exitManager.acquireExitLock(lotId)) {
              log(`[SMART_EXIT] ${position.pair} (${lotId}) sell aborted — could not acquire exit lock`, "trading");
              continue;
            }
            this.exitManager.recordSellAttempt(lotId);

            try {
              const sellContext = {
                entryPrice: position.entryPrice,
                aiSampleId: position.aiSampleId,
                openedAt: position.openedAt,
                lotId,
                executionProvenance: position.executionProvenance,
              };

              const success = await this.executeTrade(
                position.pair, "sell", sellVolume.toFixed(8), currentPrice,
                `Smart Exit: score=${decision.score}/${decision.threshold} regime=${decision.regime} reasons=${decision.reasons.join(",")}`,
                undefined, undefined, undefined, sellContext
              );

              if (success) {
                this.openPositions.delete(lotId);
                await this.deletePositionFromDBByLotId(lotId);
                smartExitEngine.resetConfirmation(lotId);
                this.smartExitDecisions.delete(lotId);
                await smartExitStateManager.resetState(position.pair, lotId);
                this.lastTradeTime.set(position.pair, Date.now());
              }
            } finally {
              this.exitManager.releaseExitLock(lotId);
            }
          } else {
            log(`[SMART_EXIT] ${position.pair} (${lotId}) sell skipped: volume ${sellVolume} < min ${minVolume}`, "trading");
          }
        }
      } catch (error: any) {
        log(`[SMART_EXIT] Error evaluating ${position.pair} (${lotId}): ${error.message}`, "trading");
      }
    }
  }

  /**
   * Supervisor-only mode: manage existing legacy open positions (exits, SL, TP, trailing, SmartExit, time-stop)
   * without evaluating new entry signals. Used when SPOT canonical engine is the active runtime owner.
   */
  private async manageExistingPositionsOnly(): Promise<void> {
    try {
      if (this.openPositions.size === 0) {
        return;
      }
      console.log(`[TradingEngine] Supervisor-only: managing ${this.openPositions.size} existing legacy positions.`);

      const config = await storage.getBotConfig();
      if (!config) return;

      // Fetch balances for SL/TP checks
      let balances: any;
      try {
        balances = await this.getTradingExchange().getBalance();
      } catch {
        balances = {};
      }

      const stopLossPercent = parseFloat(config.stopLossPercent?.toString() || "5");
      const takeProfitPercent = parseFloat(config.takeProfitPercent?.toString() || "7");
      const trailingStopEnabled = config.trailingStopEnabled ?? false;
      const trailingStopPercent = parseFloat(config.trailingStopPercent?.toString() || "2");

      // R3-4: Use pairs from actual open positions, NOT config.activePairs.
      // A position must remain protected even if its pair was deactivated for new entries.
      const legacyOpenPositionPairs = new Set<string>();
      for (const pos of this.openPositions.values()) {
        if (pos.pair) legacyOpenPositionPairs.add(pos.pair);
      }

      // 1. Stop-Loss / Take-Profit / Trailing — protect all open position pairs
      for (const pair of legacyOpenPositionPairs) {
        await this.exitManager.checkStopLossTakeProfit(pair, stopLossPercent, takeProfitPercent, trailingStopEnabled, trailingStopPercent, balances);
      }

      // 2. Smart Exit Engine
      await this.evaluateOpenPositionsWithSmartExit(config, balances);

      // 3. Time-Stop
      await this.checkExpiredTimeStopPositions();
    } catch (error: any) {
      console.error("[TradingEngine] Supervisor-only error:", error.message);
    }
  }

  private async runTradingCycle() {
    try {
      const config = await storage.getBotConfig();
      if (!config?.isActive) {
        await this.stop();
        return;
      }

      // ── SPOT SINGLE OWNER GUARD ──────────────────────────────────────────
      // R8: FAIL-CLOSED — if ownership resolution fails, legacy entries stay BLOCKED.
      // Default is true (canonical owns). Import failure does NOT re-enable legacy.
      let spotOwnsRuntime = true;
      try {
        const { isSpotRuntimeOwner } = await import("./spot/spotOwnership");
        spotOwnsRuntime = isSpotRuntimeOwner();
      } catch (error: any) {
        // R8: FAIL-CLOSED — ownership check failed, assume SPOT_CANONICAL owns
        console.error("[TradingEngine] CRITICAL: SPOT_OWNERSHIP_RESOLUTION_FAILED_FAIL_CLOSED — legacy entries remain BLOCKED.", error?.message || error);
      }
      if (spotOwnsRuntime) {
        console.log("[TradingEngine] SPOT runtime owner is active (canonical ownership). Legacy new entries DISABLED. Supervisor-only mode.");
        // Still manage existing open positions (exits, SL, TP, time-stop)
        // but skip the entry-signal evaluation and order placement phase.
        // We do this by jumping to position management only.
        await this.manageExistingPositionsOnly();
        return;
      }

      // ── Canonical Smart Guard config resolution (single source of truth) ──
      this.cachedPositionMode = config.positionMode || "SINGLE";
      const sgGlobalMaxLots = config.sgMaxOpenLotsPerPair ?? 1;
      this.cachedEffectiveMaxLots = this.cachedPositionMode === "SMART_GUARD" ? sgGlobalMaxLots : 1;

      // Kill-switch: environment can disable all BUY entries (sells/SL/TP still run)
      const tradingEnabled = String(process.env.TRADING_ENABLED ?? 'true').toLowerCase() === 'true';

      // Fail-closed: inconsistency = DB has open positions that aren't loaded in memory.
      // This handles restarts/crashes where open_positions table has rows but memory map is empty.
      // Normal state (all positions legitimately closed): DB=0, memory=0 → consistent, scan runs.
      const dbOpenPositionsCount = (await storage.getOpenPositions()).length;
      const recentBotTrades = dbOpenPositionsCount; // kept for SCAN_SKIP_REASON log compat
      const positionsInconsistent = dbOpenPositionsCount > this.openPositions.size;

      // Actualizar tiempo de escaneo y limpiar resultados anteriores
      this.lastScanTime = Date.now();
      this.lastScanResults.clear();

      // FASE 2 — Cache de balance 30s: evita getBalance() cada 5s fuera de horario (reduce presión KrakenRL).
      // Siempre refetch si hay trade reciente (MIN_TRADE_INTERVAL_MS implícito por lastTradeTime).
      const nowBalCheck = Date.now();
      const balanceAge = nowBalCheck - this.lastBalanceFetchedAt;
      let balances: any;
      if (this.lastBalanceFetchedAt > 0 && balanceAge < this.BALANCE_CACHE_MS && this.cachedBalances) {
        balances = this.cachedBalances;
      } else {
        balances = await this.getTradingExchange().getBalance();
        this.currentUsdBalance = parseFloat(String(balances?.ZUSD || balances?.USD || "0"));
        this.cachedBalances = balances;
        this.lastBalanceFetchedAt = nowBalCheck;
      }
      
      // Reset diario del P&L
      const today = new Date().toISOString().split("T")[0];
      if (this.lastDayReset !== today) {
        const previousDayPnL = this.dailyPnL;
        this.dailyPnL = 0;
        this.dailyStartBalance = this.currentUsdBalance;
        this.lastDayReset = today;
        this.isDailyLimitReached = false;
        log(`Nuevo día de trading: ${today}. Balance inicial: $${this.dailyStartBalance.toFixed(2)}`, "trading");
        
        await botLogger.info("DAILY_LIMIT_RESET", `Nuevo día de trading: ${today}`, {
          date: today,
          previousDayPnL,
          startBalance: this.dailyStartBalance,
        });
      }

      // Verificar límite de pérdida diaria
      const dailyLossLimitEnabled = config.dailyLossLimitEnabled ?? true;
      const dailyLossLimitPercent = parseFloat(config.dailyLossLimitPercent?.toString() || "10");
      
      if (dailyLossLimitEnabled && this.dailyStartBalance > 0) {
        const currentLossPercent = (this.dailyPnL / this.dailyStartBalance) * 100;
        
        if (currentLossPercent <= -dailyLossLimitPercent && !this.isDailyLimitReached) {
          this.isDailyLimitReached = true;
          log(`🛑 LÍMITE DE PÉRDIDA DIARIA ALCANZADO: ${currentLossPercent.toFixed(2)}% (límite: -${dailyLossLimitPercent}%)`, "trading");
          
          await botLogger.warn("DAILY_LIMIT_HIT", "Límite de pérdida diaria alcanzado. Bot pausado para nuevas compras.", {
            dailyPnL: this.dailyPnL,
            dailyPnLPercent: currentLossPercent,
            limitPercent: dailyLossLimitPercent,
            startBalance: this.dailyStartBalance,
          });
          
          if (this.telegramService.isInitialized()) {
            await this.telegramService.sendAlertWithSubtype(`🤖 <b>KRAKEN BOT</b> 🇪🇸
━━━━━━━━━━━━━━━━━━━
🛑 <b>Límite de Pérdida Diaria Alcanzado</b>

El bot ha pausado las operaciones de COMPRA.

📊 <b>Resumen:</b>
   • P&L del día: <code>${currentLossPercent.toFixed(2)}%</code>
   • Pérdida: <code>$${Math.abs(this.dailyPnL).toFixed(2)}</code>
   • Límite configurado: <code>-${dailyLossLimitPercent}%</code>

ℹ️ Las operaciones de cierre (SL/TP) siguen activas.
⏰ El trading normal se reanudará mañana.
━━━━━━━━━━━━━━━━━━━`, "trades", "trade_daily_pnl");
          }
        }
      }
      
      const riskConfig = RISK_LEVELS[config.riskLevel] || RISK_LEVELS.medium;

      const stopLossPercent = parseFloat(config.stopLossPercent?.toString() || "5");
      const takeProfitPercent = parseFloat(config.takeProfitPercent?.toString() || "7");
      const trailingStopEnabled = config.trailingStopEnabled ?? false;
      const trailingStopPercent = parseFloat(config.trailingStopPercent?.toString() || "2");

      // Stop-Loss y Take-Profit siempre se verifican (incluso con límite alcanzado)
      for (const pair of config.activePairs) {
        await this.exitManager.checkStopLossTakeProfit(pair, stopLossPercent, takeProfitPercent, trailingStopEnabled, trailingStopPercent, balances);
      }

      // Smart Exit Engine: evaluate open positions if enabled
      await this.evaluateOpenPositionsWithSmartExit(config, balances);

      // Safety: if trading disabled, do not open new positions
      if (!tradingEnabled || positionsInconsistent) {
        const skipReason = !tradingEnabled ? "TRADING_DISABLED" : `POSITIONS_INCONSISTENT(dbPos=${dbOpenPositionsCount},memPos=${this.openPositions.size})`;
        log(`[SCAN_SKIP_REASON] reason=${skipReason}`, "trading");
        for (const pair of config.activePairs || []) {
          const expCheck = this.getAvailableExposure(pair, config, this.currentUsdBalance);
          this.initPairTrace(pair, expCheck.maxAllowed, true);
          this.updatePairTrace(pair, {
            smartGuardDecision: "BLOCK",
            blockReasonCode: !tradingEnabled ? "TRADING_DISABLED" : "POSITIONS_INCONSISTENT",
            blockDetails: !tradingEnabled
              ? { env: "TRADING_ENABLED" }
              : { recentBotTrades, openPositionsCount: this.openPositions.size },
            finalSignal: "NONE",
            finalReason: !tradingEnabled ? "TRADING_ENABLED=false" : "Positions inconsistent: openPositions=0 but recent bot BUY trades exist",
          });
        }
        return;
      }

      // No abrir nuevas posiciones si se alcanzó el límite diario
      if (this.isDailyLimitReached) {
        log(`[SCAN_SKIP_REASON] reason=DAILY_LIMIT_REACHED(pnl=${this.dailyPnL.toFixed(2)})`, "trading");
        // Emitir trace para todos los pares activos indicando DAILY_LIMIT
        const activePairsForTrace = config.activePairs || [];
        for (const pair of activePairsForTrace) {
          const expCheck = this.getAvailableExposure(pair, config, this.currentUsdBalance);
          this.initPairTrace(pair, expCheck.maxAllowed, true); // Usar cache
          this.updatePairTrace(pair, {
            smartGuardDecision: "BLOCK",
            blockReasonCode: "DAILY_LIMIT",
            blockDetails: { dailyPnL: this.dailyPnL, dailyStartBalance: this.dailyStartBalance },
            finalSignal: "NONE",
            finalReason: `Límite diario alcanzado: P&L $${this.dailyPnL.toFixed(2)}`,
          });
          this.emitPairDecisionTrace(pair);
        }
        return;
      }

      if (this.currentUsdBalance < 5) {
        log(`[SCAN_SKIP_REASON] reason=INSUFFICIENT_BALANCE(balance=${this.currentUsdBalance.toFixed(2)})`, "trading");
        return;
      }

      // MEJORA 2: Verificar horarios de trading
      const tradingHoursCheck = this.isWithinTradingHours(config);
      if (!tradingHoursCheck.withinHours) {
        log(`[SCAN_SKIP_REASON] reason=TRADING_HOURS(hourUTC=${tradingHoursCheck.hourUTC},allowed=${tradingHoursCheck.start}-${tradingHoursCheck.end})`, "trading");
        log(`Fuera de horario de trading (${tradingHoursCheck.hourUTC}h UTC). Horario: ${tradingHoursCheck.start}h-${tradingHoursCheck.end}h UTC`, "trading");
        // Emitir trace para todos los pares activos indicando TRADING_HOURS
        const activePairsForTrace = config.activePairs || [];
        for (const pair of activePairsForTrace) {
          const expCheck = this.getAvailableExposure(pair, config, this.currentUsdBalance);
          this.initPairTrace(pair, expCheck.maxAllowed, true); // Usar cache
          this.updatePairTrace(pair, {
            smartGuardDecision: "BLOCK",
            blockReasonCode: "TRADING_HOURS",
            blockDetails: { hourUTC: tradingHoursCheck.hourUTC, start: tradingHoursCheck.start, end: tradingHoursCheck.end },
            finalSignal: "NONE",
            finalReason: `Fuera de horario: ${tradingHoursCheck.hourUTC}h (${tradingHoursCheck.start}-${tradingHoursCheck.end}h)`,
            // FASE 2 — Fuera de horario no se fetches velas. lastCandleClosedAt quedaría stale del último
            // scan en horario, lo que confunde al lector. Se marca como null para reflejar que el bot no
            // está evaluando vela en este ciclo.
            lastCandleClosedAt: null,
          });
          this.emitPairDecisionTrace(pair);
        }
        return;
      }

      const signalTimeframe = config.signalTimeframe || "cycle";
      const isCandleMode = signalTimeframe !== "cycle" && config.strategy === "momentum";

      const activePairs = config.activePairs || [];
      const scannedPairs: string[] = [];
      const failedPairs: string[] = [];

      // Mark scan as in progress and clear previous results
      log(`[SCAN_DISPATCH] activePairs=[${activePairs.join(",")}] balance=$${this.currentUsdBalance.toFixed(2)} tradingEnabled=${tradingEnabled}`, "trading");
      this.scanInProgress = true;
      this.currentScanId = `scan-${Date.now()}`;
      this.lastScanStartTime = Date.now();
      this.lastExpectedPairs = [...activePairs]; // Snapshot for guard validation
      this.lastScanResults.clear(); // Clear stale results from previous scan
      this.pairDecisionTrace.clear(); // Clear decision traces for new scan
      log(`[SCAN_START] scanId=${this.currentScanId} expectedPairs=[${activePairs.join(",")}]`, "trading");

      // FASE 4 — Actualizar MARKET_DATA_DEGRADED desde estado KrakenRL (con histéresis)
      {
        const rlState = krakenRateLimiter.getState();
        if (!this.marketDataDegraded && rlState.degraded) {
          // === TRANSICIÓN: normal → degradado ===
          this.marketDataDegraded = true;
          this.marketDataDegradedGoodTicks = 0;
          this.marketDataDegradedSince = Date.now();
          log(`[MARKET_DATA_DEGRADED_ON] queue=${rlState.queueLength} waitedMs=${rlState.lastWaitedMs} consecutiveErrors=${rlState.consecutiveErrors} — entradas nuevas bloqueadas`, "trading");

          // Telegram alert: degraded ON (solo por transición, 1 vez)
          if (this.telegramService.isInitialized()) {
            const ts = new Date().toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Madrid' });
            const msg = `🤖 <b>KRAKEN BOT</b> 🇪🇸
━━━━━━━━━━━━━━━━━━━
🟠 <b>Modo degradado de datos de mercado ACTIVADO</b>

Se activó el modo degradado de datos de mercado. Las nuevas compras quedan bloqueadas hasta que el sistema recupere datos fiables.

📊 <b>Métricas:</b>
   • Cola pendiente: <code>${rlState.queueLength}</code>
   • Espera última: <code>${rlState.lastWaitedMs}ms</code>
   • Errores consecutivos: <code>${rlState.consecutiveErrors}</code>

⏰ <b>Hora:</b> ${ts} (Madrid)
💡 <i>Las posiciones abiertas siguen gestionándose (SL/TP/SmartExit activos).</i>
━━━━━━━━━━━━━━━━━━━`;
            this.telegramService.sendAlertWithSubtype(msg, "system", "system_market_data_degraded_on")
              .then(() => log(`[TELEGRAM_DEGRADED_ALERT_SENT] system_market_data_degraded_on`, "trading"))
              .catch((e: any) => log(`[ALERT_ERR] system_market_data_degraded_on: ${e?.message ?? String(e)}`, "trading"));
          }

        } else if (this.marketDataDegraded && !rlState.degraded) {
          this.marketDataDegradedGoodTicks++;
          if (this.marketDataDegradedGoodTicks >= this.MD_DEGRADED_GOOD_STREAK_TO_RECOVER) {
            // === TRANSICIÓN: degradado → normal ===
            const degradedDurationSec = this.marketDataDegradedSince
              ? Math.round((Date.now() - this.marketDataDegradedSince) / 1000) : 0;
            const degradedDurationMin = Math.round(degradedDurationSec / 60);
            this.marketDataDegraded = false;
            this.marketDataDegradedGoodTicks = 0;
            this.marketDataDegradedSince = null;
            this.entryBlockedDegradedAlertTs.clear(); // reset dedup al volver a normal
            log(`[MARKET_DATA_DEGRADED_OFF] queue=${rlState.queueLength} waitedMs=${rlState.lastWaitedMs} degradedDurationSec=${degradedDurationSec} — entradas nuevas re-habilitadas`, "trading");

            // Telegram alert: degraded OFF (solo por transición, 1 vez)
            if (this.telegramService.isInitialized()) {
              const ts = new Date().toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Madrid' });
              const msg = `🤖 <b>KRAKEN BOT</b> 🇪🇸
━━━━━━━━━━━━━━━━━━━
🟢 <b>Datos de mercado recuperados — Funcionamiento normal</b>

El sistema recuperó datos de mercado fiables y vuelve a funcionamiento normal. Las nuevas compras están habilitadas de nuevo.

📊 <b>Estado actual:</b>
   • Cola pendiente: <code>${rlState.queueLength}</code>
   • Espera última: <code>${rlState.lastWaitedMs}ms</code>
   • Tiempo degradado: <code>~${degradedDurationMin} min</code>

⏰ <b>Hora:</b> ${ts} (Madrid)
━━━━━━━━━━━━━━━━━━━`;
              this.telegramService.sendAlertWithSubtype(msg, "system", "system_market_data_degraded_off")
                .then(() => log(`[TELEGRAM_DEGRADED_ALERT_SENT] system_market_data_degraded_off`, "trading"))
                .catch((e: any) => log(`[ALERT_ERR] system_market_data_degraded_off: ${e?.message ?? String(e)}`, "trading"));
            }
          }
        } else if (!rlState.degraded) {
          this.marketDataDegradedGoodTicks = 0; // reset si ya estábamos bien
        }
      }

      try {
        for (const pair of activePairs) {
          try {
            log(`[SCAN_PAIR_START] pair=${pair}`, "trading");
            
            // Inicializar entrada por defecto para diagnóstico (se sobrescribe si hay señal)
            const expDefault = this.getAvailableExposure(pair, config, this.currentUsdBalance);
            if (!this.lastScanResults.has(pair)) {
              this.lastScanResults.set(pair, {
                signal: "NONE",
                reason: "Sin señal en este ciclo",
                exposureAvailable: expDefault.maxAllowed,
              });
            }
            
            // Determinar si es ciclo intermedio (sin vela cerrada nueva)
            let isIntermediateCycle = true;
            
            if (isCandleMode) {
              const intervalSec = this.getTimeframeIntervalMinutes(signalTimeframe) * 60;
              const candleKey = `${pair}:${signalTimeframe}`;
              const lastProcessedTs = this.lastEvaluatedCandle.get(candleKey) || 0;
              const lastProcessedCloseTime = lastProcessedTs > 0 ? lastProcessedTs + intervalSec : 0;
              const nowSec = Math.floor(Date.now() / 1000);
              const nextUnprocessedClose = lastProcessedTs > 0 ? lastProcessedTs + 2 * intervalSec : 0;

              // FASE 1 Rate-limit guard: evitar llamadas innecesarias a Kraken API
              if (!this.shouldPollForNewCandle(pair, signalTimeframe)) {
                // No es momento de consultar, ciclo intermedio sin API call
                const cached = this.lastFullAnalysisCache.get(pair);
                const candleAgeSec = lastProcessedCloseTime > 0 ? nowSec - lastProcessedCloseTime : -1;
                const expectedNextCloseIso = nextUnprocessedClose > 0 ? new Date(nextUnprocessedClose * 1000).toISOString() : 'unknown';
                const lastCloseIso = lastProcessedCloseTime > 0 ? new Date(lastProcessedCloseTime * 1000).toISOString() : 'none';

                // === FIX C: Evaluar si señal cacheada es elegible para ejecución intermedia ===
                const cachedDirection = cached?.rawSignal;
                const signalEligible = !!(cached 
                  && (cachedDirection === "BUY" || cachedDirection === "SELL")
                  && cached.signalsCount >= (cached.minSignalsRequired || 99)
                  && cached.confidence >= 0.6
                  && cached.lastCandle);
                
                // Rate-limit: no re-intentar cada 5s, mínimo INTERMEDIATE_EXEC_COOLDOWN_SEC entre intentos
                const lastAttempt = this.lastIntermediateExecAttempt.get(pair) || 0;
                const secSinceLastAttempt = (Date.now() - lastAttempt) / 1000;
                const rateLimitOk = secSinceLastAttempt >= this.INTERMEDIATE_EXEC_COOLDOWN_SEC;

                if (signalEligible && rateLimitOk && cached && cached.lastCandle) {
                  // === INTERMEDIATE PASSTHROUGH: señal válida cacheada, intentar ejecución ===
                  this.lastIntermediateExecAttempt.set(pair, Date.now());
                  isIntermediateCycle = false; // Permitir ejecución normal
                  this.initPairTrace(pair, expDefault.maxAllowed, false);
                  this.updatePairTrace(pair, {
                    timingDiag: { candleAgeSec, lastCandleCloseIso: lastCloseIso },
                  });
                  log(`[INTERMEDIATE_EXEC] ${pair}: signalEligible=true signalSource=cached cachedSignal=${cachedDirection} signals=${cached.signalsCount}/${cached.minSignalsRequired} confidence=${cached.confidence.toFixed(2)} candleAgeSec=${candleAgeSec} → executing with cached candle`, "trading");
                  
                  // Re-ejecutar análisis completo con vela cacheada (skip staleness/chase gates)
                  await this.analyzePairAndTradeWithCandles(pair, signalTimeframe, cached.lastCandle, riskConfig, balances, true);
                  
                  // Log resultado de la ejecución intermedia
                  const execTrace = this.pairDecisionTrace.get(pair);
                  const execResult = this.lastScanResults.get(pair);
                  const finalSig = execTrace?.finalSignal || execResult?.signal || "UNKNOWN";
                  const finalBlocker = execTrace?.blockReasonCode || "none";
                  const finalReason = execTrace?.finalReason || execResult?.reason || "unknown";
                  log(`[INTERMEDIATE_EXEC_RESULT] ${pair}: finalSignal=${finalSig} blockedBy=${finalBlocker} reason=${(finalReason || '').substring(0, 120)}`, "trading");
                } else {
                  // === INTERMEDIATE BLOCK: sin señal elegible o rate-limited ===
                  const blockReason = !cached ? "sin datos previos"
                    : !cachedDirection || cachedDirection === "NONE" ? "sin señal direccional"
                    : cached.signalsCount < (cached.minSignalsRequired || 99) ? `señales insuficientes (${cached.signalsCount}/${cached.minSignalsRequired})`
                    : (cached.confidence ?? 0) < 0.6 ? `confianza baja (${(cached.confidence ?? 0).toFixed(2)})`
                    : !cached.lastCandle ? "sin vela cacheada"
                    : !rateLimitOk ? `rate-limit (${Math.round(this.INTERMEDIATE_EXEC_COOLDOWN_SEC - secSinceLastAttempt)}s restantes)`
                    : "desconocido";
                  
                  // Throttle: solo logear INTERMEDIATE_DIAG cada INTERMEDIATE_DIAG_LOG_INTERVAL_SEC por par
                  const lastDiagLog = this.lastIntermediateDiagLog.get(pair) || 0;
                  const secSinceLastDiag = (Date.now() - lastDiagLog) / 1000;
                  const shouldLogDiag = secSinceLastDiag >= this.INTERMEDIATE_DIAG_LOG_INTERVAL_SEC;
                  
                  if (shouldLogDiag) {
                    this.lastIntermediateDiagLog.set(pair, Date.now());
                    if (signalEligible && !rateLimitOk) {
                      log(`[INTERMEDIATE_DIAG] ${pair}: signalEligible=true BUT rateLimited (${Math.round(secSinceLastAttempt)}s/${this.INTERMEDIATE_EXEC_COOLDOWN_SEC}s) cachedSignal=${cachedDirection} signals=${cached!.signalsCount}/${cached!.minSignalsRequired}`, "trading");
                    } else if (cached && cached.signalsCount >= (cached.minSignalsRequired || 99)) {
                      log(`[INTERMEDIATE_DIAG] ${pair}: intermediateBlockApplied=true reason=${blockReason} cachedSignal=${cachedDirection} signals=${cached.signalsCount}/${cached.minSignalsRequired}`, "trading");
                    }
                  }
                  
                  this.initPairTrace(pair, expDefault.maxAllowed, true);
                  this.updatePairTrace(pair, {
                    timingDiag: { candleAgeSec, lastCandleCloseIso: lastCloseIso },
                  });
                  this.lastScanResults.set(pair, {
                    signal: "NONE",
                    reason: `Ciclo intermedio - ${blockReason} - próxima vela cierra ${expectedNextCloseIso}`,
                    cooldownSec: this.getCooldownRemainingSec(pair),
                    exposureAvailable: expDefault.maxAllowed,
                  });
                  this.emitPairDecisionTrace(pair);
                  scannedPairs.push(pair);
                  continue;
                }
              }

              const candle = await this.getLastClosedCandle(pair, signalTimeframe);
              if (!candle) {
                // No hay vela, ciclo intermedio con datos cacheados
                this.initPairTrace(pair, expDefault.maxAllowed, true);
                log(`[SCAN_PAIR_OK] pair=${pair} result=no_candle`, "trading");
                scannedPairs.push(pair);
                continue;
              }
              
              if (this.isNewCandleClosed(pair, signalTimeframe, candle.time)) {
                // Vela nueva cerrada = análisis completo
                isIntermediateCycle = false;
                this.initPairTrace(pair, expDefault.maxAllowed, false);
                const candleCloseTime = candle.time + intervalSec;
                log(`[CANDLE_NEW] ${pair}/${signalTimeframe} openAt=${new Date(candle.time * 1000).toISOString()} closeAt=${new Date(candleCloseTime * 1000).toISOString()} prevCloseAt=${lastProcessedCloseTime > 0 ? new Date(lastProcessedCloseTime * 1000).toISOString() : 'none'}`, "trading");
                this.invalidateMtfCache(pair);
                // Reset intermediate rate-limiter y diag throttle para nueva vela
                this.lastIntermediateExecAttempt.delete(pair);
                this.lastIntermediateDiagLog.delete(pair);

                // FASE 4 — Bloquear entradas nuevas cuando market data está degradado
                if (this.marketDataDegraded) {
                  const rlDiag = krakenRateLimiter.getState();
                  log(`[ENTRY_BLOCKED_DEGRADED] ${pair}/${signalTimeframe} — market data degradado (queue=${rlDiag.queueLength} waitedMs=${rlDiag.lastWaitedMs}) — nueva entrada bloqueada, salidas activas`, "trading");

                  // Telegram: alerta de compra bloqueada con dedup por par (cooldown 10 min)
                  if (this.telegramService.isInitialized()) {
                    const lastAlert = this.entryBlockedDegradedAlertTs.get(pair) || 0;
                    const elapsed = Date.now() - lastAlert;
                    if (elapsed >= this.ENTRY_BLOCKED_DEGRADED_COOLDOWN_MS) {
                      this.entryBlockedDegradedAlertTs.set(pair, Date.now());
                      const ts = new Date().toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Madrid' });
                      const entryMsg = `🤖 <b>KRAKEN BOT</b> 🇪🇸
━━━━━━━━━━━━━━━━━━━
🚫 <b>Compra bloqueada por datos de mercado degradados</b>

Compra bloqueada en <code>${pair}</code> por datos de mercado degradados.

📊 <b>Detalles:</b>
   • Par: <code>${pair}</code>
   • Timeframe: <code>${signalTimeframe}</code>
   • Cola pendiente: <code>${rlDiag.queueLength}</code>
   • Espera última: <code>${rlDiag.lastWaitedMs}ms</code>

⏰ <b>Hora:</b> ${ts} (Madrid)
💡 <i>La compra se re-evaluará cuando el sistema vuelva a datos fiables.</i>
━━━━━━━━━━━━━━━━━━━`;
                      this.telegramService.sendAlertWithSubtype(entryMsg, "trades", "trade_entry_blocked_degraded")
                        .then(() => log(`[TELEGRAM_DEGRADED_ALERT_SENT] trade_entry_blocked_degraded ${pair}`, "trading"))
                        .catch((e: any) => log(`[ALERT_ERR] trade_entry_blocked_degraded: ${e?.message ?? String(e)}`, "trading"));
                    } else {
                      log(`[TELEGRAM_DEGRADED_ALERT_SUPPRESSED] trade_entry_blocked_degraded ${pair} — cooldown ${Math.round((this.ENTRY_BLOCKED_DEGRADED_COOLDOWN_MS - elapsed) / 1000)}s restantes`, "trading");
                    }
                  }

                  this.updatePairTrace(pair, {
                    blockReasonCode: "STALE_CANDLE_BLOCK",
                    blockDetails: { reason: "MARKET_DATA_DEGRADED", rlQueue: rlDiag.queueLength, rlWaitedMs: rlDiag.lastWaitedMs },
                    finalSignal: "NONE",
                    finalReason: "Entrada bloqueada: market data degradado (KrakenRL sobrecargado)",
                  });
                  this.lastScanResults.set(pair, {
                    signal: "NONE",
                    reason: `Market data degradado — entradas bloqueadas (queue=${rlDiag.queueLength})`,
                    cooldownSec: this.getCooldownRemainingSec(pair),
                    exposureAvailable: expDefault.maxAllowed,
                  });
                  this.emitPairDecisionTrace(pair);
                  scannedPairs.push(pair);
                  continue;
                }

                await this.analyzePairAndTradeWithCandles(pair, signalTimeframe, candle, riskConfig, balances);
              } else {
                // API devolvió la misma vela que ya procesamos
                // FASE 3 — TIMING_INVARIANT: nextUnprocessedClose nunca debe ser < candle.time
                if (nextUnprocessedClose > 0 && nextUnprocessedClose < candle.time) {
                  log(`[TIMING_INVARIANT_BROKEN] ${pair}/${signalTimeframe} nextUnprocessedClose=${new Date(nextUnprocessedClose * 1000).toISOString()} < candleTime=${new Date(candle.time * 1000).toISOString()} lastProcessedTs=${new Date(lastProcessedTs * 1000).toISOString()} intervalSec=${intervalSec} — resetting state`, "trading");
                  this.lastEvaluatedCandle.delete(candleKey);
                  this.catchUpLastFiredMs.delete(candleKey);
                  this.initPairTrace(pair, expDefault.maxAllowed, true);
                  this.lastScanResults.set(pair, { signal: "NONE", reason: "Timing invariant broken — estado reseteado", cooldownSec: this.getCooldownRemainingSec(pair), exposureAvailable: expDefault.maxAllowed });
                  this.emitPairDecisionTrace(pair);
                  scannedPairs.push(pair);
                  continue;
                }
                this.initPairTrace(pair, expDefault.maxAllowed, true);
                this.lastScanResults.set(pair, {
                  signal: "NONE",
                  reason: "Ciclo intermedio - API devolvió misma vela",
                  cooldownSec: this.getCooldownRemainingSec(pair),
                  exposureAvailable: expDefault.maxAllowed,
                });
                log(`[CANDLE_SAME] ${pair}/${signalTimeframe} candleTime=${new Date(candle.time * 1000).toISOString()} == lastProcessed, waiting for next close at ${new Date(nextUnprocessedClose * 1000).toISOString()}`, "trading");
              }
            } else {
              // Modo ciclo = siempre análisis completo
              isIntermediateCycle = false;
              this.initPairTrace(pair, expDefault.maxAllowed, false);
              await this.analyzePairAndTrade(pair, config.strategy, riskConfig, balances);
            }
            
            // Emitir decision trace para diagnóstico
            this.emitPairDecisionTrace(pair);
            
            log(`[SCAN_PAIR_OK] pair=${pair}`, "trading");
            scannedPairs.push(pair);
          } catch (pairError: any) {
            log(`[SCAN_PAIR_ERR] pair=${pair} error=${pairError.message}`, "trading");
            failedPairs.push(pair);
            continue; // Never break the loop - continue to next pair
          }
        }

        // Validate all pairs were processed
        if (scannedPairs.length + failedPairs.length !== activePairs.length) {
          log(`[SCAN_INCOMPLETE] expected=${activePairs.length} scanned=${scannedPairs.length} failed=${failedPairs.length}`, "trading");
        }
        if (failedPairs.length > 0) {
          log(`[SCAN_FAILURES] pairs=${failedPairs.join(",")}`, "trading");
        }
      } finally {
        // Always mark scan as complete and log SCAN_END
        const durationMs = Date.now() - this.lastScanStartTime;
        this.scanInProgress = false;
        
        // Si el scan fue completo (done === expected), crear snapshot para emisión
        if (scannedPairs.length === activePairs.length) {
          this.lastEmittedResults = new Map(this.lastScanResults);
          this.lastEmittedScanId = this.currentScanId;
          this.lastEmittedScanTime = this.lastScanTime;
          log(`[SCAN_SNAPSHOT] scanId=${this.currentScanId} pairs=${scannedPairs.length} snapshotted for emission`, "trading");
        }
        
        log(`[SCAN_END] scanId=${this.currentScanId} expected=${activePairs.length} done=${scannedPairs.length} failures=${failedPairs.length} durationMs=${durationMs}`, "trading");
      }
    } catch (error: any) {
      log(`[SCAN_ERROR_ROOT] Error en ciclo de trading: ${error.message} stack=${error.stack?.split('\n')[1]?.trim()}`, "trading");
    }
  }

  // checkStopLossTakeProfit + checkSinglePositionSLTP + checkSmartGuardExit → delegated to ExitManager
  // See server/services/exitManager.ts for the full implementation (~1200 lines)

  private async analyzePairAndTrade(
    pair: string,
    strategy: string,
    riskConfig: RiskConfig,
    balances: any
  ) {
    try {
      const lastTrade = this.lastTradeTime.get(pair) || 0;
      if (Date.now() - lastTrade < this.MIN_TRADE_INTERVAL_MS) {
        return;
      }

      const krakenPair = this.formatKrakenPair(pair);
      // Use MarketDataService for cached ticker with exchange fallback
      let ticker = await MarketDataService.getTicker(krakenPair);
      if (!ticker) ticker = await this.getDataExchange().getTicker(krakenPair);
      const currentPrice = Number((ticker as any)?.last ?? 0);
      const high24h = 0;
      const low24h = 0;
      const volume = Number((ticker as any)?.volume24h ?? 0);

      // SAFETY: Fail-fast if price is invalid (prevents Infinity in volume calculations)
      if (!Number.isFinite(currentPrice) || currentPrice <= 0) {
        log(`[TICKER_INVALID] ${pair}: price=${currentPrice} - aborting cycle to prevent Infinity`, "trading");
        return;
      }

      this.updatePriceHistory(pair, {
        price: currentPrice,
        timestamp: Date.now(),
        high: high24h,
        low: low24h,
        volume,
      });

      const history = this.priceHistory.get(pair) || [];
      if (history.length < 5) return;

      // Cache ATR% for ExitManager dynamic trailing (cycle mode)
      if (history.length >= 15) {
        const atrPct = _calculateATRPercent(history.slice(-15), 14);
        if (atrPct > 0) this.atrPercentCache.set(pair, atrPct);
      }

      const signal = await this.analyzeWithStrategy(strategy, pair, history, currentPrice);
      
      // Registrar resultado del escaneo
      const signalStr = signal.action === "hold" ? "NONE" : signal.action.toUpperCase();
      const botConfigForScan = await storage.getBotConfig();
      const exposure = this.getAvailableExposure(pair, botConfigForScan, this.currentUsdBalance);
      this.lastScanResults.set(pair, {
        signal: signalStr,
        reason: signal.reason || "Sin señal",
        cooldownSec: this.getCooldownRemainingSec(pair),
        exposureAvailable: exposure.maxAllowed,
      });
      
      // === EARLY REGIME DETECTION (always, for diagnostic trace) ===
      let earlyRegime: string | null = null;
      let earlyRegimeReason: string | null = null;
      const regimeEnabledEarly = botConfigForScan?.regimeDetectionEnabled ?? false;
      if (regimeEnabledEarly) {
        try {
          const regimeAnalysis = await this.getMarketRegimeWithCache(pair);
          earlyRegime = regimeAnalysis.regime;
          earlyRegimeReason = regimeAnalysis.reason;
        } catch (regimeErr: any) {
          earlyRegime = "ERROR";
          earlyRegimeReason = regimeErr.message;
        }
      } else {
        earlyRegime = "DISABLED";
        earlyRegimeReason = "Regime detection disabled in config";
      }
      
      // Ajustar minSignalsRequired según régimen (modo scans)
      const baseMinSignalsScan = signal.minSignalsRequired ?? 5;
      const adjustedMinSignalsScan = earlyRegime 
        ? this.getRegimeMinSignals(earlyRegime as MarketRegime, baseMinSignalsScan) 
        : baseMinSignalsScan;
      
      // Actualizar trace con señal raw + régime + signalsCount
      this.updatePairTrace(pair, {
        selectedStrategy: strategy,
        rawSignal: signal.action === "hold" ? "NONE" : (signal.action.toUpperCase() as "BUY" | "SELL" | "NONE"),
        rawReason: signal.reason || null,
        regime: earlyRegime,
        regimeReason: earlyRegimeReason,
        signalsCount: signal.signalsCount ?? null,
        minSignalsRequired: adjustedMinSignalsScan,
        exposureAvailableUsd: exposure.maxAllowed,
        finalSignal: signal.action === "hold" ? "NONE" : (signal.action.toUpperCase() as "BUY" | "SELL" | "NONE"),
        finalReason: signal.reason || "Sin señal",
      });
      
      if (signal.action === "hold" || signal.confidence < 0.6) {
        if (signal.confidence < 0.6 && signal.action !== "hold") {
          this.updatePairTrace(pair, {
            smartGuardDecision: "BLOCK",
            blockReasonCode: "CONFIDENCE_LOW",
            blockDetails: { confidence: signal.confidence, minRequired: 0.6 },
            finalSignal: "NONE",
            finalReason: `Confianza baja: ${(signal.confidence * 100).toFixed(0)}% < 60%`,
          });
        }
        return;
      }

      const assetBalance = this.getAssetBalance(pair, balances);
      const existingPositions = this.getPositionsByPair(pair);
      const existingPosition = existingPositions[0];

      if (signal.action === "buy") {
        log(`[ENTRY_PIPELINE] ${pair}: pipeline=cycle strategy=${strategy} regime=${earlyRegime ?? "N/A"} confidence=${(signal.confidence * 100).toFixed(0)}% signals=${signal.signalsCount ?? "?"}/${adjustedMinSignalsScan}`, "trading");
        if (this.isPairInCooldown(pair)) {
          const cooldownSec = this.getCooldownRemainingSec(pair);
          log(`[ENTRY_BLOCKED_COOLDOWN] ${pair}: pair cooldown=${cooldownSec}s`, "trading");
          await botLogger.info("TRADE_SKIPPED", `Señal BUY ignorada - par en cooldown`, {
            pair,
            signal: "BUY",
            reason: "PAIR_COOLDOWN",
            cooldownRemainingSec: cooldownSec,
            signalReason: signal.reason,
          });
          this.updatePairTrace(pair, {
            smartGuardDecision: "BLOCK",
            blockReasonCode: "COOLDOWN",
            blockDetails: { cooldownRemainingSec: cooldownSec },
            finalSignal: "NONE",
            finalReason: `Cooldown: ${cooldownSec}s restantes`,
          });
          return;
        }

        // ── UNIFIED MULTI-LOT ENTRY GATE (cycle mode, no candle dedup) ──
        const gate = await this.checkMultiLotEntryGate(pair, currentPrice);
        const { positionMode } = gate;
        const currentOpenLots = gate.currentOpenLots;
        const maxLotsForMode = gate.maxLotsForMode;
        if (!gate.allowed) {
          await botLogger.info("TRADE_SKIPPED", `Señal BUY ignorada - ${gate.reason}`, {
            pair, signal: "BUY", reason: gate.reason,
            currentOpenLots, maxLotsForMode, positionMode,
          });
          this.lastScanResults.set(pair, { signal: "BUY", reason: gate.reason, exposureAvailable: 0 });
          this.updatePairTrace(pair, {
            openLotsThisPair: currentOpenLots, maxLotsPerPair: maxLotsForMode,
            smartGuardDecision: "BLOCK", blockReasonCode: (gate.reason.split(":")[0]) as BlockReasonCode,
            blockDetails: { currentOpenLots, maxLotsForMode, reason: gate.reason },
            finalSignal: "NONE", finalReason: gate.reason,
          });
          return;
        }
        // Gate passed: update trace with canonical maxLots from DB
        this.updatePairTrace(pair, { openLotsThisPair: currentOpenLots, maxLotsPerPair: maxLotsForMode });

        // B3: SMART_GUARD requiere ≥5 señales para BUY (umbral más estricto)
        // + Market Regime: 6 señales en RANGE, pausa en TRANSITION (unless Router enabled)
        // Store current regime for sizing override and Telegram notifications
        let currentRegimeForSizing: string | null = null;
        let currentRegimeReasonForTelegram: string | null = null;
        const botConfigCheck = await storage.getBotConfig();
        const routerEnabledForSizing = (botConfigCheck as any)?.regimeRouterEnabled ?? false;
        
        if (positionMode === "SMART_GUARD") {
          const regimeEnabled = botConfigCheck?.regimeDetectionEnabled ?? false;
          let requiredSignals = 5; // Base SMART_GUARD requirement
          let regimeInfo = "";
          
          if (regimeEnabled) {
            try {
              const regimeAnalysis = await this.getMarketRegimeWithCache(pair);
              currentRegimeForSizing = regimeAnalysis.regime;
              currentRegimeReasonForTelegram = regimeAnalysis.reason;
              
              // TRANSITION: If Router enabled, allow with overrides; otherwise block
              if (this.shouldPauseEntriesDueToRegime(regimeAnalysis.regime, regimeEnabled) && !routerEnabledForSizing) {
                await botLogger.info("TRADE_SKIPPED", `SMART_GUARD BUY bloqueado - régimen TRANSITION (pausa entradas)`, {
                  pair,
                  signal: "BUY",
                  reason: "REGIME_TRANSITION_PAUSE",
                  regime: regimeAnalysis.regime,
                  adx: regimeAnalysis.adx,
                  regimeReason: regimeAnalysis.reason,
                  signalReason: signal.reason,
                });
                this.lastScanResults.set(pair, {
                  signal: "BUY",
                  reason: `REGIME_PAUSE: ${regimeAnalysis.reason}`,
                });
                this.updatePairTrace(pair, {
                  regime: regimeAnalysis.regime,
                  regimeReason: regimeAnalysis.reason,
                  smartGuardDecision: "BLOCK",
                  blockReasonCode: "REGIME_PAUSE",
                  blockDetails: { regime: regimeAnalysis.regime, adx: regimeAnalysis.adx },
                  finalSignal: "NONE",
                  finalReason: `Régimen TRANSITION: pausa entradas`,
                });
                return;
              }
              
              // Router TRANSITION: Log that we're allowing entry with overrides
              if (regimeAnalysis.regime === "TRANSITION" && routerEnabledForSizing) {
                const transitionSizeFactor = (botConfigCheck as any)?.transitionSizeFactor ?? 0.5;
                log(`[ROUTER] ${pair}: TRANSITION regime - allowing entry with sizing ${(transitionSizeFactor * 100).toFixed(0)}%`, "trading");
              }
              
              // Adjust minSignals based on regime — unified via getRegimeMinSignals (respects dynamic preset)
              requiredSignals = this.getRegimeMinSignals(regimeAnalysis.regime, 5);
              regimeInfo = ` [Régimen: ${regimeAnalysis.regime}]`;
            } catch (regimeError: any) {
              // On regime detection error, fallback to base SMART_GUARD (5 signals)
              log(`${pair}: Error en detección de régimen, usando base SMART_GUARD: ${regimeError.message}`, "trading");
              // Update scan results to reflect the error state
              this.lastScanResults.set(pair, {
                signal: "BUY",
                reason: `REGIME_ERROR: Fallback a base SMART_GUARD`,
              });
              this.updatePairTrace(pair, {
                regime: "ERROR",
                regimeReason: regimeError.message,
                blockReasonCode: "REGIME_ERROR",
                blockDetails: { error: regimeError.message },
              });
            }
          }
          
          // Regex flexible: acepta "Señales: X/Y" (Momentum) o "Señales: X" (Mean Reversion)
          const signalCountMatch = signal.reason.match(/Señales:\s*(\d+)(?:\/(\d+))?/);
          if (signalCountMatch) {
            const buySignalCount = parseInt(signalCountMatch[1], 10);
            // Extraer nombre de régimen limpio para analytics
            const regimeMatch = regimeInfo.match(/Régimen:\s*(\w+)/);
            const regimeName = regimeMatch ? regimeMatch[1] : (regimeEnabled ? "BASE" : "DISABLED");
            
            log(`[B3] ${pair}: Parsed señales=${buySignalCount}, required=${requiredSignals}, regime=${regimeName}`, "trading");
            if (buySignalCount < requiredSignals) {
              await botLogger.info("TRADE_SKIPPED", `SMART_GUARD BUY bloqueado - señales insuficientes (${buySignalCount} < ${requiredSignals})${regimeInfo}`, {
                pair,
                signal: "BUY",
                reason: "SMART_GUARD_INSUFFICIENT_SIGNALS",
                got: buySignalCount,
                required: requiredSignals,
                regime: regimeName,
                regimeEnabled,
                signalReason: signal.reason,
              });
              this.updatePairTrace(pair, {
                signalsCount: buySignalCount,
                minSignalsRequired: requiredSignals,
                smartGuardDecision: "BLOCK",
                blockReasonCode: "SIGNALS_THRESHOLD",
                blockDetails: { signalsCount: buySignalCount, minSignalsRequired: requiredSignals, regime: regimeName },
                finalSignal: "NONE",
                finalReason: `Señales insuficientes: ${buySignalCount}/${requiredSignals}`,
              });
              return;
            }
          } else {
            // B3 Fallback: regex no matcheó - fail-closed en SMART_GUARD
            await botLogger.warn("B3_REGEX_NO_MATCH", `SMART_GUARD BUY bloqueado - no se pudo parsear señales (fail-closed)`, {
              pair,
              signal: "BUY",
              reason: "B3_REGEX_NO_MATCH",
              signalReason: signal.reason,
              strategyId: "momentum",
              entryMode: "SMART_GUARD",
            });
            log(`[B3] ${pair}: BLOQUEADO - regex no matcheó reason: "${signal.reason}"`, "trading");
            return;
          }
        }

        // MEJORA 4: Verificar cooldown post stop-loss
        if (this.isPairInStopLossCooldown(pair)) {
          const cooldownSec = this.getStopLossCooldownRemainingSec(pair);
          log(`[ENTRY_BLOCKED_STOPLOSS_CD] ${pair}: post-stoploss cooldown=${cooldownSec}s`, "trading");
          await botLogger.info("TRADE_SKIPPED", `Señal BUY ignorada - cooldown post stop-loss`, {
            pair,
            signal: "BUY",
            reason: "STOPLOSS_COOLDOWN",
            cooldownRemainingSec: cooldownSec,
            signalReason: signal.reason,
          });
          this.updatePairTrace(pair, {
            smartGuardDecision: "BLOCK",
            blockReasonCode: "STOPLOSS_COOLDOWN",
            blockDetails: { cooldownRemainingSec: cooldownSec },
            finalSignal: "NONE",
            finalReason: `SL Cooldown: ${cooldownSec}s restantes`,
          });
          return;
        }

        // SPREAD FILTER v2: Single decision point (Kraken proxy + RevolutX markup)
        // Direct call justified: spread check requires real-time bid/ask, cache TTL would cause stale spread decisions
        const spreadTicker = await this.getDataExchange().getTicker(krakenPair);
        const spreadResult = await this.checkSpreadForBuy(pair, spreadTicker, earlyRegime, botConfigCheck);
        if (!spreadResult.ok) {
          const sd = spreadResult.details;
          log(`${pair}: Spread bloqueado (${sd.spreadEffectivePct.toFixed(3)}% > ${sd.thresholdPct.toFixed(2)}%) [${sd.decision}]`, "trading");
          this.updatePairTrace(pair, {
            smartGuardDecision: "BLOCK",
            blockReasonCode: "SPREAD_TOO_HIGH",
            blockDetails: {
              spreadEffectivePct: sd.spreadEffectivePct,
              thresholdPct: sd.thresholdPct,
              spreadKrakenPct: sd.spreadKrakenPct,
              revolutxMarkupPct: sd.revolutxMarkupPct,
              regime: earlyRegime,
              tradingExchange: sd.tradingExchange,
            },
            finalSignal: "NONE",
            finalReason: sd.reason,
          });
          return;
        }

        if (existingPosition && existingPosition.amount * currentPrice > riskConfig.maxTradeUSD * 2) {
          log(`[ENTRY_BLOCKED_MAX_POSITION] ${pair}: position=$${(existingPosition.amount * currentPrice).toFixed(2)} > max=$${(riskConfig.maxTradeUSD * 2).toFixed(2)}`, "trading");
          await botLogger.info("TRADE_SKIPPED", `Señal BUY ignorada - posición existente demasiado grande`, {
            pair,
            signal: "BUY",
            reason: "POSITION_TOO_LARGE",
            currentPositionUsd: existingPosition.amount * currentPrice,
            maxTradeUsd: riskConfig.maxTradeUSD * 2,
          });
          return;
        }

        const minVolume = this.getOrderMin(pair);
        const minRequiredUSD = minVolume * currentPrice;
        const freshUsdBalance = parseFloat(balances?.ZUSD || balances?.USD || "0");

        if (freshUsdBalance < minRequiredUSD) {
          log(`[ENTRY_BLOCKED_FUNDS] ${pair}: USD=$${freshUsdBalance.toFixed(2)} < required=$${minRequiredUSD.toFixed(2)}`, "trading");
          await botLogger.info("TRADE_SKIPPED", `Señal BUY ignorada - fondos insuficientes`, {
            pair,
            signal: "BUY",
            reason: "INSUFFICIENT_FUNDS",
            availableUsd: freshUsdBalance,
            minRequiredUsd: minRequiredUSD,
          });
          this.setPairCooldown(pair);
          return;
        }

        const botConfig = await storage.getBotConfig();
        const riskPerTradePct = parseFloat(botConfig?.riskPerTradePct?.toString() || "15");
        const takeProfitPct = parseFloat(botConfig?.takeProfitPercent?.toString() || "7");
        
        // === CÁLCULO DE TAMAÑO DE ORDEN (tradeAmountUSD) ===
        // SMART_GUARD v2: sgMinEntryUsd es un "objetivo preferido", no un bloqueo
        // - Si saldo >= sgMinEntryUsd → usar sgMinEntryUsd exactamente (no más)
        // - Si saldo < sgMinEntryUsd → fallback automático a saldo disponible
        // - floorUsd = max(exchangeMin, absoluteMin) → hard block si saldo < floorUsd
        let tradeAmountUSD: number;
        let wasAdjusted = false;
        let originalAmount: number;
        let sgReasonCode: SmartGuardReasonCode | undefined;
        
        // Para SMART_GUARD: calcular orderUsdProposed por lógica normal, luego validar mínimos
        const sgParams = positionMode === "SMART_GUARD" ? this.getSmartGuardParams(pair, botConfig) : null;
        const sgMinEntryUsd = sgParams?.sgMinEntryUsd || 100;
        const sgAllowUnderMin = sgParams?.sgAllowUnderMin ?? true; // DEPRECATED - se ignora
        const sgFeeCushionPct = sgParams?.sgFeeCushionPct || 0;
        const sgFeeCushionAuto = sgParams?.sgFeeCushionAuto ?? false;
        
        // Calcular fee cushion efectivo (auto = round-trip fees + slippage buffer)
        const effectiveCushionPct = sgFeeCushionAuto ? getRoundTripWithBufferPct() : sgFeeCushionPct;
        
        // usdDisponible = saldo real disponible (sin buffer en SMART_GUARD v2 para sizing exacto)
        const usdDisponible = freshUsdBalance;
        
        // === NUEVA LÓGICA SMART_GUARD v2 ===
        // floorUsd = max(minOrderExchangeUsd, MIN_ORDER_ABSOLUTE_USD) - HARD BLOCK
        const floorUsd = Math.max(SG_ABSOLUTE_MIN_USD, minRequiredUSD);
        
        // availableAfterCushion = saldo menos reserva para fees
        const cushionAmount = freshUsdBalance * (effectiveCushionPct / 100);
        const availableAfterCushion = usdDisponible - cushionAmount;
        
        if (positionMode === "SMART_GUARD") {
          // === SMART_GUARD v2 SIZING ===
          // Regla 1: sgMinEntryUsd es "objetivo preferido"
          // Regla 2: Si saldo >= sgMinEntryUsd → usar sgMinEntryUsd EXACTO
          // Regla 3: Si saldo < sgMinEntryUsd Y sgAllowUnderMin=true → fallback a saldo disponible (si >= floorUsd)
          // Regla 3b: Si saldo < sgMinEntryUsd Y sgAllowUnderMin=false → BLOQUEAR (no fallback)
          // Regla 4: Si saldo < floorUsd → BLOQUEAR
          
          originalAmount = sgMinEntryUsd; // El objetivo propuesto siempre es sgMinEntryUsd
          
          if (availableAfterCushion >= sgMinEntryUsd) {
            // Caso A: Saldo suficiente → usar sgMinEntryUsd EXACTO (no más)
            tradeAmountUSD = sgMinEntryUsd;
            sgReasonCode = "SMART_GUARD_ENTRY_USING_CONFIG_MIN";
            
          } else if (!sgAllowUnderMin && availableAfterCushion < sgMinEntryUsd) {
            // Caso B1: sgAllowUnderMin=false → NO fallback, bloquear
            tradeAmountUSD = availableAfterCushion;
            sgReasonCode = "SMART_GUARD_BLOCKED_BELOW_EXCHANGE_MIN";
            
          } else if (availableAfterCushion >= floorUsd) {
            // Caso B2: sgAllowUnderMin=true, saldo insuficiente para config, pero >= floorUsd → fallback
            tradeAmountUSD = availableAfterCushion;
            sgReasonCode = "SMART_GUARD_ENTRY_FALLBACK_TO_AVAILABLE";
            
          } else if (usdDisponible >= floorUsd && availableAfterCushion < floorUsd) {
            // Caso C: Fee cushion lo baja de floorUsd → se bloqueará en validación
            tradeAmountUSD = availableAfterCushion;
            sgReasonCode = "SMART_GUARD_BLOCKED_AFTER_FEE_CUSHION";
            
          } else {
            // Caso D: Saldo < floorUsd → se bloqueará en validación
            tradeAmountUSD = usdDisponible;
            sgReasonCode = "SMART_GUARD_BLOCKED_BELOW_EXCHANGE_MIN";
          }
          
          log(`SMART_GUARD ${pair}: Sizing v2 - order=$${tradeAmountUSD.toFixed(2)}, reason=${sgReasonCode}`, "trading");
          log(`  → availableUsd=$${usdDisponible.toFixed(2)}, sgMinEntryUsd=$${sgMinEntryUsd.toFixed(2)}, floorUsd=$${floorUsd.toFixed(2)} [exch=$${minRequiredUSD.toFixed(2)}, abs=$${SG_ABSOLUTE_MIN_USD}]`, "trading");
          log(`  → cushionPct=${effectiveCushionPct.toFixed(2)}%, cushionAmt=$${cushionAmount.toFixed(2)}, availableAfterCushion=$${availableAfterCushion.toFixed(2)}`, "trading");
          log(`  → sgAllowUnderMin=${sgAllowUnderMin}`, "trading");
          
          // Fix coherencia: allowSmallerEntries depende de sgAllowUnderMin
          this.updatePairTrace(pair, {
            allowSmallerEntries: sgAllowUnderMin,
            computedOrderUsd: tradeAmountUSD,
            minOrderUsd: floorUsd,
          });
          
          // === ROUTER: Apply TRANSITION sizing factor (50% by default) ===
          if (currentRegimeForSizing === "TRANSITION" && routerEnabledForSizing) {
            const transitionSizeFactor = (botConfigCheck as any)?.transitionSizeFactor ?? 0.5;
            const originalBeforeTransition = tradeAmountUSD;
            tradeAmountUSD = tradeAmountUSD * transitionSizeFactor;
            log(`[ROUTER] ${pair}: TRANSITION sizing override: $${originalBeforeTransition.toFixed(2)} → $${tradeAmountUSD.toFixed(2)} (${(transitionSizeFactor * 100).toFixed(0)}%)`, "trading");
          }
          
          // La validación final de mínimos se hace DESPUÉS con validateMinimumsOrSkip()
        } else {
          // Modos SINGLE/DCA: lógica original con exposure limits
          
          // Verificar que el take-profit sea rentable después de comisiones
          const profitCheck = this.isProfitableAfterFees(takeProfitPct);
          if (!profitCheck.isProfitable) {
            log(`${pair}: Trade rechazado - Take-Profit (${takeProfitPct}%) < mínimo rentable (${profitCheck.minProfitRequired.toFixed(2)}%). Fees round-trip: ${profitCheck.roundTripFees.toFixed(2)}%`, "trading");
            
            await botLogger.info("TRADE_SKIPPED", `Señal BUY ignorada - take-profit menor que fees`, {
              pair,
              signal: "BUY",
              reason: "LOW_PROFITABILITY",
              takeProfitPct,
              roundTripFees: profitCheck.roundTripFees,
              minProfitRequired: profitCheck.minProfitRequired,
              netExpectedProfit: profitCheck.netExpectedProfit,
            });
            
            return;
          }
          
          tradeAmountUSD = freshUsdBalance * (riskPerTradePct / 100);
          tradeAmountUSD = Math.min(tradeAmountUSD, riskConfig.maxTradeUSD);

          // MEJORA 3: Position sizing dinámico basado en confianza
          const confidenceFactor = this.getConfidenceSizingFactor(signal.confidence);
          const originalBeforeConfidence = tradeAmountUSD;
          tradeAmountUSD = tradeAmountUSD * confidenceFactor;
          
          if (confidenceFactor < 1.0) {
            const confPct = toConfidencePct(signal.confidence, 0);
            const factorPct = Math.round(confidenceFactor * 100);
            log(`${pair}: Sizing ajustado por confianza (${confPct.toFixed(0)}%): $${originalBeforeConfidence.toFixed(2)} -> $${tradeAmountUSD.toFixed(2)} (${factorPct}%)`, "trading");
          }

          if (tradeAmountUSD < minRequiredUSD && freshUsdBalance >= minRequiredUSD) {
            const smallAccountAmount = freshUsdBalance * SMALL_ACCOUNT_FACTOR;
            tradeAmountUSD = Math.min(smallAccountAmount, riskConfig.maxTradeUSD);
          }
          
          originalAmount = tradeAmountUSD;
        }

        const exposure = this.getAvailableExposure(pair, botConfig, freshUsdBalance);
        const maxByBalance = Math.max(0, freshUsdBalance * 0.95);
        // POLÍTICA UNIFICADA: SMART_GUARD SÍ respeta maxTotalExposurePct para evitar sobreapalancamiento
        // Pero NO aplica maxPairExposurePct (permite concentración en un par si hay señal fuerte)
        const effectiveMaxAllowed = positionMode === "SMART_GUARD" 
          ? Math.min(exposure.maxTotalAvailable, maxByBalance)  // Solo limita por exposición TOTAL
          : Math.min(exposure.maxAllowed, maxByBalance);  // SINGLE/DCA limita por par Y total
        
        if (effectiveMaxAllowed < minRequiredUSD) {
          log(`${pair}: Sin exposición disponible. Disponible: $${effectiveMaxAllowed.toFixed(2)}, Mínimo: $${minRequiredUSD.toFixed(2)}`, "trading");
          await botLogger.info("TRADE_SKIPPED", `Señal BUY ignorada - sin exposición disponible`, {
            pair,
            signal: "BUY",
            reason: "EXPOSURE_ZERO",
            exposureAvailable: effectiveMaxAllowed,
            minRequiredUsd: minRequiredUSD,
          });
          this.updatePairTrace(pair, {
            smartGuardDecision: "BLOCK",
            blockReasonCode: "EXPOSURE_LIMIT",
            blockDetails: { exposureAvailable: effectiveMaxAllowed, minRequiredUsd: minRequiredUSD },
            finalSignal: "NONE",
            finalReason: `Exposición insuficiente: $${effectiveMaxAllowed.toFixed(2)} < $${minRequiredUSD.toFixed(2)}`,
          });
          this.setPairCooldown(pair);
          
          if (this.shouldSendExposureAlert(pair)) {
            await botLogger.info("PAIR_COOLDOWN", `${pair} en cooldown - sin exposición disponible`, {
              pair,
              maxAllowed: effectiveMaxAllowed,
              minRequired: minRequiredUSD,
              cooldownMinutes: this.COOLDOWN_DURATION_MS / 60000,
            });

            if (this.telegramService.isInitialized()) {
              await this.telegramService.sendAlertWithSubtype(`🤖 <b>KRAKEN BOT</b> 🇪🇸
━━━━━━━━━━━━━━━━━━━
⏸️ <b>Par en Espera</b>

📦 <b>Detalles:</b>
   • Par: <code>${pair}</code>
   • Disponible: <code>$${exposure.maxAllowed.toFixed(2)}</code>
   • Mínimo requerido: <code>$${minRequiredUSD.toFixed(2)}</code>

ℹ️ Cooldown: ${this.COOLDOWN_DURATION_MS / 60000} min
━━━━━━━━━━━━━━━━━━━`, "system", "system_bot_paused");
            }
          }
          return;
        }

        // Ajustar por límite de exposición (solo para SINGLE/DCA, SMART_GUARD ya validó arriba)
        if (positionMode !== "SMART_GUARD" && tradeAmountUSD > effectiveMaxAllowed) {
          originalAmount = tradeAmountUSD;
          tradeAmountUSD = effectiveMaxAllowed;
          wasAdjusted = true;
          
          log(`${pair}: Trade ajustado de $${originalAmount.toFixed(2)} a $${tradeAmountUSD.toFixed(2)} (límite exposición)`, "trading");
          
          await botLogger.info("TRADE_ADJUSTED", `Trade ajustado por límite de exposición`, {
            pair,
            originalAmountUsd: originalAmount,
            adjustedAmountUsd: tradeAmountUSD,
            maxPairAvailable: exposure.maxPairAvailable,
            maxTotalAvailable: exposure.maxTotalAvailable,
            riskPerTradePct,
          });
        }

        const tradeVolume = tradeAmountUSD / currentPrice;

        // SAFETY: Validate volume is finite before proceeding (prevents Infinity/NaN in placeOrder)
        if (!Number.isFinite(tradeVolume) || tradeVolume <= 0) {
          log(`[ORDER_SKIPPED_INVALID_NUMBER] ${pair}: tradeVolume=${tradeVolume}, orderUsd=${tradeAmountUSD}, price=${currentPrice}`, "trading");
          await botLogger.warn("ORDER_SKIPPED_INVALID_NUMBER", `Volume invalido - posible division por cero`, {
            pair,
            tradeVolume,
            tradeAmountUSD,
            currentPrice,
          });
          return;
        }

        if (tradeVolume < minVolume) {
          log(`[ENTRY_BLOCKED_VOLUME] ${pair}: vol=${tradeVolume.toFixed(8)} < min=${minVolume}`, "trading");
          await botLogger.info("TRADE_SKIPPED", `Señal BUY ignorada - volumen < mínimo`, {
            pair,
            signal: "BUY",
            reason: "VOLUME_BELOW_MINIMUM",
            calculatedVolume: tradeVolume,
            minVolume,
          });
          this.setPairCooldown(pair);
          return;
        }

        // === VALIDACIÓN FINAL ÚNICA Y CENTRALIZADA (fuente de verdad) ===
        // Se ejecuta ANTES de executeTrade() para REAL y DRY_RUN
        const orderUsdFinal = tradeAmountUSD;
        const envPrefix = environment.envTag;
        const currentOpenLotsForLog = this.countLotsForPair(pair);
        const sgMaxLotsPerPairConfig = botConfig?.sgMaxOpenLotsPerPair ?? 1;
        const maxLotsForModeConfig = positionMode === "SMART_GUARD" ? sgMaxLotsPerPairConfig : 1;
        
        const validationResult = validateMinimumsOrSkip({
          positionMode,
          orderUsdFinal,
          orderUsdProposed: originalAmount || tradeAmountUSD,
          usdDisponible: freshUsdBalance,
          exposureAvailable: effectiveMaxAllowed,
          pair,
          sgMinEntryUsd,
          sgAllowUnderMin, // DEPRECATED - se ignora en validación
          dryRun: this.dryRunMode,
          env: envPrefix,
          floorUsd: positionMode === "SMART_GUARD" ? floorUsd : undefined,
          availableAfterCushion: positionMode === "SMART_GUARD" ? availableAfterCushion : undefined,
        });
        
        if (!validationResult.valid) {
          // === [BUY_EVAL] LOGS v2: Valores detallados para auditoría ===
          log(`[BUY_EVAL] ${pair}: mode=${positionMode}, sgReasonCode=${sgReasonCode}`, "trading");
          log(`[BUY_EVAL] ${pair}: availableUsd=$${usdDisponible.toFixed(2)}, sgMinEntryUsd=$${sgMinEntryUsd.toFixed(2)}, floorUsd=$${floorUsd.toFixed(2)}`, "trading");
          log(`[BUY_EVAL] ${pair}: orderUsd=$${orderUsdFinal.toFixed(2)}, availableAfterCushion=$${availableAfterCushion.toFixed(2)}`, "trading");
          log(`[BUY_EVAL] ${pair}: currentOpenLots=${currentOpenLotsForLog}/${maxLotsForModeConfig}`, "trading");
          log(`[BUY_EVAL] ${pair}: DECISION skipReason=${validationResult.skipReason} msg=${validationResult.message}`, "trading");
          log(`[FINAL CHECK] ${pair}: SKIP - ${validationResult.message}`, "trading");
          
          this.lastScanResults.set(pair, {
            signal: "BUY",
            reason: validationResult.skipReason!,
            exposureAvailable: orderUsdFinal,
          });
          
          // Determinar blockReasonCode basado en skipReason
          const traceBlockReason: BlockReasonCode = 
            validationResult.skipReason === "MIN_ORDER_ABSOLUTE" ? "MIN_ORDER_ABSOLUTE" :
            validationResult.skipReason === "MIN_ORDER_USD" ? "MIN_ORDER_USD" :
            validationResult.skipReason?.includes("BLOCKED") ? "MIN_ORDER_USD" : "MIN_ORDER_USD";
          
          this.updatePairTrace(pair, {
            computedOrderUsd: orderUsdFinal,
            minOrderUsd: sgMinEntryUsd,
            smartGuardDecision: "BLOCK",
            blockReasonCode: traceBlockReason,
            blockDetails: { 
              computedOrderUsd: orderUsdFinal, 
              minOrderUsd: sgMinEntryUsd,
              skipReason: validationResult.skipReason,
              ...validationResult.meta,
            },
            finalSignal: "NONE",
            finalReason: `Blocked: ${validationResult.message}`,
          });
          
          await botLogger.info("TRADE_SKIPPED", `Señal BUY bloqueada - ${validationResult.skipReason}`, {
            pair,
            signal: "BUY",
            reason: validationResult.skipReason,
            sgReasonCode,
            ...validationResult.meta,
          });
          
          this.setPairCooldown(pair);
          return;
        }
        
        // === CAPITAL EFFICIENCY GATE (live mode) ===
        if (positionMode === "SMART_GUARD") {
          const liveGateResult = checkCapitalEfficiencyGate({
            pair,
            computedOrderUsd: orderUsdFinal,
            currentPrice,
            minEntryUsd: sgMinEntryUsd,
            allowUnderMin: sgAllowUnderMin,
            absoluteDustUsd: parseFloat(botConfig?.sgAbsoluteDustUsd?.toString() || "20"),
            minExpectedProfitUsd: parseFloat(botConfig?.sgMinExpectedProfitUsd?.toString() || "1"),
            slotEfficiencyEnabled: botConfig?.sgSlotEfficiencyEnabled ?? true,
            maxLotsPerPair: sgMaxLotsPerPairConfig,
            openLotsThisPair: currentOpenLotsForLog,
            exposureAvailableUsd: effectiveMaxAllowed,
            dryRun: this.dryRunMode,
          });

          if (!liveGateResult.allowed) {
            log(`[CAPITAL_EFFICIENCY_GATE] ${pair}: ${liveGateResult.message}`, "trading");
            await botLogger.info("TRADE_SKIPPED", `Señal BUY bloqueada - ${liveGateResult.reason}`, {
              pair, signal: "BUY", reason: liveGateResult.reason, ...liveGateResult.meta,
            });
            this.updatePairTrace(pair, {
              computedOrderUsd: orderUsdFinal,
              minOrderUsd: sgMinEntryUsd,
              smartGuardDecision: "BLOCK",
              blockReasonCode: "MIN_ORDER_USD",
              blockDetails: { ...liveGateResult.meta },
              finalSignal: "NONE",
              finalReason: `Blocked: ${liveGateResult.message}`,
            });
            this.emitPairDecisionTrace(pair);
            this.setPairCooldown(pair);
            return;
          }
        }

        // Log de decisión final antes de ejecutar (con nuevo reason code)
        if (positionMode === "SMART_GUARD" && sgReasonCode) {
          log(`[FINAL CHECK] ${pair}: ALLOWED - ${sgReasonCode} orderUsd=$${orderUsdFinal.toFixed(2)}`, "trading");
        }

        if (wasAdjusted) {
          log(`${pair}: Ejecutando compra AJUSTADA $${tradeAmountUSD.toFixed(2)} (original: $${originalAmount.toFixed(2)})`, "trading");
        } else {
          log(`${pair}: Ejecutando compra $${tradeAmountUSD.toFixed(2)} (${riskPerTradePct}% de $${freshUsdBalance.toFixed(2)})`, "trading");
        }

        const adjustmentInfo = wasAdjusted ? {
          wasAdjusted: true,
          originalAmountUsd: originalAmount,
          adjustedAmountUsd: tradeAmountUSD
        } : undefined;

        const hgCfg = this.getHybridGuardConfig();
        const hgInfo = (signal as any)?.hybridGuard as { watchId: number; reason: "ANTI_CRESTA" | "MTF_STRICT" } | undefined;
        
        // Meta completa para trazabilidad v2
        const executionMeta = {
          mode: positionMode,
          usdDisponible: freshUsdBalance,
          orderUsdProposed: originalAmount || tradeAmountUSD,
          orderUsdFinal,
          sgMinEntryUsd,
          floorUsd,
          availableAfterCushion,
          sgReasonCode,
          sgAllowUnderMin_DEPRECATED: sgAllowUnderMin,
          dryRun: this.dryRunMode,
          env: envPrefix,
          hybridGuard: hgInfo ? { watchId: hgInfo.watchId, reason: hgInfo.reason } : undefined,
        };

        // Build strategyMeta with regime info for Telegram notifications
        const strategyMetaForTrade = currentRegimeForSizing ? {
          strategyId: "momentum_cycle",
          timeframe: "cycle",
          confidence: signal.confidence,
          regime: currentRegimeForSizing,
          regimeReason: currentRegimeReasonForTelegram || undefined,
          routerStrategy: routerEnabledForSizing ? "momentum_cycle" : undefined,
        } : {
          strategyId: "momentum_cycle",
          timeframe: "cycle",
          confidence: signal.confidence,
        };

        if (hgCfg?.enabled && hgInfo && this.telegramService.isInitialized()) {
          const alerts = hgCfg?.alerts;
          if (alerts?.enabled !== false && alerts?.reentrySignal !== false) {
            this.telegramService.sendHybridGuardReentrySignal({
              pair,
              exchange: (this.getTradingExchangeType() ?? "none"),
              reason: hgInfo.reason,
              watchId: hgInfo.watchId,
              currentPrice,
            }).catch((e: any) => log(`[ALERT_ERR] sendHybridGuardReentrySignal: ${e?.message ?? String(e)}`, 'trading'));
          }
        }

        // === OBSERVABILITY: Entry quality trace for cycle mode BUY ===
        const sdForTrace = spreadResult.details;
        const markupDiagCycle = markupTracker.getDynamicMarkupPct(pair, parseFloat((botConfigCheck as any)?.spreadRevolutxMarkupPct?.toString() || "0.80"));
        log(`[ENTRY_QUALITY] ${pair}: ALLOWED (cycle) | regime=${earlyRegime} | spreadKraken=${sdForTrace.spreadKrakenPct.toFixed(3)}% | markupUsed=${sdForTrace.revolutxMarkupPct.toFixed(3)}% (${sdForTrace.markupSource}, ${sdForTrace.markupSamples} samples) | spreadEff=${sdForTrace.spreadEffectivePct.toFixed(3)}% | threshold=${sdForTrace.thresholdPct.toFixed(2)}% | signals=${signal.signalsCount}/${adjustedMinSignalsScan}`, "trading");

        // === MARKET METRICS GATE (punto único de integración) ===
        const mmGateCycle = await this.applyMarketMetricsGate({
          pair,
          side: "buy",
          tradeVolume,
          tradeAmountUSD,
          strategyId: "momentum_cycle",
          regime: earlyRegime,
          signalsCount: signal.signalsCount,
        });
        if (mmGateCycle.blocked) { log(`[ENTRY_BLOCKED_MM_GATE] ${pair}: pipeline=cycle blocked by market metrics gate`, "trading"); return; }
        const finalVolumeCycle = mmGateCycle.adjustedVolume;

        // === UNIFIED ENTRY GATE — mandatory for all BUY pipelines ===
        const cycleGate = runUnifiedEntryGate({
          pair,
          pipeline: 'cycle',
          strategy: 'momentum_cycle',
          regime: currentRegimeForSizing,
          signalConfidence: signal.confidence,
          signalReason: signal.reason,
          exchange: (this.getTradingExchangeType() ?? "none"),
        });
        if (cycleGate.blocked) {
          log(`[ENTRY_HARD_GUARD_BLOCK] ${pair}: pipeline=cycle decisionId=${cycleGate.decisionId} blockers=[${cycleGate.blockers.join(' | ')}]`, "trading");
          this.updatePairTrace(pair, {
            smartGuardDecision: "BLOCK",
            blockReasonCode: "HARD_GUARD",
            blockDetails: { pipeline: 'cycle', blockers: cycleGate.blockers },
            finalSignal: "NONE",
            finalReason: `Hard Guard (cycle): ${cycleGate.blockers[0]}`,
          });
          if (this.telegramService.isInitialized()) {
            this.telegramService.sendSignalRejectionAlert(
              pair,
              `Hard Guard (cycle): ${cycleGate.blockers[0]}`,
              "HARD_GUARD",
              {
                regime: currentRegimeForSizing ?? undefined,
                signalsCount: signal.signalsCount,
                minSignalsRequired: adjustedMinSignalsScan,
                selectedStrategy: 'momentum_cycle',
                rawSignal: "BUY",
                currentPrice,
              }
            ).catch((e: any) => log(`[ALERT_ERR] cycle HARD_GUARD sendSignalRejectionAlert: ${e?.message ?? String(e)}`, "trading"));
          }
          return;
        }
        if (cycleGate.warnings.length > 0) {
          log(`[ENTRY_HARD_GUARD_WARN] ${pair}: pipeline=cycle warnings=[${cycleGate.warnings.join(' | ')}]`, "trading");
        }
        log(`[ENTRY_APPROVED] ${pair}: pipeline=cycle regime=${currentRegimeForSizing ?? earlyRegime ?? "N/A"} conf=${(signal.confidence * 100).toFixed(0)}% decisionId=${cycleGate.decisionId}`, "trading");
        log(`[ENTRY_ORDER_SUBMIT] ${pair}: pipeline=cycle volume=${finalVolumeCycle.toFixed(8)} usd=$${(finalVolumeCycle * currentPrice).toFixed(2)} price=${currentPrice.toFixed(2)}`, "trading");

        const success = await this.executeTrade(pair, "buy", finalVolumeCycle.toFixed(8), currentPrice, signal.reason, adjustmentInfo, strategyMetaForTrade, executionMeta);
        if (success && !this.dryRunMode && hgCfg?.enabled && hgInfo) {
          try {
            await storage.markHybridReentryWatchTriggered({
              id: hgInfo.watchId,
              metaPatch: {
                triggerPrice: currentPrice,
                triggerVolume: tradeVolume.toFixed(8),
                triggeredAt: new Date().toISOString(),
                triggeredReason: hgInfo.reason,
              },
            });
          } catch (e: any) {
            log(`[HYBRID_GUARD] markTriggered error: ${e?.message ?? String(e)}`, 'trading');
          }

          if (this.telegramService.isInitialized()) {
            const alerts = hgCfg?.alerts;
            if (alerts?.enabled !== false && alerts?.orderExecuted !== false) {
              this.telegramService.sendHybridGuardOrderExecuted({
                pair,
                exchange: (this.getTradingExchangeType() ?? "none"),
                reason: hgInfo.reason,
                watchId: hgInfo.watchId,
                price: currentPrice,
                volume: tradeVolume.toFixed(8),
              }).catch((e: any) => log(`[ALERT_ERR] sendHybridGuardOrderExecuted: ${e?.message ?? String(e)}`, 'trading'));
            }
          }
        }
        if (success) {
          this.lastTradeTime.set(pair, Date.now());
          this.updatePairTrace(pair, {
            smartGuardDecision: "ALLOW",
            blockReasonCode: "ALLOWED",
            finalSignal: "BUY",
            finalReason: `Trade ejecutado: ${tradeVolume.toFixed(8)} @ $${currentPrice.toFixed(2)}`,
            feeCushionEffectivePct: effectiveCushionPct,
          });

          // BUY snapshot Telegram alert (Part D) — cycle mode
          if (this.telegramService.isInitialized()) {
            const expSnapCycle = (signal as any)?.momentumExpansion ?? null;
            const antiCrestaStatusCycle: 'passed' | 'watch_released' | 'not_triggered' =
              hgInfo?.reason === 'ANTI_CRESTA' ? 'watch_released' : 'not_triggered';
            this.telegramService.sendBuyExecutedSnapshot({
              pair,
              exchange: (this.getTradingExchangeType() ?? "none"),
              price: currentPrice,
              volume: finalVolumeCycle.toFixed(8),
              totalUsd: tradeAmountUSD,
              strategy: 'momentum_cycle',
              regime: earlyRegime ?? undefined,
              confidence: signal.confidence,
              signalsCount: signal.signalsCount,
              signalReason: signal.reason,
              macdHistSlope: expSnapCycle?.metrics?.macdHistSlope,
              volumeRatio: expSnapCycle?.metrics?.volumeRatio,
              priceVsEma20Pct: expSnapCycle?.metrics?.priceVsEma20Pct,
              expansion: expSnapCycle ? {
                score: expSnapCycle.score,
                isExpansion: expSnapCycle.isExpansion,
                confidence: expSnapCycle.confidence,
                reasons: expSnapCycle.reasons,
              } : null,
              antiCrestaStatus: antiCrestaStatusCycle,
              watchId: hgInfo?.watchId,
            }).catch((e: any) => log(`[ALERT_ERR] sendBuyExecutedSnapshot: ${e?.message ?? String(e)}`, 'trading'));
          }
        }

      } else if (signal.action === "sell") {
        // PRIMERO: Verificar si hay posición para vender (antes de cualquier lógica SMART_GUARD)
        if (assetBalance <= 0 && (!existingPosition || existingPosition.amount <= 0)) {
          await botLogger.info("TRADE_SKIPPED", `Señal SELL ignorada - sin posición para vender`, {
            pair,
            signal: "SELL",
            reason: "NO_POSITION",
            assetBalance,
            signalReason: signal.reason,
          });
          this.updatePairTrace(pair, {
            smartGuardDecision: "SKIP",
            blockReasonCode: "NO_POSITION",
            blockDetails: { assetBalance },
            finalSignal: "NONE",
            finalReason: "Sin posición para vender",
          });
          this.emitPairDecisionTrace(pair);
          return;
        }
        
        // A1: SMART_GUARD bloquea SELL por señal - solo risk exits permiten vender
        // EXCEPCIÓN: Permitir liquidación de huérfanos (balance > 0 sin posición trackeada)
        const botConfigSell = await storage.getBotConfig();
        const positionModeSell = botConfigSell?.positionMode || "SINGLE";
        const isOrphanCleanup = assetBalance > 0 && (!existingPosition || existingPosition.amount <= 0);
        
        if (positionModeSell === "SMART_GUARD" && !isOrphanCleanup) {
          await botLogger.info("TRADE_SKIPPED", `Señal SELL bloqueada en SMART_GUARD - solo risk exits permiten vender`, {
            pair,
            signal: "SELL",
            reason: "SMART_GUARD_SIGNAL_SELL_BLOCKED",
            signalReason: signal.reason,
          });
          this.updatePairTrace(pair, {
            smartGuardDecision: "BLOCK",
            blockReasonCode: "SELL_BLOCKED",
            blockDetails: { reason: "SMART_GUARD solo permite risk exits" },
            finalSignal: "NONE",
            finalReason: "SELL bloqueado: Solo SL/TP/Trailing permiten vender",
          });
          this.emitPairDecisionTrace(pair);
          
          // FASE 6: Notificar a Telegram con throttle (15 min por par) para evitar spam por tick
          if (this.telegramService.isInitialized()) {
            const sbKey = `sell_blocked:${pair}`;
            const lastSbAlert = this.sellBlockedTelegramThrottle.get(sbKey) || 0;
            if (Date.now() - lastSbAlert >= this.SELL_BLOCKED_TELEGRAM_COOLDOWN_MS) {
              this.sellBlockedTelegramThrottle.set(sbKey, Date.now());
              await this.telegramService.sendAlertWithSubtype(`🤖 <b>KRAKEN BOT</b> 🇪🇸
━━━━━━━━━━━━━━━━━━━
🛡️ <b>Señal SELL Bloqueada</b>

📦 <b>Detalles:</b>
   • Par: <code>${pair}</code>
   • Modo: <code>SMART_GUARD</code>

⚠️ Solo risk exits (SL/TP/Trailing) permiten vender.

ℹ️ <i>${signal.reason}</i>
━━━━━━━━━━━━━━━━━━━`, "system", "system_bot_paused");
            } else {
              log(`[TELEGRAM_DEDUP_SUPPRESSED] SELL_BLOCKED pair=${pair} subtype=sell_blocked (cooldown activo)`, "trading");
            }
          }
          
          return;
        }

        // === FIX: Vender lote completo, no 50% ===
        // Usar min(lot.amount, realAssetBalance) para evitar insufficient funds
        // Si no hay lot trackeado, usar balance real del wallet
        let lotAmount = existingPosition?.amount ?? assetBalance;
        
        // Reconciliación hacia ARRIBA (SINGLE/DCA): si hay posición trackeada pero el wallet tiene más,
        // ajustamos el amount del lote para evitar restos sin posición.
        let realAssetBalance = assetBalance;
        if (existingPosition?.lotId) {
          try {
            const freshBalances = await this.getTradingExchange().getBalance();
            realAssetBalance = this.getAssetBalance(pair, freshBalances);
          } catch (balErr: any) {
            log(`${pair}: Error obteniendo balance fresco para reconciliación SELL: ${balErr.message}`, "trading");
          }
          if (realAssetBalance > lotAmount * 1.005) {
            const extraAmount = realAssetBalance - lotAmount;
            const extraValueUsd = extraAmount * currentPrice;
            if (extraValueUsd <= DUST_THRESHOLD_USD) {
              log(`🔄 Reconciliación (UP) pre-SELL señal en ${pair} (${existingPosition.lotId}): lot=${lotAmount} real=${realAssetBalance}`, "trading");
              existingPosition.amount = realAssetBalance;
              this.openPositions.set(existingPosition.lotId, existingPosition);
              await this.savePositionToDB(pair, existingPosition);
              await botLogger.info("POSITION_RECONCILED", `Posición reconciliada (UP) antes de SELL por señal en ${pair}`, {
                pair,
                lotId: existingPosition.lotId,
                direction: "UP",
                registeredAmount: lotAmount,
                realBalance: realAssetBalance,
                extraValueUsd,
                trigger: "SIGNAL_SELL",
              });
              lotAmount = existingPosition.amount;
            } else {
              log(`⚠️ Balance real mayor al lote en ${pair} (${existingPosition.lotId}) pero parece HOLD externo (extra $${extraValueUsd.toFixed(2)}). Ignorando reconciliación UP.`, "trading");
            }
          }
        }

        const rawSellVolume = Math.min(lotAmount, realAssetBalance);
        
        // Normalizar al stepSize de Kraken para evitar errores de precisión
        const sellVolume = this.normalizeVolume(pair, rawSellVolume);
        
        const minVolumeSell = this.getOrderMin(pair);
        const sellValueUsd = sellVolume * currentPrice;

        // === DUST DETECTION: No intentar vender si es dust ===
        if (sellVolume < minVolumeSell) {
          await botLogger.info("TRADE_SKIPPED", `SELL skipped - dust position (volumen < mínimo)`, {
            pair,
            signal: "SELL",
            reason: "DUST_POSITION",
            lotAmount,
            realAssetBalance,
            sellVolume,
            minVolume: minVolumeSell,
            sellValueUsd,
            signalReason: signal.reason,
          });
          return;
        }
        
        if (sellValueUsd < DUST_THRESHOLD_USD) {
          await botLogger.info("TRADE_SKIPPED", `SELL skipped - dust position (valor < $${DUST_THRESHOLD_USD})`, {
            pair,
            signal: "SELL",
            reason: "DUST_POSITION",
            lotAmount,
            realAssetBalance,
            sellVolume,
            sellValueUsd,
            dustThresholdUsd: DUST_THRESHOLD_USD,
            signalReason: signal.reason,
          });
          return;
        }

        log(`${pair}: SELL signal - vendiendo ${sellVolume.toFixed(8)} (lot: ${lotAmount.toFixed(8)}, balance: ${realAssetBalance.toFixed(8)}, value: $${sellValueUsd.toFixed(2)})`, "trading");

        // OBJ-C: Guard upstream — sin posición rastreada, bloquear limpiamente antes de intentar ejecutar orden
        if (!existingPosition) {
          log(`[WARN] ${pair}: SELL señal con balance real pero sin posición rastreada — abortando sin ejecutar orden`, "trading");
          await botLogger.warn("SELL_BLOCKED_NO_CONTEXT", `SELL bloqueado (upstream guard) — sin posición rastreada para trazabilidad`, {
            pair, type: "sell", assetBalance, reason: signal.reason,
          });
          this.updatePairTrace(pair, {
            blockReasonCode: "NO_POSITION",
            finalSignal: "NONE",
            finalReason: "SELL sin posición rastreada — bloqueado antes de ejecutar orden",
          });
          this.emitPairDecisionTrace(pair);
          return;
        }

        const sellContext = existingPosition 
          ? { entryPrice: existingPosition.entryPrice, aiSampleId: existingPosition.aiSampleId, openedAt: existingPosition.openedAt, lotId: existingPosition.lotId, executionProvenance: existingPosition.executionProvenance }
          : undefined;
        const success = await this.executeTrade(pair, "sell", sellVolume.toFixed(8), currentPrice, signal.reason, undefined, undefined, undefined, sellContext);
        if (success) {
          if (existingPosition?.lotId) {
            this.openPositions.delete(existingPosition.lotId);
            await this.deletePositionFromDBByLotId(existingPosition.lotId);
          }
          this.lastTradeTime.set(pair, Date.now());
        }
      }
    } catch (error: any) {
      log(`Error analizando ${pair}: ${error.message}`, "trading");
    }
  }

  private async analyzePairAndTradeWithCandles(
    pair: string,
    timeframe: string,
    candle: OHLCCandle,
    riskConfig: RiskConfig,
    balances: any,
    intermediateExec: boolean = false
  ) {
    try {
      if (intermediateExec) {
        log(`[INTERMEDIATE_EXEC_START] ${pair}/${timeframe}: re-executing cached signal with candle openAt=${new Date(candle.time * 1000).toISOString()} intermediateExec=true (staleness/chase gates skipped)`, "trading");
      }
      
      const lastTrade = this.lastTradeTime.get(pair) || 0;
      if (Date.now() - lastTrade < this.MIN_TRADE_INTERVAL_MS) {
        return;
      }

      const botConfigForScan = await storage.getBotConfig();
      const exposureScan = this.getAvailableExposure(pair, botConfigForScan, this.currentUsdBalance);
      
      // === EARLY REGIME DETECTION (always, for diagnostic trace in candles mode) ===
      let earlyRegime: string | null = null;
      let earlyRegimeReason: string | null = null;
      let earlyRegimeAdx: number | undefined = undefined;
      const regimeEnabledEarly = botConfigForScan?.regimeDetectionEnabled ?? false;
      const routerEnabled = (botConfigForScan as any)?.regimeRouterEnabled ?? false;
      
      if (regimeEnabledEarly) {
        try {
          const regimeAnalysis = await this.getMarketRegimeWithCache(pair);
          earlyRegime = regimeAnalysis.regime;
          earlyRegimeReason = regimeAnalysis.reason;
          earlyRegimeAdx = regimeAnalysis.adx;
        } catch (regimeErr: any) {
          earlyRegime = "ERROR";
          earlyRegimeReason = regimeErr.message;
        }
      } else {
        earlyRegime = "DISABLED";
        earlyRegimeReason = "Regime detection disabled in config";
      }
      
      // Pre-calcular adjustedMinSignals para régimen (usado en analyzeWithCandleStrategy)
      const baseMinSignalsForStrategy = 5; // Base para momentum
      const adjustedMinSignalsForStrategy = earlyRegime 
        ? this.getRegimeMinSignals(earlyRegime as MarketRegime, baseMinSignalsForStrategy) 
        : baseMinSignalsForStrategy;
      
      // === ROUTER: Select strategy based on regime ===
      let selectedStrategyId = `momentum_candles_${timeframe}`;
      let signal: TradeSignal;
      let routerApplied = false;
      
      if (routerEnabled && regimeEnabledEarly && earlyRegime) {
        const intervalMinutes = this.getTimeframeIntervalMinutes(timeframe);
        const candles = await this.getCachedOHLC(pair, intervalMinutes);
        const closedCandles = candles ? candles.slice(0, -1) : [];
        const currentPrice = candle.close;
        
        if (earlyRegime === "RANGE") {
          // RANGE: Use Mean Reversion Simple strategy
          selectedStrategyId = "mean_reversion_simple";
          signal = this.meanReversionSimpleStrategy(pair, closedCandles, currentPrice);
          routerApplied = true;
          // Clear stale EntryDecisionContext — mean_reversion does not build one.
          // Prevents snapshot from showing old momentum indicators as if they were valid.
          this.lastEntryContext.delete(pair);
          log(`[ROUTER] ${pair}: RANGE regime → mean_reversion_simple (context cleared)`, "trading");
        } else if (earlyRegime === "TRANSITION") {
          // TRANSITION: Use momentum with overrides (handled later in sizing/exits)
          selectedStrategyId = `momentum_candles_${timeframe}`;
          signal = await this.analyzeWithCandleStrategy(pair, timeframe, candle, adjustedMinSignalsForStrategy, earlyRegime, earlyRegimeAdx);
          routerApplied = true;
          log(`[ROUTER] ${pair}: TRANSITION regime → momentum_candles + overrides`, "trading");
        } else {
          // TREND or other: Use standard momentum
          selectedStrategyId = `momentum_candles_${timeframe}`;
          signal = await this.analyzeWithCandleStrategy(pair, timeframe, candle, adjustedMinSignalsForStrategy, earlyRegime, earlyRegimeAdx);
          if (earlyRegime === "TREND") {
            routerApplied = true;
            log(`[ROUTER] ${pair}: TREND regime → momentum_candles`, "trading");
          }
        }
      } else {
        // Router disabled: use standard momentum strategy
        signal = await this.analyzeWithCandleStrategy(pair, timeframe, candle, adjustedMinSignalsForStrategy, earlyRegime, earlyRegimeAdx);
      }
      
      // Registrar resultado del escaneo para candles
      const signalStr = signal.action === "hold" ? "NONE" : signal.action.toUpperCase();

      // FASE 3: Signal Accumulator — acumular evidencia entre scans y boost confidence
      const featureFlags3 = this.getFeatureFlags();
      let accumState: AccumulatedSignal | null = null;
      if (featureFlags3.signalAccumulatorEnabled) {
        accumState = signalAccumulator.update(pair, signalStr as "BUY" | "SELL" | "NONE");
        if (signal.action !== "hold") {
          const sigDir = signal.action.toUpperCase() as "BUY" | "SELL";
          const boost = signalAccumulator.getConfidenceBoost(pair, sigDir);
          if (boost > 0) {
            const prevConf = signal.confidence;
            signal = { ...signal, confidence: Math.min(0.95, signal.confidence + boost) };
            log(`[ACCUMULATOR] ${pair} ${sigDir} boost +${boost.toFixed(3)} (${prevConf.toFixed(2)}→${signal.confidence.toFixed(2)}) score=${accumState[sigDir === "BUY" ? "buyScore" : "sellScore"].toFixed(1)}`, "trading");
          }
        }
      }

      this.lastScanResults.set(pair, {
        signal: signalStr,
        reason: signal.reason || "Sin señal",
        cooldownSec: this.getCooldownRemainingSec(pair),
        exposureAvailable: exposureScan.maxAllowed,
      });
      
      // Ajustar minSignalsRequired según régimen (antes de guardar en trace/cache)
      const baseMinSignals = signal.minSignalsRequired ?? 5;
      const adjustedMinSignals = earlyRegime 
        ? this.getRegimeMinSignals(earlyRegime as MarketRegime, baseMinSignals) 
        : baseMinSignals;
      
      // FASE 9: Recopilar campos de diagnóstico del Adaptive Momentum Engine
      const flagsDiag = this.getFeatureFlags();
      const activeFlags = (Object.entries(flagsDiag) as [string, boolean][])
        .filter(([, v]) => v === true)
        .map(([k]) => k);
      // Regime candidate state para FASE 4 histéresis
      const regimeCandidateDiag = await this.regimeManager.getCandidateDiag(pair).catch(() => null);

      // Actualizar trace con señal raw + régimen + signalsCount (candles mode)
      this.updatePairTrace(pair, {
        selectedStrategy: selectedStrategyId,
        rawSignal: signal.action === "hold" ? "NONE" : (signal.action.toUpperCase() as "BUY" | "SELL" | "NONE"),
        rawReason: signal.reason || null,
        regime: earlyRegime,
        regimeReason: earlyRegimeReason,
        signalsCount: signal.signalsCount ?? null,
        minSignalsRequired: adjustedMinSignals,
        exposureAvailableUsd: exposureScan.maxAllowed,
        finalSignal: signal.action === "hold" ? "NONE" : (signal.action.toUpperCase() as "BUY" | "SELL" | "NONE"),
        finalReason: signal.reason || "Sin señal",
        isIntermediateCycle: false, // Análisis completo
        lastCandleClosedAt: new Date((candle.time + this.getTimeframeIntervalMinutes(timeframe) * 60) * 1000).toISOString(),
        lastFullEvaluationAt: new Date().toISOString(),
        lastRegimeUpdateAt: earlyRegime ? new Date().toISOString() : null,
        // Router observability
        regimeRouterEnabled: routerEnabled,
        // FASE 9: Adaptive Momentum Engine diagnostics
        signalScore: signal.signalScore ?? null,
        signalVolumeRatio: signal.volumeRatio ?? null,
        priceAcceleration: signal.priceAcceleration ?? null,
        accumBuyScore: accumState?.buyScore ?? null,
        accumSellScore: accumState?.sellScore ?? null,
        regimeCandidate: regimeCandidateDiag?.regimeCandidate ?? null,
        regimeCandidateCount: regimeCandidateDiag?.regimeCandidateCount ?? null,
        volumeOverrideTriggered: (flagsDiag.volumeOverrideEnabled && (signal.volumeRatio ?? 0) >= 2.5) || null,
        priceAccelBlocked: (flagsDiag.priceAccelerationFilterEnabled && signal.action === "hold" && signal.priceAcceleration !== undefined && signal.priceAcceleration < -0.5) || null,
        featureFlagsActive: activeFlags.length > 0 ? activeFlags : null,
      });
      
      // Cache para ciclos intermedios (evita null en próximos scans sin vela cerrada)
      this.cacheFullAnalysis(pair, {
        regime: earlyRegime || "UNKNOWN",
        regimeReason: earlyRegimeReason || "No regime data",
        selectedStrategy: selectedStrategyId,
        signalsCount: signal.signalsCount ?? 0,
        minSignalsRequired: adjustedMinSignals,
        rawSignal: signal.action === "hold" ? "NONE" : (signal.action.toUpperCase() as "BUY" | "SELL" | "NONE"),
        rawReason: signal.reason || "Sin señal",
        confidence: signal.confidence,
        lastCandle: candle,
        candleClosedAt: new Date((candle.time + this.getTimeframeIntervalMinutes(timeframe) * 60) * 1000).toISOString(),
        regimeRouterEnabled: routerEnabled,
        feeCushionEffectivePct: getRoundTripWithBufferPct(),
      });
      
      if (signal.action === "hold" || signal.confidence < 0.6) {
        if (signal.confidence < 0.6 && signal.action !== "hold") {
          this.updatePairTrace(pair, {
            smartGuardDecision: "BLOCK",
            blockReasonCode: "CONFIDENCE_LOW",
            blockDetails: { confidence: signal.confidence, minRequired: 0.6 },
            finalSignal: "NONE",
            finalReason: `Confianza baja: ${(signal.confidence * 100).toFixed(0)}% < 60%`,
          });
        }
        return;
      }

      const krakenPair = this.formatKrakenPair(pair);
      // Use MarketDataService for cached ticker with exchange fallback
      let ticker = await MarketDataService.getTicker(krakenPair);
      if (!ticker) ticker = await this.getDataExchange().getTicker(krakenPair);
      const currentPrice = Number((ticker as any)?.last ?? 0);
      
      if (!Number.isFinite(currentPrice) || currentPrice <= 0) {
        log(`[PRICE_INVALID] ${pair}: precio=${currentPrice}, saltando evaluación`, "trading");
        await botLogger.warn("PRICE_INVALID", `Precio no válido para ${pair}`, { pair, currentPrice });
        
        // Enviar alerta crítica de precio inválido
        const alert = ErrorAlertService.createCustomAlert(
          'PRICE_INVALID',
          `Precio inválido detectado: ${currentPrice} para ${pair} en evaluación de señal`,
          'CRITICAL',
          'analyzePairAndTrade',
          'server/services/tradingEngine.ts',
          3720,
          pair,
          { currentPrice, signal: signal?.action, confidence: signal?.confidence }
        );
        await errorAlertService.sendCriticalError(alert);
        
        return;
      }
      
      const assetBalance = this.getAssetBalance(pair, balances);
      const existingPositions = this.getPositionsByPair(pair);
      const existingPosition = existingPositions[0];

      if (signal.action === "buy") {
        if (this.isPairInCooldown(pair)) {
          const cooldownSec = this.getCooldownRemainingSec(pair);
          log(`[ENTRY_BLOCKED_COOLDOWN] ${pair}: pair cooldown=${cooldownSec}s`, "trading");
          await botLogger.info("TRADE_SKIPPED", `Señal BUY ignorada - par en cooldown`, {
            pair,
            signal: "BUY",
            reason: "PAIR_COOLDOWN",
            cooldownRemainingSec: cooldownSec,
            signalReason: signal.reason,
          });
          this.updatePairTrace(pair, {
            smartGuardDecision: "BLOCK",
            blockReasonCode: "COOLDOWN",
            blockDetails: { cooldownRemainingSec: cooldownSec },
            finalSignal: "NONE",
            finalReason: `Cooldown: ${cooldownSec}s restantes`,
          });
          return;
        }

        // ── UNIFIED MULTI-LOT ENTRY GATE (candles mode, with candle dedup) ──
        const gate = await this.checkMultiLotEntryGate(pair, currentPrice, candle.time);
        const { positionMode } = gate;
        const currentOpenLots = gate.currentOpenLots;
        const maxLotsForMode = gate.maxLotsForMode;
        if (!gate.allowed) {
          await botLogger.info("TRADE_SKIPPED", `Señal BUY ignorada - ${gate.reason}`, {
            pair, signal: "BUY", reason: gate.reason,
            currentOpenLots, maxLotsForMode, positionMode,
          });
          this.lastScanResults.set(pair, { signal: "BUY", reason: gate.reason, exposureAvailable: 0 });
          this.updatePairTrace(pair, {
            openLotsThisPair: currentOpenLots, maxLotsPerPair: maxLotsForMode,
            smartGuardDecision: "BLOCK", blockReasonCode: (gate.reason.split(":")[0]) as BlockReasonCode,
            blockDetails: { currentOpenLots, maxLotsForMode, reason: gate.reason },
            finalSignal: "NONE", finalReason: gate.reason,
          });
          return;
        }
        // Gate passed: update trace with canonical maxLots from DB
        this.updatePairTrace(pair, { openLotsThisPair: currentOpenLots, maxLotsPerPair: maxLotsForMode });

        // B3: SMART_GUARD requiere ≥5 señales para BUY (umbral más estricto)
        // + Market Regime: 6 señales en RANGE, pausa en TRANSITION (unless Router enabled)
        // Store current regime for sizing override and Telegram notifications
        let currentRegimeForSizing: string | null = null;
        let currentRegimeReasonForTelegram: string | null = null;
        const botConfigCheck = await storage.getBotConfig();
        const routerEnabledForSizing = (botConfigCheck as any)?.regimeRouterEnabled ?? false;
        
        if (positionMode === "SMART_GUARD") {
          const regimeEnabled = botConfigCheck?.regimeDetectionEnabled ?? false;
          let requiredSignals = 5; // Base SMART_GUARD requirement
          let regimeInfo = "";
          
          if (regimeEnabled) {
            try {
              const regimeAnalysis = await this.getMarketRegimeWithCache(pair);
              currentRegimeForSizing = regimeAnalysis.regime;
              currentRegimeReasonForTelegram = regimeAnalysis.reason;
              
              // TRANSITION: If Router enabled, allow with overrides; otherwise block
              if (this.shouldPauseEntriesDueToRegime(regimeAnalysis.regime, regimeEnabled) && !routerEnabledForSizing) {
                await botLogger.info("TRADE_SKIPPED", `SMART_GUARD BUY bloqueado - régimen TRANSITION (pausa entradas)`, {
                  pair,
                  signal: "BUY",
                  reason: "REGIME_TRANSITION_PAUSE",
                  regime: regimeAnalysis.regime,
                  adx: regimeAnalysis.adx,
                  regimeReason: regimeAnalysis.reason,
                  signalReason: signal.reason,
                });
                this.lastScanResults.set(pair, {
                  signal: "BUY",
                  reason: `REGIME_PAUSE: ${regimeAnalysis.reason}`,
                });
                this.updatePairTrace(pair, {
                  regime: regimeAnalysis.regime,
                  regimeReason: regimeAnalysis.reason,
                  smartGuardDecision: "BLOCK",
                  blockReasonCode: "REGIME_PAUSE",
                  blockDetails: { regime: regimeAnalysis.regime, adx: regimeAnalysis.adx },
                  finalSignal: "NONE",
                  finalReason: `Régimen TRANSITION: pausa entradas`,
                });
                return;
              }
              
              // Router TRANSITION: Log that we're allowing entry with overrides
              if (regimeAnalysis.regime === "TRANSITION" && routerEnabledForSizing) {
                const transitionSizeFactor = (botConfigCheck as any)?.transitionSizeFactor ?? 0.5;
                log(`[ROUTER] ${pair}: TRANSITION regime - allowing entry with sizing ${(transitionSizeFactor * 100).toFixed(0)}%`, "trading");
              }
              
              // Adjust minSignals based on regime — unified via getRegimeMinSignals (respects dynamic preset)
              requiredSignals = this.getRegimeMinSignals(regimeAnalysis.regime, 5);
              regimeInfo = ` [Régimen: ${regimeAnalysis.regime}]`;
            } catch (regimeError: any) {
              // On regime detection error, fallback to base SMART_GUARD (5 signals)
              log(`${pair}: Error en detección de régimen, usando base SMART_GUARD: ${regimeError.message}`, "trading");
              // Update scan results to reflect the error state
              this.lastScanResults.set(pair, {
                signal: "BUY",
                reason: `REGIME_ERROR: Fallback a base SMART_GUARD`,
              });
              this.updatePairTrace(pair, {
                regime: "ERROR",
                regimeReason: regimeError.message,
                blockReasonCode: "REGIME_ERROR",
                blockDetails: { error: regimeError.message },
              });
            }
          }
          
          // Regex flexible: acepta "Señales: X/Y" (Momentum) o "Señales: X" (Mean Reversion)
          const signalCountMatch = signal.reason.match(/Señales:\s*(\d+)(?:\/(\d+))?/);
          if (signalCountMatch) {
            const buySignalCount = parseInt(signalCountMatch[1], 10);
            // Extraer nombre de régimen limpio para analytics
            const regimeMatch = regimeInfo.match(/Régimen:\s*(\w+)/);
            const regimeName = regimeMatch ? regimeMatch[1] : (regimeEnabled ? "BASE" : "DISABLED");
            
            log(`[B3] ${pair}: Parsed señales=${buySignalCount}, required=${requiredSignals}, regime=${regimeName}`, "trading");
            if (buySignalCount < requiredSignals) {
              await botLogger.info("TRADE_SKIPPED", `SMART_GUARD BUY bloqueado - señales insuficientes (${buySignalCount} < ${requiredSignals})${regimeInfo}`, {
                pair,
                signal: "BUY",
                reason: "SMART_GUARD_INSUFFICIENT_SIGNALS",
                got: buySignalCount,
                required: requiredSignals,
                regime: regimeName,
                regimeEnabled,
                signalReason: signal.reason,
              });
              this.updatePairTrace(pair, {
                signalsCount: buySignalCount,
                minSignalsRequired: requiredSignals,
                smartGuardDecision: "BLOCK",
                blockReasonCode: "SIGNALS_THRESHOLD",
                blockDetails: { signalsCount: buySignalCount, minSignalsRequired: requiredSignals, regime: regimeName },
                finalSignal: "NONE",
                finalReason: `Señales insuficientes: ${buySignalCount}/${requiredSignals}`,
              });
              return;
            }
          } else {
            // B3 Fallback: regex no matcheó - fail-closed en SMART_GUARD
            await botLogger.warn("B3_REGEX_NO_MATCH", `SMART_GUARD BUY bloqueado - no se pudo parsear señales (fail-closed)`, {
              pair,
              signal: "BUY",
              reason: "B3_REGEX_NO_MATCH",
              signalReason: signal.reason,
              strategyId: selectedStrategyId,
              entryMode: "SMART_GUARD",
            });
            log(`[B3] ${pair}: BLOQUEADO - regex no matcheó reason: "${signal.reason}"`, "trading");
            return;
          }
        }

        if (this.isPairInStopLossCooldown(pair)) {
          const cooldownSec = this.getStopLossCooldownRemainingSec(pair);
          log(`[ENTRY_BLOCKED_STOPLOSS_CD] ${pair}: post-stoploss cooldown=${cooldownSec}s`, "trading");
          await botLogger.info("TRADE_SKIPPED", `Señal BUY ignorada - cooldown post stop-loss`, {
            pair,
            signal: "BUY",
            reason: "STOPLOSS_COOLDOWN",
            cooldownRemainingSec: cooldownSec,
            signalReason: signal.reason,
          });
          this.updatePairTrace(pair, {
            smartGuardDecision: "BLOCK",
            blockReasonCode: "STOPLOSS_COOLDOWN",
            blockDetails: { cooldownRemainingSec: cooldownSec },
            finalSignal: "NONE",
            finalReason: `SL Cooldown: ${cooldownSec}s restantes`,
          });
          return;
        }

        // SPREAD FILTER v2: Single decision point (Kraken proxy + RevolutX markup)
        const spreadTicker2 = await this.getDataExchange().getTicker(krakenPair);
        const spreadResult2 = await this.checkSpreadForBuy(pair, spreadTicker2, earlyRegime, botConfigCheck);
        if (!spreadResult2.ok) {
          const sd2 = spreadResult2.details;
          log(`[ENTRY_BLOCKED_SPREAD] ${pair}: spread=${sd2.spreadEffectivePct.toFixed(3)}% > ${sd2.thresholdPct.toFixed(2)}% [${sd2.decision}]`, "trading");
          this.updatePairTrace(pair, {
            smartGuardDecision: "BLOCK",
            blockReasonCode: "SPREAD_TOO_HIGH",
            blockDetails: {
              spreadEffectivePct: sd2.spreadEffectivePct,
              thresholdPct: sd2.thresholdPct,
              spreadKrakenPct: sd2.spreadKrakenPct,
              revolutxMarkupPct: sd2.revolutxMarkupPct,
              regime: earlyRegime,
              tradingExchange: sd2.tradingExchange,
            },
            finalSignal: "NONE",
            finalReason: sd2.reason,
          });
          return;
        }

        // === MINI-B: STALENESS GATE ===
        // Block if too much time has passed since the candle that generated the signal closed
        // Skip for intermediate re-executions (cached candle is intentionally "stale")
        const cfgAny = botConfigCheck as any;
        const stalenessGateEnabled = (cfgAny?.stalenessGateEnabled ?? true) && !intermediateExec;
        if (stalenessGateEnabled) {
          const candleCloseTimeSec = candle.time; // Unix seconds of the evaluated candle close
          const nowSec = Date.now() / 1000;
          const stalenessAgeSec = nowSec - candleCloseTimeSec;
          // Default max stale: 60s for 5min candles, scale with timeframe
          const tfMinutes = this.getTimeframeIntervalMinutes(timeframe);
          const defaultMaxStaleSec = Math.max(60, tfMinutes * 12); // 12s per minute of TF, min 60s
          const maxStaleSec = parseFloat(cfgAny?.stalenessMaxSec?.toString() || defaultMaxStaleSec.toString());

          if (stalenessAgeSec > maxStaleSec) {
            log(`[STALE_CANDLE_BLOCK] ${pair}: candle age ${stalenessAgeSec.toFixed(0)}s > max ${maxStaleSec}s`, "trading");
            await botLogger.info("TRADE_SKIPPED", `Señal BUY bloqueada - vela obsoleta`, {
              pair, signal: "BUY", reason: "STALE_CANDLE_BLOCK",
              candleClosedAt: new Date(candleCloseTimeSec * 1000).toISOString(),
              nowUtc: new Date().toISOString(),
              stalenessAgeSec: Math.round(stalenessAgeSec),
              maxStaleSec, timeframe,
            });
            this.updatePairTrace(pair, {
              smartGuardDecision: "BLOCK",
              blockReasonCode: "STALE_CANDLE_BLOCK",
              blockDetails: { stalenessAgeSec: Math.round(stalenessAgeSec), maxStaleSec, candleCloseTimeSec },
              finalSignal: "NONE",
              finalReason: `Vela obsoleta: ${Math.round(stalenessAgeSec)}s > ${maxStaleSec}s`,
            });
            return;
          }
        }

        // === MINI-B: CHASE GATE ===
        // Block if price has moved up too much since the candle close that generated the signal
        // Skip for intermediate re-executions (price has diverged from cached candle close)
        const chaseGateEnabled = (cfgAny?.chaseGateEnabled ?? true) && !intermediateExec;
        if (chaseGateEnabled) {
          const candleClosePrice = candle.close;
          const chaseDeltaPct = candleClosePrice > 0 ? ((currentPrice - candleClosePrice) / candleClosePrice) * 100 : 0;
          const defaultMaxChasePct = 0.50; // 0.5% default — conservative
          const maxChasePct = parseFloat(cfgAny?.chaseMaxPct?.toString() || defaultMaxChasePct.toString());

          if (chaseDeltaPct > maxChasePct) {
            log(`[CHASE_BLOCK] ${pair}: price delta +${chaseDeltaPct.toFixed(3)}% > max ${maxChasePct}% (candleClose=$${candleClosePrice.toFixed(2)}, current=$${currentPrice.toFixed(2)})`, "trading");
            await botLogger.info("TRADE_SKIPPED", `Señal BUY bloqueada - chase/FOMO`, {
              pair, signal: "BUY", reason: "CHASE_BLOCK",
              candleClosePrice, currentPrice, chaseDeltaPct, maxChasePct, timeframe,
            });
            this.updatePairTrace(pair, {
              smartGuardDecision: "BLOCK",
              blockReasonCode: "CHASE_BLOCK",
              blockDetails: { chaseDeltaPct, maxChasePct, candleClosePrice, currentPrice },
              finalSignal: "NONE",
              finalReason: `Chase: +${chaseDeltaPct.toFixed(3)}% > ${maxChasePct}%`,
            });
            return;
          }
        }

        if (existingPosition && existingPosition.amount * currentPrice > riskConfig.maxTradeUSD * 2) {
          log(`[ENTRY_BLOCKED_MAX_POSITION] ${pair}: position=$${(existingPosition.amount * currentPrice).toFixed(2)} > max=$${(riskConfig.maxTradeUSD * 2).toFixed(2)}`, "trading");
          await botLogger.info("TRADE_SKIPPED", `Señal BUY ignorada - posición existente demasiado grande`, {
            pair,
            signal: "BUY",
            reason: "POSITION_TOO_LARGE",
            currentPositionUsd: existingPosition.amount * currentPrice,
            maxTradeUsd: riskConfig.maxTradeUSD * 2,
          });
          return;
        }

        const minVolume = this.getOrderMin(pair);
        const minRequiredUSD = minVolume * currentPrice;
        const freshUsdBalance = parseFloat(balances?.ZUSD || balances?.USD || "0");

        if (freshUsdBalance < minRequiredUSD) {
          log(`[ENTRY_BLOCKED_FUNDS] ${pair}: USD=$${freshUsdBalance.toFixed(2)} < required=$${minRequiredUSD.toFixed(2)}`, "trading");
          await botLogger.info("TRADE_SKIPPED", `Señal BUY ignorada - fondos insuficientes`, {
            pair,
            signal: "BUY",
            reason: "INSUFFICIENT_FUNDS",
            availableUsd: freshUsdBalance,
            minRequiredUsd: minRequiredUSD,
          });
          this.setPairCooldown(pair);
          return;
        }

        const botConfig = await storage.getBotConfig();
        const riskPerTradePct = parseFloat(botConfig?.riskPerTradePct?.toString() || "15");
        const takeProfitPct = parseFloat(botConfig?.takeProfitPercent?.toString() || "7");
        
        // === CÁLCULO DE TAMAÑO DE ORDEN (tradeAmountUSD) - UNIFICADO CON analyzePairAndTrade ===
        let tradeAmountUSD: number;
        let wasAdjusted = false;
        let originalAmount: number;
        let sgReasonCode: SmartGuardReasonCode | undefined;
        
        // SMART_GUARD: obtener parámetros
        const sgParams = positionMode === "SMART_GUARD" ? this.getSmartGuardParams(pair, botConfig) : null;
        const sgMinEntryUsd = sgParams?.sgMinEntryUsd || 100;
        const sgAllowUnderMin = sgParams?.sgAllowUnderMin ?? true;
        const sgFeeCushionPct = sgParams?.sgFeeCushionPct || 0;
        const sgFeeCushionAuto = sgParams?.sgFeeCushionAuto ?? false;
        
        // Calcular fee cushion efectivo (auto = round-trip fees + slippage buffer)
        const effectiveCushionPct = sgFeeCushionAuto ? getRoundTripWithBufferPct() : sgFeeCushionPct;
        const usdDisponible = freshUsdBalance;
        const floorUsd = Math.max(SG_ABSOLUTE_MIN_USD, minRequiredUSD);
        const cushionAmount = freshUsdBalance * (effectiveCushionPct / 100);
        const availableAfterCushion = usdDisponible - cushionAmount;
        
        if (positionMode === "SMART_GUARD") {
          // === SMART_GUARD v2 SIZING (mismo que analyzePairAndTrade) ===
          originalAmount = sgMinEntryUsd;
          
          if (availableAfterCushion >= sgMinEntryUsd) {
            tradeAmountUSD = sgMinEntryUsd;
            sgReasonCode = "SMART_GUARD_ENTRY_USING_CONFIG_MIN";
          } else if (!sgAllowUnderMin && availableAfterCushion < sgMinEntryUsd) {
            // sgAllowUnderMin=false → NO fallback, bloquear
            tradeAmountUSD = availableAfterCushion;
            sgReasonCode = "SMART_GUARD_BLOCKED_BELOW_EXCHANGE_MIN";
          } else if (availableAfterCushion >= floorUsd) {
            tradeAmountUSD = availableAfterCushion;
            sgReasonCode = "SMART_GUARD_ENTRY_FALLBACK_TO_AVAILABLE";
          } else if (usdDisponible >= floorUsd && availableAfterCushion < floorUsd) {
            tradeAmountUSD = availableAfterCushion;
            sgReasonCode = "SMART_GUARD_BLOCKED_AFTER_FEE_CUSHION";
          } else {
            tradeAmountUSD = usdDisponible;
            sgReasonCode = "SMART_GUARD_BLOCKED_BELOW_EXCHANGE_MIN";
          }
          
          log(`SMART_GUARD ${pair} [${selectedStrategyId}]: Sizing v2 - order=$${tradeAmountUSD.toFixed(2)}, reason=${sgReasonCode}`, "trading");
          log(`  → availableUsd=$${usdDisponible.toFixed(2)}, sgMinEntryUsd=$${sgMinEntryUsd.toFixed(2)}, floorUsd=$${floorUsd.toFixed(2)}`, "trading");
          log(`  → cushionPct=${effectiveCushionPct.toFixed(2)}%, cushionAmt=$${cushionAmount.toFixed(2)}, availableAfterCushion=$${availableAfterCushion.toFixed(2)}`, "trading");
          log(`  → sgAllowUnderMin=${sgAllowUnderMin}`, "trading");
          
          // Fix coherencia: allowSmallerEntries depende de sgAllowUnderMin
          this.updatePairTrace(pair, {
            allowSmallerEntries: sgAllowUnderMin,
            computedOrderUsd: tradeAmountUSD,
            minOrderUsd: floorUsd,
          });
          
          // === ROUTER: Apply TRANSITION sizing factor (50% by default) ===
          if (currentRegimeForSizing === "TRANSITION" && routerEnabledForSizing) {
            const transitionSizeFactor = (botConfigCheck as any)?.transitionSizeFactor ?? 0.5;
            const originalBeforeTransition = tradeAmountUSD;
            tradeAmountUSD = tradeAmountUSD * transitionSizeFactor;
            log(`[ROUTER] ${pair}: TRANSITION sizing override: $${originalBeforeTransition.toFixed(2)} → $${tradeAmountUSD.toFixed(2)} (${(transitionSizeFactor * 100).toFixed(0)}%)`, "trading");
          }
        } else {
          // Modos SINGLE/DCA: lógica original
          const profitCheck = this.isProfitableAfterFees(takeProfitPct);
          if (!profitCheck.isProfitable) {
            log(`[ENTRY_BLOCKED_LOW_PROFIT] ${pair}: take-profit ${takeProfitPct}% < min rentable`, "trading");
            await botLogger.info("TRADE_SKIPPED", `Señal BUY ignorada - take-profit menor que fees`, {
              pair,
              signal: "BUY",
              reason: "LOW_PROFITABILITY",
              takeProfitPct,
              roundTripFees: profitCheck.roundTripFees,
              minProfitRequired: profitCheck.minProfitRequired,
              strategyId: selectedStrategyId,
            });
            return;
          }
          
          tradeAmountUSD = freshUsdBalance * (riskPerTradePct / 100);
          tradeAmountUSD = Math.min(tradeAmountUSD, riskConfig.maxTradeUSD);

          const confidenceFactor = this.getConfidenceSizingFactor(signal.confidence);
          tradeAmountUSD = tradeAmountUSD * confidenceFactor;

          if (tradeAmountUSD < minRequiredUSD && freshUsdBalance >= minRequiredUSD) {
            const smallAccountAmount = freshUsdBalance * SMALL_ACCOUNT_FACTOR;
            tradeAmountUSD = Math.min(smallAccountAmount, riskConfig.maxTradeUSD);
          }
          
          originalAmount = tradeAmountUSD;
        }

        const exposure = this.getAvailableExposure(pair, botConfig, freshUsdBalance);
        const maxByBalance = Math.max(0, freshUsdBalance * 0.95);
        const effectiveMaxAllowed = positionMode === "SMART_GUARD"
          ? Math.min(exposure.maxTotalAvailable, maxByBalance)
          : Math.min(exposure.maxAllowed, maxByBalance);
        
        if (effectiveMaxAllowed < minRequiredUSD) {
          log(`[ENTRY_BLOCKED_EXPOSURE] ${pair}: exposure=$${effectiveMaxAllowed.toFixed(2)} < required=$${minRequiredUSD.toFixed(2)}`, "trading");
          await botLogger.info("TRADE_SKIPPED", `Señal BUY ignorada - sin exposición disponible`, {
            pair,
            signal: "BUY",
            reason: "EXPOSURE_ZERO",
            exposureAvailable: effectiveMaxAllowed,
            minRequiredUsd: minRequiredUSD,
          });
          this.setPairCooldown(pair);
          return;
        }

        // === CAPITAL EFFICIENCY GATE (live mode - candles path) ===
        if (positionMode === "SMART_GUARD") {
          const candlesGateResult = checkCapitalEfficiencyGate({
            pair,
            computedOrderUsd: tradeAmountUSD,
            currentPrice,
            minEntryUsd: sgMinEntryUsd,
            allowUnderMin: sgAllowUnderMin,
            absoluteDustUsd: parseFloat(botConfig?.sgAbsoluteDustUsd?.toString() || "20"),
            minExpectedProfitUsd: parseFloat(botConfig?.sgMinExpectedProfitUsd?.toString() || "1"),
            slotEfficiencyEnabled: botConfig?.sgSlotEfficiencyEnabled ?? true,
            maxLotsPerPair: botConfig?.sgMaxOpenLotsPerPair ?? 1,
            openLotsThisPair: this.getOpenLotsForPair(pair),
            exposureAvailableUsd: effectiveMaxAllowed,
            dryRun: this.dryRunMode,
          });

          if (!candlesGateResult.allowed) {
            log(`[CAPITAL_EFFICIENCY_GATE] ${pair}: ${candlesGateResult.message}`, "trading");
            await botLogger.info("TRADE_SKIPPED", `Señal BUY bloqueada - ${candlesGateResult.reason}`, {
              pair, signal: "BUY", reason: candlesGateResult.reason, ...candlesGateResult.meta,
            });
            this.setPairCooldown(pair);
            return;
          }
        }

        // Ajustar por límite de exposición (solo para SINGLE/DCA)
        if (positionMode !== "SMART_GUARD" && tradeAmountUSD > effectiveMaxAllowed) {
          originalAmount = tradeAmountUSD;
          tradeAmountUSD = effectiveMaxAllowed;
          wasAdjusted = true;
        }

        const tradeVolume = tradeAmountUSD / currentPrice;

        // SAFETY: Validate volume is finite before proceeding (prevents Infinity/NaN in placeOrder)
        if (!Number.isFinite(tradeVolume) || tradeVolume <= 0) {
          log(`[ORDER_SKIPPED_INVALID_NUMBER] ${pair}: tradeVolume=${tradeVolume}, orderUsd=${tradeAmountUSD}, price=${currentPrice}`, "trading");
          await botLogger.warn("ORDER_SKIPPED_INVALID_NUMBER", `Volume invalido - posible division por cero`, {
            pair,
            tradeVolume,
            tradeAmountUSD,
            currentPrice,
            strategyId: selectedStrategyId,
          });
          return;
        }

        if (tradeVolume < minVolume) {
          log(`[ENTRY_BLOCKED_VOLUME] ${pair}: vol=${tradeVolume.toFixed(8)} < min=${minVolume}`, "trading");
          await botLogger.info("TRADE_SKIPPED", `Señal BUY ignorada - volumen < mínimo`, {
            pair,
            signal: "BUY",
            reason: "VOLUME_BELOW_MINIMUM",
            calculatedVolume: tradeVolume,
            minVolume,
            strategyId: selectedStrategyId,
          });
          this.setPairCooldown(pair);
          return;
        }

        const adjustmentInfo = wasAdjusted ? {
          wasAdjusted: true,
          originalAmountUsd: originalAmount,
          adjustedAmountUsd: tradeAmountUSD
        } : undefined;

        // Build strategyMeta with regime info for Telegram notifications
        const strategyMetaCandles = {
          strategyId: selectedStrategyId,
          timeframe,
          confidence: signal.confidence,
          regime: currentRegimeForSizing || undefined,
          regimeReason: currentRegimeReasonForTelegram || undefined,
          routerStrategy: routerEnabledForSizing ? selectedStrategyId : undefined,
        };

        const hgCfg = this.getHybridGuardConfig();
        const hgInfo = (signal as any)?.hybridGuard as { watchId: number; reason: "ANTI_CRESTA" | "MTF_STRICT" } | undefined;
        if (hgCfg?.enabled && hgInfo && this.telegramService.isInitialized()) {
          const alerts = hgCfg?.alerts;
          if (alerts?.enabled !== false && alerts?.reentrySignal !== false) {
            this.telegramService.sendHybridGuardReentrySignal({
              pair,
              exchange: (this.getTradingExchangeType() ?? "none"),
              reason: hgInfo.reason,
              watchId: hgInfo.watchId,
              currentPrice,
            }).catch((e: any) => log(`[ALERT_ERR] sendHybridGuardReentrySignal: ${e?.message ?? String(e)}`, 'trading'));
          }
        }

        const executionMetaCandles: any = {
          mode: positionMode,
          usdDisponible: freshUsdBalance,
          orderUsdProposed: originalAmount || tradeAmountUSD,
          orderUsdFinal: tradeAmountUSD,
          sgMinEntryUsd,
          sgAllowUnderMin_DEPRECATED: sgAllowUnderMin,
          dryRun: this.dryRunMode,
          env: environment.envTag,
          hybridGuard: hgInfo ? { watchId: hgInfo.watchId, reason: hgInfo.reason } : undefined,
        };

        // === OBSERVABILITY: Comprehensive entry quality trace for every allowed BUY ===
        const sd2ForTrace = spreadResult2.details;
        const candleAge = candle.time > 0 ? Math.round(Date.now() / 1000 - candle.time) : -1;
        const chaseDelta = candle.close > 0 ? ((currentPrice - candle.close) / candle.close) * 100 : 0;
        const markupDiag = markupTracker.getDynamicMarkupPct(pair, parseFloat(cfgAny?.spreadRevolutxMarkupPct?.toString() || "0.80"));
        log(`[ENTRY_QUALITY] ${pair}: ALLOWED | regime=${earlyRegime} | spreadKraken=${sd2ForTrace.spreadKrakenPct.toFixed(3)}% | markupUsed=${sd2ForTrace.revolutxMarkupPct.toFixed(3)}% (${sd2ForTrace.markupSource}, ${sd2ForTrace.markupSamples} samples) | spreadEff=${sd2ForTrace.spreadEffectivePct.toFixed(3)}% | threshold=${sd2ForTrace.thresholdPct.toFixed(2)}% | stalenessAge=${candleAge}s | chaseDelta=${chaseDelta.toFixed(3)}% | candleClose=$${candle.close.toFixed(2)} | currentPrice=$${currentPrice.toFixed(2)} | signals=${signal.signalsCount}/${adjustedMinSignals}`, "trading");
        await botLogger.info("ENTRY_QUALITY_ALLOWED", `BUY permitido con trazabilidad completa`, {
          pair, regime: earlyRegime, strategy: selectedStrategyId,
          spreadKrakenPct: sd2ForTrace.spreadKrakenPct,
          markupUsedPct: sd2ForTrace.revolutxMarkupPct,
          markupSource: sd2ForTrace.markupSource,
          markupSamples: sd2ForTrace.markupSamples,
          markupEma: markupDiag.ema,
          spreadEffectivePct: sd2ForTrace.spreadEffectivePct,
          thresholdPct: sd2ForTrace.thresholdPct,
          stalenessAgeSec: candleAge,
          chaseDeltaPct: chaseDelta,
          candleClosePrice: candle.close,
          currentPrice,
          signalsCount: signal.signalsCount,
          minSignalsRequired: adjustedMinSignals,
          confidence: signal.confidence,
          orderUsd: tradeAmountUSD,
        });

        // === AI FILTER / SHADOW MODE ===
        try {
          const aiCfg = await storage.getAiConfig();
          const aiFilterOn = aiCfg?.filterEnabled ?? false;
          const aiShadowOn = aiCfg?.shadowEnabled ?? false;
          if (aiFilterOn || aiShadowOn) {
            const aiFeatures = await this.buildAiFeatures(pair, timeframe, signal.confidence, sd2ForTrace.spreadEffectivePct);
            const prediction = await aiService.predict(aiFeatures);
            log(`[AI] ${pair}: score=${prediction.score.toFixed(3)} thr=${prediction.threshold} approve=${prediction.approve} filter=${aiFilterOn} shadow=${aiShadowOn}`, "trading");
            if (aiShadowOn) {
              const _effectiveCtx = buildEffectiveDecisionContext({
                pair,
                source: "shadow",
                mode: this.dryRunMode ? "dry_run" : "live",
                decisionPhase: "entry",
                botState: {
                  botActive: true,
                  dryRunMode: this.dryRunMode,
                  strategy: selectedStrategyId ?? undefined,
                  signalTimeframe: timeframe,
                  positionMode,
                  riskLevel: (cfgAny as any)?.riskLevel ?? undefined,
                },
                entryPolicy: {
                  detectedSignals: signal.signalsCount ?? null,
                  requiredSignals: adjustedMinSignals ?? null,
                  finalSignalScore: typeof signal.confidence === "number" ? signal.confidence : null,
                  entryAllowedBeforeGuards: prediction.approve,
                  naturalSignalReason: !prediction.approve
                    ? `La IA detectó que la compra no supera la confianza mínima exigida del ${(prediction.threshold * 100).toFixed(0)}%.`
                    : `La IA permite la compra con confianza del ${(prediction.score * 100).toFixed(1)}%.`,
                },
                hybridGuard: {
                  enabled: (cfgAny as any)?.global?.hybridGuard?.enabled ?? null,
                  antiCrestEnabled: (cfgAny as any)?.global?.hybridGuard?.antiCresta?.enabled ?? null,
                  blocked: false,
                  watchId: (signal as any)?.hybridGuard?.watchId ?? null,
                  reason: (signal as any)?.hybridGuard?.reason ?? null,
                },
                smartGuard: {
                  enabled: positionMode === "SMART_GUARD",
                  minEntryUsd: sgMinEntryUsd ?? null,
                  allowUnderMin: sgAllowUnderMin ?? null,
                },
                entryFilters: {
                  spreadFilterEnabled: (cfgAny as any)?.spreadFilterEnabled ?? null,
                  spreadPct: sd2ForTrace.spreadEffectivePct ?? null,
                  spreadThresholdPct: sd2ForTrace.thresholdPct ?? null,
                  blockedBySpread: false,
                  stalenessGateEnabled: (cfgAny as any)?.stalenessGateEnabled ?? null,
                  stalenessSec: candleAge > 0 ? candleAge : null,
                  stalenessMaxSec: (cfgAny as any)?.stalenessMaxSec ?? null,
                  blockedByStaleness: false,
                  chaseGateEnabled: (cfgAny as any)?.chaseGateEnabled ?? null,
                  chasePct: chaseDelta,
                  chaseMaxPct: (cfgAny as any)?.chaseMaxPct ?? null,
                  blockedByChase: false,
                },
                regime: {
                  regimeDetectionEnabled: (cfgAny as any)?.regimeDetectionEnabled ?? null,
                  regimeRouterEnabled: (cfgAny as any)?.regimeRouterEnabled ?? null,
                  detectedRegime: earlyRegime ?? null,
                  confidence: typeof signal.confidence === "number" ? signal.confidence : null,
                },
                market: {
                  price: currentPrice,
                  spreadPct: sd2ForTrace.spreadEffectivePct ?? null,
                  candlesTimeframe: timeframe,
                },
                decision: {
                  allowed: prediction.approve,
                  blocked: !prediction.approve,
                  action: prediction.approve ? "WOULD_ALLOW" : "WOULD_BLOCK",
                  naturalReason: !prediction.approve
                    ? `La IA detectó que la compra no supera la confianza mínima exigida del ${(prediction.threshold * 100).toFixed(0)}%.`
                    : `La IA permite la compra con confianza del ${(prediction.score * 100).toFixed(1)}%.`,
                  aiProbability: prediction.score,
                  aiThreshold: prediction.threshold,
                  aiRecommendation: prediction.approve ? "ALLOW" : "BLOCK",
                },
              });
              storage.saveAiShadowDecision({
                tradeId: `CANDLES-${Date.now()}-${pair}`,
                score: prediction.score.toFixed(4),
                threshold: prediction.threshold.toFixed(4),
                wouldBlock: !prediction.approve,
                pair,
                action: prediction.approve ? "WOULD_ALLOW" : "WOULD_BLOCK",
                confidence: prediction.score.toFixed(4),
                reason: !prediction.approve
                  ? `Confianza insuficiente: ${(prediction.score * 100).toFixed(1)}% calculado, mínimo ${(prediction.threshold * 100).toFixed(0)}% exigido.`
                  : null,
                modelVersion: aiService.getModelVersion(),
                metadataJson: {
                  signal: "BUY",
                  strategy: selectedStrategyId ?? null,
                  botConfidence: typeof signal?.confidence === "number" ? signal.confidence : null,
                  aiDecision: prediction.approve ? "ALLOW" : "BLOCK",
                  naturalReason: !prediction.approve
                    ? `La IA detectó que la compra no supera la confianza mínima exigida del ${(prediction.threshold * 100).toFixed(0)}%.`
                    : `La IA permite la compra con confianza del ${(prediction.score * 100).toFixed(1)}%.`,
                },
                effectiveDecisionContextJson: _effectiveCtx,
              } as any).catch((e: any) => log(`[AI] shadow save error: ${e.message}`, "trading"));
            }
            if (aiFilterOn && !prediction.approve) {
              log(`[AI_FILTER_BLOCK] ${pair}: BUY bloqueado por ML (score=${prediction.score.toFixed(3)} < thr=${prediction.threshold})`, "trading");
              await botLogger.info("TRADE_SKIPPED", `BUY bloqueado por filtro ML`, {
                pair, signal: "BUY", reason: "AI_FILTER_BLOCK",
                aiScore: prediction.score, aiThreshold: prediction.threshold,
                strategy: selectedStrategyId,
              });
              this.updatePairTrace(pair, {
                smartGuardDecision: "BLOCK",
                blockReasonCode: "AI_FILTER_BLOCK",
                blockDetails: { aiScore: prediction.score, aiThreshold: prediction.threshold },
                finalSignal: "NONE",
                finalReason: `ML: score=${prediction.score.toFixed(3)} < ${prediction.threshold}`,
              });
              return;
            }
          }
        } catch (aiErr: any) {
          log(`[AI] filtro ML error (non-fatal): ${aiErr.message}`, "trading");
        }

        // === MARKET METRICS GATE (punto único de integración) ===
        const mmGateCandles = await this.applyMarketMetricsGate({
          pair,
          side: "buy",
          tradeVolume,
          tradeAmountUSD,
          strategyId: selectedStrategyId,
          regime: earlyRegime,
          signalsCount: signal.signalsCount,
        });
        if (mmGateCandles.blocked) { log(`[ENTRY_BLOCKED_MM_GATE] ${pair}: pipeline=candle blocked by market metrics gate`, "trading"); return; }
        const finalVolumeCandles = mmGateCandles.adjustedVolume;

        log(`[ENTRY_APPROVED] ${pair}: pipeline=candle strategy=${selectedStrategyId} regime=${earlyRegime ?? "N/A"} conf=${(signal.confidence * 100).toFixed(0)}%`, "trading");
        log(`[ENTRY_ORDER_SUBMIT] ${pair}: pipeline=candle strategy=${selectedStrategyId} volume=${finalVolumeCandles.toFixed(8)} usd=$${(finalVolumeCandles * currentPrice).toFixed(2)} price=${currentPrice.toFixed(2)}`, "trading");

        const success = await this.executeTrade(
          pair, 
          "buy", 
          finalVolumeCandles.toFixed(8), 
          currentPrice, 
          `${signal.reason} [${selectedStrategyId}]`, 
          adjustmentInfo,
          strategyMetaCandles,
          executionMetaCandles
        );

        if (success && !this.dryRunMode && hgCfg?.enabled && hgInfo) {
          try {
            await storage.markHybridReentryWatchTriggered({
              id: hgInfo.watchId,
              metaPatch: {
                triggerPrice: currentPrice,
                triggerVolume: tradeVolume.toFixed(8),
                triggeredAt: new Date().toISOString(),
                triggeredReason: hgInfo.reason,
              },
            });
          } catch (e: any) {
            log(`[HYBRID_GUARD] markTriggered error: ${e?.message ?? String(e)}`, 'trading');
          }

          if (this.telegramService.isInitialized()) {
            const alerts = hgCfg?.alerts;
            if (alerts?.enabled !== false && alerts?.orderExecuted !== false) {
              this.telegramService.sendHybridGuardOrderExecuted({
                pair,
                exchange: (this.getTradingExchangeType() ?? "none"),
                reason: hgInfo.reason,
                watchId: hgInfo.watchId,
                price: currentPrice,
                volume: tradeVolume.toFixed(8),
              }).catch((e: any) => log(`[ALERT_ERR] sendHybridGuardOrderExecuted: ${e?.message ?? String(e)}`, 'trading'));
            }
          }
        }

        // BUY snapshot Telegram alert — fires for ALL successful BUY (not only HybridGuard reentries)
        if (success && this.telegramService.isInitialized()) {
          const expSnap = (signal as any)?.momentumExpansion ?? null;
          const snapshotCtx = this.lastEntryContext.get(pair) ?? null;
          const antiCrestaStatus: 'passed' | 'watch_released' | 'not_triggered' =
            hgInfo?.reason === 'ANTI_CRESTA' ? 'watch_released' : 'not_triggered';
          this.telegramService.sendBuyExecutedSnapshot({
            pair,
            exchange: (this.getTradingExchangeType() ?? "none"),
            price: currentPrice,
            volume: finalVolumeCandles.toFixed(8),
            totalUsd: tradeAmountUSD,
            strategy: selectedStrategyId,
            regime: earlyRegime ?? undefined,
            confidence: signal.confidence,
            signalsCount: signal.signalsCount,
            signalReason: signal.reason,
            decisionId: snapshotCtx?.decisionId,
            ema10: snapshotCtx?.ema10 ?? undefined,
            ema20: snapshotCtx?.ema20 ?? undefined,
            macdHistSlope: snapshotCtx?.macdHistSlope ?? expSnap?.metrics?.macdHistSlope,
            volumeRatio: snapshotCtx?.volumeRatio ?? expSnap?.metrics?.volumeRatio,
            priceVsEma20Pct: snapshotCtx?.priceVsEma20Pct ?? expSnap?.metrics?.priceVsEma20Pct,
            expansion: expSnap ? {
              score: expSnap.score,
              isExpansion: expSnap.isExpansion,
              confidence: expSnap.confidence,
              reasons: expSnap.reasons,
            } : null,
            antiCrestaStatus,
            watchId: hgInfo?.watchId,
          }).catch((e: any) => log(`[ALERT_ERR] sendBuyExecutedSnapshot: ${e?.message ?? String(e)}`, 'trading'));
        }

        // Record entry time and candle for anti-burst gate (was missing in candles BUY path)
        if (success) {
          this.lastTradeTime.set(pair, Date.now());
          this.recordEntryCandle(pair, candle.time);
        }

      } else if (signal.action === "sell") {
        // PRIMERO: Verificar si hay posición para vender (antes de cualquier lógica SMART_GUARD)
        if (assetBalance <= 0 && (!existingPosition || existingPosition.amount <= 0)) {
          await botLogger.info("TRADE_SKIPPED", `Señal SELL ignorada - sin posición para vender`, {
            pair,
            signal: "SELL",
            reason: "NO_POSITION",
            assetBalance,
            strategyId: selectedStrategyId,
            signalReason: signal.reason,
          });
          this.updatePairTrace(pair, {
            smartGuardDecision: "SKIP",
            blockReasonCode: "NO_POSITION",
            blockDetails: { assetBalance, strategyId: selectedStrategyId },
            finalSignal: "NONE",
            finalReason: "Sin posición para vender",
          });
          this.emitPairDecisionTrace(pair);
          return;
        }
        
        // A2: SMART_GUARD bloquea SELL por señal - solo risk exits permiten vender
        // EXCEPCIÓN: Permitir liquidación de huérfanos (balance > 0 sin posición trackeada)
        const botConfigSellCandles = await storage.getBotConfig();
        const positionModeSellCandles = botConfigSellCandles?.positionMode || "SINGLE";
        const isOrphanCleanupCandles = assetBalance > 0 && (!existingPosition || existingPosition.amount <= 0);
        
        if (positionModeSellCandles === "SMART_GUARD" && !isOrphanCleanupCandles) {
          await botLogger.info("TRADE_SKIPPED", `Señal SELL bloqueada en SMART_GUARD - solo risk exits permiten vender`, {
            pair,
            signal: "SELL",
            reason: "SMART_GUARD_SIGNAL_SELL_BLOCKED",
            strategyId: selectedStrategyId,
            signalReason: signal.reason,
          });
          this.updatePairTrace(pair, {
            smartGuardDecision: "BLOCK",
            blockReasonCode: "SELL_BLOCKED",
            blockDetails: { reason: "SMART_GUARD solo permite risk exits", strategyId: selectedStrategyId },
            finalSignal: "NONE",
            finalReason: "SELL bloqueado: Solo SL/TP/Trailing permiten vender",
          });
          this.emitPairDecisionTrace(pair);
          return;
        }

        // === FIX: Vender lote completo, no 50% ===
        // Si no hay lot trackeado, usar balance real del wallet
        let lotAmount = existingPosition?.amount ?? assetBalance;
        
        // Reconciliación hacia ARRIBA (SINGLE/DCA) antes de SELL por señal en candles
        let realAssetBalance = assetBalance;
        if (existingPosition?.lotId) {
          try {
            const freshBalances = await this.getTradingExchange().getBalance();
            realAssetBalance = this.getAssetBalance(pair, freshBalances);
          } catch (balErr: any) {
            log(`${pair}: Error obteniendo balance fresco para reconciliación SELL (candles): ${balErr.message}`, "trading");
          }
          if (realAssetBalance > lotAmount * 1.005) {
            const extraAmount = realAssetBalance - lotAmount;
            const extraValueUsd = extraAmount * currentPrice;
            if (extraValueUsd <= DUST_THRESHOLD_USD) {
              log(`🔄 Reconciliación (UP) pre-SELL señal (candles) en ${pair} (${existingPosition.lotId}): lot=${lotAmount} real=${realAssetBalance}`, "trading");
              existingPosition.amount = realAssetBalance;
              this.openPositions.set(existingPosition.lotId, existingPosition);
              await this.savePositionToDB(pair, existingPosition);
              await botLogger.info("POSITION_RECONCILED", `Posición reconciliada (UP) antes de SELL por señal (candles) en ${pair}`, {
                pair,
                lotId: existingPosition.lotId,
                direction: "UP",
                registeredAmount: lotAmount,
                realBalance: realAssetBalance,
                extraValueUsd,
                trigger: "SIGNAL_SELL_CANDLES",
              });
              lotAmount = existingPosition.amount;
            } else {
              log(`⚠️ Balance real mayor al lote en ${pair} (${existingPosition.lotId}) pero parece HOLD externo (extra $${extraValueUsd.toFixed(2)}). Ignorando reconciliación UP.`, "trading");
            }
          }
        }

        const rawSellVolume = Math.min(lotAmount, realAssetBalance);
        const sellVolume = this.normalizeVolume(pair, rawSellVolume);
        
        const minVolumeSell = this.getOrderMin(pair);
        const sellValueUsd = sellVolume * currentPrice;

        // === DUST DETECTION ===
        if (sellVolume < minVolumeSell) {
          await botLogger.info("TRADE_SKIPPED", `SELL skipped - dust position (volumen < mínimo)`, {
            pair,
            signal: "SELL",
            reason: "DUST_POSITION",
            lotAmount,
            realAssetBalance,
            sellVolume,
            minVolume: minVolumeSell,
            sellValueUsd,
            strategyId: selectedStrategyId,
          });
          return;
        }
        
        if (sellValueUsd < DUST_THRESHOLD_USD) {
          await botLogger.info("TRADE_SKIPPED", `SELL skipped - dust position (valor < $${DUST_THRESHOLD_USD})`, {
            pair,
            signal: "SELL",
            reason: "DUST_POSITION",
            lotAmount,
            realAssetBalance,
            sellVolume,
            sellValueUsd,
            dustThresholdUsd: DUST_THRESHOLD_USD,
            strategyId: selectedStrategyId,
          });
          return;
        }

        log(`${pair}: SELL signal [${selectedStrategyId}] - vendiendo ${sellVolume.toFixed(8)} (value: $${sellValueUsd.toFixed(2)})`, "trading");

        // OBJ-C: Guard upstream — sin posición rastreada, bloquear limpiamente antes de intentar ejecutar orden
        if (!existingPosition) {
          log(`[WARN] ${pair}: SELL señal (candles) con balance real pero sin posición rastreada — abortando sin ejecutar orden`, "trading");
          await botLogger.warn("SELL_BLOCKED_NO_CONTEXT", `SELL bloqueado (upstream guard, candles) — sin posición rastreada para trazabilidad`, {
            pair, type: "sell", assetBalance, reason: signal.reason, strategyId: selectedStrategyId,
          });
          this.updatePairTrace(pair, {
            blockReasonCode: "NO_POSITION",
            finalSignal: "NONE",
            finalReason: "SELL sin posición rastreada — bloqueado antes de ejecutar orden",
          });
          this.emitPairDecisionTrace(pair);
          return;
        }

        const sellContext = existingPosition 
          ? { entryPrice: existingPosition.entryPrice, aiSampleId: existingPosition.aiSampleId, openedAt: existingPosition.openedAt, lotId: existingPosition.lotId, executionProvenance: existingPosition.executionProvenance }
          : undefined;
        const success = await this.executeTrade(pair, "sell", sellVolume.toFixed(8), currentPrice, `${signal.reason} [${selectedStrategyId}]`, undefined, undefined, undefined, sellContext);
        if (success) {
          if (existingPosition?.lotId) {
            this.openPositions.delete(existingPosition.lotId);
            await this.deletePositionFromDBByLotId(existingPosition.lotId);
          }
          this.lastTradeTime.set(pair, Date.now());
        }
      }
    } catch (error: any) {
      log(`Error analizando ${pair} con velas: ${error.message}`, "trading");
    }
  }

  private async analyzeWithStrategy(
    strategy: string,
    pair: string,
    history: PriceData[],
    currentPrice: number
  ): Promise<TradeSignal> {
    const mtfData = await this.getMultiTimeframeData(pair);
    const mtfAnalysis = mtfData ? this.analyzeMultiTimeframe(mtfData) : null;

    let signal: TradeSignal;
    switch (strategy) {
      case "momentum":
        signal = this.momentumStrategy(pair, history, currentPrice);
        break;
      case "mean_reversion":
        signal = this.meanReversionStrategy(pair, history, currentPrice);
        break;
      case "scalping":
        signal = this.scalpingStrategy(pair, history, currentPrice);
        break;
      case "grid":
        signal = this.gridStrategy(pair, history, currentPrice);
        break;
      default:
        return { action: "hold", pair, confidence: 0, reason: "Estrategia desconocida" };
    }

    if (mtfAnalysis && signal.action !== "hold") {
      const mtfBoost = this.applyMTFFilter(signal, mtfAnalysis);
      if (mtfBoost.filtered) {
        return { action: "hold", pair, confidence: 0.3, reason: `Señal filtrada por MTF: ${mtfBoost.reason}` };
      }
      signal.confidence = Math.min(0.95, signal.confidence + mtfBoost.confidenceBoost);
      signal.reason += ` | MTF: ${mtfAnalysis.summary}`;
    }

    return signal;
  }

  // === MTF FILTER (delegated to strategies.ts) ===
  private applyMTFFilter(signal: TradeSignal, mtf: TrendAnalysis, regime?: MarketRegime | string | null, adx?: number, atrPct?: number) {
    const flags = this.getFeatureFlags();
    return _applyMTFFilter(signal, mtf, regime, adx, atrPct, flags.dynamicMtfEnabled);
  }

  // === CYCLE-MODE STRATEGIES (delegated to strategies.ts) ===
  private momentumStrategy(pair: string, history: PriceData[], currentPrice: number): TradeSignal {
    return _momentumStrategy(pair, history, currentPrice);
  }

  private meanReversionStrategy(pair: string, history: PriceData[], currentPrice: number): TradeSignal {
    return _meanReversionStrategy(pair, history, currentPrice);
  }

  private scalpingStrategy(pair: string, history: PriceData[], currentPrice: number): TradeSignal {
    return _scalpingStrategy(pair, history, currentPrice);
  }

  private gridStrategy(pair: string, history: PriceData[], currentPrice: number): TradeSignal {
    return _gridStrategy(pair, history, currentPrice);
  }

  // === TECHNICAL INDICATORS (delegated to indicators.ts) ===
  private calculateEMA(prices: number[], period: number): number { return _calculateEMA(prices, period); }
  private calculateRSI(prices: number[]): number { return _calculateRSI(prices); }
  private calculateVolatility(prices: number[]): number { return _calculateVolatility(prices); }
  private calculateMACD(prices: number[]): { macd: number; signal: number; histogram: number } { return _calculateMACD(prices); }
  private calculateBollingerBands(prices: number[], period: number = 20, stdDevMultiplier: number = 2): { upper: number; middle: number; lower: number; percentB: number } { return _calculateBollingerBands(prices, period, stdDevMultiplier); }
  private calculateATR(history: PriceData[], period: number = 14): number { return _calculateATR(history, period); }
  private calculateATRPercent(history: PriceData[], period: number = 14): number { return _calculateATRPercent(history, period); }
  private detectAbnormalVolume(history: PriceData[]): { isAbnormal: boolean; ratio: number; direction: string } { return _detectAbnormalVolume(history); }

  // === MARKET REGIME DETECTION ===
  private wilderSmooth(values: number[], period: number): number[] { return _wilderSmooth(values, period); }
  private calculateADX(candles: OHLCCandle[], period: number = 14): number { return _calculateADX(candles, period); }

  // === REGIME DETECTION (delegated to regimeDetection.ts) ===
  private detectMarketRegime(candles: OHLCCandle[]): RegimeAnalysis { return _detectMarketRegime(candles); }
  private getRegimeAdjustedParams(baseParams: { sgBeAtPct: number; sgTrailDistancePct: number; sgTrailStepPct: number; sgTpFixedPct: number }, regime: MarketRegime, regimeEnabled: boolean) { return _getRegimeAdjustedParams(baseParams, regime, regimeEnabled); }
  private calculateAtrBasedExits(pair: string, entryPrice: number, atrPercent: number, regime: MarketRegime, adaptiveEnabled: boolean, historyLength: number = 0, minBeFloorPct: number = 2.0) { return _calculateAtrBasedExits(pair, entryPrice, atrPercent, regime, adaptiveEnabled, historyLength, minBeFloorPct); }

  // === REGIME STATEFUL METHODS (delegated to RegimeManager) ===
  private async getMarketRegimeWithCache(pair: string): Promise<RegimeAnalysis> { return this.regimeManager.getMarketRegimeWithCache(pair); }
  getRegimeMinSignals(regime: MarketRegime, baseMinSignals: number): number { return this.regimeManager.getRegimeMinSignals(regime, baseMinSignals); }

  private setupConfigListener(): void {
    // Listen for configuration changes from ConfigService
    configService.on('config:activated', async ({ configId }) => {
      log(`[CONFIG] Configuration activated: ${configId}, reloading...`, "trading");
      await this.loadDynamicConfig();
    });

    configService.on('config:updated', async ({ configId }) => {
      log(`[CONFIG] Configuration updated: ${configId}, reloading...`, "trading");
      await this.loadDynamicConfig();
    });
  }

  async loadDynamicConfig(): Promise<void> {
    try {
      const config = await configService.getActiveConfig();
      if (config) {
        this.dynamicConfig = config;
        this.regimeManager.setDynamicConfig(config);
        
        // Apply global configuration
        if (config.global) {
          // Update dry run mode if not in Replit
          if (!this.isReplitEnvironment) {
            this.dryRunMode = config.global.dryRunMode;
            log(`[CONFIG] DryRunMode updated: ${this.dryRunMode}`, "trading");
          }
          // FASE 4: Propagar flag de histéresis al RegimeManager
          const flags = this.getFeatureFlags();
          this.regimeManager.setHysteresisEnabled(flags.regimeHysteresisEnabled ?? false);
        }
        
        log(`[CONFIG] Dynamic configuration loaded successfully`, "trading");
        
        await botLogger.info("CONFIG_LOADED", "Dynamic configuration loaded", {
          hasSignals: !!config.signals,
          hasExchanges: !!config.exchanges,
          hasGlobal: !!config.global,
          dryRunMode: this.dryRunMode,
          env: environment.envTag,
        });
      } else {
        log(`[CONFIG] No active configuration found, using defaults`, "trading");
      }
    } catch (error) {
      console.error('[tradingEngine] Error loading dynamic config:', error);
      log(`[CONFIG] Failed to load dynamic config, using defaults`, "trading");
      this.dynamicConfig = null;
      this.regimeManager.setDynamicConfig(null);
    }
  }

  shouldPauseEntriesDueToRegime(regime: MarketRegime, regimeEnabled: boolean): boolean {
    return _shouldPauseEntriesDueToRegime(regime, regimeEnabled);
  }

  private updatePriceHistory(pair: string, data: PriceData) {
    if (!this.priceHistory.has(pair)) {
      this.priceHistory.set(pair, []);
    }
    const history = this.priceHistory.get(pair)!;
    history.push(data);
    if (history.length > this.PRICE_HISTORY_LENGTH) {
      history.shift();
    }
  }

  // === PAIR_DECISION_TRACE: Helpers ===
  private initPairTrace(pair: string, exposureAvailable: number, isIntermediateCycle: boolean = true): void {
    // En ciclos intermedios, usar datos cacheados del último análisis completo
    const cached = this.lastFullAnalysisCache.get(pair);
    
    const trace: DecisionTraceContext = {
      scanId: this.currentScanId,
      scanTime: new Date(this.lastScanStartTime).toISOString(),
      pair,
      // Usar cache en ciclos intermedios, null si no hay cache
      regime: isIntermediateCycle && cached ? cached.regime : null,
      regimeReason: isIntermediateCycle && cached ? `${cached.regimeReason} (cached)` : null,
      selectedStrategy: isIntermediateCycle && cached ? cached.selectedStrategy : null,
      rawSignal: isIntermediateCycle && cached ? (cached.rawReason?.includes("COMPRA") ? "BUY" : cached.rawReason?.includes("VENTA") ? "SELL" : "NONE") : "NONE",
      rawReason: isIntermediateCycle 
        ? (cached ? `Ciclo intermedio - esperando próxima vela (último análisis: ${cached.rawReason})` : "Ciclo intermedio - sin datos previos")
        : null,
      signalsCount: isIntermediateCycle && cached ? cached.signalsCount : null,
      minSignalsRequired: isIntermediateCycle && cached ? cached.minSignalsRequired : null,
      exposureAvailableUsd: exposureAvailable,
      computedOrderUsd: 0,
      minOrderUsd: 100,
      allowSmallerEntries: false,
      openLotsThisPair: this.getOpenLotsForPair(pair),
      maxLotsPerPair: this.cachedEffectiveMaxLots,
      smartGuardDecision: "NOOP",
      blockReasonCode: "NO_SIGNAL",
      blockDetails: null,
      finalSignal: "NONE",
      finalReason: isIntermediateCycle ? "Ciclo intermedio - esperando próxima vela cerrada" : "Sin señal en este ciclo",
      // Campos de diagnóstico para ciclos intermedios
      isIntermediateCycle,
      lastCandleClosedAt: cached?.candleClosedAt || null,
      lastFullEvaluationAt: cached?.evaluatedAt || null,
      lastRegimeUpdateAt: cached?.regimeUpdatedAt || null,
      // Campos de observabilidad Router FASE 1 - usar cache en ciclos intermedios
      regimeRouterEnabled: isIntermediateCycle && cached ? cached.regimeRouterEnabled ?? null : null,
      feeCushionEffectivePct: isIntermediateCycle && cached ? cached.feeCushionEffectivePct ?? null : null,
    };
    this.pairDecisionTrace.set(pair, trace);
  }
  
  // Guardar datos del análisis completo para reutilizar en ciclos intermedios
  private cacheFullAnalysis(pair: string, data: {
    regime: string;
    regimeReason: string;
    selectedStrategy: string;
    signalsCount: number;
    minSignalsRequired: number;
    rawSignal: "BUY" | "SELL" | "NONE";
    rawReason: string;
    confidence: number;
    lastCandle: OHLCCandle | null;
    candleClosedAt: string;
    regimeRouterEnabled?: boolean;
    feeCushionEffectivePct?: number | null;
  }): void {
    this.lastFullAnalysisCache.set(pair, {
      ...data,
      evaluatedAt: new Date().toISOString(),
      regimeUpdatedAt: new Date().toISOString(),
    });
  }

  private updatePairTrace(pair: string, updates: Partial<DecisionTraceContext>): void {
    const existing = this.pairDecisionTrace.get(pair);
    if (existing) {
      this.pairDecisionTrace.set(pair, { ...existing, ...updates });
    }
  }

  private emitPairDecisionTrace(pair: string): void {
    const trace = this.pairDecisionTrace.get(pair);
    if (!trace) return;
    
    // Detectar blockReasonCode específico basado en finalReason
    let derivedBlockCode = trace.blockReasonCode || "NO_SIGNAL";
    const reason = trace.finalReason || trace.rawReason || "";
    
    // Si es NO_SIGNAL pero la razón indica RSI block, usar código específico
    if (derivedBlockCode === "NO_SIGNAL") {
      if (reason.includes("RSI muy alto") || reason.includes("bloquea compra") || reason.includes(">=70")) {
        derivedBlockCode = "RSI_OVERBOUGHT";
      } else if (reason.includes("RSI muy bajo") || reason.includes("bloquea venta") || reason.includes("<=30")) {
        derivedBlockCode = "RSI_OVERSOLD";
      }
    }
    
    // === D2/MINI-B Diagnostics: enriquecer traza con spread/markup y timing ===
    let spreadDiag: DecisionTraceContext["spreadDiag"] = null;
    let timingDiag: DecisionTraceContext["timingDiag"] = null;
    try {
      const cfgAny = this.dynamicConfig as any;
      const fixedMarkupPct = parseFloat(cfgAny?.spreadRevolutxMarkupPct?.toString() || "0.80");
      const mkDiag = markupTracker.getDynamicMarkupPct(pair, fixedMarkupPct);
      spreadDiag = {
        markupSource: mkDiag.source,
        markupPct: parseFloat(mkDiag.markupPct.toFixed(4)),
        markupSamples: mkDiag.samples,
        markupEma: parseFloat(mkDiag.ema.toFixed(4)),
      };
      // Timing: calcular edad de la última vela desde el cache
      const lastCandleIso = trace.lastCandleClosedAt || null;
      if (lastCandleIso) {
        const candleAgeSec = Math.round((Date.now() - new Date(lastCandleIso).getTime()) / 1000);
        timingDiag = { candleAgeSec, lastCandleCloseIso: lastCandleIso };
      }
    } catch (_e) { /* best-effort, no romper traza */ }

    // Asegurar que finalSignal y finalReason estén definidos
    const safeTrace: DecisionTraceContext = {
      ...trace,
      finalSignal: trace.finalSignal || "NONE",
      finalReason: trace.finalReason || "Sin señal en este ciclo",
      blockReasonCode: derivedBlockCode,
      smartGuardDecision: trace.smartGuardDecision || "NOOP",
      spreadDiag,
      timingDiag,
    };

    // === FASE 2 — Dedup por contenido material ===
    // Evita emitir la misma traza cada 5s cuando el estado no cambia (típico fuera de horario).
    // Heartbeat mínimo cada TRACE_HEARTBEAT_MS para no perder visibilidad.
    const dedupKey = [
      safeTrace.blockReasonCode,
      safeTrace.finalSignal,
      safeTrace.smartGuardDecision,
      safeTrace.openLotsThisPair ?? 0,
      safeTrace.maxLotsPerPair ?? 0,
      safeTrace.isIntermediateCycle ? "1" : "0",
      // Redondear exposición para ignorar variaciones céntimos a céntimos
      typeof safeTrace.exposureAvailableUsd === "number" ? Math.round(safeTrace.exposureAvailableUsd) : "na",
      (safeTrace.finalReason || "").slice(0, 80),
    ].join("|");
    const now = Date.now();
    const prev = this.lastEmittedTraceHash.get(pair);
    if (prev && prev.hash === dedupKey && now - prev.ts < this.TRACE_HEARTBEAT_MS) {
      return; // Suprimir: traza idéntica a la previa dentro del heartbeat
    }
    this.lastEmittedTraceHash.set(pair, { hash: dedupKey, ts: now });

    log(`[PAIR_DECISION_TRACE] ${JSON.stringify(safeTrace)}`, "trading");
  }

  private getOpenLotsForPair(pair: string): number {
    let count = 0;
    for (const [lotId, pos] of this.openPositions) {
      if (pos.pair === pair && pos.amount > 0) count++;
    }
    return count;
  }

  private formatKrakenPair(pair: string): string {
    const pairMap: Record<string, string> = {
      "BTC/USD": "XXBTZUSD",
      "ETH/USD": "XETHZUSD",
      "SOL/USD": "SOLUSD",
      "XRP/USD": "XXRPZUSD",
      "TON/USD": "TONUSD",
      "ETH/BTC": "XETHXXBT",
      "BTC/ETH": "XXBTZXETH",
      "SOL/ETH": "SOLETH",
    };
    return pairMap[pair] || pair.replace("/", "");
  }

  private getAssetBalance(pair: string, balances: any): number {
    const asset = pair.split("/")[0];
    const assetMap: Record<string, string[]> = {
      "BTC": ["XXBT", "XBT", "BTC"],
      "ETH": ["XETH", "ETH"],
      "SOL": ["SOL"],
      "XRP": ["XXRP", "XRP"],
      "TON": ["TON"],
    };
    
    const keys = assetMap[asset] || [asset];
    for (const key of keys) {
      if (balances?.[key]) {
        return parseFloat(balances[key]);
      }
    }
    return 0;
  }

  // === HELPER: Validar cantidad de venta antes de enviar orden ===
  // Solo para flujo SELL/cierre. NO afecta BUY ni sizing global.
  private async validateSellAmount(
    pair: string,
    lotId: string,
    requestedAmount: number
  ): Promise<{
    canSell: boolean;
    sellAmountFinal: number;
    reason: string;
    isDust: boolean;
    realAssetBalance: number;
    orderMin: number;
    stepSize: number;
    needsPositionAdjust: boolean;
  }> {
    const stepSize = this.getTradingExchange().getStepSize(pair) || 0.00000001;
    const orderMin = this.getOrderMin(pair);
    
    // 1) Obtener balance real del asset base
    let freshBalances: any;
    try {
      freshBalances = await this.getTradingExchange().getBalance();
    } catch (error: any) {
      log(`[MANUAL_CLOSE_EVAL] ${pair} ${lotId}: ERROR getBalance - ${error.message}`, "trading");
      return {
        canSell: false,
        sellAmountFinal: 0,
        reason: `Error obteniendo balance de Kraken: ${error.message}`,
        isDust: false,
        realAssetBalance: 0,
        orderMin,
        stepSize,
        needsPositionAdjust: false,
      };
    }
    
    const realAssetBalance = this.getAssetBalance(pair, freshBalances);
    
    // 2) Calcular sellAmount seguro = min(requested, realBalance)
    let sellAmountRaw = Math.min(requestedAmount, realAssetBalance);
    
    // 3) Normalizar al stepSize (truncar, no redondear)
    const decimals = Math.abs(Math.log10(stepSize));
    const sellAmountFinal = Math.floor(sellAmountRaw * Math.pow(10, decimals)) / Math.pow(10, decimals);
    
    // 4) Caso DUST: balance real < orderMin
    if (realAssetBalance < orderMin) {
      const logMsg = `[MANUAL_CLOSE_EVAL] ${pair} ${lotId} | lotAmount=${requestedAmount.toFixed(8)} realBalance=${realAssetBalance.toFixed(8)} orderMin=${orderMin} stepSize=${stepSize} sellFinal=0 decision=DUST`;
      log(logMsg, "trading");
      
      return {
        canSell: false,
        sellAmountFinal: 0,
        reason: `Balance real (${realAssetBalance.toFixed(8)}) menor al mínimo de Kraken (${orderMin}). Posición marcada como DUST.`,
        isDust: true,
        realAssetBalance,
        orderMin,
        stepSize,
        needsPositionAdjust: false,
      };
    }
    
    // 5) Verificar si sellAmountFinal queda por debajo del mínimo tras normalizar
    if (sellAmountFinal < orderMin) {
      const logMsg = `[MANUAL_CLOSE_EVAL] ${pair} ${lotId} | lotAmount=${requestedAmount.toFixed(8)} realBalance=${realAssetBalance.toFixed(8)} orderMin=${orderMin} stepSize=${stepSize} sellFinal=${sellAmountFinal.toFixed(8)} decision=BELOW_MIN_AFTER_NORMALIZE`;
      log(logMsg, "trading");
      
      return {
        canSell: false,
        sellAmountFinal: 0,
        reason: `Cantidad normalizada (${sellAmountFinal.toFixed(8)}) menor al mínimo de Kraken (${orderMin}).`,
        isDust: true,
        realAssetBalance,
        orderMin,
        stepSize,
        needsPositionAdjust: false,
      };
    }
    
    // 6) Detectar discrepancia: position.amount > realAssetBalance
    const needsPositionAdjust = requestedAmount > realAssetBalance * 1.005; // tolerancia 0.5%
    
    const logMsg = `[MANUAL_CLOSE_EVAL] ${pair} ${lotId} | lotAmount=${requestedAmount.toFixed(8)} realBalance=${realAssetBalance.toFixed(8)} orderMin=${orderMin} stepSize=${stepSize} sellFinal=${sellAmountFinal.toFixed(8)} decision=CAN_SELL${needsPositionAdjust ? " (adjusted)" : ""}`;
    log(logMsg, "trading");
    
    return {
      canSell: true,
      sellAmountFinal,
      reason: needsPositionAdjust 
        ? `Cantidad ajustada de ${requestedAmount.toFixed(8)} a ${sellAmountFinal.toFixed(8)} (balance real)` 
        : "OK",
      isDust: false,
      realAssetBalance,
      orderMin,
      stepSize,
      needsPositionAdjust,
    };
  }

  private async executeTrade(
    pair: string,
    type: "buy" | "sell",
    volume: string,
    price: number,
    reason: string,
    adjustmentInfo?: { wasAdjusted: boolean; originalAmountUsd: number; adjustedAmountUsd: number },
    strategyMeta?: { strategyId: string; timeframe: string; confidence: number; regime?: string; regimeReason?: string; routerStrategy?: string },
    executionMeta?: { mode: string; usdDisponible: number; orderUsdProposed: number; orderUsdFinal: number; sgMinEntryUsd: number; sgAllowUnderMin_DEPRECATED: boolean; dryRun: boolean; env?: string; floorUsd?: number; availableAfterCushion?: number; sgReasonCode?: SmartGuardReasonCode; minOrderUsd?: number; allowUnderMin?: boolean },
    sellContext?: { entryPrice: number; entryFee?: number; sellAmount?: number; positionAmount?: number; aiSampleId?: number; openedAt?: number | Date | null; lotId?: string; executionProvenance?: "REAL" | "DRY_RUN" } // R9: provenance travels from position to executeTrade
  ): Promise<boolean> {
    try {
      // === VALIDACIÓN: Bloquear pares no-USD ===
      const allowedQuotes = ["USD"];
      const pairQuote = pair.split("/")[1];
      if (!allowedQuotes.includes(pairQuote)) {
        log(`[BLOCKED] Par ${pair} rechazado: quote "${pairQuote}" no permitido (solo ${allowedQuotes.join(", ")})`, "trading");
        await botLogger.warn("PAIR_NOT_ALLOWED_QUOTE", `Trade bloqueado: par ${pair} no tiene quote USD`, {
          pair,
          type,
          quote: pairQuote,
          allowedQuotes,
        });
        return false;
      }
      
      let volumeNum = parseFloat(volume);
      let totalUSD = volumeNum * price;
      
      // === PUNTO 2: Autocompletar strategyMeta desde posición si falta ===
      if (!strategyMeta?.strategyId || !strategyMeta?.timeframe) {
        // Buscar posiciones por par para heredar meta de la posición original
        const positions = this.getPositionsByPair(pair);
        let pos: OpenPosition | null = null;
        
        // Si hay múltiples posiciones, usar la más antigua (FIFO)
        if (positions.length > 0) {
          pos = positions[0];
        }
        
        if (pos) {
          strategyMeta = {
            strategyId: pos.entryStrategyId ?? strategyMeta?.strategyId ?? "unknown",
            timeframe: pos.entrySignalTf ?? strategyMeta?.timeframe ?? "cycle",
            confidence: pos.signalConfidence ?? strategyMeta?.confidence ?? 0,
          };
          log(`[META] Autocompletado strategyMeta desde posición ${pos.lotId}: ${strategyMeta.strategyId}/${strategyMeta.timeframe}`, "trading");
        }
      }
      
      // R9.1: For SELL, execution path depends EXCLUSIVELY on per-position provenance.
      // DRY_RUN → simulation, REAL → real order, undefined/unknown → fail-closed.
      // Global dryRunMode is NOT consulted for SELL decisions.
      // For BUY, keep using this.dryRunMode (legacy new entries blocked by ownership).
      const isDryRunForThisTrade = type === "sell"
        ? sellContext?.executionProvenance === "DRY_RUN"
        : this.dryRunMode;

      // R9.1: Fail-closed for SELL with unknown/missing provenance — ALWAYS, regardless of dryRunMode
      if (type === "sell" && sellContext?.executionProvenance === undefined) {
        console.error(`[TradingEngine] CRITICAL: LEGACY_POSITION_PROVENANCE_UNKNOWN_FAIL_CLOSED — SELL blocked for ${pair} lotId=${sellContext?.lotId || 'unknown'} dryRunMode=${this.dryRunMode}. No order sent.`);
        await botLogger.error("PROVENANCE_UNKNOWN_FAIL_CLOSED", `SELL bloqueado — provenance desconocida para ${pair}`, {
          pair, type, lotId: sellContext?.lotId, reason, dryRunMode: this.dryRunMode,
        });
        return false;
      }

      if (isDryRunForThisTrade) {
        const envPrefix = `[${environment.envTag}][DRY\\_RUN]`;
        const envPrefixLog = `[${environment.envTag}][DRY_RUN]`;
        
        // === DOBLE CINTURÓN: Validación redundante para DRY_RUN ===
        // Si falla mínimos, ni simula ni envía mensaje de trade
        if (type === "buy" && executionMeta) {
          const positionMode = executionMeta.mode || "SINGLE";
          const orderUsdFinal = totalUSD;
          const sgMinEntryUsd = executionMeta.minOrderUsd || 100;
          const sgAllowUnderMin = executionMeta.allowUnderMin ?? true;
          
          const doubleBeltValidation = validateMinimumsOrSkip({
            positionMode,
            orderUsdFinal,
            orderUsdProposed: executionMeta.orderUsdProposed || orderUsdFinal,
            usdDisponible: executionMeta.usdDisponible || 0,
            exposureAvailable: executionMeta.orderUsdFinal || 0,
            pair,
            sgMinEntryUsd,
            sgAllowUnderMin,
            dryRun: true,
            env: envPrefixLog,
          });
          
          if (!doubleBeltValidation.valid) {
            log(`${envPrefixLog} BLOQUEADO - ${doubleBeltValidation.message}`, "trading");
            await botLogger.info("TRADE_SKIPPED", `${envPrefixLog} Trade bloqueado en double-belt`, {
              pair,
              type,
              reason: doubleBeltValidation.skipReason,
              ...doubleBeltValidation.meta,
            });
            // NO enviar Telegram de simulación - solo log
            return false;
          }

          // === CAPITAL EFFICIENCY GATE ===
          const drCfg = await storage.getBotConfig();
          const sgParamsDR = drCfg?.positionMode === "SMART_GUARD" ? this.getSmartGuardParams(pair, drCfg) : null;
          const gateResult = checkCapitalEfficiencyGate({
            pair,
            computedOrderUsd: totalUSD,
            currentPrice: price,
            minEntryUsd: sgParamsDR?.sgMinEntryUsd ?? parseFloat(drCfg?.sgMinEntryUsd?.toString() || "100"),
            allowUnderMin: sgParamsDR?.sgAllowUnderMin ?? drCfg?.sgAllowUnderMin ?? true,
            absoluteDustUsd: parseFloat(drCfg?.sgAbsoluteDustUsd?.toString() || "20"),
            minExpectedProfitUsd: parseFloat(drCfg?.sgMinExpectedProfitUsd?.toString() || "1"),
            slotEfficiencyEnabled: drCfg?.sgSlotEfficiencyEnabled ?? true,
            maxLotsPerPair: drCfg?.sgMaxOpenLotsPerPair ?? 1,
            openLotsThisPair: this.getOpenLotsForPair(pair),
            exposureAvailableUsd: executionMeta.usdDisponible,
            dryRun: true,
          });

          if (!gateResult.allowed) {
            log(`${envPrefixLog} [CAPITAL_EFFICIENCY_GATE] ${gateResult.message}`, "trading");
            await botLogger.info("TRADE_SKIPPED", `${envPrefixLog} ${gateResult.message}`, {
              pair, type, reason: gateResult.reason, ...gateResult.meta,
            });
            return false;
          }
        }
        
        const simTxid = `DRY-${Date.now()}`;
        log(`${envPrefixLog} SIMULACIÓN ${type.toUpperCase()} ${volume} ${pair} @ $${price.toFixed(2)} (Total: $${totalUSD.toFixed(2)})`, "trading");
        
        await botLogger.info("DRY_RUN_TRADE", `${envPrefixLog} Trade simulado - NO enviado al exchange`, {
          pair,
          type,
          volume: volumeNum,
          price,
          totalUsd: totalUSD,
          simTxid,
          reason,
          ...(executionMeta || {}),
        });

        // Persistir dry run trade en BD para visualización en UI
        try {
          if (type === "buy") {
            await db.insert(dryRunTrades).values({
              simTxid,
              pair,
              type: "buy",
              price: price.toFixed(8),
              amount: volumeNum.toFixed(8),
              totalUsd: totalUSD.toFixed(2),
              reason,
              status: "open",
              strategyId: strategyMeta?.strategyId || null,
              regime: strategyMeta?.regime || null,
              confidence: strategyMeta?.confidence != null ? String(strategyMeta.confidence) : null,
            });
            log(`${envPrefixLog} DRY_RUN BUY persistido: ${simTxid}`, "trading");

            // === CRÍTICO: Añadir al mapa openPositions para que la lógica de salida evalúe esta posición ===
            // Sin esto, TP/Trailing/SL/Time-Stop nunca disparan → compras infinitas sin ventas
            try {
              const drCfg = await storage.getBotConfig();
              const drMode = drCfg?.positionMode || "SMART_GUARD";
              const drSnapshot: ConfigSnapshot = {
                stopLossPercent: parseFloat(drCfg?.stopLossPercent?.toString() || "5"),
                takeProfitPercent: parseFloat(drCfg?.takeProfitPercent?.toString() || "7"),
                trailingStopEnabled: drCfg?.trailingStopEnabled ?? false,
                trailingStopPercent: parseFloat(drCfg?.trailingStopPercent?.toString() || "2"),
                positionMode: drMode,
              };
              if (drMode === "SMART_GUARD" && drCfg) {
                const sgP = this.getSmartGuardParams(pair, drCfg);
                drSnapshot.sgMinEntryUsd = sgP.sgMinEntryUsd;
                drSnapshot.sgAllowUnderMin = sgP.sgAllowUnderMin;
                drSnapshot.sgBeAtPct = sgP.sgBeAtPct;
                drSnapshot.sgFeeCushionPct = sgP.sgFeeCushionPct;
                drSnapshot.sgFeeCushionAuto = sgP.sgFeeCushionAuto;
                drSnapshot.sgTrailStartPct = sgP.sgTrailStartPct;
                drSnapshot.sgTrailDistancePct = sgP.sgTrailDistancePct;
                drSnapshot.sgTrailStepPct = sgP.sgTrailStepPct;
                drSnapshot.sgTpFixedEnabled = sgP.sgTpFixedEnabled;
                drSnapshot.sgTpFixedPct = sgP.sgTpFixedPct;
                drSnapshot.sgScaleOutEnabled = sgP.sgScaleOutEnabled;
                drSnapshot.sgScaleOutPct = sgP.sgScaleOutPct;
                drSnapshot.sgMinPartUsd = sgP.sgMinPartUsd;
                drSnapshot.sgScaleOutThreshold = sgP.sgScaleOutThreshold;
              }
              const dryPos: OpenPosition = {
                lotId: simTxid,
                pair,
                amount: volumeNum,
                entryPrice: price,
                entryFee: volumeNum * price * (getTakerFeePct() / 100),
                highestPrice: price,
                openedAt: Date.now(),
                entryStrategyId: strategyMeta?.strategyId || "momentum_cycle",
                entrySignalTf: strategyMeta?.timeframe || "cycle",
                signalConfidence: strategyMeta?.confidence,
                signalReason: reason,
                entryMode: drMode,
                configSnapshot: drSnapshot,
                sgBreakEvenActivated: false,
                sgTrailingActivated: false,
                sgScaleOutDone: false,
                executionProvenance: "DRY_RUN",
              };
              this.openPositions.set(simTxid, dryPos);
              log(`${envPrefixLog} Posición DRY_RUN añadida al tracker: ${simTxid} (${pair} ${volumeNum.toFixed(8)} @ $${price.toFixed(2)})`, "trading");
            } catch (posErr: any) {
              log(`${envPrefixLog} Error añadiendo posición DRY_RUN al tracker: ${posErr?.message}`, "trading");
            }
          } else {
            // SELL: match by lotId from sellContext (exact match), fallback to FIFO if not found
            const sellLotId = sellContext?.lotId;
            let matchedBuyArr: any[] = [];
            if (sellLotId) {
              matchedBuyArr = await db.select().from(dryRunTrades)
                .where(and(eq(dryRunTrades.simTxid, sellLotId), eq(dryRunTrades.status, "open"), eq(dryRunTrades.type, "buy")))
                .limit(1);
            }
            if (matchedBuyArr.length === 0) {
              // Fallback FIFO (orphan sell without matching lotId)
              matchedBuyArr = await db.select().from(dryRunTrades)
                .where(and(eq(dryRunTrades.pair, pair), eq(dryRunTrades.status, "open"), eq(dryRunTrades.type, "buy")))
                .orderBy(dryRunTrades.createdAt)
                .limit(1);
            }
            const openBuys = matchedBuyArr;
            const matchedBuy = openBuys[0];

            // FASE 7 — GUARD: si el buy ya está cerrado (doble sell), bloquear sin insertar
            if (sellLotId && matchedBuyArr.length === 0) {
              const alreadyClosedArr = await db.select().from(dryRunTrades)
                .where(and(eq(dryRunTrades.simTxid, sellLotId), eq(dryRunTrades.status, "closed"), eq(dryRunTrades.type, "buy")))
                .limit(1);
              if (alreadyClosedArr.length > 0) {
                log(`${envPrefixLog} [DRY_RUN_DOUBLE_SELL_PREVENTED] lotId=${sellLotId} already closed in DB — sell aborted`, "trading");
                await botLogger.warn("DRY_RUN_DOUBLE_SELL_PREVENTED", `Double-sell prevenido en DRY_RUN para ${pair}`, { pair, sellLotId, reason });
                return true; // success=true para que deletePosition limpie memoria
              }
            }
            const entryPriceNum = matchedBuy ? parseFloat(matchedBuy.price) : (sellContext?.entryPrice || price);
            const pnlUsd = (price - entryPriceNum) * volumeNum;
            const pnlPct = entryPriceNum > 0 ? ((price - entryPriceNum) / entryPriceNum) * 100 : 0;

            // === DRY_RUN_SELL_MATCH audit log ===
            const matchStatus = !sellLotId ? "MISMATCH" :
              (matchedBuy && matchedBuy.simTxid === sellLotId) ? "OK" : "MISMATCH";
            const matchReason = !sellLotId ? "NO_LOTID_IN_SELL_CONTEXT" :
              matchedBuyArr.length === 0 ? "BUY_NOT_FOUND" :
              matchedBuy.simTxid === sellLotId ? "EXACT_MATCH" : "FIFO_FALLBACK";
            const sellCtxEntryPrice = sellContext?.entryPrice || 0;
            const entryPriceDiff = sellCtxEntryPrice > 0 ? Math.abs(entryPriceNum - sellCtxEntryPrice) : 0;
            const priceMismatch = entryPriceDiff > 0.01;

            log(`${envPrefixLog} [DRY_RUN_SELL_MATCH] pair=${pair} sellTxid=${simTxid} sellLotId=${sellLotId || 'none'} matchedBuyTxid=${matchedBuy?.simTxid || 'none'} matchStatus=${matchStatus} matchReason=${matchReason} entryPrice=${entryPriceNum.toFixed(8)} sellCtxEntryPrice=${sellCtxEntryPrice.toFixed(8)} priceMismatch=${priceMismatch} pnlUsd=${pnlUsd.toFixed(2)} pnlPct=${pnlPct.toFixed(4)}%`, "trading");

            if (matchStatus === "MISMATCH" || priceMismatch) {
              await botLogger.warn("DRY_RUN_SELL_MATCH", `Mismatch en matching SELL DRY_RUN para ${pair}`, {
                pair, sellTxid: simTxid, sellLotId, matchedBuyTxid: matchedBuy?.simTxid || null,
                matchStatus, matchReason, priceMismatch,
                entryPrice: entryPriceNum, sellCtxEntryPrice, entryPriceDiff,
                pnlUsd, pnlPct,
              });
            }

            // Insert the sell record
            await db.insert(dryRunTrades).values({
              simTxid,
              pair,
              type: "sell",
              price: price.toFixed(8),
              amount: volumeNum.toFixed(8),
              totalUsd: totalUSD.toFixed(2),
              reason,
              normalizedReason: classifyExitReason(reason),
              status: "closed",
              entrySimTxid: matchedBuy?.simTxid || null,
              entryPrice: entryPriceNum.toFixed(8),
              realizedPnlUsd: pnlUsd.toFixed(2),
              realizedPnlPct: pnlPct.toFixed(4),
              closedAt: new Date(),
              strategyId: strategyMeta?.strategyId || null,
              regime: strategyMeta?.regime || null,
              confidence: strategyMeta?.confidence != null ? String(strategyMeta.confidence) : null,
            });

            // Close the matched buy
            if (matchedBuy) {
              await db.update(dryRunTrades)
                .set({ status: "closed", closedAt: new Date(), realizedPnlUsd: pnlUsd.toFixed(2), realizedPnlPct: pnlPct.toFixed(4) })
                .where(eq(dryRunTrades.id, matchedBuy.id));
            }
            log(`${envPrefixLog} DRY_RUN SELL persistido: ${simTxid} (matched buy: ${matchedBuy?.simTxid || 'none'})`, "trading");
          }
        } catch (dbErr: any) {
          log(`${envPrefixLog} Error persistiendo dry run trade: ${dbErr?.message || dbErr}`, "trading");
        }
        
        // Enviar Telegram de simulación — throttle: max 1 mensaje por par+tipo cada 15 min (evitar spam DRY_RUN)
        if (this.telegramService.isInitialized()) {
          const throttleKey = `${pair}:${type}`;
          const lastSentTs = this.dryRunTelegramThrottle.get(throttleKey) || 0;
          const DRY_TELEGRAM_THROTTLE_MS = 15 * 60 * 1000;
          if (Date.now() - lastSentTs >= DRY_TELEGRAM_THROTTLE_MS) {
            this.dryRunTelegramThrottle.set(throttleKey, Date.now());
            const emoji = type === "buy" ? "🟢" : "🔴";
            const tipoLabel = type === "buy" ? "COMPRAR" : "VENDER";
            const subtype = type === "buy" ? "trade_buy" : "trade_sell";
            await this.telegramService.sendAlertWithSubtype(`🤖 <b>KRAKEN BOT</b> 🇪🇸
━━━━━━━━━━━━━━━━━━━
🧪 <b>Trade Simulado</b> [DRY_RUN]

${emoji} <b>SEÑAL: ${tipoLabel} ${pair}</b> ${emoji}

💵 <b>Precio:</b> <code>$${price.toFixed(2)}</code>
📦 <b>Cantidad:</b> <code>${volume}</code>
💰 <b>Total:</b> <code>$${totalUSD.toFixed(2)}</code>

⚠️ Modo simulación - NO se envió orden real
━━━━━━━━━━━━━━━━━━━`, "trades", subtype as any);
          } else {
            log(`${envPrefixLog} Telegram throttled para ${pair} ${type} (próximo en ${Math.round((DRY_TELEGRAM_THROTTLE_MS - (Date.now() - lastSentTs)) / 1000)}s)`, "trading");
          }
        }
        
        return true; // Simular éxito para flujo normal
      }
      
      // C1: Validar sellContext ANTES de ejecutar orden real (excepto emergency exits)
      if (type === "sell" && !sellContext) {
        const isEmergencyExit = reason.toLowerCase().includes("stop-loss") || 
                                 reason.toLowerCase().includes("emergencia") ||
                                 reason.toLowerCase().includes("emergency");
        if (!isEmergencyExit) {
          log(`[ERROR] SELL BLOQUEADO sin sellContext para ${pair} - violación de trazabilidad. Razón: ${reason}`, "trading");
          await botLogger.warn("SELL_BLOCKED_NO_CONTEXT", `SELL bloqueado - sin sellContext`, {
            pair,
            type,
            volume,
            price,
            reason,
          });
          return false;
        }
        log(`[WARN] Emergency SELL sin sellContext para ${pair} - permitido. Razón: ${reason}`, "trading");
      }
      
      // CRITICAL: Generate correlation_id for full traceability
      const correlationId = `${Date.now()}-${pair.replace('/', '')}-${type}-${Math.random().toString(36).slice(2, 8)}`;
      
      // Generate clientOrderId for bot order attribution (used to match synced trades)
      const clientOrderId = crypto.randomUUID();
      const exchange = (this.getTradingExchangeType() ?? "none");
      
      // PERSIST ORDER INTENT: Store intent BEFORE sending to exchange for attribution
      try {
        const hg = (executionMeta as any)?.hybridGuard as { watchId: number; reason: string } | undefined;
        // I6 (B1-CIERRE): la reserva de capital y el precio comprometido se persisten
        // en el propio intent (campos existentes reserved_quote_usd/requested_price) —
        // la exposición es reconstruible exactamente sin depender del ticker actual.
        const committedQuoteUsd = type === 'buy' ? parseFloat(volume) * price : 0;
        const createIntent=type==='sell'?storage.createLegacySellOrderIntent.bind(storage):storage.createOrderIntent.bind(storage);
        await createIntent({
          clientOrderId,
          exchange,
          pair,
          side: type,
          volume: volume.toString(),
          hybridGuardWatchId: hg?.watchId,
          hybridGuardReason: hg?.reason,
          status: 'pending',
          engineOwner:'LEGACY_NORMAL', executionMode:isDryRunForThisTrade ? 'DRY_RUN' : 'REAL', policyVersion:'LEGACY', reason,
          requestedPrice: price.toString(),
          reservedQuoteUsd: committedQuoteUsd > 0 ? committedQuoteUsd.toString() : undefined,
        } as any);
        log(`[ORDER_INTENT_CREATED] ${correlationId} | clientOrderId=${clientOrderId}`, "trading");
      } catch (intentErr: any) {
        log(`[ORDER_INTENT_ERROR] ${correlationId} | Failed to persist order intent: ${intentErr.message}`, "trading");
        // Fail closed: never submit an order without its durable intent.
        return false;
      }
      
      // ORDER_ATTEMPT: Log before execution for forensic traceability
      log(`[ORDER_ATTEMPT] ${correlationId} | ${type.toUpperCase()} ${volume} ${pair} @ $${price.toFixed(2)} via ${exchange}`, "trading");
      await botLogger.info("ORDER_ATTEMPT", `Attempting ${type.toUpperCase()} order`, {
        correlationId,
        clientOrderId,
        pair,
        type,
        volume,
        price,
        exchange,
        reason,
        telegramInitialized: this.telegramService.isInitialized(),
      });

      let preAssetBalance: number | null = null;
      if (type === "buy") {
        try {
          const preBalances = await this.getTradingExchange().getBalance();
          preAssetBalance = this.getAssetBalance(pair, preBalances);
        } catch (balErr: any) {
          log(`${pair}: Error obteniendo balance previo (preBalance) para BUY neto: ${balErr.message}`, "trading");
        }
      }
      
      const order = await this.getTradingExchange().placeOrder({
        pair,
        type,
        ordertype: "market",
        volume,
        clientOrderId, // Pass clientOrderId to exchange for matching
      });

      // CRITICAL: Validate order success before continuing
      if ((order as any)?.success === false) {
        const errorMsg = (order as any)?.error || 'Unknown error';
        log(`[ORDER_FAILED] ${correlationId} | ${pair} ${type.toUpperCase()}: ${errorMsg}`, "trading");
        await botLogger.error("ORDER_FAILED", `Failed to place ${type} order for ${pair}`, {
          correlationId,
          pair,
          type,
          volume,
          error: errorMsg,
          exchange
        });
        // Update order intent status to failed
        try {
          await storage.updateOrderIntentStatus(clientOrderId, 'failed');
        } catch (e) { /* best-effort */ }
        return false;
      }
      
      // FIX: Handle pendingFill case (order submitted but price not immediately available)
      // This is NOT a failure - the order was accepted by the exchange
      if ((order as any)?.pendingFill === true) {
        // CRITICAL: Extract the REAL exchange order ID - this is what FillWatcher needs to query getOrder()
        const exchangeOrderId = (order as any)?.orderId || (order as any)?.txid;
        const pendingOrderId = exchangeOrderId || clientOrderId; // Fallback only for logging
        
        // MANDATORY LOGGING: Track IDs for debugging PENDING_FILL → FAILED issues
        log(`[ORDER_IDS] ${correlationId} | exchangeOrderId=${exchangeOrderId}, pendingOrderId=${pendingOrderId}, clientOrderId=${clientOrderId}`, "trading");
        if (!exchangeOrderId) {
          log(`[ORDER_ID_WARNING] ${correlationId} | No real exchange order ID returned! FillWatcher may fail to find fills.`, "trading");
        }
        
        // Update order intent status to accepted (pending fill)
        try {
          await storage.updateOrderIntentStatus(clientOrderId, 'accepted', pendingOrderId);
        } catch (e) { /* best-effort */ }
        
        log(`[ORDER_PENDING_FILL] ${correlationId} | ${pair} ${type.toUpperCase()} submitted (orderId=${pendingOrderId}, clientOrderId=${clientOrderId}). Will reconcile via sync.`, "trading");
        await botLogger.info("ORDER_PENDING_FILL", `Order submitted but fill not yet confirmed - will reconcile`, {
          correlationId,
          pair,
          type,
          volume,
          orderId: pendingOrderId,
          clientOrderId,
          exchange,
          telegramInitialized: this.telegramService.isInitialized(),
        });
        
        // === INSTANT POSITION: Create PENDING_FILL position immediately ===
        if (type === 'buy') {
          try {
            // Build config snapshot inline for PENDING_FILL position
            const currentConfig = await storage.getBotConfig();
            const entryModeSnapshot = currentConfig?.positionMode || 'SMART_GUARD';
            const configSnapshot: ConfigSnapshot = {
              stopLossPercent: parseFloat(currentConfig?.stopLossPercent?.toString() || "5"),
              takeProfitPercent: parseFloat(currentConfig?.takeProfitPercent?.toString() || "7"),
              trailingStopEnabled: currentConfig?.trailingStopEnabled ?? false,
              trailingStopPercent: parseFloat(currentConfig?.trailingStopPercent?.toString() || "2"),
              positionMode: entryModeSnapshot,
            };
            if (entryModeSnapshot === 'SMART_GUARD' && currentConfig) {
              const sgParams = this.getSmartGuardParams(pair, currentConfig);
              configSnapshot.sgMinEntryUsd = sgParams.sgMinEntryUsd;
              configSnapshot.sgBeAtPct = sgParams.sgBeAtPct;
              configSnapshot.sgTrailStartPct = sgParams.sgTrailStartPct;
              configSnapshot.sgTrailDistancePct = sgParams.sgTrailDistancePct;
            }
            const lotId = `engine-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
            
            // Create position in PENDING_FILL state
            // CRITICAL: venueOrderId MUST be the real exchange order ID (not clientOrderId UUID)
            const venueOrderIdToStore = exchangeOrderId || pendingOrderId;
            const pendingPosition = await storage.createPendingPosition({
              lotId,
              exchange,
              pair,
              clientOrderId,
              venueOrderId: venueOrderIdToStore, // CRITICAL: Persist exchange order ID for FillWatcher queries
              expectedAmount: volume.toString(),
              entryMode: 'SMART_GUARD',
              configSnapshotJson: configSnapshot,
              entryStrategyId: 'momentum_cycle',
              signalReason: reason,
            });
            
            // MANDATORY LOGGING: Track position creation with all IDs
            log(`[POSITION_PENDING_FILL] ${correlationId} | Created PENDING_FILL position for ${pair} (lotId=${lotId}, clientOrderId=${clientOrderId}, venueOrderId=${venueOrderIdToStore})`, "trading");
            await botLogger.info("POSITION_PENDING_FILL", `Created PENDING_FILL position for ${pair}`, {
              correlationId,
              lotId,
              pair,
              clientOrderId,
              expectedAmount: volume,
            });
            
            // CRITICAL: Track pending exposure to prevent over-allocation
            const expectedUsd = parseFloat(volume) * price;
            this.addPendingExposure(lotId, pair, expectedUsd);
            
            // Emit WebSocket event for instant UI update
            try {
              const { positionsWs } = await import('./positionsWebSocket');
              positionsWs.emitPositionCreated(pendingPosition);
            } catch (wsErr: any) {
              log(`[WS_ERROR] ${correlationId} | Failed to emit position created: ${wsErr.message}`, "trading");
            }
            
            // === START FILL WATCHER: Monitor for fills ===
            try {
              const { startFillWatcher } = await import('./FillWatcher');
              startFillWatcher({
                clientOrderId,
                exchangeOrderId: pendingOrderId,
                exchange,
                pair,
                expectedAmount: parseFloat(volume),
                pollIntervalMs: 3000, // Poll every 3 seconds
                timeoutMs: 120000, // 2 minute timeout
                onFillReceived: (fill, position) => {
                  log(`[FILL_RECEIVED] ${pair}: +${fill.amount} @ $${fill.price}`, "trading");
                },
                onBuyConsumed: async () => {await this.settleConsumedLegacyBuy(lotId,clientOrderId);},
                onPositionOpen: async (position) => {
                  log(`[POSITION_OPEN] ${pair}: Position fully filled, avgPrice=${position.averageEntryPrice}`, "trading");
                  // Remove pending exposure now that position is OPEN
                  await this.settlePendingFillExposure(lotId, clientOrderId, position);
                },
                onTimeout: (coid) => {
                  log(`[FILL_WATCHER_TIMEOUT] ${pair}: No fills after 2 minutes (clientOrderId=${coid})`, "trading");
                  // Remove pending exposure on timeout (order may have failed)
                  this.removePendingExposure(lotId);
                },
              });
              log(`[FILL_WATCHER_STARTED] ${correlationId} | Started FillWatcher for ${pair}`, "trading");
            } catch (fwErr: any) {
              log(`[FILL_WATCHER_ERROR] ${correlationId} | Failed to start FillWatcher: ${fwErr.message}`, "trading");
              // Continue anyway - sync will handle it as backup
            }
          } catch (posErr: any) {
            log(`[POSITION_PENDING_ERROR] ${correlationId} | Failed to create PENDING_FILL position: ${posErr.message}`, "trading");
            // Continue anyway - sync will create position as backup
          }
        }
        // === END INSTANT POSITION ===

        // For SELL pendingFill: we do NOT create a pending position, but we MUST still start FillWatcher
        // to ensure the executed SELL is persisted to trades and matched to the order_intent.
        if (type === 'sell') {
          this.pendingFillRecoveryUncertain.add(clientOrderId);
          try {
            const { startFillWatcher } = await import('./FillWatcher');
            startFillWatcher({
              clientOrderId,
              exchangeOrderId: pendingOrderId,
              exchange,
              pair,
              expectedAmount: parseFloat(volume),
              pollIntervalMs: 3000,
              timeoutMs: 120000,
              // Pass entry context so FillWatcher stores correct P&L directly, preventing FIFO contamination
              sellEntryPrice: sellContext?.entryPrice ?? undefined,
              sellEntryFee: sellContext?.entryFee ?? undefined,
              onFillReceived: (fill) => {
                log(`[FILL_RECEIVED] ${pair}: ${fill.side} ${fill.amount} @ $${fill.price}`, 'trading');
              },
              onTimeout: (coid) => {
                this.pendingFillRecoveryUncertain.delete(coid);
                log(`[FILL_WATCHER_TIMEOUT] ${pair}: No fills after 2 minutes (clientOrderId=${coid})`, 'trading');
              },
              onSellCompleted: async (summary) => {
                await this.settleLegacySellExposure(clientOrderId);
                log(`[FILL_SELL_COMPLETED] ${pair}: exitPrice=${summary.exitPrice.toFixed(2)} amount=${summary.totalAmount.toFixed(8)} pnlUsd=${summary.pnlUsd?.toFixed(4) ?? 'N/A'} pnlPct=${summary.pnlPct?.toFixed(4) ?? 'N/A'}% fee=${summary.feeUsd.toFixed(4)}`, 'trading');
                const _svc = this.telegramService;
                const _openedAt = sellContext?.openedAt ? new Date(sellContext.openedAt) : undefined;
                const _holdDuration = _openedAt
                  ? (() => {
                      const diffMs = summary.executedAt.getTime() - _openedAt.getTime();
                      const h = Math.floor(diffMs / 3600000);
                      const m = Math.floor((diffMs % 3600000) / 60000);
                      return h > 0 ? `${h}h ${m}m` : `${m}m`;
                    })()
                  : undefined;
                if (_svc.isInitialized()) {
                  _svc.sendSellAlert({
                    pair,
                    exchange,
                    price: summary.exitPrice.toFixed(2),
                    amount: summary.totalAmount.toFixed(8),
                    total: summary.totalCostUsd.toFixed(2),
                    orderId: pendingOrderId || clientOrderId,
                    lotId: clientOrderId,
                    mode: this.dryRunMode ? "DRY_RUN" : "LIVE",
                    exitType: reason.toLowerCase().includes("timestop") || (reason.toLowerCase().includes("time") && reason.toLowerCase().includes("stop") && reason.toLowerCase().includes("expirado")) ? "TIME_STOP"
                      : reason.toLowerCase().includes("stop") ? "STOP_LOSS"
                      : reason.toLowerCase().includes("profit") ? "TAKE_PROFIT"
                      : reason.toLowerCase().includes("smart") ? "SMART_EXIT"
                      : "AUTO",
                    status: "COMPLETED",
                    trigger: `[ASYNC_FILL] ${reason}`,
                    pnlUsd: summary.pnlUsd,
                    pnlPct: summary.pnlPct,
                    feeUsd: summary.feeUsd,
                    netPnlUsd: summary.pnlUsd ?? undefined,
                    openedAt: _openedAt,
                    holdDuration: _holdDuration,
                    entryPrice: summary.entryPrice?.toFixed(2),
                  }).catch((e: any) => log(`[ALERT_ERR] FillWatcher onSellCompleted sendSellAlert: ${e?.message ?? String(e)}`, 'trading'));
                }
              },
            });
            log(`[FILL_WATCHER_STARTED] ${correlationId} | Started FillWatcher for SELL ${pair}`, 'trading');
          } catch (fwErr: any) {
            log(`[FILL_WATCHER_ERROR] ${correlationId} | Failed to start FillWatcher for SELL: ${fwErr.message}`, 'trading');
          }
        }
        
        // Send Telegram notification about pending order
        if (this.telegramService.isInitialized()) {
          try {
            const assetName = pair.replace("/USD", "");
            const pendingFooter = type === "sell"
              ? `<i>La orden fue aceptada por ${exchange}. La venta se reflejará en historial y P&L en segundos.</i>`
              : `<i>La orden fue aceptada por ${exchange}. La posición aparecerá en UI en segundos.</i>`;
            await this.telegramService.sendAlertWithSubtype(
              `⏳ <b>Orden ${type.toUpperCase()} enviada</b>\n\n` +
              `Par: <code>${assetName}</code>\n` +
              `Cantidad: <code>${volume}</code>\n` +
              `Estado: Pendiente de confirmación\n` +
              `ID: <code>${pendingOrderId}</code>\n\n` +
              pendingFooter,
              "trades",
              type === "buy" ? "trade_buy" : "trade_sell"
            );
          } catch (tgErr: any) {
            log(`[TELEGRAM_FAIL] ${correlationId} | Error notificando orden pendiente: ${tgErr.message}`, "trading");
          }
        }
        
        // Only confirmed completion permits callers to remove SELL inventory.
        // FillWatcher retains pending SELL and applies its durable completion.
        return type==='buy';
      }
      const rawTxid = Array.isArray((order as any)?.txid)
        ? (order as any)?.txid?.[0]
        : (order as any)?.txid;
      const rawOrderId = (order as any)?.orderId;
      const externalOrderId = typeof rawOrderId === 'string' ? rawOrderId : undefined;
      const txid = typeof rawTxid === 'string' ? rawTxid : externalOrderId;
      const externalId = txid ?? externalOrderId;

      if (exchange === 'kraken' && (!externalId || typeof externalId !== 'string')) {
        log(`Orden sin txid - posible fallo`, "trading");
        return false;
      }

      // D1: Save Kraken reference price BEFORE it gets overwritten by real fill price
      const krakenReferencePrice = price;

      const resolvedOrderPrice = Number((order as any)?.price ?? (order as any)?.executedPrice ?? (order as any)?.average_price ?? (order as any)?.executed_price);
      const resolvedOrderVolume = Number((order as any)?.volume ?? (order as any)?.executedVolume ?? (order as any)?.executed_size ?? (order as any)?.filled_size);
      const resolvedOrderCost = Number((order as any)?.cost ?? (order as any)?.executed_value ?? (order as any)?.executed_notional ?? (order as any)?.executed_quote_size ?? (order as any)?.filled_value);

      if (Number.isFinite(resolvedOrderPrice) && resolvedOrderPrice > 0) {
        price = resolvedOrderPrice;
      }
      if (Number.isFinite(resolvedOrderVolume) && resolvedOrderVolume > 0) {
        volumeNum = resolvedOrderVolume;
      }
      if ((!Number.isFinite(price) || price <= 0) && Number.isFinite(resolvedOrderCost) && resolvedOrderCost > 0 && volumeNum > 0) {
        price = resolvedOrderCost / volumeNum;
      }
      volume = volumeNum.toFixed(8);
      totalUSD = volumeNum * price;

      // D1: Compute realEntryCostPct and feed to MarkupTracker for dynamic markup learning
      let realEntryCostPct: number | null = null;
      if (type === "buy" && krakenReferencePrice > 0 && price > 0) {
        realEntryCostPct = ((price - krakenReferencePrice) / krakenReferencePrice) * 100;
        markupTracker.recordEntry(pair, realEntryCostPct);
        log(`[D1_ENTRY_COST] ${pair}: krakenRef=$${krakenReferencePrice.toFixed(4)}, executed=$${price.toFixed(4)}, realEntryCostPct=${realEntryCostPct.toFixed(4)}%`, "trading");
      }

      const executedAt = new Date();
      const priceStr = price.toString();
      const amountStr = volumeNum.toFixed(8);
      const tradeId = buildTradeId({
        exchange,
        pair,
        executedAt,
        type,
        price: priceStr,
        amount: amountStr,
        externalId,
      });

      // === A) P&L INMEDIATO EN SELL AUTOMÁTICO ===
      let tradeEntryPrice: string | null = null;
      let tradeRealizedPnlUsd: string | null = null;
      let tradeRealizedPnlPct: string | null = null;
      let reasonWithContext = reason;

      
      if (type === "sell") {
        const entryPrice = sellContext?.entryPrice ?? null;
        
        if (entryPrice != null && entryPrice > 0) {
          // A2: Calcular P&L NETO con fees incluidos
          const grossPnlUsd = (price - entryPrice) * volumeNum;
          const entryValueUsd = entryPrice * volumeNum;
          const exitValueUsd = price * volumeNum;
          
          // Calcular fees: usar entryFee real si existe, sino estimar con fee dinámico
          const currentFeePct = getTakerFeePct();
          const entryFeeUsd = sellContext?.entryFee ?? (entryValueUsd * currentFeePct / 100);
          const exitFeeUsd = exitValueUsd * currentFeePct / 100;
          const netPnlUsd = grossPnlUsd - entryFeeUsd - exitFeeUsd;
          const netPnlPct = (netPnlUsd / entryValueUsd) * 100;
          
          tradeEntryPrice = entryPrice.toString();
          tradeRealizedPnlUsd = netPnlUsd.toFixed(8);
          tradeRealizedPnlPct = netPnlPct.toFixed(4);
          log(`[P&L] SELL ${pair}: entry=$${entryPrice.toFixed(2)} exit=$${price.toFixed(2)} → Bruto=$${grossPnlUsd.toFixed(2)}, Fees=$${(entryFeeUsd + exitFeeUsd).toFixed(2)}, NETO=$${netPnlUsd.toFixed(2)} (${netPnlPct.toFixed(2)}%)`, "trading");
        } else {
          // A3: Orphan/emergency sin entryPrice - permitir pero marcar
          reasonWithContext = `${reason} | SELL_NO_ENTRYPRICE`;
          log(`[WARN] SELL ${pair} sin entryPrice - P&L no calculado (orphan/emergency)`, "trading");
        }
      }
      
      const tradeRecord: InsertTrade = {
        tradeId,
        exchange,
        origin: 'engine',  // FIX: 'engine' for trades executed by trading engine (vs 'sync' for imported)
        pair,
        type,
        price: priceStr,
        amount: amountStr,
        status: "filled",
        krakenOrderId: exchange === 'kraken' ? externalId : undefined,
        executedAt,
        entryPrice: tradeEntryPrice ?? undefined,
        realizedPnlUsd: tradeRealizedPnlUsd ?? undefined,
        realizedPnlPct: tradeRealizedPnlPct ?? undefined,
      };

      log(`[TRADE_PERSIST_START] ${pair} ${tradeId}`, "trading");
      let persistedTrade: Trade | undefined;
      try {
        const { inserted, trade } = await storage.insertTradeIgnoreDuplicate(tradeRecord);
        persistedTrade = trade ?? await storage.getTradeByComposite(exchange, pair, tradeId);
        log(`[TRADE_PERSIST_${inserted ? 'OK' : 'DUPLICATE'}] ${pair} ${tradeId}`, "trading");
      } catch (persistErr: any) {
        await this.emitOrderTrackingAlert("TRADE_PERSIST_FAIL", {
          pair,
          tradeId,
          exchange,
          type,
          error: persistErr?.message ?? String(persistErr),
        });
        throw persistErr;
      }

      const applyKey = { exchange, pair, tradeId };
      let applyLockAcquired = false;
      try {
        const shouldApply = await storage.markTradeApplied(applyKey);
        if (!shouldApply) {
          log(`[POSITION_APPLY_DUPLICATE] ${pair} ${tradeId} (${type})`, "trading");
        } else {
          applyLockAcquired = true;
          log(`[POSITION_APPLY_START] ${pair} ${tradeId} (${type})`, "trading");

          if (type === "buy") {
            this.currentUsdBalance -= volumeNum * price;

            let netBought = volumeNum;
            if (preAssetBalance != null) {
              const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
              let postAssetBalance = preAssetBalance;
              for (let i = 0; i < 3; i++) {
                try {
                  const postBalances = await this.getTradingExchange().getBalance();
                  postAssetBalance = this.getAssetBalance(pair, postBalances);
                  if (postAssetBalance > preAssetBalance) break;
                } catch (balErr: any) {
                  log(`${pair}: Error obteniendo balance post (postBalance) para BUY neto: ${balErr.message}`, "trading");
                }
                await sleep(500);
              }

              const delta = Math.max(0, postAssetBalance - preAssetBalance);
              if (delta > 0 && delta <= volumeNum * 1.05) {
                netBought = delta;
              } else if (delta > volumeNum * 1.05) {
                log(`${pair}: BUY neto fuera de rango (delta=${delta}, requested=${volumeNum}). Usando requested volume para evitar mezclar HOLD.`, "trading");
              } else {
                log(`${pair}: BUY neto no detectado (delta=${delta}). Usando requested volume.`, "trading");
              }
            }

            const existingPositions = this.getPositionsByPair(pair);
            const existing = existingPositions[0];
            let newPosition: OpenPosition;

            const entryStrategyId = strategyMeta?.strategyId || "momentum_cycle";
            const entrySignalTf = strategyMeta?.timeframe || "cycle";
            const signalConfidence = strategyMeta?.confidence;

            const currentConfig = await storage.getBotConfig();
            const entryMode = currentConfig?.positionMode || "SINGLE";

            const shouldCreateNewLot = entryMode === "SMART_GUARD" || !existing || existing.amount <= 0;

            if (!shouldCreateNewLot && existing) {
              const totalAmount = existing.amount + netBought;
              const avgPrice = (existing.amount * existing.entryPrice + netBought * price) / totalAmount;
              const additionalEntryFee = volumeNum * price * (getTakerFeePct() / 100);
              const totalEntryFee = (existing.entryFee || 0) + additionalEntryFee;
              newPosition = {
                ...existing,
                amount: totalAmount,
                entryPrice: avgPrice,
                entryFee: totalEntryFee,
                highestPrice: Math.max(existing.highestPrice, price),
              };
              this.openPositions.set(existing.lotId, newPosition);
              // Clean up any pending exposure for this DCA entry
              this.removePendingExposure(existing.lotId);
              log(`DCA entry: ${pair} (${existing.lotId}) - preserved snapshot from original entry, totalFee=$${totalEntryFee.toFixed(4)}`, "trading");
            } else {
              const lotId = generateLotId(pair);

              const configSnapshot: ConfigSnapshot = {
                stopLossPercent: parseFloat(currentConfig?.stopLossPercent?.toString() || "5"),
                takeProfitPercent: parseFloat(currentConfig?.takeProfitPercent?.toString() || "7"),
                trailingStopEnabled: currentConfig?.trailingStopEnabled ?? false,
                trailingStopPercent: parseFloat(currentConfig?.trailingStopPercent?.toString() || "2"),
                positionMode: entryMode,
              };

              if (entryMode === "SMART_GUARD") {
                const sgParams = this.getSmartGuardParams(pair, currentConfig);
                configSnapshot.sgMinEntryUsd = sgParams.sgMinEntryUsd;
                configSnapshot.sgAllowUnderMin = sgParams.sgAllowUnderMin;
                configSnapshot.sgBeAtPct = sgParams.sgBeAtPct;
                configSnapshot.sgFeeCushionPct = sgParams.sgFeeCushionPct;
                configSnapshot.sgFeeCushionAuto = sgParams.sgFeeCushionAuto;
                configSnapshot.sgTrailStartPct = sgParams.sgTrailStartPct;
                configSnapshot.sgTrailDistancePct = sgParams.sgTrailDistancePct;
                configSnapshot.sgTrailStepPct = sgParams.sgTrailStepPct;
                configSnapshot.sgTpFixedEnabled = sgParams.sgTpFixedEnabled;
                configSnapshot.sgTpFixedPct = sgParams.sgTpFixedPct;
                configSnapshot.sgScaleOutEnabled = sgParams.sgScaleOutEnabled;
                configSnapshot.sgScaleOutPct = sgParams.sgScaleOutPct;
                configSnapshot.sgMinPartUsd = sgParams.sgMinPartUsd;
                configSnapshot.sgScaleOutThreshold = sgParams.sgScaleOutThreshold;

                const regimeEnabled = currentConfig?.regimeDetectionEnabled ?? false;
                const adaptiveExitEnabled = currentConfig?.adaptiveExitEnabled ?? false;

                if (regimeEnabled || adaptiveExitEnabled) {
                  try {
                    const regimeAnalysis = await this.getMarketRegimeWithCache(pair);

                    if (adaptiveExitEnabled) {
                      const history = this.priceHistory.get(pair) || [];
                      const atrPercent = this.calculateATRPercent(history, 14);
                      const minBeFloorPct = parseFloat(currentConfig?.minBeFloorPct?.toString() || "2.0");

                      const atrExits = this.calculateAtrBasedExits(
                        pair, price, atrPercent, regimeAnalysis.regime, true, history.length, minBeFloorPct
                      );

                      configSnapshot.stopLossPercent = atrExits.slPct;
                      configSnapshot.sgBeAtPct = atrExits.beAtPct;
                      configSnapshot.sgTrailDistancePct = atrExits.trailPct;
                      configSnapshot.sgTpFixedPct = atrExits.tpPct;

                      const fallbackNote = atrExits.usedFallback ? " [FALLBACK]" : "";
                      log(`[ATR_SNAPSHOT] ${pair}: ATR-based exits applied → SL=${atrExits.slPct.toFixed(2)}% BE=${atrExits.beAtPct.toFixed(2)}% Trail=${atrExits.trailPct.toFixed(2)}% TP=${atrExits.tpPct.toFixed(2)}% (${atrExits.source})${fallbackNote}`, "trading");
                    } else if (regimeEnabled) {
                      const regimeAdjusted = this.getRegimeAdjustedParams(
                        {
                          sgBeAtPct: configSnapshot.sgBeAtPct!,
                          sgTrailDistancePct: configSnapshot.sgTrailDistancePct!,
                          sgTrailStepPct: configSnapshot.sgTrailStepPct!,
                          sgTpFixedPct: configSnapshot.sgTpFixedPct!,
                        },
                        regimeAnalysis.regime,
                        true
                      );
                      configSnapshot.sgBeAtPct = regimeAdjusted.sgBeAtPct;
                      configSnapshot.sgTrailDistancePct = regimeAdjusted.sgTrailDistancePct;
                      configSnapshot.sgTrailStepPct = regimeAdjusted.sgTrailStepPct;
                      configSnapshot.sgTpFixedPct = regimeAdjusted.sgTpFixedPct;
                      log(`[REGIME] ${pair}: Snapshot ajustado para ${regimeAnalysis.regime} (BE=${regimeAdjusted.sgBeAtPct}%, Trail=${regimeAdjusted.sgTrailDistancePct}%, TP=${regimeAdjusted.sgTpFixedPct}%)`, "trading");
                    }
                  } catch (regimeErr: any) {
                    log(`[REGIME] ${pair}: Error ajustando snapshot, usando params base: ${regimeErr.message}`, "trading");
                  }
                }
              }

              const entryFee = volumeNum * price * (getTakerFeePct() / 100);

              // Build entry context snapshot for Smart Exit Engine
              let entryContext: EntryContext | undefined;
              try {
                const signalCountMatch = reason?.match(/Señales:\s*(\d+)/);
                const entrySignalsCount = signalCountMatch ? parseInt(signalCountMatch[1], 10) : 0;
                let entryCandles: OHLCCandle[] | undefined;
                try {
                  const tfMinutes = entrySignalTf !== "cycle" ? this.getTimeframeIntervalMinutes(entrySignalTf) : 5;
                  const rawCandles = await this.getCachedOHLC(pair, tfMinutes);
                  entryCandles = rawCandles ? rawCandles.slice(0, -1) : undefined;
                } catch { entryCandles = undefined; }

                let entryMtfTrend: string | undefined;
                try {
                  const mtfData = await this.mtfAnalyzer.getMultiTimeframeData(pair);
                  if (mtfData) {
                    const mtfAnalysis = _analyzeMultiTimeframe(mtfData);
                    entryMtfTrend = mtfAnalysis.shortTerm;
                  }
                } catch { /* ignore */ }

                const entryRegime = currentConfig?.regimeDetectionEnabled
                  ? (await this.getMarketRegimeWithCache(pair).catch(() => ({ regime: "unknown" }))).regime
                  : "unknown";

                entryContext = smartExitEngine.buildEntryContext(
                  entrySignalsCount,
                  entryCandles || [],
                  entryMtfTrend,
                  entryRegime,
                );
              } catch { /* entry context is optional */ }

              newPosition = {
                lotId,
                pair,
                amount: netBought,
                entryPrice: price,
                entryFee,
                highestPrice: price,
                openedAt: Date.now(),
                entryStrategyId,
                entrySignalTf,
                signalConfidence,
                signalReason: reason,
                entryMode,
                configSnapshot,
                sgBreakEvenActivated: false,
                sgCurrentStopPrice: undefined,
                sgTrailingActivated: false,
                sgScaleOutDone: false,
                entryContext,
                executionProvenance: "REAL",
              };
              this.openPositions.set(lotId, newPosition);
              
              // Clean up pending exposure now that position is confirmed OPEN
              this.removePendingExposure(lotId);

              const lotCount = this.countLotsForPair(pair);
              if (entryMode === "SMART_GUARD") {
                log(`NEW LOT #${lotCount}: ${pair} (${lotId}) - SMART_GUARD snapshot saved (BE=${configSnapshot.sgBeAtPct}%, trail=${configSnapshot.sgTrailDistancePct}%, TP=${configSnapshot.sgTpFixedEnabled ? configSnapshot.sgTpFixedPct + '%' : 'OFF'})`, "trading");
              } else {
                log(`NEW POSITION: ${pair} (${lotId}) - snapshot saved (SL=${configSnapshot.stopLossPercent}%, TP=${configSnapshot.takeProfitPercent}%, trailing=${configSnapshot.trailingStopEnabled}, mode=${entryMode})`, "trading");
              }
            }

            if (!newPosition.aiSampleId) {
              try {
                const features = aiService.extractFeatures({
                  rsi: 50,
                  confidence: toConfidencePct(signalConfidence, 50),
                });
                const sampleTradeId = `SAMPLE-${Date.now()}-${pair}`;
                const sample = await storage.saveAiSample({
                  tradeId: sampleTradeId,
                  pair,
                  side: "buy",
                  entryPrice: price.toString(),
                  entryTs: new Date(),
                  featuresJson: features,
                });
                if (sample?.id) {
                  newPosition.aiSampleId = sample.id;
                  log(`[AI] Sample #${sample.id} guardado para ${pair}`, "trading");
                }
              } catch (aiErr: any) {
                log(`[AI] Error guardando sample: ${aiErr.message}`, "trading");
              }
            }

            await this.savePositionToDB(pair, newPosition);
          } else {
            this.currentUsdBalance += volumeNum * price;

            if (sellContext) {
              const pnlGross = (price - sellContext.entryPrice) * volumeNum;
              const exitFee = volumeNum * price * (getTakerFeePct() / 100);
              const sellRatio = (sellContext.sellAmount && sellContext.positionAmount && sellContext.positionAmount > 0)
                ? sellContext.sellAmount / sellContext.positionAmount
                : 1;
              const proratedEntryFee = (sellContext.entryFee || 0) * sellRatio;
              const pnlNet = pnlGross - proratedEntryFee - exitFee;

              this.dailyPnL += pnlNet;

              log(`[FEES_DIAG] SELL ${pair}: pnlGross=$${pnlGross.toFixed(4)}, entryFee=$${proratedEntryFee.toFixed(4)} (${(sellRatio*100).toFixed(0)}% of pos), exitFee=$${exitFee.toFixed(4)}, pnlNet=$${pnlNet.toFixed(4)}, feePct=${getTakerFeePct()}%, slippage=${SLIPPAGE_BUFFER_PCT}%`, "trading");
              log(`P&L de operación: $${pnlNet.toFixed(2)} (bruto: $${pnlGross.toFixed(2)}, fees: $${(proratedEntryFee + exitFee).toFixed(2)}) | P&L diario acumulado: $${this.dailyPnL.toFixed(2)}`, "trading");

              if (sellContext.aiSampleId) {
                try {
                  await storage.updateAiSample(sellContext.aiSampleId, {
                    exitPrice: price.toString(),
                    exitTs: new Date(),
                    pnlGross: pnlGross.toString(),
                    pnlNet: pnlNet.toString(),
                    labelWin: pnlNet > 0 ? 1 : 0,
                    isComplete: true,
                  });
                  log(`[AI] Sample #${sellContext.aiSampleId} actualizado: PnLGross=${pnlGross.toFixed(2)}, PnLNet=${pnlNet.toFixed(2)} (${pnlNet > 0 ? 'WIN' : 'LOSS'})`, "trading");
                } catch (aiErr: any) {
                  log(`[AI] Error actualizando sample: ${aiErr.message}`, "trading");
                }
              }
            } else {
              log(`[WARN] Emergency SELL completado sin sellContext para ${pair} - P&L no registrado.`, "trading");
            }
          }

          log(`[POSITION_APPLY_OK] ${pair} ${tradeId} (${type})`, "trading");
        }
      } catch (applyErr: any) {
        log(`[POSITION_APPLY_FAIL] ${pair} ${tradeId} (${type}): ${applyErr.message}`, "trading");
        if (applyLockAcquired) {
          try {
            await storage.unmarkTradeApplied(applyKey);
          } catch (rollbackErr: any) {
            log(`[POSITION_APPLY_ROLLBACK_FAIL] ${pair} ${tradeId}: ${rollbackErr.message}`, "trading");
          }
        }
        await this.emitOrderTrackingAlert("POSITION_APPLY_FAIL", {
          pair,
          tradeId,
          exchange,
          type,
          error: applyErr?.message ?? String(applyErr),
        });
        throw applyErr;
      }

      const emoji = type === "buy" ? "🟢" : "🔴";
      const totalUSDFormatted = totalUSD.toFixed(2);
      
      // CRITICAL: Variables para tracking de notificación
      let notificationSent = false;
      let notificationError: string | null = null;
      
      const strategyLabel = strategyMeta?.strategyId ? 
        ((strategyMeta?.timeframe && strategyMeta.timeframe !== "cycle") ? 
          `Momentum (Velas ${strategyMeta.timeframe})` : 
          "Momentum (Ciclos)") : 
        "Momentum (Ciclos)";
      const confidenceValue = strategyMeta?.confidence ? toConfidencePct(strategyMeta.confidence, 0).toFixed(0) : "N/A";
      
      if (this.telegramService.isInitialized()) {
        try {
          // Build natural language messages for Telegram with essential data
          if (type === "buy") {
            const regimeText = strategyMeta?.regime 
              ? (strategyMeta.regime === "TREND" ? "tendencia alcista" : 
                 strategyMeta.regime === "RANGE" ? "mercado lateral" : "mercado en transición")
              : "";
            
            const confNum = parseInt(confidenceValue);
            const confidenceLevel = !isNaN(confNum) 
              ? (confNum >= 80 ? "alta" : confNum >= 60 ? "buena" : "moderada")
              : "";
            
            // Build signals summary
            let signalsSummary = confidenceLevel 
              ? `Confianza ${confidenceLevel} (${confidenceValue}%)` 
              : `Confianza ${confidenceValue}%`;
            if (regimeText) {
              signalsSummary += ` | Mercado en ${regimeText}`;
            }
            
            // Use new visual buy alert
            await this.telegramService.sendBuyAlert({
              pair: pair,
              exchange: exchange,
              price: price.toFixed(2),
              amount: volume,
              total: totalUSDFormatted,
              orderId: txid || externalId || `UNKNOWN-${Date.now()}`,
              lotId: tradeId,
              mode: this.dryRunMode ? "DRY_RUN" : "LIVE",
              status: "COMPLETED",
              signalsSummary: signalsSummary,
              regime: strategyMeta?.regime || undefined,
              regimeReason: regimeText || undefined,
              routerStrategy: strategyLabel || undefined,
            });
          } else {
            // SELL snapshot — P&L already computed at lines 5970-6001 in tradeRealizedPnl* vars
            const _sellNetPnl = tradeRealizedPnlUsd ? parseFloat(tradeRealizedPnlUsd) : null;
            const _sellNetPct = tradeRealizedPnlPct ? parseFloat(tradeRealizedPnlPct) : null;
            const _sellEntryPrice = sellContext?.entryPrice ?? null;
            const _sellGrossPnl = (_sellEntryPrice !== null && _sellEntryPrice > 0)
              ? (price - _sellEntryPrice) * volumeNum
              : null;
            const _sellFeeTotal = (_sellGrossPnl !== null && _sellNetPnl !== null)
              ? Math.abs(_sellGrossPnl - _sellNetPnl)
              : undefined;
            // pnlPct gross = (exit - entry) / entry * 100 (net is already in tradeRealizedPnlPct)
            const _sellGrossPct = (_sellEntryPrice !== null && _sellEntryPrice > 0)
              ? ((price - _sellEntryPrice) / _sellEntryPrice) * 100
              : null;
            // openedAt and holdDuration from sellContext
            const _sellOpenedAt = sellContext?.openedAt
              ? (typeof sellContext.openedAt === 'number'
                  ? new Date(sellContext.openedAt)
                  : sellContext.openedAt instanceof Date
                      ? sellContext.openedAt
                      : new Date(String(sellContext.openedAt)))
              : undefined;
            const _sellHoldMs = _sellOpenedAt ? Date.now() - _sellOpenedAt.getTime() : null;
            const _sellHoldDuration = _sellHoldMs !== null
              ? (_sellHoldMs >= 3600000
                  ? `${Math.floor(_sellHoldMs / 3600000)}h ${Math.floor((_sellHoldMs % 3600000) / 60000)}m`
                  : `${Math.floor(_sellHoldMs / 60000)}m`)
              : undefined;
            // exitType: case-insensitive detection covering all automated exit reasons
            const _reasonUp = reason.toUpperCase();
            // FASE 0 HOTFIX: TIMESTOP must be checked BEFORE generic "STOP" to avoid misclassification
            const _sellExitType = _reasonUp.includes("TIMESTOP") || (_reasonUp.includes("TIME") && _reasonUp.includes("STOP") && _reasonUp.includes("EXPIRADO")) ? "TIME_STOP"
              : _reasonUp.includes("TRAIL") ? "TRAILING_STOP"
              : _reasonUp.includes("BREAKEVEN") || _reasonUp.includes("BREAK_EVEN") || _reasonUp.includes("BREAK EVEN") ? "BREAK_EVEN"
              : _reasonUp.includes("STOP-LOSS") || _reasonUp.includes("STOPLOSS") || (_reasonUp.includes("STOP") && _reasonUp.includes("LOSS")) ? "STOP_LOSS"
              : _reasonUp.includes("EMERGENCIA") || _reasonUp.includes("EMERGENCY") ? "STOP_LOSS"
              : _reasonUp.includes("STOP") && !_reasonUp.includes("TIME") ? "STOP_LOSS"
              : _reasonUp.includes("TAKE") || _reasonUp.includes("PROFIT") ? "TAKE_PROFIT"
              : _reasonUp.includes("SMART") ? "SMART_EXIT"
              : _reasonUp.includes("SCALE") ? "SCALE_OUT"
              : _reasonUp.includes("MANUAL") ? "MANUAL"
              : "AUTO";
            await this.telegramService.sendSellAlert({
              pair: pair,
              exchange: exchange,
              price: price.toFixed(2),
              amount: volume,
              total: totalUSDFormatted,
              orderId: txid || externalId || `UNKNOWN-${Date.now()}`,
              lotId: tradeId,
              mode: this.dryRunMode ? "DRY_RUN" : "LIVE",
              exitType: _sellExitType,
              status: "COMPLETED",
              trigger: reason,
              pnlUsd: _sellGrossPnl,
              pnlPct: _sellGrossPct,
              feeUsd: _sellFeeTotal,
              netPnlUsd: _sellNetPnl ?? undefined,
              openedAt: _sellOpenedAt,
              holdDuration: _sellHoldDuration,
              entryPrice: _sellEntryPrice ?? undefined,
              regime: (strategyMeta as any)?.regime ?? undefined,
              strategyLabel: strategyLabel,
            });
          }
          notificationSent = true;
        } catch (telegramErr: any) {
          notificationError = telegramErr.message;
          log(`[TELEGRAM_FAIL] ${correlationId} | Error enviando notificación: ${telegramErr.message}`, "trading");
        }
      } else {
        notificationError = "Telegram not initialized";
        log(`[TELEGRAM_NOT_INIT] ${correlationId} | Telegram no inicializado - orden ejecutada SIN notificación`, "trading");
      }
      
      // CRITICAL: Log notification status for forensic traceability
      await botLogger.info(notificationSent ? "NOTIFICATION_SENT" : "NOTIFICATION_FAILED", 
        notificationSent ? `Notification sent for ${type} order` : `FAILED to notify ${type} order`, {
        correlationId,
        pair,
        type,
        txid,
        notificationSent,
        notificationError,
        totalUsd: totalUSD,
      });

      log(`[ORDER_COMPLETED] ${correlationId} | Orden ejecutada: ${txid} | Notificación: ${notificationSent ? 'OK' : 'FAILED'}`, "trading");
      
      await botLogger.info("TRADE_EXECUTED", `Trade ${type.toUpperCase()} ejecutado en ${pair}`, {
        pair,
        type,
        volume: volumeNum,
        price,
        totalUsd: volumeNum * price,
        txid,
        reason,
        strategyId: strategyMeta?.strategyId || "momentum_cycle",
        timeframe: strategyMeta?.timeframe || "cycle",
        confidence: strategyMeta?.confidence,
      });
      
      // FIFO Matcher: Ingest real sell fill and trigger automatic matching
      // Only runs for real sells - DRY_RUN returns early at line ~3161
      // Triple guard: check dryRunMode AND executionMeta.dryRun for belt-and-suspenders safety
      const isSimulation = this.dryRunMode || (executionMeta?.dryRun ?? false);
      if (type === "sell" && !isSimulation && externalId) {
        try {
          const fee = volumeNum * price * (getTakerFeePct() / 100); // Use dynamic fee from active exchange
          await storage.upsertTradeFill({
            txid: externalId,
            orderId: externalId,
            exchange,
            pair,
            type: "sell",
            price: price.toString(),
            amount: volume,
            cost: (volumeNum * price).toFixed(8),
            fee: fee.toFixed(8),
            executedAt: new Date(),
            matched: false,
          });
          
          const sellFill = await storage.getTradeFillByTxid(externalId);
          if (sellFill) {
            const matchResult = await fifoMatcher.processSellFill(sellFill);
            log(`[FIFO] Auto-matched sell ${txid}: matched=${matchResult.totalMatched.toFixed(8)}, lots_closed=${matchResult.lotsClosed}, pnl=$${matchResult.pnlNet.toFixed(2)}`, "trading");
            
            if (matchResult.lotsClosed > 0) {
              await botLogger.info("FIFO_LOTS_CLOSED", `FIFO cerró ${matchResult.lotsClosed} lotes automáticamente`, {
                pair,
                sellTxid: txid,
                matchedQty: matchResult.totalMatched,
                lotsClosed: matchResult.lotsClosed,
                pnlNet: matchResult.pnlNet,
              });
            }
          }
        } catch (fifoErr: any) {
          log(`[FIFO] Error procesando sell ${txid}: ${fifoErr.message}`, "trading");
        }
      }
      
      return true;
    } catch (error: any) {
      log(`Error ejecutando orden: ${error.message}`, "trading");
      
      await botLogger.error("TRADE_FAILED", `Error ejecutando ${type} en ${pair}`, {
        pair,
        type,
        volume,
        price,
        error: error.message,
      });
      
      if (this.telegramService.isInitialized()) {
        await this.telegramService.sendAlertWithSubtype(`🤖 <b>KRAKEN BOT</b> 🇪🇸
━━━━━━━━━━━━━━━━━━━
⚠️ <b>Error en Operación</b>

📦 <b>Detalles:</b>
   • Par: <code>${pair}</code>
   • Tipo: <code>${type}</code>

❌ <b>Error:</b> <code>${error.message}</code>
━━━━━━━━━━━━━━━━━━━`, "errors", "error_api");
      }
      return false;
    }
  }

  // === MTF ANALYSIS (delegated to MtfAnalyzer) ===
  private invalidateMtfCache(pair: string): void { this.mtfAnalyzer.invalidate(pair); }
  private async getMultiTimeframeData(pair: string): Promise<MultiTimeframeData | null> { return this.mtfAnalyzer.getMultiTimeframeData(pair); }
  private analyzeTimeframeTrend(candles: OHLCCandle[]): "bullish" | "bearish" | "neutral" { return _analyzeTimeframeTrend(candles); }
  private analyzeMultiTimeframe(mtfData: MultiTimeframeData): TrendAnalysis { return _analyzeMultiTimeframe(mtfData); }

  isActive(): boolean {
    return this.isRunning;
  }

  // === CIERRE MANUAL DE POSICIÓN ===
  async forceClosePosition(
    pair: string,
    currentPrice: number,
    correlationId: string,
    reason: string,
    specificLotId?: string
  ): Promise<{
    success: boolean;
    pnlUsd?: number;
    pnlPct?: number;
    dryRun?: boolean;
    orderId?: string;
    lotId?: string;
    error?: string;
    isDust?: boolean; // Flag para indicar que la posición es DUST y no se puede cerrar
  }> {
    try {
      // Find the position to close
      let position: OpenPosition | undefined;
      if (specificLotId) {
        position = this.openPositions.get(specificLotId);
      } else {
        // Close the first position for this pair
        const positions = this.getPositionsByPair(pair);
        position = positions[0];
      }

      if (!position || position.amount <= 0) {
        try {
          const dbPosition = specificLotId
            ? await storage.getOpenPositionByLotId(specificLotId)
            : (await storage.getOpenPositionsByPair(pair)).find((p: any) => (p as any).status === 'OPEN');

          if (dbPosition && (dbPosition as any).status === 'OPEN') {
            const lotId = (dbPosition as any).lotId || specificLotId || generateLotId(pair);
            const amountDb = parseFloat(String((dbPosition as any).amount ?? '0'));
            const entryPriceDb = parseFloat(String((dbPosition as any).entryPrice ?? '0'));
            const highestPriceDb = parseFloat(String((dbPosition as any).highestPrice ?? entryPriceDb ?? '0'));
            const entryFeeDb = parseFloat(String((dbPosition as any).entryFee ?? '0'));
            const openedAtDb = (dbPosition as any).openedAt ? new Date((dbPosition as any).openedAt).getTime() : Date.now();

            if (Number.isFinite(amountDb) && amountDb > 0 && Number.isFinite(entryPriceDb) && entryPriceDb > 0) {
              position = {
                lotId,
                pair: (dbPosition as any).pair || pair,
                amount: amountDb,
                entryPrice: entryPriceDb,
                entryFee: Number.isFinite(entryFeeDb) ? entryFeeDb : 0,
                highestPrice: Number.isFinite(highestPriceDb) ? highestPriceDb : entryPriceDb,
                openedAt: openedAtDb,
                entryStrategyId: (dbPosition as any).entryStrategyId || 'momentum_cycle',
                entrySignalTf: (dbPosition as any).entrySignalTf || 'cycle',
                signalConfidence: (dbPosition as any).signalConfidence ? toConfidenceUnit((dbPosition as any).signalConfidence) : undefined,
                signalReason: (dbPosition as any).signalReason || undefined,
                entryMode: (dbPosition as any).entryMode || undefined,
                configSnapshot: (dbPosition as any).configSnapshotJson || undefined,
                sgBreakEvenActivated: (dbPosition as any).sgBreakEvenActivated ?? false,
                sgCurrentStopPrice: (dbPosition as any).sgCurrentStopPrice ? parseFloat((dbPosition as any).sgCurrentStopPrice) : undefined,
                sgTrailingActivated: (dbPosition as any).sgTrailingActivated ?? false,
                sgScaleOutDone: (dbPosition as any).sgScaleOutDone ?? false,
                timeStopDisabled: (dbPosition as any).timeStopDisabled ?? undefined,
                timeStopExpiredAt: (dbPosition as any).timeStopExpiredAt ? new Date((dbPosition as any).timeStopExpiredAt).getTime() : undefined,
                beProgressiveLevel: (dbPosition as any).beProgressiveLevel ?? undefined,
                executionProvenance: "REAL",
              };
              this.openPositions.set(lotId, position);
            }
          }
        } catch (e: any) {
          log(`[MANUAL_CLOSE] Warning: fallback DB load failed for ${pair}: ${e.message}`, 'trading');
        }
      }

      if (!position || position.amount <= 0) {
        return {
          success: false,
          error: "No se encontró posición abierta en memoria/BD para este par",
        };
      }

      const positionLotId = position.lotId;
      const amount = position.amount;
      const entryPrice = position.entryPrice;
      const pnlUsd = (currentPrice - entryPrice) * amount;
      const pnlPct = ((currentPrice - entryPrice) / entryPrice) * 100;

      log(`[MANUAL_CLOSE] Iniciando cierre de ${pair} (${positionLotId}): ${amount.toFixed(8)} @ $${currentPrice.toFixed(2)}`, "trading");

      // FASE 0 HOTFIX: Check exit lock before manual close
      if (this.exitManager.isExitLocked(positionLotId)) {
        log(`[MANUAL_CLOSE] BLOCKED — position ${positionLotId} is locked by another exit`, "trading");
        return {
          success: false,
          error: "Posición bloqueada: otra operación de cierre está en curso",
        };
      }

      // En DRY_RUN, simular el cierre
      if (this.dryRunMode) {
        const simTxid = `MANUAL-DRY-${Date.now()}`;
        log(`[DRY_RUN] SIMULACIÓN cierre manual ${pair} (${positionLotId}) - ${amount.toFixed(8)} @ $${currentPrice.toFixed(2)}`, "trading");

        // Actualizar memoria y DB para reflejar el cierre (aunque sea simulado)
        this.openPositions.delete(positionLotId);
        await storage.deleteOpenPositionByLotId(positionLotId);

        // Registrar el trade de cierre
        const tradeId = `MANUAL-${Date.now()}`;
        const exchange = (this.getTradingExchangeType() ?? "none");
        await storage.createTrade({
          tradeId,
          exchange,
          pair,
          type: "sell",
          price: currentPrice.toString(),
          amount: amount.toFixed(8),
          status: "filled",
          krakenOrderId: exchange === 'kraken' ? simTxid : undefined,
          entryPrice: entryPrice.toString(),
          realizedPnlUsd: pnlUsd.toString(),
          realizedPnlPct: pnlPct.toString(),
          executedAt: new Date(),
        });

        // Notificar por Telegram
        if (this.telegramService.isInitialized()) {
          const pnlEmoji = pnlUsd >= 0 ? "📈" : "📉";
          await this.telegramService.sendAlertWithSubtype(`🤖 <b>KRAKEN BOT</b> 🇪🇸
━━━━━━━━━━━━━━━━━━━
🧪 <b>Cierre Manual Simulado</b> [DRY_RUN]

📦 <b>Detalles:</b>
   • Par: <code>${pair}</code>
   • Cantidad: <code>${amount.toFixed(8)}</code>
   • Precio entrada: <code>$${entryPrice.toFixed(2)}</code>
   • Precio salida: <code>$${currentPrice.toFixed(2)}</code>

${pnlEmoji} <b>PnL:</b> <code>${pnlUsd >= 0 ? "+" : ""}$${pnlUsd.toFixed(2)} (${pnlPct >= 0 ? "+" : ""}${pnlPct.toFixed(2)}%)</code>

⚠️ Modo simulación - NO se envió orden real
━━━━━━━━━━━━━━━━━━━`, "trades", "trade_sell");
        }

        return {
          success: true,
          orderId: simTxid,
          pnlUsd,
          pnlPct,
          dryRun: true,
          lotId: positionLotId,
        };
      }

      // === VALIDACIÓN PRE-SELL: Verificar balance real y detectar DUST ===
      const validation = await this.validateSellAmount(pair, positionLotId, amount);
      
      if (!validation.canSell) {
        // Caso DUST: no se puede vender, devolver error con flag isDust
        if (validation.isDust) {
          // Enviar alerta Telegram
          if (this.telegramService.isInitialized()) {
            await this.telegramService.sendAlertWithSubtype(`🤖 <b>KRAKEN BOT</b> 🇪🇸
━━━━━━━━━━━━━━━━━━━
⚠️ <b>Posición DUST Detectada</b>

📦 <b>Detalles:</b>
   • Par: <code>${pair}</code>
   • Lot: <code>${positionLotId}</code>
   • Cantidad registrada: <code>${amount.toFixed(8)}</code>
   • Balance real: <code>${validation.realAssetBalance.toFixed(8)}</code>
   • Mínimo Kraken: <code>${validation.orderMin}</code>

ℹ️ No se puede cerrar - usar "Eliminar huérfana" en UI
━━━━━━━━━━━━━━━━━━━`, "balance", "balance_exposure");
          }
        }
        
        return {
          success: false,
          error: validation.reason,
          lotId: positionLotId,
          isDust: validation.isDust,
        };
      }
      
      // Si hubo ajuste de cantidad, actualizar posición interna
      const sellAmountFinal = validation.sellAmountFinal;
      if (validation.needsPositionAdjust) {
        log(`[MANUAL_CLOSE] Ajustando posición ${pair} (${positionLotId}) de ${amount} a ${sellAmountFinal}`, "trading");
        position.amount = sellAmountFinal;
        this.openPositions.set(positionLotId, position);
        await this.savePositionToDB(pair, position);
      }
      
      // Recalcular PnL NETO con cantidad real y fees (usar fee dinámico del exchange activo)
      const grossPnlUsd = (currentPrice - entryPrice) * sellAmountFinal;
      const entryValueUsd = entryPrice * sellAmountFinal;
      const exitValueUsd = currentPrice * sellAmountFinal;
      const currentFeePct = getTakerFeePct();
      const entryFeeUsd = position.entryFee ?? (entryValueUsd * currentFeePct / 100);
      const exitFeeUsd = exitValueUsd * currentFeePct / 100;
      const actualPnlUsd = grossPnlUsd - entryFeeUsd - exitFeeUsd;
      const actualPnlPct = (actualPnlUsd / entryValueUsd) * 100;

      // PRODUCCIÓN: Ejecutar orden real de venta via exchange activo
      const order = await this.getTradingExchange().placeOrder({
        pair,
        type: "sell",
        ordertype: "market",
        volume: sellAmountFinal.toFixed(8),
      });

      // CRITICAL: Validate order success before continuing
      if ((order as any)?.success === false) {
        const errorMsg = (order as any)?.error || 'Unknown error';
        log(`[ORDER_FAILED] ${pair} SELL: ${errorMsg}`, "trading");
        await botLogger.error("ORDER_FAILED", `Failed to place sell order for ${pair}`, {
          pair,
          type: "sell",
          volume: sellAmountFinal.toFixed(8),
          error: errorMsg,
          exchange: (this.getTradingExchangeType() ?? "none")
        });
        return {
          success: false,
          error: errorMsg,
        };
      }

      const txid = Array.isArray((order as any).txid) ? (order as any).txid[0] : (order as any).txid;
      if (!txid || typeof txid !== "string") {
        return {
          success: false,
          error: "Orden enviada pero no se recibió txid de confirmación",
        };
      }

      // Actualizar memoria y DB (usar lotId para multi-lot)
      this.openPositions.delete(positionLotId);
      await storage.deleteOpenPositionByLotId(positionLotId);

      // Registrar el trade de cierre
      const tradeId = `MANUAL-${Date.now()}`;
      const exchange = (this.getTradingExchangeType() ?? "none");
      await storage.createTrade({
        tradeId,
        exchange,
        pair,
        type: "sell",
        price: currentPrice.toString(),
        amount: sellAmountFinal.toFixed(8),
        status: "filled",
        krakenOrderId: exchange === 'kraken' ? txid : undefined,
        entryPrice: entryPrice.toString(),
        realizedPnlUsd: actualPnlUsd.toString(),
        realizedPnlPct: actualPnlPct.toString(),
        executedAt: new Date(),
      });

      // Notificar por Telegram
      if (this.telegramService.isInitialized()) {
        await this.telegramService.sendSellAlert({
          pair: pair,
          exchange: exchange,
          price: currentPrice.toFixed(2),
          amount: sellAmountFinal.toFixed(8),
          total: (currentPrice * sellAmountFinal).toFixed(2),
          orderId: txid,
          lotId: positionLotId,
          mode: this.dryRunMode ? "DRY_RUN" : "LIVE",
          exitType: "MANUAL",
          status: "COMPLETED",
          trigger: "Cierre Manual",
          pnlUsd: actualPnlUsd,
          pnlPct: actualPnlPct,
          feeUsd: entryFeeUsd + exitFeeUsd,
          netPnlUsd: actualPnlUsd,
          openedAt: position.openedAt ? new Date(position.openedAt) : undefined,
          entryPrice: entryPrice,
        });
      }

      log(`[MANUAL_CLOSE] Cierre exitoso ${pair} (${positionLotId}) - Order: ${txid}, PnL: $${actualPnlUsd.toFixed(2)}`, "trading");

      return {
        success: true,
        orderId: txid,
        pnlUsd: actualPnlUsd,
        pnlPct: actualPnlPct,
        dryRun: false,
        lotId: positionLotId,
      };

    } catch (error: any) {
      log(`[MANUAL_CLOSE] Error al cerrar ${pair}: ${error.message}`, "trading");
      return {
        success: false,
        error: error.message,
      };
    }
  }

  getOpenPositions(): Map<string, { amount: number; entryPrice: number }> {
    return this.openPositions;
  }

  // === DIAGNÓSTICO: Obtener resultados del scan con razones en español ===
  async getScanDiagnostic(): Promise<{
    pairs: Array<{
      pair: string;
      signal: string;
      razon: string;
      cooldownSec?: number;
      exposureAvailable?: number;
      hasPosition: boolean;
      positionUsd?: number;
      regime?: string;
      regimeReason?: string;
      requiredSignals?: number;
    }>;
    positionMode: string;
    usdBalance: number;
    totalOpenPositions: number;
    lastScanAt: string | null;
    regimeDetectionEnabled: boolean;
  }> {
    const config = await storage.getBotConfig();
    const positionMode = config?.positionMode || "SINGLE";
    const regimeDetectionEnabled = config?.regimeDetectionEnabled ?? false;
    
    // Mapeo de razones a español (según documento SMART_GUARD)
    const reasonTranslations: Record<string, string> = {
      "PAIR_COOLDOWN": "En enfriamiento - esperando reintentos",
      "SINGLE_MODE_POSITION_EXISTS": "Ya hay posición abierta en este par",
      "SMART_GUARD_POSITION_EXISTS": "Ya hay posición abierta en este par",
      "SMART_GUARD_MAX_LOTS_REACHED": "Máximo de lotes abiertos alcanzado para este par",
      "STOPLOSS_COOLDOWN": "Enfriamiento post stop-loss activo",
      "SPREAD_TOO_HIGH": "Spread demasiado alto para operar",
      "POSITION_TOO_LARGE": "Posición existente demasiado grande",
      "INSUFFICIENT_FUNDS": "Fondos USD insuficientes",
      "LOW_PROFITABILITY": "Take-profit menor que comisiones",
      "EXPOSURE_ZERO": "Sin exposición disponible",
      "VOLUME_BELOW_MINIMUM": "Volumen calculado < mínimo Kraken",
      "SG_MIN_ENTRY_NOT_MET": "Mínimo por operación no alcanzado (tiene saldo, pero tamaño quedó por debajo)",
      "SG_REDUCED_ENTRY": "Saldo por debajo del mínimo — entro con lo disponible",
      "MIN_ORDER_ABSOLUTE": "Por debajo del mínimo absoluto ($20) — mínimo exchange no alcanzado",
      "MIN_ORDER_USD": "SKIP - Mínimo por orden no alcanzado (allowUnderMin=OFF)",
      "NO_POSITION": "Sin posición para vender",
      "AI_FILTER_REJECTED": "Señal rechazada por filtro IA",
      "Sin señal": "Sin señal de trading activa",
    };

    const pairs: Array<{
      pair: string;
      signal: string;
      razon: string;
      cooldownSec?: number;
      exposureAvailable?: number;
      hasPosition: boolean;
      positionUsd?: number;
      regime?: string;
      regimeReason?: string;
      requiredSignals?: number;
    }> = [];

    // Helper: buscar posiciones por par (openPositions usa lotId como clave, no pair)
    const getPositionsForPair = (targetPair: string): OpenPosition[] => {
      const positions: OpenPosition[] = [];
      this.openPositions.forEach((pos) => {
        if (pos.pair === targetPair && pos.amount > 0) {
          positions.push(pos);
        }
      });
      return positions;
    };

    // Si hay datos de escaneo, usar esos
    if (this.lastScanResults.size > 0) {
      for (const [pair, result] of this.lastScanResults.entries()) {
        const pairPositions = getPositionsForPair(pair);
        const hasPosition = pairPositions.length > 0;
        const totalPositionUsd = pairPositions.reduce((sum, p) => sum + (p.amount * p.entryPrice), 0);
        
        // Traducir la razón
        let razon = result.reason;
        for (const [key, value] of Object.entries(reasonTranslations)) {
          if (razon.includes(key) || razon === key) {
            razon = value;
            break;
          }
        }

        // Obtener cooldown si no viene en el resultado
        const cooldownSec = result.cooldownSec ?? this.getCooldownRemainingSec(pair);

        // Obtener régimen si está habilitado
        let regime: string | undefined;
        let regimeReason: string | undefined;
        let requiredSignals: number | undefined;
        
        if (regimeDetectionEnabled) {
          try {
            const regimeAnalysis = await this.getMarketRegimeWithCache(pair);
            regime = regimeAnalysis.regime;
            regimeReason = regimeAnalysis.reason;
            requiredSignals = this.getRegimeMinSignals(regimeAnalysis.regime, 5);
          } catch (err) {
            regime = "ERROR";
            regimeReason = "Error obteniendo régimen";
          }
        }

        pairs.push({
          pair,
          signal: result.signal,
          razon,
          cooldownSec: cooldownSec !== undefined && cooldownSec > 0 ? cooldownSec : undefined,
          exposureAvailable: result.exposureAvailable,
          hasPosition,
          positionUsd: hasPosition ? totalPositionUsd : undefined,
          regime,
          regimeReason,
          requiredSignals,
        });
      }
    } else {
      // Si no hay datos de escaneo, mostrar pares activos con info básica
      const activePairs = config?.activePairs || [];
      for (const pair of activePairs) {
        const pairPositions = getPositionsForPair(pair);
        const hasPosition = pairPositions.length > 0;
        const totalPositionUsd = pairPositions.reduce((sum, p) => sum + (p.amount * p.entryPrice), 0);
        const exposure = this.getAvailableExposure(pair, config, this.currentUsdBalance);
        
        // Determinar razón basada en el estado real
        let razon = "Bot inactivo - actívalo para escanear";
        if (this.isRunning) {
          if (this.lastScanTime > 0) {
            razon = "Sin señal activa";
          } else {
            razon = "Esperando primer escaneo...";
          }
        }
        
        const cooldownSec = this.getCooldownRemainingSec(pair);
        
        // Obtener régimen si está habilitado (mismo que rama principal)
        let regime: string | undefined;
        let regimeReason: string | undefined;
        let requiredSignals: number | undefined;
        
        if (regimeDetectionEnabled) {
          try {
            const regimeAnalysis = await this.getMarketRegimeWithCache(pair);
            regime = regimeAnalysis.regime;
            regimeReason = regimeAnalysis.reason;
            requiredSignals = this.getRegimeMinSignals(regimeAnalysis.regime, 5);
          } catch (err) {
            regime = "ERROR";
            regimeReason = "Error obteniendo régimen";
          }
        }
        
        pairs.push({
          pair,
          signal: "NONE",
          razon,
          cooldownSec: cooldownSec !== undefined && cooldownSec > 0 ? cooldownSec : undefined,
          exposureAvailable: exposure.maxAllowed,
          hasPosition,
          positionUsd: hasPosition ? totalPositionUsd : undefined,
          regime,
          regimeReason,
          requiredSignals,
        });
      }
    }

    return {
      pairs,
      positionMode,
      usdBalance: this.currentUsdBalance,
      totalOpenPositions: this.openPositions.size,
      lastScanAt: this.lastScanTime > 0 ? new Date(this.lastScanTime).toISOString() : null,
      regimeDetectionEnabled,
    };
  }

  // === MARKET METRICS GATE ===
  // Punto único de integración: evalúa métricas de mercado antes de executeTrade BUY.
  // Retorna: { blocked: boolean; adjustedVolume: number }
  // Nunca lanza excepción: si falla → passthrough (no bloquea).
  private async applyMarketMetricsGate(params: {
    pair: string;
    side: "buy" | "sell";
    tradeVolume: number;
    tradeAmountUSD: number;
    strategyId?: string;
    regime?: string | null;
    signalsCount?: number;
  }): Promise<{ blocked: boolean; adjustedVolume: number }> {
    try {
      const config = await marketMetricsService.getConfig();

      // Passthrough si módulo desactivado
      if (!config.enabled) {
        return { blocked: false, adjustedVolume: params.tradeVolume };
      }

      const { metrics, stalenessMs, metricMeta } = await marketMetricsService.getLatestMetrics(config);

      const decision = marketMetricsEngine.evaluate(
        {
          pair: params.pair,
          side: params.side,
          regime: params.regime,
          strategyId: params.strategyId,
          signalsCount: params.signalsCount,
          tradeAmountUSD: params.tradeAmountUSD,
        },
        metrics,
        config,
        stalenessMs,
        metricMeta
      );
      marketMetricsService.recordEvaluationInvocation();

      // Persistir evaluación en DB (no bloqueante)
      storage.saveMarketMetricEvaluation({
        pair: params.pair,
        side: params.side,
        enabled: decision.enabled,
        score: decision.score,
        riskLevel: decision.riskLevel,
        bias: decision.bias,
        action: decision.action,
        mode: decision.mode,
        reasons: decision.reasons,
        snapshot: {
          metrics,
          adjustments: decision.adjustments,
          scoreBreakdown: decision.details.scoreBreakdown,
        },
      }).then(() => marketMetricsService.recordEvaluationPersisted())
        .catch((e: any) => log(`[MM_GATE] saveEvaluation error: ${e?.message ?? e}`, "trading"));

      // Actualizar trace con resultado de métricas
      this.updatePairTrace(params.pair, {
        blockReasonCode: decision.action === "BLOQUEAR" ? "MARKET_METRICS_BLOCK" : undefined,
        blockDetails: decision.action !== "PERMITIR" ? {
          metricsAction: decision.action,
          metricsScore: decision.score,
          metricsRisk: decision.riskLevel,
          metricsBias: decision.bias,
          metricsReasons: decision.reasons,
          metricsMode: decision.mode,
        } : undefined,
      } as any);

      // En modo observación: loguear pero nunca bloquear
      if (decision.mode === "observacion") {
        if (decision.action !== "PERMITIR") {
          log(
            `[MM_GATE] ${params.pair} OBSERVACIÓN: action=${decision.action} risk=${decision.riskLevel} score=${decision.score} — no bloquea (modo observación)`,
            "trading"
          );
        }
        return { blocked: false, adjustedVolume: params.tradeVolume };
      }

      // Modo activo: aplicar decisión
      if (decision.action === "BLOQUEAR") {
        const reasonsText = decision.reasons.slice(0, 2).join("; ");
        log(
          `[MM_GATE] ${params.pair} BUY BLOQUEADO por métricas: risk=${decision.riskLevel} score=${decision.score} — ${reasonsText}`,
          "trading"
        );
        await botLogger.info("TRADE_SKIPPED", `BUY bloqueado por métricas de mercado`, {
          pair: params.pair,
          signal: "BUY",
          reason: "MARKET_METRICS_BLOCK",
          metricsScore: decision.score,
          metricsRisk: decision.riskLevel,
          metricsBias: decision.bias,
          metricsReasons: decision.reasons,
        });
        this.updatePairTrace(params.pair, {
          smartGuardDecision: "BLOCK",
          finalSignal: "NONE",
          finalReason: `Métricas de mercado: ${decision.riskLevel} — ${decision.reasons[0] ?? "riesgo elevado"}`,
        });

        // Alerta Telegram en castellano natural
        if (this.telegramService.isInitialized()) {
          const reasonsMsg = decision.reasons.slice(0, 2).join("\n• ");
          const msg = `⚠️ <b>BUY bloqueado — Riesgo de mercado</b>\n\nPar: <b>${params.pair}</b>\nRiesgo: <b>${decision.riskLevel}</b> (score ${decision.score})\nSesgado: ${decision.bias}\n\n• ${reasonsMsg}\n\n<i>Módulo: Métricas de Mercado</i>`;
          this.telegramService.sendAlertWithSubtype(msg, "trades", "trade_spread_rejected").catch((e: any) =>
            log(`[MM_GATE] telegram error: ${e?.message ?? e}`, "trading")
          );
        }

        return { blocked: true, adjustedVolume: params.tradeVolume };
      }

      if (decision.action === "AJUSTAR") {
        const mult = decision.adjustments?.sizeMultiplier ?? 0.7;
        const adjustedVolume = params.tradeVolume * mult;
        const reasonsText = decision.reasons[0] ?? "condiciones moderadas";
        log(
          `[MM_GATE] ${params.pair} BUY AJUSTADO: volumen ${params.tradeVolume.toFixed(8)} → ${adjustedVolume.toFixed(8)} (×${mult}) — ${reasonsText}`,
          "trading"
        );
        await botLogger.info("TRADE_ADJUSTED", `BUY ajustado por métricas de mercado`, {
          pair: params.pair,
          originalVolume: params.tradeVolume,
          adjustedVolume,
          sizeMultiplier: mult,
          metricsScore: decision.score,
          metricsRisk: decision.riskLevel,
          metricsReasons: decision.reasons,
        });
        return { blocked: false, adjustedVolume };
      }

      // PERMITIR: passthrough sin cambios
      return { blocked: false, adjustedVolume: params.tradeVolume };
    } catch (gateErr: any) {
      // Fail-safe: cualquier error en el gate → passthrough, nunca bloquea
      log(`[MM_GATE] Error (fail-safe passthrough): ${gateErr?.message ?? gateErr}`, "trading");
      return { blocked: false, adjustedVolume: params.tradeVolume };
    }
  }
}
