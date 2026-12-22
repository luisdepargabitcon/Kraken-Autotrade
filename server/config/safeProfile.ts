import type { Request, Response, NextFunction } from "express";

/**
 * Perfil explícito STAGING/QA de solo lectura y fail-closed (orden 7950403053 /
 * 7951148759). Activado con NEXA_SAFE_PROFILE (valores truthy: 1, true,
 * qa_readonly, readonly, staging_qa).
 *
 * Garantías del perfil:
 * - Ningún escritor de arranque: sin schedulers (IDCA, legacy, SPOT, AMA,
 *   durable reconciliation, market/trade metrics), sin reconciliación de
 *   arranque, sin rebuild P&L, sin limpieza histórica, sin retention.
 * - Ninguna mutación patrimonial por boot: migraciones DDL quedan fuera del
 *   bootstrap (se aplican por operación explícita, ver script/migrate.ts).
 * - Métodos HTTP funcionales no-GET denegados en /api (403 safe_profile).
 * - Estado de salud honesto: /api/health reporta degraded + profile.
 */
const TRUTHY = new Set(["1", "true", "yes", "qa_readonly", "readonly", "staging_qa"]);

export function isSafeProfile(): boolean {
  return TRUTHY.has((process.env.NEXA_SAFE_PROFILE ?? "").trim().toLowerCase());
}

export const SAFE_PROFILE_DENY = {
  error: "safe_profile_read_only",
  message: "Safe profile active: mutating methods are disabled in this profile",
} as const;

/**
 * Middleware de punto de entrada: montar ANTES de auth/writers. Permite
 * GET/HEAD/OPTIONS; deniega el resto de métodos bajo /api.
 */
export function safeProfileMethodGuard() {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (!isSafeProfile()) return next();
    if (!req.path.startsWith("/api")) return next();
    const m = req.method.toUpperCase();
    if (m === "GET" || m === "HEAD" || m === "OPTIONS") return next();
    res.status(403).json(SAFE_PROFILE_DENY);
  };
}
