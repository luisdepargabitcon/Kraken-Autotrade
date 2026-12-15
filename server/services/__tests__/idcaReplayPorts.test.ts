import { describe, expect, it } from "vitest";
import http from "node:http";
import { replayMarketScore, createReplayExitPort, replayIdcaRegime, offlineReplay } from "../../../scripts/idca_replay_ports";
import { buildReplayFrames, buildReplayRegimeFrames } from "../../../scripts/idca_signal_replay";
import { HOUR, validateCandles } from "../../../scripts/idca_replay_data";

const START = 1_700_002_800_000;
const candles = (n: number) => Array.from({ length: n }, (_, i) => {
  const close = 100 + Math.sin(i / 8) * 3;
  return { time: START + i * HOUR, open: close, high: close + 1, low: close - 1, close, volume: 100 + i % 10 };
});
const weights = { ema20_distance: 15, ema50_distance: 10, ema20_slope: 10, ema50_slope: 10, rsi: 15, relative_volume: 10, drawdown_from_high: 15, btc_condition: 15 };

describe("P2 source ports and closed data", () => {
  it("executes actual protected score declarations without importing Engine", () => offlineReplay(() => {
    const c = candles(200);
    for (const pair of ["BTC/USD", "ETH/USD"]) {
      const result = replayMarketScore({ pair, currentPrice: c.at(-1)!.close, scoreCandles: c, btcCandles: c, weights, localHigh: 104, nowMs: c.at(-1)!.time + HOUR });
      expect(result.detailed.status).toBe("ok");
      expect(Number.isFinite(result.detailed.score)).toBe(true);
      expect(result.volume.available).toBe(true);
    }
  }));

  it("uses protected TP arming and next evaluation, with deterministic event clock", () => offlineReplay(() => {
    const port = createReplayExitPort();
    const cycle = { id: 1, pair: "BTC/USD", mode: "simulation", currentPrice: "100", avgEntryPrice: "100", totalQuantity: "1", unrealizedPnlPct: "0" };
    const asset = { dynamicTakeProfit: false, takeProfitPct: "4", trailingActivationPct: "3.5", trailingMarginPct: "1.5" };
    expect(port.evaluate(cycle, asset, 105, START)).toEqual([]);
    expect(port.state(1).tpArmed).toBe(true);
    expect(port.state(1).tpArmedAt.getTime()).toBe(START);
    expect(port.evaluate(cycle, asset, 106, START + 1)[0].exitType).toBe("take_profit");
    expect(() => port.evaluate(cycle, { ...asset, dynamicTakeProfit: true }, 106, START + 2)).toThrow("not_covered");
  }));

  it("blocks fetch and raw HTTP mutative effects and restores global functions", () => {
    const original = globalThis.fetch;
    expect(() => offlineReplay(() => fetch("https://api.kraken.com/0/public/Time"))).toThrow("offline_replay_network_forbidden");
    expect(() => offlineReplay(() => http.request("http://127.0.0.1/", { method: "POST" }))).toThrow("offline_replay_network_forbidden");
    expect(globalThis.fetch).toBe(original);
  });

  it("future changes cannot alter earlier real-entry frames, BTC and ETH", () => offlineReplay(() => {
    const c = candles(260), changed = c.map((c, i) => i < 240 ? c : { ...c, open: c.open * 2, high: c.high * 2, low: c.low * 2, close: c.close * 2 });
    for (const pair of ["BTC/USD", "ETH/USD"]) {
      const a = buildReplayFrames(pair, c, c).slice(0, 240);
      const b = buildReplayFrames(pair, changed, changed).slice(0, 240);
      expect(a[230]).toBeDefined();
      expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    }
  }));

  it("excludes open/future bars and reports gaps without interpolation", () => {
    const c = candles(4);
    const data = validateCandles([c[0], c[2], c[3]], c[3].time);
    expect(data.closed).toHaveLength(2);
    expect(data.excludedOpen).toBe(1);
    expect(data.gaps[0].missingHours).toBe(1);
  });

  it.each(["duplicate", "seconds", "ohlc"])("rejects invalid %s observations", kind => {
    const c = candles(2);
    if (kind === "duplicate") c[1].time = c[0].time;
    if (kind === "seconds") c[1].time /= 1000;
    if (kind === "ohlc") c[1].low = c[1].high + 1;
    expect(() => validateCandles(c, START + 3 * HOUR)).toThrow();
  });
  it("honors an already-armed real BE state without inventing automatic fallback activation", () => offlineReplay(() => {
    const port = createReplayExitPort();
    const cycle = { id: 9, pair: "BTC/USD", currentPrice: "100", avgEntryPrice: "100", totalQuantity: "1", unrealizedPnlPct: "0" };
    const asset = { dynamicTakeProfit: false, takeProfitPct: "4" };
    port.evaluate(cycle, asset, 100, START);
    const state = port.state(9); state.breakEvenArmed = true; state.breakEvenPrice = 101;
    expect(port.evaluate(cycle, asset, 100, START + 1)[0].exitType).toBe("break_even");
  }));
  it.each([[100, 1, "lateral"], [105, 1, "bullish"], [95, 1, "bearish"], [100, 5, "high_volatility"]] as const)("uses unchanged IDCA regime classifier at price%s ATR%s", (price, atrPct, expected) => offlineReplay(() => {
    const result = replayIdcaRegime({ pair: "BTC/USD", candles: candles(200), nowMs: START, context: { currentPrice: price, vwap: { vwap: 100 }, atrPct, vwapZone: "between_bands", dataQuality: "public_replay_reconstructed", qualityDetail: { status: "ok" } } });
    expect(result.regime).toBe(expected);
  }));
  it("regime context is reconstructed only from earlier closed data", () => offlineReplay(() => {
    const a = candles(245), b = a.map((c, i) => i < 240 ? c : { ...c, open: c.open * 2, high: c.high * 2, low: c.low * 2, close: c.close * 2 });
    expect(buildReplayRegimeFrames("BTC/USD", a).slice(0, 240)).toEqual(buildReplayRegimeFrames("BTC/USD", b).slice(0, 240));
    expect(buildReplayRegimeFrames("BTC/USD", a)[230].regime).not.toBe("insufficient_data");
    expect(buildReplayRegimeFrames("BTC/USD", a)[230].regime).not.toBe("unknown");
  }));
});
