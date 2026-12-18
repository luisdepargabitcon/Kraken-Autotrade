/**
 * OrionNotificationService — centro durable de avisos ORIÓN.
 *
 * Garantías:
 * - Deduplicación por event_key (UNIQUE): el mismo evento jamás produce dos avisos,
 *   incluso con emisión concurrente o repetida tras reinicio.
 * - Vigencia: cada tipo define su TTL; los avisos caducados no se sirven ni se empujan.
 * - Solo lectura de operaciones: este servicio jamás ejecuta ni propone operaciones,
 *   solo informa de hechos ya persistidos por los motores.
 * - Push best-effort con estado durable: pending/sent/failed/disabled, con reintentos
 *   acotados y registro del último error. Un fallo de push jamás borra el aviso.
 */
import { sql } from "drizzle-orm";

export type OrionNoticeKind = "apertura" | "cierre" | "oportunidad" | "fiscal";

export interface OrionNotice {
  eventKey: string;
  kind: OrionNoticeKind;
  title: string;
  body: string;
  payload?: Record<string, unknown> | null;
  seq?: number | null;
  createdAt: string;
  expiresAt: string | null;
}

const TTL_MS: Record<OrionNoticeKind, number | null> = {
  apertura: 7 * 24 * 3600e3,
  cierre: 30 * 24 * 3600e3,
  oportunidad: 12 * 3600e3,
  fiscal: null, // permanente hasta descarte del usuario en el cliente
};

function rows(result: unknown): any[] {
  return Array.isArray((result as any)?.rows) ? (result as any).rows : [];
}

export class OrionNotificationService {
  constructor(private db: any, private now: () => number = () => Date.now()) {}

  /** Inserta el aviso de forma idempotente. Devuelve true si es nuevo (no duplicado). */
  async publish(input: {
    eventKey: string;
    kind: OrionNoticeKind;
    title: string;
    body?: string;
    payload?: Record<string, unknown> | null;
    seq?: number | null;
    ts?: number;
  }): Promise<{ inserted: boolean }> {
    if (!input.eventKey || input.eventKey.length > 200) throw new Error("invalid_event_key");
    if (!TTL_MS.hasOwnProperty(input.kind)) throw new Error("invalid_kind");
    const created = input.ts ?? this.now();
    const ttl = TTL_MS[input.kind];
    const expires = ttl != null ? new Date(created + ttl) : null;
    const r = rows(await this.db.execute(sql`
      insert into orion_notifications (event_key, kind, title, body, payload, seq, created_at, expires_at)
      values (${input.eventKey}, ${input.kind}, ${input.title.slice(0, 200)}, ${(input.body ?? "").slice(0, 1000)},
        ${input.payload ? JSON.stringify(input.payload) : null}::jsonb, ${input.seq ?? null},
        ${new Date(created)}, ${expires})
      on conflict (event_key) do update set
        title=excluded.title, body=excluded.body, payload=excluded.payload, seq=excluded.seq,
        created_at=excluded.created_at, expires_at=excluded.expires_at,
        push_status='pending', push_attempts=0, push_sent_at=null, push_last_error=null
      where orion_notifications.expires_at is not null
        and orion_notifications.expires_at <= excluded.created_at
      returning id`));
    return { inserted: r.length > 0 };
  }

  /** Avisos vigentes (no caducados), más recientes primero. */
  async listActive(limit = 100): Promise<OrionNotice[]> {
    const rs = rows(await this.db.execute(sql`
      select event_key, kind, title, body, payload, seq, created_at, expires_at
      from orion_notifications
      where expires_at is null or expires_at > ${new Date(this.now())}
      order by created_at desc
      limit ${Math.min(Math.max(limit, 1), 500)}`));
    return rs.map(asNotice);
  }

  async countActive(): Promise<number> {
    return Number(rows(await this.db.execute(sql`
      select count(*)::int c from orion_notifications
      where expires_at is null or expires_at > ${new Date(this.now())}`))[0]?.c || 0);
  }

  /** Lote de avisos pendientes de push, en orden de creación. */
  async pendingPush(limit = 20): Promise<(OrionNotice & { id: number; attempts: number })[]> {
    const rs = rows(await this.db.execute(sql`
      select id, event_key, kind, title, body, payload, seq, created_at, expires_at, push_attempts
      from orion_notifications
      where push_status = 'pending'
        and (expires_at is null or expires_at > ${new Date(this.now())})
      order by created_at asc
      limit ${limit}`));
    return rs.map(r => ({ id: Number(r.id), attempts: Number(r.push_attempts || 0), ...asNotice(r) }));
  }

  async markPushSent(id: number): Promise<void> {
    await this.db.execute(sql`update orion_notifications set push_status='sent', push_sent_at=now(), push_attempts=push_attempts+1 where id=${id}`);
  }
  async markPushFailed(id: number, error: string): Promise<void> {
    await this.db.execute(sql`update orion_notifications set push_status='failed', push_last_error=${String(error).slice(0, 300)}, push_attempts=push_attempts+1 where id=${id}`);
  }
  /** Marca el aviso como no empujable (sin suscripciones) pero conserva el registro. */
  async markPushDisabled(id: number): Promise<void> {
    await this.db.execute(sql`update orion_notifications set push_status='disabled' where id=${id}`);
  }
  /** Reencola un fallo transitorio para el siguiente ciclo (acotado por push_attempts). */
  async requeuePush(id: number, error: string): Promise<void> {
    await this.db.execute(sql`update orion_notifications set push_last_error=${String(error).slice(0, 300)}, push_attempts=push_attempts+1 where id=${id}`);
  }

  // ── Suscripciones push y entrega por dispositivo ────────────────
  async saveSubscription(deviceId: string, subscription: unknown, platform: string): Promise<void> {
    const endpoint = (subscription as any)?.endpoint;
    if (typeof endpoint !== "string" || endpoint.length < 10 || endpoint.length > 1000) throw new Error("invalid_endpoint");
    const saved = rows(await this.db.execute(sql`
      insert into orion_push_subscriptions (device_id, endpoint, subscription, platform)
      values (${deviceId}, ${endpoint}, ${JSON.stringify(subscription)}::jsonb, ${platform.slice(0, 40)})
      on conflict (endpoint) do update set device_id=excluded.device_id, subscription=excluded.subscription, platform=excluded.platform, revoked_at=null
      returning id`))[0];
    // Un dispositivo nuevo o reactivado puede recibir avisos vigentes existentes.
    await this.ensureDeliveriesForSubscription(Number(saved.id));
  }
  async removeSubscription(endpoint: string): Promise<void> {
    await this.db.execute(sql`update orion_push_subscriptions set revoked_at=now() where endpoint=${endpoint}`);
  }
  async removeSubscriptionForDevice(deviceId: string, endpoint: string): Promise<void> {
    await this.db.execute(sql`update orion_push_subscriptions set revoked_at=now() where endpoint=${endpoint} and device_id=${deviceId}`);
  }
  async activeSubscriptions(): Promise<{ id: number; deviceId: string; endpoint: string; subscription: any; platform: string }[]> {
    return rows(await this.db.execute(sql`
      select id, device_id, endpoint, subscription, platform from orion_push_subscriptions where revoked_at is null`))
      .map(r => ({ id: Number(r.id), deviceId: r.device_id, endpoint: r.endpoint, subscription: r.subscription, platform: r.platform }));
  }
  async pruneSubscription(endpoint: string): Promise<void> {
    await this.db.execute(sql`delete from orion_push_subscriptions where endpoint=${endpoint}`);
  }

  /** Preferencias autenticadas por dispositivo para los cuatro tipos obligatorios. */
  async savePushPreferences(deviceId: string, prefs: Partial<Record<OrionNoticeKind, boolean>>): Promise<void> {
    for (const kind of ["apertura", "cierre", "oportunidad", "fiscal"] as const) {
      if (typeof prefs[kind] !== "boolean") continue;
      await this.db.execute(sql`
        insert into orion_push_preferences (device_id, kind, enabled, updated_at)
        values (${deviceId}, ${kind}, ${prefs[kind]}, now())
        on conflict (device_id, kind) do update set enabled=excluded.enabled, updated_at=now()`);
    }
    // Reevalúa entregas: desactivadas => disabled; reactivadas => pendientes.
    await this.db.execute(sql`
      update orion_notification_deliveries d set status='disabled', updated_at=now()
      from orion_push_subscriptions s, orion_notifications n, orion_push_preferences p
      where d.subscription_id=s.id and d.notification_id=n.id and p.device_id=s.device_id and p.kind=n.kind
        and s.device_id=${deviceId} and p.enabled=false and d.status in ('pending','sending')`);
    await this.preparePushDeliveries(500);
  }
  async pushPreferences(deviceId: string): Promise<Record<OrionNoticeKind, boolean>> {
    const rs = rows(await this.db.execute(sql`select kind, enabled from orion_push_preferences where device_id=${deviceId}`));
    const out = { apertura: true, cierre: true, oportunidad: true, fiscal: true } as Record<OrionNoticeKind, boolean>;
    for (const r of rs) if (out.hasOwnProperty(r.kind)) out[r.kind as OrionNoticeKind] = !!r.enabled;
    return out;
  }

  /**
   * Materializa trabajos pendientes por aviso+suscripción respetando preferencias.
   * Dedup por UNIQUE(notification_id, subscription_id).
   */
  async preparePushDeliveries(limit = 200): Promise<number> {
    const rs = rows(await this.db.execute(sql`
      insert into orion_notification_deliveries (notification_id, subscription_id)
      select n.id, s.id
      from orion_notifications n
      join orion_push_subscriptions s on s.revoked_at is null
      left join orion_push_preferences p on p.device_id = s.device_id and p.kind = n.kind
      where n.push_status = 'pending'
        and (n.expires_at is null or n.expires_at > ${new Date(this.now())})
        and coalesce(p.enabled, true) = true
      order by n.created_at asc
      limit ${limit}
      on conflict (notification_id, subscription_id) do nothing
      returning id`));
    return rs.length;
  }

  private async ensureDeliveriesForSubscription(subscriptionId: number): Promise<void> {
    const rs = rows(await this.db.execute(sql`
      insert into orion_notification_deliveries (notification_id, subscription_id)
      select n.id, ${subscriptionId}
      from orion_notifications n
      join orion_push_subscriptions s on s.id=${subscriptionId} and s.revoked_at is null
      left join orion_push_preferences p on p.device_id=s.device_id and p.kind=n.kind
      where (n.expires_at is null or n.expires_at > ${new Date(this.now())})
        and coalesce(p.enabled, true)=true
      on conflict (notification_id, subscription_id) do update
        set status = case when orion_notification_deliveries.status in ('failed','disabled') then 'pending' else orion_notification_deliveries.status end,
            updated_at = now()
      returning notification_id`));
    if (rs.length) {
      await this.db.execute(sql`
        update orion_notifications n set push_status='pending'
        where n.id in (select notification_id from orion_notification_deliveries where subscription_id=${subscriptionId} and status='pending')`);
    }
  }

  /** Avisos vigentes sin ningún dispositivo elegible: conservados, no empujables. */
  async disableUndeliveredNotices(): Promise<number> {
    const rs = rows(await this.db.execute(sql`
      update orion_notifications set push_status='disabled'
      where id in (
        select n.id from orion_notifications n
        where n.push_status='pending'
          and (n.expires_at is null or n.expires_at > ${new Date(this.now())})
          and not exists (
            select 1 from orion_notification_deliveries d
            join orion_push_subscriptions s on s.id=d.subscription_id and s.revoked_at is null
            where d.notification_id=n.id and d.status in ('pending','sending','sent','failed')
          )
      )
      returning id`));
    return rs.length;
  }

  /** Reclama trabajos de forma segura entre procesos (SKIP LOCKED + lease con token). */
  async claimPushDeliveries(claimedBy: string, limit = 50): Promise<any[]> {
    return rows(await this.db.execute(sql`
      with picked as (
        select d2.id, d2.notification_id, d2.subscription_id, d2.attempts,
               n.event_key, n.kind, n.title, n.body, n.payload, n.created_at,
               s.endpoint, s.subscription, s.platform, s.device_id
        from orion_notification_deliveries d2
        join orion_notifications n on n.id=d2.notification_id
        join orion_push_subscriptions s on s.id=d2.subscription_id and s.revoked_at is null
        where (d2.status='pending' or (d2.status='sending' and d2.updated_at < now() - interval '5 minutes'))
          and (n.expires_at is null or n.expires_at > ${new Date(this.now())})
        order by d2.id asc
        limit ${limit}
        for update skip locked
      )
      update orion_notification_deliveries d set status='sending', claimed_by=${claimedBy}, claimed_at=now(), updated_at=now()
      from picked p
      where d.id = p.id
      returning d.id as delivery_id, p.notification_id, p.subscription_id, p.attempts,
                p.event_key, p.kind, p.title, p.body, p.payload, p.created_at,
                p.endpoint, p.subscription, p.platform, p.device_id`));
  }

  /**
   * Verificación justo antes del envío: la entrega sigue reclamada por ESTE
   * despachador, la suscripción no está revocada, el aviso no ha caducado ni ha
   * sido revocado y la preferencia del dispositivo sigue habilitada.
   */
  async stillDeliverable(deliveryId: number, claimedBy: string): Promise<boolean> {
    const r = rows(await this.db.execute(sql`
      select d.id from orion_notification_deliveries d
      join orion_notifications n on n.id=d.notification_id
      join orion_push_subscriptions s on s.id=d.subscription_id and s.revoked_at is null
      left join orion_push_preferences p on p.device_id=s.device_id and p.kind=n.kind
      where d.id=${deliveryId} and d.status='sending' and d.claimed_by=${claimedBy}
        and (n.expires_at is null or n.expires_at > ${new Date(this.now())})
        and coalesce(p.enabled, true)`));
    return r.length > 0;
  }

  // Todas las mutaciones posteriores al claim exigen el token del lease —
  // un worker obsoleto no puede completar entregas ajenas.
  async markDeliverySent(deliveryId: number, claimedBy: string): Promise<void> {
    const r = await this.db.execute(sql`update orion_notification_deliveries set status='sent', sent_at=now(), attempts=attempts+1, updated_at=now() where id=${deliveryId} and claimed_by=${claimedBy} and status='sending' returning id`);
    if (!rows(r).length) return;
    await this.refreshNoticePushStatus(deliveryId);
  }
  async requeueDelivery(deliveryId: number, error: string, claimedBy: string): Promise<void> {
    const r = await this.db.execute(sql`update orion_notification_deliveries set status='pending', claimed_by=null, claimed_at=null, last_error=${String(error).slice(0, 300)}, attempts=attempts+1, updated_at=now() where id=${deliveryId} and claimed_by=${claimedBy} and status='sending' returning id`);
    if (!rows(r).length) return;
    await this.refreshNoticePushStatus(deliveryId);
  }
  async failDelivery(deliveryId: number, error: string, claimedBy: string): Promise<void> {
    const r = await this.db.execute(sql`update orion_notification_deliveries set status='failed', last_error=${String(error).slice(0, 300)}, attempts=attempts+1, updated_at=now() where id=${deliveryId} and claimed_by=${claimedBy} and status='sending' returning id`);
    if (!rows(r).length) return;
    await this.refreshNoticePushStatus(deliveryId);
  }
  async disableDelivery(deliveryId: number, claimedBy: string): Promise<void> {
    const r = await this.db.execute(sql`update orion_notification_deliveries set status='disabled', updated_at=now() where id=${deliveryId} and claimed_by=${claimedBy} and status='sending' returning id`);
    if (!rows(r).length) return;
    await this.refreshNoticePushStatus(deliveryId);
  }

  /** Revocación inmediata de una oportunidad (reevaluación negativa del motor). */
  async expireOpportunities(f: { pair: string; level?: unknown; mode?: unknown }): Promise<number> {
    const r = await this.db.execute(sql`
      update orion_notifications
      set expires_at = ${new Date(this.now())}
      where kind = 'oportunidad'
        and (expires_at is null or expires_at > ${new Date(this.now())})
        and payload->>'pair' = ${f.pair}
        and payload->>'level' is not distinct from ${f.level != null ? String(f.level) : null}
        and payload->>'mode' is not distinct from ${f.mode != null ? String(f.mode) : null}`);
    return Number((r as any).rowCount ?? 0);
  }

  /** Estado agregado honesto: sent solo cuando todas las entregas activas terminaron. */
  private async refreshNoticePushStatus(deliveryId: number): Promise<void> {
    const n = rows(await this.db.execute(sql`select notification_id from orion_notification_deliveries where id=${deliveryId}`))[0];
    if (!n) return;
    await this.db.execute(sql`
      update orion_notifications n set push_status = coalesce((
        select case
          when count(*) filter (where d.status in ('pending','sending')) > 0 then 'pending'
          when count(*) filter (where d.status = 'failed') > 0 then 'failed'
          when count(*) filter (where d.status = 'sent') > 0 then 'sent'
          else 'disabled'
        end
        from orion_notification_deliveries d
        join orion_push_subscriptions s on s.id=d.subscription_id and s.revoked_at is null
        where d.notification_id = ${n.notification_id}
      ), 'pending')
      where n.id=${n.notification_id}`);
  }

  // ── Estado auxiliar durable (p. ej. última evaluación de oportunidad) ──
  async getState(key: string): Promise<any | null> {
    const r = rows(await this.db.execute(sql`select value from orion_notification_state where key=${key}`))[0];
    return r?.value ?? null;
  }
  async setState(key: string, value: unknown): Promise<void> {
    await this.db.execute(sql`
      insert into orion_notification_state (key, value, updated_at) values (${key}, ${JSON.stringify(value)}::jsonb, now())
      on conflict (key) do update set value=excluded.value, updated_at=now()`);
  }
}

function asNotice(r: any): OrionNotice {
  return {
    eventKey: r.event_key,
    kind: r.kind,
    title: r.title,
    body: r.body,
    payload: r.payload ?? null,
    seq: r.seq != null ? Number(r.seq) : null,
    createdAt: new Date(r.created_at).toISOString(),
    expiresAt: r.expires_at ? new Date(r.expires_at).toISOString() : null,
  };
}

// ── Event keys canónicas: estables ante reinicios y repeticiones ──────────
export const OrionKeys = {
  apertura: (cycleId: string | number) => `apertura:ciclo:${cycleId}`,
  cierre: (cycleId: string | number) => `cierre:ciclo:${cycleId}`,
  oportunidad: (pair: string, dayUtc: string) => `oportunidad:${pair}:${dayUtc}`,
  fiscal: (operationId: string | number) => `fiscal:op:${operationId}`,
};
export function utcDayKey(ts: number): string {
  return new Date(ts).toISOString().slice(0, 10);
}
