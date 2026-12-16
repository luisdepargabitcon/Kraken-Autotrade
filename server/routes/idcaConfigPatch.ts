import { z } from "zod";

export class InvalidIdcaConfigPatch extends Error {}
const block = z.record(z.unknown());
const level = z.number().finite().min(0).max(100).optional();
const entryPolicy = z.object({ enabled: z.boolean().optional(), version: z.enum(["legacy", "v2_candidate"]).optional(), reboundVariant: z.enum(["legacy", "a1a_wick_geometry", "a1b_slowing_real_fall", "a1c_combined"]).optional(), confluenceEnforcement: z.enum(["diagnostic", "enforced"]).optional() }).passthrough();
const exitPolicy = z.object({ enabled: z.boolean().optional(), version: z.enum(["legacy", "idca_exit_v4_candidate"]).optional(), smartExitEnabled: z.boolean().optional(), momentumExitEnabled: z.boolean().optional(), marketStructureExitEnabled: z.boolean().optional(), orderFlowExitEnabled: z.boolean().optional(), profitLockEnabled: z.boolean().optional(), chandelierEnabled: z.boolean().optional(), adaptiveTrailingEnabled: z.boolean().optional(), profitLockStartPct: z.number().finite().min(0).max(100).optional(), profitLockLockPct: z.number().finite().min(0).max(100).optional(), momentumLookback: z.number().int().min(3).max(50).optional(), structureLookback: z.number().int().min(5).max(120).optional() }).passthrough();
const entryUi = z.object({ entryPolicy: entryPolicy.nullable().optional(), exitPolicy: exitPolicy.nullable().optional(), entryPatienceLevel: level, reboundConfirmationLevel: level, entryQualityLevel: level, entrySizeAggressiveness: level, smartAdjustmentEnabled: z.boolean().optional() }).passthrough();
const fees = z.object({ makerFeePct: z.number().finite().nonnegative().optional(), takerFeePct: z.number().finite().nonnegative().optional(), includeEntryFeeInCostBasis: z.boolean().optional(), includeExitFeeInNetPnlEstimate: z.boolean().optional(), useRealFeesWhenAvailable: z.boolean().optional() }).passthrough();
const schemas = {
  global: z.object({ mode: z.enum(["disabled", "simulation", "live"]).optional(), entryUiJson: entryUi.nullable().optional(), executionFeesJson: fees.nullable().optional() }).passthrough(),
  asset: z.object({ cooldownMinutesBetweenBuys: z.number().int().min(1).max(1440).optional(), ladderAtrpConfigJson: block.nullable().optional(), trailingBuyLevel1ConfigJson: block.nullable().optional() }).passthrough(),
};
const fields = { global: ["entryUiJson", "executionFeesJson"], asset: ["ladderAtrpConfigJson", "trailingBuyLevel1ConfigJson"] };

function plain(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function merge(base: unknown, patch: Record<string, unknown>): Record<string, unknown> {
  const result = { ...(plain(base) ? base : {}) };
  for (const [key, value] of Object.entries(patch)) {
    if (["__proto__", "prototype", "constructor"].includes(key)) throw new InvalidIdcaConfigPatch("Invalid JSON key");
    result[key] = plain(value) ? merge(result[key], value) : value;
  }
  return result;
}
export function parseIdcaConfigPatch(body: unknown, scope: keyof typeof schemas): Record<string, unknown> {
  const parsed = schemas[scope].safeParse(body);
  if (!parsed.success) throw new InvalidIdcaConfigPatch(parsed.error.message);
  return parsed.data;
}
export function preserveIdcaJsonPatch(current: unknown, patch: Record<string, unknown>, scope: keyof typeof schemas): Record<string, unknown> {
  const result = { ...patch };
  for (const key of fields[scope]) if (plain(patch[key])) result[key] = merge(plain(current) ? current[key] : undefined, patch[key] as Record<string, unknown>);
  return result;
}
