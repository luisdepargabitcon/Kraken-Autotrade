import { db } from "../db";
import { storage } from "../storage";
import { sql, eq, and } from "drizzle-orm";
import { 
  openPositions as openPositionsTable,
  lotMatches as lotMatchesTable,
  tradeFills as tradeFillsTable,
  trades as tradesTable,
  orderIntents as orderIntentsTable
} from "@shared/schema";
import type { TradeFill, OpenPosition, LotMatch } from "@shared/schema";

export interface MatchResult {
  sellFillTxid: string;
  pair: string;
  totalMatched: number;
  remainingUnmatched: number;
  lotsUpdated: number;
  lotsClosed: number;
  matchesCreated: LotMatch[];
  orphanQty: number;
  pnlNet: number;
  fullyMatched: boolean;
}

export class FifoMatcher {
  async processSellFill(sellFill: TradeFill): Promise<MatchResult> {
    const result: MatchResult = {
      sellFillTxid: sellFill.txid,
      pair: sellFill.pair,
      totalMatched: 0,
      remainingUnmatched: parseFloat(sellFill.amount),
      lotsUpdated: 0,
      lotsClosed: 0,
      matchesCreated: [],
      orphanQty: 0,
      pnlNet: 0,
      fullyMatched: false,
    };

    const sellQty = parseFloat(sellFill.amount);
    const sellPrice = parseFloat(sellFill.price);
    const sellFeeTotal = parseFloat(sellFill.fee);
    let sellRemaining = sellQty;

    // Use transaction with row-level locking - ALL operations inside tx
    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`legacy-fifo:${sellFill.exchange}:${sellFill.pair.toUpperCase().replace(/[^A-Z0-9]/g,'')}`}, 0))`);
      const sources = await tx.select().from(tradesTable).where(and(
        eq(tradesTable.exchange, sellFill.exchange), eq(tradesTable.pair, sellFill.pair),
        eq(tradesTable.krakenOrderId, sellFill.orderId), eq(tradesTable.type, 'sell'),
      )).for('update');
      const source = sources[0];
      if (!source || source.executedByBot !== true || source.origin !== 'engine' ||
          (source.engineOwner != null && source.engineOwner !== 'LEGACY_NORMAL') ||
          Number(source.amount) !== Number(sellFill.amount) || Number(source.price) !== Number(sellFill.price)) {
        throw new Error('FIFO_SELL_PROVENANCE_REQUIRED');
      }
      const mode = (v: string | null | undefined) => ['live', 'real'].includes((v ?? '').toLowerCase()) ? 'REAL' : (v ?? '').toUpperCase();
      let sellMode = mode(source.executionMode);
      if (source.orderIntentId != null) {
        const intents = await tx.select().from(orderIntentsTable).where(eq(orderIntentsTable.id, source.orderIntentId)).for('update');
        const intent = intents[0];
        if (!intent || (intent.engineOwner != null && intent.engineOwner !== 'LEGACY_NORMAL') ||
            intent.exchange !== sellFill.exchange || intent.exchangeOrderId !== sellFill.orderId ||
            intent.side !== 'sell' || intent.pair.replace(/[^a-z0-9]/gi, '').toUpperCase() !== sellFill.pair.replace(/[^a-z0-9]/gi, '').toUpperCase()) throw new Error('FIFO_INTENT_CONFLICT');
        if (sellMode && sellMode !== mode(intent.executionMode)) throw new Error('FIFO_MODE_CONFLICT');
        sellMode = mode(intent.executionMode);
      }
      if (!sellMode || !Number.isFinite(sellFeeTotal)) throw new Error('FIFO_SCOPE_OR_FEE_UNKNOWN');
      const persistedFill = (await tx.select().from(tradeFillsTable).where(eq(tradeFillsTable.txid, sellFill.txid)).for('update'))[0];
      if (!persistedFill || persistedFill.exchange !== sellFill.exchange || persistedFill.orderId !== sellFill.orderId ||
          persistedFill.pair !== sellFill.pair || persistedFill.type !== 'sell' || Number(persistedFill.fee) !== sellFeeTotal ||
          Number(persistedFill.amount) !== sellQty || Number(persistedFill.price) !== sellPrice) throw new Error('FIFO_FILL_EVIDENCE_CONFLICT');
      const previous = await tx.select().from(lotMatchesTable).where(eq(lotMatchesTable.sellFillTxid, sellFill.txid));
      for (const match of previous) {
        const q = Number(match.matchedQty);
        const fee = sellFeeTotal * q / sellQty;
        const pnl = q * (sellPrice - Number(match.buyPrice)) - Number(match.buyFeeAllocated) - fee;
        await tx.update(lotMatchesTable).set({ sellFeeAllocated: fee.toFixed(8), sellPrice: sellPrice.toFixed(8), pnlNet: pnl.toFixed(8) }).where(eq(lotMatchesTable.id, match.id));
        sellRemaining -= q;
        result.totalMatched += q;
        result.pnlNet += pnl;
      }
      if (sellRemaining < -0.00000001) throw new Error('FIFO_MATCH_QUANTITY_CONFLICT');
      // SELECT FOR UPDATE to lock lots for this pair
      const openLots = await tx.select().from(openPositionsTable)
        .where(sql`${openPositionsTable.pair} = ${sellFill.pair}
          AND ${openPositionsTable.exchange} = ${sellFill.exchange}
          AND ${openPositionsTable.entryMode} = 'SMART_GUARD'
          AND ${openPositionsTable.status} = 'OPEN'
          AND (${openPositionsTable.engineOwner} IS NULL OR ${openPositionsTable.engineOwner} = 'LEGACY_NORMAL')
          AND ${openPositionsTable.origin} = 'engine'
          AND CASE WHEN lower(${openPositionsTable.executionMode}) IN ('live','real') THEN 'REAL' ELSE upper(${openPositionsTable.executionMode}) END = ${sellMode}
          AND ${openPositionsTable.configSnapshotJson} IS NOT NULL
          AND ${openPositionsTable.lotId} NOT LIKE 'reconcile-%'
          AND ${openPositionsTable.lotId} NOT LIKE 'sync-%'
          AND ${openPositionsTable.lotId} NOT LIKE 'adopt-%'
          AND (${openPositionsTable.qtyRemaining} > 0 OR ${openPositionsTable.qtyRemaining} IS NULL)`)
        .orderBy(openPositionsTable.openedAt)
        .for("update");
      
      if (sellRemaining <= 0.00000001) {
        await tx.update(tradeFillsTable).set({ matched: true }).where(and(eq(tradeFillsTable.txid, sellFill.txid), eq(tradeFillsTable.exchange, sellFill.exchange), eq(tradeFillsTable.orderId, sellFill.orderId)));
        result.fullyMatched = true;
        return;
      }
      if (openLots.length === 0) {
        console.log(`[FifoMatcher] No open lots for ${sellFill.pair}, orphan qty=${sellRemaining.toFixed(8)}`);
        result.orphanQty = sellRemaining;
        result.remainingUnmatched = sellRemaining;
        return;
      }

      for (const lot of openLots) {
        if (sellRemaining <= 0.00000001) break;

        const lotQtyRemaining = parseFloat(lot.qtyRemaining || lot.amount);
        if (lotQtyRemaining <= 0.00000001) continue;
        
        const matchQty = Math.min(sellRemaining, lotQtyRemaining);
        
        // Check for existing match WITHIN TRANSACTION (idempotency)
        const existingMatches = await tx.select().from(lotMatchesTable)
          .where(and(
            eq(lotMatchesTable.sellFillTxid, sellFill.txid),
            eq(lotMatchesTable.lotId, lot.lotId)
          ));
        
        if (existingMatches.length > 0) {
          const existingMatch = existingMatches[0];
          console.log(`[FifoMatcher] Match already exists for ${sellFill.txid} + ${lot.lotId}, adjusting sellRemaining`);
          continue;
        }

        const buyPrice = parseFloat(lot.entryPrice);
        let buyFeeTotal = this.getBuyFee(lot);
        if (buyFeeTotal!=null) buyFeeTotal*=lotQtyRemaining/Number(lot.amount);
        let basis:any;
        if (lot.clientOrderId) {
          const fees=await tx.execute(sql`SELECT COUNT(*) AS n,SUM(amount_base) AS qty,
            bool_and(COALESCE(side='buy' AND engine_owner='LEGACY_NORMAL' AND exchange=${sellFill.exchange}
              AND regexp_replace(upper(pair),'[^A-Z0-9]','','g')=${sellFill.pair.toUpperCase().replace(/[^A-Z0-9]/g,'')}
              AND venue_order_id=${lot.venueOrderId}
              AND CASE WHEN lower(execution_mode) IN ('live','real') THEN 'REAL' ELSE upper(execution_mode) END=${sellMode},false)) AS coherent,
            CASE WHEN bool_and(fee_quote IS NOT NULL AND fee_quality='exact') THEN SUM(fee_quote) END AS fee,
            (SELECT COALESCE(SUM(matched_qty),0) FROM lot_matches WHERE lot_id=${lot.lotId}) AS used,
            (SELECT COALESCE(SUM(buy_fee_allocated),0) FROM lot_matches WHERE lot_id=${lot.lotId}) AS allocated
            FROM legacy_fill_ledger WHERE client_order_id=${lot.clientOrderId}`);
          basis=(fees as any).rows[0];
          if (Number(basis.n)>0) {
            if (basis.coherent!==true || Math.abs(Number(basis.qty)-Number(basis.used)-lotQtyRemaining)>0.000000005) throw new Error('FIFO_BUY_PROVENANCE_CONFLICT');
            buyFeeTotal=basis.fee==null?null:Number(basis.fee)-Number(basis.allocated);
            const refs=await tx.select().from(tradesTable).where(sql`${tradesTable.id} IN (SELECT trade_id FROM legacy_fill_ledger WHERE client_order_id=${lot.clientOrderId})`).for('update');
            if (refs.some(t=>t.type!=='buy'||t.exchange!==sellFill.exchange||t.pair!==sellFill.pair||(t.engineOwner!=null&&t.engineOwner!=='LEGACY_NORMAL')||
                t.executedByBot!==true||t.origin!=='engine'||mode(t.executionMode)!==sellMode||(t.lotId!=null&&t.lotId!==lot.lotId))) throw new Error('FIFO_BUY_TRADE_CONFLICT');
            for (const t of refs) if (t.lotId==null) await tx.update(tradesTable).set({lotId:lot.lotId}).where(eq(tradesTable.id,t.id));
          }
        }
        if (buyFeeTotal == null || !Number.isFinite(buyFeeTotal)) continue;
        let buyFeeAllocated = (matchQty / lotQtyRemaining) * buyFeeTotal;
        if (Number(basis?.n)>0) {
          const allocation=await tx.execute(sql`SELECT ROUND(${basis.fee}::numeric*(${basis.used}::numeric+${matchQty}::numeric)/${basis.qty}::numeric,8)-${basis.allocated}::numeric AS fee`);
          buyFeeAllocated=Number((allocation as any).rows[0].fee);
        }
        const sellFeeAllocated = (matchQty / sellQty) * sellFeeTotal;

        const revenue = matchQty * sellPrice;
        const cost = matchQty * buyPrice;
        const pnlGross = revenue - cost;
        const pnlNet = pnlGross - buyFeeAllocated - sellFeeAllocated;

        const newQtyRemaining = lotQtyRemaining - matchQty;
        const newQtyFilled = parseFloat(lot.qtyFilled || "0") + matchQty;

        try {
          // Create lot match WITHIN TRANSACTION
          const [match] = await tx.insert(lotMatchesTable).values({
            sellFillTxid: sellFill.txid,
            lotId: lot.lotId,
            matchedQty: matchQty.toFixed(8),
            buyPrice: buyPrice.toFixed(8),
            sellPrice: sellPrice.toFixed(8),
            buyFeeAllocated: buyFeeAllocated.toFixed(8),
            sellFeeAllocated: sellFeeAllocated.toFixed(8),
            pnlNet: pnlNet.toFixed(8),
          }).returning();
          
          result.matchesCreated.push(match);
          result.pnlNet += pnlNet;
          sellRemaining -= matchQty;
          result.totalMatched += matchQty;
        } catch (error: any) {
          if (error.code === '23505') {
            // Duplicate - race condition, reconcile within tx
            const existing = await tx.select().from(lotMatchesTable)
              .where(and(
                eq(lotMatchesTable.sellFillTxid, sellFill.txid),
                eq(lotMatchesTable.lotId, lot.lotId)
              ));
            if (existing.length > 0) {
              sellRemaining -= parseFloat(existing[0].matchedQty);
              result.totalMatched += parseFloat(existing[0].matchedQty);
              result.pnlNet += parseFloat(existing[0].pnlNet);
            }
            continue;
          }
          console.error(`[FifoMatcher] Error creating match:`, error.message);
          throw error;
        }

        // Update lot quantities within transaction
        await tx.update(openPositionsTable)
          .set({ 
            qtyRemaining: newQtyRemaining.toFixed(8),
            amount: newQtyRemaining.toFixed(8),
            entryFee: (buyFeeTotal-buyFeeAllocated).toFixed(8),
            qtyFilled: newQtyFilled.toFixed(8),
            updatedAt: new Date() 
          })
          .where(eq(openPositionsTable.lotId, lot.lotId));
        result.lotsUpdated++;

        if (newQtyRemaining <= 0.00000001) {
          await tx.delete(openPositionsTable)
            .where(eq(openPositionsTable.lotId, lot.lotId));
          result.lotsClosed++;
          console.log(`[FifoMatcher] Lot ${lot.lotId} fully closed`);
        }
      }

      // Only mark fill as matched if fully processed (sellRemaining ≈ 0)
      if (sellRemaining <= 0.00000001) {
        await tx.update(tradeFillsTable)
          .set({ matched: true })
          .where(eq(tradeFillsTable.txid, sellFill.txid));
        result.fullyMatched = true;
      }
    });

    result.remainingUnmatched = sellRemaining;
    if (sellRemaining > 0.00000001) {
      result.orphanQty = sellRemaining;
      console.log(`[FifoMatcher] ${sellRemaining.toFixed(8)} qty unmatched (no more open lots) - fill NOT marked as matched for retry`);
    }
    
    console.log(`[FifoMatcher] Processed ${sellFill.txid}: matched=${result.totalMatched.toFixed(8)}, lots_closed=${result.lotsClosed}, pnl=${result.pnlNet.toFixed(2)}, fullyMatched=${result.fullyMatched}`);

    // Best-effort: Update trade P&L from lot_matches aggregation (lot-based) when possible.
    // This avoids global FIFO contamination for bot-managed lots.
    if (result.totalMatched > 0.00000001) {
      try {
        const matches = await storage.getLotMatchesBySellFillTxid(sellFill.txid);
        if (matches.length > 0) {
          const agg = matches.reduce(
            (acc, m) => {
              const qty = parseFloat(String(m.matchedQty));
              const buyPrice = parseFloat(String(m.buyPrice));
              const pnlNet = parseFloat(String(m.pnlNet));
              if (Number.isFinite(qty) && Number.isFinite(buyPrice)) {
                acc.cost += qty * buyPrice;
                acc.qty += qty;
              }
              if (Number.isFinite(pnlNet)) acc.pnl += pnlNet;
              return acc;
            },
            { cost: 0, qty: 0, pnl: 0 }
          );
          if (agg.qty > 0 && agg.cost > 0) {
            const avgEntry = agg.cost / agg.qty;
            const pnlPct = (agg.pnl / agg.cost) * 100;
            await storage.updateTradePnlByKrakenOrderId(sellFill.txid, {
              entryPrice: avgEntry.toFixed(8),
              realizedPnlUsd: agg.pnl.toFixed(8),
              realizedPnlPct: pnlPct.toFixed(4),
            });
          }
        }
      } catch (e: any) {
        console.warn(`[FifoMatcher] P&L update best-effort failed for sellFill ${sellFill.txid}: ${e?.message ?? String(e)}`);
      }
    }
    
    return result;
  }

  private getBuyFee(lot: OpenPosition): number | null {
    if (lot.entryFee != null && Number.isFinite(Number(lot.entryFee))) return Number(lot.entryFee);
    // Try to get actual fee from config snapshot
    if (lot.configSnapshotJson) {
      const snapshot = lot.configSnapshotJson as any;
      if (snapshot.entryFee != null && Number.isFinite(Number(snapshot.entryFee))) {
        return parseFloat(snapshot.entryFee);
      }
    }
    // Sin evidencia de comisión real, conservar el lote pendiente de reconciliación.
    return null;
  }

  async processAllUnmatchedSells(): Promise<{ processed: number; errors: string[] }> {
    const pairs = ["BTC/USD", "ETH/USD", "SOL/USD", "XRP/USD", "TON/USD"];
    let processed = 0;
    const errors: string[] = [];

    for (const pair of pairs) {
      const unmatchedSells = await storage.getUnmatchedSellFills(pair);
      for (const sellFill of unmatchedSells) {
        try {
          await this.processSellFill(sellFill);
          processed++;
        } catch (error: any) {
          errors.push(`${sellFill.txid}: ${error.message}`);
        }
      }
    }

    return { processed, errors };
  }

  async initializeLots(): Promise<number> {
    return await storage.initializeQtyRemainingForAll();
  }
}

export const fifoMatcher = new FifoMatcher();
