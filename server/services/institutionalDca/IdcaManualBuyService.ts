/**
 * IdcaManualBuyService — Registers a manual buy into an open IDCA cycle.
 *
 * This does NOT execute any real order on the exchange.
 * It records a buy that the user already made externally and recalculates
 * the cycle's avg entry price, capital used, quantity, TP, next buy, etc.
 */
import * as repo from "./IdcaRepository";
import * as telegram from "./IdcaTelegramNotifier";

export interface ManualBuyInput {
  cycleId: number;
  pair: string;
  price: number;
  quantity: number;
  notionalUsd: number;
  feesUsd: number;
  executedAt: string;
  exchange: string;
  externalOrderId?: string | null;
  note?: string | null;
  continueAutomaticManagement: boolean;
}

export interface ManualBuyResult {
  success: boolean;
  pendingVerification?: boolean;
  cycleId: number;
  pair: string;
  previousAvg: number;
  newAvg: number;
  previousQty: number;
  newQty: number;
  previousCapitalUsed: number;
  newCapitalUsed: number;
  previousTp: number | null;
  newTp: number | null;
  previousNextBuy: number | null;
  newNextBuy: number | null;
  orderId: number;
  eventId: number;
  cycle: any;
}

export async function addManualBuyToCycle(input: ManualBuyInput): Promise<ManualBuyResult> {
  const {
    cycleId, pair, price, quantity, notionalUsd, feesUsd,
    executedAt, exchange, externalOrderId, note, continueAutomaticManagement,
  } = input;

  // ── Validations ──
  const cycle = await repo.getCycleById(cycleId);
  if (!cycle) throw new Error("Ciclo no encontrado");
  if (cycle.status === "closed") throw new Error("No se puede añadir compra a un ciclo cerrado");
  if (cycle.pair !== pair) throw new Error(`El par del ciclo (${cycle.pair}) no coincide con el par indicado (${pair})`);
  // Counter-audit S5: manual buys increase exposure — blocked while the cycle
  // carries unresolved accounting uncertainty. Exits are never gated.
  const { exposureIncreaseBlockReason } = await import("./IdcaCanonicalAccounting");
  const uncertaintyBlock = exposureIncreaseBlockReason(cycle);
  if (uncertaintyBlock) throw new Error(`Compra manual bloqueada: contabilidad del ciclo incierta (${uncertaintyBlock}). Resuelva la reconciliación antes de aumentar exposición.`);
  if (price <= 0) throw new Error("El precio debe ser mayor que 0");
  if (quantity <= 0) throw new Error("La cantidad debe ser mayor que 0");
  if (notionalUsd <= 0) throw new Error("El valor USD debe ser mayor que 0");
  if (feesUsd < 0) throw new Error("Las comisiones no pueden ser negativas");

  // Check for duplicate externalOrderId if provided
  if (externalOrderId) {
    const existingOrders = await repo.getOrdersByCycle(cycleId);
    const dup = existingOrders.find((o: any) => o.exchangeOrderId === externalOrderId);
    if (dup) throw new Error(`Ya existe una orden con externalOrderId=${externalOrderId} en este ciclo`);
  }

  // ── Current cycle state ──
  const prevQty = parseFloat(String(cycle.totalQuantity || "0"));
  const prevCost = parseFloat(String(cycle.capitalUsedUsd || "0"));
  const prevAvg = parseFloat(String(cycle.avgEntryPrice || "0"));
  const prevTp = cycle.tpTargetPrice ? parseFloat(String(cycle.tpTargetPrice)) : null;
  const prevNextBuy = cycle.nextBuyPrice ? parseFloat(String(cycle.nextBuyPrice)) : null;
  const prevBuyCount = cycle.buyCount || 0;
  const prevTotalCostBasis = parseFloat(String((cycle as any).totalCostBasisUsd || cycle.capitalUsedUsd || "0"));

  // ── Recalculate ──
  const manualGrossCost = notionalUsd;
  const manualNetCost = manualGrossCost + feesUsd;

  const newQty = prevQty + quantity;
  const newCost = prevCost + manualNetCost;
  const newAvg = newQty > 0 ? newCost / newQty : prevAvg;
  const newBuyCount = prevBuyCount + 1;

  // TP recalculation using the same tp pct
  const tpPct = parseFloat(String(cycle.tpTargetPct || "0"));
  const newTp = tpPct > 0 ? newAvg * (1 + tpPct / 100) : prevTp;

  // Next buy recalculation using the same nextBuyLevelPct
  const nextLevelPct = cycle.nextBuyLevelPct ? parseFloat(String(cycle.nextBuyLevelPct)) : null;
  let newNextBuy: number | null = null;
  if (nextLevelPct && nextLevelPct > 0) {
    newNextBuy = newAvg * (1 - nextLevelPct / 100);
  } else if (prevNextBuy && prevNextBuy > 0) {
    // Keep existing next buy if no level pct available
    newNextBuy = prevNextBuy;
  }

  // Unified idempotent write (counter-audit S1): in live the manual fill delta,
  // its order row and the cycle patch commit in ONE transaction. The evidence key
  // is unique per registration — an externalOrderId replay is a no-op, and two
  // distinct registrations never collide.
  // Contraauditoría 7531516197: la identidad sintética de registro NO es evidencia
  // de fill venue auténtica. Cuando el usuario aporta externalOrderId la compra es
  // verificable contra el venue y la identidad deriva de esa evidencia real. Cuando
  // no la aporta, la identidad es una identidad de REGISTRO (prefijo manualreg:),
  // nunca puede colisionar ni hacerse pasar por un fill venue, y la fila queda
  // marcada como evidencia de registro pendiente de verificación venue.
  const manualEvidence = externalOrderId
    ? String(externalOrderId)
    : `manualreg:cycle-${cycle.id}:${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const buildManualOrderData = (orderCycleId: number) => ({
    cycleId: orderCycleId,
    pair,
    mode: cycle.mode,
    orderType: "manual_buy",
    buyIndex: newBuyCount,
    side: "buy",
    price: price.toFixed(8),
    quantity: quantity.toFixed(8),
    grossValueUsd: manualGrossCost.toFixed(2),
    feesUsd: feesUsd.toFixed(2),
    slippageUsd: "0",
    netValueUsd: manualNetCost.toFixed(2),
    triggerReason: "Compra manual añadida por el usuario",
    humanReason: "Compra manual registrada — no ejecutada por el bot",
    executionStatus: "filled",
    executedQuantity: quantity.toFixed(8),
    executedUsd: manualNetCost.toFixed(2),
    avgFillPrice: price.toFixed(8),
    grossBaseQty: quantity.toFixed(8),
    netBaseQty: quantity.toFixed(8),
    feeAsset: "USD",
    feeAmount: feesUsd.toFixed(4),
    feeSource: "manual",
    exchangeOrderId: externalOrderId || undefined,
    rawExchangeResponseJson: {
      manualEntry: true,
      evidenceKind: externalOrderId ? "venue_verifiable_registration" : "manual_registration_unverified",
      continueAutomaticManagement,
      userRegistered: true,
      note: note || null,
      externalOrderId: externalOrderId || null,
      exchange,
      executedAt,
      previousAvg: prevAvg,
      newAvg,
      previousQty: prevQty,
      newQty,
      previousCapitalUsed: prevCost,
      newCapitalUsed: newCost,
    } as any,
  
  });
  // LIVE: externalOrderId is only a lookup hint, not a fill id. Preserve
  // the registration without increasing position until actual venue evidence
  // can be linked by a separately verified reconciliation.
  if (String(cycle.mode).toLowerCase() === "live") {
    const registrationId = JSON.stringify([cycleId,exchange,externalOrderId ?? null,executedAt,price,quantity,notionalUsd,feesUsd]);
    const pending = await repo.recordUnverifiedManualBuy(cycleId,buildManualOrderData(cycleId) as any,
      registrationId,(cycle as any).updatedAt ?? null);
    return { success:true,pendingVerification:true,cycleId,pair,
      previousAvg:prevAvg,newAvg:prevAvg,previousQty:prevQty,newQty:prevQty,
      previousCapitalUsed:prevCost,newCapitalUsed:prevCost,previousTp:prevTp,newTp:prevTp,
      previousNextBuy:prevNextBuy,newNextBuy:prevNextBuy,orderId:pending.order.id,eventId:pending.event.id,cycle:pending.cycle };
  }
  // ── Update cycle ──
  // Counter-audit: the accounting portion is applied as a delta over the
  // fresh locked row (an intervening fill can never be overwritten), and the
  // optimistic revision rejects the operator action if the cycle changed
  // since it was read — the operator retries instead of corrupting state.
  await repo.applyBuyFillAccounting(cycleId, {
    capitalUsedUsd: newCost.toFixed(2),
    totalCostBasisUsd: (prevTotalCostBasis + manualNetCost).toFixed(2),
    totalQuantity: newQty.toFixed(8),
    avgEntryPrice: newAvg.toFixed(8),
    buyCount: newBuyCount,
    lastBuyAt: new Date(executedAt),
    tpTargetPrice: newTp ? newTp.toFixed(8) : null,
    nextBuyPrice: newNextBuy ? newNextBuy.toFixed(8) : null,
    lastManualEditAt: new Date(),
    lastManualEditReason: "manual_buy_added",
    editHistoryJson: [
      ...((cycle as any).editHistoryJson || []),
      {
        action: "manual_buy_added",
        timestamp: new Date().toISOString(),
        price,
        quantity,
        notionalUsd,
        feesUsd,
        exchange,
        previousAvg: prevAvg,
        newAvg,
        previousQty: prevQty,
        newQty,
        previousCapitalUsed: prevCost,
        newCapitalUsed: newCost,
        continueAutomaticManagement,
      },
    ],
  } as any, { qtyDelta: quantity, costUsdDelta: manualNetCost, buyCountDelta: 1 },
    { accountingWriter: "IdcaManualBuyService.addManualBuyToCycle", mode: cycle.mode, evidence: manualEvidence, expectedUpdatedAt: (cycle as any).updatedAt ?? null });

  // ── Order record: inserted atomically with the fill in live; simulation keeps the direct insert ──
  const order = await repo.createOrder(buildManualOrderData(cycleId) as any);

  // ── Create audit event ──
  const naturalMessage = continueAutomaticManagement
    ? `Compra manual registrada en el ciclo #${cycleId}. El precio medio se actualizó de $${prevAvg.toFixed(2)} a $${newAvg.toFixed(2)}. El ciclo continuará gestionándose automáticamente.`
    : `Compra manual registrada en el ciclo #${cycleId}. El precio medio se actualizó de $${prevAvg.toFixed(2)} a $${newAvg.toFixed(2)}. El ciclo queda protegido y no abrirá nuevas compras automáticas.`;

  const event = await repo.createEvent({
    cycleId,
    pair,
    mode: cycle.mode,
    eventType: "manual_buy_added_to_cycle",
    severity: "info",
    message: naturalMessage,
    payloadJson: {
      price,
      quantity,
      notionalUsd,
      feesUsd,
      exchange,
      previousAvg: prevAvg,
      newAvg,
      previousQty: prevQty,
      newQty,
      previousCapitalUsed: prevCost,
      newCapitalUsed: newCost,
      previousTp: prevTp,
      newTp,
      previousNextBuy: prevNextBuy,
      newNextBuy,
      note: note || null,
      continueAutomaticManagement,
      orderId: order.id,
    } as any,
  });

  // ── Telegram notification ──
  try {
    await telegram.sendRawMessage(
      `📝 *Compra manual registrada*\n` +
      `Ciclo: #${cycleId} (${pair})\n` +
      `Precio: $${price.toFixed(2)}\n` +
      `Cantidad: ${quantity.toFixed(8)}\n` +
      `Valor: $${notionalUsd.toFixed(2)}\n` +
      `Fees: $${feesUsd.toFixed(2)}\n` +
      `Nuevo precio medio: $${newAvg.toFixed(2)}\n` +
      `Gestión: ${continueAutomaticManagement ? "Automática" : "Protegida"}`
    );
  } catch { /* ignore telegram errors */ }

  // ── If user chose to protect cycle ──
  if (!continueAutomaticManagement) {
    await repo.updateCycle(cycleId, {
      isManualCycle: true,
      managedBy: "manual",
    } as any);
  }

  const updatedCycle = await repo.getCycleById(cycleId);

  return {
    success: true,
    cycleId,
    pair,
    previousAvg: prevAvg,
    newAvg,
    previousQty: prevQty,
    newQty,
    previousCapitalUsed: prevCost,
    newCapitalUsed: newCost,
    previousTp: prevTp,
    newTp,
    previousNextBuy: prevNextBuy,
    newNextBuy,
    orderId: order.id,
    eventId: event.id,
    cycle: updatedCycle,
  };
}
