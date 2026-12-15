import { describe, expect, it } from "vitest";
import { replayCycles, VARIANTS } from "../../../scripts/idca_cycle_replay";

const HOUR = 3_600_000;
const candle = (i: number, open: number, high: number, low: number, close: number) => ({ time: 1_700_002_800_000 + i * HOUR, open, high, low, close, volume: 100 });
const base = { ...VARIANTS.A0_legacy, referenceWindowCandles: 1, sizeWeightsPct: [100], safetyDipStepsPct: [], maxLevels: 1, feePct: 0 };

describe("P2 existing cycle replay causal defects", () => {
  it("cannot fill a close-derived signal before the next bar open event", () => {
    const data = [candle(0, 100, 100, 100, 100), candle(1, 90, 92, 89, 90), candle(2, 80, 110, 79, 100)];
    const result = replayCycles(data, base);
    expect(result.cycles[0]?.entryTime).toBe(data[2].time);
  });

  it("includes a losing open cycle in portfolio peak-to-trough drawdown", () => {
    const data = [candle(0, 100, 100, 100, 100), candle(1, 90, 92, 89, 90), candle(2, 80, 80, 75, 78), candle(3, 75, 76, 70, 72)];
    const result = replayCycles(data, base);
    expect(result.summary.openCyclesAtEnd).toBe(1);
    expect(result.summary.maxDrawdownPct).toBeGreaterThan(0);
  });

  it("does not label a loss below fee-inclusive cost as an armed profit target", () => {
    const data = [candle(0, 100, 100, 100, 100), candle(1, 90, 92, 89, 90), candle(2, 90, 96, 90, 95), candle(3, 95, 96, 94, 95)];
    const result = replayCycles(data, { ...base, feePct: 10 });
    expect(result.cycles.filter((c: { exitTime: number | null }) => c.exitTime !== null)).toHaveLength(0);
  });
});
