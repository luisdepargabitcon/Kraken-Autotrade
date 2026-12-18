// Prueba del port selectivo: frescura verificable de velas de salida.
// Los casos son verbatim de PR #23 (idcaUnifiedSellPaths.test.ts, WP-TANGO);
// aquí se ejecutan contra el motor antiguo de staging con el port aplicado.
import { describe, expect, it } from "vitest";
import { assessExitCandles } from "../IdcaEngine";

describe("contexto de venta — frescura verificable de velas (port staging)", () => {
  const H1 = 60 * 60 * 1000;
  const candle = (openTime: number) => ({ open: 100, high: 101, low: 99, close: 100, volume: 1, time: openTime });
  const series = (lastOpen: number, n = 30) => Array.from({ length: n }, (_, i) => candle(lastOpen - (n - 1 - i) * H1));

  it("velas 1h cerradas y recientes → fresh con dataAsOf del último cierre", () => {
    const now = Date.now();
    const lastOpen = Math.floor(now / H1) * H1 - H1;
    const r = assessExitCandles(series(lastOpen), now);
    expect(r.fresh).toBe(true);
    expect(r.dataAsOf).toBe(new Date(lastOpen + H1).toISOString());
    expect(r.intervalMs).toBe(H1);
  });

  it("última vela aún sin cerrar → candle_not_closed", () => {
    const now = Date.now();
    const lastOpen = Math.floor(now / H1) * H1;
    const r = assessExitCandles(series(lastOpen), now);
    expect(r.fresh).toBe(false);
    expect(r.reason).toBe("candle_not_closed");
  });

  it("velas viejas (>2 intervalos desde el último cierre) → stale_candles", () => {
    const now = Date.now();
    const lastOpen = Math.floor(now / H1) * H1 - 4 * H1;
    const r = assessExitCandles(series(lastOpen), now);
    expect(r.fresh).toBe(false);
    expect(r.reason).toBe("stale_candles");
    expect(r.dataAsOf).toBeTruthy();
  });

  it("intervalo no horario → unexpected_interval", () => {
    const now = Date.now();
    const base = Math.floor(now / (15 * 60 * 1000)) * (15 * 60 * 1000) - 15 * 60 * 1000;
    const r = assessExitCandles(series(base, 30).map((c, i) => ({ ...c, time: base - (29 - i) * 15 * 60 * 1000 })), now);
    expect(r.fresh).toBe(false);
    expect(r.reason).toBe("unexpected_interval");
  });

  it("menos de 20 velas → insufficient_candles", () => {
    const now = Date.now();
    const lastOpen = Math.floor(now / H1) * H1 - H1;
    const r = assessExitCandles(series(lastOpen, 10), now);
    expect(r.fresh).toBe(false);
    expect(r.reason).toBe("insufficient_candles");
  });
});
