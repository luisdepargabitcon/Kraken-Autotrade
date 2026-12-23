/**
 * IdcaRepository — Data access layer for the Institutional DCA module.
 * Completely isolated from the main bot's storage.
 */
import { normalizeEpochToMs } from "../marketData/epochNormalizer";
import { recordCycleObservation as recordObservation } from "./IdcaCycleTrace";
import { db } from "../../db";
import { normalizeVerifiedIds } from "./IdcaP0VerifiedEvidence";
import { verifyManualVenueEvidence, assertManualDeltaMatches, mergeManualReasons, isManualRevolutRegistration, type ManualVenueEvidence } from "./IdcaP0ManualEvidence";
import { resolveCycleAccountingCertainty, loadCanonicalAdjustments, type AccountingCertainty } from "./IdcaCanonicalAccounting";
import { assertWriterContract, assertAccountingInvariants, ACCOUNTING_WRITER_REGISTRY, type AccountingWriteOptions } from "./IdcaAccountingWriterContract";
import { eq, desc, asc, and, sql, lt, ne, inArray } from "drizzle-orm";
import { isSafeProfile } from "../../config/safeProfile";
import { ephemeralDefaults } from "../../config/ephemeralDefaults";
import {
  tradingEngineControls,
  institutionalDcaConfig,
  institutionalDcaAssetConfigs,
  institutionalDcaCycles,
  institutionalDcaOrders,
  institutionalDcaEvents,
  institutionalDcaBacktests,
  institutionalDcaSimulationWallet,
  institutionalDcaOhlcvCache,
  idcaPriceContextSnapshots,
  idcaPriceContextStatic,
  idcaVwapAnchors,
  type IdcaPriceContextSnapshotRow,
  type InsertIdcaPriceContextSnapshot,
  type IdcaPriceContextStaticRow,
  type InsertIdcaPriceContextStatic,
  type IdcaVwapAnchorRow,
  type TradingEngineControls,
  type InsertTradingEngineControls,
  type InstitutionalDcaConfigRow,
  type InsertInstitutionalDcaConfig,
  type InstitutionalDcaAssetConfigRow,
  type InsertInstitutionalDcaAssetConfig,
  type InstitutionalDcaCycle,
  type InsertInstitutionalDcaCycle,
  type InstitutionalDcaOrder,
  type InsertInstitutionalDcaOrder,
  type InstitutionalDcaEvent,
  type InsertInstitutionalDcaEvent,
  type InstitutionalDcaBacktest,
  type InsertInstitutionalDcaBacktest,
  type InstitutionalDcaSimulationWalletRow,
  type InsertInstitutionalDcaSimulationWallet,
  type InstitutionalDcaOhlcvCacheRow,
  type InsertInstitutionalDcaOhlcvCache,
} from "@shared/schema";

// ─── Trading Engine Controls ───────────────────────────────────────

export async function getTradingEngineControls(): Promise<TradingEngineControls> {
  const rows = await db.select().from(tradingEngineControls).limit(1);
  if (rows.length === 0) {
    if (isSafeProfile()) {
      console.warn('[IDCA] qa_readonly: trading_engine_controls vacío — defaults efímeros (sin INSERT/secuencias)');
      return (await ephemeralDefaults(tradingEngineControls)) as unknown as TradingEngineControls;
    }
    const [created] = await db.insert(tradingEngineControls).values({}).returning();
    return created;
  }
  return rows[0];
}

export async function updateTradingEngineControls(
  patch: Partial<Omit<InsertTradingEngineControls, "id">>
): Promise<TradingEngineControls> {
  const current = await getTradingEngineControls();
  const [updated] = await db
    .update(tradingEngineControls)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(tradingEngineControls.id, current.id))
    .returning();
  return updated;
}

// ─── IDCA Config ───────────────────────────────────────────────────

const DEFAULT_EXECUTION_FEES = {
  exchange: "revolut_x",
  makerFeePct: 0,
  takerFeePct: 0.09,
  defaultFeeMode: "taker",
  includeEntryFeeInCostBasis: true,
  includeExitFeeInNetPnlEstimate: true,
  useRealFeesWhenAvailable: true,
};

export async function getIdcaConfig(): Promise<InstitutionalDcaConfigRow> {
  const rows = await db.select().from(institutionalDcaConfig).limit(1);
  let row: InstitutionalDcaConfigRow;
  if (rows.length === 0) {
    if (isSafeProfile()) {
      console.warn('[IDCA] qa_readonly: institutional_dca_config vacío — defaults efímeros (sin INSERT/secuencias)');
      row = (await ephemeralDefaults(institutionalDcaConfig)) as unknown as InstitutionalDcaConfigRow;
    } else {
      const [created] = await db.insert(institutionalDcaConfig).values({}).returning();
      row = created;
    }
  } else {
    row = rows[0];
  }
  // Auto-inject executionFeesJson default if not set — ensures Revolut X 0.09% without manual UI action
  if (!row.executionFeesJson) {
    if (isSafeProfile()) {
      // qa_readonly: default efímero en memoria, jamás UPDATE/DDL/secuencias.
      console.warn("[IDCA_FEES] qa_readonly: executionFeesJson default efímero (sin UPDATE)");
      return { ...row, executionFeesJson: DEFAULT_EXECUTION_FEES } as InstitutionalDcaConfigRow;
    }
    await db
      .update(institutionalDcaConfig)
      .set({ executionFeesJson: DEFAULT_EXECUTION_FEES, updatedAt: new Date() })
      .where(eq(institutionalDcaConfig.id, row.id));
    row = { ...row, executionFeesJson: DEFAULT_EXECUTION_FEES };
    console.log("[IDCA_FEES] Auto-injected default executionFeesJson: exchange=revolut_x maker=0% taker=0.09% source=default");
  }
  return row;
}

export async function updateIdcaConfig(
  patch: Partial<Omit<InsertInstitutionalDcaConfig, "id" | "createdAt">>
): Promise<InstitutionalDcaConfigRow> {
  const current = await getIdcaConfig();
  const [updated] = await db
    .update(institutionalDcaConfig)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(institutionalDcaConfig.id, current.id))
    .returning();
  return updated;
}

// ─── Asset Configs ─────────────────────────────────────────────────

export async function getAssetConfigs(): Promise<InstitutionalDcaAssetConfigRow[]> {
  return db.select().from(institutionalDcaAssetConfigs);
}

export async function getAssetConfig(pair: string): Promise<InstitutionalDcaAssetConfigRow | undefined> {
  const rows = await db
    .select()
    .from(institutionalDcaAssetConfigs)
    .where(eq(institutionalDcaAssetConfigs.pair, pair))
    .limit(1);
  return rows[0];
}

export async function upsertAssetConfig(
  pair: string,
  patch: Partial<Omit<InsertInstitutionalDcaAssetConfig, "id" | "createdAt">>
): Promise<InstitutionalDcaAssetConfigRow> {
  const existing = await getAssetConfig(pair);
  if (!existing) {
    const [created] = await db
      .insert(institutionalDcaAssetConfigs)
      .values({ pair, ...patch } as InsertInstitutionalDcaAssetConfig)
      .returning();
    return created;
  }
  
  // Detectar cambio en trailingMarginPct para actualizar ciclos activos
  const trailingMarginChanged = patch.trailingMarginPct && 
    patch.trailingMarginPct !== existing.trailingMarginPct;
  
  const [updated] = await db
    .update(institutionalDcaAssetConfigs)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(institutionalDcaAssetConfigs.id, existing.id))
    .returning();
  
  // Si cambió trailingMarginPct, actualizar ciclos activos en trailing
  if (trailingMarginChanged && patch.trailingMarginPct) {
    await db
      .update(institutionalDcaCycles)
      .set({ trailingPct: patch.trailingMarginPct })
      .where(
        and(
          eq(institutionalDcaCycles.pair, pair),
          eq(institutionalDcaCycles.status, "trailing_active")
        )
      );
  }
  
  return updated;
}

// ─── Cycles ────────────────────────────────────────────────────────

export async function getActiveCycle(
  pair: string,
  mode: string
): Promise<InstitutionalDcaCycle | undefined> {
  const rows = await db
    .select()
    .from(institutionalDcaCycles)
    .where(
      and(
        eq(institutionalDcaCycles.pair, pair),
        eq(institutionalDcaCycles.mode, mode),
        eq(institutionalDcaCycles.cycleType, "main"),
        ne(institutionalDcaCycles.status, "closed")
      )
    )
    .limit(1);
  return rows[0];
}

export async function getActivePlusCycle(
  pair: string,
  mode: string,
  parentCycleId: number
): Promise<InstitutionalDcaCycle | undefined> {
  const rows = await db
    .select()
    .from(institutionalDcaCycles)
    .where(
      and(
        eq(institutionalDcaCycles.pair, pair),
        eq(institutionalDcaCycles.mode, mode),
        eq(institutionalDcaCycles.cycleType, "plus"),
        eq(institutionalDcaCycles.parentCycleId, parentCycleId),
        ne(institutionalDcaCycles.status, "closed")
      )
    )
    .limit(1);
  return rows[0];
}

export async function getClosedPlusCyclesCount(
  parentCycleId: number
): Promise<number> {
  const rows = await db
    .select()
    .from(institutionalDcaCycles)
    .where(
      and(
        eq(institutionalDcaCycles.cycleType, "plus"),
        eq(institutionalDcaCycles.parentCycleId, parentCycleId),
        eq(institutionalDcaCycles.status, "closed")
      )
    );
  return rows.length;
}

export async function getActiveRecoveryCycles(
  pair: string,
  mode: string,
  parentCycleId: number
): Promise<InstitutionalDcaCycle[]> {
  return db
    .select()
    .from(institutionalDcaCycles)
    .where(
      and(
        eq(institutionalDcaCycles.pair, pair),
        eq(institutionalDcaCycles.mode, mode),
        eq(institutionalDcaCycles.cycleType, "recovery"),
        eq(institutionalDcaCycles.parentCycleId, parentCycleId),
        ne(institutionalDcaCycles.status, "closed")
      )
    );
}

export async function getClosedRecoveryCyclesCount(
  parentCycleId: number
): Promise<number> {
  const rows = await db
    .select()
    .from(institutionalDcaCycles)
    .where(
      and(
        eq(institutionalDcaCycles.cycleType, "recovery"),
        eq(institutionalDcaCycles.parentCycleId, parentCycleId),
        eq(institutionalDcaCycles.status, "closed")
      )
    );
  return rows.length;
}

export async function getLastClosedRecoveryCycle(
  parentCycleId: number
): Promise<InstitutionalDcaCycle | null> {
  const rows = await db
    .select()
    .from(institutionalDcaCycles)
    .where(
      and(
        eq(institutionalDcaCycles.cycleType, "recovery"),
        eq(institutionalDcaCycles.parentCycleId, parentCycleId),
        eq(institutionalDcaCycles.status, "closed")
      )
    )
    .orderBy(desc(institutionalDcaCycles.closedAt))
    .limit(1);
  return rows[0] ?? null;
}

export async function getTotalPairExposureUsd(
  pair: string,
  mode: string
): Promise<number> {
  const rows = await db
    .select()
    .from(institutionalDcaCycles)
    .where(
      and(
        eq(institutionalDcaCycles.pair, pair),
        eq(institutionalDcaCycles.mode, mode),
        ne(institutionalDcaCycles.status, "closed")
      )
    );
  return rows.reduce((sum, c) => sum + parseFloat(String(c.capitalUsedUsd || "0")), 0);
}

export async function getAllActiveCyclesForPair(pair: string, mode: string): Promise<InstitutionalDcaCycle[]> {
  return db
    .select()
    .from(institutionalDcaCycles)
    .where(
      and(
        eq(institutionalDcaCycles.pair, pair),
        eq(institutionalDcaCycles.mode, mode),
        ne(institutionalDcaCycles.status, "closed")
      )
    );
}

export async function getAllActiveCycles(mode?: string): Promise<InstitutionalDcaCycle[]> {
  if (mode) {
    return db
      .select()
      .from(institutionalDcaCycles)
      .where(
        and(
          eq(institutionalDcaCycles.mode, mode),
          ne(institutionalDcaCycles.status, "closed")
        )
      );
  }
  return db
    .select()
    .from(institutionalDcaCycles)
    .where(ne(institutionalDcaCycles.status, "closed"));
}

// ─── Bot-only queries (exclude imported positions) ─────────────────
// Imported cycles are independent: they don't block autonomous entries
// and their capital doesn't count against the bot's allocated budget.

export async function getActiveBotCycle(
  pair: string,
  mode: string
): Promise<InstitutionalDcaCycle | undefined> {
  const rows = await db
    .select()
    .from(institutionalDcaCycles)
    .where(
      and(
        eq(institutionalDcaCycles.pair, pair),
        eq(institutionalDcaCycles.mode, mode),
        eq(institutionalDcaCycles.cycleType, "main"),
        eq(institutionalDcaCycles.isImported, false),
        ne(institutionalDcaCycles.status, "closed")
      )
    )
    .limit(1);
  return rows[0];
}

export async function getActiveImportedCycles(
  pair: string,
  mode: string
): Promise<InstitutionalDcaCycle[]> {
  return db
    .select()
    .from(institutionalDcaCycles)
    .where(
      and(
        eq(institutionalDcaCycles.pair, pair),
        eq(institutionalDcaCycles.mode, mode),
        eq(institutionalDcaCycles.isImported, true),
        ne(institutionalDcaCycles.status, "closed")
      )
    );
}

export async function getAllActiveBotCycles(mode: string): Promise<InstitutionalDcaCycle[]> {
  return db
    .select()
    .from(institutionalDcaCycles)
    .where(
      and(
        eq(institutionalDcaCycles.mode, mode),
        eq(institutionalDcaCycles.isImported, false),
        ne(institutionalDcaCycles.status, "closed")
      )
    );
}

export async function getAllActiveBotCyclesForPair(
  pair: string,
  mode: string
): Promise<InstitutionalDcaCycle[]> {
  return db
    .select()
    .from(institutionalDcaCycles)
    .where(
      and(
        eq(institutionalDcaCycles.pair, pair),
        eq(institutionalDcaCycles.mode, mode),
        eq(institutionalDcaCycles.isImported, false),
        ne(institutionalDcaCycles.status, "closed")
      )
    );
}

export async function getTotalBotPairExposureUsd(pair: string, mode: string): Promise<number> {
  const rows = await db
    .select()
    .from(institutionalDcaCycles)
    .where(
      and(
        eq(institutionalDcaCycles.pair, pair),
        eq(institutionalDcaCycles.mode, mode),
        eq(institutionalDcaCycles.isImported, false),
        ne(institutionalDcaCycles.status, "closed")
      )
    );
  return rows.reduce((sum, c) => sum + parseFloat(String(c.capitalUsedUsd || "0")), 0);
}

export async function hasActiveBotCycleForPair(pair: string, mode: string): Promise<boolean> {
  const rows = await db
    .select({ id: institutionalDcaCycles.id })
    .from(institutionalDcaCycles)
    .where(
      and(
        eq(institutionalDcaCycles.pair, pair),
        eq(institutionalDcaCycles.mode, mode),
        eq(institutionalDcaCycles.isImported, false),
        ne(institutionalDcaCycles.status, "closed")
      )
    )
    .limit(1);
  return rows.length > 0;
}

export async function createCycle(
  data: InsertInstitutionalDcaCycle
): Promise<InstitutionalDcaCycle> {
  const [created] = await db
    .insert(institutionalDcaCycles)
    .values(data)
    .returning();
  return created;
}

/**
 * Cycle fields that ARE the accounting state. A generic patch can never write
 * them: every caller that legitimately does so must name itself as an
 * accounting writer, so no route or helper can bypass the accounting
 * protections through this generic update (see accounting-writer-inventory).
 */
export const CYCLE_ACCOUNTING_FIELDS = new Set<string>([
  "totalQuantity", "capitalUsedUsd", "totalCostBasisUsd", "avgEntryPrice", "buyCount",
  "realizedPnlUsd", "realizedCostBasisUsd", "partialSellCount",
]);

export function assertCycleAccountingWriter(patch: Record<string, any>, accountingWriter?: string): void {
  // Kept for backwards-compatible import surface; the real enforcement is the
  // closed writer contract in updateCycle (unknown tags, out-of-contract
  // fields, forbidden modes and missing live evidence throw). This shim only
  // validates tag presence and registry membership — never use it as proof of
  // protection on its own.
  const touched = Object.keys(patch || {}).filter((k) => CYCLE_ACCOUNTING_FIELDS.has(k));
  if (!touched.length) return;
  const tag = accountingWriter?.trim() ?? "";
  if (!tag) throw new Error(`IDCA_ACCOUNTING_WRITE_REQUIRES_WRITER: ${touched.join(", ")}`);
  if (!ACCOUNTING_WRITER_REGISTRY[tag]) {
    throw new Error(`IDCA_ACCOUNTING_WRITER_NOT_AUTHORIZED: '${tag}' is not in the closed writer registry (${touched.join(", ")})`);
  }
}

/** Position and realized-P&L fields that must never be written as absolute
 * values in live mode through the generic channel (counter-audit S1). */
const CONTRACT_POSITION_PNL_FIELDS = new Set([
  "totalQuantity", "capitalUsedUsd", "totalCostBasisUsd", "avgEntryPrice", "buyCount",
  "realizedPnlUsd", "realizedCostBasisUsd", "partialSellCount",
]);

export async function updateCycle(
  id: number,
  patch: Partial<Omit<InsertInstitutionalDcaCycle, "id" | "startedAt">>,
  opts: AccountingWriteOptions & { dbInstance?: any } = {}
): Promise<InstitutionalDcaCycle> {
  const dbi = opts.dbInstance ?? db;
  const contract = assertWriterContract(patch as Record<string, any>, opts);
  if (!contract) {
    // No accounting fields touched — plain generic update.
    const [updated] = await dbi
      .update(institutionalDcaCycles)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(institutionalDcaCycles.id, id))
      .returning();
    return updated;
  }
  // Counter-audit S1: in LIVE, position/P&L accounting may ONLY be written as
  // deltas over the fresh locked row (applyBuyFillAccounting /
  // applySellFillAccounting) or by the atomic reconciler transaction — never as
  // absolute values through the generic channel, because any absolute write is
  // computed from a possibly-stale read and can overwrite fill-accounted
  // quantities. Operator corrections of imported cycles use the audited
  // updateCycleWithEditAudit channel, which does not pass through here.
  if (String(opts.mode ?? "").toLowerCase() === "live") {
    const absTouched = Object.keys(patch as Record<string, any>).filter((k) => CONTRACT_POSITION_PNL_FIELDS.has(k));
    if (absTouched.length) {
      throw new Error(`IDCA_ACCOUNTING_LIVE_ABSOLUTE_FORBIDDEN: writer '${opts.accountingWriter}' attempted an absolute live write of ${absTouched.join(", ")} — use the delta fill writers or the atomic reconciler transaction`);
    }
  }
  // Accounting write: one transaction — lock the row, enforce optimistic
  // concurrency when the caller provides the revision it read, validate the
  // invariants of the merged row, then write. Any violation rolls back.
  return dbi.transaction(async (tx: any) => {
    const [current] = await tx
      .select()
      .from(institutionalDcaCycles)
      .where(eq(institutionalDcaCycles.id, id))
      .for("update");
    if (!current) throw new Error(`Cycle ${id} not found`);
    // The declared mode must match the persisted row — a writer can never
    // apply simulation semantics to a live cycle or vice versa.
    const persistedMode = String(current.mode ?? "").toLowerCase();
    const declaredMode = String(opts.mode ?? "").toLowerCase();
    if (persistedMode && declaredMode && persistedMode !== declaredMode) {
      throw new Error(`IDCA_ACCOUNTING_MODE_MISMATCH: writer '${opts.accountingWriter}' declared '${declaredMode}' but cycle #${id} persists '${persistedMode}'`);
    }
    if (opts.expectedUpdatedAt != null) {
      const expected = new Date(opts.expectedUpdatedAt).getTime();
      if (!Number.isFinite(expected) || expected !== new Date(current.updatedAt).getTime()) {
        throw new Error(`IDCA_ACCOUNTING_REVISION_CONFLICT: cycle #${id} changed since the caller read it (${opts.accountingWriter})`);
      }
    }
    const merged: Record<string, any> = { ...current, ...(patch as Record<string, any>) };
    assertAccountingInvariants(merged, String(opts.accountingWriter));
    // Strictly increasing revision even within the same millisecond.
    const nextUpdatedAt = new Date(Math.max(Date.now(), new Date(current.updatedAt).getTime() + 1));
    const [updated] = await tx
      .update(institutionalDcaCycles)
      .set({ ...(patch as Record<string, any>), updatedAt: nextUpdatedAt })
      .where(eq(institutionalDcaCycles.id, id))
      .returning();
    return updated;
  });
}

/**
 * Contraauditoría 7521061075 B3 — guard por fill COMPARTIDO por todos los
 * escritores unificados: mismo ámbito (fill_ids_json en institutional_dca_orders)
 * y mismos locks consultivos en orden ordenado que el escritor atómico y phantom
 * recovery. Dos writers concurrentes que reclaman el mismo fill se serializan
 * en el lock; el segundo ve la fila committed y falla cerrado.
 */
async function assertFillIdsUniqueInRepoTx(tx: any, fillIds: string[], context: string): Promise<void> {
  const ids = [...new Set((fillIds ?? []).map((x) => String(x ?? "").trim()).filter(Boolean))];
  for (const fid of [...ids].sort()) {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${"idca_fill:" + fid}))`);
  }
  for (const fid of ids) {
    const hit = (await tx.execute(sql`SELECT id, cycle_id FROM institutional_dca_orders WHERE fill_ids_json IS NOT NULL AND jsonb_exists(fill_ids_json::jsonb, ${fid}) LIMIT 1`)).rows?.[0];
    if (hit) throw new Error(`IDCA_FILL_ID_SCOPE_CONFLICT: fill '${fid}' already accounted in order ${hit.id} cycle ${hit.cycle_id} (${context})`);
  }
}

/** Normaliza los ids exactos del delta. La EXIGENCIA se aplica dentro de la
 * transacción sobre el modo EFECTIVO (el persistido en la fila bloqueada), no
 * sobre un opts omitible: un caller no puede declarar simulation sobre un ciclo
 * live ni omitir la identidad de sus fills. */
function normalizeDeltaFillIds(opts: { fillIds?: string[] }): string[] {
  return [...new Set((opts.fillIds ?? []).map((x) => String(x ?? "").trim()).filter(Boolean))];
}
function assertLiveFillIdentity(effectiveLive: boolean, ids: string[], writer: string): void {
  if (effectiveLive && ids.length === 0) {
    throw new Error(`IDCA_FILL_IDENTITY_REQUIRED: live writer '${writer}' without exact per-fill ids of the delta — identity missing means accounting NOT confirmed`);
  }
}

/**
 * Buy-fill accounting write as a DELTA inside one locked transaction.
 *
 * Counter-audit subsanación: a live operational branch must never recompute
 * or overwrite fill-accounted quantities. Position/cost increments commute,
 * so the merged row is computed from the FRESH locked row plus the fill delta
 * — an intervening atomic fill (partial exit, reconciler recovery) can never
 * be overwritten or double-counted, because the delta applies on top of
 * whatever the row already accounts. avgEntryPrice uses the canonical
 * definition (capital/quantity), coherent with IdcardCanonicalAccounting and
 * the atomic writer. Invariants are validated before persisting; any
 * violation rolls the whole transaction back.
 */
export async function applyBuyFillAccounting(
  id: number,
  patch: Partial<Omit<InsertInstitutionalDcaCycle, "id" | "startedAt">>,
  fill: { qtyDelta: number; costUsdDelta: number; buyCountDelta: number },
  opts: AccountingWriteOptions & { dbInstance?: any; orderData?: Record<string, any>; consumedFillCheck?: "strict" | "external" } = {}
): Promise<{ cycle: InstitutionalDcaCycle; order: InstitutionalDcaOrder | null; replayed: boolean }> {
  const dbi = opts.dbInstance ?? db;
  // The five accounting fields are recomputed inside the transaction from the
  // fresh row plus the delta — the contract is validated against that write
  // set whether or not the caller's strategy patch already contains them.
  const writeSet = { totalQuantity: "0", capitalUsedUsd: "0", totalCostBasisUsd: "0", avgEntryPrice: "0", buyCount: 0, ...(patch as Record<string, any>) };
  assertWriterContract(writeSet, opts);
  if (!(fill.qtyDelta > 0) || !(fill.costUsdDelta > 0) || !Number.isFinite(fill.qtyDelta) || !Number.isFinite(fill.costUsdDelta)) {
    throw new Error(`IDCA_ACCOUNTING_INVALID_FILL_DELTA: qty=${fill.qtyDelta} cost=${fill.costUsdDelta}`);
  }
  // Counter-audit S1: the durable identity of a consumed fill is its evidence
  // key (venue exchangeOrderId in live). Identity is verified, not merely
  // non-empty: in live mode it must match the order row being recorded.
  const evidenceKey = opts.evidence != null ? String(opts.evidence).trim() : "";
  const isLiveWriter = String(opts.mode ?? "").toLowerCase() === "live";
  if (isLiveWriter) {
    if (!evidenceKey) throw new Error(`IDCA_ACCOUNTING_EVIDENCE_REQUIRED: live fill without durable venue evidence (${opts.accountingWriter})`);
    if (opts.orderData && opts.orderData.exchangeOrderId != null && String(opts.orderData.exchangeOrderId).trim() !== evidenceKey) {
      throw new Error(`IDCA_ACCOUNTING_EVIDENCE_MISMATCH: evidence '${evidenceKey}' does not match order '${opts.orderData.exchangeOrderId}' (${opts.accountingWriter})`);
    }
    // Contraauditoría 7521061075 B3: la fila de orden es OBLIGATORIA en live —
    // contabilidad sin evidencia durable de orden jamás queda confirmada.
    if (!opts.orderData) throw new Error(`IDCA_ORDER_ROW_REQUIRED_LIVE: live writer '${opts.accountingWriter}' must insert its order row atomically`);
  }
  const deltaFillIds = normalizeDeltaFillIds(opts);
  return dbi.transaction(async (tx: any) => {
    const [current] = await tx
      .select()
      .from(institutionalDcaCycles)
      .where(eq(institutionalDcaCycles.id, id))
      .for("update");
    if (!current) throw new Error(`Cycle ${id} not found`);
    const persistedMode = String(current.mode ?? "").toLowerCase();
    const declaredMode = String(opts.mode ?? "").toLowerCase();
    if (persistedMode && declaredMode && persistedMode !== declaredMode) {
      throw new Error(`IDCA_ACCOUNTING_MODE_MISMATCH: writer '${opts.accountingWriter}' declared '${declaredMode}' but cycle #${id} persists '${persistedMode}'`);
    }
    // B3: la identidad por fill se exige sobre el modo EFECTIVO persistido.
    assertLiveFillIdentity(persistedMode === "live", deltaFillIds, String(opts.accountingWriter));
    if (opts.expectedUpdatedAt != null) {
      const expected = new Date(opts.expectedUpdatedAt).getTime();
      if (!Number.isFinite(expected) || expected !== new Date(current.updatedAt).getTime()) {
        throw new Error(`IDCA_ACCOUNTING_REVISION_CONFLICT: cycle #${id} changed since the caller read it (${opts.accountingWriter})`);
      }
    }
    // ── Durable consumed-fill idempotency ─────────────────────────────────
    // The fill key is unique per execution. Replay of the SAME fill (identical
    // quantity) is a no-op — never double-counted, never re-inserted. The same
    // key with a DIFFERENT quantity is contradictory evidence: fail closed,
    // never silently drop or merge. A fill key already accounted in ANOTHER
    // cycle is a scope violation (phantom/double-link protection) and is
    // rejected regardless of quantity.
    // consumedFillCheck "external": the caller (live reconciler) already
    // guarantees increment-level idempotency through cumulative executedQuantity
    // accounting — partial fills of the same venue order legitimately repeat the
    // key with growing cumulative amounts, so strict replay detection would
    // false-positive. The cross-cycle scope conflict check still applies: a fill
    // key accounted in ANOTHER cycle is never valid in any semantics.
    const strictFillCheck = opts.consumedFillCheck !== "external";
    if (evidenceKey) {
      const crossRows = await tx
        .select({ cycleId: institutionalDcaOrders.cycleId })
        .from(institutionalDcaOrders)
        .where(and(eq(institutionalDcaOrders.exchangeOrderId, evidenceKey), ne(institutionalDcaOrders.cycleId, id)));
      if (crossRows.length > 0) {
        throw new Error(`IDCA_FILL_SCOPE_CONFLICT: fill '${evidenceKey}' already accounted in cycle #${crossRows[0].cycleId} — cannot link to cycle #${id}`);
      }
      const sameRows = await tx
        .select()
        .from(institutionalDcaOrders)
        .where(and(eq(institutionalDcaOrders.cycleId, id), eq(institutionalDcaOrders.exchangeOrderId, evidenceKey), eq(institutionalDcaOrders.side, "buy")));
      const priorBuy = strictFillCheck ? sameRows[0] : undefined;
      if (priorBuy) {
        const priorQty = Number((priorBuy as any).netBaseQty ?? priorBuy.quantity ?? 0);
        const tol = Math.max(1e-8, Math.abs(fill.qtyDelta) * 1e-6);
        // Contraauditoría 7531516197: el replay BUY NO se verifica solo por
        // cantidad — coste e identidad de fills deben coincidir exactamente o
        // la evidencia es contradictoria y falla cerrado.
        const priorCost = Number((priorBuy as any).netValueUsd ?? (priorBuy as any).grossValueUsd ?? 0);
        const tolCost = Math.max(1e-6, Math.abs(fill.costUsdDelta) * 1e-6);
        let priorIds: string[] = [];
        try { priorIds = JSON.parse(String((priorBuy as any).fillIdsJson ?? (priorBuy as any).fill_ids_json ?? "[]")); } catch { priorIds = []; }
        const replayIds = [...deltaFillIds].sort();
        const exactIds = JSON.stringify([...priorIds].sort()) === JSON.stringify(replayIds);
        if (Math.abs(priorQty - fill.qtyDelta) <= tol && Math.abs(priorCost - fill.costUsdDelta) <= tolCost && exactIds) {
          // Idempotent replay: the fill was fully consumed by the original
          // transaction (delta + order row + strategy patch). Return the row
          // unchanged — nothing is summed twice and nothing is lost.
          return { cycle: current, order: priorBuy, replayed: true };
        }
        if (Math.abs(priorQty - fill.qtyDelta) <= tol && Math.abs(priorCost - fill.costUsdDelta) <= tolCost && !exactIds) {
          throw new Error(`IDCA_FILL_CONFLICT: fill '${evidenceKey}' replayed with same amounts but different fill identity (recorded [${priorIds}], replay [${replayIds}]) — manual reconciliation required`);
        }
        throw new Error(`IDCA_FILL_CONFLICT: fill '${evidenceKey}' replayed with contradictory quantity/cost (recorded qty ${priorQty} cost ${priorCost}, replay qty ${fill.qtyDelta} cost ${fill.costUsdDelta}) — manual reconciliation required`);
      }
    }
    const qty = Number(current.totalQuantity ?? 0) + fill.qtyDelta;
    const capital = Number(current.capitalUsedUsd ?? 0) + fill.costUsdDelta;
    const costBasis = Number((current as any).totalCostBasisUsd ?? current.capitalUsedUsd ?? 0) + fill.costUsdDelta;
    const buyCount = Number(current.buyCount ?? 0) + fill.buyCountDelta;
    const avg = qty > 1e-8 ? capital / qty : 0;
    const merged: Record<string, any> = {
      ...(patch as Record<string, any>),
      totalQuantity: qty.toFixed(8),
      capitalUsedUsd: capital.toFixed(2),
      totalCostBasisUsd: costBasis.toFixed(2),
      avgEntryPrice: avg.toFixed(8),
      buyCount,
    };
    assertAccountingInvariants({ ...current, ...merged }, String(opts.accountingWriter));
    const nextUpdatedAt = new Date(Math.max(Date.now(), new Date(current.updatedAt).getTime() + 1));
    const [updated] = await tx
      .update(institutionalDcaCycles)
      .set({ ...merged, updatedAt: nextUpdatedAt })
      .where(eq(institutionalDcaCycles.id, id))
      .returning();
    // Unified write: the fill's order row is inserted inside the SAME
    // transaction as the cycle delta — a crash can never leave accounting
    // applied without its durable fill evidence nor evidence without
    // accounting. On replay neither write repeats.
    let insertedOrder: InstitutionalDcaOrder | null = null;
    if (opts.orderData) {
      // B3: unicidad durable por fill individual — los ids EXACTOS de este delta
      // se reclaman bajo los mismos locks consultivos que atomic/phantom.
      if (deltaFillIds.length > 0) await assertFillIdsUniqueInRepoTx(tx, deltaFillIds, `applyBuyFillAccounting ${opts.accountingWriter}`);
      // Writer provenance is stamped by the repository itself — no caller can
      // insert a unified accounting row without durable provenance.
      const rows = await tx.insert(institutionalDcaOrders).values({ ...opts.orderData, accountingWriter: opts.accountingWriter, ...(deltaFillIds.length > 0 ? { fillIdsJson: JSON.stringify(deltaFillIds) } : {}) } as any).returning();
      insertedOrder = rows[0] ?? null;
    }
    return { cycle: updated, order: insertedOrder, replayed: false };
  });
}

/**
 * Sell-fill accounting write as a DELTA inside one locked transaction.
 *
 * Counter-audit subsanación S1: symmetric to applyBuyFillAccounting. The
 * subtraction applies on the FRESH locked row — an intervening fill (partial
 * exit, reconciler recovery, terminal close) can never be overwritten or
 * double-subtracted. Cost basis is removed proportionally by the caller's
 * delta; realized P&L accumulates atomically in the same transaction. A
 * terminal close zeroes the position. Consumed-fill idempotency is strict,
 * identical to the buy path: same evidence key + same qty = no-op replay;
 * contradictory qty = fail-closed conflict; key in another cycle = scope
 * conflict. The sell's order row can be inserted inside the same transaction
 * via orderData — crash-consistency for exits.
 */
export async function applySellFillAccounting(
  id: number,
  patch: Partial<Omit<InsertInstitutionalDcaCycle, "id" | "startedAt">>,
  sell: {
    qtyDelta: number;                 // positive: quantity actually sold (venue evidence)
    netProceedsUsd: number;           // net quote proceeds actually received (venue evidence)
    partialSellCountDelta: number;    // 1 for non-terminal partial sells, 0 otherwise
  },
  opts: AccountingWriteOptions & { dbInstance?: any; orderData?: Record<string, any>; consumedFillCheck?: "strict" | "external" } = {}
): Promise<{ cycle: InstitutionalDcaCycle; order: InstitutionalDcaOrder | null; replayed: boolean; computed?: { quantitySold: number; costBasisSold: number; realizedPnlDelta: number; closed: boolean; remainingQty: number } }> {
  const dbi = opts.dbInstance ?? db;
  const writeSet = { totalQuantity: "0", capitalUsedUsd: "0", realizedPnlUsd: "0", realizedCostBasisUsd: "0", ...(patch as Record<string, any>) };
  assertWriterContract(writeSet, opts);
  if ("totalCostBasisUsd" in (patch as Record<string, any>)) {
    throw new Error("IDCA_ACCOUNTING_COST_BASIS_WRITE_FORBIDDEN: totalCostBasisUsd is cumulative acquisition cost — sells never write it");
  }
  if (!(sell.qtyDelta > 0) || !Number.isFinite(sell.qtyDelta) || !Number.isFinite(sell.netProceedsUsd)) {
    throw new Error(`IDCA_ACCOUNTING_INVALID_SELL_DELTA: qty=${sell.qtyDelta} netProceeds=${sell.netProceedsUsd}`);
  }
  const evidenceKey = opts.evidence != null ? String(opts.evidence).trim() : "";
  const isLiveWriter = String(opts.mode ?? "").toLowerCase() === "live";
  if (isLiveWriter) {
    if (!evidenceKey) throw new Error(`IDCA_ACCOUNTING_EVIDENCE_REQUIRED: live sell without durable venue evidence (${opts.accountingWriter})`);
    if (opts.orderData && opts.orderData.exchangeOrderId != null && String(opts.orderData.exchangeOrderId).trim() !== evidenceKey) {
      throw new Error(`IDCA_ACCOUNTING_EVIDENCE_MISMATCH: evidence '${evidenceKey}' does not match order '${opts.orderData.exchangeOrderId}' (${opts.accountingWriter})`);
    }
    if (!opts.orderData) throw new Error(`IDCA_ORDER_ROW_REQUIRED_LIVE: live writer '${opts.accountingWriter}' must insert its order row atomically`);
  }
  const deltaFillIds = normalizeDeltaFillIds(opts);
  return dbi.transaction(async (tx: any) => {
    const [current] = await tx
      .select()
      .from(institutionalDcaCycles)
      .where(eq(institutionalDcaCycles.id, id))
      .for("update");
    if (!current) throw new Error(`Cycle ${id} not found`);
    const persistedMode = String(current.mode ?? "").toLowerCase();
    const declaredMode = String(opts.mode ?? "").toLowerCase();
    if (persistedMode && declaredMode && persistedMode !== declaredMode) {
      throw new Error(`IDCA_ACCOUNTING_MODE_MISMATCH: writer '${opts.accountingWriter}' declared '${declaredMode}' but cycle #${id} persists '${persistedMode}'`);
    }
    assertLiveFillIdentity(persistedMode === "live", deltaFillIds, String(opts.accountingWriter));
    if (opts.expectedUpdatedAt != null) {
      const expected = new Date(opts.expectedUpdatedAt).getTime();
      if (!Number.isFinite(expected) || expected !== new Date(current.updatedAt).getTime()) {
        throw new Error(`IDCA_ACCOUNTING_REVISION_CONFLICT: cycle #${id} changed since the caller read it (${opts.accountingWriter})`);
      }
    }
    const strictFillCheck = opts.consumedFillCheck !== "external";
    if (evidenceKey) {
      const crossRows = await tx
        .select({ cycleId: institutionalDcaOrders.cycleId })
        .from(institutionalDcaOrders)
        .where(and(eq(institutionalDcaOrders.exchangeOrderId, evidenceKey), ne(institutionalDcaOrders.cycleId, id)));
      if (crossRows.length > 0) {
        throw new Error(`IDCA_FILL_SCOPE_CONFLICT: fill '${evidenceKey}' already accounted in cycle #${crossRows[0].cycleId} — cannot link to cycle #${id}`);
      }
      const sameRows = await tx
        .select()
        .from(institutionalDcaOrders)
        .where(and(eq(institutionalDcaOrders.cycleId, id), eq(institutionalDcaOrders.exchangeOrderId, evidenceKey), eq(institutionalDcaOrders.side, "sell")));
      const priorSell = strictFillCheck ? sameRows[0] : undefined;
      if (priorSell) {
        const priorQty = Number(priorSell.quantity ?? 0);
        const tol = Math.max(1e-8, Math.abs(sell.qtyDelta) * 1e-6);
        if (Math.abs(priorQty - sell.qtyDelta) <= tol) {
          // B3: un replay idéntico en cantidad pero con NET PROCEEDS divergentes
          // es evidencia contradictoria, no un replay. Igualmente si los ids de
          // fill aportados no coinciden con los reclamados durablemente.
          const priorNet = Number((priorSell as any).netValueUsd ?? (priorSell as any).net_value_usd ?? NaN);
          if (Number.isFinite(priorNet) && sell.qtyDelta > 1e-12) {
            const priorProceedsRatio = priorNet / priorQty;
            const replayProceedsRatio = sell.netProceedsUsd / sell.qtyDelta;
            if (Math.abs(priorProceedsRatio - replayProceedsRatio) > Math.max(0.011, Math.abs(priorProceedsRatio) * 1e-4)) {
              throw new Error(`IDCA_FILL_CONFLICT: fill '${evidenceKey}' replayed with contradictory net proceeds (recorded ${priorNet}, replay implies ${(replayProceedsRatio * priorQty).toFixed(2)}) — manual reconciliation required`);
            }
          }
          const priorFillIds: string[] = (() => { try { return JSON.parse(String((priorSell as any).fillIdsJson ?? (priorSell as any).fill_ids_json ?? "[]")); } catch { return []; } })();
          if (persistedMode === "live" && (!Number.isFinite(priorNet) || !Array.isArray(priorFillIds) || !priorFillIds.length ||
              JSON.stringify([...deltaFillIds].sort()) !== JSON.stringify([...priorFillIds].sort()))) {
            throw new Error(`IDCA_FILL_CONFLICT: fill '${evidenceKey}' replayed with different fill ids (recorded ${priorFillIds.join(",")}, replay ${deltaFillIds.join(",")}) — manual reconciliation required`);
          }
          return { cycle: current, order: priorSell, replayed: true };
        }
        throw new Error(`IDCA_FILL_CONFLICT: fill '${evidenceKey}' replayed with contradictory quantity (recorded ${priorQty}, replay ${sell.qtyDelta}) — manual reconciliation required`);
      }
    }
    // Counter-audit S3 (orden integral): the proportional cost of a sell is
    // computed HERE over the fresh locked row — never trusted from the
    // caller's possibly-stale read. Matches the canonical engine exactly:
    //   costSold = capital * ratio, ratio = min(1, soldQty/oldQty) (1 when the
    //   remainder is dust). totalCostBasisUsd is cumulative acquisition cost:
    //   it NEVER decreases on a sell and is NEVER zeroed on close. A close
    //   order deletes only quantities actually sold — the row zeroes only when
    //   the remainder is dust (<= eps), never because a flag says so.
    const SELL_CLOSE_EPSILON = 1e-8;
    const oldQty = Number(current.totalQuantity ?? 0);
    const oldCapital = Number(current.capitalUsedUsd ?? 0);
    if (!(oldQty > SELL_CLOSE_EPSILON)) {
      throw new Error(`IDCA_SELL_WITHOUT_INVENTORY: fill evidence sells ${sell.qtyDelta} but cycle #${id} holds ${oldQty} — contradictory evidence, manual reconciliation required`);
    }
    const excessTol = Math.max(1e-8, oldQty * 1e-8);
    if (sell.qtyDelta - oldQty > excessTol) {
      throw new Error(`IDCA_SELL_EXCEEDS_INVENTORY: fill evidence sells ${sell.qtyDelta} but cycle #${id} holds ${oldQty} — refusing to delete quantities never sold`);
    }
    const soldQty = Math.min(sell.qtyDelta, oldQty);
    const remaining = Math.max(0, oldQty - soldQty);
    const closed = remaining <= SELL_CLOSE_EPSILON;
    const ratio = closed ? 1 : soldQty / oldQty;
    const costSold = oldCapital * ratio;
    const qty = closed ? 0 : remaining;
    const capital = closed ? 0 : Math.max(0, oldCapital - costSold);
    const realizedPnlDelta = sell.netProceedsUsd - costSold;
    const realizedPnl = Number((current as any).realizedPnlUsd ?? 0) + realizedPnlDelta;
    const realizedCostBasis = Number((current as any).realizedCostBasisUsd ?? 0) + costSold;
    const partialSellCount = Number((current as any).partialSellCount ?? 0) + sell.partialSellCountDelta;
    const merged: Record<string, any> = {
      ...(patch as Record<string, any>),
      totalQuantity: qty.toFixed(8),
      capitalUsedUsd: capital.toFixed(2),
      realizedPnlUsd: realizedPnl.toFixed(2),
      realizedCostBasisUsd: realizedCostBasis.toFixed(2),
      partialSellCount,
    };
    if (qty > 1e-8 && capital > 0.011) {
      merged.avgEntryPrice = (capital / qty).toFixed(8);
    } else if (closed) {
      // Fully derecognized position: no residual average price.
      merged.avgEntryPrice = "0";
    }
    assertAccountingInvariants({ ...current, ...merged }, String(opts.accountingWriter));
    const nextUpdatedAt = new Date(Math.max(Date.now(), new Date(current.updatedAt).getTime() + 1));
    const [updated] = await tx
      .update(institutionalDcaCycles)
      .set({ ...merged, updatedAt: nextUpdatedAt })
      .where(eq(institutionalDcaCycles.id, id))
      .returning();
    let insertedOrder: InstitutionalDcaOrder | null = null;
    if (opts.orderData) {
      if (deltaFillIds.length > 0) await assertFillIdsUniqueInRepoTx(tx, deltaFillIds, `applySellFillAccounting ${opts.accountingWriter}`);
      // Writer provenance is stamped by the repository itself — no caller can
      // insert a unified accounting row without durable provenance.
      const rows = await tx.insert(institutionalDcaOrders).values({ ...opts.orderData, accountingWriter: opts.accountingWriter, ...(deltaFillIds.length > 0 ? { fillIdsJson: JSON.stringify(deltaFillIds) } : {}) } as any).returning();
      insertedOrder = rows[0] ?? null;
    }
    return { cycle: updated, order: insertedOrder, replayed: false, computed: { quantitySold: soldQty, costBasisSold: costSold, realizedPnlDelta, closed, remainingQty: qty } };
  });
}

/** Observations are estimates of open-position P&L, not exchange fills or final net P&L.
 * One UPSERT compares under PostgreSQL's row lock, so concurrent ticks cannot lose an extreme.
 * An old cycle starts being observed only after migration 098 is installed. */
export async function recordCycleObservation(cycleId: number, price: number, quantity: number, costBasisUsd: number): Promise<void> {
  await recordObservation(db, cycleId, price, quantity, costBasisUsd);
}

export async function getCycleById(id: number): Promise<InstitutionalDcaCycle | undefined> {
  const rows = await db
    .select()
    .from(institutionalDcaCycles)
    .where(eq(institutionalDcaCycles.id, id))
    .limit(1);
  return rows[0];
}

export async function getCycles(options: {
  mode?: string;
  pair?: string;
  status?: string;
  limit?: number;
  offset?: number;
}): Promise<InstitutionalDcaCycle[]> {
  let query = db.select().from(institutionalDcaCycles);
  const conditions = [];
  if (options.mode) conditions.push(eq(institutionalDcaCycles.mode, options.mode));
  if (options.pair) conditions.push(eq(institutionalDcaCycles.pair, options.pair));
  if (options.status === "active") {
    // "active" filter = all non-closed statuses (active, tp_armed, trailing_active, waiting_entry, idle, paused, blocked)
    conditions.push(ne(institutionalDcaCycles.status, "closed"));
  } else if (options.status) {
    conditions.push(eq(institutionalDcaCycles.status, options.status));
  }
  if (conditions.length > 0) query = query.where(and(...conditions)) as any;
  query = query.orderBy(desc(institutionalDcaCycles.startedAt)) as any;
  if (options.limit) query = query.limit(options.limit) as any;
  if (options.offset) query = (query as any).offset(options.offset);
  return query;
}

/**
 * Elimina un ciclo manual/importado de forma segura.
 * Reglas:
 *  - Solo ciclos con is_imported=true O source_type='manual'
 *  - Si tiene órdenes SELL ejecutadas post-importación → soft delete (archived)
 *  - Si no tiene actividad post-importación → hard delete (ciclo + órdenes + eventos)
 *
 * @returns { deleted: boolean; archived: boolean; reason: string; ordersDeleted: number; eventsDeleted: number }
 */
export async function deleteManualCycle(cycleId: number): Promise<{
  deleted: boolean;
  archived: boolean;
  reason: string;
  ordersDeleted: number;
  eventsDeleted: number;
  cycle: InstitutionalDcaCycle | null;
}> {
  // 1. Fetch the cycle
  const [cycle] = await db
    .select()
    .from(institutionalDcaCycles)
    .where(eq(institutionalDcaCycles.id, cycleId))
    .limit(1);

  if (!cycle) {
    return { deleted: false, archived: false, reason: 'CYCLE_NOT_FOUND', ordersDeleted: 0, eventsDeleted: 0, cycle: null };
  }

  // 2. Verify it's a manual/imported cycle
  const isManual = cycle.isImported === true || cycle.sourceType === 'manual';
  if (!isManual) {
    return { deleted: false, archived: false, reason: 'NOT_MANUAL_CYCLE', ordersDeleted: 0, eventsDeleted: 0, cycle };
  }

  // 3. Check for post-import sell orders (real activity generated by the system)
  const orders = await db
    .select()
    .from(institutionalDcaOrders)
    .where(eq(institutionalDcaOrders.cycleId, cycleId));

  const postImportSells = orders.filter(o => {
    if (o.side !== 'sell') return false;
    // If the cycle was imported, any sell order is post-import activity
    // Unless it was part of the import itself (check importNotes or timing)
    const importedAt = cycle.importedAt ? new Date(cycle.importedAt).getTime() : 0;
    const orderTime = o.executedAt ? new Date(o.executedAt).getTime() : 0;
    // If order was created after import, it's system-generated
    return importedAt > 0 && orderTime > importedAt;
  });

  if (postImportSells.length > 0) {
    // Soft delete: archive the cycle instead of hard deleting
    await db
      .update(institutionalDcaCycles)
      .set({
        status: 'archived',
        closeReason: 'manual_archived_by_user',
        closedAt: new Date(),
      })
      .where(eq(institutionalDcaCycles.id, cycleId));

    return {
      deleted: false,
      archived: true,
      reason: 'ARCHIVED_HAS_POST_IMPORT_ACTIVITY',
      ordersDeleted: 0,
      eventsDeleted: 0,
      cycle,
    };
  }

  // 4. Safe to hard delete — no post-import activity
  // Delete events first (FK dependency)
  const deletedEvents = await db
    .delete(institutionalDcaEvents)
    .where(eq(institutionalDcaEvents.cycleId, cycleId))
    .returning();

  // Delete orders
  const deletedOrders = await db
    .delete(institutionalDcaOrders)
    .where(eq(institutionalDcaOrders.cycleId, cycleId))
    .returning();

  // Delete the cycle itself
  await db
    .delete(institutionalDcaCycles)
    .where(eq(institutionalDcaCycles.id, cycleId));

  return {
    deleted: true,
    archived: false,
    reason: 'HARD_DELETED',
    ordersDeleted: deletedOrders.length,
    eventsDeleted: deletedEvents.length,
    cycle,
  };
}

/**
 * Elimina cualquier ciclo de forma forzada (hard delete).
 * Borra ciclo + órdenes + eventos asociados.
 * Funciona para ciclos de cualquier modo (simulation, live) y tipo.
 */
export async function deleteCycleForce(cycleId: number): Promise<{
  deleted: boolean;
  reason: string;
  ordersDeleted: number;
  eventsDeleted: number;
  cycle: InstitutionalDcaCycle | null;
}> {
  const [cycle] = await db
    .select()
    .from(institutionalDcaCycles)
    .where(eq(institutionalDcaCycles.id, cycleId))
    .limit(1);

  if (!cycle) {
    return { deleted: false, reason: 'CYCLE_NOT_FOUND', ordersDeleted: 0, eventsDeleted: 0, cycle: null };
  }

  // Delete events first (FK dependency)
  const deletedEvents = await db
    .delete(institutionalDcaEvents)
    .where(eq(institutionalDcaEvents.cycleId, cycleId))
    .returning();

  // Delete orders
  const deletedOrders = await db
    .delete(institutionalDcaOrders)
    .where(eq(institutionalDcaOrders.cycleId, cycleId))
    .returning();

  // Delete the cycle itself
  await db
    .delete(institutionalDcaCycles)
    .where(eq(institutionalDcaCycles.id, cycleId));

  return {
    deleted: true,
    reason: 'HARD_DELETED',
    ordersDeleted: deletedOrders.length,
    eventsDeleted: deletedEvents.length,
    cycle,
  };
}

export async function closeCyclesBulk(
  mode: string,
  reason: string,
  currentPrices: Record<string, number>
): Promise<number> {
  const activeCycles = await getAllActiveCycles(mode);
  let closed = 0;
  for (const cycle of activeCycles) {
    const price = currentPrices[cycle.pair] || 0;
    await updateCycle(cycle.id, {
      status: "closed",
      closeReason: reason,
      currentPrice: price.toFixed(8),
      closedAt: new Date(),
    });
    closed++;
  }
  return closed;
}

// ─── Orders ────────────────────────────────────────────────────────

/** A manual registration is evidence of an operator assertion, not a venue
 * fill. Preserve it atomically, without changing held quantity, cost or PnL. */
export async function recordUnverifiedManualBuy(
  cycleId: number, data: InsertInstitutionalDcaOrder, registrationId: string,
  expectedUpdatedAt: Date | string | null, dbInstance: any = db,
): Promise<{cycle: InstitutionalDcaCycle; order: InstitutionalDcaOrder; event: InstitutionalDcaEvent}> {
  return dbInstance.transaction(async (tx: any) => {
    const [cycle] = await tx.select().from(institutionalDcaCycles).where(eq(institutionalDcaCycles.id,cycleId)).for("update");
    if (!cycle || cycle.mode !== "live" || cycle.status === "closed" || cycle.pair !== data.pair) {
      throw new Error("IDCA_MANUAL_REGISTRATION_SCOPE_INVALID");
    }
    if (expectedUpdatedAt != null && new Date(expectedUpdatedAt).getTime() !== new Date(cycle.updatedAt).getTime()) {
      throw new Error("IDCA_ACCOUNTING_REVISION_CONFLICT");
    }
    const previous = (await tx.execute(sql`SELECT id FROM institutional_dca_orders
      WHERE cycle_id=${cycleId} AND raw_exchange_response_json::jsonb->>'registrationId'=${registrationId}`)).rows ?? [];
    if (previous.length) throw new Error("IDCA_MANUAL_REGISTRATION_DUPLICATE");
    if (data.exchangeOrderId) {
      const byExternal = (await tx.execute(sql`SELECT id FROM institutional_dca_orders WHERE cycle_id=${cycleId} AND exchange_order_id=${data.exchangeOrderId}`)).rows ?? [];
      if (byExternal.length) throw new Error("IDCA_MANUAL_REGISTRATION_DUPLICATE");
    }
    const [order] = await tx.insert(institutionalDcaOrders).values({
      ...data, cycleId, mode:"live", executionStatus:"execution_unknown_pending_reconciliation",
      executedQuantity:null, executedUsd:null, grossBaseQty:null, netBaseQty:null,
      fillIdsJson:null, accountingWriter:null,
      rawExchangeResponseJson:{...((data as any).rawExchangeResponseJson ?? {}),registrationId,evidenceKind:"manual_registration_unverified"},
    } as any).returning();
    const [updated] = await tx.update(institutionalDcaCycles).set({
      reconciliationStatus:"accounting_uncertain",
      reconciliationBlockedReason:mergeManualReasons(cycle.reconciliationBlockedReason,cycle.reconciliationStatus,`manual_registration_unverified:${order.id}`),
      ...((data as any).rawExchangeResponseJson?.continueAutomaticManagement === false ? {isManualCycle:true,managedBy:"manual"} : {}),
      updatedAt:new Date(Math.max(Date.now(),new Date(cycle.updatedAt).getTime()+1)),
    } as any).where(eq(institutionalDcaCycles.id,cycleId)).returning();
    const [event] = await tx.insert(institutionalDcaEvents).values({
      cycleId,pair:cycle.pair,mode:"live",eventType:"manual_buy_pending_verification",severity:"warning",
      message:"Registro manual pendiente de verificación del exchange; no modifica posición ni coste.",
      payloadJson:{orderId:order.id,registrationId},
    } as any).returning();
    return {cycle:updated,order,event};
  });
}

/**
 * TANGO certificación final — promoción de un registro manual pendiente tras
 * verificación venue REAL. La promoción:
 *  - exige ids de fill auténticos del venue (jamás identidades sintéticas ni
 *    prefijo manualreg:), reclamados en el mismo ámbito compartido de locks que
 *    el resto de escritores unificados — duplicación imposible;
 *  - actualiza la MISMA fila de orden pendiente (nunca inserta una segunda);
 *  - aplica el delta contable verificado exactamente una vez; un replay con los
 *    mismos ids es no-op, con ids distintos es conflicto explícito;
 *  - solo limpia la incertidumbre del ciclo si era exclusivamente de este registro.
 */
export async function promoteVerifiedManualBuy(
  cycleId: number,
  orderId: number,
  verification: {
    fillIds: string[];
    grossQty: number;
    netQty: number;
    grossUsd: number;
    costUsd: number;
    feesUsd: number;
    avgPrice: number;
    exchangeOrderId: string;
    venueEvidence?: ManualVenueEvidence;
    feeAsset?: string;
    feeAmount?: number;
  },
  opts: { accountingWriter?: string; dbInstance?: any } = {},
): Promise<{ promoted: boolean; replayed: boolean; cycle: InstitutionalDcaCycle; order: InstitutionalDcaOrder }> {
  const dbi = opts.dbInstance ?? db;
  const writer = opts.accountingWriter ?? "IdcaManualBuyVerification";
  if (verification.fillIds?.some(fid=>typeof fid==="string" && fid.startsWith("manualreg:")))
    throw new Error("IDCA_FILL_IDENTITY_SYNTHETIC: registration identity is not venue evidence");
  const ids=normalizeVerifiedIds(verification.fillIds);
  if(!verification.venueEvidence) throw new Error("IDCA_MANUAL_ORDER_EVIDENCE_INCOMPLETE");
  return dbi.transaction(async (tx: any) => {
    const [current] = await tx.select().from(institutionalDcaCycles).where(eq(institutionalDcaCycles.id, cycleId)).for("update");
    if (!current || String(current.mode).toLowerCase() !== "live" || current.status === "closed") throw new Error("IDCA_MANUAL_REGISTRATION_SCOPE_INVALID");
    const orow = (await tx.execute(sql`SELECT * FROM institutional_dca_orders WHERE id=${orderId} FOR UPDATE`)).rows?.[0];
    if (!orow || Number(orow.cycle_id) !== cycleId || orow.mode!=="live" || orow.pair!==current.pair ||
        orow.side!=="buy" || orow.order_type!=="manual_buy" || !verification.exchangeOrderId ||
        orow.exchange_order_id!==verification.exchangeOrderId) throw new Error("IDCA_MANUAL_REGISTRATION_SCOPE_INVALID");
    const response = typeof orow.raw_exchange_response_json === "string" ? JSON.parse(orow.raw_exchange_response_json) : (orow.raw_exchange_response_json ?? {});
    if(!isManualRevolutRegistration(response.exchange)) throw new Error("IDCA_MANUAL_REGISTRATION_EXCHANGE_UNVERIFIED");
    const declared = orow.execution_status==="filled" ? response.originalRegistration?.quantity : orow.quantity;
    const verified=verifyManualVenueEvidence(current.pair,verification.exchangeOrderId,declared,verification.venueEvidence!);
    assertManualDeltaMatches(verified,verification);
    // Replay must match the immutable evidence and persisted amounts.
    const priorIds = orow.fill_ids_json ? JSON.parse(orow.fill_ids_json) : [];
    if (orow.execution_status === "filled" && priorIds.length > 0) {
      const sameSet = priorIds.length === ids.length && priorIds.every((x: string) => ids.includes(x));
      const exactAmounts = [
        [orow.quantity,verified.grossQty],[orow.executed_quantity,verified.grossQty],
        [orow.gross_base_qty,verified.grossQty],[orow.net_base_qty,verified.netQty],
        [orow.gross_value_usd,verified.grossUsd],[orow.net_value_usd,verified.costUsd],
        [orow.executed_usd,verified.costUsd],[orow.fees_usd,verified.feesUsd],
        [orow.price,verified.avgPrice],[orow.avg_fill_price,verified.avgPrice],
      ].every(([a,b])=>a!=null && Number(a).toFixed(8)===Number(b).toFixed(8));
      if (sameSet && exactAmounts && response.evidenceKind==="venue_verified_manual_buy") {
        return { promoted: false, replayed: true, cycle: current, order: orow as any };
      }
      throw new Error("IDCA_FILL_CONFLICT: manual order already promoted with a different fill id set");
    }
    if (orow.execution_status !== "execution_unknown_pending_reconciliation") {
      throw new Error("IDCA_MANUAL_REGISTRATION_NOT_PENDING");
    }
    if (String(response.evidenceKind ?? "") !== "manual_registration_unverified" && String(response.evidenceKind ?? "") !== "venue_verifiable_registration") {
      throw new Error("IDCA_MANUAL_REGISTRATION_NOT_PENDING");
    }
    // Reclama los fills auténticos en el ámbito compartido — conflicto = otro writer los tiene.
    await assertFillIdsUniqueInRepoTx(tx, ids, writer);
    // Delta contable verificado sobre la fila fresca bloqueada — misma aritmética
    // que el writer de compras unificado.
    const qty = Number(current.totalQuantity ?? 0) + verification.netQty;
    const capital = Number(current.capitalUsedUsd ?? 0) + verification.costUsd;
    const costBasis = Number((current as any).totalCostBasisUsd ?? current.capitalUsedUsd ?? 0) + verification.costUsd;
    const avg = qty > 1e-8 ? capital / qty : 0;
    const buyCount = Number(current.buyCount ?? 0) + 1;
    const ownReason=`manual_registration_unverified:${orderId}`;
    const oldReasons=String(current.reconciliationBlockedReason ?? "").split("; ").filter(Boolean);
    const remainingReasons=oldReasons.filter(r=>r!==ownReason);
    const patch: Record<string, any> = {
      totalQuantity: qty.toFixed(8),
      capitalUsedUsd: capital.toFixed(8),
      totalCostBasisUsd: costBasis.toFixed(8),
      avgEntryPrice: avg.toFixed(8),
      buyCount,
      lastBuyAt: new Date(),
      updatedAt: new Date(),
      ...(response.continueAutomaticManagement===false?{isManualCycle:true,managedBy:"manual"}:{}),
    };
    // Preserve the established manual-buy management contract.
    const tpPct=Number(current.tpTargetPct??0),nextPct=Number(current.nextBuyLevelPct??0);
    if(tpPct>0)patch.tpTargetPrice=(avg*(1+tpPct/100)).toFixed(8);
    if(nextPct>0)patch.nextBuyPrice=(avg*(1-nextPct/100)).toFixed(8);
    const merged = { ...current, ...patch };
    assertAccountingInvariants(merged, writer);
    // La fila promovida refleja EXACTAMENTE la evidencia venue verificada — la
    // misma verdad que el delta aplicado al ciclo — bajo la semántica canónica:
    // position=net_base_qty, cost=net_value_usd (gross+fees quote), quantity/executed
    // son la cantidad bruta ejecutada de la orden (terminal: total == delta).
    // El registro original declarado por el usuario se preserva íntegro en la
    // auditoría (raw_exchange_response_json.originalRegistration) — jamás se pierde.
    const originalRegistration = {
      quantity: orow.quantity ?? null,
      price: orow.price ?? null,
      grossValueUsd: orow.gross_value_usd ?? null,
      feesUsd: orow.fees_usd ?? null,
      netValueUsd: orow.net_value_usd ?? null,
      exchangeOrderId: orow.exchange_order_id ?? null,
      declaredAt: orow.executed_at ?? null,
    };
    await tx.execute(sql`UPDATE institutional_dca_orders SET
      execution_status='filled',
      quantity=${verification.grossQty.toFixed(8)},
      price=${verification.avgPrice.toFixed(8)},
      gross_value_usd=${verification.grossUsd.toFixed(8)},
      net_value_usd=${verification.costUsd.toFixed(8)},
      executed_quantity=${verification.grossQty.toFixed(8)},
      executed_usd=${verification.costUsd.toFixed(8)},
      gross_base_qty=${verification.grossQty.toFixed(8)},
      net_base_qty=${verification.netQty.toFixed(8)},
      fees_usd=${verification.feesUsd.toFixed(8)},
      fee_source='exchange_api',
      fee_asset=NULL,
      fee_amount=NULL,
      avg_fill_price=${verification.avgPrice.toFixed(8)},
      fill_ids_json=${JSON.stringify(ids)},
      accounting_writer=${writer},
      raw_exchange_response_json=${JSON.stringify({ ...response, evidenceKind: "venue_verified_manual_buy", verifiedAt: new Date().toISOString(), originalRegistration, verifiedEvidence: { fillIds: ids, grossQty: verification.grossQty, netQty: verification.netQty, grossUsd: verification.grossUsd, costUsd: verification.costUsd, feesUsd: verification.feesUsd, avgPrice: verification.avgPrice, venueEvidence: {order:verification.venueEvidence!.order, fills:verification.venueEvidence!.fills.filter(f=>f?.order_id===verification.exchangeOrderId)} } })}
      WHERE id=${orderId}`);
    const allOrders=(await tx.execute(sql`SELECT * FROM institutional_dca_orders WHERE cycle_id=${cycleId} ORDER BY executed_at,id`)).rows??[];
    const adjustments=await loadCanonicalAdjustments(tx,cycleId);
    // Remove only resolved manual markers. A previously derived execution
    // pending marker for this exact row is also owned by this registration.
    const retained=remainingReasons.filter(r=>r!==`execution_pending_evidence:${orderId}:execution_unknown_pending_reconciliation`);
    const candidate={...current,...patch,reconciliationBlockedReason:retained.join("; ")||null,
      reconciliationStatus:oldReasons.includes(ownReason)&&!retained.length?"reconciled":current.reconciliationStatus};
    const certainty=resolveCycleAccountingCertainty(candidate,allOrders,adjustments);
    const reasons=[...new Set([...retained,...certainty.reasons])];
    if(reasons.length){
      patch.reconciliationStatus="accounting_uncertain";patch.reconciliationBlockedReason=reasons.join("; ");
    }else if(oldReasons.includes(ownReason)){
      patch.reconciliationStatus="reconciled";patch.reconciliationBlockedReason=null;
    }
    const [updated] = await tx.update(institutionalDcaCycles).set(patch as any).where(eq(institutionalDcaCycles.id, cycleId)).returning();
    await tx.insert(institutionalDcaEvents).values({
      cycleId, pair: current.pair, mode: "live", eventType: "manual_buy_verified", severity: "info",
      message: "Registro manual verificado contra evidencia venue auténtica y aplicado exactamente una vez.",
      payloadJson: { orderId, fillIds: ids, exchangeOrderId: verification.exchangeOrderId },
    } as any);
    const finalOrder = (await tx.execute(sql`SELECT * FROM institutional_dca_orders WHERE id=${orderId}`)).rows?.[0];
    return { promoted: true, replayed: false, cycle: updated, order: finalOrder as any };
  });
}

/** Reserve a child cycle before any venue submission. Same-parent
 * concurrent provisional requests serialize and reuse the durable owner. */
export async function reserveProvisionalChildCycle(data: InsertInstitutionalDcaCycle): Promise<{cycle:InstitutionalDcaCycle;created:boolean}> {
  if (data.mode !== "live" || data.status !== "provisional" || !data.parentCycleId || !["plus","recovery"].includes(String(data.cycleType))) throw new Error("IDCA_PROVISIONAL_SCOPE_INVALID");
  return db.transaction(async(tx:any)=>{
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${"idca_child_provisional:"+data.parentCycleId+":"+data.cycleType}))`);
    const [existing]=await tx.select().from(institutionalDcaCycles).where(and(
      eq(institutionalDcaCycles.parentCycleId,data.parentCycleId!),
      eq(institutionalDcaCycles.cycleType,data.cycleType!),
      eq(institutionalDcaCycles.mode,"live"),
      eq(institutionalDcaCycles.status,"provisional")
    )).limit(1);
    if(existing)return {cycle:existing,created:false};
    const [cycle]=await tx.insert(institutionalDcaCycles).values(data).returning();
    return {cycle,created:true};
  });
}
export async function createOrder(
  data: InsertInstitutionalDcaOrder
): Promise<InstitutionalDcaOrder> {
  const [created] = await db
    .insert(institutionalDcaOrders)
    .values(data)
    .returning();
  return created;
}

/**
 * B3 (contraauditoría 7521061075): creación ATÓMICA de ciclo inicial + orden de
 * fill en UNA sola transacción. Los caminos de entrada inicial plus/recovery
 * escribían ciclo y orden en dos transacciones separadas sin identidad por fill:
 * una interrupción intermedia dejaba un ciclo live cuya evidencia inicial no
 * reclamaba fills en el ámbito compartido, y un replay podía recontabilizarlos.
 * Aquí ambas filas se insertan dentro del mismo tx tras reclamar los fills bajo
 * los mismos locks consultivos que el resto de escritores unificados.
 */
export async function createCycleWithInitialFill(
  cycleData: InsertInstitutionalDcaCycle,
  orderData: Omit<InsertInstitutionalDcaOrder, "cycleId">,
  opts: { fillIds: string[]; accountingWriter: string },
): Promise<{ cycle: InstitutionalDcaCycle; order: InstitutionalDcaOrder }> {
  const ids = [...new Set((opts.fillIds ?? []).map((x) => String(x ?? "").trim()).filter(Boolean))];
  const isLive = String(cycleData.mode ?? "").toLowerCase() === "live";
  if (isLive && ids.length === 0) {
    throw new Error(`IDCA_FILL_IDENTITY_REQUIRED: live initial fill writer '${opts.accountingWriter}' without exact per-fill ids — identity missing means accounting NOT confirmed`);
  }
  return db.transaction(async (tx: any) => {
    if (ids.length > 0) await assertFillIdsUniqueInRepoTx(tx, ids, `createCycleWithInitialFill ${opts.accountingWriter}`);
    const [cycle] = await tx.insert(institutionalDcaCycles).values(cycleData as any).returning();
    const [order] = await tx.insert(institutionalDcaOrders).values({
      ...orderData,
      cycleId: cycle.id,
      accountingWriter: opts.accountingWriter,
      ...(ids.length > 0 ? { fillIdsJson: JSON.stringify(ids) } : {}),
    } as any).returning();
    return { cycle, order };
  });
}

export async function getOrdersByCycle(cycleId: number): Promise<InstitutionalDcaOrder[]> {
  return db
    .select()
    .from(institutionalDcaOrders)
    .where(eq(institutionalDcaOrders.cycleId, cycleId))
    .orderBy(desc(institutionalDcaOrders.executedAt));
}

export async function getOrderHistory(options: {
  mode?: string;
  pair?: string;
  limit?: number;
  offset?: number;
}): Promise<InstitutionalDcaOrder[]> {
  let query = db.select().from(institutionalDcaOrders);
  const conditions = [];
  if (options.mode) conditions.push(eq(institutionalDcaOrders.mode, options.mode));
  if (options.pair) conditions.push(eq(institutionalDcaOrders.pair, options.pair));
  if (conditions.length > 0) query = query.where(and(...conditions)) as any;
  query = query.orderBy(desc(institutionalDcaOrders.executedAt)) as any;
  if (options.limit) query = query.limit(options.limit) as any;
  if (options.offset) query = (query as any).offset(options.offset);
  return query;
}

// ─── Events ────────────────────────────────────────────────────────

export async function createEvent(
  data: InsertInstitutionalDcaEvent
): Promise<InstitutionalDcaEvent> {
  const [created] = await db
    .insert(institutionalDcaEvents)
    .values(data)
    .returning();
  return created;
}

export async function getEvents(options: {
  cycleId?: number;
  eventType?: string;
  mode?: string;
  pair?: string;
  severity?: string;
  dateFrom?: Date;
  dateTo?: Date;
  limit?: number;
  offset?: number;
  orderBy?: 'createdAt' | 'severity';
  orderDirection?: 'asc' | 'desc';
}): Promise<InstitutionalDcaEvent[]> {
  let query = db.select().from(institutionalDcaEvents);
  const conditions = [];
  
  if (options.cycleId) conditions.push(eq(institutionalDcaEvents.cycleId, options.cycleId));
  if (options.eventType) conditions.push(eq(institutionalDcaEvents.eventType, options.eventType));
  if (options.mode) conditions.push(eq(institutionalDcaEvents.mode, options.mode));
  if (options.pair) conditions.push(eq(institutionalDcaEvents.pair, options.pair));
  if (options.severity === 'no-debug') conditions.push(ne(institutionalDcaEvents.severity, 'debug'));
  else if (options.severity) conditions.push(eq(institutionalDcaEvents.severity, options.severity));
  if (options.dateFrom) conditions.push(sql`${institutionalDcaEvents.createdAt} >= ${options.dateFrom}`);
  if (options.dateTo) conditions.push(sql`${institutionalDcaEvents.createdAt} <= ${options.dateTo}`);
  
  if (conditions.length > 0) query = query.where(and(...conditions)) as any;
  
  // Ordenación flexible
  const orderField = options.orderBy === 'severity' ? institutionalDcaEvents.severity : institutionalDcaEvents.createdAt;
  const orderDir = options.orderDirection === 'asc' ? asc : desc;
  query = query.orderBy(orderDir(orderField)) as any;
  
  if (options.limit) query = query.limit(options.limit) as any;
  if (options.offset) query = (query as any).offset(options.offset);
  
  return query;
}

export async function getEventsCount(options: Omit<Parameters<typeof getEvents>[0], 'limit' | 'offset' | 'orderBy' | 'orderDirection'>): Promise<number> {
  let query = db.select({ count: sql<number>`count(*)` }).from(institutionalDcaEvents);
  const conditions = [];
  
  if (options.cycleId) conditions.push(eq(institutionalDcaEvents.cycleId, options.cycleId));
  if (options.eventType) conditions.push(eq(institutionalDcaEvents.eventType, options.eventType));
  if (options.mode) conditions.push(eq(institutionalDcaEvents.mode, options.mode));
  if (options.pair) conditions.push(eq(institutionalDcaEvents.pair, options.pair));
  if (options.severity === 'no-debug') conditions.push(ne(institutionalDcaEvents.severity, 'debug'));
  else if (options.severity) conditions.push(eq(institutionalDcaEvents.severity, options.severity));
  if (options.dateFrom) conditions.push(sql`${institutionalDcaEvents.createdAt} >= ${options.dateFrom}`);
  if (options.dateTo) conditions.push(sql`${institutionalDcaEvents.createdAt} <= ${options.dateTo}`);
  
  if (conditions.length > 0) query = query.where(and(...conditions)) as any;
  
  const result = await query;
  return Number(result[0]?.count) || 0;
}

// ─── Exit protection checkpoint (P4 contract A) ─────────────────────────────
// Durable protective-floor state for the IDCA candidate exit policy. Stored as
// a signal checkpoint event (same retention class as entry_signal_checkpoint —
// never purged). NOT accounting: no orders, fills, wallet or ledger writes.

export async function getLatestExitProtectionCheckpoint(
  cycleId: number,
  pair?: string,
  mode?: string,
): Promise<
  { floor: number; economicKey: string; configFingerprint: string; recordedAt?: string } | undefined
> {
  const [row] = await db
    .select()
    .from(institutionalDcaEvents)
    .where(and(
      eq(institutionalDcaEvents.cycleId, cycleId),
      eq(institutionalDcaEvents.eventType, 'exit_protection_checkpoint'),
      pair ? eq(institutionalDcaEvents.pair, pair) : undefined,
      mode ? eq(institutionalDcaEvents.mode, mode) : undefined,
    ))
    .orderBy(desc(institutionalDcaEvents.createdAt), desc(institutionalDcaEvents.id))
    .limit(1);
  const p = (row?.payloadJson ?? {}) as Record<string, unknown>;
  const floor = Number(p.floor);
  if (!row || !Number.isFinite(floor) || floor <= 0) return undefined;
  return {
    floor,
    economicKey: String(p.economicKey ?? ""),
    configFingerprint: String(p.configFingerprint ?? ""),
    recordedAt: row.createdAt ? new Date(row.createdAt).toISOString() : undefined,
  };
}

/**
 * Monotonic durable floor write (TANGO P4/P5 contract A): concurrent
 * connections serialize on the advisory lock keyed by cycle+economic state;
 * a LOWER floor can never become the latest checkpoint for the same economic
 * state and config. A skipped write is reported, never silent.
 */
export async function recordExitProtectionCheckpoint(data: {
  cycleId: number;
  pair: string;
  mode: string;
  floor: number;
  economicKey: string;
  configFingerprint: string;
  dominant?: string;
}): Promise<{ created: boolean; event?: InstitutionalDcaEvent; reason?: string }> {
  if (!Number.isFinite(data.floor) || data.floor <= 0) return { created: false, reason: "invalid_floor" };
  return db.transaction(async (tx: any) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`idca_exit_cp:${data.cycleId}:${data.economicKey}`}))`);
    const latest = await tx.execute(sql`SELECT payload_json->>'floor' AS floor FROM institutional_dca_events WHERE cycle_id = ${data.cycleId} AND pair = ${data.pair} AND mode = ${data.mode} AND event_type = 'exit_protection_checkpoint' AND payload_json->>'economicKey' = ${data.economicKey} AND payload_json->>'configFingerprint' = ${data.configFingerprint} ORDER BY id DESC LIMIT 1`);
    const latestFloor = Number(latest.rows[0]?.floor);
    if (latest.rows.length > 0 && Number.isFinite(latestFloor) && latestFloor >= data.floor) {
      return { created: false, reason: "superseded_by_equal_or_higher_floor" };
    }
    const [created] = await tx
      .insert(institutionalDcaEvents)
      .values({
        cycleId: data.cycleId,
        pair: data.pair,
        mode: data.mode,
        eventType: 'exit_protection_checkpoint',
        severity: 'debug',
        message: `IDCA candidate protection floor ${data.floor} (${data.dominant ?? 'unknown'})`,
        payloadJson: {
          floor: data.floor,
          economicKey: data.economicKey,
          configFingerprint: data.configFingerprint,
          dominant: data.dominant,
        },
      })
      .returning();
    return { created: true, event: created };
  });
}

export async function purgeOldEvents(retentionDays: number, batchSize: number = 500): Promise<number> {
  const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);
  let totalDeleted = 0;

  // Borrado por lotes via subquery de IDs para evitar locks largos
  while (true) {
    const toDelete = await db
      .select({ id: institutionalDcaEvents.id })
      .from(institutionalDcaEvents)
      .where(and(lt(institutionalDcaEvents.createdAt, cutoff), sql`${institutionalDcaEvents.eventType} <> 'entry_signal_checkpoint' AND ${institutionalDcaEvents.eventType} <> 'exit_protection_checkpoint'`))
      .limit(batchSize);

    if (toDelete.length === 0) break;

    const ids = toDelete.map(r => r.id);
    const result = await db
      .delete(institutionalDcaEvents)
      .where(inArray(institutionalDcaEvents.id, ids));

    const deletedCount = (result as any).rowCount || ids.length;
    totalDeleted += deletedCount;

    if (toDelete.length < batchSize) break;
  }

  return totalDeleted;
}

// ─── Backtests ─────────────────────────────────────────────────────

export async function createBacktest(
  data: InsertInstitutionalDcaBacktest
): Promise<InstitutionalDcaBacktest> {
  const [created] = await db
    .insert(institutionalDcaBacktests)
    .values(data)
    .returning();
  return created;
}

export async function getBacktests(limit = 20): Promise<InstitutionalDcaBacktest[]> {
  return db
    .select()
    .from(institutionalDcaBacktests)
    .orderBy(desc(institutionalDcaBacktests.createdAt))
    .limit(limit);
}

// ─── Simulation Wallet ─────────────────────────────────────────────

export async function getSimulationWallet(): Promise<InstitutionalDcaSimulationWalletRow> {
  const rows = await db.select().from(institutionalDcaSimulationWallet).limit(1);
  if (rows.length === 0) {
    if (isSafeProfile()) {
      // Perfil solo-lectura: fila efímera desde los defaults del esquema —
      // jamás INSERT bajo el rol RO (orden 7995319023 §1, mismo patrón que
      // getIdcaConfig/getTradingEngineControls).
      return (await ephemeralDefaults(institutionalDcaSimulationWallet)) as unknown as InstitutionalDcaSimulationWalletRow;
    }
    const [created] = await db
      .insert(institutionalDcaSimulationWallet)
      .values({})
      .returning();
    return created;
  }
  return rows[0];
}

export async function updateSimulationWallet(
  patch: Partial<Omit<InsertInstitutionalDcaSimulationWallet, "id">>
): Promise<InstitutionalDcaSimulationWalletRow> {
  const current = await getSimulationWallet();
  const [updated] = await db
    .update(institutionalDcaSimulationWallet)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(institutionalDcaSimulationWallet.id, current.id))
    .returning();
  return updated;
}

export async function resetSimulation(
  initialBalance?: number
): Promise<{ wallet: InstitutionalDcaSimulationWalletRow; cyclesClosed: number; ordersDeleted: number; eventsDeleted: number }> {
  const config = await getIdcaConfig();
  const balance = initialBalance || parseFloat(String(config.simulationInitialBalanceUsd));

  // 1. Get all simulation cycles to count and delete their orders/events
  const simulationCycles = await getAllActiveCycles('simulation');
  const simulationClosedCycles = await getCycles({ mode: 'simulation', status: 'closed', limit: 10000 });
  const allSimulationCycleIds = [
    ...simulationCycles.map(c => c.id),
    ...simulationClosedCycles.map(c => c.id)
  ];

  // 2. Delete all orders for simulation cycles
  let ordersDeleted = 0;
  for (const cycleId of allSimulationCycleIds) {
    const deletedOrders = await db
      .delete(institutionalDcaOrders)
      .where(eq(institutionalDcaOrders.cycleId, cycleId))
      .returning();
    ordersDeleted += deletedOrders.length;
  }

  // 3. Delete all events for simulation mode
  const deletedEvents = await db
    .delete(institutionalDcaEvents)
    .where(eq(institutionalDcaEvents.mode, 'simulation'))
    .returning();
  const eventsDeleted = deletedEvents.length;

  // 4. Delete all simulation cycles (both active and closed)
  await db
    .delete(institutionalDcaCycles)
    .where(eq(institutionalDcaCycles.mode, 'simulation'));

  // 5. Reset wallet
  const wallet = await updateSimulationWallet({
    initialBalanceUsd: balance.toFixed(2),
    availableBalanceUsd: balance.toFixed(2),
    usedBalanceUsd: "0",
    realizedPnlUsd: "0",
    unrealizedPnlUsd: "0",
    totalEquityUsd: balance.toFixed(2),
    totalCyclesSimulated: 0,
    totalOrdersSimulated: 0,
    lastResetAt: new Date(),
  });

  return {
    wallet,
    cyclesClosed: allSimulationCycleIds.length,
    ordersDeleted,
    eventsDeleted
  };
}

// ─── Order Deletion ────────────────────────────────────────────────

export async function deleteOrder(orderId: number): Promise<boolean> {
  const result = await db
    .delete(institutionalDcaOrders)
    .where(eq(institutionalDcaOrders.id, orderId))
    .returning();
  return result.length > 0;
}

export async function deleteOrdersByCycle(cycleId: number): Promise<number> {
  const result = await db
    .delete(institutionalDcaOrders)
    .where(eq(institutionalDcaOrders.cycleId, cycleId))
    .returning();
  return result.length;
}

export async function deleteAllOrders(mode?: string): Promise<number> {
  if (mode) {
    const result = await db
      .delete(institutionalDcaOrders)
      .where(eq(institutionalDcaOrders.mode, mode))
      .returning();
    return result.length;
  }
  const result = await db
    .delete(institutionalDcaOrders)
    .returning();
  return result.length;
}

// ─── OHLCV Cache ───────────────────────────────────────────────────

export async function upsertOhlcv(
  data: InsertInstitutionalDcaOhlcvCache
): Promise<void> {
  const rawTs = data.ts instanceof Date ? data.ts.getTime() : data.ts;
  const normalized = normalizeEpochToMs(rawTs, { nowMs: Date.now() });
  if (!normalized.ok) {
    console.warn(`[IDCA][OHLCV] rejecting invalid cache timestamp pair=${data.pair} timeframe=${data.timeframe} reason=${normalized.reason}`);
    return;
  }
  data = { ...data, ts: new Date(normalized.ms) };
  await db
    .insert(institutionalDcaOhlcvCache)
    .values(data)
    .onConflictDoUpdate({
      target: [
        institutionalDcaOhlcvCache.pair,
        institutionalDcaOhlcvCache.timeframe,
        institutionalDcaOhlcvCache.ts,
      ],
      set: {
        open: data.open,
        high: data.high,
        low: data.low,
        close: data.close,
        volume: data.volume,
      },
    });
}

export async function getOhlcvRange(
  pair: string,
  timeframe: string,
  from: Date,
  to: Date
): Promise<InstitutionalDcaOhlcvCacheRow[]> {
  const rows = await db
    .select()
    .from(institutionalDcaOhlcvCache)
    .where(
      and(
        eq(institutionalDcaOhlcvCache.pair, pair),
        eq(institutionalDcaOhlcvCache.timeframe, timeframe),
        sql`${institutionalDcaOhlcvCache.ts} >= ${from}`,
        sql`${institutionalDcaOhlcvCache.ts} <= ${to}`
      )
    )
    .orderBy(institutionalDcaOhlcvCache.ts);
  const nowMs = Date.now();
  return rows.filter(row => normalizeEpochToMs(row.ts instanceof Date ? row.ts.getTime() : row.ts, { nowMs }).ok);
}

// ─── Import Position ──────────────────────────────────────────────

export async function hasActiveCycleForPair(pair: string, mode: string): Promise<boolean> {
  const rows = await db
    .select({ id: institutionalDcaCycles.id })
    .from(institutionalDcaCycles)
    .where(
      and(
        eq(institutionalDcaCycles.pair, pair),
        eq(institutionalDcaCycles.mode, mode),
        ne(institutionalDcaCycles.status, "closed")
      )
    )
    .limit(1);
  return rows.length > 0;
}

export async function getImportableStatus(mode: string): Promise<Record<string, { canImport: boolean; hasActiveCycle: boolean; reason?: string }>> {
  const result: Record<string, { canImport: boolean; hasActiveCycle: boolean; reason?: string }> = {};
  const allowedPairs = ["BTC/USD", "ETH/USD"];
  for (const pair of allowedPairs) {
    const hasActive = await hasActiveCycleForPair(pair, mode);
    if (hasActive) {
      result[pair] = {
        canImport: true,
        hasActiveCycle: true,
        reason: `Ya existe otro ciclo activo de ${pair} en IDCA. Si importas como CICLO MANUAL, convivirán ambos.`,
      };
    } else {
      result[pair] = { canImport: true, hasActiveCycle: false };
    }
  }
  return result;
}

export async function createImportedCycle(
  data: InsertInstitutionalDcaCycle
): Promise<InstitutionalDcaCycle> {
  const [created] = await db
    .insert(institutionalDcaCycles)
    .values(data)
    .returning();
  return created;
}

// ─── Summary helpers ───────────────────────────────────────────────

export async function getModuleSummary(mode: string) {
  const config = await getIdcaConfig();
  const activeCycles = await getAllActiveCycles(mode);
  const wallet = mode === "simulation" ? await getSimulationWallet() : null;

  let totalCapitalUsed = 0;
  let totalUnrealizedPnl = 0;
  let totalRealizedPnl = 0;
  let trailingCount = 0;
  let buysToday = 0;
  let sellsToday = 0;
  const todayStart = new Date();
  todayStart.setHours(0, 0, 0, 0);

  const uncertainCycleIds: number[] = [];
  for (const cycle of activeCycles) {
    // All recorded exposure remains reserved; never free uncertain capital.
    totalCapitalUsed += parseFloat(String(cycle.capitalUsedUsd || "0"));
    const certainty = await getCycleAccountingCertainty(cycle);
    if (certainty.status === "confirmed") {
      totalUnrealizedPnl += parseFloat(String(cycle.unrealizedPnlUsd || "0"));
      totalRealizedPnl += parseFloat(String(cycle.realizedPnlUsd || "0"));
    } else uncertainCycleIds.push(cycle.id);
    if (cycle.status === "trailing_active") trailingCount++;
  }

  // Count today's orders
  const todayOrders = await db
    .select()
    .from(institutionalDcaOrders)
    .where(
      and(
        eq(institutionalDcaOrders.mode, mode),
        sql`${institutionalDcaOrders.executedAt} >= ${todayStart}`
      )
    );
  for (const o of todayOrders) {
    if (o.side === "buy") buysToday++;
    else sellsToday++;
  }

  const allocatedCapital = parseFloat(String(config.allocatedCapitalUsd));

  return {
    mode: config.mode,
    allocatedCapitalUsd: allocatedCapital,
    capitalUsedUsd: totalCapitalUsed,
    capitalFreeUsd: allocatedCapital - totalCapitalUsed,
    realizedPnlUsd: totalRealizedPnl,
    unrealizedPnlUsd: totalUnrealizedPnl,
    activeCyclesCount: activeCycles.length,
    accountingCertainty: uncertainCycleIds.length ? "partial" : "confirmed",
    uncertainCycleIds,
    trailingActiveCount: trailingCount,
    buysToday,
    sellsToday,
    smartModeEnabled: config.smartModeEnabled,
    simulationWallet: wallet,
    cycles: activeCycles,
  };
}

// ─── Edit Imported Cycle ───────────────────────────────────────────

export async function detectPostImportActivity(
  cycle: InstitutionalDcaCycle
): Promise<import("./IdcaTypes").PostImportActivityCheck> {
  const cycleId = cycle.id;
  const importedAt = cycle.importedAt ? new Date(cycle.importedAt).getTime() : 0;
  const buyCount = cycle.buyCount || 1;

  // Get all orders for this cycle
  const orders = await db
    .select()
    .from(institutionalDcaOrders)
    .where(eq(institutionalDcaOrders.cycleId, cycleId));

  // Count post-import sell orders
  const postImportSells = orders.filter(o => {
    if (o.side !== 'sell') return false;
    const orderTime = o.executedAt ? new Date(o.executedAt).getTime() : 0;
    return importedAt > 0 && orderTime > importedAt;
  });

  // Count safety buys (buyCount > 1 indicates automatic activity)
  const safetyBuys = Math.max(0, buyCount - 1);

  // Determine case
  const hasActivity = buyCount > 1 || postImportSells.length > 0;
  const caseType: "A_no_activity" | "B_with_activity" = hasActivity ? "B_with_activity" : "A_no_activity";

  const warnings: string[] = [];
  if (buyCount > 1) {
    warnings.push(`El ciclo tiene ${safetyBuys} compra(s) de seguridad automática(s) ejecutada(s).`);
  }
  if (postImportSells.length > 0) {
    warnings.push(`El ciclo tiene ${postImportSells.length} venta(s) ejecutada(s) post-importación.`);
  }
  if (cycle.status === 'trailing_active' || cycle.status === 'tp_armed') {
    warnings.push(`El ciclo está en estado avanzado: ${cycle.status}.`);
  }

  return {
    hasActivity,
    buyCount,
    postImportSells: postImportSells.length,
    safetyBuys,
    currentStatus: cycle.status,
    case: caseType,
    warnings,
  };
}

/**
 * Campos que la edición manual de ciclos importados puede escribir.
 * La lista es cerrada: cualquier otra clave (status, closedAt, realizedPnlUsd,
 * campos derivados de órdenes/fills) debe rechazarse para evitar que una
 * edición manual altere estados o contabilidad que solo el motor o la
 * reconciliación pueden producir.
 */
export const EDIT_IMPORTED_ALLOWED_PATCH_FIELDS = new Set<string>([
  "avgEntryPrice",
  "totalQuantity",
  "capitalUsedUsd",
  "capitalReservedUsd",
  "currentPrice",
  "nextBuyLevelPct",
  "nextBuyPrice",
  "tpTargetPct",
  "tpTargetPrice",
  "tpBreakdownJson",
  "trailingPct",
  "unrealizedPnlUsd",
  "unrealizedPnlPct",
  "skippedSafetyLevels",
  "skippedLevelsDetail",
  "protectionStopPrice",
  "exchangeSource",
  "startedAt",
  "soloSalida",
  "importNotes",
  "estimatedFeePct",
  "estimatedFeeUsd",
  "importSnapshotJson",
]);

export function assertEditImportedPatchAllowed(patch: Record<string, any>): void {
  const rejected = Object.keys(patch || {}).filter((k) => !EDIT_IMPORTED_ALLOWED_PATCH_FIELDS.has(k));
  if (rejected.length > 0) {
    throw new Error(`IDCA_EDIT_FIELD_NOT_ALLOWED: ${rejected.join(", ")}`);
  }
}

const EDIT_ACCOUNTING_FIELDS = ["avgEntryPrice", "totalQuantity", "capitalUsedUsd"] as const;
const EDIT_VOIDED_ORDER_STATUSES = new Set(["phantom_voided", "voided", "rejected", "canceled", "cancelled", "failed", "expired", "no_fill", "no_fill_confirmed"]);
const EDIT_TERMINAL_INTENT_STATUSES = new Set(["filled", "rejected", "expired", "canceled", "cancelled", "failed", "voided", "no_fill"]);

/**
 * Manual edit of an imported cycle. One transaction:
 *  - locks the cycle row (serializes with atomic fills, ledger and rebuilds);
 *  - optimistic revision: an accounting edit must carry the `updatedAt` the
 *    operator saw; any intervening write (e.g. a new fill) rejects the edit;
 *  - accounting edits are rejected when venue fills or in-flight intents exist
 *    (aggregates must then derive from orders, never from a manual patch);
 *  - quantity, capital and average must stay mutually coherent;
 *  - before/after are stored in the edit history and in an audit event.
 * Any error rolls the whole transaction back.
 */
export async function updateCycleWithEditAudit(
  cycleId: number,
  patch: Record<string, any>,
  editHistoryEntry: import("./IdcaTypes").EditHistoryEntry,
  opts: { expectedUpdatedAt?: string | Date | null } = {},
  dbInstance: any = db
): Promise<InstitutionalDcaCycle> {
  assertEditImportedPatchAllowed(patch);
  return dbInstance.transaction(async (tx: any) => {
    const [currentCycle] = await tx
      .select()
      .from(institutionalDcaCycles)
      .where(eq(institutionalDcaCycles.id, cycleId))
      .for("update");
    if (!currentCycle) throw new Error(`Cycle ${cycleId} not found`);

    const touchesAccounting = EDIT_ACCOUNTING_FIELDS.some((k) => k in patch && Number(patch[k]) !== Number((currentCycle as any)[k]));
    if (opts.expectedUpdatedAt != null) {
      const expected = new Date(opts.expectedUpdatedAt).getTime();
      if (!Number.isFinite(expected) || expected !== new Date(currentCycle.updatedAt).getTime()) {
        throw new Error("IDCA_EDIT_REVISION_CONFLICT: el ciclo cambió desde que se cargó; recarga y repite la edición");
      }
    } else if (touchesAccounting) {
      throw new Error("IDCA_EDIT_REVISION_REQUIRED: expectedUpdatedAt es obligatorio para editar cantidad, capital o precio medio");
    }

    const derived: Record<string, any> = {};
    let accountingBefore: Record<string, any> | undefined;
    let accountingAfter: Record<string, any> | undefined;
    if (touchesAccounting) {
      if (currentCycle.status === "closed") throw new Error("IDCA_EDIT_BLOCKED_CYCLE_CLOSED");
      if (!(currentCycle.isImported === true || currentCycle.sourceType === "manual")) throw new Error("IDCA_EDIT_BLOCKED_NOT_IMPORTED");
      const orders = await tx.select().from(institutionalDcaOrders).where(eq(institutionalDcaOrders.cycleId, cycleId));
      const venueAccounted = orders.filter((o: any) => !EDIT_VOIDED_ORDER_STATUSES.has(String(o.executionStatus ?? "").toLowerCase())
        && (o.side === "sell" || (o.exchangeOrderId != null && String(o.exchangeOrderId).trim() !== "")));
      if (venueAccounted.length > 0) {
        throw new Error(`IDCA_EDIT_BLOCKED_BY_FILLS: el ciclo tiene fills contabilizados (órdenes ${venueAccounted.map((o: any) => o.id).join(",")})`);
      }
      const hasIntents = (await tx.execute(sql`SELECT to_regclass('order_intents') AS t`)).rows?.[0]?.t;
      if (hasIntents) {
        const intents = (await tx.execute(sql`SELECT client_order_id, status FROM order_intents WHERE engine_owner='IDCA' AND lot_id=${String(cycleId)}`)).rows ?? [];
        const inFlight = intents.filter((i: any) => !EDIT_TERMINAL_INTENT_STATUSES.has(String(i.status).toLowerCase()));
        if (inFlight.length > 0) throw new Error(`IDCA_EDIT_BLOCKED_BY_PENDING_INTENTS: ${inFlight.map((i: any) => i.client_order_id).join(",")}`);
      }
      const val = (k: string, cur: unknown) => Number(k in patch ? patch[k] : cur);
      const qty = val("totalQuantity", currentCycle.totalQuantity);
      const capital = val("capitalUsedUsd", currentCycle.capitalUsedUsd);
      const avg = val("avgEntryPrice", currentCycle.avgEntryPrice);
      const invalid = [qty, capital, avg].some((v) => !Number.isFinite(v) || v < 0);
      // avg is defined as capital / quantity (capital may include fees): allow up to 2% of fee drift.
      const incoherent = (qty > 0) !== (capital > 0) || (qty > 0 && (!(avg > 0) || Math.abs(capital / qty - avg) / avg > 0.02));
      if (invalid || incoherent) {
        throw new Error(`IDCA_EDIT_INCOHERENT_ACCOUNTING: quantity=${qty} capital=${capital} avgEntryPrice=${avg}`);
      }
      // Total acquisition cost stays coherent with the edited open capital.
      derived.totalCostBasisUsd = (capital + Number(currentCycle.realizedCostBasisUsd ?? 0)).toFixed(2);
      accountingBefore = { totalQuantity: currentCycle.totalQuantity, capitalUsedUsd: currentCycle.capitalUsedUsd, avgEntryPrice: currentCycle.avgEntryPrice, totalCostBasisUsd: currentCycle.totalCostBasisUsd };
      accountingAfter = { totalQuantity: String(patch.totalQuantity ?? currentCycle.totalQuantity), capitalUsedUsd: String(patch.capitalUsedUsd ?? currentCycle.capitalUsedUsd), avgEntryPrice: String(patch.avgEntryPrice ?? currentCycle.avgEntryPrice), totalCostBasisUsd: derived.totalCostBasisUsd };
    }

    const existingHistory = (currentCycle.editHistoryJson as import("./IdcaTypes").EditHistoryEntry[]) || [];
    const entry = { ...editHistoryEntry, ...(touchesAccounting ? { accountingBefore, accountingAfter, revisionChecked: new Date(currentCycle.updatedAt).toISOString() } : {}) };
    // Strictly increasing revision even within the same millisecond.
    const nextUpdatedAt = new Date(Math.max(Date.now(), new Date(currentCycle.updatedAt).getTime() + 1));

    const [updated] = await tx
      .update(institutionalDcaCycles)
      .set({
        ...patch,
        ...derived,
        lastManualEditAt: new Date(),
        lastManualEditReason: editHistoryEntry.reason,
        editHistoryJson: [...existingHistory, entry],
        updatedAt: nextUpdatedAt,
      })
      .where(eq(institutionalDcaCycles.id, cycleId))
      .returning();

    if (touchesAccounting) {
      await tx.insert(institutionalDcaEvents).values({
        cycleId, pair: currentCycle.pair, mode: currentCycle.mode,
        eventType: "imported_cycle_accounting_edited", severity: "warning",
        message: `Edición manual contable del ciclo importado #${cycleId}: ${editHistoryEntry.reason}`,
        payloadJson: { before: accountingBefore, after: accountingAfter, reason: editHistoryEntry.reason },
      });
    }
    return updated;
  });
}

// ─── IDCA Price Context ────────────────────────────────────────────────

export async function upsertPriceContextSnapshot(
  data: Omit<InsertIdcaPriceContextSnapshot, "id" | "createdAt">
): Promise<void> {
  await db
    .insert(idcaPriceContextSnapshots)
    .values(data as InsertIdcaPriceContextSnapshot)
    .onConflictDoUpdate({
      target: [idcaPriceContextSnapshots.pair, idcaPriceContextSnapshots.bucket, idcaPriceContextSnapshots.snapshotDate],
      set: {
        highMax:              data.highMax,
        lowMin:               data.lowMin,
        p95High:              data.p95High,
        avgClose:             data.avgClose,
        drawdownFromHighPct:  data.drawdownFromHighPct,
        rangePosition:        data.rangePosition,
        source:               data.source ?? "scheduled",
      },
    });
}

export async function getLatestPriceContextSnapshots(
  pair: string
): Promise<IdcaPriceContextSnapshotRow[]> {
  return db
    .select()
    .from(idcaPriceContextSnapshots)
    .where(eq(idcaPriceContextSnapshots.pair, pair))
    .orderBy(desc(idcaPriceContextSnapshots.snapshotDate))
    .limit(20);
}

export async function purgeOldPriceContextSnapshots(
  retentionDays = 365
): Promise<number> {
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - retentionDays);
  const deleted = await db
    .delete(idcaPriceContextSnapshots)
    .where(sql`${idcaPriceContextSnapshots.createdAt} < ${cutoff}`)
    .returning();
  return deleted.length;
}

export async function upsertPriceContextStatic(
  data: Omit<InsertIdcaPriceContextStatic, "id" | "updatedAt">
): Promise<void> {
  await db
    .insert(idcaPriceContextStatic)
    .values({ ...data, updatedAt: new Date() } as InsertIdcaPriceContextStatic)
    .onConflictDoUpdate({
      target: [idcaPriceContextStatic.pair],
      set: {
        high2y:               data.high2y,
        high2yTime:           data.high2yTime,
        low2y:                data.low2y,
        low2yTime:            data.low2yTime,
        yearHigh:             data.yearHigh,
        yearLow:              data.yearLow,
        lastP95_90d:          data.lastP95_90d,
        lastP95_180d:         data.lastP95_180d,
        lastDrawdown90dPct:   data.lastDrawdown90dPct,
        lastDrawdown180dPct:  data.lastDrawdown180dPct,
        lastRangePosition90d: data.lastRangePosition90d,
        lastRangePosition180d: data.lastRangePosition180d,
        updatedAt:            new Date(),
      },
    });
}

export async function getPriceContextStatic(
  pair: string
): Promise<IdcaPriceContextStaticRow | undefined> {
  const rows = await db
    .select()
    .from(idcaPriceContextStatic)
    .where(eq(idcaPriceContextStatic.pair, pair))
    .limit(1);
  return rows[0];
}

// ─── VWAP Anchor Persistence ───────────────────────────────────────

export async function getVwapAnchor(pair: string): Promise<{
  anchor_price: number;
  anchor_ts: number;
  set_at: number;
  drawdown_pct: number;
  prev_price?: number | null;
  prev_ts?: number | null;
  prev_set_at?: number | null;
  prev_replaced_at?: number | null;
} | null> {
  const rows = await db.select()
    .from(idcaVwapAnchors)
    .where(eq(idcaVwapAnchors.pair, pair))
    .limit(1);
  if (!rows[0]) return null;
  return {
    anchor_price: parseFloat(String(rows[0].anchorPrice)),
    anchor_ts: rows[0].anchorTs,
    set_at: rows[0].setAt,
    drawdown_pct: parseFloat(String(rows[0].drawdownPct)),
    prev_price: rows[0].prevPrice ? parseFloat(String(rows[0].prevPrice)) : null,
    prev_ts: rows[0].prevTs || null,
    prev_set_at: rows[0].prevSetAt || null,
    prev_replaced_at: rows[0].prevReplacedAt || null,
  };
}

export async function upsertVwapAnchor(anchor: {
  pair: string;
  anchorPrice: number;
  anchorTs: number;
  setAt: number;
  drawdownPct: number;
  prevPrice?: number | null;
  prevTs?: number | null;
  prevSetAt?: number | null;
  prevReplacedAt?: number | null;
}): Promise<void> {
  await db
    .insert(idcaVwapAnchors)
    .values({
      pair:           anchor.pair,
      anchorPrice:    anchor.anchorPrice.toString(),
      anchorTs:       anchor.anchorTs,
      setAt:          anchor.setAt,
      drawdownPct:    anchor.drawdownPct.toString(),
      prevPrice:      anchor.prevPrice != null ? anchor.prevPrice.toString() : null,
      prevTs:         anchor.prevTs ?? null,
      prevSetAt:      anchor.prevSetAt ?? null,
      prevReplacedAt: anchor.prevReplacedAt ?? null,
      updatedAt:      new Date(),
    })
    .onConflictDoUpdate({
      target: idcaVwapAnchors.pair,
      set: {
        anchorPrice:    sql`excluded.anchor_price`,
        anchorTs:       sql`excluded.anchor_ts`,
        setAt:          sql`excluded.set_at`,
        drawdownPct:    sql`excluded.drawdown_pct`,
        prevPrice:      sql`excluded.prev_price`,
        prevTs:         sql`excluded.prev_ts`,
        prevSetAt:      sql`excluded.prev_set_at`,
        prevReplacedAt: sql`excluded.prev_replaced_at`,
        updatedAt:      sql`NOW()`,
      },
    });
}

export async function loadAllVwapAnchors(): Promise<IdcaVwapAnchorRow[]> {
  return db.select().from(idcaVwapAnchors);
}

export async function deleteVwapAnchor(pair: string): Promise<void> {
  await db.delete(idcaVwapAnchors).where(eq(idcaVwapAnchors.pair, pair));
}

// ─── Accounting certainty (TANGO P0) ───────────────────────────────

/** Full certainty for one cycle: orders + ledger adjustments + cycle flags. */
export async function getCycleAccountingCertainty(
  cycle: InstitutionalDcaCycle,
  orders?: InstitutionalDcaOrder[]
): Promise<AccountingCertainty> {
  const rows = orders ?? await getOrdersByCycle(cycle.id);
  const adjustments = await loadCanonicalAdjustments(db, cycle.id);
  return resolveCycleAccountingCertainty(cycle, rows, adjustments);
}

/** Cheap durable flag for lists/feeds: derived only from the cycle row. */
export function cycleAccountingFlag(cycle: Pick<InstitutionalDcaCycle, "status" | "reconciliationStatus" | "reconciliationBlockedReason">): AccountingCertainty {
  const reasons: string[] = [];
  if (cycle.status === "needs_reconciliation") reasons.push("cycle_needs_reconciliation");
  if (cycle.reconciliationStatus === "accounting_uncertain") reasons.push(...String(cycle.reconciliationBlockedReason ?? "cycle_marked_accounting_uncertain").split("; "));
  const uniq = [...new Set(reasons)];
  // Misma clasificación que el contrato completo: fee/ajustes = monetario; el resto estructural.
  const isMonetaryOnly = (r: string) => r.startsWith("adjustment_") || r.startsWith("fee_unknown") || r.startsWith("fee_evidence_unknown") || r.startsWith("fee_amount_missing");
  const structuralReasons = uniq.filter(r => !isMonetaryOnly(r));
  const monetaryReasons = uniq.filter(isMonetaryOnly);
  const kind = structuralReasons.length ? (monetaryReasons.length ? "mixed" : "structural") : (monetaryReasons.length ? "monetary" : "none");
  return { status: uniq.length ? "uncertain" : "confirmed", reasons: uniq, structuralReasons, monetaryReasons, kind: kind as AccountingCertainty["kind"] };
}

export async function readEntrySignalState(key: string): Promise<import("./IdcaEntrySignalState").EntrySignalRecord | null> {
  const rows = await db.select({ payload: institutionalDcaEvents.payloadJson }).from(institutionalDcaEvents).where(and(eq(institutionalDcaEvents.eventType, "entry_signal_checkpoint"), sql`${institutionalDcaEvents.payloadJson}->>'scopeKey' = ${key}`)).orderBy(desc(institutionalDcaEvents.id)).limit(1);
  if (!rows.length) return null;
  const payload = rows[0].payload as any;
  if (!payload || !Number.isSafeInteger(payload.revision) || payload.revision < 1 || !("snapshot" in payload)) throw new Error("entry_signal_record_corrupt");
  return { revision: payload.revision, snapshot: payload.snapshot };
}
export async function appendEntrySignalState(scope: import("./IdcaEntrySignalState").EntrySignalScope, key: string, revision: number, snapshot: import("./IdcaEntrySignalState").EntrySignalSnapshot | null): Promise<number | null> {
  return db.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${key}))`);
    const rows = await tx.select({ payload: institutionalDcaEvents.payloadJson }).from(institutionalDcaEvents).where(and(eq(institutionalDcaEvents.eventType, "entry_signal_checkpoint"), sql`${institutionalDcaEvents.payloadJson}->>'scopeKey' = ${key}`)).orderBy(desc(institutionalDcaEvents.id)).limit(1);
    const current = rows[0]?.payload as any;
    if (current && (!Number.isSafeInteger(current.revision) || current.revision < 1)) throw new Error("entry_signal_record_corrupt");
    if ((current?.revision ?? 0) !== revision) return null;
    const next = revision + 1;
    await tx.insert(institutionalDcaEvents).values({ pair: scope.pair, mode: scope.mode, eventType: "entry_signal_checkpoint", severity: "info", message: "IDCA entry signal checkpoint", payloadJson: { scopeKey: key, revision: next, snapshot } });
    return next;
  });
}
export async function createSimulatedEntryHandoff(
  cycleData: InsertInstitutionalDcaCycle,
  orderData: Omit<InsertInstitutionalDcaOrder, "cycleId">,
  opts: { entrySignalId: string; debitUsd: number; accountingWriter: string },
): Promise<{ cycle: InstitutionalDcaCycle; order: InstitutionalDcaOrder; replayed: boolean }> {
  const signalId = String(opts.entrySignalId ?? "").trim();
  const debitUsd = Number(opts.debitUsd);
  if (cycleData.mode !== "simulation" || orderData.mode !== "simulation" || !signalId || !Number.isFinite(debitUsd) || debitUsd <= 0) throw new Error("IDCA_SIM_ENTRY_HANDOFF_INVALID");
  return db.transaction(async (tx: any) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${signalId}))`);
    const existing = await tx.execute(sql`SELECT c.id AS cycle_id, o.id AS order_id, o.raw_exchange_response_json->'simulationWalletHandoff' AS wallet_evidence FROM institutional_dca_cycles c JOIN institutional_dca_orders o ON o.cycle_id = c.id AND o.pair = c.pair AND o.mode = c.mode AND o.side = 'buy' AND o.order_type = 'base_buy' WHERE c.pair = ${cycleData.pair} AND c.mode = 'simulation' AND c.base_price_meta_json->>'entrySignalId' = ${signalId} AND o.execution_status = 'simulated' AND o.voided_at IS NULL AND o.needs_verification_reason IS NULL LIMIT 2`);
    if (existing.rows.length > 0) {
      if (existing.rows.length !== 1) throw new Error("entry_signal_handoff_ambiguous");
      const evidence = existing.rows[0].wallet_evidence as any;
      if (!evidence || evidence.entrySignalId !== signalId || Number(evidence.debitUsd) !== debitUsd || !Number.isFinite(Number(evidence.availableAfterUsd)) || !Number.isFinite(Number(evidence.usedAfterUsd))) throw new Error("entry_signal_handoff_wallet_evidence_invalid");
      const [cycle] = await tx.select().from(institutionalDcaCycles).where(eq(institutionalDcaCycles.id, existing.rows[0].cycle_id));
      const [order] = await tx.select().from(institutionalDcaOrders).where(eq(institutionalDcaOrders.id, existing.rows[0].order_id));
      return { cycle, order, replayed: true };
    }
    let walletRows = await tx.execute(sql`SELECT * FROM institutional_dca_simulation_wallet LIMIT 1 FOR UPDATE`);
    if (!walletRows.rows.length) {
      await tx.insert(institutionalDcaSimulationWallet).values({}).returning();
      walletRows = await tx.execute(sql`SELECT * FROM institutional_dca_simulation_wallet LIMIT 1 FOR UPDATE`);
    }
    const before = walletRows.rows[0] as any;
    const availableBefore = Number(before.available_balance_usd), usedBefore = Number(before.used_balance_usd);
    if (!Number.isFinite(availableBefore) || !Number.isFinite(usedBefore) || availableBefore + 1e-8 < debitUsd) throw new Error("IDCA_SIM_ENTRY_WALLET_INSUFFICIENT");
    const availableAfter = Number((availableBefore - debitUsd).toFixed(2)), usedAfter = Number((usedBefore + debitUsd).toFixed(2));
    const ordersAfter = Number(before.total_orders_simulated) + 1, cyclesAfter = Number(before.total_cycles_simulated) + 1;
    const [cycle] = await tx.insert(institutionalDcaCycles).values(cycleData as any).returning();
    const [wallet] = await tx.update(institutionalDcaSimulationWallet).set({ availableBalanceUsd: availableAfter.toFixed(2), usedBalanceUsd: usedAfter.toFixed(2), totalOrdersSimulated: ordersAfter, totalCyclesSimulated: cyclesAfter, updatedAt: new Date() }).where(eq(institutionalDcaSimulationWallet.id, before.id)).returning();
    const [order] = await tx.insert(institutionalDcaOrders).values({ ...orderData, cycleId: cycle.id, accountingWriter: opts.accountingWriter, availableQuoteBefore: availableBefore.toFixed(2), spendableQuote: availableBefore.toFixed(2), rawExchangeResponseJson: { simulationWalletHandoff: { entrySignalId: signalId, debitUsd, availableBeforeUsd: availableBefore, availableAfterUsd: availableAfter, usedBeforeUsd: usedBefore, usedAfterUsd: usedAfter, totalOrdersBefore: Number(before.total_orders_simulated), totalOrdersAfter: ordersAfter, totalCyclesBefore: Number(before.total_cycles_simulated), totalCyclesAfter: cyclesAfter, appliedAt: new Date().toISOString() } } } as any).returning();
    return { cycle, order, wallet, replayed: false };
  });
}

const SIM_EXIT_EPS_QTY = 1e-8;
const SIM_EXIT_EPS_USD = 0.011;
/** Non-accounting transition fields a caller may commit in the SAME exit tx.
 * Anything outside this set (accounting, identity, evidence) is rejected. */
const SIM_EXIT_TRANSITION_FIELDS = new Set([
  "status", "closeReason", "closedAt",
  "protectionArmedAt", "protectionStopPrice",
  "tpArmedAt", "trailingActiveAt", "trailingPct", "highestPriceAfterTp",
  "reconciliationStatus",
]);

export interface SimulatedExitHandoffInput {
  cycleId: number;
  /** Durable application identity — deterministic per decision so a retry
   * after crash/restart is a replayed no-op, never a second credit. */
  exitSignalId: string;
  pair: string;
  orderType: "final_sell" | "breakeven_sell" | "partial_sell";
  accountingWriter: string;
  price: number;
  /** Intended quantity. Omitted → close ALL remaining quantity. */
  intendedQuantity?: number;
  /** Snapshot quantity the caller's fee/slippage absolutes were computed on.
   * Costs are recomputed (scaled) against the quantity ACTUALLY authorized
   * under the row lock — percentages stay fixed, absolutes track the real
   * liquidated amount even if a concurrent safety buy changed it. */
  expectedQuantity?: number;
  /** Durable status the caller's decision was based on. If the locked row
   * moved to another status the transition identity is stale (e.g. repeated
   * TP arming on a post-TP snapshot) — the sell is refused, not re-priced. */
  expectedStatus?: string;
  /** Expected economic identity of the row that authorized the decision —
   * quantity, cost basis and buy count (or any subset). Revalidated under
   * the row lock before executing: if the durable row drifted (concurrent
   * safety buy, partial sell, correction) the signal is stale and the port
   * rejects WITHOUT effect; the caller re-evaluates on the fresh row via the
   * existing authority. A never-authorized sell cannot be forced through. */
  expectedEconomics?: {
    quantity?: number;
    capitalUsedUsd?: number;
    buyCount?: number;
  };
  /** Fees/slippage computed by the caller for the intended quantity — scaled
   * down if the fresh row yields less sellable quantity than intended. */
  feesUsd: number;
  slippageUsd: number;
  triggerReason: string;
  humanReason: string;
  closeReason?: string;
  exchangeOrderId?: string | null;
  /** Non-accounting cycle fields committed in the SAME transaction
   * (status transitions, dust reconciliation marker, tp/trailing arm state).
   * Restricted to SIM_EXIT_TRANSITION_FIELDS — accounting/identity keys are
   * rejected, and the FINAL row passes the invariants check. */
  cycleExtraPatch?: Record<string, any>;
  /** Test-only reproducible fault injection at a real write boundary —
   * proves the whole transaction rolls back. Never set by production code. */
  __testFaultAt?: "after_cycle_update" | "after_wallet_update" | "after_order_insert";
}

export interface SimulatedExitHandoffResult {
  cycle: InstitutionalDcaCycle;
  order?: InstitutionalDcaOrder;
  wallet?: InstitutionalDcaSimulationWalletRow;
  replayed: boolean;
  applied: boolean;
  alreadyClosed?: boolean;
  /** The locked row was in a state this port must not sell from. */
  blocked?: "status_mismatch" | "reconciliation_required" | "identity_stale";
  soldQty?: number;
  grossValueUsd?: number;
  netValueUsd?: number;
  releasedCostUsd?: number;
  closed?: boolean;
}

/**
 * SIM close port — the ONLY simulated sell accounting boundary (TANGO P4/P5
 * cierre contable). One transaction: advisory lock on the application
 * identity + FOR UPDATE on cycle and wallet rows → order + released cost +
 * quantity + PnL + fees + balances/counters commit or roll back together.
 * A crash mid-write can never leave a closed cycle without order/credit, and
 * a retried decision (same exitSignalId) is a durable no-op. Legitimate
 * residuals stay open: a prior credited sell does NOT block the next sell of
 * remaining quantity. The wallet release is the freed COST BASIS of the sold
 * portion — never the gross proceeds.
 */
export async function recordSimulatedExitHandoff(
  opts: SimulatedExitHandoffInput,
): Promise<SimulatedExitHandoffResult> {
  const signalId = String(opts.exitSignalId ?? "").trim();
  const price = Number(opts.price);
  const feesUsd = Number(opts.feesUsd);
  const slippageUsd = Number(opts.slippageUsd);
  const intendedQty = opts.intendedQuantity == null ? undefined : Number(opts.intendedQuantity);
  const expectedQty = opts.expectedQuantity == null ? undefined : Number(opts.expectedQuantity);
  if (!signalId || !Number.isFinite(price) || price <= 0
    || !Number.isFinite(feesUsd) || feesUsd < 0
    || !Number.isFinite(slippageUsd) || slippageUsd < 0
    || (intendedQty !== undefined && (!Number.isFinite(intendedQty) || intendedQty <= 0))
    || (expectedQty !== undefined && (!Number.isFinite(expectedQty) || expectedQty <= 0))) {
    throw new Error("IDCA_SIM_EXIT_HANDOFF_INVALID");
  }
  return db.transaction(async (tx: any) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${"idca_sim_exit:" + signalId}))`);
    // Replay: identical application already committed — durable no-op.
    const existing = await tx.execute(sql`SELECT o.id, o.raw_exchange_response_json->'simulationWalletHandoff' AS wallet_evidence FROM institutional_dca_orders o WHERE o.cycle_id = ${opts.cycleId} AND o.side = 'sell' AND o.execution_status = 'simulated' AND o.voided_at IS NULL AND o.needs_verification_reason IS NULL AND o.raw_exchange_response_json->'simulationWalletHandoff'->>'exitSignalId' = ${signalId} LIMIT 2`);
    if (existing.rows.length > 0) {
      if (existing.rows.length !== 1) throw new Error("exit_signal_handoff_ambiguous");
      const ev = existing.rows[0].wallet_evidence as any;
      if (!ev || ev.exitSignalId !== signalId || !Number.isFinite(Number(ev.creditUsd)) || !Number.isFinite(Number(ev.releasedCostUsd)) || !Number.isFinite(Number(ev.availableAfterUsd)) || !Number.isFinite(Number(ev.usedAfterUsd))) throw new Error("exit_signal_handoff_wallet_evidence_invalid");
      const [cycle] = await tx.select().from(institutionalDcaCycles).where(eq(institutionalDcaCycles.id, opts.cycleId));
      const [order] = await tx.select().from(institutionalDcaOrders).where(eq(institutionalDcaOrders.id, existing.rows[0].id));
      return { cycle, order, replayed: true, applied: false, closed: cycle?.status === "closed" };
    }
    // Fresh locked row — all economics are computed from THIS row, never from
    // the caller's possibly-stale snapshot.
    const [cur] = await tx.select().from(institutionalDcaCycles).where(eq(institutionalDcaCycles.id, opts.cycleId)).for("update");
    if (!cur) throw new Error(`Cycle ${opts.cycleId} not found`);
    if (String(cur.mode) !== "simulation") throw new Error("IDCA_SIM_EXIT_MODE_MISMATCH");
    if (String(cur.pair) !== opts.pair) throw new Error("IDCA_SIM_EXIT_PAIR_MISMATCH");
    if (cur.status === "closed") return { cycle: cur, replayed: false, applied: false, alreadyClosed: true, closed: true };
    // Unauthorized sell states: a cycle flagged for reconciliation (status or
    // accounting flag) must never be liquidated by this port.
    if (cur.status === "needs_reconciliation" || cur.reconciliationStatus === "accounting_uncertain") {
      return { cycle: cur, replayed: false, applied: false, blocked: "reconciliation_required", closed: false };
    }
    // Transition identity: the decision was taken on a specific durable status.
    // A drifted row (e.g. TP already armed → trailing_active) means this sell
    // corresponds to a stale transition — refuse, never re-price it.
    if (opts.expectedStatus !== undefined && cur.status !== opts.expectedStatus) {
      return { cycle: cur, replayed: false, applied: false, blocked: "status_mismatch", closed: false };
    }
    const qtyNow = Number(cur.totalQuantity ?? 0);
    const capitalNow = Number(cur.capitalUsedUsd ?? 0);
    // Economic-identity revalidation (P6 residual): the decision was
    // authorized on a specific durable row. If quantity, cost basis or buy
    // count drifted since the caller's snapshot, this sell corresponds to a
    // stale decision — refuse with zero effect (no order, no wallet touch);
    // the caller re-evaluates on the fresh row through the existing
    // authority. Rejection NEVER weakens durable hard protection.
    const eco = opts.expectedEconomics;
    if (eco) {
      const stale =
        (eco.quantity !== undefined && Math.abs(qtyNow - eco.quantity) > SIM_EXIT_EPS_QTY) ||
        (eco.capitalUsedUsd !== undefined && Math.abs(capitalNow - eco.capitalUsedUsd) > SIM_EXIT_EPS_USD) ||
        (eco.buyCount !== undefined && Number(cur.buyCount ?? 0) !== eco.buyCount);
      if (stale) {
        return { cycle: cur, replayed: false, applied: false, blocked: "identity_stale", closed: false };
      }
    }
    if (!(qtyNow > SIM_EXIT_EPS_QTY) || !(capitalNow > SIM_EXIT_EPS_USD)) {
      return { cycle: cur, replayed: false, applied: false, alreadyClosed: true, closed: cur.status === "closed" };
    }
    const qtyToSell = Math.min(intendedQty ?? qtyNow, qtyNow);
    const fullClose = qtyToSell >= qtyNow - SIM_EXIT_EPS_QTY;
    // Absolute fees/slippage were computed by the caller on a pre-lock
    // snapshot. They are rescaled to the quantity ACTUALLY liquidated under
    // the lock — percentages unchanged, amounts exact on the authorized qty.
    const scaleBase = intendedQty ?? expectedQty ?? qtyToSell;
    const scale = scaleBase > 0 ? qtyToSell / scaleBase : 1;
    const appliedFees = feesUsd * scale;
    const appliedSlippage = slippageUsd * scale;
    const grossValueUsd = qtyToSell * price;
    const netValueUsd = grossValueUsd - appliedFees - appliedSlippage;
    // Released cost = freed cost basis of the sold portion (proportional).
    const releasedCostUsd = fullClose ? capitalNow : capitalNow * (qtyToSell / qtyNow);
    const realizedDelta = netValueUsd - releasedCostUsd;
    let walletRows = await tx.execute(sql`SELECT * FROM institutional_dca_simulation_wallet LIMIT 1 FOR UPDATE`);
    if (!walletRows.rows.length) {
      await tx.insert(institutionalDcaSimulationWallet).values({}).returning();
      walletRows = await tx.execute(sql`SELECT * FROM institutional_dca_simulation_wallet LIMIT 1 FOR UPDATE`);
    }
    const before = walletRows.rows[0] as any;
    const availableBefore = Number(before.available_balance_usd), usedBefore = Number(before.used_balance_usd);
    const pnlBefore = Number(before.realized_pnl_usd);
    const availableAfter = Number((availableBefore + netValueUsd).toFixed(2));
    const usedAfter = usedBefore - releasedCostUsd;
    // A negative release means the ledger was already inconsistent — fail the
    // whole transaction instead of hiding the divergence under a clamp.
    if (usedAfter < -SIM_EXIT_EPS_USD) throw new Error(`IDCA_SIM_EXIT_WALLET_UNDERFLOW: used=${usedBefore} release=${releasedCostUsd}`);
    const usedAfterClamped = Number(Math.max(0, usedAfter).toFixed(2));
    const pnlAfter = Number((pnlBefore + realizedDelta).toFixed(2));
    const ordersAfter = Number(before.total_orders_simulated) + 1;
    // Cycle accounting — same writer contract + invariants as updateCycle,
    // enforced here inside the port transaction.
    const accountingPatch: Record<string, any> = fullClose
      ? { totalQuantity: "0", capitalUsedUsd: "0", realizedCostBasisUsd: (Number(cur.realizedCostBasisUsd ?? 0) + capitalNow).toFixed(2), realizedPnlUsd: (Number(cur.realizedPnlUsd ?? 0) + realizedDelta).toFixed(2) }
      : { totalQuantity: (qtyNow - qtyToSell).toFixed(8), capitalUsedUsd: (capitalNow - releasedCostUsd).toFixed(2), realizedCostBasisUsd: (Number(cur.realizedCostBasisUsd ?? 0) + releasedCostUsd).toFixed(2), realizedPnlUsd: (Number(cur.realizedPnlUsd ?? 0) + realizedDelta).toFixed(2), partialSellCount: Number(cur.partialSellCount ?? 0) + 1 };
    assertWriterContract(accountingPatch, { accountingWriter: opts.accountingWriter, mode: "simulation" });
    // cycleExtraPatch is whitelisted to non-accounting transition fields and
    // validated as part of the FINAL row — never an accounting/identity
    // override, and a terminal close always wins over a stale transition.
    const extraPatch = opts.cycleExtraPatch ?? {};
    for (const key of Object.keys(extraPatch)) {
      if (!SIM_EXIT_TRANSITION_FIELDS.has(key)) throw new Error(`IDCA_SIM_EXIT_EXTRA_PATCH_INVALID:${key}`);
    }
    const statusPatch: Record<string, any> = fullClose
      ? { ...extraPatch, status: "closed", closeReason: opts.closeReason ?? opts.orderType, closedAt: new Date() }
      : { ...extraPatch };
    const merged: Record<string, any> = { ...cur, ...accountingPatch, ...statusPatch };
    assertAccountingInvariants(merged, opts.accountingWriter);
    const nextUpdatedAt = new Date(Math.max(Date.now(), new Date(cur.updatedAt).getTime() + 1));
    const [cycle] = await tx.update(institutionalDcaCycles)
      .set({ ...accountingPatch, ...statusPatch, updatedAt: nextUpdatedAt })
      .where(eq(institutionalDcaCycles.id, opts.cycleId))
      .returning();
    if (opts.__testFaultAt === "after_cycle_update") throw new Error("IDCA_TEST_FAULT:after_cycle_update");
    const [wallet] = await tx.update(institutionalDcaSimulationWallet)
      .set({ availableBalanceUsd: availableAfter.toFixed(2), usedBalanceUsd: usedAfterClamped.toFixed(2), realizedPnlUsd: pnlAfter.toFixed(2), totalOrdersSimulated: ordersAfter, updatedAt: new Date() })
      .where(eq(institutionalDcaSimulationWallet.id, before.id))
      .returning();
    if (opts.__testFaultAt === "after_wallet_update") throw new Error("IDCA_TEST_FAULT:after_wallet_update");
    const [order] = await tx.insert(institutionalDcaOrders).values({
      cycleId: opts.cycleId,
      pair: opts.pair,
      mode: "simulation",
      orderType: opts.orderType,
      side: "sell",
      price: price.toFixed(8),
      quantity: qtyToSell.toFixed(8),
      grossValueUsd: grossValueUsd.toFixed(2),
      feesUsd: appliedFees.toFixed(2),
      slippageUsd: appliedSlippage.toFixed(2),
      netValueUsd: netValueUsd.toFixed(2),
      triggerReason: opts.triggerReason,
      humanReason: opts.humanReason,
      exchangeOrderId: opts.exchangeOrderId ?? null,
      executionStatus: "simulated",
      intendedQuantity: (intendedQty ?? qtyToSell).toFixed(8),
      intendedUsd: ((intendedQty ?? qtyToSell) * price).toFixed(2),
      executedQuantity: qtyToSell.toFixed(8),
      executedUsd: netValueUsd.toFixed(2),
      avgFillPrice: price.toFixed(8),
      accountingWriter: opts.accountingWriter,
      availableQuoteBefore: availableBefore.toFixed(2),
      spendableQuote: availableBefore.toFixed(2),
      rawExchangeResponseJson: {
        simulationWalletHandoff: {
          exitSignalId: signalId,
          creditUsd: netValueUsd,
          releasedCostUsd,
          soldQty: qtyToSell,
          cycleClosed: fullClose,
          availableBeforeUsd: availableBefore,
          availableAfterUsd: availableAfter,
          usedBeforeUsd: usedBefore,
          usedAfterUsd: usedAfterClamped,
          realizedPnlBeforeUsd: pnlBefore,
          realizedPnlAfterUsd: pnlAfter,
          totalOrdersBefore: Number(before.total_orders_simulated),
          totalOrdersAfter: ordersAfter,
          appliedAt: new Date().toISOString(),
        },
      },
    } as any).returning();
    if (opts.__testFaultAt === "after_order_insert") throw new Error("IDCA_TEST_FAULT:after_order_insert");
    return { cycle, order, wallet, replayed: false, applied: true, soldQty: qtyToSell, grossValueUsd, netValueUsd, releasedCostUsd, closed: fullClose };
  });
}

export async function listUnresolvedEntrySignalScopes(mode: string, pair?: string): Promise<import("./IdcaEntrySignalState").EntrySignalScope[]> {
  const result = await db.execute(sql`SELECT DISTINCT ON (payload_json->>'scopeKey') payload_json->'snapshot' AS snapshot FROM institutional_dca_events WHERE event_type = 'entry_signal_checkpoint' AND mode = ${mode} ${pair ? sql`AND pair = ${pair}` : sql``} ORDER BY payload_json->>'scopeKey', id DESC`);
  return result.rows.filter((row: any) => row.snapshot?.pending === true && row.snapshot?.scope?.mode === mode).map((row: any) => row.snapshot.scope);
}
export async function hasUnresolvedEntrySignal(pair: string, mode: string): Promise<boolean> {
  const result = await db.execute(sql`SELECT DISTINCT ON (payload_json->>'scopeKey') payload_json->'snapshot' AS snapshot FROM institutional_dca_events WHERE event_type = 'entry_signal_checkpoint' AND pair = ${pair} AND mode = ${mode} ORDER BY payload_json->>'scopeKey', id DESC`);
  return result.rows.some((row: any) => row.snapshot?.pending === true);
}
export async function reconcileEntrySignalState(scope: import("./IdcaEntrySignalState").EntrySignalScope, signalId: string): Promise<"filled" | "unknown"> {
  if (scope.mode !== "simulation") return "unknown";
  const result = await db.execute(sql`SELECT c.id, c.status, c.buy_count, EXISTS (SELECT 1 FROM institutional_dca_orders o WHERE o.cycle_id = c.id AND o.pair = ${scope.pair} AND o.mode = ${scope.mode} AND o.side = 'buy' AND o.order_type = 'base_buy' AND o.execution_status = 'simulated' AND o.quantity > 0 AND o.executed_quantity >= o.intended_quantity AND o.intended_quantity > 0 AND o.voided_at IS NULL AND o.needs_verification_reason IS NULL AND o.accounting_writer = 'IdcaEngine.checkEntry.simulatedAtomic' AND o.raw_exchange_response_json->'simulationWalletHandoff'->>'entrySignalId' = ${signalId} AND o.raw_exchange_response_json->'simulationWalletHandoff'->>'debitUsd' IS NOT NULL AND o.raw_exchange_response_json->'simulationWalletHandoff'->>'availableAfterUsd' IS NOT NULL AND o.raw_exchange_response_json->'simulationWalletHandoff'->>'usedAfterUsd' IS NOT NULL AND o.raw_exchange_response_json->'simulationWalletHandoff'->>'totalOrdersAfter' IS NOT NULL AND o.raw_exchange_response_json->'simulationWalletHandoff'->>'totalCyclesAfter' IS NOT NULL) AS confirmed_buy FROM institutional_dca_cycles c WHERE c.pair = ${scope.pair} AND c.mode = ${scope.mode} AND c.base_price_meta_json->>'entrySignalId' = ${signalId} LIMIT 2`);
  const rows = result.rows as any[];
  return rows.length === 1 && rows[0].status !== "provisional" && Number(rows[0].buy_count) > 0 && rows[0].confirmed_buy === true ? "filled" : "unknown";
}
