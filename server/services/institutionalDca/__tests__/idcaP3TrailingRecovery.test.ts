import { afterEach, describe, expect, it, vi } from "vitest";
import { TrailingBuyManager } from "../TrailingBuyManager";
afterEach(() => { TrailingBuyManager.clearAll(); vi.useRealTimers(); });
describe("P3 existing trailing manager restore contract", () => {
  it("rejects a snapshot belonging to another pair", () => {
    TrailingBuyManager.arm("BTC/USD", 100, 90);
    const snapshot = TrailingBuyManager.serializeState("BTC/USD")!;
    expect(TrailingBuyManager.restoreState("ETH/USD", snapshot)).toBe(false);
  });
  it("rejects corrupt numeric state", () => {
    TrailingBuyManager.arm("BTC/USD", 100, 90);
    const snapshot = TrailingBuyManager.serializeState("BTC/USD")!;
    expect(TrailingBuyManager.restoreState("BTC/USD", { ...snapshot, localLow: NaN })).toBe(false);
  });
  it("retains pending uncertainty beyond signal TTL rather than permitting a new signal", () => {
    vi.useFakeTimers(); vi.setSystemTime(1700000000000);
    TrailingBuyManager.arm("BTC/USD", 100, 90, { maxDurationMs: 1000 });
    const snapshot = { ...TrailingBuyManager.serializeState("BTC/USD")!, pendingTrigger: true };
    expect(TrailingBuyManager.restoreState("BTC/USD", snapshot, Date.now() + 2000)).toBe(true);
    expect(TrailingBuyManager.update("BTC/USD", 99).triggered).toBe(false);
  });
});
