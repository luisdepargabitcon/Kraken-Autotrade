/**
 * API Routes for the Institutional DCA module.
 * All endpoints under /api/institutional-dca/*
 * Completely isolated from the main bot routes.
 */
import type { Express } from "express";
import { InvalidIdcaConfigPatch, parseIdcaConfigPatch, preserveIdcaJsonPatch } from "./idcaConfigPatch";
import { describeIdcaEntryPolicy } from "../services/institutionalDca/IdcaEntryPolicy";
import { resolveIdcaExitPolicy, getIdcaCandidateLastDiagnostics } from "../services/institutionalDca/IdcaSmartExitPolicy";
import * as repo from "../services/institutionalDca/IdcaRepository";
import * as engine from "../services/institutionalDca/IdcaEngine";
import * as telegram from "../services/institutionalDca/IdcaTelegramNotifier";
import * as exitRepo from "../services/institutionalDca/IdcaExitInstructionRepository";
import {
  sendInstructionCreatedTelegram,
  sendInstructionCancelledTelegram,
  executeExitInstruction,
} from "../services/institutionalDca/IdcaExitExecutor";
import { INSTITUTIONAL_DCA_ALLOWED_PAIRS } from "@shared/schema";
import { serverLogsService } from "../services/serverLogsService";
import { isIdcaLine, parseIdcaLog } from "../services/institutionalDca/idcaLogParser";
import { getEffectiveEntryConfig, ENTRY_SLIDER_DEFAULTS, type EntryUiConfig } from "../services/institutionalDca/IdcaSliderConfig";
import { checkMarketDataHealth, computeEntryDataHealth } from "../services/institutionalDca/IdcaMarketDataHealthService";
import { getVwapAnchor } from "../services/institutionalDca/IdcaRepository";
import { parseDynamicDistanceConfig } from "../services/institutionalDca/IdcaDynamicDistanceService";
import { computeATRPct } from "../services/institutionalDca/IdcaSmartLayer";
import { evaluateIdcaEntryConfluence } from "../services/institutionalDca/IdcaConfluenceEngine";
import { resolveIdcaRequiredDistance } from "../services/institutionalDca/IdcaDistanceResolver";
import { resolveIdcaDynamicRebound, getDefaultDynamicReboundConfig } from "../services/institutionalDca/IdcaDynamicReboundResolver";
import { TrailingBuyManager } from "../services/institutionalDca/TrailingBuyManager";
import { evaluateMarketMetricsAdvisory } from "../services/marketMetrics/marketMetricsAdvisory";
import { isSafeProfile } from "../config/safeProfile";
import { ExchangeFactory } from "../services/exchanges/ExchangeFactory";
import type { IdcaEntryMode, IdcaReboundState, IdcaReboundSource, IdcaTbPath } from "../services/institutionalDca/IdcaTypes";

const PREFIX = "/api/institutional-dca";

/**
 * qa_readonly: contexto de mercado degradado explícito — la fuente de venue
 * está aislada por diseño del perfil (ExchangeFactory no se inicializa) y el
 * precio vivo no puede obtenerse. 503 sanitizado, sin stack ni conexión
 * externa; jamás se crea exchange ni se intenta socket. reason:
 *   - source_isolated    → la fuente está aislada/no inicializada (esperado)
 *   - source_unavailable → inicializada pero el precio vivo falló
 */
function marketContextIsolated503(res: any, reason: "source_isolated" | "source_unavailable") {
  return res.status(503).json({
    error: "market_data_isolated",
    degraded: true,
    profile: "qa_readonly",
    reason,
  });
}

/**
 * true si la fuente de datos de mercado está aislada por el perfil seguro
 * (exchange de datos no inicializado). Solo lectura de estado en memoria —
 * nunca inicializa ni conecta nada.
 */
function marketDataSourceIsolated(): boolean {
  try {
    return !ExchangeFactory.getDataExchange().isInitialized();
  } catch {
    return true;
  }
}

/**
 * Enrich a list of cycles with VWAP anchor data from DB.
 * Mirrors the same anchor source the engine uses (vwapAnchorMemory).
 * Does NOT require vwapEnabled — if DB has an anchor, it is shown.
 */
async function enrichCyclesWithAnchor(cycles: any[]): Promise<any[]> {
  return Promise.all(cycles.map(async (cycle: any) => {
    const meta = cycle.basePriceMetaJson && typeof cycle.basePriceMetaJson === "object" ? cycle.basePriceMetaJson : null;
    let anchorPrice: number | null = meta?.cycleAnchorPrice ?? null;
    let anchorSource: string | null = anchorPrice ? "vwap_anchor" : null;
    let anchorTs: string | null = null;
    let anchorAgeHours: number | null = null;
    if (!anchorPrice) {
      try {
        const dbAnchor = await getVwapAnchor(cycle.pair);
        if (dbAnchor && dbAnchor.anchor_price > 0) {
          anchorPrice = dbAnchor.anchor_price;
          anchorSource = "vwap_anchor";
          anchorTs = dbAnchor.set_at ? new Date(dbAnchor.set_at).toISOString() : null;
          anchorAgeHours = dbAnchor.set_at
            ? Math.round((Date.now() - dbAnchor.set_at) / (1000 * 60 * 60) * 10) / 10
            : null;
          console.log(`[IDCA][CYCLE_DTO_ANCHOR] pair=${cycle.pair} cycleId=${cycle.id} price=${anchorPrice} source=vwap_anchor origin=db_vwap_anchor ageHours=${anchorAgeHours}`);
        } else {
          console.log(`[IDCA][CYCLE_DTO_ANCHOR] pair=${cycle.pair} cycleId=${cycle.id} price=null origin=none reason=no_db_vwap_anchor`);
        }
      } catch (_err) { /* no anchor available */ }
    } else {
      console.log(`[IDCA][CYCLE_DTO_ANCHOR] pair=${cycle.pair} cycleId=${cycle.id} price=${anchorPrice} origin=basePriceMetaJson`);
    }
    // Strip legacy snake_case anchor fields to avoid conflicts
    const { cycle_anchor_price, cycle_anchor_source, cycle_anchor_timestamp, cycle_anchor_age_hours, cycle_anchor_is_frozen, cycle_anchor_label, ...cleanCycle } = cycle;
    return {
      ...cleanCycle,
      cycleAnchorPrice: anchorPrice,
      cycleAnchorSource: anchorSource,
      cycleAnchorLabel: anchorSource === "vwap_anchor" ? "VWAP anclado" : anchorSource ? anchorSource.replace(/_/g, " ") : null,
      cycleAnchorTimestamp: anchorTs,
      cycleAnchorAgeHours: anchorAgeHours,
      cycleAnchorIsFrozen: anchorPrice != null,
      // Same evidence-backed certainty as detail, not merely a persisted flag.
      accountingCertainty: await repo.getCycleAccountingCertainty(cycle),
    };
  }));
}

export function registerInstitutionalDcaRoutes(app: Express): void {

  // ─── Trading Engine Controls ───────────────────────────────────

  app.get(`${PREFIX}/controls`, async (_req, res) => {
    try {
      const controls = await repo.getTradingEngineControls();
      res.json(controls);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.patch(`${PREFIX}/controls`, async (req, res) => {
    try {
      const updated = await repo.updateTradingEngineControls(req.body);
      
      // Handle IDCA toggle change
      if (req.body.institutionalDcaEnabled !== undefined) {
        if (req.body.institutionalDcaEnabled) {
          const config = await repo.getIdcaConfig();
          if (config.mode !== "disabled") {
            await engine.startScheduler();
          }
        } else {
          engine.stopScheduler();
        }
      }

      res.json(updated);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // ─── IDCA Config ───────────────────────────────────────────────

  app.get(`${PREFIX}/config`, async (_req, res) => {
    try {
      const config = await repo.getIdcaConfig();
      res.json(config);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.patch(`${PREFIX}/config`, async (req, res) => {
    try {
      const parsed = parseIdcaConfigPatch(req.body, "global");
      const current = await repo.getIdcaConfig();
      const patch = preserveIdcaJsonPatch(current, parsed, "global");
      // Handle mode transition separately - preserve mode for saving
      const newMode = patch.mode;
      if (newMode && newMode !== current.mode) {
        await engine.handleModeTransition(newMode as Parameters<typeof engine.handleModeTransition>[0]);
        // Mode is NOT deleted - it will be saved by updateIdcaConfig below
      }
      
      const updated = await repo.updateIdcaConfig(patch);
      res.json(updated);
    } catch (e: any) {
      res.status(e instanceof InvalidIdcaConfigPatch ? 400 : 500).json({ error: e.message });
    }
  });

  // ─── Config efectiva (auditoria de runtime) ──────────────────────────────

  app.get(`${PREFIX}/config/effective`, async (_req, res) => {
    try {
      const config = await repo.getIdcaConfig();
      const pairs = ["BTC/USD", "ETH/USD"] as const;

      const pairsData = await Promise.all(pairs.map(async (pair) => {
        const assetConfig = await repo.getAssetConfig(pair);
        const derived = getEffectiveEntryConfig(config, pair);

        const stored = ((config.entryUiJson ?? {}) as Partial<EntryUiConfig>);
        const entryUi: EntryUiConfig = { ...ENTRY_SLIDER_DEFAULTS, ...stored };

        const legacyMinDipPct  = parseFloat(String(assetConfig?.minDipPct   ?? "1.50"));
        const legacyReboundPct = parseFloat(String(assetConfig?.reboundMinPct ?? "0.30"));
        const legacyIgnored    = Math.abs(derived.effectiveMinDipPct - legacyMinDipPct) > 0.01;
        const advancedOverrideActive = !!(
          assetConfig?.vwapEnabled && assetConfig?.vwapDynamicSafetyEnabled
        );

        const policy = describeIdcaEntryPolicy(config, config.mode);
        const controller = policy.effective.version === "v2_candidate" && assetConfig ? engine.getEngineEntrySignalController(pair, config, assetConfig, config.mode) : undefined;
        const signal = controller ? await controller.inspect() : { status: "legacy", reason: policy.reason };
        const route = (assetConfig?.trailingBuyLevel1ConfigJson as any)?.enabled ? "level_1" : assetConfig?.vwapEnabled ? "vwap_anchor" : "initial_entry";
        // Contract D — real exit-policy readback: resolved by the same engine
        // code the consumer uses (resolveIdcaExitPolicy over the persisted row),
        // with the last candidate diagnostics when they exist in this process.
        // Never fabricated: absent diagnostics are reported as unavailable.
        const exitResolved = resolveIdcaExitPolicy(config, config.mode);
        const exitDiag = getIdcaCandidateLastDiagnostics(pair);
        const exitPolicy = {
          persisted: ((config.entryUiJson ?? {}) as any).exitPolicy ?? null,
          effective: exitResolved.effective,
          version: exitResolved.version,
          reasons: exitResolved.reasons,
          asOf: new Date().toISOString(),
          source: "resolveIdcaExitPolicy:institutional_dca_config.entryUiJson",
          diagnostics: exitDiag ?? null,
          diagnosticsAvailable: exitDiag != null,
        };
        return {
          pair,
          entryPolicy: { ...policy, pair, route, signal },
          exitPolicy,
          source: policy.effective.version === "v2_candidate" && assetConfig?.ladderAtrpEnabled ? "atrp_candidate" : "sliders",
          entryUi,
          derived,
          legacy: {
            minDipPct:     legacyMinDipPct,
            reboundMinPct: legacyReboundPct,
          },
          legacyIgnored,
          advancedOverrideActive,
        };
      }));

      res.json({ success: true, mode: config.mode, pairs: pairsData });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // ─── Telegram Trailing Buy Policy (deep merge del sub-bloque trailingBuy) ──

  app.patch(`${PREFIX}/config/telegram-trailing-buy`, async (req, res) => {
    try {
      const current = await repo.getIdcaConfig();
      const toggles = ((current.telegramAlertTogglesJson ?? {}) as Record<string, unknown>);
      const currentTb = ((toggles.trailingBuy ?? {}) as Record<string, unknown>);
      const updated = await repo.updateIdcaConfig({
        telegramAlertTogglesJson: {
          ...toggles,
          trailingBuy: { ...currentTb, ...req.body },
        } as any,
      });
      const result = ((updated.telegramAlertTogglesJson as Record<string, unknown> | null)?.trailingBuy ?? {});
      res.json(result);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // ─── Asset Configs ─────────────────────────────────────────────

  app.get(`${PREFIX}/asset-configs`, async (_req, res) => {
    try {
      const configs = await repo.getAssetConfigs();
      res.json(configs);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.get(`${PREFIX}/asset-configs/:pair`, async (req, res) => {
    try {
      const pair = decodeURIComponent(req.params.pair);
      const config = await repo.getAssetConfig(pair);
      if (!config) return res.status(404).json({ error: "Asset config not found" });
      res.json(config);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.patch(`${PREFIX}/asset-configs/:pair`, async (req, res) => {
    try {
      const pair = decodeURIComponent(req.params.pair);
      if (!INSTITUTIONAL_DCA_ALLOWED_PAIRS.includes(pair as any)) {
        return res.status(400).json({ error: `Pair ${pair} not allowed. Allowed: ${INSTITUTIONAL_DCA_ALLOWED_PAIRS.join(", ")}` });
      }
      const parsed = parseIdcaConfigPatch(req.body, "asset");
      const patch = preserveIdcaJsonPatch(await repo.getAssetConfig(pair), parsed, "asset");
      const updated = await repo.upsertAssetConfig(pair, patch);
      res.json(updated);
    } catch (e: any) {
      res.status(e instanceof InvalidIdcaConfigPatch ? 400 : 500).json({ error: e.message });
    }
  });

  // ─── Summary / Dashboard ──────────────────────────────────────

  app.get(`${PREFIX}/summary`, async (_req, res) => {
    try {
      const config = await repo.getIdcaConfig();
      const schedulerMode = config.mode;
      const effectiveMode = schedulerMode === "disabled" ? "simulation" : schedulerMode;
      const summary = await repo.getModuleSummary(effectiveMode);

      // FASE 8: Siempre calcular ciclos live para mostrar warning si scheduler != live
      let liveCyclesCount = summary.activeCyclesCount;
      let liveCapitalUsedUsd = summary.capitalUsedUsd;
      if (effectiveMode !== "live") {
        const liveCycles = await repo.getAllActiveCycles("live");
        liveCyclesCount = liveCycles.length;
        liveCapitalUsedUsd = liveCycles.reduce(
          (acc, c) => acc + parseFloat(String(c.capitalUsedUsd || "0")), 0
        );
      }

      const enrichedCycles = await enrichCyclesWithAnchor(summary.cycles ?? []);
      res.json({
        ...summary,
        cycles: enrichedCycles,
        schedulerMode,
        liveCyclesCount,
        liveCapitalUsedUsd,
        hasLiveCyclesWithSimulationScheduler: liveCyclesCount > 0 && effectiveMode !== "live",
      });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // ─── Cycles ────────────────────────────────────────────────────

  app.get(`${PREFIX}/cycles`, async (req, res) => {
    try {
      const { mode, pair, status, limit, offset } = req.query;
      const cycles = await repo.getCycles({
        mode: mode as string,
        pair: pair as string,
        status: status as string,
        limit: limit ? parseInt(limit as string) : 50,
        offset: offset ? parseInt(offset as string) : 0,
      });
      res.json(await enrichCyclesWithAnchor(cycles));
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.get(`${PREFIX}/cycles/active`, async (req, res) => {
    try {
      const mode = req.query.mode as string;
      const cycles = await repo.getAllActiveCycles(mode);
      res.json(await enrichCyclesWithAnchor(cycles));
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.get(`${PREFIX}/cycles/:id`, async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const cycle = await repo.getCycleById(id);
      if (!cycle) return res.status(404).json({ error: "Cycle not found" });
      const orders = await repo.getOrdersByCycle(id);
      // Accounting certainty contract: consumers must not present aggregates or PnL as confirmed when uncertain.
      const accountingCertainty = await repo.getCycleAccountingCertainty(cycle, orders);
      res.json({ ...cycle, orders, accountingCertainty });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // ─── Orders ────────────────────────────────────────────────────

  app.get(`${PREFIX}/orders`, async (req, res) => {
    try {
      const { mode, pair, limit, offset } = req.query;
      const orders = await repo.getOrderHistory({
        mode: mode as string,
        pair: pair as string,
        limit: limit ? parseInt(limit as string) : 50,
        offset: offset ? parseInt(offset as string) : 0,
      });
      res.json(orders);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.delete(`${PREFIX}/orders/:id`, async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      if (isNaN(id)) return res.status(400).json({ error: "ID inválido" });

      const deleted = await repo.deleteOrder(id);
      if (!deleted) return res.status(404).json({ error: "Orden no encontrada" });

      res.json({ success: true, deleted: true, orderId: id });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.delete(`${PREFIX}/orders`, async (req, res) => {
    try {
      const { mode, cycleId } = req.query;

      let deletedCount = 0;
      if (cycleId) {
        deletedCount = await repo.deleteOrdersByCycle(parseInt(cycleId as string));
      } else {
        deletedCount = await repo.deleteAllOrders(mode as string | undefined);
      }

      await repo.createEvent({
        mode: mode as string || "all",
        eventType: "orders_bulk_deleted",
        severity: "warn",
        message: `${deletedCount} órdenes eliminadas${mode ? ` en modo ${mode}` : ""}${cycleId ? ` para ciclo ${cycleId}` : ""}`,
      });

      res.json({ success: true, deletedCount, mode, cycleId });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // ─── Events ────────────────────────────────────────────────────

  function parseQueryDate(raw: string | undefined): Date | undefined {
    if (!raw) return undefined;
    // URL query string decodes '+' as ' ' — restore it for timezone offsets
    const fixed = raw.replace(/ /g, '+');
    const d = new Date(fixed);
    return isNaN(d.getTime()) ? undefined : d;
  }

  // Diagnostic endpoint — NO filters, for curl verification
  app.get(`${PREFIX}/events/debug`, async (_req, res) => {
    try {
      const total = await repo.getEventsCount({});
      const latest = await repo.getEvents({ limit: 5, orderBy: 'createdAt', orderDirection: 'desc' });
      res.json({
        totalEvents: total,
        latestEvents: latest.map((event: any) => ({
          id: event.id, eventType: event.eventType, severity: event.severity,
          pair: event.pair, mode: event.mode, createdAt: event.createdAt,
          message: (event.message || '').slice(0, 120),
        })),
      });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Diagnostic endpoint — BTC/USD specific (P3 investigation)
  app.get(`${PREFIX}/events/debug/btc`, async (_req, res) => {
    try {
      const btcAsset = await repo.getAssetConfig('BTC/USD');
      const btcEvents = await repo.getEvents({ pair: 'BTC/USD', limit: 5, orderBy: 'createdAt', orderDirection: 'desc' });
      const btcCount  = await repo.getEventsCount({ pair: 'BTC/USD' });
      res.json({
        assetConfig: btcAsset
          ? { pair: btcAsset.pair, enabled: btcAsset.enabled, dipReference: btcAsset.dipReference, vwapEnabled: btcAsset.vwapEnabled }
          : null,
        eventsInDb: btcCount,
        latestEvents: btcEvents.map((event: any) => ({
          id: event.id, eventType: event.eventType, pair: event.pair,
          createdAt: event.createdAt, message: (event.message || '').slice(0, 120),
        })),
      });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.get(`${PREFIX}/events`, async (req, res) => {
    try {
      const { 
        cycleId, eventType, mode, pair, severity, 
        dateFrom, dateTo, limit, offset, orderBy, orderDirection 
      } = req.query;
      
      const filters = {
        cycleId: cycleId ? parseInt(cycleId as string) : undefined,
        eventType: eventType as string,
        mode: mode as string,
        pair: pair as string,
        severity: severity as string,
        dateFrom: parseQueryDate(dateFrom as string),
        dateTo: parseQueryDate(dateTo as string),
        limit: limit ? parseInt(limit as string) : 100,
        offset: offset ? parseInt(offset as string) : 0,
        orderBy: (orderBy as 'createdAt' | 'severity') || 'createdAt',
        orderDirection: (orderDirection as 'asc' | 'desc') || 'desc',
      };
      
      const events = await repo.getEvents(filters);
      console.log(`[IDCA][EVENTS_API] count=${events.length} severity=${severity || '-'} mode=${mode || '-'} type=${eventType || '-'} dateFrom=${dateFrom || '-'}`);
      
      res.json(events);
    } catch (e: any) {
      console.error(`[IDCA][EVENTS_API] ERROR: ${e.message}`);
      res.status(500).json({ error: e.message });
    }
  });

  app.get(`${PREFIX}/events/count`, async (req, res) => {
    try {
      const { cycleId, eventType, mode, pair, severity, dateFrom, dateTo } = req.query;
      
      const count = await repo.getEventsCount({
        cycleId: cycleId ? parseInt(cycleId as string) : undefined,
        eventType: eventType as string,
        mode: mode as string,
        pair: pair as string,
        severity: severity as string,
        dateFrom: parseQueryDate(dateFrom as string),
        dateTo: parseQueryDate(dateTo as string),
      });
      
      res.json({ count });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.post(`${PREFIX}/events/purge`, async (req, res) => {
    try {
      const { retentionDays = 7, batchSize = 500 } = req.body;
      if (typeof retentionDays !== 'number' || retentionDays < 1) {
        return res.status(400).json({ error: 'retentionDays must be a positive number' });
      }
      
      const deletedCount = await repo.purgeOldEvents(retentionDays, batchSize);
      
      res.json({ 
        success: true, 
        deletedCount, 
        retentionDays,
        message: `Purged ${deletedCount} IDCA events older than ${retentionDays} days`
      });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // ─── Simulation Wallet ─────────────────────────────────────────

  app.get(`${PREFIX}/simulation/wallet`, async (_req, res) => {
    try {
      const wallet = await repo.getSimulationWallet();
      res.json(wallet);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.post(`${PREFIX}/simulation/reset`, async (req, res) => {
    try {
      const { initialBalance } = req.body;
      const result = await repo.resetSimulation(initialBalance);

      await repo.createEvent({
        mode: "simulation",
        eventType: "simulation_reset",
        severity: "info",
        message: `Simulation reset: ${result.cyclesClosed} cycles, ${result.ordersDeleted} orders, ${result.eventsDeleted} events deleted. Wallet reset to $${(initialBalance || 10000).toFixed(2)}`,
      });

      res.json(result);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // ─── Backtests ─────────────────────────────────────────────────

  app.get(`${PREFIX}/backtests`, async (_req, res) => {
    try {
      const backtests = await repo.getBacktests(20);
      res.json(backtests);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // ─── Import Position ─────────────────────────────────────────────

  app.get(`${PREFIX}/importable-status`, async (_req, res) => {
    try {
      const config = await repo.getIdcaConfig();
      const mode = config.mode === "disabled" ? "simulation" : config.mode;
      const status = await repo.getImportableStatus(mode);
      res.json({ mode, pairs: status });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.get(`${PREFIX}/exchange-fee-presets`, async (_req, res) => {
    try {
      const { EXCHANGE_FEE_PRESETS, DEFAULT_EXCHANGE } = await import("../services/institutionalDca/IdcaExchangeFeePresets");
      res.json({ presets: EXCHANGE_FEE_PRESETS, defaultExchange: DEFAULT_EXCHANGE });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.post(`${PREFIX}/import-position`, async (req, res) => {
    try {
      const {
        pair, quantity, avgEntryPrice, capitalUsedUsd, sourceType, soloSalida,
        notes, openedAt, feesPaidUsd,
        isManualCycle, exchangeSource, estimatedFeePct, estimatedFeeUsd,
        feesOverrideManual, warningAcknowledged,
      } = req.body;

      // Validation
      if (!pair || !quantity || !avgEntryPrice) {
        return res.status(400).json({ error: "Campos requeridos: pair, quantity, avgEntryPrice" });
      }
      if (!["BTC/USD", "ETH/USD"].includes(pair)) {
        return res.status(400).json({ error: `Par no permitido: ${pair}. Solo BTC/USD o ETH/USD.` });
      }
      if (quantity <= 0 || avgEntryPrice <= 0) {
        return res.status(400).json({ error: "quantity y avgEntryPrice deben ser positivos." });
      }
      const validSources = ["manual", "normal_bot", "exchange", "external"];
      if (sourceType && !validSources.includes(sourceType)) {
        return res.status(400).json({ error: `sourceType inválido. Permitidos: ${validSources.join(", ")}` });
      }

      const cycle = await engine.importPosition({
        pair,
        quantity: parseFloat(quantity),
        avgEntryPrice: parseFloat(avgEntryPrice),
        capitalUsedUsd: capitalUsedUsd ? parseFloat(capitalUsedUsd) : undefined,
        sourceType: sourceType || "manual",
        soloSalida: soloSalida ?? true,
        notes: notes || undefined,
        openedAt: openedAt || undefined,
        feesPaidUsd: feesPaidUsd ? parseFloat(feesPaidUsd) : undefined,
        isManualCycle: isManualCycle ?? false,
        exchangeSource: exchangeSource || "revolut_x",
        estimatedFeePct: estimatedFeePct != null ? parseFloat(estimatedFeePct) : undefined,
        estimatedFeeUsd: estimatedFeeUsd != null ? parseFloat(estimatedFeeUsd) : undefined,
        feesOverrideManual: feesOverrideManual ?? false,
        warningAcknowledged: warningAcknowledged ?? false,
      });

      res.json({ success: true, cycle });
    } catch (e: any) {
      res.status(400).json({ error: e.message });
    }
  });

  app.patch(`${PREFIX}/cycles/:id/solo-salida`, async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const cycle = await repo.getCycleById(id);
      if (!cycle) return res.status(404).json({ error: "Ciclo no encontrado" });
      if (!cycle.isImported) return res.status(400).json({ error: "Solo se puede cambiar soloSalida en ciclos importados" });
      if (cycle.status === "closed") return res.status(400).json({ error: "El ciclo ya está cerrado" });

      const soloSalida = req.body.soloSalida;
      if (typeof soloSalida !== "boolean") return res.status(400).json({ error: "soloSalida debe ser booleano" });

      // First update the flag
      await repo.updateCycle(id, { soloSalida });

      // When switching to gestión completa, rehydrate all derived fields
      // so the cycle behaves identically to a normal cycle
      if (!soloSalida) {
        const rehydrated = await engine.rehydrateImportedCycle(id);
        return res.json(rehydrated);
      }

      const updated = await repo.getCycleById(id);
      res.json(updated);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // ─── Toggle TimeStop (manual per-cycle override) ─────────────────

  app.patch(`${PREFIX}/cycles/:id/time-stop`, async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      const cycle = await repo.getCycleById(id);
      if (!cycle) return res.status(404).json({ error: "Ciclo no encontrado" });
      if (cycle.status === "closed") return res.status(400).json({ error: "El ciclo ya está cerrado" });

      const disabled = req.body.disabled;
      if (typeof disabled !== "boolean") return res.status(400).json({ error: "disabled debe ser booleano" });

      // Parse existing exitOverridesJson
      const overrides = typeof cycle.exitOverridesJson === "string"
        ? JSON.parse(cycle.exitOverridesJson)
        : (cycle.exitOverridesJson || {});

      // Update timeStopDisabled
      overrides.timeStopDisabled = disabled;
      overrides.timeStopDisabledAt = disabled ? new Date().toISOString() : null;
      overrides.timeStopDisabledBy = disabled ? "manual" : null;

      await repo.updateCycle(id, { exitOverridesJson: overrides });

      // Create event
      const eventType = disabled ? "time_stop_disabled" : "time_stop_enabled";
      const message = disabled
        ? "TimeStop desactivado manualmente: este ciclo ya no cerrará automáticamente por duración."
        : "TimeStop reactivado: este ciclo volverá a usar cierre automático por duración.";

      await repo.createEvent({
        cycleId: id,
        pair: cycle.pair,
        mode: cycle.mode,
        eventType: "cycle_management",
        message: message,
        payloadJson: {
          timeStopDisabled: disabled,
          timeStopDisabledAt: overrides.timeStopDisabledAt,
          timeStopDisabledBy: overrides.timeStopDisabledBy,
        },
      });

      // Send Telegram alert
      if (disabled) {
        await telegram.alertTimeStopDisabled(cycle);
      } else {
        await telegram.alertTimeStopEnabled(cycle);
      }

      const updated = await repo.getCycleById(id);
      res.json(updated);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // ─── Telegram Status & Test ────────────────────────────────────

  app.get(`${PREFIX}/telegram/status`, async (_req, res) => {
    try {
      const status = await telegram.getTelegramStatus();
      res.json(status);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.post(`${PREFIX}/telegram/test`, async (_req, res) => {
    try {
      const status = await telegram.getTelegramStatus();
      if (!status.enabled) {
        return res.status(400).json({ error: "Telegram IDCA no está habilitado (telegram_enabled=false en config IDCA)" });
      }
      if (!status.chatIdConfigured) {
        return res.status(400).json({ error: "No hay telegram_chat_id configurado en config IDCA" });
      }
      if (!status.serviceInitialized) {
        return res.status(400).json({ error: "El servicio Telegram global no está inicializado (falta token/chatId global)" });
      }
      const sent = await telegram.sendTestMessage();
      if (!sent) {
        return res.status(500).json({ error: "Mensaje de prueba enviado pero falló (revisar logs)" });
      }
      res.json({ success: true, message: "Mensaje de prueba enviado correctamente" });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // ─── Manual Buy Registration (add buy to open cycle, no real order) ──

  app.post(`${PREFIX}/cycles/:id/manual-buy`, async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      if (isNaN(id)) return res.status(400).json({ error: "ID inválido" });

      const {
        pair, price, quantity, notionalUsd, feesUsd,
        executedAt, exchange, externalOrderId, note,
        continueAutomaticManagement,
      } = req.body;

      if (!pair) return res.status(400).json({ error: "pair es requerido" });
      if (!price || price <= 0) return res.status(400).json({ error: "price debe ser > 0" });
      if (!quantity || quantity <= 0) return res.status(400).json({ error: "quantity debe ser > 0" });
      if (!notionalUsd || notionalUsd <= 0) return res.status(400).json({ error: "notionalUsd debe ser > 0" });
      if (feesUsd == null || feesUsd < 0) return res.status(400).json({ error: "feesUsd debe ser >= 0" });
      if (!executedAt) return res.status(400).json({ error: "executedAt es requerido" });

      const validExchanges = ["kraken", "revolut_x", "bit2me", "manual_external", "other"];
      if (!exchange || !validExchanges.includes(exchange)) {
        return res.status(400).json({ error: `exchange inválido. Permitidos: ${validExchanges.join(", ")}` });
      }

      const { addManualBuyToCycle } = await import("../services/institutionalDca/IdcaManualBuyService");
      const result = await addManualBuyToCycle({
        cycleId: id,
        pair,
        price: parseFloat(price),
        quantity: parseFloat(quantity),
        notionalUsd: parseFloat(notionalUsd),
        feesUsd: parseFloat(feesUsd),
        executedAt,
        exchange,
        externalOrderId: externalOrderId || null,
        note: note || null,
        continueAutomaticManagement: continueAutomaticManagement ?? true,
      });

      res.json(result);
    } catch (e: any) {
      console.error("[IDCA] manual-buy error:", e.message);
      res.status(400).json({ error: e.message });
    }
  });

  // TANGO — verificación posterior operativa de registros manuales pendientes.
  // Usa el venue REAL de Revolut X (evidencia strict); sin evidencia verificable
  // los registros permanecen pendientes — jamás se promueven por coincidencia.
  app.post(`${PREFIX}/cycles/:id/manual-buy/verify`, async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      if (isNaN(id)) return res.status(400).json({ error: "ID inválido" });
      const { verifyPendingManualBuys } = await import("../services/institutionalDca/IdcaManualBuyVerification");
      const { createRevolutXVenuePort } = await import("../services/institutionalDca/IdcaLiveOrderReconciler");
      const venue = createRevolutXVenuePort() as any;
      const summary = await verifyPendingManualBuys(venue, { cycleId: id });
      res.json(summary);
    } catch (e: any) {
      console.error("[IDCA] manual-buy verify error:", e.message);
      res.status(400).json({ error: e.message });
    }
  });

  app.post(`${PREFIX}/manual-buys/verify`, async (_req, res) => {
    try {
      const { verifyPendingManualBuys } = await import("../services/institutionalDca/IdcaManualBuyVerification");
      const { createRevolutXVenuePort } = await import("../services/institutionalDca/IdcaLiveOrderReconciler");
      const venue = createRevolutXVenuePort() as any;
      const summary = await verifyPendingManualBuys(venue, {});
      res.json(summary);
    } catch (e: any) {
      console.error("[IDCA] manual-buys verify error:", e.message);
      res.status(400).json({ error: e.message });
    }
  });

  // ─── Manual Close Cycle (sell position) ────────────────────────

  app.post(`${PREFIX}/cycles/:id/close-manual`, async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      if (isNaN(id)) return res.status(400).json({ error: "ID inválido" });

      const result = await engine.manualCloseCycle(id);

      res.json({
        success: true,
        cycleId: id,
        pair: result.cycle.pair,
        mode: result.cycle.mode,
        sellPrice: result.sellPrice,
        quantity: result.quantity,
        grossValueUsd: result.grossValueUsd,
        netValueUsd: result.netValueUsd,
        realizedPnlUsd: result.realizedPnlUsd,
        realizedPnlPct: result.realizedPnlPct,
        cycle: result.cycle,
      });
    } catch (e: any) {
      console.error('[IDCA] manualCloseCycle error:', e.message);
      res.status(500).json({ error: e.message });
    }
  });

  // ─── Delete Any Cycle (force) ───────────────────────────────────

  app.delete(`${PREFIX}/cycles/:id/force`, async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      if (isNaN(id)) return res.status(400).json({ error: "ID inválido" });

      const result = await repo.deleteCycleForce(id);

      if (!result.cycle && result.reason === 'CYCLE_NOT_FOUND') {
        return res.status(404).json({ error: "Ciclo no encontrado", reason: result.reason });
      }

      // Log event for traceability
      try {
        await repo.createEvent({
          pair: result.cycle?.pair || 'unknown',
          mode: result.cycle?.mode || 'unknown',
          eventType: 'cycle_force_deleted',
          severity: 'warn',
          message: `Ciclo #${id} (${result.cycle?.pair}) eliminado manualmente. Orders: ${result.ordersDeleted}, Events: ${result.eventsDeleted}`,
          payloadJson: {
            action: 'force_delete',
            cycleId: id,
            pair: result.cycle?.pair,
            mode: result.cycle?.mode,
            status: result.cycle?.status,
            isImported: result.cycle?.isImported,
            ordersDeleted: result.ordersDeleted,
            eventsDeleted: result.eventsDeleted,
            deletedBy: 'user',
          },
        });
      } catch (evtErr: any) {
        console.error('[IDCA] Failed to create force-delete event:', evtErr.message);
      }

      // Telegram notification
      try {
        await telegram.sendRawMessage(
          `🗑️ *Ciclo eliminado (force)*\n` +
          `Par: ${result.cycle?.pair}\n` +
          `Modo: ${result.cycle?.mode}\n` +
          `Estado: ${result.cycle?.status}\n` +
          `CycleId: ${id}\n` +
          `Órdenes eliminadas: ${result.ordersDeleted}\n` +
          `Eventos eliminados: ${result.eventsDeleted}`
        );
      } catch { /* ignore telegram errors */ }

      res.json({
        success: true,
        deleted: result.deleted,
        reason: result.reason,
        ordersDeleted: result.ordersDeleted,
        eventsDeleted: result.eventsDeleted,
        cycleId: id,
        pair: result.cycle?.pair,
        mode: result.cycle?.mode,
      });
    } catch (e: any) {
      console.error('[IDCA] deleteCycleForce error:', e.message);
      res.status(500).json({ error: e.message });
    }
  });

  // ─── Delete Manual Cycle ─────────────────────────────────────────

  app.delete(`${PREFIX}/cycles/:id/manual`, async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      if (isNaN(id)) return res.status(400).json({ error: "ID inválido" });

      const result = await repo.deleteManualCycle(id);

      if (!result.cycle && result.reason === 'CYCLE_NOT_FOUND') {
        return res.status(404).json({ error: "Ciclo no encontrado", reason: result.reason });
      }

      if (result.reason === 'NOT_MANUAL_CYCLE') {
        return res.status(400).json({
          error: "Solo se pueden eliminar ciclos manuales/importados",
          reason: result.reason,
          cycleId: id,
          isImported: result.cycle?.isImported,
          sourceType: result.cycle?.sourceType,
        });
      }

      // Log event for traceability
      if (result.deleted || result.archived) {
        try {
          await repo.createEvent({
            cycleId: result.archived ? id : null,
            pair: result.cycle?.pair || 'unknown',
            mode: result.cycle?.mode || 'unknown',
            eventType: 'manual_cycle_deleted',
            severity: 'info',
            message: result.deleted
              ? `Ciclo manual eliminado (hard delete). Orders: ${result.ordersDeleted}, Events: ${result.eventsDeleted}`
              : `Ciclo manual archivado (tiene actividad post-importación)`,
            payloadJson: {
              action: result.deleted ? 'hard_delete' : 'archive',
              cycleId: id,
              pair: result.cycle?.pair,
              reason: result.reason,
              ordersDeleted: result.ordersDeleted,
              eventsDeleted: result.eventsDeleted,
              deletedBy: 'user',
            },
          });
        } catch (evtErr: any) {
          console.error('[IDCA] Failed to create delete event:', evtErr.message);
        }

        // Telegram notification
        try {
          const action = result.deleted ? 'eliminado' : 'archivado';
          await telegram.sendRawMessage(
            `🗑️ *Ciclo manual ${action}*\n` +
            `Par: ${result.cycle?.pair}\n` +
            `CycleId: ${id}\n` +
            `Acción: ${result.reason}\n` +
            `Órdenes eliminadas: ${result.ordersDeleted}\n` +
            `Eventos eliminados: ${result.eventsDeleted}`
          );
        } catch { /* ignore telegram errors */ }
      }

      res.json({
        success: true,
        ...result,
        cycle: undefined, // Don't leak full cycle object in response
        cycleId: id,
        pair: result.cycle?.pair,
      });
    } catch (e: any) {
      console.error('[IDCA] deleteManualCycle error:', e.message);
      res.status(500).json({ error: e.message });
    }
  });

  // ─── Emergency ─────────────────────────────────────────────────

  app.post(`${PREFIX}/emergency/close-all`, async (_req, res) => {
    try {
      const closed = await engine.emergencyCloseAll();
      res.json({ success: true, closedCycles: closed });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // ─── Health ────────────────────────────────────────────────────

  app.get(`${PREFIX}/health`, async (_req, res) => {
    try {
      const health = engine.getHealthStatus();
      const config = await repo.getIdcaConfig();
      const controls = await repo.getTradingEngineControls();
      res.json({
        ...health,
        mode: config.mode,
        enabled: config.enabled,
        toggleEnabled: controls.institutionalDcaEnabled,
        globalPause: controls.globalTradingPause,
      });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // ─── Telegram ──────────────────────────────────────────────────

  app.post(`${PREFIX}/telegram/test`, async (_req, res) => {
    try {
      const ok = await telegram.sendTestMessage();
      res.json({ success: ok });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // ─── Export CSV ────────────────────────────────────────────────

  app.get(`${PREFIX}/export/orders`, async (req, res) => {
    try {
      const { mode, pair } = req.query;
      const orders = await repo.getOrderHistory({
        mode: mode as string,
        pair: pair as string,
        limit: 10000,
      });

      const header = "id,cycle_id,pair,mode,order_type,side,price,quantity,gross_value_usd,fees_usd,slippage_usd,net_value_usd,trigger_reason,executed_at\n";
      const rows = orders.map(o =>
        `${o.id},${o.cycleId},${o.pair},${o.mode},${o.orderType},${o.side},${o.price},${o.quantity},${o.grossValueUsd},${o.feesUsd},${o.slippageUsd},${o.netValueUsd},"${(o.triggerReason || '').replace(/"/g, '""')}",${o.executedAt}`
      ).join("\n");

      res.setHeader("Content-Type", "text/csv");
      res.setHeader("Content-Disposition", `attachment; filename=idca_orders_${new Date().toISOString().slice(0, 10)}.csv`);
      res.send(header + rows);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.get(`${PREFIX}/export/cycles`, async (req, res) => {
    try {
      const { mode, pair, status } = req.query;
      const cycles = await repo.getCycles({
        mode: mode as string,
        pair: pair as string,
        status: status as string,
        limit: 10000,
      });

      const header = "id,pair,mode,status,capital_used_usd,total_quantity,avg_entry_price,unrealized_pnl_usd,realized_pnl_usd,buy_count,market_score,close_reason,started_at,closed_at\n";
      const rows = cycles.map(c =>
        `${c.id},${c.pair},${c.mode},${c.status},${c.capitalUsedUsd},${c.totalQuantity},${c.avgEntryPrice},${c.unrealizedPnlUsd},${c.realizedPnlUsd},${c.buyCount},${c.marketScore},"${(c.closeReason || '').replace(/"/g, '""')}",${c.startedAt},${c.closedAt || ''}`
      ).join("\n");

      res.setHeader("Content-Type", "text/csv");
      res.setHeader("Content-Disposition", `attachment; filename=idca_cycles_${new Date().toISOString().slice(0, 10)}.csv`);
      res.send(header + rows);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // ─── Set Cycle Status (activate/pause) ─────────────────────────

  app.patch(`${PREFIX}/cycles/:id/status`, async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      if (isNaN(id)) return res.status(400).json({ error: "ID inválido" });

      const { status } = req.body;
      const allowed = ["active", "paused", "blocked"];
      if (!allowed.includes(status)) {
        return res.status(400).json({ error: `status debe ser uno de: ${allowed.join(", ")}` });
      }

      const cycle = await repo.getCycleById(id);
      if (!cycle) return res.status(404).json({ error: "Ciclo no encontrado" });
      if (cycle.status === "closed") {
        return res.status(400).json({ error: "No se puede cambiar el estado de un ciclo cerrado" });
      }

      await repo.updateCycle(id, { status });

      await repo.createEvent({
        cycleId: id,
        pair: cycle.pair,
        mode: cycle.mode,
        eventType: "cycle_management",
        severity: "info",
        message: `Estado cambiado manualmente: ${cycle.status} → ${status}`,
        payloadJson: { previousStatus: cycle.status, newStatus: status },
      });

      const updated = await repo.getCycleById(id);
      res.json({ success: true, cycle: updated });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // ─── VWAP Anchor Management ───────────────────────────────────────

  app.post(`${PREFIX}/vwap-anchor/reset/:pair`, async (req, res) => {
    try {
      const pair = decodeURIComponent(req.params.pair);
      const result = engine.resetVwapAnchor(pair);
      res.json(result);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.get(`${PREFIX}/vwap-anchor/status`, async (_req, res) => {
    try {
      const status = engine.getVwapAnchorStatus();
      res.json(status);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // ─── Salud de datos de mercado (Lote 5) ─────────────────────────

  app.get(`${PREFIX}/market-data-health/:pair`, async (req, res) => {
    try {
      const pair = decodeURIComponent(req.params.pair);
      const config = await repo.getIdcaConfig();
      const mode = config.mode ?? "simulation";
      const result = await checkMarketDataHealth(pair, mode);
      const entryDataHealth = await computeEntryDataHealth(pair, { nowMs: Date.now() })
        .catch(() => null);
      res.json({ ...result, entryDataHealth });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.get(`${PREFIX}/market-data-health`, async (_req, res) => {
    try {
      const config = await repo.getIdcaConfig();
      const mode = config.mode ?? "simulation";
      const pairs = ["BTC/USD", "ETH/USD"];
      const results = await Promise.all(pairs.map(async p => {
        const health = await checkMarketDataHealth(p, mode);
        const entryDataHealth = await computeEntryDataHealth(p, { nowMs: Date.now() })
          .catch(() => null);
        return { ...health, entryDataHealth };
      }));
      res.json(results);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // ─── Edit Imported Cycle ─────────────────────────────────────────

  app.patch(`${PREFIX}/cycles/:id/edit-imported`, async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      if (isNaN(id)) return res.status(400).json({ error: "ID inválido" });

      const {
        avgEntryPrice, quantity, capitalUsedUsd, exchangeSource,
        startedAt, soloSalida, notes, feesPaidUsd, estimatedFeePct,
        editReason, editAcknowledged, expectedUpdatedAt,
      } = req.body;

      // Validation
      if (!editReason || typeof editReason !== "string" || editReason.trim().length < 3) {
        return res.status(400).json({ error: "editReason es obligatorio (mínimo 3 caracteres)" });
      }
      if (editAcknowledged !== true) {
        return res.status(400).json({
          error: "Debes confirmar editAcknowledged=true para proceder con la edición",
          message: "Esta operación modifica el ciclo permanentemente y quedará auditada."
        });
      }

      const result = await engine.editImportedCycle(id, {
        avgEntryPrice: avgEntryPrice !== undefined ? parseFloat(avgEntryPrice) : undefined,
        quantity: quantity !== undefined ? parseFloat(quantity) : undefined,
        capitalUsedUsd: capitalUsedUsd !== undefined ? parseFloat(capitalUsedUsd) : undefined,
        exchangeSource,
        startedAt,
        soloSalida: soloSalida !== undefined ? Boolean(soloSalida) : undefined,
        notes,
        feesPaidUsd: feesPaidUsd !== undefined ? parseFloat(feesPaidUsd) : undefined,
        estimatedFeePct: estimatedFeePct !== undefined ? parseFloat(estimatedFeePct) : undefined,
        editReason: editReason.trim(),
        editAcknowledged: true,
        expectedUpdatedAt: typeof expectedUpdatedAt === "string" && expectedUpdatedAt ? expectedUpdatedAt : null,
      });

      res.json({
        success: true,
        cycle: result.cycle,
        activityCheck: {
          case: result.activityCheck.case,
          buyCount: result.activityCheck.buyCount,
          safetyBuys: result.activityCheck.safetyBuys,
          postImportSells: result.activityCheck.postImportSells,
          warnings: result.activityCheck.warnings,
        },
        editHistory: {
          editedAt: result.editHistory.editedAt,
          reason: result.editHistory.reason,
          case: result.editHistory.case,
          changes: result.editHistory.changes,
          derivedImpact: result.editHistory.derivedImpact,
        },
      });
    } catch (e: any) {
      console.error('[IDCA] editImportedCycle error:', e.message);
      const conflict = /^IDCA_EDIT_(REVISION_CONFLICT|BLOCKED_BY_FILLS|BLOCKED_BY_PENDING_INTENTS)/.test(String(e.message));
      res.status(conflict ? 409 : 400).json({ error: e.message });
    }
  });

  // ─── IDCA P&L Performance Curve ────────────────────────────────
  app.get(`${PREFIX}/performance`, async (req, res) => {
    try {
      // Resolve effective mode the same way /summary does (disabled → simulation)
      const config = await repo.getIdcaConfig();
      const schedulerMode = config.mode;
      const effectiveMode = schedulerMode === "disabled" ? "simulation" : schedulerMode;
      // Allow override from query param (but never pass "disabled")
      const rawMode = (req.query.mode as string) || undefined;
      const mode = rawMode === "disabled" ? effectiveMode : (rawMode ?? effectiveMode);

      // ── Canonical PnL from the same source as KPI summary ──────
      const canonicalSummary = await repo.getModuleSummary(mode);
      const canonicalRealizedPnl = canonicalSummary.realizedPnlUsd;
      const canonicalUnrealizedPnl = canonicalSummary.unrealizedPnlUsd;

      const closed = await repo.getCycles({
        status: "closed",
        mode,
        limit: 2000,
        offset: 0,
      });

      // Sort by closedAt ascending
      const sorted = closed
        .filter(c => c.closedAt)
        .sort((a, b) => new Date(a.closedAt!).getTime() - new Date(b.closedAt!).getTime());

      // Import canonical PnL calculator (same as history view)
      const { calculateIdcaCycleRealizedPnl } = await import("@shared/idcaCyclePnl");

      let cumPnl = 0;
      let wins = 0;
      let losses = 0;
      const curve: { time: string; pnl: number; cumPnl: number; pair: string }[] = [];
      const validPnls: number[] = [];
      const uncertainClosedCycleIds: number[] = [];

      for (const c of sorted) {
        // Contraauditoría 7531516197 S5: un ciclo con incertidumbre contable
        // durable (estructural o monetaria) NUNCA se agrega como PnL definitivo
        // en métricas — su evidencia no está verificada aunque el PnL sea
        // aritméticamente calculable.
        const recStatus = String((c as any).reconciliationStatus ?? "").toLowerCase();
        if (recStatus.includes("uncertain") || recStatus.includes("accounting_uncertain")) {uncertainClosedCycleIds.push(c.id);continue;}
        // A clean persisted flag does not establish evidence-backed certainty.
        const orders = await repo.getOrdersByCycle(c.id);
        const certainty = await repo.getCycleAccountingCertainty(c, orders);
        if (certainty.status !== "confirmed") {uncertainClosedCycleIds.push(c.id);continue;}
        // Map cycle to IdcaCyclePnlInput (handle null -> undefined conversion)
        const cycleInput = {
          id: c.id,
          capitalUsedUsd: c.capitalUsedUsd,
          totalQuantity: c.totalQuantity,
          avgEntryPrice: c.avgEntryPrice,
          realizedPnlUsd: c.realizedPnlUsd,
          pair: c.pair,
          status: c.status,
          isImported: c.isImported,
          isManualCycle: c.isManualCycle,
          managedBy: c.managedBy ?? undefined,
          sourceType: c.sourceType ?? undefined,
          basePrice: c.basePrice ?? undefined,
          basePriceType: c.basePriceType ?? undefined,
          importSnapshotJson: c.importSnapshotJson ?? undefined,
        };
        const pnlResult = calculateIdcaCycleRealizedPnl(cycleInput, orders);

        // Only include cycles with calculable PnL (exclude cost_basis_missing, insufficient)
        if (pnlResult.pnlSource === "cost_basis_missing" || pnlResult.pnlSource === "insufficient") {
          continue;
        }

        const pnl = pnlResult.realizedNetUsd;
        if (!isFinite(pnl)) continue;

        cumPnl += pnl;
        if (pnl > 0) wins++; else if (pnl < 0) losses++;
        validPnls.push(pnl);
        curve.push({
          time: new Date(c.closedAt!).toISOString(),
          pnl: parseFloat(pnl.toFixed(2)),
          cumPnl: parseFloat(cumPnl.toFixed(2)),
          pair: c.pair,
        });
      }

      const totalCycles = wins + losses;
      const winRate = totalCycles > 0 ? (wins / totalCycles) * 100 : 0;

      // Advanced quality metrics - use canonical PnL from calculateIdcaCycleRealizedPnl
      const winPnls  = validPnls.filter(p => p > 0);
      const lossPnls = validPnls.filter(p => p < 0);
      const grossProfit = winPnls.reduce((s, v) => s + v, 0);
      const grossLoss   = Math.abs(lossPnls.reduce((s, v) => s + v, 0));
      const profitFactor: number | string = grossLoss > 0
        ? parseFloat((grossProfit / grossLoss).toFixed(2))
        : grossProfit > 0 ? "∞" : 0;
      const avgWin = winPnls.length > 0 ? parseFloat((grossProfit / winPnls.length).toFixed(4)) : 0;
      const avgLoss = lossPnls.length > 0 ? parseFloat((-(grossLoss / lossPnls.length)).toFixed(4)) : 0;
      const avgWinLossRatio = avgLoss !== 0 ? parseFloat((Math.abs(avgWin) / Math.abs(avgLoss)).toFixed(2)) : 0;
      const expectancy = totalCycles > 0
        ? parseFloat(((winRate / 100) * avgWin + (1 - winRate / 100) * avgLoss).toFixed(4))
        : 0;

      // Smart Strategy Score for IDCA
      let strategyScore = 50;
      const pfNum = typeof profitFactor === 'number' ? profitFactor : Infinity;
      if (winRate >= 70) strategyScore += 15;
      else if (winRate >= 55) strategyScore += 8;
      else if (winRate < 40) strategyScore -= 12;
      if (pfNum >= 2) strategyScore += 15;
      else if (pfNum >= 1.5) strategyScore += 10;
      else if (pfNum >= 1) strategyScore += 4;
      else strategyScore -= 15;
      if (expectancy > 2) strategyScore += 10;
      else if (expectancy > 0) strategyScore += 5;
      else if (expectancy < 0) strategyScore -= 10;
      if (totalCycles < 5) strategyScore -= 10;
      else if (totalCycles >= 20) strategyScore += 5;
      strategyScore = Math.max(0, Math.min(100, Math.round(strategyScore)));

      const strategyStatus =
        strategyScore <= 20  ? "⛔ Detener — resultados negativos"  :
        strategyScore <= 40  ? "🔴 Crítico — revisar configuración"  :
        strategyScore <= 60  ? "🟡 Mejorable — optimizar parámetros" :
        strategyScore <= 75  ? "🔵 Aceptable — estrategia funciona"  :
        strategyScore <= 90  ? "🟢 Bueno — resultados sólidos"       :
                               "🏆 Excelente — top performance";

      const strategyRiskLevel: "Bajo" | "Medio" | "Alto" | "Crítico" =
        strategyScore > 75 ? "Bajo" :
        strategyScore > 55 ? "Medio" :
        strategyScore > 35 ? "Alto" : "Crítico";

      const strategyPros: string[] = [];
      const strategyCons: string[] = [];
      if (winRate >= 60) strategyPros.push(`Win rate sólido: ${winRate.toFixed(1)}%`);
      if (typeof pfNum === 'number' && pfNum >= 1.5) strategyPros.push(`Profit factor saludable: ${pfNum}`);
      if (expectancy > 0) strategyPros.push(`Expectancy positiva: +$${expectancy.toFixed(2)}/ciclo`);
      if (totalCycles >= 20) strategyPros.push(`Muestra estadística suficiente: ${totalCycles} ciclos`);
      if (winRate < 45) strategyCons.push(`Win rate bajo: ${winRate.toFixed(1)}%`);
      if (typeof pfNum === 'number' && pfNum < 1) strategyCons.push(`Profit factor negativo: ${pfNum}`);
      if (expectancy < 0) strategyCons.push(`Expectancy negativa: $${expectancy.toFixed(2)}/ciclo`);
      if (totalCycles < 10) strategyCons.push(`Muestra pequeña: ${totalCycles} ciclos (poca estadística)`);

      // Use canonical PnL from getModuleSummary (same source as KPI summary panel)
      const totalPnlUsd = parseFloat(canonicalRealizedPnl.toFixed(2));
      const unrealizedPnlUsd = parseFloat(canonicalUnrealizedPnl.toFixed(2));

      const uncertainCycleIds=[...new Set([...(canonicalSummary.uncertainCycleIds ?? []),...uncertainClosedCycleIds])];
      const incompleteAccounting=uncertainCycleIds.length>0;
      res.json({
        curve,
        summary: {
          accountingCertainty:incompleteAccounting?"partial":"confirmed",
          uncertainCycleIds,
          totalPnlUsd,
          unrealizedPnlUsd,
          winRate: parseFloat(winRate.toFixed(1)),
          totalCycles,
          activeCycles: canonicalSummary.activeCyclesCount,
          wins,
          losses,
          grossProfit: parseFloat(grossProfit.toFixed(2)),
          grossLoss: parseFloat(grossLoss.toFixed(2)),
          profitFactor,
          avgWin,
          avgLoss,
          avgWinLossRatio,
          expectancy,
          strategyScore:incompleteAccounting?null:strategyScore,
          strategyStatus:incompleteAccounting?"Pendiente de reconciliación contable":strategyStatus,
          strategyRiskLevel:incompleteAccounting?null:strategyRiskLevel,
          strategyPros:incompleteAccounting?[]:strategyPros,
          strategyCons:incompleteAccounting?["Datos contables pendientes"]:strategyCons,
        },
      });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // ─── Performance Debug (temporal para auditar grossProfit) ──────────────────────────────────

  app.get(`${PREFIX}/performance-debug`, async (req, res) => {
    try {
      const config = await repo.getIdcaConfig();
      const schedulerMode = config.mode;
      const effectiveMode = schedulerMode === "disabled" ? "simulation" : schedulerMode;
      const rawMode = (req.query.mode as string) || undefined;
      const mode = rawMode === "disabled" ? effectiveMode : (rawMode ?? effectiveMode);

      const closed = await repo.getCycles({
        status: "closed",
        mode,
        limit: 2000,
        offset: 0,
      });

      const sorted = closed
        .filter(c => c.closedAt && c.realizedPnlUsd != null)
        .sort((a, b) => new Date(a.closedAt!).getTime() - new Date(b.closedAt!).getTime());

      // Para cada ciclo, detectar si realizedPnlUsd parece ser un valor bruto en lugar de PnL neto
      const closedCyclePnlsForScore = sorted.map(c => {
        const realizedPnl = parseFloat(String(c.realizedPnlUsd));
        const capitalUsed = parseFloat(String(c.capitalUsedUsd || "0"));
        const capitalReserved = parseFloat(String(c.capitalReservedUsd || "0"));

        // Criterio de sospecha: si realizedPnlUsd es muy similar a capitalUsedUsd o capitalReservedUsd,
        // probablemente es un valor bruto (proceeds) en lugar de PnL neto
        const suspectGrossValue = (
          (realizedPnl > 0 && Math.abs(realizedPnl - capitalUsed) / Math.max(capitalUsed, 1) < 0.1) ||
          (realizedPnl > 0 && Math.abs(realizedPnl - capitalReserved) / Math.max(capitalReserved, 1) < 0.1) ||
          (realizedPnl > 0 && capitalUsed > 0 && realizedPnl / capitalUsed > 0.9)
        );

        return {
          id: c.id,
          pair: c.pair,
          status: c.status,
          closedAt: c.closedAt,
          realizedPnlUsd: c.realizedPnlUsd,
          capitalUsedUsd: c.capitalUsedUsd,
          capitalReservedUsd: c.capitalReservedUsd,
          isImported: c.isImported,
          isManualCycle: c.isManualCycle,
          managedBy: c.managedBy,
          sourceType: c.sourceType,
          cycleType: c.cycleType,
          suspectGrossValue,
          suspectReason: suspectGrossValue ? "realizedPnlUsd ~ capital (proceeds, not net PnL)" : null,
        };
      });

      const winPnls = sorted.map(c => parseFloat(String(c.realizedPnlUsd))).filter(p => isFinite(p) && p > 0);
      const lossPnls = sorted.map(c => parseFloat(String(c.realizedPnlUsd))).filter(p => isFinite(p) && p < 0);
      const grossProfit = winPnls.reduce((s, v) => s + v, 0);
      const grossLoss = Math.abs(lossPnls.reduce((s, v) => s + v, 0));

      // Identificar ciclos sospechosos
      const suspiciousCycles = closedCyclePnlsForScore.filter(c => c.suspectGrossValue);

      res.json({
        mode,
        totalCycles: sorted.length,
        grossProfit,
        grossLoss,
        suspiciousCyclesCount: suspiciousCycles.length,
        suspiciousCycles,
        closedCyclePnlsForScore,
      });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // ─── Price Context (debug/UI) ──────────────────────────────────

  app.get(`${PREFIX}/price-context/:pair`, async (req, res) => {
    try {
      const pair = decodeURIComponent(req.params.pair);
      const [snapshots, staticData, liveContext] = await Promise.all([
        repo.getLatestPriceContextSnapshots(pair),
        repo.getPriceContextStatic(pair),
        Promise.resolve(engine.getMacroContext(pair)),
      ]);
      res.json({ pair, snapshots, staticData, liveContext: liveContext ?? null });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  app.get(`${PREFIX}/price-context`, async (_req, res) => {
    try {
      const results = await Promise.all(
        INSTITUTIONAL_DCA_ALLOWED_PAIRS.map(async (pair) => ({
          pair,
          staticData: await repo.getPriceContextStatic(pair),
          liveContext: engine.getMacroContext(pair) ?? null,
        }))
      );
      res.json(results);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // ─── Market Context Preview (para UI nueva) ───────────────────────
  app.get(`${PREFIX}/market-context/preview/:pair`, async (req, res) => {
    try {
      // qa_readonly: sin precio vivo posible → 503 degradado, sin tocar venue.
      if (isSafeProfile() && marketDataSourceIsolated()) {
        return marketContextIsolated503(res, "source_isolated");
      }
      const { idcaMarketContextService } = await import('../services/institutionalDca/IdcaMarketContextService');
      const pair = decodeURIComponent(req.params.pair);
      const preview = await idcaMarketContextService.getPreviewContext(pair);
      res.json({
        pair,
        ...preview,
        priceUpdatedAt: preview.priceUpdatedAt.toISOString(),
        lastUpdated: preview.lastUpdated.toISOString(),
        anchorPriceUpdatedAt: preview.anchorPriceUpdatedAt.toISOString(),
        qualityDetail: preview.qualityDetail,
        referenceContext: preview.referenceContext ?? null,
      });
    } catch (e: any) {
      if (isSafeProfile()) return marketContextIsolated503(res, "source_unavailable");
      res.status(500).json({ error: e.message });
    }
  });

  app.get(`${PREFIX}/market-context/preview`, async (_req, res) => {
    try {
      // qa_readonly: sin precio vivo posible → 503 degradado, sin tocar venue.
      if (isSafeProfile() && marketDataSourceIsolated()) {
        return marketContextIsolated503(res, "source_isolated");
      }
      const { idcaMarketContextService } = await import('../services/institutionalDca/IdcaMarketContextService');
      const results = await idcaMarketContextService.getMultipleContexts([...INSTITUTIONAL_DCA_ALLOWED_PAIRS]);
      const previews = results.map((r: any) => ({
        pair: r.pair,
        anchorPrice: r.anchorPrice,
        currentPrice: r.currentPrice,
        drawdownPct: r.drawdownPct || 0,
        vwapZone: r.vwapZone,
        atrPct: r.atrPct,
        dataQuality: r.dataQuality,
        priceUpdatedAt: r.priceUpdatedAt instanceof Date ? r.priceUpdatedAt.toISOString() : r.priceUpdatedAt,
        lastUpdated: r.lastUpdated instanceof Date ? r.lastUpdated.toISOString() : r.lastUpdated,
        anchorPriceUpdatedAt: r.anchorPriceUpdatedAt instanceof Date ? r.anchorPriceUpdatedAt.toISOString() : r.anchorPriceUpdatedAt,
        anchorTimestamp: r.anchorTimestamp instanceof Date ? r.anchorTimestamp.toISOString() : r.anchorTimestamp,
        anchorAgeHours: r.anchorAgeHours,
        anchorSource: r.anchorSource,
        qualityDetail: r.qualityDetail,
        // Referencia efectiva de entrada
        effectiveEntryReference: r.effectiveEntryReference,
        effectiveReferenceSource: r.effectiveReferenceSource,
        effectiveReferenceLabel: r.effectiveReferenceLabel,
        technicalBasePrice: r.technicalBasePrice,
        technicalBaseType: r.technicalBaseType,
        technicalBaseReason: r.technicalBaseReason,
        technicalBaseTimestamp: r.technicalBaseTimestamp,
        frozenAnchorPrice: r.frozenAnchorPrice,
        frozenAnchorTs: r.frozenAnchorTs,
        frozenAnchorAgeHours: r.frozenAnchorAgeHours,
        frozenAnchorCandleAgeHours: r.frozenAnchorCandleAgeHours,
        referenceChangedRecently: r.referenceChangedRecently,
        referenceUpdatedAt: r.referenceUpdatedAt,
        referenceContext: r.referenceContext ?? null,
      }));
      res.json(previews);
    } catch (e: any) {
      if (isSafeProfile()) return marketContextIsolated503(res, "source_unavailable");
      res.status(500).json({ error: e.message });
    }
  });

  // ─── Ladder ATRP Preview (para UI nueva) ───────────────────────────
  app.get(`${PREFIX}/ladder/preview/:pair`, async (req, res) => {
    try {
      const { idcaLadderAtrpService } = await import('../services/institutionalDca/IdcaLadderAtrpService');
      const pair = decodeURIComponent(req.params.pair);
      const profile = req.query.profile as "aggressive" | "balanced" | "conservative" | "custom" || "balanced";
      const sliderIntensity = parseInt(req.query.sliderIntensity as string) || 50;
      const depthMode = req.query.depthMode as "normal" | "deep" | "manual" || undefined;
      const targetCoveragePct = req.query.targetCoveragePct ? parseFloat(req.query.targetCoveragePct as string) : undefined;
      const manualLevelEnabled = req.query.manualLevelEnabled === "true";
      const manualMultipliers = req.query.manualMultipliers ? (req.query.manualMultipliers as string).split(",").map(Number) : undefined;
      const manualSizeDistribution = req.query.manualSizeDistribution ? (req.query.manualSizeDistribution as string).split(",").map(Number) : undefined;
      
      if (sliderIntensity < 0 || sliderIntensity > 100) {
        return res.status(400).json({ error: "sliderIntensity must be between 0 and 100" });
      }
      
      const preview = await idcaLadderAtrpService.getLadderPreview(pair, profile, sliderIntensity, depthMode, targetCoveragePct, undefined, manualLevelEnabled, manualMultipliers, manualSizeDistribution);
      res.json({
        pair,
        depthMode,
        targetCoveragePct,
        ...preview,
      });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // ─── Migration Management ───────────────────────────────────────────
  
  // Suggest ladder ATRP config from safety orders
  app.get(`${PREFIX}/migration/suggest/:pair`, async (req, res) => {
    try {
      const { idcaMigrationService } = await import('../services/institutionalDca/IdcaMigrationService');
      const pair = decodeURIComponent(req.params.pair);
      const targetProfile = req.query.profile as "aggressive" | "balanced" | "conservative" || "balanced";
      
      const assetConfig = await repo.getAssetConfig(pair);
      if (!assetConfig) {
        return res.status(404).json({ error: `Asset config not found for ${pair}` });
      }
      
      const safetyOrders = Array.isArray(assetConfig.safetyOrdersJson) ? assetConfig.safetyOrdersJson : [];
      if (!safetyOrders.length) {
        return res.status(400).json({ error: "No safety orders configured for migration" });
      }
      
      const suggestion = await idcaMigrationService.suggestLadderFromSafetyOrders(pair, safetyOrders, targetProfile);
      res.json({
        pair,
        currentSafetyOrders: safetyOrders,
        suggestion,
      });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Execute migration to ladder ATRP
  app.post(`${PREFIX}/migration/migrate/:pair`, async (req, res) => {
    try {
      const { idcaMigrationService } = await import('../services/institutionalDca/IdcaMigrationService');
      const pair = decodeURIComponent(req.params.pair);
      const { targetConfig } = req.body;
      
      const assetConfig = await repo.getAssetConfig(pair);
      if (!assetConfig) {
        return res.status(404).json({ error: `Asset config not found for ${pair}` });
      }
      
      const safetyOrders = Array.isArray(assetConfig.safetyOrdersJson) ? assetConfig.safetyOrdersJson : [];
      if (!safetyOrders.length) {
        return res.status(400).json({ error: "No safety orders to migrate" });
      }
      
      // Execute migration
      const migration = await idcaMigrationService.migrateToLadderAtrp(pair, safetyOrders, targetConfig);
      
      if (migration.success) {
        // Update database with new ladder config
        await repo.upsertAssetConfig(pair, {
          ladderAtrpConfigJson: targetConfig,
          ladderAtrpEnabled: true,
          // Optionally clear safety orders after successful migration
          // safetyOrdersJson: [],
        });
        
        console.log(`[IDCA][MIGRATION] Successfully migrated ${pair} to ladder ATRP`);
      }
      
      res.json({
        pair,
        migration,
        configUpdated: migration.success,
      });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Rollback to safety orders
  app.post(`${PREFIX}/migration/rollback/:pair`, async (req, res) => {
    try {
      const { idcaMigrationService } = await import('../services/institutionalDca/IdcaMigrationService');
      const pair = decodeURIComponent(req.params.pair);
      const { originalSafetyOrders } = req.body;
      
      const assetConfig = await repo.getAssetConfig(pair);
      if (!assetConfig) {
        return res.status(404).json({ error: `Asset config not found for ${pair}` });
      }
      
      if (!assetConfig.ladderAtrpConfigJson) {
        return res.status(400).json({ error: "No ladder ATRP config to rollback from" });
      }
      
      // Execute rollback
      const rollback = await idcaMigrationService.rollbackToSafetyOrders(
        pair, 
        assetConfig.ladderAtrpConfigJson as import('../services/institutionalDca/IdcaTypes').LadderAtrpConfig, 
        originalSafetyOrders
      );
      
      if (rollback.success) {
        // Update database to disable ladder and restore safety orders
        await repo.upsertAssetConfig(pair, {
          ladderAtrpEnabled: false,
          safetyOrdersJson: originalSafetyOrders,
        });
        
        console.log(`[IDCA][MIGRATION] Successfully rolled back ${pair} to safety orders`);
      }
      
      res.json({
        pair,
        rollback,
        configUpdated: rollback.success,
      });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Get migration status
  app.get(`${PREFIX}/migration/status/:pair`, async (req, res) => {
    try {
      const { idcaMigrationService } = await import('../services/institutionalDca/IdcaMigrationService');
      const pair = decodeURIComponent(req.params.pair);
      
      const assetConfig = await repo.getAssetConfig(pair);
      if (!assetConfig) {
        return res.status(404).json({ error: `Asset config not found for ${pair}` });
      }
      
      const safetyOrders = Array.isArray(assetConfig.safetyOrdersJson) ? assetConfig.safetyOrdersJson : [];
      const status = await idcaMigrationService.getMigrationStatus(
        pair,
        safetyOrders,
        assetConfig.ladderAtrpEnabled || false,
        assetConfig.ladderAtrpConfigJson as import('../services/institutionalDca/IdcaTypes').LadderAtrpConfig | undefined
      );
      
      res.json(status);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Validate no double execution
  app.get(`${PREFIX}/migration/validate/:pair`, async (req, res) => {
    try {
      const { idcaMigrationService } = await import('../services/institutionalDca/IdcaMigrationService');
      const pair = decodeURIComponent(req.params.pair);
      
      const assetConfig = await repo.getAssetConfig(pair);
      if (!assetConfig) {
        return res.status(404).json({ error: `Asset config not found for ${pair}` });
      }
      
      const safetyOrders = Array.isArray(assetConfig.safetyOrdersJson) ? assetConfig.safetyOrdersJson : [];
      const ladderCfg = assetConfig.ladderAtrpConfigJson as import('../services/institutionalDca/IdcaTypes').LadderAtrpConfig | undefined;
      const validation = idcaMigrationService.validateNoDoubleExecution(
        pair,
        safetyOrders,
        assetConfig.ladderAtrpEnabled || false,
        ladderCfg
      );
      
      res.json({
        pair,
        validation,
        activeSystem: idcaMigrationService.getActiveSystem(
          pair,
          safetyOrders,
          assetConfig.ladderAtrpEnabled || false,
          ladderCfg
        ),
      });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // ─── Cleanup Management ───────────────────────────────────────────
  
  // Get available cleanup plans
  app.get(`${PREFIX}/cleanup/plans`, async (req, res) => {
    try {
      const { idcaCleanupService } = await import('../services/institutionalDca/IdcaCleanupService');
      const plans = idcaCleanupService.generateCleanupPlans();
      res.json({
        plans,
        timestamp: new Date(),
      });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Get cleanup report
  app.get(`${PREFIX}/cleanup/report`, async (req, res) => {
    try {
      const { idcaCleanupService } = await import('../services/institutionalDca/IdcaCleanupService');
      const report = idcaCleanupService.generateCleanupReport();
      res.json(report);
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Get cleanup history
  app.get(`${PREFIX}/cleanup/history`, async (req, res) => {
    try {
      const { idcaCleanupService } = await import('../services/institutionalDca/IdcaCleanupService');
      const history = idcaCleanupService.getCleanupHistory();
      res.json({
        history,
        totalCleanups: history.length,
      });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Execute cleanup for a specific component
  app.post(`${PREFIX}/cleanup/execute/:component`, async (req, res) => {
    try {
      const { idcaCleanupService } = await import('../services/institutionalDca/IdcaCleanupService');
      const component = decodeURIComponent(req.params.component);
      const { forceValidation } = req.body;
      
      const plans = idcaCleanupService.generateCleanupPlans();
      const plan = plans.find(p => p.targetComponent === component);
      
      if (!plan) {
        return res.status(404).json({ error: `Cleanup plan not found for component: ${component}` });
      }
      
      // Validaciones de seguridad
      if (plan.riskLevel === "high" && !forceValidation) {
        return res.status(400).json({ 
          error: "High-risk cleanup requires explicit validation",
          component,
          riskLevel: plan.riskLevel,
        });
      }
      
      console.log(`[IDCA][CLEANUP] Starting cleanup for component: ${component}`);
      const result = await idcaCleanupService.executeCleanup(plan);
      
      if (result.success) {
        console.log(`[IDCA][CLEANUP] Successfully cleaned up: ${component}`);
      } else {
        console.error(`[IDCA][CLEANUP] Cleanup failed for ${component}:`, result.errors);
      }
      
      res.json({
        component,
        result,
        executedAt: new Date(),
      });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Validate cleanup readiness
  app.get(`${PREFIX}/cleanup/validate/:component`, async (req, res) => {
    try {
      const { idcaCleanupService } = await import('../services/institutionalDca/IdcaCleanupService');
      const component = decodeURIComponent(req.params.component);
      
      const plans = idcaCleanupService.generateCleanupPlans();
      const plan = plans.find(p => p.targetComponent === component);
      
      if (!plan) {
        return res.status(404).json({ error: `Cleanup plan not found for component: ${component}` });
      }
      
      // Ejecutar solo validaciones sin limpieza
      const validationResults = [];
      for (const check of plan.validationChecks) {
        try {
          const result = await check.checkFunction();
          validationResults.push({
            name: check.name,
            description: check.description,
            required: check.required,
            ...result,
          });
        } catch (error) {
          validationResults.push({
            name: check.name,
            description: check.description,
            required: check.required,
            passed: false,
            message: `Validation error: ${(error as Error).message}`,
          });
        }
      }
      
      const allRequiredPassed = validationResults
        .filter(v => v.required)
        .every(v => v.passed);
      
      res.json({
        component,
        ready: allRequiredPassed,
        validationResults,
        plan: {
          targetComponent: plan.targetComponent,
          riskLevel: plan.riskLevel,
          dependencies: plan.dependencies,
          rollbackAvailable: plan.rollbackAvailable,
        },
      });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // ─── STG Validation Endpoints ─────────────────────────────────────

  // Run full STG validation
  app.post(`${PREFIX}/validation/run-full`, async (req, res) => {
    try {
      const { idcaValidationService } = await import('../services/institutionalDca/IdcaValidationService');
      
      console.log('[IDCA][VALIDATION] Starting full STG validation...');
      const report = await idcaValidationService.runFullValidation();
      
      console.log(`[IDCA][VALIDATION] Full validation completed: ${report.overall}`);
      
      res.json({
        report,
        executedAt: new Date(),
      });
    } catch (e: any) {
      console.error('[IDCA][VALIDATION] Full validation error:', e);
      res.status(500).json({ error: e.message });
    }
  });

  // Get validation status (quick check)
  app.get(`${PREFIX}/validation/status`, async (req, res) => {
    try {
      const { idcaValidationService } = await import('../services/institutionalDca/IdcaValidationService');
      
      // Ejecutar validación rápida de servicios críticos
      const quickChecks = [
        {
          name: "Market Context Service",
          check: async () => {
            const { idcaMarketContextService } = await import('../services/institutionalDca/IdcaMarketContextService');
            const context = await idcaMarketContextService.getMarketContext("BTC/USD");
            return !!context;
          }
        },
        {
          name: "Ladder ATRP Service", 
          check: async () => {
            const { idcaLadderAtrpService } = await import('../services/institutionalDca/IdcaLadderAtrpService');
            const preview = await idcaLadderAtrpService.getLadderPreview("BTC/USD", "balanced", 50);
            return !!(preview && preview.levels && preview.levels.length > 0);
          }
        },
        {
          name: "Exit Manager",
          check: async () => {
            const { idcaExitManager } = await import('../services/institutionalDca/IdcaExitManager');
            return typeof idcaExitManager.evaluateExitSignals === 'function';
          }
        },
        {
          name: "Migration Service",
          check: async () => {
            const { idcaMigrationService } = await import('../services/institutionalDca/IdcaMigrationService');
            return typeof idcaMigrationService.validateNoDoubleExecution === 'function';
          }
        }
      ];

      const results = [];
      for (const check of quickChecks) {
        try {
          const passed = await check.check();
          results.push({ name: check.name, passed, error: null });
        } catch (error) {
          results.push({ name: check.name, passed: false, error: (error as Error).message });
        }
      }

      const allPassed = results.every(r => r.passed);
      
      res.json({
        status: allPassed ? "healthy" : "degraded",
        checks: results,
        timestamp: new Date(),
      });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Get validation history
  app.get(`${PREFIX}/validation/history`, async (req, res) => {
    try {
      // Simulación - en producción guardaría historial real
      res.json({
        history: [],
        lastValidation: null,
      });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // Validate specific component
  app.get(`${PREFIX}/validation/component/:component`, async (req, res) => {
    try {
      const component = decodeURIComponent(req.params.component);
      const { idcaValidationService } = await import('../services/institutionalDca/IdcaValidationService');
      
      // Ejecutar validación específica según componente
      let result;
      switch (component) {
        case "market-context":
          result = await idcaValidationService["testMarketContextService"]();
          break;
        case "ladder-atrp":
          result = await idcaValidationService["testLadderAtrpService"]();
          break;
        case "exit-manager":
          result = await idcaValidationService["testExitManager"]();
          break;
        case "execution-manager":
          result = await idcaValidationService["testExecutionManager"]();
          break;
        case "migration":
          result = await idcaValidationService["testMigrationValidation"]();
          break;
        default:
          return res.status(404).json({ error: `Unknown component: ${component}` });
      }
      
      res.json({
        component,
        result,
        validatedAt: new Date(),
      });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // ─── IDCA Logs ────────────────────────────────────────────────
  // FUENTE REAL: institutional_dca_events (el motor IDCA escribe directo
  // ahí vía repo.createEvent(), nunca por console.log/stdout).
  // server_logs contiene logs de infraestructura (trading scanner, HTTP, etc.)
  // pero NO logs IDCA — el motor no usa console.log.
  //
  // Complemento: logs de arranque/migración de server_logs con isIdcaLine().
  // Soporta: hours, limit, level, pair, search, mode, eventType, debug.

  app.get(`${PREFIX}/logs`, async (req, res) => {
    try {
      const hours     = Math.min(parseInt((req.query.hours  as string) || "24", 10), 168);
      const limit     = Math.min(parseInt((req.query.limit  as string) || "500", 10), 5000);
      const level     = req.query.level     as string | undefined;
      const pair      = req.query.pair      as string | undefined;
      const search    = req.query.search    as string | undefined;
      const mode      = req.query.mode      as string | undefined;
      const eventType = req.query.eventType as string | undefined;
      const debug     = req.query.debug === "1";

      const from = new Date(Date.now() - hours * 60 * 60 * 1000);

      // ── 1. Fuente primaria: institutional_dca_events ──────────────
      // El motor IDCA (IdcaEngine, TrailingBuyManager, etc.) persiste todos
      // sus eventos aquí directamente. Es la fuente canónica de logs IDCA.
      const events = await repo.getEvents({
        dateFrom: from,
        mode:      mode      || undefined,
        pair:      pair      || undefined,
        eventType: eventType || undefined,
        // severity: mapear level UI → severity DB
        severity: level === 'error' ? 'error'
                : level === 'warn'  ? 'warning'
                : level === 'debug' ? 'debug'
                : undefined, // sin filtro para info/undefined → devuelve todos
        limit: limit * 2, // pedir más para dejar espacio al merge con server_logs
        orderBy: 'createdAt',
        orderDirection: 'desc',
      });

      // Filtro de búsqueda libre en mensaje (client-side, ya tenemos los datos)
      const filtered = search
        ? events.filter(e => (e.message ?? '').toLowerCase().includes(search.toLowerCase()))
        : events;

      const primaryLogs = filtered.map(e => ({
        id:        e.id ?? 0,
        timestamp: (e.createdAt instanceof Date ? e.createdAt : new Date(e.createdAt as any)).toISOString(),
        level:     e.severity === 'warning' ? 'warn' : (e.severity ?? 'info'),
        source:    'idca_events' as const,
        pair:      e.pair      ?? null,
        event:     e.eventType ?? null,
        message:   e.message   ?? '',
        raw:       e.message   ?? '',
      }));

      // ── 2. Complemento: logs de arranque/migración en server_logs ──
      // Captura logs de [IDCA][MIGRATION], safetyOrdersJson, etc. que sí
      // pasan por console.log durante el arranque de la app.
      const rawLogs = await serverLogsService.getLogsWithMemory({
        from,
        limit: 2000,
      });
      const idcaStartupLines = rawLogs
        .filter(l => isIdcaLine(l.line))
        .filter(l => pair   ? l.line.toUpperCase().includes(pair.toUpperCase())   : true)
        .filter(l => mode   ? l.line.toLowerCase().includes(mode.toLowerCase())   : true)
        .filter(l => search ? l.line.toLowerCase().includes(search.toLowerCase()) : true)
        .map(l => parseIdcaLog(l as any));

      // ── 3. Combinar: eventos primarios + logs de arranque ──────────
      // Deduplicar por timestamp+mensaje (los logs de migración también se
      // guardan en idca_events como migration_validation_warning)
      const seen = new Set<string>();
      const combined: Array<{ id: number; timestamp: string; level: string; source: string; pair: string | null; event: string | null; message: string; raw: string }> = [];

      for (const log of primaryLogs) {
        const key = `${log.timestamp}:${log.message.slice(0, 60)}`;
        if (!seen.has(key)) { seen.add(key); combined.push(log); }
      }
      for (const log of idcaStartupLines) {
        const key = `${log.timestamp}:${log.message.slice(0, 60)}`;
        if (!seen.has(key)) { seen.add(key); combined.push({ ...log, source: 'server_logs' as any }); }
      }

      // Ordenar por timestamp desc
      combined.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());
      const result = combined.slice(0, limit);

      const debugInfo = debug ? {
        primaryEvents: primaryLogs.length,
        startupLines:  idcaStartupLines.length,
        memorySize:    serverLogsService.getMemoryLogs().length,
        fromTs:        from.toISOString(),
        hours,
      } : undefined;

      res.json({
        success: true,
        count:   result.length,
        fallback: false,
        source:  'idca_events',
        logs:    result,
        ...(debug ? { _debug: debugInfo } : {}),
      });
    } catch (e: any) {
      console.error(`[IDCA][LOGS] ERROR: ${e.message}`);
      res.status(500).json({ success: false, error: e.message, count: 0, logs: [] });
    }
  });

  // ─── Terminal Logs ─────────────────────────────────────────────
  // Endpoint para la subpestaña Terminal: devuelve todos los eventos IDCA
  // incluyendo los técnicos (terminal_log, trailing_buy_*, migration_*)
  // que el feed visual oculta. Soporta los mismos filtros que /events.

  app.get(`${PREFIX}/terminal/logs`, async (req, res) => {
    try {
      const {
        pair, mode, level, q, from, to, limit, cursor
      } = req.query;

      const parsedFrom = from ? (() => { const d = new Date((from as string).replace(/ /g, '+')); return isNaN(d.getTime()) ? undefined : d; })() : undefined;
      const parsedTo   = to   ? (() => { const d = new Date((to   as string).replace(/ /g, '+')); return isNaN(d.getTime()) ? undefined : d; })() : undefined;

      // Default: últimas 24h si no se especifica rango
      const effectiveFrom = parsedFrom ?? new Date(Date.now() - 24 * 60 * 60 * 1000);

      const parsedLimit = Math.min(
        limit ? parseInt(limit as string, 10) : 300,
        1000
      );

      const logs = await repo.getEvents({
        pair: pair as string | undefined,
        mode: mode as string | undefined,
        severity: level as string | undefined,
        dateFrom: effectiveFrom,
        dateTo: parsedTo,
        limit: parsedLimit,
        orderBy: 'createdAt',
        orderDirection: 'desc',
      });

      // Filtro texto libre (q) en servidor
      const filtered = q
        ? logs.filter(l =>
            `${l.message} ${l.eventType} ${l.pair ?? ''} ${l.technicalSummary ?? ''}`.toLowerCase()
              .includes((q as string).toLowerCase())
          )
        : logs;

      res.json({
        logs: filtered.map(l => ({
          id: l.id,
          timestamp: l.createdAt,
          level: l.severity,
          pair: l.pair ?? null,
          mode: l.mode ?? null,
          source: (l.payloadJson as any)?.source ?? l.technicalSummary ?? 'IDCA',
          eventType: l.eventType,
          message: l.message,
          payload: l.payloadJson ?? null,
        })),
        count: filtered.length,
        hasMore: logs.length === parsedLimit,
      });
    } catch (e: any) {
      console.error(`[IDCA][TERMINAL_LOGS] ERROR: ${e.message}`);
      res.status(500).json({ error: e.message });
    }
  });

  // ─── Event Purge Scheduler ─────────────────────────────────────
  // Auto-purge IDCA events older than 30 days every 6 hours
  setInterval(async () => {
    try {
      const deleted = await repo.purgeOldEvents(30, 1000);
      if (deleted > 0) {
        console.log(`[IDCA][PURGE] Auto-purged ${deleted} IDCA events older than 30 days`);
      }
    } catch (e: any) {
      console.error('[IDCA][PURGE] Auto-purge failed:', e.message);
    }
  }, 6 * 60 * 60 * 1000); // 6 hours

  // ─── Lote 4: Exit Instruction Endpoints ───────────────────────────────────

  // GET /api/institutional-dca/cycles/:id/exit-instructions
  app.get(`${PREFIX}/cycles/:id/exit-instructions`, async (req, res) => {
    try {
      const id = parseInt(req.params.id);
      if (isNaN(id)) return res.status(400).json({ error: "ID inválido" });
      const instructions = await exitRepo.getInstructionsByCycle(id);
      const active = await exitRepo.getActiveExitInstruction(id);
      res.json({ instructions, activeInstruction: active ?? null });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // POST /api/institutional-dca/cycles/:id/exit-instructions
  // Body: { type, closePct, triggerPrice?, triggerDirection?, triggerTime?, timezone?, notes? }
  app.post(`${PREFIX}/cycles/:id/exit-instructions`, async (req, res) => {
    try {
      const cycleId = parseInt(req.params.id);
      if (isNaN(cycleId)) return res.status(400).json({ error: "ID inválido" });

      const cycle = await repo.getCycleById(cycleId);
      if (!cycle) return res.status(404).json({ error: "Ciclo no encontrado" });
      if (cycle.status === "closed") return res.status(400).json({ error: "El ciclo ya está cerrado" });

      // Guard: only one active instruction per cycle
      const existing = await exitRepo.getActiveExitInstruction(cycleId);
      if (existing) {
        return res.status(409).json({
          error: "Ya existe una instrucción activa para este ciclo",
          activeInstruction: existing,
        });
      }

      const { type, closePct, triggerPrice, triggerDirection, triggerTime, timezone, notes } = req.body;

      // Validation
      if (!type || !["immediate", "price_target", "scheduled_time"].includes(type)) {
        return res.status(400).json({ error: "type debe ser: immediate | price_target | scheduled_time" });
      }
      const validPcts = [25, 50, 75, 100];
      const pct = parseFloat(String(closePct));
      if (!validPcts.includes(pct)) {
        return res.status(400).json({ error: "closePct debe ser 25, 50, 75 o 100" });
      }
      if (type === "price_target" && (!triggerPrice || !triggerDirection)) {
        return res.status(400).json({ error: "price_target requiere triggerPrice y triggerDirection" });
      }
      if (type === "price_target" && !["above", "below"].includes(triggerDirection)) {
        return res.status(400).json({ error: "triggerDirection debe ser 'above' o 'below'" });
      }
      if (type === "scheduled_time" && !triggerTime) {
        return res.status(400).json({ error: "scheduled_time requiere triggerTime (ISO8601)" });
      }

      // Snapshot requested quantity
      const totalQty = parseFloat(String(cycle.totalQuantity || "0"));
      const requestedQuantity = totalQty * (pct / 100);

      const instruction = await exitRepo.createExitInstruction({
        cycleId,
        pair: cycle.pair,
        mode: cycle.mode,
        type,
        closePct: pct.toFixed(2),
        triggerPrice: triggerPrice ? parseFloat(String(triggerPrice)).toFixed(8) : undefined,
        triggerDirection: triggerDirection ?? undefined,
        triggerTime: triggerTime ? new Date(triggerTime) : undefined,
        timezone: timezone || "Europe/Madrid",
        requestedQuantity: requestedQuantity.toFixed(8),
        notes: notes ?? undefined,
      });

      // Determine trigger info for Telegram
      let triggerInfo = "inmediata";
      if (type === "price_target") triggerInfo = `${triggerDirection === "above" ? "↑" : "↓"} $${parseFloat(String(triggerPrice)).toFixed(2)}`;
      if (type === "scheduled_time") triggerInfo = new Date(triggerTime).toLocaleString("es-ES", { timeZone: timezone || "Europe/Madrid" });

      // Telegram notification
      try {
        await sendInstructionCreatedTelegram(cycle, instruction.id, type, pct, triggerInfo);
      } catch { /* ignore */ }

      // Immediate instructions: execute now in background
      if (type === "immediate") {
        const { MarketDataService } = await import("../services/MarketDataService");
        const price = await MarketDataService.getPrice(cycle.pair);
        if (price > 0) {
          executeExitInstruction(instruction.id, price).catch((e: Error) => {
            console.error(`[IDCA_EXIT_ROUTES] Immediate instruction #${instruction.id} failed: ${e.message}`);
          });
        }
      }

      res.status(201).json({ success: true, instruction });
    } catch (e: any) {
      console.error('[IDCA] createExitInstruction error:', e.message);
      res.status(500).json({ error: e.message });
    }
  });

  // DELETE /api/institutional-dca/cycles/:id/exit-instructions/:instrId
  app.delete(`${PREFIX}/cycles/:id/exit-instructions/:instrId`, async (req, res) => {
    try {
      const cycleId = parseInt(req.params.id);
      const instrId = parseInt(req.params.instrId);
      if (isNaN(cycleId) || isNaN(instrId)) return res.status(400).json({ error: "IDs inválidos" });

      const cancelled = await exitRepo.cancelExitInstruction(instrId, "cancelled_by_user");
      if (!cancelled) {
        return res.status(409).json({ error: "La instrucción no puede cancelarse (no está en estado pending o failed_requires_review)" });
      }

      const cycle = await repo.getCycleById(cycleId);
      if (cycle) {
        try { await sendInstructionCancelledTelegram(cycle, instrId, "Cancelada por usuario"); } catch { /* ignore */ }
      }

      res.json({ success: true, instruction: cancelled });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // DELETE /api/institutional-dca/cycles/:id/exit-instructions (cancel active)
  app.delete(`${PREFIX}/cycles/:id/exit-instructions`, async (req, res) => {
    try {
      const cycleId = parseInt(req.params.id);
      if (isNaN(cycleId)) return res.status(400).json({ error: "ID inválido" });

      await exitRepo.cancelActiveExitInstructionForCycle(cycleId, "cancelled_by_user");

      const cycle = await repo.getCycleById(cycleId);
      if (cycle) {
        try { await sendInstructionCancelledTelegram(cycle, 0, "Cancelada por usuario (bulk)"); } catch { /* ignore */ }
      }

      res.json({ success: true });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  // ─── Entry Diagnostics Snapshot (Sprint 2) ───────────────────────────────────────
  // GET /api/institutional-dca/entry-diagnostics
  // Returns a lightweight confluence snapshot per pair without executing trades.

  app.get(`${PREFIX}/entry-diagnostics`, async (_req, res) => {
    try {
      const { MarketDataService } = await import("../services/MarketDataService");
      const pairsToCheck = INSTITUTIONAL_DCA_ALLOWED_PAIRS as readonly string[];
      const globalConfig = await repo.getIdcaConfig();
      const result: Record<string, unknown> = {};

      for (const pair of pairsToCheck) {
        try {
          const assetConfig = await repo.getAssetConfig(pair);
          if (!assetConfig) { result[pair] = { pair, error: "asset config not found" }; continue; }

          const currentPrice = await MarketDataService.getPrice(pair);
          const candles = await MarketDataService.getCandles(pair, "1h");

          const anchor = await getVwapAnchor(pair);
          const referencePrice = anchor?.anchor_price && anchor.anchor_price > 0
            ? anchor.anchor_price : currentPrice;
          const referenceMethod = anchor?.anchor_price && anchor.anchor_price > 0
            ? "vwap_anchor" : "current_price";

          const activeEntryMode = (assetConfig.entryMode ?? "assisted_entry") as IdcaEntryMode;
          const entryConfig = getEffectiveEntryConfig({ entryUiJson: globalConfig.entryUiJson }, pair);
          const ddCfg = parseDynamicDistanceConfig(assetConfig.dynamicDistanceConfigJson);
          const atrPct = candles.length >= 14
            ? computeATRPct(candles as Array<{ close: number; high: number; low: number; time: number }>)
            : 2.0;
          const drawdownFromReferencePct = referencePrice > 0
            ? ((referencePrice - currentPrice) / referencePrice) * 100
            : 0;

          const btcCandles = pair === "ETH/USD" ? await MarketDataService.getCandles("BTC/USD", "1h") : [];
          const marketQuality = engine.evaluateEntryMarketScoreQuality({
            pair,
            currentPrice,
            scoreCandles: candles as any,
            btcCandles: btcCandles as any,
            weights: (globalConfig.marketScoreWeightsJson || {}) as any,
            localHigh: referencePrice,
            nowMs: Date.now(),
          });
          const diagnosticMarketScore = marketQuality.detailed.score ?? 0;

          // Resolver real de distancia — refleja el mismo valor que usa el motor
          const distanceResult = resolveIdcaRequiredDistance({
            pair,
            usedFor: "initial_entry",
            activeEntryMode,
            referencePrice,
            atrPct,
            entryGlobalConfig: { entryUiJson: globalConfig.entryUiJson },
            dynamicDistanceConfig: ddCfg,
            buyCount: 0,
            marketScore: diagnosticMarketScore,
            candleCount: candles.length,
            capitalUsedUsd: 0,
            capitalReservedUsd: 0,
          });

          const confluenceResult = evaluateIdcaEntryConfluence({
            pair,
            usedFor: "initial_entry",
            confluenceProfile: activeEntryMode === "dynamic_intelligent_entry" ? "full" : "assisted",
            drawdownFromReferencePct,
            requiredDistancePct: distanceResult.requiredDistancePct,
            sliderBasePct: distanceResult.breakdown.sliderBasePct ?? entryConfig.effectiveMinDipPct,
            dynamicRawDistancePct: activeEntryMode === "dynamic_intelligent_entry"
              ? distanceResult.requiredDistancePct : undefined,
            userMinEntryDistancePct: distanceResult.breakdown.userMinDistancePct,
            userMaxEntryDistancePct: distanceResult.breakdown.userMaxDistancePct,
            referenceMethod,
            vwapReliable: candles.length > 0,
            reboundConfirmed: false,
            requireReboundConfirmation: !!assetConfig.requireReboundConfirmation,
            trailingBuyArmed: false,
            priceInActivationZone: drawdownFromReferencePct >= distanceResult.requiredDistancePct,
            capitalUsedUsd: 0,
            capitalReservedUsd: 0,
            buyCount: 0,
            marketScore: diagnosticMarketScore,
            atrPct,
            candleCount: candles.length,
            atrReliable: candles.length >= 14,
            smartAdjustmentEnabled: false,
          });

          const entryDataHealth = await computeEntryDataHealth(pair, { nowMs: Date.now() })
            .catch(() => null);

          let marketMetricsAdvisory = null;
          try {
            marketMetricsAdvisory = await evaluateMarketMetricsAdvisory(pair, new Date());
          } catch (advisoryErr: any) {
            marketMetricsAdvisory = {
              status: "UNKNOWN",
              available: false,
              reasons: [`Advisory no disponible: ${advisoryErr?.message ?? advisoryErr}`],
            };
          }

          // ─── Trailing Buy state for diagnostics ─────────────────────────────
          const tbState = TrailingBuyManager.getState(pair);
          const tbArmed = TrailingBuyManager.isArmed(pair);
          let tbSource: IdcaReboundSource = "none";
          let tbStateStr: IdcaReboundState = "inactive";
          let tbPath: IdcaTbPath = "unknown";
          let localLowPrice: number | null = null;
          let localLowDrawdownPct: number | null = null;
          let reboundPct: number | null = null;
          let reboundTriggerPrice: number | null = null;
          let maxExecutionPrice: number | null = null;
          let retainedDropPct: number | null = null;
          let retainedRequiredDropPct: number | null = null;
          let retainedActualDropPct: number | null = null;
          let canExecuteTrailingBuy = false;
          let blocker: string | null = null;

          if (tbArmed && tbState) {
            tbStateStr = "armed";
            tbPath = (tbState.triggerLevel === 0) ? "vwap_anchor" : "level_1";
            localLowPrice = tbState.localLow;
            localLowDrawdownPct = referencePrice > 0
              ? ((referencePrice - tbState.localLow) / referencePrice) * 100
              : null;
            reboundPct = tbState.trailingPct;
            reboundTriggerPrice = tbState.localLow * (1 + tbState.trailingPct / 100);
            maxExecutionPrice = tbState.maxExecutionPrice;
            retainedDropPct = referencePrice > 0
              ? ((referencePrice - tbState.maxExecutionPrice) / referencePrice) * 100
              : null;
            retainedRequiredDropPct = distanceResult.requiredDistancePct;
            retainedActualDropPct = drawdownFromReferencePct;
            canExecuteTrailingBuy = currentPrice >= reboundTriggerPrice && currentPrice <= maxExecutionPrice;
            blocker = canExecuteTrailingBuy ? null : (currentPrice > maxExecutionPrice ? "max_execution_price_exceeded" : "rebound_trigger_not_reached");

            // If dynamic_intelligent_entry, calculate dynamic rebound for source info
            if (activeEntryMode === "dynamic_intelligent_entry") {
              const drConfig = (assetConfig as any).dynamicReboundConfigJson || getDefaultDynamicReboundConfig(pair);
              const drResult = resolveIdcaDynamicRebound({
                pair,
                usedFor: "trailing_buy_entry",
                entryMode: activeEntryMode,
                localLowPrice: tbState.localLow,
                currentPrice,
                referencePrice,
                requiredDistancePct: distanceResult.requiredDistancePct,
                drawdownFromReferencePct,
                atrPct,
                confidenceScore: confluenceResult.confidenceScore,
                marketRegime: confluenceResult.marketRegime,
                vwapZone: "between_bands",
                confluenceResult,
                dynamicReboundConfig: drConfig,
                tbPath,
              });
              tbSource = drResult.source;
              // Override with dynamic values if source is dynamic_rebound
              if (drResult.source === "dynamic_rebound") {
                reboundPct = drResult.reboundPct;
                reboundTriggerPrice = drResult.reboundTriggerPrice;
                maxExecutionPrice = drResult.maxExecutionPrice;
                retainedDropPct = drResult.retainedDropPct;
                retainedRequiredDropPct = drResult.retainedRequiredDropPct;
                retainedActualDropPct = drResult.retainedActualDropPct;
                canExecuteTrailingBuy = drResult.canExecuteTrailingBuy;
                blocker = drResult.blocker === "none" ? null : drResult.blocker;
                tbStateStr = drResult.state;
              }
            } else {
              tbSource = "legacy_rebound";
            }
          }

          result[pair] = {
            pair,
            currentPrice,
            entryMode: activeEntryMode,
            referencePrice,
            referenceMethod,
            drawdownFromReferencePct: +drawdownFromReferencePct.toFixed(2),
            requiredDistancePct: +distanceResult.requiredDistancePct.toFixed(2),
            distanceSource: distanceResult.source,
            distanceMode: distanceResult.mode,
            sliderBasePct: +(distanceResult.breakdown.sliderBasePct ?? entryConfig.effectiveMinDipPct).toFixed(2),
            atrPct: +atrPct.toFixed(3),
            candleCount: candles.length,
            marketScore: diagnosticMarketScore,
            marketScoreStatus: marketQuality.detailed.status,
            marketScoreMissing: marketQuality.detailed.missing,
            marketScoreRenormalized: marketQuality.detailed.renormalized,
            entryDataHealth,
            marketMetricsAdvisory,
            decisionClass: confluenceResult.decisionClass,
            confidenceScore: confluenceResult.confidenceScore,
            confidenceGrade: confluenceResult.confidenceGrade,
            marketRegime: confluenceResult.marketRegime,
            hardBlocked: confluenceResult.hardBlocked,
            hardBlockers: confluenceResult.hardBlockers,
            degradingBlockers: confluenceResult.degradingBlockers,
            familyScores: confluenceResult.familyScores,
            canArmTrailingBuy: confluenceResult.canArmTrailingBuy,
            finalRequiredDistancePct: confluenceResult.finalRequiredDistancePct,
            trailingBuy: {
              state: tbStateStr,
              tbPath,
              source: tbSource,
              referencePrice,
              currentPrice,
              requiredDistancePct: +distanceResult.requiredDistancePct.toFixed(2),
              drawdownFromReferencePct: +drawdownFromReferencePct.toFixed(2),
              localLowPrice,
              localLowDrawdownPct: localLowDrawdownPct ? +localLowDrawdownPct.toFixed(2) : null,
              reboundPct: reboundPct ? +reboundPct.toFixed(3) : null,
              reboundTriggerPrice: reboundTriggerPrice ? +reboundTriggerPrice.toFixed(2) : null,
              maxExecutionPrice: maxExecutionPrice ? +maxExecutionPrice.toFixed(2) : null,
              expectedBuyPrice: reboundTriggerPrice ? +reboundTriggerPrice.toFixed(2) : null,
              retainedDropPct: retainedDropPct ? +retainedDropPct.toFixed(3) : null,
              retainedRequiredDropPct: retainedRequiredDropPct ? +retainedRequiredDropPct.toFixed(3) : null,
              retainedActualDropPct: retainedActualDropPct ? +retainedActualDropPct.toFixed(3) : null,
              canExecuteTrailingBuy,
              blocker,
              updatedAt: new Date().toISOString(),
            },
            timestamp: new Date().toISOString(),
          };
        } catch (pairErr: any) {
          result[pair] = { pair, error: String(pairErr.message) };
        }
      }

      res.json({ pairs: result, generatedAt: new Date().toISOString() });
    } catch (e: any) {
      res.status(500).json({ error: e.message });
    }
  });

  console.log(`[IDCA] Routes registered under ${PREFIX}/*`);
}
