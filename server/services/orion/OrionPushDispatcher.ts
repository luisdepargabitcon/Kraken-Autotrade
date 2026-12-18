/**
 * OrionPushDispatcher — entrega push Web Push (VAPID) con estado durable.
 *
 * - Best-effort: un fallo de entrega jamás borra el aviso; se reencola con reintentos acotados.
 * - Suscripciones muertas (404/410) se podan de forma durable.
 * - Sin claves VAPID configuradas, los avisos quedan como 'disabled' (visibles al abrir la app),
 *   nunca se descartan silenciosamente.
 * - El despachador es inyectable para tests (sendPush simulado).
 */
import type { OrionNotificationService } from "./OrionNotificationService.js";

export interface PushSender {
  (subscription: any, payload: string): Promise<void>;
}

export interface PushTransports {
  web?: PushSender | null;
  android?: PushSender | null;
  fcm?: PushSender | null;
  default?: PushSender | null;
}

export class OrionPushDispatcher {
  private timer?: NodeJS.Timeout;
  private running = false;
  private readonly claimToken = `dsp-${process.pid}-${Math.random().toString(36).slice(2, 10)}`;
  constructor(
    private svc: OrionNotificationService,
    private sendPush: PushSender | PushTransports | null,
    private intervalMs = 30_000,
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.tick(); }, this.intervalMs);
    this.timer.unref?.();
    void this.tick();
  }
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  async tick(): Promise<{ sent: number; failed: number; disabled: number }> {
    if (this.running) return { sent: 0, failed: 0, disabled: 0 };
    this.running = true;
    const out = { sent: 0, failed: 0, disabled: 0 };
    try {
      // Materializa trabajos por dispositivo y desactiva solo los avisos que no
      // tienen ningún destinatario elegible. El aviso permanece visible en app.
      await this.svc.preparePushDeliveries(200);
      out.disabled += await this.svc.disableUndeliveredNotices();
      const jobs = await this.svc.claimPushDeliveries(this.claimToken, 50);
      for (const job of jobs) {
        const sender = this.senderFor(job.platform);
        if (!sender) {
          if (job.attempts >= 4) {
            await this.svc.failDelivery(job.delivery_id, `transport_${job.platform || "unknown"}_unavailable`, this.claimToken);
            out.failed++;
          } else {
            await this.svc.requeueDelivery(job.delivery_id, `transport_${job.platform || "unknown"}_unavailable`, this.claimToken);
          }
          continue;
        }
        // Re-verificación justo antes del envío: no push tras revocación,
        // caducidad, preferencia deshabilitada o pérdida del lease.
        if (!(await this.svc.stillDeliverable(job.delivery_id, this.claimToken))) continue;
        const payload = JSON.stringify({
          title: job.title,
          body: job.body,
          eventKey: job.event_key,
          kind: job.kind,
          createdAt: job.created_at,
          data: { eventKey: job.event_key, kind: job.kind, deepLink: "orion://notifications" },
        });
        try {
          await sender(job.subscription, payload);
          await this.svc.markDeliverySent(job.delivery_id, this.claimToken);
          out.sent++;
        } catch (e: any) {
          const status = Number(e?.statusCode ?? e?.status ?? 0);
          if (status === 404 || status === 410) {
            await this.svc.pruneSubscription(job.endpoint).catch(() => {});
          }
          const msg = String(e?.message ?? e).slice(0, 200);
          if (job.attempts >= 4 || status === 404 || status === 410) {
            await this.svc.failDelivery(job.delivery_id, msg || `status_${status}`, this.claimToken);
            out.failed++;
          } else {
            await this.svc.requeueDelivery(job.delivery_id, msg || "retry", this.claimToken);
          }
        }
      }
      return out;
    } finally {
      this.running = false;
    }
  }

  private senderFor(platform: unknown): PushSender | null {
    if (typeof this.sendPush === "function") return this.sendPush;
    const p = String(platform || "web").toLowerCase();
    if (!this.sendPush) return null;
    if (p.includes("android") || p.includes("fcm")) return this.sendPush.android ?? this.sendPush.fcm ?? this.sendPush.default ?? null;
    return this.sendPush.web ?? this.sendPush.default ?? null;
  }
}

/** Crea un sender Web Push real si la librería está disponible y hay claves VAPID. */
export async function createWebPushSender(env: NodeJS.ProcessEnv = process.env): Promise<PushSender | null> {
  const pub = env.ORION_VAPID_PUBLIC_KEY;
  const priv = env.ORION_VAPID_PRIVATE_KEY;
  const contact = env.ORION_VAPID_CONTACT || "mailto:admin@localhost";
  if (!pub || !priv) return null;
  try {
    const wp = await import("web-push" as any).catch(() => null) as any;
    if (!wp?.default && !wp?.sendNotification) return null;
    const webpush = wp.default ?? wp;
    webpush.setVapidDetails(contact, pub, priv);
    return async (subscription, payload) => {
      await webpush.sendNotification(subscription, payload);
    };
  } catch {
    return null;
  }
}
