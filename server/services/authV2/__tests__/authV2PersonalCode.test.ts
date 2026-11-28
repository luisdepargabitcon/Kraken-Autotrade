// Tests del canje del código personal permanente ORIÓN y de la política de rutas.
// El código personal jamás aparece en logs ni respuestas; estos tests usan un valor
// de fixture desechable que no es el código real del propietario.
import { describe, expect, it } from "vitest";
import { AuthV2Service, sha256Hex } from "../authV2Service";
import { createAuthV2Policy, AUTHV2_ROUTE_POLICY } from "../authV2Policy";
import { generateKeyPairSync, sign as cryptoSign, createPublicKey } from "crypto";

function memStore() {
  const devices = new Map<string, any>();
  const sessions = new Map<string, any>();
  const challenges = new Map<string, any>();
  const codes = new Map<string, any>();
  return {
    async saveDevice(d: any) { devices.set(d.deviceId, { ...d }); },
    async getDevice(id: string) { return devices.get(id); },
    async listDevices() { return [...devices.values()]; },
    async revokeDevice(id: string, at: number) { const d = devices.get(id); if (d) d.revokedAt = at; },
    async countActiveDevices() { return [...devices.values()].filter(d => !d.revokedAt).length; },
    async hasActiveAdminDevice() { return [...devices.values()].some(d => !d.revokedAt && (d.roles.includes("admin") || d.roles.includes("*"))); },
    async savePairingCode(h: string, roles: string[], exp: number) { codes.set(h, { roles, expiresAt: exp }); },
    async consumePairingCode(h: string) { const c = codes.get(h); codes.delete(h); return c ?? null; },
    async saveChallenge(h: string, deviceId: string, exp: number) { challenges.set(h, { deviceId, expiresAt: exp }); },
    async consumeChallenge(h: string) { const c = challenges.get(h); challenges.delete(h); return c ?? null; },
    async saveSession(s: any) { sessions.set(s.tokenHash, { ...s }); },
    async getSession(h: string) { return sessions.get(h); },
    async listActiveSessionsForDevice(id: string, now: number) { return [...sessions.values()].filter(s => s.deviceId === id && !s.revokedAt && s.expiresAt > now); },
    async revokeSession(h: string, at: number) { const s = sessions.get(h); if (s) s.revokedAt = at; },
    async pruneExpired() { },
  };
}

function makeEcKey() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const spkiB64 = publicKey.export({ format: "der", type: "spki" }).toString("base64");
  return { privateKey, spkiB64 };
}
function signNonce(priv: any, nonce: string): string {
  return cryptoSign("sha256", Buffer.from(nonce, "utf8"), { key: priv, dsaEncoding: "ieee-p1363" }).toString("base64");
}

const FIXTURE_CODE = "fixture-personal-code-not-real-12345678";
const env = { ORION_PERSONAL_CODE: FIXTURE_CODE } as NodeJS.ProcessEnv;

describe("código personal permanente ORIÓN", () => {
  it("vincula con rol de solo lectura y abre sesión firmada", async () => {
    const svc = new AuthV2Service(memStore());
    const { privateKey, spkiB64 } = makeEcKey();
    const r = await svc.redeemPermanentPersonalCode(FIXTURE_CODE, "device-orion-1", spkiB64, "ORIÓN", "android", env);
    expect(r).toEqual({ roles: ["read"] });
    const ch = await svc.createChallenge("device-orion-1");
    expect(ch).toBeTruthy();
    const session = await svc.redeemChallenge("device-orion-1", ch!.nonce, signNonce(privateKey, ch!.nonce));
    expect(session).toBeTruthy();
    expect(session!.roles).toEqual(["read"]);
  });

  it("rechaza código incorrecto y código vacío", async () => {
    const svc = new AuthV2Service(memStore());
    const { spkiB64 } = makeEcKey();
    expect(await svc.redeemPermanentPersonalCode("wrong-code", "dev-0001aaaa", spkiB64, undefined, undefined, env)).toBeNull();
    expect(await svc.redeemPermanentPersonalCode("", "dev-0001aaaa", spkiB64, undefined, undefined, env)).toBeNull();
  });

  it("sin configuración de servidor jamás acepta nada", async () => {
    const svc = new AuthV2Service(memStore());
    const { spkiB64 } = makeEcKey();
    expect(await svc.redeemPermanentPersonalCode(FIXTURE_CODE, "dev-0001aaaa", spkiB64, undefined, undefined, {} as any)).toBeNull();
  });

  it("permanente y reutilizable: mismo código vincula varios dispositivos distintos", async () => {
    const svc = new AuthV2Service(memStore());
    const k1 = makeEcKey(), k2 = makeEcKey();
    const r1 = await svc.redeemPermanentPersonalCode(FIXTURE_CODE, "dev-aaaa0001", k1.spkiB64, undefined, undefined, env);
    const r2 = await svc.redeemPermanentPersonalCode(FIXTURE_CODE, "dev-bbbb0002", k2.spkiB64, undefined, undefined, env);
    expect(r1).toEqual({ roles: ["read"] });
    expect(r2).toEqual({ roles: ["read"] });
  });

  it("idempotente por dispositivo: re-vinculación con misma clave renueva sin error", async () => {
    const svc = new AuthV2Service(memStore());
    const { spkiB64 } = makeEcKey();
    await svc.redeemPermanentPersonalCode(FIXTURE_CODE, "dev-cccc0003", spkiB64, undefined, undefined, env);
    const again = await svc.redeemPermanentPersonalCode(FIXTURE_CODE, "dev-cccc0003", spkiB64, undefined, undefined, env);
    expect(again).toEqual({ roles: ["read"] });
  });

  it("misma deviceId con clave distinta → conflicto (posible suplantación)", async () => {
    const svc = new AuthV2Service(memStore());
    const k1 = makeEcKey(), k2 = makeEcKey();
    await svc.redeemPermanentPersonalCode(FIXTURE_CODE, "dev-dddd0004", k1.spkiB64, undefined, undefined, env);
    const conflict = await svc.redeemPermanentPersonalCode(FIXTURE_CODE, "dev-dddd0004", k2.spkiB64, undefined, undefined, env);
    expect(conflict).toBe("conflict");
  });

  it("rol read: GET permitido en rutas de lectura, control denegado", async () => {
    const svc = new AuthV2Service(memStore());
    expect(svc.hasPermission(["read"], "read", "GET")).toBe(true);
    expect(svc.hasPermission(["read"], "idca:control", "GET")).toBe(true); // lectura sí
    expect(svc.hasPermission(["read"], "idca:control", "POST")).toBe(false); // control jamás
    expect(svc.hasPermission(["read"], "admin", "GET")).toBe(false);
  });

  it("el código jamás aparece en el log de auditoría", async () => {
    const svc = new AuthV2Service(memStore());
    const { spkiB64 } = makeEcKey();
    await svc.redeemPermanentPersonalCode(FIXTURE_CODE, "dev-eeee0005", spkiB64, undefined, undefined, env);
    const log = JSON.stringify(svc.getAuditLog());
    expect(log).not.toContain(FIXTURE_CODE);
    expect(log).not.toContain(sha256Hex(FIXTURE_CODE));
  });
});

describe("política de rutas ORIÓN", () => {
  const policy = createAuthV2Policy(AUTHV2_ROUTE_POLICY);
  it("GET /api/orion/notifications requiere read", () => {
    expect(policy.resolve("GET", "/api/orion/notifications")).toBe("read");
  });
  it("GET /api/orion/v1/idca/cycles requiere read", () => {
    expect(policy.resolve("GET", "/api/orion/v1/idca/cycles")).toBe("read");
  });
  it("POST /api/orion/push/subscribe requiere sesión autenticada", () => {
    expect(policy.resolve("POST", "/api/orion/push/subscribe")).toBe("authenticated");
  });
  it("ninguna ruta ORIÓN concede control", () => {
    for (const entry of AUTHV2_ROUTE_POLICY.filter(e => e.path.startsWith("/api/orion"))) {
      expect(entry.permission).not.toContain("control");
      expect(entry.permission).not.toBe("admin");
    }
  });
});
