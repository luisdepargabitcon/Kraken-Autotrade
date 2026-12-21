export interface OHLC {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface Ticker {
  bid: number;
  ask: number;
  last: number;
  volume24h?: number;
  // Provenance of the market read (e.g. "book:public_order_book_v2|last:public_tickers").
  // Additive/optional — consumers that don't read it are unaffected.
  marketDataSource?: string;
  // Source of the executable bilateral book (bid/ask) and of the informative
  // last price, plus real venue timestamps (epoch ms). Optional/additive.
  bookSource?: string;
  priceSource?: string;
  sourceTsMs?: number;
  bookTsMs?: number;
  region?: string;
}

export type SubmissionState = "ACCEPTED" | "REJECTED" | "AMBIGUOUS";

export interface OrderResult {
  success: boolean;
  orderId?: string;
  txid?: string;
  error?: string;
  price?: number;
  volume?: number;
  cost?: number;
  // NEW: For RevolutX orders that were SUBMITTED but price couldn't be determined immediately
  // This is NOT a failure - the order was accepted by the exchange
  pendingFill?: boolean;
  clientOrderId?: string;
  // R10.6: Explicit submission state from the exchange layer.
  // ACCEPTED: exchange confirmed order acceptance (HTTP 2xx).
  // REJECTED: exchange explicitly rejected the order (HTTP 4xx with parseable response).
  // AMBIGUOUS: transport error after POST was sent — order may or may not be live.
  submissionState?: SubmissionState;
}

export interface PairMetadata {
  lotDecimals: number;
  orderMin: number;
  pairDecimals: number;
  stepSize: number;
  baseStep?: number | null;
  quoteStep?: number | null;
  minOrderBase?: number | null;
  minOrderQuote?: number | null;
  maxOrderBase?: number | null;
  priceTickSize?: number | null;
  quantityStep?: number | null;
  minOrderUsd?: number | null;
  baseCurrency?: string | null;
  quoteCurrency?: string | null;
  status?: string | null;
  region?: string | null;
  constraintsSource?: string | null;
  constraintsFetchedAt?: Date | null;
  constraintsVerified?: boolean;
}

export interface ExchangeConfig {
  apiKey: string;
  apiSecret: string;
  privateKey?: string;
}

export interface IExchangeService {
  readonly exchangeName: string;
  readonly takerFeePct: number;
  readonly makerFeePct: number;

  initialize(config: ExchangeConfig): void;
  isInitialized(): boolean;

  getBalance(): Promise<Record<string, number>>;

  getTicker(pair: string): Promise<Ticker>;
  getOHLC(pair: string, interval: number): Promise<OHLC[]>;

  placeOrder(params: {
    pair: string;
    type: "buy" | "sell";
    ordertype: string;
    price?: string;
    volume: string;
    clientOrderId?: string; // Optional: caller-provided order ID for traceability
    executionInstruction?: "post_only" | "allow_taker"; // Revolut X execution instructions
  }): Promise<OrderResult>;

  cancelOrder(orderId: string): Promise<boolean>;

  loadPairMetadata(pairs: string[]): Promise<void>;
  getPairMetadata(pair: string): PairMetadata | null;
  getStepSize(pair: string): number | null;
  getOrderMin(pair: string): number | null;
  hasMetadata(pair: string): boolean;

  formatPair(pair: string): string;
  normalizePairFromExchange(exchangePair: string): string;
}
