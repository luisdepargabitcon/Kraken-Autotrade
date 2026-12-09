// IDCA linked phantom recovery (TANGO P0 candidate).
//
// A buy that was voided as phantom (`phantom_voided`) may later be proven real
// by venue evidence. The voided row is NEVER reopened, edited or deleted: it
// keeps its identity and audit trail. Recovery inserts ONE new reconciled order
// linked to the phantom and to the venue evidence, then rebuilds the cycle
// through the single canonical mechanism — all in one transaction.
//
//  reopen the row      -> loses the void audit (who/when/why), allows the same
//                         row to flip repeatedly, and makes replays ambiguous.
//  linked new record   -> both facts stay durable (voided + recovered), the
//                         link is a unique key, replays are no-ops.  (chosen)
import { db as defaultDb } from "../../db";
import { sql } from "drizzle-orm";
import { applyCanonicalRebuild, CANONICAL_EXCLUDED_STATUSES } from "./IdcaCanonicalAccounting";
import { decodeIntentMeta, encodeIntentMeta } from "./IdcaLiveAtomicApply";

export interface PhantomRecoveryFill {
  id: string;
  quantity: number;      // gross base filled
  price: number;
  /** Fee evidence is mandatory: an explicit venue zero or an amount in base/quote. Unknown is rejected. */
  feeAsset: string | null;
  feeAmount: number | null;
  feeEvidence: "venue_amount" | "venue_zero";
}

export interface PhantomRecoveryInput {
  cycleId: number;
  pair: string;
  phantomOrderId: number;
  exchangeOrderId: string;
  /** Intent that originated the order, when it exists: it is validated and marked applied. */
  clientOrderId?: string | null;
  fills: PhantomRecoveryFill[];
  source: string;
}

export interface PhantomRecoveryResult {
  recovered: boolean;
  alreadyRecovered: boolean;
  recoveredOrderId: number;
  phantomOrderId: number;
}

export async function recoverPhantomBuyLinked(input: PhantomRecoveryInput, dbInstance: any = defaultDb): Promise<PhantomRecoveryResult> {
  const exchangeOrderId = String(input.exchangeOrderId ?? "").trim();
  if (!exchangeOrderId || !input.source?.trim()) throw new Error("IDCA_PHANTOM_RECOVERY_EVIDENCE_REQUIRED: exchangeOrderId/source");
  if (!Array.isArray(input.fills) || input.fills.length === 0) throw new Error("IDCA_PHANTOM_RECOVERY_EVIDENCE_REQUIRED: fills");
  const [base, quote] = input.pair.toUpperCase().split("/");
  const fillIds = new Set<string>();
  let grossQty = 0, grossUsd = 0, quoteFee = 0, baseFee = 0, baseFeeUsd = 0;
  for (const f of input.fills) {
    if (!f?.id || f.id.startsWith("manualreg:") || f.id !== f.id.trim() || fillIds.has(f.id)) throw new Error("IDCA_PHANTOM_RECOVERY_EVIDENCE_REQUIRED: unique fill ids");
    fillIds.add(f.id);
    if (!(Number.isFinite(f.quantity) && f.quantity > 0 && Number.isFinite(f.price) && f.price > 0)) throw new Error("IDCA_PHANTOM_RECOVERY_EVIDENCE_REQUIRED: fill quantity/price");
    grossQty += f.quantity; grossUsd += f.quantity * f.price;
    if (f.feeEvidence === "venue_zero") {
      if (f.feeAmount != null && f.feeAmount !== 0) throw new Error("IDCA_PHANTOM_RECOVERY_EVIDENCE_REQUIRED: inconsistent zero fee");
    } else if (f.feeEvidence === "venue_amount") {
      const asset = String(f.feeAsset ?? "").toUpperCase();
      if (!(typeof f.feeAmount === "number" && Number.isFinite(f.feeAmount) && f.feeAmount > 0)) throw new Error("IDCA_PHANTOM_RECOVERY_EVIDENCE_REQUIRED: fee amount");
      if (asset === quote) quoteFee += f.feeAmount;
      else if (asset === base) {baseFee += f.feeAmount;baseFeeUsd += f.feeAmount*f.price;}
      else throw new Error(`IDCA_PHANTOM_RECOVERY_EVIDENCE_REQUIRED: fee asset ${asset} has no verified conversion`);
    } else {
      throw new Error("IDCA_PHANTOM_RECOVERY_EVIDENCE_REQUIRED: fee evidence unknown");
    }
  }
  const netQty = grossQty - baseFee;
  if (!(netQty > 0)) throw new Error("IDCA_PHANTOM_RECOVERY_EVIDENCE_REQUIRED: net quantity");
  const avgPrice = grossUsd / grossQty;
  const linkKey = `phantom_recovery:${input.phantomOrderId}`;

  return dbInstance.transaction(async (tx: any) => {
    const cycle = (await tx.execute(sql`SELECT * FROM institutional_dca_cycles WHERE id=${input.cycleId} FOR UPDATE`)).rows?.[0];
    if (!cycle) throw new Error(`IDCA_PHANTOM_RECOVERY_CYCLE_MISSING: ${input.cycleId}`);
    if (String(cycle.pair) !== input.pair || String(cycle.mode) !== "live") throw new Error("IDCA_PHANTOM_RECOVERY_SCOPE_MISMATCH");

    const orders = (await tx.execute(sql`SELECT * FROM institutional_dca_orders WHERE cycle_id=${input.cycleId} ORDER BY id`)).rows ?? [];
    const phantom = orders.find((o: any) => Number(o.id) === Number(input.phantomOrderId));
    if (!phantom) throw new Error("IDCA_PHANTOM_RECOVERY_PHANTOM_NOT_IN_CYCLE");
    if (String(phantom.side) !== "buy" || String(phantom.execution_status) !== "phantom_voided") throw new Error("IDCA_PHANTOM_RECOVERY_NOT_A_VOIDED_BUY");

    // Idempotency: exactly one recovery per phantom.
    const prior = orders.find((o: any) => String(o.idempotency_key ?? "") === linkKey);
    if (prior) {
      let priorIds: string[]=[];
      try {priorIds=JSON.parse(String(prior.fill_ids_json ?? "[]"));} catch {throw new Error("IDCA_PHANTOM_RECOVERY_CONFLICT: invalid identity");}
      if (String(prior.exchange_order_id ?? "") !== exchangeOrderId || !Array.isArray(priorIds)
        || JSON.stringify([...priorIds].sort())!==JSON.stringify([...fillIds].sort())
        || Math.abs(Number(prior.gross_base_qty ?? prior.quantity)-grossQty)>1e-8
        || Math.abs(Number(prior.net_base_qty)-netQty)>1e-8
        || Math.abs(Number(prior.net_value_usd)-(grossUsd+quoteFee))>.011) {
        throw new Error("IDCA_PHANTOM_RECOVERY_CONFLICT: phantom already recovered with different evidence");
      }
      return { recovered: false, alreadyRecovered: true, recoveredOrderId: Number(prior.id), phantomOrderId: Number(phantom.id) };
    }
    // Counter-audit S4: uniqueness must be durable CROSS-CYCLE. The same
    // venue evidence can never be recovered/accounted into two different
    // cycles — that would duplicate quantity and capital globally. The
    // advisory xact lock serializes concurrent recovery attempts of the same
    // evidence even when they target different cycle rows (which a row lock
    // cannot cover); after lock-wait the committed rows are visible to the
    // second transaction and the global duplicate check rejects it.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${"phantom_evidence:" + exchangeOrderId}))`);
    const dup = orders.find((o: any) => String(o.exchange_order_id ?? "") === exchangeOrderId
      && !CANONICAL_EXCLUDED_STATUSES.has(String(o.execution_status ?? "").trim().toLowerCase()));
    if (dup) throw new Error(`IDCA_PHANTOM_RECOVERY_ALREADY_ACCOUNTED: order ${dup.id}`);
    const crossRows = (await tx.execute(sql`SELECT id, cycle_id, execution_status FROM institutional_dca_orders
      WHERE exchange_order_id=${exchangeOrderId} AND cycle_id<>${input.cycleId}`)).rows ?? [];
    const crossLive = crossRows.filter((o: any) => !CANONICAL_EXCLUDED_STATUSES.has(String(o.execution_status ?? "").trim().toLowerCase()));
    if (crossLive.length) throw new Error(`IDCA_PHANTOM_RECOVERY_CROSS_CYCLE_CONFLICT: evidence already accounted in cycle ${crossLive[0].cycle_id} order ${crossLive[0].id}`);
    if (String(cycle.status) === "closed") throw new Error("IDCA_PHANTOM_RECOVERY_CYCLE_CLOSED");

    // Orden integral apartado 6: exchangeOrderId uniqueness alone is NOT
    // sufficient — each individual fill id must be globally unique across all
    // cycles and writers. The same fill with a different order id, or shared
    // with normal accounting, is contradictory evidence: fail closed.
    for (const fid of [...fillIds].sort()) {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${"idca_fill:" + fid}))`);
    }
    for (const fid of fillIds) {
      const hit = (await tx.execute(sql`SELECT id, cycle_id FROM institutional_dca_orders WHERE fill_ids_json IS NOT NULL AND jsonb_exists(fill_ids_json::jsonb, ${fid}) LIMIT 1`)).rows?.[0];
      if (hit) throw new Error(`IDCA_FILL_ID_SCOPE_CONFLICT: fill '${fid}' already accounted in order ${hit.id} cycle ${hit.cycle_id} (phantom_recovery)`);
    }

    let intentRow: any = null;
    if (input.clientOrderId) {
      intentRow = (await tx.execute(sql`SELECT * FROM order_intents WHERE client_order_id=${input.clientOrderId} AND engine_owner='IDCA' FOR UPDATE`)).rows?.[0];
      if (!intentRow) throw new Error("IDCA_PHANTOM_RECOVERY_INTENT_MISSING");
      if (String(intentRow.pair) !== input.pair || String(intentRow.lot_id) !== String(input.cycleId) || String(intentRow.side) !== "buy") throw new Error("IDCA_PHANTOM_RECOVERY_INTENT_SCOPE_MISMATCH");
      if (num(decodeIntentMeta(intentRow.reason).appliedQty) > 0) throw new Error("IDCA_PHANTOM_RECOVERY_ALREADY_ACCOUNTED: intent already applied");
    }

    const feesUsd = quoteFee + baseFeeUsd; // each base fee is valued at its own fill price
    const raw = JSON.stringify({ linkedPhantomOrderId: Number(phantom.id), source: input.source, fills: input.fills, clientOrderId: input.clientOrderId ?? null });
    const ins = await tx.execute(sql`INSERT INTO institutional_dca_orders
      (cycle_id, pair, mode, order_type, buy_index, side, price, quantity, gross_value_usd, fees_usd, slippage_usd, net_value_usd, trigger_reason, human_reason,
       exchange_order_id, execution_status, executed_quantity, executed_usd, avg_fill_price, gross_base_qty, net_base_qty, fee_asset, fee_amount, fee_source,
       idempotency_key, raw_exchange_response_json, reconciled_at, fill_ids_json, accounting_writer)
      VALUES (${input.cycleId}, ${input.pair}, 'live', ${phantom.order_type}, ${phantom.buy_index ?? null}, 'buy', ${avgPrice.toFixed(8)}, ${grossQty.toFixed(8)},
        ${grossUsd.toFixed(2)}, ${feesUsd.toFixed(4)}, '0', ${(grossUsd + quoteFee).toFixed(2)}, 'phantom_recovery_linked',
        ${`Compra recuperada con evidencia real; vinculada a la orden fantasma #${phantom.id}`}, ${exchangeOrderId}, 'filled', ${grossQty.toFixed(8)},
        ${(grossUsd + quoteFee).toFixed(2)}, ${avgPrice.toFixed(8)}, ${grossQty.toFixed(8)}, ${netQty.toFixed(8)},
        ${baseFee > 0 ? base : quoteFee > 0 ? quote : null}, ${baseFee > 0 ? baseFee.toFixed(8) : quoteFee > 0 ? quoteFee.toFixed(8) : "0"}, 'exchange_api',
        ${linkKey}, ${raw}::jsonb, NOW(), ${JSON.stringify([...fillIds])}, 'IdcaPhantomRecovery')
      RETURNING id`);
    const recoveredOrderId = Number(ins.rows[0].id);

    if (intentRow) {
      const meta = decodeIntentMeta(intentRow.reason);
      const newMeta = { ...meta, fillIds: [...fillIds], appliedQty: grossQty, appliedGrossUsd: grossUsd, appliedFeesUsd: feesUsd,
        appliedCostBasisFeeUsd: quoteFee, appliedNetQty: netQty, applied: true, phantomRecovery: { phantomOrderId: Number(phantom.id), recoveredOrderId } };
      await tx.execute(sql`UPDATE order_intents SET status='filled', exchange_order_id=${exchangeOrderId}, reason=${encodeIntentMeta(newMeta)},
        fill_price=${avgPrice}, fill_volume=${grossQty}, fee_usd=${feesUsd}, updated_at=NOW() WHERE client_order_id=${input.clientOrderId}`);
    }

    await applyCanonicalRebuild(tx, input.cycleId, { writer: "phantom_recovery_linked", extra: { phantomOrderId: Number(phantom.id), recoveredOrderId, exchangeOrderId } });
    await tx.execute(sql`INSERT INTO institutional_dca_events (cycle_id, pair, mode, event_type, severity, message, payload_json)
      VALUES (${input.cycleId}, ${input.pair}, 'live', 'phantom_buy_recovered_linked', 'warning',
        ${`Compra fantasma #${phantom.id} recuperada como orden #${recoveredOrderId} con evidencia del exchange`},
        ${JSON.stringify({ phantomOrderId: Number(phantom.id), recoveredOrderId, exchangeOrderId, fillIds: [...fillIds], grossQty, netQty, grossUsd, quoteFee, baseFee, source: input.source })}::jsonb)`);
    return { recovered: true, alreadyRecovered: false, recoveredOrderId, phantomOrderId: Number(phantom.id) };
  });
}

function num(v: unknown): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
}
