/**
 * Registro del subsistema ORIÓN.
 *
 * Variante de solo lectura (notificationsEnabled = false): registra únicamente
 * las rutas GET de datos. NO instancia OrionNotificationService/Producer ni
 * OrionPushDispatcher, NO programa scans ni timers y NO escribe en ninguna
 * tabla de avisos — las rutas de avisos responden 503 notifications_unavailable.
 *
 * Variante completa (notificationsEnabled = true): además instancia el servicio
 * de avisos, el productor causal y el dispatcher push (requiere las migraciones
 * de avisos aplicadas — etapa C del plan de servidor).
 */
import type { Express, Request } from "express";
import { registerOrionRoutes } from "../../routes/orion.routes.js";

export interface OrionSetupDeps {
  db: any;
  resolveDevice: (req: Request) => Promise<{ deviceId: string; roles: string[] } | null>;
  /** true = avisos+push (etapa C). false/ausente = solo lectura (etapa B). */
  notificationsEnabled?: boolean;
  vapidPublicKey?: string | null;
}

export interface OrionSetupResult {
  notifications: boolean;
  producer?: unknown;
  dispatcher?: unknown;
}

export async function setupOrion(app: Express, deps: OrionSetupDeps): Promise<OrionSetupResult> {
  const resolveDevice = deps.resolveDevice;
  if (!deps.notificationsEnabled) {
    registerOrionRoutes(app, { db: deps.db, resolveDevice, vapidPublicKey: deps.vapidPublicKey });
    return { notifications: false };
  }
  // Especificadores variables: la variante trasplantada de solo lectura compila
  // y arranca sin que existan los archivos de la etapa C (avisos/push).
  const svcSpec = "./OrionNotificationService.js";
  const prodSpec = "./OrionNotificationProducer.js";
  const pushSpec = "./OrionPushDispatcher.js";
  const runtimeSpec = "./OrionRuntime.js";
  const { OrionNotificationService } = await import(svcSpec);
  const { OrionNotificationProducer } = await import(prodSpec);
  const { OrionPushDispatcher, createWebPushSender } = await import(pushSpec);
  const { setOrionProducer } = await import(runtimeSpec);
  const svc = new OrionNotificationService(deps.db);
  const producer = new OrionNotificationProducer(deps.db, svc);
  setOrionProducer(producer);
  registerOrionRoutes(app, {
    db: deps.db,
    notificationService: svc,
    producer,
    resolveDevice,
    vapidPublicKey: deps.vapidPublicKey,
  });
  // Scheduler de escaneo: traduce hechos persistidos a avisos (idempotente por event_key).
  const scanTimer = setInterval(() => { producer.scan().catch((e: any) => console.error("[orion] scan error", e?.message)); }, 5 * 60_000);
  scanTimer.unref?.();
  setTimeout(() => { producer.scan().catch(() => {}); }, 30_000).unref?.();
  // Dispatcher push con la app cerrada (VAPID si configurado; si no, avisos visibles al abrir).
  const sender = await createWebPushSender();
  const dispatcher = new OrionPushDispatcher(svc, sender, 30_000);
  dispatcher.start();
  return { notifications: true, producer, dispatcher };
}
