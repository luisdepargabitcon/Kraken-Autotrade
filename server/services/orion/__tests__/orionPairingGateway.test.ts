import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";
import { randomUUID, createHash, webcrypto } from "node:crypto";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import { AuthV2GatewayAuthority } from "../../authV2/authV2GatewayAuthority";
import { AuthV2Service, InMemoryAuthV2Store } from "../../authV2/authV2Service";
import { createAuthV2Enforcement } from "../../authV2/authV2Enforcement";
import { registerAuthV2Routes } from "../../../routes/authV2.routes";
import { registerOrionRoutes } from "../../../routes/orion.routes";
import { OrionNotificationService } from "../OrionNotificationService";
import { OrionNotificationProducer } from "../OrionNotificationProducer";
import { createReadOnlyServer } from "../../../../nexa-v2/bff/read-only-server.mjs";

vi.mock("../../MarketDataService", () => ({ MarketDataService: {
  getPrice: vi.fn(async () => 95000), getCandles: vi.fn(async () => []),
  getPricePoint: vi.fn(async () => ({ price: 95000, providerTs: "2026-01-02T00:00:00Z", receivedAt: "2026-01-02T00:00:00Z", validity: "fresh", ageMs: 0, source: "test" })),
} }));

const code = "SYNTHETIC-PERSISTED-PERSONAL";
const personal = { hash: createHash("sha256").update(code).digest("hex"), roles: ["read", "fisco:read"], createdAt: "2026-01-01T00:00:00.000Z", rotatedAt: null };
const start = (app: express.Express): Promise<{ server: Server; base: string }> => new Promise(resolve => {
  const server = app.listen(0, "127.0.0.1", () => resolve({ server, base: `http://127.0.0.1:${(server.address() as any).port}` }));
});
const stop = (server: Server) => new Promise<void>((resolve, reject) => server.close(e => e ? reject(e) : resolve()));
const post = (base: string, route: string, body: unknown, token?: string) => fetch(base + route, {
  method: "POST", headers: { "Content-Type": "application/json", "X-Orion-Contract": "v1", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body),
});

describe("ORIÓN HTTP real: autoridad persistida → gateway → backend candidato", () => {
  let pg: PGlite, db: ReturnType<typeof drizzle>, dir: string, file: string;
  let gateway: Awaited<ReturnType<typeof start>>, candidate: Awaited<ReturnType<typeof start>>, gate: any;
  let now = Date.now();
  const service = new AuthV2Service(new InMemoryAuthV2Store());
  let deviceId: string, pair: CryptoKeyPair, publicKey: string, token: string;

  async function login(base: string, id = deviceId, keys = pair) {
    const challengeResponse = await post(base, "/api/v2/session/challenge", { deviceId: id });
    expect(challengeResponse.status).toBe(200);
    const { nonce } = await challengeResponse.json();
    const signature = Buffer.from(await webcrypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, keys.privateKey, new TextEncoder().encode(nonce))).toString("base64");
    const request = { deviceId: id, nonce, signature };
    const response = await post(base, "/api/v2/session/redeem", request);
    expect(response.status).toBe(200);
    return { ...await response.json(), request };
  }

  beforeAll(async () => {
    pg = new PGlite();
    db = drizzle(pg);
    for (const name of ["019_institutional_dca.sql", "021_idca_dynamic_tp.sql", "015_fisco_tables.sql"]) {
      await pg.exec(await readFile(path.resolve("db/migrations", name), "utf8"));
    }
    // Columnas reales del contrato de trazabilidad (020/038/042 ya desplegadas;
    // 098 llega con el backend PR #23).
    const mig = async (n: string) => (await readFile(path.resolve("db/migrations", n), "utf8")).split("\r").join("");
    const strip = (s: string, pats: RegExp[]) => pats.reduce((o, re) => o.replace(re, ""), s);
    try { await pg.exec(await mig("020_idca_human_messages.sql")); } catch { /* índices auxiliares opcionales */ }
    try { await pg.exec(strip(await mig("033_idca_exit_instructions.sql"), [/COMMENT ON[\s\S]*?;/g])); } catch { }
    try { await pg.exec(strip(await mig("038_idca_execution_traceability.sql"), [/UPDATE institutional_dca_orders[\s\S]*?;/g, /CREATE INDEX[\s\S]*?;/g, /COMMENT ON[\s\S]*?;/g])); } catch { }
    try { await pg.exec(strip(await mig("042_idca_order_fee_tracking.sql"), [/COMMENT ON[\s\S]*?;/g])); } catch { }
    await pg.exec(`create table if not exists idca_cycle_observations (
      cycle_id integer primary key references institutional_dca_cycles(id),
      favorable jsonb, adverse jsonb, observed_count integer not null default 0,
      updated_at timestamptz not null default now());
      alter table institutional_dca_orders add column if not exists entry_source text;
      alter table institutional_dca_orders add column if not exists execution_status text;`);
    await pg.exec(await readFile(path.resolve("migrations/add_orion_notifications.sql"), "utf8"));
    dir = await mkdtemp(path.join(os.tmpdir(), "orion-authority-http-"));
    file = path.join(dir, "devices.json");
    await writeFile(file, JSON.stringify({ version: 1, devices: {}, personal }), { mode: 0o600 });
    let candidateOrigin = "";
    gate = await createReadOnlyServer({ upstream: "http://127.0.0.1:1", stateDir: dir, now: () => now,
      fetchImpl: (url: URL, options: RequestInit) => fetch(candidateOrigin + url.pathname + url.search, options),
    });
    gateway = await start(gate.app);
    const authority = new AuthV2GatewayAuthority(gateway.base, fetch, () => now);
    const app = express();
    app.use(express.json());
    app.use(authority.proxy());
    app.use(createAuthV2Enforcement({ service, gatewayAuthority: authority }));
    registerAuthV2Routes(app, service);
    const notifications = new OrionNotificationService(db);
    registerOrionRoutes(app, { db, notificationService: notifications,
      producer: new OrionNotificationProducer(db, notifications),
      resolveDevice: async req => (req as any).authV2 ?? null });
    candidate = await start(app);
    candidateOrigin = candidate.base;
    deviceId = randomUUID();
    pair = await webcrypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
    publicKey = Buffer.from(await webcrypto.subtle.exportKey("spki", pair.publicKey)).toString("base64");
  }, 30000);

  afterAll(async () => {
    if (gateway) await stop(gateway.server);
    if (candidate) await stop(candidate.server);
    if (pg) await pg.close();
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("canje por candidato usa el registro existente del gateway, sin emitir ni configurar otro código", async () => {
    const request = { code: ` ${code.toLowerCase()} `, deviceId, publicKey, label: "ORIÓN sintética", platform: "android" };
    const response = await post(candidate.base, "/api/v2/pair/redeem", request);
    expect(response.status).toBe(200);
    expect((await response.json()).roles).toEqual(["read", "fisco:read"]);
    expect((await post(candidate.base, "/api/v2/pair/redeem", request)).status).toBe(200);
    expect((await service.listDevices())).toHaveLength(0);
    const session = await login(candidate.base);
    token = session.token;
    const auth = await fetch(candidate.base + "/api/v2/auth/session", { headers: { Authorization: `Bearer ${token}`, "X-Orion-Contract": "v1" } });
    expect(auth.status).toBe(200);
    expect((await auth.json()).deviceId).toBe(deviceId);
    expect((await post(candidate.base, "/api/v2/session/redeem", session.request)).status).toBe(401);
    expect(JSON.parse(await readFile(file, "utf8")).personal).toEqual(personal);
  });

  it("lecturas sin token son 401; IDCA 0/1/N, Mercado y Fiscal usan contratos y DB reales", async () => {
    const headers = { Authorization: `Bearer ${token}` };
    const route = "/api/orion/v1/idca/cycles";
    expect((await fetch(gateway.base + route)).status).toBe(401);
    for (const count of [0, 1, 3]) {
      while (Number((await db.execute(sql`SELECT count(*) AS c FROM institutional_dca_cycles`)).rows[0].c) < count) {
        await db.execute(sql`INSERT INTO institutional_dca_cycles (pair, mode, status, total_quantity, capital_used_usd) VALUES ('BTC/USD','live','active','0.1','9000')`);
      }
      const response = await fetch(gateway.base + route, { headers });
      expect(response.status).toBe(200);
      expect((await response.json()).cycles).toHaveLength(count);
    }
    const market = await fetch(gateway.base + "/api/orion/v1/market/ticker/BTC%2FUSD", { headers });
    expect(market.status).toBe(200);
    expect((await market.json()).price).toBe(95000);
    const fiscal = await fetch(gateway.base + "/api/orion/v1/fiscal/summary", { headers });
    expect(fiscal.status).toBe(200);
    expect((await fiscal.json()).operationCount).toBe(0);
  });

  it("fiscal: lots y reports devuelven el registro real, validan filtros y distinguen vacío de ausente", async () => {
    const headers = { Authorization: `Bearer ${token}` };
    const op = (await db.execute(sql`
      insert into fisco_operations (exchange, external_id, op_type, asset, amount, price_eur, total_eur, executed_at)
      values ('kraken','lot-op-1','trade_buy','BTC','0.5','40000','20000','2025-03-01T10:00:00Z') returning id`)).rows[0] as any;
    await db.execute(sql`
      insert into fisco_lots (operation_id, asset, quantity, remaining_qty, cost_eur, unit_cost_eur, fee_eur, acquired_at, is_closed)
      values (${op.id},'BTC','0.5','0.3','20000','40000','10','2025-03-01T10:00:00Z', false)`);
    await db.execute(sql`
      insert into fisco_summary (fiscal_year, asset, total_acquisitions, total_disposals, total_cost_basis_eur, total_proceeds_eur, total_gain_loss_eur, total_fees_eur)
      values (2025,'BTC','0.5','0.2','20000','9000','-1000','25')`);

    const lots = await fetch(gateway.base + "/api/orion/v1/fiscal/lots", { headers });
    expect(lots.status).toBe(200);
    const lotsBody = await lots.json();
    expect(lotsBody.total).toBe(1);
    expect(lotsBody.lots[0].remainingQty).toBe(0.3);
    expect(lotsBody.lots[0].isClosed).toBe(false);
    expect((await fetch(gateway.base + "/api/orion/v1/fiscal/lots?closed=closed", { headers })).status).toBe(200);
    expect(((await (await fetch(gateway.base + "/api/orion/v1/fiscal/lots?closed=closed", { headers })).json()).lots)).toHaveLength(0);
    expect((await fetch(gateway.base + "/api/orion/v1/fiscal/lots?asset=!!", { headers })).status).toBe(400);
    expect((await fetch(gateway.base + "/api/orion/v1/fiscal/lots?closed=maybe", { headers })).status).toBe(400);
    expect((await fetch(gateway.base + "/api/orion/v1/fiscal/lots")).status).toBe(401);

    const report = await fetch(gateway.base + "/api/orion/v1/fiscal/reports?year=2025", { headers });
    expect(report.status).toBe(200);
    const reportBody = await report.json();
    expect(reportBody.year).toBe(2025);
    expect(reportBody.assets).toHaveLength(1);
    expect(reportBody.assets[0].gainLossEur).toBe(-1000);
    expect(reportBody.totals.gainLossEur).toBe(-1000);
    const empty = await fetch(gateway.base + "/api/orion/v1/fiscal/reports?year=1999", { headers });
    expect(empty.status).toBe(200);
    const emptyBody = await empty.json();
    expect(emptyBody.assets).toEqual([]);
    expect(emptyBody.totals).toBeNull();
    expect((await fetch(gateway.base + "/api/orion/v1/fiscal/reports?year=abc", { headers })).status).toBe(400);
  });

  it("fisco:read se exige también al acceder directamente al candidato", async () => {
    const readId = randomUUID();
    await post(gateway.base, "/api/v2/pair/redeem", { code, deviceId: readId, publicKey });
    gate.devices.get(readId).roles = ["read"];
    const session = await login(gateway.base, readId);
    for (const base of [gateway.base, candidate.base]) {
      const response = await fetch(base + "/api/orion/v1/fiscal/summary", { headers: { Authorization: `Bearer ${session.token}` } });
      expect(response.status).toBe(403);
    }
  });

  it("nonce vencido y firma inválida son rechazados; la sesión expirada renueva sin código nuevo", async () => {
    const challenge = await (await post(gateway.base, "/api/v2/session/challenge", { deviceId })).json();
    now += 61000;
    const signature = Buffer.from(await webcrypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, new TextEncoder().encode(challenge.nonce))).toString("base64");
    expect((await post(gateway.base, "/api/v2/session/redeem", { deviceId, nonce: challenge.nonce, signature })).status).toBe(401);
    const next = await (await post(gateway.base, "/api/v2/session/challenge", { deviceId })).json();
    expect((await post(gateway.base, "/api/v2/session/redeem", { deviceId, nonce: next.nonce, signature })).status).toBe(401);
    now += 31 * 60000;
    expect((await fetch(candidate.base + "/api/orion/v1/idca/status", { headers: { Authorization: `Bearer ${token}` } })).status).toBe(401);
    token = (await login(candidate.base)).token;
    expect((await fetch(candidate.base + "/api/orion/v1/idca/status", { headers: { Authorization: `Bearer ${token}` } })).status).toBe(200);
  });

  it("desvinculación persistente invalida token y desafíos; el mismo código permite re-vincular sin borrar identidad", async () => {
    const response = await post(candidate.base, "/api/v2/auth/unpair", {}, token);
    expect(response.status).toBe(200);
    expect((await fetch(candidate.base + "/api/orion/v1/idca/status", { headers: { Authorization: `Bearer ${token}` } })).status).toBe(401);
    expect((await post(candidate.base, "/api/v2/session/challenge", { deviceId })).status).toBe(403);
    const state = JSON.parse(await readFile(file, "utf8"));
    expect(state.devices[deviceId].revoked).toBe(true);
    expect(state.personal).toEqual(personal);
    expect((await post(candidate.base, "/api/v2/pair/redeem", { code, deviceId, publicKey })).status).toBe(200);
    expect((await login(candidate.base)).token).toBeTruthy();
  });
});
