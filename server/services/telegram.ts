import TelegramBot from "node-telegram-bot-api";
import cron from "node-cron";
import si from "systeminformation";
import { readFileSync } from "fs";
import { join } from "path";
import { storage } from "../storage";
import type { TelegramChat } from "@shared/schema";
import { environment } from "./environment";
import { botLogger } from "./botLogger";
import { ExchangeFactoryClass } from "./exchanges/ExchangeFactory";
import { db } from "../db";
import { sql } from "drizzle-orm";
import { log } from "../utils/logger";

// New modular telegram imports
import {
  TELEGRAM_COMMANDS,
  BOT_CANONICAL_NAME,
  DailyReportContext as DailyReportContextNew,
  DailyReportContextSchema,
  TradeBuyContext as TradeBuyContextNew,
  TradeBuyContextSchema,
  TradeSellContext as TradeSellContextNew,
  TradeSellContextSchema,
  validateContext,
  safeValidateContext,
  ExchangeName,
} from "./telegram/types";
import {
  telegramTemplates as newTemplates,
  buildDailyReportHTML as buildDailyReportHTMLNew,
  buildTradeBuyHTML as buildTradeBuyHTMLNew,
  buildTradeSellHTML as buildTradeSellHTMLNew,
  buildErrorAlertHTML,
  buildErrorAlertHTMLSimple,
  buildTradePendingHTML,
  buildHeader,
  escapeHtml,
  formatSpanishDate,
  formatDuration,
  type ErrorAlertContext,
  type ErrorSeverity,
  type TradeStatus,
  type SimpleTradeBuyContext,
  type SimpleTradeSellContext,
} from "./telegram/templates";
import { messageDeduplicator } from "./telegram/deduplication";

// escapeHtml, formatSpanishDate, formatDuration → imported from ./telegram/templates

// ============================================================
// BRANDING HELPER - Branding consistente para todos los mensajes
// ============================================================
function getBotBranding(): string {
  // Use unified branding: [ENV] 🤖 CHESTER BOT 🇪🇸
  return `[${environment.envTag}] 🤖 <b>${BOT_CANONICAL_NAME}</b> 🇪🇸`;
}

// ============================================================
// PANEL URL FOOTER - Añade enlace al panel en cada mensaje
// ============================================================
function normalizePanelUrl(url?: string): string | null {
  if (!url || typeof url !== 'string') return null;
  try {
    // Ensure URL has protocol
    if (!url.startsWith('http://') && !url.startsWith('https://')) {
      url = 'https://' + url;
    }
    const parsed = new URL(url);
    return parsed.toString();
  } catch {
    return null;
  }
}

function buildPanelUrlFooter(): string {
  const url = normalizePanelUrl(environment.panelUrl);
  if (!url) {
    return '\n📋 Panel no configurado';
  }
  
  // Build clickable HTML link + fallback plain text
  const clickableLink = `<a href="${url}">🔗 Ver Panel</a>`;
  const fallbackText = `Panel: ${url}`;
  
  return `\n${clickableLink}\n<i>${fallbackText}</i>`;
}

// ============================================================
// SINGLE POLLER GUARD - Previene conflictos 409
// ============================================================
class SinglePollerGuard {
  private static instance: SinglePollerGuard;
  private lockKey: string;
  private pollingActive = false;
  private lastErrorTime = 0;
  private backoffMs = 2000;
  private maxBackoffMs = 60000;
  private errorRateLimitMs = 30000;

  private constructor() {
    // Key única por entorno + token para evitar colisiones
    const tokenHash = environment.botDisplayName?.slice(0, 8) || 'unknown';
    this.lockKey = `telegram_poller_${environment.envTag}_${tokenHash}`;
  }

  static getInstance(): SinglePollerGuard {
    if (!SinglePollerGuard.instance) {
      SinglePollerGuard.instance = new SinglePollerGuard();
    }
    return SinglePollerGuard.instance;
  }

  private hashString(str: string): number {
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
      const char = str.charCodeAt(i);
      hash = ((hash << 5) - hash) + char;
      hash = hash & hash; // Convert to 32-bit integer
    }
    return Math.abs(hash);
  }

  async tryAcquireLock(): Promise<boolean> {
    try {
      // Convertir string lockKey a hash numérico para pg_advisory_lock
      const lockHash = this.hashString(this.lockKey);
      
      // Intentar adquirir advisory lock de PostgreSQL
      const result = await db.execute(sql`SELECT pg_try_advisory_lock(${lockHash}) as acquired`);
      const acquired = result.rows[0]?.acquired;
      
      if (acquired) {
        this.pollingActive = true;
        console.log(`[SinglePollerGuard] ✅ Lock acquired for ${this.lockKey}`);
        await botLogger.info("TELEGRAM_POLLING_STARTED" as any, "Single poller lock acquired", {
          instanceId: environment.instanceId,
          envTag: environment.envTag,
          lockKey: this.lockKey
        });
        return true;
      } else {
        console.log(`[SinglePollerGuard] ❌ Lock denied for ${this.lockKey} - another instance is polling`);
        await botLogger.info("TELEGRAM_POLLING_LOCKED" as any, "Another instance is polling", {
          instanceId: environment.instanceId,
          envTag: environment.envTag,
          lockKey: this.lockKey
        });
        return false;
      }
    } catch (error) {
      console.error(`[SinglePollerGuard] Error acquiring lock:`, error);
      return false;
    }
  }

  async releaseLock(): Promise<void> {
    try {
      const lockHash = this.hashString(this.lockKey);
      await db.execute(sql`SELECT pg_advisory_unlock(${lockHash})`);
      this.pollingActive = false;
      console.log(`[SinglePollerGuard] 🔓 Lock released for ${this.lockKey}`);
      await botLogger.info("TELEGRAM_POLLING_STOPPED" as any, "Single poller lock released", {
        instanceId: environment.instanceId,
        envTag: environment.envTag,
        lockKey: this.lockKey
      });
    } catch (error) {
      console.error(`[SinglePollerGuard] Error releasing lock:`, error);
    }
  }

  async handle409Conflict(error: Error): Promise<void> {
    const now = Date.now();
    
    // Rate limit para evitar spam de logs
    if (now - this.lastErrorTime < this.errorRateLimitMs) {
      return;
    }
    this.lastErrorTime = now;

    console.error(`[SinglePollerGuard] 🔴 409 Conflict detected:`, error.message);
    await botLogger.error("TELEGRAM_POLLING_409_CONFLICT" as any, "409 Conflict - another poller detected", {
      instanceId: environment.instanceId,
      envTag: environment.envTag,
      lockKey: this.lockKey,
      error: error.message
    });

    // Liberar lock si lo tenemos
    if (this.pollingActive) {
      await this.releaseLock();
    }

    // Iniciar backoff exponencial
    await this.startBackoffRetry();
  }

  private async startBackoffRetry(): Promise<void> {
    let currentBackoff = this.backoffMs;
    
    while (currentBackoff <= this.maxBackoffMs) {
      console.log(`[SinglePollerGuard] ⏳ Retrying in ${currentBackoff}ms...`);
      
      await new Promise(resolve => setTimeout(resolve, currentBackoff));
      
      if (await this.tryAcquireLock()) {
        console.log(`[SinglePollerGuard] ✅ Successfully re-acquired lock after backoff`);
        return;
      }
      
      currentBackoff = Math.min(currentBackoff * 2, this.maxBackoffMs);
    }
    
    console.log(`[SinglePollerGuard] ⚠️ Max backoff reached, switching to send-only mode`);
    await botLogger.error("TELEGRAM_POLLING_MAX_BACKOFF" as any, "Max backoff reached, switching to send-only", {
      instanceId: environment.instanceId,
      envTag: environment.envTag,
      lockKey: this.lockKey,
      maxBackoffMs: this.maxBackoffMs
    });
  }

  isActive(): boolean {
    return this.pollingActive;
  }
}

// ============================================================
// TELEGRAM MESSAGE TEMPLATES (HTML format)
// ============================================================

interface BotStartedContext {
  env: string;
  strategy: string;
  risk: string;
  pairs: string[];
  balanceUsd: string;
  mode: string;
  positionCount: number;
  routerEnabled?: boolean;
}

function buildBotStartedHTML(ctx: BotStartedContext): string {
  const routerStatus = ctx.routerEnabled ? "ACTIVO" : "INACTIVO";
  return [
    getBotBranding(),
    `━━━━━━━━━━━━━━━━━━━`,
    `✅ <b>Bot Iniciado</b>`,
    ``,
    `🤖 <b>Configuración:</b>`,
    `   • Entorno: <code>${escapeHtml(ctx.env)}</code>`,
    `   • Estrategia: <code>${escapeHtml(ctx.strategy)}</code>`,
    `   • Riesgo: <code>${escapeHtml(ctx.risk)}</code>`,
    `   • Modo: <code>${escapeHtml(ctx.mode)}</code>`,
    `   • Router: <code>${routerStatus}</code>`,
    ``,
    `💰 <b>Balance inicial:</b> <code>$${escapeHtml(ctx.balanceUsd)}</code>`,
    `📊 <b>Pares activos:</b> <code>${ctx.pairs.join(", ")}</code>`,
    `📈 <b>Posiciones:</b> <code>${ctx.positionCount}</code>`,
    ``,
    `📅 ${formatSpanishDate()}`,
    `━━━━━━━━━━━━━━━━━━━`,
    buildPanelUrlFooter()
  ].join("\n");
}

interface HeartbeatContext {
  env: string;
  cpu: string;
  mem: string;
  disk: string;
  uptime: string;
  krakenOk: boolean;
  telegramOk: boolean;
  dbOk: boolean;
  ts: string;
}

function buildHeartbeatHTML(ctx: HeartbeatContext): string {
  return [
    `🤖 <b>${environment.envTag} ${environment.botDisplayName}</b> 🇪🇸`,
    `━━━━━━━━━━━━━━━━━━━`,
    `✅ <b>Sistema operativo 24x7</b>`,
    `Verificación automática de funcionamiento`,
    ``,
    `📊 <b>Recursos del sistema:</b>`,
    `   • CPU: <code>${escapeHtml(ctx.cpu)}</code>`,
    `   • Memoria: <code>${escapeHtml(ctx.mem)}</code>`,
    `   • Disco: <code>${escapeHtml(ctx.disk)}</code>`,
    `   • Uptime: <code>${escapeHtml(ctx.uptime)}</code>`,
    ``,
    `🔌 <b>Conexiones:</b>`,
    `   ${ctx.krakenOk ? "✅" : "❌"} Kraken`,
    `   ${ctx.telegramOk ? "✅" : "❌"} Telegram`,
    `   ${ctx.dbOk ? "✅" : "❌"} Base de datos`,
    ``,
    `📅 ${formatSpanishDate(ctx.ts)}`,
    `━━━━━━━━━━━━━━━━━━━`,
    buildPanelUrlFooter()
  ].join("\n");
}

interface DailyReportContext {
  env: string;
  cpu: string;
  mem: string;
  disk: string;
  uptime: string;
  krakenOk: boolean;
  telegramOk: boolean;
  dbOk: boolean;
  dryRun: boolean;
  mode: string;
  strategy: string;
  pairs: string;
  positionCount: number;
  exposureUsd: string;
  ts: Date | string;
}

function buildDailyReportHTML(ctx: DailyReportContext): string {
  return [
    getBotBranding(),
    `━━━━━━━━━━━━━━━━━━━`,
    `📋 <b>REPORTE DIARIO (14:00)</b>`,
    ``,
    `🔌 <b>Estado de conexiones:</b>`,
    `   ${ctx.krakenOk ? "✅" : "❌"} Kraken`,
    `   ${ctx.dbOk ? "✅" : "❌"} Base de datos`,
    `   ${ctx.telegramOk ? "✅" : "❌"} Telegram`,
    ``,
    `📊 <b>Recursos del sistema:</b>`,
    `   • CPU: <code>${escapeHtml(ctx.cpu)}</code>`,
    `   • Memoria: <code>${escapeHtml(ctx.mem)}</code>`,
    `   • Disco: <code>${escapeHtml(ctx.disk)}</code>`,
    `   • Uptime: <code>${escapeHtml(ctx.uptime)}</code>`,
    ``,
    `🤖 <b>Estado del bot:</b>`,
    `   • Entorno: <code>${escapeHtml(ctx.env)}</code>`,
    `   • DRY_RUN: <code>${ctx.dryRun ? "SÍ" : "NO"}</code>`,
    `   • Modo: <code>${escapeHtml(ctx.mode)}</code>`,
    `   • Estrategia: <code>${escapeHtml(ctx.strategy)}</code>`,
    `   • Pares: <code>${escapeHtml(ctx.pairs)}</code>`,
    ``,
    `💰 <b>Portfolio:</b>`,
    `   • Posiciones: <code>${ctx.positionCount}</code>`,
    `   • Exposición: <code>$${escapeHtml(ctx.exposureUsd)}</code>`,
    ``,
    `📅 ${formatSpanishDate(ctx.ts)}`,
    `━━━━━━━━━━━━━━━━━━━`,
    buildPanelUrlFooter()
  ].join("\n");
}

interface TradeBuyContext {
  env: string;
  pair: string;
  amount: string;
  price: string;
  total: string;
  orderId: string;
  strategyLabel: string;
  confPct: string;
  reason: string;
  signalsSummary?: string;
  mode: string;
  regime?: string;
  regimeReason?: string;
  routerStrategy?: string;
}

function buildTradeBuyHTML(ctx: TradeBuyContext): string {
  const lines = [
    getBotBranding(),
    `━━━━━━━━━━━━━━━━━━━`,
    `🟢 <b>SEÑAL: COMPRAR ${escapeHtml(ctx.pair)}</b> 🟢`,
    ``,
    `💵 <b>Precio:</b> <code>$${escapeHtml(ctx.price)}</code>`,
    `📦 <b>Cantidad:</b> <code>${escapeHtml(ctx.amount)}</code>`,
    `💰 <b>Total:</b> <code>$${escapeHtml(ctx.total)}</code>`,
    ``
  ];
  
  if (ctx.signalsSummary) {
    lines.push(
      `📊 <b>Indicadores Técnicos:</b>`,
      `${escapeHtml(ctx.signalsSummary)}`,
      ``
    );
  }
  
  if (ctx.regime) {
    lines.push(`🧭 <b>Régimen:</b> <code>${escapeHtml(ctx.regime)}</code>`);
  }

  if (ctx.regimeReason) {
    lines.push(`📝 <b>Razón del Régimen:</b> <code>${escapeHtml(ctx.regimeReason)}</code>`);
  }

  if (ctx.routerStrategy) {
    lines.push(`🔀 <b>Estrategia Router:</b> <code>${escapeHtml(ctx.routerStrategy)}</code>`);
  }
  
  lines.push(
    `📅 ${formatSpanishDate()}`,
    `━━━━━━━━━━━━━━━━━━━`,
    buildPanelUrlFooter()
  );
  
  return lines.join("\n");
}

interface TradeSellContext {
  env: string;
  pair: string;
  amount: string;
  price: string;
  total: string;
  orderId: string;
  exitType: string;
  trigger?: string;
  pnlUsd: number | null;
  pnlPct: number | null;
  feeUsd?: number | null;
  strategyLabel: string;
  confPct: string;
  reason: string;
  mode: string;
  openedAt?: string | Date | null;
}

function buildTradeSellHTML(ctx: TradeSellContext): string {
  const pnlSign = (ctx.pnlUsd !== null && ctx.pnlUsd >= 0) ? "+" : "";
  const pnlEmoji = (ctx.pnlUsd !== null && ctx.pnlUsd >= 0) ? "📈" : "📉";
  const pnlUsdTxt = (ctx.pnlUsd === null || ctx.pnlUsd === undefined)
    ? "N/A"
    : `${pnlSign}$${ctx.pnlUsd.toFixed(2)}`;
  const pnlPctTxt = (ctx.pnlPct !== null && ctx.pnlPct !== undefined)
    ? `${pnlSign}${ctx.pnlPct.toFixed(2)}%`
    : "";
  const feeTxt = (ctx.feeUsd === null || ctx.feeUsd === undefined) ? "N/A" : `$${ctx.feeUsd.toFixed(2)}`;
  const durationTxt = formatDuration(ctx.openedAt);

  const lines = [
    `🤖 <b>KRAKEN BOT</b> 🇪🇸`,
    `━━━━━━━━━━━━━━━━━━━`,
    `🔴 <b>SEÑAL: VENDER ${escapeHtml(ctx.pair)}</b> 🔴`,
    ``,
    `💵 <b>Precio:</b> <code>$${escapeHtml(ctx.price)}</code>`,
    `📦 <b>Cantidad:</b> <code>${escapeHtml(ctx.amount)}</code>`,
    `💰 <b>Total:</b> <code>$${escapeHtml(ctx.total)}</code>`,
    `⏱️ <b>Duración:</b> <code>${escapeHtml(durationTxt)}</code>`,
    ``,
    `${pnlEmoji} <b>Resultado:</b>`,
    `   • PnL: <code>${escapeHtml(pnlUsdTxt)}</code> ${pnlPctTxt ? `(<code>${escapeHtml(pnlPctTxt)}</code>)` : ""}`,
    `   • Fee: <code>${escapeHtml(feeTxt)}</code>`,
    ``,
    `🛡️ <b>Tipo de salida:</b> <code>${escapeHtml(ctx.exitType)}</code>`
  ];
  
  if (ctx.trigger) {
    lines.push(`⚡ <b>Trigger:</b> <code>${escapeHtml(ctx.trigger)}</code>`);
  }
  
  lines.push(
    ``,
    `🧠 <b>Estrategia:</b> ${escapeHtml(ctx.strategyLabel)}`,
    `📈 <b>Confianza:</b> <code>${escapeHtml(ctx.confPct)}%</code>`,
    ``,
    `⚙️ <b>Modo:</b> <code>${escapeHtml(ctx.mode)}</code>`,
    `🔗 <b>ID:</b> <code>${escapeHtml(ctx.orderId)}</code>`,
    ``,
    `📅 ${formatSpanishDate()}`,
    `━━━━━━━━━━━━━━━━━━━`,
    buildPanelUrlFooter()
  );
  return lines.join("\n");
}

interface OrphanSellContext {
  env: string;
  assetOrPair: string;
  amount: string;
  price: string;
  total: string;
  orderId: string;
  reasonCode: string;
}

interface SignalContext {
  side: "BUY" | "SELL";
  symbol: string;
  price: string;
  investPct?: string;
  rsi?: string;
  macd?: string;
  adx?: string;
  stoch?: string;
  bb?: string;
  ema?: string;
  sma?: string;
  volume?: string;
  timeframe?: string;
  regime?: string;
  regimeReason?: string;
  routerStrategy?: string;
  signalsSummary?: string;
  ts?: number;  // Agregar propiedad ts que falta
}

function buildSignalHTML(ctx: SignalContext): string {
  const sideEmoji = ctx.side === "BUY" ? "🟢" : "🔴";
  const sideText = ctx.side === "BUY" ? "COMPRAR" : "VENDER";
  const lines = [
    `🤖 <b>KRAKEN BOT</b> 🇪🇸`,
    `━━━━━━━━━━━━━━━━━━━`,
    `${sideEmoji} <b>SEÑAL: ${sideText} ${escapeHtml(ctx.symbol)}</b> ${sideEmoji}`,
    ``,
    `💵 <b>Precio:</b> <code>${escapeHtml(ctx.price)} USDT</code>`
  ];
  
  if (ctx.investPct) {
    lines.push(`💰 <b>Inversión recomendada:</b> <code>${escapeHtml(ctx.investPct)}%</code>`);
  }
  
  if (ctx.rsi || ctx.macd || ctx.adx) {
    lines.push(``, `📊 <b>Indicadores Técnicos:</b>`);
    if (ctx.rsi) lines.push(`   • RSI: <code>${escapeHtml(ctx.rsi)}</code>`);
    if (ctx.macd) lines.push(`   • MACD: <code>${escapeHtml(ctx.macd)}</code>`);
    if (ctx.adx) lines.push(`   • ADX: <code>${escapeHtml(ctx.adx)}</code>`);
  }
  
  if (ctx.regime) {
    lines.push(``, `🧭 <b>Régimen de mercado:</b> <code>${escapeHtml(ctx.regime)}</code>`);
  }
  
  lines.push(
    ``,
    `📅 ${formatSpanishDate(ctx.ts)}`,
    `━━━━━━━━━━━━━━━━━━━`,
    buildPanelUrlFooter()
  );
  return lines.join("\n");
}

// ============================================================
// ENTRY INTENT TEMPLATE - Mensaje "Entraría con $X porque..."
// ============================================================
interface EntryIntentContext {
  pair: string;
  amountUsd: string;
  price: string;
  strategyLabel: string;
  signalReason: string;
  confidence: number;
  regime?: string;
  regimeReason?: string;
  requiredSignals?: number;
  currentSignals?: number;
}

function buildEntryIntentHTML(ctx: EntryIntentContext): string {
  const lines = [
    `🤖 <b>KRAKEN BOT</b> 🇪🇸`,
    `━━━━━━━━━━━━━━━━━━━`,
    `💡 <b>INTENCIÓN DE ENTRADA</b> 💡`,
    ``,
    `📊 <b>Par:</b> <code>${escapeHtml(ctx.pair)}</code>`,
    `💵 <b>Entraría con:</b> <code>$${escapeHtml(ctx.amountUsd)}</code>`,
    `📈 <b>Precio:</b> <code>$${escapeHtml(ctx.price)}</code>`,
    ``,
    `🧠 <b>Estrategia:</b> <code>${escapeHtml(ctx.strategyLabel)}</code>`,
    `📈 <b>Confianza:</b> <code>${ctx.confidence.toFixed(0)}%</code>`,
  ];

  if (ctx.currentSignals !== undefined && ctx.requiredSignals !== undefined) {
    lines.push(`📊 <b>Señales:</b> <code>${ctx.currentSignals}/${ctx.requiredSignals}</code>`);
  }

  if (ctx.regime) {
    lines.push(`🧭 <b>Régimen:</b> <code>${escapeHtml(ctx.regime)}</code>`);
    if (ctx.regimeReason) {
      lines.push(`   ↳ ${escapeHtml(ctx.regimeReason)}`);
    }
  }

  lines.push(
    ``,
    `💬 <b>Motivo:</b>`,
    `<i>${escapeHtml(ctx.signalReason.substring(0, 300))}</i>`,
    ``,
    `📅 ${formatSpanishDate()}`,
    `━━━━━━━━━━━━━━━━━━━`,
    buildPanelUrlFooter()
  );
  return lines.join("\n");
}

// Export templates and utilities for use in tradingEngine
export const telegramTemplates = {
  escapeHtml,
  formatDuration,
  buildBotStartedHTML,
  buildHeartbeatHTML,
  buildDailyReportHTML,
  buildTradeBuyHTML,
  buildTradeSellHTML,
  buildSignalHTML,
  buildEntryIntentHTML,
};

interface TelegramConfig {
  token: string;
  chatId: string;
}

type AlertType = "trades" | "errors" | "system" | "balance" | "status" | "heartbeat" | "strategy" | "fisco";

type AlertSubtype = 
  | "trade_buy" | "trade_sell" | "trade_breakeven" | "trade_trailing" 
  | "trade_stoploss" | "trade_takeprofit" | "trade_timestop" | "trade_daily_pnl"
  | "trade_pending" | "trade_filled" | "trade_spread_rejected"
  | "strategy_regime_change" | "strategy_router_transition"
  | "system_bot_started" | "system_bot_paused" | "daily_report"
  | "error_critical" | "error_api" | "error_nonce"
  | "balance_exposure"
  | "heartbeat_periodic"
  | "smart_exit_threshold" | "smart_exit_executed" | "smart_exit_regime" | "smart_exit_suppressed"
  | "fisco_sync_daily" | "fisco_sync_manual" | "fisco_report_generated" | "fisco_error_sync"
  | "entry_intent"
  | "system_market_data_degraded_on" | "system_market_data_degraded_off" | "trade_entry_blocked_degraded";

type EngineController = {
  start: () => Promise<void>;
  stop: () => Promise<void>;
  isActive: () => boolean;
  getBalance?: () => Promise<Record<string, string>>;
  getOpenPositions?: () => Map<string, { 
    pair?: string;
    amount: number; 
    entryPrice: number;
    openedAt?: Date | string | null;
    sgBreakEvenActivated?: boolean;
    sgTrailingActivated?: boolean;
  }>;
};

export class TelegramService {
  private bot: TelegramBot | null = null;
  private chatId: string = "";
  private engineController: EngineController | null = null;
  private startTime: Date = new Date();
  private heartbeatInterval: NodeJS.Timeout | null = null;
  private dailyReportJob: ReturnType<typeof cron.schedule> | null = null;
  private lastDailyReportDate: string = "";
  
  // Entry Intent dedupe cache: key = "pair:signal:candleBucket" -> timestamp
  private entryIntentCache: Map<string, number> = new Map();
  private readonly ENTRY_INTENT_DEDUPE_MS = 15 * 60 * 1000; // 15 minutos (una vela)
  
  // Cooldown cache: key = "eventType:pair?" -> lastSentTimestamp
  private cooldownCache: Map<string, number> = new Map();

  setEngineController(controller: EngineController) {
    this.engineController = controller;
  }

  initialize(config: TelegramConfig) {
    if (this.bot) {
      try {
        this.bot.stopPolling();
        this.bot.removeAllListeners();
      } catch (e) {}
    }
    
    // Activar polling solo en Docker (NAS) - detectamos por variable de entorno
    const isDocker = process.env.DOCKER_ENV === 'true' || process.env.NODE_ENV === 'production';
    const enablePolling = isDocker;
    
    console.log(`[telegram] Inicializando bot - Polling: ${enablePolling ? 'ACTIVADO (Docker/NAS)' : 'DESACTIVADO (Replit)'}`);
    
    // Usar Single Poller Guard si el polling está habilitado
    if (enablePolling) {
      const guard = SinglePollerGuard.getInstance();
      guard.tryAcquireLock().then(canPoll => {
        if (canPoll) {
          this.bot = new TelegramBot(config.token, { polling: true });
          this.attachBotErrorGuard();
          this.chatId = config.chatId;
          this.setupCommands();
        } else {
          // Modo send-only
          this.bot = new TelegramBot(config.token, { polling: false });
          this.attachBotErrorGuard();
          this.chatId = config.chatId;
          this.setupCommands();
          console.log('[telegram] Bot iniciado en modo send-only (otra instancia está haciendo polling)');
        }
      }).catch(err => {
        // Fallo controlado: sin lock ni polling, nunca excepción no manejada.
        console.error('[telegram] tryAcquireLock falló — modo send-only:', err?.message || err);
        this.bot = new TelegramBot(config.token, { polling: false });
        this.attachBotErrorGuard();
        this.chatId = config.chatId;
        this.setupCommands();
      });
    } else {
      this.bot = new TelegramBot(config.token, { polling: false });
      this.attachBotErrorGuard();
      this.chatId = config.chatId;
      this.setupCommands();
    }
  }

  /**
   * Guarda del evento 'error' del bot (FatalError de polling — offset infinite
   * loop en node-telegram-bot-api emite 'error', no 'polling_error'). Sin
   * handler, EventEmitter lanza y tumba el proceso. Fallo controlado:
   * detiene polling y marca el servicio degradado, sin crash ni reintentos.
   */
  private attachBotErrorGuard(): void {
    if (!this.bot) return;
    this.bot.on("error", (err: any) => {
      console.error(`[telegram] bot 'error' event contenido (sin crash): ${err?.code || ""} ${err?.message || err}`);
      try { (this.bot as any)?.stopPolling?.(); } catch {}
      this.bot = null; // isInitialized() pasa a false → degradado explícito
    });
    // Hook QA determinista (orden 7992700121 §A.3): emite un 'error' sintético
    // para ensayar el fallo controlado sin sockets ni secretos reales.
    if (process.env.NEXA_QA_TELEGRAM_FAULT === "1") {
      const bot = this.bot;
      setTimeout(() => bot.emit("error", new Error("qa_synthetic_fatal")), 800).unref();
    }
  }

  private setupCommands() {
    if (!this.bot) return;

    // Command authorization guard — wraps handler with chat authorization check
    const guard = async (chatId: number, command: string, handler: () => Promise<void>): Promise<void> => {
      const startTime = Date.now();
      try {
        const { telegramNotificationCenter } = await import("./TelegramNotificationCenter");
        const auth = await telegramNotificationCenter.authorizeCommand(String(chatId), command);
        if (!auth.authorized) {
          const reason = auth.definition ? `permission:${auth.permission}` : "unknown_command";
          await this.bot!.sendMessage(chatId, `⛔ No autorizado para ejecutar ${command}.`, { parse_mode: "HTML" });
          await telegramNotificationCenter.logCommand({
            chatId: String(chatId),
            command,
            status: "unauthorized",
            isAuthorized: false,
            permissionLevel: auth.permission || undefined,
            errorMessage: reason,
          });
          return;
        }
        await handler();
        const elapsed = Date.now() - startTime;
        await telegramNotificationCenter.logCommand({
          chatId: String(chatId),
          command,
          status: "executed",
          isAuthorized: true,
          permissionLevel: auth.permission || undefined,
          executionTimeMs: elapsed,
        });
      } catch (err: any) {
        const { telegramNotificationCenter } = await import("./TelegramNotificationCenter");
        await telegramNotificationCenter.logCommand({
          chatId: String(chatId),
          command,
          status: "failed",
          isAuthorized: true,
          errorMessage: err?.message || String(err),
        });
        console.error(`[telegram] Command ${command} failed:`, err);
      }
    };

    this.bot.onText(/\/estado/, async (msg) => {
      await guard(msg.chat.id, "/estado", () => this.handleEstado(msg.chat.id));
    });

    this.bot.onText(/\/pausar/, async (msg) => {
      await guard(msg.chat.id, "/pausar", () => this.handlePausar(msg.chat.id));
    });

    this.bot.onText(/\/reanudar/, async (msg) => {
      await guard(msg.chat.id, "/reanudar", () => this.handleReanudar(msg.chat.id));
    });

    this.bot.onText(/\/ultimas/, async (msg) => {
      await guard(msg.chat.id, "/ultimas", () => this.handleUltimas(msg.chat.id));
    });

    this.bot.onText(/\/ayuda/, async (msg) => {
      await guard(msg.chat.id, "/ayuda", () => this.handleAyuda(msg.chat.id));
    });

    this.bot.onText(/\/balance/, async (msg) => {
      await guard(msg.chat.id, "/balance", () => this.handleBalance(msg.chat.id));
    });

    this.bot.onText(/\/config/, async (msg) => {
      await guard(msg.chat.id, "/config", () => this.handleConfig(msg.chat.id));
    });

    this.bot.onText(/\/exposicion/, async (msg) => {
      await guard(msg.chat.id, "/exposicion", () => this.handleExposicion(msg.chat.id));
    });

    this.bot.onText(/\/uptime/, async (msg) => {
      await guard(msg.chat.id, "/uptime", () => this.handleUptime(msg.chat.id));
    });

    this.bot.onText(/\/menu/, async (msg) => {
      await guard(msg.chat.id, "/menu", () => this.handleMenu(msg.chat.id));
    });

    this.bot.onText(/\/channels/, async (msg) => {
      await guard(msg.chat.id, "/channels", () => this.handleChannels(msg.chat.id));
    });

    this.bot.onText(/\/balance(.*)/, async (msg, match) => {
      const args = match?.[1]?.trim().split(/\s+/) || [];
      await guard(msg.chat.id, "/balance", () => this.handleBalance(msg.chat.id, args));
    });

    this.bot.onText(/\/cartera/, async (msg) => {
      await guard(msg.chat.id, "/cartera", () => this.handleCartera(msg.chat.id));
    });

    this.bot.onText(/\/ultimas(.*)/, async (msg, match) => {
      const args = match?.[1]?.trim().split(/\s+/) || [];
      await guard(msg.chat.id, "/ultimas", () => this.handleUltimas(msg.chat.id, args));
    });

    this.bot.onText(/\/logs(.*)/, async (msg, match) => {
      const args = match?.[1]?.trim().split(/\s+/) || [];
      await guard(msg.chat.id, "/logs", () => this.handleLogs(msg.chat.id, args));
    });

    this.bot.onText(/\/log\s+(\d+)/, async (msg, match) => {
      await guard(msg.chat.id, "/logs", () => this.handleLogDetail(msg.chat.id, match?.[1]));
    });

    // Posiciones command
    this.bot.onText(/\/posiciones/, async (msg) => {
      await guard(msg.chat.id, "/posiciones", () => this.handlePosiciones(msg.chat.id));
    });

    // Ganancias command
    this.bot.onText(/\/ganancias/, async (msg) => {
      await guard(msg.chat.id, "/ganancias", () => this.handleGanancias(msg.chat.id));
    });

    // Admin command: refresh Telegram commands menu
    this.bot.onText(/\/refresh_commands/, async (msg) => {
      await guard(msg.chat.id, "/refresh_commands", () => this.handleRefreshCommands(msg.chat.id));
    });

    // FISCO command: generate and send fiscal report
    this.bot.onText(/\/informe_fiscal/, async (msg) => {
      await guard(msg.chat.id, "/informe_fiscal", () => this.handleInformeFiscal(msg.chat.id));
    });

    // FISCO command aliases
    this.bot.onText(/\/fiscal/, async (msg) => {
      await guard(msg.chat.id, "/fiscal", () => this.handleInformeFiscal(msg.chat.id));
    });

    this.bot.onText(/\/reporte/, async (msg) => {
      await guard(msg.chat.id, "/reporte", () => this.handleInformeFiscal(msg.chat.id));
    });

    this.bot.onText(/\/impuestos/, async (msg) => {
      await guard(msg.chat.id, "/impuestos", () => this.handleInformeFiscal(msg.chat.id));
    });

    // ── FASE I: Nuevos comandos (catálogo rehecho) ──────────────
    // Alias directos a handlers existentes
    this.bot.onText(/\/status\b/, async (msg) => {
      await guard(msg.chat.id, "/status", () => this.handleEstado(msg.chat.id));
    });
    this.bot.onText(/\/help\b/, async (msg) => {
      await guard(msg.chat.id, "/help", () => this.handleAyuda(msg.chat.id));
    });
    this.bot.onText(/\/last_alerts\b/, async (msg) => {
      await guard(msg.chat.id, "/last_alerts", () => this.handleUltimas(msg.chat.id));
    });
    this.bot.onText(/\/pause_bot\b/, async (msg) => {
      await guard(msg.chat.id, "/pause_bot", () => this.handlePausar(msg.chat.id));
    });
    this.bot.onText(/\/resume_bot\b/, async (msg) => {
      await guard(msg.chat.id, "/resume_bot", () => this.handleReanudar(msg.chat.id));
    });

    // Nuevos handlers ligeros
    this.bot.onText(/\/telegram_status\b/, async (msg) => {
      await guard(msg.chat.id, "/telegram_status", () => this.handleTelegramStatus(msg.chat.id));
    });
    this.bot.onText(/\/commands\b/, async (msg) => {
      await guard(msg.chat.id, "/commands", () => this.handleCommandsCatalog(msg.chat.id));
    });
    this.bot.onText(/\/health\b/, async (msg) => {
      await guard(msg.chat.id, "/health", () => this.handleHealthCommand(msg.chat.id));
    });
    this.bot.onText(/\/version\b/, async (msg) => {
      await guard(msg.chat.id, "/version", () => this.handleVersionCommand(msg.chat.id));
    });
    this.bot.onText(/\/audit\b/, async (msg) => {
      await guard(msg.chat.id, "/audit", () => this.handleAuditCommand(msg.chat.id));
    });

    // Comandos con implementación pendiente (registrados en catálogo, responden sin fallar)
    const pendingCommands = [
      "/spot_status", "/spot_positions", "/spot_dryrun_status",
      "/idca_status", "/idca_cycles", "/idca_active", "/idca_summary",
      "/grid_status", "/grid_observer", "/grid_cycles", "/grid_proposals",
      "/fisco_status", "/errors",
      "/spot_pause", "/spot_resume", "/idca_pause", "/idca_resume",
      "/grid_pause", "/grid_resume", "/telegram_mute", "/telegram_unmute",
    ];
    for (const cmd of pendingCommands) {
      const escaped = cmd.replace("/", "\\/");
      this.bot.onText(new RegExp(`${escaped}\\b`), async (msg) => {
        await guard(msg.chat.id, cmd, () => this.handlePendingCommand(msg.chat.id, cmd));
      });
    }

    // Callback query handler for inline buttons
    this.bot.on("callback_query", async (query) => {
      if (!query.data || !query.message) return;
      await this.handleCallbackQuery(query);
    });

    this.bot.on("polling_error", async (error) => {
      console.error("Telegram polling error:", error.message);
      
      // Si es un error 409, usar el Single Poller Guard
      if (error.message.includes('409') || error.message.includes('conflict')) {
        const guard = SinglePollerGuard.getInstance();
        await guard.handle409Conflict(error);
      }
    });

    // Register commands with Telegram on startup
    this.registerCommandsWithTelegram();
  }

  /**
   * Register commands with Telegram's setMyCommands API
   * This populates the command menu in Telegram clients
   */
  private async registerCommandsWithTelegram(): Promise<void> {
    if (!this.bot) return;
    
    try {
      const { telegramNotificationCenter } = await import("./TelegramNotificationCenter");
      const allDefs = telegramNotificationCenter.getCommandDefinitions();
      // Only register non-deprecated commands with Telegram's command menu
      const commands = allDefs
        .filter(c => !c.deprecated)
        .map(c => ({
          command: c.name.replace("/", ""),
          description: c.description,
        }));
      
      await this.bot.setMyCommands(commands);
      console.log(`[telegram] ✅ Registered ${commands.length} commands with Telegram`);
    } catch (error) {
      console.error("[telegram] ❌ Failed to register commands:", error);
    }
  }

  /**
   * Handler for /refresh_commands (admin only)
   */
  private async handleRefreshCommands(chatId: number): Promise<void> {
    try {
      await this.registerCommandsWithTelegram();
      
      const { telegramNotificationCenter } = await import("./TelegramNotificationCenter");
      const allDefs = telegramNotificationCenter.getCommandDefinitions();
      const activeDefs = allDefs.filter(c => !c.deprecated);
      const commandList = activeDefs
        .map(c => `${c.name} - ${c.description}`)
        .join("\n");
      
      const message = [
        getBotBranding(),
        `━━━━━━━━━━━━━━━━━━━`,
        `✅ <b>Comandos actualizados</b>`,
        ``,
        `<b>Comandos registrados (${activeDefs.length}):</b>`,
        `<pre>${escapeHtml(commandList)}</pre>`,
        ``,
        `<i>El menú de comandos de Telegram ha sido actualizado.</i>`,
        `📅 ${formatSpanishDate()}`,
      ].join("\n");
      
      await this.bot?.sendMessage(chatId, message, { parse_mode: "HTML" });
    } catch (error: any) {
      await this.bot?.sendMessage(chatId, `❌ Error actualizando comandos: ${escapeHtml(error.message)}`);
    }
  }

  // FASE I: Nuevos handlers ligeros
  private async handleTelegramStatus(chatId: number) {
    try {
      const { telegramNotificationCenter } = await import("./TelegramNotificationCenter");
      const config = await telegramNotificationCenter.getGlobalConfig();
      const chats = await storage.getActiveTelegramChats();
      const message = [
        getBotBranding(),
        `━━━━━━━━━━━━━━━━━━━`,
        `📡 <b>Estado Telegram</b>`,
        ``,
        `Kill switch global: ${config?.telegramGlobalEnabled ? "✅ ON" : "🔴 OFF"}`,
        `Modo silencioso: ${config?.telegramSilentMode ? "🔇 ON" : "🔊 OFF"}`,
        `Severidad mínima: ${config?.telegramMinSeverity || "LOW"}`,
        `Canales activos: ${chats.length}`,
        `Entorno: ${config?.telegramEnvironmentLabel || "unknown"}`,
      ].join("\n");
      await this.bot?.sendMessage(chatId, message, { parse_mode: "HTML" });
    } catch (error: any) {
      await this.bot?.sendMessage(chatId, `❌ Error: ${escapeHtml(error.message)}`);
    }
  }

  private async handleCommandsCatalog(chatId: number) {
    try {
      const { telegramNotificationCenter } = await import("./TelegramNotificationCenter");
      const defs = telegramNotificationCenter.getCommandDefinitions();
      const active = defs.filter(c => !c.deprecated);
      const deprecated = defs.filter(c => c.deprecated);
      const lines = [
        getBotBranding(),
        `━━━━━━━━━━━━━━━━━━━`,
        `📋 <b>Catálogo de Comandos</b> (${active.length} activos, ${deprecated.length} legacy)`,
        ``,
        ...active.map(c => `${c.name} — ${escapeHtml(c.description)}`),
      ].join("\n");
      await this.bot?.sendMessage(chatId, lines, { parse_mode: "HTML" });
    } catch (error: any) {
      await this.bot?.sendMessage(chatId, `❌ Error: ${escapeHtml(error.message)}`);
    }
  }

  private async handleHealthCommand(chatId: number) {
    try {
      const config = await storage.getBotConfig();
      const engineActive = this.engineController?.isActive() ?? false;
      const message = [
        getBotBranding(),
        `━━━━━━━━━━━━━━━━━━━`,
        `🩺 <b>Health</b>`,
        ``,
        `Motor: ${engineActive ? "✅ activo" : "⏸️ detenido"}`,
        `DB: ✅ conectada`,
        `Uptime proceso: ${formatDuration(new Date(Date.now() - process.uptime() * 1000))}`,
      ].join("\n");
      await this.bot?.sendMessage(chatId, message, { parse_mode: "HTML" });
    } catch (error: any) {
      await this.bot?.sendMessage(chatId, `❌ Error: ${escapeHtml(error.message)}`);
    }
  }

  private async handleVersionCommand(chatId: number) {
    try {
      let version = "unknown";
      try {
        version = readFileSync(join(process.cwd(), "VERSION"), "utf-8").trim();
      } catch { /* VERSION file may not exist locally */ }
      const message = [
        getBotBranding(),
        `━━━━━━━━━━━━━━━━━━━`,
        `🏷️ <b>Versión</b>`,
        ``,
        `Commit/Version: <code>${escapeHtml(version)}</code>`,
        `Entorno: ${environment.envTag}`,
      ].join("\n");
      await this.bot?.sendMessage(chatId, message, { parse_mode: "HTML" });
    } catch (error: any) {
      await this.bot?.sendMessage(chatId, `❌ Error: ${escapeHtml(error.message)}`);
    }
  }

  private async handleAuditCommand(chatId: number) {
    try {
      const message = [
        getBotBranding(),
        `━━━━━━━━━━━━━━━━━━━`,
        `🔍 <b>Auditoría Telegram</b>`,
        ``,
        `Revisa el diagnóstico completo en la app:`,
        `Telegram → Auditoría`,
        ``,
        `O consulta el endpoint: <code>/api/telegram/audit</code>`,
      ].join("\n");
      await this.bot?.sendMessage(chatId, message, { parse_mode: "HTML" });
    } catch (error: any) {
      await this.bot?.sendMessage(chatId, `❌ Error: ${escapeHtml(error.message)}`);
    }
  }

  /** FASE I: Comandos registrados en catálogo pero con implementación pendiente (SPOT/IDCA/Grid status y pause/resume). */
  private async handlePendingCommand(chatId: number, command: string) {
    const message = [
      getBotBranding(),
      `━━━━━━━━━━━━━━━━━━━`,
      `🚧 <b>Comando en desarrollo</b>`,
      ``,
      `<code>${escapeHtml(command)}</code> está registrado en el catálogo pero su implementación completa está pendiente.`,
      `Consulta el estado detallado desde la app web mientras tanto.`,
    ].join("\n");
    await this.bot?.sendMessage(chatId, message, { parse_mode: "HTML" });
  }

  private async handleEstado(chatId: number) {
    try {
      const config = await storage.getBotConfig();
      
      const engineActive = this.engineController?.isActive() ?? false;
      const configActive = config?.isActive ?? false;
      const status = engineActive ? "✅ ACTIVO (motor funcionando)" : 
                     configActive ? "⚠️ ACTIVADO (motor detenido)" : "⏸️ PAUSADO";
      const strategy = config?.strategy || "momentum";
      const riskLevel = config?.riskLevel || "medium";
      const pairs = config?.activePairs?.join(", ") || "BTC/USD, ETH/USD, SOL/USD";

      const chats = await storage.getActiveTelegramChats();
      const chatsInfo = chats.length > 0 
        ? `${chats.length} chat(s) configurados` 
        : "Sin chats adicionales";

      const message = `
<b>📊 Estado del Bot</b>

<b>Estado:</b> ${escapeHtml(status)}
<b>Estrategia:</b> ${escapeHtml(strategy)}
<b>Nivel de riesgo:</b> ${escapeHtml(riskLevel)}
<b>Pares activos:</b> ${escapeHtml(pairs)}
<b>Chats Telegram:</b> ${escapeHtml(chatsInfo)}

<i>Usa /ayuda para ver los comandos disponibles</i>
      `.trim();

      await this.bot?.sendMessage(chatId, message, { parse_mode: "HTML" });
    } catch (error: any) {
      await this.bot?.sendMessage(chatId, `❌ Error obteniendo estado: ${escapeHtml(error.message)}`);
    }
  }

  private async handlePausar(chatId: number) {
    try {
      await storage.updateBotConfig({ isActive: false });
      
      if (this.engineController) {
        await this.engineController.stop();
      }
      
      await this.bot?.sendMessage(chatId, "<b>⏸️ Bot pausado correctamente</b>\n\nEl motor de trading se ha detenido.\nUsa /reanudar para volver a activarlo.", { parse_mode: "HTML" });
    } catch (error: any) {
      await this.bot?.sendMessage(chatId, `❌ Error pausando bot: ${escapeHtml(error.message)}`);
    }
  }

  private async handleReanudar(chatId: number) {
    try {
      await storage.updateBotConfig({ isActive: true });
      
      if (this.engineController) {
        await this.engineController.start();
      }
      
      await this.bot?.sendMessage(chatId, "<b>✅ Bot activado correctamente</b>\n\nEl motor de trading ha comenzado a analizar el mercado.", { parse_mode: "HTML" });
    } catch (error: any) {
      await this.bot?.sendMessage(chatId, `❌ Error activando bot: ${escapeHtml(error.message)}`);
    }
  }

  private async handleUltimas(chatId: number, args?: string[]) {
    try {
      const limit = args?.[0] ? parseInt(args[0]) : 5;
      const exchangeFilter = args?.find(arg => arg.startsWith('exchange='))?.split('=')[1]?.toLowerCase();
      
      const fills = await storage.getRecentTradeFills(Math.min(limit, 50), exchangeFilter);
      
      if (fills.length === 0) {
        await this.bot?.sendMessage(chatId, "📭 No hay operaciones recientes.");
        return;
      }

      // Dedupe by txid (avoid duplicates from same fill)
      const uniqueFills = new Map();
      for (const fill of fills) {
        if (!uniqueFills.has(fill.txid)) {
          uniqueFills.set(fill.txid, fill);
        }
      }

      let message = `<b>📈 Últimas operaciones</b>\n`;
      message += `<i>Mostrando ${uniqueFills.size} operaciones únicas</i>\n`;
      if (exchangeFilter) {
        message += `<i>Filtro: Exchange=${exchangeFilter}</i>\n`;
      }
      message += `━━━━━━━━━━━━━━━━━━━\n\n`;
      
      // Sort by executedAt desc
      const sortedFills = Array.from(uniqueFills.values()).sort((a, b) => 
        new Date(b.executedAt).getTime() - new Date(a.executedAt).getTime()
      );
      
      for (const fill of sortedFills.slice(0, limit)) {
        const emoji = fill.type === "buy" ? "🟢" : "🔴";
        const tipo = fill.type === "buy" ? "Compra" : "Venta";
        const fecha = fill.executedAt ? formatSpanishDate(fill.executedAt) : "Pendiente";
        const exchangeName = fill.exchange || "Desconocido";
        
        message += `${emoji} <b>${tipo}</b> ${escapeHtml(fill.pair)}\n`;
        message += `   Exchange: <code>${exchangeName}</code>\n`;
        message += `   Precio: $${parseFloat(fill.price).toFixed(2)}\n`;
        message += `   Cantidad: ${escapeHtml(fill.amount)}\n`;
        message += `   Coste: $${parseFloat(fill.cost).toFixed(2)}\n`;
        message += `   Fecha: ${fecha}\n`;
        message += `   🆔 <code>${fill.txid.slice(0, 8)}...</code>\n\n`;
      }

      message += `\n💡 <i>Usa /ultimas 20 para más operaciones</i>`;
      message += `\n💡 <i>Usa /ultimas exchange=kraken para filtrar</i>`;
      
      await this.bot?.sendMessage(chatId, message.trim(), { parse_mode: "HTML" });
    } catch (error: any) {
      await this.bot?.sendMessage(chatId, `❌ Error obteniendo operaciones: ${escapeHtml(error.message)}`);
    }
  }

  private async handleAyuda(chatId: number) {
    // Generate help from TELEGRAM_COMMANDS to ensure 1:1 sync
    const infoCommands = ["estado", "balance", "cartera", "posiciones", "ganancias", "exposicion", "ultimas", "logs"];
    const fiscoCommands = ["informe_fiscal", "fiscal", "reporte", "impuestos"];
    const configCommands = ["config", "uptime", "menu", "channels"];
    const controlCommands = ["pausar", "reanudar"];
    const adminCommands = ["refresh_commands"];
    
    const formatSection = (title: string, cmds: string[]) => {
      const lines = TELEGRAM_COMMANDS
        .filter(c => cmds.includes(c.command))
        .map(c => `/${c.command} - ${c.description}`);
      return lines.length > 0 ? `<b>${title}</b>\n${lines.join("\n")}` : "";
    };
    
    const sections = [
      formatSection("📊 Información:", infoCommands),
      formatSection("📄 FISCO (Fiscal):", fiscoCommands),
      formatSection("⚙️ Configuración:", configCommands),
      formatSection("🔧 Control:", controlCommands),
      formatSection("🔐 Admin:", adminCommands),
    ].filter(Boolean);
    
    const message = [
      getBotBranding(),
      `━━━━━━━━━━━━━━━━━━━`,
      `<b>📖 Comandos disponibles (${TELEGRAM_COMMANDS.length})</b>`,
      ``,
      ...sections,
      ``,
      `/ayuda - Ver esta ayuda`,
      ``,
      `<i>${BOT_CANONICAL_NAME} - Trading Autónomo</i>`,
      `<i>Exchanges: Kraken, RevolutX</i>`,
    ].join("\n");

    await this.bot?.sendMessage(chatId, message, { parse_mode: "HTML" });
  }

  private async handleBalance(chatId: number, args?: string[]) {
    try {
      const exchangeArg = args?.[0]?.toLowerCase();
      const exchangeFactory = ExchangeFactoryClass.getInstance();
      
      let message = `<b>💰 Balance</b>\n━━━━━━━━━━━━━━━━━━━\n\n`;
      
      if (exchangeArg === 'all') {
        // Show all configured exchanges
        const exchangeStatuses = exchangeFactory.getExchangeStatus();
        for (const status of exchangeStatuses) {
          if (!status.configured) continue;
          
          try {
            const exchange = exchangeFactory.getExchange(status.name);
            const balances = await exchange.getBalance();
            
            message += `<b>${status.displayName}:</b>\n`;
            
            // Show non-zero balances
            const nonZeroBalances = Object.entries(balances)
              .filter(([_, amount]) => parseFloat(String(amount)) > 0.00000001)
              .sort(([_, a], [__, b]) => parseFloat(String(b)) - parseFloat(String(a)));
            
            if (nonZeroBalances.length === 0) {
              message += `   <i>Sin fondos</i>\n`;
            } else {
              for (const [asset, amount] of nonZeroBalances.slice(0, 10)) {
                const amountNum = parseFloat(String(amount));
                if (asset === 'ZUSD' || asset === 'USD') {
                  message += `   ${asset}: <b>$${amountNum.toFixed(2)}</b>\n`;
                } else if (amountNum > 0.00000001) {
                  message += `   ${asset}: <b>${amountNum.toFixed(6)}</b>\n`;
                }
              }
            }
            message += `\n`;
          } catch (error: any) {
            message += `<b>${status.displayName}:</b> ❌ ${escapeHtml(error.message)}\n\n`;
          }
        }
      } else if (exchangeArg && ['kraken', 'revolutx'].includes(exchangeArg)) {
        // Show specific exchange
        try {
          const exchange = exchangeFactory.getExchange(exchangeArg as any);
          const balances = await exchange.getBalance();
          
          message += `<b>${exchangeArg.toUpperCase()}:</b>\n`;
          
          const nonZeroBalances = Object.entries(balances)
            .filter(([_, amount]) => parseFloat(String(amount)) > 0.00000001)
            .sort(([_, a], [__, b]) => parseFloat(String(b)) - parseFloat(String(a)));
          
          if (nonZeroBalances.length === 0) {
            message += `   <i>Sin fondos</i>\n`;
          } else {
            for (const [asset, amount] of nonZeroBalances) {
              const amountNum = parseFloat(String(amount));
              if (asset === 'ZUSD' || asset === 'USD') {
                message += `   ${asset}: <b>$${amountNum.toFixed(2)}</b>\n`;
              } else if (amountNum > 0.00000001) {
                message += `   ${asset}: <b>${amountNum.toFixed(6)}</b>\n`;
              }
            }
          }
        } catch (error: any) {
          message = `❌ Error obteniendo balance de ${exchangeArg}: ${escapeHtml(error.message)}`;
        }
      } else {
        // Default: show trading exchange balance
        const tradingExchange = exchangeFactory.getTradingExchange();
        const balances = await tradingExchange.getBalance();
        
        message += `<b>${tradingExchange.exchangeName.toUpperCase()} (Trading):</b>\n`;
        
        const nonZeroBalances = Object.entries(balances)
          .filter(([_, amount]) => parseFloat(String(amount)) > 0.00000001)
          .sort(([_, a], [__, b]) => parseFloat(String(b)) - parseFloat(String(a)));
        
        if (nonZeroBalances.length === 0) {
          message += `   <i>Sin fondos</i>\n`;
        } else {
          for (const [asset, amount] of nonZeroBalances) {
            const amountNum = parseFloat(String(amount));
            if (asset === 'ZUSD' || asset === 'USD') {
              message += `   ${asset}: <b>$${amountNum.toFixed(2)}</b>\n`;
            } else if (amountNum > 0.00000001) {
              message += `   ${asset}: <b>${amountNum.toFixed(6)}</b>\n`;
            }
          }
        }
        
        message += `\n💡 <i>Usa /balance all para todos los exchanges</i>`;
        message += `\n💡 <i>Usa /balance kraken o /balance revolutx para específico</i>`;
      }
      
      message += `\n<i>Actualizado: ${formatSpanishDate()}</i>`;
      
      await this.bot?.sendMessage(chatId, message.trim(), { parse_mode: "HTML" });
    } catch (error: any) {
      await this.bot?.sendMessage(chatId, `❌ Error obteniendo balance: ${escapeHtml(error.message)}`);
    }
  }

  private async handleCartera(chatId: number) {
    try {
      const exchangeFactory = ExchangeFactoryClass.getInstance();
      let message = `<b>💼 Cartera Valorada</b>\n━━━━━━━━━━━━━━━━━━━\n\n`;
      
      let totalValue = 0;
      const exchangeStatuses = exchangeFactory.getExchangeStatus();
      
      for (const status of exchangeStatuses) {
        if (!status.configured) continue;
        
        try {
          const exchange = exchangeFactory.getExchange(status.name);
          const balances = await exchange.getBalance();
          
          message += `<b>${status.displayName}:</b>\n`;
          let exchangeTotal = 0;
          
          // Get non-zero balances
          const nonZeroBalances = Object.entries(balances)
            .filter(([_, amount]) => parseFloat(String(amount)) > 0.00000001)
            .sort(([_, a], [__, b]) => parseFloat(String(b)) - parseFloat(String(a)));
          
          if (nonZeroBalances.length === 0) {
            message += `   <i>Sin fondos</i>\n\n`;
            continue;
          }
          
          for (const [asset, amount] of nonZeroBalances) {
            const amountNum = parseFloat(String(amount));
            let usdValue = 0;
            let priceInfo = '';
            
            if (asset === 'ZUSD' || asset === 'USD') {
              usdValue = amountNum;
              priceInfo = `$${amountNum.toFixed(2)}`;
            } else {
              // Try to get price from internal price service
              try {
                // Use the same price service as /api/prices/portfolio
                const price = await this.getAssetPrice(asset);
                if (price && price > 0) {
                  usdValue = amountNum * price;
                  priceInfo = `$${price.toFixed(6)} × ${amountNum.toFixed(6)} = $${usdValue.toFixed(2)}`;
                } else {
                  priceInfo = `${amountNum.toFixed(6)} (sin precio)`;
                }
              } catch {
                priceInfo = `${amountNum.toFixed(6)} (precio no disponible)`;
              }
            }
            
            if (usdValue > 0) {
              exchangeTotal += usdValue;
              totalValue += usdValue;
            }
            
            message += `   ${asset}: <b>${priceInfo}</b>\n`;
          }
          
          message += `   ──────────\n`;
          message += `   <b>Total: $${exchangeTotal.toFixed(2)}</b>\n\n`;
          
        } catch (error: any) {
          message += `<b>${status.displayName}:</b> ❌ ${escapeHtml(error.message)}\n\n`;
        }
      }
      
      message += `━━━━━━━━━━━━━━━━━━━\n`;
      message += `<b>💰 Valor Total Cartera: $${totalValue.toFixed(2)}</b>\n`;
      message += `<i>Actualizado: ${formatSpanishDate()}</i>\n`;
      message += `<i>💡 Usa /balance para ver balances sin valoración</i>`;
      
      await this.bot?.sendMessage(chatId, message.trim(), { parse_mode: "HTML" });
    } catch (error: any) {
      await this.bot?.sendMessage(chatId, `❌ Error obteniendo cartera: ${escapeHtml(error.message)}`);
    }
  }

  private async getAssetPrice(asset: string): Promise<number | null> {
    try {
      // Try to get price from the same service that powers /api/prices/portfolio
      const response = await fetch(`http://localhost:5000/api/prices/portfolio`);
      if (!response.ok) return null;
      
      const data = await response.json();
      if (data.prices && data.prices[asset]) {
        return parseFloat(data.prices[asset].price);
      }
      
      // Fallback to Kraken ticker if available
      const exchangeFactory = ExchangeFactoryClass.getInstance();
      const krakenExchange = exchangeFactory.getExchange('kraken');
      const ticker = await krakenExchange.getTicker(`${asset}USD`);
      return ticker ? parseFloat(String(ticker.last)) : null;
    } catch {
      return null;
    }
  }

  private async handleConfig(chatId: number) {
    try {
      const config = await storage.getBotConfig();
      const sl = parseFloat(config?.stopLossPercent?.toString() || "5");
      const tp = parseFloat(config?.takeProfitPercent?.toString() || "7");
      const trailing = config?.trailingStopEnabled ? `${config.trailingStopPercent}%` : "Desactivado";
      const pairExp = parseFloat(config?.maxPairExposurePct?.toString() || "25");
      const totalExp = parseFloat(config?.maxTotalExposurePct?.toString() || "60");
      const riskTrade = parseFloat(config?.riskPerTradePct?.toString() || "15");

      const message = `
<b>⚙️ Configuración de Riesgo</b>

🛑 <b>Stop-Loss:</b> ${sl}%
🎯 <b>Take-Profit:</b> ${tp}%
📉 <b>Trailing Stop:</b> ${escapeHtml(trailing)}
💵 <b>Riesgo por trade:</b> ${riskTrade}%
🔸 <b>Exp. por par:</b> ${pairExp}%
🔹 <b>Exp. total:</b> ${totalExp}%

<i>Estrategia: ${escapeHtml(config?.strategy || "momentum")}</i>
      `.trim();

      await this.bot?.sendMessage(chatId, message, { parse_mode: "HTML" });
    } catch (error: any) {
      await this.bot?.sendMessage(chatId, `❌ Error obteniendo configuración: ${escapeHtml(error.message)}`);
    }
  }

  private async handleExposicion(chatId: number) {
    try {
      const positions = this.engineController?.getOpenPositions?.() || new Map();
      
      if (positions.size === 0) {
        await this.bot?.sendMessage(chatId, "<b>📊 Sin posiciones abiertas</b>\n\nNo hay exposición actual.", { parse_mode: "HTML" });
        return;
      }

      let message = "<b>📊 Exposición Actual</b>\n\n";
      let totalExp = 0;

      positions.forEach((pos, pair) => {
        const exposure = pos.amount * pos.entryPrice;
        totalExp += exposure;
        message += `<b>${escapeHtml(pair)}:</b> $${exposure.toFixed(2)}\n`;
        message += `   Entrada: $${pos.entryPrice.toFixed(2)}\n`;
        message += `   Cantidad: ${pos.amount.toFixed(6)}\n\n`;
      });

      message += `<b>Total expuesto:</b> $${totalExp.toFixed(2)}`;

      await this.bot?.sendMessage(chatId, message.trim(), { parse_mode: "HTML" });
    } catch (error: any) {
      await this.bot?.sendMessage(chatId, `❌ Error obteniendo exposición: ${escapeHtml(error.message)}`);
    }
  }

  private async handleUptime(chatId: number) {
    const now = new Date();
    const diff = now.getTime() - this.startTime.getTime();
    const days = Math.floor(diff / (1000 * 60 * 60 * 24));
    const hours = Math.floor((diff % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));
    const minutes = Math.floor((diff % (1000 * 60 * 60)) / (1000 * 60));

    const engineActive = this.engineController?.isActive() ?? false;
    const status = engineActive ? "✅ Motor activo" : "⏸️ Motor pausado";

    const message = `
<b>⏱️ Uptime del Bot</b>

<b>Tiempo encendido:</b> ${days}d ${hours}h ${minutes}m
<b>Estado:</b> ${status}
<b>Iniciado:</b> ${this.startTime.toLocaleString("es-ES")}

<i>${environment.botDisplayName}</i>
    `.trim();

    await this.bot?.sendMessage(chatId, message, { parse_mode: "HTML" });
  }

  private async handlePosiciones(chatId: number) {
    try {
      const positions = this.engineController?.getOpenPositions?.() || new Map();
      
      if (positions.size === 0) {
        await this.bot?.sendMessage(chatId, "<b>📭 Sin posiciones abiertas</b>\n\nNo hay posiciones activas en este momento.", { parse_mode: "HTML" });
        return;
      }

      let message = `<b>📈 Posiciones Abiertas (${positions.size})</b>\n\n`;
      let totalExposure = 0;

      const posArray = Array.from(positions.entries());
      
      for (const [key, pos] of posArray) {
        // Key can be lotId or pair depending on engine implementation
        // pos.pair may or may not exist - use key as fallback for pair name
        const pairName = pos.pair || key;
        const displayId = key.length > 16 ? key.slice(0, 8) : key; // Short ID for lotIds
        
        const exposure = pos.amount * pos.entryPrice;
        totalExposure += exposure;
        
        // Handle optional fields gracefully
        const duration = pos.openedAt ? formatDuration(pos.openedAt) : "N/A";
        const sgBE = pos.sgBreakEvenActivated ?? false;
        const sgTrail = pos.sgTrailingActivated ?? false;
        const sgStatus = sgBE ? "🔒 B.E." : sgTrail ? "📉 Trail" : "⏳ Activa";
        
        message += `<b>${escapeHtml(pairName)}</b>`;
        if (key.length > 16) {
          message += ` <code>${displayId}</code>`;
        }
        message += `\n`;
        message += `   💵 Entrada: $${pos.entryPrice.toFixed(2)}\n`;
        message += `   📦 Cantidad: ${pos.amount.toFixed(6)}\n`;
        message += `   💰 Exposición: $${exposure.toFixed(2)}\n`;
        message += `   ⏱️ Duración: ${duration}\n`;
        message += `   🛡️ Estado: ${sgStatus}\n\n`;
      }

      message += `━━━━━━━━━━━━━━━━━━━\n`;
      message += `<b>Total expuesto:</b> $${totalExposure.toFixed(2)}`;

      await this.bot?.sendMessage(chatId, message.trim(), { parse_mode: "HTML" });
    } catch (error: any) {
      await this.bot?.sendMessage(chatId, `❌ Error obteniendo posiciones: ${escapeHtml(error.message)}`);
    }
  }

  private async handleGanancias(chatId: number) {
    try {
      // Try to get P&L from lot_matches first (preferred source)
      let pnl24h = 0;
      let pnlWeek = 0;
      let pnlTotal = 0;
      let trades24h = 0;
      let tradesWeek = 0;
      let wins = 0;
      let losses = 0;
      let dataSource = "lot_matches";
      
      try {
        const lotMatches = await storage.getLotMatchesByLotId("all"); // This might not exist, so we'll try different approaches
        
        // If lot_matches doesn't work, fallback to training_trades
        if (!lotMatches || lotMatches.length === 0) {
          throw new Error("No lot matches found");
        }
        
        const now = new Date();
        const last24h = new Date(now.getTime() - 24 * 60 * 60 * 1000);
        const lastWeek = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
        
        for (const match of lotMatches) {
          const pnl = parseFloat(match.pnlNet?.toString() || "0");
          const matchDate = match.createdAt ? new Date(match.createdAt) : null;
          
          pnlTotal += pnl;
          if (pnl > 0) wins++;
          else if (pnl < 0) losses++;
          
          if (matchDate) {
            if (matchDate >= last24h) {
              pnl24h += pnl;
              trades24h++;
            }
            if (matchDate >= lastWeek) {
              pnlWeek += pnl;
              tradesWeek++;
            }
          }
        }
      } catch {
        // Fallback to training_trades if lot_matches fails
        dataSource = "training_trades";
        const trainingTrades = await storage.getTrainingTrades({ closed: true, limit: 500 });
        
        const now = new Date();
        const last24h = new Date(now.getTime() - 24 * 60 * 60 * 1000);
        const lastWeek = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
        
        for (const trade of trainingTrades) {
          const pnl = parseFloat(trade.pnlNet?.toString() || "0");
          const tradeDate = trade.exitTs ? new Date(trade.exitTs) : null; // Use exitTs instead of closedAt
          
          pnlTotal += pnl;
          if (pnl > 0) wins++;
          else if (pnl < 0) losses++;
          
          if (tradeDate) {
            if (tradeDate >= last24h) {
              pnl24h += pnl;
              trades24h++;
            }
            if (tradeDate >= lastWeek) {
              pnlWeek += pnl;
              tradesWeek++;
            }
          }
        }
      }
      
      const winRate = (wins + losses) > 0 ? (wins / (wins + losses)) * 100 : 0;
      const emoji24h = pnl24h >= 0 ? "🟢" : "🔴";
      const emojiWeek = pnlWeek >= 0 ? "🟢" : "🔴";
      const emojiTotal = pnlTotal >= 0 ? "📈" : "📉";
      
      const message = `
<b>💰 Resumen de Ganancias</b>
━━━━━━━━━━━━━━━━━━━

<b>📊 Últimas 24 horas:</b>
${emoji24h} P&L: ${pnl24h >= 0 ? '+' : ''}$${pnl24h.toFixed(2)}
   Trades: ${trades24h}

<b>📅 Última semana:</b>
${emojiWeek} P&L: ${pnlWeek >= 0 ? '+' : ''}$${pnlWeek.toFixed(2)}
   Trades: ${tradesWeek}

<b>📈 Total histórico:</b>
${emojiTotal} P&L: ${pnlTotal >= 0 ? '+' : ''}$${pnlTotal.toFixed(2)}
   Trades cerrados: ${wins + losses}
   ✅ Ganadores: ${wins}
   ❌ Perdedores: ${losses}
   🎯 Win Rate: ${winRate.toFixed(1)}%

<i>Fuente: ${dataSource}</i>
<i>Actualizado: ${formatSpanishDate()}</i>
      `.trim();

      await this.bot?.sendMessage(chatId, message, { parse_mode: "HTML" });
    } catch (error: any) {
      await this.bot?.sendMessage(chatId, `❌ Error obteniendo ganancias: ${escapeHtml(error.message)}`);
    }
  }

  private async handleInformeFiscal(chatId: number) {
    try {
      // Enviar mensaje de inicio
      await this.bot?.sendMessage(chatId, "🔄 <b>Generando informe fiscal...</b>\n\nGenerando informe desde datos existentes.", { parse_mode: "HTML" });

      const currentYear = new Date().getFullYear();
      const port = parseInt(process.env.PORT || "5000", 10);

      // Obtener HTML del informe usando el endpoint interno (misma plantilla que UI)
      const resp = await fetch(`http://127.0.0.1:${port}/api/fisco/report/existing?year=${currentYear}`);
      if (!resp.ok) {
        const errBody = await resp.text();
        throw new Error(`Error obteniendo informe: ${errBody}`);
      }
      const data = await resp.json() as any;
      const htmlContent = data.content;

      if (!htmlContent || htmlContent.length < 100) {
        throw new Error("El informe está vacío. Verifica que hay datos sincronizados.");
      }

      // Enviar como archivo HTML adjunto (misma plantilla que botón Generar PDF)
      const dateStr = new Date().toISOString().slice(0, 10);
      const filename = `Informe_Fiscal_${currentYear}_${dateStr}.html`;
      const fileBuffer = Buffer.from(htmlContent, 'utf-8');
      const caption = `📄 <b>Informe Fiscal ${currentYear}</b>\n📅 Generado: ${formatSpanishDate()}\n💡 <i>Abrir en navegador para ver el informe completo</i>`;

      await this.sendDocumentToChat(chatId.toString(), fileBuffer, filename, caption);

      await this.bot?.sendMessage(chatId, `✅ <b>Informe fiscal enviado</b>\n\nAño: ${currentYear}\nFormato: HTML (abrir en navegador)`, { parse_mode: "HTML" });

    } catch (error: any) {
      console.error('[Telegram] Error en handleInformeFiscal:', error);
      await this.bot?.sendMessage(chatId, `❌ <b>Error generando informe</b>\n\n${escapeHtml(error.message)}`, { parse_mode: "HTML" });
    }
  }

  private async handleLogs(chatId: number, args?: string[]) {
    try {
      // Parse arguments
      const limit = args?.find(arg => /^\d+$/.test(arg)) ? parseInt(args.find(arg => /^\d+$/.test(arg))!) : 10;
      const levelFilter = args?.find(arg => arg.startsWith('level='))?.split('=')[1]?.toUpperCase();
      const typeFilter = args?.find(arg => arg.startsWith('type='))?.split('=')[1]?.toUpperCase();
      const page = args?.find(arg => arg.startsWith('page=')) ? parseInt(args.find(arg => arg.startsWith('page='))!.split('=')[1]) : 1;
      
      const events = await botLogger.getDbEvents({ limit: Math.min(limit * 3, 300) }); // Get more for pagination
      
      if (events.length === 0) {
        await this.bot?.sendMessage(chatId, "<b>📭 Sin logs recientes</b>\n\nNo hay eventos registrados.", { parse_mode: "HTML" });
        return;
      }
      
      // Apply filters
      let filteredEvents = events;
      if (levelFilter && ['INFO', 'WARN', 'ERROR'].includes(levelFilter)) {
        filteredEvents = filteredEvents.filter(e => e.level === levelFilter);
      }
      if (typeFilter) {
        filteredEvents = filteredEvents.filter(e => e.type === typeFilter);
      }
      
      if (filteredEvents.length === 0) {
        await this.bot?.sendMessage(chatId, `<b>📭 Sin eventos con filtros</b>\n\nNivel: ${levelFilter || 'cualquiera'}\nTipo: ${typeFilter || 'cualquiera'}`, { parse_mode: "HTML" });
        return;
      }
      
      // Pagination
      const itemsPerPage = Math.min(limit, 20);
      const totalPages = Math.ceil(filteredEvents.length / itemsPerPage);
      const currentPage = Math.min(page, totalPages);
      const startIndex = (currentPage - 1) * itemsPerPage;
      const endIndex = startIndex + itemsPerPage;
      const pageEvents = filteredEvents.slice(startIndex, endIndex);
      
      // Show summary
      let message = `<b>📋 Logs recientes</b>\n`;
      message += `<i>Página ${currentPage}/${totalPages} - Mostrando ${pageEvents.length} de ${filteredEvents.length} eventos</i>\n`;
      if (levelFilter || typeFilter) {
        message += `<i>Filtros: ${levelFilter ? `Nivel=${levelFilter}` : ''} ${typeFilter ? `Tipo=${typeFilter}` : ''}</i>\n`;
      }
      message += `━━━━━━━━━━━━━━━━━━━\n\n`;
      
      // Show events with enhanced details
      for (const event of pageEvents) {
        const time = event.timestamp ? formatSpanishDate(event.timestamp) : "N/A";
        const levelEmoji = event.level === "ERROR" ? "❌" : event.level === "WARN" ? "⚠️" : "ℹ️";
        
        message += `<code>${time}</code> ${levelEmoji} <b>${escapeHtml(event.type)}</b>\n`;
        message += `   🆔 <code>${event.id}</code> 📊 <code>${event.level}</code>\n`;
        
        if (event.message) {
          const msgPreview = event.message.slice(0, 100).replace(/\n/g, " ");
          const msgSuffix = event.message.length > 100 ? "..." : "";
          message += `   📝 <i>${escapeHtml(msgPreview)}${msgSuffix}</i>\n`;
        }
        
        // Show meta if exists
        if (event.meta && Object.keys(event.meta).length > 0) {
          const metaKeys = Object.keys(event.meta).slice(0, 3);
          message += `   📋 <i>${metaKeys.map(k => `${k}: ${JSON.stringify(event.meta?.[k as keyof typeof event.meta])}`).join(', ')}</i>\n`;
        }
        
        message += `\n`;
      }
      
      // Pagination controls
      if (totalPages > 1) {
        const prevPage = currentPage > 1 ? currentPage - 1 : null;
        const nextPage = currentPage < totalPages ? currentPage + 1 : null;
        
        const keyboard = [];
        const row = [];
        
        if (prevPage) {
          row.push({ text: `⬅️ P${prevPage}`, callback_data: `logs_page_${prevPage}` });
        }
        row.push({ text: `📄 P${currentPage}/${totalPages}`, callback_data: `logs_info` });
        if (nextPage) {
          row.push({ text: `P${nextPage} ➡️`, callback_data: `logs_page_${nextPage}` });
        }
        
        keyboard.push(row);
        
        const replyMarkup = { inline_keyboard: keyboard };
        await this.bot?.sendMessage(chatId, message.trim(), { parse_mode: "HTML", reply_markup: replyMarkup });
      } else {
        message += `\n💡 <i>Usa /log &lt;id&gt; para detalles</i>`;
        message += `\n💡 <i>Usa /logs 50 para más eventos</i>`;
        message += `\n💡 <i>Usa /logs level=ERROR o /logs type=TRADE_EXECUTED</i>`;
        message += `\n💡 <i>Usa /logs page=2 para paginación</i>`;
        
        message += `\n\n<i>Env: ${environment.envTag}</i>`;
        await this.bot?.sendMessage(chatId, message.trim(), { parse_mode: "HTML" });
      }
    } catch (error: any) {
      await this.bot?.sendMessage(chatId, `❌ Error obteniendo logs: ${escapeHtml(error.message)}`);
    }
  }

  private async handleLogDetail(chatId: number, logId?: string) {
    if (!logId || !/^\d+$/.test(logId)) {
      await this.bot?.sendMessage(chatId, "❌ ID de log inválido. Usa: /log <id>");
      return;
    }
    
    try {
      const events = await botLogger.getDbEvents({ limit: 1000 });
      const event = events.find(e => e.id === parseInt(logId));
      
      if (!event) {
        await this.bot?.sendMessage(chatId, `❌ Log #${logId} no encontrado`);
        return;
      }
      
      const time = event.timestamp ? new Date(event.timestamp).toLocaleString("es-ES", { timeZone: "Europe/Madrid" }) : "N/A";
      const levelEmoji = event.level === "ERROR" ? "❌" : event.level === "WARN" ? "⚠️" : "ℹ️";
      
      let message = `<b>📋 Detalle del Log #${event.id}</b>\n`;
      message += `━━━━━━━━━━━━━━━━━━━\n\n`;
      message += `${levelEmoji} <b>Tipo:</b> <code>${escapeHtml(event.type)}</code>\n`;
      message += `🕒 <b>Fecha:</b> <code>${time}</code>\n`;
      message += `📊 <b>Nivel:</b> <code>${event.level}</code>\n`;
      let instanceId = 'N/A';
      if (event.meta) {
        try {
          const metaObj = typeof event.meta === 'string' ? JSON.parse(event.meta) : event.meta;
          instanceId = metaObj.instanceId || 'N/A';
        } catch {
          instanceId = 'N/A';
        }
      }
      message += `🔗 <b>Instance:</b> <code>${escapeHtml(instanceId)}</code>\n\n`;
      
      message += `<b>📝 Mensaje:</b>\n`;
      message += `<code>${escapeHtml(event.message || 'N/A')}</code>\n\n`;
      
      if (event.meta && Object.keys(event.meta).length > 0) {
        message += `<b>🔧 Meta:</b>\n`;
        try {
          const metaJson = JSON.stringify(event.meta, null, 2);
          const truncatedMeta = metaJson.length > 500 ? metaJson.substring(0, 500) + "..." : metaJson;
          message += `<pre>${escapeHtml(truncatedMeta)}</pre>\n`;
        } catch {
          message += `<code>${escapeHtml(String(event.meta))}</code>\n`;
        }
      }
      
      message += `\n<i>Env: ${environment.envTag}</i>`;
      
      await this.bot?.sendMessage(chatId, message.trim(), { parse_mode: "HTML" });
    } catch (error: any) {
      await this.bot?.sendMessage(chatId, `❌ Error obteniendo detalle del log: ${escapeHtml(error.message)}`);
    }
  }

  private async handleMenu(chatId: number) {
    const keyboard = {
      inline_keyboard: [
        [
          { text: "📊 Estado", callback_data: "MENU_STATUS" },
          { text: "💰 Balance", callback_data: "MENU_BALANCE" },
        ],
        [
          { text: "📈 Exposición", callback_data: "MENU_EXPOSURE" },
          { text: "🔄 Sync Kraken", callback_data: "MENU_SYNC" },
        ],
        [
          { text: "⏸️ Pausar", callback_data: "MENU_PAUSE" },
          { text: "▶️ Reanudar", callback_data: "MENU_RESUME" },
        ],
        [
          { text: "📣 Canales", callback_data: "MENU_CHANNELS" },
          { text: "⏰ Reporte diario", callback_data: "MENU_DAILY" },
        ],
        [
          { text: "📄 Informe Fiscal", callback_data: "MENU_FISCO" },
          { text: "❓ Ayuda", callback_data: "MENU_HELP" },
        ],
      ],
    };

    const message = `
<b>🤖 MENÚ PRINCIPAL</b>

Selecciona una opción:
    `.trim();

    await this.bot?.sendMessage(chatId, message, {
      parse_mode: "HTML",
      reply_markup: keyboard,
    });
  }

  private async handleChannels(chatId: number) {
    try {
      const chatIdStr = chatId.toString();
      let chat = await storage.getTelegramChatByChatId(chatIdStr);
      
      if (!chat) {
        // Create chat if doesn't exist
        await storage.createTelegramChat({
          name: `Chat ${chatId}`,
          chatId: chatIdStr,
          alertTrades: true,
          alertErrors: true,
          alertSystem: true,
          alertBalance: false,
          alertHeartbeat: true,
          isActive: true,
        });
        chat = await storage.getTelegramChatByChatId(chatIdStr);
      }

      const t = chat?.alertTrades ? "✅" : "⬜";
      const s = chat?.alertSystem ? "✅" : "⬜";
      const e = chat?.alertErrors ? "✅" : "⬜";
      const b = chat?.alertBalance ? "✅" : "⬜";
      const h = chat?.alertHeartbeat ? "✅" : "⬜";

      const keyboard = {
        inline_keyboard: [
          [
            { text: `${t} Trades`, callback_data: "TOGGLE_TRADES" },
            { text: `${s} System`, callback_data: "TOGGLE_SYSTEM" },
          ],
          [
            { text: `${e} Errors`, callback_data: "TOGGLE_ERRORS" },
            { text: `${b} Balance`, callback_data: "TOGGLE_BALANCE" },
          ],
          [
            { text: `${h} Heartbeat`, callback_data: "TOGGLE_HEARTBEAT" },
            { text: "📃 Listar", callback_data: "LIST_CHATS" },
          ],
          [
            { text: "⬅️ Menú", callback_data: "MENU_HOME" },
          ],
        ],
      };

      const message = `
<b>📣 GESTIÓN DE CANALES</b>
Chat actual: <code>${chatId}</code>

<b>Configuración:</b>
${t} Trades | ${s} Sistema | ${e} Errores
${b} Balance | ${h} Heartbeat

<i>Pulsa para activar/desactivar</i>
      `.trim();

      await this.bot?.sendMessage(chatId, message, {
        parse_mode: "HTML",
        reply_markup: keyboard,
      });
    } catch (error: any) {
      await this.bot?.sendMessage(chatId, `❌ Error: ${escapeHtml(error.message)}`);
    }
  }

  private async handleCallbackQuery(query: TelegramBot.CallbackQuery) {
    const chatId = query.message!.chat.id;
    const data = query.data!;

    try {
      // Answer callback to remove loading state
      await this.bot?.answerCallbackQuery(query.id);

      switch (data) {
        case "MENU_HOME":
          await this.handleMenu(chatId);
          break;
        case "MENU_STATUS":
          await this.handleEstado(chatId);
          break;
        case "MENU_BALANCE":
          await this.handleBalance(chatId);
          break;
        case "MENU_EXPOSURE":
          await this.handleExposicion(chatId);
          break;
        case "MENU_SYNC":
          await this.handleSyncCallback(chatId);
          break;
        case "MENU_PAUSE":
          await this.handlePausar(chatId);
          break;
        case "MENU_RESUME":
          await this.handleReanudar(chatId);
          break;
        case "MENU_CHANNELS":
          await this.handleChannels(chatId);
          break;
        case "MENU_DAILY":
          await this.handleDailyConfig(chatId);
          break;
        case "MENU_FISCO":
          await this.handleInformeFiscal(chatId);
          break;
        case "MENU_HELP":
          await this.handleAyuda(chatId);
          break;
        case "TOGGLE_TRADES":
        case "TOGGLE_SYSTEM":
        case "TOGGLE_ERRORS":
        case "TOGGLE_BALANCE":
        case "TOGGLE_HEARTBEAT":
          await this.handleToggleChannel(chatId, data);
          break;
        case "LIST_CHATS":
          await this.handleListChats(chatId);
          break;
        default:
          // Handle dynamic callbacks
          if (data.startsWith("logs_page_")) {
            const page = parseInt(data.replace("logs_page_", ""));
            if (!isNaN(page)) {
              await this.handleLogs(chatId, [`page=${page}`]);
            }
          } else if (data === "logs_info") {
            // Do nothing — just dismiss the loading state
          } else {
            await this.bot?.sendMessage(chatId, "⚠️ Opción no reconocida");
          }
      }
    } catch (error: any) {
      console.error("Callback error:", error);
      await this.bot?.sendMessage(chatId, `❌ Error: ${error.message}`);
    }
  }

  private async handleSyncCallback(chatId: number) {
    await this.bot?.sendMessage(chatId, "<b>🔄 Sincronizando con Kraken...</b>", { parse_mode: "HTML" });
    await this.bot?.sendMessage(chatId, "✅ Usa la API /api/trades/sync para sincronizar trades.", { parse_mode: "HTML" });
  }

  private async handleDailyConfig(chatId: number) {
    const message = `
<b>⏰ REPORTE DIARIO</b>

El reporte técnico se envía automáticamente a las <b>14:00</b> (Europe/Madrid) a los canales con <b>System</b> activado.

Incluye:
• Estado conexiones (Kraken/DB/Telegram)
• Recursos NAS (CPU/Mem/Disco)
• Estado del bot y posiciones
• PnL diario

<i>Activa "System" en /channels para recibirlo</i>
    `.trim();

    const keyboard = {
      inline_keyboard: [
        [{ text: "⬅️ Menú", callback_data: "MENU_HOME" }],
      ],
    };

    await this.bot?.sendMessage(chatId, message, {
      parse_mode: "HTML",
      reply_markup: keyboard,
    });
  }

  private async handleToggleChannel(chatId: number, action: string) {
    const chatIdStr = chatId.toString();
    const field = action.replace("TOGGLE_", "").toLowerCase();
    
    const fieldMap: Record<string, keyof Pick<import("@shared/schema").TelegramChat, "alertTrades" | "alertErrors" | "alertSystem" | "alertBalance" | "alertHeartbeat">> = {
      trades: "alertTrades",
      system: "alertSystem",
      errors: "alertErrors",
      balance: "alertBalance",
      heartbeat: "alertHeartbeat",
    };

    const dbField = fieldMap[field];
    if (!dbField) return;

    const chat = await storage.getTelegramChatByChatId(chatIdStr);
    if (!chat) {
      await this.bot?.sendMessage(chatId, "⚠️ Chat no registrado. Usa /channels primero.");
      return;
    }

    const newValue = !chat[dbField];
    await storage.updateTelegramChat(chat.id, { [dbField]: newValue });

    const emoji = newValue ? "✅" : "⬜";
    await this.bot?.sendMessage(chatId, `${emoji} <b>${field.charAt(0).toUpperCase() + field.slice(1)}</b> ${newValue ? "activado" : "desactivado"}`, { parse_mode: "HTML" });
    
    // Refresh channels view
    await this.handleChannels(chatId);
  }

  private async handleListChats(chatId: number) {
    const chats = await storage.getActiveTelegramChats();
    
    if (chats.length === 0) {
      await this.bot?.sendMessage(chatId, "📭 No hay chats registrados.");
      return;
    }

    let message = "<b>📃 Chats Registrados</b>\n\n";
    for (const chat of chats) {
      const flags = [
        chat.alertTrades ? "T" : "",
        chat.alertSystem ? "S" : "",
        chat.alertErrors ? "E" : "",
        chat.alertBalance ? "B" : "",
        chat.alertHeartbeat ? "H" : "",
      ].filter(Boolean).join("");
      
      message += `• <code>${escapeHtml(chat.chatId)}</code> (${escapeHtml(chat.name)})\n  Flags: [${flags}]\n`;
    }

    const keyboard = {
      inline_keyboard: [
        [{ text: "⬅️ Menú", callback_data: "MENU_HOME" }],
      ],
    };

    await this.bot?.sendMessage(chatId, message.trim(), {
      parse_mode: "HTML",
      reply_markup: keyboard,
    });
  }

  startHeartbeat() {
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
    }

    const TWELVE_HOURS = 12 * 60 * 60 * 1000;
    
    this.heartbeatInterval = setInterval(async () => {
      await this.sendHeartbeat();
    }, TWELVE_HOURS);

    console.log("[telegram] Heartbeat iniciado (cada 12h)");
  }

  private async sendHeartbeat() {
    try {
      // Check cooldown first
      const cooldownCheck = await this.checkCooldown("heartbeat");
      if (!cooldownCheck.allowed) {
        console.log(`[telegram] Heartbeat cooldown active (${cooldownCheck.remaining}s remaining)`);
        return;
      }
      
      const config = await storage.getBotConfig();
      const engineActive = this.engineController?.isActive() ?? false;
      const status = engineActive ? "✅ Activo" : "⏸️ Pausado";
      
      const now = new Date();
      const diff = now.getTime() - this.startTime.getTime();
      const days = Math.floor(diff / (1000 * 60 * 60 * 24));
      const hours = Math.floor((diff % (1000 * 60 * 60 * 24)) / (1000 * 60 * 60));

      const trades = await storage.getTrades(5);
      const recentOps = trades.length > 0 ? `${trades.length} recientes` : "Sin operaciones";

      const message = `
<b>💓 Heartbeat - KrakenBot</b>

<b>Estado:</b> ${status}
<b>Uptime:</b> ${days}d ${hours}h
<b>Estrategia:</b> ${escapeHtml(config?.strategy || "momentum")}
<b>Pares:</b> ${escapeHtml(config?.activePairs?.join(", ") || "N/A")}
<b>Ops recientes:</b> ${escapeHtml(recentOps)}

<i>${now.toLocaleString("es-ES")}</i>
      `.trim();

      const chats = await storage.getActiveTelegramChats();
      for (const chat of chats) {
        if (chat.alertHeartbeat) {
          await this.sendToChat(chat.chatId, message);
        }
      }

      // NO FALLBACK: heartbeat only goes to active chats with alertHeartbeat=true.
      // Previously this also sent to this.chatId (legacy) causing phantom messages.
      
      // Mark heartbeat as sent for cooldown tracking
      this.markEventSent("heartbeat");
    } catch (error) {
      console.error("[telegram] Error enviando heartbeat:", error);
    }
  }

  startDailyReport() {
    if (this.dailyReportJob) {
      this.dailyReportJob.stop();
    }

    // Schedule daily at 14:00 Europe/Madrid
    this.dailyReportJob = cron.schedule("0 14 * * *", async () => {
      await this.sendDailyReport();
    }, {
      timezone: "Europe/Madrid",
    });

    console.log("[telegram] Reporte diario programado para las 14:00 (Europe/Madrid)");
  }

  private async sendDailyReport() {
    try {
      // Avoid duplicate reports
      const today = new Date().toISOString().split("T")[0];
      if (this.lastDailyReportDate === today) {
        console.log("[telegram] Reporte diario ya enviado hoy, saltando");
        return;
      }
      this.lastDailyReportDate = today;

      // Get system info
      const cpu = await si.currentLoad();
      const mem = await si.mem();
      const disk = await si.fsSize();
      const osInfo = await si.osInfo();
      const uptime = await si.time();

      // Format metrics
      const cpuLoad = cpu.currentLoad.toFixed(1);
      const memUsedGb = (mem.used / 1024 / 1024 / 1024).toFixed(1);
      const memTotalGb = (mem.total / 1024 / 1024 / 1024).toFixed(1);
      const memPct = ((mem.used / mem.total) * 100).toFixed(1);
      
      const mainDisk = disk.find(d => d.mount === "/") || disk[0];
      const diskUsedGb = mainDisk ? (mainDisk.used / 1024 / 1024 / 1024).toFixed(1) : "N/A";
      const diskTotalGb = mainDisk ? (mainDisk.size / 1024 / 1024 / 1024).toFixed(1) : "N/A";
      const diskPct = mainDisk ? mainDisk.use.toFixed(1) : "N/A";

      const uptimeDays = Math.floor(uptime.uptime / 86400);
      const uptimeHours = Math.floor((uptime.uptime % 86400) / 3600);
      const uptimeMins = Math.floor((uptime.uptime % 3600) / 60);

      // Get bot info
      const config = await storage.getBotConfig();
      const engineActive = this.engineController?.isActive() ?? false;
      const positions = this.engineController?.getOpenPositions?.() || new Map();
      
      let totalExposure = 0;
      positions.forEach((pos) => {
        totalExposure += pos.amount * pos.entryPrice;
      });

      const envName = environment.envTag;
      const dryRunStatus = config?.dryRunMode ? "SÍ" : "NO";
      const positionMode = config?.positionMode || "SINGLE";
      const strategy = config?.strategy || "momentum";
      const pairs = config?.activePairs?.join(", ") || "N/A";

      // Check connections
      const krakenOk = this.engineController?.getBalance ? "✅ OK" : "⚠️ N/A";
      const dbOk = "✅ OK"; // If we're here, DB works
      const telegramOk = this.bot ? "✅ OK" : "❌ ERROR";

      const message = buildDailyReportHTML({
        env: envName,
        cpu: `${cpuLoad}%`,
        mem: `${memUsedGb}/${memTotalGb} GB (${memPct}%)`,
        disk: `${diskUsedGb}/${diskTotalGb} GB (${diskPct}%)`,
        uptime: `${uptimeDays}d ${uptimeHours}h ${uptimeMins}m`,
        krakenOk: !!this.engineController?.getBalance,
        telegramOk: !!this.bot,
        dbOk: true,
        dryRun: config?.dryRunMode ?? false,
        mode: positionMode,
        strategy,
        pairs,
        positionCount: positions.size,
        exposureUsd: totalExposure.toFixed(2),
        ts: new Date(),
      });

      // Send to chats with alertSystem enabled
      const chats = await storage.getActiveTelegramChats();
      for (const chat of chats) {
        if (chat.alertSystem) {
          await this.sendToChat(chat.chatId, message);
        }
      }

      // NO FALLBACK: daily report only goes to active chats.
      // Previously this also sent to this.chatId (legacy) causing phantom messages.

      console.log("[telegram] Reporte diario enviado");
    } catch (error) {
      console.error("[telegram] Error enviando reporte diario:", error);
    }
  }

  isInitialized(): boolean {
    return this.bot !== null && this.chatId !== "";
  }

  async sendMessage(message: string, options?: { skipPrefix?: boolean; parseMode?: "HTML" | "Markdown" }): Promise<boolean> {
    if (!this.bot || !this.chatId) {
      console.warn("Telegram not initialized, skipping notification");
      return false;
    }

    // FASE C: Respect global kill switch — no direct sends bypass TelegramNotificationCenter
    try {
      const { telegramNotificationCenter } = await import("./TelegramNotificationCenter");
      const globalConfig = await telegramNotificationCenter.getGlobalConfig();
      if (globalConfig && !globalConfig.telegramGlobalEnabled) {
        console.warn("[telegram] sendMessage BLOCKED by global kill switch (FASE C ENV policy)");
        return false;
      }
    } catch {
      // If config load fails, allow send (fail-open for trading safety)
    }

    try {
      const prefix = options?.skipPrefix ? "" : await this.getMessagePrefixHTML();
      const fullMessage = prefix + message;
      await this.bot.sendMessage(this.chatId, fullMessage, { 
        parse_mode: options?.parseMode ?? "HTML",
        disable_web_page_preview: true 
      });
      return true;
    } catch (error) {
      console.error("Failed to send Telegram message:", error);
      return false;
    }
  }

  private async getMessagePrefixHTML(): Promise<string> {
    try {
      const config = await storage.getBotConfig();
      const dryRun = config?.dryRunMode ?? false;
      const envLabel = environment.envTag;
      const dryLabel = dryRun ? "[DRY_RUN]" : "";
      return `<b>[${envLabel}]${dryLabel}</b> `;
    } catch {
      return "<b>[UNKNOWN]</b> ";
    }
  }

  private async getMessagePrefix(): Promise<string> {
    try {
      const config = await storage.getBotConfig();
      const dryRun = config?.dryRunMode ?? false;
      return environment.getMessagePrefix(dryRun);
    } catch {
      return environment.getMessagePrefix(false);
    }
  }

  async sendToChat(chatId: string, message: string, options?: { skipPrefix?: boolean; parseMode?: "HTML" | "Markdown" }): Promise<boolean> {
    if (!this.bot) {
      console.warn("Telegram bot not initialized");
      return false;
    }

    try {
      const prefix = options?.skipPrefix ? "" : await this.getMessagePrefixHTML();
      const fullMessage = prefix + message;
      await this.bot.sendMessage(chatId, fullMessage, { 
        parse_mode: options?.parseMode ?? "HTML",
        disable_web_page_preview: true 
      });
      return true;
    } catch (error) {
      console.error(`Failed to send message to chat ${chatId}:`, error);
      return false;
    }
  }

  async sendDocumentToChat(chatId: string, fileBuffer: Buffer, filename: string, caption?: string): Promise<boolean> {
    if (!this.bot) {
      console.warn("Telegram bot not initialized");
      return false;
    }

    try {
      const prefix = await this.getMessagePrefixHTML();
      const fullCaption = caption ? prefix + caption : prefix + `📄 ${filename}`;
      await this.bot.sendDocument(chatId, fileBuffer, {
        caption: fullCaption,
        parse_mode: "HTML",
      }, {
        filename,
        contentType: 'text/html',
      });
      return true;
    } catch (error) {
      console.error(`Failed to send document to chat ${chatId}:`, error);
      return false;
    }
  }

  async sendAlertToMultipleChats(message: string, alertType: AlertType): Promise<void> {
    if (!this.bot) {
      console.warn(`[telegram] sendAlertToMultipleChats: bot not initialized (alertType=${alertType})`);
      return;
    }

    const sentChatIds = new Set<string>();

    try {
      const chats = await storage.getActiveTelegramChats();
      
      if (chats.length > 0) {
        for (const chat of chats) {
          if (sentChatIds.has(chat.chatId)) continue;
          
          const shouldSend = this.shouldSendToChat(chat, alertType);
          if (shouldSend) {
            await this.sendToChat(chat.chatId, message);
            sentChatIds.add(chat.chatId);
          }
        }
        // NO FALLBACK: if no chats matched alertType, the alert is not sent.
        // Previously this fell back to this.chatId (legacy api_config) causing phantom messages.
        if (sentChatIds.size === 0) {
          console.warn(`[telegram] sendAlertToMultipleChats: ${chats.length} active chats but none accept alertType=${alertType}, alert NOT sent (no fallback)`);
        }
      } else {
        console.warn(`[telegram] sendAlertToMultipleChats: no active chats, alert NOT sent (alertType=${alertType})`);
      }
    } catch (error) {
      console.error("Error sending to multiple chats:", error);
    }
  }

  // ============================================================
  // ENTRY INTENT NOTIFICATION - Con dedupe por vela 15m
  // ============================================================
  async sendEntryIntent(ctx: {
    pair: string;
    amountUsd: number;
    price: number;
    strategyLabel: string;
    signalReason: string;
    confidence: number;
    regime?: string;
    regimeReason?: string;
    requiredSignals?: number;
    currentSignals?: number;
  }): Promise<boolean> {
    // Generate dedupe key: pair + 15-min bucket
    const now = Date.now();
    const candleBucket = Math.floor(now / this.ENTRY_INTENT_DEDUPE_MS);
    const dedupeKey = `${ctx.pair}:BUY:${candleBucket}`;

    // Check if already sent in this candle period
    const lastSent = this.entryIntentCache.get(dedupeKey);
    if (lastSent && (now - lastSent) < this.ENTRY_INTENT_DEDUPE_MS) {
      console.log(`[telegram] Entry intent deduped for ${ctx.pair} (key: ${dedupeKey})`);
      return false;
    }

    // Clean old cache entries (older than 1 hour)
    const oneHourAgo = now - (60 * 60 * 1000);
    const keysToDelete: string[] = [];
    this.entryIntentCache.forEach((ts, key) => {
      if (ts < oneHourAgo) {
        keysToDelete.push(key);
      }
    });
    keysToDelete.forEach(key => this.entryIntentCache.delete(key));

    // Build and send the message
    const message = buildEntryIntentHTML({
      pair: ctx.pair,
      amountUsd: ctx.amountUsd.toFixed(2),
      price: ctx.price.toFixed(4),
      strategyLabel: ctx.strategyLabel,
      signalReason: ctx.signalReason,
      confidence: ctx.confidence,
      regime: ctx.regime,
      regimeReason: ctx.regimeReason,
      requiredSignals: ctx.requiredSignals,
      currentSignals: ctx.currentSignals,
    });

    const sent = await this.sendMessage(message, { skipPrefix: true });
    
    if (sent) {
      this.entryIntentCache.set(dedupeKey, now);
      console.log(`[telegram] Entry intent sent for ${ctx.pair} (key: ${dedupeKey})`);
    }

    return sent;
  }

  private shouldSendToChat(chat: TelegramChat, alertType: AlertType, subtype?: AlertSubtype): boolean {
    const prefs = (chat.alertPreferences || {}) as Record<string, boolean>;
    
    if (subtype && prefs[subtype] !== undefined) {
      return prefs[subtype];
    }
    
    switch (alertType) {
      case "trades":
        return chat.alertTrades;
      case "errors":
        return chat.alertErrors;
      case "system":
        return chat.alertSystem;
      case "balance":
        return chat.alertBalance;
      case "heartbeat":
        return chat.alertHeartbeat;
      case "strategy":
        return true;
      case "fisco":
        return true; // Filtered by subtype via alertPreferences above
      default:
        return false;
    }
  }

  async sendAlertWithSubtype(message: string, alertType: AlertType, subtype: AlertSubtype): Promise<void> {
    if (!this.bot) {
      console.warn(`[telegram] sendAlertWithSubtype: bot not initialized (alertType=${alertType}, subtype=${subtype})`);
      return;
    }

    const sentChatIds = new Set<string>();
    const chats = await storage.getTelegramChats();
    
    for (const chat of chats) {
      if (!chat.isActive) continue;
      if (sentChatIds.has(chat.chatId)) continue;
      
      if (this.shouldSendToChat(chat, alertType, subtype)) {
        try {
          await this.bot.sendMessage(chat.chatId, message, { parse_mode: "HTML" });
          sentChatIds.add(chat.chatId);
          console.log(`[telegram] Alert sent to ${chat.name} (${chat.chatId})`);
        } catch (error: any) {
          console.error(`[telegram] Failed to send to ${chat.name}:`, error.message);
        }
      }
    }

    // NO FALLBACK: if no chats matched, the alert is not sent.
    // Previously this fell back to this.chatId (legacy api_config) causing phantom messages.
    if (sentChatIds.size === 0) {
      console.warn(`[telegram] sendAlertWithSubtype: no chats matched (alertType=${alertType}, subtype=${subtype}), alert NOT sent (no fallback)`);
    }
  }

  /**
   * Envía un mensaje a un chat específico por su chatId
   */
  async sendToSpecificChat(message: string, chatId: string): Promise<void> {
    if (!this.bot) return;

    try {
      await this.bot.sendMessage(chatId, message, { parse_mode: "HTML" });
      console.log(`[telegram] Message sent to specific chat: ${chatId}`);
    } catch (error: any) {
      console.error(`[telegram] Failed to send to chat ${chatId}:`, error.message);
      throw error;
    }
  }

  // Cooldown check for specific event types
  async checkCooldown(eventType: string, pair?: string): Promise<{ allowed: boolean; cooldownSeconds: number; remaining: number }> {
    try {
      const config = await storage.getBotConfig();
      let cooldownSeconds = 0;
      
      switch (eventType) {
        case "stop_updated":
          cooldownSeconds = config?.notifCooldownStopUpdated ?? 60;
          break;
        case "regime_change":
          cooldownSeconds = config?.notifCooldownRegimeChange ?? 300;
          break;
        case "heartbeat":
          cooldownSeconds = config?.notifCooldownHeartbeat ?? 3600;
          break;
        case "trades":
          cooldownSeconds = config?.notifCooldownTrades ?? 0;
          break;
        case "errors":
          cooldownSeconds = config?.notifCooldownErrors ?? 60;
          break;
        default:
          cooldownSeconds = 0;
      }
      
      if (cooldownSeconds === 0) {
        return { allowed: true, cooldownSeconds: 0, remaining: 0 };
      }
      
      const cacheKey = pair ? `${eventType}:${pair}` : eventType;
      const lastSent = this.cooldownCache.get(cacheKey) || 0;
      const now = Date.now();
      const elapsed = (now - lastSent) / 1000;
      const remaining = Math.max(0, cooldownSeconds - elapsed);
      
      if (elapsed >= cooldownSeconds) {
        return { allowed: true, cooldownSeconds, remaining: 0 };
      }
      
      return { allowed: false, cooldownSeconds, remaining: Math.ceil(remaining) };
    } catch (error) {
      console.error("[telegram] Error checking cooldown:", error);
      return { allowed: true, cooldownSeconds: 0, remaining: 0 };
    }
  }
  
  // Mark event as sent for cooldown tracking
  markEventSent(eventType: string, pair?: string): void {
    const cacheKey = pair ? `${eventType}:${pair}` : eventType;
    this.cooldownCache.set(cacheKey, Date.now());
  }
  
  // Send with cooldown check
  async sendWithCooldown(message: string, eventType: string, alertType: AlertType, pair?: string): Promise<boolean> {
    const cooldownCheck = await this.checkCooldown(eventType, pair);
    
    if (!cooldownCheck.allowed) {
      console.log(`[telegram] Cooldown active for ${eventType}${pair ? `:${pair}` : ""} (${cooldownCheck.remaining}s remaining)`);
      return false;
    }
    
    await this.sendAlertWithSubtype(message, alertType, eventType as AlertSubtype);
    this.markEventSent(eventType, pair);
    return true;
  }

  async sendTradeNotification(trade: {
    type: string;
    pair: string;
    price: string;
    amount: string;
    status: string;
  }) {
    const emoji = trade.type === "buy" || trade.type === "COMPRA" ? "🟢" : "🔴";
    const message = `
${emoji} *Nueva Operación*

*Tipo:* ${trade.type.toUpperCase()}
*Par:* ${trade.pair}
*Precio:* $${trade.price}
*Cantidad:* ${trade.amount}
*Estado:* ${trade.status}

_KrakenBot.AI - Trading Autónomo_
    `.trim();

    await this.sendAlertWithSubtype(message, "trades", "trade_buy");
  }

  /**
   * Send visual BUY notification with status (PENDING/COMPLETED/FAILED)
   */
  async sendBuyAlert(ctx: {
    pair: string;
    exchange: string;
    price: string;
    amount: string;
    total: string;
    orderId: string;
    lotId?: string;
    mode: string;
    status: TradeStatus;
    errorMessage?: string;
    signalsSummary?: string;
    regime?: string;
    regimeReason?: string;
    routerStrategy?: string;
  }) {
    const buyCtx: SimpleTradeBuyContext = {
      env: environment.envTag,
      exchange: ctx.exchange as ExchangeName,
      pair: ctx.pair,
      price: ctx.price,
      amount: ctx.amount,
      total: ctx.total,
      orderId: ctx.orderId,
      lotId: ctx.lotId,
      mode: ctx.mode,
      timestamp: new Date(),
      signalsSummary: ctx.signalsSummary,
      regime: ctx.regime,
      regimeReason: ctx.regimeReason,
      routerStrategy: ctx.routerStrategy,
      status: ctx.status,
      errorMessage: ctx.errorMessage,
    };
    const message = buildTradeBuyHTMLNew(buyCtx);
    await this.sendAlertWithSubtype(message, "trades", "trade_buy");
  }

  /**
   * Send visual SELL notification with real P&L (including fees)
   */
  async sendSellAlert(ctx: {
    pair: string;
    exchange: string;
    price: string;
    amount: string;
    total: string;
    orderId: string;
    lotId?: string;
    mode: string;
    exitType: string;
    status: TradeStatus;
    errorMessage?: string;
    pnlUsd?: number | null;
    pnlPct?: number | null;
    feeUsd?: number;
    netPnlUsd?: number;
    openedAt?: string | Date;
    holdDuration?: string;
    trigger?: string;
    entryPrice?: number | string;
    regime?: string;
    strategyLabel?: string;
  }) {
    const openedAtDate = ctx.openedAt ? (typeof ctx.openedAt === 'string' ? new Date(ctx.openedAt) : ctx.openedAt) : null;
    const sellCtx: SimpleTradeSellContext = {
      env: environment.envTag,
      exchange: ctx.exchange as ExchangeName,
      pair: ctx.pair,
      price: ctx.price,
      amount: ctx.amount,
      total: ctx.total,
      orderId: ctx.orderId,
      lotId: ctx.lotId,
      mode: ctx.mode,
      exitType: ctx.exitType,
      timestamp: new Date(),
      pnlUsd: ctx.pnlUsd ?? null,
      pnlPct: ctx.pnlPct ?? null,
      feeUsd: ctx.feeUsd ?? null,
      openedAt: openedAtDate,
      holdDuration: ctx.holdDuration,
      trigger: ctx.trigger,
      status: ctx.status,
      errorMessage: ctx.errorMessage,
      netPnlUsd: ctx.netPnlUsd,
      entryPrice: ctx.entryPrice,
      regime: ctx.regime,
      strategyLabel: ctx.strategyLabel,
    };
    const message = buildTradeSellHTMLNew(sellCtx);
    await this.sendAlertWithSubtype(message, "trades", "trade_sell");
  }

  /**
   * Send pending order notification (order sent, waiting confirmation)
   */
  async sendOrderPending(type: "BUY" | "SELL", pair: string, exchange: string, amount: string, price: string, orderId: string) {
    const message = buildTradePendingHTML(type, pair, exchange, amount, price, orderId);
    await this.sendAlertWithSubtype(message, "trades", "trade_pending");
  }

  async sendAlert(title: string, description: string, meta?: Record<string, unknown>) {
    // Check cooldown for errors
    const cooldownCheck = await this.checkCooldown("errors");
    if (!cooldownCheck.allowed) {
      console.log(`[telegram] Error alert cooldown active (${cooldownCheck.remaining}s remaining): ${title}`);
      return;
    }
    
    // Use new visual error template
    const message = buildErrorAlertHTMLSimple(title, description, meta);

    // NO FALLBACK to bot_config.errorAlertChatId — always route through telegram_chats.
    // Previously this sent directly to errorAlertChatId bypassing channel authorization.
    await this.sendAlertWithSubtype(message, "errors", "error_api");
    this.markEventSent("errors");
  }

  /**
   * Send a detailed error alert with severity and context
   */
  async sendErrorAlert(ctx: ErrorAlertContext) {
    const cooldownCheck = await this.checkCooldown("errors");
    if (!cooldownCheck.allowed) {
      console.log(`[telegram] Error alert cooldown active (${cooldownCheck.remaining}s remaining): ${ctx.errorType}`);
      return;
    }
    
    const message = buildErrorAlertHTML(ctx);
    // NO FALLBACK to bot_config.errorAlertChatId — always route through telegram_chats.
    await this.sendAlertWithSubtype(message, "errors", "error_api");
    this.markEventSent("errors");
  }

  /**
   * Send a critical error alert (always sent, bypasses cooldown)
   */
  async sendCriticalError(ctx: Omit<ErrorAlertContext, 'severity'>) {
    const message = buildErrorAlertHTML({ ...ctx, severity: "CRITICAL" });

    // NO FALLBACK to bot_config.errorAlertChatId — always route through telegram_chats.
    await this.sendAlertWithSubtype(message, "errors", "error_critical");
    this.markEventSent("errors");
  }

  /**
   * Send signal rejection alert when advanced filters block a BUY signal
   * Only for specific rejections: MTF_STRICT, ANTI_CRESTA, PRICE_ACCEL, VOLUME_OVERRIDE, HARD_GUARD
   * Configurable via botConfig.signalRejectionAlertsEnabled
   */
  async sendSignalRejectionAlert(
    pair: string,
    rejectionReason: string,
    filterType: "MTF_STRICT" | "ANTI_CRESTA" | "PRICE_ACCEL" | "VOLUME_OVERRIDE" | "HARD_GUARD",
    context: {
      regime?: string;
      mtfAlignment?: number;
      signalsCount?: number;
      minSignalsRequired?: number;
      volumeRatio?: number;
      priceVsEma20Pct?: number;
      selectedStrategy?: string;
      rawSignal?: string;
      currentPrice?: number;
      ema20?: number;
      // FASE 10: Adaptive Momentum Engine context
      signalScore?: number;
      priceAcceleration?: number;
      accumBuyScore?: number;
      accumSellScore?: number;
      atrPct?: number;
      featureFlagsActive?: string[];
    }
  ): Promise<void> {
    // Verificar si las alertas de rechazo están habilitadas en configuración
    const botConfig = await storage.getBotConfig();
    if (!botConfig?.signalRejectionAlertsEnabled) {
      log(`[ALERT_SKIP] Signal rejection alert disabled in config for ${pair} (${filterType})`, "trading");
      return;
    }

    const env = environment.envTag || "UNKNOWN";
    const timestamp = new Date().toLocaleTimeString('es-ES', { 
      hour: '2-digit', 
      minute: '2-digit',
      timeZone: 'Europe/Madrid'
    });
    
    const filterEmoji = filterType === "MTF_STRICT" ? "📉"
      : filterType === "PRICE_ACCEL" ? "⏬"
      : filterType === "VOLUME_OVERRIDE" ? "🔊"
      : "🔺";
    const filterLabel = filterType === "MTF_STRICT" ? "MTF Estricto"
      : filterType === "PRICE_ACCEL" ? "Price Acceleration"
      : filterType === "VOLUME_OVERRIDE" ? "Volume Override"
      : "Anti-Cresta";
    
    // Build snapshot JSON for debugging
    const snapshot: Record<string, any> = {
      pair,
      regime: context.regime || "N/A",
      mtfAlignment: context.mtfAlignment?.toFixed(2) || "N/A",
      signalsCount: context.signalsCount ?? "N/A",
      minSignalsRequired: context.minSignalsRequired ?? "N/A",
      volumeRatio: context.volumeRatio?.toFixed(2) || "N/A",
      priceVsEma20Pct: context.priceVsEma20Pct?.toFixed(3) || "N/A",
      selectedStrategy: context.selectedStrategy || "N/A",
      rawSignal: context.rawSignal || "N/A",
      currentPrice: context.currentPrice?.toFixed(2) || "N/A",
      ema20: context.ema20?.toFixed(2) || "N/A",
    };
    // FASE 10: Añadir campos del Adaptive Momentum Engine al snapshot
    if (context.signalScore !== undefined)      snapshot.signalScore      = context.signalScore.toFixed(2);
    if (context.priceAcceleration !== undefined) snapshot.priceAcceleration = context.priceAcceleration.toFixed(3);
    if (context.accumBuyScore !== undefined)    snapshot.accumBuyScore    = context.accumBuyScore.toFixed(1);
    if (context.accumSellScore !== undefined)   snapshot.accumSellScore   = context.accumSellScore.toFixed(1);
    if (context.atrPct !== undefined)           snapshot.atrPct           = context.atrPct.toFixed(2) + "%";
    if (context.featureFlagsActive?.length)     snapshot.featureFlagsActive = context.featureFlagsActive.join(", ");
    
    const message = `🚫 <b>SEÑAL RECHAZADA - FILTRO ${filterLabel.toUpperCase()}</b>
━━━━━━━━━━━━━━━━━━━
<code>[${env}]</code> ${filterEmoji}

📊 <b>Par:</b> <code>${escapeHtml(pair)}</code>
⏰ <b>Hora:</b> ${timestamp} (Madrid)
🎯 <b>Estrategia:</b> <code>${escapeHtml(context.selectedStrategy || "momentum_cycle")}</code>
📈 <b>Régimen:</b> <code>${escapeHtml(context.regime || "N/A")}</code>
🔢 <b>Señales:</b> ${context.signalsCount ?? "?"}/${context.minSignalsRequired ?? "?"}

❌ <b>MOTIVO DE RECHAZO:</b>
<code>${escapeHtml(rejectionReason)}</code>

📋 <b>SNAPSHOT PARA DEBUG:</b>
<pre>${escapeHtml(JSON.stringify(snapshot, null, 2))}</pre>

💡 <i>Señal filtrada para evitar compras en tendencia contraria o entrada tardía</i>
━━━━━━━━━━━━━━━━━━━
<i>CHESTER BOT - Filtro Avanzado</i>`;

    // NO FALLBACK to bot_config.signalRejectionAlertChatId — always route through telegram_chats.
    await this.sendAlertWithSubtype(message, "trades", "trade_spread_rejected");
  }

  async sendHybridGuardWatchCreated(ctx: {
    pair: string;
    exchange: string;
    reason: "ANTI_CRESTA" | "MTF_STRICT";
    ttlMinutes: number;
    watchId: number;
  }): Promise<void> {
    const env = environment.envTag || "UNKNOWN";
    const timestamp = new Date().toLocaleTimeString('es-ES', {
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'Europe/Madrid'
    });

    const reasonLabel = ctx.reason === 'MTF_STRICT' ? 'MTF Estricto' : 'Anti-Cresta';
    const message = `🛡️ <b>HYBRID GUARD - WATCH CREADO</b>
━━━━━━━━━━━━━━━━━━━
<code>[${env}]</code>

📊 <b>Par:</b> <code>${escapeHtml(ctx.pair)}</code>
🏦 <b>Exchange:</b> <code>${escapeHtml(ctx.exchange)}</code>
⏰ <b>Hora:</b> ${timestamp} (Madrid)

🔎 <b>Motivo:</b> <code>${escapeHtml(reasonLabel)}</code>
🧭 <b>TTL:</b> <code>${ctx.ttlMinutes}m</code>
🆔 <b>Watch ID:</b> <code>${ctx.watchId}</code>

<i>Se re-evaluará la entrada si las condiciones mejoran.</i>
━━━━━━━━━━━━━━━━━━━`;

    await this.sendAlertWithSubtype(message, "trades", "trade_buy");
  }

  async sendHybridGuardReentrySignal(ctx: {
    pair: string;
    exchange: string;
    reason: "ANTI_CRESTA" | "MTF_STRICT";
    watchId: number;
    currentPrice: number;
  }): Promise<void> {
    const env = environment.envTag || "UNKNOWN";
    const timestamp = new Date().toLocaleTimeString('es-ES', {
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'Europe/Madrid'
    });

    const reasonLabel = ctx.reason === 'MTF_STRICT' ? 'MTF Estricto' : 'Anti-Cresta';
    const message = `🟦 <b>HYBRID GUARD - RE-ENTRY SEÑAL</b>
━━━━━━━━━━━━━━━━━━━
<code>[${env}]</code>

📊 <b>Par:</b> <code>${escapeHtml(ctx.pair)}</code>
🏦 <b>Exchange:</b> <code>${escapeHtml(ctx.exchange)}</code>
⏰ <b>Hora:</b> ${timestamp} (Madrid)

🔎 <b>Watch:</b> <code>${ctx.watchId}</code>
✅ <b>Condición:</b> <code>${escapeHtml(reasonLabel)}</code>
💵 <b>Precio:</b> <code>$${Number(ctx.currentPrice).toFixed(2)}</code>

<i>Re-entry candidato: el motor intentará BUY si pasa Smart-Guard.</i>
━━━━━━━━━━━━━━━━━━━`;

    await this.sendAlertWithSubtype(message, "trades", "trade_buy");
  }

  async sendHybridGuardOrderExecuted(ctx: {
    pair: string;
    exchange: string;
    reason: "ANTI_CRESTA" | "MTF_STRICT";
    watchId: number;
    price: number;
    volume: string;
  }): Promise<void> {
    const env = environment.envTag || "UNKNOWN";
    const timestamp = new Date().toLocaleTimeString('es-ES', {
      hour: '2-digit',
      minute: '2-digit',
      timeZone: 'Europe/Madrid'
    });

    const reasonLabel = ctx.reason === 'MTF_STRICT' ? 'MTF Estricto' : 'Anti-Cresta';
    const message = `🟩 <b>HYBRID GUARD - BUY EJECUTADO</b>
━━━━━━━━━━━━━━━━━━━
<code>[${env}]</code>

📊 <b>Par:</b> <code>${escapeHtml(ctx.pair)}</code>
🏦 <b>Exchange:</b> <code>${escapeHtml(ctx.exchange)}</code>
⏰ <b>Hora:</b> ${timestamp} (Madrid)

🔎 <b>Watch:</b> <code>${ctx.watchId}</code>
✅ <b>Re-entry:</b> <code>${escapeHtml(reasonLabel)}</code>
💵 <b>Precio:</b> <code>$${Number(ctx.price).toFixed(2)}</code>
📦 <b>Cantidad:</b> <code>${escapeHtml(ctx.volume)}</code>

━━━━━━━━━━━━━━━━━━━`;

    await this.sendAlertWithSubtype(message, "trades", "trade_buy");
  }

  /**
   * Send a detailed BUY execution snapshot to Telegram.
   * Toggle: botConfig.buySnapshotAlertsEnabled (default true)
   */
  async sendBuyExecutedSnapshot(ctx: {
    pair: string;
    exchange: string;
    price: number;
    volume: string;
    totalUsd: number;
    orderId?: string;
    lotId?: string;
    strategy: string;
    regime?: string;
    confidence: number;
    signalsCount?: number;
    signalReason?: string;
    decisionId?: string;
    ema10?: number;
    ema20?: number;
    macdHistSlope?: number;
    volumeRatio?: number;
    priceVsEma20Pct?: number;
    expansion?: {
      score: number;
      isExpansion: boolean;
      confidence: number;
      reasons: string[];
    } | null;
    antiCrestaStatus: 'passed' | 'watch_released' | 'not_triggered';
    watchId?: number;
  }): Promise<void> {
    const botConfig = await storage.getBotConfig();
    if (!(botConfig as any)?.buySnapshotAlertsEnabled) {
      log(`[BUY_SNAPSHOT_TELEGRAM] ${ctx.pair}: toggle disabled, skip`, "trading");
      return;
    }

    const env = environment.envTag || "UNKNOWN";
    const timestamp = new Date().toLocaleTimeString('es-ES', {
      hour: '2-digit', minute: '2-digit', second: '2-digit',
      timeZone: 'Europe/Madrid',
    });

    const expansionLine = ctx.expansion
      ? `score=${ctx.expansion.score} isExp=${ctx.expansion.isExpansion} conf=${ctx.expansion.confidence}% [${ctx.expansion.reasons.slice(0, 3).join(',')}]`
      : 'N/A (insufficient candles)';

    const antiCrestaLine =
      ctx.antiCrestaStatus === 'watch_released' ? `✅ Watch liberado (watchId=${ctx.watchId})` :
      ctx.antiCrestaStatus === 'passed'         ? '✅ Sin restricción' :
                                                  '✅ No activado';

    const snapshot: Record<string, string> = {
      pair:            ctx.pair,
      exchange:        ctx.exchange,
      price:           `$${Number(ctx.price).toFixed(4)}`,
      volume:          ctx.volume,
      totalUsd:        `$${ctx.totalUsd.toFixed(2)}`,
      strategy:        ctx.strategy,
      regime:          ctx.regime ?? 'N/A',
      confidence:      `${(ctx.confidence * 100).toFixed(0)}%`,
      signals:         ctx.signalsCount != null ? String(ctx.signalsCount) : 'N/A',
      decisionId:      ctx.decisionId ?? 'N/A',
      ema10:           ctx.ema10   != null ? ctx.ema10.toFixed(4)          : 'N/A',
      ema20:           ctx.ema20   != null ? ctx.ema20.toFixed(4)          : 'N/A',
      macdHistSlope:   ctx.macdHistSlope   != null ? ctx.macdHistSlope.toFixed(6)   : 'N/A',
      volumeRatio:     ctx.volumeRatio     != null ? `${ctx.volumeRatio.toFixed(2)}x` : 'N/A',
      priceVsEma20:    ctx.priceVsEma20Pct != null ? `${(ctx.priceVsEma20Pct * 100).toFixed(3)}%` : 'N/A',
      expansion:       expansionLine,
      antiCresta:      antiCrestaLine,
    };
    if (ctx.orderId) snapshot.orderId = ctx.orderId;
    if (ctx.lotId)   snapshot.lotId   = ctx.lotId;

    log(`[BUY_SNAPSHOT_BUILD] ${ctx.pair}: reasons=[${ctx.expansion?.reasons?.join(',') ?? 'N/A'}] score=${ctx.expansion?.score ?? 0}`, "trading");

    const message = `🟢 <b>COMPRA EJECUTADA — SNAPSHOT</b>
━━━━━━━━━━━━━━━━━━━
<code>[${env}]</code>

📊 <b>Par:</b> <code>${escapeHtml(ctx.pair)}</code>
🏦 <b>Exchange:</b> <code>${escapeHtml(ctx.exchange)}</code>
⏰ <b>Hora:</b> ${timestamp} (Madrid)
💵 <b>Precio:</b> <code>$${Number(ctx.price).toFixed(4)}</code>
📦 <b>Cantidad:</b> <code>${escapeHtml(ctx.volume)}</code>
💰 <b>Total:</b> <code>$${ctx.totalUsd.toFixed(2)}</code>

🎯 <b>MOTIVO DE COMPRA</b>
• Estrategia: <code>${escapeHtml(ctx.strategy)}</code>
• Régimen: <code>${escapeHtml(ctx.regime ?? 'N/A')}</code>
• Confianza: <code>${(ctx.confidence * 100).toFixed(0)}%</code>
• Señales: ${ctx.signalsCount ?? '?'}

📈 <b>SNAPSHOT TÉCNICO</b>
• EMA10/EMA20: <code>${ctx.ema10?.toFixed(4) ?? 'N/A'} / ${ctx.ema20?.toFixed(4) ?? 'N/A'}</code>
• MACD slope: <code>${ctx.macdHistSlope?.toFixed(6) ?? 'N/A'}</code>
• VolumeRatio: <code>${ctx.volumeRatio?.toFixed(2) ?? 'N/A'}x</code>
• PriceVsEMA20: <code>${ctx.priceVsEma20Pct != null ? (ctx.priceVsEma20Pct * 100).toFixed(3) + '%' : 'N/A'}</code>
• Expansion: <code>${escapeHtml(expansionLine)}</code>
• Anti-Cresta: ${antiCrestaLine}

📋 <b>SNAPSHOT COMPLETO:</b>
<pre>${escapeHtml(JSON.stringify(snapshot, null, 2))}</pre>
━━━━━━━━━━━━━━━━━━━
<i>CHESTER BOT - BUY Snapshot</i>`;

    log(`[BUY_SNAPSHOT_TELEGRAM] ${ctx.pair}: orderId=${ctx.orderId ?? 'N/A'} sending snapshot`, "trading");
    await this.sendAlertWithSubtype(message, "trades", "trade_buy");
  }

  async sendSystemStatus(isActive: boolean, strategy: string) {
    const emoji = isActive ? "✅" : "⏸️";
    const status = isActive ? "EN LÍNEA" : "PAUSADO";
    const message = `
${emoji} *Estado del Sistema*

*Status:* ${status}
*Estrategia:* ${strategy}

_KrakenBot.AI - Monitoreo_
    `.trim();

    await this.sendAlertWithSubtype(message, "system", "system_bot_started");
  }

  async sendBalanceAlert(title: string, description: string) {
    const message = `
💰 *${title}*

${description}

_KrakenBot.AI - Balance_
    `.trim();

    await this.sendAlertWithSubtype(message, "balance", "balance_exposure");
  }
}

export const telegramService = new TelegramService();
