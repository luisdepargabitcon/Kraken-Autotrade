// SIMULACIÓN DE ROLLBACK — con el orion.routes.ts de A+B restaurado sobre la
// misma base 3ae1831 + esquema con 098 aplicado, el contrato anterior debe
// seguir funcionando (los objetos 098 son aditivos y no estorban).
// Este test solo tiene sentido con el archivo VIEJO en server/routes/.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";

vi.mock("../../MarketDataService", () => ({
  MarketDataService: {
    getCandles: vi.fn(async () => []),
    getFreshTickerSnapshot: vi.fn(async () => null),
  },
}));

const start = (app: express.Express): Promise<{ server: Server; base: string }> => new Promise(resolve => {
  const server = app.listen(0, "127.0.0.1", () => resolve({ server, base: `http://127.0.0.1:${(server.address() as any).port}` }));
});

describe("rollback a A+B: contrato anterior intacto con 098 en el esquema", () => {
  let pg: PGlite, srv: { server: Server; base: string };
  const headers = { Authorization: "Bearer test" };
  const device = { deviceId: "00000000-0000-4000-8000-0000000000dd", roles: ["read"] };

  beforeAll(async () => {
    pg = new PGlite();
    const mig = async (n: string) => (await readFile(path.resolve("db/migrations", n), "utf8")).split("\r").join("");
    for (const name of ["019_institutional_dca.sql", "021_idca_dynamic_tp.sql"]) {
      await pg.exec(await mig(name));
    }
    await pg.exec(await mig("098_idca_cycle_trace.sql")); // 098 presente aunque el código sea el viejo
    const { registerOrionRoutes } = await import("../../../routes/orion.routes");
    const app = express();
    app.use(express.json());
    registerOrionRoutes(app, { db: drizzle(pg) as any, resolveDevice: async (req: any) => (req.headers.authorization ? device : null) });
    srv = await start(app);
  }, 60000);

  afterAll(async () => {
    if (srv) await new Promise<void>((r, j) => srv.server.close(e => e ? j(e) : r()));
    if (pg) await pg.close();
  });

  it("contrato A+B: /idca/cycles responde sin campos nuevos y sin error por 098", async () => {
    const res = await fetch(`${srv.base}/api/orion/v1/idca/cycles`, { headers });
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(Array.isArray(j.cycles)).toBe(true);
    expect(j.cycles[0]?.executions).toBeUndefined(); // forma anterior
  });

  it("rutas previas siguen: status, ticker, candles; context no existe (404)", async () => {
    expect((await fetch(`${srv.base}/api/orion/v1/idca/status`, { headers })).status).toBe(200);
    expect((await fetch(`${srv.base}/api/orion/v1/market/ticker/BTC%2FUSD`, { headers })).status).toBe(200);
    expect((await fetch(`${srv.base}/api/orion/v1/market/candles/BTC%2FUSD?timeframe=1h`, { headers })).status).toBe(200);
    expect((await fetch(`${srv.base}/api/orion/v1/market/context/BTC%2FUSD`, { headers })).status).toBe(404);
  });
});
