/**
 * MarketDataService — Unified market data cache for all trading modules.
 *
 * Centralizes OHLCV fetches and spot price lookups behind a TTL-based cache
 * so that both the normal Momentum engine and the IDCA engine share the same
 * data without duplicating exchange API calls.
 *
 * TTL defaults (configurable per-timeframe):
 *   15min candles → 20 min
 *   1h   candles → 90 min
 *   4h   candles → 4 hours
 *   1d   candles → 6 hours
 *   spot price   → 30 seconds (configurable via setPriceTtl)
 *
 * Features:
 *   - Single-flight: concurrent requests for same pair+tf share one in-flight fetch
 *   - Cache hit/miss counters accessible via getStats()
 *   - CACHE_HIT / CACHE_MISS / FETCH_SHARED / FETCH_BYPASS logged at debug level
 *   - getATR(pair, tf, period) for ATR computation over cached candles
 */

import { ExchangeFactory, type ExchangeType } from "./exchanges/ExchangeFactory";
import type { OHLC, Ticker } from "./exchanges/IExchangeService";
import { MarketCandleRepository } from "./marketData/MarketCandleRepository";
import { validateCandleSeries, CONTRACT_VERSION, type CandleSeries, type PricePoint } from "./marketData/marketDataContract";
import { isFiscoRebuildActive } from "./fisco/rebuild-state";

// ─── Public types ─────────────────────────────────────────────────

export type Timeframe = "1m" | "5m" | "15m" | "30m" | "1h" | "4h" | "1d" | "1w" | "15d";

export interface CachedCandles {
  candles: OHLC[];
  fetchedAt: number; // epoch ms when this in-memory cache entry was written
  origin: "live" | "db_fallback" | "cache";
  provider: ExchangeType;
  receivedAt: number | null; // original reception/persistence time; never renewed by cache reads
}

interface ProvenancedCandle extends OHLC {
  providerTs?: number | null;
  receivedAt?: number | null;
}

export interface CachedPrice {
  ticker: Ticker;
  fetchedAt: number;
  // REV-C12E: Provenance metadata for cache traceability.
  // Kraken fetches: marketDataVenue="KRAKEN", source="KRAKEN_MARKET_DATA".
  // Manual putPrice: marketDataVenue=null, source="MANUAL_OR_UNKNOWN".
  marketDataVenue: "KRAKEN" | null;
  source: "KRAKEN_MARKET_DATA" | "MANUAL_OR_UNKNOWN";
}

export interface MarketDataStats {
  candleCacheSize: number;
  priceCacheSize: number;
  hits: number;
  misses: number;
  sharedFetches: number;
  entries: {
    key: string;
    count: number;
    ageMs: number;
    ttlMs: number;
    stale: boolean;
  }[];
}

// ─── REV-C12E: Kraken reference market ticker snapshot ──────────────────────
// Strict, typed snapshot for Grid planning. Source is always KRAKEN via
// ExchangeFactory.getDataExchange(). Reuses the existing price cache and
// single-flight mechanism — no duplicate concurrent calls.
export interface MarketTickerSnapshot {
  pair: string;
  ticker: Ticker;
  marketDataVenue: "KRAKEN";
  source: "KRAKEN_MARKET_DATA";
  fetchedAt: Date;
  ageMs: number;
  maxAgeMs: number;
  fresh: boolean;
  cached: boolean;
}

// ─── Timeframe helpers ────────────────────────────────────────────

const TIMEFRAME_INTERVAL_MINUTES: Record<string, number> = {
  "1m": 1,
  "5m": 5,
  "15m": 15,
  "30m": 30,
  "1h": 60,
  "4h": 240,
  "1d": 1440,
  "1w": 10080,
  "15d": 21600,
};

/** Default TTL per timeframe (in milliseconds) */
const DEFAULT_TTL_MS: Record<string, number> = {
  "1m":  2 * 60 * 1000,           //  2 min
  "5m":  6 * 60 * 1000,           //  6 min
  "15m": 20 * 60 * 1000,          // 20 min
  "30m": 40 * 60 * 1000,          // 40 min
  "1h":  90 * 60 * 1000,          // 90 min
  "4h":  4 * 60 * 60 * 1000,      //  4 hours
  "1d":  6 * 60 * 60 * 1000,      //  6 hours
  "1w":  12 * 60 * 60 * 1000,     // 12 hours
  "15d": 24 * 60 * 60 * 1000,     // 24 hours
};

let PRICE_TTL_MS = 45 * 1000; // 45 seconds (overridable via setPriceTtl) — staggered from UI 30s polling

// ─── Service ──────────────────────────────────────────────────────

class MarketDataServiceClass {
  private candleCache = new Map<string, CachedCandles>();
  private priceCache  = new Map<string, CachedPrice>();
  private ttlOverrides = new Map<string, number>();

  // ── Single-flight dedup: one in-flight fetch per pair+tf ──────
  private pendingCandles = new Map<string, Promise<OHLC[]>>();
  private pendingPrices  = new Map<string, Promise<Ticker>>();

  // ── Counters for diagnostics ──────────────────────────────────
  private _hits   = 0;
  private _misses = 0;
  private _shared = 0;

  // ── Configuration ─────────────────────────────────────────────

  setTtl(tf: Timeframe, ms: number): void {
    this.ttlOverrides.set(tf, ms);
  }

  getTtl(tf: string): number {
    return this.ttlOverrides.get(tf) ?? DEFAULT_TTL_MS[tf] ?? 90 * 60 * 1000;
  }

  setPriceTtl(ms: number): void {
    PRICE_TTL_MS = ms;
  }

  // ── Candle cache ──────────────────────────────────────────────

  private candleKey(pair: string, tf: string): string {
    const provider = ExchangeFactory.getDataExchangeType();
    return `${provider}::${pair}::${tf}`;
  }

  private dataProviderMetadata(provider: ExchangeType = ExchangeFactory.getDataExchangeType()): { provider: ExchangeType; source: string; venue: string } {
    if (provider === "kraken") {
      return { provider, source: "KRAKEN_MARKET_DATA", venue: "KRAKEN" };
    }
    return {
      provider,
      source: `${provider.toUpperCase()}_MARKET_DATA`,
      venue: provider.toUpperCase(),
    };
  }

  private writeCandleCache(
    key: string,
    candles: OHLC[],
    origin: CachedCandles["origin"],
    receivedAt: number | null,
  ): void {
    const cachedAt = Date.now();
    const provider = (key.split("::", 1)[0] ?? ExchangeFactory.getDataExchangeType()) as ExchangeType;
    this.candleCache.set(key, { candles, fetchedAt: cachedAt, origin, provider, receivedAt });
  }

  /**
   * Get candles for a pair + timeframe.
   * Returns from cache if fresh; fetches from exchange otherwise.
   * Concurrent requests for same pair+tf share one in-flight fetch (single-flight).
   * Returns empty array on failure (never throws).
   */
  async getCandles(pair: string, tf: Timeframe): Promise<OHLC[]> {
    const key = this.candleKey(pair, tf);
    const cached = this.candleCache.get(key);
    const ttl = this.getTtl(tf);

    if (cached && Date.now() - cached.fetchedAt < ttl) {
      this._hits++;
      console.debug(`[MDS] CACHE_HIT ${key} age=${Math.round((Date.now() - cached.fetchedAt) / 1000)}s`);
      return cached.candles;
    }

    // Single-flight: if there's already an in-flight fetch, share it
    const pending = this.pendingCandles.get(key);
    if (pending) {
      this._shared++;
      console.debug(`[MDS] FETCH_SHARED ${key}`);
      return pending.catch(() => cached?.candles ?? []);
    }

    this._misses++;
    console.debug(`[MDS] CACHE_MISS ${key} (stale=${cached ? "yes" : "no"})`);

    // During FISCO rebuild: skip Kraken OHLC calls to preserve rate-limit budget
    if (isFiscoRebuildActive()) {
      console.log(`[FISCO_REBUILD_MODE] skipping non-essential Kraken call: getCandles(${key})`);
      if (cached?.candles) return cached.candles;
      const fb = await this.tryFallbackToDb(pair, tf, undefined);
      return fb ?? [];
    }

    const fetch = (async (): Promise<OHLC[]> => {
      try {
        const exchange = ExchangeFactory.getDataExchange();
        if (!exchange.isInitialized()) {
          // Exchange no inicializado: intentar fallback a BD
          const fallback = await this.tryFallbackToDb(pair, tf, cached?.candles);
          return fallback ?? cached?.candles ?? [];
        }

        const intervalMin = TIMEFRAME_INTERVAL_MINUTES[tf];
        if (!intervalMin) return cached?.candles ?? [];

        const candles = await exchange.getOHLC(pair, intervalMin);
        if (candles && Array.isArray(candles) && candles.length >= 7) {
          // Datos suficientes de Kraken: persistir y retornar
          this.writeCandleCache(key, candles, "live", Date.now());
          this.persistCandles(pair, tf, candles).catch(() => {});
          return candles;
        }

        // Kraken retornó insuficiente (< 7 velas): intentar fallback a BD
        console.warn(`[MDS] Kraken returned insufficient candles (${candles?.length ?? 0}), trying DB fallback`);
        const fallback = await this.tryFallbackToDb(pair, tf, cached?.candles);
        return fallback ?? cached?.candles ?? [];

      } catch (e: any) {
        console.warn(`[MDS] getCandles(${pair}, ${tf}) error: ${e.message}, trying DB fallback`);
        const fallback = await this.tryFallbackToDb(pair, tf, cached?.candles);
        return fallback ?? cached?.candles ?? [];
      }
    })();

    this.pendingCandles.set(key, fetch);
    fetch.finally(() => this.pendingCandles.delete(key)).catch(() => {});
    return fetch;
  }

  putCandles(pair: string, tf: Timeframe, candles: OHLC[]): void {
    this.writeCandleCache(this.candleKey(pair, tf), candles, "cache", null);
  }

  async getCandleSeries(pair: string, tf: Timeframe, opts: { minCandles?: number } = {}): Promise<CandleSeries> {
    const key = this.candleKey(pair, tf);
    const before = this.candleCache.get(key);
    const candles = await this.getCandles(pair, tf);
    const entry = this.candleCache.get(key);
    const tfMs = (TIMEFRAME_INTERVAL_MINUTES[tf] ?? 60) * 60_000;
    const provider = this.dataProviderMetadata(entry?.provider ?? ExchangeFactory.getDataExchangeType());
    const servedFromMemoryCache = Boolean(before && entry === before && candles === before.candles);
    const origin = servedFromMemoryCache ? "cache" : entry?.origin ?? "live";

    return validateCandleSeries(candles, {
      pair,
      timeframe: tf,
      timeframeMs: tfMs,
      nowMs: Date.now(),
      source: provider.source,
      venue: provider.venue,
      minCandles: opts.minCandles ?? 1,
      cachedAt: entry?.fetchedAt ?? null,
      receivedAt: entry?.receivedAt ?? null,
      origin,
    });
  }

  async getPricePoint(pair: string): Promise<PricePoint> {
    const [base, quote] = pair.split("/");
    const snap = await this.getFreshTickerSnapshot(pair);
    const receivedAt = snap ? snap.fetchedAt.getTime() : null;
    // Ticker payloads in the current exchange abstraction do not expose an
    // independent provider timestamp; do not relabel reception time as one.
    const providerTs = null;
    return {
      contractVersion: CONTRACT_VERSION,
      pair,
      base: base ?? "",
      quote: quote ?? "",
      source: snap?.source ?? "KRAKEN_MARKET_DATA",
      venue: snap?.marketDataVenue ?? "KRAKEN",
      price: snap?.ticker?.last ?? null,
      providerTs,
      receivedAt,
      cachedAt: receivedAt,
      ageMs: snap?.ageMs ?? null,
      validity: snap ? (snap.fresh ? "valid" : "stale") : "unknown",
      reason: snap ? "ok" : "unavailable",
      dataQuality: snap?.fresh ? "good" : "unknown",
      origin: snap ? (snap.cached ? "cache" : "live") : "live",
    };
  }

  /**
   * SPOT V3 Source Finality: Get candles with boundary freshness check.
   *
   * If the cached response was fetched BEFORE the close time of its last candle,
   * and that close time has now passed (wall clock), the cached data is STALE
   * for closed-candle purposes — the last candle was provisional when fetched
   * and must NOT be promoted to CLOSED by wall clock alone.
   *
   * In that case, forces a refetch. If refetch fails, returns candles excluding
   * the last (provisional) candle, so SPOT signals use only confirmed-closed data.
   *
   * Used by buildSpotMarketContext. Does NOT affect getCandles used by IDCA/GRID.
   */
  private stripProvisional(cached: { candles: OHLC[]; fetchedAt: number } | undefined, tf: Timeframe): OHLC[] {
    if (!cached || !cached.candles || cached.candles.length === 0) return [];
    const tfMs = (TIMEFRAME_INTERVAL_MINUTES[tf] ?? 0) * 60 * 1000;
    const lastCandle = cached.candles[cached.candles.length - 1];
    const lastCandleOpenMs = (lastCandle as any).time ?? (lastCandle as any).timestamp ?? 0;
    const lastCandleCloseMs = lastCandleOpenMs + tfMs;
    if (cached.fetchedAt < lastCandleCloseMs && Date.now() >= lastCandleCloseMs) {
      console.warn(`[MDS] SOURCE_FINALITY_FAIL_CLOSED ${this.candleKey("", tf)}: excluding provisional last candle`);
      return cached.candles.slice(0, -1);
    }
    return cached.candles;
  }

  async getCandlesFinalizedAware(pair: string, tf: Timeframe): Promise<OHLC[]> {
    const key = this.candleKey(pair, tf);
    const cached = this.candleCache.get(key);
    const ttl = this.getTtl(tf);

    if (cached && Date.now() - cached.fetchedAt < ttl) {
      const candles = cached.candles;
      if (candles.length > 0) {
        const lastCandle = candles[candles.length - 1];
        const lastCandleOpenMs = (lastCandle as any).time ?? (lastCandle as any).timestamp ?? 0;
        const tfMs = (TIMEFRAME_INTERVAL_MINUTES[tf] ?? 0) * 60 * 1000;
        const lastCandleCloseMs = lastCandleOpenMs + tfMs;

        if (cached.fetchedAt < lastCandleCloseMs && Date.now() >= lastCandleCloseMs) {
          console.debug(`[MDS] SOURCE_FINALITY_STALE ${key}: fetchedAt=${new Date(cached.fetchedAt).toISOString()} < closeTime=${new Date(lastCandleCloseMs).toISOString()}`);
          this.candleCache.delete(key);
        } else {
          this._hits++;
          return candles;
        }
      } else {
        this._hits++;
        return candles;
      }
    }

    const pending = this.pendingCandles.get(key);
    if (pending) {
      this._shared++;
      return pending.catch(() => this.stripProvisional(cached, tf));
    }

    this._misses++;

    if (isFiscoRebuildActive()) {
      const stripped = this.stripProvisional(cached, tf);
      if (stripped.length > 0) return stripped;
      const fb = await this.tryFallbackToDb(pair, tf, undefined);
      return fb ?? [];
    }

    const fetch = (async (): Promise<OHLC[]> => {
      try {
        const exchange = ExchangeFactory.getDataExchange();
        if (!exchange.isInitialized()) {
          const fallback = await this.tryFallbackToDb(pair, tf, this.stripProvisional(cached, tf));
          return fallback ?? this.stripProvisional(cached, tf);
        }
        const intervalMin = TIMEFRAME_INTERVAL_MINUTES[tf];
        if (!intervalMin) return this.stripProvisional(cached, tf);
        const candles = await exchange.getOHLC(pair, intervalMin);
        if (candles && Array.isArray(candles) && candles.length >= 7) {
          this.writeCandleCache(key, candles, "live", Date.now());
          this.persistCandles(pair, tf, candles).catch(() => {});
          return candles;
        }
        const fallback = await this.tryFallbackToDb(pair, tf, this.stripProvisional(cached, tf));
        return fallback ?? this.stripProvisional(cached, tf);
      } catch (e: any) {
        console.warn(`[MDS] getCandlesFinalizedAware(${pair}, ${tf}) error: ${e.message}`);
        const stripped = this.stripProvisional(cached, tf);
        const fallback = await this.tryFallbackToDb(pair, tf, stripped);
        return fallback ?? stripped;
      }
    })();

    this.pendingCandles.set(key, fetch);
    fetch.finally(() => this.pendingCandles.delete(key)).catch(() => {});
    return fetch;
  }

  hasFreshCandles(pair: string, tf: Timeframe): boolean {
    const key = this.candleKey(pair, tf);
    const cached = this.candleCache.get(key);
    if (!cached) return false;
    return Date.now() - cached.fetchedAt < this.getTtl(tf);
  }

  // ── Price cache ───────────────────────────────────────────────

  async getPrice(pair: string): Promise<number> {
    const cached = this.priceCache.get(pair);
    if (cached && Date.now() - cached.fetchedAt < PRICE_TTL_MS) {
      this._hits++;
      console.debug(`[MDS] CACHE_HIT ${pair}::price age=${Math.round((Date.now() - cached.fetchedAt) / 1000)}s`);
      return cached.ticker.last;
    }

    const pending = this.pendingPrices.get(pair);
    if (pending) {
      this._shared++;
      console.debug(`[MDS] FETCH_SHARED ${pair}::price`);
      return pending.then(t => t.last).catch(() => cached?.ticker.last ?? 0);
    }

    this._misses++;
    console.debug(`[MDS] CACHE_MISS ${pair}::price`);

    // During FISCO rebuild: use stale cache to preserve rate-limit budget
    if (isFiscoRebuildActive() && cached) {
      console.log(`[FISCO_REBUILD_MODE] skipping non-essential Kraken call: getPrice(${pair})`);
      return cached.ticker.last;
    }

    const fetch = (async (): Promise<Ticker> => {
      const exchange = ExchangeFactory.getDataExchange();
      if (!exchange.isInitialized()) throw new Error("exchange not ready");
      const ticker = await exchange.getTicker(pair);
      // REV-C12E: Persist Kraken provenance when data exchange is Kraken.
      const isKraken = ExchangeFactory.getDataExchangeType() === "kraken";
      this.priceCache.set(pair, {
        ticker,
        fetchedAt: Date.now(),
        marketDataVenue: isKraken ? "KRAKEN" : null,
        source: isKraken ? "KRAKEN_MARKET_DATA" : "MANUAL_OR_UNKNOWN",
      });
      return ticker;
    })();

    this.pendingPrices.set(pair, fetch);
    fetch.finally(() => this.pendingPrices.delete(pair)).catch(() => {});

    return fetch.then(t => t.last).catch((e: unknown) => {
      console.warn(`[MDS] getPrice(${pair}) error: ${(e as Error).message}`);
      return cached?.ticker.last ?? 0;
    });
  }

  async getTicker(pair: string): Promise<Ticker | null> {
    const cached = this.priceCache.get(pair);
    if (cached && Date.now() - cached.fetchedAt < PRICE_TTL_MS) {
      this._hits++;
      return cached.ticker;
    }

    const pending = this.pendingPrices.get(pair);
    if (pending) {
      this._shared++;
      return pending.catch(() => cached?.ticker ?? null);
    }

    this._misses++;

    // During FISCO rebuild: use stale cache to preserve rate-limit budget
    if (isFiscoRebuildActive() && cached) {
      console.log(`[FISCO_REBUILD_MODE] skipping non-essential Kraken call: getTicker(${pair})`);
      return cached.ticker;
    }

    const fetch = (async (): Promise<Ticker> => {
      const exchange = ExchangeFactory.getDataExchange();
      if (!exchange.isInitialized()) throw new Error("exchange not ready");
      const ticker = await exchange.getTicker(pair);
      // REV-C12E: Persist Kraken provenance when data exchange is Kraken.
      const isKraken = ExchangeFactory.getDataExchangeType() === "kraken";
      this.priceCache.set(pair, {
        ticker,
        fetchedAt: Date.now(),
        marketDataVenue: isKraken ? "KRAKEN" : null,
        source: isKraken ? "KRAKEN_MARKET_DATA" : "MANUAL_OR_UNKNOWN",
      });
      return ticker;
    })();

    this.pendingPrices.set(pair, fetch);
    fetch.finally(() => this.pendingPrices.delete(pair)).catch(() => {});

    return fetch.catch((e: unknown) => {
      console.warn(`[MDS] getTicker(${pair}) error: ${(e as Error).message}`);
      return cached?.ticker ?? null;
    });
  }

  putPrice(pair: string, price: number): void {
    const existing = this.priceCache.get(pair);
    // REV-C12E: Manual putPrice is NOT Kraken — mark as MANUAL_OR_UNKNOWN.
    this.priceCache.set(pair, {
      ticker: existing?.ticker
        ? { ...existing.ticker, last: price }
        : { bid: price, ask: price, last: price },
      fetchedAt: Date.now(),
      marketDataVenue: null,
      source: "MANUAL_OR_UNKNOWN",
    });
  }

  // ── ATR computation ───────────────────────────────────────────

  /**
   * Compute ATR percentage for a pair+timeframe using cached candles.
   * Returns null if not enough candles in cache.
   */
  async getATR(pair: string, tf: Timeframe, period = 14): Promise<number | null> {
    const candles = await this.getCandles(pair, tf);
    if (candles.length < period + 1) return null;
    const slice = candles.slice(-(period + 1));
    let atrSum = 0;
    for (let i = 1; i < slice.length; i++) {
      const c = slice[i];
      const prev = slice[i - 1];
      const tr = Math.max(
        c.high - c.low,
        Math.abs(c.high - prev.close),
        Math.abs(c.low  - prev.close),
      );
      atrSum += tr;
    }
    const atr = atrSum / period;
    const midPrice = slice[slice.length - 1].close;
    return midPrice > 0 ? (atr / midPrice) * 100 : null;
  }

  // ── Database persistence (FASE B) ─────────────────────────────

  /**
   * Persiste velas en la BD de forma asíncrona (sin bloquear).
   * Solo las velas cerradas (no la vela en formación) se persisten.
   */
  private async persistCandles(pair: string, tf: Timeframe, candles: OHLC[]): Promise<void> {
    try {
      // Solo persistir velas cerradas (todas excepto la última si está en formación)
      const closedCandles = candles.slice(0, -1).map(c => ({
        ...c,
        isClosed: true,
      }));
      
      if (closedCandles.length > 0) {
        await MarketCandleRepository.upsertCandles(pair, tf, this.dataProviderMetadata().provider, closedCandles);
      }
    } catch (error) {
      // Log silencioso - no debe romper el flujo principal
      console.debug(`[MDS] Failed to persist candles for ${pair}/${tf}:`, error);
    }
  }

  /**
   * Obtiene velas desde la BD como fallback.
   * Usado cuando Kraken no está disponible o para seed inicial.
   * 
   * @returns Velas desde BD o null si no hay datos suficientes
   */
  async getCandlesFromDb(
    pair: string,
    tf: Timeframe,
    minCandles: number = 7
  ): Promise<{ candles: ProvenancedCandle[]; source: "db_fallback" } | null> {
    try {
      const provider = this.dataProviderMetadata().provider;
      const repository = MarketCandleRepository as typeof MarketCandleRepository & {
        getRecentCandlesBySource?: (pair: string, timeframe: string, source: string, limit?: number) => Promise<any[]>;
      };
      const dbCandles = typeof repository.getRecentCandlesBySource === "function"
        ? await repository.getRecentCandlesBySource(pair, tf, provider, 200)
        : await MarketCandleRepository.getRecentCandles(pair, tf, 200);

      if (dbCandles.length >= minCandles) {
        const candles: ProvenancedCandle[] = dbCandles.map(c => ({
          time: c.time,
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
          volume: c.volume,
          providerTs: c.time,
          receivedAt: typeof (c as any).fetchedAt === "number" && Number.isFinite((c as any).fetchedAt) ? (c as any).fetchedAt : null,
        }));
        console.log(`[MDS] DB_FALLBACK ${provider}/${pair}/${tf} returned ${candles.length} candles`);
        return { candles, source: "db_fallback" };
      }

      return null;
    } catch (error) {
      console.debug(`[MDS] DB_FALLBACK failed for ${pair}/${tf}:`, error);
      return null;
    }
  }

  /**
   * Intenta fallback a BD cuando Kraken falla o devuelve insuficiente.
   * Actualiza el caché con datos de BD si son suficientes.
   * @returns Velas desde BD o null si no hay datos suficientes
   */
  private async tryFallbackToDb(
    pair: string,
    tf: Timeframe,
    cachedCandles?: OHLC[]
  ): Promise<OHLC[] | null> {
    try {
      const result = await this.getCandlesFromDb(pair, tf, 7);
      if (result && result.candles.length >= 7) {
        const receivedTimes = result.candles
          .map(candle => candle.receivedAt)
          .filter((value): value is number => typeof value === "number" && Number.isFinite(value));
        const originalReceivedAt = receivedTimes.length > 0 ? Math.max(...receivedTimes) : null;
        this.writeCandleCache(this.candleKey(pair, tf), result.candles, "db_fallback", originalReceivedAt);
        console.log(`[MDS] USING_DB_FALLBACK ${pair}/${tf}: ${result.candles.length} candles from DB`);
        return result.candles;
      }
    } catch (error) {
      console.debug(`[MDS] Fallback to DB failed for ${pair}/${tf}:`, error);
    }
    return null;
  }

  /**
   * Limpia velas antiguas según política de retención.
   * Debe llamarse periódicamente (ej: al arrancar el servicio).
   * Máximo 1 vez cada 24h (throttle interno en deleteOldCandles).
   */
  async cleanupOldCandles(): Promise<number> {
    try {
      const deleted = await MarketCandleRepository.deleteOldCandles();
      if (deleted > 0) {
        console.log(`[MDS] Retention cleanup: deleted ${deleted} old candles`);
      }
      return deleted;
    } catch (error) {
      console.warn(`[MDS] Retention cleanup failed:`, error);
      return 0;
    }
  }

  // ── Diagnostics ───────────────────────────────────────────────

  getStats(): MarketDataStats {
    const now = Date.now();
    const entries: MarketDataStats["entries"] = [];

    for (const [key, val] of this.candleCache) {
      const tf = key.split("::")[1] || "1h";
      const ttl = this.getTtl(tf);
      entries.push({
        key,
        count: val.candles.length,
        ageMs: now - val.fetchedAt,
        ttlMs: ttl,
        stale: now - val.fetchedAt >= ttl,
      });
    }

    for (const [pair, val] of this.priceCache) {
      entries.push({
        key: `${pair}::price`,
        count: 1,
        ageMs: now - val.fetchedAt,
        ttlMs: PRICE_TTL_MS,
        stale: now - val.fetchedAt >= PRICE_TTL_MS,
      });
    }

    return {
      candleCacheSize: this.candleCache.size,
      priceCacheSize:  this.priceCache.size,
      hits:    this._hits,
      misses:  this._misses,
      sharedFetches: this._shared,
      entries,
    };
  }

  resetCounters(): void {
    this._hits = 0;
    this._misses = 0;
    this._shared = 0;
  }

  clearAll(): void {
    this.candleCache.clear();
    this.priceCache.clear();
    this.pendingCandles.clear();
    this.pendingPrices.clear();
    this.resetCounters();
  }

  // ── REV-C12E: Fresh ticker snapshot for Grid planning ─────────────
  // Returns a typed snapshot with venue=KRAKEN, source=KRAKEN_MARKET_DATA.
  // Reuses the existing priceCache and single-flight pendingPrices.
  // Reading from cache does NOT renew fetchedAt.
  // Stale cache is NOT treated as fresh — returns null.
  // Returns null fail-closed when data is unavailable, exchange is not Kraken,
  // cache provenance is not KRAKEN_MARKET_DATA, or TTL is invalid.
  // Never returns an object with fresh=false.
  async getFreshTickerSnapshot(pair: string, maxAgeMs?: number): Promise<MarketTickerSnapshot | null> {
    const ttl = maxAgeMs ?? 45_000;
    // Validate maxAgeMs: must be a finite, positive number.
    if (!Number.isFinite(ttl) || ttl <= 0) {
      return null;
    }
    const now = Date.now();
    const cached = this.priceCache.get(pair);

    // Cache hit: only accept if provenance is KRAKEN_MARKET_DATA and venue is KRAKEN
    // and data exchange is still Kraken and ticker is fresh and ageMs >= 0.
    if (cached && now - cached.fetchedAt < ttl && now - cached.fetchedAt >= 0) {
      // Verify data exchange is still Kraken
      if (ExchangeFactory.getDataExchangeType() !== "kraken") {
        return null;
      }
      // Verify cache provenance is Kraken — do NOT accept manual/unknown as Kraken.
      // If provenance is wrong, fall through to fetch fresh (do NOT return null).
      if (cached.source === "KRAKEN_MARKET_DATA" && cached.marketDataVenue === "KRAKEN") {
        // Verify ticker is valid
        if (!cached.ticker || !Number.isFinite(cached.ticker.last) || cached.ticker.last <= 0) {
          return null;
        }
        // Verify fetchedAt is valid
        if (!Number.isFinite(cached.fetchedAt)) {
          return null;
        }
        this._hits++;
        return {
          pair,
          ticker: cached.ticker,
          marketDataVenue: "KRAKEN",
          source: "KRAKEN_MARKET_DATA",
          fetchedAt: new Date(cached.fetchedAt),
          ageMs: now - cached.fetchedAt,
          maxAgeMs: ttl,
          fresh: true,
          cached: true,
        };
      }
      // Provenance mismatch — fall through to fetch fresh from Kraken.
    }

    // Single-flight: share in-flight fetch — but verify Kraken before waiting.
    const pending = this.pendingPrices.get(pair);
    if (pending) {
      // Verify data exchange is Kraken before waiting on pending fetch.
      if (ExchangeFactory.getDataExchangeType() !== "kraken") {
        return null;
      }
      this._shared++;
      try {
        const ticker = await pending;
        // After resolve, check that cache entry has Kraken metadata.
        const entry = this.priceCache.get(pair);
        if (!entry || entry.source !== "KRAKEN_MARKET_DATA" || entry.marketDataVenue !== "KRAKEN") {
          return null;
        }
        const fetchedAtMs = entry.fetchedAt;
        if (!Number.isFinite(fetchedAtMs)) {
          return null;
        }
        const ageMs = Date.now() - fetchedAtMs;
        // If stale after pending resolved, return null (do NOT return fresh=false).
        if (ageMs >= ttl) {
          return null;
        }
        // Negative ageMs (future timestamp) — block.
        if (ageMs < 0) {
          return null;
        }
        return {
          pair,
          ticker,
          marketDataVenue: "KRAKEN",
          source: "KRAKEN_MARKET_DATA",
          fetchedAt: new Date(fetchedAtMs),
          ageMs,
          maxAgeMs: ttl,
          fresh: true,
          cached: true,
        };
      } catch {
        return null;
      }
    }

    // Cache miss or stale: fetch from data exchange
    this._misses++;

    // Verify data exchange is Kraken before fetching
    if (ExchangeFactory.getDataExchangeType() !== "kraken") {
      console.warn("[MDS] getFreshTickerSnapshot: data exchange is not Kraken, returning null");
      return null;
    }

    const exchange = ExchangeFactory.getDataExchange();
    if (!exchange.isInitialized()) {
      return null;
    }

    const fetch = (async (): Promise<Ticker> => {
      const ticker = await exchange.getTicker(pair);
      // REV-C12E: Persist Kraken provenance.
      this.priceCache.set(pair, {
        ticker,
        fetchedAt: Date.now(),
        marketDataVenue: "KRAKEN",
        source: "KRAKEN_MARKET_DATA",
      });
      return ticker;
    })();

    this.pendingPrices.set(pair, fetch);
    fetch.finally(() => this.pendingPrices.delete(pair)).catch(() => {});

    try {
      const ticker = await fetch;
      const entry = this.priceCache.get(pair);
      if (!entry || entry.source !== "KRAKEN_MARKET_DATA" || entry.marketDataVenue !== "KRAKEN") {
        return null;
      }
      const fetchedAtMs = entry.fetchedAt;
      if (!Number.isFinite(fetchedAtMs)) {
        return null;
      }
      const ageMs = Date.now() - fetchedAtMs;
      // If stale after fetch, return null (do NOT return fresh=false).
      if (ageMs >= ttl) {
        return null;
      }
      // Negative ageMs (future timestamp) — block.
      if (ageMs < 0) {
        return null;
      }
      return {
        pair,
        ticker,
        marketDataVenue: "KRAKEN",
        source: "KRAKEN_MARKET_DATA",
        fetchedAt: new Date(fetchedAtMs),
        ageMs,
        maxAgeMs: ttl,
        fresh: true,
        cached: false,
      };
    } catch (e: unknown) {
      console.warn(`[MDS] getFreshTickerSnapshot(${pair}) error: ${(e as Error).message}`);
      return null;
    }
  }
}

// ─── Singleton export ─────────────────────────────────────────────

export const MarketDataService = new MarketDataServiceClass();
