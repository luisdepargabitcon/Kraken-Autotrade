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
  fiscoSummary: '/orion/v1/fiscal/summary',
  fiscoOperations: '/orion/v1/fiscal/operations',
  fiscoLots: '/orion/v1/fiscal/operations',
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
    nextBuyPrice: num(raw.nextBuyPrice ?? raw.next_buy_price),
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

export function normFiscoOperation(raw) {
  if (!raw || typeof raw !== 'object') return null;
  return {
    id: raw.id ?? raw.operationId ?? null,
    type: raw.type ?? raw.kind ?? null,
    asset: raw.asset ?? raw.pair ?? null,
    platform: raw.platform ?? raw.exchange ?? raw.source ?? null,
    quantity: num(raw.quantity ?? raw.qty ?? raw.amount),
    price: num(raw.price ?? raw.unitPrice),
    currency: raw.currency ?? raw.quoteCurrency ?? null,
    gross: num(raw.gross ?? raw.grossValue ?? raw.grossAmount),
    fee: num(raw.fee ?? raw.feeAmount ?? raw.fees),
    net: num(raw.net ?? raw.netValue ?? raw.netAmount),
    ts: asTs(raw.ts ?? raw.executedAt ?? raw.date ?? raw.timestamp),
    status: raw.status ?? null,
    syncTs: asTs(raw.syncTs ?? raw.syncedAt ?? raw.importedAt),
  };
}

// Carga paralela de un conjunto de recursos con estado individual.
export async function loadAll(spec) {
  const keys = Object.keys(spec);
  const results = await Promise.all(keys.map(k => apiGet(spec[k]).then(r => [k, r])));
  return Object.fromEntries(results);
}
