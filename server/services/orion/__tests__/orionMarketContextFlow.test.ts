// Recorrido real cliente → BFF → ruta ORIÓN para BTC y ETH (regresión Pixel 9).
// Servidores REALES en loopback: BFF instalado en staging (SHA 446e4b8b…, sin
// market/context en la allowlist), BFF corregido (PR #25) y la ruta real
// registerOrionRoutes con velas sintéticas. Registra las respuestas HTTP en
// orion/tests/fixtures/market-flow-responses.json, que ux-render.test.mjs
// reproduce contra el renderizador REAL del cliente.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import express from "express";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { Server } from "node:http";

const TFMS = 3600e3;
const mkCandles = (n: number) => Array.from({ length: n }, (_, i) => {
  const close = 100 + i * 0.5;
  const openMs = Date.now() - (n - i) * TFMS;
  return { time: Math.floor(openMs / 1000), open: close - 0.1, high: close + 0.2, low: close - 0.2, close, volume: 1 };
});
let insufficientEth = false;
vi.mock("../../MarketDataService", () => ({
  MarketDataService: {
    getCandles: vi.fn(async (pair: string) => (pair === "ETH/USD" && insufficientEth ? mkCandles(5) : mkCandles(60))),
    getFreshTickerSnapshot: vi.fn(async () => null),
  },
}));
vi.mock("../../institutionalDca/IdcaMarketContextService", () => ({
  idcaMarketContextService: {
    getPreviewContext: vi.fn(async () => ({
      vwapZone: "above_upper1", atrPct: 1.82, anchorPrice: 88400, currentPrice: 91200, drawdownPct: -2.41,
      dataQuality: "good", anchorSource: "vwap", anchorAgeHours: 3, priceUpdatedAt: new Date(), lastUpdated: new Date(),
      effectiveReferenceSource: "vwap_anchor",
    })),
  },
}));

const bootstrap = "a".repeat(64);
const b64 = (v: ArrayBuffer | Buffer) => Buffer.from(v as any).toString("base64");
const start = (app: express.Express): Promise<{ server: Server; base: string }> => new Promise(resolve => {
  const server = app.listen(0, "127.0.0.1", () => resolve({ server, base: `http://127.0.0.1:${(server.address() as any).port}` }));
});
const stop = (s: Server) => new Promise<void>((r, j) => s.close(e => (e ? j(e) : r())));
const POST = (base: string, p: string, b: unknown, h: Record<string, string> = {}) =>
  fetch(base + p, { method: "POST", headers: { "Content-Type": "application/json", ...h }, body: JSON.stringify(b) });

async function session(base: string) {
  const key = await crypto.webcrypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const issue = await POST(base, "/api/v2/pair/issue", { roles: ["read"] }, { "X-Bootstrap-Code": bootstrap });
  const { code } = await issue.json();
  const deviceId = crypto.randomUUID();
  const publicKey = b64(await crypto.webcrypto.subtle.exportKey("spki", key.publicKey));
  expect((await POST(base, "/api/v2/pair/redeem", { deviceId, publicKey, code, platform: "android", label: "FLOW" })).status).toBe(200);
  const { nonce } = await (await POST(base, "/api/v2/session/challenge", { deviceId })).json();
  const signature = b64(await crypto.webcrypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key.privateKey, new TextEncoder().encode(nonce)));
  const { token } = await (await POST(base, "/api/v2/session/redeem", { deviceId, nonce, signature })).json();
  return { Authorization: "Bearer " + token };
}

describe("market/context: cliente → BFF → ruta real (BTC y ETH)", () => {
  const cleanups: Array<() => Promise<void>> = [];
  const record: Record<string, any> = {};
  let upstreamNew = "", upstreamNoRoute = "";
  let bffInstalled: { base: string; headers: Record<string, string> };
  let bffFixed: { base: string; headers: Record<string, string> };
  let bffFixedNoRoute: { base: string; headers: Record<string, string> };
  const dirRoot = path.resolve(".tmp-flow");

  async function mkBff(createMod: string, upstream: string) {
    const stateDir = await mkdtemp(path.join(os.tmpdir(), "orion-flow-"));
    cleanups.push(async () => { await rm(stateDir, { recursive: true, force: true }); });
    const mod = await import(/* @vite-ignore */ pathToFileURL(createMod).href);
    const gate = await mod.createReadOnlyServer({ upstream, stateDir, bootstrapCode: bootstrap, allowedOrigins: "https://localhost" });
    const s = await start(gate.app);
    cleanups.push(() => stop(s.server));
    return { base: s.base, headers: await session(s.base) };
  }

  beforeAll(async () => {
    const { registerOrionRoutes } = await import("../../../routes/orion.routes");
    const up = express();
    up.use(express.json());
    registerOrionRoutes(up, { db: {} as any, resolveDevice: async () => ({ deviceId: "00000000-0000-4000-8000-0000000000ee", roles: ["read"] }) });
    const u1 = await start(up); cleanups.push(() => stop(u1.server)); upstreamNew = u1.base;
    const bare = express(); // upstream A+B: la ruta /market/context no existe → 404
    bare.get("/api/orion/v1/market/ticker/:pair", (_q, r) => r.json({ ok: true }));
    const u2 = await start(bare); cleanups.push(() => stop(u2.server)); upstreamNoRoute = u2.base;

    await mkdir(dirRoot, { recursive: true });
    cleanups.push(async () => { await rm(dirRoot, { recursive: true, force: true }); });
    const oldSrc = execFileSync("git", ["show", "d1f9e72:deploy/orion/read-only-server.orion-readonly.mjs"], { encoding: "utf8", maxBuffer: 1 << 26 });
    expect(crypto.createHash("sha256").update(oldSrc).digest("hex").startsWith("446e4b8b")).toBe(true); // = BFF instalado en staging
    const oldPath = path.join(dirRoot, "bff-installed.mjs");
    await writeFile(oldPath, oldSrc);
    const fixedPath = path.resolve("deploy/orion/read-only-server.orion-readonly.mjs");
    bffInstalled = await mkBff(oldPath, upstreamNew);
    bffFixed = await mkBff(fixedPath, upstreamNew);
    bffFixedNoRoute = await mkBff(fixedPath, upstreamNoRoute);
  }, 60000);

  afterAll(async () => {
    for (const c of cleanups.reverse()) await c();
    const out = path.resolve("orion/tests/fixtures/market-flow-responses.json");
    await mkdir(path.dirname(out), { recursive: true });
    await writeFile(out, JSON.stringify(record, null, 2) + "\n");
  });

  const get = async (b: { base: string; headers: Record<string, string> }, pair: string, noAuth = false) => {
    const r = await fetch(`${b.base}/api/orion/v1/market/context/${encodeURIComponent(pair)}?timeframe=1h`, noAuth ? {} : { headers: b.headers });
    let body: any = null; try { body = await r.json(); } catch { /* cuerpo no JSON */ }
    return { status: r.status, body };
  };

  for (const pair of ["BTC/USD", "ETH/USD"]) {
    const k = pair.split("/")[0];
    it(`${pair}: BFF INSTALADO en staging (446e4b8b) → 403 route_not_allowed (allowlist), no llega a la ruta`, async () => {
      const r = await get(bffInstalled, pair);
      record[`${k}.bff_instalado_403`] = r;
      expect(r.status).toBe(403);
      expect(r.body.error).toBe("route_not_allowed");
    });
    it(`${pair}: BFF corregido + upstream SIN la ruta (A+B) → 502 non_json_upstream`, async () => {
      const r = await get(bffFixedNoRoute, pair);
      record[`${k}.ruta_inexistente_502`] = r;
      expect(r.status).toBe(502);
      expect(r.body.error).toBe("non_json_upstream");
    });
    it(`${pair}: BFF corregido + ruta nueva con velas suficientes → 200 evaluación ok + idcaContext`, async () => {
      insufficientEth = false;
      const r = await get(bffFixed, pair);
      record[`${k}.ok_200`] = r;
      expect(r.status).toBe(200);
      expect(r.body.pair).toBe(pair);
      expect(r.body.evaluation.status).toBe("ok");
      expect(r.body.zone.segment).toBeTruthy();
      expect(r.body.idcaContext.available).toBe(true);
      expect(r.body.idcaContext.semantics).toBe("idca_engine_reference");
    });
    it(`${pair}: sin sesión → 401 antes de llegar a la ruta`, async () => {
      const r = await get(bffFixed, pair, true);
      record[`${k}.sin_sesion_401`] = r;
      expect(r.status).toBe(401);
    });
  }

  it("ETH con velas insuficientes → 200 con evaluación no disponible y motivo (NO es un fallo de transporte)", async () => {
    insufficientEth = true;
    const r = await get(bffFixed, "ETH/USD");
    insufficientEth = false;
    record["ETH.datos_insuficientes_200"] = r;
    expect(r.status).toBe(200);
    expect(r.body.evaluation.status).toBe("unavailable");
    expect(r.body.evaluation.reason).toBe("insufficient_closed_candles");
    expect(r.body.zone).toBeNull();
  });
});
