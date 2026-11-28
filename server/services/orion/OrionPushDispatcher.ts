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

export class OrionPushDispatcher {
  private timer?: NodeJS.Timeout;
  private running = false;
  constructor(
    private svc: OrionNotificationService,
    private sendPush: PushSender | null,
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
      const pending = await this.svc.pendingPush(20);
      if (!pending.length) return out;
      const subs = await this.svc.activeSubscriptions();
      for (const notice of pending) {
        if (!this.sendPush || !subs.length) {
          await this.svc.markPushDisabled(notice.id);
          out.disabled++;
          continue;
        }
        const payload = JSON.stringify({
          title: notice.title,
          body: notice.body,
          eventKey: notice.eventKey,
          kind: notice.kind,
        });
        let anySent = false;
        let lastError = "";
        for (const sub of subs) {
          try {
            await this.sendPush(sub.subscription, payload);
            anySent = true;
          } catch (e: any) {
            const status = Number(e?.statusCode ?? e?.status ?? 0);
            if (status === 404 || status === 410) {
              await this.svc.pruneSubscription(sub.endpoint).catch(() => {});
            }
            lastError = String(e?.message ?? e).slice(0, 200);
          }
        }
        if (anySent) {
          await this.svc.markPushSent(notice.id);
          out.sent++;
        } else if (notice.attempts >= 4) {
          // Reintentos agotados: fallo durable explícito; el aviso sigue visible en la app.
          await this.svc.markPushFailed(notice.id, lastError || "all_subscriptions_failed");
          out.failed++;
        } else {
          // Fallo transitorio: reintento en el siguiente ciclo (acotado por attempts).
          await this.svc.requeuePush(notice.id, lastError || "retry");
        }
      }
      return out;
    } finally {
      this.running = false;
    }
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
