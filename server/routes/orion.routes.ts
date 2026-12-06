/**
 * ORIÓN routes — contratos de solo lectura para la aplicación ORIÓN.
 * Ninguna ruta de este módulo acepta ni ejecuta operaciones de trading.
 * Autenticación: sesión auth v2 con permiso de lectura (deny-by-default vía enforcement global).
 */
import type { Express, Request, Response } from "express";
// Tipos estructurales de avisos: la variante de solo lectura trasplantada se
// compila sin los módulos de notificaciones (etapa C). El servicio real debe
// ser compatible con estas firmas.
export interface OrionNotificationServiceLike {
  listActive(limit: number): Promise<unknown>;
  countActive(): Promise<number>;
  saveSubscription(deviceId: string, subscription: unknown, platform: string): Promise<unknown>;
  removeSubscriptionForDevice(deviceId: string, endpoint: string): Promise<unknown>;
  pushPreferences(deviceId: string): Promise<unknown>;
  savePushPreferences(deviceId: string, prefs: unknown): Promise<unknown>;
}
export interface OrionNotificationProducerLike {
  scan?: () => Promise<unknown>;
}
import { sql } from "drizzle-orm";
import { MarketDataService } from "../services/MarketDataService.js";
import { computeOrionMarketContext, ORION_MARKET_TF_MS, ORION_MARKET_MIN_CANDLES, ORION_MARKET_MAX_LOOKBACK } from "../services/orion/orionMarketContext.js";

// Referencia IDCA reutilizada del bot (IdcaMarketContextService): VWAP/bandas,
// ATR, ancla y drawdown con semántica del motor. NO es la barra descriptiva de
// 4 zonas ni una señal de entrada. Si el servicio no responde se declara.
async function loadOrionIdcaReference(pair: string) {
  try {
    const { idcaMarketContextService } = await import("../services/institutionalDca/IdcaMarketContextService.js");
    const p = await idcaMarketContextService.getPreviewContext(pair);
    const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : typeof v === "string" ? v : null);
    return {
      available: true,
      semantics: "idca_engine_reference",
      vwapZone: p.vwapZone ?? null,
      atrPct: p.atrPct ?? null,
      anchorPrice: p.anchorPrice ?? null,
      currentPrice: p.currentPrice ?? null,
      drawdownPct: p.drawdownPct ?? null,
      dataQuality: p.dataQuality ?? null,
      anchorSource: p.anchorSource ?? null,
      anchorAgeHours: p.anchorAgeHours ?? null,
      priceUpdatedAt: iso(p.priceUpdatedAt),
      lastUpdated: iso(p.lastUpdated),
      effectiveReferenceSource: p.effectiveReferenceSource ?? null,
    };
  } catch {
    return { available: false, reason: "idca_context_unavailable" };
  }
}

function rows(result: unknown): any[] {
  return Array.isArray((result as any)?.rows) ? (result as any).rows : [];
}
function num(v: unknown): number | null {
  if (v == null || v === "") return null; // ausente jamás se convierte en 0
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
function bearer(req: Request): string | null {
  const h = req.headers.authorization || "";
  return h.startsWith("Bearer ") ? h.slice(7) : null;
}
function asyncRoute(fn: (req: Request, res: Response) => Promise<void>, contract?: string) {
  return (req: Request, res: Response) => { fn(req, res).catch((e) => {
    const code = e?.cause?.code ?? e?.code;
    const unavailable = contract && ["42P01", "42703"].includes(code);
    console.error("[orion] route error", unavailable ? code : e?.message);
    res.status(unavailable ? 503 : 500).json(unavailable
      ? { error: "schema_contract_unavailable", contract }
      : { error: "internal_error" });
  }); };
}

export interface OrionRoutesDeps {
  db: any;
  /** Avisos/push: si no se inyectan (variante de solo lectura), las rutas de
   *  avisos devuelven 503 honesto y las de push no se registran — sin tocar
   *  ninguna tabla ni programar trabajo. */
  notificationService?: OrionNotificationServiceLike;
  producer?: OrionNotificationProducerLike;
  /** Devuelve el deviceId autenticado de la sesión, o null. Inyectado para tests. */
  resolveDevice: (req: Request) => Promise<{ deviceId: string; roles: string[] } | null>;
  vapidPublicKey?: string | null;
}

export function registerOrionRoutes(app: Express, deps: OrionRoutesDeps): void {
  const { db, notificationService: svc, producer, resolveDevice } = deps;

  const requireDevice = async (req: Request, res: Response): Promise<{ deviceId: string; roles: string[] } | null> => {
    const d = await resolveDevice(req);
    if (!d) { res.status(401).json({ error: "auth_required" }); return null; }
    return d;
  };

  // ── Avisos ─────────────────────────────────────────────────────
  // Variante de solo lectura (sin notificationService): las rutas de avisos
  // responden 503 honesto y las de push no se registran. No se toca ninguna
  // tabla ni se programa trabajo (sin productor, scan ni dispatcher).
  const notificationsDisabled = (res: Response) =>
    res.status(503).json({ error: "notifications_unavailable", detail: "El servicio de avisos no está habilitado en este servidor." });
  app.get("/api/orion/notifications", asyncRoute(async (req, res) => {
    if (!(await requireDevice(req, res))) return;
    if (!svc) { notificationsDisabled(res); return; }
    const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);
    try {
      const notifications = await svc.listActive(limit);
      res.json({ notifications, serverTime: new Date().toISOString() });
    } catch (e: any) {
      notificationsDisabled(res);
    }
  }));

  app.get("/api/orion/notifications/unread-count", asyncRoute(async (req, res) => {
    if (!(await requireDevice(req, res))) return;
    if (!svc) { notificationsDisabled(res); return; }
    try {
      res.json({ count: await svc.countActive() });
    } catch (e: any) {
      notificationsDisabled(res);
    }
  }));

  // ── Push (solo con avisos habilitados) ──────────────────────────
  if (svc) {
  app.post("/api/orion/push/vapid-key", asyncRoute(async (req, res) => {
    if (!(await requireDevice(req, res))) return;
    res.json({ publicKey: deps.vapidPublicKey ?? null });
  }));

  app.post("/api/orion/push/subscribe", asyncRoute(async (req, res) => {
    const d = await requireDevice(req, res);
    if (!d) return;
    const { subscription, platform } = req.body ?? {};
    if (!subscription || typeof subscription !== "object") { res.status(400).json({ error: "subscription_required" }); return; }
    try {
      await svc.saveSubscription(d.deviceId, subscription, typeof platform === "string" ? platform : "web");
      res.json({ ok: true });
    } catch (e: any) {
      res.status(400).json({ error: e?.message === "invalid_endpoint" ? "invalid_endpoint" : "invalid_subscription" });
    }
  }));

  app.post("/api/orion/push/unsubscribe", asyncRoute(async (req, res) => {
    const d = await requireDevice(req, res);
    if (!d) return;
    const endpoint = req.body?.endpoint;
    if (typeof endpoint === "string") await svc.removeSubscriptionForDevice(d.deviceId, endpoint);
    res.json({ ok: true });
  }));

  app.get("/api/orion/push/preferences", asyncRoute(async (req, res) => {
    const d = await requireDevice(req, res);
    if (!d) return;
    try {
      res.json({ preferences: await svc.pushPreferences(d.deviceId) });
    } catch (e: any) {
      notificationsDisabled(res);
    }
  }));

  app.post("/api/orion/push/preferences", asyncRoute(async (req, res) => {
    const d = await requireDevice(req, res);
    if (!d) return;
    const prefs = req.body?.preferences;
    if (!prefs || typeof prefs !== "object") { res.status(400).json({ error: "preferences_required" }); return; }
    await svc.savePushPreferences(d.deviceId, prefs);
    res.json({ ok: true, preferences: await svc.pushPreferences(d.deviceId) });
  }));
  }

  // ── Snapshot de cartera consolidado (solo lectura, agregado defensivo) ──
  app.get("/api/orion/market/snapshot", asyncRoute(async (req, res) => {
    if (!(await requireDevice(req, res))) return;
    // Agregado de ciclos activos: valor y resultado no realizado declarados por el motor.
    // Nunca se inventan cifras: si no hay datos, los campos van a null y el cliente muestra "—".
    const cyc = rows(await db.execute(sql`
      select count(*)::int as active_count,
             coalesce(sum(capital_used_usd) filter (where mode='live'), 0)::float8 as invested_live_usd,
             coalesce(sum(unrealized_pnl_usd) filter (where mode='live'), 0)::float8 as unrealized_live_usd,
             coalesce(sum(capital_used_usd) filter (where mode='simulation'), 0)::float8 as invested_sim_usd,
             coalesce(sum(unrealized_pnl_usd) filter (where mode='simulation'), 0)::float8 as unrealized_sim_usd
      from institutional_dca_cycles where status in ('active','tp_armed','trailing_active')`))[0] ?? {};
    const invested = num(cyc.invested_live_usd);
    const unr = num(cyc.unrealized_live_usd);
    const totalValue = invested != null && unr != null ? invested + unr : null;
    res.json({
      activePositions: num(cyc.active_count) ?? 0,
      investedUsd: invested,
      unrealizedPnlUsd: unr,
      unrealizedPnlPct: invested && invested > 0 && unr != null ? (unr / invested) * 100 : null,
      totalValueUsd: totalValue,
      simulation: {
        investedUsd: num(cyc.invested_sim_usd),
        unrealizedPnlUsd: num(cyc.unrealized_sim_usd),
      },
      scopeNote: "Solo posiciones reales (live) del motor IDCA en el agregado principal; la simulación se muestra aparte. No incluye saldos fuera del motor.",
      ts: new Date().toISOString(),
    });
  }));

  // ── Contratos versionados v1: forma estable y defensiva para el cliente ORIÓN ──

  // IDCA: ciclos (activos + historial) adaptados a nombres estables; ausente = null, jamás inventado.
  app.get("/api/orion/v1/idca/cycles", asyncRoute(async (req, res) => {
    if (!(await requireDevice(req, res))) return;
    // Cobertura garantizada: las posiciones abiertas se consultan SIN límite
    // competidor — un historial de cierres numeroso jamás desplaza una posición
    // antigua aún abierta. El historial cerrado se pagina con hasMore/total.
    const OPEN_STATES = ['active', 'tp_armed', 'trailing_active', 'paused', 'blocked'];
    const histLimit = Math.min(Math.max(parseInt(String(req.query.historyLimit ?? 50), 10) || 50, 1), 200);
    const histOffset = Math.max(parseInt(String(req.query.historyOffset ?? 0), 10) || 0, 0);
    const cols = `id, pair, mode, status, started_at, closed_at, close_reason, buy_count,
             capital_used_usd, avg_entry_price, total_quantity, current_price,
             unrealized_pnl_usd, unrealized_pnl_pct, realized_pnl_usd,
             tp_target_price, next_buy_price, tp_target_pct, trailing_pct,
             market_score, highest_price_after_tp, last_buy_at, max_drawdown_pct,
             plus_cycles_completed,
             (select favorable from idca_cycle_observations where cycle_id = c.id) as favorable_observation,
             (select adverse from idca_cycle_observations where cycle_id = c.id) as adverse_observation,
             (select case when entry_source in ('normal','trailing_buy','plus','recovery') then entry_source else null end
               from institutional_dca_orders where cycle_id = c.id and mode = c.mode
               and order_type = 'base_buy' and side = 'buy' and quantity > 0 and price > 0
               and (execution_status = 'filled'
                 or (execution_status = 'simulated' and c.mode = 'simulation')
                 or (execution_status in ('partial','partially_filled','reconciled','filled_reconciled','legacy')
                   and executed_quantity > 0 and avg_fill_price > 0))
               order by executed_at asc, id asc limit 1) as entry_source,
             (select payload_json from institutional_dca_events where cycle_id = c.id and event_type = 'cycle_started'
               order by created_at asc, id asc limit 1) as entry_context`;
    const openRs = rows(await db.execute(sql.raw(
      `select ${cols} from institutional_dca_cycles c where status in (${OPEN_STATES.map(s => `'${s}'`).join(',')}) order by coalesce(last_buy_at, started_at) desc nulls last`)));
    const histRs = rows(await db.execute(sql`
      select ${sql.raw(cols)} from institutional_dca_cycles c
      where status not in ('active','tp_armed','trailing_active','paused','blocked')
      order by coalesce(closed_at, started_at) desc nulls last
      limit ${histLimit} offset ${histOffset}`));
    const totalRs = rows(await db.execute(sql`
      select count(*)::int as total from institutional_dca_cycles
      where status not in ('active','tp_armed','trailing_active','paused','blocked')`));
    const histTotal = Number(totalRs[0]?.total ?? 0);
    const rs = [...openRs, ...histRs];

    // Trazabilidad por ciclo: órdenes/fills verificadas y razones del motor.
    // Se resuelven en dos consultas agrupadas (no N+1) y solo para los ciclos
    // devueltos en esta página; el cliente las muestra al expandir la ficha.
    const cycleIds = rs.map(c => Number(c.id)).filter(Number.isInteger);
    const executionsByCycle = new Map<number, any[]>();
    const reasonsByCycle = new Map<number, any[]>();
    const exitContextByCycle = new Map<number, any>();
    if (cycleIds.length > 0) {
      const idList = cycleIds.join(",");
      const orderRows = rows(await db.execute(sql.raw(
        `select id, cycle_id, order_type, side, price, quantity, executed_quantity, avg_fill_price,
                gross_value_usd, fees_usd, net_value_usd, execution_status,
                trigger_reason, human_reason, exchange_order_id, entry_source,
                gross_base_qty, net_base_qty, fee_asset, fee_amount, fee_source, executed_at
           from institutional_dca_orders
          where cycle_id in (${idList})
          order by cycle_id, executed_at asc, id asc`)));
      for (const o of orderRows) {
        const cid = Number(o.cycle_id);
        if (!executionsByCycle.has(cid)) executionsByCycle.set(cid, []);
        executionsByCycle.get(cid)!.push({
          id: o.id ?? null,
          orderType: o.order_type ?? null,
          side: o.side ?? null,
          executionStatus: o.execution_status ?? null,
          price: num(o.price),
          quantity: num(o.quantity),
          executedQuantity: num(o.executed_quantity),
          avgFillPrice: num(o.avg_fill_price),
          grossValueUsd: num(o.gross_value_usd),
          feesUsd: num(o.fees_usd),
          netValueUsd: num(o.net_value_usd),
          grossBaseQty: num(o.gross_base_qty),
          netBaseQty: num(o.net_base_qty),
          feeAsset: o.fee_asset ?? null,
          feeAmount: num(o.fee_amount),
          feeSource: o.fee_source ?? null,
          triggerReason: o.trigger_reason ?? null,
          humanReason: o.human_reason ?? null,
          exchangeOrderId: o.exchange_order_id ?? null,
          entrySource: o.entry_source ?? null,
          executedAt: o.executed_at ? new Date(o.executed_at).toISOString() : null,
        });
      }

      const eventRows = rows(await db.execute(sql.raw(
        `select cycle_id, event_type, severity, reason_code, human_title, human_message,
                technical_summary, payload_json, created_at
           from institutional_dca_events
          where cycle_id in (${idList})
            and event_type in ('cycle_started','base_buy_executed','safety_buy_executed',
              'plus_cycle_activated','plus_safety_buy_executed','recovery_cycle_started',
              'recovery_safety_buy_executed','protection_armed','tp_armed','trailing_activated',
              'trailing_buy_activated','trailing_exit','breakeven_exit','exit_executed',
              'exit_partial_executed','manual_close','emergency_close_all','plus_cycle_closed',
              'recovery_cycle_closed','sell_market_context','initial_buy_failed',
              'safety_buy_failed','plus_buy_failed','plus_safety_buy_failed','recovery_buy_failed',
              'recovery_safety_buy_failed','exit_failed','exit_blocked',
              'cycle_exchange_qty_mismatch','sell_quantity_adjusted_to_exchange_balance')
          order by cycle_id, created_at asc, id asc`)));
      for (const e of eventRows) {
        const cid = Number(e.cycle_id);
        const payload = e.payload_json && typeof e.payload_json === "object" ? e.payload_json : null;
        if (payload?.exitContext) exitContextByCycle.set(cid, payload.exitContext);
        if (!reasonsByCycle.has(cid)) reasonsByCycle.set(cid, []);
        reasonsByCycle.get(cid)!.push({
          eventType: e.event_type ?? null,
          severity: e.severity ?? null,
          reasonCode: e.reason_code ?? null,
          humanTitle: e.human_title ?? null,
          humanMessage: e.human_message ?? null,
          technicalSummary: e.technical_summary ?? null,
          createdAt: e.created_at ? new Date(e.created_at).toISOString() : null,
        });
      }
    }

    // Los estados de protección (tp_armed, trailing_active, paused, blocked) son
    // posiciones abiertas reales: el cliente los muestra como abiertas con su estado.
    res.json({ cycles: rs.map(c => ({
      id: c.id, pair: c.pair, mode: c.mode, status: c.status,
      startedAt: c.started_at ? new Date(c.started_at).toISOString() : null,
      closedAt: c.closed_at ? new Date(c.closed_at).toISOString() : null,
      closeReason: c.close_reason ?? null,
      buyCount: num(c.buy_count),
      capitalUsedUsd: num(c.capital_used_usd),
      avgEntryPrice: num(c.avg_entry_price),
      totalQuantity: num(c.total_quantity),
      currentPrice: num(c.current_price),
      unrealizedPnlUsd: num(c.unrealized_pnl_usd),
      unrealizedPnlPct: num(c.unrealized_pnl_pct),
      realizedPnlUsd: num(c.realized_pnl_usd),
      tpTargetPrice: num(c.tp_target_price),
      tpTargetPct: num(c.tp_target_pct),
      nextBuyPrice: num(c.next_buy_price),
      trailingPct: num(c.trailing_pct),
      marketScore: num(c.market_score),
      highestPriceAfterTp: num(c.highest_price_after_tp),
      lastBuyAt: c.last_buy_at ? new Date(c.last_buy_at).toISOString() : null,
      maxDrawdownPct: num(c.max_drawdown_pct),
      favorableObservation: c.favorable_observation ?? null,
      adverseObservation: c.adverse_observation ?? null,
      entrySource: c.entry_source ?? null,
      entryContext: c.entry_context ?? null,
      exitContext: exitContextByCycle.get(Number(c.id)) ?? null,
      exitContextRole: exitContextByCycle.has(Number(c.id)) ? "unverified_last_sell_context" : null,
      closingContext: null,
      closingContextReason: c.status !== "closed" ? "cycle_not_closed" : exitContextByCycle.has(Number(c.id)) ? "no_durable_execution_reference" : "not_recorded",
      executions: executionsByCycle.get(Number(c.id)) ?? [],
      reasons: reasonsByCycle.get(Number(c.id)) ?? [],
      plusCyclesCompleted: num(c.plus_cycles_completed),
    })), coverage: {
      openCount: openRs.length,
      openComplete: true, // las abiertas nunca compiten con el historial por el límite
      historyReturned: histRs.length,
      historyTotal: histTotal,
      historyOffset: histOffset,
      historyLimit: histLimit,
      hasMore: histOffset + histRs.length < histTotal,
    }, serverTime: new Date().toISOString() });
  }, "orion.v1.idca.cycles"));

  app.get("/api/orion/v1/idca/status", asyncRoute(async (req, res) => {
    if (!(await requireDevice(req, res))) return;
    // Estados de posición abierta reales: active/tp_armed/trailing_active/paused/blocked.
    const r = rows(await db.execute(sql`
      select count(*) filter (where status in ('active','tp_armed','trailing_active','paused','blocked'))::int as open_positions,
             count(*) filter (where mode='live' and status in ('active','tp_armed','trailing_active','paused','blocked'))::int as live_open,
             count(*) filter (where mode='simulation' and status in ('active','tp_armed','trailing_active','paused','blocked'))::int as sim_open,
             max(coalesce(last_buy_at, started_at)) as last_activity
      from institutional_dca_cycles`))[0] ?? {};
    res.json({
      openPositions: num(r.open_positions) ?? 0,
      liveOpenPositions: num(r.live_open) ?? 0,
      simulationOpenPositions: num(r.sim_open) ?? 0,
      lastActivityAt: r.last_activity ? new Date(r.last_activity).toISOString() : null,
      ts: new Date().toISOString(),
    });
  }));

  // Mercado: ticker y velas vía el servicio central auditado (venue de datos configurado).
  app.get("/api/orion/v1/market/ticker/:pair", asyncRoute(async (req, res) => {
    if (!(await requireDevice(req, res))) return;
    const pair = String(req.params.pair || "");
    if (!/^[A-Z0-9]{1,12}\/USD$/.test(pair)) { res.status(400).json({ error: "invalid_pair" }); return; }
    try {
      // getPricePoint expone validez/timestamps completos; en despliegues sobre
      // bases antiguas sin ese método se degrada al snapshot fresco del ticker
      // con los mismos campos honestos (providerTs queda null).
      const point = typeof (MarketDataService as any).getPricePoint === "function"
        ? await (MarketDataService as any).getPricePoint(pair)
        : await (async () => {
            const s = await (MarketDataService as any).getFreshTickerSnapshot(pair);
            return {
              price: s?.ticker?.last ?? null,
              providerTs: null,
              receivedAt: s?.fetchedAt ?? null,
              validity: s ? (s.fresh ? "valid" : "stale") : "unknown",
              ageMs: s?.ageMs ?? null,
              source: s?.source ?? null,
            };
          })();
      const observedAt = point.providerTs ?? point.receivedAt ?? null;
      res.json({
        pair,
        price: point.price,
        ts: observedAt ? new Date(observedAt).toISOString() : null,
        providerTs: point.providerTs ? new Date(point.providerTs).toISOString() : null,
        receivedAt: point.receivedAt ? new Date(point.receivedAt).toISOString() : null,
        validity: point.validity,
        ageMs: point.ageMs,
        source: point.source,
        serverTime: new Date().toISOString(),
      });
    } catch {
      res.json({ pair, price: null, ts: null, source: null, validity: "unknown", serverTime: new Date().toISOString() });
    }
  }));

  app.get("/api/orion/v1/market/candles/:pair", asyncRoute(async (req, res) => {
    if (!(await requireDevice(req, res))) return;
    const pair = String(req.params.pair || "");
    if (!/^[A-Z0-9]{1,12}\/USD$/.test(pair)) { res.status(400).json({ error: "invalid_pair" }); return; }
    const tf = ["15m", "1h", "4h", "1d"].includes(String(req.query.timeframe)) ? String(req.query.timeframe) as any : "1h";
    const fromMs = req.query.from ? Date.parse(String(req.query.from)) : null;
    const toMs = req.query.to ? Date.parse(String(req.query.to)) : null;
    if ((req.query.from && !Number.isFinite(fromMs)) || (req.query.to && !Number.isFinite(toMs)) || (fromMs != null && toMs != null && fromMs > toMs)) {
      res.status(400).json({ error: "invalid_range" });
      return;
    }
    try {
      const ohlc = await MarketDataService.getCandles(pair, tf);
      // Velas CERRADAS únicamente (TANGO 7343881114-3): la vela del intervalo en
      // curso tiene un cierre provisional que contaminaría retornos, base 100 y
      // correlaciones. `time` es el instante de APERTURA; la vela está cerrada
      // solo cuando apertura + duración del timeframe ≤ reloj del servidor.
      const TF_MS: Record<string, number> = { "15m": 15 * 60e3, "1h": 3600e3, "4h": 4 * 3600e3, "1d": 24 * 3600e3 };
      const tfMs = TF_MS[tf] ?? 3600e3;
      const serverNow = Date.now();
      const all = (Array.isArray(ohlc) ? ohlc : []).map(c => {
        const openMs = typeof c.time === "number" ? c.time * (c.time < 1e12 ? 1000 : 1) : NaN;
        return {
          t: Number.isFinite(openMs) ? new Date(openMs).toISOString() : null,
          o: c.open, h: c.high, l: c.low, c: c.close, v: c.volume,
          closed: Number.isFinite(openMs) && (openMs + tfMs) <= serverNow,
        };
      }).filter(c => c.t && Number.isFinite(c.c) && c.closed)
        .map(({ closed: _closed, ...rest }) => rest);
      // Compatibilidad: un `to` fecha-sin-hora (YYYY-MM-DD) incluye el día completo;
      // un datetime preciso se respeta exactamente (rangos relativos del cliente).
      const toIsDateOnly = typeof req.query.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.to);
      const toExclusive = toMs != null ? (toIsDateOnly ? toMs + 24 * 3600e3 : toMs) : null;
      const candles = all.filter(c => (fromMs == null || Date.parse(c.t!) >= fromMs) && (toExclusive == null || Date.parse(c.t!) < toExclusive));
      res.json({
        candles,
        pair,
        timeframe: tf,
        requestedRange: fromMs != null || toMs != null ? { from: req.query.from ?? null, to: req.query.to ?? null } : null,
        coverage: {
          availableCandles: all.length,
          returnedCandles: candles.length,
          historyLimited: candles.length === all.length,
          note: "El histórico disponible es el del proveedor/caché del servicio de mercado; el intervalo solicitado se aplica sobre esa serie real. Solo velas cerradas: la vela del intervalo en curso se excluye siempre.",
        },
        serverTime: new Date().toISOString(),
      });
    } catch {
      res.json({ candles: [], pair, timeframe: tf, coverage: { availableCandles: 0, returnedCandles: 0, historyLimited: false }, serverTime: new Date().toISOString() });
    }
  }));

  // Mercado: contexto descriptivo (tendencia, soporte, resistencia, zona).
  // Solo lectura sobre getCandles — el mismo servicio auditado que alimenta el
  // gráfico. No depende de getCandleSeries (ausente en la base 3ae1831) ni de
  // ciclos IDCA; la validación de velas cerradas/huecos/stale es propia y
  // determinista (ver orionMarketContext.ts). Sin escrituras ni órdenes.
  app.get("/api/orion/v1/market/context/:pair", asyncRoute(async (req, res) => {
    if (!(await requireDevice(req, res))) return;
    const pair = String(req.params.pair || "");
    if (!/^[A-Z0-9]{1,12}\/USD$/.test(pair)) { res.status(400).json({ error: "invalid_pair" }); return; }
    const tf = ["15m", "1h", "4h", "1d"].includes(String(req.query.timeframe)) ? String(req.query.timeframe) : "1h";
    const lookbackRaw = Number(req.query.lookback);
    const lookback = Number.isFinite(lookbackRaw)
      ? Math.min(Math.max(Math.floor(lookbackRaw), ORION_MARKET_MIN_CANDLES), ORION_MARKET_MAX_LOOKBACK)
      : undefined;
    const tfMs = ORION_MARKET_TF_MS[tf] ?? ORION_MARKET_TF_MS["1h"];
    try {
      const [ohlc, idcaContext] = await Promise.all([
        MarketDataService.getCandles(pair, tf as any),
        loadOrionIdcaReference(pair),
      ]);
      const ctx = computeOrionMarketContext(ohlc as any, {
        pair, timeframe: tf, timeframeMs: tfMs, lookback,
        nowMs: Date.now(), source: "MarketDataService.getCandles", venue: null,
      });
      res.json({ ...ctx, idcaContext });
    } catch {
      // Fallo del servicio de mercado: contrato honesto sin inventar evaluación.
      res.json({
        pair, timeframe: tf, timeframeMs: tfMs, lookback: lookback ?? 120,
        windowComplete: false, candlesUsed: 0, dataAsOf: null,
        computedAt: new Date().toISOString(), source: null, venue: null,
        quality: { validity: "unknown", reason: "market_service_error", dataQuality: "unknown", ageMs: null, missing: [], gaps: 0, duplicates: 0, gapsOutsideWindow: 0, duplicatesOutsideWindow: 0 },
        evaluation: { status: "unavailable", reason: "market_service_error" },
        trend: null, support: null, resistance: null, zone: null,
        idcaContext: null,
      });
    }
  }));

  // Fiscal: esquema real FISCO (EUR, matching FIFO persistido por el motor).
  // Columnas reales: exchange/external_id/op_type/amount/price_eur/total_eur/fee_eur/
  // pair/executed_at + fisco_summary (gain/loss EUR real por año) + fisco_disposals/lots.
  // Jamás convertir EUR a USD por formato; un fallo de consulta es error explícito, no lista vacía.
  app.get("/api/orion/v1/fiscal/operations", asyncRoute(async (req, res) => {
    if (!(await requireDevice(req, res))) return;
    const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 300);
    const offset = Math.max(Number(req.query.offset) || 0, 0);
    const year = req.query.year ? Number(req.query.year) : null;
    const asset = req.query.asset ? String(req.query.asset).toUpperCase() : null;
    const type = req.query.type ? String(req.query.type) : null;
    if ((req.query.year && (!Number.isInteger(year) || (year as number) < 1900 || (year as number) > 2200)) ||
        (type && !["trade_buy","trade_sell","deposit","withdrawal","conversion","staking"].includes(type)) ||
        (asset && !/^[A-Z0-9]{1,16}$/.test(asset))) {
      res.status(400).json({ error: "invalid_fiscal_filter" });
      return;
    }
    let rs: any[];
    let total = 0;
    try {
      let where = sql`where 1=1`;
      if (year != null) where = sql`${where} and extract(year from executed_at)::int = ${year}`;
      if (type) where = sql`${where} and op_type = ${type}`;
      if (asset) where = sql`${where} and upper(asset) = ${asset}`;
      total = Number(rows(await db.execute(sql`select count(*)::int as c from fisco_operations ${where}`))[0]?.c ?? 0);
      rs = rows(await db.execute(sql`
        select id, exchange, external_id, op_type, asset, amount, price_eur, total_eur,
               fee_eur, counter_asset, pair, executed_at, created_at
        from fisco_operations ${where} order by executed_at desc limit ${limit} offset ${offset}`));
    } catch (e: any) {
      res.status(503).json({ error: "fiscal_unavailable", detail: "El registro fiscal no está disponible en este momento." });
      return;
    }
    res.json({ total, limit, offset, filters: { year, asset, type }, operations: rs.map(o => ({
      id: o.id,
      type: o.op_type ?? null,
      asset: o.asset ?? null,
      platform: o.exchange ?? null,
      pair: o.pair ?? null,
      quantity: num(o.amount),
      priceEur: num(o.price_eur),
      totalEur: num(o.total_eur),
      feeEur: num(o.fee_eur),
      counterAsset: o.counter_asset ?? null,
      ts: o.executed_at ? new Date(o.executed_at).toISOString() : null,
      persistedAt: o.created_at ? new Date(o.created_at).toISOString() : null,
      externalId: o.external_id ?? null,
    })), serverTime: new Date().toISOString() });
  }));

  app.get("/api/orion/v1/fiscal/summary", asyncRoute(async (req, res) => {
    if (!(await requireDevice(req, res))) return;
    let yearRows: any[], opCount: any, lotStats: any;
    try {
      yearRows = rows(await db.execute(sql`
        select fiscal_year, asset, total_acquisitions, total_disposals,
               total_cost_basis_eur, total_proceeds_eur, total_gain_loss_eur, total_fees_eur
        from fisco_summary order by fiscal_year desc, asset asc`));
      opCount = rows(await db.execute(sql`select count(*)::int as c from fisco_operations`))[0] ?? {};
      lotStats = rows(await db.execute(sql`
        select count(*)::int as total,
               count(*) filter (where is_closed) ::int as closed
        from fisco_lots`))[0] ?? {};
    } catch (e: any) {
      res.status(503).json({ error: "fiscal_unavailable", detail: "El registro fiscal no está disponible en este momento." });
      return;
    }
    const byYear = new Map<number, any>();
    for (const r of yearRows) {
      const y = Number(r.fiscal_year);
      if (!byYear.has(y)) byYear.set(y, { year: y, assets: [], totalGainLossEur: 0, totalFeesEur: 0 });
      const entry = byYear.get(y);
      entry.assets.push({
        asset: r.asset,
        acquisitions: num(r.total_acquisitions),
        disposals: num(r.total_disposals),
        costBasisEur: num(r.total_cost_basis_eur),
        proceedsEur: num(r.total_proceeds_eur),
        gainLossEur: num(r.total_gain_loss_eur),
        feesEur: num(r.total_fees_eur),
      });
      entry.totalGainLossEur += num(r.total_gain_loss_eur) ?? 0;
      entry.totalFeesEur += num(r.total_fees_eur) ?? 0;
    }
    res.json({
      operationCount: num(opCount.c) ?? 0,
      years: [...byYear.values()],
      lots: { total: num(lotStats.total) ?? 0, closed: num(lotStats.closed) ?? 0 },
      note: "Resultado realizado por matching FIFO persistido por el motor, en EUR. Registro informativo; no constituye asesoramiento fiscal.",
      ts: new Date().toISOString(),
    });
  }));

  // Lotes FIFO del registro fiscal: cantidad pendiente y coste real por lote.
  app.get("/api/orion/v1/fiscal/lots", asyncRoute(async (req, res) => {
    if (!(await requireDevice(req, res))) return;
    const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 300);
    const offset = Math.max(Number(req.query.offset) || 0, 0);
    const asset = req.query.asset ? String(req.query.asset).toUpperCase() : null;
    const closed = req.query.closed ? String(req.query.closed) : "open";
    if ((asset && !/^[A-Z0-9]{1,16}$/.test(asset)) || !["open","closed","all"].includes(closed)) {
      res.status(400).json({ error: "invalid_fiscal_filter" });
      return;
    }
    let rs: any[];
    let total = 0;
    try {
      let where = sql`where 1=1`;
      if (asset) where = sql`${where} and upper(asset) = ${asset}`;
      if (closed === "open") where = sql`${where} and is_closed = false`;
      if (closed === "closed") where = sql`${where} and is_closed = true`;
      total = Number(rows(await db.execute(sql`select count(*)::int as c from fisco_lots ${where}`))[0]?.c ?? 0);
      rs = rows(await db.execute(sql`
        select id, operation_id, asset, quantity, remaining_qty, cost_eur, unit_cost_eur,
               fee_eur, acquired_at, is_closed, created_at
        from fisco_lots ${where} order by acquired_at asc limit ${limit} offset ${offset}`));
    } catch (e: any) {
      res.status(503).json({ error: "fiscal_unavailable", detail: "El registro fiscal no está disponible en este momento." });
      return;
    }
    res.json({ total, limit, offset, filters: { asset, closed }, lots: rs.map(l => ({
      id: l.id,
      operationId: l.operation_id ?? null,
      asset: l.asset ?? null,
      quantity: num(l.quantity),
      remainingQty: num(l.remaining_qty),
      costEur: num(l.cost_eur),
      unitCostEur: num(l.unit_cost_eur),
      feeEur: num(l.fee_eur),
      acquiredAt: l.acquired_at ? new Date(l.acquired_at).toISOString() : null,
      isClosed: l.is_closed === true,
      persistedAt: l.created_at ? new Date(l.created_at).toISOString() : null,
    })), serverTime: new Date().toISOString() });
  }));

  // Informe fiscal anual agregado por activo desde fisco_summary (registro real del motor).
  app.get("/api/orion/v1/fiscal/reports", asyncRoute(async (req, res) => {
    if (!(await requireDevice(req, res))) return;
    const year = req.query.year ? Number(req.query.year) : null;
    if (req.query.year && (!Number.isInteger(year) || (year as number) < 1900 || (year as number) > 2200)) {
      res.status(400).json({ error: "invalid_year" });
      return;
    }
    let yearRows: any[], totalsRow: any;
    try {
      if (year != null) {
        yearRows = rows(await db.execute(sql`
          select fiscal_year, asset, total_acquisitions, total_disposals,
                 total_cost_basis_eur, total_proceeds_eur, total_gain_loss_eur, total_fees_eur,
                 updated_at
          from fisco_summary where fiscal_year = ${year} order by asset asc`));
        totalsRow = rows(await db.execute(sql`
          select count(*)::int as operation_count from fisco_operations
          where extract(year from executed_at)::int = ${year}`))[0] ?? {};
      } else {
        yearRows = rows(await db.execute(sql`
          select fiscal_year, asset, total_acquisitions, total_disposals,
                 total_cost_basis_eur, total_proceeds_eur, total_gain_loss_eur, total_fees_eur,
                 updated_at
          from fisco_summary order by fiscal_year desc, asset asc`));
        totalsRow = rows(await db.execute(sql`select count(*)::int as operation_count from fisco_operations`))[0] ?? {};
      }
    } catch (e: any) {
      res.status(503).json({ error: "fiscal_unavailable", detail: "El registro fiscal no está disponible en este momento." });
      return;
    }
    const assets = yearRows.map(r => ({
      asset: r.asset,
      acquisitions: num(r.total_acquisitions),
      disposals: num(r.total_disposals),
      costBasisEur: num(r.total_cost_basis_eur),
      proceedsEur: num(r.total_proceeds_eur),
      gainLossEur: num(r.total_gain_loss_eur),
      feesEur: num(r.total_fees_eur),
    }));
    const sum = (k: keyof typeof assets[number]) => assets.reduce((a, r) => a + (num(r[k]) ?? 0), 0);
    res.json({
      year,
      operationCount: num(totalsRow.operation_count) ?? 0,
      assets,
      totals: assets.length ? {
        costBasisEur: sum("costBasisEur"),
        proceedsEur: sum("proceedsEur"),
        gainLossEur: sum("gainLossEur"),
        feesEur: sum("feesEur"),
      } : null,
      updatedAt: yearRows.length && yearRows[0].updated_at ? new Date(yearRows[0].updated_at).toISOString() : null,
      note: "Agregado anual persistido por el motor fiscal (matching FIFO), en EUR. Registro informativo; no constituye asesoramiento fiscal. Sin resumen persistido para el año se devuelve assets vacío y totals null.",
      serverTime: new Date().toISOString(),
    });
  }));

  // Detalle de una operación con sus disposiciones FIFO (coste y ganancia reales).
  app.get("/api/orion/v1/fiscal/operations/:id", asyncRoute(async (req, res) => {
    if (!(await requireDevice(req, res))) return;
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) { res.status(400).json({ error: "invalid_id" }); return; }
    let op: any, disposals: any[];
    try {
      op = rows(await db.execute(sql`
        select id, exchange, external_id, op_type, asset, amount, price_eur, total_eur,
               fee_eur, counter_asset, pair, executed_at, created_at
        from fisco_operations where id = ${id}`))[0];
      if (!op) { res.status(404).json({ error: "not_found" }); return; }
      disposals = rows(await db.execute(sql`
        select d.quantity, d.proceeds_eur, d.cost_basis_eur, d.gain_loss_eur, d.disposed_at,
               l.unit_cost_eur, l.acquired_at as lot_acquired_at
        from fisco_disposals d join fisco_lots l on l.id = d.lot_id
        where d.sell_operation_id = ${id} order by l.acquired_at`));
    } catch (e: any) {
      res.status(503).json({ error: "fiscal_unavailable" });
      return;
    }
    res.json({
      operation: {
        id: op.id, type: op.op_type ?? null, asset: op.asset ?? null,
        platform: op.exchange ?? null, pair: op.pair ?? null,
        quantity: num(op.amount), priceEur: num(op.price_eur), totalEur: num(op.total_eur),
        feeEur: num(op.fee_eur), counterAsset: op.counter_asset ?? null,
        ts: op.executed_at ? new Date(op.executed_at).toISOString() : null,
        persistedAt: op.created_at ? new Date(op.created_at).toISOString() : null,
        externalId: op.external_id ?? null,
      },
      disposals: disposals.map(d => ({
        quantity: num(d.quantity),
        proceedsEur: num(d.proceeds_eur),
        costBasisEur: num(d.cost_basis_eur),
        gainLossEur: num(d.gain_loss_eur),
        disposedAt: d.disposed_at ? new Date(d.disposed_at).toISOString() : null,
        lotUnitCostEur: num(d.unit_cost_eur),
        lotAcquiredAt: d.lot_acquired_at ? new Date(d.lot_acquired_at).toISOString() : null,
      })),
      serverTime: new Date().toISOString(),
    });
  }));

  // ── Salud del contrato (diagnóstico sin datos sensibles) ──
  app.get("/api/orion/health", asyncRoute(async (_req, res) => {
    res.json({ ok: true, service: "orion", version: 1 });
  }));

  // endpoint interno de scan (protegido: solo invocación del propio servidor vía scheduler)
  void producer;
}
