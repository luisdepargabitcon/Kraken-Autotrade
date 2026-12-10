/**
 * entradasPatch — constructores puros del cuerpo PATCH de configuraciones IDCA.
 *
 * PATCH /asset-configs reemplaza el objeto jsonb COMPLETO en servidor: estos
 * constructores conservan siempre los campos persistidos que la UI no edita
 * (incluidas claves futuras desconocidas) y solo sobrescriben los campos que
 * la UI posee. Extraídos de EntradasTab.tsx para test de regresión focalizado
 * (integración P0/R6, delta 2dc33cf).
 */

export interface LadderPatchInput {
  persisted: Record<string, any> | null | undefined;
  ladderEnabled: boolean;
  profile: string;
  sliderIntensity: number;
  depthMode: string;
  targetCoveragePct: number;
  manualLevelEnabled: boolean;
  manualMultipliers: number[];
  manualSizeDistribution: number[];
  effectiveMultipliers: number[];
}

export function buildLadderAtrpPatchBody(input: LadderPatchInput): Record<string, any> {
  const {
    persisted, ladderEnabled, profile, sliderIntensity, depthMode, targetCoveragePct,
    manualLevelEnabled, manualMultipliers, manualSizeDistribution, effectiveMultipliers,
  } = input;
  return {
    ...(persisted ?? {}),
    enabled: ladderEnabled,
    profile,
    sliderIntensity,
    depthMode,
    targetCoveragePct,
    minStepPct: persisted?.minStepPct ?? 0.5,
    allowDeepExtension: persisted?.allowDeepExtension ?? true,
    manualLevelEnabled,
    manualMultipliers: manualLevelEnabled ? manualMultipliers : persisted?.manualMultipliers,
    manualSizeDistribution: manualLevelEnabled ? manualSizeDistribution : persisted?.manualSizeDistribution,
    baseMultiplier: persisted?.baseMultiplier ?? 0.8,
    stepMultiplier: persisted?.stepMultiplier ?? 0.4,
    maxMultiplier: persisted?.maxMultiplier ?? 4.0,
    effectiveMultipliers,
    sizeDistribution: persisted?.sizeDistribution ?? [25, 25, 20, 15, 15],
    minDipPct: persisted?.minDipPct ?? 0.8,
    maxDipPct: persisted?.maxDipPct ?? 20,
    maxLevels: persisted?.maxLevels ?? 5,
    adaptiveScaling: persisted?.adaptiveScaling ?? true,
    volatilityScaling: persisted?.volatilityScaling ?? 1.0,
    rebalanceOnVwap: persisted?.rebalanceOnVwap ?? true,
  };
}

export interface TrailingBuyPatchInput {
  persisted: Record<string, any> | null | undefined;
  enabled: boolean;
  triggerLevel: number;
  trailingMode: string;
  trailingValue: number;
  maxWaitMinutes: number;
  cancelOnRecovery: boolean;
}

export function buildTrailingBuyPatchBody(input: TrailingBuyPatchInput): Record<string, any> {
  const { persisted, enabled, triggerLevel, trailingMode, trailingValue, maxWaitMinutes, cancelOnRecovery } = input;
  return {
    ...(persisted ?? {}),
    enabled,
    triggerLevel,
    trailingMode,
    trailingValue,
    maxWaitMinutes,
    cancelOnRecovery,
  };
}
