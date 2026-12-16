import type { InstitutionalDcaAssetConfigRow, InstitutionalDcaConfigRow, InstitutionalDcaCycle } from "@shared/schema";
import type { MarketContext } from "./IdcaMarketContextService";
import { computeATRPct, computeDynamicTrailing, computeEMA, type TimestampedCandle } from "./IdcaSmartLayer";

export type IdcaExitPolicyVersion = "legacy" | "idca_exit_v4_candidate";

export interface IdcaExitPolicyConfig {
  enabled?: boolean;
  version?: string;
  smartExitEnabled?: boolean;
  momentumExitEnabled?: boolean;
  marketStructureExitEnabled?: boolean;
  orderFlowExitEnabled?: boolean;
  profitLockEnabled?: boolean;
  chandelierEnabled?: boolean;
  adaptiveTrailingEnabled?: boolean;
  profitLockStartPct?: number;
  profitLockLockPct?: number;
  momentumLookback?: number;
  structureLookback?: number;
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

function num(v: unknown, fallback: number): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function plain(v: unknown): Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
}

function sortedClosedCandles(candles: TimestampedCandle[] | undefined, nowMs: number): TimestampedCandle[] {
  return [...(candles ?? [])]
    .filter(c => Number.isFinite(c.close) && Number.isFinite(c.high) && Number.isFinite(c.low) && c.time + 3_600_000 <= nowMs)
    .sort((a, b) => a.time - b.time);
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

export function evaluateIdcaCandidateExit(input: IdcaCandidateExitInput): IdcaCandidateExitDecision | null {
  const { cycle, assetConfig, currentPrice, context } = input;
  const policy = resolveIdcaExitPolicy(input.globalConfig, cycle.mode);
  if (policy.effective !== "candidate") return null;

  const avgEntry = num(cycle.avgEntryPrice, 0);
  if (avgEntry <= 0 || currentPrice <= 0) return null;
  const requested = policy.requested;
  const nowMs = input.nowMs ?? Date.now();
  const candles = sortedClosedCandles(input.candles, nowMs);
  const closes = candles.map(c => c.close);
  const pnlPct = ((currentPrice - avgEntry) / avgEntry) * 100;
  const netBeBufferPct = num(assetConfig.beNetBufferPct, 0.3);
  const netBreakEvenPrice = avgEntry * (1 + netBeBufferPct / 100);
  const diagnostics: Record<string, unknown> = {
    policyVersion: policy.version,
    requestedPolicy: requested,
    effectivePolicy: policy.effective,
    policyReasons: policy.reasons,
    netBreakEvenPrice,
    pnlPct,
    candleCount: candles.length,
    orderFlowStatus: requested.orderFlowExitEnabled ? "unavailable_reliable_source" : "disabled",
  };

  const atrPct = candles.length >= 15 ? computeATRPct(candles.slice(-15), 14) : context.atrPct;
  const baseTrailingPct = num(assetConfig.trailingMarginPct, 1.5);
  const adaptiveTrailingPct = atrPct != null && Number.isFinite(atrPct)
    ? computeDynamicTrailing({ atrPct, baseTrailingPct, minTrailingPct: 0.3, maxTrailingPct: 8 })
    : baseTrailingPct;
  // Peak must reflect post-entry highs only — never the pre-entry anchor reference.
  const peakPrice = Math.max(num(cycle.highestPriceAfterTp, 0), currentPrice);
  const adaptiveStop = peakPrice > 0 ? peakPrice * (1 - adaptiveTrailingPct / 100) : 0;
  const chandelierStop = requested.chandelierEnabled !== false && candles.length >= 15 && atrPct != null
    ? Math.max(...candles.slice(-14).map(c => c.high)) - ((atrPct / 100) * currentPrice) * 3
    : 0;
  const trailingStop = Math.max(adaptiveStop, chandelierStop);
  diagnostics.adaptiveTrailingPct = adaptiveTrailingPct;
  diagnostics.adaptiveTrailingStop = adaptiveStop;
  diagnostics.chandelierStop = chandelierStop || null;
  diagnostics.effectiveTrailingStop = trailingStop || null;

  const profitLockStartPct = num(requested.profitLockStartPct, num(assetConfig.takeProfitPct, 4));
  const profitLockLockPct = num(requested.profitLockLockPct, 50);
  const peakPnlPct = peakPrice > 0 ? ((peakPrice - avgEntry) / avgEntry) * 100 : 0;
  const protectedPnlPct = Math.max(0, peakPnlPct * (profitLockLockPct / 100));
  const profitLockPrice = requested.profitLockEnabled === false || peakPnlPct < profitLockStartPct
    ? 0
    : Math.max(netBreakEvenPrice, avgEntry * (1 + protectedPnlPct / 100));
  diagnostics.profitLockPrice = profitLockPrice || null;

  const beArmed = !!cycle.protectionArmedAt ||
    pnlPct >= num(assetConfig.protectionActivationPct, 1);
  if (beArmed && currentPrice <= netBreakEvenPrice) {
    return { shouldExit: true, exitType: "break_even", exitPrice: currentPrice, exitReason: "IDCA candidate net break-even", urgency: "medium", triggeredBy: "candidate_net_break_even", diagnostics };
  }

  if (requested.adaptiveTrailingEnabled !== false && trailingStop > 0 && currentPrice <= trailingStop && peakPnlPct >= num(assetConfig.trailingActivationPct, 3.5)) {
    return { shouldExit: true, exitType: "trailing", exitPrice: currentPrice, exitReason: `IDCA adaptive trailing/Chandelier (${adaptiveTrailingPct.toFixed(2)}%)`, urgency: "high", triggeredBy: chandelierStop > adaptiveStop ? "candidate_chandelier_exit" : "candidate_adaptive_trailing", diagnostics };
  }

  if (profitLockPrice > 0 && currentPrice <= profitLockPrice) {
    return { shouldExit: true, exitType: "trailing", exitPrice: currentPrice, exitReason: `IDCA progressive profit lock (${profitLockLockPct}%)`, urgency: "high", triggeredBy: "candidate_profit_lock", diagnostics };
  }

  const momentumLookback = Math.max(3, Math.floor(num(requested.momentumLookback, 5)));
  let momentumExit = false;
  if (requested.momentumExitEnabled !== false && closes.length >= momentumLookback + 20) {
    const ema20 = computeEMA(closes, 20);
    const lastEma = ema20[ema20.length - 1];
    const priorClose = closes[closes.length - 2];
    const momentumPct = ((closes[closes.length - 1] - closes[closes.length - momentumLookback]) / closes[closes.length - momentumLookback]) * 100;
    momentumExit = closes[closes.length - 1] < lastEma && priorClose >= ema20[ema20.length - 2] && momentumPct < 0;
    diagnostics.momentumPct = momentumPct;
    diagnostics.momentumExit = momentumExit;
  }

  const structureLookback = Math.max(5, Math.floor(num(requested.structureLookback, 20)));
  let structureExit = false;
  if (requested.marketStructureExitEnabled !== false && closes.length > structureLookback) {
    const priorLow = Math.min(...closes.slice(-structureLookback - 1, -1));
    structureExit = closes[closes.length - 1] < priorLow;
    diagnostics.structureSupport = priorLow;
    diagnostics.structureExit = structureExit;
  }

  if (requested.smartExitEnabled === true && pnlPct > netBeBufferPct && (momentumExit || structureExit)) {
    return { shouldExit: true, exitType: "smart_exit", exitPrice: currentPrice, exitReason: `IDCA SMART EXIT: ${momentumExit ? "momentum" : ""}${momentumExit && structureExit ? "+" : ""}${structureExit ? "structure" : ""}`, urgency: "medium", triggeredBy: "candidate_smart_exit", diagnostics };
  }

  return { shouldExit: false, exitType: "smart_exit", exitPrice: currentPrice, exitReason: "IDCA candidate diagnostics only", urgency: "low", triggeredBy: "candidate_advisory", diagnostics };
}
