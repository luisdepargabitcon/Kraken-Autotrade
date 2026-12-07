import { describe, expect, it } from "vitest";
import {
  EDIT_IMPORTED_ALLOWED_PATCH_FIELDS,
  assertEditImportedPatchAllowed,
} from "../IdcaRepository";

describe("edit-imported patch guard", () => {
  it("accepts the full field set produced by IdcaEngine.editImportedCycle", () => {
    const patch = {
      avgEntryPrice: "100",
      totalQuantity: "1",
      capitalUsedUsd: "100",
      capitalReservedUsd: "0",
      currentPrice: "95",
      nextBuyLevelPct: "5",
      nextBuyPrice: "95",
      tpTargetPct: "10",
      tpTargetPrice: "110",
      tpBreakdownJson: { total: 10 },
      trailingPct: "3",
      unrealizedPnlUsd: "-5",
      unrealizedPnlPct: "-5",
      skippedSafetyLevels: 0,
      skippedLevelsDetail: null,
      protectionStopPrice: "90",
      exchangeSource: "manual",
      startedAt: new Date(),
      soloSalida: false,
      importNotes: "note",
      estimatedFeePct: "0.5",
      estimatedFeeUsd: "0.5",
      importSnapshotJson: {},
    };
    expect(() => assertEditImportedPatchAllowed(patch)).not.toThrow();
    expect(Object.keys(patch).every((k) => EDIT_IMPORTED_ALLOWED_PATCH_FIELDS.has(k))).toBe(true);
  });

  it("rejects lifecycle/status fields", () => {
    for (const key of ["status", "closedAt", "closeReason", "realizedPnlUsd", "realizedPnlPct", "buyCount", "totalCostBasisUsd"]) {
      expect(() => assertEditImportedPatchAllowed({ [key]: "x" })).toThrow(/IDCA_EDIT_FIELD_NOT_ALLOWED/);
    }
  });

  it("rejects order/fill-derived accounting fields", () => {
    for (const key of ["feesPaidUsd", "totalFeesUsd", "filledQuantity", "remainingQuantity", "exitPrice"]) {
      expect(() => assertEditImportedPatchAllowed({ avgEntryPrice: "1", [key]: "2" })).toThrow(/IDCA_EDIT_FIELD_NOT_ALLOWED/);
    }
  });

  it("reports every rejected key", () => {
    expect(() => assertEditImportedPatchAllowed({ status: "closed", closedAt: new Date() }))
      .toThrow(/status.*closedAt|closedAt.*status/);
  });

  it("accepts empty and undefined-like patches", () => {
    expect(() => assertEditImportedPatchAllowed({})).not.toThrow();
    expect(() => assertEditImportedPatchAllowed(null as any)).not.toThrow();
  });
});
