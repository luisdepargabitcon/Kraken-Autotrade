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
      on conflict (event_key) do nothing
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

  // ── Suscripciones push ──────────────────────────────────────────
  async saveSubscription(deviceId: string, subscription: unknown, platform: string): Promise<void> {
    const endpoint = (subscription as any)?.endpoint;
    if (typeof endpoint !== "string" || endpoint.length < 10 || endpoint.length > 1000) throw new Error("invalid_endpoint");
    await this.db.execute(sql`
      insert into orion_push_subscriptions (device_id, endpoint, subscription, platform)
      values (${deviceId}, ${endpoint}, ${JSON.stringify(subscription)}::jsonb, ${platform.slice(0, 40)})
      on conflict (endpoint) do update set device_id=excluded.device_id, subscription=excluded.subscription, platform=excluded.platform, revoked_at=null`);
  }
  async removeSubscription(endpoint: string): Promise<void> {
    await this.db.execute(sql`update orion_push_subscriptions set revoked_at=now() where endpoint=${endpoint}`);
  }
  async activeSubscriptions(): Promise<{ id: number; deviceId: string; endpoint: string; subscription: any }[]> {
    return rows(await this.db.execute(sql`
      select id, device_id, endpoint, subscription from orion_push_subscriptions where revoked_at is null`))
      .map(r => ({ id: Number(r.id), deviceId: r.device_id, endpoint: r.endpoint, subscription: r.subscription }));
  }
  async pruneSubscription(endpoint: string): Promise<void> {
    await this.db.execute(sql`delete from orion_push_subscriptions where endpoint=${endpoint}`);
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
