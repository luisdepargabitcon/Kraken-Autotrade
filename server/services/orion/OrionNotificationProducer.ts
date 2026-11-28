/**
 * OrionNotificationProducer — traduce hechos persistidos del sistema a los 4 avisos
 * obligatorios de ORIÓN. Solo observa estados ya persistidos: jamás ejecuta operaciones.
 *
 * Los 4 avisos obligatorios (orden #24):
 *  1. apertura    — apertura de posición reconciliada (ciclo activo persistido con compra aplicada)
 *  2. cierre      — cierre total confirmado (ciclo cerrado con residual cero efectivo)
 *  3. oportunidad — oportunidad de compra elegible ahora (evaluación del motor, deduplicada por día/par)
 *  4. fiscal      — operación fiscal persistida (registro FISCO confirmado)
 *
 * Deduplicación: la clave de evento es estable ante reinicios (derivada del identificador
 * durable del hecho, no de timestamps), por lo que re-ejecutar el productor tras un
 * reinicio o una repetición de scan no duplica avisos (ON CONFLICT DO NOTHING).
 */
import type { OrionNotificationService } from "./OrionNotificationService.js";
import { OrionKeys, utcDayKey } from "./OrionNotificationService.js";
import { sql } from "drizzle-orm";

function rows(result: unknown): any[] {
  return Array.isArray((result as any)?.rows) ? (result as any).rows : [];
}
function usd(v: unknown): string {
  const n = Number(v);
  return Number.isFinite(n) ? n.toLocaleString("es-ES", { style: "currency", currency: "USD" }) : "—";
}

export class OrionNotificationProducer {
  constructor(private db: any, private svc: OrionNotificationService, private now: () => number = () => Date.now()) {}

  /**
   * Escaneo incremental: recorre ciclos y operaciones fiscales persistidos desde la
   * última marca y publica los avisos correspondientes. Idempotente por event_key.
   */
  async scan(): Promise<{ published: number; scanned: { openings: number; closings: number; fiscal: number } }> {
    let published = 0;
    const stats = { openings: 0, closings: 0, fiscal: 0 };

    // 1) Aperturas reconciliadas: ciclos activos con al menos una compra aplicada.
    //    La clave es el ciclo → una sola notificación por posición aunque el scan se repita.
    const openings = rows(await this.db.execute(sql`
      select c.id, c.pair, c.capital_used_usd, c.buy_count, c.avg_entry_price, c.started_at, c.mode
      from institutional_dca_cycles c
      where c.status = 'active' and coalesce(c.buy_count, 0) > 0 and c.capital_used_usd is not null
      order by c.started_at desc limit 50`));
    stats.openings = openings.length;
    for (const c of openings) {
      const r = await this.svc.publish({
        eventKey: OrionKeys.apertura(c.id),
        kind: "apertura",
        title: `Posición abierta en ${assetLabel(c.pair)}`,
        body: `Compra inicial confirmada y reconciliada. Invertido ${usd(c.capital_used_usd)} a precio medio ${usd(c.avg_entry_price)}.`,
        payload: { cycleId: c.id, pair: c.pair, mode: c.mode },
        ts: c.started_at ? new Date(c.started_at).getTime() : undefined,
      });
      if (r.inserted) published++;
    }

    // 2) Cierres totales confirmados: ciclo cerrado con residual cero efectivo.
    const closings = rows(await this.db.execute(sql`
      select c.id, c.pair, c.realized_pnl_usd, c.close_reason, c.closed_at, c.capital_used_usd
      from institutional_dca_cycles c
      where c.status = 'closed' and coalesce(c.total_quantity, 0) < 1e-12
        and c.closed_at is not null and c.closed_at > now() - interval '45 days'
      order by c.closed_at desc limit 50`));
    stats.closings = closings.length;
    for (const c of closings) {
      const pnl = Number(c.realized_pnl_usd);
      const resultado = Number.isFinite(pnl)
        ? `Resultado ${pnl >= 0 ? "+" : ""}${usd(pnl)}`
        : "Resultado registrado en el detalle del ciclo";
      const r = await this.svc.publish({
        eventKey: OrionKeys.cierre(c.id),
        kind: "cierre",
        title: `Posición cerrada en ${assetLabel(c.pair)}`,
        body: `Cierre total confirmado (${closeReasonLabel(c.close_reason)}). ${resultado}.`,
        payload: { cycleId: c.id, pair: c.pair, closeReason: c.close_reason, realizedPnlUsd: Number.isFinite(pnl) ? pnl : null },
        ts: c.closed_at ? new Date(c.closed_at).getTime() : undefined,
      });
      if (r.inserted) published++;
    }

    // 4) Operaciones fiscales persistidas.
    let fiscalRows: any[] = [];
    try {
      fiscalRows = rows(await this.db.execute(sql`
        select id, type, asset, platform, quantity, price, gross, ts
        from fisco_operations
        where ts is not null and ts > now() - interval '45 days'
        order by ts desc limit 100`));
    } catch {
      fiscalRows = []; // tabla fiscal aún no presente en este despliegue: no bloquea el resto de avisos
    }
    stats.fiscal = fiscalRows.length;
    for (const op of fiscalRows) {
      const tipo = op.type === "sell" ? "Venta" : op.type === "buy" ? "Compra" : "Operación";
      const r = await this.svc.publish({
        eventKey: OrionKeys.fiscal(op.id),
        kind: "fiscal",
        title: `${tipo} registrada en el histórico fiscal`,
        body: `${tipo} de ${op.asset ?? "activo"} persistida en ${op.platform ?? "la plataforma"} por ${usd(op.gross)}. Disponible en la sección Fiscal.`,
        payload: { operationId: op.id, type: op.type, asset: op.asset, platform: op.platform },
        ts: op.ts ? new Date(op.ts).getTime() : undefined,
      });
      if (r.inserted) published++;
    }

    return { published, scanned: stats };
  }

  /**
   * 3) Oportunidad de compra elegible ahora. El motor decide la elegibilidad: este método
   * solo publica el aviso cuando el motor la señala, deduplicada por par y día UTC para
   * no repetir el aviso en cada evaluación del mismo día.
   */
  async publishOpportunity(input: {
    pair: string;
    price?: number | null;
    reason?: string | null;
    ts?: number;
  }): Promise<{ inserted: boolean }> {
    const ts = input.ts ?? this.now();
    return this.svc.publish({
      eventKey: OrionKeys.oportunidad(input.pair, utcDayKey(ts)),
      kind: "oportunidad",
      title: `Oportunidad de compra en ${assetLabel(input.pair)}`,
      body: `El motor considera elegible una compra ahora${input.price ? ` cerca de ${usd(input.price)}` : ""}. El sistema actúa según su configuración; este aviso es informativo.`,
      payload: { pair: input.pair, price: input.price ?? null, reason: input.reason ?? null },
      ts,
    });
  }
}

function assetLabel(pair: unknown): string {
  const a = String(pair ?? "").split("/")[0];
  if (a === "BTC") return "Bitcoin";
  if (a === "ETH") return "Ethereum";
  return a || "el activo";
}
function closeReasonLabel(reason: unknown): string {
  const m: Record<string, string> = {
    take_profit: "objetivo alcanzado", trailing: "trailing", breakeven: "break-even",
    manual: "cierre manual", emergency: "cierre de emergencia", plus: "venta PLUS",
    stop_loss: "stop-loss", recovery: "recuperación",
  };
  return m[String(reason ?? "")] ?? String(reason ?? "cierre");
}
