// S5 — contrato de consumidores de incertidumbre: lista/detalle/informes.
// Verifica que la incertidumbre contable se propaga con la distinción
// estructural/monetaria exigida y que los agregados inciertos jamás se
// presentan como definitivos.
import { describe, expect, it } from "vitest";
import { resolveCycleAccountingCertainty, exposureIncreaseBlockReason, rebuildCycleAccountingFromOrders } from "../IdcaCanonicalAccounting";
import { cycleAccountingFlag } from "../IdcaRepository";

const baseOrder = (over: Record<string, unknown> = {}) => ({
  id: 1, cycle_id: 7, side: "buy", price: "100", quantity: "1",
  gross_value_usd: "100", fees_usd: "0.1", net_value_usd: "100.1",
  execution_status: "filled", fee_source: "exchange_api", fee_asset: "USD", fee_amount: "0.1",
  gross_base_qty: "1", net_base_qty: "1", avg_fill_price: "100", ...over,
});

describe("S5 — consumidores de incertidumbre: distinción estructural/monetaria", () => {
  it("ciclo limpio: contrato confirmed, kind none, sin razones", () => {
    const c = resolveCycleAccountingCertainty({ id: 7, status: "active" }, [baseOrder()]);
    expect(c.status).toBe("confirmed");
    expect(c.kind).toBe("none");
    expect(c.structuralReasons).toEqual([]);
    expect(c.monetaryReasons).toEqual([]);
  });

  it("incertidumbre exclusivamente monetaria: fee sin evidencia — kind monetary, NUNCA estructural", () => {
    const c = resolveCycleAccountingCertainty({ id: 7, status: "active" }, [baseOrder({ fee_source: null, fee_amount: null })]);
    expect(c.status).toBe("uncertain");
    expect(c.kind).toBe("monetary");
    expect(c.monetaryReasons.length).toBeGreaterThan(0);
    expect(c.structuralReasons).toEqual([]);
  });

  it("ajuste pendiente de conversión: monetary, no estructural", () => {
    const c = resolveCycleAccountingCertainty({ id: 7, status: "active" }, [baseOrder()], [
      { id: 5, orderId: 1, side: "buy", evidenceStatus: "pending_conversion", quoteAmountUsd: null, baseQtyDelta: null } as any,
    ]);
    expect(c.kind).toBe("monetary");
    expect(c.monetaryReasons.some(r => r.startsWith("adjustment_pending_conversion"))).toBe(true);
  });

  it("incertidumbre estructural: ejecución sin evidencia de cantidad — kind structural", () => {
    const c = resolveCycleAccountingCertainty({ id: 7, status: "active" }, [baseOrder({ execution_status: "legacy_unverified" })]);
    expect(c.status).toBe("uncertain");
    expect(c.kind).toBe("structural");
    expect(c.structuralReasons.length).toBeGreaterThan(0);
  });

  it("estado de ejecución desconocido: estructural (jamás monetario)", () => {
    const c = resolveCycleAccountingCertainty({ id: 7, status: "active" }, [baseOrder({ execution_status: "alien_status" })]);
    expect(c.kind).toBe("structural");
  });

  it("mixta: fee incierto + ejecución no verificada — kind mixed", () => {
    const c = resolveCycleAccountingCertainty({ id: 7, status: "active" }, [
      baseOrder({ execution_status: "legacy_unverified", fee_source: null, fee_amount: null }),
    ]);
    expect(c.kind).toBe("mixed");
    expect(c.structuralReasons.length).toBeGreaterThan(0);
    expect(c.monetaryReasons.length).toBeGreaterThan(0);
  });

  it("needs_reconciliation es estructural aunque no haya órdenes", () => {
    const c = resolveCycleAccountingCertainty({ id: 7, status: "needs_reconciliation" }, []);
    expect(c.status).toBe("uncertain");
    expect(c.kind).toBe("structural");
  });

  it("flag de lista (cycleAccountingFlag) expone la misma distinción durable", () => {
    const monetary = cycleAccountingFlag({ status: "active", reconciliationStatus: "accounting_uncertain", reconciliationBlockedReason: "adjustment_pending_conversion:3" } as any);
    expect(monetary.kind).toBe("monetary");
    const structural = cycleAccountingFlag({ status: "needs_reconciliation", reconciliationStatus: null, reconciliationBlockedReason: null } as any);
    expect(structural.kind).toBe("structural");
    const clean = cycleAccountingFlag({ status: "active", reconciliationStatus: null, reconciliationBlockedReason: null } as any);
    expect(clean.status).toBe("confirmed");
    expect(clean.kind).toBe("none");
  });

  it("puerta de exposición: bloquea con incertidumbre marcada y permite con ciclo limpio", () => {
    expect(exposureIncreaseBlockReason({ reconciliationStatus: "accounting_uncertain", reconciliationBlockedReason: "x" } as any)).toBeTruthy();
    expect(exposureIncreaseBlockReason({ reconciliationStatus: null, reconciliationBlockedReason: null } as any)).toBeNull();
  });

  it("contrato de ruta detalle: la certeza acompaña al ciclo y jamás presenta agregados inciertos como confirmados", () => {
    // El consumidor de detalle recibe status/kind/reasons junto al ciclo — un
    // ciclo incierto NUNCA llega con status confirmed.
    const uncertain = resolveCycleAccountingCertainty({ id: 7, status: "active" }, [baseOrder({ fee_source: null, fee_amount: null })]);
    expect(uncertain.status).toBe("uncertain");
    // Campos exigidos por el contrato de consumidores (API detalle/lista/informes/FISCO/ORION).
    for (const k of ["status", "reasons", "structuralReasons", "monetaryReasons", "kind"]) expect(uncertain).toHaveProperty(k);
    // La salida reductora de riesgo se preserva: la cantidad verificable sigue computada.
    const r = rebuildCycleAccountingFromOrders([baseOrder({ fee_source: null, fee_amount: null })]);
    expect(r.totalQuantity).toBeCloseTo(1, 8);
    // Pero el agregado monetario incierto jamás se declara confirmado.
    expect(uncertain.kind).not.toBe("none");
  });

  it("los beneficios provisionales NO son definitivos: el rebuild con incertidumbre no confirma agregados", () => {
    const r = rebuildCycleAccountingFromOrders([baseOrder({ fee_source: null, fee_amount: null })]);
    expect(r.uncertaintyReasons.length).toBeGreaterThan(0);
    // La cantidad sí es acreditable (la fila está filled) — la incertidumbre es solo monetaria.
    expect(r.totalQuantity).toBeCloseTo(1, 8);
  });
});
