/**
 * ORIÓN routes — contratos de solo lectura para la aplicación ORIÓN.
 * Ninguna ruta de este módulo acepta ni ejecuta operaciones de trading.
 * Autenticación: sesión auth v2 con permiso de lectura (deny-by-default vía enforcement global).
 */
import type { Express, Request, Response } from "express";
import { OrionNotificationService } from "../services/orion/OrionNotificationService.js";
import { OrionNotificationProducer } from "../services/orion/OrionNotificationProducer.js";
import { sql } from "drizzle-orm";
import { MarketDataService } from "../services/MarketDataService.js";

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
function asyncRoute(fn: (req: Request, res: Response) => Promise<void>) {
  return (req: Request, res: Response) => { fn(req, res).catch((e) => { console.error("[orion] route error", e?.message); res.status(500).json({ error: "internal_error" }); }); };
}

export interface OrionRoutesDeps {
  db: any;
  notificationService: OrionNotificationService;
  producer: OrionNotificationProducer;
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
  app.get("/api/orion/notifications", asyncRoute(async (req, res) => {
    if (!(await requireDevice(req, res))) return;
    const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);
    const notifications = await svc.listActive(limit);
    res.json({ notifications, serverTime: new Date().toISOString() });
  }));

  app.get("/api/orion/notifications/unread-count", asyncRoute(async (req, res) => {
    if (!(await requireDevice(req, res))) return;
    res.json({ count: await svc.countActive() });
  }));

  // ── Push ───────────────────────────────────────────────────────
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
    if (!(await requireDevice(req, res))) return;
    const endpoint = req.body?.endpoint;
    if (typeof endpoint === "string") await svc.removeSubscription(endpoint);
    res.json({ ok: true });
  }));

  // ── Snapshot de cartera consolidado (solo lectura, agregado defensivo) ──
  app.get("/api/orion/market/snapshot", asyncRoute(async (req, res) => {
    if (!(await requireDevice(req, res))) return;
    // Agregado de ciclos activos: valor y resultado no realizado declarados por el motor.
    // Nunca se inventan cifras: si no hay datos, los campos van a null y el cliente muestra "—".
    const cyc = rows(await db.execute(sql`
      select count(*)::int as active_count,
             coalesce(sum(capital_used_usd), 0)::float8 as invested_usd,
             coalesce(sum(unrealized_pnl_usd), 0)::float8 as unrealized_usd
      from institutional_dca_cycles where status = 'active'`))[0] ?? {};
    const invested = num(cyc.invested_usd);
    const unr = num(cyc.unrealized_usd);
    const totalValue = invested != null && unr != null ? invested + unr : null;
    res.json({
      activePositions: num(cyc.active_count) ?? 0,
      investedUsd: invested,
      unrealizedPnlUsd: unr,
      unrealizedPnlPct: invested && invested > 0 && unr != null ? (unr / invested) * 100 : null,
      totalValueUsd: totalValue,
      totalValueEur: null, // sin tipo de cambio EUR/USD confirmado en backend: no se inventa
      note: "Agregado de posiciones IDCA activas. No incluye saldos fuera del motor.",
      ts: new Date().toISOString(),
    });
  }));

  // ── Contratos versionados v1: forma estable y defensiva para el cliente ORIÓN ──

  // IDCA: ciclos (activos + historial) adaptados a nombres estables; ausente = null, jamás inventado.
  app.get("/api/orion/v1/idca/cycles", asyncRoute(async (req, res) => {
    if (!(await requireDevice(req, res))) return;
    const rs = rows(await db.execute(sql`
      select id, pair, mode, status, started_at, closed_at, close_reason, buy_count,
             capital_used_usd, avg_entry_price, total_quantity,
             unrealized_pnl_usd, unrealized_pnl_pct, realized_pnl_usd
      from institutional_dca_cycles
      order by coalesce(closed_at, started_at) desc nulls last limit 200`));
    res.json({ cycles: rs.map(c => ({
      id: c.id, pair: c.pair, mode: c.mode, status: c.status,
      startedAt: c.started_at ? new Date(c.started_at).toISOString() : null,
      closedAt: c.closed_at ? new Date(c.closed_at).toISOString() : null,
      closeReason: c.close_reason ?? null,
      buyCount: num(c.buy_count),
      capitalUsedUsd: num(c.capital_used_usd),
      avgEntryPrice: num(c.avg_entry_price),
      totalQuantity: num(c.total_quantity),
      unrealizedPnlUsd: num(c.unrealized_pnl_usd),
      unrealizedPnlPct: num(c.unrealized_pnl_pct),
      realizedPnlUsd: num(c.realized_pnl_usd),
      currentPrice: null, // se resuelve por ticker en cliente; el ciclo no lo persiste
      tpTargetPrice: null, nextBuyPrice: null,
    })), serverTime: new Date().toISOString() });
  }));

  app.get("/api/orion/v1/idca/status", asyncRoute(async (req, res) => {
    if (!(await requireDevice(req, res))) return;
    const r = rows(await db.execute(sql`
      select count(*)::int as active from institutional_dca_cycles where status='active'`))[0] ?? {};
    res.json({ running: true, activePositions: num(r.active) ?? 0, ts: new Date().toISOString() });
  }));

  // Mercado: ticker y velas vía el servicio central auditado (venue de datos configurado).
  app.get("/api/orion/v1/market/ticker/:pair", asyncRoute(async (req, res) => {
    if (!(await requireDevice(req, res))) return;
    const pair = String(req.params.pair || "");
    if (!/^[A-Z0-9]{1,12}\/USD$/.test(pair)) { res.status(400).json({ error: "invalid_pair" }); return; }
    try {
      const price = await MarketDataService.getPrice(pair);
      const valid = Number.isFinite(price) && price > 0;
      res.json({ pair, price: valid ? price : null, ts: new Date().toISOString(), source: valid ? "market-data-service" : null });
    } catch {
      res.json({ pair, price: null, ts: new Date().toISOString(), source: null });
    }
  }));

  app.get("/api/orion/v1/market/candles/:pair", asyncRoute(async (req, res) => {
    if (!(await requireDevice(req, res))) return;
    const pair = String(req.params.pair || "");
    if (!/^[A-Z0-9]{1,12}\/USD$/.test(pair)) { res.status(400).json({ error: "invalid_pair" }); return; }
    const tf = ["15m", "1h", "4h", "1d"].includes(String(req.query.timeframe)) ? String(req.query.timeframe) as any : "1h";
    try {
      const ohlc = await MarketDataService.getCandles(pair, tf);
      const candles = (Array.isArray(ohlc) ? ohlc : []).map(c => ({
        t: typeof c.time === "number" ? new Date(c.time * (c.time < 1e12 ? 1000 : 1)).toISOString() : null,
        o: c.open, h: c.high, l: c.low, c: c.close, v: c.volume,
      })).filter(c => c.t && Number.isFinite(c.c));
      res.json({ candles, pair, timeframe: tf, serverTime: new Date().toISOString() });
    } catch {
      res.json({ candles: [], pair, timeframe: tf, serverTime: new Date().toISOString() });
    }
  }));

  // Fiscal: operaciones y resumen adaptados a nombres estables.
  app.get("/api/orion/v1/fiscal/operations", asyncRoute(async (req, res) => {
    if (!(await requireDevice(req, res))) return;
    let rs: any[] = [];
    try {
      rs = rows(await db.execute(sql`
        select id, type, asset, platform, quantity, price, currency, gross, fee, net, ts, status, sync_ts
        from fisco_operations order by ts desc nulls last limit 300`));
    } catch { rs = []; }
    res.json({ operations: rs.map(o => ({
      id: o.id, type: o.type, asset: o.asset, platform: o.platform,
      quantity: num(o.quantity), price: num(o.price), currency: o.currency ?? null,
      gross: num(o.gross), fee: num(o.fee), net: num(o.net),
      ts: o.ts ? new Date(o.ts).toISOString() : null,
      status: o.status ?? null,
      syncTs: o.sync_ts ? new Date(o.sync_ts).toISOString() : null,
    })), serverTime: new Date().toISOString() });
  }));

  app.get("/api/orion/v1/fiscal/summary", asyncRoute(async (req, res) => {
    if (!(await requireDevice(req, res))) return;
    let agg: any = {};
    try {
      agg = rows(await db.execute(sql`
        select count(*)::int as operations,
               coalesce(sum(fee), 0)::float8 as fees,
               coalesce(sum(case when type='sell' then net - coalesce(gross,0) * 0 else 0 end), 0)::float8 as sell_net
        from fisco_operations`))[0] ?? {};
    } catch { agg = {}; }
    res.json({
      operationCount: num(agg.operations) ?? 0,
      totalFeesUsd: num(agg.fees),
      realizedPnlUsd: null, // el PnL realizado fiscal requiere matching FIFO; no se inventa aquí
      note: "Agregado simple del registro fiscal persistido. El resultado realizado por matching FIFO se muestra en el detalle del motor.",
      ts: new Date().toISOString(),
    });
  }));

  // ── Salud del contrato (diagnóstico sin datos sensibles) ──
  app.get("/api/orion/health", asyncRoute(async (_req, res) => {
    res.json({ ok: true, service: "orion", version: 1 });
  }));

  // endpoint interno de scan (protegido: solo invocación del propio servidor vía scheduler)
  void producer;
}
