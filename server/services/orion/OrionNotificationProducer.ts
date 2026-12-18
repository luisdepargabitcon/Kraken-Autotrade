/**
 * OrionNotificationProducer — traduce hechos persistidos del sistema a los 4 avisos
 * obligatorios de ORIÓN usando la evidencia real del esquema del bot.
 *
 * Correcciones TANGO respecto a la versión inicial:
 *  - Separación live/simulación: cada aviso declara el entorno en título y payload;
 *    jamás se mezclan ni se presentan simulaciones como operaciones reales.
 *  - Evidencia de fill: una apertura requiere orden de compra con execution_status='filled'
 *    (buy_count por sí solo no acredita compra confirmada); un cierre total requiere
 *    venta final filled y cantidad residual VÁLIDA — la ausencia o invalidez de la
 *    cantidad jamás equivale a cero (no se notifica cierre, queda para reconciliación).
 *  - Outbox causal durable (orion_domain_events): los triggers registran la
 *    transición persistida (fill, cierre, persistencia fiscal) en orden de commit.
 *    Una orden antigua que se confirma tarde genera una transición nueva; el cursor
 *    nunca la descarta por tener un ID inferior a la marca previa.
 *  - Fiscal: esquema real (op_type/executed_at/created_at); la clave usa la fecha de
 *    persistencia (created_at), no la de ejecución, para que una importación tardía
 *    no finja antigüedad ni dispare lluvia.
 *
 * Solo observa estados persistidos: jamás ejecuta ni propone operaciones.
 */
import type { OrionNotificationService } from "./OrionNotificationService.js";
import { OrionKeys, utcDayKey } from "./OrionNotificationService.js";
import { sql } from "drizzle-orm";

function rows(result: unknown): any[] {
  return Array.isArray((result as any)?.rows) ? (result as any).rows : [];
}
function usd(v: unknown): string {
  if (v == null) return "—";
  const n = Number(v);
  return Number.isFinite(n) ? n.toLocaleString("es-ES", { style: "currency", currency: "USD" }) : "—";
}
function eur(v: unknown): string {
  if (v == null) return "—";
  const n = Number(v);
  return Number.isFinite(n) ? n.toLocaleString("es-ES", { style: "currency", currency: "EUR" }) : "—";
}
function validQty(v: unknown): number | null {
  if (v == null || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

const WATERMARK_KEY = "producer_watermark";
const PAGE = 200;
const CLAIM_LEASE_MS = 60_000;

interface Watermark {
  initialized: boolean;
}

export class OrionNotificationProducer {
  private readonly instanceId = `producer-${process.pid}-${Math.random().toString(36).slice(2, 10)}`;

  constructor(private db: any, private svc: OrionNotificationService, private now: () => number = () => Date.now()) {}

  private async loadWatermark(): Promise<Watermark> {
    const w = await this.svc.getState(WATERMARK_KEY);
    return { initialized: !!w?.initialized };
  }
  private async saveWatermark(w: Watermark): Promise<void> {
    await this.svc.setState(WATERMARK_KEY, w);
  }

  /**
   * Escaneo causal sobre el outbox durable por CLAIM POR EVENTO (orden
   * 7850007060 §II). BIGSERIAL se asigna en INSERT dentro de la transacción, no
   * en commit: un cursor numérico perdería un evento cuya tx confirma tarde con
   * id inferior a otro ya observado. Cada evento lleva estado durable
   * (claimed_by/claimed_at/consumed_at): se reclama bajo FOR UPDATE SKIP
   * LOCKED + lease, se consume y se asienta (ack). Un crash tras publicar pero
   * antes del ack deja el evento reclamado; expirado el lease se reclama de
   * nuevo y la dedup por event_key convierte la republicación en no-op.
   */
  async scan(): Promise<{ published: number; scanned: { cycleEvents: number; fiscal: number }; initialized: boolean }> {
    let published = 0;
    const wm = await this.loadWatermark();
    const firstRun = !wm.initialized;
    let scannedEvents = 0;
    let scannedFiscal = 0;

    if (firstRun) {
      // Arranque sin lluvia con snapshot coherente: todos los eventos YA
      // visibles (commit aplicado) se marcan consumidos por la siembra sin
      // emitir. Un evento dentro de una tx aún no confirmada NO es visible:
      // al confirmar aparecerá como pendiente y se consumirá — nunca se pierde.
      const seeded = rows(await this.db.execute(sql`
        update orion_domain_events
        set consumed_at = now(), consumed_by = ${"seed:" + this.instanceId}
        where consumed_at is null and claimed_at is null
        returning id, event_type`));
      for (const e of seeded) (e.event_type === "fiscal_persisted" ? scannedFiscal++ : scannedEvents++);
      published += await this.seedLatestRelevant();
    } else {
      for (;;) {
        const claimed = await this.claimBatch();
        if (!claimed.length) break;
        for (const event of claimed) {
          if (event.event_type === "fiscal_persisted") scannedFiscal++;
          else scannedEvents++;
          try {
            published += await this.consumeDomainEvent(event);
            await this.db.execute(sql`
              update orion_domain_events
              set consumed_at = now(), consumed_by = ${this.instanceId},
                  claimed_by = null, claimed_at = null
              where id = ${event.id}`);
          } catch (e) {
            // El claim expira por lease y otro ciclo lo reclama — sin pérdida.
            console.error(`[orion-producer] consume failed for domain event ${event.id}:`, e);
          }
        }
        if (claimed.length < PAGE) break;
      }
    }

    await this.saveWatermark({ initialized: true });
    return { published, scanned: { cycleEvents: scannedEvents, fiscal: scannedFiscal }, initialized: firstRun };
  }

  /**
   * Reclama una página de eventos pendientes con UN UPDATE atómico: lease
   * vigente solo por su dueño, expirado por cualquiera. Si dos productores
   * reclaman a la vez el mismo evento, ambos lo procesan pero la dedup por
   * event_key mantiene exactamente un aviso por hecho — la corrección no
   * depende de la exclusividad del claim.
   */
  private async claimBatch(): Promise<any[]> {
    return rows(await this.db.execute(sql`
      update orion_domain_events
      set claimed_by = ${this.instanceId}, claimed_at = now()
      where id in (
        select id from orion_domain_events
        where consumed_at is null
          and (claimed_at is null or claimed_at < now() - (${CLAIM_LEASE_MS} || ' milliseconds')::interval)
        order by id asc
        limit ${PAGE})
      returning id, event_type, aggregate_id`));
  }

  /** Traduce una transición durable del dominio al aviso correspondiente. */
  private async consumeDomainEvent(event: any): Promise<number> {
    if (event.event_type === "order_filled") {
      const ev = rows(await this.db.execute(sql`
        select o.id as order_id, o.cycle_id, o.side, o.order_type, o.mode, o.price, o.executed_at,
               c.pair, c.status as cycle_status, c.capital_used_usd, c.avg_entry_price,
               c.realized_pnl_usd, c.close_reason, c.total_quantity, c.started_at, c.closed_at
        from institutional_dca_orders o
        join institutional_dca_cycles c on c.id = o.cycle_id
        where o.id = ${event.aggregate_id}`))[0];
      return ev ? this.publishFromCycleEvent(ev) : 0;
    }

    if (event.event_type === "cycle_closed") {
      // El cierre puede persistir después del fill de venta. Reevaluamos el ciclo
      // con su última venta filled; event_key deduplica repeticiones.
      const ev = rows(await this.db.execute(sql`
        select o.id as order_id, o.cycle_id, o.side, o.order_type, o.mode, o.price, o.executed_at,
               c.pair, c.status as cycle_status, c.capital_used_usd, c.avg_entry_price,
               c.realized_pnl_usd, c.close_reason, c.total_quantity, c.started_at, c.closed_at
        from institutional_dca_cycles c
        left join lateral (
          select * from institutional_dca_orders x
          where x.cycle_id = c.id and x.side = 'sell' and x.execution_status = 'filled' and x.voided_at is null
          order by x.id desc limit 1
        ) o on true
        where c.id = ${event.aggregate_id}`))[0];
      return ev?.order_id ? this.publishFromCycleEvent(ev) : 0;
    }

    if (event.event_type === "fiscal_persisted") {
      const op = rows(await this.db.execute(sql`
        select id, op_type, asset, exchange, amount, total_eur, executed_at, created_at
        from fisco_operations where id = ${event.aggregate_id}`))[0];
      if (!op) return 0;
      const tipo = opTypeLabel(op.op_type);
      const r = await this.svc.publish({
        eventKey: OrionKeys.fiscal(op.id),
        kind: "fiscal",
        title: `${tipo} registrada en el histórico fiscal`,
        body: `${tipo} de ${op.asset ?? "activo"} persistida desde ${op.exchange ?? "la plataforma"}${op.total_eur != null ? ` por ${eur(op.total_eur)}` : ""}. Disponible en la sección Fiscal.`,
        payload: { operationId: op.id, type: op.op_type, asset: op.asset, platform: op.exchange },
        ts: op.created_at ? new Date(op.created_at).getTime() : undefined,
      });
      return r.inserted ? 1 : 0;
    }
    return 0;
  }

  /** Emite el aviso correspondiente a un evento de ciclo con evidencia filled. */
  private async publishFromCycleEvent(ev: any): Promise<number> {
    let published = 0;
    const env = envLabel(ev.mode);

    // Apertura: la PRIMERA compra filled del ciclo (order_type base_buy o buy inicial).
    if (ev.side === "buy" && (ev.order_type === "base_buy" || ev.order_type === "initial_buy")) {
      const prior = rows(await this.db.execute(sql`
        select count(*)::int as c from institutional_dca_orders
        where cycle_id = ${ev.cycle_id} and side = 'buy' and execution_status = 'filled'
          and voided_at is null and id < ${ev.order_id}`))[0];
      if (Number(prior?.c ?? 0) === 0) {
        const r = await this.svc.publish({
          eventKey: OrionKeys.apertura(ev.cycle_id),
          kind: "apertura",
          title: `Posición abierta en ${assetLabel(ev.pair)}${env}`,
          body: `Compra inicial confirmada y reconciliada${ev.mode === "live" ? " en operación real" : " en simulación"}. Invertido ${usd(ev.capital_used_usd)} a precio medio ${usd(ev.avg_entry_price)}.`,
          payload: { cycleId: ev.cycle_id, pair: ev.pair, mode: ev.mode, orderId: ev.order_id },
          ts: ev.executed_at ? new Date(ev.executed_at).getTime() : undefined,
        });
        if (r.inserted) published++;
      }
    }

    // Cierre total confirmado: ciclo closed + venta final filled + residual
    // APLICADO cero — computado desde fills reales no anulados (compras − ventas),
    // no solo el campo total_quantity del ciclo. Exigimos acuerdo canónico:
    // residual aplicado < dust Y total_quantity < dust; discrepancia (campo vs
    // fills, fill pendiente, void) → sin aviso, queda pendiente de ajuste tardío.
    if (ev.side === "sell" && ev.cycle_status === "closed") {
      const sums = rows(await this.db.execute(sql`
        select
          coalesce(sum(quantity::numeric) filter (where side='buy'), 0) as buys,
          coalesce(sum(quantity::numeric) filter (where side='sell'), 0) as sells
        from institutional_dca_orders
        where cycle_id = ${ev.cycle_id} and execution_status = 'filled' and voided_at is null`))[0];
      const appliedResidual = validQty(sums?.buys) != null && validQty(sums?.sells) != null
        ? Number(sums.buys) - Number(sums.sells)
        : null;
      const residual = validQty(ev.total_quantity);
      if (appliedResidual !== null && appliedResidual < 1e-8 && residual !== null && residual < 1e-8) {
        const pnl = ev.realized_pnl_usd != null ? Number(ev.realized_pnl_usd) : null;
        const resultado = pnl != null && Number.isFinite(pnl)
          ? `Resultado ${pnl >= 0 ? "+" : ""}${usd(pnl)}`
          : "Resultado registrado en el detalle del ciclo";
        const r = await this.svc.publish({
          eventKey: OrionKeys.cierre(ev.cycle_id),
          kind: "cierre",
          title: `Posición cerrada en ${assetLabel(ev.pair)}${env}`,
          body: `Cierre total confirmado (${closeReasonLabel(ev.close_reason)})${ev.mode === "live" ? " en operación real" : " en simulación"}. ${resultado}.`,
          payload: { cycleId: ev.cycle_id, pair: ev.pair, mode: ev.mode, closeReason: ev.close_reason, realizedPnlUsd: pnl },
          ts: ev.executed_at ? new Date(ev.executed_at).getTime() : undefined,
        });
        if (r.inserted) published++;
      }
      // residual null o inválido o > 0: NO es cierre total confirmado — sin aviso.
    }
    return published;
  }

  /** Siembra de arranque: solo el aviso vigente más reciente por tipo (sin lluvia). */
  private async seedLatestRelevant(): Promise<number> {
    let published = 0;
    // Apertura más reciente: ciclo activo con compra filled confirmada.
    const opening = rows(await this.db.execute(sql`
      select c.id, c.pair, c.mode, c.capital_used_usd, c.avg_entry_price, c.started_at
      from institutional_dca_cycles c
      where c.status = 'active'
        and exists (select 1 from institutional_dca_orders o
                    where o.cycle_id = c.id and o.side = 'buy'
                      and o.execution_status = 'filled' and o.voided_at is null)
      order by c.started_at desc nulls last limit 1`))[0];
    if (opening) {
      const r = await this.svc.publish({
        eventKey: OrionKeys.apertura(opening.id),
        kind: "apertura",
        title: `Posición abierta en ${assetLabel(opening.pair)}${envLabel(opening.mode)}`,
        body: `Compra inicial confirmada y reconciliada. Invertido ${usd(opening.capital_used_usd)} a precio medio ${usd(opening.avg_entry_price)}.`,
        payload: { cycleId: opening.id, pair: opening.pair, mode: opening.mode },
        ts: opening.started_at ? new Date(opening.started_at).getTime() : undefined,
      });
      if (r.inserted) published++;
    }
    return published;
  }

  /**
   * 3) Oportunidad de compra elegible ahora. Solo la invoca el evaluador del motor
   * tras superar TODOS los gates; la identidad incluye par/nivel/entorno para que la
   * vigencia efectiva la determine el propio evaluador (puede revocarla publicando
   * una nueva evaluación), no un TTL ciego. El TTL de seguridad es un límite máximo.
   */
  async publishOpportunity(input: {
    pair: string;
    level?: number | string | null;
    mode?: string | null;
    price?: number | null;
    reason?: string | null;
    evaluationId?: string | null;
    ts?: number;
  }): Promise<{ inserted: boolean }> {
    const ts = input.ts ?? this.now();
    const env = input.mode ? envLabel(input.mode) : "";
    // Identidad: par/nivel/entorno/día — una repetición de la misma evaluación no duplica,
    // pero una nueva evaluación del mismo nivel el mismo día tampoco inunda.
    const levelPart = input.level != null ? `:n${input.level}` : "";
    const envPart = input.mode ? `:${input.mode}` : "";
    const r = await this.svc.publish({
      eventKey: `oportunidad:${input.pair}${envPart}${levelPart}:${utcDayKey(ts)}`,
      kind: "oportunidad",
      title: `Oportunidad de compra en ${assetLabel(input.pair)}${env}`,
      body: `El motor considera elegible una compra ahora${input.price ? ` cerca de ${usd(input.price)}` : ""}${input.mode === "simulation" ? " (evaluación en simulación)" : ""}. El sistema actúa según su configuración; este aviso es informativo.`,
      payload: {
        pair: input.pair, price: input.price ?? null, reason: input.reason ?? null,
        level: input.level ?? null, mode: input.mode ?? null, evaluationId: input.evaluationId ?? null,
      },
      ts,
    });
    return r;
  }

  /**
   * Reevaluación negativa inmediata: revoca las oportunidades vigentes de la
   * MISMA identidad (par/nivel/entorno). Otra identidad no se toca; una nueva
   * evaluación válida revive el aviso vía upsert (expirada → republicable).
   */
  async revokeOpportunity(input: { pair: string; level?: number | string | null; mode?: string | null }): Promise<number> {
    return this.svc.expireOpportunities({ pair: input.pair, level: input.level ?? null, mode: input.mode ?? null });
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
function envLabel(mode: unknown): string {
  if (mode === "live") return "";
  if (mode === "simulation" || mode === "sim") return " · simulación";
  return mode ? ` · ${String(mode)}` : "";
}
function opTypeLabel(t: unknown): string {
  // Valores reales del esquema 015: 'trade_buy' | 'trade_sell' | 'deposit' |
  // 'withdrawal' | 'conversion' | 'staking'
  const m: Record<string, string> = {
    trade_buy: "Compra", trade_sell: "Venta", buy: "Compra", sell: "Venta",
    conversion: "Conversión", trade: "Intercambio", deposit: "Depósito",
    withdrawal: "Retirada", staking: "Staking", transfer: "Transferencia",
  };
  return m[String(t ?? "")] ?? "Operación";
}
