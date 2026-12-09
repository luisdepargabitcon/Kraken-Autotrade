import { describe, it, expect } from "vitest";
import { getVerifiedDeferredBuy, summarizeVerifiedBuyFills } from "../IdcaP0VerifiedEvidence";
import { resolveCycleAccountingCertainty } from "../IdcaCanonicalAccounting";

const fill = { id: "f1", qty: 1, price: 100, fee: 0.25, feeAsset: "USD", feeEvidence: "venue_amount" };
const input = { pair: "BTC/USD", state: "filled", validationIssues: [], defer: true,
  appliedThisPass: false, appliedQty: 0, priorIds: [], evidence: [fill], ids: ["f1"] };
describe("TANGO verified deferred BUY boundary", () => {
  it("positive verified fill includes quote fee exactly once", () => {
    expect(getVerifiedDeferredBuy(input)).toMatchObject({ fillIds: ["f1"], grossQty: 1, netQty: 1, grossUsd: 100, costUsd: 100.25 });
  });
  it("positive but uncertain never crosses into accounting", () => {
    expect(getVerifiedDeferredBuy({ ...input, state: "uncertain", validationIssues: ["fee_missing"] })).toBeUndefined();
    expect(getVerifiedDeferredBuy({ ...input, validationIssues: ["fee_missing"] })).toBeUndefined();
  });
  it("already applied or existing partial intent is not a new deferred BUY", () => {
    expect(getVerifiedDeferredBuy({ ...input, appliedThisPass: true })).toBeUndefined();
    expect(getVerifiedDeferredBuy({ ...input, appliedQty: 0.5, priorIds: ["f0"] })).toBeUndefined();
  });
  it("base and quote fees have distinct effects", () => {
    const d = summarizeVerifiedBuyFills("BTC/USD", [fill, { ...fill, id: "f2", qty: 0.5, fee: 0.001, feeAsset: "BTC" }], ["f1", "f2"]);
    expect(d.grossQty).toBeCloseTo(1.5, 8);
    expect(d.netQty).toBeCloseTo(1.499, 8);
    expect(d.costUsd).toBeCloseTo(150.25, 8);
    expect(d.feesUsd).toBeCloseTo(0.35, 8);
  });
  it("missing, duplicate, synthetic and unconverted evidence fail closed", () => {
    for (const ids of [[], ["unknown"], ["f1", "f1"], ["manualreg:x"]]) expect(() => summarizeVerifiedBuyFills("BTC/USD", [fill], ids)).toThrow();
    expect(() => summarizeVerifiedBuyFills("BTC/USD", [{ ...fill, fee: NaN }], ["f1"])).toThrow();
    expect(() => summarizeVerifiedBuyFills("BTC/USD", [{ ...fill, feeAsset: "EUR" }], ["f1"])).toThrow();
  });
  it("superseded terminal adjustment is not an unresolved uncertainty", () => {
    const c = { status: "active", totalQuantity: "0" };
    const a = { id: 1, orderId: null, side: "buy", evidenceStatus: "superseded", quoteAmountUsd: null, baseQtyDelta: null };
    expect(resolveCycleAccountingCertainty(c, [], [a]).status).toBe("confirmed");
    expect(resolveCycleAccountingCertainty(c, [], [{...a, evidenceStatus:"pending_review"}]).status).toBe("uncertain");
  });
  it("a positive holding with no order evidence is structural, not confirmed", () => {
    expect(resolveCycleAccountingCertainty({ status:"active", totalQuantity:"1" }, []).structuralReasons).toContain("no_order_evidence");
  });
});
