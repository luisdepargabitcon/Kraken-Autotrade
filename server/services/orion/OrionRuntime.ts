// Acceso singleton al productor ORIÓN desde los motores del backend.
// routes.ts lo inicializa una vez al arranque; los motores lo usan de forma
// best-effort (jamás bloquean la ejecución financiera por un aviso).
import type { OrionNotificationProducer } from "./OrionNotificationProducer";

let producer: OrionNotificationProducer | null = null;

export function setOrionProducer(p: OrionNotificationProducer): void {
  producer = p;
}

export function getOrionProducer(): OrionNotificationProducer | null {
  return producer;
}

/** Aviso de oportunidad best-effort: nunca lanza ni bloquea la ejecución. */
export function emitOrionOpportunity(input: {
  pair: string;
  level?: number | string | null;
  mode?: string | null;
  price?: number | null;
  reason?: string | null;
  evaluationId?: string | null;
}): void {
  try {
    producer?.publishOpportunity(input).catch(() => {});
  } catch { /* aviso jamás bloquea la operativa */ }
}
