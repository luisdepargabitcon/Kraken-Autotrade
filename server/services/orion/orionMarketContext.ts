// ORIÓN — contexto descriptivo de Mercado (solo lectura).
// Cálculo puro y determinista sobre velas OHLC de MarketDataService.getCandles.
// No usa ciclo IDCA, no inventa datos: si la serie no es verificable, la
// evaluación queda "unavailable" con motivo concreto y todos los campos null.
//
// Definiciones explícitas (reproducibles a mano):
// - Ventana: últimas `lookback` velas CERRADAS (apertura + timeframeMs <= nowMs).
//   Los controles de calidad (huecos, duplicados, inválidas) se evalúan SOLO
//   sobre esa ventana; las anomalías históricas anteriores se contabilizan en
//   quality.gapsOutsideWindow/duplicatesOutsideWindow sin invalidar la
//   evaluación reciente. Una vela sin timestamp parseable no se puede ubicar
//   en el tiempo y se cuenta como anomalía DE VENTANA (criterio estricto).
// - trend: pendiente OLS de los cierres vs índice sobre la ventana;
//   slopePctPerCandle = pendiente / media(cierres) * 100; categoría por umbral.
// - support/resistance: pivotes fractales k=2 (mínimo/máximo estricto entre 2
//   vecinos a cada lado), agrupados en clusters con tolerancia 0.5% del nivel;
//   soporte = cluster de mínimos por debajo del último cierre (el más alto);
//   resistencia = cluster de máximos por encima del último cierre (el más bajo).
//   Son niveles ESTIMADOS de la ventana — nunca órdenes ni garantías.
// - zone: momentum de ventana = (últimoCierre - primerCierre)/primerCierre*100;
//   score = clamp(momentumPct / 8, -1, +1); marcador = (score+1)/2*100;
//   segmento = cuartiles [-1,-0.5) caída fuerte, [-0.5,0) vigilancia,
//   [0,0.5) equilibrio, [0.5,1] subida fuerte.

export const ORION_MARKET_TF_MS: Record<string, number> = {
  "15m": 15 * 60e3, "1h": 3600e3, "4h": 4 * 3600e3, "1d": 24 * 3600e3,
};

export const ORION_MARKET_MIN_CANDLES = 30;
export const ORION_MARKET_DEFAULT_LOOKBACK = 120;
export const ORION_MARKET_MAX_LOOKBACK = 500;
export const ORION_MARKET_STALE_FACTOR = 2; // cierre esperado + 2 intervalos
export const TREND_SLOPE_THRESHOLD_PCT = 0.02; // % por vela sobre la media
export const PIVOT_NEIGHBORS = 2;
export const PIVOT_CLUSTER_TOLERANCE_PCT = 0.5;
export const ZONE_FULL_SCALE_PCT = 8; // ±8% de momentum de ventana = escala llena
export const ZONE_SEGMENTS = ["caida_fuerte", "vigilancia", "equilibrio", "subida_fuerte"] as const;

export interface OrionMarketRawCandle { time?: number; timestamp?: number; open?: number; high?: number; low?: number; close?: number }

export interface OrionMarketContext {
  pair: string;
  timeframe: string;
  timeframeMs: number;
  lookback: number;
  windowComplete: boolean;
  candlesUsed: number;
  dataAsOf: string | null;          // cierre de la última vela cerrada usada
  computedAt: string;
  source: string | null;
  venue: string | null;
  quality: {
    validity: "valid" | "stale" | "invalid" | "unknown";
    reason: string;
    dataQuality: "good" | "degraded" | "poor" | "unknown";
    ageMs: number | null;
    missing: string[];
    gaps: number;                 // dentro de la ventana evaluada
    duplicates: number;           // inválidas/duplicadas dentro de la ventana
    gapsOutsideWindow: number;    // histórico anterior a la ventana (informativo)
    duplicatesOutsideWindow: number;
  };
  evaluation: { status: "ok" | "unavailable"; reason: string | null };
  trend: {
    method: "linreg_slope";
    window: number;
    slope: number;
    slopePctPerCandle: number;
    meanClose: number;
    category: "alza" | "baja" | "lateral";
  } | null;
  support: {
    price: number;
    method: "swing_pivots";
    pivotNeighbors: number;
    clusterTolerancePct: number;
    touches: number;
    window: number;
    currency: string;
  } | null;
  resistance: {
    price: number;
    method: "swing_pivots";
    pivotNeighbors: number;
    clusterTolerancePct: number;
    touches: number;
    window: number;
    currency: string;
  } | null;
  zone: {
    method: "window_momentum_quartiles";
    scale: "-1..+1";
    fullScalePct: number;
    momentumPct: number;
    score: number;          // -1..+1
    markerPct: number;      // 0..100 posición del pin en la banda
    segmentIndex: number;   // 0..3
    segment: (typeof ZONE_SEGMENTS)[number];
  } | null;
}

interface NormCandle { openTimeMs: number; open: number; high: number; low: number; close: number }
interface InvalidCandle { openTimeMs: number | null }

function toMs(v: unknown, nowMs: number): number | null {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return null;
  const ms = n < 1e12 ? n * 1000 : n; // segundos epoch → ms
  return ms > nowMs + 366 * 24 * 3600e3 || ms < nowMs - 20 * 366 * 24 * 3600e3 ? null : ms;
}

function normalizeCandles(raw: OrionMarketRawCandle[] | undefined, nowMs: number): { candles: NormCandle[]; invalid: InvalidCandle[] } {
  const seen = new Map<number, NormCandle>();
  const invalid: InvalidCandle[] = [];
  for (const c of Array.isArray(raw) ? raw : []) {
    const openTimeMs = toMs(c?.time ?? c?.timestamp, nowMs);
    const open = Number(c?.open), high = Number(c?.high), low = Number(c?.low), close = Number(c?.close);
    if (openTimeMs == null
      || ![open, high, low, close].every(Number.isFinite)
      || !(open > 0 && high > 0 && low > 0 && close > 0)
      || low > Math.min(open, close) || high < Math.max(open, close)) {
      invalid.push({ openTimeMs });
      continue;
    }
    if (seen.has(openTimeMs)) { invalid.push({ openTimeMs }); continue; } // duplicado de apertura
    seen.set(openTimeMs, { openTimeMs, open, high, low, close });
  }
  return { candles: [...seen.values()].sort((a, b) => a.openTimeMs - b.openTimeMs), invalid };
}

function olsSlope(closes: number[]): number {
  const n = closes.length;
  if (n < 2) return 0;
  const xMean = (n - 1) / 2;
  const yMean = closes.reduce((a, b) => a + b, 0) / n;
  let num = 0, den = 0;
  for (let i = 0; i < n; i++) { num += (i - xMean) * (closes[i] - yMean); den += (i - xMean) ** 2; }
  return den === 0 ? 0 : num / den;
}

function pivotClusters(candles: NormCandle[], kind: "low" | "high"): { level: number; touches: number }[] {
  const k = PIVOT_NEIGHBORS;
  const pts: number[] = [];
  for (let i = k; i < candles.length - k; i++) {
    const v = kind === "low" ? candles[i].low : candles[i].high;
    let isPivot = true;
    for (let j = i - k; j <= i + k && isPivot; j++) {
      if (j === i) continue;
      const u = kind === "low" ? candles[j].low : candles[j].high;
      if (kind === "low" ? u <= v : u >= v) isPivot = false;
    }
    if (isPivot) pts.push(v);
  }
  pts.sort((a, b) => a - b);
  const clusters: { level: number; touches: number }[] = [];
  for (const p of pts) {
    const last = clusters[clusters.length - 1];
    if (last && Math.abs(p - last.level) / last.level * 100 <= PIVOT_CLUSTER_TOLERANCE_PCT) {
      // media móvil simple del cluster
      last.level = (last.level * last.touches + p) / (last.touches + 1);
      last.touches++;
    } else {
      clusters.push({ level: p, touches: 1 });
    }
  }
  return clusters;
}

export function computeOrionMarketContext(
  rawCandles: OrionMarketRawCandle[] | undefined,
  opts: {
    pair: string;
    timeframe: string;
    timeframeMs: number;
    lookback?: number;
    nowMs: number;
    source?: string | null;
    venue?: string | null;
  },
): OrionMarketContext {
  const nowMs = opts.nowMs;
  const tfMs = opts.timeframeMs;
  const lookback = Math.min(Math.max(Math.floor(opts.lookback ?? ORION_MARKET_DEFAULT_LOOKBACK), ORION_MARKET_MIN_CANDLES), ORION_MARKET_MAX_LOOKBACK);
  const computedAt = new Date(nowMs).toISOString();
  const { candles: all, invalid: invalidItems } = normalizeCandles(rawCandles, nowMs);

  const closed = all.filter(c => c.openTimeMs + tfMs <= nowMs);
  const last = closed[closed.length - 1] ?? null;
  const window = closed.slice(-lookback);
  const winStart = window.length ? window[0].openTimeMs : null;
  const history = closed.slice(0, closed.length - window.length);

  // Anomalías ACOTADAS a la ventana evaluada. Una inválida/duplicada con
  // timestamp fuera de la ventana es histórica (se reporta, no invalida);
  // sin timestamp parseable no se puede ubicar → se cuenta en ventana.
  const invalidInWindow = invalidItems.filter(it => it.openTimeMs == null || (winStart != null && it.openTimeMs >= winStart)).length;
  const invalidOutside = invalidItems.length - invalidInWindow;

  const countGaps = (series: NormCandle[]) => {
    let n = 0;
    for (let i = 1; i < series.length; i++) {
      if (series[i].openTimeMs - series[i - 1].openTimeMs !== tfMs) n++;
    }
    return n;
  };
  const gaps = countGaps(window);
  const gapsOutsideWindow = countGaps(history);

  const missing: string[] = [];
  if (window.length < ORION_MARKET_MIN_CANDLES) missing.push("warmup");
  if (gaps > 0) missing.push("gaps");
  if (invalidInWindow > 0) missing.push("duplicates_or_invalid");

  const dataAsOf = last ? new Date(last.openTimeMs + tfMs).toISOString() : null;
  const lastCloseMs = last ? last.openTimeMs + tfMs : null;
  const ageMs = lastCloseMs != null ? nowMs - lastCloseMs : null;
  const stale = ageMs != null && ageMs > tfMs * ORION_MARKET_STALE_FACTOR;
  const validity: OrionMarketContext["quality"]["validity"] =
    invalidInWindow > 0 ? "invalid" : closed.length === 0 ? "unknown" : stale ? "stale" : "valid";

  const quality: OrionMarketContext["quality"] = {
    validity,
    reason: missing[0] ?? (stale ? "stale_after_expected_close" : "ok"),
    dataQuality: validity === "valid" ? "good" : validity === "stale" ? "degraded" : validity === "invalid" ? "poor" : "unknown",
    ageMs,
    missing,
    gaps,
    duplicates: invalidInWindow,
    gapsOutsideWindow,
    duplicatesOutsideWindow: invalidOutside,
  };

  const base: OrionMarketContext = {
    pair: opts.pair,
    timeframe: opts.timeframe,
    timeframeMs: tfMs,
    lookback,
    windowComplete: closed.length >= lookback,
    candlesUsed: 0,
    dataAsOf,
    computedAt,
    source: opts.source ?? null,
    venue: opts.venue ?? null,
    quality,
    evaluation: { status: "unavailable", reason: null },
    trend: null,
    support: null,
    resistance: null,
    zone: null,
  };

  // Motivo de no evaluación, por prioridad: datos inválidos > insuficientes >
  // huecos > stale. Todos acotados a la ventana evaluada. Sin motivo inventado.
  if (invalidInWindow > 0) { base.evaluation.reason = "invalid_or_duplicate_candles"; return base; }
  if (window.length < ORION_MARKET_MIN_CANDLES) { base.evaluation.reason = "insufficient_closed_candles"; return base; }
  if (gaps > 0) { base.evaluation.reason = "gap_in_candle_series"; return base; }
  if (stale) { base.evaluation.reason = "stale_candles"; return base; }
  if (!last) { base.evaluation.reason = "no_closed_candles"; return base; }

  base.candlesUsed = window.length;
  base.evaluation = { status: "ok", reason: null };

  // ── tendencia: pendiente OLS de cierres ──
  const closes = window.map(c => c.close);
  const slope = olsSlope(closes);
  const meanClose = closes.reduce((a, b) => a + b, 0) / closes.length;
  const slopePct = meanClose > 0 ? (slope / meanClose) * 100 : 0;
  base.trend = {
    method: "linreg_slope",
    window: window.length,
    slope,
    slopePctPerCandle: slopePct,
    meanClose,
    category: slopePct > TREND_SLOPE_THRESHOLD_PCT ? "alza" : slopePct < -TREND_SLOPE_THRESHOLD_PCT ? "baja" : "lateral",
  };

  // ── soporte / resistencia: clusters de pivotes k=2 ──
  const currency = opts.pair.split("/")[1] ?? "USD";
  const lastClose = last.close;
  const lowClusters = pivotClusters(window, "low").filter(c => c.level < lastClose);
  const highClusters = pivotClusters(window, "high").filter(c => c.level > lastClose);
  const supportCluster = lowClusters.length ? lowClusters[lowClusters.length - 1] : null; // orden asc → el más alto
  const resistanceCluster = highClusters.length ? highClusters[0] : null;                 // orden asc → el más bajo
  if (supportCluster) {
    base.support = {
      price: supportCluster.level,
      method: "swing_pivots",
      pivotNeighbors: PIVOT_NEIGHBORS,
      clusterTolerancePct: PIVOT_CLUSTER_TOLERANCE_PCT,
      touches: supportCluster.touches,
      window: window.length,
      currency,
    };
  }
  if (resistanceCluster) {
    base.resistance = {
      price: resistanceCluster.level,
      method: "swing_pivots",
      pivotNeighbors: PIVOT_NEIGHBORS,
      clusterTolerancePct: PIVOT_CLUSTER_TOLERANCE_PCT,
      touches: resistanceCluster.touches,
      window: window.length,
      currency,
    };
  }

  // ── zona: momentum de ventana en cuartiles ──
  const firstClose = window[0].close;
  const momentumPct = firstClose > 0 ? ((lastClose - firstClose) / firstClose) * 100 : 0;
  const score = Math.max(-1, Math.min(1, momentumPct / ZONE_FULL_SCALE_PCT));
  const markerPct = ((score + 1) / 2) * 100;
  const segmentIndex = Math.min(3, Math.max(0, Math.floor(((score + 1) / 2) * 4)));
  base.zone = {
    method: "window_momentum_quartiles",
    scale: "-1..+1",
    fullScalePct: ZONE_FULL_SCALE_PCT,
    momentumPct,
    score,
    markerPct,
    segmentIndex,
    segment: ZONE_SEGMENTS[segmentIndex],
  };

  return base;
}
