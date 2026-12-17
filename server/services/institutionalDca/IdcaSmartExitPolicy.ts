import type { InstitutionalDcaAssetConfigRow, InstitutionalDcaConfigRow, InstitutionalDcaCycle } from "@shared/schema";
import type { MarketContext } from "./IdcaMarketContextService";
import { computeATRPct, computeDynamicTrailing, computeEMA, type TimestampedCandle } from "./IdcaSmartLayer";
import { SmartExitEngine, type SmartExitMarketData, type SmartExitPosition } from "../SmartExitEngine";
import type { OHLCCandle } from "../indicators";

export type IdcaExitPolicyVersion = "legacy" | "idca_exit_v4_candidate";

export interface IdcaSmartExitEngineConfig {
  exitScoreThresholdBase?: number;
  regimeThresholds?: { TREND?: number; CHOP?: number; VOLATILE?: number };
  confirmationCycles?: number;
  minPositionAgeSec?: number;
  feeBandPct?: number;
  minPnlLossPct?: number;
  extraLossThresholdPenalty?: number;
  stagnationMinutes?: number;
  stagnationMinPnlPct?: number;
  signals?: {
    emaReversal?: boolean;
    macdReversal?: boolean;
    volumeDrop?: boolean;
    mtfAlignmentLoss?: boolean;
    orderbookImbalance?: boolean;
    exchangeFlows?: boolean;
    entrySignalDeterioration?: boolean;
    stagnationExit?: boolean;
    marketRegimeAdjustment?: boolean;
  };
}

export interface IdcaExitPolicyConfig {
  enabled?: boolean;
  version?: string;
  // SMART EXIT — real SmartExitEngine core (score + regime + confirmations + fee-band).
  // Executable only when smartExitEnabled===true AND an explicit smartExit config
  // provides confirmationCycles, feeBandPct and (exitScoreThresholdBase or regimeThresholds).
  smartExitEnabled?: boolean;
  smartExit?: IdcaSmartExitEngineConfig;
  // Advisory evidence only — never authorizes an exit by itself.
  momentumExitEnabled?: boolean;
  momentumLookback?: number;
  marketStructureExitEnabled?: boolean;
  structureLookback?: number;
  // Discretionary protective variants — executable only when enabled===true AND
  // their explicit economic parameters are present and valid. Otherwise advisory.
  orderFlowExitEnabled?: boolean;
  profitLockEnabled?: boolean;
  profitLockStartPct?: number;
  profitLockLockPct?: number;
  chandelierEnabled?: boolean;
  chandelierLookback?: number;
  chandelierAtrMult?: number;
  adaptiveTrailingEnabled?: boolean;
  trailingAtrMinPct?: number;
  trailingAtrMaxPct?: number;
}

export interface ResolvedIdcaExitPolicy {
  requested: IdcaExitPolicyConfig;
  version: IdcaExitPolicyVersion;
  effective: "legacy" | "candidate";
  mode: string;
  reasons: string[];
}

export interface IdcaCandidateExitInput {
  cycle: InstitutionalDcaCycle;
  assetConfig: InstitutionalDcaAssetConfigRow;
  globalConfig: InstitutionalDcaConfigRow;
  currentPrice: number;
  context: MarketContext;
  candles?: TimestampedCandle[];
  nowMs?: number;
  /** Durable protective floor checkpoint (contract A): applied only when its
   * economicKey AND configFingerprint match the current cycle/config exactly. */
  durableFloor?: { floor: number; economicKey: string; configFingerprint: string; recordedAt?: string };
  /** Durable storage read/write failed — new discretionary decisions fail
   * closed; already-armed hard protection is never blocked. */
  durableUncertain?: boolean;
}

export interface IdcaCandidateExitDecision {
  shouldExit: boolean;
  exitType: "trailing" | "take_profit" | "break_even" | "smart_exit";
  exitPrice: number;
  exitReason: string;
  urgency: "low" | "medium" | "high";
  triggeredBy: string;
  diagnostics: Record<string, unknown>;
}

const EXIT_POLICY_VERSION = "idca_exit_v4_candidate";
const CANDIDATE_MODE = "simulation";
const CANDLE_INTERVAL_MS = 3_600_000;
const CANDLE_MAX_AGE_MS = 2 * CANDLE_INTERVAL_MS;
const MIN_DISCRETIONARY_CANDLES = 30; // SmartExitEngine needs >=26 for MACD, >=30 for regime

// Dedicated SmartExitEngine instance for the IDCA candidate policy only.
// Its confirmation map is keyed by the FULL scope
// "idca:{pair}:{cycleId}:{mode}:{version}" — never shared with other engines,
// pairs, modes or policy versions. In-memory state is fail-closed: a restart
// resets confirmations (safe, non-enabling).
const idcaSmartExitEngine = new SmartExitEngine();
const lastObservationMs = new Map<string, number>();
// Highest protective floor seen per scoped key, bound to the full economic
// state (avgEntry|qty|buyCount|costBasis) and the exact policy fingerprint.
// Monotonic only while BOTH match; a new buy or a config change starts a new
// state — stale floors are never dragged across variants (contract A/B).
const protectiveFloorMemory = new Map<string, { economicKey: string; configFingerprint: string; floor: number }>();
// Last per-pair decision diagnostics — the real readback source for the
// /config/effective endpoint (contract D). In-memory only; when absent the
// endpoint must report diagnostics as unavailable, never fabricate them.
const lastCandidateDiagnostics = new Map<string, Record<string, unknown>>();

export function getIdcaCandidateLastDiagnostics(pair: string): Record<string, unknown> | undefined {
  return lastCandidateDiagnostics.get(pair);
}

/** Test/process-reset hook: clears ALL in-memory candidate state (floors,
 * observations, confirmations, diagnostics). Mirrors a cold process restart. */
export function resetIdcaCandidateExitState(): void {
  lastObservationMs.clear();
  protectiveFloorMemory.clear();
  lastCandidateDiagnostics.clear();
}

function stableStringify(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).sort().map(k => `${JSON.stringify(k)}:${stableStringify(o[k])}`).join(",")}}`;
}

function num(v: unknown, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function optNum(v: unknown): number | null {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function plain(v: unknown): Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
}

export interface CandidateCandleQuality {
  sufficient: boolean;
  count: number;
  droppedInvalid: number;
  duplicateDropped: number;
  gapCount: number;
  staleMinutes: number | null;
  reason?: string;
  dataAsOf?: string;
}

/**
 * Quality gate for candidate candles: validates OHLC consistency, deduplicates by
 * timestamp, keeps only closed 1h candles, measures staleness and gaps.
 * Freshness contract mirrors assessExitCandles (closed candle, max 2 intervals old).
 */
export function assessCandidateCandles(
  rawCandles: TimestampedCandle[] | undefined,
  nowMs: number
): { candles: TimestampedCandle[]; quality: CandidateCandleQuality } {
  const seen = new Set<number>();
  let droppedInvalid = 0;
  let duplicateDropped = 0;
  const valid = (rawCandles ?? [])
    .filter(c => {
      const open = c.open ?? c.close;
      const ohlcOk = Number.isFinite(open) && Number.isFinite(c.high) && Number.isFinite(c.low) && Number.isFinite(c.close)
        && c.high >= c.low && c.high >= open && c.high >= c.close && c.low <= open && c.low <= c.close
        && (c.volume === undefined || (Number.isFinite(c.volume) && c.volume >= 0));
      if (!ohlcOk) { droppedInvalid++; return false; }
      if (seen.has(c.time)) { duplicateDropped++; return false; }
      seen.add(c.time);
      return true;
    })
    .sort((a, b) => a.time - b.time)
    .filter(c => c.time + CANDLE_INTERVAL_MS <= nowMs); // closed only

  let gapCount = 0;
  for (let i = 1; i < valid.length; i++) {
    if (valid[i].time - valid[i - 1].time > CANDLE_INTERVAL_MS * 1.5) gapCount++;
  }
  const last = valid[valid.length - 1];
  const staleMinutes = last ? (nowMs - (last.time + CANDLE_INTERVAL_MS)) / 60_000 : null;
  let reason: string | undefined;
  if (valid.length < MIN_DISCRETIONARY_CANDLES) reason = "insufficient_candles";
  else if (staleMinutes !== null && staleMinutes * 60_000 > CANDLE_MAX_AGE_MS) reason = "stale_candles";
  else if (gapCount > 0) reason = "candle_gaps";
  const sufficient = reason === undefined;
  return {
    candles: valid,
    quality: {
      sufficient,
      count: valid.length,
      droppedInvalid,
      duplicateDropped,
      gapCount,
      staleMinutes: staleMinutes !== null ? Math.round(staleMinutes * 10) / 10 : null,
      reason,
      dataAsOf: last ? new Date(last.time + CANDLE_INTERVAL_MS).toISOString() : undefined,
    },
  };
}

export function resolveIdcaExitPolicy(globalConfig: InstitutionalDcaConfigRow, mode: string): ResolvedIdcaExitPolicy {
  const requested = plain(plain(globalConfig.entryUiJson).exitPolicy) as IdcaExitPolicyConfig;
  const reasons: string[] = [];
  const wantsCandidate = requested.version === EXIT_POLICY_VERSION && requested.enabled === true;
  if (!wantsCandidate) reasons.push("candidate_not_requested");
  if (mode !== CANDIDATE_MODE) reasons.push("candidate_only_simulation");
  if (requested.orderFlowExitEnabled === true) reasons.push("order_flow_reliable_source_unavailable");
  return {
    requested,
    version: wantsCandidate ? EXIT_POLICY_VERSION : "legacy",
    effective: wantsCandidate && mode === CANDIDATE_MODE ? "candidate" : "legacy",
    mode,
    reasons,
  };
}

export function isIdcaCandidatePolicyActive(globalConfig: InstitutionalDcaConfigRow, mode: string): boolean {
  return resolveIdcaExitPolicy(globalConfig, mode).effective === "candidate";
}

function finiteInt(v: unknown, min: number, max: number): number | null {
  const n = Number(v);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
}

function finiteRange(v: unknown, min: number, max: number): number | null {
  const n = Number(v);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
}

function smartExitConfigOk(cfg: IdcaSmartExitEngineConfig | undefined): boolean {
  if (!cfg) return false;
  // Contract C: EVERY decision-affecting parameter must be explicit — the engine
  // getConfig() fills general defaults, but a partial contract may not decide.
  // Threshold 0 / absent contributions never authorize a sell.
  const thresholdOk = cfg.exitScoreThresholdBase !== undefined
    && finiteRange(cfg.exitScoreThresholdBase, Number.MIN_VALUE, 100) !== null
    && (cfg.exitScoreThresholdBase as number) > 0;
  const regimeOk = cfg.regimeThresholds !== undefined
    && finiteRange(cfg.regimeThresholds.TREND, 0.000001, 100) !== null
    && finiteRange(cfg.regimeThresholds.CHOP, 0.000001, 100) !== null
    && finiteRange(cfg.regimeThresholds.VOLATILE, 0.000001, 100) !== null;
  const confirmOk = finiteInt(cfg.confirmationCycles, 1, 50) !== null;
  const feeOk = finiteRange(cfg.feeBandPct, 0, 10) !== null;
  const ageOk = cfg.minPositionAgeSec !== undefined
    && finiteRange(cfg.minPositionAgeSec, 0, Number.MAX_SAFE_INTEGER) !== null;
  return thresholdOk && regimeOk && confirmOk && feeOk && ageOk;
}

function advisory(
  triggeredBy: string,
  currentPrice: number,
  diagnostics: Record<string, unknown>
): IdcaCandidateExitDecision {
  return { shouldExit: false, exitType: "smart_exit", exitPrice: currentPrice, exitReason: "IDCA candidate diagnostics only", urgency: "low", triggeredBy, diagnostics };
}

export function evaluateIdcaCandidateExit(input: IdcaCandidateExitInput): IdcaCandidateExitDecision | null {
  const { cycle, assetConfig, currentPrice, context } = input;
  // Full isolation scope: engine instance + pair + cycle + mode + policy version.
  const cycleKey = `idca:${cycle.pair}:${cycle.id}:${cycle.mode}:${EXIT_POLICY_VERSION}`;
  const policy = resolveIdcaExitPolicy(input.globalConfig, cycle.mode);
  if (policy.effective !== "candidate") {
    // Policy OFF / legacy: pending candidate confirmations are reset safely —
    // a later re-enable must start from zero, never inherit stale progress.
    idcaSmartExitEngine.resetConfirmation(cycleKey);
    lastObservationMs.delete(cycleKey);
    protectiveFloorMemory.delete(cycleKey);
    return null;
  }

  const avgEntry = num(cycle.avgEntryPrice, 0);
  if (avgEntry <= 0 || currentPrice <= 0) return null;
  const requested = policy.requested;
  const nowMs = input.nowMs ?? Date.now();
  // Economic identity: cost basis, quantity, buy count and cost total — a safety
  // buy / partial / fee change starts a NEW protection+confirmation state.
  const economicKey = `${avgEntry}|${num(cycle.totalQuantity, 0)}|${num(cycle.buyCount, 0)}|${num((cycle as any).totalCostBasisUsd ?? (cycle as any).capitalUsedUsd, 0)}`;
  const configFingerprint = stableStringify(requested);

  const { candles, quality } = assessCandidateCandles(input.candles, nowMs);
  const closes = candles.map(c => c.close);
  const pnlPct = ((currentPrice - avgEntry) / avgEntry) * 100;
  const netBeBufferPct = num(assetConfig.beNetBufferPct, 0.3);
  // Estimated net break-even (fees/spread band). The realized net stop is the
  // durable protectionStopPrice persisted when protection was armed.
  const estimatedNetBreakEvenPrice = avgEntry * (1 + netBeBufferPct / 100);
  const diagnostics: Record<string, unknown> = {
    policyVersion: policy.version,
    requestedPolicy: requested,
    effectivePolicy: policy.effective,
    policyReasons: policy.reasons,
    estimatedNetBreakEvenPrice,
    pnlPct,
    dataQuality: quality,
    orderFlowStatus: requested.orderFlowExitEnabled ? "unavailable_reliable_source" : "disabled",
    avgEntryPrice: avgEntry,
  };

  // ─── Peak (post-entry highs only — never the pre-entry anchor) ───────────
  const durableHigh = num(cycle.highestPriceAfterTp, 0);
  const peakPrice = Math.max(durableHigh, currentPrice);
  const peakPnlPct = peakPrice > 0 ? ((peakPrice - avgEntry) / avgEntry) * 100 : 0;
  const atrPct = candles.length >= 15 ? computeATRPct(candles.slice(-15), 14) : context.atrPct;
  const baseTrailingPct = num(assetConfig.trailingMarginPct, 1.5);
  const trailingActivationPct = num(assetConfig.trailingActivationPct, 3.5);
  const trailingArmed = peakPnlPct >= trailingActivationPct || !!cycle.trailingActiveAt;

  // ─── Consolidated protective floors (BE / adaptive trailing / Chandelier /
  //     profit lock) — explicit params required; missing → advisory, never
  //     invented economics. ────────────────────────────────────────────────
  const floors: { name: string; price: number }[] = [];
  const advisoryNotes: string[] = [];

  const beArmed = !!cycle.protectionArmedAt || pnlPct >= num(assetConfig.protectionActivationPct, 1);
  if (assetConfig.breakevenEnabled !== false && beArmed) {
    const durableStop = optNum(cycle.protectionStopPrice);
    floors.push({ name: "candidate_net_break_even", price: durableStop ?? estimatedNetBreakEvenPrice });
  }

  let adaptiveStop = 0;
  if (requested.adaptiveTrailingEnabled === true) {
    const lo = finiteRange(requested.trailingAtrMinPct, 0.01, 50);
    const hi = finiteRange(requested.trailingAtrMaxPct, 0.01, 50);
    if (lo === null || hi === null || lo >= hi) {
      advisoryNotes.push("adaptive_trailing_missing_params");
    } else {
      const pct = atrPct != null && Number.isFinite(atrPct)
        ? computeDynamicTrailing({ atrPct, baseTrailingPct, minTrailingPct: lo, maxTrailingPct: hi })
        : baseTrailingPct;
      adaptiveStop = trailingArmed && peakPrice > 0 ? peakPrice * (1 - pct / 100) : 0;
      diagnostics.adaptiveTrailingPct = pct;
      diagnostics.adaptiveTrailingStop = adaptiveStop || null;
      if (adaptiveStop > 0) floors.push({ name: "candidate_adaptive_trailing", price: adaptiveStop });
    }
  }

  let chandelierStop = 0;
  if (requested.chandelierEnabled === true) {
    const lookback = finiteInt(requested.chandelierLookback, 5, 120);
    const mult = finiteRange(requested.chandelierAtrMult, 0.5, 20);
    if (lookback === null || mult === null) {
      advisoryNotes.push("chandelier_missing_params");
    } else if (trailingArmed && atrPct != null && candles.length >= lookback) {
      const highs = candles.slice(-lookback).map(c => c.high);
      chandelierStop = Math.max(...highs) - ((atrPct / 100) * currentPrice) * mult;
      diagnostics.chandelierStop = chandelierStop;
      if (chandelierStop > 0) floors.push({ name: "candidate_chandelier_exit", price: chandelierStop });
    } else {
      diagnostics.chandelierStop = null;
    }
  }

  let profitLockPrice = 0;
  if (requested.profitLockEnabled === true) {
    const startPct = finiteRange(requested.profitLockStartPct, 0, 100);
    const lockPct = finiteRange(requested.profitLockLockPct, 0.01, 100);
    if (startPct === null || lockPct === null) {
      advisoryNotes.push("profit_lock_missing_params");
    } else if (peakPnlPct >= startPct) {
      const protectedPnlPct = Math.max(0, peakPnlPct * (lockPct / 100));
      profitLockPrice = Math.max(estimatedNetBreakEvenPrice, avgEntry * (1 + protectedPnlPct / 100));
      diagnostics.profitLockPrice = profitLockPrice;
      floors.push({ name: "candidate_profit_lock", price: profitLockPrice });
    }
  }

  // Monotonic protective floor bound to the FULL economic identity AND the
  // policy fingerprint. A new buy (economic key change) or a config/variant
  // change starts a fresh state — stale floors never cross those boundaries.
  const mem = protectiveFloorMemory.get(cycleKey);
  const sameEconomicState = mem !== undefined && mem.economicKey === economicKey && mem.configFingerprint === configFingerprint;
  let effectiveFloor = Math.max(0, ...floors.map(f => f.price));
  if (sameEconomicState) effectiveFloor = Math.max(mem!.floor, effectiveFloor);
  // State transition that invalidates confirmations: a pre-existing state whose
  // identity changed (new buy / config edit) resets SMART EXIT confirmations
  // safely — never an enabling event.
  if (mem !== undefined && !sameEconomicState) {
    idcaSmartExitEngine.resetConfirmation(cycleKey);
    lastObservationMs.delete(cycleKey);
  }
  // Durable floor restore (contract A): applies ONLY under identical economic
  // identity AND config fingerprint. Otherwise ignored with explicit reason —
  // a retired variant's floor must not authorize a new exit.
  const durable = input.durableFloor;
  let durableApplied = false;
  let durableReason = "no_checkpoint";
  if (durable && Number.isFinite(durable.floor) && durable.floor > 0) {
    if (durable.economicKey !== economicKey) durableReason = "economic_state_changed";
    else if (durable.configFingerprint !== configFingerprint) durableReason = "config_changed";
    else {
      durableReason = durable.floor > effectiveFloor ? "applied_durable_max" : "durable_below_current";
      durableApplied = durable.floor > effectiveFloor;
      effectiveFloor = Math.max(effectiveFloor, durable.floor);
    }
  }
  protectiveFloorMemory.set(cycleKey, { economicKey, configFingerprint, floor: effectiveFloor });
  diagnostics.economicKey = economicKey;
  diagnostics.effectiveProtectiveFloor = effectiveFloor || null;
  diagnostics.durableFloor = {
    applied: durableApplied,
    reason: durableReason,
    checkpointFloor: durable?.floor ?? null,
    recordedAt: durable?.recordedAt ?? null,
  };
  // Payload the manager persists as the next durable checkpoint (contract A).
  diagnostics.floorCheckpoint = { floor: effectiveFloor, economicKey, configFingerprint };
  diagnostics.activeFloors = floors.map(f => ({ name: f.name, price: f.price }));
  diagnostics.advisory = advisoryNotes;

  if (effectiveFloor > 0 && currentPrice <= effectiveFloor && (floors.length > 0 || durableApplied)) {
    const maxComputed = floors.length > 0 ? Math.max(...floors.map(f => f.price)) : 0;
    const dominant = durableApplied && durable!.floor >= maxComputed
      ? { name: "durable_protection_floor", price: effectiveFloor }
      : floors.length > 0
        ? floors.reduce((a, b) => (b.price >= a.price ? b : a))
        : { name: "durable_protection_floor", price: effectiveFloor };
    const isBe = dominant.name === "candidate_net_break_even";
    lastCandidateDiagnostics.set(cycle.pair, diagnostics);
    return {
      shouldExit: true,
      exitType: isBe ? "break_even" : "trailing",
      exitPrice: currentPrice,
      exitReason: `IDCA candidate protective floor (${dominant.name}) at ${dominant.price.toFixed(4)}`,
      urgency: isBe ? "medium" : "high",
      triggeredBy: dominant.name,
      diagnostics,
    };
  }

  // ─── Advisory evidence: momentum + market structure (never authorizes) ───
  if (requested.momentumExitEnabled === true) {
    const lookback = finiteInt(requested.momentumLookback, 3, 50);
    if (lookback === null || closes.length < lookback + 20) {
      advisoryNotes.push("momentum_unavailable");
    } else {
      const ema20 = computeEMA(closes, 20);
      const lastEma = ema20[ema20.length - 1];
      const priorClose = closes[closes.length - 2];
      const momentumPct = ((closes[closes.length - 1] - closes[closes.length - lookback]) / closes[closes.length - lookback]) * 100;
      diagnostics.momentumPct = momentumPct;
      diagnostics.momentumExit = closes[closes.length - 1] < lastEma && priorClose >= ema20[ema20.length - 2] && momentumPct < 0;
    }
  }
  if (requested.marketStructureExitEnabled === true) {
    const lookback = finiteInt(requested.structureLookback, 5, 120);
    if (lookback === null || closes.length <= lookback) {
      advisoryNotes.push("market_structure_unavailable");
    } else {
      const priorLow = Math.min(...closes.slice(-lookback - 1, -1));
      diagnostics.structureSupport = priorLow;
      diagnostics.structureExit = closes[closes.length - 1] < priorLow;
    }
  }

  // ─── SMART EXIT — real SmartExitEngine core: score, regime threshold,
  //     consecutive-candle confirmations and fee-band suppression. ──────────
  if (input.durableUncertain === true) {
    // Fail closed for discretionary exits while durable floor state is
    // unknown — confirmation progress is NOT advanced under uncertainty.
    idcaSmartExitEngine.resetConfirmation(cycleKey);
    diagnostics.smartExitStatus = "durable_state_uncertain";
    lastCandidateDiagnostics.set(cycle.pair, diagnostics);
    return advisory("candidate_advisory", currentPrice, diagnostics);
  }
  if (requested.smartExitEnabled === true) {
    // Contract C: invalid config or degraded data RESETS pending confirmations
    // (safe, non-enabling) — stale progress must never survive a discontinuity.
    if (!smartExitConfigOk(requested.smartExit)) {
      idcaSmartExitEngine.resetConfirmation(cycleKey);
      lastObservationMs.delete(cycleKey);
      diagnostics.smartExitStatus = "config_incomplete";
      lastCandidateDiagnostics.set(cycle.pair, diagnostics);
      return advisory("candidate_advisory", currentPrice, diagnostics);
    }
    if (!quality.sufficient) {
      idcaSmartExitEngine.resetConfirmation(cycleKey);
      lastObservationMs.delete(cycleKey);
      diagnostics.smartExitStatus = `insufficient_candle_quality:${quality.reason}`;
      lastCandidateDiagnostics.set(cycle.pair, diagnostics);
      return advisory("candidate_advisory", currentPrice, diagnostics);
    }
    // One confirmation per distinct STRICTLY-NEWER observation: only a newly
    // closed candle advances the engine. Same-tick repeats AND stale/older
    // series are rejected (strictly increasing causal chain).
    const lastCandleTime = candles[candles.length - 1].time;
    const prevObservation = lastObservationMs.get(cycleKey);
    if (prevObservation !== undefined && lastCandleTime <= prevObservation) {
      diagnostics.smartExitStatus = prevObservation === lastCandleTime ? "no_new_observation" : "stale_observation_rejected";
      diagnostics.smartExitConfirmation = idcaSmartExitEngine.getConfirmationState(cycleKey)?.consecutiveCycles ?? 0;
      lastCandidateDiagnostics.set(cycle.pair, diagnostics);
      return advisory("candidate_advisory", currentPrice, diagnostics);
    }
    lastObservationMs.set(cycleKey, lastCandleTime);

    const config = idcaSmartExitEngine.getConfig(plain(requested.smartExit));
    const position: SmartExitPosition = {
      lotId: cycleKey,
      pair: cycle.pair,
      entryPrice: avgEntry,
      amount: num(cycle.totalQuantity, 0),
      openedAt: new Date(cycle.startedAt).getTime(),
      entryMode: "idca_candidate",
      pnlPct,
      pnlUsd: (currentPrice - avgEntry) * num(cycle.totalQuantity, 0),
      isClosing: false,
    };
    const market: SmartExitMarketData = {
      pair: cycle.pair,
      currentPrice,
      priceHistory: candles.map(c => ({ price: c.close, timestamp: c.time, high: c.high, low: c.low, volume: c.volume ?? 0 })),
      candles: candles.map(c => ({ time: c.time, open: c.open ?? c.close, high: c.high, low: c.low, close: c.close, volume: c.volume ?? 0 })) as OHLCCandle[],
      // No MTF/orderbook/exchange-flow sources in the IDCA context — the engine
      // fail-closes those evaluators on absent data (never invented).
    };
    const decision = idcaSmartExitEngine.evaluate(position, market, config);
    diagnostics.smartExit = {
      score: decision.score,
      threshold: decision.threshold,
      regime: decision.regime,
      confirmationProgress: decision.confirmationProgress,
      confirmationRequired: decision.confirmationRequired,
      reasons: decision.reasons,
      contributions: decision.contributions,
      suppressedByFeeBand: decision.suppressedByFeeBand,
      positionAgeSec: decision.positionAgeSec,
    };
    // Contract C: a decision without contributions or at zero threshold can
    // never authorize a sell — even if the engine were to return one.
    if (decision.shouldExit && decision.contributions.length > 0 && decision.threshold > 0) {
      lastCandidateDiagnostics.set(cycle.pair, diagnostics);
      return {
        shouldExit: true,
        exitType: "smart_exit",
        exitPrice: currentPrice,
        exitReason: `IDCA SMART EXIT score=${decision.score}/${decision.threshold} regime=${decision.regime} confirmations=${decision.confirmationProgress}/${decision.confirmationRequired}`,
        urgency: "medium",
        triggeredBy: "candidate_smart_exit",
        diagnostics,
      };
    }
    diagnostics.smartExitStatus = decision.suppressedByFeeBand ? "suppressed_by_fee_band" : "confirmed_below_threshold";
    lastCandidateDiagnostics.set(cycle.pair, diagnostics);
    return advisory("candidate_advisory", currentPrice, diagnostics);
  }

  lastCandidateDiagnostics.set(cycle.pair, diagnostics);
  return advisory("candidate_advisory", currentPrice, diagnostics);
}
