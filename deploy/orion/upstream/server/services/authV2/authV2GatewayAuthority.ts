import type { Request, Response, NextFunction } from "express";

export interface GatewayReadSession {
  deviceId: string;
  roles: string[];
  expiresAt: number;
}

const AUTH_ROUTES = new Map([
  ["POST /api/v2/pair/redeem", true],
  ["POST /api/v2/session/challenge", true],
  ["POST /api/v2/session/redeem", true],
  ["GET /api/v2/auth/session", true],
  ["POST /api/v2/auth/logout", true],
  ["POST /api/v2/auth/unpair", true],
]);

export class AuthV2GatewayAuthority {
  private origin: string;
  constructor(origin: string, private fetchImpl: typeof fetch = fetch, private now: () => number = Date.now) {
    const url = new URL(origin);
    const h = url.hostname;
    const a = h.split(".").map(Number);
    const priv = a.length === 4 && a.every((n) => n >= 0 && n <= 255) &&
      (a[0] === 127 || a[0] === 10 || (a[0] === 172 && a[1] >= 16 && a[1] <= 31) || (a[0] === 192 && a[1] === 168));
    if (url.protocol !== "http:" || !(["[::1]", "localhost"].includes(h) || priv)
      || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
      throw new Error("AUTHORITY_MUST_BE_PRIVATE_ORIGIN");
    }
    this.origin = url.origin;
  }

  async readSession(token: string): Promise<GatewayReadSession | null> {
    if (!/^[A-Za-z0-9_-]{30,256}$/.test(token)) return null;
    try {
      const response = await this.fetchImpl(this.origin + "/api/v2/auth/session", {
        headers: { Accept: "application/json", Authorization: `Bearer ${token}` },
        redirect: "error", signal: AbortSignal.timeout(5000),
      });
      if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) return null;
      const text = await boundedText(response, 4096);
      const body = JSON.parse(text);
      if (typeof body.deviceId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.deviceId)
        || !Array.isArray(body.roles) || !body.roles.length
        || body.roles.some((r: unknown) => r !== "read" && r !== "fisco:read")
        || typeof body.expiresAt !== "number" || !Number.isFinite(body.expiresAt) || body.expiresAt <= this.now()) return null;
      return { deviceId: body.deviceId, roles: [...body.roles], expiresAt: body.expiresAt };
    } catch { return null; }
  }

  proxy() {
    return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
      if (req.get("X-Orion-Contract") !== "v1" || !AUTH_ROUTES.has(`${req.method} ${req.path}`)) { next(); return; }
      try {
        const response = await this.fetchImpl(this.origin + req.path, {
          method: req.method, redirect: "error", signal: AbortSignal.timeout(8000),
          headers: { Accept: "application/json", "Content-Type": "application/json",
            ...(req.headers.authorization ? { Authorization: req.headers.authorization } : {}) },
          ...(req.method === "POST" ? { body: JSON.stringify(req.body ?? {}) } : {}),
        });
        if (!response.headers.get("content-type")?.includes("application/json")) throw new Error("invalid_authority_response");
        const body = JSON.parse(await boundedText(response, 16384));
        res.setHeader("Cache-Control", "no-store");
        res.status(response.status).json(body);
      } catch { res.status(503).json({ error: "pairing_authority_unavailable" }); }
    };
  }
}

async function boundedText(response: globalThis.Response, max: number): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("empty_authority_response");
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > max) throw new Error("authority_response_too_large");
      chunks.push(value);
    }
    return Buffer.concat(chunks).toString("utf8");
  } finally { await reader.cancel().catch(() => {}); }
}

export function configuredGatewayAuthority(): AuthV2GatewayAuthority | undefined {
  const origin = process.env.NXV2_GATEWAY_AUTHORITY_ORIGIN;
  return origin ? new AuthV2GatewayAuthority(origin) : undefined;
}
