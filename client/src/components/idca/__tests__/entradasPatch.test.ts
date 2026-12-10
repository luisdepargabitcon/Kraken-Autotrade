/**
 * Regresión PATCH EntradasTab (fix 2dc33cf, integración P0/R6):
 * PATCH /asset-configs reemplaza la columna jsonb COMPLETA en servidor.
 * El cuerpo construido por la UI debe conservar los campos persistidos no
 * editados — incluidos los desconocidos para la UI — y nunca recrear el
 * objeto con defaults que sobrescriban silenciosamente la configuración real.
 */
import { describe, it, expect } from "vitest";
import { buildLadderAtrpPatchBody, buildTrailingBuyPatchBody } from "../entradasPatch";

describe("buildLadderAtrpPatchBody — conservación de campos no editados", () => {
  const uiOwned = {
    ladderEnabled: true,
    profile: "balanced",
    sliderIntensity: 50,
    depthMode: "normal",
    targetCoveragePct: 8,
    manualLevelEnabled: false,
    manualMultipliers: [0.8, 1.2, 1.6, 2.0, 2.4],
    manualSizeDistribution: [25, 25, 20, 15, 15],
    effectiveMultipliers: [0.8, 1.2, 1.6, 2.0, 2.4],
  };

  it("conserva campos persistidos que la UI no edita", () => {
    const persisted = {
      enabled: false,
      baseMultiplier: 1.7,
      stepMultiplier: 0.9,
      maxMultiplier: 6.5,
      minDipPct: 2.5,
      maxDipPct: 33,
      maxLevels: 8,
      adaptiveScaling: false,
      volatilityScaling: 1.4,
      rebalanceOnVwap: false,
      sizeDistribution: [40, 30, 20, 10],
      minStepPct: 1.1,
      allowDeepExtension: false,
    };
    const body = buildLadderAtrpPatchBody({ persisted, ...uiOwned });
    expect(body.baseMultiplier).toBe(1.7);
    expect(body.stepMultiplier).toBe(0.9);
    expect(body.maxMultiplier).toBe(6.5);
    expect(body.minDipPct).toBe(2.5);
    expect(body.maxDipPct).toBe(33);
    expect(body.maxLevels).toBe(8);
    expect(body.adaptiveScaling).toBe(false);
    expect(body.volatilityScaling).toBe(1.4);
    expect(body.rebalanceOnVwap).toBe(false);
    expect(body.sizeDistribution).toEqual([40, 30, 20, 10]);
    expect(body.minStepPct).toBe(1.1);
    expect(body.allowDeepExtension).toBe(false);
  });

  it("conserva un campo NO CONOCIDO por la UI (clave futura)", () => {
    const persisted = { enabled: true, futureUnknownFieldX: { nested: [1, 2, 3] }, otroCampoNuevo: "valor" };
    const body = buildLadderAtrpPatchBody({ persisted, ...uiOwned });
    expect(body.futureUnknownFieldX).toEqual({ nested: [1, 2, 3] });
    expect(body.otroCampoNuevo).toBe("valor");
  });

  it("los campos que la UI posee sí se sobrescriben con el valor del borrador", () => {
    const persisted = { enabled: false, profile: "aggressive", sliderIntensity: 10, depthMode: "deep", targetCoveragePct: 20 };
    const body = buildLadderAtrpPatchBody({ persisted, ...uiOwned });
    expect(body.enabled).toBe(true);
    expect(body.profile).toBe("balanced");
    expect(body.sliderIntensity).toBe(50);
    expect(body.depthMode).toBe("normal");
    expect(body.targetCoveragePct).toBe(8);
  });

  it("manualMultipliers: edición UI solo cuando manualLevelEnabled; si no, conserva persistidos", () => {
    const persisted = { manualMultipliers: [1.5, 2.5], manualSizeDistribution: [60, 40] };
    const off = buildLadderAtrpPatchBody({ persisted, ...uiOwned, manualLevelEnabled: false });
    expect(off.manualMultipliers).toEqual([1.5, 2.5]);
    expect(off.manualSizeDistribution).toEqual([60, 40]);
    const on = buildLadderAtrpPatchBody({ persisted, ...uiOwned, manualLevelEnabled: true, manualMultipliers: [3.0], manualSizeDistribution: [100] });
    expect(on.manualMultipliers).toEqual([3.0]);
    expect(on.manualSizeDistribution).toEqual([100]);
  });

  it("sin persistido aplica defaults documentados", () => {
    const body = buildLadderAtrpPatchBody({ persisted: null, ...uiOwned });
    expect(body.baseMultiplier).toBe(0.8);
    expect(body.minStepPct).toBe(0.5);
    expect(body.sizeDistribution).toEqual([25, 25, 20, 15, 15]);
    expect(body.maxLevels).toBe(5);
  });
});

describe("buildTrailingBuyPatchBody — conservación de campos no editados", () => {
  const uiOwned = {
    enabled: true,
    triggerLevel: 2,
    trailingMode: "rebound_pct",
    trailingValue: 1.5,
    maxWaitMinutes: 120,
    cancelOnRecovery: true,
  };

  it("conserva triggerMode, minVolumeCheck, confirmWithVwap persistidos", () => {
    const persisted = { triggerMode: "atrp_fraction" as const, minVolumeCheck: true, confirmWithVwap: true };
    const body = buildTrailingBuyPatchBody({ persisted, ...uiOwned });
    expect(body.triggerMode).toBe("atrp_fraction");
    expect(body.minVolumeCheck).toBe(true);
    expect(body.confirmWithVwap).toBe(true);
  });

  it("no reintroduce triggerMode/minVolumeCheck/confirmWithVwap como defaults cuando no existen", () => {
    const body = buildTrailingBuyPatchBody({ persisted: null, ...uiOwned });
    expect("triggerMode" in body).toBe(false);
    expect("minVolumeCheck" in body).toBe(false);
    expect("confirmWithVwap" in body).toBe(false);
  });

  it("conserva claves futuras desconocidas y sobrescribe las poseídas por la UI", () => {
    const persisted = { enabled: false, triggerLevel: 99, nuevaClaveFutura: { x: 1 } };
    const body = buildTrailingBuyPatchBody({ persisted, ...uiOwned });
    expect(body.nuevaClaveFutura).toEqual({ x: 1 });
    expect(body.enabled).toBe(true);
    expect(body.triggerLevel).toBe(2);
  });
});
