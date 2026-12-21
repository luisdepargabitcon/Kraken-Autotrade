/**
 * marketDataSingleFlightRejection.test.ts — P-3 (orden 7911509325)
 *
 * Focal de rechazo concurrente del single-flight `pendingPrices`/`getTicker`:
 *  - N llamadas concurrentes comparten UNA fetch upstream;
 *  - el rechazo upstream se propaga a TODOS los consumidores (degradado:
 *    null / 0 / cache stale) — nunca unhandled rejection;
 *  - pendingPrices se limpia tras el rechazo (recuperación: la siguiente
 *    llamada dispara un fetch NUEVO);
 *  - con cache stale, el rechazo degrada al valor cacheado (no null/0);
 *  - sin unhandled rejection del `.finally()` derivado (proceso sobrevive).
 */

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("../exchanges/ExchangeFactory", () => ({
  ExchangeFactory: {
    getDataExchange: vi.fn(),
    getDataExchangeType: vi.fn(),
  },
}));

import { MarketDataService } from "../MarketDataService";
import { ExchangeFactory } from "../exchanges/ExchangeFactory";

const getDataExchangeMock = ExchangeFactory.getDataExchange as any;
const getDataExchangeTypeMock = ExchangeFactory.getDataExchangeType as any;

function exchange(getTicker: any, initialized = true) {
  return { isInitialized: vi.fn().mockReturnValue(initialized), getTicker };
}

describe("MarketDataService — single-flight rechazo concurrente + recuperación", () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (r: unknown) => { unhandled.push(r); };

  beforeEach(() => {
    vi.clearAllMocks();
    unhandled.length = 0;
    process.on("unhandledRejection", onUnhandled);
    MarketDataService.clearAll();
    MarketDataService.setPriceTtl(45_000);
    getDataExchangeTypeMock.mockReturnValue("kraken");
  });
  afterEach(() => {
    process.off("unhandledRejection", onUnhandled);
  });

  it("N concurrentes → UNA fetch upstream (single-flight real)", async () => {
    const upstream = vi.fn().mockResolvedValue({ bid: 99, ask: 101, last: 100 });
    getDataExchangeMock.mockReturnValue(exchange(upstream));

    const results = await Promise.all([
      MarketDataService.getTicker("BTC/USD"),
      MarketDataService.getTicker("BTC/USD"),
      MarketDataService.getPrice("BTC/USD"),
      MarketDataService.getTicker("BTC/USD"),
      MarketDataService.getPrice("BTC/USD"),
    ]);
    expect(upstream).toHaveBeenCalledTimes(1);
    expect(results[0]?.last).toBe(100);
    expect(results[2]).toBe(100);
  });

  it("rechazo upstream → TODOS los consumidores degradan (null/0), cero unhandled", async () => {
    const upstream = vi.fn().mockRejectedValue(new Error("exchange not ready"));
    getDataExchangeMock.mockReturnValue(exchange(upstream));

    const results = await Promise.all([
      MarketDataService.getTicker("BTC/USD"),
      MarketDataService.getTicker("BTC/USD"),
      MarketDataService.getPrice("BTC/USD"),
    ]);
    expect(results).toEqual([null, null, 0]);
    expect(upstream).toHaveBeenCalledTimes(1);

    // dar vuelta al event loop para que cualquier promesa huérfana rechace
    await new Promise((r) => setTimeout(r, 25));
    expect(unhandled).toHaveLength(0);
  });

  it("recuperación: tras el rechazo la siguiente llamada hace fetch NUEVO y triunfa", async () => {
    const upstream = vi.fn()
      .mockRejectedValueOnce(new Error("exchange not ready"))
      .mockResolvedValue({ bid: 99, ask: 101, last: 100 });
    getDataExchangeMock.mockReturnValue(exchange(upstream));

    expect(await MarketDataService.getTicker("BTC/USD")).toBeNull();
    const t = await MarketDataService.getTicker("BTC/USD");
    expect(upstream).toHaveBeenCalledTimes(2);
    expect(t?.last).toBe(100);
  });

  it("estado degradado: con cache stale el rechazo devuelve el valor cacheado", async () => {
    getDataExchangeMock.mockReturnValue(exchange(vi.fn().mockRejectedValue(new Error("down"))));
    MarketDataService.putPrice("ETH/USD", 3333);
    MarketDataService.setPriceTtl(0); // expirar la entrada → stale
    const t = await MarketDataService.getTicker("ETH/USD");
    const p = await MarketDataService.getPrice("ETH/USD");
    expect(t?.last).toBe(3333);
    expect(p).toBe(3333);
  });

  it("rechazo N veces consecutivo → proceso vivo, un fetch por ronda", async () => {
    const upstream = vi.fn().mockRejectedValue(new Error("persistent down"));
    getDataExchangeMock.mockReturnValue(exchange(upstream));
    for (let i = 0; i < 3; i++) {
      expect(await MarketDataService.getTicker("SOL/USD")).toBeNull();
    }
    expect(upstream).toHaveBeenCalledTimes(3);
    await new Promise((r) => setTimeout(r, 25));
    expect(unhandled).toHaveLength(0);
  });
});
