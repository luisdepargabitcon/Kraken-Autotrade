// ORION data — contratos de solo lectura del backend del bot.
// Ninguna ruta inventa datos: cada recurso declara su estado (ok/partial/stale/error/auth).
import { apiGet } from './core.js';

// Rutas de lectura auditadas del backend (ver contratos del servidor en PR #23).
export const R = {
  idcaStatus: '/orion/v1/idca/status',
  idcaCycles: '/orion/v1/idca/cycles',
  idcaPairContext: (pair) => `/orion/v1/idca/cycles`,
  marketTicker: (pair) => `/orion/v1/market/ticker/${encodeURIComponent(pair)}`,
  marketCandles: (pair, tf, limit) => `/orion/v1/market/candles/${encodeURIComponent(pair)}?timeframe=${tf}`,
  marketContext: (pair, tf, lookback) => `/orion/v1/market/context/${encodeURIComponent(pair)}?timeframe=${tf}${lookback ? `&lookback=${lookback}` : ''}`,
  fiscoSummary: '/orion/v1/fiscal/summary',
  fiscoOperations: (query = '') => `/orion/v1/fiscal/operations${query}`,
  fiscoLots: '/orion/v1/fiscal/lots',
  fiscoReports: (year = '') => `/orion/v1/fiscal/reports${year ? `?year=${encodeURIComponent(year)}` : ''}`,
  orionNotifications: '/orion/notifications',
  orionNotificationCount: '/orion/notifications/unread-count',
};

// Adaptadores defensivos: forma esperada → campos honestos; lo ausente queda ausente.
export function num(v) {
  if (v == null || v === '') return null; // null jamás se convierte en 0
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
export function asTs(v) {
  if (v == null) return null;
  const n = Number(v);
  const ms = Number.isFinite(n) ? (n > 1e12 ? n : n * 1000) : NaN;
  const d = Number.isFinite(ms) ? new Date(ms) : new Date(v);
  return isNaN(d) ? null : d.toISOString();
}

export function normCycle(raw) {
  if (!raw || typeof raw !== 'object') return null;
  return {
    id: raw.id ?? raw.cycleId ?? null,
    pair: raw.pair ?? null,
    status: raw.status ?? null,
    mode: raw.mode ?? null,
    startedAt: asTs(raw.startedAt ?? raw.started_at),
    closedAt: asTs(raw.closedAt ?? raw.closed_at),
    closeReason: raw.closeReason ?? raw.close_reason ?? null,
    buyCount: num(raw.buyCount ?? raw.buy_count),
    capitalUsedUsd: num(raw.capitalUsedUsd ?? raw.capital_used_usd),
    avgEntryPrice: num(raw.avgEntryPrice ?? raw.avg_entry_price),
    currentPrice: num(raw.currentPrice ?? raw.current_price),
    totalQuantity: num(raw.totalQuantity ?? raw.total_quantity),
    unrealizedPnlUsd: num(raw.unrealizedPnlUsd ?? raw.unrealized_pnl_usd),
    unrealizedPnlPct: num(raw.unrealizedPnlPct ?? raw.unrealized_pnl_pct),
    realizedPnlUsd: num(raw.realizedPnlUsd ?? raw.realized_pnl_usd),
    tpTargetPrice: num(raw.tpTargetPrice ?? raw.tp_target_price),
    tpTargetPct: num(raw.tpTargetPct ?? raw.tp_target_pct),
    nextBuyPrice: num(raw.nextBuyPrice ?? raw.next_buy_price),
    trailingPct: num(raw.trailingPct ?? raw.trailing_pct),
    marketScore: num(raw.marketScore ?? raw.market_score),
    highestPriceAfterTp: num(raw.highestPriceAfterTp ?? raw.highest_price_after_tp),
    maxDrawdownPct: num(raw.maxDrawdownPct ?? raw.max_drawdown_pct),
    favorableObservation: normObservation(raw.favorableObservation ?? raw.favorable_observation),
    adverseObservation: normObservation(raw.adverseObservation ?? raw.adverse_observation),
    entrySource: ['trailing_buy', 'normal', 'plus', 'recovery'].includes(raw.entrySource ?? raw.entry_source) ? (raw.entrySource ?? raw.entry_source) : null,
    entryContext: normEntryContext(raw.entryContext ?? raw.entry_context),
    exitContext: normExitContext(raw.exitContext ?? raw.exit_context),
    exitContextRole: raw.exitContextRole ?? raw.exit_context_role ?? null,
    closingContext: normExitContext(raw.closingContext ?? raw.closing_context),
    closingContextReason: raw.closingContextReason ?? raw.closing_context_reason ?? null,
    executions: Array.isArray(raw.executions) ? raw.executions.map(normExecution).filter(Boolean) : [],
    reasons: Array.isArray(raw.reasons) ? raw.reasons.map(normCycleReason).filter(Boolean) : [],
    plusCyclesCompleted: num(raw.plusCyclesCompleted ?? raw.plus_cycles_completed),
    lastBuyAt: asTs(raw.lastBuyAt ?? raw.last_buy_at),
  };
}

export function normObservation(raw) {
  if (!raw || typeof raw !== 'object' || raw.basis !== 'remaining_open_position_gross_estimate') return null;
  if (['pnlUsd', 'pnlPct', 'price', 'quantity', 'costBasisUsd', 'observedAt']
    .some(key => !['number', 'string'].includes(typeof raw[key]))) return null;
  const pnlUsd = num(raw.pnlUsd), pnlPct = num(raw.pnlPct), price = num(raw.price);
  const quantity = num(raw.quantity), costBasisUsd = num(raw.costBasisUsd), observedAt = asTs(raw.observedAt);
  if ([pnlUsd, pnlPct, price, quantity, costBasisUsd].some(v => v == null) || !observedAt
    || Date.parse(observedAt) <= 0 || price <= 0 || quantity <= 0 || costBasisUsd <= 0) return null;
  const estimatedPnl = price * quantity - costBasisUsd;
  const estimatedPct = estimatedPnl / costBasisUsd * 100;
  if (![estimatedPnl, estimatedPct].every(Number.isFinite)
    || Math.abs(pnlUsd - estimatedPnl) > 0.0001
    || Math.abs(pnlPct - estimatedPct) > 0.0001) return null;
  return {
    pnlUsd, pnlPct, price, quantity, costBasisUsd, observedAt, basis: raw.basis,
    source: typeof raw.source === 'string' ? raw.source : null,
    qualityStatus: typeof raw.qualityStatus === 'string' ? raw.qualityStatus : null,
  };
}

export function normEntryContext(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const score = num(raw.marketScore), volatility = num(raw.volatilityScore);
  const weeklyTrend = typeof raw.weeklyTrend === 'string' ? raw.weeklyTrend : null;
  const monthlyBias = typeof raw.monthlyBias === 'string' ? raw.monthlyBias : null;
  if (score == null && volatility == null && !weeklyTrend && !monthlyBias) return null;
  return { score, volatility, weeklyTrend, monthlyBias, capturedAt: asTs(raw.contextCapturedAt) };
}

export function normExitContext(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const qualityStatus = typeof raw.qualityStatus === 'string' ? raw.qualityStatus : null;
  if (!qualityStatus) return null;
  return {
    qualityStatus,
    reason: typeof raw.reason === 'string' ? raw.reason : null,
    vwapZone: typeof raw.vwapZone === 'string' ? raw.vwapZone : null,
    drawdownPct: num(raw.drawdownPct),
    atrPct: num(raw.atrPct),
    anchorSource: typeof raw.anchorSource === 'string' ? raw.anchorSource : null,
    anchorAgeHours: num(raw.anchorAgeHours),
    effectiveReferenceSource: typeof raw.effectiveReferenceSource === 'string' ? raw.effectiveReferenceSource : null,
    dataAsOf: asTs(raw.dataAsOf),
    candleIntervalMinutes: num(raw.candleIntervalMinutes),
    dataSource: typeof raw.dataSource === 'string' ? raw.dataSource : null,
    capturedAt: asTs(raw.capturedAt ?? raw.contextCapturedAt),
  };
}

const ENTRY_SOURCES = new Set(['trailing_buy', 'normal', 'plus', 'recovery']);
export function normExecution(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const entrySource = ENTRY_SOURCES.has(raw.entrySource ?? raw.entry_source) ? (raw.entrySource ?? raw.entry_source) : null;
  return {
    id: raw.id ?? null,
    orderType: raw.orderType ?? raw.order_type ?? null,
    side: raw.side ?? null,
    executionStatus: raw.executionStatus ?? raw.execution_status ?? null,
    price: num(raw.price),
    quantity: num(raw.quantity),
    executedQuantity: num(raw.executedQuantity ?? raw.executed_quantity),
    avgFillPrice: num(raw.avgFillPrice ?? raw.avg_fill_price),
    grossValueUsd: num(raw.grossValueUsd ?? raw.gross_value_usd),
    feesUsd: num(raw.feesUsd ?? raw.fees_usd),
    netValueUsd: num(raw.netValueUsd ?? raw.net_value_usd),
    grossBaseQty: num(raw.grossBaseQty ?? raw.gross_base_qty),
    netBaseQty: num(raw.netBaseQty ?? raw.net_base_qty),
    feeAsset: raw.feeAsset ?? raw.fee_asset ?? null,
    feeAmount: num(raw.feeAmount ?? raw.fee_amount),
    feeSource: raw.feeSource ?? raw.fee_source ?? null,
    triggerReason: raw.triggerReason ?? raw.trigger_reason ?? null,
    humanReason: raw.humanReason ?? raw.human_reason ?? null,
    exchangeOrderId: raw.exchangeOrderId ?? raw.exchange_order_id ?? null,
    entrySource,
    executedAt: asTs(raw.executedAt ?? raw.executed_at),
  };
}

export function normCycleReason(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const eventType = raw.eventType ?? raw.event_type ?? null;
  if (!eventType) return null;
  return {
    eventType,
    severity: raw.severity ?? null,
    reasonCode: raw.reasonCode ?? raw.reason_code ?? null,
    humanTitle: raw.humanTitle ?? raw.human_title ?? null,
    humanMessage: raw.humanMessage ?? raw.human_message ?? null,
    technicalSummary: raw.technicalSummary ?? raw.technical_summary ?? null,
    createdAt: asTs(raw.createdAt ?? raw.created_at),
  };
}

export function normCandle(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const t = asTs(raw.t ?? raw.ts ?? raw.time ?? raw.timestamp);
  const o = num(raw.o ?? raw.open), h = num(raw.h ?? raw.high), l = num(raw.l ?? raw.low), c = num(raw.c ?? raw.close);
  if (t == null || o == null || h == null || l == null || c == null) return null;
  if (h < l) return null;
  return { t, o, h, l, c, v: num(raw.v ?? raw.volume) };
}

export function normTicker(raw) {
  if (!raw || typeof raw !== 'object') return null;
  return {
    pair: raw.pair ?? raw.symbol ?? null,
    price: num(raw.price ?? raw.last ?? raw.lastPrice),
    change24hPct: num(raw.change24hPct ?? raw.pct24h),
    change24h: num(raw.change24h ?? raw.change),
    ts: asTs(raw.ts ?? raw.providerTs ?? raw.timestamp),
    source: raw.source ?? raw.provider ?? null,
  };
}

// Contexto descriptivo de Mercado (adenda 7360792716): solo se rellena lo que
// el backend verificó; lo ausente queda null — jamás se inventa un nivel.
const TREND_CATEGORIES = new Set(['alza', 'baja', 'lateral']);
const ZONE_SEGMENTS = new Set(['caida_fuerte', 'vigilancia', 'equilibrio', 'subida_fuerte']);
export function normMarketContext(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const ev = raw.evaluation && typeof raw.evaluation === 'object' ? raw.evaluation : null;
  const ok = ev?.status === 'ok';
  const lvl = (v) => (v && typeof v === 'object' && num(v.price) != null
    ? { price: num(v.price), method: typeof v.method === 'string' ? v.method : null,
        touches: num(v.touches), window: num(v.window), currency: v.currency ?? null }
    : null);
  const tr = raw.trend && typeof raw.trend === 'object' ? raw.trend : null;
  const zn = raw.zone && typeof raw.zone === 'object' ? raw.zone : null;
  return {
    pair: raw.pair ?? null,
    timeframe: raw.timeframe ?? null,
    lookback: num(raw.lookback),
    windowComplete: raw.windowComplete === true,
    candlesUsed: num(raw.candlesUsed),
    dataAsOf: asTs(raw.dataAsOf),
    computedAt: asTs(raw.computedAt),
    source: raw.source ?? null,
    venue: raw.venue ?? null,
    quality: raw.quality && typeof raw.quality === 'object' ? {
      validity: typeof raw.quality.validity === 'string' ? raw.quality.validity : 'unknown',
      reason: typeof raw.quality.reason === 'string' ? raw.quality.reason : null,
      ageMs: num(raw.quality.ageMs),
      gaps: num(raw.quality.gaps),
    } : null,
    evaluation: { status: ok ? 'ok' : 'unavailable', recognized: ev?.status === 'ok' || ev?.status === 'unavailable', reason: typeof ev?.reason === 'string' ? ev.reason : null },
    trend: ok && tr && TREND_CATEGORIES.has(tr.category) ? {
      method: typeof tr.method === 'string' ? tr.method : null,
      category: tr.category,
      slopePctPerCandle: num(tr.slopePctPerCandle),
      window: num(tr.window),
    } : null,
    support: ok ? lvl(raw.support) : null,
    resistance: ok ? lvl(raw.resistance) : null,
    zone: ok && zn && ZONE_SEGMENTS.has(zn.segment) ? {
      method: typeof zn.method === 'string' ? zn.method : null,
      score: num(zn.score),
      markerPct: num(zn.markerPct),
      segmentIndex: num(zn.segmentIndex),
      segment: zn.segment,
      momentumPct: num(zn.momentumPct),
    } : null,
    // Referencia del motor IDCA reutilizada (VWAP/bandas, ATR, ancla, drawdown).
    // Semántica distinta de la barra descriptiva: se muestra etiquetada y jamás
    // se presenta como soporte/resistencia ni como la zona de 4 segmentos.
    idcaContext: raw.idcaContext && typeof raw.idcaContext === 'object' ? {
      available: raw.idcaContext.available === true,
      reason: typeof raw.idcaContext.reason === 'string' ? raw.idcaContext.reason : null,
      vwapZone: typeof raw.idcaContext.vwapZone === 'string' ? raw.idcaContext.vwapZone : null,
      atrPct: num(raw.idcaContext.atrPct),
      drawdownPct: num(raw.idcaContext.drawdownPct),
      anchorPrice: num(raw.idcaContext.anchorPrice),
      dataQuality: typeof raw.idcaContext.dataQuality === 'string' ? raw.idcaContext.dataQuality : null,
      priceUpdatedAt: asTs(raw.idcaContext.priceUpdatedAt),
    } : null,
  };
}

export function normFiscoOperation(raw) {
  if (!raw || typeof raw !== 'object') return null;
  // Esquema real FISCO: EUR nativo, op_type del exchange, persistencia en created_at.
  return {
    id: raw.id ?? null,
    type: raw.type ?? null,
    asset: raw.asset ?? null,
    platform: raw.platform ?? null,
    pair: raw.pair ?? null,
    quantity: num(raw.quantity),
    priceEur: num(raw.priceEur),
    totalEur: num(raw.totalEur),
    feeEur: num(raw.feeEur),
    counterAsset: raw.counterAsset ?? null,
    ts: asTs(raw.ts),
    persistedAt: asTs(raw.persistedAt),
    externalId: raw.externalId ?? null,
  };
}

// Carga paralela de un conjunto de recursos con estado individual.
export async function loadAll(spec) {
  const keys = Object.keys(spec);
  const results = await Promise.all(keys.map(k => apiGet(spec[k]).then(r => [k, r])));
  return Object.fromEntries(results);
}
