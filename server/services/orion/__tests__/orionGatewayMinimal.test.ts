// Variante mínima del gateway (deploy/orion/read-only-server.orion-readonly.mjs):
// construida sobre la versión DESPLEGADA (5f53923) solo con lo indispensable
// para lectura ORIÓN. Se verifica que el contrato de vinculación/sesión queda
// idéntico (devices.json preservado byte a byte) y que las rutas ORIÓN se
// autorizan y reenvían con el Bearer al upstream.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Server } from "node:http";
import { createHash, webcrypto } from "node:crypto";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createReadOnlyServer } from "../../../../deploy/orion/read-only-server.orion-readonly.mjs";

const code = "SYNTHETIC-PERMANENT-CODE";
const personal = { hash: createHash("sha256").update(code).digest("hex"), roles: ["read", "fisco:read"], createdAt: "2026-01-01T00:00:00.000Z", rotatedAt: null };
const start = (app: any): Promise<{ server: Server; base: string }> => new Promise(resolve => {
  const server = app.listen(0, "127.0.0.1", () => resolve({ server, base: `http://127.0.0.1:${(server.address() as any).port}` }));
});
const post = (base: string, route: string, body: unknown, token?: string) => fetch(base + route, {
  method: "POST", headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body),
});

describe("Gateway mínimo ORIÓN sobre la versión desplegada", () => {
  let dir: string, file: string, gw: { server: Server; base: string };
  const upstreamCalls: { url: string; auth: string | null }[] = [];
  const deviceId = "11111111-2222-4333-8444-555555555555";
  let pair: CryptoKeyPair, publicKey: string, token: string;

  beforeAll(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "orion-bff-min-"));
    file = path.join(dir, "devices.json");
    await writeFile(file, JSON.stringify({ version: 1, devices: {}, personal }), { mode: 0o600 });
    const gate = await createReadOnlyServer({
      upstream: "http://127.0.0.1:1", stateDir: dir, bootstrapCode: "SYNTHETIC-BOOTSTRAP-CODE-0123456789ABCD",
      fetchImpl: async (url: URL, options: any) => {
        upstreamCalls.push({ url: url.pathname, auth: options?.headers?.Authorization ?? null });
        return new Response('{"ok":true}', { status: 200, headers: { "Content-Type": "application/json" } });
      },
    });
    gw = await start(gate.app);
    pair = await webcrypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    publicKey = Buffer.from(await webcrypto.subtle.exportKey("spki", pair.publicKey)).toString("base64");
  });

  afterAll(async () => {
    if (gw) await new Promise<void>((r, j) => gw.server.close(e => e ? j(e) : r()));
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("contrato de vinculación y sesión idéntico al desplegado; devices.json preservado", async () => {
    const before = await readFile(file, "utf8");
    const redeem = await post(gw.base, "/api/v2/pair/redeem", { code, deviceId, publicKey });
    expect(redeem.status).toBe(200);
    const challenge = await (await post(gw.base, "/api/v2/session/challenge", { deviceId })).json();
    const signature = Buffer.from(await webcrypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, new TextEncoder().encode(challenge.nonce))).toString("base64");
    const session = await post(gw.base, "/api/v2/session/redeem", { deviceId, nonce: challenge.nonce, signature });
    expect(session.status).toBe(200);
    token = (await session.json()).token;
    const auth = await fetch(gw.base + "/api/v2/auth/session", { headers: { Authorization: `Bearer ${token}` } });
    expect(auth.status).toBe(200);
    expect((await auth.json()).deviceId).toBe(deviceId); // requerido por la autoridad authV2 del upstream
    // El archivo de dispositivos conserva código permanente y dispositivo sin rotación.
    const state = JSON.parse(await readFile(file, "utf8"));
    expect(state.personal).toEqual(personal);
    expect(state.devices[deviceId].revoked).toBe(false);
    expect(JSON.parse(before).personal).toEqual(state.personal);
  });

  it("rutas ORIÓN autorizadas se reenvían al upstream con Bearer; no listadas 403", async () => {
    const headers = { Authorization: `Bearer ${token}` };
    const ok = await fetch(gw.base + "/api/orion/v1/idca/cycles", { headers });
    expect(ok.status).toBe(200);
    expect(upstreamCalls.some(c => c.url === "/api/orion/v1/idca/cycles" && c.auth === `Bearer ${token}`)).toBe(true);
    const encoded = await fetch(gw.base + "/api/orion/v1/market/ticker/BTC%2FUSD", { headers });
    expect(encoded.status).toBe(200);
    for (const r of ["/api/orion/v1/fiscal/lots", "/api/orion/v1/fiscal/reports", "/api/orion/notifications", "/api/orion/market/snapshot", "/api/orion/health"]) {
      expect((await fetch(gw.base + r, { headers })).status, r).toBe(200);
    }
    expect((await fetch(gw.base + "/api/orion/v1/admin", { headers })).status).toBe(403);
    expect((await fetch(gw.base + "/api/orion/v1/idca/cycles")).status).toBe(401);
    // Llamadas NO orion siguen sin Bearer al upstream (contrato desplegado intacto).
    await fetch(gw.base + "/api/health", { headers });
    expect(upstreamCalls.at(-1)?.auth).toBeNull();
  });

  it("desvinculación revocable: revoca en devices.json, purga sesión y permite re-vincular con el mismo código", async () => {
    const unpair = await post(gw.base, "/api/v2/auth/unpair", {}, token);
    expect(unpair.status).toBe(200);
    // Token y desafíos invalidados de inmediato.
    expect((await fetch(gw.base + "/api/orion/v1/idca/status", { headers: { Authorization: `Bearer ${token}` } })).status).toBe(401);
    expect((await post(gw.base, "/api/v2/session/challenge", { deviceId })).status).toBe(403);
    const state = JSON.parse(await readFile(file, "utf8"));
    expect(state.devices[deviceId].revoked).toBe(true);
    expect(state.personal).toEqual(personal); // código permanente intacto
    // El mismo código permanente re-vincula el mismo dispositivo sin rotación.
    expect((await post(gw.base, "/api/v2/pair/redeem", { code, deviceId, publicKey })).status).toBe(200);
    const challenge = await (await post(gw.base, "/api/v2/session/challenge", { deviceId })).json();
    const signature = Buffer.from(await webcrypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, new TextEncoder().encode(challenge.nonce))).toString("base64");
    const session = await post(gw.base, "/api/v2/session/redeem", { deviceId, nonce: challenge.nonce, signature });
    expect(session.status).toBe(200);
    token = (await session.json()).token;
  });

  it("sin fisco:read las rutas fiscales ORIÓN devuelven fisco_read_permission_required", async () => {
    const id2 = "99999999-8888-4777-8666-444444444444";
    // Emisión de código de vinculación de un solo uso con roles solo lectura.
    const issue = await fetch(gw.base + "/api/v2/pair/issue", { method: "POST",
      headers: { "Content-Type": "application/json", "X-Bootstrap-Code": "SYNTHETIC-BOOTSTRAP-CODE-0123456789ABCD" },
      body: JSON.stringify({ roles: ["read"] }) });
    expect(issue.status).toBe(200);
    const readCode = (await issue.json()).code;
    const redeem = await post(gw.base, "/api/v2/pair/redeem", { code: readCode, deviceId: id2, publicKey });
    expect(redeem.status).toBe(200);
    const challenge = await (await post(gw.base, "/api/v2/session/challenge", { deviceId: id2 })).json();
    const signature = Buffer.from(await webcrypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, new TextEncoder().encode(challenge.nonce))).toString("base64");
    const session = await post(gw.base, "/api/v2/session/redeem", { deviceId: id2, nonce: challenge.nonce, signature });
    const t2 = (await session.json()).token;
    const fiscal = await fetch(gw.base + "/api/orion/v1/fiscal/summary", { headers: { Authorization: `Bearer ${t2}` } });
    expect(fiscal.status).toBe(403);
    expect((await fiscal.json()).error).toBe("fisco_read_permission_required");
    expect((await fetch(gw.base + "/api/orion/v1/idca/status", { headers: { Authorization: `Bearer ${t2}` } })).status).toBe(200);
  });
});
