// Acceso singleton al productor ORIÓN desde los motores del backend.
// routes.ts lo inicializa una vez al arranque; los motores lo usan de forma
// best-effort (jamás bloquean la ejecución financiera por un aviso).
//
// Este módulo es el punto de integración motor↔ORIÓN y vive en el backend:
// no importa el productor (etapa C) — lo tipa estructuralmente para que el
// motor compile y emita si el despliegue incluye avisos, y sea no-op si no.

interface OrionOpportunityProducerLike {
  publishOpportunity(input: {
    pair: string;
    level?: number | string | null;
    mode?: string | null;
    price?: number | null;
    reason?: string | null;
    evaluationId?: string | null;
  }): Promise<unknown>;
}

let producer: OrionOpportunityProducerLike | null = null;

export function setOrionProducer(p: OrionOpportunityProducerLike): void {
  producer = p;
}

export function getOrionProducer(): OrionOpportunityProducerLike | null {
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
