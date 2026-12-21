import crypto from 'crypto';
import { IExchangeService, ExchangeConfig, Ticker, OHLC, OrderResult, PairMetadata, SubmissionState } from './IExchangeService';
import { errorAlertService, ErrorAlertService } from '../ErrorAlertService';
import { balanceCache } from './BalanceCache';
import {
  RevolutXRequestScheduler,
  REVOLUTX_PRIORITY,
  normalizeSingleFlightKey,
  type RevolutXPriority,
  type ScheduledHttpResponse,
} from './RevolutXRequestScheduler';

const API_BASE_URL = 'https://revx.revolut.com';
const REVOLUTX_MIN_TIME_MS = parseInt(process.env.REVOLUTX_MIN_TIME_MS || '250', 10);
const PAIR_CONSTRAINTS_TTL_MS = 15 * 60 * 1000;

export interface RevolutXPairConfigurationRaw {
  base: string;
  quote: string;
  base_step: string;
  quote_step: string;
  min_order_size: string;
  max_order_size: string;
  min_order_size_quote: string;
  status: string;
}

/**
 * REV-C12F: Extracts pair configuration entries from any of the three known
 * Revolut X response shapes:
 *   A. Root array:            [{ base, quote, ... }]
 *   B. Wrapper object:        { pairs: [{ base, quote, ... }] }
 *   C. Official root pair map: { "BTC/USD": { base, quote, ... }, ... }
 *
 * Filters out non-pair values (null, primitives, arrays, metadata without
 * base/quote strings). Does NOT relax parseStrictDecimal, status, base/quote
 * exactness, min/max or step validation — those remain in parseAndValidate.
 * Does NOT mutate the input.
 */
export function extractRevolutXPairConfigurationEntries(
  response: unknown,
): RevolutXPairConfigurationRaw[] {
  if (response === null || response === undefined) {
    throw new Error("Respuesta inválida de configuration/pairs");
  }

  // A. Root array.
  if (Array.isArray(response)) {
    return filterAndRequirePairEntries(response);
  }

  // B. Wrapper { pairs: [...] }.
  if (typeof response === "object") {
    const wrapperPairs = (response as any).pairs;
    if (Array.isArray(wrapperPairs)) {
      return filterAndRequirePairEntries(wrapperPairs);
    }
  }

  // C. Official root pair map: { "BTC/USD": { base, quote, ... }, ... }.
  if (typeof response === "object" && !Array.isArray(response)) {
    return filterAndRequirePairEntries(Object.values(response as Record<string, unknown>));
  }

  throw new Error("Respuesta inválida de configuration/pairs");
}

function isCandidatePairEntry(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (Array.isArray(value)) return false;
  if (typeof value !== "object") return false;
  const obj = value as Record<string, unknown>;
  return typeof obj.base === "string" && typeof obj.quote === "string";
}

function filterAndRequirePairEntries(
  values: unknown[],
): RevolutXPairConfigurationRaw[] {
  const entries = values.filter(isCandidatePairEntry) as RevolutXPairConfigurationRaw[];
  if (entries.length === 0) {
    throw new Error("Respuesta inválida de configuration/pairs");
  }
  return entries;
}

function sanitizeRevolutXConstraintError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return raw.replace(/[\r\n\t]+/g, " ").slice(0, 240);
}

export interface RevolutXPairConstraints {
  pair: string;
  normalizedPair: string;
  executionVenue: "REVOLUT_X";
  baseCurrency: string | null;
  quoteCurrency: string | null;
  priceTickSize: number | null;
  quantityStep: number | null;
  minOrderBase: number | null;
  minOrderQuote: number | null;
  minOrderUsd: number | null;
  maxOrderBase: number | null;
  pricePrecision: number | null;
  quantityPrecision: number | null;
  status: string | null;
  region: string | null;
  source: string | null;
  fetchedAt: Date | null;
  expiresAt: Date | null;
  verified: boolean;
  reasonCode: string | null;
}

// ── Pure validation helpers (shared by resolveGridPairConstraints and loadPairMetadata) ──

function parseStrictDecimalPure(value: unknown, positive = true): number | null {
  if (typeof value !== "string" || !/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value.trim())) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && (positive ? parsed > 0 : parsed >= 0) ? parsed : null;
}

function decimalPrecisionPure(value: string): number {
  return value.includes(".") ? value.split(".")[1].length : 0;
}

function failedConstraints(pair: string, normalizedPair: string, region: string, reasonCode: string): RevolutXPairConstraints {
  return {
    pair, normalizedPair, executionVenue: "REVOLUT_X",
    baseCurrency: null, quoteCurrency: null, priceTickSize: null, quantityStep: null,
    minOrderBase: null, minOrderQuote: null, minOrderUsd: null, maxOrderBase: null,
    pricePrecision: null, quantityPrecision: null, status: null, region, source: null,
    fetchedAt: null, expiresAt: null, verified: false, reasonCode,
  };
}

/**
 * Pure validation + parsing of a single RevolutXPairConfigurationRaw entry.
 * Shared by resolveGridPairConstraints() and loadPairMetadata() — no duplication.
 * Returns verified constraints on success, failed constraints on validation failure.
 * Does NOT cache — caller decides caching strategy.
 */
export function parseAndValidatePairConfiguration(
  raw: RevolutXPairConfigurationRaw,
  pair: string,
  normalizedPair: string,
  region: string,
  source: string,
): RevolutXPairConstraints {
  if (typeof raw.status !== "string") return failedConstraints(pair, normalizedPair, region, "PAIR_CONSTRAINTS_UNAVAILABLE");
  if (raw.status.toLowerCase() !== "active") return failedConstraints(pair, normalizedPair, region, "PAIR_NOT_ACTIVE");
  const baseStep = parseStrictDecimalPure(raw.base_step);
  const quoteStep = parseStrictDecimalPure(raw.quote_step);
  const minOrderBase = parseStrictDecimalPure(raw.min_order_size);
  const minOrderQuote = parseStrictDecimalPure(raw.min_order_size_quote);
  const maxOrderBase = parseStrictDecimalPure(raw.max_order_size);
  if (
    !baseStep || !quoteStep || !minOrderBase || !minOrderQuote || !maxOrderBase ||
    maxOrderBase < minOrderBase ||
    raw.base !== normalizedPair.split("-")[0] ||
    raw.quote !== normalizedPair.split("-")[1]
  ) {
    return failedConstraints(pair, normalizedPair, region, "PAIR_CONSTRAINTS_UNAVAILABLE");
  }
  const fetchedAt = new Date();
  const expiresAt = new Date(fetchedAt.getTime() + PAIR_CONSTRAINTS_TTL_MS);
  return {
    pair, normalizedPair, executionVenue: "REVOLUT_X",
    baseCurrency: raw.base, quoteCurrency: raw.quote,
    priceTickSize: quoteStep, quantityStep: baseStep, minOrderBase, minOrderQuote,
    minOrderUsd: raw.quote === "USD" ? minOrderQuote : null, maxOrderBase,
    pricePrecision: decimalPrecisionPure(raw.quote_step),
    quantityPrecision: decimalPrecisionPure(raw.base_step),
    status: raw.status, region, source, fetchedAt, expiresAt, verified: true, reasonCode: null,
  };
}


/** No timestamp/price substitute in strict financial evidence. */
export function readStrictVenueFillId(...values: unknown[]): string {
  for (const v of values) {
    if (typeof v === "string" && v.length && v === v.trim() && !v.startsWith("manualreg:")) return v;
  }
  throw new Error("REVOLUTX_STRICT_FILL_IDENTITY_MISSING");
}
function readStrictVenueNumber(v: unknown): number {
  if (typeof v !== "number" && (typeof v !== "string" || !v.trim())) return NaN;
  const n = Number(v);
  return Number.isFinite(n) ? n : NaN;
}
export function readStrictFillFee(raw: any): { fee?: number; fee_asset?: string; fee_evidence: string } {
  const value = raw.fee ?? raw.commission;
  const missing = value == null || (typeof value === "string" && !value.trim());
  const validType = ["number", "string"].includes(typeof value);
  const amount = missing ? undefined : validType ? Number(value) : NaN;
  const asset = raw.fee_currency ?? raw.fee_asset ?? raw.feeCurrency;
  return { fee: amount, fee_asset: typeof asset === "string" ? asset.trim().toUpperCase() || undefined : undefined,
    fee_evidence: missing ? "missing" : Number.isFinite(amount) ? "venue_amount" : "invalid" };
}

export class RevolutXService implements IExchangeService {
  private static instance: RevolutXService;
  private initialized = false;
  private apiKey: string | null = null;
  private apiSecret: string | null = null;
  private publicKey: string | null = null;
  private privateKey: string | null = null;
  public readonly exchangeName = 'revolutx';
  public readonly takerFeePct = 0.09;
  public readonly makerFeePct = 0.00;

  private readonly requestScheduler = new RevolutXRequestScheduler({
    // Unit/integration tests stub global fetch but do not advance the production
    // spacing timer; scheduler-specific tests cover spacing with an injected clock.
    minTimeMs: process.env.VITEST ? 0 : REVOLUTX_MIN_TIME_MS,
  });

  // Circuit breaker para endpoints rotos
  private circuitBreakers = new Map<string, {
    isOpen: boolean;
    openedAt: number;
    retryAfter: number;
    failureCount: number;
  }>();

  private pairMetadataCache: Map<string, PairMetadata> = new Map();
  private pairConstraintsCache = new Map<string, { value: RevolutXPairConstraints; expiresAt: number }>();

  private async signedGetJson<T>(path: string, params?: Record<string, string | number | undefined>, orderedKeys?: string[], retryable = true): Promise<T> {
    if (!this.initialized) throw new Error('Revolut X client not initialized');

    const queryString = params && orderedKeys ? this.buildQueryString(params, orderedKeys) : '';
    try {
      const response = await this.signedFetch({
        method: 'GET',
        path,
        queryString,
        priority: REVOLUTX_PRIORITY.P3_HISTORY,
        retryable,
      });
      if (!response.ok) {
        const statusText = typeof response.statusText === "string" ? response.statusText.trim() : "";
        throw new Error(
          statusText
            ? `RevolutX API error ${response.status} ${statusText}`
            : `RevolutX API error ${response.status}`,
        );
      }
      return (await response.json()) as T;
    } catch (error: any) {
      console.error('[revolutx] signedGetJson error:', { path, error: error.message });
      throw error;
    }
  }

  private parseNumeric(val: any): number {
    if (val === null || val === undefined) return NaN;
    if (typeof val === 'number') return val;
    if (typeof val === 'string') return parseFloat(val);
    return NaN;
  }

  // Executable microstructure: max age of venue metadata.timestamp for a
  // bilateral book to be trusted for maker pricing (fail-closed beyond it).
  private static readonly EXEC_BOOK_MAX_AGE_MS = 60_000;
  // Region del venue de la cuenta (documentación oficial: region=EEA).
  private static readonly PUBLIC_REGION = 'EEA';
  // 429 Retry-After is documented in MILLISECONDS — one bounded retry.
  private static readonly PUBLIC_429_MAX_WAIT_MS = 2_000;

  // Reloj inyectable para tests (frescura del book frente a metadata.timestamp).
  private nowMs(): number { return Date.now(); }

  // Public endpoints (official contract): /api/1.0/public/* and
  // /api/2.0/public/* — no auth. Rate limit: 1 req/s per docs; on 429 the
  // Retry-After header (ms) is honored with a single bounded retry.
  private async publicGetJson<T>(path: string, params?: Record<string, string | number | undefined>, orderedKeys?: string[]): Promise<T> {
    const queryString = params && orderedKeys ? this.buildQueryString(params, orderedKeys) : '';
    const url = `${API_BASE_URL}${path}${queryString ? `?${queryString}` : ''}`;
    const doFetch = () => fetch(url, {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(10000),
    });
    let res = await doFetch();
    if (res.status === 429) {
      const retryMs = this.parseNumeric(res.headers?.get?.('retry-after'));
      const wait = Number.isFinite(retryMs) && retryMs > 0
        ? Math.min(retryMs, RevolutXService.PUBLIC_429_MAX_WAIT_MS)
        : 250;
      await new Promise((r) => setTimeout(r, wait));
      res = await doFetch();
    }
    if (!res.ok) throw new Error(`RevolutX public API error ${res.status}`);
    return (await res.json()) as T;
  }

  // Normaliza símbolos de venue ('BTC-USD' | 'BTC/USD' | 'btc/usd') → 'BTC/USD'.
  private normalizeVenueSymbol(sym: any): string {
    return String(sym ?? '').replace('-', '/').toUpperCase();
  }

  // Valida un top-of-book bilateral: finito>0, no cruzado, fresco y región
  // correcta. Devuelve los niveles o null (fuente rechazada).
  private validateExecutableBook(bid: number, ask: number, tsMs: number, region: string | undefined): { bid: number; ask: number; tsMs: number } | null {
    if (!Number.isFinite(bid) || !Number.isFinite(ask) || bid <= 0 || ask <= 0) return null;
    if (bid >= ask) return null; // book cruzado — no ejecutable
    if (region !== undefined && region !== '' && region !== RevolutXService.PUBLIC_REGION) return null;
    if (!Number.isFinite(tsMs) || tsMs <= 0) return null;
    if (this.nowMs() - tsMs > RevolutXService.EXEC_BOOK_MAX_AGE_MS) return null;
    if (tsMs - this.nowMs() > RevolutXService.EXEC_BOOK_MAX_AGE_MS) return null; // futuro
    return { bid, ask, tsMs };
  }

  // Top-of-book parseado + metadatos. Formas oficiales soportadas:
  //  v2 publico: {data:{asks:[{price,quantity,count}],bids:[...]},metadata:{region,timestamp_ms}}
  //  v1 publico: {data:{asks:[{p,q,s,aid,pc,ve,...}],bids:[...]},metadata:{timestamp:ISO,region}}
  //  v1 firmado: igual que v1 pero timestamps epoch ms.
  // Devuelve también la prueba de par/venue embebida en los niveles v1.
  private parseOrderBookTop(data: any, base: string, quote: string):
    { bid?: number; ask?: number; tsMs?: number; region?: string; pairVerified: boolean } {
    const book = data?.data && (data.data.asks || data.data.bids) ? data.data : data;
    const bids = book?.bids || book?.bid || book?.buy || book?.buys || [];
    const asks = book?.asks || book?.ask || book?.sell || book?.sells || [];
    if (!Array.isArray(bids) || !Array.isArray(asks) || !bids.length || !asks.length) {
      return { pairVerified: false };
    }
    const lvlPrice = (lvl: any): number => Array.isArray(lvl)
      ? this.parseNumeric(lvl[0])
      : this.parseNumeric(lvl?.price ?? lvl?.p ?? lvl?.px ?? lvl?.rate ?? lvl?.value);
    const bid = lvlPrice(bids[0]);
    const ask = lvlPrice(asks[0]);

    // Prueba de par/venue: los niveles v1 llevan aid/pc/ve embebidos.
    const topLevels = [bids[0], asks[0]];
    let pairVerified = false;
    if (topLevels.every((l: any) => l && typeof l === 'object' && !Array.isArray(l) && (l.aid !== undefined || l.pc !== undefined))) {
      pairVerified = topLevels.every((l: any) =>
        String(l.aid).toUpperCase() === base.toUpperCase() &&
        String(l.pc).toUpperCase() === quote.toUpperCase() &&
        (l.ve === undefined || l.ve === 'REVX'));
    }

    const tsRaw = data?.metadata?.timestamp;
    const tsMs = typeof tsRaw === 'string' ? Date.parse(tsRaw) : this.parseNumeric(tsRaw);
    const region = data?.metadata?.region;
    return {
      bid: Number.isFinite(bid) && bid > 0 ? bid : undefined,
      ask: Number.isFinite(ask) && ask > 0 ? ask : undefined,
      tsMs: Number.isFinite(tsMs) && tsMs > 0 ? tsMs : undefined,
      region: typeof region === 'string' ? region : undefined,
      pairVerified,
    };
  }

  private constructor() {}

  private generateClientOrderId(): string {
    // RevolutX order endpoint is Coinbase-style; it expects a UUID client_order_id.
    // Using a non-UUID value is rejected with "Invalid client order ID".
    if (typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
    // Fallback for older runtimes
    const bytes = crypto.randomBytes(16);
    bytes[6] = (bytes[6] & 0x0f) | 0x40; // version 4
    bytes[8] = (bytes[8] & 0x3f) | 0x80; // variant 10
    const hex = bytes.toString("hex");
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }

  public static getInstance(): RevolutXService {
    if (!RevolutXService.instance) {
      RevolutXService.instance = new RevolutXService();
    }
    return RevolutXService.instance;
  }

  private checkCircuitBreaker(endpoint: string): boolean {
    const breaker = this.circuitBreakers.get(endpoint);
    if (!breaker) return false;
    
    const now = Date.now();
    if (breaker.isOpen && now < breaker.retryAfter) {
      return true; // Still in cooldown
    }
    
    if (breaker.isOpen && now >= breaker.retryAfter) {
      // Try to close circuit breaker
      this.circuitBreakers.delete(endpoint);
      console.log(`[revolutx] Circuit breaker closed for ${endpoint}`);
      return false;
    }
    
    return false;
  }

  private recordFailure(endpoint: string): void {
    const now = Date.now();
    const breaker = this.circuitBreakers.get(endpoint) || {
      isOpen: false,
      openedAt: 0,
      retryAfter: 0,
      failureCount: 0
    };
    
    breaker.failureCount++;
    
    // Open circuit breaker after 3 failures
    if (breaker.failureCount >= 3 && !breaker.isOpen) {
      breaker.isOpen = true;
      breaker.openedAt = now;
      breaker.retryAfter = now + (5 * 60 * 1000); // 5 minutes
      this.circuitBreakers.set(endpoint, breaker);
      console.log(`[revolutx] Circuit breaker OPENED for ${endpoint} (retry after 5 minutes)`);
      
      // Send alert about circuit breaker
      const alert = ErrorAlertService.createFromError(
        new Error(`Circuit breaker opened for ${endpoint} after ${breaker.failureCount} failures`),
        'API_ERROR',
        'HIGH',
        'recordFailure',
        'server/services/exchanges/RevolutXService.ts',
        'unknown',
        { endpoint, failureCount: breaker.failureCount, retryAfter: new Date(breaker.retryAfter).toISOString() }
      );
      errorAlertService.sendCriticalError(alert);
    }
    
    this.circuitBreakers.set(endpoint, breaker);
  }

  initialize(config: ExchangeConfig): void {
    if (!config.apiKey || !config.privateKey) {
      throw new Error('Revolut X requires apiKey and privateKey (Ed25519 PEM)');
    }
    this.apiKey = config.apiKey;
    this.privateKey = this.normalizePemKey(config.privateKey);
    this.initialized = true;
    console.log('[revolutx] Initialized with Ed25519 authentication');
  }

  private normalizePemKey(key: string): string {
    const trimmed = key.trim();
    if (trimmed.includes('\n')) {
      return trimmed;
    }
    
    const beginPrivate = '-----BEGIN PRIVATE KEY-----';
    const endPrivate = '-----END PRIVATE KEY-----';
    const beginPublic = '-----BEGIN PUBLIC KEY-----';
    const endPublic = '-----END PUBLIC KEY-----';
    
    let cleaned = trimmed
      .replace(beginPrivate, '')
      .replace(endPrivate, '')
      .replace(beginPublic, '')
      .replace(endPublic, '')
      .replace(/\s+/g, '');
    
    const isPrivate = trimmed.includes('PRIVATE');
    const begin = isPrivate ? beginPrivate : beginPublic;
    const end = isPrivate ? endPrivate : endPublic;
    
    return `${begin}\n${cleaned}\n${end}`;
  }

  isInitialized(): boolean {
    return this.initialized;
  }

  private sign(method: string, path: string, queryString?: string, body?: string): { timestamp: string; signature: string } {
    const timestamp = Date.now().toString();
    const message = timestamp + method.toUpperCase() + path + (queryString || '') + (body || '');
    
    try {
      if (!this.privateKey) {
        throw new Error('Private key not initialized');
      }
      const signatureBuffer = crypto.sign(null, Buffer.from(message), this.privateKey);
      return {
        timestamp,
        signature: signatureBuffer.toString('base64')
      };
    } catch (error: any) {
      console.error('[revolutx] Signing error:', error.message);
      throw new Error(`Failed to sign request: ${error.message}`);
    }
  }

  private getHeaders(method: string, path: string, queryString?: string, body?: string): Record<string, string> {
    const { timestamp, signature } = this.sign(method, path, queryString, body);
    return {
      'Content-Type': 'application/json',
      'X-Revx-API-Key': this.apiKey || '',
      'X-Revx-Timestamp': timestamp,
      'X-Revx-Signature': signature
    };
  }

  private buildQueryString(params: Record<string, string | number | undefined>, orderedKeys: string[]): string {
    const parts: string[] = [];
    for (const key of orderedKeys) {
      const value = params[key];
      if (value === undefined || value === null || value === '') continue;
      parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(value))}`);
    }
    return parts.join('&');
  }

  private async signedFetch(input: {
    method: "GET" | "POST" | "DELETE";
    path: string;
    queryString?: string;
    body?: string;
    priority: RevolutXPriority;
    endpoint?: string;
    singleFlight?: boolean;
    retryable?: boolean;
  }): Promise<ScheduledHttpResponse> {
    const endpoint = input.endpoint ?? input.path;
    if (this.checkCircuitBreaker(endpoint)) {
      throw new Error(`RevolutX circuit breaker open for ${endpoint}`);
    }

    const queryString = input.queryString ?? '';
    const fullUrl = `${API_BASE_URL}${input.path}${queryString ? `?${queryString}` : ''}`;
    const method = input.method.toUpperCase();

    return this.requestScheduler.schedule({
      method,
      endpoint,
      priority: input.priority,
      retryable: input.retryable,
      singleFlightKey: method === 'GET' && input.singleFlight !== false
        ? normalizeSingleFlightKey(method, input.path, queryString)
        : undefined,
      onAuthFailure: failedEndpoint => this.recordFailure(failedEndpoint),
      requestFactory: () => ({
        url: fullUrl,
        init: {
          method,
          headers: this.getHeaders(method, input.path, queryString, input.body ?? ''),
          ...(input.body !== undefined ? { body: input.body } : {}),
        },
      }),
    });
  }

  async listPrivateTrades(params: {
    symbol: string;
    startMs?: number;
    endMs?: number;
    cursor?: string;
    limit?: number;
    debug?: boolean;
  }): Promise<{ trades: any[]; nextCursor?: string }> {
    if (!this.initialized) throw new Error('Revolut X client not initialized');

    const symbol = params.symbol;
    const path = `/api/1.0/trades/private/${symbol}`;

    const queryString = this.buildQueryString(
      {
        start_date: params.startMs,
        end_date: params.endMs,
        cursor: params.cursor,
        limit: params.limit,
      },
      ['start_date', 'end_date', 'cursor', 'limit']
    );

    try {
      const response = await this.signedFetch({
        method: 'GET',
        path,
        queryString,
        priority: REVOLUTX_PRIORITY.P1_RECONCILIATION,
      });

      if (!response.ok) {
        const errorText = await response.text();
        if (params.debug) {
          console.error('[revolutx] listPrivateTrades DEBUG:', {
            status: response.status,
            path,
            queryString,
          });
        }
        console.error('[revolutx] listPrivateTrades response:', response.status, errorText);
        throw new Error(`RevolutX API error ${response.status}: ${errorText}`);
      }

      const data = await response.json() as any;

      const trades = Array.isArray(data)
        ? data
        : (data.data || data.trades || data.items || []);

      const nextCursor =
        data?.metadata?.next_cursor ||
        data?.metadata?.nextCursor ||
        data?.metadata?.cursor ||
        data?.next_cursor ||
        data?.nextCursor ||
        undefined;

      return { trades, nextCursor };
    } catch (error: any) {
      console.error('[revolutx] listPrivateTrades error:', error.message);
      throw error;
    }
  }

  getRateLimiterStats() {
    return this.requestScheduler.getStats();
  }

  async getBalance(): Promise<Record<string, number>> {
    if (!this.initialized) throw new Error('Revolut X client not initialized');

    // Check balance cache first; concurrent misses share ONE upstream call
    // (single-flight coalescing, LOW_API doctrine).
    const cached = balanceCache.get('revolutx');
    if (cached) return cached;

    return balanceCache.getOrFetchCoalesced('revolutx', async () => {
      const path = '/api/1.0/balances';

      try {
        const response = await this.signedFetch({
          method: 'GET',
          path,
          priority: REVOLUTX_PRIORITY.P2_BALANCE,
        });

        if (!response.ok) {
          const errorText = await response.text();
          console.error('[revolutx] getBalance response:', response.status, errorText);
          throw new Error(`Revolut X API error: ${response.status} - ${errorText}`);
        }

        const data = await response.json() as any[];
        const balances: Record<string, number> = {};

        for (const item of data) {
          const currency = item.currency || item.asset;
          const available = parseFloat(item.available || item.balance || '0');
          if (currency) {
            balances[currency] = available;
          }
        }

        console.log('[revolutx] Balances fetched:', Object.keys(balances).length, 'currencies');
        return balances;
      } catch (error: any) {
        console.error('[revolutx] getBalance error:', error.message);
        throw error;
      }
    });
  }

  async getTicker(pair: string): Promise<Ticker> {
    const symbol = this.formatPair(pair);
    const [base, quote] = pair.split('/');
    const want = `${base.toUpperCase()}/${quote.toUpperCase()}`;

    let book: { bid: number; ask: number; tsMs: number } | undefined;
    let bookSource = '';
    let last: number | undefined;
    let lastSource = '';
    let lastTsMs: number | undefined;
    let volume24h: number | undefined;
    let region: string | undefined;
    let lastError: any;

    // ── 1) Executable book — v2 publico: /api/2.0/public/order-book?limit&region
    //    Niveles {price,quantity,count}; metadata {region, timestamp_ms}. Sin auth.
    try {
      const ob = await this.publicGetJson<any>(`/api/2.0/public/order-book/${symbol}`,
        { limit: 1, region: RevolutXService.PUBLIC_REGION }, ['limit', 'region']);
      const top = this.parseOrderBookTop(ob, base, quote);
      const v = top.bid !== undefined && top.ask !== undefined && top.tsMs !== undefined
        ? this.validateExecutableBook(top.bid, top.ask, top.tsMs, top.region)
        : null;
      if (v) { book = v; bookSource = 'public_order_book_v2'; region = top.region; }
    } catch (err: any) {
      lastError = err;
      console.warn(`[revolutx] public order-book v2 failed for ${pair}: ${err.message}`);
    }

    // ── 2) Executable book — v1 publico (máx 5 niveles, SIN params). Niveles
    //    llevan aid/pc/ve embebidos → exige par y venue correctos.
    if (!book) {
      try {
        const ob = await this.publicGetJson<any>(`/api/1.0/public/order-book/${symbol}`);
        const top = this.parseOrderBookTop(ob, base, quote);
        if (top.pairVerified && top.bid !== undefined && top.ask !== undefined && top.tsMs !== undefined) {
          const v = this.validateExecutableBook(top.bid, top.ask, top.tsMs, top.region);
          if (v) { book = v; bookSource = 'public_order_book_v1'; region = top.region; }
        }
      } catch (err: any) {
        lastError = err;
        console.warn(`[revolutx] public order-book v1 failed for ${pair}: ${err.message}`);
      }
    }

    // ── 3) Tickers PÚBLICOS (sin auth): match EXACTO de símbolo normalizado +
    //    región; bid/ask reales del venue sirven de book si frescos y coherentes;
    //    last_price/volume_24h informativos. Sin coincidencia exacta → rechazo,
    //    NUNCA rows[0] (riesgo de precio de otro par).
    if (!book || last === undefined) {
      try {
        const tk = await this.publicGetJson<any>(`/api/1.0/public/tickers`,
          { symbols: symbol, region: RevolutXService.PUBLIC_REGION }, ['symbols', 'region']);
        const rows = Array.isArray(tk?.data) ? tk.data : [];
        const matches = rows.filter((r: any) =>
          this.normalizeVenueSymbol(r?.symbol) === want &&
          (r?.region === undefined || r.region === RevolutXService.PUBLIC_REGION));
        if (matches.length === 1) {
          const rec = matches[0];
          const tsMs = this.parseNumeric(tk?.metadata?.timestamp);
          region = region ?? rec.region;
          if (!book) {
            const v = this.validateExecutableBook(this.parseNumeric(rec.bid), this.parseNumeric(rec.ask), tsMs, rec.region);
            if (v) { book = v; bookSource = 'public_tickers'; }
          }
          const lp = this.parseNumeric(rec.last_price ?? rec.last);
          if (last === undefined && Number.isFinite(lp) && lp > 0) { last = lp; lastSource = 'public_tickers'; lastTsMs = tsMs; }
          const vol = this.parseNumeric(rec.volume_24h);
          if (Number.isFinite(vol)) volume24h = vol;
        }
      } catch (err: any) {
        lastError = err;
        console.warn(`[revolutx] public tickers failed for ${pair}: ${err.message}`);
      }
    }

    // ── 4) last-trades públicos: el trade MÁS RECIENTE del par (aid+pc), con su
    //    timestamp ISO — precio informativo, nunca book ejecutable.
    if (last === undefined) {
      try {
        const lt = await this.publicGetJson<any>('/api/1.0/public/last-trades');
        const recs = (Array.isArray(lt?.data) ? lt.data : [])
          .filter((r: any) => String(r?.aid).toUpperCase() === base.toUpperCase()
            && String(r?.pc).toUpperCase() === quote.toUpperCase()
            && (r?.ve === undefined || r.ve === 'REVX'));
        recs.sort((a: any, b: any) => Date.parse(b?.tdt ?? '') - Date.parse(a?.tdt ?? ''));
        const px = recs[0] ? this.parseNumeric(recs[0].p) : NaN;
        if (Number.isFinite(px) && px > 0) {
          last = px; lastSource = 'public_last_trades';
          lastTsMs = recs[0]?.tdt ? Date.parse(recs[0].tdt) : undefined;
        }
      } catch (err: any) {
        lastError = err;
        console.warn(`[revolutx] public last-trades failed for ${pair}: ${err.message}`);
      }
    }

    // ── 5) Fallbacks FIRMADOS — solo si las rutas públicas no dieron book.
    //    Mismo contrato de match exacto y validación bilateral.
    if (!book) {
      try {
        const tk = await this.signedGetJson<any>('/api/1.0/tickers', { symbols: symbol }, ['symbols'], false);
        const rows = Array.isArray(tk?.data) ? tk.data : [];
        const matches = rows.filter((r: any) => this.normalizeVenueSymbol(r?.symbol) === want);
        if (matches.length === 1) {
          const rec = matches[0];
          const tsMs = this.parseNumeric(tk?.metadata?.timestamp);
          const v = this.validateExecutableBook(this.parseNumeric(rec.bid), this.parseNumeric(rec.ask), tsMs, rec.region);
          if (v) {
            book = v; bookSource = 'tickers_auth';
            const lp = this.parseNumeric(rec.last_price ?? rec.last);
            if (last === undefined && Number.isFinite(lp) && lp > 0) { last = lp; lastSource = 'tickers_auth'; lastTsMs = tsMs; }
            const vol = this.parseNumeric(rec.volume_24h);
            if (Number.isFinite(vol)) volume24h = vol;
          }
        }
      } catch (err: any) {
        lastError = err;
        console.warn(`[revolutx] auth tickers failed for ${pair}: ${err.message}`);
      }
    }
    if (!book) {
      try {
        const ob = await this.signedGetJson<any>(`/api/1.0/order-book/${symbol}`, { limit: 1 }, ['limit'], false);
        const top = this.parseOrderBookTop(ob, base, quote);
        if (top.bid !== undefined && top.ask !== undefined && top.tsMs !== undefined) {
          const v = this.validateExecutableBook(top.bid, top.ask, top.tsMs, top.region);
          if (v) { book = v; bookSource = 'order_book_auth'; }
        }
      } catch (err: any) {
        lastError = err;
        console.warn(`[revolutx] auth order-book failed for ${pair}: ${err.message}`);
      }
    }

    // Fail-closed: sin book bilateral válido (coherente, fresco, par/venue
    // correctos) NO se sirve microestructura — nunca bid/ask sintéticos.
    if (!book) {
      throw new Error(`RevolutX ticker unavailable for ${pair}${lastError ? `: ${lastError.message}` : ' (no valid executable book)'}`);
    }

    return {
      bid: book.bid,
      ask: book.ask,
      last: last ?? (book.bid + book.ask) / 2, // informativo: mid del book real
      ...(volume24h !== undefined ? { volume24h } : {}),
      marketDataSource: `book:${bookSource}${lastSource ? `|last:${lastSource}` : ''}`,
      bookSource,
      ...(lastSource ? { priceSource: lastSource } : {}),
      sourceTsMs: lastTsMs ?? book.tsMs,
      bookTsMs: book.tsMs,
      ...(region ? { region } : {}),
    };
  }

  private async getTickerFromOrderbook(pair: string): Promise<Ticker> {
    // DISABLED: Este endpoint NO EXISTE en RevolutX API (404)
    // El endpoint /api/1.0/orderbook devuelve "Endpoint GET /api/1.0/orderbook not found"
    throw new Error(`RevolutX orderbook endpoint does not exist (404). Use Kraken for market data.`);
  }

  async getOHLC(pair: string, interval: number = 5): Promise<OHLC[]> {
    const symbol = this.formatPair(pair);

    // Official contract: GET /api/1.0/public/candles/{symbol}?interval=<min>
    // exists PUBLIC (verified vs developer.revolut.com docs + live probe);
    // signed GET /api/1.0/candles/{symbol} kept as fallback only.
    // Response {data:[{start(ms),open,high,low,close,volume}]}.
    const candidates: Array<{ path: string; signed: boolean }> = [
      { path: `/api/1.0/public/candles/${symbol}`, signed: false },
      { path: `/api/1.0/candles/${symbol}`, signed: true },
    ];

    let lastErr: any;
    for (const cand of candidates) {
      try {
        const data = cand.signed
          ? await this.signedGetJson<any>(cand.path, { interval }, ['interval'])
          : await this.publicGetJson<any>(cand.path, { interval, region: RevolutXService.PUBLIC_REGION }, ['interval', 'region']);

        const rows = Array.isArray(data)
          ? data
          : (data?.data || data?.candles || data?.items || []);

        if (!Array.isArray(rows)) return [];

        const parsed: OHLC[] = [];
        for (const r of rows) {
          // Common shapes:
          // - [time, open, high, low, close, volume]
          // - { t, o, h, l, c, v }
          // - { time/start, open, high, low, close, volume }
          if (Array.isArray(r) && r.length >= 6) {
            const t = this.parseNumeric(r[0]);
            const o = this.parseNumeric(r[1]);
            const h = this.parseNumeric(r[2]);
            const l = this.parseNumeric(r[3]);
            const c = this.parseNumeric(r[4]);
            const v = this.parseNumeric(r[5]);
            if ([t, o, h, l, c].every((x) => Number.isFinite(x))) {
              parsed.push({ time: t, open: o, high: h, low: l, close: c, volume: Number.isFinite(v) ? v : 0 });
            }
            continue;
          }

          const tRaw = this.parseNumeric(r?.time ?? r?.t ?? r?.start ?? r?.start_time ?? r?.ts);
          // Official `start` is int64 ms; OHLC.time contract is seconds (Kraken parity).
          const t = Number.isFinite(tRaw) && tRaw > 1e12 ? tRaw / 1000 : tRaw;
          const o = this.parseNumeric(r?.open ?? r?.o);
          const h = this.parseNumeric(r?.high ?? r?.h);
          const l = this.parseNumeric(r?.low ?? r?.l);
          const c = this.parseNumeric(r?.close ?? r?.c);
          const v = this.parseNumeric(r?.volume ?? r?.v);

          if ([t, o, h, l, c].every((x) => Number.isFinite(x))) {
            parsed.push({ time: t, open: o, high: h, low: l, close: c, volume: Number.isFinite(v) ? v : 0 });
          }
        }

        return parsed;
      } catch (err: any) {
        lastErr = err;
      }
    }

    console.warn(`[revolutx] getOHLC failed for ${pair}: ${lastErr?.message || 'unknown error'}`);
    return [];
  }

  async placeOrder(params: {
    pair: string;
    type: "buy" | "sell";
    ordertype: string;
    price?: string;
    volume: string;
    clientOrderId?: string; // CRITICAL: Use caller-provided clientOrderId for ID linking
    executionInstruction?: "post_only" | "allow_taker"; // Revolut X execution instructions
  }): Promise<OrderResult> {
    if (!this.initialized) throw new Error('Revolut X client not initialized');

    // SAFETY: Validate volume is finite before sending to API (prevents Infinity/NaN errors)
    const volumeNum = parseFloat(params.volume);
    if (!Number.isFinite(volumeNum) || volumeNum <= 0) {
      console.error('[revolutx] placeOrder BLOCKED: Invalid volume', { 
        volume: params.volume, 
        volumeNum,
        pair: params.pair,
        type: params.type
      });
      return {
        success: false,
        error: `Invalid volume: ${params.volume} (must be finite positive number)`,
        submissionState: "REJECTED" as SubmissionState,
      };
    }

    balanceCache.invalidate('revolutx');
    const path = '/api/1.0/orders';
    const symbol = this.formatPair(params.pair);

    // CRITICAL FIX: Use caller-provided clientOrderId if available, otherwise generate new one
    // This ensures the tradingEngine's clientOrderId propagates to the exchange for ID linking
    const clientOrderId = params.clientOrderId || this.generateClientOrderId();
    console.log(`[revolutx] Using clientOrderId: ${clientOrderId} (caller-provided: ${!!params.clientOrderId})`);
    
    const orderBody: any = {
      client_order_id: clientOrderId,
      symbol: symbol,
      side: params.type.toUpperCase(),
      order_configuration: {}
    };
    
    if (params.ordertype === 'market') {
      orderBody.order_configuration.market = {
        base_size: params.volume
      };
    } else {
      orderBody.order_configuration.limit = {
        base_size: params.volume,
        price: params.price,
        ...(params.executionInstruction ? { execution_instruction: params.executionInstruction } : {}),
      };
    }
    
    const body = JSON.stringify(orderBody);

    console.log('[revolutx] Placing order:', JSON.stringify(orderBody, null, 2));

    try {
      const response = await this.signedFetch({
        method: 'POST',
        path,
        body,
        priority: REVOLUTX_PRIORITY.P0_EXECUTION,
        singleFlight: false,
      });
      
      const data = await response.json() as any;
      
      if (!response.ok) {
        console.error('[revolutx] placeOrder error response:', data);
        // R10.8-3: Only an explicit, unequivocal HTTP status where a successfully-parsed
        // body demonstrates the order was rejected/never created maps to REJECTED.
        // Everything else — including statuses whose semantics leave doubt about whether
        // the POST reached/created state on the exchange (408 timeout, 409 conflict,
        // 425 too-early, 429 rate-limited) and all 5xx — MUST be AMBIGUOUS.
        // Principle: if there is doubt the POST could have landed, AMBIGUOUS.
        const UNEQUIVOCAL_REJECTION_STATUSES = new Set([400, 401, 403, 404, 422]);
        const submissionState: SubmissionState = UNEQUIVOCAL_REJECTION_STATUSES.has(response.status)
          ? "REJECTED"
          : "AMBIGUOUS";
        return {
          success: false,
          error: data.message || data.error || data.description || `HTTP ${response.status}`,
          submissionState,
        };
      }
      
      // RevolutX wraps response in { data: { venue_order_id, client_order_id, state, ... } }
      // Unwrap if needed
      const orderData = data.data || data;
      
      // R10.5: Extract the REAL exchange order ID - NEVER fall back to clientOrderId
      // RevolutX returns the order ID in 'venue_order_id' field (NOT 'id' or 'order_id')
      const exchangeOrderId = orderData.venue_order_id || orderData.id || orderData.order_id;
      // R10.5: No clientOrderId fallback — if no exchange ID, it stays null
      const resolvedOrderId = exchangeOrderId || null;
      
      // MANDATORY LOGGING: Track exactly what RevolutX returns
      console.log(`[revolutx] placeOrder RESPONSE: { venue_order_id: ${orderData.venue_order_id}, state: ${orderData.state}, client_order_id: ${orderData.client_order_id}, clientOrderId: ${clientOrderId} }`);
      console.log('[revolutx] Order placed successfully:', resolvedOrderId);
      console.log('[revolutx] Order response data:', JSON.stringify(data, null, 2));
      
      // R10.5: If we don't have a real exchange order ID, this is a problem
      if (!exchangeOrderId) {
        console.error(`[revolutx] WARNING: No exchange order ID returned! venue_order_id=${orderData.venue_order_id}, id=${orderData.id}. FillWatcher will not be able to query order status.`);
      }
      
      // For market orders, Revolut X may not return executed_price immediately
      // Check both wrapped and unwrapped fields
      let executedPrice = parseFloat(orderData.executed_price || orderData.average_price || orderData.price || '0');

      const executedVolume = parseFloat(orderData.executed_size || orderData.filled_size || orderData.quantity || params.volume);
      const rawExecutedValue = orderData.executed_value || orderData.executed_notional || orderData.executed_quote_size || orderData.filled_value;
      const executedValue = parseFloat(rawExecutedValue || '0');

      // If API gives us value + size but no price, derive it.
      if ((!Number.isFinite(executedPrice) || executedPrice <= 0) && Number.isFinite(executedValue) && executedValue > 0 && Number.isFinite(executedVolume) && executedVolume > 0) {
        executedPrice = executedValue / executedVolume;
        console.log(`[revolutx] Executed price derived from value/size: ${executedPrice}`);
      }

      // If state=filled but no price, fetch order details to get execution price
      if ((!Number.isFinite(executedPrice) || executedPrice <= 0) && exchangeOrderId && orderData.state === 'filled') {
        console.log(`[revolutx] Order state=filled but no price in response. Fetching order details...`);
        try {
          const orderDetails = await this.getOrder(exchangeOrderId);
          if (orderDetails && orderDetails.averagePrice && orderDetails.averagePrice > 0) {
            executedPrice = orderDetails.averagePrice;
            console.log(`[revolutx] Got executed price from getOrder: ${executedPrice}`);
          } else if (orderDetails && orderDetails.executedValue && orderDetails.filledSize && orderDetails.filledSize > 0) {
            executedPrice = orderDetails.executedValue / orderDetails.filledSize;
            console.log(`[revolutx] Derived executed price from getOrder: ${executedPrice}`);
          }
        } catch (fetchErr: any) {
          console.warn(`[revolutx] Failed to fetch order details for price: ${fetchErr.message}`);
        }
      }

      // If order was ACCEPTED by exchange but price couldn't be determined,
      // return success with pendingFill flag so the engine can reconcile using fills.
      if (!Number.isFinite(executedPrice) || executedPrice <= 0) {
        // R10.5: Use exchangeOrderId only — NO clientOrderId fallback for venueOrderId
        const venueOrderIdForFillWatcher = exchangeOrderId;
        console.warn(`[revolutx] Order SUBMITTED but executed price not available. Marking as pendingFill.`);
        console.log(`[revolutx] PENDING_FILL IDs: exchangeOrderId=${exchangeOrderId}, venueOrderIdForFillWatcher=${venueOrderIdForFillWatcher}, clientOrderId=${clientOrderId}`);
        return {
          success: true,
          pendingFill: true,
          orderId: venueOrderIdForFillWatcher, // MUST be the real exchange order ID for FillWatcher
          txid: venueOrderIdForFillWatcher,
          clientOrderId: clientOrderId,
          submissionState: "ACCEPTED" as SubmissionState,
          // price is undefined - must be resolved via reconcile
          volume: executedVolume,
        };
      }

      const executedCost = executedPrice > 0 && executedVolume > 0 ? executedPrice * executedVolume : executedValue;
      
      // R10.5: orderId is the real exchange order ID only — no clientOrderId fallback
      return {
        success: true,
        orderId: resolvedOrderId,
        txid: resolvedOrderId,
        clientOrderId: clientOrderId,
        submissionState: "ACCEPTED" as SubmissionState,
        price: executedPrice,
        volume: executedVolume,
        cost: executedCost
      };
    } catch (error: any) {
      console.error('[revolutx] placeOrder error:', error.message);
      // R10.6: Transport error after POST was sent → AMBIGUOUS, not REJECTED
      // The order may have been accepted by the exchange but the response was lost.
      return {
        success: false,
        error: error.message,
        submissionState: "AMBIGUOUS" as SubmissionState,
      };
    }
  }

  async cancelOrder(orderId: string): Promise<boolean> {
    if (!this.initialized) throw new Error('Revolut X client not initialized');

    const path = `/api/1.0/orders/${orderId}`;

    try {
      const response = await this.signedFetch({
        method: 'DELETE',
        path,
        priority: REVOLUTX_PRIORITY.P0_EXECUTION,
        singleFlight: false,
      });
      
      if (!response.ok) {
        const errorText = await response.text();
        console.error('[revolutx] cancelOrder error:', response.status, errorText);
        return false;
      }
      
      console.log('[revolutx] Order cancelled:', orderId);
      return true;
    } catch (error: any) {
      console.error('[revolutx] cancelOrder error:', error.message);
      return false;
    }
  }

  normalizeRevolutXPairKey(pair: string): string {
    const normalized = pair.trim().toUpperCase().replace("/", "-");
    if (!/^[A-Z0-9]+-[A-Z0-9]+$/.test(normalized)) throw new Error(`Par Revolut X inválido: ${pair}`);
    return normalized;
  }

  private parseStrictDecimal(value: unknown, positive = true): number | null {
    if (typeof value !== "string" || !/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value.trim())) return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) && (positive ? parsed > 0 : parsed >= 0) ? parsed : null;
  }

  private decimalPrecision(value: string): number {
    return value.includes(".") ? value.split(".")[1].length : 0;
  }

  clearPairConstraintsCache(): void {
    this.pairConstraintsCache.clear();
  }

  async getPairConfigurations(): Promise<RevolutXPairConfigurationRaw[]> {
    const response = await this.signedGetJson<unknown>("/api/1.0/configuration/pairs", undefined, undefined, false);
    return extractRevolutXPairConfigurationEntries(response);
  }

  private async getPublicPairConfigurations(region: string): Promise<RevolutXPairConfigurationRaw[]> {
    const response = await fetch(`${API_BASE_URL}/api/1.0/public/configuration/pairs?region=${encodeURIComponent(region)}`);
    if (!response.ok) throw new Error(`RevolutX public configuration error ${response.status}`);
    const body = await response.json() as unknown;
    return extractRevolutXPairConfigurationEntries(body);
  }

  async resolveGridPairConstraints(pair: string, region = process.env.REVOLUTX_REGION || "EEA", options?: { publicOnly?: boolean }): Promise<RevolutXPairConstraints> {
    const normalizedPair = this.normalizeRevolutXPairKey(pair);
    const cacheKey = `${region}:${normalizedPair}`;
    const matchRaw = (entries: RevolutXPairConfigurationRaw[]) => entries.find(item => `${item.base}-${item.quote}`.toUpperCase() === normalizedPair);

    // 1. Intentar endpoint autenticado salvo en modo público explícito.
    // SHADOW usa publicOnly para no originar llamadas firmadas de planificación.
    if (!options?.publicOnly) {
      try {
        const authList = await this.getPairConfigurations();
        const authRaw = matchRaw(authList);
        if (authRaw) {
          const result = parseAndValidatePairConfiguration(authRaw, pair, normalizedPair, region, "revolut_x_authenticated_configuration_pairs");
          if (result.verified) {
            this.pairConstraintsCache.set(cacheKey, { value: result, expiresAt: result.expiresAt!.getTime() });
          }
          return result;
        }
      } catch (authErr) {
        console.warn("[revolutx] pair constraints authenticated resolution failed", {
          pair: normalizedPair,
          reason: sanitizeRevolutXConstraintError(authErr),
        });
      }
    }

    // 2. Endpoint público EEA si auth falla o no contiene el par / es inválido.
    try {
      const publicList = await this.getPublicPairConfigurations(region);
      const publicRaw = matchRaw(publicList);
      if (publicRaw) {
        const result = parseAndValidatePairConfiguration(publicRaw, pair, normalizedPair, region, `revolut_x_public_configuration_pairs_${region.toLowerCase()}`);
        if (result.verified) {
          this.pairConstraintsCache.set(cacheKey, { value: result, expiresAt: result.expiresAt!.getTime() });
        }
        return result;
      }
    } catch (publicErr) {
      console.warn("[revolutx] pair constraints public resolution failed", {
        pair: normalizedPair,
        region,
        reason: sanitizeRevolutXConstraintError(publicErr),
      });
    }

    // 3. Cache vigente verificada (sin renovar, sin usar tras expiresAt).
    const cached = this.pairConstraintsCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now() && cached.value.verified) {
      return cached.value;
    }

    // 4. Fail-closed.
    return failedConstraints(pair, normalizedPair, region, "PAIR_CONSTRAINTS_UNAVAILABLE");
  }

  async loadPairMetadata(pairs: string[]): Promise<void> {
    console.log(`[revolutx] Loading pair metadata for: ${pairs.join(', ')}`);

    if (pairs.length === 0) {
      console.log(`[revolutx] Pair metadata loaded: 0/0 pairs resolved`);
      return;
    }

    const region = process.env.REVOLUTX_REGION || "EEA";

    // R10.8-4 / REV-C12F: Invalidate both caches for the requested pairs BEFORE attempting
    // the refresh. Fail-closed: if the refresh fails, getPairMetadata() → null and
    // readiness must see a BLOCKER, not silently reuse old data.
    for (const pair of pairs) {
      this.pairMetadataCache.delete(pair);
      try {
        const normalizedPair = this.normalizeRevolutXPairKey(pair);
        this.pairConstraintsCache.delete(`${region}:${normalizedPair}`);
      } catch {
        // Invalid pair format — parseAndValidatePairConfiguration will reject it cleanly.
      }
    }

    // BATCH: fetch configuration/pairs ONCE (auth), then ONCE (public fallback if auth failed).
    // Resolve ALL requested pairs locally from the fetched list.
    // Maximum requests per execution: 1 auth + 1 public = 2.
    let configEntries: RevolutXPairConfigurationRaw[] | null = null;
    let configSource: string | null = null;

    // 1. Single authenticated request.
    try {
      configEntries = await this.getPairConfigurations();
      configSource = "revolut_x_authenticated_configuration_pairs";
    } catch (authErr) {
      console.warn("[revolutx] batch metadata: authenticated configuration/pairs failed", {
        reason: sanitizeRevolutXConstraintError(authErr),
      });
    }

    // 2. Single public request ONLY if auth failed.
    if (!configEntries) {
      try {
        configEntries = await this.getPublicPairConfigurations(region);
        configSource = `revolut_x_public_configuration_pairs_${region.toLowerCase()}`;
      } catch (publicErr) {
        console.warn("[revolutx] batch metadata: public configuration/pairs failed", {
          region,
          reason: sanitizeRevolutXConstraintError(publicErr),
        });
      }
    }

    // 3. If both failed → fail-closed for ALL pairs.
    if (!configEntries) {
      console.error(`[revolutx] Batch metadata: both auth and public endpoints failed — 0/${pairs.length} resolved`);
      throw new Error(`REVOLUTX_METADATA_REFRESH_FAILED: no configuration/pairs endpoint available (0/${pairs.length})`);
    }

    // 4. Resolve ALL pairs locally from the fetched list.
    let successCount = 0;
    for (const pair of pairs) {
      let normalizedPair: string;
      try {
        normalizedPair = this.normalizeRevolutXPairKey(pair);
      } catch {
        console.error(`[revolutx] ${pair}: invalid pair format — metadata NOT cached`);
        continue;
      }

      const raw = configEntries.find(item => `${item.base}-${item.quote}`.toUpperCase() === normalizedPair);
      if (!raw) {
        console.error(`[revolutx] ${pair}: not found in ${configSource!} — metadata NOT cached (fail-closed)`);
        continue;
      }

      // Auth success is authoritative — no public fallback for individual pairs.
      const constraints = parseAndValidatePairConfiguration(raw, pair, normalizedPair, region, configSource!);
      if (!constraints.verified || constraints.quantityStep === null || constraints.minOrderBase === null) {
        console.error(`[revolutx] ${pair}: constraints not verified (reasonCode=${constraints.reasonCode}) — metadata NOT cached (fail-closed)`);
        continue;
      }

      // Cache the verified constraints.
      const cacheKey = `${region}:${normalizedPair}`;
      this.pairConstraintsCache.set(cacheKey, { value: constraints, expiresAt: constraints.expiresAt!.getTime() });

      // Build PairMetadata exclusively from verified RevolutXPairConstraints.
      this.pairMetadataCache.set(pair, {
        lotDecimals: constraints.quantityPrecision ?? this.decimalPrecisionFromStepPublic(constraints.quantityStep),
        orderMin: constraints.minOrderBase,
        pairDecimals: constraints.pricePrecision ?? this.decimalPrecisionFromStepPublic(constraints.priceTickSize ?? constraints.quantityStep),
        stepSize: constraints.quantityStep,
        baseStep: constraints.quantityStep,
        quoteStep: constraints.priceTickSize,
        quantityStep: constraints.quantityStep,
        minOrderBase: constraints.minOrderBase,
        minOrderQuote: constraints.minOrderQuote,
        maxOrderBase: constraints.maxOrderBase,
        baseCurrency: constraints.baseCurrency,
        quoteCurrency: constraints.quoteCurrency,
        status: constraints.status,
        region: constraints.region,
        constraintsSource: constraints.source,
        constraintsFetchedAt: constraints.fetchedAt,
        constraintsVerified: true,
      });

      successCount++;
      console.log(`[revolutx] ${pair}: metadata resolved — source=${constraints.source} quantityStep=${constraints.quantityStep} orderMin=${constraints.minOrderBase}`);
    }

    console.log(`[revolutx] Pair metadata loaded: ${successCount}/${pairs.length} pairs resolved`);

    // Throw only if ZERO pairs resolved so checkStructuralReadiness adds a blocker.
    // Partial failures are surfaced by per-pair hasMetadata() checks in checkRealReadiness.
    if (successCount === 0 && pairs.length > 0) {
      throw new Error(`REVOLUTX_METADATA_REFRESH_FAILED: no pairs could be resolved (0/${pairs.length})`);
    }
  }

  private decimalPrecisionFromStepPublic(step: number | null): number {
    if (step == null || !Number.isFinite(step) || step <= 0) return 8;
    const str = step.toString();
    if (str.includes("e-")) return parseInt(str.split("e-")[1], 10);
    return str.includes(".") ? str.split(".")[1].length : 0;
  }

  getPairMetadata(pair: string): PairMetadata | null {
    return this.pairMetadataCache.get(pair) || null;
  }

  getStepSize(pair: string): number | null {
    const metadata = this.pairMetadataCache.get(pair);
    return metadata ? metadata.stepSize : null;
  }

  getOrderMin(pair: string): number | null {
    const metadata = this.pairMetadataCache.get(pair);
    return metadata ? metadata.orderMin : null;
  }

  hasMetadata(pair: string): boolean {
    return this.pairMetadataCache.has(pair);
  }

  formatPair(pair: string): string {
    return pair.replace('/', '-');
  }

  normalizePairFromExchange(exchangePair: string): string {
    return exchangePair.replace('-', '/');
  }

  /**
   * Get a specific order by ID
   * Used by FillWatcher to check order status and get fill details
   */
  async getOrder(orderId: string): Promise<{
    id: string;
    clientOrderId?: string;
    symbol: string;
    side: string;
    status: string;
    filledSize?: number;
    filledSizeEvidence?: "venue_total" | "derived_or_missing";
    orderIdEvidence?: "venue_id" | "request_fallback";
    executedValue?: number;
    averagePrice?: number;
    createdAt?: Date;
  } | null> {
    if (!this.initialized) throw new Error('Revolut X client not initialized');

    const path = `/api/1.0/orders/${orderId}`;

    try {
      const response = await this.signedFetch({
        method: 'GET',
        path,
        priority: REVOLUTX_PRIORITY.P1_RECONCILIATION,
      });

      if (!response.ok) {
        if (response.status === 404) {
          console.log(`[revolutx] Order not found: ${orderId}`);
          return null;
        }
        const errorText = await response.text();
        console.error(`[revolutx] getOrder error: ${response.status} ${errorText}`);
        return null;
      }

      const data = await response.json() as any;
      console.log(`[revolutx] getOrder response:`, JSON.stringify(data, null, 2));

      // RevolutX may wrap response in { data: { ... } }
      const orderData = data?.data || data;

      const parseNum = (v: any): number => {
        if (v === null || v === undefined) return NaN;
        if (typeof v === 'number') return v;
        if (typeof v === 'string') return parseFloat(v);
        return NaN;
      };

      const rawFilledSize = orderData.filled_size ??
          orderData.executed_size ??
          orderData.filled_quantity ??
          orderData.filled_qty ??
          orderData.quantity_filled ??
          orderData.filledSize ??
          orderData.executedSize;
      const explicitFilledSize = readStrictVenueNumber(rawFilledSize);
      let filledSize = parseNum(rawFilledSize);

      let executedValue = parseNum(
        orderData.executed_value ??
          orderData.filled_value ??
          orderData.executed_notional ??
          orderData.executed_quote_size ??
          orderData.filled_quote_size ??
          orderData.executedValue ??
          orderData.filledValue
      );

      let averagePrice = parseNum(
        orderData.average_fill_price ??
          orderData.avg_fill_price ??
          orderData.average_price ??
          orderData.avg_price ??
          orderData.executed_price ??
          orderData.averagePrice ??
          orderData.avgPrice
      );

      // Some endpoints may return fills array; derive aggregates if present
      const fillsArr = orderData.fills || orderData.executions || orderData.trades;
      if (Array.isArray(fillsArr) && fillsArr.length > 0) {
        let sumQty = 0;
        let sumQuote = 0;
        for (const f of fillsArr) {
          const qty = parseNum(f.quantity ?? f.qty ?? f.size ?? f.executed_size ?? f.filled_size);
          const px = parseNum(f.price ?? f.px ?? f.rate);
          const quote = parseNum(f.executed_value ?? f.value ?? f.notional ?? f.quote);

          if (Number.isFinite(qty) && qty > 0) {
            sumQty += qty;
            if (Number.isFinite(quote) && quote > 0) {
              sumQuote += quote;
            } else if (Number.isFinite(px) && px > 0) {
              sumQuote += px * qty;
            }
          }
        }

        if ((!Number.isFinite(filledSize) || filledSize <= 0) && sumQty > 0) {
          filledSize = sumQty;
        }
        if ((!Number.isFinite(executedValue) || executedValue <= 0) && sumQuote > 0) {
          executedValue = sumQuote;
        }
      }

      if (!Number.isFinite(filledSize) || filledSize < 0) filledSize = 0;
      if (!Number.isFinite(executedValue) || executedValue < 0) executedValue = 0;

      if ((!Number.isFinite(averagePrice) || averagePrice <= 0) && filledSize > 0 && executedValue > 0) {
        averagePrice = executedValue / filledSize;
      }

      if (!Number.isFinite(averagePrice) || averagePrice < 0) averagePrice = 0;

      const statusRaw = orderData.status || orderData.state || orderData.order_status || orderData.order_state;
      const normalizedStatus = typeof statusRaw === 'string' ? statusRaw.toUpperCase() : 'UNKNOWN';

      const createdAt = (() => {
        if (orderData.created_at) return new Date(orderData.created_at);
        const createdDateMs = parseNum(orderData.created_date);
        if (Number.isFinite(createdDateMs) && createdDateMs > 0) return new Date(createdDateMs);
        return undefined;
      })();

      const venueOrderId = orderData.venue_order_id || orderData.id || orderData.order_id;
      return {
        id: venueOrderId || orderId,
        orderIdEvidence: typeof venueOrderId === "string" && venueOrderId.length > 0 && venueOrderId === venueOrderId.trim() ? "venue_id" : "request_fallback",
        filledSizeEvidence: explicitFilledSize > 0 && explicitFilledSize === filledSize ? "venue_total" : "derived_or_missing",
        clientOrderId: orderData.client_order_id,
        symbol: orderData.symbol || '',
        side: orderData.side || '',
        status: normalizedStatus,
        filledSize,
        executedValue,
        averagePrice,
        createdAt,
      };
    } catch (error: any) {
      console.error(`[revolutx] getOrder exception:`, error.message);
      return null;
    }
  }

  /**
   * Get recent fills/trades for the account
   * FillWatcher uses this to find fills matching pending orders
   */
  async getFills(params?: {
    symbol?: string;
    orderId?: string;
    limit?: number;
    /** strict: los errores de consulta se propagan como excepción en lugar de
     *  devolver [] — la reconciliación financiera exige distinguir "sin fills"
     *  de "no se pudo consultar". Los consumidores legacy no lo pasan. */
    strict?: boolean;
    startMs?: number;
    endMs?: number;
  }): Promise<Array<{
    fill_id: string;
    order_id: string;
    client_order_id?: string;
    symbol: string;
    side: string;
    price: number;
    quantity: number;
    fee?: number;
    fee_asset?: string;
    fee_evidence?: string;
    created_at: string;
  }>> {
    if (!this.initialized) throw new Error('Revolut X client not initialized');

    const fetchFromFillsEndpoint = async (p?: {
      limit?: number;
      startMs?: number;
      endMs?: number;
      orderId?: string;
    }): Promise<null | Array<{
      fill_id: string;
      order_id: string;
      client_order_id?: string;
      symbol: string;
      side: string;
      price: number;
      quantity: number;
      fee?: number;
      fee_asset?: string;
      fee_evidence?: string;
      created_at: string;
    }>> => {
      const path = '/api/1.0/fills';
      const queryParams: Record<string, string | number | undefined> = {
        limit: p?.limit || 50,
      };
      if (p?.orderId) queryParams.order_id = p.orderId;
      if (p?.startMs) queryParams.start_date = p.startMs;
      if (p?.endMs) queryParams.end_date = p.endMs;

      const queryString = this.buildQueryString(queryParams, ['order_id', 'start_date', 'end_date', 'limit']);
      try {
        const response = await this.signedFetch({
          method: 'GET',
          path,
          queryString,
          priority: REVOLUTX_PRIORITY.P1_RECONCILIATION,
        });

        if (!response.ok) {
          if (response.status === 404) {
            return null;
          }
          const errorText = await response.text();
          console.error(`[revolutx] getFills(/fills) error: ${response.status} ${errorText}`);
          if (params?.strict) throw new Error(`REVOLUTX_FILLS_UNAVAILABLE: HTTP ${response.status}`);
          return [];
        }

        const data = await response.json() as any;
        const fills = Array.isArray(data) ? data : (data.data || data.fills || data.items || []);

        return fills.map((f: any) => ({
          fill_id: params?.strict ? readStrictVenueFillId(f.id, f.fill_id, f.trade_id) : (f.id || f.fill_id || f.trade_id || `${f.created_at}-${f.price}`),
          order_id: f.order_id || '',
          client_order_id: f.client_order_id,
          symbol: f.symbol || '',
          side: f.side || '',
          price: params?.strict ? readStrictVenueNumber(f.price) : parseFloat(f.price || '0'),
          quantity: params?.strict ? readStrictVenueNumber(f.quantity ?? f.amount ?? f.size) : parseFloat(f.quantity || f.amount || f.size || '0'),
          ...(params?.strict ? readStrictFillFee(f) : { fee: parseFloat(f.fee || f.commission || '0') }),
          created_at: f.created_at || f.timestamp || new Date().toISOString(),
        }));
      } catch (error: any) {
        console.error(`[revolutx] getFills(/fills) exception:`, error.message);
        if (params?.strict) throw error instanceof Error ? error : new Error(String(error));
        return [];
      }
    };

    // If we have a symbol, use listPrivateTrades for that symbol
    if (params?.symbol) {
      try {
        const symbol = this.formatPair(params.symbol);
        const fillsFromEndpoint = await fetchFromFillsEndpoint({
          limit: params.limit || 50,
          startMs: params.startMs,
          endMs: params.endMs,
          orderId: params.orderId,
        });

        if (fillsFromEndpoint && fillsFromEndpoint.length > 0) {
          const want = symbol.toUpperCase();
          const alt = params.symbol.replace('/', '-').toUpperCase();
          return fillsFromEndpoint.filter(f => {
            const s = (f.symbol || '').toUpperCase();
            return s === want || s === alt;
          });
        }

        const result = await this.listPrivateTrades({
          symbol,
          startMs: params.startMs,
          endMs: params.endMs,
          limit: params.limit || 50,
        });

        return result.trades.map((t: any) => {
          const tsRaw = t?.tdt ?? t?.timestamp ?? t?.time ?? t?.created_at;
          const tsNum = typeof tsRaw === 'string' ? Number(tsRaw) : tsRaw;
          const createdAtIso = Number.isFinite(tsNum) ? new Date(tsNum).toISOString() : (tsRaw ? new Date(tsRaw).toISOString() : new Date().toISOString());

          return {
            fill_id: params?.strict ? readStrictVenueFillId(t?.tid, t?.id, t?.trade_id, t?.txid) : (t?.tid || t?.id || t?.trade_id || t?.txid || `${createdAtIso}-${t?.p ?? t?.price ?? ''}`),
            order_id: t?.order_id || t?.orderId || '',
            client_order_id: t?.client_order_id || t?.clientOrderId,
            symbol: t?.symbol || symbol,
            side: t?.side || t?.type || '',
            price: params?.strict ? readStrictVenueNumber(t?.p ?? t?.price) : parseFloat(t?.p ?? t?.price ?? '0'),
            quantity: params?.strict ? readStrictVenueNumber(t?.q ?? t?.quantity ?? t?.amount ?? t?.vol) : parseFloat(t?.q ?? t?.quantity ?? t?.amount ?? t?.vol ?? '0'),
            ...(params?.strict ? readStrictFillFee(t) : { fee: parseFloat(t?.fee ?? t?.commission ?? '0') }),
            created_at: createdAtIso,
          };
        });
      } catch (error: any) {
        console.error(`[revolutx] getFills error for ${params.symbol}:`, error.message);
        if (params?.strict) throw error instanceof Error ? error : new Error(String(error));
        return [];
      }
    }

    // If we have an orderId, try to get order details first
    if (params?.orderId) {
      const order = await this.getOrder(params.orderId);
      if (order && order.filledSize && order.filledSize > 0) {
        if (params?.strict) throw new Error("REVOLUTX_STRICT_SYNTHETIC_FILL_FORBIDDEN");
        // Order has fills - construct a synthetic fill from order data
        return [{
          fill_id: `${params.orderId}-fill`,
          order_id: params.orderId,
          client_order_id: order.clientOrderId,
          symbol: order.symbol,
          side: order.side,
          price: order.averagePrice || 0,
          quantity: order.filledSize,
          fee: 0,
          created_at: order.createdAt?.toISOString() || new Date().toISOString(),
        }];
      }
    }

    const fillsFromEndpoint = await fetchFromFillsEndpoint({
      limit: params?.limit || 50,
      startMs: params?.startMs,
      endMs: params?.endMs,
      orderId: params?.orderId,
    });

    if (fillsFromEndpoint === null) {
      console.log(`[revolutx] /fills endpoint not available, using getOrder fallback`);
      return [];
    }

    return fillsFromEndpoint;
  }

  /**
   * Get historical orders with full details including side (buy/sell).
   * This is the CORRECT endpoint for fiscal data — unlike /trades/private which lacks side.
   * API constraint: max 1 week per query, so we iterate week-by-week.
   * @param params.startMs  Start timestamp (epoch ms). If omitted, fetches from 2020-01-01.
   * @param params.endMs    End timestamp (epoch ms). If omitted, uses now.
   * @param params.symbols  Comma-separated symbols filter (e.g. "BTC-USD,ETH-USD"). Optional.
   * @param params.states   Order states to include. Default: ["filled"].
   */
  async getHistoricalOrders(params?: {
    startMs?: number;
    endMs?: number;
    symbols?: string;
    states?: string[];
  }): Promise<{
    orders: Array<{
      id: string;
      client_order_id?: string;
      symbol: string;
      side: 'buy' | 'sell';
      type: string;
      quantity: number;
      filled_quantity: number;
      average_fill_price: number;
      total_fee: number;
      status: string;
      created_date: number;
      filled_date?: number;
    }>;
    partialHistory: boolean;
    skippedWindows: string[];
    completedWindows: number;
  }> {
    if (!this.initialized) throw new Error('Revolut X client not initialized');

    // Default to Revolut crypto launch era — ensures full fiscal history on fullSync
    const DEFAULT_START = new Date('2020-01-01T00:00:00Z').getTime();
    const ONE_WEEK_MS = 7 * 24 * 60 * 60 * 1000;
    // Per-page/window RL retry delays (ms): 10s → 30s → 60s → 120s
    const INTER_PAGE_DELAY_MS = 1_000;

    const startMs = params?.startMs || DEFAULT_START;
    const endMs = params?.endMs || Date.now();
    const states = params?.states || ['filled'];
    const statesParam = states.join(',');

    const allOrders: Array<{
      id: string;
      client_order_id?: string;
      symbol: string;
      side: 'buy' | 'sell';
      type: string;
      quantity: number;
      filled_quantity: number;
      average_fill_price: number;
      total_fee: number;
      status: string;
      created_date: number;
      filled_date?: number;
    }> = [];

    const seenIds = new Set<string>();
    let windowStart = startMs;
    let partialHistory = false;
    const skippedWindows: string[] = [];
    let completedWindows = 0;

    console.log(`[revolutx] getHistoricalOrders: fetching from ${new Date(startMs).toISOString()} to ${new Date(endMs).toISOString()}`);

    while (windowStart < endMs) {
      const windowEnd = Math.min(windowStart + ONE_WEEK_MS, endMs);
      let cursor: string | undefined;
      let pageCount = 0;
      let windowFailed = false;

      do {
        const queryParams: Record<string, string | number | undefined> = {
          start_date: windowStart,
          end_date: windowEnd,
          states: statesParam,
          limit: 100,
          cursor,
        };
        if (params?.symbols) {
          queryParams.symbols = params.symbols;
        }

        const orderedKeys = ['symbols', 'states', 'types', 'start_date', 'end_date', 'cursor', 'limit'];
        const path = '/api/1.0/orders/historical';
        const queryString = this.buildQueryString(queryParams, orderedKeys);
        let pageFetched = false;

        while (true) {
          try {
            const response = await this.signedFetch({
              method: 'GET',
              path,
              queryString,
              priority: REVOLUTX_PRIORITY.P3_HISTORY,
            });

            if (!response.ok) {
              const errorText = await response.text();
              console.error(`[revolutx] getHistoricalOrders error: ${response.status} ${errorText}`);
              windowFailed = true;
              break;
            }

            const data = await response.json() as any;
            const orders = Array.isArray(data) ? data : (data.data || data.orders || data.items || []);

            for (const o of orders) {
              const orderId = o.id || o.order_id || o.venue_order_id;
              if (!orderId || seenIds.has(orderId)) continue;
              seenIds.add(orderId);

              const side = (o.side || '').toLowerCase();
              if (side !== 'buy' && side !== 'sell') continue;

              const filledQty = parseFloat(o.filled_quantity || o.filled_size || o.executed_size || '0');
              const avgPrice = parseFloat(o.average_fill_price || o.avg_fill_price || o.average_price || '0');
              const qty = parseFloat(o.quantity || o.size || o.base_size || '0');

              const createdDate = typeof o.created_date === 'number' ? o.created_date :
                (typeof o.created_date === 'string' ? (Number(o.created_date) || new Date(o.created_date).getTime()) : 0);
              const filledDate = o.filled_date ?
                (typeof o.filled_date === 'number' ? o.filled_date :
                  (typeof o.filled_date === 'string' ? (Number(o.filled_date) || new Date(o.filled_date).getTime()) : undefined))
                : undefined;

              const totalFee = parseFloat(
                o.total_fee ?? o.fee_amount ?? o.fee ?? o.commission ?? o.fees?.total_value ?? '0'
              ) || 0;

              allOrders.push({
                id: orderId,
                client_order_id: o.client_order_id,
                symbol: o.symbol || '',
                side: side as 'buy' | 'sell',
                type: o.type || 'unknown',
                quantity: qty,
                filled_quantity: filledQty,
                average_fill_price: avgPrice,
                total_fee: totalFee,
                status: (o.status || o.state || '').toLowerCase(),
                created_date: createdDate,
                filled_date: filledDate,
              });
            }

            pageCount++;
            pageFetched = true;

            cursor = data?.metadata?.next_cursor ||
              data?.metadata?.nextCursor ||
              data?.next_cursor ||
              data?.nextCursor ||
              undefined;

            break;
          } catch (error: any) {
            console.error(`[revolutx] getHistoricalOrders exception in window ${new Date(windowStart).toISOString()}: ${error.message}`);
            windowFailed = true;
            break;
          }
        }

        if (windowFailed || !pageFetched) break;

        if (cursor) {
          await new Promise(resolve => setTimeout(resolve, INTER_PAGE_DELAY_MS));
        }
      } while (cursor);

      if (windowFailed) {
        const label = `${new Date(windowStart).toISOString()} → ${new Date(windowEnd).toISOString()}`;
        console.warn(`[revolutx] REVOLUT_PARTIAL_HISTORY: Skipped window ${label} after exhausted retries`);
        partialHistory = true;
        skippedWindows.push(label);
      } else {
        completedWindows++;
        if (pageCount > 0) {
          console.log(`[revolutx] Window ${new Date(windowStart).toISOString()} → ${new Date(windowEnd).toISOString()}: ${pageCount} pages, total orders so far: ${allOrders.length}`);
        }
      }

      windowStart = windowEnd;
      if (windowStart < endMs) {
        await new Promise(resolve => setTimeout(resolve, INTER_PAGE_DELAY_MS));
      }
    }

    if (partialHistory) {
      console.warn(`[revolutx] REVOLUT_PARTIAL_HISTORY: ${skippedWindows.length} window(s) failed: ${skippedWindows.join(', ')}`);
    }
    const totalWindows = completedWindows + skippedWindows.length;
    console.log(`[revolutx] getHistoricalOrders: total ${allOrders.length} filled orders fetched | windows: ${completedWindows}/${totalWindows} OK${partialHistory ? ' (PARTIAL — REVOLUT_PARTIAL_HISTORY)' : ''}`);
    return { orders: allOrders, partialHistory, skippedWindows, completedWindows };
  }
}

export const revolutXService = RevolutXService.getInstance();
