import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RevolutXService } from "../RevolutXService";

// P-2 (orden 7905638574): adaptador market-read corregido a contratos
// oficiales — /api/1.0/public/order-book, /api/1.0/public/last-trades,
// /api/1.0/tickers, /api/1.0/candles. Todo con fetch mockeado (sin red).

const service = RevolutXService.getInstance();
const asInternal = service as unknown as {
  initialized: boolean;
  getHeaders: (...args: any[]) => Record<string, string>;
};

// ── Official-shape fixtures (revolut-x-api doc) ─────────────────────────────
const ORDER_BOOK = {
  data: {
    asks: [{ aid: "BTC", s: "SELL", p: "92133.89", pc: "USD", q: "0.25" }],
    bids: [{ aid: "BTC", s: "BUYI", p: "92052.39", pc: "USD", q: "0.10" }],
  },
  metadata: { timestamp: 1770201294631 },
};
const TICKERS = {
  data: [{ symbol: "BTC/USD", bid: "92060.00", ask: "92100.00", mid: "92080.00", last_price: "92075.50", volume_24h: "123.45" }],
  metadata: { timestamp: 1770201294631 },
};
const LAST_TRADES = {
  data: [
    { tdt: "2026-12-20T21:40:35Z", aid: "ETH", p: "4028.23", pc: "USD", q: "1.5" },
    { tdt: "2026-12-20T21:40:34Z", aid: "BTC", p: "92099.99", pc: "USD", q: "0.01" },
  ],
  metadata: { timestamp: "2026-12-20T21:40:36Z" },
};
const CANDLES = {
  data: [
    { start: 1770201294000, open: "92087.81", high: "92133.89", low: "92052.39", close: "92067.31", volume: "0.00067964" },
    { start: 1770201594000, open: "90390.46", high: "90395", low: "90358.84", close: "90370", volume: "0.00230816" },
  ],
};

function res(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? "OK" : `HTTP_${status}`,
    json: async () => body,
    text: async () => (status >= 200 && status < 300 ? JSON.stringify(body) : "error"),
  } as any;
}

describe("P-2 RevolutX market-read — contratos oficiales", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let originalInitialized: boolean;

  beforeEach(() => {
    originalInitialized = asInternal.initialized;
    asInternal.initialized = true;
    vi.spyOn(asInternal, "getHeaders" as any).mockReturnValue({ "Content-Type": "application/json" });
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    asInternal.initialized = originalInitialized;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("order book público 200 → bid/ask desde data.asks/bids (strings, sin auth)", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/api/1.0/public/order-book/BTC-USD")) return res(ORDER_BOOK);
      if (url.includes("/api/1.0/tickers")) return res(TICKERS);
      if (url.includes("/api/1.0/public/last-trades")) return res(LAST_TRADES);
      return res({ error: "not found" }, 404);
    });
    const t = await service.getTicker("BTC/USD");
    expect(t.bid).toBe(92052.39);
    expect(t.ask).toBe(92133.89);
    expect(t.marketDataSource).toContain("public_order_book");
    // no firma requerida en el path público
    const pubCall = fetchMock.mock.calls.find(c => String(c[0]).includes("public/order-book"));
    expect(pubCall).toBeTruthy();
  });

  it("public order-book 401 → fallback etiquetado a tickers autenticado", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/api/1.0/public/order-book")) return res({ error: "unauthorized" }, 401);
      if (url.includes("/api/1.0/tickers")) return res(TICKERS);
      return res({ error: "x" }, 404);
    });
    const t = await service.getTicker("BTC/USD");
    expect(t.bid).toBe(92060);
    expect(t.last).toBe(92075.5);
    expect(t.volume24h).toBe(123.45);
    expect(t.marketDataSource).toContain("tickers");
  });

  it("order-book + tickers fallan → last-trades público filtra por aid/pc del par", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/api/1.0/public/last-trades")) return res(LAST_TRADES);
      if (url.includes("/api/1.0/public/order-book")) return res({ e: 1 }, 403);
      if (url.includes("/api/1.0/tickers")) return res({ e: 1 }, 401);
      if (url.includes("/api/1.0/order-book")) return res({ e: 1 }, 401);
      return res({ e: 1 }, 500);
    });
    const t = await service.getTicker("BTC/USD");
    // precio del trade BTC/USD (el ETH queda filtrado fuera)
    expect(t.last).toBe(92099.99);
    expect(t.marketDataSource).toContain("public_last_trades");
  });

  it("last-trades sin registros del par → no inventa precio", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/api/1.0/public/last-trades")) return res({ data: [{ aid: "ETH", p: "1", pc: "USD" }] });
      return res({ e: 1 }, 404);
    });
    await expect(service.getTicker("BTC/USD")).rejects.toThrow(/ticker unavailable/i);
  });

  it("desconexión total / 5xx en todas las rutas → throw explícito, sin ceros", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));
    await expect(service.getTicker("BTC/USD")).rejects.toThrow(/ticker unavailable/i);
  });

  it("payload inválido (no JSON / shape rota) → throw, nunca NaN silencioso", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("public/order-book")) return res({ data: "garbage" });
      if (url.includes("tickers")) return res({ data: "garbage" });
      if (url.includes("last-trades")) return res({ data: "garbage" });
      if (url.includes("order-book")) return res({ data: "garbage" });
      return res({ e: 1 }, 500);
    });
    await expect(service.getTicker("BTC/USD")).rejects.toThrow(/ticker unavailable/i);
  });

  it("OHLC: candles oficiales {data:[{start(ms),…}]} → OHLC.time en segundos, orden preservado", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/api/1.0/candles/BTC-USD")) return res(CANDLES);
      return res({ e: 1 }, 404);
    });
    const c = await service.getOHLC("BTC/USD", 5);
    expect(c).toHaveLength(2);
    expect(c[0].time).toBe(1770201294);           // ms → s
    expect(c[0].open).toBe(92087.81);
    expect(c[1].close).toBe(90370);
    expect(c[1].time).toBeGreaterThan(c[0].time); // orden temporal
  });

  it("OHLC 404/500 → [] explícito (contrato previo conservado)", async () => {
    fetchMock.mockResolvedValue(res({ error: "not found" }, 404));
    expect(await service.getOHLC("BTC/USD", 5)).toEqual([]);
  });

  it("OHLC con filas inválidas → se descartan, sin velas inventadas", async () => {
    fetchMock.mockResolvedValue(res({ data: [{ garbage: true }, { start: 1770201294000, open: "1", high: "2", low: "1", close: "1.5", volume: "0.5" }] }));
    const c = await service.getOHLC("BTC/USD", 5);
    expect(c).toHaveLength(1);
    expect(c[0].close).toBe(1.5);
  });

  it("precisión decimal: strings de precio se preservan vía parseFloat", async () => {
    const ob = { data: { asks: [{ p: "92133.12345678" }], bids: [{ p: "92052.87654321" }] } };
    fetchMock.mockImplementation(async (url: string) =>
      url.includes("public/order-book") ? res(ob) : res({ e: 1 }, 404));
    const t = await service.getTicker("BTC/USD");
    expect(t.bid).toBeCloseTo(92052.87654321, 8);
    expect(t.ask).toBeCloseTo(92133.12345678, 8);
  });
});
