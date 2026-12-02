// ORIÓN market context — cálculo puro determinista sobre velas sintéticas.
// Valores esperados calculados a mano (ver orionMarketContext.ts para las
// definiciones: OLS, pivotes k=2 tol 0.5%, momentum/8 en cuartiles).
import { describe, expect, it } from "vitest";
import { computeOrionMarketContext, ORION_MARKET_TF_MS, ZONE_SEGMENTS } from "../orionMarketContext";

const TF = "1h";
const TFMS = ORION_MARKET_TF_MS[TF];
const T0 = Date.parse("2026-01-01T00:00:00.000Z");
const NOW = T0 + 60 * TFMS; // la última vela cierra justo en NOW → fresca

function mkCandles(closes: number[], opts: { lows?: number[]; highs?: number[]; startIdx?: number } = {}) {
  return closes.map((c, i) => {
    const idx = (opts.startIdx ?? 0) + i;
    return {
      time: Math.floor((T0 + idx * TFMS) / 1000),
      open: c,
      high: opts.highs?.[i] ?? c,
      low: opts.lows?.[i] ?? c,
      close: c,
    };
  });
}

function ctx(candles: any[], extra: Record<string, unknown> = {}) {
  return computeOrionMarketContext(candles, {
    pair: "BTC/USD", timeframe: TF, timeframeMs: TFMS, nowMs: NOW, ...extra,
  });
}

describe("orionMarketContext — evaluación honesta", () => {
  it("alza: 60 velas lineales +0.5 → trend alza, zona subida_fuerte marcador 100", () => {
    const closes = Array.from({ length: 60 }, (_, i) => 100 + i * 0.5);
    const r = ctx(mkCandles(closes));
    expect(r.evaluation.status).toBe("ok");
    expect(r.candlesUsed).toBe(60);
    expect(r.dataAsOf).toBe(new Date(T0 + 60 * TFMS).toISOString());
    expect(r.trend?.method).toBe("linreg_slope");
    expect(r.trend?.slope).toBeCloseTo(0.5, 6); // OLS de serie lineal = paso exacto
    expect(r.trend?.category).toBe("alza");
    expect(r.trend?.slopePctPerCandle).toBeCloseTo(0.5 / 114.75 * 100, 4);
    // momentum = (129.5-100)/100 = 29.5% → score=1 (clamp 29.5/8)
    expect(r.zone?.momentumPct).toBeCloseTo(29.5, 6);
    expect(r.zone?.score).toBe(1);
    expect(r.zone?.markerPct).toBe(100);
    expect(r.zone?.segmentIndex).toBe(3);
    expect(r.zone?.segment).toBe("subida_fuerte");
  });

  it("baja: 60 velas lineales -1 → trend baja, zona caida_fuerte marcador 0", () => {
    const closes = Array.from({ length: 60 }, (_, i) => 200 - i);
    const r = ctx(mkCandles(closes));
    expect(r.evaluation.status).toBe("ok");
    expect(r.trend?.slope).toBeCloseTo(-1, 6);
    expect(r.trend?.category).toBe("baja");
    expect(r.zone?.momentumPct).toBeCloseTo(-29.5, 6);
    expect(r.zone?.score).toBe(-1);
    expect(r.zone?.markerPct).toBe(0);
    expect(r.zone?.segment).toBe("caida_fuerte");
  });

  it("lateral: 60 velas planas → trend lateral, zona equilibrio marcador 50", () => {
    const r = ctx(mkCandles(Array(60).fill(100)));
    expect(r.evaluation.status).toBe("ok");
    expect(r.trend?.category).toBe("lateral");
    expect(r.trend?.slopePctPerCandle).toBe(0);
    expect(r.zone?.score).toBe(0);
    expect(r.zone?.markerPct).toBe(50);
    expect(r.zone?.segmentIndex).toBe(2);
    expect(r.zone?.segment).toBe("equilibrio");
  });

  it("soporte/resistencia: pivotes k=2 con clusters → niveles esperados", () => {
    // 60 velas planas en 100; dips de low en i=20 (95) e i=40 (97);
    // picos de high en i=30 (110) e i=50 (112). lastClose=100.
    const lows = Array(60).fill(100); lows[20] = 95; lows[40] = 97;
    const highs = Array(60).fill(100); highs[30] = 110; highs[50] = 112;
    const closes = Array(60).fill(100);
    const candles = mkCandles(closes, { lows, highs }).map((c, i) => ({
      ...c, open: 100, high: highs[i], low: lows[i], close: 100,
    }));
    const r = ctx(candles);
    expect(r.evaluation.status).toBe("ok");
    // clusters de mínimos: 95 y 97 (distintos >0.5%) → soporte = el más alto bajo 100 → 97
    expect(r.support?.price).toBeCloseTo(97, 6);
    expect(r.support?.method).toBe("swing_pivots");
    expect(r.support?.touches).toBe(1);
    expect(r.support?.currency).toBe("USD");
    // clusters de máximos: 110 y 112 → resistencia = el más bajo sobre 100 → 110
    expect(r.resistance?.price).toBeCloseTo(110, 6);
    expect(r.resistance?.touches).toBe(1);
  });

  it("sin pivotes → soporte/resistencia null pero evaluación ok", () => {
    const r = ctx(mkCandles(Array(60).fill(100)));
    expect(r.evaluation.status).toBe("ok");
    expect(r.support).toBeNull();
    expect(r.resistance).toBeNull();
  });

  it("velas insuficientes → unavailable insufficient_closed_candles", () => {
    const r = ctx(mkCandles(Array(10).fill(100)));
    expect(r.evaluation.status).toBe("unavailable");
    expect(r.evaluation.reason).toBe("insufficient_closed_candles");
    expect(r.trend).toBeNull();
    expect(r.zone).toBeNull();
    expect(r.candlesUsed).toBe(0);
    expect(r.dataAsOf).not.toBeNull(); // la última vela cerrada sí existe
  });

  it("stale: última vela cerrada hace 3 intervalos → stale_candles", () => {
    const nowStale = NOW + 3 * TFMS; // última vela cerró hace 3h con tf 1h
    const r = ctx(mkCandles(Array(60).fill(100)), { nowMs: nowStale });
    expect(r.quality.validity).toBe("stale");
    expect(r.evaluation.status).toBe("unavailable");
    expect(r.evaluation.reason).toBe("stale_candles");
    expect(r.trend).toBeNull();
  });

  it("hueco en la serie → gap_in_candle_series", () => {
    const closes = Array(60).fill(100);
    const candles = mkCandles(closes);
    candles.splice(30, 1); // elimina la vela i=30 → hueco de 2 intervalos
    const r = ctx(candles);
    expect(r.evaluation.status).toBe("unavailable");
    expect(r.evaluation.reason).toBe("gap_in_candle_series");
    expect(r.quality.gaps).toBeGreaterThan(0);
  });

  it("vela abierta no cuenta: cierre provisional excluido", () => {
    const candles = mkCandles(Array(60).fill(100));
    // vela en curso: abre a NOW-30min con tf 1h → aún no cerrada
    candles.push({ time: Math.floor((NOW - 30 * 60e3) / 1000), open: 999, high: 999, low: 999, close: 999 });
    const r = ctx(candles);
    expect(r.evaluation.status).toBe("ok");
    expect(r.candlesUsed).toBe(60); // la 999 no entra en la ventana
    expect(r.zone?.momentumPct).toBe(0);
  });

  it("vela inválida (high<low) → invalid_or_duplicate_candles", () => {
    const candles = mkCandles(Array(60).fill(100));
    candles[10] = { ...candles[10], high: 90, low: 110 };
    const r = ctx(candles);
    expect(r.evaluation.status).toBe("unavailable");
    expect(r.evaluation.reason).toBe("invalid_or_duplicate_candles");
    expect(r.quality.validity).toBe("invalid");
  });

  it("lookback se limita a la ventana pedida y reporta candlesUsed", () => {
    const closes = Array(60).fill(100);
    closes[59] = 200; // último salto → momentum sobre ventana de 30
    const r = ctx(mkCandles(closes), { lookback: 10 }); // clamp a mínimo 30
    expect(r.lookback).toBe(30);
    expect(r.candlesUsed).toBe(30);
    expect(r.evaluation.status).toBe("ok");
    // ventana = velas 30..59 → first close=100, last=200 → momentum 100% → score 1
    expect(r.zone?.momentumPct).toBeCloseTo(100, 6);
    expect(r.zone?.markerPct).toBe(100);
  });

  it("BTC y ETH no comparten estado: misma función, resultados por par", () => {
    const up = Array.from({ length: 60 }, (_, i) => 100 + i);
    const down = Array.from({ length: 60 }, (_, i) => 200 - i);
    const btc = ctx(mkCandles(up), { pair: "BTC/USD" });
    const eth = ctx(mkCandles(down), { pair: "ETH/USD" });
    expect(btc.pair).toBe("BTC/USD");
    expect(eth.pair).toBe("ETH/USD");
    expect(btc.zone?.segment).toBe("subida_fuerte");
    expect(eth.zone?.segment).toBe("caida_fuerte");
    expect(eth.trend?.category).toBe("baja");
    expect(eth.support).toBeNull(); // serie monótona sin pivots → honesto
  });

  it("serie vacía → unavailable sin romper", () => {
    const r = ctx([]);
    expect(r.evaluation.status).toBe("unavailable");
    expect(r.evaluation.reason).toBe("insufficient_closed_candles");
    expect(r.dataAsOf).toBeNull();
    expect(r.quality.validity).toBe("unknown");
  });

  it("hueco histórico FUERA de la ventana no invalida la evaluación reciente", () => {
    // 200 velas cerradas; lookback por defecto 120 → ventana = índices 80..199.
    const closes = Array(200).fill(100);
    const candles = mkCandles(closes);
    candles.splice(10, 1); // hueco en el histórico, fuera de la ventana
    const now200 = T0 + 200 * TFMS;
    const r = ctx(candles, { nowMs: now200 });
    expect(r.evaluation.status).toBe("ok");
    expect(r.quality.gaps).toBe(0);
    expect(r.quality.gapsOutsideWindow).toBeGreaterThan(0);
    expect(r.candlesUsed).toBe(120);
  });

  it("duplicado histórico FUERA de la ventana no invalida; dentro sí", () => {
    const closes = Array(200).fill(100);
    const candles = mkCandles(closes);
    const now200 = T0 + 200 * TFMS;
    // duplicado en índice 10 (fuera de ventana 80..199)
    const dupOld = { ...candles[10] };
    const r1 = ctx([...candles.slice(0, 11), dupOld, ...candles.slice(11)], { nowMs: now200 });
    expect(r1.evaluation.status).toBe("ok");
    expect(r1.quality.duplicates).toBe(0);
    expect(r1.quality.duplicatesOutsideWindow).toBe(1);
    // duplicado dentro de la ventana (índice 150) → inválida la evaluación
    const dupNew = { ...candles[150] };
    const r2 = ctx([...candles.slice(0, 151), dupNew, ...candles.slice(151)], { nowMs: now200 });
    expect(r2.evaluation.status).toBe("unavailable");
    expect(r2.evaluation.reason).toBe("invalid_or_duplicate_candles");
    expect(r2.quality.duplicates).toBe(1);
    expect(r2.quality.validity).toBe("invalid");
  });

  it("vela sin timestamp parseable se cuenta como anomalía de ventana (estricto)", () => {
    const candles = mkCandles(Array(60).fill(100));
    candles.push({ time: "no-es-fecha", open: 1, high: 1, low: 1, close: 1 } as any);
    const r = ctx(candles);
    expect(r.evaluation.status).toBe("unavailable");
    expect(r.evaluation.reason).toBe("invalid_or_duplicate_candles");
    expect(r.quality.duplicates).toBe(1);
    expect(r.quality.duplicatesOutsideWindow).toBe(0);
  });

  it("segmentos cubren el rango completo sin solapes", () => {
    expect(ZONE_SEGMENTS).toEqual(["caida_fuerte", "vigilancia", "equilibrio", "subida_fuerte"]);
    // momentum -8% → score -1 → marcador 0 → segmento 0
    const closes = Array.from({ length: 60 }, (_, i) => 100 - (i * 8) / 59);
    const r = ctx(mkCandles(closes));
    expect(r.zone?.momentumPct).toBeCloseTo(-8, 3);
    expect(r.zone?.markerPct).toBeCloseTo(0, 3);
    expect(r.zone?.segment).toBe("caida_fuerte");
  });
});
