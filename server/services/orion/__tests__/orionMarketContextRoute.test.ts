// Ruta /api/orion/v1/market/context/:pair — contrato read-only sobre
// MarketDataService.getCandles (presente también en la base 3ae1831).
// Velas sintéticas cerradas con valores esperados calculados a mano.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import express from "express";
import type { Server } from "node:http";

const TFMS = 3600e3;
const T0 = Date.parse("2026-01-01T00:00:00.000Z");
// NOW lo fija el test: la última vela cierra en NOW-1h para que el servidor
// (Date.now real) la considere cerrada y fresca dentro del factor 2.
const candlesUp = Array.from({ length: 60 }, (_, i) => {
  const close = 100 + i * 0.5;
  const openMs = Date.now() - (60 - i) * TFMS;
  return { time: Math.floor(openMs / 1000), open: close - 0.1, high: close + 0.2, low: close - 0.2, close, volume: 1 };
});
const candlesStale = candlesUp.map((c, i) => ({ ...c, time: c.time - 10 * TFMS })); // todas >2 intervalos viejas

vi.mock("../../MarketDataService", () => ({
  MarketDataService: {
    getCandles: vi.fn(async (pair: string) => (pair === "BTC/USD" ? candlesUp : pair === "ETH/USD" ? candlesStale : [])),
    getFreshTickerSnapshot: vi.fn(async () => null),
  },
}));

const device = { deviceId: "00000000-0000-4000-8000-0000000000cc", roles: ["read"] };

const start = (app: express.Express): Promise<{ server: Server; base: string }> => new Promise(resolve => {
  const server = app.listen(0, "127.0.0.1", () => resolve({ server, base: `http://127.0.0.1:${(server.address() as any).port}` }));
});

describe("GET /api/orion/v1/market/context/:pair", () => {
  let srv: { server: Server; base: string };
  const headers = { Authorization: "Bearer test" };

  beforeAll(async () => {
    const { registerOrionRoutes } = await import("../../../routes/orion.routes");
    const app = express();
    app.use(express.json());
    registerOrionRoutes(app, {
      db: {} as any,
      resolveDevice: async (req: any) => (req.headers.authorization ? device : null),
    });
    srv = await start(app);
  }, 20000);

  afterAll(async () => {
    if (srv) await new Promise<void>((r, j) => srv.server.close(e => e ? j(e) : r()));
  });

  it("BTC verificado: trend alza, zona subida_fuerte, marcador 100", async () => {
    const res = await fetch(`${srv.base}/api/orion/v1/market/context/BTC%2FUSD?timeframe=1h`, { headers });
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j.pair).toBe("BTC/USD");
    expect(j.timeframe).toBe("1h");
    expect(j.evaluation.status).toBe("ok");
    expect(j.candlesUsed).toBe(60);
    expect(j.dataAsOf).not.toBeNull();
    expect(j.trend.category).toBe("alza");
    expect(j.zone.segment).toBe("subida_fuerte");
    expect(j.zone.markerPct).toBe(100);
    expect(j.zone.method).toBe("window_momentum_quartiles");
    expect(j.support).toBeNull(); // serie monótona sin pivotes → honesto
    expect(j.quality.validity).toBe("valid");
  });

  it("ETH stale: evaluation unavailable con motivo, campos null", async () => {
    const res = await fetch(`${srv.base}/api/orion/v1/market/context/ETH%2FUSD?timeframe=1h`, { headers });
    expect(res.status).toBe(200);
    const j = await res.json();
    expect(j.evaluation.status).toBe("unavailable");
    expect(j.evaluation.reason).toBe("stale_candles");
    expect(j.trend).toBeNull();
    expect(j.zone).toBeNull();
    expect(j.dataAsOf).not.toBeNull();
  });

  it("par inválido → 400; sin sesión → 401", async () => {
    const bad = await fetch(`${srv.base}/api/orion/v1/market/context/XXX`, { headers });
    expect(bad.status).toBe(400);
    const noAuth = await fetch(`${srv.base}/api/orion/v1/market/context/BTC%2FUSD`);
    expect(noAuth.status).toBe(401);
  });
});
