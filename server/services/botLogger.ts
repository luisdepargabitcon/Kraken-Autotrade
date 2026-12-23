import { db } from "../db";
import { botEvents } from "@shared/schema";
import type { BotEvent, InsertBotEvent } from "@shared/schema";
import { desc, gte, lte, lt, eq, and, sql } from "drizzle-orm";
import { eventsWs } from "./eventsWebSocket";
import { environment } from "./environment";
import { isSafeProfile } from "../config/safeProfile";

export type LogLevel = "INFO" | "WARN" | "ERROR";

export type EventType = 
  | "TRADE_EXECUTED"
  | "TRADE_BLOCKED"
  | "TRADE_FAILED"
  | "TRADE_ADJUSTED"
  | "TRADE_REJECTED_LOW_PROFIT"
  | "TRADE_SKIPPED"
  | "B3_REGEX_NO_MATCH"
  | "ORDER_SKIPPED_INVALID_NUMBER"
  | "PAIR_COOLDOWN"
  | "DAILY_LIMIT_HIT"
  | "DAILY_LIMIT_RESET"
  | "BOT_STARTED"
  | "BOT_STOPPED"
  | "BOT_PAUSED"
  | "BOT_RESUMED"
  | "ENGINE_TICK"
  | "MARKET_SCAN_SUMMARY"
  | "KRAKEN_ERROR"
  | "KRAKEN_CONNECTED"
  | "TELEGRAM_ERROR"
  | "TELEGRAM_CONNECTED"
  | "SIGNAL_GENERATED"
  | "POSITION_OPENED"
  | "POSITION_CLOSED"
  | "POSITION_RECONCILED"
  | "STOP_LOSS_HIT"
  | "TAKE_PROFIT_HIT"
  | "TRAILING_STOP_HIT"
  | "ORPHAN_POSITION_CLEANED"
  | "NONCE_ERROR"
  | "BALANCE_CHECK"
  | "PRICE_INVALID"
  | "SYSTEM_ALERT"
  | "PAIR_NOT_ALLOWED_QUOTE"
  | "SELL_BLOCKED_NO_CONTEXT"
  | "FIFO_LOTS_CLOSED"
  | "SYSTEM_ERROR"
  // SMART_GUARD events
  | "SG_EMERGENCY_STOPLOSS"
  | "SG_TP_FIXED"
  | "SG_BREAKEVEN_ACTIVATED"
  | "SG_TRAILING_ACTIVATED"
  | "SG_TRAILING_STOP_UPDATED"
  | "SG_STOP_HIT"
  | "SG_SCALE_OUT"
  | "SG_SCALE_OUT_EXECUTED"
  | "SG_BREAK_EVEN_ACTIVATED"
  | "SG_PROGRESSIVE_BE"
  // Config events
  | "CONFIG_OVERRIDE_UPDATED"
  // DRY_RUN mode
  | "DRY_RUN_TRADE"
  // TEST endpoint events
  | "TEST_TRADE_SIMULATED"
  | "TEST_POSITION_CREATED"
  // Manual close events
  | "MANUAL_CLOSE_INITIATED"
  | "MANUAL_CLOSE_SUCCESS"
  | "MANUAL_CLOSE_FAILED"
  | "MANUAL_CLOSE_EXCEPTION"
  | "MANUAL_CLOSE_DUST"
  | "ORPHAN_POSITION_DELETED"
  // Signal configuration events
  | "SIGNAL_CONFIG_UPDATED"
  // Configuration management events
  | "CONFIG_CREATED"
  | "CONFIG_UPDATED"
  | "CONFIG_ACTIVATED"
  | "CONFIG_ROLLBACK"
  | "CONFIG_IMPORTED"
  | "CONFIG_LOADED"
  | "PRESET_CREATED"
  | "PRESET_ACTIVATED"
  // Order traceability events (forensic)
  | "ORDER_ATTEMPT"
  | "ORDER_PENDING_FILL"
  | "ORDER_FILLED_VIA_SYNC"
  | "ORDER_FAILED"
  | "NOTIFICATION_SENT"
  | "NOTIFICATION_FAILED"
  | "POSITION_CREATED_VIA_SYNC"
  // Smart-Guard events (position management)
  | "SG_SNAPSHOT_BACKFILLED"
  | "SG_SNAPSHOT_REFRESH"
  | "SG_BE_ACTIVATED"
  | "SG_TRAIL_ACTIVATED"
  | "SG_STOP_UPDATED"
  | "SG_EXIT_TRIGGERED"
  // Smart Exit Engine events (experimental dynamic exit)
  | "SMART_EXIT_THRESHOLD_HIT"
  | "SMART_EXIT_EXECUTED"
  | "SMART_EXIT_REGIME_CHANGE"
  // Reconcile events (P1-CRITICAL)
  | "POSITION_CREATED_RECONCILE"
  | "POSITION_UPDATED_RECONCILE"
  | "POSITION_DELETED_RECONCILE"
  | "POSITION_ADOPTED"
  | "LEGACY_POSITION_PURGED"
  // Instant Position events (FillWatcher)
  | "ORDER_FILLED"
  | "ORDER_FILLED_LATE"
  | "FILL_WATCHER_STARTED"
  | "FILL_WATCHER_TIMEOUT"
  | "POSITION_PENDING_FILL"
  | "POSITION_UPDATED"
  // Spread filter events
  | "SPREAD_REJECTED"
  | "SPREAD_DATA_MISSING"
  // Exit pipeline instrumentation (D-plan)
  | "EXIT_EVAL"
  | "EXIT_TRIGGERED"
  | "EXIT_ORDER_PLACED"
  | "EXIT_ORDER_FAILED"
  | "EXIT_MIN_VOLUME_BLOCKED"
  | "BREAKEVEN_ARMED"
  | "TRAILING_UPDATED"
  | "POSITION_CLOSED_SG"
  | "TRADE_PERSIST_FAIL"
  // Entry quality & timing gates (D1/D2/MINI-B)
  | "ENTRY_QUALITY_ALLOWED"
  | "D1_ENTRY_COST"
  // Smart TimeStop events
  | "TIME_STOP_EXPIRED_DISABLED"
  | "TIME_STOP_DEFERRED"
  | "TIME_STOP_CLOSE"
  | "TIME_STOP_DUST_CLEANUP"
  | "TIME_STOP_ORPHAN_CLEANUP"
  | "TIME_STOP_LIMIT_FALLBACK"
  // Smart TimeStop V2 (DRY RUN)
  | "SMART_TIME_STOP_V2"
  // Adaptive Momentum Engine
  | "FEATURE_FLAGS_UPDATED"
  // FASE 0 HOTFIX: Exit safety events
  | "CIRCUIT_BREAKER_BLOCKED"
  | "EXIT_LOCK_BLOCKED"
  | "SAFE_SELL_SUCCESS"
  | "SAFE_SELL_FAILED"
  // FASE 7: DRY_RUN doble-venta prevenida
  | "DRY_RUN_DOUBLE_SELL_PREVENTED"
  // Capital efficiency gate + DRY_RUN sell matching audit
  | "DRY_RUN_SELL_MATCH"
  // Grid Isolated events
  | "GRID_MODE_CHANGED"
  | "GRID_RANGE_PROPOSED"
  | "GRID_RANGE_ACTIVATED"
  | "GRID_RANGE_PAUSED"
  | "GRID_RANGE_CLOSED"
  | "GRID_LEVEL_PLACED"
  | "GRID_LEVEL_PARTIAL_FILL"
  | "GRID_LEVEL_FILLED"
  | "GRID_LEVEL_CANCELLED"
  | "GRID_LEVEL_POST_ONLY_REJECTED"
  | "GRID_LEVEL_TAKER_FALLBACK"
  | "GRID_CYCLE_BUY_PLACED"
  | "GRID_CYCLE_BUY_FILLED"
  | "GRID_CYCLE_SELL_PLACED"
  | "GRID_CYCLE_SELL_FILLED"
  | "GRID_CYCLE_COMPLETED"
  | "GRID_CYCLE_STOP_LOSS_HIT"
  | "GRID_CYCLE_TRAILING_CLOSED"
  | "GRID_CYCLE_HODL_RECOVERY"
  | "GRID_CYCLE_CANCELLED"
  | "GRID_PUMP_GUARD_TRIGGERED"
  | "GRID_DUMP_GUARD_TRIGGERED"
  | "GRID_PUMP_DUMP_COOLDOWN_END"
  | "GRID_TRAILING_ACTIVATED"
  | "GRID_TRAILING_STOP_UPDATED"
  | "GRID_RECONCILIATION_OK"
  | "GRID_RECONCILIATION_MISMATCH"
  | "GRID_RECONCILIATION_BLOCKED"
  | "GRID_CAPITAL_RESERVED"
  | "GRID_CAPITAL_RELEASED"
  | "GRID_CAPITAL_VALUATION_PARTIAL"
  | "GRID_SHADOW_BALANCE_UNKNOWN"
  | "GRID_DAILY_ORDER_WARNING"
  | "GRID_DAILY_ORDER_LIMIT_HIT"
  | "GRID_CIRCUIT_BREAKER_OPENED"
  | "GRID_CIRCUIT_BREAKER_CLOSED"
  | "GRID_BACKTEST_STARTED"
  | "GRID_BACKTEST_COMPLETED"
  | "GRID_MODE_UNLOCK_REQUESTED"
  | "GRID_MODE_UNLOCK_GRANTED"
  | "GRID_MODE_UNLOCK_DENIED"
  | "GRID_SHADOW_SIMULATION"
  | "GRID_SHADOW_EXECUTION_PRICE"
  | "GRID_SHADOW_EXECUTION_POLICY_NORMALIZED"
  | "GRID_SHADOW_OPEN_CYCLE_DIAGNOSE"
  | "GRID_RECOMMENDATION_APPLIED"
  | "GRID_REVOLUTX_TICKER_FAILED"
  | "GRID_REVOLUTX_PROJECTION_BLOCKED"
  | "GRID_LEVEL_POST_ONLY_EXHAUSTED"
  | "GRID_REFERENCE_MARKET_UNAVAILABLE"
  | "GRID_LEGACY_POLICY_BLOCKED"
  | "PROVENANCE_UNKNOWN_FAIL_CLOSED";

interface LogMeta {
  [key: string]: any;
}

interface MemoryEvent {
  timestamp: string;
  level: LogLevel;
  type: EventType;
  message: string;
  meta?: LogMeta;
  env: string;
  instanceId: string;
}

const MAX_MEMORY_EVENTS = 100;

class BotLogger {
  private memoryEvents: MemoryEvent[] = [];
  private persistToDb: boolean = true;

  private formatConsoleLog(level: LogLevel, type: EventType, message: string): string {
    const timestamp = new Date().toISOString();
    const levelColor = level === "ERROR" ? "\x1b[31m" : level === "WARN" ? "\x1b[33m" : "\x1b[36m";
    const reset = "\x1b[0m";
    return `${levelColor}[${timestamp}] [${level}] [${type}]${reset} ${message}`;
  }

  private async log(level: LogLevel, type: EventType, message: string, meta?: LogMeta): Promise<void> {
    const timestamp = new Date().toISOString();
    const env = environment.envTag;
    const instanceId = environment.instanceId;
    
    console.log(this.formatConsoleLog(level, type, message));
    if (meta) {
      console.log("  Meta:", JSON.stringify(meta, null, 2));
    }

    const enrichedMeta = { ...meta, env, instanceId };
    const event: MemoryEvent = { timestamp, level, type, message, meta: enrichedMeta, env, instanceId };
    this.memoryEvents.unshift(event);
    if (this.memoryEvents.length > MAX_MEMORY_EVENTS) {
      this.memoryEvents.pop();
    }

    let insertedId: number | undefined;
    if (this.persistToDb && !isSafeProfile()) {
      try {
        const result = await db.insert(botEvents).values({
          level,
          type,
          message,
          meta: enrichedMeta ? JSON.stringify(enrichedMeta) : null,
        }).returning({ id: botEvents.id });
        insertedId = result[0]?.id;
      } catch (error) {
        console.error("[BotLogger] Error persisting event to DB:", error);
      }
    }

    try {
      eventsWs.broadcast({
        id: insertedId,
        timestamp,
        level,
        type,
        message,
        meta: enrichedMeta,
        env,
        instanceId,
      });
    } catch (error) {
      // Silently fail if WS not initialized yet
    }
  }

  async info(type: EventType, message: string, meta?: LogMeta): Promise<void> {
    await this.log("INFO", type, message, meta);
  }

  async warn(type: EventType, message: string, meta?: LogMeta): Promise<void> {
    await this.log("WARN", type, message, meta);
  }

  async error(type: EventType, message: string, meta?: LogMeta): Promise<void> {
    await this.log("ERROR", type, message, meta);
  }

  getMemoryEvents(limit: number = 50): MemoryEvent[] {
    return this.memoryEvents.slice(0, limit);
  }

  async getDbEvents(options: { 
    limit?: number; 
    from?: Date; 
    to?: Date;
    level?: string;
    type?: string;
  } = {}): Promise<BotEvent[]> {
    const { limit = 500, from, to, level, type } = options;
    try {
      let query = db.select().from(botEvents);
      
      const conditions: any[] = [];
      
      if (from) {
        conditions.push(gte(botEvents.timestamp, from));
      }
      if (to) {
        conditions.push(lte(botEvents.timestamp, to));
      }
      if (level) {
        conditions.push(eq(botEvents.level, level.toUpperCase()));
      }
      if (type) {
        conditions.push(eq(botEvents.type, type));
      }
      
      if (conditions.length > 0) {
        query = query.where(and(...conditions)) as any;
      }
      
      return await query
        .orderBy(desc(botEvents.timestamp))
        .limit(limit);
    } catch (error) {
      console.error("[BotLogger] Error fetching events from DB:", error);
      return [];
    }
  }

  async purgeOldEvents(retentionDays: number = 7): Promise<number> {
    try {
      const cutoffDate = new Date();
      cutoffDate.setDate(cutoffDate.getDate() - retentionDays);
      
      const result = await db.delete(botEvents)
        .where(lt(botEvents.timestamp, cutoffDate))
        .returning({ id: botEvents.id });
      
      const deletedCount = result.length;
      if (deletedCount > 0) {
        console.log(`[BotLogger] Purged ${deletedCount} events older than ${retentionDays} days`);
      }
      return deletedCount;
    } catch (error) {
      console.error("[BotLogger] Error purging old events:", error);
      return 0;
    }
  }

  async getEventsCount(from?: Date, to?: Date): Promise<number> {
    try {
      const conditions: any[] = [];
      if (from) conditions.push(gte(botEvents.timestamp, from));
      if (to) conditions.push(lte(botEvents.timestamp, to));
      
      let query = db.select({ count: sql<number>`count(*)` }).from(botEvents);
      if (conditions.length > 0) {
        query = query.where(and(...conditions)) as any;
      }
      
      const result = await query;
      return Number(result[0]?.count || 0);
    } catch (error) {
      console.error("[BotLogger] Error counting events:", error);
      return 0;
    }
  }

  setPersistToDb(persist: boolean): void {
    this.persistToDb = persist;
  }
}

export const botLogger = new BotLogger();
