import {
  type BotConfig,
  type Trade,
  type Notification,
  type MarketData,
  type ApiConfig,
  type TelegramChat,
  type TelegramBotToken,
  type TelegramAlertRule,
  type OpenPosition,
  type AiTradeSample,
  type AiShadowDecision,
  type AiConfig,
  type TrainingTrade,
  type HybridReentryWatch,
  type InsertBotConfig,
  type InsertTrade,
  type InsertNotification,
  type InsertMarketData,
  type InsertApiConfig,
  type InsertTelegramChat,
  type InsertOpenPosition,
  type InsertAiTradeSample,
  type InsertAiShadowDecision,
  type InsertAiConfig,
  type InsertTrainingTrade,
  type InsertHybridReentryWatch,
  type TradeFill,
  type LotMatch,
  type InsertTradeFill,
  type InsertLotMatch,
  type AppliedTrade,
  type OrderIntent,
  type InsertOrderIntent,
  // FISCO types
  type FiscoAlertConfigRow,
  type FiscoSyncHistoryRow,
  type InsertFiscoAlertConfig,
  type InsertFiscoSyncHistory,
  // TimeStop Smart Config
  type TimeStopConfigRow,
  type InsertTimeStopConfig,
  timeStopConfig as timeStopConfigTable,
  botConfig as botConfigTable,
  trades as tradesTable,
  appliedTrades as appliedTradesTable,
  notifications as notificationsTable,
  marketData as marketDataTable,
  apiConfig as apiConfigTable,
  telegramChats as telegramChatsTable,
  telegramBotTokens as telegramBotTokensTable,
  telegramAlertRules as telegramAlertRulesTable,
  openPositions as openPositionsTable,
  tradeFills as tradeFillsTable,
  lotMatches as lotMatchesTable,
  aiTradeSamples as aiTradeSamplesTable,
  aiShadowDecisions as aiShadowDecisionsTable,
  aiConfig as aiConfigTable,
  trainingTrades as trainingTradesTable,
  orderIntents as orderIntentsTable,
  legacyFillLedger as legacyFillLedgerTable,
  hybridReentryWatches as hybridReentryWatchesTable,
  alertThrottle as alertThrottleTable,
  // FISCO tables
  fiscoAlertConfig,
  fiscoSyncHistory,
  // Autotuning tables
  dryRunTrades as dryRunTradesTable,
  tradeSnapshots as tradeSnapshotsTable,
  tradeMetrics as tradeMetricsTable,
  strategyProfiles as strategyProfilesTable,
  tuningProposals as tuningProposalsTable,
  type TradeSnapshot,
  type InsertTradeSnapshot,
  type TradeMetric,
  type InsertTradeMetric,
  type StrategyProfile,
  type InsertStrategyProfile,
  type TuningProposal,
  type InsertTuningProposal,
  // Telegram global config & audit
  telegramGlobalConfig as telegramGlobalConfigTable,
  telegramAlertEvents as telegramAlertEventsTable,
  telegramCommandLog as telegramCommandLogTable,
  type TelegramGlobalConfig,
  type InsertTelegramAlertEvent,
  type InsertTelegramCommandLog,
} from "@shared/schema";
import { db } from "./db";
import { eq, desc, and, gt, lt, sql, isNull, ne, or, inArray } from "drizzle-orm";
import { errorAlertService, ErrorAlertService } from "./services/ErrorAlertService";
import { isSafeProfile } from "./config/safeProfile";
import { ephemeralDefaults } from "./config/ephemeralDefaults";

type ExchangeSyncScope = 'ALL' | string;

export type ExchangeSyncStateRow = {
  exchange: string;
  scope: string;
  cursorType: string;
  cursorValue: Date | null;
  lastRunAt: Date | null;
  lastOkAt: Date | null;
  lastError: string | null;
};

/**
 * OWNER GUARD — contrato de propiedad legacy (B1 TANGO).
 * order_intents: los intents legacy legítimos tienen engine_owner NULL
 * (migración 087: "Legacy rows remain NULL — filtered by positive provenance")
 * o 'LEGACY_NORMAL' (convención de backfill 086). Cualquier propietario positivo
 * distinto (IDCA, SPOT_CANONICAL, ...) o desconocido es ajeno y queda bloqueado.
 */
export interface OwnerGuardResult {
  applied: boolean;
  reason?: 'OWNER_GUARD_SKIP';
  owner?: string | null;
}

export function ownerGuardSkip(method: string, key: string | number, owner: string | null): OwnerGuardResult {
  // Evento tipado estructurado — auditable en logs sin comunicar éxito falso
  console.warn(JSON.stringify({ event: 'OWNER_GUARD_SKIP', method, key, owner: owner ?? null, at: new Date().toISOString() }));
  return { applied: false, reason: 'OWNER_GUARD_SKIP', owner: owner ?? null };
}


export interface IStorage {
  getBotConfig(): Promise<BotConfig | undefined>;
  updateBotConfig(config: Partial<InsertBotConfig>): Promise<BotConfig>;
  
  getApiConfig(): Promise<ApiConfig | undefined>;
  updateApiConfig(config: Partial<InsertApiConfig>): Promise<ApiConfig>;
  
  createTrade(trade: InsertTrade): Promise<Trade>;
  insertTradeIgnoreDuplicate(trade: InsertTrade): Promise<{ inserted: boolean; trade?: Trade }>;
  getTrades(limit?: number): Promise<Trade[]>;
  getRecentTradesForReconcile(params: {
    pair: string;
    exchange: 'kraken' | 'revolutx';
    origin?: string;
    since?: Date;
    limit?: number;
    executedByBot?: boolean;
  }): Promise<Trade[]>;
  getClosedTrades(options: { limit?: number; offset?: number; pair?: string; exchange?: 'kraken' | 'revolutx'; result?: 'winner' | 'loser' | 'all'; type?: 'all' | 'buy' | 'sell' }): Promise<{ trades: Trade[]; total: number }>;
  updateTradeStatus(tradeId: string, status: string, krakenOrderId?: string): Promise<void>;
  getTradeByKrakenOrderId(krakenOrderId: string): Promise<Trade | undefined>;
  getTradeByComposite(exchange: string, pair: string, tradeId: string): Promise<Trade | undefined>;
  updateTradeByCompositeKey(exchange: string, pair: string, tradeId: string, patch: Partial<InsertTrade>): Promise<Trade | undefined>;
  updateTradeByKrakenOrderId(krakenOrderId: string, patch: Partial<InsertTrade>): Promise<Trade | undefined>;
  getTradeByLotId(lotId: string): Promise<Trade | undefined>;
  getSellMatchingBuy(pair: string, buyLotId: string): Promise<Trade | undefined>;
  upsertTradeByKrakenId(trade: InsertTrade): Promise<{ inserted: boolean; trade?: Trade }>;
  getDuplicateTradesByKrakenId(): Promise<{ krakenOrderId: string; count: number; ids: number[] }[]>;
  deleteDuplicateTrades(): Promise<number>;
  deleteInvalidFilledTrades(): Promise<number>;
  updateTradePnl(id: number, entryPrice: string, realizedPnlUsd: string, realizedPnlPct: string): Promise<void>;
  getUnmatchedBuys(pair: string): Promise<Trade[]>;
  getFilledTradesForPerformance(limit?: number): Promise<Trade[]>;
  rebuildPnlForAllSells(): Promise<{ updated: number; skipped: number; errors: number }>;
  getPortfolioRealizedPnlAggregate(): Promise<{
    realizedPnlNet: number;
    realizedPnlKraken: number;
    realizedPnlRevolutx: number;
    sellsTotal: number;
    sellsWithPnl: number;
    sellsMissingPnl: number;
    wins: number;
    losses: number;
    todayRealizedPnl: number;
  }>;
  
  createNotification(notification: InsertNotification): Promise<Notification>;
  getUnsentNotifications(): Promise<Notification[]>;
  markNotificationSent(id: number): Promise<void>;
  
  saveMarketData(data: InsertMarketData): Promise<MarketData>;
  getLatestMarketData(pair: string): Promise<MarketData | undefined>;
  
  getTelegramChats(): Promise<TelegramChat[]>;
  getActiveTelegramChats(): Promise<TelegramChat[]>;
  getTelegramChatByChatId(chatId: string): Promise<TelegramChat | undefined>;
  createTelegramChat(chat: InsertTelegramChat): Promise<TelegramChat>;
  updateTelegramChat(id: number, chat: Partial<InsertTelegramChat>): Promise<TelegramChat>;
  deleteTelegramChat(id: number): Promise<void>;

  // Telegram bot tokens
  getTelegramBotTokens(): Promise<TelegramBotToken[]>;
  getActiveTelegramBotTokens(): Promise<TelegramBotToken[]>;
  getDefaultTelegramBotToken(): Promise<TelegramBotToken | undefined>;
  getTelegramBotTokenById(id: number): Promise<TelegramBotToken | undefined>;
  createTelegramBotToken(token: Omit<TelegramBotToken, "id" | "createdAt" | "updatedAt" | "lastValidatedAt" | "lastError" | "deletedAt">): Promise<TelegramBotToken>;
  updateTelegramBotToken(id: number, token: Partial<TelegramBotToken>): Promise<TelegramBotToken>;
  deleteTelegramBotToken(id: number): Promise<void>;
  validateTelegramBotToken(id: number): Promise<{ valid: boolean; error?: string }>;

  // Telegram alert rules
  getTelegramAlertRules(chatId?: number): Promise<TelegramAlertRule[]>;
  getTelegramAlertRulesByMode(chatId: number, mode: string): Promise<TelegramAlertRule[]>;
  createTelegramAlertRule(rule: Omit<TelegramAlertRule, "id" | "createdAt" | "updatedAt">): Promise<TelegramAlertRule>;
  updateTelegramAlertRule(id: number, rule: Partial<TelegramAlertRule>): Promise<TelegramAlertRule>;
  deleteTelegramAlertRule(id: number): Promise<void>;
  upsertTelegramAlertRule(rule: Omit<TelegramAlertRule, "id" | "createdAt" | "updatedAt">): Promise<TelegramAlertRule>;

  // Telegram global config
  getTelegramGlobalConfig(): Promise<TelegramGlobalConfig | undefined>;
  updateTelegramGlobalConfig(updates: Partial<TelegramGlobalConfig>): Promise<TelegramGlobalConfig | undefined>;
  
  // Telegram alert events audit
  insertTelegramAlertEvent(event: InsertTelegramAlertEvent): Promise<void>;
  getRecentTelegramAlertEvents(limit: number): Promise<any[]>;
  
  // Telegram command log
  insertTelegramCommandLog(entry: InsertTelegramCommandLog): Promise<void>;
  getRecentTelegramCommandLogs(limit: number): Promise<any[]>;
  
  getOpenPositions(): Promise<OpenPosition[]>;
  getOpenPosition(pair: string): Promise<OpenPosition | undefined>;
  getOpenPositionByLotId(lotId: string): Promise<OpenPosition | undefined>;
  getOpenPositionsByPair(pair: string): Promise<OpenPosition[]>;
  saveOpenPosition(position: InsertOpenPosition): Promise<OpenPosition>;
  saveOpenPositionByLotId(position: InsertOpenPosition): Promise<OpenPosition>;
  updateOpenPosition(pair: string, updates: Partial<InsertOpenPosition>): Promise<OpenPosition | undefined>;
  updateOpenPositionByLotId(lotId: string, updates: Partial<InsertOpenPosition>): Promise<OpenPosition | undefined>;
  updateOpenPositionLotId(id: number, lotId: string): Promise<void>;
  deleteOpenPosition(pair: string): Promise<void>;
  deleteOpenPositionByLotId(lotId: string): Promise<void>;
  deleteOpenPositionsByExchange(exchange: string): Promise<number>;
  getOpenPositionsWithQtyRemaining(): Promise<OpenPosition[]>;
  markTradeApplied(params: { exchange: string; pair: string; tradeId: string }): Promise<boolean>;
  unmarkTradeApplied(params: { exchange: string; pair: string; tradeId: string }): Promise<void>;
  updateOpenPositionQty(lotId: string, qtyRemaining: string, qtyFilled: string): Promise<void>;
  initializeQtyRemainingForAll(): Promise<number>;

  listTradesForRebuild(params: { exchanges: string[]; origin: 'bot' | 'engine'; since: Date }): Promise<Trade[]>;
  getRecentBotTradesCount(params: { since: Date; exchange?: string; type?: 'buy' | 'sell' }): Promise<number>;
  
  // Trade fills
  upsertTradeFill(fill: InsertTradeFill): Promise<{ inserted: boolean; fill?: TradeFill }>;
  getTradeFillByTxid(txid: string): Promise<TradeFill | undefined>;
  getUnmatchedSellFills(pair: string): Promise<TradeFill[]>;
  markFillAsMatched(txid: string): Promise<void>;
  getRecentTradeFills(limit?: number, exchange?: string): Promise<TradeFill[]>;
  
  // Lot matches (FIFO matcher audit trail)
  createLotMatch(match: InsertLotMatch): Promise<LotMatch>;
  getLotMatchesByLotId(lotId: string): Promise<LotMatch[]>;
  getLotMatchBySellFillAndLot(sellFillTxid: string, lotId: string): Promise<LotMatch | undefined>;
  getLotMatchesBySellFillTxid(sellFillTxid: string): Promise<LotMatch[]>;

  updateTradePnlByKrakenOrderId(krakenOrderId: string, pnl: { entryPrice: string; realizedPnlUsd: string; realizedPnlPct: string }): Promise<void>;
  
  saveAiSample(sample: InsertAiTradeSample): Promise<AiTradeSample>;
  updateAiSample(sampleId: number, updates: Partial<InsertAiTradeSample>): Promise<AiTradeSample | undefined>;
  getAiSamples(options?: { complete?: boolean; limit?: number }): Promise<AiTradeSample[]>;
  getAiSamplesCount(complete?: boolean): Promise<number>;
  
  saveAiShadowDecision(decision: InsertAiShadowDecision): Promise<AiShadowDecision>;
  updateAiShadowFinalPnl(tradeId: string, pnl: string): Promise<void>;
  getAiShadowReport(): Promise<{
    total: number;
    pending: number;
    evaluated: number;
    blocked: number;
    allowed: number;
    blockedLosers: number;
    passedLosers: number;
    tableExists: boolean;
    recent: AiShadowDecision[];
  }>;
  
  getAiConfig(): Promise<AiConfig | undefined>;
  updateAiConfig(config: Partial<InsertAiConfig>): Promise<AiConfig>;
  
  saveTrainingTrade(trade: InsertTrainingTrade): Promise<TrainingTrade>;
  updateTrainingTrade(id: number, updates: Partial<InsertTrainingTrade>): Promise<TrainingTrade | undefined>;
  getTrainingTradeByBuyTxid(buyTxid: string): Promise<TrainingTrade | undefined>;
  getTrainingTrades(options?: { closed?: boolean; labeled?: boolean; limit?: number }): Promise<TrainingTrade[]>;
  getDuplicateTrainingTradesByBuyTxid(): Promise<{ buyTxid: string; count: number; ids: number[] }[]>;
  deleteDuplicateTrainingTrades(): Promise<number>;
  getTrainingTradesCount(options?: { closed?: boolean; labeled?: boolean; hasOpenLots?: boolean }): Promise<number>;
  getDiscardReasonsDataset(): Promise<Record<string, number>>;
  getAllTradesForBackfill(): Promise<Trade[]>;
  runTrainingTradesBackfill(): Promise<{ created: number; closed: number; labeled: number; discardReasons: Record<string, number>; dryRunCreated: number; dryRunSkipped: number }>;
  runDryRunTradesBackfill(): Promise<{ created: number; skipped: number; errors: number }>;

  // Autotuning: TradeSnapshots
  saveTradeSnapshot(snapshot: InsertTradeSnapshot): Promise<TradeSnapshot>;
  getTradeSnapshotsBySource(sourceTradeId: string, sourceMode: string): Promise<TradeSnapshot[]>;
  getTradeSnapshotCount(options?: { sourceMode?: string; strategyType?: string }): Promise<number>;

  // Autotuning: TradeMetrics
  saveTradeMetric(metric: InsertTradeMetric): Promise<TradeMetric>;
  getTradeMetricsBySource(sourceTradeId: string, sourceMode: string, limit?: number): Promise<TradeMetric[]>;
  cleanupTradeMetrics(retentionDays?: number): Promise<number>;

  // Autotuning: StrategyProfiles
  getStrategyProfiles(options?: { strategyType?: string; mode?: string; isActive?: boolean }): Promise<StrategyProfile[]>;
  getActiveStrategyProfile(strategyType: string, pair?: string): Promise<StrategyProfile | undefined>;
  saveStrategyProfile(profile: InsertStrategyProfile): Promise<StrategyProfile>;
  updateStrategyProfile(id: number, updates: Partial<InsertStrategyProfile>): Promise<StrategyProfile | undefined>;

  // Autotuning: TuningProposals
  getTuningProposals(options?: { status?: string; strategyType?: string; pair?: string }): Promise<TuningProposal[]>;
  saveTuningProposal(proposal: InsertTuningProposal): Promise<TuningProposal>;
  updateTuningProposalStatus(id: number, status: string, updates?: Partial<InsertTuningProposal>): Promise<TuningProposal | undefined>;

  // Autotuning: Aggregated metrics
  getAutotuningMetrics(options?: { sourceMode?: string; strategyType?: string; pair?: string; regime?: string }): Promise<{
    totalTrades: number; realTrades: number; dryRunTrades: number; shadowTrades: number;
    winRate: number; avgPnlNet: number; profitFactor: number; avgHoldMinutes: number;
    timeStopCount: number; timeStopPnlAvg: number; bySourceMode: Record<string, { count: number; winRate: number; avgPnl: number }>;
  }>;

  // Schema health check and auto-migration
  checkSchemaHealth(): Promise<{ healthy: boolean; missingColumns: string[]; migrationRan: boolean }>;
  runSchemaMigration(): Promise<{ success: boolean; columnsAdded: string[]; error?: string }>;

  // Exchange sync cursor state
  getExchangeSyncState(exchange: string, scope: ExchangeSyncScope): Promise<ExchangeSyncStateRow | undefined>;
  upsertExchangeSyncState(state: {
    exchange: string;
    scope: ExchangeSyncScope;
    cursorType: string;
    cursorValue?: Date | null;
    lastRunAt?: Date | null;
    lastOkAt?: Date | null;
    lastError?: string | null;
  }): Promise<void>;
  
  // Signal configuration methods
  getSignalConfig(): Promise<any | undefined>;
  setSignalConfig(config: any): Promise<void>;
  getRecentScans(limit?: number): Promise<any[]>;
  getRecentScansByTimeframe(timeframe: string): Promise<any[]>;
  getTradesByTimeframe(timeframe: string): Promise<any[]>;
  
  // Order intents (bot order attribution)
  createOrderIntent(intent: InsertOrderIntent): Promise<OrderIntent>;
  getOrderIntentByClientOrderId(clientOrderId: string): Promise<OrderIntent | undefined>;
  updateOrderIntentStatus(clientOrderId: string, status: string, exchangeOrderId?: string): Promise<OwnerGuardResult>;
  matchOrderIntentToTrade(clientOrderId: string, tradeId: number): Promise<OwnerGuardResult>;
  getPendingOrderIntents(exchange: string): Promise<OrderIntent[]>;
  markTradeAsExecutedByBot(tradeId: number, orderIntentId: number): Promise<OwnerGuardResult>;
  linkTradeToLegacyIntent(clientOrderId: string, tradeId: number): Promise<OwnerGuardResult>;
  applyFillToLegacyOrder(params: {
    clientOrderId: string;
    venueOrderId?: string;
    exchange: string;
    pair: string;
    side: 'buy' | 'sell';
    fillKind: 'atomic' | 'cumulative';
    fillId: string;
    reportedCost?: number;
    reportedAmount: number;
    price: number;
    fee: number | null;
    feeQuality: 'exact' | 'estimated' | 'unknown';
    executedAt: Date;
    expectedAmount: number; // completitud calculada contra el total canonico del ledger
    trade?: {
      tradeId: string;
      type: 'buy' | 'sell';
      price: string;
      amount: string;
      executedAt: Date;
      orderIntentId?: number;
      krakenOrderId?: string;
      entryPrice?: string;
      realizedPnlUsd?: string;
      realizedPnlPct?: string;
    } | null;
  }): Promise<{
    outcome: 'applied' | 'already_applied' | 'no_delta' | 'owner_rejected';
    deltaAmount: number;
    deltaCost: number;
    position?: any;
    tradeId?: number;
    ledgerCumulativeTotal?: number;
    canonicalTotal?: number;
    complete?: boolean;
  }>;
  getLegacyOrderFillAggregate(clientOrderId: string): Promise<{
    totalAmount: number; totalCost: number; totalFee: number | null; fillCount: number; fillKind: string | null;
  }>;

  // Hybrid Guard (re-entry) watches
  getActiveHybridReentryWatch(params: {
    exchange: string;
    pair: string;
    strategy?: string;
    reason?: string;
  }): Promise<HybridReentryWatch | undefined>;
  countActiveHybridReentryWatchesForPair(params: { exchange: string; pair: string }): Promise<number>;
  recentlyCreatedHybridReentryWatch(params: {
    exchange: string;
    pair: string;
    withinMinutes: number;
    strategy?: string;
    reason?: string;
  }): Promise<HybridReentryWatch | undefined>;
  insertHybridReentryWatch(watch: InsertHybridReentryWatch): Promise<HybridReentryWatch>;
  markHybridReentryWatchTriggered(params: { id: number; metaPatch?: Record<string, any> }): Promise<void>;
  expireHybridReentryWatches(params?: { now?: Date }): Promise<number>;
  
  // SMART_GUARD gate functions
  countOccupiedSlotsForPair(exchange: string, pair: string): Promise<{
    openPositions: number;
    pendingFillPositions: number;
    pendingIntents: number;
    acceptedIntents: number;
    total: number;
  }>;
  getLastOrderTimeForPair(exchange: string, pair: string): Promise<Date | null>;
  
  // Backfill functions for legacy positions
  getLegacyPositionsNeedingBackfill(): Promise<OpenPosition[]>;
  findTradesForPositionBackfill(position: OpenPosition): Promise<Trade[]>;
  updatePositionWithBackfill(positionId: number, data: {
    totalCostQuote: number;
    totalAmountBase: number;
    averageEntryPrice: number | null;
    fillCount: number;
    firstFillAt: Date;
    lastFillAt: Date;
    entryPrice: number | null;
  }): Promise<void>;
  updatePositionAsImported(positionId: number): Promise<void>;
  getBackfillStatus(): Promise<{
    totalPositions: number;
    legacyPositions: number;
    backfilledPositions: number;
    importedPositions: number;
  }>;

  // Alert throttle persistence
  getAlertThrottle(key: string): Promise<number | null>;
  upsertAlertThrottle(key: string, timestamp: number): Promise<void>;
  deleteAlertThrottleByPrefix(prefix: string): Promise<number>;
  loadAlertThrottles(prefix?: string): Promise<Map<string, number>>;

  // FISCO Alert Configuration
  getFiscoAlertConfig(chatId: string): Promise<FiscoAlertConfigRow | undefined>;
  createFiscoAlertConfig(config: InsertFiscoAlertConfig): Promise<FiscoAlertConfigRow>;
  updateFiscoAlertConfig(chatId: string, updates: Partial<InsertFiscoAlertConfig>): Promise<FiscoAlertConfigRow>;
  deleteFiscoAlertConfig(chatId: string): Promise<void>;

  // FISCO Sync History
  getFiscoSyncHistory(limit?: number): Promise<FiscoSyncHistoryRow[]>;
  getFiscoSyncByRunId(runId: string): Promise<FiscoSyncHistoryRow | undefined>;
  createFiscoSyncHistory(history: InsertFiscoSyncHistory): Promise<FiscoSyncHistoryRow>;
  updateFiscoSyncHistory(runId: string, updates: Partial<FiscoSyncHistoryRow>): Promise<void>;

  // Market Metrics
  saveMarketMetricSnapshot(record: {
    source: string;
    metric: string;
    asset: string | null;
    pair: string | null;
    value: number;
    tsProvider: Date | null;
    tsIngested: Date;
    meta: Record<string, unknown>;
  }): Promise<void>;
  getLatestMarketMetrics(): Promise<Array<{
    source: string;
    metric: string;
    asset: string | null;
    pair: string | null;
    value: number;
    tsProvider: Date | null;
    tsIngested: Date;
    meta: Record<string, unknown>;
  }>>;
  getMarketMetricSnapshots(params: {
    source: string;
    metric: string;
    asset: string | null;
    since: Date;
    limit?: number;
  }): Promise<Array<{
    source: string;
    metric: string;
    asset: string | null;
    pair: string | null;
    value: number;
    tsProvider: Date | null;
    tsIngested: Date;
    meta: Record<string, unknown>;
  }>>;
  saveMarketMetricEvaluation(record: {
    pair: string;
    side: string;
    enabled: boolean;
    score: number;
    riskLevel: string;
    bias: string;
    action: string;
    mode: string;
    reasons: string[];
    snapshot: Record<string, unknown>;
  }): Promise<void>;
}

export class DatabaseStorage implements IStorage {
  private schemaMigrationAttempted = false;

  private validateTradeForInsert(trade: InsertTrade) {
    // Allow PENDING trades to exist without a known price (legacy endpoints may insert first and update later)
    if ((trade.status || "pending") !== "filled") return;

    const priceNum = parseFloat(String((trade as any).price ?? "0"));
    const amountNum = parseFloat(String((trade as any).amount ?? "0"));

    if (!Number.isFinite(priceNum) || priceNum <= 0) {
      throw new Error(`Invalid filled trade price (must be > 0): ${trade.price}`);
    }
    if (!Number.isFinite(amountNum) || amountNum <= 0) {
      throw new Error(`Invalid filled trade amount (must be > 0): ${trade.amount}`);
    }
  }
  
  async getBotConfig(): Promise<BotConfig | undefined> {
    try {
      const configs = await db.select().from(botConfigTable).limit(1);
      if (configs.length === 0) {
        if (isSafeProfile()) {
          console.warn('[storage] qa_readonly: bot_config vacío — defaults efímeros (sin INSERT/secuencias)');
          return (await ephemeralDefaults(botConfigTable)) as unknown as BotConfig;
        }
        const [newConfig] = await db.insert(botConfigTable).values({}).returning();
        return newConfig;
      }
      return configs[0];
    } catch (error) {
      if (isSafeProfile()) {
        // qa_readonly: ni auto-migración (DDL) ni alerta persistida/externa.
        console.warn('[storage] qa_readonly: getBotConfig falló en lectura:', (error as Error)?.message);
        throw error;
      }
      // If schema is outdated, try auto-migration ONCE then retry
      if (!this.schemaMigrationAttempted && error instanceof Error && error.message.includes('does not exist')) {
        console.log('[storage] Schema issue detected, attempting auto-migration...');
        this.schemaMigrationAttempted = true;
        const migrationResult = await this.runSchemaMigration();
        if (migrationResult.success) {
          console.log('[storage] Auto-migration successful, retrying getBotConfig...');
          return this.getBotConfig();
        }
        // Migration failed - propagate error
        console.error('[storage] Auto-migration failed:', migrationResult.error);
      }
      
      // Enviar alerta crítica de error de base de datos
      const alert = ErrorAlertService.createFromError(
        error as Error,
        'DATABASE_ERROR',
        'CRITICAL',
        'getBotConfig',
        'server/storage.ts',
        undefined,
        { operation: 'getBotConfig', migrationAttempted: this.schemaMigrationAttempted }
      );
      await errorAlertService.sendCriticalError(alert);
      
      // No fallback - surface the error so operators know to fix schema
      throw error;
    }
  }

  async updateBotConfig(config: Partial<InsertBotConfig>): Promise<BotConfig> {
    const existing = await this.getBotConfig();
    if (!existing) {
      const [newConfig] = await db.insert(botConfigTable).values(config as InsertBotConfig).returning();
      return newConfig;
    }
    const [updated] = await db.update(botConfigTable)
      .set({ ...config, updatedAt: new Date() })
      .where(eq(botConfigTable.id, existing.id))
      .returning();
    return updated;
  }

  async getApiConfig(): Promise<ApiConfig | undefined> {
    const configs = await db.select().from(apiConfigTable).limit(1);
    if (configs.length === 0) {
      if (isSafeProfile()) {
        console.warn('[storage] qa_readonly: api_config vacío — defaults efímeros (sin INSERT/secuencias)');
        return (await ephemeralDefaults(apiConfigTable)) as unknown as ApiConfig;
      }
      const [newConfig] = await db.insert(apiConfigTable).values({}).returning();
      return newConfig;
    }
    return configs[0];
  }

  async updateApiConfig(config: Partial<InsertApiConfig>): Promise<ApiConfig> {
    const existing = await this.getApiConfig();
    if (!existing) {
      const [newConfig] = await db.insert(apiConfigTable).values(config as InsertApiConfig).returning();
      return newConfig;
    }
    const [updated] = await db.update(apiConfigTable)
      .set({ ...config, updatedAt: new Date() })
      .where(eq(apiConfigTable.id, existing.id))
      .returning();
    return updated;
  }

  async createTrade(trade: InsertTrade): Promise<Trade> {
    this.validateTradeForInsert(trade);
    const [newTrade] = await db.insert(tradesTable).values(trade).returning();
    return newTrade;
  }

  // Fast insert for idempotent sync: attempt insert and ignore unique violations
  async insertTradeIgnoreDuplicate(trade: InsertTrade): Promise<{ inserted: boolean; trade?: Trade }> {
    try {
      this.validateTradeForInsert(trade);
      const [newTrade] = await db.insert(tradesTable).values(trade).returning();
      return { inserted: true, trade: newTrade };
    } catch (e: any) {
      if (e?.code === '23505') {
        const exchange = trade.exchange || 'kraken';
        const existing = await this.getTradeByComposite(exchange, trade.pair, trade.tradeId);
        return { inserted: false, trade: existing };
      }
      throw e;
    }
  }

  // Upsert trade - inserta solo si no existe (por krakenOrderId)
  async upsertTradeByKrakenId(trade: InsertTrade): Promise<{ inserted: boolean; trade?: Trade }> {
    if (!trade.krakenOrderId) {
      this.validateTradeForInsert(trade);
      const [newTrade] = await db.insert(tradesTable).values(trade).returning();
      return { inserted: true, trade: newTrade };
    }
    
    // Verificar si existe
    const existing = await this.getTradeByKrakenOrderId(trade.krakenOrderId);
    if (existing) {
      return { inserted: false, trade: existing };
    }
    
    try {
      this.validateTradeForInsert(trade);
      const [newTrade] = await db.insert(tradesTable).values(trade).returning();
      return { inserted: true, trade: newTrade };
    } catch (e: any) {
      // Handle unique constraint violation gracefully
      if (e.code === '23505') {
        return { inserted: false };
      }
      throw e;
    }
  }

  // Obtener duplicados por krakenOrderId para limpieza
  async getDuplicateTradesByKrakenId(): Promise<{ krakenOrderId: string; count: number; ids: number[] }[]> {
    const result = await db.execute(sql`
      SELECT kraken_order_id, COUNT(*) as count, ARRAY_AGG(id ORDER BY id) as ids
      FROM trades
      WHERE kraken_order_id IS NOT NULL
      GROUP BY kraken_order_id
      HAVING COUNT(*) > 1
    `);
    return (result.rows as any[]).map(row => ({
      krakenOrderId: row.kraken_order_id,
      count: parseInt(row.count),
      ids: row.ids,
    }));
  }

  // Eliminar duplicados manteniendo el más antiguo (menor id)
  async deleteDuplicateTrades(): Promise<number> {
    const duplicates = await this.getDuplicateTradesByKrakenId();
    let deleted = 0;
    
    for (const dup of duplicates) {
      // Mantener el primer id (más antiguo), eliminar el resto
      const idsToDelete = dup.ids.slice(1);
      for (const id of idsToDelete) {
        await db.delete(tradesTable).where(eq(tradesTable.id, id));
        deleted++;
      }
    }
    
    return deleted;
  }

  // Eliminar trades inválidos históricos (artefactos) para que no contaminen la UI/PnL
  // NOTA: Se limita a RevolutX y a trades sin executedAt, que son los casos típicos de price=0.
  async deleteInvalidFilledTrades(): Promise<number> {
    const result = await db.execute(sql`
      DELETE FROM trades
      WHERE status = 'filled'
        AND exchange = 'revolutx'
        AND executed_at IS NULL
        AND (price <= 0 OR amount <= 0)
    `);
    return Number(result.rowCount || 0);
  }

  async listTradesForRebuild(params: { exchanges: string[]; origin: 'bot' | 'engine'; since: Date }): Promise<Trade[]> {
    const { exchanges, origin, since } = params;
    if (!Array.isArray(exchanges) || exchanges.length === 0) return [];

    return await db.select().from(tradesTable)
      .where(and(
        inArray(tradesTable.exchange, exchanges),
        eq(tradesTable.origin, origin),
        gt(tradesTable.executedAt, since),
      ))
      .orderBy(tradesTable.executedAt);
  }

  async getRecentBotTradesCount(params: { since: Date; exchange?: string; type?: 'buy' | 'sell' }): Promise<number> {
    const { since, exchange, type } = params;
    // Include both 'bot' (legacy) and 'engine' (new) origins
    const conditions: any[] = [
      or(eq(tradesTable.origin, 'bot'), eq(tradesTable.origin, 'engine')),
      gt(tradesTable.executedAt, since),
    ];
    if (exchange) {
      conditions.push(eq(tradesTable.exchange, exchange));
    }
    if (type) {
      conditions.push(eq(tradesTable.type, type));
    }
    const whereClause = conditions.length === 1 ? conditions[0] : and(...conditions);
    const result = await db.select({ count: sql<number>`count(*)` }).from(tradesTable).where(whereClause);
    return Number(result[0]?.count || 0);
  }

  // Actualizar P&L de un trade
  async updateTradePnl(id: number, entryPrice: string, realizedPnlUsd: string, realizedPnlPct: string): Promise<void> {
    await db.update(tradesTable)
      .set({ entryPrice, realizedPnlUsd, realizedPnlPct })
      .where(eq(tradesTable.id, id));
  }

  async updateTradePnlByKrakenOrderId(
    krakenOrderId: string,
    pnl: { entryPrice: string; realizedPnlUsd: string; realizedPnlPct: string }
  ): Promise<void> {
    if (!krakenOrderId) return;
    await db.update(tradesTable)
      .set({
        entryPrice: pnl.entryPrice,
        realizedPnlUsd: pnl.realizedPnlUsd,
        realizedPnlPct: pnl.realizedPnlPct,
      })
      .where(eq(tradesTable.krakenOrderId, krakenOrderId));
  }

  // Obtener trades BUY sin emparejar para un par (para calcular P&L)
  async getUnmatchedBuys(pair: string): Promise<Trade[]> {
    return await db.select().from(tradesTable)
      .where(and(
        eq(tradesTable.pair, pair),
        eq(tradesTable.type, 'buy'),
        eq(tradesTable.status, 'filled'),
        or(isNull(tradesTable.engineOwner), ne(tradesTable.engineOwner, 'SPOT_CANONICAL')),
      ))
      .orderBy(tradesTable.executedAt);
  }

  async getFilledTradesForPerformance(limit: number = 2000): Promise<Trade[]> {
    return await db.select().from(tradesTable)
      .where(and(
        eq(tradesTable.status, 'filled'),
        gt(tradesTable.price, '0'),
        gt(tradesTable.amount, '0'),
        or(isNull(tradesTable.engineOwner), ne(tradesTable.engineOwner, 'SPOT_CANONICAL')),
      ))
      .orderBy(tradesTable.executedAt)
      .limit(limit);
  }

  async rebuildPnlForAllSells(): Promise<{ updated: number; skipped: number; errors: number }> {
    let updated = 0, skipped = 0, errors = 0;

    // Get all filled trades sorted by executedAt for FIFO matching
    const allTrades = await db.select().from(tradesTable)
      .where(and(
        eq(tradesTable.status, 'filled'),
        gt(tradesTable.price, '0'),
        gt(tradesTable.amount, '0'),
        or(isNull(tradesTable.engineOwner), ne(tradesTable.engineOwner, 'SPOT_CANONICAL')),
      ))
      .orderBy(tradesTable.executedAt);

    // Group trades by pair+exchange for FIFO matching
    const groups: Record<string, typeof allTrades> = {};
    for (const t of allTrades) {
      const key = `${t.pair}||${(t.exchange ?? 'kraken').toLowerCase()}`;
      if (!groups[key]) groups[key] = [];
      groups[key].push(t);
    }

    const feePctForExchange = (ex: string) => {
      if (ex === 'revolutx') return 0.09;
      return 0.40;
    };

    for (const [groupKey, trades] of Object.entries(groups)) {
      const exchange = groupKey.split('||')[1] || 'kraken';
      const buys = trades.filter(t => t.type === 'buy');
      const sells = trades.filter(t => t.type === 'sell');

      let buyIndex = 0;
      let buyRemaining = buys[0] ? parseFloat(String(buys[0].amount)) : 0;

      for (const sell of sells) {
        const needsPnl = sell.realizedPnlUsd == null || String(sell.realizedPnlUsd).trim().length === 0;
        
        if (!needsPnl) {
          // Consume FIFO quantities so later sells are priced correctly
          let toConsume = parseFloat(String(sell.amount));
          while (toConsume > 0.00000001 && buyIndex < buys.length) {
            const matchAmount = Math.min(buyRemaining, toConsume);
            toConsume -= matchAmount;
            buyRemaining -= matchAmount;
            if (buyRemaining <= 0.00000001) {
              buyIndex++;
              buyRemaining = buys[buyIndex] ? parseFloat(String(buys[buyIndex].amount)) : 0;
            }
          }
          skipped++;
          continue;
        }

        // Strategy 0 (preferred): If we have lot_matches for this sell fill (lot-based accounting), use them.
        // This prevents global FIFO contamination when the bot manages lots.
        try {
          const extId = (sell as any).krakenOrderId ? String((sell as any).krakenOrderId) : null;
          if (extId) {
            const matches = await this.getLotMatchesBySellFillTxid(extId);
            if (matches.length > 0) {
              const agg = matches.reduce(
                (acc, m) => {
                  const qty = parseFloat(String(m.matchedQty));
                  const buyPrice = parseFloat(String(m.buyPrice));
                  const pnlNet = parseFloat(String(m.pnlNet));
                  if (Number.isFinite(qty) && Number.isFinite(buyPrice)) {
                    acc.cost += qty * buyPrice;
                    acc.qty += qty;
                  }
                  if (Number.isFinite(pnlNet)) acc.pnl += pnlNet;
                  return acc;
                },
                { cost: 0, qty: 0, pnl: 0 }
              );
              if (agg.qty > 0 && agg.cost > 0) {
                const avgEntryPrice = agg.cost / agg.qty;
                const pnlPct = (agg.pnl / agg.cost) * 100;
                await this.updateTradePnlByKrakenOrderId(extId, {
                  entryPrice: avgEntryPrice.toFixed(8),
                  realizedPnlUsd: agg.pnl.toFixed(8),
                  realizedPnlPct: pnlPct.toFixed(4),
                });
                updated++;
                continue;
              }
            }
          }
        } catch (e: any) {
          console.warn(`[rebuildPnl] lot_matches strategy failed for sell ${sell.id}: ${e?.message ?? String(e)}`);
        }

        let sellRemaining = parseFloat(String(sell.amount));
        let totalCost = 0;
        let totalAmount = 0;

        while (sellRemaining > 0.00000001 && buyIndex < buys.length) {
          const buy = buys[buyIndex];
          const matchAmount = Math.min(buyRemaining, sellRemaining);
          totalCost += matchAmount * parseFloat(String(buy.price));
          totalAmount += matchAmount;
          sellRemaining -= matchAmount;
          buyRemaining -= matchAmount;
          if (buyRemaining <= 0.00000001) {
            buyIndex++;
            buyRemaining = buys[buyIndex] ? parseFloat(String(buys[buyIndex].amount)) : 0;
          }
        }

        if (totalAmount > 0.00000001) {
          try {
            const avgEntryPrice = totalCost / totalAmount;
            const sellPrice = parseFloat(String(sell.price));
            const revenue = totalAmount * sellPrice;
            const pnlGross = revenue - totalCost;
            const feePct = feePctForExchange(exchange);
            const entryFee = totalCost * (feePct / 100);
            const exitFee = revenue * (feePct / 100);
            const pnlNet = pnlGross - entryFee - exitFee;
            const pnlPct = totalCost > 0 ? (pnlNet / totalCost) * 100 : 0;

            await this.updateTradePnl(
              sell.id,
              avgEntryPrice.toFixed(8),
              pnlNet.toFixed(8),
              pnlPct.toFixed(4)
            );
            updated++;
          } catch (e: any) {
            console.error(`[rebuildPnl] Error updating trade ${sell.id}: ${e.message}`);
            errors++;
          }
        } else {
          skipped++;
        }
      }
    }

    return { updated, skipped, errors };
  }

  // === PORTFOLIO AGGREGATE (single SQL query, no JS limit, per-exchange breakdown) ===
  // SQL validation equivalent:
  //   SELECT SUM(realized_pnl_usd) FROM trades WHERE type='sell' AND status='filled' AND price>0 AND amount>0 AND realized_pnl_usd IS NOT NULL;
  async getPortfolioRealizedPnlAggregate(): Promise<{
    realizedPnlNet: number;
    realizedPnlKraken: number;
    realizedPnlRevolutx: number;
    sellsTotal: number;
    sellsWithPnl: number;
    sellsMissingPnl: number;
    wins: number;
    losses: number;
    todayRealizedPnl: number;
  }> {
    const result = await db.select({
      realizedPnlNet: sql<string>`COALESCE(SUM(CASE WHEN ${tradesTable.type} = 'sell' AND ${tradesTable.realizedPnlUsd} IS NOT NULL THEN ${tradesTable.realizedPnlUsd} ELSE 0 END), 0)`,
      realizedPnlKraken: sql<string>`COALESCE(SUM(CASE WHEN ${tradesTable.type} = 'sell' AND ${tradesTable.exchange} = 'kraken' AND ${tradesTable.realizedPnlUsd} IS NOT NULL THEN ${tradesTable.realizedPnlUsd} ELSE 0 END), 0)`,
      realizedPnlRevolutx: sql<string>`COALESCE(SUM(CASE WHEN ${tradesTable.type} = 'sell' AND ${tradesTable.exchange} = 'revolutx' AND ${tradesTable.realizedPnlUsd} IS NOT NULL THEN ${tradesTable.realizedPnlUsd} ELSE 0 END), 0)`,
      sellsTotal: sql<string>`COUNT(CASE WHEN ${tradesTable.type} = 'sell' THEN 1 END)`,
      sellsWithPnl: sql<string>`COUNT(CASE WHEN ${tradesTable.type} = 'sell' AND ${tradesTable.realizedPnlUsd} IS NOT NULL THEN 1 END)`,
      sellsMissingPnl: sql<string>`COUNT(CASE WHEN ${tradesTable.type} = 'sell' AND ${tradesTable.realizedPnlUsd} IS NULL THEN 1 END)`,
      wins: sql<string>`COUNT(CASE WHEN ${tradesTable.type} = 'sell' AND ${tradesTable.realizedPnlUsd} IS NOT NULL AND ${tradesTable.realizedPnlUsd} > 0 THEN 1 END)`,
      losses: sql<string>`COUNT(CASE WHEN ${tradesTable.type} = 'sell' AND ${tradesTable.realizedPnlUsd} IS NOT NULL AND ${tradesTable.realizedPnlUsd} < 0 THEN 1 END)`,
      todayRealizedPnl: sql<string>`COALESCE(SUM(CASE WHEN ${tradesTable.type} = 'sell' AND ${tradesTable.realizedPnlUsd} IS NOT NULL AND DATE(COALESCE(${tradesTable.executedAt}, ${tradesTable.createdAt})) = CURRENT_DATE THEN ${tradesTable.realizedPnlUsd} ELSE 0 END), 0)`,
    })
    .from(tradesTable)
    .where(and(
      eq(tradesTable.status, 'filled'),
      gt(tradesTable.price, '0'),
      gt(tradesTable.amount, '0'),
      or(isNull(tradesTable.engineOwner), ne(tradesTable.engineOwner, 'SPOT_CANONICAL')),
    ));

    const row = result[0];
    return {
      realizedPnlNet: parseFloat(String(row?.realizedPnlNet ?? '0')),
      realizedPnlKraken: parseFloat(String(row?.realizedPnlKraken ?? '0')),
      realizedPnlRevolutx: parseFloat(String(row?.realizedPnlRevolutx ?? '0')),
      sellsTotal: parseInt(String(row?.sellsTotal ?? '0'), 10),
      sellsWithPnl: parseInt(String(row?.sellsWithPnl ?? '0'), 10),
      sellsMissingPnl: parseInt(String(row?.sellsMissingPnl ?? '0'), 10),
      wins: parseInt(String(row?.wins ?? '0'), 10),
      losses: parseInt(String(row?.losses ?? '0'), 10),
      todayRealizedPnl: parseFloat(String(row?.todayRealizedPnl ?? '0')),
    };
  }

  async getTrades(limit: number = 50): Promise<Trade[]> {
    // Hide invalid historical artifacts (e.g. filled trades with price=0) from API/UI.
    // Keep pending trades visible.
    return await db.select().from(tradesTable)
      .where(and(
        or(
          ne(tradesTable.status, 'filled'),
          and(gt(tradesTable.price, '0'), gt(tradesTable.amount, '0'))
        ),
        or(isNull(tradesTable.engineOwner), ne(tradesTable.engineOwner, 'SPOT_CANONICAL')),
      ))
      .orderBy(desc(tradesTable.createdAt))
      .limit(limit);
  }

  async getRecentTradesForReconcile(params: {
    pair: string;
    exchange: 'kraken' | 'revolutx';
    origin?: string;
    since?: Date;
    limit?: number;
    executedByBot?: boolean;
  }): Promise<Trade[]> {
    const {
      pair,
      exchange,
      origin = 'sync',
      since = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000),
      limit = 100,
      executedByBot,
    } = params;

    const conditions: any[] = [
      eq(tradesTable.pair, pair),
      eq(tradesTable.exchange, exchange),
      eq(tradesTable.status, 'filled'),
      gt(tradesTable.executedAt, since),
    ];

    if (origin) {
      conditions.push(eq(tradesTable.origin, origin));
    }
    
    if (executedByBot !== undefined) {
      conditions.push(eq(tradesTable.executedByBot, executedByBot));
    }

    return await db.select().from(tradesTable)
      .where(and(...conditions))
      .orderBy(desc(tradesTable.executedAt))
      .limit(limit);
  }

  async getClosedTrades(options: { limit?: number; offset?: number; pair?: string; exchange?: 'kraken' | 'revolutx'; result?: 'winner' | 'loser' | 'all'; type?: 'all' | 'buy' | 'sell' }): Promise<{ trades: Trade[]; total: number }> {
    const { limit = 10, offset = 0, pair, exchange, result = 'all', type = 'all' } = options;
    
    const conditions: any[] = [];
    
    if (type !== 'all') {
      conditions.push(eq(tradesTable.type, type));
    }
    
    if (pair) {
      conditions.push(eq(tradesTable.pair, pair));
    }

    if (exchange) {
      conditions.push(eq(tradesTable.exchange, exchange));
    }
    
    if (result === 'winner') {
      conditions.push(gt(tradesTable.realizedPnlUsd, '0'));
    } else if (result === 'loser') {
      conditions.push(lt(tradesTable.realizedPnlUsd, '0'));
    }
    
    // For closed trades, only show FILLED trades with valid price & amount
    conditions.push(eq(tradesTable.status, 'filled'));
    conditions.push(gt(tradesTable.price, '0'));
    conditions.push(gt(tradesTable.amount, '0'));
    const whereClause = and(...conditions);
    
    const tradesQuery = db.select().from(tradesTable)
      .orderBy(desc(tradesTable.executedAt))
      .limit(limit)
      .offset(offset);
    
    const countQuery = db.select({ count: sql<number>`count(*)` }).from(tradesTable);
    
    const trades = await tradesQuery.where(whereClause);
    const countResult = await countQuery.where(whereClause);
    
    return { trades, total: Number(countResult[0]?.count || 0) };
  }

  async updateTradeStatus(tradeId: string, status: string, krakenOrderId?: string): Promise<void> {
    await db.update(tradesTable)
      .set({ status, krakenOrderId, executedAt: new Date() })
      .where(eq(tradesTable.tradeId, tradeId));
  }

  async getTradeByKrakenOrderId(krakenOrderId: string): Promise<Trade | undefined> {
    const trades = await db.select().from(tradesTable)
      .where(eq(tradesTable.krakenOrderId, krakenOrderId))
      .limit(1);
    return trades[0];
  }

  async getTradeByComposite(exchange: string, pair: string, tradeId: string): Promise<Trade | undefined> {
    const trades = await db.select().from(tradesTable)
      .where(and(
        eq(tradesTable.exchange, exchange),
        eq(tradesTable.pair, pair),
        eq(tradesTable.tradeId, tradeId)
      ))
      .limit(1);
    return trades[0];
  }

  async updateTradeByCompositeKey(
    exchange: string,
    pair: string,
    tradeId: string,
    patch: Partial<InsertTrade>
  ): Promise<Trade | undefined> {
    const [updated] = await db.update(tradesTable)
      .set(patch)
      .where(and(
        eq(tradesTable.exchange, exchange),
        eq(tradesTable.pair, pair),
        eq(tradesTable.tradeId, tradeId)
      ))
      .returning();
    return updated;
  }

  // B1: Update trade by krakenOrderId with partial patch
  async updateTradeByKrakenOrderId(krakenOrderId: string, patch: Partial<InsertTrade>): Promise<Trade | undefined> {
    if (!krakenOrderId) return undefined;
    
    const [updated] = await db.update(tradesTable)
      .set(patch)
      .where(eq(tradesTable.krakenOrderId, krakenOrderId))
      .returning();
    return updated;
  }

  // Check for duplicate trade by characteristics (pair + amount + type + timestamp within 60 seconds)
  async findDuplicateTrade(pair: string, amount: string, type: string, executedAt: Date): Promise<Trade | undefined> {
    const trades = await db.select().from(tradesTable)
      .where(and(
        eq(tradesTable.pair, pair),
        eq(tradesTable.amount, amount),
        eq(tradesTable.type, type),
        sql`ABS(EXTRACT(EPOCH FROM (${tradesTable.executedAt} - ${executedAt}))) < 60`
      ))
      .limit(1);
    return trades[0];
  }

  async getTradeByLotId(lotId: string): Promise<Trade | undefined> {
    // lotId typically equals krakenOrderId for synced trades
    const trades = await db.select().from(tradesTable)
      .where(eq(tradesTable.krakenOrderId, lotId))
      .limit(1);
    return trades[0];
  }

  async getSellMatchingBuy(pair: string, buyLotId: string): Promise<Trade | undefined> {
    // Find the BUY trade first to get its timestamp (case-insensitive)
    const buyTrade = await db.select().from(tradesTable)
      .where(and(
        eq(tradesTable.krakenOrderId, buyLotId),
        sql`UPPER(${tradesTable.type}) = 'BUY'`
      ))
      .limit(1);
    
    if (!buyTrade[0]) return undefined;
    
    // Find any SELL for the same pair that happened after this BUY (case-insensitive)
    const sellTrades = await db.select().from(tradesTable)
      .where(and(
        eq(tradesTable.pair, pair),
        sql`UPPER(${tradesTable.type}) = 'SELL'`,
        gt(tradesTable.executedAt, buyTrade[0].executedAt!)
      ))
      .orderBy(tradesTable.executedAt)
      .limit(1);
    
    return sellTrades[0];
  }

  async createNotification(notification: InsertNotification): Promise<Notification> {
    const [newNotification] = await db.insert(notificationsTable).values(notification).returning();
    return newNotification;
  }

  async getUnsentNotifications(): Promise<Notification[]> {
    return await db.select().from(notificationsTable)
      .where(eq(notificationsTable.telegramSent, false))
      .orderBy(desc(notificationsTable.createdAt));
  }

  async markNotificationSent(id: number): Promise<void> {
    await db.update(notificationsTable)
      .set({ telegramSent: true, sentAt: new Date() })
      .where(eq(notificationsTable.id, id));
  }

  async saveMarketData(data: InsertMarketData): Promise<MarketData> {
    const [newData] = await db.insert(marketDataTable).values(data).returning();
    return newData;
  }

  async getLatestMarketData(pair: string): Promise<MarketData | undefined> {
    const data = await db.select().from(marketDataTable)
      .where(eq(marketDataTable.pair, pair))
      .orderBy(desc(marketDataTable.timestamp))
      .limit(1);
    return data[0];
  }

  async getTelegramChats(): Promise<TelegramChat[]> {
    return await db.select().from(telegramChatsTable).orderBy(desc(telegramChatsTable.createdAt));
  }

  async getActiveTelegramChats(): Promise<TelegramChat[]> {
    return await db.select().from(telegramChatsTable)
      .where(eq(telegramChatsTable.isActive, true))
      .orderBy(desc(telegramChatsTable.createdAt));
  }

  async getTelegramChatByChatId(chatId: string): Promise<TelegramChat | undefined> {
    const chats = await db.select().from(telegramChatsTable)
      .where(eq(telegramChatsTable.chatId, chatId))
      .limit(1);
    return chats[0];
  }

  async createTelegramChat(chat: InsertTelegramChat): Promise<TelegramChat> {
    const [newChat] = await db.insert(telegramChatsTable).values(chat).returning();
    return newChat;
  }

  async updateTelegramChat(id: number, chat: Partial<InsertTelegramChat>): Promise<TelegramChat> {
    const [updated] = await db.update(telegramChatsTable)
      .set(chat)
      .where(eq(telegramChatsTable.id, id))
      .returning();
    return updated;
  }

  async deleteTelegramChat(id: number): Promise<void> {
    await db.delete(telegramChatsTable).where(eq(telegramChatsTable.id, id));
  }

  // ============================================================
  // Telegram Bot Tokens
  // ============================================================
  async getTelegramBotTokens(): Promise<TelegramBotToken[]> {
    return await db.select().from(telegramBotTokensTable)
      .where(isNull(telegramBotTokensTable.deletedAt))
      .orderBy(desc(telegramBotTokensTable.createdAt));
  }

  async getActiveTelegramBotTokens(): Promise<TelegramBotToken[]> {
    return await db.select().from(telegramBotTokensTable)
      .where(and(
        eq(telegramBotTokensTable.isActive, true),
        isNull(telegramBotTokensTable.deletedAt)
      ))
      .orderBy(desc(telegramBotTokensTable.createdAt));
  }

  async getDefaultTelegramBotToken(): Promise<TelegramBotToken | undefined> {
    const tokens = await db.select().from(telegramBotTokensTable)
      .where(and(
        eq(telegramBotTokensTable.isDefault, true),
        eq(telegramBotTokensTable.isActive, true),
        isNull(telegramBotTokensTable.deletedAt)
      ))
      .limit(1);
    return tokens[0];
  }

  async getTelegramBotTokenById(id: number): Promise<TelegramBotToken | undefined> {
    const tokens = await db.select().from(telegramBotTokensTable)
      .where(and(
        eq(telegramBotTokensTable.id, id),
        isNull(telegramBotTokensTable.deletedAt)
      ))
      .limit(1);
    return tokens[0];
  }

  async createTelegramBotToken(token: Omit<TelegramBotToken, "id" | "createdAt" | "updatedAt" | "lastValidatedAt" | "lastError" | "deletedAt">): Promise<TelegramBotToken> {
    const [newToken] = await db.insert(telegramBotTokensTable).values({
      ...token,
      lastValidatedAt: null,
      lastError: null,
      deletedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    }).returning();
    return newToken;
  }

  async updateTelegramBotToken(id: number, token: Partial<TelegramBotToken>): Promise<TelegramBotToken> {
    const [updated] = await db.update(telegramBotTokensTable)
      .set({ ...token, updatedAt: new Date() })
      .where(eq(telegramBotTokensTable.id, id))
      .returning();
    return updated;
  }

  async deleteTelegramBotToken(id: number): Promise<void> {
    await db.update(telegramBotTokensTable)
      .set({ deletedAt: new Date(), isActive: false })
      .where(eq(telegramBotTokensTable.id, id));
  }

  async validateTelegramBotToken(id: number): Promise<{ valid: boolean; error?: string }> {
    const token = await this.getTelegramBotTokenById(id);
    if (!token) {
      return { valid: false, error: "Token not found" };
    }

    try {
      // Validar token haciendo un getMe call a Telegram API
      const TelegramBot = require('node-telegram-bot-api');
      const bot = new TelegramBot(token.tokenEncrypted);
      await bot.getMe();
      await this.updateTelegramBotToken(id, {
        lastValidatedAt: new Date(),
        lastError: null,
      });
      return { valid: true };
    } catch (error: any) {
      const errorMsg = error.message || "Unknown error";
      await this.updateTelegramBotToken(id, {
        lastValidatedAt: new Date(),
        lastError: errorMsg,
      });
      return { valid: false, error: errorMsg };
    }
  }

  // ============================================================
  // Telegram Alert Rules
  // ============================================================
  async getTelegramAlertRules(chatId?: number): Promise<TelegramAlertRule[]> {
    if (chatId) {
      return await db.select().from(telegramAlertRulesTable)
        .where(eq(telegramAlertRulesTable.chatId, chatId))
        .orderBy(telegramAlertRulesTable.mode, telegramAlertRulesTable.alertType);
    }
    return await db.select().from(telegramAlertRulesTable)
      .orderBy(telegramAlertRulesTable.chatId, telegramAlertRulesTable.mode, telegramAlertRulesTable.alertType);
  }

  async getTelegramAlertRulesByMode(chatId: number, mode: string): Promise<TelegramAlertRule[]> {
    return await db.select().from(telegramAlertRulesTable)
      .where(and(
        eq(telegramAlertRulesTable.chatId, chatId),
        eq(telegramAlertRulesTable.mode, mode)
      ))
      .orderBy(telegramAlertRulesTable.alertType);
  }

  async createTelegramAlertRule(rule: Omit<TelegramAlertRule, "id" | "createdAt" | "updatedAt">): Promise<TelegramAlertRule> {
    const [newRule] = await db.insert(telegramAlertRulesTable).values({
      ...rule,
      createdAt: new Date(),
      updatedAt: new Date(),
    }).returning();
    return newRule;
  }

  async updateTelegramAlertRule(id: number, rule: Partial<TelegramAlertRule>): Promise<TelegramAlertRule> {
    const [updated] = await db.update(telegramAlertRulesTable)
      .set({ ...rule, updatedAt: new Date() })
      .where(eq(telegramAlertRulesTable.id, id))
      .returning();
    return updated;
  }

  async deleteTelegramAlertRule(id: number): Promise<void> {
    await db.delete(telegramAlertRulesTable).where(eq(telegramAlertRulesTable.id, id));
  }

  async upsertTelegramAlertRule(rule: Omit<TelegramAlertRule, "id" | "createdAt" | "updatedAt">): Promise<TelegramAlertRule> {
    const existing = await db.select().from(telegramAlertRulesTable)
      .where(and(
        eq(telegramAlertRulesTable.chatId, rule.chatId),
        eq(telegramAlertRulesTable.mode, rule.mode),
        eq(telegramAlertRulesTable.alertType, rule.alertType)
      ))
      .limit(1);

    if (existing.length > 0) {
      return await this.updateTelegramAlertRule(existing[0].id, rule);
    } else {
      return await this.createTelegramAlertRule(rule);
    }
  }

  // ============================================================
  // Telegram Global Config
  // ============================================================
  async getTelegramGlobalConfig(): Promise<TelegramGlobalConfig | undefined> {
    const rows = await db.select().from(telegramGlobalConfigTable).limit(1);
    return rows[0];
  }

  async updateTelegramGlobalConfig(updates: Partial<TelegramGlobalConfig>): Promise<TelegramGlobalConfig | undefined> {
    const [updated] = await db.update(telegramGlobalConfigTable)
      .set({ ...updates, updatedAt: new Date() })
      .where(eq(telegramGlobalConfigTable.id, 1))
      .returning();
    return updated;
  }

  // ============================================================
  // Telegram Alert Events Audit
  // ============================================================
  async insertTelegramAlertEvent(event: InsertTelegramAlertEvent): Promise<void> {
    try {
      await db.insert(telegramAlertEventsTable).values(event);
    } catch (err) {
      console.error('[storage] Failed to insert telegram alert event:', err);
    }
  }

  async getRecentTelegramAlertEvents(limit: number): Promise<any[]> {
    return await db.select().from(telegramAlertEventsTable)
      .orderBy(desc(telegramAlertEventsTable.timestamp))
      .limit(limit);
  }

  // ============================================================
  // Telegram Command Log
  // ============================================================
  async insertTelegramCommandLog(entry: InsertTelegramCommandLog): Promise<void> {
    try {
      await db.insert(telegramCommandLogTable).values(entry);
    } catch (err) {
      console.error('[storage] Failed to insert telegram command log:', err);
    }
  }

  async getRecentTelegramCommandLogs(limit: number): Promise<any[]> {
    return await db.select().from(telegramCommandLogTable)
      .orderBy(desc(telegramCommandLogTable.timestamp))
      .limit(limit);
  }

  async ensureDefaultChat(): Promise<void> {
    // Check if there's already a default chat
    const existingDefault = await db.select()
      .from(telegramChatsTable)
      .where(eq(telegramChatsTable.isDefault, true))
      .limit(1);

    if (existingDefault.length === 0) {
      // Get legacy chat_id from api_config
      const apiConfig = await this.getApiConfig();
      if (apiConfig?.telegramChatId) {
        // Create default chat from legacy config
        await this.createTelegramChat({
          name: "Chat por defecto",
          chatId: apiConfig.telegramChatId,
          isDefault: true,
          alertTrades: true,
          alertErrors: true,
          alertSystem: true,
          alertBalance: false,
          alertHeartbeat: false,
          isActive: true
        });
      }
    }
  }

  async setDefaultChat(chatId: number): Promise<void> {
    // Remove default from all chats
    await db.update(telegramChatsTable)
      .set({ isDefault: false })
      .where(eq(telegramChatsTable.isDefault, true));

    // Set new default
    await db.update(telegramChatsTable)
      .set({ isDefault: true })
      .where(eq(telegramChatsTable.id, chatId));
  }

  async getDefaultChat(): Promise<TelegramChat | undefined> {
    const [defaultChat] = await db.select()
      .from(telegramChatsTable)
      .where(eq(telegramChatsTable.isDefault, true))
      .limit(1);
    return defaultChat;
  }

  async getOpenPositions(): Promise<OpenPosition[]> {
    return await db.select().from(openPositionsTable)
      .where(or(isNull(openPositionsTable.engineOwner), ne(openPositionsTable.engineOwner, 'SPOT_CANONICAL')));
  }

  async getOpenPosition(pair: string): Promise<OpenPosition | undefined> {
    const positions = await db.select().from(openPositionsTable)
      .where(eq(openPositionsTable.pair, pair))
      .limit(1);
    return positions[0];
  }

  async getOpenPositionByLotId(lotId: string): Promise<OpenPosition | undefined> {
    const positions = await db.select().from(openPositionsTable)
      .where(eq(openPositionsTable.lotId, lotId))
      .limit(1);
    return positions[0];
  }

  async getOpenPositionsByPair(pair: string): Promise<OpenPosition[]> {
    return await db.select().from(openPositionsTable)
      .where(and(
        eq(openPositionsTable.pair, pair),
        or(isNull(openPositionsTable.engineOwner), ne(openPositionsTable.engineOwner, 'SPOT_CANONICAL')),
      ));
  }

  async saveOpenPosition(position: InsertOpenPosition): Promise<OpenPosition> {
    const existing = await this.getOpenPosition(position.pair);
    if (existing) {
      const [updated] = await db.update(openPositionsTable)
        .set({ ...position, updatedAt: new Date() })
        .where(eq(openPositionsTable.pair, position.pair))
        .returning();
      return updated;
    }
    const [newPosition] = await db.insert(openPositionsTable).values(position).returning();
    return newPosition;
  }

  async saveOpenPositionByLotId(position: InsertOpenPosition): Promise<OpenPosition> {
    if (!position.lotId) {
      throw new Error("lotId is required for saveOpenPositionByLotId");
    }
    const existing = await this.getOpenPositionByLotId(position.lotId);
    if (existing) {
      const [updated] = await db.update(openPositionsTable)
        .set({ ...position, updatedAt: new Date() })
        .where(eq(openPositionsTable.lotId, position.lotId))
        .returning();
      return updated;
    }
    const [newPosition] = await db.insert(openPositionsTable).values(position).returning();
    return newPosition;
  }

  async updateOpenPosition(pair: string, updates: Partial<InsertOpenPosition>): Promise<OpenPosition | undefined> {
    const [updated] = await db.update(openPositionsTable)
      .set({ ...updates, updatedAt: new Date() })
      .where(eq(openPositionsTable.pair, pair))
      .returning();
    return updated;
  }

  async updateOpenPositionByLotId(lotId: string, updates: Partial<InsertOpenPosition>): Promise<OpenPosition | undefined> {
    const [updated] = await db.update(openPositionsTable)
      .set({ ...updates, updatedAt: new Date() })
      .where(eq(openPositionsTable.lotId, lotId))
      .returning();
    return updated;
  }

  async updateOpenPositionLotId(id: number, lotId: string): Promise<void> {
    await db.update(openPositionsTable)
      .set({ lotId, updatedAt: new Date() })
      .where(eq(openPositionsTable.id, id));
  }

  async deleteOpenPosition(pair: string): Promise<void> {
    await db.delete(openPositionsTable).where(eq(openPositionsTable.pair, pair));
  }

  async deleteOpenPositionByLotId(lotId: string): Promise<void> {
    await db.delete(openPositionsTable).where(eq(openPositionsTable.lotId, lotId));
  }

  async deleteOpenPositionsByExchange(exchange: string): Promise<number> {
    const result = await db.execute(sql`
      DELETE FROM open_positions
      WHERE exchange = ${exchange}
    `);
    return Number(result.rowCount || 0);
  }

  async getOpenPositionsWithQtyRemaining(): Promise<OpenPosition[]> {
    // Returns only positions with qtyRemaining > 0 (or null which means not yet initialized)
    // Excludes SPOT_CANONICAL positions to prevent legacy engine from managing SPOT positions.
    return await db.select().from(openPositionsTable)
      .where(and(
        sql`${openPositionsTable.qtyRemaining} > 0 OR ${openPositionsTable.qtyRemaining} IS NULL`,
        or(isNull(openPositionsTable.engineOwner), ne(openPositionsTable.engineOwner, 'SPOT_CANONICAL')),
      ))
      .orderBy(openPositionsTable.openedAt);
  }

  async updateOpenPositionQty(lotId: string, qtyRemaining: string, qtyFilled: string): Promise<void> {
    await db.update(openPositionsTable)
      .set({ qtyRemaining, qtyFilled, updatedAt: new Date() })
      .where(eq(openPositionsTable.lotId, lotId));
  }

  async initializeQtyRemainingForAll(): Promise<number> {
    // Initialize qtyRemaining = amount for all positions where qtyRemaining is null
    const result = await db.execute(sql`
      UPDATE open_positions 
      SET qty_remaining = amount, qty_filled = '0'
      WHERE qty_remaining IS NULL
    `);
    return Number(result.rowCount || 0);
  }

  async markTradeApplied(params: { exchange: string; pair: string; tradeId: string }): Promise<boolean> {
    const { exchange, pair, tradeId } = params;
    const result = await db.execute(sql`
      INSERT INTO applied_trades (exchange, pair, trade_id)
      VALUES (${exchange}, ${pair}, ${tradeId})
      ON CONFLICT (exchange, pair, trade_id)
      DO NOTHING
      RETURNING id
    `);
    return Number(result.rowCount || 0) > 0;
  }

  async unmarkTradeApplied(params: { exchange: string; pair: string; tradeId: string }): Promise<void> {
    const { exchange, pair, tradeId } = params;
    await db.delete(appliedTradesTable)
      .where(and(
        eq(appliedTradesTable.exchange, exchange),
        eq(appliedTradesTable.pair, pair),
        eq(appliedTradesTable.tradeId, tradeId)
      ));
  }

  // Trade fills
  async upsertTradeFill(fill: InsertTradeFill): Promise<{ inserted: boolean; fill?: TradeFill }> {
    const existing = await this.getTradeFillByTxid(fill.txid);
    if (existing) {
      return { inserted: false, fill: existing };
    }
    try {
      const [newFill] = await db.insert(tradeFillsTable).values(fill).returning();
      return { inserted: true, fill: newFill };
    } catch (error: any) {
      if (error.code === '23505') { // Unique violation
        const existingFill = await this.getTradeFillByTxid(fill.txid);
        return { inserted: false, fill: existingFill };
      }
      throw error;
    }
  }

  async getTradeFillByTxid(txid: string): Promise<TradeFill | undefined> {
    const fills = await db.select().from(tradeFillsTable)
      .where(eq(tradeFillsTable.txid, txid))
      .limit(1);
    return fills[0];
  }

  async getUnmatchedSellFills(pair: string): Promise<TradeFill[]> {
    return await db.select().from(tradeFillsTable)
      .where(and(
        eq(tradeFillsTable.pair, pair),
        sql`UPPER(${tradeFillsTable.type}) = 'SELL'`,
        eq(tradeFillsTable.matched, false)
      ))
      .orderBy(tradeFillsTable.executedAt);
  }

  async markFillAsMatched(txid: string): Promise<void> {
    await db.update(tradeFillsTable)
      .set({ matched: true })
      .where(eq(tradeFillsTable.txid, txid));
  }

  async getLotMatchesBySellFillTxid(sellFillTxid: string): Promise<LotMatch[]> {
    return await db.select().from(lotMatchesTable)
      .where(eq(lotMatchesTable.sellFillTxid, sellFillTxid))
      .orderBy(lotMatchesTable.createdAt);
  }

  async getRecentTradeFills(limit: number = 20, exchange?: string): Promise<TradeFill[]> {
    // Note: tradeFills table doesn't have exchange column, so we ignore exchange filter for now
    // In future, we could add exchange column or join with trades table
    return await db.select()
      .from(tradeFillsTable)
      .orderBy(desc(tradeFillsTable.executedAt))
      .limit(limit);
  }

  // Lot matches
  async createLotMatch(match: InsertLotMatch): Promise<LotMatch> {
    try {
      const [newMatch] = await db.insert(lotMatchesTable).values(match).returning();
      return newMatch;
    } catch (error: any) {
      if (error.code === '23505') { // Unique violation - already exists
        const existing = await this.getLotMatchBySellFillAndLot(match.sellFillTxid, match.lotId);
        if (existing) return existing;
      }
      throw error;
    }
  }

  async getLotMatchesByLotId(lotId: string): Promise<LotMatch[]> {
    return await db.select().from(lotMatchesTable)
      .where(eq(lotMatchesTable.lotId, lotId))
      .orderBy(lotMatchesTable.createdAt);
  }

  async getLotMatchBySellFillAndLot(sellFillTxid: string, lotId: string): Promise<LotMatch | undefined> {
    const matches = await db.select().from(lotMatchesTable)
      .where(and(
        eq(lotMatchesTable.sellFillTxid, sellFillTxid),
        eq(lotMatchesTable.lotId, lotId)
      ))
      .limit(1);
    return matches[0];
  }

  async saveAiSample(sample: InsertAiTradeSample): Promise<AiTradeSample> {
    const [newSample] = await db.insert(aiTradeSamplesTable).values(sample).returning();
    return newSample;
  }

  async updateAiSample(sampleId: number, updates: Partial<InsertAiTradeSample>): Promise<AiTradeSample | undefined> {
    const [updated] = await db.update(aiTradeSamplesTable)
      .set(updates)
      .where(eq(aiTradeSamplesTable.id, sampleId))
      .returning();
    return updated;
  }

  async getAiSamples(options?: { complete?: boolean; limit?: number }): Promise<AiTradeSample[]> {
    const { complete, limit = 1000 } = options || {};
    if (complete !== undefined) {
      return await db.select().from(aiTradeSamplesTable)
        .where(eq(aiTradeSamplesTable.isComplete, complete))
        .orderBy(desc(aiTradeSamplesTable.createdAt))
        .limit(limit);
    }
    return await db.select().from(aiTradeSamplesTable)
      .orderBy(desc(aiTradeSamplesTable.createdAt))
      .limit(limit);
  }

  async getAiSamplesCount(complete?: boolean): Promise<number> {
    if (complete !== undefined) {
      const result = await db.select({ count: sql<number>`count(*)` })
        .from(aiTradeSamplesTable)
        .where(eq(aiTradeSamplesTable.isComplete, complete));
      return Number(result[0]?.count || 0);
    }
    const result = await db.select({ count: sql<number>`count(*)` }).from(aiTradeSamplesTable);
    return Number(result[0]?.count || 0);
  }

  async saveAiShadowDecision(decision: InsertAiShadowDecision): Promise<AiShadowDecision> {
    const [newDecision] = await db.insert(aiShadowDecisionsTable).values(decision).returning();
    return newDecision;
  }

  async updateAiShadowFinalPnl(tradeId: string, pnl: string): Promise<void> {
    await db.update(aiShadowDecisionsTable)
      .set({ finalPnlNet: pnl })
      .where(eq(aiShadowDecisionsTable.tradeId, tradeId));
  }

  async getAiShadowReport(): Promise<{
    total: number;
    pending: number;
    evaluated: number;
    blocked: number;
    allowed: number;
    blockedLosers: number;
    passedLosers: number;
    tableExists: boolean;
    recent: AiShadowDecision[];
  }> {
    const empty = { total: 0, pending: 0, evaluated: 0, blocked: 0, allowed: 0, blockedLosers: 0, passedLosers: 0, tableExists: false, recent: [] as AiShadowDecision[] };
    // Check table existence first — table may not exist yet (migration pending)
    try {
      const tableCheck = await db.execute(sql`
        SELECT EXISTS (
          SELECT 1 FROM information_schema.tables
          WHERE table_schema = 'public' AND table_name = 'ai_shadow_decisions'
        ) AS exists
      `);
      const tableExists = (tableCheck.rows?.[0] as any)?.exists === true;

      if (!tableExists) {
        return empty;
      }

      // COUNT all rows — do NOT filter by finalPnlNet (pending predictions matter too)
      const allDecisions = await db.select().from(aiShadowDecisionsTable)
        .orderBy(desc(aiShadowDecisionsTable.ts))
        .limit(500);

      const total = allDecisions.length;
      const pending = allDecisions.filter(d => d.finalPnlNet === null).length;
      const evaluated = total - pending;
      const blocked = allDecisions.filter(d => d.wouldBlock).length;
      const allowed = total - blocked;
      const blockedLosers = allDecisions.filter(d => d.wouldBlock && d.finalPnlNet !== null && parseFloat(d.finalPnlNet) < 0).length;
      const passedLosers = allDecisions.filter(d => !d.wouldBlock && d.finalPnlNet !== null && parseFloat(d.finalPnlNet) < 0).length;
      const recent = allDecisions.slice(0, 10);

      return { total, pending, evaluated, blocked, allowed, blockedLosers, passedLosers, tableExists: true, recent };
    } catch (e: any) {
      // If table doesn't exist or any other DB error, return empty report gracefully
      if (e?.message?.includes('does not exist') || e?.code === '42P01') {
        return empty;
      }
      throw e;
    }
  }

  async getAiConfig(): Promise<AiConfig | undefined> {
    const configs = await db.select().from(aiConfigTable).limit(1);
    if (configs.length === 0) {
      const [newConfig] = await db.insert(aiConfigTable).values({}).returning();
      return newConfig;
    }
    return configs[0];
  }

  async updateAiConfig(config: Partial<InsertAiConfig>): Promise<AiConfig> {
    const existing = await this.getAiConfig();
    if (!existing) {
      const [newConfig] = await db.insert(aiConfigTable).values(config as InsertAiConfig).returning();
      return newConfig;
    }
    const [updated] = await db.update(aiConfigTable)
      .set({ ...config, updatedAt: new Date() })
      .where(eq(aiConfigTable.id, existing.id))
      .returning();
    return updated;
  }

  async saveTrainingTrade(trade: InsertTrainingTrade): Promise<TrainingTrade> {
    const [newTrade] = await db.insert(trainingTradesTable).values(trade).returning();
    return newTrade;
  }

  async updateTrainingTrade(id: number, updates: Partial<InsertTrainingTrade>): Promise<TrainingTrade | undefined> {
    const [updated] = await db.update(trainingTradesTable)
      .set(updates)
      .where(eq(trainingTradesTable.id, id))
      .returning();
    return updated;
  }

  async getTrainingTradeByBuyTxid(buyTxid: string): Promise<TrainingTrade | undefined> {
    const trades = await db.select().from(trainingTradesTable)
      .where(eq(trainingTradesTable.buyTxid, buyTxid))
      .limit(1);
    return trades[0];
  }

  // Obtener duplicados por buyTxid para limpieza de training_trades
  async getDuplicateTrainingTradesByBuyTxid(): Promise<{ buyTxid: string; count: number; ids: number[] }[]> {
    const result = await db.execute(sql`
      SELECT buy_txid, COUNT(*) as count, ARRAY_AGG(id ORDER BY id) as ids
      FROM training_trades
      GROUP BY buy_txid
      HAVING COUNT(*) > 1
    `);
    return (result.rows as any[]).map(row => ({
      buyTxid: row.buy_txid,
      count: parseInt(row.count),
      ids: row.ids,
    }));
  }

  // Eliminar duplicados en training_trades manteniendo el más antiguo
  async deleteDuplicateTrainingTrades(): Promise<number> {
    const duplicates = await this.getDuplicateTrainingTradesByBuyTxid();
    let deleted = 0;
    
    for (const dup of duplicates) {
      const idsToDelete = dup.ids.slice(1);
      for (const id of idsToDelete) {
        await db.delete(trainingTradesTable).where(eq(trainingTradesTable.id, id));
        deleted++;
      }
    }
    
    return deleted;
  }

  async getTrainingTrades(options?: { closed?: boolean; labeled?: boolean; limit?: number }): Promise<TrainingTrade[]> {
    const { closed, labeled, limit = 1000 } = options || {};
    const conditions: any[] = [];
    
    if (closed !== undefined) {
      conditions.push(eq(trainingTradesTable.isClosed, closed));
    }
    if (labeled !== undefined) {
      conditions.push(eq(trainingTradesTable.isLabeled, labeled));
    }
    
    const whereClause = conditions.length > 0 
      ? (conditions.length === 1 ? conditions[0] : and(...conditions)) 
      : undefined;
    
    const query = db.select().from(trainingTradesTable)
      .orderBy(desc(trainingTradesTable.entryTs))
      .limit(limit);
    
    return whereClause ? await query.where(whereClause) : await query;
  }

  async getTrainingTradesCount(options?: { closed?: boolean; labeled?: boolean; hasOpenLots?: boolean }): Promise<number> {
    const { closed, labeled, hasOpenLots } = options || {};
    const conditions: any[] = [];
    
    if (closed !== undefined) {
      conditions.push(eq(trainingTradesTable.isClosed, closed));
    }
    if (labeled !== undefined) {
      conditions.push(eq(trainingTradesTable.isLabeled, labeled));
    }
    if (hasOpenLots === true) {
      conditions.push(sql`${trainingTradesTable.qtyRemaining} > 0`);
    }
    
    const whereClause = conditions.length > 0 
      ? (conditions.length === 1 ? conditions[0] : and(...conditions)) 
      : undefined;
    
    const query = db.select({ count: sql<number>`count(*)` }).from(trainingTradesTable);
    const result = whereClause ? await query.where(whereClause) : await query;
    return Number(result[0]?.count || 0);
  }

  async getDiscardReasonsDataset(): Promise<Record<string, number>> {
    const result = await db.select({
      discardReason: trainingTradesTable.discardReason,
      count: sql<number>`count(*)`,
    })
    .from(trainingTradesTable)
    .where(sql`${trainingTradesTable.discardReason} IS NOT NULL`)
    .groupBy(trainingTradesTable.discardReason);
    
    const reasons: Record<string, number> = {};
    for (const row of result) {
      if (row.discardReason) {
        reasons[row.discardReason] = Number(row.count);
      }
    }
    return reasons;
  }

  async getAllTradesForBackfill(): Promise<Trade[]> {
    return await db.select().from(tradesTable)
      .where(eq(tradesTable.status, 'filled'))
      .orderBy(sql`COALESCE(${tradesTable.executedAt}, ${tradesTable.createdAt})`);
  }

  async runTrainingTradesBackfill(): Promise<{ created: number; closed: number; labeled: number; discardReasons: Record<string, number>; dryRunCreated: number; dryRunSkipped: number }> {
    const allTrades = await this.getAllTradesForBackfill();
    const discardReasons: Record<string, number> = {};
    let created = 0;
    let closed = 0;
    let labeled = 0;
    
    const KRAKEN_FEE_RATE = 0.004;
    const REVOLUTX_FEE_RATE = 0.0009;
    const PNL_OUTLIER_THRESHOLD = 100; // Increased from 50% - crypto is volatile
    const MAX_HOLD_TIME_DAYS = 30;
    const MIN_FEE_PCT = 0.1; // Lowered from 0.5% - discount tiers exist
    const MAX_FEE_PCT = 2.5; // Raised from 2.0% - allow for spread costs
    const QTY_EPSILON = 0.00000001;

    const alreadyMatchedSellTxids = new Set<string>();
    const existingSellTxids = await db.select({ sellTxidsJson: trainingTradesTable.sellTxidsJson }).from(trainingTradesTable);
    for (const row of existingSellTxids) {
      const txids = (row.sellTxidsJson as string[]) || [];
      for (const txid of txids) {
        if (txid) alreadyMatchedSellTxids.add(txid);
      }
    }

    const feeRateByExchange = (ex?: string | null) => {
      if (ex === 'revolutx') return REVOLUTX_FEE_RATE;
      return KRAKEN_FEE_RATE;
    };

    const tradesByKey: Record<string, Trade[]> = {};
    for (const trade of allTrades) {
      const ex = ((trade as any).exchange as string | undefined) || 'kraken';
      const key = `${trade.pair}::${ex}`;
      if (!tradesByKey[key]) tradesByKey[key] = [];
      tradesByKey[key].push(trade);
    }
    
    for (const key of Object.keys(tradesByKey)) {
      const [pair, exchange] = key.split('::');
      const feeRate = feeRateByExchange(exchange);
      // Ordenación estable FIFO: timestamp + id (tie-breaker determinista)
      const pairTrades = tradesByKey[key].sort((a, b) => {
        const timeA = a.executedAt ? new Date(a.executedAt).getTime() : new Date(a.createdAt).getTime();
        const timeB = b.executedAt ? new Date(b.executedAt).getTime() : new Date(b.createdAt).getTime();
        if (timeA !== timeB) return timeA - timeB;
        // Tie-breaker: ID de base de datos (determinista)
        return a.id - b.id;
      });
      
      interface OpenLot {
        dbId: number | null;
        buyTxid: string;
        entryPrice: number;
        entryAmount: number;
        qtyRemaining: number;
        entryTs: Date;
        costUsd: number;
        entryFee: number;
        sellTxids: string[];
        totalRevenue: number;
        totalExitFee: number;
        lastSellTs: Date | null;
        lastSellPrice: number;
      }
      
      const openLots: OpenLot[] = [];
      
      for (const trade of pairTrades) {
        const tradeTime = trade.executedAt ? new Date(trade.executedAt) : new Date(trade.createdAt);
        const tradeAmount = parseFloat(trade.amount || '0');
        const tradePrice = parseFloat(trade.price || '0');
        const tradeTxid = trade.krakenOrderId || trade.tradeId;
        
        if (tradeAmount <= 0 || tradePrice <= 0) {
          discardReasons['datos_invalidos'] = (discardReasons['datos_invalidos'] || 0) + 1;
          continue;
        }
        
        if (trade.type === 'buy') {
          const existing = await this.getTrainingTradeByBuyTxid(tradeTxid);
          if (existing) {
            const qtyRem = parseFloat(existing.qtyRemaining || existing.entryAmount || '0');
            
            // Si ya está cerrado y etiquetado/descartado, es inmutable - no reprocesar
            if (existing.isClosed && qtyRem <= QTY_EPSILON) {
              // Trade ya procesado completamente - skip sin modificar
              continue;
            }
            
            // Solo añadir a openLots si tiene cantidad restante para procesar
            if (qtyRem > QTY_EPSILON) {
              openLots.push({
                dbId: existing.id,
                buyTxid: tradeTxid,
                entryPrice: parseFloat(existing.entryPrice),
                entryAmount: parseFloat(existing.entryAmount),
                qtyRemaining: qtyRem,
                entryTs: new Date(existing.entryTs),
                costUsd: parseFloat(existing.costUsd),
                entryFee: parseFloat(existing.entryFee || '0'),
                sellTxids: (existing.sellTxidsJson as string[]) || [],
                totalRevenue: parseFloat(existing.revenueUsd || '0'),
                totalExitFee: parseFloat(existing.exitFee || '0'),
                lastSellTs: existing.exitTs ? new Date(existing.exitTs) : null,
                lastSellPrice: parseFloat(existing.exitPrice || '0'),
              });
            }
            continue;
          }
          
          const buyCost = tradeAmount * tradePrice;
          const entryFee = buyCost * feeRate;
          
          const trainingTrade: InsertTrainingTrade = {
            pair,
            buyTxid: tradeTxid,
            entryPrice: trade.price,
            entryAmount: trade.amount,
            qtyRemaining: trade.amount,
            costUsd: buyCost.toFixed(8),
            entryFee: entryFee.toFixed(8),
            entryTs: tradeTime,
            sellTxidsJson: [],
            isClosed: false,
            isLabeled: false,
          };
          
          const saved = await this.saveTrainingTrade(trainingTrade);
          created++;
          
          openLots.push({
            dbId: saved.id,
            buyTxid: tradeTxid,
            entryPrice: tradePrice,
            entryAmount: tradeAmount,
            qtyRemaining: tradeAmount,
            entryTs: tradeTime,
            costUsd: buyCost,
            entryFee,
            sellTxids: [],
            totalRevenue: 0,
            totalExitFee: 0,
            lastSellTs: null,
            lastSellPrice: 0,
          });
          
        } else if (trade.type === 'sell') {
          if (alreadyMatchedSellTxids.has(tradeTxid)) {
            continue;
          }
          let remainingToSell = tradeAmount;
          const sellPrice = tradePrice;
          const sellTime = tradeTime;
          
          if (openLots.length === 0) {
            discardReasons['venta_sin_compra_previa'] = (discardReasons['venta_sin_compra_previa'] || 0) + 1;
            continue;
          }
          
          while (remainingToSell > QTY_EPSILON && openLots.length > 0) {
            const lot = openLots[0];
            const consumeQty = Math.min(remainingToSell, lot.qtyRemaining);
            const proportion = consumeQty / lot.entryAmount;
            const sellRevenue = consumeQty * sellPrice;
            const sellFee = sellRevenue * feeRate;
            
            lot.qtyRemaining -= consumeQty;
            remainingToSell -= consumeQty;
            lot.sellTxids.push(tradeTxid);
            lot.totalRevenue += sellRevenue;
            lot.totalExitFee += sellFee;
            lot.lastSellTs = sellTime;
            lot.lastSellPrice = sellPrice;
            
            if (lot.qtyRemaining <= QTY_EPSILON) {
              const pnlGross = lot.totalRevenue - lot.costUsd;
              const pnlNet = pnlGross - lot.entryFee - lot.totalExitFee;
              const pnlPct = (pnlNet / lot.costUsd) * 100;
              const holdTimeMinutes = Math.round((lot.lastSellTs!.getTime() - lot.entryTs.getTime()) / 60000);
              
              let discardReason: string | null = null;
              
              const totalFeePct = ((lot.entryFee + lot.totalExitFee) / lot.costUsd) * 100;
              if (totalFeePct > MAX_FEE_PCT || totalFeePct < MIN_FEE_PCT) {
                discardReason = 'comisiones_anormales';
              } else if (Math.abs(pnlPct) > PNL_OUTLIER_THRESHOLD) {
                discardReason = 'pnl_atipico';
              } else if (holdTimeMinutes / (60 * 24) > MAX_HOLD_TIME_DAYS) {
                discardReason = 'hold_excesivo';
              } else if (holdTimeMinutes < 0) {
                discardReason = 'timestamps_invalidos';
              }
              
              if (discardReason) {
                discardReasons[discardReason] = (discardReasons[discardReason] || 0) + 1;
              }
              
              const avgExitPrice = lot.totalRevenue / lot.entryAmount;
              
              await this.updateTrainingTrade(lot.dbId!, {
                sellTxid: lot.sellTxids[lot.sellTxids.length - 1],
                sellTxidsJson: lot.sellTxids,
                exitPrice: avgExitPrice.toFixed(8),
                exitAmount: lot.entryAmount.toFixed(8),
                qtyRemaining: '0',
                revenueUsd: lot.totalRevenue.toFixed(8),
                exitFee: lot.totalExitFee.toFixed(8),
                pnlGross: pnlGross.toFixed(8),
                pnlNet: pnlNet.toFixed(8),
                pnlPct: pnlPct.toFixed(4),
                holdTimeMinutes,
                labelWin: discardReason ? undefined : (pnlNet > 0 ? 1 : 0),
                exitTs: lot.lastSellTs!,
                isClosed: true,
                isLabeled: discardReason ? false : true,
                discardReason: discardReason || undefined,
              });
              
              closed++;
              if (!discardReason) labeled++;
              
              openLots.shift();
            } else {
              await this.updateTrainingTrade(lot.dbId!, {
                qtyRemaining: lot.qtyRemaining.toFixed(8),
                sellTxidsJson: lot.sellTxids,
              });
            }
          }
          
          if (remainingToSell > QTY_EPSILON) {
            discardReasons['venta_excede_lotes'] = (discardReasons['venta_excede_lotes'] || 0) + 1;
          }
        }
      }
      
      for (const lot of openLots) {
        if (lot.qtyRemaining > QTY_EPSILON && lot.qtyRemaining < lot.entryAmount) {
          await this.updateTrainingTrade(lot.dbId!, {
            qtyRemaining: lot.qtyRemaining.toFixed(8),
            sellTxidsJson: lot.sellTxids,
          });
        }
      }
    }
    
    // Invariance check: if qtyRemaining <= epsilon then normalize to 0 and ensure isClosed=true
    const allTrainingTrades = await db.select().from(trainingTradesTable);
    for (const trade of allTrainingTrades) {
      const qty = parseFloat(trade.qtyRemaining || trade.entryAmount || '0');
      if (qty <= QTY_EPSILON && qty > 0) {
        // Normalize tiny residuals to exactly 0
        await this.updateTrainingTrade(trade.id, { qtyRemaining: '0', isClosed: true });
      } else if (qty <= QTY_EPSILON && !trade.isClosed) {
        // qty is already 0 but isClosed is false - fix invariance
        await this.updateTrainingTrade(trade.id, { isClosed: true });
      }
    }
    
    // Also run dry-run backfill (Phase 2)
    const dryRunStats = await this.runDryRunTradesBackfill();

    return { created, closed, labeled, discardReasons, dryRunCreated: dryRunStats.created, dryRunSkipped: dryRunStats.skipped };
  }

  async checkSchemaHealth(): Promise<{ healthy: boolean; missingColumns: string[]; migrationRan: boolean }> {
    const missingColumns: string[] = [];
    
    // Check required columns in bot_config table
    const requiredBotConfigColumns = [
      { column: 'sg_max_open_lots_per_pair', table: 'bot_config' },
      { column: 'sg_pair_overrides', table: 'bot_config' },
      { column: 'dry_run_mode', table: 'bot_config' },
      { column: 'sg_min_entry_usd', table: 'bot_config' },
      { column: 'sg_allow_under_min', table: 'bot_config' },
      { column: 'sg_be_at_pct', table: 'bot_config' },
      { column: 'sg_trail_start_pct', table: 'bot_config' },
      { column: 'sg_trail_distance_pct', table: 'bot_config' },
      { column: 'sg_trail_step_pct', table: 'bot_config' },
      { column: 'sg_tp_fixed_enabled', table: 'bot_config' },
      { column: 'sg_tp_fixed_pct', table: 'bot_config' },
      { column: 'sg_scale_out_enabled', table: 'bot_config' },
      { column: 'sg_scale_out_pct', table: 'bot_config' },
      { column: 'sg_min_part_usd', table: 'bot_config' },
      { column: 'sg_scale_out_threshold', table: 'bot_config' },
      { column: 'sg_fee_cushion_pct', table: 'bot_config' },
      { column: 'sg_fee_cushion_auto', table: 'bot_config' },
      { column: 'error_alert_chat_id', table: 'bot_config' },
      { column: 'signal_rejection_alerts_enabled', table: 'bot_config' },
      { column: 'signal_rejection_alert_chat_id', table: 'bot_config' },
      { column: 'log_retention_enabled', table: 'bot_config' },
      { column: 'log_retention_days', table: 'bot_config' },
      { column: 'events_retention_enabled', table: 'bot_config' },
      { column: 'events_retention_days', table: 'bot_config' },
      { column: 'smart_exit_config', table: 'bot_config' },
    ];
    
    const requiredOpenPositionsColumns = [
      { column: 'lot_id', table: 'open_positions' },
      { column: 'sg_break_even_activated', table: 'open_positions' },
      { column: 'sg_trailing_activated', table: 'open_positions' },
      { column: 'sg_current_stop_price', table: 'open_positions' },
      { column: 'sg_scale_out_done', table: 'open_positions' },
      { column: 'config_snapshot_json', table: 'open_positions' },
      { column: 'entry_context_json', table: 'open_positions' },
    ];
    
    const allRequiredColumns = [...requiredBotConfigColumns, ...requiredOpenPositionsColumns];
    
    // Health check ONLY reports status - does NOT auto-migrate
    // Migration should be run by script/migrate.ts (Docker startup) or manually
    // This ensures the migration flow has a single source of truth
    for (const { column, table } of allRequiredColumns) {
      const result = await db.execute(sql`
        SELECT column_name FROM information_schema.columns 
        WHERE table_name = ${table} AND column_name = ${column}
      `);
      if (result.rows.length === 0) {
        missingColumns.push(`${table}.${column}`);
      }
    }
    
    if (missingColumns.length > 0) {
      console.warn(`[schema] Health check: missing columns detected: ${missingColumns.join(', ')}`);
      console.warn('[schema] Run "npx tsx script/migrate.ts" to fix schema issues');
    }

    const healthy = missingColumns.length === 0;
    return { healthy, missingColumns, migrationRan: healthy };
  }

  async runSchemaMigration(): Promise<{ success: boolean; columnsAdded: string[]; error?: string }> {
    const columnsAdded: string[] = [];
    
    try {
      // Define all migrations with safe ADD COLUMN IF NOT EXISTS
      const migrations = [
        // bot_config columns
        { table: 'bot_config', column: 'sg_max_open_lots_per_pair', sql: 'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS sg_max_open_lots_per_pair INTEGER DEFAULT 1' },
        { table: 'bot_config', column: 'sg_pair_overrides', sql: 'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS sg_pair_overrides JSONB' },
        { table: 'bot_config', column: 'dry_run_mode', sql: 'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS dry_run_mode BOOLEAN DEFAULT false' },
        { table: 'bot_config', column: 'sg_min_entry_usd', sql: 'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS sg_min_entry_usd DECIMAL(10,2) DEFAULT 100.00' },
        { table: 'bot_config', column: 'sg_allow_under_min', sql: 'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS sg_allow_under_min BOOLEAN DEFAULT true' },
        { table: 'bot_config', column: 'sg_be_at_pct', sql: 'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS sg_be_at_pct DECIMAL(5,2) DEFAULT 1.50' },
        { table: 'bot_config', column: 'sg_trail_start_pct', sql: 'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS sg_trail_start_pct DECIMAL(5,2) DEFAULT 2.00' },
        { table: 'bot_config', column: 'sg_trail_distance_pct', sql: 'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS sg_trail_distance_pct DECIMAL(5,2) DEFAULT 1.50' },
        { table: 'bot_config', column: 'sg_trail_step_pct', sql: 'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS sg_trail_step_pct DECIMAL(5,2) DEFAULT 0.25' },
        { table: 'bot_config', column: 'sg_tp_fixed_enabled', sql: 'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS sg_tp_fixed_enabled BOOLEAN DEFAULT false' },
        { table: 'bot_config', column: 'sg_tp_fixed_pct', sql: 'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS sg_tp_fixed_pct DECIMAL(5,2) DEFAULT 10.00' },
        { table: 'bot_config', column: 'sg_scale_out_enabled', sql: 'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS sg_scale_out_enabled BOOLEAN DEFAULT false' },
        { table: 'bot_config', column: 'sg_scale_out_pct', sql: 'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS sg_scale_out_pct DECIMAL(5,2) DEFAULT 35.00' },
        { table: 'bot_config', column: 'sg_min_part_usd', sql: 'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS sg_min_part_usd DECIMAL(10,2) DEFAULT 50.00' },
        { table: 'bot_config', column: 'sg_scale_out_threshold', sql: 'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS sg_scale_out_threshold DECIMAL(5,2) DEFAULT 80.00' },
        { table: 'bot_config', column: 'sg_fee_cushion_pct', sql: 'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS sg_fee_cushion_pct DECIMAL(5,2) DEFAULT 0.45' },
        { table: 'bot_config', column: 'sg_fee_cushion_auto', sql: 'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS sg_fee_cushion_auto BOOLEAN DEFAULT true' },
        { table: 'bot_config', column: 'regime_detection_enabled', sql: 'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS regime_detection_enabled BOOLEAN DEFAULT false' },
        { table: 'bot_config', column: 'error_alert_chat_id', sql: 'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS error_alert_chat_id TEXT' },
        { table: 'bot_config', column: 'signal_rejection_alerts_enabled', sql: 'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS signal_rejection_alerts_enabled BOOLEAN DEFAULT true' },
        { table: 'bot_config', column: 'signal_rejection_alert_chat_id', sql: 'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS signal_rejection_alert_chat_id TEXT' },
        { table: 'bot_config', column: 'log_retention_enabled', sql: 'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS log_retention_enabled BOOLEAN NOT NULL DEFAULT true' },
        { table: 'bot_config', column: 'log_retention_days', sql: 'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS log_retention_days INTEGER NOT NULL DEFAULT 7' },
        { table: 'bot_config', column: 'events_retention_enabled', sql: 'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS events_retention_enabled BOOLEAN NOT NULL DEFAULT true' },
        { table: 'bot_config', column: 'events_retention_days', sql: 'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS events_retention_days INTEGER NOT NULL DEFAULT 14' },
        { table: 'bot_config', column: 'last_log_purge_at', sql: 'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS last_log_purge_at TIMESTAMP' },
        { table: 'bot_config', column: 'last_log_purge_count', sql: 'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS last_log_purge_count INTEGER DEFAULT 0' },
        { table: 'bot_config', column: 'last_events_purge_at', sql: 'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS last_events_purge_at TIMESTAMP' },
        { table: 'bot_config', column: 'last_events_purge_count', sql: 'ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS last_events_purge_count INTEGER DEFAULT 0' },
        { table: 'bot_config', column: 'smart_exit_config', sql: "ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS smart_exit_config jsonb NOT NULL DEFAULT '{}'::jsonb" },
        
        // institutional_dca_cycles — all import + manual cycle + exchange + fees columns
        { table: 'institutional_dca_cycles', column: 'cycle_type', sql: "ALTER TABLE institutional_dca_cycles ADD COLUMN IF NOT EXISTS cycle_type TEXT NOT NULL DEFAULT 'main'" },
        { table: 'institutional_dca_cycles', column: 'parent_cycle_id', sql: 'ALTER TABLE institutional_dca_cycles ADD COLUMN IF NOT EXISTS parent_cycle_id INTEGER' },
        { table: 'institutional_dca_cycles', column: 'plus_cycles_completed', sql: 'ALTER TABLE institutional_dca_cycles ADD COLUMN IF NOT EXISTS plus_cycles_completed INTEGER NOT NULL DEFAULT 0' },
        { table: 'institutional_dca_cycles', column: 'is_imported', sql: 'ALTER TABLE institutional_dca_cycles ADD COLUMN IF NOT EXISTS is_imported BOOLEAN NOT NULL DEFAULT false' },
        { table: 'institutional_dca_cycles', column: 'imported_at', sql: 'ALTER TABLE institutional_dca_cycles ADD COLUMN IF NOT EXISTS imported_at TIMESTAMP' },
        { table: 'institutional_dca_cycles', column: 'source_type', sql: 'ALTER TABLE institutional_dca_cycles ADD COLUMN IF NOT EXISTS source_type TEXT' },
        { table: 'institutional_dca_cycles', column: 'managed_by', sql: 'ALTER TABLE institutional_dca_cycles ADD COLUMN IF NOT EXISTS managed_by TEXT' },
        { table: 'institutional_dca_cycles', column: 'solo_salida', sql: 'ALTER TABLE institutional_dca_cycles ADD COLUMN IF NOT EXISTS solo_salida BOOLEAN NOT NULL DEFAULT false' },
        { table: 'institutional_dca_cycles', column: 'import_notes', sql: 'ALTER TABLE institutional_dca_cycles ADD COLUMN IF NOT EXISTS import_notes TEXT' },
        { table: 'institutional_dca_cycles', column: 'import_snapshot_json', sql: 'ALTER TABLE institutional_dca_cycles ADD COLUMN IF NOT EXISTS import_snapshot_json JSONB' },
        { table: 'institutional_dca_cycles', column: 'is_manual_cycle', sql: 'ALTER TABLE institutional_dca_cycles ADD COLUMN IF NOT EXISTS is_manual_cycle BOOLEAN NOT NULL DEFAULT false' },
        { table: 'institutional_dca_cycles', column: 'exchange_source', sql: 'ALTER TABLE institutional_dca_cycles ADD COLUMN IF NOT EXISTS exchange_source TEXT' },
        { table: 'institutional_dca_cycles', column: 'estimated_fee_pct', sql: 'ALTER TABLE institutional_dca_cycles ADD COLUMN IF NOT EXISTS estimated_fee_pct NUMERIC(8,4)' },
        { table: 'institutional_dca_cycles', column: 'estimated_fee_usd', sql: 'ALTER TABLE institutional_dca_cycles ADD COLUMN IF NOT EXISTS estimated_fee_usd NUMERIC(18,2)' },
        { table: 'institutional_dca_cycles', column: 'fees_override_manual', sql: 'ALTER TABLE institutional_dca_cycles ADD COLUMN IF NOT EXISTS fees_override_manual BOOLEAN NOT NULL DEFAULT false' },
        { table: 'institutional_dca_cycles', column: 'import_warning_acknowledged', sql: 'ALTER TABLE institutional_dca_cycles ADD COLUMN IF NOT EXISTS import_warning_acknowledged BOOLEAN NOT NULL DEFAULT false' },

        // institutional_dca_cycles — IDCA exit slider state
        { table: 'institutional_dca_cycles', column: 'protection_armed_at', sql: 'ALTER TABLE institutional_dca_cycles ADD COLUMN IF NOT EXISTS protection_armed_at TIMESTAMP' },
        { table: 'institutional_dca_cycles', column: 'protection_stop_price', sql: 'ALTER TABLE institutional_dca_cycles ADD COLUMN IF NOT EXISTS protection_stop_price DECIMAL(18,8)' },

        // institutional_dca_cycles — entry base price (deterministic, auditable)
        { table: 'institutional_dca_cycles', column: 'base_price', sql: 'ALTER TABLE institutional_dca_cycles ADD COLUMN IF NOT EXISTS base_price DECIMAL(18,8)' },
        { table: 'institutional_dca_cycles', column: 'base_price_type', sql: 'ALTER TABLE institutional_dca_cycles ADD COLUMN IF NOT EXISTS base_price_type TEXT' },
        { table: 'institutional_dca_cycles', column: 'base_price_window_minutes', sql: 'ALTER TABLE institutional_dca_cycles ADD COLUMN IF NOT EXISTS base_price_window_minutes INTEGER' },
        { table: 'institutional_dca_cycles', column: 'base_price_timestamp', sql: 'ALTER TABLE institutional_dca_cycles ADD COLUMN IF NOT EXISTS base_price_timestamp TIMESTAMP' },
        { table: 'institutional_dca_cycles', column: 'base_price_meta_json', sql: 'ALTER TABLE institutional_dca_cycles ADD COLUMN IF NOT EXISTS base_price_meta_json JSONB' },
        { table: 'institutional_dca_cycles', column: 'entry_dip_pct', sql: 'ALTER TABLE institutional_dca_cycles ADD COLUMN IF NOT EXISTS entry_dip_pct DECIMAL(10,4)' },

        // institutional_dca_cycles — manual edit audit trail
        { table: 'institutional_dca_cycles', column: 'last_manual_edit_at', sql: 'ALTER TABLE institutional_dca_cycles ADD COLUMN IF NOT EXISTS last_manual_edit_at TIMESTAMP' },
        { table: 'institutional_dca_cycles', column: 'last_manual_edit_reason', sql: 'ALTER TABLE institutional_dca_cycles ADD COLUMN IF NOT EXISTS last_manual_edit_reason TEXT' },
        { table: 'institutional_dca_cycles', column: 'edit_history_json', sql: "ALTER TABLE institutional_dca_cycles ADD COLUMN IF NOT EXISTS edit_history_json JSONB DEFAULT '[]'::jsonb" },

        // institutional_dca_cycles — skipped safety levels (imported cycles)
        { table: 'institutional_dca_cycles', column: 'skipped_safety_levels', sql: 'ALTER TABLE institutional_dca_cycles ADD COLUMN IF NOT EXISTS skipped_safety_levels INTEGER DEFAULT 0' },
        { table: 'institutional_dca_cycles', column: 'skipped_levels_detail', sql: 'ALTER TABLE institutional_dca_cycles ADD COLUMN IF NOT EXISTS skipped_levels_detail JSONB' },

        // institutional_dca_cycles — tp breakdown
        { table: 'institutional_dca_cycles', column: 'tp_breakdown_json', sql: 'ALTER TABLE institutional_dca_cycles ADD COLUMN IF NOT EXISTS tp_breakdown_json JSONB' },

        // institutional_dca_config — recovery cycle config
        { table: 'institutional_dca_config', column: 'recovery_config_json', sql: `ALTER TABLE institutional_dca_config ADD COLUMN IF NOT EXISTS recovery_config_json JSONB NOT NULL DEFAULT '{"enabled":false,"activationDrawdownPct":25,"maxRecoveryCyclesPerMain":1,"maxTotalCyclesPerPair":3,"maxPairExposurePct":40,"capitalAllocationPct":10,"maxRecoveryCapitalUsd":500,"cooldownMinutesAfterMainBuy":120,"cooldownMinutesBetweenRecovery":360,"minMarketScoreForRecovery":40,"requireReboundConfirmation":true,"recoveryTpPctBtc":2.5,"recoveryTpPctEth":3.0,"maxRecoveryEntries":2,"recoveryEntryDipSteps":[2.0,4.0],"recoveryTrailingPctBtc":0.8,"recoveryTrailingPctEth":1.0,"autoCloseIfMainClosed":true,"autoCloseIfMainRecovers":false,"maxRecoveryDurationHours":168}'::jsonb` },

        // institutional_dca_asset_configs — IDCA exit slider config
        { table: 'institutional_dca_asset_configs', column: 'protection_activation_pct', sql: 'ALTER TABLE institutional_dca_asset_configs ADD COLUMN IF NOT EXISTS protection_activation_pct DECIMAL(5,2) NOT NULL DEFAULT 1.00' },
        { table: 'institutional_dca_asset_configs', column: 'trailing_activation_pct', sql: 'ALTER TABLE institutional_dca_asset_configs ADD COLUMN IF NOT EXISTS trailing_activation_pct DECIMAL(5,2) NOT NULL DEFAULT 3.50' },
        { table: 'institutional_dca_asset_configs', column: 'trailing_margin_pct', sql: 'ALTER TABLE institutional_dca_asset_configs ADD COLUMN IF NOT EXISTS trailing_margin_pct DECIMAL(5,2) NOT NULL DEFAULT 1.50' },

        // institutional_dca_asset_configs — VWAP + rebound config (028)
        { table: 'institutional_dca_asset_configs', column: 'rebound_min_pct', sql: 'ALTER TABLE institutional_dca_asset_configs ADD COLUMN IF NOT EXISTS rebound_min_pct DECIMAL(5,2) NOT NULL DEFAULT 0.30' },
        { table: 'institutional_dca_asset_configs', column: 'vwap_enabled', sql: 'ALTER TABLE institutional_dca_asset_configs ADD COLUMN IF NOT EXISTS vwap_enabled BOOLEAN NOT NULL DEFAULT FALSE' },
        { table: 'institutional_dca_asset_configs', column: 'vwap_dynamic_safety_enabled', sql: 'ALTER TABLE institutional_dca_asset_configs ADD COLUMN IF NOT EXISTS vwap_dynamic_safety_enabled BOOLEAN NOT NULL DEFAULT FALSE' },

        // institutional_dca_asset_configs — Ladder ATRP + Trailing Buy Level 1 config (029)
        { table: 'institutional_dca_asset_configs', column: 'ladder_atrp_config_json', sql: 'ALTER TABLE institutional_dca_asset_configs ADD COLUMN IF NOT EXISTS ladder_atrp_config_json JSONB' },
        { table: 'institutional_dca_asset_configs', column: 'ladder_atrp_enabled', sql: 'ALTER TABLE institutional_dca_asset_configs ADD COLUMN IF NOT EXISTS ladder_atrp_enabled BOOLEAN NOT NULL DEFAULT FALSE' },
        { table: 'institutional_dca_asset_configs', column: 'trailing_buy_level_1_config_json', sql: 'ALTER TABLE institutional_dca_asset_configs ADD COLUMN IF NOT EXISTS trailing_buy_level_1_config_json JSONB' },

        // institutional_dca_config — slider config (031)
        { table: 'institutional_dca_config', column: 'entry_ui_json', sql: 'ALTER TABLE institutional_dca_config ADD COLUMN IF NOT EXISTS entry_ui_json JSONB' },
        { table: 'institutional_dca_config', column: 'telegram_ui_json', sql: 'ALTER TABLE institutional_dca_config ADD COLUMN IF NOT EXISTS telegram_ui_json JSONB' },
        // institutional_dca_config — execution fees Revolut X (032)
        { table: 'institutional_dca_config', column: 'execution_fees_json', sql: 'ALTER TABLE institutional_dca_config ADD COLUMN IF NOT EXISTS execution_fees_json JSONB' },

        // open_positions columns
        { table: 'open_positions', column: 'lot_id', sql: 'ALTER TABLE open_positions ADD COLUMN IF NOT EXISTS lot_id TEXT' },
        { table: 'open_positions', column: 'sg_break_even_activated', sql: 'ALTER TABLE open_positions ADD COLUMN IF NOT EXISTS sg_break_even_activated BOOLEAN DEFAULT false' },
        { table: 'open_positions', column: 'sg_trailing_activated', sql: 'ALTER TABLE open_positions ADD COLUMN IF NOT EXISTS sg_trailing_activated BOOLEAN DEFAULT false' },
        { table: 'open_positions', column: 'sg_current_stop_price', sql: 'ALTER TABLE open_positions ADD COLUMN IF NOT EXISTS sg_current_stop_price DECIMAL(18,8)' },
        { table: 'open_positions', column: 'sg_scale_out_done', sql: 'ALTER TABLE open_positions ADD COLUMN IF NOT EXISTS sg_scale_out_done BOOLEAN DEFAULT false' },
        { table: 'open_positions', column: 'config_snapshot_json', sql: 'ALTER TABLE open_positions ADD COLUMN IF NOT EXISTS config_snapshot_json JSONB' },
        // grid_isolated_configs — allocation mode fields
        { table: 'grid_isolated_configs', column: 'grid_allocation_mode', sql: "ALTER TABLE grid_isolated_configs ADD COLUMN IF NOT EXISTS grid_allocation_mode TEXT NOT NULL DEFAULT 'uniform'" },
        { table: 'grid_isolated_configs', column: 'grid_capital_deployment_mode', sql: "ALTER TABLE grid_isolated_configs ADD COLUMN IF NOT EXISTS grid_capital_deployment_mode TEXT NOT NULL DEFAULT 'capped'" },
        { table: 'grid_isolated_configs', column: 'grid_progressive_intensity', sql: 'ALTER TABLE grid_isolated_configs ADD COLUMN IF NOT EXISTS grid_progressive_intensity DECIMAL(5,2) NOT NULL DEFAULT 0.30' },
        { table: 'grid_isolated_configs', column: 'grid_max_level_pct', sql: 'ALTER TABLE grid_isolated_configs ADD COLUMN IF NOT EXISTS grid_max_level_pct DECIMAL(5,2) NOT NULL DEFAULT 40.00' },
        { table: 'grid_isolated_configs', column: 'grid_min_level_usd', sql: 'ALTER TABLE grid_isolated_configs ADD COLUMN IF NOT EXISTS grid_min_level_usd DECIMAL(10,2) NOT NULL DEFAULT 30.00' },
      ];
      
      for (const migration of migrations) {
        try {
          await db.execute(sql.raw(migration.sql));
          columnsAdded.push(`${migration.table}.${migration.column}`);
        } catch (e) {
          // Column may already exist, continue
        }
      }
      
      // Create alert_throttle table if not exists
      try {
        await db.execute(sql`
          CREATE TABLE IF NOT EXISTS alert_throttle (
            id SERIAL PRIMARY KEY,
            key TEXT NOT NULL UNIQUE,
            last_alert_at TIMESTAMP NOT NULL,
            created_at TIMESTAMP NOT NULL DEFAULT NOW()
          )
        `);
        columnsAdded.push('alert_throttle (table)');
      } catch (e) {
        // Table may already exist
      }

      // === 018: Market Metrics tables + bot_config column ===
      try {
        await db.execute(sql`
          CREATE TABLE IF NOT EXISTS market_metrics_snapshots (
            id            BIGSERIAL PRIMARY KEY,
            source        TEXT NOT NULL,
            metric        TEXT NOT NULL,
            asset         TEXT,
            pair          TEXT,
            value         NUMERIC NOT NULL,
            ts_provider   TIMESTAMPTZ,
            ts_ingested   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            meta          JSONB NOT NULL DEFAULT '{}'
          )
        `);
        await db.execute(sql`
          CREATE INDEX IF NOT EXISTS idx_mms_metric_asset_ts
            ON market_metrics_snapshots (metric, asset, ts_ingested DESC)
        `);
        await db.execute(sql`
          CREATE INDEX IF NOT EXISTS idx_mms_source_ts
            ON market_metrics_snapshots (source, ts_ingested DESC)
        `);
        columnsAdded.push('market_metrics_snapshots (table)');
      } catch (e) { /* already exists */ }

      try {
        await db.execute(sql`
          CREATE TABLE IF NOT EXISTS market_metrics_evaluations (
            id            BIGSERIAL PRIMARY KEY,
            pair          TEXT NOT NULL,
            side          TEXT NOT NULL DEFAULT 'buy',
            ts            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            enabled       BOOLEAN NOT NULL DEFAULT false,
            score         INTEGER NOT NULL DEFAULT 0,
            risk_level    TEXT NOT NULL DEFAULT 'DESCONOCIDO',
            bias          TEXT NOT NULL DEFAULT 'DESCONOCIDO',
            action        TEXT NOT NULL DEFAULT 'PERMITIR',
            mode          TEXT NOT NULL DEFAULT 'observacion',
            reasons       TEXT[] NOT NULL DEFAULT '{}',
            snapshot      JSONB NOT NULL DEFAULT '{}'
          )
        `);
        await db.execute(sql`
          CREATE INDEX IF NOT EXISTS idx_mme_pair_ts
            ON market_metrics_evaluations (pair, ts DESC)
        `);
        await db.execute(sql`
          CREATE INDEX IF NOT EXISTS idx_mme_ts
            ON market_metrics_evaluations (ts DESC)
        `);
        columnsAdded.push('market_metrics_evaluations (table)');
      } catch (e) { /* already exists */ }

      try {
        await db.execute(sql`
          ALTER TABLE bot_config ADD COLUMN IF NOT EXISTS market_metrics_config JSONB
        `);
        columnsAdded.push('bot_config.market_metrics_config');
      } catch (e) { /* already exists */ }

      // Backfill lot_id for existing positions without it
      try {
        await db.execute(sql`
          UPDATE open_positions 
          SET lot_id = 'LEGACY-' || id::text || '-' || SUBSTRING(MD5(pair || opened_at::text) FROM 1 FOR 6)
          WHERE lot_id IS NULL
        `);
        
        // Add unique constraint if not exists (safe: only if all lot_ids are unique)
        const duplicates = await db.execute(sql`
          SELECT lot_id, COUNT(*) FROM open_positions WHERE lot_id IS NOT NULL GROUP BY lot_id HAVING COUNT(*) > 1
        `);
        if (duplicates.rows.length === 0) {
          // Use DO $$ block for idempotency (PostgreSQL does not support ADD CONSTRAINT IF NOT EXISTS)
          try {
            await db.execute(sql.raw(`
              DO $$
              BEGIN
                IF NOT EXISTS (
                  SELECT 1 FROM pg_constraint WHERE conname = 'open_positions_lot_id_unique'
                ) THEN
                  ALTER TABLE open_positions ADD CONSTRAINT open_positions_lot_id_unique UNIQUE (lot_id);
                END IF;
              END $$;
            `));
          } catch (e) {
            // Constraint may already exist or other error — log but don't fail
            console.log('[schema] lot_id unique constraint note:', e);
          }
        }
      } catch (e) {
        console.log('[schema] lot_id backfill note:', e);
      }
      
      // === 029: IDCA VWAP Anchor persistent memory ===
      try {
        await db.execute(sql`
          CREATE TABLE IF NOT EXISTS idca_vwap_anchors (
            pair              VARCHAR(20) PRIMARY KEY,
            anchor_price      DECIMAL(20, 8) NOT NULL,
            anchor_ts         BIGINT NOT NULL,
            set_at            BIGINT NOT NULL,
            drawdown_pct      DECIMAL(10, 4) NOT NULL DEFAULT 0,
            prev_price        DECIMAL(20, 8),
            prev_ts           BIGINT,
            prev_set_at       BIGINT,
            prev_replaced_at  BIGINT,
            updated_at        TIMESTAMP NOT NULL DEFAULT NOW()
          )
        `);
        columnsAdded.push('idca_vwap_anchors (table)');
      } catch (e) { /* already exists */ }

      // === 030: IDCA Trailing Buy Telegram State (anti-spam persistence + cooldown) ===
      try {
        await db.execute(sql`
          CREATE TABLE IF NOT EXISTS idca_trailing_buy_telegram_state (
            pair                     VARCHAR(20)   NOT NULL,
            mode                     VARCHAR(20)   NOT NULL,
            state                    VARCHAR(20)   NOT NULL DEFAULT 'idle',
            last_notified_at         BIGINT,
            last_notified_best_price DECIMAL(20,8),
            last_notified_state      VARCHAR(20),
            armed_at                 BIGINT,
            trigger_price            DECIMAL(20,8),
            local_low                DECIMAL(20,8),
            cancelled_at             BIGINT,
            rearm_allowed_after      BIGINT,
            updated_at               TIMESTAMP     NOT NULL DEFAULT NOW(),
            PRIMARY KEY (pair, mode)
          )
        `);
        columnsAdded.push('idca_trailing_buy_telegram_state (table)');
      } catch (e) { /* already exists — idempotent */ }

      console.log(`[schema] Migration completed. Columns added: ${columnsAdded.join(', ') || 'none (all exist)'}`);
      return { success: true, columnsAdded };
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      console.error('[schema] Migration failed:', errorMessage);
      return { success: false, columnsAdded, error: errorMessage };
    }
  }

  async getExchangeSyncState(exchange: string, scope: ExchangeSyncScope): Promise<ExchangeSyncStateRow | undefined> {
    const result = await db.execute(sql`
      SELECT exchange, scope, cursor_type, cursor_value, last_run_at, last_ok_at, last_error
      FROM exchange_sync_state
      WHERE exchange = ${exchange} AND scope = ${scope}
      LIMIT 1
    `);

    const row = (result.rows as any[])[0];
    if (!row) return undefined;

    return {
      exchange: row.exchange,
      scope: row.scope,
      cursorType: row.cursor_type,
      cursorValue: row.cursor_value ? new Date(row.cursor_value) : null,
      lastRunAt: row.last_run_at ? new Date(row.last_run_at) : null,
      lastOkAt: row.last_ok_at ? new Date(row.last_ok_at) : null,
      lastError: row.last_error ?? null,
    };
  }

  async upsertExchangeSyncState(state: {
    exchange: string;
    scope: ExchangeSyncScope;
    cursorType: string;
    cursorValue?: Date | null;
    lastRunAt?: Date | null;
    lastOkAt?: Date | null;
    lastError?: string | null;
  }): Promise<void> {
    const {
      exchange,
      scope,
      cursorType,
      cursorValue = null,
      lastRunAt = null,
      lastOkAt = null,
      lastError = null,
    } = state;

    await db.execute(sql`
      INSERT INTO exchange_sync_state (exchange, scope, cursor_type, cursor_value, last_run_at, last_ok_at, last_error)
      VALUES (${exchange}, ${scope}, ${cursorType}, ${cursorValue}, ${lastRunAt}, ${lastOkAt}, ${lastError})
      ON CONFLICT (exchange, scope)
      DO UPDATE SET
        cursor_type = EXCLUDED.cursor_type,
        cursor_value = COALESCE(EXCLUDED.cursor_value, exchange_sync_state.cursor_value),
        last_run_at = EXCLUDED.last_run_at,
        last_ok_at = EXCLUDED.last_ok_at,
        last_error = EXCLUDED.last_error
    `);
  }

  // Signal configuration methods
  async getSignalConfig(): Promise<any | undefined> {
    try {
      // For now, store signal config in a separate storage approach
      // We'll use a simple file-based approach for now
      const config = await this.getBotConfig();
      if (config && (config as any).signalConfig) {
        return JSON.parse((config as any).signalConfig as string);
      }
      return undefined;
    } catch (error) {
      console.error('[storage] Error getting signal config:', error);
      return undefined;
    }
  }

  async setSignalConfig(config: any): Promise<void> {
    try {
      // Use type assertion to bypass TypeScript checking for now
      await this.updateBotConfig({
        ...(config as any),
        updatedAt: new Date()
      });
    } catch (error) {
      console.error('[storage] Error setting signal config:', error);
      throw error;
    }
  }

  async getRecentScans(limit: number = 100): Promise<any[]> {
    try {
      // For now, return empty array - this would need to be implemented
      // based on actual scan data storage
      console.log(`[storage] Getting recent scans (limit: ${limit})`);
      return [];
    } catch (error) {
      console.error('[storage] Error getting recent scans:', error);
      return [];
    }
  }

  async getRecentScansByTimeframe(timeframe: string): Promise<any[]> {
    try {
      // For now, return empty array - this would need to be implemented
      // based on actual scan data storage
      console.log(`[storage] Getting scans by timeframe: ${timeframe}`);
      return [];
    } catch (error) {
      console.error('[storage] Error getting scans by timeframe:', error);
      return [];
    }
  }

  async getTradesByTimeframe(timeframe: string): Promise<any[]> {
    try {
      // Simple implementation based on existing getTrades method
      const hours = timeframe === '24h' ? 24 : timeframe === '7d' ? 168 : 24;
      const cutoffTime = new Date(Date.now() - hours * 60 * 60 * 1000);
      
      const trades = await this.getTrades(1000); // Get more trades to filter
      return trades.filter(trade => new Date(trade.createdAt) > cutoffTime);
    } catch (error) {
      console.error('[storage] Error getting trades by timeframe:', error);
      return [];
    }
  }

  // === ORDER INTENTS (bot order attribution) ===
  
  async createOrderIntent(intent: InsertOrderIntent): Promise<OrderIntent> {
    const [newIntent] = await db.insert(orderIntentsTable).values(intent).returning();
    return newIntent;
  }

  async createLegacySellOrderIntent(intent: InsertOrderIntent): Promise<OrderIntent> {
    if (intent.side!=='sell'||(intent.engineOwner!=null&&intent.engineOwner!=='LEGACY_NORMAL')||
        !['real','live'].includes((intent.executionMode??'').toLowerCase())||
        /^(IDCA|SPOT_CANONICAL|GRID)(?:_|:|$)/i.test(intent.policyVersion??'')||/^IDCA_META:/i.test(intent.reason??'')) throw new Error('LEGACY_SELL_SUBMISSION_SCOPE');
    return db.transaction(async tx=>{
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`legacy-fifo:${intent.exchange}:${intent.pair.toUpperCase().replace(/[^A-Z0-9]/g,'')}`},0))`);
      const pending=await tx.select().from(orderIntentsTable).where(and(
        eq(orderIntentsTable.exchange,intent.exchange),eq(orderIntentsTable.side,'sell'),
        sql`regexp_replace(upper(${orderIntentsTable.pair}),'[^A-Z0-9]','','g')=${intent.pair.toUpperCase().replace(/[^A-Z0-9]/g,'')}`,
        sql`(${orderIntentsTable.engineOwner} IS NULL OR ${orderIntentsTable.engineOwner}='LEGACY_NORMAL')`,
        sql`COALESCE(${orderIntentsTable.policyVersion},'') !~* '^(IDCA|SPOT_CANONICAL|GRID)(_|:|$)' AND COALESCE(${orderIntentsTable.reason},'') !~* '^IDCA_META:'`,
        sql`(${orderIntentsTable.executionMode} IS NULL OR upper(${orderIntentsTable.executionMode}) NOT IN ('DRY_RUN','PAPER','SIMULATION','SHADOW'))`,
        sql`(${orderIntentsTable.status} IN ('pending','accepted','partial','uncertain') OR EXISTS (
          SELECT 1 FROM legacy_fill_ledger l WHERE l.client_order_id=${orderIntentsTable.clientOrderId}
            AND (l.finalization_state<>'ready' OR l.callback_delivered_at IS NULL)))`,
      )).for('update');
      if (pending.length) throw new Error('LEGACY_SELL_ALREADY_PENDING');
      return (await tx.insert(orderIntentsTable).values({...intent,engineOwner:'LEGACY_NORMAL',executionMode:'REAL'}).returning())[0];
    });
  }

  async getOrderIntentByClientOrderId(clientOrderId: string): Promise<OrderIntent | undefined> {
    const results = await db.select().from(orderIntentsTable)
      .where(eq(orderIntentsTable.clientOrderId, clientOrderId))
      .limit(1);
    return results[0];
  }

  async countActiveHybridReentryWatchesForPair(params: { exchange: string; pair: string }): Promise<number> {
    const now = new Date();
    const rows = await db
      .select({ count: sql<number>`count(*)` })
      .from(hybridReentryWatchesTable)
      .where(and(
        eq(hybridReentryWatchesTable.exchange, params.exchange),
        eq(hybridReentryWatchesTable.pair, params.pair),
        eq(hybridReentryWatchesTable.status, 'active'),
        gt(hybridReentryWatchesTable.expiresAt, now)
      ));
    return Number(rows?.[0]?.count ?? 0);
  }

  async updateOrderIntentStatus(clientOrderId: string, status: string, exchangeOrderId?: string): Promise<OwnerGuardResult> {
    const updates: any = { status, updatedAt: new Date() };
    if (exchangeOrderId) {
      updates.exchangeOrderId = exchangeOrderId;
    }
    // OWNER GUARD A: restricción en la operación SQL efectiva — solo propietario
    // legacy legítimo (NULL o 'LEGACY_NORMAL'). Propietarios ajenos (IDCA,
    // SPOT_CANONICAL, ...) o desconocidos no modifican ninguna fila.
    const rows = await db.update(orderIntentsTable)
      .set(updates)
      .where(and(
        eq(orderIntentsTable.clientOrderId, clientOrderId),
        sql`(${orderIntentsTable.engineOwner} IS NULL OR ${orderIntentsTable.engineOwner} = 'LEGACY_NORMAL')`,
        sql`COALESCE(${orderIntentsTable.policyVersion},'') !~* '^(IDCA|SPOT_CANONICAL|GRID)(_|:|$)' AND COALESCE(${orderIntentsTable.reason},'') !~* '^IDCA_META:'`,
        sql`(${exchangeOrderId == null} OR ${orderIntentsTable.exchangeOrderId} IS NULL OR ${orderIntentsTable.exchangeOrderId} = ${exchangeOrderId ?? null})`,
      ))
      .returning({ id: orderIntentsTable.id });
    if (rows.length === 0) {
      const existing = await db.select({ engineOwner: orderIntentsTable.engineOwner }).from(orderIntentsTable)
        .where(eq(orderIntentsTable.clientOrderId, clientOrderId)).limit(1);
      if (existing.length > 0) {
        return ownerGuardSkip('updateOrderIntentStatus', clientOrderId, existing[0].engineOwner ?? null);
      }
      // intent inexistente: mismo resultado no-op que antes del guard (legacy best-effort)
    }
    return { applied: rows.length > 0 };
  }

  async matchOrderIntentToTrade(clientOrderId: string, tradeId: number): Promise<OwnerGuardResult> {
    // OWNER GUARD A: la escritura de matched_trade_id/status solo aplica sobre
    // intents de propiedad legacy legítima — jamás sobre intents ajenos.
        // OWNER GUARD bilateral (R3): el trade debe EXISTIR y ser legacy/neutro
        // R3: coherencia bilateral — par y lado deben coincidir con el intent,
        // y el trade no puede estar vinculado a OTRO intent (ni siquiera legacy).
    return this.linkTradeToLegacyIntent(clientOrderId, tradeId);
  }

  async getPendingOrderIntents(exchange: string): Promise<OrderIntent[]> {
    // Return both 'pending' and 'accepted' intents (accepted = order sent but not yet filled)
    return await db.select().from(orderIntentsTable)
      .where(and(
        eq(orderIntentsTable.exchange, exchange),
        or(
          eq(orderIntentsTable.status, 'pending'),
          eq(orderIntentsTable.status, 'accepted')
        )
      ))
      .orderBy(desc(orderIntentsTable.createdAt));
  }

  async markTradeAsExecutedByBot(tradeId: number, orderIntentId: number): Promise<OwnerGuardResult> {
    // OWNER GUARD A: este método modifica un TRADE y lo vincula a un intent.
    // Protección según el esquema real: la tabla trades tiene engine_owner
    // (backfill 086 'LEGACY_NORMAL'), y el intent vinculado debe ser también de
    // propiedad legacy — la restricción se aplica en la operación SQL efectiva
    // tanto sobre la propiedad del trade como sobre la del intent enlazado.
    const intent = await db.select().from(orderIntentsTable).where(eq(orderIntentsTable.id, orderIntentId)).limit(1);
    if (!intent[0]) return ownerGuardSkip('markTradeAsExecutedByBot', tradeId, null);
    return this.linkTradeToLegacyIntent(intent[0].clientOrderId, tradeId);
  }

  /**
   * R3 — vinculación bilateral ATÓMICA de trade e intent legacy.
   * Ambas escrituras en una transacción: si cualquiera no aplica (entidad
   * inexistente, ajena, o conflicto de vínculo previo), no queda estado parcial.
   * Validaciones en la operación SQL efectiva, no en memoria.
   */
  async linkTradeToLegacyIntent(clientOrderId: string, tradeId: number): Promise<OwnerGuardResult> {
    try {
      const hint=await this.getOrderIntentByClientOrderId(clientOrderId);
      if (!hint) return {applied:false};
      return await db.transaction(async (tx) => {
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`legacy-fifo:${hint.exchange}:${hint.pair.toUpperCase().replace(/[^A-Z0-9]/g,'')}`},0))`);
        const intents = await tx.select().from(orderIntentsTable).where(eq(orderIntentsTable.clientOrderId, clientOrderId)).for('update');
        const trades = await tx.select().from(tradesTable).where(eq(tradesTable.id, tradeId)).for('update');
        const i = intents[0];
        const t = trades[0];
        const normalize = (p: string) => p.replace(/[^a-z0-9]/gi, '').toUpperCase();
        const mode = (v: string | null) => ['live','real'].includes((v ?? '').toLowerCase()) ? 'REAL' : (v ?? '').toUpperCase();
        if (!i || !t || !i.exchangeOrderId || i.exchange!==hint.exchange || normalize(i.pair)!==normalize(hint.pair) ||
            /^(IDCA|SPOT_CANONICAL|GRID)(?:_|:|$)/i.test(t.policyVersion??'') || (i.engineOwner != null && i.engineOwner !== 'LEGACY_NORMAL') ||
            (t.engineOwner != null && t.engineOwner !== 'LEGACY_NORMAL') || i.exchange !== t.exchange ||
            normalize(i.pair) !== normalize(t.pair) || i.side.toLowerCase() !== t.type.toLowerCase() ||
            (t.orderIntentId != null && t.orderIntentId !== i.id) || !mode(i.executionMode) || mode(i.executionMode)!==mode(t.executionMode) ||
            /^(IDCA|SPOT_CANONICAL|GRID)(?:_|:|$)/i.test(i.policyVersion ?? '') || /^IDCA_META:/i.test(i.reason ?? '')) throw new Error('OWNER_GUARD_SKIP:identity');
        if (t.krakenOrderId !== i.exchangeOrderId) {
          const evidence = await tx.select().from(legacyFillLedgerTable).where(and(
            eq(legacyFillLedgerTable.clientOrderId, clientOrderId), eq(legacyFillLedgerTable.tradeId, tradeId),
            eq(legacyFillLedgerTable.venueOrderId, i.exchangeOrderId), eq(legacyFillLedgerTable.exchange, i.exchange),
            eq(legacyFillLedgerTable.side, i.side.toLowerCase()),
            eq(legacyFillLedgerTable.engineOwner,'LEGACY_NORMAL'),
            eq(legacyFillLedgerTable.executionMode,mode(i.executionMode)),
            sql`regexp_replace(upper(${legacyFillLedgerTable.pair}),'[^A-Z0-9]','','g')=${normalize(i.pair)}`,
            sql`(${legacyFillLedgerTable.intentId} IS NULL OR ${legacyFillLedgerTable.intentId}=${i.id})`,
          )).for('update');
          if (t.krakenOrderId || !evidence.length) throw new Error('OWNER_GUARD_SKIP:venue');
        }
        const legacyIntent = sql`(${orderIntentsTable.engineOwner} IS NULL OR ${orderIntentsTable.engineOwner} = 'LEGACY_NORMAL')`;
        // R3: coherencia bilateral completa validada en la operación SQL efectiva:
        // par normalizado y lado deben coincidir; el trade no puede estar
        // vinculado a OTRO intent (ni siquiera legacy). El multi-fill legítimo
        // se preserva: el intent sí puede apuntar secuencialmente a varios
        // trades propios distintos; lo prohibido es mover un trade entre intents.
        const intentRows = await tx.update(orderIntentsTable)
          .set({ matchedTradeId: tradeId, updatedAt: new Date() })
          .where(and(
            eq(orderIntentsTable.clientOrderId, clientOrderId),
            legacyIntent,
            sql`EXISTS (SELECT 1 FROM trades t WHERE t.id = ${tradeId} AND (t.engine_owner IS NULL OR t.engine_owner = 'LEGACY_NORMAL'))`,
            sql`EXISTS (SELECT 1 FROM trades t2 WHERE t2.id = ${tradeId}
                  AND regexp_replace(upper(t2.pair), '[^A-Z0-9]', '', 'g') = regexp_replace(upper(${orderIntentsTable.pair}), '[^A-Z0-9]', '', 'g')
                  AND lower(t2.type) = lower(${orderIntentsTable.side})
                  AND (t2.order_intent_id IS NULL OR t2.order_intent_id = ${orderIntentsTable.id})
                  AND (t2.kraken_order_id IS NULL OR ${orderIntentsTable.exchangeOrderId} IS NULL OR t2.kraken_order_id = ${orderIntentsTable.exchangeOrderId}))`,
          ))
          .returning({ id: orderIntentsTable.id });
        if (intentRows.length === 0) {
          throw new Error('OWNER_GUARD_SKIP:intent');
        }
        const intentId = intentRows[0].id;
        const tradeRows = await tx.update(tradesTable)
          .set({ executedByBot: true, orderIntentId: intentId })
          .where(and(
            eq(tradesTable.id, tradeId),
            sql`(${tradesTable.engineOwner} IS NULL OR ${tradesTable.engineOwner} = 'LEGACY_NORMAL')`,
            sql`EXISTS (SELECT 1 FROM order_intents oi WHERE oi.id = ${intentId} AND (oi.engine_owner IS NULL OR oi.engine_owner = 'LEGACY_NORMAL'))`,
            sql`(${tradesTable.orderIntentId} IS NULL OR ${tradesTable.orderIntentId} = ${intentId})`,
            sql`regexp_replace(upper(${tradesTable.pair}), '[^A-Z0-9]', '', 'g') = (SELECT regexp_replace(upper(oi2.pair), '[^A-Z0-9]', '', 'g') FROM order_intents oi2 WHERE oi2.id = ${intentId})`,
            sql`lower(${tradesTable.type}) = (SELECT lower(oi3.side) FROM order_intents oi3 WHERE oi3.id = ${intentId})`,
            sql`(${tradesTable.krakenOrderId} IS NULL OR (SELECT oi4.exchange_order_id FROM order_intents oi4 WHERE oi4.id = ${intentId}) IS NULL OR ${tradesTable.krakenOrderId} = (SELECT oi5.exchange_order_id FROM order_intents oi5 WHERE oi5.id = ${intentId}))`,
          ))
          .returning({ id: tradesTable.id });
        if (tradeRows.length === 0) {
          throw new Error('OWNER_GUARD_SKIP:trade');
        }
        return { applied: true };
      });
    } catch (e: any) {
      if (typeof e?.message === 'string' && e.message.startsWith('OWNER_GUARD_SKIP')) {
        return ownerGuardSkip('linkTradeToLegacyIntent', clientOrderId, null);
      }
      throw e;
    }
  }

  /**
   * B1-CIERRE — aplicación atómica exactamente-una-vez de un fill a una orden LEGACY.
   * Invariantes I2/I3/I4/I5/I7 en UNA transacción:
   *  - Idempotencia durable en DB (legacy_fill_ledger UNIQUE(client_order_id, fill_id)),
   *    jamás memoria de proceso: replay/reinicio/concurrencia no re-aplican.
   *  - Representaciones acumulativas: cursor persistido; el delta se calcula contra
   *    el high-water mark en DB, no contra acumuladores volátiles.
   *  - Posición agregada con UPDATE de expresión SQL (total + delta) — correcto
   *    incluso bajo concurrencia, sin read-modify-write. La posición permanece
   *    PENDING_FILL hasta completar: jamás OPEN prematuro.
   *  - Trade (dedup UNIQUE existente) + vínculo bilateral con igualdad de orden
   *    venue + acumulación fill_price/fill_volume/fee_usd del intent — mismo commit.
   *  - El intent jamás se marca 'filled' por un fill parcial.
   *  - Fees: se persiste la real o NULL con fee_quality — prohibido fabricar.
   * Los callbacks externos son responsabilidad del caller TRAS el commit
   * (entrega at-least-once sin efecto contable duplicado).
   */
  async applyFillToLegacyOrder(params: {
    clientOrderId: string;
    venueOrderId?: string;
    exchange: string;
    pair: string;
    side: 'buy' | 'sell';
    fillKind: 'atomic' | 'cumulative';
    fillId: string;
    reportedCost?: number;
    reportedAmount: number; // atomic: cantidad del fill; cumulative: TOTAL reportado
    price: number;
    fee: number | null;
    feeQuality: 'exact' | 'estimated' | 'unknown';
    executedAt: Date;
    expectedAmount: number; // completitud calculada contra el total canonico del ledger
    trade?: {
      tradeId: string;
      type: 'buy' | 'sell';
      price: string;
      amount: string;
      executedAt: Date;
      orderIntentId?: number;
      krakenOrderId?: string;
      entryPrice?: string;
      realizedPnlUsd?: string;
      realizedPnlPct?: string;
    } | null;
  }): Promise<{
    outcome: 'applied' | 'already_applied' | 'no_delta' | 'owner_rejected';
    deltaAmount: number;
    deltaCost: number;
    position?: any;
    tradeId?: number;
    ledgerCumulativeTotal?: number;
    canonicalTotal?: number;
    complete?: boolean;
  }> {
    const ledgerFillId = params.fillKind === 'cumulative' ? '__cumulative__' : params.fillId;
    return await db.transaction(async (tx) => {
      const reject = (reason: string): never => { throw Object.assign(new Error(`LEGACY_FILL_CONFLICT:${reason}`), { code: 'LEGACY_FILL_CONFLICT' }); };
      const key = (v: string) => v.replace(/[^a-z0-9]/gi, '').toUpperCase();
      const exact = (a: number, b: number) => Math.abs(a - b) < 0.000000005;
      if (!params.clientOrderId || !params.venueOrderId || !params.fillId || !['buy', 'sell'].includes(params.side) ||
          !Number.isFinite(params.reportedAmount) || params.reportedAmount <= 0 || !Number.isFinite(params.price) || params.price <= 0 ||
          !Number.isFinite(params.expectedAmount) || params.expectedAmount <= 0 || (params.fee != null && !Number.isFinite(params.fee))) reject('INVALID_EVIDENCE');
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`legacy-fifo:${params.exchange}:${key(params.pair)}`}, 0))`);
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`legacy-order:${params.clientOrderId}`}, 0))`);
      if (params.fillKind === 'atomic') await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`legacy-fill:${params.exchange}:${params.fillId}`}, 0))`);
      const lockedIntents = await tx.select().from(orderIntentsTable).where(eq(orderIntentsTable.clientOrderId, params.clientOrderId)).for('update');
      const lockedPositions = await tx.select().from(openPositionsTable).where(eq(openPositionsTable.clientOrderId, params.clientOrderId)).for('update');
      const lockedIntent = lockedIntents[0];
      const lockedPosition = lockedPositions[0];
      if (!lockedIntent && !lockedPosition) reject('NO_POSITIVE_EVIDENCE');
      if (/^(IDCA|SPOT_CANONICAL|GRID)(?:_|:|$)/i.test(lockedIntent?.policyVersion ?? '') || /^IDCA_META:/i.test(lockedIntent?.reason ?? '')) reject('FOREIGN_PROVENANCE');
      if ((lockedIntent && !exact(Number(lockedIntent.volume), params.expectedAmount)) ||
          (lockedPosition?.expectedAmount != null && !exact(Number(lockedPosition.expectedAmount), params.expectedAmount))) reject('EXPECTED_AMOUNT_CONFLICT');
      const normalizeMode = (value: string | null | undefined) => ['live','real'].includes((value ?? '').toLowerCase()) ? 'REAL' : (value ?? '').toUpperCase();
      const executionMode = normalizeMode(lockedIntent?.executionMode ?? lockedPosition?.executionMode);
      if (lockedIntent?.executionMode && lockedPosition?.executionMode && normalizeMode(lockedIntent.executionMode) !== normalizeMode(lockedPosition.executionMode)) reject('EXECUTION_MODE_CONFLICT');
      for (const r of [lockedIntent, lockedPosition].filter(Boolean) as any[]) {
        if (r.engineOwner != null && r.engineOwner !== 'LEGACY_NORMAL') throw Object.assign(new Error('OWNER_GUARD_SKIP'), { code: 'OWNER_GUARD_SKIP', owner: r.engineOwner });
        if (r.exchange !== params.exchange || key(r.pair ?? '') !== key(params.pair)) reject('EXCHANGE_PAIR');
        const venue = r === lockedIntent ? r.exchangeOrderId : r.venueOrderId;
        if (venue && venue !== params.venueOrderId) reject('VENUE_ORDER');
        if (r === lockedIntent && r.side?.toLowerCase() !== params.side) reject('SIDE');
      }
      if (!(lockedIntent?.exchangeOrderId === params.venueOrderId || lockedPosition?.venueOrderId === params.venueOrderId)) reject('VENUE_PROVENANCE_REQUIRED');
      let rows = await tx.select().from(legacyFillLedgerTable).where(eq(legacyFillLedgerTable.clientOrderId, params.clientOrderId)).for('update');
      if (!rows.length) {
        const historical = await tx.select().from(tradesTable).where(and(eq(tradesTable.orderIntentId, lockedIntent?.id ?? -1), eq(tradesTable.exchange, params.exchange))).for('update');
        if (Number(lockedPosition?.totalAmountBase ?? lockedPosition?.amount ?? 0) > 0 || Number(lockedIntent?.fillVolume ?? 0) > 0 || historical.length) {
          if (!lockedIntent || !executionMode) reject('PRE_LEDGER_RECONCILIATION_REQUIRED');
          const evidence = await tx.execute(sql`SELECT f.*, t.id AS trade_pk, CASE WHEN t.fee_quality='exact' THEN f.fee END AS verified_fee FROM trade_fills f JOIN trades t
            ON t.trade_id=f.txid AND t.exchange=f.exchange AND t.pair=f.pair AND lower(t.type)=lower(f.type)
            AND t.amount=f.amount AND t.price*f.amount=f.cost
            WHERE t.order_intent_id=${lockedIntent.id} AND t.executed_by_bot=true AND t.origin='engine'
              AND (t.engine_owner IS NULL OR t.engine_owner='LEGACY_NORMAL')
              AND COALESCE(t.policy_version,'') !~* '^(IDCA|SPOT_CANONICAL|GRID)(_|:|$)'
              AND (t.kraken_order_id IS NULL OR t.kraken_order_id=${params.venueOrderId})
              AND CASE WHEN lower(t.execution_mode) IN ('live','real') THEN 'REAL' ELSE upper(t.execution_mode) END=${executionMode}
              AND f.order_id=${params.venueOrderId} AND f.exchange=${params.exchange} AND f.pair=${params.pair}
              AND lower(f.type)=${params.side} AND f.txid<>f.order_id
            ORDER BY f.txid FOR UPDATE OF f,t`);
          const proof = (evidence as any).rows as any[];
          const qty = proof.reduce((a,r) => a+Number(r.amount),0);
          const cost = proof.reduce((a,r) => a+Number(r.cost),0);
          const fee = proof.every(r=>r.verified_fee!=null) ? proof.reduce((a,r) => a+Number(r.verified_fee),0) : null;
          if (!proof.length || proof.length !== historical.length || new Set(proof.map(r=>r.txid)).size !== proof.length ||
              proof.some(r=>r.fee!=null && !Number.isFinite(Number(r.fee)) || Number(r.amount)<=0 || Number(r.cost)<=0) ||
              (lockedPosition && (!exact(Number(lockedPosition.totalAmountBase ?? lockedPosition.amount),qty) || !exact(Number(lockedPosition.totalCostQuote),cost))) ||
              (lockedIntent.fillVolume != null && !exact(Number(lockedIntent.fillVolume),qty)) ||
              (lockedIntent.fillPrice != null && !exact(Number(lockedIntent.fillPrice)*qty,cost))) reject('PRE_LEDGER_RECONCILIATION_REQUIRED');
          const adopted = params.fillKind === 'atomic' ? proof : [{ txid:'__cumulative__', amount:qty, cost, verified_fee:fee, trade_pk:proof[0].trade_pk }];
          for (const f of adopted) {
            await tx.insert(legacyFillLedgerTable).values({ engineOwner:'LEGACY_NORMAL', clientOrderId:params.clientOrderId,
              venueOrderId:params.venueOrderId, exchange:params.exchange, pair:params.pair, side:params.side, fillKind:params.fillKind,
              fillId:f.txid, amountBase:Number(f.amount).toFixed(8), costQuote:Number(f.cost).toFixed(8), feeQuote:f.verified_fee==null?null:Number(f.verified_fee).toFixed(8),
              feeQuality:f.verified_fee==null?'unknown':'exact', executionMode, cumulativeTotal:params.fillKind==='cumulative'?qty.toFixed(8):null,
              intentId:lockedIntent.id, positionId:lockedPosition?.id, tradeId:f.trade_pk });
          }
          await tx.update(orderIntentsTable).set({ fillVolume:qty.toFixed(8), fillPrice:(cost/qty).toFixed(8), feeUsd:fee==null?null:fee.toFixed(8) }).where(eq(orderIntentsTable.id,lockedIntent.id));
          if (lockedPosition) await tx.update(openPositionsTable).set({ entryFee:fee==null?null:fee.toFixed(8) }).where(eq(openPositionsTable.id,lockedPosition.id));
          rows = await tx.select().from(legacyFillLedgerTable).where(eq(legacyFillLedgerTable.clientOrderId,params.clientOrderId)).for('update');
        }
      }
      for (const r of rows) {
        if (r.venueOrderId !== params.venueOrderId || r.exchange !== params.exchange || key(r.pair) !== key(params.pair) || r.side !== params.side) reject('PERSISTED_IDENTITY');
        if (r.fillKind !== params.fillKind) reject('REPRESENTATION_RECONCILIATION_REQUIRED');
        if (r.executionMode && r.executionMode !== executionMode) reject('PERSISTED_EXECUTION_MODE');
      }
      const previous = rows.find(r => r.fillId === ledgerFillId);
      const reportedCost = params.reportedCost ?? Number((params.reportedAmount * params.price).toFixed(8));
      if (!Number.isFinite(reportedCost) || reportedCost <= 0) reject('INVALID_COST');
      const priorAmount = Number(previous?.amountBase ?? 0);
      const priorCost = Number(previous?.costQuote ?? 0);
      const priorFee = previous?.feeQuote == null ? null : Number(previous.feeQuote);
      if (params.fillKind === 'atomic') {
        const claimed = await tx.select().from(legacyFillLedgerTable).where(and(eq(legacyFillLedgerTable.exchange, params.exchange), eq(legacyFillLedgerTable.fillId, params.fillId), eq(legacyFillLedgerTable.fillKind, 'atomic')));
        if (claimed.some(r => r.clientOrderId !== params.clientOrderId)) reject('VENUE_FILL_ALREADY_CLAIMED');
        if (previous && (!exact(priorAmount, params.reportedAmount) || !exact(priorCost, reportedCost))) reject('FILL_PAYLOAD_CHANGED');
      } else if (previous && params.reportedAmount < priorAmount - 0.000000005) {
        reject('STALE_CUMULATIVE_OBSERVATION');
      }
      // Paso 1: idempotencia/cursor en ledger (punto de serialización en DB)
      let delta = 0;
      let cumulativeTotal: number | undefined;
      if (params.fillKind === 'cumulative') {
        const existing = await tx.select().from(legacyFillLedgerTable)
          .where(and(
            eq(legacyFillLedgerTable.clientOrderId, params.clientOrderId),
            eq(legacyFillLedgerTable.fillId, '__cumulative__'),
          ))
          .for('update');
        if (existing.length > 0) {
          const prev = parseFloat(String(existing[0].cumulativeTotal ?? '0'));
          delta = params.reportedAmount - prev;
          cumulativeTotal = params.reportedAmount;
        } else {
          delta = params.reportedAmount;
          cumulativeTotal = params.reportedAmount;
        }
      } else {
        delta = previous ? 0 : params.reportedAmount;
      }

      const deltaCost = Number((reportedCost - priorCost).toFixed(8));
      if (delta < -0.000000005 || deltaCost < -0.000000005 || (delta <= 0.000000005 && !exact(deltaCost, 0))) reject('CUMULATIVE_MONEY_CONFLICT');
      const feeDelta = params.fee != null ? Number((params.fee - (priorFee ?? 0)).toFixed(8)) : null;
      if (previous && delta <= 0.000000005 && (params.fee == null || (priorFee != null && exact(feeDelta ?? 0, 0) && previous.feeQuality === params.feeQuality))) {
        const total = rows.reduce((a, r) => a + Number(r.amountBase), 0);
        return { outcome: params.fillKind === 'atomic' ? 'already_applied' as const : 'no_delta' as const, deltaAmount: 0, deltaCost: 0, canonicalTotal: total, complete: total >= params.expectedAmount, position: lockedPosition };
      }
      const feeSql = feeDelta != null ? feeDelta.toFixed(8) : null;
      const deltaSql = delta.toFixed(8);
      const costSql = deltaCost.toFixed(8);
      const cumSql = (cumulativeTotal ?? params.reportedAmount).toFixed(8);

      // Upsert del ledger — la unicidad física es la frontera exactly-once.
      let cumulativeSeq: number | undefined;
      if (params.fillKind === 'cumulative') {
        const cumulativeUpsert = await tx.execute(sql`
          INSERT INTO legacy_fill_ledger
            (engine_owner, client_order_id, venue_order_id, exchange, pair, side, fill_kind, fill_id,
             amount_base, cost_quote, fee_quote, fee_quality, cumulative_total, delta_seq, applied_at)
          VALUES
            ('LEGACY_NORMAL', ${params.clientOrderId}, ${params.venueOrderId ?? null}, ${params.exchange}, ${params.pair}, ${params.side}, 'cumulative', '__cumulative__',
             ${deltaSql}, ${costSql}, ${feeSql}, ${params.feeQuality}, ${cumSql}, 1, now())
          ON CONFLICT (client_order_id, fill_id) DO UPDATE SET
            delta_seq = legacy_fill_ledger.delta_seq + CASE WHEN ${deltaSql}::numeric > 0 THEN 1 ELSE 0 END,
            amount_base = legacy_fill_ledger.amount_base + ${deltaSql}::numeric,
            cost_quote = legacy_fill_ledger.cost_quote + ${costSql}::numeric,
            fee_quote = CASE WHEN ${feeSql}::numeric IS NULL AND ${deltaSql}::numeric > 0 THEN NULL
                             WHEN ${feeSql}::numeric IS NULL THEN legacy_fill_ledger.fee_quote
                             ELSE COALESCE(legacy_fill_ledger.fee_quote, 0) + ${feeSql}::numeric END,
            fee_quality = ${params.feeQuality},
            cumulative_total = ${cumSql}::numeric,
            applied_at = now()
          RETURNING delta_seq
        `);
        cumulativeSeq = parseInt(String((cumulativeUpsert as any).rows?.[0]?.delta_seq ?? '1'), 10) || 1;
      } else {
        const ins = await tx.execute(sql`
          INSERT INTO legacy_fill_ledger
            (engine_owner, client_order_id, venue_order_id, exchange, pair, side, fill_kind, fill_id,
             amount_base, cost_quote, fee_quote, fee_quality, cumulative_total, applied_at)
          VALUES
            ('LEGACY_NORMAL', ${params.clientOrderId}, ${params.venueOrderId ?? null}, ${params.exchange}, ${params.pair}, ${params.side}, 'atomic', ${ledgerFillId},
             ${deltaSql}, ${costSql}, ${feeSql}, ${params.feeQuality}, NULL, now())
          ON CONFLICT (client_order_id, fill_id) DO UPDATE SET
            fee_quote = CASE WHEN ${params.fee}::numeric IS NULL THEN legacy_fill_ledger.fee_quote ELSE ${params.fee}::numeric END,
            fee_quality = CASE WHEN ${params.fee}::numeric IS NULL THEN legacy_fill_ledger.fee_quality ELSE ${params.feeQuality} END,
            applied_at = now()
          RETURNING id
        `);
        const insertedRows = (ins as any).rows?.length ?? 0;
        if (insertedRows === 0) {
          return { outcome: 'already_applied' as const, deltaAmount: 0, deltaCost: 0 };
        }
      }

      // Total canónico acumulado de la orden en el ledger — la completitud se
      // decide contra evidencia persistida, no contra memoria del proceso.
      const canonRows = await tx.execute(sql`SELECT COALESCE(SUM(amount_base),0) AS total FROM legacy_fill_ledger WHERE client_order_id = ${params.clientOrderId}`);
      const canonTotal = parseFloat(String((canonRows as any).rows?.[0]?.total ?? '0'));
      if (canonTotal > params.expectedAmount + 0.000000005) reject('OVERFILL_RECONCILIATION_REQUIRED');
      const canonicalFeeRows = await tx.execute(sql`SELECT CASE WHEN bool_and(fee_quote IS NOT NULL AND fee_quality='exact') THEN SUM(fee_quote) END AS fee FROM legacy_fill_ledger WHERE client_order_id=${params.clientOrderId}`);
      const canonicalFee = (canonicalFeeRows as any).rows[0].fee;
      await tx.update(legacyFillLedgerTable).set({ executionMode: executionMode || null }).where(eq(legacyFillLedgerTable.clientOrderId, params.clientOrderId));
      const isComplete = canonTotal >= params.expectedAmount;

      // Paso 2: posición agregada atómica (si existe) — UPDATE de expresión
      let updatedPosition: any;
      const posRows = lockedPositions;
      if (params.side === 'buy' && posRows.length > 0) {
        const pos = posRows[0];
        const posOwner: string | null = (pos as any).engineOwner ?? null;
        if (posOwner !== null && posOwner !== 'LEGACY_NORMAL') {
          throw Object.assign(new Error(`OWNER_GUARD_SKIP: position ${params.clientOrderId} owned by ${posOwner}`), { code: 'OWNER_GUARD_SKIP', owner: posOwner });
        }
        const newStatus = isComplete ? 'OPEN' : 'PENDING_FILL';
        const available=sql`CASE WHEN COALESCE(total_amount_base,0)>0 THEN COALESCE(qty_remaining,amount,0) ELSE 0 END`;
        const upd = await tx.execute(sql`
          UPDATE open_positions SET
            total_amount_base = COALESCE(total_amount_base, 0) + ${deltaSql}::numeric,
            total_cost_quote = COALESCE(total_cost_quote, 0) + ${costSql}::numeric,
            average_entry_price = CASE WHEN (COALESCE(total_amount_base, 0) + ${deltaSql}::numeric) > 0
              THEN (COALESCE(total_cost_quote, 0) + ${costSql}::numeric) / (COALESCE(total_amount_base, 0) + ${deltaSql}::numeric)
              ELSE average_entry_price END,
            entry_price = CASE WHEN (COALESCE(total_amount_base, 0) + ${deltaSql}::numeric) > 0
              THEN (COALESCE(total_cost_quote, 0) + ${costSql}::numeric) / (COALESCE(total_amount_base, 0) + ${deltaSql}::numeric)
              ELSE entry_price END,
            amount = ${available} + ${deltaSql}::numeric,
            qty_remaining = ${available} + ${deltaSql}::numeric,
            entry_fee = ${canonicalFee}::numeric*(${available}+${deltaSql}::numeric)/NULLIF(COALESCE(total_amount_base,0)+${deltaSql}::numeric,0),
            fill_count = COALESCE(fill_count, 0) + CASE WHEN ${deltaSql}::numeric > 0 THEN 1 ELSE 0 END,
            last_fill_id = ${params.fillId},
            first_fill_at = COALESCE(first_fill_at, ${params.executedAt}),
            last_fill_at = ${params.executedAt},
            status = ${newStatus},
            updated_at = now()
          WHERE client_order_id = ${params.clientOrderId}
            AND (engine_owner IS NULL OR engine_owner = 'LEGACY_NORMAL')
          RETURNING *
        `);
        if ((upd as any).rows?.length !== 1) reject('POSITION_UPDATE_REJECTED');
        updatedPosition = (await tx.select().from(openPositionsTable).where(eq(openPositionsTable.clientOrderId, params.clientOrderId)))[0];
        if (!updatedPosition) {
          throw Object.assign(new Error(`OWNER_GUARD_SKIP: position ${params.clientOrderId} update rejected`), { code: 'OWNER_GUARD_SKIP', owner: posOwner });
        }
      }

      // Paso 3: trade con dedup físico existente.
      // Representación acumulativa: el trade materializa el DELTA aplicado con
      // identidad determinista por ordinal durable (exactamente-una-vez por delta;
      // el replay ni siquiera llega aquí — no_delta retorna antes).
      let persistedTradeId: number | undefined;
      const tradeInput=params.trade??(params.side==='buy'?{tradeId:params.fillId,type:'buy' as const,price:String(params.price),amount:String(params.reportedAmount),executedAt:params.executedAt}:null);
      if (tradeInput && delta > 0.000000005) {
        const t: NonNullable<typeof params.trade> = { ...tradeInput };
        if (t.type !== params.side || (t.orderIntentId != null && t.orderIntentId !== lockedIntent?.id) ||
            (t.krakenOrderId != null && t.krakenOrderId !== params.venueOrderId) || t.amount == null || t.price == null) reject('TRADE_PAYLOAD');
        t.price = (deltaCost / delta).toFixed(8);
        t.amount = deltaSql;
        t.orderIntentId = lockedIntent?.id;
        if (params.fillKind === 'cumulative') {
          const seq = cumulativeSeq ?? 1;
          t.tradeId = `${params.fillId}-d${seq}`;
          t.amount = deltaSql;
        }
        const tr = await tx.execute(sql`
          INSERT INTO trades (trade_id, exchange, pair, type, price, amount, executed_at, origin, executed_by_bot, status, order_intent_id, kraken_order_id, entry_price, realized_pnl_usd, realized_pnl_pct, engine_owner, execution_mode, lot_id)
          VALUES (${t.tradeId}, ${params.exchange}, ${params.pair}, ${t.type}, ${t.price}, ${t.amount}, ${t.executedAt}, 'engine', true, 'filled', ${t.orderIntentId ?? null}, ${t.krakenOrderId ?? null}, ${t.entryPrice ?? null}, ${t.realizedPnlUsd ?? null}, ${t.realizedPnlPct ?? null}, 'LEGACY_NORMAL', ${executionMode || null}, ${lockedPosition?.lotId ?? null})
          ON CONFLICT (exchange, pair, trade_id) DO NOTHING
          RETURNING id
        `);
        persistedTradeId = (tr as any).rows?.[0]?.id;
        if (!persistedTradeId) {
          const ex = await tx.select().from(tradesTable).where(and(eq(tradesTable.exchange, params.exchange), eq(tradesTable.pair, params.pair), eq(tradesTable.tradeId, t.tradeId))).for('update');
          const existingTrade = ex[0];
          if (!previous || previous.tradeId !== existingTrade?.id || !existingTrade || (existingTrade.engineOwner != null && existingTrade.engineOwner !== 'LEGACY_NORMAL') ||
              existingTrade.orderIntentId !== lockedIntent?.id || existingTrade.type !== params.side ||
              !exact(Number(existingTrade.amount), delta) || !exact(Number(existingTrade.price), deltaCost / delta)) reject('DUPLICATE_TRADE_CONFLICT');
          persistedTradeId = existingTrade.id;
        }
      }

      // Paso 4: vínculo bilateral con igualdad de orden venue (I9) en la misma tx
      const intentRows = lockedIntents;
      if (intentRows.length > 0) {
        const intent = intentRows[0];
        const iOwner: string | null = (intent as any).engineOwner ?? null;
        if (iOwner !== null && iOwner !== 'LEGACY_NORMAL') {
          throw Object.assign(new Error(`OWNER_GUARD_SKIP: intent ${params.clientOrderId} owned by ${iOwner}`), { code: 'OWNER_GUARD_SKIP', owner: iOwner });
        }
        const updatedIntent = await tx.execute(sql`
          UPDATE order_intents SET
            fill_volume = COALESCE(fill_volume, 0) + ${deltaSql}::numeric,
            fill_price = CASE WHEN (COALESCE(fill_volume, 0) + ${deltaSql}::numeric) > 0
              THEN (COALESCE(fill_price, 0) * COALESCE(fill_volume, 0) + ${costSql}::numeric) / (COALESCE(fill_volume, 0) + ${deltaSql}::numeric)
              ELSE fill_price END,
            fee_usd = ${canonicalFee}::numeric,
            status = CASE WHEN ${isComplete} THEN 'filled' ELSE status END,
            exchange_order_id = COALESCE(exchange_order_id, ${params.venueOrderId ?? null}),
            updated_at = now()
          WHERE client_order_id = ${params.clientOrderId}
            AND (engine_owner IS NULL OR engine_owner = 'LEGACY_NORMAL')
          RETURNING id
        `);
        if ((updatedIntent as any).rows?.length !== 1) reject('INTENT_UPDATE_REJECTED');
        if (persistedTradeId) {
          const linkedIntent = await tx.execute(sql`
            UPDATE order_intents SET matched_trade_id = ${persistedTradeId}, updated_at = now()
            WHERE client_order_id = ${params.clientOrderId}
              AND (engine_owner IS NULL OR engine_owner = 'LEGACY_NORMAL')
              AND EXISTS (SELECT 1 FROM trades t WHERE t.id = ${persistedTradeId} AND (t.engine_owner IS NULL OR t.engine_owner = 'LEGACY_NORMAL'))
              AND EXISTS (SELECT 1 FROM trades t2 WHERE t2.id = ${persistedTradeId}
                AND regexp_replace(upper(t2.pair), '[^A-Z0-9]', '', 'g') = regexp_replace(upper(${intent.pair}), '[^A-Z0-9]', '', 'g')
                AND lower(t2.type) = lower(${intent.side})
                AND (t2.order_intent_id IS NULL OR t2.order_intent_id = ${intent.id})
                AND t2.exchange = ${params.exchange}
                AND (t2.kraken_order_id IS NULL OR t2.kraken_order_id = ${params.venueOrderId})
              )
            RETURNING id
          `);
          if (!(linkedIntent as any).rows?.length) reject('INTENT_LINK_REJECTED');
          const linkedTrade = await tx.execute(sql`
            UPDATE trades SET executed_by_bot = true, order_intent_id = ${intent.id}
            WHERE id = ${persistedTradeId}
              AND (engine_owner IS NULL OR engine_owner = 'LEGACY_NORMAL')
              AND (order_intent_id IS NULL OR order_intent_id = ${intent.id})
              AND exchange = ${params.exchange} AND pair = ${params.pair} AND type = ${params.side}
              AND (kraken_order_id IS NULL OR kraken_order_id = ${params.venueOrderId})
            RETURNING id
          `);
          if (!(linkedTrade as any).rows?.length) reject('TRADE_LINK_REJECTED');
        }
      }

      // Backfill de referencias informativas en el ledger (misma tx)
      const intentIdVal = intentRows[0]?.id ?? null;
      if (updatedPosition?.id || persistedTradeId || intentIdVal) {
        await tx.execute(sql`
          UPDATE legacy_fill_ledger SET
            position_id = COALESCE(position_id, ${updatedPosition?.id ?? null}),
            trade_id = COALESCE(trade_id, ${persistedTradeId ?? null}),
            intent_id = COALESCE(intent_id, ${intentIdVal})
          WHERE client_order_id = ${params.clientOrderId} AND fill_id = ${ledgerFillId}
        `);
      }

      if (params.side === 'buy') {
        await this.reconcileLegacyBuyFees(tx,params.clientOrderId,updatedPosition??lockedPosition,canonTotal,canonicalFee,delta);
        if (updatedPosition) updatedPosition=(await tx.select().from(openPositionsTable).where(eq(openPositionsTable.id,updatedPosition.id)))[0];
      }
      if (params.side === 'sell') await tx.execute(sql`UPDATE legacy_fill_ledger SET finalization_state = 'pending' WHERE client_order_id = ${params.clientOrderId}`);

      return {
        outcome: 'applied' as const,
        deltaAmount: delta,
        deltaCost,
        position: updatedPosition,
        tradeId: persistedTradeId,
        ledgerCumulativeTotal: cumulativeTotal,
        canonicalTotal: canonTotal,
        complete: isComplete,
        cumulativeSeq,
      };
    });
  }

  /**
   * Agregado durable de fills aplicados a una orden — reconstrucción exacta tras
   * reinicio (I7): el watcher rehidrata sus acumuladores desde DB, no desde cero.
   */
  async getLegacyOrderFillAggregate(clientOrderId: string): Promise<{
    totalAmount: number; totalCost: number; totalFee: number | null; fillCount: number; fillKind: string | null;
  }> {
    const rows = await db.execute(sql`
      SELECT COALESCE(SUM(amount_base), 0) AS amt, COALESCE(SUM(cost_quote), 0) AS cost,
             CASE WHEN bool_or(fee_quote IS NULL OR fee_quality <> 'exact') THEN NULL ELSE SUM(fee_quote) END AS fee,
             COUNT(*) AS cnt, MIN(fill_kind) AS kind
      FROM legacy_fill_ledger WHERE client_order_id = ${clientOrderId}
    `);
    const r = (rows as any).rows?.[0] ?? {};
    return {
      totalAmount: parseFloat(String(r.amt ?? '0')),
      totalCost: parseFloat(String(r.cost ?? '0')),
      totalFee: r.fee != null ? parseFloat(String(r.fee)) : null,
      fillCount: parseInt(String(r.cnt ?? '0'), 10),
      fillKind: r.kind != null ? String(r.kind) : null,
    };
  }

  private async reconcileLegacyBuyFees(tx: any, clientOrderId: string, position: any, quantity: number, fee: string | null, delta: number, verifyOnly=false): Promise<string | void> {
    const fail=(reason:string):never=>{throw new Error(`LEGACY_BUY_RECONCILIATION:${reason}`);};
    const key=(v:string)=>v.toUpperCase().replace(/[^A-Z0-9]/g,'');
    const mode=(v:string|null)=>['live','real'].includes((v??'').toLowerCase())?'REAL':(v??'').toUpperCase();
    const ledger=await tx.select().from(legacyFillLedgerTable).where(eq(legacyFillLedgerTable.clientOrderId,clientOrderId)).for('update');
    const scope=ledger[0];
    if (!scope || ledger.some((r:any)=>r.side!=='buy'||r.engineOwner!=='LEGACY_NORMAL')) fail('SOURCE_REQUIRED');
    const references=await tx.select().from(tradesTable).where(sql`${tradesTable.id} IN (SELECT trade_id FROM legacy_fill_ledger WHERE client_order_id=${clientOrderId})`).for('update');
    if (references.some((t:any)=>t.type!=='buy'||t.exchange!==scope.exchange||key(t.pair)!==key(scope.pair)||
        (t.engineOwner!=null&&t.engineOwner!=='LEGACY_NORMAL')||/^(IDCA|SPOT_CANONICAL|GRID)(?:_|:|$)/i.test(t.policyVersion??'')||t.origin!=='engine'||t.executedByBot!==true||
        mode(t.executionMode)!==mode(scope.executionMode)||t.orderIntentId!==scope.intentId)) fail('TRADE_PROVENANCE');
    const lots=Array.from(new Set(references.map((t:any)=>t.lotId).filter(Boolean))) as string[];
    let lot=position?.lotId as string|undefined;
    if (lots.length>1 || (lot && lots.some(id=>id!==lot))) fail('LOT_IDENTITY');
    lot=lot??lots[0];
    if (!lot) { if (verifyOnly || ledger.some((r:any)=>r.positionId!=null)) fail('MISSING_LOT_PROVENANCE'); return; }
    for (const t of references) if (!verifyOnly && t.lotId==null) await tx.update(tradesTable).set({lotId:lot}).where(eq(tradesTable.id,t.id));
    const matches=await tx.select().from(lotMatchesTable).where(eq(lotMatchesTable.lotId,lot)).orderBy(lotMatchesTable.id).for('update');
    const sold=matches.reduce((n:number,m:any)=>n+Number(m.matchedQty),0);
    if (sold>quantity+0.000000005 || (sold>0&&delta>0.000000005)) fail('QUANTITY_REQUIRES_RECONCILIATION');
    if (position ? Math.abs(Number(position.qtyRemaining??position.amount)-(quantity-sold))>0.000000005 : Math.abs(quantity-sold)>0.000000005) fail('INVENTORY_CONSERVATION');
    if (matches.length&&fee==null) fail('FEE_UNKNOWN');
    const affected:any[]=[];
    for (const txid of Array.from(new Set(matches.map((m:any)=>m.sellFillTxid))) as string[]) {
      const fill=(await tx.select().from(tradeFillsTable).where(eq(tradeFillsTable.txid,txid)).for('update'))[0];
      if (!fill||fill.type!=='sell'||fill.exchange!==scope.exchange||key(fill.pair)!==key(scope.pair)) fail('SELL_FILL');
      const sale=(await tx.select().from(tradesTable).where(eq(tradesTable.krakenOrderId,fill.orderId)).for('update'))[0];
      if (!sale||sale.type!=='sell'||sale.exchange!==scope.exchange||key(sale.pair)!==key(scope.pair)||sale.origin!=='engine'||sale.executedByBot!==true||
          (sale.engineOwner!=null&&sale.engineOwner!=='LEGACY_NORMAL')||/^(IDCA|SPOT_CANONICAL|GRID)(?:_|:|$)/i.test(sale.policyVersion??'')||mode(sale.executionMode)!==mode(scope.executionMode)||
          Number(sale.amount)!==Number(fill.amount)||Number(sale.price)!==Number(fill.price)) fail('SELL_PROVENANCE');
      if (sale.orderIntentId!=null) {
        const intent=(await tx.select().from(orderIntentsTable).where(eq(orderIntentsTable.id,sale.orderIntentId)).for('update'))[0];
        if (!intent||intent.side!=='sell'||intent.exchange!==scope.exchange||key(intent.pair)!==key(scope.pair)||intent.exchangeOrderId!==fill.orderId||
            (intent.engineOwner!=null&&intent.engineOwner!=='LEGACY_NORMAL')||mode(intent.executionMode)!==mode(scope.executionMode)) fail('SELL_INTENT');
      }
      affected.push({sale,fill});
    }
    if (verifyOnly) return lot;
    if (matches.length) await tx.execute(sql`WITH allocation AS (
      SELECT id, ROUND(${fee}::numeric*SUM(matched_qty) OVER (ORDER BY id)/${quantity}::numeric,8)
        -ROUND(${fee}::numeric*(SUM(matched_qty) OVER (ORDER BY id)-matched_qty)/${quantity}::numeric,8) AS fee
      FROM lot_matches WHERE lot_id=${lot}
    ) UPDATE lot_matches m SET buy_fee_allocated=a.fee,
      pnl_net=ROUND(m.matched_qty*(m.sell_price-m.buy_price)-a.fee-m.sell_fee_allocated,8)
      FROM allocation a WHERE m.id=a.id`);
    if (position) await tx.execute(sql`UPDATE open_positions SET entry_fee=CASE WHEN ${fee}::numeric IS NULL THEN NULL
      ELSE ${fee}::numeric-COALESCE((SELECT SUM(buy_fee_allocated) FROM lot_matches WHERE lot_id=${lot}),0) END
      WHERE id=${position.id} AND (engine_owner IS NULL OR engine_owner='LEGACY_NORMAL')`);
    for (const {sale,fill} of affected) await tx.execute(sql`WITH totals AS (
      SELECT SUM(matched_qty) AS qty,SUM(matched_qty*buy_price) AS cost,SUM(pnl_net) AS pnl
      FROM lot_matches WHERE sell_fill_txid=${fill.txid}
    ) UPDATE trades SET entry_price=ROUND(totals.cost/NULLIF(totals.qty,0),8),
      realized_pnl_usd=CASE WHEN totals.qty=${fill.amount}::numeric THEN totals.pnl END,
      realized_pnl_pct=CASE WHEN totals.qty=${fill.amount}::numeric THEN ROUND(totals.pnl/NULLIF(totals.cost,0)*100,4) END
      FROM totals WHERE trades.id=${sale.id} AND (trades.engine_owner IS NULL OR trades.engine_owner='LEGACY_NORMAL')`);
  }

  async finalizeLegacySell(clientOrderId: string) {
    const hint=await this.getOrderIntentByClientOrderId(clientOrderId);
    if (!hint) return {ready:false as const};
    const fifoKey=`legacy-fifo:${hint.exchange}:${hint.pair.toUpperCase().replace(/[^A-Z0-9]/g,'')}`;
    const order = await db.transaction(async tx => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${fifoKey}, 0))`);
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`legacy-order:${clientOrderId}`}, 0))`);
      const intents = await tx.select().from(orderIntentsTable).where(eq(orderIntentsTable.clientOrderId, clientOrderId)).for('update');
      const intent = intents[0];
      const rows = await tx.select().from(legacyFillLedgerTable).where(eq(legacyFillLedgerTable.clientOrderId, clientOrderId)).for('update');
      if (!rows.length) return null;
      if (!intent || intent.side !== 'sell' || !intent.exchangeOrderId ||
          (intent.engineOwner != null && intent.engineOwner !== 'LEGACY_NORMAL')) throw new Error('LEGACY_SELL_IDENTITY_REQUIRED');
      const mode = ['live', 'real'].includes((intent.executionMode ?? '').toLowerCase()) ? 'REAL' : intent.executionMode?.toUpperCase();
      if (!mode) throw new Error('LEGACY_SELL_MODE_REQUIRED');
      if (rows.some(r => r.side !== 'sell' || r.exchange !== intent.exchange || r.venueOrderId !== intent.exchangeOrderId ||
          r.pair.replace(/[^a-z0-9]/gi, '').toUpperCase() !== intent.pair.replace(/[^a-z0-9]/gi, '').toUpperCase())) throw new Error('LEGACY_SELL_SCOPE_CONFLICT');
      if (intent.exchange!==hint.exchange || intent.pair!==hint.pair || rows.some(r=>r.executionMode!==mode)) throw new Error('LEGACY_SELL_SCOPE_CHANGED');
      const amount = rows.reduce((a, r) => a + Number(r.amountBase), 0);
      const cost = rows.reduce((a, r) => a + Number(r.costQuote), 0);
      const terminal = amount >= Number(intent.volume) || rows.some(r => ['CANCELED', 'CANCELLED', 'EXPIRED'].includes(r.terminalStatus ?? ''));
      if (!terminal || rows.some(r => r.feeQuote == null || r.feeQuality !== 'exact')) return null;
      const fee = rows.reduce((a, r) => a + Number(r.feeQuote), 0);
      const venue = intent.exchangeOrderId;
      const price = cost / amount;
      const existing = await tx.select().from(tradesTable).where(eq(tradesTable.krakenOrderId, venue)).for('update');
      if (existing.length && (existing[0].exchange !== intent.exchange || existing[0].pair !== intent.pair || existing[0].type !== 'sell' ||
          existing[0].orderIntentId !== intent.id || existing[0].executedByBot !== true || existing[0].origin!=='engine' ||
          /^(IDCA|SPOT_CANONICAL|GRID)(?:_|:|$)/i.test(existing[0].policyVersion??'') ||
          (existing[0].executionMode!=null && (['real','live'].includes(existing[0].executionMode.toLowerCase())?'REAL':existing[0].executionMode.toUpperCase())!==mode) ||
          (existing[0].engineOwner != null && existing[0].engineOwner !== 'LEGACY_NORMAL'))) throw new Error('LEGACY_SELL_TRADE_CONFLICT');
      const values = { price: price.toFixed(8), amount: amount.toFixed(8), executionMode: mode, status: 'filled', engineOwner: 'LEGACY_NORMAL' };
      let tradeId = existing[0]?.id;
      if (tradeId) {
        await tx.update(tradesTable).set(values).where(eq(tradesTable.id, tradeId));
      } else {
        const inserted = await tx.insert(tradesTable).values({ ...values, tradeId: venue, exchange: intent.exchange, pair: intent.pair,
          type: 'sell', krakenOrderId: venue, orderIntentId: intent.id, executedByBot: true, origin: 'engine', executedAt: rows[0].appliedAt }).returning();
        tradeId = inserted[0].id;
      }
      const fills = await tx.select().from(tradeFillsTable).where(eq(tradeFillsTable.txid, venue)).for('update');
      if (fills[0] && (fills[0].orderId !== venue || fills[0].exchange !== intent.exchange || fills[0].pair !== intent.pair || fills[0].type !== 'sell')) throw new Error('LEGACY_SELL_FILL_CONFLICT');
      await tx.insert(tradeFillsTable).values({ txid: venue, orderId: venue, exchange: intent.exchange, pair: intent.pair, type: 'sell',
        price: price.toFixed(8), amount: amount.toFixed(8), cost: cost.toFixed(8), fee: fee.toFixed(8), executedAt: rows[0].appliedAt, matched: false })
        .onConflictDoUpdate({ target: tradeFillsTable.txid, set: { price: price.toFixed(8), amount: amount.toFixed(8), cost: cost.toFixed(8), fee: fee.toFixed(8) } });
      await tx.update(orderIntentsTable).set({ matchedTradeId: tradeId }).where(eq(orderIntentsTable.id, intent.id));
      await tx.update(legacyFillLedgerTable).set({ tradeId, finalizationState: 'fifo_pending', executionMode: mode }).where(eq(legacyFillLedgerTable.clientOrderId, clientOrderId));
      return { intent, amount, cost, fee, price, tradeId, callbackDelivered: rows.some(r => r.callbackDeliveredAt != null) };
    });
    if (!order) return { ready: false as const };
    const { fifoMatcher } = await import('./services/fifoMatcher');
    const fill = await this.getTradeFillByTxid(order.intent.exchangeOrderId!);
    if (!fill) throw new Error('LEGACY_SELL_FILL_MISSING');
    const matched = await fifoMatcher.processSellFill(fill);
    if (!matched.fullyMatched) return { ready: false as const };
    return await db.transaction(async tx => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${fifoKey}, 0))`);
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`legacy-order:${clientOrderId}`}, 0))`);
      const aggregate = await tx.execute(sql`SELECT SUM(amount_base) AS amount, SUM(cost_quote) AS cost, SUM(fee_quote) AS fee FROM legacy_fill_ledger WHERE client_order_id=${clientOrderId}`);
      const a = (aggregate as any).rows[0];
      if (Number(a.amount) !== order.amount || Number(a.cost) !== order.cost || Number(a.fee) !== order.fee) return { ready: false as const };
      const matches = await tx.select().from(lotMatchesTable).where(eq(lotMatchesTable.sellFillTxid, fill.txid));
      const costBasis = matches.reduce((n, m) => n + Number(m.matchedQty) * Number(m.buyPrice), 0);
      const pnl = matches.reduce((n, m) => n + Number(m.pnlNet), 0);
      const pct = costBasis > 0 ? pnl / costBasis * 100 : null;
      const updated = await tx.update(tradesTable).set({ entryPrice: (costBasis / order.amount).toFixed(8), realizedPnlUsd: pnl.toFixed(8), realizedPnlPct: pct?.toFixed(4) ?? null })
        .where(and(eq(tradesTable.id, order.tradeId!), eq(tradesTable.orderIntentId, order.intent.id), eq(tradesTable.engineOwner, 'LEGACY_NORMAL'), eq(tradesTable.exchange, order.intent.exchange))).returning();
      if (updated.length !== 1) throw new Error('LEGACY_SELL_PNL_CONFLICT');
      await tx.update(legacyFillLedgerTable).set({ finalizationState: 'ready' }).where(eq(legacyFillLedgerTable.clientOrderId, clientOrderId));
      return { ready: true as const, callbackDelivered: order.callbackDelivered,
        summary: { exitPrice: order.price, totalAmount: order.amount, totalCostUsd: order.cost, feeUsd: order.fee,
          entryPrice: costBasis / order.amount, pnlUsd: pnl, pnlPct: pct, executedAt: fill.executedAt } };
    });
  }

  async confirmLegacyOrderTerminal(params: { clientOrderId: string; venueOrderId: string; exchange: string; pair: string; side: string; status: string; filledAmount: number }) {
    return db.transaction(async tx => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`legacy-order:${params.clientOrderId}`}, 0))`);
      if (!['CANCELED','CANCELLED','EXPIRED','REJECTED','FILLED','CLOSED','COMPLETED'].includes(params.status) || !Number.isFinite(params.filledAmount) || params.filledAmount < 0) throw new Error('LEGACY_TERMINAL_EVIDENCE_REQUIRED');
      const intents = await tx.select().from(orderIntentsTable).where(eq(orderIntentsTable.clientOrderId, params.clientOrderId)).for('update');
      const i = intents[0];
      if (!i || (i.engineOwner != null && i.engineOwner !== 'LEGACY_NORMAL') || i.exchange !== params.exchange || i.exchangeOrderId !== params.venueOrderId ||
          i.side !== params.side || i.pair.replace(/[^a-z0-9]/gi,'').toUpperCase() !== params.pair.replace(/[^a-z0-9]/gi,'').toUpperCase()) throw new Error('LEGACY_TERMINAL_IDENTITY_CONFLICT');
      const rows = await tx.select().from(legacyFillLedgerTable).where(eq(legacyFillLedgerTable.clientOrderId, params.clientOrderId)).for('update');
      const qty = rows.reduce((n,r) => n + Number(r.amountBase), 0);
      if (Math.abs(qty - params.filledAmount) > 0.000000005 || qty > Number(i.volume) + 0.000000005) throw new Error('LEGACY_TERMINAL_QUANTITY_CONFLICT');
      const full = qty >= Number(i.volume);
      if (['FILLED','CLOSED','COMPLETED'].includes(params.status) && !full) throw new Error('LEGACY_TERMINAL_RESIDUAL_UNPROVEN');
      const positions = await tx.select().from(openPositionsTable).where(eq(openPositionsTable.clientOrderId, params.clientOrderId)).for('update');
      const p = positions[0];
      if (p && ((p.engineOwner != null && p.engineOwner !== 'LEGACY_NORMAL') || p.exchange !== params.exchange ||
          (p.venueOrderId != null && p.venueOrderId !== params.venueOrderId) || p.pair.replace(/[^a-z0-9]/gi,'').toUpperCase() !== params.pair.replace(/[^a-z0-9]/gi,'').toUpperCase())) throw new Error('LEGACY_TERMINAL_POSITION_CONFLICT');
      await tx.update(orderIntentsTable).set({ status: full ? 'filled' : qty > 0 ? 'cancelled' : 'failed', reservedQuoteUsd: qty===0 ? '0' : i.reservedQuoteUsd, updatedAt: new Date() }).where(eq(orderIntentsTable.id, i.id));
      await tx.update(legacyFillLedgerTable).set({ terminalStatus: params.status }).where(eq(legacyFillLedgerTable.clientOrderId, params.clientOrderId));
      let position = p;
      if (p && params.side === 'buy') {
        position = (await tx.update(openPositionsTable).set({ status: qty > 0 ? 'OPEN' : 'FAILED', updatedAt: new Date() }).where(eq(openPositionsTable.id, p.id)).returning())[0];
      }
      return { position, filledAmount: qty, complete: true };
    });
  }

  async getLegacyBuyCompletion(clientOrderId: string) {
    const hint=await this.getOrderIntentByClientOrderId(clientOrderId)??(await db.select().from(openPositionsTable).where(eq(openPositionsTable.clientOrderId,clientOrderId)).limit(1))[0];
    if(!hint?.exchange||!hint.pair)return {ready:false as const};
    const key=(v:string)=>v.toUpperCase().replace(/[^A-Z0-9]/g,'');
    const mode=(v:string|null|undefined)=>['live','real'].includes((v??'').toLowerCase())?'REAL':(v??'').toUpperCase();
    const fifoKey=`legacy-fifo:${hint.exchange}:${key(hint.pair)}`;
    return db.transaction(async tx => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${fifoKey},0))`);
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`legacy-order:${clientOrderId}`},0))`);
      const intent=(await tx.select().from(orderIntentsTable).where(eq(orderIntentsTable.clientOrderId,clientOrderId)).for('update'))[0];
      const position=(await tx.select().from(openPositionsTable).where(eq(openPositionsTable.clientOrderId,clientOrderId)).for('update'))[0];
      const rows=await tx.select().from(legacyFillLedgerTable).where(eq(legacyFillLedgerTable.clientOrderId,clientOrderId)).for('update');
      if(!rows.length)return {ready:false as const};
      const scope=intent??position,venue=intent?.exchangeOrderId??position?.venueOrderId;
      const scopeMode=mode(intent?.executionMode??position?.executionMode??rows[0].executionMode);
      if(!scope||scope.exchange!==hint.exchange||key(scope.pair)!==key(hint.pair)||!venue||!scopeMode||
        (intent&&(intent.side!=='buy'||(intent.engineOwner!=null&&intent.engineOwner!=='LEGACY_NORMAL')||/^(IDCA|SPOT_CANONICAL|GRID)(?:_|:|$)/i.test(intent.policyVersion??'')))||
        (position&&(position.engineOwner!=null&&position.engineOwner!=='LEGACY_NORMAL'))||
        rows.some(r=>r.side!=='buy'||r.engineOwner!=='LEGACY_NORMAL'||r.exchange!==scope.exchange||r.venueOrderId!==venue||key(r.pair)!==key(scope.pair)||mode(r.executionMode)!==scopeMode)||
        (intent&&position&&(intent.exchange!==position.exchange||key(intent.pair)!==key(position.pair))))throw new Error('LEGACY_BUY_COMPLETION_CONFLICT');
      if(position&&position.status!=='OPEN')return {ready:false as const};
      const qty=rows.reduce((n,r)=>n+Number(r.amountBase),0),cost=rows.reduce((n,r)=>n+Number(r.costQuote),0);
      if(position&&(Math.abs(qty-Number(position.totalAmountBase))>0.000000005||Math.abs(cost-Number(position.totalCostQuote))>0.000000005))throw new Error('LEGACY_BUY_COMPLETION_CONFLICT');
      const complete=qty>=Number(intent?.volume??position?.expectedAmount)||rows.some(r=>['CANCELED','CANCELLED','EXPIRED'].includes(r.terminalStatus??''));
      if(!complete||rows.some(r=>r.feeQuote==null||r.feeQuality!=='exact'))return {ready:false as const};
      const callbackDelivered=rows.some(r=>r.callbackDeliveredAt!=null);
      if(!position){
        const lotId=await this.reconcileLegacyBuyFees(tx,clientOrderId,undefined,qty,String(rows.reduce((n,r)=>n+Number(r.feeQuote),0)),0,true);
        if(!lotId)throw new Error('LEGACY_BUY_CONSUMED_PROOF_REQUIRED');
        return {ready:true as const,consumed:true as const,callbackDelivered,position:undefined,lotId,exchange:scope.exchange,pair:scope.pair,venueOrderId:venue,executionMode:scopeMode};
      }
      return {ready:true as const,consumed:false as const,position,callbackDelivered};
    });
  }

  async acknowledgeLegacyBuyCallback(clientOrderId: string): Promise<void> {
    const hint=await this.getOrderIntentByClientOrderId(clientOrderId)??(await db.select().from(openPositionsTable).where(eq(openPositionsTable.clientOrderId,clientOrderId)).limit(1))[0];
    if(!hint?.exchange||!hint.pair)throw new Error('BUY_ACK_SCOPE_REQUIRED');
    const fifoKey=`legacy-fifo:${hint.exchange}:${hint.pair.toUpperCase().replace(/[^A-Z0-9]/g,'')}`;
    await db.transaction(async tx=>{
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${fifoKey},0))`);
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`legacy-order:${clientOrderId}`}, 0))`);
      await tx.update(legacyFillLedgerTable).set({ callbackDeliveredAt:new Date() }).where(and(
        eq(legacyFillLedgerTable.clientOrderId,clientOrderId),eq(legacyFillLedgerTable.engineOwner,'LEGACY_NORMAL'),eq(legacyFillLedgerTable.side,'buy')));
      await tx.update(orderIntentsTable).set({ reservedQuoteUsd:'0' }).where(and(eq(orderIntentsTable.clientOrderId,clientOrderId),sql`(${orderIntentsTable.engineOwner} IS NULL OR ${orderIntentsTable.engineOwner}='LEGACY_NORMAL')`));
    });
  }

  async getLegacyOrdersForFillRecovery(exchange: string): Promise<OrderIntent[]> {
    return db.select().from(orderIntentsTable).where(and(
      eq(orderIntentsTable.exchange, exchange),
      sql`(${orderIntentsTable.engineOwner} IS NULL OR ${orderIntentsTable.engineOwner} = 'LEGACY_NORMAL')`,
      sql`(${orderIntentsTable.status} IN ('pending','accepted','partial','uncertain') OR EXISTS (
        SELECT 1 FROM legacy_fill_ledger l WHERE l.client_order_id = ${orderIntentsTable.clientOrderId}
          AND l.engine_owner = 'LEGACY_NORMAL'
          AND ((l.side='sell' AND l.finalization_state <> 'ready') OR l.callback_delivered_at IS NULL)))`,
    ));
  }

  async acknowledgeLegacySellCallback(clientOrderId: string): Promise<void> {
    await db.update(legacyFillLedgerTable).set({ callbackDeliveredAt: new Date() }).where(and(
      eq(legacyFillLedgerTable.clientOrderId, clientOrderId), eq(legacyFillLedgerTable.engineOwner, 'LEGACY_NORMAL'),
      eq(legacyFillLedgerTable.finalizationState, 'ready'),
    ));
  }

  // === HYBRID GUARD (re-entry) watches ===

  async getActiveHybridReentryWatch(params: {
    exchange: string;
    pair: string;
    strategy?: string;
    reason?: string;
  }): Promise<HybridReentryWatch | undefined> {
    const now = new Date();

    const whereParts: any[] = [
      eq(hybridReentryWatchesTable.exchange, params.exchange),
      eq(hybridReentryWatchesTable.pair, params.pair),
      eq(hybridReentryWatchesTable.status, 'active'),
      gt(hybridReentryWatchesTable.expiresAt, now),
    ];
    if (params.strategy) whereParts.push(eq(hybridReentryWatchesTable.strategy, params.strategy));
    if (params.reason) whereParts.push(eq(hybridReentryWatchesTable.reason, params.reason));

    const results = await db.select().from(hybridReentryWatchesTable)
      .where(and(...whereParts))
      .orderBy(desc(hybridReentryWatchesTable.createdAt))
      .limit(1);
    return results[0];
  }

  async recentlyCreatedHybridReentryWatch(params: {
    exchange: string;
    pair: string;
    withinMinutes: number;
    strategy?: string;
    reason?: string;
  }): Promise<HybridReentryWatch | undefined> {
    const cutoff = new Date(Date.now() - params.withinMinutes * 60 * 1000);

    const whereParts: any[] = [
      eq(hybridReentryWatchesTable.exchange, params.exchange),
      eq(hybridReentryWatchesTable.pair, params.pair),
      eq(hybridReentryWatchesTable.status, 'active'),
      gt(hybridReentryWatchesTable.createdAt, cutoff),
    ];
    if (params.strategy) whereParts.push(eq(hybridReentryWatchesTable.strategy, params.strategy));
    if (params.reason) whereParts.push(eq(hybridReentryWatchesTable.reason, params.reason));

    const results = await db.select().from(hybridReentryWatchesTable)
      .where(and(...whereParts))
      .orderBy(desc(hybridReentryWatchesTable.createdAt))
      .limit(1);
    return results[0];
  }

  async insertHybridReentryWatch(watch: InsertHybridReentryWatch): Promise<HybridReentryWatch> {
    const [created] = await db.insert(hybridReentryWatchesTable).values(watch).returning();
    return created;
  }

  async markHybridReentryWatchTriggered(params: { id: number; metaPatch?: Record<string, any> }): Promise<void> {
    const updates: any = {
      status: 'triggered',
    };

    if (params.metaPatch && Object.keys(params.metaPatch).length > 0) {
      updates.meta = sql`${hybridReentryWatchesTable.meta} || ${JSON.stringify(params.metaPatch)}::jsonb`;
    }

    await db.update(hybridReentryWatchesTable)
      .set(updates)
      .where(eq(hybridReentryWatchesTable.id, params.id));
  }

  async expireHybridReentryWatches(params?: { now?: Date }): Promise<number> {
    const now = params?.now ?? new Date();
    const expired = await db.update(hybridReentryWatchesTable)
      .set({ status: 'expired' })
      .where(and(
        eq(hybridReentryWatchesTable.status, 'active'),
        lt(hybridReentryWatchesTable.expiresAt, now)
      ))
      .returning({ id: hybridReentryWatchesTable.id });

    return expired.length;
  }

  // === INSTANT POSITION CREATION & AVERAGE ENTRY PRICE ===

  /**
   * Create a new position in PENDING_FILL state (before fills arrive)
   * Called immediately when order is accepted by exchange
   */
  async createPendingPosition(data: {
    lotId: string;
    exchange: string;
    pair: string;
    clientOrderId: string;
    venueOrderId?: string; // ID returned by exchange for order status queries
    orderIntentId?: number;
    expectedAmount: string;
    entryMode?: string;
    configSnapshotJson?: any;
    entryStrategyId?: string;
    signalReason?: string;
  }): Promise<any> {
    const [position] = await db.insert(openPositionsTable).values({
      lotId: data.lotId,
      exchange: data.exchange,
      pair: data.pair,
      clientOrderId: data.clientOrderId,
      venueOrderId: data.venueOrderId,
      orderIntentId: data.orderIntentId,
      expectedAmount: data.expectedAmount,
      status: 'PENDING_FILL',
      entryPrice: '0', // Will be set when fills arrive
      amount: '0', // Will be updated with fills
      highestPrice: '0', // Will be set when fills arrive
      totalCostQuote: '0',
      totalAmountBase: '0',
      averageEntryPrice: null,
      fillCount: 0,
      entryMode: data.entryMode || 'SMART_GUARD',
      configSnapshotJson: data.configSnapshotJson,
      entryStrategyId: data.entryStrategyId || 'momentum_cycle',
      signalReason: data.signalReason,
      openedAt: new Date(),
      updatedAt: new Date(),
    }).returning();
    
    console.log(`[storage] Created PENDING_FILL position: ${data.pair} (clientOrderId: ${data.clientOrderId}, venueOrderId: ${data.venueOrderId})`);
    return position;
  }

  /**
   * Get position by clientOrderId (for upsert/update)
   */
  async getPositionByClientOrderId(clientOrderId: string): Promise<any | undefined> {
    const results = await db.select().from(openPositionsTable)
      .where(eq(openPositionsTable.clientOrderId, clientOrderId))
      .limit(1);
    return results[0];
  }

  /**
   * Get position by venueOrderId (exchange order ID for fill matching)
   */
  async getPositionByVenueOrderId(venueOrderId: string): Promise<any | undefined> {
    const results = await db.select().from(openPositionsTable)
      .where(eq(openPositionsTable.venueOrderId, venueOrderId))
      .limit(1);
    return results[0];
  }

  /**
   * Update position with a new fill (aggregates cost and amount)
   * Calculates average_entry_price = total_cost_quote / total_amount_base
   */
  async updatePositionWithFill(clientOrderId: string, fill: {
    fillId: string;
    price: number;
    amount: number;
    executedAt: Date;
  }): Promise<any | undefined> {
    // Get current position
    const position = await this.getPositionByClientOrderId(clientOrderId);
    if (!position) {
      console.error(`[storage] Position not found for clientOrderId: ${clientOrderId}`);
      return undefined;
    }

    // Calculate new aggregates
    const currentCost = parseFloat(position.totalCostQuote || '0');
    const currentAmount = parseFloat(position.totalAmountBase || '0');
    const fillCost = fill.price * fill.amount;
    
    const newTotalCost = currentCost + fillCost;
    const newTotalAmount = currentAmount + fill.amount;
    const newAvgPrice = newTotalAmount > 0 ? newTotalCost / newTotalAmount : 0;
    const newFillCount = (position.fillCount || 0) + 1;
    
    const isFirstFill = currentAmount === 0;
    
    // Update position
    const [updated] = await db.update(openPositionsTable)
      .set({
        status: 'OPEN',
        totalCostQuote: newTotalCost.toString(),
        totalAmountBase: newTotalAmount.toString(),
        averageEntryPrice: newAvgPrice.toString(),
        entryPrice: newAvgPrice.toString(), // Keep entryPrice in sync
        amount: newTotalAmount.toString(),
        highestPrice: newAvgPrice.toString(), // Initialize highest to entry
        fillCount: newFillCount,
        lastFillId: fill.fillId,
        firstFillAt: isFirstFill ? fill.executedAt : position.firstFillAt,
        lastFillAt: fill.executedAt,
        updatedAt: new Date(),
      })
      .where(and(
        eq(openPositionsTable.clientOrderId, clientOrderId),
        // OWNER GUARD A (R2): la posición debe ser de propiedad legacy legítima
        // (NULL o LEGACY_NORMAL, contrato 086/backfill) — posiciones ajenas no mutan
        sql`(${openPositionsTable.engineOwner} IS NULL OR ${openPositionsTable.engineOwner} = 'LEGACY_NORMAL')`,
      ))
      .returning();

    if (!updated) {
      ownerGuardSkip('updatePositionWithFill', clientOrderId, position.engineOwner ?? null);
      // R2/R3: la posición EXISTE pero es ajena — no es ausencia. Error tipado
      // para que el caller jamás lo interprete como "sin posición" y continúe.
      const err: any = new Error(`OWNER_GUARD_SKIP: position ${clientOrderId} owned by ${position.engineOwner ?? 'unknown'}`);
      err.code = 'OWNER_GUARD_SKIP';
      err.owner = position.engineOwner ?? null;
      throw err;
    }

    // Best-effort: when position is opened via fill, mark the order intent as filled.
    try {
      await this.updateOrderIntentStatus(clientOrderId, 'filled');
    } catch (e) {
      // best-effort
    }

    console.log(`[storage] Updated position ${position.pair} with fill: +${fill.amount} @ ${fill.price}, avgPrice=${newAvgPrice.toFixed(8)}, total=${newTotalAmount}`);
    return updated;
  }

  /**
   * Mark position as FAILED (e.g., order rejected, timeout with no fills)
   * IDEMPOTENT: Only updates if status is still PENDING_FILL (avoids race with late fills)
   */
  async markPositionFailed(clientOrderId: string, reason?: string): Promise<void> {
    // CRITICAL: Only mark as FAILED if still PENDING_FILL - avoids overwriting OPEN positions
    const result = await db.update(openPositionsTable)
      .set({
        status: 'FAILED',
        signalReason: reason ? `FAILED: ${reason}` : 'FAILED',
        updatedAt: new Date(),
      })
      .where(and(
        eq(openPositionsTable.clientOrderId, clientOrderId),
        eq(openPositionsTable.status, 'PENDING_FILL'), // IDEMPOTENT: Only if still pending
        // OWNER GUARD A (R2): solo posiciones legacy legítimas
        sql`(${openPositionsTable.engineOwner} IS NULL OR ${openPositionsTable.engineOwner} = 'LEGACY_NORMAL')`,
      ))
      .returning();
    
    if (result.length > 0) {
      console.log(`[storage] Marked position FAILED: ${clientOrderId} - ${reason}`);
    } else {
      console.log(`[storage] markPositionFailed skipped (not PENDING_FILL or not found): ${clientOrderId}`);
    }
  }

  /**
   * Mark position as CANCELLED
   */
  async markPositionCancelled(clientOrderId: string): Promise<void> {
    await db.update(openPositionsTable)
      .set({
        status: 'CANCELLED',
        updatedAt: new Date(),
      })
      .where(eq(openPositionsTable.clientOrderId, clientOrderId));
    console.log(`[storage] Marked position CANCELLED: ${clientOrderId}`);
  }

  /**
   * SMART_GUARD GATE: Count active positions + pending intents for a pair
   * Returns the total "occupied slots" that should block new BUYs:
   * - Positions with status PENDING_FILL or OPEN
   * - Order intents with status pending or accepted (not yet filled)
   */
  async countOccupiedSlotsForPair(exchange: string, pair: string): Promise<{
    openPositions: number;
    pendingFillPositions: number;
    pendingIntents: number;
    acceptedIntents: number;
    total: number;
  }> {
    // Normalize pair format
    const normalizedPair = pair.replace('-', '/').toUpperCase();
    const altPair = pair.replace('/', '-').toUpperCase();
    
    // Count OPEN positions
    const openPositions = await db.select({ count: sql<number>`count(*)` })
      .from(openPositionsTable)
      .where(and(
        eq(openPositionsTable.exchange, exchange),
        or(
          eq(openPositionsTable.pair, normalizedPair),
          eq(openPositionsTable.pair, altPair)
        ),
        eq(openPositionsTable.status, 'OPEN'),
        or(isNull(openPositionsTable.engineOwner), ne(openPositionsTable.engineOwner, 'SPOT_CANONICAL')),
      ));
    
    // Count PENDING_FILL positions
    const pendingFillPositions = await db.select({ count: sql<number>`count(*)` })
      .from(openPositionsTable)
      .where(and(
        eq(openPositionsTable.exchange, exchange),
        or(
          eq(openPositionsTable.pair, normalizedPair),
          eq(openPositionsTable.pair, altPair)
        ),
        eq(openPositionsTable.status, 'PENDING_FILL'),
        or(isNull(openPositionsTable.engineOwner), ne(openPositionsTable.engineOwner, 'SPOT_CANONICAL')),
      ));
    
    // Count pending order intents (BUY only)
    const pendingIntents = await db.select({ count: sql<number>`count(*)` })
      .from(orderIntentsTable)
      .where(and(
        eq(orderIntentsTable.exchange, exchange),
        or(
          eq(orderIntentsTable.pair, normalizedPair),
          eq(orderIntentsTable.pair, altPair)
        ),
        eq(orderIntentsTable.side, 'buy'),
        eq(orderIntentsTable.status, 'pending')
      ));
    
    // Count accepted order intents (BUY only, submitted but not yet filled/position created)
    const acceptedIntents = await db.select({ count: sql<number>`count(*)` })
      .from(orderIntentsTable)
      .where(and(
        eq(orderIntentsTable.exchange, exchange),
        or(
          eq(orderIntentsTable.pair, normalizedPair),
          eq(orderIntentsTable.pair, altPair)
        ),
        eq(orderIntentsTable.side, 'buy'),
        eq(orderIntentsTable.status, 'accepted')
      ));
    
    const openCount = Number(openPositions[0]?.count || 0);
    const pendingFillCount = Number(pendingFillPositions[0]?.count || 0);
    const pendingIntentCount = Number(pendingIntents[0]?.count || 0);
    const acceptedIntentCount = Number(acceptedIntents[0]?.count || 0);
    
    // Total occupied = positions (OPEN + PENDING_FILL) + intents still in flight
    // Note: We don't double-count - accepted intents that created PENDING_FILL positions 
    // are counted only once via the position
    const total = openCount + pendingFillCount + pendingIntentCount;
    
    return {
      openPositions: openCount,
      pendingFillPositions: pendingFillCount,
      pendingIntents: pendingIntentCount,
      acceptedIntents: acceptedIntentCount,
      total,
    };
  }

  /**
   * Get the last order submission time for a pair (for cooldown)
   */
  async getLastOrderTimeForPair(exchange: string, pair: string): Promise<Date | null> {
    const normalizedPair = pair.replace('-', '/').toUpperCase();
    const altPair = pair.replace('/', '-').toUpperCase();
    
    const results = await db.select({ createdAt: orderIntentsTable.createdAt })
      .from(orderIntentsTable)
      .where(and(
        eq(orderIntentsTable.exchange, exchange),
        or(
          eq(orderIntentsTable.pair, normalizedPair),
          eq(orderIntentsTable.pair, altPair)
        ),
        eq(orderIntentsTable.side, 'buy')
      ))
      .orderBy(desc(orderIntentsTable.createdAt))
      .limit(1);
    
    return results[0]?.createdAt || null;
  }

  /**
   * Get all pending fill positions (for recovery/cleanup)
   */
  async getPendingFillPositions(exchange?: string): Promise<any[]> {
    if (exchange) {
      return await db.select().from(openPositionsTable)
        .where(and(
          eq(openPositionsTable.status, 'PENDING_FILL'),
          eq(openPositionsTable.exchange, exchange)
        ))
        .orderBy(desc(openPositionsTable.openedAt));
    }
    return await db.select().from(openPositionsTable)
      .where(eq(openPositionsTable.status, 'PENDING_FILL'))
      .orderBy(desc(openPositionsTable.openedAt));
  }

  /**
   * Recalculate position aggregates from trades (for reconcile/repair)
   */
  async recalculatePositionAggregates(positionId: number): Promise<any | undefined> {
    // Get position
    const [position] = await db.select().from(openPositionsTable)
      .where(eq(openPositionsTable.id, positionId))
      .limit(1);
    
    if (!position) return undefined;

    // Get all trades linked to this position
    const trades = await db.select().from(tradesTable)
      .where(and(
        eq(tradesTable.exchange, position.exchange),
        eq(tradesTable.pair, position.pair),
        eq(tradesTable.type, 'buy'),
        eq(tradesTable.executedByBot, true)
      ))
      .orderBy(tradesTable.executedAt);

    if (trades.length === 0) return position;

    // Recalculate aggregates
    let totalCost = 0;
    let totalAmount = 0;
    for (const trade of trades) {
      const price = parseFloat(trade.price);
      const amount = parseFloat(trade.amount);
      totalCost += price * amount;
      totalAmount += amount;
    }

    const avgPrice = totalAmount > 0 ? totalCost / totalAmount : 0;

    // Update position
    const [updated] = await db.update(openPositionsTable)
      .set({
        totalCostQuote: totalCost.toString(),
        totalAmountBase: totalAmount.toString(),
        averageEntryPrice: avgPrice.toString(),
        entryPrice: avgPrice.toString(),
        amount: totalAmount.toString(),
        fillCount: trades.length,
        updatedAt: new Date(),
      })
      .where(eq(openPositionsTable.id, positionId))
      .returning();

    console.log(`[storage] Recalculated position ${position.pair}: avgPrice=${avgPrice.toFixed(8)}, totalAmount=${totalAmount}`);
    return updated;
  }

  // Backfill functions for legacy positions
  async getLegacyPositionsNeedingBackfill(): Promise<OpenPosition[]> {
    return await db.select().from(openPositionsTable)
      .where(and(
        eq(openPositionsTable.status, 'OPEN'),
        sql`total_amount_base = 0`,
        isNull(openPositionsTable.clientOrderId),
        or(isNull(openPositionsTable.engineOwner), ne(openPositionsTable.engineOwner, 'SPOT_CANONICAL')),
      ));
  }

  async findTradesForPositionBackfill(position: OpenPosition): Promise<Trade[]> {
    const positionTime = new Date(position.openedAt);
    const windowStart = new Date(positionTime.getTime() - 24 * 60 * 60 * 1000); // 24h before
    const windowEnd = new Date(positionTime.getTime() + 2 * 60 * 60 * 1000); // 2h after

    return await db.select().from(tradesTable)
      .where(and(
        eq(tradesTable.exchange, position.exchange),
        eq(tradesTable.pair, position.pair),
        eq(tradesTable.type, 'buy'),
        gt(tradesTable.executedAt, windowStart),
        lt(tradesTable.executedAt, windowEnd)
      ))
      .orderBy(tradesTable.executedAt);
  }

  async updatePositionWithBackfill(positionId: number, data: {
    totalCostQuote: number;
    totalAmountBase: number;
    averageEntryPrice: number | null;
    fillCount: number;
    firstFillAt: Date;
    lastFillAt: Date;
    entryPrice: number | null;
  }): Promise<void> {
    await db.update(openPositionsTable)
      .set({
        totalCostQuote: data.totalCostQuote.toString(),
        totalAmountBase: data.totalAmountBase.toString(),
        averageEntryPrice: data.averageEntryPrice?.toString(),
        entryPrice: data.entryPrice?.toString(),
        fillCount: data.fillCount,
        firstFillAt: data.firstFillAt,
        lastFillAt: data.lastFillAt,
        updatedAt: new Date(),
      })
      .where(eq(openPositionsTable.id, positionId));
  }

  async updatePositionAsImported(positionId: number): Promise<void> {
    await db.update(openPositionsTable)
      .set({
        entryMode: 'IMPORTED',
        updatedAt: new Date(),
      })
      .where(eq(openPositionsTable.id, positionId));
  }

  async getBackfillStatus(): Promise<{
    totalPositions: number;
    legacyPositions: number;
    backfilledPositions: number;
    importedPositions: number;
  }> {
    const [totalResult] = await db.select({ count: sql`count(*)` }).from(openPositionsTable);
    const [legacyResult] = await db.select({ count: sql`count(*)` }).from(openPositionsTable)
      .where(and(
        eq(openPositionsTable.status, 'OPEN'),
        sql`total_amount_base = 0`,
        isNull(openPositionsTable.clientOrderId),
        or(isNull(openPositionsTable.engineOwner), ne(openPositionsTable.engineOwner, 'SPOT_CANONICAL')),
      ));
    const [backfilledResult] = await db.select({ count: sql`count(*)` }).from(openPositionsTable)
      .where(and(
        eq(openPositionsTable.status, 'OPEN'),
        sql`total_amount_base > 0`
      ));
    const [importedResult] = await db.select({ count: sql`count(*)` }).from(openPositionsTable)
      .where(eq(openPositionsTable.entryMode, 'IMPORTED'));

    return {
      totalPositions: Number(totalResult.count),
      legacyPositions: Number(legacyResult.count),
      backfilledPositions: Number(backfilledResult.count),
      importedPositions: Number(importedResult.count),
    };
  }

  // === ALERT THROTTLE PERSISTENCE ===

  async getAlertThrottle(key: string): Promise<number | null> {
    const [row] = await db.select().from(alertThrottleTable).where(eq(alertThrottleTable.key, key)).limit(1);
    return row ? row.lastAlertAt.getTime() : null;
  }

  async upsertAlertThrottle(key: string, timestamp: number): Promise<void> {
    await db.insert(alertThrottleTable)
      .values({ key, lastAlertAt: new Date(timestamp) })
      .onConflictDoUpdate({
        target: alertThrottleTable.key,
        set: { lastAlertAt: new Date(timestamp) },
      });
  }

  async deleteAlertThrottleByPrefix(prefix: string): Promise<number> {
    const result = await db.delete(alertThrottleTable)
      .where(sql`${alertThrottleTable.key} LIKE ${prefix + '%'}`);
    return result.rowCount ?? 0;
  }

  async loadAlertThrottles(prefix?: string): Promise<Map<string, number>> {
    const query = prefix
      ? db.select().from(alertThrottleTable).where(sql`${alertThrottleTable.key} LIKE ${prefix + '%'}`)
      : db.select().from(alertThrottleTable);
    const rows = await query;
    const map = new Map<string, number>();
    for (const row of rows) {
      map.set(row.key, row.lastAlertAt.getTime());
    }
    return map;
  }

  // === FISCO ALERT CONFIGURATION ===

  async getFiscoAlertConfig(chatId: string): Promise<FiscoAlertConfigRow | undefined> {
    const [row] = await db.select().from(fiscoAlertConfig)
      .where(eq(fiscoAlertConfig.chatId, chatId))
      .limit(1);
    return row;
  }

  async createFiscoAlertConfig(config: InsertFiscoAlertConfig): Promise<FiscoAlertConfigRow> {
    const [row] = await db.insert(fiscoAlertConfig)
      .values(config)
      .returning();
    return row;
  }

  async updateFiscoAlertConfig(chatId: string, updates: Partial<InsertFiscoAlertConfig>): Promise<FiscoAlertConfigRow> {
    const [row] = await db.update(fiscoAlertConfig)
      .set({ ...updates, updatedAt: new Date() })
      .where(eq(fiscoAlertConfig.chatId, chatId))
      .returning();
    if (!row) {
      throw new Error(`FISCO alert config not found for chat ${chatId}`);
    }
    return row;
  }

  async deleteFiscoAlertConfig(chatId: string): Promise<void> {
    await db.delete(fiscoAlertConfig)
      .where(eq(fiscoAlertConfig.chatId, chatId));
  }

  // === FISCO SYNC HISTORY ===

  async getFiscoSyncHistory(limit: number = 50): Promise<FiscoSyncHistoryRow[]> {
    return await db.select()
      .from(fiscoSyncHistory)
      .orderBy(desc(fiscoSyncHistory.startedAt))
      .limit(limit);
  }

  async getFiscoSyncByRunId(runId: string): Promise<FiscoSyncHistoryRow | undefined> {
    const [row] = await db.select()
      .from(fiscoSyncHistory)
      .where(eq(fiscoSyncHistory.runId, runId))
      .limit(1);
    return row;
  }

  async createFiscoSyncHistory(history: InsertFiscoSyncHistory): Promise<FiscoSyncHistoryRow> {
    const [row] = await db.insert(fiscoSyncHistory)
      .values(history)
      .returning();
    return row;
  }

  async updateFiscoSyncHistory(runId: string, updates: Partial<FiscoSyncHistoryRow>): Promise<void> {
    await db.update(fiscoSyncHistory)
      .set(updates)
      .where(eq(fiscoSyncHistory.runId, runId));
  }

  // === TIME STOP SMART CONFIG ===

  async getTimeStopConfigs(): Promise<TimeStopConfigRow[]> {
    return await db.select()
      .from(timeStopConfigTable)
      .where(eq(timeStopConfigTable.isActive, true))
      .orderBy(timeStopConfigTable.priority);
  }

  async getTimeStopConfigForPair(pair: string, market: string = 'spot'): Promise<TimeStopConfigRow | undefined> {
    // Try exact match first, then wildcard fallback
    const [exact] = await db.select()
      .from(timeStopConfigTable)
      .where(and(
        eq(timeStopConfigTable.pair, pair),
        eq(timeStopConfigTable.market, market),
        eq(timeStopConfigTable.isActive, true),
      ))
      .limit(1);
    if (exact) return exact;

    // Fallback to wildcard
    const [wildcard] = await db.select()
      .from(timeStopConfigTable)
      .where(and(
        eq(timeStopConfigTable.pair, '*'),
        eq(timeStopConfigTable.market, market),
        eq(timeStopConfigTable.isActive, true),
      ))
      .limit(1);
    return wildcard;
  }

  async getAllTimeStopConfigs(): Promise<TimeStopConfigRow[]> {
    return await db.select()
      .from(timeStopConfigTable)
      .orderBy(timeStopConfigTable.priority);
  }

  async upsertTimeStopConfig(config: InsertTimeStopConfig): Promise<TimeStopConfigRow> {
    const existing = await db.select()
      .from(timeStopConfigTable)
      .where(and(
        eq(timeStopConfigTable.pair, config.pair),
        eq(timeStopConfigTable.market, config.market ?? 'spot'),
      ))
      .limit(1);

    if (existing.length > 0) {
      const [updated] = await db.update(timeStopConfigTable)
        .set({ ...config, updatedAt: new Date() })
        .where(eq(timeStopConfigTable.id, existing[0].id))
        .returning();
      return updated;
    }

    const [created] = await db.insert(timeStopConfigTable)
      .values(config)
      .returning();
    return created;
  }

  async deleteTimeStopConfig(id: number): Promise<void> {
    await db.delete(timeStopConfigTable)
      .where(eq(timeStopConfigTable.id, id));
  }

  // === MARKET METRICS ===

  async saveMarketMetricSnapshot(record: {
    source: string;
    metric: string;
    asset: string | null;
    pair: string | null;
    value: number;
    tsProvider: Date | null;
    tsIngested: Date;
    meta: Record<string, unknown>;
  }): Promise<void> {
    await db.execute(sql`
      INSERT INTO market_metrics_snapshots
        (source, metric, asset, pair, value, ts_provider, ts_ingested, meta)
      SELECT
        ${record.source}, ${record.metric}, ${record.asset}, ${record.pair},
        ${record.value}, ${record.tsProvider}, ${record.tsIngested},
        ${JSON.stringify(record.meta)}::jsonb
      WHERE NOT EXISTS (
        SELECT 1
        FROM market_metrics_snapshots existing
        WHERE existing.source = ${record.source}
          AND existing.metric = ${record.metric}
          AND existing.asset IS NOT DISTINCT FROM ${record.asset}
          AND COALESCE(existing.ts_provider, existing.ts_ingested) = COALESCE(${record.tsProvider}::timestamptz, ${record.tsIngested}::timestamptz)
        LIMIT 1
      )
    `);
  }

  async getLatestMarketMetrics(): Promise<Array<{
    source: string;
    metric: string;
    asset: string | null;
    pair: string | null;
    value: number;
    tsProvider: Date | null;
    tsIngested: Date;
    meta: Record<string, unknown>;
  }>> {
    // Carga acotada: snapshot más reciente por (metric, asset) en las últimas 24h.
    const rows = await db.execute(sql`
      SELECT DISTINCT ON (metric, COALESCE(asset, ''))
        source, metric, asset, pair,
        CAST(value AS FLOAT) AS value,
        ts_provider,
        ts_ingested,
        meta
      FROM market_metrics_snapshots
      WHERE ts_ingested > NOW() - INTERVAL '24 hours'
      ORDER BY metric, COALESCE(asset, ''), ts_ingested DESC
      LIMIT 200
    `);
    return (rows.rows as any[]).map(r => ({
      source:     r.source,
      metric:     r.metric,
      asset:      r.asset ?? null,
      pair:       r.pair ?? null,
      value:      parseFloat(r.value),
      tsProvider: r.ts_provider ? new Date(r.ts_provider) : null,
      tsIngested: new Date(r.ts_ingested),
      meta:       (typeof r.meta === "string" ? JSON.parse(r.meta) : r.meta) ?? {},
    }));
  }

  async getMarketMetricSnapshots(params: {
    source: string;
    metric: string;
    asset: string | null;
    since: Date;
    limit?: number;
  }): Promise<Array<{
    source: string;
    metric: string;
    asset: string | null;
    pair: string | null;
    value: number;
    tsProvider: Date | null;
    tsIngested: Date;
    meta: Record<string, unknown>;
  }>> {
    const limit = Math.max(1, Math.min(params.limit ?? 200, 500));
    const rows = await db.execute(sql`
      SELECT
        source, metric, asset, pair,
        CAST(value AS FLOAT) AS value,
        ts_provider,
        ts_ingested,
        meta
      FROM market_metrics_snapshots
      WHERE source = ${params.source}
        AND metric = ${params.metric}
        AND asset IS NOT DISTINCT FROM ${params.asset}
        AND COALESCE(ts_provider, ts_ingested) >= ${params.since}
      ORDER BY COALESCE(ts_provider, ts_ingested) ASC
      LIMIT ${limit}
    `);
    return (rows.rows as any[]).map(r => ({
      source:     r.source,
      metric:     r.metric,
      asset:      r.asset ?? null,
      pair:       r.pair ?? null,
      value:      parseFloat(r.value),
      tsProvider: r.ts_provider ? new Date(r.ts_provider) : null,
      tsIngested: new Date(r.ts_ingested),
      meta:       (typeof r.meta === "string" ? JSON.parse(r.meta) : r.meta) ?? {},
    }));
  }

  async saveMarketMetricEvaluation(record: {
    pair: string;
    side: string;
    enabled: boolean;
    score: number;
    riskLevel: string;
    bias: string;
    action: string;
    mode: string;
    reasons: string[];
    snapshot: Record<string, unknown>;
  }): Promise<void> {
    await db.execute(sql`
      INSERT INTO market_metrics_evaluations
        (pair, side, enabled, score, risk_level, bias, action, mode, reasons, snapshot)
      VALUES
        (${record.pair}, ${record.side}, ${record.enabled}, ${record.score},
         ${record.riskLevel}, ${record.bias}, ${record.action}, ${record.mode},
         ${record.reasons}::text[], ${JSON.stringify(record.snapshot)}::jsonb)
    `);
  }

  // ============================================================
  // PHASE 2 — DRY-RUN BACKFILL
  // Each closed SELL in dry_run_trades becomes a DRY_RUN training_trade.
  // No FIFO needed: entry_price, realized_pnl_usd already stored in sell row.
  // ============================================================
  async runDryRunTradesBackfill(): Promise<{ created: number; skipped: number; errors: number }> {
    let created = 0;
    let skipped = 0;
    let errors = 0;

    const DRY_EVIDENCE_WEIGHT = "0.500";
    const TIME_STOP_REASONS = new Set([
      'TIME_STOP', 'SMART_TIME_STOP', 'MAX_HOLD_TIME', 'HOLD_EXCESSIVE',
    ]);

    const determineExitCategory = (reason: string | null): string => {
      if (!reason) return 'UNKNOWN';
      if (TIME_STOP_REASONS.has(reason)) return 'TIME_BASED_EXIT';
      if (reason === 'TRAILING_STOP') return 'TRAILING_EXIT';
      if (reason === 'TAKE_PROFIT' || reason === 'SCALE_OUT' || reason === 'BREAK_EVEN') return 'PROFIT_EXIT';
      if (reason === 'STOP_LOSS' || reason === 'EMERGENCY_SL') return 'RISK_EXIT';
      if (reason === 'SMART_EXIT') return 'SMART_EXIT';
      return 'UNKNOWN';
    };

    // Get all eligible closed SELL rows
    const sellRows = await db.execute(sql`
      SELECT
        s.id, s.sim_txid, s.entry_sim_txid, s.pair,
        s.price AS exit_price, s.amount, s.total_usd,
        s.entry_price, s.realized_pnl_usd, s.realized_pnl_pct,
        s.normalized_reason, s.regime, s.strategy_id, s.confidence,
        s.closed_at, s.created_at AS sell_created_at,
        b.created_at AS buy_created_at
      FROM dry_run_trades s
      LEFT JOIN dry_run_trades b ON b.sim_txid = s.entry_sim_txid
      WHERE s.type = 'sell'
        AND s.status = 'closed'
        AND s.excluded_from_pnl = false
        AND s.entry_price IS NOT NULL
        AND s.price IS NOT NULL
        AND s.amount IS NOT NULL
    `);

    for (const row of sellRows.rows as any[]) {
      try {
        const syntheticBuyTxid = `DRY-${row.sim_txid}`;

        // Skip if already backfilled (idempotent)
        const existing = await this.getTrainingTradeByBuyTxid(syntheticBuyTxid);
        if (existing) { skipped++; continue; }

        const exitPrice  = parseFloat(row.exit_price  || '0');
        const entryPrice = parseFloat(row.entry_price || '0');
        const amount     = parseFloat(row.amount       || '0');

        if (exitPrice <= 0 || entryPrice <= 0 || amount <= 0) { skipped++; continue; }

        const entryTs = row.buy_created_at ? new Date(row.buy_created_at) : new Date(row.sell_created_at);
        const exitTs  = row.closed_at       ? new Date(row.closed_at)      : new Date(row.sell_created_at);
        const holdTimeMinutes = Math.max(0, Math.round((exitTs.getTime() - entryTs.getTime()) / 60000));

        const pnlNet  = parseFloat(row.realized_pnl_usd || '0');
        const pnlPct  = parseFloat(row.realized_pnl_pct  || '0');
        const costUsd = entryPrice * amount;

        const normalizedReason = row.normalized_reason as string | null;
        const wasTimeStop      = normalizedReason ? TIME_STOP_REASONS.has(normalizedReason) : false;
        const exitCategory     = determineExitCategory(normalizedReason);

        const trainingTrade: InsertTrainingTrade = {
          pair:          row.pair,
          buyTxid:       syntheticBuyTxid,
          entryPrice:    row.entry_price,
          entryAmount:   row.amount,
          qtyRemaining:  '0',
          exitPrice:     row.exit_price,
          exitAmount:    row.amount,
          costUsd:       costUsd.toFixed(8),
          entryFee:      '0',
          exitFee:       '0',
          revenueUsd:    (exitPrice * amount).toFixed(8),
          pnlGross:      (pnlNet).toFixed(8),
          pnlNet:        pnlNet.toFixed(8),
          pnlPct:        pnlPct.toFixed(4),
          holdTimeMinutes,
          labelWin:      pnlNet > 0 ? 1 : 0,
          entryTs,
          exitTs,
          sellTxidsJson: [row.sim_txid],
          isClosed:      true,
          isLabeled:     true,
          // Autotuning fields (Phase 1 extension) - camelCase for Drizzle mapping
          sourceMode:     'DRY_RUN',
          sourceTradeId:  syntheticBuyTxid,
          sourceTable:    'dry_run_trades',
          evidenceWeight: DRY_EVIDENCE_WEIGHT,
          exitReason:     normalizedReason,
          exitCategory:   exitCategory,
          wasTimeStop,
          regime:         row.regime ?? null,
        };

        await db.insert(trainingTradesTable).values(trainingTrade as any);
        created++;
      } catch (e: any) {
        console.error(`[dryrun-backfill] Error processing sell ${row.sim_txid}: ${e.message}`);
        errors++;
      }
    }

    return { created, skipped, errors };
  }

  // ============================================================
  // PHASE 3 — TRADE SNAPSHOTS
  // ============================================================
  async saveTradeSnapshot(snapshot: InsertTradeSnapshot): Promise<TradeSnapshot> {
    const rows = await db.insert(tradeSnapshotsTable)
      .values(snapshot)
      .onConflictDoUpdate({
        target: [tradeSnapshotsTable.sourceTradeId, tradeSnapshotsTable.sourceMode, tradeSnapshotsTable.snapshotType],
        set: {
          exitTsUtc:          snapshot.exitTsUtc,
          exitPrice:          snapshot.exitPrice,
          exitFeeUsd:         snapshot.exitFeeUsd,
          exitReason:         snapshot.exitReason,
          exitCategory:       snapshot.exitCategory,
          wasTimeStop:        snapshot.wasTimeStop,
          pnlGrossUsd:        snapshot.pnlGrossUsd,
          pnlNetUsd:          snapshot.pnlNetUsd,
          pnlPct:             snapshot.pnlPct,
          mfePct:             snapshot.mfePct,
          maePct:             snapshot.maePct,
          maxDrawdownPct:     snapshot.maxDrawdownPct,
          holdTimeMinutes:    snapshot.holdTimeMinutes,
          tradeQualityScore:  snapshot.tradeQualityScore,
        },
      })
      .returning();
    return rows[0];
  }

  async getTradeSnapshotsBySource(sourceTradeId: string, sourceMode: string): Promise<TradeSnapshot[]> {
    return await db.select().from(tradeSnapshotsTable)
      .where(and(
        eq(tradeSnapshotsTable.sourceTradeId, sourceTradeId),
        eq(tradeSnapshotsTable.sourceMode, sourceMode),
      ))
      .orderBy(desc(tradeSnapshotsTable.createdAt));
  }

  async getTradeSnapshotCount(options?: { sourceMode?: string; strategyType?: string }): Promise<number> {
    const conditions = [];
    if (options?.sourceMode)    conditions.push(eq(tradeSnapshotsTable.sourceMode, options.sourceMode));
    if (options?.strategyType)  conditions.push(eq(tradeSnapshotsTable.strategyType, options.strategyType));
    const rows = await db.execute(sql`
      SELECT COUNT(*)::int AS cnt FROM trade_snapshots
      ${conditions.length ? sql`WHERE source_mode = ${options?.sourceMode ?? sql`source_mode`}` : sql``}
    `);
    return (rows.rows[0] as any)?.cnt ?? 0;
  }

  // ============================================================
  // PHASE 5 — TRADE METRICS
  // ============================================================
  async saveTradeMetric(metric: InsertTradeMetric): Promise<TradeMetric> {
    const rows = await db.insert(tradeMetricsTable).values(metric).returning();
    return rows[0];
  }

  async getTradeMetricsBySource(sourceTradeId: string, sourceMode: string, limit = 100): Promise<TradeMetric[]> {
    return await db.select().from(tradeMetricsTable)
      .where(and(
        eq(tradeMetricsTable.sourceTradeId, sourceTradeId),
        eq(tradeMetricsTable.sourceMode, sourceMode),
      ))
      .orderBy(desc(tradeMetricsTable.sampledAt))
      .limit(limit);
  }

  async cleanupTradeMetrics(retentionDays = 30): Promise<number> {
    const result = await db.execute(sql`
      DELETE FROM trade_metrics
      WHERE sampled_at < NOW() - (${retentionDays} || ' days')::interval
    `);
    return (result as any).rowCount ?? 0;
  }

  // ============================================================
  // PHASE 10 — STRATEGY PROFILES
  // ============================================================
  async getStrategyProfiles(options?: { strategyType?: string; mode?: string; isActive?: boolean }): Promise<StrategyProfile[]> {
    const conditions = [];
    if (options?.strategyType !== undefined) conditions.push(eq(strategyProfilesTable.strategyType, options.strategyType));
    if (options?.mode !== undefined)         conditions.push(eq(strategyProfilesTable.mode, options.mode));
    if (options?.isActive !== undefined)     conditions.push(eq(strategyProfilesTable.isActive, options.isActive));
    const q = conditions.length ? and(...conditions) : undefined;
    return await db.select().from(strategyProfilesTable)
      .where(q)
      .orderBy(desc(strategyProfilesTable.createdAt));
  }

  async getActiveStrategyProfile(strategyType: string, pair?: string): Promise<StrategyProfile | undefined> {
    const conditions = [
      eq(strategyProfilesTable.strategyType, strategyType),
      eq(strategyProfilesTable.isActive, true),
      eq(strategyProfilesTable.mode, 'ACTIVE'),
    ];
    if (pair) conditions.push(eq(strategyProfilesTable.pair, pair));
    const rows = await db.select().from(strategyProfilesTable)
      .where(and(...conditions))
      .limit(1);
    return rows[0];
  }

  async saveStrategyProfile(profile: InsertStrategyProfile): Promise<StrategyProfile> {
    const rows = await db.insert(strategyProfilesTable).values(profile).returning();
    return rows[0];
  }

  async updateStrategyProfile(id: number, updates: Partial<InsertStrategyProfile>): Promise<StrategyProfile | undefined> {
    const rows = await db.update(strategyProfilesTable)
      .set(updates)
      .where(eq(strategyProfilesTable.id, id))
      .returning();
    return rows[0];
  }

  // ============================================================
  // PHASE 10 — TUNING PROPOSALS
  // ============================================================
  async getTuningProposals(options?: { status?: string; strategyType?: string; pair?: string }): Promise<TuningProposal[]> {
    const conditions = [];
    if (options?.status)       conditions.push(eq(tuningProposalsTable.status, options.status));
    if (options?.strategyType) conditions.push(eq(tuningProposalsTable.strategyType, options.strategyType));
    if (options?.pair)         conditions.push(eq(tuningProposalsTable.pair, options.pair));
    const q = conditions.length ? and(...conditions) : undefined;
    return await db.select().from(tuningProposalsTable)
      .where(q)
      .orderBy(desc(tuningProposalsTable.createdAt));
  }

  async saveTuningProposal(proposal: InsertTuningProposal): Promise<TuningProposal> {
    const rows = await db.insert(tuningProposalsTable).values(proposal).returning();
    return rows[0];
  }

  async updateTuningProposalStatus(id: number, status: string, updates?: Partial<InsertTuningProposal>): Promise<TuningProposal | undefined> {
    const rows = await db.update(tuningProposalsTable)
      .set({ status, ...updates })
      .where(eq(tuningProposalsTable.id, id))
      .returning();
    return rows[0];
  }

  // ============================================================
  // PHASE 6 — AGGREGATED AUTOTUNING METRICS
  // ============================================================
  async getAutotuningMetrics(options?: { sourceMode?: string; strategyType?: string; pair?: string; regime?: string }): Promise<{
    totalTrades: number; realTrades: number; dryRunTrades: number; shadowTrades: number;
    winRate: number; avgPnlNet: number; profitFactor: number; avgHoldMinutes: number;
    timeStopCount: number; timeStopPnlAvg: number;
    bySourceMode: Record<string, { count: number; winRate: number; avgPnl: number }>;
  }> {
    const conditions: string[] = ['is_closed = true', 'is_labeled = true'];
    if (options?.strategyType) {} // training_trades doesn't have strategy_type directly
    if (options?.pair) conditions.push(`pair = '${options.pair.replace("'", "''")}'`);
    if (options?.regime) conditions.push(`regime = '${options.regime.replace("'", "''")}'`);
    if (options?.sourceMode) conditions.push(`source_mode = '${options.sourceMode.replace("'", "''")}'`);

    const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : 'WHERE is_closed = true AND is_labeled = true';

    const rows = await db.execute(sql.raw(`
      SELECT
        source_mode,
        COUNT(*)::int                                        AS total,
        SUM(CASE WHEN label_win = 1 THEN 1 ELSE 0 END)::int AS wins,
        AVG(pnl_net::numeric)                               AS avg_pnl,
        COALESCE(SUM(CASE WHEN pnl_net::numeric > 0 THEN pnl_net::numeric ELSE 0 END), 0) AS gross_profit,
        COALESCE(ABS(SUM(CASE WHEN pnl_net::numeric < 0 THEN pnl_net::numeric ELSE 0 END)), 0) AS gross_loss,
        AVG(hold_time_minutes)                              AS avg_hold,
        SUM(CASE WHEN was_time_stop = true THEN 1 ELSE 0 END)::int          AS time_stop_count,
        AVG(CASE WHEN was_time_stop = true THEN pnl_net::numeric ELSE NULL END) AS time_stop_pnl_avg,
        AVG(evidence_weight::numeric)                       AS avg_weight
      FROM training_trades
      ${whereClause}
      GROUP BY source_mode
    `));

    const bySourceMode: Record<string, { count: number; winRate: number; avgPnl: number }> = {};
    let totalTrades = 0, realTrades = 0, dryRunTradesCount = 0, shadowTrades = 0;
    let totalWins = 0, totalGrossProfit = 0, totalGrossLoss = 0;
    let sumHold = 0, sumTimeStop = 0, sumTimeStopPnl = 0, nTimeStop = 0;

    for (const row of rows.rows as any[]) {
      const mode  = row.source_mode ?? 'REAL';
      const count = parseInt(row.total ?? 0);
      const wins  = parseInt(row.wins ?? 0);
      const avgPnl = parseFloat(row.avg_pnl ?? 0);
      bySourceMode[mode] = { count, winRate: count > 0 ? wins / count : 0, avgPnl };
      totalTrades += count;
      totalWins   += wins;
      totalGrossProfit += parseFloat(row.gross_profit ?? 0);
      totalGrossLoss   += parseFloat(row.gross_loss ?? 0);
      sumHold          += (parseFloat(row.avg_hold ?? 0)) * count;
      sumTimeStop      += parseInt(row.time_stop_count ?? 0);
      if (row.time_stop_pnl_avg) { sumTimeStopPnl += parseFloat(row.time_stop_pnl_avg); nTimeStop++; }
      if (mode === 'REAL')    realTrades    = count;
      if (mode === 'DRY_RUN') dryRunTradesCount = count;
      if (mode === 'SHADOW')  shadowTrades  = count;
    }

    return {
      totalTrades, realTrades, dryRunTrades: dryRunTradesCount, shadowTrades,
      winRate:          totalTrades > 0 ? totalWins / totalTrades : 0,
      avgPnlNet:        totalTrades > 0 ? (totalGrossProfit - totalGrossLoss) / totalTrades : 0,
      profitFactor:     totalGrossLoss > 0 ? totalGrossProfit / totalGrossLoss : totalGrossProfit > 0 ? 999 : 0,
      avgHoldMinutes:   totalTrades > 0 ? sumHold / totalTrades : 0,
      timeStopCount:    sumTimeStop,
      timeStopPnlAvg:   nTimeStop > 0 ? sumTimeStopPnl / nTimeStop : 0,
      bySourceMode,
    };
  }
}

export const storage = new DatabaseStorage();
