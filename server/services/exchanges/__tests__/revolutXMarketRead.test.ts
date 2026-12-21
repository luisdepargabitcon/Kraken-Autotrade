import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RevolutXService } from "../RevolutXService";

// P-2 (ordenes 7905638574 + 7911509325): adaptador market-read a contratos
// oficiales vigentes (developer.revolut.com):
//   /api/2.0/public/order-book/{sym}?limit&region   (sin auth, {price,quantity,count})
//   /api/1.0/public/order-book/{sym}                (sin auth, 5 niveles, {p,aid,pc,ve})
//   /api/1.0/public/tickers?symbols&region          (sin auth, match EXACTO)
//   /api/1.0/public/last-trades                     (sin auth, aid/pc + tdt ISO)
//   /api/1.0/public/candles/{sym}                   (sin auth)
//   firmados solo como último recurso.
// Book ejecutable: bilateral, no cruzado, fresco (metadata.timestamp) y
// par/venue correctos; sin él → throw (fail-closed, nunca bid/ask sintéticos).
// Todo con fetch mockeado — sin red ni credenciales reales.

const service = RevolutXService.getInstance();
const asInternal = service as unknown as {
  initialized: boolean;
  getHeaders: (...args: any[]) => Record<string, string>;
  nowMs: () => number;
};

// Reloj fijo: las fixtures usan timestamps cercanos a NOW para la frescura.
const NOW = 1797855398891; // epoch ms (≈ probe real 2026-12-21T12:16:38Z)
const NOW_ISO = "2026-12-21T12:16:38.891Z";
const STALE = NOW - 120_000; // 2 min > EXEC_BOOK_MAX_AGE_MS (60s)

// ── Fixtures con shape oficial vigente ─────────────────────────────────────
const V2_BOOK = {
  data: {
    asks: [{ price: "44989.15", quantity: "0.11114909", count: 1 }],
    bids: [{ price: "44969.35", quantity: "0.11114319", count: 1 }],
  },
  metadata: { region: "EEA", timestamp: NOW },
};
const V1_BOOK = {
  data: {
    asks: [{ aid: "BTC", s: "SELL", p: "44989.15", pc: "USD", q: "0.1", ve: "REVX", pdt: NOW_ISO }],
    bids: [{ aid: "BTC", s: "BUYI", p: "44969.35", pc: "USD", q: "0.1", ve: "REVX", pdt: NOW_ISO }],
  },
  metadata: { timestamp: NOW_ISO, region: "EEA" },
};
const V1_BOOK_WRONG_PAIR = {
  data: {
    asks: [{ aid: "ETH", s: "SELL", p: "44989.15", pc: "USD", q: "0.1", ve: "REVX" }],
    bids: [{ aid: "ETH", s: "BUYI", p: "44969.35", pc: "USD", q: "0.1", ve: "REVX" }],
  },
  metadata: { timestamp: NOW_ISO, region: "EEA" },
};
const V2_BOOK_CROSSED = {
  data: {
    asks: [{ price: "44960.00", quantity: "0.1", count: 1 }],
    bids: [{ price: "44989.00", quantity: "0.1", count: 1 }], // bid > ask
  },
  metadata: { region: "EEA", timestamp: NOW },
};
const V2_BOOK_STALE = {
  data: {
    asks: [{ price: "44989.15", quantity: "0.1", count: 1 }],
    bids: [{ price: "44969.35", quantity: "0.1", count: 1 }],
  },
  metadata: { region: "EEA", timestamp: STALE },
};
const PUB_TICKERS = {
  data: [
    { symbol: "ETH/USD", bid: "3000", ask: "3010", mid: "3005", last_price: "3006", volume_24h: "9", region: "EEA" },
    { symbol: "BTC/USD", bid: "44969.35", ask: "44989.15", mid: "44979.25", last_price: "44991.16", volume_24h: "170.73", region: "EEA" },
  ],
  metadata: { timestamp: NOW },
};
const PUB_TICKERS_NO_MATCH = {
  data: [{ symbol: "ETH/USD", bid: "3000", ask: "3010", last_price: "3006", region: "EEA" }],
  metadata: { timestamp: NOW },
};
const LAST_TRADES = {
  data: [
    { tdt: "2026-12-21T12:15:35Z", aid: "ETH", p: "4028.23", pc: "USD", q: "1.5", ve: "REVX" },
    { tdt: "2026-12-21T12:16:34Z", aid: "BTC", p: "44991.16", pc: "USD", q: "0.01", ve: "REVX" },
    { tdt: "2026-12-21T12:10:00Z", aid: "BTC", p: "44000.00", pc: "USD", q: "0.02", ve: "REVX" },
  ],
  metadata: { timestamp: NOW_ISO },
};
const CANDLES = {
  data: [
    { start: 1797555600000, open: "45241", high: "45318.86", low: "45185.48", close: "45185.48", volume: "0.37" },
    { start: 1797555900000, open: "45233.3", high: "45233.83", low: "45145", close: "45233.83", volume: "0.02" },
  ],
};

function res(body: unknown, status = 200, headers?: Record<string, string>) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? "OK" : `HTTP_${status}`,
    headers: { get: (k: string) => headers?.[k.toLowerCase()] ?? null },
    json: async () => body,
    text: async () => (status >= 200 && status < 300 ? JSON.stringify(body) : "error"),
  } as any;
}
const notFound = () => res({ error: "not found" }, 404);

describe("P-2 RevolutX market-read — contratos oficiales vigentes", () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let originalInitialized: boolean;

  beforeEach(() => {
    originalInitialized = asInternal.initialized;
    asInternal.initialized = true;
    vi.spyOn(asInternal, "getHeaders" as any).mockReturnValue({ "Content-Type": "application/json" });
    vi.spyOn(asInternal, "nowMs" as any).mockReturnValue(NOW);
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    asInternal.initialized = originalInitialized;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("v2 public order-book → book ejecutable con region EEA y ts real", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/api/2.0/public/order-book/BTC-USD")) return res(V2_BOOK);
      if (url.includes("/api/1.0/public/tickers")) return res(PUB_TICKERS);
      return notFound();
    });
    const t = await service.getTicker("BTC/USD");
    expect(t.bid).toBe(44969.35);
    expect(t.ask).toBe(44989.15);
    expect(t.last).toBe(44991.16); // last_price informativo del ticker público
    expect(t.bookSource).toBe("public_order_book_v2");
    expect(t.region).toBe("EEA");
    expect(t.bookTsMs).toBe(NOW);
    expect(t.marketDataSource).toContain("book:public_order_book_v2");
  });

  it("v2 falla → v1 público con prueba de par/venue embebida (aid/pc/ve)", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/api/2.0/public/order-book")) return notFound();
      if (url.includes("/api/1.0/public/order-book/BTC-USD")) return res(V1_BOOK);
      return notFound();
    });
    const t = await service.getTicker("BTC/USD");
    expect(t.bid).toBe(44969.35);
    expect(t.bookSource).toBe("public_order_book_v1");
  });

  it("v1 con aid/pc de otro par → rechazado, no sirve datos cruzados", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/api/2.0/public/order-book")) return notFound();
      if (url.includes("/api/1.0/public/order-book")) return res(V1_BOOK_WRONG_PAIR);
      if (url.includes("/api/1.0/public/tickers")) return res(PUB_TICKERS_NO_MATCH);
      if (url.includes("/api/1.0/public/last-trades")) return res(LAST_TRADES);
      return res({ e: 1 }, 401); // firmados sin credenciales válidas
    });
    await expect(service.getTicker("BTC/USD")).rejects.toThrow(/ticker unavailable/i);
  });

  it("tickers: match EXACTO del símbolo — nunca rows[0] de otro par", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/api/2.0/public/order-book")) return notFound();
      if (url.includes("/api/1.0/public/order-book")) return notFound();
      if (url.includes("/api/1.0/public/tickers")) return res(PUB_TICKERS); // ETH primero
      return notFound();
    });
    const t = await service.getTicker("BTC/USD");
    expect(t.bid).toBe(44969.35);   // BTC/USD, no el ETH que venía primero
    expect(t.bookSource).toBe("public_tickers");
    expect(t.last).toBe(44991.16);
    expect(t.volume24h).toBe(170.73);
  });

  it("tickers sin match exacto del par → no adopta precio ajeno", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/api/1.0/public/tickers")) return res(PUB_TICKERS_NO_MATCH);
      if (url.includes("/api/1.0/public/last-trades")) return res(LAST_TRADES);
      return res({ e: 1 }, 404);
    });
    await expect(service.getTicker("BTC/USD")).rejects.toThrow(/ticker unavailable/i);
  });

  it("book cruzado (bid >= ask) → fuente rechazada", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/api/2.0/public/order-book")) return res(V2_BOOK_CROSSED);
      if (url.includes("/api/1.0/public/tickers")) return res(PUB_TICKERS_NO_MATCH);
      return notFound();
    });
    await expect(service.getTicker("BTC/USD")).rejects.toThrow(/ticker unavailable/i);
  });

  it("book caducado (metadata.timestamp viejo) → fuente rechazada", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/api/2.0/public/order-book")) return res(V2_BOOK_STALE);
      return notFound();
    });
    await expect(service.getTicker("BTC/USD")).rejects.toThrow(/ticker unavailable/i);
  });

  it("FAIL-CLOSED: solo last-trades (sin book) → throw; jamás bid/ask sintéticos", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/api/1.0/public/last-trades")) return res(LAST_TRADES);
      return res({ e: 1 }, 404);
    });
    await expect(service.getTicker("BTC/USD")).rejects.toThrow(/ticker unavailable/i);
  });

  it("desconexión total / 5xx → throw explícito", async () => {
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));
    await expect(service.getTicker("BTC/USD")).rejects.toThrow(/ticker unavailable/i);
  });

  it("429 público → respeta Retry-After (ms) y reintenta una vez", async () => {
    let calls = 0;
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/api/2.0/public/order-book")) {
        calls++;
        return calls === 1 ? res({ e: "rate" }, 429, { "retry-after": "30" }) : res(V2_BOOK);
      }
      if (url.includes("/api/1.0/public/tickers")) return res(PUB_TICKERS);
      return notFound();
    });
    const t = await service.getTicker("BTC/USD");
    expect(calls).toBe(2);
    expect(t.bid).toBe(44969.35);
  });

  it("429 persistente → throw tras el único reintento acotado", { timeout: 30000 }, async () => {
    fetchMock.mockImplementation(async () => res({ e: "rate" }, 429, { "retry-after": "10" }));
    await expect(service.getTicker("BTC/USD")).rejects.toThrow(/ticker unavailable/i);
  });

  it("público caído → fallback firmado /api/1.0/tickers con match exacto", { timeout: 30000 }, async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/api/1.0/tickers") && !url.includes("public")) return res(PUB_TICKERS);
      return res({ e: 1 }, 503);
    });
    const t = await service.getTicker("BTC/USD");
    expect(t.bookSource).toBe("tickers_auth");
    expect(t.bid).toBe(44969.35);
  });

  it("precisión decimal preservada en niveles v2 (price strings)", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/api/2.0/public/order-book"))
        return res({ data: { asks: [{ price: "44989.12345678" }], bids: [{ price: "44969.87654321" }] }, metadata: { region: "EEA", timestamp: NOW } });
      return notFound();
    });
    const t = await service.getTicker("BTC/USD");
    expect(t.bid).toBeCloseTo(44969.87654321, 8);
    expect(t.ask).toBeCloseTo(44989.12345678, 8);
  });

  it("OHLC: candles PÚBLICOS primero (sin auth), ms→s, orden preservado", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/api/1.0/public/candles/BTC-USD")) return res(CANDLES);
      return notFound();
    });
    const c = await service.getOHLC("BTC/USD", 5);
    expect(c).toHaveLength(2);
    expect(c[0].time).toBe(1797555600);       // ms → s
    expect(c[0].open).toBe(45241);
    expect(c[1].time).toBeGreaterThan(c[0].time);
    const pubCall = fetchMock.mock.calls.find((x) => String(x[0]).includes("public/candles"));
    expect(pubCall).toBeTruthy();
  });

  it("OHLC: público falla → fallback firmado /api/1.0/candles", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/api/1.0/public/candles")) return res({ e: 1 }, 503);
      if (url.includes("/api/1.0/candles/BTC-USD")) return res(CANDLES);
      return notFound();
    });
    const c = await service.getOHLC("BTC/USD", 5);
    expect(c).toHaveLength(2);
    expect(c[1].close).toBe(45233.83);
  });

  it("OHLC 404/500 total → [] explícito; filas inválidas descartadas", async () => {
    fetchMock.mockResolvedValue(notFound());
    expect(await service.getOHLC("BTC/USD", 5)).toEqual([]);
    fetchMock.mockResolvedValue(res({ data: [{ garbage: true }, CANDLES.data[0]] }));
    const c = await service.getOHLC("BTC/USD", 5);
    expect(c).toHaveLength(1);
    expect(c[0].close).toBe(45185.48);
  });
});
